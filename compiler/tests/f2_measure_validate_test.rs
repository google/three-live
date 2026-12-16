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
                    "draggable": true,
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

// ===========================================================================
// Adversarial Audit Regression Tests (P0-1..P0-5, P1-1..P1-10, P2)
// ===========================================================================

#[test]
fn test_p0_1_and_p1_2_image_data_uri_utf8_boundary_ktx2_and_multiline_base64() {
    // P0-1: Multi-byte UTF-8 character straddling byte offset 87380 ((65536/3)*4) must not panic.
    let mut utf8_uri = String::from("data:image/png;base64,");
    utf8_uri.extend(std::iter::repeat('A').take(87_379));
    utf8_uri.push('🚀'); // 4-byte UTF-8 spanning bytes 87379..87383
    utf8_uri.push_str("AAAA");
    let utf8_glb = minimal_tri_glb(|gltf, _| {
        gltf["images"] = json!([{ "uri": utf8_uri }]);
    });
    let _ = validate_and_lint_glb(&utf8_glb, "utf8_boundary.glb", 0.1);

    // P1-2a: 9 MiB KTX2 data: URI (detected via KTX2 magic even under generic MIME) -> TL105.
    let mut ktx2_bytes = vec![0u8; 9 * 1024 * 1024];
    ktx2_bytes[..12].copy_from_slice(b"\xABKTX 20\xBB\r\n\x1A\n");
    let ktx2_uri = format!("data:application/octet-stream;base64,{}", encode_base64(&ktx2_bytes));
    let ktx2_glb = minimal_tri_glb(|gltf, _| {
        gltf["images"] = json!([{ "uri": ktx2_uri }]);
    });
    let ktx2_rep = validate_and_lint_glb(&ktx2_glb, "big_ktx2.glb", 0.1);
    assert!(
        ktx2_rep
            .diagnostics
            .iter()
            .any(|d| d.code == "TL105" && d.message.to_ascii_lowercase().contains("ktx2")),
        "expected TL105 KTX2 size error, got: {:#?}",
        ktx2_rep.diagnostics
    );

    // P1-2b: Multi-line base64 (76-char lines + >64 KiB payload) encoding 3072x3072 PNG -> TL105.
    let mut big_png = make_fake_png_header(3072, 3072);
    big_png.resize(80 * 1024, 0u8);
    let raw_b64 = encode_base64(&big_png);
    let mut multiline = String::with_capacity(raw_b64.len() + raw_b64.len() / 76 + 32);
    multiline.push_str("DATA:IMAGE/PNG;BASE64,\n");
    for chunk in raw_b64.as_bytes().chunks(76) {
        multiline.push_str(std::str::from_utf8(chunk).unwrap());
        multiline.push('\n');
    }
    let ml_glb = minimal_tri_glb(|gltf, _| {
        gltf["images"] = json!([{ "uri": multiline }]);
    });
    let ml_rep = validate_and_lint_glb(&ml_glb, "multiline_png.glb", 0.1);
    assert!(
        ml_rep.diagnostics.iter().any(|d| d.code == "TL105" && d.message.contains("3072")),
        "expected TL105 3072x3072 PNG error, got: {:#?}",
        ml_rep.diagnostics
    );

    // P2: Zero-dimension PNG (0x0) emits TL100.
    let zero_png = make_fake_png_header(0, 0);
    let zero_glb = minimal_tri_glb(|gltf, _| {
        gltf["images"] =
            json!([{ "uri": format!("data:image/png;base64,{}", encode_base64(&zero_png)) }]);
    });
    let zero_rep = validate_and_lint_glb(&zero_glb, "zero_png.glb", 0.1);
    assert!(
        zero_rep.diagnostics.iter().any(|d| d.code == "TL100"),
        "expected TL100 for 0x0 image, got: {:#?}",
        zero_rep.diagnostics
    );
}

#[test]
fn test_p0_2_and_p1_4_accessor_overflow_buffer_view_bounds_and_meshopt_uri() {
    // P0-2: u64::MAX - 5 byteOffset must not overflow or panic, must emit TL100.
    let ovf_glb = minimal_tri_glb(|gltf, _| {
        gltf["accessors"][0]["byteOffset"] = json!(u64::MAX - 5);
    });
    let ovf_rep = validate_and_lint_glb(&ovf_glb, "acc_overflow.glb", 0.1);
    assert!(!ovf_rep.valid && ovf_rep.diagnostics.iter().any(|d| d.code == "TL100"));

    // P1-4a: Negative byteOffset / byteStride emit TL100.
    let neg_glb = minimal_tri_glb(|gltf, _| {
        gltf["accessors"][0]["byteOffset"] = json!(-4);
        gltf["bufferViews"][0]["byteStride"] = json!(-12);
    });
    let neg_rep = validate_and_lint_glb(&neg_glb, "neg_offsets.glb", 0.1);
    assert!(neg_rep.diagnostics.iter().filter(|d| d.code == "TL100").count() >= 2);

    // P1-4b: bufferView exceeding buffers[0].byteLength even when BIN has extra bytes -> TL100.
    let bv_glb = minimal_tri_glb(|gltf, bin| {
        bin.extend_from_slice(&[0u8; 16]);
        gltf["buffers"][0]["byteLength"] = json!(24);
    });
    let bv_rep = validate_and_lint_glb(&bv_glb, "bv_exceeds_declared_buf0.glb", 0.1);
    assert!(
        bv_rep.diagnostics.iter().any(|d| d.code == "TL100"),
        "expected TL100 when bufferView exceeds buffers[0].byteLength: {:#?}",
        bv_rep.diagnostics
    );

    // P1-4c: data: URI buffer whose decoded bytes are shorter than declared byteLength -> TL100.
    let short_data_glb = minimal_tri_glb(|gltf, _| {
        gltf["buffers"] = json!([
            { "byteLength": 36 },
            { "byteLength": 64, "uri": "data:application/octet-stream;base64,AAAA" }
        ]);
        gltf["bufferViews"].as_array_mut().unwrap().push(json!({
            "buffer": 1,
            "byteOffset": 0,
            "byteLength": 32
        }));
    });
    let sd_rep = validate_and_lint_glb(&short_data_glb, "short_data_buf.glb", 0.1);
    assert!(
        sd_rep.diagnostics.iter().any(|d| d.code == "TL100"),
        "expected TL100 for short data URI buffer: {:#?}",
        sd_rep.diagnostics
    );

    // P2: External buffers[*].uri flagged with TL103 even before meshopt decompression runs.
    let ext_meshopt = minimal_tri_glb(|gltf, _| {
        gltf["extensionsUsed"] = json!(["EXT_meshopt_compression"]);
        gltf["buffers"][0]["uri"] = json!("https://external.example/payload.bin");
    });
    let em_rep = validate_and_lint_glb(&ext_meshopt, "ext_meshopt.glb", 0.1);
    assert!(
        em_rep.diagnostics.iter().any(|d| d.code == "TL103"),
        "expected TL103 before meshopt decompression: {:#?}",
        em_rep.diagnostics
    );

    // P2: Zero-scale basis column in node matrix emits TL304; non-finite f32 translation emits TL100.
    let mat_glb = minimal_tri_glb(|gltf, _| {
        gltf["nodes"] = json!([
            {
                "name": "ZeroColMatrix",
                "mesh": 0,
                "matrix": [0.0, 0.0, 0.0, 0.0,  0.0, 1.0, 0.0, 0.0,  0.0, 0.0, 1.0, 0.0,  0.0, 0.0, 0.0, 1.0]
            },
            {
                "name": "InfTrans",
                "translation": [1.0e39, 0.0, 0.0]
            }
        ]);
        gltf["scenes"][0]["nodes"] = json!([0, 1]);
    });
    let mat_rep = validate_and_lint_glb(&mat_glb, "bad_xform.glb", 0.1);
    assert!(mat_rep.diagnostics.iter().any(|d| d.code == "TL304"), "{:#?}", mat_rep.diagnostics);
    assert!(mat_rep.diagnostics.iter().any(|d| d.code == "TL100"), "{:#?}", mat_rep.diagnostics);
}

#[test]
fn test_p0_3_skinny_coplanar_triangles_no_false_intersection() {
    let mut sg = SceneGraph::default();
    // Case 1: Skinny coplanar triangle at x=[0..1] vs triangle 499 m away at x=[500..501].
    sg.meshes.push(make_raw_mesh(
        "SkinnyNear",
        vec![[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 0.0, 1e-16]],
        vec![0, 1, 2],
    ));
    sg.meshes.push(make_raw_mesh(
        "TriFar",
        vec![[500.0, 0.0, 0.0], [501.0, 0.0, 0.0], [500.0, 0.0, 1.0]],
        vec![0, 1, 2],
    ));
    // Case 2: Overlapping AABBs with tiny coplanar diagonal tri (area2 = 1e-17) where fixed 1e-12
    // cross-product epsilon previously reported a false intersection.
    sg.meshes.push(make_raw_mesh(
        "TinyDiag",
        vec![[0.0, 0.0, 0.0], [1e-6, 0.0, 1e-6], [0.0, 0.0, 1e-11]],
        vec![0, 1, 2],
    ));
    sg.meshes.push(make_raw_mesh(
        "TinyBeside",
        vec![[8e-7, 0.0, 0.0], [9e-7, 0.0, 0.0], [8e-7, 0.0, 1e-7]],
        vec![0, 1, 2],
    ));
    for (i, n) in ["SkinnyNear", "TriFar", "TinyDiag", "TinyBeside"].iter().enumerate() {
        sg.nodes.push(SceneNode { name: (*n).into(), mesh: Some(i), ..Default::default() });
    }

    let far = measure_node_pair(&sg, "SkinnyNear", "TriFar", MeasureOptions::default()).unwrap();
    let fsc = far.surface_clearance.unwrap();
    assert!(!fsc.intersecting, "500 m apart triangles must not intersect");
    assert!((fsc.distance - 499.0).abs() < 1e-4, "expected ~499.0, got {}", fsc.distance);

    let close =
        measure_node_pair(&sg, "TinyDiag", "TinyBeside", MeasureOptions::default()).unwrap();
    let csc = close.surface_clearance.unwrap();
    assert!(!csc.intersecting, "disjoint tiny coplanar triangles must not falsely intersect");
    let expected = 7e-7 / std::f64::consts::SQRT_2;
    assert!(
        (csc.distance - expected).abs() < 1e-8,
        "expected ~{:.3e}, got {:.3e}",
        expected,
        csc.distance
    );
}

#[test]
fn test_p0_4_truncated_bvh_searches_beyond_first_leaf_pair() {
    // Build MeshA with 40 triangles:
    // - Tris 0..16: thin diagonal strips in x=[0..2], y=[0..2] staying strictly near the y=x line
    //   so their AABB overlaps B's first triangle (at (0, 2) -> AABB dist = 0), while true surface
    //   distance is ~0.9+.
    // - Tris 16..32: cluster at x=[20..22], y=[0.0], where B has a close triangle at y=[0.20]
    //   (AABB dist = 0.20 > 0, so leaf pair #1 is the x=[0..2] pair, and leaf pair #2 is x=[20..22]).
    // - Tris 32..40: extra triangles at x=[100..108] so max_tris_per_side=32 sets from_truncated=true.
    let mut pos_a = Vec::new();
    let mut idx_a = Vec::new();
    let push_tri = |p: &mut Vec<[f32; 3]>, idx: &mut Vec<u32>, a, b, c| {
        let base = p.len() as u32;
        p.extend_from_slice(&[a, b, c]);
        idx.extend_from_slice(&[base, base + 1, base + 2]);
    };
    for i in 0..16 {
        let z = i as f32 * 0.01;
        // Diagonal strip along x - y = 0 from (0,0) to (2,2); distance from (0.1, 1.9) is 1.8/sqrt(2) ≈ 1.27.
        push_tri(&mut pos_a, &mut idx_a, [0.0, 0.0, z], [2.0, 2.0, z], [2.0, 1.95, z]);
    }
    for i in 0..16 {
        let z = i as f32 * 0.01;
        push_tri(&mut pos_a, &mut idx_a, [20.0, 0.0, z], [22.0, 0.0, z], [21.0, 0.0, z + 0.05]);
    }
    for i in 0..8 {
        let x = 100.0 + i as f32;
        push_tri(&mut pos_a, &mut idx_a, [x, 0.0, 0.0], [x + 0.5, 0.0, 0.0], [x, 0.0, 0.5]);
    }

    let mut pos_b = Vec::new();
    let mut idx_b = Vec::new();
    // Near cluster 1's AABB corner (0.1, 1.9): AABB dist = 0, surface dist ≈ 1.27.
    for i in 0..8 {
        let z = i as f32 * 0.01;
        push_tri(&mut pos_b, &mut idx_b, [0.05, 1.9, z], [0.1, 1.95, z], [0.05, 1.95, z + 0.01]);
    }
    // Near cluster 2: AABB dist = 0.20, true surface dist = 0.20.
    push_tri(&mut pos_b, &mut idx_b, [20.5, 0.2, 0.0], [21.5, 0.2, 0.0], [21.0, 0.2, 0.05]);

    // Variant B_hit: intersects cluster 2 at y=0.0.
    let mut pos_b_hit = pos_b.clone();
    let mut idx_b_hit = idx_b.clone();
    push_tri(
        &mut pos_b_hit,
        &mut idx_b_hit,
        [21.0, -0.5, 0.02],
        [21.0, 0.5, 0.02],
        [21.2, 0.0, 0.02],
    );

    let mut sg = SceneGraph::default();
    sg.meshes.push(make_raw_mesh("A", pos_a, idx_a));
    sg.meshes.push(make_raw_mesh("B", pos_b, idx_b));
    sg.meshes.push(make_raw_mesh("BHit", pos_b_hit, idx_b_hit));
    sg.nodes.push(SceneNode { name: "A".into(), mesh: Some(0), ..Default::default() });
    sg.nodes.push(SceneNode { name: "B".into(), mesh: Some(1), ..Default::default() });
    sg.nodes.push(SceneNode { name: "BHit".into(), mesh: Some(2), ..Default::default() });

    let opts =
        MeasureOptions { max_tris_per_side: 32, max_tri_pair_tests: 100_000, ..Default::default() };
    let res = measure_node_pair(&sg, "A", "B", opts).unwrap();
    let sc = res.surface_clearance.unwrap();
    assert!(sc.truncated && !sc.exact, "expected truncated=true, exact=false: {:?}", sc);
    assert!(
        (sc.distance - 0.20).abs() < 1e-4,
        "BVH must keep searching past first leaf pair even when input tris were capped; got {}",
        sc.distance
    );

    // Intersection discovered despite input truncation proves distance == 0 exactly.
    let hit = measure_node_pair(&sg, "A", "BHit", opts).unwrap().surface_clearance.unwrap();
    assert!(hit.truncated && hit.intersecting && hit.exact && hit.distance == 0.0, "{:?}", hit);
}

#[test]
fn test_p0_5_bounded_levenshtein_completes_quickly() {
    let huge_key = "x".repeat(10_000);
    let glb = minimal_tri_glb(|gltf, _| {
        gltf["nodes"][0]["extras"] = json!({ "xr": { huge_key: true } });
    });
    let t0 = std::time::Instant::now();
    let rep = validate_and_lint_glb(&glb, "huge_key.glb", 0.1);
    assert!(rep.diagnostics.iter().any(|d| d.code == "TL201"));
    assert!(t0.elapsed().as_secs() < 2, "validate took {:?}", t0.elapsed());

    let mut sg = SceneGraph::default();
    sg.meshes.push(make_box_mesh("B", 1.0, 1.0, 1.0));
    sg.nodes.push(SceneNode { name: "a".repeat(8_000), mesh: Some(0), ..Default::default() });
    let t1 = std::time::Instant::now();
    let err = resolve_node_target(&sg, &"b".repeat(8_000)).unwrap_err();
    assert!(err.contains("not found"));
    assert!(t1.elapsed().as_secs() < 2, "resolve took {:?}", t1.elapsed());
}

#[test]
fn test_p1_1_valid_exported_xr_traits_and_extensions_zero_false_positives() {
    let valid_png = make_fake_png_header(16, 16);
    let glb = minimal_tri_glb(|gltf, _| {
        gltf["extensionsUsed"] = json!([
            "MSFT_lod",
            "KHR_materials_diffuse_transmission",
            "EXT_lightmap",
            "EXT_texture_avif",
            "KHR_lights_punctual"
        ]);
        gltf["extensions"] = json!({
            "KHR_lights_punctual": {
                "lights": [{ "name": "Sun", "type": "directional" }]
            }
        });
        gltf["images"] = json!([{
            "uri": format!("DATA:IMAGE/PNG;BASE64,{}", encode_base64(&valid_png))
        }]);
        gltf["scenes"][0]["extras"] = json!({
            "xr": {
                "fog": "none",
                "lighting": "golden-hour",
                "bloom": {},
                "daylightControls": true,
                "solarEvent": "noon",
                "moods": {
                    "dusk": { "bloom": {}, "sky": {}, "fog": {} }
                }
            }
        });
        gltf["nodes"][0]["extras"] = json!({
            "xr": {
                "grab": true,
                "grabbable": true,
                "scale": { "min": 0.1, "max": 2.0 },
                "scalable": true,
                "outline": { "thickness": 2.5 },
                "follow": { "lazy": false, "distance": 50.0 },
                "gaze": { "dwellMs": 250 },
                "mobility": "static",
                "layer": "walls",
                "layers": ["arch"],
                "walkthrough": true,
                "noCollide": true,
                "id": "wall-1",
                "sectionCap": true,
                "lightMapRole": "interior",
                "lightMapIntensityScale": 0.8,
                "audio": { "src": null },
                "audioEmitter": "chimeLoop",
                "anchor": { "id": null },
                "anchorPersist": { "id": null },
                "integrity": { "group": null },
                "interact": null
            }
        });
    });
    let rep = validate_and_lint_glb(&glb, "valid_exported.glb", 0.1);
    assert!(rep.valid, "valid exported GLB failed: {:#?}", rep.diagnostics);
    let unexpected: Vec<_> = rep
        .diagnostics
        .iter()
        .filter(|d| {
            matches!(d.code.as_str(), "TL100" | "TL103" | "TL114" | "TL201" | "TL202" | "TL203")
        })
        .collect();
    assert!(unexpected.is_empty(), "spurious diagnostics on valid GLB: {:#?}", unexpected);

    // 3D hull outline thickness (0 < t < 0.25) is allowed; dead-zone 0.35 and gaze 150ms warn TL202;
    // standalone grabbable (without grab) still emits TL201.
    let hull_glb = minimal_tri_glb(|gltf, _| {
        gltf["nodes"][0]["extras"] = json!({
            "xr": { "outline": { "thickness": 0.05 } }
        });
    });
    let hull_rep = validate_and_lint_glb(&hull_glb, "hull.glb", 0.1);
    assert!(!hull_rep.diagnostics.iter().any(|d| d.code == "TL202"), "{:#?}", hull_rep.diagnostics);

    let warn_glb = minimal_tri_glb(|gltf, _| {
        gltf["nodes"][0]["extras"] = json!({
            "xr": {
                "grabbable": true,
                "outline": { "thickness": 0.35 },
                "gaze": { "dwellMs": 150 }
            }
        });
    });
    let warn_rep = validate_and_lint_glb(&warn_glb, "warn.glb", 0.1);
    assert!(warn_rep.diagnostics.iter().any(|d| d.code == "TL201"), "{:#?}", warn_rep.diagnostics);
    assert!(
        warn_rep.diagnostics.iter().filter(|d| d.code == "TL202").count() >= 2,
        "{:#?}",
        warn_rep.diagnostics
    );
}

#[test]
fn test_p1_5_empty_group_sibling_does_not_falsely_truncate() {
    let mut sg = SceneGraph::default();
    sg.meshes.push(make_box_mesh("Box", 1.0, 1.0, 1.0)); // exactly 12 triangles
    sg.nodes.push(SceneNode { name: "GroupA".into(), ..Default::default() });
    sg.nodes.push(SceneNode {
        name: "ChildMesh".into(),
        parent: Some(0),
        mesh: Some(0),
        ..Default::default()
    });
    sg.nodes.push(SceneNode {
        name: "TrailingEmpty".into(),
        parent: Some(0),
        ..Default::default()
    });
    sg.nodes.push(SceneNode {
        name: "Target".into(),
        mesh: Some(0),
        translation: [2.0, 0.0, 0.0],
        ..Default::default()
    });
    let opts = MeasureOptions { max_tris_per_side: 12, ..Default::default() };
    let sc = measure_node_pair(&sg, "GroupA", "Target", opts).unwrap().surface_clearance.unwrap();
    assert!(!sc.truncated && sc.exact, "trailing empty child must not set truncated: {:?}", sc);
    assert!((sc.distance - 1.0).abs() < 1e-5);
}

#[test]
fn test_p1_6_grounding_skips_downward_underside_and_clips_sloped_ramp() {
    let mut sg = SceneGraph::default();
    sg.meshes.push(make_box_mesh("Crate", 0.4, 0.4, 0.4));
    // Downward-facing (-Y) quad at y = 0.5, x = [0..2], z = [0..2].
    // e1 = (2,0,0), e2 = (0,0,2) -> e1 x e2 = (0, -4, 0) (downward -Y).
    sg.meshes.push(make_raw_mesh(
        "DownQuad",
        vec![[0.0, 0.5, 0.0], [2.0, 0.5, 0.0], [2.0, 0.5, 2.0], [0.0, 0.5, 2.0]],
        vec![0, 1, 2, 0, 2, 3],
    ));
    // Upward-facing sloped ramp: x=[10..12], y rises linearly from 0.0 (x=10) to 1.0 (x=12), z=[0..2].
    // e1 = (0,0,2), e2 = (2,1,0) -> e1 x e2 = (-2, +4, 0), ny/len = 4/sqrt(20) ≈ 0.894 >= 0.5.
    sg.meshes.push(make_raw_mesh(
        "SlopeRamp",
        vec![[10.0, 0.0, 0.0], [10.0, 0.0, 2.0], [12.0, 1.0, 2.0], [12.0, 1.0, 0.0]],
        vec![0, 1, 2, 0, 2, 3],
    ));

    // (a) Box resting over downward-facing underside -> NOT a valid support.
    sg.nodes.push(SceneNode {
        name: "CeilingUnderside".into(),
        mesh: Some(1),
        ..Default::default()
    });
    sg.nodes.push(SceneNode {
        name: "AboveUnderside".into(),
        mesh: Some(0),
        translation: [1.0, 0.7, 1.0], // min_y = 0.5
        ..Default::default()
    });
    // (b) Local upward-facing (+Y) quad mirrored across X with scale=[-1,1,1] (negative det):
    // glTF 2.0 flips winding on negative-det nodes, so outward front-face normal remains +Y.
    sg.meshes.push(make_raw_mesh(
        "UpQuad",
        vec![[0.0, 0.5, 0.0], [0.0, 0.5, 2.0], [2.0, 0.5, 2.0], [2.0, 0.5, 0.0]],
        vec![0, 1, 2, 0, 2, 3],
    ));
    sg.nodes.push(SceneNode {
        name: "MirroredFloor".into(),
        mesh: Some(3),
        translation: [-4.0, 0.0, 0.0],
        scale: [-1.0, 1.0, 1.0],
        ..Default::default()
    });
    sg.nodes.push(SceneNode {
        name: "AboveMirrored".into(),
        mesh: Some(0),
        translation: [-5.0, 0.7, 1.0], // min_y = 0.5
        ..Default::default()
    });
    // (b2) DownQuad mirrored across X is still a downward-facing ceiling (-Y) -> must NOT support.
    sg.nodes.push(SceneNode {
        name: "MirroredCeiling".into(),
        mesh: Some(1),
        translation: [-10.0, 0.0, 0.0],
        scale: [-1.0, 1.0, 1.0],
        ..Default::default()
    });
    sg.nodes.push(SceneNode {
        name: "AboveMirroredCeiling".into(),
        mesh: Some(0),
        translation: [-11.0, 0.7, 1.0], // min_y = 0.5
        ..Default::default()
    });
    // (c) Box over sloped ramp at x=[10.6..11.0], min_y=0.4 (ramp crosses from y=0.3 to y=0.5).
    sg.nodes.push(SceneNode { name: "SlopeRamp".into(), mesh: Some(2), ..Default::default() });
    sg.nodes.push(SceneNode {
        name: "OnRamp".into(),
        mesh: Some(0),
        translation: [10.8, 0.6, 1.0], // min_y = 0.4
        ..Default::default()
    });

    let g_under = measure_node(&sg, "AboveUnderside", 0, MeasureOptions::default())
        .unwrap()
        .node
        .grounding
        .unwrap();
    assert!(
        g_under.nearest_support_below.is_none(),
        "downward-facing underside must not act as support: {:?}",
        g_under.nearest_support_below
    );

    let g_mir = measure_node(&sg, "AboveMirrored", 0, MeasureOptions::default())
        .unwrap()
        .node
        .grounding
        .unwrap();
    let msup = g_mir.nearest_support_below.expect("X-mirrored upward floor should support");
    assert_eq!(msup.name, "MirroredFloor");
    assert!(msup.contact && (msup.support_top_y - 0.5).abs() < 1e-5);

    let g_mceil = measure_node(&sg, "AboveMirroredCeiling", 0, MeasureOptions::default())
        .unwrap()
        .node
        .grounding
        .unwrap();
    assert!(
        g_mceil.nearest_support_below.is_none(),
        "X-mirrored downward ceiling must not act as support: {:?}",
        g_mceil.nearest_support_below
    );

    let g_ramp =
        measure_node(&sg, "OnRamp", 0, MeasureOptions::default()).unwrap().node.grounding.unwrap();
    let rsup = g_ramp.nearest_support_below.expect("sloped ramp crossing min_y should support");
    assert_eq!(rsup.name, "SlopeRamp");
    assert!(
        rsup.triangle_refined
            && rsup.contact
            && rsup.gap.abs() < 1e-9
            && (rsup.support_top_y - 0.4).abs() < 1e-5,
        "expected clipped ramp support at y=0.4, got {:?}",
        rsup
    );
}

#[test]
fn test_p1_7_named_empty_node_does_not_hide_unnamed_meshes() {
    let mut sg = SceneGraph::default();
    sg.meshes.push(make_box_mesh("B", 1.0, 1.0, 1.0));
    sg.nodes.push(SceneNode { name: "CameraAnchor".into(), mesh: None, ..Default::default() });
    sg.nodes.push(SceneNode { name: String::new(), mesh: Some(0), ..Default::default() });
    sg.nodes.push(SceneNode {
        name: String::new(),
        mesh: Some(0),
        translation: [3.0, 0.0, 0.0],
        ..Default::default()
    });

    let listed = measure_all_nodes(&sg, MeasureOptions::default());
    assert_eq!(listed.geometry_nodes, 2, "named empty node must not hide unnamed meshes");

    let single = measure_node(&sg, "#1", 2, MeasureOptions::default()).unwrap();
    assert_eq!(single.nearest.len(), 1);
    assert_eq!(single.nearest[0].node.node_index, 2);
}

#[test]
fn test_p1_8_gltf_child_index_before_parent_index_and_cycle_safety() {
    let glb = minimal_tri_glb(|gltf, _| {
        // nodes[0] is child, nodes[1] is parent (child_idx < parent_idx is valid glTF 2.0).
        gltf["nodes"] = json!([
            { "name": "ChildMesh", "mesh": 0, "translation": [1.0, 0.0, 0.0] },
            { "name": "ParentGroup", "children": [0], "translation": [10.0, 2.0, 0.0] }
        ]);
        gltf["scenes"][0]["nodes"] = json!([1]);
    });
    let scene = three_live_compiler::read_glb(&glb).unwrap();
    assert_eq!(scene.nodes[0].parent, Some(1), "child_idx < parent_idx must preserve parent");
    let mats = three_live_compiler::spatial_lint::compute_node_world_matrices(&scene);
    assert!((mats[0][12] - 11.0).abs() < 1e-5 && (mats[0][13] - 2.0).abs() < 1e-5);

    let m = measure_node(&scene, "ChildMesh", 0, MeasureOptions::default()).unwrap();
    let aabb = m.node.aabb.unwrap();
    assert!((aabb.min[0] - 11.0).abs() < 1e-5 && (aabb.max[0] - 12.0).abs() < 1e-5);
    assert!((aabb.min[1] - 2.0).abs() < 1e-5);

    // Cyclic parent links must terminate without infinite loop or panic.
    let mut cyclic = SceneGraph::default();
    cyclic.nodes.push(SceneNode {
        name: "N0".into(),
        parent: Some(1),
        translation: [1.0, 0.0, 0.0],
        ..Default::default()
    });
    cyclic.nodes.push(SceneNode {
        name: "N1".into(),
        parent: Some(0),
        translation: [2.0, 0.0, 0.0],
        ..Default::default()
    });
    let cmats = three_live_compiler::spatial_lint::compute_node_world_matrices(&cyclic);
    assert_eq!(cmats.len(), 2);
}

#[test]
fn test_p1_9_nearest_surface_refinement_and_equal_distance_tiebreak() {
    let mut sg = SceneGraph::default();
    sg.meshes.push(make_box_mesh("Unit", 1.0, 1.0, 1.0));
    sg.nodes.push(SceneNode { name: "Origin".into(), mesh: Some(0), ..Default::default() });
    // Two equidistant boxes (gap = 1.0); node_index 1 must deterministically win tie-break for k=1.
    sg.nodes.push(SceneNode {
        name: "TieLow".into(),
        mesh: Some(0),
        translation: [-2.0, 0.0, 0.0],
        ..Default::default()
    });
    sg.nodes.push(SceneNode {
        name: "TieHigh".into(),
        mesh: Some(0),
        translation: [2.0, 0.0, 0.0],
        ..Default::default()
    });
    // Also a box at the same distance along +Z (higher index) and one further away at x=5.
    sg.nodes.push(SceneNode {
        name: "TieHigher".into(),
        mesh: Some(0),
        translation: [0.0, 0.0, 2.0],
        ..Default::default()
    });

    let n1 = measure_node(&sg, "Origin", 1, MeasureOptions::default()).unwrap();
    assert_eq!(n1.nearest.len(), 1);
    assert_eq!(n1.nearest[0].node.name, "TieLow");
    assert!(!n1.nearest_truncated);

    // Check rotated bar (overlapping AABB gap=0, surface clearance ~0.707) loses to cube at gap=0.3.
    let mut sg2 = SceneGraph::default();
    sg2.meshes.push(make_box_mesh("ThinBar", 4.0, 0.2, 0.2));
    sg2.meshes.push(make_box_mesh("Cube", 0.2, 0.2, 0.2));
    sg2.nodes.push(SceneNode {
        name: "BarA".into(),
        mesh: Some(0),
        rotation: quat_y(FRAC_PI_4),
        ..Default::default()
    });
    sg2.nodes.push(SceneNode {
        name: "BarB".into(),
        mesh: Some(0),
        translation: [1.0, 0.0, 1.0], // rotated 45 deg: perpendicular gap = sqrt(2) - 0.2 ≈ 1.214, AABB overlaps!
        rotation: quat_y(FRAC_PI_4),
        ..Default::default()
    });
    sg2.nodes.push(SceneNode {
        name: "CloserCube".into(),
        mesh: Some(1),
        translation: [0.0, 0.5, 0.0], // vertical gap = 0.30
        ..Default::default()
    });
    let r = measure_node(&sg2, "BarA", 1, MeasureOptions::default()).unwrap();
    assert_eq!(r.nearest[0].node.name, "CloserCube");
}

#[test]
fn test_p1_10_mcp_and_cli_input_validation_fixes() {
    let js = r#"
        const a = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
        a.name = 'Alpha';
        a.position.set(0, 0.5, 0);
        scene.add(a);
    "#;
    let glb = transcode_three_to_glb(js).unwrap();
    let glb_b64 = encode_base64(&glb);

    // (a) code + inputPath ending in .glb must compile JS, not try to parse binary GLB.
    let (res, is_err) = mcp_call(
        "three_live_measure",
        json!({ "code": js, "inputPath": "scene.glb", "from": "Alpha" }),
    );
    assert!(!is_err, "code + inputPath=.glb must compile as JS, got: {}", res);
    assert_eq!(res["node"]["name"], "Alpha");

    // (b) Uppercase DATA:...;BASE64, prefix accepted.
    let upper_uri = format!("DATA:MODEL/GLTF-BINARY;BASE64,{}", glb_b64);
    let (ures, u_err) =
        mcp_call("three_live_measure", json!({ "glbBase64": upper_uri, "from": "Alpha" }));
    assert!(!u_err, "uppercase data URI failed: {}", ures);

    // (c) nearest > 0 without from returns explicit error.
    let (nres, n_err) =
        mcp_call("three_live_measure", json!({ "glbBase64": glb_b64, "nearest": 2 }));
    assert!(n_err && nres["text"].as_str().unwrap_or("").contains("from"), "got: {}", nres);

    // (d) Both code and glbBase64 returns explicit error.
    let (both_res, both_err) =
        mcp_call("three_live_measure", json!({ "code": js, "glbBase64": glb_b64 }));
    assert!(both_err, "expected error for both code and glbBase64, got: {}", both_res);

    // (e) Non-string code / glbBase64 rejected explicitly.
    let (_, ns_glb_err) = mcp_call("three_live_measure", json!({ "glbBase64": 123 }));
    assert!(ns_glb_err);
    let (_, ns_code_err) = mcp_call("three_live_measure", json!({ "code": 123 }));
    assert!(ns_code_err);

    // (f) Out-of-range tolerance rejected in MCP & CLI.
    let (_, tol_hi_err) = mcp_call(
        "three_live_measure",
        json!({ "glbBase64": glb_b64, "from": "Alpha", "tolerance": 1001.0 }),
    );
    assert!(tol_hi_err);
    let (_, tol_neg_err) = mcp_call(
        "three_live_measure",
        json!({ "glbBase64": glb_b64, "from": "Alpha", "tolerance": -0.01 }),
    );
    assert!(tol_neg_err);

    let bin = env!("CARGO_BIN_EXE_three-live-cli");
    let tmp = std::env::temp_dir().join(format!("tl_f2_tol_{}.glb", std::process::id()));
    fs::write(&tmp, &glb).unwrap();
    let cli_out = Command::new(bin)
        .args(["measure", tmp.to_str().unwrap(), "--tolerance", "1001"])
        .output()
        .unwrap();
    let _ = fs::remove_file(&tmp);
    assert_eq!(cli_out.status.code(), Some(2));
}
