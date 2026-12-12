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

//! Host GLB asset placeholder resolver for CLI `--asset-dir` (Phase N8 & G7).
//!
//! Mirrors `three-live/src/asset-resolver.ts`, `AssetResolver.swift`, and
//! `AssetResolver.kt`: validates safe catalog IDs, deduplicates repeated
//! placeholder references, enforces byte/triangle/ref caps, and splices
//! resolved GLB subtrees (single-mesh and full multi-node hierarchies with
//! `extras`, `urdfJoint`, copper layers, pins, nets, and `interactivity`)
//! into placeholder nodes while emitting structured diagnostics for missing
//! or rejected assets.

use crate::glb::read_glb;
use crate::scene::{SceneGraph, SceneNode};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::Path;

pub const DEFAULT_MAX_ASSET_BYTES: usize = 16 * 1024 * 1024;
pub const DEFAULT_MAX_ASSET_TRIANGLES: usize = 250_000;
pub const DEFAULT_MAX_ASSET_REFS: usize = 64;

const GLB_MAGIC: u32 = 0x46546C67; // "glTF"
const GLB_CHUNK_JSON: u32 = 0x4E4F534A; // "JSON"
const GLB_CHUNK_BIN: u32 = 0x004E4942; // "BIN\0"

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AssetPlaceholderSpec {
    pub id: String,
    pub fit: String,
    pub anchor: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provenance: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub license: Option<String>,
}

#[derive(Debug, Clone, Copy)]
pub struct AssetResolverLimits {
    pub max_asset_bytes: usize,
    pub max_triangles: usize,
    pub max_asset_refs: usize,
}

impl Default for AssetResolverLimits {
    fn default() -> Self {
        Self {
            max_asset_bytes: DEFAULT_MAX_ASSET_BYTES,
            max_triangles: DEFAULT_MAX_ASSET_TRIANGLES,
            max_asset_refs: DEFAULT_MAX_ASSET_REFS,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AssetResolveDiagnostic {
    pub code: String,
    pub id: String,
    pub node_name: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AssetResolutionRecord {
    pub id: String,
    pub node_name: String,
    pub bytes: usize,
    pub triangles: usize,
    pub deduped: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provenance: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub license: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct AssetResolveReport {
    pub resolved: Vec<AssetResolutionRecord>,
    pub diagnostics: Vec<AssetResolveDiagnostic>,
}

/// Returns `true` iff `id` is a safe catalog identifier (no traversal or URL scheme).
pub fn is_safe_asset_id(id: &str) -> bool {
    if id.is_empty() || id.len() > 128 {
        return false;
    }
    if id.starts_with('/') || id.ends_with('/') || id.contains("..") || id.contains("//") {
        return false;
    }
    id.bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'_' || b == b'-' || b == b'/')
}

/// Parses `node.extras.asset`, returning `None` if absent or missing `id`.
pub fn parse_asset_placeholder(raw: &Value) -> Option<AssetPlaceholderSpec> {
    let obj = raw.as_object()?;
    let id = obj.get("id")?.as_str()?.trim();
    if id.is_empty() {
        return None;
    }
    let fit = match obj.get("fit").and_then(Value::as_str).unwrap_or("contain") {
        f @ ("none" | "contain" | "cover" | "stretch") => f.to_string(),
        _ => "contain".to_string(),
    };
    let anchor = match obj.get("anchor").and_then(Value::as_str).unwrap_or("bottom") {
        a @ ("bottom" | "center" | "origin") => a.to_string(),
        _ => "bottom".to_string(),
    };
    let provenance = obj
        .get("provenance")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(256).collect());
    let license = obj
        .get("license")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(128).collect());
    Some(AssetPlaceholderSpec { id: id.to_string(), fit, anchor, provenance, license })
}

fn count_scene_triangles(scene: &SceneGraph) -> usize {
    scene
        .meshes
        .iter()
        .map(|m| if !m.indices.is_empty() { m.indices.len() / 3 } else { m.positions.len() / 3 })
        .fold(0usize, usize::saturating_add)
}

fn count_gltf_triangles(gltf: &Value) -> usize {
    let Some(meshes) = gltf.get("meshes").and_then(Value::as_array) else {
        return 0;
    };
    let accessors = gltf.get("accessors").and_then(Value::as_array);
    let mut tris = 0u64;
    for mesh in meshes {
        let Some(prims) = mesh.get("primitives").and_then(Value::as_array) else {
            continue;
        };
        for prim in prims {
            if let Some(idx_u64) = prim.get("indices").and_then(Value::as_u64) {
                if let Ok(idx_i) = usize::try_from(idx_u64) {
                    if let Some(count) = accessors
                        .and_then(|a| a.get(idx_i))
                        .and_then(|acc| acc.get("count"))
                        .and_then(Value::as_u64)
                    {
                        tris = tris.saturating_add(count / 3);
                        continue;
                    }
                }
            }
            if let Some(pos_u64) =
                prim.get("attributes").and_then(|a| a.get("POSITION")).and_then(Value::as_u64)
            {
                if let Ok(pos_i) = usize::try_from(pos_u64) {
                    if let Some(count) = accessors
                        .and_then(|a| a.get(pos_i))
                        .and_then(|acc| acc.get("count"))
                        .and_then(Value::as_u64)
                    {
                        tris = tris.saturating_add(count / 3);
                    }
                }
            }
        }
    }
    usize::try_from(tris).unwrap_or(usize::MAX)
}

enum CachedAsset {
    SingleMesh { mesh_idx: usize, bytes: usize, triangles: usize },
    Subtree { nodes: Vec<SceneNode>, bytes: usize, triangles: usize },
    Err { code: String, message: String },
}

fn hide_descendants(nodes: &mut [SceneNode], ancestor_idx: usize, hidden_all: &mut HashSet<usize>) {
    let mut hidden_local: HashSet<usize> = HashSet::new();
    for i in (ancestor_idx + 1)..nodes.len() {
        if let Some(p) = nodes[i].parent {
            if p == ancestor_idx || hidden_local.contains(&p) {
                nodes[i].visible = false;
                nodes[i].asset = None;
                hidden_local.insert(i);
                hidden_all.insert(i);
            }
        }
    }
}

/// Resolves `node.asset` placeholders in `scene` from GLB files under `asset_dir`
/// (`<asset_dir>/<id>.glb`), deduplicating repeated IDs and preserving placeholders
/// with structured diagnostics whenever an asset is missing or rejected.
pub fn resolve_assets_from_dir(
    scene: &mut SceneGraph,
    asset_dir: &Path,
    limits: &AssetResolverLimits,
) -> AssetResolveReport {
    let mut report = AssetResolveReport::default();
    let mut cache: HashMap<String, CachedAsset> = HashMap::new();
    let mut hidden_nodes: HashSet<usize> = HashSet::new();
    let mut seen_refs = 0usize;

    let node_count = scene.nodes.len();
    for node_idx in 0..node_count {
        if hidden_nodes.contains(&node_idx) {
            continue;
        }
        let Some(raw_asset) = scene.nodes[node_idx].asset.clone() else {
            continue;
        };
        let Some(spec) = parse_asset_placeholder(&raw_asset) else {
            continue;
        };
        let node_name = if scene.nodes[node_idx].name.is_empty() {
            format!("node_{}", node_idx)
        } else {
            scene.nodes[node_idx].name.clone()
        };

        if seen_refs >= limits.max_asset_refs {
            report.diagnostics.push(AssetResolveDiagnostic {
                code: "ASSET_LIMIT_EXCEEDED".to_string(),
                id: spec.id,
                node_name,
                message: format!("Exceeded max_asset_refs ({}).", limits.max_asset_refs),
            });
            continue;
        }
        seen_refs += 1;

        if !is_safe_asset_id(&spec.id) {
            report.diagnostics.push(AssetResolveDiagnostic {
                code: "ASSET_INVALID_ID".to_string(),
                id: spec.id.clone(),
                node_name,
                message: format!("Rejected unsafe asset id \"{}\".", spec.id),
            });
            continue;
        }

        let deduped = cache.contains_key(&spec.id);
        if !deduped {
            let rel = if spec.id.ends_with(".glb") {
                spec.id.clone()
            } else {
                format!("{}.glb", spec.id)
            };
            let path = asset_dir.join(&rel);
            let entry = match fs::read(&path) {
                Err(e) => CachedAsset::Err {
                    code: "ASSET_MISSING".to_string(),
                    message: format!("Asset \"{}\" not found at {:?}: {}", spec.id, path, e),
                },
                Ok(bytes) if bytes.len() > limits.max_asset_bytes => CachedAsset::Err {
                    code: "ASSET_LIMIT_EXCEEDED".to_string(),
                    message: format!(
                        "Asset \"{}\" ({} B) exceeds max_asset_bytes ({} B).",
                        spec.id,
                        bytes.len(),
                        limits.max_asset_bytes
                    ),
                },
                Ok(bytes) => match read_glb(&bytes) {
                    Err(e) => CachedAsset::Err {
                        code: "ASSET_INVALID_GLB".to_string(),
                        message: format!("Failed to parse GLB for \"{}\": {}", spec.id, e),
                    },
                    Ok(asset_scene) => {
                        let triangles = count_scene_triangles(&asset_scene);
                        if triangles > limits.max_triangles {
                            CachedAsset::Err {
                                code: "ASSET_LIMIT_EXCEEDED".to_string(),
                                message: format!(
                                    "Asset \"{}\" ({} tris) exceeds max_triangles ({}).",
                                    spec.id, triangles, limits.max_triangles
                                ),
                            }
                        } else if asset_scene.meshes.is_empty() {
                            CachedAsset::Err {
                                code: "ASSET_INVALID_GLB".to_string(),
                                message: format!("Asset \"{}\" contains no meshes.", spec.id),
                            }
                        } else {
                            let mat_base = scene.materials.len();
                            let mesh_base = scene.meshes.len();
                            scene.materials.extend(asset_scene.materials);
                            let mut remapped_meshes = asset_scene.meshes;
                            for mesh in &mut remapped_meshes {
                                if let Some(mi) = mesh.material_index {
                                    mesh.material_index = Some(mi + mat_base);
                                }
                                for grp in &mut mesh.groups {
                                    if let Some(mi) = grp.material_index {
                                        grp.material_index = Some(mi + mat_base);
                                    }
                                }
                            }
                            let mesh_count = remapped_meshes.len();
                            scene.meshes.extend(remapped_meshes);

                            if mesh_count == 1 && asset_scene.nodes.len() <= 1 {
                                CachedAsset::SingleMesh {
                                    mesh_idx: mesh_base,
                                    bytes: bytes.len(),
                                    triangles,
                                }
                            } else {
                                let mut remapped_nodes = asset_scene.nodes;
                                for n in &mut remapped_nodes {
                                    if let Some(mi) = n.mesh {
                                        n.mesh = Some(mi + mesh_base);
                                    }
                                }
                                CachedAsset::Subtree {
                                    nodes: remapped_nodes,
                                    bytes: bytes.len(),
                                    triangles,
                                }
                            }
                        }
                    }
                },
            };
            cache.insert(spec.id.clone(), entry);
        }

        match cache.get(&spec.id).unwrap() {
            CachedAsset::Err { code, message } => {
                report.diagnostics.push(AssetResolveDiagnostic {
                    code: code.clone(),
                    id: spec.id,
                    node_name,
                    message: message.clone(),
                });
            }
            CachedAsset::SingleMesh { mesh_idx, bytes, triangles } => {
                hide_descendants(&mut scene.nodes, node_idx, &mut hidden_nodes);
                scene.nodes[node_idx].mesh = Some(*mesh_idx);
                scene.nodes[node_idx].asset = None;
                report.resolved.push(AssetResolutionRecord {
                    id: spec.id,
                    node_name,
                    bytes: *bytes,
                    triangles: *triangles,
                    deduped,
                    provenance: spec.provenance,
                    license: spec.license,
                });
            }
            CachedAsset::Subtree { nodes, bytes, triangles } => {
                let bytes_v = *bytes;
                let tris_v = *triangles;
                let cloned_nodes = nodes.clone();
                hide_descendants(&mut scene.nodes, node_idx, &mut hidden_nodes);
                scene.nodes[node_idx].mesh = None;
                scene.nodes[node_idx].asset = None;
                let node_base = scene.nodes.len();
                for mut n in cloned_nodes {
                    n.parent = match n.parent {
                        None => Some(node_idx),
                        Some(p) => Some(node_base + p),
                    };
                    scene.nodes.push(n);
                }
                report.resolved.push(AssetResolutionRecord {
                    id: spec.id,
                    node_name,
                    bytes: bytes_v,
                    triangles: tris_v,
                    deduped,
                    provenance: spec.provenance,
                    license: spec.license,
                });
            }
        }
    }

    report
}

// ---------------------------------------------------------------------------
// Lossless binary GLB multi-node asset splicing (Phase G7)
// ---------------------------------------------------------------------------

fn parse_glb_chunks(bytes: &[u8]) -> Result<(Value, Vec<u8>), String> {
    if bytes.len() < 20 {
        return Err("GLB buffer is smaller than 20 bytes".to_string());
    }
    let magic = u32::from_le_bytes(bytes[0..4].try_into().unwrap());
    if magic != GLB_MAGIC {
        return Err("GLB does not start with valid glTF binary magic".to_string());
    }
    let version = u32::from_le_bytes(bytes[4..8].try_into().unwrap());
    if version != 2 {
        return Err(format!("Unsupported GLB version {}", version));
    }
    let total_len = u32::from_le_bytes(bytes[8..12].try_into().unwrap()) as usize;
    if total_len > bytes.len() {
        return Err("GLB header total length exceeds buffer size".to_string());
    }
    let mut offset = 12usize;
    let mut json_val: Option<Value> = None;
    let mut bin_data: Vec<u8> = Vec::new();
    while offset + 8 <= total_len {
        let chunk_len = u32::from_le_bytes(bytes[offset..offset + 4].try_into().unwrap()) as usize;
        let chunk_type = u32::from_le_bytes(bytes[offset + 4..offset + 8].try_into().unwrap());
        offset += 8;
        let Some(end) = offset.checked_add(chunk_len) else {
            return Err("GLB chunk length overflow".to_string());
        };
        if end > total_len {
            return Err("GLB chunk extends past total length".to_string());
        }
        let payload = &bytes[offset..end];
        if chunk_type == GLB_CHUNK_JSON && json_val.is_none() {
            let s = std::str::from_utf8(payload)
                .map_err(|e| format!("GLB JSON chunk is not valid UTF-8: {}", e))?
                .trim_end_matches([' ', '\0']);
            let parsed: Value = serde_json::from_str(s)
                .map_err(|e| format!("Failed to parse GLB JSON chunk: {}", e))?;
            json_val = Some(parsed);
        } else if chunk_type == GLB_CHUNK_BIN && bin_data.is_empty() {
            bin_data = payload.to_vec();
        }
        offset = end;
    }
    let gltf = json_val.ok_or_else(|| "GLB is missing JSON chunk".to_string())?;
    Ok((gltf, bin_data))
}

fn pack_glb_chunks(gltf: &Value, bin: &[u8]) -> Result<Vec<u8>, String> {
    let mut json_bytes =
        serde_json::to_vec(gltf).map_err(|e| format!("Failed to serialize GLB JSON: {}", e))?;
    while json_bytes.len() % 4 != 0 {
        json_bytes.push(0x20);
    }
    let mut bin_padded = bin.to_vec();
    while bin_padded.len() % 4 != 0 {
        bin_padded.push(0x00);
    }
    let has_bin = !bin_padded.is_empty();
    let total_len = 12 + 8 + json_bytes.len() + if has_bin { 8 + bin_padded.len() } else { 0 };
    let mut out = Vec::with_capacity(total_len);
    out.extend_from_slice(&GLB_MAGIC.to_le_bytes());
    out.extend_from_slice(&2u32.to_le_bytes());
    out.extend_from_slice(&(total_len as u32).to_le_bytes());
    out.extend_from_slice(&(json_bytes.len() as u32).to_le_bytes());
    out.extend_from_slice(&GLB_CHUNK_JSON.to_le_bytes());
    out.extend_from_slice(&json_bytes);
    if has_bin {
        out.extend_from_slice(&(bin_padded.len() as u32).to_le_bytes());
        out.extend_from_slice(&GLB_CHUNK_BIN.to_le_bytes());
        out.extend_from_slice(&bin_padded);
    }
    Ok(out)
}

fn ensure_array_mut<'a>(
    root: &'a mut Map<String, Value>,
    key: &str,
) -> Result<&'a mut Vec<Value>, String> {
    root.entry(key.to_string())
        .or_insert_with(|| Value::Array(Vec::new()))
        .as_array_mut()
        .ok_or_else(|| format!("Malformed GLB: expected JSON array for \"{}\"", key))
}

fn checked_shift(v: u64, offset: usize, field: &str) -> Result<usize, String> {
    usize::try_from(v)
        .ok()
        .and_then(|u| u.checked_add(offset))
        .ok_or_else(|| format!("GLB index overflow while remapping \"{}\"", field))
}

fn shift_u64_field(obj: &mut Map<String, Value>, key: &str, offset: usize) -> Result<(), String> {
    if let Some(v) = obj.get(key).and_then(Value::as_u64) {
        let shifted = checked_shift(v, offset, key)?;
        obj.insert(key.to_string(), json!(shifted));
    }
    Ok(())
}

fn shift_material_textures(val: &mut Value, tex_base: usize) -> Result<(), String> {
    match val {
        Value::Object(map) => {
            let is_tex_info = map.get("index").and_then(Value::as_u64).is_some()
                && map.keys().all(|k| {
                    matches!(
                        k.as_str(),
                        "index" | "texCoord" | "scale" | "strength" | "extensions" | "extras"
                    )
                });
            if is_tex_info {
                shift_u64_field(map, "index", tex_base)?;
            }
            for (k, v) in map.iter_mut() {
                if k != "extras" {
                    shift_material_textures(v, tex_base)?;
                }
            }
        }
        Value::Array(arr) => {
            for v in arr.iter_mut() {
                shift_material_textures(v, tex_base)?;
            }
        }
        _ => {}
    }
    Ok(())
}

enum CachedGlbAsset {
    Ok {
        /// Remapped template nodes (mesh/camera/light/instancing already point into base arrays;
        /// `children` and `skin` are local indices into `template_nodes` / `template_skins`).
        template_nodes: Vec<Value>,
        /// Skins with `inverseBindMatrices` already shifted into base `accessors`;
        /// `skeleton` and `joints` are local indices into `template_nodes`.
        template_skins: Vec<Value>,
        /// Local indices into `template_nodes` that are roots of the asset scene.
        root_local_indices: Vec<usize>,
        bytes: usize,
        triangles: usize,
    },
    Err {
        code: String,
        message: String,
    },
}

fn merge_asset_resources_into_base(
    base_obj: &mut Map<String, Value>,
    base_bin: &mut Vec<u8>,
    asset_gltf: &Value,
    asset_bin: &[u8],
    bytes_len: usize,
    triangles: usize,
) -> Result<CachedGlbAsset, String> {
    while base_bin.len() % 4 != 0 {
        base_bin.push(0);
    }
    let bin_offset = base_bin.len();

    let bv_base = base_obj.get("bufferViews").and_then(Value::as_array).map(Vec::len).unwrap_or(0);
    let mut new_bvs = Vec::new();
    if let Some(bvs) = asset_gltf.get("bufferViews").and_then(Value::as_array) {
        for bv in bvs {
            let mut bv_c = bv.clone();
            if let Some(obj) = bv_c.as_object_mut() {
                obj.insert("buffer".to_string(), json!(0));
                let cur_off = obj.get("byteOffset").and_then(Value::as_u64).unwrap_or(0);
                let shifted = checked_shift(cur_off, bin_offset, "bufferView.byteOffset")?;
                obj.insert("byteOffset".to_string(), json!(shifted));
                if let Some(exts) = obj.get_mut("extensions").and_then(Value::as_object_mut) {
                    for ext_name in ["EXT_meshopt_compression", "KHR_meshopt_compression"] {
                        if let Some(m_obj) = exts.get_mut(ext_name).and_then(Value::as_object_mut) {
                            m_obj.insert("buffer".to_string(), json!(0));
                            let m_off =
                                m_obj.get("byteOffset").and_then(Value::as_u64).unwrap_or(0);
                            let m_shifted = checked_shift(m_off, bin_offset, ext_name)?;
                            m_obj.insert("byteOffset".to_string(), json!(m_shifted));
                        }
                    }
                }
            }
            new_bvs.push(bv_c);
        }
    }

    let acc_base = base_obj.get("accessors").and_then(Value::as_array).map(Vec::len).unwrap_or(0);
    let mut new_accs = Vec::new();
    if let Some(accs) = asset_gltf.get("accessors").and_then(Value::as_array) {
        for acc in accs {
            let mut acc_c = acc.clone();
            if let Some(obj) = acc_c.as_object_mut() {
                shift_u64_field(obj, "bufferView", bv_base)?;
                if let Some(sparse) = obj.get_mut("sparse").and_then(Value::as_object_mut) {
                    if let Some(idx_s) = sparse.get_mut("indices").and_then(Value::as_object_mut) {
                        shift_u64_field(idx_s, "bufferView", bv_base)?;
                    }
                    if let Some(val_s) = sparse.get_mut("values").and_then(Value::as_object_mut) {
                        shift_u64_field(val_s, "bufferView", bv_base)?;
                    }
                }
            }
            new_accs.push(acc_c);
        }
    }

    let samp_base = base_obj.get("samplers").and_then(Value::as_array).map(Vec::len).unwrap_or(0);
    let new_samps: Vec<Value> =
        asset_gltf.get("samplers").and_then(Value::as_array).cloned().unwrap_or_default();

    let img_base = base_obj.get("images").and_then(Value::as_array).map(Vec::len).unwrap_or(0);
    let mut new_imgs = Vec::new();
    if let Some(imgs) = asset_gltf.get("images").and_then(Value::as_array) {
        for img in imgs {
            let mut img_c = img.clone();
            if let Some(obj) = img_c.as_object_mut() {
                shift_u64_field(obj, "bufferView", bv_base)?;
            }
            new_imgs.push(img_c);
        }
    }

    let tex_base = base_obj.get("textures").and_then(Value::as_array).map(Vec::len).unwrap_or(0);
    let mut new_texs = Vec::new();
    if let Some(texs) = asset_gltf.get("textures").and_then(Value::as_array) {
        for tex in texs {
            let mut tex_c = tex.clone();
            if let Some(obj) = tex_c.as_object_mut() {
                shift_u64_field(obj, "sampler", samp_base)?;
                shift_u64_field(obj, "source", img_base)?;
                if let Some(exts) = obj.get_mut("extensions").and_then(Value::as_object_mut) {
                    for ext_name in ["EXT_texture_webp", "KHR_texture_basisu"] {
                        if let Some(t_obj) = exts.get_mut(ext_name).and_then(Value::as_object_mut) {
                            shift_u64_field(t_obj, "source", img_base)?;
                        }
                    }
                }
            }
            new_texs.push(tex_c);
        }
    }

    let mat_base = base_obj.get("materials").and_then(Value::as_array).map(Vec::len).unwrap_or(0);
    let mut new_mats = Vec::new();
    if let Some(mats) = asset_gltf.get("materials").and_then(Value::as_array) {
        for mat in mats {
            let mut mat_c = mat.clone();
            shift_material_textures(&mut mat_c, tex_base)?;
            new_mats.push(mat_c);
        }
    }

    let mesh_base = base_obj.get("meshes").and_then(Value::as_array).map(Vec::len).unwrap_or(0);
    let mut new_meshes = Vec::new();
    if let Some(meshes) = asset_gltf.get("meshes").and_then(Value::as_array) {
        for mesh in meshes {
            let mut mesh_c = mesh.clone();
            if let Some(prims) = mesh_c.get_mut("primitives").and_then(Value::as_array_mut) {
                for prim in prims {
                    if let Some(p_obj) = prim.as_object_mut() {
                        shift_u64_field(p_obj, "indices", acc_base)?;
                        shift_u64_field(p_obj, "material", mat_base)?;
                        if let Some(attrs) =
                            p_obj.get_mut("attributes").and_then(Value::as_object_mut)
                        {
                            for (ak, v) in attrs.iter_mut() {
                                if let Some(i) = v.as_u64() {
                                    *v = json!(checked_shift(i, acc_base, ak)?);
                                }
                            }
                        }
                        if let Some(targets) =
                            p_obj.get_mut("targets").and_then(Value::as_array_mut)
                        {
                            for t in targets {
                                if let Some(t_obj) = t.as_object_mut() {
                                    for (tk, v) in t_obj.iter_mut() {
                                        if let Some(i) = v.as_u64() {
                                            *v = json!(checked_shift(i, acc_base, tk)?);
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
            new_meshes.push(mesh_c);
        }
    }

    let cam_base = base_obj.get("cameras").and_then(Value::as_array).map(Vec::len).unwrap_or(0);
    let new_cams: Vec<Value> =
        asset_gltf.get("cameras").and_then(Value::as_array).cloned().unwrap_or_default();

    let light_base = base_obj
        .get("extensions")
        .and_then(|e| e.get("KHR_lights_punctual"))
        .and_then(|k| k.get("lights"))
        .and_then(Value::as_array)
        .map(Vec::len)
        .unwrap_or(0);
    let new_lights: Vec<Value> = asset_gltf
        .get("extensions")
        .and_then(|e| e.get("KHR_lights_punctual"))
        .and_then(|k| k.get("lights"))
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();

    let mut template_skins: Vec<Value> =
        asset_gltf.get("skins").and_then(Value::as_array).cloned().unwrap_or_default();
    for sk in &mut template_skins {
        if let Some(sk_obj) = sk.as_object_mut() {
            shift_u64_field(sk_obj, "inverseBindMatrices", acc_base)?;
        }
    }

    let mut template_nodes: Vec<Value> =
        asset_gltf.get("nodes").and_then(Value::as_array).cloned().unwrap_or_default();
    for n in &mut template_nodes {
        if let Some(n_obj) = n.as_object_mut() {
            shift_u64_field(n_obj, "mesh", mesh_base)?;
            shift_u64_field(n_obj, "camera", cam_base)?;
            if let Some(exts) = n_obj.get_mut("extensions").and_then(Value::as_object_mut) {
                if let Some(inst) = exts
                    .get_mut("EXT_mesh_gpu_instancing")
                    .and_then(|e| e.get_mut("attributes"))
                    .and_then(Value::as_object_mut)
                {
                    for (ak, v) in inst.iter_mut() {
                        if let Some(i) = v.as_u64() {
                            *v = json!(checked_shift(i, acc_base, ak)?);
                        }
                    }
                }
                if let Some(lp) = exts.get_mut("KHR_lights_punctual").and_then(Value::as_object_mut)
                {
                    shift_u64_field(lp, "light", light_base)?;
                }
            }
        }
    }

    // All fallible remapping succeeded; now commit into `base_obj` and `base_bin`
    base_bin.extend_from_slice(asset_bin);
    if !new_bvs.is_empty() {
        ensure_array_mut(base_obj, "bufferViews")?.extend(new_bvs);
    }
    if !new_accs.is_empty() {
        ensure_array_mut(base_obj, "accessors")?.extend(new_accs);
    }
    if !new_samps.is_empty() {
        ensure_array_mut(base_obj, "samplers")?.extend(new_samps);
    }
    if !new_imgs.is_empty() {
        ensure_array_mut(base_obj, "images")?.extend(new_imgs);
    }
    if !new_texs.is_empty() {
        ensure_array_mut(base_obj, "textures")?.extend(new_texs);
    }
    if !new_mats.is_empty() {
        ensure_array_mut(base_obj, "materials")?.extend(new_mats);
    }
    if !new_meshes.is_empty() {
        ensure_array_mut(base_obj, "meshes")?.extend(new_meshes);
    }
    if !new_cams.is_empty() {
        ensure_array_mut(base_obj, "cameras")?.extend(new_cams);
    }
    if !new_lights.is_empty() {
        let exts = base_obj
            .entry("extensions".to_string())
            .or_insert_with(|| Value::Object(Map::new()))
            .as_object_mut()
            .ok_or_else(|| "Malformed GLB: expected object for \"extensions\"".to_string())?;
        let khr = exts
            .entry("KHR_lights_punctual".to_string())
            .or_insert_with(|| json!({ "lights": [] }))
            .as_object_mut()
            .ok_or_else(|| "Malformed GLB: expected object for KHR_lights_punctual".to_string())?;
        ensure_array_mut(khr, "lights")?.extend(new_lights);
    }

    for ext_key in ["extensionsUsed", "extensionsRequired"] {
        if let Some(exts) = asset_gltf.get(ext_key).and_then(Value::as_array) {
            let dst = ensure_array_mut(base_obj, ext_key)?;
            for e in exts {
                if !dst.contains(e) {
                    dst.push(e.clone());
                }
            }
        }
    }

    if let Some(src_extras) =
        asset_gltf.get("asset").and_then(|a| a.get("extras")).and_then(Value::as_object)
    {
        let base_asset =
            base_obj.entry("asset".to_string()).or_insert_with(|| json!({ "version": "2.0" }));
        if let Some(a_obj) = base_asset.as_object_mut() {
            let dst_extras =
                a_obj.entry("extras".to_string()).or_insert_with(|| Value::Object(Map::new()));
            if let Some(e_map) = dst_extras.as_object_mut() {
                for (k, v) in src_extras {
                    e_map.insert(k.clone(), v.clone());
                }
            }
        }
    }

    let scene_idx =
        usize::try_from(asset_gltf.get("scene").and_then(Value::as_u64).unwrap_or(0)).unwrap_or(0);
    let root_local_indices: Vec<usize> = asset_gltf
        .get("scenes")
        .and_then(Value::as_array)
        .and_then(|s| s.get(scene_idx))
        .and_then(|s| s.get("nodes"))
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_u64)
                .filter_map(|u| usize::try_from(u).ok())
                .filter(|&i| i < template_nodes.len())
                .collect()
        })
        .filter(|v: &Vec<usize>| !v.is_empty())
        .unwrap_or_else(|| if template_nodes.is_empty() { Vec::new() } else { vec![0] });

    Ok(CachedGlbAsset::Ok {
        template_nodes,
        template_skins,
        root_local_indices,
        bytes: bytes_len,
        triangles,
    })
}

/// Losslessly resolves `node.extras.asset` placeholders directly on binary GLB bytes
/// from `<asset_dir>/<id>.glb`, preserving full multi-node hierarchies, materials,
/// textures, cameras, skins, lights, `extras` (`urdfJoint`, copper layers, pins, nets,
/// `interactivity`), and `asset.extras` metadata while deduplicating repeated asset IDs.
pub fn resolve_assets_in_glb_from_dir(
    glb_bytes: &[u8],
    asset_dir: &Path,
    limits: &AssetResolverLimits,
) -> Result<(Vec<u8>, AssetResolveReport), String> {
    let (mut base_gltf, mut base_bin) = parse_glb_chunks(glb_bytes)?;
    let Some(base_obj) = base_gltf.as_object_mut() else {
        return Err("Base GLB JSON root must be an object".to_string());
    };

    let placeholders: Vec<(usize, String, AssetPlaceholderSpec)> = base_obj
        .get("nodes")
        .and_then(Value::as_array)
        .map(|nodes| {
            nodes
                .iter()
                .enumerate()
                .filter_map(|(i, n)| {
                    let raw = n.get("extras")?.get("asset")?;
                    let spec = parse_asset_placeholder(raw)?;
                    let name = n
                        .get("name")
                        .and_then(Value::as_str)
                        .filter(|s| !s.trim().is_empty())
                        .map(str::to_string)
                        .unwrap_or_else(|| format!("node_{}", i));
                    Some((i, name, spec))
                })
                .collect()
        })
        .unwrap_or_default();

    let mut report = AssetResolveReport::default();
    if placeholders.is_empty() {
        return Ok((glb_bytes.to_vec(), report));
    }

    let mut cache: HashMap<String, CachedGlbAsset> = HashMap::new();
    let mut cleared_nodes: HashSet<usize> = HashSet::new();
    let mut seen_refs = 0usize;

    for (ph_idx, node_name, spec) in placeholders {
        if cleared_nodes.contains(&ph_idx) {
            continue;
        }
        if seen_refs >= limits.max_asset_refs {
            report.diagnostics.push(AssetResolveDiagnostic {
                code: "ASSET_LIMIT_EXCEEDED".to_string(),
                id: spec.id,
                node_name,
                message: format!("Exceeded max_asset_refs ({}).", limits.max_asset_refs),
            });
            continue;
        }
        seen_refs += 1;

        if !is_safe_asset_id(&spec.id) {
            report.diagnostics.push(AssetResolveDiagnostic {
                code: "ASSET_INVALID_ID".to_string(),
                id: spec.id.clone(),
                node_name,
                message: format!("Rejected unsafe asset id \"{}\".", spec.id),
            });
            continue;
        }

        let deduped = cache.contains_key(&spec.id);
        if !deduped {
            let rel = if spec.id.ends_with(".glb") {
                spec.id.clone()
            } else {
                format!("{}.glb", spec.id)
            };
            let path = asset_dir.join(&rel);
            let entry = match fs::read(&path) {
                Err(e) => CachedGlbAsset::Err {
                    code: "ASSET_MISSING".to_string(),
                    message: format!("Asset \"{}\" not found at {:?}: {}", spec.id, path, e),
                },
                Ok(bytes) if bytes.len() > limits.max_asset_bytes => CachedGlbAsset::Err {
                    code: "ASSET_LIMIT_EXCEEDED".to_string(),
                    message: format!(
                        "Asset \"{}\" ({} B) exceeds max_asset_bytes ({} B).",
                        spec.id,
                        bytes.len(),
                        limits.max_asset_bytes
                    ),
                },
                Ok(bytes) => match parse_glb_chunks(&bytes) {
                    Err(e) => CachedGlbAsset::Err {
                        code: "ASSET_INVALID_GLB".to_string(),
                        message: format!("Failed to parse GLB for \"{}\": {}", spec.id, e),
                    },
                    Ok((asset_gltf, asset_bin)) => {
                        let triangles = count_gltf_triangles(&asset_gltf);
                        let asset_meshes_len = asset_gltf
                            .get("meshes")
                            .and_then(Value::as_array)
                            .map(Vec::len)
                            .unwrap_or(0);
                        if triangles > limits.max_triangles {
                            CachedGlbAsset::Err {
                                code: "ASSET_LIMIT_EXCEEDED".to_string(),
                                message: format!(
                                    "Asset \"{}\" ({} tris) exceeds max_triangles ({}).",
                                    spec.id, triangles, limits.max_triangles
                                ),
                            }
                        } else if asset_meshes_len == 0 {
                            CachedGlbAsset::Err {
                                code: "ASSET_INVALID_GLB".to_string(),
                                message: format!("Asset \"{}\" contains no meshes.", spec.id),
                            }
                        } else {
                            match merge_asset_resources_into_base(
                                base_obj,
                                &mut base_bin,
                                &asset_gltf,
                                &asset_bin,
                                bytes.len(),
                                triangles,
                            ) {
                                Ok(ok_entry) => ok_entry,
                                Err(err) => CachedGlbAsset::Err {
                                    code: "ASSET_INVALID_GLB".to_string(),
                                    message: format!("Failed to remap \"{}\": {}", spec.id, err),
                                },
                            }
                        }
                    }
                },
            };
            cache.insert(spec.id.clone(), entry);
        }

        match cache.get(&spec.id).unwrap() {
            CachedGlbAsset::Err { code, message } => {
                report.diagnostics.push(AssetResolveDiagnostic {
                    code: code.clone(),
                    id: spec.id,
                    node_name,
                    message: message.clone(),
                });
            }
            CachedGlbAsset::Ok {
                template_nodes,
                template_skins,
                root_local_indices,
                bytes,
                triangles,
            } => {
                let bytes_v = *bytes;
                let tris_v = *triangles;
                let cloned_nodes = template_nodes.clone();
                let cloned_skins = template_skins.clone();
                let root_locals = root_local_indices.clone();

                let skin_base =
                    base_obj.get("skins").and_then(Value::as_array).map(Vec::len).unwrap_or(0);
                let node_base =
                    base_obj.get("nodes").and_then(Value::as_array).map(Vec::len).unwrap_or(0);

                // Remap skins for this spliced instance so joints/skeleton target this instance's nodes
                if !cloned_skins.is_empty() {
                    let mut inst_skins = Vec::with_capacity(cloned_skins.len());
                    for mut sk in cloned_skins {
                        if let Some(sk_obj) = sk.as_object_mut() {
                            shift_u64_field(sk_obj, "skeleton", node_base)?;
                            if let Some(joints) =
                                sk_obj.get_mut("joints").and_then(Value::as_array_mut)
                            {
                                for j in joints.iter_mut() {
                                    if let Some(ji) = j.as_u64() {
                                        *j = json!(checked_shift(ji, node_base, "skin.joints")?);
                                    }
                                }
                            }
                        }
                        inst_skins.push(sk);
                    }
                    ensure_array_mut(base_obj, "skins")?.extend(inst_skins);
                }

                let nodes_arr = ensure_array_mut(base_obj, "nodes")?;
                for mut n in cloned_nodes {
                    if let Some(n_obj) = n.as_object_mut() {
                        if !template_skins.is_empty() {
                            shift_u64_field(n_obj, "skin", skin_base)?;
                        }
                        if let Some(children) =
                            n_obj.get_mut("children").and_then(Value::as_array_mut)
                        {
                            for ch in children.iter_mut() {
                                if let Some(c_idx) = ch.as_u64() {
                                    *ch = json!(checked_shift(c_idx, node_base, "node.children")?);
                                }
                            }
                        }
                    }
                    nodes_arr.push(n);
                }

                let spliced_roots: Vec<Value> =
                    root_locals.iter().map(|&r| json!(node_base + r)).collect();

                // Detach and clear stand-in meshes/extras on any pre-existing placeholder descendants
                // so flat node iterators (e.g. LayersController) never see stale placeholder nodes
                // and nested placeholders are skipped, while keeping indices stable.
                let mut stale_stack: Vec<usize> = nodes_arr
                    .get(ph_idx)
                    .and_then(|n| n.get("children"))
                    .and_then(Value::as_array)
                    .map(|arr| {
                        arr.iter()
                            .filter_map(Value::as_u64)
                            .filter_map(|u| usize::try_from(u).ok())
                            .filter(|&i| i < node_base)
                            .collect()
                    })
                    .unwrap_or_default();
                while let Some(desc_idx) = stale_stack.pop() {
                    if !cleared_nodes.insert(desc_idx) {
                        continue;
                    }
                    if let Some(d_obj) = nodes_arr.get_mut(desc_idx).and_then(Value::as_object_mut)
                    {
                        if let Some(ch) =
                            d_obj.remove("children").and_then(|v| v.as_array().cloned())
                        {
                            for c in ch {
                                if let Some(ci) = c.as_u64().and_then(|u| usize::try_from(u).ok()) {
                                    if ci < node_base {
                                        stale_stack.push(ci);
                                    }
                                }
                            }
                        }
                        d_obj.remove("mesh");
                        d_obj.remove("extras");
                    }
                }

                if let Some(ph_obj) = nodes_arr.get_mut(ph_idx).and_then(Value::as_object_mut) {
                    ph_obj.remove("mesh");
                    ph_obj.insert("children".to_string(), Value::Array(spliced_roots));
                    if let Some(extras) = ph_obj.get_mut("extras").and_then(Value::as_object_mut) {
                        extras.remove("asset");
                    }
                }

                report.resolved.push(AssetResolutionRecord {
                    id: spec.id,
                    node_name,
                    bytes: bytes_v,
                    triangles: tris_v,
                    deduped,
                    provenance: spec.provenance,
                    license: spec.license,
                });
            }
        }
    }

    if !base_bin.is_empty() {
        base_obj.insert("buffers".to_string(), json!([{ "byteLength": base_bin.len() }]));
    }

    let out_glb = pack_glb_chunks(&base_gltf, &base_bin)?;
    Ok((out_glb, report))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scene::SceneNode;

    fn make_single_mesh_glb(name: &str) -> Vec<u8> {
        let script = format!(
            "const m = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.8, 0.5), new THREE.MeshStandardMaterial({{ color: 0xcc4444 }})); m.name = {:?}; scene.add(m);",
            name
        );
        crate::transcode_three_to_glb(&script).expect("transcode_three_to_glb")
    }

    #[test]
    fn test_is_safe_asset_id_rejects_traversal() {
        assert!(is_safe_asset_id("chairs/eames_01"));
        assert!(is_safe_asset_id("pcb/usb_c.v2"));
        assert!(!is_safe_asset_id("../secret"));
        assert!(!is_safe_asset_id("/etc/passwd"));
        assert!(!is_safe_asset_id("http://evil.example/a.glb"));
        assert!(!is_safe_asset_id("a\\b"));
    }

    #[test]
    fn test_count_gltf_triangles_saturates_on_overflow() {
        let crafted = json!({
            "meshes": [{ "primitives": [
                { "indices": 0 },
                { "indices": 0 },
                { "indices": 0 }
            ]}],
            "accessors": [{ "count": u64::MAX }]
        });
        assert!(count_gltf_triangles(&crafted) > DEFAULT_MAX_ASSET_TRIANGLES);
    }

    #[test]
    fn test_resolve_assets_from_dir_dedupes_and_emits_diagnostics() {
        let dir = std::env::temp_dir().join("three_live_n8_asset_test");
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("chair.glb"), make_single_mesh_glb("ChairAsset")).unwrap();

        let mut scene = SceneGraph::default();
        scene.nodes.push(SceneNode {
            name: "Chair_1".to_string(),
            asset: Some(serde_json::json!({ "id": "chair", "fit": "contain", "license": "CC0" })),
            ..Default::default()
        });
        scene.nodes.push(SceneNode {
            name: "Chair_2".to_string(),
            asset: Some(serde_json::json!({ "id": "chair", "fit": "contain" })),
            ..Default::default()
        });
        scene.nodes.push(SceneNode {
            name: "Missing_Asset".to_string(),
            asset: Some(serde_json::json!({ "id": "does_not_exist" })),
            ..Default::default()
        });
        scene.nodes.push(SceneNode {
            name: "Bad_Id".to_string(),
            asset: Some(serde_json::json!({ "id": "../escape" })),
            ..Default::default()
        });

        let report = resolve_assets_from_dir(&mut scene, &dir, &AssetResolverLimits::default());
        assert_eq!(report.resolved.len(), 2);
        assert!(!report.resolved[0].deduped);
        assert!(report.resolved[1].deduped);
        assert_eq!(report.resolved[0].license.as_deref(), Some("CC0"));
        assert_eq!(scene.nodes[0].mesh, scene.nodes[1].mesh);
        assert_eq!(scene.meshes.len(), 1);
        assert_eq!(report.diagnostics.len(), 2);
        assert_eq!(report.diagnostics[0].code, "ASSET_MISSING");
        assert_eq!(report.diagnostics[1].code, "ASSET_INVALID_ID");
        // Missing & bad placeholders stay intact
        assert!(scene.nodes[2].asset.is_some());
        assert!(scene.nodes[3].asset.is_some());

        let _ = fs::remove_dir_all(&dir);
    }
}
