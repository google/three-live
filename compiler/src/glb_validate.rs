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

//! Full binary glTF 2.0 (`.glb`) validation for `three-live-cli validate` and MCP
//! `three_live_validate`, emitting the repository's canonical structured diagnostics:
//! - `TL100`: GLB v2 structural / chunk / JSON / meshopt / unsupported `extensionsRequired` /
//!   OOB reference / non-finite transform or position / hierarchy cycle errors.
//! - `TL103`: External non-`data:` URIs in `buffers[*].uri` or `images[*].uri`.
//! - `TL105`: Active [`CompilerLimits`](crate::constants::CompilerLimits) quota violations
//!   (byte size, meshes, nodes, vertices, indices, images, texture dimensions, skins, joints,
//!   morph targets, KTX2 size).
//! - `TL108`: Non-fatal portability warning when running under relaxed limits above strict
//!   sandbox/mobile defaults.
//! - `TL114`: Portability/lowering notices (`EXT_texture_webp` / `KHR_texture_basisu` USDZ
//!   portability, unknown `extensionsUsed`, non-`TRIANGLES` primitive modes, trailing GLB bytes).
//! - `TL201–TL206`: `extras.xr` schema validation on `asset`, `scenes[*]`, `nodes[*]`,
//!   `materials[*]`, and `KHR_lights_punctual.lights[*]` (plus `KHR_interactivity` node refs).
//! - `TL304` (per-node zero-scale) + full `TL301–TL311` spatial lint & `TL601–TL606` 3D/XR
//!   accessibility checks via [`build_validation_report`](crate::spatial_lint::build_validation_report).
//! - `TL501–TL504`: `materials[*].extras.tsl` validation via [`validate_tsl_graph`](crate::tsl::validate_tsl_graph).

use crate::constants::{
    active_limits, CompilerLimits, SECURITY_3D_MAX_BONES_PER_SKIN,
    SECURITY_3D_MAX_KTX2_TEXTURE_BYTES, SECURITY_3D_MAX_MORPH_TARGETS_PER_MESH,
    SECURITY_3D_MAX_SKINS_PER_SCENE,
};
use crate::scene::{CameraConfig, Diagnostic, SceneGraph};
use crate::spatial_lint::{build_validation_report, compute_node_world_matrices, ValidationReport};
use crate::spatial_measure::levenshtein_bounded;
use serde_json::Value;
use std::collections::HashSet;

const GLB_MAGIC: u32 = 0x46546C67; // "glTF"
const GLB_VERSION: u32 = 2;
const CHUNK_TYPE_JSON: u32 = 0x4E4F534A; // "JSON"
const CHUNK_TYPE_BIN: u32 = 0x004E4942; // "BIN\0"
const MAX_STRUCTURAL_DIAGS: usize = 32;
const MAX_SCHEMA_DIAGS: usize = 48;
const MAX_QUOTA_DIAGS: usize = 32;
const MAX_INFO_DIAGS: usize = 32;
const MAX_KTX2_IMAGE_HEADER_BYTES: usize = 64 * 1024;

/// glTF 2.0 extensions recognized by the Three-Live toolchain (`three-convert.ts` / `glb.rs`).
const SUPPORTED_GLTF_EXTENSIONS: &[&str] = &[
    "ANDROID_xr_scenecore",
    "EXT_lightmap",
    "EXT_mesh_gpu_instancing",
    "EXT_meshopt_compression",
    "EXT_texture_avif",
    "EXT_texture_webp",
    "KHR_animation_pointer",
    "KHR_audio_emitter",
    "KHR_interactivity",
    "KHR_lights_punctual",
    "KHR_materials_anisotropy",
    "KHR_materials_clearcoat",
    "KHR_materials_diffuse_transmission",
    "KHR_materials_dispersion",
    "KHR_materials_emissive_strength",
    "KHR_materials_ior",
    "KHR_materials_iridescence",
    "KHR_materials_sheen",
    "KHR_materials_specular",
    "KHR_materials_transmission",
    "KHR_materials_unlit",
    "KHR_materials_variants",
    "KHR_materials_volume",
    "KHR_mesh_quantization",
    "KHR_meshopt_compression",
    "KHR_node_visibility",
    "KHR_texture_basisu",
    "KHR_texture_transform",
    "MOZ_hubs_components",
    "MOZ_lightmap",
    "MSFT_lod",
];

/// Canonical `extras.xr` keys (mirrors `CANONICAL_XR_KEYS` in `three-live/src/xr-trait-schema.ts`
/// plus first-party compiler/walkthrough/continuous-solar metadata keys).
const CANONICAL_XR_KEYS: &[&str] = &[
    "agent",
    "anchor",
    "anchorPersist",
    "ariaLabel",
    "audio",
    "audioCues",
    "audioEmitter",
    "billboard",
    "bloom",
    "boundsIgnore",
    "character",
    "collidable",
    "collider",
    "cutaway",
    "daylightControls",
    "daylight_controls",
    "dimensions",
    "duskThreshold",
    "emissivePeak",
    "emissiveRole",
    "explode",
    "fadeWidth",
    "fog",
    "follow",
    "gaze",
    "grab",
    "handles",
    "holdToAsk",
    "id",
    "ik",
    "integrity",
    "interact",
    "joint",
    "label",
    "layer",
    "layers",
    "lightMapElectric",
    "lightMapIntensityScale",
    "lightMapMoods",
    "lightMapRole",
    "lightRole",
    "light_map_intensity_scale",
    "light_map_role",
    "lighting",
    "lod",
    "material",
    "mobility",
    "moods",
    "name",
    "navigable",
    "noCollide",
    "noOcclusion",
    "objective",
    "orbit",
    "outline",
    "particles",
    "physics",
    "planarMirror",
    "pointerEvents",
    "rigidBody",
    "role",
    "scale",
    "schemaVersion",
    "sectionCap",
    "sky",
    "snapSocket",
    "snapTo",
    "solar",
    "solarEvent",
    "solar_event",
    "spatialAudio",
    "spatialSlot",
    "spawner",
    "splatQuality",
    "splatUrl",
    "sync",
    "targetMesh",
    "text",
    "traits",
    "walkthrough",
    "worldUnderstanding",
    "zone",
];

const EXTRA_SCENE_ASSET_XR_KEYS: &[&str] = &[
    "alt",
    "daylight",
    "daylightControls",
    "daylight_controls",
    "defaultMood",
    "environment",
    "exposure",
    "maxActiveLocalLights",
    "maxLocalShadowLights",
    "quality",
    "reflectionProbes",
    "solarEvent",
    "solar_event",
    "walkthrough",
];

const XR_KEY_SYNONYMS: &[(&str, &str)] = &[
    ("grabbable", "grab"),
    ("draggable", "grab"),
    ("movable", "grab"),
    ("interactable", "grab"),
    ("scalable", "scale"),
    ("resizable", "handles"),
    ("constraint", "joint"),
    ("rigidbody", "rigidBody"),
    ("levelofdetail", "lod"),
    ("walkable", "navigable"),
    ("collides", "collidable"),
    ("solid", "collidable"),
    ("obstacle", "collidable"),
    ("sound", "audioEmitter"),
    ("sfx", "audioCues"),
    ("measure", "dimensions"),
    ("snap", "snapTo"),
    ("dwell", "gaze"),
    ("exploded", "explode"),
    ("glow", "bloom"),
    ("player", "character"),
    ("avatar", "character"),
    ("trigger", "zone"),
    ("sensor", "zone"),
    ("spawn", "spawner"),
    ("goal", "objective"),
    ("health", "integrity"),
];

const INTERACT_KINDS: &[&str] = &["door", "window", "drawer", "elevator"];

const AMBIENT_SOUND_PRESETS: &[&str] = &[
    "alarm",
    "beacon",
    "buzz",
    "chime",
    "chimeloop",
    "city",
    "drone",
    "fire",
    "forest",
    "geiger",
    "hum",
    "machinery",
    "ocean",
    "rain",
    "reactor",
    "static",
    "tone",
    "water",
    "wind",
];

/// UTF-8-safe ASCII case-insensitive prefix stripper.
fn strip_ascii_prefix_ignore_case<'a>(s: &'a str, prefix: &str) -> Option<&'a str> {
    let head = s.get(..prefix.len())?;
    if head.eq_ignore_ascii_case(prefix) {
        Some(&s[prefix.len()..])
    } else {
        None
    }
}

/// Streams a base64 payload byte-by-byte (never slicing on arbitrary UTF-8 byte offsets), skipping
/// ASCII whitespace (` `, `\n`, `\r`, `\t`), returning `(decoded_header_prefix, full_decoded_len)`.
fn decode_base64_prefix_and_len(
    payload: &str,
    max_header_bytes: usize,
) -> (Option<Vec<u8>>, Option<usize>) {
    let max_b64_chars = (max_header_bytes / 3) * 4;
    let mut prefix = Vec::with_capacity(payload.len().min(max_b64_chars));
    let mut total_non_ws = 0usize;
    let mut trailing_pad = 0usize;
    let mut seen_pad = false;
    let mut header_valid = true;
    let mut all_valid = true;
    for b in payload.bytes() {
        if matches!(b, b' ' | b'\n' | b'\r' | b'\t') {
            continue;
        }
        total_non_ws += 1;
        let is_pad = b == b'=';
        let is_b64 = b.is_ascii_alphanumeric() || b == b'+' || b == b'/';
        if is_pad {
            seen_pad = true;
            trailing_pad += 1;
        } else if !is_b64 || seen_pad {
            all_valid = false;
            if prefix.len() < max_b64_chars {
                header_valid = false;
            }
        }
        if header_valid && prefix.len() < max_b64_chars {
            prefix.push(b);
        }
    }
    let full_decoded_len = if total_non_ws == 0 {
        Some(0)
    } else if all_valid && trailing_pad <= 2 {
        let rem = total_non_ws % 4;
        if rem == 0 {
            Some((total_non_ws / 4).saturating_mul(3).saturating_sub(trailing_pad))
        } else if rem > 1 && trailing_pad == 0 {
            Some((total_non_ws / 4).saturating_mul(3).saturating_add(rem - 1))
        } else {
            None
        }
    } else {
        None
    };
    let header = if header_valid && !prefix.is_empty() {
        if total_non_ws > prefix.len() {
            let aligned = (prefix.len() / 4) * 4;
            prefix.truncate(aligned);
        }
        std::str::from_utf8(&prefix)
            .ok()
            .and_then(|s| crate::kernels::decode_base64_str(s, max_header_bytes))
    } else {
        None
    };
    (header, full_decoded_len)
}

#[inline]
fn is_empty_json_obj(v: &Value) -> bool {
    v.as_object().is_some_and(|m| m.is_empty())
}

#[inline]
fn is_fog_suppressed(v: &Value) -> bool {
    v.is_null()
        || v.as_bool() == Some(false)
        || v.as_str().is_some_and(|s| {
            matches!(s.trim().to_ascii_lowercase().as_str(), "none" | "off" | "false")
        })
        || v.as_object().and_then(|o| o.get("type")).and_then(Value::as_str).is_some_and(|s| {
            matches!(s.trim().to_ascii_lowercase().as_str(), "none" | "off" | "false")
        })
}

fn diag(
    code: &str,
    severity: &str,
    message: impl Into<String>,
    node: Option<String>,
    hint: Option<impl Into<String>>,
) -> Diagnostic {
    Diagnostic {
        code: code.to_string(),
        severity: severity.to_string(),
        message: message.into(),
        node,
        line: None,
        column: None,
        hint: hint.map(Into::into),
    }
}

fn push_capped(diags: &mut Vec<Diagnostic>, count: &mut usize, cap: usize, d: Diagnostic) {
    if *count < cap {
        diags.push(d);
    }
    *count += 1;
}

fn parse_raw_glb<'a>(glb: &'a [u8], diags: &mut Vec<Diagnostic>) -> Option<(Value, &'a [u8])> {
    if glb.len() < 12 {
        diags.push(diag(
            "TL100",
            "error",
            format!("GLB buffer too short ({} bytes; minimum 12-byte header).", glb.len()),
            None,
            Some("Provide a valid binary glTF 2.0 (.glb) file."),
        ));
        return None;
    }
    let magic = u32::from_le_bytes([glb[0], glb[1], glb[2], glb[3]]);
    if magic != GLB_MAGIC {
        diags.push(diag(
            "TL100",
            "error",
            format!(
                "Invalid GLB magic header {:?} (expected 'glTF').",
                String::from_utf8_lossy(&glb[0..4])
            ),
            None,
            Some("Verify the file is a binary glTF 2.0 (.glb) container."),
        ));
        return None;
    }
    let version = u32::from_le_bytes([glb[4], glb[5], glb[6], glb[7]]);
    if version != GLB_VERSION {
        diags.push(diag(
            "TL100",
            "error",
            format!("Unsupported GLB container version {} (expected 2).", version),
            None,
            Some("Re-export the asset as glTF 2.0 binary (.glb)."),
        ));
        return None;
    }
    let declared_len = u32::from_le_bytes([glb[8], glb[9], glb[10], glb[11]]) as usize;
    if declared_len < 20 {
        diags.push(diag(
            "TL100",
            "error",
            format!(
                "GLB declared length {} is smaller than minimum header + JSON chunk (20 bytes).",
                declared_len
            ),
            None,
            Some("The GLB header appears truncated or corrupted."),
        ));
        return None;
    }
    if declared_len > glb.len() {
        diags.push(diag(
            "TL100",
            "error",
            format!(
                "Truncated GLB: header declares {} bytes but only {} bytes are present.",
                declared_len,
                glb.len()
            ),
            None,
            Some("Re-export or re-download the complete .glb file."),
        ));
        return None;
    }
    if declared_len < glb.len() {
        diags.push(diag(
            "TL114",
            "info",
            format!(
                "GLB has {} trailing byte(s) after declared container length ({}).",
                glb.len() - declared_len,
                declared_len
            ),
            None,
            Some("Trim trailing bytes so header.length matches the file size exactly."),
        ));
    }
    if glb.len() < 20 {
        diags.push(diag(
            "TL100",
            "error",
            "GLB buffer too short to contain chunk 0 header (< 20 bytes).",
            None,
            Some("Provide a valid binary glTF 2.0 (.glb) file."),
        ));
        return None;
    }
    let json_len = u32::from_le_bytes([glb[12], glb[13], glb[14], glb[15]]) as usize;
    let json_type = u32::from_le_bytes([glb[16], glb[17], glb[18], glb[19]]);
    if json_type != CHUNK_TYPE_JSON {
        diags.push(diag(
            "TL100",
            "error",
            "GLB chunk 0 is not a JSON chunk (expected 'JSON').",
            None,
            Some("Per glTF 2.0 §4.4, chunk 0 must be the JSON chunk."),
        ));
        return None;
    }
    let Some(json_end) = 20usize.checked_add(json_len).filter(|&end| end <= declared_len) else {
        diags.push(diag(
            "TL100",
            "error",
            format!(
                "GLB JSON chunk length ({} bytes at offset 20) exceeds container length ({}).",
                json_len, declared_len
            ),
            None,
            Some("The GLB file is truncated or its chunk header is corrupt."),
        ));
        return None;
    };
    let gltf: Value = match serde_json::from_slice::<Value>(&glb[20..json_end]) {
        Ok(v) if v.is_object() => v,
        Ok(_) => {
            diags.push(diag(
                "TL100",
                "error",
                "GLB JSON chunk root must be a JSON object.",
                None,
                None::<&str>,
            ));
            return None;
        }
        Err(e) => {
            diags.push(diag(
                "TL100",
                "error",
                format!("Invalid GLB JSON chunk: {}", e),
                None,
                Some("Ensure the JSON chunk contains valid UTF-8 JSON."),
            ));
            return None;
        }
    };

    let mut bin_slice: &'a [u8] = &[];
    let mut cursor = json_end;
    let mut chunk_idx = 1usize;
    while cursor < declared_len {
        if cursor + 8 > declared_len {
            diags.push(diag(
                "TL100",
                "error",
                format!(
                    "Truncated GLB chunk {} header at offset {} ({} byte(s) remaining).",
                    chunk_idx,
                    cursor,
                    declared_len - cursor
                ),
                None,
                None::<&str>,
            ));
            return None;
        }
        let clen =
            u32::from_le_bytes([glb[cursor], glb[cursor + 1], glb[cursor + 2], glb[cursor + 3]])
                as usize;
        let ctype = u32::from_le_bytes([
            glb[cursor + 4],
            glb[cursor + 5],
            glb[cursor + 6],
            glb[cursor + 7],
        ]);
        let cstart = cursor + 8;
        let Some(cend) = cstart.checked_add(clen).filter(|&end| end <= declared_len) else {
            diags.push(diag(
                "TL100",
                "error",
                format!(
                    "Truncated GLB chunk {}: declares {} bytes at offset {}, exceeding container length {}.",
                    chunk_idx, clen, cstart, declared_len
                ),
                None,
                None::<&str>,
            ));
            return None;
        };
        if chunk_idx == 1 && ctype == CHUNK_TYPE_BIN {
            bin_slice = &glb[cstart..cend];
        }
        cursor = cend;
        chunk_idx += 1;
    }

    Some((gltf, bin_slice))
}

fn has_meshopt(gltf: &Value) -> bool {
    gltf.get("bufferViews")
        .and_then(Value::as_array)
        .map(|bvs| {
            bvs.iter().any(|bv| {
                bv.get("extensions").and_then(Value::as_object).is_some_and(|e| {
                    e.contains_key("EXT_meshopt_compression")
                        || e.contains_key("KHR_meshopt_compression")
                })
            })
        })
        .unwrap_or(false)
}

fn accessor_component_size(comp_type: u64) -> Option<usize> {
    match comp_type {
        5120 | 5121 => Some(1),
        5122 | 5123 => Some(2),
        5125 | 5126 => Some(4),
        _ => None,
    }
}

fn accessor_type_components(ty: &str) -> Option<usize> {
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

/// Fast header-only image dimension inspection for PNG, JPEG, WebP, and KTX2 (zero pixel decode).
fn peek_image_dimensions(data: &[u8]) -> Option<(u32, u32)> {
    // PNG
    if data.len() >= 24 && &data[0..8] == b"\x89PNG\r\n\x1a\n" && &data[12..16] == b"IHDR" {
        let w = u32::from_be_bytes([data[16], data[17], data[18], data[19]]);
        let h = u32::from_be_bytes([data[20], data[21], data[22], data[23]]);
        return Some((w, h));
    }
    // KTX2
    if data.len() >= 28 && &data[0..12] == b"\xABKTX 20\xBB\r\n\x1A\n" {
        let w = u32::from_le_bytes([data[20], data[21], data[22], data[23]]);
        let h = u32::from_le_bytes([data[24], data[25], data[26], data[27]]);
        return Some((w, h));
    }
    // WebP
    if data.len() >= 30 && &data[0..4] == b"RIFF" && &data[8..12] == b"WEBP" {
        let tag = &data[12..16];
        if tag == b"VP8X" {
            let w = 1 + (data[24] as u32 | ((data[25] as u32) << 8) | ((data[26] as u32) << 16));
            let h = 1 + (data[27] as u32 | ((data[28] as u32) << 8) | ((data[29] as u32) << 16));
            return Some((w, h));
        } else if tag == b"VP8L" && data[20] == 0x2F {
            let bits = u32::from_le_bytes([data[21], data[22], data[23], data[24]]);
            let w = 1 + (bits & 0x3FFF);
            let h = 1 + ((bits >> 14) & 0x3FFF);
            return Some((w, h));
        } else if tag == b"VP8 " && data[23] == 0x9D && data[24] == 0x01 && data[25] == 0x2A {
            let w = (u16::from_le_bytes([data[26], data[27]]) & 0x3FFF) as u32;
            let h = (u16::from_le_bytes([data[28], data[29]]) & 0x3FFF) as u32;
            return Some((w, h));
        }
    }
    // JPEG SOF markers
    if data.len() >= 4 && data[0] == 0xFF && data[1] == 0xD8 {
        let mut i = 2usize;
        while i + 1 < data.len() {
            if data[i] != 0xFF {
                i += 1;
                continue;
            }
            while i < data.len() && data[i] == 0xFF {
                i += 1;
            }
            if i >= data.len() {
                break;
            }
            let marker = data[i];
            i += 1;
            if marker == 0xD9 || marker == 0xDA {
                break;
            }
            if (0xD0..=0xD8).contains(&marker) || marker == 0x01 {
                continue;
            }
            if i + 2 > data.len() {
                break;
            }
            let seg_len = u16::from_be_bytes([data[i], data[i + 1]]) as usize;
            if seg_len < 2 || i + seg_len > data.len() {
                break;
            }
            let is_sof = matches!(
                marker,
                0xC0 | 0xC1
                    | 0xC2
                    | 0xC3
                    | 0xC5
                    | 0xC6
                    | 0xC7
                    | 0xC9
                    | 0xCA
                    | 0xCB
                    | 0xCD
                    | 0xCE
                    | 0xCF
            );
            if is_sof && seg_len >= 7 {
                let h = u16::from_be_bytes([data[i + 3], data[i + 4]]) as u32;
                let w = u16::from_be_bytes([data[i + 5], data[i + 6]]) as u32;
                return Some((w, h));
            }
            i += seg_len;
        }
    }
    None
}

fn is_safe_media_url(val: &Value) -> bool {
    let Some(raw) = val.as_str() else {
        return false;
    };
    let s = raw.trim();
    if s.is_empty() || s.len() > 2048 || s.chars().any(|c| c.is_control()) {
        return false;
    }
    let lower = s.to_ascii_lowercase();
    if lower.starts_with("https://") {
        return !s.contains('\\');
    }
    // Reject all other schemes (`http:`, `javascript:`, `file:`, `data:`, etc.) and traversals.
    if s.contains(':')
        || s.contains("..")
        || s.contains('\\')
        || s.contains('%')
        || s.starts_with("//")
    {
        return false;
    }
    true
}

fn is_forbidden_proto_key(s: &str) -> bool {
    matches!(s, "__proto__" | "constructor" | "prototype")
}

fn is_safe_anchor_id(val: &Value) -> bool {
    let Some(s) = val.as_str() else {
        return false;
    };
    let t = s.trim();
    !t.is_empty()
        && t.len() <= 256
        && !is_forbidden_proto_key(t)
        && !t.chars().any(|c| c.is_control())
}

fn is_safe_sim_id(val: &Value) -> bool {
    let Some(s) = val.as_str() else {
        return false;
    };
    let t = s.trim();
    !t.is_empty()
        && t.len() <= 64
        && !is_forbidden_proto_key(t)
        && t.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b':' | b'-'))
}

fn closest_canonical_xr_key(key: &str, extra_allowed: &[&'static str]) -> Option<&'static str> {
    if key.len() > 64 {
        return None;
    }
    let lower = key.to_ascii_lowercase();
    let mut best: Option<&'static str> = None;
    let mut best_dist = 4usize;
    for &cand in CANONICAL_XR_KEYS.iter().chain(extra_allowed.iter()) {
        if cand == "traits" {
            continue;
        }
        let d = levenshtein_bounded(&lower, &cand.to_ascii_lowercase(), best_dist);
        if d < best_dist {
            best_dist = d;
            best = Some(cand);
        }
    }
    best
}

fn validate_light_override_obj(
    ov: &serde_json::Map<String, Value>,
    path: &str,
    label: &str,
    diags: &mut Vec<Diagnostic>,
    count: &mut usize,
) {
    for (fk, hi) in [
        ("intensity", 1e6_f64),
        ("intensityScale", 100.0),
        ("intensity_scale", 100.0),
        ("decay", 4.0),
    ] {
        if let Some(fv) = ov.get(fk).filter(|v| !v.is_null()) {
            let ok = fv.as_f64().is_some_and(|n| n.is_finite() && n >= 0.0 && n <= hi);
            if !ok {
                push_capped(
                    diags,
                    count,
                    MAX_SCHEMA_DIAGS,
                    diag(
                        "TL202",
                        "warning",
                        format!(
                            "{}.{} on '{}' must be a finite number in [0, {}].",
                            path, fk, label, hi
                        ),
                        Some(label.to_string()),
                        Some(format!("Set {} to a finite number between 0 and {}.", fk, hi)),
                    ),
                );
            }
        }
    }
    if let Some(c) = ov.get("color").filter(|v| !v.is_null()) {
        if crate::daylight::parse_mood_color(c).is_none() {
            push_capped(
                diags,
                count,
                MAX_SCHEMA_DIAGS,
                diag(
                    "TL202",
                    "warning",
                    format!(
                        "{}.color on '{}' must be a '#rrggbb'/'#rgb' hex string or linear [r, g, b] tuple.",
                        path, label
                    ),
                    Some(label.to_string()),
                    Some("Use a hex string like '#ffca8a' or linear [r, g, b] array."),
                ),
            );
        }
    }
}

fn validate_moods_field(
    moods_val: &Value,
    label: &str,
    diags: &mut Vec<Diagnostic>,
    count: &mut usize,
) {
    let Some(moods_obj) = moods_val.as_object() else {
        push_capped(
            diags,
            count,
            MAX_SCHEMA_DIAGS,
            diag(
                "TL202",
                "warning",
                format!("extras.xr.moods on '{}' must be an object mapping mood names to preset/override objects.", label),
                Some(label.to_string()),
                Some("Example: { \"dusk\": { \"intensity\": 2.4, \"color\": \"#ffca8a\" } }."),
            ),
        );
        return;
    };
    for (mk, mv) in moods_obj {
        if mk.is_empty() || is_forbidden_proto_key(mk) {
            push_capped(
                diags,
                count,
                MAX_SCHEMA_DIAGS,
                diag(
                    "TL203",
                    "error",
                    format!("Invalid or unsafe mood key {:?} on '{}'.", mk, label),
                    Some(label.to_string()),
                    Some("Use a non-empty key other than '__proto__', 'constructor', or 'prototype'."),
                ),
            );
            continue;
        }
        let Some(m_rec) = mv.as_object() else {
            push_capped(
                diags,
                count,
                MAX_SCHEMA_DIAGS,
                diag(
                    "TL202",
                    "warning",
                    format!("extras.xr.moods.{} on '{}' must be an object.", mk, label),
                    Some(label.to_string()),
                    Some("Provide an object of lighting/mood override fields."),
                ),
            );
            continue;
        };
        let path = format!("extras.xr.moods.{}", mk);
        validate_light_override_obj(m_rec, &path, label, diags, count);
        if let Some(ro) = m_rec.get("roleOverrides").or_else(|| m_rec.get("role_overrides")) {
            let Some(ro_rec) = ro.as_object() else {
                push_capped(
                    diags,
                    count,
                    MAX_SCHEMA_DIAGS,
                    diag(
                        "TL202",
                        "warning",
                        format!("{}.roleOverrides on '{}' must be an object.", path, label),
                        Some(label.to_string()),
                        Some("Map role names to { intensity?, intensityScale?, color?, decay? }."),
                    ),
                );
                continue;
            };
            for (rk, rv) in ro_rec {
                match rv.as_object() {
                    Some(r_rec) => validate_light_override_obj(
                        r_rec,
                        &format!("{}.roleOverrides.{}", path, rk),
                        label,
                        diags,
                        count,
                    ),
                    None => push_capped(
                        diags,
                        count,
                        MAX_SCHEMA_DIAGS,
                        diag(
                            "TL202",
                            "warning",
                            format!(
                                "{}.roleOverrides.{} on '{}' must be an object.",
                                path, rk, label
                            ),
                            Some(label.to_string()),
                            Some("Use { intensity?, intensityScale?, color?, decay? }."),
                        ),
                    ),
                }
            }
        }
        if let Some(mb) = m_rec.get("bloom") {
            if !is_empty_json_obj(mb) && crate::daylight::parse_mood_bloom_override(mb).is_none() {
                push_capped(
                    diags,
                    count,
                    MAX_SCHEMA_DIAGS,
                    diag(
                        "TL202",
                        "warning",
                        format!("{}.bloom on '{}' is malformed.", path, label),
                        Some(label.to_string()),
                        Some("Use null, boolean, non-negative number, or { enabled?, strength?, threshold?, radius? }."),
                    ),
                );
            }
        }
        if let Some(ms) = m_rec.get("sky").filter(|v| !v.is_null()) {
            if !is_empty_json_obj(ms) && crate::daylight::parse_mood_sky_override(ms).is_none() {
                push_capped(
                    diags,
                    count,
                    MAX_SCHEMA_DIAGS,
                    diag(
                        "TL202",
                        "warning",
                        format!("{}.sky on '{}' is malformed.", path, label),
                        Some(label.to_string()),
                        Some("Use 'gradient' | 'atmospheric' | 'twilight' or a partial sky options object."),
                    ),
                );
            }
        }
        if let Some(mf) = m_rec.get("fog") {
            if !is_empty_json_obj(mf)
                && !is_fog_suppressed(mf)
                && crate::daylight::parse_mood_fog_override(mf).is_none()
            {
                push_capped(
                    diags,
                    count,
                    MAX_SCHEMA_DIAGS,
                    diag(
                        "TL202",
                        "warning",
                        format!("{}.fog on '{}' is malformed.", path, label),
                        Some(label.to_string()),
                        Some("Use null, false, 'none', a fog string, or { type?, color?, near?, far?, density? }."),
                    ),
                );
            }
        }
    }
}

fn validate_reflection_probes(
    rp: &Value,
    label: &str,
    diags: &mut Vec<Diagnostic>,
    count: &mut usize,
) {
    if let Some(s) = rp.as_str() {
        if !s.trim().eq_ignore_ascii_case("auto") {
            push_capped(
                diags,
                count,
                MAX_SCHEMA_DIAGS,
                diag(
                    "TL202",
                    "warning",
                    format!("Invalid extras.xr.reflectionProbes string {:?} on '{}'.", s, label),
                    Some(label.to_string()),
                    Some("Expected \"auto\" or an array of up to 32 reflection probe objects."),
                ),
            );
        }
        return;
    }
    let Some(arr) = rp.as_array() else {
        push_capped(
            diags,
            count,
            MAX_SCHEMA_DIAGS,
            diag(
                "TL202",
                "warning",
                format!("extras.xr.reflectionProbes on '{}' must be \"auto\" or an array.", label),
                Some(label.to_string()),
                Some("Provide \"auto\" or an array of probe objects with position: [x, y, z]."),
            ),
        );
        return;
    };
    if arr.len() > crate::reflection_probe::MAX_REFLECTION_PROBES {
        push_capped(
            diags,
            count,
            MAX_SCHEMA_DIAGS,
            diag(
                "TL202",
                "warning",
                format!(
                    "extras.xr.reflectionProbes on '{}' has {} entries (max {}).",
                    label,
                    arr.len(),
                    crate::reflection_probe::MAX_REFLECTION_PROBES
                ),
                Some(label.to_string()),
                Some("Keep at most 32 reflection probes; extra entries are ignored at runtime."),
            ),
        );
    }
    for (i, item) in arr.iter().take(crate::reflection_probe::MAX_REFLECTION_PROBES).enumerate() {
        let Some(obj) = item.as_object() else {
            push_capped(
                diags,
                count,
                MAX_SCHEMA_DIAGS,
                diag(
                    "TL202",
                    "warning",
                    format!("extras.xr.reflectionProbes[{}] on '{}' must be an object.", i, label),
                    Some(label.to_string()),
                    Some("Each probe needs { position: [x, y, z], bounds?, radius?, resolution?, update?, priority?, id? }."),
                ),
            );
            continue;
        };
        if !obj.get("position").is_some_and(is_finite_vec3) {
            push_capped(
                diags,
                count,
                MAX_SCHEMA_DIAGS,
                diag(
                    "TL202",
                    "warning",
                    format!("extras.xr.reflectionProbes[{}].position on '{}' must be a finite [x, y, z] array.", i, label),
                    Some(label.to_string()),
                    None::<&str>,
                ),
            );
        }
        if let Some(b) = obj.get("bounds").filter(|v| !v.is_null()) {
            let ok = b.as_object().is_some_and(|bo| {
                bo.get("min").is_some_and(is_finite_vec3)
                    && bo.get("max").is_some_and(is_finite_vec3)
            });
            if !ok {
                push_capped(
                    diags,
                    count,
                    MAX_SCHEMA_DIAGS,
                    diag(
                        "TL202",
                        "warning",
                        format!("extras.xr.reflectionProbes[{}].bounds on '{}' must have finite min and max [x, y, z] arrays.", i, label),
                        Some(label.to_string()),
                        None::<&str>,
                    ),
                );
            }
        }
        if let Some(r) = obj.get("radius").filter(|v| !v.is_null()) {
            if !r.as_f64().is_some_and(|v| v.is_finite() && v > 0.0) {
                push_capped(
                    diags,
                    count,
                    MAX_SCHEMA_DIAGS,
                    diag(
                        "TL202",
                        "warning",
                        format!("extras.xr.reflectionProbes[{}].radius on '{}' must be a positive finite number.", i, label),
                        Some(label.to_string()),
                        None::<&str>,
                    ),
                );
            }
        }
        if let Some(res) = obj.get("resolution").filter(|v| !v.is_null()) {
            if !res.as_f64().is_some_and(|v| v.is_finite() && (32.0..=256.0).contains(&v)) {
                push_capped(
                    diags,
                    count,
                    MAX_SCHEMA_DIAGS,
                    diag(
                        "TL202",
                        "warning",
                        format!("extras.xr.reflectionProbes[{}].resolution on '{}' should be between 32 and 256 (clamped at runtime).", i, label),
                        Some(label.to_string()),
                        None::<&str>,
                    ),
                );
            }
        }
        if let Some(u) = obj.get("update").filter(|v| !v.is_null()) {
            let ok = u
                .as_str()
                .map(str::trim)
                .is_some_and(|s| s.eq_ignore_ascii_case("once") || s.eq_ignore_ascii_case("mood"));
            if !ok {
                push_capped(
                    diags,
                    count,
                    MAX_SCHEMA_DIAGS,
                    diag(
                        "TL202",
                        "warning",
                        format!("extras.xr.reflectionProbes[{}].update on '{}' must be \"once\" or \"mood\".", i, label),
                        Some(label.to_string()),
                        None::<&str>,
                    ),
                );
            }
        }
    }
}

fn validate_scene_level_xr(
    xr_val: &Value,
    label: &str,
    diags: &mut Vec<Diagnostic>,
    count: &mut usize,
) {
    let Some(obj) = xr_val.as_object() else {
        push_capped(
            diags,
            count,
            MAX_SCHEMA_DIAGS,
            diag(
                "TL201",
                "warning",
                format!("extras.xr on '{}' must be a plain object.", label),
                Some(label.to_string()),
                Some("Store XR metadata as a JSON object under extras.xr."),
            ),
        );
        return;
    };
    for key in obj.keys() {
        if CANONICAL_XR_KEYS.contains(&key.as_str())
            || EXTRA_SCENE_ASSET_XR_KEYS.contains(&key.as_str())
        {
            continue;
        }
        if *count >= MAX_SCHEMA_DIAGS {
            *count += 1;
            continue;
        }
        let closest = closest_canonical_xr_key(key, EXTRA_SCENE_ASSET_XR_KEYS);
        push_capped(
            diags,
            count,
            MAX_SCHEMA_DIAGS,
            diag(
                "TL201",
                "warning",
                match closest {
                    Some(c) => format!(
                        "Unknown key '{}' in extras.xr on '{}'; did you mean '{}'?",
                        key, label, c
                    ),
                    None => format!("Unknown key '{}' in extras.xr on '{}'.", key, label),
                },
                Some(label.to_string()),
                closest.map(|c| format!("Replace '{}' with '{}'.", key, c)),
            ),
        );
    }
    if let Some(rp) = obj.get("reflectionProbes").filter(|v| !v.is_null()) {
        validate_reflection_probes(rp, label, diags, count);
    }
    if let Some(fog) = obj.get("fog") {
        if !is_fog_suppressed(fog)
            && !is_empty_json_obj(fog)
            && crate::daylight::parse_fog_from_xr(xr_val).is_none()
            && !matches!(crate::daylight::parse_mood_fog_override(fog), Some(None))
        {
            push_capped(
                diags,
                count,
                MAX_SCHEMA_DIAGS,
                diag(
                    "TL202",
                    "warning",
                    format!("Malformed extras.xr.fog on '{}'.", label),
                    Some(label.to_string()),
                    Some("Expected 'none' or { type: 'linear'|'exp2'|'none', color: '#rrggbb', near?, far?, density? }."),
                ),
            );
        }
    }
    if let Some(sky) = obj.get("sky").filter(|v| !v.is_null()) {
        if !is_empty_json_obj(sky) && crate::daylight::parse_sky_from_xr(xr_val).is_none() {
            push_capped(
                diags,
                count,
                MAX_SCHEMA_DIAGS,
                diag(
                    "TL202",
                    "warning",
                    format!("Malformed extras.xr.sky on '{}'.", label),
                    Some(label.to_string()),
                    Some("Expected 'gradient' | 'atmospheric' | 'twilight' or { mode?, clouds?, iblNeutrality?, iblGroundLift? }."),
                ),
            );
        }
    }
    if let Some(solar) = obj.get("solar").filter(|v| !v.is_null()) {
        let parsed = crate::daylight::parse_solar_from_xr(xr_val);
        let lat_bad = solar
            .get("latitude")
            .and_then(Value::as_f64)
            .is_some_and(|lat| !lat.is_finite() || !(-90.0..=90.0).contains(&lat));
        let lon_bad = solar
            .get("longitude")
            .and_then(Value::as_f64)
            .is_some_and(|lon| !lon.is_finite() || !(-180.0..=180.0).contains(&lon));
        if parsed.is_none() || lat_bad || lon_bad {
            push_capped(
                diags,
                count,
                MAX_SCHEMA_DIAGS,
                diag(
                    "TL202",
                    "warning",
                    format!("Malformed extras.xr.solar on '{}'.", label),
                    Some(label.to_string()),
                    Some("Expected { latitude: -90..90, longitude?: -180..180, date?: 'YYYY-MM-DD', timeOfDay?: 0..24 }."),
                ),
            );
        }
    }
    if let Some(bloom) = obj.get("bloom") {
        if !is_empty_json_obj(bloom) && crate::daylight::parse_mood_bloom_override(bloom).is_none()
        {
            push_capped(
                diags,
                count,
                MAX_SCHEMA_DIAGS,
                diag(
                    "TL202",
                    "warning",
                    format!("Malformed extras.xr.bloom on '{}'.", label),
                    Some(label.to_string()),
                    Some("Expected null, boolean, non-negative number, or { enabled?, strength?, threshold?, radius? }."),
                ),
            );
        }
    }
    if let Some(lighting) = obj.get("lighting").filter(|v| !v.is_null()) {
        let is_preset_str = lighting.as_str().is_some_and(|s| !s.trim().is_empty());
        if !is_preset_str && crate::daylight::parse_lighting_from_xr(xr_val).is_none() {
            push_capped(
                diags,
                count,
                MAX_SCHEMA_DIAGS,
                diag(
                    "TL202",
                    "warning",
                    format!("Malformed extras.xr.lighting on '{}'.", label),
                    Some(label.to_string()),
                    Some("Provide a valid lighting options object or mood preset string."),
                ),
            );
        }
    }
    if let Some(moods) = obj.get("moods") {
        validate_moods_field(moods, label, diags, count);
    }
}

fn validate_material_prompt(
    mat_obj: &serde_json::Map<String, Value>,
    label: &str,
    diags: &mut Vec<Diagnostic>,
    count: &mut usize,
) {
    let Some(p) = mat_obj.get("prompt").filter(|v| !v.is_null()) else {
        return;
    };
    let canon = p.as_str().map(|s| s.trim()).unwrap_or("");
    if canon.is_empty() {
        push_capped(
            diags,
            count,
            MAX_SCHEMA_DIAGS,
            diag(
                "TL206",
                "warning",
                format!("extras.xr.material.prompt on '{}' must be a non-empty string.", label),
                Some(label.to_string()),
                Some("Describe the surface, e.g. prompt: 'weathered temple stone with moss'."),
            ),
        );
    } else if canon.chars().count() > 500 {
        push_capped(
            diags,
            count,
            MAX_SCHEMA_DIAGS,
            diag(
                "TL206",
                "error",
                format!(
                    "extras.xr.material.prompt on '{}' is {} characters (max 500).",
                    label,
                    canon.chars().count()
                ),
                Some(label.to_string()),
                Some("Shorten the prompt to at most 500 characters."),
            ),
        );
    } else if mat_obj.get("preset").is_none() && mat_obj.get("type").is_none() {
        push_capped(
            diags,
            count,
            MAX_SCHEMA_DIAGS,
            diag(
                "TL206",
                "warning",
                format!(
                    "extras.xr.material on '{}' has a prompt without an offline preset fallback.",
                    label
                ),
                Some(label.to_string()),
                Some("Add a fallback such as preset: 'brick'."),
            ),
        );
    }
}

fn is_finite_f32_json(v: &Value) -> bool {
    v.as_f64().is_some_and(|n| {
        let f = n as f32;
        f.is_finite()
    })
}

fn is_positive_finite_tile_json(v: &Value) -> bool {
    v.as_f64().is_some_and(|n| {
        let f = n as f32;
        f.is_finite() && f > 0.0 && ((1.0 / n) as f32).is_finite()
    })
}

fn validate_material_uv_and_knobs(
    mat_obj: &serde_json::Map<String, Value>,
    label: &str,
    diags: &mut Vec<Diagnostic>,
    count: &mut usize,
) {
    if let Some(uvs) = mat_obj.get("uvSpace").filter(|v| !v.is_null()) {
        if !matches!(uvs.as_str(), Some("mesh" | "world-metric")) {
            push_capped(
                diags,
                count,
                MAX_SCHEMA_DIAGS,
                diag(
                    "TL202",
                    "warning",
                    format!(
                        "extras.xr.material.uvSpace on '{}' must be 'mesh' or 'world-metric'.",
                        label
                    ),
                    Some(label.to_string()),
                    Some("Use 'mesh' | 'world-metric'."),
                ),
            );
        }
    }
    if let Some(ts) = mat_obj.get("tileSizeMeters").filter(|v| !v.is_null()) {
        let ok = is_positive_finite_tile_json(ts)
            || ts
                .as_array()
                .is_some_and(|a| a.len() == 2 && a.iter().all(is_positive_finite_tile_json));
        if !ok {
            push_capped(
                diags,
                count,
                MAX_SCHEMA_DIAGS,
                diag(
                    "TL202",
                    "warning",
                    format!(
                        "extras.xr.material.tileSizeMeters on '{}' must be a positive finite number or [u, v].",
                        label
                    ),
                    Some(label.to_string()),
                    Some("Use e.g. 2 or [2, 0.5]."),
                ),
            );
        }
    }
    if let Some(off) = mat_obj.get("uvOffsetMeters").filter(|v| !v.is_null()) {
        let ok = is_finite_f32_json(off)
            || off.as_array().is_some_and(|a| a.len() == 2 && a.iter().all(is_finite_f32_json));
        if !ok {
            push_capped(
                diags,
                count,
                MAX_SCHEMA_DIAGS,
                diag(
                    "TL202",
                    "warning",
                    format!(
                        "extras.xr.material.uvOffsetMeters on '{}' must be a finite number or [u, v] in meters.",
                        label
                    ),
                    Some(label.to_string()),
                    Some("Use e.g. 0.5 or [0.5, 0.25]."),
                ),
            );
        }
    }
    if let Some(rot) = mat_obj.get("uvRotationDeg").filter(|v| !v.is_null()) {
        if !is_finite_f32_json(rot) {
            push_capped(
                diags,
                count,
                MAX_SCHEMA_DIAGS,
                diag(
                    "TL202",
                    "warning",
                    format!(
                        "extras.xr.material.uvRotationDeg on '{}' must be a finite angle in degrees.",
                        label
                    ),
                    Some(label.to_string()),
                    Some("Use e.g. 90 or 45."),
                ),
            );
        }
    }
    if let Some(grain) = mat_obj.get("grain").filter(|v| !v.is_null()) {
        if !matches!(grain.as_str(), Some("cathedral" | "straight")) {
            push_capped(
                diags,
                count,
                MAX_SCHEMA_DIAGS,
                diag(
                    "TL202",
                    "warning",
                    format!(
                        "extras.xr.material.grain on '{}' must be 'cathedral' or 'straight'.",
                        label
                    ),
                    Some(label.to_string()),
                    Some("Use 'cathedral' | 'straight'."),
                ),
            );
        }
    }
    if let Some(weave) = mat_obj.get("weave").filter(|v| !v.is_null()) {
        if !matches!(weave.as_str(), Some("plain" | "twill" | "linen")) {
            push_capped(
                diags,
                count,
                MAX_SCHEMA_DIAGS,
                diag(
                    "TL202",
                    "warning",
                    format!(
                        "extras.xr.material.weave on '{}' must be 'plain', 'twill', or 'linen'.",
                        label
                    ),
                    Some(label.to_string()),
                    Some("Use 'plain' | 'twill' | 'linen'."),
                ),
            );
        }
    }
    let check_num = |key: &str,
                     lo: f64,
                     hi: f64,
                     strict_pos: bool,
                     diags: &mut Vec<Diagnostic>,
                     count: &mut usize| {
        let Some(v) = mat_obj.get(key).filter(|v| !v.is_null()) else { return };
        let ok = v.as_f64().is_some_and(|n| {
            n.is_finite() && if strict_pos { n > 0.0 && n <= hi } else { n >= lo && n <= hi }
        });
        if !ok {
            let range = if strict_pos { format!("(0, {hi}]") } else { format!("[{lo}, {hi}]") };
            push_capped(
                diags,
                count,
                MAX_SCHEMA_DIAGS,
                diag(
                    "TL202",
                    "warning",
                    format!(
                        "extras.xr.material.{key} on '{label}' must be a finite number in {range}."
                    ),
                    Some(label.to_string()),
                    Some(format!("Keep '{key}' within {range}.")),
                ),
            );
        }
    };
    check_num("waviness", 0.0, 1.0, false, diags, count);
    check_num("groutWidth", 0.005, 0.25, true, diags, count);
    check_num("bevel", 0.0, 1.0, false, diags, count);
    check_num("variation", 0.0, 1.0, false, diags, count);
}

fn validate_node_xr(
    xr_val: &Value,
    node_label: &str,
    node_names: &HashSet<&str>,
    diags: &mut Vec<Diagnostic>,
    count: &mut usize,
) {
    let Some(obj) = xr_val.as_object() else {
        push_capped(
            diags,
            count,
            MAX_SCHEMA_DIAGS,
            diag(
                "TL201",
                "warning",
                format!("extras.xr on node '{}' must be a plain object.", node_label),
                Some(node_label.to_string()),
                Some("Assign an object such as { \"grab\": true }."),
            ),
        );
        return;
    };
    for key in obj.keys() {
        if CANONICAL_XR_KEYS.contains(&key.as_str()) {
            continue;
        }
        if key == "tap" {
            push_capped(
                diags,
                count,
                MAX_SCHEMA_DIAGS,
                diag(
                    "TL202",
                    "warning",
                    format!("extras.xr.tap on node '{}' is not a supported trait.", node_label),
                    Some(node_label.to_string()),
                    Some("Use KHR_interactivity onSelect instead of extras.xr.tap."),
                ),
            );
            continue;
        }
        // Suppress legacy compat flags emitted alongside canonical `grab`/`scale` by serializer.
        if (key == "grabbable"
            && obj.contains_key("grab")
            && obj.get("grabbable").and_then(Value::as_bool) == Some(true))
            || (key == "scalable"
                && obj.contains_key("scale")
                && obj.get("scalable").and_then(Value::as_bool) == Some(true))
        {
            continue;
        }
        let lower = key.to_ascii_lowercase();
        if let Some(&(_, target)) = XR_KEY_SYNONYMS.iter().find(|&&(k, _)| k == lower) {
            push_capped(
                diags,
                count,
                MAX_SCHEMA_DIAGS,
                diag(
                    "TL201",
                    "info",
                    format!(
                        "Non-canonical key '{}' in extras.xr on node '{}'; did you mean '{}'?",
                        key, node_label, target
                    ),
                    Some(node_label.to_string()),
                    Some(format!("Replace '{}' with canonical trait '{}'.", key, target)),
                ),
            );
        } else {
            if *count >= MAX_SCHEMA_DIAGS {
                *count += 1;
                continue;
            }
            let closest = closest_canonical_xr_key(key, &[]);
            push_capped(
                diags,
                count,
                MAX_SCHEMA_DIAGS,
                diag(
                    "TL201",
                    "warning",
                    match closest {
                        Some(c) => format!(
                            "Unknown key '{}' in extras.xr on node '{}'; did you mean '{}'?",
                            key, node_label, c
                        ),
                        None => {
                            format!("Unknown key '{}' in extras.xr on node '{}'.", key, node_label)
                        }
                    },
                    Some(node_label.to_string()),
                    closest.map(|c| format!("Replace '{}' with '{}'.", key, c)),
                ),
            );
        }
    }

    for role_key in ["lightRole", "emissiveRole"] {
        if let Some(rv) = obj.get(role_key).filter(|v| !v.is_null()) {
            let ok = rv.as_str().and_then(crate::daylight::normalize_lighting_role).is_some();
            if !ok {
                push_capped(
                    diags,
                    count,
                    MAX_SCHEMA_DIAGS,
                    diag(
                        "TL202",
                        "warning",
                        format!("extras.xr.{} on node '{}' has unsupported value {}.", role_key, node_label, rv),
                        Some(node_label.to_string()),
                        Some("Supported values: 'interior', 'interior-lamp', 'exterior', 'exterior-night', 'exterior-lamp', 'task', 'accent', 'sun'."),
                    ),
                );
            }
        }
    }
    if let Some(rv) = obj.get("role").filter(|v| !v.is_null()) {
        if rv.as_str().is_none_or(|s| s.trim().is_empty()) {
            push_capped(
                diags,
                count,
                MAX_SCHEMA_DIAGS,
                diag(
                    "TL202",
                    "warning",
                    format!("extras.xr.role on node '{}' must be a non-empty string.", node_label),
                    Some(node_label.to_string()),
                    None::<&str>,
                ),
            );
        }
    }
    if let Some(iv) = obj.get("interact").filter(|v| !v.is_null() && v.as_bool() != Some(false)) {
        let valid_kind = iv
            .as_str()
            .map(|s| INTERACT_KINDS.contains(&s.trim().to_ascii_lowercase().as_str()))
            .or_else(|| {
                iv.as_object()
                    .and_then(|o| o.get("kind").or_else(|| o.get("type")))
                    .and_then(Value::as_str)
                    .map(|s| INTERACT_KINDS.contains(&s.trim().to_ascii_lowercase().as_str()))
            })
            .unwrap_or(false);
        if !valid_kind {
            push_capped(
                diags,
                count,
                MAX_SCHEMA_DIAGS,
                diag(
                    "TL201",
                    "warning",
                    format!("Unknown interact kind {} in extras.xr on node '{}'.", iv, node_label),
                    Some(node_label.to_string()),
                    Some("Use interact: 'door' | 'window' | 'drawer' | 'elevator'."),
                ),
            );
        }
    }
    for arr_bad in ["explode", "dimensions"] {
        if obj.get(arr_bad).is_some_and(Value::is_array) {
            push_capped(
                diags,
                count,
                MAX_SCHEMA_DIAGS,
                diag(
                    "TL202",
                    "warning",
                    format!(
                        "extras.xr.{} on node '{}' must be a boolean or object, not an array.",
                        arr_bad, node_label
                    ),
                    Some(node_label.to_string()),
                    None::<&str>,
                ),
            );
        }
    }
    if let Some(moods) = obj.get("moods") {
        validate_moods_field(moods, node_label, diags, count);
    }
    if let Some(mat_val) = obj.get("material") {
        if let Some(mat_obj) = mat_val.as_object() {
            validate_material_prompt(mat_obj, node_label, diags, count);
            validate_material_uv_and_knobs(mat_obj, node_label, diags, count);
        } else {
            push_capped(
                diags,
                count,
                MAX_SCHEMA_DIAGS,
                diag(
                    "TL202",
                    "warning",
                    format!("extras.xr.material on node '{}' must be an object.", node_label),
                    Some(node_label.to_string()),
                    None::<&str>,
                ),
            );
        }
    }

    let mut check_range = |path: &str, val: Option<&Value>, lo: f64, hi: f64| {
        let Some(v) = val else { return };
        let Some(n) = v.as_f64() else { return };
        if !n.is_finite() || n < lo || n > hi {
            push_capped(
                diags,
                count,
                MAX_SCHEMA_DIAGS,
                diag(
                    "TL202",
                    "warning",
                    format!(
                        "Numeric trait parameter '{}' ({}) on node '{}' is out of range [{}, {}].",
                        path, n, node_label, lo, hi
                    ),
                    Some(node_label.to_string()),
                    Some(format!("Keep '{}' within [{}, {}].", path, lo, hi)),
                ),
            );
        }
    };
    if let Some(o) = obj.get("scale").and_then(Value::as_object) {
        check_range("scale.min", o.get("min"), 0.001, 1000.0);
        let lo = o.get("min").and_then(Value::as_f64).unwrap_or(0.05).clamp(0.001, 1000.0);
        check_range("scale.max", o.get("max"), lo, 1000.0);
    }
    if let Some(o) = obj.get("orbit").and_then(Value::as_object) {
        check_range("orbit.radius", o.get("radius"), 0.01, 50.0);
        check_range("orbit.speed", o.get("speed"), -20.0, 20.0);
        check_range("orbit.height", o.get("height"), -10.0, 10.0);
    }
    if let Some(o) = obj.get("follow").and_then(Value::as_object) {
        if o.get("lazy").and_then(Value::as_bool) != Some(false) {
            check_range("follow.distance", o.get("distance"), 0.1, 10.0);
            check_range("follow.deadzoneDeg", o.get("deadzoneDeg"), 0.0, 90.0);
            check_range("follow.stiffness", o.get("stiffness"), 0.5, 40.0);
            check_range("follow.height", o.get("height"), -2.0, 2.0);
        }
    }
    if let Some(o) = obj.get("handles").and_then(Value::as_object) {
        check_range("handles.minScale", o.get("minScale"), 0.001, 1000.0);
        let lo = o.get("minScale").and_then(Value::as_f64).unwrap_or(0.1).clamp(0.001, 1000.0);
        check_range("handles.maxScale", o.get("maxScale"), lo, 1000.0);
    }
    if let Some(o) = obj.get("gaze").and_then(Value::as_object) {
        if o.get("enabled").and_then(Value::as_bool) != Some(false) {
            check_range("gaze.dwellMs", o.get("dwellMs"), 250.0, 10_000.0);
        }
    }
    if let Some(o) = obj.get("bloom").and_then(Value::as_object) {
        if o.get("enabled").and_then(Value::as_bool) != Some(false) {
            check_range(
                "bloom.strength",
                o.get("strength").or_else(|| o.get("intensity")),
                0.0,
                5.0,
            );
        }
    }
    if let Some(o) = obj.get("outline").and_then(Value::as_object) {
        if o.get("enabled").and_then(Value::as_bool) != Some(false) {
            let raw_t = o.get("thickness").or_else(|| o.get("width"));
            if !raw_t.and_then(Value::as_f64).is_some_and(|t| t > 0.0 && t < 0.25) {
                check_range("outline.thickness", raw_t, 0.5, 20.0);
            }
        }
    }

    // Security URL & identifier checks (TL203)
    let mut check_url = |field: &str, v: &Value| {
        if !is_safe_media_url(v) {
            push_capped(
                diags,
                count,
                MAX_SCHEMA_DIAGS,
                diag(
                    "TL203",
                    "error",
                    format!("Unsafe or disallowed media URL in '{}' ({}) on node '{}'.", field, v, node_label),
                    Some(node_label.to_string()),
                    Some("Use an 'https://' URL or a clean relative path without '..', '\\', '%', or custom schemes."),
                ),
            );
        }
    };
    if let Some(v) = obj.get("splatUrl").filter(|v| !v.is_null()) {
        check_url("splatUrl", v);
    }
    if let Some(v) = obj.get("audio").filter(|v| !v.is_null()) {
        if let Some(s) = v.as_str() {
            if !AMBIENT_SOUND_PRESETS.contains(&s.trim().to_ascii_lowercase().as_str()) {
                check_url("audio", v);
            }
        } else if let Some(src) = v.as_object().and_then(|o| o.get("src")).filter(|v| !v.is_null())
        {
            check_url("audio.src", src);
        }
    }
    if let Some(v) =
        obj.get("audioEmitter").or_else(|| obj.get("spatialAudio")).filter(|v| !v.is_null())
    {
        if let Some(s) = v.as_str() {
            if !AMBIENT_SOUND_PRESETS.contains(&s.trim().to_ascii_lowercase().as_str()) {
                check_url("audioEmitter", v);
            }
        } else if let Some(o) = v.as_object() {
            if let Some(src) =
                ["src", "url", "uri"].iter().find_map(|k| o.get(*k).filter(|v| !v.is_null()))
            {
                check_url("audioEmitter.src", src);
            }
        }
    }
    let mut check_anchor = |field: &str, v: &Value| {
        if !is_safe_anchor_id(v) {
            push_capped(
                diags,
                count,
                MAX_SCHEMA_DIAGS,
                diag(
                    "TL203",
                    "error",
                    format!("Unsafe or invalid identifier in '{}' ({}) on node '{}'.", field, v, node_label),
                    Some(node_label.to_string()),
                    Some("Identifiers must be non-empty strings without control chars or prototype-pollution keys."),
                ),
            );
        }
    };
    if let Some(id) = obj
        .get("anchor")
        .and_then(Value::as_object)
        .and_then(|o| o.get("id"))
        .filter(|v| !v.is_null())
    {
        check_anchor("anchor.id", id);
    }
    if let Some(id) = obj
        .get("anchorPersist")
        .and_then(Value::as_object)
        .and_then(|o| o.get("id"))
        .filter(|v| !v.is_null())
    {
        check_anchor("anchorPersist.id", id);
    }
    if let Some(grp) = obj
        .get("integrity")
        .and_then(Value::as_object)
        .and_then(|o| o.get("group"))
        .filter(|v| !v.is_null())
    {
        if !is_safe_sim_id(grp) {
            push_capped(
                diags,
                count,
                MAX_SCHEMA_DIAGS,
                diag(
                    "TL203",
                    "error",
                    format!(
                        "Unsafe identifier in 'integrity.group' ({}) on node '{}'.",
                        grp, node_label
                    ),
                    Some(node_label.to_string()),
                    Some("Use 1-64 chars of [A-Za-z0-9_.:-] without prototype-pollution keys."),
                ),
            );
        }
    }

    // Broken node references (TL204)
    let mut check_node_ref = |field: &str, v: Option<&Value>| {
        if let Some(name) = v.and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
            if !node_names.contains(name) {
                push_capped(
                    diags,
                    count,
                    MAX_SCHEMA_DIAGS,
                    diag(
                        "TL204",
                        "warning",
                        format!(
                            "extras.xr.{} on node '{}' references target node '{}', which does not exist in the GLB.",
                            field, node_label, name
                        ),
                        Some(node_label.to_string()),
                        Some(format!("Ensure a node named '{}' exists in gltf.nodes.", name)),
                    ),
                );
            }
        }
    };
    if let Some(o) = obj.get("orbit").and_then(Value::as_object) {
        check_node_ref("orbit.target", o.get("target"));
    }
    if let Some(sp) = obj.get("spawner") {
        if sp.is_string() {
            check_node_ref("spawner.template", Some(sp));
        } else if let Some(o) = sp.as_object() {
            check_node_ref("spawner.template", o.get("template"));
        }
    }
    if let Some(o) = obj.get("agent").and_then(Value::as_object) {
        if let Some(t) = o.get("target").filter(|v| !matches!(v.as_str(), Some("user" | "camera")))
        {
            check_node_ref("agent.target", Some(t));
        }
    }
    if let Some(o) = obj.get("ik").and_then(Value::as_object) {
        if o.get("enabled").and_then(Value::as_bool) != Some(false) {
            check_node_ref("ik.root", o.get("root"));
            check_node_ref("ik.mid", o.get("mid"));
            check_node_ref("ik.effector", o.get("effector"));
            if !o.get("target").is_some_and(Value::is_array) {
                check_node_ref("ik.target", o.get("target"));
            }
            let pole = o.get("pole").or_else(|| o.get("poleTarget"));
            if !pole.is_some_and(Value::is_array) {
                check_node_ref("ik.pole", pole);
            }
        }
    }
    if let Some(o) = obj.get("joint").and_then(Value::as_object) {
        if o.get("enabled").and_then(Value::as_bool) != Some(false) {
            check_node_ref("joint.target", o.get("target").or_else(|| o.get("connectedBody")));
        }
    }
}

fn validate_material_xr(
    mat: &Value,
    mat_label: &str,
    textures_len: usize,
    diags: &mut Vec<Diagnostic>,
    count: &mut usize,
) {
    let Some(xr_val) = mat.get("extras").and_then(|e| e.get("xr")) else {
        return;
    };
    let Some(obj) = xr_val.as_object() else {
        push_capped(
            diags,
            count,
            MAX_SCHEMA_DIAGS,
            diag(
                "TL201",
                "warning",
                format!("extras.xr on material '{}' must be an object.", mat_label),
                Some(mat_label.to_string()),
                None::<&str>,
            ),
        );
        return;
    };
    if let Some(rv) = obj.get("emissiveRole") {
        if rv.as_str().and_then(crate::daylight::normalize_lighting_role).is_none() {
            push_capped(
                diags,
                count,
                MAX_SCHEMA_DIAGS,
                diag(
                    "TL202",
                    "warning",
                    format!(
                        "extras.xr.emissiveRole on material '{}' has unsupported value {}.",
                        mat_label, rv
                    ),
                    Some(mat_label.to_string()),
                    None::<&str>,
                ),
            );
        }
    }
    if let Some(moods) = obj.get("moods") {
        validate_moods_field(moods, mat_label, diags, count);
    }
    if let Some(mval) = obj.get("material") {
        let Some(mobj) = mval.as_object() else {
            push_capped(
                diags,
                count,
                MAX_SCHEMA_DIAGS,
                diag(
                    "TL202",
                    "warning",
                    format!("extras.xr.material on material '{}' must be an object.", mat_label),
                    Some(mat_label.to_string()),
                    None::<&str>,
                ),
            );
            return;
        };
        if mobj.get("deferred").and_then(Value::as_bool) == Some(true)
            && crate::material_preset::parse_deferred_material_recipe(&mat["extras"]).is_none()
        {
            push_capped(
                diags,
                count,
                MAX_SCHEMA_DIAGS,
                diag(
                    "TL202",
                    "warning",
                    format!(
                        "Malformed deferred procedural recipe in extras.xr.material on material '{}'.",
                        mat_label
                    ),
                    Some(mat_label.to_string()),
                    Some("Verify 'preset' is a known procedural preset and numeric/color fields are valid."),
                ),
            );
        }
        validate_material_prompt(mobj, mat_label, diags, count);
        validate_material_uv_and_knobs(mobj, mat_label, diags, count);
    }
    if let Some(lme) = obj.get("lightMapElectric") {
        if let Some(eo) = lme.as_object() {
            match eo.get("index").and_then(Value::as_u64) {
                Some(idx) if usize::try_from(idx).map_or(true, |u| u >= textures_len) => {
                    push_capped(
                        diags,
                        count,
                        MAX_SCHEMA_DIAGS,
                        diag(
                            "TL202",
                            "warning",
                            format!(
                                "extras.xr.lightMapElectric on material '{}' references texture index {} (only {} textures).",
                                mat_label, idx, textures_len
                            ),
                            Some(mat_label.to_string()),
                            None::<&str>,
                        ),
                    );
                }
                None => push_capped(
                    diags,
                    count,
                    MAX_SCHEMA_DIAGS,
                    diag(
                        "TL202",
                        "warning",
                        format!(
                            "extras.xr.lightMapElectric on material '{}' is missing a valid texture index.",
                            mat_label
                        ),
                        Some(mat_label.to_string()),
                        Some("Provide { index: <textureIdx>, texCoord?, intensity? }."),
                    ),
                ),
                _ => {}
            }
            for (field, raw_tc) in [
                ("texCoord", eo.get("texCoord")),
                (
                    "extensions.KHR_texture_transform.texCoord",
                    lme.pointer("/extensions/KHR_texture_transform/texCoord"),
                ),
            ] {
                if let Some(tcv) = raw_tc.filter(|v| !v.is_null()) {
                    if tcv.as_u64().is_none() {
                        push_capped(
                            diags,
                            count,
                            MAX_SCHEMA_DIAGS,
                            diag(
                                "TL202",
                                "warning",
                                format!(
                                    "extras.xr.lightMapElectric.{} on material '{}' must be a non-negative integer.",
                                    field, mat_label
                                ),
                                Some(mat_label.to_string()),
                                None::<&str>,
                            ),
                        );
                    }
                }
            }
            if let Some(iv) = eo.get("intensity").filter(|v| !v.is_null()) {
                if !iv.as_f64().is_some_and(|n| n.is_finite() && n >= 0.0) {
                    push_capped(
                        diags,
                        count,
                        MAX_SCHEMA_DIAGS,
                        diag(
                            "TL202",
                            "warning",
                            format!(
                                "extras.xr.lightMapElectric.intensity on material '{}' must be a finite number >= 0.",
                                mat_label
                            ),
                            Some(mat_label.to_string()),
                            None::<&str>,
                        ),
                    );
                }
            }
        } else {
            push_capped(
                diags,
                count,
                MAX_SCHEMA_DIAGS,
                diag(
                    "TL202",
                    "warning",
                    format!(
                        "extras.xr.lightMapElectric on material '{}' must be an object.",
                        mat_label
                    ),
                    Some(mat_label.to_string()),
                    Some("Provide { index: <textureIdx>, texCoord?, intensity? }."),
                ),
            );
        }
    }
    if let Some(lmm) = obj.get("lightMapMoods") {
        let Some(lmm_obj) = lmm.as_object() else {
            push_capped(
                diags,
                count,
                MAX_SCHEMA_DIAGS,
                diag(
                    "TL202",
                    "warning",
                    format!(
                        "extras.xr.lightMapMoods on material '{}' must be an object.",
                        mat_label
                    ),
                    Some(mat_label.to_string()),
                    Some("Map mood names to { index: <textureIdx>, texCoord?, intensity? }."),
                ),
            );
            return;
        };
        if lmm_obj.len() > 16 {
            push_capped(
                diags,
                count,
                MAX_SCHEMA_DIAGS,
                diag(
                    "TL202",
                    "warning",
                    format!(
                        "extras.xr.lightMapMoods on material '{}' has {} entries (max 16).",
                        mat_label,
                        lmm_obj.len()
                    ),
                    Some(mat_label.to_string()),
                    Some("Keep at most 16 mood lightmap overrides per material."),
                ),
            );
        }
        for (mk, mv) in lmm_obj {
            if mk.is_empty() || is_forbidden_proto_key(mk) {
                push_capped(
                    diags,
                    count,
                    MAX_SCHEMA_DIAGS,
                    diag(
                        "TL203",
                        "error",
                        format!(
                            "Invalid or unsafe lightMapMoods key {:?} on material '{}'.",
                            mk, mat_label
                        ),
                        Some(mat_label.to_string()),
                        None::<&str>,
                    ),
                );
                continue;
            }
            let Some(mo) = mv.as_object() else {
                push_capped(
                    diags,
                    count,
                    MAX_SCHEMA_DIAGS,
                    diag(
                        "TL202",
                        "warning",
                        format!(
                            "extras.xr.lightMapMoods.{} on material '{}' must be an object.",
                            mk, mat_label
                        ),
                        Some(mat_label.to_string()),
                        None::<&str>,
                    ),
                );
                continue;
            };
            let tex_idx = mo
                .get("index")
                .and_then(Value::as_u64)
                .or_else(|| mo.get("texture").and_then(|t| t.get("index")).and_then(Value::as_u64));
            let has_str_tex =
                mo.get("texture").and_then(Value::as_str).is_some_and(|s| !s.is_empty());
            match tex_idx {
                Some(idx) if usize::try_from(idx).map_or(true, |u| u >= textures_len) => {
                    push_capped(
                        diags,
                        count,
                        MAX_SCHEMA_DIAGS,
                        diag(
                            "TL202",
                            "warning",
                            format!(
                                "extras.xr.lightMapMoods.{} on material '{}' references texture index {} (only {} textures).",
                                mk, mat_label, idx, textures_len
                            ),
                            Some(mat_label.to_string()),
                            None::<&str>,
                        ),
                    );
                }
                None if !has_str_tex => push_capped(
                    diags,
                    count,
                    MAX_SCHEMA_DIAGS,
                    diag(
                        "TL202",
                        "warning",
                        format!(
                            "extras.xr.lightMapMoods.{} on material '{}' is missing a valid texture index.",
                            mk, mat_label
                        ),
                        Some(mat_label.to_string()),
                        None::<&str>,
                    ),
                ),
                _ => {}
            }
            if let Some(iv) = mo.get("intensity").filter(|v| !v.is_null()) {
                if !iv.as_f64().is_some_and(|n| n.is_finite() && n >= 0.0) {
                    push_capped(
                        diags,
                        count,
                        MAX_SCHEMA_DIAGS,
                        diag(
                            "TL202",
                            "warning",
                            format!(
                                "extras.xr.lightMapMoods.{}.intensity on material '{}' must be a finite number >= 0.",
                                mk, mat_label
                            ),
                            Some(mat_label.to_string()),
                            None::<&str>,
                        ),
                    );
                }
            }
        }
    }
}

fn validate_khr_light_xr(
    light: &Value,
    light_label: &str,
    diags: &mut Vec<Diagnostic>,
    count: &mut usize,
) {
    let Some(xr_val) = light.get("extras").and_then(|e| e.get("xr")) else {
        return;
    };
    let Some(obj) = xr_val.as_object() else {
        push_capped(
            diags,
            count,
            MAX_SCHEMA_DIAGS,
            diag(
                "TL201",
                "warning",
                format!("extras.xr on light '{}' must be an object.", light_label),
                Some(light_label.to_string()),
                None::<&str>,
            ),
        );
        return;
    };
    if let Some(rv) = obj.get("lightRole") {
        if rv.as_str().and_then(crate::daylight::normalize_lighting_role).is_none() {
            push_capped(
                diags,
                count,
                MAX_SCHEMA_DIAGS,
                diag(
                    "TL202",
                    "warning",
                    format!(
                        "extras.xr.lightRole on light '{}' has unsupported value {}.",
                        light_label, rv
                    ),
                    Some(light_label.to_string()),
                    None::<&str>,
                ),
            );
        }
    }
    if let Some(rv) = obj.get("role") {
        if rv.as_str().is_none_or(|s| s.trim().is_empty()) {
            push_capped(
                diags,
                count,
                MAX_SCHEMA_DIAGS,
                diag(
                    "TL202",
                    "warning",
                    format!(
                        "extras.xr.role on light '{}' must be a non-empty string.",
                        light_label
                    ),
                    Some(light_label.to_string()),
                    None::<&str>,
                ),
            );
        }
    }
    if let Some(moods) = obj.get("moods") {
        validate_moods_field(moods, light_label, diags, count);
    }
}

const ALLOWED_BOOKMARK_KEYS: &[&str] = &[
    "name",
    "mode",
    "eye",
    "target",
    "yawDeg",
    "pitchDeg",
    "eyeHeight",
    "fovDeg",
    "lensShift",
];

const ALLOWED_BOOKMARK_MODES: &[&str] = &["orbit", "walk", "fly"];

fn is_finite_vec3(v: &Value) -> bool {
    v.as_array()
        .is_some_and(|arr| arr.len() == 3 && arr.iter().all(|e| e.as_f64().is_some_and(f64::is_finite)))
}

fn validate_bookmark_entry(
    raw: &Value,
    label: &str,
    diags: &mut Vec<Diagnostic>,
    count: &mut usize,
) {
    let Some(obj) = raw.as_object() else {
        push_capped(
            diags,
            count,
            MAX_SCHEMA_DIAGS,
            diag(
                "TL202",
                "warning",
                format!("Bookmark {} must be a plain object.", label),
                None,
                Some(
                    "Use { name, eye: [x, y, z], target: [tx, ty, tz] } or { name, eye: [x, y, z], yawDeg }.",
                ),
            ),
        );
        return;
    };
    for key in obj.keys() {
        if ALLOWED_BOOKMARK_KEYS.contains(&key.as_str()) {
            continue;
        }
        let kl = key.to_ascii_lowercase();
        let hint = match kl.as_str() {
            "lookat" | "look_at" | "look" | "direction" | "dir" | "aim" | "aimat" | "aim_at"
            | "orientation" | "rotation" | "facing" | "yaw" | "pitch" => {
                "Use 'target: [x, y, z]' or 'yawDeg'/'pitchDeg'."
            }
            "pos" | "position" | "eyepos" | "eye_pos" | "eyeposition" | "eye_position"
            | "cameraposition" | "camera_position" | "origin" | "location" | "coords" | "xyz" => {
                "Use 'eye: [x, y, z]' (camera eye position in world meters)."
            }
            _ => {
                "Allowed bookmark keys: name, mode, eye, target, yawDeg, pitchDeg, eyeHeight, fovDeg, lensShift."
            }
        };
        push_capped(
            diags,
            count,
            MAX_SCHEMA_DIAGS,
            diag(
                "TL201",
                "warning",
                format!("Unknown key '{}' on bookmark {}.", key, label),
                None,
                Some(hint),
            ),
        );
    }
    let name_valid = obj.get("name").and_then(Value::as_str).is_some_and(|s| !s.trim().is_empty());
    if !name_valid {
        push_capped(
            diags,
            count,
            MAX_SCHEMA_DIAGS,
            diag(
                "TL202",
                "warning",
                format!("Bookmark {} is missing a non-empty 'name' string.", label),
                None,
                Some("Give each bookmark a descriptive 'name' string."),
            ),
        );
    }
    if let Some(mv) = obj.get("mode") {
        let mode_valid = mv.as_str().map(str::trim).is_some_and(|s| {
            ALLOWED_BOOKMARK_MODES.iter().any(|allowed| allowed.eq_ignore_ascii_case(s))
        });
        if !mode_valid {
            push_capped(
                diags,
                count,
                MAX_SCHEMA_DIAGS,
                diag(
                    "TL202",
                    "warning",
                    format!(
                        "Bookmark {} has invalid 'mode' (expected 'orbit', 'walk', or 'fly').",
                        label
                    ),
                    None,
                    Some("Use 'orbit', 'walk', or 'fly'."),
                ),
            );
        }
    }
    match obj.get("eye") {
        None => {
            push_capped(
                diags,
                count,
                MAX_SCHEMA_DIAGS,
                diag(
                    "TL202",
                    "warning",
                    format!("Bookmark {} is missing required 'eye'.", label),
                    None,
                    Some("Use 'eye: [x, y, z]' (camera eye position in world meters)."),
                ),
            );
        }
        Some(ev) if !is_finite_vec3(ev) => {
            push_capped(
                diags,
                count,
                MAX_SCHEMA_DIAGS,
                diag(
                    "TL202",
                    "warning",
                    format!(
                        "Bookmark {} has invalid 'eye' (expected [x, y, z] of 3 finite numbers).",
                        label
                    ),
                    None,
                    Some("Provide 'eye' as a finite 3-number array [x, y, z]."),
                ),
            );
        }
        Some(_) => {}
    }
    let target_opt = obj.get("target");
    if let Some(tv) = target_opt {
        if !is_finite_vec3(tv) {
            push_capped(
                diags,
                count,
                MAX_SCHEMA_DIAGS,
                diag(
                    "TL202",
                    "warning",
                    format!(
                        "Bookmark {} has invalid 'target' (expected [x, y, z] of 3 finite numbers).",
                        label
                    ),
                    None,
                    Some("Provide 'target' as a finite 3-number array [tx, ty, tz]."),
                ),
            );
        }
    }
    for nk in ["yawDeg", "pitchDeg", "eyeHeight", "fovDeg", "lensShift"] {
        if let Some(nv) = obj.get(nk) {
            if !nv.as_f64().is_some_and(f64::is_finite) {
                push_capped(
                    diags,
                    count,
                    MAX_SCHEMA_DIAGS,
                    diag(
                        "TL202",
                        "warning",
                        format!(
                            "Bookmark {} has invalid '{}' (expected a finite number).",
                            label, nk
                        ),
                        None,
                        Some("Provide numeric bookmark fields as finite numbers."),
                    ),
                );
            }
        }
    }
    if target_opt.is_none() && !obj.contains_key("yawDeg") {
        let is_walk_or_fly = obj.get("mode").and_then(Value::as_str).map(str::trim).is_some_and(
            |s| s.eq_ignore_ascii_case("walk") || s.eq_ignore_ascii_case("fly"),
        );
        let msg = if is_walk_or_fly {
            format!(
                "Bookmark {} omits 'target' and 'yawDeg'; camera will keep its current / -Z orientation.",
                label
            )
        } else {
            format!(
                "Bookmark {} omits 'target' and 'yawDeg'; orbit bookmarks default their target to [0, 0, 0].",
                label
            )
        };
        push_capped(
            diags,
            count,
            MAX_SCHEMA_DIAGS,
            diag("TL202", "warning", msg, None, Some("Specify 'target: [x, y, z]' or 'yawDeg'.")),
        );
    }
}

fn validate_bookmarks_list(
    raw: &Value,
    scope: &str,
    diags: &mut Vec<Diagnostic>,
    count: &mut usize,
) {
    let Some(arr) = raw.as_array() else {
        push_capped(
            diags,
            count,
            MAX_SCHEMA_DIAGS,
            diag(
                "TL202",
                "warning",
                format!(
                    "extras.threeLive.bookmarks on '{}' must be an array of bookmark objects.",
                    scope
                ),
                Some(scope.to_string()),
                Some(
                    "Set extras.threeLive.bookmarks to an array of { name, eye, target|yawDeg } objects.",
                ),
            ),
        );
        return;
    };
    for (i, item) in arr.iter().enumerate() {
        let lbl = format!("{}.extras.threeLive.bookmarks[{}]", scope, i);
        validate_bookmark_entry(item, &lbl, diags, count);
    }
}

/// Checks `nodes[*].children` for cycles using iterative 3-color DFS.
fn detect_node_hierarchy_cycle(nodes: &[Value]) -> Option<usize> {
    // 0 = unvisited, 1 = visiting, 2 = done
    let mut state = vec![0u8; nodes.len()];
    let mut stack: Vec<(usize, usize)> = Vec::new();
    for start in 0..nodes.len() {
        if state[start] != 0 {
            continue;
        }
        state[start] = 1;
        stack.push((start, 0));
        while let Some((u, ci)) = stack.pop() {
            let children = nodes[u].get("children").and_then(Value::as_array);
            let len = children.map(|a| a.len()).unwrap_or(0);
            if ci >= len {
                state[u] = 2;
                continue;
            }
            stack.push((u, ci + 1));
            if let Some(v) = children
                .and_then(|a| a.get(ci))
                .and_then(Value::as_u64)
                .and_then(|x| usize::try_from(x).ok())
            {
                if v < nodes.len() {
                    if state[v] == 1 {
                        return Some(v);
                    }
                    if state[v] == 0 {
                        state[v] = 1;
                        stack.push((v, 0));
                    }
                }
            }
        }
    }
    None
}

/// Extracts node indices referenced by `KHR_interactivity` `onSelect` events and validates OOB
/// `/nodes/<idx>/...` JSON pointers (`TL204`).
fn inspect_khr_interactivity(
    gltf: &Value,
    nodes_len: usize,
    diags: &mut Vec<Diagnostic>,
    schema_count: &mut usize,
) -> HashSet<usize> {
    let mut interactive_nodes = HashSet::new();
    let Some(graphs) = gltf
        .get("extensions")
        .and_then(|e| e.get("KHR_interactivity"))
        .and_then(|k| k.get("graphs"))
        .and_then(Value::as_array)
    else {
        return interactive_nodes;
    };
    for graph in graphs {
        let decls = graph.get("declarations").and_then(Value::as_array);
        let Some(gnodes) = graph.get("nodes").and_then(Value::as_array) else {
            continue;
        };
        for gn in gnodes {
            let op = gn
                .get("op")
                .and_then(Value::as_str)
                .or_else(|| {
                    let di = gn
                        .get("declaration")
                        .and_then(Value::as_u64)
                        .and_then(|u| usize::try_from(u).ok())?;
                    decls?.get(di)?.get("op")?.as_str()
                })
                .unwrap_or("");
            let cfg = gn.get("configuration").and_then(Value::as_object);
            let read_node_idx = |key: &str| -> Option<usize> {
                let raw = cfg?.get(key)?;
                let u = raw
                    .as_u64()
                    .or_else(|| raw.get("value").and_then(|v| v.as_array())?.first()?.as_u64())
                    .or_else(|| raw.get("value").and_then(Value::as_u64))?;
                usize::try_from(u).ok()
            };
            if matches!(op, "event/onSelect" | "pointer/onSelect" | "scene/onSelect") {
                if let Some(ni) = read_node_idx("nodeIndex").or_else(|| read_node_idx("node")) {
                    if ni < nodes_len {
                        interactive_nodes.insert(ni);
                    } else {
                        push_capped(
                            diags,
                            schema_count,
                            MAX_SCHEMA_DIAGS,
                            diag(
                                "TL204",
                                "warning",
                                format!(
                                    "KHR_interactivity {} references node index {} (only {} nodes).",
                                    op, ni, nodes_len
                                ),
                                None,
                                None::<&str>,
                            ),
                        );
                    }
                }
            }
            if let Some(ptr) = cfg.and_then(|c| c.get("pointer")).and_then(|v| {
                v.as_str()
                    .or_else(|| v.get("value").and_then(Value::as_str))
                    .or_else(|| v.get("value").and_then(Value::as_array)?.first()?.as_str())
            }) {
                if let Some(rest) = ptr.strip_prefix("/nodes/") {
                    if let Some(seg) = rest.split('/').next() {
                        if !seg.is_empty() && seg.bytes().all(|b| b.is_ascii_digit()) {
                            if let Ok(ni) = seg.parse::<usize>() {
                                if ni >= nodes_len {
                                    push_capped(
                                        diags,
                                        schema_count,
                                        MAX_SCHEMA_DIAGS,
                                        diag(
                                            "TL204",
                                            "warning",
                                            format!(
                                                "KHR_interactivity pointer {:?} references out-of-range node {} (only {} nodes).",
                                                ptr, ni, nodes_len
                                            ),
                                            None,
                                            None::<&str>,
                                        ),
                                    );
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    interactive_nodes
}

fn parse_camera_target_str(s: &str) -> Option<[f32; 3]> {
    let parts: Vec<f32> = s
        .split_whitespace()
        .filter_map(|tok| {
            let trimmed = tok.strip_suffix('m').unwrap_or(tok);
            trimmed.parse::<f32>().ok().filter(|v| v.is_finite())
        })
        .collect();
    if parts.len() == 3 {
        Some([parts[0], parts[1], parts[2]])
    } else {
        None
    }
}

fn extract_authored_camera(gltf: &Value, scene: &SceneGraph) -> Option<CameraConfig> {
    let cameras = gltf.get("cameras").and_then(Value::as_array)?;
    let gnodes = gltf.get("nodes").and_then(Value::as_array)?;
    let (node_idx, cam_idx) = gnodes.iter().enumerate().find_map(|(ni, gn)| {
        let ci = gn.get("camera").and_then(Value::as_u64).and_then(|u| usize::try_from(u).ok())?;
        if ci < cameras.len() {
            Some((ni, ci))
        } else {
            None
        }
    })?;
    let cam = &cameras[cam_idx];
    let fov = if cam.get("type").and_then(Value::as_str) == Some("perspective") {
        cam.get("perspective")
            .and_then(|p| p.get("yfov"))
            .and_then(Value::as_f64)
            .filter(|v| v.is_finite() && *v > 0.01 && *v < std::f64::consts::PI)
            .map(|rad| rad.to_degrees() as f32)
            .unwrap_or(45.0)
    } else {
        45.0
    };
    let worlds = compute_node_world_matrices(scene);
    let m = worlds.get(node_idx)?;
    let pos = [m[12], m[13], m[14]];
    if !pos.iter().all(|v| v.is_finite()) {
        return None;
    }
    let scenes_len = gltf.get("scenes").and_then(Value::as_array).map(|a| a.len()).unwrap_or(0);
    let active_idx = gltf
        .get("scene")
        .and_then(Value::as_u64)
        .and_then(|u| usize::try_from(u).ok())
        .filter(|&i| i < scenes_len)
        .unwrap_or(0);
    let target = gltf["scenes"][active_idx]["extras"]["threeLive"]["cameraOptions"]["cameraTarget"]
        .as_str()
        .and_then(parse_camera_target_str)
        .unwrap_or_else(|| {
            // glTF cameras look down local -Z.
            let mut fx = -m[8];
            let mut fy = -m[9];
            let mut fz = -m[10];
            let len = (fx * fx + fy * fy + fz * fz).sqrt();
            if len > 1e-6 && len.is_finite() {
                fx /= len;
                fy /= len;
                fz /= len;
            } else {
                fx = 0.0;
                fy = 0.0;
                fz = -1.0;
            }
            [pos[0] + fx * 5.0, pos[1] + fy * 5.0, pos[2] + fz * 5.0]
        });
    Some(CameraConfig { fov, position: pos, target })
}

/// Validates binary glTF 2.0 (`.glb`) wire bytes without panicking on corrupt inputs, returning
/// the decoded [`SceneGraph`] (when readable) alongside all structured `TL1xx`, `TL2xx`, `TL304`,
/// and `TL5xx` diagnostics. Pass the result to [`build_validation_report`] to run the full
/// `TL301–TL311` spatial and `TL601–TL606` accessibility linter.
pub fn validate_glb_bytes(glb: &[u8]) -> (Option<SceneGraph>, Vec<Diagnostic>) {
    let mut diags = Vec::new();
    let active = active_limits();
    let strict = CompilerLimits::strict();

    let max_glb_bytes = active.max_usdz_archive_bytes();
    if glb.len() > max_glb_bytes {
        diags.push(diag(
            "TL105",
            "error",
            format!(
                "GLB size ({} bytes) exceeds active limit ({} bytes, profile: {}).",
                glb.len(),
                max_glb_bytes,
                active.profile_name()
            ),
            None,
            Some("Compress geometry/textures or pass --limits-profile web|studio (or --max-heap-mb)."),
        ));
        return (None, diags);
    }

    let Some((raw_gltf, raw_bin)) = parse_raw_glb(glb, &mut diags) else {
        return (None, diags);
    };

    let mut struct_count = 0usize;
    let mut schema_count = 0usize;
    let mut quota_count = 0usize;
    let mut info_count = 0usize;

    // Preserve original extension declarations before optional meshopt decompression strips them.
    let orig_ext_required: Vec<String> = raw_gltf
        .get("extensionsRequired")
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect())
        .unwrap_or_default();
    let orig_ext_used: Vec<String> = raw_gltf
        .get("extensionsUsed")
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect())
        .unwrap_or_default();

    for ext in &orig_ext_required {
        if !SUPPORTED_GLTF_EXTENSIONS.contains(&ext.as_str()) {
            push_capped(
                &mut diags,
                &mut struct_count,
                MAX_STRUCTURAL_DIAGS,
                diag(
                    "TL100",
                    "error",
                    format!("Unsupported required glTF extension '{}' in extensionsRequired.", ext),
                    None,
                    Some("Re-export using supported extensions (e.g. KHR_mesh_quantization / EXT_meshopt_compression)."),
                ),
            );
        }
    }
    for ext in &orig_ext_used {
        if !SUPPORTED_GLTF_EXTENSIONS.contains(&ext.as_str())
            && !orig_ext_required.iter().any(|r| r == ext)
        {
            push_capped(
                &mut diags,
                &mut info_count,
                MAX_INFO_DIAGS,
                diag(
                    "TL114",
                    "info",
                    format!("Unrecognized optional glTF extension '{}' in extensionsUsed; viewers may ignore it.", ext),
                    None,
                    None::<&str>,
                ),
            );
        }
    }

    // Check external non-data buffer URIs (TL103) *before* meshopt decompression.
    if let Some(raw_buffers) = raw_gltf.get("buffers").and_then(Value::as_array) {
        for (bi, buf) in raw_buffers.iter().enumerate() {
            if let Some(uri) = buf.get("uri").and_then(Value::as_str) {
                if strip_ascii_prefix_ignore_case(uri.trim_start(), "data:").is_none() {
                    push_capped(
                        &mut diags,
                        &mut struct_count,
                        MAX_STRUCTURAL_DIAGS,
                        diag(
                            "TL103",
                            "error",
                            format!("buffers[{}] references external non-data URI {:?}; GLB must be self-contained.", bi, uri),
                            None,
                            Some("Embed all buffer data in the GLB binary chunk (BIN) or a data: URI."),
                        ),
                    );
                }
            }
        }
    }

    // Decompress EXT_meshopt_compression / KHR_meshopt_compression via shared decompressor.
    let decoded_owned: Option<Vec<u8>> = if has_meshopt(&raw_gltf) {
        match crate::glb_compress::decompress_meshopt_glb(glb) {
            Ok(bytes) => Some(bytes),
            Err(e) => {
                let code = if e.starts_with("SecurityError:") { "TL105" } else { "TL100" };
                diags.push(diag(
                    code,
                    "error",
                    format!("Failed to decode EXT_meshopt_compression payload: {}", e),
                    None,
                    Some("Verify the meshopt-compressed bufferViews are valid and within active memory limits."),
                ));
                return (None, diags);
            }
        }
    } else {
        None
    };

    // Reuse `(raw_gltf, raw_bin)` directly when no meshopt decompression ran.
    let (work_bytes, gltf, bin): (&[u8], Value, &[u8]) = match decoded_owned.as_deref() {
        Some(decoded) => {
            let mut scratch_diags = Vec::new();
            let Some((g, b)) = parse_raw_glb(decoded, &mut scratch_diags) else {
                diags.extend(scratch_diags);
                return (None, diags);
            };
            (decoded, g, b)
        }
        None => (glb, raw_gltf, raw_bin),
    };

    // Asset version check (glTF 2.x)
    let asset_ver = gltf.get("asset").and_then(|a| a.get("version")).and_then(Value::as_str);
    if !asset_ver.is_some_and(|v| v.starts_with("2.")) {
        push_capped(
            &mut diags,
            &mut struct_count,
            MAX_STRUCTURAL_DIAGS,
            diag(
                "TL100",
                "error",
                format!(
                    "Missing or unsupported glTF asset.version ({:?}; expected '2.0').",
                    asset_ver
                ),
                None,
                Some("Set gltf.asset.version to \"2.0\"."),
            ),
        );
    }

    let buffers = gltf.get("buffers").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]);
    let buffer_views =
        gltf.get("bufferViews").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]);
    let accessors =
        gltf.get("accessors").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]);
    let images = gltf.get("images").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]);
    let textures = gltf.get("textures").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]);
    let materials =
        gltf.get("materials").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]);
    let meshes = gltf.get("meshes").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]);
    let nodes = gltf.get("nodes").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]);
    let skins = gltf.get("skins").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]);
    let scenes = gltf.get("scenes").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]);
    let khr_lights = gltf
        .get("extensions")
        .and_then(|e| e.get("KHR_lights_punctual"))
        .and_then(|k| k.get("lights"))
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[]);

    // Buffers: validate `byteLength` (TL100) and BIN/data-URI capacities (TL103 already emitted above).
    let mut buf0_is_bin = false;
    let mut buf_effective_lens: Vec<Option<usize>> = vec![None; buffers.len()];
    for (bi, buf) in buffers.iter().enumerate() {
        let declared_len =
            buf.get("byteLength").and_then(Value::as_u64).and_then(|u| usize::try_from(u).ok());
        if declared_len.is_none() {
            push_capped(
                &mut diags,
                &mut struct_count,
                MAX_STRUCTURAL_DIAGS,
                diag(
                    "TL100",
                    "error",
                    format!("buffers[{}] has missing or invalid byteLength.", bi),
                    None,
                    None::<&str>,
                ),
            );
        }
        if let Some(uri) = buf.get("uri").and_then(Value::as_str) {
            if let Some(rest) = strip_ascii_prefix_ignore_case(uri.trim_start(), "data:") {
                let mut limit = declared_len;
                if let Some((meta, payload)) = rest.split_once(',') {
                    if meta.split(';').any(|p| p.trim().eq_ignore_ascii_case("base64")) {
                        let (_, full_len) = decode_base64_prefix_and_len(payload, 0);
                        if let (Some(dlen), Some(actual)) = (declared_len, full_len) {
                            if actual < dlen {
                                push_capped(
                                    &mut diags,
                                    &mut struct_count,
                                    MAX_STRUCTURAL_DIAGS,
                                    diag(
                                        "TL100",
                                        "error",
                                        format!(
                                            "buffers[{}].byteLength ({}) exceeds data URI decoded size ({}).",
                                            bi, dlen, actual
                                        ),
                                        None,
                                        None::<&str>,
                                    ),
                                );
                            }
                            limit = Some(dlen.min(actual));
                        }
                    }
                }
                buf_effective_lens[bi] = limit;
            } else {
                buf_effective_lens[bi] = declared_len;
            }
        } else if bi == 0 {
            buf0_is_bin = true;
            if let Some(blen) = declared_len {
                if blen > bin.len() {
                    push_capped(
                        &mut diags,
                        &mut struct_count,
                        MAX_STRUCTURAL_DIAGS,
                        diag(
                            "TL100",
                            "error",
                            format!(
                                "buffers[0].byteLength ({}) exceeds BIN chunk size ({}).",
                                blen,
                                bin.len()
                            ),
                            None,
                            None::<&str>,
                        ),
                    );
                }
                buf_effective_lens[0] = Some(blen.min(bin.len()));
            } else {
                buf_effective_lens[0] = Some(bin.len());
            }
        } else {
            buf_effective_lens[bi] = declared_len;
            push_capped(
                &mut diags,
                &mut struct_count,
                MAX_STRUCTURAL_DIAGS,
                diag(
                    "TL100",
                    "error",
                    format!(
                        "buffers[{}] has no uri (only buffers[0] may reference the GLB BIN chunk).",
                        bi
                    ),
                    None,
                    None::<&str>,
                ),
            );
        }
    }

    // BufferViews bounds & byteStride validation (TL100).
    let mut bv_slices: Vec<Option<&[u8]>> = vec![None; buffer_views.len()];
    let mut bv_lengths: Vec<Option<usize>> = vec![None; buffer_views.len()];
    let mut bv_strides: Vec<Option<usize>> = vec![None; buffer_views.len()];
    let mut bv_stride_invalid: Vec<bool> = vec![false; buffer_views.len()];
    for (bvi, bv) in buffer_views.iter().enumerate() {
        let buf_idx =
            bv.get("buffer").and_then(Value::as_u64).and_then(|u| usize::try_from(u).ok());
        let byte_len =
            bv.get("byteLength").and_then(Value::as_u64).and_then(|u| usize::try_from(u).ok());
        let byte_off = match bv.get("byteOffset") {
            None => Some(0usize),
            Some(v) => v.as_u64().and_then(|u| usize::try_from(u).ok()),
        };
        if let Some(sv) = bv.get("byteStride").filter(|v| !v.is_null()) {
            match sv.as_u64().and_then(|u| usize::try_from(u).ok()) {
                Some(st) => bv_strides[bvi] = Some(st),
                None => {
                    bv_stride_invalid[bvi] = true;
                    push_capped(
                        &mut diags,
                        &mut struct_count,
                        MAX_STRUCTURAL_DIAGS,
                        diag(
                            "TL100",
                            "error",
                            format!("bufferViews[{}] has invalid byteStride ({}).", bvi, sv),
                            None,
                            None::<&str>,
                        ),
                    );
                }
            }
        }
        let (Some(bi), Some(blen), Some(boff)) = (buf_idx, byte_len, byte_off) else {
            push_capped(
                &mut diags,
                &mut struct_count,
                MAX_STRUCTURAL_DIAGS,
                diag(
                    "TL100",
                    "error",
                    format!(
                        "bufferViews[{}] has missing or invalid buffer/byteOffset/byteLength.",
                        bvi
                    ),
                    None,
                    None::<&str>,
                ),
            );
            continue;
        };
        if bi >= buffers.len() {
            push_capped(
                &mut diags,
                &mut struct_count,
                MAX_STRUCTURAL_DIAGS,
                diag(
                    "TL100",
                    "error",
                    format!(
                        "bufferViews[{}] references out-of-range buffer {} (only {} buffer(s)).",
                        bvi,
                        bi,
                        buffers.len()
                    ),
                    None,
                    None::<&str>,
                ),
            );
            continue;
        }
        bv_lengths[bvi] = Some(blen);
        if let Some(buf_limit) = buf_effective_lens[bi] {
            let end_opt = boff.checked_add(blen).filter(|&end| end <= buf_limit);
            match end_opt {
                Some(end) => {
                    if bi == 0 && buf0_is_bin {
                        bv_slices[bvi] = bin.get(boff..end);
                    }
                }
                None => push_capped(
                    &mut diags,
                    &mut struct_count,
                    MAX_STRUCTURAL_DIAGS,
                    diag(
                        "TL100",
                        "error",
                        format!(
                            "bufferViews[{}] range [{}..+{}) exceeds buffers[{}] size ({}).",
                            bvi, boff, blen, bi, buf_limit
                        ),
                        None,
                        None::<&str>,
                    ),
                ),
            }
        }
    }

    // Accessors bounds & validity check (TL100).
    for (ai, acc) in accessors.iter().enumerate() {
        let Some(csize) =
            acc.get("componentType").and_then(Value::as_u64).and_then(accessor_component_size)
        else {
            push_capped(
                &mut diags,
                &mut struct_count,
                MAX_STRUCTURAL_DIAGS,
                diag(
                    "TL100",
                    "error",
                    format!("accessors[{}] has missing or invalid componentType.", ai),
                    None,
                    None::<&str>,
                ),
            );
            continue;
        };
        let Some(comps) =
            acc.get("type").and_then(Value::as_str).and_then(accessor_type_components)
        else {
            push_capped(
                &mut diags,
                &mut struct_count,
                MAX_STRUCTURAL_DIAGS,
                diag(
                    "TL100",
                    "error",
                    format!("accessors[{}] has missing or invalid type.", ai),
                    None,
                    None::<&str>,
                ),
            );
            continue;
        };
        let Some(cnt) =
            acc.get("count").and_then(Value::as_u64).and_then(|u| usize::try_from(u).ok())
        else {
            push_capped(
                &mut diags,
                &mut struct_count,
                MAX_STRUCTURAL_DIAGS,
                diag(
                    "TL100",
                    "error",
                    format!("accessors[{}] has missing or invalid count.", ai),
                    None,
                    None::<&str>,
                ),
            );
            continue;
        };
        if let Some(bv_val) = acc.get("bufferView") {
            let Some(bvi) = bv_val.as_u64().and_then(|u| usize::try_from(u).ok()) else {
                push_capped(
                    &mut diags,
                    &mut struct_count,
                    MAX_STRUCTURAL_DIAGS,
                    diag(
                        "TL100",
                        "error",
                        format!("accessors[{}] has invalid bufferView index.", ai),
                        None,
                        None::<&str>,
                    ),
                );
                continue;
            };
            if bvi >= buffer_views.len() {
                push_capped(
                    &mut diags,
                    &mut struct_count,
                    MAX_STRUCTURAL_DIAGS,
                    diag(
                        "TL100",
                        "error",
                        format!(
                            "accessors[{}] references out-of-range bufferView {} (only {}).",
                            ai,
                            bvi,
                            buffer_views.len()
                        ),
                        None,
                        None::<&str>,
                    ),
                );
                continue;
            }
            let aoff = match acc.get("byteOffset").filter(|v| !v.is_null()) {
                None => 0usize,
                Some(v) => match v.as_u64().and_then(|u| usize::try_from(u).ok()) {
                    Some(off) => off,
                    None => {
                        push_capped(
                            &mut diags,
                            &mut struct_count,
                            MAX_STRUCTURAL_DIAGS,
                            diag(
                                "TL100",
                                "error",
                                format!("accessors[{}] has invalid byteOffset ({}).", ai, v),
                                None,
                                None::<&str>,
                            ),
                        );
                        continue;
                    }
                },
            };
            if bv_stride_invalid[bvi] {
                continue;
            }
            let elem_bytes = csize * comps;
            let stride = bv_strides[bvi].unwrap_or(elem_bytes);
            if stride < elem_bytes {
                push_capped(
                    &mut diags,
                    &mut struct_count,
                    MAX_STRUCTURAL_DIAGS,
                    diag(
                        "TL100",
                        "error",
                        format!(
                            "accessors[{}] element size ({} B) exceeds bufferViews[{}].byteStride ({} B).",
                            ai, elem_bytes, bvi, stride
                        ),
                        None,
                        None::<&str>,
                    ),
                );
            } else if cnt > 0 {
                if let Some(bv_len) = bv_lengths[bvi] {
                    let end = (cnt - 1)
                        .checked_mul(stride)
                        .and_then(|s| s.checked_add(elem_bytes))
                        .and_then(|s| aoff.checked_add(s));
                    if end.is_none_or(|e| e > bv_len) {
                        push_capped(
                            &mut diags,
                            &mut struct_count,
                            MAX_STRUCTURAL_DIAGS,
                            diag(
                                "TL100",
                                "error",
                                format!(
                                    "accessors[{}] (count={}, offset={}, stride={}) overflows bufferViews[{}] (byteLength={}).",
                                    ai, cnt, aoff, stride, bvi, bv_len
                                ),
                                None,
                                None::<&str>,
                            ),
                        );
                    }
                }
            }
        }
    }

    // Images: external non-data URIs (TL103), OOB bufferViews (TL100), dimensions & KTX2 cap (TL105/TL108).
    let mut max_seen_tex_dim = 0u32;
    let mut webp_image_indices: HashSet<usize> = HashSet::new();
    let mut ktx2_image_indices: HashSet<usize> = HashSet::new();
    for (ii, img) in images.iter().enumerate() {
        let mime = img.get("mimeType").and_then(Value::as_str).unwrap_or("");
        if mime.eq_ignore_ascii_case("image/webp") {
            webp_image_indices.insert(ii);
        } else if mime.eq_ignore_ascii_case("image/ktx2") {
            ktx2_image_indices.insert(ii);
        }
        let mut owned_data: Option<Vec<u8>> = None;
        let mut full_decoded_len: Option<usize> = None;
        let data_opt: Option<&[u8]> = if let Some(uri) = img.get("uri").and_then(Value::as_str) {
            let trimmed = uri.trim();
            if let Some(rest) = strip_ascii_prefix_ignore_case(trimmed, "data:") {
                if let Some((meta, payload)) = rest.split_once(',') {
                    let meta_l = meta.to_ascii_lowercase();
                    if meta_l.trim_start().starts_with("image/webp") {
                        webp_image_indices.insert(ii);
                    } else if meta_l.trim_start().starts_with("image/ktx2") {
                        ktx2_image_indices.insert(ii);
                    }
                    if meta_l.split(';').any(|p| p.trim() == "base64") {
                        // Stream base64 safely (never slice UTF-8 byte offsets), preserving exact
                        // full decoded length for the 8 MiB KTX2 check while capping header decode.
                        let (hdr, flen) =
                            decode_base64_prefix_and_len(payload, MAX_KTX2_IMAGE_HEADER_BYTES);
                        owned_data = hdr;
                        full_decoded_len = flen;
                    }
                }
                owned_data.as_deref()
            } else {
                push_capped(
                    &mut diags,
                    &mut struct_count,
                    MAX_STRUCTURAL_DIAGS,
                    diag(
                        "TL103",
                        "error",
                        format!("images[{}] references external non-data URI {:?}; GLB must be self-contained.", ii, uri),
                        None,
                        Some("Embed image bytes in a GLB bufferView or a data:image/... URI."),
                    ),
                );
                None
            }
        } else if let Some(bvi) =
            img.get("bufferView").and_then(Value::as_u64).and_then(|u| usize::try_from(u).ok())
        {
            if bvi >= buffer_views.len() {
                push_capped(
                    &mut diags,
                    &mut struct_count,
                    MAX_STRUCTURAL_DIAGS,
                    diag(
                        "TL100",
                        "error",
                        format!(
                            "images[{}] references out-of-range bufferView {} (only {}).",
                            ii,
                            bvi,
                            buffer_views.len()
                        ),
                        None,
                        None::<&str>,
                    ),
                );
                None
            } else {
                full_decoded_len = bv_slices[bvi].map(|s| s.len()).or(bv_lengths[bvi]);
                bv_slices[bvi]
            }
        } else {
            push_capped(
                &mut diags,
                &mut struct_count,
                MAX_STRUCTURAL_DIAGS,
                diag(
                    "TL100",
                    "error",
                    format!("images[{}] must specify either 'bufferView' or 'uri'.", ii),
                    None,
                    None::<&str>,
                ),
            );
            None
        };

        if let Some(bytes) = data_opt {
            if bytes.len() >= 12 && &bytes[0..12] == b"\xABKTX 20\xBB\r\n\x1A\n" {
                ktx2_image_indices.insert(ii);
            } else if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
                webp_image_indices.insert(ii);
            }
            if let Some((w, h)) = peek_image_dimensions(bytes) {
                if w == 0 || h == 0 {
                    push_capped(
                        &mut diags,
                        &mut struct_count,
                        MAX_STRUCTURAL_DIAGS,
                        diag(
                            "TL100",
                            "error",
                            format!(
                                "images[{}] declares invalid zero image dimensions ({}x{}).",
                                ii, w, h
                            ),
                            None,
                            None::<&str>,
                        ),
                    );
                } else {
                    max_seen_tex_dim = max_seen_tex_dim.max(w).max(h);
                    if w > active.max_texture_dimension || h > active.max_texture_dimension {
                        push_capped(
                            &mut diags,
                            &mut quota_count,
                            MAX_QUOTA_DIAGS,
                            diag(
                                "TL105",
                                "error",
                                format!(
                                    "images[{}] dimensions {}x{} exceed active max_texture_dimension ({}).",
                                    ii, w, h, active.max_texture_dimension
                                ),
                                None,
                                Some("Downscale the texture or pass --limits-profile web|studio (or --max-texture-dim)."),
                            ),
                        );
                    }
                }
            }
        }
        if ktx2_image_indices.contains(&ii) {
            let effective_len = full_decoded_len.or_else(|| data_opt.map(|b| b.len())).unwrap_or(0);
            if effective_len > SECURITY_3D_MAX_KTX2_TEXTURE_BYTES {
                push_capped(
                    &mut diags,
                    &mut quota_count,
                    MAX_QUOTA_DIAGS,
                    diag(
                        "TL105",
                        "error",
                        format!(
                            "images[{}] KTX2 payload is {} bytes (max {}).",
                            ii, effective_len, SECURITY_3D_MAX_KTX2_TEXTURE_BYTES
                        ),
                        None,
                        Some("Downscale or recompress the KTX2 texture below 8 MiB."),
                    ),
                );
            }
        }
    }

    // Textures: OOB source refs (TL100) + WebP/KTX2 USDZ portability notice (TL114).
    let mut webp_no_fallback = 0usize;
    let mut webp_with_fallback = 0usize;
    let mut ktx2_no_fallback = 0usize;
    let mut ktx2_with_fallback = 0usize;
    for (ti, tex) in textures.iter().enumerate() {
        let base_src =
            tex.get("source").and_then(Value::as_u64).and_then(|u| usize::try_from(u).ok());
        if let Some(si) = base_src {
            if si >= images.len() {
                push_capped(
                    &mut diags,
                    &mut struct_count,
                    MAX_STRUCTURAL_DIAGS,
                    diag(
                        "TL100",
                        "error",
                        format!(
                            "textures[{}] references out-of-range image source {} (only {}).",
                            ti,
                            si,
                            images.len()
                        ),
                        None,
                        None::<&str>,
                    ),
                );
            }
        }
        let has_portable_fallback = base_src.is_some_and(|si| {
            si < images.len()
                && !webp_image_indices.contains(&si)
                && !ktx2_image_indices.contains(&si)
        });
        if let Some(wsrc) = tex
            .get("extensions")
            .and_then(|e| e.get("EXT_texture_webp"))
            .and_then(|w| w.get("source"))
            .and_then(Value::as_u64)
            .and_then(|u| usize::try_from(u).ok())
        {
            if wsrc >= images.len() {
                push_capped(
                    &mut diags,
                    &mut struct_count,
                    MAX_STRUCTURAL_DIAGS,
                    diag(
                        "TL100",
                        "error",
                        format!(
                            "textures[{}].extensions.EXT_texture_webp.source {} out of range.",
                            ti, wsrc
                        ),
                        None,
                        None::<&str>,
                    ),
                );
            } else if has_portable_fallback {
                webp_with_fallback += 1;
            } else {
                webp_no_fallback += 1;
            }
        } else if base_src.is_some_and(|si| webp_image_indices.contains(&si)) {
            webp_no_fallback += 1;
        }
        if let Some(ksrc) = tex
            .get("extensions")
            .and_then(|e| e.get("KHR_texture_basisu"))
            .and_then(|k| k.get("source"))
            .and_then(Value::as_u64)
            .and_then(|u| usize::try_from(u).ok())
        {
            if ksrc >= images.len() {
                push_capped(
                    &mut diags,
                    &mut struct_count,
                    MAX_STRUCTURAL_DIAGS,
                    diag(
                        "TL100",
                        "error",
                        format!(
                            "textures[{}].extensions.KHR_texture_basisu.source {} out of range.",
                            ti, ksrc
                        ),
                        None,
                        None::<&str>,
                    ),
                );
            } else if has_portable_fallback {
                ktx2_with_fallback += 1;
            } else {
                ktx2_no_fallback += 1;
            }
        } else if base_src.is_some_and(|si| ktx2_image_indices.contains(&si)) {
            ktx2_no_fallback += 1;
        }
    }
    if webp_no_fallback > 0 {
        diags.push(diag(
            "TL114",
            "warning",
            format!(
                "{} texture(s) use EXT_texture_webp without a core PNG/JPEG fallback source (not portable to USDZ/QuickLook or WebP-less viewers).",
                webp_no_fallback
            ),
            None,
            Some("Include a PNG/JPEG fallback in textures[*].source or encode with --texture-format=png|jpeg for USDZ export."),
        ));
    } else if webp_with_fallback > 0 {
        diags.push(diag(
            "TL114",
            "info",
            format!(
                "{} texture(s) use EXT_texture_webp (with PNG/JPEG fallback).",
                webp_with_fallback
            ),
            None,
            None::<&str>,
        ));
    }
    if ktx2_no_fallback > 0 {
        diags.push(diag(
            "TL114",
            "warning",
            format!(
                "{} texture(s) use KHR_texture_basisu (KTX2) without a core PNG/JPEG fallback source (not directly portable to USDZ/QuickLook).",
                ktx2_no_fallback
            ),
            None,
            Some("Attach a PNG/JPEG fallback image on textures[*].source or re-export PNG/JPEG for USDZ portability."),
        ));
    } else if ktx2_with_fallback > 0 {
        diags.push(diag(
            "TL114",
            "info",
            format!(
                "{} texture(s) use KHR_texture_basisu/KTX2 (with PNG/JPEG fallback).",
                ktx2_with_fallback
            ),
            None,
            None::<&str>,
        ));
    }

    // Materials: OOB texture refs (TL100), extras.xr (TL201-TL206), extras.tsl (TL501-TL504).
    for (mi, mat) in materials.iter().enumerate() {
        let mat_label = mat
            .get("name")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| format!("Material_{}", mi));
        let tex_slots: [(&str, Option<&Value>); 6] = [
            (
                "pbrMetallicRoughness.baseColorTexture",
                mat.pointer("/pbrMetallicRoughness/baseColorTexture/index"),
            ),
            (
                "pbrMetallicRoughness.metallicRoughnessTexture",
                mat.pointer("/pbrMetallicRoughness/metallicRoughnessTexture/index"),
            ),
            ("normalTexture", mat.pointer("/normalTexture/index")),
            ("occlusionTexture", mat.pointer("/occlusionTexture/index")),
            ("emissiveTexture", mat.pointer("/emissiveTexture/index")),
            ("extensions.MOZ_lightmap", mat.pointer("/extensions/MOZ_lightmap/index")),
        ];
        for (slot, val_opt) in tex_slots {
            if let Some(ti) = val_opt.and_then(Value::as_u64).and_then(|u| usize::try_from(u).ok())
            {
                if ti >= textures.len() {
                    push_capped(
                        &mut diags,
                        &mut struct_count,
                        MAX_STRUCTURAL_DIAGS,
                        diag(
                            "TL100",
                            "error",
                            format!(
                                "Material '{}' {} references out-of-range texture {} (only {}).",
                                mat_label,
                                slot,
                                ti,
                                textures.len()
                            ),
                            Some(mat_label.clone()),
                            None::<&str>,
                        ),
                    );
                }
            }
        }
        validate_material_xr(mat, &mat_label, textures.len(), &mut diags, &mut schema_count);
        if let Some(tsl) = mat.get("extras").and_then(|e| e.get("tsl")).filter(|v| !v.is_null()) {
            if let Err(tsl_diag) = crate::tsl::validate_tsl_graph(tsl, &mat_label) {
                push_capped(&mut diags, &mut schema_count, MAX_SCHEMA_DIAGS, tsl_diag);
            }
        }
    }

    // Meshes: primitive ref checks (TL100), non-finite POSITION check (TL100), total vertex/index counts.
    let mut total_vertices = 0usize;
    let mut total_indices = 0usize;
    let mut checked_pos_accessors: HashSet<usize> = HashSet::new();
    let mut pos_float_scan_budget = active.max_vertices;
    let mut non_tri_prims = 0usize;
    for (mi, mesh) in meshes.iter().enumerate() {
        let mesh_label = mesh
            .get("name")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| format!("Mesh_{}", mi));
        let prims =
            mesh.get("primitives").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]);
        for (pi, prim) in prims.iter().enumerate() {
            let mode = prim.get("mode").and_then(Value::as_u64).unwrap_or(4);
            if mode != 4 {
                non_tri_prims += 1;
            }
            let Some(attrs) = prim.get("attributes").and_then(Value::as_object) else {
                push_capped(
                    &mut diags,
                    &mut struct_count,
                    MAX_STRUCTURAL_DIAGS,
                    diag(
                        "TL100",
                        "error",
                        format!("Mesh '{}' primitive[{}] is missing 'attributes'.", mesh_label, pi),
                        Some(mesh_label.clone()),
                        None::<&str>,
                    ),
                );
                continue;
            };
            if let Some(pos_ai) =
                attrs.get("POSITION").and_then(Value::as_u64).and_then(|u| usize::try_from(u).ok())
            {
                if let Some(acc) = accessors.get(pos_ai) {
                    let cnt = acc
                        .get("count")
                        .and_then(Value::as_u64)
                        .and_then(|u| usize::try_from(u).ok())
                        .unwrap_or(0);
                    total_vertices = total_vertices.saturating_add(cnt);
                    // Verify float32 POSITION values are finite (bounded).
                    if acc.get("componentType").and_then(Value::as_u64) == Some(5126)
                        && acc.get("type").and_then(Value::as_str) == Some("VEC3")
                        && checked_pos_accessors.insert(pos_ai)
                        && cnt <= pos_float_scan_budget
                    {
                        pos_float_scan_budget -= cnt;
                        if let Some(bvi) = acc
                            .get("bufferView")
                            .and_then(Value::as_u64)
                            .and_then(|u| usize::try_from(u).ok())
                        {
                            if let Some(Some(data)) = bv_slices.get(bvi) {
                                let aoff_opt = match acc.get("byteOffset").filter(|v| !v.is_null())
                                {
                                    None => Some(0usize),
                                    Some(v) => v.as_u64().and_then(|u| usize::try_from(u).ok()),
                                };
                                let stride_opt = if bv_stride_invalid[bvi] {
                                    None
                                } else {
                                    Some(bv_strides[bvi].unwrap_or(12))
                                };
                                if let (Some(aoff), Some(stride)) = (aoff_opt, stride_opt) {
                                    if stride >= 12 {
                                        let mut found_non_finite = false;
                                        for v in 0..cnt {
                                            let Some(base) = v
                                                .checked_mul(stride)
                                                .and_then(|d| aoff.checked_add(d))
                                            else {
                                                break;
                                            };
                                            if base
                                                .checked_add(12)
                                                .is_none_or(|end| end > data.len())
                                            {
                                                break;
                                            }
                                            let x = f32::from_le_bytes([
                                                data[base],
                                                data[base + 1],
                                                data[base + 2],
                                                data[base + 3],
                                            ]);
                                            let y = f32::from_le_bytes([
                                                data[base + 4],
                                                data[base + 5],
                                                data[base + 6],
                                                data[base + 7],
                                            ]);
                                            let z = f32::from_le_bytes([
                                                data[base + 8],
                                                data[base + 9],
                                                data[base + 10],
                                                data[base + 11],
                                            ]);
                                            if !x.is_finite() || !y.is_finite() || !z.is_finite() {
                                                found_non_finite = true;
                                                break;
                                            }
                                        }
                                        if found_non_finite {
                                            push_capped(
                                                &mut diags,
                                                &mut struct_count,
                                                MAX_STRUCTURAL_DIAGS,
                                                diag(
                                                    "TL100",
                                                    "error",
                                                    format!("Mesh '{}' primitive[{}] POSITION accessor[{}] contains NaN or Inf vertex coordinates.", mesh_label, pi, pos_ai),
                                                    Some(mesh_label.clone()),
                                                    Some("Sanitize non-finite vertex positions before exporting."),
                                                ),
                                            );
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            } else {
                push_capped(
                    &mut diags,
                    &mut struct_count,
                    MAX_STRUCTURAL_DIAGS,
                    diag(
                        "TL100",
                        "error",
                        format!(
                            "Mesh '{}' primitive[{}] is missing required POSITION attribute.",
                            mesh_label, pi
                        ),
                        Some(mesh_label.clone()),
                        None::<&str>,
                    ),
                );
            }
            for (ak, av) in attrs {
                let ai_opt = av.as_u64().and_then(|u| usize::try_from(u).ok());
                if ai_opt.is_none_or(|ai| ai >= accessors.len()) {
                    push_capped(
                        &mut diags,
                        &mut struct_count,
                        MAX_STRUCTURAL_DIAGS,
                        diag(
                            "TL100",
                            "error",
                            format!("Mesh '{}' primitive[{}] attribute '{}' references out-of-range accessor {}.", mesh_label, pi, ak, av),
                            Some(mesh_label.clone()),
                            None::<&str>,
                        ),
                    );
                }
            }
            if let Some(iv) = prim.get("indices") {
                match iv.as_u64().and_then(|u| usize::try_from(u).ok()).and_then(|ai| accessors.get(ai)) {
                    Some(acc) => {
                        let cnt = acc.get("count").and_then(Value::as_u64).and_then(|u| usize::try_from(u).ok()).unwrap_or(0);
                        total_indices = total_indices.saturating_add(cnt);
                    }
                    None => push_capped(
                        &mut diags,
                        &mut struct_count,
                        MAX_STRUCTURAL_DIAGS,
                        diag(
                            "TL100",
                            "error",
                            format!("Mesh '{}' primitive[{}] references out-of-range indices accessor {}.", mesh_label, pi, iv),
                            Some(mesh_label.clone()),
                            None::<&str>,
                        ),
                    ),
                }
            }
            if let Some(mv) = prim.get("material") {
                if mv
                    .as_u64()
                    .and_then(|u| usize::try_from(u).ok())
                    .is_none_or(|m| m >= materials.len())
                {
                    push_capped(
                        &mut diags,
                        &mut struct_count,
                        MAX_STRUCTURAL_DIAGS,
                        diag(
                            "TL100",
                            "error",
                            format!(
                                "Mesh '{}' primitive[{}] references out-of-range material {}.",
                                mesh_label, pi, mv
                            ),
                            Some(mesh_label.clone()),
                            None::<&str>,
                        ),
                    );
                }
            }
            if let Some(targets) = prim.get("targets").and_then(Value::as_array) {
                if targets.len() > SECURITY_3D_MAX_MORPH_TARGETS_PER_MESH {
                    push_capped(
                        &mut diags,
                        &mut quota_count,
                        MAX_QUOTA_DIAGS,
                        diag(
                            "TL105",
                            "error",
                            format!(
                                "Mesh '{}' primitive[{}] has {} morph targets (max {}).",
                                mesh_label,
                                pi,
                                targets.len(),
                                SECURITY_3D_MAX_MORPH_TARGETS_PER_MESH
                            ),
                            Some(mesh_label.clone()),
                            None::<&str>,
                        ),
                    );
                }
            }
        }
    }
    if non_tri_prims > 0 {
        diags.push(diag(
            "TL114",
            "info",
            format!("{} mesh primitive(s) use a non-TRIANGLES topology mode; spatial surface lint/USDZ only inspect TRIANGLES.", non_tri_prims),
            None,
            None::<&str>,
        ));
    }

    // Skins & joints quotas (TL105) + OOB refs (TL100).
    if skins.len() > SECURITY_3D_MAX_SKINS_PER_SCENE {
        diags.push(diag(
            "TL105",
            "error",
            format!(
                "GLB has {} skins, exceeding SECURITY_3D_MAX_SKINS_PER_SCENE ({}).",
                skins.len(),
                SECURITY_3D_MAX_SKINS_PER_SCENE
            ),
            None,
            None::<&str>,
        ));
    }
    for (si, sk) in skins.iter().enumerate() {
        if let Some(joints) = sk.get("joints").and_then(Value::as_array) {
            if joints.len() > SECURITY_3D_MAX_BONES_PER_SKIN {
                push_capped(
                    &mut diags,
                    &mut quota_count,
                    MAX_QUOTA_DIAGS,
                    diag(
                        "TL105",
                        "error",
                        format!(
                            "skins[{}] has {} joints, exceeding SECURITY_3D_MAX_BONES_PER_SKIN ({}).",
                            si,
                            joints.len(),
                            SECURITY_3D_MAX_BONES_PER_SKIN
                        ),
                        None,
                        None::<&str>,
                    ),
                );
            }
            for j in joints {
                if j.as_u64()
                    .and_then(|u| usize::try_from(u).ok())
                    .is_none_or(|ni| ni >= nodes.len())
                {
                    push_capped(
                        &mut diags,
                        &mut struct_count,
                        MAX_STRUCTURAL_DIAGS,
                        diag(
                            "TL100",
                            "error",
                            format!("skins[{}] references out-of-range joint node {}.", si, j),
                            None,
                            None::<&str>,
                        ),
                    );
                }
            }
        }
    }

    // Active CompilerLimits quotas (TL105) + strict portability warning (TL108).
    let check_quota = |diags: &mut Vec<Diagnostic>, metric: &str, actual: usize, limit: usize| {
        if actual > limit {
            diags.push(diag(
                "TL105",
                "error",
                format!(
                    "GLB has {} {}, exceeding active limit ({}, profile: {}).",
                    actual,
                    metric,
                    limit,
                    active.profile_name()
                ),
                None,
                Some(
                    "Simplify geometry/textures or pass --limits-profile web|studio (or --max-*).",
                ),
            ));
        }
    };
    check_quota(&mut diags, "meshes", meshes.len(), active.max_meshes);
    check_quota(&mut diags, "nodes", nodes.len(), active.max_scene_nodes());
    check_quota(&mut diags, "vertices", total_vertices, active.max_vertices);
    check_quota(&mut diags, "indices", total_indices, active.max_indices);
    check_quota(&mut diags, "textures/images", images.len(), active.max_textures);

    if !active.is_within_strict() {
        let mut exceeded = Vec::new();
        if total_vertices > strict.max_vertices {
            exceeded.push(format!("vertices {} > {}", total_vertices, strict.max_vertices));
        }
        if total_indices > strict.max_indices {
            exceeded.push(format!("indices {} > {}", total_indices, strict.max_indices));
        }
        if meshes.len() > strict.max_meshes {
            exceeded.push(format!("meshes {} > {}", meshes.len(), strict.max_meshes));
        }
        if nodes.len() > strict.max_scene_nodes() {
            exceeded.push(format!("nodes {} > {}", nodes.len(), strict.max_scene_nodes()));
        }
        if images.len() > strict.max_textures {
            exceeded.push(format!("textures {} > {}", images.len(), strict.max_textures));
        }
        if max_seen_tex_dim > strict.max_texture_dimension {
            exceeded.push(format!(
                "textureDim {} > {}",
                max_seen_tex_dim, strict.max_texture_dimension
            ));
        }
        if !exceeded.is_empty() {
            diags.push(diag(
                "TL108",
                "warning",
                format!(
                    "GLB exceeds default strict sandbox/mobile limits (active profile: {}): {}.",
                    active.profile_name(),
                    exceeded.join(", ")
                ),
                None,
                Some("Trim geometry/textures within strict defaults for mobile/untrusted sandbox portability."),
            ));
        }
    }

    // Scene/asset/light extras.xr & extras.threeLive.bookmarks schema checks (TL201-TL203).
    if let Some(asset_extras) = gltf.get("asset").and_then(|a| a.get("extras")) {
        if let Some(axr) = asset_extras.get("xr") {
            validate_scene_level_xr(axr, "asset", &mut diags, &mut schema_count);
        }
    }
    for (si, sc) in scenes.iter().enumerate() {
        if let Some(scene_extras) = sc.get("extras") {
            let scope = format!("scenes[{}]", si);
            if let Some(sxr) = scene_extras.get("xr") {
                validate_scene_level_xr(sxr, &scope, &mut diags, &mut schema_count);
            }
            if let Some(sbm) = scene_extras.get("threeLive").and_then(|tl| tl.get("bookmarks")) {
                validate_bookmarks_list(sbm, &scope, &mut diags, &mut schema_count);
            }
        }
        if let Some(roots) = sc.get("nodes").and_then(Value::as_array) {
            for r in roots {
                if r.as_u64()
                    .and_then(|u| usize::try_from(u).ok())
                    .is_none_or(|ni| ni >= nodes.len())
                {
                    push_capped(
                        &mut diags,
                        &mut struct_count,
                        MAX_STRUCTURAL_DIAGS,
                        diag(
                            "TL100",
                            "error",
                            format!("scenes[{}] references out-of-range root node {}.", si, r),
                            None,
                            None::<&str>,
                        ),
                    );
                }
            }
        }
    }
    for (li, light) in khr_lights.iter().enumerate() {
        let label = light
            .get("name")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| format!("Light_{}", li));
        validate_khr_light_xr(light, &label, &mut diags, &mut schema_count);
    }

    // KHR_interactivity node refs (TL204) + node event enrichment for TL603/TL604/TL606.
    let interactive_nodes =
        inspect_khr_interactivity(&gltf, nodes.len(), &mut diags, &mut schema_count);

    // Node refs, hierarchy cycles, zero-scale, and extras.xr checks.
    if let Some(cycle_node) = detect_node_hierarchy_cycle(nodes) {
        push_capped(
            &mut diags,
            &mut struct_count,
            MAX_STRUCTURAL_DIAGS,
            diag(
                "TL100",
                "error",
                format!("Cycle detected in glTF node hierarchy involving node #{}.", cycle_node),
                nodes[cycle_node]
                    .get("name")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string),
                Some("Ensure gltf.nodes[*].children forms a strict forest without cycles."),
            ),
        );
    }
    let node_names: HashSet<&str> = nodes
        .iter()
        .filter_map(|n| {
            n.get("name").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty())
        })
        .collect();
    for (ni, gn) in nodes.iter().enumerate() {
        let raw_name = gn.get("name").and_then(Value::as_str).unwrap_or("").trim();
        let label = if raw_name.is_empty() { format!("Node_{}", ni) } else { raw_name.to_string() };
        if let Some(mv) = gn.get("mesh") {
            if mv.as_u64().and_then(|u| usize::try_from(u).ok()).is_none_or(|m| m >= meshes.len()) {
                push_capped(
                    &mut diags,
                    &mut struct_count,
                    MAX_STRUCTURAL_DIAGS,
                    diag(
                        "TL100",
                        "error",
                        format!("Node '{}' references out-of-range mesh {}.", label, mv),
                        Some(label.clone()),
                        None::<&str>,
                    ),
                );
            }
        }
        if let Some(sv) = gn.get("skin") {
            if sv.as_u64().and_then(|u| usize::try_from(u).ok()).is_none_or(|s| s >= skins.len()) {
                push_capped(
                    &mut diags,
                    &mut struct_count,
                    MAX_STRUCTURAL_DIAGS,
                    diag(
                        "TL100",
                        "error",
                        format!("Node '{}' references out-of-range skin {}.", label, sv),
                        Some(label.clone()),
                        None::<&str>,
                    ),
                );
            }
        }
        if let Some(lv) = gn.pointer("/extensions/KHR_lights_punctual/light") {
            if lv
                .as_u64()
                .and_then(|u| usize::try_from(u).ok())
                .is_none_or(|l| l >= khr_lights.len())
            {
                push_capped(
                    &mut diags,
                    &mut struct_count,
                    MAX_STRUCTURAL_DIAGS,
                    diag(
                        "TL100",
                        "error",
                        format!(
                            "Node '{}' references out-of-range KHR_lights_punctual light {}.",
                            label, lv
                        ),
                        Some(label.clone()),
                        None::<&str>,
                    ),
                );
            }
        }
        if let Some(children) = gn.get("children").and_then(Value::as_array) {
            for c in children {
                if c.as_u64()
                    .and_then(|u| usize::try_from(u).ok())
                    .is_none_or(|ci| ci >= nodes.len())
                {
                    push_capped(
                        &mut diags,
                        &mut struct_count,
                        MAX_STRUCTURAL_DIAGS,
                        diag(
                            "TL100",
                            "error",
                            format!("Node '{}' references out-of-range child node {}.", label, c),
                            Some(label.clone()),
                            None::<&str>,
                        ),
                    );
                }
            }
        }
        // Validate TRS / matrix lengths and finite f32 values (TL100) + zero-scale checks (TL304).
        for (prop, expected_len) in
            [("translation", 3usize), ("rotation", 4usize), ("scale", 3usize), ("matrix", 16usize)]
        {
            if let Some(val) = gn.get(prop).filter(|v| !v.is_null()) {
                let valid = val.as_array().is_some_and(|arr| {
                    arr.len() == expected_len
                        && arr.iter().all(|e| e.as_f64().is_some_and(|x| (x as f32).is_finite()))
                });
                if !valid {
                    push_capped(
                        &mut diags,
                        &mut struct_count,
                        MAX_STRUCTURAL_DIAGS,
                        diag(
                            "TL100",
                            "error",
                            format!(
                                "Node '{}' has invalid or non-finite '{}' transform (expected {} finite numbers).",
                                label, prop, expected_len
                            ),
                            Some(label.clone()),
                            None::<&str>,
                        ),
                    );
                }
            }
        }
        if let Some(scale) = gn.get("scale").and_then(Value::as_array) {
            if gn.get("mesh").is_some()
                && scale.len() >= 3
                && (0..3).any(|k| scale[k].as_f64().is_some_and(|v| v.abs() <= 1e-7))
            {
                push_capped(
                    &mut diags,
                    &mut schema_count,
                    MAX_SCHEMA_DIAGS,
                    diag(
                        "TL304",
                        "warning",
                        format!("Node '{}' has a zero scale component ({:?}); mesh will collapse to zero thickness.", label, scale),
                        Some(label.clone()),
                        Some("Use non-zero scale values or hide the node via KHR_node_visibility."),
                    ),
                );
            }
        } else if let Some(mat) = gn.get("matrix").and_then(Value::as_array) {
            if gn.get("mesh").is_some() && mat.len() == 16 {
                let zero_col = (0..3).any(|col| {
                    let c0 = mat[col * 4].as_f64().unwrap_or(0.0);
                    let c1 = mat[col * 4 + 1].as_f64().unwrap_or(0.0);
                    let c2 = mat[col * 4 + 2].as_f64().unwrap_or(0.0);
                    (c0 * c0 + c1 * c1 + c2 * c2).sqrt() <= 1e-7
                });
                if zero_col {
                    push_capped(
                        &mut diags,
                        &mut schema_count,
                        MAX_SCHEMA_DIAGS,
                        diag(
                            "TL304",
                            "warning",
                            format!("Node '{}' matrix has a zero-length basis column; mesh will collapse to zero thickness.", label),
                            Some(label.clone()),
                            Some("Use non-zero scale values or hide the node via KHR_node_visibility."),
                        ),
                    );
                }
            }
        }
        let xr_opt = gn.get("extras").and_then(|e| e.get("xr"));
        let is_khr_inter = interactive_nodes.contains(&ni);
        let has_meaningful_xr = xr_opt.and_then(Value::as_object).is_some_and(|o| {
            o.keys().any(|k| !matches!(k.as_str(), "boundsIgnore" | "collidable" | "schemaVersion"))
        });
        if raw_name.is_empty() && (is_khr_inter || has_meaningful_xr) {
            push_capped(
                &mut diags,
                &mut schema_count,
                MAX_SCHEMA_DIAGS,
                diag(
                    "TL205",
                    "info",
                    format!("Spatial/interactive node '{}' is missing an explicit glTF node name.", label),
                    Some(label.clone()),
                    Some("Assign a unique node name so spatial measurements, raycasting, and assistive tools can target it."),
                ),
            );
        }
        if let Some(xr_val) = xr_opt {
            validate_node_xr(xr_val, &label, &node_names, &mut diags, &mut schema_count);
        }
    }

    // Avoid excessive parsing work on grossly oversized GLBs after TL105 is already emitted.
    if total_vertices > active.max_vertices.saturating_mul(4)
        || total_indices > active.max_indices.saturating_mul(4)
        || meshes.len() > active.max_meshes.saturating_mul(4)
        || nodes.len() > active.max_scene_nodes().saturating_mul(4)
        || images.len() > active.max_textures.saturating_mul(4)
    {
        return (None, diags);
    }

    match crate::glb::read_glb(work_bytes) {
        Ok(mut scene) => {
            for &ni in &interactive_nodes {
                if let Some(node) = scene.nodes.get_mut(ni) {
                    if !node.interactivity_events.iter().any(|e| e == "onSelect") {
                        node.interactivity_events.push("onSelect".to_string());
                    }
                }
            }
            if scene.camera.is_none() {
                scene.camera = extract_authored_camera(&gltf, &scene);
            }
            (Some(scene), diags)
        }
        Err(e) => {
            let code = if e.starts_with("SecurityError:") { "TL105" } else { "TL100" };
            diags.push(diag(code, "error", e, None, None::<&str>));
            (None, diags)
        }
    }
}

/// Validates a `.glb` buffer and executes the full `TL301–TL311` spatial & `TL601–TL606`
/// accessibility linter, returning the same [`ValidationReport`] structure produced for `.js` and
/// `.html` inputs.
pub fn validate_and_lint_glb(
    glb: &[u8],
    filename: &str,
    execution_time_ms: f64,
) -> ValidationReport {
    let (scene_opt, base_diags) = validate_glb_bytes(glb);
    build_validation_report(filename, execution_time_ms, scene_opt.as_ref(), base_diags)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn validates_world_metric_uv_and_procedural_knobs_tl202() {
        let valid_glb = crate::glb_compress::assemble_glb(
            &json!({
                "asset": { "version": "2.0" },
                "nodes": [{
                    "name": "Wall",
                    "extras": {
                        "xr": {
                            "material": {
                                "uvSpace": "world-metric",
                                "tileSizeMeters": [2.0, 1.0],
                                "uvOffsetMeters": [0.5, -0.25],
                                "uvRotationDeg": 45.0,
                                "grain": "straight",
                                "waviness": 0.2,
                                "groutWidth": 0.04,
                                "bevel": 0.8,
                                "variation": 0.6,
                                "weave": "twill"
                            }
                        }
                    }
                }],
                "materials": [{
                    "name": "Tile",
                    "extras": {
                        "xr": {
                            "material": {
                                "uvSpace": "world-metric",
                                "uvOffsetMeters": 0.25,
                                "uvRotationDeg": 90.0,
                                "grain": "cathedral",
                                "weave": "linen"
                            }
                        }
                    }
                }]
            }),
            &[],
        )
        .unwrap();
        let (_, valid_diags) = validate_glb_bytes(&valid_glb);
        assert!(
            !valid_diags.iter().any(|d| d.code == "TL202"),
            "expected zero TL202 diagnostics for valid M1/M2 material fields, got: {:?}",
            valid_diags
        );

        let invalid_glb = crate::glb_compress::assemble_glb(
            &json!({
                "asset": { "version": "2.0" },
                "nodes": [{
                    "name": "BadNode",
                    "extras": {
                        "xr": {
                            "material": {
                                "uvSpace": "world-metric",
                                "uvOffsetMeters": [0.5],
                                "uvRotationDeg": "90deg",
                                "grain": "curly",
                                "waviness": 1.5,
                                "groutWidth": 0.0,
                                "bevel": -0.1,
                                "variation": 2.0,
                                "weave": "basket"
                            }
                        }
                    }
                }],
                "materials": [{
                    "name": "BadMat",
                    "extras": {
                        "xr": {
                            "material": {
                                "uvOffsetMeters": "bad",
                                "uvRotationDeg": 1e39
                            }
                        }
                    }
                }]
            }),
            &[],
        )
        .unwrap();
        let (_, bad_diags) = validate_glb_bytes(&invalid_glb);
        let tl202_msgs: Vec<&str> =
            bad_diags.iter().filter(|d| d.code == "TL202").map(|d| d.message.as_str()).collect();
        for needle in [
            "uvOffsetMeters",
            "uvRotationDeg",
            "grain",
            "waviness",
            "groutWidth",
            "bevel",
            "variation",
            "weave",
        ] {
            assert!(
                tl202_msgs.iter().any(|m| m.contains(needle)),
                "expected TL202 mentioning '{needle}', got: {:?}",
                tl202_msgs
            );
        }
        assert!(
            tl202_msgs.iter().filter(|m| m.contains("uvOffsetMeters")).count() >= 2,
            "both node and material invalid uvOffsetMeters must emit TL202: {:?}",
            tl202_msgs
        );
    }

    #[test]
    fn validates_walkthrough_bookmarks_tl201_and_tl202() {
        // Valid scenes[i].extras.threeLive.bookmarks pass with zero TL201/TL202 warnings.
        let valid_glb = crate::glb_compress::assemble_glb(
            &json!({
                "asset": { "version": "2.0" },
                "scene": 0,
                "scenes": [{
                    "nodes": [0],
                    "extras": {
                        "threeLive": {
                            "bookmarks": [
                                {
                                    "name": "Entry",
                                    "mode": "walk",
                                    "eye": [0.0, 1.65, 5.0],
                                    "yawDeg": 0.0,
                                    "pitchDeg": -5.0,
                                    "eyeHeight": 1.65,
                                    "fovDeg": 55.0,
                                    "lensShift": 0.05
                                },
                                {
                                    "name": "TargetOnly",
                                    "mode": "ORBIT",
                                    "eye": [2.0, 1.8, 3.0],
                                    "target": [0.0, 1.2, 0.0]
                                },
                                {
                                    "name": "FlyDefault",
                                    "mode": "fly",
                                    "eye": [0.0, 8.0, 12.0],
                                    "target": [0.0, 1.0, 0.0]
                                },
                                {
                                    "name": "DefaultMode",
                                    "eye": [1.0, 1.6, 2.0],
                                    "yawDeg": 90.0
                                }
                            ]
                        }
                    }
                }],
                "nodes": [{ "name": "Root", "translation": [0.0, 0.0, 0.0] }]
            }),
            &[],
        )
        .unwrap();
        let (_, valid_diags) = validate_glb_bytes(&valid_glb);
        let bad_valid: Vec<_> =
            valid_diags.iter().filter(|d| d.code == "TL201" || d.code == "TL202").collect();
        assert!(
            bad_valid.is_empty(),
            "expected 0 TL201/TL202 warnings for valid bookmarks, got: {:?}",
            bad_valid
        );

        // Legacy bookmark locations are ignored (no TL201/TL202).
        let legacy_glb = crate::glb_compress::assemble_glb(
            &json!({
                "asset": {
                    "version": "2.0",
                    "extras": { "bookmarks": "not-an-array" }
                },
                "scene": 0,
                "scenes": [{
                    "nodes": [0],
                    "extras": {
                        "bookmarks": [{ "name": "Old", "position": [0.0, 0.0, 5.0] }]
                    }
                }],
                "nodes": [{
                    "name": "LegacyMarker",
                    "extras": {
                        "bookmark": { "name": "NodeNoLook", "direction": [0.0, 0.0, -1.0] }
                    }
                }]
            }),
            &[],
        )
        .unwrap();
        let (_, legacy_diags) = validate_glb_bytes(&legacy_glb);
        let bad_legacy: Vec<_> =
            legacy_diags.iter().filter(|d| d.code == "TL201" || d.code == "TL202").collect();
        assert!(
            bad_legacy.is_empty(),
            "expected legacy bookmark locations to be ignored, got: {:?}",
            bad_legacy
        );

        // Non-array scenes[0].extras.threeLive.bookmarks emits TL202.
        let non_array_glb = crate::glb_compress::assemble_glb(
            &json!({
                "asset": { "version": "2.0" },
                "scene": 0,
                "scenes": [{
                    "nodes": [0],
                    "extras": { "threeLive": { "bookmarks": "not-an-array" } }
                }],
                "nodes": [{ "name": "Root" }]
            }),
            &[],
        )
        .unwrap();
        let (_, non_array_diags) = validate_glb_bytes(&non_array_glb);
        assert!(
            non_array_diags
                .iter()
                .any(|d| d.code == "TL202" && d.message.contains("must be an array")),
            "expected TL202 for non-array threeLive.bookmarks, got: {:?}",
            non_array_diags
        );

        // Invalid bookmarks emit TL201 (unknown/legacy keys) and TL202 (missing/malformed fields, missing look).
        let invalid_glb = crate::glb_compress::assemble_glb(
            &json!({
                "asset": { "version": "2.0" },
                "scene": 0,
                "scenes": [{
                    "nodes": [0],
                    "extras": {
                        "threeLive": {
                            "bookmarks": [
                                { "name": "BadLookAt", "eye": [0.0, 1.65, 5.0], "lookAt": [0.0, 1.0, 0.0] },
                                { "name": "LegacyKeys", "position": [0.0, 0.0, 5.0], "eyePosition": [0.0, 1.65, 5.0], "yaw": 0.0, "pitch": 0.0 },
                                { "name": "NoLook", "eye": [0.0, 1.65, 5.0] },
                                { "name": "WalkNoLook", "mode": "walk", "eye": [0.0, 1.65, 5.0] },
                                { "name": "Vec4Eye", "eye": [0.0, 1.65, 5.0, 1.0], "target": [0.0, 1.0, 0.0, 0.0] },
                                {
                                    "name": "BadFields",
                                    "mode": "teleport",
                                    "eye": [1.0],
                                    "target": ["x", 0.0, 0.0],
                                    "yawDeg": "90deg",
                                    "pitchDeg": null,
                                    "eyeHeight": "tall",
                                    "fovDeg": false,
                                    "lensShift": []
                                },
                                { "name": "   ", "eye": [0.0, 1.65, 5.0], "yawDeg": 0.0 },
                                42
                            ]
                        }
                    }
                }],
                "nodes": [{ "name": "Root" }]
            }),
            &[],
        )
        .unwrap();
        let (_, bad_diags) = validate_glb_bytes(&invalid_glb);
        assert!(
            bad_diags.iter().any(|d| d.code == "TL201"
                && d.message.contains("lookAt")
                && d.hint.as_deref().is_some_and(|h| h.contains("target"))),
            "expected TL201 for lookAt with target hint: {:?}",
            bad_diags
        );
        for (legacy_key, hint_needle) in [
            ("position", "eye"),
            ("eyePosition", "eye"),
            ("yaw", "yawDeg"),
            ("pitch", "pitchDeg"),
        ] {
            assert!(
                bad_diags.iter().any(|d| d.code == "TL201"
                    && d.message.contains(legacy_key)
                    && d.hint.as_deref().is_some_and(|h| h.contains(hint_needle))),
                "expected TL201 for legacy key '{legacy_key}' with '{hint_needle}' hint: {:?}",
                bad_diags
            );
        }
        for needle in [
            "omits 'target' and 'yawDeg'; orbit bookmarks default their target to [0, 0, 0].",
            "omits 'target' and 'yawDeg'; camera will keep its current / -Z orientation.",
            "bookmarks[4] has invalid 'eye'",
            "bookmarks[4] has invalid 'target'",
            "missing required 'eye'",
            "invalid 'mode'",
            "invalid 'eye'",
            "invalid 'target'",
            "invalid 'yawDeg'",
            "invalid 'pitchDeg'",
            "invalid 'eyeHeight'",
            "invalid 'fovDeg'",
            "invalid 'lensShift'",
            "missing a non-empty 'name'",
            "must be a plain object",
        ] {
            assert!(
                bad_diags.iter().any(|d| d.code == "TL202" && d.message.contains(needle)),
                "expected TL202 containing '{needle}', got: {:?}",
                bad_diags
            );
        }
    }
}
