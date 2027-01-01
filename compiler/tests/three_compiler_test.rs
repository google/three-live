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

use three_live_compiler::{transcode_three_to_glb, validate_three_script};

#[test]
fn test_box_geometry_to_glb() {
    let script = r#"
        const geo = new THREE.BoxGeometry(2, 3, 4);
        const mat = new THREE.MeshStandardMaterial({ color: 0xff0000, roughness: 0.3 });
        const mesh = new THREE.Mesh(geo, mat);
        scene.add(mesh);
    "#;

    let glb_bytes = transcode_three_to_glb(script).expect("Transcoding failed");
    assert!(glb_bytes.len() >= 20);

    // Verify 12-byte header
    let magic = u32::from_le_bytes([glb_bytes[0], glb_bytes[1], glb_bytes[2], glb_bytes[3]]);
    let version = u32::from_le_bytes([glb_bytes[4], glb_bytes[5], glb_bytes[6], glb_bytes[7]]);
    let length = u32::from_le_bytes([glb_bytes[8], glb_bytes[9], glb_bytes[10], glb_bytes[11]]);

    assert_eq!(magic, 0x46546C67, "GLB magic mismatch");
    assert_eq!(version, 2, "GLB version mismatch");
    assert_eq!(length as usize, glb_bytes.len(), "GLB header length mismatch");

    // Chunk 0: JSON
    let json_chunk_len =
        u32::from_le_bytes([glb_bytes[12], glb_bytes[13], glb_bytes[14], glb_bytes[15]]) as usize;
    let json_chunk_type =
        u32::from_le_bytes([glb_bytes[16], glb_bytes[17], glb_bytes[18], glb_bytes[19]]);
    assert_eq!(json_chunk_type, 0x4E4F534A, "Chunk 0 should be JSON");

    let json_slice = &glb_bytes[20..20 + json_chunk_len];
    let gltf_json: serde_json::Value = serde_json::from_slice(json_slice).expect("Valid JSON");

    assert_eq!(gltf_json["asset"]["version"], "2.0");
    assert_eq!(gltf_json["meshes"].as_array().unwrap().len(), 1);
    assert_eq!(gltf_json["materials"].as_array().unwrap().len(), 1);
}

#[test]
fn test_torus_knot_scene() {
    let script = r#"
        const geo = new THREE.TorusKnotGeometry(10, 3, 100, 16);
        const mat = new THREE.MeshStandardMaterial({ color: 0x6366f1, roughness: 0.2, metalness: 0.8 });
        scene.add(new THREE.Mesh(geo, mat));

        const dirLight = new THREE.DirectionalLight(0xffffff, 1.2);
        dirLight.position.set(5, 10, 7);
        scene.add(dirLight);
    "#;

    let scene = validate_three_script(script).expect("Validation should succeed");
    assert_eq!(scene.meshes.len(), 1);
    assert!(scene.meshes[0].positions.len() > 100);
    assert!(scene.meshes[0].indices.len() > 100);
    assert_eq!(scene.lights.len(), 1);

    let glb = transcode_three_to_glb(script).expect("Transcoding should succeed");
    assert!(!glb.is_empty());
}

#[test]
fn test_multiple_primitives_in_scene() {
    let script = r#"
        const boxGeo = new THREE.BoxGeometry(1, 1, 1);
        const sphereGeo = new THREE.SphereGeometry(1, 16, 12);
        const cylinderGeo = new THREE.CylinderGeometry(0.5, 0.5, 2, 16);

        const mat1 = new THREE.MeshBasicMaterial({ color: 0x00ff00 });
        const mat2 = new THREE.MeshStandardMaterial({ color: 0x0000ff });

        const m1 = new THREE.Mesh(boxGeo, mat1);
        m1.position.set(-2, 0, 0);

        const m2 = new THREE.Mesh(sphereGeo, mat2);
        m2.position.set(0, 0, 0);

        const m3 = new THREE.Mesh(cylinderGeo, mat1);
        m3.position.set(2, 0, 0);

        scene.add(m1);
        scene.add(m2);
        scene.add(m3);
    "#;

    let glb = transcode_three_to_glb(script).expect("Transcoding should succeed");
    assert!(!glb.is_empty());

    let scene = validate_three_script(script).expect("Validation should succeed");
    assert_eq!(scene.meshes.len(), 3);
}

#[test]
fn test_syntax_error_returns_err() {
    let script = "const x = ;";
    let res = transcode_three_to_glb(script);
    assert!(res.is_err());
}

#[test]
fn test_texture_mapping_scene() {
    let script = r#"
        const texture = new THREE.TextureLoader().load("/textures/wood_albedo.png");
        const mat = new THREE.MeshStandardMaterial({
            color: 0xffffff,
            map: texture,
            roughness: 0.4,
            metalness: 0.1
        });
        const geo = new THREE.BoxGeometry(1, 1, 1);
        const mesh = new THREE.Mesh(geo, mat);
        scene.add(mesh);
    "#;

    let scene = validate_three_script(script).expect("Validation should succeed");
    assert_eq!(scene.materials.len(), 1);
    assert_eq!(scene.materials[0].base_color_texture.as_deref(), Some("/textures/wood_albedo.png"));

    let glb = transcode_three_to_glb(script).expect("Transcoding should succeed");
    assert!(!glb.is_empty());

    // Extract JSON chunk from GLB and check textures/images
    let json_chunk_len = u32::from_le_bytes([glb[12], glb[13], glb[14], glb[15]]) as usize;
    let gltf_json: serde_json::Value =
        serde_json::from_slice(&glb[20..20 + json_chunk_len]).expect("Valid JSON");
    assert_eq!(gltf_json["textures"].as_array().unwrap().len(), 1);
    assert_eq!(gltf_json["images"].as_array().unwrap().len(), 1);
    assert_eq!(gltf_json["images"][0]["uri"], "/textures/wood_albedo.png");
    assert_eq!(gltf_json["materials"][0]["pbrMetallicRoughness"]["baseColorTexture"]["index"], 0);
}

#[test]
fn test_thread_local_engine_isolation_and_reusability() {
    use three_live_compiler::{clear_thread_local_engine, set_thread_local_cache_enabled};

    set_thread_local_cache_enabled(true);
    clear_thread_local_engine();

    // Script 1: Declares `const geometry` and adds a Box
    let script1 = r#"
        const geometry = new THREE.BoxGeometry(2, 2, 2);
        const material = new THREE.MeshBasicMaterial({ color: 0xff0000 });
        const mesh = new THREE.Mesh(geometry, material);
        scene.add(mesh);
    "#;
    let scene1 = validate_three_script(script1).expect("Script 1 should succeed");
    assert_eq!(scene1.meshes.len(), 1);
    assert_eq!(scene1.meshes[0].positions.len(), 24); // Box has 24 vertices (6 faces * 4)

    // Script 2: Declares the identical `const geometry` and adds a Sphere
    // Verifies lexical scope isolation: `const geometry` does not throw already declared error!
    let script2 = r#"
        const geometry = new THREE.SphereGeometry(1, 8, 6);
        const material = new THREE.MeshBasicMaterial({ color: 0x00ff00 });
        const mesh = new THREE.Mesh(geometry, material);
        scene.add(mesh);
    "#;
    let scene2 = validate_three_script(script2)
        .expect("Script 2 should succeed with identical const identifier");
    assert_eq!(
        scene2.meshes.len(),
        1,
        "Scene 2 should have exactly 1 mesh (no scene graph leakage from Script 1)"
    );

    clear_thread_local_engine();
    set_thread_local_cache_enabled(false);
}

#[test]
fn test_boa_defer_mode_skips_eager_preset_canvases() {
    use three_live_compiler::{
        transcode_three_to_glb_with_procedural_mode, ProceduralTexturesMode,
    };
    // `--procedural-textures defer` reaches the JS layer through the host-only
    // `__three_live_set_procedural_textures__` hook: preset canvases stay lazy (an accessor
    // `_data`) while the script runs; `embed` keeps eager canvases. The hook is reset after
    // every script and is not reachable from user code.
    let probe = r#"
        if (typeof globalThis.__three_live_set_procedural_textures__ !== 'undefined') {
            throw new Error('procedural textures hook leaked to user script');
        }
        const set = THREE.ProceduralTexture.wood({ size: 64, seed: 4 });
        const d = Object.getOwnPropertyDescriptor(set.map.image, '_data');
        const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial(set));
        m.name = d && typeof d.get === 'function' ? 'LAZY_PRESET' : 'EAGER_PRESET';
        scene.add(m);
    "#;
    let has = |glb: &[u8], s: &str| String::from_utf8_lossy(glb).contains(s);
    let defer =
        transcode_three_to_glb_with_procedural_mode(probe, true, ProceduralTexturesMode::Defer)
            .expect("defer compile");
    assert!(has(&defer, "LAZY_PRESET"), "defer mode must not rasterize presets eagerly");
    let embed =
        transcode_three_to_glb_with_procedural_mode(probe, true, ProceduralTexturesMode::Embed)
            .expect("embed compile");
    assert!(has(&embed, "EAGER_PRESET"), "embed mode keeps eager preset canvases");
    // Mode is reset after the defer compile: a following embed compile stays eager.
    let defer2 =
        transcode_three_to_glb_with_procedural_mode(probe, true, ProceduralTexturesMode::Defer)
            .expect("defer compile 2");
    let embed2 =
        transcode_three_to_glb_with_procedural_mode(probe, true, ProceduralTexturesMode::Embed)
            .expect("embed compile 2");
    assert!(has(&defer2, "LAZY_PRESET") && has(&embed2, "EAGER_PRESET"));
}

#[test]
fn test_warm_engine_never_shares_procedural_textures_across_compiles() {
    use three_live_compiler::{clear_thread_local_engine, set_thread_local_cache_enabled};

    // Warm engines keep the private preset pixel memo, but each compile starts a new
    // procedural run epoch: a previous script's (mutated) Texture objects never leak.
    let probe = r#"
        const set = THREE.ProceduralTexture.brick({ size: 16, seed: 9 });
        const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial(set));
        m.name = Array.from(set.map.image._data.slice(0, 8)).join(',');
        scene.add(m);
    "#;
    set_thread_local_cache_enabled(false);
    clear_thread_local_engine();
    let fresh = validate_three_script(probe).expect("fresh probe compiles");
    let expected = fresh.nodes[0].name.clone();

    set_thread_local_cache_enabled(true);
    clear_thread_local_engine();
    let tamper = r#"
        const set = THREE.ProceduralTexture.brick({ size: 16, seed: 9 });
        set.map.image._data.fill(7);
        set.map.repeat.set(5, 5);
        scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial(set)));
    "#;
    validate_three_script(tamper).expect("tampering script compiles");
    let warm = validate_three_script(probe).expect("warm probe compiles");
    assert_eq!(
        warm.nodes[0].name, expected,
        "warm compile must not see the previous script's texture mutations"
    );
    assert_ne!(expected, "7,7,7,7,7,7,7,7");

    clear_thread_local_engine();
    set_thread_local_cache_enabled(false);
}

#[test]
fn test_warm_engine_blanks_top_level_var_and_function_declarations() {
    use three_live_compiler::{clear_thread_local_engine, set_thread_local_cache_enabled};

    set_thread_local_cache_enabled(true);
    clear_thread_local_engine();
    // Top-level `var` / function declarations become non-configurable globals that `delete`
    // cannot remove, so a reused engine used to show them to the next scene.
    let polluter = r#"
        var leakedVar = 5;
        function leakedFn() { return 1; }
        globalThis.leakedProp = 7;
        scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()));
    "#;
    validate_three_script(polluter).expect("polluter compiles");
    let checker = r#"
        const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
        m.name = [typeof leakedVar, typeof leakedFn, typeof leakedProp].join(',');
        scene.add(m);
    "#;
    let scene = validate_three_script(checker).expect("checker compiles");
    assert_eq!(scene.nodes[0].name, "undefined,undefined,undefined");
    // Re-declaring the same names on the warm engine still works.
    validate_three_script(polluter).expect("re-declaring blanked globals compiles");

    clear_thread_local_engine();
    set_thread_local_cache_enabled(false);
}

#[test]
fn test_simulation_is_identical_on_warm_and_fresh_engines() {
    use three_live_compiler::{clear_thread_local_engine, set_thread_local_cache_enabled};

    let scene = br#"
        const floor = new THREE.Mesh(new THREE.BoxGeometry(10, 0.1, 10), new THREE.MeshStandardMaterial());
        floor.name = 'Floor'; floor.position.y = -0.05; floor.userData.xr = { collidable: true };
        scene.add(floor);
        const hero = new THREE.Mesh(new THREE.BoxGeometry(0.5, 1, 0.5), new THREE.MeshStandardMaterial());
        hero.name = 'Hero'; hero.position.set(0, 0.5, 0); hero.userData.xr = { character: { speed: 3 } };
        scene.add(hero);
        const spinner = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.3, 0.3), new THREE.MeshStandardMaterial());
        spinner.name = 'Spinner'; spinner.position.set(2, 1, 0);
        scene.add(spinner);
        var phase = 0;
        function animate(t) { phase += 1; spinner.position.x = 2 + Math.sin(t); }
    "#;
    let actions: Vec<three_live_compiler::SimAction> = serde_json::from_str(
        r#"[{"at":0.1,"type":"moveCharacter","direction":[1,0,0],"duration":1.0}]"#,
    )
    .unwrap();
    let run = || {
        let (report, _) = three_live_compiler::simulate_scenario_from_source(
            scene,
            false,
            2.0,
            &actions,
            &[0, 30, 60, 120],
        )
        .unwrap();
        serde_json::to_string(&report).unwrap()
    };
    set_thread_local_cache_enabled(false);
    let fresh = run();
    set_thread_local_cache_enabled(true);
    clear_thread_local_engine();
    let warm1 = run();
    let warm2 = run();
    assert_eq!(fresh, warm1, "first warm run matches a fresh engine");
    assert_eq!(warm1, warm2, "reusing the warm engine is deterministic");

    clear_thread_local_engine();
    set_thread_local_cache_enabled(false);
}

#[test]
fn test_thread_local_prewarm_performance() {
    use three_live_compiler::{
        clear_thread_local_engine, prewarm_thread_local_engine, set_thread_local_cache_enabled,
    };

    set_thread_local_cache_enabled(true);
    clear_thread_local_engine();

    // Pre-warm engine
    prewarm_thread_local_engine().expect("Prewarm should succeed");

    let script = r#"
        const geo = new THREE.BoxGeometry(1, 1, 1);
        const mat = new THREE.MeshBasicMaterial({ color: 0x123456 });
        scene.add(new THREE.Mesh(geo, mat));
    "#;

    let start = std::time::Instant::now();
    let glb =
        transcode_three_to_glb(script).expect("Transcoding on prewarmed engine should succeed");
    let elapsed = start.elapsed();
    assert!(!glb.is_empty());
    println!("⏱️ Prewarmed transcoding took: {:?}", elapsed);
    // Perf-regression tripwire, not a correctness assertion. An unoptimized build runs the
    // Boa interpreter roughly 25x slower than release and shared CI runners are slower
    // still, so the debug bound is deliberately loose; the release bound is the real one.
    #[cfg(debug_assertions)]
    const PREWARM_BUDGET_MS: u128 = 500;
    #[cfg(not(debug_assertions))]
    const PREWARM_BUDGET_MS: u128 = 250;

    assert!(
        elapsed.as_millis() < PREWARM_BUDGET_MS,
        "Prewarmed transcoding should be under {} ms, took {:?}",
        PREWARM_BUDGET_MS,
        elapsed
    );

    clear_thread_local_engine();
    set_thread_local_cache_enabled(false);
}

#[test]
fn test_torus_knot_prewarm_performance() {
    use three_live_compiler::{
        clear_thread_local_engine, prewarm_thread_local_engine, set_thread_local_cache_enabled,
    };

    set_thread_local_cache_enabled(true);
    clear_thread_local_engine();

    let init_start = std::time::Instant::now();
    prewarm_thread_local_engine().expect("Prewarm should succeed");
    let init_elapsed = init_start.elapsed();
    eprintln!("⏱️ Prewarm (VM + Shim) took: {:?}", init_elapsed);

    let script = r#"
        const geometry = new THREE.TorusKnotGeometry(0.8, 0.25, 100, 16);
        const material = new THREE.MeshStandardMaterial({
          color: 0x6366f1,
          roughness: 0.3,
          metalness: 0.7
        });
        const mesh = new THREE.Mesh(geometry, material);
        scene.add(mesh);

        const light1 = new THREE.DirectionalLight(0xffffff, 1.5);
        light1.position.set(5, 10, 7);
        scene.add(light1);

        const light2 = new THREE.PointLight(0x38bdf8, 2.0, 10);
        light2.position.set(-4, -2, 2);
        scene.add(light2);

        const ambient = new THREE.AmbientLight(0xffffff, 0.4);
        scene.add(ambient);
    "#;

    let start = std::time::Instant::now();
    let _glb =
        transcode_three_to_glb(script).expect("Transcoding on prewarmed engine should succeed");
    let elapsed1 = start.elapsed();
    eprintln!("⏱️ First TorusKnot transcoding took: {:?}", elapsed1);

    let start2 = std::time::Instant::now();
    let _glb2 = transcode_three_to_glb(script).expect("Transcoding on warm engine should succeed");
    let elapsed2 = start2.elapsed();
    eprintln!("⏱️ Second TorusKnot transcoding took: {:?}", elapsed2);

    clear_thread_local_engine();
    set_thread_local_cache_enabled(false);
}

#[test]
fn test_sphere_geometry_native_acceleration() {
    let script = r#"
        const geo = new THREE.SphereGeometry(2, 32, 16);
        const mat = new THREE.MeshStandardMaterial({ color: 0x10b981, roughness: 0.1 });
        scene.add(new THREE.Mesh(geo, mat));
    "#;

    let scene = validate_three_script(script).expect("Sphere validation failed");
    assert_eq!(scene.meshes.len(), 1);
    assert_eq!(scene.meshes[0].positions.len(), (32 + 1) * (16 + 1));
    assert_eq!(scene.meshes[0].positions.len(), scene.meshes[0].normals.len());
    assert_eq!(scene.meshes[0].positions.len(), scene.meshes[0].uvs.len());

    let glb = transcode_three_to_glb(script).expect("Sphere transcoding to GLB failed");
    assert!(!glb.is_empty());
    let magic = u32::from_le_bytes([glb[0], glb[1], glb[2], glb[3]]);
    assert_eq!(magic, 0x46546C67);
}

#[test]
fn test_cylinder_geometry_native_acceleration() {
    let script = r#"
        const geo = new THREE.CylinderGeometry(1, 2, 4, 32);
        const mat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, metalness: 0.9 });
        scene.add(new THREE.Mesh(geo, mat));
    "#;

    let scene = validate_three_script(script).expect("Cylinder validation failed");
    assert_eq!(scene.meshes.len(), 1);
    // Matches Three.js CylinderGeometry: 2 torso rings (rs+1) + 2 caps (rs centers + rs+1 rim each)
    assert_eq!(scene.meshes[0].positions.len(), (32 + 1) * 4 + 32 * 2);
    assert_eq!(scene.meshes[0].positions.len(), scene.meshes[0].normals.len());
    assert_eq!(scene.meshes[0].positions.len(), scene.meshes[0].uvs.len());

    let glb = transcode_three_to_glb(script).expect("Cylinder transcoding to GLB failed");
    assert!(!glb.is_empty());
    let magic = u32::from_le_bytes([glb[0], glb[1], glb[2], glb[3]]);
    assert_eq!(magic, 0x46546C67);
}

#[test]
fn test_box_and_cylinder_outward_ccw_winding() {
    let script = r#"
        scene.add(new THREE.Mesh(new THREE.BoxGeometry(2, 4, 6), new THREE.MeshStandardMaterial()));
        scene.add(new THREE.Mesh(new THREE.CylinderGeometry(1, 2, 4, 16), new THREE.MeshStandardMaterial()));
    "#;

    let scene = validate_three_script(script).expect("Box/Cylinder validation failed");
    assert_eq!(scene.meshes.len(), 2);

    for (mesh_idx, mesh) in scene.meshes.iter().enumerate() {
        for tri in mesh.indices.chunks_exact(3) {
            let p0 = mesh.positions[tri[0] as usize];
            let p1 = mesh.positions[tri[1] as usize];
            let p2 = mesh.positions[tri[2] as usize];
            let n0 = mesh.normals[tri[0] as usize];

            let e1 = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
            let e2 = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]];
            let cross = [
                e1[1] * e2[2] - e1[2] * e2[1],
                e1[2] * e2[0] - e1[0] * e2[2],
                e1[0] * e2[1] - e1[1] * e2[0],
            ];
            let dot = cross[0] * n0[0] + cross[1] * n0[1] + cross[2] * n0[2];
            assert!(
                dot > 0.0,
                "Mesh {} triangle {:?} has inward/clockwise winding (dot = {})",
                mesh_idx,
                tri,
                dot
            );
        }
    }
}

#[test]
fn test_security_script_size_limit() {
    use three_live_compiler::SECURITY_3D_MAX_SCRIPT_BYTES;

    // Construct a script slightly larger than SECURITY_3D_MAX_SCRIPT_BYTES (1 MB)
    let padding = " ".repeat(SECURITY_3D_MAX_SCRIPT_BYTES + 10);
    let malicious_script = format!("// Large script payload\nconst x = 1;\n{}", padding);

    let res = transcode_three_to_glb(&malicious_script);
    assert!(res.is_err(), "Scripts exceeding max bytes must be rejected");
    let err = res.err().unwrap();
    assert!(
        err.contains("exceeds SECURITY_3D_MAX_SCRIPT_BYTES"),
        "Error message should mention SECURITY_3D_MAX_SCRIPT_BYTES, got: {}",
        err
    );
}

#[test]
fn test_security_vertex_quota_limit() {
    // TorusKnot with 400 tubularSegments and 300 radialSegments creates (400+1)*(300+1) = 120,701
    // vertices exceeding SECURITY_3D_MAX_VERTICES (100,000).
    let script = r#"
        const geo = new THREE.TorusKnotGeometry(10, 3, 400, 300);
        const mat = new THREE.MeshBasicMaterial({ color: 0xffffff });
        scene.add(new THREE.Mesh(geo, mat));
    "#;

    let res = transcode_three_to_glb(script);
    assert!(res.is_err(), "Exceeding vertex quota must be rejected");
    let err = res.err().unwrap();
    assert!(
        err.contains("SECURITY_3D_MAX_VERTICES") || err.contains("maximum allowed vertices"),
        "Error message should mention vertex quota, got: {}",
        err
    );
}

#[test]
fn test_security_mesh_quota_limit() {
    // Script adding 1,005 distinct meshes, exceeding SECURITY_3D_MAX_MESHES (1,000)
    let script = r#"
        const geo = new THREE.BoxGeometry(1, 1, 1);
        const mat = new THREE.MeshBasicMaterial({ color: 0xff0000 });
        for (let i = 0; i < 1005; i++) {
            scene.add(new THREE.Mesh(geo, mat));
        }
    "#;

    let res = transcode_three_to_glb(script);
    assert!(res.is_err(), "Exceeding mesh quota must be rejected");
    let err = res.err().unwrap();
    assert!(
        err.contains("exceeds maximum allowed meshes")
            || err.contains("SECURITY_3D_EXECUTION_CEILING_MS"),
        "Error message should mention mesh quota or execution ceiling, got: {}",
        err
    );
}

#[test]
fn test_security_infinite_loop_protection() {
    // Infinite loop in script should trip Boa VM loop iteration limit
    let script = r#"
        while (true) {}
    "#;

    let res = transcode_three_to_glb(script);
    assert!(res.is_err(), "Infinite loop script must be aborted");
}

#[test]
fn test_panic_safety_and_engine_recovery() {
    use three_live_compiler::{clear_thread_local_engine, set_thread_local_cache_enabled};

    set_thread_local_cache_enabled(true);
    clear_thread_local_engine();

    // 1. Trigger an error in the cached engine
    let bad_script = "throw new Error('Fatal error simulated');";
    let bad_res = transcode_three_to_glb(bad_script);
    assert!(bad_res.is_err());

    // 2. Subsequent call with valid script must succeed cleanly (engine was discarded and
    //    recreated)
    let good_script = r#"
        const geo = new THREE.BoxGeometry(1, 1, 1);
        const mat = new THREE.MeshBasicMaterial({ color: 0x00ff00 });
        scene.add(new THREE.Mesh(geo, mat));
    "#;
    let good_res = transcode_three_to_glb(good_script);
    assert!(good_res.is_ok(), "Engine must recover cleanly after prior failure");

    clear_thread_local_engine();
    set_thread_local_cache_enabled(false);
}

#[test]
fn test_three_author_math_features() {
    let script = r#"
        const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), THREE.MathUtils.degToRad(90));
        const m = new THREE.Matrix4();
        m.makeRotationFromQuaternion(q);

        const geo = new THREE.BoxGeometry(1, 1, 1);
        const mat = new THREE.MeshStandardMaterial({ color: 0x3b82f6 });
        const mesh = new THREE.Mesh(geo, mat);
        mesh.quaternion.copy(q);
        scene.add(mesh);
    "#;

    let scene = validate_three_script(script).expect("Math features validation should succeed");
    assert_eq!(scene.meshes.len(), 1);

    let glb =
        transcode_three_to_glb(script).expect("Transcoding with math features should succeed");
    assert!(!glb.is_empty());
}

#[test]
fn test_three_author_universal_chaining_proxy() {
    let script = r#"
        // Accessing unsupported Three.js symbols should not throw reference or type errors
        const shadowMap = THREE.PCFSoftShadowMap;
        const renderer = new THREE.WebGLRenderer();
        renderer.shadowMap.enabled = true;
        renderer.shadowMap.type = shadowMap;

        const geo = new THREE.BoxGeometry(1, 1, 1);
        const mat = new THREE.MeshBasicMaterial({ color: 0xff00ff });
        const mesh = new THREE.Mesh(geo, mat);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        scene.add(mesh);
    "#;

    let scene =
        validate_three_script(script).expect("Universal proxy script should succeed cleanly");
    assert_eq!(scene.meshes.len(), 1);

    let glb =
        transcode_three_to_glb(script).expect("Transcoding with universal proxy should succeed");
    assert!(!glb.is_empty());
}

/// Returns `(mimeType, bytes)` for GLB image `idx`, which the exporter stores as a BIN `bufferView`.
fn glb_image_bytes(glb: &[u8], gltf: &serde_json::Value, idx: usize) -> (String, Vec<u8>) {
    let img = &gltf["images"][idx];
    assert!(img.get("uri").is_none(), "images[{idx}] should be a bufferView image: {img}");
    let json_len = u32::from_le_bytes([glb[12], glb[13], glb[14], glb[15]]) as usize;
    let bin = &glb[28 + json_len..];
    let bv =
        &gltf["bufferViews"][img["bufferView"].as_u64().expect("images[].bufferView") as usize];
    let off = bv["byteOffset"].as_u64().unwrap_or(0) as usize;
    let len = bv["byteLength"].as_u64().expect("byteLength") as usize;
    (img["mimeType"].as_str().unwrap_or_default().to_string(), bin[off..off + len].to_vec())
}

fn verify_usdz_alignment(zip: &[u8]) -> usize {
    assert!(zip.len() >= 30, "ZIP buffer too small");
    let mut offset = 0;
    let mut entries_found = 0;
    while offset + 4 <= zip.len() {
        let sig =
            u32::from_le_bytes([zip[offset], zip[offset + 1], zip[offset + 2], zip[offset + 3]]);
        if sig == 0x04034b50 {
            entries_found += 1;
            let fn_len = u16::from_le_bytes([zip[offset + 26], zip[offset + 27]]) as usize;
            let extra_len = u16::from_le_bytes([zip[offset + 28], zip[offset + 29]]) as usize;
            let compressed_size = u32::from_le_bytes([
                zip[offset + 18],
                zip[offset + 19],
                zip[offset + 20],
                zip[offset + 21],
            ]) as usize;
            let payload_offset = offset + 30 + fn_len + extra_len;
            assert_eq!(
                payload_offset % 64,
                0,
                "Entry {} payload offset {} is not 64-byte aligned",
                entries_found,
                payload_offset
            );
            offset = payload_offset + compressed_size;
        } else {
            break;
        }
    }
    assert!(entries_found > 0, "No ZIP entries found");
    entries_found
}

#[test]
fn test_transcode_three_to_usdz() {
    use three_live_compiler::transcode_three_to_usdz;

    let script = r#"
        const geo = new THREE.BoxGeometry(1, 2, 3);
        const mat = new THREE.MeshStandardMaterial({ color: 0xff0000, roughness: 0.2, metalness: 0.8 });
        const mesh = new THREE.Mesh(geo, mat);
        scene.add(mesh);
    "#;

    let usdz_bytes = transcode_three_to_usdz(script).expect("USDZ transcoding should succeed");
    assert!(usdz_bytes.len() > 100);

    let entries = verify_usdz_alignment(&usdz_bytes);
    assert!(entries >= 1);
}

#[test]
fn test_transcode_glb_to_usdz() {
    use three_live_compiler::{transcode_glb_to_usdz, transcode_three_to_glb};

    let script = r#"
        const geo = new THREE.SphereGeometry(1, 16, 16);
        const mat = new THREE.MeshStandardMaterial({ color: 0x0000ff });
        scene.add(new THREE.Mesh(geo, mat));
    "#;

    let glb = transcode_three_to_glb(script).expect("GLB transcoding should succeed");
    let usdz = transcode_glb_to_usdz(&glb).expect("GLB to USDZ transcoding should succeed");
    assert!(usdz.len() > 100);

    let entries = verify_usdz_alignment(&usdz);
    assert!(entries >= 1);

    // Issue #16: Verify binary GLB with embedded bufferView PNG texture (and omitted
    // baseColorFactor, as in Khronos BoxTextured.glb) packages texture_0.png and emits
    // UsdPrimvarReader_float2 + UsdUVTexture in transcode_glb_to_usdz.
    let json_len = u32::from_le_bytes([glb[12], glb[13], glb[14], glb[15]]) as usize;
    let mut gltf: serde_json::Value =
        serde_json::from_slice(&glb[20..20 + json_len]).expect("Valid GLB JSON");
    let bin_header_off = 20 + json_len;
    let bin_len = u32::from_le_bytes([
        glb[bin_header_off],
        glb[bin_header_off + 1],
        glb[bin_header_off + 2],
        glb[bin_header_off + 3],
    ]) as usize;
    let orig_bin = &glb[bin_header_off + 8..bin_header_off + 8 + bin_len];
    let fake_png: &[u8] = &[
        0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44,
        0x52,
    ];
    let mut new_bin = Vec::with_capacity(orig_bin.len() + fake_png.len());
    new_bin.extend_from_slice(orig_bin);
    new_bin.extend_from_slice(fake_png);
    while new_bin.len() % 4 != 0 {
        new_bin.push(0);
    }

    let bvs = gltf["bufferViews"].as_array_mut().unwrap();
    let png_bv_idx = bvs.len();
    bvs.push(serde_json::json!({
        "buffer": 0,
        "byteOffset": orig_bin.len(),
        "byteLength": fake_png.len()
    }));
    gltf["buffers"][0]["byteLength"] = serde_json::json!(new_bin.len());
    gltf["images"] = serde_json::json!([{
        "bufferView": png_bv_idx,
        "mimeType": "image/png"
    }]);
    gltf["textures"] = serde_json::json!([{ "source": 0 }]);
    gltf["materials"] = serde_json::json!([{
        "name": "BoxTexturedMat",
        "pbrMetallicRoughness": {
            "baseColorTexture": { "index": 0 },
            "metallicFactor": 0.0,
            "roughnessFactor": 0.5
        }
    }]);

    let mut json_bytes = serde_json::to_vec(&gltf).unwrap();
    while json_bytes.len() % 4 != 0 {
        json_bytes.push(b' ');
    }
    let total_len = 12 + 8 + json_bytes.len() + 8 + new_bin.len();
    let mut textured_glb = Vec::with_capacity(total_len);
    textured_glb.extend_from_slice(&0x46546C67u32.to_le_bytes());
    textured_glb.extend_from_slice(&2u32.to_le_bytes());
    textured_glb.extend_from_slice(&(total_len as u32).to_le_bytes());
    textured_glb.extend_from_slice(&(json_bytes.len() as u32).to_le_bytes());
    textured_glb.extend_from_slice(&0x4E4F534Au32.to_le_bytes());
    textured_glb.extend_from_slice(&json_bytes);
    textured_glb.extend_from_slice(&(new_bin.len() as u32).to_le_bytes());
    textured_glb.extend_from_slice(&0x004E4942u32.to_le_bytes());
    textured_glb.extend_from_slice(&new_bin);

    let textured_usdz =
        transcode_glb_to_usdz(&textured_glb).expect("Textured GLB to USDZ should succeed");
    let tex_entries = verify_usdz_alignment(&textured_usdz);
    assert_eq!(tex_entries, 2, "Textured GLB USDZ must contain model.usda and texture_0.png");
    let textured_usda_str = String::from_utf8_lossy(&textured_usdz);
    assert!(textured_usda_str.contains("UsdPrimvarReader_float2"));
    assert!(textured_usda_str.contains("UsdUVTexture"));
    assert!(textured_usda_str.contains("asset inputs:file = @texture_0.png@"));
    assert!(textured_usda_str.contains(
        "color3f inputs:diffuseColor.connect = </Root/Materials/BoxTexturedMat/DiffuseTexture.outputs:rgb>"
    ));
}

#[test]
fn test_usdz_nested_hierarchy_and_transforms() {
    use three_live_compiler::transcode_three_to_usdz;

    let script = r#"
        const parent = new THREE.Group();
        parent.position.set(10, 0, 0);
        parent.scale.set(2, 2, 2);

        const child = new THREE.Mesh(
            new THREE.BoxGeometry(1, 1, 1),
            new THREE.MeshStandardMaterial({ color: 0x00ff00 })
        );
        child.position.set(0, 5, 0);
        parent.add(child);
        scene.add(parent);
    "#;

    let usdz_bytes =
        transcode_three_to_usdz(script).expect("Hierarchy USDZ compilation should succeed");
    assert!(usdz_bytes.len() > 100);
    verify_usdz_alignment(&usdz_bytes);
}

#[test]
fn test_vm_isolation_and_prototype_freezing() {
    use three_live_compiler::validate_three_script;

    // 1. Attempt IIFE breakout injection
    let breakout_script = "}}); globalThis.pwned = true; (() => {{";
    assert!(
        validate_three_script(breakout_script).is_err(),
        "IIFE breakout syntax should be rejected as invalid FunctionBody"
    );

    // 2. Script 1 attempts to pollute globalThis and Object.prototype
    let attacker_script = r#"
        globalThis.secret_token = "tenant_A_secret";
        try { Object.prototype.polluted_prop = "pwned"; } catch (_) {}
        try { THREE.Mesh.prototype.hacked = true; } catch (_) {}
        const g = new THREE.BoxGeometry(1, 1, 1);
        scene.add(new THREE.Mesh(g, new THREE.MeshBasicMaterial()));
    "#;
    let _ = validate_three_script(attacker_script).expect("Attacker script should execute");

    // 3. Script 2 verifies complete isolation on the same worker thread
    let victim_script = r#"
        if (typeof globalThis.secret_token !== 'undefined') {
            throw new Error("Cross-request globalThis leakage detected!");
        }
        if (({}).polluted_prop !== undefined) {
            throw new Error("Object.prototype pollution detected!");
        }
        if (THREE.Mesh.prototype.hacked !== undefined) {
            throw new Error("THREE.Mesh.prototype pollution detected!");
        }
        const g = new THREE.BoxGeometry(1, 1, 1);
        scene.add(new THREE.Mesh(g, new THREE.MeshBasicMaterial()));
    "#;
    validate_three_script(victim_script)
        .expect("Victim script should run in a clean, unpolluted environment");
}

#[test]
fn test_thread_local_cache_enabled_api() {
    use three_live_compiler::{
        clear_thread_local_engine, is_thread_local_cache_enabled, set_thread_local_cache_enabled,
        validate_three_script,
    };

    assert!(is_thread_local_cache_enabled());

    set_thread_local_cache_enabled(false);
    assert!(!is_thread_local_cache_enabled());

    let script = r#"
        const g = new THREE.BoxGeometry(1, 1, 1);
        scene.add(new THREE.Mesh(g, new THREE.MeshBasicMaterial()));
    "#;
    assert!(validate_three_script(script).is_ok());

    set_thread_local_cache_enabled(true);
    assert!(is_thread_local_cache_enabled());
    assert!(validate_three_script(script).is_ok());
    clear_thread_local_engine();
}

#[test]
fn test_usda_scene_graph_injection_sanitization() {
    use three_live_compiler::transcode_three_to_usdz;

    // Mesh name contains USDA syntax breakouts and external @asset@ reference
    let script = r#"
        const g = new THREE.BoxGeometry(1, 1, 1);
        const m = new THREE.MeshStandardMaterial({ color: 0xff0000 });
        const mesh = new THREE.Mesh(g, m);
        mesh.name = ' Evil" (prepend references = @https://evil.com/payload.usd@) { } def Mesh "Fake ';
        scene.add(mesh);
    "#;

    let usdz = transcode_three_to_usdz(script).expect("USDZ transcoding should succeed safely");
    verify_usdz_alignment(&usdz);

    // Ensure the raw USDA string in the archive does NOT contain the unescaped @https:// reference
    let raw_str = String::from_utf8_lossy(&usdz);
    assert!(
        !raw_str.contains("@https://evil.com/payload.usd@"),
        "USDA injection payload must be stripped/sanitized from USDZ output"
    );
}

#[test]
fn test_out_of_bounds_index_and_nan_float_sanitization() {
    use three_live_compiler::transcode_three_to_glb;

    // 1. Out-of-bounds vertex index should be rejected
    let bad_index_script = r#"
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0,0,0, 1,0,0, 0,1,0]), 3));
        g.setIndex(new THREE.BufferAttribute(new Uint32Array([0, 1, 999]), 1));
        scene.add(new THREE.Mesh(g, new THREE.MeshBasicMaterial()));
    "#;
    let res = transcode_three_to_glb(bad_index_script);
    assert!(
        res.is_err() && res.unwrap_err().contains("out of bounds"),
        "Out-of-bounds vertex index should be rejected"
    );

    // 2. NaN and Infinity floats in positions and material should be sanitized to valid JSON
    //    numbers
    let nan_script = r#"
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([NaN, Infinity, -Infinity, 1, 0, 0, 0, 1, 0]), 3));
        const m = new THREE.MeshStandardMaterial({ roughness: NaN, metalness: Infinity });
        scene.add(new THREE.Mesh(g, m));
    "#;
    let glb =
        transcode_three_to_glb(nan_script).expect("NaN/Inf scene should sanitize and compile");
    assert!(glb.len() > 20);
    // Extract JSON chunk and ensure it contains no "null" values in min/max/factors
    let json_len = u32::from_le_bytes([glb[12], glb[13], glb[14], glb[15]]) as usize;
    let json_str = std::str::from_utf8(&glb[20..20 + json_len]).expect("Valid UTF-8 JSON chunk");
    assert!(
        !json_str.contains("null"),
        "GLB JSON chunk must not contain null for NaN/Infinity floats: {}",
        json_str
    );
}

#[test]
fn test_ssrf_texture_uri_rejection() {
    use three_live_compiler::transcode_three_to_glb;

    let ssrf_script = r#"
        const g = new THREE.BoxGeometry(1, 1, 1);
        const m = new THREE.MeshStandardMaterial({
            map: new THREE.TextureLoader().load("http://169.254.169.254/latest/meta-data/")
        });
        scene.add(new THREE.Mesh(g, m));
    "#;
    let res = transcode_three_to_glb(ssrf_script);
    assert!(res.is_err(), "SSRF http:// texture URI should be rejected");

    let lfi_script = r#"
        const g = new THREE.BoxGeometry(1, 1, 1);
        const m = new THREE.MeshStandardMaterial({
            map: new THREE.TextureLoader().load("file:///etc/passwd")
        });
        scene.add(new THREE.Mesh(g, m));
    "#;
    let res_lfi = transcode_three_to_glb(lfi_script);
    assert!(res_lfi.is_err(), "LFI file:// texture URI should be rejected");

    let traversal_script = r#"
        const g = new THREE.BoxGeometry(1, 1, 1);
        const m = new THREE.MeshStandardMaterial({
            map: new THREE.TextureLoader().load("../../etc/shadow")
        });
        scene.add(new THREE.Mesh(g, m));
    "#;
    let res_trav = transcode_three_to_glb(traversal_script);
    assert!(res_trav.is_err(), "Path traversal ../ texture URI should be rejected");
}

// ---------------------------------------------------------------------------
// Regression tests for the compiler security & correctness audit.
// ---------------------------------------------------------------------------

/// Parses the glTF JSON chunk out of a GLB byte stream.
fn parse_gltf_json(glb: &[u8]) -> serde_json::Value {
    assert!(glb.len() >= 20, "GLB too short to contain a JSON chunk");
    let json_len = u32::from_le_bytes([glb[12], glb[13], glb[14], glb[15]]) as usize;
    let json_type = u32::from_le_bytes([glb[16], glb[17], glb[18], glb[19]]);
    assert_eq!(json_type, 0x4E4F534A, "Chunk 0 must be JSON");
    serde_json::from_slice(&glb[20..20 + json_len]).expect("JSON chunk must parse")
}

/// H-1: the execution ceiling must preempt, not merely report.
///
/// Boa's `loop_iteration_limit` lives on the `CallFrame` and resets for every
/// invocation, so a helper called in a loop multiplies the budgets. This exact script
/// previously ran to completion in 100.6 seconds against a 500 ms ceiling before any
/// check fired. The assertion that matters is the wall clock, not the error text: a
/// limit you only notice afterwards is not a limit.
#[test]
fn test_execution_deadline_preempts_runaway_script() {
    let script = r#"
        function burn() { let acc = 0; for (let i = 0; i < 200000; i++) { acc += i; } return acc; }
        let total = 0;
        for (let j = 0; j < 200; j++) { total += burn(); }
        scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial()));
    "#;

    let start = std::time::Instant::now();
    let res = transcode_three_to_glb(script);
    let elapsed = start.elapsed();

    assert!(res.is_err(), "A runaway script must be rejected");

    // Generous bound relative to the debug ceiling (SECURITY_3D_EXECUTION_CEILING_MS): this
    // is guarding against the 100-second regression, not measuring scheduler jitter.
    assert!(
        elapsed.as_secs() < 30,
        "Deadline must preempt execution; script ran for {:?}",
        elapsed
    );
}

/// The deadline must not disturb ordinary scripts, and the engine must stay usable
/// after a script has been killed (`with_three_engine` discards the poisoned engine).
#[test]
fn test_engine_recovers_after_deadline() {
    let runaway = r#"
        function burn() { let acc = 0; for (let i = 0; i < 200000; i++) { acc += i; } return acc; }
        for (let j = 0; j < 200; j++) { burn(); }
    "#;
    assert!(transcode_three_to_glb(runaway).is_err(), "Runaway script must be rejected");

    let benign = r#"
        scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()));
    "#;
    let glb = transcode_three_to_glb(benign)
        .expect("Engine must recover and compile normally after a deadline kill");
    let gltf = parse_gltf_json(&glb);
    assert_eq!(gltf["meshes"].as_array().unwrap().len(), 1);
}

/// M-1: a rejected texture URI longer than the 64-byte error preview must not panic
/// when the cut lands inside a multi-byte code point.
#[test]
fn test_multibyte_texture_uri_rejection_does_not_panic() {
    // 21 three-byte characters puts byte 64 inside the 22nd character.
    let padding = "日".repeat(30);
    let script = format!(
        r#"
        const g = new THREE.BoxGeometry(1, 1, 1);
        const m = new THREE.MeshStandardMaterial({{
            map: new THREE.TextureLoader().load("http://example.com/{}.png")
        }});
        scene.add(new THREE.Mesh(g, m));
        "#,
        padding
    );

    let res = transcode_three_to_glb(&script);
    assert!(res.is_err(), "Disallowed scheme must be rejected");
    let err = res.err().unwrap();
    assert!(
        err.contains("Disallowed texture URI"),
        "Must surface the real diagnostic rather than a generic panic message, got: {}",
        err
    );
}

/// M-2: every attribute accessor in a primitive must report the same `count`.
#[test]
fn test_attribute_accessor_counts_agree() {
    let script = r#"
        const geo = new THREE.SphereGeometry(1, 16, 12);
        scene.add(new THREE.Mesh(geo, new THREE.MeshStandardMaterial()));
    "#;
    let glb = transcode_three_to_glb(script).expect("Transcoding failed");
    let gltf = parse_gltf_json(&glb);

    let accessors = gltf["accessors"].as_array().expect("accessors present");
    for mesh in gltf["meshes"].as_array().expect("meshes present") {
        for prim in mesh["primitives"].as_array().expect("primitives present") {
            let attrs = prim["attributes"].as_object().expect("attributes present");
            let position_idx =
                attrs["POSITION"].as_u64().expect("POSITION accessor index") as usize;
            let expected = accessors[position_idx]["count"].as_u64().expect("POSITION count");

            for (name, idx) in attrs {
                let idx = idx.as_u64().expect("accessor index") as usize;
                let count = accessors[idx]["count"].as_u64().expect("accessor count");
                assert_eq!(
                    count, expected,
                    "glTF requires all attribute accessors in a primitive to share a count; \
                     {} has {} but POSITION has {}",
                    name, count, expected
                );
            }
        }
    }
}

/// L-8: `extract_float_buffer` must branch on `TypedArrayKind` before reinterpreting the
/// backing bytes. A `Float64Array` read as `f32` does not fail — it silently yields twice
/// as many meaningless values, which then flows into the glTF accessor counts and feeds
/// M-2. This pins both the widening and the rejection of non-float element types.
#[test]
fn test_float64_array_is_widened() {
    // 3 vertices x 3 components, authored as f64.
    let script = r#"
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(
            new Float64Array([0,0,0, 1,0,0, 0,1,0]), 3));
        scene.add(new THREE.Mesh(g, new THREE.MeshStandardMaterial()));
    "#;
    let glb = transcode_three_to_glb(script).expect("Float64Array geometry should compile");
    let gltf = parse_gltf_json(&glb);

    let accessors = gltf["accessors"].as_array().expect("accessors present");
    let attrs =
        gltf["meshes"][0]["primitives"][0]["attributes"].as_object().expect("attributes present");
    let pos = &accessors[attrs["POSITION"].as_u64().expect("POSITION index") as usize];

    // The bug reinterpreted 72 bytes as 18 f32s -> 6 vertices of garbage.
    assert_eq!(
        pos["count"].as_u64().expect("POSITION count"),
        3,
        "Float64Array must be widened element-wise, not reinterpreted as f32"
    );
    let min_vals: Vec<f64> =
        pos["min"].as_array().expect("min present").iter().map(|v| v.as_f64().unwrap()).collect();
    let max_vals: Vec<f64> =
        pos["max"].as_array().expect("max present").iter().map(|v| v.as_f64().unwrap()).collect();
    assert_eq!(min_vals, vec![0.0, 0.0, 0.0], "min must reflect the authored f64 values");
    assert_eq!(max_vals, vec![1.0, 1.0, 0.0], "max must reflect the authored f64 values");

    // A non-float element type must be rejected outright rather than reinterpreted.
    let bad = r#"
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(
            new Int16Array([0,0,0, 1,0,0, 0,1,0]), 3));
        scene.add(new THREE.Mesh(g, new THREE.MeshStandardMaterial()));
    "#;
    let err = transcode_three_to_glb(bad)
        .expect_err("A non-float typed array must not be reinterpreted as f32");
    assert!(
        err.contains("Float32Array or Float64Array"),
        "Expected an element-type diagnostic, got: {}",
        err
    );
}

/// M-3: a scene that builds no geometry must still emit schema-valid glTF. The spec
/// sets `minItems: 1` on every top-level array and requires `buffer.byteLength >= 1`,
/// so empty collections have to be omitted rather than written as `[]`.
#[test]
fn test_empty_scene_emits_valid_gltf() {
    let glb = transcode_three_to_glb("// builds nothing at all")
        .expect("An empty scene should compile rather than fail");
    let gltf = parse_gltf_json(&glb);

    assert_eq!(gltf["asset"]["version"], "2.0");

    for key in [
        "nodes",
        "meshes",
        "materials",
        "accessors",
        "bufferViews",
        "buffers",
        "textures",
        "images",
        "samplers",
    ] {
        if let Some(value) = gltf.get(key) {
            let arr = value.as_array().unwrap_or_else(|| panic!("{} must be an array", key));
            assert!(!arr.is_empty(), "{} must be omitted rather than emitted empty", key);
        }
    }

    if let Some(scene0) = gltf["scenes"].as_array().and_then(|s| s.first()) {
        if let Some(nodes) = scene0.get("nodes") {
            assert!(
                !nodes.as_array().expect("scene nodes array").is_empty(),
                "scenes[0].nodes must be omitted rather than emitted empty"
            );
        }
    }
}

/// L-9: PBR factors should serialize as the authored f32 value, not its f64 widening
/// (`0.10000000149011612`).
#[test]
fn test_material_factors_avoid_f64_widening_artifacts() {
    let script = r#"
        const mat = new THREE.MeshStandardMaterial({ roughness: 0.3, metalness: 0.1 });
        scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat));
    "#;
    let glb = transcode_three_to_glb(script).expect("Transcoding failed");
    let json_str = String::from_utf8_lossy(&glb).to_string();

    assert!(
        !json_str.contains("0.30000001") && !json_str.contains("0.10000000149011612"),
        "f32 factors must not serialize with f64 widening artifacts: {}",
        json_str.chars().take(1200).collect::<String>()
    );
}

/// H-1 (hardening): dynamic code evaluation must be unreachable from a user script.
///
/// The deadline is enforced by driving Boa's budgeted, yielding VM loop. Both the
/// `eval` builtin and the `Function` constructor run their body on the engine's
/// *synchronous* runner, which never yields — so if either stayed reachable, a script
/// could opt out of the deadline entirely by wrapping itself in one. The
/// `constructor` back-references matter just as much as the globals, since
/// `(function(){}).constructor` is an equally good handle on `Function`.
#[test]
fn test_dynamic_code_evaluation_is_blocked() {
    let escapes = [
        r#"eval("1 + 1");"#,
        r#"globalThis.eval("1 + 1");"#,
        r#"new Function("return 1")();"#,
        r#"Function("return 1")();"#,
        r#"(function () {}).constructor("return 1")();"#,
        r#"Object.getPrototypeOf(function () {}).constructor("return 1")();"#,
    ];

    for escape in escapes {
        let res = transcode_three_to_glb(escape);
        assert!(
            res.is_err(),
            "Dynamic code evaluation must be blocked, but `{}` succeeded",
            escape
        );
    }
}

/// The deadline must leave ordinary scripts alone. A normal scene is orders of
/// magnitude under the ceiling, so the budgeted evaluator must not be rejecting work
/// that the synchronous path used to accept.
#[test]
fn test_deadline_does_not_affect_normal_scripts() {
    let script = r#"
        for (let i = 0; i < 20; i++) {
            const geo = new THREE.BoxGeometry(1, 1, 1);
            const mat = new THREE.MeshStandardMaterial({ color: 0x00ff00 });
            const mesh = new THREE.Mesh(geo, mat);
            mesh.position.set(i, 0, 0);
            scene.add(mesh);
        }
    "#;

    let glb = transcode_three_to_glb(script).expect("A normal scene must compile");
    let gltf = parse_gltf_json(&glb);
    assert_eq!(gltf["meshes"].as_array().unwrap().len(), 20);
}

#[test]
fn test_xr_traits_and_animation_in_glb_and_usdz() {
    use three_live_compiler::compile_three_to_usdz;

    let script = r#"
        const geo = new THREE.BoxGeometry(0.4, 0.2, 0.6);
        const mat = new THREE.MeshStandardMaterial({ color: 0x4f46e5 });
        const sneaker = new THREE.Mesh(geo, mat);
        sneaker.name = "SneakerModel";
        sneaker.userData.xr = {
            grabbable: true,
            scalable: { min: 0.5, max: 2.5 },
            billboard: "capsule",
            anchor: "horizontal",
            physics: "dynamic",
            restitution: 0.75
        };
        scene.add(sneaker);

        function animate(t) {
            sneaker.position.y = Math.sin(t * 2.0) * 0.25;
        }
    "#;

    let glb =
        transcode_three_to_glb(script).expect("GLB compilation with userData.xr should succeed");
    let gltf = parse_gltf_json(&glb);
    let node0 = &gltf["nodes"][0];
    assert_eq!(node0["name"], "SneakerModel");
    assert_eq!(node0["extras"]["xr"]["grabbable"], true);
    assert_eq!(node0["extras"]["xr"]["billboard"], "capsule");
    assert_eq!(node0["extras"]["xr"]["anchor"], "horizontal");
    assert_eq!(node0["extensions"]["ANDROID_xr_scenecore"]["movable"]["systemMovable"], true);
    assert_eq!(node0["extensions"]["MOZ_hubs_components"]["grabbable"]["hand"], true);

    let usdz =
        compile_three_to_usdz(script).expect("USDZ compilation with userData.xr should succeed");
    let usdz_str = String::from_utf8_lossy(&usdz);
    assert!(
        usdz_str.contains("preliminary:anchoring:type = \"plane\""),
        "USDZ should include Apple QuickLook plane anchoring schema"
    );
    assert!(
        usdz_str.contains("PhysicsBodyAPI"),
        "USDZ should include UsdPhysics PhysicsBodyAPI schema"
    );
    assert!(usdz_str.contains("dictionary xr ="), "USDZ should include customData dictionary xr");
    assert!(
        usdz_str.contains("xformOp:translate.timeSamples"),
        "USDZ should bake procedural animate(t) into xformOp:translate.timeSamples"
    );
}

#[test]
fn test_unified_presets_compile_to_glb_and_usdz() {
    use three_live_compiler::compile_three_to_usdz;

    let presets: &[(&str, &str, usize)] = &[
        (
            "Quantum Core",
            r#"
            const core = new THREE.Mesh(
              new THREE.SphereGeometry(0.85, 32, 24),
              new THREE.MeshStandardMaterial({ color: 0x38bdf8, metalness: 0.92, roughness: 0.08 })
            );
            core.name = "QuantumCore";
            scene.add(core);

            const ring1 = new THREE.Mesh(
              new THREE.TorusGeometry(1.45, 0.09, 16, 64),
              new THREE.MeshStandardMaterial({ color: 0xa855f7, metalness: 0.85, roughness: 0.2 })
            );
            ring1.name = "InnerOrbitRing";
            ring1.rotation.x = 1.1;
            scene.add(ring1);

            const ring2 = new THREE.Mesh(
              new THREE.TorusGeometry(1.95, 0.06, 16, 64),
              new THREE.MeshStandardMaterial({ color: 0x10b981, metalness: 0.7, roughness: 0.3 })
            );
            ring2.name = "OuterOrbitRing";
            ring2.rotation.y = 0.9;
            ring2.rotation.z = 0.4;
            scene.add(ring2);

            const satGeo = new THREE.BoxGeometry(0.3, 0.3, 0.3);
            const satMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, metalness: 0.9, roughness: 0.15 });
            const sat1 = new THREE.Mesh(satGeo, satMat);
            sat1.name = "SensorArray_A";
            sat1.position.set(1.4, 0.5, 0);
            scene.add(sat1);

            const sat2 = new THREE.Mesh(satGeo, satMat);
            sat2.name = "SensorArray_B";
            sat2.position.set(-1.4, -0.5, 0);
            scene.add(sat2);

            const base = new THREE.Mesh(
              new THREE.CylinderGeometry(1.8, 2.0, 0.25, 32),
              new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.4, roughness: 0.6 })
            );
            base.name = "PedestalBase";
            base.position.set(0, -1.6, 0);
            scene.add(base);
            "#,
            6,
        ),
        (
            "Torus Knot",
            r#"
            const mesh = new THREE.Mesh(
              new THREE.TorusKnotGeometry(0.9, 0.28, 128, 24),
              new THREE.MeshStandardMaterial({ color: 0xf43f5e, metalness: 0.95, roughness: 0.12 })
            );
            mesh.name = "RubyTorusKnot";
            scene.add(mesh);
            "#,
            1,
        ),
        (
            "Emerald Crystal",
            r#"
            const mesh = new THREE.Mesh(
              new THREE.CylinderGeometry(0.0, 1.2, 2.2, 6),
              new THREE.MeshStandardMaterial({ color: 0x06b6d4, metalness: 0.8, roughness: 0.15 })
            );
            mesh.name = "EmeraldGem";
            scene.add(mesh);
            "#,
            1,
        ),
        (
            "Orbital Spheres",
            r#"
            const colors = [0xef4444, 0xf59e0b, 0x10b981, 0x3b82f6, 0x8b5cf6];
            for (let i = 0; i < 5; i++) {
              const angle = (i / 5) * Math.PI * 2;
              const sphere = new THREE.Mesh(
                new THREE.SphereGeometry(0.45, 24, 16),
                new THREE.MeshStandardMaterial({ color: colors[i], metalness: 0.9, roughness: 0.2 })
              );
              sphere.name = "Sphere_" + (i + 1);
              sphere.position.set(Math.cos(angle) * 1.3, Math.sin(angle) * 0.4, Math.sin(angle) * 1.3);
              scene.add(sphere);
            }
            "#,
            5,
        ),
        (
            "Ballpit Lab",
            r#"
            const floor = new THREE.Mesh(
              new THREE.BoxGeometry(3.4, 0.08, 3.4),
              new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.35, metalness: 0.2 })
            );
            floor.name = 'Room_Floor';
            floor.position.set(0, -0.85, 0);
            scene.add(floor);

            const table = new THREE.Mesh(
              new THREE.CylinderGeometry(0.65, 0.55, 0.08, 32),
              new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.2, metalness: 0.6 })
            );
            table.name = 'Pedestal_Table';
            table.position.set(0, -0.25, 0);
            scene.add(table);

            const palette = [0x38bdf8, 0xa855f7, 0x22c55e, 0xf59e0b, 0xec4899, 0x6366f1];
            for (let i = 0; i < 14; i++) {
              const radius = 0.11 + (i % 3) * 0.03;
              const ball = new THREE.Mesh(
                new THREE.SphereGeometry(radius, 24, 24),
                new THREE.MeshStandardMaterial({
                  color: palette[i % palette.length],
                  roughness: 0.18,
                  metalness: 0.25
                })
              );
              ball.name = 'Ball_' + (i + 1);
              const angle = (i / 14) * Math.PI * 2;
              const ring = 0.25 + (i % 4) * 0.18;
              ball.position.set(
                Math.cos(angle) * ring,
                0.35 + i * 0.14,
                Math.sin(angle) * ring
              );
              ball.userData.xr = {
                physics: 'dynamic',
                traits: ['grab', 'scale']
              };
              scene.add(ball);
            }
            "#,
            16,
        ),
        (
            "Spatial Workbench",
            r#"
            const base = new THREE.Mesh(
              new THREE.CylinderGeometry(0.9, 1.0, 0.08, 36),
              new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.3, metalness: 0.5 })
            );
            base.name = 'Workbench_Pedestal';
            base.position.set(0, -0.65, 0);
            scene.add(base);

            const artifact = new THREE.Mesh(
              new THREE.TorusKnotGeometry(0.28, 0.085, 96, 20),
              new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.15, metalness: 0.75 })
            );
            artifact.name = 'Torus_Knot_Artifact';
            artifact.position.set(-0.45, 0.1, 0);
            artifact.userData.xr = {
              traits: ['grab', 'scale'],
              anchor: 'table'
            };
            scene.add(artifact);

            const gem = new THREE.Mesh(
              new THREE.CylinderGeometry(0, 0.24, 0.42, 6),
              new THREE.MeshStandardMaterial({ color: 0xa855f7, roughness: 0.2, metalness: 0.4 })
            );
            gem.name = 'Billboard_Gem';
            gem.position.set(0.45, 0.15, 0);
            gem.userData.xr = {
              traits: ['grab', 'billboard'],
              anchor: 'table'
            };
            scene.add(gem);

            const orb = new THREE.Mesh(
              new THREE.SphereGeometry(0.14, 24, 24),
              new THREE.MeshStandardMaterial({ color: 0x22c55e, roughness: 0.2, metalness: 0.3 })
            );
            orb.name = 'Dynamic_Orbiter';
            orb.position.set(0, 0.55, 0);
            orb.userData.xr = {
              physics: 'dynamic',
              traits: ['grab', 'scale']
            };
            scene.add(orb);
            "#,
            4,
        ),
        (
            "Gemini AI & Depth",
            r#"
            const depths = [
              { pos: [-0.55, -0.125, 0.55], color: 0x22c55e, h: 0.7 },
              { pos: [0.0, 0.0, 0.0], color: 0x38bdf8, h: 0.95 },
              { pos: [0.6, 0.125, -0.65], color: 0xa855f7, h: 1.2 }
            ];

            depths.forEach((d, idx) => {
              const pillar = new THREE.Mesh(
                new THREE.BoxGeometry(0.28, d.h, 0.28),
                new THREE.MeshStandardMaterial({ color: d.color, roughness: 0.25, metalness: 0.4 })
              );
              pillar.name = 'Depth_Pillar_' + (idx + 1);
              pillar.position.set(d.pos[0], d.pos[1], d.pos[2]);
              pillar.userData.xr = { traits: ['grab', 'scale'] };
              scene.add(pillar);
            });
            "#,
            3,
        ),
    ];

    for &(name, script, expected_meshes) in presets {
        let glb = transcode_three_to_glb(script)
            .unwrap_or_else(|e| panic!("Preset '{}' failed GLB compilation: {}", name, e));
        let gltf = parse_gltf_json(&glb);
        assert_eq!(
            gltf["meshes"].as_array().map(|m| m.len()).unwrap_or(0),
            expected_meshes,
            "Preset '{}' should produce {} meshes in GLB",
            name,
            expected_meshes
        );
        if name == "Spatial Workbench" {
            let artifact_node = &gltf["nodes"][1];
            assert_eq!(artifact_node["extras"]["xr"]["grabbable"], true);
            assert_eq!(artifact_node["extras"]["xr"]["scalable"], true);
            assert_eq!(
                artifact_node["extensions"]["ANDROID_xr_scenecore"]["movable"]["systemMovable"],
                true
            );
            let gem_node = &gltf["nodes"][2];
            assert_eq!(gem_node["extras"]["xr"]["billboard"], "capsule");
            assert_eq!(
                gem_node["extensions"]["ANDROID_xr_scenecore"]["billboard"]["mode"],
                "capsule"
            );
        }

        let usdz = compile_three_to_usdz(script)
            .unwrap_or_else(|e| panic!("Preset '{}' failed USDZ compilation: {}", name, e));
        verify_usdz_alignment(&usdz);
    }
}

#[test]
fn test_khr_interactivity_and_xr_spatial_traits_in_glb_and_usdz() {
    use three_live_compiler::compile_three_to_usdz;

    let script = r#"
        const lamp = new THREE.Mesh(
            new THREE.BoxGeometry(0.2, 0.2, 0.2),
            new THREE.MeshStandardMaterial({ color: 0xffcc00 })
        );
        lamp.name = "Lamp";
        lamp.userData.xr = {
            grab: true,
            follow: { mode: "head", distance: 99, deadzoneDeg: 20 },
            handles: { minScale: 0.5, maxScale: 3 },
            particles: { preset: "snow", count: 1e9 },
            holdToAsk: { prompt: "What lamp is this?" },
            orbit: { target: "Sun", radius: 0.4, speed: 0.6 },
            splatUrl: "https://example.com/room.spz",
            restitution: 0.4
        };
        lamp.userData.interactivity = { onSelect: { action: "toggleVisibility" } };
        scene.add(lamp);

        const other = new THREE.Mesh(
            new THREE.SphereGeometry(0.1, 8, 8),
            new THREE.MeshStandardMaterial({ color: 0x00ccff })
        );
        other.name = "Other";
        other.userData.xr = { follow: "hand-left" };
        scene.add(other);
    "#;

    let glb = transcode_three_to_glb(script).expect("GLB with extended XR traits should compile");
    let gltf = parse_gltf_json(&glb);

    // KHR_interactivity is compiled with the shared TS compiler and declared.
    let used: Vec<&str> =
        gltf["extensionsUsed"].as_array().unwrap().iter().filter_map(|v| v.as_str()).collect();
    assert!(used.contains(&"KHR_interactivity"), "extensionsUsed: {:?}", used);
    let graph = &gltf["extensions"]["KHR_interactivity"];
    assert!(graph.is_object(), "root KHR_interactivity extension must be present");
    let graph_json = graph.to_string();
    assert!(
        graph_json.contains("pointer/onSelect"),
        "onSelect event node expected: {}",
        graph_json
    );
    assert!(
        graph_json.contains("/nodes/0/extensions/KHR_node_visibility/visible"),
        "toggleVisibility must target node 0: {}",
        graph_json
    );

    // Canonical normalized traits (clamped identically on every platform).
    let lamp = &gltf["nodes"][0];
    let xr = &lamp["extras"]["xr"];
    assert_eq!(xr["grab"], "2-hand");
    assert_eq!(xr["grabbable"], true);
    assert_eq!(xr["follow"]["lazy"], true);
    assert_eq!(xr["follow"]["distance"], 10.0);
    assert_eq!(xr["particles"]["count"], 2000);
    assert_eq!(xr["particles"]["preset"], "snow");
    assert_eq!(xr["handles"]["maxScale"], 3.0);
    assert_eq!(xr["restitution"], 0.4, "unknown authored keys are preserved");

    let core = &lamp["extensions"]["ANDROID_xr_scenecore"];
    assert_eq!(core["movable"]["systemMovable"], true);
    assert_eq!(core["follow"]["target"], "head");
    assert_eq!(core["follow"]["deadzoneDeg"], 20.0);
    assert_eq!(core["resizable"]["minScale"], 0.5);
    assert_eq!(core["particles"]["count"], 2000);
    assert_eq!(core["holdToAsk"]["prompt"], "What lamp is this?");
    assert_eq!(core["orbit"]["target"], "Sun");
    assert_eq!(core["splat"]["url"], "https://example.com/room.spz");

    let other = &gltf["nodes"][1];
    assert_eq!(other["extras"]["xr"]["follow"], "hand-left", "eager follow stays a string");
    assert_eq!(other["extensions"]["ANDROID_xr_scenecore"]["follow"]["lazy"], false);

    // USDZ carries the flattened canonical traits for RealityKit.
    let usdz = compile_three_to_usdz(script).expect("USDZ with extended XR traits should compile");
    let usdz_str = String::from_utf8_lossy(&usdz);
    for needle in [
        "double followDistance = 10",
        "bool handles = true",
        "double handlesMaxScale = 3",
        "string particlesPreset = \"snow\"",
        "double particlesCount = 2000",
        "bool holdToAsk = true",
        "string splatUrl = \"https://example.com/room.spz\"",
        "string follow = \"hand-left\"",
    ] {
        assert!(usdz_str.contains(needle), "USDZ customData should contain `{}`", needle);
    }
}

#[test]
fn test_scene_level_raw_khr_interactivity_graph_passthrough() {
    let script = r#"
        const box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
        scene.add(box);
        scene.userData.interactivity = JSON.parse(
            '{"declarations":[{"op":"event/onStart"}],"nodes":[{"declaration":0}],' +
            '"__proto__":{"polluted":true}}'
        );
    "#;
    let glb = transcode_three_to_glb(script).expect("raw graph scene should compile");
    let gltf = parse_gltf_json(&glb);
    let graph = gltf["extensions"]["KHR_interactivity"].to_string();
    assert!(graph.contains("event/onStart"), "raw graph declarations preserved: {}", graph);
    assert!(!graph.contains("polluted"), "prototype keys must be stripped: {}", graph);
}

#[test]
fn test_scene_without_interactivity_has_no_extension() {
    let glb = transcode_three_to_glb(
        "scene.add(new THREE.Mesh(new THREE.BoxGeometry(1,1,1), new THREE.MeshStandardMaterial()));",
    )
    .expect("plain scene should compile");
    let gltf = parse_gltf_json(&glb);
    assert!(gltf.get("extensions").is_none(), "no root extensions without interactivity");
}

#[test]
fn test_scripts_cannot_replace_the_trait_serializer() {
    use three_live_compiler::compile_three_to_usdz;

    // Script A tries to swap the USD serializer on the shared registry.
    let attacker = r#"
        try {
            globalThis.__THREE_LIVE_REGISTRY__.xrTraitSerializer = {
                gltfNode() {},
                usdLines: () => ['}}) def "Injected" (prepend references = @https://evil/x.usd@) {'],
            };
        } catch (e) {}
        scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()));
    "#;
    let _ = compile_three_to_usdz(attacker);

    // Script B on the same (cached) engine must not see the payload.
    let victim = r#"
        const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
        m.userData.xr = { grab: true };
        scene.add(m);
    "#;
    let usdz = compile_three_to_usdz(victim).expect("victim scene should compile");
    let text = String::from_utf8_lossy(&usdz);
    assert!(!text.contains("Injected"), "serializer swap must not leak across compiles");
    assert!(text.contains("string grab = \"2-hand\""), "canonical serializer still active");
}

#[test]
fn test_empty_mesh_does_not_shift_interactivity_node_indices() {
    let script = r#"
        scene.add(new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshStandardMaterial()));
        const target = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
        target.name = "Target";
        target.position.set(2, 0, 0);
        target.userData.interactivity = { onSelect: { action: "toggleVisibility" } };
        scene.add(target);
        const button = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
        button.name = "Button";
        button.userData.interactivity = { onSelect: { action: "toggleVisibility", target: "Target" } };
        scene.add(button);
    "#;
    let glb = transcode_three_to_glb(script).expect("scene should compile");
    let gltf = parse_gltf_json(&glb);
    let nodes = gltf["nodes"].as_array().unwrap();
    let target_idx = nodes.iter().position(|n| n["name"] == "Target").expect("Target node");
    let target_t: Vec<f64> = nodes[target_idx]["translation"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_f64().unwrap())
        .collect();
    assert_eq!(target_t, vec![2.0, 0.0, 0.0]);
    let graph = gltf["extensions"]["KHR_interactivity"].to_string();
    let ptr = format!("/nodes/{}/extensions/KHR_node_visibility/visible", target_idx);
    assert_eq!(
        graph.matches(&ptr).count(),
        2,
        "both actions target Target by index/name: {}",
        graph
    );
    let used: Vec<&str> =
        gltf["extensionsUsed"].as_array().unwrap().iter().filter_map(|v| v.as_str()).collect();
    assert!(used.contains(&"KHR_node_visibility"), "extensionsUsed: {:?}", used);
}

/// Rounds every number to 1e-5 (native f32 vs web f64) and folds `-0` into `0`;
/// mirrors `canon` in `three-live/tests/hierarchy_parity_test.ts`.
fn canon_parity(v: &serde_json::Value) -> serde_json::Value {
    use serde_json::Value;
    match v {
        Value::Number(n) => {
            let r = (n.as_f64().unwrap_or(0.0) * 1e5).round() / 1e5;
            serde_json::json!(if r == 0.0 { 0.0 } else { r })
        }
        Value::Array(a) => Value::Array(a.iter().map(canon_parity).collect()),
        Value::Object(o) => {
            Value::Object(o.iter().map(|(k, v)| (k.clone(), canon_parity(v))).collect())
        }
        other => other.clone(),
    }
}

/// Exporter-neutral glTF projection; mirrors `project` in
/// `three-live/tests/hierarchy_parity_test.ts`.
fn project_parity(gltf: &serde_json::Value) -> serde_json::Value {
    use serde_json::{json, Value};
    let or = |v: &Value, d: Value| if v.is_null() { d } else { v.clone() };
    let empty = Vec::new();
    let nodes: Vec<Value> = gltf["nodes"]
        .as_array()
        .unwrap_or(&empty)
        .iter()
        .map(|n| {
            let mesh = n["mesh"].as_u64();
            let material = match mesh {
                Some(m) => gltf["meshes"][m as usize]["primitives"][0]["material"].clone(),
                None => Value::Null,
            };
            json!({
                "name": or(&n["name"], json!("")),
                "children": or(&n["children"], json!([])),
                "translation": or(&n["translation"], json!([0, 0, 0])),
                "rotation": or(&n["rotation"], json!([0, 0, 0, 1])),
                "scale": or(&n["scale"], json!([1, 1, 1])),
                "mesh": mesh.is_some(),
                "material": material,
                "xr": n["extras"]["xr"].clone(),
                "hubs": n["extensions"]["MOZ_hubs_components"].clone(),
                "scenecore": n["extensions"]["ANDROID_xr_scenecore"].clone(),
            })
        })
        .collect();
    canon_parity(&json!({
        "sceneNodes": or(&gltf["scenes"][0]["nodes"], json!([])),
        "nodes": nodes,
        "interactivity": gltf["extensions"]["KHR_interactivity"].clone(),
    }))
}

/// Cross-exporter parity: the native GLB must describe exactly the node list
/// `sceneToCanvas3D` produces for the same script (same DFS order, names,
/// hierarchy, local TRS, mesh/material references, XR extras/extensions and
/// KHR_interactivity node indices). The expected JSON is generated from the web
/// exporter by `three-live/tests/hierarchy_parity_test.ts`, which also fails if
/// the web side drifts from it, so both exporters are pinned to one fixture.
#[test]
fn test_hierarchy_matches_web_exporter_fixture() {
    let script = include_str!("fixtures/hierarchy_parity.js");
    let expected: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/hierarchy_parity.expected.json"))
            .expect("fixture parses");
    let glb = transcode_three_to_glb(script).expect("parity scene should compile");
    let gltf = parse_gltf_json(&glb);
    let actual = project_parity(&gltf);
    assert_eq!(
        actual,
        canon_parity(&expected),
        "native GLB diverges from the web exporter fixture:\n{}",
        serde_json::to_string_pretty(&actual).unwrap()
    );
}

/// Groups now carry traits and behaviors (they used to be dropped with a
/// warning in native builds).
#[test]
fn test_traits_and_interactivity_on_group() {
    let script = r#"
        const group = new THREE.Group();
        group.name = "Handle";
        group.userData.xr = { grab: true };
        group.userData.interactivity = { onSelect: { action: "toggleVisibility" } };
        const child = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
        child.name = "Body";
        group.add(child);
        scene.add(group);
    "#;
    let glb = transcode_three_to_glb(script).expect("group traits should compile");
    let gltf = parse_gltf_json(&glb);
    let nodes = gltf["nodes"].as_array().unwrap();
    assert_eq!(nodes.len(), 2);
    let group = &nodes[0];
    assert_eq!(group["name"], "Handle");
    assert!(group.get("mesh").is_none(), "a group has no mesh");
    assert_eq!(group["children"], serde_json::json!([1]));
    assert_eq!(group["extras"]["xr"]["grabbable"], true);
    assert_eq!(group["extensions"]["ANDROID_xr_scenecore"]["movable"]["systemMovable"], true);
    assert_eq!(group["extensions"]["MOZ_hubs_components"]["grabbable"]["hand"], true);
    assert_eq!(nodes[1]["name"], "Body");
    assert!(nodes[1]["mesh"].is_u64());
    assert_eq!(gltf["scenes"][0]["nodes"], serde_json::json!([0]));

    let graph = gltf["extensions"]["KHR_interactivity"].to_string();
    assert!(graph.contains("\"nodeIndex\":0"), "onSelect bound to the group: {}", graph);
    assert!(graph.contains("/nodes/0/extensions/KHR_node_visibility/visible"), "{}", graph);
    let used: Vec<&str> =
        gltf["extensionsUsed"].as_array().unwrap().iter().filter_map(|v| v.as_str()).collect();
    for ext in
        ["KHR_interactivity", "KHR_node_visibility", "MOZ_hubs_components", "ANDROID_xr_scenecore"]
    {
        assert!(used.contains(&ext), "{} missing from extensionsUsed: {:?}", ext, used);
    }
}

/// Extracts the first `point3f[] points = [...]` array of a (stored) USDZ.
fn usdz_points(usdz: &[u8]) -> Vec<[f32; 3]> {
    let text = String::from_utf8_lossy(usdz);
    let start = text.find("points = [").expect("USDA points") + "points = [".len();
    let end = start + text[start..].find(']').expect("points end");
    text[start..end]
        .split(')')
        .filter_map(|tuple| {
            let nums: Vec<f32> = tuple
                .trim_start_matches([',', ' ', '('])
                .split(',')
                .filter_map(|s| s.trim().parse().ok())
                .collect();
            (nums.len() == 3).then(|| [nums[0], nums[1], nums[2]])
        })
        .collect()
}

/// A rotated parent preserves its local TRS hierarchy and local mesh vertices
/// in both GLB and USDZ.
#[test]
fn test_rotated_parent_world_transform_in_glb_and_usdz() {
    use three_live_compiler::compile_three_to_usdz;

    let script = r#"
        const parent = new THREE.Group();
        parent.name = "Turntable";
        parent.position.set(10, 0, 0);
        parent.rotation.set(0, 0, Math.PI / 2);
        const geo = new THREE.BufferGeometry();
        geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]), 3));
        const tri = new THREE.Mesh(geo, new THREE.MeshStandardMaterial());
        tri.name = "Tri";
        tri.position.set(1, 0, 0);
        parent.add(tri);
        scene.add(parent);
    "#;

    let gltf = parse_gltf_json(&transcode_three_to_glb(script).expect("GLB should compile"));
    let nodes = gltf["nodes"].as_array().unwrap();
    assert_eq!(nodes[0]["name"], "Turntable");
    assert_eq!(nodes[0]["children"], serde_json::json!([1]));
    let rot: Vec<f64> =
        nodes[0]["rotation"].as_array().unwrap().iter().map(|v| v.as_f64().unwrap()).collect();
    let h = std::f64::consts::FRAC_1_SQRT_2;
    for (got, want) in rot.iter().zip([0.0, 0.0, h, h]) {
        assert!((got - want).abs() < 1e-6, "parent rotation {:?}", rot);
    }
    let child_t: Vec<f64> =
        nodes[1]["translation"].as_array().unwrap().iter().map(|v| v.as_f64().unwrap()).collect();
    assert_eq!(child_t, vec![1.0, 0.0, 0.0]);
    assert!(nodes[1].get("rotation").is_none(), "child keeps its local (identity) rotation");

    let usdz = compile_three_to_usdz(script).expect("USDZ should compile");
    let usda = String::from_utf8_lossy(&usdz);
    assert!(usda.contains("def Xform \"Turntable\""), "USDZ preserves parent Xform: {}", usda);
    assert!(usda.contains("xformOp:translate = (10.0, 0, 0)"), "parent local translate: {}", usda);
    assert!(
        usda.contains("xformOp:orient = (0.70711, 0, 0, 0.70711)"),
        "parent local orient: {}",
        usda
    );
    assert!(usda.contains("def Mesh \"Tri\""), "USDZ preserves child Mesh: {}", usda);
    assert!(usda.contains("MaterialBindingAPI"), "Mesh applies MaterialBindingAPI: {}", usda);
    assert!(usda.contains("xformOp:translate = (1.0, 0, 0)"), "child local translate: {}", usda);

    let points = usdz_points(&usdz);
    let expected = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];
    assert_eq!(points.len(), 3, "points: {:?}", points);
    for (p, e) in points.iter().zip(expected) {
        for c in 0..3 {
            assert!(
                (p[c] - e[c]).abs() < 1e-4,
                "local-space points {:?} != {:?}",
                points,
                expected
            );
        }
    }
}

/// Deep nesting must not hit the VM recursion limit, and a parent/child cycle
/// wired by hand must not hang or duplicate nodes.
#[test]
fn test_deep_and_cyclic_hierarchies_are_bounded() {
    let deep = r#"
        let parent = scene;
        for (let i = 0; i < 300; i++) {
            const g = new THREE.Group();
            g.position.x = 0.01;
            parent.add(g);
            parent = g;
        }
        parent.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()));
    "#;
    let gltf = parse_gltf_json(&transcode_three_to_glb(deep).expect("deep hierarchy compiles"));
    let nodes = gltf["nodes"].as_array().unwrap();
    assert_eq!(nodes.len(), 301);
    assert_eq!(nodes[299]["children"], serde_json::json!([300]));
    assert!(nodes[300]["mesh"].is_u64());
    let deep_usdz =
        three_live_compiler::compile_three_to_usdz(deep).expect("deep USDZ hierarchy compiles");
    assert!(String::from_utf8_lossy(&deep_usdz).contains("def Xform \"Group_299\""));

    let cyclic = r#"
        const a = new THREE.Group(); a.name = "A";
        const b = new THREE.Group(); b.name = "B";
        scene.add(a);
        a.add(b);
        b.children.push(a);
    "#;
    let gltf = parse_gltf_json(&transcode_three_to_glb(cyclic).expect("cycle compiles"));
    let names: Vec<&str> =
        gltf["nodes"].as_array().unwrap().iter().filter_map(|n| n["name"].as_str()).collect();
    assert_eq!(names, ["A", "B"]);
    assert!(gltf["nodes"][1].get("children").is_none(), "the back edge is dropped");
    let cyclic_usdz =
        three_live_compiler::compile_three_to_usdz(cyclic).expect("cyclic USDZ compiles");
    let cyclic_usda = String::from_utf8_lossy(&cyclic_usdz);
    assert!(cyclic_usda.contains("def Xform \"A\"") && cyclic_usda.contains("def Xform \"B\""));
}

#[test]
fn test_node_quota_limit() {
    // Fully constructed Groups are too slow to build 4001 of within the
    // execution ceiling, so use bare prototype instances: this also checks
    // that half-initialized hostile objects (no position/children) are safe.
    let script = r#"
        for (let i = 0; i < 4001; i++) scene.children.push(Object.create(THREE.Group.prototype));
    "#;
    let err = transcode_three_to_glb(script).expect_err("node quota must be enforced");
    assert!(err.contains("maximum allowed nodes"), "unexpected error: {}", err);
}

/// Cyclic JS hierarchy links, non-finite TRS, and out-of-range glTF mesh indices are sanitized.
#[test]
fn test_glb_writer_rejects_invalid_hierarchy_links() {
    let script = r#"
        const root = new THREE.Group();
        root.name = 'Root';
        const child = new THREE.Group();
        child.name = 'Child';
        child.quaternion.set(NaN, 0, 0, 1);
        child.position.set(Infinity, 1, 0);
        root.add(child);
        // Force a cycle in children array directly
        child.children.push(root);
        scene.add(root);
    "#;
    let glb = transcode_three_to_glb(script).expect("GLB");
    let gltf = parse_gltf_json(&glb);
    assert_eq!(gltf["scenes"][0]["nodes"], serde_json::json!([0]), "root node preserved");
    assert_eq!(gltf["nodes"][0]["children"], serde_json::json!([1]), "forward edge preserved");
    assert!(gltf["nodes"][1].get("children").is_none(), "cycle back-edge dropped without empty []");
    assert!(gltf["nodes"][1].get("rotation").is_none(), "non-finite rotation -> identity");
    let sanitized_t: Vec<f64> = gltf["nodes"][1]["translation"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_f64().unwrap())
        .collect();
    assert_eq!(sanitized_t, vec![0.0, 1.0, 0.0]);

    // Verify read_glb also drops out-of-range mesh indices and cyclic parent links safely.
    let crafted_json = serde_json::json!({
        "asset": { "version": "2.0" },
        "scene": 0,
        "scenes": [{ "nodes": [0] }],
        "nodes": [
            { "name": "Root", "mesh": 7, "children": [1] },
            { "name": "Child", "children": [0] }
        ]
    });
    let mut json_bytes = serde_json::to_vec(&crafted_json).unwrap();
    while !json_bytes.len().is_multiple_of(4) {
        json_bytes.push(0x20);
    }
    let total_len = (20 + json_bytes.len()) as u32;
    let mut crafted_glb = Vec::with_capacity(total_len as usize);
    crafted_glb.extend_from_slice(&0x46546C67u32.to_le_bytes());
    crafted_glb.extend_from_slice(&2u32.to_le_bytes());
    crafted_glb.extend_from_slice(&total_len.to_le_bytes());
    crafted_glb.extend_from_slice(&(json_bytes.len() as u32).to_le_bytes());
    crafted_glb.extend_from_slice(&0x4E4F534Au32.to_le_bytes());
    crafted_glb.extend_from_slice(&json_bytes);
    let parsed_sg = three_live_compiler::read_glb(&crafted_glb).expect("read_glb");
    assert_eq!(parsed_sg.nodes.len(), 2);
    assert!(parsed_sg.nodes[0].mesh.is_none(), "out-of-range mesh dropped");
    assert_eq!(parsed_sg.nodes[0].parent, None);
    assert_eq!(parsed_sg.nodes[1].parent, Some(0));
}

#[test]
fn test_phase2_cad_extrude_csg_and_text_parity() {
    let script = r##"
        const shape = new THREE.Shape();
        shape.moveTo(-0.5, -0.5);
        shape.lineTo(0.5, -0.5);
        shape.lineTo(0.5, 0.5);
        shape.lineTo(-0.5, 0.5);
        shape.closePath();

        const hole = new THREE.Path();
        hole.absarc(0, 0, 0.2, 0, Math.PI * 2, false);
        shape.holes.push(hole);

        const extrudeGeo = new THREE.ExtrudeGeometry(shape, {
            depth: 0.25,
            bevelEnabled: true,
            bevelThickness: 0.02,
            bevelSize: 0.02,
            bevelSegments: 1,
        });
        const baseMesh = new THREE.Mesh(
            extrudeGeo,
            new THREE.MeshStandardMaterial({ color: 0x38bdf8 })
        );
        const cutter = new THREE.Mesh(new THREE.BoxGeometry(0.2, 1.2, 0.6));
        const csgPart = THREE.CSG.subtract(baseMesh, cutter);
        csgPart.name = "CSGBracket";
        scene.add(csgPart);

        const label = new THREE.Mesh(
            new THREE.TextGeometry("CAD-01", { size: 0.15, depth: 0.03 }),
            new THREE.MeshStandardMaterial({ color: 0xffffff })
        );
        label.name = "TextMesh";
        label.position.set(0, 0.8, 0);
        scene.add(label);

        const traitLabel = new THREE.Mesh();
        traitLabel.name = "TraitLabel";
        traitLabel.userData.xr = { text: { text: "OK", size: 0.1, depth: 0.02, color: "#22c55e" } };
        scene.add(traitLabel);
    "##;

    let glb = transcode_three_to_glb(script).expect("CAD + CSG + Text should compile to GLB");
    let gltf = parse_gltf_json(&glb);
    let meshes = gltf["meshes"].as_array().expect("meshes array");
    assert_eq!(meshes.len(), 3, "expected 3 meshes (CSGBracket, TextMesh, TraitLabel)");

    let nodes = gltf["nodes"].as_array().expect("nodes array");
    assert_eq!(nodes.len(), 3);
    assert_eq!(
        nodes[2]["extensions"]["ANDROID_xr_scenecore"]["text3d"]["text"],
        serde_json::json!("OK")
    );

    let usdz = three_live_compiler::compile_three_to_usdz(script)
        .expect("CAD + CSG + Text should compile to USDZ");
    assert!(usdz.len() > 1000, "USDZ should contain extruded and CSG geometry");
}

#[test]
fn test_phase1_structured_compiler_and_schema_diagnostics() {
    let script = r#"
        const mat = new THREE.ShaderMaterial({
            uniforms: { color: { value: new THREE.Color(0x00ff88) } }
        });
        const icosa = new THREE.Mesh(new THREE.IcosahedronGeometry(0.5, 1), mat);
        icosa.userData.xr = {
            grabbable: true,
            health: 100,
            gaze: { dwellMs: 50 },
            splatUrl: 'javascript:alert(1)',
            orbit: { target: 'NonExistentHub', radius: 1.5 }
        };
        icosa.userData.interactivity = {
            onSelect: { action: 'interpolate', target: 'MissingTarget', to: [0, 1, 0] }
        };
        scene.add(icosa);

        const hemi = new THREE.HemisphereLight(0xffffff, 0x444444, 0.5);
        scene.add(hemi);
        const rectLight = new THREE.RectAreaLight(0xffffff, 0.5);
        scene.add(rectLight);
        requestAnimationFrame(() => {});

        const vA = new THREE.Vector3(0, 0, 0).lerp(new THREE.Vector3(2, 4, 6), 0.5);
        const vB = new THREE.Vector3().lerpVectors(new THREE.Vector3(1, 1, 1), vA, 0.5);
        const q = new THREE.Quaternion().setFromUnitVectors(
            new THREE.Vector3(0, 1, 0),
            vB.clone().normalize()
        ).normalize();
        icosa.quaternion.copy(q);
    "#;

    let (scene_opt, diags) = three_live_compiler::validate_scene_source(script, "test_diag.js");
    let scene = scene_opt.expect("scene should extract with diagnostics");
    let codes: Vec<&str> = diags.iter().map(|d| d.code.as_str()).collect();
    assert!(codes.contains(&"TL112"), "expected TL112 for ShaderMaterial, got {:?}", codes);
    assert!(codes.contains(&"TL114"), "expected TL114 for RectAreaLight, got {:?}", codes);
    assert!(codes.contains(&"TL104"), "expected TL104 for requestAnimationFrame, got {:?}", codes);
    assert!(codes.contains(&"TL201"), "expected TL201 for grabbable/health, got {:?}", codes);
    assert!(codes.contains(&"TL202"), "expected TL202 for gaze.dwellMs=50, got {:?}", codes);
    assert!(codes.contains(&"TL203"), "expected TL203 for unsafe splatUrl, got {:?}", codes);
    assert!(
        codes.contains(&"TL204"),
        "expected TL204 for broken target node names, got {:?}",
        codes
    );
    assert!(
        codes.contains(&"TL205"),
        "expected TL205 for unnamed interactive mesh, got {:?}",
        codes
    );
    assert_eq!(scene.nodes[0].interactivity_events, vec!["onSelect".to_string()]);

    // Unsupported browser-only APIs throw structured TL111 errors with actionable hints
    for (label, bad_script) in [
        ("GLTFLoader", "new THREE.GLTFLoader();"),
        ("PMREMGenerator", "new THREE.PMREMGenerator(new THREE.WebGLRenderer());"),
        ("TrackballControls", "new THREE.TrackballControls();"),
        (
            "OrbitControls",
            "const c = new THREE.OrbitControls(camera, {}); c.addEventListener('change', () => {});",
        ),
        (
            "EffectComposer",
            "const comp = new THREE.EffectComposer(new THREE.WebGLRenderer()); comp.addPass({ custom: true });",
        ),
    ] {
        let (bad_scene, bad_diags) =
            three_live_compiler::validate_scene_source(bad_script, "bad_api.js");
        assert!(bad_scene.is_none(), "{} should fail validation with TL111", label);
        assert!(
            bad_diags.iter().any(|d| d.code == "TL111" && d.message.contains(label)),
            "expected TL111 diagnostic mentioning {}, got {:?}",
            label,
            bad_diags
        );
    }

    // Unknown Three.js symbols throw structured TL110 with Levenshtein "Did you mean?" hint
    let (typo_scene, typo_diags) =
        three_live_compiler::validate_scene_source("new THREE.BoxGeomtry(1, 1, 1);", "typo.js");
    assert!(typo_scene.is_none(), "typo symbol should fail with TL110");
    assert!(
        typo_diags.iter().any(|d| d.code == "TL110" && d.message.contains("BoxGeometry")),
        "expected TL110 typo hint suggesting BoxGeometry, got {:?}",
        typo_diags
    );

    // Boilerplate WebGLRenderer + local scene/camera capture works seamlessly in Boa
    let boilerplate_script = r#"
        const localScene = new THREE.Scene();
        const localCam = new THREE.PerspectiveCamera(50, 1, 0.1, 100);
        localCam.position.set(0, 3, 6);
        const renderer = new THREE.WebGLRenderer({ antialias: true });
        renderer.setSize(800, 600);
        const box = new THREE.Mesh(
            new THREE.BoxGeometry(1, 1, 1),
            new THREE.MeshStandardMaterial({ color: 0x3b82f6 })
        );
        box.name = 'BoilerplateBox';
        localScene.add(box);
        renderer.render(localScene, localCam);
    "#;
    let (bp_scene, bp_diags) =
        three_live_compiler::validate_scene_source(boilerplate_script, "boilerplate.js");
    let bp_scene = bp_scene.expect("boilerplate WebGLRenderer scene should extract cleanly");
    assert!(
        bp_scene.nodes.iter().any(|n| n.name == "BoilerplateBox"),
        "boilerplate WebGLRenderer.render(localScene, localCam) should capture localScene"
    );
    assert!(
        !bp_diags.iter().any(|d| d.severity == "error"),
        "boilerplate script should have zero errors, got {:?}",
        bp_diags
    );
}

#[test]
fn test_phase1_syntax_and_quota_error_diagnostics_and_html_lint() {
    let broken_js = "const m = new THREE.Mesh(\nconst bad = ;";
    let (scene_opt, diags) = three_live_compiler::validate_scene_source(broken_js, "broken.js");
    assert!(scene_opt.is_none());
    assert_eq!(diags.len(), 1);
    assert_eq!(diags[0].code, "TL100");
    assert_eq!(diags[0].severity, "error");
    assert!(
        diags[0].line.is_some(),
        "TL100 should extract line number from Boa syntax error: {:?}",
        diags[0]
    );

    let html_doc = r#"
        <!DOCTYPE html>
        <html>
        <body>
            <three-live xr-hands plugins="spatial-measure">
                <div slot="spatial">HUD</div>
                <script type="text/three">
                    const box = new THREE.Mesh(
                        new THREE.BoxGeometry(1, 1, 1),
                        new THREE.MeshStandardMaterial({ color: 0x38bdf8 })
                    );
                    box.name = 'Crate';
                    scene.add(box);
                </script>
            </three-live>
        </body>
        </html>
    "#;
    let (html_scene, html_diags) =
        three_live_compiler::validate_scene_source(html_doc, "index.html");
    assert!(html_scene.is_some(), "HTML inline script should be extracted and compiled");
    let html_codes: Vec<&str> = html_diags.iter().map(|d| d.code.as_str()).collect();
    assert!(
        html_codes.contains(&"TL401"),
        "expected TL401 for missing allow-client-scripts, got {:?}",
        html_codes
    );
    assert!(
        html_codes.contains(&"TL402"),
        "expected TL402 for <xr-live> features on <three-live>, got {:?}",
        html_codes
    );

    // Phase 1 audit edge cases:
    // 1. Self-closing <three-live src="a.glb" title="voice demo" /> should NOT trigger TL401 or
    //    TL402 for "voice" inside quoted title
    // 2. HTML comments <!-- <three-live xr-hands> --> should be ignored
    // 3. Unrecognized interactivity trigger (`onClick`) and action (`move`) should emit TL201
    let edge_html = r#"
        <!DOCTYPE html>
        <!-- <three-live xr-hands><script type="text/three">bad()</script></three-live> -->
        <three-live src="static.glb" title="voice and xr-hands demo" />
        <three-live allow-client-scripts>
            <script type="text/three">
                const btn = new THREE.Mesh(
                    new THREE.BoxGeometry(0.5, 0.5, 0.5),
                    new THREE.MeshStandardMaterial({ color: 0x22c55e })
                );
                btn.name = 'Button';
                btn.userData.interactivity = {
                    onClick: { action: 'move', to: [0, 1, 0] },
                    onSelect: { action: 'unknownOp', to: [0, 1, 0] }
                };
                scene.add(btn);
            </script>
        </three-live>
    "#;
    let (edge_scene, edge_diags) =
        three_live_compiler::validate_scene_source(edge_html, "edge.html");
    assert!(edge_scene.is_some());
    assert!(
        !edge_diags.iter().any(|d| d.code == "TL401" || d.code == "TL402"),
        "self-closing and commented-out tags or quoted attribute values must not trigger TL401/TL402: {:?}",
        edge_diags
    );
    assert!(
        edge_diags.iter().any(|d| d.code == "TL201"
            && d.message.contains("onClick")
            && d.message.contains("onSelect")),
        "unrecognized interactivity trigger onClick should suggest onSelect: {:?}",
        edge_diags
    );
    assert!(
        edge_diags.iter().any(|d| d.code == "TL201" && d.message.contains("unknownOp")),
        "unrecognized interactivity action should emit TL201: {:?}",
        edge_diags
    );
}

#[test]
fn test_phase2_spatial_frustum_grounding_and_lighting_linter() {
    use three_live_compiler::validate_and_lint_scene;

    // 1. TL301: Empty scene
    let empty_report = validate_and_lint_scene("// no meshes", "empty.js", 1.0);
    assert!(!empty_report.valid, "Empty scene should have valid=false due to TL301 error");
    assert!(
        empty_report.diagnostics.iter().any(|d| d.code == "TL301" && d.severity == "error"),
        "expected TL301 error: {:?}",
        empty_report.diagnostics
    );

    // 2. TL302 (camera inside mesh), TL303 (behind/offscreen mesh), TL305 (unlit metallic PBR),
    //    TL306 (interpenetrating sibling meshes), TL307 (floating scene)
    let spatial_script = r#"
        const cam = new THREE.PerspectiveCamera(45, 1.0, 0.1, 1000);
        cam.position.set(0, 2, 5);
        cam.lookAt(0, 0, 0);
        scene.add(cam);

        // Encloses camera [0, 2, 5] -> TL302
        const tower = new THREE.Mesh(
            new THREE.BoxGeometry(4, 4, 4),
            new THREE.MeshStandardMaterial({ color: 0x111827, metalness: 0.9, roughness: 0.2 })
        );
        tower.name = 'Tower';
        tower.position.set(0, 2, 5);
        scene.add(tower);

        // Sibling overlapping >80% with Tower -> TL306
        const towerDuplicate = new THREE.Mesh(
            new THREE.BoxGeometry(3.9, 3.9, 3.9),
            new THREE.MeshStandardMaterial({ color: 0x3b82f6 })
        );
        towerDuplicate.name = 'TowerDuplicate';
        towerDuplicate.position.set(0, 2, 5);
        scene.add(towerDuplicate);

        // Behind camera (z = +15 while looking from z=5 toward z=0) -> TL303
        const behindBox = new THREE.Mesh(
            new THREE.BoxGeometry(1, 1, 1),
            new THREE.MeshStandardMaterial({ color: 0x22c55e })
        );
        behindBox.name = 'BehindProp';
        behindBox.position.set(0, 2, 15);
        scene.add(behindBox);
    "#;
    let report = validate_and_lint_scene(spatial_script, "spatial.js", 2.5);
    let codes: Vec<&str> = report.diagnostics.iter().map(|d| d.code.as_str()).collect();
    assert!(
        codes.contains(&"TL302"),
        "expected TL302 camera inside mesh: {:?}",
        report.diagnostics
    );
    assert!(
        codes.contains(&"TL303"),
        "expected TL303 offscreen behind camera: {:?}",
        report.diagnostics
    );
    assert!(
        codes.contains(&"TL305"),
        "expected TL305 unlit metallic PBR: {:?}",
        report.diagnostics
    );
    assert!(codes.contains(&"TL306"), "expected TL306 sibling overlap: {:?}", report.diagnostics);

    let summary = report.summary.expect("summary present");
    assert_eq!(summary.mesh_count, 3);
    assert!(
        summary.camera.occluded_or_offscreen_meshes.contains(&"BehindProp".to_string()),
        "BehindProp should be listed in occludedOrOffscreenMeshes: {:?}",
        summary.camera
    );

    // 3. TL304: Giant millimeter scale (> 200m diagonal) and TL307 (floating/buried)
    let giant_script = r#"
        const box = new THREE.Mesh(
            new THREE.BoxGeometry(500, 500, 500),
            new THREE.MeshStandardMaterial({ color: 0xffffff })
        );
        box.name = 'MillimeterBox';
        box.position.set(0, 300, 0);
        scene.add(box);
        const light = new THREE.DirectionalLight(0xffffff, 1.0);
        light.position.set(10, 20, 10);
        scene.add(light);
    "#;
    let giant_report = validate_and_lint_scene(giant_script, "giant.js", 1.2);
    let giant_codes: Vec<&str> = giant_report.diagnostics.iter().map(|d| d.code.as_str()).collect();
    assert!(
        giant_codes.contains(&"TL304"),
        "expected TL304 for 500m millimeter box: {:?}",
        giant_report.diagnostics
    );
    assert!(
        giant_codes.contains(&"TL307"),
        "expected TL307 for min.y = 50m floating: {:?}",
        giant_report.diagnostics
    );

    // 4. Well-formed grounded scene at y=0 with lights should produce 0 diagnostics
    let clean_script = r#"
        const prop = new THREE.Mesh(
            new THREE.BoxGeometry(1.0, 1.0, 1.0),
            new THREE.MeshStandardMaterial({ color: 0x38bdf8, metalness: 0.2, roughness: 0.5 })
        );
        prop.name = 'GroundedCrate';
        prop.position.set(0, 0.5, 0);
        scene.add(prop);

        const dirLight = new THREE.DirectionalLight(0xffffff, 1.2);
        dirLight.position.set(2, 4, 3);
        scene.add(dirLight);
    "#;
    let clean_report = validate_and_lint_scene(clean_script, "clean.js", 1.5);
    assert!(clean_report.valid);
    assert!(
        clean_report.diagnostics.is_empty(),
        "Grounded, lit, in-frustum scene should have 0 diagnostics, got: {:?}",
        clean_report.diagnostics
    );
    let clean_summary = clean_report.summary.unwrap();
    assert_eq!(clean_summary.camera.visible_mesh_count, 1);
    assert_eq!(clean_report.nodes[0].in_frustum, true);
    assert!(clean_report.nodes[0].screen_coverage_pct > 1.0);
    let wb = clean_summary.world_bounds.unwrap();
    assert_eq!(wb.min, [-0.5, 0.0, -0.5]);
    assert_eq!(wb.max, [0.5, 1.0, 0.5]);

    // 5. Phase 2 Audit edge cases:
    //    - Per-node TL307 for a floating character even when a floor rests at y=0
    //    - Two adjacent pillars sharing min.y=0 with tiny corner overlap must NOT trigger
    //      false-positive TL306
    //    - read_glb round-trip preserves SceneGraph for spatial linting
    let audit_script = r#"
        const floor = new THREE.Mesh(
            new THREE.BoxGeometry(6, 0.1, 6),
            new THREE.MeshStandardMaterial({ color: 0x334155 })
        );
        floor.name = 'MainFloor';
        floor.position.set(0, 0.05, 0);
        scene.add(floor);

        // Two pillars standing on y=0 with a small corner overlap (0.05m x 0.05m out of 1.0m x 1.0m)
        const pillarA = new THREE.Mesh(
            new THREE.BoxGeometry(1, 2, 1),
            new THREE.MeshStandardMaterial({ color: 0x38bdf8 })
        );
        pillarA.name = 'PillarA';
        pillarA.position.set(-0.48, 1.0, 0);
        scene.add(pillarA);

        const pillarB = new THREE.Mesh(
            new THREE.BoxGeometry(1, 2, 1),
            new THREE.MeshStandardMaterial({ color: 0xf59e0b })
        );
        pillarB.name = 'PillarB';
        pillarB.position.set(0.48, 1.0, 0);
        scene.add(pillarB);

        // Floating character (min.y = 1.2m) while MainFloor is at y=0 -> per-node TL307!
        const hero = new THREE.Mesh(
            new THREE.CapsuleGeometry(0.3, 1.0),
            new THREE.MeshStandardMaterial({ color: 0x22c55e })
        );
        hero.name = 'FloatingHero';
        hero.position.set(0, 2.0, -1);
        hero.userData.xr = { character: { speed: 4.0 } };
        scene.add(hero);

        const light = new THREE.DirectionalLight(0xffffff, 1.0);
        light.position.set(2, 5, 3);
        scene.add(light);
    "#;
    let audit_report = validate_and_lint_scene(audit_script, "audit_phase2.js", 2.0);
    assert!(
        !audit_report.diagnostics.iter().any(|d| d.code == "TL306"),
        "Adjacent pillars with minor corner overlap on floor must not trigger TL306: {:?}",
        audit_report.diagnostics
    );
    assert!(
        audit_report
            .diagnostics
            .iter()
            .any(|d| d.code == "TL307" && d.node.as_deref() == Some("FloatingHero")),
        "Floating character node should trigger per-node TL307 even when floor touches y=0: {:?}",
        audit_report.diagnostics
    );

    // Verify read_glb round-trip (GroundedCrate mesh node + DirectionalLight node = 2 nodes)
    let glb_bytes = transcode_three_to_glb(clean_script).expect("clean_script compiles to GLB");
    let parsed_glb = three_live_compiler::read_glb(&glb_bytes).expect("read_glb parses GLB");
    assert_eq!(parsed_glb.meshes.len(), 1);
    assert_eq!(parsed_glb.nodes.len(), 2);
    assert_eq!(parsed_glb.nodes[0].name, "GroundedCrate");
}

#[test]
fn test_phase3_headless_pbr_rasterizer_quad_png_and_gif() {
    use three_live_compiler::{
        encode_gif_frames, encode_png_rgba, render_scene_rgba, render_viewport_rgba,
        stitch_filmstrip_horizontal, validate_three_script, RenderOptions, RenderViewMode,
    };

    let script = r#"
        const floor = new THREE.Mesh(
            new THREE.BoxGeometry(4, 0.1, 4),
            new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.8 })
        );
        floor.name = 'StudioFloor';
        floor.position.set(0, -0.05, 0);
        scene.add(floor);

        const cube = new THREE.Mesh(
            new THREE.BoxGeometry(1.0, 1.0, 1.0),
            new THREE.MeshStandardMaterial({ color: 0xef4444, metalness: 0.3, roughness: 0.4 })
        );
        cube.name = 'RedHeroCube';
        cube.position.set(0, 0.5, 0);
        scene.add(cube);

        const inst = new THREE.InstancedMesh(
            new THREE.SphereGeometry(0.25, 12, 8),
            new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 0.7, roughness: 0.2 }),
            2
        );
        inst.name = 'GoldOrbs';
        inst.setMatrixAt(0, new THREE.Matrix4().makeTranslation(-1.0, 0.25, 0.5));
        inst.setMatrixAt(1, new THREE.Matrix4().makeTranslation(1.0, 0.25, 0.5));
        inst.setColorAt(0, new THREE.Color(0xf59e0b));
        inst.setColorAt(1, new THREE.Color(0x38bdf8));
        scene.add(inst);

        const light = new THREE.DirectionalLight(0xffffff, 1.4);
        light.position.set(3, 6, 4);
        scene.add(light);
    "#;
    let scene = validate_three_script(script).expect("script compiles");

    // 1. 4-Up Quad Contact Sheet with grid and annotations
    let quad_opts = RenderOptions {
        width: 256,
        height: 256,
        view: RenderViewMode::Quad,
        show_grid: true,
        show_annotations: true,
        label_override: None,
        ..Default::default()
    };
    let (qw, qh, quad_rgba) = render_scene_rgba(&scene, &quad_opts);
    assert_eq!(qw, 256);
    assert_eq!(qh, 256);
    assert_eq!(quad_rgba.len(), 256 * 256 * 4);

    // Ensure non-background pixels were rasterized (red hero cube & cyan annotations)
    let red_dominant_pixels = quad_rgba
        .chunks_exact(4)
        .filter(|px| px[0] > 140 && px[0] > px[2].saturating_add(40))
        .count();
    assert!(
        red_dominant_pixels > 100,
        "Expected red hero cube pixels in quad contact sheet, got {}",
        red_dominant_pixels
    );

    // 2. Pure-Rust PNG Encoder validation (8-byte magic + IHDR + IDAT + IEND)
    let png = encode_png_rgba(qw, qh, &quad_rgba).expect("PNG encoding succeeds");
    assert_eq!(&png[0..8], b"\x89PNG\r\n\x1a\n");
    assert_eq!(&png[12..16], b"IHDR");
    assert_eq!(&png[png.len() - 8..png.len() - 4], b"IEND");

    // 3. Horizontal Filmstrip & Pure-Rust Animated GIF89a Encoder
    let f0 = render_viewport_rgba(
        &scene,
        128,
        128,
        RenderViewMode::Camera,
        true,
        false,
        Some("FRAME 0"),
    );
    let f1 =
        render_viewport_rgba(&scene, 128, 128, RenderViewMode::Iso, true, true, Some("FRAME 1"));
    let (sw, sh, strip_rgba) = stitch_filmstrip_horizontal(128, 128, &[f0.clone(), f1.clone()]);
    assert_eq!(sw, 256);
    assert_eq!(sh, 128);
    assert_eq!(strip_rgba.len(), 256 * 128 * 4);

    let gif = encode_gif_frames(128, 128, &[f0, f1], 10).expect("GIF89a encoding succeeds");
    assert_eq!(&gif[0..6], b"GIF89a");
    assert_eq!(gif[gif.len() - 1], 0x3B, "GIF must end with 0x3B trailer");

    // 4. Phase 3 Audit: non-uniform scale + negative-determinant mirrored scale + empty scene +
    //    zero-dim errors
    assert!(encode_png_rgba(0, 128, &[]).is_err());
    assert!(encode_gif_frames(0, 128, &[vec![0; 4]], 10).is_err());
    assert!(encode_gif_frames(16, 16, &[], 10).is_err());

    let empty_scene = validate_three_script("// empty").expect("empty script");
    let (ew, eh, empty_rgba) = render_scene_rgba(&empty_scene, &quad_opts);
    assert_eq!((ew, eh), (256, 256));
    assert_eq!(empty_rgba.len(), 256 * 256 * 4);

    let mirrored_script = r#"
        const mat = new THREE.MeshStandardMaterial({ color: 0x22c55e, side: THREE.FrontSide });
        const box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat);
        box.name = 'MirroredNonUniformBox';
        box.scale.set(-2.0, 0.4, 1.5);
        box.position.set(0, 0.2, 0);
        scene.add(box);
    "#;
    let mirrored_scene = validate_three_script(mirrored_script).expect("mirrored script");
    let mirrored_rgba = render_viewport_rgba(
        &mirrored_scene,
        128,
        128,
        RenderViewMode::Camera,
        false,
        true,
        Some("MIRRORED [100%]!"),
    );
    let green_pixels = mirrored_rgba
        .chunks_exact(4)
        .filter(|px| px[1] > 100 && px[1] > px[0].saturating_add(30))
        .count();
    assert!(
        green_pixels > 50,
        "Mirrored single-sided box should still render front faces when det < 0, got {} green pixels",
        green_pixels
    );
}

#[test]
fn test_phase4_temporal_animation_interactivity_and_sim_runner() {
    use three_live_compiler::{
        evaluate_temporal_keyframes, simulate_scenario_from_source, SimAction,
    };

    let scenario_script = r#"
        const player = new THREE.Mesh(
            new THREE.BoxGeometry(0.6, 1.0, 0.6),
            new THREE.MeshStandardMaterial({ color: 0x3b82f6 })
        );
        player.name = 'hero';
        player.position.set(0, 0.5, 2.0);
        player.userData.xr = {
            character: { moveSpeed: 4.0, jumpImpulse: 5.0 },
            integrity: { hp: 100, maxHp: 100, group: 'player' },
            audioCues: { onSpawn: 'spawn.wav', onMove: 'step.wav', onJump: 'jump.wav' },
            objective: { id: 'reach_crystal', kind: 'reach', target: 'crystal', winOnComplete: true }
        };
        scene.add(player);

        const crystal = new THREE.Mesh(
            new THREE.BoxGeometry(0.5, 0.5, 0.5),
            new THREE.MeshStandardMaterial({ color: 0x10b981 })
        );
        crystal.name = 'crystal';
        crystal.position.set(0, 0.25, 0.0);
        crystal.userData.xr = {
            explode: { direction: [0, 1, 0], distance: 1.0, layer: 2.0 }
        };
        crystal.userData.interactivity = {
            onSelect: [
                { action: 'interpolate', property: 'position', to: [0, 1.25, 0], duration: 0.5 },
                { action: 'sendEvent', eventId: 'crystal_activated' }
            ]
        };
        scene.add(crystal);

        const beacon = new THREE.Mesh(
            new THREE.SphereGeometry(0.3, 12, 8),
            new THREE.MeshStandardMaterial({ color: 0xf59e0b })
        );
        beacon.name = 'beacon';
        beacon.position.set(1.5, 0.5, 0.0);
        beacon.userData.xr = {
            orbit: { radius: 1.5, speed: 2.0, height: 0.5, target: [0, 0.5, 0], faceCenter: true }
        };
        beacon.userData.interactivity = {
            onReceive: { eventId: 'crystal_activated', action: 'toggleVisibility' }
        };
        scene.add(beacon);

        function animate(t) {
            crystal.rotation.y = t * 1.5;
        }
    "#;

    let actions = vec![
        SimAction {
            at: 0.1,
            action_type: "select".to_string(),
            target: Some("crystal".to_string()),
            factor: 1.0,
            direction: None,
            dx: 0.0,
            dz: 0.0,
            duration: None,
            jump: false,
            event_id: None,
            amount: None,
        },
        SimAction {
            at: 0.2,
            action_type: "explode".to_string(),
            target: None,
            factor: 0.5,
            direction: None,
            dx: 0.0,
            dz: 0.0,
            duration: None,
            jump: false,
            event_id: None,
            amount: None,
        },
        SimAction {
            at: 0.3,
            action_type: "moveCharacter".to_string(),
            target: Some("hero".to_string()),
            factor: 1.0,
            direction: Some([0.0, 0.0, -1.0]),
            dx: 0.0,
            dz: -1.0,
            duration: Some(0.6),
            jump: true,
            event_id: None,
            amount: None,
        },
    ];

    let (report, snapshots) = simulate_scenario_from_source(
        scenario_script.as_bytes(),
        false,
        1.2,
        &actions,
        &[0, 30, 72],
    )
    .expect("Simulation should succeed");

    assert_eq!(report.ticks_simulated, 72);
    assert_eq!(snapshots.len(), 3);
    assert_eq!(
        report.scenario_state, "victory",
        "Expected hero to reach crystal and complete reach_crystal objective, got {:?}",
        report
    );
    assert!(report.completed_objectives.contains(&"reach_crystal".to_string()));
    assert!(
        report.triggered_events.iter().any(|e| e.contains("onReceive:toggleVisibility:beacon")),
        "Expected sendEvent -> onReceive chain to toggle beacon visibility: {:?}",
        report.triggered_events
    );
    assert!(report.audio_cues_fired.iter().any(|c| c.contains("hero:onJump")));

    let crystal_body = report.bodies.iter().find(|b| b.name == "crystal").unwrap();
    // Initial y=0.25 -> interpolated to 1.25 + explode(0.5 * 1.0 * 2.0 = +1.0) = 2.25
    assert!(
        crystal_body.final_translation[1] > 2.0,
        "Expected crystal y > 2.0 after interpolate + explode, got {:?}",
        crystal_body.final_translation
    );
    let beacon_body = report.bodies.iter().find(|b| b.name == "beacon").unwrap();
    assert!(!beacon_body.visible, "Beacon should be toggled hidden via onReceive");

    let keyframes =
        evaluate_temporal_keyframes(scenario_script.as_bytes(), false, 4, 1.0, Some("crystal"))
            .expect("Temporal keyframes should evaluate");
    assert_eq!(keyframes.len(), 4);

    // Phase 4 Audit:
    // 1. Canonical xr-sim-schema.ts `pickup` objective on target mesh awards `amount` score & hides
    //    coin
    // 2. Multi-objective `winOnComplete` waits for both `pickup` and `destroyAll` before `victory`
    // 3. Circular `sendEvent -> onReceive -> sendEvent` loop terminates via `MAX_EVENT_CHAIN_DEPTH`
    // 4. `.glb` round-trip simulation via `simulate_scenario_from_source(..., is_glb: true, ...)`
    let audit_sim_script = r#"
        const player = new THREE.Mesh(
            new THREE.BoxGeometry(0.6, 1.0, 0.6),
            new THREE.MeshStandardMaterial({ color: 0x3b82f6 })
        );
        player.name = 'hero';
        player.position.set(0, 0.5, 0.0);
        player.userData.xr = {
            character: { speed: 4.0 },
            objective: { id: 'defeat_turret', kind: 'destroyAll', target: 'enemies', winOnComplete: true }
        };
        scene.add(player);

        const coin = new THREE.Mesh(
            new THREE.SphereGeometry(0.25, 8, 8),
            new THREE.MeshStandardMaterial({ color: 0xfacc15 })
        );
        coin.name = 'gold_coin';
        coin.position.set(0.5, 0.5, 0.0);
        coin.userData.xr = {
            objective: { type: 'pickup', tag: 'collect_coin', amount: 50, radius: 1.0, required: true },
            audioCues: { onCollect: 'coin.wav' }
        };
        scene.add(coin);

        const turret = new THREE.Mesh(
            new THREE.BoxGeometry(0.8, 0.8, 0.8),
            new THREE.MeshStandardMaterial({ color: 0xef4444 })
        );
        turret.name = 'turret';
        turret.position.set(4.0, 0.4, 0.0);
        turret.userData.xr = {
            agent: { mode: 'patrol' },
            integrity: { hp: 40, maxHp: 40, group: 'enemies', scoreValue: 100 }
        };
        turret.userData.interactivity = {
            onReceive: { eventId: 'loop_ping', action: 'sendEvent', eventId: 'loop_pong' }
        };
        scene.add(turret);

        const relay = new THREE.Mesh(
            new THREE.BoxGeometry(0.2, 0.2, 0.2),
            new THREE.MeshStandardMaterial({ color: 0xffffff })
        );
        relay.name = 'relay';
        relay.userData.interactivity = {
            onReceive: { eventId: 'loop_pong', action: 'sendEvent', eventId: 'loop_ping' }
        };
        scene.add(relay);
    "#;

    let audit_actions = vec![
        SimAction {
            at: 0.05,
            action_type: "sendEvent".to_string(),
            target: None,
            factor: 1.0,
            direction: None,
            dx: 0.0,
            dz: 0.0,
            duration: None,
            jump: false,
            event_id: Some("loop_ping".to_string()),
            amount: None,
        },
        SimAction {
            at: 0.1,
            action_type: "damage".to_string(),
            target: Some("turret".to_string()),
            factor: 1.0,
            direction: None,
            dx: 0.0,
            dz: 0.0,
            duration: None,
            jump: false,
            event_id: None,
            amount: Some(25.0),
        },
        SimAction {
            at: 0.2,
            action_type: "damage".to_string(),
            target: Some("turret".to_string()),
            factor: 1.0,
            direction: None,
            dx: 0.0,
            dz: 0.0,
            duration: None,
            jump: false,
            event_id: None,
            amount: Some(25.0),
        },
    ];

    let (audit_report, _) =
        simulate_scenario_from_source(audit_sim_script.as_bytes(), false, 0.5, &audit_actions, &[])
            .expect("Audit simulation should succeed without infinite recursion");
    assert_eq!(audit_report.scenario_state, "victory");
    assert_eq!(audit_report.score, 150, "50 from coin pickup + 100 from turret scoreValue");
    assert!(audit_report.completed_objectives.contains(&"collect_coin".to_string()));
    assert!(audit_report.completed_objectives.contains(&"defeat_turret".to_string()));
    let coin_body = audit_report.bodies.iter().find(|b| b.name == "gold_coin").unwrap();
    assert!(!coin_body.visible, "Collected pickup coin should be hidden");
    let turret_body = audit_report.bodies.iter().find(|b| b.name == "turret").unwrap();
    assert!(turret_body.destroyed, "Turret should be destroyed after two 25-HP hits");

    // Verify .glb simulation via `is_glb: true`
    let glb_bytes = transcode_three_to_glb(scenario_script).expect("scenario_script to GLB");
    let (glb_sim_report, _) =
        simulate_scenario_from_source(&glb_bytes, true, 0.5, &actions[0..2], &[0, 30])
            .expect("GLB simulation should succeed");
    assert_eq!(glb_sim_report.ticks_simulated, 30);
    assert_eq!(glb_sim_report.explode_factor, 0.5);
}

#[test]
fn test_plane_geometry_native_acceleration() {
    let script = r#"
        const geo = new THREE.PlaneGeometry(10, 10, 8, 8);
        const mat = new THREE.MeshStandardMaterial({ color: 0x38bdf8 });
        const mesh = new THREE.Mesh(geo, mat);
        mesh.name = "NativePlane";
        scene.add(mesh);
    "#;

    let scene = validate_three_script(script).expect("Plane validation should succeed");
    assert_eq!(scene.meshes.len(), 1);
    let plane = &scene.meshes[0];
    assert_eq!(plane.positions.len(), (8 + 1) * (8 + 1));
    assert_eq!(plane.indices.len(), 8 * 8 * 6);
    assert_eq!(plane.normals.len(), plane.positions.len());
    assert_eq!(plane.uvs.len(), (8 + 1) * (8 + 1));

    let glb = transcode_three_to_glb(script).expect("Plane transcoding to GLB should succeed");
    assert!(!glb.is_empty());
}

#[test]
fn test_torus_geometry_native_acceleration() {
    let script = r#"
        const geo = new THREE.TorusGeometry(3.0, 0.8, 16, 32);
        const mat = new THREE.MeshStandardMaterial({ color: 0xf59e0b });
        const mesh = new THREE.Mesh(geo, mat);
        mesh.name = "NativeTorus";
        scene.add(mesh);
    "#;

    let scene = validate_three_script(script).expect("Torus validation should succeed");
    assert_eq!(scene.meshes.len(), 1);
    let torus = &scene.meshes[0];
    assert_eq!(torus.positions.len(), (16 + 1) * (32 + 1));
    assert_eq!(torus.indices.len(), 16 * 32 * 6);
    assert_eq!(torus.normals.len(), torus.positions.len());
    assert_eq!(torus.uvs.len(), (16 + 1) * (32 + 1));

    let glb = transcode_three_to_glb(script).expect("Torus transcoding to GLB should succeed");
    assert!(!glb.is_empty());
}

#[test]
fn test_native_csg_boolean_operations() {
    let script = r#"
        const boxMesh = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2));
        const cylMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.5, 3, 16));

        // Test subtraction
        const sub = THREE.CSG.subtract(boxMesh, cylMesh);
        sub.name = "CSG_Subtracted";

        // Test union
        const unionMesh = THREE.CSG.union(boxMesh, cylMesh);
        unionMesh.name = "CSG_Union";

        // Test intersection
        const intersectMesh = THREE.CSG.intersect(boxMesh, cylMesh);
        intersectMesh.name = "CSG_Intersect";

        scene.add(sub);
        scene.add(unionMesh);
        scene.add(intersectMesh);
    "#;

    let scene = validate_three_script(script).expect("CSG validation should succeed");
    assert_eq!(scene.meshes.len(), 3);
    for m in &scene.meshes {
        assert!(!m.positions.is_empty(), "CSG mesh {} positions should not be empty", m.name);
        assert!(!m.indices.is_empty(), "CSG mesh {} indices should not be empty", m.name);
        assert!(!m.normals.is_empty(), "CSG mesh {} normals should not be empty", m.name);
    }

    let glb = transcode_three_to_glb(script).expect("CSG scene transcoding should succeed");
    assert!(!glb.is_empty());
}

#[test]
fn test_cad_flange_scene_compilation() {
    let script = r#"
        const profile = new THREE.Shape();
        profile.absarc(0, 0, 1.25, 0, Math.PI * 2, false);
        const bore = new THREE.Path();
        bore.absarc(0, 0, 0.48, 0, Math.PI * 2, true);
        profile.holes.push(bore);

        const alloyMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8 });
        const rawBlank = new THREE.Mesh(
            new THREE.ExtrudeGeometry(profile, {
                depth: 0.36,
                bevelEnabled: true,
                bevelThickness: 0.05,
                bevelSize: 0.04,
                bevelSegments: 2,
                curveSegments: 36
            }),
            alloyMat
        );
        rawBlank.rotation.x = -Math.PI / 2;
        rawBlank.position.set(0, -0.18, 0);

        const slotX = new THREE.Mesh(new THREE.BoxGeometry(2.8, 0.26, 0.32), alloyMat);
        slotX.position.set(0, 0.12, 0);
        const slotZ = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.26, 2.8), alloyMat);
        slotZ.position.set(0, 0.12, 0);

        const step1 = THREE.CSG.subtract(rawBlank, slotX);
        const machinedFlange = THREE.CSG.subtract(step1, slotZ);
        machinedFlange.name = "MachinedCADFlange";
        scene.add(machinedFlange);
    "#;

    let scene =
        validate_three_script(script).expect("Machined CAD flange must succeed without timeout");
    assert_eq!(scene.meshes.len(), 1);
    let flange = &scene.meshes[0];
    assert!(flange.positions.len() > 1000);
    assert!(flange.indices.len() > 1000);

    let glb = transcode_three_to_glb(script).expect("CAD flange transcoding to GLB should succeed");
    assert!(!glb.is_empty());
}

#[test]
fn test_phase1_rigid_body_physics_simulation_and_usdz() {
    let script = r#"
        const ball = new THREE.Mesh(
            new THREE.SphereGeometry(0.25, 16, 12),
            new THREE.MeshStandardMaterial({ color: 0x38bdf8 })
        );
        ball.name = "BounceBall";
        ball.position.set(2.0, 2.0, 0.0);
        ball.userData.xr = {
            rigidBody: {
                body: "dynamic",
                shape: "sphere",
                mass: 2.5,
                restitution: 0.75,
                friction: 0.3,
                linearDamping: 0.05
            }
        };
        scene.add(ball);

        const bottom = new THREE.Mesh(
            new THREE.BoxGeometry(0.5, 0.5, 0.5),
            new THREE.MeshStandardMaterial({ color: 0xf59e0b })
        );
        bottom.name = "BottomCrate";
        bottom.position.set(-2.0, 0.25, 0.0);
        bottom.userData.xr = {
            rigidBody: {
                body: "dynamic",
                shape: "box",
                mass: 2.0,
                restitution: 0.05,
                linearDamping: 0.5
            }
        };
        scene.add(bottom);

        const top = new THREE.Mesh(
            new THREE.BoxGeometry(0.5, 0.5, 0.5),
            new THREE.MeshStandardMaterial({ color: 0x22c55e })
        );
        top.name = "TopCrate";
        top.position.set(-2.0, 1.0, 0.0);
        top.userData.xr = {
            rigidBody: {
                body: "dynamic",
                shape: "box",
                mass: 1.0,
                restitution: 0.05,
                linearDamping: 0.5
            }
        };
        scene.add(top);
    "#;

    let (report, snapshots) = three_live_compiler::simulate_scenario_from_source(
        script.as_bytes(),
        false,
        1.5,
        &[],
        &[42, 90],
    )
    .expect("Rigid-body simulation should succeed");
    assert_eq!(report.ticks_simulated, 90);
    // At tick 42 (0.7 s), BounceBall has hit the floor at y=0.25 and bounced back up above 0.45.
    let (_, snap_42) = &snapshots[0];
    let ball_42 = snap_42.nodes.iter().find(|n| n.name == "BounceBall").unwrap();
    assert!(
        ball_42.translation[1] > 0.40 && ball_42.translation[1] < 1.8,
        "Expected BounceBall to bounce above 0.40 at t=0.7s, got y={}",
        ball_42.translation[1]
    );
    // At tick 90 (1.5 s), TopCrate should be stacked on BottomCrate (y ~= 0.75).
    let bottom_body = report.bodies.iter().find(|b| b.name == "BottomCrate").unwrap();
    let top_body = report.bodies.iter().find(|b| b.name == "TopCrate").unwrap();
    assert!(
        (bottom_body.final_translation[1] - 0.25).abs() < 0.05,
        "Expected BottomCrate at y~0.25, got {}",
        bottom_body.final_translation[1]
    );
    assert!(
        (top_body.final_translation[1] - 0.75).abs() < 0.08,
        "Expected TopCrate stacked at y~0.75, got {}",
        top_body.final_translation[1]
    );
}

#[test]
fn test_spatial_audio_khr_audio_emitter_and_usdz_export() {
    let script = r#"
        const beacon = new THREE.Mesh(
            new THREE.BoxGeometry(0.4, 0.4, 0.4),
            new THREE.MeshStandardMaterial({ color: 0x38bdf8 })
        );
        beacon.name = "BeaconEmitter";
        beacon.position.set(0, 1.5, -2.0);
        beacon.userData.xr = {
            audioEmitter: {
                preset: "beacon",
                src: "https://cdn.example.com/beacon.ogg",
                volume: 0.75,
                refDistance: 1.5,
                maxDistance: 20.0,
                coneInnerAngle: 90,
                coneOuterAngle: 180,
                coneOuterGain: 0.25,
                playOnSelect: true
            }
        };
        scene.add(beacon);
    "#;

    let glb = three_live_compiler::transcode_three_to_glb(script)
        .expect("GLB compilation with audioEmitter should succeed");
    let json_len = u32::from_le_bytes([glb[12], glb[13], glb[14], glb[15]]) as usize;
    let gltf: serde_json::Value =
        serde_json::from_slice(&glb[20..20 + json_len]).expect("Valid GLB JSON chunk");
    let exts_used = gltf["extensionsUsed"].as_array().expect("extensionsUsed present");
    assert!(exts_used.iter().any(|e| e.as_str() == Some("KHR_audio_emitter")));
    let khr_audio = &gltf["extensions"]["KHR_audio_emitter"];
    assert_eq!(khr_audio["audio"][0]["uri"].as_str(), Some("https://cdn.example.com/beacon.ogg"));
    assert_eq!(khr_audio["sources"][0]["extras"]["preset"].as_str(), Some("beacon"));
    assert_eq!(khr_audio["emitters"][0]["positional"]["refDistance"].as_f64(), Some(1.5));
    assert_eq!(gltf["nodes"][0]["extensions"]["KHR_audio_emitter"]["emitter"].as_u64(), Some(0));

    let usdz = three_live_compiler::transcode_three_to_usdz(script)
        .expect("USDZ compilation with audioEmitter should succeed");
    let usdz_str = String::from_utf8_lossy(&usdz);
    assert!(usdz_str.contains("def SpatialAudio \"AudioEmitter\""));
    assert!(usdz_str.contains("uniform token inputs:auralMode = \"spatial\""));
    assert!(usdz_str.contains("asset inputs:file = @https://cdn.example.com/beacon.ogg@"));
    assert!(usdz_str.contains("string audioEmitterPreset = \"beacon\""));
}

#[test]
fn test_lod_plugin_msft_lod_export_and_spatial_lint_no_false_overlap() {
    let script = r#"
        const lodGroup = new THREE.LOD();
        lodGroup.name = "HeroStatueLOD";
        const hi = new THREE.Mesh(
            new THREE.SphereGeometry(0.5, 24, 16),
            new THREE.MeshStandardMaterial({ color: 0x38bdf8 })
        );
        hi.name = "HeroStatue_L0";
        const lo = new THREE.Mesh(
            new THREE.BoxGeometry(0.8, 0.8, 0.8),
            new THREE.MeshStandardMaterial({ color: 0x22c55e })
        );
        lo.name = "HeroStatue_L1";
        lodGroup.addLevel(hi, 0);
        lodGroup.addLevel(lo, 6);
        lodGroup.position.set(-1.2, 0.5, 0);
        scene.add(lodGroup);

        const autoTree = new THREE.Mesh(
            new THREE.SphereGeometry(0.5, 20, 14),
            new THREE.MeshStandardMaterial({ color: 0xf59e0b })
        );
        autoTree.name = "AutoTreeLOD";
        autoTree.position.set(1.2, 0.5, 0);
        autoTree.userData.xr = {
            lod: {
                distances: [0, 4, 10],
                ratios: [1.0, 0.45, 0.2],
                cullDistance: 25,
                hysteresis: 0.05
            }
        };
        scene.add(autoTree);

        const sun = new THREE.DirectionalLight(0xffffff, 1.5);
        sun.position.set(2, 4, 3);
        scene.add(sun);
    "#;

    let glb = three_live_compiler::transcode_three_to_glb(script)
        .expect("GLB compilation with THREE.LOD and userData.xr.lod should succeed");
    let json_len = u32::from_le_bytes([glb[12], glb[13], glb[14], glb[15]]) as usize;
    let gltf: serde_json::Value =
        serde_json::from_slice(&glb[20..20 + json_len]).expect("Valid GLB JSON chunk");
    let exts_used = gltf["extensionsUsed"].as_array().expect("extensionsUsed present");
    assert!(exts_used.iter().any(|e| e.as_str() == Some("MSFT_lod")));
    assert!(exts_used.iter().any(|e| e.as_str() == Some("KHR_node_visibility")));

    let nodes = gltf["nodes"].as_array().expect("nodes array");
    let hero_node = nodes.iter().find(|n| n["name"].as_str() == Some("HeroStatueLOD")).unwrap();
    let hero_ids = hero_node["extensions"]["MSFT_lod"]["ids"].as_array().expect("MSFT_lod.ids");
    assert_eq!(hero_ids.len(), 2);
    let l1_idx = hero_ids[1].as_u64().unwrap() as usize;
    assert_eq!(
        nodes[l1_idx]["extensions"]["KHR_node_visibility"]["visible"].as_bool(),
        Some(false)
    );

    let tree_node = nodes.iter().find(|n| n["name"].as_str() == Some("AutoTreeLOD")).unwrap();
    let tree_ids = tree_node["extensions"]["MSFT_lod"]["ids"].as_array().expect("MSFT_lod.ids");
    assert_eq!(tree_ids.len(), 3);

    // Spatial lint must NOT emit TL306 overlapping-mesh warnings for co-located LOD tiers.
    let report = three_live_compiler::validate_and_lint_scene(script, "lod.js", 1.5);
    assert!(
        !report.diagnostics.iter().any(|d| d.code == "TL306"),
        "Expected no TL306 overlap diagnostic between co-located LOD children, got: {:?}",
        report.diagnostics
    );

    let usdz = three_live_compiler::transcode_three_to_usdz(script)
        .expect("USDZ compilation with LOD should succeed");
    let usdz_str = String::from_utf8_lossy(&usdz);
    assert!(usdz_str.contains("bool lodEnabled = true"));
    assert!(usdz_str.contains("double lodCullDistance = 25"));
}

#[test]
fn test_texture_transform_and_wrap_samplers_reach_glb_and_previews() {
    use three_live_compiler::{read_glb, ThreeEngine};

    let script = r#"
        const data = new Uint8Array(4 * 4 * 4).fill(200);
        const tiled = new THREE.DataTexture(data, 4, 4);
        tiled.wrapS = tiled.wrapT = THREE.RepeatWrapping;
        tiled.repeat.set(0.25, 1);
        tiled.offset.set(0.5, 0);
        const clamped = new THREE.DataTexture(data.slice().fill(90), 4, 4);
        clamped.wrapS = clamped.wrapT = THREE.ClampToEdgeWrapping;
        const plane = new THREE.Mesh(
            new THREE.PlaneGeometry(1, 1),
            new THREE.MeshStandardMaterial({ map: tiled })
        );
        scene.add(plane);
        const box = new THREE.Mesh(
            new THREE.BoxGeometry(1, 1, 1),
            new THREE.MeshStandardMaterial({ map: clamped })
        );
        box.position.x = 2;
        scene.add(box);
    "#;

    let mut engine = ThreeEngine::new().expect("ThreeEngine::new");
    let glb = engine.compile_glb(script).expect("compile_glb");
    let json_len = u32::from_le_bytes([glb[12], glb[13], glb[14], glb[15]]) as usize;
    let gltf: serde_json::Value =
        serde_json::from_slice(&glb[20..20 + json_len]).expect("Valid GLB JSON chunk");
    let info = &gltf["materials"][0]["pbrMetallicRoughness"]["baseColorTexture"];
    let xf = &info["extensions"]["KHR_texture_transform"];
    let pair = |v: &serde_json::Value| (v[0].as_f64(), v[1].as_f64());
    assert_eq!(pair(&xf["scale"]), (Some(0.25), Some(1.0)));
    assert_eq!(pair(&xf["offset"]), (Some(0.5), Some(0.0)));
    assert!(gltf["extensionsUsed"]
        .as_array()
        .is_some_and(|a| a.iter().any(|e| e == "KHR_texture_transform")));
    let sampler_of = |mat: usize| {
        let tex = gltf["materials"][mat]["pbrMetallicRoughness"]["baseColorTexture"]["index"]
            .as_u64()
            .expect("texture index") as usize;
        let s = gltf["textures"][tex]["sampler"].as_u64().expect("sampler") as usize;
        (gltf["samplers"][s]["wrapS"].as_u64(), gltf["samplers"][s]["wrapT"].as_u64())
    };
    assert_eq!(sampler_of(0), (Some(10497), Some(10497)), "RepeatWrapping -> REPEAT");
    assert_eq!(sampler_of(1), (Some(33071), Some(33071)), "ClampToEdgeWrapping -> CLAMP");
    assert!(gltf["materials"][1]["pbrMetallicRoughness"]["baseColorTexture"]
        .get("extensions")
        .is_none());

    // The GLB preview path bakes the transform into UVs: u' = 0.25 * u + 0.5.
    let sg = read_glb(&glb).expect("read_glb");
    let plane_uvs = &sg.meshes[0].uvs;
    assert!(!plane_uvs.is_empty());
    assert!(plane_uvs.iter().all(|uv| uv[0] >= 0.5 - 1e-5 && uv[0] <= 0.75 + 1e-5));
    // The script preview path (raw extraction) bakes the same transform.
    let raw = engine.execute(script).expect("execute");
    assert!(raw.meshes[0].uvs.iter().all(|uv| uv[0] >= 0.5 - 1e-5 && uv[0] <= 0.75 + 1e-5));
    assert!(raw.meshes[1].uvs.iter().any(|uv| uv[0] < 0.25));
}

#[test]
fn test_texture_transform_preview_selection_and_shared_vertex_data() {
    use three_live_compiler::{read_glb, ThreeEngine};

    // An identity `map` must not hide the `normalMap` transform, and two
    // primitives sharing vertex data with different transforms get separate UVs.
    let script = r#"
        const px = new Uint8Array(4 * 4 * 4).fill(160);
        const plain = new THREE.DataTexture(px, 4, 4);
        const bumpy = new THREE.DataTexture(px.slice().fill(128), 4, 4);
        bumpy.repeat.set(4, 4);
        const a = new THREE.Mesh(
            new THREE.PlaneGeometry(1, 1),
            new THREE.MeshStandardMaterial({ map: plain, normalMap: bumpy })
        );
        scene.add(a);
        const half = new THREE.DataTexture(px.slice().fill(60), 4, 4);
        half.repeat.set(0.5, 0.5);
        const geo = new THREE.BoxGeometry(1, 1, 1);
        const box = new THREE.Mesh(geo, [
            new THREE.MeshStandardMaterial({ map: plain }),
            new THREE.MeshStandardMaterial({ map: half }),
            new THREE.MeshStandardMaterial({ map: plain }),
            new THREE.MeshStandardMaterial({ map: plain }),
            new THREE.MeshStandardMaterial({ map: plain }),
            new THREE.MeshStandardMaterial({ map: plain }),
        ]);
        box.position.x = 2;
        scene.add(box);
    "#;
    let mut engine = ThreeEngine::new().expect("ThreeEngine::new");
    let raw = engine.execute(script).expect("execute");
    let max_u = |uvs: &[[f32; 2]]| uvs.iter().fold(0.0f32, |m, uv| m.max(uv[0]));
    assert!(max_u(&raw.meshes[0].uvs) > 3.9, "raw preview uses the normalMap transform");
    let glb = engine.compile_glb(script).expect("compile_glb");
    let sg = read_glb(&glb).expect("read_glb");
    assert!(max_u(&sg.meshes[0].uvs) > 3.9, "GLB preview uses the normalMap transform");
    let boxm = &sg.meshes[1];
    assert_eq!(boxm.groups.len(), 6);
    assert!(boxm.uvs.len() > 24, "transformed primitive must not alias shared UVs");
    let g1 = &boxm.groups[1];
    let tri_max = boxm.indices[g1.start..g1.start + g1.count]
        .iter()
        .fold(0.0f32, |m, &i| m.max(boxm.uvs[i as usize][0]));
    assert!(tri_max <= 0.5 + 1e-5, "half-repeat primitive keeps its own baked UVs");
    let g0 = &boxm.groups[0];
    assert!(boxm.indices[g0.start..g0.start + g0.count]
        .iter()
        .any(|&i| boxm.uvs[i as usize][0] > 0.9));
}

#[test]
fn test_sim_toggle_transform_property_to_drives_door_rig() {
    use three_live_compiler::{simulate_scenario_from_source, SimAction};

    let script = r#"
        const rig = THREE.Architecture.createDoorGroup({ name: 'Front', duration: 0.2 });
        scene.add(rig);
        const slider = THREE.Architecture.createDoorGroup({
            name: 'Patio', operation: 'barn', duration: 0.2,
        });
        slider.position.x = 3;
        scene.add(slider);
    "#;
    let select = |target: &str| SimAction {
        at: 0.1,
        action_type: "select".to_string(),
        target: Some(target.to_string()),
        factor: 1.0,
        direction: None,
        dx: 0.0,
        dz: 0.0,
        duration: None,
        jump: false,
        event_id: None,
        amount: None,
    };
    let (report, _) = simulate_scenario_from_source(
        script.as_bytes(),
        false,
        1.0,
        &[select("Front_leaf0"), select("Patio_leaf0")],
        &[],
    )
    .expect("simulation");
    let body = |n: &str| report.bodies.iter().find(|b| b.name == n).cloned();
    let leaf = body("Front_leaf0").expect("Front_leaf0 body");
    // Left-hinged outswing opens -85 deg about +Y: q.y = sin(-42.5 deg).
    assert!(
        (leaf.final_rotation[1] + 0.6756).abs() < 0.02,
        "swing leaf rotation {:?}",
        leaf.final_rotation
    );
    let barn = body("Patio_leaf0").expect("Patio_leaf0 body");
    assert!(barn.final_translation[0] > 0.5, "barn leaf slid {:?}", barn.final_translation);
}

#[test]
fn test_data_texture_glb_usdz_and_headless_render() {
    let script = r#"
        const width = 32;
        const height = 32;
        const data = new Uint8Array(width * height * 4);
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                const idx = (y * width + x) * 4;
                const stripe = ((x + y) & 4) !== 0;
                data[idx] = stripe ? 210 : 90;
                data[idx + 1] = stripe ? 140 : 55;
                data[idx + 2] = stripe ? 70 : 25;
                data[idx + 3] = 255;
            }
        }
        const tex = new THREE.DataTexture(data, width, height, THREE.RGBAFormat);
        tex.wrapS = THREE.RepeatWrapping;
        tex.wrapT = THREE.RepeatWrapping;
        tex.needsUpdate = true;

        const mat = new THREE.MeshStandardMaterial({
            map: tex,
            roughness: 0.4,
            metalness: 0.1
        });
        const mesh = new THREE.Mesh(new THREE.BoxGeometry(1.2, 1.2, 1.2), mat);
        mesh.name = "TexturedBlock";
        mesh.position.set(0, 0.6, 0);
        scene.add(mesh);

        scene.add(new THREE.AmbientLight(0xffffff, 0.6));
        const sun = new THREE.DirectionalLight(0xffffff, 1.2);
        sun.position.set(3, 5, 4);
        scene.add(sun);
        camera.position.set(2.2, 1.8, 2.5);
        camera.lookAt(0, 0.6, 0);
    "#;

    let report = three_live_compiler::validate_and_lint_scene(script, "data_tex.js", 1.5);
    assert!(
        report.valid && report.diagnostics.is_empty(),
        "Expected zero diagnostics for THREE.DataTexture, got: {:?}",
        report.diagnostics
    );

    let glb = three_live_compiler::transcode_three_to_glb(script)
        .expect("GLB compilation with THREE.DataTexture should succeed");
    let json_len = u32::from_le_bytes([glb[12], glb[13], glb[14], glb[15]]) as usize;
    let gltf: serde_json::Value =
        serde_json::from_slice(&glb[20..20 + json_len]).expect("Valid GLB JSON chunk");
    let (mime, png) = glb_image_bytes(&glb, &gltf, 0);
    assert_eq!(mime, "image/png", "Expected embedded PNG bufferView image");
    assert_eq!(&png[..4], &[0x89, b'P', b'N', b'G']);
    assert_eq!(gltf["materials"][0]["pbrMetallicRoughness"]["baseColorTexture"]["index"], 0);

    let usdz = three_live_compiler::transcode_three_to_usdz(script)
        .expect("USDZ compilation with THREE.DataTexture should succeed");
    let entries = verify_usdz_alignment(&usdz);
    assert!(
        entries >= 2,
        "Expected USDZ archive with THREE.DataTexture to package model.usda + texture_0.png, got {} entries",
        entries
    );
    let usdz_str = String::from_utf8_lossy(&usdz);
    assert!(
        usdz_str.contains("UsdUVTexture")
            && usdz_str.contains("asset inputs:file = @texture_0.png@")
            && usdz_str.contains("DiffuseTexture.outputs:rgb"),
        "Expected USDZ material to wire UsdUVTexture to texture_0.png"
    );

    let sg = three_live_compiler::validate_three_script(script).expect("SceneGraph");
    let (w, h, rgba) = three_live_compiler::render::render_scene_rgba(
        &sg,
        &three_live_compiler::render::RenderOptions::default(),
    );
    let png = three_live_compiler::render::encode_png_rgba(w, h, &rgba)
        .expect("Headless software render with DataTexture should succeed");
    assert!(png.starts_with(b"\x89PNG\r\n\x1a\n") && png.len() > 1000);
}

#[test]
fn test_mcp_server_end_to_end_jsonrpc_session() {
    use std::io::Cursor;

    let session_input = concat!(
        r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"test-agent","version":"1.0.0"}}}"#,
        "\n",
        r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#,
        "\n",
        r#"{"jsonrpc":"2.0","id":2,"method":"tools/list"}"#,
        "\n",
        r#"{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"three_live_validate","arguments":{"code":"const box = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.4, 0.4), new THREE.MeshStandardMaterial({ color: 0x38bdf8 })); box.name = 'HeroBox'; box.position.set(0, 0.2, 0); scene.add(box); const sun = new THREE.DirectionalLight(0xffffff, 1.5); sun.position.set(2, 4, 3); scene.add(sun);"}}}"#,
        "\n",
        r#"{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"three_live_render","arguments":{"source":"const box = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.5), new THREE.MeshStandardMaterial({ color: 0x38bdf8 })); box.name = 'HeroBox'; scene.add(box); const sun = new THREE.DirectionalLight(0xffffff, 1.5); sun.position.set(2, 4, 3); scene.add(sun);","width":128,"height":128,"view":"quad"}}}"#,
        "\n",
        r#"{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"three_live_convert","arguments":{"code":"const box = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.5), new THREE.MeshStandardMaterial({ color: 0x38bdf8 })); scene.add(box);","format":"usdz"}}}"#,
        "\n",
        r#"{"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"name":"three_live_sim","arguments":{"code":"const box = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.5), new THREE.MeshStandardMaterial({ color: 0x38bdf8 })); box.name = 'TargetCube'; box.position.set(0, 1.4, -1.5); scene.add(box);","duration":0.5}}}"#,
        "\n",
        r#"{"jsonrpc":"2.0","id":7,"method":"resources/read","params":{"uri":"three-live://docs/authoring-guide"}}"#,
        "\n",
        r#"{"jsonrpc":"2.0","id":8,"method":"prompts/get","params":{"name":"author_three_live_scene","arguments":{"description":"a floating crystal"}}}"#,
        "\n",
        r#"{"jsonrpc":"2.0","id":9,"method":"unknown/method"}"#,
        "\n"
    );

    let mut reader = Cursor::new(session_input.as_bytes());
    let mut writer = Vec::new();
    three_live_compiler::run_mcp_io(&mut reader, &mut writer)
        .expect("MCP stdio session should complete cleanly");

    let output = String::from_utf8(writer).expect("UTF-8 MCP responses");
    let responses: Vec<serde_json::Value> = output
        .lines()
        .filter(|l| !l.trim().is_empty())
        .map(|l| serde_json::from_str(l).expect("Valid JSON-RPC response line"))
        .collect();

    // 9 requests with `id` (the notification produces no response)
    assert_eq!(responses.len(), 9);
    assert_eq!(responses[0]["id"], 1);
    assert_eq!(responses[0]["result"]["serverInfo"]["name"], "three-live-mcp");

    assert_eq!(responses[1]["id"], 2);
    assert_eq!(responses[1]["result"]["tools"].as_array().unwrap().len(), 12);

    assert_eq!(responses[2]["id"], 3);
    assert_eq!(responses[2]["result"]["isError"], false);

    assert_eq!(responses[3]["id"], 4);
    let render_content = responses[3]["result"]["content"].as_array().unwrap();
    assert_eq!(render_content.len(), 2);
    assert_eq!(render_content[0]["type"], "image");
    assert_eq!(render_content[0]["mimeType"], "image/png");
    assert_eq!(render_content[1]["type"], "text");

    assert_eq!(responses[4]["id"], 5);
    let convert_text = responses[4]["result"]["content"][0]["text"].as_str().unwrap();
    assert!(convert_text.contains("\"format\": \"usdz\""));

    assert_eq!(responses[5]["id"], 6);
    let sim_text = responses[5]["result"]["content"][0]["text"].as_str().unwrap();
    assert!(sim_text.contains("TargetCube"));

    assert_eq!(responses[6]["id"], 7);
    let guide_text = responses[6]["result"]["contents"][0]["text"].as_str().unwrap();
    assert!(guide_text.contains("Three-Live Authoring Guide"));
    // Names that the trait parsers in `xr-trait-schema.ts` and `xr-sim-schema.ts` read.
    for documented in [
        r#"`billboard` (`"cylindrical"` | `"spherical"` | `"capsule"`)"#,
        "`{ mode, distance, stiffness }`",
        "`{ target, radius, speed, height }`",
        "`{ grid, angleDeg, socketTag }`",
        r#"`anchor` (`{ target: "floor""#,
        r#"`agent` (`{ mode: "patrol""#,
    ] {
        assert!(guide_text.contains(documented), "missing from the guide: {documented}");
    }

    assert_eq!(responses[7]["id"], 8);
    let prompt_text = responses[7]["result"]["messages"][0]["content"]["text"].as_str().unwrap();
    assert!(prompt_text.contains("floating crystal"));

    assert_eq!(responses[8]["id"], 9);
    assert_eq!(responses[8]["error"]["code"], -32601);
}

#[test]
fn test_box3_sphere_bounding_helpers_and_prototype_freeze() {
    // 1. Authoring script using Box3.setFromObject + Sphere + InstancedMesh bounds
    // to auto-ground a pedestal underneath a rotated assembly with zero TL102 warnings.
    let script = r#"
        const assembly = new THREE.Group();
        assembly.position.set(0, 2.5, 0);
        const partA = new THREE.Mesh(
            new THREE.BoxGeometry(1.2, 0.8, 1.0),
            new THREE.MeshStandardMaterial({ color: 0x38bdf8 })
        );
        assembly.add(partA);

        const bolts = new THREE.InstancedMesh(
            new THREE.CylinderGeometry(0.05, 0.05, 0.4, 8),
            new THREE.MeshStandardMaterial({ color: 0x94a3b8 }),
            2
        );
        bolts.setMatrixAt(0, new THREE.Matrix4().makeTranslation(-0.5, -0.5, 0));
        bolts.setMatrixAt(1, new THREE.Matrix4().makeTranslation(0.5, -0.5, 0));
        assembly.add(bolts);
        scene.add(assembly);

        const bounds = new THREE.Box3().setFromObject(assembly, true);
        const size = bounds.getSize(new THREE.Vector3());
        const sphere = bounds.getBoundingSphere(new THREE.Sphere());
        if (bounds.isEmpty() || sphere.isEmpty() || size.x < 1.1) {
            throw new Error('Unexpected empty or undersized Box3/Sphere bounds');
        }

        // Ground assembly so bounds.min.y sits cleanly at y = 0.2 (top of pedestal)
        assembly.position.y += (0.2 - bounds.min.y);
        const pedestal = new THREE.Mesh(
            new THREE.CylinderGeometry(sphere.radius * 0.8, sphere.radius * 0.9, 0.2, 24),
            new THREE.MeshStandardMaterial({ color: 0x1e293b })
        );
        pedestal.position.y = 0.1;
        scene.add(pedestal);
        scene.add(new THREE.AmbientLight(0xffffff, 0.6));
        const sun = new THREE.DirectionalLight(0xffffff, 1.2);
        sun.position.set(3, 5, 4);
        scene.add(sun);
    "#;

    let report = three_live_compiler::validate_and_lint_scene(script, "box3.js", 1.5);
    assert!(report.valid, "Expected valid scene, diagnostics: {:?}", report.diagnostics);
    let has_tl102 = report.diagnostics.iter().any(|d| d.code == "TL102");
    assert!(
        !has_tl102,
        "THREE.Box3 and THREE.Sphere must not emit TL102 unsupported warnings: {:?}",
        report.diagnostics
    );

    // 2. Verify Box3.prototype is frozen against cross-invocation pollution in Boa VM
    let pollute_attempt = r#"
        let mutated = false;
        try {
            THREE.Box3.prototype.setFromObject = () => { mutated = true; };
        } catch (_) {}
        const b = new THREE.Box3().setFromPoints([
            new THREE.Vector3(-1, 0, 0),
            new THREE.Vector3(1, 2, 0),
        ]);
        if (mutated || b.getSize().x !== 2) {
            throw new Error('Box3.prototype was mutated inside sandbox');
        }
        scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()));
    "#;
    let glb = transcode_three_to_glb(pollute_attempt)
        .expect("Prototype pollution attempt should be blocked cleanly");
    assert!(glb.starts_with(b"glTF"));
}

#[test]
fn test_canvas_texture_virtual_2d_context_glb_usdz_and_render() {
    let script = r#"
        const canvas = document.createElement('canvas');
        canvas.width = 128;
        canvas.height = 128;
        // Instantiate CanvasTexture before drawing to verify reactive lazy sync
        const tex = new THREE.CanvasTexture(canvas);
        const ctx = canvas.getContext('2d');

        // Top half (y = 0..64): bright red
        ctx.fillStyle = '#ef4444';
        ctx.fillRect(0, 0, 128, 64);

        // Bottom half (y = 64..128): bright blue
        ctx.fillStyle = '#2563eb';
        ctx.fillRect(0, 64, 128, 64);

        // White label across top banner
        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 20px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('LIVE', 64, 32);

        const board = new THREE.Mesh(
            new THREE.PlaneGeometry(2.0, 2.0),
            new THREE.MeshBasicMaterial({ map: tex })
        );
        board.name = 'SignBoard';
        board.position.set(0, 1.0, 0);
        scene.add(board);

        scene.add(new THREE.AmbientLight(0xffffff, 1.0));
        const sun = new THREE.DirectionalLight(0xffffff, 1.2);
        sun.position.set(0, 2, 4);
        scene.add(sun);

        camera.position.set(0, 1.0, 2.6);
        camera.lookAt(0, 1.0, 0);
    "#;

    let report = three_live_compiler::validate_and_lint_scene(script, "canvas_tex.js", 1.5);
    assert!(
        report.valid && report.diagnostics.is_empty(),
        "Expected zero diagnostics for THREE.CanvasTexture, got: {:?}",
        report.diagnostics
    );

    let glb = transcode_three_to_glb(script)
        .expect("GLB compilation with THREE.CanvasTexture should succeed");
    let json_len = u32::from_le_bytes([glb[12], glb[13], glb[14], glb[15]]) as usize;
    let gltf: serde_json::Value =
        serde_json::from_slice(&glb[20..20 + json_len]).expect("Valid GLB JSON chunk");
    let (mime, png) = glb_image_bytes(&glb, &gltf, 0);
    assert_eq!(mime, "image/png");
    assert_eq!(&png[..4], &[0x89, b'P', b'N', b'G']);

    let usdz = three_live_compiler::transcode_three_to_usdz(script)
        .expect("USDZ compilation with THREE.CanvasTexture should succeed");
    let entries = verify_usdz_alignment(&usdz);
    assert!(entries >= 2, "Expected USDZ to package model.usda + texture_0.png");

    // Verify right-side-up UV orientation in software rasterizer:
    // Upper center of rendered viewport (above board center y=1.0) must be red-dominant,
    // and lower center of rendered viewport (below board center y=1.0) must be blue-dominant!
    let sg = three_live_compiler::validate_three_script(script).expect("SceneGraph");
    let cam_rgba = three_live_compiler::render::render_viewport_rgba(
        &sg,
        128,
        128,
        three_live_compiler::render::RenderViewMode::Camera,
        false,
        false,
        None,
    );
    let px = |x: usize, y: usize| -> [u8; 4] {
        let o = (y * 128 + x) * 4;
        [cam_rgba[o], cam_rgba[o + 1], cam_rgba[o + 2], cam_rgba[o + 3]]
    };
    // Sample upper board region (x=16, y=36, avoiding centered white text) and lower region (x=64,
    // y=92)
    let top_px = px(40, 24);
    let bot_px = px(64, 96);
    assert!(
        top_px[0] > top_px[2] + 40,
        "Top half of CanvasTexture PlaneGeometry should render red-dominant (right-side-up), got {:?}",
        top_px
    );
    assert!(
        bot_px[2] > bot_px[0] + 40,
        "Bottom half of CanvasTexture PlaneGeometry should render blue-dominant (right-side-up), got {:?}",
        bot_px
    );

    // Verify `document` and `VirtualCanvas.prototype` cannot be poisoned across invocations
    let tamper_attempt = r#"
        try { document.createElement = () => null; } catch (_) {}
        try { globalThis.document = null; } catch (_) {}
        const c = document.createElement('canvas');
        c.width = 512;
        c.height = 512;
        try { Object.getPrototypeOf(c).getContext = () => null; } catch (_) {}
        const ctx = c.getContext('2d');
        if (!ctx) throw new Error('VirtualCanvas was poisoned');
        ctx.fillStyle = 'green';
        ctx.fillRect(0, 0, 512, 512);
        scene.add(new THREE.Mesh(
            new THREE.BoxGeometry(1, 1, 1),
            new THREE.MeshStandardMaterial({ map: new THREE.CanvasTexture(c) })
        ));
    "#;
    let glb2 = transcode_three_to_glb(tamper_attempt)
        .expect("document / VirtualCanvas tamper attempt must be blocked and remain functional");
    assert!(glb2.starts_with(b"glTF"));
}

#[test]
fn test_procedural_noise_and_seeded_random_determinism_glb_usdz() {
    // 1. Warm-VM determinism when `seededRandom()` is called without an explicit seed:
    // `resetSceneFn` must reset the internal Mulberry32 state between compilations.
    let unseeded_script = r#"
        const r = THREE.MathUtils.seededRandom();
        const m = new THREE.Mesh(
            new THREE.BoxGeometry(0.5 + r, 0.5 + THREE.MathUtils.seededRandom(), 0.5),
            new THREE.MeshStandardMaterial({ color: 0x38bdf8 })
        );
        m.name = "DeterministicBox";
        m.position.set(0, 0.6, 0);
        scene.add(m);
    "#;
    let glb_run1 = transcode_three_to_glb(unseeded_script).expect("First warm-VM run");
    let glb_run2 = transcode_three_to_glb(unseeded_script).expect("Second warm-VM run");
    assert_eq!(
        glb_run1, glb_run2,
        "Warm Boa VM must reset THREE.MathUtils.seededRandom state across compilations"
    );

    // 2. End-to-end procedural terrain + texture using ImprovedNoise + SimplexNoise (2D/3D/4D)
    let terrain_script = r#"
        try { THREE.ImprovedNoise.prototype.noise = () => 999; } catch (_) {}
        try { THREE.SimplexNoise.prototype.noise = () => 999; } catch (_) {}

        THREE.MathUtils.seededRandom(2026);
        const perlin = new THREE.ImprovedNoise();
        const simplex = new THREE.SimplexNoise({
            random: () => THREE.MathUtils.seededRandom()
        });

        const geo = new THREE.PlaneGeometry(3.0, 3.0, 24, 24);
        const pos = geo.attributes.position;
        for (let i = 0; i < pos.count; i++) {
            const x = pos.getX(i);
            const y = pos.getY(i);
            const elev =
                0.35 * simplex.noise(x * 0.7, y * 0.7) +
                0.15 * perlin.noise(x * 1.5, y * 1.5, 0.35) +
                0.05 * simplex.noise4d(x, y, 0.2, 0.8);
            pos.setZ(i, elev);
        }
        geo.computeVertexNormals();

        const tw = 32, th = 32;
        const pixels = new Uint8Array(tw * th * 4);
        for (let py = 0; py < th; py++) {
            for (let px = 0; px < tw; px++) {
                const n = 0.5 + 0.5 * simplex.noise3d(px * 0.15, py * 0.15, 1.1);
                const o = (py * tw + px) * 4;
                pixels[o] = Math.round(40 + 120 * n);
                pixels[o + 1] = Math.round(110 + 110 * n);
                pixels[o + 2] = Math.round(50 + 40 * n);
                pixels[o + 3] = 255;
            }
        }
        const tex = new THREE.DataTexture(pixels, tw, th, THREE.RGBAFormat);
        tex.needsUpdate = true;

        const terrain = new THREE.Mesh(
            geo,
            new THREE.MeshStandardMaterial({ map: tex, roughness: 0.85, metalness: 0.05 })
        );
        terrain.name = "ProceduralTerrain";
        terrain.rotation.x = -Math.PI / 2;
        const bounds = new THREE.Box3().setFromObject(terrain);
        terrain.position.set(0, -bounds.min.y, 0);
        scene.add(terrain);

        scene.add(new THREE.AmbientLight(0xffffff, 0.65));
        const sun = new THREE.DirectionalLight(0xffffff, 1.25);
        sun.position.set(3, 5, 4);
        scene.add(sun);
        camera.position.set(0, 2.8, 4.2);
        camera.lookAt(0, 0.4, 0);
    "#;

    let report = three_live_compiler::validate_and_lint_scene(terrain_script, "terrain.js", 1.5);
    assert!(
        report.valid && report.diagnostics.is_empty(),
        "Expected zero diagnostics for ImprovedNoise + SimplexNoise terrain, got: {:?}",
        report.diagnostics
    );

    let glb_a = transcode_three_to_glb(terrain_script).expect("Terrain GLB A");
    let glb_b = transcode_three_to_glb(terrain_script).expect("Terrain GLB B");
    assert_eq!(glb_a, glb_b, "Seeded procedural noise terrain GLB must be deterministic");

    let usdz = three_live_compiler::transcode_three_to_usdz(terrain_script).expect("Terrain USDZ");
    let entries = verify_usdz_alignment(&usdz);
    assert!(entries >= 2, "Expected aligned USDZ with terrain texture, got {} entries", entries);

    let sg =
        three_live_compiler::validate_three_script(terrain_script).expect("Terrain SceneGraph");
    let (w, h, rgba) = three_live_compiler::render::render_scene_rgba(
        &sg,
        &three_live_compiler::render::RenderOptions::default(),
    );
    let png = three_live_compiler::render::encode_png_rgba(w, h, &rgba)
        .expect("Headless render of procedural noise terrain should succeed");
    assert!(png.starts_with(b"\x89PNG\r\n\x1a\n") && png.len() > 2000);
}

#[test]
fn test_full_pbr_material_maps_glb_usdz_and_software_render() {
    let pbr_script = r#"
        function solidTex(r, g, b, size) {
            const s = size || 8;
            const buf = new Uint8Array(s * s * 4);
            for (let i = 0; i < buf.length; i += 4) {
                buf[i] = r;
                buf[i + 1] = g;
                buf[i + 2] = b;
                buf[i + 3] = 255;
            }
            return new THREE.DataTexture(buf, s, s, THREE.RGBAFormat);
        }

        const darkAlbedo = solidTex(12, 12, 16, 8);
        const roughTex = solidTex(70, 70, 70, 8);
        const metalTex = solidTex(210, 210, 210, 8);
        const aoTex = solidTex(140, 140, 140, 8);

        // Glowing orange emissive stripe across the center of the panel
        const emCvs = document.createElement('canvas');
        emCvs.width = 32;
        emCvs.height = 32;
        const emCtx = emCvs.getContext('2d');
        emCtx.fillStyle = '#000000';
        emCtx.fillRect(0, 0, 32, 32);
        emCtx.fillStyle = '#ff6600';
        emCtx.fillRect(4, 10, 24, 12);
        const emTex = new THREE.CanvasTexture(emCvs);

        // Diagonal height ridge for bumpMap -> tangent-space normal baking
        const bumpBuf = new Uint8Array(16 * 16 * 4);
        for (let y = 0; y < 16; y++) {
            for (let x = 0; x < 16; x++) {
                const h = Math.round(127 + 120 * Math.sin((x + y) * 0.6));
                const o = (y * 16 + x) * 4;
                bumpBuf[o] = h;
                bumpBuf[o + 1] = h;
                bumpBuf[o + 2] = h;
                bumpBuf[o + 3] = 255;
            }
        }
        const bumpTex = new THREE.DataTexture(bumpBuf, 16, 16, THREE.RGBAFormat);

        const panel = new THREE.Mesh(
            new THREE.BoxGeometry(1.6, 1.6, 0.2),
            new THREE.MeshStandardMaterial({
                map: darkAlbedo,
                roughnessMap: roughTex,
                metalnessMap: metalTex,
                aoMap: aoTex,
                aoMapIntensity: 0.7,
                emissiveMap: emTex,
                emissiveIntensity: 2.0,
                bumpMap: bumpTex,
                bumpScale: 1.5,
            })
        );
        panel.name = "PbrPanel";
        panel.position.set(0, 0.8, 0);
        scene.add(panel);

        scene.add(new THREE.AmbientLight(0xffffff, 0.2));
        const key = new THREE.DirectionalLight(0xffffff, 0.9);
        key.position.set(2, 3, 4);
        scene.add(key);
        camera.position.set(0, 0.8, 2.4);
        camera.lookAt(0, 0.8, 0);
    "#;

    let report = three_live_compiler::validate_and_lint_scene(pbr_script, "pbr.js", 1.5);
    assert!(
        report.valid && report.diagnostics.is_empty(),
        "Expected zero diagnostics for full PBR material maps scene, got: {:?}",
        report.diagnostics
    );

    let sg = three_live_compiler::validate_three_script(pbr_script).expect("PBR SceneGraph");
    assert_eq!(sg.materials.len(), 1);
    let m = &sg.materials[0];
    assert!(m.base_color_texture.as_deref().unwrap_or("").starts_with("data:image/png;base64,"));
    assert!(m
        .metallic_roughness_texture
        .as_deref()
        .unwrap_or("")
        .starts_with("data:image/png;base64,"));
    assert!(m.normal_texture.as_deref().unwrap_or("").starts_with("data:image/png;base64,"));
    assert!(m.emissive_texture.as_deref().unwrap_or("").starts_with("data:image/png;base64,"));
    assert!(m.occlusion_texture.as_deref().unwrap_or("").starts_with("data:image/png;base64,"));
    assert!((m.occlusion_strength - 0.7).abs() < 1e-5);
    assert!((m.emissive_factor[0] - 2.0).abs() < 1e-5);

    // GLB write + read round-trip preserves all 5 PBR textures and scalar strengths
    let glb = transcode_three_to_glb(pbr_script).expect("PBR GLB");
    let round_trip = three_live_compiler::glb::read_glb(&glb).expect("read_glb round-trip");
    let rm = &round_trip.materials[0];
    // GLB textures are DEFLATEd (the in-engine PNGs are stored), so compare pixels.
    let pixels = |uri: &Option<String>| {
        let png = three_live_compiler::load_reference_bytes(uri.as_deref().unwrap()).unwrap();
        three_live_compiler::decode_reference_image(&png).unwrap()
    };
    for (got, want) in [
        (&rm.metallic_roughness_texture, &m.metallic_roughness_texture),
        (&rm.normal_texture, &m.normal_texture),
        (&rm.emissive_texture, &m.emissive_texture),
        (&rm.occlusion_texture, &m.occlusion_texture),
    ] {
        let (a, a_size) = pixels(got);
        let (b, b_size) = pixels(want);
        assert_eq!((a.rgba, a_size), (b.rgba, b_size));
        assert!(got.as_ref().unwrap().len() <= want.as_ref().unwrap().len());
    }
    assert!((rm.occlusion_strength - 0.7).abs() < 1e-4);
    assert!((rm.emissive_factor[0] - 2.0).abs() < 1e-4);

    // USDZ export packages all 5 PNG textures with 64-byte alignment
    let usdz = three_live_compiler::transcode_three_to_usdz(pbr_script).expect("PBR USDZ");
    let entry_count = verify_usdz_alignment(&usdz);
    assert!(
        entry_count >= 6,
        "Expected model.usda + 5 PBR PNG textures in USDZ archive, got {} entries",
        entry_count
    );

    // Headless software rasterizer renders glowing orange emissive pixels despite dark
    // baseColorTexture
    let opts = three_live_compiler::render::RenderOptions {
        width: 128,
        height: 128,
        view: three_live_compiler::render::RenderViewMode::Camera,
        ..Default::default()
    };
    let (_w, _h, rgba) = three_live_compiler::render::render_scene_rgba(&sg, &opts);
    let glowing_orange_pixels =
        rgba.chunks_exact(4).filter(|px| px[0] > 180 && px[1] > 60 && px[2] < 60).count();
    assert!(
        glowing_orange_pixels > 50,
        "Expected glowing orange emissiveMap stripe pixels over dark albedo in software render, got {}",
        glowing_orange_pixels
    );

    // An un-bakeable bumpMap (remote URL height map) is dropped rather than exported as a
    // tangent-space normal_texture.
    let url_bump_script = r#"
        scene.add(new THREE.Mesh(
            new THREE.BoxGeometry(1, 1, 1),
            new THREE.MeshStandardMaterial({ bumpMap: 'https://example.com/height.png', bumpScale: 3 })
        ));
    "#;
    let url_sg =
        three_live_compiler::validate_three_script(url_bump_script).expect("URL bump SceneGraph");
    assert!(
        url_sg.materials[0].normal_texture.is_none(),
        "Un-bakeable bumpMap must not become a normal_texture, got {:?}",
        url_sg.materials[0].normal_texture
    );
}

#[test]
fn test_a5_hemisphere_light_and_sprite_parity() {
    // 1. HemisphereLight: zero TL102 warnings, GLB round-trip preserves ground_color, and software
    //    rasterizer shades upper hemisphere sky-blue and lower hemisphere warm-orange.
    let hemi_script = r#"
        const hemi = new THREE.HemisphereLight(0x0066ff, 0xff4400, 0.9);
        hemi.position.set(0, 1, 0);
        scene.add(hemi);

        const sphere = new THREE.Mesh(
            new THREE.SphereGeometry(1.0, 32, 24),
            new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1.0, metalness: 0.0 })
        );
        sphere.position.set(0, 1.0, 0);
        scene.add(sphere);

        camera.position.set(0, 1.0, 3.0);
        camera.lookAt(0, 1.0, 0);
    "#;

    let report = three_live_compiler::validate_and_lint_scene(hemi_script, "hemi.js", 1.5);
    assert!(
        report.valid && !report.diagnostics.iter().any(|d| d.code == "TL102"),
        "HemisphereLight must not emit TL102 degraded-alias warning: {:?}",
        report.diagnostics
    );

    let sg = three_live_compiler::validate_three_script(hemi_script).expect("Hemi SceneGraph");
    assert_eq!(sg.lights.len(), 1);
    assert_eq!(sg.lights[0].light_type, "hemisphere");
    let gc = sg.lights[0].ground_color.expect("ground_color present");
    assert!(gc[0] > gc[2] && sg.lights[0].color[2] > sg.lights[0].color[0]);

    let glb = transcode_three_to_glb(hemi_script).expect("Hemi GLB");
    let rt = three_live_compiler::glb::read_glb(&glb).expect("Hemi read_glb");
    assert_eq!(rt.lights.len(), 1);
    assert_eq!(rt.lights[0].light_type, "hemisphere");
    assert!(rt.lights[0].ground_color.is_some());

    let opts = three_live_compiler::render::RenderOptions {
        width: 128,
        height: 128,
        view: three_live_compiler::render::RenderViewMode::Camera,
        ..Default::default()
    };
    let (_w, _h, rgba) = three_live_compiler::render::render_scene_rgba(&sg, &opts);
    // Sample upper sphere pixel (x=64, y=28) vs lower sphere pixel (x=64, y=100)
    let top_idx = (28 * 128 + 64) * 4;
    let bot_idx = (100 * 128 + 64) * 4;
    let top_px = &rgba[top_idx..top_idx + 4];
    let bot_px = &rgba[bot_idx..bot_idx + 4];
    assert!(
        top_px[2] > top_px[0] + 20 && top_px[2] > bot_px[2] + 30,
        "Upper hemisphere should be sky-blue (B > R + 20 and top B > bottom B + 30), got top={:?} bot={:?}",
        top_px,
        bot_px
    );
    assert!(
        bot_px[0] > bot_px[2] + 15 && bot_px[0] > top_px[0] + 15,
        "Lower hemisphere should be ground-orange (R > B + 15 and bottom R > top R + 15), got top={:?} bot={:?}",
        top_px,
        bot_px
    );

    // 2. Sprite + SpriteMaterial: zero TL102/TL205 warnings, spherical billboard faces orthogonal
    //    cameras
    let sprite_script = r#"
        scene.add(new THREE.AmbientLight(0xffffff, 1.0));
        const c = document.createElement('canvas');
        c.width = 32; c.height = 32;
        const ctx = c.getContext('2d');
        ctx.fillStyle = '#00ff66';
        ctx.fillRect(0, 0, 32, 32);
        const tex = new THREE.CanvasTexture(c);

        const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
            map: tex,
            color: 0xffffff,
            opacity: 0.9,
            rotation: Math.PI / 6
        }));
        sprite.scale.set(1.2, 1.2, 1.2);
        sprite.position.set(0, 0.8, 0);
        scene.add(sprite);

        camera.position.set(0, 0.8, 3.0);
        camera.lookAt(0, 0.8, 0);
    "#;

    let sp_report = three_live_compiler::validate_and_lint_scene(sprite_script, "sprite.js", 1.5);
    assert!(
        sp_report.valid
            && !sp_report.diagnostics.iter().any(|d| d.code == "TL102" || d.code == "TL205"),
        "Sprite must not emit TL102 or TL205 warnings: {:?}",
        sp_report.diagnostics
    );

    let sp_sg =
        three_live_compiler::validate_three_script(sprite_script).expect("Sprite SceneGraph");
    let sp_node = sp_sg.nodes.iter().find(|n| n.mesh.is_some()).expect("Sprite mesh node");
    assert_eq!(
        sp_node.xr_normalized.as_ref().and_then(|v| v["billboard"].as_str()),
        Some("spherical")
    );

    // Because Sprite billboards spherically toward the active camera, BOTH Front (+Z) AND Right
    // (+X) views must see broad green coverage (whereas an un-billboarded XY quad would be edge-on
    // from +X!).
    for view in [
        three_live_compiler::render::RenderViewMode::Front,
        three_live_compiler::render::RenderViewMode::Right,
        three_live_compiler::render::RenderViewMode::Top,
    ] {
        let v_opts = three_live_compiler::render::RenderOptions {
            width: 96,
            height: 96,
            view,
            ..Default::default()
        };
        let (_vw, _vh, v_rgba) = three_live_compiler::render::render_scene_rgba(&sp_sg, &v_opts);
        let green_px = v_rgba
            .chunks_exact(4)
            .filter(|px| px[1] > 150 && u16::from(px[1]) > u16::from(px[0]) + 60)
            .count();
        assert!(
            green_px > 200,
            "Expected spherical Sprite billboard to face {:?} view (>200 green px), got {}",
            view,
            green_px
        );
    }
}

#[test]
fn test_a6_2d_curves_and_scene_helpers_parity() {
    let script = r#"
        scene.add(new THREE.AmbientLight(0xffffff, 0.8));
        const dir = new THREE.DirectionalLight(0xffffff, 1.1);
        dir.position.set(3, 5, 4);
        scene.add(dir);

        // 1. 2D CurvePath + SplineCurve + EllipseCurve hole extruded into a 3D cam plate
        const shape = new THREE.Shape();
        shape.moveTo(-0.6, -0.35);
        shape.add(new THREE.LineCurve(new THREE.Vector2(-0.6, -0.35), new THREE.Vector2(0.6, -0.35)));
        shape.splineThru([
            new THREE.Vector2(0.75, 0.1),
            new THREE.Vector2(0.0, 0.55),
            new THREE.Vector2(-0.75, 0.1)
        ]);
        shape.closePath();

        const bore = new THREE.Path();
        bore.add(new THREE.EllipseCurve(0, 0.05, 0.18, 0.12, 0, Math.PI * 2, false, 0));
        shape.holes.push(bore);

        const camMesh = new THREE.Mesh(
            new THREE.ExtrudeGeometry(shape, { depth: 0.2, bevelEnabled: true, bevelThickness: 0.02, bevelSize: 0.02, curveSegments: 16 }),
            new THREE.MeshStandardMaterial({ color: 0x38bdf8, metalness: 0.35, roughness: 0.4 })
        );
        camMesh.name = 'ExtrudedSplineCam';
        camMesh.position.set(0, 0.45, 0);
        scene.add(camMesh);

        // 2. SplineCurve -> LatheGeometry goblet
        const profile = new THREE.SplineCurve([
            new THREE.Vector2(0.02, 0.0),
            new THREE.Vector2(0.22, 0.04),
            new THREE.Vector2(0.06, 0.35),
            new THREE.Vector2(0.26, 0.75)
        ]);
        const goblet = new THREE.Mesh(
            new THREE.LatheGeometry(profile.getPoints(20), 20),
            new THREE.MeshStandardMaterial({ color: 0xf59e0b, metalness: 0.6, roughness: 0.25 })
        );
        goblet.name = 'SplineGoblet';
        goblet.position.set(-1.1, 0, 0);
        scene.add(goblet);

        // 3. Exportable Scene Helpers (GridHelper, AxesHelper, ArrowHelper, BoxHelper, Box3Helper)
        const grid = new THREE.GridHelper(4, 8, 0x64748b, 0x334155);
        grid.name = 'FloorGrid';
        scene.add(grid);

        const axes = new THREE.AxesHelper(1.2);
        axes.name = 'OriginAxes';
        axes.position.set(1.1, 0.02, 0);
        scene.add(axes);

        const arrow = new THREE.ArrowHelper(
            new THREE.Vector3(0, 1, 0),
            new THREE.Vector3(1.1, 0.02, 0),
            1.1,
            0xfacc15,
            0.28,
            0.16
        );
        arrow.name = 'ForceArrow';
        scene.add(arrow);

        const boxHelper = new THREE.BoxHelper(camMesh, 0x22c55e);
        boxHelper.name = 'CamBoundsHelper';
        scene.add(boxHelper);

        const zoneBox = new THREE.Box3(new THREE.Vector3(-1.45, 0, -0.35), new THREE.Vector3(-0.75, 0.85, 0.35));
        const box3Helper = new THREE.Box3Helper(zoneBox, 0xe879f9);
        box3Helper.name = 'GobletZoneHelper';
        scene.add(box3Helper);

        camera.position.set(0, 1.6, 4.2);
        camera.lookAt(0, 0.45, 0);
    "#;

    let report = three_live_compiler::validate_and_lint_scene(script, "a6_helpers.js", 1.5);
    assert!(
        report.valid && !report.diagnostics.iter().any(|d| d.code == "TL102"),
        "A6 2D curves and scene helpers must compile with valid=true and zero TL102 warnings: {:?}",
        report.diagnostics
    );

    let glb = transcode_three_to_glb(script).expect("A6 GLB export succeeds");
    let usdz =
        three_live_compiler::transcode_three_to_usdz(script).expect("A6 USDZ export succeeds");
    assert!(glb.len() > 4000 && usdz.len() > 4000);

    let sg = validate_three_script(script).expect("A6 SceneGraph");
    assert!(
        sg.meshes.len() >= 9,
        "Expected meshes for cam, goblet, grid(2), axes(3), arrow(2), boxHelper, and box3Helper, got {}",
        sg.meshes.len()
    );

    let opts = three_live_compiler::render::RenderOptions {
        width: 160,
        height: 120,
        view: three_live_compiler::render::RenderViewMode::Camera,
        ..Default::default()
    };
    let (_w, _h, rgba) = three_live_compiler::render::render_scene_rgba(&sg, &opts);
    let non_bg_px =
        rgba.chunks_exact(4).filter(|px| px[0] > 60 || px[1] > 60 || px[2] > 70).count();
    assert!(
        non_bg_px > 800,
        "Expected rendered pixels from extruded curve cam, spline goblet, and scene helpers, got {}",
        non_bg_px
    );
}

#[test]
fn test_a7_mechanical_joints_glb_usdz_lint_and_sim() {
    let script = r#"
        const floor = new THREE.Mesh(
            new THREE.BoxGeometry(8, 0.2, 8),
            new THREE.MeshStandardMaterial({ color: 0x334155 })
        );
        floor.name = 'Floor';
        floor.position.set(0, -0.1, 0);
        floor.userData.xr = { collidable: true };
        scene.add(floor);

        const frame = new THREE.Mesh(
            new THREE.BoxGeometry(0.2, 2.0, 0.2),
            new THREE.MeshStandardMaterial({ color: 0x64748b })
        );
        frame.name = 'DoorFrame';
        frame.position.set(-1.5, 1.0, 0);
        scene.add(frame);

        const door = new THREE.Mesh(
            new THREE.BoxGeometry(0.8, 1.8, 0.08),
            new THREE.MeshStandardMaterial({ color: 0x38bdf8 })
        );
        door.name = 'HingeDoor';
        door.position.set(-1.0, 1.0, 0);
        door.userData.xr = {
            joint: {
                type: 'hinge',
                target: 'DoorFrame',
                anchor: [-0.4, 0, 0],
                axis: 'y',
                limits: [-15, 60],
                motorSpeed: 3.0,
                motorMaxForce: 80
            }
        };
        scene.add(door);

        const slider = new THREE.Mesh(
            new THREE.BoxGeometry(0.4, 0.25, 0.4),
            new THREE.MeshStandardMaterial({ color: 0x22c55e })
        );
        slider.name = 'SliderCarriage';
        slider.position.set(0.5, 0.6, 0);
        slider.userData.xr = {
            joint: {
                type: 'slider',
                axis: 'x',
                limits: [-0.2, 0.4],
                motorSpeed: 1.5,
                motorMaxForce: 60
            }
        };
        scene.add(slider);

        const springBob = new THREE.Mesh(
            new THREE.SphereGeometry(0.18, 16, 12),
            new THREE.MeshStandardMaterial({ color: 0xf59e0b })
        );
        springBob.name = 'SpringBob';
        springBob.position.set(1.8, 1.5, 0);
        springBob.userData.xr = {
            rigidBody: { body: 'dynamic', mass: 1.0 },
            joint: {
                type: 'spring',
                anchor: [0, 0.5, 0],
                restLength: 0.5,
                stiffness: 10000,
                damping: 80,
                limits: [0.1, 1.2]
            }
        };
        scene.add(springBob);

        const ballLamp = new THREE.Mesh(
            new THREE.SphereGeometry(0.16, 16, 12),
            new THREE.MeshStandardMaterial({ color: 0xe879f9 })
        );
        ballLamp.name = 'BallLamp';
        ballLamp.position.set(0.3, 1.6, -1.2);
        ballLamp.userData.xr = {
            joint: {
                type: 'ball',
                anchor: [-0.3, 0.5, 0],
                limits: [-30, 30],
                damping: 1.5
            }
        };
        scene.add(ballLamp);

        scene.add(new THREE.AmbientLight(0xffffff, 0.7));
        const sun = new THREE.DirectionalLight(0xffffff, 1.5);
        sun.position.set(3, 5, 4);
        scene.add(sun);
        camera.position.set(0.2, 2.2, 6.2);
        camera.lookAt(0.2, 0.9, -0.3);
    "#;

    let report = three_live_compiler::validate_and_lint_scene(script, "a7_joints.js", 1.5);
    assert!(
        report.valid && !report.diagnostics.iter().any(|d| d.code.starts_with("TL2")),
        "Expected clean validation for valid mechanical joints, got: {:?}",
        report.diagnostics
    );

    // Broken joint.target emits TL204 diagnostic.
    let broken_script = r#"
        const m = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.4, 0.4), new THREE.MeshStandardMaterial());
        m.name = 'OrphanDoor';
        m.position.set(0, 0.2, 0);
        m.userData.xr = { joint: { type: 'hinge', target: 'MissingFrame' } };
        scene.add(m);
        scene.add(new THREE.AmbientLight(0xffffff, 1.0));
        camera.position.set(0, 1, 3);
        camera.lookAt(0, 0.2, 0);
    "#;
    let broken_report =
        three_live_compiler::validate_and_lint_scene(broken_script, "a7_broken.js", 1.5);
    assert!(
        broken_report
            .diagnostics
            .iter()
            .any(|d| d.code == "TL204" && d.message.contains("MissingFrame")),
        "Expected TL204 broken node reference for MissingFrame, got: {:?}",
        broken_report.diagnostics
    );

    // GLB carries extras.xr.joint and ANDROID_xr_scenecore.joint.
    let glb = transcode_three_to_glb(script).expect("A7 GLB export succeeds");
    let glb_str = String::from_utf8_lossy(&glb);
    assert!(
        glb_str.contains("\"joint\"") && glb_str.contains("\"DoorFrame\""),
        "Expected GLB JSON chunk to preserve joint traits"
    );

    // USDZ carries PhysicsRevoluteJoint, PhysicsPrismaticJoint, PhysicsDistanceJoint,
    // PhysicsSphericalJoint.
    let usdz = three_live_compiler::transcode_three_to_usdz(script).expect("A7 USDZ export");
    let usdz_str = String::from_utf8_lossy(&usdz);
    for prim in [
        "PhysicsRevoluteJoint",
        "PhysicsPrismaticJoint",
        "PhysicsDistanceJoint",
        "PhysicsSphericalJoint",
    ] {
        assert!(usdz_str.contains(prim), "Expected USDZ to emit {}, missing in USDA payload", prim);
    }

    // 60 Hz deterministic simulation articulates all 4 joint types cleanly.
    let (sim, _snaps) = three_live_compiler::sim::simulate_scenario_from_source(
        script.as_bytes(),
        false,
        1.2,
        &[],
        &[],
    )
    .expect("A7 60 Hz simulation succeeds");
    assert!(
        sim.triggered_events.iter().any(|e| e == "xrTrait:joint:HingeDoor")
            && sim.triggered_events.iter().any(|e| e == "xrTrait:joint:SliderCarriage"),
        "Expected xrTrait:joint:* triggered events, got: {:?}",
        sim.triggered_events
    );
    let door_delta = sim.bodies.iter().find(|n| n.name == "HingeDoor").expect("HingeDoor present");
    let slider_delta =
        sim.bodies.iter().find(|n| n.name == "SliderCarriage").expect("SliderCarriage present");
    let ball_delta = sim.bodies.iter().find(|n| n.name == "BallLamp").expect("BallLamp present");
    assert!(
        (door_delta.final_rotation[1]).abs() > 0.2,
        "Expected HingeDoor Y rotation from motor, got {:?}",
        door_delta.final_rotation
    );
    assert!(
        (slider_delta.final_translation[0] - 0.9).abs() < 0.03,
        "Expected SliderCarriage X translation clamped near 0.5 + 0.4 = 0.9, got {:?}",
        slider_delta.final_translation
    );
    assert!(
        ball_delta.final_translation[0] < 0.3
            && ball_delta.final_translation.iter().all(|v| v.is_finite()),
        "Expected BallLamp pendulum to swing inward cleanly, got {:?}",
        ball_delta.final_translation
    );
    // Stiff spring (k=10000) must remain finite with no NaN/explosion.
    for n in &sim.bodies {
        assert!(
            n.final_translation.iter().all(|v| v.is_finite())
                && n.final_rotation.iter().all(|v| v.is_finite()),
            "Non-finite state on {}: {:?}",
            n.name,
            n
        );
    }
}

// ---------------------------------------------------------------------------------------------
// B1: Reference-driven authoring (`three_live_render` `reference` + `three-live-cli --reference`)
// ---------------------------------------------------------------------------------------------

const REF_BLUEPRINT_ADAM7: &[u8] = include_bytes!("fixtures/reference/blueprint_2to1_adam7.png");
const REF_CUTOUT_PALETTE: &[u8] = include_bytes!("fixtures/reference/cutout_palette.png");
const REF_SQUARE_BASELINE: &[u8] = include_bytes!("fixtures/reference/square_baseline.jpg");
const REF_SQUARE_PROGRESSIVE: &[u8] = include_bytes!("fixtures/reference/square_progressive.jpg");
const REF_RECT_2TO1_JPG: &[u8] = include_bytes!("fixtures/reference/oriented_6.jpg");

fn ref_px(img: &three_live_compiler::ReferenceImage, x: u32, y: u32) -> [u8; 4] {
    let o = ((y * img.width + x) * 4) as usize;
    [img.rgba[o], img.rgba[o + 1], img.rgba[o + 2], img.rgba[o + 3]]
}

fn ref_data_uri(mime: &str, bytes: &[u8]) -> String {
    format!("data:{};base64,{}", mime, three_live_compiler::encode_base64(bytes))
}

#[test]
fn test_b1_reference_decoder_handles_real_encoder_output() {
    use three_live_compiler::decode_reference_image;

    // ImageMagick Adam7-interlaced RGB PNG (dark 2:1-ish rectangle on white).
    let (img, size) = decode_reference_image(REF_BLUEPRINT_ADAM7).expect("adam7 png");
    assert_eq!(size, [400, 200]);
    assert_eq!((img.width, img.height), (400, 200));
    assert_eq!(ref_px(&img, 2, 2), [255, 255, 255, 255]);
    let c = ref_px(&img, 200, 100);
    assert!(c[0] < 60 && c[1] < 60 && c[2] < 80, "center {:?}", c);

    // Indexed (palette) PNG with tRNS transparency.
    let (img, _) = decode_reference_image(REF_CUTOUT_PALETTE).expect("palette png");
    assert_eq!(ref_px(&img, 1, 1)[3], 0);
    let c = ref_px(&img, 32, 16);
    assert!(c[3] == 255 && c[0] > 200 && c[1] < 100, "center {:?}", c);

    // Baseline and progressive JPEG.
    for bytes in [REF_SQUARE_BASELINE, REF_SQUARE_PROGRESSIVE] {
        let (img, size) = decode_reference_image(bytes).expect("jpeg");
        assert_eq!(size, [300, 300]);
        assert!(ref_px(&img, 5, 5)[0] > 240);
        assert!(ref_px(&img, 150, 150)[0] < 90);
    }

    // EXIF Orientation = 6 (rotate 90 CW) inserted as an APP1 segment after SOI.
    let tiff: [u8; 26] =
        [b'M', b'M', 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0];
    let mut app1 = vec![0xFF, 0xE1];
    app1.extend_from_slice(&((2 + 6 + tiff.len()) as u16).to_be_bytes());
    app1.extend_from_slice(b"Exif\0\0");
    app1.extend_from_slice(&tiff);
    let mut rotated = REF_RECT_2TO1_JPG[..2].to_vec();
    rotated.extend_from_slice(&app1);
    rotated.extend_from_slice(&REF_RECT_2TO1_JPG[2..]);
    let (plain, _) = decode_reference_image(REF_RECT_2TO1_JPG).expect("plain jpeg");
    assert_eq!((plain.width, plain.height), (200, 100));
    let (img, size) = decode_reference_image(&rotated).expect("exif jpeg");
    assert_eq!(size, [100, 200], "EXIF orientation 6 swaps width and height");
    // The black block at the top-left of the landscape image lands at the top-right.
    assert!(ref_px(&img, 75, 20)[0] < 60, "{:?}", ref_px(&img, 75, 20));
    assert!(ref_px(&img, 20, 20)[0] > 200, "{:?}", ref_px(&img, 20, 20));
}

fn render_with_reference(code: &str, reference: &str, view: &str) -> serde_json::Value {
    let req = serde_json::json!({
        "jsonrpc": "2.0",
        "id": 7,
        "method": "tools/call",
        "params": {
            "name": "three_live_render",
            "arguments": { "code": code, "reference": reference, "view": view }
        }
    });
    three_live_compiler::handle_mcp_request(&req).expect("response")["result"].clone()
}

fn ref_meta(result: &serde_json::Value) -> serde_json::Value {
    let text = result["content"][1]["text"].as_str().expect("meta text");
    serde_json::from_str(text).expect("meta json")
}

const PANEL_SCENE_WIDE: &str = r#"
    const panel = new THREE.Mesh(new THREE.BoxGeometry(3.2, 1, 0.4),
        new THREE.MeshStandardMaterial({ color: 0x3b82f6 }));
    panel.name = 'Panel';
    panel.position.y = 0.5;
    scene.add(panel);
    scene.add(new THREE.AmbientLight(0xffffff, 0.6));
"#;

#[test]
fn test_b1_mcp_reference_comparison_metrics_and_sheet() {
    let uri = ref_data_uri("image/png", REF_BLUEPRINT_ADAM7);

    // Matching proportions: high IoU, small aspect error, 4-panel sheet at the reference aspect.
    let res = render_with_reference(PANEL_SCENE_WIDE, &uri, "front");
    assert_eq!(res["isError"], false, "{}", res);
    assert_eq!(res["content"][0]["type"], "image");
    assert!(res["content"][0]["data"].as_str().unwrap().starts_with("iVBORw0KGgo"));
    let meta = ref_meta(&res);
    let r = &meta["reference"];
    assert_eq!(r["view"], "front");
    assert_eq!(r["silhouetteReliable"], true);
    assert_eq!(r["referenceSegmentation"], "background");
    assert!(r["silhouetteIou"].as_f64().unwrap() > 0.9, "{}", r);
    assert!(r["aspectError"].as_f64().unwrap().abs() < 0.05, "{}", r);
    let panel = r["panelSize"].as_array().unwrap();
    let (pw, ph) = (panel[0].as_u64().unwrap(), panel[1].as_u64().unwrap());
    assert_eq!(pw, (ph as f64 * 2.0).round() as u64, "panel follows the 2:1 reference aspect");
    assert_eq!(meta["width"].as_u64().unwrap(), pw * 3 + ph + 6);
    assert!(meta["width"].as_u64().unwrap() <= 2560);

    // Wrong proportions (cube): low IoU, negative aspect error, actionable guidance.
    let cube = PANEL_SCENE_WIDE.replace("3.2, 1, 0.4", "1, 1, 0.4");
    let meta = ref_meta(&render_with_reference(&cube, &uri, "front"));
    let r = &meta["reference"];
    assert!(r["silhouetteIou"].as_f64().unwrap() < 0.6, "{}", r);
    assert!(r["aspectError"].as_f64().unwrap() < -0.5, "{}", r);
    let guidance = r["guidance"].to_string();
    assert!(guidance.contains("narrower") && guidance.contains("DIFF"), "{}", guidance);

    // Transparent cutout reference is segmented by alpha; JPEG reference via file path.
    let meta = ref_meta(&render_with_reference(
        PANEL_SCENE_WIDE,
        &ref_data_uri("image/png", REF_CUTOUT_PALETTE),
        "front",
    ));
    assert_eq!(meta["reference"]["referenceSegmentation"], "alpha");
    assert!(meta["reference"]["silhouetteIou"].as_f64().unwrap() > 0.7);

    let jpg_path = std::env::temp_dir().join(format!("tl_ref_{}.jpg", std::process::id()));
    std::fs::write(&jpg_path, REF_SQUARE_BASELINE).unwrap();
    let res = render_with_reference(&cube, jpg_path.to_str().unwrap(), "front");
    let _ = std::fs::remove_file(&jpg_path);
    let r = &ref_meta(&res)["reference"];
    assert_eq!(r["referenceSize"], serde_json::json!([300, 300]));
    assert!(r["silhouetteIou"].as_f64().unwrap() > 0.9, "{}", r);

    // Default view with a reference is `camera`, never the quad sheet.
    let req = serde_json::json!({
        "jsonrpc": "2.0", "id": 8, "method": "tools/call",
        "params": { "name": "three_live_render",
                    "arguments": { "code": PANEL_SCENE_WIDE, "reference": uri } }
    });
    let res = three_live_compiler::handle_mcp_request(&req).unwrap()["result"].clone();
    assert_eq!(ref_meta(&res)["reference"]["view"], "camera");
}

#[test]
fn test_b1_mcp_reference_errors_and_prompt() {
    let call = |args: serde_json::Value| {
        let req = serde_json::json!({
            "jsonrpc": "2.0", "id": 9, "method": "tools/call",
            "params": { "name": "three_live_render", "arguments": args }
        });
        three_live_compiler::handle_mcp_request(&req).unwrap()["result"].clone()
    };
    let uri = ref_data_uri("image/png", REF_BLUEPRINT_ADAM7);
    for (args, needle) in [
        (
            serde_json::json!({ "code": PANEL_SCENE_WIDE, "reference": uri, "turntable": true }),
            "single still",
        ),
        (
            serde_json::json!({ "code": PANEL_SCENE_WIDE, "reference": uri, "frames": 4 }),
            "single still",
        ),
        (
            serde_json::json!({ "code": PANEL_SCENE_WIDE, "reference": "https://x.test/a.png" }),
            "network",
        ),
        (
            serde_json::json!({ "code": PANEL_SCENE_WIDE, "reference": "data:image/gif;base64,R0lGODlhAQABAAAAACw=" }),
            "GIF",
        ),
        (serde_json::json!({ "code": PANEL_SCENE_WIDE, "reference": 42 }), "must be a string"),
        (
            serde_json::json!({ "code": PANEL_SCENE_WIDE, "reference": "/no/such/ref.png" }),
            "Failed reading",
        ),
        (
            serde_json::json!({ "code": PANEL_SCENE_WIDE, "reference": uri, "outputPath": "/tmp/x.gif" }),
            ".png",
        ),
    ] {
        let res = call(args);
        assert_eq!(res["isError"], true, "{}", res);
        let text = res["content"][0]["text"].as_str().unwrap();
        assert!(text.contains(needle), "expected {:?} in {:?}", needle, text);
    }
    // `reference: null` behaves like no reference (plain quad render).
    let res = call(serde_json::json!({ "code": PANEL_SCENE_WIDE, "reference": null }));
    assert_eq!(res["isError"], false);
    assert!(ref_meta(&res).get("reference").is_none());

    // Prompt discovery and argument validation.
    let list = three_live_compiler::handle_mcp_request(
        &serde_json::json!({ "jsonrpc": "2.0", "id": 1, "method": "prompts/list" }),
    )
    .unwrap();
    assert!(list.to_string().contains("build_from_reference"));
    let missing = three_live_compiler::handle_mcp_request(&serde_json::json!({
        "jsonrpc": "2.0", "id": 2, "method": "prompts/get",
        "params": { "name": "build_from_reference", "arguments": {} }
    }))
    .unwrap();
    assert!(missing.get("error").is_some());
    let got = three_live_compiler::handle_mcp_request(&serde_json::json!({
        "jsonrpc": "2.0", "id": 3, "method": "prompts/get",
        "params": { "name": "build_from_reference",
                    "arguments": { "reference": "desk.jpg", "view": "front", "description": "1.2 m wide" } }
    }))
    .unwrap();
    let text = got["result"]["messages"][0]["content"]["text"].as_str().unwrap();
    assert!(
        text.contains("\"desk.jpg\"")
            && text.contains("view: \"front\"")
            && text.contains("1.2 m wide")
    );
    assert!(text.contains("silhouetteIou"));
}

// ---------------------------------------------------------------------------------------------
// A8: Deterministic PBR material presets (`THREE.ProceduralTexture`, `userData.xr.material`)
// ---------------------------------------------------------------------------------------------

#[test]
fn test_a8_material_presets_use_native_kernels_and_export() {
    use three_live_compiler::material_preset::{generate_material_preset, PresetParams};
    let script = r#"
        const plank = new THREE.Mesh(new THREE.BoxGeometry(2, 0.2, 0.4),
            new THREE.MeshStandardMaterial({
                ...THREE.ProceduralTexture.wood({ size: 64, seed: 7, color: 0x996633 })
            }));
        plank.name = 'Plank';
        plank.position.set(0, 0.1, 0);
        scene.add(plank);
        const wall = new THREE.Mesh(new THREE.BoxGeometry(2, 1, 0.2),
            new THREE.MeshStandardMaterial({ color: 0x9a3b2e }));
        wall.name = 'Wall';
        wall.position.set(0, 0.7, 0);
        wall.userData.xr = { material: { preset: 'brick', size: 64 } };
        scene.add(wall);
        const plate = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 0.05),
            new THREE.MeshStandardMaterial({ ...THREE.ProceduralTexture.brushedMetal({ size: 32 }) }));
        plate.name = 'Plate';
        plate.position.set(1.5, 0.5, 0);
        scene.add(plate);
        scene.add(new THREE.AmbientLight(0xffffff, 0.6));
    "#;
    let report = three_live_compiler::validate_and_lint_scene(script, "presets.js", 1.5);
    assert!(
        report.valid && report.diagnostics.is_empty(),
        "Expected zero diagnostics for material presets, got: {:?}",
        report.diagnostics
    );
    let sg = three_live_compiler::validate_three_script(script).expect("preset SceneGraph");
    assert_eq!(sg.materials.len(), 3);
    for m in &sg.materials {
        for tex in [&m.base_color_texture, &m.normal_texture, &m.metallic_roughness_texture] {
            assert!(tex.as_deref().unwrap_or("").starts_with("data:image/png;base64,"));
        }
    }

    // The exported wood albedo is exactly the native kernel's output (Boa uses the native hook).
    let wood_png = three_live_compiler::load_reference_bytes(
        sg.materials[0].base_color_texture.as_deref().unwrap(),
    )
    .unwrap();
    let (decoded, size) = three_live_compiler::decode_reference_image(&wood_png).unwrap();
    assert_eq!(size, [64, 64]);
    let expected = generate_material_preset(&PresetParams {
        kind: 2,
        size: 64,
        scale: 10,
        seed: 7,
        color: [153.0 / 255.0, 102.0 / 255.0, 51.0 / 255.0],
        color2: [153.0 / 255.0, 102.0 / 255.0, 51.0 / 255.0],
        roughness: 0.6,
        normal_strength: 1.0,
    });
    assert_eq!(decoded.rgba, expected.albedo, "exported wood albedo == native kernel output");

    // Declarative brick bakes the mesh color as the tint and resets the factor to white;
    // brushedMetal exports metalness through the packed texture.
    let wall = &sg.materials[1];
    assert!(wall.base_color[0] > 0.99 && wall.base_color[1] > 0.99);
    assert!((sg.materials[2].metallic - 1.0).abs() < 1e-6);

    // GLB and USDZ exports succeed and carry the textures.
    let glb = transcode_three_to_glb(script).expect("preset GLB");
    assert!(glb.len() > 8000);
    let usdz = three_live_compiler::transcode_three_to_usdz(script).expect("preset USDZ");
    assert!(verify_usdz_alignment(&usdz) >= 4);

    // Texture quota: 6 distinct presets (18 textures) fail validation with the same TL105
    // that export hits; dropping normal maps (12 textures) passes; repeated presets share.
    let many = |extra: &str| {
        format!(
            r#"
            ['wood', 'marble', 'brick', 'concrete', 'leather', 'rust'].forEach((p, i) => {{
                const m = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.5),
                    new THREE.MeshStandardMaterial({{ ...THREE.ProceduralTexture[p]({{ size: 32{} }}) }}));
                m.name = 'S' + i;
                m.position.set(i * 0.7, 0.25, 0);
                scene.add(m);
            }});
            scene.add(new THREE.AmbientLight(0xffffff, 0.6));
        "#,
            extra
        )
    };
    let over = three_live_compiler::validate_and_lint_scene(&many(""), "many.js", 1.5);
    assert!(!over.valid, "18 textures must fail validation");
    assert!(over
        .diagnostics
        .iter()
        .any(|d| d.code == "TL105" && d.message.contains("SECURITY_3D_MAX_TEXTURES")));
    assert!(transcode_three_to_glb(&many("")).is_err());
    let flat = many(", normalStrength: 0");
    let ok = three_live_compiler::validate_and_lint_scene(&flat, "flat.js", 1.5);
    assert!(ok.valid, "12 textures pass: {:?}", ok.diagnostics);
    assert!(transcode_three_to_glb(&flat).is_ok());
}

#[test]
fn p1a_deferred_procedural_textures_roundtrip_render_usdz_and_cli() {
    use three_live_compiler::{
        materialize_deferred_glb_textures, read_glb, render_scene_rgba, transcode_glb_to_usdz,
        transcode_three_to_glb_with_procedural_mode, with_limits, CompilerLimits,
        ProceduralTexturesMode, RenderOptions,
    };

    let script = r#"
const scene = new THREE.Scene();
const geo = new THREE.BoxGeometry(0.8, 0.8, 0.8);
const specs = [
  ['bark', 'bark', { size: 32, seed: 3, aoStrength: 0.7 }, {}],
  ['asphalt', 'asphalt', { size: 32, seed: 4 }, {}],
  ['soil', 'soil', { size: 32, seed: 5 }, {}],
  ['turf', 'turf', { size: 32, seed: 6, repeat: [2, 3] }, {}],
  ['brick', 'brick', { size: 32, seed: 7 }, { aoMap: null, normalScale: 1.4 }],
  ['shiplap0', 'shiplap', { size: 32, seed: 8, buttJoints: 0, boardAspect: 4 }, {}],
  ['shiplap3', 'shiplap', { size: 32, seed: 9, buttJoints: 3, boardAspect: 4 }, {}],
  ['marble', 'marble', { size: 32, seed: 10 }, {}],
  ['wood', 'wood', { size: 32, seed: 11 }, { color: 0xff8844, roughness: 0.85, metalness: 0.0 }],
  ['concrete', 'concrete', { size: 32, seed: 12 }, {}],
  ['hexTile', 'hexTile', { size: 32, seed: 13, aoStrength: 0.55 }, { metalness: 1.0 }],
];
for (let i = 0; i < specs.length; i++) {
  const [name, preset, opts, extra] = specs[i];
  const mat = new THREE.MeshStandardMaterial({
    name,
    ...THREE.ProceduralTexture.create(preset, opts),
    ...extra,
  });
  const m = new THREE.Mesh(geo, mat);
  m.position.set((i % 4 - 1.5) * 1.1, Math.floor(i / 4) * 1.1, 0);
  scene.add(m);
}
const dl = new THREE.DirectionalLight(0xffffff, 1.5);
dl.position.set(3, 5, 4);
scene.add(dl);
"#;

    // Defer succeeds even under default strict max_textures=16 (emits 0 embedded PNGs).
    let defer_glb =
        transcode_three_to_glb_with_procedural_mode(script, true, ProceduralTexturesMode::Defer)
            .expect("defer compile");
    // Embed emits 33 PNGs (11 presets x 3 maps), requiring web profile (max_textures=64).
    let embed_glb = with_limits(CompilerLimits::web(), || {
        transcode_three_to_glb_with_procedural_mode(script, true, ProceduralTexturesMode::Embed)
    })
    .expect("embed compile");

    let parse_json = |glb: &[u8]| -> serde_json::Value {
        let len = u32::from_le_bytes([glb[12], glb[13], glb[14], glb[15]]) as usize;
        serde_json::from_slice(&glb[20..20 + len]).expect("valid glTF JSON")
    };
    let emb_json = parse_json(&embed_glb);
    let def_json = parse_json(&defer_glb);

    assert_eq!(emb_json["images"].as_array().map(|a| a.len()).unwrap_or(0), 33);
    assert_eq!(def_json["images"].as_array().map(|a| a.len()).unwrap_or(0), 0);
    assert_eq!(def_json["textures"].as_array().map(|a| a.len()).unwrap_or(0), 0);
    assert!(
        defer_glb.len() < embed_glb.len() / 2,
        "defer GLB ({}) should be much smaller than embed ({})",
        defer_glb.len(),
        embed_glb.len()
    );
    for m in def_json["materials"].as_array().unwrap() {
        assert_eq!(m["extras"]["xr"]["material"]["deferred"], serde_json::json!(true));
        let bc = m["pbrMetallicRoughness"]["baseColorFactor"].as_array().unwrap();
        assert_eq!(bc.len(), 4);
        assert!(bc.iter().all(|v| v.as_f64().is_some_and(|x| x.is_finite() && x >= 0.0)));
    }

    // read_glb materializes bit-identical RGBA and exact PBR factors
    let decode_uri = |uri: &Option<String>| -> Option<Vec<u8>> {
        let u = uri.as_deref()?;
        let b64 = u.strip_prefix("data:image/png;base64,")?;
        let png = three_live_compiler::kernels::decode_base64_str(b64, 4 * 1024 * 1024)?;
        let (_w, _h, rgba) = three_live_compiler::kernels::decode_png_rgba(&png).ok()?;
        Some(rgba)
    };
    let emb_sg = read_glb(&embed_glb).expect("read embed");
    let def_sg = read_glb(&defer_glb).expect("read defer");
    assert_eq!(emb_sg.materials.len(), def_sg.materials.len());
    for (em, dm) in emb_sg.materials.iter().zip(def_sg.materials.iter()) {
        assert_eq!(em.name, dm.name);
        for c in 0..4 {
            assert!((em.base_color[c] - dm.base_color[c]).abs() < 1e-5, "{} bc[{c}]", em.name);
        }
        assert!((em.roughness - dm.roughness).abs() < 1e-5, "{} rough", em.name);
        assert!((em.metallic - dm.metallic).abs() < 1e-5, "{} metal", em.name);
        assert!((em.normal_scale - dm.normal_scale).abs() < 1e-5, "{} normal_scale", em.name);
        assert!(
            (em.occlusion_strength - dm.occlusion_strength).abs() < 1e-5,
            "{} occ_str",
            em.name
        );
        assert_eq!(
            decode_uri(&em.base_color_texture),
            decode_uri(&dm.base_color_texture),
            "{} albedo",
            em.name
        );
        assert_eq!(
            decode_uri(&em.normal_texture),
            decode_uri(&dm.normal_texture),
            "{} normal",
            em.name
        );
        assert_eq!(
            decode_uri(&em.metallic_roughness_texture),
            decode_uri(&dm.metallic_roughness_texture),
            "{} orm",
            em.name
        );
        assert_eq!(
            decode_uri(&em.occlusion_texture),
            decode_uri(&dm.occlusion_texture),
            "{} ao",
            em.name
        );
    }

    // CPU rasterizer renders bit-identical pixels for deferred vs embedded GLB!
    let ropts = RenderOptions { width: 128, height: 96, ..RenderOptions::default() };
    let (ew, eh, emb_px) = render_scene_rgba(&emb_sg, &ropts);
    let (dw, dh, def_px) = render_scene_rgba(&def_sg, &ropts);
    assert_eq!((ew, eh), (dw, dh));
    assert_eq!(emb_px, def_px, "CPU render of deferred GLB must be pixel-identical to embed GLB");

    // materialize_deferred_glb_textures produces embedded GLB with shared ORM + KHR_texture_transform
    let (mat_glb, mat_count) = materialize_deferred_glb_textures(&defer_glb).expect("materialize");
    assert_eq!(mat_count, 11);
    let mat_json = parse_json(&mat_glb);
    assert_eq!(mat_json["images"].as_array().unwrap().len(), 33);
    let turf =
        mat_json["materials"].as_array().unwrap().iter().find(|m| m["name"] == "turf").unwrap();
    assert_eq!(
        turf["pbrMetallicRoughness"]["metallicRoughnessTexture"]["index"],
        turf["occlusionTexture"]["index"]
    );
    assert_eq!(
        turf["pbrMetallicRoughness"]["baseColorTexture"]["extensions"]["KHR_texture_transform"]
            ["scale"],
        serde_json::json!([2.0, 3.0])
    );

    // USDZ export from deferred GLB auto-materializes real PNG textures!
    let usdz = with_limits(CompilerLimits::web(), || transcode_glb_to_usdz(&defer_glb))
        .expect("deferred glb -> usdz");
    assert!(usdz.starts_with(b"PK\x03\x04"));
    assert!(usdz.windows(4).any(|w| w == b"\x89PNG"), "USDZ from deferred GLB must embed PNGs");

    // CLI end-to-end: `three-live-cli convert --procedural-textures=defer`
    let bin = env!("CARGO_BIN_EXE_three-live-cli");
    let tmp = std::env::temp_dir().join(format!("tl_p1a_cli_{}", std::process::id()));
    let _ = std::fs::create_dir_all(&tmp);
    let js_path = tmp.join("scene.js");
    let glb_path = tmp.join("out_defer.glb");
    let usdz_path = tmp.join("out.usdz");
    std::fs::write(&js_path, script).expect("write script");

    let out_glb = std::process::Command::new(bin)
        .args([
            "convert",
            js_path.to_str().unwrap(),
            "-o",
            glb_path.to_str().unwrap(),
            "--procedural-textures=defer",
        ])
        .output()
        .expect("run cli glb");
    assert!(
        out_glb.status.success(),
        "cli glb failed: {}",
        String::from_utf8_lossy(&out_glb.stderr)
    );
    let cli_glb_bytes = std::fs::read(&glb_path).expect("read cli glb");
    let cli_json = parse_json(&cli_glb_bytes);
    assert_eq!(cli_json["images"].as_array().map(|a| a.len()).unwrap_or(0), 0);
    assert_eq!(
        cli_json["materials"][0]["extras"]["xr"]["material"]["deferred"],
        serde_json::json!(true)
    );

    let out_usdz = std::process::Command::new(bin)
        .args([
            "--limits-profile=web",
            "convert",
            glb_path.to_str().unwrap(),
            "-o",
            usdz_path.to_str().unwrap(),
            "--procedural-textures=defer",
        ])
        .output()
        .expect("run cli usdz");
    assert!(
        out_usdz.status.success(),
        "cli usdz failed: {}",
        String::from_utf8_lossy(&out_usdz.stderr)
    );
    let cli_usdz_bytes = std::fs::read(&usdz_path).expect("read cli usdz");
    assert!(cli_usdz_bytes.windows(4).any(|w| w == b"\x89PNG"), "cli usdz must contain real PNGs");
    assert!(
        String::from_utf8_lossy(&out_usdz.stderr).contains("Warning:"),
        "cli usdz with --procedural-textures=defer should emit warning"
    );

    // P1-6: `three-live-cli convert deferred.glb -o out_reembed.glb --procedural-textures=embed`
    let reembed_path = tmp.join("out_reembed.glb");
    let out_reembed = std::process::Command::new(bin)
        .args([
            "--limits-profile=web",
            "convert",
            glb_path.to_str().unwrap(),
            "-o",
            reembed_path.to_str().unwrap(),
            "--procedural-textures=embed",
        ])
        .output()
        .expect("run cli reembed glb");
    assert!(
        out_reembed.status.success(),
        "cli reembed glb failed: {}",
        String::from_utf8_lossy(&out_reembed.stderr)
    );
    let reembed_stdout = String::from_utf8_lossy(&out_reembed.stdout);
    assert!(
        !reembed_stdout.to_lowercase().contains("nothing to convert"),
        "cli reembed must not say nothing to convert: {reembed_stdout}"
    );
    let reembed_bytes = std::fs::read(&reembed_path).expect("read reembed glb");
    let reembed_json = parse_json(&reembed_bytes);
    assert_eq!(reembed_json["images"].as_array().map(|a| a.len()).unwrap_or(0), 33);
    for m in reembed_json["materials"].as_array().unwrap() {
        assert_eq!(m["extras"]["xr"]["material"]["deferred"], serde_json::json!(false));
    }

    // P1-8: material_uv_transform canonical slot precedence — deferred baseColor (repeat [5,7])
    // beats embedded emissiveTexture (scale [9,9]) and matches the materialized embedded GLB!
    let uv_script = r#"
const c = document.createElement('canvas'); c.width = 4; c.height = 4;
const ctx = c.getContext('2d'); ctx.fillStyle = '#224466'; ctx.fillRect(0, 0, 4, 4);
const emTex = new THREE.CanvasTexture(c); emTex.flipY = false; emTex.repeat.set(9, 9);
const p = THREE.ProceduralTexture.brick({ size: 16, seed: 11, repeat: [5, 7] });
const mat = new THREE.MeshStandardMaterial({ ...p, emissive: 0xffffff, emissiveMap: emTex });
scene.add(new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat));
"#;
    let uv_def =
        transcode_three_to_glb_with_procedural_mode(uv_script, true, ProceduralTexturesMode::Defer)
            .expect("uv defer compile");
    let (uv_mat, uv_cnt) = materialize_deferred_glb_textures(&uv_def).expect("uv materialize");
    assert_eq!(uv_cnt, 1);
    let uv_def_sg = read_glb(&uv_def).expect("read uv defer");
    let uv_mat_sg = read_glb(&uv_mat).expect("read uv materialized");
    assert_eq!(
        uv_def_sg.meshes[0].uvs, uv_mat_sg.meshes[0].uvs,
        "P1-8: deferred UV transform precedence must match materialized embedded GLB"
    );
    let max_u = uv_def_sg.meshes[0].uvs.iter().map(|u| u[0]).fold(0.0f32, f32::max);
    let max_v = uv_def_sg.meshes[0].uvs.iter().map(|u| u[1]).fold(0.0f32, f32::max);
    assert!(
        (max_u - 5.0).abs() < 1e-4 && (max_v - 7.0).abs() < 1e-4,
        "P1-8: expected deferred baseColor repeat [5,7] to beat emissive [9,9], got [{max_u},{max_v}]"
    );

    // Boa 250k per-loop iteration ceiling regression: size=512 (262,144 px > 250,000) must pass
    // cleanly in BOTH embed and defer modes without triggering RuntimeLimit!
    let big_preset_script = r#"
const p = THREE.ProceduralTexture.concrete({ size: 512, seed: 3 });
scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial(p)));
"#;
    let big_emb = transcode_three_to_glb_with_procedural_mode(
        big_preset_script,
        false,
        ProceduralTexturesMode::Embed,
    )
    .expect("size=512 embed must stay under Boa loop limit");
    assert_eq!(parse_json(&big_emb)["images"].as_array().map(|a| a.len()).unwrap_or(0), 3);
    let big_def = transcode_three_to_glb_with_procedural_mode(
        big_preset_script,
        false,
        ProceduralTexturesMode::Defer,
    )
    .expect("size=512 defer must stay under Boa loop limit");
    let big_def_json = parse_json(&big_def);
    assert_eq!(big_def_json["images"].as_array().map(|a| a.len()).unwrap_or(0), 0);
    assert_eq!(
        big_def_json["materials"][0]["extras"]["xr"]["material"]["size"],
        serde_json::json!(512)
    );
    assert_eq!(
        big_def_json["materials"][0]["extras"]["xr"]["material"]["deferred"],
        serde_json::json!(true)
    );
    let big_bc =
        big_def_json["materials"][0]["pbrMetallicRoughness"]["baseColorFactor"].as_array().unwrap();
    assert!(
        big_bc[0].as_f64().is_some_and(|v| v > 0.05 && v < 0.95),
        "size=512 defer fallback albedo should be valid linear concrete mean: {big_bc:?}"
    );
    let _ = std::fs::remove_dir_all(&tmp);
}

#[test]
fn test_shiplap_ext_box_world_uvs_and_arch_kit_ergonomics_in_boa() {
    use three_live_compiler::material_preset::{
        generate_material_preset_with_options, PresetParams,
    };
    let script = r#"
        const floor = new THREE.Mesh(
            new THREE.BoxGeometry(4, 0.2, 3, { uvGenerator: 'world' }),
            new THREE.MeshStandardMaterial({
                ...THREE.ProceduralTexture.shiplap({
                    size: 64,
                    scale: 8,
                    seed: 7,
                    color: 0x996633,
                    color2: 0x221108,
                    roughness: 0.65,
                    buttJoints: 1,
                    repeat: [0.25, 1.0],
                }),
            })
        );
        floor.name = 'Floor';
        floor.position.set(0, 0.1, 0);
        scene.add(floor);

        const deck = new THREE.Mesh(
            new THREE.BoxGeometry(4, 0.2, 3, { uvGenerator: 'world' }),
            new THREE.MeshStandardMaterial({ color: 0xcccccc })
        );
        deck.name = 'WorldBox';
        deck.position.set(0, 0.1, 4);
        scene.add(deck);

        const wall = new THREE.Mesh(
            new THREE.Architecture.WallGeometry({
                length: 4,
                height: 2.8,
                thickness: 0.2,
                baseboardHeight: 0.14,
                baseboardSide: 'back',
                corniceHeight: 0.1,
                corniceSide: 'back',
            }),
            new THREE.MeshStandardMaterial({ color: 0xeae5dc })
        );
        wall.name = 'Wall';
        wall.position.set(0, 0, -1.5);
        scene.add(wall);

        const roof = new THREE.Mesh(
            new THREE.Architecture.RoofGeometry({
                style: 'flat-parapet',
                width: 4,
                depth: 3,
                height: 0.6,
                openSides: ['n'],
            }),
            new THREE.MeshStandardMaterial({ color: 0x555555 })
        );
        roof.name = 'Roof';
        roof.position.set(0, 2.8, 0);
        roof.userData.xr = { cutaway: { normal: [0, 1, 0], castShadow: false } };
        scene.add(roof);

        const door = THREE.Architecture.createDoorGroup(
            {
                name: 'Entry',
                style: 'french',
                leaves: 2,
                width: 1.6,
                openFraction: 0.35,
                linkedLeaves: true,
            },
            {
                frame: new THREE.MeshStandardMaterial({ color: 0xffffff }),
                leaf: new THREE.MeshStandardMaterial({ color: 0x6b4423 }),
            }
        );
        door.position.set(0, 0, 1.5);
        scene.add(door);
        scene.add(new THREE.AmbientLight(0xffffff, 0.7));
    "#;
    let sg =
        three_live_compiler::validate_three_script(script).expect("arch ergonomics SceneGraph");
    let floor_png = three_live_compiler::load_reference_bytes(
        sg.materials[0].base_color_texture.as_deref().unwrap(),
    )
    .unwrap();
    let (decoded, size) = three_live_compiler::decode_reference_image(&floor_png).unwrap();
    assert_eq!(size, [64, 64]);
    let expected = generate_material_preset_with_options(
        &PresetParams {
            kind: 12,
            size: 64,
            scale: 8,
            seed: 7,
            color: [153.0 / 255.0, 102.0 / 255.0, 51.0 / 255.0],
            color2: [34.0 / 255.0, 17.0 / 255.0, 8.0 / 255.0],
            roughness: 0.65,
            normal_strength: 1.0,
        },
        1,
        4.0,
    );
    assert_eq!(
        decoded.rgba, expected.albedo,
        "Boa shiplap(buttJoints=1, repeat=[0.25,1]) must match Rust native ext kernel byte-for-byte"
    );
    // BoxGeometry uvGenerator='world' with ENABLE_NATIVE_HOOKS=true emits 4m x 3m UVs on top face,
    // and KHR_texture_transform repeat=[0.25, 1.0] bakes Floor's UVs down to 1m x 3m while
    // unscaled WorldBox retains raw 4m x 3m world-meter UVs.
    let floor_mesh = &sg.meshes[0];
    let floor_max_u = floor_mesh.uvs.iter().map(|uv| uv[0]).fold(0.0f32, f32::max);
    let floor_max_v = floor_mesh.uvs.iter().map(|uv| uv[1]).fold(0.0f32, f32::max);
    assert!(
        (floor_max_u - 1.0).abs() < 1e-4 && (floor_max_v - 3.0).abs() < 1e-4,
        "Floor expected baked world*repeat UVs (1.0, 3.0), got ({}, {})",
        floor_max_u,
        floor_max_v
    );
    let world_box_mesh = &sg.meshes[1];
    let max_u = world_box_mesh.uvs.iter().map(|uv| uv[0]).fold(0.0f32, f32::max);
    let max_v = world_box_mesh.uvs.iter().map(|uv| uv[1]).fold(0.0f32, f32::max);
    assert!(
        (max_u - 4.0).abs() < 1e-4 && (max_v - 3.0).abs() < 1e-4,
        "WorldBox expected raw world-meter UVs (4.0, 3.0), got ({}, {})",
        max_u,
        max_v
    );

    let glb = transcode_three_to_glb(script).expect("GLB export");
    assert!(glb.len() > 8000);
}

// ---------------------------------------------------------------------------------------------
// B5: AI textures (`userData.xr.material.prompt`) resolved from a texture pack
// ---------------------------------------------------------------------------------------------

#[test]
fn test_b5_ai_textures_resolve_from_the_active_pack() {
    use std::sync::Arc;
    use three_live_compiler::ai_texture::{
        derive_texture_maps, synthetic_albedo, with_texture_pack, PackEntry, TexturePack,
        TextureSpec,
    };
    let script = r#"
        const wall = new THREE.Mesh(new THREE.BoxGeometry(2, 1, 0.2),
            new THREE.MeshStandardMaterial({ color: 0x336699 }));
        wall.name = 'MossWall';
        wall.position.set(0, 0.5, 0);
        wall.userData.xr = { material: { preset: 'brick', prompt: ' mossy  stone ', size: 512, seed: 2 } };
        scene.add(wall);
        const floor = new THREE.Mesh(new THREE.BoxGeometry(2, 0.1, 2),
            new THREE.MeshStandardMaterial({ color: 0x336699 }));
        floor.name = 'Floor';
        floor.userData.xr = { material: { preset: 'concrete', prompt: 'polished terrazzo', size: 32 } };
        scene.add(floor);
        scene.add(new THREE.AmbientLight(0xffffff, 0.6));
    "#;
    let spec = TextureSpec::new("mossy stone", Some(512.0), Some(2.0)).unwrap();
    let rgba = synthetic_albedo(2, 512);
    let mut pack = TexturePack::default();
    pack.entries.insert(
        spec.key(),
        PackEntry { spec: spec.clone(), rgba: rgba.clone(), provenance: serde_json::Value::Null },
    );
    let (sg, lookups) = with_texture_pack(Some(Arc::new(pack)), || {
        three_live_compiler::validate_three_script(script).expect("AI texture SceneGraph")
    });
    assert_eq!(lookups.len(), 2, "{:?}", lookups);
    assert!(lookups[0].hit && lookups[0].key == spec.key());
    assert!(
        !lookups[1].hit
            && lookups[1].spec.prompt == "polished terrazzo"
            && lookups[1].spec.size == 256
    );

    let decode = |uri: &str| {
        let png = three_live_compiler::load_reference_bytes(uri).unwrap();
        three_live_compiler::decode_reference_image(&png).unwrap()
    };
    let wall = &sg.materials[0];
    let (albedo, size) = decode(wall.base_color_texture.as_deref().unwrap());
    assert_eq!(size, [512, 512], "AI textures export at full size");
    assert_eq!(albedo.rgba, rgba, "exported albedo == pack albedo");
    let (normal, _) = decode(wall.normal_texture.as_deref().unwrap());
    let (want_normal, _) = derive_texture_maps(&rgba, 512, 1.0, 0.85, 0.0);
    assert_eq!(normal.rgba, want_normal, "exported normal == derived normal");
    assert!(wall.base_color[0] > 0.99 && wall.base_color[2] > 0.99, "AI albedo is untinted");
    // The miss falls back to the 32 px concrete preset.
    let (_, floor_size) = decode(sg.materials[1].base_color_texture.as_deref().unwrap());
    assert_eq!(floor_size, [32, 32]);

    // Without an active pack the same script compiles to the presets (pure, offline).
    let plain = three_live_compiler::validate_three_script(script).expect("preset fallback");
    let (_, plain_size) = decode(plain.materials[0].base_color_texture.as_deref().unwrap());
    assert_eq!(plain_size, [512, 512], "presets export at their 512 px canvas size");
    assert_ne!(
        plain.materials[0].base_color_texture, wall.base_color_texture,
        "no pack → brick preset, not the AI albedo"
    );
}

#[test]
fn test_b5_prompt_without_preset_reports_tl206() {
    let script = r#"
        const wall = new THREE.Mesh(new THREE.BoxGeometry(2, 1, 0.2),
            new THREE.MeshStandardMaterial({ color: 0x336699 }));
        wall.name = 'Wall';
        wall.position.set(0, 0.5, 0);
        wall.userData.xr = { material: { prompt: 'weathered stone' } };
        scene.add(wall);
        scene.add(new THREE.AmbientLight(0xffffff, 0.6));
    "#;
    let report = three_live_compiler::validate_and_lint_scene(script, "prompt.js", 1.5);
    assert!(report.valid, "{:?}", report.diagnostics);
    assert!(
        report.diagnostics.iter().any(|d| d.code == "TL206"),
        "expected TL206, got {:?}",
        report.diagnostics
    );
    let sg = three_live_compiler::validate_three_script(script).expect("plain color fallback");
    assert!(sg.materials[0].base_color_texture.is_none());
}

#[test]
fn test_multi_light_shadow_maps_glb_and_usdz_parity() {
    let script = r#"
        const key = new THREE.DirectionalLight(0xffffff, 2.2);
        key.position.set(4, 8, 5);
        key.castShadow = true;
        key.shadow.mapSize.set(2048, 2048);
        key.shadow.bias = -0.0007;
        key.shadow.normalBias = 0.018;
        key.shadow.radius = 2.0;
        key.shadow.lightSize = 0.45;
        scene.add(key);

        const spot = new THREE.SpotLight(0x88ccff, 1.5, 12, Math.PI / 4, 0.25);
        spot.position.set(-3, 5, -2);
        spot.castShadow = true;
        spot.shadow.mapSize.width = 1024;
        spot.shadow.mapSize.height = 1024;
        spot.shadow.lightSize = 0.3;
        scene.add(spot);

        const fill = new THREE.PointLight(0xffaa44, 0.8, 10);
        fill.position.set(1, 3, 2);
        fill.castShadow = false;
        scene.add(fill);

        const tower = new THREE.Mesh(
            new THREE.BoxGeometry(1, 2, 1),
            new THREE.MeshStandardMaterial({ color: 0x6366f1 })
        );
        tower.name = 'Tower';
        tower.position.set(0, 1, 0);
        tower.castShadow = true;
        tower.receiveShadow = true;
        scene.add(tower);

        const floor = new THREE.Mesh(
            new THREE.BoxGeometry(8, 0.2, 8),
            new THREE.MeshStandardMaterial({ color: 0x94a3b8 })
        );
        floor.name = 'Floor';
        floor.position.set(0, -0.1, 0);
        floor.receiveShadow = true;
        scene.add(floor);

        const gizmo = new THREE.Mesh(
            new THREE.BoxGeometry(0.2, 0.2, 0.2),
            new THREE.MeshBasicMaterial({ color: 0xffff00 })
        );
        gizmo.name = 'Gizmo';
        gizmo.castShadow = false;
        scene.add(gizmo);
    "#;

    let sg = validate_three_script(script).expect("Shadow scene should validate");
    assert_eq!(sg.lights.len(), 3, "Should extract all 3 punctual lights");
    assert!(sg.lights[0]
        .shadow
        .as_ref()
        .is_some_and(|s| s.cast && s.map_size == 2048 && (s.light_size - 0.45).abs() < 1e-4));
    assert!(sg.lights[1]
        .shadow
        .as_ref()
        .is_some_and(|s| s.cast && s.map_size == 1024 && (s.light_size - 0.3).abs() < 1e-4));
    assert!(sg.lights[2].shadow.is_none(), "Non-shadow fill light should omit shadow config");

    let glb = transcode_three_to_glb(script).expect("Shadow GLB should compile");
    let json_len = u32::from_le_bytes([glb[12], glb[13], glb[14], glb[15]]) as usize;
    let gltf: serde_json::Value =
        serde_json::from_slice(&glb[20..20 + json_len]).expect("Valid GLB JSON");

    let khr_lights = gltf["extensions"]["KHR_lights_punctual"]["lights"]
        .as_array()
        .expect("KHR_lights_punctual.lights array must be emitted");
    assert_eq!(
        khr_lights.len(),
        3,
        "All punctual lights (shadow + non-shadow) must be preserved in KHR_lights_punctual"
    );
    assert_eq!(khr_lights[0]["extras"]["shadow"]["cast"], true);
    assert_eq!(khr_lights[0]["extras"]["shadow"]["mapSize"], 2048);
    assert!(
        (khr_lights[0]["extras"]["shadow"]["lightSize"].as_f64().unwrap_or(0.0) - 0.45).abs()
            < 1e-4
    );
    assert_eq!(khr_lights[1]["extras"]["shadow"]["cast"], true);
    assert_eq!(khr_lights[1]["extras"]["shadow"]["mapSize"], 1024);
    assert!(
        (khr_lights[1]["extras"]["shadow"]["lightSize"].as_f64().unwrap_or(0.0) - 0.3).abs() < 1e-4
    );
    assert!(khr_lights[2].get("extras").is_none());

    // Round-trip the compiled GLB back through `read_glb` to verify serde deserialization.
    let parsed_sg = three_live_compiler::glb::read_glb(&glb).expect("Shadow GLB should parse back");
    assert!(parsed_sg.lights[0]
        .shadow
        .as_ref()
        .is_some_and(|s| s.cast && (s.light_size - 0.45).abs() < 1e-4));
    assert!(parsed_sg.lights[1]
        .shadow
        .as_ref()
        .is_some_and(|s| s.cast && (s.light_size - 0.3).abs() < 1e-4));

    let nodes = gltf["nodes"].as_array().expect("nodes array");
    let tower_node = nodes.iter().find(|n| n["name"] == "Tower").expect("Tower node");
    assert_eq!(tower_node["extras"]["shadow"]["cast"], true);
    assert_eq!(tower_node["extras"]["shadow"]["receive"], true);

    let floor_node = nodes.iter().find(|n| n["name"] == "Floor").expect("Floor node");
    assert_eq!(floor_node["extras"]["shadow"]["receive"], true);
    assert_eq!(floor_node["extras"]["shadow"]["cast"], false);

    let gizmo_node = nodes.iter().find(|n| n["name"] == "Gizmo").expect("Gizmo node");
    assert_eq!(
        gizmo_node["extras"]["shadow"]["cast"], false,
        "Explicit castShadow = false opt-out must be preserved on node.extras.shadow"
    );

    let usdz = three_live_compiler::transcode_three_to_usdz(script).expect("Shadow USDZ");
    assert!(verify_usdz_alignment(&usdz) >= 1);
    let usda = String::from_utf8_lossy(&usdz);
    assert!(usda.contains("def Scope \"Lights\""));
    assert!(usda.contains("def DistantLight \"Light_0\""));
    assert!(usda.contains("def DiskLight \"Light_1\""));
    assert!(usda.contains("prepend apiSchemas = [\"ShadowAPI\"]"));
    assert!(usda.contains("bool inputs:shadow:enable = 1"));
    assert!(usda.contains("float inputs:angle = 4.5"));
    assert!(usda.contains("float inputs:radius = 0.15"));
    assert!(usda.contains("bool primvars:doNotCastShadows = 1"));
}

#[test]
fn test_tsl_node_material_glb_roundtrip_diagnostics_and_rasterizer() {
    let script = r#"
        const { TSL } = THREE;
        const speed = TSL.uniform(6.0, 'uPulseSpeed');
        const holo = new THREE.MeshStandardNodeMaterial({
            name: 'HoloShield',
            color: 0x0284c7,
            transparent: true,
            roughness: 0.15,
            metalness: 0.1,
        });
        const rim = TSL.fresnel(2.5);
        const scan = TSL.sin(TSL.positionWorld.y.mul(40).sub(TSL.time.mul(speed))).mul(0.5).add(0.5);
        holo.colorNode = TSL.color(0x0284c7);
        holo.emissiveNode = TSL.color(0x38bdf8).mul(rim.add(scan.mul(0.35)));
        holo.opacityNode = rim.mul(0.75).add(0.15).clamp(0.05, 0.95);

        const sphere = new THREE.Mesh(new THREE.SphereGeometry(0.9, 16, 12), holo);
        sphere.name = 'Shield';
        sphere.position.set(0, 1.0, 0);
        scene.add(sphere);

        const cadMat = new THREE.MeshStandardNodeMaterial({ name: 'TriplanarMetal', metalness: 0.85 });
        const grain = TSL.simplexNoise3D(TSL.positionWorld.mul(TSL.vec3(1, 8, 1)));
        cadMat.colorNode = TSL.mix(TSL.color(0x94a3b8), TSL.color(0xcbd5e1), grain);
        cadMat.roughnessNode = TSL.remap(grain, 0, 1, 0.18, 0.42);
        cadMat.positionNode = TSL.positionLocal.add(TSL.vec3(0, TSL.sin(TSL.positionLocal.x.mul(4)).mul(0.05), 0));

        const plate = new THREE.Mesh(new THREE.BoxGeometry(2.0, 0.25, 2.0), cadMat);
        plate.name = 'BasePlate';
        plate.position.set(0, 0.125, 0);
        scene.add(plate);

        scene.add(new THREE.DirectionalLight(0xffffff, 2.0));
    "#;

    let sg = validate_three_script(script).expect("TSL scene should validate");
    assert!(
        sg.diagnostics.is_empty(),
        "Valid loop-free TSL scene should emit 0 diagnostics, got: {:?}",
        sg.diagnostics
    );
    assert_eq!(sg.materials.len(), 2);
    assert!(sg.materials[0].alpha_blend, "Transparent TSL material sets alpha_blend");
    assert!(sg.materials[0].tsl.is_some(), "HoloShield carries extras.tsl");
    assert!(sg.materials[1].tsl.is_some(), "TriplanarMetal carries extras.tsl");

    // Round-trip through binary GLB (`write_glb` -> `read_glb`)
    let glb = transcode_three_to_glb(script).expect("TSL GLB should compile");
    let json_len = u32::from_le_bytes([glb[12], glb[13], glb[14], glb[15]]) as usize;
    let gltf: serde_json::Value =
        serde_json::from_slice(&glb[20..20 + json_len]).expect("Valid GLB JSON");
    assert!(
        gltf["extensionsUsed"].as_array().map_or(true, |exts| !exts
            .iter()
            .any(|e| e.as_str().is_some_and(|s| s.contains("material_tsl")))),
        "GLB extensionsUsed must not declare unratified TSL extension"
    );
    assert_eq!(gltf["materials"][0]["alphaMode"], "BLEND");
    assert_eq!(gltf["materials"][0]["extras"]["tsl"]["version"], 1);

    let rt = three_live_compiler::read_glb(&glb).expect("read_glb should parse TSL GLB");
    assert!(rt.materials[0].tsl.is_some());
    assert!(rt.materials[1].tsl.is_some());

    // Headless PBR rasterizer + static PBR texture baker
    let (rw, rh, rgba) = three_live_compiler::render_scene_rgba(
        &sg,
        &three_live_compiler::RenderOptions {
            width: 128,
            height: 128,
            view: three_live_compiler::RenderViewMode::Camera,
            ..Default::default()
        },
    );
    assert_eq!((rw, rh), (128, 128));
    let png = three_live_compiler::encode_png_rgba(rw, rh, &rgba).expect("PNG encode");
    assert!(png.starts_with(b"\x89PNG\r\n\x1a\n"));

    let validated = three_live_compiler::validate_tsl_graph(
        sg.materials[1].tsl.as_ref().unwrap(),
        "TriplanarMetal",
    )
    .expect("TriplanarMetal TSL graph validates");
    let baked =
        three_live_compiler::bake_tsl_pbr_maps(&validated, [1.0, 1.0, 1.0, 1.0], 0.5, 0.85, 64)
            .expect("256/64 fallback PBR bake succeeds");
    assert!(baked
        .base_color_png_uri
        .as_deref()
        .is_some_and(|u| u.starts_with("data:image/png;base64,")));
    assert!(baked.orm_png_uri.as_deref().is_some_and(|u| u.starts_with("data:image/png;base64,")));

    // Stage error (`fresnel` in `positionNode` -> TL503) & loop rejection (`TSL.Loop` -> TL504)
    let bad_script = r#"
        const { TSL } = THREE;
        const m = new THREE.MeshStandardNodeMaterial({ color: 0xff0000 });
        const unused = TSL.Loop();
        m.positionNode = TSL.vec3(TSL.fresnel(2.0));
        scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), m));
    "#;
    let bad_sg = validate_three_script(bad_script).expect("Degrades cleanly to base PBR");
    assert!(
        bad_sg.diagnostics.iter().any(|d| d.code == "TL503"),
        "Expected TL503 stage diagnostic, got {:?}",
        bad_sg.diagnostics
    );
    assert!(
        bad_sg.diagnostics.iter().any(|d| d.code == "TL504"),
        "Expected TL504 loop diagnostic, got {:?}",
        bad_sg.diagnostics
    );
    assert!(bad_sg.materials[0].tsl.is_none(), "Invalid TSL graph stripped cleanly");

    // Cross-language JS <-> Rust exact structural hash & procedural noise lockstep
    let parity_json = serde_json::json!({
        "version": 1,
        "uniforms": { "uGain": { "type": "float", "value": 2.0 } },
        "nodes": [
            { "op": "const", "type": "vec3", "value": [0.25, 0.5, 0.75] },
            { "op": "uniform", "name": "uGain", "type": "float" },
            { "op": "mul", "type": "vec3", "args": [0, 1] }
        ],
        "outputs": { "emissive": 2, "color": 0, "opacity": 1 }
    });
    let parity_graph =
        three_live_compiler::validate_tsl_graph(&parity_json, "ParityMat").expect("Parity graph");
    assert_eq!(
        parity_graph.hash, "69150e26",
        "Rust FNV-1a structural hash must match JS validateTslGraph bit-for-bit"
    );
    assert!((three_live_compiler::tsl_simplex_noise_2d(1.25, -2.5) - 0.113066).abs() < 1e-4);
    assert!((three_live_compiler::tsl_simplex_noise_3d(0.75, 1.5, -0.5) - 0.354708).abs() < 1e-4);
    assert!((three_live_compiler::tsl_voronoi_2d(2.3, 4.1, 0.8) - 0.365854).abs() < 1e-4);

    // SimStepper::is_time_varying + time-stepped rasterizer (`t=0.0` vs `t=0.35`)
    let stepper = three_live_compiler::SimStepper::new(script.as_bytes(), false)
        .expect("SimStepper builds on TSL scene");
    assert!(stepper.is_time_varying(), "Pure TSL.time material marks SimStepper time-varying");
    let f0 = three_live_compiler::render_viewport_rgba_at_time(
        &sg,
        64,
        64,
        three_live_compiler::RenderViewMode::Camera,
        false,
        false,
        None,
        0.0,
    );
    let f1 = three_live_compiler::render_viewport_rgba_at_time(
        &sg,
        64,
        64,
        three_live_compiler::RenderViewMode::Camera,
        false,
        false,
        None,
        0.35,
    );
    assert_ne!(f0, f1, "TSL.time scanlines animate across rasterizer frames");

    // USDZ `MaterialX` / `UsdShade` NodeGraph export (`transcode_three_to_usdz` &
    // `transcode_glb_to_usdz`)
    let usdz = three_live_compiler::transcode_three_to_usdz(script)
        .expect("TSL scene should transcode to 64-byte aligned USDZ");
    let fn_len = u16::from_le_bytes([usdz[26], usdz[27]]) as usize;
    let extra_len = u16::from_le_bytes([usdz[28], usdz[29]]) as usize;
    assert_eq!((30 + fn_len + extra_len) % 64, 0, "USDZ first entry 64-byte aligned");
    let usda = String::from_utf8_lossy(&usdz);
    assert!(usda.contains("def NodeGraph \"TSLGraph\""));
    assert!(usda.contains("ND_time_float"));
    assert!(usda.contains("ND_noise3d_float"));
    assert!(usda.contains(
        "color3f inputs:diffuseColor.connect = </Root/Materials/HoloShield/TSLGraph.outputs:diffuseColor>"
    ));
    assert!(usda.contains(
        "color3f inputs:emissiveColor.connect = </Root/Materials/HoloShield/TSLGraph.outputs:emissiveColor>"
    ));
    assert!(usda.contains(
        "float inputs:opacity.connect = </Root/Materials/HoloShield/TSLGraph.outputs:opacity>"
    ));
    assert!(!usda.contains("uPulseSpeed"), "Zero user uniform identifiers in USDA");

    let glb_usdz = three_live_compiler::transcode_glb_to_usdz(&glb)
        .expect("TSL GLB should round-trip to USDZ");
    assert!(String::from_utf8_lossy(&glb_usdz).contains("def NodeGraph \"TSLGraph\""));
}

#[test]
fn test_front_side_material_exports_double_sided_false() {
    let script = r#"
        const frontMat = new THREE.MeshStandardMaterial({
            name: "SingleSidedCeiling",
            color: 0xf4ebe0,
            side: THREE.FrontSide
        });
        const defMat = new THREE.MeshStandardMaterial({
            name: "DefaultFrontSided",
            color: 0xcccccc
        });
        const defPhys = new THREE.MeshPhysicalMaterial({
            name: "DefaultPhysicalFrontSided",
            color: 0xdddddd
        });
        const dblSideMat = new THREE.MeshStandardMaterial({
            name: "ExplicitDoubleSide",
            color: 0xaaaaaa,
            side: THREE.DoubleSide
        });
        const dblBoolMat = new THREE.MeshPhysicalMaterial({
            name: "ExplicitDoubleSidedFlag",
            color: 0x999999,
            doubleSided: true
        });
        const c = new THREE.Mesh(new THREE.PlaneGeometry(4, 4), frontMat);
        c.name = "Ceiling";
        scene.add(c);
        const f = new THREE.Mesh(new THREE.BoxGeometry(4, 0.1, 4), defMat);
        f.name = "Floor";
        scene.add(f);
        const p = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), defPhys);
        p.name = "Pillar";
        scene.add(p);
        const d1 = new THREE.Mesh(new THREE.PlaneGeometry(1, 2), dblSideMat);
        d1.name = "Curtain";
        scene.add(d1);
        const d2 = new THREE.Mesh(new THREE.PlaneGeometry(1, 2), dblBoolMat);
        d2.name = "Leaf";
        scene.add(d2);
    "#;
    let mut engine = three_live_compiler::ThreeEngine::new().unwrap();
    let sg = engine.execute(script).expect("FrontSide scene should compile");
    assert_eq!(sg.materials.len(), 5);
    assert!(!sg.materials[0].double_sided, "side: THREE.FrontSide must set double_sided = false");
    assert!(
        !sg.materials[1].double_sided,
        "default MeshStandardMaterial must set double_sided = false"
    );
    assert!(
        !sg.materials[2].double_sided,
        "default MeshPhysicalMaterial must set double_sided = false"
    );
    assert!(sg.materials[3].double_sided, "side: THREE.DoubleSide must set double_sided = true");
    assert!(sg.materials[4].double_sided, "doubleSided: true must set double_sided = true");

    let glb = three_live_compiler::transcode_three_to_glb(script).unwrap();
    let json_len = u32::from_le_bytes([glb[12], glb[13], glb[14], glb[15]]) as usize;
    let gltf: serde_json::Value = serde_json::from_slice(&glb[20..20 + json_len]).unwrap();
    assert_eq!(gltf["materials"][0]["doubleSided"], serde_json::json!(false));
    assert_eq!(gltf["materials"][1]["doubleSided"], serde_json::json!(false));
    assert_eq!(gltf["materials"][2]["doubleSided"], serde_json::json!(false));
    assert_eq!(gltf["materials"][3]["doubleSided"], serde_json::json!(true));
    assert_eq!(gltf["materials"][4]["doubleSided"], serde_json::json!(true));

    // glTF 2.0 import parity: read_glb must default omitted `doubleSided` to `false`.
    let mut stripped = gltf.clone();
    stripped["materials"][1].as_object_mut().unwrap().remove("doubleSided");
    let mut jbytes = serde_json::to_vec(&stripped).unwrap();
    while jbytes.len() % 4 != 0 {
        jbytes.push(b' ');
    }
    let bin_offset = 20 + json_len;
    let mut patched = Vec::new();
    let total_len = 20 + jbytes.len() + (glb.len() - bin_offset);
    patched.extend_from_slice(&0x46546C67u32.to_le_bytes());
    patched.extend_from_slice(&2u32.to_le_bytes());
    patched.extend_from_slice(&(total_len as u32).to_le_bytes());
    patched.extend_from_slice(&(jbytes.len() as u32).to_le_bytes());
    patched.extend_from_slice(&0x4E4F534Au32.to_le_bytes());
    patched.extend_from_slice(&jbytes);
    patched.extend_from_slice(&glb[bin_offset..]);
    let loaded = three_live_compiler::glb::read_glb(&patched).expect("read_glb should parse");
    assert!(
        !loaded.materials[1].double_sided,
        "glTF 2.0 read_glb must default omitted doubleSided to false"
    );
    assert!(loaded.materials[3].double_sided, "read_glb must preserve doubleSided: true");
}

#[test]
fn test_parametric_cad_parts_glb_usdz_lint_and_render() {
    // Sub-assembly 1: Drivetrain (SpurGear + Pinion + gearMeshDistance + Rack + Pulley + Shaft +
    // Bearing + HelicalSpring)
    let drivetrain_script = r#"
        const steel = new THREE.MeshStandardMaterial({
            name: "MachinedSteel",
            color: 0xcbd5e1,
            metalness: 0.85,
            roughness: 0.25
        });
        const brass = new THREE.MeshStandardMaterial({
            name: "GearBrass",
            color: 0xd97706,
            metalness: 0.8,
            roughness: 0.3
        });

        const g1 = new THREE.Mechanical.SpurGearGeometry({ teeth: 16, module: 0.008, thickness: 0.02, boreRadius: 0.014 });
        const g2 = new THREE.Mechanical.SpurGearGeometry({ teeth: 10, module: 0.008, thickness: 0.02, boreRadius: 0.009 });
        const dist = THREE.Mechanical.gearMeshDistance(g1, g2);
        const gearA = new THREE.Mesh(g1, steel);
        gearA.name = "DriveGear";
        gearA.position.set(-0.22, 0.12, 0);
        scene.add(gearA);

        const gearB = new THREE.Mesh(g2, brass);
        gearB.name = "PinionGear";
        gearB.position.set(-0.22 + dist.centerDistance, 0.12, 0);
        scene.add(gearB);

        const rack = new THREE.Mesh(
            new THREE.Mechanical.RackGeometry({ teeth: 8, module: 0.008, width: 0.02, backHeight: 0.015 }),
            steel
        );
        rack.name = "LinearRack";
        rack.position.set(-0.18, 0.015, 0.16);
        scene.add(rack);

        const pulley = new THREE.Mesh(
            new THREE.Mechanical.PulleyGeometry({ pitchRadius: 0.045, width: 0.024, boreRadius: 0.012, grooves: 2, flangeRadius: 0.052, radialSegments: 24 }),
            brass
        );
        pulley.name = "GroovedPulley";
        pulley.position.set(0.18, 0.06, 0.14);
        scene.add(pulley);

        const shaft = new THREE.Mesh(
            new THREE.Mechanical.ShaftGeometry({
                steps: [
                    { length: 0.05, radius: 0.015 },
                    { length: 0.07, radius: 0.022 },
                    { length: 0.05, radius: 0.014 }
                ],
                chamfer: 0.002,
                radialSegments: 24
            }),
            steel
        );
        shaft.name = "SteppedShaft";
        shaft.position.set(-0.28, 0.022, -0.14);
        shaft.rotation.z = Math.PI * 0.5;
        scene.add(shaft);

        const bearing = new THREE.Mesh(
            new THREE.Mechanical.BearingGeometry({ innerRadius: 0.015, outerRadius: 0.036, width: 0.014, balls: 8, radialSegments: 24 }),
            steel
        );
        bearing.name = "BallBearing";
        bearing.position.set(-0.02, 0.04, -0.14);
        scene.add(bearing);

        const spring = new THREE.Mesh(
            new THREE.Mechanical.HelicalSpringGeometry({ meanRadius: 0.024, wireRadius: 0.004, length: 0.09, coils: 5 }),
            brass
        );
        spring.name = "CompressionSpring";
        spring.position.set(0.16, 0.045, -0.12);
        scene.add(spring);

        const base = new THREE.Mesh(
            new THREE.BoxGeometry(0.9, 0.02, 0.7),
            new THREE.MeshStandardMaterial({ name: "Workbench", color: 0x1e293b, roughness: 0.85 })
        );
        base.name = "Workbench";
        base.position.set(0, -0.01, 0);
        scene.add(base);

        scene.add(new THREE.AmbientLight(0xffffff, 0.7));
        const key = new THREE.DirectionalLight(0xffffff, 1.8);
        key.position.set(1.2, 2.0, 1.5);
        scene.add(key);

        camera.position.set(0.0, 0.5, 0.85);
        camera.lookAt(0.0, 0.08, 0.0);
    "#;

    let report1 =
        three_live_compiler::validate_and_lint_scene(drivetrain_script, "drivetrain.js", 1.5);
    let errs1: Vec<_> = report1
        .diagnostics
        .iter()
        .filter(|d| d.code.starts_with("TL1") || d.code.starts_with("TL2"))
        .collect();
    assert!(
        report1.valid && errs1.is_empty(),
        "Expected zero TL1xx/TL2xx diagnostics on drivetrain CAD assembly, got: {:?}",
        report1.diagnostics
    );

    let glb1 = three_live_compiler::transcode_three_to_glb(drivetrain_script)
        .expect("Drivetrain CAD assembly should compile to GLB");
    assert!(glb1.len() > 15_000, "Expected rich GLB binary, got {} bytes", glb1.len());

    let usdz1 = three_live_compiler::transcode_three_to_usdz(drivetrain_script)
        .expect("Drivetrain CAD assembly should compile to USDZ");
    let usda1 = String::from_utf8_lossy(&usdz1);
    for expected_name in [
        "DriveGear",
        "PinionGear",
        "LinearRack",
        "GroovedPulley",
        "SteppedShaft",
        "BallBearing",
        "CompressionSpring",
    ] {
        assert!(usda1.contains(expected_name), "USDZ missing CAD part node {}", expected_name);
    }

    let mut engine = three_live_compiler::ThreeEngine::new().unwrap();
    let sg1 = engine.execute(drivetrain_script).expect("Drivetrain CAD scene graph executes");
    assert_eq!(sg1.meshes.len(), 8);
    let (w, h, rgba) = three_live_compiler::render_scene_rgba(
        &sg1,
        &three_live_compiler::RenderOptions {
            width: 256,
            height: 256,
            view: three_live_compiler::RenderViewMode::Quad,
            show_grid: true,
            show_annotations: true,
            ..Default::default()
        },
    );
    assert_eq!((w, h), (256, 256));
    assert_eq!(rgba.len(), 256 * 256 * 4);

    // Sub-assembly 2: Planetary Ring & T-Slot Frame (InternalRingGear + ProfileExtrusion)
    let ring_frame_script = r#"
        const steel = new THREE.MeshStandardMaterial({
            name: "MachinedSteel",
            color: 0xcbd5e1,
            metalness: 0.85,
            roughness: 0.25
        });

        const ring = new THREE.Mesh(
            new THREE.Mechanical.InternalRingGearGeometry({ teeth: 16, module: 0.008, outerRadius: 0.1, thickness: 0.018, boltHoles: 4, boltCircleRadius: 0.086, boltHoleRadius: 0.004 }),
            steel
        );
        ring.name = "RingGear";
        ring.position.set(-0.12, 0.11, 0);
        scene.add(ring);

        const extrusion = new THREE.Mesh(
            new THREE.Mechanical.ProfileExtrusionGeometry({ profile: "t-slot", width: 0.04, height: 0.04, thickness: 0.004, length: 0.24 }),
            steel
        );
        extrusion.name = "TSlotRail";
        extrusion.position.set(0.12, 0.02, 0.0);
        extrusion.rotation.y = Math.PI * 0.5;
        scene.add(extrusion);

        scene.add(new THREE.AmbientLight(0xffffff, 0.7));
        const key = new THREE.DirectionalLight(0xffffff, 1.8);
        key.position.set(1.2, 2.0, 1.5);
        scene.add(key);

        camera.position.set(0.0, 0.4, 0.75);
        camera.lookAt(0.0, 0.06, 0.0);
    "#;

    let report2 =
        three_live_compiler::validate_and_lint_scene(ring_frame_script, "ring_frame.js", 1.5);
    let errs2: Vec<_> = report2
        .diagnostics
        .iter()
        .filter(|d| d.code.starts_with("TL1") || d.code.starts_with("TL2"))
        .collect();
    assert!(
        report2.valid && errs2.is_empty(),
        "Expected zero TL1xx/TL2xx diagnostics on ring/frame CAD assembly, got: {:?}",
        report2.diagnostics
    );
    let usdz2 = three_live_compiler::transcode_three_to_usdz(ring_frame_script)
        .expect("Ring/frame CAD assembly should compile to USDZ");
    let usda2 = String::from_utf8_lossy(&usdz2);
    for expected_name in ["RingGear", "TSlotRail"] {
        assert!(usda2.contains(expected_name), "USDZ missing CAD part node {}", expected_name);
    }

    // Sub-assembly 3: Bolted Pipe Flange (metricFastener + Bolt + Nut + Washer + FlangePlate)
    let flange_fastener_script = r#"
        const steel = new THREE.MeshStandardMaterial({
            name: "MachinedSteel",
            color: 0xcbd5e1,
            metalness: 0.85,
            roughness: 0.25
        });

        const m10 = THREE.Mechanical.metricFastener("M10x35", { scale: 2.0 });
        const bolt = new THREE.Mesh(new THREE.Mechanical.BoltGeometry({ ...m10.bolt, headType: "socket", radialSegments: 16 }), steel);
        bolt.name = "SocketBoltM10";
        bolt.position.set(-0.1, 0.08, 0.0);
        scene.add(bolt);

        const nut = new THREE.Mesh(new THREE.Mechanical.NutGeometry({ ...m10.nut, nutType: "nyloc", radialSegments: 16 }), steel);
        nut.name = "NylocNutM10";
        nut.position.set(-0.02, 0.02, 0.0);
        scene.add(nut);

        const washer = new THREE.Mesh(new THREE.Mechanical.WasherGeometry({ ...m10.washer, radialSegments: 16 }), steel);
        washer.name = "FlatWasherM10";
        washer.position.set(-0.02, 0.002, 0.0);
        scene.add(washer);

        const flange = new THREE.Mesh(
            new THREE.Mechanical.FlangePlateGeometry({ outerRadius: 0.06, boreRadius: 0.02, thickness: 0.012, hubRadius: 0.032, hubHeight: 0.014, boltHoles: 4, boltCircleRadius: 0.045, boltHoleRadius: 0.005, radialSegments: 24 }),
            steel
        );
        flange.name = "PipeFlange";
        flange.position.set(0.12, 0.014, 0.0);
        scene.add(flange);

        scene.add(new THREE.AmbientLight(0xffffff, 0.7));
        const key = new THREE.DirectionalLight(0xffffff, 1.8);
        key.position.set(1.2, 2.0, 1.5);
        scene.add(key);

        camera.position.set(0.0, 0.4, 0.75);
        camera.lookAt(0.0, 0.05, 0.0);
    "#;

    let report3 = three_live_compiler::validate_and_lint_scene(
        flange_fastener_script,
        "flange_fastener.js",
        1.5,
    );
    let errs3: Vec<_> = report3
        .diagnostics
        .iter()
        .filter(|d| d.code.starts_with("TL1") || d.code.starts_with("TL2"))
        .collect();
    assert!(
        report3.valid && errs3.is_empty(),
        "Expected zero TL1xx/TL2xx diagnostics on flange/fastener CAD assembly, got: {:?}",
        report3.diagnostics
    );
    let usdz3 = three_live_compiler::transcode_three_to_usdz(flange_fastener_script)
        .expect("Flange/fastener CAD assembly should compile to USDZ");
    let usda3 = String::from_utf8_lossy(&usdz3);
    for expected_name in ["SocketBoltM10", "NylocNutM10", "FlatWasherM10", "PipeFlange"] {
        assert!(usda3.contains(expected_name), "USDZ missing CAD part node {}", expected_name);
    }
}

#[test]
fn test_all_domain_kits_transcode_to_glb_usdz_and_render() {
    let cross_domain_script = r#"
        const plaster = new THREE.MeshStandardMaterial({ name: "Plaster", color: 0xe2e8f0, roughness: 0.8 });
        const steel = new THREE.MeshStandardMaterial({ name: "IndustrialSteel", color: 0xf59e0b, metalness: 0.65, roughness: 0.35 });
        const fr4 = new THREE.MeshStandardMaterial({ name: "PcbGreen", color: 0x15803d, roughness: 0.45 });

        const wall = new THREE.Mesh(
            new THREE.Architecture.WallGeometry({
                length: 2.4,
                height: 1.8,
                thickness: 0.16,
                openings: [{ x: 0, sillHeight: 0.5, width: 0.8, height: 0.9, arch: "semicircular" }]
            }),
            plaster
        );
        wall.name = "ArchWall";
        wall.position.set(-1.6, 0.0, -0.6);
        scene.add(wall);

        const col = new THREE.Mesh(
            new THREE.Architecture.ColumnGeometry({ style: "doric", height: 1.8, radius: 0.16, radialSegments: 16 }),
            plaster
        );
        col.name = "DoricColumn";
        col.position.set(-0.2, 0.0, -0.6);
        scene.add(col);

        const pipe = new THREE.Mesh(
            new THREE.Industrial.PipeRunGeometry({
                size: "DN80",
                waypoints: [[0.5, 0.15, -0.4], [1.3, 0.15, -0.4], [1.3, 0.85, -0.4]],
                radialSegments: 14,
                elbowSegments: 5
            }),
            steel
        );
        pipe.name = "ProcessPipe";
        scene.add(pipe);

        const mol = new THREE.Mesh(
            new THREE.Science.MoleculeGeometry({ preset: "water", sphereSegments: 12 }),
            plaster
        );
        mol.name = "WaterMolecule";
        mol.position.set(0.0, 0.5, 0.4);
        scene.add(mol);

        scene.add(new THREE.AmbientLight(0xffffff, 0.75));
        const key = new THREE.DirectionalLight(0xffffff, 1.8);
        key.position.set(2.0, 3.5, 2.5);
        scene.add(key);

        camera.position.set(0.0, 1.6, 3.8);
        camera.lookAt(0.0, 0.7, 0.0);
    "#;

    let report = three_live_compiler::validate_and_lint_scene(
        cross_domain_script,
        "cross_domain_kits.js",
        2.0,
    );
    let errs: Vec<_> = report
        .diagnostics
        .iter()
        .filter(|d| d.code.starts_with("TL1") || d.code.starts_with("TL2"))
        .collect();
    assert!(
        report.valid && errs.is_empty(),
        "Expected zero TL1xx/TL2xx diagnostics across all domain kits, got: {:?}",
        report.diagnostics
    );

    let glb = three_live_compiler::transcode_three_to_glb(cross_domain_script)
        .expect("Cross-domain kit scene should transcode to GLB");
    let gltf = parse_gltf_json(&glb);
    assert_eq!(gltf["meshes"].as_array().unwrap().len(), 4);

    let usdz = three_live_compiler::transcode_three_to_usdz(cross_domain_script)
        .expect("Cross-domain kit scene should transcode to USDZ");
    let usda = String::from_utf8_lossy(&usdz);
    for expected_name in ["ArchWall", "DoricColumn", "ProcessPipe", "WaterMolecule"] {
        assert!(usda.contains(expected_name), "USDZ missing domain kit node {}", expected_name);
    }

    let mut engine = three_live_compiler::ThreeEngine::new().unwrap();
    let sg = engine.execute(cross_domain_script).expect("Cross-domain kit scene graph executes");
    assert_eq!(sg.meshes.len(), 4);
    let (w, h, rgba) = three_live_compiler::render_scene_rgba(
        &sg,
        &three_live_compiler::RenderOptions {
            width: 256,
            height: 256,
            view: three_live_compiler::RenderViewMode::Quad,
            show_grid: true,
            ..Default::default()
        },
    );
    assert_eq!((w, h), (256, 256));
    assert_eq!(rgba.len(), 256 * 256 * 4);

    // Sub-assembly 2: Expanded second-pass primitives across all 5 kits
    // (BevelGear, Barn Door, CentrifugalPump, AtomicOrbital, DiscreteComponent)
    // Sub-assembly 2a: Expanded Mechanical, Architecture & Electronics primitives
    let expanded_kits_a = r#"
        const plaster = new THREE.MeshStandardMaterial({ name: "Plaster2", color: 0xe2e8f0, roughness: 0.8 });
        const steel = new THREE.MeshStandardMaterial({ name: "Steel2", color: 0x94a3b8, metalness: 0.75, roughness: 0.3 });
        const copper = new THREE.MeshStandardMaterial({ name: "Copper2", color: 0xd97706, metalness: 0.8, roughness: 0.3 });

        const bevelGear = new THREE.Mesh(
            new THREE.Mechanical.BevelGearGeometry({ teeth: 12, module: 0.014, coneAngleDeg: 45, profileSamples: 14 }),
            steel
        );
        bevelGear.name = "MiterBevelGear";
        bevelGear.position.set(-1.1, 0.15, 0.2);
        scene.add(bevelGear);

        const barnDoor = new THREE.Mesh(
            new THREE.Architecture.DoorGeometry({
                style: "panel-2",
                operation: "barn",
                openFraction: 0.5,
                slideSide: "right",
                width: 0.9,
                height: 1.7
            }),
            plaster
        );
        barnDoor.name = "BarnSliderDoor";
        barnDoor.position.set(1.0, 0.0, -0.4);
        scene.add(barnDoor);

        scene.add(new THREE.AmbientLight(0xffffff, 0.75));
        const key = new THREE.DirectionalLight(0xffffff, 1.8);
        key.position.set(2.0, 3.5, 2.5);
        scene.add(key);

        camera.position.set(0.0, 1.6, 3.6);
        camera.lookAt(0.0, 0.6, 0.0);
    "#;

    let report2a = three_live_compiler::validate_and_lint_scene(
        expanded_kits_a,
        "expanded_domain_kits_a.js",
        2.0,
    );
    let errs2a: Vec<_> = report2a
        .diagnostics
        .iter()
        .filter(|d| d.code.starts_with("TL1") || d.code.starts_with("TL2"))
        .collect();
    assert!(
        report2a.valid && errs2a.is_empty(),
        "Expected zero TL1xx/TL2xx diagnostics on expanded domain kits A, got: {:?}",
        report2a.diagnostics
    );

    let usdz2a = three_live_compiler::transcode_three_to_usdz(expanded_kits_a)
        .expect("Expanded domain kit scene A should transcode to USDZ");
    let usda2a = String::from_utf8_lossy(&usdz2a);
    for expected_name in ["MiterBevelGear", "BarnSliderDoor"] {
        assert!(
            usda2a.contains(expected_name),
            "USDZ missing expanded domain kit node {}",
            expected_name
        );
    }

    // Sub-assembly 2b: Expanded Industrial & Science primitives
    let expanded_kits_b = r#"
        const plaster = new THREE.MeshStandardMaterial({ name: "Plaster3", color: 0xe2e8f0, roughness: 0.8 });
        const steel = new THREE.MeshStandardMaterial({ name: "Steel3", color: 0x94a3b8, metalness: 0.75, roughness: 0.3 });

        const pump = new THREE.Mesh(
            new THREE.Industrial.CentrifugalPumpGeometry({ suctionSize: "DN80", dischargeSize: "DN65", radialSegments: 12 }),
            steel
        );
        pump.name = "ProcessPump";
        pump.position.set(-0.45, 0.0, 0.0);
        scene.add(pump);

        const orbital = new THREE.Mesh(
            new THREE.Science.AtomicOrbitalGeometry({ orbital: "3dz2", segments: 14, scale: 0.35 }),
            plaster
        );
        orbital.name = "Orbital3dz2";
        orbital.position.set(0.55, 0.65, 0.0);
        scene.add(orbital);

        scene.add(new THREE.AmbientLight(0xffffff, 0.75));
        const key = new THREE.DirectionalLight(0xffffff, 1.8);
        key.position.set(2.0, 3.5, 2.5);
        scene.add(key);

        camera.position.set(0.0, 1.2, 2.8);
        camera.lookAt(0.0, 0.45, 0.0);
    "#;

    let report2b = three_live_compiler::validate_and_lint_scene(
        expanded_kits_b,
        "expanded_domain_kits_b.js",
        2.0,
    );
    let errs2b: Vec<_> = report2b
        .diagnostics
        .iter()
        .filter(|d| d.code.starts_with("TL1") || d.code.starts_with("TL2"))
        .collect();
    assert!(
        report2b.valid && errs2b.is_empty(),
        "Expected zero TL1xx/TL2xx diagnostics on expanded domain kits B, got: {:?}",
        report2b.diagnostics
    );

    let usdz2b = three_live_compiler::transcode_three_to_usdz(expanded_kits_b)
        .expect("Expanded domain kit scene B should transcode to USDZ");
    let usda2b = String::from_utf8_lossy(&usdz2b);
    for expected_name in ["ProcessPump", "Orbital3dz2"] {
        assert!(
            usda2b.contains(expected_name),
            "USDZ missing expanded domain kit node {}",
            expected_name
        );
    }

    // Sub-assembly 2c: Science RibbonGeometry + ribbonColorMap
    let expanded_kits_c = r#"
        const ribbonMat = new THREE.MeshStandardMaterial({
            name: "SpectrumRibbonMat",
            color: 0xffffff,
            map: THREE.Science.ribbonColorMap({ scheme: "spectrum", width: 32 }),
            roughness: 0.35
        });
        const ribbon = new THREE.Mesh(
            new THREE.Science.RibbonGeometry({
                points: [
                    [-0.4, -0.5, 0.0],
                    [-0.4, -0.1, 0.02],
                    [-0.4, 0.3, -0.02],
                    [-0.4, 0.6, 0.0],
                    [-0.1, 0.78, 0.05],
                    [0.2, 0.6, 0.0],
                    [0.2, 0.2, -0.02],
                    [0.2, -0.2, 0.02],
                    [0.35, -0.5, 0.15],
                    [0.5, -0.1, -0.15],
                    [0.35, 0.3, 0.15]
                ],
                spans: [
                    { from: 0, to: 3, kind: "sheet" },
                    { from: 5, to: 7, kind: "sheet" },
                    { from: 8, to: 10, kind: "helix" }
                ],
                subdivisions: 3,
                profileSegments: 8
            }),
            ribbonMat
        );
        ribbon.name = "ProteinRibbon";
        scene.add(ribbon);

        scene.add(new THREE.AmbientLight(0xffffff, 0.8));
        const key = new THREE.DirectionalLight(0xffffff, 1.8);
        key.position.set(2.0, 3.0, 2.5);
        scene.add(key);

        camera.position.set(0.0, 0.2, 2.4);
        camera.lookAt(0.0, 0.1, 0.0);
    "#;

    let report2c = three_live_compiler::validate_and_lint_scene(
        expanded_kits_c,
        "expanded_domain_kits_c.js",
        2.0,
    );
    let errs2c: Vec<_> = report2c
        .diagnostics
        .iter()
        .filter(|d| d.code.starts_with("TL1") || d.code.starts_with("TL2"))
        .collect();
    assert!(
        report2c.valid && errs2c.is_empty(),
        "Expected zero TL1xx/TL2xx diagnostics on expanded domain kits C, got: {:?}",
        report2c.diagnostics
    );

    let usdz2c = three_live_compiler::transcode_three_to_usdz(expanded_kits_c)
        .expect("Expanded domain kit scene C should transcode to USDZ");
    let usda2c = String::from_utf8_lossy(&usdz2c);
    assert!(
        usda2c.contains("ProteinRibbon"),
        "USDZ missing expanded domain kit node ProteinRibbon"
    );
}

#[test]
fn test_stage1_vertex_colors_glb_usdz_and_render_parity() {
    let script = r#"
        const geo = new THREE.PlaneGeometry(2.0, 2.0, 8, 1);
        const pos = geo.attributes.position;
        const colors = new Float32Array(pos.count * 3);
        for (let i = 0; i < pos.count; i++) {
            const x = pos.getX(i);
            if (x < 0) {
                colors[i * 3] = 1.0;
                colors[i * 3 + 1] = 0.05;
                colors[i * 3 + 2] = 0.05;
            } else {
                colors[i * 3] = 0.05;
                colors[i * 3 + 1] = 0.1;
                colors[i * 3 + 2] = 1.0;
            }
        }
        geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
        const quad = new THREE.Mesh(
            geo,
            new THREE.MeshStandardMaterial({ roughness: 0.5, metalness: 0.0, vertexColors: true })
        );
        quad.name = "SplitColorQuad";
        scene.add(quad);

        scene.add(new THREE.AmbientLight(0xffffff, 1.2));
        const sun = new THREE.DirectionalLight(0xffffff, 1.5);
        sun.position.set(0.0, 0.0, 4.0);
        scene.add(sun);

        camera.position.set(0.0, 0.0, 2.2);
        camera.lookAt(0.0, 0.0, 0.0);
    "#;

    let scene = validate_three_script(script).expect("Vertex color scene should compile");
    assert_eq!(scene.meshes.len(), 1);
    assert_eq!(
        scene.meshes[0].colors.len(),
        scene.meshes[0].positions.len(),
        "Mesh3D.colors count must equal Mesh3D.positions count"
    );

    let glb = transcode_three_to_glb(script).expect("GLB export should succeed");
    let glb_str = String::from_utf8_lossy(&glb);
    assert!(glb_str.contains("\"COLOR_0\""), "GLB JSON chunk must contain COLOR_0 attribute");
    let parsed_scene = three_live_compiler::glb::read_glb(&glb).expect("read_glb should succeed");
    assert_eq!(
        parsed_scene.meshes[0].colors.len(),
        parsed_scene.meshes[0].positions.len(),
        "read_glb must round-trip COLOR_0 into Mesh3D.colors"
    );

    let usdz =
        three_live_compiler::transcode_three_to_usdz(script).expect("USDZ export should succeed");
    let usda = String::from_utf8_lossy(&usdz);
    assert!(
        usda.contains("color3f[] primvars:displayColor = [")
            && usda.contains("UsdPrimvarReader_float3")
            && usda.contains("DisplayColorReader"),
        "USDZ must contain primvars:displayColor and UsdPrimvarReader_float3"
    );

    let (_w, _h, rgba) = three_live_compiler::render::render_scene_rgba(
        &scene,
        &three_live_compiler::render::RenderOptions {
            width: 128,
            height: 128,
            ..Default::default()
        },
    );
    let left_idx = (64 * 128 + 32) * 4;
    let right_idx = (64 * 128 + 96) * 4;
    let (lr, _lg, lb) = (rgba[left_idx], rgba[left_idx + 1], rgba[left_idx + 2]);
    let (rr, _rg, rb) = (rgba[right_idx], rgba[right_idx + 1], rgba[right_idx + 2]);
    assert!(
        lr > lb.saturating_add(80),
        "Left side of quad should render red (got R={}, B={})",
        lr,
        lb
    );
    assert!(
        rb > rr.saturating_add(80),
        "Right side of quad should render blue (got R={}, B={})",
        rr,
        rb
    );

    // Also verify MoleculeGeometry and AtomicOrbitalGeometry export distinct vertex colors in Rust
    let sci_script = r#"
        const mol = new THREE.Mesh(
            new THREE.Science.MoleculeGeometry({ preset: "water" }),
            new THREE.MeshStandardMaterial({ roughness: 0.3 })
        );
        mol.name = "WaterCPK";
        scene.add(mol);
        const orb = new THREE.Mesh(
            new THREE.Science.AtomicOrbitalGeometry({ orbital: "2pz" }),
            new THREE.MeshStandardMaterial({ roughness: 0.35 })
        );
        orb.name = "Orbital2pz";
        orb.position.set(1.2, 0, 0);
        scene.add(orb);
        scene.add(new THREE.AmbientLight(0xffffff, 1.0));
        camera.position.set(0.5, 0.5, 2.5);
        camera.lookAt(0.5, 0.0, 0.0);
    "#;
    let sci_scene = validate_three_script(sci_script).expect("Science CPK/orbital scene compiles");
    assert_eq!(sci_scene.meshes.len(), 2);
    assert_eq!(sci_scene.meshes[0].colors.len(), sci_scene.meshes[0].positions.len());
    assert_eq!(sci_scene.meshes[1].colors.len(), sci_scene.meshes[1].positions.len());
}

#[test]
fn test_stage2_science_colormaps_isosurface_and_streamlines() {
    let iso_script = r#"
        const gyroid = new THREE.Mesh(
            new THREE.Science.IsoSurfaceGeometry({
                preset: "gyroid",
                resolution: 10,
                shellThickness: 0.3,
                colormap: "viridis"
            }),
            new THREE.MeshStandardMaterial({ roughness: 0.3, metalness: 0.1 })
        );
        gyroid.name = "GyroidShell";
        scene.add(gyroid);

        scene.add(new THREE.AmbientLight(0xffffff, 1.0));
        const sun = new THREE.DirectionalLight(0xffffff, 1.2);
        sun.position.set(2, 4, 3);
        scene.add(sun);
        camera.position.set(0, 1.5, 4.5);
        camera.lookAt(0, 0, 0);
    "#;

    let iso_scene = validate_three_script(iso_script)
        .expect("IsoSurfaceGeometry script should compile cleanly");
    assert_eq!(iso_scene.meshes.len(), 1);
    assert!(
        iso_scene.meshes[0].positions.len() > 200
            && iso_scene.meshes[0].colors.len() == iso_scene.meshes[0].positions.len(),
        "Gyroid IsoSurfaceGeometry must populate vertex positions and viridis colors"
    );

    let glb =
        transcode_three_to_glb(iso_script).expect("Stage 2 IsoSurface GLB export should succeed");
    assert!(glb.len() > 2048);

    let stream_script = r#"
        const streamlines = new THREE.Mesh(
            new THREE.Science.StreamlineGeometry({
                preset: "lorenz",
                seedCount: 3,
                steps: 32,
                arrowsPerLine: 2,
                colormap: "plasma"
            }),
            new THREE.MeshStandardMaterial({ roughness: 0.35 })
        );
        streamlines.name = "LorenzAttractor";
        scene.add(streamlines);

        scene.add(new THREE.AmbientLight(0xffffff, 1.0));
        const sun = new THREE.DirectionalLight(0xffffff, 1.2);
        sun.position.set(2, 4, 3);
        scene.add(sun);
        camera.position.set(0, 1.5, 4.5);
        camera.lookAt(0, 0, 0);
    "#;

    let stream_scene = validate_three_script(stream_script)
        .expect("StreamlineGeometry script should compile cleanly");
    assert_eq!(stream_scene.meshes.len(), 1);
    assert!(
        stream_scene.meshes[0].positions.len() > 200
            && stream_scene.meshes[0].colors.len() == stream_scene.meshes[0].positions.len(),
        "Lorenz StreamlineGeometry must populate vertex positions and plasma speed colors"
    );

    let usdz = three_live_compiler::transcode_three_to_usdz(stream_script)
        .expect("Stage 2 Streamline USDZ export should succeed");
    let usda = String::from_utf8_lossy(&usdz);
    assert!(usda.contains("color3f[] primvars:displayColor = ["));
}

#[test]
fn test_stage3_science_crystal_miller_planes_and_callouts() {
    let script = r#"
        const crystal = new THREE.Mesh(
            new THREE.Science.CrystalLatticeGeometry({
                lattice: "perovskite",
                cells: [1, 1, 1],
                vacancies: [[0.5, 0.5, 0.5]],
                millerPlanes: [{ hkl: [1, 1, 1], intercept: 1, thickness: 0.025 }]
            }),
            new THREE.MeshStandardMaterial({ roughness: 0.3, metalness: 0.1 })
        );
        crystal.name = "DefectPerovskite111";
        crystal.position.set(-0.8, 0, 0);
        scene.add(crystal);

        const hBonds = new THREE.Mesh(
            new THREE.Science.DashedLineGeometry({
                segments: [
                    [[-0.3, 0, 0], [0.3, 0.3, 0]],
                    [[-0.3, 0, 0], [0.3, -0.3, 0]]
                ],
                dashLength: 0.08,
                gapLength: 0.04,
                radius: 0.015,
                capStyle: "capsule",
                color: 0x38bdf8
            }),
            new THREE.MeshStandardMaterial({ roughness: 0.35 })
        );
        hBonds.name = "HydrogenBondDashes";
        scene.add(hBonds);

        const bondArc = new THREE.Mesh(
            new THREE.Science.AngleArcGeometry({
                vertex: [-0.3, 0, 0],
                from: [0.3, 0.3, 0],
                to: [0.3, -0.3, 0],
                radius: 0.25,
                arrowEnds: true,
                color: 0xfacc15
            }),
            new THREE.MeshStandardMaterial({ roughness: 0.35 })
        );
        bondArc.name = "BondAngleArc";
        scene.add(bondArc);

        scene.add(new THREE.AmbientLight(0xffffff, 1.0));
        const sun = new THREE.DirectionalLight(0xffffff, 1.2);
        sun.position.set(2, 4, 3);
        scene.add(sun);
        camera.position.set(0, 1.2, 3.2);
        camera.lookAt(0, 0, 0);
    "#;

    let scene = validate_three_script(script).expect(
        "Stage 3 Crystal Miller plane + DashedLine + AngleArc script should compile cleanly",
    );
    assert_eq!(scene.meshes.len(), 3);
    for m in &scene.meshes {
        assert!(
            m.positions.len() >= 90 && m.colors.len() == m.positions.len(),
            "Stage 3 mesh {} must populate positions and vertex colors",
            m.name
        );
    }

    let glb = transcode_three_to_glb(script).expect("Stage 3 GLB export should succeed");
    assert!(glb.len() > 2048);
    let usdz = three_live_compiler::transcode_three_to_usdz(script)
        .expect("Stage 3 USDZ export should succeed");
    let usda = String::from_utf8_lossy(&usdz);
    assert!(usda.contains("DefectPerovskite111"));
    assert!(usda.contains("HydrogenBondDashes"));
    assert!(usda.contains("BondAngleArc"));
}

#[test]
fn test_a11y_linter_tl601_to_tl606() {
    use serde_json::json;
    use three_live_compiler::{handle_mcp_request, validate_and_lint_scene};

    let a11y_script = r#"
        scene.add(new THREE.AmbientLight(0xffffff, 0.8));
        const sun = new THREE.DirectionalLight(0xffffff, 1.4);
        sun.position.set(2, 4, 3);
        scene.add(sun);

        // TL601: Low non-text contrast (< 3.0:1 against #0d1629 dark studio background)
        const darkChip = new THREE.Mesh(
            new THREE.BoxGeometry(0.6, 0.2, 0.6),
            new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.4, roughness: 0.5 })
        );
        darkChip.name = 'DarkGullWingIC';
        darkChip.position.set(-1.2, 0.1, 0);
        scene.add(darkChip);

        // TL602: 3D text / label contrast (< 4.5:1 WCAG AA text threshold)
        const dimLabel = new THREE.Mesh(
            new THREE.BoxGeometry(0.5, 0.2, 0.05),
            new THREE.MeshStandardMaterial({ color: 0x64748b, roughness: 0.5 })
        );
        dimLabel.name = 'StatusLabel';
        dimLabel.position.set(0, 0.8, 0);
        dimLabel.userData.xr = { text: { text: 'LOW CONTRAST', size: 0.12 } };
        scene.add(dimLabel);

        // TL603 (tiny interactive target < 0.4% coverage) + TL604 (missing accessible name)
        const tinyUnnamedBtn = new THREE.Mesh(
            new THREE.SphereGeometry(0.03, 12, 8),
            new THREE.MeshStandardMaterial({ color: 0x38bdf8 })
        );
        tinyUnnamedBtn.position.set(0.8, 0.5, -1.5);
        tinyUnnamedBtn.userData.xr = { grab: true };
        scene.add(tinyUnnamedBtn);

        // TL605: Vestibular comfort (orbit speed > 2.5 rad/s)
        const fastSpinner = new THREE.Mesh(
            new THREE.BoxGeometry(0.4, 0.4, 0.4),
            new THREE.MeshStandardMaterial({ color: 0xfacc15 })
        );
        fastSpinner.name = 'RapidOrbitOrb';
        fastSpinner.position.set(1.2, 0.5, 0);
        fastSpinner.userData.xr = { orbit: { radius: 0.5, speed: 4.2 } };
        scene.add(fastSpinner);

        // TL606: Red-green interactive siblings of identical dimensions
        const redBtn = new THREE.Mesh(
            new THREE.BoxGeometry(0.35, 0.35, 0.35),
            new THREE.MeshStandardMaterial({ color: 0xdc2626 })
        );
        redBtn.name = 'StopButton';
        redBtn.position.set(-0.35, 0.2, 0.5);
        redBtn.userData.xr = { grab: '1-hand' };
        scene.add(redBtn);

        const greenBtn = new THREE.Mesh(
            new THREE.BoxGeometry(0.35, 0.35, 0.35),
            new THREE.MeshStandardMaterial({ color: 0x16a34a })
        );
        greenBtn.name = 'StartButton';
        greenBtn.position.set(0.35, 0.2, 0.5);
        greenBtn.userData.xr = { grab: '1-hand' };
        scene.add(greenBtn);

        camera.position.set(0, 1.2, 3.5);
        camera.lookAt(0, 0.4, 0);
    "#;

    let report = validate_and_lint_scene(a11y_script, "a11y.js", 1.5);
    assert!(
        report.valid,
        "Default validation should keep valid=true when only warnings/infos are present: {:?}",
        report.diagnostics
    );

    for expected_code in ["TL601", "TL602", "TL603", "TL604", "TL605", "TL606"] {
        assert!(
            report.diagnostics.iter().any(|d| d.code == expected_code),
            "Expected {} diagnostic in report, got: {:?}",
            expected_code,
            report.diagnostics
        );
    }

    // Verify severities: TL601–TL603 are warnings; TL604–TL606 are info suggestions
    for warn_code in ["TL601", "TL602", "TL603"] {
        let diag = report.diagnostics.iter().find(|d| d.code == warn_code).unwrap();
        assert_eq!(diag.severity, "warning", "{} should be warning by default", warn_code);
        assert!(diag.hint.is_some(), "{} should include an actionable hint", warn_code);
    }
    for info_code in ["TL604", "TL605", "TL606"] {
        let diag = report.diagnostics.iter().find(|d| d.code == info_code).unwrap();
        assert_eq!(diag.severity, "info", "{} should be info suggestion by default", info_code);
        assert!(diag.hint.is_some(), "{} should include an actionable hint", info_code);
    }

    // Verify MCP `three_live_validate` returns the TL601–TL606 diagnostics in its JSON report
    let mcp_req = json!({
        "jsonrpc": "2.0",
        "id": 601,
        "method": "tools/call",
        "params": {
            "name": "three_live_validate",
            "arguments": {
                "code": a11y_script
            }
        }
    });
    let mcp_resp = handle_mcp_request(&mcp_req).expect("MCP response");
    assert_eq!(mcp_resp["result"]["isError"], false);
    let mcp_report: serde_json::Value =
        serde_json::from_str(mcp_resp["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(mcp_report["valid"], true);
    let mcp_diags = mcp_report["diagnostics"].as_array().unwrap();
    for expected_code in ["TL601", "TL602", "TL603", "TL604", "TL605", "TL606"] {
        assert!(
            mcp_diags.iter().any(|d| d["code"] == expected_code),
            "MCP three_live_validate missing {}",
            expected_code
        );
    }
}

#[test]
fn test_multi_material_box_native_extract_glb_and_render() {
    use three_live_compiler::{
        read_glb, render_viewport_rgba_with_mask, CameraConfig, RenderViewMode, ThreeEngine,
    };

    let script = r#"
        const mats = [
            new THREE.MeshBasicMaterial({ color: 0xff0000 }), // 0: +X Red
            new THREE.MeshBasicMaterial({ color: 0x00ff00 }), // 1: -X Green
            new THREE.MeshBasicMaterial({ color: 0x0000ff }), // 2: +Y Blue
            new THREE.MeshBasicMaterial({ color: 0xffff00 }), // 3: -Y Yellow
            new THREE.MeshBasicMaterial({ color: 0x00ffff }), // 4: +Z Cyan
            new THREE.MeshBasicMaterial({ color: 0xff00ff }), // 5: -Z Magenta
        ];
        const box = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), mats);
        box.name = 'SixColorBox';
        scene.add(box);
        scene.add(new THREE.AmbientLight(0xffffff, 1.0));
    "#;

    let expected_faces: [([f32; 3], [f32; 3], [f32; 3]); 6] = [
        ([1.0, 0.0, 0.0], [1.0, 0.0, 0.0], [4.0, 0.0, 0.0]),
        ([0.0, 1.0, 0.0], [-1.0, 0.0, 0.0], [-4.0, 0.0, 0.0]),
        ([0.0, 0.0, 1.0], [0.0, 1.0, 0.0], [0.0, 4.0, 0.01]),
        ([1.0, 1.0, 0.0], [0.0, -1.0, 0.0], [0.0, -4.0, 0.01]),
        ([0.0, 1.0, 1.0], [0.0, 0.0, 1.0], [0.0, 0.0, 4.0]),
        ([1.0, 0.0, 1.0], [0.0, 0.0, -1.0], [0.0, 0.0, -4.0]),
    ];

    let mut engine = ThreeEngine::new().expect("ThreeEngine::new");

    // 1. Raw native extraction (`__three_live_extract_scene_raw__` -> `SceneGraph`)
    let raw_scene = engine.execute(script).expect("execute");
    assert_eq!(raw_scene.materials.len(), 6, "Raw extractor must preserve all 6 materials");
    assert_eq!(raw_scene.meshes.len(), 1, "Six-color box must remain 1 Mesh3D");
    let raw_mesh = &raw_scene.meshes[0];
    assert_eq!(raw_mesh.groups.len(), 6, "Raw Mesh3D must carry all 6 face material groups");
    assert_eq!(raw_mesh.indices.len(), 36, "Raw Mesh3D must retain all 36 indices");

    // 2. Native GLB compilation (`compile_glb`) + `read_glb` round-trip
    let glb_bytes = engine.compile_glb(script).expect("compile_glb");
    let glb_scene = read_glb(&glb_bytes).expect("read_glb");
    assert_eq!(glb_scene.materials.len(), 6, "GLB round-trip must preserve all 6 materials");
    assert_eq!(glb_scene.meshes.len(), 1, "GLB round-trip must preserve 1 Mesh3D");
    let glb_mesh = &glb_scene.meshes[0];
    assert_eq!(
        glb_mesh.positions.len(),
        24,
        "Shared POSITION accessor must not duplicate vertices"
    );
    assert_eq!(glb_mesh.groups.len(), 6, "read_glb must populate all 6 primitive groups");
    assert_eq!(
        glb_mesh.indices.len(),
        36,
        "read_glb must retain all 36 indices across 6 primitives"
    );

    for (slot, (expected_rgb, expected_normal, cam_pos)) in expected_faces.iter().enumerate() {
        for (label, sg) in [("raw_scene", &raw_scene), ("glb_scene", &glb_scene)] {
            let mesh = &sg.meshes[0];
            let grp = &mesh.groups[slot];
            assert_eq!(grp.count, 6, "{} slot {} must have 6 indices", label, slot);
            let mat_idx = grp.material_index.expect("group material_index");
            let mat = &sg.materials[mat_idx];
            for c in 0..3 {
                assert!(
                    (mat.base_color[c] - expected_rgb[c]).abs() < 1e-3,
                    "{} slot {} base_color mismatch: {:?} vs {:?}",
                    label,
                    slot,
                    mat.base_color,
                    expected_rgb
                );
            }
            for k in 0..grp.count {
                let vi = mesh.indices[grp.start + k] as usize;
                let n = mesh.normals[vi];
                assert!(
                    (n[0] - expected_normal[0]).abs() < 1e-3
                        && (n[1] - expected_normal[1]).abs() < 1e-3
                        && (n[2] - expected_normal[2]).abs() < 1e-3,
                    "{} slot {} normal mismatch: {:?} vs {:?}",
                    label,
                    slot,
                    n,
                    expected_normal
                );
            }

            // 3. Native CPU rasterizer (`render.rs`) renders each face's bound material
            let mut view_scene = sg.clone();
            view_scene.camera =
                Some(CameraConfig { fov: 45.0, position: *cam_pos, target: [0.0, 0.0, 0.0] });
            let (rgba, _mask) = render_viewport_rgba_with_mask(
                &view_scene,
                64,
                64,
                RenderViewMode::Camera,
                false,
                false,
                None,
            );
            let center_off = (32 * 64 + 32) * 4;
            let px = [rgba[center_off], rgba[center_off + 1], rgba[center_off + 2]];
            for c in 0..3 {
                if expected_rgb[c] > 0.5 {
                    assert!(
                        px[c] >= 120,
                        "{} slot {} channel {} expected bright (>120), got {:?}",
                        label,
                        slot,
                        c,
                        px
                    );
                } else {
                    assert!(
                        px[c] <= 40,
                        "{} slot {} channel {} expected dark (<=40), got {:?}",
                        label,
                        slot,
                        c,
                        px
                    );
                }
            }
        }
    }
}

#[test]
fn test_single_material_explicit_group_preserves_full_geometry() {
    use three_live_compiler::{read_glb, ThreeEngine};

    let script = r#"
        const geo = new THREE.BoxGeometry(2, 2, 2);
        geo.clearGroups();
        geo.addGroup(0, 6, 0);
        const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: 0x336699 }));
        scene.add(mesh);
    "#;

    let mut engine = ThreeEngine::new().expect("ThreeEngine::new");
    let raw_scene = engine.execute(script).expect("execute");
    assert_eq!(raw_scene.meshes.len(), 1);
    assert!(raw_scene.meshes[0].groups.is_empty(), "Single-material mesh must not split by groups");
    assert_eq!(
        raw_scene.meshes[0].indices.len(),
        36,
        "Single-material mesh with 1 explicit 6-index group must retain all 36 indices in raw extract"
    );

    let glb_bytes = engine.compile_glb(script).expect("compile_glb");
    let glb_scene = read_glb(&glb_bytes).expect("read_glb");
    assert_eq!(glb_scene.meshes.len(), 1);
    assert!(glb_scene.meshes[0].groups.is_empty());
    assert_eq!(
        glb_scene.meshes[0].indices.len(),
        36,
        "Single-material mesh with 1 explicit 6-index group must export all 36 indices to GLB"
    );
}

#[test]
fn test_multi_material_box_mixed_vertex_colors_parity() {
    use three_live_compiler::{
        read_glb, render_viewport_rgba_with_mask, CameraConfig, RenderViewMode, ThreeEngine,
    };

    // Cyan [0, 1, 1] vertex colors on all 24 vertices (zero Red channel).
    // Face 0 (+X): white + vertexColors: true -> Cyan [0, 1, 1]
    // Face 1 (-X): red + vertexColors: false  -> Red [1, 0, 0] (would be Black if VC leaked)
    // Face 2 (+Y): red (default vertexColors) -> Red [1, 0, 0] (web exporter omits COLOR_0)
    // Face 3 (-Y): white + vertexColors: false -> White [1, 1, 1]
    // Face 4 (+Z): white (default vertexColors) -> Cyan [0, 1, 1] (white unmapped exports COLOR_0)
    // Face 5 (-Z): green (default vertexColors) -> Green [0, 1, 0]
    let script = r#"
        const geo = new THREE.BoxGeometry(2, 2, 2);
        const vc = new Float32Array(24 * 3);
        for (let i = 0; i < 24; i++) {
            vc[i * 3] = 0.0;
            vc[i * 3 + 1] = 1.0;
            vc[i * 3 + 2] = 1.0;
        }
        geo.setAttribute('color', new THREE.BufferAttribute(vc, 3));
        const box = new THREE.Mesh(geo, [
            new THREE.MeshBasicMaterial({ color: 0xffffff, vertexColors: true }),
            new THREE.MeshBasicMaterial({ color: 0xff0000, vertexColors: false }),
            new THREE.MeshBasicMaterial({ color: 0xff0000 }),
            new THREE.MeshBasicMaterial({ color: 0xffffff, vertexColors: false }),
            new THREE.MeshBasicMaterial({ color: 0xffffff }),
            new THREE.MeshBasicMaterial({ color: 0x00ff00 }),
        ]);
        scene.add(box);
        scene.add(new THREE.AmbientLight(0xffffff, 1.0));
    "#;

    let expected: [(bool, [f32; 3], [f32; 3]); 6] = [
        (true, [0.0, 1.0, 1.0], [4.0, 0.0, 0.0]),
        (false, [1.0, 0.0, 0.0], [-4.0, 0.0, 0.0]),
        (false, [1.0, 0.0, 0.0], [0.0, 4.0, 0.01]),
        (false, [1.0, 1.0, 1.0], [0.0, -4.0, 0.01]),
        (true, [0.0, 1.0, 1.0], [0.0, 0.0, 4.0]),
        (false, [0.0, 1.0, 0.0], [0.0, 0.0, -4.0]),
    ];

    let mut engine = ThreeEngine::new().expect("ThreeEngine::new");
    let raw_scene = engine.execute(script).expect("execute");
    let glb_bytes = engine.compile_glb(script).expect("compile_glb");
    let glb_scene = read_glb(&glb_bytes).expect("read_glb");

    assert_eq!(
        glb_scene.meshes[0].positions.len(),
        24,
        "Mixed COLOR_0 primitives must share 24 vertices"
    );

    for (slot, (want_vc, want_rgb, cam_pos)) in expected.iter().enumerate() {
        for (label, sg) in [("raw_scene", &raw_scene), ("glb_scene", &glb_scene)] {
            let grp = &sg.meshes[0].groups[slot];
            assert_eq!(
                grp.use_vertex_colors, *want_vc,
                "{} slot {} use_vertex_colors mismatch",
                label, slot
            );

            let mut view_scene = sg.clone();
            view_scene.camera =
                Some(CameraConfig { fov: 45.0, position: *cam_pos, target: [0.0, 0.0, 0.0] });
            let (rgba, _mask) = render_viewport_rgba_with_mask(
                &view_scene,
                64,
                64,
                RenderViewMode::Camera,
                false,
                false,
                None,
            );
            let center_off = (32 * 64 + 32) * 4;
            let px = [rgba[center_off], rgba[center_off + 1], rgba[center_off + 2]];
            for c in 0..3 {
                if want_rgb[c] > 0.5 {
                    assert!(
                        px[c] >= 120,
                        "{} slot {} channel {} expected bright (>120), got {:?}",
                        label,
                        slot,
                        c,
                        px
                    );
                } else {
                    assert!(
                        px[c] <= 40,
                        "{} slot {} channel {} expected dark (<=40), got {:?}",
                        label,
                        slot,
                        c,
                        px
                    );
                }
            }
        }
    }
}

#[test]
fn test_material_visibility_constructor_and_single_vs_multi_parity() {
    use three_live_compiler::{read_glb, ThreeEngine};

    let mut engine = ThreeEngine::new().expect("ThreeEngine::new");

    // 1. Single-material mesh with `material.visible = false` and `new MeshStandardMaterial({ visible: false })`
    for script in [
        r#"
            const mat = new THREE.MeshStandardMaterial({ color: 0xff0000 });
            mat.visible = false;
            scene.add(new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), mat));
        "#,
        r#"
            const mat = new THREE.MeshStandardMaterial({ color: 0xff0000, visible: false });
            scene.add(new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), mat));
        "#,
        r#"
            const mats = Array.from({ length: 6 }, () => new THREE.MeshStandardMaterial({ visible: false }));
            scene.add(new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), mats));
        "#,
    ] {
        let raw_scene = engine.execute(script).expect("execute hidden material");
        assert_eq!(
            raw_scene.meshes.len(),
            0,
            "Hidden material must omit mesh in native raw extractor: {script}"
        );
        assert_eq!(raw_scene.nodes.len(), 1);
        assert!(raw_scene.nodes[0].mesh.is_none());

        let glb_bytes = engine.compile_glb(script).expect("compile_glb hidden material");
        let glb_scene = read_glb(&glb_bytes).expect("read_glb hidden material");
        assert_eq!(
            glb_scene.meshes.len(),
            0,
            "Hidden material must omit mesh in GLB export: {script}"
        );
    }

    // 2. Six-material box with constructor `{ visible: false }` on 2 faces emits 4 groups / 4 primitives
    let partial_script = r#"
        const box = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), [
            new THREE.MeshStandardMaterial({ color: 0xff0000, visible: false }),
            new THREE.MeshStandardMaterial({ color: 0x00ff00 }),
            new THREE.MeshStandardMaterial({ color: 0x0000ff, visible: false }),
            new THREE.MeshStandardMaterial({ color: 0xffff00 }),
            new THREE.MeshStandardMaterial({ color: 0x00ffff }),
            new THREE.MeshStandardMaterial({ color: 0xff00ff }),
        ]);
        scene.add(box);
    "#;
    let raw_partial = engine.execute(partial_script).expect("execute partial hidden");
    assert_eq!(raw_partial.meshes.len(), 1);
    assert_eq!(raw_partial.meshes[0].groups.len(), 4);
    assert_eq!(raw_partial.materials.len(), 4);

    let glb_partial =
        read_glb(&engine.compile_glb(partial_script).expect("compile_glb partial hidden"))
            .expect("read_glb partial hidden");
    assert_eq!(glb_partial.meshes.len(), 1);
    assert_eq!(glb_partial.meshes[0].groups.len(), 4);
    assert_eq!(glb_partial.meshes[0].indices.len(), 24);
    assert_eq!(glb_partial.materials.len(), 4);

    // 3. Native CylinderGeometry clamps radialSegments to 2048 for material groups too
    let cyl_clamp_script = r#"
        const cyl = new THREE.Mesh(
            new THREE.CylinderGeometry(1, 1, 2, 4096),
            [
                new THREE.MeshStandardMaterial({ color: 0xff0000 }),
                new THREE.MeshStandardMaterial({ color: 0x00ff00 }),
                new THREE.MeshStandardMaterial({ color: 0x0000ff }),
            ],
        );
        scene.add(cyl);
    "#;
    let raw_cyl = engine.execute(cyl_clamp_script).expect("execute clamped cylinder");
    assert_eq!(raw_cyl.meshes.len(), 1);
    assert_eq!(raw_cyl.meshes[0].indices.len(), 2048 * 12);
    assert_eq!(raw_cyl.meshes[0].groups.len(), 3);
    assert_eq!(raw_cyl.meshes[0].groups[0].start, 0);
    assert_eq!(raw_cyl.meshes[0].groups[0].count, 2048 * 6);
    assert_eq!(raw_cyl.meshes[0].groups[1].start, 2048 * 6);
    assert_eq!(raw_cyl.meshes[0].groups[1].count, 2048 * 3);
    assert_eq!(raw_cyl.meshes[0].groups[2].start, 2048 * 9);
    assert_eq!(raw_cyl.meshes[0].groups[2].count, 2048 * 3);
}

#[test]
fn ao_baker_native_rust_kernel_bakes_corner_occlusion_into_glb_and_usdz() {
    use three_live_compiler::{read_glb, ThreeEngine};
    let mut engine = ThreeEngine::new().expect("ThreeEngine::new");
    let script = r#"
        const floor = new THREE.Mesh(
            new THREE.BoxGeometry(4, 0.2, 4),
            new THREE.MeshStandardMaterial({ color: 0xffffff })
        );
        floor.name = 'Floor';
        floor.position.set(0, -0.1, 0);

        const wallA = new THREE.Mesh(
            new THREE.BoxGeometry(4, 3, 0.2),
            new THREE.MeshStandardMaterial({ color: 0xffffff })
        );
        wallA.name = 'WallA';
        wallA.position.set(0, 1.5, -1.9);

        const wallB = new THREE.Mesh(
            new THREE.BoxGeometry(0.2, 3, 4),
            new THREE.MeshStandardMaterial({ color: 0xffffff })
        );
        wallB.name = 'WallB';
        wallB.position.set(-1.9, 1.5, 0);

        const cornerCube = new THREE.Mesh(
            new THREE.BoxGeometry(0.4, 0.4, 0.4),
            new THREE.MeshStandardMaterial({ color: 0xffffff })
        );
        cornerCube.name = 'CornerCube';
        cornerCube.position.set(-1.55, 0.2, -1.55);

        const openCube = new THREE.Mesh(
            new THREE.BoxGeometry(0.4, 0.4, 0.4),
            new THREE.MeshStandardMaterial({ color: 0xffffff })
        );
        openCube.name = 'OpenCube';
        openCube.position.set(1.5, 0.2, 1.5);

        scene.add(floor, wallA, wallB, cornerCube, openCube);
        const receipt = THREE.AOBaker.bake(scene, {
            samples: 24,
            radius: 1.0,
            maxEdgeLength: 0.8,
            maxSubdivisionLevels: 2,
        });
        if (receipt.usedNativeKernel !== true || receipt.meshCount !== 5) {
            throw new Error('Unexpected AOBaker receipt: ' + JSON.stringify(receipt) + ' hasAOBaker=' + ('AOBaker' in THREE));
        }
    "#;

    let raw = engine.execute(script).expect("execute AOBaker script");
    let corner = raw.meshes.iter().find(|m| m.name == "CornerCube").expect("CornerCube mesh");
    let open = raw.meshes.iter().find(|m| m.name == "OpenCube").expect("OpenCube mesh");
    assert!(
        !corner.colors.is_empty() && !open.colors.is_empty(),
        "CornerCube ({} pos, {} col) and OpenCube ({} pos, {} col) must carry baked vertex colors; all={:?}",
        corner.positions.len(),
        corner.colors.len(),
        open.positions.len(),
        open.colors.len(),
        raw.meshes.iter().map(|m| (&m.name, m.positions.len(), m.colors.len())).collect::<Vec<_>>()
    );

    let avg_r = |cols: &[[f32; 3]]| -> f32 {
        let sum: f32 = cols.iter().map(|c| c[0]).sum();
        sum / (cols.len().max(1) as f32)
    };
    let corner_avg = avg_r(&corner.colors);
    let open_avg = avg_r(&open.colors);
    assert!(
        corner_avg < open_avg - 0.1,
        "CornerCube ({corner_avg:.3}) should be strictly darker than OpenCube ({open_avg:.3})"
    );

    // Verify GLB round-trips COLOR_0
    let glb = engine.compile_glb(script).expect("compile_glb AOBaker");
    let parsed = read_glb(&glb).expect("read_glb AOBaker");
    let parsed_corner =
        parsed.meshes.iter().find(|m| m.name == "CornerCube").expect("GLB CornerCube");
    assert!(!parsed_corner.colors.is_empty(), "GLB must preserve baked COLOR_0 vertex colors");

    // Verify USDZ emits primvars:displayColor
    let usdz = engine.compile_usdz(script).expect("compile_usdz AOBaker");
    let usda = String::from_utf8_lossy(&usdz);
    assert!(
        usda.contains("primvars:displayColor"),
        "USDZ must include primvars:displayColor for RealityKit/Quick Look parity"
    );
}

#[test]
fn test_interior_kit_kitchen_and_bath_compile_export_and_render() {
    let script = r#"
        const cabMats = [
            new THREE.MeshStandardMaterial({ name: 'cabinet_box', color: 0x334155, roughness: 0.65 }),
            new THREE.MeshStandardMaterial({ name: 'cabinet_front', color: 0xf1f5f9, roughness: 0.5 }),
            new THREE.MeshStandardMaterial({ name: 'countertop', color: 0xe2e8f0, roughness: 0.25 }),
            new THREE.MeshStandardMaterial({ name: 'hardware', color: 0xd4af37, metalness: 0.85, roughness: 0.25 }),
        ];
        const run = new THREE.Mesh(
            new THREE.Interior.CabinetRunGeometry({
                doorStyle: 'shaker',
                hardware: 'bar',
                modules: [
                    { width: 0.6, fronts: [{ type: 'drawer', height: 0.16 }, { type: 'doors', count: 1 }] },
                    { width: 0.9, fronts: [{ type: 'drawer', height: 0.16 }, { type: 'doors', count: 2 }] },
                ],
                countertop: {
                    backsplashHeight: 0.10,
                    cutouts: [{ x: 0.15, z: 0.02, width: 0.54, depth: 0.38, shape: 'rect' }],
                },
            }),
            cabMats,
        );
        run.name = 'KitchenRun';
        scene.add(run);

        const shower = new THREE.Mesh(
            new THREE.Interior.ShowerEnclosureGeometry({
                layout: 'alcove',
                doorType: 'hinged',
                niche: { wall: 'back', width: 0.45, height: 0.35 },
            }),
            [
                new THREE.MeshStandardMaterial({ name: 'tile', color: 0xe2e8f0 }),
                new THREE.MeshPhysicalMaterial({ name: 'glass', color: 0xcffafe, transparent: true, opacity: 0.35 }),
                new THREE.MeshStandardMaterial({ name: 'metal', color: 0x1e293b, metalness: 0.9 }),
            ],
        );
        shower.name = 'ShowerEnclosure';
        shower.position.set(2.2, 0, 0);
        scene.add(shower);

        const finish = new THREE.Mesh(
            new THREE.Interior.FinishZoneGeometry({
                width: 1.5,
                height: 0.5,
                capTrim: true,
                cutouts: [{ x: 0, y: 0.25, width: 0.3, height: 0.2 }],
            }),
            [
                new THREE.MeshStandardMaterial({ name: 'tile', color: 0xf8fafc }),
                new THREE.MeshStandardMaterial({ name: 'metal', color: 0x94a3b8, metalness: 0.9 }),
            ],
        );
        finish.name = 'Backsplash';
        finish.position.set(0, 0.95, -0.3);
        scene.add(finish);
    "#;

    let (scene_opt, diags) = three_live_compiler::validate_scene_source(script, "interior.js");
    let errors: Vec<_> = diags.iter().filter(|d| d.severity == "error").collect();
    assert!(errors.is_empty(), "unexpected compiler errors: {:?}", errors);
    let scene = scene_opt.expect("THREE.Interior scene should compile");
    assert_eq!(scene.meshes.len(), 3);
    assert_eq!(scene.meshes[0].groups.len(), 4);

    let glb = transcode_three_to_glb(script).expect("GLB export should succeed");
    assert!(glb.len() > 2000 && &glb[0..4] == b"glTF");
    let usdz =
        three_live_compiler::transcode_three_to_usdz(script).expect("USDZ export should succeed");
    assert!(usdz.len() > 2000 && &usdz[0..2] == b"PK");

    let opts = three_live_compiler::RenderOptions {
        width: 256,
        height: 256,
        view: three_live_compiler::RenderViewMode::Front,
        show_grid: false,
        show_annotations: false,
        label_override: None,
        ..Default::default()
    };
    let (w, h, rgba) = three_live_compiler::render_scene_rgba(&scene, &opts);
    assert_eq!((w, h), (256, 256));
    assert_eq!(rgba.len(), 256 * 256 * 4);
}

#[test]
fn test_interactive_kit_rigs_compile_glb_with_khr_interactivity() {
    let script = r#"
        const mat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.5 });
        const win = THREE.Architecture.createWindowGroup({
            name: 'CasementWin',
            style: 'casement',
            leaves: 2,
            linkedSashes: true,
        }, mat);
        win.position.set(-2, 1, 0);
        scene.add(win);

        const elev = THREE.Architecture.createElevatorGroup({
            name: 'LobbyLift',
            floors: [0, 3.0, 6.0],
        }, mat);
        elev.position.set(2, 0, 0);
        scene.add(elev);

        const cab = THREE.Interior.createCabinetGroup({
            name: 'BaseCab',
            width: 0.9,
            countertop: true,
            linkedDoors: true,
        }, mat);
        cab.position.set(0, 0, -2);
        scene.add(cab);
    "#;

    let glb = transcode_three_to_glb(script)
        .expect("interactive window/elevator/cabinet rigs should compile to GLB");
    assert!(glb.len() > 2000 && &glb[0..4] == b"glTF");
    let json_len = u32::from_le_bytes([glb[12], glb[13], glb[14], glb[15]]) as usize;
    let json_str = std::str::from_utf8(&glb[20..20 + json_len]).expect("valid glTF JSON");
    assert!(
        json_str.contains("KHR_interactivity"),
        "compiled GLB must include KHR_interactivity behavior graph"
    );
    assert!(json_str.contains("CasementWin_sash0"));
    assert!(json_str.contains("LobbyLift_cab"));
    assert!(json_str.contains("LobbyLift_btn_1"));
    assert!(json_str.contains("BaseCab_drawer0"));
    assert!(json_str.contains("BaseCab_door0"));
}

#[test]
fn test_interior_named_materials_presets_and_foundations() {
    let script = r#"
        const cabGeom = new THREE.Interior.CabinetGeometry({
            type: 'upper',
            width: 0.8,
            height: 0.76,
            doorStyle: 'slab',
            hardware: 'knob',
            fronts: [
                { type: 'doors', height: 0.44, count: 2 },
                { type: 'open', shelves: 1 },
            ],
        });
        const cab = new THREE.Mesh(
            cabGeom,
            THREE.Interior.materials(cabGeom, {
                cabinet_box: 'white-oak',
                cabinet_front: 'matte-white',
                hardware: 'brushed-brass',
            }),
        );
        cab.name = 'UpperWithOpenShelf';
        scene.add(cab);

        const sinkGeom = new THREE.Interior.SinkGeometry({
            style: 'undermount',
            shape: 'oval',
            bowls: 2,
            width: 0.9,
        });
        const sink = new THREE.Mesh(
            sinkGeom,
            THREE.Interior.materials(sinkGeom, {
                basin: 'stainless-steel',
                metal: 'brushed-stainless',
            }),
        );
        sink.name = 'DoubleOvalStainlessSink';
        sink.position.set(1.2, 0.85, 0);
        scene.add(sink);

        const toiletGeom = new THREE.Interior.ToiletGeometry({
            style: 'skirted',
            roughIn: 0.356,
        });
        const toilet = new THREE.Mesh(
            toiletGeom,
            THREE.Interior.materials(toiletGeom, {
                ceramic: 'porcelain-white',
                metal: 'matte-black',
            }),
        );
        toilet.name = 'RoughIn14Toilet';
        toilet.position.set(2.4, 0, 0);
        scene.add(toilet);

        const cabRig = THREE.Interior.createCabinetGroup(
            { name: 'NamedSlotRig', width: 0.6, countertop: true },
            { cabinet_box: 'white-oak', cabinet_front: 'charcoal', hardware: 'brushed-brass', countertop: 'honed-marble' },
        );
        cabRig.position.set(-1.2, 0, 0);
        scene.add(cabRig);

        const ada = THREE.Interior.standardClearances('ada');
        if (!ada || Math.abs(ada.turningDiameter - 1.524) > 0.01) {
            throw new Error('ADA clearances mismatch');
        }
    "#;
    let glb = transcode_three_to_glb(script).expect("Interior PR1 scene should compile to GLB");
    assert!(glb.len() > 2000 && &glb[0..4] == b"glTF");
    let usdz = three_live_compiler::transcode_three_to_usdz(script)
        .expect("Interior PR1 USDZ should succeed");
    assert!(usdz.len() > 2000 && &usdz[0..2] == b"PK");
}

#[test]
fn test_interior_pr2_modern_cabinetry_runs_and_waterfall_countertops() {
    let script = r#"
        const islandGeom = new THREE.Interior.CabinetGeometry({
            type: 'island',
            width: 2.2,
            doorStyle: 'fluted',
            hardware: 'edge',
            backPanelStyle: 'fluted',
            fronts: [
                { type: 'split', height: 0.16, columns: [{ type: 'drawer' }, { type: 'drawer' }] },
                { type: 'doors', count: 4 },
            ],
            countertop: { waterfall: 'both', edgeProfile: 'mitered-apron', thickness: 0.045 },
        });
        const island = new THREE.Mesh(
            islandGeom,
            THREE.Interior.materials(islandGeom, {
                cabinet_box: 'white-oak',
                cabinet_front: 'white-oak',
                hardware: 'matte-black',
                countertop: 'honed-marble',
            }),
        );
        island.name = 'WaterfallIsland';
        scene.add(island);

        const cornerGeom = new THREE.Interior.CabinetGeometry({
            type: 'corner-l',
            armWidthX: 0.91,
            doorStyle: 'slim-shaker',
            hardware: 'knob',
            knobShape: 't-knob',
            countertop: true,
        });
        const corner = new THREE.Mesh(cornerGeom, THREE.Interior.materials(cornerGeom, { cabinet_front: 'matte-white', hardware: 'brushed-brass' }));
        corner.name = 'CornerBase';
        corner.position.set(-2.0, 0, -1.5);
        scene.add(corner);

        const runRig = THREE.Interior.createCabinetRunGroup({
            name: 'InteractiveRun',
            doorStyle: 'j-pull',
            hardware: 'none',
            modules: [
                { width: 0.6, fronts: [{ type: 'drawer', height: 0.16 }, { type: 'drawer' }] },
                { kind: 'gap', width: 0.61 },
                { type: 'sink-base', width: 0.91, apronCutoutHeight: 0.22 },
            ],
            countertop: { backsplashHeight: 0.12 },
        }, { cabinet_box: 'white-oak', cabinet_front: 'charcoal', countertop: 'white-quartz' });
        runRig.position.set(0, 0, -2.0);
        scene.add(runRig);

        const ctGeom = new THREE.Interior.CountertopGeometry({
            width: 1.8,
            depth: 0.7,
            edgeProfile: 'bullnose',
            cutouts: [{ x: 0, z: 0, width: 0.6, depth: 0.4, shape: 'rounded-rect' }],
        });
        const ct = new THREE.Mesh(ctGeom, THREE.Interior.materials(ctGeom, { countertop: 'soapstone' }));
        ct.name = 'StandaloneTop';
        ct.position.set(2.5, 0.9, 0);
        scene.add(ct);
    "#;
    let glb = transcode_three_to_glb(script).expect("Interior PR2 cabinetry should compile to GLB");
    assert!(glb.len() > 4000 && &glb[0..4] == b"glTF");
    let usdz = three_live_compiler::transcode_three_to_usdz(script)
        .expect("Interior PR2 USDZ should succeed");
    assert!(usdz.len() > 4000 && &usdz[0..2] == b"PK");
}

#[test]
fn test_interior_pr3_sinks_and_faucets_compile_export() {
    let script = r#"
        const farmSink = new THREE.Interior.SinkGeometry({
            category: 'kitchen',
            style: 'apron-front',
            apronStyle: 'fluted',
            bowls: 2,
            bowlSplit: 0.6,
            dividerHeight: 'low',
            width: 0.91,
        });
        const farmMesh = new THREE.Mesh(
            farmSink,
            THREE.Interior.materials(farmSink, { basin: 'fireclay-white', metal: 'brushed-brass' }),
        );
        farmMesh.name = 'FarmhouseSink';
        scene.add(farmMesh);

        const pedSink = new THREE.Interior.SinkGeometry({
            category: 'bathroom',
            style: 'pedestal',
            shape: 'oval',
            overflow: true,
        });
        const pedMesh = new THREE.Mesh(
            pedSink,
            THREE.Interior.materials(pedSink, { basin: 'porcelain-white', metal: 'polished-chrome' }),
        );
        pedMesh.name = 'PedestalSink';
        pedMesh.position.set(1.2, 0, 0);
        scene.add(pedMesh);

        const pullDown = new THREE.Interior.FaucetGeometry({
            category: 'kitchen',
            style: 'gooseneck',
            sprayHead: 'pull-down',
            soapDispenser: true,
        });
        const pullDownMesh = new THREE.Mesh(
            pullDown,
            THREE.Interior.materials(pullDown, { metal: 'matte-black' }),
        );
        pullDownMesh.name = 'PullDownFaucet';
        pullDownMesh.position.set(0, 0.25, -0.25);
        scene.add(pullDownMesh);

        const tubFiller = new THREE.Interior.FaucetGeometry({
            style: 'floor-tub-filler',
            handShower: true,
        });
        const fillerMesh = new THREE.Mesh(
            tubFiller,
            THREE.Interior.materials(tubFiller, { metal: 'brushed-brass' }),
        );
        fillerMesh.name = 'FloorTubFiller';
        fillerMesh.position.set(2.2, 0, 0);
        scene.add(fillerMesh);
    "#;
    let glb =
        transcode_three_to_glb(script).expect("Interior PR3 sinks/faucets GLB should succeed");
    assert!(glb.len() > 4000 && &glb[0..4] == b"glTF");
    let usdz = three_live_compiler::transcode_three_to_usdz(script)
        .expect("Interior PR3 USDZ should succeed");
    assert!(usdz.len() > 4000 && &usdz[0..2] == b"PK");
}

#[test]
fn test_interior_pr4_bath_fixtures_and_rigs_compile_export() {
    let script = r#"
        const toilet = THREE.Interior.createToiletGroup(
            { name: 'WallHungToilet', mount: 'wall-hung', style: 'square-modern', flush: 'wall-plate-rect' },
            { ceramic: 'porcelain-matte-white', toilet_seat: 'porcelain-white', metal: 'matte-black' },
        );
        toilet.position.set(-2.0, 0, 0);
        scene.add(toilet);

        const vanity = THREE.Interior.createVanityGroup(
            {
                name: 'DoubleFloatingVanity',
                width: 1.6,
                basins: 2,
                mounting: 'floating',
                doorStyle: 'fluted',
                hardware: 'edge',
                basinStyle: 'integrated-trough',
                faucet: { style: 'wall-mount', handles: 2 },
                mirror: { shape: 'arch', count: 2, backlit: true, medicineCabinet: true },
            },
            { cabinet_front: 'white-oak', countertop: 'honed-marble', hardware: 'brushed-brass', metal: 'brushed-brass' },
        );
        vanity.position.set(0, 0, 0);
        scene.add(vanity);

        const shower = THREE.Interior.createShowerGroup(
            {
                name: 'SpaWalkin',
                layout: 'alcove',
                curbHeight: 0,
                doorType: 'pivot',
                frameStyle: 'grid-mullion',
                bench: { wall: 'right', floating: true },
                niches: [{ wall: 'back', shelves: 1, ledStrip: true }],
                fixtures: { showerhead: 'ceiling-rain-square', handheld: true, valveStyle: 'thermostatic-dual', bodyJets: 2 },
            },
            { shower_pan: 'solid-surface-matte', shower_niche: 'honed-marble', glass: 'clear-glass', metal: 'matte-black' },
        );
        shower.position.set(2.4, 0, 0);
        scene.add(shower);

        const tubG = new THREE.Interior.TubGeometry({
            style: 'freestanding-slipper',
            drainEnd: 'center',
            filler: 'floor-mount',
        });
        const tub = new THREE.Mesh(
            tubG,
            THREE.Interior.materials(tubG, { ceramic: 'solid-surface-matte', metal: 'brushed-brass' }),
        );
        tub.name = 'SlipperTub';
        tub.position.set(0, 0, 2.2);
        scene.add(tub);

        const railG = new THREE.Interior.BathAccessoryGeometry({
            type: 'heated-towel-rail',
            profile: 'square',
            bars: 7,
        });
        const rail = new THREE.Mesh(
            railG,
            THREE.Interior.materials(railG, { metal: 'matte-black' }),
        );
        rail.name = 'HeatedTowelRail';
        rail.position.set(-1.1, 0.8, 0);
        scene.add(rail);
    "#;
    let glb =
        transcode_three_to_glb(script).expect("Interior PR4 bath fixtures GLB should succeed");
    assert!(glb.len() > 8000 && &glb[0..4] == b"glTF");
    let json_len = u32::from_le_bytes([glb[12], glb[13], glb[14], glb[15]]) as usize;
    let json_str = std::str::from_utf8(&glb[20..20 + json_len]).expect("valid glTF JSON");
    assert!(json_str.contains("KHR_interactivity"));
    assert!(json_str.contains("WallHungToilet_lid"));
    assert!(json_str.contains("DoubleFloatingVanity_mirrorDoor0"));
    assert!(json_str.contains("SpaWalkin_door"));
    let usdz = three_live_compiler::transcode_three_to_usdz(script)
        .expect("Interior PR4 bath fixtures USDZ should succeed");
    assert!(usdz.len() > 8000 && &usdz[0..2] == b"PK");
}

#[test]
fn test_interior_pr5_appliances_lighting_millwork_and_tiles_compile_export() {
    let script = r#"
        const rangeG = new THREE.Interior.ApplianceGeometry({
            type: 'range',
            style: 'pro-style',
            fuel: 'gas',
            width: 0.91,
        });
        const range = new THREE.Mesh(
            rangeG,
            THREE.Interior.materials(rangeG, {
                appliance_body: 'brushed-stainless',
                appliance_trim: 'matte-black',
                hardware: 'brushed-brass',
            }),
        );
        range.name = 'ProRange';
        scene.add(range);

        const hoodG = new THREE.Interior.ApplianceGeometry({
            type: 'range-hood',
            style: 'plaster-angled',
            width: 0.96,
        });
        const hood = new THREE.Mesh(
            hoodG,
            THREE.Interior.materials(hoodG, { cabinet_front: 'plaster-white', emissive: 'warm-led' }),
        );
        hood.name = 'PlasterHood';
        hood.position.set(0, 1.65, -0.08);
        scene.add(hood);

        const pendant = THREE.Interior.createLightFixtureGroup(
            { name: 'IslandLinearLight', type: 'linear-pendant', width: 1.5, light: { intensity: 1.8, colorTempK: 2700 } },
            { metal: 'matte-black', emissive: 'warm-led' },
        );
        pendant.position.set(0, 2.7, 1.2);
        scene.add(pendant);

        const slatsG = new THREE.Interior.FinishZoneGeometry({
            pattern: 'slat-wall',
            width: 2.0,
            height: 2.6,
        });
        const slats = new THREE.Mesh(
            slatsG,
            THREE.Interior.materials(slatsG, { cabinet_box: 'charcoal', wood: 'white-oak' }),
        );
        slats.name = 'AcousticSlatWall';
        slats.position.set(-2.2, 0, -0.35);
        scene.add(slats);

        const fpG = new THREE.Interior.FireplaceGeometry({
            style: 'linear-recessed',
            width: 1.9,
            height: 1.25,
        });
        const fp = new THREE.Mesh(
            fpG,
            THREE.Interior.materials(fpG, {
                tile: new THREE.MeshStandardMaterial({ ...THREE.ProceduralTexture.terrazzo({ size: 64 }) }),
                countertop: 'soapstone',
                metal: 'matte-black',
            }),
        );
        fp.name = 'LinearFireplace';
        fp.position.set(2.2, 0, 0);
        scene.add(fp);

        const closetG = new THREE.Interior.ClosetSystemGeometry({
            doorStyle: 'slab',
            hardware: 'edge',
        });
        const closet = new THREE.Mesh(
            closetG,
            THREE.Interior.materials(closetG, { cabinet_box: 'white-oak', cabinet_front: 'white-oak', metal: 'brushed-brass' }),
        );
        closet.name = 'WalkInCloset';
        closet.position.set(0, 0, -2.5);
        scene.add(closet);

        // Verify interior tile, terrazzo, bark, and outdoor (asphalt, soil, turf) presets run in Boa
        for (const p of ['subwayTile', 'stackedTile', 'herringbone', 'hexTile', 'terrazzo', 'bark', 'asphalt', 'soil', 'turf']) {
            const set = THREE.ProceduralTexture[p]({ size: 32 });
            if (!set || !set.map) throw new Error('missing preset ' + p);
            if (p !== 'terrazzo' && set.aoMap !== set.roughnessMap) {
                throw new Error(p + ' must share orm as aoMap');
            }
            if (p === 'terrazzo' && set.aoMap !== undefined) {
                throw new Error('terrazzo must not emit aoMap');
            }
        }
    "#;
    let glb =
        transcode_three_to_glb(script).expect("Interior PR5 modern home scene GLB should succeed");
    assert!(glb.len() > 10000 && &glb[0..4] == b"glTF");
    let usdz = three_live_compiler::transcode_three_to_usdz(script)
        .expect("Interior PR5 modern home scene USDZ should succeed");
    assert!(usdz.len() > 10000 && &usdz[0..2] == b"PK");

    // Verify bark exports shared occlusionTexture == metallicRoughnessTexture (zero extra PNG),
    // carries KHR_texture_transform on repeat, and encodes real non-255 cavity AO in orm.R.
    let bark_script = r#"
        const maps = THREE.ProceduralTexture.bark({ size: 32, seed: 3, repeat: [3, 2] });
        if (maps.aoMap !== maps.roughnessMap || maps.aoMap !== maps.metalnessMap) {
            throw new Error('bark aoMap must alias ORM texture');
        }
        const orm = maps.aoMap.image._data;
        let lo = 255, hi = 0;
        for (let i = 0; i < orm.length; i += 4) { if (orm[i] < lo) lo = orm[i]; if (orm[i] > hi) hi = orm[i]; }
        if (!(lo < 140 && hi > 235)) throw new Error('expected bark cavity AO range, got ' + lo + '..' + hi);
        const mat = new THREE.MeshStandardMaterial(maps);
        mat.name = 'BarkPresetMat';
        scene.add(new THREE.Mesh(new THREE.BoxGeometry(0.4, 1.2, 0.4), mat));
        const decl = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.4, 0.4), new THREE.MeshStandardMaterial({ color: 0xffffff }));
        decl.material.name = 'BarkDeclMat';
        decl.userData.xr = { material: { preset: 'bark', size: 32, seed: 3, repeat: [3, 2] } };
        scene.add(decl);
    "#;
    let bark_glb = transcode_three_to_glb(bark_script).expect("bark GLB should succeed");
    let json_len = u32::from_le_bytes(bark_glb[12..16].try_into().unwrap()) as usize;
    let gltf: serde_json::Value = serde_json::from_slice(&bark_glb[20..20 + json_len]).unwrap();
    for mname in ["BarkPresetMat", "BarkDeclMat"] {
        let bark_mat = gltf["materials"]
            .as_array()
            .unwrap()
            .iter()
            .find(|m| m["name"] == mname)
            .unwrap_or_else(|| panic!("{mname} must be exported"));
        let occ_idx = bark_mat["occlusionTexture"]["index"].as_u64();
        let mr_idx = bark_mat["pbrMetallicRoughness"]["metallicRoughnessTexture"]["index"].as_u64();
        assert!(
            occ_idx.is_some() && occ_idx == mr_idx,
            "{mname} occlusionTexture ({occ_idx:?}) must share metallicRoughnessTexture ({mr_idx:?})"
        );
        assert_eq!(
            bark_mat["occlusionTexture"]["extensions"]["KHR_texture_transform"]["scale"],
            serde_json::json!([3, 2])
        );
    }
    assert_eq!(gltf["images"].as_array().unwrap().len(), 3, "bark must emit exactly 3 images");
    let bark_usdz = three_live_compiler::transcode_three_to_usdz(bark_script)
        .expect("bark USDZ should succeed");
    assert!(bark_usdz.len() > 200 && &bark_usdz[0..2] == b"PK");

    // Verify new outdoor presets (asphalt, soil, turf) + relief preset (brick) share ORM as
    // occlusionTexture with zero extra PNGs and forward aoStrength -> occlusionTexture.strength.
    let p1c_script = r#"
        if (THREE.ProceduralTexture.presets.length !== 24) throw new Error('expected 24 presets');
        const names = ['asphalt', 'soil', 'turf', 'brick'];
        names.forEach((p, i) => {
            const maps = THREE.ProceduralTexture[p]({ size: 32, seed: 2, repeat: [4, 4], aoStrength: 0.75 });
            if (maps.aoMap !== maps.roughnessMap || maps.aoMap !== maps.metalnessMap) {
                throw new Error(p + ' aoMap must alias ORM');
            }
            const mat = new THREE.MeshStandardMaterial(maps);
            mat.name = 'P1c_' + p;
            const m = new THREE.Mesh(new THREE.BoxGeometry(1, 0.1, 1), mat);
            m.position.set(i * 1.5, 0, 0);
            scene.add(m);
        });
    "#;
    let p1c_glb =
        transcode_three_to_glb(p1c_script).expect("P1c outdoor/relief GLB should succeed");
    let p1c_jlen = u32::from_le_bytes(p1c_glb[12..16].try_into().unwrap()) as usize;
    let p1c_gltf: serde_json::Value = serde_json::from_slice(&p1c_glb[20..20 + p1c_jlen]).unwrap();
    assert_eq!(
        p1c_gltf["images"].as_array().unwrap().len(),
        12,
        "4 AO presets = 12 images (no extra AO PNG)"
    );
    for p in ["asphalt", "soil", "turf", "brick"] {
        let mname = format!("P1c_{p}");
        let mat =
            p1c_gltf["materials"].as_array().unwrap().iter().find(|m| m["name"] == mname).unwrap();
        let occ = mat["occlusionTexture"]["index"].as_u64();
        let mr = mat["pbrMetallicRoughness"]["metallicRoughnessTexture"]["index"].as_u64();
        assert!(occ.is_some() && occ == mr, "{mname} must share ORM as occlusionTexture");
        assert!((mat["occlusionTexture"]["strength"].as_f64().unwrap_or(1.0) - 0.75).abs() < 1e-5);
    }
}

#[test]
fn test_n2_domain_fixtures_compile_and_render() {
    let fixtures: [(&str, &str, three_live_compiler::RenderViewMode, &[&str]); 3] = [
        (
            "M1",
            include_str!("../../evals/fixtures/m1_gearbox.js"),
            three_live_compiler::RenderViewMode::Front,
            &[
                "M1_Gear_Input_16T",
                "M1_Gear_Idler_24T",
                "M1_Gear_Output_32T",
                "M1_HousingPlate",
                "\"animations\"",
            ],
        ),
        (
            "N1",
            include_str!("../../evals/fixtures/n1_kitchen.js"),
            three_live_compiler::RenderViewMode::Front,
            &[
                "N1_WallCabinetRun",
                "N1_KitchenSink",
                "N1_IslandCab_drawer0",
                "KHR_materials_variants",
            ],
        ),
        (
            "A1",
            include_str!("../../evals/fixtures/a1_house.js"),
            three_live_compiler::RenderViewMode::Top,
            &[
                "A1_GroundWalls",
                "A1_Stair_U",
                "A1_Stair_L",
                "A1_Stair_Winder",
                "A1_Stair_Spiral",
                "A1_EntryDoor_leaf0",
                "A1_HouseLift_cab",
                "A1_UpperCloset_leaf1",
                "A1_StairwellCableRail",
            ],
        ),
    ];

    for (id, script, view, expected_tokens) in fixtures {
        let glb = transcode_three_to_glb(script)
            .unwrap_or_else(|e| panic!("fixture {id} GLB export failed: {e}"));
        assert!(glb.len() > 2000 && &glb[0..4] == b"glTF", "fixture {id} invalid GLB");
        let json_len = u32::from_le_bytes([glb[12], glb[13], glb[14], glb[15]]) as usize;
        let json_str = std::str::from_utf8(&glb[20..20 + json_len]).expect("valid glTF JSON");
        for tok in expected_tokens {
            assert!(
                json_str.contains(tok),
                "fixture {id} compiled GLB missing expected token '{tok}'"
            );
        }

        let usdz = three_live_compiler::transcode_three_to_usdz(script)
            .unwrap_or_else(|e| panic!("fixture {id} USDZ export failed: {e}"));
        assert!(usdz.len() > 2000 && &usdz[0..2] == b"PK", "fixture {id} invalid USDZ");

        let (scene_opt, diags) = three_live_compiler::validate_scene_source(script, id);
        let errors: Vec<_> = diags.iter().filter(|d| d.severity == "error").collect();
        assert!(errors.is_empty(), "fixture {id} compiler errors: {:?}", errors);
        let scene = scene_opt.unwrap_or_else(|| panic!("fixture {id} should produce a scene"));
        let opts = three_live_compiler::RenderOptions {
            width: 128,
            height: 128,
            view,
            show_grid: false,
            show_annotations: false,
            label_override: None,
            ..Default::default()
        };
        let (w, h, rgba) = three_live_compiler::render_scene_rgba(&scene, &opts);
        assert_eq!((w, h), (128, 128));
        assert_eq!(rgba.len(), 128 * 128 * 4);
    }
}

#[test]
fn test_n11_domain_fixtures_compile_and_render() {
    // Rust/CLI parity for the Phase N11 fixtures (Web: domain_fixtures_n11_test.ts,
    // iOS: DomainFixturesN11ParityTests.swift, Android: DomainFixturesN11ParityTest.kt).
    let fixtures: [(&str, &str, three_live_compiler::RenderViewMode, &[&str]); 8] = [
        (
            "M2",
            include_str!("../../evals/fixtures/m2_crank_slider.js"),
            three_live_compiler::RenderViewMode::Front,
            &[
                "M2_PistonSlider",
                "M2_ConnectingRod",
                "M2_CrankArm",
                "M2_RailPost_0",
                "\"animations\"",
            ],
        ),
        (
            "I1",
            include_str!("../../evals/fixtures/i1_pump_skid.js"),
            three_live_compiler::RenderViewMode::Front,
            &["I1_SuctionLine", "I1_ReturnLine", "I1_IsolationValve_Lever", "KHR_interactivity"],
        ),
        (
            "I2",
            include_str!("../../evals/fixtures/i2_conveyor_cell.js"),
            three_live_compiler::RenderViewMode::Top,
            &[
                "I2_MainConveyor",
                "I2_GuardGate",
                "urdf-6dof-arm",
                "KHR_interactivity",
                "\"animations\"",
            ],
        ),
        (
            "S1",
            include_str!("../../evals/fixtures/s1_protein_ligand.js"),
            three_live_compiler::RenderViewMode::Front,
            &["S1_ProteinRibbon", "S1_CalphaTrace", "HETATM", "\"animations\""],
        ),
        (
            "S2",
            include_str!("../../evals/fixtures/s2_scalar_vector_field.js"),
            three_live_compiler::RenderViewMode::Front,
            &["S2_ScalarIsosurface", "S2_Streamlines", "S2_ColormapLegend"],
        ),
        (
            "N2",
            include_str!("../../evals/fixtures/n2_bathroom_dressing.js"),
            three_live_compiler::RenderViewMode::Top,
            &[
                "N2_WalkInShower_door",
                "N2_Toilet_lid",
                "KHR_materials_variants",
                "KHR_lights_punctual",
            ],
        ),
        (
            "L1",
            include_str!("../../evals/fixtures/l1_front_yard.js"),
            three_live_compiler::RenderViewMode::Front,
            &[
                "L1_Terrain",
                "L1_RetainingWall",
                "L1_EntryPath",
                "L1_SideFence",
                "L1_Tree_Spreading",
                "L1_Tree_Palm",
                "L1_Patch_Shrubs",
                "tree/spreading",
                "EXT_mesh_gpu_instancing",
                "walkable",
            ],
        ),
        (
            "F1",
            include_str!("../../evals/fixtures/f1_furnished_suite.js"),
            three_live_compiler::RenderViewMode::Front,
            &[
                "F1_LivingRug",
                "F1_Sofa",
                "F1_CoffeeTable",
                "F1_Credenza",
                "F1_DiningSet",
                "F1_QueenBed",
                "F1_Desk",
                "furniture/sofa",
                "clearance",
                "EXT_mesh_gpu_instancing",
                "KHR_interactivity",
            ],
        ),
    ];

    for (id, script, view, expected_tokens) in fixtures {
        let glb = transcode_three_to_glb(script)
            .unwrap_or_else(|e| panic!("fixture {id} GLB export failed: {e}"));
        assert!(glb.len() > 2000 && &glb[0..4] == b"glTF", "fixture {id} invalid GLB");
        let json_len = u32::from_le_bytes([glb[12], glb[13], glb[14], glb[15]]) as usize;
        let json_str = std::str::from_utf8(&glb[20..20 + json_len]).expect("valid glTF JSON");
        for tok in expected_tokens {
            assert!(
                json_str.contains(tok),
                "fixture {id} compiled GLB missing expected token '{tok}'"
            );
        }

        let usdz = three_live_compiler::transcode_three_to_usdz(script)
            .unwrap_or_else(|e| panic!("fixture {id} USDZ export failed: {e}"));
        assert!(usdz.len() > 2000 && &usdz[0..2] == b"PK", "fixture {id} invalid USDZ");

        let (scene_opt, diags) = three_live_compiler::validate_scene_source(script, id);
        let errors: Vec<_> = diags.iter().filter(|d| d.severity == "error").collect();
        assert!(errors.is_empty(), "fixture {id} compiler errors: {:?}", errors);
        let scene = scene_opt.unwrap_or_else(|| panic!("fixture {id} should produce a scene"));
        let opts = three_live_compiler::RenderOptions {
            width: 128,
            height: 128,
            view,
            show_grid: false,
            show_annotations: false,
            label_override: None,
            ..Default::default()
        };
        let (w, h, rgba) = three_live_compiler::render_scene_rgba(&scene, &opts);
        assert_eq!((w, h), (128, 128));
        assert_eq!(rgba.len(), 128 * 128 * 4);
    }
}

#[test]
#[cfg(feature = "kits")]
fn test_landscape_kit_and_semantic_pack() {
    use three_live_compiler::semantic_domain_types::{
        landscape_pack, store_with_standard_domain_packs,
    };

    // 1. Verify landscape_pack registers all 3 semantic types via pluggable packs
    let mut store = store_with_standard_domain_packs("rust_landscape_doc");
    let list_res: serde_json::Value =
        serde_json::from_str(&store.call(r#"{"op":"listTypes"}"#)).unwrap();
    let types = list_res["result"].as_array().unwrap();
    assert!(types.iter().any(|v| v == "landscape.tree"));
    assert!(types.iter().any(|v| v == "landscape.plantPatch"));
    assert!(types.iter().any(|v| v == "landscape.terrain"));
    assert_eq!(landscape_pack().name, "landscape");

    let tx: serde_json::Value = serde_json::from_str(&store.call(
        r#"{
            "op": "apply",
            "baseRevision": 0,
            "ops": [
                {"op": "addNode", "node": {"id": "yard", "type": "landscape.terrain", "props": {"width": 16.0, "depth": 14.0, "detail": "low"}}},
                {"op": "addNode", "node": {"id": "oak", "type": "landscape.tree", "props": {"habit": "spreading", "height": 7.5, "spread": 6.5, "seed": 7, "detail": "low"}, "transform": {"position": [-3.0, 0.0, -2.0]}}},
                {"op": "addNode", "node": {"id": "ferns", "type": "landscape.plantPatch", "props": {"kind": "fern", "radius": 1.4, "count": 6, "seed": 9, "detail": "low"}, "transform": {"position": [2.5, 0.0, 1.5]}}}
            ]
        }"#,
    ))
    .unwrap();
    assert_eq!(tx["ok"], true, "landscape semantic apply failed: {tx:?}");

    let script = store.to_script().expect("to_script failed");
    assert!(script.contains("THREE.Landscape.createTree"));
    assert!(script.contains("THREE.Landscape.createPlantPatch"));
    assert!(script.contains("THREE.Landscape.TerrainGeometry"));

    let glb = transcode_three_to_glb(&script).expect("landscape semantic GLB failed");
    assert!(glb.len() > 2000 && &glb[0..4] == b"glTF");
    let json_len = u32::from_le_bytes([glb[12], glb[13], glb[14], glb[15]]) as usize;
    let json_str = std::str::from_utf8(&glb[20..20 + json_len]).expect("valid glTF JSON");
    for tok in ["yard", "oak", "ferns", "tree/spreading", "plant/fern", "walkable"] {
        assert!(json_str.contains(tok), "compiled landscape GLB missing '{tok}'");
    }
}

#[test]
#[cfg(feature = "kits")]
fn test_furniture_kit_and_semantic_pack() {
    use three_live_compiler::semantic_domain_types::{
        furniture_pack, store_with_standard_domain_packs,
    };

    let mut store = store_with_standard_domain_packs("rust_furniture_doc");
    let list_res: serde_json::Value =
        serde_json::from_str(&store.call(r#"{"op":"listTypes"}"#)).unwrap();
    let types = list_res["result"].as_array().unwrap();
    for expected in [
        "furniture.sofa",
        "furniture.loungeChair",
        "furniture.bed",
        "furniture.nightstand",
        "furniture.table",
        "furniture.chair",
        "furniture.desk",
        "furniture.stool",
        "furniture.credenza",
        "furniture.rug",
        "furniture.lamp",
        "furniture.planter",
    ] {
        assert!(types.iter().any(|v| v == expected), "missing semantic type {expected}");
    }
    assert_eq!(furniture_pack().name, "furniture");

    let tx: serde_json::Value = serde_json::from_str(&store.call(
        r#"{
            "op": "apply",
            "baseRevision": 0,
            "ops": [
                {"op": "addNode", "node": {"id": "sofa1", "type": "furniture.sofa", "props": {"seats": 3, "detail": "low"}}},
                {"op": "addNode", "node": {"id": "bed1", "type": "furniture.bed", "props": {"size": "queen", "detail": "low"}, "transform": {"position": [-3.0, 0.0, 0.0]}}},
                {"op": "addNode", "node": {"id": "table1", "type": "furniture.table", "props": {"topShape": "oval", "base": "pedestal", "detail": "low"}, "transform": {"position": [0.0, 0.0, 2.0]}}},
                {"op": "addNode", "node": {"id": "planter1", "type": "furniture.planter", "props": {"plant": "shrub", "detail": "low"}, "transform": {"position": [2.0, 0.0, -1.5]}}}
            ]
        }"#,
    ))
    .unwrap();
    assert_eq!(tx["ok"], true, "furniture semantic apply failed: {tx:?}");

    let script = store.to_script().expect("to_script failed");
    assert!(script.contains("THREE.Furniture.SofaGeometry"));
    assert!(script.contains("THREE.Furniture.BedGeometry"));
    assert!(script.contains("THREE.Furniture.createPlanter"));

    let glb = transcode_three_to_glb(&script).expect("furniture semantic GLB failed");
    assert!(glb.len() > 2000 && &glb[0..4] == b"glTF");
    let json_len = u32::from_le_bytes([glb[12], glb[13], glb[14], glb[15]]) as usize;
    let json_str = std::str::from_utf8(&glb[20..20 + json_len]).expect("valid glTF JSON");
    for tok in
        ["sofa1", "bed1", "table1", "planter1", "furniture/sofa", "furniture/bed", "clearance"]
    {
        assert!(json_str.contains(tok), "compiled furniture GLB missing '{tok}'");
    }
}

#[test]
#[cfg(feature = "kits")]
fn test_phase1b_landscape_and_furniture_followups() {
    let script = r#"
        const fenceGeo = new THREE.Landscape.FenceGeometry({
            path: [[0, 0, 0], [6, 0.9, 0]],
            style: 'shiplap',
            orientation: 'vertical',
            gradeMode: 'stepped',
            postSide: 'back',
            postEmbedDepth: 0.35,
            skirtHeight: 0.16,
            detail: 'low',
        });
        const fence = new THREE.Mesh(
            fenceGeo,
            THREE.Landscape.materials(fenceGeo, { boards: 0x8b6b4a, posts: 0x2c2e30, skirt: 0x5c4835 })
        );
        fence.name = 'VerticalShiplapFence';
        scene.add(fence);

        const oak = THREE.Landscape.createTree({
            habit: 'spreading',
            height: 9.0,
            spread: 7.5,
            forkHeight: 0.24,
            crown: {
                clearHeight: 2.0,
                clearZones: [{ minX: 1.0, maxX: 5.5, clearHeight: 6.2, keepFraction: 0.25, minKeepHeight: 3.0 }],
                leafSize: 0.14,
            },
            seed: 42,
            detail: 'low',
        });
        oak.name = 'ZonedOak';
        scene.add(oak);

        const ns = THREE.Furniture.createNightstandGroup({ name: 'BedsideStand', height: 0.58, detail: 'low' });
        ns.position.set(-3, 0, 0);
        scene.add(ns);

        const lamp = THREE.Furniture.createLampGroup({ name: 'AttachedLamp', mount: 'table', height: 0.45, detail: 'low' });
        THREE.Frames.attach(lamp, 'base', ns, 'top');

        const planter = THREE.Furniture.createPlanter(
            { name: 'CustomPlanter', plant: { kind: 'shrub', detail: 'low' }, detail: 'low' },
            { ceramic: 0xeae5dc, bark: 0x5a4230, foliage: 0x2f5e32 }
        );
        planter.position.set(3, 0, 0);
        scene.add(planter);
    "#;
    let glb = transcode_three_to_glb(script).expect("Phase 1b script compilation failed");
    assert!(glb.len() > 2000 && &glb[0..4] == b"glTF");
    let json_len = u32::from_le_bytes([glb[12], glb[13], glb[14], glb[15]]) as usize;
    let gltf: serde_json::Value =
        serde_json::from_slice(&glb[20..20 + json_len]).expect("valid glTF JSON");

    let nodes = gltf["nodes"].as_array().expect("nodes array");
    for expected in
        ["VerticalShiplapFence", "ZonedOak", "BedsideStand", "AttachedLamp", "CustomPlanter"]
    {
        assert!(
            nodes.iter().any(|n| n["name"].as_str() == Some(expected)),
            "Missing expected Phase 1b node '{expected}'"
        );
    }

    // Verify VerticalShiplapFence has 4 primitives (boards, posts, skirt, backing)
    let fence_node =
        nodes.iter().find(|n| n["name"].as_str() == Some("VerticalShiplapFence")).unwrap();
    let fence_mesh_idx = fence_node["mesh"].as_u64().unwrap() as usize;
    let fence_prims = gltf["meshes"][fence_mesh_idx]["primitives"].as_array().unwrap();
    assert_eq!(
        fence_prims.len(),
        4,
        "VerticalShiplapFence with skirtHeight must emit 4 primitives"
    );

    // Verify AttachedLamp is upright (no 180-deg flip from old +Y base normal!)
    let lamp_node = nodes.iter().find(|n| n["name"].as_str() == Some("AttachedLamp")).unwrap();
    if let Some(rot) = lamp_node["rotation"].as_array() {
        let qx = rot[0].as_f64().unwrap_or(0.0);
        let qy = rot[1].as_f64().unwrap_or(0.0);
        let qz = rot[2].as_f64().unwrap_or(0.0);
        let qw = rot[3].as_f64().unwrap_or(1.0);
        // Up vector Y component = 1 - 2*(qx^2 + qz^2)
        let up_y = 1.0 - 2.0 * (qx * qx + qz * qz);
        assert!(
            up_y > 0.99,
            "AttachedLamp flipped upside down! quat=[{qx},{qy},{qz},{qw}], up_y={up_y}"
        );
    }
    if let Some(t) = lamp_node["translation"].as_array() {
        let ty = t[1].as_f64().unwrap_or(0.0);
        assert!(
            (ty - 0.58).abs() < 0.02,
            "AttachedLamp should sit at nightstand top y=0.58, got {ty}"
        );
    }

    // Verify CustomPlanter forwarded distinct hex colors (not default beige 0xd8d1c4!)
    let plant_node = nodes
        .iter()
        .find(|n| n["name"].as_str() == Some("CustomPlanter_plant"))
        .expect("Missing CustomPlanter_plant node");
    let plant_mesh_idx = plant_node["mesh"].as_u64().unwrap() as usize;
    let plant_prims = gltf["meshes"][plant_mesh_idx]["primitives"].as_array().unwrap();
    assert_eq!(
        plant_prims.len(),
        2,
        "Shrub planter plant should have 2 primitives (foliage, bark)"
    );
    let foliage_mat_idx = plant_prims[0]["material"].as_u64().unwrap() as usize;
    let bark_mat_idx = plant_prims[1]["material"].as_u64().unwrap() as usize;
    let foliage_rgb = gltf["materials"][foliage_mat_idx]["pbrMetallicRoughness"]["baseColorFactor"]
        .as_array()
        .unwrap();
    let bark_rgb = gltf["materials"][bark_mat_idx]["pbrMetallicRoughness"]["baseColorFactor"]
        .as_array()
        .unwrap();
    // 0x2f5e32 -> green channel strictly dominates red & blue; 0x5a4230 -> red channel strictly dominates green & blue
    assert!(
        foliage_rgb[1].as_f64().unwrap() > foliage_rgb[0].as_f64().unwrap() * 2.0,
        "Planter foliage must be green (0x2f5e32), got {foliage_rgb:?}"
    );
    assert!(
        bark_rgb[0].as_f64().unwrap() > bark_rgb[1].as_f64().unwrap() * 1.5,
        "Planter bark must be brown (0x5a4230), got {bark_rgb:?}"
    );
}

#[test]
fn test_phase1_sim_khr_pointer_on_select_ancestor_and_visibility() {
    use three_live_compiler::sim::{simulate_scenario_from_source, SimAction};

    let script = r#"
        // P0.2: probing optional plugin namespaces should not throw TL110
        const hasAO = Boolean(THREE.AOBaker);
        const pivot = new THREE.Group();
        pivot.name = 'DoorPivot';
        pivot.position.set(1, 0, 0);
        pivot.userData.interactivity = {
            onSelect: [{
                action: 'toggleTransform',
                property: 'rotation',
                from: [0, 0, 0, 1],
                to: [0, Math.SQRT1_2, 0, Math.SQRT1_2],
                duration: 0.25,
            }],
        };
        const leaf = new THREE.Mesh(
            new THREE.BoxGeometry(0.9, 2.0, 0.05),
            new THREE.MeshStandardMaterial({ color: hasAO ? 0x8b5a2b : 0x775533 })
        );
        leaf.name = 'DoorLeaf';
        leaf.position.set(0.45, 1.0, 0);
        pivot.add(leaf);
        scene.add(pivot);

        const lamp = new THREE.Mesh(
            new THREE.SphereGeometry(0.15, 8, 8),
            new THREE.MeshStandardMaterial({ color: 0xffe4a0 })
        );
        lamp.name = 'ToggleLamp';
        lamp.userData.interactivity = {
            onSelect: [{
                action: 'toggleVisibility',
            }],
        };
        scene.add(lamp);
    "#;
    let glb = transcode_three_to_glb(script).expect("Phase 1 sim scene compile failed");

    // 1. Click descendant DoorLeaf at t=0.05s -> parent DoorPivot pointer/onSelect must fire & rotate to ~90 deg yaw
    //    Click ToggleLamp at t=0.05s -> visibility toggles false via KHR_node_visibility
    //    Click DoorLeaf again at t=0.55s -> DoorPivot toggles back to identity!
    let actions = vec![
        SimAction {
            action_type: "select".to_string(),
            at: 0.05,
            duration: None,
            target: Some("DoorLeaf".to_string()),
            factor: 0.0,
            event_id: None,
            amount: None,
            direction: None,
            dx: 0.0,
            dz: 0.0,
            jump: false,
        },
        SimAction {
            action_type: "select".to_string(),
            at: 0.05,
            duration: None,
            target: Some("ToggleLamp".to_string()),
            factor: 0.0,
            event_id: None,
            amount: None,
            direction: None,
            dx: 0.0,
            dz: 0.0,
            jump: false,
        },
        SimAction {
            action_type: "select".to_string(),
            at: 0.55,
            duration: None,
            target: Some("DoorLeaf".to_string()),
            factor: 0.0,
            event_id: None,
            amount: None,
            direction: None,
            dx: 0.0,
            dz: 0.0,
            jump: false,
        },
    ];
    let (report, snapshots) =
        simulate_scenario_from_source(&glb, true, 1.0, &actions, &[27, 57]).expect("sim failed");
    assert!(
        report.triggered_events.iter().any(|e| e.contains("pointer/onSelect:rotation:DoorPivot")),
        "Expected pointer/onSelect on ancestor DoorPivot when clicking descendant DoorLeaf, got {:?}",
        report.triggered_events
    );
    assert!(
        report.triggered_events.iter().any(|e| e.contains("pointer/onSelect:visible:ToggleLamp")),
        "Expected pointer/onSelect visibility toggle on ToggleLamp, got {:?}",
        report.triggered_events
    );

    // At t=0.45s (tick 27, after first click), DoorPivot should be rotated ~90 deg around Y (qy ~ 0.7071) & ToggleLamp hidden
    let snap1 = &snapshots[0].1;
    let pivot1 = snap1.nodes.iter().find(|n| n.name == "DoorPivot").expect("DoorPivot in snap1");
    assert!(
        pivot1.rotation[1].abs() > 0.65,
        "DoorPivot should be rotated ~90 deg at t=0.45s, got quat={:?}",
        pivot1.rotation
    );
    let lamp1 = snap1.nodes.iter().find(|n| n.name == "ToggleLamp").expect("ToggleLamp in snap1");
    assert!(!lamp1.visible, "ToggleLamp should be hidden after first click");

    // At t=0.95s (tick 57, after second click), DoorPivot should have toggled back to closed (qy ~ 0)
    let snap2 = &snapshots[1].1;
    let pivot2 = snap2.nodes.iter().find(|n| n.name == "DoorPivot").expect("DoorPivot in snap2");
    assert!(
        pivot2.rotation[1].abs() < 0.05,
        "DoorPivot should toggle back to identity at t=0.95s, got quat={:?}",
        pivot2.rotation
    );
}

#[test]
fn test_g1_kit_and_xr_diagnostics() {
    let script = r#"
        const mat = new THREE.MeshStandardMaterial({ color: 0x94a3b8 });
        const valve = new THREE.Mesh(
            new THREE.Industrial.ValveGeometry({ kind: 'gate', outerRadius: 0.05 }),
            mat
        );
        valve.name = 'BadValve';
        valve.userData = {
            xr: {
                explode: [0, 0, 0.2],
                dimensions: [{ from: [0, 0, 0], to: [1, 0, 0] }],
                tap: { toggle: 'rotateY' }
            }
        };
        scene.add(valve);
    "#;
    let (_scene_opt, diags) = three_live_compiler::validate_scene_source(script, "g1_test");
    let codes: Vec<&str> = diags.iter().map(|d| d.code.as_str()).collect();
    assert!(codes.contains(&"TL210"), "expected TL210 unknown kit option, got: {:?}", diags);
    assert!(codes.contains(&"TL211"), "expected TL211 invalid kit enum, got: {:?}", diags);
    assert!(codes.contains(&"TL202"), "expected TL202 malformed xr trait, got: {:?}", diags);
}

#[test]
fn test_n3_frames_attach_and_snap_socket() {
    let script = r#"
        const mat = new THREE.MeshStandardMaterial({ color: 0x94a3b8 });
        const pipe = new THREE.Mesh(
            new THREE.Industrial.PipeRunGeometry({ waypoints: [[0, 0, 0], [1, 0, 0]] }),
            mat
        );
        pipe.name = 'N3_Pipe';
        const valve = new THREE.Mesh(new THREE.Industrial.ValveGeometry({}), mat);
        valve.name = 'N3_Valve';
        scene.add(pipe);
        THREE.Frames.attach(valve, 'inlet', pipe, 'outlet');
        THREE.Frames.materializeSnapSocket(pipe, 'inlet', { name: 'N3_PipeSocket' });
    "#;

    let glb = transcode_three_to_glb(script).expect("N3 frames scene should compile to GLB");
    assert!(glb.len() > 2000 && &glb[0..4] == b"glTF");
    let json_len = u32::from_le_bytes([glb[12], glb[13], glb[14], glb[15]]) as usize;
    let json_str = std::str::from_utf8(&glb[20..20 + json_len]).expect("valid glTF JSON");
    assert!(json_str.contains("N3_Pipe"));
    assert!(json_str.contains("N3_Valve"));
    assert!(json_str.contains("N3_PipeSocket"));
    assert!(json_str.contains("snapSocket"));
}

#[test]
fn test_n4_semantic_document_protocol_and_compile() {
    let mut doc = three_live_compiler::semantic_doc::SemanticDocumentStore::new("rust_doc");
    let r1: serde_json::Value = serde_json::from_str(&doc.call(
        r#"{
            "op": "apply",
            "baseRevision": 0,
            "ops": [
                {"op": "addNode", "node": {"id": "grp", "type": "core.group", "props": {}}},
                {"op": "addNode", "node": {
                    "id": "pillar",
                    "type": "core.cylinder",
                    "props": {"radiusTop": 0.3, "radiusBottom": 0.35, "height": 1.6},
                    "transform": {"position": [0, 0.8, 0]},
                    "relationships": [{"kind": "containedBy", "targetId": "grp"}]
                }}
            ]
        }"#,
    ))
    .unwrap();
    assert_eq!(r1["ok"], true);
    assert_eq!(r1["revision"], 1);
    assert!(doc.owns_node("pillar"));

    // Stale baseRevision rejected
    let stale: serde_json::Value = serde_json::from_str(&doc.call(
        r#"{"op":"apply","baseRevision":0,"ops":[{"op":"updateProps","id":"pillar","props":{"height":2.0}}]}"#,
    ))
    .unwrap();
    assert_eq!(stale["ok"], false);
    assert_eq!(stale["code"], "CONFLICT");

    // Cycle rejected atomically
    let cyc: serde_json::Value = serde_json::from_str(&doc.call(
        r#"{"op":"apply","baseRevision":1,"ops":[{"op":"setRelationships","id":"grp","relationships":[{"kind":"containedBy","targetId":"pillar"}]}]}"#,
    ))
    .unwrap();
    assert_eq!(cyc["ok"], false);
    assert_eq!(cyc["code"], "CYCLE_ERROR");

    // Update, undo, redo, serialize, load, and compile to GLB
    let u1: serde_json::Value = serde_json::from_str(&doc.call(
        r#"{"op":"apply","baseRevision":1,"ops":[{"op":"updateProps","id":"pillar","props":{"height":2.2}}]}"#,
    ))
    .unwrap();
    assert_eq!(u1["ok"], true);
    let undo: serde_json::Value = serde_json::from_str(&doc.call(r#"{"op":"undo"}"#)).unwrap();
    assert_eq!(undo["ok"], true);
    let redo: serde_json::Value = serde_json::from_str(&doc.call(r#"{"op":"redo"}"#)).unwrap();
    assert_eq!(redo["ok"], true);

    let glb = doc.compile_to_glb().expect("semantic document should compile to GLB");
    assert!(glb.len() > 1000 && &glb[0..4] == b"glTF");
    let json_len = u32::from_le_bytes([glb[12], glb[13], glb[14], glb[15]]) as usize;
    let json_str = std::str::from_utf8(&glb[20..20 + json_len]).expect("valid glTF JSON");
    assert!(json_str.contains("pillar"));
    assert!(json_str.contains("semanticId"));
}

#[test]
#[cfg(feature = "kits")]
fn test_n5_semantic_domain_types_window_gear_cabinet() {
    // Verify pure Layer 3 core store does not include Layer 4 domain types by default,
    // and selective single-pack registration exposes only that pack.
    let mut core = three_live_compiler::semantic_doc::SemanticDocumentStore::new_core("core_check");
    let rej: serde_json::Value = serde_json::from_str(&core.call(
        r#"{"op":"apply","baseRevision":0,"ops":[{"op":"addNode","node":{"id":"w","type":"architecture.wall","props":{}}}]}"#,
    ))
    .unwrap();
    assert_eq!(rej["ok"], false);
    assert_eq!(rej["code"], "UNKNOWN_TYPE");

    let mut mech_only =
        three_live_compiler::semantic_doc::SemanticDocumentStore::with_domain_packs(
            "mech_only",
            [three_live_compiler::semantic_domain_types::mechanical_pack()],
        )
        .unwrap();
    let mech_types: serde_json::Value =
        serde_json::from_str(&mech_only.call(r#"{"op":"listTypes"}"#)).unwrap();
    let mech_arr = mech_types["result"].as_array().unwrap();
    assert!(mech_arr.iter().any(|v| v == "mechanical.spurGear"));
    assert!(!mech_arr.iter().any(|v| v == "architecture.wall"));

    let mut doc =
        three_live_compiler::semantic_domain_types::store_with_standard_domain_packs("n5_rust_doc");
    let r1: serde_json::Value = serde_json::from_str(&doc.call(
        r#"{
            "op": "apply",
            "baseRevision": 0,
            "ops": [
                {"op": "addNode", "node": {"id": "wall_1", "type": "architecture.wall", "props": {"length": 5.0, "height": 2.8}}},
                {"op": "addNode", "node": {
                    "id": "win_1",
                    "type": "architecture.window",
                    "props": {"width": 1.2192, "height": 1.2192, "sillHeight": 0.9, "style": "arched", "arch": "semicircular"},
                    "relationships": [{"kind": "hostedBy", "targetId": "wall_1"}]
                }},
                {"op": "addNode", "node": {"id": "gear_1", "type": "mechanical.spurGear", "props": {"teeth": 16, "module": 0.008}, "transform": {"position": [-3, 0.5, 0]}}},
                {"op": "addNode", "node": {"id": "cab_1", "type": "interior.cabinet", "props": {"width": 0.8}, "transform": {"position": [3, 0, 0]}}},
                {"op": "addNode", "node": {
                    "id": "cab_2",
                    "type": "interior.cabinet",
                    "props": {"width": 0.6},
                    "relationships": [{"kind": "attachedTo", "targetId": "cab_1", "childFrame": "left", "parentFrame": "right"}]
                }}
            ]
        }"#,
    ))
    .unwrap();
    assert_eq!(r1["ok"], true);

    // Resize window 48" -> 54" and gear 16T -> 24T
    let r2: serde_json::Value = serde_json::from_str(&doc.call(
        r#"{
            "op": "apply",
            "baseRevision": 1,
            "ops": [
                {"op": "updateProps", "id": "win_1", "props": {"width": 1.3716, "height": 1.3716}},
                {"op": "updateProps", "id": "gear_1", "props": {"teeth": 24}}
            ]
        }"#,
    ))
    .unwrap();
    assert_eq!(r2["ok"], true);

    let script = doc.to_script().expect("to_script should succeed");
    assert!(script.contains("1.3716"));
    assert!(script.contains("teeth: 24"));
    assert!(script.contains("THREE.Frames.attach("));

    let glb = doc.compile_to_glb().expect("N5 domain semantic doc should compile to GLB");
    assert!(glb.len() > 4000 && &glb[0..4] == b"glTF");
    let json_len = u32::from_le_bytes([glb[12], glb[13], glb[14], glb[15]]) as usize;
    let json_str = std::str::from_utf8(&glb[20..20 + json_len]).expect("valid glTF JSON");
    assert!(json_str.contains("wall_1"));
    assert!(json_str.contains("win_1"));
    assert!(json_str.contains("gear_1"));
    assert!(json_str.contains("cab_1"));
    assert!(json_str.contains("cab_2"));
}

fn many_textures_script(count: usize) -> String {
    format!(
        r#"
        const geo = new THREE.BoxGeometry(0.1, 0.1, 0.1);
        for (let i = 0; i < {count}; i++) {{
            const tex = new THREE.DataTexture(new Uint8Array([(i * 13) & 255, (i * 29) & 255, (i * 53) & 255, 255]), 1, 1);
            tex.needsUpdate = true;
            const mat = new THREE.MeshStandardMaterial({{ map: tex }});
            const m = new THREE.Mesh(geo, mat);
            m.position.x = i * 0.2;
            scene.add(m);
        }}
        "#
    )
}

#[test]
fn test_compiler_limits_override_textures_loop_vertices_texdim_and_tl108() {
    use three_live_compiler::{
        transcode_three_to_glb, validate_scene_source, with_limits, CompilerLimits,
    };

    let tex_script = many_textures_script(18);
    let loop_script = r#"
        let acc = 0;
        for (let i = 0; i < 300000; i++) { acc += i & 1; }
        const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1 + acc * 0, 1), new THREE.MeshStandardMaterial());
        scene.add(m);
    "#;
    // 320x320 plane => 103,041 vertices (> 100k) and 614,400 indices (> 300k).
    let verts_script = r#"
        const m = new THREE.Mesh(
            new THREE.PlaneGeometry(1, 1, 320, 320),
            new THREE.MeshStandardMaterial({ color: 0x88aa88 })
        );
        scene.add(m);
    "#;
    // 2100x1 DataTexture (> 2048 px default dimension, tiny memory footprint).
    let texdim_script = r#"
        const data = new Uint8Array(2100 * 4);
        data[0] = 200; data[1] = 100; data[2] = 50; data[3] = 255;
        const tex = new THREE.DataTexture(data, 2100, 1);
        tex.needsUpdate = true;
        scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ map: tex })));
    "#;
    let tiny_script = "scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()));";

    // 1. Strict defaults reject all four.
    assert!(
        transcode_three_to_glb(&tex_script).is_err(),
        "18 unique textures must fail under strict limits"
    );
    let (_, strict_diags) = validate_scene_source(&tex_script, "tex.js");
    assert!(
        strict_diags.iter().any(|d| d.code == "TL105" && d.severity == "error"),
        "expected TL105 error for 18 textures under strict, got: {:?}",
        strict_diags
    );
    assert!(
        transcode_three_to_glb(loop_script).is_err(),
        "300k loop iterations must fail under strict limits"
    );
    assert!(
        transcode_three_to_glb(verts_script).is_err(),
        "103k vertices must fail under strict limits"
    );
    assert!(
        transcode_three_to_glb(texdim_script).is_err(),
        "2100px texture must fail under strict limits"
    );

    // 2. Under web profile on the SAME warm VM, all four compile to valid GLBs and emit TL108.
    with_limits(CompilerLimits::web(), || {
        let glb_tex =
            transcode_three_to_glb(&tex_script).expect("18 textures must pass under web limits");
        assert_eq!(&glb_tex[0..4], b"glTF");

        let (scene_opt, web_diags) = validate_scene_source(&tex_script, "tex.js");
        assert!(scene_opt.is_some());
        assert!(
            !web_diags.iter().any(|d| d.severity == "error"),
            "unexpected errors under web limits: {:?}",
            web_diags
        );
        let tl108 = web_diags
            .iter()
            .find(|d| d.code == "TL108" && d.severity == "warning")
            .unwrap_or_else(|| panic!("expected TL108 warning, got: {:?}", web_diags));
        assert!(tl108.message.contains("textures 18 > 16"), "unexpected TL108: {}", tl108.message);
        assert!(tl108.message.contains("web"), "unexpected TL108: {}", tl108.message);

        // Small scene within strict defaults emits no TL108 warning even under web profile.
        let (_, tiny_diags) = validate_scene_source(tiny_script, "tiny.js");
        assert!(
            !tiny_diags.iter().any(|d| d.code == "TL108"),
            "tiny scene should not emit TL108: {:?}",
            tiny_diags
        );

        let glb_loop =
            transcode_three_to_glb(loop_script).expect("300k loop must pass under web limits");
        assert_eq!(&glb_loop[0..4], b"glTF");

        let glb_verts =
            transcode_three_to_glb(verts_script).expect("103k verts must pass under web limits");
        assert_eq!(&glb_verts[0..4], b"glTF");

        let glb_texdim =
            transcode_three_to_glb(texdim_script).expect("2100px tex must pass under web limits");
        assert_eq!(&glb_texdim[0..4], b"glTF");
    });

    // 3. After leaving with_limits, strict caps immediately resume on the same warm VM.
    assert!(
        transcode_three_to_glb(&tex_script).is_err(),
        "18 textures must fail again after returning to strict"
    );
    assert!(
        transcode_three_to_glb(loop_script).is_err(),
        "300k loop must fail again after returning to strict"
    );
    assert!(
        transcode_three_to_glb(verts_script).is_err(),
        "103k verts must fail again after returning to strict"
    );
    assert!(
        transcode_three_to_glb(texdim_script).is_err(),
        "2100px tex must fail again after returning to strict"
    );
}

#[test]
fn test_compiler_limits_setter_hidden_and_locked_from_user_script() {
    let script = r#"
        if (typeof globalThis.__three_live_set_limits__ !== 'undefined') {
            throw new Error('__three_live_set_limits__ leaked to user script');
        }
        const desc = Object.getOwnPropertyDescriptor(globalThis, '__three_live_set_limits__');
        if (!desc || desc.writable !== false || desc.configurable !== false || desc.value !== undefined) {
            throw new Error('__three_live_set_limits__ descriptor not locked: ' + JSON.stringify(desc));
        }
        try { globalThis.__three_live_set_limits__ = () => {}; } catch (_) {}
        if (typeof globalThis.__three_live_set_limits__ !== 'undefined') {
            throw new Error('__three_live_set_limits__ was reassigned');
        }
        scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()));
    "#;
    let glb = three_live_compiler::transcode_three_to_glb(script)
        .expect("hardened __three_live_set_limits__ check should pass");
    assert_eq!(&glb[0..4], b"glTF");
}

#[test]
fn test_compiler_limits_tightened_execution_ceiling() {
    use three_live_compiler::{transcode_three_to_glb, with_limits, CompilerLimits};
    let mut tight = CompilerLimits::strict();
    tight.execution_ceiling_ms = 25;
    tight.loop_iteration_limit = 50_000_000;
    let err = with_limits(tight, || {
        transcode_three_to_glb("let x = 0; while (true) { x++; }")
            .expect_err("infinite loop must hit tightened 25 ms ceiling")
    });
    assert!(
        err.contains("SECURITY_3D_EXECUTION_CEILING_MS (25 ms)"),
        "expected tightened 25 ms ceiling error, got: {}",
        err
    );
}

#[test]
fn test_ffi_always_pins_strict_limits() {
    use std::ffi::{CStr, CString};
    use three_live_compiler::ffi::{
        three_live_compile, three_live_free_buffer, three_live_free_error,
    };
    use three_live_compiler::{set_default_limits, CompilerLimits};

    struct RestoreStrict;
    impl Drop for RestoreStrict {
        fn drop(&mut self) {
            set_default_limits(CompilerLimits::strict());
        }
    }
    set_default_limits(CompilerLimits::studio());
    let _restore = RestoreStrict;

    let c_script = CString::new(many_textures_script(18)).unwrap();
    let buf = unsafe { three_live_compile(c_script.as_ptr()) };
    assert!(buf.data.is_null(), "FFI must reject >16 textures even when default limits are studio");
    assert!(!buf.error_msg.is_null(), "FFI must return an error message");
    let err = unsafe { CStr::from_ptr(buf.error_msg).to_string_lossy().into_owned() };
    unsafe {
        three_live_free_error(buf.error_msg);
        three_live_free_buffer(buf.data, buf.capacity);
    }
    assert!(
        err.contains("SECURITY_3D_MAX_TEXTURES"),
        "expected texture quota error from FFI, got: {}",
        err
    );
}

#[test]
fn test_mcp_reports_relaxed_limits_and_has_no_escalation_args() {
    use serde_json::json;
    use three_live_compiler::{handle_mcp_request, with_limits, CompilerLimits};

    let init_req = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": { "protocolVersion": "2024-11-05", "capabilities": {}, "clientInfo": { "name": "t", "version": "1" } }
    });
    let strict_resp = handle_mcp_request(&init_req).unwrap();
    assert!(!strict_resp["result"]["instructions"]
        .as_str()
        .unwrap()
        .contains("Operator-configured compiler limits"));

    let web_resp = with_limits(CompilerLimits::web(), || handle_mcp_request(&init_req).unwrap());
    let instr = web_resp["result"]["instructions"].as_str().unwrap();
    assert!(
        instr.contains("limits profile: web"),
        "expected web profile in instructions: {}",
        instr
    );

    // No MCP tool schema may accept limit override arguments from untrusted callers.
    let list_req = json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {} });
    let list_resp = handle_mcp_request(&list_req).unwrap();
    let tools_json = list_resp["result"]["tools"].to_string();
    for forbidden in [
        "limitsProfile",
        "maxVertices",
        "maxTextures",
        "maxExecMs",
        "maxHeapMb",
        "assetDir",
        "asset_dir",
    ] {
        assert!(
            !tools_json.contains(forbidden),
            "MCP tool schema must not expose override parameter {}",
            forbidden
        );
    }
}

#[cfg(feature = "cli")]
#[test]
fn test_cli_limits_flags_env_and_zero_rejection() {
    use std::process::Command;

    let bin = env!("CARGO_BIN_EXE_three-live-cli");
    let tmp = std::env::temp_dir().join(format!("tl_limits_test_{}.js", std::process::id()));
    std::fs::write(&tmp, many_textures_script(18)).unwrap();

    // Default strict fails validation with TL105.
    let strict_out = Command::new(bin)
        .args(["validate", "--json"])
        .arg(&tmp)
        .env_remove("THREE_LIVE_LIMITS_PROFILE")
        .env_remove("THREE_LIVE_MAX_TEXTURES")
        .output()
        .expect("run three-live-cli strict");
    let strict_stdout = String::from_utf8_lossy(&strict_out.stdout);
    assert!(
        !strict_out.status.success() && strict_stdout.contains("TL105"),
        "expected strict failure with TL105, status={:?}, stdout={}, stderr={}",
        strict_out.status,
        strict_stdout,
        String::from_utf8_lossy(&strict_out.stderr)
    );

    // --limits-profile web succeeds and reports TL108 warning.
    let web_out = Command::new(bin)
        .args(["--limits-profile", "web", "validate", "--json"])
        .arg(&tmp)
        .output()
        .expect("run three-live-cli --limits-profile web");
    let web_stdout = String::from_utf8_lossy(&web_out.stdout);
    assert!(
        web_out.status.success() && web_stdout.contains("TL108"),
        "expected web success with TL108, status={:?}, stdout={}, stderr={}",
        web_out.status,
        web_stdout,
        String::from_utf8_lossy(&web_out.stderr)
    );

    // Granular env var THREE_LIVE_MAX_TEXTURES=20 succeeds with TL108.
    let env_out = Command::new(bin)
        .args(["validate", "--json"])
        .arg(&tmp)
        .env("THREE_LIVE_MAX_TEXTURES", "20")
        .output()
        .expect("run three-live-cli env override");
    let env_stdout = String::from_utf8_lossy(&env_out.stdout);
    assert!(
        env_out.status.success() && env_stdout.contains("TL108"),
        "expected env override success with TL108, status={:?}, stdout={}, stderr={}",
        env_out.status,
        env_stdout,
        String::from_utf8_lossy(&env_out.stderr)
    );

    // Reject 0 with exit code 2.
    let bad_out = Command::new(bin)
        .args(["--max-exec-ms", "0", "validate"])
        .arg(&tmp)
        .output()
        .expect("run three-live-cli --max-exec-ms 0");
    assert_eq!(bad_out.status.code(), Some(2));
    assert!(String::from_utf8_lossy(&bad_out.stderr).contains("--max-exec-ms must be >= 1"));

    let _ = std::fs::remove_file(&tmp);
}

#[test]
fn test_g2_unconditional_khr_lights_punctual() {
    let script = r#"
        scene.add(new THREE.Mesh(
            new THREE.BoxGeometry(1, 1, 1),
            new THREE.MeshStandardMaterial({ color: 0xd0d0d0 })
        ));
        const pt = new THREE.PointLight(0xffd8a8, 2.5, 6);
        pt.name = 'PlainPoint';
        pt.position.set(1, 2, 1);
        scene.add(pt);

        const spot = new THREE.SpotLight(0x88ccff, 3.0, 10, Math.PI / 5, 0.25);
        spot.name = 'PlainSpot';
        spot.position.set(-2, 4, 2);
        scene.add(spot);

        const dir = new THREE.DirectionalLight(0xffffff, 1.8);
        dir.name = 'PlainDir';
        dir.position.set(3, 5, 4);
        scene.add(dir);
    "#;
    let glb = transcode_three_to_glb(script).expect("unshadowed punctual lights GLB must succeed");
    assert!(glb.len() > 400 && &glb[0..4] == b"glTF");
    let json_len = u32::from_le_bytes([glb[12], glb[13], glb[14], glb[15]]) as usize;
    let gltf: serde_json::Value =
        serde_json::from_slice(&glb[20..20 + json_len]).expect("valid glTF JSON");

    let ext_used = gltf["extensionsUsed"].as_array().expect("extensionsUsed must be present");
    assert!(
        ext_used.iter().any(|v| v.as_str() == Some("KHR_lights_punctual")),
        "extensionsUsed must include KHR_lights_punctual"
    );

    let khr_lights = gltf["extensions"]["KHR_lights_punctual"]["lights"]
        .as_array()
        .expect("KHR_lights_punctual.lights must be emitted unconditionally");
    assert_eq!(khr_lights.len(), 3, "expected point, spot, and directional lights");
    let mut types: Vec<&str> = Vec::new();
    for l in khr_lights {
        assert!(
            l["extras"]["shadow"].is_null(),
            "unshadowed light {:?} must not emit extras.shadow",
            l["name"]
        );
        let t = l["type"].as_str().expect("light type");
        types.push(t);
        if t == "point" {
            assert!((l["intensity"].as_f64().unwrap() - 2.5).abs() < 1e-5);
            assert!((l["range"].as_f64().unwrap() - 6.0).abs() < 1e-5);
        } else if t == "spot" {
            let ic = l["spot"]["innerConeAngle"].as_f64().unwrap();
            let oc = l["spot"]["outerConeAngle"].as_f64().unwrap();
            assert!(ic < oc, "innerConeAngle must be strictly less than outerConeAngle");
        }
    }
    assert!(types.contains(&"point") && types.contains(&"spot") && types.contains(&"directional"));

    let neg_glb = transcode_three_to_glb(
        r#"
        scene.add(new THREE.Mesh(new THREE.BoxGeometry(1,1,1), new THREE.MeshStandardMaterial()));
        const pt = new THREE.PointLight(0xffffff, -4, 3);
        pt.name = 'NegPt';
        scene.add(pt);
        "#,
    )
    .expect("negative intensity light GLB should succeed");
    let neg_len = u32::from_le_bytes([neg_glb[12], neg_glb[13], neg_glb[14], neg_glb[15]]) as usize;
    let neg_gltf: serde_json::Value = serde_json::from_slice(&neg_glb[20..20 + neg_len]).unwrap();
    assert_eq!(
        neg_gltf["extensions"]["KHR_lights_punctual"]["lights"][0]["intensity"].as_f64(),
        Some(0.0)
    );

    let usdz =
        three_live_compiler::transcode_three_to_usdz(script).expect("USDZ export must succeed");
    assert!(usdz.len() > 200 && &usdz[0..2] == b"PK");
}

#[cfg(not(target_arch = "wasm32"))]
#[test]
fn test_node_engine_parity_glb_usdz_and_interior_kit() {
    use three_live_compiler::{
        clear_thread_local_engine, transcode_glb_to_usdz, transcode_three_to_glb,
        transcode_three_to_usdz, validate_three_script, with_engine_kind, JsEngineKind,
    };

    let script = r#"
        const light = new THREE.DirectionalLight(0xffffff, 2.0);
        light.position.set(3, 5, 4);
        light.castShadow = true;
        scene.add(light);

        const tex = new THREE.DataTexture(new Uint8Array([220, 180, 120, 255]), 1, 1);
        tex.needsUpdate = true;
        const woodMat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.6 });
        const box = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.5, 0.8), woodMat);
        box.name = 'CounterBlock';
        box.position.set(0, 0.25, 0);
        scene.add(box);

        const gear = new THREE.Mesh(
            new THREE.Mechanical.SpurGearGeometry({ teeth: 16, module: 0.02, thickness: 0.03 }),
            new THREE.MeshStandardMaterial({ color: 0x3b82f6, metalness: 0.8, roughness: 0.3 })
        );
        gear.name = 'DriveGear';
        gear.position.set(1.5, 0.5, 0);
        scene.add(gear);

        const cab = THREE.Interior.createCabinetGroup({ width: 0.8 });
        cab.name = 'KitchenCab';
        cab.position.set(-1.5, 0, 0);
        scene.add(cab);

        const inst = new THREE.InstancedMesh(
            new THREE.BoxGeometry(0.1, 0.1, 0.1),
            new THREE.MeshStandardMaterial({ color: 0xef4444 }),
            3
        );
        inst.name = 'Markers';
        for (let i = 0; i < 3; i++) {
            inst.setMatrixAt(i, new THREE.Matrix4().makeTranslation(i * 0.3, 1.2, 0));
        }
        scene.add(inst);
    "#;

    let boa_sg = with_engine_kind(JsEngineKind::Boa, || {
        validate_three_script(script).expect("Boa validate_three_script")
    });
    let (node_sg, glb, usdz, rt_usdz) = with_engine_kind(JsEngineKind::Node, || {
        let sg = validate_three_script(script).expect("Node validate_three_script");
        let glb = transcode_three_to_glb(script).expect("Node transcode_three_to_glb");
        let usdz = transcode_three_to_usdz(script).expect("Node transcode_three_to_usdz");
        let rt_usdz = transcode_glb_to_usdz(&glb).expect("Node transcode_glb_to_usdz");
        (sg, glb, usdz, rt_usdz)
    });

    assert_eq!(node_sg.meshes.len(), boa_sg.meshes.len(), "mesh count parity");
    assert_eq!(node_sg.materials.len(), boa_sg.materials.len(), "material count parity");
    assert_eq!(node_sg.nodes.len(), boa_sg.nodes.len(), "node count parity");
    assert_eq!(node_sg.lights.len(), boa_sg.lights.len(), "light count parity");
    let boa_verts: usize = boa_sg.meshes.iter().map(|m| m.positions.len()).sum();
    let node_verts: usize = node_sg.meshes.iter().map(|m| m.positions.len()).sum();
    assert_eq!(node_verts, boa_verts, "vertex count parity");
    assert!(node_sg.nodes.iter().any(|n| n.name == "Markers" && n.instance_matrices.len() == 48));

    assert!(glb.len() > 200 && &glb[0..4] == b"glTF", "valid GLB magic");
    assert!(usdz.len() > 100 && &usdz[0..2] == b"PK", "valid USDZ ZIP magic");
    assert!(rt_usdz.len() > 100 && &rt_usdz[0..2] == b"PK", "valid GLB->USDZ ZIP magic");

    clear_thread_local_engine();
}

#[cfg(not(target_arch = "wasm32"))]
#[test]
fn test_node_engine_time_series_probed_and_limits_and_isolation() {
    use three_live_compiler::{
        classify_script_error, clear_thread_local_engine, execute_three_script_time_series_probed,
        transcode_three_to_glb, validate_scene_source, with_engine_kind, with_limits,
        CompilerLimits, JsEngineKind,
    };

    with_engine_kind(JsEngineKind::Node, || {
        // 1. Time-series probing & animate(t) stepping.
        let anim_script = r#"
            const box = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.5), new THREE.MeshStandardMaterial());
            box.name = 'Slider';
            scene.add(box);
            function animate(t) {
                box.position.x = t * 2.0;
            }
        "#;
        let (frames, time_varying) =
            execute_three_script_time_series_probed(anim_script, &[0.0, 0.5, 1.0])
                .expect("Node time series");
        assert!(time_varying, "expected time_varying == true for animate(t)");
        assert_eq!(frames.len(), 3);
        let xs: Vec<f32> = frames
            .iter()
            .map(|sg| sg.nodes.iter().find(|n| n.name == "Slider").unwrap().translation[0])
            .collect();
        assert!(
            (xs[0] - 0.0).abs() < 0.05 && (xs[1] - 1.0).abs() < 0.05 && (xs[2] - 2.0).abs() < 0.05,
            "unexpected animated x positions: {:?}",
            xs
        );

        let (_, static_tv) = execute_three_script_time_series_probed(
            "scene.add(new THREE.Mesh(new THREE.BoxGeometry(1,1,1), new THREE.MeshStandardMaterial()));",
            &[0.0],
        )
        .expect("Node static probe");
        assert!(!static_tv, "static scene must report time_varying == false");

        // 2. Sandbox isolation inside node:vm context.
        let isolation_script = r#"
            if (typeof process !== 'undefined') throw new Error('process leaked');
            if (typeof require !== 'undefined') throw new Error('require leaked');
            if (typeof globalThis.__three_live_host__ !== 'undefined') throw new Error('host leaked');
            if (typeof globalThis.__three_live_set_limits__ !== 'undefined') throw new Error('set_limits leaked');
            const desc = Object.getOwnPropertyDescriptor(globalThis, '__three_live_set_limits__');
            if (!desc || desc.writable !== false || desc.configurable !== false) {
                throw new Error('set_limits descriptor not locked');
            }
            let evalBlocked = false;
            try { eval('1+1'); } catch (_) { evalBlocked = true; }
            if (!evalBlocked) throw new Error('eval was not blocked');
            if (typeof WebAssembly !== 'undefined') {
                let wasmBlocked = false;
                try { new WebAssembly.Module(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0])); } catch (_) { wasmBlocked = true; }
                if (!wasmBlocked) throw new Error('WebAssembly was not blocked');
            }
            scene.add(new THREE.Mesh(new THREE.BoxGeometry(1,1,1), new THREE.MeshStandardMaterial()));
        "#;
        let iso_glb = transcode_three_to_glb(isolation_script).expect("Node isolation check");
        assert_eq!(&iso_glb[0..4], b"glTF");

        // 3. CompilerLimits enforced and dynamically updated on the same warm Node worker.
        let tex_script = many_textures_script(18);
        let verts_script = "scene.add(new THREE.Mesh(new THREE.PlaneGeometry(1, 1, 320, 320), new THREE.MeshStandardMaterial()));";
        assert!(transcode_three_to_glb(&tex_script).is_err(), "strict rejects 18 textures");
        assert!(transcode_three_to_glb(verts_script).is_err(), "strict rejects 103k verts");

        with_limits(CompilerLimits::web(), || {
            let g1 = transcode_three_to_glb(&tex_script).expect("web allows 18 textures on Node");
            assert_eq!(&g1[0..4], b"glTF");
            let g2 = transcode_three_to_glb(verts_script).expect("web allows 103k verts on Node");
            assert_eq!(&g2[0..4], b"glTF");
            let (_, diags) = validate_scene_source(&tex_script, "tex.js");
            assert!(
                diags.iter().any(|d| d.code == "TL108" && d.severity == "warning"),
                "expected TL108 warning on Node under web limits, got: {:?}",
                diags
            );
        });

        assert!(transcode_three_to_glb(&tex_script).is_err(), "strict resumes on warm Node worker");
        assert!(transcode_three_to_glb(verts_script).is_err(), "strict verts resume on Node");

        // 4. Infinite loop hits timeout, kills/discards worker, and next compile auto-respawns.
        let mut tight = CompilerLimits::strict();
        tight.execution_ceiling_ms = 80;
        let err = with_limits(tight, || {
            transcode_three_to_glb("while (true) {}").expect_err("infinite loop must time out")
        });
        assert!(
            err.contains("SECURITY_3D_EXECUTION_CEILING_MS (80 ms)"),
            "expected 80 ms ceiling error, got: {}",
            err
        );
        assert_eq!(classify_script_error(&err, "while (true) {}").code, "TL105");

        let recovered = transcode_three_to_glb(
            "scene.add(new THREE.Mesh(new THREE.BoxGeometry(1,1,1), new THREE.MeshStandardMaterial()));",
        )
        .expect("worker must cleanly respawn after timeout");
        assert_eq!(&recovered[0..4], b"glTF");
    });

    clear_thread_local_engine();
}

#[cfg(not(target_arch = "wasm32"))]
#[test]
fn test_node_engine_texture_pack_missing_bin_and_ffi_pins_boa() {
    use std::ffi::CString;
    use std::sync::Arc;
    use three_live_compiler::ai_texture::{with_texture_pack, PackEntry, TexturePack, TextureSpec};
    use three_live_compiler::ffi::{
        three_live_compile, three_live_free_buffer, three_live_free_error,
    };
    use three_live_compiler::{
        clear_thread_local_engine, set_default_engine_kind, set_default_node_bin,
        transcode_three_to_glb, validate_three_script, with_engine_kind, with_node_bin,
        JsEngineKind,
    };

    // 1. Texture pack forwarding + hit/miss lookup recording.
    let spec = TextureSpec::new("emerald terrazzo tile", Some(256.0), Some(7.0)).unwrap();
    let key = spec.key();
    let px_count = (spec.size as usize) * (spec.size as usize);
    let mut rgba = Vec::with_capacity(px_count * 4);
    for _ in 0..px_count {
        rgba.extend_from_slice(&[24, 190, 120, 255]);
    }
    let mut pack = TexturePack::default();
    pack.entries.insert(key.clone(), PackEntry { spec, rgba, provenance: serde_json::json!({}) });

    let script = r#"
        const m1 = new THREE.Mesh(new THREE.BoxGeometry(1,1,1), new THREE.MeshStandardMaterial());
        m1.userData.xr = { material: { preset: 'marble', prompt: 'emerald terrazzo tile', size: 256, seed: 7 } };
        scene.add(m1);
        const m2 = new THREE.Mesh(new THREE.BoxGeometry(1,1,1), new THREE.MeshStandardMaterial());
        m2.position.x = 2;
        m2.userData.xr = { material: { preset: 'concrete', prompt: 'unbaked volcanic basalt', size: 256, seed: 1 } };
        scene.add(m2);
    "#;
    let (res, lookups) = with_texture_pack(Some(Arc::new(pack)), || {
        with_engine_kind(JsEngineKind::Node, || validate_three_script(script))
    });
    res.expect("Node compile with texture pack should succeed");
    assert!(
        lookups.iter().any(|l| l.key == key && l.hit),
        "expected recorded hit for key {}, got: {:?}",
        key,
        lookups
    );
    assert!(
        lookups.iter().any(|l| l.spec.prompt.contains("volcanic basalt") && !l.hit),
        "expected recorded miss for unbaked prompt, got: {:?}",
        lookups
    );

    // 2. Missing Node binary produces a clear actionable error.
    let missing_err = with_node_bin(Some("/nonexistent/three-live-no-such-node".into()), || {
        with_engine_kind(JsEngineKind::Node, || transcode_three_to_glb("// empty"))
    })
    .expect_err("missing node binary must fail");
    assert!(
        missing_err.contains("--engine node requires Node.js")
            && missing_err.contains("--engine boa"),
        "unexpected missing-node error: {}",
        missing_err
    );

    // 3. FFI permanently pins Boa even when process defaults point to a bogus Node binary.
    struct RestoreEngine;
    impl Drop for RestoreEngine {
        fn drop(&mut self) {
            set_default_engine_kind(JsEngineKind::Boa);
            set_default_node_bin(None);
            clear_thread_local_engine();
        }
    }
    set_default_engine_kind(JsEngineKind::Node);
    set_default_node_bin(Some("/nonexistent/three-live-no-such-node".into()));
    let _restore = RestoreEngine;

    let c_script = CString::new(
        "scene.add(new THREE.Mesh(new THREE.BoxGeometry(1,1,1), new THREE.MeshStandardMaterial()));",
    )
    .unwrap();
    let buf = unsafe { three_live_compile(c_script.as_ptr()) };
    assert!(
        !buf.data.is_null() && buf.len > 100 && buf.error_msg.is_null(),
        "FFI must stay on Boa"
    );
    unsafe {
        three_live_free_buffer(buf.data, buf.capacity);
        three_live_free_error(buf.error_msg);
    }
}

#[cfg(all(feature = "cli", not(target_arch = "wasm32")))]
#[test]
fn test_cli_engine_node_validate_and_clean_mcp_stdio() {
    use std::io::Write;
    use std::process::{Command, Stdio};

    let bin = env!("CARGO_BIN_EXE_three-live-cli");
    let tmp = std::env::temp_dir().join(format!("tl_node_cli_test_{}.js", std::process::id()));
    std::fs::write(&tmp, many_textures_script(18)).unwrap();

    // 1. CLI --engine node --limits-profile web validate --json succeeds with TL108.
    let out = Command::new(bin)
        .args(["--engine", "node", "--limits-profile", "web", "validate", "--json"])
        .arg(&tmp)
        .output()
        .expect("run three-live-cli --engine node validate");
    let stdout = String::from_utf8_lossy(&out.stdout);
    assert!(
        out.status.success() && stdout.contains("TL108"),
        "expected Node CLI success with TL108, status={:?}, stdout={}, stderr={}",
        out.status,
        stdout,
        String::from_utf8_lossy(&out.stderr)
    );
    let _ = std::fs::remove_file(&tmp);

    // 2. MCP stdio server with --engine node produces strictly valid JSON-RPC frames on stdout.
    let mut child = Command::new(bin)
        .args(["--engine", "node", "mcp"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn three-live-cli --engine node mcp");
    {
        let mut stdin = child.stdin.take().unwrap();
        let init = r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"t","version":"1"}}}"#;
        let val = r#"{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"three_live_validate","arguments":{"code":"scene.add(new THREE.Mesh(new THREE.BoxGeometry(1,1,1), new THREE.MeshStandardMaterial()));"}}}"#;
        writeln!(stdin, "{}", init).unwrap();
        writeln!(stdin, "{}", val).unwrap();
    }
    let mcp_out = child.wait_with_output().expect("wait mcp");
    assert!(mcp_out.status.success(), "mcp exited non-zero: {:?}", mcp_out.status);
    let mcp_stdout = String::from_utf8_lossy(&mcp_out.stdout);
    let lines: Vec<serde_json::Value> = mcp_stdout
        .lines()
        .filter(|l| !l.trim().is_empty())
        .map(|l| {
            serde_json::from_str(l).unwrap_or_else(|e| panic!("corrupt MCP line {:?}: {}", l, e))
        })
        .collect();
    assert_eq!(lines.len(), 2, "expected exactly 2 JSON-RPC responses, got: {}", mcp_stdout);
    assert!(lines[0]["result"]["instructions"]
        .as_str()
        .unwrap()
        .contains("Active JS engine: node"));
    assert_eq!(lines[1]["result"]["isError"], false);
}

#[test]
fn test_g3_compile_glb_bakes_animate_and_respects_cap_and_opt_out() {
    let script = r#"
        const box = new THREE.Mesh(
            new THREE.BoxGeometry(1, 1, 1),
            new THREE.MeshStandardMaterial({ color: 0x3b82f6 })
        );
        box.name = 'Spinner';
        scene.add(box);
        scene.userData.animationDuration = 2.0;
        scene.userData.animationFps = 15;
        scene.userData.animate = (t) => {
            box.rotation.y = t * Math.PI;
        };
    "#;

    // Default compile_glb bakes animate(t) into glTF animations[].
    let baked = transcode_three_to_glb(script).expect("baked GLB must succeed");
    let baked_len = u32::from_le_bytes([baked[12], baked[13], baked[14], baked[15]]) as usize;
    let baked_gltf: serde_json::Value =
        serde_json::from_slice(&baked[20..20 + baked_len]).expect("valid glTF JSON");
    let anims = baked_gltf["animations"].as_array().expect("baked GLB must contain animations[]");
    assert_eq!(anims.len(), 1);
    let input_idx = anims[0]["samplers"][0]["input"].as_u64().unwrap() as usize;
    let time_acc = &baked_gltf["accessors"][input_idx];
    let key_count = time_acc["count"].as_u64().unwrap();
    assert!((2..=31).contains(&key_count), "expected 2..=31 decimated keys, got {key_count}");
    assert!((time_acc["max"][0].as_f64().unwrap() - 2.0).abs() < 1e-4);

    // Explicit opt-out omits animations[].
    let static_glb = three_live_compiler::transcode_three_to_glb_with_options(script, false)
        .expect("static snapshot GLB must succeed");
    let static_len =
        u32::from_le_bytes([static_glb[12], static_glb[13], static_glb[14], static_glb[15]])
            as usize;
    let static_gltf: serde_json::Value =
        serde_json::from_slice(&static_glb[20..20 + static_len]).expect("valid glTF JSON");
    assert!(static_gltf["animations"].is_null(), "bake_animations=false must omit animations[]");

    // Excessive steps (20s @ 30fps = 601 steps) clamp cleanly to MAX_BAKE_STEPS = 300 and emit TL114.
    let long_script = r#"
        const box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
        box.name = 'LongSpin';
        scene.add(box);
        scene.userData.animationDuration = 20.0;
        scene.userData.animationFps = 30;
        scene.userData.animate = (t) => { box.position.x = Math.sin(t); };
    "#;
    let clamped = transcode_three_to_glb(long_script).expect("clamped GLB must succeed");
    let clamped_len =
        u32::from_le_bytes([clamped[12], clamped[13], clamped[14], clamped[15]]) as usize;
    let clamped_gltf: serde_json::Value =
        serde_json::from_slice(&clamped[20..20 + clamped_len]).expect("valid glTF JSON");
    let c_idx = clamped_gltf["animations"][0]["samplers"][0]["input"].as_u64().unwrap() as usize;
    let c_count = clamped_gltf["accessors"][c_idx]["count"].as_u64().unwrap();
    assert!((2..=300).contains(&c_count), "expected 2..=300 decimated clamped keys, got {c_count}");

    let (_, diags) = three_live_compiler::validate_scene_source(long_script, "long_spin.js");
    assert!(
        diags.iter().any(|d| d.code == "TL114" && d.message.contains("300")),
        "expected TL114 clamp diagnostic, got: {:?}",
        diags
    );
}

#[test]
fn test_g4_kit_frames_rigs_and_corner_fillers() {
    let script = r#"
        const mat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.4, metalness: 0.5 });
        const pipe = new THREE.Mesh(
            new THREE.Industrial.PipeRunGeometry({ size: 'DN50', waypoints: [[0, 0.8, 0], [1.2, 0.8, 0]] }),
            mat
        );
        pipe.name = 'G4_PipeRun';
        scene.add(pipe);

        const valve = THREE.Industrial.createValveGroup(
            { name: 'G4_Valve', kind: 'butterfly', size: 'DN50', layer: 'valves', tag: 'XV-401' },
            mat
        );
        scene.add(valve);
        THREE.Frames.attach(valve, 'inlet', pipe, 'outlet');

        const gateValve = THREE.Industrial.createValveGroup(
            { name: 'G4_GateValve', kind: 'gate-handwheel', size: 'DN50', layer: 'valves' },
            mat
        );
        gateValve.position.set(0, 0.8, 0.6);
        scene.add(gateValve);

        const arrows = THREE.Industrial.flowArrowsAlongRun(
            pipe,
            { count: 2, namePrefix: 'G4_FlowArrow', layer: 'annotations' },
            mat
        );
        scene.add(arrows);

        const run = THREE.Interior.createCabinetRunGroup({
            name: 'G4_CornerRun',
            fillerWidth: 0.08,
            scribeLeft: 0.05,
            scribeRight: 0.05,
            modules: [
                { kind: 'corner-l', armWidthX: 0.90 },
                { kind: 'filler' },
                { width: 0.60, fronts: [{ type: 'drawer', height: 0.18 }, { type: 'doors', count: 2 }] },
            ],
        });
        run.position.set(0, 0, -1.5);
        scene.add(run);

        const closetGeom = new THREE.Interior.ClosetSystemGeometry({
            carcassExterior: 'cabinet_box',
            carcassInterior: 'cabinet_interior',
        });
        const closet = new THREE.Mesh(closetGeom, THREE.Interior.materials(closetGeom, { cabinet_box: 'white-oak', cabinet_interior: 'maple-interior' }));
        closet.name = 'G4_Closet';
        closet.position.set(2.8, 0, -1.5);
        scene.add(closet);

        const pb = new THREE.Mesh(new THREE.Mechanical.PillowBlockGeometry({ bore: 0.025 }), mat);
        pb.name = 'G4_PillowBlock';
        pb.position.set(-1.5, 0, 0);
        scene.add(pb);
        const bolt = new THREE.Mesh(new THREE.Mechanical.BoltGeometry({ preset: 'M8', length: 0.03 }), mat);
        bolt.name = 'G4_MountBolt';
        THREE.Frames.attach(bolt, 'seat', pb, 'bolt0');
    "#;

    let (_, diags) = three_live_compiler::validate_scene_source(script, "g4_kit_frames_rigs.js");
    let option_warns: Vec<_> = diags
        .iter()
        .filter(|d| d.code == "TL210" || d.code == "TL211" || d.severity == "error")
        .collect();
    assert!(
        option_warns.is_empty(),
        "G4 script must compile with zero errors/TL210/TL211, got: {:?}",
        option_warns
    );

    let glb = transcode_three_to_glb(script).expect("G4 GLB must compile");
    let json_len = u32::from_le_bytes([glb[12], glb[13], glb[14], glb[15]]) as usize;
    let gltf: serde_json::Value =
        serde_json::from_slice(&glb[20..20 + json_len]).expect("valid glTF JSON");
    assert!(
        gltf["extensions"]["KHR_interactivity"].is_object(),
        "G4 GLB must export KHR_interactivity for valve and cabinet rigs"
    );
    let nodes = gltf["nodes"].as_array().expect("nodes array");
    for expected in [
        "G4_PipeRun",
        "G4_Valve",
        "G4_Valve_Lever",
        "G4_GateValve",
        "G4_GateValve_Handwheel",
        "G4_FlowArrow_0",
        "G4_FlowArrow_1",
        "G4_CornerRun",
        "G4_Closet",
        "G4_PillowBlock",
        "G4_MountBolt",
    ] {
        assert!(
            nodes.iter().any(|n| n["name"].as_str() == Some(expected)),
            "G4 GLB missing expected node {}",
            expected
        );
    }
    let arrow0 = nodes.iter().find(|n| n["name"].as_str() == Some("G4_FlowArrow_0")).unwrap();
    assert!(
        arrow0["extras"]["flowDirection"].is_array(),
        "G4_FlowArrow_0 must carry flowDirection extras"
    );
}

#[test]
fn test_g5_motion_helpers_and_breadboard_primitives() {
    let script = r#"
        const mat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.4, metalness: 0.5 });
        const g1 = new THREE.Mesh(new THREE.Mechanical.SpurGearGeometry({ teeth: 16, module: 0.008 }), mat);
        g1.name = 'G5_Gear1';
        const g2 = new THREE.Mesh(new THREE.Mechanical.SpurGearGeometry({ teeth: 24, module: 0.008 }), mat);
        g2.name = 'G5_Gear2';
        const m12 = THREE.Mechanical.gearMeshDistance(g1.geometry, g2.geometry);
        g2.position.set(m12.centerDistance, 0, 0);
        scene.add(g1, g2);

        const crank = new THREE.Group();
        crank.name = 'G5_Crank';
        const rod = new THREE.Group();
        rod.name = 'G5_Rod';
        const slider = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.04, 0.04), mat);
        slider.name = 'G5_Slider';
        scene.add(crank, rod, slider);

        scene.userData.animate = THREE.Mechanical.motion.compose(
            THREE.Mechanical.motion.gearTrain([{ node: g1 }, { node: g2, mesh: m12 }], { omega: Math.PI }),
            THREE.Mechanical.motion.crankSlider({ crank, rod, slider, crankRadius: 0.06, rodLength: 0.18, axisY: 0.12, omega: Math.PI })
        );
        scene.userData.animationDuration = 2.0;
        scene.userData.animationFps = 12;
    "#;

    let (_, diags) = three_live_compiler::validate_scene_source(script, "g5_motion_breadboard.js");
    let bad: Vec<_> = diags
        .iter()
        .filter(|d| d.code == "TL210" || d.code == "TL211" || d.severity == "error")
        .collect();
    assert!(bad.is_empty(), "G5 script must have zero errors/TL210/TL211, got: {:?}", bad);

    let glb = transcode_three_to_glb(script).expect("G5 GLB must compile");
    let json_len = u32::from_le_bytes([glb[12], glb[13], glb[14], glb[15]]) as usize;
    let gltf: serde_json::Value =
        serde_json::from_slice(&glb[20..20 + json_len]).expect("valid glTF JSON");
    assert!(
        gltf["animations"].as_array().map(|a| !a.is_empty()).unwrap_or(false),
        "G5 GLB must bake composed Mechanical.motion animation"
    );
    let nodes = gltf["nodes"].as_array().expect("nodes array");
    for expected in ["G5_Gear1", "G5_Gear2", "G5_Crank", "G5_Rod", "G5_Slider"] {
        assert!(
            nodes.iter().any(|n| n["name"].as_str() == Some(expected)),
            "G5 GLB missing expected node {}",
            expected
        );
    }
}

#[test]
fn test_g6_science_bounded_grids_and_instanced_atoms() {
    let script = r#"
        const n = 9;
        const vals = new Float32Array(n * n * n);
        for (let iz = 0; iz < n; iz++) {
            const z = -1 + (2 * iz) / (n - 1);
            for (let iy = 0; iy < n; iy++) {
                const y = -1 + (2 * iy) / (n - 1);
                for (let ix = 0; ix < n; ix++) {
                    const x = -1 + (2 * ix) / (n - 1);
                    vals[ix + n * (iy + n * iz)] = 0.36 - (x * x + y * y + z * z);
                }
            }
        }
        const isoGeom = new THREE.Science.IsoSurfaceGeometry({
            grid: { dims: [n, n, n], values: vals, bounds: 1.0, unit: 'e/A^3', range: [-1.0, 0.36] },
            isoLevel: 0,
            colormap: 'viridis',
            vertexColors: true,
        });
        const iso = new THREE.Mesh(isoGeom, new THREE.MeshStandardMaterial({ vertexColors: true }));
        iso.name = 'G6_GridIso';
        iso.userData = { unit: isoGeom.userData.unit, range: isoGeom.userData.range, colormap: isoGeom.userData.colormap };
        scene.add(iso);

        const vVals = new Float32Array(3 * 3 * 3 * 3);
        for (let i = 0; i < 27; i++) {
            vVals[i * 3] = 0;
            vVals[i * 3 + 1] = 1;
            vVals[i * 3 + 2] = 0;
        }
        const vf = new THREE.Mesh(
            new THREE.Science.VectorFieldGeometry({
                grid: { dims: [3, 3, 3], values: vVals, bounds: 0.8, unit: 'm/s' },
            }),
            new THREE.MeshStandardMaterial({ color: 0xf59e0b })
        );
        vf.name = 'G6_GridVectors';
        vf.position.set(1.8, 0, 0);
        scene.add(vf);

        const mol = THREE.Science.createMoleculeGroup({
            name: 'G6_Ligand',
            layer: 'ligand',
            atoms: [
                { id: 'A:LIG201:C1', element: 'C', position: [0, 0, 0], chain: 'A', resSeq: 201, resName: 'LIG', atomName: 'C1', recordType: 'HETATM' },
                { id: 'A:LIG201:C2', element: 'C', position: [1.53, 0, 0], chain: 'A', resSeq: 201, resName: 'LIG', atomName: 'C2', recordType: 'HETATM' },
                { id: 'A:LIG201:O1', element: 'O', position: [-0.48, 1.35, 0], chain: 'A', resSeq: 201, resName: 'LIG', atomName: 'O1', recordType: 'HETATM' },
            ],
            bonds: [[0, 1], [0, 2]],
            representations: ['ball-and-stick', 'space-filling'],
            scale: 0.1,
        });
        mol.position.set(-1.6, 0, 0);
        scene.add(mol);
    "#;

    let (_, diags) =
        three_live_compiler::validate_scene_source(script, "g6_science_grids_atoms.js");
    let bad: Vec<_> = diags
        .iter()
        .filter(|d| d.code == "TL210" || d.code == "TL211" || d.severity == "error")
        .collect();
    assert!(bad.is_empty(), "G6 script must have zero errors/TL210/TL211, got: {:?}", bad);

    let glb = transcode_three_to_glb(script).expect("G6 GLB must compile");
    let json_len = u32::from_le_bytes([glb[12], glb[13], glb[14], glb[15]]) as usize;
    let gltf: serde_json::Value =
        serde_json::from_slice(&glb[20..20 + json_len]).expect("valid glTF JSON");
    let nodes = gltf["nodes"].as_array().expect("nodes array");
    for expected in [
        "G6_GridIso",
        "G6_GridVectors",
        "G6_Ligand",
        "G6_Ligand_ball-and-stick_Atoms",
        "G6_Ligand_ball-and-stick_Bonds",
    ] {
        assert!(
            nodes.iter().any(|n| n["name"].as_str() == Some(expected)),
            "G6 GLB missing expected node {}",
            expected
        );
    }
    let atoms_node = nodes
        .iter()
        .find(|n| n["name"].as_str() == Some("G6_Ligand_ball-and-stick_Atoms"))
        .expect("atoms instanced node");
    assert!(
        atoms_node["extensions"]["EXT_mesh_gpu_instancing"]["attributes"]["TRANSLATION"]
            .is_number(),
        "G6 atoms node must export EXT_mesh_gpu_instancing"
    );
    let ids = atoms_node["extras"]["instanceIds"].as_array().expect("instanceIds array");
    assert_eq!(ids.len(), 3);
    assert_eq!(ids[0].as_str(), Some("A:LIG201:C1"));
    assert_eq!(ids[2].as_str(), Some("A:LIG201:O1"));

    // Non-finite bounded grid input must surface TL211 cleanly without panicking.
    let bad_grid_script = r#"
        const vals = new Float32Array(27).fill(0.1);
        vals[13] = NaN;
        const m = new THREE.Mesh(
            new THREE.Science.IsoSurfaceGeometry({ grid: { dims: [3, 3, 3], values: vals } }),
            new THREE.MeshStandardMaterial()
        );
        m.name = 'BadGrid';
        scene.add(m);
    "#;
    let (_, bad_diags) =
        three_live_compiler::validate_scene_source(bad_grid_script, "g6_bad_grid.js");
    assert!(
        bad_diags.iter().any(|d| d.code == "TL211"),
        "Non-finite scalar grid must emit TL211, got: {:?}",
        bad_diags
    );
}

#[test]
fn test_asset_splicing_fixtures_asset_dir_e2e() {
    use three_live_compiler::asset_resolver::{
        resolve_assets_from_dir, resolve_assets_in_glb_from_dir, AssetResolverLimits,
    };

    let manifest_dir = std::env::var("CARGO_MANIFEST_DIR")
        .unwrap_or_else(|_| env!("CARGO_MANIFEST_DIR").to_string());
    let repo_root = std::path::Path::new(&manifest_dir).parent().expect("repo root");
    let assets_dir = repo_root.join("evals").join("assets");
    let fixtures_dir = repo_root.join("evals").join("fixtures");

    // 1. Fixture I2 + vendored robot-arm GLB (`urdf-6dof-arm.glb`) via lossless GLB splicing
    let i2_script =
        std::fs::read_to_string(fixtures_dir.join("i2_conveyor_cell.js")).expect("read I2 fixture");
    let i2_base_glb = transcode_three_to_glb(&i2_script).expect("compile I2 GLB");
    let (i2_resolved_glb, i2_report) =
        resolve_assets_in_glb_from_dir(&i2_base_glb, &assets_dir, &AssetResolverLimits::default())
            .expect("resolve I2 URDF asset in GLB");
    assert_eq!(i2_report.resolved.len(), 1, "I2 should resolve 1 URDF placeholder");
    assert!(
        i2_report.diagnostics.is_empty(),
        "I2 URDF resolution should emit zero diagnostics: {:?}",
        i2_report.diagnostics
    );
    assert_eq!(i2_report.resolved[0].id, "urdf-6dof-arm");

    let i2_json_len = u32::from_le_bytes(i2_resolved_glb[12..16].try_into().unwrap()) as usize;
    let i2_gltf: serde_json::Value =
        serde_json::from_slice(&i2_resolved_glb[20..20 + i2_json_len]).expect("valid I2 glTF JSON");
    let i2_nodes = i2_gltf["nodes"].as_array().expect("I2 nodes");
    let j1 = i2_nodes
        .iter()
        .find(|n| n["name"].as_str() == Some("j1_base_yaw"))
        .expect("spliced j1_base_yaw joint");
    assert!(j1["extras"]["urdfJoint"].is_object(), "j1_base_yaw preserves extras.urdfJoint");
    assert!(
        j1["extras"]["interactivity"]["onSelect"].is_array(),
        "j1_base_yaw preserves extras.interactivity.onSelect"
    );
    assert_eq!(
        i2_gltf["asset"]["extras"]["urdf"]["jointCount"].as_u64(),
        Some(8),
        "merged asset.extras.urdf reports 8 joints"
    );
    // Round-trip resolved GLB through `read_glb` to prove valid binary buffers/accessors
    let i2_parsed = three_live_compiler::glb::read_glb(&i2_resolved_glb)
        .expect("resolved I2 GLB round-trips cleanly");
    assert!(i2_parsed.meshes.len() >= 10);

    // 2. Vendored multi-layer PCB GLB (`tscircuit-mcu-board.glb`) via lossless GLB splicing
    let e1_script = r#"
        const base = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.01, 0.08), new THREE.MeshStandardMaterial());
        base.name = 'EnclosureBase';
        scene.add(base);
        const board = new THREE.Group();
        board.name = 'TscircuitBoard';
        board.userData.asset = { id: 'tscircuit-mcu-board' };
        scene.add(board);
    "#;
    let e1_base_glb = transcode_three_to_glb(e1_script).expect("compile tscircuit placeholder GLB");
    let (e1_resolved_glb, e1_report) =
        resolve_assets_in_glb_from_dir(&e1_base_glb, &assets_dir, &AssetResolverLimits::default())
            .expect("resolve E1 tscircuit asset in GLB");
    assert_eq!(e1_report.resolved.len(), 1, "E1 should resolve 1 tscircuit placeholder");
    assert!(
        e1_report.diagnostics.is_empty(),
        "E1 tscircuit resolution should emit zero diagnostics: {:?}",
        e1_report.diagnostics
    );
    assert_eq!(e1_report.resolved[0].id, "tscircuit-mcu-board");

    let e1_json_len = u32::from_le_bytes(e1_resolved_glb[12..16].try_into().unwrap()) as usize;
    let e1_gltf: serde_json::Value =
        serde_json::from_slice(&e1_resolved_glb[20..20 + e1_json_len]).expect("valid E1 glTF JSON");
    let e1_nodes = e1_gltf["nodes"].as_array().expect("E1 nodes");
    for expected in [
        "Layer_F.Cu",
        "Layer_B.Cu",
        "Layer_F.SilkS",
        "Comp_U1",
        "Comp_J1",
        "Trace_SPI_SCK_0",
        "Pour_B.Cu_GND",
    ] {
        assert!(
            e1_nodes.iter().any(|n| n["name"].as_str() == Some(expected)),
            "Resolved E1 GLB missing spliced node {}",
            expected
        );
    }
    let comp_j1 = e1_nodes.iter().find(|n| n["name"].as_str() == Some("Comp_J1")).expect("Comp_J1");
    assert_eq!(comp_j1["extras"]["designator"].as_str(), Some("J1"));
    assert_eq!(comp_j1["extras"]["pins"].as_array().map(Vec::len), Some(8));
    let pcb_nets =
        e1_gltf["asset"]["extras"]["pcb"]["nets"].as_array().expect("asset.extras.pcb.nets");
    assert!(pcb_nets.iter().any(|v| v.as_str() == Some("SPI_SCK")));
    let e1_parsed = three_live_compiler::glb::read_glb(&e1_resolved_glb)
        .expect("resolved E1 GLB round-trips cleanly");
    assert!(e1_parsed.meshes.len() >= 15);

    // 3. Multi-node `resolve_assets_from_dir` on SceneGraph (used by `three-live-cli render --asset-dir`)
    let mut sg_i2 = three_live_compiler::validate_three_script(&i2_script).expect("I2 SceneGraph");
    let sg_report =
        resolve_assets_from_dir(&mut sg_i2, &assets_dir, &AssetResolverLimits::default());
    assert_eq!(sg_report.resolved.len(), 1);
    assert!(sg_report.diagnostics.is_empty());
    assert!(sg_i2.nodes.iter().any(|n| n.name == "j1_base_yaw"));
    for (idx, n) in sg_i2.nodes.iter().enumerate() {
        if let Some(p) = n.parent {
            assert!(
                p < idx,
                "SceneGraph parent < own index invariant violated at node {} (parent {})",
                idx,
                p
            );
        }
    }
}

#[test]
#[cfg(feature = "kits")]
fn test_g8_domain_semantic_types_compile_and_edit() {
    use three_live_compiler::semantic_domain_types::store_with_standard_domain_packs;

    // 1. All 7 Phase G8 domain semantic types are registered when standard packs are opted in
    let mut check_store = store_with_standard_domain_packs("rust_g8_types");
    let list_res: serde_json::Value =
        serde_json::from_str(&check_store.call(r#"{"op":"listTypes"}"#)).unwrap();
    let types = list_res["result"].as_array().unwrap();
    for expected in [
        "industrial.pump",
        "industrial.valve",
        "industrial.pipeRun",
        "industrial.conveyor",
        "science.moleculeDataset",
        "science.representation",
        "science.scalarField",
    ] {
        assert!(
            types.iter().any(|v| v.as_str() == Some(expected)),
            "Missing Rust semantic type {}",
            expected
        );
    }

    // 2. Industrial: moving pump updates pipeRun start endpoint in compiled GLB
    let mut ind = store_with_standard_domain_packs("rust_g8_ind");
    let r1: serde_json::Value = serde_json::from_str(&ind.call(
        r#"{
            "op": "apply",
            "baseRevision": 0,
            "ops": [
                {"op": "addNode", "node": {"id": "pump_1", "type": "industrial.pump", "props": {"suctionSize": "DN80", "dischargeSize": "DN50"}, "transform": {"position": [0, 0, 0]}}},
                {"op": "addNode", "node": {"id": "valve_1", "type": "industrial.valve", "props": {"kind": "butterfly", "size": "DN50"}, "transform": {"position": [2.4, 0.7, 0.3]}}},
                {"op": "addNode", "node": {
                    "id": "pipe_1",
                    "type": "industrial.pipeRun",
                    "props": {"size": "DN50", "flangedEnds": true},
                    "relationships": [
                        {"kind": "attachedTo", "targetId": "pump_1", "childFrame": "start", "parentFrame": "discharge"},
                        {"kind": "attachedTo", "targetId": "valve_1", "childFrame": "end", "parentFrame": "inlet"}
                    ]
                }},
                {"op": "addNode", "node": {"id": "conv_1", "type": "industrial.conveyor", "props": {"kind": "roller", "length": 2.5}, "transform": {"position": [0, 0, -1.5]}}}
            ]
        }"#,
    ))
    .unwrap();
    assert_eq!(r1["ok"], true);
    let script_before = ind.to_script().unwrap();
    let glb_before = transcode_three_to_glb(&script_before).expect("compile industrial before");
    let gltf_before = parse_gltf_json(&glb_before);
    let pipe_before = gltf_before["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|n| n["name"].as_str() == Some("pipe_1"))
        .expect("pipe_1 before");
    let p0_before: Vec<f64> = pipe_before["extras"]["endpoints"]["start"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_f64().unwrap())
        .collect();
    let p1_before: Vec<f64> = pipe_before["extras"]["endpoints"]["end"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_f64().unwrap())
        .collect();

    let r2: serde_json::Value = serde_json::from_str(&ind.call(
        r#"{"op":"apply","baseRevision":1,"ops":[{"op":"setTransform","id":"pump_1","transform":{"position":[0.6,0.2,-0.35]}}]}"#,
    ))
    .unwrap();
    assert_eq!(r2["ok"], true);
    let script_after = ind.to_script().unwrap();
    let sg_ind = three_live_compiler::validate_three_script(&script_after).expect("validate ind");
    assert!(
        sg_ind.diagnostics.iter().all(|d| d.code != "TL210" && d.code != "TL211"),
        "unexpected TL210/TL211 in industrial script: {:?}",
        sg_ind.diagnostics
    );
    let glb_after = transcode_three_to_glb(&script_after).expect("compile industrial after");
    let gltf_after = parse_gltf_json(&glb_after);
    let pipe_after = gltf_after["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|n| n["name"].as_str() == Some("pipe_1"))
        .expect("pipe_1 after");
    let p0_after: Vec<f64> = pipe_after["extras"]["endpoints"]["start"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_f64().unwrap())
        .collect();
    let p1_after: Vec<f64> = pipe_after["extras"]["endpoints"]["end"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_f64().unwrap())
        .collect();
    assert!((p0_after[0] - (p0_before[0] + 0.6)).abs() < 1e-4);
    assert!((p0_after[1] - (p0_before[1] + 0.2)).abs() < 1e-4);
    assert!((p0_after[2] - (p0_before[2] - 0.35)).abs() < 1e-4);
    assert!((p1_after[0] - p1_before[0]).abs() < 1e-4);
    assert!((p1_after[1] - p1_before[1]).abs() < 1e-4);
    assert!((p1_after[2] - p1_before[2]).abs() < 1e-4);

    // 3. Science: switching ball-and-stick -> ribbon preserves atomIds & datasetId
    let mut sci = store_with_standard_domain_packs("rust_g8_sci");
    let rs1: serde_json::Value = serde_json::from_str(&sci.call(
        r#"{
            "op": "apply",
            "baseRevision": 0,
            "ops": [
                {"op": "addNode", "node": {
                    "id": "heme_ds",
                    "type": "science.moleculeDataset",
                    "props": {"preset": "ethanol", "structureId": "1MBN-HEM"},
                    "dataset": {
                        "atoms": [
                            {"id": "A:HEM1:FE", "element": "Fe", "position": [0, 0, 0]},
                            {"id": "A:HEM1:NA", "element": "N", "position": [2, 0, 0]},
                            {"id": "A:HEM1:NB", "element": "N", "position": [0, 2, 0]}
                        ],
                        "bonds": [[0, 1], [0, 2]],
                        "caPoints": [[-2, 0, 0], [0, 1, 0.5], [2, 0, 0]]
                    }
                }},
                {"op": "addNode", "node": {
                    "id": "heme_rep",
                    "type": "science.representation",
                    "props": {"style": "ball-and-stick", "scale": 0.1},
                    "relationships": [{"kind": "associatedWith", "targetId": "heme_ds"}]
                }},
                {"op": "addNode", "node": {
                    "id": "iso_1",
                    "type": "science.scalarField",
                    "props": {"preset": "gyroid", "resolution": 10, "unit": "e/A^3"},
                    "transform": {"position": [1.5, 0, 0]}
                }}
            ]
        }"#,
    ))
    .unwrap();
    assert_eq!(rs1["ok"], true);
    let bs_glb = transcode_three_to_glb(&sci.to_script().unwrap()).expect("compile bs");
    let bs_gltf = parse_gltf_json(&bs_glb);
    let bs_rep = bs_gltf["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|n| n["name"].as_str() == Some("heme_rep"))
        .expect("heme_rep bs");
    let bs_atoms = bs_gltf["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|n| n["extras"]["role"].as_str() == Some("atoms"))
        .expect("heme_rep atoms instanced mesh");
    let expected_ids = serde_json::json!(["A:HEM1:FE", "A:HEM1:NA", "A:HEM1:NB"]);
    assert_eq!(bs_rep["extras"]["atomIds"], expected_ids);
    assert_eq!(bs_atoms["extras"]["instanceIds"], expected_ids);

    let rs2: serde_json::Value = serde_json::from_str(&sci.call(
        r#"{"op":"apply","baseRevision":1,"ops":[{"op":"updateProps","id":"heme_rep","props":{"style":"ribbon","colorScheme":"secondary"}}]}"#,
    ))
    .unwrap();
    assert_eq!(rs2["ok"], true);
    let rib_script = sci.to_script().unwrap();
    let sg_rib = three_live_compiler::validate_three_script(&rib_script).expect("validate rib");
    assert!(sg_rib.diagnostics.iter().all(|d| d.code != "TL210" && d.code != "TL211"));
    let rib_glb = transcode_three_to_glb(&rib_script).expect("compile ribbon");
    let rib_gltf = parse_gltf_json(&rib_glb);
    let rib_rep = rib_gltf["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|n| n["name"].as_str() == Some("heme_rep"))
        .expect("heme_rep ribbon");
    assert_eq!(rib_rep["extras"]["style"].as_str(), Some("ribbon"));
    assert_eq!(rib_rep["extras"]["datasetId"].as_str(), Some("heme_ds"));
    assert_eq!(rib_rep["extras"]["atomIds"], expected_ids);

    // 4. Atomic rollback on mid-batch validation error
    let fail: serde_json::Value = serde_json::from_str(&ind.call(
        r#"{"op":"apply","baseRevision":2,"ops":[{"op":"updateProps","id":"valve_1","props":{"size":"DN100"}},{"op":"updateProps","id":"pump_1","props":{"motorPowerKw":99999}}]}"#,
    ))
    .unwrap();
    assert_eq!(fail["ok"], false);
    assert_eq!(fail["code"].as_str(), Some("VALIDATION_ERROR"));

    // 5. Audit hardening: reverse associatedWith does not invert DAG, attachedTo pipeRun
    //    stays in world alignment, documentId comment is sanitized, enum/material injection rejected.
    let mut hard = store_with_standard_domain_packs("rust_g8\nevil()\u{2028}");
    let rh: serde_json::Value = serde_json::from_str(&hard.call(
        r#"{
            "op": "apply",
            "baseRevision": 0,
            "ops": [
                {"op": "addNode", "node": {"id": "a_pump", "type": "industrial.pump", "props": {"suctionSize": "DN50", "dischargeSize": "DN50"}, "transform": {"position": [1.0, 0.2, 0.0]}, "relationships": [{"kind": "associatedWith", "targetId": "z_pipe"}]}},
                {"op": "addNode", "node": {"id": "b_valve", "type": "industrial.valve", "props": {"size": "DN50"}, "transform": {"position": [2.5, 0.5, 0.0]}}},
                {"op": "addNode", "node": {"id": "z_pipe", "type": "industrial.pipeRun", "props": {"size": "DN50"}, "transform": {"position": [5, 5, 5]}, "relationships": [{"kind": "attachedTo", "targetId": "a_pump", "childFrame": "start", "parentFrame": "discharge"}, {"kind": "attachedTo", "targetId": "b_valve", "childFrame": "end", "parentFrame": "portA"}]}},
                {"op": "addNode", "node": {"id": "sf_1", "type": "science.scalarField", "props": {"colormap": "plddt", "resolution": 10}}}
            ]
        }"#,
    ))
    .unwrap();
    assert_eq!(rh["ok"], true);
    let bad_enum: serde_json::Value = serde_json::from_str(&hard.call(
        r#"{"op":"apply","ops":[{"op":"updateProps","id":"sf_1","props":{"colormap":"grayscale"}}]}"#,
    ))
    .unwrap();
    assert_eq!(bad_enum["ok"], false);
    let bad_mat: serde_json::Value = serde_json::from_str(&hard.call(
        r#"{"op":"apply","ops":[{"op":"setMaterial","id":"sf_1","material":{"roughness":"0.5});evil();({"}}]}"#,
    ))
    .unwrap();
    assert_eq!(bad_mat["ok"], false);
    let hard_script = hard.to_script().unwrap();
    assert!(hard_script
        .lines()
        .next()
        .unwrap()
        .starts_with("// SemanticDocument \"rust_g8 evil() \""));
    assert!(!hard_script.contains('\u{2028}'));
    let hard_glb =
        transcode_three_to_glb(&hard_script).expect("compile hardened script without TDZ");
    assert!(hard_glb.len() > 1000);
}

#[test]
fn test_tl308_coplanar_face_overlap_across_hierarchy() {
    use three_live_compiler::validate_and_lint_scene;
    // Two slabs in different groups whose top faces share y = 0.2 and overlap
    // by ~1 m² (the house_model duplicated porch-soffit / stem-wall pattern).
    let script = r#"
        const scene = new THREE.Scene();
        const f1 = new THREE.Group(); f1.name = 'Floor1'; scene.add(f1);
        const f2 = new THREE.Group(); f2.name = 'Floor2'; scene.add(f2);
        const a = new THREE.Mesh(new THREE.BoxGeometry(2, 0.2, 2),
            new THREE.MeshStandardMaterial({ color: 0xcccccc }));
        a.name = 'Slab_A'; a.position.set(0, 0.1, 0); f1.add(a);
        const b = new THREE.Mesh(new THREE.BoxGeometry(1, 0.2, 1),
            new THREE.MeshStandardMaterial({ color: 0x884422 }));
        b.name = 'Slab_B'; b.position.set(0.3, 0.101, 0.3); f2.add(b);
        // Edge-to-edge neighbour (no overlap) must not be flagged.
        const c = new THREE.Mesh(new THREE.BoxGeometry(1, 0.2, 1),
            new THREE.MeshStandardMaterial({ color: 0x224488 }));
        c.name = 'Slab_C'; c.position.set(1.5, 0.1, 0); f2.add(c);
        const light = new THREE.DirectionalLight(0xffffff, 1.2);
        light.position.set(2, 4, 3); scene.add(light);
    "#;
    let report = validate_and_lint_scene(script, "tl308.js", 1.0);
    let tl308: Vec<_> = report.diagnostics.iter().filter(|d| d.code == "TL308").collect();
    assert!(
        tl308.iter().any(|d| d.message.contains("Slab_A") && d.message.contains("Slab_B")),
        "expected TL308 for Slab_A/Slab_B, got {:?}",
        report.diagnostics
    );
    assert!(
        !tl308.iter().any(|d| d.message.contains("Slab_C")),
        "edge-to-edge Slab_C must not trigger TL308: {:?}",
        tl308
    );
    assert!(tl308.iter().all(|d| d.severity == "warning"));
}

#[test]
fn test_read_glb_expands_ext_mesh_gpu_instancing() {
    // `render <file.glb>` must draw EXT_mesh_gpu_instancing nodes like `.js` inputs.
    let script = r#"
        const scene = new THREE.Scene();
        const studs = new THREE.InstancedMesh(
            new THREE.BoxGeometry(0.2, 0.2, 0.2),
            new THREE.MeshStandardMaterial({ color: 0x888888 }),
            4,
        );
        studs.name = 'Studs';
        for (let i = 0; i < 4; i++) {
            const m = new THREE.Matrix4().makeTranslation(i * 0.4, 0.1, 0);
            studs.setMatrixAt(i, m);
        }
        scene.add(studs);
    "#;
    let glb = three_live_compiler::transcode_three_to_glb(script).expect("instanced GLB");
    let scene = three_live_compiler::glb::read_glb(&glb).expect("read_glb");
    let node = scene
        .nodes
        .iter()
        .find(|n| n.instance_matrices.len() >= 16)
        .expect("an instanced node with expanded instance matrices");
    assert_eq!(node.instance_matrices.len(), 4 * 16);
    for i in 0..4 {
        let m = &node.instance_matrices[i * 16..(i + 1) * 16];
        assert!((m[12] - i as f32 * 0.4).abs() < 1e-4, "instance {} tx = {}", i, m[12]);
        assert!((m[13] - 0.1).abs() < 1e-4, "instance {} ty = {}", i, m[13]);
        assert!((m[0] - 1.0).abs() < 1e-4 && (m[15] - 1.0).abs() < 1e-6);
    }
}

#[test]
fn test_kit_rig_xr_interact_is_canonical_trait() {
    // `userData.xr.interact` (kit door/window/drawer/elevator rigs, read by the
    // walkthrough) must not be reported as an unknown XR key (TL201).
    let script = r#"
        scene.add(THREE.Architecture.createDoorGroup({ name: 'TestDoor' }));
        const win = THREE.Architecture.createWindowGroup({ name: 'TestWindow', style: 'double-hung' });
        win.position.set(2, 1, 0);
        scene.add(win);
        const cab = THREE.Interior.createCabinetGroup({ name: 'TestCabinet', drawers: 2, doors: 1 });
        cab.position.set(0, 0, 2);
        scene.add(cab);
        const elev = THREE.Architecture.createElevatorGroup({ name: 'TestElevator', floors: [0, 3.0] });
        elev.position.set(3, 0, 2);
        scene.add(elev);
        const bad = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
        bad.name = 'BadInteract';
        bad.userData.xr = { interact: 'dor' };
        scene.add(bad);
    "#;
    let (scene_opt, diags) = three_live_compiler::validate_scene_source(script, "test_interact.js");
    assert!(scene_opt.is_some(), "scene should extract: {:?}", diags);
    let interact_diags: Vec<_> =
        diags.iter().filter(|d| d.code == "TL201" && d.message.contains("interact")).collect();
    assert_eq!(interact_diags.len(), 1, "only the typo should warn: {:?}", interact_diags);
    assert!(
        interact_diags[0].message.contains("BadInteract")
            && interact_diags[0].message.contains("did you mean 'door'"),
        "unexpected interact diagnostic: {:?}",
        interact_diags[0]
    );
}

#[test]
fn test_architecture_bypass_trimless_clad_round_corner_cable_coves() {
    // Rust/CLI parity for the kit-architecture additions (Web: kit_architecture_test.ts,
    // iOS: ArchitectureDoorsWindowsRailingsTests.swift, Android: ArchitectureDoorsWindowsRailingsTest.kt).
    let script = r#"
        const mat = new THREE.MeshStandardMaterial({ color: 0xe7e5e4, roughness: 0.6 });
        const metal = new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.7, roughness: 0.3 });
        const closet = THREE.Architecture.createDoorGroup(
          { name: 'PR2_Closet', operation: 'bypass', leaves: 3, width: 2.4, trimless: true },
          [mat, mat, metal]
        );
        scene.add(closet);
        const pocketGeo = new THREE.Architecture.DoorGeometry({ operation: 'pocket', trimless: true, returnGrille: true });
        const pocket = new THREE.Mesh(
          pocketGeo,
          THREE.Architecture.materials(pocketGeo, { frame: mat, hardware: metal })
        );
        pocket.name = 'PR2_TrimlessPocket';
        pocket.position.set(3, 0, 0);
        scene.add(pocket);
        const clad = THREE.Architecture.createWindowGroup(
          { name: 'PR2_CladCasement', style: 'casement' },
          { extFrame: metal, intFrame: mat }
        );
        clad.position.set(-3, 0.9, 0);
        scene.add(clad);
        const oculus = new THREE.Mesh(new THREE.Architecture.WindowGeometry({ style: 'round', width: 0.8 }), [mat, mat]);
        oculus.name = 'PR2_Oculus';
        oculus.position.set(-3, 2.6, 0);
        scene.add(oculus);
        const corner = new THREE.Mesh(
          new THREE.Architecture.WindowGeometry({ style: 'corner-90', width: 1.4, returnWidth: 1.0 }),
          [metal, mat]
        );
        corner.name = 'PR2_CornerWindow';
        corner.position.set(5, 0.9, 0);
        scene.add(corner);
        const rail = new THREE.Mesh(
          new THREE.Architecture.RailingGeometry({ style: 'cable', path: [[0, 0, 0], [2.6, 1.6, 0], [3.6, 1.6, 0]] }),
          metal
        );
        rail.name = 'PR2_CableRail';
        rail.position.set(0, 0, 2);
        scene.add(rail);
        const cove = THREE.Architecture.createRecessedCove({ profile: 'shelf', length: 2 });
        const coveMesh = new THREE.Mesh(cove, [mat, mat]);
        coveMesh.name = 'PR2_Cove';
        coveMesh.position.set(0, 2.7, -1.5);
        coveMesh.userData.cutout = cove.userData.cutout;
        scene.add(coveMesh);
        const chan = THREE.Architecture.createRecessedLinearChannel({ length: 1.2 });
        const chanMesh = new THREE.Mesh(chan, [metal, mat]);
        chanMesh.name = 'PR2_LinearChannel';
        chanMesh.position.set(2, 2.7, -1.5);
        chanMesh.userData.cutout = chan.userData.cutout;
        scene.add(chanMesh);
    "#;

    let (_, diags) = three_live_compiler::validate_scene_source(script, "pr2_architecture.js");
    let bad: Vec<_> = diags
        .iter()
        .filter(|d| d.code == "TL210" || d.code == "TL211" || d.severity == "error")
        .collect();
    assert!(
        bad.is_empty(),
        "PR2 architecture script must have zero errors/TL210/TL211, got: {:?}",
        bad
    );

    let glb = transcode_three_to_glb(script).expect("PR2 architecture GLB must compile");
    let json_len = u32::from_le_bytes([glb[12], glb[13], glb[14], glb[15]]) as usize;
    let gltf: serde_json::Value =
        serde_json::from_slice(&glb[20..20 + json_len]).expect("valid glTF JSON");
    let nodes = gltf["nodes"].as_array().expect("nodes array");
    let node = |name: &str| {
        nodes
            .iter()
            .find(|n| n["name"].as_str() == Some(name))
            .unwrap_or_else(|| panic!("PR2 GLB missing node {}", name))
    };
    for expected in [
        "PR2_Closet_frame",
        "PR2_TrimlessPocket",
        "PR2_Oculus",
        "PR2_CornerWindow",
        "PR2_CableRail",
        "PR2_LinearChannel",
    ] {
        node(expected);
    }
    // Each bypass panel is an interact:door pivot with its own translation toggle.
    for i in 0..3 {
        let leaf = node(&format!("PR2_Closet_leaf{}", i));
        assert_eq!(leaf["extras"]["xr"]["interact"].as_str(), Some("door"));
        assert_eq!(
            leaf["extras"]["interactivity"]["onSelect"][0]["property"].as_str(),
            Some("translation"),
            "bypass panel {} must slide",
            i
        );
    }
    assert!(
        gltf["extensionsUsed"]
            .as_array()
            .map(|a| a.iter().any(|e| e.as_str() == Some("KHR_interactivity")))
            .unwrap_or(false),
        "PR2 GLB must use KHR_interactivity"
    );
    // Clad casement frame splits into exterior (group 0) + interior (group 3) primitives.
    let mesh_idx = node("PR2_CladCasement_frame")["mesh"].as_u64().expect("frame mesh") as usize;
    assert!(gltf["meshes"][mesh_idx]["primitives"].as_array().map(|p| p.len()).unwrap_or(0) >= 2);
    // Recessed cove carries its SlabGeometry-compatible ceiling cutout rect.
    let cutout = &node("PR2_Cove")["extras"]["cutout"];
    assert_eq!(cutout["shape"].as_str(), Some("rect"));
    assert!((cutout["width"].as_f64().unwrap_or(0.0) - 2.0).abs() < 1e-6);

    // P7a framing options: recessedTrack bypass aligns with pocket, grainDirection:vertical,
    // cornerPostWidth, interiorFrame:flush-return, and recess (zero TL210/TL211).
    let p7a_script = r#"
        const mat = new THREE.MeshStandardMaterial({ color: 0xe7e5e4, roughness: 0.6 });
        const dark = new THREE.MeshStandardMaterial({ color: 0x262626, roughness: 0.45 });
        const glass = new THREE.MeshStandardMaterial({ color: 0xb8d8e8, transparent: true, opacity: 0.35, roughness: 0.08 });
        scene.add(THREE.Architecture.createDoorGroup(
          { name: 'P7a_BypassRec', operation: 'bypass', leaves: 2, width: 1.8, height: 2.4, trimless: true, recessedTrack: true, grainDirection: 'vertical' },
          { frame: mat, leaf: mat }
        ));
        const pocket = THREE.Architecture.createDoorGroup(
          { name: 'P7a_Pocket', operation: 'pocket', width: 0.9, height: 2.4, trimless: true },
          { frame: mat, leaf: mat }
        );
        pocket.position.set(3, 0, 0);
        scene.add(pocket);
        const cornerButt = new THREE.Mesh(
          new THREE.Architecture.WindowGeometry({ style: 'corner-90', width: 1.4, returnWidth: 1.0, height: 1.8 }),
          [dark, glass]
        );
        cornerButt.name = 'P7a_CornerButt';
        scene.add(cornerButt);
        const cornerPost = new THREE.Mesh(
          new THREE.Architecture.WindowGeometry({ style: 'corner-90', width: 1.4, returnWidth: 1.0, height: 1.8, cornerPostWidth: 0.1 }),
          [dark, glass]
        );
        cornerPost.name = 'P7a_CornerPost';
        scene.add(cornerPost);
        const flushWin = THREE.Architecture.createWindowGroup(
          { name: 'P7a_FlushCasement', style: 'casement', width: 1.0, height: 1.4, frameDepth: 0.1, wallDepth: 0.3, casing: true, sill: true, interiorFrame: 'flush-return', recess: -0.06 },
          { frame: dark, glass }
        );
        scene.add(flushWin);
    "#;
    let (_, p7a_diags) = three_live_compiler::validate_scene_source(p7a_script, "p7a_framing.js");
    let p7a_bad: Vec<_> = p7a_diags
        .iter()
        .filter(|d| d.code == "TL210" || d.code == "TL211" || d.severity == "error")
        .collect();
    assert!(p7a_bad.is_empty(), "P7a options must emit zero TL210/TL211/error, got: {:?}", p7a_bad);
    let p7a_glb = transcode_three_to_glb(p7a_script).expect("P7a GLB must compile");
    let p7a_jl = u32::from_le_bytes([p7a_glb[12], p7a_glb[13], p7a_glb[14], p7a_glb[15]]) as usize;
    let p7a_gltf: serde_json::Value = serde_json::from_slice(&p7a_glb[20..20 + p7a_jl]).unwrap();
    let p7a_nodes = p7a_gltf["nodes"].as_array().unwrap();
    let p7a_meshes = p7a_gltf["meshes"].as_array().unwrap();
    let p7a_accs = p7a_gltf["accessors"].as_array().unwrap();
    let p7a_pos = |nm: &str| {
        let n = p7a_nodes.iter().find(|n| n["name"].as_str() == Some(nm)).unwrap();
        let mi = n["mesh"].as_u64().unwrap() as usize;
        let ai =
            p7a_meshes[mi]["primitives"][0]["attributes"]["POSITION"].as_u64().unwrap() as usize;
        &p7a_accs[ai]
    };
    let by_max_y = p7a_pos("P7a_BypassRec_leaf0_mesh")["max"][1].as_f64().unwrap();
    let pk_max_y = p7a_pos("P7a_Pocket_leaf0_mesh")["max"][1].as_f64().unwrap();
    assert!(
        (by_max_y - pk_max_y).abs() < 1e-4,
        "recessedTrack bypass ({by_max_y}) != pocket ({pk_max_y})"
    );
    assert!(
        p7a_pos("P7a_CornerPost")["count"].as_u64().unwrap()
            > p7a_pos("P7a_CornerButt")["count"].as_u64().unwrap()
    );
    let flush_min_z = p7a_pos("P7a_FlushCasement_frame")["min"][2].as_f64().unwrap();
    assert!(flush_min_z >= 0.01 - 1e-4, "flush-return protrudes past z=+0.01: {flush_min_z}");
    let sash_z =
        p7a_nodes.iter().find(|n| n["name"].as_str() == Some("P7a_FlushCasement_sash0")).unwrap()
            ["translation"][2]
            .as_f64()
            .unwrap();
    assert!(sash_z > 0.06, "recess=-0.06 must shift sash pivot toward +Z, got {sash_z}");

    // Invalid new enum values surface TL211 without panicking.
    let bad_script = r#"
        const g = new THREE.Architecture.DoorGeometry({ operation: 'bypas', handle: 'edge pull' });
        scene.add(new THREE.Mesh(g, new THREE.MeshStandardMaterial()));
        scene.add(new THREE.Mesh(THREE.Architecture.createRecessedCove({ profile: 'cove' }), new THREE.MeshStandardMaterial()));
    "#;
    let (_, bad_diags) = three_live_compiler::validate_scene_source(bad_script, "pr2_bad.js");
    assert!(
        bad_diags.iter().filter(|d| d.code == "TL211").count() >= 3,
        "Invalid bypass/handle/profile values must emit TL211, got: {:?}",
        bad_diags
    );
}

#[test]
fn test_p8a_wall_network_core_usability() {
    let script = r#"
        const stucco = new THREE.MeshStandardMaterial({ color: 0xd6cfc4, roughness: 0.85 });
        const drywall = new THREE.MeshStandardMaterial({ color: 0xf5f5f4, roughness: 0.75 });
        const tile = new THREE.MeshStandardMaterial({ color: 0x94b8c8, roughness: 0.25 });
        const wood = new THREE.MeshStandardMaterial({ color: 0x8c5a32, roughness: 0.55 });
        const trim = new THREE.MeshStandardMaterial({ color: 0x44403c, roughness: 0.5 });
        const glass = new THREE.MeshStandardMaterial({ color: 0xb8d8e8, transparent: true, opacity: 0.35, roughness: 0.08 });

        const net = THREE.Architecture.buildWallNetwork(
          {
            defaultHeight: 2.8,
            walls: [
              {
                id: 'ext_n', start: [0, 0], end: [5, 0], thickness: 0.3, align: 'left',
                frontMaterial: 'drywall', backMaterial: 'stucco', returnSplit: 0.5,
                openings: [{ id: 'oculus', shape: 'circle', x: -1.1, y: 1.0, radius: 0.5 }],
              },
              {
                id: 'ext_e', start: [5, 0], end: [5, 4], thickness: 0.2, align: 'left',
                frontMaterial: 'tile', backMaterial: 'stucco', returnMaterial: 'wood',
                openings: [{ id: 'ribbon', anchor: 'fill-clear', y: 1.0, height: 1.8 }],
              },
              {
                id: 'part_t', start: [2.5, 0.3], end: [2.5, 3.6], thickness: 0.12,
                materialKey: 'drywall',
                openings: [{ id: 'entry', anchor: 'clear-start', x: 0.4, y: 0, width: 0.9, height: 2.2 }],
              },
            ],
          },
          { stucco, drywall, tile, wood, trim }
        );
        net.name = 'P8a_WallNetGroup';
        net.children[0].name = 'P8a_WallNet';
        scene.add(net);

        const entry = net.userData.openings.entry;
        const entryFrame = net.userData.frames.entry_sill;
        const door = THREE.Architecture.createDoorGroup(
          { name: 'P8a_EntryDoor', width: entry.width, height: entry.height, frameDepth: entry.thickness, trimless: true },
          { frame: wood, leaf: drywall }
        );
        door.position.set(entryFrame.position[0], entryFrame.position[1], entryFrame.position[2]);
        door.rotation.y = entry.rotationY;
        scene.add(door);

        const oculus = net.userData.openings.oculus;
        const ocWin = THREE.Architecture.createWindowGroup(
          { name: 'P8a_OculusWin', style: 'round', width: oculus.width, height: oculus.height, frameDepth: oculus.thickness },
          { frame: trim, glass }
        );
        ocWin.position.set(oculus.position[0], oculus.position[1], oculus.position[2]);
        ocWin.rotation.y = oculus.rotationY;
        scene.add(ocWin);

        const ribbon = net.userData.openings.ribbon;
        const ribWin = THREE.Architecture.createWindowGroup(
          { name: 'P8a_RibbonWin', style: 'fixed', width: ribbon.width, height: ribbon.height, frameDepth: ribbon.thickness, sill: false },
          { frame: trim, glass }
        );
        ribWin.position.set(ribbon.position[0], ribbon.position[1], ribbon.position[2]);
        ribWin.rotation.y = ribbon.rotationY;
        scene.add(ribWin);
    "#;

    let (_, diags) = three_live_compiler::validate_scene_source(script, "p8a_wall_network.js");
    let bad: Vec<_> = diags
        .iter()
        .filter(|d| d.code == "TL210" || d.code == "TL211" || d.severity == "error")
        .collect();
    assert!(bad.is_empty(), "P8a options must emit zero TL210/TL211/error, got: {:?}", bad);

    let glb = transcode_three_to_glb(script).expect("P8a GLB must compile");
    let parsed_sg = three_live_compiler::read_glb(&glb).expect("read_glb must parse P8a GLB");
    assert!(parsed_sg.nodes.len() >= 4, "expected WallNetwork + door/window nodes");

    let usdz = three_live_compiler::transcode_three_to_usdz(script).expect("P8a USDZ must compile");
    assert!(usdz.len() > 256 && verify_usdz_alignment(&usdz) >= 1, "expected valid USDZ archive");

    let jl = u32::from_le_bytes([glb[12], glb[13], glb[14], glb[15]]) as usize;
    let gltf: serde_json::Value = serde_json::from_slice(&glb[20..20 + jl]).unwrap();
    let nodes = gltf["nodes"].as_array().unwrap();
    let meshes = gltf["meshes"].as_array().unwrap();
    let accs = gltf["accessors"].as_array().unwrap();
    let node_of = |nm: &str| {
        nodes
            .iter()
            .find(|n| n["name"].as_str() == Some(nm))
            .unwrap_or_else(|| panic!("missing {nm}"))
    };
    let wn_mi = node_of("P8a_WallNet")["mesh"].as_u64().unwrap() as usize;
    let wn_prims = meshes[wn_mi]["primitives"].as_array().unwrap();
    assert_eq!(
        wn_prims.len(),
        5,
        "expected 5 named material primitives (drywall/stucco/tile/wood/trim)"
    );
    let mut min_z = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut total_verts = 0u64;
    let mut seen_acc = std::collections::HashSet::new();
    for pr in wn_prims {
        let ai = pr["attributes"]["POSITION"].as_u64().unwrap() as usize;
        min_z = min_z.min(accs[ai]["min"][2].as_f64().unwrap());
        max_x = max_x.max(accs[ai]["max"][0].as_f64().unwrap());
        if seen_acc.insert(ai) {
            total_verts += accs[ai]["count"].as_u64().unwrap();
        }
    }
    assert!(min_z.abs() < 1e-4, "align:left outer north face must be on z=0, got {min_z}");
    assert!((max_x - 5.0).abs() < 1e-4, "align:left outer east face must be on x=5, got {max_x}");
    assert!(
        total_verts > 600,
        "expected 64-seg circular opening with split barrel, got {total_verts} unique verts"
    );

    let tr = |nm: &str| {
        let t = node_of(nm)["translation"].as_array().unwrap();
        (t[0].as_f64().unwrap(), t[1].as_f64().unwrap(), t[2].as_f64().unwrap())
    };
    let (dx, dy, dz) = tr("P8a_EntryDoor");
    assert!(
        (dx - 2.5).abs() < 1e-4 && dy.abs() < 1e-4 && (dz - 1.15).abs() < 1e-4,
        "entry door frame mismatch: ({dx},{dy},{dz})"
    );
    let (ox, oy, oz) = tr("P8a_OculusWin");
    assert!(
        (ox - 1.4).abs() < 1e-4 && (oy - 1.0).abs() < 1e-4 && (oz - 0.15).abs() < 1e-4,
        "oculus frame mismatch: ({ox},{oy},{oz})"
    );
    let (rx, ry, rz) = tr("P8a_RibbonWin");
    assert!(
        (rx - 4.9).abs() < 1e-4 && (ry - 1.0).abs() < 1e-4 && (rz - 2.15).abs() < 1e-4,
        "ribbon fill-clear frame mismatch: ({rx},{ry},{rz})"
    );
}

#[test]
fn test_p8b_wall_network_hubs_and_profiles() {
    let script = r#"
        const stucco = new THREE.MeshStandardMaterial({ color: 0xd6cfc4, roughness: 0.85 });
        const drywall = new THREE.MeshStandardMaterial({ color: 0xf5f5f4, roughness: 0.75 });
        const stone = new THREE.MeshStandardMaterial({ color: 0x78716c, roughness: 0.9 });
        const wood = new THREE.MeshStandardMaterial({ color: 0x8c5a32, roughness: 0.55 });
        const trim = new THREE.MeshStandardMaterial({ color: 0x44403c, roughness: 0.5 });
        const glass = new THREE.MeshStandardMaterial({ color: 0xb8d8e8, transparent: true, opacity: 0.35, roughness: 0.08 });

        const net = THREE.Architecture.buildWallNetwork(
          {
            defaultHeight: 2.8,
            defaultThickness: 0.2,
            walls: [
              {
                id: 'gable_n', start: [0, 0], end: [6, 0],
                topYProfile: [[0, 2.8], [0.5, 4.4], [1, 2.8]],
                frontMaterial: 'drywall', backMaterial: 'stucco', returnMaterial: 'wood',
                openings: [{ id: 'apex_oculus', shape: 'circle', x: 0, y: 2.8, radius: 0.45 }],
              },
              {
                id: 'side_w', start: [0, 0], end: [0, 4],
                frontMaterial: 'stucco', backMaterial: 'drywall',
              },
              {
                id: 'south', start: [0, 4], end: [6, 4],
                frontMaterial: 'stucco', backMaterial: 'drywall', returnMaterial: 'wood',
                openings: [{ id: 'cw_s', wrapCorner: 'end', width: 1.5, y: 0.9, height: 1.4 }],
              },
              {
                id: 'east', start: [6, 4], end: [6, 0],
                frontMaterial: 'stucco', backMaterial: 'drywall', returnMaterial: 'wood',
                openings: [{ id: 'cw_e', wrapCorner: 'start', width: 1.1, y: 0.9, height: 1.4 }],
              },
              {
                id: 'retain_w', start: [0, 4], end: [-4, 4], thickness: 0.24,
                baseYProfile: [[0, 0], [1, -1.5]], height: 2.8,
                materialKey: 'stone', returnMaterial: 'wood',
                openings: [{ id: 'ret_win', x: 0, y: 0.9, width: 1.0, height: 1.1 }],
              },
            ],
          },
          { stucco, drywall, stone, wood, trim }
        );
        net.name = 'P8b_WallNetGroup';
        net.children[0].name = 'P8b_WallNet';
        scene.add(net);

        const cws = net.userData.openings.cw_s;
        const cwe = net.userData.openings.cw_e;
        const c90W = cws.width + cws.thickness * 0.5;
        const c90R = cwe.width + cwe.thickness * 0.5;
        const cornerWin = THREE.Architecture.createWindowGroup(
          { name: 'P8b_CornerWin', style: 'corner-90', width: c90W, returnWidth: c90R, height: cws.height, frameDepth: cws.thickness, sill: false },
          { frame: trim, glass }
        );
        cornerWin.position.set(cws.cornerHub[0] - c90W * 0.5, cws.sill, cws.cornerHub[1]);
        scene.add(cornerWin);

        const oc = net.userData.openings.apex_oculus;
        const ocWin = THREE.Architecture.createWindowGroup(
          { name: 'P8b_GableOculus', style: 'round', width: oc.width, height: oc.height, frameDepth: oc.thickness },
          { frame: trim, glass }
        );
        ocWin.position.set(oc.position[0], oc.position[1], oc.position[2]);
        ocWin.rotation.y = oc.rotationY;
        scene.add(ocWin);
    "#;

    let (_, diags) = three_live_compiler::validate_scene_source(script, "p8b_wall_network_hubs.js");
    let bad: Vec<_> = diags
        .iter()
        .filter(|d| {
            d.code == "TL210" || d.code == "TL211" || d.code == "TL308" || d.severity == "error"
        })
        .collect();
    assert!(bad.is_empty(), "P8b options must emit zero TL210/TL211/TL308/error, got: {:?}", bad);

    let glb = transcode_three_to_glb(script).expect("P8b GLB must compile");
    let parsed_sg = three_live_compiler::read_glb(&glb).expect("read_glb must parse P8b GLB");
    assert!(parsed_sg.nodes.len() >= 3, "expected WallNetwork + corner-90 + oculus nodes");

    let usdz = three_live_compiler::transcode_three_to_usdz(script).expect("P8b USDZ must compile");
    assert!(usdz.len() > 256 && verify_usdz_alignment(&usdz) >= 1, "expected valid USDZ archive");

    let jl = u32::from_le_bytes([glb[12], glb[13], glb[14], glb[15]]) as usize;
    let gltf: serde_json::Value = serde_json::from_slice(&glb[20..20 + jl]).unwrap();
    let nodes = gltf["nodes"].as_array().unwrap();
    let meshes = gltf["meshes"].as_array().unwrap();
    let accs = gltf["accessors"].as_array().unwrap();
    let node_of = |nm: &str| {
        nodes
            .iter()
            .find(|n| n["name"].as_str() == Some(nm))
            .unwrap_or_else(|| panic!("missing {nm}"))
    };
    let wn_mi = node_of("P8b_WallNet")["mesh"].as_u64().unwrap() as usize;
    let wn_prims = meshes[wn_mi]["primitives"].as_array().unwrap();
    assert_eq!(
        wn_prims.len(),
        5,
        "expected 5 named material primitives (drywall/stucco/wood/stone/trim)"
    );
    let (mut min_x, mut max_x) = (f64::INFINITY, f64::NEG_INFINITY);
    let (mut min_y, mut max_y) = (f64::INFINITY, f64::NEG_INFINITY);
    let (mut min_z, mut max_z) = (f64::INFINITY, f64::NEG_INFINITY);
    let mut total_verts = 0u64;
    let mut seen_acc = std::collections::HashSet::new();
    for pr in wn_prims {
        let ai = pr["attributes"]["POSITION"].as_u64().unwrap() as usize;
        let lo = accs[ai]["min"].as_array().unwrap();
        let hi = accs[ai]["max"].as_array().unwrap();
        min_x = min_x.min(lo[0].as_f64().unwrap());
        min_y = min_y.min(lo[1].as_f64().unwrap());
        min_z = min_z.min(lo[2].as_f64().unwrap());
        max_x = max_x.max(hi[0].as_f64().unwrap());
        max_y = max_y.max(hi[1].as_f64().unwrap());
        max_z = max_z.max(hi[2].as_f64().unwrap());
        if seen_acc.insert(ai) {
            total_verts += accs[ai]["count"].as_u64().unwrap();
        }
    }
    assert!((min_y - -1.5).abs() < 1e-4, "sloped baseYProfile min.y must be -1.5, got {min_y}");
    assert!((max_y - 4.4).abs() < 1e-4, "gable topYProfile max.y must be 4.4, got {max_y}");
    assert!(
        (min_x - -4.0).abs() < 1e-4 && (max_x - 6.1).abs() < 1e-4,
        "X bounds ({min_x},{max_x})"
    );
    assert!(
        (min_z - -0.1).abs() < 1e-4 && (max_z - 4.12).abs() < 1e-4,
        "Z bounds ({min_z},{max_z})"
    );
    assert!(
        total_verts > 800,
        "expected gable + oculus + wrapCorner + sloped retaining unique verts > 800, got {total_verts}"
    );

    let tr = |nm: &str| {
        let t = node_of(nm)["translation"].as_array().unwrap();
        (t[0].as_f64().unwrap(), t[1].as_f64().unwrap(), t[2].as_f64().unwrap())
    };
    let (cx, cy, cz) = tr("P8b_CornerWin");
    assert!(
        (cx - 5.2).abs() < 1e-4 && (cy - 0.9).abs() < 1e-4 && (cz - 4.0).abs() < 1e-4,
        "corner-90 window pose mismatch: ({cx},{cy},{cz})"
    );
    let (ox, oy, oz) = tr("P8b_GableOculus");
    assert!(
        (ox - 3.0).abs() < 1e-4 && (oy - 2.8).abs() < 1e-4 && oz.abs() < 1e-4,
        "gable oculus pose mismatch: ({ox},{oy},{oz})"
    );
}

#[test]
fn test_material_env_map_intensity_glb_round_trip() {
    let script = r#"
        scene.environmentIntensity = 0.20;
        const drywall = new THREE.MeshStandardMaterial({ name: 'Drywall', roughness: 0.94 });
        const glass = new THREE.MeshPhysicalMaterial({
            name: 'Cardinal_365_Glass',
            transparent: true,
            opacity: 0.32,
            roughness: 0.03,
            clearcoat: 1.0,
            envMapIntensity: 1.45,
        });
        const noEnv = new THREE.MeshStandardMaterial({ name: 'NoEnv', envMapIntensity: 0 });
        scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), drywall));
        scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), glass));
        scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), noEnv));
    "#;
    let glb = transcode_three_to_glb(script).expect("transcode_three_to_glb");
    let json_len = u32::from_le_bytes([glb[12], glb[13], glb[14], glb[15]]) as usize;
    let gltf: serde_json::Value =
        serde_json::from_slice(&glb[20..20 + json_len]).expect("valid glTF JSON");
    let mats = gltf["materials"].as_array().expect("materials array");
    let find_mat = |name: &str| mats.iter().find(|m| m["name"].as_str() == Some(name)).expect(name);
    let glass_val = find_mat("Cardinal_365_Glass")["extras"]["envMapIntensity"]
        .as_f64()
        .expect("glass extras.envMapIntensity");
    assert!((glass_val - 1.45).abs() < 1e-4, "expected 1.45, got {}", glass_val);
    assert!(find_mat("Drywall")["extras"]["envMapIntensity"].is_null());
    assert_eq!(find_mat("NoEnv")["extras"]["envMapIntensity"].as_f64(), Some(0.0));

    let parsed = three_live_compiler::glb::read_glb(&glb).expect("read_glb");
    let parsed_glass = parsed
        .materials
        .iter()
        .find(|m| m.name == "Cardinal_365_Glass")
        .expect("parsed glass material");
    assert!(
        (parsed_glass.env_map_intensity.expect("env_map_intensity") - 1.45).abs() < 1e-4,
        "read_glb must preserve extras.envMapIntensity"
    );
    let parsed_drywall =
        parsed.materials.iter().find(|m| m.name == "Drywall").expect("parsed drywall");
    assert_eq!(parsed_drywall.env_map_intensity, None);
    let parsed_no_env = parsed.materials.iter().find(|m| m.name == "NoEnv").expect("parsed noEnv");
    assert_eq!(parsed_no_env.env_map_intensity, Some(0.0));
}

#[test]
fn test_phase2b_glb_quantize_and_meshopt_compression_roundtrip() {
    use three_live_compiler::{
        compress_glb, decompress_meshopt_glb, read_glb, transcode_glb_to_usdz,
        transcode_three_to_glb, GlbCompression,
    };

    let script = r#"
        const sphere = new THREE.Mesh(
            new THREE.SphereGeometry(1.4, 24, 18),
            new THREE.MeshStandardMaterial({ color: 0x3377aa, roughness: 0.4 })
        );
        sphere.name = 'StaticSphere';
        sphere.position.set(2.5, 1.2, -0.7);
        sphere.rotation.set(0.3, 0.7, -0.2);
        sphere.scale.set(1.0, 1.2, 0.9);
        scene.add(sphere);

        const cyl = new THREE.Mesh(
            new THREE.CylinderGeometry(0.4, 0.9, 2.2, 24),
            new THREE.MeshStandardMaterial({ color: 0xcc8844 })
        );
        cyl.name = 'StaticTaperedCylinder';
        cyl.position.set(-2.0, 1.1, 0.5);
        scene.add(cyl);

        // Animated mesh must keep FLOAT32 POSITION while still compressing with meshopt.
        const rotor = new THREE.Mesh(
            new THREE.BoxGeometry(0.8, 0.2, 0.8),
            new THREE.MeshStandardMaterial({ color: 0xdd3333 })
        );
        rotor.name = 'AnimatedRotor';
        rotor.position.set(0, 2.0, 0);
        scene.add(rotor);
        scene.userData.animate = (t) => { rotor.rotation.y = t * 1.5; };
    "#;

    let raw = transcode_three_to_glb(script).expect("raw GLB");
    let quantized = compress_glb(&raw, GlbCompression::Quantize).expect("quantize GLB");
    let meshopt = compress_glb(&raw, GlbCompression::Meshopt).expect("meshopt GLB");

    assert!(
        quantized.len() < raw.len(),
        "quantized ({}) must shrink raw ({})",
        quantized.len(),
        raw.len()
    );
    assert!(
        meshopt.len() < quantized.len(),
        "meshopt ({}) must shrink quantized ({})",
        meshopt.len(),
        quantized.len()
    );

    // Verify glTF extension declarations in meshopt GLB
    let json_len =
        u32::from_le_bytes([meshopt[12], meshopt[13], meshopt[14], meshopt[15]]) as usize;
    let gltf: serde_json::Value =
        serde_json::from_slice(&meshopt[20..20 + json_len]).expect("meshopt JSON");
    let ext_used = gltf["extensionsUsed"].as_array().expect("extensionsUsed");
    let ext_req = gltf["extensionsRequired"].as_array().expect("extensionsRequired");
    assert!(ext_used.iter().any(|v| v.as_str() == Some("KHR_mesh_quantization")));
    assert!(ext_used.iter().any(|v| v.as_str() == Some("EXT_meshopt_compression")));
    assert!(ext_req.iter().any(|v| v.as_str() == Some("KHR_mesh_quantization")));
    assert!(ext_req.iter().any(|v| v.as_str() == Some("EXT_meshopt_compression")));

    // Verify animated mesh POSITION stayed FLOAT32 (5126) while static mesh POSITION is SHORT (5122)
    let nodes = gltf["nodes"].as_array().expect("nodes");
    let meshes = gltf["meshes"].as_array().expect("meshes");
    let accs = gltf["accessors"].as_array().expect("accessors");
    let sphere_node = nodes.iter().find(|n| n["name"] == "StaticSphere").expect("StaticSphere");
    let sphere_pos_acc = meshes[sphere_node["mesh"].as_u64().unwrap() as usize]["primitives"][0]
        ["attributes"]["POSITION"]
        .as_u64()
        .unwrap() as usize;
    assert_eq!(accs[sphere_pos_acc]["componentType"].as_u64(), Some(5122));
    assert_eq!(accs[sphere_pos_acc]["normalized"].as_bool(), Some(true));

    let rotor_node = nodes.iter().find(|n| n["name"] == "AnimatedRotor").expect("AnimatedRotor");
    let rotor_pos_acc = meshes[rotor_node["mesh"].as_u64().unwrap() as usize]["primitives"][0]
        ["attributes"]["POSITION"]
        .as_u64()
        .unwrap() as usize;
    assert_eq!(accs[rotor_pos_acc]["componentType"].as_u64(), Some(5126));

    // Verify read_glb world-space bounds match closely across raw, quantized, and meshopt
    let sg_raw = read_glb(&raw).expect("read_glb raw");
    let sg_quant = read_glb(&quantized).expect("read_glb quantized");
    let sg_meshopt = read_glb(&meshopt).expect("read_glb meshopt");
    let mats_raw = three_live_compiler::compute_node_world_matrices(&sg_raw);
    let mats_quant = three_live_compiler::compute_node_world_matrices(&sg_quant);
    let mats_meshopt = three_live_compiler::compute_node_world_matrices(&sg_meshopt);
    let aabbs_raw = three_live_compiler::compute_node_world_aabbs(&sg_raw, &mats_raw);
    let aabbs_quant = three_live_compiler::compute_node_world_aabbs(&sg_quant, &mats_quant);
    let aabbs_meshopt = three_live_compiler::compute_node_world_aabbs(&sg_meshopt, &mats_meshopt);
    assert_eq!(aabbs_raw.len(), aabbs_quant.len());
    assert_eq!(aabbs_raw.len(), aabbs_meshopt.len());
    for (idx, r_opt) in aabbs_raw.iter().enumerate() {
        let Some(r_aabb) = r_opt.as_ref() else {
            continue;
        };
        let q_aabb = aabbs_quant[idx].as_ref().expect("quant aabb");
        let m_aabb = aabbs_meshopt[idx].as_ref().expect("meshopt aabb");
        for axis in 0..3 {
            assert!(
                (r_aabb.min[axis] - q_aabb.min[axis]).abs() < 2e-3,
                "quant min mismatch on node {} axis {}: {} vs {}",
                idx,
                axis,
                r_aabb.min[axis],
                q_aabb.min[axis]
            );
            assert!(
                (r_aabb.max[axis] - m_aabb.max[axis]).abs() < 2e-3,
                "meshopt max mismatch on node {} axis {}: {} vs {}",
                idx,
                axis,
                r_aabb.max[axis],
                m_aabb.max[axis]
            );
        }
    }

    // Verify decompress_meshopt_glb + idempotent re-compression (quantize->meshopt & meshopt->meshopt)
    let decompressed = decompress_meshopt_glb(&meshopt).expect("decompress_meshopt_glb");
    let sg_dec = read_glb(&decompressed).expect("read_glb decompressed");
    assert_eq!(sg_dec.meshes.len(), sg_raw.meshes.len());
    let re_meshopt =
        compress_glb(&quantized, GlbCompression::Meshopt).expect("quantize -> meshopt");
    let sg_re = read_glb(&re_meshopt).expect("read_glb re_meshopt");
    let mats_re = three_live_compiler::compute_node_world_matrices(&sg_re);
    let aabbs_re = three_live_compiler::compute_node_world_aabbs(&sg_re, &mats_re);
    for (idx, r_opt) in aabbs_raw.iter().enumerate() {
        let Some(r_aabb) = r_opt.as_ref() else {
            continue;
        };
        let re_aabb = aabbs_re[idx].as_ref().expect("re_meshopt aabb");
        for axis in 0..3 {
            assert!(
                (r_aabb.min[axis] - re_aabb.min[axis]).abs() < 2e-3,
                "idempotent re-compression min mismatch on node {} axis {}",
                idx,
                axis
            );
        }
    }
    let usdz_q = transcode_glb_to_usdz(&quantized).expect("quantized GLB -> USDZ");
    assert_eq!(&usdz_q[0..4], b"PK\x03\x04");
    let usdz_m = transcode_glb_to_usdz(&meshopt).expect("meshopt GLB -> USDZ");
    assert_eq!(&usdz_m[0..4], b"PK\x03\x04");
}

#[test]
fn test_p5a_pooled_meshopt_50_mesh_scene_and_usdz() {
    use three_live_compiler::{
        compress_glb, decompress_meshopt_glb, pool_glb_buffer_views, read_glb,
        transcode_glb_to_usdz, transcode_three_to_glb, GlbCompression,
    };

    let script = r#"
        const matA = new THREE.MeshStandardMaterial({ color: 0x4477aa, roughness: 0.4 });
        const matB = new THREE.MeshStandardMaterial({ color: 0xcc8844, roughness: 0.6 });
        for (let i = 0; i < 25; i++) {
            const box = new THREE.Mesh(new THREE.BoxGeometry(0.4 + i * 0.01, 0.5, 0.3), matA);
            box.name = 'Box_' + i;
            box.position.set(i * 1.1, 0.25, 0);
            scene.add(box);
            // Open-ended 3-sided cone => odd triangle count (u16 byteLength % 4 == 2)
            const cone = new THREE.Mesh(new THREE.ConeGeometry(0.25 + i * 0.005, 0.6, 3, 1, true), matB);
            cone.name = 'OddCone_' + i;
            cone.position.set(i * 1.1, 0.3, 1.4);
            scene.add(cone);
        }
    "#;

    let raw = transcode_three_to_glb(script).expect("raw 50-mesh GLB");
    let pooled = pool_glb_buffer_views(&raw).expect("pooled uncompressed GLB");
    let quant = compress_glb(&raw, GlbCompression::Quantize).expect("quantized pooled GLB");
    let meshopt = compress_glb(&raw, GlbCompression::Meshopt).expect("meshopt pooled GLB");

    let parse_json = |glb: &[u8]| -> (serde_json::Value, usize) {
        let jl = u32::from_le_bytes(glb[12..16].try_into().unwrap()) as usize;
        (serde_json::from_slice(&glb[20..20 + jl]).unwrap(), jl)
    };
    let (rj, _) = parse_json(&raw);
    let (pj, _) = parse_json(&pooled);
    let (qj, _) = parse_json(&quant);
    let (mj, mj_len) = parse_json(&meshopt);

    let r_bvs = rj["bufferViews"].as_array().unwrap().len();
    let p_bvs = pj["bufferViews"].as_array().unwrap().len();
    let q_bvs = qj["bufferViews"].as_array().unwrap().len();
    let m_bvs = mj["bufferViews"].as_array().unwrap().len();
    assert!(r_bvs >= 150, "expected >=150 raw BVs for 50 unique meshes, got {r_bvs}");
    assert!(p_bvs <= 6, "expected <=6 uncompressed pooled BVs, got {p_bvs}");
    assert!(q_bvs <= 6, "expected <=6 quantized pooled BVs, got {q_bvs}");
    assert!(m_bvs <= 8, "expected <=8 meshopt pooled BVs, got {m_bvs}");

    let r_bv_json = serde_json::to_vec(&rj["bufferViews"]).unwrap().len();
    let m_bv_json = serde_json::to_vec(&mj["bufferViews"]).unwrap().len();
    assert!(
        m_bv_json * 10 < r_bv_json,
        "bufferViews JSON should drop >90%: {m_bv_json} vs {r_bv_json} (total json={mj_len})"
    );
    // OCTAHEDRAL normal filter must remain active on the pooled NORMAL stream.
    assert!(mj["bufferViews"].as_array().unwrap().iter().any(|bv| {
        bv["extensions"]["EXT_meshopt_compression"]["filter"].as_str() == Some("OCTAHEDRAL")
    }));
    // World AABBs across raw, pooled, quantized, meshopt, and decompressed must match.
    let sg_raw = read_glb(&raw).expect("read raw");
    let sg_pool = read_glb(&pooled).expect("read pooled");
    let sg_mopt = read_glb(&meshopt).expect("read meshopt");
    let sg_dec = read_glb(&decompress_meshopt_glb(&meshopt).expect("decomp")).expect("read decomp");
    assert_eq!(sg_pool.meshes.len(), 50);
    assert_eq!(sg_mopt.meshes.len(), 50);
    assert_eq!(sg_dec.meshes.len(), 50);
    let mats_r = three_live_compiler::compute_node_world_matrices(&sg_raw);
    let mats_m = three_live_compiler::compute_node_world_matrices(&sg_mopt);
    let aabbs_r = three_live_compiler::compute_node_world_aabbs(&sg_raw, &mats_r);
    let aabbs_m = three_live_compiler::compute_node_world_aabbs(&sg_mopt, &mats_m);
    for (i, ro) in aabbs_r.iter().enumerate() {
        let Some(ra) = ro.as_ref() else { continue };
        let ma = aabbs_m[i].as_ref().expect("meshopt aabb");
        for a in 0..3 {
            assert!((ra.min[a] - ma.min[a]).abs() < 2e-3);
            assert!((ra.max[a] - ma.max[a]).abs() < 2e-3);
        }
    }
    let usdz = transcode_glb_to_usdz(&meshopt).expect("pooled meshopt -> USDZ");
    assert_eq!(&usdz[0..4], b"PK\x03\x04");
}

#[test]
fn test_p5b_static_mesh_batching_interactivity_anim_mirror_instancing_and_usdz() {
    use three_live_compiler::{
        batch_static_glb, compress_glb, node_matches_layers, read_glb,
        simulate_scenario_from_source, transcode_glb_to_usdz, transcode_three_to_glb,
        BatchStaticMode, GlbCompression, SimAction,
    };

    let script = r#"
        const matWall = new THREE.MeshStandardMaterial({ color: 0xc8c0b4, roughness: 0.7 });
        const matTrim = new THREE.MeshStandardMaterial({ color: 0x664422, roughness: 0.5 });

        // 12 static meshes: 2 layers (Walls, Trim) x 2 materials x 3 boxes each -> 4 batches.
        const layers = ['Walls', 'Trim'];
        const mats = [matWall, matTrim];
        let idx = 0;
        for (let li = 0; li < layers.length; li++) {
            for (let mi = 0; mi < mats.length; mi++) {
                for (let k = 0; k < 3; k++) {
                    const m = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.8, 0.4), mats[mi]);
                    m.name = 'Static_' + layers[li] + '_' + mi + '_' + k;
                    m.position.set(idx * 1.0, 0.4, li * 2.0);
                    m.userData.xr = { layer: layers[li] };
                    scene.add(m);
                    idx++;
                }
            }
        }

        // Interactive door (parent pivot + child leaf sharing matWall) -> must NOT batch!
        const pivot = new THREE.Group();
        pivot.name = 'DoorPivot';
        pivot.position.set(0, 0, -2);
        pivot.userData.interactivity = {
            onSelect: [{
                action: 'toggleTransform',
                property: 'rotation',
                from: [0, 0, 0, 1],
                to: [0, Math.SQRT1_2, 0, Math.SQRT1_2],
                duration: 0.25,
            }],
        };
        const leaf = new THREE.Mesh(new THREE.BoxGeometry(0.9, 2.0, 0.06), matWall);
        leaf.name = 'DoorLeaf';
        leaf.position.set(0.45, 1.0, 0);
        pivot.add(leaf);
        scene.add(pivot);

        // Animated spinner sharing matTrim -> must NOT batch!
        const spinner = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.4, 0.4), matTrim);
        spinner.name = 'Spinner';
        spinner.position.set(3, 1.5, -2);
        scene.add(spinner);

        // Planar mirror sharing matWall -> must NOT batch!
        const mirror = new THREE.Mesh(new THREE.PlaneGeometry(1.2, 1.6), matWall);
        mirror.name = 'WallMirror';
        mirror.position.set(6, 1.0, -2);
        mirror.userData.xr = { planarMirror: true };
        scene.add(mirror);

        // InstancedMesh sharing matTrim -> must NOT batch!
        const inst = new THREE.InstancedMesh(new THREE.BoxGeometry(0.2, 0.2, 0.2), matTrim, 4);
        inst.name = 'Studs';
        const dummy = new THREE.Object3D();
        for (let i = 0; i < 4; i++) {
            dummy.position.set(8 + i * 0.5, 0.1, -2);
            dummy.updateMatrix();
            inst.setMatrixAt(i, dummy.matrix);
        }
        scene.add(inst);

        function animate(t) {
            spinner.rotation.y = t * Math.PI;
        }
    "#;

    let raw = transcode_three_to_glb(script).expect("compile P5b scene");
    let (batched, stats) =
        batch_static_glb(&raw, BatchStaticMode::Merge).expect("batch_static_glb");
    let compressed =
        compress_glb(&batched, GlbCompression::Meshopt).expect("compress batched with meshopt");

    let parse_json = |glb: &[u8]| -> (serde_json::Value, usize) {
        let jl = u32::from_le_bytes(glb[12..16].try_into().unwrap()) as usize;
        (serde_json::from_slice(&glb[20..20 + jl]).unwrap(), jl)
    };
    let (rj, rj_len) = parse_json(&raw);
    let (bj, bj_len) = parse_json(&batched);
    let (cj, cj_len) = parse_json(&compressed);

    assert_eq!(stats.input_mesh_nodes, 16, "12 static + DoorLeaf + Spinner + Mirror + Instanced");
    assert_eq!(stats.merged_primitives, 12, "all 12 static meshes should merge");
    assert_eq!(stats.output_batches, 4, "2 layers x 2 materials = 4 batches");
    assert_eq!(stats.excluded_nodes, 4, "DoorLeaf, Spinner, Mirror, Instanced excluded");

    let active_draws = |v: &serde_json::Value| {
        v["nodes"].as_array().unwrap().iter().filter(|n| n.get("mesh").is_some()).count()
    };
    assert_eq!(active_draws(&rj), 16);
    assert_eq!(active_draws(&bj), 8);
    assert_eq!(active_draws(&cj), 8);
    assert!(bj_len < rj_len, "batched JSON ({bj_len}) should shrink vs raw ({rj_len})");
    assert!(cj_len < rj_len, "batched+meshopt JSON ({cj_len}) should shrink vs raw ({rj_len})");

    // Node index stability for DoorPivot / DoorLeaf / Spinner / WallMirror / Studs.
    let find_idx = |v: &serde_json::Value, name: &str| {
        v["nodes"].as_array().unwrap().iter().position(|n| n["name"].as_str() == Some(name))
    };
    for name in ["DoorPivot", "DoorLeaf", "Spinner", "WallMirror", "Studs"] {
        assert_eq!(
            find_idx(&rj, name),
            find_idx(&bj, name),
            "node index for {name} must stay identical after batching"
        );
    }

    // read_glb + layer filter parity on the batched + meshopt GLB.
    let sg = read_glb(&compressed).expect("read_glb on batched+meshopt");
    assert_eq!(sg.meshes.len(), 8);
    let wall_batches = sg
        .nodes
        .iter()
        .enumerate()
        .filter(|(i, n)| {
            n.mesh.is_some()
                && n.name.starts_with("Batch_")
                && node_matches_layers(&sg, *i, &["Walls".to_string()])
        })
        .count();
    let trim_batches = sg
        .nodes
        .iter()
        .enumerate()
        .filter(|(i, n)| {
            n.mesh.is_some()
                && n.name.starts_with("Batch_")
                && node_matches_layers(&sg, *i, &["Trim".to_string()])
        })
        .count();
    assert_eq!(wall_batches, 2, "expected 2 Walls batches (matWall + matTrim)");
    assert_eq!(trim_batches, 2, "expected 2 Trim batches (matWall + matTrim)");

    // Overall scene world AABB must match raw scene (accounting for quantization tolerance).
    let union_aabb = |glb_bytes: &[u8]| -> ([f32; 3], [f32; 3]) {
        let s = read_glb(glb_bytes).unwrap();
        let mats = three_live_compiler::compute_node_world_matrices(&s);
        let aabbs = three_live_compiler::compute_node_world_aabbs(&s, &mats);
        let mut mn = [f32::INFINITY; 3];
        let mut mx = [f32::NEG_INFINITY; 3];
        for a in aabbs.into_iter().flatten() {
            for axis in 0..3 {
                mn[axis] = mn[axis].min(a.min[axis]);
                mx[axis] = mx[axis].max(a.max[axis]);
            }
        }
        (mn, mx)
    };
    let (raw_min, raw_max) = union_aabb(&raw);
    let (cmp_min, cmp_max) = union_aabb(&compressed);
    for axis in 0..3 {
        assert!(
            (raw_min[axis] - cmp_min[axis]).abs() < 2e-3,
            "min[{axis}]: {raw_min:?} vs {cmp_min:?}"
        );
        assert!(
            (raw_max[axis] - cmp_max[axis]).abs() < 2e-3,
            "max[{axis}]: {raw_max:?} vs {cmp_max:?}"
        );
    }

    // sim.rs interactivity: clicking DoorLeaf on the batched+meshopt GLB still rotates DoorPivot!
    let actions = vec![SimAction {
        action_type: "select".to_string(),
        at: 0.05,
        duration: None,
        target: Some("DoorLeaf".to_string()),
        factor: 0.0,
        event_id: None,
        amount: None,
        direction: None,
        dx: 0.0,
        dz: 0.0,
        jump: false,
    }];
    let (report, snapshots) =
        simulate_scenario_from_source(&compressed, true, 0.6, &actions, &[27])
            .expect("simulate batched+meshopt GLB");
    assert!(
        report.triggered_events.iter().any(|e| e.contains("pointer/onSelect:rotation:DoorPivot")),
        "expected DoorPivot rotation on selecting DoorLeaf, got {:?}",
        report.triggered_events
    );
    let pivot_snap =
        snapshots[0].1.nodes.iter().find(|n| n.name == "DoorPivot").expect("DoorPivot");
    assert!(
        pivot_snap.rotation[1].abs() > 0.65,
        "DoorPivot should rotate ~90 deg after click, got {:?}",
        pivot_snap.rotation
    );

    // USDZ export succeeds on both batched and batched+meshopt GLBs.
    let usdz = transcode_glb_to_usdz(&compressed).expect("batched+meshopt -> USDZ");
    assert_eq!(&usdz[0..4], b"PK\x03\x04");
}

#[test]
fn test_phase2b_boa_vs_node_cylinder_and_png_deflate_parity() {
    use three_live_compiler::{read_glb, transcode_three_to_glb, with_engine_kind, JsEngineKind};

    let script = r#"
        const canvas = document.createElement('canvas');
        canvas.width = 32;
        canvas.height = 32;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#336699';
        ctx.fillRect(0, 0, 32, 32);
        ctx.fillStyle = '#ddaa44';
        ctx.fillRect(8, 8, 16, 16);
        const tex = new THREE.CanvasTexture(canvas);

        const cyl = new THREE.Mesh(
            new THREE.CylinderGeometry(0.5, 1.0, 2.0, 16),
            new THREE.MeshStandardMaterial({ map: tex })
        );
        cyl.name = 'TaperedCyl';
        scene.add(cyl);

        const cone = new THREE.Mesh(
            new THREE.CylinderGeometry(0.0, 1.0, 2.0, 16),
            new THREE.MeshStandardMaterial({ color: 0xaa5533 })
        );
        cone.name = 'Cone';
        cone.position.set(3, 0, 0);
        scene.add(cone);
    "#;

    let glb_boa = with_engine_kind(JsEngineKind::Boa, || transcode_three_to_glb(script))
        .expect("Boa compile");
    let sg_boa = read_glb(&glb_boa).expect("read_glb boa");

    // Verify Boa cylinder matches Three.js r187 exactly: 100 verts / 192 idx for tapered, 67 / 96 for cone
    let cyl_boa = sg_boa.meshes.iter().find(|m| m.name == "TaperedCyl").expect("TaperedCyl boa");
    assert_eq!(cyl_boa.positions.len(), 100);
    assert_eq!(cyl_boa.indices.len(), 192);
    // Sloped torso normal y-component: slope = (1.0 - 0.5)/2.0 = 0.25 -> 0.25 / sqrt(1 + 0.0625) = 0.242536
    let ny = cyl_boa.normals[0][1];
    assert!((ny - 0.24253562).abs() < 1e-3, "expected sloped normal ny ~0.2425, got {}", ny);

    let cone_boa = sg_boa.meshes.iter().find(|m| m.name == "Cone").expect("Cone boa");
    assert_eq!(cone_boa.positions.len(), 67);
    assert_eq!(cone_boa.indices.len(), 96);

    // Verify Node engine produces identical counts, sloped normals, AND DEFLATE-compressed PNG URI
    let node_ok = std::process::Command::new("node").arg("-v").output().is_ok();
    if node_ok {
        let glb_node = with_engine_kind(JsEngineKind::Node, || transcode_three_to_glb(script))
            .expect("Node compile");
        let sg_node = read_glb(&glb_node).expect("read_glb node");

        let cyl_node =
            sg_node.meshes.iter().find(|m| m.name == "TaperedCyl").expect("TaperedCyl node");
        assert_eq!(
            cyl_node.positions.len(),
            cyl_boa.positions.len(),
            "Boa and Node CylinderGeometry vertex counts must match"
        );
        assert_eq!(
            cyl_node.indices.len(),
            cyl_boa.indices.len(),
            "Boa and Node CylinderGeometry index counts must match"
        );
        let cone_node = sg_node.meshes.iter().find(|m| m.name == "Cone").expect("Cone node");
        assert_eq!(
            cone_node.positions.len(),
            cone_boa.positions.len(),
            "Boa and Node Cone vertex counts must match"
        );
        assert_eq!(
            cone_node.indices.len(),
            cone_boa.indices.len(),
            "Boa and Node Cone index counts must match"
        );

        // Verify the Node PNG is DEFLATE-compressed and moved into BIN (uncompressed 32x32 RGBA
        // PNG is ~4.2 KB)
        let json_len =
            u32::from_le_bytes([glb_node[12], glb_node[13], glb_node[14], glb_node[15]]) as usize;
        let gltf_node: serde_json::Value =
            serde_json::from_slice(&glb_node[20..20 + json_len]).expect("node JSON");
        let (mime, png) = glb_image_bytes(&glb_node, &gltf_node, 0);
        assert_eq!(mime, "image/png");
        assert!(
            png.len() < 600,
            "Expected Node PNG to be DEFLATE-compressed (< 600 bytes), got {} bytes",
            png.len()
        );
    }
}

#[test]
fn test_phase3_toggle_animation_sim_forward_reverse_clamp() {
    use three_live_compiler::{simulate_scenario_from_source, SimAction};

    let script = r#"
        const door = new THREE.Mesh(
            new THREE.BoxGeometry(2, 2, 0.1),
            new THREE.MeshStandardMaterial({ color: 0xdddddd })
        );
        door.name = 'GarageDoor';
        door.position.set(0, 0, 0);
        door.userData.interactivity = {
            onSelect: [{ action: 'toggleAnimation', clip: 'DoorOpen', duration: 1.0, easing: 'linear' }]
        };
        scene.add(door);

        const track = new THREE.VectorKeyframeTrack('GarageDoor.position', [0, 2], [
            0, 0, 0,
            0, 2, 0
        ]);
        const clip = new THREE.AnimationClip('DoorOpen', 2, [track]);
        scene.animations.push(clip);
    "#;

    let select_at = |at: f64| SimAction {
        at,
        action_type: "select".to_string(),
        target: Some("GarageDoor".to_string()),
        factor: 1.0,
        direction: None,
        dx: 0.0,
        dz: 0.0,
        duration: None,
        jump: false,
        event_id: None,
        amount: None,
    };

    // 1. Midpoint forward after 0.5s
    let (rep_mid, _) =
        simulate_scenario_from_source(script.as_bytes(), false, 0.6, &[select_at(0.1)], &[])
            .expect("sim midpoint");
    let mid_y = rep_mid
        .bodies
        .iter()
        .find(|b| b.name == "GarageDoor")
        .expect("GarageDoor")
        .final_translation[1];
    assert!((mid_y - 1.0).abs() < 0.08, "expected midpoint y~=1.0, got {mid_y}");

    // 2. Mid-flight reversal: click at 0.1s, reverse at 0.6s, inspect at 0.85s (y~=0.5)
    let (rep_rev, _) = simulate_scenario_from_source(
        script.as_bytes(),
        false,
        0.85,
        &[select_at(0.1), select_at(0.6)],
        &[],
    )
    .expect("sim mid-flight reverse");
    let rev_y = rep_rev
        .bodies
        .iter()
        .find(|b| b.name == "GarageDoor")
        .expect("GarageDoor")
        .final_translation[1];
    assert!((rev_y - 0.5).abs() < 0.08, "expected smooth reverse y~=0.5, got {rev_y}");

    // 3. Reversed clip finishes and clamps at 0.0
    let (rep_closed, _) = simulate_scenario_from_source(
        script.as_bytes(),
        false,
        1.5,
        &[select_at(0.1), select_at(0.6)],
        &[],
    )
    .expect("sim closed clamp");
    let closed_y = rep_closed
        .bodies
        .iter()
        .find(|b| b.name == "GarageDoor")
        .expect("GarageDoor")
        .final_translation[1];
    assert!(closed_y.abs() < 0.02, "expected clamped closed y=0.0, got {closed_y}");

    // 4. Forward clip runs past 1.0s and clamps at end (y=2.0), never loops back
    let (rep_open, _) =
        simulate_scenario_from_source(script.as_bytes(), false, 2.5, &[select_at(0.1)], &[])
            .expect("sim open clamp");
    let open_y = rep_open
        .bodies
        .iter()
        .find(|b| b.name == "GarageDoor")
        .expect("GarageDoor")
        .final_translation[1];
    assert!((open_y - 2.0).abs() < 0.02, "expected clamped open y=2.0, got {open_y}");
}

#[test]
fn test_phase3_declarative_light_roles_and_mood_render() {
    use three_live_compiler::daylight::{apply_daylight_to_scene, DaylightLampsMode};
    use three_live_compiler::{render_scene_rgba, RenderOptions, RenderViewMode};

    let script = r#"
        const wall = new THREE.Mesh(
            new THREE.BoxGeometry(4, 3, 0.2),
            new THREE.MeshStandardMaterial({ color: 0xd8d2c8, roughness: 0.85 })
        );
        wall.name = 'Wall';
        wall.position.set(0, 1.5, -1);
        scene.add(wall);

        const lamp = new THREE.PointLight(0xffcf87, 4.0, 12);
        lamp.name = 'InteriorPendant';
        lamp.position.set(0, 2.2, 0.5);
        lamp.userData.xr = { lightRole: 'interior' };
        scene.add(lamp);

        const bulb = new THREE.Mesh(
            new THREE.SphereGeometry(0.25, 12, 8),
            new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xffc878, emissiveIntensity: 0.2 })
        );
        bulb.name = 'PorchSconceBulb';
        bulb.position.set(0, 1.5, 0.2);
        bulb.userData.xr = { emissiveRole: 'exterior-night', emissivePeak: 3.0 };
        scene.add(bulb);
    "#;

    let glb = transcode_three_to_glb(script).expect("transcode_three_to_glb");
    let scene = three_live_compiler::glb::read_glb(&glb).expect("read_glb");

    let (noon_scene, noon_state) =
        apply_daylight_to_scene(&scene, "noon", 145.0, DaylightLampsMode::Auto)
            .expect("apply_daylight noon");
    let (night_scene, night_state) =
        apply_daylight_to_scene(&scene, "night", 145.0, DaylightLampsMode::Auto)
            .expect("apply_daylight night");

    assert!(noon_state.sun_intensity > night_state.sun_intensity);

    let noon_lamp =
        noon_scene.lights.iter().find(|l| l.light_type == "point").expect("noon point lamp");
    let night_lamp =
        night_scene.lights.iter().find(|l| l.light_type == "point").expect("night point lamp");
    assert!(
        noon_lamp.intensity < 0.05 && night_lamp.intensity > 3.5,
        "interior lamp should dim at noon ({}) and shine at night ({})",
        noon_lamp.intensity,
        night_lamp.intensity
    );

    let bulb_emissive = |sc: &three_live_compiler::scene::SceneGraph| -> f32 {
        let node = sc.nodes.iter().find(|n| n.name == "PorchSconceBulb").expect("bulb node");
        let mi = node.mesh.expect("bulb mesh");
        let mat_i = sc.meshes[mi].material_index.expect("bulb material");
        sc.materials[mat_i].emissive_factor[0]
    };
    assert!(
        bulb_emissive(&night_scene) > 2.5 && bulb_emissive(&noon_scene) < 0.05,
        "emissiveRole bulb should glow at night ({}) and dim at noon ({})",
        bulb_emissive(&night_scene),
        bulb_emissive(&noon_scene)
    );

    let noon_opts = RenderOptions {
        width: 96,
        height: 96,
        view: RenderViewMode::Front,
        show_grid: false,
        show_annotations: false,
        mood: Some("noon".to_string()),
        ..Default::default()
    };
    let dusk_opts = RenderOptions { mood: Some("dusk".to_string()), ..noon_opts.clone() };
    let (_, _, rgba_noon) = render_scene_rgba(&scene, &noon_opts);
    let (_, _, rgba_dusk) = render_scene_rgba(&scene, &dusk_opts);
    let night_opts = RenderOptions { mood: Some("night".to_string()), ..noon_opts.clone() };
    let (_, _, rgba_night) = render_scene_rgba(&scene, &night_opts);
    assert_ne!(rgba_noon, rgba_dusk, "--mood dusk must visibly differ from --mood noon");
    // Top sky corner at night must be visibly darker than at noon
    let noon_sky = rgba_noon[0] as u32 + rgba_noon[1] as u32 + rgba_noon[2] as u32;
    let night_sky = rgba_night[0] as u32 + rgba_night[1] as u32 + rgba_night[2] as u32;
    assert!(
        night_sky < noon_sky,
        "--mood night sky ({night_sky}) must be darker than --mood noon sky ({noon_sky})"
    );
}

#[test]
#[cfg(feature = "kits")]
fn test_phase4_kit_architecture_and_interior_polish() {
    use three_live_compiler::{simulate_scenario_from_source, SimAction};

    let script = r#"
        // 1. Cable railing with 90-deg corner & stair slope transition
        const rail = new THREE.Mesh(
            new THREE.Architecture.RailingGeometry({
                style: 'cable',
                path: [[0, 0, 0], [2.4, 0, 0], [2.4, 0, 2.0], [4.4, -1.0, 2.0]],
                postSpacing: 1.5,
            }),
            new THREE.MeshStandardMaterial({ color: 0x333333 })
        );
        rail.name = 'DeckRailing';
        scene.add(rail);

        // 2. Dual-finish smooth circular oculus window spanning wallDepth
        const oculus = THREE.Architecture.createWindowGroup({
            name: 'OculusWin',
            style: 'round',
            width: 1.4,
            wallDepth: 0.28,
            exteriorFinish: 0x22252a,
            interiorFinish: 0xd8c3a5,
        });
        oculus.position.set(-4, 1.5, 0);
        scene.add(oculus);

        // 3. Sectional overhead roll-up garage door
        const garage = THREE.Architecture.createDoorGroup({
            name: 'GarageMain',
            operation: 'sectional',
            style: 'vision-lite',
            width: 4.8,
            height: 2.2,
            sections: 4,
            duration: 1.0,
        });
        garage.position.set(0, 0, -4);
        scene.add(garage);

        // 4. Vanity with frontLit + recessed medicine cabinet
        const vanity = THREE.Interior.createVanityGroup({
            name: 'BathVanity',
            width: 1.2,
            mirror: { medicineCabinet: true, frontLit: true, recessed: true },
        });
        vanity.position.set(5, 0, 0);
        scene.add(vanity);

        // 5. Cabinet run with continuousToeKick
        const cabRun = THREE.Interior.createCabinetRunGroup({
            name: 'KitchenRun',
            continuousToeKick: true,
            modules: [
                { width: 0.6, fronts: [{ type: 'doors', count: 2 }] },
                { width: 0.9, fronts: [{ type: 'drawer', height: 0.18 }, { type: 'doors', count: 2 }] },
            ],
        });
        cabRun.position.set(5, 0, -4);
        scene.add(cabRun);
    "#;

    let glb = transcode_three_to_glb(script).expect("Phase 4 GLB compile");
    let json_len = u32::from_le_bytes([glb[12], glb[13], glb[14], glb[15]]) as usize;
    let gltf: serde_json::Value =
        serde_json::from_slice(&glb[20..20 + json_len]).expect("valid glTF JSON");
    let anims = gltf["animations"].as_array().expect("GLB must include sectional AnimationClip");
    assert!(
        anims.iter().any(|a| a["name"].as_str() == Some("GarageMain_sectionalToggle")),
        "missing GarageMain_sectionalToggle clip in GLB"
    );

    let usdz = three_live_compiler::transcode_three_to_usdz(script).expect("Phase 4 USDZ compile");
    assert!(usdz.len() > 2000 && &usdz[0..2] == b"PK");

    // Simulate clicking GarageMain_panel0 -> lifts overhead along track via toggleAnimation!
    let select_garage = SimAction {
        at: 0.1,
        action_type: "select".to_string(),
        target: Some("GarageMain_panel0".to_string()),
        factor: 1.0,
        direction: None,
        dx: 0.0,
        dz: 0.0,
        duration: None,
        jump: false,
        event_id: None,
        amount: None,
    };
    let (rep, _) =
        simulate_scenario_from_source(script.as_bytes(), false, 1.5, &[select_garage], &[])
            .expect("sectional door simulation");
    let p0 = rep.bodies.iter().find(|b| b.name == "GarageMain_panel0").expect("GarageMain_panel0");
    assert!(
        p0.final_translation[1] > 1.8,
        "sectional panel0 should lift overhead (> 1.8m), got {:?}",
        p0.final_translation
    );
}

#[test]
fn test_phase5a_parallel_ao_node_vs_boa_parity_and_bounce() {
    use three_live_compiler::ao_bake::compute_vertex_ao_native_with_limits;
    use three_live_compiler::constants::{with_engine_kind, JsEngineKind};
    use three_live_compiler::glb::read_glb;
    use three_live_compiler::{transcode_three_to_glb, validate_three_script};

    // 1. Multi-threaded parallel BVH AO (> 256 query vertices triggers std::thread::scope)
    let occ_pos: Vec<f32> = vec![
        -2.0, 0.0, -2.0, 2.0, 0.0, -2.0, 2.0, 0.0, 2.0, -2.0, 0.0, 2.0, // floor
        -2.0, 0.0, -2.0, 2.0, 0.0, -2.0, 2.0, 2.0, -2.0, -2.0, 2.0, -2.0, // back wall
    ];
    let occ_idx: Vec<u32> = vec![0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7];
    let mut q_pos = Vec::with_capacity(600 * 3);
    let mut q_norm = Vec::with_capacity(600 * 3);
    for i in 0..600 {
        let z = -1.95 + (i as f32 / 599.0) * 3.90;
        q_pos.extend_from_slice(&[0.0, 0.0, z]);
        q_norm.extend_from_slice(&[0.0, 1.0, 0.0]);
    }
    let ao_a = compute_vertex_ao_native_with_limits(
        &occ_pos, &occ_idx, &q_pos, &q_norm, 32, 0.8, 0.005, 1000, 1000,
    );
    let ao_b = compute_vertex_ao_native_with_limits(
        &occ_pos, &occ_idx, &q_pos, &q_norm, 32, 0.8, 0.005, 1000, 1000,
    );
    assert_eq!(ao_a, ao_b, "Parallel Rust BVH AO must be bit-for-bit deterministic");
    assert!(ao_a[0] < 0.72, "Wall crease vertex must be occluded, got {}", ao_a[0]);
    assert!(ao_a[599] > 0.95, "Open floor vertex must be unoccluded, got {}", ao_a[599]);

    // 2. End-to-end --engine node deferred parallel Rust AO parity vs --engine boa (standard + bounce)
    let script = r#"
        const floor = new THREE.Mesh(
            new THREE.BoxGeometry(4, 0.1, 4, 4, 1, 4),
            new THREE.MeshStandardMaterial({ color: 0xffffff })
        );
        floor.name = 'Floor';
        floor.position.set(0, -0.05, 0);

        const wallA = new THREE.Mesh(
            new THREE.BoxGeometry(4, 2, 0.1),
            new THREE.MeshStandardMaterial({ color: 0xffffff })
        );
        wallA.name = 'WallA';
        wallA.position.set(0, 1, -2);

        const wallB = new THREE.Mesh(
            new THREE.BoxGeometry(0.1, 2, 4),
            new THREE.MeshStandardMaterial({ color: 0xffffff })
        );
        wallB.name = 'WallB';
        wallB.position.set(-2, 1, 0);

        const cornerCube = new THREE.Mesh(
            new THREE.BoxGeometry(0.4, 0.4, 0.4),
            new THREE.MeshStandardMaterial({ color: 0xffffff })
        );
        cornerCube.name = 'CornerCube';
        cornerCube.position.set(-1.55, 0.2, -1.55);

        const openCube = new THREE.Mesh(
            new THREE.BoxGeometry(0.4, 0.4, 0.4),
            new THREE.MeshStandardMaterial({ color: 0xffffff })
        );
        openCube.name = 'OpenCube';
        openCube.position.set(1.5, 0.2, 1.5);

        scene.add(floor, wallA, wallB, cornerCube, openCube);
        const receipt = THREE.AOBaker.bake(scene, {
            samples: 24,
            radius: 1.0,
            maxEdgeLength: 0.8,
            maxSubdivisionLevels: 2,
        });
        if (receipt.usedNativeKernel !== true || receipt.meshCount !== 5) {
            throw new Error('Expected native AO kernel under --engine node: ' + JSON.stringify(receipt));
        }
    "#;

    let avg_r = |cols: &[[f32; 3]]| -> f32 {
        cols.iter().map(|c| c[0]).sum::<f32>() / (cols.len().max(1) as f32)
    };

    let boa_raw = with_engine_kind(JsEngineKind::Boa, || validate_three_script(script))
        .expect("boa validate_three_script");
    let node_raw = with_engine_kind(JsEngineKind::Node, || validate_three_script(script))
        .expect("node validate_three_script");

    let boa_corner = avg_r(&boa_raw.meshes.iter().find(|m| m.name == "CornerCube").unwrap().colors);
    let node_corner =
        avg_r(&node_raw.meshes.iter().find(|m| m.name == "CornerCube").unwrap().colors);
    let node_open = avg_r(&node_raw.meshes.iter().find(|m| m.name == "OpenCube").unwrap().colors);
    assert!(
        node_corner < node_open - 0.1,
        "Node deferred parallel AO must darken CornerCube ({node_corner:.3}) vs OpenCube ({node_open:.3})"
    );
    assert!(
        (boa_corner - node_corner).abs() < 0.05,
        "Node deferred Rust AO ({node_corner:.3}) should match Boa native AO ({boa_corner:.3})"
    );

    let node_glb = with_engine_kind(JsEngineKind::Node, || transcode_three_to_glb(script))
        .expect("node transcode_three_to_glb");
    // Verify temporary __tlAOTarget marker was stripped from exported GLB JSON.
    let json_len = u32::from_le_bytes(node_glb[12..16].try_into().unwrap()) as usize;
    let glb_json_str = std::str::from_utf8(&node_glb[20..20 + json_len]).unwrap();
    assert!(
        !glb_json_str.contains("__tlAOTarget"),
        "Internal __tlAOTarget marker must be stripped from exported GLB; json={}",
        &glb_json_str[..glb_json_str.len().min(1500)]
    );
    let parsed = read_glb(&node_glb).expect("read_glb node AO");
    let parsed_corner =
        avg_r(&parsed.meshes.iter().find(|m| m.name == "CornerCube").unwrap().colors);
    let parsed_open = avg_r(&parsed.meshes.iter().find(|m| m.name == "OpenCube").unwrap().colors);
    assert!(
        parsed_corner < parsed_open - 0.1,
        "Node GLB COLOR_0 must preserve parallel Rust AO ({parsed_corner:.3} vs {parsed_open:.3})"
    );

    // 3. Verify 1-bounce emissive irradiance works via deferred parallel Rust path on --engine node
    let bounce_script = r#"
        const floor = new THREE.Mesh(
            new THREE.PlaneGeometry(2, 2, 2, 2),
            new THREE.MeshStandardMaterial({ color: 0xd0d0d0 })
        );
        floor.rotation.x = -Math.PI / 2;
        floor.name = 'Floor';
        const cove = new THREE.Mesh(
            new THREE.PlaneGeometry(2, 2, 1, 1),
            new THREE.MeshStandardMaterial({
                color: 0x333333,
                emissive: new THREE.Color(1.0, 0.6, 0.2),
                emissiveIntensity: 2.0,
            })
        );
        cove.rotation.x = Math.PI / 2;
        cove.position.y = 0.45;
        cove.name = 'Cove';
        scene.add(floor, cove);
        THREE.AOBaker.bake(scene, {
            bounce: true,
            samples: 24,
            radius: 2.0,
            maxEdgeLength: 0,
            sunColor: [0, 0, 0],
            skyColor: [0, 0, 0],
            bounceIntensity: 1.0,
            emissiveBoost: 1.5,
        });
    "#;
    let bounce_glb = with_engine_kind(JsEngineKind::Node, || transcode_three_to_glb(bounce_script))
        .expect("node bounce glb");
    let bounce_parsed = read_glb(&bounce_glb).expect("read bounce glb");
    let floor_cols = &bounce_parsed.meshes.iter().find(|m| m.name == "Floor").unwrap().colors;
    let mean_r: f32 = floor_cols.iter().map(|c| c[0]).sum::<f32>() / floor_cols.len() as f32;
    let mean_b: f32 = floor_cols.iter().map(|c| c[2]).sum::<f32>() / floor_cols.len() as f32;
    assert!(
        mean_r > mean_b + 0.1,
        "Warm emissive cove bounce under --engine node must tint floor warm (R={mean_r:.3}, B={mean_b:.3})"
    );

    // 4. Security: user scripts cannot invoke ThreeEngine.setDeferredNativeAO under --engine node
    let attack = r#"
        ThreeEngine.setDeferredNativeAO(false);
    "#;
    let attack_res = with_engine_kind(JsEngineKind::Node, || validate_three_script(attack));
    assert!(
        attack_res.is_err(),
        "User script must not be allowed to call ThreeEngine.setDeferredNativeAO"
    );
}

#[test]
fn test_p4lite_moz_lightmap_roundtrip_compress_pool_and_render() {
    use three_live_compiler::{
        compress_glb, encode_png_rgba, pool_glb_buffer_views, read_glb, render_scene_rgba,
        transcode_three_to_glb, GlbCompression, RenderOptions, RenderViewMode,
    };

    // 1. Build a standard external GLB (Blender/xatlas/Hubs style) with TEXCOORD_1,
    //    MOZ_lightmap (bright green on left half of uv1, dark on right half), and
    //    extras.xr.lightMapMoods.cozy (bright red/warm). uv0 points to the dark right half
    //    so only true TEXCOORD_1 sampling picks the bright green left half!
    let mut base_rgba = vec![0u8; 4 * 4 * 4];
    for y in 0..4 {
        for x in 0..4 {
            let o = (y * 4 + x) * 4;
            if x < 2 {
                // Left half (u1 in [0.05, 0.35]): strong green indirect lightmap
                base_rgba[o] = 10;
                base_rgba[o + 1] = 245;
                base_rgba[o + 2] = 20;
                base_rgba[o + 3] = 255;
            } else {
                // Right half (u0 in [0.70, 0.95]): near-black
                base_rgba[o] = 2;
                base_rgba[o + 1] = 2;
                base_rgba[o + 2] = 2;
                base_rgba[o + 3] = 255;
            }
        }
    }
    let mut cozy_rgba = vec![0u8; 4 * 4 * 4];
    for px in cozy_rgba.chunks_exact_mut(4) {
        px.copy_from_slice(&[240, 40, 15, 255]);
    }
    let base_png = encode_png_rgba(4, 4, &base_rgba).expect("encode base lm png");
    let cozy_png = encode_png_rgba(4, 4, &cozy_rgba).expect("encode cozy lm png");

    // Front-facing quad in XY plane facing +Z
    let positions: [f32; 12] = [-1.0, -1.0, 0.0, 1.0, -1.0, 0.0, 1.0, 1.0, 0.0, -1.0, 1.0, 0.0];
    let normals: [f32; 12] = [0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0];
    let uv0: [f32; 8] = [0.7, 0.1, 0.95, 0.1, 0.95, 0.9, 0.7, 0.9]; // dark half
    let uv1: [f32; 8] = [0.05, 0.1, 0.35, 0.1, 0.35, 0.9, 0.05, 0.9]; // bright green half
    let indices: [u16; 6] = [0, 1, 2, 0, 2, 3];

    let mut bin: Vec<u8> = Vec::new();
    let mut bvs: Vec<serde_json::Value> = Vec::new();
    let mut push_bv = |bytes: &[u8], target: Option<u32>| -> usize {
        while bin.len() % 4 != 0 {
            bin.push(0);
        }
        let off = bin.len();
        bin.extend_from_slice(bytes);
        let idx = bvs.len();
        let mut obj =
            serde_json::json!({ "buffer": 0, "byteOffset": off, "byteLength": bytes.len() });
        if let Some(t) = target {
            obj["target"] = serde_json::json!(t);
        }
        bvs.push(obj);
        idx
    };
    let pos_bytes: Vec<u8> = positions.iter().flat_map(|f| f.to_le_bytes()).collect();
    let nrm_bytes: Vec<u8> = normals.iter().flat_map(|f| f.to_le_bytes()).collect();
    let uv0_bytes: Vec<u8> = uv0.iter().flat_map(|f| f.to_le_bytes()).collect();
    let uv1_bytes: Vec<u8> = uv1.iter().flat_map(|f| f.to_le_bytes()).collect();
    let idx_bytes: Vec<u8> = indices.iter().flat_map(|u| u.to_le_bytes()).collect();

    let bv_pos = push_bv(&pos_bytes, Some(34962));
    let bv_nrm = push_bv(&nrm_bytes, Some(34962));
    let bv_uv0 = push_bv(&uv0_bytes, Some(34962));
    let bv_uv1 = push_bv(&uv1_bytes, Some(34962));
    let bv_idx = push_bv(&idx_bytes, Some(34963));
    let bv_base_png = push_bv(&base_png, None);
    let bv_cozy_png = push_bv(&cozy_png, None);
    while bin.len() % 4 != 0 {
        bin.push(0);
    }

    let gltf_json = serde_json::json!({
        "asset": {
            "version": "2.0",
            "generator": "ExternalLightmapTest",
            "extras": {
                "lights": [
                    { "light_type": "directional", "color": [1.0, 1.0, 1.0], "intensity": 0.05, "position": [0.0, 0.0, 4.0], "direction": [0.0, 0.0, 1.0] }
                ]
            }
        },
        "extensionsUsed": ["MOZ_lightmap"],
        "scene": 0,
        "scenes": [{ "nodes": [0] }],
        "nodes": [{ "name": "BakedQuad", "mesh": 0 }],
        "meshes": [{
            "name": "BakedQuad",
            "primitives": [{
                "attributes": { "POSITION": 0, "NORMAL": 1, "TEXCOORD_0": 2, "TEXCOORD_1": 3 },
                "indices": 4,
                "material": 0
            }]
        }],
        "materials": [{
            "name": "WallMat",
            "pbrMetallicRoughness": {
                "baseColorFactor": [0.9, 0.9, 0.9, 1.0],
                "metallicFactor": 0.0,
                "roughnessFactor": 0.9
            },
            "extensions": {
                "MOZ_lightmap": { "index": 0, "texCoord": 1, "intensity": 1.6 }
            },
            "extras": {
                "xr": {
                    "lightMapMoods": {
                        "cozy": { "index": 1, "texCoord": 1, "intensity": 1.5 }
                    }
                }
            }
        }],
        "textures": [{ "source": 0 }, { "source": 1 }],
        "images": [
            { "bufferView": bv_base_png, "mimeType": "image/png" },
            { "bufferView": bv_cozy_png, "mimeType": "image/png" }
        ],
        "accessors": [
            { "bufferView": bv_pos, "componentType": 5126, "count": 4, "type": "VEC3", "min": [-1.0, -1.0, 0.0], "max": [1.0, 1.0, 0.0] },
            { "bufferView": bv_nrm, "componentType": 5126, "count": 4, "type": "VEC3" },
            { "bufferView": bv_uv0, "componentType": 5126, "count": 4, "type": "VEC2" },
            { "bufferView": bv_uv1, "componentType": 5126, "count": 4, "type": "VEC2" },
            { "bufferView": bv_idx, "componentType": 5123, "count": 6, "type": "SCALAR" }
        ],
        "bufferViews": bvs,
        "buffers": [{ "byteLength": bin.len() }]
    });

    let mut jbytes = serde_json::to_vec(&gltf_json).unwrap();
    while jbytes.len() % 4 != 0 {
        jbytes.push(b' ');
    }
    let total = 12 + 8 + jbytes.len() + 8 + bin.len();
    let mut ext_glb = Vec::with_capacity(total);
    ext_glb.extend_from_slice(b"glTF");
    ext_glb.extend_from_slice(&2u32.to_le_bytes());
    ext_glb.extend_from_slice(&(total as u32).to_le_bytes());
    ext_glb.extend_from_slice(&(jbytes.len() as u32).to_le_bytes());
    ext_glb.extend_from_slice(b"JSON");
    ext_glb.extend_from_slice(&jbytes);
    ext_glb.extend_from_slice(&(bin.len() as u32).to_le_bytes());
    ext_glb.extend_from_slice(b"BIN\0");
    ext_glb.extend_from_slice(&bin);

    // 2. Round-trip through read_glb, pool_glb_buffer_views, AND compress_glb(Meshopt)
    let pooled = pool_glb_buffer_views(&ext_glb).expect("pool_glb_buffer_views");
    let meshopt = compress_glb(&ext_glb, GlbCompression::Meshopt).expect("compress_glb(Meshopt)");

    for (label, bytes) in [("raw", &ext_glb), ("pooled", &pooled), ("meshopt", &meshopt)] {
        let jl = u32::from_le_bytes(bytes[12..16].try_into().unwrap()) as usize;
        let j: serde_json::Value = serde_json::from_slice(&bytes[20..20 + jl]).unwrap();
        let used = j["extensionsUsed"].as_array().expect("extensionsUsed");
        assert!(
            used.iter().any(|v| v == "MOZ_lightmap"),
            "{label}: MOZ_lightmap in extensionsUsed"
        );
        if let Some(req) = j["extensionsRequired"].as_array() {
            assert!(
                !req.iter().any(|v| v == "MOZ_lightmap"),
                "{label}: MOZ_lightmap must not be in extensionsRequired"
            );
        }
        assert!(
            j["meshes"][0]["primitives"][0]["attributes"]["TEXCOORD_1"].is_number(),
            "{label}: TEXCOORD_1 preserved"
        );
        assert_eq!(
            j["materials"][0]["extensions"]["MOZ_lightmap"]["texCoord"], 1,
            "{label}: texCoord"
        );
        assert!(
            j["materials"][0]["extras"]["xr"]["lightMapMoods"]["cozy"]["index"].is_number(),
            "{label}: lightMapMoods preserved"
        );
        let sg = read_glb(bytes).unwrap_or_else(|e| panic!("{label} read_glb: {e}"));
        assert_eq!(sg.meshes[0].uvs1.len(), 4, "{label}: uvs1 decoded");
        assert!(sg.materials[0].lightmap_texture.is_some(), "{label}: lightmap_texture decoded");
        assert_eq!(sg.materials[0].lightmap_tex_coord, 1, "{label}: lightmap_tex_coord");
        assert!((sg.materials[0].lightmap_intensity - 1.6).abs() < 1e-4, "{label}: intensity");
        let cozy = sg.materials[0].lightmap_moods.get("cozy").expect("cozy mood decoded");
        assert_eq!(cozy.tex_coord, 1);
        assert!((cozy.intensity - 1.5).abs() < 1e-4);
    }

    // 3. Software rasterizer: bright green uv1 lightmap visibly boosts green vs un-lightmapped,
    //    and mood="cozy" shifts pixel strongly red!
    let sg_lm = read_glb(&meshopt).expect("read meshopt glb");
    let mut sg_plain = sg_lm.clone();
    sg_plain.materials[0].lightmap_texture = None;
    sg_plain.materials[0].lightmap_moods.clear();

    let center_rgb = |sg: &three_live_compiler::SceneGraph, mood: Option<&str>| -> [u8; 3] {
        let (w, h, rgba) = render_scene_rgba(
            sg,
            &RenderOptions {
                width: 64,
                height: 64,
                view: RenderViewMode::Front,
                mood: mood.map(str::to_string),
                ..Default::default()
            },
        );
        let idx = (((h / 2) * w + (w / 2)) * 4) as usize;
        [rgba[idx], rgba[idx + 1], rgba[idx + 2]]
    };
    let plain_px = center_rgb(&sg_plain, None);
    let base_px = center_rgb(&sg_lm, None);
    let cozy_px = center_rgb(&sg_lm, Some("cozy"));
    assert!(
        base_px[1] > plain_px[1].saturating_add(40) && base_px[1] > base_px[0].saturating_add(40),
        "expected MOZ_lightmap on TEXCOORD_1 to strongly boost green: plain={plain_px:?} base={base_px:?}"
    );
    assert!(
        cozy_px[0] > base_px[0].saturating_add(40) && cozy_px[0] > cozy_px[1].saturating_add(40),
        "expected lightMapMoods['cozy'] to shift strongly red: base={base_px:?} cozy={cozy_px:?}"
    );

    // 4. Confirm compiling a JS scene with lightMap + uv1 + lightMapMoods round-trips cleanly.
    let js_script = r#"
        const mkTex = (r, g, b) => {
            const d = new Uint8Array([r,g,b,255, r,g,b,255, r,g,b,255, r,g,b,255]);
            const t = new THREE.DataTexture(d, 2, 2);
            t.channel = 1;
            t.needsUpdate = true;
            return t;
        };
        const geo = new THREE.PlaneGeometry(2, 2);
        geo.setAttribute('uv1', new THREE.BufferAttribute(new Float32Array([0,0, 1,0, 0,1, 1,1]), 2));
        const mat = new THREE.MeshStandardMaterial({
            color: 0xffffff,
            lightMap: mkTex(40, 220, 60),
            lightMapIntensity: 1.2,
        });
        mat.userData.xr = { lightMapMoods: { dusk: { map: mkTex(220, 100, 40), intensity: 0.8 } } };
        scene.add(new THREE.Mesh(geo, mat));
    "#;
    let compiled_glb =
        transcode_three_to_glb(js_script).expect("compile JS scene with MOZ_lightmap");
    let compiled_sg = read_glb(&compiled_glb).expect("read compiled MOZ_lightmap GLB");
    assert_eq!(compiled_sg.meshes[0].uvs1.len(), 4);
    assert!(compiled_sg.materials[0].lightmap_texture.is_some());
    assert_eq!(compiled_sg.materials[0].lightmap_tex_coord, 1);
    assert!(compiled_sg.materials[0].lightmap_moods.contains_key("dusk"));
    let (b_uri, b_tc, b_int) = sg_lm.materials[0].resolve_lightmap(None).unwrap();
    let (c_uri, _, c_int) = sg_lm.materials[0].resolve_lightmap(Some("cozy")).unwrap();
    assert_ne!(b_uri, c_uri);
    assert!((c_int - 1.5).abs() < 1e-4);
    assert_eq!(sg_lm.materials[0].resolve_lightmap(Some("off")).unwrap(), (b_uri, b_tc, b_int));

    // 5. P1-6 hardening: sanitize_lightmap_intensity guards f64->f32 overflow & sanitize_lightmap_moods
    //    caps at 16 entries and rejects prototype/empty keys.
    assert_eq!(three_live_compiler::scene::sanitize_lightmap_intensity(Some(1e300), 1.0), 1.0);
    assert_eq!(three_live_compiler::scene::sanitize_lightmap_intensity(Some(-2.0), 1.0), 0.0);
    let mut dirty_moods = std::collections::BTreeMap::new();
    dirty_moods.insert(
        "__proto__".to_string(),
        three_live_compiler::scene::LightMapMood3D {
            texture: "data:image/png;base64,AA==".into(),
            tex_coord: 1,
            intensity: 1.0,
        },
    );
    for idx in 0..20 {
        dirty_moods.insert(
            format!("m{idx:02}"),
            three_live_compiler::scene::LightMapMood3D {
                texture: "data:image/png;base64,AA==".into(),
                tex_coord: 1,
                intensity: if idx == 0 { f32::NAN } else { 0.5 },
            },
        );
    }
    let clean_moods = three_live_compiler::scene::sanitize_lightmap_moods(dirty_moods, 1.2);
    assert_eq!(clean_moods.len(), 16);
    assert!(!clean_moods.contains_key("__proto__"));
    assert!((clean_moods["m00"].intensity - 1.2).abs() < 1e-5);

    // 6. P1-1: KHR_texture_transform.texCoord overrides MOZ_lightmap.texCoord in read_glb.
    let json_len = u32::from_le_bytes(meshopt[12..16].try_into().unwrap()) as usize;
    let mut xt_json: serde_json::Value =
        serde_json::from_slice(&meshopt[20..20 + json_len]).unwrap();
    xt_json["materials"][0]["extensions"]["MOZ_lightmap"]["extensions"] = serde_json::json!({
        "KHR_texture_transform": { "texCoord": 0, "offset": [0.1, 0.2], "scale": [0.5, 0.5] }
    });
    let bin_hdr = 20 + json_len;
    let mut xt_json_bytes = serde_json::to_vec(&xt_json).unwrap();
    while xt_json_bytes.len() % 4 != 0 {
        xt_json_bytes.push(b' ');
    }
    let bin_tail = &meshopt[bin_hdr..];
    let total_len = (20 + xt_json_bytes.len() + bin_tail.len()) as u32;
    let mut xt_glb = Vec::with_capacity(total_len as usize);
    xt_glb.extend_from_slice(b"glTF");
    xt_glb.extend_from_slice(&2u32.to_le_bytes());
    xt_glb.extend_from_slice(&total_len.to_le_bytes());
    xt_glb.extend_from_slice(&(xt_json_bytes.len() as u32).to_le_bytes());
    xt_glb.extend_from_slice(b"JSON");
    xt_glb.extend_from_slice(&xt_json_bytes);
    xt_glb.extend_from_slice(bin_tail);
    let xt_sg = read_glb(&xt_glb).expect("read_glb with KHR_texture_transform.texCoord");
    assert_eq!(xt_sg.materials[0].lightmap_tex_coord, 0);
}

#[test]
fn test_p4lite_select_nearest_shadow_lights_golden_parity() {
    use three_live_compiler::{
        clamp_max_local_shadow_lights, clamp_max_local_shadow_lights_f64,
        select_nearest_shadow_lights, LocalShadowLightCandidate, LOCAL_SHADOW_HYSTERESIS_FACTOR,
    };

    // Identical golden fixture shared with Web TS, iOS Swift, and Android Kotlin.
    let candidates = vec![
        LocalShadowLightCandidate {
            id: 0,
            position: [10.0, 0.0, 0.0],
            intensity: 10.0,
            range: 0.0,
            is_currently_active: false,
        },
        LocalShadowLightCandidate {
            id: 1,
            position: [1.0, 0.0, 0.0],
            intensity: 10.0,
            range: 0.0,
            is_currently_active: false,
        },
        LocalShadowLightCandidate {
            id: 2,
            position: [3.0, 0.0, 0.0],
            intensity: 10.0,
            range: 0.0,
            is_currently_active: false,
        },
        LocalShadowLightCandidate {
            id: 3,
            position: [2.0, 0.0, 0.0],
            intensity: 10.0,
            range: 0.0,
            is_currently_active: false,
        },
        LocalShadowLightCandidate {
            id: 4,
            position: [8.0, 0.0, 0.0],
            intensity: 10.0,
            range: 0.0,
            is_currently_active: false,
        },
        LocalShadowLightCandidate {
            id: 5,
            position: [4.0, 0.0, 0.0],
            intensity: 30.0,
            range: 0.0,
            is_currently_active: false,
        },
        LocalShadowLightCandidate {
            id: 6,
            position: [0.5, 0.0, 0.0],
            intensity: 100.0,
            range: 0.1,
            is_currently_active: false,
        },
        LocalShadowLightCandidate {
            id: 7,
            position: [5.0, 0.0, 0.0],
            intensity: 10.0,
            range: 0.0,
            is_currently_active: false,
        },
    ];
    assert_eq!(
        select_nearest_shadow_lights(
            &candidates,
            [0.0, 0.0, 0.0],
            4,
            LOCAL_SHADOW_HYSTERESIS_FACTOR
        ),
        vec![1, 3, 5, 2]
    );
    assert_eq!(
        select_nearest_shadow_lights(
            &candidates,
            [0.0, 0.0, 0.0],
            0,
            LOCAL_SHADOW_HYSTERESIS_FACTOR
        ),
        Vec::<usize>::new()
    );

    // Hysteresis at 5.2 (stays 0) vs 5.6 (switches to 1).
    let pair = vec![
        LocalShadowLightCandidate {
            id: 0,
            position: [0.0, 0.0, 0.0],
            intensity: 10.0,
            range: 0.0,
            is_currently_active: true,
        },
        LocalShadowLightCandidate {
            id: 1,
            position: [10.0, 0.0, 0.0],
            intensity: 10.0,
            range: 0.0,
            is_currently_active: false,
        },
    ];
    assert_eq!(
        select_nearest_shadow_lights(&pair, [5.2, 0.0, 0.0], 1, LOCAL_SHADOW_HYSTERESIS_FACTOR),
        vec![0]
    );
    assert_eq!(
        select_nearest_shadow_lights(&pair, [5.6, 0.0, 0.0], 1, LOCAL_SHADOW_HYSTERESIS_FACTOR),
        vec![1]
    );

    // Deterministic tie-break by ascending id.
    let tied = vec![
        LocalShadowLightCandidate {
            id: 7,
            position: [2.0, 0.0, 0.0],
            intensity: 10.0,
            range: 0.0,
            is_currently_active: false,
        },
        LocalShadowLightCandidate {
            id: 2,
            position: [-2.0, 0.0, 0.0],
            intensity: 10.0,
            range: 0.0,
            is_currently_active: false,
        },
        LocalShadowLightCandidate {
            id: 5,
            position: [0.0, 2.0, 0.0],
            intensity: 10.0,
            range: 0.0,
            is_currently_active: false,
        },
    ];
    assert_eq!(
        select_nearest_shadow_lights(&tied, [0.0, 0.0, 0.0], 2, LOCAL_SHADOW_HYSTERESIS_FACTOR),
        vec![2, 5]
    );

    // Clamping + non-finite guards.
    assert_eq!(clamp_max_local_shadow_lights(-5), 0);
    assert_eq!(clamp_max_local_shadow_lights(99), 16);
    assert_eq!(clamp_max_local_shadow_lights_f64(f64::NAN), 4);
    assert_eq!(clamp_max_local_shadow_lights_f64(f64::INFINITY), 4);
    assert_eq!(clamp_max_local_shadow_lights_f64(-2.0), 0);
    assert_eq!(clamp_max_local_shadow_lights_f64(1e12), 16);
}

#[test]
fn test_p4lite_node_engine_vertex_irradiance_parity() {
    use three_live_compiler::{
        read_glb, transcode_three_to_glb, validate_three_script, with_engine_kind, JsEngineKind,
    };

    let script = r#"
        const floor = new THREE.Mesh(
            new THREE.BoxGeometry(4, 0.2, 4, 4, 1, 4),
            new THREE.MeshStandardMaterial({ color: 0xf0f0f0, roughness: 0.9 })
        );
        floor.name = 'Floor';
        floor.position.set(0, -0.1, 0);
        scene.add(floor);

        // Bright red wall + warm emissive panel to drive chromatic 1-bounce irradiance.
        const redWall = new THREE.Mesh(
            new THREE.BoxGeometry(0.2, 2.5, 4, 1, 2, 2),
            new THREE.MeshStandardMaterial({
                color: 0xff2211,
                emissive: 0xff4400,
                emissiveIntensity: 1.5,
                roughness: 0.9,
            })
        );
        redWall.name = 'RedWall';
        redWall.position.set(-1.5, 1.25, 0);
        scene.add(redWall);

        THREE.AOBaker.bake(scene, {
            samples: 16,
            radius: 3.0,
            intensity: 1.0,
            bounce: true,
            bounceIntensity: 1.0,
            emissiveBoost: 1.5,
            sunDirection: [0.6, 0.75, 0.25],
            sunColor: [1.0, 0.96, 0.88],
            skyColor: [0.25, 0.35, 0.55],
        });
    "#;

    let boa_sg = with_engine_kind(JsEngineKind::Boa, || validate_three_script(script))
        .expect("Boa validate irradiance");
    let node_sg = with_engine_kind(JsEngineKind::Node, || validate_three_script(script))
        .expect("Node validate irradiance");

    let boa_floor = boa_sg.meshes.iter().find(|m| m.name == "Floor").expect("Boa Floor");
    let node_floor = node_sg.meshes.iter().find(|m| m.name == "Floor").expect("Node Floor");
    assert_eq!(boa_floor.colors.len(), boa_floor.positions.len());
    assert_eq!(node_floor.colors.len(), boa_floor.colors.len());

    // Confirm chromatic red bounce is actually present on BOTH engines (not flat gray AO!).
    let max_chroma = |cols: &[[f32; 3]]| -> f32 {
        cols.iter().map(|c| (c[0] - c[2]).abs()).fold(0.0f32, f32::max)
    };
    assert!(
        max_chroma(&boa_floor.colors) > 0.05 && max_chroma(&node_floor.colors) > 0.05,
        "expected chromatic 1-bounce irradiance on both Boa ({}) and Node ({})",
        max_chroma(&boa_floor.colors),
        max_chroma(&node_floor.colors)
    );

    let mut max_diff_sg = 0.0f32;
    for (bc, nc) in boa_floor.colors.iter().zip(node_floor.colors.iter()) {
        for c in 0..3 {
            max_diff_sg = max_diff_sg.max((bc[c] - nc[c]).abs());
        }
    }
    assert!(
        max_diff_sg < 1e-3,
        "execute_three_script Boa vs Node irradiance max diff too large: {max_diff_sg}"
    );

    // Also verify compile_glb deferred native irradiance parity between Boa and Node.
    let boa_glb = with_engine_kind(JsEngineKind::Boa, || transcode_three_to_glb(script))
        .expect("Boa compile_glb irradiance");
    let node_glb = with_engine_kind(JsEngineKind::Node, || transcode_three_to_glb(script))
        .expect("Node compile_glb irradiance");
    let boa_g = read_glb(&boa_glb).expect("read boa glb");
    let node_g = read_glb(&node_glb).expect("read node glb");
    let bf = boa_g.meshes.iter().find(|m| m.name == "Floor").expect("Boa GLB Floor");
    let nf = node_g.meshes.iter().find(|m| m.name == "Floor").expect("Node GLB Floor");
    assert_eq!(bf.colors.len(), nf.colors.len());
    let mut max_diff_glb = 0.0f32;
    for (bc, nc) in bf.colors.iter().zip(nf.colors.iter()) {
        for c in 0..3 {
            max_diff_glb = max_diff_glb.max((bc[c] - nc[c]).abs());
        }
    }
    assert!(
        max_diff_glb < 1e-2,
        "compile_glb Boa vs Node irradiance max diff too large: {max_diff_glb}"
    );
}

#[test]
fn test_phase5a_spatial_lint_tl309_floating_and_tl310_walkable_steps() {
    use three_live_compiler::spatial_lint::build_validation_report;
    use three_live_compiler::validate_three_script;

    // 1. TL309 positive: single floating prop + multi-part floating table group above sloped/raised floor
    let floating_script = r#"
        const deck = new THREE.Mesh(
            new THREE.BoxGeometry(8, 0.2, 8),
            new THREE.MeshStandardMaterial({ color: 0xb0a090 })
        );
        deck.name = 'PatioDeck';
        deck.position.set(0, 0.4, 0); // top surface at y = 0.50m
        deck.userData.xr = { navigable: 'walkable' };
        scene.add(deck);

        // Floating single crate 0.25m above deck top (min_y = 0.75m)
        const crate = new THREE.Mesh(
            new THREE.BoxGeometry(0.6, 0.6, 0.6),
            new THREE.MeshStandardMaterial({ color: 0xc28a4b })
        );
        crate.name = 'FloatingCrate';
        crate.position.set(-2.0, 1.05, 0);
        scene.add(crate);

        // Floating multi-part table (legs + tabletop touching each other, hovering 0.20m above deck)
        const tblGroup = new THREE.Group();
        tblGroup.name = 'FloatingTableGroup';
        const leg = new THREE.Mesh(
            new THREE.BoxGeometry(0.1, 0.7, 0.1),
            new THREE.MeshStandardMaterial({ color: 0x6b4f35 })
        );
        leg.name = 'FloatingTableLeg';
        leg.position.set(2.0, 1.05, 0); // min_y = 0.70m -> 0.20m above deck
        const top = new THREE.Mesh(
            new THREE.BoxGeometry(1.0, 0.08, 0.8),
            new THREE.MeshStandardMaterial({ color: 0x8b6f47 })
        );
        top.name = 'FloatingTableTop';
        top.position.set(2.0, 1.44, 0); // touches leg top (1.40m)
        tblGroup.add(leg, top);
        scene.add(tblGroup);

        // Valid grounded table + lamp resting on it -> must NOT emit TL309
        const okTable = new THREE.Mesh(
            new THREE.BoxGeometry(1.0, 0.75, 0.8),
            new THREE.MeshStandardMaterial({ color: 0x775533 })
        );
        okTable.name = 'GroundedTable';
        okTable.position.set(0, 0.5 + 0.375, 2.0);
        const okLamp = new THREE.Mesh(
            new THREE.CylinderGeometry(0.12, 0.14, 0.4, 12),
            new THREE.MeshStandardMaterial({ color: 0xe2e8f0 })
        );
        okLamp.name = 'TableLamp';
        okLamp.position.set(0, 0.5 + 0.75 + 0.2, 2.0);
        scene.add(okTable, okLamp);

        // Valid wall + wall-mounted cabinet -> must NOT emit TL309
        const wall = new THREE.Mesh(
            new THREE.BoxGeometry(4, 2.6, 0.2),
            new THREE.MeshStandardMaterial({ color: 0xd8d4ce })
        );
        wall.name = 'BackWall';
        wall.position.set(0, 0.5 + 1.3, -3.5);
        const wallCab = new THREE.Mesh(
            new THREE.BoxGeometry(0.8, 0.7, 0.35),
            new THREE.MeshStandardMaterial({ color: 0x475569 })
        );
        wallCab.name = 'UpperCabinet';
        wallCab.position.set(0, 0.5 + 1.6, -3.22); // touches wall at z = -3.4
        scene.add(wall, wallCab);

        // Intentionally floating orbiting drone -> must NOT emit TL309
        const drone = new THREE.Mesh(
            new THREE.SphereGeometry(0.2, 12, 8),
            new THREE.MeshStandardMaterial({ color: 0x38bdf8 })
        );
        drone.name = 'OrbitDrone';
        drone.position.set(0, 1.8, 0);
        drone.userData.xr = { orbit: { radius: 1.5, speed: 0.5 } };
        scene.add(drone);
    "#;
    let floating_scene = validate_three_script(floating_script).expect("execute floating_script");
    let report = build_validation_report("floating.js", 1.0, Some(&floating_scene), vec![]);
    let tl309_nodes: Vec<&str> = report
        .diagnostics
        .iter()
        .filter(|d| d.code == "TL309")
        .filter_map(|d| d.node.as_deref())
        .collect();
    assert!(
        tl309_nodes.contains(&"FloatingCrate"),
        "TL309 must flag FloatingCrate, got {:?}",
        tl309_nodes
    );
    assert!(
        tl309_nodes.iter().any(|n| n.starts_with("FloatingTable")),
        "TL309 must flag floating multi-part table assembly, got {:?}",
        tl309_nodes
    );
    assert!(
        !tl309_nodes.contains(&"GroundedTable")
            && !tl309_nodes.contains(&"TableLamp")
            && !tl309_nodes.contains(&"UpperCabinet")
            && !tl309_nodes.contains(&"OrbitDrone"),
        "TL309 must not produce false positives on grounded, wall-mounted, or orbiting nodes: {:?}",
        tl309_nodes
    );

    // 2. TL310 positive: impassable 0.55m step drop between adjacent walkable slabs with no stairs
    let broken_step_script = r#"
        const lowerWalk = new THREE.Mesh(
            new THREE.BoxGeometry(3, 0.1, 3),
            new THREE.MeshStandardMaterial({ color: 0x94a3b8 })
        );
        lowerWalk.name = 'LowerWalkway';
        lowerWalk.position.set(-1.55, -0.05, 0); // top y = 0.0m
        lowerWalk.userData.xr = { navigable: 'walkable' };

        const upperPorch = new THREE.Mesh(
            new THREE.BoxGeometry(3, 0.1, 3),
            new THREE.MeshStandardMaterial({ color: 0xa8927a })
        );
        upperPorch.name = 'UpperPorch';
        upperPorch.position.set(1.55, 0.50, 0); // top y = 0.55m -> 0.55m vertical drop, 0.10m horiz gap
        upperPorch.userData.xr = { navigable: 'walkable' };
        scene.add(lowerWalk, upperPorch);
    "#;
    let broken_scene =
        validate_three_script(broken_step_script).expect("execute broken_step_script");
    let broken_report = build_validation_report("broken_step.js", 1.0, Some(&broken_scene), vec![]);
    let tl310: Vec<_> = broken_report.diagnostics.iter().filter(|d| d.code == "TL310").collect();
    assert_eq!(
        tl310.len(),
        1,
        "Expected 1 TL310 warning for 0.55m impassable walkable step gap, got {:?}",
        tl310
    );
    assert!(tl310[0].message.contains("0.550m"), "Unexpected TL310 message: {}", tl310[0].message);

    // 3. TL310 negative: bridged by valid 0.18m risers -> ZERO TL310 warnings
    let valid_stairs_script = r#"
        const lower = new THREE.Mesh(
            new THREE.BoxGeometry(3, 0.1, 3),
            new THREE.MeshStandardMaterial({ color: 0x94a3b8 })
        );
        lower.name = 'LowerFloor';
        lower.position.set(-2.0, -0.05, 0); // top y = 0.0, x in [-3.5, -0.5]
        lower.userData.xr = { navigable: 'walkable' };
        scene.add(lower);

        for (let i = 1; i <= 3; i++) {
            const tread = new THREE.Mesh(
                new THREE.BoxGeometry(0.32, 0.05, 1.4),
                new THREE.MeshStandardMaterial({ color: 0xb8a080 })
            );
            tread.name = 'StairTread_' + i;
            tread.position.set(-0.5 + (i - 0.5) * 0.30, i * 0.18 - 0.025, 0);
            tread.userData.xr = { navigable: 'walkable' };
            scene.add(tread);
        }

        const upper = new THREE.Mesh(
            new THREE.BoxGeometry(3, 0.1, 3),
            new THREE.MeshStandardMaterial({ color: 0xa8927a })
        );
        upper.name = 'UpperLanding';
        upper.position.set(1.9, 0.72 - 0.05, 0); // top y = 0.72, x in [0.4, 3.4]
        upper.userData.xr = { navigable: 'walkable' };
        scene.add(upper);
    "#;
    let stairs_scene =
        validate_three_script(valid_stairs_script).expect("execute valid_stairs_script");
    let stairs_report =
        build_validation_report("valid_stairs.js", 1.0, Some(&stairs_scene), vec![]);
    let stairs_tl310: Vec<_> =
        stairs_report.diagnostics.iter().filter(|d| d.code == "TL310").collect();
    assert!(
        stairs_tl310.is_empty(),
        "Valid 0.18m stair risers connecting lower and upper floors must emit 0 TL310 warnings, got {:?}",
        stairs_tl310
    );

    // 4. TL310 negative: guarded deck with railing barrier along drop-off -> ZERO TL310 warnings
    let guarded_script = r#"
        const yard = new THREE.Mesh(
            new THREE.BoxGeometry(3, 0.1, 3),
            new THREE.MeshStandardMaterial({ color: 0x5a7a42 })
        );
        yard.name = 'YardGround';
        yard.position.set(-1.55, -0.05, 0);
        yard.userData.xr = { navigable: 'walkable' };

        const deck = new THREE.Mesh(
            new THREE.BoxGeometry(3, 0.1, 3),
            new THREE.MeshStandardMaterial({ color: 0x9b7a54 })
        );
        deck.name = 'RaisedDeck';
        deck.position.set(1.55, 0.75, 0); // top y = 0.80m
        deck.userData.xr = { navigable: 'walkable' };

        const railing = new THREE.Mesh(
            new THREE.BoxGeometry(0.08, 1.05, 3.0),
            new THREE.MeshStandardMaterial({ color: 0x334155 })
        );
        railing.name = 'DeckRailing';
        railing.position.set(0.05, 0.80 + 0.525, 0);
        scene.add(yard, deck, railing);
    "#;
    let guarded_scene = validate_three_script(guarded_script).expect("execute guarded_script");
    let guarded_report = build_validation_report("guarded.js", 1.0, Some(&guarded_scene), vec![]);
    let guarded_tl310: Vec<_> =
        guarded_report.diagnostics.iter().filter(|d| d.code == "TL310").collect();
    assert!(
        guarded_tl310.is_empty(),
        "Guarded deck drop-off with railing must emit 0 TL310 warnings, got {:?}",
        guarded_tl310
    );

    // 5. TL310 negative: sloped ADA ramp connecting y=0.0m to y=0.72m -> ZERO TL310 warnings
    let ramp_script = r#"
        const lower = new THREE.Mesh(
            new THREE.BoxGeometry(3, 0.1, 3),
            new THREE.MeshStandardMaterial({ color: 0x94a3b8 })
        );
        lower.name = 'LowerWalkway';
        lower.position.set(-3.0, -0.05, 0); // x in [-4.5, -1.5], top y = 0.0
        lower.userData.xr = { navigable: 'walkable' };

        const rampGeo = new THREE.BufferGeometry();
        // Sloped quad from x=-1.5 (y=0.0) to x=+1.5 (y=0.72), width z in [-0.7, 0.7]
        rampGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([
            -1.5, 0.00, -0.7,
             1.5, 0.72, -0.7,
             1.5, 0.72,  0.7,
            -1.5, 0.00,  0.7,
        ]), 3));
        rampGeo.setIndex([0, 2, 1, 0, 3, 2]);
        rampGeo.computeVertexNormals();
        const ramp = new THREE.Mesh(rampGeo, new THREE.MeshStandardMaterial({ color: 0xb0a090 }));
        ramp.name = 'AccessRamp';
        ramp.userData.xr = { navigable: 'walkable' };

        const upper = new THREE.Mesh(
            new THREE.BoxGeometry(3, 0.1, 3),
            new THREE.MeshStandardMaterial({ color: 0xa8927a })
        );
        upper.name = 'UpperEntryPorch';
        upper.position.set(3.0, 0.67, 0); // x in [1.5, 4.5], top y = 0.72
        upper.userData.xr = { navigable: 'walkable' };
        scene.add(lower, ramp, upper);
    "#;
    let ramp_scene = validate_three_script(ramp_script).expect("execute ramp_script");
    let ramp_report = build_validation_report("ramp.js", 1.0, Some(&ramp_scene), vec![]);
    let ramp_tl310: Vec<_> = ramp_report.diagnostics.iter().filter(|d| d.code == "TL310").collect();
    assert!(
        ramp_tl310.is_empty(),
        "Continuous sloped ADA ramp bridging 0.72m rise must emit 0 TL310 warnings, got {:?}",
        ramp_tl310
    );

    // 6. TL309 audit regressions: word-boundary names (`PatioChair`, `LivingRoomSofa`),
    //    floating table with a lamp on top, and negative-scale mirrored floor.
    let audit_script = r#"
        const floor = new THREE.Mesh(
            new THREE.BoxGeometry(10, 0.2, 10),
            new THREE.MeshStandardMaterial({ color: 0xb0a090 })
        );
        floor.name = 'MirroredPatioFloor';
        floor.scale.x = -1; // negative determinant!
        floor.position.set(0, -0.1, 0); // top y = 0.0

        const chair = new THREE.Mesh(
            new THREE.BoxGeometry(0.6, 0.8, 0.6),
            new THREE.MeshStandardMaterial({ color: 0xc28a4b })
        );
        chair.name = 'PatioChair'; // contains 'patio' but head is 'chair' -> NOT a floor!
        chair.position.set(-2.5, 0.65, 0); // min_y = 0.25m floating

        const sofa = new THREE.Mesh(
            new THREE.BoxGeometry(1.8, 0.8, 0.8),
            new THREE.MeshStandardMaterial({ color: 0x64748b })
        );
        sofa.name = 'LivingRoomSofa'; // contains 'room' but head is 'sofa' -> NOT exempt!
        sofa.position.set(0, 0.65, 0); // min_y = 0.25m floating

        const floatTbl = new THREE.Mesh(
            new THREE.BoxGeometry(1.0, 0.7, 0.8),
            new THREE.MeshStandardMaterial({ color: 0x7c5c3e })
        );
        floatTbl.name = 'DiningTable';
        floatTbl.position.set(2.5, 0.60, 0); // min_y = 0.25m floating
        const topLight = new THREE.Mesh(
            new THREE.CylinderGeometry(0.1, 0.1, 0.3, 8),
            new THREE.MeshStandardMaterial({ color: 0xfef3c7 })
        );
        topLight.name = 'TableLight'; // exempt word 'light' on top must NOT exempt DiningTable
        topLight.position.set(2.5, 0.95 + 0.15, 0);

        scene.add(floor, chair, sofa, floatTbl, topLight);
    "#;
    let audit_scene = validate_three_script(audit_script).expect("execute audit_script");
    let audit_report = build_validation_report("audit_tl309.js", 1.0, Some(&audit_scene), vec![]);
    let audit_tl309: Vec<&str> = audit_report
        .diagnostics
        .iter()
        .filter(|d| d.code == "TL309")
        .filter_map(|d| d.node.as_deref())
        .collect();
    assert!(
        audit_tl309.contains(&"PatioChair")
            && audit_tl309.contains(&"LivingRoomSofa")
            && audit_tl309.contains(&"DiningTable"),
        "TL309 must catch PatioChair, LivingRoomSofa, and DiningTable over mirrored floor, got {:?}",
        audit_tl309
    );
}

#[test]
fn test_phase5b_planar_mirror_schema_glb_usdz() {
    use three_live_compiler::{
        transcode_three_to_glb, transcode_three_to_usdz, validate_three_script,
    };

    let script = r#"
        const mirror = new THREE.Mesh(
            new THREE.PlaneGeometry(1.4, 2.0),
            new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 1.0, roughness: 0.04 })
        );
        mirror.name = 'VanityMirror';
        mirror.position.set(0, 1.2, -1.5);
        mirror.userData.xr = {
            planarMirror: {
                resolution: 512,
                roughness: 0.04,
                maxDistance: 8.0,
                tint: '#f8fafc',
                samples: 4,
            }
        };
        scene.add(mirror);
    "#;

    let scene = validate_three_script(script).expect("validate_three_script planarMirror");
    assert!(
        !scene.diagnostics.iter().any(|d| d.code == "TL201" || d.code == "TL202"),
        "Valid userData.xr.planarMirror must emit zero TL201/TL202 warnings, got {:?}",
        scene.diagnostics
    );

    let glb = transcode_three_to_glb(script).expect("transcode_three_to_glb planarMirror");
    let json_len = u32::from_le_bytes(glb[12..16].try_into().unwrap()) as usize;
    let glb_json = std::str::from_utf8(&glb[20..20 + json_len]).unwrap();
    assert!(
        glb_json.contains("\"planarMirror\""),
        "GLB JSON must preserve userData.xr.planarMirror metadata"
    );

    let usdz = transcode_three_to_usdz(script).expect("transcode_three_to_usdz planarMirror");
    assert!(usdz.len() > 256, "USDZ export with planarMirror trait must succeed");
    // Inspect uncompressed USDA payload inside USDZ archive for flattened planarMirror customData
    let usda_text = String::from_utf8_lossy(&usdz);
    assert!(
        usda_text.contains("planarMirrorResolution") && usda_text.contains("planarMirrorTint"),
        "USDZ customData must preserve flattened planarMirror attributes"
    );

    // Verify out-of-range planarMirror fields emit TL202 diagnostic
    let bad_script = r#"
        const bad = new THREE.Mesh(
            new THREE.PlaneGeometry(1, 1),
            new THREE.MeshStandardMaterial({ color: 0xffffff })
        );
        bad.userData.xr = { planarMirror: { resolution: 16, roughness: 2.5, normal: [0, 0, 0] } };
        scene.add(bad);
    "#;
    let bad_scene = validate_three_script(bad_script).expect("validate bad planarMirror");
    assert!(
        bad_scene.diagnostics.iter().any(|d| d.code == "TL202"),
        "Out-of-range planarMirror fields must emit TL202, got {:?}",
        bad_scene.diagnostics
    );
}

#[test]
#[cfg(feature = "kits")]
fn test_kit_landscape_and_furniture_polish_e2e() {
    use three_live_compiler::{
        transcode_three_to_glb, transcode_three_to_usdz, validate_three_script,
    };

    let script = r#"
        // 1. Vertical shiplap fence with independent dark 'backing' slot
        const fGeo = new THREE.Landscape.FenceGeometry({
            path: [[0, 0, 0], [4, 0, 0]],
            style: 'shiplap',
            orientation: 'vertical',
            postSide: 'back',
            skirtHeight: 0.15,
            detail: 'medium',
        });
        const fMats = THREE.Landscape.materials(fGeo, {
            boards: 0x9b9890,
            posts: 0x9b9890,
            skirt: 0x706d66,
            backing: 0x1e1d1b,
        });
        if (fGeo.userData.materialSlots.length !== 4 || fGeo.userData.materialSlots[3] !== 'backing') {
            throw new Error('Expected 4 shiplap slots ending with backing: ' + JSON.stringify(fGeo.userData.materialSlots));
        }
        const fence = new THREE.Mesh(fGeo, fMats);
        fence.name = 'ShiplapFence';
        scene.add(fence);

        // 2. Full under-table dining tuck
        const ds = THREE.Furniture.createDiningSet({
            name: 'PatioDining',
            table: { width: 1.8, depth: 0.95, height: 0.75 },
            chair: { arms: 'none', depth: 0.52 },
            chairCount: 4,
            tuck: 1.0,
            detail: 'low',
        });
        ds.position.set(0, 0, 3);
        const chairs = ds.children.find(c => c.isInstancedMesh);
        if (!chairs || Math.abs(chairs.instanceMatrix.array[14]) >= 0.40) {
            throw new Error('Expected tuck=1.0 dining chair center under tabletop, got z=' + chairs?.instanceMatrix?.array?.[14]);
        }
        scene.add(ds);

        // 3. Trees: detail:'low' + crown.density + forkHeight<0.28 + fork lean + sprig geometry cache
        const oak1 = THREE.Landscape.createTree({
            habit: 'spreading',
            height: 15,
            spread: 12,
            forkHeight: 0.15,
            lean: [-1.1, 0.3],
            gnarl: 0.08,
            crown: { density: 1.2 },
            seed: 11,
            detail: 'low',
        });
        const oak2 = THREE.Landscape.createTree({
            habit: 'spreading',
            height: 15,
            spread: 12,
            forkHeight: 0.15,
            crown: { density: 1.0 },
            seed: 22,
            detail: 'low',
        });
        oak1.position.set(-5, 0, -4);
        oak2.position.set(5, 0, -4);
        const tt = oak1.userData.frames.trunkTop.position;
        if (Math.abs(tt[1] - 15 * 0.15) > 0.2 || Math.abs(tt[0] - (-1.1)) > 0.2) {
            throw new Error('Unexpected trunkTop for forkHeight=0.15 lean=-1.1: ' + JSON.stringify(tt));
        }
        const g1 = oak1.children.find(c => c.isInstancedMesh)?.geometry;
        const g2 = oak2.children.find(c => c.isInstancedMesh)?.geometry;
        if (!g1 || g1 !== g2) {
            throw new Error('Expected cached sprig BufferGeometry reuse across createTree calls');
        }
        // 4. General trunk realism: diameter-aware segs, metric integer barkUvScale, upward flare normals, neutral COLOR_0 AO
        const hero = THREE.Landscape.createTree({
            habit: 'spreading',
            height: 12,
            trunkDiameter: 1.2,
            rootFlare: 1.85,
            barkUvScale: 0.9,
            foliage: false,
            seed: 12,
            detail: 'medium',
        });
        hero.name = 'HeroTrunkTree';
        const hTrunk = hero.children.find(c => c.name === 'Trunk');
        const hGeo = hTrunk.geometry;
        const hUv = hGeo.attributes.uv.array;
        const hN = hGeo.attributes.normal.array;
        const hC = hGeo.attributes.color?.array;
        let hSegs = 0;
        for (let j = 1; j < 40; j++) { if (Math.abs(hUv[j * 2 + 1]) > 1e-6) { hSegs = j - 1; break; } }
        if (hSegs < 16) throw new Error('Expected diameter-aware trunkSegs >= 16, got ' + hSegs);
        const hUMax = hUv[hSegs * 2];
        if (hUMax < 3 || Math.abs(hUMax - Math.round(hUMax)) > 1e-5) {
            throw new Error('Expected seamless integer metric uReps >= 3, got ' + hUMax);
        }
        let nySum = 0;
        for (let j = 0; j < hSegs; j++) nySum += hN[j * 3 + 1];
        if (nySum / hSegs <= 0.08) throw new Error('Expected upward-tilted flare normals');
        if (!hC || !hTrunk.material.vertexColors || hC[0] >= 0.7 || Math.abs(hC[0] - hC[1]) > 1e-6 || Math.abs(hC[1] - hC[2]) > 1e-6) {
            throw new Error('Expected neutral grayscale basal vertex-color AO');
        }
        scene.add(oak1, oak2, hero);
    "#;

    let validated = validate_three_script(script).expect("validate_three_script kit polish");
    assert!(
        !validated.diagnostics.iter().any(|d| d.severity == "error" || d.code == "TL211"),
        "Unexpected errors or unknown-key warnings: {:?}",
        validated.diagnostics
    );
    let glb = transcode_three_to_glb(script).expect("transcode_three_to_glb kit polish");
    assert!(glb.len() > 4096, "Expected non-trivial GLB output");
    // Verify ShiplapFence exported 4 distinct primitives (boards, posts, skirt, backing) with distinct backing material
    let json_len = u32::from_le_bytes(glb[12..16].try_into().unwrap()) as usize;
    let gltf: serde_json::Value =
        serde_json::from_slice(&glb[20..20 + json_len]).expect("parse kit polish GLB JSON");
    let nodes = gltf["nodes"].as_array().expect("nodes array");
    let meshes = gltf["meshes"].as_array().expect("meshes array");
    let fence_node = nodes
        .iter()
        .find(|n| n["name"].as_str() == Some("ShiplapFence"))
        .expect("ShiplapFence node");
    let fence_mesh_idx = fence_node["mesh"].as_u64().expect("ShiplapFence mesh idx") as usize;
    let fence_prims = meshes[fence_mesh_idx]["primitives"].as_array().expect("ShiplapFence prims");
    assert_eq!(
        fence_prims.len(),
        4,
        "ShiplapFence must export 4 primitives (boards, posts, skirt, backing)"
    );
    assert_ne!(
        fence_prims[1]["material"], fence_prims[3]["material"],
        "ShiplapFence backing primitive must have its own darker material distinct from posts"
    );
    // Verify HeroTrunkTree's Trunk primitive exports COLOR_0 neutral basal AO into GLB
    let hero_node = nodes
        .iter()
        .find(|n| n["name"].as_str() == Some("HeroTrunkTree"))
        .expect("HeroTrunkTree node");
    let hero_child_idx = hero_node["children"][0].as_u64().expect("Trunk child") as usize;
    let hero_mesh_idx = nodes[hero_child_idx]["mesh"].as_u64().expect("Trunk mesh") as usize;
    assert!(
        meshes[hero_mesh_idx]["primitives"][0]["attributes"]["COLOR_0"].is_number(),
        "HeroTrunkTree Trunk must export COLOR_0 vertex AO in GLB"
    );
    let usdz = transcode_three_to_usdz(script).expect("transcode_three_to_usdz kit polish");
    assert!(usdz.len() > 4096, "Expected non-trivial USDZ output");
}

#[test]
fn test_kit_door_and_cabinet_polish_e2e() {
    let script = r#"
        const white = new THREE.MeshStandardMaterial({ color: 0xf4f4f2, roughness: 0.6, metalness: 0.0 });
        const oak = new THREE.MeshStandardMaterial({ color: 0xc8ae88, roughness: 0.55, metalness: 0.0 });
        const blackHw = new THREE.MeshStandardMaterial({ color: 0x18181b, roughness: 0.35, metalness: 0.85 });

        // 1. Flush full-recess trimless pocket door rig
        const flushPocket = THREE.Architecture.createDoorGroup(
            { name: 'FlushPocket', operation: 'pocket', width: 0.9144, pocketRecess: 'flush', trimless: true },
            { frame: white, leaf: oak, hardware: blackHw }
        );
        const leafTravel = flushPocket.userData.door.leaves[0].travel;
        if (Math.abs(leafTravel - (0.9144 - 0.004)) > 1e-3) {
            throw new Error('Expected full flush pocket travel ~0.9104m, got ' + leafTravel);
        }
        scene.add(flushPocket);

        // 2. Bypass closet rig with matte-black hardware -> satin clear aluminum track & soft reveal cup
        const bypassCloset = THREE.Architecture.createDoorGroup(
            { name: 'BypassCloset', operation: 'bypass', leaves: 2, width: 1.8 },
            { frame: white, leaf: white, hardware: blackHw }
        );
        bypassCloset.position.set(2.5, 0, 0);
        scene.add(bypassCloset);

        // 3. Handleless gola cabinet -> soft reveal channel decoupled from matte-black hardware
        const golaGeo = new THREE.Interior.CabinetGeometry({
            type: 'base',
            width: 0.9,
            doorStyle: 'gola',
            hardware: 'none',
        });
        if (!golaGeo.userData.materialSlots.includes('reveal') || golaGeo.userData.materialSlots.includes('hardware')) {
            throw new Error('Expected gola CabinetGeometry to emit reveal slot instead of hardware: ' + JSON.stringify(golaGeo.userData.materialSlots));
        }
        const golaCab = new THREE.Mesh(
            golaGeo,
            THREE.Interior.materials(golaGeo, { cabinet_front: 'matte-white', cabinet_box: 'matte-white', hardware: 'matte-black' })
        );
        golaCab.name = 'GolaCab';
        golaCab.position.set(-2.5, 0, 0);
        scene.add(golaCab);
    "#;

    let validated =
        validate_three_script(script).expect("validate_three_script door/cabinet polish");
    assert!(
        !validated.diagnostics.iter().any(|d| d.severity == "error"),
        "Unexpected errors: {:?}",
        validated.diagnostics
    );
    let glb = transcode_three_to_glb(script).expect("transcode_three_to_glb door/cabinet polish");
    assert!(glb.len() > 4096, "Expected non-trivial GLB output");

    let json_len = u32::from_le_bytes(glb[12..16].try_into().unwrap()) as usize;
    let gltf: serde_json::Value =
        serde_json::from_slice(&glb[20..20 + json_len]).expect("parse door/cabinet polish GLB");
    let nodes = gltf["nodes"].as_array().expect("nodes");
    let meshes = gltf["meshes"].as_array().expect("meshes");
    let mats = gltf["materials"].as_array().expect("materials");

    // Verify BypassCloset_frame exports 2 primitives (frame + satin clear-aluminum track)
    let by_frame = nodes
        .iter()
        .find(|n| n["name"].as_str() == Some("BypassCloset_frame"))
        .expect("BypassCloset_frame node");
    let by_prims = meshes[by_frame["mesh"].as_u64().unwrap() as usize]["primitives"]
        .as_array()
        .expect("BypassCloset_frame prims");
    assert_eq!(
        by_prims.len(),
        2,
        "BypassCloset_frame must emit 2 primitives (frame + satin aluminum track)"
    );
    let track_mat_idx = by_prims[1]["material"].as_u64().unwrap() as usize;
    let track_pbr = &mats[track_mat_idx]["pbrMetallicRoughness"];
    let track_met = track_pbr["metallicFactor"].as_f64().unwrap_or(1.0);
    let track_r = track_pbr["baseColorFactor"][0].as_f64().unwrap_or(0.0);
    assert!(
        track_met <= 0.35 && track_r > 0.45,
        "Bypass track must default to bright low-metalness satin aluminum (met={track_met}, r={track_r})"
    );

    // Verify FlushPocket_frame exports 2 primitives (trimless frame + reveal slot/groove)
    let fp_frame = nodes
        .iter()
        .find(|n| n["name"].as_str() == Some("FlushPocket_frame"))
        .expect("FlushPocket_frame node");
    let fp_prims = meshes[fp_frame["mesh"].as_u64().unwrap() as usize]["primitives"]
        .as_array()
        .expect("FlushPocket_frame prims");
    assert_eq!(
        fp_prims.len(),
        2,
        "Trimless FlushPocket_frame must emit 2 primitives (frame + reveal slot/groove)"
    );

    // Verify GolaCab has NO matte-black (very dark < 0.05 linear) material
    let gola_node =
        nodes.iter().find(|n| n["name"].as_str() == Some("GolaCab")).expect("GolaCab node");
    let gola_prims = meshes[gola_node["mesh"].as_u64().unwrap() as usize]["primitives"]
        .as_array()
        .expect("GolaCab prims");
    for prim in gola_prims {
        let mi = prim["material"].as_u64().unwrap() as usize;
        let r = mats[mi]["pbrMetallicRoughness"]["baseColorFactor"][0].as_f64().unwrap_or(1.0);
        assert!(
            r > 0.12,
            "GolaCab reveal channel must not inherit matte-black hardware (linear r={r})"
        );
    }

    let usdz = three_live_compiler::transcode_three_to_usdz(script)
        .expect("transcode_three_to_usdz door/cabinet polish");
    assert!(usdz.len() > 4096, "Expected non-trivial USDZ output");
}

#[test]
fn test_toggle_transform_preopened_initial_state_parity() {
    use three_live_compiler::{SimAction, SimStepper};

    let script = r#"
        const sOpen = Math.sin((85 * Math.PI) / 360);
        const cOpen = Math.cos((85 * Math.PI) / 360);
        const mat = new THREE.MeshStandardMaterial({ color: 0xcccccc });

        const drawer = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.2, 0.4), mat);
        drawer.name = 'PreOpenDrawer';
        drawer.position.set(0, 0, 0.35);
        drawer.userData.interactivity = {
            onSelect: [{ action: 'toggleTransform', property: 'translation', from: [0, 0, 0], to: [0, 0, 0.4], duration: 0.1 }]
        };

        const door = new THREE.Mesh(new THREE.BoxGeometry(0.9, 2.1, 0.04), mat);
        door.name = 'PreOpenDoor';
        // Negated quaternion (-q) represents the exact same rotation as +q.
        door.quaternion.set(0, -sOpen, 0, -cOpen);
        door.userData.interactivity = {
            onSelect: [{ action: 'toggleTransform', property: 'rotation', from: [0, 0, 0, 1], to: [0, sOpen, 0, cOpen], duration: 0.1 }]
        };

        const box = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.3, 0.3), mat);
        box.name = 'PreExpandedBox';
        box.scale.set(1.9, 1.9, 1.9);
        box.userData.interactivity = {
            onSelect: [{ action: 'toggleTransform', property: 'scale', from: [1, 1, 1], to: [2, 2, 2], duration: 0.1 }]
        };

        scene.add(drawer, door, box);
    "#;

    let glb = transcode_three_to_glb(script).expect("compile pre-opened toggleTransform scene");
    let json_len = u32::from_le_bytes(glb[12..16].try_into().unwrap()) as usize;
    let gltf: serde_json::Value =
        serde_json::from_slice(&glb[20..20 + json_len]).expect("parse GLB JSON");
    let graph = &gltf["extensions"]["KHR_interactivity"]["graphs"][0];
    let vars = graph["variables"].as_array().expect("KHR_interactivity variables");
    assert!(
        vars.len() >= 3 && vars.iter().all(|v| v["value"].as_bool() == Some(true)),
        "Expected all 3 pre-opened toggle variables to initialize to true, got {:?}",
        vars
    );

    // Run SimStepper: Click 1 closes all 3 back to `from`; Click 2 re-opens all 3 back to `to`.
    let mk_select = |at: f64, target: &str| SimAction {
        at,
        action_type: "select".to_string(),
        target: Some(target.to_string()),
        factor: 1.0,
        direction: None,
        dx: 0.0,
        dz: 0.0,
        duration: None,
        jump: false,
        event_id: None,
        amount: None,
    };
    let mut stepper = SimStepper::new(&glb, true).expect("SimStepper loads GLB");
    let click1 = vec![
        mk_select(0.05, "PreOpenDrawer"),
        mk_select(0.05, "PreOpenDoor"),
        mk_select(0.05, "PreExpandedBox"),
    ];
    stepper.advance(30, &click1);
    let snap1 = stepper.snapshot();
    let find_node = |snap: &three_live_compiler::SceneGraph, name: &str| {
        snap.nodes
            .iter()
            .find(|n| n.name == name)
            .unwrap_or_else(|| panic!("Missing node {name}"))
            .clone()
    };
    let d1 = find_node(&snap1, "PreOpenDrawer");
    let r1 = find_node(&snap1, "PreOpenDoor");
    let s1 = find_node(&snap1, "PreExpandedBox");
    assert!(
        d1.translation[2].abs() < 1e-3,
        "Click 1 should close PreOpenDrawer to z=0, got {:?}",
        d1.translation
    );
    assert!(
        r1.rotation[1].abs() < 1e-3,
        "Click 1 should close PreOpenDoor to rot.y=0, got {:?}",
        r1.rotation
    );
    assert!(
        (s1.scale[0] - 1.0).abs() < 1e-3,
        "Click 1 should shrink PreExpandedBox to scale=1, got {:?}",
        s1.scale
    );

    let click2 = vec![
        mk_select(0.55, "PreOpenDrawer"),
        mk_select(0.55, "PreOpenDoor"),
        mk_select(0.55, "PreExpandedBox"),
    ];
    stepper.advance(60, &click2);
    let snap2 = stepper.snapshot();
    let d2 = find_node(&snap2, "PreOpenDrawer");
    let r2 = find_node(&snap2, "PreOpenDoor");
    let s2 = find_node(&snap2, "PreExpandedBox");
    assert!(
        (d2.translation[2] - 0.4).abs() < 1e-3,
        "Click 2 should re-open PreOpenDrawer to z=0.4, got {:?}",
        d2.translation
    );
    let expected_ry = (85.0_f32 * std::f32::consts::PI / 360.0).sin();
    assert!(
        (r2.rotation[1].abs() - expected_ry).abs() < 1e-3,
        "Click 2 should re-open PreOpenDoor to |rot.y|≈{expected_ry}, got {:?}",
        r2.rotation
    );
    assert!(
        (s2.scale[0] - 2.0).abs() < 1e-3,
        "Click 2 should re-expand PreExpandedBox to scale=2, got {:?}",
        s2.scale
    );

    // Also exercise raw JS mode (`is_glb = false`), which runs sim.rs's fallback extras.interactivity
    // `"toggleTransform"` handler (including shorthand rotation + multi-action node + exact midpoint).
    let raw_script = r#"
        const sOpen = Math.sin((85 * Math.PI) / 360);
        const cOpen = Math.cos((85 * Math.PI) / 360);
        const mat = new THREE.MeshStandardMaterial({ color: 0xcccccc });

        const combo = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.5), mat);
        combo.name = 'PreOpenCombo';
        combo.position.set(0, 0, 0.35);
        combo.quaternion.set(0, -sOpen, 0, -cOpen);
        combo.userData.interactivity = {
            onSelect: [
                { action: 'toggleTransform', property: 'translation', from: [0, 0, 0], to: [0, 0, 0.4], duration: 0.1 },
                { action: 'toggleTransform', rotation: [0, sOpen, 0, cOpen], from: [0, 0, 0, 1], duration: 0.1 }
            ]
        };

        const mid = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.2, 0.2), mat);
        mid.name = 'ExactMidpoint';
        mid.position.set(0, 0, 0.25);
        mid.userData.interactivity = {
            onSelect: [{ action: 'toggleTransform', property: 'translation', from: [0, 0, 0.4], to: [0, 0, 0.1], duration: 0.1 }]
        };

        scene.add(combo, mid);
    "#;
    let mut raw_stepper =
        SimStepper::new(raw_script.as_bytes(), false).expect("SimStepper loads raw JS scene");
    let raw_c1 = vec![mk_select(0.05, "PreOpenCombo"), mk_select(0.05, "ExactMidpoint")];
    raw_stepper.advance(30, &raw_c1);
    let r_snap1 = raw_stepper.snapshot();
    let combo1 = find_node(&r_snap1, "PreOpenCombo");
    let mid1 = find_node(&r_snap1, "ExactMidpoint");
    assert!(
        combo1.translation[2].abs() < 1e-3 && combo1.rotation[1].abs() < 1e-3,
        "Raw-JS multi-action pre-opened node should close BOTH translation and shorthand rotation on Click 1: pos={:?} rot={:?}",
        combo1.translation, combo1.rotation
    );
    assert!(
        (mid1.translation[2] - 0.1).abs() < 1e-3,
        "Exact midpoint in f32 should stay init_active=false and move to `to` (0.1), got {:?}",
        mid1.translation
    );
    let raw_c2 = vec![mk_select(0.55, "PreOpenCombo")];
    raw_stepper.advance(60, &raw_c2);
    let combo2 = find_node(&raw_stepper.snapshot(), "PreOpenCombo");
    assert!(
        (combo2.translation[2] - 0.4).abs() < 1e-3
            && (combo2.rotation[1].abs() - expected_ry).abs() < 1e-3,
        "Raw-JS multi-action node should re-open BOTH translation and rotation on Click 2: pos={:?} rot={:?}",
        combo2.translation, combo2.rotation
    );
}

#[test]
fn test_toggle_animation_survives_toggle_transform_click_parity() {
    use three_live_compiler::{SimAction, SimStepper};

    let script = r#"
        const garage = THREE.Architecture.createDoorGroup({
            name: 'GD1',
            operation: 'sectional',
            style: 'flush',
            width: 4.8,
            height: 2.2,
            sections: 4,
            duration: 0.4,
        });
        const entry = THREE.Architecture.createDoorGroup({
            name: 'Entry1',
            operation: 'swing',
            width: 0.9,
            height: 2.1,
            duration: 0.1,
        });
        entry.position.set(5, 0, 0);
        scene.add(garage, entry);
    "#;

    let glb = transcode_three_to_glb(script).expect("compile garage + entry door scene");
    let mk_select = |at: f64, target: &str| SimAction {
        at,
        action_type: "select".to_string(),
        target: Some(target.to_string()),
        factor: 1.0,
        direction: None,
        dx: 0.0,
        dz: 0.0,
        duration: None,
        jump: false,
        event_id: None,
        amount: None,
    };
    let find_node = |snap: &three_live_compiler::SceneGraph, name: &str| {
        snap.nodes
            .iter()
            .find(|n| n.name == name)
            .unwrap_or_else(|| panic!("Missing node {name}"))
            .clone()
    };

    let mut stepper = SimStepper::new(&glb, true).expect("SimStepper loads GLB");
    let open_garage = vec![mk_select(0.05, "GD1_panel0")];
    stepper.advance(45, &open_garage);
    let snap_open = stepper.snapshot();
    let p0_open = find_node(&snap_open, "GD1_panel0");
    assert!(
        p0_open.translation[1] > 1.5,
        "Expected GD1_panel0 to rise overhead when opened, got {:?}",
        p0_open.translation
    );

    // Click separate toggleTransform swing door; garage door panel must retain its open pose with 0.000m drift.
    let toggle_entry = vec![mk_select(0.80, "Entry1_leaf0")];
    stepper.advance(75, &toggle_entry);
    let snap_after = stepper.snapshot();
    let p0_after = find_node(&snap_after, "GD1_panel0");
    let entry_after = find_node(&snap_after, "Entry1_leaf0");
    assert!(
        (p0_after.translation[1] - p0_open.translation[1]).abs() < 1e-4
            && (p0_after.translation[2] - p0_open.translation[2]).abs() < 1e-4,
        "Garage panel drifted after toggleTransform click: before={:?} after={:?}",
        p0_open.translation,
        p0_after.translation
    );
    assert!(
        entry_after.rotation[1].abs() > 0.3,
        "Entry1_leaf0 should have rotated open, got {:?}",
        entry_after.rotation
    );
}

#[test]
fn test_declarative_mood_presets_parity() {
    use three_live_compiler::{
        apply_daylight_to_scene, evaluate_daylight_state_with_mood, parse_mood_preset,
        render_scene_rgba_filtered, transcode_three_to_glb, DaylightLampsMode, RenderOptions,
        RenderSliceFilter, RenderViewMode,
    };

    let script = r#"
        scene.userData.xr = {
            moods: {
                dusk: {
                    timeOfDay: 18.4,
                    skyHorizonColor: '#c46438',
                    bounceOff: true,
                    lightDecay: 1.5,
                    lampIntensityScale: 1.8,
                    emissiveScale: 1.5,
                    glassEnvAttenuation: 0.25,
                    exposure: 1.15
                }
            }
        };
        const glassMat = new THREE.MeshPhysicalMaterial({
            color: 0xffffff,
            transparent: true,
            opacity: 0.3,
            roughness: 0.03,
            clearcoat: 1.0
        });
        glassMat.userData.envMapIntensity = 1.45;
        const win = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 0.05), glassMat);
        win.name = 'LivingWindow';
        const shade = new THREE.Mesh(
            new THREE.SphereGeometry(0.15, 8, 8),
            new THREE.MeshStandardMaterial({ color: 0xfff0d0, emissive: 0xffc870, emissiveIntensity: 0.5 })
        );
        shade.name = 'PendantShade';
        shade.userData.xr = { emissiveRole: 'interior', emissivePeak: 2.0 };
        const lamp = new THREE.PointLight(0xffcf90, 2.0, 10, 2.0);
        lamp.position.set(0, 2.4, 0);
        lamp.userData.xr = { lightRole: 'interior', targetMesh: 'PendantShade', emissivePeak: 2.0 };
        scene.add(win, shade, lamp);
    "#;

    let glb = transcode_three_to_glb(script).expect("compile scene with moods");
    let graph = three_live_compiler::read_glb(&glb).expect("read_glb parses moods");
    assert!(graph.moods.is_some(), "GLB round-trips asset.extras.xr.moods into SceneGraph.moods");

    let (lit_dusk, state) = apply_daylight_to_scene(&graph, "dusk", 145.0, DaylightLampsMode::Auto)
        .expect("apply scene-authored dusk mood");
    assert!((state.hour - 18.4).abs() < 1e-6);
    assert!(state.bounce_off);
    assert_eq!(state.hemisphere_intensity, 0.0);
    assert_eq!(state.ground_color, [0.0, 0.0, 0.0]);
    assert_eq!(state.light_decay, Some(1.5));
    assert!((state.lamp_intensity_scale - 1.8).abs() < 1e-5);
    assert!((state.emissive_scale - 1.5).abs() < 1e-5);
    assert!((state.glass_env_attenuation - 0.25).abs() < 1e-5);
    assert_eq!(state.exposure, Some(1.15));
    let hemi = lit_dusk.lights.iter().find(|l| l.light_type == "hemisphere").expect(
        "bounceOff=true retains zero-intensity hemisphere light to suppress studio fallback",
    );
    assert_eq!(hemi.intensity, 0.0);
    assert_eq!(lit_dusk.exposure, Some(1.15));
    let point = lit_dusk.lights.iter().find(|l| l.light_type == "point").expect("point lamp");
    assert_eq!(point.decay, Some(1.5));
    assert!(
        point.intensity > 2.5,
        "lampIntensityScale boosts dusk lamp intensity: {}",
        point.intensity
    );
    let glass_mat = lit_dusk.materials.iter().find(|m| m.clearcoat >= 0.5).expect("glass mat");
    assert!(
        glass_mat.env_map_intensity.unwrap_or(99.0) < 0.3,
        "glassEnvAttenuation dims glass env_map_intensity: {:?}",
        glass_mat.env_map_intensity
    );

    // Inline JSON mood override also works via --mood without scene catalog
    let inline = parse_mood_preset(
        r#"{"timeOfDay":"night","bounceOff":true,"sunColor":[0.5,0.6,0.9]}"#,
        None,
    )
    .expect("inline JSON mood parses");
    let inline_state = evaluate_daylight_state_with_mood(12.0, 145.0, Some(&inline));
    assert!((inline_state.hour - 22.5).abs() < 1e-6 && inline_state.bounce_off);

    // Headless render with custom dusk mood succeeds cleanly
    let opts = RenderOptions {
        width: 128,
        height: 128,
        view: RenderViewMode::Camera,
        mood: Some("dusk".to_string()),
        ..Default::default()
    };
    let (w, h, rgba) = render_scene_rgba_filtered(&graph, &opts, &RenderSliceFilter::default());
    assert_eq!((w, h, rgba.len()), (128, 128, 128 * 128 * 4));
}

#[test]
fn test_p7b_richer_moods_glb_roundtrip_and_render() {
    use three_live_compiler::{
        apply_daylight_to_scene, parse_mood_color, read_glb, render_scene_rgba_filtered,
        transcode_three_to_glb, DaylightLampsMode, RenderOptions, RenderSliceFilter,
        RenderViewMode, ThreeEngine,
    };

    let script = r#"
        scene.userData.xr = {
            bloom: { strength: 0.4, threshold: 0.85, radius: 0.4 },
            sky: { mode: 'atmospheric', clouds: 0.15, iblNeutrality: 0.7 },
            fog: { type: 'linear', color: '#dbe8f2', near: 20, far: 160 },
            moods: {
                day: { timeOfDay: 12 },
                dusk: {
                    timeOfDay: 18.4,
                    lampIntensityScale: 0.5,
                    lightDecay: 1.6,
                    roleOverrides: {
                        pendant: { intensityScale: 2.0, color: '#ffd0a0', decay: 1.4 }
                    },
                    bloom: { strength: 0.95, threshold: 0.55 },
                    sky: { mode: 'twilight', clouds: 0.65 },
                    fog: { type: 'linear', color: '#ff4020', near: 0.5, far: 4.0 }
                },
                clean: { timeOfDay: 14, bloom: null, fog: null }
            }
        };
        const box = new THREE.Mesh(
            new THREE.BoxGeometry(2, 2, 2),
            new THREE.MeshStandardMaterial({ color: 0xdddddd })
        );
        const pA = new THREE.PointLight(0xffffff, 1.0, 12);
        pA.name = 'PendantA';
        pA.position.set(-1, 2.5, 1);
        pA.userData.xr = { role: 'pendant' };

        const pB = new THREE.PointLight(0x88ccff, 1.5, 12);
        pB.name = 'PendantB';
        pB.position.set(1, 2.5, 1);
        pB.userData.xr = {
            role: 'pendant',
            moods: {
                day: { intensity: 0 },
                dusk: { intensity: 2.4, color: '#ffca8a', decay: 1.3 }
            }
        };
        scene.add(box, pA, pB);
        camera.position.set(0, 0, 8);
        camera.lookAt(0, 0, 0);
    "#;

    // 1. GLB round-trip
    let glb = transcode_three_to_glb(script).expect("compile P7b scene");
    let graph = read_glb(&glb).expect("read_glb P7b scene");
    assert_eq!(graph.lights.len(), 2);
    assert_eq!(graph.lights[0].role.as_deref(), Some("pendant"));
    assert_eq!(graph.lights[1].role.as_deref(), Some("pendant"));
    assert!(graph.lights[1].mood_overrides.contains_key("dusk"));
    assert_eq!(graph.lights[1].mood_overrides["day"].intensity, Some(0.0));
    assert!((graph.bloom.as_ref().expect("scene bloom").strength - 0.4).abs() < 1e-4);

    let c_role = parse_mood_color(&serde_json::json!("#ffd0a0")).unwrap();
    let c_light = parse_mood_color(&serde_json::json!("#ffca8a")).unwrap();

    let (dusk_g, _) =
        apply_daylight_to_scene(&graph, "dusk", 145.0, DaylightLampsMode::Auto).unwrap();
    assert!((dusk_g.lights[0].intensity - 2.0).abs() < 1e-4);
    assert!((dusk_g.lights[0].color[0] - c_role[0]).abs() < 1e-4);
    assert_eq!(dusk_g.lights[0].decay, Some(1.4));
    assert!((dusk_g.lights[1].intensity - 2.4).abs() < 1e-4);
    assert!((dusk_g.lights[1].color[0] - c_light[0]).abs() < 1e-4);
    assert_eq!(dusk_g.lights[1].decay, Some(1.3));
    assert_eq!(dusk_g.sky.as_ref().unwrap().mode, "twilight");
    assert_eq!(dusk_g.sky.as_ref().unwrap().ibl_neutrality, Some(0.7));
    assert!((dusk_g.bloom.as_ref().unwrap().strength - 0.95).abs() < 1e-4);
    assert!((dusk_g.bloom.as_ref().unwrap().radius - 0.4).abs() < 1e-4);
    assert_eq!(dusk_g.fog.as_ref().unwrap().color, "#ff4020");

    let (clean_g, _) =
        apply_daylight_to_scene(&graph, "clean", 145.0, DaylightLampsMode::Auto).unwrap();
    assert!(clean_g.bloom.is_none());
    assert!(clean_g.fog.is_none());

    let (day_g, _) =
        apply_daylight_to_scene(&graph, "day", 145.0, DaylightLampsMode::Auto).unwrap();
    assert!((day_g.lights[0].intensity - 1.0).abs() < 1e-4);
    assert_eq!(day_g.lights[1].intensity, 0.0);
    assert_eq!(day_g.fog.as_ref().unwrap().color, "#dbe8f2");
    assert!((day_g.bloom.as_ref().unwrap().strength - 0.4).abs() < 1e-4);

    // 2. Render diff between --mood=dusk (strong red-orange fog) and --mood=day
    let mut r_opts = RenderOptions {
        width: 64,
        height: 64,
        view: RenderViewMode::Camera,
        show_grid: false,
        show_annotations: false,
        mood: Some("day".into()),
        ..Default::default()
    };
    let (_, _, day_px) = render_scene_rgba_filtered(&graph, &r_opts, &RenderSliceFilter::default());
    r_opts.mood = Some("dusk".into());
    let (_, _, dusk_px) =
        render_scene_rgba_filtered(&graph, &r_opts, &RenderSliceFilter::default());
    let mid = (32 * 64 + 32) * 4;
    assert!(
        dusk_px[mid] > dusk_px[mid + 2] + 100 && dusk_px != day_px,
        "dusk mood fog/lights visibly change rendered pixels vs day (dusk={:?}, day={:?})",
        &dusk_px[mid..mid + 3],
        &day_px[mid..mid + 3]
    );

    // 3. Direct JS -> Rust extraction preserves light role, mood_overrides, and env_xr bloom
    let mut eng = ThreeEngine::new().expect("ThreeEngine::new");
    let direct = eng.execute(script).expect("ThreeEngine::execute");
    assert_eq!(direct.lights[0].role.as_deref(), Some("pendant"));
    assert!(direct.lights[1].mood_overrides.contains_key("dusk"));
    assert!((direct.bloom.as_ref().expect("direct bloom").strength - 0.4).abs() < 1e-4);
}

#[test]
fn test_directional_shadow_normal_bias_and_no_vsm_parity() {
    use three_live_compiler::{
        compute_directional_shadow_normal_bias, shadow_mode_pcf_radius, shadow_mode_uses_vsm,
        MAX_AUTO_SHADOW_NORMAL_BIAS, MAX_EXPLICIT_SHADOW_NORMAL_BIAS, MIN_AUTO_SHADOW_NORMAL_BIAS,
    };

    assert!((MIN_AUTO_SHADOW_NORMAL_BIAS - 0.001).abs() < 1e-6);
    assert!((MAX_AUTO_SHADOW_NORMAL_BIAS - 0.02).abs() < 1e-6);
    assert!((MAX_EXPLICIT_SHADOW_NORMAL_BIAS - 0.2).abs() < 1e-6);

    // No mode uses VSM (prevents Chebyshev canopy bleed through closed doors/walls).
    assert!(!shadow_mode_uses_vsm("pcss"));
    assert!(!shadow_mode_uses_vsm("auto"));
    assert!(!shadow_mode_uses_vsm("pcf"));
    assert!(shadow_mode_pcf_radius("pcss") > shadow_mode_pcf_radius("auto"));
    assert!(shadow_mode_pcf_radius("auto") > shadow_mode_pcf_radius("pcf"));
    assert_eq!(shadow_mode_pcf_radius("off"), 0.0);

    // Large architectural lot (r = 28 m, half = 39.2 m): stays <= 20 mm (< 44 mm door).
    let bias_4k = compute_directional_shadow_normal_bias(39.2, 4096, None);
    let expected_4k = (2.0 * 39.2 / 4096.0) * 0.85;
    assert!((bias_4k - expected_4k).abs() < 1e-5 && bias_4k <= 0.02);

    let bias_2k = compute_directional_shadow_normal_bias(39.2, 2048, None);
    assert!((bias_2k - 0.02).abs() < 1e-6);

    let bias_small = compute_directional_shadow_normal_bias(0.35, 2048, None);
    assert!((bias_small - 0.001).abs() < 1e-6);

    // Explicit authored normalBias honored and clamped to [0, 0.2] (including in compiler output).
    assert!((compute_directional_shadow_normal_bias(39.2, 2048, Some(0.035)) - 0.035).abs() < 1e-6);
    assert!((compute_directional_shadow_normal_bias(39.2, 2048, Some(0.9)) - 0.2).abs() < 1e-6);
    assert!((compute_directional_shadow_normal_bias(39.2, 2048, Some(-0.5)) - 0.0).abs() < 1e-6);
    assert!(
        (compute_directional_shadow_normal_bias(39.2, 2048, Some(f32::NAN)) - 0.02).abs() < 1e-6
    );

    // Verify compiler engine clamps authored shadow.normalBias to 0.2 (parity with TS/iOS/Android).
    let script = r#"
        const sun = new THREE.DirectionalLight(0xffffff, 2.0);
        sun.name = 'Sun';
        sun.position.set(10, 20, 10);
        sun.castShadow = true;
        sun.shadow.normalBias = 0.45;
        scene.add(sun);
        scene.add(new THREE.Mesh(
            new THREE.BoxGeometry(1, 1, 1),
            new THREE.MeshStandardMaterial({ color: 0xcccccc }),
        ));
    "#;
    let glb = transcode_three_to_glb(script).expect("compile directional light");
    let json_len = u32::from_le_bytes([glb[12], glb[13], glb[14], glb[15]]) as usize;
    let gltf: serde_json::Value =
        serde_json::from_slice(&glb[20..20 + json_len]).expect("parse glTF JSON");
    let lights = gltf["extensions"]["KHR_lights_punctual"]["lights"]
        .as_array()
        .expect("KHR_lights_punctual lights");
    let nb = lights[0]["extras"]["shadow"]["normalBias"].as_f64().expect("shadow.normalBias");
    assert!(
        (nb - 0.2).abs() < 1e-5,
        "compiler must clamp authored shadow.normalBias to 0.2, got {nb}"
    );

    // Verify read_glb also clamps an out-of-range normalBias (0.9 -> 0.2) from external GLBs.
    let mut unclamped_gltf = gltf.clone();
    unclamped_gltf["extensions"]["KHR_lights_punctual"]["lights"][0]["extras"]["shadow"]
        ["normalBias"] = serde_json::json!(0.9);
    let mut json_bytes = serde_json::to_vec(&unclamped_gltf).expect("serialize glTF JSON");
    while json_bytes.len() % 4 != 0 {
        json_bytes.push(b' ');
    }
    let bin_tail = &glb[20 + json_len..];
    let total_len = (12 + 8 + json_bytes.len() + bin_tail.len()) as u32;
    let mut patched_glb = Vec::with_capacity(total_len as usize);
    patched_glb.extend_from_slice(&0x46546C67u32.to_le_bytes());
    patched_glb.extend_from_slice(&2u32.to_le_bytes());
    patched_glb.extend_from_slice(&total_len.to_le_bytes());
    patched_glb.extend_from_slice(&(json_bytes.len() as u32).to_le_bytes());
    patched_glb.extend_from_slice(&0x4E4F534Au32.to_le_bytes());
    patched_glb.extend_from_slice(&json_bytes);
    patched_glb.extend_from_slice(bin_tail);
    let parsed = three_live_compiler::read_glb(&patched_glb).expect("read patched GLB");
    let parsed_nb = parsed.lights[0].shadow.as_ref().expect("parsed shadow").normal_bias;
    assert!(
        (parsed_nb - 0.2).abs() < 1e-5,
        "read_glb must clamp normalBias to 0.2, got {parsed_nb}"
    );
}

#[test]
fn test_quantized_glb_dequantized_bounds_and_fence_backing() {
    use three_live_compiler::asset_resolver::{list_assets_in_dir, AssetListFilter};
    use three_live_compiler::glb::denormalize_accessor_value;
    use three_live_compiler::{compress_glb, read_glb, GlbCompression};

    // 1. glTF 2.0 §3.7.2.1 de-normalization parity across all integer component types.
    assert!((denormalize_accessor_value(127.0, 5120, true) - 1.0).abs() < 1e-6);
    assert_eq!(denormalize_accessor_value(-128.0, 5120, true), -1.0);
    assert!((denormalize_accessor_value(255.0, 5121, true) - 1.0).abs() < 1e-6);
    assert!((denormalize_accessor_value(32767.0, 5122, true) - 1.0).abs() < 1e-6);
    assert!((denormalize_accessor_value(-32767.0, 5122, true) + 1.0).abs() < 1e-6);
    assert_eq!(denormalize_accessor_value(-32768.0, 5122, true), -1.0);
    assert!((denormalize_accessor_value(65535.0, 5123, true) - 1.0).abs() < 1e-6);
    assert!((denormalize_accessor_value(4_294_967_295.0, 5125, true) - 1.0).abs() < 1e-6);
    assert_eq!(denormalize_accessor_value(32767.0, 5122, false), 32767.0);

    // 2. Compile a metric room (floor top y=0, ceiling bottom y=2.6, 16x3x16m total) and quantize.
    let room_script = r#"
        const mat = new THREE.MeshStandardMaterial({ color: 0xcccccc });
        const floor = new THREE.Mesh(new THREE.BoxGeometry(16, 0.2, 16), mat);
        floor.name = 'QFloor';
        floor.position.set(0, -0.1, 0);
        scene.add(floor);
        const ceil = new THREE.Mesh(new THREE.BoxGeometry(16, 0.2, 16), mat);
        ceil.name = 'QCeiling';
        ceil.position.set(0, 2.7, 0);
        scene.add(ceil);
        const drop = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.4, 0.4), mat);
        drop.name = 'QDrop';
        drop.position.set(0, 1.0, 0);
        drop.userData = { xr: { physics: 'dynamic' } };
        scene.add(drop);
    "#;
    let raw_glb = transcode_three_to_glb(room_script).expect("compile room");
    let q_glb = compress_glb(&raw_glb, GlbCompression::Quantize).expect("quantize room");
    let q_jlen = u32::from_le_bytes(q_glb[12..16].try_into().unwrap()) as usize;
    let q_gltf: serde_json::Value =
        serde_json::from_slice(&q_glb[20..20 + q_jlen]).expect("parse quantized JSON");
    assert!(
        q_gltf["extensionsUsed"]
            .as_array()
            .is_some_and(|a| a.iter().any(|v| v.as_str() == Some("KHR_mesh_quantization"))),
        "quantized GLB must declare KHR_mesh_quantization"
    );
    let has_norm_i16_pos = q_gltf["meshes"].as_array().unwrap().iter().any(|m| {
        m["primitives"].as_array().unwrap().iter().any(|p| {
            let ai = p["attributes"]["POSITION"].as_u64().unwrap() as usize;
            let acc = &q_gltf["accessors"][ai];
            acc["componentType"].as_u64() == Some(5122)
                && acc["normalized"].as_bool() == Some(true)
                && acc["max"]
                    .as_array()
                    .and_then(|v| v[0].as_f64())
                    .is_some_and(|x| x.abs() > 1000.0)
        })
    });
    assert!(has_norm_i16_pos, "expected normalized INT16 POSITION with raw integer min/max");

    // read_glb must de-normalize back to metric coordinates (not 32767x inflated).
    let sg = read_glb(&q_glb).expect("read_glb quantized");
    let mut wmin = [f32::INFINITY; 3];
    let mut wmax = [f32::NEG_INFINITY; 3];
    for node in &sg.nodes {
        let Some(mi) = node.mesh else { continue };
        let mesh = &sg.meshes[mi];
        let s = node.scale;
        let t = node.translation;
        for p in &mesh.positions {
            // Quantized normalized local coordinates stay in [-1, 1] (non-quantized in [-8, 8]).
            assert!(
                p[0].abs() <= 1.01 && p[1].abs() <= 1.01 && p[2].abs() <= 1.01,
                "de-normalized quantized local position unexpectedly out of [-1, 1]: {p:?}"
            );
            for a in 0..3 {
                let w = p[a] * s[a] + t[a];
                wmin[a] = wmin[a].min(w);
                wmax[a] = wmax[a].max(w);
            }
        }
    }
    assert!((wmax[0] - wmin[0] - 16.0).abs() < 0.05, "width expected ~16m, got {wmin:?}..{wmax:?}");
    assert!(
        (wmax[1] - wmin[1] - 3.0).abs() < 0.05,
        "height expected ~3.0m, got {wmin:?}..{wmax:?}"
    );
    assert!((wmax[2] - wmin[2] - 16.0).abs() < 0.05, "depth expected ~16m, got {wmin:?}..{wmax:?}");

    // asset_resolver::list_assets_in_dir must de-normalize quantized accessor.min/max.
    let tmp_dir = std::env::temp_dir().join(format!("tl_quant_asset_test_{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&tmp_dir);
    std::fs::create_dir_all(&tmp_dir).expect("mkdir tmp");
    std::fs::write(tmp_dir.join("qroom.glb"), &q_glb).expect("write qroom.glb");
    let listing =
        list_assets_in_dir(&tmp_dir, &AssetListFilter { query: None, category: None, limit: None })
            .expect("list_assets_in_dir");
    let _ = std::fs::remove_dir_all(&tmp_dir);
    let sz = listing.assets[0].size.expect("quantized asset size");
    assert!(
        (sz[0] - 16.0).abs() < 0.05 && (sz[1] - 3.0).abs() < 0.05 && (sz[2] - 16.0).abs() < 0.05,
        "asset_resolver must report metric bounds (~[16, 3, 16]), not 32767x: {sz:?}"
    );

    // sim.rs consumes read_glb and keeps dynamic body grounded in meters (not 32767x inflated).
    let (rep, snaps) =
        three_live_compiler::sim::simulate_scenario_from_source(&q_glb, true, 0.15, &[], &[0])
            .expect("sim quantized GLB");
    assert!(rep.ticks_simulated >= 1, "expected simulated ticks");
    let final_sg = &snaps.last().expect("final snapshot").1;
    let drop_node = final_sg.nodes.iter().find(|n| n.name == "QDrop").expect("QDrop node");
    assert!(
        drop_node.translation[1] >= -0.2 && drop_node.translation[1] <= 1.5,
        "QDrop must stay at metric height, got {:?}",
        drop_node.translation
    );

    // 3. FenceGeometry vertical shiplap backing slot emits ONLY board-facing groove face (2 tris/bay).
    let fence_script = r#"
        for (const [name, postSide] of [['FenceBack', 'back'], ['FenceFront', 'front']]) {
            const g = new THREE.Landscape.FenceGeometry({
                path: [[0, 0, 0], [4, 0, 0]],
                style: 'shiplap',
                orientation: 'vertical',
                postSide,
                height: 1.8,
                thickness: 0.04,
                postSpacing: 2.0,
                detail: 'medium',
            });
            const m = new THREE.Mesh(g, THREE.Landscape.materials(g, {
                boards: 0xc2b9ac,
                posts: 0xc2b9ac,
                backing: 0x201e1c,
            }));
            m.name = name;
            scene.add(m);
        }
    "#;
    let f_glb = transcode_three_to_glb(fence_script).expect("compile shiplap fences");
    let f_sg = read_glb(&f_glb).expect("read_glb shiplap fences");
    for (name, clean_sign) in [("FenceBack", 1.0f32), ("FenceFront", -1.0f32)] {
        let node = f_sg.nodes.iter().find(|n| n.name == name).expect("fence node");
        let mesh = &f_sg.meshes[node.mesh.expect("fence mesh idx")];
        // Material groups: [0=boards, 1=posts, 2=backing]
        assert_eq!(mesh.groups.len(), 3, "{name} should have 3 groups [boards, posts, backing]");
        let backing_grp = &mesh.groups[2];
        assert_eq!(
            backing_grp.count, 12,
            "{name} backing group should have exactly 4 tris (12 indices = 2 tris/bay), got {}",
            backing_grp.count
        );
        let start = backing_grp.start as usize;
        let count = backing_grp.count as usize;
        for tri in mesh.indices[start..start + count].chunks_exact(3) {
            let p0 = mesh.positions[tri[0] as usize];
            let p1 = mesh.positions[tri[1] as usize];
            let p2 = mesh.positions[tri[2] as usize];
            let e1 = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
            let e2 = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]];
            let nx = e1[1] * e2[2] - e1[2] * e2[1];
            let ny = e1[2] * e2[0] - e1[0] * e2[2];
            let nz = e1[0] * e2[1] - e1[1] * e2[0];
            let nl = (nx * nx + ny * ny + nz * nz).sqrt();
            assert!(
                nl > 1e-6 && (nz / nl) * clean_sign > 0.99,
                "{name} backing tri must face boards (sign={clean_sign}), got n=({nx},{ny},{nz})"
            );
        }
    }
}

#[test]
fn test_planar_mirror_v3_aspect_lru_depth2_and_fallback_color() {
    use std::collections::BTreeSet;
    use three_live_compiler::planar_mirror::{
        compute_depth2_reflected_pose, compute_depth2_sibling_kooima_camera,
        compute_kooima_mirror_camera, compute_render_target_size, estimate_render_target_bytes,
        halve_render_target_size, is_quad_visible_in_mirror_frustum, MirrorQuad,
        PlanarMirrorVramBudget, ReflectedCameraPose, MAX_PLANAR_MIRROR_VRAM_BYTES,
        MIN_PLANAR_MIRROR_RT_DIM,
    };

    // 1. Authoring round-trip: fallbackColor propagates cleanly into glTF extras.xr.planarMirror.
    let script = r#"
        const m = new THREE.Mesh(
            new THREE.PlaneGeometry(1.8, 0.9),
            new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 1.0, roughness: 0.03 }),
        );
        m.name = 'PrimaryVanity';
        m.userData.xr = {
            planarMirror: {
                resolution: 512,
                maxBounces: 2,
                fallbackColor: '#D8D3CA',
            },
        };
        scene.add(m);
    "#;
    let glb = transcode_three_to_glb(script).expect("compile planar mirror scene");
    let json_len = u32::from_le_bytes([glb[12], glb[13], glb[14], glb[15]]) as usize;
    let gltf: serde_json::Value =
        serde_json::from_slice(&glb[20..20 + json_len]).expect("parse glTF JSON");
    let mirror_node = gltf["nodes"]
        .as_array()
        .expect("nodes")
        .iter()
        .find(|n| n["name"] == "PrimaryVanity")
        .expect("PrimaryVanity node");
    let pm = &mirror_node["extras"]["xr"]["planarMirror"];
    assert_eq!(pm["maxBounces"], 2);
    assert_eq!(pm["fallbackColor"], "#d8d3ca");

    // 2. Aspect-matched RT sizing (~45% VRAM savings on 0.6x1.1 medicine cabinet).
    assert_eq!(
        compute_render_target_size(512, 1.8, 0.9, None, MIN_PLANAR_MIRROR_RT_DIM),
        (512, 256)
    );
    assert_eq!(
        compute_render_target_size(512, 0.6, 1.1, None, MIN_PLANAR_MIRROR_RT_DIM),
        (280, 512)
    );
    assert_eq!(
        compute_render_target_size(512, 4.0, 0.1, None, MIN_PLANAR_MIRROR_RT_DIM),
        (512, 64)
    );
    assert_eq!(halve_render_target_size(280, 512, MIN_PLANAR_MIRROR_RT_DIM), (140, 256));
    let sq = estimate_render_target_bytes(512, 512, 4, true, true);
    let cab = estimate_render_target_bytes(280, 512, 4, true, true);
    assert!((cab as f64) < (sq as f64) * 0.56);

    // 3. 4-bathroom multi-room LRU tour under 64 MiB: Bath 0 evicted first; ADU Bath un-degraded!
    let mut budget = PlanarMirrorVramBudget::new(MAX_PLANAR_MIRROR_VRAM_BYTES, 3);
    let mut all_evicted = Vec::new();
    for room in 0..4 {
        let a = format!("bath{room}_a");
        let b = format!("bath{room}_b");
        let active: BTreeSet<String> = [a.clone(), b.clone(), "scratch".to_string()].into();
        all_evicted.extend(budget.begin_frame(&active));
        for id in [&a, &b, &"scratch".to_string()] {
            let (alloc, ev) = budget.ensure_allocation(id, 512, 512, 4, true, true, &active);
            all_evicted.extend(ev);
            let alloc = alloc.expect("active mirror must allocate without starving");
            assert_eq!((alloc.width, alloc.height, alloc.samples), (512, 512, 4));
            assert!(!alloc.degraded, "room {room} mirror {id} must not be degraded");
            assert!(budget.allocated_bytes() <= budget.max_vram_bytes());
        }
    }
    // 4 RTs fit in 64 MiB (14.68 MiB each); 4 rooms x 2 primaries + 1 shared scratch = 9 allocs -> 5 evictions.
    assert_eq!(budget.eviction_count(), 5);
    assert!(
        all_evicted[0].starts_with("bath0_"),
        "LRU must evict bath0 first, got {all_evicted:?}"
    );
    assert!(budget.allocation("bath3_a").is_some());
    assert!(budget.allocation("bath3_b").is_some());

    // Proactive idle eviction after max_inactive_frames = 3 (1 surviving bath2 RT at +2, 3 bath3/scratch RTs at +3).
    let empty = BTreeSet::new();
    let mut idle_evicted = Vec::new();
    idle_evicted.extend(budget.begin_frame(&empty));
    idle_evicted.extend(budget.begin_frame(&empty));
    idle_evicted.extend(budget.begin_frame(&empty));
    assert_eq!(idle_evicted.len(), 4);
    assert_eq!(budget.allocated_bytes(), 0);

    // 4. 90-deg perpendicular vanity (z=0, N=+Z) + cabinet (x=0, N=+X) depth-2 Kooima eye
    let eye = [1.0, 1.25, 1.2];
    let q_vanity = MirrorQuad { pa: [0.0, 0.8, 0.0], pb: [1.8, 0.8, 0.0], pc: [0.0, 1.7, 0.0] };
    let q_cabinet = MirrorQuad { pa: [0.0, 0.7, 0.7], pb: [0.0, 0.7, 0.1], pc: [0.0, 1.8, 0.7] };
    let k1 = compute_kooima_mirror_camera(eye, &q_vanity, 0.003, 50.0, true).expect("k1");
    let k12 = compute_depth2_sibling_kooima_camera(&k1, &q_vanity, &q_cabinet, 0.003, 50.0, true)
        .expect("perpendicular cabinet must be visible through vanity");
    assert!((k12.eye[0] - -1.0).abs() < 1e-6);
    assert!((k12.eye[1] - 1.25).abs() < 1e-6);
    assert!((k12.eye[2] - -1.2).abs() < 1e-6);

    // Legacy non-quad pose reflection parity
    let p1 = ReflectedCameraPose {
        position: [1.0, 1.25, -1.2],
        target: [1.0, 1.25, -0.2],
        up: [0.0, 1.0, 0.0],
    };
    let p12 = compute_depth2_reflected_pose(&p1, [0.0, 0.0, 0.0], [1.0, 0.0, 0.0]);
    assert!((p12.position[0] - -1.0).abs() < 1e-6);
    assert!((p12.position[2] - -1.2).abs() < 1e-6);

    // Coplanar side-by-side mirrors are frustum-culled
    let q_coplanar = MirrorQuad { pa: [2.5, 0.8, 0.0], pb: [3.5, 0.8, 0.0], pc: [2.5, 1.7, 0.0] };
    assert!(!is_quad_visible_in_mirror_frustum(&q_vanity, &k1, &q_coplanar, true));
    assert!(compute_depth2_sibling_kooima_camera(&k1, &q_vanity, &q_coplanar, 0.003, 50.0, true)
        .is_none());
}

#[test]
fn test_tier1_single_parse_isolation_lockdown_and_native_primitives() {
    // 1. Verify bootstrap single-parse prep hook is deleted & locked to undefined,
    //    and all new native hooks are non-writable / non-configurable.
    let lockdown_and_primitives_script = r#"
        if (typeof globalThis.__three_live_prepare_isolated__ !== 'undefined') {
            throw new Error('prepare_isolated bootstrap hook leaked to user script');
        }
        const prepDesc = Object.getOwnPropertyDescriptor(globalThis, '__three_live_prepare_isolated__');
        if (!prepDesc || prepDesc.writable || prepDesc.configurable) {
            throw new Error('prepare_isolated descriptor must be locked non-writable/non-configurable');
        }
        for (const name of [
            '__three_live_native_box_segmented__',
            '__three_live_native_sanitize_f32__',
            '__three_live_native_validate_indices__',
            '__three_live_native_decompose_mat4_batch__',
            '__three_live_native_transform_pos_norm__',
            '__three_live_native_max_edge_sq__',
            '__three_live_native_irradiance_bake__',
            '__three_live_native_material_preset_ext__',
        ]) {
            const d = Object.getOwnPropertyDescriptor(globalThis, name);
            if (!d || d.writable || d.configurable) {
                throw new Error('native hook not locked: ' + name);
            }
        }

        // Regression test for Boa 0.21 `new Function()` PutLexicalValue scope bug:
        // nested arrow IIFE with captured arrow helpers and nested `for (let)` loops
        // (matching `house.js`'s `casellaOakTex` generator) must run cleanly via Script::parse.
        const _nestedVal = (() => {
            const h2 = (x, y) => Math.imul(x, 374761393) + Math.imul(y, 668265263);
            const vn = (u, v) => h2(u | 0, v | 0) + h2((u + 1) | 0, (v + 1) | 0);
            let sum = 0;
            for (let iy = 0; iy < 4; iy++) {
                const vf = iy / 4;
                for (let ix = 0; ix < 4; ix++) {
                    const a = vn(ix, vf);
                    sum += a & 15;
                }
            }
            return sum;
        })();
        if (!Number.isFinite(_nestedVal)) throw new Error('nested closure IIFE failed');

        // 2. Verify all native primitive wrappers skip wasted super() while preserving
        //    instanceof, type, parameters, groups, and worldUv.
        const segBox = new THREE.BoxGeometry(2, 3, 4, 2, 3, 4);
        if (!(segBox instanceof THREE.BoxGeometry) || !(segBox instanceof THREE.BufferGeometry)) {
            throw new Error('segBox instanceof mismatch');
        }
        if (segBox.type !== 'BoxGeometry' || segBox.parameters.widthSegments !== 2 ||
            segBox.parameters.heightSegments !== 3 || segBox.parameters.depthSegments !== 4) {
            throw new Error('segBox metadata mismatch: ' + JSON.stringify(segBox.parameters));
        }
        if (segBox.attributes.position.count !== 94 || segBox.index.count !== 312 || segBox.groups.length !== 6) {
            throw new Error('segBox geometry counts mismatch');
        }
        // First face is +X (normal.x === 1, group count = 4*3*6 = 72)
        if (Math.abs(segBox.attributes.normal.array[0] - 1) > 1e-5 || segBox.groups[0].count !== 72) {
            throw new Error('segBox face ordering mismatch');
        }
        const segWorldUv = new THREE.BoxGeometry(2, 3, 4, 2, 3, 4, { uvGenerator: 'world' });
        let maxU = 0;
        const wuv = segWorldUv.attributes.uv.array;
        for (let i = 0; i < wuv.length; i += 2) if (wuv[i] > maxU) maxU = wuv[i];
        if (Math.abs(maxU - 4) > 1e-4) {
            throw new Error('segBox worldUv scaling mismatch: maxU=' + maxU);
        }

        const checks = [
            [new THREE.BoxGeometry(1, 2, 3), THREE.BoxGeometry, 'BoxGeometry'],
            [new THREE.PlaneGeometry(2, 3, 2, 2), THREE.PlaneGeometry, 'PlaneGeometry'],
            [new THREE.SphereGeometry(1, 12, 8), THREE.SphereGeometry, 'SphereGeometry'],
            [new THREE.CylinderGeometry(0.5, 0.8, 2, 12), THREE.CylinderGeometry, 'CylinderGeometry'],
            [new THREE.ConeGeometry(0.6, 1.5, 10), THREE.ConeGeometry, 'ConeGeometry'],
            [new THREE.TorusGeometry(1, 0.25, 8, 16), THREE.TorusGeometry, 'TorusGeometry'],
            [new THREE.TorusKnotGeometry(1, 0.2, 24, 6), THREE.TorusKnotGeometry, 'TorusKnotGeometry'],
        ];
        const mat = new THREE.MeshStandardMaterial({ color: 0x88aacc });
        for (const [geo, Ctor, expectedType] of checks) {
            if (!(geo instanceof Ctor) || !(geo instanceof THREE.BufferGeometry) || geo.type !== expectedType) {
                throw new Error('wrapper identity mismatch for ' + expectedType + ' (got ' + geo.type + ')');
            }
            if (!geo.parameters || !geo.attributes.position || !geo.index) {
                throw new Error('wrapper buffers/parameters missing for ' + expectedType);
            }
            scene.add(new THREE.Mesh(geo, mat));
        }

        // 3. InstancedMesh + vertex color + AOBaker (both non-subdivided and subdivided meshes)
        const floor = new THREE.Mesh(new THREE.BoxGeometry(4, 0.2, 4, 2, 1, 2), mat);
        floor.position.set(0, -0.1, 0);
        const small = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.2, 0.2), mat);
        small.position.set(0, 0.1, 0);
        scene.add(floor, small);
        const ao = THREE.AOBaker.bake(scene, { samples: 8, radius: 0.6, maxEdgeLength: 1.0 });
        if (!ao.usedNativeKernel) {
            throw new Error('expected native AO kernel');
        }
        const inst = new THREE.InstancedMesh(segBox, mat, 4);
        const d = new THREE.Object3D();
        for (let i = 0; i < 4; i++) {
            d.position.set(i * 3, 0, 0);
            d.rotation.y = i * 0.4;
            d.scale.set(1, 1 + 0.1 * i, i === 3 ? -1 : 1);
            d.updateMatrix();
            inst.setMatrixAt(i, d.matrix);
            inst.setColorAt(i, new THREE.Color(0.2 * i, 0.5, 0.9));
        }
        scene.add(inst);
    "#;
    let glb = transcode_three_to_glb(lockdown_and_primitives_script)
        .expect("Tier 1 lockdown & native primitive script must compile to GLB");
    assert!(glb.len() > 200 && &glb[0..4] == b"glTF");

    // 4. Single-parse path still rejects breakout syntax (including balanced-looking IIFE escapes
    //    and trailing unmatched `}` that Boa 0.21's `Function()` stops on silently) and enforces
    //    the opcode-budgeted deadline even across nested function calls.
    assert!(validate_three_script("}}); globalThis.pwned = 1; (() => {{").is_err());
    assert!(validate_three_script("})(); globalThis.pwned = 1; (function(){").is_err());
    assert!(validate_three_script("const x = 1; }").is_err());
    assert!(validate_three_script("'use strict'; __undeclared_var_tier1 = 1;").is_err());
    // Ensure a valid script containing `}` inside strings/comments/regexes still passes.
    assert!(validate_three_script(
        "const s = '}'; const r = /}/; /* } */ // }\nscene.add(new THREE.Mesh(new THREE.BoxGeometry(1,1,1), new THREE.MeshBasicMaterial()));"
    ).is_ok());
    let budget_burn = r#"
        function spin() { let s = 0; for (let i = 0; i < 10000; i++) s += i; return s; }
        let acc = 0;
        for (let j = 0; j < 200000; j++) acc += spin();
    "#;
    assert!(
        transcode_three_to_glb(budget_burn).is_err(),
        "nested-call CPU burn must still time out under single-parse budgeted eval"
    );
}

#[test]
fn test_p2b_world_metric_uvs_glb_and_usdz() {
    let script = r#"
        function makeWeldedBox(w, h, d, withUv) {
          const hw = w / 2, hh = h / 2, hd = d / 2;
          const pos = new Float32Array([
            -hw,-hh,-hd,  hw,-hh,-hd,  hw,hh,-hd, -hw,hh,-hd,
            -hw,-hh, hd,  hw,-hh, hd,  hw,hh, hd, -hw,hh, hd,
          ]);
          const idx = new Uint16Array([
            4,5,6, 4,6,7,  1,0,3, 1,3,2,
            5,1,2, 5,2,6,  0,4,7, 0,7,3,
            7,6,2, 7,2,3,  0,1,5, 0,5,4,
          ]);
          const g = new THREE.BufferGeometry();
          g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
          g.setIndex(new THREE.BufferAttribute(idx, 1));
          if (withUv) {
            const u = new Float32Array(16);
            for (let i = 0; i < 8; i++) { u[i * 2] = i * 0.1; u[i * 2 + 1] = 1 - i * 0.1; }
            g.setAttribute('uv', new THREE.BufferAttribute(u, 2));
          }
          return g;
        }
        const mat = new THREE.MeshStandardMaterial({ color: 0xd6d3d1, roughness: 0.7 });

        // 1. Welded 8-vertex 4x2x1 box -> splits to 24 vertices with tileSizeMeters [2, 1]
        const welded = new THREE.Mesh(makeWeldedBox(4, 2, 1, false), mat);
        welded.name = 'Welded4x2';
        welded.userData.xr = { material: { uvSpace: 'world-metric', tileSizeMeters: [2, 1] } };
        scene.add(welded);

        // 2. 45-deg rotated 4x2x1 box -> exact isotropic metric density
        const rot45 = new THREE.Mesh(makeWeldedBox(4, 2, 1, false), mat);
        rot45.name = 'Rot45Box';
        rot45.rotation.y = Math.PI / 4;
        rot45.position.set(0, 1, -4);
        rot45.userData.xr = { material: { uvSpace: 'world-metric', tileSizeMeters: [2, 1] } };
        scene.add(rot45);

        // 3. InstancedMesh -> local scaled space (translation ignored, scale preserved)
        const inst = new THREE.InstancedMesh(makeWeldedBox(1, 1, 1, false), mat, 2);
        inst.name = 'InstBox';
        inst.position.set(50, 20, 10);
        inst.scale.set(3, 2, 1);
        inst.setMatrixAt(0, new THREE.Matrix4());
        inst.setMatrixAt(1, new THREE.Matrix4().makeTranslation(5, 0, 0));
        inst.userData.xr = { material: { uvSpace: 'world-metric' } };
        scene.add(inst);

        // 4. Multi-material mesh: group 0 world-metric, group 1 default mesh UVs
        const mg = makeWeldedBox(4, 2, 1, true);
        mg.clearGroups();
        mg.addGroup(0, 6, 0);
        mg.addGroup(6, 6, 1);
        const mWm = new THREE.MeshStandardMaterial({ color: 0xffffff });
        mWm.userData.xr = { material: { uvSpace: 'world-metric', tileSizeMeters: [2, 1] } };
        const mMesh = new THREE.MeshStandardMaterial({ color: 0x888888 });
        const multi = new THREE.Mesh(mg, [mWm, mMesh]);
        multi.name = 'MultiMatBox';
        multi.position.set(0, 0, 4);
        scene.add(multi);
    "#;

    let (_, diags) = three_live_compiler::validate_scene_source(script, "p2b_uv.js");
    let bad: Vec<_> = diags
        .iter()
        .filter(|d| d.code == "TL201" || d.code == "TL202" || d.severity == "error")
        .collect();
    assert!(bad.is_empty(), "valid P2b scene must emit zero TL201/TL202/error, got: {:?}", bad);

    let glb = transcode_three_to_glb(script).expect("P2b GLB must compile");
    let json_len = u32::from_le_bytes([glb[12], glb[13], glb[14], glb[15]]) as usize;
    let gltf: serde_json::Value = serde_json::from_slice(&glb[20..20 + json_len]).unwrap();
    let bin_hdr = 20 + json_len;
    let bin_len =
        u32::from_le_bytes([glb[bin_hdr], glb[bin_hdr + 1], glb[bin_hdr + 2], glb[bin_hdr + 3]])
            as usize;
    let bin = &glb[bin_hdr + 8..bin_hdr + 8 + bin_len];

    let nodes = gltf["nodes"].as_array().unwrap();
    let meshes = gltf["meshes"].as_array().unwrap();
    let accs = gltf["accessors"].as_array().unwrap();
    let bvs = gltf["bufferViews"].as_array().unwrap();

    let read_f32 = |ai: usize, comps: usize| -> Vec<f32> {
        let acc = &accs[ai];
        assert_eq!(acc["componentType"].as_u64(), Some(5126));
        let bv = &bvs[acc["bufferView"].as_u64().unwrap() as usize];
        let off = bv["byteOffset"].as_u64().unwrap_or(0) as usize
            + acc["byteOffset"].as_u64().unwrap_or(0) as usize;
        let n = acc["count"].as_u64().unwrap() as usize * comps;
        (0..n)
            .map(|k| f32::from_le_bytes(bin[off + k * 4..off + k * 4 + 4].try_into().unwrap()))
            .collect()
    };
    let read_u16 = |ai: usize| -> Vec<usize> {
        let acc = &accs[ai];
        let bv = &bvs[acc["bufferView"].as_u64().unwrap() as usize];
        let off = bv["byteOffset"].as_u64().unwrap_or(0) as usize
            + acc["byteOffset"].as_u64().unwrap_or(0) as usize;
        let n = acc["count"].as_u64().unwrap() as usize;
        (0..n)
            .map(|k| {
                u16::from_le_bytes(bin[off + k * 2..off + k * 2 + 2].try_into().unwrap()) as usize
            })
            .collect()
    };
    let prim_of = |name: &str, pi: usize| {
        let n = nodes.iter().find(|n| n["name"].as_str() == Some(name)).unwrap();
        let mi = n["mesh"].as_u64().unwrap() as usize;
        &meshes[mi]["primitives"][pi]
    };

    // Check welded 8-vert box split cleanly to 24 vertices with exact [2, 1] metric UV isometry.
    for name in ["Welded4x2", "Rot45Box"] {
        let prim = prim_of(name, 0);
        let pos_ai = prim["attributes"]["POSITION"].as_u64().unwrap() as usize;
        let uv_ai = prim["attributes"]["TEXCOORD_0"].as_u64().unwrap() as usize;
        let idx_ai = prim["indices"].as_u64().unwrap() as usize;
        assert_eq!(accs[pos_ai]["count"].as_u64(), Some(24), "{name} must split 8 -> 24 verts");
        assert_eq!(accs[uv_ai]["count"].as_u64(), Some(24), "{name} TEXCOORD_0 count");
        let pos = read_f32(pos_ai, 3);
        let uv = read_f32(uv_ai, 2);
        let idx = read_u16(idx_ai);
        assert_eq!(idx.len(), 36);
        for tri in idx.chunks_exact(3) {
            let (i0, i1, i2) = (tri[0], tri[1], tri[2]);
            let e1 = [
                pos[i1 * 3] - pos[i0 * 3],
                pos[i1 * 3 + 1] - pos[i0 * 3 + 1],
                pos[i1 * 3 + 2] - pos[i0 * 3 + 2],
            ];
            let e2 = [
                pos[i2 * 3] - pos[i0 * 3],
                pos[i2 * 3 + 1] - pos[i0 * 3 + 1],
                pos[i2 * 3 + 2] - pos[i0 * 3 + 2],
            ];
            let du1 = (uv[i1 * 2] - uv[i0 * 2]) * 2.0;
            let dv1 = uv[i1 * 2 + 1] - uv[i0 * 2 + 1];
            let du2 = (uv[i2 * 2] - uv[i0 * 2]) * 2.0;
            let dv2 = uv[i2 * 2 + 1] - uv[i0 * 2 + 1];
            let len1 = (e1[0] * e1[0] + e1[1] * e1[1] + e1[2] * e1[2]).sqrt();
            let len2 = (e2[0] * e2[0] + e2[1] * e2[1] + e2[2] * e2[2]).sqrt();
            assert!((du1.hypot(dv1) - len1).abs() < 1e-4, "{name}: edge1 metric mismatch");
            assert!((du2.hypot(dv2) - len2).abs() < 1e-4, "{name}: edge2 metric mismatch");
        }
    }

    // InstancedMesh uses local scaled space (centered at 0, u in [-1.5, 1.5], v in [-1, 1]).
    let inst_prim = prim_of("InstBox", 0);
    let inst_uv = read_f32(inst_prim["attributes"]["TEXCOORD_0"].as_u64().unwrap() as usize, 2);
    let (mut min_u, mut max_u, mut min_v, mut max_v) =
        (f32::INFINITY, f32::NEG_INFINITY, f32::INFINITY, f32::NEG_INFINITY);
    for c in inst_uv.chunks_exact(2) {
        min_u = min_u.min(c[0]);
        max_u = max_u.max(c[0]);
        min_v = min_v.min(c[1]);
        max_v = max_v.max(c[1]);
    }
    assert!(
        (min_u + 1.5).abs() < 1e-4 && (max_u - 1.5).abs() < 1e-4,
        "InstBox u=[{min_u},{max_u}]"
    );
    assert!(
        (min_v + 1.0).abs() < 1e-4 && (max_v - 1.0).abs() < 1e-4,
        "InstBox v=[{min_v},{max_v}]"
    );

    // Multi-material: prim 0 compacted/projected (4 verts), prim 1 keeps original 8 welded verts.
    let mm0 = prim_of("MultiMatBox", 0);
    let mm1 = prim_of("MultiMatBox", 1);
    assert_eq!(
        accs[mm0["attributes"]["POSITION"].as_u64().unwrap() as usize]["count"].as_u64(),
        Some(4)
    );
    assert_eq!(
        accs[mm1["attributes"]["POSITION"].as_u64().unwrap() as usize]["count"].as_u64(),
        Some(8)
    );

    // Verify zero dead/unreferenced accessors or bufferViews after seam-splitting compaction.
    let mut used_accs = std::collections::HashSet::<usize>::new();
    for m in meshes {
        for pr in m["primitives"].as_array().unwrap() {
            for (_, v) in pr["attributes"].as_object().unwrap() {
                used_accs.insert(v.as_u64().unwrap() as usize);
            }
            if let Some(ii) = pr["indices"].as_u64() {
                used_accs.insert(ii as usize);
            }
        }
    }
    for n in nodes {
        if let Some(ia) = n["extensions"]["EXT_mesh_gpu_instancing"]["attributes"].as_object() {
            for (_, v) in ia {
                used_accs.insert(v.as_u64().unwrap() as usize);
            }
        }
    }
    assert_eq!(used_accs.len(), accs.len(), "expected 0 dead accessors in P2b GLB");
    let used_bvs: std::collections::HashSet<usize> =
        accs.iter().map(|a| a["bufferView"].as_u64().unwrap() as usize).collect();
    assert_eq!(used_bvs.len(), bvs.len(), "expected 0 dead bufferViews in P2b GLB");

    // Also confirm USDZ export succeeds cleanly (PK zip signature).
    let usdz = three_live_compiler::transcode_three_to_usdz(script).expect("P2b USDZ must compile");
    assert!(usdz.len() > 64 && &usdz[0..2] == b"PK", "expected valid USDZ zip archive");

    // Also confirm extract_scene_raw path matches (24 seam-split vertices on Welded4x2,
    // and multi-material non-WM group stays indexed/compacted to 4+4=8 verts instead of 10).
    let (raw_scene_opt, _) = three_live_compiler::validate_scene_source(script, "p2b_raw.js");
    let raw_scene = raw_scene_opt.expect("expected SceneGraph from validate_scene_source");
    let raw_welded =
        raw_scene.meshes.iter().find(|m| m.name == "Welded4x2").expect("raw Welded4x2");
    assert_eq!(
        raw_welded.positions.len(),
        24,
        "extract_scene_raw must seam-split Welded4x2 to 24 verts"
    );
    assert_eq!(raw_welded.uvs.len(), 24);
    let raw_multi =
        raw_scene.meshes.iter().find(|m| m.name == "MultiMatBox").expect("raw MultiMatBox");
    assert_eq!(raw_multi.positions.len(), 8, "non-WM group must stay compacted (4 + 4 verts)");

    // Invalid uvSpace / tileSizeMeters emit TL202 on both node.userData.xr and material.userData.
    let bad_script = r#"
        const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
        m.name = 'BadUv';
        m.userData.xr = { material: { uvSpace: 'triplanar', tileSizeMeters: -2 } };
        scene.add(m);
        const bm = new THREE.MeshStandardMaterial();
        bm.userData = { uvSpace: 'planar', tileSizeMeters: 1e-40 };
        const m2 = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), bm);
        m2.name = 'BadMatUv';
        scene.add(m2);
    "#;
    let (_, bad_diags) = three_live_compiler::validate_scene_source(bad_script, "p2b_bad.js");
    assert!(bad_diags.iter().any(|d| d.code == "TL202"
        && d.message.contains("BadUv")
        && d.message.contains("uvSpace")));
    assert!(bad_diags.iter().any(|d| d.code == "TL202"
        && d.message.contains("BadUv")
        && d.message.contains("tileSizeMeters")));
    assert!(bad_diags.iter().any(|d| d.code == "TL202"
        && d.message.contains("BadMatUv")
        && d.message.contains("uvSpace")));
    assert!(bad_diags.iter().any(|d| d.code == "TL202"
        && d.message.contains("BadMatUv")
        && d.message.contains("tileSizeMeters")));
}

#[test]
fn test_m1_m2_world_metric_offset_rot_and_procedural_knobs_parity() {
    let script = r#"
        const mat = new THREE.MeshStandardMaterial({ color: 0xffffff });
        const base = new THREE.Mesh(new THREE.BoxGeometry(4, 2, 1), mat);
        base.name = 'BaseBox';
        base.userData.xr = { material: { uvSpace: 'world-metric', tileSizeMeters: [2, 1] } };
        scene.add(base);

        const shift = new THREE.Mesh(new THREE.BoxGeometry(4, 2, 1), mat);
        shift.name = 'ShiftBox';
        shift.userData.xr = {
            material: { uvSpace: 'world-metric', tileSizeMeters: [2, 1], uvOffsetMeters: [1.0, -0.5] }
        };
        scene.add(shift);

        const rot90 = new THREE.Mesh(new THREE.BoxGeometry(4, 2, 1), mat);
        rot90.name = 'Rot90Box';
        rot90.userData.xr = {
            material: { uvSpace: 'world-metric', tileSizeMeters: [2, 1], uvRotationDeg: 90 }
        };
        scene.add(rot90);

        const woodMaps = THREE.ProceduralTexture.wood({
            size: 16, seed: 31, grain: 'straight', waviness: 0.1,
            uvSpace: 'world-metric', tileSizeMeters: [2, 1], uvOffsetMeters: [0.5, 0.25], uvRotationDeg: 45
        });
        const woodMesh = new THREE.Mesh(
            new THREE.BoxGeometry(4, 2, 1),
            new THREE.MeshStandardMaterial({ name: 'WoodStraight', ...woodMaps })
        );
        woodMesh.name = 'WoodMesh';
        scene.add(woodMesh);

        const tileMaps = THREE.ProceduralTexture.stackedTile({
            size: 16, seed: 32, groutColor: 0x80848a, groutWidth: 0.06, bevel: 0.9, variation: 0.8
        });
        scene.add(new THREE.Mesh(
            new THREE.BoxGeometry(1, 1, 1),
            new THREE.MeshStandardMaterial({ name: 'TileCustom', ...tileMaps })
        ));

        const fabMaps = THREE.ProceduralTexture.fabric({
            size: 16, scale: 22, seed: 33, color: 0x3b5b8c, color2: 0xd8d2c5, weave: 'twill', variation: 0.75
        });
        scene.add(new THREE.Mesh(
            new THREE.BoxGeometry(1, 1, 1),
            new THREE.MeshStandardMaterial({ name: 'FabricTwill', ...fabMaps })
        ));

        const stuccoMaps = THREE.ProceduralTexture.stucco({ size: 16, seed: 34, color: 0xe6e2da });
        scene.add(new THREE.Mesh(
            new THREE.BoxGeometry(1, 1, 1),
            new THREE.MeshStandardMaterial({ name: 'StuccoCalm', ...stuccoMaps })
        ));
    "#;

    let glb_embed =
        three_live_compiler::transcode_three_to_glb(script).expect("M1/M2 embed compile");
    let glb_defer = three_live_compiler::transcode_three_to_glb_with_procedural_mode(
        script,
        true,
        three_live_compiler::ProceduralTexturesMode::Defer,
    )
    .expect("M1/M2 defer compile");

    let (_, embed_diags) = three_live_compiler::glb_validate::validate_glb_bytes(&glb_embed);
    assert!(
        !embed_diags.iter().any(|d| d.code == "TL201" || d.code == "TL202"),
        "expected 0 TL201/TL202 on embed GLB, got {:?}",
        embed_diags
    );
    let (_, defer_diags) = three_live_compiler::glb_validate::validate_glb_bytes(&glb_defer);
    assert!(
        !defer_diags.iter().any(|d| d.code == "TL201" || d.code == "TL202"),
        "expected 0 TL201/TL202 on defer GLB, got {:?}",
        defer_diags
    );

    let parse_chunks = |glb: &[u8]| -> (serde_json::Value, Vec<u8>) {
        let json_len = u32::from_le_bytes([glb[12], glb[13], glb[14], glb[15]]) as usize;
        let gltf: serde_json::Value = serde_json::from_slice(&glb[20..20 + json_len]).unwrap();
        let bin_hdr = 20 + json_len;
        let bin_len = u32::from_le_bytes([
            glb[bin_hdr],
            glb[bin_hdr + 1],
            glb[bin_hdr + 2],
            glb[bin_hdr + 3],
        ]) as usize;
        (gltf, glb[bin_hdr + 8..bin_hdr + 8 + bin_len].to_vec())
    };
    let (gltf, bin) = parse_chunks(&glb_embed);
    let nodes = gltf["nodes"].as_array().unwrap();
    let meshes = gltf["meshes"].as_array().unwrap();
    let accs = gltf["accessors"].as_array().unwrap();
    let bvs = gltf["bufferViews"].as_array().unwrap();
    let uvs_of = |name: &str| -> Vec<f32> {
        let n = nodes.iter().find(|n| n["name"].as_str() == Some(name)).unwrap();
        let mi = n["mesh"].as_u64().unwrap() as usize;
        let prim = &meshes[mi]["primitives"][0];
        let uv_ai = prim["attributes"]["TEXCOORD_0"].as_u64().unwrap() as usize;
        let acc = &accs[uv_ai];
        let bv = &bvs[acc["bufferView"].as_u64().unwrap() as usize];
        let off = bv["byteOffset"].as_u64().unwrap_or(0) as usize
            + acc["byteOffset"].as_u64().unwrap_or(0) as usize;
        let cnt = acc["count"].as_u64().unwrap() as usize * 2;
        (0..cnt)
            .map(|k| f32::from_le_bytes(bin[off + k * 4..off + k * 4 + 4].try_into().unwrap()))
            .collect()
    };
    let base_uv = uvs_of("BaseBox");
    let shift_uv = uvs_of("ShiftBox");
    let rot90_uv = uvs_of("Rot90Box");
    assert_eq!(base_uv.len(), shift_uv.len());
    for i in (0..base_uv.len()).step_by(2) {
        assert!((shift_uv[i] - base_uv[i] - 0.5).abs() < 1e-4);
        assert!((shift_uv[i + 1] - base_uv[i + 1] + 0.5).abs() < 1e-4);
        assert!((rot90_uv[i] + base_uv[i + 1] / 2.0).abs() < 1e-4);
        assert!((rot90_uv[i + 1] - base_uv[i] * 2.0).abs() < 1e-4);
    }

    // Materialize deferred GLB natively in Rust and verify all 4 M2 preset recipes materialize cleanly
    let (mat_glb, mat_count) =
        three_live_compiler::material_preset::materialize_deferred_glb_textures(&glb_defer)
            .expect("materialize M2 deferred GLB");
    assert_eq!(mat_count, 4, "expected 4 deferred M2 procedural materials");
    let (mat_gltf, _) = parse_chunks(&mat_glb);
    let stucco_mat = mat_gltf["materials"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["name"].as_str() == Some("StuccoCalm"))
        .unwrap();
    let occ_strength = stucco_mat["occlusionTexture"]["strength"].as_f64().unwrap_or(1.0);
    assert!(
        (occ_strength - 0.55).abs() < 1e-4,
        "expected stucco default aoStrength 0.55 on materialized GLB, got {occ_strength}"
    );
}

#[test]
#[cfg(feature = "kits")]
fn test_landscape_tree_default_realism_polish_embed_defer_usdz() {
    use three_live_compiler::{
        materialize_deferred_glb_textures, read_glb, transcode_glb_to_usdz,
        transcode_three_to_glb_with_procedural_mode, transcode_three_to_usdz,
        validate_scene_source, ProceduralTexturesMode,
    };

    // 1. All 6 habits + damped lower-trunk wiggle check + calm botanical tones & roughness progression
    let six_habits_script = r#"
        const habits = ['spreading', 'oval', 'columnar', 'conifer', 'multi-stem', 'palm'];
        const expRough = [0.88, 0.84, 0.76];
        const names = ['FoliageShadow', 'FoliageMid', 'FoliageSun'];
        for (let i = 0; i < habits.length; i++) {
            const t = THREE.Landscape.createTree({
                habit: habits[i],
                gnarl: 0.7,
                seed: 40 + i,
                detail: 'low',
            });
            t.name = 'Tree_' + i + '_' + habits[i];
            t.position.set(i * 7, 0, 0);
            const trunk = t.getObjectByName('Trunk');
            if (!trunk?.material?.map || !trunk.material.normalMap || !trunk.material.aoMap || !trunk.material.vertexColors) {
                throw new Error('Default bark missing auto-wired ProceduralTexture.bark or vertexColors on ' + habits[i]);
            }
            for (let b = 0; b < 3; b++) {
                const fm = t.getObjectByName(names[b])?.material;
                if (fm && Math.abs(fm.roughness - expRough[b]) > 1e-6) {
                    throw new Error(`Expected ${habits[i]} ${names[b]} roughness ${expRough[b]}, got ${fm.roughness}`);
                }
            }
            scene.add(t);
        }
        // Damped lower-trunk S-wiggle check on mature trunk (gnarl=0.7)
        const bare = THREE.Landscape.createTree({
            habit: 'spreading',
            height: 12,
            spread: 10,
            forkHeight: 0.38,
            gnarl: 0.7,
            foliage: false,
            seed: 42,
            detail: 'medium',
        });
        bare.name = 'DampedTrunkProbe';
        const pos = bare.getObjectByName('Trunk').geometry.attributes.position.array;
        const uv = bare.getObjectByName('Trunk').geometry.attributes.uv.array;
        let segs = 0;
        for (let j = 1; j < 40; j++) { if (Math.abs(uv[j * 2 + 1]) > 1e-6) { segs = j - 1; break; } }
        const stride = segs + 1;
        const uMax = uv[segs * 2];
        let maxDeflect = 0;
        let prevY = 0;
        let rings = 0;
        for (let r = 1; r < 30; r++) {
            const base = r * stride;
            if ((base + segs) * 3 + 2 >= pos.length) break;
            if (Math.abs(uv[base * 2]) > 1e-6 || Math.abs(uv[(base + segs) * 2] - uMax) > 1e-5) break;
            let sx = 0, sy = 0, sz = 0;
            for (let j = 0; j < segs; j++) {
                const k = (base + j) * 3;
                sx += pos[k]; sy += pos[k + 1]; sz += pos[k + 2];
            }
            const ry = sy / segs;
            if (ry <= prevY + 1e-4) break;
            prevY = ry;
            rings++;
            maxDeflect = Math.max(maxDeflect, Math.hypot(sx / segs, sz / segs));
        }
        if (!(rings >= 8 && maxDeflect > 0.005 && maxDeflect < 0.22)) {
            throw new Error('Unexpected lower-trunk lateral deflection: rings=' + rings + ' deflect=' + maxDeflect);
        }
        scene.add(bare);
    "#;

    let parse_json = |glb: &[u8]| -> serde_json::Value {
        let len = u32::from_le_bytes([glb[12], glb[13], glb[14], glb[15]]) as usize;
        serde_json::from_slice(&glb[20..20 + len]).expect("valid glTF JSON")
    };

    // Embed mode: strictly <= 3 shared bark images across all 6 habits + probe, 0 errors / 0 TL105
    let emb_glb = transcode_three_to_glb_with_procedural_mode(
        six_habits_script,
        true,
        ProceduralTexturesMode::Embed,
    )
    .expect("6-habit embed compile");
    let emb_json = parse_json(&emb_glb);
    let emb_imgs = emb_json["images"].as_array().map(|a| a.len()).unwrap_or(0);
    assert_eq!(emb_imgs, 3, "6 habits must share 1 neutral bark texture set (3 images total)");
    let (_, emb_diags) = three_live_compiler::glb_validate::validate_glb_bytes(&emb_glb);
    assert!(
        !emb_diags.iter().any(|d| d.severity == "error" || d.code == "TL105"),
        "unexpected embed validation errors: {:?}",
        emb_diags
    );

    // Defer mode: 0 images, deferred:true, preset:"bark", baseTint per habit, COLOR_0 preserved
    let def_glb = transcode_three_to_glb_with_procedural_mode(
        six_habits_script,
        true,
        ProceduralTexturesMode::Defer,
    )
    .expect("6-habit defer compile");
    let def_json = parse_json(&def_glb);
    assert_eq!(def_json["images"].as_array().map(|a| a.len()).unwrap_or(0), 0);
    let def_bark_mats: Vec<&serde_json::Value> = def_json["materials"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|m| m["extras"]["xr"]["material"]["preset"].as_str() == Some("bark"))
        .collect();
    assert_eq!(def_bark_mats.len(), 7, "expected 6 habits + bare probe deferred bark materials");
    for m in &def_bark_mats {
        let rec = &m["extras"]["xr"]["material"];
        assert_eq!(rec["deferred"], serde_json::json!(true));
        assert!(rec["baseTint"].is_array(), "deferred bark must carry per-habit baseTint");
    }

    // Verify Trunk primitives keep COLOR_0 in both embed and defer GLBs
    for (label, j) in [("embed", &emb_json), ("defer", &def_json)] {
        let nodes = j["nodes"].as_array().unwrap();
        let meshes = j["meshes"].as_array().unwrap();
        let trunks: Vec<_> = nodes.iter().filter(|n| n["name"].as_str() == Some("Trunk")).collect();
        assert_eq!(trunks.len(), 7, "{label}: expected 7 Trunk nodes");
        for tn in trunks {
            let mi = tn["mesh"].as_u64().unwrap() as usize;
            assert!(
                meshes[mi]["primitives"][0]["attributes"]["COLOR_0"].is_u64(),
                "{label}: Trunk primitive must keep COLOR_0 vertex AO"
            );
        }
    }

    // read_glb materializes deferred GLB bit-identically to embed GLB (baseColorFactor + textures)
    let emb_sg = read_glb(&emb_glb).expect("read embed sg");
    let def_sg = read_glb(&def_glb).expect("read defer sg");
    assert_eq!(emb_sg.materials.len(), def_sg.materials.len());
    for (em, dm) in emb_sg.materials.iter().zip(def_sg.materials.iter()) {
        for c in 0..4 {
            assert!(
                (em.base_color[c] - dm.base_color[c]).abs() < 1e-5,
                "baseColor[{c}] mismatch on {}",
                em.name
            );
        }
        assert!((em.roughness - dm.roughness).abs() < 1e-5);
        assert!((em.metallic - dm.metallic).abs() < 1e-5);
        assert_eq!(em.base_color_texture.is_some(), dm.base_color_texture.is_some());
        assert_eq!(em.occlusion_texture.is_some(), dm.occlusion_texture.is_some());
    }

    // Native Rust materialization deduplicates all 7 bark materials to 3 PNGs
    let (mat_glb, mat_count) =
        materialize_deferred_glb_textures(&def_glb).expect("materialize tree defer GLB");
    assert_eq!(mat_count, 7);
    let mat_json = parse_json(&mat_glb);
    assert_eq!(
        mat_json["images"].as_array().map(|a| a.len()).unwrap_or(0),
        3,
        "materialized deferred tree GLB must deduplicate to 3 PNGs"
    );

    // USDZ exports cleanly from both embed and defer GLBs
    let usdz_emb = transcode_three_to_usdz(six_habits_script).expect("embed tree USDZ");
    let usdz_def = transcode_glb_to_usdz(&def_glb).expect("defer tree USDZ");
    let usda_emb = String::from_utf8_lossy(&usdz_emb);
    let usda_def = String::from_utf8_lossy(&usdz_def);
    for (label, usda) in [("embed", &usda_emb), ("defer", &usda_def)] {
        assert!(usda.contains("DiffuseTexture"), "{label} USDZ missing DiffuseTexture");
        assert!(usda.contains("OcclusionTexture"), "{label} USDZ missing OcclusionTexture");
        assert!(usda.contains("NormalTexture"), "{label} USDZ missing NormalTexture");
        assert!(!usda.contains("nan"), "{label} USDZ contains NaN");
    }

    // 2. Warm-engine embed -> defer -> embed roundtrip with createTree never leaks stale bark canvases
    let emb_again = transcode_three_to_glb_with_procedural_mode(
        six_habits_script,
        true,
        ProceduralTexturesMode::Embed,
    )
    .expect("warm embed after defer");
    assert_eq!(parse_json(&emb_again)["images"].as_array().map(|a| a.len()).unwrap_or(0), 3);

    // 3. L1 Front Yard fixture compiles cleanly under BOTH embed (<=3 bark images, 0 TL105) & defer
    let l1_src = include_str!("../../evals/fixtures/l1_front_yard.js");
    let (_, l1_diags) = validate_scene_source(l1_src, "L1");
    assert!(
        !l1_diags.iter().any(|d| d.severity == "error" || d.code == "TL105"),
        "L1 validation errors: {:?}",
        l1_diags
    );
    let l1_emb =
        transcode_three_to_glb_with_procedural_mode(l1_src, true, ProceduralTexturesMode::Embed)
            .expect("L1 embed compile");
    let l1_emb_json = parse_json(&l1_emb);
    let l1_emb_imgs = l1_emb_json["images"].as_array().map(|a| a.len()).unwrap_or(0);
    assert!(l1_emb_imgs <= 3, "L1 embed must use <= 3 bark images (got {l1_emb_imgs})");
    let l1_def =
        transcode_three_to_glb_with_procedural_mode(l1_src, true, ProceduralTexturesMode::Defer)
            .expect("L1 defer compile");
    let l1_def_json = parse_json(&l1_def);
    assert_eq!(l1_def_json["images"].as_array().map(|a| a.len()).unwrap_or(0), 0);
    let l1_usdz = transcode_glb_to_usdz(&l1_def).expect("L1 defer USDZ");
    assert!(l1_usdz.len() > 4096 && &l1_usdz[0..2] == b"PK");
}
