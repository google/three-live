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

"""Generates MuJoCo `mj_forward()` ground-truth forward-kinematics goldens for `fk_goldens.json`.

Evaluates official MuJoCo `mj_forward()` at 5 deterministic poses per robot (default, lower,
upper, midpoint, asymmetric) and transforms body & site world poses by the robot root's
ROS REP-103 -> glTF Y-up quaternion so `robotics/core` (Rust), Web TS, Android JNI, and iOS
SwiftPM all verify against genuine MuJoCo ground truth.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import sys
import tempfile

import mujoco
import numpy as np

from mjcf_to_glb import (
    Q_ROS_TO_GLTF_FRONT_Z,
    convert_mjcf_to_glb,
    mj_quat_to_gltf,
    quat_mul,
    quat_normalize,
    quat_rotate,
    resolve_model_names,
)

MULTI_DOF_GIMBAL_XML = """<mujoco model="multi_dof_gimbal">
  <compiler angle="radian"/>
  <worldbody>
    <body name="pedestal" pos="0 0 0.2">
      <geom type="box" size="0.1 0.1 0.2"/>
      <body name="gimbal" pos="0 0 0.3">
        <joint name="pan" type="hinge" pos="0.05 0 0" axis="0 0 1" limited="true" range="-1.5 1.5" ref="0.25"/>
        <joint name="tilt" type="hinge" pos="0.05 0.02 0.1" axis="0 1 0" limited="true" range="-1.0 1.0" ref="-0.15"/>
        <geom type="cylinder" size="0.03 0.1"/>
        <body name="slider_arm" pos="0.2 0 0.05">
          <joint name="extend" type="slide" pos="0 0 0" axis="1 0 0" limited="true" range="0.0 0.4" ref="0.1"/>
          <geom type="capsule" size="0.02 0.15"/>
          <site name="tip_site" pos="0.15 0.03 -0.02" euler="0.2 -0.4 0.7"/>
        </body>
      </body>
    </body>
  </worldbody>
</mujoco>
"""


def _extract_ordered_joints(gltf: dict) -> list[dict]:
    """Extracts movable joints in the exact active-scene DFS order used by `three-live-robotics-core`."""
    nodes = gltf["nodes"]
    roots = gltf["scenes"][gltf.get("scene", 0)]["nodes"]
    joints: list[dict] = []
    stack = list(reversed(roots))
    while stack:
        ni = stack.pop()
        node = nodes[ni]
        j = node.get("extras", {}).get("threeLive", {}).get("robotics", {}).get("joint")
        if j and j.get("kind") != "fixed":
            joints.append(j)
        for ci in reversed(node.get("children", [])):
            stack.append(ci)
    return joints


def _compute_mujoco_pose_case(
    model: mujoco.MjModel,
    gltf: dict,
    robot_id: str,
    pose_name: str,
    input_vals: list[float],
) -> dict:
    """Runs `mujoco.mj_forward` for `input_vals` and returns a `fk_goldens.json` pose entry."""
    ordered_joints = _extract_ordered_joints(gltf)
    assert len(input_vals) == len(ordered_joints)

    # Resolve clamping + linear mimics in exact contract order so MuJoCo's `qpos` reflects
    # the exact constrained joint configuration (since `mj_forward` kinematics alone does not
    # project equality constraints without stepping dynamics).
    idx_by_id = {j["id"]: i for i, j in enumerate(ordered_joints)}
    resolved = list(input_vals)
    for i, j in enumerate(ordered_joints):
        if "mimic" not in j:
            lo, hi = j.get("lower"), j.get("upper")
            if lo is not None and hi is not None:
                resolved[i] = max(lo, min(hi, resolved[i]))
    # Topological resolution for mimics (handles chains cleanly).
    for _ in range(len(ordered_joints)):
        for i, j in enumerate(ordered_joints):
            m = j.get("mimic")
            if not m:
                continue
            di = idx_by_id[m["joint"]]
            v = m.get("multiplier", 1.0) * resolved[di] + m.get("offset", 0.0)
            lo, hi = j.get("lower"), j.get("upper")
            if lo is not None and hi is not None:
                v = max(lo, min(hi, v))
            resolved[i] = v

    body_names, joint_names, site_names = resolve_model_names(model)
    jid_by_name = {name: jid for jid, name in joint_names.items()}

    data = mujoco.MjData(model)
    data.qpos[:] = model.qpos0[:]
    for j, val in zip(ordered_joints, resolved):
        assert j["id"] in jid_by_name, f'joint {j["id"]!r} not found in MuJoCo model'
        jid = jid_by_name[j["id"]]
        qadr = int(model.jnt_qposadr[jid])
        data.qpos[qadr] = val
    mujoco.mj_forward(model, data)

    # Collect expected world poses for every real MuJoCo body (skipping synthetic `__dof_*` helpers)
    # and every MuJoCo site, transformed into glTF scene space via Q_ROS_TO_GLTF_FRONT_Z.
    root_q = list(Q_ROS_TO_GLTF_FRONT_Z)
    links_world: dict[str, dict[str, list[float]]] = {}
    for b in range(1, model.nbody):
        bname = body_names[b]
        pos_mj = [float(v) for v in data.xpos[b]]
        quat_mj = mj_quat_to_gltf(data.xquat[b])
        links_world[f"{robot_id}/{bname}"] = {
            "translation": quat_rotate(root_q, pos_mj),
            "rotation": quat_normalize(quat_mul(root_q, quat_mj)),
        }

    frames_world: dict[str, dict[str, list[float]]] = {}
    for s in range(model.nsite):
        if int(model.site_bodyid[s]) <= 0:
            continue
        sname = site_names[s]
        pos_mj = [float(v) for v in data.site_xpos[s]]
        xmat = data.site_xmat[s].reshape(9)
        q_wxyz = np.zeros(4, dtype=np.float64)
        mujoco.mju_mat2Quat(q_wxyz, xmat)
        quat_mj = mj_quat_to_gltf(q_wxyz)
        frames_world[f"{robot_id}/{sname}"] = {
            "translation": quat_rotate(root_q, pos_mj),
            "rotation": quat_normalize(quat_mul(root_q, quat_mj)),
        }

    return {
        "name": pose_name,
        "input": input_vals,
        "resolvedJoints": resolved,
        "linksWorld": links_world,
        "framesWorld": frames_world,
    }


def build_mujoco_golden_case(xml_path: str, rel_model_path: str, out_gltf_path: str) -> dict:
    _, gltf_kin, stats = convert_mjcf_to_glb(xml_path, front_axis="z", include_meshes=False)
    os.makedirs(os.path.dirname(out_gltf_path), exist_ok=True)
    with open(out_gltf_path, "w", encoding="utf-8") as f:
        json.dump(gltf_kin, f, indent=2)
        f.write("\n")

    model = mujoco.MjModel.from_xml_path(os.path.abspath(xml_path))
    ordered_joints = _extract_ordered_joints(gltf_kin)
    robot_id = stats.robot_name

    lowers = [j.get("lower", -1.0) for j in ordered_joints]
    uppers = [j.get("upper", 1.0) for j in ordered_joints]
    mids = [0.5 * lo + 0.5 * hi for lo, hi in zip(lowers, uppers)]
    defaults = [
        j["default"]
        if "default" in j
        else max(lo, min(hi, 0.0)) if (lo is not None and hi is not None) else 0.0
        for j, lo, hi in zip(
            ordered_joints,
            [j.get("lower") for j in ordered_joints],
            [j.get("upper") for j in ordered_joints],
        )
    ]
    # Deterministic asymmetric pose (distinct per joint index within [lower, upper]).
    asym = [
        lo + (hi - lo) * (0.2 + 0.65 * ((i * 37 % 100) / 99.0))
        for i, (lo, hi) in enumerate(zip(lowers, uppers))
    ]

    pose_specs = [
        ("default", defaults),
        ("lower_limits", lowers),
        ("upper_limits", uppers),
        ("midpoint", mids),
        ("asymmetric", asym),
    ]
    poses = [_compute_mujoco_pose_case(model, gltf_kin, robot_id, name, vals) for name, vals in pose_specs]
    return {
        "model": rel_model_path,
        "source": "mujoco_mj_forward",
        "positionToleranceMeters": 1e-10,
        "rotationToleranceRadians": 1e-10,
        "poses": poses,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Regenerate MuJoCo mj_forward() ground-truth poses in robotics/testdata/fk_goldens.json."
    )
    parser.add_argument(
        "--menagerie-dir",
        required=True,
        help="Path to mujoco_menagerie checkout containing trs_so_arm100, franka_emika_panda, unitree_go2",
    )
    parser.add_argument(
        "--testdata-dir",
        default=os.path.abspath(os.path.join(os.path.dirname(__file__), "../../testdata")),
        help="Path to robotics/testdata directory",
    )
    args = parser.parse_args(argv)

    td = os.path.abspath(args.testdata_dir)
    goldens_path = os.path.join(td, "fk_goldens.json")
    with open(goldens_path, "r", encoding="utf-8") as f:
        goldens = json.load(f)

    # Keep all existing non-MuJoCo (synthetic) cases untouched and replace/append MuJoCo cases cleanly.
    kept_cases = [c for c in goldens["cases"] if not str(c.get("model", "")).startswith("mujoco/")]

    mj_specs = [
        (os.path.join(args.menagerie_dir, "trs_so_arm100/so_arm100.xml"), "mujoco/so_arm100_mjcf.gltf.json"),
        (os.path.join(args.menagerie_dir, "franka_emika_panda/panda.xml"), "mujoco/panda_mjcf.gltf.json"),
        (os.path.join(args.menagerie_dir, "unitree_go2/go2.xml"), "mujoco/go2_mjcf.gltf.json"),
    ]
    new_cases = []
    for xml_p, rel in mj_specs:
        new_cases.append(build_mujoco_golden_case(xml_p, rel, os.path.join(td, rel)))

    # Also generate the synthetic multi-DOF + nonzero jnt_pos + nonzero qpos0 + site golden!
    with tempfile.TemporaryDirectory() as tmp:
        gimbal_xml = os.path.join(tmp, "multi_dof_gimbal.xml")
        with open(gimbal_xml, "w", encoding="utf-8") as f:
            f.write(MULTI_DOF_GIMBAL_XML)
        rel = "mujoco/multi_dof_gimbal_mjcf.gltf.json"
        new_cases.append(build_mujoco_golden_case(gimbal_xml, rel, os.path.join(td, rel)))

    goldens["cases"] = kept_cases + new_cases
    with open(goldens_path, "w", encoding="utf-8") as f:
        json.dump(goldens, f, indent=2)
        f.write("\n")

    print(f"Updated {goldens_path} with {len(new_cases)} MuJoCo mj_forward() cases ({sum(len(c['poses']) for c in new_cases)} poses).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
