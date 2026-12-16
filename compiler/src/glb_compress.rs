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
use std::collections::{HashMap, HashSet};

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

fn parse_glb_chunks(glb: &[u8]) -> Result<(Value, Vec<u8>), String> {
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

fn assemble_glb(gltf: &Value, bin: &[u8]) -> Result<Vec<u8>, String> {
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

fn read_accessor_f32(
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
    if bv.get("buffer").and_then(Value::as_u64).unwrap_or(0) != 0 {
        return None;
    }
    let bv_off = usize::try_from(bv.get("byteOffset").and_then(Value::as_u64).unwrap_or(0)).ok()?;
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
        if last > bin.len() {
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
                5125 => u32::from_le_bytes([bin[o], bin[o + 1], bin[o + 2], bin[o + 3]]) as f32,
                5126 => f32::from_le_bytes([bin[o], bin[o + 1], bin[o + 2], bin[o + 3]]),
                _ => return None,
            };
            out.push(v);
        }
    }
    Some(out)
}

fn read_accessor_u32(acc: &Value, bvs: &[Value], bin: &[u8]) -> Option<Vec<u32>> {
    if acc.get("sparse").is_some() {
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
    if bv.get("buffer").and_then(Value::as_u64).unwrap_or(0) != 0 {
        return None;
    }
    let bv_off = usize::try_from(bv.get("byteOffset").and_then(Value::as_u64).unwrap_or(0)).ok()?;
    let acc_off =
        usize::try_from(acc.get("byteOffset").and_then(Value::as_u64).unwrap_or(0)).ok()?;
    let start = bv_off.checked_add(acc_off)?;
    let end = start.checked_add(count.checked_mul(csize)?)?;
    if end > bin.len() {
        return None;
    }
    let mut out = Vec::with_capacity(count);
    for i in 0..count {
        let o = start + i * csize;
        let v = match comp_type {
            5121 => bin[o] as u32,
            5123 => u16::from_le_bytes([bin[o], bin[o + 1]]) as u32,
            5125 => u32::from_le_bytes([bin[o], bin[o + 1], bin[o + 2], bin[o + 3]]),
            _ => unreachable!(),
        };
        out.push(v);
    }
    Some(out)
}

fn push_aligned(buf: &mut Vec<u8>, data: &[u8]) -> usize {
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

fn remove_extension(gltf: &mut Value, list_key: &str, ext_name: &str) {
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

fn has_meshopt_buffer_views(gltf: &Value) -> bool {
    gltf.get("bufferViews").and_then(Value::as_array).is_some_and(|bvs| {
        bvs.iter().any(|bv| {
            bv.get("extensions").is_some_and(|e| {
                e.get("EXT_meshopt_compression").is_some()
                    || e.get("KHR_meshopt_compression").is_some()
            })
        })
    })
}

/// Recompresses stored (uncompressed) PNGs with the shared Rust DEFLATE encoder
/// (`crate::kernels::recompress_stored_png`) and moves every base64 `data:image/*` URI image into
/// the BIN chunk as a `bufferView` image (~25% smaller than base64), matching the layout
/// `sceneToGLB` emits on every platform. Handles both `images[*].uri` and `bufferView` PNGs.
/// Returns the input bytes untouched when nothing changes or the GLB layout can't be repacked
/// safely (multi-buffer, meshopt, or overlapping bufferViews).
pub fn recompress_glb_png_uris(glb: Vec<u8>) -> Vec<u8> {
    let Ok((mut gltf, bin)) = parse_glb_chunks(&glb) else {
        return glb;
    };
    match repack_glb_images(&mut gltf, &bin) {
        Some(new_bin) => assemble_glb(&gltf, &new_bin).unwrap_or(glb),
        None => glb,
    }
}

/// Rewrites `gltf` / `bin` in place: recompresses stored PNG bufferViews and URIs and appends URI
/// images as new bufferViews. Returns the new BIN, or `None` when unchanged or not repackable.
fn repack_glb_images(gltf: &mut Value, bin: &[u8]) -> Option<Vec<u8>> {
    let images = gltf.get("images").and_then(Value::as_array)?.clone();
    if images.is_empty() {
        return None;
    }
    if let Some(bufs) = gltf.get("buffers").and_then(Value::as_array) {
        if bufs.len() > 1 || bufs.first().is_some_and(|b| b.get("uri").is_some()) {
            return None;
        }
    }
    let views = gltf.get("bufferViews").and_then(Value::as_array).cloned().unwrap_or_default();
    // Every existing view must live disjointly inside buffer 0 to be safely repacked.
    let mut order: Vec<usize> = (0..views.len()).collect();
    let off_of = |v: &Value| v.get("byteOffset").and_then(Value::as_u64).unwrap_or(0) as usize;
    let len_of = |v: &Value| v.get("byteLength").and_then(Value::as_u64).map(|n| n as usize);
    order.sort_by_key(|&i| off_of(&views[i]));
    let mut end = 0usize;
    for &i in &order {
        let v = &views[i];
        let len = len_of(v)?;
        let off = off_of(v);
        if v.get("buffer").and_then(Value::as_u64).unwrap_or(0) != 0
            || v.get("extensions").is_some()
            || off < end
            || off.checked_add(len)? > bin.len()
        {
            return None;
        }
        end = off + len;
    }

    let mut replaced: HashMap<usize, Vec<u8>> = HashMap::new();
    // Unique URI payloads (mime, bytes) and (image index, payload index) assignments.
    let mut payloads: Vec<(String, Vec<u8>)> = Vec::new();
    let mut assigned: Vec<(usize, usize)> = Vec::new();
    let mut uri_cache: HashMap<String, usize> = HashMap::new();
    // Never mutate a bufferView that is also referenced by accessors, extensions, or non-PNG images.
    let mut non_png_bvs: HashSet<usize> = HashSet::new();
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
        if img.get("mimeType").and_then(Value::as_str) != Some("image/png") {
            if let Some(bvi) = img.get("bufferView").and_then(Value::as_u64) {
                non_png_bvs.insert(bvi as usize);
            }
        }
    }
    let mut seen_png_bvs: HashSet<usize> = HashSet::new();
    for (ii, img) in images.iter().enumerate() {
        if let Some(uri) = img.get("uri").and_then(Value::as_str) {
            let Some(rest) = uri.strip_prefix("data:") else { continue };
            let Some((mime, b64)) = rest.split_once(";base64,") else { continue };
            let mime = match mime.to_ascii_lowercase().as_str() {
                "image/png" => "image/png",
                "image/jpeg" | "image/jpg" => "image/jpeg",
                "image/webp" => "image/webp",
                "image/ktx2" => "image/ktx2",
                _ => continue,
            };
            if let Some(&prev) = uri_cache.get(uri) {
                assigned.push((ii, prev));
                continue;
            }
            let Some(mut bytes) = crate::kernels::decode_base64_str(
                b64,
                crate::constants::active_limits().max_heap_bytes,
            ) else {
                continue;
            };
            if mime == "image/png" {
                if let Some(packed) =
                    crate::kernels::optimize_png_level(&bytes, crate::kernels::TEXTURE_PNG_LEVEL)
                {
                    bytes = packed;
                }
            }
            uri_cache.insert(uri.to_string(), payloads.len());
            assigned.push((ii, payloads.len()));
            payloads.push((mime.to_string(), bytes));
        } else if img.get("mimeType").and_then(Value::as_str) == Some("image/png") {
            let Some(bvi) = img.get("bufferView").and_then(Value::as_u64).map(|n| n as usize)
            else {
                continue;
            };
            if non_png_bvs.contains(&bvi) || !seen_png_bvs.insert(bvi) {
                continue;
            }
            let Some(v) = views.get(bvi) else { continue };
            let (off, len) = (off_of(v), len_of(v)?);
            if let Some(packed) = crate::kernels::optimize_png_level(
                &bin[off..off + len],
                crate::kernels::TEXTURE_PNG_LEVEL,
            ) {
                replaced.insert(bvi, packed);
            }
        }
    }
    if replaced.is_empty() && assigned.is_empty() {
        return None;
    }

    let mut new_views = views.clone();
    let mut new_bin: Vec<u8> = Vec::with_capacity(bin.len());
    for &i in &order {
        let v = &views[i];
        let (off, len) = (off_of(v), len_of(v)?);
        let data: &[u8] = replaced.get(&i).map(Vec::as_slice).unwrap_or(&bin[off..off + len]);
        let new_off = push_aligned(&mut new_bin, data);
        if let Some(obj) = new_views[i].as_object_mut() {
            obj.insert("byteOffset".to_string(), json!(new_off));
            obj.insert("byteLength".to_string(), json!(data.len()));
        }
    }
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
    obj.insert("buffers".to_string(), json!([{ "byteLength": new_bin.len() }]));
    Some(new_bin)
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

/// Recursively collects all `"bufferView": <u64>` references anywhere in `val` (excluding
/// top-level `"accessors"` and `"bufferViews"` which are handled explicitly).
fn collect_extra_buffer_views(val: &Value, out: &mut HashSet<usize>) {
    match val {
        Value::Array(arr) => {
            for v in arr {
                collect_extra_buffer_views(v, out);
            }
        }
        Value::Object(map) => {
            for (k, v) in map {
                if k == "bufferView" {
                    if let Some(idx) = v.as_u64() {
                        out.insert(idx as usize);
                    }
                } else {
                    collect_extra_buffer_views(v, out);
                }
            }
        }
        _ => {}
    }
}

/// Recursively remaps all `"bufferView": <u64>` references in `val` according to `remap`.
fn remap_extra_buffer_views(val: &mut Value, remap: &HashMap<usize, usize>) {
    match val {
        Value::Array(arr) => {
            for v in arr.iter_mut() {
                remap_extra_buffer_views(v, remap);
            }
        }
        Value::Object(map) => {
            for (k, v) in map.iter_mut() {
                if k == "bufferView" {
                    if let Some(old_bvi) = v.as_u64().map(|x| x as usize) {
                        if let Some(&ni) = remap.get(&old_bvi) {
                            *v = json!(ni);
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
}

/// Applies built-in `KHR_mesh_quantization` and/or `EXT_meshopt_compression` (plus stored PNG
/// DEFLATE recompression) to a glTF 2.0 binary (`.glb`).
pub fn compress_glb(glb: &[u8], mode: GlbCompression) -> Result<Vec<u8>, String> {
    if mode == GlbCompression::None {
        return Ok(glb.to_vec());
    }

    // If the input already has meshopt bufferViews, decode first so compression is idempotent.
    let base_owned;
    let src_glb =
        if parse_glb_chunks(glb).map(|(g, _)| has_meshopt_buffer_views(&g)).unwrap_or(false) {
            base_owned = decompress_meshopt_glb(glb)?;
            &base_owned[..]
        } else {
            glb
        };

    let (mut gltf, bin) = parse_glb_chunks(src_glb)?;
    let old_bvs = gltf.get("bufferViews").and_then(Value::as_array).cloned().unwrap_or_default();
    let old_accs = gltf.get("accessors").and_then(Value::as_array).cloned().unwrap_or_default();
    fn png_data_uri_b64(uri: &str) -> Option<&str> {
        let rest = uri.strip_prefix("data:")?;
        let (mime, b64) = rest.split_once(";base64,")?;
        mime.eq_ignore_ascii_case("image/png").then_some(b64)
    }
    let has_png_images = gltf.get("images").and_then(Value::as_array).is_some_and(|imgs| {
        imgs.iter().any(|im| {
            im.get("mimeType").and_then(Value::as_str) == Some("image/png")
                || im
                    .get("uri")
                    .and_then(Value::as_str)
                    .is_some_and(|u| png_data_uri_b64(u).is_some())
        })
    });
    if (old_accs.is_empty() || old_bvs.is_empty()) && !has_png_images {
        return Ok(src_glb.to_vec());
    }

    // 1. Optimize PNG data URIs in `images[*].uri` at level 9 (RGB8/Gray8 + adaptive filter).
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
        let has_xr_extras = node.get("extras").and_then(|e| e.get("xr")).is_some();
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
            if has_targets || !is_tris {
                unsafe_meshes.insert(mi);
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
                let max_idx = indices.iter().copied().max().unwrap_or(0);
                let (comp_type, stride, raw) = if max_idx <= 65534 {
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
                };
                if let Some(obj) = new_accs[ai].as_object_mut() {
                    obj.insert("byteOffset".to_string(), json!(0));
                    obj.insert("componentType".to_string(), json!(comp_type));
                    obj.remove("normalized");
                }
                let meshopt_mode =
                    if mode == GlbCompression::Meshopt && is_tris && count.is_multiple_of(3) {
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
                    },
                );
            }
            continue;
        }

        // Attribute accessor
        let Some((sem, target)) = mesh_attr_accessors.get(&ai) else {
            continue;
        };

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
                            meshopt_mode: (mode == GlbCompression::Meshopt).then_some("ATTRIBUTES"),
                            meshopt_filter: None,
                            meshopt_stride: 8,
                        },
                    );
                    continue;
                }
            }
            // Fallback for unsafe or already-quantized POSITION: preserve its componentType and
            // allow meshopt ATTRIBUTES compression without corrupting metadata.
            if mode == GlbCompression::Meshopt {
                let comp_type = acc.get("componentType").and_then(Value::as_u64);
                if comp_type == Some(5126) {
                    if let Some(vals) = read_accessor_f32(acc, &old_bvs, &bin, 3) {
                        let mut raw = Vec::with_capacity(count * 12);
                        for v in &vals {
                            raw.extend_from_slice(&v.to_le_bytes());
                        }
                        if let Some(obj) = new_accs[ai].as_object_mut() {
                            obj.insert("byteOffset".to_string(), json!(0));
                        }
                        replaced_accessors.insert(
                            ai,
                            PendingBv {
                                raw,
                                meshopt_pre_filtered: None,
                                byte_stride: Some(12),
                                target: *target,
                                count,
                                meshopt_mode: Some("ATTRIBUTES"),
                                meshopt_filter: None,
                                meshopt_stride: 12,
                            },
                        );
                    }
                } else if comp_type == Some(5122) || comp_type == Some(5123) {
                    // Already quantized 16-bit VEC3 POSITION (stride 8): repack at 8-byte stride
                    // for meshopt ATTRIBUTES without changing componentType or normalized flags.
                    if let Some(bv_idx) =
                        acc.get("bufferView").and_then(Value::as_u64).map(|v| v as usize)
                    {
                        if let Some(bv) = old_bvs.get(bv_idx) {
                            if bv.get("buffer").and_then(Value::as_u64).unwrap_or(0) == 0 {
                                let bv_off =
                                    bv.get("byteOffset").and_then(Value::as_u64).unwrap_or(0)
                                        as usize;
                                let acc_off =
                                    acc.get("byteOffset").and_then(Value::as_u64).unwrap_or(0)
                                        as usize;
                                let stride =
                                    bv.get("byteStride").and_then(Value::as_u64).unwrap_or(6)
                                        as usize;
                                if stride >= 6 {
                                    let start = bv_off.saturating_add(acc_off);
                                    let needed =
                                        (count - 1).saturating_mul(stride).saturating_add(6);
                                    if start.checked_add(needed).is_some_and(|end| end <= bin.len())
                                    {
                                        let mut raw = Vec::with_capacity(count * 8);
                                        for i in 0..count {
                                            let o = start + i * stride;
                                            raw.extend_from_slice(&bin[o..o + 6]);
                                            raw.extend_from_slice(&[0, 0]);
                                        }
                                        if let Some(obj) = new_accs[ai].as_object_mut() {
                                            obj.insert("byteOffset".to_string(), json!(0));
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
                                                meshopt_mode: Some("ATTRIBUTES"),
                                                meshopt_filter: None,
                                                meshopt_stride: 8,
                                            },
                                        );
                                    }
                                }
                            }
                        }
                    }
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
                let oct_pre =
                    (mode == GlbCompression::Meshopt).then(|| meshopt::encode_octahedral_8(&vals));
                replaced_accessors.insert(
                    ai,
                    PendingBv {
                        raw,
                        meshopt_pre_filtered: oct_pre,
                        byte_stride: Some(4),
                        target: *target,
                        count,
                        meshopt_mode: (mode == GlbCompression::Meshopt).then_some("ATTRIBUTES"),
                        meshopt_filter: (mode == GlbCompression::Meshopt).then_some("OCTAHEDRAL"),
                        meshopt_stride: 4,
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
                            meshopt_mode: (mode == GlbCompression::Meshopt).then_some("ATTRIBUTES"),
                            meshopt_filter: None,
                            meshopt_stride: 4,
                        },
                    );
                } else if mode == GlbCompression::Meshopt {
                    let mut raw = Vec::with_capacity(count * 8);
                    for &v in &vals {
                        raw.extend_from_slice(&v.to_le_bytes());
                    }
                    if let Some(obj) = new_accs[ai].as_object_mut() {
                        obj.insert("byteOffset".to_string(), json!(0));
                    }
                    replaced_accessors.insert(
                        ai,
                        PendingBv {
                            raw,
                            meshopt_pre_filtered: None,
                            byte_stride: Some(8),
                            target: *target,
                            count,
                            meshopt_mode: Some("ATTRIBUTES"),
                            meshopt_filter: None,
                            meshopt_stride: 8,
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
                                meshopt_mode: (mode == GlbCompression::Meshopt)
                                    .then_some("ATTRIBUTES"),
                                meshopt_filter: None,
                                meshopt_stride: 4,
                            },
                        );
                    }
                }
            }
        }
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
        if let Some(sp) = acc.get("sparse") {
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
            if img.get("mimeType").and_then(Value::as_str) != Some("image/png") {
                if let Some(bvi) = img.get("bufferView").and_then(Value::as_u64) {
                    kept_old_bvs.insert(bvi as usize);
                }
            }
        }
    }
    let non_png_bvs = kept_old_bvs.clone();
    let mut image_png_bvs: HashSet<usize> = HashSet::new();
    if let Some(images) = gltf.get("images").and_then(Value::as_array) {
        for img in images.iter() {
            if img.get("mimeType").and_then(Value::as_str) == Some("image/png") {
                if let Some(bvi) = img.get("bufferView").and_then(Value::as_u64) {
                    let bvi = bvi as usize;
                    kept_old_bvs.insert(bvi);
                    if !non_png_bvs.contains(&bvi) {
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
        let off = bv.get("byteOffset").and_then(Value::as_u64).unwrap_or(0) as usize;
        let len = bv.get("byteLength").and_then(Value::as_u64).unwrap_or(0) as usize;
        if off.checked_add(len).is_none_or(|e| e > bin.len()) {
            return Err(format!("bufferView[{}] out of bounds", old_bvi));
        }
        let slice = &bin[off..off + len];
        let recompressed = if image_png_bvs.contains(&old_bvi) {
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
        if let Some(sp) = acc.get_mut("sparse").and_then(Value::as_object_mut) {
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
    if let Some(root_map) = gltf.as_object_mut() {
        for (k, v) in root_map.iter_mut() {
            if k != "accessors" && k != "bufferViews" {
                remap_extra_buffer_views(v, &old_to_new_bv);
            }
        }
    }

    // 7. Append replaced accessors (with optional EXT_meshopt_compression).
    let mut fallback_offset = 0usize;
    let mut used_meshopt = false;

    let mut replaced_keys: Vec<usize> = replaced_accessors.keys().copied().collect();
    replaced_keys.sort_unstable();

    for ai in replaced_keys {
        let pending = &replaced_accessors[&ai];
        let mut compressed_stream: Option<(Vec<u8>, &'static str, Option<&'static str>)> = None;

        if let Some(m_mode) = pending.meshopt_mode {
            let encoded = match m_mode {
                "ATTRIBUTES" => {
                    let src = pending.meshopt_pre_filtered.as_deref().unwrap_or(&pending.raw);
                    meshopt::encode_vertex_buffer(src, pending.count, pending.meshopt_stride).ok()
                }
                "TRIANGLES" => meshopt::encode_index_buffer(
                    &pending.raw,
                    pending.count,
                    pending.meshopt_stride,
                )
                .ok(),
                _ => None,
            };
            if let Some(enc) = encoded {
                if enc.len() < pending.raw.len() {
                    compressed_stream = Some((enc, m_mode, pending.meshopt_filter));
                }
            }
        }

        let new_bv_idx = new_bvs.len();
        if let Some((enc, m_mode, m_filter)) = compressed_stream {
            used_meshopt = true;
            let bin_off = push_aligned(&mut new_bin, &enc);
            while !fallback_offset.is_multiple_of(4) {
                fallback_offset += 1;
            }
            let fb_off = fallback_offset;
            fallback_offset += pending.raw.len();

            let mut ext_obj = Map::new();
            ext_obj.insert("buffer".to_string(), json!(0));
            ext_obj.insert("byteOffset".to_string(), json!(bin_off));
            ext_obj.insert("byteLength".to_string(), json!(enc.len()));
            ext_obj.insert("byteStride".to_string(), json!(pending.meshopt_stride));
            ext_obj.insert("count".to_string(), json!(pending.count));
            ext_obj.insert("mode".to_string(), json!(m_mode));
            if let Some(f) = m_filter {
                ext_obj.insert("filter".to_string(), json!(f));
            }

            let mut bv_obj = Map::new();
            bv_obj.insert("buffer".to_string(), json!(1));
            bv_obj.insert("byteOffset".to_string(), json!(fb_off));
            bv_obj.insert("byteLength".to_string(), json!(pending.raw.len()));
            if let Some(bs) = pending.byte_stride {
                bv_obj.insert("byteStride".to_string(), json!(bs));
            }
            if let Some(t) = pending.target {
                bv_obj.insert("target".to_string(), json!(t));
            }
            bv_obj.insert(
                "extensions".to_string(),
                json!({ "EXT_meshopt_compression": Value::Object(ext_obj) }),
            );
            new_bvs.push(Value::Object(bv_obj));
        } else {
            let bin_off = push_aligned(&mut new_bin, &pending.raw);
            let mut bv_obj = Map::new();
            bv_obj.insert("buffer".to_string(), json!(0));
            bv_obj.insert("byteOffset".to_string(), json!(bin_off));
            bv_obj.insert("byteLength".to_string(), json!(pending.raw.len()));
            if let Some(bs) = pending.byte_stride {
                bv_obj.insert("byteStride".to_string(), json!(bs));
            }
            if let Some(t) = pending.target {
                bv_obj.insert("target".to_string(), json!(t));
            }
            new_bvs.push(Value::Object(bv_obj));
        }

        new_accs[ai]["bufferView"] = json!(new_bv_idx);
    }

    // 8. Finalize buffers, bufferViews, accessors, and extension declarations.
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

    assemble_glb(&gltf, &new_bin)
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
}
