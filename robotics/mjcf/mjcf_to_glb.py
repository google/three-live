#!/usr/bin/env python3
# Copyright 2026 Google LLC
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

"""Optional MuJoCo MJCF-to-GLB converter emitting `threeLive.robotics` v1 metadata.

Uses the official `mujoco` Python package (`Apache-2.0`) so MuJoCo's XML compiler
(`<include>`, `<default>`, `<replicate>`, `angle="degree"`, `fromto`, `autolimits`,
compiled meshes, and inertia frames) is handled natively without reimplementation.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import struct
import sys
import zlib
from dataclasses import dataclass, field
from typing import Any

import mujoco
import numpy as np

# ROS REP-103 (+X fwd, +Y left, +Z up) -> glTF (+Z fwd, +X left, +Y up)
Q_ROS_TO_GLTF_FRONT_Z = (-0.5, -0.5, -0.5, 0.5)
# ROS REP-103 (+X fwd, +Y left, +Z up) -> glTF (+X right/profile, -Z left, +Y up), Rx(-90 deg)
Q_ROS_TO_GLTF_FRONT_X = (-math.sqrt(0.5), 0.0, 0.0, math.sqrt(0.5))

# MuJoCo's sentinel default geom_rgba when no per-geom rgba override was specified in XML.
MUJOCO_DEFAULT_GEOM_RGBA = (0.5, 0.5, 0.5, 1.0)


# ---------------------------------------------------------------------------
# Pure f64 math helpers (glTF [x, y, z, w] quaternion convention)
# ---------------------------------------------------------------------------


def mj_quat_to_gltf(q_wxyz: np.ndarray) -> list[float]:
    w, x, y, z = float(q_wxyz[0]), float(q_wxyz[1]), float(q_wxyz[2]), float(q_wxyz[3])
    n = math.sqrt(x * x + y * y + z * z + w * w)
    if not math.isfinite(n) or n < 1e-12:
        return [0.0, 0.0, 0.0, 1.0]
    return [x / n, y / n, z / n, w / n]


def quat_mul(a: list[float] | tuple[float, ...], b: list[float] | tuple[float, ...]) -> list[float]:
    ax, ay, az, aw = a
    bx, by, bz, bw = b
    return [
        aw * bx + ax * bw + ay * bz - az * by,
        aw * by - ax * bz + ay * bw + az * bx,
        aw * bz + ax * by - ay * bx + az * bw,
        aw * bw - ax * bx - ay * by - az * bz,
    ]


def quat_normalize(q: list[float] | tuple[float, ...]) -> list[float]:
    n = math.sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3])
    if not math.isfinite(n) or n < 1e-12:
        return [0.0, 0.0, 0.0, 1.0]
    return [q[0] / n, q[1] / n, q[2] / n, q[3] / n]


def quat_from_axis_angle(axis: list[float] | tuple[float, ...], rad: float) -> list[float]:
    n = math.sqrt(axis[0] ** 2 + axis[1] ** 2 + axis[2] ** 2)
    if n < 1e-12:
        return [0.0, 0.0, 0.0, 1.0]
    s = math.sin(0.5 * rad) / n
    return [axis[0] * s, axis[1] * s, axis[2] * s, math.cos(0.5 * rad)]


def quat_rotate(q: list[float] | tuple[float, ...], v: list[float] | tuple[float, ...]) -> list[float]:
    qx, qy, qz, qw = q
    vx, vy, vz = v
    tx = 2.0 * (qy * vz - qz * vy)
    ty = 2.0 * (qz * vx - qx * vz)
    tz = 2.0 * (qx * vy - qy * vx)
    return [
        vx + qw * tx + (qy * tz - qz * ty),
        vy + qw * ty + (qz * tx - qx * tz),
        vz + qw * tz + (qx * ty - qy * tx),
    ]


def is_identity_vec3(v: list[float] | tuple[float, ...]) -> bool:
    return abs(v[0]) < 1e-12 and abs(v[1]) < 1e-12 and abs(v[2]) < 1e-12


def is_identity_quat(q: list[float] | tuple[float, ...]) -> bool:
    return abs(q[0]) < 1e-12 and abs(q[1]) < 1e-12 and abs(q[2]) < 1e-12 and abs(abs(q[3]) - 1.0) < 1e-12


def srgb_to_linear(c: float) -> float:
    x = max(0.0, min(1.0, float(c) if math.isfinite(c) else 0.0))
    return x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4


# ---------------------------------------------------------------------------
# Deterministic name deduplication shared by converter & golden generator
# ---------------------------------------------------------------------------


def _unique_id(base: str, used: set[str]) -> str:
    cand = base
    k = 1
    while cand in used:
        cand = f"{base}_{k}"
        k += 1
    used.add(cand)
    return cand


def _resolve_unique_names(
    model: mujoco.MjModel, obj_type: mujoco.mjtObj, ids: list[int], prefix: str
) -> dict[int, str]:
    """Assigns explicit trimmed names first, then collision-free fallback names for unnamed objects."""
    used: set[str] = set()
    resolved: dict[int, str] = {}
    unnamed: list[int] = []
    for oid in ids:
        raw = mujoco.mj_id2name(model, obj_type, oid)
        cleaned = raw.strip() if raw and raw.strip() else ""
        if cleaned:
            resolved[oid] = _unique_id(cleaned, used)
        else:
            unnamed.append(oid)
    for oid in unnamed:
        resolved[oid] = _unique_id(f"{prefix}_{oid}", used)
    return resolved


def resolve_model_names(model: mujoco.MjModel) -> tuple[dict[int, str], dict[int, str], dict[int, str]]:
    """Returns `(body_names, joint_names, site_names)` with collision-free IDs."""
    body_names = _resolve_unique_names(model, mujoco.mjtObj.mjOBJ_BODY, list(range(1, model.nbody)), "body")
    joint_names = _resolve_unique_names(model, mujoco.mjtObj.mjOBJ_JOINT, list(range(model.njnt)), "joint")
    site_ids = [s for s in range(model.nsite) if int(model.site_bodyid[s]) > 0]
    site_names = _resolve_unique_names(model, mujoco.mjtObj.mjOBJ_SITE, site_ids, "site")
    return body_names, joint_names, site_names


# ---------------------------------------------------------------------------
# Minimal pure-Python PNG encoder (for MuJoCo textures, zero Pillow dependency)
# ---------------------------------------------------------------------------


def encode_png(rgb_or_rgba: np.ndarray, width: int, height: int, channels: int) -> bytes:
    """Encodes an HxWx{3,4} uint8 image into a valid PNG byte string."""
    if channels not in (3, 4):
        raise ValueError(f"PNG encoder supports 3 (RGB) or 4 (RGBA) channels, got {channels}")
    color_type = 2 if channels == 3 else 6
    arr = np.ascontiguousarray(rgb_or_rgba, dtype=np.uint8).reshape((height, width * channels))
    raw = b"".join(b"\x00" + arr[row].tobytes() for row in range(height))

    def chunk(tag: bytes, payload: bytes) -> bytes:
        crc = zlib.crc32(tag + payload) & 0xFFFFFFFF
        return struct.pack(">I", len(payload)) + tag + payload + struct.pack(">I", crc)

    ihdr = struct.pack(">IIBBBBB", width, height, 8, color_type, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", ihdr)
        + chunk(b"IDAT", zlib.compress(raw, level=6))
        + chunk(b"IEND", b"")
    )


# ---------------------------------------------------------------------------
# Geometry generators (Z-axis aligned for MuJoCo / ROS conventions)
# ---------------------------------------------------------------------------


def compute_flat_normals(positions: np.ndarray, indices: np.ndarray) -> np.ndarray:
    pos = positions.reshape((-1, 3)).astype(np.float64)
    idx = indices.reshape((-1, 3))
    v0 = pos[idx[:, 0]]
    v1 = pos[idx[:, 1]]
    v2 = pos[idx[:, 2]]
    fn = np.cross(v1 - v0, v2 - v0)
    normals = np.zeros_like(pos)
    np.add.at(normals, idx[:, 0], fn)
    np.add.at(normals, idx[:, 1], fn)
    np.add.at(normals, idx[:, 2], fn)
    lens = np.linalg.norm(normals, axis=1, keepdims=True)
    safe = lens > 1e-12
    normals = np.where(safe, normals / np.where(safe, lens, 1.0), np.array([[0.0, 0.0, 1.0]]))
    return normals.astype(np.float32)


def build_box(hx: float, hy: float, hz: float) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    faces = [
        ((0, 0, 1), [(-hx, -hy, hz), (hx, -hy, hz), (hx, hy, hz), (-hx, hy, hz)]),
        ((0, 0, -1), [(hx, -hy, -hz), (-hx, -hy, -hz), (-hx, hy, -hz), (hx, hy, -hz)]),
        ((1, 0, 0), [(hx, -hy, -hz), (hx, hy, -hz), (hx, hy, hz), (hx, -hy, hz)]),
        ((-1, 0, 0), [(-hx, hy, -hz), (-hx, -hy, -hz), (-hx, -hy, hz), (-hx, hy, hz)]),
        ((0, 1, 0), [(hx, hy, -hz), (-hx, hy, -hz), (-hx, hy, hz), (hx, hy, hz)]),
        ((0, -1, 0), [(-hx, -hy, -hz), (hx, -hy, -hz), (hx, -hy, hz), (-hx, -hy, hz)]),
    ]
    pos, norm, uv, idx = [], [], [], []
    fuv = [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)]
    for n, verts in faces:
        base = len(pos)
        for k, v in enumerate(verts):
            pos.append(v)
            norm.append(n)
            uv.append(fuv[k])
        idx.extend([base, base + 1, base + 2, base, base + 2, base + 3])
    return (
        np.asarray(pos, dtype=np.float32),
        np.asarray(norm, dtype=np.float32),
        np.asarray(uv, dtype=np.float32),
        np.asarray(idx, dtype=np.uint32),
    )


def build_cylinder(radius: float, half_len: float, segs: int = 28) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    pos, norm, uv, idx = [], [], [], []
    for i in range(segs + 1):
        u = i / segs
        a = u * math.tau
        c, s = math.cos(a), math.sin(a)
        pos.append((radius * c, radius * s, -half_len))
        norm.append((c, s, 0.0))
        uv.append((u, 0.0))
        pos.append((radius * c, radius * s, half_len))
        norm.append((c, s, 0.0))
        uv.append((u, 1.0))
    for i in range(segs):
        b0 = i * 2
        idx.extend([b0, b0 + 2, b0 + 3, b0, b0 + 3, b0 + 1])

    top_c = len(pos)
    pos.append((0.0, 0.0, half_len))
    norm.append((0.0, 0.0, 1.0))
    uv.append((0.5, 0.5))
    top_r = len(pos)
    for i in range(segs + 1):
        a = (i / segs) * math.tau
        c, s = math.cos(a), math.sin(a)
        pos.append((radius * c, radius * s, half_len))
        norm.append((0.0, 0.0, 1.0))
        uv.append((0.5 + 0.5 * c, 0.5 + 0.5 * s))
    for i in range(segs):
        idx.extend([top_c, top_r + i, top_r + i + 1])

    bot_c = len(pos)
    pos.append((0.0, 0.0, -half_len))
    norm.append((0.0, 0.0, -1.0))
    uv.append((0.5, 0.5))
    bot_r = len(pos)
    for i in range(segs + 1):
        a = (i / segs) * math.tau
        c, s = math.cos(a), math.sin(a)
        pos.append((radius * c, radius * s, -half_len))
        norm.append((0.0, 0.0, -1.0))
        uv.append((0.5 + 0.5 * c, 0.5 - 0.5 * s))
    for i in range(segs):
        idx.extend([bot_c, bot_r + i + 1, bot_r + i])

    return (
        np.asarray(pos, dtype=np.float32),
        np.asarray(norm, dtype=np.float32),
        np.asarray(uv, dtype=np.float32),
        np.asarray(idx, dtype=np.uint32),
    )


def build_ellipsoid(rx: float, ry: float, rz: float, w_segs: int = 24, h_segs: int = 16) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    pos, norm, uv, idx = [], [], [], []
    inv_rx = 1.0 / max(rx, 1e-9)
    inv_ry = 1.0 / max(ry, 1e-9)
    inv_rz = 1.0 / max(rz, 1e-9)
    for y in range(h_segs + 1):
        v = y / h_segs
        theta = v * math.pi
        st, ct = math.sin(theta), math.cos(theta)
        for x in range(w_segs + 1):
            u = x / w_segs
            phi = u * math.tau
            dx = st * math.cos(phi)
            dy = st * math.sin(phi)
            dz = ct
            pos.append((rx * dx, ry * dy, rz * dz))
            nx, ny, nz = dx * inv_rx, dy * inv_ry, dz * inv_rz
            nl = math.sqrt(nx * nx + ny * ny + nz * nz)
            norm.append((nx / nl, ny / nl, nz / nl) if nl > 1e-12 else (0.0, 0.0, 1.0))
            uv.append((u, 1.0 - v))
    stride = w_segs + 1
    for y in range(h_segs):
        for x in range(w_segs):
            a = y * stride + x
            b = a + 1
            c = a + stride
            d = c + 1
            if y > 0:
                idx.extend([a, c, b])
            if y < h_segs - 1:
                idx.extend([b, c, d])
    return (
        np.asarray(pos, dtype=np.float32),
        np.asarray(norm, dtype=np.float32),
        np.asarray(uv, dtype=np.float32),
        np.asarray(idx, dtype=np.uint32),
    )


def build_capsule(radius: float, half_len: float, segs: int = 24, hemi_rings: int = 8) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Builds a Z-aligned MuJoCo capsule (cylinder of length 2*half_len + two hemispheres)."""
    pos, norm, uv, idx = [], [], [], []
    ring_specs: list[tuple[float, float, float, float]] = []
    for r in range(hemi_rings + 1):
        theta = (r / hemi_rings) * (math.pi * 0.5)
        ring_specs.append((radius * math.sin(theta), half_len + radius * math.cos(theta), math.sin(theta), math.cos(theta)))
    for r in range(hemi_rings + 1):
        theta = math.pi * 0.5 + (r / hemi_rings) * (math.pi * 0.5)
        ring_specs.append((radius * math.sin(theta), -half_len + radius * math.cos(theta), math.sin(theta), math.cos(theta)))

    n_rings = len(ring_specs)
    for ri, (rad_xy, z_pos, nr_xy, nz) in enumerate(ring_specs):
        v = ri / (n_rings - 1)
        for s in range(segs + 1):
            u = s / segs
            phi = u * math.tau
            cp, sp = math.cos(phi), math.sin(phi)
            pos.append((rad_xy * cp, rad_xy * sp, z_pos))
            norm.append((nr_xy * cp, nr_xy * sp, nz))
            uv.append((u, 1.0 - v))

    stride = segs + 1
    for ri in range(n_rings - 1):
        for s in range(segs):
            a = ri * stride + s
            b = a + 1
            c = a + stride
            d = c + 1
            if ri > 0:
                idx.extend([a, c, b])
            if ri < n_rings - 2:
                idx.extend([b, c, d])

    return (
        np.asarray(pos, dtype=np.float32),
        np.asarray(norm, dtype=np.float32),
        np.asarray(uv, dtype=np.float32),
        np.asarray(idx, dtype=np.uint32),
    )


def extract_mujoco_mesh(model: mujoco.MjModel, mesh_id: int) -> tuple[np.ndarray, np.ndarray, np.ndarray | None, np.ndarray]:
    """Extracts vertex positions, normals, optional UVs, and triangle indices from a compiled MuJoCo mesh.

    Note: MuJoCo already stores `model.mesh_texcoord` and `model.tex_data` in top-left `(0, 0)`
    texture coordinates (flipping OBJ `vt` on load), matching glTF 2.0 `TEXCOORD_0` directly.
    """
    v_adr = int(model.mesh_vertadr[mesh_id])
    v_num = int(model.mesh_vertnum[mesh_id])
    f_adr = int(model.mesh_faceadr[mesh_id])
    f_num = int(model.mesh_facenum[mesh_id])
    if v_num <= 0 or f_num <= 0:
        raise ValueError(f"MuJoCo mesh {mesh_id} is empty")

    verts = np.asarray(model.mesh_vert[v_adr : v_adr + v_num], dtype=np.float32)
    faces = np.asarray(model.mesh_face[f_adr : f_adr + f_num], dtype=np.int64)

    n_adr = int(model.mesh_normaladr[mesh_id])
    n_num = int(model.mesh_normalnum[mesh_id]) if n_adr >= 0 else 0
    fn_arr = np.asarray(model.mesh_facenormal[f_adr : f_adr + f_num], dtype=np.int64) if n_num > 0 else None
    norms = np.asarray(model.mesh_normal[n_adr : n_adr + n_num], dtype=np.float32) if n_num > 0 else None

    t_adr = int(model.mesh_texcoordadr[mesh_id])
    t_num = int(model.mesh_texcoordnum[mesh_id]) if t_adr >= 0 else 0
    ft_arr = np.asarray(model.mesh_facetexcoord[f_adr : f_adr + f_num], dtype=np.int64) if t_num > 0 else None
    texcoords = np.asarray(model.mesh_texcoord[t_adr : t_adr + t_num], dtype=np.float32) if t_num > 0 else None

    has_valid_norms = (
        norms is not None
        and fn_arr is not None
        and fn_arr.shape == faces.shape
        and int(fn_arr.min()) >= 0
        and int(fn_arr.max()) < n_num
    )
    has_valid_uvs = (
        texcoords is not None
        and ft_arr is not None
        and ft_arr.shape == faces.shape
        and int(ft_arr.min()) >= 0
        and int(ft_arr.max()) < t_num
    )

    if not has_valid_norms and not has_valid_uvs:
        idx = faces.reshape(-1).astype(np.uint32)
        return verts, compute_flat_normals(verts, idx), None, idx

    v_flat = faces.reshape(-1)
    n_flat = fn_arr.reshape(-1) if has_valid_norms else np.full_like(v_flat, -1)
    t_flat = ft_arr.reshape(-1) if has_valid_uvs else np.full_like(v_flat, -1)

    if (
        (not has_valid_norms or (n_num == v_num and np.array_equal(n_flat, v_flat)))
        and (not has_valid_uvs or (t_num == v_num and np.array_equal(t_flat, v_flat)))
    ):
        idx = v_flat.astype(np.uint32)
        out_n = norms.astype(np.float64) if has_valid_norms else compute_flat_normals(verts, idx).astype(np.float64)
        nl = np.linalg.norm(out_n, axis=1, keepdims=True)
        out_n = np.where(nl > 1e-12, out_n / np.where(nl > 1e-12, nl, 1.0), np.array([[0.0, 0.0, 1.0]])).astype(np.float32)
        out_uv = texcoords.astype(np.float32).copy() if has_valid_uvs else None
        return verts, out_n, out_uv, idx

    keys = np.stack([v_flat, n_flat, t_flat], axis=1)
    uniq, inv = np.unique(keys, axis=0, return_inverse=True)
    out_pos = verts[uniq[:, 0]]
    idx = inv.astype(np.uint32)
    if has_valid_norms:
        out_n = norms[uniq[:, 1]].astype(np.float64)
        nl = np.linalg.norm(out_n, axis=1, keepdims=True)
        out_n = np.where(nl > 1e-12, out_n / np.where(nl > 1e-12, nl, 1.0), np.array([[0.0, 0.0, 1.0]])).astype(np.float32)
    else:
        out_n = compute_flat_normals(out_pos, idx)
    out_uv = texcoords[uniq[:, 2]].astype(np.float32).copy() if has_valid_uvs else None
    return out_pos, out_n, out_uv, idx


# ---------------------------------------------------------------------------
# Conversion statistics & options
# ---------------------------------------------------------------------------


@dataclass
class ConversionStats:
    robot_name: str
    link_count: int = 0
    movable_joint_count: int = 0
    mimic_joint_count: int = 0
    frame_count: int = 0
    mesh_count: int = 0
    triangle_count: int = 0
    glb_bytes: int = 0
    warnings: list[str] = field(default_factory=list)


# ---------------------------------------------------------------------------
# Core MJCF -> GLB / glTF builder
# ---------------------------------------------------------------------------


def _name_or(model: mujoco.MjModel, obj_type: mujoco.mjtObj, obj_id: int, fallback: str) -> str:
    n = mujoco.mj_id2name(model, obj_type, obj_id)
    return n.strip() if n and n.strip() else fallback


def _extract_rgb_tex_id(model: mujoco.MjModel, mat_id: int) -> int:
    if mat_id < 0 or model.ntex <= 0:
        return -1
    tex_field = model.mat_texid
    if tex_field.ndim == 2:
        for role_name in ("mjTEXROLE_RGB", "mjTEXROLE_RGBA"):
            role = getattr(mujoco.mjtTextureRole, role_name, None)
            if role is not None and int(role) < tex_field.shape[1]:
                tid = int(tex_field[mat_id, int(role)])
                if tid >= 0:
                    return tid
        return -1
    return int(tex_field[mat_id])


def _extract_texture_png(model: mujoco.MjModel, tex_id: int) -> tuple[bytes, bool] | None:
    """Returns `(png_bytes, has_transparent_alpha)` for a 2D MuJoCo texture, or `None`."""
    if tex_id < 0 or tex_id >= model.ntex:
        return None
    w = int(model.tex_width[tex_id])
    h = int(model.tex_height[tex_id])
    nch = int(model.tex_nchannel[tex_id]) if hasattr(model, "tex_nchannel") else 3
    adr = int(model.tex_adr[tex_id])
    if w <= 0 or h <= 0 or nch not in (1, 2, 3, 4):
        return None
    if hasattr(mujoco, "mjtTexture") and int(model.tex_type[tex_id]) != int(mujoco.mjtTexture.mjTEXTURE_2D):
        return None
    size = w * h * nch
    if adr + size > len(model.tex_data):
        return None
    raw = np.asarray(model.tex_data[adr : adr + size], dtype=np.uint8)
    has_alpha = False
    if nch == 1:
        gray = raw.reshape((h, w, 1))
        pixels = np.repeat(gray, 3, axis=2)
        out_ch = 3
    elif nch == 2:
        la = raw.reshape((h, w, 2))
        lum = la[:, :, 0:1]
        alpha = la[:, :, 1:2]
        has_alpha = bool(np.any(alpha < 255))
        pixels = np.concatenate([lum, lum, lum, alpha], axis=2)
        out_ch = 4
    elif nch == 3:
        pixels = raw.reshape((h, w, 3))
        out_ch = 3
    else:
        rgba = raw.reshape((h, w, 4))
        has_alpha = bool(np.any(rgba[:, :, 3] < 255))
        pixels = rgba
        out_ch = 4
    return encode_png(pixels, w, h, out_ch), has_alpha


def convert_mjcf_to_glb(
    xml_path: str,
    *,
    front_axis: str = "z",
    include_collision: bool = False,
    physics: bool = False,
    include_meshes: bool = True,
) -> tuple[bytes, dict[str, Any], ConversionStats]:
    """Converts a MuJoCo MJCF file to `(glb_bytes, gltf_dict, stats)`."""
    if front_axis not in ("z", "x"):
        raise ValueError(f'front_axis must be "z" or "x", got {front_axis!r}')

    abs_xml = os.path.abspath(xml_path)
    model = mujoco.MjModel.from_xml_path(abs_xml)
    robot_name = os.path.splitext(os.path.basename(abs_xml))[0] or "robot"
    stats = ConversionStats(robot_name=robot_name)

    # Precompute collision-free IDs for bodies, joints, and sites before inspecting equalities.
    body_names, joint_names, site_names = resolve_model_names(model)
    used_link_ids: set[str] = set(body_names.values())

    # 1. Inspect <equality><joint> linear mimic constraints.
    #    MuJoCo equation: q1 - q1_ref = c0 + c1*(q2 - q2_ref) + c2*(...)^2 + ...
    #    => q1 = c1 * q2 + (c0 + q1_ref - c1 * q2_ref)
    mimic_by_joint_id: dict[int, dict[str, Any]] = {}
    for eq_id in range(model.neq):
        if int(model.eq_type[eq_id]) != int(mujoco.mjtEq.mjEQ_JOINT):
            continue
        if not bool(model.eq_active0[eq_id]):
            continue
        j1 = int(model.eq_obj1id[eq_id])
        j2 = int(model.eq_obj2id[eq_id])
        if j1 < 0:
            continue
        j1_name = joint_names.get(j1, f"joint_{j1}")
        if j2 < 0:
            stats.warnings.append(
                f'single-joint equality lock on "{j1_name}" (joint2 omitted) is not represented as a mimic; joint remains controllable'
            )
            continue
        if j1 == j2:
            stats.warnings.append(f'self-referential joint equality on "{j1_name}"; skipping mimic')
            continue
        jt1 = int(model.jnt_type[j1])
        jt2 = int(model.jnt_type[j2])
        if jt1 not in (int(mujoco.mjtJoint.mjJNT_HINGE), int(mujoco.mjtJoint.mjJNT_SLIDE)):
            continue
        if jt2 not in (int(mujoco.mjtJoint.mjJNT_HINGE), int(mujoco.mjtJoint.mjJNT_SLIDE)):
            continue
        poly = [float(model.eq_data[eq_id, k]) for k in range(5)]
        if any(abs(c) > 1e-9 for c in poly[2:]):
            stats.warnings.append(f'equality on joint "{j1_name}" is nonlinear (polycoef={poly}); skipping mimic')
            continue
        q1_ref = float(model.qpos0[int(model.jnt_qposadr[j1])])
        q2_ref = float(model.qpos0[int(model.jnt_qposadr[j2])])
        c0, c1 = poly[0], poly[1]
        driver_name = joint_names[j2]
        offset = c0 + q1_ref - c1 * q2_ref
        if j1 in mimic_by_joint_id:
            stats.warnings.append(
                f'multiple active <equality><joint> constraints target "{j1_name}"; keeping first mimic'
            )
            continue
        mimic_by_joint_id[j1] = {
            "driver_id": j2,
            "joint": driver_name,
            "multiplier": c1,
            "offset": offset,
        }

    # Prune ONLY actual cycle edges (preserving non-cycle tails pointing into a broken cycle).
    visited_state: dict[int, int] = {}  # 1=visiting, 2=done
    cycle_breaks: set[int] = set()
    for start_j in list(mimic_by_joint_id.keys()):
        if visited_state.get(start_j, 0) != 0:
            continue
        chain: list[int] = []
        chain_pos: dict[int, int] = {}
        cur = start_j
        while cur in mimic_by_joint_id and cur not in cycle_breaks:
            st = visited_state.get(cur, 0)
            if st == 2:
                break
            if st == 1:
                # Break the closing edge inside the cycle (never a tail leading into it).
                cycle_breaks.add(cur)
                stats.warnings.append(f'cyclic joint equality involving "{joint_names[cur]}"; dropping mimic')
                break
            visited_state[cur] = 1
            chain_pos[cur] = len(chain)
            chain.append(cur)
            cur = mimic_by_joint_id[cur]["driver_id"]
        for node_j in chain:
            visited_state[node_j] = 2
    for jid in cycle_breaks:
        mimic_by_joint_id.pop(jid, None)

    # 2. glTF binary buffer & resource tables.
    bin_chunks: list[bytes] = []
    bin_len = 0
    buffer_views: list[dict[str, Any]] = []
    accessors: list[dict[str, Any]] = []
    images: list[dict[str, Any]] = []
    textures: list[dict[str, Any]] = []
    materials: list[dict[str, Any]] = []
    meshes: list[dict[str, Any]] = []
    nodes: list[dict[str, Any]] = []
    extensions_used: set[str] = set()

    def push_bytes(raw: bytes, target: int | None = None) -> int:
        nonlocal bin_len
        pad = (4 - (bin_len % 4)) % 4
        if pad:
            bin_chunks.append(b"\x00" * pad)
            bin_len += pad
        off = bin_len
        bin_chunks.append(raw)
        bin_len += len(raw)
        bv: dict[str, Any] = {"buffer": 0, "byteOffset": off, "byteLength": len(raw)}
        if target is not None:
            bv["target"] = target
        idx = len(buffer_views)
        buffer_views.append(bv)
        return idx

    def push_float_accessor(arr: np.ndarray, acc_type: str, with_bounds: bool) -> int:
        a = np.ascontiguousarray(arr, dtype=np.float32)
        if not np.all(np.isfinite(a)):
            raise ValueError(f"non-finite float in {acc_type} accessor")
        if a.shape[0] == 0:
            raise ValueError(f"empty {acc_type} accessor")
        bv_idx = push_bytes(a.tobytes(), 34962)
        acc: dict[str, Any] = {
            "bufferView": bv_idx,
            "componentType": 5126,
            "count": int(a.shape[0]),
            "type": acc_type,
        }
        if with_bounds:
            acc["min"] = [float(v) for v in a.min(axis=0)]
            acc["max"] = [float(v) for v in a.max(axis=0)]
        idx = len(accessors)
        accessors.append(acc)
        return idx

    def push_index_accessor(indices: np.ndarray, vert_count: int) -> int:
        idx_arr = np.ascontiguousarray(indices, dtype=np.uint32).reshape(-1)
        if idx_arr.size == 0:
            raise ValueError("empty index accessor")
        max_idx = int(idx_arr.max())
        if max_idx >= vert_count:
            raise ValueError(f"index {max_idx} exceeds vertex count {vert_count}")
        if max_idx < 65535:
            raw = idx_arr.astype(np.uint16).tobytes()
            ct = 5123
        else:
            raw = idx_arr.tobytes()
            ct = 5125
        bv_idx = push_bytes(raw, 34963)
        acc_idx = len(accessors)
        accessors.append({"bufferView": bv_idx, "componentType": ct, "count": int(idx_arr.size), "type": "SCALAR"})
        return acc_idx

    mat_cache: dict[str, int] = {}
    tex_cache: dict[str, int] = {}

    def get_or_create_material(
        *,
        name: str | None,
        rgba: list[float],
        rgba_is_linear: bool = False,
        metallic: float,
        roughness: float,
        emissive: list[float] | None = None,
        png_bytes: bytes | None = None,
        has_tex_alpha: bool = False,
    ) -> int:
        if rgba_is_linear:
            bcf = [max(0.0, min(1.0, float(v) if math.isfinite(v) else 0.0)) for v in rgba[:4]]
        else:
            bcf = [
                srgb_to_linear(rgba[0]),
                srgb_to_linear(rgba[1]),
                srgb_to_linear(rgba[2]),
                max(0.0, min(1.0, float(rgba[3]) if math.isfinite(rgba[3]) else 1.0)),
            ]
        met = max(0.0, min(1.0, float(metallic) if math.isfinite(metallic) else 0.1))
        rough = max(0.0, min(1.0, float(roughness) if math.isfinite(roughness) else 0.55))
        emi = (
            [srgb_to_linear(emissive[0]), srgb_to_linear(emissive[1]), srgb_to_linear(emissive[2])]
            if emissive and any(c > 1e-6 for c in emissive)
            else None
        )
        blend = bcf[3] < 0.999 or has_tex_alpha
        tex_hash = hashlib.sha256(png_bytes).hexdigest() if png_bytes else "notex"
        key = json.dumps(
            [
                [round(v * 1e4) for v in bcf],
                round(met * 1e3),
                round(rough * 1e3),
                [round(v * 1e4) for v in emi] if emi else None,
                blend,
                tex_hash,
            ]
        )
        if key in mat_cache:
            return mat_cache[key]

        base_tex_ref = None
        if png_bytes:
            if tex_hash not in tex_cache:
                bv_idx = push_bytes(png_bytes)
                img_idx = len(images)
                images.append({"bufferView": bv_idx, "mimeType": "image/png"})
                tex_idx = len(textures)
                textures.append({"source": img_idx})
                tex_cache[tex_hash] = tex_idx
            base_tex_ref = {"index": tex_cache[tex_hash]}

        pbr: dict[str, Any] = {
            "baseColorFactor": bcf,
            "metallicFactor": met,
            "roughnessFactor": rough,
        }
        if base_tex_ref:
            pbr["baseColorTexture"] = base_tex_ref
        gmat: dict[str, Any] = {"pbrMetallicRoughness": pbr}
        if name:
            gmat["name"] = name
        if emi:
            gmat["emissiveFactor"] = emi
        if blend:
            gmat["alphaMode"] = "BLEND"
        idx = len(materials)
        materials.append(gmat)
        mat_cache[key] = idx
        return idx

    def resolve_geom_material(geom_id: int, is_collision: bool) -> int:
        if is_collision:
            return get_or_create_material(
                name="collision_material",
                rgba=[0.15, 0.55, 0.9, 0.35],
                rgba_is_linear=True,
                metallic=0.0,
                roughness=0.8,
            )
        geom_rgba = [float(v) for v in model.geom_rgba[geom_id]]
        geom_has_override = any(abs(a - b) > 1e-6 for a, b in zip(geom_rgba, MUJOCO_DEFAULT_GEOM_RGBA))
        mat_id = int(model.geom_matid[geom_id])
        if mat_id >= 0:
            mname = _name_or(model, mujoco.mjtObj.mjOBJ_MATERIAL, mat_id, f"mat_{mat_id}")
            rgba = geom_rgba if geom_has_override else [float(v) for v in model.mat_rgba[mat_id]]
            metallic = float(model.mat_metallic[mat_id]) if hasattr(model, "mat_metallic") else 0.1
            roughness = float(model.mat_roughness[mat_id]) if hasattr(model, "mat_roughness") else 0.55
            if metallic < 0.0:
                metallic = 0.1
            if roughness < 0.0:
                roughness = 0.55
            em_val = float(model.mat_emission[mat_id]) if hasattr(model, "mat_emission") else 0.0
            emissive = [rgba[0] * em_val, rgba[1] * em_val, rgba[2] * em_val] if em_val > 1e-6 else None
            tex_id = _extract_rgb_tex_id(model, mat_id)
            tex_res = _extract_texture_png(model, tex_id) if tex_id >= 0 else None
            png_bytes, has_tex_alpha = tex_res if tex_res is not None else (None, False)
            return get_or_create_material(
                name=f"{mname}_override" if geom_has_override else mname,
                rgba=rgba,
                metallic=metallic,
                roughness=roughness,
                emissive=emissive,
                png_bytes=png_bytes,
                has_tex_alpha=has_tex_alpha,
            )
        return get_or_create_material(name=None, rgba=geom_rgba, metallic=0.1, roughness=0.55)

    mesh_cache: dict[str, tuple[int, int]] = {}

    def emit_geom_mesh(geom_id: int, is_collision: bool, label: str) -> int | None:
        gtype = int(model.geom_type[geom_id])
        mat_idx = resolve_geom_material(geom_id, is_collision)
        size = [float(v) for v in model.geom_size[geom_id]]

        cache_key: str | None = None
        if gtype == int(mujoco.mjtGeom.mjGEOM_MESH):
            mid = int(model.geom_dataid[geom_id])
            cache_key = f"mesh:{mid}:mat:{mat_idx}"
        elif gtype == int(mujoco.mjtGeom.mjGEOM_BOX):
            cache_key = f"box:{size[0]:.6g},{size[1]:.6g},{size[2]:.6g}:mat:{mat_idx}"
        elif gtype == int(mujoco.mjtGeom.mjGEOM_CYLINDER):
            cache_key = f"cyl:{size[0]:.6g},{size[1]:.6g}:mat:{mat_idx}"
        elif gtype == int(mujoco.mjtGeom.mjGEOM_SPHERE):
            cache_key = f"sph:{size[0]:.6g}:mat:{mat_idx}"
        elif gtype == int(mujoco.mjtGeom.mjGEOM_CAPSULE):
            cache_key = f"cap:{size[0]:.6g},{size[1]:.6g}:mat:{mat_idx}"
        elif gtype == int(mujoco.mjtGeom.mjGEOM_ELLIPSOID):
            cache_key = f"ell:{size[0]:.6g},{size[1]:.6g},{size[2]:.6g}:mat:{mat_idx}"
        elif gtype == int(mujoco.mjtGeom.mjGEOM_PLANE):
            return None
        else:
            stats.warnings.append(f'skipping unsupported MuJoCo geom type {mujoco.mjtGeom(gtype).name} on "{label}"')
            return None

        if cache_key in mesh_cache:
            mesh_idx, tris = mesh_cache[cache_key]
            stats.triangle_count += tris
            return mesh_idx

        uvs: np.ndarray | None
        if gtype == int(mujoco.mjtGeom.mjGEOM_MESH):
            pos, norm, uvs, indices = extract_mujoco_mesh(model, int(model.geom_dataid[geom_id]))
        elif gtype == int(mujoco.mjtGeom.mjGEOM_BOX):
            pos, norm, uvs, indices = build_box(size[0], size[1], size[2])
        elif gtype == int(mujoco.mjtGeom.mjGEOM_CYLINDER):
            pos, norm, uvs, indices = build_cylinder(size[0], size[1])
        elif gtype == int(mujoco.mjtGeom.mjGEOM_SPHERE):
            pos, norm, uvs, indices = build_ellipsoid(size[0], size[0], size[0])
        elif gtype == int(mujoco.mjtGeom.mjGEOM_CAPSULE):
            pos, norm, uvs, indices = build_capsule(size[0], size[1])
        else:
            pos, norm, uvs, indices = build_ellipsoid(size[0], size[1], size[2])

        pos_acc = push_float_accessor(pos, "VEC3", True)
        norm_acc = push_float_accessor(norm, "VEC3", False)
        attrs: dict[str, int] = {"POSITION": pos_acc, "NORMAL": norm_acc}
        if uvs is not None:
            attrs["TEXCOORD_0"] = push_float_accessor(uvs, "VEC2", False)
        idx_acc = push_index_accessor(indices, int(pos.shape[0]))
        tris = int(indices.size // 3)
        mesh_idx = len(meshes)
        meshes.append({"name": label, "primitives": [{"attributes": attrs, "indices": idx_acc, "material": mat_idx}]})
        stats.triangle_count += tris
        mesh_cache[cache_key] = (mesh_idx, tris)
        return mesh_idx

    # 3. Group child bodies, geoms, and sites by body_id.
    children_by_body: dict[int, list[int]] = {b: [] for b in range(model.nbody)}
    for b in range(1, model.nbody):
        children_by_body[int(model.body_parentid[b])].append(b)

    geoms_by_body: dict[int, list[tuple[int, bool]]] = {b: [] for b in range(model.nbody)}
    for b in range(1, model.nbody):
        body_geoms = [g for g in range(model.ngeom) if int(model.geom_bodyid[g]) == b]
        # Only trigger visual-vs-collision separation inside groups < 3 when the body uses
        # MuJoCo Menagerie's dedicated visual group (group == 2, contype == conaffinity == 0).
        has_visual_group2 = any(
            int(model.geom_group[g]) == 2 and int(model.geom_contype[g]) == 0 and int(model.geom_conaffinity[g]) == 0
            for g in body_geoms
        )
        for g in body_geoms:
            grp = int(model.geom_group[g])
            is_col = grp >= 3 or (
                has_visual_group2 and (int(model.geom_contype[g]) != 0 or int(model.geom_conaffinity[g]) != 0)
            )
            geoms_by_body[b].append((g, is_col))

    sites_by_body: dict[int, list[int]] = {b: [] for b in range(model.nbody)}
    for s in range(model.nsite):
        sb = int(model.site_bodyid[s])
        if sb > 0:
            sites_by_body[sb].append(s)

    # 4. Build RobotRoot -> body/joint hierarchy.
    root_quat = list(Q_ROS_TO_GLTF_FRONT_X if front_axis == "x" else Q_ROS_TO_GLTF_FRONT_Z)
    robot_root_idx = len(nodes)
    robot_root: dict[str, Any] = {
        "name": robot_name,
        "rotation": root_quat,
        "extras": {
            "semanticId": robot_name,
            "semanticType": "robotics.robot",
            "threeLive": {
                "robotics": {
                    "version": 1,
                    "sourceFormat": "mjcf",
                    "sourceFrame": "ros-rep103",
                }
            },
        },
    }
    nodes.append(robot_root)

    def build_xr_joint(
        j_name: str,
        kind: str,
        parent_name: str,
        local_axis: list[float],
        lower: float | None,
        upper: float | None,
        world_bind_quat: list[float],
    ) -> dict[str, Any]:
        xr_type = "slider" if kind == "prismatic" else "hinge"
        w_ax = quat_rotate(world_bind_quat, local_axis)
        alen = math.sqrt(w_ax[0] ** 2 + w_ax[1] ** 2 + w_ax[2] ** 2)
        axis = [w_ax[0] / alen, w_ax[1] / alen, w_ax[2] / alen] if alen > 1e-12 else [0.0, 1.0, 0.0]
        limits: list[float] | None = None
        if kind == "revolute" and lower is not None and upper is not None:
            lo_d, hi_d = math.degrees(lower), math.degrees(upper)
            c_lo, c_hi = max(-360.0, min(360.0, lo_d)), max(-360.0, min(360.0, hi_d))
            if abs(c_lo - lo_d) > 1e-6 or abs(c_hi - hi_d) > 1e-6:
                stats.warnings.append(f'joint "{j_name}": clamped xr.joint hinge limits to [-360, 360] deg')
            limits = [c_lo, c_hi]
        elif kind == "prismatic" and lower is not None and upper is not None:
            c_lo, c_hi = max(-100.0, min(100.0, lower)), max(-100.0, min(100.0, upper))
            if abs(c_lo - lower) > 1e-6 or abs(c_hi - upper) > 1e-6:
                stats.warnings.append(f'joint "{j_name}": clamped xr.joint slider limits to [-100, 100] m')
            limits = [c_lo, c_hi]
        return {
            "type": xr_type,
            "target": parent_name,
            "anchor": [0.0, 0.0, 0.0],
            "axis": axis,
            "limits": limits,
            "stiffness": 0.0,
            "damping": 0.5,
            "restLength": 0.0,
            "motorSpeed": 0.0,
            "motorMaxForce": 0.0,
        }

    def joint_spec(jid: int) -> dict[str, Any]:
        jtype = int(model.jnt_type[jid])
        jname = joint_names[jid]
        limited = bool(model.jnt_limited[jid])
        raw_axis = [float(v) for v in model.jnt_axis[jid]]
        alen = math.sqrt(raw_axis[0] ** 2 + raw_axis[1] ** 2 + raw_axis[2] ** 2)
        axis = [raw_axis[0] / alen, raw_axis[1] / alen, raw_axis[2] / alen] if alen > 1e-12 else [0.0, 0.0, 1.0]
        qadr = int(model.jnt_qposadr[jid])
        qref = float(model.qpos0[qadr])

        if jtype == int(mujoco.mjtJoint.mjJNT_HINGE):
            kind = "revolute" if limited else "continuous"
        else:
            kind = "prismatic"

        lower: float | None = None
        upper: float | None = None
        if kind in ("revolute", "prismatic"):
            if limited:
                lower = float(model.jnt_range[jid, 0])
                upper = float(model.jnt_range[jid, 1])
                if lower > upper:
                    lower, upper = upper, lower
            else:
                span = max(10.0, abs(qref) + 10.0)
                lower, upper = -span, span
                stats.warnings.append(f'unbounded slide joint "{jname}" assigned default range [{lower}, {upper}] m')

        payload: dict[str, Any] = {"id": jname, "kind": kind, "axis": axis}
        if lower is not None and upper is not None:
            payload["lower"] = lower
            payload["upper"] = upper
        if jid not in mimic_by_joint_id and abs(qref) > 1e-12:
            dval = max(lower, min(upper, qref)) if (lower is not None and upper is not None) else qref
            payload["default"] = dval
        if jid in mimic_by_joint_id:
            m = mimic_by_joint_id[jid]
            payload["mimic"] = {
                "joint": m["joint"],
                "multiplier": m["multiplier"],
                "offset": m["offset"],
            }
            stats.mimic_joint_count += 1
        stats.movable_joint_count += 1
        return {"payload": payload, "qref": qref, "axis": axis, "kind": kind, "lower": lower, "upper": upper, "name": jname}

    def emit_body(body_id: int, parent_name: str, parent_world_quat: list[float]) -> int:
        bname = body_names[body_id]
        b_pos = [float(v) for v in model.body_pos[body_id]]
        b_quat = mj_quat_to_gltf(model.body_quat[body_id])

        j_adr = int(model.body_jntadr[body_id])
        j_num = int(model.body_jntnum[body_id])
        j_ids = list(range(j_adr, j_adr + j_num)) if j_num > 0 else []

        dof1_joints: list[int] = []
        for jid in j_ids:
            jt = int(model.jnt_type[jid])
            if jt == int(mujoco.mjtJoint.mjJNT_FREE):
                qadr = int(model.jnt_qposadr[jid])
                b_pos = [float(v) for v in model.qpos0[qadr : qadr + 3]]
                b_quat = mj_quat_to_gltf(model.qpos0[qadr + 3 : qadr + 7])
                stats.warnings.append(
                    f'body "{bname}" has a 6-DOF freejoint; treating base as fixed at qpos0={b_pos} in viewer'
                )
            elif jt == int(mujoco.mjtJoint.mjJNT_BALL):
                jname = joint_names[jid]
                stats.warnings.append(f'joint "{jname}" on body "{bname}" is a ball joint (unsupported in v1); treating as fixed')
            elif jt in (int(mujoco.mjtJoint.mjJNT_HINGE), int(mujoco.mjtJoint.mjJNT_SLIDE)):
                dof1_joints.append(jid)

        def make_node(
            name: str,
            semantic_id: str,
            t: list[float],
            q: list[float],
            jinfo: dict[str, Any] | None,
            world_q: list[float],
            xr_parent: str,
        ) -> tuple[int, dict[str, Any]]:
            node: dict[str, Any] = {"name": name}
            if not is_identity_vec3(t):
                node["translation"] = t
            if not is_identity_quat(q):
                node["rotation"] = q
            rob: dict[str, Any] = {"version": 1}
            if jinfo is not None:
                rob["joint"] = jinfo["payload"]
            extras: dict[str, Any] = {
                "semanticId": semantic_id,
                "semanticType": "robotics.link",
                "threeLive": {"robotics": rob},
            }
            if physics and jinfo is not None:
                xr_j = build_xr_joint(
                    jinfo["name"],
                    jinfo["kind"],
                    xr_parent,
                    jinfo["axis"],
                    jinfo["lower"],
                    jinfo["upper"],
                    world_q,
                )
                extras["xr"] = {"joint": xr_j}
                node["extensions"] = {"ANDROID_xr_scenecore": {"schemaVersion": 1, "joint": xr_j}}
                extensions_used.add("ANDROID_xr_scenecore")
            node["extras"] = extras
            ni = len(nodes)
            nodes.append(node)
            stats.link_count += 1
            return ni, node

        def apply_qref_shift(t: list[float], q: list[float], jinfo: dict[str, Any]) -> tuple[list[float], list[float]]:
            qref = jinfo["qref"]
            if abs(qref) < 1e-12:
                return t, q
            if jinfo["kind"] in ("revolute", "continuous"):
                q_shift = quat_from_axis_angle(jinfo["axis"], -qref)
                return t, quat_normalize(quat_mul(q, q_shift))
            delta = quat_rotate(q, [jinfo["axis"][0] * qref, jinfo["axis"][1] * qref, jinfo["axis"][2] * qref])
            return [t[0] - delta[0], t[1] - delta[1], t[2] - delta[2]], q

        if len(dof1_joints) == 0:
            cur_world_q = quat_normalize(quat_mul(parent_world_quat, b_quat))
            top_idx, body_node = make_node(bname, bname, b_pos, b_quat, None, cur_world_q, parent_name)
            body_world_q = cur_world_q
        elif len(dof1_joints) == 1 and is_identity_vec3([float(v) for v in model.jnt_pos[dof1_joints[0]]]):
            jinfo = joint_spec(dof1_joints[0])
            t0, q0 = apply_qref_shift(b_pos, b_quat, jinfo)
            cur_world_q = quat_normalize(quat_mul(parent_world_quat, q0))
            top_idx, body_node = make_node(bname, bname, t0, q0, jinfo, cur_world_q, parent_name)
            body_world_q = cur_world_q
        else:
            prev_p = [0.0, 0.0, 0.0]
            prev_node: dict[str, Any] | None = None
            top_idx = -1
            cur_world_q = parent_world_quat
            cur_xr_parent = parent_name

            for k_idx, jid in enumerate(dof1_joints):
                jinfo = joint_spec(jid)
                pj = [float(v) for v in model.jnt_pos[jid]]
                if k_idx == 0:
                    rot_p0 = quat_rotate(b_quat, pj)
                    t_local = [b_pos[0] + rot_p0[0], b_pos[1] + rot_p0[1], b_pos[2] + rot_p0[2]]
                    q_local = b_quat
                else:
                    t_local = [pj[0] - prev_p[0], pj[1] - prev_p[1], pj[2] - prev_p[2]]
                    q_local = [0.0, 0.0, 0.0, 1.0]
                t_local, q_local = apply_qref_shift(t_local, q_local, jinfo)
                cur_world_q = quat_normalize(quat_mul(cur_world_q, q_local))
                j_sem = _unique_id(f"{bname}__dof_{k_idx}", used_link_ids)
                jni, jnode = make_node(j_sem, j_sem, t_local, q_local, jinfo, cur_world_q, cur_xr_parent)
                if prev_node is not None:
                    prev_node.setdefault("children", []).append(jni)
                else:
                    top_idx = jni
                prev_node = jnode
                cur_xr_parent = j_sem
                prev_p = pj

            neg_last = [-prev_p[0], -prev_p[1], -prev_p[2]]
            bni, body_node = make_node(bname, bname, neg_last, [0.0, 0.0, 0.0, 1.0], None, cur_world_q, cur_xr_parent)
            assert prev_node is not None
            prev_node.setdefault("children", []).append(bni)
            body_world_q = cur_world_q

        children: list[int] = list(body_node.get("children", []))

        if include_meshes:
            for gi, (geom_id, is_col) in enumerate(geoms_by_body[body_id]):
                if is_col and not include_collision:
                    continue
                gname = _name_or(model, mujoco.mjtObj.mjOBJ_GEOM, geom_id, f"{bname}__{'collision' if is_col else 'visual'}_{gi}")
                mesh_idx = emit_geom_mesh(geom_id, is_col, gname)
                if mesh_idx is None:
                    continue
                gnode: dict[str, Any] = {
                    "name": gname,
                    "mesh": mesh_idx,
                    "extras": {"layer": "collision" if is_col else "visual"},
                }
                gpos = [float(v) for v in model.geom_pos[geom_id]]
                gquat = mj_quat_to_gltf(model.geom_quat[geom_id])
                if not is_identity_vec3(gpos):
                    gnode["translation"] = gpos
                if not is_identity_quat(gquat):
                    gnode["rotation"] = gquat
                if is_col:
                    gnode["extensions"] = {"KHR_node_visibility": {"visible": False}}
                    extensions_used.add("KHR_node_visibility")
                children.append(len(nodes))
                nodes.append(gnode)

        mirrored_frames: dict[str, dict[str, list[float]]] = {}
        for sid in sites_by_body[body_id]:
            sname = site_names[sid]
            spos = [float(v) for v in model.site_pos[sid]]
            squat = mj_quat_to_gltf(model.site_quat[sid])
            fnode: dict[str, Any] = {
                "name": sname,
                "extras": {
                    "semanticId": sname,
                    "semanticType": "robotics.frame",
                    "threeLive": {"robotics": {"version": 1, "frame": True}},
                },
            }
            if not is_identity_vec3(spos):
                fnode["translation"] = spos
            if not is_identity_quat(squat):
                fnode["rotation"] = squat
            children.append(len(nodes))
            nodes.append(fnode)
            stats.frame_count += 1
            mirrored_frames[sname] = {
                "position": spos,
                "normal": quat_rotate(squat, [0.0, 0.0, 1.0]),
                "up": quat_rotate(squat, [0.0, 1.0, 0.0]),
            }
        if mirrored_frames:
            body_node["extras"]["frames"] = mirrored_frames

        for child_b in children_by_body[body_id]:
            children.append(emit_body(child_b, bname, body_world_q))

        if children:
            body_node["children"] = children
        return top_idx

    root_children = [emit_body(top_body, robot_name, root_quat) for top_body in children_by_body[0]]
    if root_children:
        robot_root["children"] = root_children

    # 5. Pack final binary GLB 2.0 (4-byte aligned JSON + BIN chunks).
    bin_pad = (4 - (bin_len % 4)) % 4
    if bin_pad:
        bin_chunks.append(b"\x00" * bin_pad)
        bin_len += bin_pad

    gltf: dict[str, Any] = {
        "asset": {"version": "2.0", "generator": "three-live-mjcf 0.1.0"},
        "scene": 0,
        "scenes": [{"name": robot_name, "nodes": [robot_root_idx]}],
        "nodes": nodes,
    }
    if meshes:
        gltf["meshes"] = meshes
    if materials:
        gltf["materials"] = materials
    if textures:
        gltf["textures"] = textures
    if images:
        gltf["images"] = images
    if accessors:
        gltf["accessors"] = accessors
    if buffer_views:
        gltf["bufferViews"] = buffer_views
    if bin_len > 0:
        gltf["buffers"] = [{"byteLength": bin_len}]
    if extensions_used:
        gltf["extensionsUsed"] = sorted(extensions_used)

    raw_json = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
    json_pad = (4 - (len(raw_json) % 4)) % 4
    json_chunk = raw_json + (b" " * json_pad)
    has_bin = bin_len > 0
    total_len = 12 + 8 + len(json_chunk) + (8 + bin_len if has_bin else 0)
    if total_len > 0xFFFFFFFC:
        raise ValueError(f"output GLB ({total_len} bytes) exceeds 4 GiB GLB limit")

    parts = [
        b"glTF",
        struct.pack("<II", 2, total_len),
        struct.pack("<II", len(json_chunk), 0x4E4F534A),
        json_chunk,
    ]
    if has_bin:
        parts.append(struct.pack("<II", bin_len, 0x004E4942))
        parts.extend(bin_chunks)
    glb = b"".join(parts)

    stats.mesh_count = len(meshes)
    stats.glb_bytes = len(glb)
    return glb, gltf, stats


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Convert a MuJoCo MJCF (.xml) robot to a Three-Live robotics GLB 2.0."
    )
    parser.add_argument("input", help="Path to input MJCF XML file")
    parser.add_argument("-o", "--output", required=True, help="Output GLB path")
    parser.add_argument("--front-axis", choices=("z", "x"), default="z", help="glTF axis for ROS +X forward (default: z)")
    parser.add_argument("--include-collision", action="store_true", help="Include collision geoms on hidden collision layer")
    parser.add_argument("--physics", action="store_true", help="Also emit extras.xr.joint + ANDROID_xr_scenecore")
    parser.add_argument("--meshless-gltf", help="Optional path to also write a compact kinematic-only .gltf.json")
    args = parser.parse_args(argv)

    glb, _, stats = convert_mjcf_to_glb(
        args.input,
        front_axis=args.front_axis,
        include_collision=args.include_collision,
        physics=args.physics,
        include_meshes=True,
    )
    out_abs = os.path.abspath(args.output)
    os.makedirs(os.path.dirname(out_abs), exist_ok=True)
    with open(out_abs, "wb") as f:
        f.write(glb)

    if args.meshless_gltf:
        _, gltf_kin, _ = convert_mjcf_to_glb(
            args.input,
            front_axis=args.front_axis,
            include_collision=False,
            physics=False,
            include_meshes=False,
        )
        m_abs = os.path.abspath(args.meshless_gltf)
        os.makedirs(os.path.dirname(m_abs), exist_ok=True)
        with open(m_abs, "w", encoding="utf-8") as f:
            json.dump(gltf_kin, f, indent=2)
            f.write("\n")

    print(
        f'Converted "{stats.robot_name}" -> {args.output} ({stats.glb_bytes / 1024:.1f} KB)\n'
        f"  Links: {stats.link_count} | Movable joints: {stats.movable_joint_count}"
        + (f" ({stats.mimic_joint_count} mimic)" if stats.mimic_joint_count else "")
        + f" | Named frames: {stats.frame_count}\n"
        f"  Meshes: {stats.mesh_count} | Triangles: {stats.triangle_count}"
    )
    for w in stats.warnings:
        print(f"warning: {w}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
