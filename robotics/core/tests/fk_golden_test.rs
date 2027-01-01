// Copyright 2026 Google LLC
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use three_live_robotics::api::{
    three_live_robotics_abi_version, three_live_robotics_create, three_live_robotics_destroy,
    three_live_robotics_layout, three_live_robotics_metadata_json, three_live_robotics_solve,
    ABI_VERSION,
};
use three_live_robotics::{
    validate_robot_glb, validate_robot_gltf_json, RobotMetadata, RobotModel,
};

fn testdata_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../testdata")
}

/// Packs a UTF-8 glTF JSON string (and optional trailing BIN chunk) into a valid binary GLB 2.0.
fn pack_glb(json_str: &str, bin_payload: Option<&[u8]>) -> Vec<u8> {
    let mut json_bytes = json_str.as_bytes().to_vec();
    while !json_bytes.len().is_multiple_of(4) {
        json_bytes.push(b' ');
    }
    let mut bin_bytes = bin_payload.unwrap_or(&[]).to_vec();
    if bin_payload.is_some() {
        while !bin_bytes.len().is_multiple_of(4) {
            bin_bytes.push(0);
        }
    }
    let bin_chunk_total = if bin_payload.is_some() { 8 + bin_bytes.len() } else { 0 };
    let total_len = (20 + json_bytes.len() + bin_chunk_total) as u32;
    let mut out = Vec::with_capacity(total_len as usize);
    out.extend_from_slice(b"glTF");
    out.extend_from_slice(&2u32.to_le_bytes());
    out.extend_from_slice(&total_len.to_le_bytes());
    out.extend_from_slice(&(json_bytes.len() as u32).to_le_bytes());
    out.extend_from_slice(&0x4E4F_534Au32.to_le_bytes()); // "JSON"
    out.extend_from_slice(&json_bytes);
    if bin_payload.is_some() {
        out.extend_from_slice(&(bin_bytes.len() as u32).to_le_bytes());
        out.extend_from_slice(&0x004E_4942u32.to_le_bytes()); // "BIN\0"
        out.extend_from_slice(&bin_bytes);
    }
    out
}

fn quat_angle_err(a: [f64; 4], b: [f64; 4]) -> f64 {
    // Stable relative-rotation angle: 2 * atan2(||imag(conj(a) * b)||, |real(conj(a) * b)|).
    let [ax, ay, az, aw] = [-a[0], -a[1], -a[2], a[3]];
    let [bx, by, bz, bw] = b;
    let rx = aw * bx + ax * bw + ay * bz - az * by;
    let ry = aw * by - ax * bz + ay * bw + az * bx;
    let rz = aw * bz + ax * by - ay * bx + az * bw;
    let rw = aw * bw - ax * bx - ay * by - az * bz;
    2.0 * (rx * rx + ry * ry + rz * rz).sqrt().atan2(rw.abs())
}

fn vec3_err(a: [f64; 3], b: [f64; 3]) -> f64 {
    ((a[0] - b[0]).powi(2) + (a[1] - b[1]).powi(2) + (a[2] - b[2]).powi(2)).sqrt()
}

fn as_vec3(v: &Value) -> [f64; 3] {
    let a = v.as_array().unwrap();
    [a[0].as_f64().unwrap(), a[1].as_f64().unwrap(), a[2].as_f64().unwrap()]
}

fn as_vec4(v: &Value) -> [f64; 4] {
    let a = v.as_array().unwrap();
    [a[0].as_f64().unwrap(), a[1].as_f64().unwrap(), a[2].as_f64().unwrap(), a[3].as_f64().unwrap()]
}

#[test]
fn shared_fk_goldens_match_rust_api_and_c_abi_and_glb() {
    let td = testdata_dir();
    let goldens_str = std::fs::read_to_string(td.join("fk_goldens.json")).unwrap();
    let goldens: Value = serde_json::from_str(&goldens_str).unwrap();
    let pos_tol = goldens["positionToleranceMeters"].as_f64().unwrap();
    let rot_tol = goldens["rotationToleranceRadians"].as_f64().unwrap();

    assert_eq!(three_live_robotics_abi_version(), ABI_VERSION);

    for case in goldens["cases"].as_array().unwrap() {
        let model_rel = case["model"].as_str().unwrap();
        let case_pos_tol = case["positionToleranceMeters"].as_f64().unwrap_or(pos_tol);
        let case_rot_tol = case["rotationToleranceRadians"].as_f64().unwrap_or(rot_tol);
        let is_mujoco_case = case["source"].as_str() == Some("mujoco_mj_forward");
        let model_json = std::fs::read_to_string(td.join(model_rel)).unwrap();
        // Include a trailing BIN chunk so GLB parsing is exercised on multi-chunk files too.
        let glb = pack_glb(&model_json, Some(&[1, 2, 3, 4, 5]));

        let meta_json = validate_robot_gltf_json(&model_json).expect(model_rel);
        let meta_glb = validate_robot_glb(&glb).expect(model_rel);
        assert_eq!(meta_json, meta_glb);

        let mut model = RobotModel::from_bytes(&glb).expect(model_rel);

        // `default_joint_values()` must be a consistent fixed point of `solve()` (including mimics).
        let defaults = model.default_joint_values();
        let def_res = model.solve(&defaults).unwrap();
        for (j, (&d, &r)) in defaults.iter().zip(&def_res.resolved_joints).enumerate() {
            assert!(
                (d - r).abs() <= 1e-12,
                "{model_rel}: default_joint_values[{j}] ({d}) != resolved ({r})"
            );
        }

        let mut err_buf = [0u8; 256];
        let handle = unsafe {
            three_live_robotics_create(glb.as_ptr(), glb.len(), err_buf.as_mut_ptr(), err_buf.len())
        };
        assert!(handle > 0, "{model_rel}: create failed with {handle}");

        let mut layout = [0i32; 8];
        let total =
            unsafe { three_live_robotics_layout(handle, layout.as_mut_ptr(), layout.len()) };
        assert!(total >= 0);
        let jc = layout[0] as usize;
        let mc = layout[1] as usize;
        let lc = layout[2] as usize;
        let fc = layout[3] as usize;
        let res_off = layout[4] as usize;
        let mov_off = layout[5] as usize;
        let lnk_off = layout[6] as usize;
        let frm_off = layout[7] as usize;

        // Query + fetch full metadata JSON, and verify partial-buffer truncation returns full length.
        let meta_len =
            unsafe { three_live_robotics_metadata_json(handle, std::ptr::null_mut(), 0) };
        assert!(meta_len > 16);
        let mut partial = vec![0u8; 16];
        let partial_ret = unsafe {
            three_live_robotics_metadata_json(handle, partial.as_mut_ptr(), partial.len())
        };
        assert_eq!(partial_ret, meta_len);

        let mut meta_bytes = vec![0u8; meta_len as usize];
        let copied = unsafe {
            three_live_robotics_metadata_json(handle, meta_bytes.as_mut_ptr(), meta_bytes.len())
        };
        assert_eq!(copied, meta_len);
        assert_eq!(&partial[..], &meta_bytes[..16]);
        let c_meta: RobotMetadata = serde_json::from_slice(&meta_bytes).unwrap();
        assert_eq!(c_meta, meta_glb);

        let link_idx_by_key: HashMap<String, usize> = c_meta
            .links
            .iter()
            .enumerate()
            .map(|(i, l)| (format!("{}/{}", l.robot_id, l.semantic_id), i))
            .collect();
        let frame_idx_by_key: HashMap<String, usize> = c_meta
            .frames
            .iter()
            .enumerate()
            .map(|(i, f)| (format!("{}/{}", f.robot_id, f.id), i))
            .collect();

        let mut shared = vec![0.0f64; total as usize];

        for pose in case["poses"].as_array().unwrap() {
            let pname = pose["name"].as_str().unwrap();
            let input: Vec<f64> =
                pose["input"].as_array().unwrap().iter().map(|v| v.as_f64().unwrap()).collect();
            let exp_resolved: Vec<f64> = pose["resolvedJoints"]
                .as_array()
                .unwrap()
                .iter()
                .map(|v| v.as_f64().unwrap())
                .collect();

            let res = model.solve(&input).unwrap();
            assert_eq!(res.resolved_joints.len(), jc);

            shared[..jc].copy_from_slice(&input);
            let status =
                unsafe { three_live_robotics_solve(handle, shared.as_mut_ptr(), shared.len()) };
            assert_eq!(status, 0, "{model_rel}/{pname}: C ABI solve failed");

            for j in 0..jc {
                assert!(
                    (res.resolved_joints[j] - exp_resolved[j]).abs() <= 1e-12,
                    "{model_rel}/{pname}: joint {j} mismatch"
                );
                assert_eq!(res.resolved_joints[j], shared[res_off + j]);
            }

            if !is_mujoco_case {
                let exp_mov = pose["movableLocalTrs"]
                    .as_array()
                    .expect("synthetic golden pose must include movableLocalTrs");
                assert_eq!(exp_mov.len(), mc);
                for (i, em) in exp_mov.iter().enumerate() {
                    assert_eq!(
                        c_meta.movable_nodes[i].node_index,
                        em["nodeIndex"].as_u64().unwrap() as usize
                    );
                    let et = as_vec3(&em["translation"]);
                    let eq = as_vec4(&em["rotation"]);
                    assert!(vec3_err(res.movable_local_trs[i].translation, et) <= case_pos_tol);
                    assert!(quat_angle_err(res.movable_local_trs[i].rotation, eq) <= case_rot_tol);
                }
            }
            for i in 0..mc {
                let base = mov_off + i * 7;
                assert_eq!(
                    res.movable_local_trs[i].translation,
                    [shared[base], shared[base + 1], shared[base + 2]]
                );
                assert_eq!(
                    res.movable_local_trs[i].rotation,
                    [shared[base + 3], shared[base + 4], shared[base + 5], shared[base + 6]]
                );
            }

            let exp_links = pose["linksWorld"].as_object().unwrap();
            if !is_mujoco_case {
                assert_eq!(exp_links.len(), lc);
            } else {
                let real_link_count =
                    c_meta.links.iter().filter(|l| !l.semantic_id.contains("__dof_")).count();
                assert_eq!(exp_links.len(), real_link_count, "{model_rel}/{pname}: link count");
            }
            for (key, ev) in exp_links {
                let li = link_idx_by_key[key];
                let et = as_vec3(&ev["translation"]);
                let eq = as_vec4(&ev["rotation"]);
                let got = res.link_world_trs[li];
                assert!(
                    vec3_err(got.translation, et) <= case_pos_tol,
                    "{model_rel}/{pname} link {key}: got {:?} exp {:?}",
                    got.translation,
                    et
                );
                assert!(
                    quat_angle_err(got.rotation, eq) <= case_rot_tol,
                    "{model_rel}/{pname} link {key} rot: got {:?} exp {:?}",
                    got.rotation,
                    eq
                );
            }
            for li in 0..lc {
                let got = res.link_world_trs[li];
                let base = lnk_off + li * 7;
                assert_eq!(got.translation, [shared[base], shared[base + 1], shared[base + 2]]);
                assert_eq!(
                    got.rotation,
                    [shared[base + 3], shared[base + 4], shared[base + 5], shared[base + 6]]
                );
            }

            let exp_frames = pose["framesWorld"].as_object().unwrap();
            assert_eq!(exp_frames.len(), fc);
            for (key, ev) in exp_frames {
                let fi = frame_idx_by_key[key];
                let et = as_vec3(&ev["translation"]);
                let eq = as_vec4(&ev["rotation"]);
                let got = res.frame_world_trs[fi];
                assert!(
                    vec3_err(got.translation, et) <= case_pos_tol,
                    "{model_rel}/{pname} frame {key}: got {:?} exp {:?}",
                    got.translation,
                    et
                );
                assert!(
                    quat_angle_err(got.rotation, eq) <= case_rot_tol,
                    "{model_rel}/{pname} frame {key} rot: got {:?} exp {:?}",
                    got.rotation,
                    eq
                );
                let base = frm_off + fi * 7;
                assert_eq!(got.translation, [shared[base], shared[base + 1], shared[base + 2]]);
                assert_eq!(
                    got.rotation,
                    [shared[base + 3], shared[base + 4], shared[base + 5], shared[base + 6]]
                );
            }
        }

        // Order-independence check: re-evaluating pose 0 after extreme poses gives bit-identical output.
        let p0_in: Vec<f64> = case["poses"][0]["input"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_f64().unwrap())
            .collect();
        let first = model.solve(&p0_in).unwrap();
        let extreme: Vec<f64> = (0..jc).map(|k| (k as f64 + 1.0) * 1.2345).collect();
        let _ = model.solve(&extreme).unwrap();
        let again = model.solve(&p0_in).unwrap();
        assert_eq!(first, again, "{model_rel}: repeated solve must never drift");

        assert_eq!(three_live_robotics_destroy(handle), 0);
        assert_eq!(three_live_robotics_destroy(handle), -1);
    }
}

#[test]
fn matrix_bind_transform_covers_all_four_quaternion_branches_and_parent_scale() {
    // 1. 90 deg about Z (tr > 0), 2. 180 deg about X (m00 max),
    // 3. 180 deg about Y (m11 max), 4. 180 deg about Z (m22 max).
    let matrices: [([f64; 16], [f64; 3]); 4] = [
        // 90 deg Z: local +X -> parent +Y, scaled by parent 2x -> [0, +1.0, 0]
        (
            [0.0, 1.0, 0.0, 0.0, -1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 1.0, 2.0, 3.0, 1.0],
            [2.0, 5.0, 6.0],
        ),
        // 180 deg X: diag(1, -1, -1), local +Y -> parent -Y, scaled 2x -> delta [0, -1, 0]
        (
            [1.0, 0.0, 0.0, 0.0, 0.0, -1.0, 0.0, 0.0, 0.0, 0.0, -1.0, 0.0, 0.0, 0.0, 0.0, 1.0],
            [0.0, -1.0, 0.0],
        ),
        // 180 deg Y: diag(-1, 1, -1), local +X -> parent -X, scaled 2x -> delta [-1, 0, 0]
        (
            [-1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, -1.0, 0.0, 0.0, 0.0, 0.0, 1.0],
            [-1.0, 0.0, 0.0],
        ),
        // 180 deg Z: diag(-1, -1, 1), local +X -> parent -X, scaled 2x -> delta [-1, 0, 0]
        (
            [-1.0, 0.0, 0.0, 0.0, 0.0, -1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0],
            [-1.0, 0.0, 0.0],
        ),
    ];
    let axes = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [1.0, 0.0, 0.0], [1.0, 0.0, 0.0]];

    for (idx, ((mat, exp_pos), axis)) in matrices.into_iter().zip(axes).enumerate() {
        let doc = json!({
            "asset": {"version": "2.0"},
            "scene": 0,
            "scenes": [{"nodes": [0]}],
            "nodes": [
                {
                    "name": "bot",
                    "scale": [2.0, 2.0, 2.0],
                    "children": [1],
                    "extras": {"semanticId": "bot", "semanticType": "robotics.robot", "threeLive": {"robotics": {"version": 1}}}
                },
                {
                    "name": "link1",
                    "matrix": mat,
                    "extras": {
                        "semanticId": "link1",
                        "semanticType": "robotics.link",
                        "threeLive": {"robotics": {"version": 1, "joint": {"id": "slide", "kind": "prismatic", "axis": axis, "lower": -1.0, "upper": 1.0}}}
                    }
                }
            ]
        });
        let mut model = RobotModel::from_gltf_json(&doc.to_string()).unwrap();
        let res = model.solve(&[0.5]).unwrap();
        assert!(
            vec3_err(res.link_world_trs[0].translation, exp_pos) <= 1e-12,
            "branch {idx}: got {:?} expected {:?}",
            res.link_world_trs[0].translation,
            exp_pos
        );
    }
}

#[test]
fn non_robot_props_inactive_scenes_and_implicit_robots_behave_cleanly() {
    // 1. Non-robot prop with unrelated `extras.frames` + inactive broken scene do not break active scene.
    let doc = json!({
        "asset": {"version": "2.0"},
        "scene": 1,
        "scenes": [
            {"nodes": [3]},
            {"nodes": [0, 1]}
        ],
        "nodes": [
            {"name": "prop_sprite", "extras": {"frames": {"idle": [0, 10]}}},
            {
                "name": "arm",
                "children": [2],
                "extras": {"semanticId": "arm", "semanticType": "robotics.robot", "threeLive": {"robotics": {"version": 1}}}
            },
            {
                "name": "link_a",
                "extras": {
                    "semanticId": "link_a",
                    "semanticType": "robotics.link",
                    "frames": {
                        "small_up": {"position": [0, 0, 1], "normal": [1, 0, 0], "up": [0, 1e-7, 0]},
                        "huge_up": {"position": [0, 0, 2], "normal": [1, 0, 0], "up": [0, 1e200, 0]},
                        "collinear_up": {"position": [0, 0, 3], "normal": [0, 1, 0], "up": [0, 1, 0]}
                    },
                    "threeLive": {"robotics": {"version": 1, "joint": {"id": "j1", "kind": "continuous", "axis": [0, 0, 1]}}}
                }
            },
            // Inactive scene node with bad robotics version and bad frames — must be ignored!
            {"name": "inactive_bad", "extras": {"frames": {"bad": 123}, "threeLive": {"robotics": {"version": 99}}}}
        ]
    });
    let mut model = RobotModel::from_gltf_json(&doc.to_string()).unwrap();
    assert_eq!(model.metadata().robots.len(), 1);
    assert_eq!(model.metadata().frames.len(), 3);
    let res = model.solve(&[0.0]).unwrap();
    // small_up and huge_up must produce the exact same orientation (up = +Y, normal = +X).
    let q_small = res.frame_world_trs[2].rotation; // sorted: collinear_up, huge_up, small_up
    let q_huge = res.frame_world_trs[1].rotation;
    assert!(quat_angle_err(q_small, q_huge) <= 1e-12);

    // 2. Sibling implicit link + explicit robot under a shared parent: order-independent!
    for children_order in [vec![1, 2], vec![2, 1]] {
        let sib = json!({
            "asset": {"version": "2.0"},
            "scene": 0,
            "scenes": [{"nodes": [0]}],
            "nodes": [
                {"name": "world", "children": children_order},
                {
                    "name": "loose_arm",
                    "extras": {
                        "semanticId": "loose_arm",
                        "semanticType": "robotics.link",
                        "threeLive": {"robotics": {"version": 1, "joint": {"id": "j1", "kind": "continuous", "axis": [0, 0, 1]}}}
                    }
                },
                {
                    "name": "explicit_arm",
                    "children": [3],
                    "extras": {"semanticId": "explicit_arm", "semanticType": "robotics.robot", "threeLive": {"robotics": {"version": 1}}}
                },
                {
                    "name": "l1",
                    "extras": {
                        "semanticId": "l1",
                        "semanticType": "robotics.link",
                        "threeLive": {"robotics": {"version": 1, "joint": {"id": "j1", "kind": "continuous", "axis": [0, 0, 1]}}}
                    }
                }
            ]
        });
        let meta = validate_robot_gltf_json(&sib.to_string()).unwrap();
        assert_eq!(meta.robots.len(), 2);
        assert_eq!(meta.joints.len(), 2);
    }

    // 3. Two root-level implicit robots with distinct semanticIds do not collide on "default".
    let two_implicit = json!({
        "nodes": [
            {"extras": {"semanticId": "arm_left", "semanticType": "robotics.link", "threeLive": {"robotics": {"version": 1, "joint": {"id": "j", "kind": "continuous", "axis": [0,0,1]}}}}},
            {"extras": {"semanticId": "arm_right", "semanticType": "robotics.link", "threeLive": {"robotics": {"version": 1, "joint": {"id": "j", "kind": "continuous", "axis": [0,0,1]}}}}}
        ]
    });
    let meta = validate_robot_gltf_json(&two_implicit.to_string()).unwrap();
    assert_eq!(meta.robots.len(), 2);
}

#[test]
fn overflow_protection_rejects_extreme_scales_and_mimic_overflow() {
    // 1. Scale 1e308 must not overflow average scale to Inf; cumulative scale overflow rejected.
    let huge_chain = json!({
        "nodes": [
            {"scale": [1e200, 1e200, 1e200], "children": [1], "extras": {"semanticId": "r", "semanticType": "robotics.robot", "threeLive": {"robotics": {"version": 1}}}},
            {"scale": [1e200, 1e200, 1e200], "extras": {"semanticId": "l", "semanticType": "robotics.link", "threeLive": {"robotics": {"version": 1, "joint": {"id": "j", "kind": "continuous", "axis": [0,0,1]}}}}}
        ]
    });
    assert!(validate_robot_gltf_json(&huge_chain.to_string()).is_err());

    // 2. Mimic chain overflow (1e200 * 1e200 -> Inf -> 0.0 * Inf = NaN) must return Err, never Ok(NaN).
    let mimic_ovf = json!({
        "nodes": [
            {"children": [1, 2, 3], "extras": {"semanticId": "r", "semanticType": "robotics.robot", "threeLive": {"robotics": {"version": 1}}}},
            {"extras": {"semanticId": "l1", "semanticType": "robotics.link", "threeLive": {"robotics": {"version": 1, "joint": {"id": "a", "kind": "continuous", "axis": [0,0,1]}}}}},
            {"extras": {"semanticId": "l2", "semanticType": "robotics.link", "threeLive": {"robotics": {"version": 1, "joint": {"id": "b", "kind": "continuous", "axis": [0,0,1], "mimic": {"joint": "a", "multiplier": 1e200}}}}}},
            {"extras": {"semanticId": "l3", "semanticType": "robotics.link", "threeLive": {"robotics": {"version": 1, "joint": {"id": "c", "kind": "prismatic", "axis": [1,0,0], "lower": -1, "upper": 1, "mimic": {"joint": "b", "multiplier": 0.0}}}}}}
        ]
    });
    let mut model = RobotModel::from_gltf_json(&mimic_ovf.to_string()).unwrap();
    assert!(model.solve(&[1e200, 0.0, 0.0]).is_err());
}

#[test]
fn validation_rejects_malformed_models_with_clear_errors() {
    let cases: Vec<(&str, Value, &str)> = vec![
        (
            "bad version",
            json!({"nodes": [{"extras": {"threeLive": {"robotics": {"version": 2}}}}]}),
            "unsupported",
        ),
        ("hierarchy cycle", json!({"nodes": [{"children": [1]}, {"children": [0]}]}), "cycle"),
        (
            "multiple parents",
            json!({"nodes": [{"children": [2]}, {"children": [2]}, {}]}),
            "multiple parents",
        ),
        (
            "negative scene index",
            json!({"scene": -1, "scenes": [{"nodes": [0]}], "nodes": [{}]}),
            "non-negative integer",
        ),
        (
            "matrix and TRS both present",
            json!({"nodes": [{"matrix": [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1], "translation": [1,0,0], "extras": {"semanticId": "r", "semanticType": "robotics.robot", "threeLive": {"robotics": {"version": 1}}}}]}),
            "cannot specify both `matrix`",
        ),
        (
            "nested robotics.robot",
            json!({"nodes": [
                {"children": [1], "extras": {"semanticId": "r1", "semanticType": "robotics.robot", "threeLive": {"robotics": {"version": 1}}}},
                {"extras": {"semanticId": "r2", "semanticType": "robotics.robot", "threeLive": {"robotics": {"version": 1}}}}
            ]}),
            "nested robotics.robot",
        ),
        (
            "robotics.frame with non-fixed joint",
            json!({"nodes": [
                {"children": [1], "extras": {"semanticId": "r", "semanticType": "robotics.robot", "threeLive": {"robotics": {"version": 1}}}},
                {"extras": {"semanticId": "f", "semanticType": "robotics.frame", "threeLive": {"robotics": {"version": 1, "joint": {"id": "j", "kind": "continuous", "axis": [0,0,1]}}}}}
            ]}),
            "cannot have non-fixed joint",
        ),
        (
            "duplicate joint id between link and frame fixed joint",
            json!({"nodes": [
                {"children": [1, 2], "extras": {"semanticId": "r", "semanticType": "robotics.robot", "threeLive": {"robotics": {"version": 1}}}},
                {"extras": {"semanticId": "l1", "semanticType": "robotics.link", "threeLive": {"robotics": {"version": 1, "joint": {"id": "dup", "kind": "continuous", "axis": [0,0,1]}}}}},
                {"extras": {"semanticId": "f1", "semanticType": "robotics.frame", "threeLive": {"robotics": {"version": 1, "joint": {"id": "dup", "kind": "fixed"}}}}}
            ]}),
            "duplicate joint id",
        ),
        (
            "fixed joint with mimic",
            json!({"nodes": [{"extras": {"semanticType": "robotics.link", "threeLive": {"robotics": {"version": 1, "joint": {"id": "fx", "kind": "fixed", "mimic": {"joint": "a"}}}}}}]}),
            "fixed joint cannot declare `mimic`",
        ),
        (
            "fixed joint with limits",
            json!({"nodes": [{"extras": {"semanticType": "robotics.link", "threeLive": {"robotics": {"version": 1, "joint": {"id": "fx", "kind": "fixed", "lower": 0, "upper": 1}}}}}]}),
            "(fixed): cannot define `lower`/`upper`",
        ),
        (
            "fixed joint with non-zero default",
            json!({"nodes": [{"extras": {"semanticType": "robotics.link", "threeLive": {"robotics": {"version": 1, "joint": {"id": "fx", "kind": "fixed", "default": 1.0}}}}}]}),
            "(fixed): cannot define a non-zero `default`",
        ),
        (
            "unsupported planar joint",
            json!({"nodes": [{"extras": {"semanticType": "robotics.link", "threeLive": {"robotics": {"version": 1, "joint": {"id": "p", "kind": "planar", "axis": [0,0,1]}}}}}]}),
            "unsupported joint kind",
        ),
        (
            "zero axis",
            json!({"nodes": [{"extras": {"semanticType": "robotics.link", "threeLive": {"robotics": {"version": 1, "joint": {"id": "j", "kind": "revolute", "axis": [0,0,0], "lower": -1, "upper": 1}}}}}]}),
            "zero length",
        ),
        (
            "inverted limits",
            json!({"nodes": [{"extras": {"semanticType": "robotics.link", "threeLive": {"robotics": {"version": 1, "joint": {"id": "j", "kind": "revolute", "axis": [0,0,1], "lower": 2, "upper": 1}}}}}]}),
            "exceeds upper",
        ),
        (
            "missing limits on prismatic",
            json!({"nodes": [{"extras": {"semanticType": "robotics.link", "threeLive": {"robotics": {"version": 1, "joint": {"id": "j", "kind": "prismatic", "axis": [1,0,0]}}}}}]}),
            "missing numeric `lower`",
        ),
        (
            "limits on continuous",
            json!({"nodes": [{"extras": {"semanticType": "robotics.link", "threeLive": {"robotics": {"version": 1, "joint": {"id": "j", "kind": "continuous", "axis": [0,0,1], "lower": -1, "upper": 1}}}}}]}),
            "cannot define `lower`/`upper`",
        ),
        (
            "explicit default out of range",
            json!({"nodes": [{"extras": {"semanticType": "robotics.link", "threeLive": {"robotics": {"version": 1, "joint": {"id": "j", "kind": "revolute", "axis": [0,0,1], "lower": 0, "upper": 1, "default": 2}}}}}]}),
            "outside",
        ),
        (
            "explicit mimic default disagrees with driver",
            json!({"nodes": [
                {"children": [1, 2], "extras": {"semanticId": "r", "semanticType": "robotics.robot", "threeLive": {"robotics": {"version": 1}}}},
                {"extras": {"semanticId": "l1", "semanticType": "robotics.link", "threeLive": {"robotics": {"version": 1, "joint": {"id": "a", "kind": "revolute", "axis": [0,0,1], "lower": -1, "upper": 1, "default": 0.5}}}}},
                {"extras": {"semanticId": "l2", "semanticType": "robotics.link", "threeLive": {"robotics": {"version": 1, "joint": {"id": "b", "kind": "revolute", "axis": [0,0,1], "lower": -1, "upper": 1, "default": 0.0, "mimic": {"joint": "a", "multiplier": 1.0}}}}}}
            ]}),
            "disagrees with mimic value",
        ),
        (
            "cross-robot mimic rejected",
            json!({"nodes": [
                {"children": [1], "extras": {"semanticId": "r1", "semanticType": "robotics.robot", "threeLive": {"robotics": {"version": 1}}}},
                {"extras": {"semanticId": "l1", "semanticType": "robotics.link", "threeLive": {"robotics": {"version": 1, "joint": {"id": "a", "kind": "continuous", "axis": [0,0,1]}}}}},
                {"children": [3], "extras": {"semanticId": "r2", "semanticType": "robotics.robot", "threeLive": {"robotics": {"version": 1}}}},
                {"extras": {"semanticId": "l2", "semanticType": "robotics.link", "threeLive": {"robotics": {"version": 1, "joint": {"id": "b", "kind": "continuous", "axis": [0,0,1], "mimic": {"joint": "a"}}}}}}
            ]}),
            "unknown or fixed joint",
        ),
        (
            "duplicate joint id in same robot",
            json!({"nodes": [
                {"children": [1, 2], "extras": {"semanticId": "r", "semanticType": "robotics.robot", "threeLive": {"robotics": {"version": 1}}}},
                {"extras": {"semanticId": "l1", "semanticType": "robotics.link", "threeLive": {"robotics": {"version": 1, "joint": {"id": "dup", "kind": "continuous", "axis": [0,0,1]}}}}},
                {"extras": {"semanticId": "l2", "semanticType": "robotics.link", "threeLive": {"robotics": {"version": 1, "joint": {"id": "dup", "kind": "continuous", "axis": [0,0,1]}}}}}
            ]}),
            "duplicate joint id",
        ),
        (
            "duplicate link extras.frames across links",
            json!({"nodes": [
                {"children": [1, 2], "extras": {"semanticId": "r", "semanticType": "robotics.robot", "threeLive": {"robotics": {"version": 1}}}},
                {"extras": {"semanticId": "l1", "semanticType": "robotics.link", "frames": {"top": {"position": [0,0,0], "normal": [0,0,1]}}}},
                {"extras": {"semanticId": "l2", "semanticType": "robotics.link", "frames": {"top": {"position": [0,0,0], "normal": [0,0,1]}}}}
            ]}),
            "duplicate link frame",
        ),
        (
            "empty extras.frames key",
            json!({"nodes": [
                {"children": [1], "extras": {"semanticId": "r", "semanticType": "robotics.robot", "threeLive": {"robotics": {"version": 1}}}},
                {"extras": {"semanticId": "l1", "semanticType": "robotics.link", "frames": {"   ": {"position": [0,0,0], "normal": [0,0,1]}}}}
            ]}),
            "empty frame name",
        ),
        (
            "self mimic",
            json!({"nodes": [{"extras": {"semanticId": "l1", "semanticType": "robotics.link", "threeLive": {"robotics": {"version": 1, "joint": {"id": "j", "kind": "continuous", "axis": [0,0,1], "mimic": {"joint": "j"}}}}}}]}),
            "cannot mimic itself",
        ),
        (
            "mimic cycle",
            json!({"nodes": [
                {"children": [1, 2], "extras": {"semanticId": "r", "semanticType": "robotics.robot", "threeLive": {"robotics": {"version": 1}}}},
                {"extras": {"semanticId": "l1", "semanticType": "robotics.link", "threeLive": {"robotics": {"version": 1, "joint": {"id": "a", "kind": "continuous", "axis": [0,0,1], "mimic": {"joint": "b"}}}}}},
                {"extras": {"semanticId": "l2", "semanticType": "robotics.link", "threeLive": {"robotics": {"version": 1, "joint": {"id": "b", "kind": "continuous", "axis": [0,0,1], "mimic": {"joint": "a"}}}}}}
            ]}),
            "mimic cycle",
        ),
        (
            "missing mimic target",
            json!({"nodes": [{"extras": {"semanticId": "l1", "semanticType": "robotics.link", "threeLive": {"robotics": {"version": 1, "joint": {"id": "a", "kind": "continuous", "axis": [0,0,1], "mimic": {"joint": "nope"}}}}}}]}),
            "unknown or fixed joint",
        ),
        (
            "non-uniform scale on link",
            json!({"nodes": [{"scale": [1, 2, 1], "extras": {"semanticId": "l1", "semanticType": "robotics.link", "threeLive": {"robotics": {"version": 1, "joint": {"id": "a", "kind": "continuous", "axis": [0,0,1]}}}}}]}),
            "non-uniform scale",
        ),
        (
            "mirrored matrix on link",
            json!({"nodes": [{"matrix": [-1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1], "extras": {"semanticId": "l1", "semanticType": "robotics.link", "threeLive": {"robotics": {"version": 1, "joint": {"id": "a", "kind": "continuous", "axis": [0,0,1]}}}}}]}),
            "mirrored",
        ),
        (
            "sheared matrix on link",
            json!({"nodes": [{"matrix": [1,0,0,0, 0.5,1,0,0, 0,0,1,0, 0,0,0,1], "extras": {"semanticId": "l1", "semanticType": "robotics.link", "threeLive": {"robotics": {"version": 1, "joint": {"id": "a", "kind": "continuous", "axis": [0,0,1]}}}}}]}),
            "sheared",
        ),
    ];

    for (label, doc, expected_substr) in cases {
        let err = validate_robot_gltf_json(&doc.to_string())
            .expect_err(&format!("{label}: expected validation error"));
        assert!(
            err.message.contains(expected_substr),
            "{label}: expected `{expected_substr}` in `{}`",
            err.message
        );
    }
}

#[test]
fn c_abi_edge_cases_zero_double_model_alignment_utf8_truncation_and_bad_glbs() {
    // 1. Null input + err_cap = 0 / 1 / tiny multi-byte UTF-8 truncation safety.
    let h = unsafe { three_live_robotics_create(std::ptr::null(), 10, std::ptr::null_mut(), 0) };
    assert_eq!(h, -2);
    let mut err1 = [0xAAu8; 1];
    assert_eq!(
        unsafe { three_live_robotics_create(std::ptr::null(), 10, err1.as_mut_ptr(), 1) },
        -2
    );
    assert_eq!(err1[0], 0);

    // Multi-byte UTF-8 error message truncated mid-character must still be valid UTF-8 + NUL.
    let bad_utf8_id = json!({"nodes": [{"extras": {"semanticType": "robotics.link", "threeLive": {"robotics": {"version": 1, "joint": {"id": "ééééé", "kind": "planar"}}}}}]})
        .to_string();
    for cap in 2..=32 {
        let mut buf = vec![0xFFu8; cap];
        let r = unsafe {
            three_live_robotics_create(
                bad_utf8_id.as_ptr(),
                bad_utf8_id.len(),
                buf.as_mut_ptr(),
                cap,
            )
        };
        assert_eq!(r, -2);
        let cstr = std::ffi::CStr::from_bytes_until_nul(&buf).expect("NUL-terminated");
        assert!(cstr.to_str().is_ok(), "cap={cap}: truncated error must remain valid UTF-8");
    }

    // 2. Bad GLBs: too short, bad version, non-4-byte aligned, bad chunk type, invalid UTF-8.
    let short_glb = b"glTF\x02\x00\x00\x00";
    assert!(validate_robot_glb(short_glb).is_err());

    let mut bad_ver = pack_glb("{\"nodes\":[]}", None);
    bad_ver[4..8].copy_from_slice(&1u32.to_le_bytes());
    assert!(validate_robot_glb(&bad_ver).is_err());

    let mut unaligned_glb = pack_glb("{\"nodes\":[]}", None);
    unaligned_glb.push(0);
    let new_len = unaligned_glb.len() as u32;
    unaligned_glb[8..12].copy_from_slice(&new_len.to_le_bytes());
    assert!(validate_robot_glb(&unaligned_glb).is_err());

    let mut bad_chunk = pack_glb("{\"nodes\":[]}", None);
    bad_chunk[16..20].copy_from_slice(b"BIN\0");
    assert!(validate_robot_glb(&bad_chunk).is_err());

    let mut bad_utf8_glb = pack_glb("{\"nodes\":[]}", None);
    bad_utf8_glb[20] = 0xFF;
    assert!(validate_robot_glb(&bad_utf8_glb).is_err());

    // 3. Valid 0-double model (plain non-robot GLB): `solve(NULL, 0)` succeeds with OK (0)!
    let empty_doc = "{\"asset\":{\"version\":\"2.0\"},\"nodes\":[{\"name\":\"box\"}]}";
    let empty_h = unsafe {
        three_live_robotics_create(empty_doc.as_ptr(), empty_doc.len(), std::ptr::null_mut(), 0)
    };
    assert!(empty_h > 0);
    let mut layout = [0i32; 8];
    assert_eq!(unsafe { three_live_robotics_layout(empty_h, layout.as_mut_ptr(), 8) }, 0);
    assert_eq!(unsafe { three_live_robotics_solve(empty_h, std::ptr::null_mut(), 0) }, 0);
    assert_eq!(three_live_robotics_destroy(empty_h), 0);

    // 4. Valid robot model -> bad solve inputs, unaligned buffers, & stale handle.
    let doc =
        std::fs::read_to_string(testdata_dir().join("synthetic/two_link_arm.gltf.json")).unwrap();
    let h = unsafe { three_live_robotics_create(doc.as_ptr(), doc.len(), std::ptr::null_mut(), 0) };
    assert!(h > 0);

    assert_eq!(unsafe { three_live_robotics_layout(h, layout.as_mut_ptr(), 4) }, -2);
    let total = unsafe { three_live_robotics_layout(h, layout.as_mut_ptr(), 8) } as usize;
    assert!(total > 0);

    // Unaligned layout & solve pointers rejected safely.
    let mut raw_bytes = vec![0u8; total * 8 + 16];
    let unaligned_i32 = unsafe { raw_bytes.as_mut_ptr().add(1) as *mut i32 };
    assert_eq!(unsafe { three_live_robotics_layout(h, unaligned_i32, 8) }, -2);
    let unaligned_f64 = unsafe { raw_bytes.as_mut_ptr().add(1) as *mut f64 };
    assert_eq!(unsafe { three_live_robotics_solve(h, unaligned_f64, total) }, -2);

    // Buffer too short
    let mut short_buf = vec![0.0f64; total - 1];
    assert_eq!(
        unsafe { three_live_robotics_solve(h, short_buf.as_mut_ptr(), short_buf.len()) },
        -2
    );

    // NaN / Inf joint values
    let mut buf = vec![0.0f64; total];
    buf[0] = f64::NAN;
    assert_eq!(unsafe { three_live_robotics_solve(h, buf.as_mut_ptr(), buf.len()) }, -2);
    buf[0] = f64::INFINITY;
    assert_eq!(unsafe { three_live_robotics_solve(h, buf.as_mut_ptr(), buf.len()) }, -2);

    // Stale handle
    assert_eq!(three_live_robotics_destroy(h), 0);
    buf[0] = 0.0;
    assert_eq!(unsafe { three_live_robotics_solve(h, buf.as_mut_ptr(), buf.len()) }, -1);
    assert_eq!(unsafe { three_live_robotics_layout(h, layout.as_mut_ptr(), 8) }, -1);
    assert_eq!(unsafe { three_live_robotics_metadata_json(h, std::ptr::null_mut(), 0) }, -1);
}
