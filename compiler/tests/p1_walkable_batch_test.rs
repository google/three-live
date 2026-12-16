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

//! PR C (P1) regression test: verify `mesh_batch` separates `extras.walkable: true`,
//! `extras.xr.navigable: "walkable"` (and `ANDROID_xr_scenecore.navigable`),
//! `navigable: "blocked"`, and untagged furniture into distinct batches and emits
//! consistent `extras.walkable` / `extras.xr.navigable` on `Batch_*` output nodes.

#![cfg(feature = "boa")]

use serde_json::{json, Value};
use three_live_compiler::mesh_batch::{batch_static_glb, BatchStaticMode};

fn build_glb(json_val: &Value, bin: &[u8]) -> Vec<u8> {
    let mut json_bytes = serde_json::to_vec(json_val).expect("serialize gltf json");
    while json_bytes.len() % 4 != 0 {
        json_bytes.push(b' ');
    }
    let mut bin_bytes = bin.to_vec();
    while bin_bytes.len() % 4 != 0 {
        bin_bytes.push(0);
    }
    let total_len = 12 + 8 + json_bytes.len() + 8 + bin_bytes.len();
    let mut out = Vec::with_capacity(total_len);
    out.extend_from_slice(&0x4654_6C67u32.to_le_bytes()); // "glTF"
    out.extend_from_slice(&2u32.to_le_bytes());
    out.extend_from_slice(&(total_len as u32).to_le_bytes());
    out.extend_from_slice(&(json_bytes.len() as u32).to_le_bytes());
    out.extend_from_slice(&0x4E4F_534Au32.to_le_bytes()); // "JSON"
    out.extend_from_slice(&json_bytes);
    out.extend_from_slice(&(bin_bytes.len() as u32).to_le_bytes());
    out.extend_from_slice(&0x004E_4942u32.to_le_bytes()); // "BIN\0"
    out.extend_from_slice(&bin_bytes);
    out
}

fn parse_glb_json(glb: &[u8]) -> Value {
    assert!(glb.len() >= 20, "glb too short");
    let json_len = u32::from_le_bytes(glb[12..16].try_into().unwrap()) as usize;
    assert_eq!(&glb[16..20], b"JSON");
    serde_json::from_slice(&glb[20..20 + json_len]).expect("parse output gltf json")
}

#[test]
fn test_p1_walkable_navigable_blocked_and_untagged_batches_stay_separated() {
    // Shared unit triangle (y = 0, upward +Y normal) used by every node with the same material.
    let positions: [f32; 9] = [0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0];
    let normals: [f32; 9] = [0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0];
    let mut bin = Vec::with_capacity(72);
    for f in positions {
        bin.extend_from_slice(&f.to_le_bytes());
    }
    for f in normals {
        bin.extend_from_slice(&f.to_le_bytes());
    }

    let gltf = json!({
        "asset": { "version": "2.0" },
        "scene": 0,
        "scenes": [{ "nodes": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] }],
        "materials": [{ "name": "SharedMat", "alphaMode": "OPAQUE" }],
        "buffers": [{ "byteLength": bin.len() }],
        "bufferViews": [
            { "buffer": 0, "byteOffset": 0, "byteLength": 36, "target": 34962 },
            { "buffer": 0, "byteOffset": 36, "byteLength": 36, "target": 34962 }
        ],
        "accessors": [
            {
                "bufferView": 0,
                "componentType": 5126,
                "count": 3,
                "type": "VEC3",
                "min": [0.0, 0.0, 0.0],
                "max": [1.0, 0.0, 1.0]
            },
            {
                "bufferView": 1,
                "componentType": 5126,
                "count": 3,
                "type": "VEC3"
            }
        ],
        "meshes": [{
            "primitives": [{
                "attributes": { "POSITION": 0, "NORMAL": 1 },
                "material": 0
            }]
        }],
        "nodes": [
            // Batch A: top-level extras.walkable: true (2 nodes)
            { "mesh": 0, "translation": [0.0, 0.0, 0.0], "extras": { "walkable": true } },
            { "mesh": 0, "translation": [2.0, 0.0, 0.0], "extras": { "walkable": true } },
            // Batch B: canonical navigable: "walkable" across xr.navigable, bool true, and ANDROID_xr_scenecore
            { "mesh": 0, "translation": [4.0, 0.0, 0.0], "extras": { "xr": { "navigable": "walkable" } } },
            { "mesh": 0, "translation": [6.0, 0.0, 0.0], "extras": { "xr": { "navigable": true } } },
            {
                "mesh": 0,
                "translation": [8.0, 0.0, 0.0],
                "extensions": { "ANDROID_xr_scenecore": { "navigable": { "mode": "walkable" } } }
            },
            // Batch C: canonical navigable: "blocked" across string and boolean false
            { "mesh": 0, "translation": [10.0, 0.0, 0.0], "extras": { "xr": { "navigable": "blocked" } } },
            { "mesh": 0, "translation": [12.0, 0.0, 0.0], "extras": { "xr": { "navigable": false } } },
            // Batch D: untagged furniture (desk + table)
            { "mesh": 0, "translation": [14.0, 0.75, 0.0] },
            { "mesh": 0, "translation": [16.0, 0.75, 0.0] },
            // Excluded: conflicting navigable between extras.xr and ANDROID_xr_scenecore
            {
                "name": "ConflictingSurface",
                "mesh": 0,
                "translation": [18.0, 0.0, 0.0],
                "extras": { "xr": { "navigable": "walkable" } },
                "extensions": { "ANDROID_xr_scenecore": { "navigable": { "mode": "blocked" } } }
            }
        ]
    });

    let glb = build_glb(&gltf, &bin);
    let (batched_glb, stats) =
        batch_static_glb(&glb, BatchStaticMode::Merge).expect("batch_static_glb");

    assert_eq!(
        stats.output_batches, 4,
        "walkable, xr.navigable=walkable, navigable=blocked, and untagged furniture must stay in 4 distinct batches"
    );
    assert_eq!(stats.merged_primitives, 9);
    assert_eq!(stats.excluded_nodes, 1);

    let out = parse_glb_json(&batched_glb);
    let nodes = out["nodes"].as_array().expect("nodes array");

    // Conflicting node (index 9) must remain untouched with its mesh attached.
    assert!(nodes[9].get("mesh").is_some(), "conflicting navigable node must stay excluded");

    let batch_nodes: Vec<&Value> = nodes
        .iter()
        .filter(|n| n.get("name").and_then(Value::as_str).is_some_and(|s| s.starts_with("Batch_")))
        .collect();
    assert_eq!(batch_nodes.len(), 4);

    // 1. extras.walkable: true batch emits both top-level extras.walkable and extras.xr.walkable.
    let walkable_flag_batch = batch_nodes
        .iter()
        .find(|n| n["extras"]["walkable"] == json!(true))
        .expect("expected extras.walkable=true batch");
    assert_eq!(walkable_flag_batch["extras"]["xr"]["walkable"], json!(true));
    assert!(walkable_flag_batch["extras"]["xr"].get("navigable").is_none());

    // 2. xr.navigable: "walkable" + ANDROID_xr_scenecore batch emits canonical extras.xr.navigable = "walkable".
    let nav_walkable_batch = batch_nodes
        .iter()
        .find(|n| n["extras"]["xr"]["navigable"] == json!("walkable"))
        .expect("expected extras.xr.navigable='walkable' batch");
    assert!(nav_walkable_batch["extras"].get("walkable").is_none());

    // 3. navigable: "blocked" / false batch emits canonical extras.xr.navigable = "blocked".
    let nav_blocked_batch = batch_nodes
        .iter()
        .find(|n| n["extras"]["xr"]["navigable"] == json!("blocked"))
        .expect("expected extras.xr.navigable='blocked' batch");
    assert!(nav_blocked_batch["extras"].get("walkable").is_none());

    // 4. Untagged furniture batch carries NO walkable or navigable flags (must never inherit floor tags!).
    let untagged_batch = batch_nodes
        .iter()
        .find(|n| {
            n.get("extras").is_none()
                || (n["extras"].get("walkable").is_none()
                    && n["extras"]["xr"].get("walkable").is_none()
                    && n["extras"]["xr"].get("navigable").is_none())
        })
        .expect("expected untagged furniture batch");
    assert!(untagged_batch["extras"].get("walkable").is_none());
    assert!(untagged_batch["extras"]["xr"].get("navigable").is_none());
}

#[test]
fn test_p1_walkable_navigable_cross_key_conflict_and_parent_override() {
    let positions: [f32; 9] = [0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0];
    let normals: [f32; 9] = [0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0];
    let mut bin = Vec::with_capacity(72);
    for f in positions {
        bin.extend_from_slice(&f.to_le_bytes());
    }
    for f in normals {
        bin.extend_from_slice(&f.to_le_bytes());
    }

    let gltf = json!({
        "asset": { "version": "2.0" },
        "scene": 0,
        "scenes": [{ "nodes": [0, 3] }],
        "materials": [{ "name": "SharedMat", "alphaMode": "OPAQUE" }],
        "buffers": [{ "byteLength": bin.len() }],
        "bufferViews": [
            { "buffer": 0, "byteOffset": 0, "byteLength": 36, "target": 34962 },
            { "buffer": 0, "byteOffset": 36, "byteLength": 36, "target": 34962 }
        ],
        "accessors": [
            {
                "bufferView": 0,
                "componentType": 5126,
                "count": 3,
                "type": "VEC3",
                "min": [0.0, 0.0, 0.0],
                "max": [1.0, 0.0, 1.0]
            },
            {
                "bufferView": 1,
                "componentType": 5126,
                "count": 3,
                "type": "VEC3"
            }
        ],
        "meshes": [{
            "primitives": [{
                "attributes": { "POSITION": 0, "NORMAL": 1 },
                "material": 0
            }]
        }],
        "nodes": [
            // Parent sets walkable: true, two children override with xr.navigable: "blocked" ->
            // must clear stale inherited walkable: true and emit ONLY xr.navigable: "blocked"!
            { "extras": { "walkable": true }, "children": [1, 2] },
            { "mesh": 0, "translation": [0.0, 0.0, 0.0], "extras": { "xr": { "navigable": "blocked" } } },
            { "mesh": 0, "translation": [2.0, 0.0, 0.0], "extras": { "xr": { "navigable": "blocked" } } },
            // Same-node cross-key contradiction (walkable: false + xr.navigable: "walkable") -> EXCLUDED!
            {
                "name": "CrossKeyConflict",
                "mesh": 0,
                "translation": [4.0, 0.0, 0.0],
                "extras": { "walkable": false, "xr": { "navigable": "walkable" } }
            }
        ]
    });

    let glb = build_glb(&gltf, &bin);
    let (batched_glb, stats) =
        batch_static_glb(&glb, BatchStaticMode::Merge).expect("batch_static_glb");

    assert_eq!(stats.output_batches, 1);
    assert_eq!(stats.merged_primitives, 2);
    assert_eq!(stats.excluded_nodes, 1);

    let out = parse_glb_json(&batched_glb);
    let nodes = out["nodes"].as_array().expect("nodes array");
    // Node 3 (same-node cross-key conflict) must remain unmerged.
    assert!(
        nodes[3].get("mesh").is_some(),
        "same-node walkable/navigable conflict must be excluded"
    );

    let batch = nodes
        .iter()
        .find(|n| n.get("name").and_then(Value::as_str).is_some_and(|s| s.starts_with("Batch_")))
        .expect("expected blocked child override batch");
    assert_eq!(batch["extras"]["xr"]["navigable"], json!("blocked"));
    assert!(
        batch["extras"].get("walkable").is_none(),
        "child xr.navigable='blocked' override must clear inherited extras.walkable=true, got {:?}",
        batch["extras"]
    );
    assert!(
        batch["extras"]["xr"].get("walkable").is_none(),
        "child xr.navigable='blocked' override must clear inherited extras.xr.walkable=true, got {:?}",
        batch["extras"]
    );
}
