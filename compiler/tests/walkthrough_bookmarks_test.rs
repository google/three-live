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
//! canonical `scene.userData.threeLive.bookmarks` export and `TL201`/`TL202` schema diagnostics.

use serde_json::{json, Value};
use three_live_compiler::{transcode_three_to_glb, validate_and_lint_scene, validate_glb_bytes};

fn parse_glb_json(glb: &[u8]) -> Value {
    assert!(glb.len() >= 20 && &glb[0..4] == b"glTF");
    let json_len = u32::from_le_bytes(glb[12..16].try_into().unwrap()) as usize;
    assert_eq!(&glb[16..20], b"JSON");
    serde_json::from_slice(&glb[20..20 + json_len]).unwrap()
}

fn wrap_glb(doc: &Value) -> Vec<u8> {
    let mut json = serde_json::to_vec(doc).unwrap();
    while !json.len().is_multiple_of(4) {
        json.push(b' ');
    }
    let total = (12 + 8 + json.len()) as u32;
    let mut out = Vec::with_capacity(total as usize);
    out.extend_from_slice(&0x46546C67u32.to_le_bytes());
    out.extend_from_slice(&2u32.to_le_bytes());
    out.extend_from_slice(&total.to_le_bytes());
    out.extend_from_slice(&(json.len() as u32).to_le_bytes());
    out.extend_from_slice(&0x4E4F534Au32.to_le_bytes());
    out.extend_from_slice(&json);
    out
}

fn assert_vec3_approx(val: &Value, expected: [f64; 3], label: &str) {
    let arr = val.as_array().unwrap_or_else(|| panic!("{label} should be a JSON array: {val:?}"));
    assert_eq!(arr.len(), 3, "{label} should have 3 elements: {arr:?}");
    for (i, exp) in expected.iter().enumerate() {
        let got = arr[i].as_f64().unwrap_or_else(|| panic!("{label}[{i}] should be numeric"));
        assert!((got - exp).abs() < 1e-6, "{label}[{i}] expected {exp}, got {got}");
    }
}

#[test]
fn boa_bookmarks_preserve_eye_target_and_mode_with_zero_warnings() {
    let script = r#"
      const floor = new THREE.Mesh(
        new THREE.BoxGeometry(10, 0.2, 10),
        new THREE.MeshStandardMaterial({ color: 0x808080, roughness: 0.8 })
      );
      floor.position.set(0, -0.1, 0);
      scene.add(floor);

      scene.userData.threeLive = {
        bookmarks: [
          { name: 'Entry', mode: 'walk', eye: [0, 1.65, 5], target: [0, 1.65, 0] },
          { name: 'Overview', eye: [3, 2.65, 0], target: [-1, 2.65, 0], fovDeg: 50, lensShift: 0.05 },
          { name: 'FlyBy', mode: 'FLY', eye: [0, 10, 15], yawDeg: 45, pitchDeg: -15, eyeHeight: 1.7 }
        ]
      };
    "#;

    let glb =
        transcode_three_to_glb(script).expect("compile script with threeLive.bookmarks");
    let gj = parse_glb_json(&glb);
    assert!(
        gj["scenes"][0]["extras"].get("bookmarks").is_none(),
        "legacy scenes[0].extras.bookmarks should not be emitted"
    );
    let bms = gj["scenes"][0]["extras"]["threeLive"]["bookmarks"]
        .as_array()
        .expect("scenes[0].extras.threeLive.bookmarks array");
    assert_eq!(bms.len(), 3);

    assert_eq!(bms[0]["name"].as_str(), Some("Entry"));
    assert_eq!(bms[0]["mode"].as_str(), Some("walk"));
    assert_vec3_approx(&bms[0]["eye"], [0.0, 1.65, 5.0], "Entry.eye");
    assert_vec3_approx(&bms[0]["target"], [0.0, 1.65, 0.0], "Entry.target");
    assert!(bms[0].get("position").is_none(), "Entry should not emit legacy position");

    assert_eq!(bms[1]["name"].as_str(), Some("Overview"));
    assert_eq!(bms[1]["mode"].as_str(), Some("orbit"));
    assert_vec3_approx(&bms[1]["eye"], [3.0, 2.65, 0.0], "Overview.eye");
    assert_vec3_approx(&bms[1]["target"], [-1.0, 2.65, 0.0], "Overview.target");
    assert!((bms[1]["fovDeg"].as_f64().unwrap() - 50.0).abs() < 1e-6);
    assert!((bms[1]["lensShift"].as_f64().unwrap() - 0.05).abs() < 1e-6);

    assert_eq!(bms[2]["name"].as_str(), Some("FlyBy"));
    assert_eq!(bms[2]["mode"].as_str(), Some("fly"));
    assert_vec3_approx(&bms[2]["eye"], [0.0, 10.0, 15.0], "FlyBy.eye");
    assert!((bms[2]["yawDeg"].as_f64().unwrap() - 45.0).abs() < 1e-6);
    assert!((bms[2]["pitchDeg"].as_f64().unwrap() - -15.0).abs() < 1e-6);
    assert!((bms[2]["eyeHeight"].as_f64().unwrap() - 1.7).abs() < 1e-6);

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

      scene.userData.threeLive = {
        bookmarks: [
          { name: 'BadLookAt', eye: [0, 1.65, 5], lookAt: [0, 1, 0] },
          { name: 'MissingLook', eye: [2, 1.65, 5] }
        ]
      };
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
            .any(|d| d.code == "TL202" && d.message.contains("omits 'target' and 'yawDeg'")),
        "validate_and_lint_scene should emit TL202 for missing look keys: {:?}",
        report.diagnostics
    );

    // Export strips unknown keys (`lookAt`), leaving `eye` intact and still warning on omitted look.
    let glb = transcode_three_to_glb(script).expect("warnings should not block GLB compile");
    let gj = parse_glb_json(&glb);
    let bms = gj["scenes"][0]["extras"]["threeLive"]["bookmarks"]
        .as_array()
        .expect("exported bookmarks");
    assert_eq!(bms.len(), 2);
    assert!(bms[0].get("lookAt").is_none(), "unknown lookAt key should be stripped on export");
    let (_, glb_diags) = validate_glb_bytes(&glb);
    assert!(
        glb_diags
            .iter()
            .any(|d| d.code == "TL202" && d.message.contains("omits 'target' and 'yawDeg'")),
        "validate_glb_bytes should emit TL202 for missing look keys: {:?}",
        glb_diags
    );

    // Raw GLB with unstripped `lookAt` is flagged directly by `validate_glb_bytes`.
    let raw_glb = wrap_glb(&json!({
        "asset": { "version": "2.0" },
        "scene": 0,
        "scenes": [{
            "extras": {
                "threeLive": {
                    "bookmarks": [
                        { "name": "BadLookAt", "eye": [0.0, 1.65, 5.0], "lookAt": [0.0, 1.0, 0.0] }
                    ]
                }
            }
        }]
    }));
    let (_, raw_diags) = validate_glb_bytes(&raw_glb);
    assert!(
        raw_diags.iter().any(|d| d.code == "TL201" && d.message.contains("lookAt")),
        "validate_glb_bytes should emit TL201 for raw lookAt key: {:?}",
        raw_diags
    );
}

#[test]
fn boa_bookmarks_warn_on_malformed_and_legacy_fields() {
    let script = r#"
      const box = new THREE.Mesh(
        new THREE.BoxGeometry(2, 1, 2),
        new THREE.MeshStandardMaterial({ color: 0x6080a0 })
      );
      box.position.set(0, 0.5, 0);
      scene.add(box);

      scene.userData.threeLive = {
        bookmarks: [
          { name: 'LegacyPos', position: [0, 0, 5], yawDeg: 0 },
          { name: 'BadFields', mode: 'teleport', eye: [0, 1.65, 5], yawDeg: '90deg' },
          { name: 'BadEye', eye: [1], target: [0, 0, 0] }
        ]
      };
    "#;

    let report = validate_and_lint_scene(script, "malformed_bookmarks.js", 1.0);
    assert!(
        report.diagnostics.iter().any(|d| d.code == "TL201" && d.message.contains("position")),
        "validate_and_lint_scene should emit TL201 for legacy position: {:?}",
        report.diagnostics
    );
    for needle in ["missing or invalid 'eye'", "invalid 'mode'", "invalid 'yawDeg'"] {
        assert!(
            report.diagnostics.iter().any(|d| d.code == "TL202" && d.message.contains(needle)),
            "validate_and_lint_scene should emit TL202 containing '{needle}': {:?}",
            report.diagnostics
        );
    }

    // Export drops invalid bookmarks (missing/invalid `eye`, invalid `mode`).
    let glb = transcode_three_to_glb(script).expect("compile malformed bookmark warnings");
    let gj = parse_glb_json(&glb);
    assert!(
        gj["scenes"][0]["extras"]["threeLive"]["bookmarks"].is_null(),
        "invalid bookmarks should be dropped during export: {:?}",
        gj["scenes"][0]["extras"]
    );

    // Raw GLB with malformed/legacy fields is flagged directly by `validate_glb_bytes`.
    let raw_glb = wrap_glb(&json!({
        "asset": { "version": "2.0" },
        "scene": 0,
        "scenes": [{
            "extras": {
                "threeLive": {
                    "bookmarks": [
                        { "name": "LegacyPos", "position": [0.0, 0.0, 5.0], "yawDeg": 0.0 },
                        { "name": "BadFields", "mode": "teleport", "eye": [0.0, 1.65, 5.0], "yawDeg": "90deg" },
                        { "name": "BadEye", "eye": [1.0], "target": [0.0, 0.0, 0.0] }
                    ]
                }
            }
        }]
    }));
    let (_, raw_diags) = validate_glb_bytes(&raw_glb);
    assert!(
        raw_diags.iter().any(|d| d.code == "TL201" && d.message.contains("position")),
        "validate_glb_bytes should emit TL201 for raw legacy position: {:?}",
        raw_diags
    );
    for needle in ["missing required 'eye'", "invalid 'mode'", "invalid 'yawDeg'", "invalid 'eye'"] {
        assert!(
            raw_diags.iter().any(|d| d.code == "TL202" && d.message.contains(needle)),
            "validate_glb_bytes should emit TL202 containing '{needle}': {:?}",
            raw_diags
        );
    }
}
