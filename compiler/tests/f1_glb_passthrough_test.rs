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

//! F1 — First-class `.glb` input pass-through integration tests across:
//! - P1b-i / P1b-ii: opaque RGBA8->RGB8/Gray8 + adaptive 5-filter PNG stripping (bufferView &
//!   data: URI, incl. on pre-compressed `EXT_meshopt_compression` GLBs) and `--texture-format`
//!   (`png`, `jpeg`, `webp`/`ktx2` role classification keeping `MOZ_lightmap` & `lightMapMoods` as
//!   `DataSrgb`).
//! - P4-lite: `MOZ_lightmap` (`TEXCOORD_1`, `intensity`, `KHR_texture_transform`) +
//!   `extras.xr.lightMapMoods` pass-through across `--asset-dir` splicing (non-zero texture index
//!   remapping + `extensionsUsed` propagation + out-of-range validation), `batch_static_glb`,
//!   `pool_glb_buffer_views`, `compress_glb(Quantize|Meshopt)`, USDZ export (`primvars:st1` +
//!   baked `KHR_texture_transform` + `LightmapTexture` + `lightMapMoods`), standalone HTML export,
//!   and `read_glb` + `render_scene_rgba` mood swap!
//! - P5a / P5b: bufferView pooling on raw `.glb` (`--compress=none`), `--compress=quantize|meshopt`,
//!   `--batch-static=merge|preserve-ids`, pre-compressed meshopt/quantized/multi-fallback inputs.
//! - P6b: `-o out.html --standalone` auto-inlined plugins (`meshopt`, `procedural`, `lighting` for
//!   `lightMapMoods` on lean WebGL, `walkthrough`) & `--embed-source=script` unused-flag warnings.
//! - `three-author.ts`: `ENABLE_SERVER_EXTRACT` (`ThreeEngine::execute`) `raw_uvs1` remap on
//!   seam-split `uvSpace: 'world-metric'` meshes (both single-group and multi-group).

#![cfg(feature = "cli")]

use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use three_live_compiler::asset_resolver::{resolve_assets_in_glb_from_dir, AssetResolverLimits};
use three_live_compiler::glb::read_glb;
use three_live_compiler::glb_compress::{
    compress_glb, pool_glb_buffer_views, recompress_glb_png_uris, GlbCompression,
};
use three_live_compiler::html_export::{
    inspect_glb_features, plan_export_scripts, HtmlExportOptions, HtmlPayload, HtmlRenderer,
    PLUGIN_LAYERS_BUNDLE, PLUGIN_LIGHTING_BUNDLE, PLUGIN_MESHOPT_BUNDLE, PLUGIN_PROCEDURAL_BUNDLE,
    PLUGIN_WALKTHROUGH_BUNDLE, RUNTIME_WEBGL_VIEWER_BUNDLE, RUNTIME_WEBGPU_BUNDLE,
};
use three_live_compiler::kernels::{decode_base64_str, decode_png_rgba, encode_base64};
use three_live_compiler::mesh_batch::{batch_static_glb, BatchStaticMode};
use three_live_compiler::render::{
    encode_png_rgba, render_scene_rgba, RenderOptions, RenderViewMode,
};
use three_live_compiler::texture_compress::{
    reencode_glb_textures, reencode_glb_textures_with, TextureCompressOptions, TextureFormat,
    TextureRole,
};
use three_live_compiler::usdz::calculate_crc32;
use three_live_compiler::ThreeEngine;

// ---------------------------------------------------------------------------
// Helpers: temp dirs, GLB pack/unpack, PNG builders, gzip & ZIP readers
// ---------------------------------------------------------------------------

struct TempDir(PathBuf);

impl TempDir {
    fn new(tag: &str) -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let id = NEXT.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("tl_f1_{}_{}_{}", tag, std::process::id(), id));
        let _ = fs::remove_dir_all(&dir);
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

fn push4(bin: &mut Vec<u8>, data: &[u8]) -> usize {
    while bin.len() % 4 != 0 {
        bin.push(0);
    }
    let off = bin.len();
    bin.extend_from_slice(data);
    off
}

fn pack_glb(gltf: &Value, bin: &[u8]) -> Vec<u8> {
    let mut jb = serde_json::to_vec(gltf).unwrap();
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

fn unpack_glb(glb: &[u8]) -> (Value, Vec<u8>) {
    assert!(glb.len() >= 20 && &glb[0..4] == b"glTF", "invalid GLB magic");
    let total = u32::from_le_bytes(glb[8..12].try_into().unwrap()) as usize;
    assert!(total <= glb.len());
    let jlen = u32::from_le_bytes(glb[12..16].try_into().unwrap()) as usize;
    assert_eq!(&glb[16..20], b"JSON");
    let gltf: Value = serde_json::from_slice(&glb[20..20 + jlen]).expect("parse GLB JSON");
    let bstart = 20 + jlen;
    let bin = if bstart + 8 <= total && &glb[bstart + 4..bstart + 8] == b"BIN\0" {
        let blen = u32::from_le_bytes(glb[bstart..bstart + 4].try_into().unwrap()) as usize;
        assert!(bstart + 8 + blen <= total);
        glb[bstart + 8..bstart + 8 + blen].to_vec()
    } else {
        Vec::new()
    };
    (gltf, bin)
}

fn image_bytes<'a>(gltf: &Value, bin: &'a [u8], img_idx: usize) -> &'a [u8] {
    let bvi = gltf["images"][img_idx]["bufferView"].as_u64().expect("image bufferView") as usize;
    let bv = &gltf["bufferViews"][bvi];
    let off = bv["byteOffset"].as_u64().unwrap_or(0) as usize;
    let len = bv["byteLength"].as_u64().unwrap() as usize;
    assert_eq!(off % 4, 0, "image[{img_idx}] bufferView offset {off} must be 4-byte aligned");
    &bin[off..off + len]
}

/// Encodes an 8-bit PNG with filter=None (`0`) at `deflate_level` and explicit `color_type`
/// (`2` = RGB8, `6` = RGBA8) to simulate suboptimal Blender/Pascal PNG exports.
fn encode_suboptimal_png(
    w: u32,
    h: u32,
    rgba: &[u8],
    color_type: u8,
    deflate_level: u8,
) -> Vec<u8> {
    let (wu, hu) = (w as usize, h as usize);
    let bpp = if color_type == 2 { 3 } else { 4 };
    let mut raw = Vec::with_capacity(hu * (1 + wu * bpp));
    for y in 0..hu {
        raw.push(0); // filter = None (worst for smooth gradients)
        for x in 0..wu {
            let p = (y * wu + x) * 4;
            raw.push(rgba[p]);
            raw.push(rgba[p + 1]);
            raw.push(rgba[p + 2]);
            if bpp == 4 {
                raw.push(rgba[p + 3]);
            }
        }
    }
    let zlib = miniz_oxide::deflate::compress_to_vec_zlib(&raw, deflate_level);
    let mut png = Vec::with_capacity(64 + zlib.len());
    png.extend_from_slice(b"\x89PNG\r\n\x1a\n");
    let chunk = |out: &mut Vec<u8>, tag: &[u8; 4], data: &[u8]| {
        out.extend_from_slice(&(data.len() as u32).to_be_bytes());
        let s = out.len();
        out.extend_from_slice(tag);
        out.extend_from_slice(data);
        out.extend_from_slice(&calculate_crc32(&out[s..]).to_le_bytes());
    };
    let mut ihdr = [0u8; 13];
    ihdr[0..4].copy_from_slice(&w.to_be_bytes());
    ihdr[4..8].copy_from_slice(&h.to_be_bytes());
    ihdr[8] = 8;
    ihdr[9] = color_type;
    chunk(&mut png, b"IHDR", &ihdr);
    chunk(&mut png, b"IDAT", &zlib);
    chunk(&mut png, b"IEND", &[]);
    png
}

fn make_gradient_rgba(w: u32, h: u32, r_bias: u8, g_bias: u8, b_bias: u8, alpha: u8) -> Vec<u8> {
    let mut out = Vec::with_capacity((w * h * 4) as usize);
    for y in 0..h {
        for x in 0..w {
            let fx = (x * 255 / w.max(1)) as u8;
            let fy = (y * 255 / h.max(1)) as u8;
            let n = ((x.wrapping_mul(17) ^ y.wrapping_mul(31)) & 15) as u8;
            out.push(r_bias.saturating_add(fx / 4).saturating_add(n));
            out.push(g_bias.saturating_add(fy / 4).saturating_add(n / 2));
            out.push(b_bias.saturating_add((fx ^ fy) / 5));
            out.push(alpha);
        }
    }
    out
}

fn make_noisy_color_rgba(w: u32, h: u32) -> Vec<u8> {
    let mut out = Vec::with_capacity((w * h * 4) as usize);
    for y in 0..h {
        for x in 0..w {
            let s = x.wrapping_mul(374761393).wrapping_add(y.wrapping_mul(668265263));
            let m = (s ^ (s >> 13)).wrapping_mul(1274126177);
            let r = (90 + ((x * 110 / w) as u32) + (m & 31)) as u8;
            let g = (75 + ((y * 100 / h) as u32) + ((m >> 8) & 31)) as u8;
            let b = (60 + (((x + y) * 50 / (w + h)) as u32) + ((m >> 16) & 31)) as u8;
            out.extend_from_slice(&[r, g, b, 255]);
        }
    }
    out
}

fn make_solid_tinted_rgba(w: u32, h: u32, rgb: [u8; 3]) -> Vec<u8> {
    let mut out = Vec::with_capacity((w * h * 4) as usize);
    for y in 0..h {
        for x in 0..w {
            // Tiny 1-step gradient so PNG adaptive filtering compresses cleanly & pixels stay tinted.
            let d = ((x + y) & 1) as u8;
            out.extend_from_slice(&[
                rgb[0].saturating_sub(d),
                rgb[1].saturating_sub(d),
                rgb[2].saturating_sub(d),
                255,
            ]);
        }
    }
    out
}

fn make_gray_rgba(w: u32, h: u32) -> Vec<u8> {
    let mut out = Vec::with_capacity((w * h * 4) as usize);
    for y in 0..h {
        for x in 0..w {
            let v = ((x * 13 + y * 29) & 255) as u8;
            out.extend_from_slice(&[v, v, v, 255]);
        }
    }
    out
}

/// Builds a grid quad (`n x n` cells) facing +Z with POSITION, NORMAL, TEXCOORD_0, TEXCOORD_1
/// (enough vertices to trigger real `EXT_meshopt_compression` when `--compress=meshopt` is set).
fn make_quad_grid(
    n: usize,
    x0: f32,
    y0: f32,
    size: f32,
) -> (Vec<f32>, Vec<f32>, Vec<f32>, Vec<f32>, Vec<u16>) {
    let stride = n + 1;
    let mut pos = Vec::with_capacity(stride * stride * 3);
    let mut nrm = Vec::with_capacity(stride * stride * 3);
    let mut uv0 = Vec::with_capacity(stride * stride * 2);
    let mut uv1 = Vec::with_capacity(stride * stride * 2);
    let mut idx = Vec::with_capacity(n * n * 6);
    for iy in 0..=n {
        let v = iy as f32 / n as f32;
        for ix in 0..=n {
            let u = ix as f32 / n as f32;
            pos.extend_from_slice(&[x0 + u * size, y0 + v * size, 0.0]);
            nrm.extend_from_slice(&[0.0, 0.0, 1.0]);
            uv0.extend_from_slice(&[u, v]);
            // Distinct UV1 range inside [0, 1] so TEXCOORD_1 preservation is unambiguous.
            uv1.extend_from_slice(&[0.1 + 0.6 * u, 0.2 + 0.5 * v]);
        }
    }
    for iy in 0..n {
        for ix in 0..n {
            let a = (iy * stride + ix) as u16;
            let b = a + 1;
            let c = a + stride as u16;
            let d = c + 1;
            idx.extend_from_slice(&[a, b, d, a, d, c]);
        }
    }
    (pos, nrm, uv0, uv1, idx)
}

fn f32_bytes(v: &[f32]) -> Vec<u8> {
    v.iter().flat_map(|x| x.to_le_bytes()).collect()
}

fn u16_bytes(v: &[u16]) -> Vec<u8> {
    v.iter().flat_map(|x| x.to_le_bytes()).collect()
}

fn pos_minmax(pos: &[f32]) -> ([f32; 3], [f32; 3]) {
    let mut mn = [f32::INFINITY; 3];
    let mut mx = [f32::NEG_INFINITY; 3];
    for ch in pos.chunks_exact(3) {
        for i in 0..3 {
            mn[i] = mn[i].min(ch[i]);
            mx[i] = mx[i].max(ch[i]);
        }
    }
    (mn, mx)
}

/// Extracts all entries from a ZIP/USDZ archive (stored method 0 or deflate method 8).
fn read_zip_entries(zip: &[u8]) -> HashMap<String, Vec<u8>> {
    assert!(zip.len() >= 30 && &zip[0..4] == b"PK\x03\x04", "invalid ZIP/USDZ magic");
    let mut out = HashMap::new();
    let mut pos = 0usize;
    while pos + 30 <= zip.len() && &zip[pos..pos + 4] == b"PK\x03\x04" {
        let method = u16::from_le_bytes(zip[pos + 8..pos + 10].try_into().unwrap());
        let comp_len = u32::from_le_bytes(zip[pos + 18..pos + 22].try_into().unwrap()) as usize;
        let name_len = u16::from_le_bytes(zip[pos + 26..pos + 28].try_into().unwrap()) as usize;
        let extra_len = u16::from_le_bytes(zip[pos + 28..pos + 30].try_into().unwrap()) as usize;
        let nstart = pos + 30;
        let dstart = nstart + name_len + extra_len;
        let dend = dstart + comp_len;
        assert!(dend <= zip.len(), "truncated ZIP entry");
        let name = String::from_utf8_lossy(&zip[nstart..nstart + name_len]).to_string();
        let data = match method {
            0 => zip[dstart..dend].to_vec(),
            8 => miniz_oxide::inflate::decompress_to_vec(&zip[dstart..dend]).expect("inflate zip"),
            other => panic!("unsupported ZIP method {other}"),
        };
        out.insert(name, data);
        pos = dend;
    }
    out
}

/// Extracts and gunzips the embedded GLB payload from a standalone HTML export.
fn extract_html_glb(html: &str) -> Vec<u8> {
    let start_tag = r#"<script id="three-live-glb" type="application/gzip+base64">"#;
    let s = html.find(start_tag).expect("missing #three-live-glb") + start_tag.len();
    let e = html[s..].find("</script>").expect("missing closing </script>");
    let b64 = &html[s..s + e];
    let gz = decode_base64_str(b64, 16 * 1024 * 1024).expect("decode html glb base64");
    assert!(gz.len() >= 18 && gz[0] == 0x1f && gz[1] == 0x8b && gz[2] == 0x08, "invalid gzip");
    let raw = miniz_oxide::inflate::decompress_to_vec(&gz[10..gz.len() - 8]).expect("gunzip");
    let expected_crc = u32::from_le_bytes(gz[gz.len() - 8..gz.len() - 4].try_into().unwrap());
    assert_eq!(calculate_crc32(&raw), expected_crc, "gzip CRC mismatch");
    raw
}

fn make_stub_dist_dir(parent: &Path) -> PathBuf {
    let dist = parent.join("dist");
    fs::create_dir_all(&dist).unwrap();
    for name in [
        RUNTIME_WEBGPU_BUNDLE,
        RUNTIME_WEBGL_VIEWER_BUNDLE,
        "three-live.min.js",
        PLUGIN_MESHOPT_BUNDLE,
        PLUGIN_PROCEDURAL_BUNDLE,
        PLUGIN_LIGHTING_BUNDLE,
        PLUGIN_WALKTHROUGH_BUNDLE,
        PLUGIN_LAYERS_BUNDLE,
        "three-live-interactivity.min.js",
        "three-live-mirrors.min.js",
    ] {
        fs::write(
            dist.join(name),
            format!("/* stub:{name} */window.__tl_{}=1;\n", name.replace(['-', '.'], "_")),
        )
        .unwrap();
    }
    dist
}

fn cli_bin() -> &'static str {
    env!("CARGO_BIN_EXE_three-live-cli")
}

/// Builds a realistic external Pascal/Blender-style GLB with:
/// - img 0: opaque RGBA8 noisy color albedo (64x64, DEFLATE-6 RGBA8 -> strips to RGB8 or JPEG)
/// - img 1: opaque RGBA8 grayscale occlusion map (32x32 -> strips to Gray8)
/// - img 2: translucent RGBA8 PNG (32x32 -> must stay lossless RGBA8)
/// - img 3: opaque RGBA8 warm-red day `MOZ_lightmap` (32x32, stored -> strips to RGB8, NEVER JPEG)
/// - img 4: opaque RGBA8 cool-blue night `lightMapMoods.night` (32x32, stored -> strips to RGB8, NEVER JPEG)
/// - img 5: `DATA:image/PNG;base64,...` URI opaque RGBA8 dusk `lightMapMoods.dusk` (migrated to BV + RGB8!)
/// - img 6: suboptimal RGB8 PNG (64x64 gradient, filter=None, level 1 -> shrunk via adaptive filter)
/// - 6 separate static meshes (with 6*5 = 30 unpooled mesh bufferViews! Mix of f32 and normalized
///   u16 TEXCOORD_1, plus an indexed & non-indexed pair sharing material 0) + 1 animated mesh node
///   (excluded from batching) + 1 translucent mesh node (excluded from batching).
fn build_pascal_style_external_glb() -> (Vec<u8>, Vec<u8>) {
    let albedo_rgba = make_noisy_color_rgba(64, 64);
    let gray_rgba = make_gray_rgba(32, 32);
    let mut alpha_rgba = make_gradient_rgba(32, 32, 40, 120, 180, 255);
    alpha_rgba[3] = 96;
    alpha_rgba[7] = 0;
    let lm_day_rgba = make_solid_tinted_rgba(32, 32, [245, 50, 40]);
    let lm_night_rgba = make_solid_tinted_rgba(32, 32, [35, 65, 245]);
    let lm_dusk_rgba = make_solid_tinted_rgba(32, 32, [220, 140, 60]);
    let subopt_rgb_rgba = make_gradient_rgba(64, 64, 20, 40, 60, 255);

    let p_albedo = encode_suboptimal_png(64, 64, &albedo_rgba, 6, 6);
    let p_gray = encode_suboptimal_png(32, 32, &gray_rgba, 6, 6);
    let p_alpha = encode_png_rgba(32, 32, &alpha_rgba).unwrap();
    let p_lm_day = encode_png_rgba(32, 32, &lm_day_rgba).unwrap();
    let p_lm_night = encode_png_rgba(32, 32, &lm_night_rgba).unwrap();
    let p_lm_dusk = encode_suboptimal_png(32, 32, &lm_dusk_rgba, 6, 4);
    let p_subopt_rgb = encode_suboptimal_png(64, 64, &subopt_rgb_rgba, 2, 1);

    let mut bin = Vec::new();
    let mut bvs: Vec<Value> = Vec::new();
    let mut accs: Vec<Value> = Vec::new();
    let mut meshes: Vec<Value> = Vec::new();
    let mut nodes: Vec<Value> = Vec::new();

    let mut add_bv = |data: &[u8], target: Option<u32>| -> usize {
        let off = push4(&mut bin, data);
        let idx = bvs.len();
        let mut obj = json!({"buffer": 0, "byteOffset": off, "byteLength": data.len()});
        if let Some(t) = target {
            obj["target"] = json!(t);
        }
        bvs.push(obj);
        idx
    };

    // Image bufferViews 0..=5 (img 5 is a data: URI, img 6 uses bv 5)
    let bv_albedo = add_bv(&p_albedo, None);
    let bv_gray = add_bv(&p_gray, None);
    let bv_alpha = add_bv(&p_alpha, None);
    let bv_lm_day = add_bv(&p_lm_day, None);
    let bv_lm_night = add_bv(&p_lm_night, None);
    let bv_subopt_rgb = add_bv(&p_subopt_rgb, None);

    // 4 static wall panels sharing material 0 (white baseColorFactor + MOZ_lightmap on TEXCOORD_1
    // with KHR_texture_transform + lightMapMoods, so mood swap visibly dominates rendered color!).
    // Panel 0 uses f32 TEXCOORD_1, panel 1 uses normalized u16 TEXCOORD_1, panel 2 is non-indexed
    // with normalized u8 TEXCOORD_1, panel 3 uses f32 TEXCOORD_1 (omitting bufferView.target like Blender).
    for pi in 0..4usize {
        let (pos, nrm, uv0, uv1, idx) = make_quad_grid(8, -1.5 + (pi as f32) * 0.75, -1.0, 0.75);
        if pi == 2 {
            // Non-indexed + normalized u8 TEXCOORD_1
            let mut ni_pos = Vec::new();
            let mut ni_nrm = Vec::new();
            let mut ni_uv0 = Vec::new();
            let mut ni_uv1_u8 = Vec::new();
            for &ii in &idx {
                let v = ii as usize;
                ni_pos.extend_from_slice(&pos[v * 3..v * 3 + 3]);
                ni_nrm.extend_from_slice(&nrm[v * 3..v * 3 + 3]);
                ni_uv0.extend_from_slice(&uv0[v * 2..v * 2 + 2]);
                ni_uv1_u8.push((uv1[v * 2] * 255.0).round() as u8);
                ni_uv1_u8.push((uv1[v * 2 + 1] * 255.0).round() as u8);
            }
            let vc = idx.len();
            let (mn, mx) = pos_minmax(&ni_pos);
            let bp = add_bv(&f32_bytes(&ni_pos), Some(34962));
            let bn = add_bv(&f32_bytes(&ni_nrm), Some(34962));
            let bu0 = add_bv(&f32_bytes(&ni_uv0), Some(34962));
            let bu1 = add_bv(&ni_uv1_u8, Some(34962));
            let ap = accs.len();
            accs.push(json!({"bufferView": bp, "componentType": 5126, "count": vc, "type": "VEC3", "min": mn, "max": mx}));
            accs.push(
                json!({"bufferView": bn, "componentType": 5126, "count": vc, "type": "VEC3"}),
            );
            accs.push(
                json!({"bufferView": bu0, "componentType": 5126, "count": vc, "type": "VEC2"}),
            );
            accs.push(json!({"bufferView": bu1, "componentType": 5121, "normalized": true, "count": vc, "type": "VEC2"}));
            let mi = meshes.len();
            meshes.push(json!({
                "name": format!("WallMesh_{pi}"),
                "primitives": [{"attributes": {"POSITION": ap, "NORMAL": ap+1, "TEXCOORD_0": ap+2, "TEXCOORD_1": ap+3}, "material": 0}]
            }));
            nodes.push(json!({"name": format!("WallPanel_{pi}"), "mesh": mi}));
        } else {
            let vc = pos.len() / 3;
            let (mn, mx) = pos_minmax(&pos);
            let tgt_v = if pi == 3 { None } else { Some(34962) };
            let tgt_i = if pi == 3 { None } else { Some(34963) };
            let bp = add_bv(&f32_bytes(&pos), tgt_v);
            let bn = add_bv(&f32_bytes(&nrm), tgt_v);
            let bu0 = add_bv(&f32_bytes(&uv0), tgt_v);
            let (bu1, uv1_acc) = if pi == 1 {
                let u16v: Vec<u16> = uv1.iter().map(|&v| (v * 65535.0).round() as u16).collect();
                let b = add_bv(&u16_bytes(&u16v), tgt_v);
                (
                    b,
                    json!({"bufferView": b, "componentType": 5123, "normalized": true, "count": vc, "type": "VEC2"}),
                )
            } else {
                let b = add_bv(&f32_bytes(&uv1), tgt_v);
                (b, json!({"bufferView": b, "componentType": 5126, "count": vc, "type": "VEC2"}))
            };
            let _ = bu1;
            let bi = add_bv(&u16_bytes(&idx), tgt_i);
            let ap = accs.len();
            accs.push(json!({"bufferView": bp, "componentType": 5126, "count": vc, "type": "VEC3", "min": mn, "max": mx}));
            accs.push(
                json!({"bufferView": bn, "componentType": 5126, "count": vc, "type": "VEC3"}),
            );
            accs.push(
                json!({"bufferView": bu0, "componentType": 5126, "count": vc, "type": "VEC2"}),
            );
            accs.push(uv1_acc);
            accs.push(json!({"bufferView": bi, "componentType": 5123, "count": idx.len(), "type": "SCALAR"}));
            let mi = meshes.len();
            meshes.push(json!({
                "name": format!("WallMesh_{pi}"),
                "primitives": [{"attributes": {"POSITION": ap, "NORMAL": ap+1, "TEXCOORD_0": ap+2, "TEXCOORD_1": ap+3}, "indices": ap+4, "material": 0}]
            }));
            nodes.push(json!({"name": format!("WallPanel_{pi}"), "mesh": mi}));
        }
    }

    // 2 static textured panels (material 1: albedo + gray occlusion + subopt RGB emissive).
    for pi in 0..2usize {
        let (pos, nrm, uv0, _uv1, idx) = make_quad_grid(6, -1.0 + (pi as f32), 1.2, 0.5);
        let vc = pos.len() / 3;
        let (mn, mx) = pos_minmax(&pos);
        let bp = add_bv(&f32_bytes(&pos), Some(34962));
        let bn = add_bv(&f32_bytes(&nrm), Some(34962));
        let bu0 = add_bv(&f32_bytes(&uv0), Some(34962));
        let bi = add_bv(&u16_bytes(&idx), Some(34963));
        let ap = accs.len();
        accs.push(json!({"bufferView": bp, "componentType": 5126, "count": vc, "type": "VEC3", "min": mn, "max": mx}));
        accs.push(json!({"bufferView": bn, "componentType": 5126, "count": vc, "type": "VEC3"}));
        accs.push(json!({"bufferView": bu0, "componentType": 5126, "count": vc, "type": "VEC2"}));
        accs.push(
            json!({"bufferView": bi, "componentType": 5123, "count": idx.len(), "type": "SCALAR"}),
        );
        let mi = meshes.len();
        meshes.push(json!({
            "name": format!("TrimMesh_{pi}"),
            "primitives": [{"attributes": {"POSITION": ap, "NORMAL": ap+1, "TEXCOORD_0": ap+2}, "indices": ap+3, "material": 1}]
        }));
        nodes.push(json!({"name": format!("Trim_{pi}"), "mesh": mi}));
    }

    // 1 translucent glass node (material 2, BLEND -> excluded from batching)
    {
        let (pos, nrm, uv0, _uv1, idx) = make_quad_grid(2, 2.5, 0.0, 0.3);
        let vc = pos.len() / 3;
        let (mn, mx) = pos_minmax(&pos);
        let bp = add_bv(&f32_bytes(&pos), Some(34962));
        let bn = add_bv(&f32_bytes(&nrm), Some(34962));
        let bu0 = add_bv(&f32_bytes(&uv0), Some(34962));
        let bi = add_bv(&u16_bytes(&idx), Some(34963));
        let ap = accs.len();
        accs.push(json!({"bufferView": bp, "componentType": 5126, "count": vc, "type": "VEC3", "min": mn, "max": mx}));
        accs.push(json!({"bufferView": bn, "componentType": 5126, "count": vc, "type": "VEC3"}));
        accs.push(json!({"bufferView": bu0, "componentType": 5126, "count": vc, "type": "VEC2"}));
        accs.push(
            json!({"bufferView": bi, "componentType": 5123, "count": idx.len(), "type": "SCALAR"}),
        );
        let mi = meshes.len();
        meshes.push(json!({
            "name": "GlassMesh",
            "primitives": [{"attributes": {"POSITION": ap, "NORMAL": ap+1, "TEXCOORD_0": ap+2}, "indices": ap+3, "material": 2}]
        }));
        nodes.push(json!({"name": "GlassPane", "mesh": mi}));
    }

    // 1 animated node sharing material 0 (must be excluded from batching!)
    let anim_node_idx = nodes.len();
    nodes.push(json!({"name": "AnimatedDoor", "mesh": 0, "translation": [3.0, 0.0, 0.0]}));

    let t_bv = add_bv(&f32_bytes(&[0.0, 1.0]), None);
    let v_bv = add_bv(&f32_bytes(&[3.0, 0.0, 0.0, 3.5, 0.0, 0.0]), None);
    let t_acc = accs.len();
    accs.push(json!({"bufferView": t_bv, "componentType": 5126, "count": 2, "type": "SCALAR", "min": [0.0], "max": [1.0]}));
    accs.push(json!({"bufferView": v_bv, "componentType": 5126, "count": 2, "type": "VEC3"}));

    let dusk_uri = format!("DATA:image/PNG;base64,{}", encode_base64(&p_lm_dusk));
    let root_nodes: Vec<usize> = (0..nodes.len()).collect();
    let gltf = json!({
        "asset": {"version": "2.0", "generator": "Pascal-Blender-Fixture"},
        "extensionsUsed": ["MOZ_lightmap", "KHR_texture_transform"],
        "buffers": [{"byteLength": bin.len()}],
        "bufferViews": bvs,
        "accessors": accs,
        "images": [
            {"bufferView": bv_albedo, "mimeType": "image/png", "name": "albedo"},
            {"bufferView": bv_gray, "mimeType": "image/png", "name": "occlusion_gray"},
            {"bufferView": bv_alpha, "mimeType": "image/png", "name": "glass_alpha"},
            {"bufferView": bv_lm_day, "mimeType": "image/png", "name": "lm_day"},
            {"bufferView": bv_lm_night, "mimeType": "image/png", "name": "lm_night"},
            {"uri": dusk_uri, "name": "lm_dusk_uri"},
            {"bufferView": bv_subopt_rgb, "mimeType": "image/PNG", "name": "subopt_rgb"}
        ],
        "textures": [
            {"source": 0},
            {"source": 1},
            {"source": 2},
            {"source": 3},
            {"source": 4},
            {"source": 5},
            {"source": 6}
        ],
        "materials": [
            {
                "name": "BakedPlasterWall",
                "pbrMetallicRoughness": {
                    "baseColorFactor": [1.0, 1.0, 1.0, 1.0],
                    "metallicFactor": 0.0,
                    "roughnessFactor": 0.9
                },
                "extensions": {
                    "MOZ_lightmap": {
                        "index": 3,
                        "texCoord": 1,
                        "intensity": 2.5,
                        "extensions": {
                            "KHR_texture_transform": {"offset": [0.05, 0.1], "scale": [0.5, 0.5]}
                        }
                    }
                },
                "extras": {
                    "xr": {
                        "lightMapMoods": {
                            "night": {"index": 4, "texCoord": 1, "intensity": 2.5},
                            "dusk": {"index": 5, "texCoord": 1, "intensity": 1.6}
                        }
                    }
                }
            },
            {
                "name": "TexturedTrim",
                "pbrMetallicRoughness": {
                    "baseColorTexture": {"index": 0},
                    "metallicFactor": 0.0,
                    "roughnessFactor": 0.7
                },
                "occlusionTexture": {"index": 1},
                "emissiveFactor": [0.2, 0.2, 0.2],
                "emissiveTexture": {"index": 6}
            },
            {
                "name": "TranslucentGlass",
                "alphaMode": "BLEND",
                "pbrMetallicRoughness": {
                    "baseColorTexture": {"index": 2},
                    "roughnessFactor": 0.1
                }
            }
        ],
        "meshes": meshes,
        "nodes": nodes,
        "animations": [{
            "name": "SlideDoor",
            "samplers": [{"input": t_acc, "output": t_acc + 1, "interpolation": "LINEAR"}],
            "channels": [{"sampler": 0, "target": {"node": anim_node_idx, "path": "translation"}}]
        }],
        "scenes": [{"nodes": root_nodes}],
        "scene": 0
    });
    (pack_glb(&gltf, &bin), alpha_rgba)
}

/// Builds a small external asset GLB with `MOZ_lightmap` (`intensity` + `KHR_texture_transform`) +
/// `extras.xr.lightMapMoods` + `TEXCOORD_1` + opaque RGBA8 PNGs + omitted `"MOZ_lightmap"` in
/// `extensionsUsed` (plus optional deferred procedural material & `EXT_texture_webp` texture).
fn build_lightmapped_asset_glb(
    out_of_range_mood: bool,
    out_of_range_lm: bool,
    include_deferred_and_webp: bool,
) -> Vec<u8> {
    let albedo_png =
        encode_suboptimal_png(16, 16, &make_gradient_rgba(16, 16, 80, 90, 100, 255), 6, 4);
    let lm_day_png =
        encode_png_rgba(16, 16, &make_solid_tinted_rgba(16, 16, [240, 80, 60])).unwrap();
    let lm_dusk_png =
        encode_png_rgba(16, 16, &make_solid_tinted_rgba(16, 16, [180, 120, 90])).unwrap();
    let lm_night_png =
        encode_png_rgba(16, 16, &make_solid_tinted_rgba(16, 16, [40, 70, 230])).unwrap();
    let (pos, nrm, uv0, uv1, idx) = make_quad_grid(2, 0.0, 0.0, 1.0);
    let vc = pos.len() / 3;
    let (mn, mx) = pos_minmax(&pos);

    let mut bin = Vec::new();
    let o_a = push4(&mut bin, &albedo_png);
    let o_d = push4(&mut bin, &lm_day_png);
    let o_k = push4(&mut bin, &lm_dusk_png);
    let o_n = push4(&mut bin, &lm_night_png);
    let o_p = push4(&mut bin, &f32_bytes(&pos));
    let o_r = push4(&mut bin, &f32_bytes(&nrm));
    let o_u0 = push4(&mut bin, &f32_bytes(&uv0));
    let o_u1 = push4(&mut bin, &f32_bytes(&uv1));
    let o_i = push4(&mut bin, &u16_bytes(&idx));

    let mut bvs = vec![
        json!({"buffer": 0, "byteOffset": o_a, "byteLength": albedo_png.len()}),
        json!({"buffer": 0, "byteOffset": o_d, "byteLength": lm_day_png.len()}),
        json!({"buffer": 0, "byteOffset": o_k, "byteLength": lm_dusk_png.len()}),
        json!({"buffer": 0, "byteOffset": o_n, "byteLength": lm_night_png.len()}),
        json!({"buffer": 0, "byteOffset": o_p, "byteLength": pos.len() * 4, "target": 34962}),
        json!({"buffer": 0, "byteOffset": o_r, "byteLength": nrm.len() * 4, "target": 34962}),
        json!({"buffer": 0, "byteOffset": o_u0, "byteLength": uv0.len() * 4, "target": 34962}),
        json!({"buffer": 0, "byteOffset": o_u1, "byteLength": uv1.len() * 4, "target": 34962}),
        json!({"buffer": 0, "byteOffset": o_i, "byteLength": idx.len() * 2, "target": 34963}),
    ];
    let mut images = vec![
        json!({"bufferView": 0, "mimeType": "image/png", "name": "asset_albedo"}),
        json!({"bufferView": 1, "mimeType": "image/png", "name": "asset_lm_day"}),
        json!({"bufferView": 2, "mimeType": "image/png", "name": "asset_lm_dusk"}),
        json!({"bufferView": 3, "mimeType": "image/png", "name": "asset_lm_night"}),
    ];
    let mut textures = vec![
        json!({"source": 0, "name": "assetAlbedoTex"}),
        json!({"source": 1, "name": "assetLmDayTex"}),
        json!({"source": 2, "name": "assetLmDuskTex"}),
        json!({"source": 3, "name": "assetLmNightTex"}),
    ];
    let mut materials = vec![json!({
        "name": "AssetBakedMat",
        "pbrMetallicRoughness": {"baseColorTexture": {"index": 0}, "roughnessFactor": 0.8},
        "extensions": {
            "MOZ_lightmap": {
                "index": if out_of_range_lm { 99 } else { 1 },
                "texCoord": 1,
                "intensity": 1.35,
                "extensions": {"KHR_texture_transform": {"offset": [0.1, 0.2], "scale": [0.5, 0.5]}}
            }
        },
        "extras": {
            "xr": {
                "lightMapMoods": {
                    "dusk": {"index": if out_of_range_mood { 77 } else { 2 }, "texCoord": 1, "intensity": 0.8},
                    "night": {"index": 3, "intensity": 0.4}
                }
            }
        }
    })];
    let mut exts_used = vec![json!("KHR_texture_transform")];
    if include_deferred_and_webp {
        let fake_webp = b"RIFF\x04\x00\x00\x00WEBP";
        let o_w = push4(&mut bin, fake_webp);
        let w_bv = bvs.len();
        bvs.push(json!({"buffer": 0, "byteOffset": o_w, "byteLength": fake_webp.len()}));
        let w_img = images.len();
        images.push(json!({"bufferView": w_bv, "mimeType": "image/webp", "name": "asset_webp"}));
        let w_tex = textures.len();
        textures.push(
            json!({"extensions": {"EXT_texture_webp": {"source": w_img}}, "name": "assetWebpTex"}),
        );
        materials.push(json!({
            "name": "AssetDeferredAndWebp",
            "pbrMetallicRoughness": {"baseColorTexture": {"index": w_tex}},
            "extras": {"xr": {"material": {"preset": "brick", "size": 32, "deferred": true}}}
        }));
        exts_used.push(json!("EXT_texture_webp"));
    }

    let gltf = json!({
        "asset": {"version": "2.0"},
        // Intentionally omit "MOZ_lightmap" to confirm asset_resolver auto-propagates it!
        "extensionsUsed": exts_used,
        "buffers": [{"byteLength": bin.len()}],
        "bufferViews": bvs,
        "accessors": [
            {"bufferView": 4, "componentType": 5126, "count": vc, "type": "VEC3", "min": mn, "max": mx},
            {"bufferView": 5, "componentType": 5126, "count": vc, "type": "VEC3"},
            {"bufferView": 6, "componentType": 5126, "count": vc, "type": "VEC2"},
            {"bufferView": 7, "componentType": 5126, "count": vc, "type": "VEC2"},
            {"bufferView": 8, "componentType": 5123, "count": idx.len(), "type": "SCALAR"}
        ],
        "images": images,
        "textures": textures,
        "materials": materials,
        "meshes": [{"name": "AssetMesh", "primitives": [{"attributes": {"POSITION": 0, "NORMAL": 1, "TEXCOORD_0": 2, "TEXCOORD_1": 3}, "indices": 4, "material": 0}]}],
        "nodes": [{"name": "AssetRoot", "mesh": 0}],
        "scenes": [{"nodes": [0]}],
        "scene": 0
    });
    pack_glb(&gltf, &bin)
}

/// Builds a base GLB with 2 pre-existing textures (so `tex_base = 2`) and two asset placeholders.
fn build_base_glb_with_placeholders(asset_id: &str, count: usize) -> Vec<u8> {
    let base_png = encode_png_rgba(4, 4, &make_solid_tinted_rgba(4, 4, [120, 120, 120])).unwrap();
    let mut bin = Vec::new();
    let o0 = push4(&mut bin, &base_png);
    let o1 = push4(&mut bin, &base_png);
    let mut nodes = vec![json!({
        "name": "Props",
        "children": (1..=count).collect::<Vec<usize>>()
    })];
    for i in 0..count {
        nodes.push(json!({
            "name": format!("Slot_{i}"),
            "translation": [(i as f32) * 2.0, 0.0, 0.0],
            "extras": {"asset": {"id": asset_id, "fit": "none", "anchor": "origin"}}
        }));
    }
    let gltf = json!({
        "asset": {"version": "2.0"},
        "buffers": [{"byteLength": bin.len()}],
        "bufferViews": [
            {"buffer": 0, "byteOffset": o0, "byteLength": base_png.len()},
            {"buffer": 0, "byteOffset": o1, "byteLength": base_png.len()}
        ],
        "images": [
            {"bufferView": 0, "mimeType": "image/png", "name": "base_img_0"},
            {"bufferView": 1, "mimeType": "image/png", "name": "base_img_1"}
        ],
        "textures": [
            {"source": 0, "name": "baseTex0"},
            {"source": 1, "name": "baseTex1"}
        ],
        "materials": [{"name": "BaseMat", "pbrMetallicRoughness": {"baseColorTexture": {"index": 0}}}],
        "meshes": [],
        "nodes": nodes,
        "scenes": [{"nodes": [0]}],
        "scene": 0
    });
    pack_glb(&gltf, &bin)
}

// ---------------------------------------------------------------------------
// 1. CLI raw `.glb` -> `.glb` (default P1b-i + P5a, idempotency, quantize, meshopt+batch+jpeg)
// ---------------------------------------------------------------------------

#[test]
fn f1_cli_raw_glb_default_strips_pngs_pools_bvs_and_is_idempotent() {
    let tmp = TempDir::new("default_glb");
    let (in_glb, alpha_rgba) = build_pascal_style_external_glb();
    let (in_json, in_bin) = unpack_glb(&in_glb);
    let in_bv_count = in_json["bufferViews"].as_array().unwrap().len();
    let in_subopt_len = image_bytes(&in_json, &in_bin, 6).len();
    let in_path = tmp.path().join("pascal_in.glb");
    let out_path = tmp.path().join("pascal_out.glb");
    let out2_path = tmp.path().join("pascal_out2.glb");
    fs::write(&in_path, &in_glb).unwrap();

    let run1 = Command::new(cli_bin())
        .args(["convert", in_path.to_str().unwrap(), "-o", out_path.to_str().unwrap()])
        .output()
        .expect("run convert");
    assert!(run1.status.success(), "stderr: {}", String::from_utf8_lossy(&run1.stderr));
    let stdout1 = String::from_utf8_lossy(&run1.stdout);
    assert!(
        !stdout1.to_lowercase().contains("nothing to convert"),
        "must not claim nothing to convert when PNGs/BVs were optimized: {stdout1}"
    );

    let out_glb = fs::read(&out_path).unwrap();
    assert!(
        out_glb.len() < in_glb.len(),
        "output should shrink ({} < {})",
        out_glb.len(),
        in_glb.len()
    );
    let (oj, obin) = unpack_glb(&out_glb);
    let out_bv_count = oj["bufferViews"].as_array().unwrap().len();
    assert!(
        out_bv_count < in_bv_count / 2,
        "bufferViews should pool substantially ({out_bv_count} vs {in_bv_count})"
    );

    // Verify P1b-i PNG color types + data: URI migration + alpha preservation + adaptive filter shrink.
    assert_eq!(image_bytes(&oj, &obin, 0)[25], 2, "opaque RGBA8 albedo -> RGB8");
    assert_eq!(image_bytes(&oj, &obin, 1)[25], 0, "opaque grayscale RGBA8 -> Gray8");
    let alpha_out = image_bytes(&oj, &obin, 2);
    assert_eq!(alpha_out[25], 6, "translucent PNG must stay RGBA8");
    assert_eq!(decode_png_rgba(alpha_out).unwrap().2, alpha_rgba, "alpha pixels lossless");
    assert_eq!(image_bytes(&oj, &obin, 3)[25], 2, "MOZ_lightmap day -> RGB8");
    assert_eq!(image_bytes(&oj, &obin, 4)[25], 2, "lightMapMoods night -> RGB8");
    assert!(oj["images"][5].get("uri").is_none(), "data: URI migrated to bufferView");
    assert_eq!(oj["images"][5]["mimeType"], "image/png");
    assert_eq!(image_bytes(&oj, &obin, 5)[25], 2, "migrated data: URI dusk lightmap -> RGB8");
    assert!(
        image_bytes(&oj, &obin, 6).len() < in_subopt_len,
        "suboptimal filter-None RGB8 PNG shrunk via adaptive 5-filter"
    );

    // Verify P4-lite MOZ_lightmap + lightMapMoods + TEXCOORD_1 + KHR_texture_transform intact.
    assert_eq!(oj["materials"][0]["extensions"]["MOZ_lightmap"]["index"], 3);
    assert_eq!(oj["materials"][0]["extensions"]["MOZ_lightmap"]["intensity"], 2.5);
    assert_eq!(
        oj["materials"][0]["extensions"]["MOZ_lightmap"]["extensions"]["KHR_texture_transform"]
            ["scale"],
        json!([0.5, 0.5])
    );
    assert_eq!(oj["materials"][0]["extras"]["xr"]["lightMapMoods"]["night"]["index"], 4);
    assert_eq!(oj["materials"][0]["extras"]["xr"]["lightMapMoods"]["dusk"]["index"], 5);
    assert!(oj["meshes"][0]["primitives"][0]["attributes"]["TEXCOORD_1"].is_u64());
    assert!(oj["extensionsUsed"].as_array().unwrap().iter().any(|v| v == "MOZ_lightmap"));

    // Second pass is byte-identical AND reports "nothing to convert".
    let run2 = Command::new(cli_bin())
        .args(["convert", out_path.to_str().unwrap(), "-o", out2_path.to_str().unwrap()])
        .output()
        .expect("run convert pass 2");
    assert!(run2.status.success(), "stderr: {}", String::from_utf8_lossy(&run2.stderr));
    let out2_glb = fs::read(&out2_path).unwrap();
    assert_eq!(out2_glb, out_glb, "default GLB pass-through must be idempotent");
    assert!(
        String::from_utf8_lossy(&run2.stdout).contains("nothing to convert"),
        "already-optimal GLB should report nothing to convert"
    );
}

#[test]
fn f1_cli_raw_glb_batch_jpeg_meshopt_recompress_and_render_mood_swap() {
    let tmp = TempDir::new("full_pipeline");
    let (in_glb, alpha_rgba) = build_pascal_style_external_glb();
    let in_path = tmp.path().join("in.glb");
    let out_merge = tmp.path().join("out_merge.glb");
    let out_preserve = tmp.path().join("out_preserve.glb");
    let out_quant = tmp.path().join("out_quant.glb");
    let out_recomp = tmp.path().join("out_recomp.glb");
    fs::write(&in_path, &in_glb).unwrap();

    // --batch-static=merge --texture-format=jpeg --texture-quality=80 --compress=meshopt
    let st = Command::new(cli_bin())
        .args([
            "convert",
            in_path.to_str().unwrap(),
            "-o",
            out_merge.to_str().unwrap(),
            "--batch-static=merge",
            "--texture-format=jpeg",
            "--texture-quality=80",
            "--compress=meshopt",
        ])
        .output()
        .expect("run full pipeline");
    assert!(st.status.success(), "stderr: {}", String::from_utf8_lossy(&st.stderr));

    let merged_glb = fs::read(&out_merge).unwrap();
    let (mj, mbin) = unpack_glb(&merged_glb);
    assert!(mj["extensionsUsed"]
        .as_array()
        .unwrap()
        .iter()
        .any(|v| v == "EXT_meshopt_compression"));
    assert!(mj["extensionsUsed"].as_array().unwrap().iter().any(|v| v == "KHR_mesh_quantization"));
    assert!(mj["extensionsUsed"].as_array().unwrap().iter().any(|v| v == "MOZ_lightmap"));
    assert_eq!(mj["images"][0]["mimeType"], "image/jpeg", "opaque Color albedo -> JPEG");
    assert_eq!(mj["images"][1]["mimeType"], "image/png", "occlusion -> stays PNG");
    assert_eq!(image_bytes(&mj, &mbin, 1)[25], 0, "kept occlusion PNG stripped to Gray8");
    assert_eq!(mj["images"][2]["mimeType"], "image/png", "alpha -> stays PNG");
    assert_eq!(decode_png_rgba(image_bytes(&mj, &mbin, 2)).unwrap().2, alpha_rgba);
    // Lightmaps MUST stay PNG (DataSrgb) AND be stripped to RGB8!
    for li in [3usize, 4, 5] {
        assert_eq!(mj["images"][li]["mimeType"], "image/png", "lightmap[{li}] never JPEG");
        assert_eq!(image_bytes(&mj, &mbin, li)[25], 2, "lightmap[{li}] stripped to RGB8");
    }
    // 4 WallPanel nodes (incl. f32 + u16 + non-indexed u8 TEXCOORD_1) merged into a Batch node,
    // while AnimatedDoor & GlassPane stay separate!
    let nodes = mj["nodes"].as_array().unwrap();
    assert!(nodes.iter().any(|n| n["name"].as_str().is_some_and(|s| s.starts_with("Batch_"))));
    assert!(nodes.iter().any(|n| n["name"] == "AnimatedDoor" && n.get("mesh").is_some()));
    assert!(nodes.iter().any(|n| n["name"] == "GlassPane" && n.get("mesh").is_some()));

    // Verify batch primitive kept TEXCOORD_1 and read_glb + render_scene_rgba reflect mood swap!
    let mut scene = read_glb(&merged_glb).expect("read_glb on batched+jpeg+meshopt GLB");
    let wall_mesh =
        scene.meshes.iter().find(|m| !m.uvs1.is_empty()).expect("batched mesh has uvs1");
    assert_eq!(wall_mesh.uvs1.len(), wall_mesh.positions.len(), "uvs1 matches vertex count");
    assert!(scene.materials[0].lightmap_texture.is_some());
    assert!(scene.materials[0].lightmap_moods.contains_key("night"));
    assert!(scene.materials[0].lightmap_moods.contains_key("dusk"));

    // Point camera squarely at the batched lightmapped wall (x in -1.5..1.5, y in -1.0..-0.25, z=0)
    // so the entire viewport samples the baked MOZ_lightmap without background sky pixels.
    scene.camera = Some(three_live_compiler::CameraConfig {
        fov: 45.0,
        position: [0.0, -0.625, 0.7],
        target: [0.0, -0.625, 0.0],
    });
    let mut base_opts = RenderOptions::default();
    base_opts.width = 64;
    base_opts.height = 64;
    base_opts.view = RenderViewMode::Camera;
    base_opts.mood = None;
    let (_, _, px_day) = render_scene_rgba(&scene, &base_opts);
    let mut night_opts = base_opts.clone();
    night_opts.mood = Some("night".to_string());
    let (_, _, px_night) = render_scene_rgba(&scene, &night_opts);
    let (day_r, day_b): (u64, u64) =
        px_day.chunks_exact(4).fold((0, 0), |(r, b), p| (r + p[0] as u64, b + p[2] as u64));
    let (ngt_r, ngt_b): (u64, u64) =
        px_night.chunks_exact(4).fold((0, 0), |(r, b), p| (r + p[0] as u64, b + p[2] as u64));
    assert!(
        day_r > day_b && ngt_b > ngt_r,
        "expected warm-red day ({day_r} vs {day_b}) and cool-blue night ({ngt_r} vs {ngt_b}) lightmap mood swap"
    );

    // --batch-static=preserve-ids retains named WallPanel_* node shells.
    let st_p = Command::new(cli_bin())
        .args([
            "convert",
            in_path.to_str().unwrap(),
            "-o",
            out_preserve.to_str().unwrap(),
            "--batch-static=preserve-ids",
            "--compress=meshopt",
        ])
        .output()
        .expect("run preserve-ids");
    assert!(st_p.status.success(), "stderr: {}", String::from_utf8_lossy(&st_p.stderr));
    let (pj, _) = unpack_glb(&fs::read(&out_preserve).unwrap());
    let pnodes = pj["nodes"].as_array().unwrap();
    assert!(pnodes.iter().any(|n| n["name"] == "WallPanel_0"), "preserve-ids must keep node name");

    // --compress=quantize works cleanly on raw GLB.
    let st_q = Command::new(cli_bin())
        .args([
            "convert",
            in_path.to_str().unwrap(),
            "-o",
            out_quant.to_str().unwrap(),
            "--compress=quantize",
        ])
        .output()
        .expect("run quantize");
    assert!(st_q.status.success(), "stderr: {}", String::from_utf8_lossy(&st_q.stderr));
    assert!(read_glb(&fs::read(&out_quant).unwrap()).is_ok());

    // Re-running full pipeline on a pre-compressed EXT_meshopt_compression GLB succeeds cleanly!
    let pre_meshopt = compress_glb(&in_glb, GlbCompression::Meshopt).unwrap();
    let pre_m_path = tmp.path().join("pre_meshopt.glb");
    fs::write(&pre_m_path, &pre_meshopt).unwrap();
    let st_r = Command::new(cli_bin())
        .args([
            "convert",
            pre_m_path.to_str().unwrap(),
            "-o",
            out_recomp.to_str().unwrap(),
            "--batch-static=merge",
            "--texture-format=jpeg",
            "--compress=meshopt",
        ])
        .output()
        .expect("re-run on meshopt input");
    assert!(st_r.status.success(), "stderr: {}", String::from_utf8_lossy(&st_r.stderr));
    assert!(read_glb(&fs::read(&out_recomp).unwrap()).is_ok());
}

// ---------------------------------------------------------------------------
// 2. Pre-compressed EXT_meshopt_compression GLB with opaque RGBA8 PNG + WebP/KTX2 roles
// ---------------------------------------------------------------------------

#[test]
fn f1_meshopt_glb_png_strip_and_webp_ktx2_roles_preserve_fallback_buffer() {
    // Build a meshopt GLB, then inject a fresh opaque RGBA8 stored PNG bufferView + data: URI
    // to simulate an external gltfpack-compressed asset carrying unoptimized PNGs.
    let (pos, nrm, uv0, uv1, idx) = make_quad_grid(12, 0.0, 0.0, 2.0);
    let vc = pos.len() / 3;
    let (mn, mx) = pos_minmax(&pos);
    let mut bin = Vec::new();
    let o_p = push4(&mut bin, &f32_bytes(&pos));
    let o_n = push4(&mut bin, &f32_bytes(&nrm));
    let o_u0 = push4(&mut bin, &f32_bytes(&uv0));
    let o_u1 = push4(&mut bin, &f32_bytes(&uv1));
    let o_i = push4(&mut bin, &u16_bytes(&idx));
    let geom_only = pack_glb(
        &json!({
            "asset": {"version": "2.0"},
            "buffers": [{"byteLength": bin.len()}],
            "bufferViews": [
                {"buffer": 0, "byteOffset": o_p, "byteLength": pos.len() * 4, "target": 34962},
                {"buffer": 0, "byteOffset": o_n, "byteLength": nrm.len() * 4, "target": 34962},
                {"buffer": 0, "byteOffset": o_u0, "byteLength": uv0.len() * 4, "target": 34962},
                {"buffer": 0, "byteOffset": o_u1, "byteLength": uv1.len() * 4, "target": 34962},
                {"buffer": 0, "byteOffset": o_i, "byteLength": idx.len() * 2, "target": 34963}
            ],
            "accessors": [
                {"bufferView": 0, "componentType": 5126, "count": vc, "type": "VEC3", "min": mn, "max": mx},
                {"bufferView": 1, "componentType": 5126, "count": vc, "type": "VEC3"},
                {"bufferView": 2, "componentType": 5126, "count": vc, "type": "VEC2"},
                {"bufferView": 3, "componentType": 5126, "count": vc, "type": "VEC2"},
                {"bufferView": 4, "componentType": 5123, "count": idx.len(), "type": "SCALAR"}
            ],
            "meshes": [{"primitives": [{"attributes": {"POSITION": 0, "NORMAL": 1, "TEXCOORD_0": 2, "TEXCOORD_1": 3}, "indices": 4, "material": 0}]}],
            "materials": [{"name": "M"}],
            "nodes": [{"mesh": 0}],
            "scenes": [{"nodes": [0]}],
            "scene": 0
        }),
        &bin,
    );
    let mopt_geom = compress_glb(&geom_only, GlbCompression::Meshopt).unwrap();
    let (mut mg, mut mbin) = unpack_glb(&mopt_geom);
    assert_eq!(mg["buffers"].as_array().unwrap().len(), 2, "expected meshopt fallback buffer[1]");
    let fb_before = mg["buffers"][1].clone();

    let p_col = encode_png_rgba(16, 16, &make_gradient_rgba(16, 16, 30, 60, 90, 255)).unwrap();
    let p_lm = encode_png_rgba(16, 16, &make_solid_tinted_rgba(16, 16, [200, 100, 50])).unwrap();
    let p_mood =
        encode_suboptimal_png(16, 16, &make_solid_tinted_rgba(16, 16, [50, 100, 200]), 6, 4);
    let bvs = mg["bufferViews"].as_array_mut().unwrap();
    let o_c = push4(&mut mbin, &p_col);
    let bv_c = bvs.len();
    bvs.push(json!({"buffer": 0, "byteOffset": o_c, "byteLength": p_col.len()}));
    let o_l = push4(&mut mbin, &p_lm);
    let bv_l = bvs.len();
    bvs.push(json!({"buffer": 0, "byteOffset": o_l, "byteLength": p_lm.len()}));
    mg["buffers"][0]["byteLength"] = json!(mbin.len());
    mg["images"] = json!([
        {"bufferView": bv_c, "mimeType": "image/png"},
        {"bufferView": bv_l, "mimeType": "image/png"},
        {"uri": format!("data:image/png;charset=utf-8;base64,{}", encode_base64(&p_mood))}
    ]);
    mg["textures"] = json!([{"source": 0}, {"source": 1}, {"source": 2}]);
    mg["materials"] = json!([{
        "pbrMetallicRoughness": {"baseColorTexture": {"index": 0}},
        "extensions": {"MOZ_lightmap": {"index": 1, "texCoord": 1, "intensity": 1.0}},
        "extras": {"xr": {"lightMapMoods": {"dusk": {"index": 2, "texCoord": 1}}}}
    }]);
    mg["extensionsUsed"].as_array_mut().unwrap().push(json!("MOZ_lightmap"));
    let mopt_with_raw_pngs = pack_glb(&mg, &mbin);

    // P1b-i PNG optimization strips opaque RGBA8 & migrates data: URI WITHOUT decompressing meshopt!
    let (png_opt, stats) = reencode_glb_textures(
        &mopt_with_raw_pngs,
        TextureCompressOptions { format: TextureFormat::Png, quality: 85 },
    )
    .unwrap();
    assert_eq!(stats.converted, 3);
    assert!(stats.bytes_after < stats.bytes_before);
    assert!(png_opt.len() < mopt_with_raw_pngs.len());
    let (pj, pbin) = unpack_glb(&png_opt);
    assert_eq!(pj["buffers"][1], fb_before, "meshopt fallback buffer[1] preserved verbatim");
    assert_eq!(image_bytes(&pj, &pbin, 0)[25], 2);
    assert_eq!(image_bytes(&pj, &pbin, 1)[25], 2);
    assert_eq!(image_bytes(&pj, &pbin, 2)[25], 2);
    assert!(pj["images"][2].get("uri").is_none());
    // `recompress_glb_png_uris` is also safe & idempotent on meshopt GLBs.
    assert_eq!(recompress_glb_png_uris(png_opt.clone()), png_opt);
    // `pool_glb_buffer_views` leaves meshopt intact; `read_glb` decodes cleanly!
    assert_eq!(pool_glb_buffer_views(&png_opt).unwrap(), png_opt);
    let sg = read_glb(&png_opt).expect("read_glb after PNG strip on meshopt GLB");
    assert_eq!(sg.meshes[0].uvs1.len(), vc);

    // WebP & KTX2 on meshopt GLB classify MOZ_lightmap + lightMapMoods as DataSrgb & keep fallback!
    for (fmt, ext, magic) in [
        (TextureFormat::Webp, "EXT_texture_webp", b"RIFF\x04\x00\x00\x00WEBP".as_slice()),
        (TextureFormat::Ktx2, "KHR_texture_basisu", b"\xABKTX 20\xBB\r\n\x1A\n".as_slice()),
    ] {
        let mut roles = Vec::new();
        let (out, st) = reencode_glb_textures_with(
            &png_opt,
            TextureCompressOptions { format: fmt, quality: 80 },
            |_, _, _, _, role, _, _| {
                roles.push(role);
                Ok(Some(magic.to_vec()))
            },
        )
        .unwrap();
        assert_eq!(roles, vec![TextureRole::Color, TextureRole::DataSrgb, TextureRole::DataSrgb]);
        assert_eq!(st.converted, 3);
        let (ej, _) = unpack_glb(&out);
        assert_eq!(ej["buffers"][1], fb_before);
        assert!(ej["extensionsUsed"].as_array().unwrap().iter().any(|v| v == ext));
        assert!(read_glb(&out).is_ok());
    }
}

// ---------------------------------------------------------------------------
// 3. P4-lite `asset_resolver` remapping + multi-fallback meshopt batching + CLI --asset-dir
// ---------------------------------------------------------------------------

#[test]
fn f1_asset_resolver_remaps_moz_lightmap_and_moods_and_cli_composes_all_formats() {
    let tmp = TempDir::new("asset_dir");
    let asset_dir = tmp.path().join("assets");
    fs::create_dir_all(&asset_dir).unwrap();
    fs::write(asset_dir.join("baked_prop.glb"), build_lightmapped_asset_glb(false, false, true))
        .unwrap();
    fs::write(asset_dir.join("bad_mood.glb"), build_lightmapped_asset_glb(true, false, false))
        .unwrap();
    fs::write(asset_dir.join("bad_lm.glb"), build_lightmapped_asset_glb(false, true, false))
        .unwrap();

    // Base GLB has 2 textures (tex_base = 2).
    let base_glb = build_base_glb_with_placeholders("baked_prop", 2);
    let (resolved, report) =
        resolve_assets_in_glb_from_dir(&base_glb, &asset_dir, &AssetResolverLimits::default())
            .unwrap();
    assert_eq!(report.resolved.len(), 2, "diagnostics: {:?}", report.diagnostics);
    assert!(report.diagnostics.is_empty());

    let (rj, _) = unpack_glb(&resolved);
    let asset_mat = rj["materials"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["name"] == "AssetBakedMat")
        .expect("AssetBakedMat present");
    assert_eq!(asset_mat["pbrMetallicRoughness"]["baseColorTexture"]["index"], 2);
    assert_eq!(asset_mat["extensions"]["MOZ_lightmap"]["index"], 3, "MOZ_lightmap shifted by +2");
    assert_eq!(asset_mat["extensions"]["MOZ_lightmap"]["texCoord"], 1);
    assert_eq!(asset_mat["extensions"]["MOZ_lightmap"]["intensity"], 1.35);
    assert_eq!(
        asset_mat["extensions"]["MOZ_lightmap"]["extensions"]["KHR_texture_transform"]["offset"],
        json!([0.1, 0.2])
    );
    assert_eq!(
        asset_mat["extras"]["xr"]["lightMapMoods"]["dusk"]["index"], 4,
        "lightMapMoods.dusk shifted by +2"
    );
    assert_eq!(
        asset_mat["extras"]["xr"]["lightMapMoods"]["night"]["index"], 5,
        "lightMapMoods.night shifted by +2"
    );
    assert!(
        rj["extensionsUsed"].as_array().unwrap().iter().any(|v| v == "MOZ_lightmap"),
        "MOZ_lightmap auto-propagated to root extensionsUsed"
    );
    assert!(rj["extensionsUsed"].as_array().unwrap().iter().any(|v| v == "EXT_texture_webp"));
    assert!(rj["textures"][6].get("source").is_none());
    assert_eq!(rj["textures"][6]["extensions"]["EXT_texture_webp"]["source"], 6);
    assert!(rj["materials"].as_array().unwrap().iter().any(|m| {
        m["name"] == "AssetDeferredAndWebp" && m["extras"]["xr"]["material"]["deferred"] == true
    }));
    assert!(rj["meshes"][0]["primitives"][0]["attributes"]["TEXCOORD_1"].is_u64());

    // Out-of-range MOZ_lightmap.index & lightMapMoods.*.index rejected cleanly!
    for bad_id in ["bad_mood", "bad_lm"] {
        let bad_base = build_base_glb_with_placeholders(bad_id, 1);
        let (_, bad_rep) =
            resolve_assets_in_glb_from_dir(&bad_base, &asset_dir, &AssetResolverLimits::default())
                .unwrap();
        assert!(bad_rep.resolved.is_empty(), "{bad_id} must not resolve");
        assert_eq!(
            bad_rep.diagnostics[0].code, "ASSET_INVALID_GLB",
            "{bad_id}: {:?}",
            bad_rep.diagnostics
        );
    }

    // Two distinct meshopt-compressed assets -> 2 fallback buffers (buffers[1], buffers[2]) ->
    // `batch_static_glb` must still batch repeated instances cleanly!
    let mut big_bin = Vec::new();
    let (pos, nrm, uv0, uv1, idx) = make_quad_grid(12, 0.0, 0.0, 1.0);
    let vc = pos.len() / 3;
    let (mn, mx) = pos_minmax(&pos);
    let op = push4(&mut big_bin, &f32_bytes(&pos));
    let on = push4(&mut big_bin, &f32_bytes(&nrm));
    let ou0 = push4(&mut big_bin, &f32_bytes(&uv0));
    let ou1 = push4(&mut big_bin, &f32_bytes(&uv1));
    let oi = push4(&mut big_bin, &u16_bytes(&idx));
    let raw_asset = pack_glb(
        &json!({
            "asset": {"version": "2.0"},
            "buffers": [{"byteLength": big_bin.len()}],
            "bufferViews": [
                {"buffer": 0, "byteOffset": op, "byteLength": pos.len() * 4, "target": 34962},
                {"buffer": 0, "byteOffset": on, "byteLength": nrm.len() * 4, "target": 34962},
                {"buffer": 0, "byteOffset": ou0, "byteLength": uv0.len() * 4, "target": 34962},
                {"buffer": 0, "byteOffset": ou1, "byteLength": uv1.len() * 4, "target": 34962},
                {"buffer": 0, "byteOffset": oi, "byteLength": idx.len() * 2, "target": 34963}
            ],
            "accessors": [
                {"bufferView": 0, "componentType": 5126, "count": vc, "type": "VEC3", "min": mn, "max": mx},
                {"bufferView": 1, "componentType": 5126, "count": vc, "type": "VEC3"},
                {"bufferView": 2, "componentType": 5126, "count": vc, "type": "VEC2"},
                {"bufferView": 3, "componentType": 5126, "count": vc, "type": "VEC2"},
                {"bufferView": 4, "componentType": 5123, "count": idx.len(), "type": "SCALAR"}
            ],
            "materials": [{"name": "MoptMat"}],
            "meshes": [{"primitives": [{"attributes": {"POSITION": 0, "NORMAL": 1, "TEXCOORD_0": 2, "TEXCOORD_1": 3}, "indices": 4, "material": 0}]}],
            "nodes": [{"mesh": 0}],
            "scenes": [{"nodes": [0]}],
            "scene": 0
        }),
        &big_bin,
    );
    let mopt_asset = compress_glb(&raw_asset, GlbCompression::Meshopt).unwrap();
    fs::write(asset_dir.join("mopt_a.glb"), &mopt_asset).unwrap();
    fs::write(asset_dir.join("mopt_b.glb"), &mopt_asset).unwrap();
    let multi_base = pack_glb(
        &json!({
            "asset": {"version": "2.0"},
            "nodes": [
                {"translation": [0.0, 0.0, 0.0], "extras": {"asset": {"id": "mopt_a", "fit": "none", "anchor": "origin"}}},
                {"translation": [2.0, 0.0, 0.0], "extras": {"asset": {"id": "mopt_a", "fit": "none", "anchor": "origin"}}},
                {"translation": [4.0, 0.0, 0.0], "extras": {"asset": {"id": "mopt_b", "fit": "none", "anchor": "origin"}}}
            ],
            "scenes": [{"nodes": [0, 1, 2]}],
            "scene": 0
        }),
        &[],
    );
    let (multi_res, _) =
        resolve_assets_in_glb_from_dir(&multi_base, &asset_dir, &AssetResolverLimits::default())
            .unwrap();
    let (mrj, _) = unpack_glb(&multi_res);
    assert_eq!(mrj["buffers"].as_array().unwrap().len(), 3, "2 fallback buffers expected");
    let (multi_batched, bstats) = batch_static_glb(&multi_res, BatchStaticMode::Merge).unwrap();
    assert_eq!(bstats.output_batches, 1, "multi-fallback meshopt GLB should batch");
    assert!(read_glb(&multi_batched).is_ok());

    // CLI `--asset-dir` end-to-end: GLB (strips opaque PNGs + batches + remaps) + HTML + USDZ!
    fs::write(asset_dir.join("baked_clean.glb"), build_lightmapped_asset_glb(false, false, false))
        .unwrap();
    let base_clean_path = tmp.path().join("base_clean.glb");
    fs::write(&base_clean_path, build_base_glb_with_placeholders("baked_clean", 2)).unwrap();
    let dist = make_stub_dist_dir(tmp.path());
    let out_glb = tmp.path().join("composed.glb");
    let out_html = tmp.path().join("composed.html");
    let out_usdz = tmp.path().join("composed.usdz");

    for (out, extra) in [
        (&out_glb, vec!["--batch-static=merge"]),
        (
            &out_html,
            vec![
                "--standalone",
                "--renderer=webgl",
                "--dist-dir",
                dist.to_str().unwrap(),
                "--batch-static=merge",
            ],
        ),
        (&out_usdz, vec!["--batch-static=merge"]),
    ] {
        let mut cmd = Command::new(cli_bin());
        cmd.args([
            "--asset-dir",
            asset_dir.to_str().unwrap(),
            "convert",
            base_clean_path.to_str().unwrap(),
            "-o",
            out.to_str().unwrap(),
        ]);
        cmd.args(extra);
        let res = cmd.output().expect("cli --asset-dir convert");
        assert!(res.status.success(), "{out:?} stderr: {}", String::from_utf8_lossy(&res.stderr));
    }

    let (cg, cbin) = unpack_glb(&fs::read(&out_glb).unwrap());
    assert_eq!(cg["materials"][1]["extensions"]["MOZ_lightmap"]["index"], 3);
    assert_eq!(cg["materials"][1]["extras"]["xr"]["lightMapMoods"]["dusk"]["index"], 4);
    assert_eq!(cg["materials"][1]["extras"]["xr"]["lightMapMoods"]["night"]["index"], 5);
    assert_eq!(image_bytes(&cg, &cbin, 2)[25], 2, "composed asset albedo stripped to RGB8");
    assert_eq!(image_bytes(&cg, &cbin, 3)[25], 2, "composed asset lightmap stripped to RGB8");
    assert!(cg["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .any(|n| n["name"].as_str().is_some_and(|s| s.starts_with("Batch_"))));

    let html_str = fs::read_to_string(&out_html).unwrap();
    assert!(
        html_str.contains(PLUGIN_LIGHTING_BUNDLE),
        "lightMapMoods auto-inlines lighting plugin on WebGL"
    );
    let embedded = extract_html_glb(&html_str);
    let (eg, _) = unpack_glb(&embedded);
    assert_eq!(eg["materials"][1]["extensions"]["MOZ_lightmap"]["index"], 3);

    let entries = read_zip_entries(&fs::read(&out_usdz).unwrap());
    let usda = entries
        .iter()
        .find(|(k, _)| k.ends_with(".usda"))
        .map(|(_, v)| String::from_utf8_lossy(v).to_string())
        .expect("USDA inside composed USDZ");
    assert!(usda.contains("primvars:st1"), "composed USDZ contains primvars:st1");
    assert!(usda.contains("LightmapTexture"), "composed USDZ binds LightmapTexture");
    assert!(usda.contains("lightMapMoods"), "composed USDZ preserves lightMapMoods");
}

// ---------------------------------------------------------------------------
// 4. Raw `.glb` -> `.usdz` (incl. KHR_texture_transform on MOZ_lightmap + batch + jpeg + meshopt)
// ---------------------------------------------------------------------------

#[test]
fn f1_cli_raw_glb_to_usdz_preserves_st1_lightmap_transform_and_moods() {
    let tmp = TempDir::new("usdz");
    let (in_glb, _) = build_pascal_style_external_glb();
    let in_path = tmp.path().join("in.glb");
    let out_usdz = tmp.path().join("out.usdz");
    fs::write(&in_path, &in_glb).unwrap();

    let res = Command::new(cli_bin())
        .args([
            "convert",
            in_path.to_str().unwrap(),
            "-o",
            out_usdz.to_str().unwrap(),
            "--batch-static=merge",
            "--texture-format=jpeg",
        ])
        .output()
        .expect("convert glb -> usdz");
    assert!(res.status.success(), "stderr: {}", String::from_utf8_lossy(&res.stderr));

    let entries = read_zip_entries(&fs::read(&out_usdz).unwrap());
    let usda = entries
        .iter()
        .find(|(k, _)| k.ends_with(".usda"))
        .map(|(_, v)| String::from_utf8_lossy(v).to_string())
        .expect("scene.usda");
    assert!(usda.contains("primvars:st1"), "USDZ exports primvars:st1");
    assert!(usda.contains("def Shader \"LightmapTexture\""));
    assert!(usda.contains("inputs:emissiveColor.connect = </Root/Materials/BakedPlasterWall/LightmapTexture.outputs:rgb>"));
    assert!(usda.contains("string lightMapMoods = \""));
    // Verify JPEG albedo & RGB8-stripped lightmap PNG made it into USDZ!
    assert!(entries.keys().any(|k| k.ends_with(".jpg")), "expected JPEG albedo inside USDZ");
    let lm_png = entries.get("texture_3.png").expect("lightmap day PNG inside USDZ");
    assert_eq!(lm_png[25], 2, "USDZ lightmap PNG stripped to RGB8");
    // Verify MOZ_lightmap KHR_texture_transform (offset [0.05, 0.1], scale [0.5, 0.5]) was baked:
    // source uv1 starts at (0.1, 0.2) -> transformed u = 0.1*0.5 + 0.05 = 0.10, v = 0.2*0.5 + 0.1 = 0.20;
    // source uv1 ends at (0.7, 0.7) -> transformed u = 0.7*0.5 + 0.05 = 0.40, v = 0.7*0.5 + 0.1 = 0.45
    // (USD flips V -> 1 - 0.45 = 0.55; check no raw u=0.7 appears in primvars:st1).
    let st1_pos = usda.find("primvars:st1 = [").expect("st1 array");
    let st1_end = usda[st1_pos..].find(']').unwrap() + st1_pos;
    let st1_slice = &usda[st1_pos..st1_end];
    assert!(
        st1_slice.contains("(0.4, "),
        "expected scaled u=0.4 in primvars:st1: {}",
        &st1_slice[..st1_slice.len().min(240)]
    );
    assert!(!st1_slice.contains("(0.7, "), "untransformed u=0.7 must not appear in primvars:st1");
}

// ---------------------------------------------------------------------------
// 5. P6b standalone HTML export on raw `.glb` + `--embed-source=script` warnings
// ---------------------------------------------------------------------------

#[test]
fn f1_cli_raw_glb_standalone_html_optimizes_auto_inlines_and_script_warnings() {
    let tmp = TempDir::new("html");
    let dist = make_stub_dist_dir(tmp.path());
    let (in_glb, _) = build_pascal_style_external_glb();
    let (in_j, _) = unpack_glb(&in_glb);
    let in_path = tmp.path().join("in.glb");
    fs::write(&in_path, &in_glb).unwrap();

    // (a) Default --compress=none -> HTML embeds PNG-stripped & BV-pooled GLB!
    let html_default = tmp.path().join("default.html");
    let r1 = Command::new(cli_bin())
        .args([
            "convert",
            in_path.to_str().unwrap(),
            "-o",
            html_default.to_str().unwrap(),
            "--standalone",
            "--renderer=webgl",
            "--dist-dir",
            dist.to_str().unwrap(),
        ])
        .output()
        .expect("html default");
    assert!(r1.status.success(), "stderr: {}", String::from_utf8_lossy(&r1.stderr));
    let h1 = fs::read_to_string(&html_default).unwrap();
    assert!(h1.contains(RUNTIME_WEBGL_VIEWER_BUNDLE));
    assert!(
        h1.contains(PLUGIN_LIGHTING_BUNDLE),
        "lightMapMoods should auto-inline lighting plugin on WebGL"
    );
    let g1_bytes = extract_html_glb(&h1);
    let (g1, g1_bin) = unpack_glb(&g1_bytes);
    assert!(
        g1["bufferViews"].as_array().unwrap().len()
            < in_j["bufferViews"].as_array().unwrap().len() / 2
    );
    assert_eq!(image_bytes(&g1, &g1_bin, 0)[25], 2);
    assert_eq!(g1["materials"][0]["extensions"]["MOZ_lightmap"]["index"], 3);

    // (b) --batch-static=merge --compress=meshopt on WebGPU -> auto-inlines meshopt plugin!
    let html_mopt = tmp.path().join("mopt.html");
    let r2 = Command::new(cli_bin())
        .args([
            "convert",
            in_path.to_str().unwrap(),
            "-o",
            html_mopt.to_str().unwrap(),
            "--standalone",
            "--renderer=webgpu",
            "--batch-static=merge",
            "--compress=meshopt",
            "--dist-dir",
            dist.to_str().unwrap(),
        ])
        .output()
        .expect("html meshopt");
    assert!(r2.status.success(), "stderr: {}", String::from_utf8_lossy(&r2.stderr));
    let h2 = fs::read_to_string(&html_mopt).unwrap();
    assert!(h2.contains(RUNTIME_WEBGPU_BUNDLE));
    assert!(h2.contains(PLUGIN_MESHOPT_BUNDLE), "meshopt auto-inlined");
    let g2_bytes = extract_html_glb(&h2);
    let (g2, _) = unpack_glb(&g2_bytes);
    assert!(g2["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .any(|n| n["name"].as_str().is_some_and(|s| s.starts_with("Batch_"))));
    assert_eq!(g2["materials"][0]["extensions"]["MOZ_lightmap"]["index"], 3);

    // (c) Deferred procedural + walkthrough + implicit meshopt/basisu feature detection!
    let feat_glb = pack_glb(
        &json!({
            "asset": {"version": "2.0"},
            "scenes": [{"nodes": [0], "extras": {"xr": {"walkthrough": {"spawn": [0, 1.6, 3]}}}}],
            "nodes": [{"name": "Floor"}],
            "bufferViews": [{"buffer": 0, "byteOffset": 0, "byteLength": 0, "extensions": {"EXT_meshopt_compression": {"buffer": 0, "byteOffset": 0, "byteLength": 0, "byteStride": 4, "count": 0, "mode": "ATTRIBUTES"}}}],
            "textures": [{"extensions": {"KHR_texture_basisu": {"source": 0}}}],
            "materials": [{
                "extras": {
                    "xr": {
                        "material": {"preset": "brick", "size": 32, "deferred": true},
                        "lightMapMoods": {"dusk": {"index": 0}}
                    }
                }
            }]
        }),
        &[],
    );
    let flags = inspect_glb_features(&feat_glb);
    assert!(
        flags.uses_meshopt,
        "detects meshopt from bufferView extension even if omitted from extensionsUsed"
    );
    assert!(flags.uses_basisu, "detects basisu from texture extension");
    assert!(flags.uses_deferred_procedural);
    assert!(flags.uses_lighting, "detects lighting from material lightMapMoods");
    assert!(flags.uses_walkthrough, "detects walkthrough from scene extras");

    let plan = plan_export_scripts(
        HtmlPayload::Glb(&feat_glb),
        &HtmlExportOptions { renderer: HtmlRenderer::WebGl, ..Default::default() },
        &dist,
    )
    .unwrap();
    for expected in [
        PLUGIN_MESHOPT_BUNDLE,
        PLUGIN_WALKTHROUGH_BUNDLE,
        PLUGIN_PROCEDURAL_BUNDLE,
        PLUGIN_LIGHTING_BUNDLE,
    ] {
        assert!(
            plan.filenames.iter().any(|f| f == expected),
            "missing {expected} in {:?}",
            plan.filenames
        );
    }
    assert!(plan.warnings.iter().any(|w| w.contains("KHR_texture_basisu")));

    // CLI deferred procedural GLB with --procedural-textures=defer auto-inlines procedural plugin.
    let def_path = tmp.path().join("deferred.glb");
    let def_html = tmp.path().join("deferred.html");
    let def_glb = pack_glb(
        &json!({
            "asset": {"version": "2.0"},
            "materials": [{
                "name": "DefBrick",
                "pbrMetallicRoughness": {},
                "extras": {"xr": {"material": {"preset": "brick", "size": 32, "deferred": true}}}
            }]
        }),
        &[],
    );
    fs::write(&def_path, &def_glb).unwrap();
    let rd = Command::new(cli_bin())
        .args([
            "convert",
            def_path.to_str().unwrap(),
            "-o",
            def_html.to_str().unwrap(),
            "--standalone",
            "--procedural-textures=defer",
            "--dist-dir",
            dist.to_str().unwrap(),
        ])
        .output()
        .expect("html deferred");
    assert!(rd.status.success(), "stderr: {}", String::from_utf8_lossy(&rd.stderr));
    assert!(fs::read_to_string(&def_html).unwrap().contains(PLUGIN_PROCEDURAL_BUNDLE));

    // (d) `--embed-source=script` warns on --batch-static, --texture-format!=png, --procedural-textures=defer!
    let js_path = tmp.path().join("scene.js");
    let js_html = tmp.path().join("scene.html");
    fs::write(
        &js_path,
        "scene.add(new THREE.Mesh(new THREE.BoxGeometry(1,1,1), new THREE.MeshStandardMaterial()));",
    )
    .unwrap();
    let rw = Command::new(cli_bin())
        .args([
            "convert",
            js_path.to_str().unwrap(),
            "-o",
            js_html.to_str().unwrap(),
            "--standalone",
            "--embed-source=script",
            "--batch-static=merge",
            "--texture-format=jpeg",
            "--procedural-textures=defer",
            "--dist-dir",
            dist.to_str().unwrap(),
        ])
        .output()
        .expect("html script warnings");
    assert!(rw.status.success(), "stderr: {}", String::from_utf8_lossy(&rw.stderr));
    let warn_err = String::from_utf8_lossy(&rw.stderr);
    assert!(warn_err.contains("--batch-static has no effect"), "missing batch warning: {warn_err}");
    assert!(warn_err.contains("--texture-format has no effect"), "missing tex warning: {warn_err}");
    assert!(
        warn_err.contains("--procedural-textures=defer has no effect"),
        "missing proc warning: {warn_err}"
    );
}

#[test]
fn cli_convert_html_preserves_glb_meshopt_deferred_procedural_and_auto_inlines_layers() {
    let tmp = TempDir::new("html_preserve_meshopt_defer_layers");
    let dist = make_stub_dist_dir(tmp.path());

    // Step 1: Compile a real JS scene with procedural material + extras.xr.layers using
    // `--compress=meshopt --procedural-textures=defer` into `compiled.glb`.
    let js_path = tmp.path().join("house.js");
    let glb_path = tmp.path().join("compiled.glb");
    fs::write(
        &js_path,
        r#"
        scene.userData.xr = { layers: ['Walls', 'Roof'] };
        const mat = THREE.ProceduralTexture.brick({ size: 32, seed: 7 });
        const wall = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 0.2), mat);
        wall.name = 'NorthWall';
        wall.userData.xr = { layer: 'Walls' };
        scene.add(wall);
        "#,
    )
    .unwrap();

    let r_compile = Command::new(cli_bin())
        .args([
            "convert",
            js_path.to_str().unwrap(),
            "-o",
            glb_path.to_str().unwrap(),
            "--compress=meshopt",
            "--procedural-textures=defer",
        ])
        .output()
        .expect("compile deferred meshopt glb");
    assert!(
        r_compile.status.success(),
        "compile stderr: {}",
        String::from_utf8_lossy(&r_compile.stderr)
    );
    let compiled_bytes = fs::read(&glb_path).unwrap();
    let (compiled_json, _) = unpack_glb(&compiled_bytes);
    let has_ext = |j: &Value, name: &str| {
        j.get("extensionsUsed")
            .and_then(Value::as_array)
            .is_some_and(|a| a.iter().any(|v| v.as_str() == Some(name)))
    };
    assert!(has_ext(&compiled_json, "EXT_meshopt_compression"), "input GLB must use meshopt");
    assert!(
        has_ext(&compiled_json, "KHR_mesh_quantization"),
        "input GLB must use KHR_mesh_quantization"
    );
    assert_eq!(compiled_json["images"].as_array().map_or(0, Vec::len), 0);
    assert_eq!(compiled_json["materials"][0]["extras"]["xr"]["material"]["deferred"], json!(true));

    // Step 2: Run `three-live-cli convert -f html compiled.glb -o out.html` with NO
    // `--compress` and NO `--procedural-textures=defer`. Must preserve meshopt,
    // quantization, and deferred procedural material verbatim AND auto-inline
    // meshopt + procedural + layers bundles!
    let out_html = tmp.path().join("out.html");
    let r_html = Command::new(cli_bin())
        .args([
            "convert",
            "-f",
            "html",
            glb_path.to_str().unwrap(),
            "-o",
            out_html.to_str().unwrap(),
            "--dist-dir",
            dist.to_str().unwrap(),
        ])
        .output()
        .expect("convert glb to html");
    assert!(r_html.status.success(), "html stderr: {}", String::from_utf8_lossy(&r_html.stderr));
    let html = fs::read_to_string(&out_html).unwrap();
    assert!(html.contains(RUNTIME_WEBGPU_BUNDLE), "missing runtime bundle");
    assert!(html.contains(PLUGIN_MESHOPT_BUNDLE), "missing auto-inlined meshopt bundle");
    assert!(html.contains(PLUGIN_PROCEDURAL_BUNDLE), "missing auto-inlined procedural bundle");
    assert!(html.contains(PLUGIN_LAYERS_BUNDLE), "missing auto-inlined layers bundle");

    let embedded_glb = extract_html_glb(&html);
    assert_eq!(
        embedded_glb, compiled_bytes,
        "convert -f html in.glb must preserve pre-compressed deferred GLB verbatim"
    );
    let (emb_json, _) = unpack_glb(&embedded_glb);
    assert!(has_ext(&emb_json, "EXT_meshopt_compression"));
    assert!(has_ext(&emb_json, "KHR_mesh_quantization"));
    assert_eq!(emb_json["images"].as_array().map_or(0, Vec::len), 0);
    assert_eq!(emb_json["materials"][0]["extras"]["xr"]["material"]["deferred"], json!(true));

    // Step 3: Explicit `--layers-ui` on a plain GLB emits attribute & auto-inlines layers bundle.
    let plain_glb = pack_glb(&json!({"asset": {"version": "2.0"}}), &[]);
    let plain_path = tmp.path().join("plain.glb");
    let layers_html = tmp.path().join("plain_layers.html");
    fs::write(&plain_path, &plain_glb).unwrap();
    let r_layers = Command::new(cli_bin())
        .args([
            "convert",
            "-f",
            "html",
            "--layers-ui=top-right collapsed",
            plain_path.to_str().unwrap(),
            "-o",
            layers_html.to_str().unwrap(),
            "--dist-dir",
            dist.to_str().unwrap(),
        ])
        .output()
        .expect("convert plain glb with --layers-ui");
    assert!(
        r_layers.status.success(),
        "layers-ui stderr: {}",
        String::from_utf8_lossy(&r_layers.stderr)
    );
    let lhtml = fs::read_to_string(&layers_html).unwrap();
    assert!(lhtml.contains(PLUGIN_LAYERS_BUNDLE), "--layers-ui must auto-inline layers bundle");
    assert!(lhtml.contains("layers-ui=\"top-right collapsed\""));
}

// ---------------------------------------------------------------------------
// 6. `three-author.ts` `raw_uvs1` seam-split remap (single-group & multi-group)
// ---------------------------------------------------------------------------

#[test]
fn f1_three_author_raw_uvs1_remapped_on_world_metric_seam_split() {
    let mut engine = ThreeEngine::new_core().expect("init ThreeEngine");
    // Build an 8-vertex welded unit cube where each corner (x,y,z) in {0,1}^3 has a unique uv1:
    //   u1 = (x + 2*y) / 4 + 0.1,  v1 = (z + 2*x) / 4 + 0.15
    // World-metric triplanar projection splits shared corner vertices across X/Y/Z faces (> 8 verts).
    // Test BOTH single-group (!rg) and multi-group (rg, mixed WM + non-WM) meshes!
    let script = r#"
      function makeWeldedBox() {
        const corners = [
          [0,0,0],[1,0,0],[1,1,0],[0,1,0],
          [0,0,1],[1,0,1],[1,1,1],[0,1,1],
        ];
        const pos = new Float32Array(24);
        const uv0 = new Float32Array(16);
        const uv1 = new Float32Array(16);
        for (let i = 0; i < 8; i++) {
          const [x, y, z] = corners[i];
          pos[i*3] = x; pos[i*3+1] = y; pos[i*3+2] = z;
          uv0[i*2] = x; uv0[i*2+1] = y;
          uv1[i*2] = (x + 2 * y) * 0.25 + 0.1;
          uv1[i*2+1] = (z + 2 * x) * 0.25 + 0.15;
        }
        const indices = [
          4,5,6, 4,6,7, // +Z
          1,0,3, 1,3,2, // -Z
          1,5,6, 1,6,2, // +X
          0,4,7, 0,7,3, // -X
          3,2,6, 3,6,7, // +Y
          0,1,5, 0,5,4, // -Y
        ];
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
        g.setAttribute('uv', new THREE.BufferAttribute(uv0, 2));
        g.setAttribute('uv1', new THREE.BufferAttribute(uv1, 2));
        g.setIndex(indices);
        return g;
      }
      const lm = new THREE.DataTexture(new Uint8Array([255,200,150,255, 255,200,150,255, 255,200,150,255, 255,200,150,255]), 2, 2);
      lm.channel = 1;
      const wmMat = new THREE.MeshStandardMaterial({ color: 0xffffff, lightMap: lm });
      wmMat.userData = { xr: { material: { uvSpace: 'world-metric', tileSizeMeters: 0.5 } } };
      const plainMat = new THREE.MeshStandardMaterial({ color: 0x888888, lightMap: lm });

      const single = new THREE.Mesh(makeWeldedBox(), wmMat);
      single.name = 'SingleGroupWelded';
      scene.add(single);

      const mgGeo = makeWeldedBox();
      mgGeo.clearGroups();
      mgGeo.addGroup(0, 24, 0);  // +Z, -Z, +X, -X -> world-metric (splits seams!)
      mgGeo.addGroup(24, 12, 1); // +Y, -Y -> plain non-WM group
      const multi = new THREE.Mesh(mgGeo, [wmMat, plainMat]);
      multi.name = 'MultiGroupWelded';
      multi.position.x = 3;
      scene.add(multi);
    "#;
    let scene = engine.execute(script).expect("execute welded box script");
    assert_eq!(scene.meshes.len(), 2);
    for (label, mesh) in [("single", &scene.meshes[0]), ("multi", &scene.meshes[1])] {
        assert!(
            mesh.positions.len() > 8,
            "{label}: expected world-metric seam split (> 8 verts), got {}",
            mesh.positions.len()
        );
        assert_eq!(
            mesh.uvs1.len(),
            mesh.positions.len(),
            "{label}: uvs1 len ({}) must match remapped positions len ({})",
            mesh.uvs1.len(),
            mesh.positions.len()
        );
        for (vi, (p, u1)) in mesh.positions.iter().zip(mesh.uvs1.iter()).enumerate() {
            let exp_u = (p[0] + 2.0 * p[1]) * 0.25 + 0.1;
            let exp_v = (p[2] + 2.0 * p[0]) * 0.25 + 0.15;
            assert!(
                (u1[0] - exp_u).abs() < 1e-5 && (u1[1] - exp_v).abs() < 1e-5,
                "{label} vert {vi} pos={p:?}: expected uv1=({exp_u},{exp_v}), got {u1:?}"
            );
        }
    }
}

// ---------------------------------------------------------------------------
// 7. Adversarial audit P1/P2 regressions
// ---------------------------------------------------------------------------

#[test]
fn f1_audit_regressions_p1_1_through_p1_7_and_p2() {
    let tmp = TempDir::new("audit_regs");
    let dist = make_stub_dist_dir(tmp.path());

    // P1-1 & P2-5: disabled/empty walkthrough extras do not trigger auto-inline; object-form
    // navigation {mode:"walkthrough"|"fly"} does; explicit --navigation=orbit suppresses auto-inline;
    // prototype-only/non-object lightMapMoods & null extension values stay false.
    for false_extras in [
        json!({"xr": {"walkthrough": {}}}),
        json!({"xr": {"walkthrough": {"enabled": false}}}),
        json!({"xr": {"walkthrough": {"active": false}}}),
        json!({"xr": {"walkthrough": {"walkable": false}}}),
        json!({"xr": {"walkthrough": {"mode": "orbit"}}}),
        json!({"xr": {"walkthrough": "false"}}),
        json!({"xr": {"walkthrough": "orbit"}}),
        json!({"xr": {"walkthrough": "off"}}),
        json!({"xr": {"walkthrough": "none"}}),
        json!({"xr": {"walkthrough": "0"}}),
        json!({"xr": {"walkthrough": "   "}}),
        json!({"xr": {"walkthrough": 0}}),
        json!({"xr": {"navigation": {"mode": "orbit"}}}),
    ] {
        let g = pack_glb(
            &json!({"asset": {"version": "2.0"}, "scenes": [{"extras": false_extras}]}),
            &[],
        );
        assert!(!inspect_glb_features(&g).uses_walkthrough, "false positive for {false_extras}");
    }
    for true_extras in [
        json!({"xr": {"navigation": {"mode": "walkthrough"}}}),
        json!({"xr": {"navigation": {"mode": "FLY"}}}),
        json!({"xr": {"walkthrough": true}}),
        json!({"xr": {"walkthrough": "enabled"}}),
        json!({"xr": {"walkthrough": {"walkable": true}}}),
    ] {
        let g = pack_glb(
            &json!({"asset": {"version": "2.0"}, "scenes": [{"extras": true_extras}]}),
            &[],
        );
        assert!(
            inspect_glb_features(&g).uses_walkthrough,
            "expected walkthrough for {true_extras}"
        );
        // Explicit --navigation=orbit must override metadata auto-inlining.
        let plan_orbit = plan_export_scripts(
            HtmlPayload::Glb(&g),
            &HtmlExportOptions {
                renderer: HtmlRenderer::WebGpu,
                navigation: Some("orbit".to_string()),
                ..Default::default()
            },
            &dist,
        )
        .unwrap();
        assert!(
            !plan_orbit.filenames.iter().any(|f| f == PLUGIN_WALKTHROUGH_BUNDLE),
            "--navigation=orbit must suppress walkthrough auto-inline"
        );
    }
    let null_ext_glb = pack_glb(
        &json!({
            "asset": {"version": "2.0"},
            "extensions": {"KHR_interactivity": null},
            "bufferViews": [{"buffer": 0, "byteLength": 0, "extensions": {"EXT_meshopt_compression": null}}],
            "textures": [{"extensions": {"KHR_texture_basisu": null}}],
            "meshes": [{"primitives": [{"attributes": {}, "extensions": {"KHR_draco_mesh_compression": null}}]}],
            "materials": [{"extras": {"xr": {"lightMapMoods": {"__proto__": {"index": 0}, "dusk": "bad"}}}}]
        }),
        &[],
    );
    let nf = inspect_glb_features(&null_ext_glb);
    assert!(
        !nf.uses_interactivity
            && !nf.uses_meshopt
            && !nf.uses_basisu
            && !nf.uses_draco
            && !nf.uses_lighting
    );

    // P1-2 & P2 (RFC 2397): empty data: URI & non-final ;base64 parameter are NOT migrated to BV.
    let bad_uri_glb = pack_glb(
        &json!({
            "asset": {"version": "2.0"},
            "images": [
                {"uri": "data:image/png;base64,"},
                {"uri": "data:image/png;base64;charset=utf-8,AAAA"}
            ]
        }),
        &[],
    );
    let (bu_out, bu_st) = reencode_glb_textures(
        &bad_uri_glb,
        TextureCompressOptions { format: TextureFormat::Png, quality: 85 },
    )
    .unwrap();
    assert_eq!(bu_out, bad_uri_glb, "empty/non-RFC2397 data URIs must stay untouched");
    assert_eq!(bu_st.converted, 0);

    // P1-3 & P2: no GLB bloat when 1-2B shrink is eaten by 4-byte padding; preserve omitted
    // byteOffset:0; dual-slice buffer:0 + KHR_meshopt_compression + shared BV + target/byteStride
    // protection + consistent PNG no-op stats.
    let opt_rgba = make_solid_tinted_rgba(4, 4, [100, 150, 200]);
    let opt_png = three_live_compiler::kernels::encode_png_rgba_level(4, 4, &opt_rgba, 9).unwrap();
    let pad_glb = pack_glb(
        &json!({
            "asset": {"version": "2.0"},
            "buffers": [{"byteLength": opt_png.len()}],
            "bufferViews": [{"buffer": 0, "byteLength": opt_png.len()}],
            "images": [{"bufferView": 0, "mimeType": "image/png"}]
        }),
        &opt_png,
    );
    let (pad_out, pad_st) = reencode_glb_textures(
        &pad_glb,
        TextureCompressOptions { format: TextureFormat::Png, quality: 85 },
    )
    .unwrap();
    assert_eq!(pad_out, pad_glb);
    assert_eq!(pad_st.converted, 0);
    assert_eq!(pad_st.kept_png, 1);
    assert_eq!(pad_st.bytes_before, opt_png.len());
    assert_eq!(pad_st.bytes_after, opt_png.len());

    // Non-shrinking GLB scenario: opaque RGBA8 stored PNG shrinks slightly, while unaligned
    // 1-byte bufferViews would add more 4-byte alignment padding than the PNG shrink -> must
    // return original GLB untouched (no bloat)!
    let raw_tiny_rgba = make_gradient_rgba(4, 4, 10, 20, 30, 255);
    let mut sub_tiny = encode_png_rgba(4, 4, &raw_tiny_rgba).unwrap();
    let opt_tiny = three_live_compiler::kernels::optimize_png_level(&sub_tiny, 9)
        .expect("stored 4x4 opaque RGBA8 PNG must shrink under optimize_png_level(9)");
    let shrink = sub_tiny.len() - opt_tiny.len();
    assert!(shrink > 0);
    let mut bloat_bin = Vec::new();
    let mut bloat_bvs = Vec::new();
    bloat_bvs.push(json!({"buffer": 0, "byteLength": sub_tiny.len()}));
    bloat_bin.append(&mut sub_tiny);
    for _ in 0..(shrink / 3 + 24) {
        let o = bloat_bin.len();
        bloat_bin.push(0x42);
        bloat_bvs.push(json!({"buffer": 0, "byteOffset": o, "byteLength": 1}));
    }
    let bloat_glb = pack_glb(
        &json!({
            "asset": {"version": "2.0"},
            "buffers": [{"byteLength": bloat_bin.len()}],
            "bufferViews": bloat_bvs,
            "images": [{"bufferView": 0, "mimeType": "image/png"}]
        }),
        &bloat_bin,
    );
    let (bloat_out, _) = reencode_glb_textures(
        &bloat_glb,
        TextureCompressOptions { format: TextureFormat::Png, quality: 85 },
    )
    .unwrap();
    assert!(bloat_out.len() <= bloat_glb.len(), "PNG repack must never bloat GLB");
    assert_eq!(bloat_out, bloat_glb);

    // Dual-slice buffer:0 + KHR_meshopt_compression + omitted byteOffset:0 + shared BV + target-protected BV.
    let big_png = encode_png_rgba(16, 16, &make_gradient_rgba(16, 16, 10, 50, 90, 255)).unwrap();
    let raw_slice = b"RAW_DUAL_SLICE__";
    let khr_slice = b"KHR_MOPT_SLICE__";
    let mut dbin = Vec::new();
    let o_img = push4(&mut dbin, &big_png);
    assert_eq!(o_img, 0);
    let o_tgt = push4(&mut dbin, &big_png);
    let o_raw = push4(&mut dbin, raw_slice);
    let o_khr = push4(&mut dbin, khr_slice);
    let dual_glb = pack_glb(
        &json!({
            "asset": {"version": "2.0"},
            "extensionsUsed": ["KHR_meshopt_compression"],
            "buffers": [{"byteLength": dbin.len()}],
            "bufferViews": [
                {"buffer": 0, "byteLength": big_png.len()}, // omitted byteOffset: 0
                {"buffer": 0, "byteOffset": o_tgt, "byteLength": big_png.len(), "target": 34962},
                {
                    "buffer": 0,
                    "byteOffset": o_raw,
                    "byteLength": raw_slice.len(),
                    "extensions": {
                        "KHR_meshopt_compression": {
                            "buffer": 0,
                            "byteOffset": o_khr,
                            "byteLength": khr_slice.len(),
                            "byteStride": 4,
                            "count": 4,
                            "mode": "ATTRIBUTES"
                        }
                    }
                }
            ],
            "images": [
                {"bufferView": 0, "mimeType": "image/png"},
                {"bufferView": 0, "mimeType": "image/png"}, // shared BV
                {"bufferView": 1, "mimeType": "image/png"}  // protected by target
            ]
        }),
        &dbin,
    );
    let (dual_out, dual_st) = reencode_glb_textures(
        &dual_glb,
        TextureCompressOptions { format: TextureFormat::Png, quality: 85 },
    )
    .unwrap();
    assert_eq!(dual_st.converted, 2, "both images on shared BV counted as converted");
    assert_eq!(dual_st.kept_png, 1, "target-tagged BV kept untouched");
    assert!(dual_out.len() < dual_glb.len());
    let (dj, djbin) = unpack_glb(&dual_out);
    assert!(dj["bufferViews"][0].get("byteOffset").is_none(), "omitted byteOffset:0 preserved");
    assert_eq!(image_bytes(&dj, &djbin, 2), big_png.as_slice(), "target-tagged BV unchanged");
    let nr = dj["bufferViews"][2]["byteOffset"].as_u64().unwrap() as usize;
    let nk = dj["bufferViews"][2]["extensions"]["KHR_meshopt_compression"]["byteOffset"]
        .as_u64()
        .unwrap() as usize;
    assert_eq!(&djbin[nr..nr + raw_slice.len()], raw_slice);
    assert_eq!(&djbin[nk..nk + khr_slice.len()], khr_slice);

    // P1-6: buffers[0] fallback guard (incl. EXT fallback:false + KHR fallback:true).
    let fb0_glb = pack_glb(
        &json!({
            "asset": {"version": "2.0"},
            "buffers": [{
                "byteLength": 64,
                "extensions": {
                    "EXT_meshopt_compression": {"fallback": false},
                    "KHR_meshopt_compression": {"fallback": true}
                }
            }],
            "bufferViews": [{"buffer": 0, "byteOffset": 0, "byteLength": 36, "target": 34962}],
            "accessors": [{"bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3"}],
            "images": [{"uri": format!("data:image/png;base64,{}", encode_base64(&big_png))}],
            "meshes": [{"primitives": [{"attributes": {"POSITION": 0}}]}],
            "nodes": [{"mesh": 0}, {"mesh": 0}],
            "scenes": [{"nodes": [0, 1]}],
            "scene": 0
        }),
        &[0u8; 64],
    );
    assert_eq!(batch_static_glb(&fb0_glb, BatchStaticMode::Merge).unwrap().0, fb0_glb);
    assert_eq!(pool_glb_buffer_views(&fb0_glb).unwrap(), fb0_glb);
    assert_eq!(
        reencode_glb_textures(
            &fb0_glb,
            TextureCompressOptions { format: TextureFormat::Png, quality: 85 }
        )
        .unwrap()
        .0,
        fb0_glb
    );
    assert_eq!(
        reencode_glb_textures(
            &fb0_glb,
            TextureCompressOptions { format: TextureFormat::Jpeg, quality: 85 }
        )
        .unwrap()
        .0,
        fb0_glb
    );

    // P1-7: maybe_materialize_deferred zero-work (slots already populated) must preserve meshopt!
    let (pos, nrm, uv0, _, idx) = make_quad_grid(12, 0.0, 0.0, 1.0);
    let vc = pos.len() / 3;
    let (mn, mx) = pos_minmax(&pos);
    let mut mbin = Vec::new();
    let op = push4(&mut mbin, &f32_bytes(&pos));
    let on = push4(&mut mbin, &f32_bytes(&nrm));
    let ou = push4(&mut mbin, &f32_bytes(&uv0));
    let oi = push4(&mut mbin, &u16_bytes(&idx));
    let oimg = push4(&mut mbin, &opt_png);
    let filled_deferred_raw = pack_glb(
        &json!({
            "asset": {"version": "2.0"},
            "buffers": [{"byteLength": mbin.len()}],
            "bufferViews": [
                {"buffer": 0, "byteOffset": op, "byteLength": pos.len() * 4, "target": 34962},
                {"buffer": 0, "byteOffset": on, "byteLength": nrm.len() * 4, "target": 34962},
                {"buffer": 0, "byteOffset": ou, "byteLength": uv0.len() * 4, "target": 34962},
                {"buffer": 0, "byteOffset": oi, "byteLength": idx.len() * 2, "target": 34963},
                {"buffer": 0, "byteOffset": oimg, "byteLength": opt_png.len()}
            ],
            "accessors": [
                {"bufferView": 0, "componentType": 5126, "count": vc, "type": "VEC3", "min": mn, "max": mx},
                {"bufferView": 1, "componentType": 5126, "count": vc, "type": "VEC3"},
                {"bufferView": 2, "componentType": 5126, "count": vc, "type": "VEC2"},
                {"bufferView": 3, "componentType": 5123, "count": idx.len(), "type": "SCALAR"}
            ],
            "images": [{"bufferView": 4, "mimeType": "image/png"}],
            "textures": [{"source": 0}],
            "materials": [{
                "name": "AlreadyPopulatedDeferred",
                "pbrMetallicRoughness": {"baseColorTexture": {"index": 0}},
                "extras": {"xr": {"material": {"preset": "wood", "size": 16, "slots": ["map"], "deferred": true}}}
            }],
            "meshes": [{"primitives": [{"attributes": {"POSITION": 0, "NORMAL": 1, "TEXCOORD_0": 2}, "indices": 3, "material": 0}]}],
            "nodes": [{"mesh": 0}],
            "scenes": [{"nodes": [0]}],
            "scene": 0
        }),
        &mbin,
    );
    let filled_mopt = compress_glb(&filled_deferred_raw, GlbCompression::Meshopt).unwrap();
    let fm_in = tmp.path().join("filled_mopt.glb");
    let fm_out = tmp.path().join("filled_mopt_out.glb");
    fs::write(&fm_in, &filled_mopt).unwrap();
    let fm_run = Command::new(cli_bin())
        .args(["convert", fm_in.to_str().unwrap(), "-o", fm_out.to_str().unwrap()])
        .output()
        .expect("run zero-work deferred meshopt convert");
    assert!(fm_run.status.success(), "stderr: {}", String::from_utf8_lossy(&fm_run.stderr));
    assert_eq!(
        fs::read(&fm_out).unwrap(),
        filled_mopt,
        "zero-work deferred materialization must preserve original meshopt GLB verbatim"
    );

    // P2 AssetResolver: null MOZ_lightmap NOT propagated; object EXT_lightmap shifted & propagated.
    let adir = tmp.path().join("ext_lm_assets");
    fs::create_dir_all(&adir).unwrap();
    let ext_lm_asset = pack_glb(
        &json!({
            "asset": {"version": "2.0"},
            "buffers": [{"byteLength": opt_png.len()}],
            "bufferViews": [{"buffer": 0, "byteLength": opt_png.len()}],
            "images": [{"bufferView": 0, "mimeType": "image/png"}],
            "textures": [{"source": 0}],
            "materials": [{"extensions": {"MOZ_lightmap": null, "EXT_lightmap": {"index": 0, "intensity": 0.9}}}],
            "nodes": [{"name": "N"}],
            "scenes": [{"nodes": [0]}],
            "scene": 0
        }),
        &opt_png,
    );
    fs::write(adir.join("ext_lm.glb"), &ext_lm_asset).unwrap();
    let (res_ext, rep_ext) = resolve_assets_in_glb_from_dir(
        &build_base_glb_with_placeholders("ext_lm", 1),
        &adir,
        &AssetResolverLimits::default(),
    )
    .unwrap();
    assert_eq!(rep_ext.resolved.len(), 1);
    let (rej, _) = unpack_glb(&res_ext);
    assert_eq!(rej["materials"][1]["extensions"]["EXT_lightmap"]["index"], 2);
    let used = rej["extensionsUsed"].as_array().unwrap();
    assert!(used.iter().any(|v| v == "EXT_lightmap"));
    assert!(!used.iter().any(|v| v == "MOZ_lightmap"), "null MOZ_lightmap must not propagate");
}
