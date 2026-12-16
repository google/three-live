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
    read_glb, scene::Mesh3D, transcode_three_to_glb, transcode_three_to_usdz,
    validate_and_lint_scene,
};

fn group_stats(mesh: &Mesh3D, group_idx: usize) -> (usize, f32, f32, f32, f32) {
    let grp = &mesh.groups[group_idx];
    let start = grp.start as usize;
    let count = grp.count as usize;
    let mut min_z = f32::INFINITY;
    let mut max_z = f32::NEG_INFINITY;
    let mut min_y = f32::INFINITY;
    let mut max_y = f32::NEG_INFINITY;
    for &vi in &mesh.indices[start..start + count] {
        let p = mesh.positions[vi as usize];
        min_y = min_y.min(p[1]);
        max_y = max_y.max(p[1]);
        min_z = min_z.min(p[2]);
        max_z = max_z.max(p[2]);
    }
    (count / 3, min_z, max_z, min_y, max_y)
}

#[test]
fn test_f4_fence_double_sided_glb_and_usdz_parity() {
    let script = r#"
        const addFence = (name, opts, matSpec, zShift) => {
            const g = new THREE.Landscape.FenceGeometry(opts);
            const m = new THREE.Mesh(g, THREE.Landscape.materials(g, matSpec));
            m.name = name;
            m.position.set(0, 0, zShift);
            scene.add(m);
        };
        const shiplapMats = { boards: 0xc2b9ac, posts: 0x3b3834, backing: 0x1e1c1a };
        const skirtMats = { boards: 0x9b7653, posts: 0x2c2e30, skirt: 0x5c4835, backing: 0x1b1917 };
        const boardMats = { boards: 0x8e6b48, posts: 0x3f3831 };

        // Vertical shiplap (front & center, single vs double)
        for (const [tag, postSide, zBase] of [['VFront', 'front', 0], ['VCenter', 'center', 2]]) {
            const base = {
                path: [[0, 0, 0], [4, 0, 0]],
                style: 'shiplap',
                orientation: 'vertical',
                postSide,
                height: 1.8,
                postSize: 0.10,
                thickness: 0.04,
                postSpacing: 2.0,
                detail: 'medium',
            };
            addFence(tag + 'Single', base, shiplapMats, zBase);
            addFence(tag + 'Double', { ...base, doubleSided: true }, shiplapMats, zBase + 1);
        }

        // Horizontal shiplap (back, single vs double)
        const hBase = {
            path: [[0, 0, 0], [4, 0, 0]],
            style: 'shiplap',
            orientation: 'horizontal',
            postSide: 'back',
            height: 1.8,
            postSize: 0.10,
            thickness: 0.04,
            postSpacing: 2.0,
            detail: 'medium',
        };
        addFence('HBackSingle', hBase, shiplapMats, 4);
        addFence('HBackDouble', { ...hBase, doubleSided: true }, shiplapMats, 5);

        // Board fence with topCap (front, single vs double)
        const bBase = {
            path: [[0, 0, 0], [4, 0, 0]],
            style: 'board',
            postSide: 'front',
            topCap: true,
            height: 1.8,
            postSize: 0.10,
            thickness: 0.03,
            postSpacing: 2.0,
            detail: 'medium',
        };
        addFence('BoardSingle', bBase, boardMats, 6);
        addFence('BoardDouble', { ...bBase, doubleSided: true }, boardMats, 7);

        // Stepped sloped ground + skirt + postEmbedDepth (back, single vs double)
        const sBase = {
            path: [[0, 0, 0], [6, 0.9, 0]],
            style: 'shiplap',
            orientation: 'vertical',
            postSide: 'back',
            gradeMode: 'stepped',
            skirtHeight: 0.16,
            postEmbedDepth: 0.35,
            height: 1.8,
            postSize: 0.10,
            thickness: 0.03,
            postSpacing: 2.0,
            detail: 'medium',
        };
        addFence('SteppedSingle', sBase, skirtMats, 9);
        addFence('SteppedDouble', { ...sBase, doubleSided: true }, skirtMats, 10.5);
    "#;

    let glb = transcode_three_to_glb(script).expect("compile double-sided fences to GLB");
    let sg = read_glb(&glb).expect("read_glb double-sided fences");

    let mesh_of = |name: &str| -> &Mesh3D {
        let node = sg
            .nodes
            .iter()
            .find(|n| n.name == name)
            .unwrap_or_else(|| panic!("missing node {name}"));
        &sg.meshes[node.mesh.unwrap_or_else(|| panic!("node {name} has no mesh"))]
    };

    // Check shiplap pairs (3 slots: boards, posts, backing)
    for (single_name, double_name) in [
        ("VFrontSingle", "VFrontDouble"),
        ("VCenterSingle", "VCenterDouble"),
        ("HBackSingle", "HBackDouble"),
    ] {
        let sm = mesh_of(single_name);
        let dm = mesh_of(double_name);
        assert_eq!(dm.groups.len(), 3, "{double_name} must have 3 groups [boards, posts, backing]");

        let (sb_tris, _, _, _, _) = group_stats(sm, 0);
        let (db_tris, db_min_z, db_max_z, _, _) = group_stats(dm, 0);
        let (sp_tris, _, _, _, _) = group_stats(sm, 1);
        let (dp_tris, dp_min_z, dp_max_z, _, _) = group_stats(dm, 1);

        assert_eq!(dp_tris, sp_tris, "{double_name} must not duplicate posts/rails/cap");
        assert_eq!(db_tris, sb_tris * 2, "{double_name} boards tri count must double");
        assert!(
            (db_min_z + db_max_z).abs() < 1e-4 && (dp_min_z + dp_max_z).abs() < 1e-4,
            "{double_name} Z bounds must be symmetric around 0: boards=[{db_min_z},{db_max_z}] posts=[{dp_min_z},{dp_max_z}]"
        );
        assert!(
            dp_min_z < db_min_z - 0.005 && dp_max_z > db_max_z + 0.005,
            "{double_name} widened top cap must overhang both board faces: cap=[{dp_min_z},{dp_max_z}] boards=[{db_min_z},{db_max_z}]"
        );

        // Backing group (index 2): 4 outward +Z tris and 4 outward -Z tris (2 bays * 2 sides * 2 tris)
        let bg = &dm.groups[2];
        assert_eq!(bg.count, 24, "{double_name} backing should have 8 tris (24 indices)");
        let start = bg.start as usize;
        let end = start + bg.count as usize;
        let mut pos_z_tris = 0usize;
        let mut neg_z_tris = 0usize;
        let mut min_pos_z = f32::INFINITY;
        let mut max_neg_z = f32::NEG_INFINITY;
        for tri in dm.indices[start..end].chunks_exact(3) {
            let p0 = dm.positions[tri[0] as usize];
            let p1 = dm.positions[tri[1] as usize];
            let p2 = dm.positions[tri[2] as usize];
            let z_avg = (p0[2] + p1[2] + p2[2]) / 3.0;
            let e1 = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
            let e2 = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]];
            let nx = e1[1] * e2[2] - e1[2] * e2[1];
            let ny = e1[2] * e2[0] - e1[0] * e2[2];
            let nz = e1[0] * e2[1] - e1[1] * e2[0];
            let nl = (nx * nx + ny * ny + nz * nz).sqrt();
            assert!(nl > 1e-6, "{double_name} degenerate backing triangle");
            if nz / nl > 0.99 && z_avg > 0.01 {
                pos_z_tris += 1;
                min_pos_z = min_pos_z.min(z_avg);
            } else if nz / nl < -0.99 && z_avg < -0.01 {
                neg_z_tris += 1;
                max_neg_z = max_neg_z.max(z_avg);
            } else {
                panic!("{double_name} unexpected backing tri normal=({nx},{ny},{nz}) z={z_avg}");
            }
        }
        assert_eq!(pos_z_tris, 4, "{double_name} needs 4 +Z backing tris");
        assert_eq!(neg_z_tris, 4, "{double_name} needs 4 -Z backing tris");
        assert!(
            min_pos_z - max_neg_z > 0.02,
            "{double_name} backing faces must have strict Z separation, got {}",
            min_pos_z - max_neg_z
        );
    }

    // Check board fence (2 slots: boards, posts)
    let bsm = mesh_of("BoardSingle");
    let bdm = mesh_of("BoardDouble");
    assert_eq!(bdm.groups.len(), 2, "BoardDouble must have 2 groups [boards, posts]");
    assert_eq!(
        group_stats(bdm, 1).0,
        group_stats(bsm, 1).0,
        "BoardDouble posts/rails/cap not duplicated"
    );
    assert_eq!(group_stats(bdm, 0).0, group_stats(bsm, 0).0 * 2, "BoardDouble boards doubled");
    let (_, bb_min_z, bb_max_z, _, _) = group_stats(bdm, 0);
    let (_, bp_min_z, bp_max_z, _, _) = group_stats(bdm, 1);
    assert!((bb_min_z + bb_max_z).abs() < 1e-4 && (bp_min_z + bp_max_z).abs() < 1e-4);
    assert!(bp_min_z < bb_min_z - 0.005 && bp_max_z > bb_max_z + 0.005);

    // Check stepped sloped shiplap + skirt (4 slots: boards, posts, skirt, backing)
    let ssm = mesh_of("SteppedSingle");
    let sdm = mesh_of("SteppedDouble");
    assert_eq!(
        sdm.groups.len(),
        4,
        "SteppedDouble must have 4 groups [boards, posts, skirt, backing]"
    );
    assert_eq!(
        group_stats(sdm, 1).0,
        group_stats(ssm, 1).0,
        "SteppedDouble posts/rails/cap not duplicated"
    );
    assert_eq!(group_stats(sdm, 0).0, group_stats(ssm, 0).0 * 2, "SteppedDouble boards doubled");
    let (ssk_tris, _, _, ssk_min_y, ssk_max_y) = group_stats(ssm, 2);
    let (dsk_tris, dsk_min_z, dsk_max_z, dsk_min_y, dsk_max_y) = group_stats(sdm, 2);
    assert_eq!(dsk_tris, ssk_tris * 2, "SteppedDouble skirt + stepped wedges doubled");
    assert!((dsk_min_z + dsk_max_z).abs() < 1e-4, "SteppedDouble skirt symmetric in Z");
    assert!(
        (dsk_min_y - ssk_min_y).abs() < 1e-4 && (dsk_max_y - ssk_max_y).abs() < 1e-4,
        "SteppedDouble skirt Y bounds match single-sided"
    );
    assert_eq!(group_stats(sdm, 3).0, 12, "SteppedDouble 3 bays => 12 backing tris");

    // Verify zero TL308 coplanar z-fighting or TL210/TL211 warnings on valid double-sided fences
    let report = validate_and_lint_scene(script, "f4_double_sided.js", 1.0);
    let bad_diags: Vec<_> = report
        .diagnostics
        .iter()
        .filter(|d| matches!(d.code.as_str(), "TL210" | "TL211" | "TL308"))
        .collect();
    assert!(
        bad_diags.is_empty(),
        "Expected zero TL210/TL211/TL308 diagnostics on valid double-sided fences, got {bad_diags:?}"
    );

    // Verify non-applicable picket style emits kd() TL211 warning cleanly without corrupting geometry
    let picket_script = r#"
        const g1 = new THREE.Landscape.FenceGeometry({
            path: [[0, 0, 0], [4, 0, 0]],
            style: 'picket',
            detail: 'low',
        });
        const g2 = new THREE.Landscape.FenceGeometry({
            path: [[0, 0, 0], [4, 0, 0]],
            style: 'picket',
            doubleSided: true,
            detail: 'low',
        });
        const ds = g2.__tlKitDiags || [];
        if (!ds.some((d) => d.code === 'TL211' && d.message.indexOf('doubleSided') >= 0)) {
            throw new Error('expected TL211 doubleSided diagnostic on picket, got ' + JSON.stringify(ds));
        }
        if (g2.index.count !== g1.index.count) {
            throw new Error('picket doubleSided should preserve single-sided geometry');
        }
        const m = new THREE.Mesh(g2, THREE.Landscape.materials(g2));
        m.name = 'PicketFallback';
        scene.add(m);
    "#;
    let picket_glb = transcode_three_to_glb(picket_script).expect("compile picket doubleSided");
    let picket_sg = read_glb(&picket_glb).expect("read_glb picket doubleSided");
    assert!(
        picket_sg.nodes.iter().any(|n| n.name == "PicketFallback"),
        "PicketFallback node missing"
    );

    // Verify the exact GLB JSON layout expected by iOS/Android parity tests
    // (per-primitive index counts + symmetric shared POSITION accessor min/max Z).
    let json_len = u32::from_le_bytes([glb[12], glb[13], glb[14], glb[15]]) as usize;
    let gltf: serde_json::Value =
        serde_json::from_slice(&glb[20..20 + json_len]).expect("parse compiled GLB JSON");
    let prim_counts = |name: &str| -> (Vec<u64>, f64, f64) {
        let node = gltf["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|n| n["name"].as_str() == Some(name))
            .unwrap();
        let mesh = &gltf["meshes"][node["mesh"].as_u64().unwrap() as usize];
        let prims = mesh["primitives"].as_array().unwrap();
        let accs = gltf["accessors"].as_array().unwrap();
        let counts: Vec<u64> = prims
            .iter()
            .map(|p| accs[p["indices"].as_u64().unwrap() as usize]["count"].as_u64().unwrap())
            .collect();
        let pos_acc = &accs[prims[0]["attributes"]["POSITION"].as_u64().unwrap() as usize];
        let min_z = pos_acc["min"][2].as_f64().unwrap();
        let max_z = pos_acc["max"][2].as_f64().unwrap();
        (counts, min_z, max_z)
    };
    let (sc, s_min_z, s_max_z) = prim_counts("SteppedSingle");
    let (dc, d_min_z, d_max_z) = prim_counts("SteppedDouble");
    assert_eq!(dc.len(), 4);
    assert_eq!(dc[0], sc[0] * 2);
    assert_eq!(dc[1], sc[1]);
    assert_eq!(dc[2], sc[2] * 2);
    assert_eq!(dc[3], 36); // 3 bays * 4 tris * 3 indices
    assert!((d_min_z + d_max_z).abs() < 1e-4);
    assert!((d_max_z - d_min_z) > (s_max_z - s_min_z));

    // Verify USDZ export succeeds with all double-sided fence meshes & material subsets
    let usdz = transcode_three_to_usdz(script).expect("compile double-sided fences to USDZ");
    assert!(usdz.len() > 2000, "USDZ payload should be non-trivial");
    let usda = String::from_utf8_lossy(&usdz);
    for name in ["VFrontDouble", "VCenterDouble", "HBackDouble", "BoardDouble", "SteppedDouble"] {
        assert!(usda.contains(name), "USDZ missing node {name}");
    }
    assert!(
        usda.matches("rel material:binding = </Root/Materials/").count() >= 30,
        "USDZ should emit material bindings for all 30 fence material-slot sub-meshes"
    );
}

#[test]
fn test_f4_ios_parity_script_and_android_fixture_match() {
    // Compiles the detail:'low' parity fixture scene to cross-check against the Android JSON
    // resource, then extracts and executes LandscapeKitTests.swift's inline JS script below.
    let fixture_script = r#"
        const sOpts = {
            path: [[0, 0, 0], [4, 0, 0]],
            style: 'shiplap',
            orientation: 'vertical',
            postSide: 'back',
            skirtHeight: 0.16,
            height: 1.8,
            postSize: 0.10,
            thickness: 0.04,
            postSpacing: 2.0,
            detail: 'low',
        };
        const vSingle = new THREE.Landscape.FenceGeometry(sOpts);
        const vDouble = new THREE.Landscape.FenceGeometry({ ...sOpts, doubleSided: true });
        const shiplapMats = { boards: 0xc2b9ac, posts: 0x3b3834, skirt: 0x5c4835, backing: 0x1e1c1a };
        const sM = new THREE.Mesh(vSingle, THREE.Landscape.materials(vSingle, shiplapMats));
        sM.name = 'SingleShiplapFence';
        sM.position.set(0, 0, -2);
        scene.add(sM);
        const dM = new THREE.Mesh(vDouble, THREE.Landscape.materials(vDouble, shiplapMats));
        dM.name = 'DoubleShiplapFence';
        scene.add(dM);

        const bOpts = {
            path: [[0, 0, 0], [4, 0, 0]],
            style: 'board',
            postSide: 'center',
            topCap: true,
            height: 1.8,
            postSize: 0.10,
            thickness: 0.03,
            postSpacing: 2.0,
            detail: 'low',
        };
        const boardMats = { boards: 0x8e6b48, posts: 0x3f3831 };
        const bsG = new THREE.Landscape.FenceGeometry(bOpts);
        const bsM = new THREE.Mesh(bsG, THREE.Landscape.materials(bsG, boardMats));
        bsM.name = 'SingleBoardFence';
        bsM.position.set(0, 0, 2);
        scene.add(bsM);
        const bdG = new THREE.Landscape.FenceGeometry({ ...bOpts, doubleSided: true });
        const bdM = new THREE.Mesh(bdG, THREE.Landscape.materials(bdG, boardMats));
        bdM.name = 'DoubleBoardFence';
        bdM.position.set(0, 0, 4);
        scene.add(bdM);
    "#;
    let glb = transcode_three_to_glb(fixture_script).expect("compile parity fixture script");
    let json_len = u32::from_le_bytes([glb[12], glb[13], glb[14], glb[15]]) as usize;
    let rust_gltf: serde_json::Value =
        serde_json::from_slice(&glb[20..20 + json_len]).expect("parse rust gltf json");

    let fixture_path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../mobile/android-runtime/src/test/resources/fence_double_sided_parity.gltf.json");
    let fixture_str = std::fs::read_to_string(&fixture_path).expect("read Android parity fixture");
    let fixture_gltf: serde_json::Value =
        serde_json::from_str(&fixture_str).expect("parse Android parity fixture JSON");

    let summary = |doc: &serde_json::Value, name: &str| -> (Vec<u64>, f64, f64) {
        let node = doc["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|n| n["name"].as_str() == Some(name))
            .unwrap_or_else(|| panic!("missing node {name}"));
        let prims = doc["meshes"][node["mesh"].as_u64().unwrap() as usize]["primitives"]
            .as_array()
            .unwrap();
        let accs = doc["accessors"].as_array().unwrap();
        let counts = prims
            .iter()
            .map(|p| accs[p["indices"].as_u64().unwrap() as usize]["count"].as_u64().unwrap())
            .collect();
        let pos = &accs[prims[0]["attributes"]["POSITION"].as_u64().unwrap() as usize];
        (counts, pos["min"][2].as_f64().unwrap(), pos["max"][2].as_f64().unwrap())
    };
    for name in ["SingleShiplapFence", "DoubleShiplapFence", "SingleBoardFence", "DoubleBoardFence"]
    {
        let (rc, rmin, rmax) = summary(&rust_gltf, name);
        let (fc, fmin, fmax) = summary(&fixture_gltf, name);
        assert_eq!(rc, fc, "{name} Rust vs Android fixture primitive index counts mismatch");
        assert!(
            (rmin - fmin).abs() < 1e-4 && (rmax - fmax).abs() < 1e-4,
            "{name} Rust [{rmin},{rmax}] vs Android fixture [{fmin},{fmax}] Z bounds mismatch"
        );
    }

    // Also extract and execute the exact inline JS script from LandscapeKitTests.swift under Boa
    // so iOS parity assertions are verified directly on Linux.
    let swift_path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../mobile/ios/Tests/ThreeLiveCompilerTests/LandscapeKitTests.swift");
    let swift_src = std::fs::read_to_string(&swift_path).expect("read LandscapeKitTests.swift");
    let fn_start = swift_src
        .find("func testFenceGeometryDoubleSidedParity()")
        .expect("missing testFenceGeometryDoubleSidedParity in Swift test");
    let after_fn = &swift_src[fn_start..];
    let marker = "let script = \"\"\"\n";
    let s_start = after_fn.find(marker).expect("missing script literal") + marker.len();
    let s_end = after_fn[s_start..].find("\"\"\"").expect("missing closing triple-quote");
    let swift_js = &after_fn[s_start..s_start + s_end];
    let swift_glb = transcode_three_to_glb(swift_js).expect("execute iOS parity JS in Boa");
    assert!(swift_glb.len() > 2000, "iOS parity script compiled GLB should be non-trivial");
}
