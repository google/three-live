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

"""End-to-end tests for `mjcf_to_glb.py` + MuJoCo `mj_forward()` vs `three-live-robotics-core`."""

from __future__ import annotations

import json
import math
import os
import struct
import subprocess
import sys
import tempfile
import unittest

import mujoco
import numpy as np

from mjcf_to_glb import (
    Q_ROS_TO_GLTF_FRONT_X,
    Q_ROS_TO_GLTF_FRONT_Z,
    convert_mjcf_to_glb,
    encode_png,
    mj_quat_to_gltf,
    quat_mul,
    quat_normalize,
    quat_rotate,
)

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "../../.."))


def find_validate_glb() -> str:
    exe = "validate_glb.exe" if sys.platform == "win32" else "validate_glb"
    for profile in ("debug", "release"):
        cand = os.path.join(REPO_ROOT, "target", profile, "examples", exe)
        if os.path.exists(cand):
            return cand
    raise RuntimeError(
        "validate_glb binary not found; build with: cargo build --locked -p three-live-robotics-core --example validate_glb"
    )


def assert_valid_glb_binary(glb: bytes) -> dict:
    assert len(glb) >= 20 and len(glb) % 4 == 0
    assert glb[:4] == b"glTF"
    ver, total = struct.unpack_from("<II", glb, 4)
    assert ver == 2 and total == len(glb)
    jlen, jtype = struct.unpack_from("<II", glb, 12)
    assert jtype == 0x4E4F534A and jlen % 4 == 0
    gltf = json.loads(glb[20 : 20 + jlen].decode("utf-8"))
    bin_off = 20 + jlen
    bin_len = 0
    if bin_off < len(glb):
        bin_len, btype = struct.unpack_from("<II", glb, bin_off)
        assert btype == 0x004E4942 and bin_len % 4 == 0 and bin_off + 8 + bin_len == len(glb)
    for bv in gltf.get("bufferViews", []):
        assert bv["byteLength"] > 0 and bv.get("byteOffset", 0) % 4 == 0
        assert bv.get("byteOffset", 0) + bv["byteLength"] <= bin_len
    return gltf


def quat_angle_err(a: list[float], b: list[float]) -> float:
    ax, ay, az, aw = -a[0], -a[1], -a[2], a[3]
    bx, by, bz, bw = b
    rx = aw * bx + ax * bw + ay * bz - az * by
    ry = aw * by - ax * bz + ay * bw + az * bx
    rz = aw * bz + ax * by - ay * bx + az * bw
    rw = aw * bw - ax * bx - ay * by - az * bz
    return 2.0 * math.atan2(math.sqrt(rx * rx + ry * ry + rz * rz), abs(rw))


def validate_with_rust(glb: bytes, tmpdir: str, name: str, joints: list[float] | None = None) -> dict:
    p = os.path.join(tmpdir, f"{name}.glb")
    with open(p, "wb") as f:
        f.write(glb)
    cmd = [find_validate_glb(), p]
    if joints is not None:
        cmd.extend(["--joints", ",".join(str(v) for v in joints)])
    out = subprocess.check_output(cmd, text=True)
    return json.loads(out)


class MjcfConverterTest(unittest.TestCase):
    def test_primitives_texture_mimic_sites_collision_and_physics(self) -> None:
        xml = """<mujoco model="all_features">
  <compiler angle="radian"/>
  <asset>
    <texture name="checker" type="2d" builtin="checker" width="8" height="8" rgb1="0.9 0.2 0.1" rgb2="0.1 0.2 0.9"/>
    <material name="tex_mat" texture="checker" rgba="1 1 1 1" roughness="0.4" metallic="0.2"/>
  </asset>
  <worldbody>
    <geom name="floor" type="plane" size="5 5 0.1"/>
    <body name="base" pos="0 0 0.1">
      <geom name="base_vis" type="box" size="0.2 0.1 0.05" material="tex_mat" group="2" contype="0" conaffinity="0"/>
      <geom name="base_col" type="box" size="0.21 0.11 0.06" group="3" contype="1" conaffinity="1"/>
      <body name="arm" pos="0 0 0.1">
        <joint name="j_rot" type="hinge" axis="0 0 1" limited="true" range="-1.57 1.57"/>
        <geom name="arm_cyl" type="cylinder" size="0.04 0.2" group="2" contype="0" conaffinity="0"/>
        <geom name="arm_cap" type="capsule" pos="0.1 0 0" size="0.02 0.08" group="2" contype="0" conaffinity="0"/>
        <geom name="arm_ell" type="ellipsoid" pos="-0.1 0 0" size="0.03 0.04 0.05" group="2" contype="0" conaffinity="0"/>
        <geom name="arm_sph" type="sphere" pos="0 0.1 0" size="0.03" group="2" contype="0" conaffinity="0"/>
        <site name="tool0" pos="0 0 0.25" euler="0 1.5707963267948966 0"/>
        <body name="finger1" pos="0 0.02 0.2">
          <joint name="f1" type="slide" axis="0 1 0" limited="true" range="0 0.05"/>
          <geom type="box" size="0.01 0.01 0.03" group="2" contype="0" conaffinity="0"/>
        </body>
        <body name="finger2" pos="0 -0.02 0.2">
          <joint name="f2" type="slide" axis="0 -1 0" limited="true" range="0 0.05"/>
          <geom type="box" size="0.01 0.01 0.03" group="2" contype="0" conaffinity="0"/>
        </body>
      </body>
    </body>
  </worldbody>
  <equality>
    <joint joint1="f2" joint2="f1" polycoef="0 1 0 0 0"/>
  </equality>
</mujoco>
"""
        with tempfile.TemporaryDirectory() as tmp:
            xml_path = os.path.join(tmp, "all_features.xml")
            with open(xml_path, "w", encoding="utf-8") as f:
                f.write(xml)

            glb, _, stats = convert_mjcf_to_glb(xml_path, include_collision=True, physics=True)
            gltf = assert_valid_glb_binary(glb)
            self.assertEqual(stats.movable_joint_count, 3)
            self.assertEqual(stats.mimic_joint_count, 1)
            self.assertEqual(stats.frame_count, 1)
            self.assertIn("KHR_node_visibility", gltf["extensionsUsed"])
            self.assertIn("ANDROID_xr_scenecore", gltf["extensionsUsed"])
            self.assertEqual(len(gltf["images"]), 1)
            self.assertEqual(gltf["images"][0]["mimeType"], "image/png")

            # Verify physics xr.joint.axis for ROS +Z hinge is rotated to glTF +Y [0, 1, 0].
            arm_node = next(n for n in gltf["nodes"] if n.get("name") == "arm")
            self.assertAlmostEqual(arm_node["extras"]["xr"]["joint"]["axis"][1], 1.0, places=9)
            self.assertIn("tool0", arm_node["extras"]["frames"])

            # Verify Rust FK matches live MuJoCo mj_forward()!
            q_in = [0.7, 0.03, 0.0]
            rep = validate_with_rust(glb, tmp, "all_features", q_in)
            self.assertAlmostEqual(rep["effectiveJointValues"][2], 0.03, places=12)

            m = mujoco.MjModel.from_xml_path(xml_path)
            d = mujoco.MjData(m)
            d.qpos[0], d.qpos[1], d.qpos[2] = 0.7, 0.03, 0.03
            mujoco.mj_forward(m, d)
            tool_mj_pos = quat_rotate(Q_ROS_TO_GLTF_FRONT_Z, d.site_xpos[0].tolist())
            tool_rust_pos = rep["frameWorldPoses"][0][:3]
            err = math.dist(tool_mj_pos, tool_rust_pos)
            self.assertLess(err, 1e-12)

            # Verify --front-axis=x
            glb_x, _, _ = convert_mjcf_to_glb(xml_path, front_axis="x")
            gltf_x = assert_valid_glb_binary(glb_x)
            for a, b in zip(gltf_x["nodes"][0]["rotation"], Q_ROS_TO_GLTF_FRONT_X):
                self.assertAlmostEqual(a, b, places=12)
            validate_with_rust(glb_x, tmp, "all_features_x")

    def test_multi_dof_offset_jnt_pos_and_nonzero_qpos0_match_mujoco_exactly(self) -> None:
        from generate_fk_goldens import MULTI_DOF_GIMBAL_XML

        with tempfile.TemporaryDirectory() as tmp:
            xml_path = os.path.join(tmp, "gimbal.xml")
            with open(xml_path, "w", encoding="utf-8") as f:
                f.write(MULTI_DOF_GIMBAL_XML)

            glb, _, stats = convert_mjcf_to_glb(xml_path)
            assert_valid_glb_binary(glb)
            self.assertEqual(stats.movable_joint_count, 3)
            self.assertEqual(stats.frame_count, 1)

            q = [0.6, -0.45, 0.28]
            rep = validate_with_rust(glb, tmp, "gimbal", q)

            m = mujoco.MjModel.from_xml_path(xml_path)
            d = mujoco.MjData(m)
            d.qpos[:] = q
            mujoco.mj_forward(m, d)

            # Check EVERY body AND the site match MuJoCo to <= 1e-12!
            link_pose_by_id = {
                meta["semanticId"]: pose for meta, pose in zip(rep["links"], rep["linkWorldPoses"])
            }
            for b in range(1, m.nbody):
                bname = mujoco.mj_id2name(m, mujoco.mjtObj.mjOBJ_BODY, b)
                mj_p = quat_rotate(Q_ROS_TO_GLTF_FRONT_Z, d.xpos[b].tolist())
                mj_q = quat_normalize(quat_mul(Q_ROS_TO_GLTF_FRONT_Z, mj_quat_to_gltf(d.xquat[b])))
                rp = link_pose_by_id[bname]
                self.assertLess(math.dist(mj_p, rp[:3]), 1e-12, f"body {bname} position mismatch")
                self.assertLess(quat_angle_err(mj_q, rp[3:]), 1e-12, f"body {bname} rotation mismatch")

            mj_sp = quat_rotate(Q_ROS_TO_GLTF_FRONT_Z, d.site_xpos[0].tolist())
            q_wxyz = np.zeros(4, dtype=np.float64)
            mujoco.mju_mat2Quat(q_wxyz, d.site_xmat[0].reshape(9))
            mj_sq = quat_normalize(quat_mul(Q_ROS_TO_GLTF_FRONT_Z, mj_quat_to_gltf(q_wxyz)))
            rf = rep["frameWorldPoses"][0]
            self.assertLess(math.dist(mj_sp, rf[:3]), 1e-12)
            self.assertLess(quat_angle_err(mj_sq, rf[3:]), 1e-12)

    def test_textured_obj_mesh_uv_orientation_and_negative_scale(self) -> None:
        """Regression test for H1, M3, & M5: OBJ mesh UVs are NOT double-flipped, 1ch/4ch textures work, and negative scale stays valid."""
        # Box where every top vertex (+Z=+0.5) has OBJ vt_v=1 and every bottom vertex (-Z=-0.5) has OBJ vt_v=0.
        obj_text = """v -0.5 -0.2 -0.5
v  0.5 -0.2 -0.5
v  0.5 -0.2  0.5
v -0.5 -0.2  0.5
v -0.5  0.2 -0.5
v  0.5  0.2 -0.5
v  0.5  0.2  0.5
v -0.5  0.2  0.5
vt 0 0
vt 1 0
vt 1 1
vt 0 1
vn 0 -1 0
vn 0 1 0
f 1/1/1 2/2/1 3/3/1
f 1/1/1 3/3/1 4/4/1
f 6/1/2 5/2/2 8/3/2
f 6/1/2 8/3/2 7/4/2
f 5/1/1 1/2/1 4/3/1
f 5/1/1 4/3/1 8/4/1
f 2/1/1 6/2/1 7/3/1
f 2/1/1 7/3/1 3/4/1
f 4/4/1 3/3/1 7/3/1
f 4/4/1 7/3/1 8/4/1
f 5/1/1 6/2/1 2/2/1
f 5/1/1 2/2/1 1/1/1
"""
        # 2x2 PNG: row 0 (top, glTF v=0) = RED (alpha=128), row 1 (bottom, glTF v=1) = BLUE (alpha=255).
        rgba = np.array(
            [
                [[255, 0, 0, 128], [255, 0, 0, 255]],
                [[0, 0, 255, 255], [0, 0, 255, 255]],
            ],
            dtype=np.uint8,
        )
        png_bytes = encode_png(rgba, 2, 2, 4)
        xml = """<mujoco model="mesh_uv">
  <asset>
    <texture name="t_rgba" type="2d" nchannel="4" file="tex.png"/>
    <texture name="t_gray" type="2d" nchannel="1" file="tex.png"/>
    <material name="m_rgba" rgba="1 1 1 1"><layer role="rgba" texture="t_rgba"/></material>
    <material name="m_gray" rgba="1 1 1 1"><layer role="rgb" texture="t_gray"/></material>
    <mesh name="quad" file="quad.obj" scale="-1 1 1"/>
  </asset>
  <worldbody>
    <body name="b0">
      <geom type="mesh" mesh="quad" material="m_rgba"/>
      <geom type="box" pos="1 0 0" size="0.1 0.1 0.1" material="m_gray"/>
    </body>
  </worldbody>
</mujoco>
"""
        with tempfile.TemporaryDirectory() as tmp:
            with open(os.path.join(tmp, "quad.obj"), "w", encoding="utf-8") as f:
                f.write(obj_text)
            with open(os.path.join(tmp, "tex.png"), "wb") as f:
                f.write(png_bytes)
            xml_path = os.path.join(tmp, "mesh_uv.xml")
            with open(xml_path, "w", encoding="utf-8") as f:
                f.write(xml)

            glb, _, _ = convert_mjcf_to_glb(xml_path)
            gltf = assert_valid_glb_binary(glb)
            # RGBA texture with alpha < 255 must enable BLEND, and 1-channel grayscale must embed cleanly (M3).
            mat_rgba = next(m for m in gltf["materials"] if m.get("name") == "m_rgba")
            mat_gray = next(m for m in gltf["materials"] if m.get("name") == "m_gray")
            self.assertEqual(mat_rgba.get("alphaMode"), "BLEND")
            self.assertIn("baseColorTexture", mat_gray["pbrMetallicRoughness"])
            self.assertEqual(len(gltf["images"]), 2)

            # Read back POSITION and TEXCOORD_0 from BIN chunk and verify top (+Z=+0.5) has v=0 (RED),
            # NOT double-flipped to v=1 (H1)!
            jlen = struct.unpack_from("<I", glb, 12)[0]
            bin_off = 20 + jlen + 8
            prim = gltf["meshes"][0]["primitives"][0]
            pos_acc = gltf["accessors"][prim["attributes"]["POSITION"]]
            uv_acc = gltf["accessors"][prim["attributes"]["TEXCOORD_0"]]
            pos_bv = gltf["bufferViews"][pos_acc["bufferView"]]
            uv_bv = gltf["bufferViews"][uv_acc["bufferView"]]
            pos = np.frombuffer(glb, dtype=np.float32, count=pos_acc["count"] * 3, offset=bin_off + pos_bv["byteOffset"]).reshape((-1, 3))
            uv = np.frombuffer(glb, dtype=np.float32, count=uv_acc["count"] * 2, offset=bin_off + uv_bv["byteOffset"]).reshape((-1, 2))
            gnode = next(n for n in gltf["nodes"] if n.get("mesh") == 0)
            gq = gnode.get("rotation", [0.0, 0.0, 0.0, 1.0])
            gt = gnode.get("translation", [0.0, 0.0, 0.0])
            body_z = [quat_rotate(gq, p.tolist())[2] + gt[2] for p in pos]
            top_v = [uv[i, 1] for i, z in enumerate(body_z) if z > 0.25]
            bot_v = [uv[i, 1] for i, z in enumerate(body_z) if z < -0.25]
            self.assertTrue(top_v and all(abs(v - 0.0) < 1e-5 for v in top_v), f"expected top v=0, got {top_v}")
            self.assertTrue(bot_v and all(abs(v - 1.0) < 1e-5 for v in bot_v), f"expected bot v=1, got {bot_v}")
            validate_with_rust(glb, tmp, "mesh_uv")

    def test_audit_regressions_unnamed_joints_rgba_override_empty_world_and_eq_lock(self) -> None:
        """Regression tests for H2, H3, M2, M4, M6."""
        from generate_fk_goldens import build_mujoco_golden_case

        # H2 + H3 + M4 + M6: explicit `joint_1` + unnamed joint at index 1 + geom rgba override + single-joint lock
        xml = """<mujoco model="edge_cases">
  <asset>
    <material name="red_mat" rgba="1 0 0 1" metallic="0.5" roughness="0.2"/>
  </asset>
  <worldbody>
    <body name="b0">
      <joint name="joint_1" type="hinge" axis="0 0 1" limited="true" range="-1 1"/>
      <geom type="box" size="0.1 0.1 0.1" material="red_mat" rgba="0 1 0 0.5"/>
      <body name="b1" pos="0 0 0.2">
        <joint type="hinge" axis="0 1 0" limited="true" range="-1 1"/>
        <geom type="sphere" size="0.05"/>
      </body>
    </body>
  </worldbody>
  <equality>
    <joint joint1="joint_1" polycoef="0.25 0 0 0 0"/>
  </equality>
</mujoco>
"""
        with tempfile.TemporaryDirectory() as tmp:
            p = os.path.join(tmp, "edge.xml")
            with open(p, "w", encoding="utf-8") as f:
                f.write(xml)
            glb, _, stats = convert_mjcf_to_glb(p)
            gltf = assert_valid_glb_binary(glb)
            # H2: Rust core accepts deduplicated joint IDs without duplicate-ID error.
            rep = validate_with_rust(glb, tmp, "edge")
            jids = [j["id"] for j in rep["joints"]]
            self.assertEqual(len(set(jids)), 2)
            self.assertIn("joint_1", jids)
            # H3: per-geom rgba override (green, alpha=0.5) applied instead of red_mat.
            gmat = next(m for m in gltf["materials"] if m.get("name") == "red_mat_override")
            self.assertAlmostEqual(gmat["pbrMetallicRoughness"]["baseColorFactor"][1], 1.0, places=4)
            self.assertAlmostEqual(gmat["pbrMetallicRoughness"]["baseColorFactor"][3], 0.5, places=4)
            self.assertEqual(gmat.get("alphaMode"), "BLEND")
            # M4: single-joint lock emits warning.
            self.assertTrue(any("single-joint equality lock" in w for w in stats.warnings))
            # M6: build_mujoco_golden_case handles unnamed joint cleanly without crashing.
            case = build_mujoco_golden_case(p, "edge.gltf.json", os.path.join(tmp, "edge.gltf.json"))
            self.assertEqual(len(case["poses"]), 5)

            # M2: empty worldbody must NOT emit invalid `"children": []`.
            empty_p = os.path.join(tmp, "empty.xml")
            with open(empty_p, "w", encoding="utf-8") as f:
                f.write('<mujoco><worldbody><geom type="plane" size="1 1 0.1"/></worldbody></mujoco>')
            glb_e, _, _ = convert_mjcf_to_glb(empty_p)
            gltf_e = assert_valid_glb_binary(glb_e)
            self.assertNotIn("children", gltf_e["nodes"][0])
            validate_with_rust(glb_e, tmp, "empty")

    def test_menagerie_three_robots_if_available(self) -> None:
        menagerie_dir = os.environ.get("MENAGERIE_DIR")
        if not menagerie_dir:
            self.skipTest("set MENAGERIE_DIR to run 3-robot MuJoCo Menagerie conformance")

        specs = [
            ("so_arm100", os.path.join(menagerie_dir, "trs_so_arm100/so_arm100.xml"), 6, 0, 0),
            ("panda", os.path.join(menagerie_dir, "franka_emika_panda/panda.xml"), 9, 1, 0),
            ("go2", os.path.join(menagerie_dir, "unitree_go2/go2.xml"), 12, 0, 1),
        ]
        with tempfile.TemporaryDirectory() as tmp:
            for name, xml_path, exp_j, exp_mimic, exp_frames in specs:
                glb, _, stats = convert_mjcf_to_glb(xml_path, include_collision=True)
                assert_valid_glb_binary(glb)
                self.assertEqual(stats.movable_joint_count, exp_j, name)
                self.assertEqual(stats.mimic_joint_count, exp_mimic, name)
                self.assertEqual(stats.frame_count, exp_frames, name)
                self.assertGreater(stats.triangle_count, 5000, name)
                rep = validate_with_rust(glb, tmp, name)
                self.assertEqual(rep["jointCount"], exp_j, name)
                self.assertEqual(rep["frameCount"], exp_frames, name)
                print(
                    f"  [menagerie] {name}: {stats.glb_bytes / 1024:.1f} KB, "
                    f"{stats.link_count} links, {stats.movable_joint_count} joints "
                    f"({stats.mimic_joint_count} mimic), {stats.frame_count} frames, {stats.triangle_count} tris"
                )


if __name__ == "__main__":
    unittest.main(verbosity=2)
