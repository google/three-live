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
    read_glb, transcode_three_to_glb, validate_and_lint_scene, validate_glb_bytes,
};

#[test]
fn test_arch_pr3_full_lite_oxo_poly_slab_and_ceiling_cove_boa_parity() {
    let script = r#"
        // 1. resolveDoorOrientation + full-lite OXO 3-panel slider door
        const orient = THREE.Architecture.resolveDoorOrientation(
            [0, 0],
            [6, 0],
            { hingeToward: [1, 0], swingToward: [0, 1], slideToward: [-1, 0] }
        );
        const oxoDoor = THREE.Architecture.createDoorGroup(
            {
                name: 'PatioOXO',
                style: 'full-lite',
                operation: 'slider',
                leaves: 3,
                stileWidth: 0.09,
                railWidth: 0.09,
                bottomRailHeight: 0.15,
                splitFrame: true,
                ...orient,
            },
            {
                extFrame: 0x26292d,
                intFrame: 0xf4f2ee,
                glass: { color: 0x9bd0e8, transparent: true, opacity: 0.22 },
                hardware: 0x1c1e22,
            }
        );
        oxoDoor.position.set(3.0, 0, 0);
        scene.add(oxoDoor);

        // 2. Full-lite XOX 3-track slider with scalar hex material + push-bar swing full-lite door
        const xoxDoor = THREE.Architecture.createDoorGroup(
            {
                name: 'PatioXOX',
                style: 'full-lite',
                operation: 'slider',
                trackPattern: 'XOX',
                frameDepth: 0.12,
            },
            0x8b6b4a
        );
        xoxDoor.position.set(1.5, 0, 8.0);
        scene.add(xoxDoor);

        const pushDoor = THREE.Architecture.createDoorGroup(
            {
                name: 'EntryPushBar',
                style: 'full-lite',
                operation: 'swing',
                handle: 'push-bar',
                ...THREE.Architecture.resolveDoorOrientation(
                    [8, 0],
                    [8, 4],
                    { hingePoint: [8, 0.5], swingPoint: [10, 2] }
                ),
            },
            { frame: 0x26292d }
        );
        pushDoor.position.set(8.0, 0, 2.0);
        pushDoor.rotation.y = -Math.PI / 2;
        scene.add(pushDoor);

        // 2b. Full-lite pocket door using resolved world orientation + native cavity check
        const pocketOrient = THREE.Architecture.resolveDoorOrientation(
            [0, 0],
            [0, 6],
            { slideToward: [0, -1] }
        );
        const pocketCheck = THREE.Architecture.checkPocketCavity({
            name: 'BathPocket',
            wallStart: [0, 0],
            wallEnd: [0, 6],
            slideToward: '-Z',
            openingDistFromStart: 2.55,
            openingWidth: 0.9,
            wallThickness: 0.14,
        });
        if (!pocketCheck.ok || pocketCheck.slideSide !== pocketOrient.slideSide) {
            throw new Error('checkPocketCavity mismatch: ' + JSON.stringify(pocketCheck));
        }
        const pocketDoor = THREE.Architecture.createDoorGroup(
            {
                name: 'BathPocket',
                style: 'full-lite',
                operation: 'pocket',
                trimless: true,
                ...pocketOrient,
            },
            { frame: 0xeeeae4, glass: { color: 0xdbe7ec, transparent: true, opacity: 0.45, roughness: 0.4 } }
        );
        pocketDoor.position.set(0, 0, 3.0);
        pocketDoor.rotation.y = -Math.PI / 2;
        scene.add(pocketDoor);

        // 3. Polygonal L-shaped floor slab with L-shaped stairwell holePolygon + rect opening
        const floorPoly = [[0, 0], [8, 0], [8, 4], [4, 4], [4, 8], [0, 8]];
        const floorGeo = new THREE.Architecture.SlabGeometry({
            polygon: floorPoly,
            thickness: 0.22,
            origin: 'top',
            holePolygons: [
                [[0.8, 0.8], [2.4, 0.8], [2.4, 1.8], [1.6, 1.8], [1.6, 2.6], [0.8, 2.6]],
            ],
            openings: [
                { shape: 'rect', x: 6.0, z: 2.0, width: 1.2, depth: 1.2 },
            ],
        });
        const oakMat = new THREE.MeshStandardMaterial({ color: 0xb6956c, roughness: 0.6 });
        const concreteMat = new THREE.MeshStandardMaterial({ color: 0x9e9a94, roughness: 0.85 });
        const floorMesh = new THREE.Mesh(floorGeo, [oakMat, concreteMat, concreteMat]);
        floorMesh.name = 'LFloorSlab';
        scene.add(floorMesh);

        // 4. Polygonal L-shaped ceiling slab with integrated upward-recessed shelf cove + LED strip
        const ceiling = THREE.Architecture.createCeilingGroup(
            {
                name: 'LCeiling',
                polygon: floorPoly,
                thickness: 0.18,
                ceilingY: 2.8,
                plenumTopY: 3.25,
                coves: [
                    {
                        x: 2.0,
                        z: 6.0,
                        width: 2.4,
                        depth: 1.8,
                        recessDepth: 0.25,
                        style: 'shelf',
                        shelfWidth: 0.09,
                        shelfLift: 0.02,
                        lighting: { role: 'interior-lamp', emissivePeak: 3.0 },
                    },
                    {
                        x: 6.0,
                        z: 1.5,
                        width: 2.0,
                        depth: 0.14,
                        recessDepth: 0.12,
                        style: 'slot',
                    },
                    {
                        x: 6.0,
                        z: 3.0,
                        width: 1.8,
                        depth: 0.08,
                        recessDepth: 0.05,
                        style: 'recessed-led',
                        lighting: false,
                    },
                    {
                        x: 2.0,
                        z: 2.0,
                        width: 1.6,
                        depth: 1.2,
                        recessDepth: 0.04,
                        style: 'shelf',
                    },
                ],
            },
            { ceiling: 0xf4f3ef, led: 0xfff4df }
        );
        scene.add(ceiling);
    "#;

    // Compile via Boa to GLB
    let glb = transcode_three_to_glb(script).expect("compile PR 3 Arch kit scene via Boa");
    let sg = read_glb(&glb).expect("read_glb PR 3 scene");

    // Verify expected nodes exist
    for expected in [
        "PatioOXO",
        "PatioOXO_frame",
        "PatioOXO_leaf0",
        "PatioOXO_leaf1",
        "PatioOXO_leaf2",
        "PatioXOX_leaf0",
        "PatioXOX_leaf1",
        "PatioXOX_leaf2",
        "EntryPushBar_leaf0",
        "BathPocket_leaf0",
        "LFloorSlab",
        "LCeiling_slab",
        "LCeiling_cove0",
        "LCeiling_cove0_led",
        "LCeiling_cove2_led",
        "LCeiling_cove3",
        "LCeiling_cove3_led",
    ] {
        assert!(sg.nodes.iter().any(|n| n.name == expected), "missing compiled node {expected}");
    }

    // Parse raw GLB JSON to verify KHR_interactivity and extras.xr.lighting
    let json_len = u32::from_le_bytes([glb[12], glb[13], glb[14], glb[15]]) as usize;
    let gltf: serde_json::Value =
        serde_json::from_slice(&glb[20..20 + json_len]).expect("parse GLB JSON");
    let exts_used = gltf["extensionsUsed"].as_array().expect("extensionsUsed array");
    assert!(
        exts_used.iter().any(|e| e.as_str() == Some("KHR_interactivity")),
        "expected KHR_interactivity extension on slider/pocket doors"
    );

    let nodes = gltf["nodes"].as_array().expect("gltf nodes");
    let oxo_lead_idx = nodes
        .iter()
        .position(|n| n["name"].as_str() == Some("PatioOXO_leaf1"))
        .expect("PatioOXO_leaf1 index");
    let interactivity_str = gltf["extensions"]["KHR_interactivity"].to_string();
    assert!(
        interactivity_str.contains(&format!("/nodes/{oxo_lead_idx}/translation")),
        "KHR_interactivity must animate PatioOXO_leaf1 translation"
    );

    let led_node = nodes
        .iter()
        .find(|n| n["name"].as_str() == Some("LCeiling_cove0_led"))
        .expect("LCeiling_cove0_led node");
    assert_eq!(
        led_node["extras"]["xr"]["lighting"]["role"].as_str(),
        Some("interior-lamp"),
        "expected extras.xr.lighting role='interior-lamp' on cove LED strip"
    );
    assert_eq!(
        led_node["extras"]["xr"]["lighting"]["emissivePeak"].as_f64(),
        Some(3.0),
        "expected extras.xr.lighting emissivePeak=3.0 on cove LED strip"
    );
    let no_light_led = nodes
        .iter()
        .find(|n| n["name"].as_str() == Some("LCeiling_cove2_led"))
        .expect("LCeiling_cove2_led node");
    assert!(
        no_light_led["extras"]["xr"]["lighting"].is_null(),
        "lighting: false must omit extras.xr.lighting on LCeiling_cove2_led"
    );

    // Verify full-lite door leaves split transparent glazing into shadow-free `*_glass` child nodes
    for glass_name in ["PatioOXO_leaf0_mesh_glass", "BathPocket_leaf0_mesh_glass"] {
        let g_node = nodes
            .iter()
            .find(|n| n["name"].as_str() == Some(glass_name))
            .unwrap_or_else(|| panic!("expected split glass child node {glass_name}"));
        assert_eq!(
            g_node["extras"]["shadow"]["cast"].as_bool(),
            Some(false),
            "{glass_name} castShadow"
        );
        assert_eq!(
            g_node["extras"]["shadow"]["receive"].as_bool(),
            Some(false),
            "{glass_name} receiveShadow"
        );
    }

    // Verify validate_glb_bytes returns 0 errors, 0 TL210, 0 TL211
    let (validated_sg, glb_diags) = validate_glb_bytes(&glb);
    assert!(validated_sg.is_some(), "validate_glb_bytes must parse compiled GLB");
    let glb_errors_or_kit: Vec<_> = glb_diags
        .iter()
        .filter(|d| {
            d.severity == "error"
                || matches!(d.code.as_str(), "TL210" | "TL211" | "TL201" | "TL202")
        })
        .collect();
    assert!(
        glb_errors_or_kit.is_empty(),
        "expected 0 errors / 0 TL210 / 0 TL211 / 0 TL201-202 from validate_glb_bytes, got {glb_errors_or_kit:?}"
    );

    // Also run full validate_and_lint_scene to verify 0 errors, 0 TL210, 0 TL211, 0 TL308 z-fighting!
    let report = validate_and_lint_scene(script, "arch_pr3_parity.js", 1.0);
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
}
