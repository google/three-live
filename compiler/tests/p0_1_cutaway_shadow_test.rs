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

//! Integration tests for PR A (P0.1 — Cutaway / Glass / `extras.shadow.cast: false`
//! shadow preservation under `--batch-static=merge`).

use serde_json::{json, Value};
use three_live_compiler::mesh_batch::{batch_static_glb, BatchStaticMode};

fn pack_glb(gltf: &Value, bin: &[u8]) -> Vec<u8> {
    let mut jb = serde_json::to_vec(gltf).expect("serialize gltf json");
    while jb.len() % 4 != 0 {
        jb.push(b' ');
    }
    let bpad = (4 - (bin.len() % 4)) % 4;
    let blen = bin.len() + bpad;
    let has_bin = !bin.is_empty();
    let total = 20 + jb.len() + if has_bin { 8 + blen } else { 0 };
    let mut out = Vec::with_capacity(total);
    out.extend_from_slice(b"glTF");
    out.extend_from_slice(&2u32.to_le_bytes());
    out.extend_from_slice(&(total as u32).to_le_bytes());
    out.extend_from_slice(&(jb.len() as u32).to_le_bytes());
    out.extend_from_slice(b"JSON");
    out.extend_from_slice(&jb);
    if has_bin {
        out.extend_from_slice(&(blen as u32).to_le_bytes());
        out.extend_from_slice(b"BIN\0");
        out.extend_from_slice(bin);
        out.resize(out.len() + bpad, 0);
    }
    out
}

fn unpack_glb_json(glb: &[u8]) -> Value {
    assert!(glb.len() >= 20 && &glb[0..4] == b"glTF", "valid glb magic");
    let jlen = u32::from_le_bytes(glb[12..16].try_into().unwrap()) as usize;
    assert_eq!(&glb[16..20], b"JSON", "first chunk must be JSON");
    serde_json::from_slice(&glb[20..20 + jlen]).expect("parse glb json")
}

fn unit_triangle_bin() -> Vec<u8> {
    let verts: [f32; 9] = [0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0];
    let normals: [f32; 9] = [0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0];
    let mut bin = Vec::with_capacity(72);
    for f in verts {
        bin.extend_from_slice(&f.to_le_bytes());
    }
    for f in normals {
        bin.extend_from_slice(&f.to_le_bytes());
    }
    bin
}

fn base_gltf(nodes: Value, materials: Value) -> Value {
    let root_indices: Vec<usize> = (0..nodes.as_array().unwrap().len()).collect();
    json!({
        "asset": { "version": "2.0" },
        "scene": 0,
        "scenes": [{ "nodes": root_indices }],
        "nodes": nodes,
        "meshes": [
            {
                "name": "TriMesh",
                "primitives": [{
                    "attributes": { "POSITION": 0, "NORMAL": 1 },
                    "material": 0
                }]
            }
        ],
        "materials": materials,
        "accessors": [
            {
                "bufferView": 0,
                "componentType": 5126,
                "count": 3,
                "type": "VEC3",
                "min": [0.0, 0.0, 0.0],
                "max": [1.0, 1.0, 0.0]
            },
            {
                "bufferView": 1,
                "componentType": 5126,
                "count": 3,
                "type": "VEC3"
            }
        ],
        "bufferViews": [
            { "buffer": 0, "byteOffset": 0, "byteLength": 36 },
            { "buffer": 0, "byteOffset": 36, "byteLength": 36 }
        ],
        "buffers": [{ "byteLength": 72 }]
    })
}

#[test]
fn test_shadow_cast_false_batches_separately_and_preserves_extras_under_merge() {
    let bin = unit_triangle_bin();
    let gltf = base_gltf(
        json!([
            { "name": "NoCastA", "mesh": 0, "translation": [0.0, 0.0, 0.0], "extras": { "shadow": { "cast": false, "receive": true } } },
            { "name": "NoCastB", "mesh": 0, "translation": [2.0, 0.0, 0.0], "extras": { "shadow": { "cast": false, "receive": true } } },
            { "name": "CastTrueA", "mesh": 0, "translation": [4.0, 0.0, 0.0], "extras": { "shadow": { "cast": true, "receive": true } } },
            { "name": "CastTrueB", "mesh": 0, "translation": [6.0, 0.0, 0.0], "extras": { "shadow": { "cast": true, "receive": true } } },
            { "name": "DefaultA", "mesh": 0, "translation": [8.0, 0.0, 0.0] },
            { "name": "DefaultB", "mesh": 0, "translation": [10.0, 0.0, 0.0] }
        ]),
        json!([{ "name": "SharedMat", "pbrMetallicRoughness": { "baseColorFactor": [0.8, 0.8, 0.8, 1.0] } }]),
    );
    let raw = pack_glb(&gltf, &bin);
    let (batched, stats) =
        batch_static_glb(&raw, BatchStaticMode::Merge).expect("batch_static_glb");

    assert_eq!(
        stats.output_batches, 3,
        "cast:false, cast:true, and unset must stay in 3 distinct batches"
    );
    assert_eq!(
        stats.merged_primitives, 6,
        "all 6 static meshes should merge into their respective 3 batches"
    );

    let out = unpack_glb_json(&batched);
    let nodes = out["nodes"].as_array().expect("nodes array");
    let batch_nodes: Vec<&Value> = nodes
        .iter()
        .filter(|n| n["name"].as_str().is_some_and(|s| s.starts_with("Batch_")))
        .collect();
    assert_eq!(batch_nodes.len(), 3, "expected 3 Batch_* output nodes");

    let no_cast_batches: Vec<&&Value> = batch_nodes
        .iter()
        .filter(|n| n["extras"]["shadow"]["cast"] == Value::Bool(false))
        .collect();
    let cast_true_batches: Vec<&&Value> =
        batch_nodes.iter().filter(|n| n["extras"]["shadow"]["cast"] == Value::Bool(true)).collect();
    let unset_batches: Vec<&&Value> = batch_nodes
        .iter()
        .filter(|n| n.get("extras").and_then(|e| e.get("shadow")).is_none())
        .collect();

    assert_eq!(
        no_cast_batches.len(),
        1,
        "exactly one Batch_* node must preserve extras.shadow.cast == false"
    );
    assert_eq!(
        no_cast_batches[0]["extras"]["shadow"]["receive"],
        Value::Bool(true),
        "extras.shadow.receive must also be preserved"
    );
    assert_eq!(
        cast_true_batches.len(),
        1,
        "exactly one Batch_* node must preserve extras.shadow.cast == true"
    );
    assert_eq!(unset_batches.len(), 1, "exactly one Batch_* node must keep shadow unset");
}

#[test]
fn test_cast_shadow_aliases_and_cutaway_nodes_preserved_under_merge() {
    let bin = unit_triangle_bin();
    let gltf = base_gltf(
        json!([
            { "name": "FlatFalseA", "mesh": 0, "translation": [0.0, 0.0, 0.0], "extras": { "castShadow": false } },
            { "name": "XrFalseB", "mesh": 0, "translation": [2.0, 0.0, 0.0], "extras": { "xr": { "castShadow": false } } },
            { "name": "UnsetA", "mesh": 0, "translation": [4.0, 0.0, 0.0] },
            { "name": "UnsetB", "mesh": 0, "translation": [6.0, 0.0, 0.0] },
            {
                "name": "CutawayRoof",
                "mesh": 0,
                "translation": [0.0, 3.0, 0.0],
                "extras": {
                    "shadow": { "cast": false },
                    "xr": { "cutaway": { "normal": [0.0, 1.0, 0.0], "castShadow": false } }
                }
            }
        ]),
        json!([{ "name": "SharedMat", "pbrMetallicRoughness": { "baseColorFactor": [0.8, 0.8, 0.8, 1.0] } }]),
    );
    let raw = pack_glb(&gltf, &bin);
    let (batched, stats) =
        batch_static_glb(&raw, BatchStaticMode::Merge).expect("batch_static_glb");

    assert_eq!(stats.output_batches, 2, "flat/xr castShadow:false batch + unset batch");
    let out = unpack_glb_json(&batched);
    let nodes = out["nodes"].as_array().expect("nodes array");

    let no_cast_batch = nodes
        .iter()
        .find(|n| {
            n["name"].as_str().is_some_and(|s| s.starts_with("Batch_"))
                && n["extras"]["shadow"]["cast"] == Value::Bool(false)
        })
        .expect("Batch_* node with extras.shadow.cast == false for castShadow aliases");
    assert_eq!(no_cast_batch["extras"]["shadow"]["cast"], Value::Bool(false));

    let cutaway = nodes
        .iter()
        .find(|n| n["name"].as_str() == Some("CutawayRoof"))
        .expect("CutawayRoof must remain unbatched to preserve cutaway trait");
    assert_eq!(cutaway["extras"]["shadow"]["cast"], Value::Bool(false));
    assert_eq!(cutaway["extras"]["xr"]["cutaway"]["castShadow"], Value::Bool(false));
}

#[test]
fn test_xr_shadow_object_and_parent_child_shadow_inheritance_under_merge() {
    let bin = unit_triangle_bin();
    let gltf = json!({
        "asset": { "version": "2.0" },
        "scene": 0,
        "scenes": [{ "nodes": [0, 5, 6, 7, 8] }],
        "nodes": [
            {
                "name": "NoCastParent",
                "children": [1, 2, 3, 4],
                "extras": { "xr": { "shadow": { "cast": false, "receive": true } } }
            },
            { "name": "InheritedChildA", "mesh": 0, "translation": [0.0, 0.0, 0.0] },
            { "name": "InheritedChildB", "mesh": 0, "translation": [1.0, 0.0, 0.0] },
            { "name": "OverrideChildA", "mesh": 0, "translation": [2.0, 0.0, 0.0], "extras": { "shadow": { "cast": true } } },
            { "name": "OverrideChildB", "mesh": 0, "translation": [3.0, 0.0, 0.0], "extras": { "shadow": { "cast": true } } },
            { "name": "XrShadowObjA", "mesh": 0, "translation": [4.0, 0.0, 0.0], "extras": { "xr": { "shadow": { "cast": false, "receive": true } } } },
            { "name": "XrShadowObjB", "mesh": 0, "translation": [5.0, 0.0, 0.0], "extras": { "xr": { "shadow": { "cast": false, "receive": true } } } },
            { "name": "UnsetA", "mesh": 0, "translation": [8.0, 0.0, 0.0] },
            { "name": "UnsetB", "mesh": 0, "translation": [10.0, 0.0, 0.0] }
        ],
        "meshes": [
            {
                "name": "TriMesh",
                "primitives": [{
                    "attributes": { "POSITION": 0, "NORMAL": 1 },
                    "material": 0
                }]
            }
        ],
        "materials": [
            { "name": "SharedMat", "pbrMetallicRoughness": { "baseColorFactor": [0.8, 0.8, 0.8, 1.0] } }
        ],
        "accessors": [
            {
                "bufferView": 0,
                "componentType": 5126,
                "count": 3,
                "type": "VEC3",
                "min": [0.0, 0.0, 0.0],
                "max": [1.0, 1.0, 0.0]
            },
            {
                "bufferView": 1,
                "componentType": 5126,
                "count": 3,
                "type": "VEC3"
            }
        ],
        "bufferViews": [
            { "buffer": 0, "byteOffset": 0, "byteLength": 36 },
            { "buffer": 0, "byteOffset": 36, "byteLength": 36 }
        ],
        "buffers": [{ "byteLength": 72 }]
    });
    let raw = pack_glb(&gltf, &bin);
    let (batched, stats) =
        batch_static_glb(&raw, BatchStaticMode::Merge).expect("batch_static_glb");

    assert_eq!(
        stats.output_batches, 4,
        "inherited-false, override-true, root xr.shadow.cast:false, and unset must emit 4 batches"
    );
    assert_eq!(stats.merged_primitives, 8, "all 8 mesh primitives must merge into their 4 batches");

    let out = unpack_glb_json(&batched);
    let nodes = out["nodes"].as_array().expect("nodes array");
    let batch_nodes: Vec<&Value> = nodes
        .iter()
        .filter(|n| n["name"].as_str().is_some_and(|s| s.starts_with("Batch_")))
        .collect();
    assert_eq!(batch_nodes.len(), 4);

    let no_cast_batches: Vec<&&Value> = batch_nodes
        .iter()
        .filter(|n| n["extras"]["shadow"]["cast"] == Value::Bool(false))
        .collect();
    assert_eq!(
        no_cast_batches.len(),
        2,
        "both inherited-false (NoCastParent layer) and root extras.xr.shadow.cast:false batches must preserve cast == false"
    );
    for b in &no_cast_batches {
        assert_eq!(b["extras"]["shadow"]["receive"], Value::Bool(true));
    }

    let cast_true = batch_nodes
        .iter()
        .find(|n| n["extras"]["shadow"]["cast"] == Value::Bool(true))
        .expect("Batch_* preserving child explicit cast == true override");
    assert_eq!(cast_true["extras"]["shadow"]["receive"], Value::Bool(true));

    let unset_count = batch_nodes
        .iter()
        .filter(|n| n.get("extras").and_then(|e| e.get("shadow")).is_none())
        .count();
    assert_eq!(unset_count, 1);
}
