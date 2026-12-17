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

//! End-to-end Boa compilation + static-batching (`BatchStaticMode::Merge`) regression test
//! verifying `userData.noOcclusion`, `userData.xr.noOcclusion`, and ancestor group inheritance
//! stay separated from occluding geometry and survive `Batch_*` emission cleanly.

use serde_json::Value;
use three_live_compiler::{
    batch_static_glb, compress_glb, validate_glb_bytes, BatchStaticMode, GlbCompression,
    ThreeEngine,
};

fn parse_glb_json(glb: &[u8]) -> Value {
    assert!(glb.len() >= 20 && &glb[0..4] == b"glTF");
    let json_len = u32::from_le_bytes(glb[12..16].try_into().unwrap()) as usize;
    assert_eq!(&glb[16..20], b"JSON");
    serde_json::from_slice(&glb[20..20 + json_len]).unwrap()
}

#[test]
fn boa_compiled_no_occlusion_direct_xr_and_inherited_survive_static_batching() {
    let script = r#"
      const mat = new THREE.MeshStandardMaterial({ color: 0x809080, roughness: 0.7 });

      // Two occluding wall panels.
      const w0 = new THREE.Mesh(new THREE.BoxGeometry(1, 2, 0.2), mat);
      w0.position.set(0, 1, 0);
      scene.add(w0);
      const w1 = new THREE.Mesh(new THREE.BoxGeometry(1, 2, 0.2), mat);
      w1.position.set(1.1, 1, 0);
      scene.add(w1);

      // Direct userData.noOcclusion = true + userData.xr.noOcclusion = true.
      const n0 = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.6, 0.6), mat);
      n0.position.set(0.2, 1, 0.4);
      n0.userData.noOcclusion = true;
      scene.add(n0);
      const n1 = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.6, 0.6), mat);
      n1.position.set(0.9, 1, 0.4);
      n1.userData.xr = { noOcclusion: true };
      scene.add(n1);

      // Parent group carrying layer + noOcclusion = true with two inherited leaves + two explicit-false trunks.
      const grp = new THREE.Group();
      grp.name = 'Foliage';
      grp.userData.layer = 'Foliage';
      grp.userData.noOcclusion = true;
      const f0 = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.4, 0.4), mat);
      f0.position.set(0.1, 2.2, 0.2);
      const f1 = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.4, 0.4), mat);
      f1.position.set(0.6, 2.2, 0.2);
      const t0 = new THREE.Mesh(new THREE.BoxGeometry(0.3, 1.5, 0.3), mat);
      t0.position.set(0.1, 0.75, 0.2);
      t0.userData.noOcclusion = false;
      const t1 = new THREE.Mesh(new THREE.BoxGeometry(0.3, 1.5, 0.3), mat);
      t1.position.set(0.6, 0.75, 0.2);
      t1.userData.xr = { noOcclusion: false };
      grp.add(f0, f1, t0, t1);
      scene.add(grp);
    "#;

    let mut engine = ThreeEngine::new().expect("Boa engine init");
    let raw_glb = engine.compile_glb(script).expect("compile script to GLB");
    let (batched, stats) =
        batch_static_glb(&raw_glb, BatchStaticMode::Merge).expect("batch_static_glb merge");

    // 4 batches: default occluding (w0+w1), default noOcclusion (n0+n1),
    // Foliage inherited noOcclusion (f0+f1), Foliage explicit-false override (t0+t1).
    assert_eq!(stats.output_batches, 4, "stats={stats:?}");
    assert_eq!(stats.merged_primitives, 8, "stats={stats:?}");

    let gj = parse_glb_json(&batched);
    let nodes = gj["nodes"].as_array().unwrap();
    let batches: Vec<&Value> = nodes
        .iter()
        .filter(|n| n.get("name").and_then(Value::as_str).is_some_and(|s| s.starts_with("Batch_")))
        .collect();
    assert_eq!(batches.len(), 4);

    let no_occ_count = batches
        .iter()
        .filter(|n| {
            n["extras"]["noOcclusion"].as_bool() == Some(true)
                && n["extras"]["xr"]["noOcclusion"].as_bool() == Some(true)
        })
        .count();
    let occ_count = batches
        .iter()
        .filter(|n| {
            n["extras"]["noOcclusion"].is_null() && n["extras"]["xr"]["noOcclusion"].is_null()
        })
        .count();
    assert_eq!(no_occ_count, 2, "expected 2 noOcclusion batches (default + Foliage)");
    assert_eq!(occ_count, 2, "expected 2 occluding batches (default + Foliage override)");

    // Quantization + validation pass with zero TL201 warnings on noOcclusion.
    let quantized = compress_glb(&batched, GlbCompression::Quantize).expect("quantize batched GLB");
    let (_sg, diags) = validate_glb_bytes(&quantized);
    assert!(!diags.iter().any(|d| d.code == "TL201"), "unexpected TL201 diagnostics: {diags:?}");
}
