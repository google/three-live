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

//! Host GLB asset placeholder resolver for CLI `--asset-dir` (Phase N8).
//!
//! Mirrors `three-live/src/asset-resolver.ts`, `AssetResolver.swift`, and
//! `AssetResolver.kt`: validates safe catalog IDs, deduplicates repeated
//! placeholder references, enforces byte/triangle/ref caps, and splices
//! resolved GLB meshes into placeholder nodes while emitting structured
//! diagnostics for missing or rejected assets.

use crate::glb::read_glb;
use crate::scene::SceneGraph;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::fs;
use std::path::Path;

pub const DEFAULT_MAX_ASSET_BYTES: usize = 16 * 1024 * 1024;
pub const DEFAULT_MAX_ASSET_TRIANGLES: usize = 250_000;
pub const DEFAULT_MAX_ASSET_REFS: usize = 64;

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
        .sum()
}

enum CachedAsset {
    Ok { mesh_idx: usize, bytes: usize, triangles: usize },
    Err { code: String, message: String },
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
    let mut seen_refs = 0usize;

    let node_count = scene.nodes.len();
    for node_idx in 0..node_count {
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
                            scene.materials.extend(asset_scene.materials);
                            let mut mesh = asset_scene.meshes.into_iter().next().unwrap();
                            if let Some(mi) = mesh.material_index {
                                mesh.material_index = Some(mi + mat_base);
                            }
                            for grp in &mut mesh.groups {
                                if let Some(mi) = grp.material_index {
                                    grp.material_index = Some(mi + mat_base);
                                }
                            }
                            let mesh_idx = scene.meshes.len();
                            scene.meshes.push(mesh);
                            CachedAsset::Ok { mesh_idx, bytes: bytes.len(), triangles }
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
            CachedAsset::Ok { mesh_idx, bytes, triangles } => {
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
        }
    }

    report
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
