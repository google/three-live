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

"""Headless Blender 5.0+ Cycles still renderer for Three-Live Studio Bridge.

Invoked as:
  blender -b --factory-startup --python-exit-code 1 -P cycles_render.py -- request.json

Or via environment variables:
  STUDIO_CYCLES_REQUEST_FILE, STUDIO_CYCLES_OUT_FILE
"""

import array
import json
import math
import os
import re
import struct
import sys
import tempfile
import traceback


def _clamp(val, lo, hi, default):
    if isinstance(val, bool):
        return default
    try:
        n = float(val)
    except (TypeError, ValueError):
        return default
    if not math.isfinite(n):
        return default
    return max(lo, min(hi, n))


def _vec3(raw):
    if not isinstance(raw, (list, tuple)) or len(raw) != 3:
        return None
    out = []
    for item in raw:
        if isinstance(item, bool):
            return None
        try:
            n = float(item)
        except (TypeError, ValueError):
            return None
        if not math.isfinite(n):
            return None
        out.append(n)
    return out


def _gltf_to_blender(v):
    """Converts glTF/Three.js (+Y up, right-handed) meters to Blender (+Z up)."""
    return (v[0], -v[2], v[1])


MOOD_HOURS = {
    "midnight": 0.0,
    "dawn": 5.75,
    "sunrise": 6.5,
    "morning": 9.5,
    "noon": 12.0,
    "midday": 12.0,
    "day": 13.0,
    "afternoon": 15.0,
    "golden-hour": 17.5,
    "golden": 17.5,
    "sunset": 18.0,
    "blue-hour": 18.2,
    "dusk": 18.25,
    "twilight": 18.25,
    "night": 22.5,
}

GLASS_INCLUDE_RE = re.compile(r"(?:^|[^a-z])(?:glass|window|glazing|panes?)(?:$|[^a-z])")
GLASS_EXCLUDE_RE = re.compile(
    r"(?:^|[^a-z])(?:frame|frames|trim|sill|mullion|jamb|casing|shutter|panel|panels|"
    r"fiber|wood|metal|alum|aluminum|aluminium|steel|iron|handle|hardware|hinge|seal|gasket)(?:$|[^a-z])"
)


def _resolve_sun_elevation_deg(mood, time_of_day):
    hour = None
    if isinstance(time_of_day, (int, float)) and not isinstance(time_of_day, bool):
        f = float(time_of_day)
        if math.isfinite(f):
            hour = f % 24.0
    elif isinstance(time_of_day, str) and time_of_day.strip():
        tok = time_of_day.strip().lower()
        if tok in MOOD_HOURS:
            hour = MOOD_HOURS[tok]
        else:
            try:
                parsed = float(tok)
                if math.isfinite(parsed):
                    hour = parsed % 24.0
            except ValueError:
                pass
    if hour is None and isinstance(mood, str):
        key = mood.strip().lower()
        if key in MOOD_HOURS:
            hour = MOOD_HOURS[key]
    if hour is None:
        return 42.0
    # Smooth solar elevation curve matching daylight presets (peaks ~75 deg at 12:00).
    return 75.0 * math.sin(math.pi * (hour - 6.0) / 12.0)


def _ensure_node_tree(id_block):
    nt = getattr(id_block, "node_tree", None)
    if nt is None and hasattr(id_block, "use_nodes"):
        id_block.use_nodes = True
        nt = getattr(id_block, "node_tree", None)
    return nt


_UNSUPPORTED_STDLIB_EXTS = ("EXT_meshopt_compression", "KHR_meshopt_compression", "KHR_draco_mesh_compression")
_MESHOPT_STDLIB_EXTS = ("EXT_meshopt_compression", "KHR_meshopt_compression")
_MAX_ZERO_ACCESSOR_VALUES = 16_000_000
_MAX_IMPORT_OBJECTS = 500_000


def _is_int(v):
    return isinstance(v, int) and not isinstance(v, bool)


def _unsupported_ext_error(ext):
    return RuntimeError(
        f"Fallback GLB importer cannot decode {ext} (Blender's built-in glTF importer "
        "is unavailable because numpy is missing). Install an official Blender release "
        "with numpy, supply an uncompressed GLB (or compile with --compress=none), or use --cycles-cmd."
    )


def _import_glb_stdlib(bpy, Matrix, Quaternion, Vector, glb_path, tex_dir):
    """Minimal pure-stdlib GLB 2.0 importer fallback when Blender lacks numpy."""
    with open(glb_path, "rb") as fh:
        buf = fh.read()
    if len(buf) < 20 or buf[:4] != b"glTF":
        raise RuntimeError("Fallback GLB importer only supports binary .glb files")
    jlen, jtype = struct.unpack_from("<II", buf, 12)
    if jtype != 0x4E4F534A or 20 + jlen > len(buf):
        raise RuntimeError("Malformed GLB JSON chunk")
    gltf = json.loads(buf[20 : 20 + jlen].decode("utf-8"))
    if not isinstance(gltf, dict):
        raise RuntimeError("Malformed GLB JSON root")
    ext_req = gltf.get("extensionsRequired") or []
    if isinstance(ext_req, list):
        for ext in ext_req:
            if isinstance(ext, str) and ext in _UNSUPPORTED_STDLIB_EXTS:
                raise _unsupported_ext_error(ext)
    buffers = gltf.get("buffers") or []
    if isinstance(buffers, list) and buffers and isinstance(buffers[0], dict):
        if buffers[0].get("uri") is not None:
            raise RuntimeError("Fallback GLB importer does not support external buffer 0 URIs")
        b0_exts = buffers[0].get("extensions")
        if isinstance(b0_exts, dict):
            for mext in _MESHOPT_STDLIB_EXTS:
                if isinstance(b0_exts.get(mext), dict) and b0_exts[mext].get("fallback") is True:
                    raise _unsupported_ext_error(mext)
    bvs = gltf.get("bufferViews") or []
    for bv in bvs if isinstance(bvs, list) else []:
        bv_exts = bv.get("extensions") if isinstance(bv, dict) else None
        if isinstance(bv_exts, dict):
            for mext in _MESHOPT_STDLIB_EXTS:
                if mext in bv_exts:
                    raise _unsupported_ext_error(mext)
    for md in gltf.get("meshes") or []:
        for prim in (md.get("primitives") or []) if isinstance(md, dict) else []:
            p_exts = prim.get("extensions") if isinstance(prim, dict) else None
            if isinstance(p_exts, dict) and "KHR_draco_mesh_compression" in p_exts:
                raise _unsupported_ext_error("KHR_draco_mesh_compression")

    bin_off = 20 + jlen
    bin_view = memoryview(b"")
    if bin_off + 8 <= len(buf):
        blen, btype = struct.unpack_from("<II", buf, bin_off)
        if btype == 0x004E4942:
            if bin_off + 8 + blen > len(buf):
                raise RuntimeError("Malformed GLB binary chunk length")
            bin_view = memoryview(buf)[bin_off + 8 : bin_off + 8 + blen]

    comp_count = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}
    comp_fmt = {5120: ("b", 1), 5121: ("B", 1), 5122: ("h", 2), 5123: ("H", 2), 5125: ("I", 4), 5126: ("f", 4)}
    accs = gltf.get("accessors") or []

    def check_bv(bv_idx):
        if not isinstance(bvs, list) or not _is_int(bv_idx) or bv_idx < 0 or bv_idx >= len(bvs):
            raise RuntimeError(f"Fallback GLB importer encountered invalid bufferView index {bv_idx}")
        bv = bvs[bv_idx]
        if not isinstance(bv, dict):
            raise RuntimeError(f"Fallback GLB importer encountered malformed bufferView {bv_idx}")
        buf_idx = bv.get("buffer", 0)
        if not _is_int(buf_idx) or buf_idx != 0:
            raise RuntimeError(
                f"Fallback GLB importer only supports embedded GLB buffer 0 (got buffer {buf_idx})"
            )
        bv_exts = bv.get("extensions")
        if isinstance(bv_exts, dict):
            for mext in _MESHOPT_STDLIB_EXTS:
                if mext in bv_exts:
                    raise _unsupported_ext_error(mext)
        bv_off = bv.get("byteOffset", 0)
        bv_len = bv.get("byteLength", -1)
        if (
            not _is_int(bv_off)
            or not _is_int(bv_len)
            or bv_off < 0
            or bv_len < 0
            or bv_off + bv_len > len(bin_view)
        ):
            raise RuntimeError(f"Fallback GLB importer encountered out-of-bounds bufferView {bv_idx}")
        return bv, bv_off, bv_len

    def read_acc(idx):
        if not isinstance(accs, list) or not _is_int(idx) or idx < 0 or idx >= len(accs):
            raise RuntimeError(f"Fallback GLB importer encountered invalid accessor index {idx}")
        a = accs[idx]
        if not isinstance(a, dict):
            raise RuntimeError(f"Fallback GLB importer encountered malformed accessor {idx}")
        if "sparse" in a:
            raise RuntimeError("Fallback GLB importer does not support sparse glTF accessors")
        a_type = a.get("type")
        a_comp = a.get("componentType")
        if not isinstance(a_type, str) or not _is_int(a_comp) or a_type not in comp_count or a_comp not in comp_fmt:
            raise RuntimeError(f"Fallback GLB importer encountered unsupported accessor format at {idx}")
        cc = comp_count[a_type]
        cf, cs = comp_fmt[a_comp]
        cnt = a.get("count", 0)
        if not _is_int(cnt) or cnt < 0:
            raise RuntimeError(f"Fallback GLB importer encountered invalid accessor count at {idx}")
        if "bufferView" not in a:
            if cnt * cc > _MAX_ZERO_ACCESSOR_VALUES:
                raise RuntimeError(f"Fallback GLB importer rejected oversized accessor count at {idx}")
            return [0.0] * (cnt * cc)
        bv, bv_off, bv_len = check_bv(a["bufferView"])
        acc_off = a.get("byteOffset", 0)
        if not _is_int(acc_off) or acc_off < 0:
            raise RuntimeError(f"Fallback GLB importer encountered invalid accessor offset at {idx}")
        stride = bv.get("byteStride", cc * cs)
        if not _is_int(stride) or stride < cc * cs:
            raise RuntimeError(f"Fallback GLB importer encountered invalid byteStride at accessor {idx}")
        span = 0 if cnt == 0 else (cnt - 1) * stride + cc * cs
        if acc_off + span > bv_len:
            raise RuntimeError(f"Fallback GLB importer encountered out-of-bounds accessor slice at {idx}")
        off = bv_off + acc_off
        if stride == cc * cs:
            arr = array.array(cf)
            arr.frombytes(bin_view[off : off + cnt * cc * cs])
            if sys.byteorder != "little":
                arr.byteswap()
            vals = list(arr)
        else:
            vals = []
            fmt = "<" + cf * cc
            for i in range(cnt):
                vals.extend(struct.unpack_from(fmt, bin_view, off + i * stride))
        if a.get("normalized") and a["componentType"] != 5126:
            scale = {5120: 127.0, 5121: 255.0, 5122: 32767.0, 5123: 65535.0}.get(a["componentType"], 1.0)
            vals = [max(-1.0, v / scale) for v in vals]
        return vals

    # Extract embedded images lazily.
    img_cache = {}
    images = gltf.get("images") or []
    textures = gltf.get("textures") or []

    def load_tex_image(tex_idx, srgb=True):
        key = (tex_idx, srgb)
        if key in img_cache:
            return img_cache[key]
        if tex_idx < 0 or tex_idx >= len(textures):
            return None
        src = textures[tex_idx].get("source")
        if src is None or src < 0 or src >= len(images):
            return None
        im = images[src]
        if not isinstance(im, dict) or "bufferView" not in im:
            return None
        mime = im.get("mimeType")
        mime_l = mime.lower() if isinstance(mime, str) else "image/png"
        if "ktx" in mime_l:
            return None
        _bv, bv_off, bv_len = check_bv(im["bufferView"])
        ext = ".jpg" if "jpeg" in mime_l or "jpg" in mime_l else ".png"
        out_p = os.path.join(tex_dir, f"img_{src}{ext}")
        if not os.path.exists(out_p):
            with open(out_p, "wb") as tf:
                tf.write(bin_view[bv_off : bv_off + bv_len])
        bimg = bpy.data.images.load(out_p, check_existing=True)
        try:
            bimg.colorspace_settings.name = "sRGB" if srgb else "Non-Color"
        except TypeError:
            pass
        img_cache[key] = bimg
        return bimg

    # Build Principled BSDF materials.
    b_mats = []
    for mi, md in enumerate(gltf.get("materials") or []):
        mat = bpy.data.materials.new(md.get("name") or f"Material_{mi}")
        nt = _ensure_node_tree(mat)
        bsdf = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None) if nt else None
        if bsdf is None and nt is not None:
            nt.nodes.clear()
            out = nt.nodes.new("ShaderNodeOutputMaterial")
            bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
            nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
        pbr = md.get("pbrMetallicRoughness") or {}
        if bsdf is not None:
            bcf = pbr.get("baseColorFactor") or [1.0, 1.0, 1.0, 1.0]
            bsdf.inputs["Base Color"].default_value = (bcf[0], bcf[1], bcf[2], bcf[3])
            if "Alpha" in bsdf.inputs and md.get("alphaMode") in ("BLEND", "MASK"):
                bsdf.inputs["Alpha"].default_value = float(bcf[3])
            bsdf.inputs["Metallic"].default_value = float(pbr.get("metallicFactor", 1.0))
            bsdf.inputs["Roughness"].default_value = float(pbr.get("roughnessFactor", 1.0))
            bct = pbr.get("baseColorTexture")
            if isinstance(bct, dict) and isinstance(bct.get("index"), int):
                bi = load_tex_image(bct["index"], True)
                if bi is not None:
                    tn = nt.nodes.new("ShaderNodeTexImage")
                    tn.image = bi
                    nt.links.new(tn.outputs["Color"], bsdf.inputs["Base Color"])
            ef = md.get("emissiveFactor")
            em_sock = bsdf.inputs.get("Emission Color") or bsdf.inputs.get("Emission")
            if isinstance(ef, list) and len(ef) == 3 and em_sock is not None:
                em_sock.default_value = (ef[0], ef[1], ef[2], 1.0)
                es = bsdf.inputs.get("Emission Strength")
                if es is not None:
                    ext_es = (md.get("extensions") or {}).get("KHR_materials_emissive_strength") or {}
                    es.default_value = float(ext_es.get("emissiveStrength", 1.0))
            tr = (md.get("extensions") or {}).get("KHR_materials_transmission") or {}
            ts = bsdf.inputs.get("Transmission Weight") or bsdf.inputs.get("Transmission")
            if ts is not None and "transmissionFactor" in tr:
                ts.default_value = float(tr["transmissionFactor"])
        b_mats.append(mat)

    def node_local_mat(nd):
        if "matrix" in nd and len(nd["matrix"]) == 16:
            m = nd["matrix"]
            return Matrix((
                (m[0], m[4], m[8], m[12]),
                (m[1], m[5], m[9], m[13]),
                (m[2], m[6], m[10], m[14]),
                (m[3], m[7], m[11], m[15]),
            ))
        t = nd.get("translation") or [0.0, 0.0, 0.0]
        r = nd.get("rotation") or [0.0, 0.0, 0.0, 1.0]
        s = nd.get("scale") or [1.0, 1.0, 1.0]
        q = Quaternion((r[3], r[0], r[1], r[2]))
        return Matrix.LocRotScale(Vector(t), q, Vector(s))

    y_to_z = Matrix(((1, 0, 0, 0), (0, 0, -1, 0), (0, 1, 0, 0), (0, 0, 0, 1)))
    nodes = gltf.get("nodes") or []
    meshes = gltf.get("meshes") or []
    lights_ext = ((gltf.get("extensions") or {}).get("KHR_lights_punctual") or {}).get("lights") or []
    scene = bpy.context.scene
    linked_objects = 0
    visited_nodes = set()

    def validate_instancing(ni, nd_exts):
        if "EXT_mesh_gpu_instancing" not in nd_exts:
            return None
        inst_ext = nd_exts["EXT_mesh_gpu_instancing"]
        if not isinstance(inst_ext, dict):
            raise RuntimeError(f"Fallback GLB importer encountered malformed EXT_mesh_gpu_instancing on node {ni}")
        inst_attrs = inst_ext.get("attributes")
        if not isinstance(inst_attrs, dict) or not inst_attrs:
            raise RuntimeError(
                f"Fallback GLB importer requires non-empty EXT_mesh_gpu_instancing.attributes on node {ni}"
            )
        inst_count = None
        for attr_name, acc_i in inst_attrs.items():
            if not isinstance(accs, list) or not _is_int(acc_i) or acc_i < 0 or acc_i >= len(accs):
                raise RuntimeError(
                    f"Fallback GLB importer encountered invalid EXT_mesh_gpu_instancing {attr_name!r} accessor {acc_i}"
                )
            acc = accs[acc_i]
            if not isinstance(acc, dict):
                raise RuntimeError(
                    f"Fallback GLB importer encountered malformed EXT_mesh_gpu_instancing {attr_name!r} accessor {acc_i}"
                )
            cnt = acc.get("count")
            if not _is_int(cnt) or cnt < 0:
                raise RuntimeError(
                    f"Fallback GLB importer encountered invalid EXT_mesh_gpu_instancing {attr_name!r} count on node {ni}"
                )
            if inst_count is None:
                inst_count = cnt
            elif cnt != inst_count:
                raise RuntimeError(
                    f"Fallback GLB importer encountered mismatched EXT_mesh_gpu_instancing counts on node {ni} "
                    f"({inst_count} vs {cnt} for {attr_name!r})"
                )
            norm = acc.get("normalized")
            if attr_name in ("TRANSLATION", "SCALE"):
                if acc.get("type") != "VEC3" or acc.get("componentType") != 5126 or not (norm is None or norm is False):
                    raise RuntimeError(
                        f"Fallback GLB importer requires unnormalized FLOAT VEC3 for EXT_mesh_gpu_instancing {attr_name}"
                    )
            elif attr_name == "ROTATION":
                ct = acc.get("componentType")
                valid_rot = (ct == 5126 and (norm is None or norm is False)) or (ct in (5120, 5122) and norm is True)
                if acc.get("type") != "VEC4" or not valid_rot:
                    raise RuntimeError(
                        "Fallback GLB importer requires FLOAT or normalized BYTE/SHORT VEC4 for "
                        "EXT_mesh_gpu_instancing ROTATION"
                    )
        if inst_count > _MAX_IMPORT_OBJECTS or linked_objects + inst_count > _MAX_IMPORT_OBJECTS:
            raise RuntimeError(
                f"Fallback GLB importer exceeded max instance object limit ({_MAX_IMPORT_OBJECTS}) on node {ni}"
            )
        return (inst_count, inst_attrs)

    def materialize_instance_matrices(ni, inst_count, inst_attrs, world_g):
        t_vals = read_acc(inst_attrs["TRANSLATION"]) if "TRANSLATION" in inst_attrs else None
        r_vals = read_acc(inst_attrs["ROTATION"]) if "ROTATION" in inst_attrs else None
        s_vals = read_acc(inst_attrs["SCALE"]) if "SCALE" in inst_attrs else None
        if t_vals is not None and not all(math.isfinite(float(v)) for v in t_vals):
            raise RuntimeError(f"Fallback GLB importer encountered non-finite EXT_mesh_gpu_instancing TRANSLATION on node {ni}")
        if r_vals is not None and not all(math.isfinite(float(v)) for v in r_vals):
            raise RuntimeError(f"Fallback GLB importer encountered non-finite EXT_mesh_gpu_instancing ROTATION on node {ni}")
        if s_vals is not None and not all(math.isfinite(float(v)) for v in s_vals):
            raise RuntimeError(f"Fallback GLB importer encountered non-finite EXT_mesh_gpu_instancing SCALE on node {ni}")
        ident_t = Vector((0.0, 0.0, 0.0))
        ident_q = Quaternion((1.0, 0.0, 0.0, 0.0))
        ident_s = Vector((1.0, 1.0, 1.0))
        mats = []
        for ii in range(inst_count):
            t = Vector((float(t_vals[ii * 3]), float(t_vals[ii * 3 + 1]), float(t_vals[ii * 3 + 2]))) if t_vals is not None else ident_t
            if r_vals is not None:
                rx = float(r_vals[ii * 4])
                ry = float(r_vals[ii * 4 + 1])
                rz = float(r_vals[ii * 4 + 2])
                rw = float(r_vals[ii * 4 + 3])
                q_len2 = rx * rx + ry * ry + rz * rz + rw * rw
                if q_len2 > 1e-12:
                    inv_l = 1.0 / math.sqrt(q_len2)
                    q = Quaternion((rw * inv_l, rx * inv_l, ry * inv_l, rz * inv_l))
                else:
                    q = ident_q
            else:
                q = ident_q
            s = Vector((float(s_vals[ii * 3]), float(s_vals[ii * 3 + 1]), float(s_vals[ii * 3 + 2]))) if s_vals is not None else ident_s
            mats.append(y_to_z @ (world_g @ Matrix.LocRotScale(t, q, s)))
        return mats

    def visit(ni, parent_m):
        nonlocal linked_objects
        if not _is_int(ni) or ni < 0 or ni >= len(nodes) or ni in visited_nodes:
            return
        visited_nodes.add(ni)
        nd = nodes[ni]
        if not isinstance(nd, dict):
            return
        world_g = parent_m @ node_local_mat(nd)
        world_b = y_to_z @ world_g
        nd_exts = nd.get("extensions")
        if not isinstance(nd_exts, dict):
            nd_exts = {}
        if _is_int(nd.get("mesh")) and 0 <= nd["mesh"] < len(meshes):
            inst_spec = validate_instancing(ni, nd_exts)
            inst_mats = None
            mesh_def = meshes[nd["mesh"]]
            raw_name = nd.get("name")
            base_name = raw_name[:128] if isinstance(raw_name, str) and raw_name else "Mesh"
            prims = (mesh_def.get("primitives") or []) if isinstance(mesh_def, dict) else []
            if inst_spec is not None and inst_spec[0] == 0:
                prims = []
            for pi, prim in enumerate(prims):
                attrs = prim.get("attributes") if isinstance(prim, dict) else None
                if not isinstance(attrs, dict) or "POSITION" not in attrs or prim.get("mode", 4) != 4:
                    continue
                pos_idx = attrs["POSITION"]
                if (
                    not _is_int(pos_idx)
                    or pos_idx < 0
                    or pos_idx >= len(accs)
                    or not isinstance(accs[pos_idx], dict)
                    or accs[pos_idx].get("type") != "VEC3"
                ):
                    raise RuntimeError(f"Fallback GLB importer requires VEC3 POSITION accessor (got {pos_idx})")
                pos = read_acc(pos_idx)
                n_verts = len(pos) // 3
                if n_verts == 0:
                    continue
                if not all(math.isfinite(float(c)) for c in pos):
                    raise RuntimeError("Fallback GLB importer encountered non-finite vertex positions")
                verts = [(float(pos[i * 3]), float(pos[i * 3 + 1]), float(pos[i * 3 + 2])) for i in range(n_verts)]
                if "indices" in prim:
                    idx_i = prim["indices"]
                    if (
                        not _is_int(idx_i)
                        or idx_i < 0
                        or idx_i >= len(accs)
                        or not isinstance(accs[idx_i], dict)
                        or accs[idx_i].get("type") != "SCALAR"
                        or accs[idx_i].get("componentType") not in (5121, 5123, 5125)
                        or accs[idx_i].get("normalized")
                    ):
                        raise RuntimeError(
                            f"Fallback GLB importer requires unnormalized integer SCALAR indices (got {idx_i})"
                        )
                    inds = [int(x) for x in read_acc(idx_i)]
                else:
                    inds = list(range(n_verts))
                faces = []
                for i in range(0, len(inds) - 2, 3):
                    a, b, c = inds[i], inds[i + 1], inds[i + 2]
                    if a < 0 or b < 0 or c < 0 or a >= n_verts or b >= n_verts or c >= n_verts:
                        raise RuntimeError(
                            f"Fallback GLB importer encountered out-of-range vertex index ({a}, {b}, {c}) >= {n_verts}"
                        )
                    if a != b and b != c and c != a:
                        faces.append((a, b, c))
                if not faces:
                    continue
                n_needed = 1 if inst_spec is None else inst_spec[0]
                if linked_objects + n_needed > _MAX_IMPORT_OBJECTS:
                    raise RuntimeError(
                        f"Fallback GLB importer exceeded max object limit ({_MAX_IMPORT_OBJECTS}) on node {ni}"
                    )
                if inst_spec is not None and inst_mats is None:
                    inst_mats = materialize_instance_matrices(ni, inst_spec[0], inst_spec[1], world_g)
                me = bpy.data.meshes.new(f"{base_name}_{pi}")
                me.from_pydata(verts, [], faces)
                if "TEXCOORD_0" in attrs:
                    uvs = read_acc(attrs["TEXCOORD_0"])
                    uv_layer = me.uv_layers.new(name="UVMap")
                    for li, loop in enumerate(me.loops):
                        vi = loop.vertex_index
                        if vi * 2 + 1 < len(uvs):
                            uv_layer.data[li].uv = (uvs[vi * 2], 1.0 - uvs[vi * 2 + 1])
                mi = prim.get("material")
                if isinstance(mi, int) and not isinstance(mi, bool) and 0 <= mi < len(b_mats):
                    me.materials.append(b_mats[mi])
                me.update()
                if inst_spec is None:
                    obj = bpy.data.objects.new(f"{base_name}_{pi}", me)
                    obj.matrix_world = world_b
                    scene.collection.objects.link(obj)
                    linked_objects += 1
                else:
                    for ii, mat_b in enumerate(inst_mats):
                        obj = bpy.data.objects.new(f"{base_name}_{pi}_inst_{ii}", me)
                        obj.matrix_world = mat_b
                        scene.collection.objects.link(obj)
                    linked_objects += len(inst_mats)
        kl = nd_exts.get("KHR_lights_punctual")
        if not isinstance(kl, dict):
            kl = {}
        if isinstance(kl.get("light"), int) and 0 <= kl["light"] < len(lights_ext):
            ld = lights_ext[kl["light"]]
            lt = str(ld.get("type", "point")).upper()
            if lt in ("POINT", "SPOT", "DIRECTIONAL"):
                b_type = "SUN" if lt == "DIRECTIONAL" else lt
                l_data = bpy.data.lights.new(ld.get("name") or f"Light_{ni}", type=b_type)
                col = ld.get("color") or [1.0, 1.0, 1.0]
                l_data.color = (col[0], col[1], col[2])
                inten = float(ld.get("intensity", 1.0))
                l_data.energy = inten if b_type == "SUN" else inten * 4.0 * math.pi
                if b_type == "SPOT":
                    sp = ld.get("spot") or {}
                    outer = float(sp.get("outerConeAngle", math.pi / 4.0))
                    inner = float(sp.get("innerConeAngle", 0.0))
                    l_data.spot_size = max(0.01, min(math.pi, outer * 2.0))
                    l_data.spot_blend = max(0.0, min(1.0, 1.0 - (inner / outer))) if outer > 1e-4 else 0.0
                l_obj = bpy.data.objects.new(l_data.name, l_data)
                l_obj.matrix_world = world_b
                scene.collection.objects.link(l_obj)
        for ci in nd.get("children") or []:
            visit(ci, world_g)

    scenes = gltf.get("scenes") or []
    s_idx = gltf.get("scene", 0)
    roots = scenes[s_idx].get("nodes", []) if isinstance(s_idx, int) and 0 <= s_idx < len(scenes) else []
    ident = Matrix.Identity(4)
    for ri in roots:
        visit(ri, ident)


def _setup_transparent_glass(bpy):
    """Make architectural glass transparent to Cycles shadow rays so interiors stay lit."""
    for mat in bpy.data.materials:
        nt = getattr(mat, "node_tree", None)
        if nt is None:
            continue
        name_l = mat.name.lower()
        bsdf = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None)
        out = next((n for n in nt.nodes if n.type == "OUTPUT_MATERIAL"), None)
        if not bsdf or not out:
            continue
        trans_sock = bsdf.inputs.get("Transmission Weight") or bsdf.inputs.get("Transmission")
        alpha_sock = bsdf.inputs.get("Alpha")
        rough_sock = bsdf.inputs.get("Roughness")
        metal_sock = bsdf.inputs.get("Metallic")
        trans_val = float(trans_sock.default_value) if trans_sock and not trans_sock.is_linked else 0.0
        alpha_val = float(alpha_sock.default_value) if alpha_sock and not alpha_sock.is_linked else 1.0
        rough_val = float(rough_sock.default_value) if rough_sock and not rough_sock.is_linked else 0.5
        metal_val = float(metal_sock.default_value) if metal_sock and not metal_sock.is_linked else 0.0
        is_named_glass = (
            bool(GLASS_INCLUDE_RE.search(name_l))
            and not bool(GLASS_EXCLUDE_RE.search(name_l))
            and metal_val < 0.25
            and (alpha_val < 0.99 or trans_val > 0.05)
        )
        is_phys_glass = trans_val > 0.3 or (alpha_val < 0.7 and rough_val < 0.25 and metal_val < 0.2)
        if not (is_named_glass or is_phys_glass):
            continue
        surf_in = out.inputs.get("Surface")
        if not surf_in or not surf_in.is_linked:
            continue
        orig_from = surf_in.links[0].from_socket
        lp = nt.nodes.new("ShaderNodeLightPath")
        tp = nt.nodes.new("ShaderNodeBsdfTransparent")
        tp.inputs["Color"].default_value = (0.98, 0.99, 1.0, 1.0)
        mix = nt.nodes.new("ShaderNodeMixShader")
        nt.links.new(lp.outputs["Is Shadow Ray"], mix.inputs["Fac"])
        nt.links.new(orig_from, mix.inputs[1])
        nt.links.new(tp.outputs["BSDF"], mix.inputs[2])
        nt.links.new(mix.outputs["Shader"], surf_in)


def _setup_world(bpy, scene, mood, time_of_day):
    world = bpy.data.worlds.new("StudioWorld")
    scene.world = world
    nt = _ensure_node_tree(world)
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputWorld")
    bg = nt.nodes.new("ShaderNodeBackground")
    nt.links.new(bg.outputs["Background"], out.inputs["Surface"])

    elev_deg = _resolve_sun_elevation_deg(mood, time_of_day)
    if elev_deg > 2.0:
        sky = nt.nodes.new("ShaderNodeTexSky")
        # Blender 5.0 replaced NISHITA with MULTIPLE_SCATTERING.
        try:
            sky.sky_type = "MULTIPLE_SCATTERING"
        except TypeError:
            sky.sky_type = "NISHITA"
        if hasattr(sky, "sun_disc"):
            sky.sun_disc = True
        if hasattr(sky, "sun_elevation"):
            sky.sun_elevation = math.radians(max(2.0, min(85.0, elev_deg)))
        if hasattr(sky, "sun_rotation"):
            sky.sun_rotation = math.radians(145.0)
        if hasattr(sky, "air_density"):
            sky.air_density = 1.0
        if hasattr(sky, "aerosol_density"):
            sky.aerosol_density = 1.0
        elif hasattr(sky, "dust_density"):
            sky.dust_density = 1.0
        # Calibrated for Blender 5.0 MULTIPLE_SCATTERING so an 18% grey diffuse
        # plane lands near ~0.48 sRGB under AgX at exposure 0.0 (avoiding ~4-stop clip).
        t_high = max(0.0, min(1.0, (elev_deg - 4.0) / 36.0))
        bg.inputs["Strength"].default_value = 0.055 * (1.0 - t_high) + 0.018 * t_high
        nt.links.new(sky.outputs["Color"], bg.inputs["Color"])
    elif elev_deg > -10.0:
        t = (elev_deg + 10.0) / 12.0
        bg.inputs["Color"].default_value = (0.015 + 0.04 * t, 0.028 + 0.06 * t, 0.075 + 0.14 * t, 1.0)
        bg.inputs["Strength"].default_value = 0.35 + 0.45 * t
    else:
        bg.inputs["Color"].default_value = (0.004, 0.007, 0.018, 1.0)
        bg.inputs["Strength"].default_value = 0.18


def _scene_bounds_blender(bpy, Vector):
    bpy.context.view_layer.update()
    mn = Vector((math.inf, math.inf, math.inf))
    mx = Vector((-math.inf, -math.inf, -math.inf))
    found = False
    for obj in bpy.context.scene.objects:
        if obj.type != "MESH":
            continue
        for corner in obj.bound_box:
            wc = obj.matrix_world @ Vector(corner)
            mn.x = min(mn.x, wc.x)
            mn.y = min(mn.y, wc.y)
            mn.z = min(mn.z, wc.z)
            mx.x = max(mx.x, wc.x)
            mx.y = max(mx.y, wc.y)
            mx.z = max(mx.z, wc.z)
            found = True
    if not found:
        return Vector((-1.0, -1.0, 0.0)), Vector((1.0, 1.0, 2.0))
    return mn, mx


def main():
    import bpy
    from mathutils import Matrix, Quaternion, Vector

    argv = sys.argv
    req_path = os.environ.get("STUDIO_CYCLES_REQUEST_FILE", "").strip()
    if "--" in argv:
        tail = argv[argv.index("--") + 1 :]
        if tail:
            req_path = tail[0]
    if not req_path or not os.path.isfile(req_path):
        raise RuntimeError("Missing cycles request JSON file")
    with open(req_path, "r", encoding="utf-8") as fh:
        req = json.load(fh)
    if not isinstance(req, dict):
        raise RuntimeError("Cycles request JSON must be an object")

    glb_path = str(req.get("glbPath") or os.environ.get("STUDIO_CYCLES_GLB_FILE") or "").strip()
    out_path = str(req.get("outputPath") or os.environ.get("STUDIO_CYCLES_OUT_FILE") or "").strip()
    if not glb_path or not os.path.isfile(glb_path):
        raise RuntimeError(f"GLB file not found: {glb_path}")
    if not out_path:
        raise RuntimeError("outputPath is required")

    width = int(round(_clamp(req.get("width"), 64, 4096, 1280)))
    height = int(round(_clamp(req.get("height"), 64, 4096, 960)))
    samples = int(round(_clamp(req.get("samples"), 1, 512, 64)))
    fov_deg = _clamp(req.get("fovDeg"), 10.0, 120.0, 30.0)
    lens_shift_y = _clamp(req.get("lensShiftY"), -0.5, 0.5, 0.0)
    mood = req.get("mood")
    time_of_day = req.get("timeOfDay")
    raw_exp = req.get("exposure")
    exposure_lin = None
    if isinstance(raw_exp, (int, float)) and not isinstance(raw_exp, bool) and math.isfinite(float(raw_exp)):
        exposure_lin = max(0.05, min(8.0, float(raw_exp)))

    # Clear factory startup objects.
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)

    with tempfile.TemporaryDirectory(prefix="cycles-tex-") as tex_dir:
        try:
            bpy.ops.import_scene.gltf(filepath=glb_path)
        except Exception as exc:
            if "numpy" in str(exc) or isinstance(exc, ModuleNotFoundError):
                _import_glb_stdlib(bpy, Matrix, Quaternion, Vector, glb_path, tex_dir)
            else:
                raise
        bpy.context.view_layer.update()
        scene = bpy.context.scene

        _setup_transparent_glass(bpy)
        _setup_world(bpy, scene, mood, time_of_day)

        pos_g = _vec3(req.get("position"))
        tgt_g = _vec3(req.get("target"))
        orbit_spec = req.get("orbitSpec") if isinstance(req.get("orbitSpec"), dict) else None
        if pos_g is not None and tgt_g is not None:
            pos_b = Vector(_gltf_to_blender(pos_g))
            tgt_b = Vector(_gltf_to_blender(tgt_g))
        else:
            mn, mx = _scene_bounds_blender(bpy, Vector)
            center = (mn + mx) * 0.5
            radius = max(0.5, (mx - mn).length * 0.5)
            auto_dist = radius / max(0.1, math.sin(math.radians(fov_deg * 0.5)))
            tgt_b = Vector(_gltf_to_blender(tgt_g)) if tgt_g is not None else center
            if orbit_spec is not None:
                theta = _clamp(orbit_spec.get("theta"), -1e6, 1e6, math.radians(45.0))
                phi = _clamp(orbit_spec.get("phi"), 0.01, math.pi - 0.01, math.radians(70.0))
                raw_r = orbit_spec.get("radius")
                r = (
                    float(raw_r)
                    if isinstance(raw_r, (int, float))
                    and not isinstance(raw_r, bool)
                    and math.isfinite(float(raw_r))
                    and float(raw_r) > 1e-4
                    else auto_dist
                )
                off_g = (
                    r * math.sin(phi) * math.sin(theta),
                    r * math.cos(phi),
                    r * math.sin(phi) * math.cos(theta),
                )
                pos_b = tgt_b + Vector(_gltf_to_blender(off_g))
            else:
                pos_b = tgt_b + Vector((auto_dist * 0.65, -auto_dist * 0.65, auto_dist * 0.35))

        direction = tgt_b - pos_b
        if direction.length < 1e-5:
            pos_b = tgt_b + Vector((0.0, -3.0, 0.8))
            direction = tgt_b - pos_b

        cam_data = bpy.data.cameras.new("StudioCamera")
        cam_data.lens_unit = "FOV"
        cam_data.sensor_fit = "VERTICAL"
        cam_data.angle = math.radians(fov_deg)
        cam_data.shift_y = lens_shift_y
        cam_data.clip_start = 0.05
        cam_data.clip_end = 2000.0
        cam_obj = bpy.data.objects.new("StudioCamera", cam_data)
        scene.collection.objects.link(cam_obj)
        cam_obj.location = pos_b
        cam_obj.rotation_euler = direction.normalized().to_track_quat("-Z", "Y").to_euler()
        scene.camera = cam_obj

        scene.render.engine = "CYCLES"
        scene.cycles.device = "CPU"
        scene.cycles.samples = samples
        scene.cycles.use_adaptive_sampling = True
        scene.cycles.adaptive_threshold = 0.02
        scene.cycles.max_bounces = 8
        scene.cycles.diffuse_bounces = 4
        scene.cycles.glossy_bounces = 4
        scene.cycles.transmission_bounces = 6
        scene.cycles.transparent_max_bounces = 8
        scene.cycles.sample_clamp_indirect = 10.0
        denoiser_items = [i.identifier for i in scene.cycles.bl_rna.properties["denoiser"].enum_items]
        if "OPENIMAGEDENOISE" in denoiser_items:
            scene.cycles.use_denoising = True
            scene.cycles.denoiser = "OPENIMAGEDENOISE"
        else:
            scene.cycles.use_denoising = False

        vt_items = [i.identifier for i in scene.view_settings.bl_rna.properties["view_transform"].enum_items]
        if "AgX" in vt_items:
            scene.view_settings.view_transform = "AgX"
        elif "Filmic" in vt_items:
            scene.view_settings.view_transform = "Filmic"
        scene.view_settings.exposure = math.log2(exposure_lin) if exposure_lin is not None else 0.0

        scene.render.resolution_x = width
        scene.render.resolution_y = height
        scene.render.resolution_percentage = 100
        scene.render.image_settings.file_format = "PNG"
        scene.render.image_settings.color_mode = "RGBA"
        scene.render.use_file_extension = False
        os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
        scene.render.filepath = out_path
        bpy.ops.render.render(write_still=True)


if __name__ == "__main__":
    try:
        main()
    except Exception:
        traceback.print_exc()
        sys.exit(1)
