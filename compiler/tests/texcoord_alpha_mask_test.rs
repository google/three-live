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

//! End-to-end Rust compiler + software rasterizer + USDZ parity tests for:
//!  1. `texture.channel = 1` -> glTF `texCoord: 1`, `TEXCOORD_1`, USDZ `st1`,
//!     and `render_scene_rgba` sampling `uv1` instead of `uv0`.
//!  2. `material.alphaTest` -> glTF `alphaMode: "MASK"` + `alphaCutoff`,
//!     USDZ `inputs:opacityThreshold` + `DiffuseTexture.outputs:a`,
//!     and `render_scene_rgba` discarding cutout pixels below `alpha_cutoff`.

use serde_json::Value;
use three_live_compiler::{
    read_glb, render_scene_rgba, transcode_three_to_glb, transcode_three_to_usdz,
    validate_glb_bytes, validate_three_script, RenderOptions, RenderViewMode,
};

fn parse_glb_json(glb: &[u8]) -> Value {
    assert!(glb.len() >= 20, "GLB too short");
    let json_len = u32::from_le_bytes([glb[12], glb[13], glb[14], glb[15]]) as usize;
    serde_json::from_slice(&glb[20..20 + json_len]).expect("valid GLB JSON")
}

fn extract_usda_from_usdz(usdz: &[u8]) -> String {
    let mut off = 0usize;
    while off + 30 <= usdz.len()
        && u32::from_le_bytes([usdz[off], usdz[off + 1], usdz[off + 2], usdz[off + 3]])
            == 0x0403_4b50
    {
        let comp_len =
            u32::from_le_bytes([usdz[off + 18], usdz[off + 19], usdz[off + 20], usdz[off + 21]])
                as usize;
        let name_len = u16::from_le_bytes([usdz[off + 26], usdz[off + 27]]) as usize;
        let extra_len = u16::from_le_bytes([usdz[off + 28], usdz[off + 29]]) as usize;
        let name = std::str::from_utf8(&usdz[off + 30..off + 30 + name_len]).unwrap_or("");
        let data_start = off + 30 + name_len + extra_len;
        if name.ends_with(".usda") {
            return String::from_utf8_lossy(&usdz[data_start..data_start + comp_len]).into_owned();
        }
        off = data_start + comp_len;
    }
    String::new()
}

fn pixel_at(rgba: &[u8], w: u32, x: u32, y: u32) -> [u8; 4] {
    let i = ((y * w + x) * 4) as usize;
    [rgba[i], rgba[i + 1], rgba[i + 2], rgba[i + 3]]
}

#[test]
fn test_emissive_map_channel_1_glb_usdz_and_render_parity() {
    // Quad facing +Z camera: uv0 points entirely at the LEFT (black) texel (u in [0.05, 0.25]),
    // while uv1 points entirely at the RIGHT (bright green) texel (u in [0.75, 0.95]).
    // With emissiveMap.channel = 1, the rendered quad must glow bright green!
    let script = r#"
        const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
        camera.position.set(0, 0, 2.5);
        camera.lookAt(0, 0, 0);
        scene.add(camera);

        const g = new THREE.PlaneGeometry(2, 2);
        const uv0 = g.attributes.uv;
        const uv0Arr = new Float32Array(uv0.count * 2);
        const uv1Arr = new Float32Array(uv0.count * 2);
        for (let i = 0; i < uv0.count; i++) {
            uv0Arr[i * 2] = 0.05 + uv0.getX(i) * 0.2;
            uv0Arr[i * 2 + 1] = uv0.getY(i);
            uv1Arr[i * 2] = 0.75 + uv0.getX(i) * 0.2;
            uv1Arr[i * 2 + 1] = uv0.getY(i);
        }
        g.setAttribute('uv', new THREE.BufferAttribute(uv0Arr, 2));
        g.setAttribute('uv1', new THREE.BufferAttribute(uv1Arr, 2));

        // 2x1 RGBA texture: left pixel black, right pixel pure bright green.
        const emTex = new THREE.DataTexture(
            new Uint8Array([0, 0, 0, 255, 0, 255, 0, 255]),
            2,
            1
        );
        emTex.channel = 1;
        emTex.needsUpdate = true;

        const mat = new THREE.MeshStandardMaterial({
            name: 'EmissiveUv1Panel',
            color: 0x000000,
            roughness: 1.0,
            metalness: 0.0,
            emissive: 0xffffff,
            emissiveIntensity: 1.5,
            emissiveMap: emTex,
        });
        scene.add(new THREE.Mesh(g, mat));
    "#;

    let glb = transcode_three_to_glb(script).expect("compile emissive channel 1 to GLB");
    let gltf = parse_glb_json(&glb);
    assert_eq!(gltf["materials"][0]["emissiveTexture"]["texCoord"].as_u64(), Some(1));
    assert!(
        gltf["meshes"][0]["primitives"][0]["attributes"]["TEXCOORD_1"].is_number(),
        "mesh must export TEXCOORD_1 even without aoMap/lightMap"
    );

    let (validated_sg, diags) = validate_glb_bytes(&glb);
    assert!(validated_sg.is_some(), "validate_glb_bytes must parse GLB");
    let bad: Vec<_> = diags.iter().filter(|d| d.severity != "info").collect();
    assert!(bad.is_empty(), "expected 0 warnings/errors from validate_glb_bytes, got {bad:?}");

    let sg = read_glb(&glb).expect("read_glb");
    assert_eq!(sg.materials[0].emissive_tex_coord, 1);
    assert_eq!(sg.meshes[0].uvs1.len(), 4);

    // Raw compile path (three-author.ts -> engine.rs) parity.
    let raw_sg = validate_three_script(script).expect("validate_three_script raw path");
    assert_eq!(raw_sg.materials[0].emissive_tex_coord, 1);
    assert_eq!(raw_sg.meshes[0].uvs1.len(), 4);

    // Software rasterizer must sample uv1 (green), NOT uv0 (black).
    let opts = RenderOptions {
        width: 64,
        height: 64,
        view: RenderViewMode::Camera,
        show_grid: false,
        show_annotations: false,
        ..Default::default()
    };
    let (w, h, rgba) = render_scene_rgba(&sg, &opts);
    let center = pixel_at(&rgba, w, w / 2, h / 2);
    assert!(
        center[1] > 180 && center[0] < 60 && center[2] < 60,
        "center pixel must be bright green from uv1 emissiveMap, got {center:?}"
    );

    // USDZ must bind EmissiveTexture to PrimvarReader1 (st1).
    let usdz = transcode_three_to_usdz(script).expect("compile emissive channel 1 to USDZ");
    let usda = extract_usda_from_usdz(&usdz);
    assert!(usda.contains("primvars:st1"), "USDZ must emit primvars:st1");
    assert!(usda.contains("def Shader \"PrimvarReader1\""), "USDZ must emit PrimvarReader1");
    assert!(
        usda.contains("PrimvarReader1.outputs:result"),
        "USDZ must wire EmissiveTexture to PrimvarReader1"
    );
}

#[test]
fn test_alpha_test_mask_glb_usdz_and_render_cutout_parity() {
    // Foreground quad at z = 0 with a 2x1 RGBA baseColor texture:
    //   left pixel (u < 0.5): opaque bright red (255, 0, 0, 255)
    //   right pixel (u >= 0.5): transparent (255, 0, 0, 0)
    // With alphaTest = 0.5, the right half MUST be discarded so the solid bright blue
    // backdrop quad at z = -0.5 shows cleanly through!
    let script = r#"
        const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
        camera.position.set(0, 0, 2.5);
        camera.lookAt(0, 0, 0);
        scene.add(camera);

        const bgMat = new THREE.MeshStandardMaterial({
            name: 'BlueBackdrop',
            color: 0x000000,
            emissive: 0x0040ff,
            emissiveIntensity: 1.5,
        });
        const bg = new THREE.Mesh(new THREE.PlaneGeometry(4, 4), bgMat);
        bg.position.set(0, 0, -0.5);
        scene.add(bg);

        const cutTex = new THREE.DataTexture(
            new Uint8Array([255, 20, 20, 255, 255, 20, 20, 0]),
            2,
            1
        );
        cutTex.needsUpdate = true;
        const cutMat = new THREE.MeshStandardMaterial({
            name: 'CutoutCard',
            color: 0xffffff,
            map: cutTex,
            alphaTest: 0.5,
            roughness: 0.9,
            metalness: 0.0,
        });
        const card = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), cutMat);
        scene.add(card);
    "#;

    let glb = transcode_three_to_glb(script).expect("compile alphaTest mask to GLB");
    let gltf = parse_glb_json(&glb);
    let cut_gltf_mat = gltf["materials"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["name"].as_str() == Some("CutoutCard"))
        .expect("CutoutCard material in GLB");
    assert_eq!(cut_gltf_mat["alphaMode"].as_str(), Some("MASK"));
    assert!((cut_gltf_mat["alphaCutoff"].as_f64().unwrap() - 0.5).abs() < 1e-6);

    let (validated_sg, diags) = validate_glb_bytes(&glb);
    assert!(validated_sg.is_some(), "validate_glb_bytes must parse MASK GLB");
    let bad: Vec<_> = diags.iter().filter(|d| d.severity != "info").collect();
    assert!(bad.is_empty(), "expected 0 warnings/errors from validate_glb_bytes, got {bad:?}");

    let sg = read_glb(&glb).expect("read_glb");
    let cut_mat =
        sg.materials.iter().find(|m| m.name == "CutoutCard").expect("CutoutCard in SceneGraph");
    assert!(cut_mat.alpha_mask, "Material3D.alpha_mask must be true");
    assert!(!cut_mat.alpha_blend, "Material3D.alpha_blend must be false");
    assert!((cut_mat.alpha_cutoff - 0.5).abs() < 1e-5);

    // Raw compile path parity.
    let raw_sg = validate_three_script(script).expect("validate_three_script");
    let raw_cut = raw_sg.materials.iter().find(|m| m.name == "CutoutCard").unwrap();
    assert!(raw_cut.alpha_mask);
    assert!(!raw_cut.alpha_blend);
    assert!((raw_cut.alpha_cutoff - 0.5).abs() < 1e-5);

    // Render and verify left half is red (kept) and right half shows blue backdrop (discarded)!
    let opts = RenderOptions {
        width: 64,
        height: 64,
        view: RenderViewMode::Camera,
        show_grid: false,
        show_annotations: false,
        ..Default::default()
    };
    let (w, h, rgba) = render_scene_rgba(&sg, &opts);
    let left_px = pixel_at(&rgba, w, w / 3, h / 2);
    let right_px = pixel_at(&rgba, w, (w * 2) / 3, h / 2);
    assert!(
        left_px[0] > left_px[2].saturating_add(60),
        "left half of cutout card must be red (opaque kept), got {left_px:?}"
    );
    assert!(
        right_px[2] > right_px[0].saturating_add(80),
        "right half of cutout card must be discarded showing blue backdrop, got {right_px:?}"
    );

    // Also verify PBR-fragment path (with an emissiveMap present alongside alphaTest).
    let pbr_script = script
        .replace("alphaTest: 0.5,", "alphaTest: 0.5, emissive: 0x220000, emissiveMap: cutTex,");
    let pbr_glb = transcode_three_to_glb(&pbr_script).expect("compile PBR MASK GLB");
    let pbr_sg = read_glb(&pbr_glb).expect("read PBR MASK GLB");
    let (pw, ph, prgba) = render_scene_rgba(&pbr_sg, &opts);
    let pbr_left = pixel_at(&prgba, pw, pw / 3, ph / 2);
    let pbr_right = pixel_at(&prgba, pw, (pw * 2) / 3, ph / 2);
    assert!(
        pbr_left[0] > pbr_left[2].saturating_add(60),
        "PBR path left half must be red (kept), got {pbr_left:?}"
    );
    assert!(
        pbr_right[2] > pbr_right[0].saturating_add(80),
        "PBR path right half must be discarded showing blue backdrop, got {pbr_right:?}"
    );

    // USDZ must emit inputs:opacityThreshold = 0.5 and wire DiffuseTexture.outputs:a.
    let usdz = transcode_three_to_usdz(script).expect("compile alphaTest mask to USDZ");
    let usda = extract_usda_from_usdz(&usdz);
    assert!(
        usda.contains("float inputs:opacityThreshold = 0.5"),
        "USDZ must emit opacityThreshold = 0.5"
    );
    assert!(
        usda.contains("DiffuseTexture.outputs:a"),
        "USDZ must connect DiffuseTexture.outputs:a to inputs:opacity"
    );
    assert!(usda.contains("float outputs:a"), "USDZ DiffuseTexture must declare outputs:a");
}

#[test]
fn test_raw_extract_opacity_node_and_uv0_lightmap_transform_parity() {
    let script = r#"
        const lmTex = new THREE.DataTexture(new Uint8Array([200, 200, 200, 255]), 1, 1);
        lmTex.repeat.set(2, 3);
        lmTex.needsUpdate = true;

        // Mesh without uv1: lightMap resolves to channel 0 -> raw_uvs gets repeat (2, 3).
        const lmMat = new THREE.MeshStandardMaterial({
            name: 'Uv0LightMap',
            lightMap: lmTex,
        });
        scene.add(new THREE.Mesh(new THREE.PlaneGeometry(1, 1), lmMat));

        // Material with opacityNode + alphaTest: BLEND must win over MASK on raw extract too.
        const opMat = new THREE.MeshStandardMaterial({
            name: 'OpacityNodeMat',
            alphaTest: 0.4,
        });
        opMat.opacityNode = THREE.TSL.float(0.6);
        scene.add(new THREE.Mesh(new THREE.PlaneGeometry(1, 1), opMat));
    "#;

    let raw_sg = validate_three_script(script).expect("validate_three_script raw path");
    let lm_mesh = &raw_sg.meshes[0];
    assert!(lm_mesh.uvs1.is_empty(), "mesh 0 has no uv1");
    let max_u = lm_mesh.uvs.iter().map(|uv| uv[0]).fold(0.0f32, f32::max);
    let max_v = lm_mesh.uvs.iter().map(|uv| uv[1]).fold(0.0f32, f32::max);
    assert!(
        (max_u - 2.0).abs() < 1e-4 && (max_v - 3.0).abs() < 1e-4,
        "lightMap repeat (2,3) without uv1 must transform uv0; got max=({max_u}, {max_v})"
    );

    let op_mat = raw_sg.materials.iter().find(|m| m.name == "OpacityNodeMat").unwrap();
    assert!(op_mat.alpha_blend, "opacityNode must set alpha_blend=true on raw extract");
    assert!(!op_mat.alpha_mask, "opacityNode BLEND must override alphaTest MASK on raw extract");

    let glb = transcode_three_to_glb(script).expect("compile to GLB");
    let gltf = parse_glb_json(&glb);
    let gltf_op = gltf["materials"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["name"].as_str() == Some("OpacityNodeMat"))
        .unwrap();
    assert_eq!(gltf_op["alphaMode"].as_str(), Some("BLEND"));
    assert!(gltf_op.get("alphaCutoff").is_none());
}
