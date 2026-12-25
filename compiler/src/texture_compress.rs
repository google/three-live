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

//! Opt-in GLB texture compression (`--texture-format=png|jpeg|webp|ktx2`, P1b-ii).
//!
//! - `png` (default): delegates to RGB8/Gray8 adaptive-filter PNG packing (`recompress_glb_png_uris`).
//! - `jpeg`: built-in zero-dependency pure-Rust baseline DCT JPEG encoder (4:2:0 YCbCr, Annex K
//!   quantization & Huffman) applied **only** to opaque color textures (`baseColorTexture` and
//!   `emissiveTexture`); transparent, normal, ORM, and dual-role images remain lossless PNG.
//! - `webp`: emits `EXT_texture_webp` (`image/webp`), lossy at `quality` for color textures and
//!   **lossless** (no 4:2:0 chroma subsampling) for normal/ORM/data textures, via `cwebp`,
//!   `ffmpeg` (`libwebp`), or `magick` when available on `PATH`.
//! - `ktx2`: emits `KHR_texture_basisu` (`image/ktx2`), ETC1S (sRGB) for color textures and
//!   UASTC + Zstd (linear, plus `--normal_mode` for pure normal maps) for data textures, via
//!   `toktx` on `PATH`.
//!
//! Compiled only under the `boa` feature so the stateless `ThreeLiveKernels` C-ABI/JNI static
//! library stays untouched.

use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

/// Output texture encoding format for `three-live-cli convert --texture-format`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TextureFormat {
    #[default]
    Png,
    Jpeg,
    Webp,
    Ktx2,
}

impl TextureFormat {
    pub fn mime_type(self) -> &'static str {
        match self {
            TextureFormat::Png => "image/png",
            TextureFormat::Jpeg => "image/jpeg",
            TextureFormat::Webp => "image/webp",
            TextureFormat::Ktx2 => "image/ktx2",
        }
    }

    pub fn gltf_extension(self) -> Option<&'static str> {
        match self {
            TextureFormat::Png | TextureFormat::Jpeg => None,
            TextureFormat::Webp => Some("EXT_texture_webp"),
            TextureFormat::Ktx2 => Some("KHR_texture_basisu"),
        }
    }
}

/// Semantic role inferred from every material slot referencing an image.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TextureRole {
    /// Used exclusively by perceptual sRGB color slots (`baseColorTexture`, `emissiveTexture`,
    /// `diffuseTexture`, `sheenColorTexture`, `specularColorTexture`,
    /// `diffuseTransmissionColorTexture`). Eligible for opaque JPEG, lossy WebP, and KTX2 ETC1S sRGB.
    Color,
    /// sRGB color requiring precision/lossless preservation (e.g. `specularGlossinessTexture`,
    /// baked sRGB lightmaps such as `MOZ_lightmap` / `lightMapMoods`, or mixed `Color` and
    /// `DataSrgb`). Preserved with lossless WebP / KTX2 UASTC sRGB; never JPEG.
    DataSrgb,
    /// Used exclusively by `normalTexture` / `clearcoatNormalTexture` (linear tangent-space XYZ).
    /// Encoded as lossless WebP or 3-channel linear KTX2 UASTC; never JPEG.
    Normal,
    /// Linear non-color data (ORM, occlusion, roughness, transmission, unreferenced, or
    /// any image shared across incompatible sRGB/linear roles).
    Data,
}

impl TextureRole {
    fn merge(prev: Option<Self>, next: Self) -> Self {
        match prev {
            None => next,
            Some(p) if p == next => p,
            Some(TextureRole::Color) if next == TextureRole::DataSrgb => TextureRole::DataSrgb,
            Some(TextureRole::DataSrgb) if next == TextureRole::Color => TextureRole::DataSrgb,
            // Any mixed sRGB+linear or Normal+Data usage falls back to safe linear Data.
            Some(_) => TextureRole::Data,
        }
    }
}

/// Options controlling GLB texture re-encoding.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TextureCompressOptions {
    pub format: TextureFormat,
    /// Lossy quality for color images in `1..=100` (default `85`).
    pub quality: u8,
}

impl Default for TextureCompressOptions {
    fn default() -> Self {
        Self { format: TextureFormat::Png, quality: 85 }
    }
}

/// Summary statistics from [`reencode_glb_textures`].
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct TextureCompressStats {
    pub converted: usize,
    pub kept_png: usize,
    pub bytes_before: usize,
    pub bytes_after: usize,
}

/// Re-encodes embedded PNG/JPEG images in a GLB according to `opts`.
/// Works cleanly on both compiled scenes and imported `.glb` files (F1 pass-through), including
/// `EXT_meshopt_compression` GLBs with fallback buffers.
pub fn reencode_glb_textures(
    glb: &[u8],
    opts: TextureCompressOptions,
) -> Result<(Vec<u8>, TextureCompressStats), String> {
    if opts.format == TextureFormat::Png {
        return Ok(optimize_glb_pngs_with_stats(glb));
    }
    let quality = opts.quality.clamp(1, 100);
    reencode_glb_textures_with(
        glb,
        TextureCompressOptions { format: opts.format, quality },
        |w, h, rgba, png_bytes, role, fmt, q| {
            encode_texture_default(w, h, rgba, png_bytes, role, fmt, q)
        },
    )
}

fn optimize_glb_pngs_with_stats(glb: &[u8]) -> (Vec<u8>, TextureCompressStats) {
    match crate::glb_compress::repack_glb_png_images_with_stats(glb, 9) {
        Some((out, converted, kept_png, bytes_before, bytes_after)) => {
            (out, TextureCompressStats { converted, kept_png, bytes_before, bytes_after })
        }
        None => {
            let mut kept_png = 0usize;
            let mut img_bytes = 0usize;
            if let Ok((gltf, _)) = parse_glb(glb) {
                let views = gltf.get("bufferViews").and_then(Value::as_array);
                let mut seen_bvs: HashSet<usize> = HashSet::new();
                if let Some(images) = gltf.get("images").and_then(Value::as_array) {
                    for img in images {
                        if let Some(uri) = img.get("uri").and_then(Value::as_str) {
                            if let Some((mime, _)) = parse_data_uri(uri) {
                                if matches!(
                                    mime.as_str(),
                                    "image/png"
                                        | "image/jpeg"
                                        | "image/jpg"
                                        | "image/webp"
                                        | "image/ktx2"
                                ) {
                                    kept_png += 1;
                                    img_bytes = img_bytes.saturating_add(uri.len());
                                }
                            }
                        } else if img
                            .get("mimeType")
                            .and_then(Value::as_str)
                            .is_some_and(|m| m.eq_ignore_ascii_case("image/png"))
                        {
                            if let Some(bvi) = img
                                .get("bufferView")
                                .and_then(Value::as_u64)
                                .and_then(|n| usize::try_from(n).ok())
                            {
                                if let Some(len) = views
                                    .and_then(|vs| vs.get(bvi))
                                    .and_then(|v| v.get("byteLength"))
                                    .and_then(Value::as_u64)
                                    .and_then(|n| usize::try_from(n).ok())
                                {
                                    kept_png += 1;
                                    if seen_bvs.insert(bvi) {
                                        img_bytes = img_bytes.saturating_add(len);
                                    }
                                }
                            }
                        }
                    }
                }
            }
            (
                glb.to_vec(),
                TextureCompressStats {
                    converted: 0,
                    kept_png,
                    bytes_before: img_bytes,
                    bytes_after: img_bytes,
                },
            )
        }
    }
}

/// Classifies every image index in `gltf` into `Color`, `Normal`, or `Data` by walking all
/// standard PBR material slots and `KHR_materials_*` / `MOZ_lightmap` extension texture slots.
pub fn classify_gltf_image_roles(gltf: &Value) -> Vec<TextureRole> {
    let n_imgs = gltf.get("images").and_then(Value::as_array).map_or(0, Vec::len);
    let textures = gltf.get("textures").and_then(Value::as_array);
    let mut roles: Vec<Option<TextureRole>> = vec![None; n_imgs];

    let mark_tex_info = |val: &Value, role: TextureRole, roles: &mut [Option<TextureRole>]| {
        let Some(ti) =
            val.get("index").and_then(Value::as_u64).and_then(|v| usize::try_from(v).ok())
        else {
            return;
        };
        let Some(tex) = textures.and_then(|ts| ts.get(ti)) else { return };
        let mut mark_img = |v: Option<&Value>| {
            if let Some(ii) = v.and_then(Value::as_u64).and_then(|n| usize::try_from(n).ok()) {
                if ii < roles.len() {
                    roles[ii] = Some(TextureRole::merge(roles[ii], role));
                }
            }
        };
        mark_img(tex.get("source"));
        if let Some(exts) = tex.get("extensions").and_then(Value::as_object) {
            for ext in exts.values() {
                mark_img(ext.get("source"));
            }
        }
    };

    fn classify_ext_texture_key(k: &str) -> Option<TextureRole> {
        match k {
            "normalTexture" | "clearcoatNormalTexture" => Some(TextureRole::Normal),
            // Per glTF 2.0 core & KHR_materials_* specs, these carry sRGB perceptual color.
            "baseColorTexture"
            | "emissiveTexture"
            | "diffuseTexture"
            | "sheenColorTexture"
            | "specularColorTexture"
            | "diffuseTransmissionColorTexture" => Some(TextureRole::Color),
            // KHR_materials_pbrSpecularGlossiness packs sRGB RGB specular with linear glossiness A.
            // Baked LDR lightmaps (`MOZ_lightmap`, `extras.xr.lightMapMoods`, etc.) are sRGB across
            // Web (`SRGBColorSpace`), Rust (`sample_srgb`), and USDA (`sourceColorSpace = "sRGB"`),
            // and need UASTC/lossless precision to avoid ETC1S/JPEG gradient banding.
            "specularGlossinessTexture"
            | "MOZ_lightmap"
            | "EXT_lightmap"
            | "lightMap"
            | "lightmap"
            | "lightMaps"
            | "lightmaps"
            | "lightMapMoods"
            | "lightMapElectric" => Some(TextureRole::DataSrgb),
            "aoMap" => Some(TextureRole::Data),
            _ if k.ends_with("Lightmap") || k.ends_with("lightmap") || k.ends_with("LightMap") => {
                Some(TextureRole::DataSrgb)
            }
            _ if k.ends_with("Texture")
                || k.ends_with("texture")
                || k.ends_with("Textures")
                || k.ends_with("textures") =>
            {
                Some(TextureRole::Data)
            }
            _ => None,
        }
    }

    fn walk_ext_textures(
        val: &Value,
        inherited_role: Option<TextureRole>,
        mark: &mut impl FnMut(&Value, TextureRole),
    ) {
        match val {
            Value::Object(map) => {
                if let Some(role) = inherited_role {
                    if map.get("index").and_then(Value::as_u64).is_some() {
                        mark(val, role);
                    }
                }
                // Always recurse so nested extension texture refs inside a textureInfo or map
                // (e.g. `lightMapMoods: { dusk: { index: 2 } }`) are also discovered, without
                // treating arbitrary `{"index": N}` inside unrelated objects as texture refs.
                for (k, v) in map {
                    let child_role = if let Some(explicit) = classify_ext_texture_key(k) {
                        Some(explicit)
                    } else if k == "extensions" || k == "extras" {
                        None
                    } else if map.get("index").and_then(Value::as_u64).is_none() {
                        inherited_role
                    } else {
                        None
                    };
                    walk_ext_textures(v, child_role, mark);
                }
            }
            Value::Array(arr) => {
                for item in arr {
                    walk_ext_textures(item, inherited_role, mark);
                }
            }
            _ => {}
        }
    }

    if let Some(mats) = gltf.get("materials").and_then(Value::as_array) {
        for mat in mats {
            if let Some(pbr) = mat.get("pbrMetallicRoughness") {
                if let Some(t) = pbr.get("baseColorTexture") {
                    mark_tex_info(t, TextureRole::Color, &mut roles);
                }
                if let Some(t) = pbr.get("metallicRoughnessTexture") {
                    mark_tex_info(t, TextureRole::Data, &mut roles);
                }
                if let Some(ext) = pbr.get("extensions") {
                    walk_ext_textures(ext, None, &mut |v, r| mark_tex_info(v, r, &mut roles));
                }
            }
            if let Some(t) = mat.get("emissiveTexture") {
                mark_tex_info(t, TextureRole::Color, &mut roles);
            }
            if let Some(t) = mat.get("normalTexture") {
                mark_tex_info(t, TextureRole::Normal, &mut roles);
            }
            if let Some(t) = mat.get("occlusionTexture") {
                mark_tex_info(t, TextureRole::Data, &mut roles);
            }
            if let Some(ext) = mat.get("extensions") {
                walk_ext_textures(ext, None, &mut |v, r| mark_tex_info(v, r, &mut roles));
            }
            // Any extra texture refs (e.g. extras.xr.lightMapMoods).
            if let Some(extras) = mat.get("extras") {
                walk_ext_textures(extras, None, &mut |v, r| mark_tex_info(v, r, &mut roles));
            }
        }
    }
    // Check scene-level / node-level / root extras & extensions for texture-bearing keys only.
    for key in ["scenes", "nodes", "extensions", "extras"] {
        if let Some(v) = gltf.get(key) {
            walk_ext_textures(v, None, &mut |tv, r| mark_tex_info(tv, r, &mut roles));
        }
    }

    roles.into_iter().map(|r| r.unwrap_or(TextureRole::Data)).collect()
}

fn collect_bv_refs(val: &Value, out: &mut HashSet<usize>) {
    match val {
        Value::Array(arr) => {
            for v in arr {
                collect_bv_refs(v, out);
            }
        }
        Value::Object(map) => {
            for (k, v) in map {
                if k == "bufferView" {
                    if let Some(idx) = v.as_u64().and_then(|n| usize::try_from(n).ok()) {
                        out.insert(idx);
                    }
                } else {
                    collect_bv_refs(v, out);
                }
            }
        }
        _ => {}
    }
}

fn ensure_ext(gltf: &mut Value, key: &str, name: &str) {
    let Some(obj) = gltf.as_object_mut() else { return };
    let arr = obj.entry(key.to_string()).or_insert_with(|| Value::Array(Vec::new()));
    if let Some(a) = arr.as_array_mut() {
        if !a.iter().any(|v| v.as_str() == Some(name)) {
            a.push(Value::String(name.to_string()));
        }
    }
}

fn parse_data_uri(uri: &str) -> Option<(String, &str)> {
    let head_prefix = uri.get(..5)?;
    if !head_prefix.eq_ignore_ascii_case("data:") {
        return None;
    }
    let (meta, b64) = uri[5..].split_once(',')?;
    let mut parts = meta.split(';');
    let mime = parts.next()?.trim();
    // Per RFC 2397, `;base64` must be the final parameter immediately before `,`.
    if !parts.next_back().is_some_and(|p| p.trim().eq_ignore_ascii_case("base64")) {
        return None;
    }
    Some((mime.to_ascii_lowercase(), b64))
}

fn is_opaque_rgba(rgba: &[u8]) -> bool {
    rgba.chunks_exact(4).all(|px| px[3] == 255)
}

fn is_16bit_png(png: &[u8]) -> bool {
    png.len() >= 25
        && &png[0..8] == b"\x89PNG\r\n\x1a\n"
        && &png[12..16] == b"IHDR"
        && png[24] == 16
}

fn parse_glb(glb: &[u8]) -> Result<(Value, Vec<u8>), String> {
    if glb.len() < 20 || &glb[0..4] != b"glTF" {
        return Err("Not a valid GLB file".to_string());
    }
    let version = u32::from_le_bytes(glb[4..8].try_into().unwrap());
    if version != 2 {
        return Err(format!("Unsupported GLB version: {version}"));
    }
    let total = usize::try_from(u32::from_le_bytes(glb[8..12].try_into().unwrap()))
        .map_err(|_| "GLB size exceeds addressable memory".to_string())?;
    if total > glb.len() || total < 20 {
        return Err("Truncated GLB header".to_string());
    }
    let jlen = usize::try_from(u32::from_le_bytes(glb[12..16].try_into().unwrap()))
        .map_err(|_| "GLB JSON chunk exceeds addressable memory".to_string())?;
    if &glb[16..20] != b"JSON" || 20usize.checked_add(jlen).is_none_or(|e| e > total) {
        return Err("Invalid GLB JSON chunk".to_string());
    }
    let gltf: Value = serde_json::from_slice(&glb[20..20 + jlen])
        .map_err(|e| format!("Invalid glTF JSON: {e}"))?;
    let bin_start = 20 + jlen;
    let bin = if bin_start.checked_add(8).is_some_and(|e| e <= total)
        && &glb[bin_start + 4..bin_start + 8] == b"BIN\0"
    {
        let blen =
            usize::try_from(u32::from_le_bytes(glb[bin_start..bin_start + 4].try_into().unwrap()))
                .map_err(|_| "GLB BIN chunk exceeds addressable memory".to_string())?;
        let bend = bin_start.checked_add(8).and_then(|s| s.checked_add(blen)).unwrap_or(usize::MAX);
        if bend > total {
            return Err("Truncated GLB BIN chunk".to_string());
        }
        glb[bin_start + 8..bend].to_vec()
    } else {
        Vec::new()
    };
    Ok((gltf, bin))
}

fn build_glb(gltf: &Value, bin: &[u8]) -> Result<Vec<u8>, String> {
    let mut jbytes = serde_json::to_vec(gltf).map_err(|e| format!("JSON serialize error: {e}"))?;
    while !jbytes.len().is_multiple_of(4) {
        jbytes.push(0x20);
    }
    let jlen_u32 =
        u32::try_from(jbytes.len()).map_err(|_| "GLB JSON exceeds 4 GiB limit".to_string())?;
    let bpad = (4 - (bin.len() % 4)) % 4;
    let bin_chunk_body =
        bin.len().checked_add(bpad).ok_or_else(|| "GLB BIN exceeds size limit".to_string())?;
    let bin_chunk_len = if bin.is_empty() {
        0
    } else {
        8usize.checked_add(bin_chunk_body).ok_or_else(|| "GLB exceeds size limit".to_string())?
    };
    let total = 20usize
        .checked_add(jbytes.len())
        .and_then(|n| n.checked_add(bin_chunk_len))
        .ok_or_else(|| "GLB exceeds size limit".to_string())?;
    let total_u32 = u32::try_from(total).map_err(|_| "GLB exceeds 4 GiB limit".to_string())?;
    let mut out = Vec::with_capacity(total);
    out.extend_from_slice(b"glTF");
    out.extend_from_slice(&2u32.to_le_bytes());
    out.extend_from_slice(&total_u32.to_le_bytes());
    out.extend_from_slice(&jlen_u32.to_le_bytes());
    out.extend_from_slice(b"JSON");
    out.extend_from_slice(&jbytes);
    if !bin.is_empty() {
        let blen_u32 =
            u32::try_from(bin_chunk_body).map_err(|_| "GLB BIN exceeds 4 GiB limit".to_string())?;
        out.extend_from_slice(&blen_u32.to_le_bytes());
        out.extend_from_slice(b"BIN\0");
        out.extend_from_slice(bin);
        out.resize(out.len() + bpad, 0);
    }
    Ok(out)
}

/// Core GLB texture re-encoding pass parameterized by an encoder callback for deterministic tests.
///
/// The callback receives `(width, height, rgba, png_bytes, role, format, quality)` and returns:
/// - `Ok(Some(encoded))` to replace the image if `encoded.len() < original.len()`,
/// - `Ok(None)` to skip the image and leave it as-is,
/// - `Err(msg)` when the requested encoder fails or is unavailable.
pub fn reencode_glb_textures_with<F>(
    glb: &[u8],
    opts: TextureCompressOptions,
    mut encoder: F,
) -> Result<(Vec<u8>, TextureCompressStats), String>
where
    F: FnMut(
        u32,
        u32,
        &[u8],
        &[u8],
        TextureRole,
        TextureFormat,
        u8,
    ) -> Result<Option<Vec<u8>>, String>,
{
    if opts.format == TextureFormat::Png {
        return Ok(optimize_glb_pngs_with_stats(glb));
    }
    let mut stats = TextureCompressStats::default();
    let quality = opts.quality.clamp(1, 100);
    let (mut gltf, bin) = parse_glb(glb)?;
    let Some(images) = gltf.get("images").and_then(Value::as_array).cloned() else {
        return Ok((glb.to_vec(), stats));
    };
    if images.is_empty() {
        return Ok((glb.to_vec(), stats));
    }

    // Check buffer 0 is embedded (no external URI). Additional fallback buffers (e.g. meshopt
    // buffer 1) are preserved verbatim because we only repack buffer 0 views.
    if let Some(bufs) = gltf.get("buffers").and_then(Value::as_array) {
        if bufs.first().is_some_and(|b| b.get("uri").is_some()) {
            return Ok((glb.to_vec(), stats));
        }
    }

    let roles = classify_gltf_image_roles(&gltf);
    let views = gltf.get("bufferViews").and_then(Value::as_array).cloned().unwrap_or_default();

    // Collect bufferViews referenced anywhere outside `images` (accessors, extensions, etc.) or
    // shared across multiple images with different semantic roles, or carrying extensions.
    let mut protected_bvs: HashSet<usize> = HashSet::new();
    if let Some(map) = gltf.as_object() {
        for (k, v) in map {
            if k != "images" && k != "bufferViews" {
                collect_bv_refs(v, &mut protected_bvs);
            }
        }
    }
    for (bvi, bv) in views.iter().enumerate() {
        if bv.get("buffer").and_then(Value::as_u64).unwrap_or(0) != 0
            || bv.get("extensions").and_then(Value::as_object).is_some_and(|m| !m.is_empty())
        {
            protected_bvs.insert(bvi);
        }
    }
    // Check if any two bufferView-backed images share a bufferView.
    let mut bv_image_users: HashMap<usize, Vec<usize>> = HashMap::new();
    for (ii, img) in images.iter().enumerate() {
        if let Some(ext) = img.get("extensions") {
            collect_bv_refs(ext, &mut protected_bvs);
        }
        if let Some(bvi) =
            img.get("bufferView").and_then(Value::as_u64).and_then(|n| usize::try_from(n).ok())
        {
            bv_image_users.entry(bvi).or_default().push(ii);
        }
    }

    // Track per-image replacements: either updated bytes (always placed in a clean BIN bufferView
    // when originally bufferView-backed, or kept as a new BIN bufferView / data URI).
    let max_bytes = crate::constants::active_limits().max_heap_bytes;
    let mut new_img_bytes: HashMap<usize, Vec<u8>> = HashMap::new();
    let mut converted_imgs: HashSet<usize> = HashSet::new();
    let mut replaced_bvs: HashSet<usize> = HashSet::new();
    // Deduplicate identical (source_bytes_key, role) encodes if two images share a BV.
    let mut bv_merged_role: HashMap<usize, TextureRole> = HashMap::new();
    for (&bvi, users) in &bv_image_users {
        let mut r: Option<TextureRole> = None;
        for &ii in users {
            r = Some(TextureRole::merge(r, roles[ii]));
        }
        bv_merged_role.insert(bvi, r.unwrap_or(TextureRole::Data));
    }

    let target_mime = opts.format.mime_type();
    let target_ext = opts.format.gltf_extension();

    // For extension-backed formats (WebP/KTX2), track which images are referenced by `textures[*]`
    // and never convert a core fallback `source` image on a texture that already carries an
    // existing `KHR_texture_basisu` or `EXT_texture_webp` extension (prevents clobbering authored
    // KTX2/WebP with a tiny PNG fallback or emitting unused `extensionsRequired`).
    let mut tex_referenced_imgs: HashSet<usize> = HashSet::new();
    let mut protected_fallback_imgs: HashSet<usize> = HashSet::new();
    if let Some(textures) = gltf.get("textures").and_then(Value::as_array) {
        for tex in textures {
            let core_src =
                tex.get("source").and_then(Value::as_u64).and_then(|n| usize::try_from(n).ok());
            let exts = tex.get("extensions").and_then(Value::as_object);
            let has_existing_codec_ext = exts.is_some_and(|m| {
                m.contains_key("KHR_texture_basisu") || m.contains_key("EXT_texture_webp")
            });
            if let Some(si) = core_src {
                tex_referenced_imgs.insert(si);
                if target_ext.is_some() && has_existing_codec_ext {
                    protected_fallback_imgs.insert(si);
                }
            }
            if let Some(ext_name) = target_ext {
                if let Some(esi) = exts
                    .and_then(|m| m.get(ext_name))
                    .and_then(|v| v.get("source"))
                    .and_then(Value::as_u64)
                    .and_then(|n| usize::try_from(n).ok())
                {
                    tex_referenced_imgs.insert(esi);
                }
            }
        }
    }

    // Pre-check whether buffer 0 can be cleanly compacted (unified, disjoint slices across both
    // raw bufferViews and EXT/KHR_meshopt_compression slices — no `else if`, no unguarded exts).
    #[derive(Clone, Copy)]
    enum Buf0SliceKind {
        Raw,
        Meshopt(&'static str),
    }
    let buf0_is_fallback = gltf
        .get("buffers")
        .and_then(Value::as_array)
        .and_then(|a| a.first())
        .is_some_and(crate::glb_compress::is_meshopt_fallback_buffer);
    if buf0_is_fallback {
        // Buffer 0 is a virtual meshopt fallback buffer with no BIN payload; never repack or
        // append image bytes into it.
        return Ok((glb.to_vec(), stats));
    }
    let mut buf0_slices: Vec<(Buf0SliceKind, usize, usize, usize)> = Vec::new();
    let mut can_compact = true;
    for (i, bv) in views.iter().enumerate() {
        let exts = bv.get("extensions").and_then(Value::as_object);
        if let Some(em) = exts {
            if em.keys().any(|k| k != "EXT_meshopt_compression" && k != "KHR_meshopt_compression") {
                can_compact = false;
                break;
            }
            for k in ["EXT_meshopt_compression", "KHR_meshopt_compression"] {
                if let Some(m) = em.get(k) {
                    if m.get("buffer").and_then(Value::as_u64) == Some(0) {
                        let Some(off) = m
                            .get("byteOffset")
                            .and_then(Value::as_u64)
                            .unwrap_or(0)
                            .try_into()
                            .ok()
                        else {
                            can_compact = false;
                            break;
                        };
                        let Some(len) = m
                            .get("byteLength")
                            .and_then(Value::as_u64)
                            .and_then(|n| usize::try_from(n).ok())
                        else {
                            can_compact = false;
                            break;
                        };
                        if usize::checked_add(off, len).is_none_or(|e| e > bin.len()) {
                            can_compact = false;
                            break;
                        }
                        buf0_slices.push((Buf0SliceKind::Meshopt(k), i, off, len));
                    }
                }
            }
            if !can_compact {
                break;
            }
        }
        // Check raw bufferView slice independently of meshopt extension so a view with both
        // `buffer: 0` fallback bytes and meshopt metadata never drops its raw slice.
        if bv.get("buffer").and_then(Value::as_u64).unwrap_or(0) == 0 {
            let Some(off) =
                bv.get("byteOffset").and_then(Value::as_u64).unwrap_or(0).try_into().ok()
            else {
                can_compact = false;
                break;
            };
            let Some(len) =
                bv.get("byteLength").and_then(Value::as_u64).and_then(|n| usize::try_from(n).ok())
            else {
                can_compact = false;
                break;
            };
            if usize::checked_add(off, len).is_none_or(|e| e > bin.len()) {
                can_compact = false;
                break;
            }
            buf0_slices.push((Buf0SliceKind::Raw, i, off, len));
        }
    }
    if can_compact {
        buf0_slices.sort_by_key(|s| (s.2, s.3));
        let mut cur = 0usize;
        for &(_, _, off, len) in &buf0_slices {
            if off < cur {
                can_compact = false;
                break;
            }
            cur = off + len;
        }
    }

    // Track per-image original byte sizes & unique BVs for accurate stats (no double counting).
    let mut counted_bvs: HashSet<usize> = HashSet::new();
    let mut orig_img_len: HashMap<usize, usize> = HashMap::new();
    let mut img_src_bv: HashMap<usize, usize> = HashMap::new();
    let mut skipped_bvs: HashSet<usize> = HashSet::new();

    for (ii, img) in images.iter().enumerate() {
        let (src_mime, src_bytes, src_bv): (String, Vec<u8>, Option<usize>) = if let Some(uri) =
            img.get("uri").and_then(Value::as_str)
        {
            let Some((m, b64)) = parse_data_uri(uri) else { continue };
            let Some(raw) = crate::kernels::decode_base64_str(b64, max_bytes) else { continue };
            (m, raw, None)
        } else if let Some(bvi) =
            img.get("bufferView").and_then(Value::as_u64).and_then(|n| usize::try_from(n).ok())
        {
            // Never convert a bufferView-backed image we cannot reclaim in place (avoids bloat).
            if !can_compact || protected_bvs.contains(&bvi) {
                skipped_bvs.insert(bvi);
                continue;
            }
            let Some(m) = img.get("mimeType").and_then(Value::as_str) else {
                skipped_bvs.insert(bvi);
                continue;
            };
            let Some(bv) = views.get(bvi) else { continue };
            if bv.get("buffer").and_then(Value::as_u64).unwrap_or(0) != 0 {
                continue;
            }
            let Some(off) =
                bv.get("byteOffset").and_then(Value::as_u64).unwrap_or(0).try_into().ok()
            else {
                skipped_bvs.insert(bvi);
                continue;
            };
            let Some(len) =
                bv.get("byteLength").and_then(Value::as_u64).and_then(|n| usize::try_from(n).ok())
            else {
                skipped_bvs.insert(bvi);
                continue;
            };
            if len > max_bytes || usize::checked_add(off, len).is_none_or(|e| e > bin.len()) {
                skipped_bvs.insert(bvi);
                continue;
            }
            (m.to_ascii_lowercase(), bin[off..off + len].to_vec(), Some(bvi))
        } else {
            continue;
        };

        if let Some(bvi) = src_bv {
            img_src_bv.insert(ii, bvi);
        }
        orig_img_len.insert(ii, src_bytes.len());

        // For extension-backed formats, skip unreferenced images and pre-existing fallback sources.
        if target_ext.is_some()
            && (!tex_referenced_imgs.contains(&ii) || protected_fallback_imgs.contains(&ii))
        {
            if let Some(bvi) = src_bv {
                skipped_bvs.insert(bvi);
            }
            continue;
        }

        let is_png = src_mime == "image/png" && src_bytes.starts_with(b"\x89PNG\r\n\x1a\n");
        let is_jpeg = (src_mime == "image/jpeg" || src_mime == "image/jpg")
            && src_bytes.len() >= 3
            && src_bytes[0] == 0xFF
            && src_bytes[1] == 0xD8;
        if !is_png && !is_jpeg {
            if let Some(bvi) = src_bv {
                skipped_bvs.insert(bvi);
            }
            continue;
        }
        // Already in target format.
        if (opts.format == TextureFormat::Jpeg && is_jpeg) || src_mime == target_mime {
            if let Some(bvi) = src_bv {
                skipped_bvs.insert(bvi);
            }
            continue;
        }

        let role = src_bv.and_then(|b| bv_merged_role.get(&b).copied()).unwrap_or(roles[ii]);

        // JPEG only applies to pure perceptual sRGB Color slots.
        if opts.format == TextureFormat::Jpeg && role != TextureRole::Color {
            if let Some(bvi) = src_bv {
                skipped_bvs.insert(bvi);
            }
            continue;
        }
        // WebP is strictly 8-bit; preserve 16-bit lossless Data/Normal PNGs untouched.
        if opts.format == TextureFormat::Webp
            && role != TextureRole::Color
            && is_16bit_png(&src_bytes)
        {
            if let Some(bvi) = src_bv {
                skipped_bvs.insert(bvi);
            }
            continue;
        }
        // If another image sharing this bufferView was already skipped, skip to avoid BV bloat.
        if let Some(bvi) = src_bv {
            if skipped_bvs.contains(&bvi) {
                continue;
            }
        }

        // For shared bufferViews already converted via an earlier image, reuse identical payload.
        if let Some(bvi) = src_bv {
            if let Some(first) = bv_image_users
                .get(&bvi)
                .and_then(|u| u.iter().find(|&&j| j < ii && converted_imgs.contains(&j)))
            {
                let reused = new_img_bytes[first].clone();
                new_img_bytes.insert(ii, reused);
                converted_imgs.insert(ii);
                continue;
            }
        }

        let (w, h, rgba, png_owned): (u32, u32, Vec<u8>, Option<Vec<u8>>) = if is_png {
            let (w, h, rgba) = crate::kernels::decode_png_rgba(&src_bytes)?;
            (w, h, rgba, None)
        } else {
            let ref_img = crate::reference::decode_jpeg(&src_bytes)?;
            let png = crate::kernels::encode_png_rgba_level(
                ref_img.width,
                ref_img.height,
                &ref_img.rgba,
                1,
            )?;
            (ref_img.width, ref_img.height, ref_img.rgba, Some(png))
        };

        // Never encode images with non-opaque alpha as JPEG (would discard alpha cutout/blend).
        if opts.format == TextureFormat::Jpeg && !is_opaque_rgba(&rgba) {
            if let Some(bvi) = src_bv {
                skipped_bvs.insert(bvi);
            }
            continue;
        }

        let png_slice = png_owned.as_deref().unwrap_or(&src_bytes);
        if let Some(encoded) = encoder(w, h, &rgba, png_slice, role, opts.format, quality)? {
            if !encoded.is_empty() && encoded.len() < src_bytes.len() {
                new_img_bytes.insert(ii, encoded);
                converted_imgs.insert(ii);
                if let Some(bvi) = src_bv {
                    replaced_bvs.insert(bvi);
                }
                continue;
            }
        }

        if let Some(bvi) = src_bv {
            skipped_bvs.insert(bvi);
        }
    }

    // If two images shared a bufferView and only a subset converted (e.g. second was a protected
    // fallback or unreferenced), keep the whole bufferView untouched to avoid appending duplicates.
    let mut bv_was_replaced_bytes: HashMap<usize, Vec<u8>> = HashMap::new();
    for (&bvi, users) in &bv_image_users {
        if can_compact
            && replaced_bvs.contains(&bvi)
            && !skipped_bvs.contains(&bvi)
            && users.iter().all(|u| converted_imgs.contains(u))
        {
            bv_was_replaced_bytes.insert(bvi, new_img_bytes[&users[0]].clone());
        } else {
            for &u in users {
                converted_imgs.remove(&u);
                new_img_bytes.remove(&u);
            }
        }
    }

    // Populate deduplicated byte stats.
    for ii in 0..images.len() {
        let Some(&orig_len) = orig_img_len.get(&ii) else { continue };
        let count_bytes = match img_src_bv.get(&ii) {
            Some(&bvi) => counted_bvs.insert(bvi),
            None => true,
        };
        if count_bytes {
            stats.bytes_before += orig_len;
        }
        if let Some(new_b) = new_img_bytes.get(&ii) {
            stats.converted += 1;
            if count_bytes {
                stats.bytes_after += new_b.len();
            }
        } else {
            stats.kept_png += 1;
            if count_bytes {
                stats.bytes_after += orig_len;
            }
        }
    }

    if converted_imgs.is_empty() {
        return Ok((glb.to_vec(), stats));
    }

    let push_4 = |buf: &mut Vec<u8>, data: &[u8]| -> usize {
        while !buf.len().is_multiple_of(4) {
            buf.push(0);
        }
        let o = buf.len();
        buf.extend_from_slice(data);
        o
    };

    let mut new_views = views;
    let mut new_bin = Vec::new();
    let mut updated_bv_in_place: HashSet<usize> = HashSet::new();
    if can_compact {
        for (kind, i, off, len) in buf0_slices {
            match kind {
                Buf0SliceKind::Meshopt(ext_key) => {
                    let new_off = push_4(&mut new_bin, &bin[off..off + len]);
                    if let Some(m) = new_views[i]
                        .get_mut("extensions")
                        .and_then(|e| e.get_mut(ext_key))
                        .and_then(Value::as_object_mut)
                    {
                        m.insert("byteOffset".to_string(), json!(new_off));
                    }
                }
                Buf0SliceKind::Raw => {
                    let data: &[u8] = if let Some(rep) = bv_was_replaced_bytes.get(&i) {
                        updated_bv_in_place.insert(i);
                        rep.as_slice()
                    } else {
                        &bin[off..off + len]
                    };
                    let new_off = push_4(&mut new_bin, data);
                    if let Some(obj) = new_views[i].as_object_mut() {
                        obj.insert("byteOffset".to_string(), json!(new_off));
                        obj.insert("byteLength".to_string(), json!(data.len()));
                    }
                }
            }
        }
    } else {
        // Only data-URI images remain in `converted_imgs` here; keep original BIN offsets intact.
        new_bin = bin;
    }

    let mut out_images = images;
    let mut dedup_appended_bvs: HashMap<Vec<u8>, usize> = HashMap::new();
    for ii in 0..out_images.len() {
        if !converted_imgs.contains(&ii) {
            continue;
        }
        let Some(obj) = out_images[ii].as_object_mut() else { continue };
        let existing_bv = if obj.get("uri").is_none() {
            obj.get("bufferView").and_then(Value::as_u64).and_then(|n| usize::try_from(n).ok())
        } else {
            None
        };
        if let Some(bvi) = existing_bv {
            if updated_bv_in_place.contains(&bvi) {
                obj.insert("mimeType".to_string(), json!(target_mime));
                continue;
            }
        }
        let bytes = &new_img_bytes[&ii];
        let new_bvi = if let Some(&cached_bvi) = dedup_appended_bvs.get(bytes) {
            cached_bvi
        } else {
            let new_off = push_4(&mut new_bin, bytes);
            let idx = new_views.len();
            new_views.push(json!({"buffer": 0, "byteOffset": new_off, "byteLength": bytes.len()}));
            dedup_appended_bvs.insert(bytes.clone(), idx);
            idx
        };
        obj.remove("uri");
        obj.insert("bufferView".to_string(), json!(new_bvi));
        obj.insert("mimeType".to_string(), json!(target_mime));
    }

    // Update `textures[*]` for extension-backed formats (`EXT_texture_webp` / `KHR_texture_basisu`)
    // without ever clobbering a pre-existing extension source pointing to another image.
    if let Some(ext_name) = target_ext {
        let mut used_ext = false;
        if let Some(textures) = gltf.get_mut("textures").and_then(Value::as_array_mut) {
            for tex in textures.iter_mut() {
                let Some(tobj) = tex.as_object_mut() else { continue };
                let existing_ext_src = tobj
                    .get("extensions")
                    .and_then(|e| e.get(ext_name))
                    .and_then(|x| x.get("source"))
                    .and_then(Value::as_u64)
                    .and_then(|n| usize::try_from(n).ok());
                if let Some(esi) = existing_ext_src {
                    if converted_imgs.contains(&esi) {
                        used_ext = true;
                    }
                    // Never overwrite an existing extension entry with a converted fallback source.
                    continue;
                }
                let core_src = tobj
                    .get("source")
                    .and_then(Value::as_u64)
                    .and_then(|n| usize::try_from(n).ok());
                if let Some(si) = core_src {
                    if converted_imgs.contains(&si) {
                        tobj.remove("source");
                        let exts = tobj
                            .entry("extensions".to_string())
                            .or_insert_with(|| Value::Object(serde_json::Map::new()));
                        if let Some(em) = exts.as_object_mut() {
                            em.insert(ext_name.to_string(), json!({ "source": si }));
                        }
                        used_ext = true;
                    }
                }
            }
        }
        if used_ext {
            ensure_ext(&mut gltf, "extensionsUsed", ext_name);
            ensure_ext(&mut gltf, "extensionsRequired", ext_name);
        }
    }

    if let Some(root) = gltf.as_object_mut() {
        root.insert("images".to_string(), Value::Array(out_images));
        if !new_views.is_empty() {
            root.insert("bufferViews".to_string(), Value::Array(new_views));
        }
        if !new_bin.is_empty() {
            if let Some(bufs) = root.get_mut("buffers").and_then(Value::as_array_mut) {
                if let Some(b0) = bufs.first_mut().and_then(Value::as_object_mut) {
                    b0.insert("byteLength".to_string(), json!(new_bin.len()));
                } else {
                    bufs.push(json!({ "byteLength": new_bin.len() }));
                }
            } else {
                root.insert("buffers".to_string(), json!([{ "byteLength": new_bin.len() }]));
            }
        }
    }

    Ok((build_glb(&gltf, &new_bin)?, stats))
}

fn encode_texture_default(
    w: u32,
    h: u32,
    rgba: &[u8],
    png_bytes: &[u8],
    role: TextureRole,
    format: TextureFormat,
    quality: u8,
) -> Result<Option<Vec<u8>>, String> {
    match format {
        TextureFormat::Png => Ok(None),
        TextureFormat::Jpeg => {
            if role != TextureRole::Color || !is_opaque_rgba(rgba) {
                return Ok(None);
            }
            Ok(Some(encode_jpeg_rgba_420(w, h, rgba, quality)?))
        }
        TextureFormat::Webp => {
            let lossless = role != TextureRole::Color;
            let has_transparent_alpha = !is_opaque_rgba(rgba);
            encode_webp_subprocess(png_bytes, quality, lossless, has_transparent_alpha)
        }
        TextureFormat::Ktx2 => {
            // KHR_texture_basisu requires Basis Universal texture dimensions to be multiples of 4.
            if w == 0 || h == 0 || !w.is_multiple_of(4) || !h.is_multiple_of(4) {
                return Ok(None);
            }
            encode_ktx2_subprocess(png_bytes, role, quality).map(Some)
        }
    }
}

/// Computes `toktx` qlevel in `1..=255` from `--texture-quality` in `1..=100` (1 -> 1, 100 -> 255).
fn ktx2_qlevel(quality: u8) -> u32 {
    let q = quality.clamp(1, 100) as u32;
    (1 + ((q - 1) * 254 + 49) / 99).clamp(1, 255)
}

/// Builds `toktx` encoding flags for `role`. Intentionally omits `--normal_mode` because Khronos
/// `toktx --normal_mode` strips Z into a 2-component `RRRG` swizzle that standard glTF 2.0 /
/// Three.js `KTX2Loader` shaders do not unpack; 3-channel linear UASTC preserves exact XYZ normals.
fn ktx2_args_for_role(role: TextureRole, quality: u8) -> Vec<String> {
    match role {
        TextureRole::Color => vec![
            "--t2".into(),
            "--encode".into(),
            "etc1s".into(),
            "--qlevel".into(),
            ktx2_qlevel(quality).to_string(),
            "--assign_oetf".into(),
            "srgb".into(),
        ],
        TextureRole::DataSrgb => vec![
            "--t2".into(),
            "--encode".into(),
            "uastc".into(),
            "--uastc_quality".into(),
            "2".into(),
            "--zcmp".into(),
            "18".into(),
            "--assign_oetf".into(),
            "srgb".into(),
        ],
        TextureRole::Normal | TextureRole::Data => vec![
            "--t2".into(),
            "--encode".into(),
            "uastc".into(),
            "--uastc_quality".into(),
            "2".into(),
            "--zcmp".into(),
            "18".into(),
            "--assign_oetf".into(),
            "linear".into(),
        ],
    }
}

// =================================================================================================
// Subprocess delegates for WebP (`cwebp` / `magick` / `ffmpeg`) and KTX2 (`toktx`)
// =================================================================================================

#[cfg(not(target_arch = "wasm32"))]
struct TempDirGuard(std::path::PathBuf);

#[cfg(not(target_arch = "wasm32"))]
impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[cfg(not(target_arch = "wasm32"))]
fn create_private_temp_dir(tag: &str) -> Result<TempDirGuard, String> {
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::{SystemTime, UNIX_EPOCH};
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let base = std::env::temp_dir();
    let pid = std::process::id();
    for _ in 0..32 {
        let n = COUNTER.fetch_add(1, Ordering::Relaxed);
        let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
        let path = base.join(format!("three_live_{tag}_{pid}_{nanos:x}_{n}"));
        let mut builder = std::fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        match builder.create(&path) {
            Ok(()) => return Ok(TempDirGuard(path)),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(format!("failed creating private temp dir: {e}")),
        }
    }
    Err("failed allocating unique temp dir after 32 attempts".to_string())
}

#[cfg(not(target_arch = "wasm32"))]
fn write_new_file(path: &std::path::Path, bytes: &[u8]) -> Result<(), String> {
    use std::io::Write;
    let mut f = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .map_err(|e| format!("failed creating temp file: {e}"))?;
    f.write_all(bytes).map_err(|e| format!("failed writing temp file: {e}"))
}

#[cfg(not(target_arch = "wasm32"))]
fn encode_webp_subprocess(
    png_bytes: &[u8],
    quality: u8,
    lossless: bool,
    has_transparent_alpha: bool,
) -> Result<Option<Vec<u8>>, String> {
    use std::process::Command;
    let dir = create_private_temp_dir("webp")?;
    let in_file = dir.0.join("in.png");
    let out_file = dir.0.join("out.webp");
    write_new_file(&in_file, png_bytes)?;
    let q_str = quality.clamp(1, 100).to_string();
    let mut errs: Vec<String> = Vec::new();
    let mut saw_any_tool = false;

    let read_webp = |p: &std::path::Path| -> Option<Vec<u8>> {
        let b = std::fs::read(p).ok()?;
        (b.len() >= 12 && &b[0..4] == b"RIFF" && &b[8..12] == b"WEBP").then_some(b)
    };

    // 1. Prefer `cwebp` (reference libwebp CLI; supports `-exact` to preserve RGB under alpha==0).
    let _ = std::fs::remove_file(&out_file);
    let mut cwebp = Command::new("cwebp");
    cwebp.current_dir(&dir.0).arg("-quiet");
    if lossless {
        cwebp.args(["-lossless", "-exact", "-z", "6"]);
    } else {
        cwebp.args(["-q", &q_str]);
    }
    cwebp.args(["-o", "out.webp", "--", "in.png"]);
    if let Ok(st) = cwebp.output() {
        saw_any_tool = true;
        if st.status.success() {
            if let Some(b) = read_webp(&out_file) {
                return Ok(Some(b));
            }
        }
        errs.push(format!("cwebp {}: {}", st.status, String::from_utf8_lossy(&st.stderr).trim()));
    }

    // 2. Fallback: ImageMagick `magick` (supports `-define webp:exact=true`; explicit coder
    // prefixes avoid interpreting filenames as indirect paths/coders).
    let _ = std::fs::remove_file(&out_file);
    let mut mg = Command::new("magick");
    mg.current_dir(&dir.0).arg("png:in.png");
    if lossless {
        mg.args(["-define", "webp:lossless=true", "-define", "webp:exact=true"]);
    } else {
        mg.args(["-quality", &q_str]);
    }
    mg.arg("webp:out.webp");
    if let Ok(st) = mg.output() {
        saw_any_tool = true;
        if st.status.success() {
            if let Some(b) = read_webp(&out_file) {
                return Ok(Some(b));
            }
        }
        errs.push(format!("magick {}: {}", st.status, String::from_utf8_lossy(&st.stderr).trim()));
    }

    // 3. Fallback: `ffmpeg -c:v libwebp`. ffmpeg's libwebp encoder lacks an `-exact` flag and
    // zeroes RGB under alpha==0 in lossless VP8L, so skip it for lossless transparent data maps
    // (preserving the lossless PNG instead of corrupting channel-packed pixels).
    if lossless && has_transparent_alpha {
        if let Ok(st) = Command::new("ffmpeg").arg("-version").output() {
            if st.status.success() {
                return Ok(None);
            }
        }
    } else {
        let _ = std::fs::remove_file(&out_file);
        let mut ff = Command::new("ffmpeg");
        ff.current_dir(&dir.0).args([
            "-y",
            "-loglevel",
            "error",
            "-i",
            "in.png",
            "-frames:v",
            "1",
            "-c:v",
            "libwebp",
        ]);
        if lossless {
            ff.args(["-pix_fmt", "bgra", "-lossless", "1", "-compression_level", "6"]);
        } else {
            ff.args(["-lossless", "0", "-quality", &q_str]);
        }
        ff.arg("out.webp");
        if let Ok(st) = ff.output() {
            saw_any_tool = true;
            if st.status.success() {
                if let Some(b) = read_webp(&out_file) {
                    return Ok(Some(b));
                }
            }
            errs.push(format!(
                "ffmpeg {}: {}",
                st.status,
                String::from_utf8_lossy(&st.stderr).trim()
            ));
        }
    }

    if !saw_any_tool {
        Err("--texture-format=webp requires `cwebp`, `magick`, or `ffmpeg` (with libwebp) on PATH."
            .to_string())
    } else {
        Err(format!("WebP encoding failed ({})", errs.join("; ")))
    }
}

#[cfg(target_arch = "wasm32")]
fn encode_webp_subprocess(
    _png: &[u8],
    _q: u8,
    _lossless: bool,
    _has_transparent_alpha: bool,
) -> Result<Option<Vec<u8>>, String> {
    Err("--texture-format=webp is not supported on wasm32.".to_string())
}

#[cfg(not(target_arch = "wasm32"))]
fn encode_ktx2_subprocess(
    png_bytes: &[u8],
    role: TextureRole,
    quality: u8,
) -> Result<Vec<u8>, String> {
    use std::process::Command;
    const KTX2_MAGIC: [u8; 12] =
        [0xAB, 0x4B, 0x54, 0x58, 0x20, 0x32, 0x30, 0xBB, 0x0D, 0x0A, 0x1A, 0x0A];
    let dir = create_private_temp_dir("ktx2")?;
    let in_file = dir.0.join("in.png");
    let out_file = dir.0.join("out.ktx2");
    write_new_file(&in_file, png_bytes)?;

    let mut cmd = Command::new("toktx");
    cmd.current_dir(&dir.0).args(ktx2_args_for_role(role, quality)).args(["out.ktx2", "in.png"]);
    let out = cmd.output().map_err(|_| {
        "--texture-format=ktx2 requires `toktx` (Khronos KTX-Software: https://github.com/KhronosGroup/KTX-Software) on PATH."
            .to_string()
    })?;
    if !out.status.success() {
        return Err(format!(
            "toktx exited {}: {}",
            out.status,
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    let bytes =
        std::fs::read(&out_file).map_err(|e| format!("KTX2 encode: failed reading output: {e}"))?;
    if bytes.len() < 80 || bytes[0..12] != KTX2_MAGIC {
        return Err("toktx did not produce a valid KTX2 header (>= 80 bytes)".to_string());
    }
    let vk_format = u32::from_le_bytes(bytes[12..16].try_into().unwrap());
    if vk_format != 0 {
        return Err(format!("toktx produced non-BasisU vkFormat={vk_format} (expected 0)"));
    }
    if bytes.len() > crate::constants::SECURITY_3D_MAX_KTX2_TEXTURE_BYTES {
        return Err(format!(
            "toktx output ({} bytes) exceeds SECURITY_3D_MAX_KTX2_TEXTURE_BYTES ({})",
            bytes.len(),
            crate::constants::SECURITY_3D_MAX_KTX2_TEXTURE_BYTES
        ));
    }
    Ok(bytes)
}

#[cfg(target_arch = "wasm32")]
fn encode_ktx2_subprocess(_png: &[u8], _role: TextureRole, _q: u8) -> Result<Vec<u8>, String> {
    Err("--texture-format=ktx2 is not supported on wasm32.".to_string())
}

// =================================================================================================
// Zero-dependency Pure-Rust Baseline DCT JPEG Encoder (YCbCr 4:2:0, Annex K Quant & Huffman)
// =================================================================================================

#[rustfmt::skip]
const ZIGZAG: [usize; 64] = [
     0,  1,  8, 16,  9,  2,  3, 10,
    17, 24, 32, 25, 18, 11,  4,  5,
    12, 19, 26, 33, 40, 48, 41, 34,
    27, 20, 13,  6,  7, 14, 21, 28,
    35, 42, 49, 56, 57, 50, 43, 36,
    29, 22, 15, 23, 30, 37, 44, 51,
    58, 59, 52, 45, 38, 31, 39, 46,
    53, 60, 61, 54, 47, 55, 62, 63,
];

#[rustfmt::skip]
const STD_LUMA_Q: [u8; 64] = [
    16, 11, 10, 16,  24,  40,  51,  61,
    12, 12, 14, 19,  26,  58,  60,  55,
    14, 13, 16, 24,  40,  57,  69,  56,
    14, 17, 22, 29,  51,  87,  80,  62,
    18, 22, 37, 56,  68, 109, 103,  77,
    24, 35, 55, 64,  81, 104, 113,  92,
    49, 64, 78, 87, 103, 121, 120, 101,
    72, 92, 95, 98, 112, 100, 103,  99,
];

#[rustfmt::skip]
const STD_CHROMA_Q: [u8; 64] = [
    17, 18, 24, 47, 99, 99, 99, 99,
    18, 21, 26, 66, 99, 99, 99, 99,
    24, 26, 56, 99, 99, 99, 99, 99,
    47, 66, 99, 99, 99, 99, 99, 99,
    99, 99, 99, 99, 99, 99, 99, 99,
    99, 99, 99, 99, 99, 99, 99, 99,
    99, 99, 99, 99, 99, 99, 99, 99,
    99, 99, 99, 99, 99, 99, 99, 99,
];

const DC_LUMA_BITS: [u8; 16] = [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0];
const DC_LUMA_VALS: [u8; 12] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const DC_CHROMA_BITS: [u8; 16] = [0, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0];
const DC_CHROMA_VALS: [u8; 12] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];

const AC_LUMA_BITS: [u8; 16] = [0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d];
#[rustfmt::skip]
const AC_LUMA_VALS: [u8; 162] = [
    0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61, 0x07,
    0x22, 0x71, 0x14, 0x32, 0x81, 0x91, 0xa1, 0x08, 0x23, 0x42, 0xb1, 0xc1, 0x15, 0x52, 0xd1, 0xf0,
    0x24, 0x33, 0x62, 0x72, 0x82, 0x09, 0x0a, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x25, 0x26, 0x27, 0x28,
    0x29, 0x2a, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49,
    0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69,
    0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89,
    0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7,
    0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5,
    0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe1, 0xe2,
    0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8,
    0xf9, 0xfa,
];

const AC_CHROMA_BITS: [u8; 16] = [0, 2, 1, 2, 4, 4, 3, 4, 7, 5, 4, 4, 0, 1, 2, 0x77];
#[rustfmt::skip]
const AC_CHROMA_VALS: [u8; 162] = [
    0x00, 0x01, 0x02, 0x03, 0x11, 0x04, 0x05, 0x21, 0x31, 0x06, 0x12, 0x41, 0x51, 0x07, 0x61, 0x71,
    0x13, 0x22, 0x32, 0x81, 0x08, 0x14, 0x42, 0x91, 0xa1, 0xb1, 0xc1, 0x09, 0x23, 0x33, 0x52, 0xf0,
    0x15, 0x62, 0x72, 0xd1, 0x0a, 0x16, 0x24, 0x34, 0xe1, 0x25, 0xf1, 0x17, 0x18, 0x19, 0x1a, 0x26,
    0x27, 0x28, 0x29, 0x2a, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48,
    0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68,
    0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x82, 0x83, 0x84, 0x85, 0x86, 0x87,
    0x88, 0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5,
    0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3,
    0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda,
    0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8,
    0xf9, 0xfa,
];

fn build_huff_lut(bits: &[u8; 16], vals: &[u8]) -> [(u16, u8); 256] {
    let mut lut = [(0u16, 0u8); 256];
    let mut code = 0u32;
    let mut vi = 0usize;
    for (len_m1, &cnt) in bits.iter().enumerate() {
        let nbits = (len_m1 + 1) as u8;
        for _ in 0..cnt {
            lut[vals[vi] as usize] = (code as u16, nbits);
            code += 1;
            vi += 1;
        }
        code <<= 1;
    }
    lut
}

fn scale_quant_table(base: &[u8; 64], quality: u8) -> ([u8; 64], [f32; 64]) {
    let q = quality.clamp(1, 100) as u32;
    let scale = if q < 50 { 5000 / q } else { 200 - q * 2 };
    let mut zz_q = [0u8; 64];
    let mut inv_q = [0.0f32; 64];
    for i in 0..64 {
        let v = ((base[ZIGZAG[i]] as u32 * scale + 50) / 100).clamp(1, 255) as u8;
        zz_q[i] = v;
        inv_q[i] = 1.0 / (v as f32);
    }
    (zz_q, inv_q)
}

fn dct_cos_table() -> [[f32; 8]; 8] {
    let mut c = [[0.0f32; 8]; 8];
    for u in 0..8 {
        let alpha = if u == 0 { std::f32::consts::FRAC_1_SQRT_2 } else { 1.0 };
        for x in 0..8 {
            c[u][x] = 0.5 * alpha * (((2 * x + 1) * u) as f32 * std::f32::consts::PI / 16.0).cos();
        }
    }
    c
}

fn fdct_8x8(block: &[f32; 64], cos: &[[f32; 8]; 8]) -> [f32; 64] {
    let mut tmp = [0.0f32; 64];
    for r in 0..8 {
        let row = &block[r * 8..r * 8 + 8];
        for u in 0..8 {
            let cu = &cos[u];
            tmp[r * 8 + u] = row[0] * cu[0]
                + row[1] * cu[1]
                + row[2] * cu[2]
                + row[3] * cu[3]
                + row[4] * cu[4]
                + row[5] * cu[5]
                + row[6] * cu[6]
                + row[7] * cu[7];
        }
    }
    let mut out = [0.0f32; 64];
    for v in 0..8 {
        let cv = &cos[v];
        for u in 0..8 {
            out[v * 8 + u] = tmp[u] * cv[0]
                + tmp[8 + u] * cv[1]
                + tmp[16 + u] * cv[2]
                + tmp[24 + u] * cv[3]
                + tmp[32 + u] * cv[4]
                + tmp[40 + u] * cv[5]
                + tmp[48 + u] * cv[6]
                + tmp[56 + u] * cv[7];
        }
    }
    out
}

struct JpegBitWriter {
    out: Vec<u8>,
    buf: u32,
    bits: u8,
}

impl JpegBitWriter {
    fn new(cap: usize) -> Self {
        Self { out: Vec::with_capacity(cap), buf: 0, bits: 0 }
    }

    #[inline]
    fn write_bits(&mut self, val: u16, n: u8) {
        self.buf = (self.buf << n) | ((val as u32) & ((1u32 << n) - 1));
        self.bits += n;
        while self.bits >= 8 {
            self.bits -= 8;
            let b = ((self.buf >> self.bits) & 0xFF) as u8;
            self.out.push(b);
            if b == 0xFF {
                self.out.push(0x00); // JPEG byte stuffing
            }
        }
    }

    fn flush(&mut self) {
        if self.bits > 0 {
            let pad = 8 - self.bits;
            self.write_bits((1u16 << pad) - 1, pad);
        }
    }
}

#[inline]
fn magnitude_bits(v: i32) -> (u8, u16) {
    if v == 0 {
        return (0, 0);
    }
    let abs = v.unsigned_abs();
    let n = (32 - abs.leading_zeros()) as u8;
    let code = if v > 0 { abs as u16 } else { ((v + (1 << n) - 1) as u32) as u16 };
    (n, code)
}

#[allow(clippy::too_many_arguments)]
fn encode_block(
    bw: &mut JpegBitWriter,
    block: &[f32; 64],
    cos: &[[f32; 8]; 8],
    inv_q: &[f32; 64],
    dc_lut: &[(u16, u8); 256],
    ac_lut: &[(u16, u8); 256],
    prev_dc: &mut i32,
) {
    let dct = fdct_8x8(block, cos);
    let mut zz = [0i32; 64];
    for i in 0..64 {
        let lo = if i == 0 { -1024.0 } else { -1023.0 };
        zz[i] = (dct[ZIGZAG[i]] * inv_q[i]).round().clamp(lo, 1023.0) as i32;
    }
    // DC differential
    let diff = zz[0] - *prev_dc;
    *prev_dc = zz[0];
    let (dc_cat, dc_bits) = magnitude_bits(diff);
    let (hc, hl) = dc_lut[dc_cat as usize];
    bw.write_bits(hc, hl);
    if dc_cat > 0 {
        bw.write_bits(dc_bits, dc_cat);
    }
    // AC run-length
    let mut last_nz = 63usize;
    while last_nz > 0 && zz[last_nz] == 0 {
        last_nz -= 1;
    }
    let mut i = 1usize;
    while i <= last_nz {
        let mut run = 0u8;
        while i <= last_nz && zz[i] == 0 {
            run += 1;
            i += 1;
            if run == 16 {
                let (zc, zl) = ac_lut[0xF0];
                bw.write_bits(zc, zl);
                run = 0;
            }
        }
        let (cat, bits) = magnitude_bits(zz[i]);
        let sym = (run << 4) | cat;
        let (hc, hl) = ac_lut[sym as usize];
        bw.write_bits(hc, hl);
        bw.write_bits(bits, cat);
        i += 1;
    }
    if last_nz < 63 {
        let (ec, el) = ac_lut[0x00]; // EOB
        bw.write_bits(ec, el);
    }
}

/// Encodes opaque RGBA8 pixels to a standard baseline JFIF JPEG (YCbCr 4:2:0, `quality` in 1..=100).
pub fn encode_jpeg_rgba_420(
    width: u32,
    height: u32,
    rgba: &[u8],
    quality: u8,
) -> Result<Vec<u8>, String> {
    if width == 0 || height == 0 || width > 65535 || height > 65535 {
        return Err(format!("Invalid JPEG dimensions {}x{}", width, height));
    }
    let w = width as usize;
    let h = height as usize;
    let expected = w.checked_mul(h).and_then(|n| n.checked_mul(4)).ok_or("JPEG size overflow")?;
    if rgba.len() < expected {
        return Err("JPEG input buffer truncated".to_string());
    }

    let (luma_q, luma_inv) = scale_quant_table(&STD_LUMA_Q, quality);
    let (chroma_q, chroma_inv) = scale_quant_table(&STD_CHROMA_Q, quality);
    let dc_y = build_huff_lut(&DC_LUMA_BITS, &DC_LUMA_VALS);
    let dc_c = build_huff_lut(&DC_CHROMA_BITS, &DC_CHROMA_VALS);
    let ac_y = build_huff_lut(&AC_LUMA_BITS, &AC_LUMA_VALS);
    let ac_c = build_huff_lut(&AC_CHROMA_BITS, &AC_CHROMA_VALS);
    let cos = dct_cos_table();

    let mut bw = JpegBitWriter::new((w * h / 4).max(1024));
    // SOI + APP0 (JFIF 1.01)
    bw.out.extend_from_slice(&[
        0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, b'J', b'F', b'I', b'F', 0x00, 0x01, 0x01, 0x00, 0x00,
        0x01, 0x00, 0x01, 0x00, 0x00,
    ]);
    // DQT (0 = luma, 1 = chroma)
    for (id, tbl) in [(0u8, &luma_q), (1u8, &chroma_q)] {
        bw.out.extend_from_slice(&[0xFF, 0xDB, 0x00, 0x43, id]);
        bw.out.extend_from_slice(tbl);
    }
    // SOF0 (Baseline DCT, 3 components: Y 2x2, Cb 1x1, Cr 1x1)
    bw.out.extend_from_slice(&[
        0xFF,
        0xC0,
        0x00,
        0x11,
        8,
        (height >> 8) as u8,
        (height & 0xFF) as u8,
        (width >> 8) as u8,
        (width & 0xFF) as u8,
        3,
        1,
        0x22,
        0,
        2,
        0x11,
        1,
        3,
        0x11,
        1,
    ]);
    // DHT (0x00 DC Y, 0x10 AC Y, 0x01 DC C, 0x11 AC C)
    let huffs: [(u8, &[u8; 16], &[u8]); 4] = [
        (0x00, &DC_LUMA_BITS, &DC_LUMA_VALS),
        (0x10, &AC_LUMA_BITS, &AC_LUMA_VALS),
        (0x01, &DC_CHROMA_BITS, &DC_CHROMA_VALS),
        (0x11, &AC_CHROMA_BITS, &AC_CHROMA_VALS),
    ];
    for (tc_th, bits, vals) in huffs {
        let len = (2 + 1 + 16 + vals.len()) as u16;
        bw.out.extend_from_slice(&[0xFF, 0xC4, (len >> 8) as u8, (len & 0xFF) as u8, tc_th]);
        bw.out.extend_from_slice(bits);
        bw.out.extend_from_slice(vals);
    }
    // SOS
    bw.out.extend_from_slice(&[
        0xFF, 0xDA, 0x00, 0x0C, 3, 1, 0x00, 2, 0x11, 3, 0x11, 0x00, 0x3F, 0x00,
    ]);

    let sample_rgb = |x: usize, y: usize| -> (f32, f32, f32) {
        let cx = x.min(w - 1);
        let cy = y.min(h - 1);
        let o = (cy * w + cx) * 4;
        (rgba[o] as f32, rgba[o + 1] as f32, rgba[o + 2] as f32)
    };

    let mut prev_y = 0i32;
    let mut prev_cb = 0i32;
    let mut prev_cr = 0i32;
    let mut yb = [[0.0f32; 64]; 4];
    let mut cbb = [0.0f32; 64];
    let mut crb = [0.0f32; 64];

    for my in (0..h).step_by(16) {
        for mx in (0..w).step_by(16) {
            for cy in 0..8 {
                for cx in 0..8 {
                    let mut cb_sum = 0.0f32;
                    let mut cr_sum = 0.0f32;
                    for dy in 0..2 {
                        let ly = cy * 2 + dy;
                        let bi_row = (ly >> 3) * 2;
                        let by = ly & 7;
                        for dx in 0..2 {
                            let lx = cx * 2 + dx;
                            let bi = bi_row + (lx >> 3);
                            let bx = lx & 7;
                            let (r, g, b) = sample_rgb(mx + lx, my + ly);
                            yb[bi][by * 8 + bx] = 0.299 * r + 0.587 * g + 0.114 * b - 128.0;
                            cb_sum += -0.168736 * r - 0.331264 * g + 0.5 * b;
                            cr_sum += 0.5 * r - 0.418688 * g - 0.081312 * b;
                        }
                    }
                    cbb[cy * 8 + cx] = cb_sum * 0.25;
                    crb[cy * 8 + cx] = cr_sum * 0.25;
                }
            }
            for blk in &yb {
                encode_block(&mut bw, blk, &cos, &luma_inv, &dc_y, &ac_y, &mut prev_y);
            }
            encode_block(&mut bw, &cbb, &cos, &chroma_inv, &dc_c, &ac_c, &mut prev_cb);
            encode_block(&mut bw, &crb, &cos, &chroma_inv, &dc_c, &ac_c, &mut prev_cr);
        }
    }

    bw.flush();
    // EOI
    bw.out.extend_from_slice(&[0xFF, 0xD9]);
    Ok(bw.out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_pbr_test_glb(
        albedo_png: &[u8],
        alpha_png: &[u8],
        normal_png: &[u8],
        orm_png: &[u8],
    ) -> Vec<u8> {
        let mut bin = Vec::new();
        let mut push = |d: &[u8]| -> (usize, usize) {
            while !bin.len().is_multiple_of(4) {
                bin.push(0);
            }
            let o = bin.len();
            bin.extend_from_slice(d);
            (o, d.len())
        };
        let (o0, l0) = push(albedo_png);
        let (o1, l1) = push(alpha_png);
        let (o2, l2) = push(normal_png);
        let (o3, l3) = push(orm_png);
        let (o4, l4) = push(albedo_png); // dual-role (color + occlusion)
        let gltf = json!({
            "asset": {"version": "2.0"},
            "buffers": [{"byteLength": bin.len()}],
            "bufferViews": [
                {"buffer": 0, "byteOffset": o0, "byteLength": l0},
                {"buffer": 0, "byteOffset": o1, "byteLength": l1},
                {"buffer": 0, "byteOffset": o2, "byteLength": l2},
                {"buffer": 0, "byteOffset": o3, "byteLength": l3},
                {"buffer": 0, "byteOffset": o4, "byteLength": l4}
            ],
            "images": [
                {"bufferView": 0, "mimeType": "image/png", "name": "albedo"},
                {"bufferView": 1, "mimeType": "image/png", "name": "alpha_albedo"},
                {"bufferView": 2, "mimeType": "image/png", "name": "normal"},
                {"bufferView": 3, "mimeType": "image/png", "name": "orm"},
                {"bufferView": 4, "mimeType": "image/png", "name": "dual_role"}
            ],
            "textures": [
                {"source": 0},
                {"source": 1},
                {"source": 2},
                {"source": 3},
                {"source": 4}
            ],
            "materials": [
                {
                    "name": "OpaqueBark",
                    "pbrMetallicRoughness": {
                        "baseColorTexture": {"index": 0},
                        "metallicRoughnessTexture": {"index": 3}
                    },
                    "normalTexture": {"index": 2},
                    "occlusionTexture": {"index": 3}
                },
                {
                    "name": "AlphaLeaf",
                    "alphaMode": "MASK",
                    "pbrMetallicRoughness": {
                        "baseColorTexture": {"index": 1}
                    }
                },
                {
                    "name": "SharedDual",
                    "pbrMetallicRoughness": {
                        "baseColorTexture": {"index": 4}
                    },
                    "occlusionTexture": {"index": 4}
                }
            ]
        });
        build_glb(&gltf, &bin).unwrap()
    }

    fn make_noisy_rgba(w: u32, h: u32, alpha: u8) -> Vec<u8> {
        let mut out = Vec::with_capacity((w * h * 4) as usize);
        for y in 0..h {
            for x in 0..w {
                let fx = x as f32 / w as f32;
                let fy = y as f32 / h as f32;
                let r = (120.0 + 70.0 * (fx * 19.0).sin() + 30.0 * (fy * 37.0).cos()) as u8;
                let g = (95.0 + 60.0 * (fx * 13.0 + fy * 11.0).cos()) as u8;
                let b = (75.0 + 50.0 * (fy * 23.0).sin()) as u8;
                out.extend_from_slice(&[r, g, b, alpha]);
            }
        }
        out
    }

    #[test]
    fn jpeg_encoder_roundtrips_odd_dims_and_shrinks_albedo_only() {
        // Odd non-multiple-of-16 dimensions round-trip cleanly through `jpeg-decoder`.
        let odd_rgba = make_noisy_rgba(37, 29, 255);
        let jpg = encode_jpeg_rgba_420(37, 29, &odd_rgba, 88).unwrap();
        assert_eq!(&jpg[0..3], &[0xFF, 0xD8, 0xFF]);
        let dec = crate::reference::decode_jpeg(&jpg).unwrap();
        assert_eq!((dec.width, dec.height), (37, 29));
        let psnr_of = |a: &[u8], b: &[u8]| -> f64 {
            let mse: f64 = a
                .chunks_exact(4)
                .zip(b.chunks_exact(4))
                .map(|(p, q)| {
                    let dr = p[0] as f64 - q[0] as f64;
                    let dg = p[1] as f64 - q[1] as f64;
                    let db = p[2] as f64 - q[2] as f64;
                    (dr * dr + dg * dg + db * db) / 3.0
                })
                .sum::<f64>()
                / ((a.len() / 4) as f64);
            10.0 * (255.0 * 255.0 / mse.max(1e-9)).log10()
        };
        let odd_psnr = psnr_of(&odd_rgba, &dec.rgba);
        // Check pure luminance gradient (unaffected by 4:2:0 chroma subsampling) achieves >42 dB!
        let mut grad = Vec::with_capacity(64 * 64 * 4);
        for y in 0..64 {
            for x in 0..64 {
                let v = ((x * 2 + y * 2) & 255) as u8;
                grad.extend_from_slice(&[v, v, v, 255]);
            }
        }
        let grad_jpg = encode_jpeg_rgba_420(64, 64, &grad, 92).unwrap();
        let grad_dec = crate::reference::decode_jpeg(&grad_jpg).unwrap();
        let grad_psnr = psnr_of(&grad, &grad_dec.rgba);
        eprintln!("JPEG PSNR: odd_chroma={odd_psnr:.2} dB, luma_grad={grad_psnr:.2} dB");
        assert!(
            grad_psnr > 42.0,
            "expected luma gradient PSNR > 42 dB at q=92, got {grad_psnr:.2} dB"
        );
        assert!(odd_psnr > 26.0, "expected high-freq 4:2:0 odd PSNR > 26 dB, got {odd_psnr:.2} dB");

        // Real 512x512 procedural bark preset -> JPEG only converts opaque Color albedo, never
        // alpha, normal, ORM, or dual-role images; adds ZERO glTF extensions.
        let bark = crate::material_preset::generate_material_preset(
            &crate::material_preset::PresetParams {
                kind: 20, // bark
                size: 512,
                scale: 4,
                seed: 7,
                color: [0.36, 0.28, 0.21],
                color2: [0.18, 0.14, 0.10],
                roughness: 0.88,
                normal_strength: 1.0,
            },
        );
        let albedo_png = crate::kernels::encode_png_rgba_level(512, 512, &bark.albedo, 6).unwrap();
        let mut alpha_rgba = make_noisy_rgba(64, 64, 255);
        alpha_rgba[3] = 0;
        let alpha_png = crate::kernels::encode_png_rgba_level(64, 64, &alpha_rgba, 6).unwrap();
        let normal_png = crate::kernels::encode_png_rgba_level(512, 512, &bark.normal, 6).unwrap();
        let orm_png = crate::kernels::encode_png_rgba_level(512, 512, &bark.orm, 6).unwrap();

        let glb = make_pbr_test_glb(&albedo_png, &alpha_png, &normal_png, &orm_png);
        let (out, stats) = reencode_glb_textures(
            &glb,
            TextureCompressOptions { format: TextureFormat::Jpeg, quality: 85 },
        )
        .unwrap();
        let (j, obin) = parse_glb(&out).unwrap();
        assert_eq!(stats.converted, 1, "only opaque pure-Color albedo becomes JPEG");
        assert_eq!(j["images"][0]["mimeType"], "image/jpeg");
        assert_eq!(j["images"][1]["mimeType"], "image/png", "alpha stays PNG");
        assert_eq!(j["images"][2]["mimeType"], "image/png", "normal stays PNG");
        assert_eq!(j["images"][3]["mimeType"], "image/png", "ORM stays PNG");
        assert_eq!(j["images"][4]["mimeType"], "image/png", "dual-role stays PNG");
        assert!(j.get("extensionsUsed").is_none(), "JPEG requires zero glTF extensions");
        assert_eq!(j["textures"][0]["source"], 0);
        let bv0 = &j["bufferViews"][j["images"][0]["bufferView"].as_u64().unwrap() as usize];
        let o = bv0["byteOffset"].as_u64().unwrap() as usize;
        let l = bv0["byteLength"].as_u64().unwrap() as usize;
        assert!(
            l * 2 < albedo_png.len(),
            "512x512 bark JPEG ({l} B) should be <50% of RGB8 PNG ({} B)",
            albedo_png.len()
        );
        let dec_bark = crate::reference::decode_jpeg(&obin[o..o + l]).unwrap();
        assert_eq!((dec_bark.width, dec_bark.height), (512, 512));

        // Verify read_glb + software render decode the JPEG texture seamlessly.
        let sg = crate::glb::read_glb(&out).unwrap();
        assert!(sg.materials[0]
            .base_color_texture
            .as_deref()
            .is_some_and(|u| u.starts_with("data:image/jpeg;base64,")));
    }

    #[test]
    fn webp_and_ktx2_rewrite_extensions_and_classify_roles() {
        let p_col = crate::kernels::encode_png_rgba_level(32, 32, &make_noisy_rgba(32, 32, 255), 6)
            .unwrap();
        let p_alp = crate::kernels::encode_png_rgba_level(32, 32, &make_noisy_rgba(32, 32, 128), 6)
            .unwrap();
        let p_nrm = crate::kernels::encode_png_rgba_level(32, 32, &make_noisy_rgba(32, 32, 255), 6)
            .unwrap();
        let p_orm = crate::kernels::encode_png_rgba_level(32, 32, &make_noisy_rgba(32, 32, 255), 6)
            .unwrap();
        let glb = make_pbr_test_glb(&p_col, &p_alp, &p_nrm, &p_orm);

        for (fmt, ext_name, mime, magic) in [
            (
                TextureFormat::Webp,
                "EXT_texture_webp",
                "image/webp",
                b"RIFF\x00\x00\x00\x00WEBP".as_slice(),
            ),
            (
                TextureFormat::Ktx2,
                "KHR_texture_basisu",
                "image/ktx2",
                b"\xABKTX 20\xBB\r\n\x1A\n".as_slice(),
            ),
        ] {
            let mut seen_roles = Vec::new();
            let (out, stats) = reencode_glb_textures_with(
                &glb,
                TextureCompressOptions { format: fmt, quality: 80 },
                |_, _, _, _, role, f, q| {
                    assert_eq!(f, fmt);
                    assert_eq!(q, 80);
                    seen_roles.push(role);
                    Ok(Some(magic.to_vec())) // smaller than PNG
                },
            )
            .unwrap();
            assert_eq!(
                seen_roles,
                vec![
                    TextureRole::Color,
                    TextureRole::Color,
                    TextureRole::Normal,
                    TextureRole::Data,
                    TextureRole::Data,
                ]
            );
            assert_eq!(stats.converted, 5);
            let (j, _) = parse_glb(&out).unwrap();
            assert!(j["extensionsUsed"].as_array().unwrap().iter().any(|v| v == ext_name));
            assert!(j["extensionsRequired"].as_array().unwrap().iter().any(|v| v == ext_name));
            for i in 0..5 {
                assert_eq!(j["images"][i]["mimeType"], mime);
                assert!(j["textures"][i].get("source").is_none());
                assert_eq!(j["textures"][i]["extensions"][ext_name]["source"], i);
            }
            if fmt == TextureFormat::Webp {
                // Verify read_glb resolves EXT_texture_webp source.
                let sg = crate::glb::read_glb(&out).unwrap();
                assert!(sg.materials[0]
                    .base_color_texture
                    .as_deref()
                    .is_some_and(|u| u.starts_with("data:image/webp;base64,")));
            }
        }

        // Real WebP check on 512x512 bark when cwebp/ffmpeg/magick is available on this host.
        let bark = crate::material_preset::generate_material_preset(
            &crate::material_preset::PresetParams {
                kind: 20, // bark
                size: 512,
                scale: 4,
                seed: 7,
                color: [0.36, 0.28, 0.21],
                color2: [0.18, 0.14, 0.10],
                roughness: 0.88,
                normal_strength: 1.0,
            },
        );
        let albedo_png = crate::kernels::encode_png_rgba_level(512, 512, &bark.albedo, 6).unwrap();
        let normal_png = crate::kernels::encode_png_rgba_level(512, 512, &bark.normal, 6).unwrap();
        let orm_png = crate::kernels::encode_png_rgba_level(512, 512, &bark.orm, 6).unwrap();
        if let Ok(Some(wp)) = encode_webp_subprocess(&albedo_png, 85, false, false) {
            let ratio = 1.0 - (wp.len() as f64 / albedo_png.len() as f64);
            assert!(
                ratio >= 0.60,
                "512x512 bark WebP q=85 should cut >=60% vs PNG (got {:.1}%: {} vs {} B)",
                ratio * 100.0,
                wp.len(),
                albedo_png.len()
            );
            // Lossless path for normal/ORM produces valid WebP too.
            let wn = encode_webp_subprocess(&normal_png, 85, true, false).unwrap().unwrap();
            assert_eq!(&wn[8..12], b"WEBP");
            let wo = encode_webp_subprocess(&orm_png, 85, true, false).unwrap().unwrap();
            assert_eq!(&wo[8..12], b"WEBP");
        }
    }

    #[test]
    fn audit_regressions_roles_fallbacks_meshopt_ktx2_and_jpeg_edges() {
        // P0-2 & P2-1: KTX2 args must NEVER emit `--normal_mode`; qlevel maps 1->1, 100->255;
        // sRGB data gets UASTC+srgb; non-multiple-of-4 dimensions return Ok(None).
        assert_eq!(ktx2_qlevel(1), 1);
        assert_eq!(ktx2_qlevel(100), 255);
        let norm_args = ktx2_args_for_role(TextureRole::Normal, 85);
        assert!(!norm_args.iter().any(|a| a == "--normal_mode"));
        assert!(norm_args.windows(2).any(|w| w == ["--assign_oetf", "linear"]));
        let srgb_data_args = ktx2_args_for_role(TextureRole::DataSrgb, 85);
        assert!(srgb_data_args.windows(2).any(|w| w == ["--encode", "uastc"]));
        assert!(srgb_data_args.windows(2).any(|w| w == ["--assign_oetf", "srgb"]));
        let odd_rgba = vec![128u8; 6 * 4 * 4];
        let odd_png = crate::kernels::encode_png_rgba_level(6, 4, &odd_rgba, 1).unwrap();
        assert!(encode_texture_default(
            6,
            4,
            &odd_rgba,
            &odd_png,
            TextureRole::Color,
            TextureFormat::Ktx2,
            85
        )
        .unwrap()
        .is_none());

        // P1-2 & P1-3 + P4-lite: unrelated `{"index": 0}` must not taint Color; sRGB extension
        // color maps stay Color; specularGlossinessTexture, MOZ_lightmap, lightMaps & lightMapMoods
        // are DataSrgb; aoMap stays linear Data.
        let role_gltf = json!({
            "images": [{}, {}, {}, {}, {}, {}, {}, {}, {}],
            "textures": [
                {"source": 0}, {"source": 1}, {"source": 2},
                {"source": 3}, {"source": 4}, {"source": 5},
                {"source": 6}, {"source": 7}, {"source": 8}
            ],
            "nodes": [{"extras": {"customObj": {"index": 0}}}],
            "materials": [{
                "pbrMetallicRoughness": {"baseColorTexture": {"index": 0}},
                "extensions": {
                    "KHR_materials_sheen": {"sheenColorTexture": {"index": 1}},
                    "KHR_materials_pbrSpecularGlossiness": {
                        "diffuseTexture": {"index": 2},
                        "specularGlossinessTexture": {"index": 3}
                    },
                    "KHR_materials_clearcoat": {"clearcoatNormalTexture": {"index": 4}},
                    "MOZ_lightmap": {"index": 7, "texCoord": 1, "intensity": 1.0}
                },
                "extras": {
                    "xr": {
                        "lightMaps": [{"index": 5}],
                        "lightMapMoods": {"dusk": {"index": 6}},
                        "aoMap": {"index": 8}
                    }
                }
            }]
        });
        assert_eq!(
            classify_gltf_image_roles(&role_gltf),
            vec![
                TextureRole::Color,
                TextureRole::Color,
                TextureRole::Color,
                TextureRole::DataSrgb,
                TextureRole::Normal,
                TextureRole::DataSrgb,
                TextureRole::DataSrgb,
                TextureRole::DataSrgb,
                TextureRole::Data,
            ]
        );

        // P0-3 & P1-5: pre-existing KHR_texture_basisu fallback & unreferenced image are preserved
        let elec_gltf = serde_json::json!({
            "images": [{"uri": "e.png"}],
            "textures": [{"source": 0}],
            "materials": [{"extras": {"xr": {"lightMapElectric": {"index": 0}}}}]
        });
        assert_eq!(classify_gltf_image_roles(&elec_gltf), vec![TextureRole::DataSrgb]);
        // untouched and do not clobber authored extension or emit unused extensionsRequired.
        let mut big_rgba = vec![0u8; 32 * 32 * 4];
        for (i, px) in big_rgba.chunks_exact_mut(4).enumerate() {
            px[0] = (i * 37) as u8;
            px[1] = (i * 73) as u8;
            px[2] = (i * 19) as u8;
            px[3] = 255;
        }
        let png = crate::kernels::encode_png_rgba_level(32, 32, &big_rgba, 1).unwrap();
        let ktx_stub = vec![0xABu8; 96];
        let mut bin = Vec::new();
        let o0 = bin.len();
        bin.extend_from_slice(&png);
        while bin.len() % 4 != 0 {
            bin.push(0);
        }
        let o1 = bin.len();
        bin.extend_from_slice(&ktx_stub);
        let o2 = bin.len();
        bin.extend_from_slice(&png);
        while bin.len() % 4 != 0 {
            bin.push(0);
        }
        let gltf_fb = json!({
            "asset": {"version": "2.0"},
            "extensionsUsed": ["KHR_texture_basisu"],
            "buffers": [{"byteLength": bin.len()}],
            "bufferViews": [
                {"buffer": 0, "byteOffset": o0, "byteLength": png.len()},
                {"buffer": 0, "byteOffset": o1, "byteLength": ktx_stub.len()},
                {"buffer": 0, "byteOffset": o2, "byteLength": png.len()}
            ],
            "images": [
                {"mimeType": "image/png", "bufferView": 0},
                {"mimeType": "image/ktx2", "bufferView": 1},
                {"mimeType": "image/png", "bufferView": 2}
            ],
            "textures": [
                {"source": 0, "extensions": {"KHR_texture_basisu": {"source": 1}}}
            ],
            "materials": [{"pbrMetallicRoughness": {"baseColorTexture": {"index": 0}}}]
        });
        let glb_fb = build_glb(&gltf_fb, &bin).unwrap();
        let (out_ktx, st_ktx) = reencode_glb_textures_with(
            &glb_fb,
            TextureCompressOptions { format: TextureFormat::Ktx2, quality: 85 },
            |_, _, _, _, _, _, _| Ok(Some(vec![1u8; 16])),
        )
        .unwrap();
        assert_eq!(st_ktx.converted, 0);
        let (jk, _) = parse_glb(&out_ktx).unwrap();
        assert_eq!(jk["textures"][0]["extensions"]["KHR_texture_basisu"]["source"], 1);
        assert_eq!(jk["textures"][0]["source"], 0);
        assert!(jk.get("extensionsRequired").is_none());

        // P0-1: bufferView with BOTH `buffer: 0` raw fallback and `EXT_meshopt_compression` on
        // buffer 0 preserves BOTH slices intact after repacking an image in buffer 0.
        let raw_payload = b"RAW_FALLBACK_012".to_vec();
        let mo_payload = b"MESHOPT_COMP_345".to_vec();
        let mut bin_mo = Vec::new();
        let mo_img_o = 0usize;
        bin_mo.extend_from_slice(&png);
        while bin_mo.len() % 4 != 0 {
            bin_mo.push(0);
        }
        let mo_raw_o = bin_mo.len();
        bin_mo.extend_from_slice(&raw_payload);
        let mo_cmp_o = bin_mo.len();
        bin_mo.extend_from_slice(&mo_payload);
        let gltf_mo = json!({
            "asset": {"version": "2.0"},
            "buffers": [{"byteLength": bin_mo.len()}],
            "bufferViews": [
                {"buffer": 0, "byteOffset": mo_img_o, "byteLength": png.len()},
                {
                    "buffer": 0,
                    "byteOffset": mo_raw_o,
                    "byteLength": raw_payload.len(),
                    "extensions": {
                        "EXT_meshopt_compression": {
                            "buffer": 0,
                            "byteOffset": mo_cmp_o,
                            "byteLength": mo_payload.len(),
                            "byteStride": 4,
                            "count": 4,
                            "mode": "ATTRIBUTES"
                        }
                    }
                }
            ],
            "images": [{"mimeType": "image/png", "bufferView": 0}],
            "textures": [{"source": 0}],
            "materials": [{"pbrMetallicRoughness": {"baseColorTexture": {"index": 0}}}]
        });
        let glb_mo = build_glb(&gltf_mo, &bin_mo).unwrap();
        let (out_mo, st_mo) = reencode_glb_textures_with(
            &glb_mo,
            TextureCompressOptions { format: TextureFormat::Webp, quality: 85 },
            |_, _, _, _, _, _, _| Ok(Some(b"RIFF\x04\x00\x00\x00WEBP".to_vec())),
        )
        .unwrap();
        assert_eq!(st_mo.converted, 1);
        let (jmo, bmo) = parse_glb(&out_mo).unwrap();
        let nr = jmo["bufferViews"][1]["byteOffset"].as_u64().unwrap() as usize;
        let nm = jmo["bufferViews"][1]["extensions"]["EXT_meshopt_compression"]["byteOffset"]
            .as_u64()
            .unwrap() as usize;
        assert_eq!(&bmo[nr..nr + raw_payload.len()], raw_payload.as_slice());
        assert_eq!(&bmo[nm..nm + mo_payload.len()], mo_payload.as_slice());

        // P1-10: non-compacted overlapping bufferView does not bloat GLB.
        let gltf_ov = json!({
            "asset": {"version": "2.0"},
            "buffers": [{"byteLength": png.len()}],
            "bufferViews": [
                {"buffer": 0, "byteOffset": 0, "byteLength": png.len()},
                {"buffer": 0, "byteOffset": 4, "byteLength": 8}
            ],
            "images": [{"mimeType": "image/png", "bufferView": 0}],
            "textures": [{"source": 0}],
            "materials": [{"pbrMetallicRoughness": {"baseColorTexture": {"index": 0}}}]
        });
        let glb_ov = build_glb(&gltf_ov, &png).unwrap();
        let (out_ov, st_ov) = reencode_glb_textures_with(
            &glb_ov,
            TextureCompressOptions { format: TextureFormat::Webp, quality: 85 },
            |_, _, _, _, _, _, _| Ok(Some(b"RIFF\x04\x00\x00\x00WEBP".to_vec())),
        )
        .unwrap();
        assert_eq!(st_ov.converted, 0);
        assert_eq!(out_ov.len(), glb_ov.len());

        // P2-4: JPEG odd dimensions & extreme solid colors at q=1 and q=100.
        for (w, h) in [(1u32, 1u32), (1, 17), (15, 17), (17, 1)] {
            for (rgb, q) in [([0u8, 0, 0], 100u8), ([255, 255, 255], 1), ([255, 0, 255], 100)] {
                let mut px = Vec::with_capacity((w * h * 4) as usize);
                for _ in 0..(w * h) {
                    px.extend_from_slice(&[rgb[0], rgb[1], rgb[2], 255]);
                }
                let jpg = encode_jpeg_rgba_420(w, h, &px, q).unwrap();
                let dec = crate::reference::decode_jpeg(&jpg).unwrap();
                assert_eq!((dec.width, dec.height), (w, h));
            }
        }
        // P1-1: lossless WebP with alpha==0 preserves exact RGB when `magick` is present.
        let alpha0_rgba = vec![11u8, 50, 128, 0, 200, 100, 25, 255, 7, 8, 9, 0, 42, 43, 44, 128];
        let alpha0_png = crate::kernels::encode_png_rgba_level(2, 2, &alpha0_rgba, 1).unwrap();
        if let Ok(Some(wp)) = encode_webp_subprocess(&alpha0_png, 85, true, true) {
            let td = create_private_temp_dir("webp_verify").unwrap();
            write_new_file(&td.0.join("t.webp"), &wp).unwrap();
            if let Ok(st) = std::process::Command::new("magick")
                .current_dir(&td.0)
                .args(["webp:t.webp", "png32:t.png"])
                .output()
            {
                if st.status.success() {
                    let dec_png = std::fs::read(td.0.join("t.png")).unwrap();
                    let (dw, dh, drgba) = crate::kernels::decode_png_rgba(&dec_png).unwrap();
                    assert_eq!((dw, dh), (2, 2));
                    assert_eq!(
                        drgba, alpha0_rgba,
                        "lossless WebP must preserve RGB under alpha==0"
                    );
                }
            }
        }
    }
}
