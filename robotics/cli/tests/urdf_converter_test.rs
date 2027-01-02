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

//! Comprehensive test suite for `three-live-robotics` URDF converter & inspector.
//!
//! Ports all unit, adversarial hardening, CLI, and optional 3-robot conformance tests
//! (SO-101, Franka Panda, Unitree Go2 when `REF_ROBOTS_DIR` is set), validating every emitted
//! GLB directly against `three_live_robotics::RobotModel`.

use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use three_live_robotics::{
    embed_tlrec_into_glb, encode_tlrec, JointTrackInput, RecordingBuildInput,
    RecordingExtraMetadata, RobotModel, TimeTableInput, TrackInterpolation, ValueType,
};
use three_live_robotics_cli::inspect::{inspect_bytes_to_json, inspect_robot_glb};
use three_live_robotics_cli::urdf::{
    convert_urdf_file_to_glb, convert_urdf_xml_to_glb, ConvertUrdfOptions, FrontAxis,
};

// Minimal valid 1x1 red PNG (67 bytes).
const TINY_PNG: &[u8] = &[
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
    0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41, 0x54, 0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0xf0,
    0x1f, 0x00, 0x05, 0x00, 0x01, 0xff, 0x89, 0x99, 0x3d, 0x1d, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45,
    0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
];

static TEMP_SEQ: AtomicU64 = AtomicU64::new(0);

struct TempDir(PathBuf);

impl TempDir {
    fn new(prefix: &str) -> Self {
        let id = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("{prefix}-{}-{id}", std::process::id()));
        fs::create_dir_all(&dir).expect("create temp dir");
        Self(dir)
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn parse_glb_json(glb: &[u8]) -> Value {
    assert!(glb.len() >= 20, "GLB too short");
    assert_eq!(&glb[0..4], b"glTF");
    assert_eq!(u32::from_le_bytes(glb[4..8].try_into().unwrap()), 2);
    assert_eq!(u32::from_le_bytes(glb[8..12].try_into().unwrap()) as usize, glb.len());
    assert!(glb.len().is_multiple_of(4), "GLB total length must be 4-byte aligned");
    let json_len = u32::from_le_bytes(glb[12..16].try_into().unwrap()) as usize;
    assert!(json_len.is_multiple_of(4), "GLB JSON chunk length must be 4-byte aligned");
    assert_eq!(u32::from_le_bytes(glb[16..20].try_into().unwrap()), 0x4e4f_534a);
    let gltf: Value = serde_json::from_slice(&glb[20..20 + json_len]).expect("valid GLB JSON");

    // Structural BIN & accessor checks (glTF 2.0 compliance).
    let bin_off = 20 + json_len;
    let mut bin_len = 0usize;
    if bin_off < glb.len() {
        bin_len = u32::from_le_bytes(glb[bin_off..bin_off + 4].try_into().unwrap()) as usize;
        assert!(bin_len.is_multiple_of(4), "GLB BIN chunk length must be 4-byte aligned");
        assert_eq!(
            u32::from_le_bytes(glb[bin_off + 4..bin_off + 8].try_into().unwrap()),
            0x004e_4942
        );
        assert_eq!(bin_off + 8 + bin_len, glb.len());
    }
    if let Some(bvs) = gltf.get("bufferViews").and_then(Value::as_array) {
        for (i, bv) in bvs.iter().enumerate() {
            let bl = bv["byteLength"].as_u64().unwrap_or(0) as usize;
            let bo = bv.get("byteOffset").and_then(Value::as_u64).unwrap_or(0) as usize;
            assert!(bl > 0, "bufferView[{i}] byteLength must be > 0");
            assert!(bo.is_multiple_of(4), "bufferView[{i}] byteOffset must be 4-byte aligned");
            assert!(bo + bl <= bin_len, "bufferView[{i}] exceeds BIN chunk");
        }
    }
    if let Some(accs) = gltf.get("accessors").and_then(Value::as_array) {
        for (i, acc) in accs.iter().enumerate() {
            assert!(acc["count"].as_u64().unwrap_or(0) > 0, "accessor[{i}] count > 0");
            if let Some(min) = acc.get("min").and_then(Value::as_array) {
                assert!(
                    min.iter().all(|v| v.as_f64().is_some_and(f64::is_finite)),
                    "accessor[{i}].min finite"
                );
            }
            if let Some(max) = acc.get("max").and_then(Value::as_array) {
                assert!(
                    max.iter().all(|v| v.as_f64().is_some_and(f64::is_finite)),
                    "accessor[{i}].max finite"
                );
            }
        }
    }
    if let Some(mats) = gltf.get("materials").and_then(Value::as_array) {
        for (i, mat) in mats.iter().enumerate() {
            if let Some(bcf) = mat
                .get("pbrMetallicRoughness")
                .and_then(|p| p.get("baseColorFactor"))
                .and_then(Value::as_array)
            {
                assert!(
                    bcf.iter().all(|v| v.as_f64().is_some_and(f64::is_finite)),
                    "material[{i}].baseColorFactor finite"
                );
            }
        }
    }
    gltf
}

fn make_binary_stl(header_str: &str, triangles: &[([f32; 3], [f32; 3], [f32; 3])]) -> Vec<u8> {
    let mut buf = vec![0u8; 84 + triangles.len() * 50];
    let hb = header_str.as_bytes();
    let copy_len = hb.len().min(80);
    buf[..copy_len].copy_from_slice(&hb[..copy_len]);
    buf[80..84].copy_from_slice(&(triangles.len() as u32).to_le_bytes());
    let mut off = 84usize;
    for (v0, v1, v2) in triangles {
        // Normal zeroed on purpose so loader recomputes geometric normal.
        for (k, v) in [v0, v1, v2].iter().enumerate() {
            let base = off + 12 + k * 12;
            buf[base..base + 4].copy_from_slice(&v[0].to_le_bytes());
            buf[base + 4..base + 8].copy_from_slice(&v[1].to_le_bytes());
            buf[base + 8..base + 12].copy_from_slice(&v[2].to_le_bytes());
        }
        off += 50;
    }
    buf
}

fn build_tiny_glb(gltf_obj: &Value, bin_buf: &[u8]) -> Vec<u8> {
    let json_bytes = serde_json::to_vec(gltf_obj).unwrap();
    let j_pad = (4 - (json_bytes.len() % 4)) % 4;
    let b_pad = (4 - (bin_buf.len() % 4)) % 4;
    let total = 12 + 8 + json_bytes.len() + j_pad + 8 + bin_buf.len() + b_pad;
    let mut out = Vec::with_capacity(total);
    out.extend_from_slice(b"glTF");
    out.extend_from_slice(&2u32.to_le_bytes());
    out.extend_from_slice(&(total as u32).to_le_bytes());
    out.extend_from_slice(&((json_bytes.len() + j_pad) as u32).to_le_bytes());
    out.extend_from_slice(&0x4e4f_534au32.to_le_bytes());
    out.extend_from_slice(&json_bytes);
    out.resize(out.len() + j_pad, 0x20);
    out.extend_from_slice(&((bin_buf.len() + b_pad) as u32).to_le_bytes());
    out.extend_from_slice(&0x004e_4942u32.to_le_bytes());
    out.extend_from_slice(bin_buf);
    out.resize(out.len() + b_pad, 0);
    out
}

fn cli_bin() -> PathBuf {
    PathBuf::from(env!("CARGO_BIN_EXE_three-live-robotics"))
}

// ---------------------------------------------------------------------------
// 1. Primitives, Z-axis cylinder orientation, URDF material texture, frames
// ---------------------------------------------------------------------------
#[test]
fn primitives_z_cylinder_urdf_texture_mimic_and_frame_mirroring() {
    let tmp = TempDir::new("urdf-prim");
    fs::write(tmp.path().join("albedo.png"), TINY_PNG).unwrap();
    let urdf = r#"<?xml version="1.0"?>
<robot name="prim_bot">
  <material name="tex_mat">
    <texture filename="albedo.png"/>
  </material>
  <link name="base_link">
    <visual>
      <geometry><box size="0.4 0.2 0.1"/></geometry>
      <material name="blue"><color rgba="0.1 0.2 0.8 1.0"/></material>
    </visual>
    <collision>
      <geometry><box size="0.42 0.22 0.12"/></geometry>
    </collision>
  </link>
  <link name="arm_link">
    <visual>
      <origin xyz="0 0 0.25" rpy="0 0 0"/>
      <geometry><cylinder radius="0.05" length="0.5"/></geometry>
      <material name="tex_mat"/>
    </visual>
  </link>
  <link name="tip_sphere">
    <visual>
      <geometry><sphere radius="0.04"/></geometry>
    </visual>
  </link>
  <link name="bumper_only">
    <collision><geometry><box size="0.1 0.1 0.1"/></geometry></collision>
  </link>
  <link name="tool0"/>
  <joint name="shoulder" type="revolute">
    <parent link="base_link"/>
    <child link="arm_link"/>
    <origin xyz="0 0 0.1" rpy="0 0 0"/>
    <axis xyz="0 0 1"/>
    <limit lower="-1.57" upper="1.57"/>
  </joint>
  <joint name="finger_mimic" type="prismatic">
    <parent link="arm_link"/>
    <child link="tip_sphere"/>
    <origin xyz="0 0 0.5" rpy="0 0 0"/>
    <axis xyz="1 0 0"/>
    <limit lower="-0.1" upper="0.1"/>
    <mimic joint="shoulder" multiplier="0.05" offset="0.01"/>
  </joint>
  <joint name="bumper_joint" type="fixed">
    <parent link="base_link"/>
    <child link="bumper_only"/>
    <origin xyz="0.2 0 0" rpy="0 0 0"/>
  </joint>
  <joint name="tool0_joint" type="fixed">
    <parent link="arm_link"/>
    <child link="tool0"/>
    <origin xyz="0 0 0.55" rpy="0 1.5707963267948966 0"/>
  </joint>
  <transmission name="t1">
    <joint name="shoulder"/>
  </transmission>
</robot>"#;

    let res = convert_urdf_xml_to_glb(
        urdf,
        tmp.path(),
        ConvertUrdfOptions { include_collision: true, physics: true, ..Default::default() },
    )
    .expect("convert prim_bot");
    assert_eq!(res.stats.robot_name, "prim_bot");
    assert_eq!(res.stats.movable_joint_count, 2);
    assert_eq!(res.stats.mimic_joint_count, 1);
    assert_eq!(res.stats.frame_count, 1); // tool0 only; bumper_only has collision!
    assert_eq!(res.stats.link_count, 4);

    let gltf = parse_glb_json(&res.glb);
    assert_eq!(gltf["nodes"][0]["rotation"], json!([-0.5, -0.5, -0.5, 0.5]));
    let exts = gltf["extensionsUsed"].as_array().unwrap();
    assert!(exts.contains(&json!("KHR_node_visibility")));
    assert!(exts.contains(&json!("ANDROID_xr_scenecore")));
    assert_eq!(gltf["images"].as_array().unwrap().len(), 1);
    assert_eq!(gltf["images"][0]["mimeType"], "image/png");

    // Verify cylinder accessor bounds are along Z ([-0.25, +0.25]), NOT Y!
    let cyl_mesh = gltf["meshes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["name"] == "arm_link__visual_0")
        .unwrap();
    let pos_acc = &gltf["accessors"]
        [cyl_mesh["primitives"][0]["attributes"]["POSITION"].as_u64().unwrap() as usize];
    assert!((pos_acc["max"][2].as_f64().unwrap() - 0.25).abs() < 1e-4);
    assert!((pos_acc["max"][0].as_f64().unwrap() - 0.05).abs() < 1e-4);

    // Verify collision layer visibility + physics xr.joint.
    let col_node = gltf["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|n| n.get("extras").and_then(|e| e.get("layer")) == Some(&json!("collision")))
        .unwrap();
    assert_eq!(col_node["extensions"]["KHR_node_visibility"]["visible"], false);

    let arm_node =
        gltf["nodes"].as_array().unwrap().iter().find(|n| n["name"] == "arm_link").unwrap();
    assert_eq!(arm_node["extras"]["xr"]["joint"]["type"], "hinge");
    let axis = &arm_node["extras"]["xr"]["joint"]["axis"];
    assert!(axis[0].as_f64().unwrap().abs() < 1e-9);
    assert!((axis[1].as_f64().unwrap() - 1.0).abs() < 1e-9);
    assert!(axis[2].as_f64().unwrap().abs() < 1e-9);
    assert!(
        (arm_node["extras"]["xr"]["joint"]["limits"][1].as_f64().unwrap() - 1.57f64.to_degrees())
            .abs()
            < 1e-3
    );
    assert!(arm_node["extensions"].get("MOZ_hubs_components").is_none());
    assert_eq!(arm_node["extensions"]["ANDROID_xr_scenecore"]["schemaVersion"], 1);
    assert_eq!(arm_node["extras"]["frames"]["tool0"]["position"], json!([0.0, 0.0, 0.55]));
    assert!(
        (arm_node["extras"]["frames"]["tool0"]["normal"][0].as_f64().unwrap() - 1.0).abs() < 1e-9
    );
    assert!((arm_node["extras"]["frames"]["tool0"]["up"][1].as_f64().unwrap() - 1.0).abs() < 1e-9);

    // Verify Rust core solves mimic + tool0 pose accurately!
    let mut model = RobotModel::from_bytes(&res.glb).unwrap();
    assert_eq!(model.metadata().joints.len(), 2);
    assert_eq!(model.metadata().frames.len(), 1);
    let solved = model.solve(&[1.0, 0.0]).unwrap();
    assert!((solved.resolved_joints[1] - 0.06).abs() < 1e-12); // 1.0*0.05 + 0.01
    let tp = solved.frame_world_trs[0].translation;
    assert!(tp[0].abs() < 1e-9);
    assert!((tp[1] - 0.65).abs() < 1e-9);
    assert!(tp[2].abs() < 1e-9);

    // Verify --front-axis=x option.
    let res_x = convert_urdf_xml_to_glb(
        urdf,
        tmp.path(),
        ConvertUrdfOptions { front_axis: FrontAxis::X, ..Default::default() },
    )
    .unwrap();
    let gltf_x = parse_glb_json(&res_x.glb);
    assert!(
        (gltf_x["nodes"][0]["rotation"][0].as_f64().unwrap() + std::f64::consts::FRAC_1_SQRT_2)
            .abs()
            < 1e-12
    );
    assert!(
        (gltf_x["nodes"][0]["rotation"][3].as_f64().unwrap() - std::f64::consts::FRAC_1_SQRT_2)
            .abs()
            < 1e-12
    );
    RobotModel::from_bytes(&res_x.glb).unwrap();
}

// ---------------------------------------------------------------------------
// 2. Binary STL ("solid " trap), ASCII STL, OBJ+MTL+PNG, COLLADA (.dae), GLB
// ---------------------------------------------------------------------------
#[test]
fn mesh_loaders_binary_stl_ascii_stl_obj_mtl_collada_glb() {
    let tmp = TempDir::new("urdf-meshes");

    // 2a. Binary STL whose 80-byte header starts with "solid "
    let bin_stl = make_binary_stl(
        "solid tricky binary stl",
        &[([0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0])],
    );
    fs::write(tmp.path().join("bin.stl"), bin_stl).unwrap();

    // 2b. ASCII STL
    fs::write(
        tmp.path().join("ascii.stl"),
        "solid tri\n  facet normal 0 0 1\n    outer loop\n      vertex 0 0 0\n      vertex 1 0 0\n      vertex 0 1 0\n    endloop\n  endfacet\nendsolid tri\n",
    )
    .unwrap();

    // 2c. OBJ + MTL + PNG + traversal check
    fs::write(tmp.path().join("tex.png"), TINY_PNG).unwrap();
    fs::write(
        tmp.path().join("mat.mtl"),
        "newmtl red_tex\nKd 1.0 0.5 0.25\nd 0.8\nmap_Kd tex.png\n",
    )
    .unwrap();
    fs::write(
        tmp.path().join("mesh.obj"),
        "mtllib mat.mtl\nmtllib ../../etc/passwd\nv 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nvt 0 0\nvt 1 0\nvt 1 1\nvt 0 1\nusemtl red_tex\nf 1/1 2/2 3/3 4/4\n",
    )
    .unwrap();

    // 2d. COLLADA (.dae) with unit=0.001, Y_UP, row-major matrix, mirror(-1 X), polylist, CJK material
    fs::write(
        tmp.path().join("part.dae"),
        r##"<?xml version="1.0" encoding="utf-8"?>
<COLLADA xmlns="http://www.collada.org/2005/11/COLLADASchema" version="1.4.1">
  <asset>
    <unit name="millimeter" meter="0.001"/>
    <up_axis>Y_UP</up_axis>
  </asset>
  <library_images>
    <image id="img0"><init_from>tex.png</init_from></image>
  </library_images>
  <library_effects>
    <effect id="eff0">
      <profile_COMMON>
        <newparam sid="surf0"><surface type="2D"><init_from>img0</init_from></surface></newparam>
        <newparam sid="samp0"><sampler2D><source>surf0</source></sampler2D></newparam>
        <technique sid="common">
          <phong>
            <diffuse><texture texture="samp0" texcoord="UVMap"/></diffuse>
            <shininess><float>50</float></shininess>
          </phong>
        </technique>
      </profile_COMMON>
    </effect>
  </library_effects>
  <library_materials>
    <material id="深色橡胶_001-material" name="深色橡胶_001"><instance_effect url="#eff0"/></material>
  </library_materials>
  <library_geometries>
    <geometry id="g0">
      <mesh>
        <source id="pos">
          <float_array id="pos-arr" count="12">0 0 0 1000 0 0 1000 1000 0 0 1000 0</float_array>
          <technique_common><accessor source="#pos-arr" count="4" stride="3"/></technique_common>
        </source>
        <source id="uv">
          <float_array id="uv-arr" count="8">0 0 1 0 1 1 0 1</float_array>
          <technique_common><accessor source="#uv-arr" count="4" stride="2"/></technique_common>
        </source>
        <vertices id="verts"><input semantic="POSITION" source="#pos"/></vertices>
        <polylist count="1" material="mat_sym">
          <input semantic="VERTEX" source="#verts" offset="0"/>
          <input semantic="TEXCOORD" source="#uv" offset="1"/>
          <vcount>4</vcount>
          <p>0 0 1 1 2 2 3 3</p>
        </polylist>
      </mesh>
    </geometry>
  </library_geometries>
  <library_visual_scenes>
    <visual_scene id="Scene">
      <node id="Mirrored">
        <matrix sid="transform">-1 0 0 1000  0 1 0 0  0 0 1 0  0 0 0 1</matrix>
        <instance_geometry url="#g0">
          <bind_material><technique_common>
            <instance_material symbol="mat_sym" target="#深色橡胶_001-material"/>
          </technique_common></bind_material>
        </instance_geometry>
      </node>
    </visual_scene>
  </library_visual_scenes>
  <scene><instance_visual_scene url="#Scene"/></scene>
</COLLADA>"##,
    )
    .unwrap();

    // 2e. Source GLB splicing
    let seed_urdf = r#"<robot name="seed">
      <link name="base"><visual><origin xyz="2 0 0"/><geometry><box size="0.2 0.2 0.2"/></geometry></visual></link>
    </robot>"#;
    let seed_glb =
        convert_urdf_xml_to_glb(seed_urdf, tmp.path(), ConvertUrdfOptions::default()).unwrap().glb;
    fs::write(tmp.path().join("sub.glb"), seed_glb).unwrap();

    let urdf = r#"<robot name="mesh_showcase">
      <link name="root">
        <visual><geometry><mesh filename="bin.stl"/></geometry></visual>
        <visual><geometry><mesh filename="ascii.stl"/></geometry></visual>
        <visual><geometry><mesh filename="mesh.obj"/></geometry></visual>
        <visual><geometry><mesh filename="part.dae"/></geometry></visual>
        <visual><geometry><mesh filename="sub.glb" scale="0.5 0.5 0.5"/></geometry></visual>
      </link>
    </robot>"#;

    let res = convert_urdf_xml_to_glb(urdf, tmp.path(), ConvertUrdfOptions::default()).unwrap();
    assert_eq!(res.stats.mesh_count, 5);
    assert!(res.stats.warnings.iter().any(|w| w.contains("path traversal blocked")));
    let gltf = parse_glb_json(&res.glb);
    // Single deduplicated PNG shared by OBJ+MTL and COLLADA!
    assert_eq!(gltf["images"].as_array().unwrap().len(), 1);

    let dae_mesh =
        gltf["meshes"].as_array().unwrap().iter().find(|m| m["name"] == "root__visual_3").unwrap();
    let dae_pos = &gltf["accessors"]
        [dae_mesh["primitives"][0]["attributes"]["POSITION"].as_u64().unwrap() as usize];
    assert!((dae_pos["max"][0].as_f64().unwrap() - 1.0).abs() < 1e-4);
    assert!((dae_pos["max"][2].as_f64().unwrap() - 1.0).abs() < 1e-4);
    assert!(gltf["materials"].as_array().unwrap().iter().any(|m| m["name"] == "深色橡胶_001"));
    RobotModel::from_bytes(&res.glb).unwrap();
}

// ---------------------------------------------------------------------------
// 3. package:// resolution (package.xml, --package-map, security)
// ---------------------------------------------------------------------------
#[test]
fn package_resolution_auto_discovery_and_traversal_protection() {
    let tmp = TempDir::new("urdf-pkg");
    let pkg_dir = tmp.path().join("ws/my_desc");
    fs::create_dir_all(pkg_dir.join("meshes")).unwrap();
    fs::write(pkg_dir.join("package.xml"), "<package><name>custom_robot_desc</name></package>")
        .unwrap();
    fs::write(
        pkg_dir.join("meshes/link.stl"),
        make_binary_stl("ok", &[([0.0, 0.0, 0.0], [0.1, 0.0, 0.0], [0.0, 0.1, 0.0])]),
    )
    .unwrap();
    let outside_file = tmp.path().join("secret.stl");
    fs::write(
        &outside_file,
        make_binary_stl("secret", &[([0.0, 0.0, 0.0], [0.1, 0.0, 0.0], [0.0, 0.1, 0.0])]),
    )
    .unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(&outside_file, pkg_dir.join("meshes/escape_symlink.stl")).unwrap();

    let urdf = r#"<robot name="pkg_bot">
      <link name="base"><visual><geometry><mesh filename="package://custom_robot_desc/meshes/link.stl"/></geometry></visual></link>
    </robot>"#;

    // Auto-discovery via package_roots
    let res1 = convert_urdf_xml_to_glb(
        urdf,
        tmp.path(),
        ConvertUrdfOptions {
            package_roots: vec![tmp.path().join("ws")],
            use_env: false,
            ..Default::default()
        },
    )
    .unwrap();
    RobotModel::from_bytes(&res1.glb).unwrap();

    // Explicit --package-map
    let mut pm = BTreeMap::new();
    pm.insert("custom_robot_desc".to_string(), pkg_dir.clone());
    let res2 = convert_urdf_xml_to_glb(
        urdf,
        tmp.path(),
        ConvertUrdfOptions { package_map: pm.clone(), use_env: false, ..Default::default() },
    )
    .unwrap();
    assert_eq!(res2.stats.mesh_count, 1);

    // Path traversal via ../ inside package:// must be blocked
    let evil_traversal = r#"<robot name="evil">
      <link name="base"><visual><geometry><mesh filename="package://custom_robot_desc/../../secret.stl"/></geometry></visual></link>
    </robot>"#;
    let err = convert_urdf_xml_to_glb(
        evil_traversal,
        tmp.path(),
        ConvertUrdfOptions { package_map: pm.clone(), use_env: false, ..Default::default() },
    )
    .unwrap_err();
    assert!(err.to_ascii_lowercase().contains("path traversal blocked"), "got: {err}");

    // Symlink escape inside package:// must be blocked
    #[cfg(unix)]
    {
        let evil_symlink = r#"<robot name="evil_sym">
          <link name="base"><visual><geometry><mesh filename="package://custom_robot_desc/meshes/escape_symlink.stl"/></geometry></visual></link>
        </robot>"#;
        let err = convert_urdf_xml_to_glb(
            evil_symlink,
            tmp.path(),
            ConvertUrdfOptions { package_map: pm.clone(), use_env: false, ..Default::default() },
        )
        .unwrap_err();
        assert!(err.to_ascii_lowercase().contains("path traversal blocked"), "got: {err}");
    }

    // Remote http:// mesh must be rejected
    let evil_http = r#"<robot name="evil_http">
      <link name="base"><visual><geometry><mesh filename="https://example.com/a.stl"/></geometry></visual></link>
    </robot>"#;
    let err = convert_urdf_xml_to_glb(
        evil_http,
        tmp.path(),
        ConvertUrdfOptions { use_env: false, ..Default::default() },
    )
    .unwrap_err();
    assert!(err.to_ascii_lowercase().contains("remote mesh url"), "got: {err}");

    // Ancestor /etc escape from /tmp/<job>/ URDF MUST be blocked!
    let evil_root_pkg = r#"<robot name="evil_root">
      <link name="base"><visual><geometry><mesh filename="package://etc/hosts"/></geometry></visual></link>
    </robot>"#;
    let err = convert_urdf_xml_to_glb(
        evil_root_pkg,
        tmp.path(),
        ConvertUrdfOptions { use_env: false, ..Default::default() },
    )
    .unwrap_err();
    assert!(err.to_ascii_lowercase().contains("cannot resolve ros package"), "got: {err}");

    // Symlinked package dir escaping --package-root MUST be blocked!
    #[cfg(unix)]
    {
        let outside_dir = TempDir::new("urdf-out");
        fs::write(
            outside_dir.path().join("x.stl"),
            make_binary_stl("out", &[([0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0])]),
        )
        .unwrap();
        std::os::unix::fs::symlink(outside_dir.path(), tmp.path().join("ws/evil_pkg")).unwrap();
        let evil_pkg_link = r#"<robot name="evil_pkg_sym">
          <link name="base"><visual><geometry><mesh filename="package://evil_pkg/x.stl"/></geometry></visual></link>
        </robot>"#;
        let err = convert_urdf_xml_to_glb(
            evil_pkg_link,
            tmp.path(),
            ConvertUrdfOptions {
                package_roots: vec![tmp.path().join("ws")],
                use_env: false,
                ..Default::default()
            },
        )
        .unwrap_err();
        assert!(err.to_ascii_lowercase().contains("cannot resolve ros package"), "got: {err}");
    }

    // Valid filename starting with ".." must NOT trigger traversal false positive!
    fs::write(
        tmp.path().join("..part.stl"),
        make_binary_stl("dots", &[([0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0])]),
    )
    .unwrap();
    let dot_res = convert_urdf_xml_to_glb(
        r#"<robot name="dot"><link name="a"><visual><geometry><mesh filename="..part.stl"/></geometry></visual></link></robot>"#,
        tmp.path(),
        ConvertUrdfOptions { use_env: false, ..Default::default() },
    )
    .unwrap();
    assert_eq!(dot_res.stats.mesh_count, 1);

    // Sibling texture under urdfDir (meshes/a.obj -> ../textures/t.png) works!
    fs::create_dir_all(tmp.path().join("meshes")).unwrap();
    fs::create_dir_all(tmp.path().join("textures")).unwrap();
    fs::write(tmp.path().join("textures/t.png"), TINY_PNG).unwrap();
    fs::write(tmp.path().join("meshes/a.mtl"), "newmtl m\nmap_Kd -s 1 1 1 ../textures/t.png\n")
        .unwrap();
    fs::write(
        tmp.path().join("meshes/a.obj"),
        "mtllib a.mtl\nv 0 0 0\nv 1 0 0\nv 0 1 0\nvt 0 0\nvt 1 0\nvt 0 1\nusemtl m\nf 1/1 2/2 3/3\n",
    )
    .unwrap();
    let sib_res = convert_urdf_xml_to_glb(
        r#"<robot name="sib"><link name="a"><visual><geometry><mesh filename="meshes/a.obj"/></geometry></visual></link></robot>"#,
        tmp.path(),
        ConvertUrdfOptions { use_env: false, ..Default::default() },
    )
    .unwrap();
    let sib_gltf = parse_glb_json(&sib_res.glb);
    assert_eq!(sib_gltf["images"].as_array().unwrap().len(), 1);
    assert_eq!(
        sib_gltf["materials"][0]["pbrMetallicRoughness"]["baseColorFactor"],
        json!([1.0, 1.0, 1.0, 1.0])
    );
}

// ---------------------------------------------------------------------------
// 3b. Adversarial hardening regressions
// ---------------------------------------------------------------------------
#[test]
fn adversarial_hardening_cycles_nan_u16_uv_comments_forward_mats_and_cli_flags() {
    let tmp = TempDir::new("urdf-adv");

    // 1. XML comment containing ${...} with xmlns:xacro must NOT trigger false positive
    let comment_urdf = r#"<?xml version="1.0"?>
<robot name="comment_ok" xmlns:xacro="http://www.ros.org/wiki/xacro">
  <!-- generated from ${robot_name}.xacro -->
  <link name="a">
    <visual><geometry><box size="0.1 0.1 0.1"/></geometry><material name="later_red"/></visual>
  </link>
  <link name="b">
    <visual><geometry><box size="0.1 0.1 0.1"/></geometry><material name="later_red"><color rgba="1 0 0 1"/></material></visual>
  </link>
  <joint name="j" type="fixed"><parent link="a"/><child link="b"/></joint>
</robot>"#;
    let c_res = convert_urdf_xml_to_glb(
        comment_urdf,
        tmp.path(),
        ConvertUrdfOptions { use_env: false, ..Default::default() },
    )
    .unwrap();
    let c_gltf = parse_glb_json(&c_res.glb);
    assert_eq!(c_gltf["materials"].as_array().unwrap().len(), 1);
    assert!(
        (c_gltf["materials"][0]["pbrMetallicRoughness"]["baseColorFactor"][0].as_f64().unwrap()
            - 1.0)
            .abs()
            < 1e-6
    );

    // 2. Binary STL with NaN float rejected
    let nan_stl =
        make_binary_stl("nan", &[([f32::NAN, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0])]);
    fs::write(tmp.path().join("nan.stl"), nan_stl).unwrap();
    let err = convert_urdf_xml_to_glb(
        r#"<robot name="n"><link name="a"><visual><geometry><mesh filename="nan.stl"/></geometry></visual></link></robot>"#,
        tmp.path(),
        ConvertUrdfOptions { use_env: false, ..Default::default() },
    )
    .unwrap_err();
    assert!(err.to_ascii_lowercase().contains("non-finite"), "got: {err}");

    // 3. COLLADA <instance_node> cycle rejected immediately
    fs::write(
        tmp.path().join("cycle.dae"),
        r##"<COLLADA version="1.4.1">
          <library_nodes><node id="N"><instance_node url="#N"/></node></library_nodes>
          <library_visual_scenes><visual_scene id="S"><node id="R"><instance_node url="#N"/></node></visual_scene></library_visual_scenes>
          <scene><instance_visual_scene url="#S"/></scene>
        </COLLADA>"##,
    )
    .unwrap();
    let err = convert_urdf_xml_to_glb(
        r#"<robot name="c"><link name="a"><visual><geometry><mesh filename="cycle.dae"/></geometry></visual></link></robot>"#,
        tmp.path(),
        ConvertUrdfOptions { use_env: false, ..Default::default() },
    )
    .unwrap_err();
    assert!(err.to_ascii_lowercase().contains("cyclic"), "got: {err}");

    // 4. COLLADA negative <vcount> rejected
    fs::write(
        tmp.path().join("negvc.dae"),
        r##"<COLLADA version="1.4.1">
          <library_geometries><geometry id="g"><mesh>
            <source id="p"><float_array id="pa" count="9">0 0 0 1 0 0 0 1 0</float_array><technique_common><accessor source="#pa" count="3" stride="3"/></technique_common></source>
            <vertices id="v"><input semantic="POSITION" source="#p"/></vertices>
            <polylist count="2"><input semantic="VERTEX" source="#v" offset="0"/><vcount>3 -3</vcount><p>0 1 2</p></polylist>
          </mesh></geometry></library_geometries>
        </COLLADA>"##,
    )
    .unwrap();
    let err = convert_urdf_xml_to_glb(
        r#"<robot name="nv"><link name="a"><visual><geometry><mesh filename="negvc.dae"/></geometry></visual></link></robot>"#,
        tmp.path(),
        ConvertUrdfOptions { use_env: false, ..Default::default() },
    )
    .unwrap_err();
    assert!(err.to_ascii_lowercase().contains("negative/invalid <vcount>"), "got: {err}");

    // 5. GLB with normalized UNSIGNED_SHORT TEXCOORD_0 succeeds; OOM count rejected before alloc!
    let mut pos_buf = Vec::new();
    for v in [0.0f32, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0] {
        pos_buf.extend_from_slice(&v.to_le_bytes());
    }
    let mut uv_u16_buf = Vec::new();
    for v in [0u16, 0, 65535, 0, 0, 65535] {
        uv_u16_buf.extend_from_slice(&v.to_le_bytes());
    }
    let mut u16_bin = pos_buf.clone();
    u16_bin.extend_from_slice(&uv_u16_buf);
    let u16_glb = build_tiny_glb(
        &json!({
            "asset": { "version": "2.0" },
            "buffers": [{ "byteLength": u16_bin.len() }],
            "bufferViews": [
                { "buffer": 0, "byteOffset": 0, "byteLength": pos_buf.len() },
                { "buffer": 0, "byteOffset": pos_buf.len(), "byteLength": uv_u16_buf.len() },
            ],
            "accessors": [
                { "bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3" },
                { "bufferView": 1, "componentType": 5123, "normalized": true, "count": 3, "type": "VEC2" },
            ],
            "meshes": [{ "primitives": [{ "attributes": { "POSITION": 0, "TEXCOORD_0": 1 } }] }],
        }),
        &u16_bin,
    );
    fs::write(tmp.path().join("u16uv.glb"), u16_glb).unwrap();
    let u16_res = convert_urdf_xml_to_glb(
        r#"<robot name="u16"><link name="a"><visual><geometry><mesh filename="u16uv.glb"/></geometry></visual></link></robot>"#,
        tmp.path(),
        ConvertUrdfOptions { use_env: false, ..Default::default() },
    )
    .unwrap();
    parse_glb_json(&u16_res.glb);

    let oom_glb = build_tiny_glb(
        &json!({
            "asset": { "version": "2.0" },
            "buffers": [{ "byteLength": 4 }],
            "bufferViews": [{ "buffer": 0, "byteOffset": 0, "byteLength": 4 }],
            "accessors": [{ "bufferView": 0, "componentType": 5126, "count": 500_000_000, "type": "VEC3" }],
            "meshes": [{ "primitives": [{ "attributes": { "POSITION": 0 } }] }],
        }),
        &[0u8; 4],
    );
    fs::write(tmp.path().join("oom.glb"), oom_glb).unwrap();
    let err = convert_urdf_xml_to_glb(
        r#"<robot name="o"><link name="a"><visual><geometry><mesh filename="oom.glb"/></geometry></visual></link></robot>"#,
        tmp.path(),
        ConvertUrdfOptions { use_env: false, ..Default::default() },
    )
    .unwrap_err();
    assert!(
        err.to_ascii_lowercase().contains("invalid count")
            || err.to_ascii_lowercase().contains("exceeds"),
        "got: {err}"
    );

    // 6. CLI rejects flag-prefixed value (`-o --physics`) and supports `--output=...`
    let urdf_path = tmp.path().join("cli2.urdf");
    let out_path = tmp.path().join("cli2.glb");
    fs::write(
        &urdf_path,
        r#"<robot name="c2"><link name="base"><visual><geometry><box size="0.1 0.1 0.1"/></geometry></visual></link></robot>"#,
    )
    .unwrap();
    let bad = Command::new(cli_bin())
        .args(["urdf", "convert", urdf_path.to_str().unwrap(), "-o", "--physics"])
        .output()
        .unwrap();
    assert!(!bad.status.success(), "-o --physics must fail");

    let good = Command::new(cli_bin())
        .args([
            "urdf",
            "convert",
            urdf_path.to_str().unwrap(),
            &format!("--output={}", out_path.display()),
            "--front-axis=x",
        ])
        .output()
        .unwrap();
    assert!(good.status.success(), "cli convert failed: {}", String::from_utf8_lossy(&good.stderr));
    assert!(out_path.exists());

    // inspect rejects extra args
    let bad_inspect = Command::new(cli_bin())
        .args(["inspect", out_path.to_str().unwrap(), "extra"])
        .output()
        .unwrap();
    assert!(!bad_inspect.status.success(), "inspect with extra arg must fail");
}

// ---------------------------------------------------------------------------
// 4. Negative & diagnostic tests
// ---------------------------------------------------------------------------
#[test]
fn rejects_xacro_collects_all_missing_meshes_and_catches_invalid_kinematics() {
    let tmp = TempDir::new("urdf-neg");
    let opts = || ConvertUrdfOptions { use_env: false, ..Default::default() };

    let err = convert_urdf_xml_to_glb(
        r#"<robot name="x" xmlns:xacro="http://www.ros.org/wiki/xacro"><xacro:property name="w" value="1"/><link name="a"/></robot>"#,
        tmp.path(),
        opts(),
    )
    .unwrap_err();
    assert!(err.to_ascii_lowercase().contains("unexpanded xacro"), "got: {err}");

    let err = convert_urdf_xml_to_glb(
        r#"<robot name="x"><link name="a"><visual><origin xyz="0 0 ${1+1}"/><geometry><box size="1 1 1"/></geometry></visual></link></robot>"#,
        tmp.path(),
        opts(),
    )
    .unwrap_err();
    assert!(err.to_ascii_lowercase().contains("unexpanded xacro"), "got: {err}");

    // Reports ALL missing meshes at once
    let err = convert_urdf_xml_to_glb(
        r#"<robot name="m">
          <link name="a">
            <visual><geometry><mesh filename="missing_one.stl"/></geometry></visual>
            <visual><geometry><mesh filename="missing_two.dae"/></geometry></visual>
          </link>
        </robot>"#,
        tmp.path(),
        opts(),
    )
    .unwrap_err();
    assert!(err.contains("missing_one.stl") && err.contains("missing_two.dae"), "got: {err}");

    // Kinematic cycle
    let err = convert_urdf_xml_to_glb(
        r#"<robot name="cyc">
          <link name="a"/><link name="b"/>
          <joint name="j1" type="fixed"><parent link="a"/><child link="b"/></joint>
          <joint name="j2" type="fixed"><parent link="b"/><child link="a"/></joint>
        </robot>"#,
        tmp.path(),
        opts(),
    )
    .unwrap_err();
    assert!(err.to_ascii_lowercase().contains("cycle"), "got: {err}");

    // Disconnected roots
    let err = convert_urdf_xml_to_glb(
        r#"<robot name="disc"><link name="a"/><link name="b"/></robot>"#,
        tmp.path(),
        opts(),
    )
    .unwrap_err();
    assert!(err.to_ascii_lowercase().contains("multiple disconnected root links"), "got: {err}");

    // Unsupported joint type
    let err = convert_urdf_xml_to_glb(
        r#"<robot name="flt"><link name="a"/><link name="b"/>
          <joint name="j1" type="floating"><parent link="a"/><child link="b"/></joint>
        </robot>"#,
        tmp.path(),
        opts(),
    )
    .unwrap_err();
    assert!(err.contains("unsupported joint type \"floating\""), "got: {err}");

    // Inverted limits
    let err = convert_urdf_xml_to_glb(
        r#"<robot name="lim"><link name="a"/><link name="b"/>
          <joint name="j1" type="revolute"><parent link="a"/><child link="b"/><limit lower="2" upper="1"/></joint>
        </robot>"#,
        tmp.path(),
        opts(),
    )
    .unwrap_err();
    assert!(err.contains("exceeds upper limit"), "got: {err}");

    // Mimic cycle
    let err = convert_urdf_xml_to_glb(
        r#"<robot name="mc"><link name="a"/><link name="b"/><link name="c"/>
          <joint name="j1" type="continuous"><parent link="a"/><child link="b"/><mimic joint="j2"/></joint>
          <joint name="j2" type="continuous"><parent link="b"/><child link="c"/><mimic joint="j1"/></joint>
        </robot>"#,
        tmp.path(),
        opts(),
    )
    .unwrap_err();
    assert!(err.to_ascii_lowercase().contains("mimic cycle"), "got: {err}");
}

// ---------------------------------------------------------------------------
// 5. CLI urdf convert + inspect (GLB, .tlrec, embedded GLB) round-trip
// ---------------------------------------------------------------------------
#[test]
fn cli_convert_and_inspect_glb_tlrec_and_embedded_glb() {
    let tmp = TempDir::new("urdf-cli");
    let urdf_path = tmp.path().join("mini.urdf");
    let glb_path = tmp.path().join("mini.glb");
    fs::write(
        &urdf_path,
        r#"<robot name="cli_bot">
          <link name="base"><visual><geometry><box size="0.2 0.2 0.2"/></geometry></visual></link>
          <link name="tip"><visual><geometry><sphere radius="0.05"/></geometry></visual></link>
          <joint name="j1" type="continuous"><parent link="base"/><child link="tip"/><origin xyz="0 0 0.2"/><axis xyz="0 0 1"/></joint>
        </robot>"#,
    )
    .unwrap();

    let out = Command::new(cli_bin())
        .args(["urdf", "convert", urdf_path.to_str().unwrap(), "-o", glb_path.to_str().unwrap()])
        .output()
        .unwrap();
    assert!(out.status.success(), "stderr: {}", String::from_utf8_lossy(&out.stderr));
    let stdout = String::from_utf8_lossy(&out.stdout);
    assert!(stdout.contains("Converted \"cli_bot\""), "stdout: {stdout}");

    let inspect_out =
        Command::new(cli_bin()).args(["inspect", glb_path.to_str().unwrap()]).output().unwrap();
    assert!(inspect_out.status.success());
    let inspect_json: Value = serde_json::from_slice(&inspect_out.stdout).unwrap();
    assert_eq!(inspect_json["robots"][0]["id"], "cli_bot");
    assert_eq!(inspect_json["joints"].as_array().unwrap().len(), 1);
    assert_eq!(inspect_json["joints"][0]["id"], "j1");

    let glb = fs::read(&glb_path).unwrap();
    let api_inspected = serde_json::to_value(inspect_robot_glb(&glb).unwrap()).unwrap();
    assert_eq!(api_inspected, inspect_json);
    RobotModel::from_bytes(&glb).unwrap();

    // Also verify `inspect` on a checked-in `.tlrec` fixture AND on an embedded GLB!
    let repo_root = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap().parent().unwrap();
    let tlrec_path = repo_root.join("robotics/testdata/recordings/so101_pick_with_gap.tlrec");
    let tlrec_out =
        Command::new(cli_bin()).args(["inspect", tlrec_path.to_str().unwrap()]).output().unwrap();
    assert!(
        tlrec_out.status.success(),
        "tlrec inspect failed: {}",
        String::from_utf8_lossy(&tlrec_out.stderr)
    );
    let tlrec_json: Value = serde_json::from_slice(&tlrec_out.stdout).unwrap();
    assert_eq!(tlrec_json["format"], "tlrec");
    assert_eq!(tlrec_json["jointTracks"].as_array().unwrap().len(), 6);

    // Embed a matching `.tlrec` recording (with an interior gap) into `mini.glb` and inspect it!
    let rec_bytes = encode_tlrec(&RecordingBuildInput {
        source_format: "synthetic".to_string(),
        start_time_ns: None,
        duration_ns: 2_000_000_000,
        metadata: RecordingExtraMetadata::default(),
        time_tables: vec![TimeTableInput {
            timestamps_ns: vec![0, 500_000_000, 1_500_000_000, 2_000_000_000],
            interior_gaps: vec![[500_000_000, 1_500_000_000]],
        }],
        joint_tracks: vec![JointTrackInput {
            joint_id: "j1".to_string(),
            time_table: 0,
            interpolation: TrackInterpolation::Linear,
            value_type: ValueType::F32,
            values: vec![0.0, 0.5, 1.0, 1.5],
        }],
        base_pose_tracks: vec![],
        object_tracks: vec![],
    })
    .unwrap();
    let embedded = embed_tlrec_into_glb(&glb, &rec_bytes).unwrap();
    let emb_json = inspect_bytes_to_json(&embedded).unwrap();
    assert_eq!(emb_json["embeddedRecording"]["format"], "tlrec");
    assert_eq!(emb_json["embeddedRecording"]["matchedJointCount"], 1);
    assert_eq!(emb_json["embeddedRecording"]["timelineGaps"].as_array().unwrap().len(), 1);
}

// ---------------------------------------------------------------------------
// 5b. Adversarial audit regressions (H1-H4, M4, L1, L3)
// ---------------------------------------------------------------------------
#[test]
fn audit_regressions_overflows_dos_depth_windows_pkg_hypot_and_cli_empty_args() {
    let tmp = TempDir::new("urdf-audit-r2");
    let opts = || ConvertUrdfOptions { use_env: false, ..Default::default() };

    // H1a: COLLADA <input offset="18446744073709551615"> must return Err, never panic / div-by-zero.
    fs::write(
        tmp.path().join("off_max.dae"),
        r##"<COLLADA version="1.4.1">
          <library_geometries><geometry id="g"><mesh>
            <source id="p"><float_array id="pa" count="9">0 0 0 1 0 0 0 1 0</float_array>
              <technique_common><accessor source="#pa" count="3" stride="3"/></technique_common></source>
            <vertices id="v"><input semantic="POSITION" source="#p"/></vertices>
            <triangles count="1"><input semantic="VERTEX" source="#v" offset="18446744073709551615"/><p>0 1 2</p></triangles>
          </mesh></geometry></library_geometries>
        </COLLADA>"##,
    )
    .unwrap();
    assert!(convert_urdf_xml_to_glb(
        r#"<robot name="h1a"><link name="a"><visual><geometry><mesh filename="off_max.dae"/></geometry></visual></link></robot>"#,
        tmp.path(),
        opts(),
    )
    .is_err());

    // H1b: COLLADA <polylist> huge <vcount> sum overflow must return Err, never wrap/hang.
    fs::write(
        tmp.path().join("vc_ovf.dae"),
        r##"<COLLADA version="1.4.1">
          <library_geometries><geometry id="g"><mesh>
            <source id="p"><float_array id="pa" count="9">0 0 0 1 0 0 0 1 0</float_array>
              <technique_common><accessor source="#pa" count="3" stride="3"/></technique_common></source>
            <vertices id="v"><input semantic="POSITION" source="#p"/></vertices>
            <polylist count="2"><input semantic="VERTEX" source="#v" offset="0"/>
              <vcount>9223372036854775807 9223372036854775807 4</vcount><p>0 1 2</p></polylist>
          </mesh></geometry></library_geometries>
        </COLLADA>"##,
    )
    .unwrap();
    assert!(convert_urdf_xml_to_glb(
        r#"<robot name="h1b"><link name="a"><visual><geometry><mesh filename="vc_ovf.dae"/></geometry></visual></link></robot>"#,
        tmp.path(),
        opts(),
    )
    .is_err());

    // H1c: COLLADA <accessor offset="18446744073709551615"> must not wrap `po + 2` and panic OOB.
    fs::write(
        tmp.path().join("acc_ovf.dae"),
        r##"<COLLADA version="1.4.1">
          <library_geometries><geometry id="g"><mesh>
            <source id="p"><float_array id="pa" count="9">0 0 0 1 0 0 0 1 0</float_array>
              <technique_common><accessor source="#pa" count="3" stride="3" offset="18446744073709551615"/></technique_common></source>
            <vertices id="v"><input semantic="POSITION" source="#p"/></vertices>
            <triangles count="1"><input semantic="VERTEX" source="#v" offset="0"/><p>0 1 2</p></triangles>
          </mesh></geometry></library_geometries>
        </COLLADA>"##,
    )
    .unwrap();
    assert!(convert_urdf_xml_to_glb(
        r#"<robot name="h1c"><link name="a"><visual><geometry><mesh filename="acc_ovf.dae"/></geometry></visual></link></robot>"#,
        tmp.path(),
        opts(),
    )
    .is_err());

    // H2: O(N) entity decoder handles 50k '&' without quadratic stall and ignores NUL `&#0;`.
    let amps = "&".repeat(50_000);
    let amp_urdf = format!(
        r#"<robot name="amp_ok&#0;"><link name="a"><visual><geometry><box size="0.1 0.1 0.1"/></geometry></visual></link><extra>{amps}</extra></robot>"#
    );
    let amp_res = convert_urdf_xml_to_glb(&amp_urdf, tmp.path(), opts()).unwrap();
    assert!(!amp_res.stats.robot_name.contains('\0'));

    // H3: Deep >512-link kinematic chain rejected cleanly before recursive GLB emission (no stack overflow).
    let mut deep = String::from(r#"<robot name="deep"><link name="l0"/>"#);
    for i in 1..=600 {
        deep.push_str(&format!(
            r#"<link name="l{i}"/><joint name="j{i}" type="fixed"><parent link="l{}"/><child link="l{i}"/></joint>"#,
            i - 1
        ));
    }
    deep.push_str("</robot>");
    let err = convert_urdf_xml_to_glb(&deep, tmp.path(), opts()).unwrap_err();
    assert!(err.to_ascii_lowercase().contains("maximum depth"), "got: {err}");

    // H4: Windows drive-letter package:// name (`package://C:/...`) rejected as invalid package name.
    let err = convert_urdf_xml_to_glb(
        r#"<robot name="win"><link name="a"><visual><geometry><mesh filename="package://C:/Windows/System32/a.stl"/></geometry></visual></link></robot>"#,
        tmp.path(),
        ConvertUrdfOptions { package_roots: vec![tmp.path().to_path_buf()], use_env: false, ..Default::default() },
    )
    .unwrap_err();
    assert!(err.to_ascii_lowercase().contains("invalid package name"), "got: {err}");

    // M4: Huge joint axis (`1e200 0 0`) and OBJ normal (`vn 1e200 0 0`) normalize cleanly via hypot3!
    fs::write(
        tmp.path().join("huge_vn.obj"),
        "v 0 0 0\nv 1 0 0\nv 0 1 0\nvn 1e200 0 0\nf 1//1 2//1 3//1\n",
    )
    .unwrap();
    let hypot_urdf = r#"<robot name="hypot_ok">
      <link name="base"><visual><geometry><mesh filename="huge_vn.obj"/></geometry></visual></link>
      <link name="tip"><visual><geometry><box size="0.1 0.1 0.1"/></geometry></visual></link>
      <joint name="j1" type="continuous"><parent link="base"/><child link="tip"/><axis xyz="1e200 0 0"/></joint>
    </robot>"#;
    let h_res = convert_urdf_xml_to_glb(hypot_urdf, tmp.path(), opts()).unwrap();
    let h_model = RobotModel::from_bytes(&h_res.glb).unwrap();
    assert!((h_model.metadata().joints[0].axis[0] - 1.0).abs() < 1e-12);

    // L1: GLB with negative `byteOffset` rejected instead of silently coerced to 0.
    let mut pos_buf = Vec::new();
    for v in [0.0f32, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0] {
        pos_buf.extend_from_slice(&v.to_le_bytes());
    }
    let neg_glb = build_tiny_glb(
        &json!({
            "asset": { "version": "2.0" },
            "buffers": [{ "byteLength": pos_buf.len() }],
            "bufferViews": [{ "buffer": 0, "byteOffset": -1, "byteLength": pos_buf.len() }],
            "accessors": [{ "bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3" }],
            "meshes": [{ "primitives": [{ "attributes": { "POSITION": 0 } }] }],
        }),
        &pos_buf,
    );
    fs::write(tmp.path().join("neg_off.glb"), neg_glb).unwrap();
    assert!(convert_urdf_xml_to_glb(
        r#"<robot name="neg"><link name="a"><visual><geometry><mesh filename="neg_off.glb"/></geometry></visual></link></robot>"#,
        tmp.path(),
        opts(),
    )
    .is_err());

    // L3: Empty `-o ""` fails with exit code 2 without converting.
    let u_path = tmp.path().join("tiny.urdf");
    fs::write(&u_path, r#"<robot name="t"><link name="a"/></robot>"#).unwrap();
    let empty_out = Command::new(cli_bin())
        .args(["urdf", "convert", u_path.to_str().unwrap(), "-o", ""])
        .output()
        .unwrap();
    assert_eq!(empty_out.status.code(), Some(2));
}

// ---------------------------------------------------------------------------
// 6. Optional 3-robot conformance test (when REF_ROBOTS_DIR is provided)
// ---------------------------------------------------------------------------
#[test]
fn reference_3_robot_conformance_when_env_set() {
    let Ok(ref_dir_raw) = std::env::var("REF_ROBOTS_DIR") else {
        return;
    };
    let ref_dir = PathBuf::from(ref_dir_raw);
    let specs = [
        (
            "so101",
            ref_dir.join("so101/Simulation/SO101/so101_new_calib.urdf"),
            vec![ref_dir.join("so101/Simulation/SO101")],
            6usize,
            0usize,
            1usize,
        ),
        (
            "panda",
            ref_dir.join("panda/panda_description/urdf/panda.urdf"),
            vec![ref_dir.join("panda")],
            9usize,
            1usize,
            0usize,
        ),
        (
            "go2",
            ref_dir.join("go2/robots/go2_description/urdf/go2_description.urdf"),
            vec![ref_dir.join("go2/robots")],
            12usize,
            0usize,
            3usize,
        ),
    ];

    for (name, urdf, roots, expected_movable, expected_mimic, expected_min_frames) in specs {
        let res = convert_urdf_file_to_glb(
            &urdf,
            ConvertUrdfOptions {
                package_roots: roots,
                use_env: false,
                include_collision: true,
                ..Default::default()
            },
        )
        .unwrap_or_else(|e| panic!("{name} conversion failed: {e}"));
        assert_eq!(res.stats.movable_joint_count, expected_movable, "{name} movable joints");
        assert_eq!(res.stats.mimic_joint_count, expected_mimic, "{name} mimic joints");
        assert!(res.stats.frame_count >= expected_min_frames, "{name} frames");
        assert!(res.stats.triangle_count > 1000, "{name} triangle count");

        let model = RobotModel::from_bytes(&res.glb).unwrap();
        assert_eq!(model.metadata().joints.len(), expected_movable, "{name} core joint count");
        assert_eq!(model.metadata().frames.len(), res.stats.frame_count, "{name} core frame count");
        eprintln!(
            "[conformance] {name}: {:.1} KB, {} links, {} movable joints ({} mimic), {} frames, {} tris",
            res.stats.glb_bytes as f64 / 1024.0,
            res.stats.link_count,
            res.stats.movable_joint_count,
            res.stats.mimic_joint_count,
            res.stats.frame_count,
            res.stats.triangle_count
        );
    }
}
