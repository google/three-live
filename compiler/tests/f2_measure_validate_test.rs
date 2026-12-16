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

use serde_json::{json, Value};
use std::f32::consts::FRAC_PI_4;
use std::fs;
use std::process::Command;
use three_live_compiler::scene::{Mesh3D, SceneGraph, SceneNode};
use three_live_compiler::{
    compress_glb, encode_base64, handle_mcp_request, load_scene_from_bytes, measure_all_nodes,
    measure_node, measure_node_pair, measure_node_pairs_batch, resolve_node_target,
    transcode_three_to_glb, validate_and_lint_glb, validate_and_lint_scene, validate_glb_bytes,
    with_limits, CompilerLimits, GlbCompression, MeasureOptions,
};

fn make_box_mesh(name: &str, sx: f32, sy: f32, sz: f32) -> Mesh3D {
    let hx = sx * 0.5;
    let hy = sy * 0.5;
    let hz = sz * 0.5;
    let positions = vec![
        [-hx, -hy, -hz],
        [hx, -hy, -hz],
        [hx, hy, -hz],
        [-hx, hy, -hz],
        [-hx, -hy, hz],
        [hx, -hy, hz],
        [hx, hy, hz],
        [-hx, hy, hz],
    ];
    let indices = vec![
        0, 2, 1, 0, 3, 2, // -Z
        4, 5, 6, 4, 6, 7, // +Z
        0, 4, 7, 0, 7, 3, // -X
        1, 2, 6, 1, 6, 5, // +X
        3, 7, 6, 3, 6, 2, // +Y
        0, 1, 5, 0, 5, 4, // -Y
    ];
    Mesh3D {
        name: name.to_string(),
        positions,
        normals: Vec::new(),
        uvs: Vec::new(),
        uvs1: Vec::new(),
        colors: Vec::new(),
        indices,
        material_index: None,
        groups: Vec::new(),
        morph_targets: Vec::new(),
        morph_weights: Vec::new(),
        joint_indices: Vec::new(),
        joint_weights: Vec::new(),
        variant_mappings: None,
        xr_traits: None,
        xr_normalized: None,
        xr_scenecore: None,
        xr_hubs: None,
        translation: [0.0; 3],
        scale: [1.0; 3],
    }
}

fn make_raw_mesh(name: &str, positions: Vec<[f32; 3]>, indices: Vec<u32>) -> Mesh3D {
    Mesh3D {
        name: name.to_string(),
        positions,
        normals: Vec::new(),
        uvs: Vec::new(),
        uvs1: Vec::new(),
        colors: Vec::new(),
        indices,
        material_index: None,
        groups: Vec::new(),
        morph_targets: Vec::new(),
        morph_weights: Vec::new(),
        joint_indices: Vec::new(),
        joint_weights: Vec::new(),
        variant_mappings: None,
        xr_traits: None,
        xr_normalized: None,
        xr_scenecore: None,
        xr_hubs: None,
        translation: [0.0; 3],
        scale: [1.0; 3],
    }
}

fn quat_y(angle_rad: f32) -> [f32; 4] {
    let h = 0.5 * angle_rad;
    [0.0, h.sin(), 0.0, h.cos()]
}

fn build_glb(gltf: &Value, bin: &[u8]) -> Vec<u8> {
    let mut json_bytes = serde_json::to_vec(gltf).unwrap();
    while json_bytes.len() % 4 != 0 {
        json_bytes.push(b' ');
    }
    let mut bin_bytes = bin.to_vec();
    while bin_bytes.len() % 4 != 0 {
        bin_bytes.push(0);
    }
    let total =
        12 + 8 + json_bytes.len() + if bin_bytes.is_empty() { 0 } else { 8 + bin_bytes.len() };
    let mut out = Vec::with_capacity(total);
    out.extend_from_slice(b"glTF");
    out.extend_from_slice(&2u32.to_le_bytes());
    out.extend_from_slice(&(total as u32).to_le_bytes());
    out.extend_from_slice(&(json_bytes.len() as u32).to_le_bytes());
    out.extend_from_slice(b"JSON");
    out.extend_from_slice(&json_bytes);
    if !bin_bytes.is_empty() {
        out.extend_from_slice(&(bin_bytes.len() as u32).to_le_bytes());
        out.extend_from_slice(b"BIN\0");
        out.extend_from_slice(&bin_bytes);
    }
    out
}

fn split_glb(glb: &[u8]) -> (Value, Vec<u8>) {
    let jlen = u32::from_le_bytes([glb[12], glb[13], glb[14], glb[15]]) as usize;
    let gltf: Value = serde_json::from_slice(&glb[20..20 + jlen]).unwrap();
    let bin = if 20 + jlen + 8 <= glb.len() {
        let blen =
            u32::from_le_bytes([glb[20 + jlen], glb[21 + jlen], glb[22 + jlen], glb[23 + jlen]])
                as usize;
        glb[28 + jlen..28 + jlen + blen].to_vec()
    } else {
        Vec::new()
    };
    (gltf, bin)
}

fn minimal_tri_glb(extra_mutate: impl FnOnce(&mut Value, &mut Vec<u8>)) -> Vec<u8> {
    let mut bin = Vec::new();
    for p in [[0.0f32, 0.0, 0.0], [1.0, 0.0, 0.0], [0.5, 1.0, 0.0]] {
        for f in p {
            bin.extend_from_slice(&f.to_le_bytes());
        }
    }
    let mut gltf = json!({
        "asset": { "version": "2.0" },
        "scene": 0,
        "scenes": [{ "nodes": [0] }],
        "nodes": [{ "name": "HeroTri", "mesh": 0 }],
        "meshes": [{
            "name": "HeroTriMesh",
            "primitives": [{ "attributes": { "POSITION": 0 }, "material": 0 }]
        }],
        "materials": [{
            "name": "BrightMat",
            "pbrMetallicRoughness": {
                "baseColorFactor": [0.85, 0.85, 0.85, 1.0],
                "metallicFactor": 0.0,
                "roughnessFactor": 0.6
            }
        }],
        "accessors": [{
            "bufferView": 0,
            "componentType": 5126,
            "count": 3,
            "type": "VEC3",
            "min": [0.0, 0.0, 0.0],
            "max": [1.0, 1.0, 0.0]
        }],
        "bufferViews": [{
            "buffer": 0,
            "byteOffset": 0,
            "byteLength": 36
        }],
        "buffers": [{ "byteLength": 36 }]
    });
    extra_mutate(&mut gltf, &mut bin);
    build_glb(&gltf, &bin)
}

fn make_fake_png_header(w: u32, h: u32) -> Vec<u8> {
    let mut png = Vec::with_capacity(32);
    png.extend_from_slice(b"\x89PNG\r\n\x1a\n");
    png.extend_from_slice(&13u32.to_be_bytes());
    png.extend_from_slice(b"IHDR");
    png.extend_from_slice(&w.to_be_bytes());
    png.extend_from_slice(&h.to_be_bytes());
    png.extend_from_slice(&[8, 6, 0, 0, 0, 0, 0, 0, 0]);
    png
}

fn mcp_call(tool_name: &str, arguments: Value) -> (Value, bool) {
    let req = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "tools/call",
        "params": {
            "name": tool_name,
            "arguments": arguments,
        }
    });
    let resp = handle_mcp_request(&req).expect("MCP response");
    assert!(resp.get("error").is_none(), "unexpected JSON-RPC error: {}", resp);
    let result = &resp["result"];
    let is_err = result["isError"].as_bool().unwrap_or(false);
    let text = result["content"][0]["text"].as_str().unwrap_or("");
    let parsed = serde_json::from_str::<Value>(text).unwrap_or_else(|_| json!({ "text": text }));
    (parsed, is_err)
}

fn make_grid_mesh(name: &str, n: usize, y: f32) -> Mesh3D {
    let mut positions = Vec::with_capacity((n + 1) * (n + 1));
    let mut indices = Vec::with_capacity(n * n * 6);
    for iz in 0..=n {
        for ix in 0..=n {
            positions.push([ix as f32 / n as f32, y, iz as f32 / n as f32]);
        }
    }
    let stride = (n + 1) as u32;
    for iz in 0..n as u32 {
        for ix in 0..n as u32 {
            let a = iz * stride + ix;
            let b = a + 1;
            let c = a + stride;
            let d = c + 1;
            indices.extend_from_slice(&[a, c, b, b, c, d]);
        }
    }
    make_raw_mesh(name, positions, indices)
}

// ===========================================================================
// Part A — World-Space Node-to-Node Spatial Measurement Tests
// ===========================================================================

#[test]
fn test_parallel_boxes_gap_touching_and_overlap() {
    let mut sg = SceneGraph::default();
    sg.meshes.push(make_box_mesh("Unit", 1.0, 1.0, 1.0));
    sg.nodes.push(SceneNode {
        name: "BoxA".into(),
        mesh: Some(0),
        translation: [0.0, 0.5, 0.0],
        ..Default::default()
    });
    sg.nodes.push(SceneNode {
        name: "BoxB".into(),
        mesh: Some(0),
        translation: [1.35, 0.5, 0.0],
        ..Default::default()
    });
    sg.nodes.push(SceneNode {
        name: "BoxTouch".into(),
        mesh: Some(0),
        translation: [1.0, 0.5, 0.0],
        ..Default::default()
    });
    sg.nodes.push(SceneNode {
        name: "BoxOverlap".into(),
        mesh: Some(0),
        translation: [0.7, 0.5, 0.0],
        ..Default::default()
    });

    let sep = measure_node_pair(&sg, "BoxA", "BoxB", MeasureOptions::default()).unwrap();
    let g = sep.aabb_gap.unwrap();
    assert!((g.dx - 0.35).abs() < 1e-6);
    assert!((g.dy - (-1.0)).abs() < 1e-6);
    assert!((g.dz - (-1.0)).abs() < 1e-6);
    assert!((g.euclidean - 0.35).abs() < 1e-6);
    assert!(!g.overlapping && !g.touching);
    assert!((g.overlap_volume).abs() < 1e-9);
    assert!((g.center_delta[0] - 1.35).abs() < 1e-6);
    assert!((g.center_distance - 1.35).abs() < 1e-6);

    let sc = sep.surface_clearance.unwrap();
    assert!(sc.exact && !sc.truncated && !sc.intersecting && !sc.touching);
    assert!((sc.distance - 0.35).abs() < 1e-6);
    assert!((sc.point_on_from[0] - 0.5).abs() < 1e-6);
    assert!((sc.point_on_to[0] - 0.85).abs() < 1e-6);
    assert!((sc.delta[0] - 0.35).abs() < 1e-6);

    // Flush touching boxes
    let touch = measure_node_pair(&sg, "BoxA", "BoxTouch", MeasureOptions::default()).unwrap();
    let tg = touch.aabb_gap.unwrap();
    assert!(!tg.overlapping && tg.touching && tg.euclidean.abs() < 1e-9);
    let tsc = touch.surface_clearance.unwrap();
    assert!(tsc.touching && tsc.distance.abs() < 1e-9);

    // Overlapping boxes: overlap 0.3 x 1.0 x 1.0 = 0.3 m^3
    let ov = measure_node_pair(&sg, "BoxA", "BoxOverlap", MeasureOptions::default()).unwrap();
    let og = ov.aabb_gap.unwrap();
    assert!(og.overlapping && !og.touching);
    assert!((og.dx - (-0.3)).abs() < 1e-6);
    assert!((og.overlap_size[0] - 0.3).abs() < 1e-6);
    assert!((og.overlap_volume - 0.3).abs() < 1e-5);
    let osc = ov.surface_clearance.unwrap();
    assert!(osc.intersecting && osc.distance == 0.0);
}

#[test]
fn test_overlapping_aabbs_positive_exact_surface_clearance_rotated_bars_and_l_shape() {
    let mut sg = SceneGraph::default();
    // Thin bar: length 4.0 along X, height 1.0 along Y, width 0.2 along Z, rotated 45° around Y.
    // Local +Z axis in world space becomes (+sin45, 0, +cos45).
    // Shifting Bar2 by d_perp = 0.5 along (+sin45, 0, +cos45) keeps bars parallel with exact
    // surface-to-surface gap = 0.5 - 0.2 = 0.30 m, while their world AABBs heavily overlap!
    sg.meshes.push(make_box_mesh("Bar", 4.0, 1.0, 0.2));
    let s = FRAC_PI_4.sin();
    let c = FRAC_PI_4.cos();
    let d_perp = 0.5f32;
    sg.nodes.push(SceneNode {
        name: "DiagBarA".into(),
        mesh: Some(0),
        translation: [0.0, 0.5, 0.0],
        rotation: quat_y(FRAC_PI_4),
        ..Default::default()
    });
    sg.nodes.push(SceneNode {
        name: "DiagBarB".into(),
        mesh: Some(0),
        translation: [d_perp * s, 0.5, d_perp * c],
        rotation: quat_y(FRAC_PI_4),
        ..Default::default()
    });

    let m = measure_node_pair(&sg, "DiagBarA", "DiagBarB", MeasureOptions::default()).unwrap();
    let ag = m.aabb_gap.unwrap();
    assert!(ag.overlapping, "rotated diagonal bars must have overlapping AABBs: {:?}", ag);
    assert_eq!(ag.euclidean, 0.0);
    let sc = m.surface_clearance.unwrap();
    assert!(sc.exact && !sc.truncated && !sc.intersecting);
    assert!(
        (sc.distance - 0.30).abs() < 1e-5,
        "expected exact perpendicular gap 0.30 m, got {}",
        sc.distance
    );

    // Nested L-shape: group with two arms covering [0..2, 0..1, 0..0.4] and [0..0.4, 0..1, 0..2].
    // A small cube in the concave pocket [0.8..1.2, 0..1, 0.8..1.2] lies strictly inside the L's
    // AABB, yet has exact surface clearance = 0.40 m!
    sg.meshes.push(make_box_mesh("ArmX", 2.0, 1.0, 0.4));
    sg.meshes.push(make_box_mesh("ArmZ", 0.4, 1.0, 2.0));
    sg.meshes.push(make_box_mesh("PocketCube", 0.4, 1.0, 0.4));
    let l_idx = sg.nodes.len();
    sg.nodes.push(SceneNode { name: "LShape".into(), ..Default::default() });
    sg.nodes.push(SceneNode {
        name: "LShapeArmX".into(),
        parent: Some(l_idx),
        mesh: Some(1),
        translation: [1.0, 0.5, 0.2],
        ..Default::default()
    });
    sg.nodes.push(SceneNode {
        name: "LShapeArmZ".into(),
        parent: Some(l_idx),
        mesh: Some(2),
        translation: [0.2, 0.5, 1.0],
        ..Default::default()
    });
    sg.nodes.push(SceneNode {
        name: "PocketCube".into(),
        mesh: Some(3),
        translation: [1.0, 0.5, 1.0],
        ..Default::default()
    });

    let lm = measure_node_pair(&sg, "LShape", "PocketCube", MeasureOptions::default()).unwrap();
    assert!(lm.aabb_gap.unwrap().overlapping);
    let lsc = lm.surface_clearance.unwrap();
    assert!(lsc.exact && !lsc.intersecting);
    assert!((lsc.distance - 0.40).abs() < 1e-5, "expected 0.40 m, got {}", lsc.distance);
}

#[test]
fn test_intersecting_x_quads_skew_edges_vertex_face_and_non_finite_safety() {
    let mut sg = SceneGraph::default();
    // X-crossing quads with NO vertex on or inside the other quad.
    let quad_a = make_raw_mesh(
        "QuadA",
        vec![[-1.0, -1.0, 0.0], [1.0, -1.0, 0.0], [1.0, 1.0, 0.0], [-1.0, 1.0, 0.0]],
        vec![0, 1, 2, 0, 2, 3],
    );
    let quad_b = make_raw_mesh(
        "QuadB",
        vec![[0.0, -0.5, -1.0], [0.0, 0.5, -1.0], [0.0, 0.5, 1.0], [0.0, -0.5, 1.0]],
        vec![0, 1, 2, 0, 2, 3],
    );
    // Skew edge-edge triangles: closest points are (0, 0, 0) on edge X and (0, 0.75, 0) on edge Z.
    let skew_a = make_raw_mesh(
        "SkewA",
        vec![[-1.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, -1.0, 0.0]],
        vec![0, 1, 2],
    );
    let skew_b = make_raw_mesh(
        "SkewB",
        vec![[0.0, 0.75, -1.0], [0.0, 0.75, 1.0], [0.0, 1.75, 0.0]],
        vec![0, 1, 2],
    );
    // Vertex-face: floor tri at y=0, inverted apex at (0.3, 0.42, 0.2) + a NaN tri that must be skipped.
    let vf_floor = make_raw_mesh(
        "VFFloor",
        vec![
            [0.0, 0.0, 0.0],
            [2.0, 0.0, 0.0],
            [0.0, 0.0, 2.0],
            [f32::NAN, f32::INFINITY, 0.0],
            [1.0, 0.0, 0.0],
            [0.0, 0.0, 1.0],
        ],
        vec![0, 1, 2, 3, 4, 5],
    );
    let vf_apex = make_raw_mesh(
        "VFApex",
        vec![[0.3, 0.42, 0.2], [0.0, 1.5, 0.0], [0.6, 1.5, 0.5]],
        vec![0, 1, 2],
    );

    sg.meshes = vec![quad_a, quad_b, skew_a, skew_b, vf_floor, vf_apex];
    for (i, name) in ["QuadA", "QuadB", "SkewA", "SkewB", "VFFloor", "VFApex"].iter().enumerate() {
        sg.nodes.push(SceneNode { name: (*name).into(), mesh: Some(i), ..Default::default() });
    }
    // Cyclic empty nodes to confirm hierarchy traversal never loops infinitely.
    let c0 = sg.nodes.len();
    sg.nodes.push(SceneNode { name: "Cycle0".into(), parent: Some(c0 + 1), ..Default::default() });
    sg.nodes.push(SceneNode { name: "Cycle1".into(), parent: Some(c0), ..Default::default() });

    let x = measure_node_pair(&sg, "QuadA", "QuadB", MeasureOptions::default()).unwrap();
    let xsc = x.surface_clearance.unwrap();
    assert!(xsc.intersecting && xsc.distance == 0.0 && xsc.exact);

    let sk = measure_node_pair(&sg, "SkewA", "SkewB", MeasureOptions::default()).unwrap();
    let sksc = sk.surface_clearance.unwrap();
    assert!(!sksc.intersecting && sksc.exact);
    assert!((sksc.distance - 0.75).abs() < 1e-6);
    assert!(sksc.point_on_from[0].abs() < 1e-6 && sksc.point_on_from[1].abs() < 1e-6);
    assert!(sksc.point_on_to[2].abs() < 1e-6 && (sksc.point_on_to[1] - 0.75).abs() < 1e-6);

    let vf = measure_node_pair(&sg, "VFFloor", "VFApex", MeasureOptions::default()).unwrap();
    let vfsc = vf.surface_clearance.unwrap();
    assert!(!vfsc.intersecting && vfsc.exact);
    assert!((vfsc.distance - 0.42).abs() < 1e-6);
    assert!(
        (vfsc.point_on_from[0] - 0.3).abs() < 1e-6 && (vfsc.point_on_from[2] - 0.2).abs() < 1e-6
    );

    // Cycle nodes safely report no geometry.
    let cyc = measure_node(&sg, "Cycle0", 2, MeasureOptions::default()).unwrap();
    assert!(!cyc.node.has_geometry);
}

#[test]
fn test_subtree_hidden_bounds_ignore_and_datum_alignment() {
    let mut sg = SceneGraph::default();
    sg.meshes.push(make_box_mesh("DoorLeaf", 0.9, 2.1, 0.05));
    sg.meshes.push(make_box_mesh("DoorTrim", 0.1, 2.1, 0.1));
    sg.meshes.push(make_box_mesh("WindowUnit", 1.2, 1.2, 0.1));
    sg.meshes.push(make_box_mesh("HiddenHandle", 0.5, 0.1, 0.1));
    sg.meshes.push(make_box_mesh("HelperBounds", 50.0, 50.0, 50.0));

    // Door group (0) with DoorLeaf (1, x=-0.45..0.45), DoorTrim (2, x=0.45..0.55),
    // HiddenHandle (3, x=0.55..1.05, visible=false), HelperBounds (4, boundsIgnore=true).
    sg.nodes.push(SceneNode { name: "Door".into(), ..Default::default() });
    sg.nodes.push(SceneNode {
        name: "DoorLeaf".into(),
        parent: Some(0),
        mesh: Some(0),
        translation: [0.0, 1.05, 0.0],
        ..Default::default()
    });
    sg.nodes.push(SceneNode {
        name: "DoorTrim".into(),
        parent: Some(0),
        mesh: Some(1),
        translation: [0.5, 1.05, 0.0],
        ..Default::default()
    });
    sg.nodes.push(SceneNode {
        name: "HiddenHandle".into(),
        parent: Some(0),
        mesh: Some(3),
        translation: [0.8, 1.0, 0.0],
        visible: false,
        ..Default::default()
    });
    sg.nodes.push(SceneNode {
        name: "SkyHelper".into(),
        parent: Some(0),
        mesh: Some(4),
        xr_normalized: Some(json!({ "boundsIgnore": true })),
        ..Default::default()
    });
    // Window (5): x in [1.55..2.75], y in [0.9..2.1] -> head datum aligned with Door (2.1)!
    sg.nodes.push(SceneNode {
        name: "Window".into(),
        mesh: Some(2),
        translation: [2.15, 1.5, 0.0],
        ..Default::default()
    });

    // Default: subtree=true, include_hidden=false, boundsIgnore child skipped!
    let m = measure_node_pair(&sg, "Door", "Window", MeasureOptions::default()).unwrap();
    assert_eq!(m.from.mesh_node_count, 2);
    let ag = m.aabb_gap.unwrap();
    assert!(
        (ag.dx - 1.0).abs() < 1e-5,
        "Door max_x=0.55, Window min_x=1.55 -> dx=1.0, got {}",
        ag.dx
    );
    let al = m.alignment.unwrap();
    assert!(al.head_datum_aligned);
    assert!(!al.bottom_aligned);
    assert!(al.top_delta.abs() < 1e-5);
    assert!((al.bottom_delta - 0.9).abs() < 1e-5);
    assert!((al.height_delta - (-0.9)).abs() < 1e-5);

    // include_hidden=true includes HiddenHandle (max_x=1.05 -> dx=0.50).
    let mh = measure_node_pair(
        &sg,
        "Door",
        "Window",
        MeasureOptions { include_hidden: true, ..Default::default() },
    )
    .unwrap();
    assert_eq!(mh.from.mesh_node_count, 3);
    assert!((mh.aabb_gap.unwrap().dx - 0.5).abs() < 1e-5);

    // include_subtree=false on empty Group Door has no geometry.
    let mns = measure_node_pair(
        &sg,
        "Door",
        "Window",
        MeasureOptions { include_subtree: false, ..Default::default() },
    )
    .unwrap();
    assert!(!mns.from.has_geometry && mns.aabb_gap.is_none() && mns.surface_clearance.is_none());

    // Directly targeting a boundsIgnore helper still measures it!
    let direct_helper = measure_node(&sg, "SkyHelper", 0, MeasureOptions::default()).unwrap();
    assert!(direct_helper.node.has_geometry);
    assert!((direct_helper.node.aabb.unwrap().size[0] - 50.0).abs() < 1e-5);
}

#[test]
fn test_grounding_y0_table_floating_sunk_and_stepped_floor() {
    let mut sg = SceneGraph::default();
    // Table top at y=0.75, x=[-1..1], z=[-1..1]
    sg.meshes.push(make_box_mesh("Table", 2.0, 0.75, 2.0));
    sg.meshes.push(make_box_mesh("Small", 0.4, 0.4, 0.4));
    // Single stepped floor mesh at x=[5..9]: step1 at y=0.2 (x=5..7), step2 at y=0.8 (x=7..9).
    let stepped = make_raw_mesh(
        "SteppedFloor",
        vec![
            [5.0, 0.2, -1.0],
            [7.0, 0.2, -1.0],
            [7.0, 0.2, 1.0],
            [5.0, 0.2, 1.0],
            [7.0, 0.8, -1.0],
            [9.0, 0.8, -1.0],
            [9.0, 0.8, 1.0],
            [7.0, 0.8, 1.0],
        ],
        vec![0, 2, 1, 0, 3, 2, 4, 6, 5, 4, 7, 6],
    );
    sg.meshes.push(stepped);

    sg.nodes.push(SceneNode {
        name: "Table".into(),
        mesh: Some(0),
        translation: [0.0, 0.375, 0.0],
        ..Default::default()
    });
    sg.nodes.push(SceneNode {
        name: "Lamp".into(),
        mesh: Some(1),
        translation: [0.0, 0.95, 0.0],
        ..Default::default()
    });
    sg.nodes.push(SceneNode {
        name: "FloatingCrate".into(),
        mesh: Some(1),
        translation: [0.6, 1.45, 0.0],
        ..Default::default()
    });
    sg.nodes.push(SceneNode {
        name: "SunkPost".into(),
        mesh: Some(1),
        translation: [-5.0, -0.1, 0.0],
        ..Default::default()
    });
    sg.nodes.push(SceneNode { name: "SteppedFloor".into(), mesh: Some(2), ..Default::default() });
    sg.nodes.push(SceneNode {
        name: "LowStepBox".into(),
        mesh: Some(1),
        translation: [6.0, 0.4, 0.0],
        ..Default::default()
    });

    let table_g =
        measure_node(&sg, "Table", 0, MeasureOptions::default()).unwrap().node.grounding.unwrap();
    assert!(table_g.grounded_on_y0 && table_g.offset_from_y0.abs() < 1e-6);

    let lamp_g =
        measure_node(&sg, "Lamp", 0, MeasureOptions::default()).unwrap().node.grounding.unwrap();
    assert!(!lamp_g.grounded_on_y0);
    assert!((lamp_g.offset_from_y0 - 0.75).abs() < 1e-5);
    let sup = lamp_g.nearest_support_below.unwrap();
    assert_eq!(sup.name, "Table");
    assert!((sup.support_top_y - 0.75).abs() < 1e-5 && sup.gap.abs() < 1e-5 && sup.contact);
    assert!(lamp_g.nearest_gap_to_support.abs() < 1e-5);

    let flt_g = measure_node(&sg, "FloatingCrate", 0, MeasureOptions::default())
        .unwrap()
        .node
        .grounding
        .unwrap();
    let fsup = flt_g.nearest_support_below.unwrap();
    assert_eq!(fsup.name, "Table");
    assert!((fsup.gap - 0.50).abs() < 1e-5 && !fsup.contact);
    assert!((flt_g.nearest_gap_to_support - 0.50).abs() < 1e-5);

    let sunk_g = measure_node(&sg, "SunkPost", 0, MeasureOptions::default())
        .unwrap()
        .node
        .grounding
        .unwrap();
    assert!(!sunk_g.grounded_on_y0 && (sunk_g.offset_from_y0 - (-0.30)).abs() < 1e-5);
    assert!(sunk_g.nearest_support_below.is_none());
    assert!((sunk_g.nearest_gap_to_support - (-0.30)).abs() < 1e-5);

    // Stepped single mesh: AABB max_y is 0.8 > box min_y=0.2, triangle refinement finds 0.2!
    let step_g = measure_node(&sg, "LowStepBox", 0, MeasureOptions::default())
        .unwrap()
        .node
        .grounding
        .unwrap();
    let ssup = step_g.nearest_support_below.unwrap();
    assert_eq!(ssup.name, "SteppedFloor");
    assert!(ssup.triangle_refined && ssup.contact && (ssup.support_top_y - 0.2).abs() < 1e-5);

    // L-shaped flat mesh at x=[20..24], z=[0..4], y=0.5 leaving empty quadrant x=[22..24], z=[2..4].
    // A box above the empty quadrant overlaps the L's AABB in XZ, yet has NO actual triangle below.
    let l_floor = make_raw_mesh(
        "LFloor",
        vec![
            [20.0, 0.5, 0.0],
            [24.0, 0.5, 0.0],
            [24.0, 0.5, 2.0],
            [20.0, 0.5, 2.0],
            [20.0, 0.5, 4.0],
            [22.0, 0.5, 4.0],
            [22.0, 0.5, 2.0],
        ],
        vec![0, 2, 1, 0, 3, 2, 3, 5, 6, 3, 4, 5],
    );
    let lf_mi = sg.meshes.len();
    sg.meshes.push(l_floor);
    sg.nodes.push(SceneNode { name: "LFloor".into(), mesh: Some(lf_mi), ..Default::default() });
    sg.nodes.push(SceneNode {
        name: "OverEmptyCorner".into(),
        mesh: Some(1),
        translation: [23.0, 1.2, 3.0],
        ..Default::default()
    });
    let empty_g = measure_node(&sg, "OverEmptyCorner", 0, MeasureOptions::default())
        .unwrap()
        .node
        .grounding
        .unwrap();
    assert!(
        empty_g.nearest_support_below.is_none(),
        "empty corner of L-shape must not falsely act as support: {:?}",
        empty_g.nearest_support_below
    );
}

#[test]
fn test_resolve_node_lookup_nearest_and_list_nodes() {
    let mut sg = SceneGraph::default();
    sg.meshes.push(make_box_mesh("B", 1.0, 1.0, 1.0));
    sg.nodes.push(SceneNode {
        name: "ChairLeft".into(),
        mesh: Some(0),
        translation: [0.0, 0.5, 0.0],
        ..Default::default()
    });
    sg.nodes.push(SceneNode {
        name: "ChairRight".into(),
        mesh: Some(0),
        translation: [5.0, 0.5, 0.0],
        ..Default::default()
    });
    sg.nodes.push(SceneNode {
        name: "DiningTable".into(),
        mesh: Some(0),
        translation: [2.0, 0.5, 0.0],
        ..Default::default()
    });
    sg.nodes.push(SceneNode {
        name: "Ottoman".into(),
        mesh: Some(0),
        translation: [3.2, 0.5, 0.0],
        ..Default::default()
    });
    sg.nodes.push(SceneNode {
        name: "BoundsHelper".into(),
        mesh: Some(0),
        translation: [0.5, 0.5, 0.0],
        xr_normalized: Some(json!({ "boundsIgnore": true })),
        ..Default::default()
    });

    assert_eq!(resolve_node_target(&sg, "DiningTable").unwrap(), 2);
    assert_eq!(resolve_node_target(&sg, "diningtable").unwrap(), 2);
    assert_eq!(resolve_node_target(&sg, "ottom").unwrap(), 3);
    assert_eq!(resolve_node_target(&sg, "#1").unwrap(), 1);
    assert!(resolve_node_target(&sg, "#99").is_err());

    let amb = resolve_node_target(&sg, "Chair").unwrap_err();
    assert!(amb.contains("Ambiguous") && amb.contains("#0") && amb.contains("#1"), "got: {}", amb);

    let miss = resolve_node_target(&sg, "DiningTabel").unwrap_err();
    assert!(miss.contains("not found") && miss.contains("DiningTable"), "got: {}", miss);

    let near = measure_node(&sg, "ChairLeft", 2, MeasureOptions::default()).unwrap();
    assert_eq!(near.nearest.len(), 2);
    assert_eq!(near.nearest[0].node.name, "DiningTable");
    assert_eq!(near.nearest[1].node.name, "Ottoman");
    assert!((near.nearest[0].surface_clearance.unwrap().distance - 1.0).abs() < 1e-6);

    let list = measure_all_nodes(&sg, MeasureOptions::default());
    let names: Vec<&str> = list.nodes.iter().map(|n| n.name.as_str()).collect();
    assert_eq!(names, vec!["ChairLeft", "ChairRight", "DiningTable", "Ottoman"]);
}

#[test]
fn test_bvh_pruning_speed_and_truncation_caps() {
    let mut sg = SceneGraph::default();
    // 25x25x2 = 1250 tris per grid -> 1,562,500 naive pairs!
    sg.meshes.push(make_grid_mesh("GridA", 25, 0.0));
    sg.meshes.push(make_grid_mesh("GridB", 25, 0.625));
    // Tilt GridB slightly so unique minimum is cleanly at x=0 (y=0.625) and BVH prunes aggressively.
    sg.nodes.push(SceneNode { name: "GridA".into(), mesh: Some(0), ..Default::default() });
    sg.nodes.push(SceneNode {
        name: "GridB".into(),
        mesh: Some(1),
        translation: [0.0, 0.0, 0.0],
        rotation: [0.0, 0.0, 0.1f32.sin(), 0.1f32.cos()],
        ..Default::default()
    });

    // At x=0, y=0.625 rotated by +0.2 rad around Z: y' = 0.625 * cos(0.2), x' = -0.625 * sin(0.2).
    // Closest point on GridA ([0..1], 0, [0..1]) is (0, 0, z), so distance = 0.625!
    let full = measure_node_pair(&sg, "GridA", "GridB", MeasureOptions::default()).unwrap();
    let sc = full.surface_clearance.unwrap();
    assert!(sc.exact && !sc.truncated);
    assert!((sc.distance - 0.625).abs() < 1e-5, "got {}", sc.distance);
    assert!(
        sc.pair_tests < 20_000,
        "BVH should prune aggressively vs 1.56M naive pairs (did {} tests)",
        sc.pair_tests
    );

    // Tiny pair-test cap forces truncated upper bound.
    let trunc = measure_node_pair(
        &sg,
        "GridA",
        "GridB",
        MeasureOptions { max_tri_pair_tests: 10, ..Default::default() },
    )
    .unwrap();
    let tsc = trunc.surface_clearance.unwrap();
    assert!(!tsc.exact && tsc.truncated);
    assert!(tsc.pair_tests <= 10);
    assert!(tsc.distance >= tsc.aabb_lower_bound - 1e-9);

    // Tiny per-side triangle cap also reports truncated.
    let tcap = measure_node_pair(
        &sg,
        "GridA",
        "GridB",
        MeasureOptions { max_tris_per_side: 5, ..Default::default() },
    )
    .unwrap();
    assert!(!tcap.surface_clearance.unwrap().exact && tcap.surface_clearance.unwrap().truncated);
}

#[test]
fn test_measure_across_js_html_raw_quantized_and_meshopt_glb() {
    let js = r#"
        const light = new THREE.DirectionalLight(0xffffff, 1.5);
        light.position.set(2, 4, 3);
        scene.add(light);
        const door = new THREE.Mesh(
            new THREE.BoxGeometry(0.9, 2.1, 0.08),
            new THREE.MeshStandardMaterial({ color: 0x997755 })
        );
        door.name = 'FrontDoor';
        door.position.set(0.0, 1.05, 0.0);
        scene.add(door);

        const win = new THREE.Mesh(
            new THREE.BoxGeometry(1.2, 1.2, 0.08),
            new THREE.MeshStandardMaterial({ color: 0x88ccff })
        );
        win.name = 'SideWindow';
        win.position.set(1.55, 1.5, 0.0);
        scene.add(win);
    "#;
    let html = format!(
        "<!doctype html><three-live capabilities=\"scripts\"><script type=\"text/three\">{}</script></three-live>",
        js
    );
    let raw_glb = transcode_three_to_glb(js).expect("raw glb");
    let quant_glb = compress_glb(&raw_glb, GlbCompression::Quantize).expect("quant glb");
    let meshopt_glb = compress_glb(&raw_glb, GlbCompression::Meshopt).expect("meshopt glb");

    // FrontDoor x: [-0.45..0.45], SideWindow x: [0.95..2.15] -> exact gap 0.50 m, top both 2.10 m!
    for (label, bytes, fname) in [
        ("js", js.as_bytes(), "room.js"),
        ("html", html.as_bytes(), "room.html"),
        ("raw_glb", raw_glb.as_slice(), "room.glb"),
        ("quant_glb", quant_glb.as_slice(), "room_q.glb"),
        ("meshopt_glb", meshopt_glb.as_slice(), "room_m.glb"),
    ] {
        let sg = load_scene_from_bytes(bytes, fname).unwrap_or_else(|e| panic!("{}: {}", label, e));
        let m = measure_node_pair(&sg, "FrontDoor", "SideWindow", MeasureOptions::default())
            .unwrap_or_else(|e| panic!("{}: {}", label, e));
        let sc = m.surface_clearance.unwrap();
        assert!(
            (sc.distance - 0.50).abs() < 2e-3,
            "{}: expected ~0.50 m clearance, got {}",
            label,
            sc.distance
        );
        let al = m.alignment.unwrap();
        assert!(al.head_datum_aligned, "{}: expected head aligned, got {:?}", label, al);
        assert!(
            (al.bottom_delta - 0.90).abs() < 2e-3,
            "{}: bottom_delta={}",
            label,
            al.bottom_delta
        );
    }

    // Batch measurement helper
    let sg = load_scene_from_bytes(&raw_glb, "room.glb").unwrap();
    let batch = measure_node_pairs_batch(
        &sg,
        &[("FrontDoor".into(), "SideWindow".into()), ("SideWindow".into(), "FrontDoor".into())],
        MeasureOptions::default(),
    )
    .unwrap();
    assert_eq!(batch.len(), 2);
    assert!((batch[0].surface_clearance.unwrap().distance - 0.50).abs() < 1e-5);
    assert!((batch[1].alignment.unwrap().bottom_delta - (-0.90)).abs() < 1e-5);
}

// ===========================================================================
// Part B — GLB Validation (`TL100–TL606`) Tests
// ===========================================================================

#[test]
fn test_validate_glb_clean_meshopt_and_corrupt() {
    let js = r#"
        const sun = new THREE.DirectionalLight(0xffffff, 1.5);
        sun.position.set(2, 4, 3);
        scene.add(sun);
        const cube = new THREE.Mesh(
            new THREE.BoxGeometry(1, 1, 1),
            new THREE.MeshStandardMaterial({ color: 0xcccccc, roughness: 0.5 })
        );
        cube.name = 'CleanCube';
        cube.position.set(0, 0.5, 0);
        scene.add(cube);
    "#;
    let glb = transcode_three_to_glb(js).unwrap();
    let meshopt = compress_glb(&glb, GlbCompression::Meshopt).unwrap();

    let rep = validate_and_lint_glb(&glb, "clean.glb", 1.0);
    assert!(rep.valid, "clean GLB must be valid: {:?}", rep.diagnostics);
    assert_eq!(rep.summary.as_ref().unwrap().mesh_count, 1);

    let mrep = validate_and_lint_glb(&meshopt, "meshopt.glb", 1.0);
    assert!(mrep.valid, "meshopt GLB must be valid: {:?}", mrep.diagnostics);

    // Truncated / corrupt / invalid magic inputs never panic and emit TL100.
    for (label, bad) in [
        ("empty", &b""[..]),
        ("short_magic", &b"glTF\x02\x00"[..]),
        ("bad_magic", &b"NOPE0000000000000000"[..]),
        ("truncated_glb", &glb[..glb.len().min(32)]),
    ] {
        let r = validate_and_lint_glb(bad, "bad.glb", 0.5);
        assert!(!r.valid, "{} must be invalid", label);
        assert!(
            r.diagnostics.iter().any(|d| d.code == "TL100" && d.severity == "error"),
            "{}: expected TL100, got {:?}",
            label,
            r.diagnostics
        );
    }
}

#[test]
fn test_validate_glb_tl1xx_structural_ext_uri_quotas_and_webp() {
    // 1. Unsupported extensionsRequired + OOB accessor/image + NaN POSITION + cycle + external URI + WebP without fallback
    let broken = minimal_tri_glb(|gltf, bin| {
        // Put NaN in vertex 0 X
        bin[0..4].copy_from_slice(&f32::NAN.to_le_bytes());
        gltf["extensionsRequired"] = json!(["EXT_nonexistent_required_ext"]);
        gltf["extensionsUsed"] = json!(["EXT_nonexistent_required_ext", "EXT_texture_webp"]);
        gltf["images"] = json!([
            { "uri": "https://example.com/tex.png" },
            { "bufferView": 99, "mimeType": "image/webp" }
        ]);
        gltf["textures"] = json!([
            { "extensions": { "EXT_texture_webp": { "source": 1 } } }
        ]);
        gltf["nodes"].as_array_mut().unwrap().push(json!({
            "name": "ZeroScaleNode",
            "mesh": 0,
            "scale": [1.0, 0.0, 1.0],
            "children": [1]
        }));
        gltf["materials"][0]["extras"] = json!({ "tsl": { "version": 99 } });
    });
    let (_, diags) = validate_glb_bytes(&broken);
    let codes: Vec<&str> = diags.iter().map(|d| d.code.as_str()).collect();
    assert!(codes.contains(&"TL100"), "expected TL100 in {:?}", diags);
    assert!(codes.contains(&"TL103"), "expected TL103 external URI in {:?}", diags);
    assert!(codes.contains(&"TL114"), "expected TL114 WebP portability in {:?}", diags);
    assert!(codes.contains(&"TL304"), "expected TL304 zero-scale in {:?}", diags);
    assert!(codes.contains(&"TL501"), "expected TL501 bad TSL in {:?}", diags);
    assert!(diags.iter().any(|d| d.message.contains("NaN")));
    assert!(diags.iter().any(|d| d.message.contains("Cycle")));
    assert!(diags.iter().any(|d| d.message.contains("EXT_nonexistent_required_ext")));

    // 2. Oversized PNG texture header -> TL105 under strict, TL108 under relaxed studio (4096)
    let big_png = make_fake_png_header(3072, 3072);
    let tex_glb = minimal_tri_glb(|gltf, bin| {
        let off = bin.len();
        bin.extend_from_slice(&big_png);
        gltf["buffers"][0]["byteLength"] = json!(bin.len());
        gltf["bufferViews"].as_array_mut().unwrap().push(json!({
            "buffer": 0,
            "byteOffset": off,
            "byteLength": big_png.len()
        }));
        gltf["images"] = json!([{ "bufferView": 1, "mimeType": "image/png" }]);
        gltf["textures"] = json!([{ "source": 0 }]);
    });
    let strict_rep = with_limits(CompilerLimits::strict(), || {
        validate_and_lint_glb(&tex_glb, "bigtex.glb", 0.5)
    });
    assert!(!strict_rep.valid);
    assert!(
        strict_rep.diagnostics.iter().any(|d| d.code == "TL105" && d.message.contains("3072x3072")),
        "expected TL105 texture dim, got {:?}",
        strict_rep.diagnostics
    );
    let studio_rep = with_limits(CompilerLimits::studio(), || {
        validate_and_lint_glb(&tex_glb, "bigtex.glb", 0.5)
    });
    assert!(studio_rep.valid, "3072px fits studio 4096: {:?}", studio_rep.diagnostics);
    assert!(
        studio_rep
            .diagnostics
            .iter()
            .any(|d| d.code == "TL108" && d.message.contains("textureDim")),
        "expected TL108 portability warning, got {:?}",
        studio_rep.diagnostics
    );
}

#[test]
fn test_validate_glb_tl2xx_xr_traits_tl3xx_spatial_tl6xx_a11y_and_tl4xx_html() {
    // Rich broken GLB covering TL201, TL202, TL203, TL204, TL205, TL206, TL305, TL307, TL601, TL604, TL605.
    let glb = minimal_tri_glb(|gltf, _bin| {
        gltf["asset"]["extras"] = json!({
            "xr": {
                "moods": {
                    "__proto__": {},
                    "badMood": "not-an-object"
                }
            }
        });
        gltf["scenes"][0]["extras"] = json!({
            "xr": {
                "fog": "not-a-valid-fog-spec",
                "sky": "neon-void",
                "solar": { "latitude": 123.0 }
            }
        });
        gltf["materials"][0]["pbrMetallicRoughness"] = json!({
            "baseColorFactor": [0.02, 0.02, 0.02, 1.0],
            "metallicFactor": 0.9,
            "roughnessFactor": 0.3
        });
        gltf["materials"][0]["extras"] = json!({
            "xr": {
                "material": {
                    "deferred": true,
                    "preset": "not_a_real_preset",
                    "prompt": "   "
                },
                "lightMapMoods": {
                    "night": { "index": 42, "intensity": -1.0 }
                }
            }
        });
        gltf["extensions"] = json!({
            "KHR_lights_punctual": {
                "lights": [{
                    "name": "Lamp0",
                    "type": "point",
                    "extras": { "xr": { "lightRole": "invalid-role", "moods": 123 } }
                }]
            },
            "KHR_interactivity": {
                "graphs": [{
                    "declarations": [{ "op": "event/onSelect" }, { "op": "pointer/set" }],
                    "nodes": [
                        { "declaration": 0, "configuration": { "nodeIndex": { "value": [0] } } },
                        { "declaration": 1, "configuration": { "pointer": { "value": ["/nodes/77/translation"] } } }
                    ]
                }]
            }
        });
        // Make node 0 & mesh 0 unnamed, floating at y=+1.0, dark metallic, with multiple XR schema issues.
        gltf["meshes"][0]["name"] = json!("");
        gltf["nodes"][0] = json!({
            "name": "",
            "mesh": 0,
            "translation": [0.0, 1.0, 0.0],
            "extras": {
                "xr": {
                    "grab": true,
                    "grabbable": true,
                    "fiziks": true,
                    "tap": true,
                    "interact": "teleporter",
                    "orbit": { "target": "DoesNotExist", "speed": 5.0 },
                    "splatUrl": "javascript:alert(1)"
                }
            }
        });
    });

    let rep = validate_and_lint_glb(&glb, "xr_broken.glb", 1.0);
    assert!(!rep.valid, "TL203 must mark report invalid");
    let has = |code: &str| rep.diagnostics.iter().any(|d| d.code == code);
    for code in
        ["TL201", "TL202", "TL203", "TL204", "TL205", "TL206", "TL307", "TL601", "TL604", "TL605"]
    {
        assert!(has(code), "missing {} in diagnostics: {:#?}", code, rep.diagnostics);
    }

    // Separate GLB with 0 lights triggers TL305 (unlit dark metallic) & TL105 vertex quota.
    let unlit_glb = minimal_tri_glb(|gltf, _| {
        gltf["materials"][0]["pbrMetallicRoughness"] = json!({
            "baseColorFactor": [0.05, 0.05, 0.05, 1.0],
            "metallicFactor": 0.9,
            "roughnessFactor": 0.2
        });
    });
    let unlit_rep = validate_and_lint_glb(&unlit_glb, "unlit.glb", 0.1);
    assert!(unlit_rep.diagnostics.iter().any(|d| d.code == "TL305"));

    let mut tiny_vert_lim = CompilerLimits::strict();
    tiny_vert_lim.max_vertices = 2;
    let v_rep = with_limits(tiny_vert_lim, || validate_and_lint_glb(&unlit_glb, "verts.glb", 0.1));
    assert!(
        !v_rep.valid
            && v_rep
                .diagnostics
                .iter()
                .any(|d| d.code == "TL105" && d.message.contains("vertices"))
    );

    // Also verify TL301 (empty scene), TL303 (offscreen), TL308 (z-fighting), and TL311 (solar).
    let empty_glb = build_glb(&json!({ "asset": { "version": "2.0" } }), &[]);
    let empty_rep = validate_and_lint_glb(&empty_glb, "empty.glb", 0.1);
    assert!(!empty_rep.valid && empty_rep.diagnostics.iter().any(|d| d.code == "TL301"));

    let offscreen_glb = minimal_tri_glb(|gltf, _| {
        gltf["nodes"][0]["translation"] = json!([50.0, 0.0, 0.0]);
    });
    let off_rep = validate_and_lint_glb(&offscreen_glb, "offscreen.glb", 0.1);
    assert!(off_rep.diagnostics.iter().any(|d| d.code == "TL303"));

    let zfight_js = r#"
        const sun = new THREE.DirectionalLight(0xffffff, 1.5);
        sun.position.set(-10, 2, -10);
        scene.add(sun);
        const a = new THREE.Mesh(new THREE.BoxGeometry(2, 0.1, 2), new THREE.MeshStandardMaterial({ color: 0xcc8844 }));
        a.name = 'SlabA';
        a.position.set(0, 0.05, 0);
        scene.add(a);
        const b = new THREE.Mesh(new THREE.BoxGeometry(2, 0.1, 2), new THREE.MeshStandardMaterial({ color: 0x4488cc }));
        b.name = 'SlabB';
        b.position.set(0.1, 0.051, 0);
        scene.add(b);
    "#;
    let raw_zf = transcode_three_to_glb(zfight_js).unwrap();
    let (mut zf_gltf, zf_bin) = split_glb(&raw_zf);
    zf_gltf["scenes"][0]["extras"] = json!({
        "xr": { "solar": { "latitude": 45.0, "date": "2026-12-21", "timeOfDay": 9.0 } }
    });
    let zf_glb = build_glb(&zf_gltf, &zf_bin);
    let zf_rep = validate_and_lint_glb(&zf_glb, "zf.glb", 0.2);
    assert!(
        zf_rep.diagnostics.iter().any(|d| d.code == "TL308"),
        "expected TL308: {:?}",
        zf_rep.diagnostics
    );
    assert!(
        zf_rep.diagnostics.iter().any(|d| d.code == "TL311"),
        "expected TL311: {:?}",
        zf_rep.diagnostics
    );

    // Confirm HTML TL401/TL402 continue working seamlessly alongside GLB validation.
    let bad_html = "<three-live xr-hands><script type=\"text/three\">scene.add(new THREE.Mesh(new THREE.BoxGeometry(1,1,1)));</script></three-live>";
    let html_rep = validate_and_lint_scene(bad_html, "page.html", 0.5);
    assert!(html_rep.diagnostics.iter().any(|d| d.code == "TL401"));
    assert!(html_rep.diagnostics.iter().any(|d| d.code == "TL402"));
}

#[test]
fn test_glb_bounds_ignore_extras_preserved_in_read_glb() {
    let glb = minimal_tri_glb(|gltf, _| {
        gltf["nodes"] = json!([
            { "name": "GroupRoot", "children": [1, 2] },
            { "name": "SolidPart", "mesh": 0, "translation": [0.0, 0.0, 0.0] },
            { "name": "HelperPart", "mesh": 0, "translation": [100.0, 0.0, 0.0], "extras": { "boundsIgnore": true } }
        ]);
        gltf["scenes"][0]["nodes"] = json!([0]);
    });
    let sg = load_scene_from_bytes(&glb, "bi.glb").unwrap();
    let m = measure_node(&sg, "GroupRoot", 0, MeasureOptions::default()).unwrap();
    assert_eq!(m.node.mesh_node_count, 1);
    assert!(m.node.aabb.unwrap().max[0] <= 1.001);
}

// ===========================================================================
// Part C — MCP & CLI End-to-End Tests
// ===========================================================================

#[test]
fn test_mcp_measure_and_validate_glb_base64() {
    // 1. tools/list schema verification
    let list_resp =
        handle_mcp_request(&json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" })).unwrap();
    let tools = list_resp["result"]["tools"].as_array().unwrap();
    let val_tool = tools.iter().find(|t| t["name"] == "three_live_validate").unwrap();
    assert!(val_tool["inputSchema"]["properties"]["glbBase64"].is_object());
    let meas_tool = tools.iter().find(|t| t["name"] == "three_live_measure").unwrap();
    assert!(meas_tool["inputSchema"]["properties"]["glbBase64"].is_object());
    assert!(meas_tool["inputSchema"]["properties"]["pairs"].is_object());

    let code = r#"
        const l = new THREE.DirectionalLight(0xffffff, 1.5);
        l.position.set(1, 3, 2);
        scene.add(l);
        const a = new THREE.Mesh(new THREE.BoxGeometry(1, 2.1, 1), new THREE.MeshStandardMaterial({ color: 0xdddddd }));
        a.name = 'Door';
        a.position.set(0, 1.05, 0);
        scene.add(a);
        const b = new THREE.Mesh(new THREE.BoxGeometry(1, 1.2, 1), new THREE.MeshStandardMaterial({ color: 0xdddddd }));
        b.name = 'Window';
        b.position.set(2.25, 1.5, 0);
        scene.add(b);
        const c = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ color: 0xdddddd }));
        c.name = 'FarBox';
        c.position.set(8.0, 0.5, 0);
        scene.add(c);
    "#;
    let glb = transcode_three_to_glb(code).unwrap();
    let meshopt_glb = compress_glb(&glb, GlbCompression::Meshopt).unwrap();
    let glb_b64 = encode_base64(&glb);
    let data_uri_b64 = format!("data:model/gltf-binary;base64,{}", encode_base64(&meshopt_glb));

    // 2. three_live_measure via code (pair)
    let (res, is_err) =
        mcp_call("three_live_measure", json!({ "code": code, "from": "Door", "to": "Window" }));
    assert!(!is_err, "unexpected error: {}", res);
    assert_eq!(res["mode"], "pair");
    assert!((res["surfaceClearance"]["distance"].as_f64().unwrap() - 1.25).abs() < 1e-5);
    assert_eq!(res["alignment"]["headDatumAligned"], true);

    // 3. three_live_measure via glbBase64 data URI (meshopt) + batch pairs
    let (bres, b_err) = mcp_call(
        "three_live_measure",
        json!({
            "glbBase64": data_uri_b64,
            "pairs": [
                { "from": "Door", "to": "Window" },
                { "from": "Window", "to": "FarBox" }
            ]
        }),
    );
    assert!(!b_err, "unexpected error: {}", bres);
    assert_eq!(bres["mode"], "batch");
    assert_eq!(bres["count"], 2);
    assert!(
        (bres["pairs"][0]["surfaceClearance"]["distance"].as_f64().unwrap() - 1.25).abs() < 2e-3
    );
    assert!(
        (bres["pairs"][1]["surfaceClearance"]["distance"].as_f64().unwrap() - 4.75).abs() < 2e-3
    );

    // 4. three_live_measure nearest & list
    let (nres, n_err) = mcp_call(
        "three_live_measure",
        json!({ "glbBase64": glb_b64, "from": "Door", "nearest": 2, "aabbOnly": true }),
    );
    assert!(!n_err);
    assert_eq!(nres["nearest"][0]["node"]["name"], "Window");
    assert_eq!(nres["nearest"][1]["node"]["name"], "FarBox");
    assert!(nres["nearest"][0]["surfaceClearance"].is_null());

    let (lres, l_err) = mcp_call("three_live_measure", json!({ "glbBase64": glb_b64 }));
    assert!(!l_err && lres["mode"] == "list" && lres["geometryNodes"] == 3);

    // 5. Reject > 64 pairs
    let too_many: Vec<Value> = (0..65).map(|_| json!({ "from": "Door", "to": "Window" })).collect();
    let (t_res, t_err) =
        mcp_call("three_live_measure", json!({ "glbBase64": glb_b64, "pairs": too_many }));
    assert!(t_err && t_res["text"].as_str().unwrap_or("").contains("maximum 64"));

    // 6. Reject oversized glbBase64 under active_limits().max_heap_bytes
    let mut tiny = CompilerLimits::strict();
    tiny.max_heap_bytes = 64;
    let (o_res, o_err) = with_limits(tiny, || {
        mcp_call("three_live_measure", json!({ "glbBase64": glb_b64, "from": "Door" }))
    });
    assert!(o_err && o_res["text"].as_str().unwrap_or("").contains("exceeds active limit"));

    // 7. three_live_validate with glbBase64 (clean, XR-invalid, corrupt)
    let (v_ok, v_ok_err) = mcp_call("three_live_validate", json!({ "glbBase64": glb_b64 }));
    assert!(!v_ok_err && v_ok["valid"] == true, "got: {}", v_ok);

    let bad_glb = minimal_tri_glb(|gltf, _| {
        gltf["nodes"][0]["extras"] =
            json!({ "xr": { "splatUrl": "http://insecure.example/a.splat" } });
    });
    let (v_bad, v_bad_err) =
        mcp_call("three_live_validate", json!({ "glbBase64": encode_base64(&bad_glb) }));
    assert!(v_bad_err && v_bad["valid"] == false);
    assert!(v_bad["diagnostics"].as_array().unwrap().iter().any(|d| d["code"] == "TL203"));

    let (v_corrupt, v_corrupt_err) =
        mcp_call("three_live_validate", json!({ "glbBase64": encode_base64(b"not-a-glb") }));
    assert!(v_corrupt_err && v_corrupt["valid"] == false);
    assert!(v_corrupt["diagnostics"].as_array().unwrap().iter().any(|d| d["code"] == "TL100"));
}

#[test]
fn test_cli_measure_and_validate_glb_subprocesses() {
    let bin = env!("CARGO_BIN_EXE_three-live-cli");
    let dir = std::env::temp_dir().join(format!("tl_f2_cli_{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();

    let js = r#"
        const l = new THREE.DirectionalLight(0xffffff, 1.5);
        l.position.set(1, 3, 2);
        scene.add(l);
        const a = new THREE.Mesh(new THREE.BoxGeometry(1, 2.1, 1), new THREE.MeshStandardMaterial({ color: 0xdddddd }));
        a.name = 'Door';
        a.position.set(0, 1.05, 0);
        scene.add(a);
        const b = new THREE.Mesh(new THREE.BoxGeometry(1, 1.2, 1), new THREE.MeshStandardMaterial({ color: 0xdddddd }));
        b.name = 'Window';
        b.position.set(1.4, 1.5, 0);
        scene.add(b);
    "#;
    let raw_glb = transcode_three_to_glb(js).unwrap();
    let meshopt_glb = compress_glb(&raw_glb, GlbCompression::Meshopt).unwrap();
    let (mut bad_gltf, bad_bin) = split_glb(&raw_glb);
    bad_gltf["extensionsRequired"] = json!(["EXT_unsupported_cli_test"]);
    let bad_glb = build_glb(&bad_gltf, &bad_bin);

    let glb_path = dir.join("scene.glb");
    let meshopt_path = dir.join("scene_meshopt.glb");
    let bad_path = dir.join("bad.glb");
    let corrupt_path = dir.join("corrupt.glb");
    fs::write(&glb_path, &raw_glb).unwrap();
    fs::write(&meshopt_path, &meshopt_glb).unwrap();
    fs::write(&bad_path, &bad_glb).unwrap();
    fs::write(&corrupt_path, b"garbage-bytes-not-gltf").unwrap();

    // validate clean .glb -> exit 0, valid JSON
    let out = Command::new(bin)
        .args(["validate", glb_path.to_str().unwrap(), "--json"])
        .output()
        .unwrap();
    assert!(out.status.success(), "stderr: {}", String::from_utf8_lossy(&out.stderr));
    let vj: Value = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(vj["valid"], true);

    // validate meshopt .glb -> exit 0
    let mout = Command::new(bin)
        .args(["validate", meshopt_path.to_str().unwrap(), "--json"])
        .output()
        .unwrap();
    assert!(mout.status.success(), "stderr: {}", String::from_utf8_lossy(&mout.stderr));

    // validate unsupported extensionsRequired .glb -> exit 1 + TL100
    let bout = Command::new(bin)
        .args(["validate", bad_path.to_str().unwrap(), "--json"])
        .output()
        .unwrap();
    assert!(!bout.status.success());
    let bj: Value = serde_json::from_slice(&bout.stdout).unwrap();
    assert_eq!(bj["valid"], false);
    assert!(bj["diagnostics"].as_array().unwrap().iter().any(|d| d["code"] == "TL100"));

    // validate corrupt .glb (no glTF magic, .glb ext) -> exit 1 + structured TL100 JSON
    let cout = Command::new(bin)
        .args(["validate", corrupt_path.to_str().unwrap(), "--json"])
        .output()
        .unwrap();
    assert!(!cout.status.success());
    let cj: Value = serde_json::from_slice(&cout.stdout).unwrap();
    assert!(cj["diagnostics"].as_array().unwrap().iter().any(|d| d["code"] == "TL100"));

    // measure --from Door --to Window --json
    let meas = Command::new(bin)
        .args([
            "measure",
            meshopt_path.to_str().unwrap(),
            "--from",
            "Door",
            "--to",
            "Window",
            "--json",
        ])
        .output()
        .unwrap();
    assert!(meas.status.success(), "stderr: {}", String::from_utf8_lossy(&meas.stderr));
    let mj: Value = serde_json::from_slice(&meas.stdout).unwrap();
    assert!((mj["surfaceClearance"]["distance"].as_f64().unwrap() - 0.40).abs() < 2e-3);
    assert_eq!(mj["alignment"]["headDatumAligned"], true);

    // measure --list-nodes (human text)
    let list_out = Command::new(bin)
        .args(["measure", glb_path.to_str().unwrap(), "--list-nodes"])
        .output()
        .unwrap();
    assert!(list_out.status.success());
    let txt = String::from_utf8_lossy(&list_out.stdout);
    assert!(txt.contains("Door") && txt.contains("Window"));

    let _ = fs::remove_dir_all(&dir);
}
