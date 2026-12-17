#![cfg(feature = "boa")]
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

use three_live_compiler::{
    glb_compress::GlbCompression, read_glb, transcode_three_to_glb,
    transcode_three_to_glb_with_compression, validate_and_lint_scene, validate_glb_bytes,
};

#[test]
fn test_arch_pr7_tray_ceiling_boa_and_spatial_lint_parity() {
    let script = r#"
        // 1. Rectangular stepped 1-tier tray ceiling (shorthand tray: true)
        const rectStep1 = THREE.Architecture.createCeilingGroup(
            {
                name: 'RectStep1Tray',
                width: 6.0,
                depth: 5.0,
                thickness: 0.2,
                ceilingY: 2.8,
                plenumTopY: 3.25,
                tray: true,
            },
            { ceiling: 0xf4f3ef, cove: 0xedeae4, emissive: 0xfff4df }
        );
        scene.add(rectStep1);

        // 2. Rectangular stepped 2-tier tray ceiling with asymmetric inset & custom lighting
        const rectStep2 = THREE.Architecture.createCeilingGroup(
            {
                name: 'RectStep2Tray',
                width: 7.0,
                depth: 5.5,
                thickness: 0.2,
                ceilingY: 2.8,
                plenumTopY: 3.3,
                tray: {
                    inset: [0.65, 0.5],
                    recessDepth: 0.32,
                    profile: 'stepped',
                    tiers: 2,
                    tierInset: 0.38,
                    lighting: { role: 'interior-lamp', emissivePeak: 3.4 },
                },
            },
            0xf2efe9
        );
        rectStep2.position.set(9.0, 0, 0);
        scene.add(rectStep2);

        // 3. Rectangular beveled 45° tray ceiling with concealed LED shelf
        const rectBevel = THREE.Architecture.createCeilingGroup(
            {
                name: 'RectBevelTray',
                width: 6.4,
                depth: 5.2,
                thickness: 0.18,
                ceilingY: 2.8,
                plenumTopY: 3.25,
                tray: {
                    inset: 0.55,
                    recessDepth: 0.28,
                    profile: 'beveled',
                    shelfWidth: 0.09,
                    shelfLift: 0.015,
                },
            },
            { ceiling: 0xf5f4f0, led: 0xffeacc }
        );
        rectBevel.position.set(0, 0, 8.0);
        scene.add(rectBevel);

        // 4. Polygonal L-shaped room tray ceilings (stepped 1-tier, stepped 2-tier, and beveled)
        const lPoly = [[0, 0], [8, 0], [8, 4], [4, 4], [4, 8], [0, 8]];
        const lStepped = THREE.Architecture.createCeilingGroup(
            {
                name: 'LRoomStepTray',
                polygon: lPoly,
                thickness: 0.18,
                ceilingY: 2.9,
                plenumTopY: 3.35,
                tray: {
                    inset: 0.5,
                    recessDepth: 0.25,
                    profile: 'stepped',
                    tiers: 2,
                    tierInset: 0.35,
                },
            },
            { ceiling: 0xf4f3ef, emissive: 0xfff5e2 }
        );
        lStepped.position.set(9.0, 0, 6.0);
        scene.add(lStepped);

        const lBeveled = THREE.Architecture.createCeilingGroup(
            {
                name: 'LRoomBevelTray',
                polygon: lPoly,
                thickness: 0.18,
                ceilingY: 2.9,
                plenumTopY: 3.35,
                tray: {
                    inset: 0.5,
                    recessDepth: 0.26,
                    profile: 'beveled',
                    lighting: false,
                },
            },
            { ceiling: 0xf4f3ef }
        );
        lBeveled.position.set(-12.0, 0, 6.0);
        scene.add(lBeveled);

        // 5. Rectangular beveled 2-tier tray ceiling (with oversized bevelWidth clamped jointly across both tiers)
        const rectBevel2 = THREE.Architecture.createCeilingGroup(
            {
                name: 'RectBevel2Tray',
                width: 6.0,
                depth: 6.0,
                thickness: 0.18,
                ceilingY: 2.8,
                plenumTopY: 3.3,
                tray: {
                    inset: 0.5,
                    recessDepth: 0.3,
                    profile: 'beveled',
                    tiers: 2,
                    tierInset: 0.35,
                    bevelWidth: 4.0,
                },
            },
            { ceiling: 0xf4f3ef, cove: 0xedeae4, emissive: 0xfff4df }
        );
        rectBevel2.position.set(-12.0, 0, -4.0);
        scene.add(rectBevel2);
    "#;

    // 1. Compile raw GLB via Boa
    let glb = transcode_three_to_glb(script).expect("compile PR 7 tray ceiling scene via Boa");
    let sg = read_glb(&glb).expect("read_glb PR 7 scene");

    for expected in [
        "RectStep1Tray_slab",
        "RectStep1Tray_tray",
        "RectStep1Tray_tray_led",
        "RectStep2Tray_slab",
        "RectStep2Tray_tray",
        "RectStep2Tray_tray_led",
        "RectBevelTray_slab",
        "RectBevelTray_tray",
        "RectBevelTray_tray_led",
        "LRoomStepTray_slab",
        "LRoomStepTray_tray",
        "LRoomStepTray_tray_led",
        "LRoomBevelTray_slab",
        "LRoomBevelTray_tray",
        "LRoomBevelTray_tray_led",
        "RectBevel2Tray_slab",
        "RectBevel2Tray_tray",
        "RectBevel2Tray_tray_led",
    ] {
        assert!(sg.nodes.iter().any(|n| n.name == expected), "missing compiled node {expected}");
    }

    // 2. Verify extras.xr.lighting on LED strips & omitted on lighting: false
    let json_len = u32::from_le_bytes([glb[12], glb[13], glb[14], glb[15]]) as usize;
    let gltf: serde_json::Value =
        serde_json::from_slice(&glb[20..20 + json_len]).expect("parse GLB JSON");
    let nodes = gltf["nodes"].as_array().expect("gltf nodes");

    let step1_led = nodes
        .iter()
        .find(|n| n["name"].as_str() == Some("RectStep1Tray_tray_led"))
        .expect("RectStep1Tray_tray_led node");
    assert_eq!(
        step1_led["extras"]["xr"]["lighting"]["role"].as_str(),
        Some("interior-lamp"),
        "expected default extras.xr.lighting role='interior-lamp'"
    );
    assert_eq!(
        step1_led["extras"]["xr"]["lighting"]["emissivePeak"].as_f64(),
        Some(2.5),
        "expected default extras.xr.lighting emissivePeak=2.5"
    );

    let step2_led = nodes
        .iter()
        .find(|n| n["name"].as_str() == Some("RectStep2Tray_tray_led"))
        .expect("RectStep2Tray_tray_led node");
    assert_eq!(
        step2_led["extras"]["xr"]["lighting"]["emissivePeak"].as_f64(),
        Some(3.4),
        "expected custom emissivePeak=3.4 on RectStep2Tray_tray_led"
    );

    let l_bev_led = nodes
        .iter()
        .find(|n| n["name"].as_str() == Some("LRoomBevelTray_tray_led"))
        .expect("LRoomBevelTray_tray_led node");
    assert!(
        l_bev_led["extras"]["xr"]["lighting"].is_null(),
        "lighting: false must omit extras.xr.lighting on LRoomBevelTray_tray_led"
    );

    // 3. Validate raw GLB bytes (0 errors / 0 TL201-202 / 0 TL210-211)
    let (validated_sg, glb_diags) = validate_glb_bytes(&glb);
    assert!(validated_sg.is_some(), "validate_glb_bytes must parse compiled GLB");
    let glb_bad: Vec<_> = glb_diags
        .iter()
        .filter(|d| {
            d.severity == "error"
                || matches!(d.code.as_str(), "TL201" | "TL202" | "TL210" | "TL211")
        })
        .collect();
    assert!(
        glb_bad.is_empty(),
        "expected 0 errors / 0 TL201-202 / 0 TL210-211 from validate_glb_bytes, got {glb_bad:?}"
    );

    // 4. Full validate_and_lint_scene check (0 errors / 0 TL201-202 / 0 TL210-211 / 0 TL308)
    let report = validate_and_lint_scene(script, "arch_pr7_tray_ceiling.js", 1.0);
    let scene_bad: Vec<_> = report
        .diagnostics
        .iter()
        .filter(|d| {
            d.severity == "error"
                || matches!(d.code.as_str(), "TL201" | "TL202" | "TL210" | "TL211" | "TL308")
        })
        .collect();
    assert!(
        scene_bad.is_empty(),
        "expected 0 errors / 0 TL201-202 / 0 TL210-211 / 0 TL308 in validate_and_lint_scene, got {scene_bad:?}"
    );

    // 5. --compress=quantize (KHR_mesh_quantization) compilation + validation check
    let quant_glb =
        transcode_three_to_glb_with_compression(script, false, GlbCompression::Quantize)
            .expect("compile PR 7 tray ceiling scene with --compress=quantize");
    assert!(
        quant_glb.len() < glb.len(),
        "expected quantized GLB ({}) < raw GLB ({})",
        quant_glb.len(),
        glb.len()
    );
    let q_json_len =
        u32::from_le_bytes([quant_glb[12], quant_glb[13], quant_glb[14], quant_glb[15]]) as usize;
    let q_gltf: serde_json::Value =
        serde_json::from_slice(&quant_glb[20..20 + q_json_len]).expect("parse quantized GLB JSON");
    let q_exts = q_gltf["extensionsUsed"].as_array().expect("quantized extensionsUsed");
    assert!(
        q_exts.iter().any(|e| e.as_str() == Some("KHR_mesh_quantization")),
        "expected KHR_mesh_quantization in quantized GLB"
    );
    let (q_sg, q_diags) = validate_glb_bytes(&quant_glb);
    assert!(q_sg.is_some(), "validate_glb_bytes must parse quantized GLB");
    let q_bad: Vec<_> = q_diags
        .iter()
        .filter(|d| {
            d.severity == "error"
                || matches!(d.code.as_str(), "TL201" | "TL202" | "TL210" | "TL211")
        })
        .collect();
    assert!(
        q_bad.is_empty(),
        "expected 0 errors / 0 TL201-202 / 0 TL210-211 on quantized PR 7 GLB, got {q_bad:?}"
    );
}
