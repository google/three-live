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
fn test_arch_pr4_stairs_railings_and_wall_handrail_boa_parity() {
    let script = r#"
        // 1. U-stair with sloped drywall soffit underside, center pony-wall & outer wall-handrail
        const uStairGeo = new THREE.Architecture.StaircaseGeometry({
            mode: 'u-shape',
            turn: 'right',
            rise: 2.8,
            width: 1.05,
            underside: 'sloped',
            waistThickness: 0.18,
            topLanding: 1.0,
            rightRailing: { style: 'pony-wall', wallThickness: 0.12, capStyle: 'overhang' },
            leftRailing: { style: 'wall-handrail', profile: 'round', returns: true },
        });
        const uStairMesh = new THREE.Mesh(
            uStairGeo,
            THREE.Architecture.materials(uStairGeo, {
                stair: 0xb6956c,
                soffit: 0xf4f2ee,
                wall: 0xece9e3,
                cap: 0x8b6b4a,
                rail: 0x26292d,
                hardware: 0xc0c4c8,
            })
        );
        uStairMesh.name = 'SlopedUStair';
        scene.add(uStairMesh);

        // 2. L-stair with sloped underside + upper-flight-only glass guard (flights: [1])
        const lStairGeo = new THREE.Architecture.StaircaseGeometry({
            mode: 'l-shape',
            turn: 'left',
            rise: 2.8,
            width: 1.0,
            underside: 'sloped',
            leftRailing: { style: 'glass', mountStyle: 'channel', topRail: true, flights: [1] },
            rightRailing: 'none',
        });
        const lStairMesh = new THREE.Mesh(
            lStairGeo,
            THREE.Architecture.materials(lStairGeo, {
                stair: 0xc0a078,
                soffit: 0xf2f0ec,
                frame: 0x26292d,
                hardware: 0xc0c4c8,
            })
        );
        lStairMesh.name = 'SlopedLStair';
        lStairMesh.position.set(5.5, 0, 0);
        scene.add(lStairMesh);

        // 3. Frameless spigot glass balustrade along sloped + level balcony polyline
        const glassGeo = new THREE.Architecture.RailingGeometry({
            style: 'glass',
            mountStyle: 'spigot',
            topRail: false,
            glassThickness: 0.012,
            path: [[0, 0, 5.0], [2.4, 0, 5.0], [2.4, 0, 7.2]],
            height: 1.07,
        });
        const glassMesh = new THREE.Mesh(
            glassGeo,
            THREE.Architecture.materials(glassGeo, { hardware: 0xc8ccd0 })
        );
        glassMesh.name = 'FramelessGlassBalustrade';
        scene.add(glassMesh);

        // 4. Turned spindle railing along sloped stair run
        const spindleGeo = new THREE.Architecture.RailingGeometry({
            style: 'spindle',
            balusterProfile: 'turned',
            path: [[4.0, 0, 5.0], [6.6, 1.6, 5.0], [7.8, 1.6, 5.0]],
            height: 1.05,
        });
        const spindleMesh = new THREE.Mesh(
            spindleGeo,
            THREE.Architecture.materials(spindleGeo, { frame: 0x6b4c32 })
        );
        spindleMesh.name = 'TurnedSpindleRailing';
        scene.add(spindleMesh);

        // 5. Standalone mitered pony-wall guardrail (flush cap)
        const ponyGeo = new THREE.Architecture.RailingGeometry({
            style: 'pony-wall',
            capStyle: 'flush',
            wallThickness: 0.14,
            path: [[-4.0, 0, 0], [-4.0, 0, 2.5], [-2.5, 0, 2.5]],
            height: 1.0,
        });
        const ponyMesh = new THREE.Mesh(
            ponyGeo,
            THREE.Architecture.materials(ponyGeo, { wall: 0xf0ede6, cap: 0x8b6b4a })
        );
        ponyMesh.name = 'FlushPonyWall';
        scene.add(ponyMesh);

        // 6. WallHandrailGroup with underside LED strip tagged userData.xr.lighting
        const ledRail = THREE.Architecture.createWallHandrailGroup(
            {
                name: 'CorridorLedRail',
                path: [[-4.0, 0.9, 5.0], [-1.0, 2.5, 5.0]],
                wallNormal: [0, 0, 1],
                profile: 'round',
                diameter: 0.038,
                wallClearance: 0.05,
                bracketSpacing: 1.2,
                returns: true,
                ledStrip: true,
                lighting: { role: 'interior-lamp', emissivePeak: 2.8 },
            },
            { rail: 0x8b6b4a, hardware: 0x26292d, led: 0xfff4df }
        );
        scene.add(ledRail);

        // 7. WallHandrailGroup with lighting: false + square profile
        const noLightRail = THREE.Architecture.createWallHandrailGroup(
            {
                name: 'NoLightSquareRail',
                path: [[-4.0, 0.9, 7.0], [-1.5, 0.9, 7.0]],
                wallNormal: [0, 0, 1],
                profile: 'square',
                returns: true,
                ledStrip: true,
                lighting: false,
            },
            { rail: 0x26292d, hardware: 0x94a3b8 }
        );
        scene.add(noLightRail);

        // 8. Audit regression fixtures: L-stair outer wall-handrail on default square landing,
        //    straight stair with standoff glass on BOTH sides, closed-loop pony-wall, & winder-u stitched rail
        const lOuterWhGeo = new THREE.Architecture.StaircaseGeometry({
            mode: 'l-shape',
            turn: 'right',
            rise: 2.8,
            width: 1.0,
            underside: 'sloped',
            leftRailing: { style: 'wall-handrail', profile: 'round', returns: true },
            rightRailing: { style: 'pony-wall', wallThickness: 0.12, capStyle: 'overhang' },
        });
        const lOuterWhMesh = new THREE.Mesh(
            lOuterWhGeo,
            THREE.Architecture.materials(lOuterWhGeo, { tread: 0xb6956c, soffit: 0xf4f2ee, wall: 0xedeae4, cap: 0x8b6b4a })
        );
        lOuterWhMesh.name = 'LStairOuterHandrail';
        lOuterWhMesh.position.set(11.0, 0, 0);
        scene.add(lOuterWhMesh);

        const standoffStairGeo = new THREE.Architecture.StaircaseGeometry({
            mode: 'straight',
            rise: 2.4,
            width: 1.0,
            underside: 'sloped',
            leftRailing: { style: 'glass', mountStyle: 'standoff', topRail: false },
            rightRailing: { style: 'glass', mountStyle: 'standoff', topRail: false },
        });
        const standoffStairMesh = new THREE.Mesh(
            standoffStairGeo,
            THREE.Architecture.materials(standoffStairGeo, [0xb6956c])
        );
        standoffStairMesh.name = 'StandoffGlassStair';
        standoffStairMesh.position.set(11.0, 0, 6.0);
        scene.add(standoffStairMesh);

        const closedPonyGeo = new THREE.Architecture.RailingGeometry({
            style: 'pony-wall',
            capStyle: 'overhang',
            wallThickness: 0.14,
            height: 1.0,
            path: [[-8.0, 0, 0], [-6.0, 0, 0], [-6.0, 0, 2.0], [-8.0, 0, 2.0], [-8.0, 0, 0]],
        });
        const closedPonyMesh = new THREE.Mesh(
            closedPonyGeo,
            THREE.Architecture.materials(closedPonyGeo, { wall: 0xf0ede6, cap: 0x8b6b4a })
        );
        closedPonyMesh.name = 'ClosedLoopPonyWall';
        scene.add(closedPonyMesh);

        const winderUGeo = new THREE.Architecture.StaircaseGeometry({
            mode: 'winder-u',
            turn: 'right',
            rise: 2.8,
            width: 1.0,
            underside: 'sloped',
            topLanding: 0.9,
            leftRailing: { style: 'wall-handrail', profile: 'round', returns: true, width: 0.042 },
            rightRailing: 'none',
        });
        const winderUMesh = new THREE.Mesh(
            winderUGeo,
            THREE.Architecture.materials(winderUGeo, { stair: 0xc0a078, soffit: 0xf2f0ec })
        );
        winderUMesh.name = 'WinderUStitchedRail';
        winderUMesh.position.set(-8.0, 0, 5.0);
        scene.add(winderUMesh);
    "#;

    // 1. Compile raw GLB via Boa
    let glb = transcode_three_to_glb(script).expect("compile PR 4 Arch kit scene via Boa");
    let sg = read_glb(&glb).expect("read_glb PR 4 scene");

    for expected in [
        "SlopedUStair",
        "SlopedLStair",
        "FramelessGlassBalustrade",
        "TurnedSpindleRailing",
        "FlushPonyWall",
        "CorridorLedRail",
        "CorridorLedRail_rail",
        "CorridorLedRail_led",
        "NoLightSquareRail_rail",
        "NoLightSquareRail_led",
        "LStairOuterHandrail",
        "StandoffGlassStair",
        "ClosedLoopPonyWall",
        "WinderUStitchedRail",
    ] {
        assert!(sg.nodes.iter().any(|n| n.name == expected), "missing compiled node {expected}");
    }

    // 2. Verify extras.xr.lighting on LED rail strip & omitted on lighting: false
    let json_len = u32::from_le_bytes([glb[12], glb[13], glb[14], glb[15]]) as usize;
    let gltf: serde_json::Value =
        serde_json::from_slice(&glb[20..20 + json_len]).expect("parse GLB JSON");
    let nodes = gltf["nodes"].as_array().expect("gltf nodes");
    let led_node = nodes
        .iter()
        .find(|n| n["name"].as_str() == Some("CorridorLedRail_led"))
        .expect("CorridorLedRail_led node");
    assert_eq!(
        led_node["extras"]["xr"]["lighting"]["role"].as_str(),
        Some("interior-lamp"),
        "expected extras.xr.lighting role='interior-lamp' on CorridorLedRail_led"
    );
    assert_eq!(
        led_node["extras"]["xr"]["lighting"]["emissivePeak"].as_f64(),
        Some(2.8),
        "expected extras.xr.lighting emissivePeak=2.8 on CorridorLedRail_led"
    );
    let no_light_led = nodes
        .iter()
        .find(|n| n["name"].as_str() == Some("NoLightSquareRail_led"))
        .expect("NoLightSquareRail_led node");
    assert!(
        no_light_led["extras"]["xr"]["lighting"].is_null(),
        "lighting: false must omit extras.xr.lighting on NoLightSquareRail_led"
    );

    // Verify FramelessGlassBalustrade has transparent BLEND glass material
    let mats = gltf["materials"].as_array().expect("gltf materials");
    assert!(
        mats.iter().any(|m| m["alphaMode"].as_str() == Some("BLEND")),
        "expected transparent BLEND glass material on FramelessGlassBalustrade"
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
    let report = validate_and_lint_scene(script, "arch_pr4_parity.js", 1.0);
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
            .expect("compile PR 4 scene with --compress=quantize");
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
        "expected 0 errors / 0 TL201-202 / 0 TL210-211 on quantized PR 4 GLB, got {q_bad:?}"
    );
}
