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

//! Built-in pure-Rust GLB quantization (`KHR_mesh_quantization`) and meshopt compression
//! (`EXT_meshopt_compression`) post-processor and decompressor.

use crate::meshopt;
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, HashMap, HashSet};

const GLB_MAGIC: u32 = 0x46546C67; // "glTF"
const GLB_VERSION: u32 = 2;
const CHUNK_TYPE_JSON: u32 = 0x4E4F534A; // "JSON"
const CHUNK_TYPE_BIN: u32 = 0x004E4942; // "BIN\0"

/// GLB export compression mode.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum GlbCompression {
    /// Emit standard float32 uncompressed glTF 2.0 GLB (default).
    #[default]
    None,
    /// Quantize mesh attributes (`KHR_mesh_quantization`) and narrow indices to `u16` where safe.
    Quantize,
    /// Quantize mesh attributes + apply `EXT_meshopt_compression` (vertex v0 + octahedral normals
    /// + triangle index v1).
    Meshopt,
}

pub(crate) fn parse_glb_chunks(glb: &[u8]) -> Result<(Value, Vec<u8>), String> {
    if glb.len() < 20 {
        return Err("GLB buffer too short (< 20 bytes)".to_string());
    }
    let magic = u32::from_le_bytes([glb[0], glb[1], glb[2], glb[3]]);
    if magic != GLB_MAGIC {
        return Err("Invalid GLB magic header (expected 'glTF')".to_string());
    }
    let version = u32::from_le_bytes([glb[4], glb[5], glb[6], glb[7]]);
    if version != GLB_VERSION {
        return Err(format!("Unsupported GLB version {} (expected 2)", version));
    }
    let json_len = u32::from_le_bytes([glb[12], glb[13], glb[14], glb[15]]) as usize;
    let json_type = u32::from_le_bytes([glb[16], glb[17], glb[18], glb[19]]);
    if json_type != CHUNK_TYPE_JSON {
        return Err("GLB chunk 0 is not a JSON chunk".to_string());
    }
    let json_end = 20usize
        .checked_add(json_len)
        .filter(|&end| end <= glb.len())
        .ok_or_else(|| "GLB JSON chunk length out of bounds".to_string())?;

    let gltf: Value = serde_json::from_slice(&glb[20..json_end])
        .map_err(|e| format!("Invalid GLB JSON chunk: {}", e))?;

    let mut bin = Vec::new();
    if json_end + 8 <= glb.len() {
        let bin_len = u32::from_le_bytes([
            glb[json_end],
            glb[json_end + 1],
            glb[json_end + 2],
            glb[json_end + 3],
        ]) as usize;
        let bin_type = u32::from_le_bytes([
            glb[json_end + 4],
            glb[json_end + 5],
            glb[json_end + 6],
            glb[json_end + 7],
        ]);
        if bin_type == CHUNK_TYPE_BIN {
            let bin_start = json_end + 8;
            let bin_end = bin_start.saturating_add(bin_len).min(glb.len());
            bin.extend_from_slice(&glb[bin_start..bin_end]);
        }
    }
    Ok((gltf, bin))
}

pub(crate) fn assemble_glb(gltf: &Value, bin: &[u8]) -> Result<Vec<u8>, String> {
    let mut json_bytes =
        serde_json::to_vec(gltf).map_err(|e| format!("Failed to serialize GLB JSON: {}", e))?;
    while !json_bytes.len().is_multiple_of(4) {
        json_bytes.push(0x20);
    }
    let mut bin_padded_len = bin.len();
    while !bin_padded_len.is_multiple_of(4) {
        bin_padded_len += 1;
    }
    let has_bin = bin_padded_len > 0;
    let total_len = 12 + 8 + json_bytes.len() + if has_bin { 8 + bin_padded_len } else { 0 };
    if total_len > u32::MAX as usize {
        return Err("GLB output exceeds 4 GiB container limit".to_string());
    }
    let mut out = Vec::with_capacity(total_len);
    out.extend_from_slice(&GLB_MAGIC.to_le_bytes());
    out.extend_from_slice(&GLB_VERSION.to_le_bytes());
    out.extend_from_slice(&(total_len as u32).to_le_bytes());
    out.extend_from_slice(&(json_bytes.len() as u32).to_le_bytes());
    out.extend_from_slice(&CHUNK_TYPE_JSON.to_le_bytes());
    out.extend_from_slice(&json_bytes);
    if has_bin {
        out.extend_from_slice(&(bin_padded_len as u32).to_le_bytes());
        out.extend_from_slice(&CHUNK_TYPE_BIN.to_le_bytes());
        out.extend_from_slice(bin);
        out.resize(total_len, 0);
    }
    Ok(out)
}

fn type_components(ty: &str) -> Option<usize> {
    match ty {
        "SCALAR" => Some(1),
        "VEC2" => Some(2),
        "VEC3" => Some(3),
        "VEC4" | "MAT2" => Some(4),
        "MAT3" => Some(9),
        "MAT4" => Some(16),
        _ => None,
    }
}

fn comp_byte_size(comp_type: u64) -> Option<usize> {
    match comp_type {
        5120 | 5121 => Some(1),
        5122 | 5123 => Some(2),
        5125 | 5126 => Some(4),
        _ => None,
    }
}

pub(crate) fn read_accessor_f32(
    acc: &Value,
    bvs: &[Value],
    bin: &[u8],
    expected_comps: usize,
) -> Option<Vec<f32>> {
    if acc.get("sparse").is_some() {
        return None;
    }
    let ty = acc.get("type")?.as_str()?;
    let comps = type_components(ty)?;
    if comps != expected_comps {
        return None;
    }
    let comp_type = acc.get("componentType")?.as_u64()?;
    let csize = comp_byte_size(comp_type)?;
    let normalized = acc.get("normalized").and_then(Value::as_bool).unwrap_or(false);
    let count = usize::try_from(acc.get("count")?.as_u64()?).ok()?;
    let bv_idx = usize::try_from(acc.get("bufferView")?.as_u64()?).ok()?;
    let bv = bvs.get(bv_idx)?;
    if bv.get("buffer").and_then(Value::as_u64).unwrap_or(0) != 0
        || bv.get("extensions").and_then(Value::as_object).is_some_and(|m| !m.is_empty())
    {
        return None;
    }
    let bv_off = usize::try_from(bv.get("byteOffset").and_then(Value::as_u64).unwrap_or(0)).ok()?;
    let bv_len = usize::try_from(bv.get("byteLength")?.as_u64()?).ok()?;
    let bv_end = bv_off.checked_add(bv_len)?;
    if bv_end > bin.len() {
        return None;
    }
    let acc_off =
        usize::try_from(acc.get("byteOffset").and_then(Value::as_u64).unwrap_or(0)).ok()?;
    let elem_bytes = comps.checked_mul(csize)?;
    let stride = bv
        .get("byteStride")
        .and_then(Value::as_u64)
        .and_then(|v| usize::try_from(v).ok())
        .unwrap_or(elem_bytes);
    if stride < elem_bytes {
        return None;
    }
    let start = bv_off.checked_add(acc_off)?;
    if count > 0 {
        let last = (count - 1).checked_mul(stride)?.checked_add(start)?.checked_add(elem_bytes)?;
        if last > bv_end {
            return None;
        }
    }
    let mut out = Vec::with_capacity(count.checked_mul(comps)?);
    for i in 0..count {
        let base = start + i * stride;
        for c in 0..comps {
            let o = base + c * csize;
            let v = match comp_type {
                5120 => {
                    let x = bin[o] as i8 as f32;
                    if normalized {
                        (x / 127.0).max(-1.0)
                    } else {
                        x
                    }
                }
                5121 => {
                    let x = bin[o] as f32;
                    if normalized {
                        x / 255.0
                    } else {
                        x
                    }
                }
                5122 => {
                    let x = i16::from_le_bytes([bin[o], bin[o + 1]]) as f32;
                    if normalized {
                        (x / 32767.0).max(-1.0)
                    } else {
                        x
                    }
                }
                5123 => {
                    let x = u16::from_le_bytes([bin[o], bin[o + 1]]) as f32;
                    if normalized {
                        x / 65535.0
                    } else {
                        x
                    }
                }
                5126 => f32::from_le_bytes([bin[o], bin[o + 1], bin[o + 2], bin[o + 3]]),
                _ => return None,
            };
            out.push(v);
        }
    }
    Some(out)
}

pub(crate) fn read_accessor_u32(acc: &Value, bvs: &[Value], bin: &[u8]) -> Option<Vec<u32>> {
    if acc.get("sparse").is_some()
        || acc.get("type").and_then(Value::as_str) != Some("SCALAR")
        || acc.get("normalized").and_then(Value::as_bool) == Some(true)
    {
        return None;
    }
    let comp_type = acc.get("componentType")?.as_u64()?;
    let csize = match comp_type {
        5121 => 1usize,
        5123 => 2usize,
        5125 => 4usize,
        _ => return None,
    };
    let count = usize::try_from(acc.get("count")?.as_u64()?).ok()?;
    let bv_idx = usize::try_from(acc.get("bufferView")?.as_u64()?).ok()?;
    let bv = bvs.get(bv_idx)?;
    if bv.get("buffer").and_then(Value::as_u64).unwrap_or(0) != 0
        || bv.get("byteStride").is_some()
        || bv.get("extensions").and_then(Value::as_object).is_some_and(|m| !m.is_empty())
    {
        return None;
    }
    let bv_off = usize::try_from(bv.get("byteOffset").and_then(Value::as_u64).unwrap_or(0)).ok()?;
    let bv_len = usize::try_from(bv.get("byteLength")?.as_u64()?).ok()?;
    let bv_end = bv_off.checked_add(bv_len)?;
    if bv_end > bin.len() {
        return None;
    }
    let acc_off =
        usize::try_from(acc.get("byteOffset").and_then(Value::as_u64).unwrap_or(0)).ok()?;
    let start = bv_off.checked_add(acc_off)?;
    let end = start.checked_add(count.checked_mul(csize)?)?;
    if end > bv_end {
        return None;
    }
    let mut out = Vec::with_capacity(count);
    for i in 0..count {
        let o = start + i * csize;
        let v = match comp_type {
            5121 => {
                let raw = bin[o];
                if raw == u8::MAX {
                    return None;
                }
                raw as u32
            }
            5123 => {
                let raw = u16::from_le_bytes([bin[o], bin[o + 1]]);
                if raw == u16::MAX {
                    return None;
                }
                raw as u32
            }
            5125 => {
                let raw = u32::from_le_bytes([bin[o], bin[o + 1], bin[o + 2], bin[o + 3]]);
                if raw == u32::MAX {
                    return None;
                }
                raw
            }
            _ => unreachable!(),
        };
        out.push(v);
    }
    Some(out)
}

pub(crate) fn push_aligned(buf: &mut Vec<u8>, data: &[u8]) -> usize {
    while !buf.len().is_multiple_of(4) {
        buf.push(0);
    }
    let off = buf.len();
    buf.extend_from_slice(data);
    off
}

fn ensure_extension(gltf: &mut Value, list_key: &str, ext_name: &str) {
    let Some(obj) = gltf.as_object_mut() else {
        return;
    };
    let arr = obj.entry(list_key.to_string()).or_insert_with(|| Value::Array(Vec::new()));
    if let Some(a) = arr.as_array_mut() {
        if !a.iter().any(|v| v.as_str() == Some(ext_name)) {
            a.push(Value::String(ext_name.to_string()));
        }
    }
}

pub(crate) fn remove_extension(gltf: &mut Value, list_key: &str, ext_name: &str) {
    let Some(obj) = gltf.as_object_mut() else {
        return;
    };
    let remove_key = if let Some(a) = obj.get_mut(list_key).and_then(Value::as_array_mut) {
        a.retain(|v| v.as_str() != Some(ext_name));
        a.is_empty()
    } else {
        false
    };
    if remove_key {
        obj.remove(list_key);
    }
}

pub(crate) fn has_meshopt_buffer_views(gltf: &Value) -> bool {
    gltf.get("bufferViews").and_then(Value::as_array).is_some_and(|bvs| {
        bvs.iter().any(|bv| {
            bv.get("extensions").and_then(Value::as_object).is_some_and(|e| {
                e.get("EXT_meshopt_compression").is_some_and(Value::is_object)
                    || e.get("KHR_meshopt_compression").is_some_and(Value::is_object)
            })
        })
    })
}

pub(crate) fn is_meshopt_fallback_buffer(buf: &Value) -> bool {
    buf.get("uri").is_none()
        && buf.get("extensions").and_then(Value::as_object).is_some_and(|e| {
            ["EXT_meshopt_compression", "KHR_meshopt_compression"].iter().any(|k| {
                e.get(*k).and_then(|m| m.get("fallback")).and_then(Value::as_bool) == Some(true)
            })
        })
}

fn parse_image_data_uri(uri: &str) -> Option<(&'static str, &str)> {
    if !uri.get(..5)?.eq_ignore_ascii_case("data:") {
        return None;
    }
    let (meta, b64) = uri[5..].split_once(',')?;
    let mut parts = meta.split(';');
    let raw_mime = parts.next()?.trim();
    // Per RFC 2397, `;base64` must be the final media-type parameter immediately before `,`.
    if !parts.next_back().is_some_and(|p| p.trim().eq_ignore_ascii_case("base64")) {
        return None;
    }
    let mime = match raw_mime.to_ascii_lowercase().as_str() {
        "image/png" => "image/png",
        "image/jpeg" | "image/jpg" => "image/jpeg",
        "image/webp" => "image/webp",
        "image/ktx2" => "image/ktx2",
        _ => return None,
    };
    Some((mime, b64))
}

/// Recompresses suboptimal/opaque RGBA8 PNGs (stripping opaque RGBA8 to RGB8/Gray8 with adaptive
/// 5-filter DEFLATE via [`crate::kernels::optimize_png_level`]) and moves base64 `data:image/*`
/// URI images into the BIN chunk as 4-byte-aligned `bufferView` images (~25% smaller than base64),
/// matching the layout `sceneToGLB` emits on every platform. Handles both `images[*].uri` and
/// `bufferView` PNGs, including GLBs carrying `EXT_meshopt_compression` / `KHR_meshopt_compression`
/// fallback buffers (`buffers[1..]`).
///
/// Returns the input bytes untouched when nothing changes or the GLB layout can't be repacked
/// safely (non-fallback extra buffers, `buffers[0].uri`, fallback `buffers[0]`, unknown
/// `bufferView.extensions`, or overlapping bufferViews).
pub fn recompress_glb_png_uris(glb: Vec<u8>) -> Vec<u8> {
    match repack_glb_png_images_with_stats(&glb, crate::kernels::TEXTURE_PNG_LEVEL) {
        Some((out, _, _, _, _)) => out,
        None => glb,
    }
}

/// Optimizes embedded PNG images (both `bufferView` and `data:` URI) at DEFLATE `level` and moves
/// `data:image/*` URIs into 4-byte-aligned BIN `bufferViews`, preserving any
/// `EXT_meshopt_compression` / `KHR_meshopt_compression` streams and fallback buffers verbatim.
///
/// Returns `Some((new_glb, converted, kept_png, bytes_before, bytes_after))` when at least one
/// image was migrated from a data URI or bufferView PNG optimization strictly shrinks the GLB,
/// or `None` when unchanged, non-shrinking, or not safely repackable.
pub(crate) fn repack_glb_png_images_with_stats(
    glb: &[u8],
    level: u8,
) -> Option<(Vec<u8>, usize, usize, usize, usize)> {
    let (mut gltf, bin) = parse_glb_chunks(glb).ok()?;
    let (new_bin, converted, kept, bytes_before, bytes_after, had_uri_migrations) =
        repack_glb_images(&mut gltf, &bin, level)?;
    let out = assemble_glb(&gltf, &new_bin).ok()?;
    if !had_uri_migrations && out.len() >= glb.len() {
        return None;
    }
    Some((out, converted, kept, bytes_before, bytes_after))
}

/// Rewrites `gltf` / `bin` in place: optimizes PNG bufferViews and URIs at `level` and appends URI
/// images as 4-byte-aligned bufferViews. Returns `(new_bin, converted, kept, bytes_before,
/// bytes_after, had_uri_migrations)`, or `None` when unchanged or not safely repackable.
fn repack_glb_images(
    gltf: &mut Value,
    bin: &[u8],
    level: u8,
) -> Option<(Vec<u8>, usize, usize, usize, usize, bool)> {
    let images = gltf.get("images").and_then(Value::as_array)?.clone();
    if images.is_empty() {
        return None;
    }
    let bufs = match gltf.get("buffers") {
        None => None,
        Some(v) => Some(v.as_array()?),
    };
    if let Some(bufs) = bufs {
        if let Some(b0) = bufs.first() {
            if !b0.is_object() || b0.get("uri").is_some() || is_meshopt_fallback_buffer(b0) {
                return None;
            }
        }
        if bufs.iter().skip(1).any(|b| !is_meshopt_fallback_buffer(b)) {
            return None;
        }
    }
    let num_bufs = bufs.map_or(0, Vec::len);
    let views = match gltf.get("bufferViews") {
        None => Vec::new(),
        Some(v) => v.as_array()?.clone(),
    };

    // Collect every buffer-0 byte slice (both raw bufferViews and EXT/KHR_meshopt_compression
    // compressed streams) and verify they are all in-bounds and pairwise disjoint before repacking.
    #[derive(Clone, Copy)]
    enum Buf0Slice {
        Raw,
        Meshopt(&'static str),
    }
    let opt_usize = |v: Option<&Value>, def: usize| -> Option<usize> {
        match v {
            None => Some(def),
            Some(x) => usize::try_from(x.as_u64()?).ok(),
        }
    };
    let req_usize = |v: Option<&Value>| -> Option<usize> { usize::try_from(v?.as_u64()?).ok() };
    let mut slices: Vec<(Buf0Slice, usize, usize, usize)> = Vec::with_capacity(views.len());
    let mut bv_has_ext: HashSet<usize> = HashSet::new();
    for (i, v) in views.iter().enumerate() {
        let mut has_meshopt = false;
        if let Some(ext_val) = v.get("extensions") {
            let em = ext_val.as_object()?;
            if !em.is_empty() {
                bv_has_ext.insert(i);
            }
            if em.keys().any(|k| k != "EXT_meshopt_compression" && k != "KHR_meshopt_compression") {
                return None;
            }
            for ext_key in ["EXT_meshopt_compression", "KHR_meshopt_compression"] {
                if let Some(m_val) = em.get(ext_key) {
                    let m = m_val.as_object()?;
                    has_meshopt = true;
                    let mb = m.get("buffer").and_then(Value::as_u64)?;
                    if mb != 0 {
                        return None;
                    }
                    let mo = opt_usize(m.get("byteOffset"), 0)?;
                    let ml = req_usize(m.get("byteLength"))?;
                    if mo.checked_add(ml)? > bin.len() {
                        return None;
                    }
                    slices.push((Buf0Slice::Meshopt(ext_key), i, mo, ml));
                }
            }
        }
        let bi = opt_usize(v.get("buffer"), 0)?;
        let off = opt_usize(v.get("byteOffset"), 0)?;
        let len = req_usize(v.get("byteLength"))?;
        if bi == 0 {
            if off.checked_add(len)? > bin.len() {
                return None;
            }
            slices.push((Buf0Slice::Raw, i, off, len));
        } else if !has_meshopt || bi >= num_bufs {
            return None;
        }
    }
    slices.sort_by_key(|s| (s.2, s.3));
    let mut end = 0usize;
    for &(_, _, off, len) in &slices {
        if off < end {
            return None;
        }
        end = off + len;
    }

    let is_png_mime = |img: &Value| {
        img.get("mimeType")
            .and_then(Value::as_str)
            .is_some_and(|m| m.eq_ignore_ascii_case("image/png"))
    };
    let mut replaced: HashMap<usize, Vec<u8>> = HashMap::new();
    // Unique URI payloads (mime, bytes) and (image index, payload index) assignments.
    let mut payloads: Vec<(String, Vec<u8>)> = Vec::new();
    let mut assigned: Vec<(usize, usize)> = Vec::new();
    let mut uri_cache: HashMap<String, usize> = HashMap::new();
    // Never mutate a bufferView referenced by accessors, extensions, extras, GPU targets/strides,
    // non-zero buffers, or non-PNG images.
    let mut non_png_bvs: HashSet<usize> = bv_has_ext;
    for (i, v) in views.iter().enumerate() {
        if v.get("buffer").and_then(Value::as_u64).unwrap_or(0) != 0
            || v.get("byteStride").is_some()
            || v.get("target").is_some()
        {
            non_png_bvs.insert(i);
        }
    }
    if let Some(root_map) = gltf.as_object() {
        for (k, v) in root_map {
            if k != "images" && k != "bufferViews" {
                collect_extra_buffer_views(v, &mut non_png_bvs);
            }
        }
    }
    for img in images.iter() {
        if let Some(ext) = img.get("extensions") {
            collect_extra_buffer_views(ext, &mut non_png_bvs);
        }
        if let Some(extras) = img.get("extras") {
            collect_extra_buffer_views(extras, &mut non_png_bvs);
        }
        if !is_png_mime(img) {
            if let Some(bvi) =
                img.get("bufferView").and_then(Value::as_u64).and_then(|n| usize::try_from(n).ok())
            {
                non_png_bvs.insert(bvi);
            }
        }
    }

    let mut seen_png_bvs: HashSet<usize> = HashSet::new();
    let mut converted = 0usize;
    let mut kept = 0usize;
    let mut bytes_before = 0usize;
    let mut bytes_after = 0usize;
    let mut counted_bvs: HashSet<usize> = HashSet::new();
    let mut counted_payloads: HashSet<usize> = HashSet::new();
    for (ii, img) in images.iter().enumerate() {
        if let Some(uri) = img.get("uri").and_then(Value::as_str) {
            let Some((mime, b64)) = parse_image_data_uri(uri) else { continue };
            let pi = if let Some(&prev) = uri_cache.get(uri) {
                prev
            } else {
                let Some(mut bytes) = crate::kernels::decode_base64_str(
                    b64,
                    crate::constants::active_limits().max_heap_bytes,
                ) else {
                    continue;
                };
                if bytes.is_empty() {
                    continue;
                }
                if mime == "image/png" {
                    if let Some(packed) = crate::kernels::optimize_png_level(&bytes, level) {
                        bytes = packed;
                    }
                }
                let idx = payloads.len();
                uri_cache.insert(uri.to_string(), idx);
                payloads.push((mime.to_string(), bytes));
                idx
            };
            assigned.push((ii, pi));
            converted += 1;
            bytes_before = bytes_before.saturating_add(uri.len());
            if counted_payloads.insert(pi) {
                bytes_after = bytes_after.saturating_add(payloads[pi].1.len());
            }
        } else if is_png_mime(img) {
            let Some(bvi) =
                img.get("bufferView").and_then(Value::as_u64).and_then(|n| usize::try_from(n).ok())
            else {
                continue;
            };
            let Some(v) = views.get(bvi) else { continue };
            let (off, len) = (opt_usize(v.get("byteOffset"), 0)?, req_usize(v.get("byteLength"))?);
            if !non_png_bvs.contains(&bvi) && seen_png_bvs.insert(bvi) {
                if let Some(packed) =
                    crate::kernels::optimize_png_level(&bin[off..off + len], level)
                {
                    replaced.insert(bvi, packed);
                }
            }
            let first_count = counted_bvs.insert(bvi);
            if first_count {
                bytes_before = bytes_before.saturating_add(len);
            }
            if let Some(packed) = replaced.get(&bvi) {
                converted += 1;
                if first_count {
                    bytes_after = bytes_after.saturating_add(packed.len());
                }
            } else {
                kept += 1;
                if first_count {
                    bytes_after = bytes_after.saturating_add(len);
                }
            }
        }
    }
    if replaced.is_empty() && assigned.is_empty() {
        return None;
    }

    let mut new_views = views.clone();
    let mut new_bin: Vec<u8> = Vec::with_capacity(bin.len());
    for (kind, i, off, len) in slices {
        match kind {
            Buf0Slice::Meshopt(ext_key) => {
                let new_off = push_aligned(&mut new_bin, &bin[off..off + len]);
                if let Some(m) = new_views[i]
                    .get_mut("extensions")
                    .and_then(|e| e.get_mut(ext_key))
                    .and_then(Value::as_object_mut)
                {
                    if new_off != 0 || m.contains_key("byteOffset") {
                        m.insert("byteOffset".to_string(), json!(new_off));
                    }
                }
            }
            Buf0Slice::Raw => {
                let data: &[u8] =
                    replaced.get(&i).map(Vec::as_slice).unwrap_or(&bin[off..off + len]);
                let new_off = push_aligned(&mut new_bin, data);
                if let Some(obj) = new_views[i].as_object_mut() {
                    if new_off != 0 || obj.contains_key("byteOffset") {
                        obj.insert("byteOffset".to_string(), json!(new_off));
                    }
                    obj.insert("byteLength".to_string(), json!(data.len()));
                }
            }
        }
    }
    let had_uri_migrations = !assigned.is_empty();
    let mut payload_bv = Vec::with_capacity(payloads.len());
    for (_, bytes) in &payloads {
        let new_off = push_aligned(&mut new_bin, bytes);
        new_views.push(json!({"buffer": 0, "byteOffset": new_off, "byteLength": bytes.len()}));
        payload_bv.push(new_views.len() - 1);
    }
    let mut out_images = images;
    for &(ii, pi) in &assigned {
        if let Some(obj) = out_images[ii].as_object_mut() {
            obj.remove("uri");
            obj.insert("bufferView".to_string(), json!(payload_bv[pi]));
            obj.insert("mimeType".to_string(), json!(payloads[pi].0));
        }
    }
    while !new_bin.len().is_multiple_of(4) {
        new_bin.push(0);
    }
    let obj = gltf.as_object_mut()?;
    obj.insert("images".to_string(), Value::Array(out_images));
    obj.insert("bufferViews".to_string(), Value::Array(new_views));
    // Preserve any existing buffers[0] metadata and buffers[1..] meshopt fallback buffers.
    if let Some(bufs_mut) = obj.get_mut("buffers").and_then(Value::as_array_mut) {
        if let Some(b0) = bufs_mut.first_mut().and_then(Value::as_object_mut) {
            b0.insert("byteLength".to_string(), json!(new_bin.len()));
        } else {
            bufs_mut.push(json!({ "byteLength": new_bin.len() }));
        }
    } else {
        obj.insert("buffers".to_string(), json!([{ "byteLength": new_bin.len() }]));
    }
    Some((new_bin, converted, kept, bytes_before, bytes_after, had_uri_migrations))
}

/// Decompresses all `EXT_meshopt_compression` / `KHR_meshopt_compression` bufferViews in a GLB
/// into a standard single-buffer GLB (preserving any `KHR_mesh_quantization` accessors).
/// Returns the input unchanged if no meshopt bufferViews are present.
pub fn decompress_meshopt_glb(glb: &[u8]) -> Result<Vec<u8>, String> {
    let (mut gltf, bin) = parse_glb_chunks(glb)?;
    if !has_meshopt_buffer_views(&gltf) {
        return Ok(glb.to_vec());
    }
    let old_bvs = gltf.get("bufferViews").and_then(Value::as_array).cloned().unwrap_or_default();
    let max_total_bytes =
        crate::constants::active_limits().max_heap_bytes.max(meshopt::MAX_MESHOPT_BUFFER_BYTES);
    let mut total_decoded_bytes = 0usize;
    let mut new_bin = Vec::new();
    let mut new_bvs = Vec::with_capacity(old_bvs.len());

    for (idx, bv) in old_bvs.iter().enumerate() {
        let ext = bv.get("extensions").and_then(|e| {
            e.get("EXT_meshopt_compression").or_else(|| e.get("KHR_meshopt_compression"))
        });
        if let Some(m) = ext {
            let buf_idx = m.get("buffer").and_then(Value::as_u64).ok_or_else(|| {
                format!("EXT_meshopt_compression: missing/invalid buffer on bufferView[{}]", idx)
            })?;
            if buf_idx != 0 {
                return Err(format!(
                    "EXT_meshopt_compression: unsupported buffer index {} on bufferView[{}]",
                    buf_idx, idx
                ));
            }
            let off = match m.get("byteOffset") {
                None => 0usize,
                Some(v) => v.as_u64().and_then(|n| usize::try_from(n).ok()).ok_or_else(|| {
                    format!("EXT_meshopt_compression: invalid byteOffset on bufferView[{}]", idx)
                })?,
            };
            let len = m
                .get("byteLength")
                .and_then(Value::as_u64)
                .and_then(|n| usize::try_from(n).ok())
                .ok_or_else(|| {
                    format!(
                        "EXT_meshopt_compression: missing/invalid byteLength on bufferView[{}]",
                        idx
                    )
                })?;
            let count = m
                .get("count")
                .and_then(Value::as_u64)
                .and_then(|n| usize::try_from(n).ok())
                .ok_or_else(|| {
                    format!("EXT_meshopt_compression: missing/invalid count on bufferView[{}]", idx)
                })?;
            let stride = m
                .get("byteStride")
                .and_then(Value::as_u64)
                .and_then(|n| usize::try_from(n).ok())
                .ok_or_else(|| {
                    format!(
                        "EXT_meshopt_compression: missing/invalid byteStride on bufferView[{}]",
                        idx
                    )
                })?;
            let mode = m.get("mode").and_then(Value::as_str).ok_or_else(|| {
                format!("EXT_meshopt_compression: missing/invalid mode on bufferView[{}]", idx)
            })?;
            let filter = match m.get("filter") {
                None => "NONE",
                Some(v) => v.as_str().ok_or_else(|| {
                    format!("EXT_meshopt_compression: invalid filter on bufferView[{}]", idx)
                })?,
            };
            let decoded_len = count.checked_mul(stride).ok_or_else(|| {
                "SecurityError: EXT_meshopt_compression size overflow".to_string()
            })?;
            total_decoded_bytes = total_decoded_bytes
                .checked_add(decoded_len)
                .filter(|&n| n <= max_total_bytes)
                .ok_or_else(|| {
                    format!(
                        "SecurityError: cumulative EXT_meshopt_compression decoded bytes exceed limit ({})",
                        max_total_bytes
                    )
                })?;
            let end = off.checked_add(len).filter(|&e| e <= bin.len()).ok_or_else(|| {
                format!("EXT_meshopt_compression: bufferView[{}] slice out of bounds", idx)
            })?;
            let decoded = meshopt::decode_buffer(&bin[off..end], count, stride, mode, filter)?;
            let new_off = push_aligned(&mut new_bin, &decoded);
            let mut nbv = bv.clone();
            if let Some(obj) = nbv.as_object_mut() {
                obj.insert("buffer".to_string(), json!(0));
                obj.insert("byteOffset".to_string(), json!(new_off));
                obj.insert("byteLength".to_string(), json!(decoded.len()));
                if let Some(exts) = obj.get_mut("extensions").and_then(Value::as_object_mut) {
                    exts.remove("EXT_meshopt_compression");
                    exts.remove("KHR_meshopt_compression");
                    if exts.is_empty() {
                        obj.remove("extensions");
                    }
                }
            }
            new_bvs.push(nbv);
        } else {
            let buf_idx = bv.get("buffer").and_then(Value::as_u64).unwrap_or(0);
            if buf_idx != 0 {
                return Err(format!(
                    "Unsupported non-zero buffer index {} on uncompressed bufferView[{}]",
                    buf_idx, idx
                ));
            }
            let off = usize::try_from(bv.get("byteOffset").and_then(Value::as_u64).unwrap_or(0))
                .map_err(|_| "Invalid bufferView byteOffset".to_string())?;
            let len = usize::try_from(bv.get("byteLength").and_then(Value::as_u64).unwrap_or(0))
                .map_err(|_| "Invalid bufferView byteLength".to_string())?;
            let end = off
                .checked_add(len)
                .filter(|&e| e <= bin.len())
                .ok_or_else(|| format!("bufferView[{}] out of bounds", idx))?;
            let new_off = push_aligned(&mut new_bin, &bin[off..end]);
            let mut nbv = bv.clone();
            if let Some(obj) = nbv.as_object_mut() {
                obj.insert("buffer".to_string(), json!(0));
                obj.insert("byteOffset".to_string(), json!(new_off));
                obj.insert("byteLength".to_string(), json!(len));
            }
            new_bvs.push(nbv);
        }
    }

    if let Some(obj) = gltf.as_object_mut() {
        obj.insert("bufferViews".to_string(), Value::Array(new_bvs));
        if new_bin.is_empty() {
            obj.remove("buffers");
        } else {
            obj.insert("buffers".to_string(), json!([{ "byteLength": new_bin.len() }]));
        }
    }
    remove_extension(&mut gltf, "extensionsUsed", "EXT_meshopt_compression");
    remove_extension(&mut gltf, "extensionsUsed", "KHR_meshopt_compression");
    remove_extension(&mut gltf, "extensionsRequired", "EXT_meshopt_compression");
    remove_extension(&mut gltf, "extensionsRequired", "KHR_meshopt_compression");

    assemble_glb(&gltf, &new_bin)
}

fn rotate_vec3_by_quat(v: [f32; 3], q: [f32; 4]) -> [f32; 3] {
    let qlen = (q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]).sqrt();
    let (qx, qy, qz, qw) = if qlen > 1e-8 && qlen.is_finite() {
        (q[0] / qlen, q[1] / qlen, q[2] / qlen, q[3] / qlen)
    } else {
        (0.0, 0.0, 0.0, 1.0)
    };
    let tx = 2.0 * (qy * v[2] - qz * v[1]);
    let ty = 2.0 * (qz * v[0] - qx * v[2]);
    let tz = 2.0 * (qx * v[1] - qy * v[0]);
    [
        v[0] + qw * tx + (qy * tz - qz * ty),
        v[1] + qw * ty + (qz * tx - qx * tz),
        v[2] + qw * tz + (qx * ty - qy * tx),
    ]
}

/// Collects literal `/nodes/<idx>/...` targets from `KHR_interactivity` / `KHR_animation_pointer`
/// and sets `*has_template = true` if any `/nodes/{...}` dynamic pointer template is present.
fn collect_pointer_nodes(val: &Value, out: &mut HashSet<usize>, has_template: &mut bool) {
    match val {
        Value::String(s) => {
            if let Some(rest) = s.strip_prefix("/nodes/") {
                if let Some(idx_str) = rest.split('/').next() {
                    if let Ok(idx) = idx_str.parse::<usize>() {
                        out.insert(idx);
                    } else if idx_str.contains('{') || idx_str.contains('}') {
                        *has_template = true;
                    }
                }
            }
        }
        Value::Array(arr) => {
            for v in arr {
                collect_pointer_nodes(v, out, has_template);
            }
        }
        Value::Object(map) => {
            for v in map.values() {
                collect_pointer_nodes(v, out, has_template);
            }
        }
        _ => {}
    }
}

/// Recursively collects all `"bufferView": <u64>` and `"bufferViews": [<u64>, ...]` references
/// anywhere in `val` (excluding top-level `"accessors"` and `"bufferViews"` which are handled
/// explicitly).
pub(crate) fn collect_extra_buffer_views(val: &Value, out: &mut HashSet<usize>) {
    match val {
        Value::Array(arr) => {
            for v in arr {
                collect_extra_buffer_views(v, out);
            }
        }
        Value::Object(map) => {
            for (k, v) in map {
                if k == "bufferView" {
                    if let Some(idx) = v.as_u64().and_then(|n| usize::try_from(n).ok()) {
                        out.insert(idx);
                    }
                } else if k == "bufferViews" {
                    if let Some(arr) = v.as_array() {
                        for item in arr {
                            if let Some(idx) = item.as_u64().and_then(|n| usize::try_from(n).ok()) {
                                out.insert(idx);
                            } else {
                                collect_extra_buffer_views(item, out);
                            }
                        }
                    }
                } else {
                    collect_extra_buffer_views(v, out);
                }
            }
        }
        _ => {}
    }
}

/// Recursively remaps all `"bufferView": <u64>` and `"bufferViews": [<u64>, ...]` references in
/// `val` according to `remap`.
pub(crate) fn remap_extra_buffer_views(val: &mut Value, remap: &HashMap<usize, usize>) {
    match val {
        Value::Array(arr) => {
            for v in arr.iter_mut() {
                remap_extra_buffer_views(v, remap);
            }
        }
        Value::Object(map) => {
            for (k, v) in map.iter_mut() {
                if k == "bufferView" {
                    if let Some(old_bvi) = v.as_u64().and_then(|x| usize::try_from(x).ok()) {
                        if let Some(&ni) = remap.get(&old_bvi) {
                            *v = json!(ni);
                        }
                    }
                } else if k == "bufferViews" {
                    if let Some(arr) = v.as_array_mut() {
                        for item in arr.iter_mut() {
                            if let Some(old_bvi) =
                                item.as_u64().and_then(|x| usize::try_from(x).ok())
                            {
                                if let Some(&ni) = remap.get(&old_bvi) {
                                    *item = json!(ni);
                                }
                            } else {
                                remap_extra_buffer_views(item, remap);
                            }
                        }
                    }
                } else {
                    remap_extra_buffer_views(v, remap);
                }
            }
        }
        _ => {}
    }
}

/// Recursively collects `"accessor": <u64>` and `"accessors": [<u64>, ...]` referenced inside
/// any `"extensions"` object so custom extensions' accessors are never mutated or re-strided.
pub(crate) fn collect_extension_accessors(val: &Value, in_ext: bool, out: &mut HashSet<usize>) {
    match val {
        Value::Array(arr) => {
            for v in arr {
                collect_extension_accessors(v, in_ext, out);
            }
        }
        Value::Object(map) => {
            for (k, v) in map {
                if in_ext && k == "accessor" {
                    if let Some(idx) = v.as_u64().and_then(|n| usize::try_from(n).ok()) {
                        out.insert(idx);
                    }
                } else if in_ext && k == "accessors" {
                    if let Some(arr) = v.as_array() {
                        for item in arr {
                            if let Some(idx) = item.as_u64().and_then(|n| usize::try_from(n).ok()) {
                                out.insert(idx);
                            }
                        }
                    }
                } else {
                    collect_extension_accessors(v, in_ext || k == "extensions", out);
                }
            }
        }
        _ => {}
    }
}

/// Default decoded byte cap per pooled `bufferView` (keeps mobile scratch buffers bounded).
const DEFAULT_MAX_POOLED_BV_BYTES: usize = 2 * 1024 * 1024;
/// Minimum element count for a pooled stream to emit an `EXT_meshopt_compression` block.
const TINY_MESHOPT_MIN_COUNT: usize = 16;
/// Approximate JSON overhead (bytes) of one `EXT_meshopt_compression` bufferView entry.
const MESHOPT_EXT_JSON_OVERHEAD: usize = 180;
/// glTF 2.0 `bufferView.byteStride` maximum (must be a multiple of 4 in `4..=252`).
const MAX_GLTF_BYTE_STRIDE: usize = 252;

/// Computes a collision-free format tag for raw pooled vertex attributes (`bit 5` separates
/// generic tags `0x20..=0x3f` / `0xa0..=0xbf` from canonical tags `0..=6`).
fn raw_attr_format_tag(comp_type: u64, comps: usize, normalized: bool) -> u8 {
    let ct_code = (comp_type.saturating_sub(5120) & 0x07) as u8;
    let norm_bit = if normalized { 0x80 } else { 0 };
    norm_bit | 0x20 | (ct_code << 2) | ((comps as u8 - 1) & 3)
}

/// Copies a non-sparse scalar/vector vertex attribute accessor into a tightly 4-byte-padded
/// byte buffer (`stride` in `4..=252`, multiple of 4 and component byte size) for pooling.
fn read_accessor_raw_padded(
    acc: &Value,
    bvs: &[Value],
    bin: &[u8],
) -> Option<(Vec<u8>, usize, u8)> {
    if acc.get("sparse").is_some() {
        return None;
    }
    let ty = acc.get("type")?.as_str()?;
    let comps = match ty {
        "SCALAR" => 1usize,
        "VEC2" => 2,
        "VEC3" => 3,
        "VEC4" => 4,
        _ => return None,
    };
    let comp_type = acc.get("componentType")?.as_u64()?;
    let csize = comp_byte_size(comp_type)?;
    let count = usize::try_from(acc.get("count")?.as_u64()?).ok()?;
    if count == 0 {
        return None;
    }
    let bv_idx = usize::try_from(acc.get("bufferView")?.as_u64()?).ok()?;
    let bv = bvs.get(bv_idx)?;
    if bv.get("buffer").and_then(Value::as_u64).unwrap_or(0) != 0
        || bv.get("extensions").and_then(Value::as_object).is_some_and(|m| !m.is_empty())
    {
        return None;
    }
    let bv_off = usize::try_from(bv.get("byteOffset").and_then(Value::as_u64).unwrap_or(0)).ok()?;
    let bv_len = usize::try_from(bv.get("byteLength")?.as_u64()?).ok()?;
    let bv_end = bv_off.checked_add(bv_len)?;
    if bv_end > bin.len() {
        return None;
    }
    let acc_off =
        usize::try_from(acc.get("byteOffset").and_then(Value::as_u64).unwrap_or(0)).ok()?;
    let elem_bytes = comps.checked_mul(csize)?;
    let src_stride = bv
        .get("byteStride")
        .and_then(Value::as_u64)
        .and_then(|v| usize::try_from(v).ok())
        .unwrap_or(elem_bytes);
    if src_stride < elem_bytes {
        return None;
    }
    let dst_stride = (elem_bytes + 3) & !3;
    if dst_stride == 0 || dst_stride > MAX_GLTF_BYTE_STRIDE || !dst_stride.is_multiple_of(csize) {
        return None;
    }
    let start = bv_off.checked_add(acc_off)?;
    let last = (count - 1).checked_mul(src_stride)?.checked_add(start)?.checked_add(elem_bytes)?;
    if last > bv_end {
        return None;
    }
    let mut raw = vec![0u8; count.checked_mul(dst_stride)?];
    for i in 0..count {
        let so = start + i * src_stride;
        let doff = i * dst_stride;
        raw[doff..doff + elem_bytes].copy_from_slice(&bin[so..so + elem_bytes]);
    }
    let normalized = acc.get("normalized").and_then(Value::as_bool) == Some(true);
    Some((raw, dst_stride, raw_attr_format_tag(comp_type, comps, normalized)))
}

struct PendingBv {
    raw: Vec<u8>,
    /// Optional pre-filtered bytes for meshopt (e.g., OCTAHEDRAL normals).
    meshopt_pre_filtered: Option<Vec<u8>>,
    byte_stride: Option<usize>,
    target: Option<u64>,
    count: usize,
    meshopt_mode: Option<&'static str>,
    meshopt_filter: Option<&'static str>,
    /// Required byteStride for `EXT_meshopt_compression` even when `bufferView.byteStride`
    /// is omitted (glTF forbids `bufferView.byteStride` on index buffers).
    meshopt_stride: usize,
    /// Keeps semantically/format-compatible streams grouped together for cleaner delta coding
    /// (e.g., int16 `POSITION` separate from f32 `TEXCOORD` even though both have stride 8).
    format_tag: u8,
}

fn is_transform_invariant_xr_walkthrough_entry(key: &str, val: &Value) -> bool {
    if val.is_null() {
        return true;
    }
    match key {
        "collidable" | "walkable" | "noCollide" => val.is_boolean(),
        "navigable" => {
            val.is_boolean()
                || val.is_string()
                || val.as_object().is_some_and(|m| {
                    m.iter().all(|(nk, nv)| {
                        nv.is_null() || (nk == "mode" && (nv.is_boolean() || nv.is_string()))
                    })
                })
        }
        _ => false,
    }
}

/// Returns `true` when `node.extras.xr` contains any entry that may depend on unquantized local
/// node origin, pivot, or scale (and must therefore opt out of `KHR_mesh_quantization` `POSITION`
/// TRS rewriting).
///
/// Static, transform-invariant metadata keys — including all keys promoted onto `Batch_*` nodes by
/// `mesh_batch::build_batch_node_extras` (`layer`, `navigable`, `collidable`, `boundsIgnore`,
/// `walkable`, `noCollide`, and nested `walkthrough`) — are safe to quantize because Web, Rust,
/// iOS, and Android runtimes uniformly de-normalize quantized accessors and apply node TRS. Any
/// unrecognized key or unexpected value shape fails closed (`true`).
fn has_transform_sensitive_xr_extras(node: &Value) -> bool {
    let Some(xr) = node.get("extras").and_then(|e| e.get("xr")) else {
        return false;
    };
    if xr.is_null() {
        return false;
    }
    let Some(map) = xr.as_object() else {
        return true;
    };
    map.iter().any(|(k, v)| {
        if v.is_null() {
            return false;
        }
        match k.as_str() {
            "layer" => !v.is_string(),
            "boundsIgnore" | "noOcclusion" => !v.is_boolean(),
            "schemaVersion" => !v.is_number() && !v.is_string(),
            "walkthrough" => !v.as_object().is_some_and(|sub| {
                sub.iter().all(|(sk, sv)| is_transform_invariant_xr_walkthrough_entry(sk, sv))
            }),
            _ => !is_transform_invariant_xr_walkthrough_entry(k, v),
        }
    })
}

/// Applies built-in `KHR_mesh_quantization` and/or `EXT_meshopt_compression` (plus opaque PNG
/// RGB8/Gray8 optimization and same-stride `bufferView` stream pooling) to a `.glb`.
pub fn compress_glb(glb: &[u8], mode: GlbCompression) -> Result<Vec<u8>, String> {
    if mode == GlbCompression::None {
        return Ok(glb.to_vec());
    }
    compress_glb_with_pool_limit(glb, mode, DEFAULT_MAX_POOLED_BV_BYTES)
}

/// Pools compatible uncompressed mesh `bufferViews` (same `(target, byteStride)`) on a `.glb`
/// without quantizing or enabling `EXT_meshopt_compression`, using standard `accessor.byteOffset`.
pub fn pool_glb_buffer_views(glb: &[u8]) -> Result<Vec<u8>, String> {
    compress_glb_with_pool_limit(glb, GlbCompression::None, DEFAULT_MAX_POOLED_BV_BYTES)
}

fn compress_glb_with_pool_limit(
    glb: &[u8],
    mode: GlbCompression,
    max_pool_bytes: usize,
) -> Result<Vec<u8>, String> {
    let max_pool_bytes = max_pool_bytes.max(16);
    let do_quantize = mode != GlbCompression::None;
    let do_meshopt = mode == GlbCompression::Meshopt;

    // Parse once. In pure uncompressed pooling mode (`!do_quantize`), leave GLBs containing
    // existing meshopt streams, multiple buffers, or external buffer URIs untouched so we never
    // silently decompress pre-compressed assets (e.g. from `--asset-dir`) or drop extra buffers.
    let (mut gltf, bin) = {
        let (g, b) = parse_glb_chunks(glb)?;
        let has_mopt = has_meshopt_buffer_views(&g);
        let multi_or_ext_buf = g.get("buffers").and_then(Value::as_array).is_some_and(|bufs| {
            bufs.len() > 1
                || bufs
                    .first()
                    .is_some_and(|buf| buf.get("uri").is_some() || is_meshopt_fallback_buffer(buf))
        });
        if !do_quantize {
            if has_mopt || multi_or_ext_buf {
                return Ok(glb.to_vec());
            }
            (g, b)
        } else if has_mopt {
            let decoded = decompress_meshopt_glb(glb)?;
            parse_glb_chunks(&decoded)?
        } else {
            (g, b)
        }
    };
    let old_bvs = gltf.get("bufferViews").and_then(Value::as_array).cloned().unwrap_or_default();
    let old_accs = gltf.get("accessors").and_then(Value::as_array).cloned().unwrap_or_default();
    fn png_data_uri_b64(uri: &str) -> Option<&str> {
        let (mime, b64) = parse_image_data_uri(uri)?;
        (mime == "image/png").then_some(b64)
    }
    let has_png_images = gltf.get("images").and_then(Value::as_array).is_some_and(|imgs| {
        imgs.iter().any(|im| {
            im.get("mimeType")
                .and_then(Value::as_str)
                .is_some_and(|m| m.eq_ignore_ascii_case("image/png"))
                || im
                    .get("uri")
                    .and_then(Value::as_str)
                    .is_some_and(|u| png_data_uri_b64(u).is_some())
        })
    });
    if (old_accs.is_empty() || old_bvs.is_empty()) && (!do_quantize || !has_png_images) {
        return Ok(glb.to_vec());
    }

    // 1. Optimize PNG data URIs in `images[*].uri` at level 9 (RGB8/Gray8 + adaptive filter).
    if do_quantize {
        if let Some(images) = gltf.get_mut("images").and_then(Value::as_array_mut) {
            let max_bytes = crate::constants::active_limits().max_heap_bytes;
            for img in images.iter_mut() {
                if let Some(uri) = img.get("uri").and_then(Value::as_str) {
                    if let Some(b64) = png_data_uri_b64(uri) {
                        if let Some(packed) = crate::kernels::decode_base64_str(b64, max_bytes)
                            .and_then(|raw| crate::kernels::optimize_png_level(&raw, 9))
                        {
                            let new_uri = format!(
                                "data:image/png;base64,{}",
                                crate::kernels::encode_base64(&packed)
                            );
                            if new_uri.len() < uri.len() {
                                img["uri"] = Value::String(new_uri);
                            }
                        }
                    }
                }
            }
        }
    }

    // 2. Identify nodes that must NOT have their TRS altered by POSITION quantization.
    let mut unsafe_nodes: HashSet<usize> = HashSet::new();
    let mut has_template_node_pointer = false;
    if let Some(anims) = gltf.get("animations").and_then(Value::as_array) {
        for anim in anims {
            if let Some(channels) = anim.get("channels").and_then(Value::as_array) {
                for ch in channels {
                    if let Some(target) = ch.get("target") {
                        if let Some(n) = target.get("node").and_then(Value::as_u64) {
                            unsafe_nodes.insert(n as usize);
                        }
                        if let Some(ap) =
                            target.get("extensions").and_then(|e| e.get("KHR_animation_pointer"))
                        {
                            collect_pointer_nodes(
                                ap,
                                &mut unsafe_nodes,
                                &mut has_template_node_pointer,
                            );
                        }
                    }
                }
            }
        }
    }
    if let Some(khr) = gltf.get("extensions").and_then(|e| e.get("KHR_interactivity")) {
        collect_pointer_nodes(khr, &mut unsafe_nodes, &mut has_template_node_pointer);
    }
    if let Some(skins) = gltf.get("skins").and_then(Value::as_array) {
        for skin in skins {
            if let Some(s) = skin.get("skeleton").and_then(Value::as_u64) {
                unsafe_nodes.insert(s as usize);
            }
            if let Some(joints) = skin.get("joints").and_then(Value::as_array) {
                for j in joints {
                    if let Some(ji) = j.as_u64() {
                        unsafe_nodes.insert(ji as usize);
                    }
                }
            }
        }
    }

    let nodes_snapshot = gltf.get("nodes").and_then(Value::as_array).cloned().unwrap_or_default();
    let mut unsafe_meshes: HashSet<usize> = HashSet::new();
    let mut mesh_referencing_nodes: HashMap<usize, Vec<usize>> = HashMap::new();
    for (ni, node) in nodes_snapshot.iter().enumerate() {
        let Some(mi) = node.get("mesh").and_then(Value::as_u64).map(|v| v as usize) else {
            continue;
        };
        mesh_referencing_nodes.entry(mi).or_default().push(ni);
        let has_children =
            node.get("children").and_then(Value::as_array).is_some_and(|c| !c.is_empty());
        let has_matrix = node.get("matrix").is_some();
        let has_skin = node.get("skin").is_some();
        let has_camera = node.get("camera").is_some();
        let has_node_extensions =
            node.get("extensions").and_then(Value::as_object).is_some_and(|m| !m.is_empty());
        let has_xr_extras = has_transform_sensitive_xr_extras(node);
        if has_template_node_pointer
            || unsafe_nodes.contains(&ni)
            || has_children
            || has_matrix
            || has_skin
            || has_camera
            || has_node_extensions
            || has_xr_extras
        {
            unsafe_meshes.insert(mi);
        }
    }

    // Track accessor usage across mesh primitives & check POSITION accessor sharing across meshes.
    let meshes_snapshot = gltf.get("meshes").and_then(Value::as_array).cloned().unwrap_or_default();
    let mut pos_acc_meshes: HashMap<usize, HashSet<usize>> = HashMap::new();
    let mut mesh_attr_accessors: HashMap<usize, (String, Option<u64>)> = HashMap::new();
    let mut mesh_index_accessors: HashMap<usize, bool /* is_triangles */> = HashMap::new();
    let mut acc_multi_role: HashSet<usize> = HashSet::new();
    let mut non_mesh_accessors: HashSet<usize> = HashSet::new();

    for (mi, mesh) in meshes_snapshot.iter().enumerate() {
        let Some(prims) = mesh.get("primitives").and_then(Value::as_array) else {
            continue;
        };
        if !mesh_referencing_nodes.contains_key(&mi) {
            unsafe_meshes.insert(mi);
        }
        for prim in prims {
            let prim_mode = prim.get("mode").and_then(Value::as_u64).unwrap_or(4);
            let is_tris = prim_mode == 4;
            let has_targets =
                prim.get("targets").and_then(Value::as_array).is_some_and(|t| !t.is_empty());
            let has_draco =
                prim.get("extensions").and_then(|e| e.get("KHR_draco_mesh_compression")).is_some();
            if has_targets || !is_tris || has_draco {
                unsafe_meshes.insert(mi);
            }
            if has_draco {
                if let Some(attrs) = prim.get("attributes").and_then(Value::as_object) {
                    for v in attrs.values() {
                        if let Some(ai) = v.as_u64().and_then(|n| usize::try_from(n).ok()) {
                            non_mesh_accessors.insert(ai);
                        }
                    }
                }
                if let Some(ii) = prim
                    .get("indices")
                    .and_then(Value::as_u64)
                    .and_then(|n| usize::try_from(n).ok())
                {
                    non_mesh_accessors.insert(ii);
                }
            }
            if let Some(targets) = prim.get("targets").and_then(Value::as_array) {
                for tgt in targets {
                    if let Some(tmap) = tgt.as_object() {
                        for v in tmap.values() {
                            if let Some(ai) = v.as_u64() {
                                non_mesh_accessors.insert(ai as usize);
                            }
                        }
                    }
                }
            }
            if let Some(attrs) = prim.get("attributes").and_then(Value::as_object) {
                if attrs.contains_key("JOINTS_0") || attrs.contains_key("WEIGHTS_0") {
                    unsafe_meshes.insert(mi);
                }
                for (sem, val) in attrs {
                    let Some(ai) = val.as_u64().map(|v| v as usize) else {
                        continue;
                    };
                    if mesh_index_accessors.contains_key(&ai) {
                        acc_multi_role.insert(ai);
                    }
                    if sem == "POSITION" {
                        pos_acc_meshes.entry(ai).or_default().insert(mi);
                    }
                    if let Some((prev_sem, _)) = mesh_attr_accessors.get(&ai) {
                        if prev_sem != sem {
                            acc_multi_role.insert(ai);
                        }
                    } else {
                        mesh_attr_accessors.insert(ai, (sem.clone(), Some(34962)));
                    }
                }
            }
            if let Some(ii) = prim.get("indices").and_then(Value::as_u64).map(|v| v as usize) {
                if mesh_attr_accessors.contains_key(&ii) {
                    acc_multi_role.insert(ii);
                }
                let entry = mesh_index_accessors.entry(ii).or_insert(is_tris);
                *entry = *entry && is_tris;
            }
        }
    }

    // Mark any accessor also used by animations, skins, or instancing as untouchable.
    if let Some(anims) = gltf.get("animations").and_then(Value::as_array) {
        for anim in anims {
            if let Some(samplers) = anim.get("samplers").and_then(Value::as_array) {
                for s in samplers {
                    if let Some(i) = s.get("input").and_then(Value::as_u64) {
                        non_mesh_accessors.insert(i as usize);
                    }
                    if let Some(o) = s.get("output").and_then(Value::as_u64) {
                        non_mesh_accessors.insert(o as usize);
                    }
                }
            }
        }
    }
    if let Some(skins) = gltf.get("skins").and_then(Value::as_array) {
        for skin in skins {
            if let Some(i) = skin.get("inverseBindMatrices").and_then(Value::as_u64) {
                non_mesh_accessors.insert(i as usize);
            }
        }
    }
    for node in &nodes_snapshot {
        if let Some(inst) = node
            .get("extensions")
            .and_then(|e| e.get("EXT_mesh_gpu_instancing"))
            .and_then(|e| e.get("attributes"))
            .and_then(Value::as_object)
        {
            for v in inst.values() {
                if let Some(ai) = v.as_u64() {
                    non_mesh_accessors.insert(ai as usize);
                }
            }
        }
    }

    // Protect any accessor referenced inside custom `"extensions"` blocks.
    collect_extension_accessors(&gltf, false, &mut non_mesh_accessors);

    // If a POSITION accessor is shared by >1 mesh or also non-mesh, skip POSITION quantization
    // for all meshes referencing it.
    for (ai, mset) in &pos_acc_meshes {
        if mset.len() > 1 || non_mesh_accessors.contains(ai) || acc_multi_role.contains(ai) {
            for &mi in mset {
                unsafe_meshes.insert(mi);
            }
        }
    }

    // 3. Compute per-mesh uniform (center, scale) for safe meshes' POSITION quantization.
    let mut mesh_pos_quant: HashMap<usize, ([f32; 3], f32)> = HashMap::new();
    if do_quantize {
        for (mi, mesh) in meshes_snapshot.iter().enumerate() {
            if unsafe_meshes.contains(&mi) {
                continue;
            }
            let Some(prims) = mesh.get("primitives").and_then(Value::as_array) else {
                continue;
            };
            let mut pmin = [f32::INFINITY; 3];
            let mut pmax = [f32::NEG_INFINITY; 3];
            let mut all_valid = !prims.is_empty();
            for prim in prims {
                let Some(ai) = prim
                    .get("attributes")
                    .and_then(|a| a.get("POSITION"))
                    .and_then(Value::as_u64)
                    .map(|v| v as usize)
                else {
                    all_valid = false;
                    break;
                };
                let Some(acc) = old_accs.get(ai) else {
                    all_valid = false;
                    break;
                };
                if acc.get("componentType").and_then(Value::as_u64) != Some(5126) {
                    all_valid = false;
                    break;
                }
                let Some(vals) = read_accessor_f32(acc, &old_bvs, &bin, 3) else {
                    all_valid = false;
                    break;
                };
                if vals.is_empty() || vals.iter().any(|v| !v.is_finite()) {
                    all_valid = false;
                    break;
                }
                for chunk in vals.chunks_exact(3) {
                    for axis in 0..3 {
                        pmin[axis] = pmin[axis].min(chunk[axis]);
                        pmax[axis] = pmax[axis].max(chunk[axis]);
                    }
                }
            }
            if !all_valid || !pmin[0].is_finite() {
                continue;
            }
            let hx = 0.5 * (pmax[0] - pmin[0]);
            let hy = 0.5 * (pmax[1] - pmin[1]);
            let hz = 0.5 * (pmax[2] - pmin[2]);
            let center = [pmin[0] + hx, pmin[1] + hy, pmin[2] + hz];
            let scale = hx.max(hy).max(hz);
            if scale > 1e-6 && scale.is_finite() && center.iter().all(|c| c.is_finite()) {
                mesh_pos_quant.insert(mi, (center, scale));
            }
        }
    }

    // Map POSITION accessor -> (center, scale) for safe meshes.
    let mut pos_acc_transform: HashMap<usize, ([f32; 3], f32)> = HashMap::new();
    for (&mi, &xform) in &mesh_pos_quant {
        if let Some(prims) = meshes_snapshot[mi].get("primitives").and_then(Value::as_array) {
            for prim in prims {
                if let Some(ai) = prim
                    .get("attributes")
                    .and_then(|a| a.get("POSITION"))
                    .and_then(Value::as_u64)
                    .map(|v| v as usize)
                {
                    pos_acc_transform.insert(ai, xform);
                }
            }
        }
    }

    // 4. Re-encode mesh accessors (quantized + prepared for optional meshopt).
    let mut new_accs = old_accs.clone();
    let mut replaced_accessors: HashMap<usize, PendingBv> = HashMap::new();
    let mut used_quantization = false;

    for (ai, acc) in old_accs.iter().enumerate() {
        if non_mesh_accessors.contains(&ai)
            || acc_multi_role.contains(&ai)
            || acc.get("sparse").is_some()
        {
            continue;
        }
        let count = acc.get("count").and_then(Value::as_u64).unwrap_or(0) as usize;
        if count == 0 {
            continue;
        }

        // Index accessor
        if let Some(&is_tris) = mesh_index_accessors.get(&ai) {
            if let Some(indices) = read_accessor_u32(acc, &old_bvs, &bin) {
                let orig_ct = acc.get("componentType").and_then(Value::as_u64).unwrap_or(5125);
                let (comp_type, stride, raw) = if !do_quantize {
                    match orig_ct {
                        5121 => (5121u64, 1usize, indices.iter().map(|&v| v as u8).collect()),
                        5123 => {
                            let mut buf = Vec::with_capacity(indices.len() * 2);
                            for &v in &indices {
                                buf.extend_from_slice(&(v as u16).to_le_bytes());
                            }
                            (5123u64, 2usize, buf)
                        }
                        _ => {
                            let mut buf = Vec::with_capacity(indices.len() * 4);
                            for &v in &indices {
                                buf.extend_from_slice(&v.to_le_bytes());
                            }
                            (5125u64, 4usize, buf)
                        }
                    }
                } else {
                    let max_idx = indices.iter().copied().max().unwrap_or(0);
                    if max_idx <= 65534 {
                        let mut buf = Vec::with_capacity(indices.len() * 2);
                        for &v in &indices {
                            buf.extend_from_slice(&(v as u16).to_le_bytes());
                        }
                        (5123u64, 2usize, buf)
                    } else {
                        let mut buf = Vec::with_capacity(indices.len() * 4);
                        for &v in &indices {
                            buf.extend_from_slice(&v.to_le_bytes());
                        }
                        (5125u64, 4usize, buf)
                    }
                };
                if do_quantize {
                    if let Some(obj) = new_accs[ai].as_object_mut() {
                        obj.insert("componentType".to_string(), json!(comp_type));
                        obj.remove("normalized");
                    }
                }
                let meshopt_mode = if do_meshopt && is_tris && count.is_multiple_of(3) {
                    Some("TRIANGLES")
                } else {
                    None
                };
                replaced_accessors.insert(
                    ai,
                    PendingBv {
                        raw,
                        meshopt_pre_filtered: None,
                        byte_stride: None, // glTF forbids byteStride on ELEMENT_ARRAY_BUFFER
                        target: Some(34963),
                        count,
                        meshopt_mode,
                        meshopt_filter: None,
                        meshopt_stride: stride,
                        format_tag: 0,
                    },
                );
            }
            continue;
        }

        // Attribute accessor
        let Some((sem, target)) = mesh_attr_accessors.get(&ai) else {
            continue;
        };

        if !do_quantize {
            if let Some((raw, dst_stride, tag)) = read_accessor_raw_padded(acc, &old_bvs, &bin) {
                replaced_accessors.insert(
                    ai,
                    PendingBv {
                        raw,
                        meshopt_pre_filtered: None,
                        byte_stride: Some(dst_stride),
                        target: *target,
                        count,
                        meshopt_mode: None,
                        meshopt_filter: None,
                        meshopt_stride: dst_stride,
                        format_tag: tag,
                    },
                );
            }
            continue;
        }

        if sem == "POSITION" {
            if let Some(&(center, scale)) = pos_acc_transform.get(&ai) {
                if let Some(vals) = read_accessor_f32(acc, &old_bvs, &bin, 3) {
                    let inv_scale = 1.0 / scale;
                    let mut raw = Vec::with_capacity(count * 8);
                    let mut qmin = [i16::MAX; 3];
                    let mut qmax = [i16::MIN; 3];
                    for chunk in vals.chunks_exact(3) {
                        for axis in 0..3 {
                            let norm = ((chunk[axis] - center[axis]) * inv_scale).clamp(-1.0, 1.0);
                            let q = (norm * 32767.0).round().clamp(-32767.0, 32767.0) as i16;
                            qmin[axis] = qmin[axis].min(q);
                            qmax[axis] = qmax[axis].max(q);
                            raw.extend_from_slice(&q.to_le_bytes());
                        }
                        raw.extend_from_slice(&[0, 0]); // 4-byte aligned stride = 8
                    }
                    if let Some(obj) = new_accs[ai].as_object_mut() {
                        obj.insert("byteOffset".to_string(), json!(0));
                        obj.insert("componentType".to_string(), json!(5122)); // SHORT
                        obj.insert("normalized".to_string(), json!(true));
                        obj.insert("min".to_string(), json!([qmin[0], qmin[1], qmin[2]]));
                        obj.insert("max".to_string(), json!([qmax[0], qmax[1], qmax[2]]));
                    }
                    used_quantization = true;
                    replaced_accessors.insert(
                        ai,
                        PendingBv {
                            raw,
                            meshopt_pre_filtered: None,
                            byte_stride: Some(8),
                            target: *target,
                            count,
                            meshopt_mode: do_meshopt.then_some("ATTRIBUTES"),
                            meshopt_filter: None,
                            meshopt_stride: 8,
                            format_tag: 1,
                        },
                    );
                    continue;
                }
            }
            // Fallback for unsafe or already-quantized POSITION: preserve componentType and
            // pool into shared same-stride bufferViews (with meshopt ATTRIBUTES in Meshopt mode).
            let comp_type = acc.get("componentType").and_then(Value::as_u64);
            if comp_type == Some(5126) {
                if let Some(vals) = read_accessor_f32(acc, &old_bvs, &bin, 3) {
                    let mut raw = Vec::with_capacity(count * 12);
                    for v in &vals {
                        raw.extend_from_slice(&v.to_le_bytes());
                    }
                    replaced_accessors.insert(
                        ai,
                        PendingBv {
                            raw,
                            meshopt_pre_filtered: None,
                            byte_stride: Some(12),
                            target: *target,
                            count,
                            meshopt_mode: do_meshopt.then_some("ATTRIBUTES"),
                            meshopt_filter: None,
                            meshopt_stride: 12,
                            format_tag: 2,
                        },
                    );
                }
            } else if matches!(comp_type, Some(5120..=5123)) {
                if let Some((raw, dst_stride, tag)) = read_accessor_raw_padded(acc, &old_bvs, &bin)
                {
                    used_quantization = true;
                    let fmt = if comp_type == Some(5122)
                        && acc.get("type").and_then(Value::as_str) == Some("VEC3")
                        && acc.get("normalized").and_then(Value::as_bool) == Some(true)
                        && dst_stride == 8
                    {
                        1
                    } else {
                        tag
                    };
                    replaced_accessors.insert(
                        ai,
                        PendingBv {
                            raw,
                            meshopt_pre_filtered: None,
                            byte_stride: Some(dst_stride),
                            target: *target,
                            count,
                            meshopt_mode: do_meshopt.then_some("ATTRIBUTES"),
                            meshopt_filter: None,
                            meshopt_stride: dst_stride,
                            format_tag: fmt,
                        },
                    );
                }
            }
            continue;
        }

        if sem == "NORMAL" && acc.get("componentType").and_then(Value::as_u64) == Some(5126) {
            if let Some(vals) = read_accessor_f32(acc, &old_bvs, &bin, 3) {
                let mut raw = Vec::with_capacity(count * 4);
                for chunk in vals.chunks_exact(3) {
                    let len =
                        (chunk[0] * chunk[0] + chunk[1] * chunk[1] + chunk[2] * chunk[2]).sqrt();
                    let (nx, ny, nz) = if len > 1e-8 && len.is_finite() {
                        (chunk[0] / len, chunk[1] / len, chunk[2] / len)
                    } else {
                        (0.0, 0.0, 1.0)
                    };
                    raw.push((nx.clamp(-1.0, 1.0) * 127.0).round().clamp(-127.0, 127.0) as i8 as u8);
                    raw.push((ny.clamp(-1.0, 1.0) * 127.0).round().clamp(-127.0, 127.0) as i8 as u8);
                    raw.push((nz.clamp(-1.0, 1.0) * 127.0).round().clamp(-127.0, 127.0) as i8 as u8);
                    raw.push(0u8);
                }
                if let Some(obj) = new_accs[ai].as_object_mut() {
                    obj.insert("byteOffset".to_string(), json!(0));
                    obj.insert("componentType".to_string(), json!(5120)); // BYTE
                    obj.insert("normalized".to_string(), json!(true));
                    obj.remove("min");
                    obj.remove("max");
                }
                used_quantization = true;
                let oct_pre = do_meshopt.then(|| meshopt::encode_octahedral_8(&vals));
                replaced_accessors.insert(
                    ai,
                    PendingBv {
                        raw,
                        meshopt_pre_filtered: oct_pre,
                        byte_stride: Some(4),
                        target: *target,
                        count,
                        meshopt_mode: do_meshopt.then_some("ATTRIBUTES"),
                        meshopt_filter: do_meshopt.then_some("OCTAHEDRAL"),
                        meshopt_stride: 4,
                        format_tag: 3,
                    },
                );
            }
            continue;
        }

        if (sem == "TEXCOORD_0" || sem == "TEXCOORD_1")
            && acc.get("componentType").and_then(Value::as_u64) == Some(5126)
        {
            if let Some(vals) = read_accessor_f32(acc, &old_bvs, &bin, 2) {
                let in_unit = vals.iter().all(|&v| v.is_finite() && (0.0..=1.0).contains(&v));
                if in_unit {
                    let mut raw = Vec::with_capacity(count * 4);
                    for &v in &vals {
                        let q = (v.clamp(0.0, 1.0) * 65535.0).round().clamp(0.0, 65535.0) as u16;
                        raw.extend_from_slice(&q.to_le_bytes());
                    }
                    if let Some(obj) = new_accs[ai].as_object_mut() {
                        obj.insert("byteOffset".to_string(), json!(0));
                        obj.insert("componentType".to_string(), json!(5123)); // UNSIGNED_SHORT
                        obj.insert("normalized".to_string(), json!(true));
                        obj.remove("min");
                        obj.remove("max");
                    }
                    replaced_accessors.insert(
                        ai,
                        PendingBv {
                            raw,
                            meshopt_pre_filtered: None,
                            byte_stride: Some(4),
                            target: *target,
                            count,
                            meshopt_mode: do_meshopt.then_some("ATTRIBUTES"),
                            meshopt_filter: None,
                            meshopt_stride: 4,
                            format_tag: 4,
                        },
                    );
                } else {
                    let mut raw = Vec::with_capacity(count * 8);
                    for &v in &vals {
                        raw.extend_from_slice(&v.to_le_bytes());
                    }
                    replaced_accessors.insert(
                        ai,
                        PendingBv {
                            raw,
                            meshopt_pre_filtered: None,
                            byte_stride: Some(8),
                            target: *target,
                            count,
                            meshopt_mode: do_meshopt.then_some("ATTRIBUTES"),
                            meshopt_filter: None,
                            meshopt_stride: 8,
                            format_tag: 5,
                        },
                    );
                }
            }
            continue;
        }

        if sem == "COLOR_0" && acc.get("componentType").and_then(Value::as_u64) == Some(5126) {
            let comps = acc.get("type").and_then(Value::as_str).and_then(type_components);
            if matches!(comps, Some(3) | Some(4)) {
                let c = comps.unwrap();
                if let Some(vals) = read_accessor_f32(acc, &old_bvs, &bin, c) {
                    if vals.iter().all(|&v| v.is_finite() && (0.0..=1.0).contains(&v)) {
                        let mut raw = Vec::with_capacity(count * 4);
                        for chunk in vals.chunks_exact(c) {
                            for &ch in chunk {
                                raw.push(
                                    (ch.clamp(0.0, 1.0) * 255.0).round().clamp(0.0, 255.0) as u8
                                );
                            }
                            if c == 3 {
                                raw.push(0u8); // pad VEC3 UBYTE to 4-byte stride
                            }
                        }
                        if let Some(obj) = new_accs[ai].as_object_mut() {
                            obj.insert("byteOffset".to_string(), json!(0));
                            obj.insert("componentType".to_string(), json!(5121)); // UNSIGNED_BYTE
                            obj.insert("normalized".to_string(), json!(true));
                            obj.remove("min");
                            obj.remove("max");
                        }
                        replaced_accessors.insert(
                            ai,
                            PendingBv {
                                raw,
                                meshopt_pre_filtered: None,
                                byte_stride: Some(4),
                                target: *target,
                                count,
                                meshopt_mode: do_meshopt.then_some("ATTRIBUTES"),
                                meshopt_filter: None,
                                meshopt_stride: 4,
                                format_tag: 6,
                            },
                        );
                        continue;
                    }
                }
            }
        }

        // Pool any remaining single-use mesh vertex attribute (e.g. already-quantized NORMAL/UV/
        // COLOR, TANGENT, JOINTS_0, WEIGHTS_0, TEXCOORD_2+) without altering its encoding.
        // Note: pre-quantized SNORM8 NORMALs intentionally omit OCTAHEDRAL re-filtering so
        // repeated compression passes remain bit-exact without double-quantization loss.
        if let Some((raw, dst_stride, tag)) = read_accessor_raw_padded(acc, &old_bvs, &bin) {
            let ct = acc.get("componentType").and_then(Value::as_u64);
            let ty = acc.get("type").and_then(Value::as_str);
            let norm = acc.get("normalized").and_then(Value::as_bool) == Some(true);
            let fmt = if sem.starts_with("TEXCOORD_")
                && ty == Some("VEC2")
                && ct == Some(5123)
                && norm
                && dst_stride == 4
            {
                4
            } else if sem.starts_with("TEXCOORD_")
                && ty == Some("VEC2")
                && ct == Some(5126)
                && !norm
                && dst_stride == 8
            {
                5
            } else if sem == "COLOR_0"
                && matches!(ty, Some("VEC3") | Some("VEC4"))
                && ct == Some(5121)
                && norm
                && dst_stride == 4
            {
                6
            } else {
                tag
            };
            replaced_accessors.insert(
                ai,
                PendingBv {
                    raw,
                    meshopt_pre_filtered: None,
                    byte_stride: Some(dst_stride),
                    target: *target,
                    count,
                    meshopt_mode: do_meshopt.then_some("ATTRIBUTES"),
                    meshopt_filter: None,
                    meshopt_stride: dst_stride,
                    format_tag: fmt,
                },
            );
        }
    }

    if !do_quantize && replaced_accessors.is_empty() {
        return Ok(glb.to_vec());
    }

    // 5. Apply node dequantization transforms for every mesh whose POSITION was quantized.
    if !mesh_pos_quant.is_empty() {
        if let Some(nodes) = gltf.get_mut("nodes").and_then(Value::as_array_mut) {
            for node in nodes.iter_mut() {
                let Some(mi) = node.get("mesh").and_then(Value::as_u64).map(|v| v as usize) else {
                    continue;
                };
                let Some(&(center, scale)) = mesh_pos_quant.get(&mi) else {
                    continue;
                };
                let t = node
                    .get("translation")
                    .and_then(Value::as_array)
                    .map(|a| {
                        [
                            a.first().and_then(Value::as_f64).unwrap_or(0.0) as f32,
                            a.get(1).and_then(Value::as_f64).unwrap_or(0.0) as f32,
                            a.get(2).and_then(Value::as_f64).unwrap_or(0.0) as f32,
                        ]
                    })
                    .unwrap_or([0.0, 0.0, 0.0]);
                let q = node
                    .get("rotation")
                    .and_then(Value::as_array)
                    .map(|a| {
                        [
                            a.first().and_then(Value::as_f64).unwrap_or(0.0) as f32,
                            a.get(1).and_then(Value::as_f64).unwrap_or(0.0) as f32,
                            a.get(2).and_then(Value::as_f64).unwrap_or(0.0) as f32,
                            a.get(3).and_then(Value::as_f64).unwrap_or(1.0) as f32,
                        ]
                    })
                    .unwrap_or([0.0, 0.0, 0.0, 1.0]);
                let sc = node
                    .get("scale")
                    .and_then(Value::as_array)
                    .map(|a| {
                        [
                            a.first().and_then(Value::as_f64).unwrap_or(1.0) as f32,
                            a.get(1).and_then(Value::as_f64).unwrap_or(1.0) as f32,
                            a.get(2).and_then(Value::as_f64).unwrap_or(1.0) as f32,
                        ]
                    })
                    .unwrap_or([1.0, 1.0, 1.0]);
                let scaled_c = [sc[0] * center[0], sc[1] * center[1], sc[2] * center[2]];
                let rot_c = rotate_vec3_by_quat(scaled_c, q);
                let new_t = [t[0] + rot_c[0], t[1] + rot_c[1], t[2] + rot_c[2]];
                let new_s = [sc[0] * scale, sc[1] * scale, sc[2] * scale];
                if let Some(obj) = node.as_object_mut() {
                    obj.insert("translation".to_string(), json!([new_t[0], new_t[1], new_t[2]]));
                    obj.insert("scale".to_string(), json!([new_s[0], new_s[1], new_s[2]]));
                }
            }
        }
    }

    // 6. Determine which old bufferViews are still referenced anywhere in the glTF (untouched
    //    accessors, sparse, images, Draco, audio emitters, or any custom extension) and pack them
    //    + all replaced accessors into the new BIN chunk.
    let mut kept_old_bvs: HashSet<usize> = HashSet::new();
    for (ai, acc) in new_accs.iter().enumerate() {
        if !replaced_accessors.contains_key(&ai) {
            if let Some(bvi) = acc.get("bufferView").and_then(Value::as_u64) {
                kept_old_bvs.insert(bvi as usize);
            }
        }
        if let Some(ext) = acc.get("extensions") {
            collect_extra_buffer_views(ext, &mut kept_old_bvs);
        }
        if let Some(sp) = acc.get("sparse") {
            if let Some(ext) = sp.get("extensions") {
                collect_extra_buffer_views(ext, &mut kept_old_bvs);
            }
            if let Some(bvi) =
                sp.get("indices").and_then(|x| x.get("bufferView")).and_then(Value::as_u64)
            {
                kept_old_bvs.insert(bvi as usize);
            }
            if let Some(bvi) =
                sp.get("values").and_then(|x| x.get("bufferView")).and_then(Value::as_u64)
            {
                kept_old_bvs.insert(bvi as usize);
            }
        }
    }
    // Transitively keep any bufferViews referenced inside kept bufferView.extensions.
    loop {
        let before = kept_old_bvs.len();
        let snap: Vec<usize> = kept_old_bvs.iter().copied().collect();
        for bvi in snap {
            if let Some(ext) = old_bvs.get(bvi).and_then(|b| b.get("extensions")) {
                collect_extra_buffer_views(ext, &mut kept_old_bvs);
            }
        }
        if kept_old_bvs.len() == before {
            break;
        }
    }
    // Collect all non-PNG bufferViews (accessors, sparse, extensions, non-PNG images) first
    // so a shared bufferView is never rewritten in place.
    if let Some(root_map) = gltf.as_object() {
        for (k, v) in root_map {
            if k != "accessors" && k != "bufferViews" && k != "images" {
                collect_extra_buffer_views(v, &mut kept_old_bvs);
            }
        }
    }
    if let Some(images) = gltf.get("images").and_then(Value::as_array) {
        for img in images.iter() {
            if let Some(ext) = img.get("extensions") {
                collect_extra_buffer_views(ext, &mut kept_old_bvs);
            }
            if let Some(extras) = img.get("extras") {
                collect_extra_buffer_views(extras, &mut kept_old_bvs);
            }
            if !img
                .get("mimeType")
                .and_then(Value::as_str)
                .is_some_and(|m| m.eq_ignore_ascii_case("image/png"))
            {
                if let Some(bvi) = img
                    .get("bufferView")
                    .and_then(Value::as_u64)
                    .and_then(|n| usize::try_from(n).ok())
                {
                    kept_old_bvs.insert(bvi);
                }
            }
        }
    }
    let non_png_bvs = kept_old_bvs.clone();
    let mut image_png_bvs: HashSet<usize> = HashSet::new();
    if let Some(images) = gltf.get("images").and_then(Value::as_array) {
        for img in images.iter() {
            if img
                .get("mimeType")
                .and_then(Value::as_str)
                .is_some_and(|m| m.eq_ignore_ascii_case("image/png"))
            {
                if let Some(bvi) = img
                    .get("bufferView")
                    .and_then(Value::as_u64)
                    .and_then(|n| usize::try_from(n).ok())
                {
                    kept_old_bvs.insert(bvi);
                    if !non_png_bvs.contains(&bvi)
                        && old_bvs.get(bvi).is_some_and(|v| {
                            v.get("byteStride").is_none() && v.get("target").is_none()
                        })
                    {
                        image_png_bvs.insert(bvi);
                    }
                }
            }
        }
    }

    let mut new_bin = Vec::new();
    let mut new_bvs: Vec<Value> = Vec::new();
    let mut old_to_new_bv: HashMap<usize, usize> = HashMap::new();

    for old_bvi in 0..old_bvs.len() {
        if !kept_old_bvs.contains(&old_bvi) {
            continue;
        }
        let bv = &old_bvs[old_bvi];
        let buf_idx = bv.get("buffer").and_then(Value::as_u64).unwrap_or(0);
        if buf_idx != 0 {
            return Err(format!(
                "compress_glb: unsupported non-zero buffer index {} on bufferView[{}]",
                buf_idx, old_bvi
            ));
        }
        let off = usize::try_from(bv.get("byteOffset").and_then(Value::as_u64).unwrap_or(0))
            .map_err(|_| format!("bufferView[{}] byteOffset overflow", old_bvi))?;
        let len = usize::try_from(bv.get("byteLength").and_then(Value::as_u64).unwrap_or(0))
            .map_err(|_| format!("bufferView[{}] byteLength overflow", old_bvi))?;
        if off.checked_add(len).is_none_or(|e| e > bin.len()) {
            return Err(format!("bufferView[{}] out of bounds", old_bvi));
        }
        let slice = &bin[off..off + len];
        let recompressed = if do_quantize && image_png_bvs.contains(&old_bvi) {
            crate::kernels::optimize_png_level(slice, 9)
        } else {
            None
        };
        let bytes = recompressed.as_deref().unwrap_or(slice);
        let new_off = push_aligned(&mut new_bin, bytes);
        let mut nbv = bv.clone();
        if let Some(obj) = nbv.as_object_mut() {
            obj.insert("buffer".to_string(), json!(0));
            obj.insert("byteOffset".to_string(), json!(new_off));
            obj.insert("byteLength".to_string(), json!(bytes.len()));
        }
        let new_idx = new_bvs.len();
        new_bvs.push(nbv);
        old_to_new_bv.insert(old_bvi, new_idx);
    }

    // Remap kept bufferView indices on untouched accessors, sparse, images, and all extensions.
    for (ai, acc) in new_accs.iter_mut().enumerate() {
        if !replaced_accessors.contains_key(&ai) {
            if let Some(old_bvi) = acc.get("bufferView").and_then(Value::as_u64).map(|v| v as usize)
            {
                if let Some(&ni) = old_to_new_bv.get(&old_bvi) {
                    acc["bufferView"] = json!(ni);
                }
            }
        }
        if let Some(ext) = acc.get_mut("extensions") {
            remap_extra_buffer_views(ext, &old_to_new_bv);
        }
        if let Some(sp) = acc.get_mut("sparse").and_then(Value::as_object_mut) {
            if let Some(ext) = sp.get_mut("extensions") {
                remap_extra_buffer_views(ext, &old_to_new_bv);
            }
            if let Some(old_bvi) =
                sp.get("indices").and_then(|x| x.get("bufferView")).and_then(Value::as_u64)
            {
                if let Some(&ni) = old_to_new_bv.get(&(old_bvi as usize)) {
                    sp["indices"]["bufferView"] = json!(ni);
                }
            }
            if let Some(old_bvi) =
                sp.get("values").and_then(|x| x.get("bufferView")).and_then(Value::as_u64)
            {
                if let Some(&ni) = old_to_new_bv.get(&(old_bvi as usize)) {
                    sp["values"]["bufferView"] = json!(ni);
                }
            }
        }
    }
    for nbv in new_bvs.iter_mut() {
        if let Some(ext) = nbv.get_mut("extensions") {
            remap_extra_buffer_views(ext, &old_to_new_bv);
        }
    }
    if let Some(root_map) = gltf.as_object_mut() {
        for (k, v) in root_map.iter_mut() {
            if k != "accessors" && k != "bufferViews" {
                remap_extra_buffer_views(v, &old_to_new_bv);
            }
        }
    }

    // 7. Pool compatible replaced accessors into shared bufferViews (with optional
    //    EXT_meshopt_compression per pooled stream, preserving OCTAHEDRAL normal filtering).
    let mut fallback_offset = 0u64;
    let mut used_meshopt = false;

    let set_acc_slice = |acc: &mut Value, bv_idx: usize, byte_offset: usize| {
        if let Some(obj) = acc.as_object_mut() {
            obj.insert("bufferView".to_string(), json!(bv_idx));
            if byte_offset == 0 {
                obj.remove("byteOffset");
            } else {
                obj.insert("byteOffset".to_string(), json!(byte_offset));
            }
        }
    };

    type MeshoptPoolKey =
        (Option<u64>, Option<usize>, &'static str, Option<&'static str>, usize, u8);
    let mut meshopt_groups: BTreeMap<MeshoptPoolKey, Vec<usize>> = BTreeMap::new();
    let mut uncomp_groups: BTreeMap<(Option<u64>, Option<usize>), Vec<usize>> = BTreeMap::new();

    for (&ai, pending) in &replaced_accessors {
        if let Some(m_mode) = pending.meshopt_mode {
            meshopt_groups
                .entry((
                    pending.target,
                    pending.byte_stride,
                    m_mode,
                    pending.meshopt_filter,
                    pending.meshopt_stride,
                    pending.format_tag,
                ))
                .or_default()
                .push(ai);
        } else {
            uncomp_groups.entry((pending.target, pending.byte_stride)).or_default().push(ai);
        }
    }

    let meshopt_cap_bytes = max_pool_bytes.min(meshopt::MAX_MESHOPT_BUFFER_BYTES);

    for ((target, byte_stride, m_mode, m_filter, m_stride, _tag), mut acc_list) in meshopt_groups {
        let is_u16_tris = m_mode == "TRIANGLES" && m_stride == 2;
        if is_u16_tris {
            // Sort even-count u16 triangle buffers before odd-count to minimize 6-byte align pads.
            acc_list.sort_unstable_by_key(|&ai| (replaced_accessors[&ai].count & 1, ai));
        } else {
            acc_list.sort_unstable();
        }

        let mut chunk_items: Vec<(usize, usize)> = Vec::new();
        let mut chunk_raw: Vec<u8> = Vec::new();
        let mut chunk_pre: Vec<u8> = Vec::new();
        let mut chunk_count: usize = 0;
        let mut chunk_uncomp_bytes: usize = 0;

        let flush_meshopt = |items: &mut Vec<(usize, usize)>,
                             raw: &mut Vec<u8>,
                             pre: &mut Vec<u8>,
                             count: &mut usize,
                             uncomp_bytes: &mut usize,
                             new_bin: &mut Vec<u8>,
                             new_bvs: &mut Vec<Value>,
                             new_accs: &mut [Value],
                             fallback_offset: &mut u64,
                             used_meshopt: &mut bool,
                             uncomp_groups: &mut BTreeMap<
            (Option<u64>, Option<usize>),
            Vec<usize>,
        >| {
            if items.is_empty() {
                return;
            }
            let encoded = if *count >= TINY_MESHOPT_MIN_COUNT
                && raw.len() <= meshopt::MAX_MESHOPT_BUFFER_BYTES
                && *count <= meshopt::MAX_MESHOPT_COUNT
                && raw.len() == (*count).saturating_mul(m_stride)
                && (m_filter.is_none() || pre.len() == raw.len())
            {
                match m_mode {
                    "ATTRIBUTES" => {
                        let src = if m_filter.is_some() { pre.as_slice() } else { raw.as_slice() };
                        meshopt::encode_vertex_buffer(src, *count, m_stride).ok()
                    }
                    "TRIANGLES" => meshopt::encode_index_buffer(raw, *count, m_stride).ok(),
                    _ => None,
                }
            } else {
                None
            };
            let next_fb = (*fallback_offset)
                .checked_add((4 - (*fallback_offset % 4)) % 4)
                .and_then(|fb| fb.checked_add(raw.len() as u64).map(|end| (fb, end)));
            if let (Some(enc), Some((fb_off, fb_end))) = (
                encoded
                    .filter(|e| e.len().saturating_add(MESHOPT_EXT_JSON_OVERHEAD) < *uncomp_bytes),
                next_fb,
            ) {
                *used_meshopt = true;
                let bin_off = push_aligned(new_bin, &enc);
                *fallback_offset = fb_end;

                let mut ext_obj = Map::new();
                ext_obj.insert("buffer".to_string(), json!(0));
                ext_obj.insert("byteOffset".to_string(), json!(bin_off));
                ext_obj.insert("byteLength".to_string(), json!(enc.len()));
                ext_obj.insert("byteStride".to_string(), json!(m_stride));
                ext_obj.insert("count".to_string(), json!(*count));
                ext_obj.insert("mode".to_string(), json!(m_mode));
                if let Some(f) = m_filter {
                    ext_obj.insert("filter".to_string(), json!(f));
                }

                let mut bv_obj = Map::new();
                bv_obj.insert("buffer".to_string(), json!(1));
                bv_obj.insert("byteOffset".to_string(), json!(fb_off));
                bv_obj.insert("byteLength".to_string(), json!(raw.len()));
                if let Some(bs) = byte_stride {
                    bv_obj.insert("byteStride".to_string(), json!(bs));
                }
                if let Some(t) = target {
                    bv_obj.insert("target".to_string(), json!(t));
                }
                bv_obj.insert(
                    "extensions".to_string(),
                    json!({ "EXT_meshopt_compression": Value::Object(ext_obj) }),
                );
                let new_bv_idx = new_bvs.len();
                new_bvs.push(Value::Object(bv_obj));
                for &(ai, off) in items.iter() {
                    set_acc_slice(&mut new_accs[ai], new_bv_idx, off);
                }
            } else {
                // Too small or did not beat JSON extension overhead: route to shared uncompressed pool.
                let dst = uncomp_groups.entry((target, byte_stride)).or_default();
                for &(ai, _) in items.iter() {
                    dst.push(ai);
                }
            }
            items.clear();
            raw.clear();
            pre.clear();
            *count = 0;
            *uncomp_bytes = 0;
        };

        for ai in acc_list {
            let pending = &replaced_accessors[&ai];
            // For u16 TRIANGLES, an odd element count leaves raw.len() % 4 == 2.
            // Pad with 3 dummy u16 indices (6 bytes) so count stays a multiple of 3 AND
            // the next accessor's byteOffset stays 4-byte aligned (WebGPU-safe).
            let pad_elems = if is_u16_tris && !chunk_count.is_multiple_of(2) { 3usize } else { 0 };
            let pad_bytes = pad_elems * m_stride;
            if !chunk_items.is_empty()
                && (chunk_raw.len().saturating_add(pad_bytes).saturating_add(pending.raw.len())
                    > meshopt_cap_bytes
                    || chunk_count.saturating_add(pad_elems).saturating_add(pending.count)
                        > meshopt::MAX_MESHOPT_COUNT)
            {
                flush_meshopt(
                    &mut chunk_items,
                    &mut chunk_raw,
                    &mut chunk_pre,
                    &mut chunk_count,
                    &mut chunk_uncomp_bytes,
                    &mut new_bin,
                    &mut new_bvs,
                    &mut new_accs,
                    &mut fallback_offset,
                    &mut used_meshopt,
                    &mut uncomp_groups,
                );
            }
            if !chunk_items.is_empty() && is_u16_tris && !chunk_count.is_multiple_of(2) {
                chunk_raw.extend_from_slice(&[0u8; 6]);
                chunk_count += 3;
            }
            if !chunk_items.is_empty() {
                let u_align = byte_stride.unwrap_or(4).max(4);
                let rem = chunk_uncomp_bytes % u_align;
                if rem != 0 {
                    chunk_uncomp_bytes = chunk_uncomp_bytes.saturating_add(u_align - rem);
                }
            }
            chunk_uncomp_bytes = chunk_uncomp_bytes.saturating_add(pending.raw.len());
            let off = chunk_raw.len();
            chunk_raw.extend_from_slice(&pending.raw);
            if m_filter.is_some() {
                let src = pending.meshopt_pre_filtered.as_deref().unwrap_or(&pending.raw);
                chunk_pre.extend_from_slice(src);
            }
            chunk_count += pending.count;
            chunk_items.push((ai, off));
        }
        flush_meshopt(
            &mut chunk_items,
            &mut chunk_raw,
            &mut chunk_pre,
            &mut chunk_count,
            &mut chunk_uncomp_bytes,
            &mut new_bin,
            &mut new_bvs,
            &mut new_accs,
            &mut fallback_offset,
            &mut used_meshopt,
            &mut uncomp_groups,
        );
    }

    for ((target, byte_stride), mut acc_list) in uncomp_groups {
        if target == Some(34963) {
            acc_list.sort_unstable_by_key(|&ai| (replaced_accessors[&ai].raw.len() & 3, ai));
        } else {
            acc_list.sort_unstable();
        }
        let align = byte_stride.unwrap_or(4).max(4);
        let mut chunk_items: Vec<(usize, usize)> = Vec::new();
        let mut chunk_raw: Vec<u8> = Vec::new();

        let flush_uncomp = |items: &mut Vec<(usize, usize)>,
                            raw: &mut Vec<u8>,
                            new_bin: &mut Vec<u8>,
                            new_bvs: &mut Vec<Value>,
                            new_accs: &mut [Value]| {
            if items.is_empty() {
                return;
            }
            let bin_off = push_aligned(new_bin, raw);
            let mut bv_obj = Map::new();
            bv_obj.insert("buffer".to_string(), json!(0));
            bv_obj.insert("byteOffset".to_string(), json!(bin_off));
            bv_obj.insert("byteLength".to_string(), json!(raw.len()));
            if let Some(bs) = byte_stride {
                bv_obj.insert("byteStride".to_string(), json!(bs));
            }
            if let Some(t) = target {
                bv_obj.insert("target".to_string(), json!(t));
            }
            let new_bv_idx = new_bvs.len();
            new_bvs.push(Value::Object(bv_obj));
            for &(ai, off) in items.iter() {
                set_acc_slice(&mut new_accs[ai], new_bv_idx, off);
            }
            items.clear();
            raw.clear();
        };

        for ai in acc_list {
            let pending = &replaced_accessors[&ai];
            let rem = chunk_raw.len() % align;
            let pad = if rem == 0 { 0 } else { align - rem };
            if !chunk_items.is_empty()
                && chunk_raw.len().saturating_add(pad).saturating_add(pending.raw.len())
                    > max_pool_bytes
            {
                flush_uncomp(
                    &mut chunk_items,
                    &mut chunk_raw,
                    &mut new_bin,
                    &mut new_bvs,
                    &mut new_accs,
                );
            }
            if !chunk_items.is_empty() {
                let rem = chunk_raw.len() % align;
                if rem != 0 {
                    chunk_raw.resize(chunk_raw.len() + (align - rem), 0);
                }
            }
            let off = chunk_raw.len();
            chunk_raw.extend_from_slice(&pending.raw);
            chunk_items.push((ai, off));
        }
        flush_uncomp(&mut chunk_items, &mut chunk_raw, &mut new_bin, &mut new_bvs, &mut new_accs);
    }

    // 8. Finalize buffers, bufferViews, accessors, and extension declarations.
    let new_bv_count = new_bvs.len();
    if let Some(obj) = gltf.as_object_mut() {
        if new_bin.is_empty() && !used_meshopt {
            obj.remove("buffers");
        } else {
            let mut buffers = vec![json!({ "byteLength": new_bin.len().max(1) })];
            if used_meshopt {
                buffers.push(json!({
                    "byteLength": fallback_offset.max(1),
                    "extensions": { "EXT_meshopt_compression": { "fallback": true } }
                }));
            }
            obj.insert("buffers".to_string(), Value::Array(buffers));
        }
        if new_bvs.is_empty() {
            obj.remove("bufferViews");
        } else {
            obj.insert("bufferViews".to_string(), Value::Array(new_bvs));
        }
        if new_accs.is_empty() {
            obj.remove("accessors");
        } else {
            obj.insert("accessors".to_string(), Value::Array(new_accs));
        }
    }
    if used_quantization {
        ensure_extension(&mut gltf, "extensionsUsed", "KHR_mesh_quantization");
        ensure_extension(&mut gltf, "extensionsRequired", "KHR_mesh_quantization");
    }
    if used_meshopt {
        ensure_extension(&mut gltf, "extensionsUsed", "EXT_meshopt_compression");
        ensure_extension(&mut gltf, "extensionsRequired", "EXT_meshopt_compression");
    }

    let out = assemble_glb(&gltf, &new_bin)?;
    if !do_quantize && new_bv_count >= old_bvs.len() && out.len() >= glb.len() {
        return Ok(glb.to_vec());
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stored_png(seed: u8) -> Vec<u8> {
        let rgba: Vec<u8> =
            (0..16 * 16 * 4).map(|i| ((i as u32 * 7 + seed as u32) % 251) as u8).collect();
        crate::render::encode_png_rgba(16, 16, &rgba).unwrap()
    }

    fn view_bytes<'a>(gltf: &Value, bin: &'a [u8], bv: u64) -> &'a [u8] {
        let v = &gltf["bufferViews"][bv as usize];
        let off = v["byteOffset"].as_u64().unwrap_or(0) as usize;
        &bin[off..off + v["byteLength"].as_u64().unwrap() as usize]
    }

    #[test]
    fn recompress_moves_uri_images_into_bin_and_packs_bufferview_pngs() {
        let geom: Vec<u8> = (0u8..12).collect();
        let png_a = stored_png(1);
        let png_b = stored_png(2);
        let uri_a = format!("data:image/png;base64,{}", crate::kernels::encode_base64(&png_a));
        let mut bin = geom.clone();
        let png_b_off = push_aligned(&mut bin, &png_b);
        while !bin.len().is_multiple_of(4) {
            bin.push(0);
        }
        let gltf = json!({
            "asset": {"version": "2.0"},
            "buffers": [{"byteLength": bin.len()}],
            "bufferViews": [
                {"buffer": 0, "byteOffset": 0, "byteLength": 12},
                {"buffer": 0, "byteOffset": png_b_off, "byteLength": png_b.len()}
            ],
            "images": [
                {"uri": uri_a.clone(), "name": "A"},
                {"bufferView": 1, "mimeType": "image/png"},
                {"uri": uri_a}
            ]
        });
        let glb = assemble_glb(&gltf, &bin).unwrap();
        let out = recompress_glb_png_uris(glb.clone());
        assert!(
            out.len() < glb.len(),
            "repacked GLB should shrink ({} >= {})",
            out.len(),
            glb.len()
        );
        let (g2, b2) = parse_glb_chunks(&out).unwrap();
        assert_eq!(view_bytes(&g2, &b2, 0), &geom[..], "geometry bytes preserved");
        let imgs = g2["images"].as_array().unwrap();
        assert!(imgs.iter().all(|i| i.get("uri").is_none() && i["mimeType"] == "image/png"));
        assert_eq!(imgs[0]["name"], "A");
        assert_eq!(imgs[0]["bufferView"], imgs[2]["bufferView"], "identical URIs deduped");
        assert_eq!(g2["buffers"][0]["byteLength"].as_u64().unwrap() as usize, b2.len());
        for (img, src) in [(&imgs[0], &png_a), (&imgs[1], &png_b)] {
            let bytes = view_bytes(&g2, &b2, img["bufferView"].as_u64().unwrap());
            assert!(bytes.len() < src.len(), "stored PNG recompressed");
            let off = g2["bufferViews"][img["bufferView"].as_u64().unwrap() as usize]["byteOffset"]
                .as_u64()
                .unwrap();
            assert_eq!(off % 4, 0);
            assert_eq!(
                crate::kernels::decode_png_rgba(bytes).unwrap(),
                crate::kernels::decode_png_rgba(src).unwrap(),
                "pixels round-trip"
            );
        }
        // Idempotent: a second pass leaves the layout unchanged.
        assert_eq!(recompress_glb_png_uris(out.clone()), out);
    }

    #[test]
    fn recompress_leaves_unrepackable_layouts_untouched() {
        let png = stored_png(3);
        let uri = format!("data:image/png;base64,{}", crate::kernels::encode_base64(&png));
        let bin = vec![0u8; 8];
        let multi = json!({
            "asset": {"version": "2.0"},
            "buffers": [{"byteLength": 8}, {"uri": "extra.bin", "byteLength": 4}],
            "bufferViews": [{"buffer": 0, "byteOffset": 0, "byteLength": 8}],
            "images": [{"uri": uri.clone()}]
        });
        let glb = assemble_glb(&multi, &bin).unwrap();
        assert_eq!(recompress_glb_png_uris(glb.clone()), glb);
        let overlap = json!({
            "asset": {"version": "2.0"},
            "buffers": [{"byteLength": 8}],
            "bufferViews": [
                {"buffer": 0, "byteOffset": 0, "byteLength": 8},
                {"buffer": 0, "byteOffset": 4, "byteLength": 4}
            ],
            "images": [{"uri": uri}]
        });
        let glb = assemble_glb(&overlap, &bin).unwrap();
        assert_eq!(recompress_glb_png_uris(glb.clone()), glb);
        assert_eq!(recompress_glb_png_uris(vec![1, 2, 3]), vec![1, 2, 3]);
    }

    #[test]
    fn recompress_and_compress_strip_opaque_png_to_rgb8_and_gray8() {
        let mut rgb = Vec::with_capacity(32 * 32 * 4);
        let mut gray = Vec::with_capacity(32 * 32 * 4);
        for i in 0..(32 * 32) {
            let v = ((i * 29 + 11) & 255) as u8;
            rgb.extend_from_slice(&[v, v.wrapping_mul(3), v.wrapping_add(77), 255]);
            gray.extend_from_slice(&[v, v, v, 255]);
        }
        let mut alpha = rgb.clone();
        alpha[3] = 64;
        let p_rgb = crate::render::encode_png_rgba(32, 32, &rgb).unwrap();
        let p_gray = crate::render::encode_png_rgba(32, 32, &gray).unwrap();
        let p_alpha = crate::render::encode_png_rgba(32, 32, &alpha).unwrap();
        // Also verify an already-DEFLATE-compressed opaque RGBA8 PNG gets stripped to RGB8.
        let mut raw_rgba = Vec::with_capacity(32 * (1 + 32 * 4));
        for y in 0..32 {
            raw_rgba.push(0);
            raw_rgba.extend_from_slice(&rgb[y * 128..(y + 1) * 128]);
        }
        let z_rgba = miniz_oxide::deflate::compress_to_vec_zlib(&raw_rgba, 6);
        let mut p_comp_rgba = Vec::from(&p_rgb[..33]); // signature + IHDR (ct=6)
        let mut idat = Vec::with_capacity(4 + z_rgba.len());
        idat.extend_from_slice(b"IDAT");
        idat.extend_from_slice(&z_rgba);
        p_comp_rgba.extend_from_slice(&(z_rgba.len() as u32).to_be_bytes());
        p_comp_rgba.extend_from_slice(&idat);
        let mut crc = 0xffff_ffffu32;
        for &b in &idat {
            crc ^= b as u32;
            for _ in 0..8 {
                crc = if crc & 1 != 0 { 0xedb8_8320 ^ (crc >> 1) } else { crc >> 1 };
            }
        }
        p_comp_rgba.extend_from_slice(&(!crc).to_be_bytes());
        p_comp_rgba.extend_from_slice(&p_rgb[p_rgb.len() - 12..]); // IEND
        let mut bin = Vec::new();
        let o0 = push_aligned(&mut bin, &p_rgb);
        let o1 = push_aligned(&mut bin, &p_gray);
        let o2 = push_aligned(&mut bin, &p_alpha);
        let o3 = push_aligned(&mut bin, &p_comp_rgba);
        let gltf = json!({
            "asset": {"version": "2.0"},
            "buffers": [{"byteLength": bin.len()}],
            "bufferViews": [
                {"buffer": 0, "byteOffset": o0, "byteLength": p_rgb.len()},
                {"buffer": 0, "byteOffset": o1, "byteLength": p_gray.len()},
                {"buffer": 0, "byteOffset": o2, "byteLength": p_alpha.len()},
                {"buffer": 0, "byteOffset": o3, "byteLength": p_comp_rgba.len()}
            ],
            "images": [
                {"bufferView": 0, "mimeType": "image/png"},
                {"bufferView": 1, "mimeType": "image/png"},
                {"bufferView": 2, "mimeType": "image/png"},
                {"bufferView": 3, "mimeType": "image/png"}
            ]
        });
        let glb = assemble_glb(&gltf, &bin).unwrap();
        for out in [
            recompress_glb_png_uris(glb.clone()),
            compress_glb(&glb, GlbCompression::Quantize).unwrap(),
            compress_glb(&glb, GlbCompression::Meshopt).unwrap(),
        ] {
            let jl = u32::from_le_bytes(out[12..16].try_into().unwrap()) as usize;
            let j: Value = serde_json::from_slice(&out[20..20 + jl]).unwrap();
            let obin = &out[28 + jl..];
            let declared = j["buffers"][0]["byteLength"].as_u64().unwrap() as usize;
            assert!(
                declared <= obin.len() && obin.len() - declared < 4 && obin.len().is_multiple_of(4),
                "buffers[0].byteLength={declared} incompatible with padded BIN len {}",
                obin.len()
            );
            let slice_of = |i: usize| {
                let bv = &j["bufferViews"][j["images"][i]["bufferView"].as_u64().unwrap() as usize];
                let o = bv["byteOffset"].as_u64().unwrap() as usize;
                let l = bv["byteLength"].as_u64().unwrap() as usize;
                assert_eq!(o % 4, 0, "bufferView byteOffset must be 4-byte aligned");
                &obin[o..o + l]
            };
            assert_eq!(slice_of(0)[25], 2, "opaque RGB -> colorType 2");
            assert_eq!(slice_of(1)[25], 0, "opaque gray -> colorType 0");
            assert_eq!(slice_of(2)[25], 6, "transparent -> colorType 6");
            assert_eq!(slice_of(3)[25], 2, "compressed opaque RGBA -> colorType 2");
            assert!(slice_of(3).len() < p_comp_rgba.len());
            assert_eq!(crate::kernels::decode_png_rgba(slice_of(0)).unwrap().2, rgb);
            assert_eq!(crate::kernels::decode_png_rgba(slice_of(1)).unwrap().2, gray);
            assert_eq!(crate::kernels::decode_png_rgba(slice_of(2)).unwrap().2, alpha);
            assert_eq!(crate::kernels::decode_png_rgba(slice_of(3)).unwrap().2, rgb);
            assert!(j.get("accessors").is_none(), "no empty accessors array");
        }

        // Shared bufferView referenced by an extension must never be rewritten in place.
        let shared_gltf = json!({
            "asset": {"version": "2.0"},
            "buffers": [{"byteLength": p_rgb.len()}],
            "bufferViews": [{"buffer": 0, "byteOffset": 0, "byteLength": p_rgb.len()}],
            "images": [{"bufferView": 0, "mimeType": "image/png"}],
            "extensions": {"EXT_custom_blob": {"bufferView": 0}}
        });
        let shared_glb = assemble_glb(&shared_gltf, &p_rgb).unwrap();
        for out in [
            recompress_glb_png_uris(shared_glb.clone()),
            compress_glb(&shared_glb, GlbCompression::Quantize).unwrap(),
        ] {
            let jl = u32::from_le_bytes(out[12..16].try_into().unwrap()) as usize;
            let j: Value = serde_json::from_slice(&out[20..20 + jl]).unwrap();
            let obin = &out[28 + jl..];
            assert_eq!(view_bytes(&j, obin, 0), p_rgb.as_slice(), "shared BV must stay untouched");
        }

        // URI-only PNG GLB with uppercase MIME optimizes at level 9 cleanly.
        let uri_gltf = json!({
            "asset": {"version": "2.0"},
            "images": [{"uri": format!("data:image/PNG;base64,{}", crate::kernels::encode_base64(&p_comp_rgba))}]
        });
        let uri_glb = assemble_glb(&uri_gltf, &[]).unwrap();
        let uri_out = compress_glb(&uri_glb, GlbCompression::Quantize).unwrap();
        let ujl = u32::from_le_bytes(uri_out[12..16].try_into().unwrap()) as usize;
        let uj: Value = serde_json::from_slice(&uri_out[20..20 + ujl]).unwrap();
        let new_b64 = uj["images"][0]["uri"]
            .as_str()
            .unwrap()
            .strip_prefix("data:image/png;base64,")
            .unwrap();
        let new_png = crate::kernels::decode_base64_str(new_b64, 1 << 20).unwrap();
        assert_eq!(new_png[25], 2);
        assert_eq!(crate::kernels::decode_png_rgba(&new_png).unwrap().2, rgb);
        assert!(uj.get("bufferViews").is_none() && uj.get("accessors").is_none());
    }

    /// Validates glTF 2.0 + WebGPU + EXT_meshopt_compression bufferView/accessor invariants.
    fn assert_valid_pooled_layout(glb: &[u8]) -> (Value, Vec<u8>, usize) {
        let json_len = u32::from_le_bytes(glb[12..16].try_into().unwrap()) as usize;
        let (gltf, bin) = parse_glb_chunks(glb).unwrap();
        let bvs = gltf["bufferViews"].as_array().unwrap();
        let accs = gltf["accessors"].as_array().unwrap();
        let mut bv_acc_counts: HashMap<usize, usize> = HashMap::new();
        for (ai, acc) in accs.iter().enumerate() {
            let bvi = acc["bufferView"].as_u64().unwrap() as usize;
            *bv_acc_counts.entry(bvi).or_default() += 1;
            let bv = &bvs[bvi];
            let bv_len = bv["byteLength"].as_u64().unwrap() as usize;
            if let Some(off_v) = acc.get("byteOffset") {
                assert_ne!(off_v.as_u64(), Some(0), "acc[{ai}] should omit zero byteOffset");
            }
            let acc_off = acc.get("byteOffset").and_then(Value::as_u64).unwrap_or(0) as usize;
            let ct = acc["componentType"].as_u64().unwrap();
            let csize = comp_byte_size(ct).unwrap();
            let comps = type_components(acc["type"].as_str().unwrap()).unwrap();
            let count = acc["count"].as_u64().unwrap() as usize;
            let elem_bytes = csize * comps;
            assert_eq!(acc_off % csize, 0, "acc[{ai}] byteOffset not component-aligned");
            let target = bv.get("target").and_then(Value::as_u64);
            if target == Some(34963) {
                assert!(
                    bv.get("byteStride").is_none(),
                    "ELEMENT_ARRAY_BUFFER bv[{bvi}] must not define byteStride"
                );
                assert_eq!(acc_off % 4, 0, "index acc[{ai}] byteOffset not 4-byte aligned");
                assert!(
                    acc_off + count * elem_bytes <= bv_len,
                    "index acc[{ai}] out of bv[{bvi}] bounds"
                );
            } else if target == Some(34962) {
                let stride = bv.get("byteStride").and_then(Value::as_u64).unwrap_or(0) as usize;
                assert!(
                    (4..=MAX_GLTF_BYTE_STRIDE).contains(&stride) && stride.is_multiple_of(4),
                    "ARRAY_BUFFER bv[{bvi}] invalid byteStride={stride}"
                );
                assert_eq!(acc_off % 4, 0, "vertex acc[{ai}] byteOffset not 4-byte aligned");
                assert_eq!(acc_off % stride, 0, "vertex acc[{ai}] byteOffset not stride-aligned");
                assert!(
                    count == 0 || acc_off + (count - 1) * stride + elem_bytes <= bv_len,
                    "vertex acc[{ai}] out of bv[{bvi}] bounds"
                );
            }
        }
        for (bvi, bv) in bvs.iter().enumerate() {
            let bv_off = bv.get("byteOffset").and_then(Value::as_u64).unwrap_or(0) as usize;
            let bv_len = bv["byteLength"].as_u64().unwrap() as usize;
            assert_eq!(bv_off % 4, 0, "bv[{bvi}] byteOffset not 4-byte aligned");
            if bv.get("target").and_then(Value::as_u64) == Some(34962)
                && bv_acc_counts.get(&bvi).copied().unwrap_or(0) > 1
            {
                assert!(bv.get("byteStride").is_some(), "shared vertex bv[{bvi}] needs byteStride");
            }
            if let Some(m) = bv.get("extensions").and_then(|e| e.get("EXT_meshopt_compression")) {
                let m_off = m.get("byteOffset").and_then(Value::as_u64).unwrap_or(0) as usize;
                let m_len = m["byteLength"].as_u64().unwrap() as usize;
                let m_cnt = m["count"].as_u64().unwrap() as usize;
                let m_stride = m["byteStride"].as_u64().unwrap() as usize;
                assert_eq!(m_off % 4, 0, "meshopt ext byteOffset not 4-byte aligned");
                assert!(m_off + m_len <= bin.len(), "meshopt ext slice out of BIN bounds");
                assert_eq!(bv_len, m_cnt * m_stride, "bv[{bvi}] byteLength != count*byteStride");
                if let Some(bs) = bv.get("byteStride").and_then(Value::as_u64) {
                    assert_eq!(bs as usize, m_stride);
                }
                if m["mode"].as_str() == Some("TRIANGLES") {
                    assert_eq!(m_cnt % 3, 0, "TRIANGLES meshopt count not divisible by 3");
                }
            }
        }
        (gltf, bin, json_len)
    }

    fn build_multi_mesh_test_glb(mesh_count: usize) -> Vec<u8> {
        let mut bin = Vec::new();
        let mut bvs = Vec::new();
        let mut accs = Vec::new();
        let mut meshes = Vec::new();
        let mut nodes = Vec::new();
        let mut scene_nodes = Vec::new();

        let mut push_bv = |data: &[u8], target: Option<u64>| -> usize {
            let off = push_aligned(&mut bin, data);
            let mut o = json!({"buffer": 0, "byteOffset": off, "byteLength": data.len()});
            if let Some(t) = target {
                o["target"] = json!(t);
            }
            bvs.push(o);
            bvs.len() - 1
        };

        for m in 0..mesh_count {
            // Alternate odd triangle counts (5 tris = 15 u16 indices) and even (6 tris = 18).
            let tris = if m % 2 == 0 { 5usize } else { 6usize };
            let verts = tris + 2;
            let mut pos = Vec::with_capacity(verts * 12);
            let mut nrm = Vec::with_capacity(verts * 12);
            let mut uv = Vec::with_capacity(verts * 8);
            let mut col = Vec::with_capacity(verts * 12);
            let mut idx = Vec::with_capacity(tris * 6);
            let mut pmin = [f32::INFINITY; 3];
            let mut pmax = [f32::NEG_INFINITY; 3];
            let uv_scale = if m % 10 == 0 { 3.5f32 } else { 1.0f32 }; // mix out-of-unit UVs
            for v in 0..verts {
                let ang = (v as f32) * 0.9 + (m as f32) * 0.13;
                let r = if v == 0 { 0.0 } else { 0.5 + 0.02 * (m as f32) };
                let p = [r * ang.cos(), (v as f32) * 0.1, r * ang.sin()];
                for a in 0..3 {
                    pmin[a] = pmin[a].min(p[a]);
                    pmax[a] = pmax[a].max(p[a]);
                    pos.extend_from_slice(&p[a].to_le_bytes());
                }
                let n = [0.0f32, 1.0, 0.0];
                for c in n {
                    nrm.extend_from_slice(&c.to_le_bytes());
                }
                let u = ((v as f32) / (verts as f32)) * uv_scale;
                let w = ((m % 5) as f32 * 0.2) * uv_scale;
                uv.extend_from_slice(&u.to_le_bytes());
                uv.extend_from_slice(&w.to_le_bytes());
                let cr = (m % 7) as f32 / 6.0;
                let cg = (v as f32) / (verts as f32);
                let cb = 0.5f32;
                for c in [cr, cg, cb] {
                    col.extend_from_slice(&c.to_le_bytes());
                }
            }
            for t in 0..tris {
                idx.extend_from_slice(&0u16.to_le_bytes());
                idx.extend_from_slice(&((t + 1) as u16).to_le_bytes());
                idx.extend_from_slice(&((t + 2) as u16).to_le_bytes());
            }
            let bv_p = push_bv(&pos, Some(34962));
            let bv_n = push_bv(&nrm, Some(34962));
            let bv_u = push_bv(&uv, Some(34962));
            let bv_c = push_bv(&col, Some(34962));
            let bv_i = push_bv(&idx, Some(34963));
            let ai_p = accs.len();
            accs.push(json!({"bufferView": bv_p, "componentType": 5126, "count": verts, "type": "VEC3", "min": pmin, "max": pmax}));
            let ai_n = accs.len();
            accs.push(
                json!({"bufferView": bv_n, "componentType": 5126, "count": verts, "type": "VEC3"}),
            );
            let ai_u = accs.len();
            accs.push(
                json!({"bufferView": bv_u, "componentType": 5126, "count": verts, "type": "VEC2"}),
            );
            let ai_c = accs.len();
            accs.push(
                json!({"bufferView": bv_c, "componentType": 5126, "count": verts, "type": "VEC3"}),
            );
            let ai_i = accs.len();
            accs.push(json!({"bufferView": bv_i, "componentType": 5123, "count": tris * 3, "type": "SCALAR"}));
            meshes.push(json!({"name": format!("M{m}"), "primitives": [{"attributes": {"POSITION": ai_p, "NORMAL": ai_n, "TEXCOORD_0": ai_u, "COLOR_0": ai_c}, "indices": ai_i}]}));
            nodes.push(json!({"name": format!("N{m}"), "mesh": m, "translation": [m as f32 * 2.0, 0.5, -1.0]}));
            scene_nodes.push(json!(m));
        }

        // Add an animation targeting node 0 so mesh 0 keeps f32 POSITION (unsafe_meshes).
        let t_bytes: Vec<u8> = [0.0f32, 1.0].iter().flat_map(|v| v.to_le_bytes()).collect();
        let tr_bytes: Vec<u8> =
            [0.0f32, 0.5, -1.0, 0.0, 1.5, -1.0].iter().flat_map(|v| v.to_le_bytes()).collect();
        let bv_t = push_bv(&t_bytes, None);
        let bv_tr = push_bv(&tr_bytes, None);
        let ai_t = accs.len();
        accs.push(json!({"bufferView": bv_t, "componentType": 5126, "count": 2, "type": "SCALAR", "min": [0.0], "max": [1.0]}));
        let ai_tr = accs.len();
        accs.push(json!({"bufferView": bv_tr, "componentType": 5126, "count": 2, "type": "VEC3"}));

        let gltf = json!({
            "asset": {"version": "2.0"},
            "buffers": [{"byteLength": bin.len()}],
            "bufferViews": bvs,
            "accessors": accs,
            "meshes": meshes,
            "nodes": nodes,
            "scenes": [{"nodes": scene_nodes}],
            "scene": 0,
            "animations": [{
                "samplers": [{"input": ai_t, "output": ai_tr}],
                "channels": [{"sampler": 0, "target": {"node": 0, "path": "translation"}}]
            }]
        });
        assemble_glb(&gltf, &bin).unwrap()
    }

    #[test]
    fn pools_same_stride_buffer_views_across_modes_and_caps() {
        let raw = build_multi_mesh_test_glb(50);
        let (raw_gltf, raw_bin) = parse_glb_chunks(&raw).unwrap();
        let raw_bv_count = raw_gltf["bufferViews"].as_array().unwrap().len();
        assert_eq!(raw_bv_count, 50 * 5 + 2);

        // 1. Meshopt mode: pools 250 mesh BVs + 2 anim BVs into <= 12 BVs, keeps OCTAHEDRAL,
        //    shrinks raw JSON substantially, and round-trips every mesh cleanly.
        let meshopt = compress_glb(&raw, GlbCompression::Meshopt).unwrap();
        let (mj, _, mj_len) = assert_valid_pooled_layout(&meshopt);
        let m_bvs = mj["bufferViews"].as_array().unwrap();
        assert!(m_bvs.len() <= 12, "expected <= 12 pooled meshopt BVs, got {}", m_bvs.len());
        let has_oct = m_bvs.iter().any(|bv| {
            bv.get("extensions")
                .and_then(|e| e.get("EXT_meshopt_compression"))
                .and_then(|m| m.get("filter"))
                .and_then(Value::as_str)
                == Some("OCTAHEDRAL")
        });
        assert!(has_oct, "OCTAHEDRAL normal filter must stay active on pooled NORMAL stream");
        let has_nonzero_offset = mj["accessors"]
            .as_array()
            .unwrap()
            .iter()
            .any(|a| a.get("byteOffset").and_then(Value::as_u64).unwrap_or(0) > 0);
        assert!(has_nonzero_offset, "pooled accessors must use non-zero byteOffset");
        // Verify bufferViews JSON shrinks >= 90% vs unpooled (252 -> <=12).
        let raw_bvs_json = serde_json::to_vec(&raw_gltf["bufferViews"]).unwrap().len();
        let m_bvs_json = serde_json::to_vec(&mj["bufferViews"]).unwrap().len();
        assert!(
            m_bvs_json * 5 < raw_bvs_json,
            "bufferViews JSON should drop >80%: {m_bvs_json} vs {raw_bvs_json} (total json={mj_len})"
        );

        let sg_raw = crate::glb::read_glb(&raw).unwrap();
        let sg_m = crate::glb::read_glb(&meshopt).unwrap();
        let dec = decompress_meshopt_glb(&meshopt).unwrap();
        let sg_dec = crate::glb::read_glb(&dec).unwrap();
        assert_eq!(sg_m.meshes.len(), 50);
        assert_eq!(sg_dec.meshes.len(), 50);
        for i in 0..50 {
            let pm = &sg_m.meshes[i];
            let pd = &sg_dec.meshes[i];
            assert_eq!(pm.positions, pd.positions, "mesh {i} positions match decompressed");
            assert_eq!(pm.indices, pd.indices, "mesh {i} indices match decompressed");
            assert_eq!(pm.normals, pd.normals, "mesh {i} normals match decompressed");
            assert_eq!(pm.uvs, pd.uvs, "mesh {i} uvs match decompressed");
            assert_eq!(pm.colors, pd.colors, "mesh {i} colors match decompressed");
            let pr = &sg_raw.meshes[i];
            assert_eq!(pm.indices.len(), pr.indices.len(), "mesh {i} index count");
            for t in 0..(pr.indices.len() / 3) {
                let a = (pr.indices[t * 3], pr.indices[t * 3 + 1], pr.indices[t * 3 + 2]);
                let b = (pm.indices[t * 3], pm.indices[t * 3 + 1], pm.indices[t * 3 + 2]);
                assert!(b == a || b == (a.1, a.2, a.0) || b == (a.2, a.0, a.1));
            }
        }
        // Idempotent re-compression stays pooled and preserves exact decoded geometry.
        let meshopt2 = compress_glb(&meshopt, GlbCompression::Meshopt).unwrap();
        let (mj2, _, _) = assert_valid_pooled_layout(&meshopt2);
        assert!(mj2["bufferViews"].as_array().unwrap().len() <= 12);
        let sg_m2 = crate::glb::read_glb(&meshopt2).unwrap();
        for i in 0..50 {
            assert_eq!(sg_m2.meshes[i].positions, sg_m.meshes[i].positions);
            assert_eq!(sg_m2.meshes[i].normals, sg_m.meshes[i].normals);
            assert_eq!(sg_m2.meshes[i].uvs, sg_m.meshes[i].uvs);
            assert_eq!(sg_m2.meshes[i].colors, sg_m.meshes[i].colors);
        }

        // 2. Quantize mode: pools without EXT_meshopt_compression.
        let quant = compress_glb(&raw, GlbCompression::Quantize).unwrap();
        let (qj, _, _) = assert_valid_pooled_layout(&quant);
        assert!(qj["bufferViews"].as_array().unwrap().len() <= 8);
        assert!(!has_meshopt_buffer_views(&qj));

        // 3. pool_glb_buffer_views (None mode): pools without quantizing or altering node TRS!
        let pooled = pool_glb_buffer_views(&raw).unwrap();
        let (pj, pbin, _) = assert_valid_pooled_layout(&pooled);
        assert!(pj["bufferViews"].as_array().unwrap().len() <= 6);
        assert!(pj.get("extensionsUsed").is_none());
        assert_eq!(pj["nodes"], raw_gltf["nodes"], "pool_glb_buffer_views must preserve node TRS");
        let p_accs = pj["accessors"].as_array().unwrap();
        let r_accs = raw_gltf["accessors"].as_array().unwrap();
        let p_bvs = pj["bufferViews"].as_array().unwrap();
        let r_bvs = raw_gltf["bufferViews"].as_array().unwrap();
        for i in 0..r_accs.len() {
            assert_eq!(p_accs[i]["componentType"], r_accs[i]["componentType"]);
            assert_eq!(p_accs[i].get("normalized"), r_accs[i].get("normalized"));
            if r_accs[i]["componentType"] == 5126 {
                let comps = type_components(r_accs[i]["type"].as_str().unwrap()).unwrap();
                assert_eq!(
                    read_accessor_f32(&p_accs[i], p_bvs, &pbin, comps),
                    read_accessor_f32(&r_accs[i], r_bvs, &raw_bin, comps),
                    "acc[{i}] float data must be bit-identical"
                );
            } else {
                assert_eq!(
                    read_accessor_u32(&p_accs[i], p_bvs, &pbin),
                    read_accessor_u32(&r_accs[i], r_bvs, &raw_bin),
                    "acc[{i}] index data must be bit-identical"
                );
            }
        }

        // 4. Chunk size cap splits pooled bufferViews cleanly at max_pool_bytes.
        let split = compress_glb_with_pool_limit(&raw, GlbCompression::Meshopt, 512).unwrap();
        let (sj, _, _) = assert_valid_pooled_layout(&split);
        let s_bvs = sj["bufferViews"].as_array().unwrap();
        assert!(s_bvs.len() > m_bvs.len(), "512-byte cap should split pooled chunks");
        for bv in s_bvs {
            assert!(
                bv["byteLength"].as_u64().unwrap() <= 512,
                "every chunk must stay <= 512 B, got {}",
                bv["byteLength"]
            );
        }
        assert_eq!(crate::glb::read_glb(&split).unwrap().meshes.len(), 50);

        // 5. Tiny 1-triangle mesh falls back to uncompressed pooled BVs (no meshopt overhead,
        //    normals stay standard SNORM8, NOT octahedral pre-filtered).
        let tiny_pos: Vec<u8> = [0.0f32, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0]
            .iter()
            .flat_map(|v| v.to_le_bytes())
            .collect();
        let tiny_nrm: Vec<u8> = [0.0f32, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0]
            .iter()
            .flat_map(|v| v.to_le_bytes())
            .collect();
        let tiny_idx: Vec<u8> = [0u16, 1, 2].iter().flat_map(|v| v.to_le_bytes()).collect();
        let mut tbin = Vec::new();
        let tp = push_aligned(&mut tbin, &tiny_pos);
        let tn = push_aligned(&mut tbin, &tiny_nrm);
        let ti = push_aligned(&mut tbin, &tiny_idx);
        let tiny_gltf = json!({
            "asset": {"version": "2.0"},
            "buffers": [{"byteLength": tbin.len()}],
            "bufferViews": [
                {"buffer": 0, "byteOffset": tp, "byteLength": tiny_pos.len(), "target": 34962},
                {"buffer": 0, "byteOffset": tn, "byteLength": tiny_nrm.len(), "target": 34962},
                {"buffer": 0, "byteOffset": ti, "byteLength": tiny_idx.len(), "target": 34963}
            ],
            "accessors": [
                {"bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3", "min": [0.0, 0.0, 0.0], "max": [1.0, 1.0, 0.0]},
                {"bufferView": 1, "componentType": 5126, "count": 3, "type": "VEC3"},
                {"bufferView": 2, "componentType": 5123, "count": 3, "type": "SCALAR"}
            ],
            "meshes": [{"primitives": [{"attributes": {"POSITION": 0, "NORMAL": 1}, "indices": 2}]}],
            "nodes": [{"mesh": 0}],
            "scenes": [{"nodes": [0]}],
            "scene": 0
        });
        let tiny_glb = assemble_glb(&tiny_gltf, &tbin).unwrap();
        let tiny_out = compress_glb(&tiny_glb, GlbCompression::Meshopt).unwrap();
        let (tj, _, _) = assert_valid_pooled_layout(&tiny_out);
        assert!(!has_meshopt_buffer_views(&tj), "tiny 3-vert mesh must skip meshopt overhead");
        let tiny_sg = crate::glb::read_glb(&tiny_out).unwrap();
        let tn0 = &tiny_sg.meshes[0].normals;
        assert!((tn0[0][2] - 1.0).abs() < 0.02, "fallback SNORM8 normal must be +Z, got {tn0:?}");

        // 6. P5a audit regressions:
        // (a) pool_glb_buffer_views preserves pre-existing meshopt & multi-buffer/URI GLBs verbatim.
        assert_eq!(
            pool_glb_buffer_views(&meshopt).unwrap(),
            meshopt,
            "pool_glb_buffer_views must never silently decompress meshopt assets"
        );
        let multi_buf = assemble_glb(
            &json!({
                "asset": {"version": "2.0"},
                "buffers": [{"byteLength": 12}, {"byteLength": 12, "uri": "ext.bin"}],
                "bufferViews": [{"buffer": 0, "byteOffset": 0, "byteLength": 12}],
                "accessors": [{"bufferView": 0, "componentType": 5126, "count": 1, "type": "VEC3"}]
            }),
            &[0u8; 12],
        )
        .unwrap();
        assert_eq!(pool_glb_buffer_views(&multi_buf).unwrap(), multi_buf);

        // (b) format_tag uniqueness across all glTF component types x comps x normalized and
        //     disjoint from canonical tags 0..=6.
        let mut seen_tags: HashSet<u8> = (0u8..=6).collect();
        for ct in [5120u64, 5121, 5122, 5123, 5125, 5126] {
            for comps in 1usize..=4 {
                for norm in [false, true] {
                    let t = raw_attr_format_tag(ct, comps, norm);
                    assert!(
                        seen_tags.insert(t),
                        "format_tag collision 0x{t:02x} for ct={ct} comps={comps} norm={norm}"
                    );
                }
            }
        }

        // (c) Custom extension accessor refs, bufferView.extensions, and dual-mode Draco are protected.
        let ext_gltf = json!({
            "asset": {"version": "2.0"},
            "buffers": [{"byteLength": tbin.len()}],
            "bufferViews": [
                {"buffer": 0, "byteOffset": tp, "byteLength": tiny_pos.len(), "target": 34962, "extensions": {"EXT_custom_bv": {"flag": 1}}},
                {"buffer": 0, "byteOffset": tn, "byteLength": tiny_nrm.len(), "target": 34962},
                {"buffer": 0, "byteOffset": ti, "byteLength": tiny_idx.len(), "target": 34963}
            ],
            "accessors": [
                {"bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3", "min": [0.0, 0.0, 0.0], "max": [1.0, 1.0, 0.0]},
                {"bufferView": 1, "componentType": 5126, "count": 3, "type": "VEC3"},
                {"bufferView": 2, "componentType": 5123, "count": 3, "type": "SCALAR"}
            ],
            "meshes": [{"primitives": [{"attributes": {"POSITION": 0, "NORMAL": 1}, "indices": 2, "extensions": {"KHR_draco_mesh_compression": {"bufferView": 2, "attributes": {"POSITION": 0}}}}]}],
            "nodes": [{"mesh": 0}],
            "extensions": {"EXT_custom_acc": {"accessor": 1}}
        });
        let ext_glb = assemble_glb(&ext_gltf, &tbin).unwrap();
        let ext_out = compress_glb(&ext_glb, GlbCompression::Meshopt).unwrap();
        let (ej, _) = parse_glb_chunks(&ext_out).unwrap();
        assert_eq!(ej["accessors"][0]["componentType"], 5126, "Draco POSITION kept float32");
        assert_eq!(ej["accessors"][1]["componentType"], 5126, "extension-ref NORMAL kept float32");
        assert!(ej["nodes"][0].get("scale").is_none(), "Draco node TRS untouched");
        assert!(ej["bufferViews"][0]["extensions"]["EXT_custom_bv"].is_object());

        // (d) Solo accessor larger than max_pool_bytes still packs cleanly without truncation.
        let tiny_cap = compress_glb_with_pool_limit(&raw, GlbCompression::Meshopt, 16).unwrap();
        let _ = assert_valid_pooled_layout(&tiny_cap);
        assert_eq!(crate::glb::read_glb(&tiny_cap).unwrap().meshes.len(), 50);

        // (e) u8 and u32 index accessors preserve exact componentType and bytes in pool_glb_buffer_views.
        let u8_idx = [0u8, 1, 2];
        let u32_idx: Vec<u8> = [0u32, 1, 2].iter().flat_map(|v| v.to_le_bytes()).collect();
        let mut ibin = Vec::new();
        let ip = push_aligned(&mut ibin, &tiny_pos);
        let i8o = push_aligned(&mut ibin, &u8_idx);
        let i32o = push_aligned(&mut ibin, &u32_idx);
        let idx_glb = assemble_glb(
            &json!({
                "asset": {"version": "2.0"},
                "buffers": [{"byteLength": ibin.len()}],
                "bufferViews": [
                    {"buffer": 0, "byteOffset": ip, "byteLength": tiny_pos.len(), "target": 34962},
                    {"buffer": 0, "byteOffset": i8o, "byteLength": u8_idx.len(), "target": 34963},
                    {"buffer": 0, "byteOffset": i32o, "byteLength": u32_idx.len(), "target": 34963}
                ],
                "accessors": [
                    {"bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3"},
                    {"bufferView": 1, "componentType": 5121, "count": 3, "type": "SCALAR"},
                    {"bufferView": 2, "componentType": 5125, "count": 3, "type": "SCALAR"}
                ],
                "meshes": [
                    {"primitives": [{"attributes": {"POSITION": 0}, "indices": 1}]},
                    {"primitives": [{"attributes": {"POSITION": 0}, "indices": 2}]}
                ]
            }),
            &ibin,
        )
        .unwrap();
        let idx_pooled = pool_glb_buffer_views(&idx_glb).unwrap();
        let (ij, ijbin, _) = assert_valid_pooled_layout(&idx_pooled);
        assert_eq!(ij["bufferViews"].as_array().unwrap().len(), 2);
        assert_eq!(ij["accessors"][1]["componentType"], 5121);
        assert_eq!(ij["accessors"][2]["componentType"], 5125);
        assert_eq!(
            read_accessor_u32(&ij["accessors"][1], ij["bufferViews"].as_array().unwrap(), &ijbin),
            Some(vec![0, 1, 2])
        );
        assert_eq!(
            read_accessor_u32(&ij["accessors"][2], ij["bufferViews"].as_array().unwrap(), &ijbin),
            Some(vec![0, 1, 2])
        );
    }

    fn decode_node_world_positions(gltf: &Value, bin: &[u8], node: &Value) -> Vec<[f32; 3]> {
        let mi = node["mesh"].as_u64().unwrap() as usize;
        let ai = gltf["meshes"][mi]["primitives"][0]["attributes"]["POSITION"].as_u64().unwrap()
            as usize;
        let acc = &gltf["accessors"][ai];
        let bvi = acc["bufferView"].as_u64().unwrap() as usize;
        let bv = &gltf["bufferViews"][bvi];
        let base = bv.get("byteOffset").and_then(Value::as_u64).unwrap_or(0) as usize
            + acc.get("byteOffset").and_then(Value::as_u64).unwrap_or(0) as usize;
        let count = acc["count"].as_u64().unwrap() as usize;
        let ct = acc["componentType"].as_u64().unwrap();
        let stride = bv
            .get("byteStride")
            .and_then(Value::as_u64)
            .map(|v| v as usize)
            .unwrap_or(if ct == 5122 { 8 } else { 12 });
        let t = node.get("translation").and_then(Value::as_array).map_or([0.0f32; 3], |a| {
            [
                a[0].as_f64().unwrap() as f32,
                a[1].as_f64().unwrap() as f32,
                a[2].as_f64().unwrap() as f32,
            ]
        });
        let q =
            node.get("rotation").and_then(Value::as_array).map_or([0.0f32, 0.0, 0.0, 1.0], |a| {
                [
                    a[0].as_f64().unwrap() as f32,
                    a[1].as_f64().unwrap() as f32,
                    a[2].as_f64().unwrap() as f32,
                    a[3].as_f64().unwrap() as f32,
                ]
            });
        let sc = node.get("scale").and_then(Value::as_array).map_or([1.0f32; 3], |a| {
            [
                a[0].as_f64().unwrap() as f32,
                a[1].as_f64().unwrap() as f32,
                a[2].as_f64().unwrap() as f32,
            ]
        });
        let mut out = Vec::with_capacity(count);
        for i in 0..count {
            let off = base + i * stride;
            let local = match ct {
                5122 => {
                    assert_eq!(acc["normalized"].as_bool(), Some(true));
                    let read = |k: usize| {
                        let v = i16::from_le_bytes([bin[off + k], bin[off + k + 1]]);
                        (v as f32 / 32767.0).max(-1.0)
                    };
                    [read(0), read(2), read(4)]
                }
                5126 => {
                    let read = |k: usize| {
                        f32::from_le_bytes([
                            bin[off + k],
                            bin[off + k + 1],
                            bin[off + k + 2],
                            bin[off + k + 3],
                        ])
                    };
                    [read(0), read(4), read(8)]
                }
                other => panic!("unexpected POSITION componentType {other}"),
            };
            let scaled = [local[0] * sc[0], local[1] * sc[1], local[2] * sc[2]];
            let rot = rotate_vec3_by_quat(scaled, q);
            out.push([t[0] + rot[0], t[1] + rot[1], t[2] + rot[2]]);
        }
        out
    }

    #[test]
    fn quantizes_transform_invariant_xr_extras_and_blocks_sensitive_ones() {
        let cases: Vec<(&str, Value, bool)> = vec![
            ("layer_nav", json!({"layer": "Floor 1", "navigable": "walkable"}), true),
            (
                "all_four_keys",
                json!({"layer": "Walls", "navigable": true, "collidable": true, "boundsIgnore": true}),
                true,
            ),
            (
                "walkthrough_top_flags",
                json!({"collidable": false, "walkable": true, "noCollide": true, "schemaVersion": 1}),
                true,
            ),
            (
                "walkthrough_nested",
                json!({"walkthrough": {"walkable": true, "noCollide": false, "collidable": false, "navigable": {"mode": "blocked"}}}),
                true,
            ),
            ("null_sensitive_key", json!({"layer": "Trim", "grab": null}), true),
            ("empty_xr", json!({}), true),
            ("null_xr", Value::Null, true),
            ("grab", json!({"grab": true}), false),
            ("layer_plus_physics", json!({"layer": "Doors", "physics": "dynamic"}), false),
            ("layer_plus_collider", json!({"layer": "Walls", "collider": "box"}), false),
            ("planar_mirror", json!({"planarMirror": {"normal": [0, 0, 1]}}), false),
            ("billboard", json!({"layer": "Props", "billboard": true}), false),
            ("walkthrough_unknown", json!({"walkthrough": {"unknownFlag": true}}), false),
            ("collidable_object", json!({"collidable": {"offset": [0, 1, 0]}}), false),
            (
                "navigable_extra_key",
                json!({"navigable": {"mode": "walkable", "offset": [1, 0, 0]}}),
                false,
            ),
            ("layer_non_string", json!({"layer": 123}), false),
            ("non_object_xr", json!(true), false),
        ];

        let verts = [[1.0f32, 0.0, 2.0], [5.0, 0.0, 2.0], [3.0, 4.0, 6.0]];
        let pos_bytes: Vec<u8> = verts.iter().flatten().flat_map(|v| v.to_le_bytes()).collect();
        let idx_bytes: Vec<u8> = [0u16, 1, 2].iter().flat_map(|v| v.to_le_bytes()).collect();
        let node_t = [10.0f32, 2.5, -4.0];

        let mut bin = Vec::new();
        let mut bvs = Vec::new();
        let mut accs = Vec::new();
        let mut meshes = Vec::new();
        let mut nodes = Vec::new();
        let mut scene_nodes = Vec::new();

        for (i, (name, xr_val, _)) in cases.iter().enumerate() {
            let po = push_aligned(&mut bin, &pos_bytes);
            let pbv = bvs.len();
            bvs.push(json!({"buffer": 0, "byteOffset": po, "byteLength": pos_bytes.len(), "target": 34962}));
            let io = push_aligned(&mut bin, &idx_bytes);
            let ibv = bvs.len();
            bvs.push(json!({"buffer": 0, "byteOffset": io, "byteLength": idx_bytes.len(), "target": 34963}));
            let pa = accs.len();
            accs.push(json!({
                "bufferView": pbv, "componentType": 5126, "count": 3, "type": "VEC3",
                "min": [1.0, 0.0, 2.0], "max": [5.0, 4.0, 6.0]
            }));
            let ia = accs.len();
            accs.push(
                json!({"bufferView": ibv, "componentType": 5123, "count": 3, "type": "SCALAR"}),
            );
            meshes.push(json!({"primitives": [{"attributes": {"POSITION": pa}, "indices": ia}]}));
            nodes.push(json!({
                "name": name,
                "mesh": i,
                "translation": [node_t[0], node_t[1], node_t[2]],
                "extras": {"xr": xr_val}
            }));
            scene_nodes.push(i);
        }

        let raw = assemble_glb(
            &json!({
                "asset": {"version": "2.0"},
                "scene": 0,
                "scenes": [{"nodes": scene_nodes}],
                "nodes": nodes,
                "meshes": meshes,
                "accessors": accs,
                "bufferViews": bvs,
                "buffers": [{"byteLength": bin.len()}]
            }),
            &bin,
        )
        .unwrap();

        for mode in [GlbCompression::Quantize, GlbCompression::Meshopt] {
            let compressed = compress_glb(&raw, mode).unwrap();
            let decoded = decompress_meshopt_glb(&compressed).unwrap();
            let (gltf, dbin) = parse_glb_chunks(&decoded).unwrap();
            for (i, (name, xr_val, expect_quantized)) in cases.iter().enumerate() {
                let node = &gltf["nodes"][i];
                let mi = node["mesh"].as_u64().unwrap() as usize;
                let pa = gltf["meshes"][mi]["primitives"][0]["attributes"]["POSITION"]
                    .as_u64()
                    .unwrap() as usize;
                let ct = gltf["accessors"][pa]["componentType"].as_u64().unwrap();
                assert_eq!(
                    &node["extras"]["xr"], xr_val,
                    "{mode:?} case '{name}' altered extras.xr"
                );
                if *expect_quantized {
                    assert_eq!(ct, 5122, "{mode:?} case '{name}' should quantize to INT16");
                    assert_eq!(gltf["accessors"][pa]["normalized"].as_bool(), Some(true));
                    let world = decode_node_world_positions(&gltf, &dbin, node);
                    for (got, orig) in world.iter().zip(verts.iter()) {
                        for a in 0..3 {
                            let expected = orig[a] + node_t[a];
                            assert!(
                                (got[a] - expected).abs() < 1e-3,
                                "{mode:?} case '{name}' axis {a}: got {} vs expected {}",
                                got[a],
                                expected
                            );
                        }
                    }
                } else {
                    assert_eq!(ct, 5126, "{mode:?} case '{name}' must stay FLOAT32");
                    assert!(
                        node.get("scale").is_none(),
                        "{mode:?} case '{name}' must not alter node scale"
                    );
                    let got_t = node["translation"].as_array().unwrap();
                    for a in 0..3 {
                        assert!((got_t[a].as_f64().unwrap() as f32 - node_t[a]).abs() < 1e-6);
                    }
                }
            }
        }
    }

    #[test]
    fn batch_static_merge_promoted_xr_extras_quantize_to_int16() {
        let pos: Vec<u8> = [0.0f32, 0.0, 0.0, 2.0, 0.0, 0.0, 1.0, 1.5, 2.5]
            .iter()
            .flat_map(|v| v.to_le_bytes())
            .collect();
        let idx: Vec<u8> = [0u16, 1, 2].iter().flat_map(|v| v.to_le_bytes()).collect();
        let mut bin = Vec::new();
        let po = push_aligned(&mut bin, &pos);
        let io = push_aligned(&mut bin, &idx);
        let raw = assemble_glb(
            &json!({
                "asset": {"version": "2.0"},
                "scene": 0,
                "scenes": [{"nodes": [0, 3]}],
                "materials": [{"name": "MatA", "pbrMetallicRoughness": {"baseColorFactor": [1, 1, 1, 1]}}],
                "nodes": [
                    {
                        "name": "Floor1Group",
                        "children": [1, 2],
                        "extras": {
                            "xr": {
                                "layer": "Floor 1",
                                "navigable": "walkable",
                                "collidable": false,
                                "boundsIgnore": true,
                                "walkable": true,
                                "noCollide": false
                            }
                        }
                    },
                    {"mesh": 0, "translation": [2.0, 0.0, 1.0]},
                    {"mesh": 0, "translation": [5.0, 1.5, 2.5]},
                    {
                        "name": "BlockedGroup",
                        "children": [4, 5],
                        "extras": {
                            "xr": {
                                "layer": "Site",
                                "walkthrough": {"navigable": "blocked", "noCollide": true}
                            }
                        }
                    },
                    {"mesh": 0, "translation": [-8.0, 0.0, 4.0]},
                    {"mesh": 0, "translation": [-5.0, 1.0, 6.0]}
                ],
                "meshes": [{"primitives": [{"attributes": {"POSITION": 0}, "indices": 1, "material": 0}]}],
                "accessors": [
                    {"bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3", "min": [0, 0, 0], "max": [2, 1.5, 2.5]},
                    {"bufferView": 1, "componentType": 5123, "count": 3, "type": "SCALAR"}
                ],
                "bufferViews": [
                    {"buffer": 0, "byteOffset": po, "byteLength": pos.len(), "target": 34962},
                    {"buffer": 0, "byteOffset": io, "byteLength": idx.len(), "target": 34963}
                ],
                "buffers": [{"byteLength": bin.len()}]
            }),
            &bin,
        )
        .unwrap();

        let (batched, stats) =
            crate::mesh_batch::batch_static_glb(&raw, crate::mesh_batch::BatchStaticMode::Merge)
                .unwrap();
        assert_eq!(stats.output_batches, 2, "expected 2 merged Batch_* nodes");
        let (bj, bbin) = parse_glb_chunks(&batched).unwrap();
        let ref_batches: HashMap<String, (Value, Vec<[f32; 3]>)> = bj["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|n| n["name"].as_str().is_some_and(|s| s.starts_with("Batch_")))
            .map(|n| {
                (
                    n["name"].as_str().unwrap().to_string(),
                    (n["extras"]["xr"].clone(), decode_node_world_positions(&bj, &bbin, n)),
                )
            })
            .collect();
        assert_eq!(ref_batches.len(), 2);

        for mode in [GlbCompression::Quantize, GlbCompression::Meshopt] {
            let compressed = compress_glb(&batched, mode).unwrap();
            let decoded = decompress_meshopt_glb(&compressed).unwrap();
            let (cj, cbin) = parse_glb_chunks(&decoded).unwrap();
            let mut checked = 0usize;
            for node in cj["nodes"].as_array().unwrap() {
                let Some(name) = node["name"].as_str().filter(|s| s.starts_with("Batch_")) else {
                    continue;
                };
                let (ref_xr, ref_pos) = ref_batches.get(name).expect("matching batch");
                assert_eq!(&node["extras"]["xr"], ref_xr);
                let mi = node["mesh"].as_u64().unwrap() as usize;
                let pa = cj["meshes"][mi]["primitives"][0]["attributes"]["POSITION"]
                    .as_u64()
                    .unwrap() as usize;
                assert_eq!(
                    cj["accessors"][pa]["componentType"].as_u64(),
                    Some(5122),
                    "{mode:?} {name} POSITION should quantize to INT16"
                );
                assert_eq!(cj["accessors"][pa]["normalized"].as_bool(), Some(true));
                let scale = node["scale"][0].as_f64().unwrap() as f32;
                let tol = (scale / 32767.0) + 1e-5;
                let got_pos = decode_node_world_positions(&cj, &cbin, node);
                assert_eq!(got_pos.len(), ref_pos.len());
                for (g, r) in got_pos.iter().zip(ref_pos.iter()) {
                    for a in 0..3 {
                        assert!(
                            (g[a] - r[a]).abs() <= tol,
                            "{mode:?} {name} axis {a}: got {} vs {} (tol {})",
                            g[a],
                            r[a],
                            tol
                        );
                    }
                }
                checked += 1;
            }
            assert_eq!(checked, 2);
        }
    }
}
