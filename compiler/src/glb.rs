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

//! Pure Rust glTF 2.0 Binary (`.glb`) Reader (`read_glb`) for spatial linting and headless
//! rasterization (`three-live-cli`). Scene-to-GLB serialization is unified on TypeScript
//! (`three-convert.ts::sceneToGLB`).

use crate::scene::SceneGraph;

const GLB_MAGIC: u32 = 0x46546C67; // "glTF"
const GLB_VERSION: u32 = 2;
const CHUNK_TYPE_JSON: u32 = 0x4E4F534A; // "JSON"
const CHUNK_TYPE_BIN: u32 = 0x004E4942; // "BIN\0"

#[inline]
fn sanitize_finite(val: f32, fallback: f32) -> f32 {
    if val.is_finite() {
        val
    } else {
        fallback
    }
}

/// De-normalizes a glTF 2.0 (§3.7.2.1) integer accessor value (e.g.
/// `KHR_mesh_quantization` vertex components or `accessor.min`/`max` when
/// `normalized == true`).
#[inline]
pub fn denormalize_accessor_value(value: f64, component_type: u64, normalized: bool) -> f64 {
    if !normalized {
        return value;
    }
    match component_type {
        5120 => (value / 127.0).max(-1.0),   // BYTE (Int8)
        5121 => value / 255.0,               // UNSIGNED_BYTE (Uint8)
        5122 => (value / 32767.0).max(-1.0), // SHORT (Int16)
        5123 => value / 65535.0,             // UNSIGNED_SHORT (Uint16)
        5125 => value / 4_294_967_295.0,     // UNSIGNED_INT (Uint32)
        _ => value,
    }
}

/// Composes a column-major 4x4 matrix from `(translation, rotation_quat, scale)`.
fn compose_mat4(t: [f32; 3], q: [f32; 4], s: [f32; 3]) -> [f32; 16] {
    let (x, y, z, w) = (q[0], q[1], q[2], q[3]);
    let len = (x * x + y * y + z * z + w * w).sqrt();
    let (x, y, z, w) = if len > 1e-8 && len.is_finite() {
        (x / len, y / len, z / len, w / len)
    } else {
        (0.0, 0.0, 0.0, 1.0)
    };
    let (x2, y2, z2) = (x + x, y + y, z + z);
    let (xx, xy, xz) = (x * x2, x * y2, x * z2);
    let (yy, yz, zz) = (y * y2, y * z2, z * z2);
    let (wx, wy, wz) = (w * x2, w * y2, w * z2);
    [
        (1.0 - (yy + zz)) * s[0],
        (xy + wz) * s[0],
        (xz - wy) * s[0],
        0.0,
        (xy - wz) * s[1],
        (1.0 - (xx + zz)) * s[1],
        (yz + wx) * s[1],
        0.0,
        (xz + wy) * s[2],
        (yz - wx) * s[2],
        (1.0 - (xx + yy)) * s[2],
        0.0,
        t[0],
        t[1],
        t[2],
        1.0,
    ]
}

/// Decomposes a column-major 4x4 matrix into `(translation, rotation_quat, scale)`.
fn decompose_mat4(m: &[f32]) -> ([f32; 3], [f32; 4], [f32; 3]) {
    if m.len() < 16 {
        return ([0.0, 0.0, 0.0], [0.0, 0.0, 0.0, 1.0], [1.0, 1.0, 1.0]);
    }
    let tx = sanitize_finite(m[12], 0.0);
    let ty = sanitize_finite(m[13], 0.0);
    let tz = sanitize_finite(m[14], 0.0);

    let m00 = sanitize_finite(m[0], 1.0);
    let m01 = sanitize_finite(m[1], 0.0);
    let m02 = sanitize_finite(m[2], 0.0);
    let m10 = sanitize_finite(m[4], 0.0);
    let m11 = sanitize_finite(m[5], 1.0);
    let m12 = sanitize_finite(m[6], 0.0);
    let m20 = sanitize_finite(m[8], 0.0);
    let m21 = sanitize_finite(m[9], 0.0);
    let m22 = sanitize_finite(m[10], 1.0);

    let mut sx = (m00 * m00 + m01 * m01 + m02 * m02).sqrt();
    let sy = (m10 * m10 + m11 * m11 + m12 * m12).sqrt();
    let sz = (m20 * m20 + m21 * m21 + m22 * m22).sqrt();

    let det = m00 * (m11 * m22 - m21 * m12) - m10 * (m01 * m22 - m21 * m02)
        + m20 * (m01 * m12 - m11 * m02);
    if det < 0.0 {
        sx = -sx;
    }

    let inv_sx = if sx.abs() > 1e-8 { 1.0 / sx } else { 0.0 };
    let inv_sy = if sy.abs() > 1e-8 { 1.0 / sy } else { 0.0 };
    let inv_sz = if sz.abs() > 1e-8 { 1.0 / sz } else { 0.0 };

    let r00 = m00 * inv_sx;
    let r01 = m01 * inv_sx;
    let r02 = m02 * inv_sx;
    let r10 = m10 * inv_sy;
    let r11 = m11 * inv_sy;
    let r12 = m12 * inv_sy;
    let r20 = m20 * inv_sz;
    let r21 = m21 * inv_sz;
    let r22 = m22 * inv_sz;

    let trace = r00 + r11 + r22;
    let (mut qx, mut qy, mut qz, mut qw) = if trace > 0.0 {
        let s = 0.5 / (trace + 1.0).sqrt();
        ((r12 - r21) * s, (r20 - r02) * s, (r01 - r10) * s, 0.25 / s)
    } else if r00 > r11 && r00 > r22 {
        let s = 2.0 * (1.0 + r00 - r11 - r22).max(0.0).sqrt();
        if s > 1e-8 {
            (0.25 * s, (r10 + r01) / s, (r20 + r02) / s, (r12 - r21) / s)
        } else {
            (0.0, 0.0, 0.0, 1.0)
        }
    } else if r11 > r22 {
        let s = 2.0 * (1.0 + r11 - r00 - r22).max(0.0).sqrt();
        if s > 1e-8 {
            ((r10 + r01) / s, 0.25 * s, (r12 + r21) / s, (r20 - r02) / s)
        } else {
            (0.0, 0.0, 0.0, 1.0)
        }
    } else {
        let s = 2.0 * (1.0 + r22 - r00 - r11).max(0.0).sqrt();
        if s > 1e-8 {
            ((r20 + r02) / s, (r12 + r21) / s, 0.25 * s, (r01 - r10) / s)
        } else {
            (0.0, 0.0, 0.0, 1.0)
        }
    };
    let qlen = (qx * qx + qy * qy + qz * qz + qw * qw).sqrt();
    if qlen > 1e-8 && qlen.is_finite() {
        qx /= qlen;
        qy /= qlen;
        qz /= qlen;
        qw /= qlen;
    } else {
        qx = 0.0;
        qy = 0.0;
        qz = 0.0;
        qw = 1.0;
    }
    ([tx, ty, tz], [qx, qy, qz, qw], [sx, sy, sz])
}

fn uv_transform_from_ext(t: &serde_json::Value) -> Option<[f32; 5]> {
    if !t.is_object() {
        return None;
    }
    let f = |v: &serde_json::Value, d: f32| {
        v.as_f64().map(|x| x as f32).filter(|x| x.is_finite()).unwrap_or(d)
    };
    Some([
        f(&t["offset"][0], 0.0),
        f(&t["offset"][1], 0.0),
        f(&t["rotation"], 0.0),
        f(&t["scale"][0], 1.0),
        f(&t["scale"][1], 1.0),
    ])
}

fn slot_tex_coord(info: &serde_json::Value) -> u32 {
    let parse_v = |v: &serde_json::Value| -> Option<u32> {
        v.as_u64().map(|n| n.min(u32::MAX as u64) as u32).or_else(|| {
            v.as_f64()
                .filter(|x| x.is_finite() && *x >= 0.0 && x.fract() == 0.0)
                .map(|x| x.min(u32::MAX as f64) as u32)
        })
    };
    parse_v(&info["extensions"]["KHR_texture_transform"]["texCoord"])
        .or_else(|| parse_v(&info["texCoord"]))
        .unwrap_or(0)
}

/// Returns a glTF material's `KHR_texture_transform` targeting `target_tc` (base color first, then
/// the other PBR textures) as `[offset_x, offset_y, rotation, scale_x, scale_y]`, mirroring
/// `materialTextureTransform` in `three-live/src/accessor.ts`.
fn material_uv_transform(mat: &serde_json::Value, target_tc: u32) -> Option<[f32; 5]> {
    let parse_khr = |info: &serde_json::Value| -> Option<[f32; 5]> {
        if slot_tex_coord(info) != target_tc {
            return None;
        }
        uv_transform_from_ext(&info["extensions"]["KHR_texture_transform"])
    };
    let pbr = &mat["pbrMetallicRoughness"];
    let recipe = crate::material_preset::parse_deferred_material_recipe(&mat["extras"]);
    let rec_xf = if target_tc == 0 { recipe.as_ref().and_then(|r| r.uv_transform()) } else { None };
    // Evaluate in canonical glTF slot precedence (baseColor, metallicRoughness, normal,
    // occlusion, emissive), matching the materialized embedded GLB when slots are mixed (P1-8).
    let slot_checks: [(&serde_json::Value, bool); 5] = [
        (&pbr["baseColorTexture"], recipe.as_ref().is_some_and(|r| r.has_slot("map"))),
        (
            &pbr["metallicRoughnessTexture"],
            recipe
                .as_ref()
                .is_some_and(|r| r.has_slot("roughnessMap") || r.has_slot("metalnessMap")),
        ),
        (&mat["normalTexture"], recipe.as_ref().is_some_and(|r| r.has_slot("normalMap"))),
        (&mat["occlusionTexture"], recipe.as_ref().is_some_and(|r| r.expects_occlusion_slot())),
        (&mat["emissiveTexture"], false),
    ];
    for (info, owned_by_recipe) in slot_checks {
        if info.is_object() {
            if let Some(xf) = parse_khr(info) {
                return Some(xf);
            }
        } else if owned_by_recipe {
            if let Some(xf) = rec_xf {
                return Some(xf);
            }
        }
    }
    None
}

/// Bakes a `[offset_x, offset_y, rotation, scale_x, scale_y]` UV transform into one UV in the
/// `KHR_texture_transform` order `T * R * S` (`applyTextureTransform` in `accessor.ts`).
fn apply_uv_transform(uv: [f32; 2], t: &[f32; 5]) -> [f32; 2] {
    let (s, c) = t[2].sin_cos();
    let (su, sv) = (t[3] * uv[0], t[4] * uv[1]);
    [c * su + s * sv + t[0], -s * su + c * sv + t[1]]
}

/// Parses a binary glTF 2.0 (`.glb`) container into a [`SceneGraph`] for spatial linting
/// and headless rasterization.
pub fn read_glb(glb: &[u8]) -> Result<SceneGraph, String> {
    use crate::scene::{Material3D, Mesh3D, MeshMaterialGroup, SceneNode};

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

    let gltf: serde_json::Value = serde_json::from_slice(&glb[20..json_end])
        .map_err(|e| format!("Invalid GLB JSON chunk: {}", e))?;

    let mut bin_slice: &[u8] = &[];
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
            bin_slice = &glb[bin_start..bin_end];
        }
    }

    let buffer_views = gltf["bufferViews"].as_array().cloned().unwrap_or_default();
    let accessors = gltf["accessors"].as_array().cloned().unwrap_or_default();

    // Pre-decode any EXT_meshopt_compression / KHR_meshopt_compression bufferViews with a
    // cumulative decoded byte ceiling to prevent multi-bufferView amplification DoS.
    let mut decoded_meshopt_bvs: std::collections::HashMap<usize, Vec<u8>> =
        std::collections::HashMap::new();
    let max_total_meshopt_bytes = crate::constants::active_limits()
        .max_heap_bytes
        .max(crate::meshopt::MAX_MESHOPT_BUFFER_BYTES);
    let mut total_meshopt_bytes = 0usize;
    for (bv_idx, bv) in buffer_views.iter().enumerate() {
        let Some(ext) = bv.get("extensions").and_then(|e| {
            e.get("EXT_meshopt_compression").or_else(|| e.get("KHR_meshopt_compression"))
        }) else {
            continue;
        };
        let buf_idx = ext.get("buffer").and_then(|v| v.as_u64()).ok_or_else(|| {
            format!("EXT_meshopt_compression: missing/invalid buffer on bufferView[{}]", bv_idx)
        })?;
        if buf_idx != 0 {
            return Err(format!(
                "EXT_meshopt_compression: unsupported buffer index {} on bufferView[{}]",
                buf_idx, bv_idx
            ));
        }
        let off = match ext.get("byteOffset") {
            None => 0usize,
            Some(v) => v.as_u64().and_then(|n| usize::try_from(n).ok()).ok_or_else(|| {
                format!("EXT_meshopt_compression: invalid byteOffset on bufferView[{}]", bv_idx)
            })?,
        };
        let len = ext
            .get("byteLength")
            .and_then(|v| v.as_u64())
            .and_then(|n| usize::try_from(n).ok())
            .ok_or_else(|| {
                format!(
                    "EXT_meshopt_compression: missing/invalid byteLength on bufferView[{}]",
                    bv_idx
                )
            })?;
        let count = ext
            .get("count")
            .and_then(|v| v.as_u64())
            .and_then(|n| usize::try_from(n).ok())
            .ok_or_else(|| {
                format!("EXT_meshopt_compression: missing/invalid count on bufferView[{}]", bv_idx)
            })?;
        let stride = ext
            .get("byteStride")
            .and_then(|v| v.as_u64())
            .and_then(|n| usize::try_from(n).ok())
            .ok_or_else(|| {
                format!(
                    "EXT_meshopt_compression: missing/invalid byteStride on bufferView[{}]",
                    bv_idx
                )
            })?;
        let mode = ext.get("mode").and_then(|v| v.as_str()).ok_or_else(|| {
            format!("EXT_meshopt_compression: missing/invalid mode on bufferView[{}]", bv_idx)
        })?;
        let filter = match ext.get("filter") {
            None => "NONE",
            Some(v) => v.as_str().ok_or_else(|| {
                format!("EXT_meshopt_compression: invalid filter on bufferView[{}]", bv_idx)
            })?,
        };
        let decoded_len = count
            .checked_mul(stride)
            .ok_or_else(|| "SecurityError: EXT_meshopt_compression size overflow".to_string())?;
        total_meshopt_bytes = total_meshopt_bytes
            .checked_add(decoded_len)
            .filter(|&n| n <= max_total_meshopt_bytes)
            .ok_or_else(|| {
                format!(
                    "SecurityError: cumulative EXT_meshopt_compression decoded bytes exceed limit ({})",
                    max_total_meshopt_bytes
                )
            })?;
        let end = off.checked_add(len).filter(|&e| e <= bin_slice.len()).ok_or_else(|| {
            format!("EXT_meshopt_compression: bufferView[{}] out of bounds", bv_idx)
        })?;
        let decoded =
            crate::meshopt::decode_buffer(&bin_slice[off..end], count, stride, mode, filter)?;
        decoded_meshopt_bvs.insert(bv_idx, decoded);
    }

    let bv_slice = |bv_idx: usize| -> Option<&[u8]> {
        if let Some(dec) = decoded_meshopt_bvs.get(&bv_idx) {
            return Some(dec.as_slice());
        }
        let bv = buffer_views.get(bv_idx)?;
        let bv_offset = usize::try_from(bv["byteOffset"].as_u64().unwrap_or(0)).ok()?;
        let bv_len = usize::try_from(bv["byteLength"].as_u64().unwrap_or(0)).ok()?;
        let end = bv_offset.checked_add(bv_len)?;
        bin_slice.get(bv_offset..end)
    };

    let read_acc_f32 = |acc_idx: usize, comps: usize| -> Vec<f32> {
        let Some(acc) = accessors.get(acc_idx) else {
            return Vec::new();
        };
        let Some(bv_idx) = acc["bufferView"].as_u64().map(|v| v as usize) else {
            return Vec::new();
        };
        let Some(bv) = buffer_views.get(bv_idx) else {
            return Vec::new();
        };
        let Some(data) = bv_slice(bv_idx) else {
            return Vec::new();
        };
        let count = usize::try_from(acc["count"].as_u64().unwrap_or(0)).unwrap_or(0);
        let max_verts = crate::constants::active_limits().max_vertices;
        if count == 0 || count > max_verts {
            return Vec::new();
        }
        let Some(comp_type) = acc["componentType"].as_u64() else {
            return Vec::new();
        };
        let csize = match comp_type {
            5120 | 5121 => 1usize,
            5122 | 5123 => 2usize,
            5125 | 5126 => 4usize,
            _ => return Vec::new(),
        };
        let normalized = acc["normalized"].as_bool().unwrap_or(false);
        let acc_offset =
            usize::try_from(acc["byteOffset"].as_u64().unwrap_or(0)).unwrap_or(usize::MAX);
        let elem_bytes = comps * csize;
        let stride =
            bv["byteStride"].as_u64().and_then(|v| usize::try_from(v).ok()).unwrap_or(elem_bytes);
        if stride < elem_bytes {
            return Vec::new();
        }
        let Some(last_elem_off) =
            (count - 1).checked_mul(stride).and_then(|d| acc_offset.checked_add(d))
        else {
            return Vec::new();
        };
        if last_elem_off.checked_add(elem_bytes).is_none_or(|end| end > data.len()) {
            return Vec::new();
        }
        let Some(out_cap) = count.checked_mul(comps) else {
            return Vec::new();
        };
        let mut out = Vec::with_capacity(out_cap);
        for i in 0..count {
            let elem_off = acc_offset + i * stride;
            for c in 0..comps {
                let o = elem_off + c * csize;
                let v = match comp_type {
                    5120 => {
                        let x = (data[o] as i8) as f32;
                        if normalized {
                            (x / 127.0).max(-1.0)
                        } else {
                            x
                        }
                    }
                    5121 => {
                        let x = data[o] as f32;
                        if normalized {
                            x / 255.0
                        } else {
                            x
                        }
                    }
                    5122 => {
                        let x = i16::from_le_bytes([data[o], data[o + 1]]) as f32;
                        if normalized {
                            (x / 32767.0).max(-1.0)
                        } else {
                            x
                        }
                    }
                    5123 => {
                        let x = u16::from_le_bytes([data[o], data[o + 1]]) as f32;
                        if normalized {
                            x / 65535.0
                        } else {
                            x
                        }
                    }
                    5125 => {
                        let x = u32::from_le_bytes([data[o], data[o + 1], data[o + 2], data[o + 3]])
                            as f64;
                        denormalize_accessor_value(x, 5125, normalized) as f32
                    }
                    _ => f32::from_le_bytes([data[o], data[o + 1], data[o + 2], data[o + 3]]),
                };
                out.push(sanitize_finite(v, 0.0));
            }
        }
        out
    };

    let read_acc_u32 = |acc_idx: usize| -> Vec<u32> {
        let Some(acc) = accessors.get(acc_idx) else {
            return Vec::new();
        };
        let Some(bv_idx) = acc["bufferView"].as_u64().map(|v| v as usize) else {
            return Vec::new();
        };
        let Some(data) = bv_slice(bv_idx) else {
            return Vec::new();
        };
        let count = usize::try_from(acc["count"].as_u64().unwrap_or(0)).unwrap_or(0);
        let max_indices = crate::constants::active_limits().max_indices;
        if count == 0 || count > max_indices {
            return Vec::new();
        }
        let Some(comp_type) = acc["componentType"].as_u64() else {
            return Vec::new();
        };
        let elem_bytes = match comp_type {
            5121 => 1usize,
            5123 => 2usize,
            5125 => 4usize,
            _ => return Vec::new(),
        };
        let acc_offset =
            usize::try_from(acc["byteOffset"].as_u64().unwrap_or(0)).unwrap_or(usize::MAX);
        if count
            .checked_mul(elem_bytes)
            .and_then(|n| acc_offset.checked_add(n))
            .is_none_or(|end| end > data.len())
        {
            return Vec::new();
        }
        let mut out = Vec::with_capacity(count);
        match comp_type {
            5121 => {
                for i in 0..count {
                    if let Some(&b) = data.get(acc_offset + i) {
                        out.push(b as u32);
                    }
                }
            }
            5123 => {
                for i in 0..count {
                    let o = acc_offset + i * 2;
                    if o + 2 <= data.len() {
                        out.push(u16::from_le_bytes([data[o], data[o + 1]]) as u32);
                    }
                }
            }
            _ => {
                for i in 0..count {
                    let o = acc_offset + i * 4;
                    if o + 4 <= data.len() {
                        out.push(u32::from_le_bytes([
                            data[o],
                            data[o + 1],
                            data[o + 2],
                            data[o + 3],
                        ]));
                    }
                }
            }
        }
        out
    };

    // 1. Materials
    // Images are either base64 `data:` URIs or (since glTF BIN-embedding) `bufferView` +
    // `mimeType` PNG/JPEG/WebP payloads; the latter are re-exposed as `data:` URIs so USDZ
    // packaging and the software renderer consume both layouts identically.
    let mut bv_image_uris: std::collections::HashMap<usize, Option<String>> =
        std::collections::HashMap::new();
    let mut resolve_image_uri = |img_idx: usize| -> Option<String> {
        let img = gltf["images"].get(img_idx)?;
        if let Some(uri) = img["uri"].as_str() {
            return Some(uri.to_string());
        }
        let mime = img["mimeType"].as_str()?;
        if !matches!(mime, "image/png" | "image/jpeg" | "image/webp") {
            return None;
        }
        let bv_idx = img["bufferView"].as_u64().and_then(|v| usize::try_from(v).ok())?;
        bv_image_uris
            .entry(img_idx)
            .or_insert_with(|| {
                let bv = buffer_views.get(bv_idx)?;
                if bv["buffer"].as_u64().unwrap_or(0) != 0 {
                    return None;
                }
                let off =
                    bv["byteOffset"].as_u64().and_then(|v| usize::try_from(v).ok()).unwrap_or(0);
                let len = bv["byteLength"].as_u64().and_then(|v| usize::try_from(v).ok())?;
                let end = off.checked_add(len).filter(|&e| e <= bin_slice.len())?;
                Some(format!(
                    "data:{};base64,{}",
                    mime,
                    crate::kernels::encode_base64(&bin_slice[off..end])
                ))
            })
            .clone()
    };
    let mut resolve_tex_uri = |tex_info: &serde_json::Value| -> Option<String> {
        let tex_idx = tex_info["index"].as_u64().and_then(|v| usize::try_from(v).ok())?;
        let tex = gltf["textures"].get(tex_idx)?;
        // Intentionally prefer core `source` (PNG/JPEG) when present because the CPU rasterizer
        // and USDZ transcode do not decode WebP yet; resolve EXT_texture_webp when `source` is
        // omitted so metadata & data-URI consumers still see the WebP image.
        let img_idx = tex["source"]
            .as_u64()
            .or_else(|| tex["extensions"]["EXT_texture_webp"]["source"].as_u64())
            .and_then(|v| usize::try_from(v).ok())?;
        resolve_image_uri(img_idx)
    };
    // Enforce SECURITY_3D_MAX_KTX2_TEXTURE_BYTES on any embedded `image/ktx2` bufferViews.
    if let Some(raw_imgs) = gltf["images"].as_array() {
        for img in raw_imgs {
            if img["mimeType"].as_str() == Some("image/ktx2") {
                if let Some(bv_idx) =
                    img["bufferView"].as_u64().and_then(|v| usize::try_from(v).ok())
                {
                    if let Some(bv) = buffer_views.get(bv_idx) {
                        let blen = bv["byteLength"]
                            .as_u64()
                            .and_then(|v| usize::try_from(v).ok())
                            .unwrap_or(0);
                        if blen > crate::constants::SECURITY_3D_MAX_KTX2_TEXTURE_BYTES {
                            return Err(format!(
                                "KTX2 image bufferView ({} bytes) exceeds SECURITY_3D_MAX_KTX2_TEXTURE_BYTES ({})",
                                blen,
                                crate::constants::SECURITY_3D_MAX_KTX2_TEXTURE_BYTES
                            ));
                        }
                    }
                }
            }
        }
    }

    let mut mats_with_uv1 = std::collections::HashSet::<usize>::new();
    if let Some(gltf_meshes) = gltf["meshes"].as_array() {
        for gm in gltf_meshes {
            if let Some(prims) = gm["primitives"].as_array() {
                for p in prims {
                    if p["attributes"]["TEXCOORD_1"].as_u64().is_some() {
                        if let Some(mi) =
                            p["material"].as_u64().and_then(|v| usize::try_from(v).ok())
                        {
                            mats_with_uv1.insert(mi);
                        }
                        if let Some(mappings) =
                            p["extensions"]["KHR_materials_variants"]["mappings"].as_array()
                        {
                            for mp in mappings {
                                if let Some(mi) =
                                    mp["material"].as_u64().and_then(|v| usize::try_from(v).ok())
                                {
                                    mats_with_uv1.insert(mi);
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    struct DeferredUriCache {
        albedo_uri: Option<String>,
        normal_uri: Option<String>,
        orm_uri: Option<String>,
    }
    // Pre-aggregate required map roles per deferred recipe key so raw RGBA buffers drop
    // immediately after PNG data-URI encoding, capped at 128 recipes and min(128 MiB, max_heap).
    let mut deferred_key_roles: std::collections::HashMap<String, (bool, bool, bool)> =
        std::collections::HashMap::new();
    if let Some(mats) = gltf["materials"].as_array() {
        for m in mats {
            if let Some(recipe) =
                crate::material_preset::parse_deferred_material_recipe(&m["extras"])
            {
                let pbr = &m["pbrMetallicRoughness"];
                let need_a = recipe.has_slot("map") && !pbr["baseColorTexture"].is_object();
                let need_n = recipe.has_slot("normalMap") && !m["normalTexture"].is_object();
                let need_o = ((recipe.has_slot("roughnessMap") || recipe.has_slot("metalnessMap"))
                    && !pbr["metallicRoughnessTexture"].is_object())
                    || (recipe.expects_occlusion_slot() && !m["occlusionTexture"].is_object());
                if need_a || need_n || need_o {
                    let e = deferred_key_roles
                        .entry(recipe.memo_key())
                        .or_insert((false, false, false));
                    e.0 |= need_a;
                    e.1 |= need_n;
                    e.2 |= need_o;
                }
            }
        }
    }
    let mut deferred_cache: std::collections::HashMap<String, DeferredUriCache> =
        std::collections::HashMap::new();
    let max_deferred_synth_bytes = crate::material_preset::MAX_DEFERRED_SYNTH_BYTES
        .min(crate::constants::active_limits().max_heap_bytes);
    let mut deferred_synth_bytes = 0usize;
    let mut materials = Vec::new();
    if let Some(mats) = gltf["materials"].as_array() {
        for (i, m) in mats.iter().enumerate() {
            let name = m["name"]
                .as_str()
                .map(|s| s.to_string())
                .unwrap_or_else(|| format!("Material_{}", i));
            let pbr = &m["pbrMetallicRoughness"];
            let mut bc = pbr["baseColorFactor"]
                .as_array()
                .map(|a| {
                    [
                        a.first().and_then(|v| v.as_f64()).unwrap_or(0.8) as f32,
                        a.get(1).and_then(|v| v.as_f64()).unwrap_or(0.8) as f32,
                        a.get(2).and_then(|v| v.as_f64()).unwrap_or(0.8) as f32,
                        a.get(3).and_then(|v| v.as_f64()).unwrap_or(1.0) as f32,
                    ]
                })
                .unwrap_or([0.8, 0.8, 0.8, 1.0]);
            let mut metallic = pbr["metallicFactor"].as_f64().unwrap_or(0.1) as f32;
            let mut roughness = pbr["roughnessFactor"].as_f64().unwrap_or(0.5) as f32;
            let double_sided = m["doubleSided"].as_bool().unwrap_or(false);
            let mut base_color_texture = resolve_tex_uri(&pbr["baseColorTexture"]);
            let base_color_tex_coord = slot_tex_coord(&pbr["baseColorTexture"]);
            let mut metallic_roughness_texture = resolve_tex_uri(&pbr["metallicRoughnessTexture"]);
            let metallic_roughness_tex_coord = slot_tex_coord(&pbr["metallicRoughnessTexture"]);
            let mut normal_texture = resolve_tex_uri(&m["normalTexture"]);
            let normal_tex_coord = slot_tex_coord(&m["normalTexture"]);
            let mut normal_scale = m["normalTexture"]["scale"].as_f64().unwrap_or(1.0) as f32;
            let emissive_texture = resolve_tex_uri(&m["emissiveTexture"]);
            let emissive_tex_coord = slot_tex_coord(&m["emissiveTexture"]);
            let raw_emissive_factor = m["emissiveFactor"]
                .as_array()
                .map(|a| {
                    [
                        a.first().and_then(|v| v.as_f64()).unwrap_or(0.0) as f32,
                        a.get(1).and_then(|v| v.as_f64()).unwrap_or(0.0) as f32,
                        a.get(2).and_then(|v| v.as_f64()).unwrap_or(0.0) as f32,
                    ]
                })
                .unwrap_or([0.0, 0.0, 0.0]);
            let emissive_strength = m["extensions"]["KHR_materials_emissive_strength"]
                ["emissiveStrength"]
                .as_f64()
                .filter(|v| v.is_finite())
                .map(|v| (v as f32).max(0.0))
                .unwrap_or(1.0);
            let emissive_factor = [
                raw_emissive_factor[0] * emissive_strength,
                raw_emissive_factor[1] * emissive_strength,
                raw_emissive_factor[2] * emissive_strength,
            ];
            let mut occlusion_texture = resolve_tex_uri(&m["occlusionTexture"]);
            let occlusion_tex_coord = slot_tex_coord(&m["occlusionTexture"]);
            let mut occlusion_strength =
                m["occlusionTexture"]["strength"].as_f64().unwrap_or(1.0) as f32;
            let has_uv1 = mats_with_uv1.contains(&i);
            let default_lm_tc = if has_uv1 { 1u32 } else { 0u32 };
            let parse_tc_val = |v: &serde_json::Value| -> Option<u32> {
                v.as_u64().map(|n| n.min(u32::MAX as u64) as u32).or_else(|| {
                    v.as_f64()
                        .filter(|x| x.is_finite() && *x >= 0.0 && x.fract() == 0.0)
                        .map(|x| x.min(u32::MAX as f64) as u32)
                })
            };
            // Prefer `KHR_texture_transform.texCoord` over `texCoord`, else `1` if uv1 exists.
            let parse_tc = |tex_info: &serde_json::Value| -> u32 {
                parse_tc_val(&tex_info["extensions"]["KHR_texture_transform"]["texCoord"])
                    .or_else(|| parse_tc_val(&tex_info["texCoord"]))
                    .unwrap_or(default_lm_tc)
            };
            let lm_ext = &m["extensions"]["MOZ_lightmap"];
            let lightmap_texture = resolve_tex_uri(lm_ext);
            let lightmap_tex_coord = parse_tc(lm_ext);
            let lightmap_intensity =
                crate::scene::sanitize_lightmap_intensity(lm_ext["intensity"].as_f64(), 1.0);
            let lightmap_role = crate::scene::parse_lightmap_role(
                m["extras"]["xr"]["lightMapRole"]
                    .as_str()
                    .or_else(|| m["extras"]["xr"]["light_map_role"].as_str()),
            );
            let mut lightmap_moods = std::collections::BTreeMap::new();
            if let Some(mood_obj) = m["extras"]["xr"]["lightMapMoods"].as_object() {
                for (m_name, m_val) in mood_obj {
                    if lightmap_moods.len() >= 16
                        || m_name.is_empty()
                        || matches!(m_name.as_str(), "__proto__" | "constructor" | "prototype")
                    {
                        continue;
                    }
                    if let Some(tex_uri) = resolve_tex_uri(m_val) {
                        let tc = parse_tc(m_val);
                        let intensity = crate::scene::sanitize_lightmap_intensity(
                            m_val["intensity"].as_f64(),
                            lightmap_intensity,
                        );
                        lightmap_moods.insert(
                            m_name.clone(),
                            crate::scene::LightMapMood3D {
                                texture: tex_uri,
                                tex_coord: tc,
                                intensity,
                            },
                        );
                    }
                }
            }
            let el_val = &m["extras"]["xr"]["lightMapElectric"];
            let lightmap_electric = if el_val.is_object() {
                resolve_tex_uri(el_val).map(|tex_uri| crate::scene::LightMapMood3D {
                    texture: tex_uri,
                    tex_coord: parse_tc(el_val),
                    intensity: crate::scene::sanitize_lightmap_intensity(
                        el_val["intensity"].as_f64(),
                        1.0,
                    ),
                })
            } else {
                None
            };
            // P1a: Materialize deferred procedural preset maps (memoized, <= 128 unique keys &
            // <= min(128 MiB, max_heap_bytes), checking needed slots before synthesis) and restore
            // pre-fallback PBR factors so CPU rasterization matches `embed`.
            if let Some(recipe) =
                crate::material_preset::parse_deferred_material_recipe(&m["extras"])
            {
                let want_a = recipe.has_slot("map") && base_color_texture.is_none();
                let want_n = recipe.has_slot("normalMap") && normal_texture.is_none();
                let want_mr = (recipe.has_slot("roughnessMap") || recipe.has_slot("metalnessMap"))
                    && metallic_roughness_texture.is_none();
                let want_occ = recipe.expects_occlusion_slot() && occlusion_texture.is_none();
                if want_a || want_n || want_mr || want_occ {
                    let key = recipe.memo_key();
                    let need_bytes = recipe.size.saturating_mul(recipe.size).saturating_mul(12);
                    if !deferred_cache.contains_key(&key)
                        && deferred_cache.len()
                            < crate::material_preset::MAX_DEFERRED_MATERIAL_RECIPES
                        && deferred_synth_bytes.saturating_add(need_bytes)
                            <= max_deferred_synth_bytes
                    {
                        let (agg_a, agg_n, agg_o) = deferred_key_roles
                            .get(&key)
                            .copied()
                            .unwrap_or((want_a, want_n, want_mr || want_occ));
                        let encode_uri = |size: u32, rgba: &[u8]| -> Option<String> {
                            let png =
                                crate::kernels::encode_png_rgba_level(size, size, rgba, 1).ok()?;
                            Some(format!(
                                "data:image/png;base64,{}",
                                crate::kernels::encode_base64(&png)
                            ))
                        };
                        let maps = recipe.synthesize();
                        deferred_synth_bytes = deferred_synth_bytes.saturating_add(need_bytes);
                        let dim = recipe.size as u32;
                        deferred_cache.insert(
                            key.clone(),
                            DeferredUriCache {
                                albedo_uri: if agg_a || want_a {
                                    encode_uri(dim, &maps.albedo)
                                } else {
                                    None
                                },
                                normal_uri: if agg_n || want_n {
                                    encode_uri(dim, &maps.normal)
                                } else {
                                    None
                                },
                                orm_uri: if agg_o || want_mr || want_occ {
                                    encode_uri(dim, &maps.orm)
                                } else {
                                    None
                                },
                            },
                        );
                    }
                    if let Some(entry) = deferred_cache.get(&key) {
                        if want_a && entry.albedo_uri.is_some() {
                            base_color_texture = entry.albedo_uri.clone();
                            bc[0] = recipe.base_tint[0].clamp(0.0, 1.0) as f32;
                            bc[1] = recipe.base_tint[1].clamp(0.0, 1.0) as f32;
                            bc[2] = recipe.base_tint[2].clamp(0.0, 1.0) as f32;
                        }
                        if want_n && entry.normal_uri.is_some() {
                            normal_texture = entry.normal_uri.clone();
                            normal_scale = recipe.normal_scale as f32;
                        }
                        if want_mr && entry.orm_uri.is_some() {
                            metallic_roughness_texture = entry.orm_uri.clone();
                            if recipe.has_slot("roughnessMap") {
                                roughness = recipe.base_roughness.clamp(0.0, 1.0) as f32;
                            }
                            if recipe.has_slot("metalnessMap") {
                                metallic = recipe.base_metalness.clamp(0.0, 1.0) as f32;
                            }
                        }
                        if want_occ && entry.orm_uri.is_some() {
                            occlusion_texture = entry.orm_uri.clone();
                            occlusion_strength = recipe.ao_strength.clamp(0.0, 1.0) as f32;
                        }
                    }
                }
            }
            let alpha_mode_str = m["alphaMode"].as_str();
            let alpha_blend = alpha_mode_str == Some("BLEND");
            let alpha_mask = alpha_mode_str == Some("MASK");
            let alpha_cutoff = m["alphaCutoff"]
                .as_f64()
                .filter(|v| v.is_finite())
                .map(|v| (v as f32).clamp(0.0, 1.0))
                .unwrap_or(0.5);
            let clearcoat = m["extensions"]["KHR_materials_clearcoat"]["clearcoatFactor"]
                .as_f64()
                .filter(|v| v.is_finite())
                .map(|v| (v as f32).clamp(0.0, 1.0))
                .unwrap_or(0.0);
            let clearcoat_roughness = m["extensions"]["KHR_materials_clearcoat"]
                ["clearcoatRoughnessFactor"]
                .as_f64()
                .filter(|v| v.is_finite())
                .map(|v| (v as f32).clamp(0.0, 1.0))
                .unwrap_or(0.0);
            let transmission = m["extensions"]["KHR_materials_transmission"]["transmissionFactor"]
                .as_f64()
                .filter(|v| v.is_finite())
                .map(|v| (v as f32).clamp(0.0, 1.0))
                .unwrap_or(0.0);
            let env_map_intensity = m["extras"]["envMapIntensity"]
                .as_f64()
                .filter(|v| v.is_finite())
                .map(|v| (v as f32).max(0.0));
            let tsl = m["extras"]
                .get(crate::tsl::TSL_EXTRAS_KEY)
                .cloned()
                .filter(|v| crate::tsl::validate_tsl_graph(v, &name).is_ok());
            materials.push(Material3D {
                name,
                base_color: bc,
                metallic,
                roughness,
                double_sided,
                base_color_texture,
                base_color_tex_coord,
                metallic_roughness_texture,
                metallic_roughness_tex_coord,
                normal_texture,
                normal_tex_coord,
                normal_scale,
                emissive_factor,
                emissive_base_factor: Some(raw_emissive_factor),
                emissive_strength,
                emissive_texture,
                emissive_tex_coord,
                occlusion_texture,
                occlusion_tex_coord,
                occlusion_strength,
                lightmap_texture,
                lightmap_tex_coord,
                lightmap_intensity,
                lightmap_role,
                lightmap_moods,
                lightmap_electric,
                clearcoat,
                clearcoat_roughness,
                transmission,
                alpha_blend,
                alpha_mask,
                alpha_cutoff,
                env_map_intensity,
                tsl,
                ..Default::default()
            });
        }
    }

    // 2. Meshes
    let mut meshes = Vec::new();
    let mut mesh_raw_morph_counts: Vec<usize> = Vec::new();
    let mut morph_vert_budget = crate::constants::active_limits().max_vertices;
    if let Some(gltf_meshes) = gltf["meshes"].as_array() {
        for (i, gm) in gltf_meshes.iter().enumerate() {
            let name =
                gm["name"].as_str().map(|s| s.to_string()).unwrap_or_else(|| format!("Mesh_{}", i));
            let prims = gm["primitives"].as_array().map(|p| p.as_slice()).unwrap_or(&[]);
            if prims.is_empty() {
                mesh_raw_morph_counts.push(0);
                meshes.push(Mesh3D {
                    name,
                    positions: Vec::new(),
                    normals: Vec::new(),
                    uvs: Vec::new(),
                    uvs1: Vec::new(),
                    colors: Vec::new(),
                    indices: Vec::new(),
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
                });
                continue;
            }

            let any_norm = prims.iter().any(|p| p["attributes"]["NORMAL"].as_u64().is_some());
            let any_uv = prims.iter().any(|p| p["attributes"]["TEXCOORD_0"].as_u64().is_some());
            let any_uv1 = prims.iter().any(|p| p["attributes"]["TEXCOORD_1"].as_u64().is_some());
            let any_col = prims.iter().any(|p| p["attributes"]["COLOR_0"].as_u64().is_some());
            let any_skin = prims.iter().any(|p| {
                p["attributes"]["JOINTS_0"].as_u64().is_some()
                    && p["attributes"]["WEIGHTS_0"].as_u64().is_some()
            });

            let mut positions: Vec<[f32; 3]> = Vec::new();
            let mut normals: Vec<[f32; 3]> = Vec::new();
            let mut uvs: Vec<[f32; 2]> = Vec::new();
            let mut uvs1: Vec<[f32; 2]> = Vec::new();
            let mut colors: Vec<[f32; 3]> = Vec::new();
            let mut joint_indices: Vec<[u16; 4]> = Vec::new();
            let mut joint_weights: Vec<[f32; 4]> = Vec::new();
            let mut indices: Vec<u32> = Vec::new();
            let mut groups: Vec<MeshMaterialGroup> = Vec::new();
            let mut prim_ranges: Vec<(&serde_json::Value, usize, usize)> = Vec::new();
            #[allow(clippy::type_complexity)]
            let mut attr_cache: Vec<(
                (
                    Option<u64>,
                    Option<u64>,
                    Option<u64>,
                    Option<u64>,
                    Option<u64>,
                    Option<[u32; 5]>,
                    Option<[u32; 5]>,
                    Option<u64>,
                    Option<u64>,
                    Option<u64>,
                    Option<u64>,
                ),
                usize,
                usize,
            )> = Vec::new();

            for prim in prims {
                let pos_acc = prim["attributes"]["POSITION"].as_u64();
                let norm_acc = prim["attributes"]["NORMAL"].as_u64();
                let uv_acc = prim["attributes"]["TEXCOORD_0"].as_u64();
                let uv1_acc = prim["attributes"]["TEXCOORD_1"].as_u64();
                let prim_col_acc = prim["attributes"]["COLOR_0"].as_u64();
                let j0_acc = prim["attributes"]["JOINTS_0"].as_u64();
                let w0_acc = prim["attributes"]["WEIGHTS_0"].as_u64();
                let j1_acc = prim["attributes"]["JOINTS_1"].as_u64();
                let w1_acc = prim["attributes"]["WEIGHTS_1"].as_u64();
                let col_acc = prim_col_acc.or_else(|| {
                    let mut shared: Option<u64> = None;
                    for p in prims {
                        if p["attributes"]["POSITION"].as_u64() == pos_acc
                            && p["attributes"]["NORMAL"].as_u64() == norm_acc
                            && p["attributes"]["TEXCOORD_0"].as_u64() == uv_acc
                        {
                            if let Some(ca) = p["attributes"]["COLOR_0"].as_u64() {
                                if shared.is_some_and(|prev| prev != ca) {
                                    return None;
                                }
                                shared = Some(ca);
                            }
                        }
                    }
                    shared
                });
                // Primitives sharing vertex data but not the UV transform get their own copy.
                let prim_mat_idx = prim["material"].as_u64().and_then(|m| usize::try_from(m).ok());
                let prim_mat = prim_mat_idx.and_then(|mi| gltf["materials"].get(mi));
                let prim_lm_tc = prim_mat_idx
                    .and_then(|mi| materials.get(mi))
                    .map(|m| m.lightmap_tex_coord)
                    .unwrap_or(1);
                let lm_xform = prim_mat.and_then(|m| {
                    uv_transform_from_ext(
                        &m["extensions"]["MOZ_lightmap"]["extensions"]["KHR_texture_transform"],
                    )
                });
                let prim_el_tc = prim_mat_idx
                    .and_then(|mi| materials.get(mi))
                    .and_then(|m| m.lightmap_electric.as_ref())
                    .map(|e| e.tex_coord);
                let el_xform = prim_mat.and_then(|m| {
                    uv_transform_from_ext(
                        &m["extras"]["xr"]["lightMapElectric"]["extensions"]
                            ["KHR_texture_transform"],
                    )
                });
                // Apply `KHR_texture_transform` matching each UV channel (`uv0` / `uv1`).
                let uv_xform = prim_mat
                    .and_then(|m| material_uv_transform(m, 0))
                    .or_else(|| if prim_lm_tc == 0 { lm_xform } else { None })
                    .or_else(|| if prim_el_tc == Some(0) { el_xform } else { None });
                let uv1_xform = prim_mat
                    .and_then(|m| material_uv_transform(m, 1))
                    .or_else(|| if prim_lm_tc == 1 { lm_xform } else { None })
                    .or_else(|| if prim_el_tc == Some(1) { el_xform } else { None });
                let xform_key = uv_xform.map(|t| t.map(f32::to_bits));
                let xform1_key = uv1_xform.map(|t| t.map(f32::to_bits));
                let key = (
                    pos_acc, norm_acc, uv_acc, uv1_acc, col_acc, xform_key, xform1_key, j0_acc,
                    w0_acc, j1_acc, w1_acc,
                );

                let (v_offset, v_count) = if let Some(&(_, off, cnt)) =
                    attr_cache.iter().find(|&&(k, _, _)| k == key)
                {
                    (off, cnt)
                } else {
                    let pos_flat = pos_acc
                        .and_then(|idx| usize::try_from(idx).ok())
                        .map(|idx| read_acc_f32(idx, 3))
                        .unwrap_or_default();
                    let cnt = pos_flat.len() / 3;
                    if cnt == 0
                        || positions.len().saturating_add(cnt)
                            > crate::constants::active_limits().max_vertices
                    {
                        continue;
                    }
                    let off = positions.len();
                    for chunk in pos_flat.as_chunks::<3>().0 {
                        positions.push([chunk[0], chunk[1], chunk[2]]);
                    }

                    if any_norm {
                        let norm_flat = norm_acc
                            .and_then(|idx| usize::try_from(idx).ok())
                            .map(|idx| read_acc_f32(idx, 3))
                            .unwrap_or_default();
                        let mut added = 0usize;
                        for chunk in norm_flat.as_chunks::<3>().0.iter().take(cnt) {
                            normals.push([chunk[0], chunk[1], chunk[2]]);
                            added += 1;
                        }
                        normals.resize(normals.len() + cnt.saturating_sub(added), [0.0, 1.0, 0.0]);
                    }

                    if any_uv {
                        let uv_flat = uv_acc
                            .and_then(|idx| usize::try_from(idx).ok())
                            .map(|idx| read_acc_f32(idx, 2))
                            .unwrap_or_default();
                        let mut added = 0usize;
                        for chunk in uv_flat.as_chunks::<2>().0.iter().take(cnt) {
                            let uv = [chunk[0], chunk[1]];
                            uvs.push(match &uv_xform {
                                Some(t) => apply_uv_transform(uv, t),
                                None => uv,
                            });
                            added += 1;
                        }
                        uvs.resize(uvs.len() + cnt.saturating_sub(added), [0.0, 0.0]);
                    }

                    if any_uv1 {
                        let uv1_flat = uv1_acc
                            .and_then(|idx| usize::try_from(idx).ok())
                            .map(|idx| read_acc_f32(idx, 2))
                            .unwrap_or_default();
                        let mut added = 0usize;
                        for chunk in uv1_flat.as_chunks::<2>().0.iter().take(cnt) {
                            let uv = [chunk[0], chunk[1]];
                            uvs1.push(match &uv1_xform {
                                Some(t) => apply_uv_transform(uv, t),
                                None => uv,
                            });
                            added += 1;
                        }
                        uvs1.resize(uvs1.len() + cnt.saturating_sub(added), [0.0, 0.0]);
                    }

                    if any_col {
                        let col_acc_usize = col_acc.and_then(|idx| usize::try_from(idx).ok());
                        let col_comps = col_acc_usize
                            .and_then(|idx| accessors.get(idx))
                            .and_then(|a| a["type"].as_str())
                            .map(|t| if t == "VEC4" { 4 } else { 3 })
                            .unwrap_or(3);
                        let col_flat = col_acc_usize
                            .map(|idx| read_acc_f32(idx, col_comps))
                            .unwrap_or_default();
                        let mut added = 0usize;
                        for chunk in col_flat.chunks_exact(col_comps).take(cnt) {
                            colors.push([chunk[0], chunk[1], chunk[2]]);
                            added += 1;
                        }
                        colors.resize(colors.len() + cnt.saturating_sub(added), [1.0, 1.0, 1.0]);
                    }

                    if any_skin {
                        let j_flat = j0_acc
                            .and_then(|v| usize::try_from(v).ok())
                            .map(|idx| read_acc_f32(idx, 4))
                            .unwrap_or_default();
                        let w_flat = w0_acc
                            .and_then(|v| usize::try_from(v).ok())
                            .map(|idx| read_acc_f32(idx, 4))
                            .unwrap_or_default();
                        let j1_flat = j1_acc
                            .and_then(|v| usize::try_from(v).ok())
                            .map(|idx| read_acc_f32(idx, 4))
                            .unwrap_or_default();
                        let w1_flat = w1_acc
                            .and_then(|v| usize::try_from(v).ok())
                            .map(|idx| read_acc_f32(idx, 4))
                            .unwrap_or_default();
                        let has_set1 = j1_flat.len() >= 4 && w1_flat.len() >= 4;
                        let mut added_s = 0usize;
                        for (vi, (jc, wc)) in
                            j_flat.chunks_exact(4).zip(w_flat.chunks_exact(4)).take(cnt).enumerate()
                        {
                            let mut ji = [
                                jc[0].max(0.0).min(u16::MAX as f32) as u16,
                                jc[1].max(0.0).min(u16::MAX as f32) as u16,
                                jc[2].max(0.0).min(u16::MAX as f32) as u16,
                                jc[3].max(0.0).min(u16::MAX as f32) as u16,
                            ];
                            let mut jw = [
                                if wc[0].is_finite() { wc[0].max(0.0) } else { 0.0 },
                                if wc[1].is_finite() { wc[1].max(0.0) } else { 0.0 },
                                if wc[2].is_finite() { wc[2].max(0.0) } else { 0.0 },
                                if wc[3].is_finite() { wc[3].max(0.0) } else { 0.0 },
                            ];
                            if has_set1 && (vi + 1) * 4 <= j1_flat.len().min(w1_flat.len()) {
                                let b = vi * 4;
                                let mut cand_j = [0u16; 8];
                                let mut cand_w = [0.0f32; 8];
                                for k in 0..4 {
                                    cand_j[k] = ji[k];
                                    cand_w[k] = jw[k];
                                    cand_j[4 + k] =
                                        j1_flat[b + k].max(0.0).min(u16::MAX as f32) as u16;
                                    let wv = w1_flat[b + k];
                                    cand_w[4 + k] = if wv.is_finite() { wv.max(0.0) } else { 0.0 };
                                }
                                for k in 0..4 {
                                    let mut best = k;
                                    for m in (k + 1)..8 {
                                        if cand_w[m] > cand_w[best] {
                                            best = m;
                                        }
                                    }
                                    cand_j.swap(k, best);
                                    cand_w.swap(k, best);
                                    ji[k] = cand_j[k];
                                    jw[k] = cand_w[k];
                                }
                            }
                            let sum = jw[0] + jw[1] + jw[2] + jw[3];
                            if sum > 1e-6 {
                                let inv = 1.0 / sum;
                                for w in &mut jw {
                                    *w *= inv;
                                }
                            } else {
                                ji = [0, 0, 0, 0];
                                jw = [1.0, 0.0, 0.0, 0.0];
                            }
                            joint_indices.push(ji);
                            joint_weights.push(jw);
                            added_s += 1;
                        }
                        let rem = cnt.saturating_sub(added_s);
                        if rem > 0 {
                            joint_indices.resize(joint_indices.len() + rem, [0, 0, 0, 0]);
                            joint_weights.resize(joint_weights.len() + rem, [1.0, 0.0, 0.0, 0.0]);
                        }
                    }

                    attr_cache.push((key, off, cnt));
                    (off, cnt)
                };
                prim_ranges.push((prim, v_offset, v_count));

                let prim_indices: Vec<u32> = if let Some(idx_acc) = prim["indices"].as_u64() {
                    read_acc_u32(idx_acc as usize)
                } else if prims.len() > 1 {
                    (0..v_count as u32).collect()
                } else {
                    Vec::new()
                };

                let material_index = prim["material"].as_u64().map(|idx| idx as usize);
                let use_vertex_colors = prim_col_acc.is_some();
                if prims.len() == 1 {
                    indices = prim_indices;
                    groups.push(MeshMaterialGroup {
                        start: 0,
                        count: indices.len(),
                        material_index,
                        use_vertex_colors,
                    });
                } else {
                    if indices.len().saturating_add(prim_indices.len())
                        > crate::constants::active_limits().max_indices
                    {
                        break;
                    }
                    let start = indices.len();
                    let count = prim_indices.len();
                    if count == 0 {
                        continue;
                    }
                    for raw_i in prim_indices {
                        indices.push((v_offset as u32).saturating_add(raw_i));
                    }
                    groups.push(MeshMaterialGroup {
                        start,
                        count,
                        material_index,
                        use_vertex_colors,
                    });
                }
            }

            let material_index = groups.first().and_then(|g| g.material_index);
            if prims.len() <= 1 {
                groups.clear();
            }

            // Parse morph targets across all primitives (bounded by max_morph_targets & max_vertices)
            let mut morph_targets: Vec<crate::scene::MorphTarget3D> = Vec::new();
            let mut morph_weights: Vec<f32> = Vec::new();
            let raw_target_count =
                prims.first().and_then(|p| p["targets"].as_array()).map(|a| a.len()).unwrap_or(0);
            mesh_raw_morph_counts.push(raw_target_count);
            let cap =
                raw_target_count.min(crate::constants::SECURITY_3D_MAX_MORPH_TARGETS_PER_MESH);
            if cap > 0 && !positions.is_empty() {
                for ti in 0..cap {
                    if positions.len() > morph_vert_budget {
                        break;
                    }
                    morph_vert_budget = morph_vert_budget.saturating_sub(positions.len());
                    let mut position_deltas = vec![[0.0f32, 0.0, 0.0]; positions.len()];
                    let mut any_norm_target = false;
                    let mut normal_deltas = Vec::new();
                    for &(prim, v_off, v_cnt) in &prim_ranges {
                        let Some(t_val) = prim["targets"].as_array().and_then(|arr| arr.get(ti))
                        else {
                            continue;
                        };
                        if let Some(mp_acc) = t_val["POSITION"].as_u64() {
                            let flat = read_acc_f32(mp_acc as usize, 3);
                            for (k, chunk) in flat.chunks_exact(3).take(v_cnt).enumerate() {
                                if v_off + k < position_deltas.len() {
                                    position_deltas[v_off + k] = [chunk[0], chunk[1], chunk[2]];
                                }
                            }
                        }
                        if let Some(mn_acc) = t_val["NORMAL"].as_u64() {
                            if !any_norm_target {
                                normal_deltas = vec![[0.0f32, 0.0, 0.0]; positions.len()];
                                any_norm_target = true;
                            }
                            let nflat = read_acc_f32(mn_acc as usize, 3);
                            for (k, chunk) in nflat.chunks_exact(3).take(v_cnt).enumerate() {
                                if v_off + k < normal_deltas.len() {
                                    normal_deltas[v_off + k] = [chunk[0], chunk[1], chunk[2]];
                                }
                            }
                        }
                    }
                    morph_targets
                        .push(crate::scene::MorphTarget3D { position_deltas, normal_deltas });
                }
                if !morph_targets.is_empty() {
                    let raw_w = gm["weights"].as_array();
                    for idx in 0..morph_targets.len() {
                        let w = raw_w
                            .and_then(|arr| arr.get(idx))
                            .and_then(|v| v.as_f64())
                            .filter(|v| v.is_finite())
                            .unwrap_or(0.0) as f32;
                        morph_weights.push(w);
                    }
                }
            }

            meshes.push(Mesh3D {
                name,
                positions,
                normals,
                uvs,
                uvs1,
                colors,
                indices,
                material_index,
                groups,
                morph_targets,
                morph_weights,
                joint_indices,
                joint_weights,
                variant_mappings: None,
                xr_traits: None,
                xr_normalized: None,
                xr_scenecore: None,
                xr_hubs: None,
                translation: [0.0; 3],
                scale: [1.0; 3],
            });
        }
    }

    // Reads a float or integer accessor (honoring glTF `normalized` & meshopt decoding) as f32.
    let read_acc_any = |acc_idx: usize, comps: usize| -> Vec<f32> { read_acc_f32(acc_idx, comps) };
    let read_gpu_instancing = |attrs: &serde_json::Value| -> Vec<f32> {
        let read = |key: &str, comps: usize| {
            attrs[key].as_u64().map(|idx| read_acc_any(idx as usize, comps)).unwrap_or_default()
        };
        let t = read("TRANSLATION", 3);
        let r = read("ROTATION", 4);
        let s = read("SCALE", 3);
        let count = [t.len() / 3, r.len() / 4, s.len() / 3].into_iter().max().unwrap_or(0);
        if count == 0 {
            return Vec::new();
        }
        let mut out = Vec::with_capacity(count * 16);
        for i in 0..count {
            let ti = if t.len() >= (i + 1) * 3 {
                [t[i * 3], t[i * 3 + 1], t[i * 3 + 2]]
            } else {
                [0.0; 3]
            };
            let ri = if r.len() >= (i + 1) * 4 {
                [r[i * 4], r[i * 4 + 1], r[i * 4 + 2], r[i * 4 + 3]]
            } else {
                [0.0, 0.0, 0.0, 1.0]
            };
            let si = if s.len() >= (i + 1) * 3 {
                [s[i * 3], s[i * 3 + 1], s[i * 3 + 2]]
            } else {
                [1.0; 3]
            };
            out.extend_from_slice(&compose_mat4(ti, ri, si));
        }
        out
    };

    // 3. Nodes (reconstruct parent indices, supporting valid glTF ordering where child < parent)
    let mut nodes = Vec::new();
    if let Some(gltf_nodes) = gltf["nodes"].as_array() {
        let mut parents: Vec<Option<usize>> = vec![None; gltf_nodes.len()];
        for (p_idx, gn) in gltf_nodes.iter().enumerate() {
            if let Some(children) = gn["children"].as_array() {
                for c in children {
                    if let Some(c_idx) = c.as_u64().and_then(|v| usize::try_from(v).ok()) {
                        if c_idx < gltf_nodes.len() && c_idx != p_idx && parents[c_idx].is_none() {
                            // Allow valid glTF child_idx < parent_idx links while rejecting cycles.
                            let mut creates_cycle = false;
                            let mut anc = Some(p_idx);
                            let mut steps = 0usize;
                            while let Some(a) = anc {
                                if a == c_idx || steps >= gltf_nodes.len() {
                                    creates_cycle = true;
                                    break;
                                }
                                anc = parents[a];
                                steps += 1;
                            }
                            if !creates_cycle {
                                parents[c_idx] = Some(p_idx);
                            }
                        }
                    }
                }
            }
        }

        for (i, gn) in gltf_nodes.iter().enumerate() {
            let name = gn["name"].as_str().unwrap_or("").to_string();
            let (translation, rotation, scale) = if let Some(mat_arr) = gn["matrix"].as_array() {
                let mut m = [0.0f32; 16];
                for (k, v) in mat_arr.iter().take(16).enumerate() {
                    m[k] = v.as_f64().unwrap_or(0.0) as f32;
                }
                decompose_mat4(&m)
            } else {
                let t = gn["translation"]
                    .as_array()
                    .map(|a| {
                        [
                            a.first().and_then(|v| v.as_f64()).unwrap_or(0.0) as f32,
                            a.get(1).and_then(|v| v.as_f64()).unwrap_or(0.0) as f32,
                            a.get(2).and_then(|v| v.as_f64()).unwrap_or(0.0) as f32,
                        ]
                    })
                    .unwrap_or([0.0, 0.0, 0.0]);
                let r = gn["rotation"]
                    .as_array()
                    .map(|a| {
                        [
                            a.first().and_then(|v| v.as_f64()).unwrap_or(0.0) as f32,
                            a.get(1).and_then(|v| v.as_f64()).unwrap_or(0.0) as f32,
                            a.get(2).and_then(|v| v.as_f64()).unwrap_or(0.0) as f32,
                            a.get(3).and_then(|v| v.as_f64()).unwrap_or(1.0) as f32,
                        ]
                    })
                    .unwrap_or([0.0, 0.0, 0.0, 1.0]);
                let s = gn["scale"]
                    .as_array()
                    .map(|a| {
                        [
                            a.first().and_then(|v| v.as_f64()).unwrap_or(1.0) as f32,
                            a.get(1).and_then(|v| v.as_f64()).unwrap_or(1.0) as f32,
                            a.get(2).and_then(|v| v.as_f64()).unwrap_or(1.0) as f32,
                        ]
                    })
                    .unwrap_or([1.0, 1.0, 1.0]);
                (t, r, s)
            };

            let mesh = gn["mesh"].as_u64().map(|m| m as usize).filter(|&m| m < meshes.len());
            let skin_count = gltf["skins"].as_array().map(|a| a.len()).unwrap_or(0);
            let skin = gn["skin"]
                .as_u64()
                .map(|s| s as usize)
                .filter(|&s| s < skin_count.min(crate::constants::SECURITY_3D_MAX_SKINS_PER_SCENE));
            let mut xr_normalized =
                gn["extras"]["xr"].as_object().map(|_| gn["extras"]["xr"].clone());
            if gn["extras"]["boundsIgnore"].as_bool() == Some(true) {
                let obj = xr_normalized
                    .get_or_insert_with(|| serde_json::Value::Object(serde_json::Map::new()));
                if let Some(m) = obj.as_object_mut() {
                    m.entry("boundsIgnore".to_string()).or_insert(serde_json::Value::Bool(true));
                }
            }
            let xr_scenecore = gn["extensions"]["ANDROID_xr_scenecore"]
                .as_object()
                .map(|_| gn["extensions"]["ANDROID_xr_scenecore"].clone());
            let visible =
                gn["extensions"]["KHR_node_visibility"]["visible"].as_bool().unwrap_or(true);
            let shadow = gn["extras"]["shadow"].as_object().and_then(|_| {
                serde_json::from_value::<crate::scene::NodeShadowConfig>(
                    gn["extras"]["shadow"].clone(),
                )
                .ok()
            });
            let asset = gn["extras"]["asset"].as_object().map(|_| gn["extras"]["asset"].clone());
            // `EXT_mesh_gpu_instancing`: expand per-instance TRS accessors into
            // column-major instance matrices so `render <file.glb>` draws
            // instanced nodes (trees, fences, furniture) like `.js` inputs do.
            let instance_matrices = if mesh.is_some() {
                read_gpu_instancing(&gn["extensions"]["EXT_mesh_gpu_instancing"]["attributes"])
            } else {
                Vec::new()
            };
            nodes.push(SceneNode {
                name,
                parent: parents[i],
                translation,
                rotation,
                scale,
                mesh,
                skin,
                xr_normalized,
                xr_scenecore,
                visible,
                shadow,
                asset,
                instance_matrices,
                ..Default::default()
            });
        }
    }

    let mut lights: Vec<crate::scene::Light3D> = Vec::new();
    if let Some(raw_arr) = gltf["asset"]["extras"]["lights"].as_array() {
        for raw_l in raw_arr {
            let mut sanitized = raw_l.clone();
            if let Some(obj) = sanitized.as_object_mut() {
                obj.remove("moodOverrides");
                obj.remove("mood_overrides");
                obj.remove("decay");
                obj.remove("role");
            }
            let Ok(mut l) = serde_json::from_value::<crate::scene::Light3D>(sanitized) else {
                continue;
            };
            if let Some(ra) = raw_l["rectAreaLight"].as_object() {
                if l.rect_width.is_none() {
                    l.rect_width = ra
                        .get("width")
                        .and_then(|v| v.as_f64())
                        .filter(|v| v.is_finite() && *v > 0.0)
                        .map(|v| v as f32);
                }
                if l.rect_height.is_none() {
                    l.rect_height = ra
                        .get("height")
                        .and_then(|v| v.as_f64())
                        .filter(|v| v.is_finite() && *v > 0.0)
                        .map(|v| v as f32);
                }
            }
            l.decay = raw_l
                .get("decay")
                .and_then(|v| v.as_f64())
                .filter(|v| v.is_finite() && *v >= 0.0)
                .map(|v| v.min(4.0) as f32);
            l.role = crate::daylight::parse_light_role_from_xr(raw_l)
                .or_else(|| crate::daylight::parse_light_role_from_xr(&raw_l["extras"]["xr"]));
            let mut lm =
                crate::daylight::parse_light_mood_overrides_from_xr(&raw_l["extras"]["xr"]);
            for key in ["moods", "moodOverrides", "mood_overrides"] {
                if let Some(mv) = raw_l.get(key) {
                    for (mk, mov) in crate::daylight::parse_light_mood_overrides(mv) {
                        lm.insert(mk, mov);
                    }
                }
            }
            l.mood_overrides = lm;
            lights.push(l);
        }
    }
    if lights.is_empty() {
        if let Some(khr_defs) = gltf["extensions"]["KHR_lights_punctual"]["lights"].as_array() {
            for (li, kl) in khr_defs.iter().enumerate() {
                let light_type = kl["type"].as_str().unwrap_or("directional").to_string();
                let color = kl["color"]
                    .as_array()
                    .map(|a| {
                        [
                            a.first().and_then(|v| v.as_f64()).unwrap_or(1.0) as f32,
                            a.get(1).and_then(|v| v.as_f64()).unwrap_or(1.0) as f32,
                            a.get(2).and_then(|v| v.as_f64()).unwrap_or(1.0) as f32,
                        ]
                    })
                    .unwrap_or([1.0, 1.0, 1.0]);
                let intensity = kl["intensity"].as_f64().unwrap_or(1.0) as f32;
                let range = kl["range"].as_f64().unwrap_or(0.0) as f32;
                let inner_cone_angle = kl["spot"]["innerConeAngle"].as_f64().unwrap_or(0.0) as f32;
                let outer_cone_angle =
                    kl["spot"]["outerConeAngle"].as_f64().unwrap_or(std::f64::consts::FRAC_PI_3)
                        as f32;
                let shadow = kl["extras"]["shadow"].as_object().and_then(|_| {
                    serde_json::from_value::<crate::scene::LightShadowConfig>(
                        kl["extras"]["shadow"].clone(),
                    )
                    .ok()
                    .map(|mut s| {
                        s.normal_bias = if s.normal_bias.is_finite() {
                            s.normal_bias.clamp(0.0, crate::scene::MAX_EXPLICIT_SHADOW_NORMAL_BIAS)
                        } else {
                            0.015
                        };
                        s
                    })
                });
                let node_index = gltf["nodes"].as_array().and_then(|gn_arr| {
                    gn_arr.iter().position(|gn| {
                        gn["extensions"]["KHR_lights_punctual"]["light"].as_u64() == Some(li as u64)
                    })
                });
                let node_ref = node_index.and_then(|ni| nodes.get(ni));
                let position = node_ref.map(|n| n.translation).unwrap_or([0.0; 3]);
                let direction = if light_type == "directional" || light_type == "spot" {
                    node_ref.map(|n| {
                        let q = n.rotation;
                        let s = if light_type == "directional" { 1.0 } else { -1.0 };
                        [
                            s * 2.0 * (q[0] * q[2] + q[3] * q[1]),
                            s * 2.0 * (q[1] * q[2] - q[3] * q[0]),
                            s * (1.0 - 2.0 * (q[0] * q[0] + q[1] * q[1])),
                        ]
                    })
                } else {
                    None
                };
                let (rect_width, rect_height) = kl["extras"]["rectAreaLight"]
                    .as_object()
                    .map(|ra| {
                        let rw = ra
                            .get("width")
                            .and_then(|v| v.as_f64())
                            .filter(|v| v.is_finite() && *v > 0.0)
                            .map(|v| v as f32);
                        let rh = ra
                            .get("height")
                            .and_then(|v| v.as_f64())
                            .filter(|v| v.is_finite() && *v > 0.0)
                            .map(|v| v as f32);
                        (rw, rh)
                    })
                    .unwrap_or((None, None));
                let decay = kl["extras"]["decay"]
                    .as_f64()
                    .filter(|v| v.is_finite() && *v >= 0.0)
                    .map(|v| v.min(4.0) as f32);
                let khr_xr = &kl["extras"]["xr"];
                let role = crate::daylight::parse_light_role_from_xr(khr_xr);
                let mood_overrides = crate::daylight::parse_light_mood_overrides_from_xr(khr_xr);
                lights.push(crate::scene::Light3D {
                    light_type,
                    color,
                    ground_color: None,
                    intensity,
                    position,
                    direction,
                    range,
                    inner_cone_angle,
                    outer_cone_angle,
                    node_index,
                    shadow,
                    decay,
                    rect_width,
                    rect_height,
                    role,
                    mood_overrides,
                });
            }
        }
    }
    // Enrich lights from linked glTF node `extras.xr` and `KHR_lights_punctual.lights[*].extras.xr`.
    let khr_defs_opt = gltf["extensions"]["KHR_lights_punctual"]["lights"].as_array();
    let gltf_nodes_opt = gltf["nodes"].as_array();
    for light in lights.iter_mut() {
        let Some(ni) = light.node_index else { continue };
        let node_xr = nodes.get(ni).and_then(|n| n.xr_normalized.as_ref());
        let kl = gltf_nodes_opt
            .and_then(|arr| arr.get(ni))
            .and_then(|gn| gn["extensions"]["KHR_lights_punctual"]["light"].as_u64())
            .and_then(|li| usize::try_from(li).ok())
            .and_then(|li| khr_defs_opt.and_then(|kd| kd.get(li)));
        let khr_xr = kl.map(|k| &k["extras"]["xr"]);
        if light.decay.is_none() {
            light.decay = kl
                .and_then(|k| k["extras"]["decay"].as_f64())
                .filter(|v| v.is_finite() && *v >= 0.0)
                .map(|v| v.min(4.0) as f32);
        }
        if light.role.is_none() {
            light.role = khr_xr
                .and_then(crate::daylight::parse_light_role_from_xr)
                .or_else(|| node_xr.and_then(crate::daylight::parse_light_role_from_xr));
        }
        let mut merged =
            node_xr.map(crate::daylight::parse_light_mood_overrides_from_xr).unwrap_or_default();
        if let Some(kxr) = khr_xr {
            for (k, v) in crate::daylight::parse_light_mood_overrides_from_xr(kxr) {
                merged.insert(k, v);
            }
        }
        for (k, v) in &light.mood_overrides {
            merged.insert(k.clone(), v.clone());
        }
        light.mood_overrides = merged;
    }

    // 5. Keyframe animation clips (`gltf["animations"]`)
    const MAX_ANIM_CHANNELS: usize = 512;
    let mut total_anim_channels = 0usize;
    let mut animations = Vec::new();
    if let Some(anims) = gltf["animations"].as_array() {
        for (ai, anim) in anims.iter().enumerate() {
            if total_anim_channels >= MAX_ANIM_CHANNELS {
                break;
            }
            let name = anim["name"]
                .as_str()
                .map(|s| s.to_string())
                .unwrap_or_else(|| format!("Animation_{}", ai));
            let samplers = anim["samplers"].as_array().cloned().unwrap_or_default();
            let mut channels = Vec::new();
            let mut duration = 0.0f32;
            if let Some(chs) = anim["channels"].as_array() {
                for ch in chs {
                    if total_anim_channels >= MAX_ANIM_CHANNELS {
                        break;
                    }
                    let Some(samp_idx) = ch["sampler"].as_u64().map(|v| v as usize) else {
                        continue;
                    };
                    let Some(samp) = samplers.get(samp_idx) else {
                        continue;
                    };
                    let raw_path = ch["target"]["path"].as_str();
                    let (target_node, path, comps, raw_stride, pointer) = if raw_path
                        == Some("pointer")
                    {
                        let Some(ptr) =
                            ch["target"]["extensions"]["KHR_animation_pointer"]["pointer"].as_str()
                        else {
                            continue;
                        };
                        let Some(out_acc_idx) = samp["output"].as_u64().map(|v| v as usize) else {
                            continue;
                        };
                        let acc_comps = accessors
                            .get(out_acc_idx)
                            .and_then(|a| a["type"].as_str())
                            .map(|t| match t {
                                "VEC4" => 4usize,
                                "VEC3" => 3usize,
                                "VEC2" => 2usize,
                                _ => 1usize,
                            })
                            .unwrap_or(1);
                        (
                            0usize,
                            crate::scene::AnimationPath::Pointer,
                            acc_comps,
                            acc_comps,
                            Some(ptr.to_string()),
                        )
                    } else {
                        let Some(tn) = ch["target"]["node"].as_u64().map(|v| v as usize) else {
                            continue;
                        };
                        if tn >= nodes.len() {
                            continue;
                        }
                        match raw_path {
                            Some("translation") => {
                                (tn, crate::scene::AnimationPath::Translation, 3usize, 3usize, None)
                            }
                            Some("rotation") => {
                                (tn, crate::scene::AnimationPath::Rotation, 4usize, 4usize, None)
                            }
                            Some("scale") => {
                                (tn, crate::scene::AnimationPath::Scale, 3usize, 3usize, None)
                            }
                            Some("weights") => {
                                let mesh_idx = nodes.get(tn).and_then(|n| n.mesh);
                                let num_targets = mesh_idx
                                    .and_then(|mi| meshes.get(mi))
                                    .map(|m| m.morph_targets.len())
                                    .unwrap_or(0);
                                let raw_targets = mesh_idx
                                    .and_then(|mi| mesh_raw_morph_counts.get(mi))
                                    .copied()
                                    .unwrap_or(num_targets);
                                if num_targets == 0 || raw_targets == 0 {
                                    continue;
                                }
                                (
                                    tn,
                                    crate::scene::AnimationPath::Weights,
                                    num_targets,
                                    raw_targets,
                                    None,
                                )
                            }
                            _ => continue,
                        }
                    };
                    let Some(in_acc) = samp["input"].as_u64().map(|v| v as usize) else {
                        continue;
                    };
                    let Some(out_acc) = samp["output"].as_u64().map(|v| v as usize) else {
                        continue;
                    };
                    let times = read_acc_f32(in_acc, 1);
                    let values = if path == crate::scene::AnimationPath::Weights {
                        read_acc_f32(out_acc, 1)
                    } else {
                        read_acc_f32(out_acc, comps)
                    };
                    let is_cubic = samp["interpolation"].as_str() == Some("CUBICSPLINE");
                    let cubic_mul = if is_cubic { 3usize } else { 1usize };
                    let expected_vals = times
                        .len()
                        .checked_mul(raw_stride)
                        .and_then(|v| v.checked_mul(cubic_mul))
                        .unwrap_or(usize::MAX);
                    if times.is_empty()
                        || values.len() < expected_vals
                        || times.iter().any(|t| !t.is_finite())
                        || times.windows(2).any(|w| w[1] < w[0])
                    {
                        continue;
                    }
                    if let Some(&last_t) = times.last() {
                        if last_t.is_finite() && last_t > duration {
                            duration = last_t;
                        }
                    }
                    let flat_vals =
                        if path == crate::scene::AnimationPath::Weights && raw_stride > comps {
                            let frames = times.len() * cubic_mul;
                            let mut v = Vec::with_capacity(frames * comps);
                            for f in 0..frames {
                                let base = f * raw_stride;
                                v.extend_from_slice(&values[base..base + comps]);
                            }
                            v
                        } else {
                            values[..times.len() * comps * cubic_mul].to_vec()
                        };
                    channels.push(crate::scene::AnimationChannel3D {
                        target_node,
                        path,
                        times,
                        values: flat_vals,
                        step: samp["interpolation"].as_str() == Some("STEP"),
                        cubic: is_cubic,
                        pointer,
                        components: comps,
                    });
                    total_anim_channels += 1;
                }
            }
            animations.push(crate::scene::AnimationClip3D { name, duration, channels });
        }
    }

    // 6. Skeletal skins (`gltf["skins"]`)
    let mut skins = Vec::new();
    if let Some(raw_skins) = gltf["skins"].as_array() {
        for (si, sk) in
            raw_skins.iter().take(crate::constants::SECURITY_3D_MAX_SKINS_PER_SCENE).enumerate()
        {
            let name = sk["name"]
                .as_str()
                .map(|s| s.to_string())
                .unwrap_or_else(|| format!("Skin_{}", si));
            // Preserve slot alignment with `usize::MAX` sentinel for invalid joint indices so
            // `JOINTS_0` vertex indices and `inverseBindMatrices` never shift out of sync.
            let joints: Vec<usize> = sk["joints"]
                .as_array()
                .map(|arr| {
                    arr.iter()
                        .take(crate::constants::SECURITY_3D_MAX_BONES_PER_SKIN)
                        .map(|v| {
                            v.as_u64()
                                .and_then(|u| usize::try_from(u).ok())
                                .filter(|&ni| ni < nodes.len())
                                .unwrap_or(usize::MAX)
                        })
                        .collect()
                })
                .unwrap_or_default();
            let mut inverse_bind_matrices = Vec::with_capacity(joints.len());
            if let Some(ibm_acc_idx) =
                sk["inverseBindMatrices"].as_u64().and_then(|v| usize::try_from(v).ok())
            {
                if let Some(acc) = accessors.get(ibm_acc_idx) {
                    let is_valid_mat4_f32 = acc["componentType"].as_u64() == Some(5126)
                        && acc["type"].as_str() == Some("MAT4");
                    let acc_count =
                        acc["count"].as_u64().and_then(|v| usize::try_from(v).ok()).unwrap_or(0);
                    let read_cnt = acc_count.min(joints.len());
                    if is_valid_mat4_f32 && read_cnt > 0 {
                        if let Some(bv_idx) =
                            acc["bufferView"].as_u64().and_then(|v| usize::try_from(v).ok())
                        {
                            if let (Some(bv), Some(data)) =
                                (buffer_views.get(bv_idx), bv_slice(bv_idx))
                            {
                                let acc_off = acc["byteOffset"]
                                    .as_u64()
                                    .and_then(|v| usize::try_from(v).ok())
                                    .unwrap_or(0);
                                let stride = bv["byteStride"]
                                    .as_u64()
                                    .and_then(|v| usize::try_from(v).ok())
                                    .unwrap_or(64);
                                if stride >= 64
                                    && (read_cnt - 1)
                                        .checked_mul(stride)
                                        .and_then(|d| acc_off.checked_add(d))
                                        .and_then(|p| p.checked_add(64))
                                        .is_some_and(|end| end <= data.len())
                                {
                                    for i in 0..read_cnt {
                                        let base = acc_off + i * stride;
                                        let mut m = [0.0f32; 16];
                                        for c in 0..16 {
                                            let o = base + c * 4;
                                            let v = f32::from_le_bytes([
                                                data[o],
                                                data[o + 1],
                                                data[o + 2],
                                                data[o + 3],
                                            ]);
                                            m[c] = if v.is_finite() {
                                                v
                                            } else if c % 5 == 0 {
                                                1.0
                                            } else {
                                                0.0
                                            };
                                        }
                                        inverse_bind_matrices.push(m);
                                    }
                                }
                            }
                        }
                    }
                }
            }
            let ident =
                [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0];
            inverse_bind_matrices.resize(joints.len(), ident);
            let skeleton = sk["skeleton"]
                .as_u64()
                .and_then(|v| usize::try_from(v).ok())
                .filter(|&ni| ni < nodes.len());
            skins.push(crate::scene::Skin3D { name, joints, inverse_bind_matrices, skeleton });
        }
    }

    let scenes_len = gltf["scenes"].as_array().map(|a| a.len()).unwrap_or(0);
    let active_scene_idx = gltf["scene"]
        .as_u64()
        .and_then(|v| usize::try_from(v).ok())
        .filter(|&i| i < scenes_len)
        .unwrap_or(0);
    let scene_xr = &gltf["scenes"][active_scene_idx]["extras"]["xr"];
    let asset_xr = &gltf["asset"]["extras"]["xr"];
    let fog = crate::daylight::parse_fog_from_xr(scene_xr)
        .or_else(|| crate::daylight::parse_fog_from_xr(asset_xr));
    let sky = crate::daylight::parse_sky_from_xr(scene_xr)
        .or_else(|| crate::daylight::parse_sky_from_xr(asset_xr));
    let solar = crate::daylight::parse_solar_from_xr(scene_xr)
        .or_else(|| crate::daylight::parse_solar_from_xr(asset_xr));
    let bloom = if scene_xr.as_object().is_some_and(|o| o.contains_key("bloom")) {
        crate::daylight::parse_bloom_from_xr(scene_xr)
    } else {
        crate::daylight::parse_bloom_from_xr(asset_xr)
    };
    let moods = crate::daylight::merge_mood_catalog_json(
        asset_xr["moods"].as_object(),
        scene_xr["moods"].as_object(),
    );

    Ok(SceneGraph {
        meshes,
        materials,
        lights,
        camera: None,
        interactivity: gltf["extensions"]["KHR_interactivity"]
            .as_object()
            .map(|_| gltf["extensions"]["KHR_interactivity"].clone()),
        variants: gltf["extensions"]["KHR_materials_variants"]
            .as_object()
            .map(|_| gltf["extensions"]["KHR_materials_variants"].clone()),
        nodes,
        diagnostics: Vec::new(),
        animations,
        skins,
        moods,
        exposure: None,
        fog,
        sky,
        solar,
        bloom,
    })
}
