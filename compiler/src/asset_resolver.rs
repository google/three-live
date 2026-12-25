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

//! Host GLB asset placeholder resolver and catalog scanner for CLI/MCP `--asset-dir`.
//!
//! Mirrors `three-live/src/asset-resolver.ts`, `AssetResolver.swift`, and
//! `AssetResolver.kt`:
//! - Validates safe catalog IDs and enforces symlink-safe `canonicalize()` containment
//!   within a static operator `asset_dir`, with size-TOCTOU-safe bounded file reads
//!   (fd `metadata().is_file()` + `Read::take(max + 1)`).
//! - Rejects external non-data URIs and out-of-bounds `bufferViews` in asset GLBs.
//! - Deduplicates repeated placeholder references (binary buffers, accessors, textures,
//!   materials, and meshes are merged once per asset ID).
//! - Applies per-instance `fit` (`none`|`contain`|`cover`|`stretch`) and `anchor`
//!   (`bottom`|`center`|`origin`) aligned to the placeholder's local AABB (compensating
//!   for non-uniform placeholder scale on `contain`/`cover`).
//! - Supports per-instance `KHR_materials_variants` baking (`variant`) and PBR
//!   `materialOverrides` (`color`, `baseColorFactor`, `roughness`, `metalness`,
//!   `emissive` with `KHR_materials_emissive_strength`, `opacity`), cloning only affected
//!   mesh/material headers and caching by `(variant, overrides)`.
//! - Exposes [`list_assets_in_dir`] (with optional `catalog.json` metadata merging) for
//!   the read-only `three_live_list_assets` MCP tool.

use crate::glb::read_glb;
use crate::scene::{Material3D, SceneGraph, SceneNode};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};

pub const DEFAULT_MAX_ASSET_BYTES: usize = 16 * 1024 * 1024;
pub const DEFAULT_MAX_TOTAL_BYTES: usize = 128 * 1024 * 1024;
pub const DEFAULT_MAX_ASSET_TRIANGLES: usize = 250_000;
pub const DEFAULT_MAX_ASSET_REFS: usize = 64;
const MAX_MATERIAL_OVERRIDES: usize = 32;
const MAX_ASSET_MESHES: usize = 512;
const MAX_ASSET_IMAGES: usize = 128;
const MAX_CLONED_MESHES: usize = 512;
const MAX_CLONED_SCENE_VERTS: usize = 2_000_000;
const MAX_TOTAL_SPLICED_NODES: usize = 65_536;
const MAX_MESHOPT_FALLBACK_BYTES: u64 = 256 * 1024 * 1024;
const MAX_GRAPH_DEPTH: usize = 128;
const MAX_GRAPH_VISITS: usize = 65_536;
const MAX_CATALOG_SCAN_DEPTH: usize = 8;
const MAX_CATALOG_SCAN_ENTRIES: usize = 256;
const MAX_CATALOG_MANIFEST_ENTRIES: usize = 2_048;
const MAX_CATALOG_WARNINGS: usize = 32;
const MAX_CATALOG_BIN_FALLBACK_BYTES: u64 = 64 * 1024 * 1024;
const MAX_CATALOG_JSON_BYTES: u64 = 4 * 1024 * 1024;

const GLB_MAGIC: u32 = 0x46546C67; // "glTF"
const GLB_CHUNK_JSON: u32 = 0x4E4F534A; // "JSON"
const GLB_CHUNK_BIN: u32 = 0x004E4942; // "BIN\0"

/// Normalized PBR material override for a resolved asset instance (all RGB in linear space).
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct AssetMaterialOverride {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base_color: Option<[f64; 3]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub alpha: Option<f64>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub explicit_opacity: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub roughness: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub metalness: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub emissive: Option<[f64; 3]>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct AssetPlaceholderSpec {
    pub id: String,
    pub fit: String,
    pub anchor: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provenance: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub license: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub variant: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", rename = "materialOverrides")]
    pub material_overrides: Option<BTreeMap<String, AssetMaterialOverride>>,
}

#[derive(Debug, Clone, Copy)]
pub struct AssetResolverLimits {
    pub max_asset_bytes: usize,
    pub max_total_bytes: usize,
    pub max_triangles: usize,
    pub max_asset_refs: usize,
}

impl Default for AssetResolverLimits {
    fn default() -> Self {
        Self {
            max_asset_bytes: DEFAULT_MAX_ASSET_BYTES,
            max_total_bytes: DEFAULT_MAX_TOTAL_BYTES,
            max_triangles: DEFAULT_MAX_ASSET_TRIANGLES,
            max_asset_refs: DEFAULT_MAX_ASSET_REFS,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AssetResolveDiagnostic {
    pub code: String,
    pub id: String,
    #[serde(rename = "nodeName", alias = "node_name")]
    pub node_name: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AssetResolutionRecord {
    pub id: String,
    #[serde(rename = "nodeName", alias = "node_name")]
    pub node_name: String,
    pub bytes: usize,
    pub triangles: usize,
    pub deduped: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provenance: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub license: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub variant: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct AssetResolveReport {
    pub resolved: Vec<AssetResolutionRecord>,
    pub diagnostics: Vec<AssetResolveDiagnostic>,
}

/// Optional metadata from `<asset_dir>/catalog.json` merged into catalog listings.
#[derive(Debug, Clone, Default)]
struct CatalogManifestEntry {
    file: Option<String>,
    title: Option<String>,
    category: Option<String>,
    tags: Vec<String>,
    size: Option<[f64; 3]>,
    front_axis: Option<String>,
    default_fit: Option<String>,
    default_anchor: Option<String>,
    license: Option<String>,
    provenance: Option<String>,
    notes: Option<String>,
}

/// Read-only description of an approved GLB asset returned by [`list_assets_in_dir`].
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetCatalogEntryInfo {
    pub id: String,
    pub file: String,
    pub bytes: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub triangles: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mesh_count: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub node_count: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size: Option<[f64; 3]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bounds_min: Option<[f64; 3]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bounds_max: Option<[f64; 3]>,
    #[serde(skip_serializing_if = "Vec::is_empty", default)]
    pub materials: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty", default)]
    pub variants: Vec<String>,
    #[serde(skip_serializing_if = "is_false", default)]
    pub has_animations: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub category: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty", default)]
    pub tags: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub front_axis: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default_fit: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default_anchor: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub license: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provenance: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub notes: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

fn is_false(b: &bool) -> bool {
    !*b
}

#[derive(Debug, Clone, Default)]
pub struct AssetListFilter {
    pub query: Option<String>,
    pub category: Option<String>,
    pub limit: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetCatalogListing {
    pub total_found: usize,
    pub returned: usize,
    pub truncated: bool,
    pub has_catalog_manifest: bool,
    #[serde(skip_serializing_if = "Vec::is_empty", default)]
    pub warnings: Vec<String>,
    pub assets: Vec<AssetCatalogEntryInfo>,
}

/// Returns `true` iff `id` is a safe catalog identifier (no traversal, dot segments, or URL scheme).
pub fn is_safe_asset_id(id: &str) -> bool {
    if id.is_empty() || id.len() > 128 {
        return false;
    }
    if id.starts_with('/') || id.ends_with('/') || id.contains("..") || id.contains("//") {
        return false;
    }
    if !id
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'_' || b == b'-' || b == b'/')
    {
        return false;
    }
    !id.split('/').any(|seg| seg.is_empty() || seg.starts_with('.'))
}

fn is_forbidden_key(k: &str) -> bool {
    matches!(k, "__proto__" | "constructor" | "prototype")
}

fn srgb_byte_to_linear(b: u8) -> f64 {
    let c = (b as f64) / 255.0;
    if c <= 0.04045 {
        c / 12.92
    } else {
        ((c + 0.055) / 1.055).powf(2.4)
    }
}

fn parse_color_rgba(val: &Value, max_linear: f64) -> Option<[Option<f64>; 4]> {
    if let Some(n) = val.as_f64() {
        if !n.is_finite() || n < 0.0 || n > 0xFF_FFFF as f64 {
            return None;
        }
        let u = n.floor() as u32;
        return Some([
            Some(srgb_byte_to_linear(((u >> 16) & 0xFF) as u8)),
            Some(srgb_byte_to_linear(((u >> 8) & 0xFF) as u8)),
            Some(srgb_byte_to_linear((u & 0xFF) as u8)),
            None,
        ]);
    }
    if let Some(s) = val.as_str() {
        let t = s.trim();
        let hex = t
            .strip_prefix('#')
            .or_else(|| t.strip_prefix("0x"))
            .or_else(|| t.strip_prefix("0X"))?;
        if hex.len() == 3 && hex.bytes().all(|b| b.is_ascii_hexdigit()) {
            let expand = |i: usize| -> Option<u8> {
                let d = u8::from_str_radix(&hex[i..i + 1], 16).ok()?;
                Some(d * 17)
            };
            return Some([
                Some(srgb_byte_to_linear(expand(0)?)),
                Some(srgb_byte_to_linear(expand(1)?)),
                Some(srgb_byte_to_linear(expand(2)?)),
                None,
            ]);
        }
        if (hex.len() == 6 || hex.len() == 8) && hex.bytes().all(|b| b.is_ascii_hexdigit()) {
            let r = u8::from_str_radix(&hex[0..2], 16).ok()?;
            let g = u8::from_str_radix(&hex[2..4], 16).ok()?;
            let b = u8::from_str_radix(&hex[4..6], 16).ok()?;
            let a = if hex.len() == 8 {
                Some(u8::from_str_radix(&hex[6..8], 16).ok()? as f64 / 255.0)
            } else {
                None
            };
            return Some([
                Some(srgb_byte_to_linear(r)),
                Some(srgb_byte_to_linear(g)),
                Some(srgb_byte_to_linear(b)),
                a,
            ]);
        }
        return None;
    }
    if let Some(arr) = val.as_array() {
        if arr.len() == 3 || arr.len() == 4 {
            let r = arr[0].as_f64()?;
            let g = arr[1].as_f64()?;
            let b = arr[2].as_f64()?;
            if !r.is_finite() || !g.is_finite() || !b.is_finite() {
                return None;
            }
            let a = if arr.len() == 4 {
                let av = arr[3].as_f64()?;
                if !av.is_finite() {
                    return None;
                }
                Some(av.clamp(0.0, 1.0))
            } else {
                None
            };
            return Some([
                Some(r.clamp(0.0, max_linear)),
                Some(g.clamp(0.0, max_linear)),
                Some(b.clamp(0.0, max_linear)),
                a,
            ]);
        }
    }
    None
}

fn parse_material_override(raw: &Value) -> Option<AssetMaterialOverride> {
    let obj = raw.as_object()?;
    let mut ov = AssetMaterialOverride::default();
    let col = obj
        .get("baseColorFactor")
        .filter(|v| v.is_array())
        .and_then(|v| parse_color_rgba(v, 1.0))
        .or_else(|| obj.get("color").and_then(|v| parse_color_rgba(v, 1.0)));
    if let Some([Some(r), Some(g), Some(b), a]) = col {
        ov.base_color = Some([r, g, b]);
        if let Some(av) = a {
            ov.alpha = Some(av);
        }
    }
    if let Some(op) = obj.get("opacity").and_then(Value::as_f64).filter(|v| v.is_finite()) {
        ov.alpha = Some(op.clamp(0.0, 1.0));
        ov.explicit_opacity = true;
    }
    if let Some(r) = obj.get("roughness").and_then(Value::as_f64).filter(|v| v.is_finite()) {
        ov.roughness = Some(r.clamp(0.0, 1.0));
    }
    if let Some(m) = obj.get("metalness").and_then(Value::as_f64).filter(|v| v.is_finite()) {
        ov.metalness = Some(m.clamp(0.0, 1.0));
    }
    if let Some([Some(r), Some(g), Some(b), _]) =
        obj.get("emissive").and_then(|v| parse_color_rgba(v, 100.0))
    {
        ov.emissive = Some([r, g, b]);
    }
    if ov.base_color.is_some()
        || ov.alpha.is_some()
        || ov.roughness.is_some()
        || ov.metalness.is_some()
        || ov.emissive.is_some()
    {
        Some(ov)
    } else {
        None
    }
}

fn parse_material_overrides_map(raw: &Value) -> Option<BTreeMap<String, AssetMaterialOverride>> {
    let obj = raw.as_object()?;
    let mut out = BTreeMap::new();
    for (k, v) in obj {
        if out.len() >= MAX_MATERIAL_OVERRIDES {
            break;
        }
        if k.is_empty() || k.len() > 128 || is_forbidden_key(k) {
            continue;
        }
        if let Some(ov) = parse_material_override(v) {
            out.insert(k.clone(), ov);
        }
    }
    if out.is_empty() {
        None
    } else {
        Some(out)
    }
}

fn merge_overrides(
    wild: Option<&AssetMaterialOverride>,
    named: Option<&AssetMaterialOverride>,
) -> Option<AssetMaterialOverride> {
    if wild.is_none() && named.is_none() {
        return None;
    }
    Some(AssetMaterialOverride {
        base_color: named.and_then(|o| o.base_color).or_else(|| wild.and_then(|o| o.base_color)),
        alpha: named.and_then(|o| o.alpha).or_else(|| wild.and_then(|o| o.alpha)),
        explicit_opacity: if named.is_some_and(|o| o.alpha.is_some()) {
            named.unwrap().explicit_opacity
        } else {
            wild.is_some_and(|o| o.explicit_opacity)
        },
        roughness: named.and_then(|o| o.roughness).or_else(|| wild.and_then(|o| o.roughness)),
        metalness: named.and_then(|o| o.metalness).or_else(|| wild.and_then(|o| o.metalness)),
        emissive: named.and_then(|o| o.emissive).or_else(|| wild.and_then(|o| o.emissive)),
    })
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
    let opt_str = |k: &str, max: usize| -> Option<String> {
        obj.get(k)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.chars().take(max).collect())
    };
    let material_overrides = obj.get("materialOverrides").and_then(parse_material_overrides_map);
    Some(AssetPlaceholderSpec {
        id: id.to_string(),
        fit,
        anchor,
        provenance: opt_str("provenance", 256),
        license: opt_str("license", 128),
        variant: opt_str("variant", 128),
        material_overrides,
    })
}

// ---------------------------------------------------------------------------
// Symlink-safe, bounded filesystem access & optional catalog.json
// ---------------------------------------------------------------------------

fn read_bounded_file(path: &Path, max_bytes: usize) -> Result<Vec<u8>, (String, String)> {
    let file = File::open(path).map_err(|e| ("ASSET_MISSING".to_string(), format!("{}", e)))?;
    let meta = file.metadata().map_err(|e| ("ASSET_MISSING".to_string(), format!("{}", e)))?;
    if !meta.is_file() {
        return Err((
            "ASSET_MISSING".to_string(),
            "Target path is not a regular file.".to_string(),
        ));
    }
    if meta.len() > max_bytes as u64 {
        return Err((
            "ASSET_LIMIT_EXCEEDED".to_string(),
            format!("File size ({} B) exceeds max_asset_bytes ({} B).", meta.len(), max_bytes),
        ));
    }
    let mut buf = Vec::with_capacity((meta.len() as usize).min(max_bytes));
    file.take((max_bytes as u64).saturating_add(1))
        .read_to_end(&mut buf)
        .map_err(|e| ("ASSET_MISSING".to_string(), format!("{}", e)))?;
    if buf.len() > max_bytes {
        return Err((
            "ASSET_LIMIT_EXCEEDED".to_string(),
            format!("File exceeds max_asset_bytes ({} B).", max_bytes),
        ));
    }
    Ok(buf)
}

fn resolve_asset_rel_path(id: &str, catalog: &HashMap<String, CatalogManifestEntry>) -> String {
    catalog
        .get(id)
        .and_then(|e| e.file.as_ref())
        .filter(|f| is_safe_asset_id(f) && f.to_ascii_lowercase().ends_with(".glb"))
        .cloned()
        .unwrap_or_else(|| {
            if id.to_ascii_lowercase().ends_with(".glb") {
                id.to_string()
            } else {
                format!("{}.glb", id)
            }
        })
}

fn read_approved_asset_bytes(
    canon_root: &Path,
    id: &str,
    catalog: &HashMap<String, CatalogManifestEntry>,
    max_bytes: usize,
) -> Result<Vec<u8>, (String, String)> {
    let rel = resolve_asset_rel_path(id, catalog);
    let candidate = canon_root.join(&rel);
    let canon_file = fs::canonicalize(&candidate).map_err(|_| {
        ("ASSET_MISSING".to_string(), format!("Asset \"{}\" not found ({}).", id, rel))
    })?;
    if !canon_file.starts_with(canon_root) {
        return Err((
            "ASSET_INVALID_ID".to_string(),
            format!("Rejected asset \"{}\": resolved path escapes asset directory.", id),
        ));
    }
    read_bounded_file(&canon_file, max_bytes)
        .map_err(|(code, msg)| (code, format!("Asset \"{}\": {}", id, msg)))
}

fn load_catalog_manifest(
    canon_root: &Path,
) -> (bool, HashMap<String, CatalogManifestEntry>, Vec<String>) {
    let mut map = HashMap::new();
    let mut warnings = Vec::new();
    let push_warn = |warnings: &mut Vec<String>, msg: String| {
        if warnings.len() < MAX_CATALOG_WARNINGS {
            warnings.push(msg);
        }
    };
    let cat_path = canon_root.join("catalog.json");
    if fs::symlink_metadata(&cat_path).is_err() {
        return (false, map, warnings);
    }
    let Ok(canon_cat) = fs::canonicalize(&cat_path) else {
        push_warn(&mut warnings, "Ignored catalog.json: failed to resolve path.".to_string());
        return (true, map, warnings);
    };
    if !canon_cat.starts_with(canon_root) {
        push_warn(
            &mut warnings,
            "Ignored catalog.json: symlink escapes asset directory.".to_string(),
        );
        return (true, map, warnings);
    }
    let bytes = match read_bounded_file(&canon_cat, MAX_CATALOG_JSON_BYTES as usize) {
        Ok(b) => b,
        Err((_, msg)) => {
            warnings.push(format!("Ignored catalog.json: {}", msg));
            return (true, map, warnings);
        }
    };
    let parsed: Value = match serde_json::from_slice(&bytes) {
        Ok(v) => v,
        Err(e) => {
            warnings.push(format!("Ignored malformed catalog.json: {}", e));
            return (true, map, warnings);
        }
    };
    let Some(assets) = parsed.get("assets").and_then(Value::as_array) else {
        return (true, map, warnings);
    };
    for item in assets {
        if map.len() >= MAX_CATALOG_MANIFEST_ENTRIES {
            push_warn(
                &mut warnings,
                format!("catalog.json truncated at {} entries.", MAX_CATALOG_MANIFEST_ENTRIES),
            );
            break;
        }
        let Some(obj) = item.as_object() else {
            continue;
        };
        let Some(id) = obj.get("id").and_then(Value::as_str).map(str::trim) else {
            continue;
        };
        if !is_safe_asset_id(id) || map.contains_key(id) {
            continue;
        }
        let s = |k: &str, max: usize| -> Option<String> {
            obj.get(k)
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|v| !v.is_empty())
                .map(|v| v.chars().take(max).collect())
        };
        let file = match obj.get("file") {
            None | Some(Value::Null) => None,
            Some(Value::String(raw_f)) => {
                let f = raw_f.trim();
                if f.is_empty() {
                    None
                } else if !is_safe_asset_id(f) || !f.to_ascii_lowercase().ends_with(".glb") {
                    push_warn(
                        &mut warnings,
                        format!("Skipped catalog entry {:?} with invalid file {:?}.", id, f),
                    );
                    continue;
                } else {
                    Some(f.to_string())
                }
            }
            Some(_) => {
                push_warn(
                    &mut warnings,
                    format!("Skipped catalog entry {:?} with non-string file.", id),
                );
                continue;
            }
        };
        let size = obj
            .get("size")
            .and_then(Value::as_array)
            .filter(|a| a.len() == 3)
            .and_then(|a| Some([a[0].as_f64()?, a[1].as_f64()?, a[2].as_f64()?]))
            .filter(|s| s.iter().all(|v| v.is_finite() && *v >= 0.0));
        let tags = obj
            .get("tags")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(Value::as_str)
                    .map(str::trim)
                    .filter(|v| !v.is_empty())
                    .take(24)
                    .map(|v| v.chars().take(64).collect())
                    .collect()
            })
            .unwrap_or_default();
        let front_axis =
            s("frontAxis", 4).filter(|v| matches!(v.as_str(), "+z" | "-z" | "+x" | "-x"));
        let default_fit = s("defaultFit", 16)
            .filter(|v| matches!(v.as_str(), "none" | "contain" | "cover" | "stretch"));
        let default_anchor =
            s("defaultAnchor", 16).filter(|v| matches!(v.as_str(), "bottom" | "center" | "origin"));
        map.insert(
            id.to_string(),
            CatalogManifestEntry {
                file,
                title: s("title", 160),
                category: s("category", 80),
                tags,
                size,
                front_axis,
                default_fit,
                default_anchor,
                license: s("license", 128),
                provenance: s("provenance", 256),
                notes: s("notes", 512),
            },
        );
    }
    (true, map, warnings)
}

fn decode_buffer0_data_uri(
    gltf: &mut Value,
    bin: &mut Vec<u8>,
    max_bytes: usize,
) -> Result<(), String> {
    let Some(b0) = gltf
        .get_mut("buffers")
        .and_then(Value::as_array_mut)
        .and_then(|a| a.first_mut())
        .and_then(Value::as_object_mut)
    else {
        return Ok(());
    };
    let Some(uri_val) = b0.get("uri") else {
        return Ok(());
    };
    let Some(uri) = uri_val.as_str() else {
        return Err("Invalid non-string buffer[0].uri".to_string());
    };
    if !bin.is_empty() {
        return Err("Unsupported GLB with both BIN chunk and buffer[0].uri".to_string());
    }
    let b = uri.as_bytes();
    let payload = ["data:application/octet-stream;base64,", "data:application/gltf-buffer;base64,"]
        .iter()
        .find_map(|p| {
            (b.len() >= p.len() && b[..p.len()].eq_ignore_ascii_case(p.as_bytes()))
                .then(|| &uri[p.len()..])
        })
        .ok_or_else(|| "Rejected external or unsupported buffer[0].uri".to_string())?;
    let decoded = crate::kernels::decode_base64_str(payload, max_bytes)
        .ok_or_else(|| "Failed to decode or exceeded byte cap on buffer[0].uri".to_string())?;
    b0.remove("uri");
    b0.insert("byteLength".to_string(), json!(decoded.len()));
    *bin = decoded;
    Ok(())
}

fn is_safe_image_data_uri(uri: &str) -> bool {
    let lower = uri.as_bytes();
    let check_prefix = |p: &str| -> bool {
        lower.len() >= p.len() && lower[..p.len()].eq_ignore_ascii_case(p.as_bytes())
    };
    check_prefix("data:image/png;base64,")
        || check_prefix("data:image/jpeg;base64,")
        || check_prefix("data:image/jpg;base64,")
        || check_prefix("data:image/webp;base64,")
        || check_prefix("data:image/ktx2;base64,")
        || check_prefix("data:image/avif;base64,")
}

fn is_meshopt_fallback_buffer(b: &Value) -> bool {
    crate::glb_compress::is_meshopt_fallback_buffer(b)
}

fn check_opt_idx(val: Option<&Value>, len: usize) -> bool {
    match val {
        None => true,
        Some(v) => v.as_u64().and_then(|u| usize::try_from(u).ok()).is_some_and(|i| i < len),
    }
}

fn is_tex_info_key(k: &str) -> bool {
    matches!(k, "index" | "texCoord" | "scale" | "strength" | "intensity" | "extensions" | "extras")
}

fn is_explicit_tex_info_key(k: &str) -> bool {
    matches!(k, "MOZ_lightmap" | "EXT_lightmap")
}

fn validate_extras_lightmap_moods(extras: &Value, n_tex: usize) -> bool {
    let Some(obj) = extras.as_object() else {
        return true;
    };
    let check_mood_map = |v: &Value| -> bool {
        let Some(m) = v.as_object() else {
            return true;
        };
        m.iter().all(|(k, entry)| {
            is_forbidden_key(k)
                || entry.as_object().is_none_or(|eo| {
                    !eo.contains_key("index") || check_opt_idx(eo.get("index"), n_tex)
                })
        })
    };
    let check_single = |v: &Value| -> bool {
        v.as_object()
            .is_none_or(|eo| !eo.contains_key("index") || check_opt_idx(eo.get("index"), n_tex))
    };
    if let Some(lm) = obj.get("lightMapMoods") {
        if !check_mood_map(lm) {
            return false;
        }
    }
    if let Some(le) = obj.get("lightMapElectric") {
        if !check_single(le) {
            return false;
        }
    }
    for ns in ["xr", "threeLive"] {
        if let Some(lm) = obj.get(ns).and_then(|v| v.get("lightMapMoods")) {
            if !check_mood_map(lm) {
                return false;
            }
        }
        if let Some(le) = obj.get(ns).and_then(|v| v.get("lightMapElectric")) {
            if !check_single(le) {
                return false;
            }
        }
    }
    true
}

fn validate_material_tex_indices(val: &Value, n_tex: usize, depth: usize) -> bool {
    fn inner(val: &Value, n_tex: usize, depth: usize, force_tex_info: bool) -> bool {
        if depth > MAX_GRAPH_DEPTH {
            return false;
        }
        match val {
            Value::Array(arr) => arr.iter().all(|v| inner(v, n_tex, depth + 1, false)),
            Value::Object(map) => {
                let is_tex_info = map.contains_key("index")
                    && (force_tex_info || map.keys().all(|k| is_tex_info_key(k)));
                if is_tex_info && !check_opt_idx(map.get("index"), n_tex) {
                    return false;
                }
                map.iter().all(|(k, v)| {
                    if k == "extras" {
                        validate_extras_lightmap_moods(v, n_tex)
                    } else {
                        inner(v, n_tex, depth + 1, is_explicit_tex_info_key(k))
                    }
                })
            }
            _ => true,
        }
    }
    inner(val, n_tex, depth, false)
}

fn validate_asset_gltf_safety(gltf: &Value, bin_len: usize) -> Result<(), String> {
    let obj = gltf.as_object().ok_or_else(|| "GLB JSON root is not an object".to_string())?;
    let nodes = obj
        .get("nodes")
        .and_then(Value::as_array)
        .filter(|a| !a.is_empty())
        .ok_or_else(|| "Asset GLB contains no nodes".to_string())?;
    let n_node = nodes.len();
    if n_node > MAX_GRAPH_VISITS {
        return Err(format!("Asset GLB exceeds max node count ({})", MAX_GRAPH_VISITS));
    }
    let n_bv = obj.get("bufferViews").and_then(Value::as_array).map(Vec::len).unwrap_or(0);
    let n_acc = obj.get("accessors").and_then(Value::as_array).map(Vec::len).unwrap_or(0);
    let n_samp = obj.get("samplers").and_then(Value::as_array).map(Vec::len).unwrap_or(0);
    let n_img = obj.get("images").and_then(Value::as_array).map(Vec::len).unwrap_or(0);
    let n_tex = obj.get("textures").and_then(Value::as_array).map(Vec::len).unwrap_or(0);
    let n_mat = obj.get("materials").and_then(Value::as_array).map(Vec::len).unwrap_or(0);
    let n_mesh = obj.get("meshes").and_then(Value::as_array).map(Vec::len).unwrap_or(0);
    let n_cam = obj.get("cameras").and_then(Value::as_array).map(Vec::len).unwrap_or(0);
    let n_skin = obj.get("skins").and_then(Value::as_array).map(Vec::len).unwrap_or(0);
    let n_light = obj
        .get("extensions")
        .and_then(|e| e.get("KHR_lights_punctual"))
        .and_then(|k| k.get("lights"))
        .and_then(Value::as_array)
        .map(Vec::len)
        .unwrap_or(0);
    let n_var = obj
        .get("extensions")
        .and_then(|e| e.get("KHR_materials_variants"))
        .and_then(|k| k.get("variants"))
        .and_then(Value::as_array)
        .map(Vec::len)
        .unwrap_or(0);
    if n_mesh > MAX_ASSET_MESHES {
        return Err(format!("Asset exceeds max meshes ({})", MAX_ASSET_MESHES));
    }
    if n_img > MAX_ASSET_IMAGES {
        return Err(format!("Asset exceeds max images ({})", MAX_ASSET_IMAGES));
    }

    if let (Some(reqs), Some(root_exts)) = (
        obj.get("extensionsRequired").and_then(Value::as_array),
        obj.get("extensions").and_then(Value::as_object),
    ) {
        for r in reqs {
            if let Some(name) = r.as_str() {
                if root_exts.contains_key(name)
                    && !matches!(name, "KHR_materials_variants" | "KHR_lights_punctual")
                {
                    return Err(format!("Unsupported required root extension {:?}", name));
                }
            }
        }
    }

    let mut fallback_bufs: HashMap<u64, u64> = HashMap::new();
    let mut total_fallback_bytes = 0u64;
    if let Some(bufs) = obj.get("buffers").and_then(Value::as_array) {
        for (i, b) in bufs.iter().enumerate() {
            if b.get("uri").is_some() {
                return Err(format!("Rejected external or unsupported buffer[{}].uri", i));
            }
            if i > 0 {
                if is_meshopt_fallback_buffer(b) {
                    let bl = b.get("byteLength").and_then(Value::as_u64).ok_or_else(|| {
                        format!("Invalid meshopt fallback buffer[{}].byteLength", i)
                    })?;
                    total_fallback_bytes = total_fallback_bytes.saturating_add(bl);
                    if total_fallback_bytes > MAX_MESHOPT_FALLBACK_BYTES {
                        return Err(format!("Meshopt fallback buffer[{}] exceeds size cap", i));
                    }
                    fallback_bufs.insert(i as u64, bl);
                } else if b.get("byteLength").and_then(Value::as_u64).unwrap_or(0) > 0 {
                    return Err(format!("Unsupported multi-buffer GLB (buffer[{}])", i));
                }
            }
        }
    }
    if let Some(imgs) = obj.get("images").and_then(Value::as_array) {
        for (i, img) in imgs.iter().enumerate() {
            if let Some(uri) = img.get("uri").and_then(Value::as_str) {
                if !is_safe_image_data_uri(uri) {
                    return Err(format!("Rejected external or unsupported image[{}].uri", i));
                }
            } else if img.get("uri").is_some() {
                return Err(format!("Invalid non-string image[{}].uri", i));
            }
            if !check_opt_idx(img.get("bufferView"), n_bv) {
                return Err(format!("Out-of-range image[{}].bufferView", i));
            }
        }
    }
    if let Some(bvs) = obj.get("bufferViews").and_then(Value::as_array) {
        for (i, bv) in bvs.iter().enumerate() {
            let Some(bv_obj) = bv.as_object() else {
                return Err(format!("Invalid bufferView[{}]", i));
            };
            let off = match bv_obj.get("byteOffset") {
                None => 0u64,
                Some(v) => {
                    v.as_u64().ok_or_else(|| format!("Invalid byteOffset in bufferView[{}]", i))?
                }
            };
            let len = bv_obj
                .get("byteLength")
                .and_then(Value::as_u64)
                .ok_or_else(|| format!("Invalid byteLength in bufferView[{}]", i))?;
            let ext_m = bv_obj
                .get("extensions")
                .and_then(|e| e.get("EXT_meshopt_compression"))
                .and_then(Value::as_object);
            let khr_m = bv_obj
                .get("extensions")
                .and_then(|e| e.get("KHR_meshopt_compression"))
                .and_then(Value::as_object);
            if ext_m.is_some() || khr_m.is_some() {
                let bi = match bv_obj.get("buffer") {
                    None => 0u64,
                    Some(v) => v
                        .as_u64()
                        .ok_or_else(|| format!("Invalid buffer index in bufferView[{}]", i))?,
                };
                let target_len = if bi == 0 {
                    bin_len as u64
                } else if let Some(&fl) = fallback_bufs.get(&bi) {
                    fl
                } else {
                    return Err(format!(
                        "Unsupported buffer index {} in meshopt bufferView[{}]",
                        bi, i
                    ));
                };
                if len > MAX_MESHOPT_FALLBACK_BYTES {
                    return Err(format!("Meshopt bufferView[{}] decompressed size exceeds cap", i));
                }
                let bv_end = off
                    .checked_add(len)
                    .ok_or_else(|| "Meshopt bufferView offset overflow".to_string())?;
                if bv_end > target_len {
                    return Err(format!(
                        "Meshopt bufferView[{}] ({}+{}) exceeds target buffer[{}] size ({})",
                        i, off, len, bi, target_len
                    ));
                }
                for m in [ext_m, khr_m].into_iter().flatten() {
                    let mb = match m.get("buffer") {
                        None => 0u64,
                        Some(v) => v.as_u64().ok_or_else(|| {
                            format!("Invalid meshopt buffer index in bufferView[{}]", i)
                        })?,
                    };
                    if mb != 0 {
                        return Err(format!(
                            "Unsupported meshopt buffer index in bufferView[{}]",
                            i
                        ));
                    }
                    let mo = match m.get("byteOffset") {
                        None => 0u64,
                        Some(v) => v.as_u64().ok_or_else(|| {
                            format!("Invalid meshopt byteOffset in bufferView[{}]", i)
                        })?,
                    };
                    let ml = m.get("byteLength").and_then(Value::as_u64).ok_or_else(|| {
                        format!("Invalid meshopt byteLength in bufferView[{}]", i)
                    })?;
                    let end =
                        mo.checked_add(ml).ok_or_else(|| "Meshopt offset overflow".to_string())?;
                    if end > bin_len as u64 {
                        return Err(format!("Meshopt bufferView[{}] exceeds BIN size", i));
                    }
                }
                continue;
            }
            let bi = match bv_obj.get("buffer") {
                None => 0u64,
                Some(v) => v
                    .as_u64()
                    .ok_or_else(|| format!("Invalid buffer index in bufferView[{}]", i))?,
            };
            if bi != 0 {
                return Err(format!("Unsupported buffer index {} in bufferView[{}]", bi, i));
            }
            let end =
                off.checked_add(len).ok_or_else(|| "bufferView offset overflow".to_string())?;
            if end > bin_len as u64 {
                return Err(format!(
                    "bufferView[{}] ({}+{}) exceeds BIN size ({})",
                    i, off, len, bin_len
                ));
            }
        }
    }
    if let Some(accs) = obj.get("accessors").and_then(Value::as_array) {
        for (i, a) in accs.iter().enumerate() {
            if !check_opt_idx(a.get("bufferView"), n_bv)
                || !check_opt_idx(
                    a.get("sparse")
                        .and_then(|s| s.get("indices"))
                        .and_then(|s| s.get("bufferView")),
                    n_bv,
                )
                || !check_opt_idx(
                    a.get("sparse").and_then(|s| s.get("values")).and_then(|s| s.get("bufferView")),
                    n_bv,
                )
            {
                return Err(format!("Out-of-range bufferView in accessor[{}]", i));
            }
        }
    }
    if let Some(texs) = obj.get("textures").and_then(Value::as_array) {
        for (i, t) in texs.iter().enumerate() {
            let exts = t.get("extensions");
            if !check_opt_idx(t.get("sampler"), n_samp)
                || !check_opt_idx(t.get("source"), n_img)
                || !check_opt_idx(
                    exts.and_then(|e| e.get("EXT_texture_webp")).and_then(|x| x.get("source")),
                    n_img,
                )
                || !check_opt_idx(
                    exts.and_then(|e| e.get("KHR_texture_basisu")).and_then(|x| x.get("source")),
                    n_img,
                )
                || !check_opt_idx(
                    exts.and_then(|e| e.get("EXT_texture_avif")).and_then(|x| x.get("source")),
                    n_img,
                )
            {
                return Err(format!("Out-of-range reference in texture[{}]", i));
            }
        }
    }
    if let Some(mats) = obj.get("materials").and_then(Value::as_array) {
        for (i, m) in mats.iter().enumerate() {
            if !validate_material_tex_indices(m, n_tex, 0) {
                return Err(format!("Out-of-range texture index in material[{}]", i));
            }
        }
    }
    if let Some(meshes) = obj.get("meshes").and_then(Value::as_array) {
        for (i, m) in meshes.iter().enumerate() {
            let Some(prims) = m.get("primitives").and_then(Value::as_array) else {
                return Err(format!("Invalid mesh[{}]", i));
            };
            for p in prims {
                if !check_opt_idx(p.get("indices"), n_acc)
                    || !check_opt_idx(p.get("material"), n_mat)
                {
                    return Err(format!("Out-of-range indices/material in mesh[{}]", i));
                }
                if let Some(attrs) = p.get("attributes").and_then(Value::as_object) {
                    if attrs.values().any(|v| !check_opt_idx(Some(v), n_acc)) {
                        return Err(format!("Out-of-range attribute in mesh[{}]", i));
                    }
                }
                if let Some(targets) = p.get("targets").and_then(Value::as_array) {
                    for t in targets {
                        if let Some(to) = t.as_object() {
                            if to.values().any(|v| !check_opt_idx(Some(v), n_acc)) {
                                return Err(format!("Out-of-range target in mesh[{}]", i));
                            }
                        }
                    }
                }
                let exts = p.get("extensions");
                if !check_opt_idx(
                    exts.and_then(|e| e.get("KHR_draco_mesh_compression"))
                        .and_then(|d| d.get("bufferView")),
                    n_bv,
                ) {
                    return Err(format!("Out-of-range Draco bufferView in mesh[{}]", i));
                }
                if let Some(mps) = exts
                    .and_then(|e| e.get("KHR_materials_variants"))
                    .and_then(|k| k.get("mappings"))
                    .and_then(Value::as_array)
                {
                    for mp in mps {
                        if !check_opt_idx(mp.get("material"), n_mat) {
                            return Err(format!("Out-of-range variant material in mesh[{}]", i));
                        }
                        if let Some(vs) = mp.get("variants").and_then(Value::as_array) {
                            if vs.iter().any(|v| !check_opt_idx(Some(v), n_var)) {
                                return Err(format!("Out-of-range variant index in mesh[{}]", i));
                            }
                        }
                    }
                }
            }
        }
    }
    if let Some(skins) = obj.get("skins").and_then(Value::as_array) {
        for (i, sk) in skins.iter().enumerate() {
            if !check_opt_idx(sk.get("inverseBindMatrices"), n_acc)
                || !check_opt_idx(sk.get("skeleton"), n_node)
            {
                return Err(format!("Out-of-range reference in skin[{}]", i));
            }
            if let Some(js) = sk.get("joints").and_then(Value::as_array) {
                if js.iter().any(|j| !check_opt_idx(Some(j), n_node)) {
                    return Err(format!("Out-of-range joint in skin[{}]", i));
                }
            }
        }
    }
    let mut parent_count = vec![0u8; n_node];
    for (i, n) in nodes.iter().enumerate() {
        let Some(no) = n.as_object() else {
            return Err(format!("Invalid node[{}]", i));
        };
        let exts = no.get("extensions");
        if !check_opt_idx(no.get("mesh"), n_mesh)
            || !check_opt_idx(no.get("camera"), n_cam)
            || !check_opt_idx(no.get("skin"), n_skin)
            || !check_opt_idx(
                exts.and_then(|e| e.get("KHR_lights_punctual")).and_then(|l| l.get("light")),
                n_light,
            )
        {
            return Err(format!("Out-of-range reference in node[{}]", i));
        }
        if let Some(attrs) = exts
            .and_then(|e| e.get("EXT_mesh_gpu_instancing"))
            .and_then(|x| x.get("attributes"))
            .and_then(Value::as_object)
        {
            if attrs.values().any(|v| !check_opt_idx(Some(v), n_acc)) {
                return Err(format!("Out-of-range instancing accessor in node[{}]", i));
            }
        }
        if let Some(ids) = exts
            .and_then(|e| e.get("MSFT_lod"))
            .and_then(|x| x.get("ids"))
            .and_then(Value::as_array)
        {
            if ids.iter().any(|v| !check_opt_idx(Some(v), n_node)) {
                return Err(format!("Out-of-range MSFT_lod id in node[{}]", i));
            }
        }
        if let Some(chs) = no.get("children").and_then(Value::as_array) {
            for c in chs {
                let ci = c
                    .as_u64()
                    .and_then(|u| usize::try_from(u).ok())
                    .filter(|&ci| ci < n_node)
                    .ok_or_else(|| format!("Out-of-range child in node[{}]", i))?;
                if parent_count[ci] > 0 {
                    return Err(format!("Node[{}] has multiple parents", ci));
                }
                parent_count[ci] = 1;
            }
        }
    }
    // Iterative 3-color DFS: traverse roots (parent_count == 0) first so reverse-indexed chains
    // cannot mask depth, then traverse any remaining unvisited nodes to catch disconnected cycles.
    let mut color = vec![0u8; n_node];
    for pass in 0..2 {
        for start in 0..n_node {
            if color[start] != 0 || (pass == 0 && parent_count[start] != 0) {
                continue;
            }
            let mut stack: Vec<(usize, usize)> = vec![(start, 0)];
            color[start] = 1;
            while let Some((cur, ci_pos)) = stack.last_mut() {
                let cur_idx = *cur;
                let ch_len = nodes[cur_idx]
                    .get("children")
                    .and_then(Value::as_array)
                    .map(Vec::len)
                    .unwrap_or(0);
                if *ci_pos >= ch_len {
                    color[cur_idx] = 2;
                    stack.pop();
                    continue;
                }
                let next = nodes[cur_idx]["children"][*ci_pos].as_u64().unwrap_or(0) as usize;
                *ci_pos += 1;
                if color[next] == 1 {
                    return Err(format!("Cyclic node hierarchy detected at node[{}]", next));
                }
                if color[next] == 0 {
                    if stack.len() >= MAX_GRAPH_DEPTH {
                        return Err("Asset node hierarchy exceeds max depth".to_string());
                    }
                    color[next] = 1;
                    stack.push((next, 0));
                }
            }
        }
    }
    if let Some(scenes) = obj.get("scenes").and_then(Value::as_array) {
        for (i, sc) in scenes.iter().enumerate() {
            if let Some(sn) = sc.get("nodes").and_then(Value::as_array) {
                if sn.iter().any(|r| !check_opt_idx(Some(r), n_node)) {
                    return Err(format!("Out-of-range root node in scene[{}]", i));
                }
            }
        }
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Minimal column-major 4x4 matrix & AABB math for `fit` / `anchor`
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy)]
struct Aabb {
    min: [f64; 3],
    max: [f64; 3],
}

impl Aabb {
    fn expand(&mut self, p: [f64; 3]) {
        for i in 0..3 {
            if p[i] < self.min[i] {
                self.min[i] = p[i];
            }
            if p[i] > self.max[i] {
                self.max[i] = p[i];
            }
        }
    }

    fn expand_opt(dst: &mut Option<Aabb>, p: [f64; 3]) {
        if !p[0].is_finite() || !p[1].is_finite() || !p[2].is_finite() {
            return;
        }
        match dst {
            Some(b) => b.expand(p),
            None => *dst = Some(Aabb { min: p, max: p }),
        }
    }

    fn expand_transformed(dst: &mut Option<Aabb>, src: &Aabb, m: &[f64; 16]) {
        for ix in 0..2 {
            let x = if ix == 0 { src.min[0] } else { src.max[0] };
            for iy in 0..2 {
                let y = if iy == 0 { src.min[1] } else { src.max[1] };
                for iz in 0..2 {
                    let z = if iz == 0 { src.min[2] } else { src.max[2] };
                    let wx = m[0] * x + m[4] * y + m[8] * z + m[12];
                    let wy = m[1] * x + m[5] * y + m[9] * z + m[13];
                    let wz = m[2] * x + m[6] * y + m[10] * z + m[14];
                    Self::expand_opt(dst, [wx, wy, wz]);
                }
            }
        }
    }
}

const IDENTITY_MAT4: [f64; 16] =
    [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0];

fn mat4_mul(a: &[f64; 16], b: &[f64; 16]) -> [f64; 16] {
    let mut out = [0.0; 16];
    for c in 0..4 {
        let (b0, b1, b2, b3) = (b[c * 4], b[c * 4 + 1], b[c * 4 + 2], b[c * 4 + 3]);
        for r in 0..4 {
            out[c * 4 + r] = a[r] * b0 + a[4 + r] * b1 + a[8 + r] * b2 + a[12 + r] * b3;
        }
    }
    out
}

fn mat4_from_trs(t: [f64; 3], r: [f64; 4], s: [f64; 3]) -> [f64; 16] {
    let (tx, ty, tz) = (
        if t[0].is_finite() { t[0] } else { 0.0 },
        if t[1].is_finite() { t[1] } else { 0.0 },
        if t[2].is_finite() { t[2] } else { 0.0 },
    );
    let (sx, sy, sz) = (
        if s[0].is_finite() { s[0] } else { 1.0 },
        if s[1].is_finite() { s[1] } else { 1.0 },
        if s[2].is_finite() { s[2] } else { 1.0 },
    );
    let (mut qx, mut qy, mut qz, mut qw) = (
        if r[0].is_finite() { r[0] } else { 0.0 },
        if r[1].is_finite() { r[1] } else { 0.0 },
        if r[2].is_finite() { r[2] } else { 0.0 },
        if r[3].is_finite() { r[3] } else { 1.0 },
    );
    let ql = (qx * qx + qy * qy + qz * qz + qw * qw).sqrt();
    if ql > 1e-8 {
        qx /= ql;
        qy /= ql;
        qz /= ql;
        qw /= ql;
    } else {
        qx = 0.0;
        qy = 0.0;
        qz = 0.0;
        qw = 1.0;
    }
    let (x2, y2, z2) = (qx + qx, qy + qy, qz + qz);
    let (xx, xy, xz) = (qx * x2, qx * y2, qx * z2);
    let (yy, yz, zz) = (qy * y2, qy * z2, qz * z2);
    let (wx, wy, wz) = (qw * x2, qw * y2, qw * z2);
    [
        (1.0 - (yy + zz)) * sx,
        (xy + wz) * sx,
        (xz - wy) * sx,
        0.0,
        (xy - wz) * sy,
        (1.0 - (xx + zz)) * sy,
        (yz + wx) * sy,
        0.0,
        (xz + wy) * sz,
        (yz - wx) * sz,
        (1.0 - (xx + yy)) * sz,
        0.0,
        tx,
        ty,
        tz,
        1.0,
    ]
}

fn mat4_from_gltf_node(node: &Value) -> [f64; 16] {
    if let Some(arr) = node.get("matrix").and_then(Value::as_array) {
        if arr.len() == 16 {
            let mut m = [0.0; 16];
            if arr.iter().enumerate().all(|(i, v)| {
                if let Some(f) = v.as_f64().filter(|f| f.is_finite()) {
                    m[i] = f;
                    true
                } else {
                    false
                }
            }) {
                return m;
            }
        }
    }
    let vec3 = |k: &str, def: [f64; 3]| -> [f64; 3] {
        node.get(k)
            .and_then(Value::as_array)
            .filter(|a| a.len() >= 3)
            .map(|a| {
                [
                    a[0].as_f64().unwrap_or(def[0]),
                    a[1].as_f64().unwrap_or(def[1]),
                    a[2].as_f64().unwrap_or(def[2]),
                ]
            })
            .unwrap_or(def)
    };
    let rot = node
        .get("rotation")
        .and_then(Value::as_array)
        .filter(|a| a.len() >= 4)
        .map(|a| {
            [
                a[0].as_f64().unwrap_or(0.0),
                a[1].as_f64().unwrap_or(0.0),
                a[2].as_f64().unwrap_or(0.0),
                a[3].as_f64().unwrap_or(1.0),
            ]
        })
        .unwrap_or([0.0, 0.0, 0.0, 1.0]);
    mat4_from_trs(vec3("translation", [0.0, 0.0, 0.0]), rot, vec3("scale", [1.0, 1.0, 1.0]))
}

fn mat4_scale_mag(m: &[f64; 16]) -> [f64; 3] {
    let safe = |v: f64| if v.is_finite() && v > 1e-6 { v } else { 1.0 };
    [
        safe((m[0] * m[0] + m[1] * m[1] + m[2] * m[2]).sqrt()),
        safe((m[4] * m[4] + m[5] * m[5] + m[6] * m[6]).sqrt()),
        safe((m[8] * m[8] + m[9] * m[9] + m[10] * m[10]).sqrt()),
    ]
}

fn gltf_world_scale_mag(
    nodes: &[Value],
    parent_of: &HashMap<usize, usize>,
    node_idx: usize,
) -> [f64; 3] {
    let mut chain = Vec::new();
    let mut seen = HashSet::new();
    let mut cur = Some(node_idx);
    while let Some(i) = cur {
        if !seen.insert(i) || chain.len() >= MAX_GRAPH_DEPTH {
            break;
        }
        chain.push(i);
        cur = parent_of.get(&i).copied();
    }
    let mut m = IDENTITY_MAT4;
    for &i in chain.iter().rev() {
        if let Some(n) = nodes.get(i) {
            m = mat4_mul(&m, &mat4_from_gltf_node(n));
        }
    }
    mat4_scale_mag(&m)
}

fn scene_world_scale_mag(nodes: &[SceneNode], node_idx: usize) -> [f64; 3] {
    let mut chain = Vec::new();
    let mut seen = HashSet::new();
    let mut cur = Some(node_idx);
    while let Some(i) = cur {
        if !seen.insert(i) || chain.len() >= MAX_GRAPH_DEPTH {
            break;
        }
        chain.push(i);
        cur = nodes.get(i).and_then(|n| n.parent);
    }
    let mut m = IDENTITY_MAT4;
    for &i in chain.iter().rev() {
        if let Some(n) = nodes.get(i) {
            let lm = mat4_from_trs(
                [n.translation[0] as f64, n.translation[1] as f64, n.translation[2] as f64],
                [
                    n.rotation[0] as f64,
                    n.rotation[1] as f64,
                    n.rotation[2] as f64,
                    n.rotation[3] as f64,
                ],
                [n.scale[0] as f64, n.scale[1] as f64, n.scale[2] as f64],
            );
            m = mat4_mul(&m, &lm);
        }
    }
    mat4_scale_mag(&m)
}

fn has_unbounded_float_position(gltf: &Value) -> bool {
    let Some(meshes) = gltf.get("meshes").and_then(Value::as_array) else {
        return false;
    };
    let accessors = gltf.get("accessors").and_then(Value::as_array);
    let bvs = gltf.get("bufferViews").and_then(Value::as_array);
    for mesh in meshes {
        let Some(prims) = mesh.get("primitives").and_then(Value::as_array) else {
            continue;
        };
        for prim in prims {
            let Some(pos_idx) = prim
                .get("attributes")
                .and_then(|a| a.get("POSITION"))
                .and_then(Value::as_u64)
                .and_then(|u| usize::try_from(u).ok())
            else {
                continue;
            };
            let Some(acc) = accessors.and_then(|a| a.get(pos_idx)) else {
                continue;
            };
            let has_minmax = acc.get("min").and_then(Value::as_array).is_some_and(|a| {
                a.len() >= 3 && a[..3].iter().all(|v| v.as_f64().is_some_and(f64::is_finite))
            }) && acc.get("max").and_then(Value::as_array).is_some_and(|a| {
                a.len() >= 3 && a[..3].iter().all(|v| v.as_f64().is_some_and(f64::is_finite))
            });
            if has_minmax {
                continue;
            }
            if acc.get("componentType").and_then(Value::as_u64) == Some(5126)
                && acc.get("type").and_then(Value::as_str) == Some("VEC3")
                && acc.get("count").and_then(Value::as_u64).unwrap_or(0) > 0
            {
                if let Some(bv_idx) = acc
                    .get("bufferView")
                    .and_then(Value::as_u64)
                    .and_then(|u| usize::try_from(u).ok())
                {
                    if let Some(bv) = bvs.and_then(|v| v.get(bv_idx)) {
                        let meshopt = bv.get("extensions").is_some_and(|e| {
                            e.get("EXT_meshopt_compression").is_some()
                                || e.get("KHR_meshopt_compression").is_some()
                        });
                        if !meshopt && bv.get("buffer").and_then(Value::as_u64).unwrap_or(0) == 0 {
                            return true;
                        }
                    }
                }
            }
        }
    }
    false
}

fn compute_gltf_mesh_bounds(gltf: &Value, bin: &[u8], mesh_idx: usize) -> Option<Aabb> {
    let mesh = gltf.get("meshes")?.as_array()?.get(mesh_idx)?;
    let prims = mesh.get("primitives")?.as_array()?;
    let accessors = gltf.get("accessors").and_then(Value::as_array);
    let bvs = gltf.get("bufferViews").and_then(Value::as_array);
    let mut box_opt: Option<Aabb> = None;

    for prim in prims {
        let Some(pos_idx) = prim
            .get("attributes")
            .and_then(|a| a.get("POSITION"))
            .and_then(Value::as_u64)
            .and_then(|u| usize::try_from(u).ok())
        else {
            continue;
        };
        let Some(acc) = accessors.and_then(|a| a.get(pos_idx)) else {
            continue;
        };
        if let (Some(mn), Some(mx)) = (
            acc.get("min").and_then(Value::as_array).filter(|a| a.len() >= 3),
            acc.get("max").and_then(Value::as_array).filter(|a| a.len() >= 3),
        ) {
            if let (Some(x0), Some(y0), Some(z0), Some(x1), Some(y1), Some(z1)) = (
                mn[0].as_f64(),
                mn[1].as_f64(),
                mn[2].as_f64(),
                mx[0].as_f64(),
                mx[1].as_f64(),
                mx[2].as_f64(),
            ) {
                if [x0, y0, z0, x1, y1, z1].iter().all(|v| v.is_finite()) {
                    let ct = acc.get("componentType").and_then(Value::as_u64).unwrap_or(5126);
                    let norm = acc.get("normalized").and_then(Value::as_bool).unwrap_or(false);
                    let d = |v| crate::glb::denormalize_accessor_value(v, ct, norm);
                    Aabb::expand_opt(&mut box_opt, [d(x0), d(y0), d(z0)]);
                    Aabb::expand_opt(&mut box_opt, [d(x1), d(y1), d(z1)]);
                    continue;
                }
            }
        }
        // Fallback: scan FLOAT VEC3 POSITION bytes from BIN when min/max omitted.
        if acc.get("componentType").and_then(Value::as_u64) == Some(5126)
            && acc.get("type").and_then(Value::as_str) == Some("VEC3")
        {
            let Some(bv_idx) =
                acc.get("bufferView").and_then(Value::as_u64).and_then(|u| usize::try_from(u).ok())
            else {
                continue;
            };
            let Some(count) =
                acc.get("count").and_then(Value::as_u64).and_then(|u| usize::try_from(u).ok())
            else {
                continue;
            };
            let Some(bv) = bvs.and_then(|v| v.get(bv_idx)) else {
                continue;
            };
            let has_meshopt = bv.get("extensions").is_some_and(|e| {
                e.get("EXT_meshopt_compression").is_some()
                    || e.get("KHR_meshopt_compression").is_some()
            });
            if has_meshopt || bv.get("buffer").and_then(Value::as_u64).unwrap_or(0) != 0 {
                continue;
            }
            let opt_usize = |v: Option<&Value>, def: usize| -> Option<usize> {
                match v {
                    None => Some(def),
                    Some(x) => usize::try_from(x.as_u64()?).ok(),
                }
            };
            let (Some(bv_off), Some(bv_len), Some(acc_off), Some(stride)) = (
                opt_usize(bv.get("byteOffset"), 0),
                bv.get("byteLength").and_then(Value::as_u64).and_then(|u| usize::try_from(u).ok()),
                opt_usize(acc.get("byteOffset"), 0),
                opt_usize(bv.get("byteStride"), 12),
            ) else {
                continue;
            };
            if stride < 12 || bv_len < 12 {
                continue;
            }
            let Some(base_off) = bv_off.checked_add(acc_off) else {
                continue;
            };
            let max_end = bin.len().min(bv_off.saturating_add(bv_len));
            if count == 0 || base_off.saturating_add(12) > max_end {
                continue;
            }
            let n = count.min((max_end - base_off - 12) / stride + 1);
            for i in 0..n {
                let o = base_off + i * stride;
                let x = f32::from_le_bytes(bin[o..o + 4].try_into().unwrap()) as f64;
                let y = f32::from_le_bytes(bin[o + 4..o + 8].try_into().unwrap()) as f64;
                let z = f32::from_le_bytes(bin[o + 8..o + 12].try_into().unwrap()) as f64;
                Aabb::expand_opt(&mut box_opt, [x, y, z]);
            }
        }
    }
    box_opt
}

fn compute_gltf_subtree_bounds(
    gltf: &Value,
    bin: &[u8],
    start_indices: &[usize],
    include_start_transform: bool,
) -> Option<Aabb> {
    let nodes = gltf.get("nodes").and_then(Value::as_array)?;
    let mut mesh_cache: HashMap<usize, Option<Aabb>> = HashMap::new();
    let mut total: Option<Aabb> = None;
    let mut visits = 0usize;
    let mut ancestors: HashSet<usize> = HashSet::new();

    #[allow(clippy::too_many_arguments)]
    fn walk(
        gltf: &Value,
        bin: &[u8],
        nodes: &[Value],
        idx: usize,
        parent_mat: &[f64; 16],
        apply_own: bool,
        depth: usize,
        visits: &mut usize,
        ancestors: &mut HashSet<usize>,
        mesh_cache: &mut HashMap<usize, Option<Aabb>>,
        total: &mut Option<Aabb>,
    ) {
        if idx >= nodes.len()
            || depth > MAX_GRAPH_DEPTH
            || *visits >= MAX_GRAPH_VISITS
            || ancestors.contains(&idx)
        {
            return;
        }
        *visits += 1;
        let node = &nodes[idx];
        let mat =
            if apply_own { mat4_mul(parent_mat, &mat4_from_gltf_node(node)) } else { *parent_mat };
        if let Some(mi) =
            node.get("mesh").and_then(Value::as_u64).and_then(|u| usize::try_from(u).ok())
        {
            let mb =
                *mesh_cache.entry(mi).or_insert_with(|| compute_gltf_mesh_bounds(gltf, bin, mi));
            if let Some(b) = mb {
                Aabb::expand_transformed(total, &b, &mat);
            }
        }
        if let Some(children) = node.get("children").and_then(Value::as_array) {
            ancestors.insert(idx);
            for ch in children {
                if let Some(ci) = ch.as_u64().and_then(|u| usize::try_from(u).ok()) {
                    walk(
                        gltf,
                        bin,
                        nodes,
                        ci,
                        &mat,
                        true,
                        depth + 1,
                        visits,
                        ancestors,
                        mesh_cache,
                        total,
                    );
                }
            }
            ancestors.delete_if_present(idx);
        }
    }

    trait SetRemove {
        fn delete_if_present(&mut self, v: usize);
    }
    impl SetRemove for HashSet<usize> {
        fn delete_if_present(&mut self, v: usize) {
            self.remove(&v);
        }
    }

    for &s in start_indices {
        walk(
            gltf,
            bin,
            nodes,
            s,
            &IDENTITY_MAT4,
            include_start_transform,
            0,
            &mut visits,
            &mut ancestors,
            &mut mesh_cache,
            &mut total,
        );
    }
    total
}

fn compute_scene_mesh_bounds(scene: &SceneGraph, mesh_idx: usize) -> Option<Aabb> {
    let m = scene.meshes.get(mesh_idx)?;
    let mut b: Option<Aabb> = None;
    for p in &m.positions {
        Aabb::expand_opt(&mut b, [p[0] as f64, p[1] as f64, p[2] as f64]);
    }
    b
}

fn compute_scene_subtree_bounds(
    scene: &SceneGraph,
    start_indices: &[usize],
    include_start_transform: bool,
) -> Option<Aabb> {
    let mut children_map: HashMap<usize, Vec<usize>> = HashMap::new();
    for (i, n) in scene.nodes.iter().enumerate() {
        if let Some(p) = n.parent {
            children_map.entry(p).or_default().push(i);
        }
    }
    let mut mesh_cache: HashMap<usize, Option<Aabb>> = HashMap::new();
    let mut total: Option<Aabb> = None;
    let mut visits = 0usize;
    let mut ancestors: HashSet<usize> = HashSet::new();

    #[allow(clippy::too_many_arguments)]
    fn walk(
        scene: &SceneGraph,
        children_map: &HashMap<usize, Vec<usize>>,
        idx: usize,
        parent_mat: &[f64; 16],
        apply_own: bool,
        depth: usize,
        visits: &mut usize,
        ancestors: &mut HashSet<usize>,
        mesh_cache: &mut HashMap<usize, Option<Aabb>>,
        total: &mut Option<Aabb>,
    ) {
        if idx >= scene.nodes.len()
            || depth > MAX_GRAPH_DEPTH
            || *visits >= MAX_GRAPH_VISITS
            || ancestors.contains(&idx)
        {
            return;
        }
        *visits += 1;
        let node = &scene.nodes[idx];
        let mat = if apply_own {
            let local = mat4_from_trs(
                [
                    node.translation[0] as f64,
                    node.translation[1] as f64,
                    node.translation[2] as f64,
                ],
                [
                    node.rotation[0] as f64,
                    node.rotation[1] as f64,
                    node.rotation[2] as f64,
                    node.rotation[3] as f64,
                ],
                [node.scale[0] as f64, node.scale[1] as f64, node.scale[2] as f64],
            );
            mat4_mul(parent_mat, &local)
        } else {
            *parent_mat
        };
        if let Some(mi) = node.mesh {
            let mb = *mesh_cache.entry(mi).or_insert_with(|| compute_scene_mesh_bounds(scene, mi));
            if let Some(b) = mb {
                Aabb::expand_transformed(total, &b, &mat);
            }
        }
        if let Some(chs) = children_map.get(&idx) {
            ancestors.insert(idx);
            for &ci in chs {
                walk(
                    scene,
                    children_map,
                    ci,
                    &mat,
                    true,
                    depth + 1,
                    visits,
                    ancestors,
                    mesh_cache,
                    total,
                );
            }
            ancestors.remove(&idx);
        }
    }

    for &s in start_indices {
        walk(
            scene,
            &children_map,
            s,
            &IDENTITY_MAT4,
            include_start_transform,
            0,
            &mut visits,
            &mut ancestors,
            &mut mesh_cache,
            &mut total,
        );
    }
    total
}

/// Returns `Some((translation, scale))` when a non-identity fit/anchor wrapper node is needed.
fn compute_fit_transform(
    p_bounds: Option<Aabb>,
    a_bounds: Option<Aabb>,
    p_scale_mag: [f64; 3],
    fit: &str,
    anchor: &str,
) -> Option<(Option<[f64; 3]>, Option<[f64; 3]>)> {
    let ab = a_bounds?;
    if fit == "none" && anchor == "origin" {
        return None;
    }
    let a_size = [ab.max[0] - ab.min[0], ab.max[1] - ab.min[1], ab.max[2] - ab.min[2]];
    let mut scale = [1.0, 1.0, 1.0];

    if let Some(pb) = p_bounds {
        if fit != "none" {
            let p_size = [pb.max[0] - pb.min[0], pb.max[1] - pb.min[1], pb.max[2] - pb.min[2]];
            if fit == "stretch" {
                for i in 0..3 {
                    scale[i] = if a_size[i] > 1e-6 && p_size[i] > 1e-6 {
                        p_size[i] / a_size[i]
                    } else {
                        1.0
                    };
                }
            } else {
                let mut ratios = Vec::with_capacity(3);
                for i in 0..3 {
                    let eff_p = p_size[i] * p_scale_mag[i];
                    if a_size[i] > 1e-6 && eff_p > 1e-6 {
                        ratios.push(eff_p / a_size[i]);
                    }
                }
                if !ratios.is_empty() {
                    let k = if fit == "cover" {
                        ratios.into_iter().fold(f64::NEG_INFINITY, f64::max)
                    } else {
                        ratios.into_iter().fold(f64::INFINITY, f64::min)
                    };
                    for i in 0..3 {
                        scale[i] = k / p_scale_mag[i];
                    }
                }
            }
            for s in &mut scale {
                if !s.is_finite() || *s <= 0.0 {
                    *s = 1.0;
                }
            }
        }
    }

    let mut translation = [0.0, 0.0, 0.0];
    if anchor != "origin" {
        let a_anchor = [
            0.5 * (ab.min[0] + ab.max[0]),
            if anchor == "bottom" { ab.min[1] } else { 0.5 * (ab.min[1] + ab.max[1]) },
            0.5 * (ab.min[2] + ab.max[2]),
        ];
        let p_anchor = match p_bounds {
            Some(pb) => [
                0.5 * (pb.min[0] + pb.max[0]),
                if anchor == "bottom" { pb.min[1] } else { 0.5 * (pb.min[1] + pb.max[1]) },
                0.5 * (pb.min[2] + pb.max[2]),
            ],
            None => [0.0, 0.0, 0.0],
        };
        for i in 0..3 {
            let v = p_anchor[i] - scale[i] * a_anchor[i];
            translation[i] = if v.is_finite() { v } else { 0.0 };
        }
    }

    let has_scale = scale.iter().any(|&s| (s - 1.0).abs() > 1e-5);
    let has_trans = translation.iter().any(|&t| t.abs() > 1e-5);
    if !has_scale && !has_trans {
        return None;
    }
    Some((has_trans.then_some(translation), has_scale.then_some(scale)))
}

// ---------------------------------------------------------------------------
// Triangle counting & KHR_materials_variants extraction
// ---------------------------------------------------------------------------

fn count_scene_triangles(scene: &SceneGraph) -> usize {
    scene
        .meshes
        .iter()
        .map(|m| if !m.indices.is_empty() { m.indices.len() / 3 } else { m.positions.len() / 3 })
        .fold(0usize, usize::saturating_add)
}

fn saturating_count_u64(val: &Value) -> Option<u64> {
    if let Some(u) = val.as_u64() {
        return Some(u);
    }
    let f = val.as_f64()?;
    if !f.is_finite() || f < 0.0 {
        return None;
    }
    if f >= (u64::MAX as f64) {
        Some(u64::MAX)
    } else {
        Some(f.floor() as u64)
    }
}

fn norm_variant_name(val: &Value) -> Option<String> {
    let s = val.get("name")?.as_str()?.trim();
    if s.is_empty() {
        None
    } else {
        Some(s.chars().take(128).collect())
    }
}

fn count_gltf_triangles(gltf: &Value) -> usize {
    let Some(meshes) = gltf.get("meshes").and_then(Value::as_array) else {
        return 0;
    };
    let accessors = gltf.get("accessors").and_then(Value::as_array);
    let mut mesh_tris = Vec::with_capacity(meshes.len());
    let mut def_sum = 0u64;
    for mesh in meshes {
        let mut mt = 0u64;
        if let Some(prims) = mesh.get("primitives").and_then(Value::as_array) {
            for prim in prims {
                let mode = prim.get("mode").and_then(Value::as_u64).unwrap_or(4);
                let count = prim
                    .get("indices")
                    .and_then(Value::as_u64)
                    .and_then(|u| usize::try_from(u).ok())
                    .and_then(|i| accessors.and_then(|a| a.get(i)))
                    .and_then(|acc| acc.get("count"))
                    .and_then(saturating_count_u64)
                    .or_else(|| {
                        prim.get("attributes")
                            .and_then(|a| a.get("POSITION"))
                            .and_then(Value::as_u64)
                            .and_then(|u| usize::try_from(u).ok())
                            .and_then(|i| accessors.and_then(|a| a.get(i)))
                            .and_then(|acc| acc.get("count"))
                            .and_then(saturating_count_u64)
                    })
                    .unwrap_or(0);
                let add = match mode {
                    4 => count / 3,
                    5 | 6 => count.saturating_sub(2),
                    0..=3 => count.div_ceil(3),
                    _ => 0,
                };
                mt = mt.saturating_add(add);
            }
        }
        mesh_tris.push(mt);
        def_sum = def_sum.saturating_add(mt);
    }
    let mut node_sum = 0u64;
    if let Some(nodes) = gltf.get("nodes").and_then(Value::as_array) {
        for n in nodes {
            let Some(mi) = n
                .get("mesh")
                .and_then(Value::as_u64)
                .and_then(|u| usize::try_from(u).ok())
                .filter(|&i| i < mesh_tris.len())
            else {
                continue;
            };
            let instances = n
                .get("extensions")
                .and_then(|e| e.get("EXT_mesh_gpu_instancing"))
                .and_then(|x| x.get("attributes"))
                .and_then(Value::as_object)
                .map(|attrs| {
                    attrs
                        .values()
                        .filter_map(|v| {
                            let ai = usize::try_from(v.as_u64()?).ok()?;
                            saturating_count_u64(accessors?.get(ai)?.get("count")?)
                        })
                        .fold(1u64, u64::max)
                })
                .unwrap_or(1);
            node_sum = node_sum.saturating_add(mesh_tris[mi].saturating_mul(instances));
        }
    }
    usize::try_from(def_sum.max(node_sum)).unwrap_or(usize::MAX)
}

#[derive(Debug, Clone)]
struct PrimVariantMapping {
    variants: Vec<usize>,
    material: usize,
}

fn extract_variant_metadata(
    gltf: &Value,
    mat_base: usize,
    mesh_base: usize,
) -> (HashMap<String, usize>, HashMap<usize, Vec<Option<Vec<PrimVariantMapping>>>>) {
    let mut name_to_idx = HashMap::new();
    if let Some(vars) = gltf
        .get("extensions")
        .and_then(|e| e.get("KHR_materials_variants"))
        .and_then(|k| k.get("variants"))
        .and_then(Value::as_array)
    {
        for (i, v) in vars.iter().enumerate() {
            if let Some(nm) = norm_variant_name(v) {
                name_to_idx.entry(nm).or_insert(i);
            }
        }
    }
    let mut prim_maps = HashMap::new();
    if let Some(meshes) = gltf.get("meshes").and_then(Value::as_array) {
        for (mi, mesh) in meshes.iter().enumerate() {
            let Some(prims) = mesh.get("primitives").and_then(Value::as_array) else {
                continue;
            };
            let mut per_prim = Vec::with_capacity(prims.len());
            let mut any = false;
            for prim in prims {
                let mappings_opt = prim
                    .get("extensions")
                    .and_then(|e| e.get("KHR_materials_variants"))
                    .and_then(|k| k.get("mappings"))
                    .and_then(Value::as_array)
                    .map(|arr| {
                        arr.iter()
                            .filter_map(|mp| {
                                let mat = mp
                                    .get("material")
                                    .and_then(Value::as_u64)
                                    .and_then(|u| usize::try_from(u).ok())?
                                    .checked_add(mat_base)?;
                                let variants: Vec<usize> = mp
                                    .get("variants")
                                    .and_then(Value::as_array)?
                                    .iter()
                                    .filter_map(Value::as_u64)
                                    .filter_map(|u| usize::try_from(u).ok())
                                    .collect();
                                Some(PrimVariantMapping { variants, material: mat })
                            })
                            .collect::<Vec<_>>()
                    })
                    .filter(|v| !v.is_empty());
                if mappings_opt.is_some() {
                    any = true;
                }
                per_prim.push(mappings_opt);
            }
            if any {
                prim_maps.insert(mesh_base + mi, per_prim);
            }
        }
    }
    (name_to_idx, prim_maps)
}

/// Extracts raw (non-synthesized) glTF material names keyed by remapped `mat_base + i`.
fn extract_raw_material_names(gltf: &Value, mat_base: usize) -> HashMap<usize, String> {
    let mut out = HashMap::new();
    if let Some(mats) = gltf.get("materials").and_then(Value::as_array) {
        for (i, m) in mats.iter().enumerate() {
            if let Some(nm) = m.get("name").and_then(Value::as_str) {
                if !nm.is_empty() {
                    out.insert(mat_base + i, nm.to_string());
                }
            }
        }
    }
    out
}

/// Predicts which original glTF primitive indices produce `MeshMaterialGroup` entries in `read_glb`
/// (skipping primitives with missing/empty POSITION or empty indices).
fn extract_kept_prim_indices(gltf: &Value, mesh_base: usize) -> HashMap<usize, Vec<usize>> {
    let mut out = HashMap::new();
    let accessors = gltf.get("accessors").and_then(Value::as_array);
    if let Some(meshes) = gltf.get("meshes").and_then(Value::as_array) {
        for (mi, mesh) in meshes.iter().enumerate() {
            let Some(prims) = mesh.get("primitives").and_then(Value::as_array) else {
                continue;
            };
            let mut kept = Vec::with_capacity(prims.len());
            for (pi, prim) in prims.iter().enumerate() {
                let pos_count = prim
                    .get("attributes")
                    .and_then(|a| a.get("POSITION"))
                    .and_then(Value::as_u64)
                    .and_then(|u| usize::try_from(u).ok())
                    .and_then(|ai| accessors?.get(ai)?.get("count")?.as_u64())
                    .unwrap_or(0);
                if pos_count == 0 {
                    continue;
                }
                if let Some(idx_acc) = prim.get("indices").and_then(Value::as_u64) {
                    let ic = usize::try_from(idx_acc)
                        .ok()
                        .and_then(|ai| accessors?.get(ai)?.get("count")?.as_u64())
                        .unwrap_or(0);
                    if ic == 0 {
                        continue;
                    }
                }
                kept.push(pi);
            }
            out.insert(mesh_base + mi, kept);
        }
    }
    out
}

fn gltf_default_material3d() -> Material3D {
    Material3D {
        base_color: [1.0, 1.0, 1.0, 1.0],
        metallic: 1.0,
        roughness: 1.0,
        ..Default::default()
    }
}

fn canonical_override_key(
    variant_idx: Option<usize>,
    overrides: Option<&BTreeMap<String, AssetMaterialOverride>>,
) -> String {
    serde_json::to_string(&(variant_idx, overrides)).unwrap_or_default()
}

fn apply_override_to_material3d(mat: &mut Material3D, ov: &AssetMaterialOverride) {
    if let Some([r, g, b]) = ov.base_color {
        mat.base_color[0] = r as f32;
        mat.base_color[1] = g as f32;
        mat.base_color[2] = b as f32;
    }
    if let Some(a) = ov.alpha {
        mat.base_color[3] = a as f32;
        if a < 1.0 {
            mat.alpha_blend = true;
            mat.alpha_mask = false;
        } else if ov.explicit_opacity || mat.base_color_texture.is_none() {
            mat.alpha_blend = false;
        }
    }
    if let Some(r) = ov.roughness {
        mat.roughness = r as f32;
    }
    if let Some(m) = ov.metalness {
        mat.metallic = m as f32;
    }
    if let Some([r, g, b]) = ov.emissive {
        mat.emissive_factor = [r as f32, g as f32, b as f32];
    }
}

fn apply_override_to_gltf_material(
    mat_obj: &mut Map<String, Value>,
    ov: &AssetMaterialOverride,
    need_emissive_strength_ext: &mut bool,
) {
    let mut alpha_update: Option<(f64, bool)> = None;
    {
        let pbr = mat_obj
            .entry("pbrMetallicRoughness".to_string())
            .or_insert_with(|| Value::Object(Map::new()));
        if !pbr.is_object() {
            *pbr = Value::Object(Map::new());
        }
        let pbr_obj = pbr.as_object_mut().unwrap();
        if ov.base_color.is_some() || ov.alpha.is_some() {
            let mut cur = pbr_obj
                .get("baseColorFactor")
                .and_then(Value::as_array)
                .filter(|a| a.len() == 4)
                .map(|a| {
                    [
                        a[0].as_f64().unwrap_or(1.0),
                        a[1].as_f64().unwrap_or(1.0),
                        a[2].as_f64().unwrap_or(1.0),
                        a[3].as_f64().unwrap_or(1.0),
                    ]
                })
                .unwrap_or([1.0, 1.0, 1.0, 1.0]);
            if let Some([r, g, b]) = ov.base_color {
                cur[0] = r;
                cur[1] = g;
                cur[2] = b;
            }
            if let Some(a) = ov.alpha {
                cur[3] = a;
                let has_tex = pbr_obj.contains_key("baseColorTexture");
                alpha_update = Some((a, has_tex));
            }
            pbr_obj.insert("baseColorFactor".to_string(), json!(cur));
        }
        if let Some(r) = ov.roughness {
            pbr_obj.insert("roughnessFactor".to_string(), json!(r));
        }
        if let Some(m) = ov.metalness {
            pbr_obj.insert("metallicFactor".to_string(), json!(m));
        }
    }
    if let Some((a, has_tex)) = alpha_update {
        let cur_mode = mat_obj.get("alphaMode").and_then(Value::as_str);
        if a < 1.0 {
            if cur_mode == Some("MASK") {
                mat_obj.remove("alphaCutoff");
            }
            mat_obj.insert("alphaMode".to_string(), json!("BLEND"));
        } else if a >= 1.0 && cur_mode == Some("BLEND") && (ov.explicit_opacity || !has_tex) {
            mat_obj.insert("alphaMode".to_string(), json!("OPAQUE"));
        }
    }
    if let Some([r, g, b]) = ov.emissive {
        let peak = r.max(g).max(b);
        if peak > 1.0 {
            mat_obj.insert("emissiveFactor".to_string(), json!([r / peak, g / peak, b / peak]));
            let exts = mat_obj
                .entry("extensions".to_string())
                .or_insert_with(|| Value::Object(Map::new()));
            if !exts.is_object() {
                *exts = Value::Object(Map::new());
            }
            if let Some(e_obj) = exts.as_object_mut() {
                e_obj.insert(
                    "KHR_materials_emissive_strength".to_string(),
                    json!({ "emissiveStrength": peak }),
                );
                *need_emissive_strength_ext = true;
            }
        } else {
            mat_obj.insert("emissiveFactor".to_string(), json!([r, g, b]));
            let mut drop_exts = false;
            if let Some(e_obj) = mat_obj.get_mut("extensions").and_then(Value::as_object_mut) {
                e_obj.remove("KHR_materials_emissive_strength");
                drop_exts = e_obj.is_empty();
            }
            if drop_exts {
                mat_obj.remove("extensions");
            }
        }
    }
}

// ---------------------------------------------------------------------------
// SceneGraph path (used by CLI/MCP `render` and `validate`)
// ---------------------------------------------------------------------------

struct CachedSceneAssetOk {
    single_mesh_idx: Option<usize>,
    subtree_nodes: Vec<SceneNode>,
    mesh_indices: Vec<usize>,
    bounds: Option<Aabb>,
    bytes: usize,
    triangles: usize,
    variant_index_by_name: HashMap<String, usize>,
    prim_variant_maps: HashMap<usize, Vec<Option<Vec<PrimVariantMapping>>>>,
    kept_prim_indices: HashMap<usize, Vec<usize>>,
    raw_mat_names: HashMap<usize, String>,
    instance_mesh_cache: HashMap<String, HashMap<usize, usize>>,
}

enum CachedAsset {
    Ok(CachedSceneAssetOk),
    Err { code: String, message: String },
}

fn get_or_clone_scene_meshes(
    scene: &mut SceneGraph,
    cached: &mut CachedSceneAssetOk,
    variant_idx: Option<usize>,
    overrides: Option<&BTreeMap<String, AssetMaterialOverride>>,
    clone_budget: &mut usize,
    cloned_verts_budget: &mut usize,
) -> Result<HashMap<usize, usize>, String> {
    let key = canonical_override_key(variant_idx, overrides);
    if let Some(hit) = cached.instance_mesh_cache.get(&key) {
        return Ok(hit.clone());
    }
    let wild = overrides.and_then(|m| m.get("*"));
    let raw_names = &cached.raw_mat_names;
    let base_mat_len = scene.materials.len();
    let mut staged_mats: Vec<Material3D> = Vec::new();
    let mut mat_clone_cache: HashMap<String, usize> = HashMap::new();

    let resolve_mat = |scene_mats: &[Material3D],
                       staged_mats: &mut Vec<Material3D>,
                       mat_clone_cache: &mut HashMap<String, usize>,
                       orig_mi: Option<usize>,
                       prim_idx: usize,
                       p_maps: Option<&Vec<Option<Vec<PrimVariantMapping>>>>|
     -> (Option<usize>, bool) {
        let mut mi = orig_mi;
        let mut changed = false;
        if let (Some(vi), Some(Some(mappings))) =
            (variant_idx, p_maps.and_then(|v| v.get(prim_idx)))
        {
            if let Some(mp) = mappings.iter().find(|m| m.variants.contains(&vi)) {
                if mp.material < scene_mats.len() {
                    mi = Some(mp.material);
                    changed = true;
                }
            }
        }
        if let Some(ov_map) = overrides {
            let mat_name = mi.and_then(|i| raw_names.get(&i)).map(String::as_str).unwrap_or("");
            let named = if mat_name.is_empty() {
                None
            } else {
                ov_map.get(mat_name).or_else(|| ov_map.get(mat_name.trim()))
            };
            if let Some(merged) = merge_overrides(wild, named) {
                let mk = format!("{:?}:{}", mi, serde_json::to_string(&merged).unwrap_or_default());
                let new_mi = *mat_clone_cache.entry(mk).or_insert_with(|| {
                    let mut cloned = mi
                        .and_then(|i| scene_mats.get(i))
                        .cloned()
                        .unwrap_or_else(gltf_default_material3d);
                    apply_override_to_material3d(&mut cloned, &merged);
                    let idx = base_mat_len + staged_mats.len();
                    staged_mats.push(cloned);
                    idx
                });
                mi = Some(new_mi);
                changed = true;
            }
        }
        (mi, changed)
    };

    let mut pending_clones = 0usize;
    let mut pending_verts = 0usize;
    let mut prepared: Vec<(usize, Option<usize>, Vec<Option<usize>>)> = Vec::new();

    for &base_mi in &cached.mesh_indices {
        let Some(orig_mesh) = scene.meshes.get(base_mi) else {
            continue;
        };
        let p_maps = cached.prim_variant_maps.get(&base_mi);
        let kept = cached.kept_prim_indices.get(&base_mi);
        let mut mesh_changed = false;
        let mut new_group_mats = Vec::new();
        let mut new_top_mat = orig_mesh.material_index;
        if !orig_mesh.groups.is_empty() {
            new_group_mats.reserve(orig_mesh.groups.len());
            for (gi, grp) in orig_mesh.groups.iter().enumerate() {
                let orig_pi = kept.and_then(|v| v.get(gi).copied()).unwrap_or(gi);
                let (new_mi, ch) = resolve_mat(
                    &scene.materials,
                    &mut staged_mats,
                    &mut mat_clone_cache,
                    grp.material_index,
                    orig_pi,
                    p_maps,
                );
                if ch {
                    mesh_changed = true;
                }
                new_group_mats.push(new_mi);
            }
            if mesh_changed {
                new_top_mat = new_group_mats.first().copied().flatten();
            }
        } else {
            let orig_pi = kept.and_then(|v| v.first().copied()).unwrap_or(0);
            let (new_mi, ch) = resolve_mat(
                &scene.materials,
                &mut staged_mats,
                &mut mat_clone_cache,
                orig_mesh.material_index,
                orig_pi,
                p_maps,
            );
            if ch {
                new_top_mat = new_mi;
                mesh_changed = true;
            }
        }
        if mesh_changed {
            pending_clones = pending_clones.saturating_add(1);
            pending_verts = pending_verts.saturating_add(orig_mesh.positions.len());
            if pending_clones > *clone_budget {
                return Err(format!(
                    "Exceeded max cloned override/variant meshes ({}).",
                    MAX_CLONED_MESHES
                ));
            }
            if pending_verts > *cloned_verts_budget {
                return Err(format!(
                    "Exceeded max cloned override/variant vertices ({}).",
                    MAX_CLONED_SCENE_VERTS
                ));
            }
            prepared.push((base_mi, new_top_mat, new_group_mats));
        }
    }

    let mut mesh_remap = HashMap::new();
    scene.materials.extend(staged_mats);
    for (base_mi, new_top_mat, new_group_mats) in prepared {
        if let Some(mut cloned) = scene.meshes.get(base_mi).cloned() {
            cloned.material_index = new_top_mat;
            for (grp, nm) in cloned.groups.iter_mut().zip(new_group_mats) {
                grp.material_index = nm;
            }
            let new_idx = scene.meshes.len();
            scene.meshes.push(cloned);
            mesh_remap.insert(base_mi, new_idx);
        }
    }
    *clone_budget = clone_budget.saturating_sub(pending_clones);
    *cloned_verts_budget = cloned_verts_budget.saturating_sub(pending_verts);

    cached.instance_mesh_cache.insert(key, mesh_remap.clone());
    Ok(mesh_remap)
}

/// Marks all descendants of `ancestor_idx` invisible and clears their `asset` / instancing fields
/// so multi-node stand-in placeholder groups disappear when replaced by a resolved GLB subtree.
fn hide_descendants(nodes: &mut [SceneNode], ancestor_idx: usize, hidden_all: &mut HashSet<usize>) {
    let mut children_map: HashMap<usize, Vec<usize>> = HashMap::new();
    for (i, n) in nodes.iter().enumerate() {
        if let Some(p) = n.parent {
            children_map.entry(p).or_default().push(i);
        }
    }
    let mut stack = children_map.remove(&ancestor_idx).unwrap_or_default();
    while let Some(i) = stack.pop() {
        if !hidden_all.insert(i) {
            continue;
        }
        nodes[i].visible = false;
        nodes[i].mesh = None;
        nodes[i].asset = None;
        nodes[i].instance_matrices.clear();
        nodes[i].instance_colors.clear();
        if let Some(chs) = children_map.remove(&i) {
            stack.extend(chs);
        }
    }
}

/// Resolves `node.asset` placeholders in `scene` from GLB files under `asset_dir`
/// (`<asset_dir>/<id>.glb` or validated `catalog.json` `file`), enforcing symlink containment,
/// deduplicating repeated IDs, applying `fit`/`anchor`/`variant`/`materialOverrides`, and
/// preserving placeholders with structured diagnostics whenever an asset is missing or rejected.
pub fn resolve_assets_from_dir(
    scene: &mut SceneGraph,
    asset_dir: &Path,
    limits: &AssetResolverLimits,
) -> AssetResolveReport {
    let mut report = AssetResolveReport::default();
    let max_total = limits.max_total_bytes.max(1024);
    let max_bytes = limits.max_asset_bytes.max(1024).min(max_total);
    let max_tris = limits.max_triangles.max(1);
    let max_refs = limits.max_asset_refs;

    let mut placeholders: Vec<(usize, String, AssetPlaceholderSpec)> = scene
        .nodes
        .iter()
        .enumerate()
        .filter_map(|(i, n)| {
            let raw = n.asset.as_ref()?;
            let spec = parse_asset_placeholder(raw)?;
            let name = if n.name.is_empty() { format!("node_{}", i) } else { n.name.clone() };
            Some((i, name, spec))
        })
        .collect();
    if placeholders.is_empty() {
        return report;
    }

    // Sort outer placeholder ancestors before nested children (handles out-of-order parent links).
    let ph_set: HashSet<usize> = placeholders.iter().map(|(i, _, _)| *i).collect();
    let ph_depth = |ni: usize| -> usize {
        let mut d = 0usize;
        let mut cur = scene.nodes.get(ni).and_then(|n| n.parent);
        let mut seen = HashSet::from([ni]);
        while let Some(p) = cur {
            if !seen.insert(p) || seen.len() > MAX_GRAPH_DEPTH + 1 {
                break;
            }
            if ph_set.contains(&p) {
                d += 1;
            }
            cur = scene.nodes.get(p).and_then(|n| n.parent);
        }
        d
    };
    placeholders.sort_by_key(|(i, _, _)| (ph_depth(*i), *i));

    // Precompute original placeholder local bounds before mutating scene.
    let orig_bounds: HashMap<usize, Option<Aabb>> = placeholders
        .iter()
        .map(|(i, _, _)| (*i, compute_scene_subtree_bounds(scene, &[*i], false)))
        .collect();

    let canon_root_res = fs::canonicalize(asset_dir);
    let catalog = match &canon_root_res {
        Ok(root) => load_catalog_manifest(root).1,
        Err(_) => HashMap::new(),
    };

    let mut cache: HashMap<String, CachedAsset> = HashMap::new();
    let mut hidden_nodes: HashSet<usize> = HashSet::new();
    let mut seen_refs = 0usize;
    let mut total_bytes_loaded = 0usize;
    let mut cumulative_tris = 0usize;
    let max_total_tris = max_tris.saturating_mul(16);
    let mut clone_budget = MAX_CLONED_MESHES;
    let mut cloned_verts_budget = MAX_CLONED_SCENE_VERTS;
    let mut spliced_nodes_budget = MAX_TOTAL_SPLICED_NODES;

    for (node_idx, node_name, spec) in placeholders {
        if hidden_nodes.contains(&node_idx) {
            continue;
        }
        if seen_refs >= max_refs {
            report.diagnostics.push(AssetResolveDiagnostic {
                code: "ASSET_LIMIT_EXCEEDED".to_string(),
                id: spec.id,
                node_name,
                message: format!("Exceeded max_asset_refs ({}).", max_refs),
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

        let cache_key = match &canon_root_res {
            Ok(root) => {
                let rel = resolve_asset_rel_path(&spec.id, &catalog);
                fs::canonicalize(root.join(&rel))
                    .ok()
                    .filter(|p| p.starts_with(root))
                    .map(|p| p.to_string_lossy().into_owned())
                    .unwrap_or(rel)
            }
            Err(_) => resolve_asset_rel_path(&spec.id, &catalog),
        };
        let deduped = cache.contains_key(&cache_key);
        if !deduped {
            let entry = match &canon_root_res {
                Err(_) => CachedAsset::Err {
                    code: "ASSET_MISSING".to_string(),
                    message: "Configured asset directory is unavailable.".to_string(),
                },
                Ok(canon_root) => {
                    match read_approved_asset_bytes(canon_root, &spec.id, &catalog, max_bytes) {
                        Err((code, message)) => CachedAsset::Err { code, message },
                        Ok(bytes) => {
                            if total_bytes_loaded.saturating_add(bytes.len()) > max_total {
                                CachedAsset::Err {
                                    code: "ASSET_LIMIT_EXCEEDED".to_string(),
                                    message: format!(
                                        "Asset \"{}\" exceeds cumulative max_total_bytes ({} B).",
                                        spec.id, max_total
                                    ),
                                }
                            } else {
                                let parsed_chunks =
                                    parse_glb_chunks(&bytes).and_then(|(mut g, mut b)| {
                                        decode_buffer0_data_uri(&mut g, &mut b, max_bytes)?;
                                        validate_asset_gltf_safety(&g, b.len())?;
                                        Ok((g, b))
                                    });
                                match parsed_chunks {
                                    Err(e) => CachedAsset::Err {
                                        code: "ASSET_INVALID_GLB".to_string(),
                                        message: format!(
                                            "Failed to validate GLB for \"{}\": {}",
                                            spec.id, e
                                        ),
                                    },
                                    Ok((asset_gltf, asset_bin)) => {
                                        let gltf_tris = count_gltf_triangles(&asset_gltf);
                                        if gltf_tris > max_tris {
                                            CachedAsset::Err {
                                                code: "ASSET_LIMIT_EXCEEDED".to_string(),
                                                message: format!(
                                                    "Asset \"{}\" ({} tris) exceeds max_triangles ({}).",
                                                    spec.id, gltf_tris, max_tris
                                                ),
                                            }
                                        } else if cumulative_tris.saturating_add(gltf_tris)
                                            > max_total_tris
                                        {
                                            CachedAsset::Err {
                                                code: "ASSET_LIMIT_EXCEEDED".to_string(),
                                                message: format!(
                                                    "Asset \"{}\" exceeds cumulative max_total_triangles ({}).",
                                                    spec.id, max_total_tris
                                                ),
                                            }
                                        } else {
                                            let mut read_lim = crate::constants::active_limits();
                                            let need_v = max_tris.saturating_mul(3).min(2_000_000);
                                            read_lim.max_vertices =
                                                read_lim.max_vertices.max(need_v);
                                            read_lim.max_indices = read_lim
                                                .max_indices
                                                .max(need_v.saturating_mul(3).min(6_000_000));
                                            let read_res =
                                                crate::constants::with_limits(read_lim, || {
                                                    read_glb(&bytes)
                                                });
                                            match read_res {
                                                Err(e) => CachedAsset::Err {
                                                    code: "ASSET_INVALID_GLB".to_string(),
                                                    message: format!(
                                                        "Failed to parse GLB for \"{}\": {}",
                                                        spec.id, e
                                                    ),
                                                },
                                                Ok(asset_scene) => {
                                                    let triangles =
                                                        count_scene_triangles(&asset_scene)
                                                            .max(gltf_tris);
                                                    if triangles > max_tris {
                                                        CachedAsset::Err {
                                                            code: "ASSET_LIMIT_EXCEEDED"
                                                                .to_string(),
                                                            message: format!(
                                                                "Asset \"{}\" ({} tris) exceeds max_triangles ({}).",
                                                                spec.id, triangles, max_tris
                                                            ),
                                                        }
                                                    } else if asset_scene.meshes.is_empty() {
                                                        CachedAsset::Err {
                                                            code: "ASSET_INVALID_GLB".to_string(),
                                                            message: format!(
                                                                "Asset \"{}\" contains no meshes.",
                                                                spec.id
                                                            ),
                                                        }
                                                    } else {
                                                        total_bytes_loaded = total_bytes_loaded
                                                            .saturating_add(bytes.len());
                                                        let mat_base = scene.materials.len();
                                                        let mesh_base = scene.meshes.len();
                                                        let (
                                                            variant_index_by_name,
                                                            prim_variant_maps,
                                                        ) = extract_variant_metadata(
                                                            &asset_gltf,
                                                            mat_base,
                                                            mesh_base,
                                                        );
                                                        let raw_mat_names =
                                                            extract_raw_material_names(
                                                                &asset_gltf,
                                                                mat_base,
                                                            );
                                                        let kept_prim_indices =
                                                            extract_kept_prim_indices(
                                                                &asset_gltf,
                                                                mesh_base,
                                                            );

                                                        let root_ids: Vec<usize> = asset_scene
                                                            .nodes
                                                            .iter()
                                                            .enumerate()
                                                            .filter(|(_, n)| n.parent.is_none())
                                                            .map(|(i, _)| i)
                                                            .collect();
                                                        let bounds = if !root_ids.is_empty() {
                                                            compute_scene_subtree_bounds(
                                                                &asset_scene,
                                                                &root_ids,
                                                                true,
                                                            )
                                                        } else {
                                                            compute_scene_mesh_bounds(
                                                                &asset_scene,
                                                                0,
                                                            )
                                                        }
                                                        .or_else(|| {
                                                            let gltf_roots =
                                                                gltf_scene_root_indices(
                                                                    &asset_gltf,
                                                                );
                                                            compute_gltf_subtree_bounds(
                                                                &asset_gltf,
                                                                &asset_bin,
                                                                &gltf_roots,
                                                                true,
                                                            )
                                                        });

                                                        scene
                                                            .materials
                                                            .extend(asset_scene.materials);
                                                        let mut remapped_meshes =
                                                            asset_scene.meshes;
                                                        for mesh in &mut remapped_meshes {
                                                            if let Some(mi) = mesh.material_index {
                                                                mesh.material_index =
                                                                    Some(mi + mat_base);
                                                            }
                                                            for grp in &mut mesh.groups {
                                                                if let Some(mi) = grp.material_index
                                                                {
                                                                    grp.material_index =
                                                                        Some(mi + mat_base);
                                                                }
                                                            }
                                                        }
                                                        let mesh_count = remapped_meshes.len();
                                                        let mesh_indices: Vec<usize> = (mesh_base
                                                            ..mesh_base + mesh_count)
                                                            .collect();
                                                        scene.meshes.extend(remapped_meshes);

                                                        let (single_mesh_idx, subtree_nodes) =
                                                            if mesh_count == 1
                                                                && asset_scene.nodes.len() == 1
                                                                && asset_scene.nodes[0].mesh
                                                                    == Some(0)
                                                                && asset_scene.nodes[0].visible
                                                            {
                                                                let n0 = &asset_scene.nodes[0];
                                                                let has_root_tx = n0
                                                                    .translation
                                                                    .iter()
                                                                    .any(|&v| v.abs() > 1e-5)
                                                                    || n0.scale.iter().any(|&v| {
                                                                        (v - 1.0).abs() > 1e-5
                                                                    })
                                                                    || n0.rotation[..3]
                                                                        .iter()
                                                                        .any(|&v| v.abs() > 1e-5)
                                                                    || (n0.rotation[3] - 1.0).abs()
                                                                        > 1e-5;
                                                                if has_root_tx {
                                                                    let mut ns = asset_scene.nodes;
                                                                    for n in &mut ns {
                                                                        n.asset = None;
                                                                        if let Some(mi) = n.mesh {
                                                                            n.mesh = Some(
                                                                                mi + mesh_base,
                                                                            );
                                                                        }
                                                                    }
                                                                    (None, ns)
                                                                } else {
                                                                    (Some(mesh_base), Vec::new())
                                                                }
                                                            } else {
                                                                let mut ns = asset_scene.nodes;
                                                                for n in &mut ns {
                                                                    n.asset = None;
                                                                    if let Some(mi) = n.mesh {
                                                                        n.mesh =
                                                                            Some(mi + mesh_base);
                                                                    }
                                                                }
                                                                (None, ns)
                                                            };

                                                        CachedAsset::Ok(CachedSceneAssetOk {
                                                            single_mesh_idx,
                                                            subtree_nodes,
                                                            mesh_indices,
                                                            bounds,
                                                            bytes: bytes.len(),
                                                            triangles,
                                                            variant_index_by_name,
                                                            prim_variant_maps,
                                                            kept_prim_indices,
                                                            raw_mat_names,
                                                            instance_mesh_cache: HashMap::new(),
                                                        })
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            };
            cache.insert(cache_key.clone(), entry);
        }

        let Some(entry) = cache.get_mut(&cache_key) else {
            continue;
        };
        match entry {
            CachedAsset::Err { code, message } => {
                report.diagnostics.push(AssetResolveDiagnostic {
                    code: code.clone(),
                    id: spec.id,
                    node_name,
                    message: message.clone(),
                });
            }
            CachedAsset::Ok(cached) => {
                if cumulative_tris.saturating_add(cached.triangles) > max_total_tris {
                    report.diagnostics.push(AssetResolveDiagnostic {
                        code: "ASSET_LIMIT_EXCEEDED".to_string(),
                        id: spec.id.clone(),
                        node_name,
                        message: format!(
                            "Asset \"{}\" exceeds cumulative max_total_triangles ({}).",
                            spec.id, max_total_tris
                        ),
                    });
                    continue;
                }
                let p_bounds = orig_bounds.get(&node_idx).copied().flatten();
                let p_scale_mag = scene_world_scale_mag(&scene.nodes, node_idx);
                let fit_tx = compute_fit_transform(
                    p_bounds,
                    cached.bounds,
                    p_scale_mag,
                    &spec.fit,
                    &spec.anchor,
                );
                let added_nodes = cached.subtree_nodes.len() + usize::from(fit_tx.is_some());
                if added_nodes > spliced_nodes_budget {
                    report.diagnostics.push(AssetResolveDiagnostic {
                        code: "ASSET_LIMIT_EXCEEDED".to_string(),
                        id: spec.id,
                        node_name,
                        message: format!(
                            "Exceeded max cumulative spliced nodes ({}).",
                            MAX_TOTAL_SPLICED_NODES
                        ),
                    });
                    continue;
                }

                let mut variant_idx = None;
                let mut applied_variant = None;
                if let Some(ref vname) = spec.variant {
                    if let Some(&vi) = cached.variant_index_by_name.get(vname) {
                        variant_idx = Some(vi);
                        applied_variant = Some(vname.clone());
                    } else {
                        report.diagnostics.push(AssetResolveDiagnostic {
                            code: "ASSET_VARIANT_NOT_FOUND".to_string(),
                            id: spec.id.clone(),
                            node_name: node_name.clone(),
                            message: format!(
                                "Variant \"{}\" not found on asset \"{}\".",
                                vname, spec.id
                            ),
                        });
                    }
                }
                let mesh_remap = if variant_idx.is_some() || spec.material_overrides.is_some() {
                    match get_or_clone_scene_meshes(
                        scene,
                        cached,
                        variant_idx,
                        spec.material_overrides.as_ref(),
                        &mut clone_budget,
                        &mut cloned_verts_budget,
                    ) {
                        Ok(rm) => Some(rm),
                        Err(msg) => {
                            report.diagnostics.push(AssetResolveDiagnostic {
                                code: "ASSET_LIMIT_EXCEEDED".to_string(),
                                id: spec.id,
                                node_name,
                                message: msg,
                            });
                            continue;
                        }
                    }
                } else {
                    None
                };

                hide_descendants(&mut scene.nodes, node_idx, &mut hidden_nodes);
                scene.nodes[node_idx].asset = None;
                scene.nodes[node_idx].instance_matrices.clear();
                scene.nodes[node_idx].instance_colors.clear();
                spliced_nodes_budget = spliced_nodes_budget.saturating_sub(added_nodes);
                cumulative_tris = cumulative_tris.saturating_add(cached.triangles);

                let attach_parent = if let Some((t_opt, s_opt)) = fit_tx {
                    scene.nodes[node_idx].mesh = None;
                    let wrap_idx = scene.nodes.len();
                    scene.nodes.push(SceneNode {
                        name: format!("{}__fit", node_name),
                        parent: Some(node_idx),
                        translation: t_opt
                            .map(|t| [t[0] as f32, t[1] as f32, t[2] as f32])
                            .unwrap_or([0.0, 0.0, 0.0]),
                        scale: s_opt
                            .map(|s| [s[0] as f32, s[1] as f32, s[2] as f32])
                            .unwrap_or([1.0, 1.0, 1.0]),
                        ..Default::default()
                    });
                    wrap_idx
                } else {
                    node_idx
                };

                if let Some(base_mi) = cached.single_mesh_idx {
                    let final_mi = mesh_remap
                        .as_ref()
                        .and_then(|m| m.get(&base_mi).copied())
                        .unwrap_or(base_mi);
                    scene.nodes[attach_parent].mesh = Some(final_mi);
                } else {
                    if attach_parent == node_idx {
                        scene.nodes[node_idx].mesh = None;
                    }
                    let node_base = scene.nodes.len();
                    for mut n in cached.subtree_nodes.clone() {
                        if let Some(mi) = n.mesh {
                            if let Some(&rm) = mesh_remap.as_ref().and_then(|m| m.get(&mi)) {
                                n.mesh = Some(rm);
                            }
                        }
                        n.parent = match n.parent {
                            None => Some(attach_parent),
                            Some(p) => Some(node_base + p),
                        };
                        scene.nodes.push(n);
                    }
                }

                report.resolved.push(AssetResolutionRecord {
                    id: spec.id,
                    node_name,
                    bytes: cached.bytes,
                    triangles: cached.triangles,
                    deduped,
                    provenance: spec.provenance,
                    license: spec.license,
                    variant: applied_variant,
                });
            }
        }
    }

    report
}

// ---------------------------------------------------------------------------
// Lossless binary GLB multi-node asset splicing (Phase G7 + fit/anchor/variants)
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
        json_bytes.push(b' ');
    }
    let has_bin = !bin.is_empty();
    let mut bin_padded = if has_bin { bin.to_vec() } else { Vec::new() };
    while bin_padded.len() % 4 != 0 {
        bin_padded.push(0);
    }
    let total_len = 12usize
        .checked_add(8 + json_bytes.len())
        .and_then(|v| if has_bin { v.checked_add(8 + bin_padded.len()) } else { Some(v) })
        .ok_or_else(|| "Packed GLB length overflow".to_string())?;
    let total_u32 = u32::try_from(total_len).map_err(|_| "Packed GLB exceeds 4 GiB".to_string())?;
    let mut out = Vec::with_capacity(total_len);
    out.extend_from_slice(&GLB_MAGIC.to_le_bytes());
    out.extend_from_slice(&2u32.to_le_bytes());
    out.extend_from_slice(&total_u32.to_le_bytes());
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

fn gltf_scene_root_indices(gltf: &Value) -> Vec<usize> {
    let node_len = gltf.get("nodes").and_then(Value::as_array).map(Vec::len).unwrap_or(0);
    let scene_idx =
        usize::try_from(gltf.get("scene").and_then(Value::as_u64).unwrap_or(0)).unwrap_or(0);
    gltf.get("scenes")
        .and_then(Value::as_array)
        .and_then(|s| s.get(scene_idx))
        .and_then(|s| s.get("nodes"))
        .and_then(Value::as_array)
        .map(|arr| {
            let mut seen = HashSet::new();
            arr.iter()
                .filter_map(Value::as_u64)
                .filter_map(|u| usize::try_from(u).ok())
                .filter(|&i| i < node_len && seen.insert(i))
                .collect()
        })
        .filter(|v: &Vec<usize>| !v.is_empty())
        .unwrap_or_else(|| if node_len == 0 { Vec::new() } else { vec![0] })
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

fn shift_extras_lightmap_moods(extras: &mut Value, tex_base: usize) -> Result<(), String> {
    let Some(obj) = extras.as_object_mut() else {
        return Ok(());
    };
    let shift_mood_map = |v: &mut Value| -> Result<(), String> {
        if let Some(m) = v.as_object_mut() {
            for (k, entry) in m.iter_mut() {
                if !is_forbidden_key(k) {
                    if let Some(eo) = entry.as_object_mut() {
                        shift_u64_field(eo, "index", tex_base)?;
                    }
                }
            }
        }
        Ok(())
    };
    if let Some(lm) = obj.get_mut("lightMapMoods") {
        shift_mood_map(lm)?;
    }
    if let Some(le) = obj.get_mut("lightMapElectric").and_then(Value::as_object_mut) {
        shift_u64_field(le, "index", tex_base)?;
    }
    for ns in ["xr", "threeLive"] {
        if let Some(sub) = obj.get_mut(ns) {
            if let Some(lm) = sub.get_mut("lightMapMoods") {
                shift_mood_map(lm)?;
            }
            if let Some(le) = sub.get_mut("lightMapElectric").and_then(Value::as_object_mut) {
                shift_u64_field(le, "index", tex_base)?;
            }
        }
    }
    Ok(())
}

fn shift_material_textures(val: &mut Value, tex_base: usize) -> Result<(), String> {
    fn inner(
        val: &mut Value,
        tex_base: usize,
        depth: usize,
        force_tex_info: bool,
    ) -> Result<(), String> {
        if depth > MAX_GRAPH_DEPTH {
            return Err("Material JSON exceeds maximum nesting depth".to_string());
        }
        match val {
            Value::Object(map) => {
                let is_tex_info = map.get("index").and_then(Value::as_u64).is_some()
                    && (force_tex_info || map.keys().all(|k| is_tex_info_key(k)));
                if is_tex_info {
                    shift_u64_field(map, "index", tex_base)?;
                }
                for (k, v) in map.iter_mut() {
                    if k == "extras" {
                        shift_extras_lightmap_moods(v, tex_base)?;
                    } else {
                        inner(v, tex_base, depth + 1, is_explicit_tex_info_key(k))?;
                    }
                }
            }
            Value::Array(arr) => {
                for v in arr.iter_mut() {
                    inner(v, tex_base, depth + 1, false)?;
                }
            }
            _ => {}
        }
        Ok(())
    }
    inner(val, tex_base, 0, false)
}

struct CachedGlbAssetOk {
    template_nodes: Vec<Value>,
    template_skins: Vec<Value>,
    root_local_indices: Vec<usize>,
    bounds: Option<Aabb>,
    bytes: usize,
    triangles: usize,
    variant_index_by_name: HashMap<String, usize>,
    prim_variant_maps: HashMap<usize, Vec<Option<Vec<PrimVariantMapping>>>>,
    instance_mesh_cache: HashMap<String, HashMap<usize, usize>>,
}

enum CachedGlbAsset {
    Ok(CachedGlbAssetOk),
    Err { code: String, message: String },
}

fn merge_asset_resources_into_base(
    base_obj: &mut Map<String, Value>,
    base_bin: &mut Vec<u8>,
    asset_gltf: &Value,
    asset_bin: &[u8],
    bytes_len: usize,
    triangles: usize,
) -> Result<CachedGlbAsset, String> {
    let root_local_indices = gltf_scene_root_indices(asset_gltf);
    // Compute asset bounds in asset-root space BEFORE remapping any indices/offsets.
    let bounds = compute_gltf_subtree_bounds(asset_gltf, asset_bin, &root_local_indices, true);

    // Compute alignment padding without mutating `base_bin` until all checks succeed.
    let bin_pad = (4 - (base_bin.len() % 4)) % 4;
    let bin_offset =
        base_bin.len().checked_add(bin_pad).ok_or_else(|| "BIN offset overflow".to_string())?;

    // Prepare meshopt fallback dummy buffers (buffers[1..]) without mutating base yet.
    let existing_buf_len =
        base_obj.get("buffers").and_then(Value::as_array).map(Vec::len).unwrap_or(0);
    let mut next_buf_idx = existing_buf_len.max(1);
    let mut buf_remap: HashMap<u64, usize> = HashMap::new();
    let mut new_fallback_bufs: Vec<Value> = Vec::new();
    if let Some(bufs) = asset_gltf.get("buffers").and_then(Value::as_array) {
        for (bi, b) in bufs.iter().enumerate().skip(1) {
            if is_meshopt_fallback_buffer(b) {
                buf_remap.insert(bi as u64, next_buf_idx);
                next_buf_idx += 1;
                new_fallback_bufs.push(b.clone());
            }
        }
    }

    let bv_base = base_obj.get("bufferViews").and_then(Value::as_array).map(Vec::len).unwrap_or(0);
    let mut new_bvs = Vec::new();
    if let Some(bvs) = asset_gltf.get("bufferViews").and_then(Value::as_array) {
        for bv in bvs {
            let mut bv_c = bv.clone();
            if let Some(obj) = bv_c.as_object_mut() {
                let has_meshopt =
                    obj.get("extensions").and_then(Value::as_object).is_some_and(|e| {
                        e.get("EXT_meshopt_compression").is_some_and(Value::is_object)
                            || e.get("KHR_meshopt_compression").is_some_and(Value::is_object)
                    });
                if has_meshopt {
                    let cur_bi = obj.get("buffer").and_then(Value::as_u64).unwrap_or(0);
                    if let Some(&mapped_bi) = buf_remap.get(&cur_bi) {
                        obj.insert("buffer".to_string(), json!(mapped_bi));
                    } else {
                        // Dual-mode meshopt bufferView pointing at real BIN buffer[0]: shift byteOffset too.
                        obj.insert("buffer".to_string(), json!(0));
                        let cur_off = obj.get("byteOffset").and_then(Value::as_u64).unwrap_or(0);
                        let shifted = checked_shift(cur_off, bin_offset, "bufferView.byteOffset")?;
                        obj.insert("byteOffset".to_string(), json!(shifted));
                    }
                    if let Some(exts) = obj.get_mut("extensions").and_then(Value::as_object_mut) {
                        for ext_name in ["EXT_meshopt_compression", "KHR_meshopt_compression"] {
                            if let Some(m_obj) =
                                exts.get_mut(ext_name).and_then(Value::as_object_mut)
                            {
                                m_obj.insert("buffer".to_string(), json!(0));
                                let m_off =
                                    m_obj.get("byteOffset").and_then(Value::as_u64).unwrap_or(0);
                                let m_shifted = checked_shift(m_off, bin_offset, ext_name)?;
                                m_obj.insert("byteOffset".to_string(), json!(m_shifted));
                            }
                        }
                    }
                } else {
                    obj.insert("buffer".to_string(), json!(0));
                    let cur_off = obj.get("byteOffset").and_then(Value::as_u64).unwrap_or(0);
                    let shifted = checked_shift(cur_off, bin_offset, "bufferView.byteOffset")?;
                    obj.insert("byteOffset".to_string(), json!(shifted));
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
                    for ext_name in ["EXT_texture_webp", "KHR_texture_basisu", "EXT_texture_avif"] {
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

    // Prepare KHR_materials_variants root merge (deduped by name) without mutating base yet.
    let mesh_base = base_obj.get("meshes").and_then(Value::as_array).map(Vec::len).unwrap_or(0);
    let (variant_index_by_name, prim_variant_maps) =
        extract_variant_metadata(asset_gltf, mat_base, mesh_base);
    let mut variant_local_to_base: HashMap<usize, usize> = HashMap::new();
    let mut new_variant_entries: Vec<Value> = Vec::new();
    if let Some(src_vars) = asset_gltf
        .get("extensions")
        .and_then(|e| e.get("KHR_materials_variants"))
        .and_then(|k| k.get("variants"))
        .and_then(Value::as_array)
    {
        let mut base_name_to_idx: HashMap<String, usize> = HashMap::new();
        let mut next_idx = 0usize;
        if let Some(existing) = base_obj
            .get("extensions")
            .and_then(|e| e.get("KHR_materials_variants"))
            .and_then(|k| k.get("variants"))
            .and_then(Value::as_array)
        {
            next_idx = existing.len();
            for (i, v) in existing.iter().enumerate() {
                if let Some(nm) = norm_variant_name(v) {
                    base_name_to_idx.entry(nm).or_insert(i);
                }
            }
        }
        for (i, v) in src_vars.iter().enumerate() {
            if let Some(nm) = norm_variant_name(v) {
                let bi = *base_name_to_idx.entry(nm.clone()).or_insert_with(|| {
                    let idx = next_idx;
                    next_idx += 1;
                    new_variant_entries.push(json!({ "name": nm }));
                    idx
                });
                variant_local_to_base.insert(i, bi);
            }
        }
    }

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
                        let mut drop_prim_exts = false;
                        if let Some(exts) =
                            p_obj.get_mut("extensions").and_then(Value::as_object_mut)
                        {
                            if let Some(draco) = exts
                                .get_mut("KHR_draco_mesh_compression")
                                .and_then(Value::as_object_mut)
                            {
                                shift_u64_field(draco, "bufferView", bv_base)?;
                            }
                            let mut drop_mv = false;
                            if let Some(mappings) = exts
                                .get_mut("KHR_materials_variants")
                                .and_then(|k| k.get_mut("mappings"))
                                .and_then(Value::as_array_mut)
                            {
                                let mut kept = Vec::with_capacity(mappings.len());
                                for mut mp in mappings.drain(..) {
                                    if let Some(mp_obj) = mp.as_object_mut() {
                                        if mp_obj.get("material").and_then(Value::as_u64).is_none()
                                        {
                                            continue;
                                        }
                                        shift_u64_field(mp_obj, "material", mat_base)?;
                                        if let Some(vs) =
                                            mp_obj.get_mut("variants").and_then(Value::as_array_mut)
                                        {
                                            let mut seen_bi = HashSet::new();
                                            let remapped: Vec<Value> = vs
                                                .iter()
                                                .filter_map(|v| {
                                                    let vi = usize::try_from(v.as_u64()?).ok()?;
                                                    let &bi = variant_local_to_base.get(&vi)?;
                                                    seen_bi.insert(bi).then(|| json!(bi))
                                                })
                                                .collect();
                                            if !remapped.is_empty() {
                                                *vs = remapped;
                                                kept.push(mp);
                                            }
                                        }
                                    }
                                }
                                *mappings = kept;
                                drop_mv = mappings.is_empty();
                            }
                            if drop_mv {
                                exts.remove("KHR_materials_variants");
                            }
                            drop_prim_exts = exts.is_empty();
                        }
                        if drop_prim_exts {
                            p_obj.remove("extensions");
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

    let used_lightmap_exts: Vec<&str> = ["MOZ_lightmap", "EXT_lightmap"]
        .into_iter()
        .filter(|ext_name| {
            new_mats.iter().any(|m| {
                m.get("extensions")
                    .and_then(Value::as_object)
                    .and_then(|e| e.get(*ext_name))
                    .is_some_and(Value::is_object)
            })
        })
        .collect();

    // Pre-validate every target table shape BEFORE mutating `base_obj` or `base_bin` (atomic commit).
    for (key, needed) in [
        ("buffers", !new_fallback_bufs.is_empty()),
        ("bufferViews", !new_bvs.is_empty()),
        ("accessors", !new_accs.is_empty()),
        ("samplers", !new_samps.is_empty()),
        ("images", !new_imgs.is_empty()),
        ("textures", !new_texs.is_empty()),
        ("materials", !new_mats.is_empty()),
        ("meshes", !new_meshes.is_empty()),
        ("cameras", !new_cams.is_empty()),
        (
            "extensionsUsed",
            !used_lightmap_exts.is_empty()
                || asset_gltf.get("extensionsUsed").and_then(Value::as_array).is_some(),
        ),
        (
            "extensionsRequired",
            asset_gltf.get("extensionsRequired").and_then(Value::as_array).is_some(),
        ),
    ] {
        if needed && base_obj.get(key).is_some_and(|v| !v.is_array()) {
            return Err(format!("Malformed GLB: expected array for {:?}", key));
        }
    }
    if !new_lights.is_empty() || !new_variant_entries.is_empty() {
        if let Some(ev) = base_obj.get("extensions") {
            let e_obj = ev
                .as_object()
                .ok_or_else(|| "Malformed GLB: expected object for \"extensions\"".to_string())?;
            if !new_lights.is_empty() {
                if let Some(lv) = e_obj.get("KHR_lights_punctual") {
                    let lo = lv.as_object().ok_or_else(|| {
                        "Malformed GLB: expected object for KHR_lights_punctual".to_string()
                    })?;
                    if lo.get("lights").is_some_and(|v| !v.is_array()) {
                        return Err("Malformed GLB: expected array for \"lights\"".to_string());
                    }
                }
            }
            if !new_variant_entries.is_empty() {
                if let Some(vv) = e_obj.get("KHR_materials_variants") {
                    let vo = vv.as_object().ok_or_else(|| {
                        "Malformed GLB: expected object for KHR_materials_variants".to_string()
                    })?;
                    if vo.get("variants").is_some_and(|v| !v.is_array()) {
                        return Err("Malformed GLB: expected array for \"variants\"".to_string());
                    }
                }
            }
        }
    }

    // All fallible remapping & shape checks succeeded; commit into `base_obj` and `base_bin`.
    base_bin.resize(bin_offset, 0);
    base_bin.extend_from_slice(asset_bin);
    if !new_fallback_bufs.is_empty() {
        let bufs = ensure_array_mut(base_obj, "buffers")?;
        if bufs.is_empty() {
            bufs.push(json!({ "byteLength": base_bin.len() }));
        }
        bufs.extend(new_fallback_bufs);
    }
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
    if !new_variant_entries.is_empty() {
        let exts = base_obj
            .entry("extensions".to_string())
            .or_insert_with(|| Value::Object(Map::new()))
            .as_object_mut()
            .ok_or_else(|| "Malformed GLB: expected object for \"extensions\"".to_string())?;
        let khr = exts
            .entry("KHR_materials_variants".to_string())
            .or_insert_with(|| json!({ "variants": [] }))
            .as_object_mut()
            .ok_or_else(|| {
                "Malformed GLB: expected object for KHR_materials_variants".to_string()
            })?;
        ensure_array_mut(khr, "variants")?.extend(new_variant_entries);
    }

    for ext_key in ["extensionsUsed", "extensionsRequired"] {
        if let Some(exts) = asset_gltf.get(ext_key).and_then(Value::as_array) {
            let dst = ensure_array_mut(base_obj, ext_key)?;
            for e in exts {
                if e.is_string() && !dst.contains(e) {
                    dst.push(e.clone());
                }
            }
        }
    }
    if !used_lightmap_exts.is_empty() {
        let dst = ensure_array_mut(base_obj, "extensionsUsed")?;
        for ext_name in used_lightmap_exts {
            let tag = Value::String(ext_name.to_string());
            if !dst.contains(&tag) {
                dst.push(tag);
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
                    if !is_forbidden_key(k) {
                        e_map.entry(k.clone()).or_insert_with(|| v.clone());
                    }
                }
            }
        }
    }

    Ok(CachedGlbAsset::Ok(CachedGlbAssetOk {
        template_nodes,
        template_skins,
        root_local_indices,
        bounds,
        bytes: bytes_len,
        triangles,
        variant_index_by_name,
        prim_variant_maps,
        instance_mesh_cache: HashMap::new(),
    }))
}

fn get_or_clone_gltf_meshes(
    base_obj: &mut Map<String, Value>,
    tpl: &mut CachedGlbAssetOk,
    variant_idx: Option<usize>,
    overrides: Option<&BTreeMap<String, AssetMaterialOverride>>,
    clone_budget: &mut usize,
) -> Result<HashMap<usize, usize>, (&'static str, String)> {
    let key = canonical_override_key(variant_idx, overrides);
    if let Some(hit) = tpl.instance_mesh_cache.get(&key) {
        return Ok(hit.clone());
    }
    let wild = overrides.and_then(|m| m.get("*"));
    let mut seen_meshes: Vec<usize> = Vec::new();
    let mut seen_set: HashSet<usize> = HashSet::new();
    for n in &tpl.template_nodes {
        if let Some(mi) =
            n.get("mesh").and_then(Value::as_u64).and_then(|u| usize::try_from(u).ok())
        {
            if seen_set.insert(mi) {
                seen_meshes.push(mi);
            }
        }
    }

    let orig_mats_slice: &[Value] =
        base_obj.get("materials").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]);
    let base_mat_len = orig_mats_slice.len();
    let mut staged_mats: Vec<Value> = Vec::new();
    let mut mat_clone_cache: HashMap<String, usize> = HashMap::new();
    let mut need_emissive_strength = false;

    let override_mat_idx = |orig_mi: Option<usize>,
                            staged_mats: &mut Vec<Value>,
                            mat_clone_cache: &mut HashMap<String, usize>,
                            need_emissive_strength: &mut bool|
     -> Option<usize> {
        let Some(ov_map) = overrides else {
            return orig_mi;
        };
        let orig_mat = orig_mi.and_then(|mi| orig_mats_slice.get(mi));
        let mat_name = orig_mat.and_then(|m| m.get("name")).and_then(Value::as_str).unwrap_or("");
        let named = if mat_name.is_empty() {
            None
        } else {
            ov_map.get(mat_name).or_else(|| ov_map.get(mat_name.trim()))
        };
        let Some(merged) = merge_overrides(wild, named) else {
            return orig_mi;
        };
        let mk = format!("{:?}:{}", orig_mi, serde_json::to_string(&merged).unwrap_or_default());
        let cloned_mi = *mat_clone_cache.entry(mk).or_insert_with(|| {
            let mut cloned_mat = orig_mat.cloned().unwrap_or_else(|| {
                json!({
                    "pbrMetallicRoughness": {
                        "baseColorFactor": [1.0, 1.0, 1.0, 1.0],
                        "metallicFactor": 1.0,
                        "roughnessFactor": 1.0
                    }
                })
            });
            if let Some(m_obj) = cloned_mat.as_object_mut() {
                apply_override_to_gltf_material(m_obj, &merged, need_emissive_strength);
            }
            let idx = base_mat_len + staged_mats.len();
            staged_mats.push(cloned_mat);
            idx
        });
        Some(cloned_mi)
    };

    let mut prepared: Vec<(usize, Value)> = Vec::new();
    let orig_meshes_slice: &[Value] =
        base_obj.get("meshes").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]);

    for base_mi in seen_meshes {
        let Some(src_mesh) = orig_meshes_slice.get(base_mi) else {
            continue;
        };
        let Some(src_prims) = src_mesh.get("primitives").and_then(Value::as_array) else {
            continue;
        };
        let p_maps = tpl.prim_variant_maps.get(&base_mi);
        let mut mesh_changed = false;
        let mut new_prims = Vec::with_capacity(src_prims.len());

        for (pi, src_prim) in src_prims.iter().enumerate() {
            let mut mat_idx = src_prim
                .get("material")
                .and_then(Value::as_u64)
                .and_then(|u| usize::try_from(u).ok());
            let mut prim_changed = false;
            let mut strip_variants = false;

            if let Some(vi) = variant_idx {
                if src_prim
                    .get("extensions")
                    .and_then(|e| e.get("KHR_materials_variants"))
                    .is_some()
                {
                    strip_variants = true;
                    prim_changed = true;
                }
                if let Some(Some(mappings)) = p_maps.and_then(|v| v.get(pi)) {
                    if let Some(mp) = mappings.iter().find(|m| m.variants.contains(&vi)) {
                        mat_idx = Some(mp.material);
                        prim_changed = true;
                        strip_variants = true;
                    }
                }
            }

            let next_mat = override_mat_idx(
                mat_idx,
                &mut staged_mats,
                &mut mat_clone_cache,
                &mut need_emissive_strength,
            );
            if next_mat != mat_idx {
                mat_idx = next_mat;
                prim_changed = true;
            }

            // When materialOverrides is applied without baking a variant, remap variant mappings too.
            let mut remapped_var_mats: Option<Vec<Option<usize>>> = None;
            if !strip_variants && overrides.is_some() {
                if let Some(mps) = src_prim
                    .get("extensions")
                    .and_then(|e| e.get("KHR_materials_variants"))
                    .and_then(|k| k.get("mappings"))
                    .and_then(Value::as_array)
                {
                    let mut mapped = Vec::with_capacity(mps.len());
                    let mut any_var_changed = false;
                    for mp in mps {
                        let orig_vm = mp
                            .get("material")
                            .and_then(Value::as_u64)
                            .and_then(|u| usize::try_from(u).ok());
                        let next_vm = if orig_vm.is_some() {
                            override_mat_idx(
                                orig_vm,
                                &mut staged_mats,
                                &mut mat_clone_cache,
                                &mut need_emissive_strength,
                            )
                        } else {
                            None
                        };
                        if next_vm != orig_vm {
                            any_var_changed = true;
                        }
                        mapped.push(next_vm);
                    }
                    if any_var_changed {
                        remapped_var_mats = Some(mapped);
                        prim_changed = true;
                    }
                }
            }

            if prim_changed {
                mesh_changed = true;
                let mut cp = src_prim.clone();
                if let Some(p_obj) = cp.as_object_mut() {
                    if let Some(mi) = mat_idx {
                        p_obj.insert("material".to_string(), json!(mi));
                    }
                    if strip_variants {
                        let mut drop_exts = false;
                        if let Some(e_obj) =
                            p_obj.get_mut("extensions").and_then(Value::as_object_mut)
                        {
                            e_obj.remove("KHR_materials_variants");
                            drop_exts = e_obj.is_empty();
                        }
                        if drop_exts {
                            p_obj.remove("extensions");
                        }
                    } else if let Some(mapped) = remapped_var_mats {
                        if let Some(mps) = p_obj
                            .get_mut("extensions")
                            .and_then(|e| e.get_mut("KHR_materials_variants"))
                            .and_then(|k| k.get_mut("mappings"))
                            .and_then(Value::as_array_mut)
                        {
                            for (mp, nm) in mps.iter_mut().zip(mapped) {
                                if let (Some(mp_obj), Some(mi)) = (mp.as_object_mut(), nm) {
                                    mp_obj.insert("material".to_string(), json!(mi));
                                }
                            }
                        }
                    }
                }
                new_prims.push(cp);
            } else {
                new_prims.push(src_prim.clone());
            }
        }

        if mesh_changed {
            if prepared.len() >= *clone_budget {
                return Err((
                    "ASSET_LIMIT_EXCEEDED",
                    format!("Exceeded max cloned override/variant meshes ({}).", MAX_CLONED_MESHES),
                ));
            }
            let mut cm = src_mesh.clone();
            if let Some(m_obj) = cm.as_object_mut() {
                m_obj.insert("primitives".to_string(), Value::Array(new_prims));
            }
            prepared.push((base_mi, cm));
        }
    }

    // Commit staged materials and meshes atomically after budget check succeeds.
    if !staged_mats.is_empty() {
        ensure_array_mut(base_obj, "materials")
            .map_err(|e| ("ASSET_SPLICE_FAILED", e))?
            .extend(staged_mats);
    }
    let mut mesh_remap: HashMap<usize, usize> = HashMap::new();
    let cloned_count = prepared.len();
    if cloned_count > 0 {
        let meshes =
            ensure_array_mut(base_obj, "meshes").map_err(|e| ("ASSET_SPLICE_FAILED", e))?;
        for (base_mi, cm) in prepared {
            let new_idx = meshes.len();
            meshes.push(cm);
            mesh_remap.insert(base_mi, new_idx);
        }
    }
    *clone_budget = clone_budget.saturating_sub(cloned_count);

    if need_emissive_strength {
        let used =
            ensure_array_mut(base_obj, "extensionsUsed").map_err(|e| ("ASSET_SPLICE_FAILED", e))?;
        let tag = json!("KHR_materials_emissive_strength");
        if !used.contains(&tag) {
            used.push(tag);
        }
    }

    tpl.instance_mesh_cache.insert(key, mesh_remap.clone());
    Ok(mesh_remap)
}

/// Losslessly resolves `node.extras.asset` placeholders directly on binary GLB bytes
/// from `<asset_dir>/<id>.glb` (or `catalog.json` `file`), preserving full multi-node
/// hierarchies, materials, textures, cameras, skins, lights, `extras`, and `asset.extras`
/// while deduplicating repeated asset IDs and applying `fit`/`anchor`/`variant`/`materialOverrides`.
pub fn resolve_assets_in_glb_from_dir(
    glb_bytes: &[u8],
    asset_dir: &Path,
    limits: &AssetResolverLimits,
) -> Result<(Vec<u8>, AssetResolveReport), String> {
    let (mut base_gltf, mut base_bin) = parse_glb_chunks(glb_bytes)?;
    let max_total = limits.max_total_bytes.max(1024);
    let max_bytes = limits.max_asset_bytes.max(1024).min(max_total);
    let max_tris = limits.max_triangles.max(1);
    let max_refs = limits.max_asset_refs;

    let mut placeholders: Vec<(usize, String, AssetPlaceholderSpec)> = base_gltf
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
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string)
                        .unwrap_or_else(|| format!("node_{}", i));
                    Some((i, name, spec))
                })
                .collect()
        })
        .unwrap_or_default();

    if placeholders.is_empty() {
        return Ok((glb_bytes.to_vec(), AssetResolveReport::default()));
    }

    // Preserve self-contained base `buffers[0]` data URI instead of clobbering it with asset bytes.
    decode_buffer0_data_uri(&mut base_gltf, &mut base_bin, max_total)
        .map_err(|e| format!("Base GLB buffer[0]: {}", e))?;

    // Order outer placeholder ancestors before nested children, and precompute original local bounds.
    let mut parent_of: HashMap<usize, usize> = HashMap::new();
    if let Some(nodes) = base_gltf.get("nodes").and_then(Value::as_array) {
        for (pi, n) in nodes.iter().enumerate() {
            if let Some(chs) = n.get("children").and_then(Value::as_array) {
                for ch in chs {
                    if let Some(ci) = ch.as_u64().and_then(|u| usize::try_from(u).ok()) {
                        parent_of.entry(ci).or_insert(pi);
                    }
                }
            }
        }
    }
    let ph_set: HashSet<usize> = placeholders.iter().map(|(i, _, _)| *i).collect();
    let ph_depth = |ni: usize| -> usize {
        let mut d = 0usize;
        let mut cur = parent_of.get(&ni).copied();
        let mut seen = HashSet::from([ni]);
        while let Some(p) = cur {
            if !seen.insert(p) || seen.len() > MAX_GRAPH_DEPTH + 1 {
                break;
            }
            if ph_set.contains(&p) {
                d += 1;
            }
            cur = parent_of.get(&p).copied();
        }
        d
    };
    placeholders.sort_by_key(|(i, _, _)| (ph_depth(*i), *i));

    let orig_bounds: HashMap<usize, Option<Aabb>> = placeholders
        .iter()
        .map(|(i, _, _)| (*i, compute_gltf_subtree_bounds(&base_gltf, &base_bin, &[*i], false)))
        .collect();

    let base_obj = base_gltf
        .as_object_mut()
        .ok_or_else(|| "Base GLB JSON root is not an object".to_string())?;

    let canon_root_res = fs::canonicalize(asset_dir);
    let catalog = match &canon_root_res {
        Ok(root) => load_catalog_manifest(root).1,
        Err(_) => HashMap::new(),
    };

    let mut pinned_nodes: HashSet<usize> = HashSet::new();
    if let Some(scenes) = base_obj.get("scenes").and_then(Value::as_array) {
        for sc in scenes {
            if let Some(sn) = sc.get("nodes").and_then(Value::as_array) {
                for r in sn {
                    if let Some(ri) = r.as_u64().and_then(|u| usize::try_from(u).ok()) {
                        pinned_nodes.insert(ri);
                    }
                }
            }
        }
    }
    if let Some(skins) = base_obj.get("skins").and_then(Value::as_array) {
        for sk in skins {
            if let Some(si) =
                sk.get("skeleton").and_then(Value::as_u64).and_then(|u| usize::try_from(u).ok())
            {
                pinned_nodes.insert(si);
            }
            if let Some(js) = sk.get("joints").and_then(Value::as_array) {
                for j in js {
                    if let Some(ji) = j.as_u64().and_then(|u| usize::try_from(u).ok()) {
                        pinned_nodes.insert(ji);
                    }
                }
            }
        }
    }

    if let Some(nodes) = base_obj.get("nodes").and_then(Value::as_array) {
        for n in nodes {
            if let Some(ids) = n
                .get("extensions")
                .and_then(|e| e.get("MSFT_lod"))
                .and_then(|l| l.get("ids"))
                .and_then(Value::as_array)
            {
                for li in ids {
                    if let Some(idx) = li.as_u64().and_then(|u| usize::try_from(u).ok()) {
                        pinned_nodes.insert(idx);
                    }
                }
            }
        }
    }

    let mut report = AssetResolveReport::default();
    let mut cache: HashMap<String, CachedGlbAsset> = HashMap::new();
    let mut cleared_nodes: HashSet<usize> = HashSet::new();
    let mut seen_refs = 0usize;
    let mut cumulative_bytes = base_bin.len();
    let mut cumulative_tris = 0usize;
    let max_total_tris = max_tris.saturating_mul(16);
    let mut clone_budget = MAX_CLONED_MESHES;
    let mut spliced_nodes_budget = MAX_TOTAL_SPLICED_NODES;

    for (ph_idx, node_name, spec) in placeholders {
        if cleared_nodes.contains(&ph_idx) {
            continue;
        }
        if seen_refs >= max_refs {
            report.diagnostics.push(AssetResolveDiagnostic {
                code: "ASSET_LIMIT_EXCEEDED".to_string(),
                id: spec.id,
                node_name,
                message: format!("Exceeded max_asset_refs ({}).", max_refs),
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

        let cache_key = match &canon_root_res {
            Ok(root) => {
                let rel = resolve_asset_rel_path(&spec.id, &catalog);
                fs::canonicalize(root.join(&rel))
                    .ok()
                    .filter(|p| p.starts_with(root))
                    .map(|p| p.to_string_lossy().into_owned())
                    .unwrap_or(rel)
            }
            Err(_) => resolve_asset_rel_path(&spec.id, &catalog),
        };
        let deduped = cache.contains_key(&cache_key);
        if !deduped {
            let entry = match &canon_root_res {
                Err(_) => CachedGlbAsset::Err {
                    code: "ASSET_MISSING".to_string(),
                    message: "Configured asset directory is unavailable.".to_string(),
                },
                Ok(canon_root) => {
                    let rem_total = max_total.saturating_sub(cumulative_bytes);
                    match read_approved_asset_bytes(canon_root, &spec.id, &catalog, max_bytes) {
                        Err((code, message)) => CachedGlbAsset::Err { code, message },
                        Ok(bytes) if bytes.len() > rem_total => CachedGlbAsset::Err {
                            code: "ASSET_LIMIT_EXCEEDED".to_string(),
                            message: format!(
                                "Asset \"{}\" exceeds cumulative max_total_bytes ({} B).",
                                spec.id, max_total
                            ),
                        },
                        Ok(bytes) => match parse_glb_chunks(&bytes).and_then(|(mut g, mut b)| {
                            decode_buffer0_data_uri(&mut g, &mut b, max_bytes)?;
                            Ok((g, b))
                        }) {
                            Err(e) => CachedGlbAsset::Err {
                                code: "ASSET_INVALID_GLB".to_string(),
                                message: format!("Failed to parse GLB for \"{}\": {}", spec.id, e),
                            },
                            Ok((asset_gltf, asset_bin)) => {
                                if let Err(e) =
                                    validate_asset_gltf_safety(&asset_gltf, asset_bin.len())
                                {
                                    CachedGlbAsset::Err {
                                        code: "ASSET_INVALID_GLB".to_string(),
                                        message: format!("Asset \"{}\": {}", spec.id, e),
                                    }
                                } else {
                                    let triangles = count_gltf_triangles(&asset_gltf);
                                    let node_cnt = asset_gltf
                                        .get("nodes")
                                        .and_then(Value::as_array)
                                        .map(Vec::len)
                                        .unwrap_or(0);
                                    let pad = (4 - (base_bin.len() % 4)) % 4;
                                    if triangles > max_tris {
                                        CachedGlbAsset::Err {
                                            code: "ASSET_LIMIT_EXCEEDED".to_string(),
                                            message: format!(
                                                "Asset \"{}\" ({} tris) exceeds max_triangles ({}).",
                                                spec.id, triangles, max_tris
                                            ),
                                        }
                                    } else if cumulative_tris.saturating_add(triangles)
                                        > max_total_tris
                                    {
                                        CachedGlbAsset::Err {
                                            code: "ASSET_LIMIT_EXCEEDED".to_string(),
                                            message: format!(
                                                "Asset \"{}\" exceeds cumulative max_total_triangles ({}).",
                                                spec.id, max_total_tris
                                            ),
                                        }
                                    } else if node_cnt == 0 {
                                        CachedGlbAsset::Err {
                                            code: "ASSET_INVALID_GLB".to_string(),
                                            message: format!(
                                                "Asset \"{}\" contains no nodes.",
                                                spec.id
                                            ),
                                        }
                                    } else if node_cnt > spliced_nodes_budget {
                                        CachedGlbAsset::Err {
                                            code: "ASSET_LIMIT_EXCEEDED".to_string(),
                                            message: format!(
                                                "Exceeded max cumulative spliced nodes ({}).",
                                                MAX_TOTAL_SPLICED_NODES
                                            ),
                                        }
                                    } else if base_bin
                                        .len()
                                        .saturating_add(pad)
                                        .saturating_add(asset_bin.len())
                                        > max_total
                                    {
                                        CachedGlbAsset::Err {
                                            code: "ASSET_LIMIT_EXCEEDED".to_string(),
                                            message: format!(
                                                "Asset \"{}\" exceeds cumulative max_total_bytes ({} B).",
                                                spec.id, max_total
                                            ),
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
                                            Ok(ok_entry) => {
                                                cumulative_bytes =
                                                    cumulative_bytes.saturating_add(bytes.len());
                                                ok_entry
                                            }
                                            Err(err) => CachedGlbAsset::Err {
                                                code: "ASSET_INVALID_GLB".to_string(),
                                                message: format!(
                                                    "Failed to remap \"{}\": {}",
                                                    spec.id, err
                                                ),
                                            },
                                        }
                                    }
                                }
                            }
                        },
                    }
                }
            };
            cache.insert(cache_key.clone(), entry);
        }

        let Some(entry) = cache.get_mut(&cache_key) else {
            continue;
        };
        match entry {
            CachedGlbAsset::Err { code, message } => {
                report.diagnostics.push(AssetResolveDiagnostic {
                    code: code.clone(),
                    id: spec.id,
                    node_name,
                    message: message.clone(),
                });
            }
            CachedGlbAsset::Ok(tpl) => {
                let mut variant_idx = None;
                let mut applied_variant = None;
                if let Some(ref vname) = spec.variant {
                    if let Some(&vi) = tpl.variant_index_by_name.get(vname) {
                        variant_idx = Some(vi);
                        applied_variant = Some(vname.clone());
                    } else {
                        report.diagnostics.push(AssetResolveDiagnostic {
                            code: "ASSET_VARIANT_NOT_FOUND".to_string(),
                            id: spec.id.clone(),
                            node_name: node_name.clone(),
                            message: format!(
                                "Variant \"{}\" not found on asset \"{}\".",
                                vname, spec.id
                            ),
                        });
                    }
                }

                let splice_res: Result<(usize, usize, usize), (&'static str, String)> = (|| {
                    let bytes_v = tpl.bytes;
                    let tris_v = tpl.triangles;
                    if cumulative_tris.saturating_add(tris_v) > max_total_tris {
                        return Err((
                            "ASSET_LIMIT_EXCEEDED",
                            format!(
                                "Asset \"{}\" exceeds cumulative max_total_triangles ({}).",
                                spec.id, max_total_tris
                            ),
                        ));
                    }
                    let p_bounds = orig_bounds.get(&ph_idx).copied().flatten();
                    let p_scale_mag = base_obj
                        .get("nodes")
                        .and_then(Value::as_array)
                        .map(|nodes| gltf_world_scale_mag(nodes, &parent_of, ph_idx))
                        .unwrap_or([1.0, 1.0, 1.0]);
                    let fit_tx = compute_fit_transform(
                        p_bounds,
                        tpl.bounds,
                        p_scale_mag,
                        &spec.fit,
                        &spec.anchor,
                    );
                    let added_nodes = tpl.template_nodes.len() + usize::from(fit_tx.is_some());
                    if added_nodes > spliced_nodes_budget {
                        return Err((
                            "ASSET_LIMIT_EXCEEDED",
                            format!(
                                "Exceeded max cumulative spliced nodes ({}).",
                                MAX_TOTAL_SPLICED_NODES
                            ),
                        ));
                    }
                    let mesh_remap = if variant_idx.is_some() || spec.material_overrides.is_some() {
                        Some(get_or_clone_gltf_meshes(
                            base_obj,
                            tpl,
                            variant_idx,
                            spec.material_overrides.as_ref(),
                            &mut clone_budget,
                        )?)
                    } else {
                        None
                    };
                    let has_skins = !tpl.template_skins.is_empty();
                    let skin_base =
                        base_obj.get("skins").and_then(Value::as_array).map(Vec::len).unwrap_or(0);
                    let node_base =
                        base_obj.get("nodes").and_then(Value::as_array).map(Vec::len).unwrap_or(0);

                    // Stage skin & node clones before pushing so errors leave placeholder intact.
                    let mut inst_skins = Vec::new();
                    if has_skins {
                        if base_obj.get("skins").is_some_and(|v| !v.is_array()) {
                            return Err((
                                "ASSET_SPLICE_FAILED",
                                "Malformed GLB: expected array for \"skins\"".to_string(),
                            ));
                        }
                        inst_skins.reserve(tpl.template_skins.len());
                        for mut sk in tpl.template_skins.clone() {
                            if let Some(sk_obj) = sk.as_object_mut() {
                                shift_u64_field(sk_obj, "skeleton", node_base)
                                    .map_err(|e| ("ASSET_SPLICE_FAILED", e))?;
                                if let Some(joints) =
                                    sk_obj.get_mut("joints").and_then(Value::as_array_mut)
                                {
                                    for j in joints.iter_mut() {
                                        if let Some(ji) = j.as_u64() {
                                            *j = json!(checked_shift(ji, node_base, "skin.joints")
                                                .map_err(|e| ("ASSET_SPLICE_FAILED", e))?);
                                        }
                                    }
                                }
                            }
                            inst_skins.push(sk);
                        }
                    }

                    let mut inst_nodes = Vec::with_capacity(added_nodes);
                    for mut n in tpl.template_nodes.clone() {
                        if let Some(n_obj) = n.as_object_mut() {
                            if has_skins {
                                shift_u64_field(n_obj, "skin", skin_base)
                                    .map_err(|e| ("ASSET_SPLICE_FAILED", e))?;
                            } else {
                                n_obj.remove("skin");
                            }
                            if let Some(ref remap) = mesh_remap {
                                if let Some(mi) = n_obj
                                    .get("mesh")
                                    .and_then(Value::as_u64)
                                    .and_then(|u| usize::try_from(u).ok())
                                {
                                    if let Some(&new_mi) = remap.get(&mi) {
                                        n_obj.insert("mesh".to_string(), json!(new_mi));
                                    }
                                }
                            }
                            if let Some(children) =
                                n_obj.get_mut("children").and_then(Value::as_array_mut)
                            {
                                for ch in children.iter_mut() {
                                    if let Some(c_idx) = ch.as_u64() {
                                        *ch =
                                            json!(checked_shift(c_idx, node_base, "node.children")
                                                .map_err(|e| ("ASSET_SPLICE_FAILED", e))?);
                                    }
                                }
                            }
                            if let Some(lod_ids) = n_obj
                                .get_mut("extensions")
                                .and_then(|e| e.get_mut("MSFT_lod"))
                                .and_then(|l| l.get_mut("ids"))
                                .and_then(Value::as_array_mut)
                            {
                                for li in lod_ids.iter_mut() {
                                    if let Some(idx) = li.as_u64() {
                                        *li = json!(checked_shift(idx, node_base, "MSFT_lod.ids")
                                            .map_err(|e| ("ASSET_SPLICE_FAILED", e))?);
                                    }
                                }
                            }
                            // Strip embedded extras.asset so second-pass resolution cannot recurse.
                            let mut drop_extras = false;
                            if let Some(ex) = n_obj.get_mut("extras").and_then(Value::as_object_mut)
                            {
                                ex.remove("asset");
                                drop_extras = ex.is_empty();
                            }
                            if drop_extras {
                                n_obj.remove("extras");
                            }
                        }
                        inst_nodes.push(n);
                    }

                    let mut attached_roots: Vec<Value> =
                        tpl.root_local_indices.iter().map(|&r| json!(node_base + r)).collect();
                    if let Some((t_opt, s_opt)) = fit_tx {
                        let wrapper_idx = node_base + inst_nodes.len();
                        let mut wrap = Map::new();
                        wrap.insert("name".to_string(), json!(format!("{}__fit", node_name)));
                        if let Some(t) = t_opt {
                            wrap.insert("translation".to_string(), json!(t));
                        }
                        if let Some(s) = s_opt {
                            wrap.insert("scale".to_string(), json!(s));
                        }
                        wrap.insert("children".to_string(), Value::Array(attached_roots));
                        inst_nodes.push(Value::Object(wrap));
                        attached_roots = vec![json!(wrapper_idx)];
                    }

                    if !inst_skins.is_empty() {
                        ensure_array_mut(base_obj, "skins")
                            .map_err(|e| ("ASSET_SPLICE_FAILED", e))?
                            .extend(inst_skins);
                    }
                    let nodes_arr = ensure_array_mut(base_obj, "nodes")
                        .map_err(|e| ("ASSET_SPLICE_FAILED", e))?;
                    nodes_arr.extend(inst_nodes);

                    let clear_attachments = |obj: &mut Map<String, Value>, is_desc: bool| {
                        obj.remove("mesh");
                        obj.remove("skin");
                        obj.remove("weights");
                        if is_desc {
                            obj.remove("camera");
                            obj.remove("extras");
                        }
                        let mut drop_exts = false;
                        if let Some(ex) = obj.get_mut("extensions").and_then(Value::as_object_mut) {
                            ex.remove("EXT_mesh_gpu_instancing");
                            if is_desc {
                                ex.remove("KHR_lights_punctual");
                            }
                            drop_exts = ex.is_empty();
                        }
                        if drop_exts {
                            obj.remove("extensions");
                        }
                    };

                    let old_children: Vec<usize> = nodes_arr
                        .get(ph_idx)
                        .and_then(|n| n.get("children"))
                        .and_then(Value::as_array)
                        .map(|arr| {
                            arr.iter()
                                .filter_map(Value::as_u64)
                                .filter_map(|u| usize::try_from(u).ok())
                                .filter(|&i| i < node_base && i != ph_idx)
                                .collect()
                        })
                        .unwrap_or_default();

                    if let Some(ph_obj) = nodes_arr.get_mut(ph_idx).and_then(Value::as_object_mut) {
                        clear_attachments(ph_obj, false);
                        ph_obj.insert("children".to_string(), Value::Array(attached_roots));
                        let mut drop_extras = false;
                        if let Some(extras) =
                            ph_obj.get_mut("extras").and_then(Value::as_object_mut)
                        {
                            extras.remove("asset");
                            drop_extras = extras.is_empty();
                        }
                        if drop_extras {
                            ph_obj.remove("extras");
                        }
                    }

                    // Pre-index remaining parent counts to clear detached stand-in descendants in O(N).
                    if !old_children.is_empty() {
                        let mut parent_counts: HashMap<usize, usize> = HashMap::new();
                        for (ni, nd) in nodes_arr[..node_base].iter().enumerate() {
                            if cleared_nodes.contains(&ni) {
                                continue;
                            }
                            if let Some(chs) = nd.get("children").and_then(Value::as_array) {
                                for c in chs {
                                    if let Some(ci) =
                                        c.as_u64().and_then(|u| usize::try_from(u).ok())
                                    {
                                        if ci < node_base {
                                            *parent_counts.entry(ci).or_insert(0) += 1;
                                        }
                                    }
                                }
                            }
                        }
                        let mut stale_stack = old_children;
                        while let Some(desc_idx) = stale_stack.pop() {
                            if desc_idx == ph_idx
                                || cleared_nodes.contains(&desc_idx)
                                || pinned_nodes.contains(&desc_idx)
                                || parent_counts.get(&desc_idx).copied().unwrap_or(0) > 0
                            {
                                continue;
                            }
                            cleared_nodes.insert(desc_idx);
                            if let Some(d_obj) =
                                nodes_arr.get_mut(desc_idx).and_then(Value::as_object_mut)
                            {
                                if let Some(ch) =
                                    d_obj.remove("children").and_then(|v| v.as_array().cloned())
                                {
                                    for c in ch {
                                        if let Some(ci) =
                                            c.as_u64().and_then(|u| usize::try_from(u).ok())
                                        {
                                            if ci < node_base && ci != ph_idx {
                                                if let Some(cnt) = parent_counts.get_mut(&ci) {
                                                    *cnt = cnt.saturating_sub(1);
                                                }
                                                stale_stack.push(ci);
                                            }
                                        }
                                    }
                                }
                                clear_attachments(d_obj, true);
                            }
                        }
                    }

                    Ok((bytes_v, tris_v, added_nodes))
                })(
                );

                match splice_res {
                    Ok((bytes_v, tris_v, added_nodes)) => {
                        cumulative_tris = cumulative_tris.saturating_add(tris_v);
                        spliced_nodes_budget = spliced_nodes_budget.saturating_sub(added_nodes);
                        report.resolved.push(AssetResolutionRecord {
                            id: spec.id,
                            node_name,
                            bytes: bytes_v,
                            triangles: tris_v,
                            deduped,
                            provenance: spec.provenance,
                            license: spec.license,
                            variant: applied_variant,
                        });
                    }
                    Err((code, message)) => {
                        report.diagnostics.push(AssetResolveDiagnostic {
                            code: code.to_string(),
                            id: spec.id,
                            node_name,
                            message,
                        });
                    }
                }
            }
        }
    }

    if report.resolved.is_empty() {
        return Ok((glb_bytes.to_vec(), report));
    }

    if !base_bin.is_empty() {
        while base_bin.len() % 4 != 0 {
            base_bin.push(0);
        }
        if let Some(bufs) = base_obj.get_mut("buffers").and_then(Value::as_array_mut) {
            if bufs.is_empty() {
                bufs.push(json!({ "byteLength": base_bin.len() }));
            } else {
                bufs[0] = json!({ "byteLength": base_bin.len() });
            }
        } else {
            base_obj.insert("buffers".to_string(), json!([{ "byteLength": base_bin.len() }]));
        }
    }

    let out_glb = pack_glb_chunks(&base_gltf, &base_bin)?;
    Ok((out_glb, report))
}

// ---------------------------------------------------------------------------
// Read-only catalog discovery (used by MCP `three_live_list_assets`)
// ---------------------------------------------------------------------------

fn round4(v: f64) -> f64 {
    if !v.is_finite() {
        return 0.0;
    }
    let r = (v * 10_000.0).round() / 10_000.0;
    if r == -0.0 {
        0.0
    } else {
        r
    }
}

/// Reads only the GLB JSON chunk header (and BIN chunk byte length) using the opened fd's
/// metadata (`is_file()` + `len()`), avoiding reading embedded textures unless needed.
fn inspect_glb_file(path: &Path) -> Result<(u64, Value, usize), String> {
    let mut f = File::open(path).map_err(|_| "open failed".to_string())?;
    let meta = f.metadata().map_err(|_| "metadata failed".to_string())?;
    if !meta.is_file() {
        return Err("not a regular file".to_string());
    }
    let file_bytes = meta.len();
    let mut hdr = [0u8; 20];
    f.read_exact(&mut hdr).map_err(|e| format!("truncated GLB header: {}", e))?;
    let magic = u32::from_le_bytes(hdr[0..4].try_into().unwrap());
    let version = u32::from_le_bytes(hdr[4..8].try_into().unwrap());
    let total_len = u32::from_le_bytes(hdr[8..12].try_into().unwrap()) as u64;
    let json_len = u32::from_le_bytes(hdr[12..16].try_into().unwrap()) as usize;
    let json_type = u32::from_le_bytes(hdr[16..20].try_into().unwrap());
    if magic != GLB_MAGIC || version != 2 || json_type != GLB_CHUNK_JSON {
        return Err("not a valid glTF 2.0 binary".to_string());
    }
    let after_json = 20u64.saturating_add(json_len as u64);
    if total_len > file_bytes || after_json > total_len {
        return Err("GLB JSON chunk out of bounds".to_string());
    }
    if json_len > MAX_CATALOG_JSON_BYTES as usize {
        return Err(format!("GLB JSON chunk too large ({} B)", json_len));
    }
    let mut json_buf = vec![0u8; json_len];
    f.read_exact(&mut json_buf).map_err(|e| format!("truncated JSON chunk: {}", e))?;
    let s = std::str::from_utf8(&json_buf)
        .map_err(|e| format!("invalid UTF-8 JSON chunk: {}", e))?
        .trim_end_matches([' ', '\0']);
    let gltf: Value = serde_json::from_str(s).map_err(|e| format!("invalid GLB JSON: {}", e))?;

    // Peek next chunk header for BIN length so safety validation checks bufferView bounds.
    let mut bin_len = 0usize;
    if after_json.saturating_add(8) <= total_len {
        let mut ch = [0u8; 8];
        if f.read_exact(&mut ch).is_ok() {
            let clen = u32::from_le_bytes(ch[0..4].try_into().unwrap()) as u64;
            let ctype = u32::from_le_bytes(ch[4..8].try_into().unwrap());
            if ctype == GLB_CHUNK_BIN
                && after_json.saturating_add(8).saturating_add(clen) <= total_len
            {
                bin_len = usize::try_from(clen).unwrap_or(0);
            }
        }
    }
    Ok((file_bytes, gltf, bin_len))
}

#[derive(Clone)]
struct CachedInspectedGlb {
    bytes: u64,
    triangles: Option<usize>,
    mesh_count: Option<usize>,
    node_count: Option<usize>,
    bounds: Option<Aabb>,
    materials: Vec<String>,
    variants: Vec<String>,
    has_animations: bool,
    error: Option<String>,
}

fn inspect_catalog_entry(
    id: String,
    rel_file: String,
    canon_file: &Path,
    manifest_entry: Option<&CatalogManifestEntry>,
    bin_read_budget: &mut u64,
    inspected_cache: &mut HashMap<PathBuf, CachedInspectedGlb>,
) -> AssetCatalogEntryInfo {
    let parsed = if let Some(hit) = inspected_cache.get(canon_file) {
        hit.clone()
    } else {
        let rec = match inspect_glb_file(canon_file) {
            Err(e) => CachedInspectedGlb {
                bytes: fs::metadata(canon_file).map(|m| m.len()).unwrap_or(0),
                triangles: None,
                mesh_count: None,
                node_count: None,
                bounds: None,
                materials: Vec::new(),
                variants: Vec::new(),
                has_animations: false,
                error: Some(e),
            },
            Ok((file_bytes, mut gltf, bin_len)) => {
                let mut error = if file_bytes > DEFAULT_MAX_ASSET_BYTES as u64 {
                    Some(format!("exceeds default maxAssetBytes ({} B)", DEFAULT_MAX_ASSET_BYTES))
                } else {
                    None
                };
                let mut decoded_bin: Vec<u8> = Vec::new();
                let eff_bin_len = if bin_len == 0
                    && gltf
                        .get("buffers")
                        .and_then(Value::as_array)
                        .and_then(|a| a.first())
                        .and_then(|b| b.get("uri"))
                        .is_some()
                {
                    match decode_buffer0_data_uri(
                        &mut gltf,
                        &mut decoded_bin,
                        DEFAULT_MAX_ASSET_BYTES,
                    ) {
                        Ok(()) => decoded_bin.len(),
                        Err(e) => {
                            if error.is_none() {
                                error = Some(e);
                            }
                            0
                        }
                    }
                } else {
                    bin_len
                };
                if error.is_none() {
                    if let Err(e) = validate_asset_gltf_safety(&gltf, eff_bin_len) {
                        error = Some(e);
                    }
                }
                let triangles = Some(count_gltf_triangles(&gltf));
                let mesh_count =
                    Some(gltf.get("meshes").and_then(Value::as_array).map(Vec::len).unwrap_or(0));
                let node_count =
                    Some(gltf.get("nodes").and_then(Value::as_array).map(Vec::len).unwrap_or(0));
                let has_animations =
                    gltf.get("animations").and_then(Value::as_array).is_some_and(|a| !a.is_empty());

                let roots = gltf_scene_root_indices(&gltf);
                let mut bounds = if !decoded_bin.is_empty() {
                    compute_gltf_subtree_bounds(&gltf, &decoded_bin, &roots, true)
                } else if has_unbounded_float_position(&gltf)
                    && file_bytes <= DEFAULT_MAX_ASSET_BYTES as u64
                    && file_bytes <= *bin_read_budget
                {
                    *bin_read_budget = bin_read_budget.saturating_sub(file_bytes);
                    read_bounded_file(canon_file, DEFAULT_MAX_ASSET_BYTES)
                        .ok()
                        .and_then(|full| parse_glb_chunks(&full).ok())
                        .and_then(|(fg, fb)| compute_gltf_subtree_bounds(&fg, &fb, &roots, true))
                } else {
                    compute_gltf_subtree_bounds(&gltf, &[], &roots, true)
                };
                if bounds.is_none() {
                    bounds = compute_gltf_subtree_bounds(&gltf, &[], &roots, true);
                }

                let mut materials = Vec::new();
                if let Some(mats) = gltf.get("materials").and_then(Value::as_array) {
                    let mut seen = HashSet::new();
                    for m in mats {
                        if materials.len() >= 64 {
                            break;
                        }
                        if let Some(nm) = m
                            .get("name")
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                        {
                            if seen.insert(nm.to_string()) {
                                materials.push(nm.to_string());
                            }
                        }
                    }
                }
                let mut variants = Vec::new();
                if let Some(vars) = gltf
                    .get("extensions")
                    .and_then(|e| e.get("KHR_materials_variants"))
                    .and_then(|k| k.get("variants"))
                    .and_then(Value::as_array)
                {
                    let mut seen = HashSet::new();
                    for v in vars {
                        if variants.len() >= 64 {
                            break;
                        }
                        if let Some(nm) = v
                            .get("name")
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                        {
                            if seen.insert(nm.to_string()) {
                                variants.push(nm.to_string());
                            }
                        }
                    }
                }
                CachedInspectedGlb {
                    bytes: file_bytes,
                    triangles,
                    mesh_count,
                    node_count,
                    bounds,
                    materials,
                    variants,
                    has_animations,
                    error,
                }
            }
        };
        inspected_cache.insert(canon_file.to_path_buf(), rec.clone());
        rec
    };

    let (bounds_min, bounds_max, size) = if let Some(b) = parsed.bounds {
        (
            Some([round4(b.min[0]), round4(b.min[1]), round4(b.min[2])]),
            Some([round4(b.max[0]), round4(b.max[1]), round4(b.max[2])]),
            Some([
                round4(b.max[0] - b.min[0]),
                round4(b.max[1] - b.min[1]),
                round4(b.max[2] - b.min[2]),
            ]),
        )
    } else {
        (
            None,
            None,
            manifest_entry.and_then(|m| m.size).map(|s| [round4(s[0]), round4(s[1]), round4(s[2])]),
        )
    };

    AssetCatalogEntryInfo {
        id,
        file: rel_file,
        bytes: parsed.bytes,
        triangles: parsed.triangles,
        mesh_count: parsed.mesh_count,
        node_count: parsed.node_count,
        size,
        bounds_min,
        bounds_max,
        materials: parsed.materials,
        variants: parsed.variants,
        has_animations: parsed.has_animations,
        title: manifest_entry.and_then(|m| m.title.clone()),
        category: manifest_entry.and_then(|m| m.category.clone()),
        tags: manifest_entry.map(|m| m.tags.clone()).unwrap_or_default(),
        front_axis: manifest_entry.and_then(|m| m.front_axis.clone()),
        default_fit: manifest_entry.and_then(|m| m.default_fit.clone()),
        default_anchor: manifest_entry.and_then(|m| m.default_anchor.clone()),
        license: manifest_entry.and_then(|m| m.license.clone()),
        provenance: manifest_entry.and_then(|m| m.provenance.clone()),
        notes: manifest_entry.and_then(|m| m.notes.clone()),
        error: parsed.error,
    }
}

/// Lists approved `.glb` assets under `asset_dir` (merging optional `catalog.json` metadata),
/// strictly rejecting symlinks that escape `asset_dir` and bounding recursion depth, entry count,
/// and cumulative BIN-fallback I/O.
pub fn list_assets_in_dir(
    asset_dir: &Path,
    filter: &AssetListFilter,
) -> Result<AssetCatalogListing, String> {
    let canon_root = fs::canonicalize(asset_dir)
        .map_err(|_| "Failed to open configured asset directory.".to_string())?;
    if !canon_root.is_dir() {
        return Err("Configured asset path is not a directory.".to_string());
    }
    let (has_catalog_manifest, manifest, warnings) = load_catalog_manifest(&canon_root);

    let mut discovered: BTreeMap<String, (String, PathBuf)> = BTreeMap::new();
    let mut visited_dirs: HashSet<PathBuf> = HashSet::from([canon_root.clone()]);
    let mut scan_truncated = false;

    // 1. Register explicit catalog.json entries (deterministic sorted order, bounded).
    let mut aliased_canon_files: HashSet<PathBuf> = HashSet::new();
    let mut manifest_ids: Vec<&String> = manifest.keys().collect();
    manifest_ids.sort();
    for id in manifest_ids {
        let entry = &manifest[id];
        let rel = entry.file.clone().unwrap_or_else(|| {
            if id.to_ascii_lowercase().ends_with(".glb") {
                id.clone()
            } else {
                format!("{}.glb", id)
            }
        });
        if let Ok(cf) = fs::canonicalize(canon_root.join(&rel)) {
            if cf.starts_with(&canon_root) && cf.is_file() {
                if discovered.len() >= MAX_CATALOG_SCAN_ENTRIES {
                    scan_truncated = true;
                    break;
                }
                aliased_canon_files.insert(cf.clone());
                discovered.insert(id.clone(), (rel, cf));
            }
        }
    }

    // 2. Walk directory tree for all .glb files within canon_root.
    fn walk_dir(
        canon_root: &Path,
        dir: &Path,
        depth: usize,
        visited_dirs: &mut HashSet<PathBuf>,
        aliased_canon_files: &HashSet<PathBuf>,
        discovered: &mut BTreeMap<String, (String, PathBuf)>,
        truncated: &mut bool,
    ) {
        if depth > MAX_CATALOG_SCAN_DEPTH || *truncated {
            return;
        }
        let Ok(rd) = fs::read_dir(dir) else {
            return;
        };
        let mut entries: Vec<PathBuf> = rd.filter_map(Result::ok).map(|e| e.path()).collect();
        entries.sort();
        for p in entries {
            let Some(fname) = p.file_name().and_then(|s| s.to_str()) else {
                continue;
            };
            if fname.starts_with('.') {
                continue;
            }
            let Ok(canon_p) = fs::canonicalize(&p) else {
                continue;
            };
            if !canon_p.starts_with(canon_root) {
                continue;
            }
            if canon_p.is_dir() {
                if visited_dirs.insert(canon_p.clone()) {
                    walk_dir(
                        canon_root,
                        &p,
                        depth + 1,
                        visited_dirs,
                        aliased_canon_files,
                        discovered,
                        truncated,
                    );
                }
                continue;
            }
            if !canon_p.is_file() || !fname.to_ascii_lowercase().ends_with(".glb") {
                continue;
            }
            if aliased_canon_files.contains(&canon_p) {
                continue;
            }
            let Ok(rel_path) = p.strip_prefix(canon_root) else {
                continue;
            };
            let Some(parts) =
                rel_path.components().map(|c| c.as_os_str().to_str()).collect::<Option<Vec<_>>>()
            else {
                continue;
            };
            let rel_str = parts.join("/");
            let id = rel_str[..rel_str.len() - 4].to_string();
            if !is_safe_asset_id(&id) || discovered.contains_key(&id) {
                continue;
            }
            if discovered.len() >= MAX_CATALOG_SCAN_ENTRIES {
                *truncated = true;
                return;
            }
            discovered.insert(id, (rel_str, canon_p));
        }
    }

    walk_dir(
        &canon_root,
        &canon_root,
        0,
        &mut visited_dirs,
        &aliased_canon_files,
        &mut discovered,
        &mut scan_truncated,
    );

    let q =
        filter.query.as_deref().map(|s| s.trim().to_ascii_lowercase()).filter(|s| !s.is_empty());
    let cat_filter =
        filter.category.as_deref().map(|s| s.trim().to_ascii_lowercase()).filter(|s| !s.is_empty());

    let mut bin_read_budget = MAX_CATALOG_BIN_FALLBACK_BYTES;
    let mut inspected_cache: HashMap<PathBuf, CachedInspectedGlb> = HashMap::new();
    let mut items: Vec<AssetCatalogEntryInfo> = discovered
        .into_iter()
        .map(|(id, (rel, canon_file))| {
            let m = manifest.get(&id);
            inspect_catalog_entry(
                id,
                rel,
                &canon_file,
                m,
                &mut bin_read_budget,
                &mut inspected_cache,
            )
        })
        .filter(|e| {
            if let Some(ref cf) = cat_filter {
                let explicit_match =
                    e.category.as_deref().is_some_and(|c| c.eq_ignore_ascii_case(cf));
                let prefix_match =
                    e.id.split_once('/')
                        .or_else(|| e.file.split_once('/'))
                        .is_some_and(|(dir_prefix, _)| dir_prefix.eq_ignore_ascii_case(cf));
                if !explicit_match && !prefix_match {
                    return false;
                }
            }
            if let Some(ref qs) = q {
                let hay = [
                    e.id.as_str(),
                    e.title.as_deref().unwrap_or(""),
                    e.category.as_deref().unwrap_or(""),
                    e.notes.as_deref().unwrap_or(""),
                ]
                .iter()
                .any(|s| s.to_ascii_lowercase().contains(qs))
                    || e.tags.iter().any(|t| t.to_ascii_lowercase().contains(qs))
                    || e.materials.iter().any(|m| m.to_ascii_lowercase().contains(qs))
                    || e.variants.iter().any(|v| v.to_ascii_lowercase().contains(qs));
                if !hay {
                    return false;
                }
            }
            true
        })
        .collect();

    let total_found = items.len();
    let max_out =
        filter.limit.unwrap_or(MAX_CATALOG_SCAN_ENTRIES).clamp(1, MAX_CATALOG_SCAN_ENTRIES);
    let truncated = scan_truncated || items.len() > max_out;
    items.truncate(max_out);

    Ok(AssetCatalogListing {
        total_found,
        returned: items.len(),
        truncated,
        has_catalog_manifest,
        warnings,
        assets: items,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scene::{Mesh3D, SceneNode};

    fn make_single_mesh_glb(name: &str) -> Vec<u8> {
        let script = format!(
            "const m = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.8, 0.5), new THREE.MeshStandardMaterial({{ color: 0xcc4444 }})); m.name = {:?}; scene.add(m);",
            name
        );
        crate::transcode_three_to_glb(&script).expect("transcode_three_to_glb")
    }

    fn make_custom_box_glb(
        name: &str,
        min: [f32; 3],
        max: [f32; 3],
        omit_min_max: bool,
        with_variants: bool,
        image_uri: Option<&str>,
    ) -> Vec<u8> {
        let pts = [min, [max[0], min[1], min[2]], max];
        let mut bin = Vec::new();
        for p in pts {
            for f in p {
                bin.extend_from_slice(&f.to_le_bytes());
            }
        }
        for i in [0u16, 1, 2] {
            bin.extend_from_slice(&i.to_le_bytes());
        }
        let mut pos_acc = json!({
            "bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3"
        });
        if !omit_min_max {
            pos_acc["min"] = json!(min);
            pos_acc["max"] = json!(max);
        }
        let mut prim = json!({ "attributes": { "POSITION": 0 }, "indices": 1, "material": 0 });
        if with_variants {
            prim["extensions"] = json!({
                "KHR_materials_variants": {
                    "mappings": [
                        { "variants": [0], "material": 0 },
                        { "variants": [1], "material": 1 }
                    ]
                }
            });
        }
        let mut gltf = json!({
            "asset": { "version": "2.0" },
            "scene": 0,
            "scenes": [{ "nodes": [0] }],
            "nodes": [{ "name": name, "mesh": 0 }],
            "meshes": [{ "name": format!("{}_mesh", name), "primitives": [prim] }],
            "materials": [
                { "name": "Linen", "pbrMetallicRoughness": { "baseColorFactor": [0.8, 0.8, 0.75, 1.0], "roughnessFactor": 0.9 } },
                { "name": "Velvet", "pbrMetallicRoughness": { "baseColorFactor": [0.1, 0.2, 0.4, 1.0], "roughnessFactor": 0.6 } }
            ],
            "buffers": [{ "byteLength": bin.len() }],
            "bufferViews": [
                { "buffer": 0, "byteOffset": 0, "byteLength": 36 },
                { "buffer": 0, "byteOffset": 36, "byteLength": 6 }
            ],
            "accessors": [
                pos_acc,
                { "bufferView": 1, "componentType": 5123, "count": 3, "type": "SCALAR" }
            ]
        });
        if with_variants {
            gltf["extensionsUsed"] = json!(["KHR_materials_variants"]);
            gltf["extensions"] = json!({
                "KHR_materials_variants": {
                    "variants": [{ "name": "LinenLook" }, { "name": "VelvetLook" }]
                }
            });
        }
        if let Some(uri) = image_uri {
            gltf["images"] = json!([{ "uri": uri }]);
        }
        pack_glb_chunks(&gltf, &bin).unwrap()
    }

    #[test]
    fn test_is_safe_asset_id_rejects_traversal() {
        assert!(is_safe_asset_id("chairs/eames_01"));
        assert!(is_safe_asset_id("pcb/usb_c.v2"));
        assert!(!is_safe_asset_id("../secret"));
        assert!(!is_safe_asset_id("/etc/passwd"));
        assert!(!is_safe_asset_id("http://evil.example/a.glb"));
        assert!(!is_safe_asset_id("a\\b"));
        assert!(!is_safe_asset_id("."));
        assert!(!is_safe_asset_id("./chair"));
        assert!(!is_safe_asset_id("a/./b"));
    }

    #[test]
    fn test_count_gltf_triangles_saturates_on_overflow() {
        let crafted = json!({
            "meshes": [{ "primitives": [
                { "indices": 0 },
                { "indices": 0 },
                { "indices": 0 },
                { "indices": 0 },
                { "mode": 1, "indices": 0 },
                { "mode": 5, "indices": 1 }
            ]}],
            "accessors": [{ "count": u64::MAX }, { "count": 5 }]
        });
        let count = count_gltf_triangles(&crafted);
        assert!(count >= (u64::MAX / 3) as usize);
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
        let fit1 = scene.nodes.iter().find(|n| n.name == "Chair_1__fit").expect("Chair_1__fit");
        let fit2 = scene.nodes.iter().find(|n| n.name == "Chair_2__fit").expect("Chair_2__fit");
        assert!(fit1.mesh.is_some());
        assert_eq!(fit1.mesh, fit2.mesh);
        assert_eq!(scene.meshes.len(), 1);
        // Verify camelCase `nodeName` JSON serialization matches TS API
        let rec_json = serde_json::to_value(&report.resolved[0]).unwrap();
        assert_eq!(rec_json["nodeName"], "Chair_1");
        assert_eq!(report.diagnostics.len(), 2);
        assert_eq!(report.diagnostics[0].code, "ASSET_MISSING");
        assert_eq!(report.diagnostics[1].code, "ASSET_INVALID_ID");
        assert!(scene.nodes[2].asset.is_some());
        assert!(scene.nodes[3].asset.is_some());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_glb_fit_anchor_variants_overrides_and_security() {
        let dir = std::env::temp_dir().join("three_live_asset_fit_var_test");
        let outside = std::env::temp_dir().join("three_live_asset_outside_secret.glb");
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("furniture")).unwrap();

        // Sofa [-1..1, 0..0.9, -0.45..0.45] with omitted min/max and 2 variants.
        let sofa_glb =
            make_custom_box_glb("SofaGeo", [-1.0, 0.0, -0.45], [1.0, 0.9, 0.45], true, true, None);
        fs::write(dir.join("furniture/cloud_sofa.glb"), &sofa_glb).unwrap();
        let evil_glb = make_custom_box_glb(
            "Evil",
            [0.0; 3],
            [1.0; 3],
            false,
            false,
            Some("https://evil.example/x.png"),
        );
        fs::write(dir.join("evil.glb"), &evil_glb).unwrap();
        fs::write(&outside, &sofa_glb).unwrap();
        #[cfg(unix)]
        let _ = std::os::unix::fs::symlink(&outside, dir.join("escape.glb"));

        fs::write(
            dir.join("catalog.json"),
            serde_json::to_string(&json!({
                "version": 1,
                "assets": [{
                    "id": "sofa-alias",
                    "file": "furniture/cloud_sofa.glb",
                    "title": "Cloud Sofa 96",
                    "category": "seating",
                    "tags": ["modern", "living"],
                    "frontAxis": "+z",
                    "license": "CC0"
                }]
            }))
            .unwrap(),
        )
        .unwrap();

        // Test list_assets_in_dir (must ignore escaping symlink, merge catalog.json, compute bbox via BIN fallback!)
        let listing = list_assets_in_dir(&dir, &AssetListFilter::default()).unwrap();
        assert!(listing.has_catalog_manifest);
        assert!(!listing.assets.iter().any(|a| a.id == "escape"));
        let sofa_info = listing.assets.iter().find(|a| a.id == "sofa-alias").expect("sofa-alias");
        assert_eq!(sofa_info.title.as_deref(), Some("Cloud Sofa 96"));
        assert_eq!(sofa_info.variants, vec!["LinenLook", "VelvetLook"]);
        assert_eq!(sofa_info.materials, vec!["Linen", "Velvet"]);
        let sz = sofa_info.size.expect("size computed from BIN");
        assert!((sz[0] - 2.0).abs() < 1e-3 && (sz[1] - 0.9).abs() < 1e-3);

        let filtered = list_assets_in_dir(
            &dir,
            &AssetListFilter {
                query: Some("velvet".into()),
                category: Some("seating".into()),
                limit: Some(10),
            },
        )
        .unwrap();
        assert_eq!(filtered.returned, 1);

        // Build base GLB with placeholder boxes (2.4 x 0.8 x 0.96 centered at origin, plus non-uniform scaled unit box)
        let mut base_bin = Vec::new();
        for p in [[-1.2f32, -0.4, -0.48], [1.2, -0.4, -0.48], [1.2, 0.4, 0.48]] {
            for f in p {
                base_bin.extend_from_slice(&f.to_le_bytes());
            }
        }
        let base_gltf = json!({
            "asset": { "version": "2.0" },
            "scene": 0,
            "scenes": [{ "nodes": [0, 1, 2, 3, 4] }],
            "nodes": [
                {
                    "name": "SlotContain",
                    "mesh": 0,
                    "extras": { "asset": { "id": "sofa-alias", "fit": "contain", "anchor": "bottom", "variant": "VelvetLook" } }
                },
                {
                    "name": "SlotOverrideA",
                    "mesh": 0,
                    "extras": { "asset": {
                        "id": "sofa-alias", "fit": "stretch", "anchor": "center", "variant": "VelvetLook",
                        "materialOverrides": { "*": { "roughness": 0.35 }, "Velvet": { "color": "#800000", "opacity": 0.5, "emissive": [2.0, 1.0, 0.0] } }
                    }}
                },
                {
                    "name": "SlotOverrideB",
                    "mesh": 0,
                    "extras": { "asset": {
                        "id": "sofa-alias", "fit": "none", "anchor": "origin", "variant": "VelvetLook",
                        "materialOverrides": { "Velvet": { "color": "#800000", "opacity": 0.5, "emissive": [2.0, 1.0, 0.0] }, "*": { "roughness": 0.35 } }
                    }}
                },
                { "name": "SlotEvil", "mesh": 0, "extras": { "asset": { "id": "evil" } } },
                { "name": "SlotEscape", "mesh": 0, "extras": { "asset": { "id": "escape" } } }
            ],
            "meshes": [{ "primitives": [{ "attributes": { "POSITION": 0 } }] }],
            "buffers": [{ "byteLength": base_bin.len() }],
            "bufferViews": [{ "buffer": 0, "byteOffset": 0, "byteLength": 36 }],
            "accessors": [{ "bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3", "min": [-1.2, -0.4, -0.48], "max": [1.2, 0.4, 0.48] }]
        });
        let base_glb = pack_glb_chunks(&base_gltf, &base_bin).unwrap();
        let (out_glb, rep) =
            resolve_assets_in_glb_from_dir(&base_glb, &dir, &AssetResolverLimits::default())
                .unwrap();
        assert_eq!(rep.resolved.len(), 3);
        assert_eq!(rep.resolved[0].variant.as_deref(), Some("VelvetLook"));
        assert!(rep.diagnostics.iter().any(|d| d.id == "evil" && d.code == "ASSET_INVALID_GLB"));
        #[cfg(unix)]
        assert!(rep.diagnostics.iter().any(|d| d.id == "escape" && d.code == "ASSET_INVALID_ID"));

        let (og, _) = parse_glb_chunks(&out_glb).unwrap();
        let nodes = og["nodes"].as_array().unwrap();
        let wrap0 = &nodes[nodes[0]["children"][0].as_u64().unwrap() as usize];
        let s0 = wrap0["scale"].as_array().unwrap();
        let t0 = wrap0["translation"].as_array().unwrap();
        assert!((s0[0].as_f64().unwrap() - 0.8 / 0.9).abs() < 1e-4);
        assert!((t0[1].as_f64().unwrap() - (-0.4)).abs() < 1e-4);

        // SlotOverrideA & SlotOverrideB share cloned mesh header!
        let m_a = nodes[nodes[nodes[1]["children"][0].as_u64().unwrap() as usize]["children"][0]
            .as_u64()
            .unwrap() as usize]["mesh"]
            .as_u64()
            .unwrap();
        let m_b =
            nodes[nodes[2]["children"][0].as_u64().unwrap() as usize]["mesh"].as_u64().unwrap();
        assert_eq!(m_a, m_b);
        let mat_idx =
            og["meshes"][m_a as usize]["primitives"][0]["material"].as_u64().unwrap() as usize;
        let mat = &og["materials"][mat_idx];
        assert!(
            (mat["pbrMetallicRoughness"]["baseColorFactor"][0].as_f64().unwrap() - 0.21586).abs()
                < 1e-3
        );
        assert!(
            (mat["pbrMetallicRoughness"]["roughnessFactor"].as_f64().unwrap() - 0.35).abs() < 1e-4
        );
        assert_eq!(mat["alphaMode"].as_str(), Some("BLEND"));
        assert!(
            (mat["extensions"]["KHR_materials_emissive_strength"]["emissiveStrength"]
                .as_f64()
                .unwrap()
                - 2.0)
                .abs()
                < 1e-4
        );

        // Also test SceneGraph path fit + variant + override
        let mut sg = SceneGraph::default();
        sg.meshes.push(Mesh3D {
            name: "Ph".into(),
            positions: vec![[-1.2, -0.4, -0.48], [1.2, -0.4, -0.48], [1.2, 0.4, 0.48]],
            normals: vec![[0.0, 1.0, 0.0]; 3],
            uvs: vec![[0.0, 0.0]; 3],
            uvs1: Vec::new(),
            colors: Vec::new(),
            indices: vec![0, 1, 2],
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
        sg.nodes.push(SceneNode {
            name: "SgSofa".into(),
            mesh: Some(0),
            asset: Some(json!({
                "id": "sofa-alias",
                "fit": "contain",
                "anchor": "bottom",
                "variant": "VelvetLook",
                "materialOverrides": { "Velvet": { "color": "#00ff00", "opacity": 0.8 } }
            })),
            ..Default::default()
        });
        let sg_rep = resolve_assets_from_dir(&mut sg, &dir, &AssetResolverLimits::default());
        assert_eq!(sg_rep.resolved.len(), 1);
        assert!(sg_rep.diagnostics.is_empty());
        let fit_node = sg.nodes.iter().find(|n| n.name == "SgSofa__fit").expect("fit wrapper");
        assert!((fit_node.scale[0] as f64 - 0.8 / 0.9).abs() < 1e-3);
        let mi = fit_node.mesh.expect("mesh attached");
        let mat_i = sg.meshes[mi].material_index.expect("mat");
        assert!(sg.materials[mat_i].base_color[1] > 0.99);
        assert!(sg.materials[mat_i].alpha_blend);

        let _ = fs::remove_dir_all(&dir);
        let _ = fs::remove_file(&outside);
    }

    #[test]
    fn test_adversarial_rust_hardening_parity() {
        let dir = std::env::temp_dir().join(format!("tl_asset_adv_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("lighting")).unwrap();

        // 1. Ancestor world-scale compensation (parent scale [4,1,1] + local unit box -> wrapper [0.25,1,1])
        let unit_glb = make_custom_box_glb("Lamp", [0.0; 3], [1.0; 3], false, true, None);
        fs::write(dir.join("lighting/pendant.glb"), &unit_glb).unwrap();
        let bad_glb = make_custom_box_glb(
            "Bad",
            [0.0; 3],
            [1.0; 3],
            false,
            false,
            Some("https://evil.example/a.png"),
        );
        fs::write(dir.join("bad.glb"), &bad_glb).unwrap();

        // Top-level directory category filter works without catalog.json + evil GLB carries error
        let list_light = list_assets_in_dir(
            &dir,
            &AssetListFilter { category: Some("lighting".into()), ..Default::default() },
        )
        .unwrap();
        assert_eq!(list_light.returned, 1);
        assert_eq!(list_light.assets[0].id, "lighting/pendant");
        let list_all = list_assets_in_dir(&dir, &AssetListFilter::default()).unwrap();
        let bad_entry = list_all.assets.iter().find(|a| a.id == "bad").unwrap();
        assert!(bad_entry.error.is_some());

        // Base GLB with parent scale [4, 1, 1], base buffers[0] data URI, and override-without-variant
        let mut raw_pos = Vec::new();
        for p in [[0.0f32, 0.0, 0.0], [1.0, 0.0, 0.0], [1.0, 1.0, 1.0]] {
            for f in p {
                raw_pos.extend_from_slice(&f.to_le_bytes());
            }
        }
        let b64 = crate::mcp::encode_base64(&raw_pos);
        let base_gltf = json!({
            "asset": { "version": "2.0" },
            "scene": 0,
            "scenes": [{ "nodes": [0] }],
            "buffers": [{ "byteLength": raw_pos.len(), "uri": format!("data:application/octet-stream;base64,{}", b64) }],
            "bufferViews": [{ "buffer": 0, "byteOffset": 0, "byteLength": raw_pos.len() }],
            "accessors": [{ "bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3", "min": [0.0, 0.0, 0.0], "max": [1.0, 1.0, 1.0] }],
            "meshes": [{ "primitives": [{ "attributes": { "POSITION": 0 } }] }],
            "nodes": [
                { "name": "ScaledParent", "scale": [4.0, 1.0, 1.0], "children": [1] },
                { "name": "LampSlot", "mesh": 0, "extras": { "asset": {
                    "id": "lighting/pendant",
                    "fit": "contain",
                    "anchor": "bottom",
                    "materialOverrides": { "Velvet": { "roughness": 0.15 } }
                }}}
            ]
        });
        let base_glb = pack_glb_chunks(&base_gltf, &[]).unwrap();
        let (out_glb, rep) =
            resolve_assets_in_glb_from_dir(&base_glb, &dir, &AssetResolverLimits::default())
                .unwrap();
        assert_eq!(rep.resolved.len(), 1);
        let (og, ob) = parse_glb_chunks(&out_glb).unwrap();
        // Base data URI decoded into BIN[0..36] and preserved!
        assert_eq!(&ob[..raw_pos.len()], raw_pos.as_slice());
        assert!(og["buffers"][0].get("uri").is_none());
        // Ancestor world scale [4,1,1] compensated -> wrapper scale [0.25, 1.0, 1.0]
        let wrap =
            og["nodes"].as_array().unwrap().iter().find(|n| n["name"] == "LampSlot__fit").unwrap();
        assert!((wrap["scale"][0].as_f64().unwrap() - 0.25).abs() < 1e-4);
        assert!((wrap["scale"][1].as_f64().unwrap() - 1.0).abs() < 1e-4);
        // materialOverrides without variant remaps KHR_materials_variants.mappings for Velvet!
        let lamp_node =
            og["nodes"].as_array().unwrap().iter().find(|n| n["name"] == "Lamp").unwrap();
        let lamp_mesh = &og["meshes"][lamp_node["mesh"].as_u64().unwrap() as usize];
        let velvet_map_mat = lamp_mesh["primitives"][0]["extensions"]["KHR_materials_variants"]
            ["mappings"][1]["material"]
            .as_u64()
            .unwrap() as usize;
        assert!(
            (og["materials"][velvet_map_mat]["pbrMetallicRoughness"]["roughnessFactor"]
                .as_f64()
                .unwrap()
                - 0.15)
                .abs()
                < 1e-4
        );

        // 2. SceneGraph ancestor scale + InstancedMesh placeholder clearing
        let mut sg = SceneGraph::default();
        sg.meshes.push(Mesh3D {
            name: "Unit".into(),
            positions: vec![[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [1.0, 1.0, 1.0]],
            normals: vec![[0.0, 1.0, 0.0]; 3],
            uvs: vec![[0.0, 0.0]; 3],
            uvs1: Vec::new(),
            colors: Vec::new(),
            indices: vec![0, 1, 2],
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
        sg.nodes.push(SceneNode {
            name: "Parent".into(),
            scale: [4.0, 1.0, 1.0],
            ..Default::default()
        });
        sg.nodes.push(SceneNode {
            name: "Child".into(),
            parent: Some(0),
            mesh: Some(0),
            instance_matrices: vec![1.0; 16],
            asset: Some(json!({ "id": "lighting/pendant", "fit": "contain", "anchor": "bottom" })),
            ..Default::default()
        });
        let sg_rep = resolve_assets_from_dir(&mut sg, &dir, &AssetResolverLimits::default());
        assert_eq!(sg_rep.resolved.len(), 1);
        assert!(sg.nodes[1].instance_matrices.is_empty());
        let sg_wrap = sg.nodes.iter().find(|n| n.name == "Child__fit").unwrap();
        assert!((sg_wrap.scale[0] - 0.25).abs() < 1e-4);

        // 3. Unavailable asset_dir must NOT leak host filesystem path in diagnostics
        let secret_dir = Path::new("/tmp/secret_host_path_must_not_leak_99999");
        let (_, miss_rep) =
            resolve_assets_in_glb_from_dir(&base_glb, secret_dir, &AssetResolverLimits::default())
                .unwrap();
        assert!(!miss_rep.diagnostics[0].message.contains("secret_host_path"));

        // 4. EXT_mesh_gpu_instancing takes MAX across all attribute keys (not first alphabetically)
        let inst_gltf = json!({
            "accessors": [{ "count": 3 }, { "count": 1 }, { "count": 500 }],
            "meshes": [{ "primitives": [{ "attributes": { "POSITION": 0 } }] }],
            "nodes": [{
                "mesh": 0,
                "extensions": { "EXT_mesh_gpu_instancing": { "attributes": { "AAA": 1, "TRANSLATION": 2 } } }
            }]
        });
        assert_eq!(count_gltf_triangles(&inst_gltf), 500);

        // 5. Reject cyclic nodes, multi-parent, OOB indices, unmerged required root ext, dotfile IDs
        assert!(!is_safe_asset_id("a/.hidden"));
        assert!(validate_asset_gltf_safety(
            &json!({ "nodes": [{ "children": [1] }, { "children": [0] }] }),
            0
        )
        .is_err());
        assert!(validate_asset_gltf_safety(
            &json!({ "nodes": [{ "children": [2] }, { "children": [2] }, {}] }),
            0
        )
        .is_err());
        assert!(validate_asset_gltf_safety(&json!({ "nodes": [{ "skin": 0 }] }), 0).is_err());
        assert!(validate_asset_gltf_safety(&json!({ "extensionsRequired": ["KHR_interactivity"], "extensions": { "KHR_interactivity": {} }, "nodes": [{}] }), 0).is_err());

        // 6. Dual-mode meshopt bufferView validation checks fallback buffer bounds
        let bad_meshopt = json!({
            "buffers": [{ "byteLength": 16 }, { "byteLength": 32, "extensions": { "EXT_meshopt_compression": { "fallback": true } } }],
            "bufferViews": [{ "buffer": 1, "byteOffset": 0, "byteLength": 64, "extensions": { "EXT_meshopt_compression": { "buffer": 0, "byteOffset": 0, "byteLength": 8 } } }],
            "nodes": [{}]
        });
        assert!(validate_asset_gltf_safety(&bad_meshopt, 16).is_err());

        // 7. Reverse-indexed 140-node chain rejected by 2-pass roots-first DFS
        let mut deep_nodes = vec![json!({ "name": "n0" })];
        for i in 1..140 {
            deep_nodes.push(json!({ "children": [i - 1] }));
        }
        assert!(validate_asset_gltf_safety(&json!({ "nodes": deep_nodes }), 0).is_err());

        // 8. Scientific-notation / >u64::MAX float accessor.count saturates instead of counting as 0
        let huge_count = json!({
            "accessors": [{ "componentType": 5126, "count": 1e20, "type": "VEC3" }],
            "meshes": [{ "primitives": [{ "attributes": { "POSITION": 0 } }] }],
            "nodes": [{ "mesh": 0 }]
        });
        assert!(count_gltf_triangles(&huge_count) > 1_000_000_000);

        // 9. >128-char variant names normalize consistently with parse_asset_placeholder
        let long_var = "V".repeat(140);
        let (vmap, _) = extract_variant_metadata(
            &json!({ "extensions": { "KHR_materials_variants": { "variants": [{ "name": format!(" {} ", long_var) }, { "name": "   " }] } } }),
            0,
            0,
        );
        assert_eq!(vmap.len(), 1);
        assert_eq!(vmap.get(&"V".repeat(128)), Some(&0));

        let _ = fs::remove_dir_all(&dir);
    }
}
