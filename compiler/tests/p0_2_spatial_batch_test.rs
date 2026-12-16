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

//! P0.2 integration tests for deterministic spatial proximity clustering in
//! `compiler/src/mesh_batch.rs`:
//! 1. Distant tabletop ceramic bowls across rooms remain separate (never merged into
//!    a giant house-spanning AABB).
//! 2. Nearby dining chairs around one table still merge into a single batch.
//! 3. Contiguous / adjoining room wall panels & fence boards still merge cleanly into
//!    one batch per compatible bucket (no arbitrary fragmentation).
//! 4. Two distant clusters of 2 chairs each emit 2 separate tight batches (`Batch_*_0`,
//!    `Batch_*_1`) regardless of input node ordering.
//! 5. Scale-ratio & quantization guards: large walls do not suck in distant small props,
//!    detached buildings across a yard stay separate, and `KHR_mesh_quantization` inputs
//!    cluster identically after de-normalization.

use serde_json::{json, Value};
use three_live_compiler::{
    batch_static_glb, compress_glb, compute_node_world_aabbs, compute_node_world_matrices,
    read_glb, BatchStaticMode, GlbCompression,
};

struct GlbFixture {
    bin: Vec<u8>,
    bvs: Vec<Value>,
    accs: Vec<Value>,
    materials: Vec<Value>,
    meshes: Vec<Value>,
    nodes: Vec<Value>,
}

impl GlbFixture {
    fn new() -> Self {
        Self {
            bin: Vec::new(),
            bvs: Vec::new(),
            accs: Vec::new(),
            materials: Vec::new(),
            meshes: Vec::new(),
            nodes: Vec::new(),
        }
    }

    fn push_aligned(&mut self, bytes: &[u8]) -> usize {
        while self.bin.len() % 4 != 0 {
            self.bin.push(0);
        }
        let off = self.bin.len();
        self.bin.extend_from_slice(bytes);
        off
    }

    fn add_material(&mut self, name: &str) -> usize {
        let i = self.materials.len();
        self.materials.push(json!({
            "name": name,
            "alphaMode": "OPAQUE",
            "pbrMetallicRoughness": { "baseColorFactor": [0.85, 0.82, 0.78, 1.0] }
        }));
        i
    }

    /// Adds a subdivided box mesh centered at the origin with dimensions `(sx, sy, sz)` and
    /// `6 * segs * segs * 2` triangles (e.g. `segs = 1` -> 12 tris, `segs = 15` -> 2,700 tris).
    fn add_box_mesh(&mut self, sx: f32, sy: f32, sz: f32, segs: usize, mat: usize) -> usize {
        let mut pos: Vec<f32> = Vec::new();
        let mut nrm: Vec<f32> = Vec::new();
        let mut idx: Vec<u32> = Vec::new();

        let hx = sx * 0.5;
        let hy = sy * 0.5;
        let hz = sz * 0.5;
        let faces: [([f32; 3], [f32; 3], [f32; 3], [f32; 3]); 6] = [
            ([0.0, 0.0, hz], [sx, 0.0, 0.0], [0.0, sy, 0.0], [0.0, 0.0, 1.0]),
            ([0.0, 0.0, -hz], [-sx, 0.0, 0.0], [0.0, sy, 0.0], [0.0, 0.0, -1.0]),
            ([hx, 0.0, 0.0], [0.0, 0.0, -sz], [0.0, sy, 0.0], [1.0, 0.0, 0.0]),
            ([-hx, 0.0, 0.0], [0.0, 0.0, sz], [0.0, sy, 0.0], [-1.0, 0.0, 0.0]),
            ([0.0, hy, 0.0], [sx, 0.0, 0.0], [0.0, 0.0, -sz], [0.0, 1.0, 0.0]),
            ([0.0, -hy, 0.0], [sx, 0.0, 0.0], [0.0, 0.0, sz], [0.0, -1.0, 0.0]),
        ];

        for (center, u_axis, v_axis, normal) in faces {
            let base = (pos.len() / 3) as u32;
            let stride = (segs + 1) as u32;
            for iy in 0..=segs {
                let fy = (iy as f32) / (segs as f32) - 0.5;
                for ix in 0..=segs {
                    let fx = (ix as f32) / (segs as f32) - 0.5;
                    pos.push(center[0] + u_axis[0] * fx + v_axis[0] * fy);
                    pos.push(center[1] + u_axis[1] * fx + v_axis[1] * fy);
                    pos.push(center[2] + u_axis[2] * fx + v_axis[2] * fy);
                    nrm.extend_from_slice(&normal);
                }
            }
            for iy in 0..segs as u32 {
                for ix in 0..segs as u32 {
                    let a = base + iy * stride + ix;
                    let b = a + 1;
                    let c = a + stride + 1;
                    let d = a + stride;
                    idx.extend_from_slice(&[a, b, c, a, c, d]);
                }
            }
        }

        let vert_count = pos.len() / 3;
        let mut mn = [f32::INFINITY; 3];
        let mut mx = [f32::NEG_INFINITY; 3];
        for ch in pos.chunks_exact(3) {
            for a in 0..3 {
                mn[a] = mn[a].min(ch[a]);
                mx[a] = mx[a].max(ch[a]);
            }
        }
        let pos_bytes: Vec<u8> = pos.iter().flat_map(|v| v.to_le_bytes()).collect();
        let nrm_bytes: Vec<u8> = nrm.iter().flat_map(|v| v.to_le_bytes()).collect();
        let pos_off = self.push_aligned(&pos_bytes);
        let nrm_off = self.push_aligned(&nrm_bytes);
        let pos_bv = self.bvs.len();
        self.bvs.push(json!({ "buffer": 0, "byteOffset": pos_off, "byteLength": pos_bytes.len(), "target": 34962 }));
        let nrm_bv = self.bvs.len();
        self.bvs.push(json!({ "buffer": 0, "byteOffset": nrm_off, "byteLength": nrm_bytes.len(), "target": 34962 }));

        let use_u32 = vert_count >= 65_535;
        let (idx_comp, idx_bytes): (u64, Vec<u8>) = if use_u32 {
            (5125, idx.iter().flat_map(|v| v.to_le_bytes()).collect())
        } else {
            (5123, idx.iter().flat_map(|v| (*v as u16).to_le_bytes()).collect())
        };
        let idx_off = self.push_aligned(&idx_bytes);
        let idx_bv = self.bvs.len();
        self.bvs.push(json!({ "buffer": 0, "byteOffset": idx_off, "byteLength": idx_bytes.len(), "target": 34963 }));

        let pos_ai = self.accs.len();
        self.accs.push(json!({
            "bufferView": pos_bv,
            "componentType": 5126,
            "count": vert_count,
            "type": "VEC3",
            "min": mn,
            "max": mx
        }));
        let nrm_ai = self.accs.len();
        self.accs.push(json!({
            "bufferView": nrm_bv,
            "componentType": 5126,
            "count": vert_count,
            "type": "VEC3"
        }));
        let idx_ai = self.accs.len();
        self.accs.push(json!({
            "bufferView": idx_bv,
            "componentType": idx_comp,
            "count": idx.len(),
            "type": "SCALAR"
        }));

        let mi = self.meshes.len();
        self.meshes.push(json!({
            "primitives": [{
                "attributes": { "POSITION": pos_ai, "NORMAL": nrm_ai },
                "indices": idx_ai,
                "material": mat
            }]
        }));
        mi
    }

    /// Adds a dense sphere/bowl-like mesh (`lat * lon * 2` triangles, e.g. `40 * 35 * 2 = 2,800` tris)
    /// bounded tightly in `[-r, +r]^3`.
    fn add_bowl_mesh(&mut self, diameter: f32, lat: usize, lon: usize, mat: usize) -> usize {
        let r = diameter * 0.5;
        let mut pos: Vec<f32> = Vec::new();
        let mut nrm: Vec<f32> = Vec::new();
        let mut idx: Vec<u32> = Vec::new();

        for iy in 0..=lat {
            let v = (iy as f32) / (lat as f32);
            let phi = v * std::f32::consts::PI;
            let sp = phi.sin();
            let cp = phi.cos();
            for ix in 0..=lon {
                let u = (ix as f32) / (lon as f32);
                let theta = u * std::f32::consts::TAU;
                let nx = sp * theta.cos();
                let ny = cp;
                let nz = sp * theta.sin();
                pos.extend_from_slice(&[nx * r, ny * r, nz * r]);
                nrm.extend_from_slice(&[nx, ny, nz]);
            }
        }
        let stride = (lon + 1) as u32;
        for iy in 0..lat as u32 {
            for ix in 0..lon as u32 {
                let a = iy * stride + ix;
                let b = a + 1;
                let c = a + stride + 1;
                let d = a + stride;
                idx.extend_from_slice(&[a, b, c, a, c, d]);
            }
        }
        let vert_count = pos.len() / 3;
        let mut mn = [f32::INFINITY; 3];
        let mut mx = [f32::NEG_INFINITY; 3];
        for ch in pos.chunks_exact(3) {
            for a in 0..3 {
                mn[a] = mn[a].min(ch[a]);
                mx[a] = mx[a].max(ch[a]);
            }
        }
        let pos_bytes: Vec<u8> = pos.iter().flat_map(|v| v.to_le_bytes()).collect();
        let nrm_bytes: Vec<u8> = nrm.iter().flat_map(|v| v.to_le_bytes()).collect();
        let idx_bytes: Vec<u8> = idx.iter().flat_map(|v| (*v as u16).to_le_bytes()).collect();
        let pos_off = self.push_aligned(&pos_bytes);
        let nrm_off = self.push_aligned(&nrm_bytes);
        let idx_off = self.push_aligned(&idx_bytes);
        let pos_bv = self.bvs.len();
        self.bvs.push(json!({ "buffer": 0, "byteOffset": pos_off, "byteLength": pos_bytes.len(), "target": 34962 }));
        let nrm_bv = self.bvs.len();
        self.bvs.push(json!({ "buffer": 0, "byteOffset": nrm_off, "byteLength": nrm_bytes.len(), "target": 34962 }));
        let idx_bv = self.bvs.len();
        self.bvs.push(json!({ "buffer": 0, "byteOffset": idx_off, "byteLength": idx_bytes.len(), "target": 34963 }));
        let pos_ai = self.accs.len();
        self.accs.push(json!({
            "bufferView": pos_bv,
            "componentType": 5126,
            "count": vert_count,
            "type": "VEC3",
            "min": mn,
            "max": mx
        }));
        let nrm_ai = self.accs.len();
        self.accs.push(json!({
            "bufferView": nrm_bv,
            "componentType": 5126,
            "count": vert_count,
            "type": "VEC3"
        }));
        let idx_ai = self.accs.len();
        self.accs.push(json!({
            "bufferView": idx_bv,
            "componentType": 5123,
            "count": idx.len(),
            "type": "SCALAR"
        }));
        let mi = self.meshes.len();
        self.meshes.push(json!({
            "primitives": [{
                "attributes": { "POSITION": pos_ai, "NORMAL": nrm_ai },
                "indices": idx_ai,
                "material": mat
            }]
        }));
        mi
    }

    fn add_node(&mut self, node: Value) -> usize {
        let i = self.nodes.len();
        self.nodes.push(node);
        i
    }

    fn build(mut self, roots: Vec<usize>) -> Vec<u8> {
        while self.bin.len() % 4 != 0 {
            self.bin.push(0);
        }
        let gltf = json!({
            "asset": { "version": "2.0" },
            "scene": 0,
            "scenes": [{ "nodes": roots }],
            "nodes": self.nodes,
            "meshes": self.meshes,
            "materials": self.materials,
            "accessors": self.accs,
            "bufferViews": self.bvs,
            "buffers": [{ "byteLength": self.bin.len() }]
        });
        let mut json_bytes = serde_json::to_vec(&gltf).unwrap();
        while json_bytes.len() % 4 != 0 {
            json_bytes.push(0x20);
        }
        let total_len = (12 + 8 + json_bytes.len() + 8 + self.bin.len()) as u32;
        let mut out = Vec::with_capacity(total_len as usize);
        out.extend_from_slice(b"glTF");
        out.extend_from_slice(&2u32.to_le_bytes());
        out.extend_from_slice(&total_len.to_le_bytes());
        out.extend_from_slice(&(json_bytes.len() as u32).to_le_bytes());
        out.extend_from_slice(b"JSON");
        out.extend_from_slice(&json_bytes);
        out.extend_from_slice(&(self.bin.len() as u32).to_le_bytes());
        out.extend_from_slice(b"BIN\0");
        out.extend_from_slice(&self.bin);
        out
    }
}

fn total_scene_triangles(glb: &[u8]) -> usize {
    let sg = read_glb(glb).expect("read_glb");
    sg.nodes
        .iter()
        .filter_map(|n| n.mesh.and_then(|mi| sg.meshes.get(mi)))
        .map(|m| m.indices.len() / 3)
        .sum()
}

fn active_node_bounds(glb: &[u8]) -> Vec<(String, [f32; 3], [f32; 3])> {
    let sg = read_glb(glb).expect("read_glb");
    let mats = compute_node_world_matrices(&sg);
    let aabbs = compute_node_world_aabbs(&sg, &mats);
    sg.nodes
        .iter()
        .enumerate()
        .filter_map(|(i, n)| {
            n.mesh?;
            let a = aabbs[i].as_ref()?;
            Some((n.name.clone(), a.min, a.max))
        })
        .collect()
}

#[test]
fn test_distant_tabletop_ceramic_bowls_stay_separate() {
    let mut f = GlbFixture::new();
    let mat = f.add_material("Ceramic");
    // 40 * 35 * 2 = 2,800 tris per 0.25 m bowl -> 11,200 tris across 4 rooms.
    let bowl = f.add_bowl_mesh(0.25, 40, 35, mat);
    let positions = [[0.0, 1.0, 0.0], [4.0, 1.0, 0.0], [8.0, 1.0, 0.0], [12.0, 1.0, 2.0]];
    let mut roots = Vec::new();
    for (i, pos) in positions.iter().enumerate() {
        roots.push(f.add_node(json!({
            "name": format!("CeramicBowl_{i}"),
            "mesh": bowl,
            "translation": pos,
            "extras": { "xr": { "layer": "Furnishings" } }
        })));
    }
    let raw = f.build(roots);
    assert_eq!(total_scene_triangles(&raw), 11_200);

    let (out, stats) = batch_static_glb(&raw, BatchStaticMode::Merge).expect("batch_static_glb");
    assert_eq!(
        stats.output_batches, 0,
        "4 distant tabletop bowls across rooms must not merge into a giant batch"
    );
    assert_eq!(stats.merged_primitives, 0);
    assert_eq!(total_scene_triangles(&out), 11_200);

    let bounds = active_node_bounds(&out);
    assert_eq!(bounds.len(), 4);
    for (name, mn, mx) in &bounds {
        assert!(!name.starts_with("Batch_"), "expected intact singleton node, got {name}");
        for axis in 0..3 {
            let span = mx[axis] - mn[axis];
            assert!(span <= 0.30, "{name} axis {axis} inflated to {span:.3} m");
        }
    }
}

#[test]
fn test_six_dining_chairs_around_table_still_merge_into_one_batch() {
    let mut f = GlbFixture::new();
    let mat = f.add_material("OakChair");
    let chair = f.add_box_mesh(0.45, 0.90, 0.45, 2, mat); // 48 tris each -> 288 tris total
                                                          // 6 chairs arranged around a 2.0m x 1.0m dining table (pairwise neighbor gaps 0.2..1.1 m).
    let coords = [
        [-0.65, 0.45, -0.70],
        [0.00, 0.45, -0.70],
        [0.65, 0.45, -0.70],
        [-0.65, 0.45, 0.70],
        [0.00, 0.45, 0.70],
        [0.65, 0.45, 0.70],
    ];
    let mut roots = Vec::new();
    for (i, pos) in coords.iter().enumerate() {
        roots.push(f.add_node(json!({
            "name": format!("DiningChair_{i}"),
            "mesh": chair,
            "translation": pos,
            "extras": { "xr": { "layer": "Furnishings" } }
        })));
    }
    let raw = f.build(roots);
    let (out, stats) = batch_static_glb(&raw, BatchStaticMode::Merge).expect("batch_static_glb");
    assert_eq!(stats.output_batches, 1, "6 chairs around one table should merge into 1 batch");
    assert_eq!(stats.merged_primitives, 6);
    assert_eq!(total_scene_triangles(&out), 288);

    let bounds = active_node_bounds(&out);
    assert_eq!(bounds.len(), 1);
    assert_eq!(bounds[0].0, "Batch_Furnishings_mat0_0");
    assert!((bounds[0].1[0] - (-0.875)).abs() < 1e-3);
    assert!((bounds[0].2[0] - 0.875).abs() < 1e-3);
    assert!((bounds[0].1[2] - (-0.925)).abs() < 1e-3);
    assert!((bounds[0].2[2] - 0.925).abs() < 1e-3);
}

#[test]
fn test_contiguous_wall_panels_and_fence_boards_merge_without_fragmentation() {
    let mut f = GlbFixture::new();
    let mat_wall = f.add_material("Drywall");
    let mat_fence = f.add_material("CedarFence");

    // 4 adjoining room wall panels (>10k tris total, with a 1.0 m doorway opening on north wall).
    // 10 * 10 * 6 * 2 = 1,200 tris per wall segment -> 6,000 tris + fence 6,000 tris.
    let seg_wall = f.add_box_mesh(4.0, 2.8, 0.15, 10, mat_wall);
    let side_wall = f.add_box_mesh(0.15, 2.8, 6.0, 10, mat_wall);
    let mut roots = Vec::new();
    // North-left [-4.5..-0.5] and North-right [+0.5..+4.5] separated by a 1.0 m doorway (< 1.5 m).
    roots.push(f.add_node(json!({
        "name": "Wall_NorthL",
        "mesh": seg_wall,
        "translation": [-2.5, 1.4, -3.0],
        "extras": { "xr": { "layer": "Walls" } }
    })));
    roots.push(f.add_node(json!({
        "name": "Wall_NorthR",
        "mesh": seg_wall,
        "translation": [2.5, 1.4, -3.0],
        "extras": { "xr": { "layer": "Walls" } }
    })));
    // South wall split into two touching halves.
    roots.push(f.add_node(json!({
        "name": "Wall_SouthL",
        "mesh": seg_wall,
        "translation": [-2.5, 1.4, 3.0],
        "extras": { "xr": { "layer": "Walls" } }
    })));
    roots.push(f.add_node(json!({
        "name": "Wall_SouthR",
        "mesh": seg_wall,
        "translation": [2.5, 1.4, 3.0],
        "extras": { "xr": { "layer": "Walls" } }
    })));
    // West & East walls touching north & south corners.
    roots.push(f.add_node(json!({
        "name": "Wall_West",
        "mesh": side_wall,
        "translation": [-4.5, 1.4, 0.0],
        "extras": { "xr": { "layer": "Walls" } }
    })));
    roots.push(f.add_node(json!({
        "name": "Wall_East",
        "mesh": side_wall,
        "translation": [4.5, 1.4, 0.0],
        "extras": { "xr": { "layer": "Walls" } }
    })));

    // 20 contiguous fence boards spanning 12 m along X (0.55 m wide, 0.05 m gap).
    let board = f.add_box_mesh(0.55, 1.8, 0.04, 4, mat_fence); // 192 tris each -> 3,840 tris
    for i in 0..20 {
        roots.push(f.add_node(json!({
            "name": format!("FenceBoard_{i}"),
            "mesh": board,
            "translation": [-6.0 + (i as f64) * 0.60, 0.9, -6.0],
            "extras": { "xr": { "layer": "Site" } }
        })));
    }

    let raw = f.build(roots);
    let expected_tris = total_scene_triangles(&raw);
    assert!(expected_tris > 10_000);

    let (out, stats) = batch_static_glb(&raw, BatchStaticMode::Merge).expect("batch_static_glb");
    assert_eq!(stats.output_batches, 2, "1 Walls batch + 1 Site fence batch (no fragmentation)");
    assert_eq!(stats.merged_primitives, 26);
    assert_eq!(total_scene_triangles(&out), expected_tris);

    let bounds = active_node_bounds(&out);
    assert_eq!(bounds.len(), 2);
    assert!(bounds.iter().any(|(n, _, _)| n == "Batch_Walls_mat0_0"));
    assert!(bounds.iter().any(|(n, _, _)| n == "Batch_Site_mat1_0"));
}

#[test]
fn test_two_distant_chair_clusters_emit_two_separate_batches_order_independently() {
    let build_scene = |coords: &[(f64, f64, f64)]| {
        let mut f = GlbFixture::new();
        let mat = f.add_material("FabricChair");
        let chair = f.add_box_mesh(0.50, 0.90, 0.50, 2, mat);
        let mut roots = Vec::new();
        for (i, &(x, y, z)) in coords.iter().enumerate() {
            roots.push(f.add_node(json!({
                "name": format!("Chair_{i}"),
                "mesh": chair,
                "translation": [x, y, z],
                "extras": { "xr": { "layer": "Furnishings" } }
            })));
        }
        f.build(roots)
    };

    // Cluster 1 in Living Room (x = 0..1), Cluster 2 in ADU (x = 12..13).
    let ordered =
        build_scene(&[(0.0, 0.45, 0.0), (1.0, 0.45, 0.0), (12.0, 0.45, 0.0), (13.0, 0.45, 0.0)]);
    // Interleaved node order across rooms must produce the exact same two tight clusters!
    let interleaved =
        build_scene(&[(12.0, 0.45, 0.0), (0.0, 0.45, 0.0), (13.0, 0.45, 0.0), (1.0, 0.45, 0.0)]);

    for (label, raw) in [("ordered", ordered), ("interleaved", interleaved)] {
        let (out, stats) =
            batch_static_glb(&raw, BatchStaticMode::Merge).expect("batch_static_glb");
        assert_eq!(stats.output_batches, 2, "{label}: expected 2 separate room batches");
        assert_eq!(
            stats.merged_primitives, 4,
            "{label}: all 4 chairs merged into their local cluster"
        );
        assert_eq!(total_scene_triangles(&out), 4 * 48);

        let mut bounds = active_node_bounds(&out);
        assert_eq!(bounds.len(), 2);
        let mut names: Vec<String> = bounds.iter().map(|b| b.0.clone()).collect();
        names.sort();
        assert_eq!(names, vec!["Batch_Furnishings_mat0_0", "Batch_Furnishings_mat0_1"]);

        bounds.sort_by(|a, b| a.1[0].total_cmp(&b.1[0]));
        // Living room cluster tight in [-0.25, 1.25] (1.5 m wide, NOT 13.5 m!)
        assert!((bounds[0].1[0] - (-0.25)).abs() < 1e-3);
        assert!((bounds[0].2[0] - 1.25).abs() < 1e-3);
        // ADU cluster tight in [11.75, 13.25] (1.5 m wide)
        assert!((bounds[1].1[0] - 11.75).abs() < 1e-3);
        assert!((bounds[1].2[0] - 13.25).abs() < 1e-3);
    }
}

#[test]
fn test_large_wall_does_not_absorb_distant_small_prop_and_quantized_input_clusters() {
    let mut f = GlbFixture::new();
    let mat = f.add_material("SharedWhite");
    let big_wall = f.add_box_mesh(10.0, 3.0, 0.2, 2, mat);
    let tiny_bowl = f.add_box_mesh(0.25, 0.25, 0.25, 2, mat);

    // Big wall pair at z = 0 and z = 0.8 (x in [-5, 5], thickness 0.2 -> z max = 0.9); tiny bowl
    // at z = 3.6 (0.25 cube -> z min = 3.475, 2.575 m gap > 2.0 m) has min(diag) = 0.43 m, so
    // the merge gap limit stays 2.0 m and the bowl is NOT absorbed into the wall.
    // Meanwhile, a detached ADU wall pair at z = -6.0 / -6.8 (5.8 m gap from MainWall) also stays separate.
    let w0 =
        f.add_node(json!({ "name": "MainWall", "mesh": big_wall, "translation": [0.0, 1.5, 0.0] }));
    let w1 = f.add_node(
        json!({ "name": "MainWallPeer", "mesh": big_wall, "translation": [0.0, 1.5, 0.8] }),
    );
    let bowl = f.add_node(
        json!({ "name": "RemoteBowl", "mesh": tiny_bowl, "translation": [0.0, 1.0, 3.6] }),
    );
    let adu0 = f
        .add_node(json!({ "name": "AduWall0", "mesh": big_wall, "translation": [0.0, 1.5, -6.0] }));
    let adu1 = f
        .add_node(json!({ "name": "AduWall1", "mesh": big_wall, "translation": [0.0, 1.5, -6.8] }));

    let raw = f.build(vec![w0, w1, bowl, adu0, adu1]);
    let quantized = compress_glb(&raw, GlbCompression::Quantize).expect("quantize");

    for (label, input) in [("float32", raw), ("quantized_int16", quantized)] {
        let (out, stats) =
            batch_static_glb(&input, BatchStaticMode::Merge).expect("batch_static_glb");
        assert_eq!(stats.output_batches, 2, "{label}: MainWall pair + ADU pair = 2 batches");
        assert_eq!(
            stats.merged_primitives, 4,
            "{label}: RemoteBowl must remain unbatched singleton"
        );
        let bounds = active_node_bounds(&out);
        assert_eq!(bounds.len(), 3, "{label}: 2 wall batches + 1 intact RemoteBowl");
        let bowl_entry =
            bounds.iter().find(|(n, _, _)| n == "RemoteBowl").expect("RemoteBowl intact");
        assert!(bowl_entry.2[2] - bowl_entry.1[2] <= 0.30);
    }
}
