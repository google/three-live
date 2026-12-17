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

#![cfg(feature = "boa")]

//! End-to-end Boa compilation + `validate_glb_bytes` + `validate_and_lint_scene` test for
//! walkthrough bookmark ergonomics (`target` fallback, `eyePosition` alias, node-level
//! `userData.bookmark`, and `TL201`/`TL202` schema diagnostics).

use serde_json::Value;
use three_live_compiler::{transcode_three_to_glb, validate_and_lint_scene, validate_glb_bytes};

fn parse_glb_json(glb: &[u8]) -> Value {
    assert!(glb.len() >= 20 && &glb[0..4] == b"glTF");
    let json_len = u32::from_le_bytes(glb[12..16].try_into().unwrap()) as usize;
    assert_eq!(&glb[16..20], b"JSON");
    serde_json::from_slice(&glb[20..20 + json_len]).unwrap()
}

#[test]
fn boa_bookmarks_normalize_target_and_eye_position_with_zero_warnings() {
    let script = r#"
      const floor = new THREE.Mesh(
        new THREE.BoxGeometry(10, 0.2, 10),
        new THREE.MeshStandardMaterial({ color: 0x808080, roughness: 0.8 })
      );
      floor.position.set(0, -0.1, 0);
      scene.add(floor);

      scene.userData.bookmarks = [
        { name: 'Entry', position: [0, 0, 5], target: [0, 1.65, 0] },
        { name: 'EyeView', eyePosition: [3, 2.65, 0], target: [-1, 2.65, 0] }
      ];

      const marker = new THREE.Object3D();
      marker.name = 'HallMarker';
      marker.position.set(0, 0, 4);
      marker.userData.bookmark = { name: 'Hall', target: [4, 1.65, 4] };
      scene.add(marker);
    "#;

    let glb =
        transcode_three_to_glb(script).expect("compile script with target/eyePosition bookmarks");
    let gj = parse_glb_json(&glb);
    let bms = gj["scenes"][0]["extras"]["bookmarks"]
        .as_array()
        .expect("scenes[0].extras.bookmarks array");
    assert_eq!(bms.len(), 2);
    assert_eq!(bms[0]["name"].as_str(), Some("Entry"));
    assert!((bms[0]["yawDeg"].as_f64().unwrap() - 0.0).abs() < 1e-6);
    assert!((bms[0]["pitchDeg"].as_f64().unwrap() - 0.0).abs() < 1e-6);

    assert_eq!(bms[1]["name"].as_str(), Some("EyeView"));
    let eye_pos = bms[1]["position"].as_array().expect("normalized position");
    assert!((eye_pos[0].as_f64().unwrap() - 3.0).abs() < 1e-6);
    assert!((eye_pos[1].as_f64().unwrap() - 1.0).abs() < 1e-6);
    assert!((eye_pos[2].as_f64().unwrap() - 0.0).abs() < 1e-6);
    assert!(
        bms[1].get("eyePosition").is_none(),
        "eyePosition should normalize cleanly to position"
    );
    assert!((bms[1]["yawDeg"].as_f64().unwrap() - 90.0).abs() < 1e-6);
    assert!((bms[1]["pitchDeg"].as_f64().unwrap() - 0.0).abs() < 1e-6);

    let hall_node = gj["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|n| n["name"].as_str() == Some("HallMarker"))
        .expect("HallMarker node");
    assert!((hall_node["extras"]["bookmark"]["yawDeg"].as_f64().unwrap() - -90.0).abs() < 1e-6);
    assert!((hall_node["extras"]["bookmark"]["pitchDeg"].as_f64().unwrap() - 0.0).abs() < 1e-6);

    let (sg, glb_diags) = validate_glb_bytes(&glb);
    assert!(sg.is_some());
    let glb_bm_diags: Vec<_> = glb_diags
        .iter()
        .filter(|d| d.severity == "error" || d.code == "TL201" || d.code == "TL202")
        .collect();
    assert!(
        glb_bm_diags.is_empty(),
        "expected 0 errors/TL201/TL202 from validate_glb_bytes, got: {:?}",
        glb_bm_diags
    );

    let report = validate_and_lint_scene(script, "walkthrough_bookmarks.js", 1.0);
    let scene_bm_diags: Vec<_> = report
        .diagnostics
        .iter()
        .filter(|d| d.severity == "error" || d.code == "TL201" || d.code == "TL202")
        .collect();
    assert!(
        scene_bm_diags.is_empty(),
        "expected 0 errors/TL201/TL202 from validate_and_lint_scene, got: {:?}",
        scene_bm_diags
    );
}

#[test]
fn boa_bookmarks_warn_on_look_at_and_missing_look_keys() {
    let script = r#"
      const box = new THREE.Mesh(
        new THREE.BoxGeometry(2, 1, 2),
        new THREE.MeshStandardMaterial({ color: 0x6080a0 })
      );
      box.position.set(0, 0.5, 0);
      scene.add(box);

      scene.userData.bookmarks = [
        { name: 'BadLookAt', position: [0, 0, 5], lookAt: [0, 1, 0] },
        { name: 'MissingYaw', position: [2, 0, 5] }
      ];
    "#;

    let report = validate_and_lint_scene(script, "bad_bookmarks.js", 1.0);
    assert!(
        report.diagnostics.iter().any(|d| d.code == "TL201" && d.message.contains("lookAt")),
        "validate_and_lint_scene should emit TL201 for lookAt: {:?}",
        report.diagnostics
    );
    assert!(
        report
            .diagnostics
            .iter()
            .any(|d| d.code == "TL202" && d.message.contains("omits 'yawDeg', 'yaw', and 'target'")),
        "validate_and_lint_scene should emit TL202 for missing look keys: {:?}",
        report.diagnostics
    );

    let glb = transcode_three_to_glb(script).expect("warnings should not block GLB compile");
    let (_, glb_diags) = validate_glb_bytes(&glb);
    assert!(
        glb_diags.iter().any(|d| d.code == "TL201" && d.message.contains("lookAt")),
        "validate_glb_bytes should also emit TL201 for preserved lookAt key: {:?}",
        glb_diags
    );
    assert!(
        glb_diags
            .iter()
            .any(|d| d.code == "TL202" && d.message.contains("omits 'yawDeg', 'yaw', and 'target'")),
        "validate_glb_bytes should also emit TL202 for missing look keys: {:?}",
        glb_diags
    );
}

#[test]
fn boa_bookmarks_do_not_mask_null_position_or_malformed_yaw() {
    let script = r#"
      const box = new THREE.Mesh(
        new THREE.BoxGeometry(2, 1, 2),
        new THREE.MeshStandardMaterial({ color: 0x6080a0 })
      );
      box.position.set(0, 0.5, 0);
      scene.add(box);

      scene.userData.bookmarks = [
        { name: 'NullPos', position: null, eyePosition: [0, 1.65, 5], yawDeg: 0 },
        { name: 'BadYaw', position: [0, 0, 5], yawDeg: '90deg', target: [0, 1.65, 0] }
      ];
    "#;

    let report = validate_and_lint_scene(script, "malformed_bookmarks.js", 1.0);
    for needle in ["both 'position' and 'eyePosition'", "invalid 'position'", "invalid 'yawDeg'"] {
        assert!(
            report.diagnostics.iter().any(|d| d.code == "TL202" && d.message.contains(needle)),
            "validate_and_lint_scene should emit TL202 containing '{needle}': {:?}",
            report.diagnostics
        );
    }

    let glb = transcode_three_to_glb(script).expect("compile malformed bookmark warnings");
    let (_, glb_diags) = validate_glb_bytes(&glb);
    for needle in ["both 'position' and 'eyePosition'", "invalid 'position'", "invalid 'yawDeg'"] {
        assert!(
            glb_diags.iter().any(|d| d.code == "TL202" && d.message.contains(needle)),
            "validate_glb_bytes should emit TL202 containing '{needle}': {:?}",
            glb_diags
        );
    }
}
