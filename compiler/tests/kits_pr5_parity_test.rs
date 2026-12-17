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

use three_live_compiler::{
    read_glb, transcode_three_to_glb, validate_and_lint_scene, validate_glb_bytes,
};

#[test]
fn test_pr5_interior_and_landscape_kits_boa_parity_and_validation() {
    let script = r#"
        // I1: Standalone MirrorGroup with native planarMirror + backlit/frontLit xr.lighting
        const mirror = THREE.Interior.createMirrorGroup({
            name: 'BathMirror',
            shape: 'arch',
            frame: 'thin-metal',
            width: 0.85,
            height: 1.05,
            planarMirror: true,
            backlit: true,
            frontLit: true,
        });
        mirror.position.set(-4, 1.2, -3);
        scene.add(mirror);

        // P1-3 regression: slim frameless backlit planar mirror (0 TL308)
        const slimMirror = THREE.Interior.createMirrorGroup({
            name: 'SlimBacklitMirror',
            frame: 'none',
            backlit: true,
            depth: 0.010,
            planarMirror: true,
        });
        slimMirror.position.set(-6.5, 1.2, -3);
        scene.add(slimMirror);

        // P1-2 regression: wide arch planar mirror (ear-clipped 100% +Z)
        const wideArch = THREE.Interior.createMirrorGroup({
            name: 'WideArchMirror',
            shape: 'arch',
            width: 1.5,
            height: 0.9,
            planarMirror: true,
        });
        wideArch.position.set(-9, 1.2, -3);
        scene.add(wideArch);

        // I2: Curbless wet-room shower with partial glassWidth and dual showerheads
        const shower = THREE.Interior.createShowerGroup({
            name: 'WetShower',
            layout: 'wet-room',
            width: 2.0,
            depth: 1.1,
            glassWidth: 1.05,
            fixtures: { showerhead: ['ceiling-rain-square', 'wall-round'], handheld: true },
        });
        shower.position.set(-4, 0, 0);
        scene.add(shower);

        // I3: Floating shelf with integrated up-down LED channels
        const shelf = THREE.Interior.createBathAccessoryGroup({
            name: 'LedShelf',
            type: 'floating-shelf',
            shelfSlot: 'wood',
            width: 0.8,
            ledStrip: 'up-down',
        });
        shelf.position.set(-2.5, 1.35, -3);
        scene.add(shelf);

        // I4: Interior lantern pendant + exterior path-bollard & uplight with auto xr.lighting
        const lantern = THREE.Interior.createLightFixtureGroup({
            name: 'LanternPendant',
            type: 'pendant',
            shade: 'lantern',
            pointLight: { intensity: 1.8, distance: 7.0, color: 0xffe4c4, decay: 2 },
        });
        lantern.position.set(-1, 2.8, 0);
        scene.add(lantern);

        const bollard = THREE.Interior.createLightFixtureGroup({
            name: 'GardenBollard',
            type: 'path-bollard',
            height: 0.72,
            pointLight: { intensity: 1.2, distance: 5.0 },
        });
        bollard.position.set(3, 0, 4);
        scene.add(bollard);

        const uplight = THREE.Interior.createLightFixtureGroup({
            name: 'TreeUplight',
            type: 'uplight',
            height: 0.22,
        });
        uplight.position.set(4.5, 0, 4);
        scene.add(uplight);

        // L1: Raised polygonal L-shaped composite deck
        const deckGeom = new THREE.Landscape.DeckGeometry({
            polygon: [[0, 0], [4, 0], [4, 2], [2, 2], [2, 4], [0, 4]],
            elevation: 0.45,
            boardOrientation: 'x',
            posts: true,
            skirt: true,
        });
        const deckMesh = new THREE.Mesh(deckGeom, THREE.Landscape.materials(deckGeom));
        deckMesh.name = 'WrapDeck';
        deckMesh.position.set(2, 0, -4);
        scene.add(deckMesh);

        // L2: Matching double-sided & single-sided (board, shiplap, picket) interactive yard gates (0 TL308)
        const gate = THREE.Landscape.createGateGroup({
            name: 'YardGate',
            style: 'shiplap',
            orientation: 'vertical',
            doubleSided: true,
            width: 1.1,
            height: 1.8,
            hinge: 'left',
            swingDirection: 'in',
            openAngleDeg: 95,
            latch: 'lever',
        });
        gate.position.set(7.5, 0, 0);
        scene.add(gate);

        const singleBoardGate = THREE.Landscape.createGateGroup({
            name: 'SingleBoardGate',
            style: 'board',
            doubleSided: false,
            width: 1.05,
            height: 1.8,
            hinge: 'left',
            swingDirection: 'in',
            openAngleDeg: 95,
            latch: 'lever',
        });
        singleBoardGate.position.set(9.5, 0, 0);
        scene.add(singleBoardGate);

        const singleShiplapGate = THREE.Landscape.createGateGroup({
            name: 'SingleShiplapGate',
            style: 'shiplap',
            orientation: 'vertical',
            doubleSided: false,
            width: 1.05,
            height: 1.8,
            hinge: 'right',
            swingDirection: 'out',
            openAngleDeg: 95,
            latch: 'thumb',
        });
        singleShiplapGate.position.set(9.5, 0, 3);
        scene.add(singleShiplapGate);

        const singlePicketGate = THREE.Landscape.createGateGroup({
            name: 'SinglePicketGate',
            style: 'picket',
            doubleSided: false,
            width: 1.0,
            height: 1.1,
            hinge: 'left',
            swingDirection: 'in',
            openAngleDeg: 95,
            latch: 'thumb',
        });
        singlePicketGate.position.set(7.5, 0, 3);
        scene.add(singlePicketGate);

        // L3: Double-sided vertical shiplap fence on exact-multiple 24m run (10 exact bays, >= 2mm backing gap)
        const fenceGeom = new THREE.Landscape.FenceGeometry({
            path: [[-12, 0, -5.5], [12, 0, -5.5]],
            style: 'shiplap',
            orientation: 'vertical',
            doubleSided: true,
            postSpacing: 2.4,
            thickness: 0.025,
            height: 1.8,
        });
        const fenceMesh = new THREE.Mesh(fenceGeom, THREE.Landscape.materials(fenceGeom));
        fenceMesh.name = 'RearFence';
        scene.add(fenceMesh);

        // L4 & P0-1 regression: 24x12 rectangular lot terrain + zero-void non-shadow-casting boundsIgnore radial horizon skirt
        const terrain = THREE.Landscape.createTerrainGroup({
            name: 'SiteTerrain',
            width: 24,
            depth: 12,
            radialSkirt: true,
        });
        terrain.position.set(0, -0.02, 0);
        scene.add(terrain);
    "#;

    let glb = transcode_three_to_glb(script).expect("compile PR 5 scene via Boa to GLB");
    assert!(glb.len() > 4096, "compiled PR 5 GLB should be non-trivial");

    let sg = read_glb(&glb).expect("read_glb PR 5 scene");
    assert!(sg.meshes.len() >= 10, "expected >= 10 meshes, got {}", sg.meshes.len());

    // Inspect raw glTF JSON for canonical extras & KHR_interactivity
    let json_len = u32::from_le_bytes([glb[12], glb[13], glb[14], glb[15]]) as usize;
    let gltf: serde_json::Value =
        serde_json::from_slice(&glb[20..20 + json_len]).expect("parse GLB JSON chunk");
    let nodes = gltf["nodes"].as_array().expect("gltf.nodes array");
    let find_node = |name: &str| -> &serde_json::Value {
        nodes
            .iter()
            .find(|n| n["name"].as_str() == Some(name))
            .unwrap_or_else(|| panic!("missing GLB node '{name}'"))
    };

    // I1: planarMirror on mirror glass + xr.lighting on LED strip
    let mirror_glass = find_node("BathMirror_mirror_glass");
    let pm = &mirror_glass["extras"]["xr"]["planarMirror"];
    assert_eq!(pm["maxDistance"].as_f64(), Some(4.0));
    assert_eq!(pm["maxBounces"].as_u64(), Some(2));
    assert_eq!(pm["occlusionCheck"].as_bool(), Some(true));
    assert_eq!(pm["resolution"].as_u64(), Some(512));

    let mirror_led = find_node("BathMirror_led");
    assert_eq!(mirror_led["extras"]["xr"]["lighting"]["role"].as_str(), Some("interior-lamp"));

    // I3: floating-shelf LED strip lighting trait
    let shelf_led = find_node("LedShelf_led");
    assert_eq!(shelf_led["extras"]["xr"]["lighting"]["role"].as_str(), Some("interior-lamp"));

    // I4: interior & exterior fixture lighting traits (+ PointLight)
    let lantern_em = find_node("LanternPendant_emissive");
    assert_eq!(lantern_em["extras"]["xr"]["lighting"]["role"].as_str(), Some("interior-lamp"));
    let bollard_em = find_node("GardenBollard_emissive");
    assert_eq!(bollard_em["extras"]["xr"]["lighting"]["role"].as_str(), Some("exterior-lamp"));
    let bollard_light = find_node("GardenBollard_light");
    assert_eq!(bollard_light["extras"]["xr"]["lighting"]["role"].as_str(), Some("exterior-lamp"));
    let uplight_em = find_node("TreeUplight_emissive");
    assert_eq!(uplight_em["extras"]["xr"]["lighting"]["role"].as_str(), Some("exterior-lamp"));

    // L2: KHR_interactivity extension wired onto YardGate_leaf
    let exts = gltf["extensionsUsed"].as_array().expect("extensionsUsed array");
    assert!(
        exts.iter().any(|e| e.as_str() == Some("KHR_interactivity")),
        "expected KHR_interactivity extension for YardGate"
    );
    let gate_leaf = find_node("YardGate_leaf");
    assert_eq!(gate_leaf["extras"]["xr"]["interact"].as_str(), Some("door"));

    // L4: Terrain radial context skirt carries boundsIgnore & shadow.cast=false
    let skirt_node = find_node("SiteTerrain_context_skirt");
    assert_eq!(skirt_node["extras"]["boundsIgnore"].as_bool(), Some(true));
    assert_eq!(skirt_node["extras"]["xr"]["boundsIgnore"].as_bool(), Some(true));
    assert_eq!(skirt_node["extras"]["shadow"]["cast"].as_bool(), Some(false));

    // Validate compiled GLB bytes: 0 errors, 0 TL201/TL202/TL210/TL211
    let (validated_sg, glb_diags) = validate_glb_bytes(&glb);
    assert!(validated_sg.is_some(), "validate_glb_bytes should parse PR 5 GLB");
    let glb_bad: Vec<_> = glb_diags
        .iter()
        .filter(|d| {
            d.severity == "error"
                || matches!(d.code.as_str(), "TL201" | "TL202" | "TL210" | "TL211")
        })
        .collect();
    assert!(
        glb_bad.is_empty(),
        "Expected 0 errors and 0 TL201/TL202/TL210/TL211 from validate_glb_bytes, got {glb_bad:?}"
    );

    // Validate full Boa scene + spatial linter: 0 errors, 0 TL201/TL202/TL210/TL211/TL308
    let report = validate_and_lint_scene(script, "kits_pr5_parity.js", 1.0);
    let lint_bad: Vec<_> = report
        .diagnostics
        .iter()
        .filter(|d| {
            d.severity == "error"
                || matches!(d.code.as_str(), "TL201" | "TL202" | "TL210" | "TL211" | "TL308")
        })
        .collect();
    assert!(
        lint_bad.is_empty(),
        "Expected 0 errors and 0 TL201/TL202/TL210/TL211/TL308 from validate_and_lint_scene, got {lint_bad:?}"
    );
}
