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

//! Intermediate 3D Scene Graph representation for Three-Live Transcoder.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// Structured compiler, schema, spatial, or HTML host diagnostic (`TL1xx–TL4xx`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct Diagnostic {
    pub code: String,
    pub severity: String,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub node: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub column: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hint: Option<String>,
}

/// Scene-level distance fog configuration (`scenes[0].extras.xr.fog`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct FogConfig {
    /// `"linear"` or `"exp2"`.
    #[serde(rename = "type")]
    pub fog_type: String,
    /// Normalized lowercase `#rrggbb` sRGB hex color.
    pub color: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub near: Option<f32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub far: Option<f32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub density: Option<f32>,
    #[serde(default, rename = "autoMatchHorizon", skip_serializing_if = "std::ops::Not::not")]
    pub auto_match_horizon: bool,
}

/// Scene-level procedural sky & neutral IBL configuration (`scenes[0].extras.xr.sky`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SkyConfig {
    /// `"gradient"`, `"atmospheric"`, or `"twilight"`.
    pub mode: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub clouds: Option<f32>,
    #[serde(default, rename = "iblNeutrality", skip_serializing_if = "Option::is_none")]
    pub ibl_neutrality: Option<f32>,
    #[serde(default, rename = "iblGroundLift", skip_serializing_if = "Option::is_none")]
    pub ibl_ground_lift: Option<f32>,
}

/// Scene-level post-processing bloom configuration (`scenes[0].extras.xr.bloom`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct BloomConfig {
    pub enabled: bool,
    pub strength: f32,
    pub threshold: f32,
    pub radius: f32,
}

/// Per-role or per-light declarative mood override (`roleOverrides[role]` / `light.userData.xr.moods[mood]`).
#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
pub struct MoodLightOverride {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub intensity: Option<f32>,
    #[serde(
        default,
        rename = "intensityScale",
        alias = "intensity_scale",
        skip_serializing_if = "Option::is_none"
    )]
    pub intensity_scale: Option<f32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<[f32; 3]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub decay: Option<f32>,
}

/// Scene-level geographic solar ephemeris options (`scenes[0].extras.xr.solar`).
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct SolarConfig {
    pub latitude: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub longitude: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub date: Option<String>,
    #[serde(default, rename = "timeOfDay", skip_serializing_if = "Option::is_none")]
    pub time_of_day: Option<f64>,
    #[serde(default, rename = "timeOfDayEvent", skip_serializing_if = "Option::is_none")]
    pub time_of_day_event: Option<String>,
    #[serde(default, rename = "tzOffsetHours", skip_serializing_if = "Option::is_none")]
    pub tz_offset_hours: Option<f64>,
    #[serde(default, rename = "northYawDeg", skip_serializing_if = "Option::is_none")]
    pub north_yaw_deg: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct SceneGraph {
    pub meshes: Vec<Mesh3D>,
    pub materials: Vec<Material3D>,
    pub lights: Vec<Light3D>,
    pub camera: Option<CameraConfig>,
    /// Compiled root `KHR_interactivity` extension (from `userData.interactivity`).
    #[serde(default)]
    pub interactivity: Option<serde_json::Value>,
    /// Root `KHR_materials_variants` extension (from `userData.variants`).
    #[serde(default)]
    pub variants: Option<serde_json::Value>,
    /// Full scene hierarchy (every `Object3D` below the scene root, in the web
    /// exporter's pre-order DFS order). When non-empty, the GLB writer emits
    /// exactly these nodes, with `meshes` referenced by index; when empty it
    /// falls back to the legacy one-flat-node-per-mesh layout.
    #[serde(default)]
    pub nodes: Vec<SceneNode>,
    /// Compiler, fallback, schema, and spatial diagnostics collected during evaluation.
    #[serde(default)]
    pub diagnostics: Vec<Diagnostic>,
    /// Keyframe animation clips parsed from glTF `animations`.
    #[serde(default)]
    pub animations: Vec<AnimationClip3D>,
    /// Skeletal skin bindings parsed from glTF `skins`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub skins: Vec<Skin3D>,
    /// Scene-authored declarative mood preset catalog (`asset.extras.xr.moods`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub moods: Option<serde_json::Value>,
    /// Optional tone-mapping exposure multiplier applied by `--mood` presets (`0.1..=4.0`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exposure: Option<f32>,
    /// Scene-authored distance fog (`scenes[0].extras.xr.fog`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fog: Option<FogConfig>,
    /// Scene-authored procedural sky & neutral IBL config (`scenes[0].extras.xr.sky`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sky: Option<SkyConfig>,
    /// Scene-authored geographic solar position config (`scenes[0].extras.xr.solar`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub solar: Option<SolarConfig>,
    /// Scene-authored post-processing bloom config (`scenes[0].extras.xr.bloom`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bloom: Option<BloomConfig>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct Skin3D {
    #[serde(default)]
    pub name: String,
    pub joints: Vec<usize>,
    #[serde(default)]
    pub inverse_bind_matrices: Vec<[f32; 16]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skeleton: Option<usize>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub enum AnimationPath {
    Translation,
    Rotation,
    Scale,
    Weights,
    Pointer,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AnimationChannel3D {
    pub target_node: usize,
    pub path: AnimationPath,
    pub times: Vec<f32>,
    pub values: Vec<f32>,
    #[serde(default)]
    pub step: bool,
    /// True when `values` stores glTF `CUBICSPLINE` `[inTangent, value, outTangent]` triples.
    #[serde(default)]
    pub cubic: bool,
    /// JSON pointer for `KHR_animation_pointer` channels (when `path == AnimationPath::Pointer`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pointer: Option<String>,
    /// Component stride per keyframe (`1..=4` for pointers, `num_targets` for `Weights`).
    #[serde(default)]
    pub components: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct AnimationClip3D {
    pub name: String,
    pub duration: f32,
    pub channels: Vec<AnimationChannel3D>,
}

/// One glTF node: a local transform, an optional mesh, and XR traits.
///
/// Invariants (enforced by the engine on extraction): `parent < own index`
/// (so the hierarchy is a forest with no cycles), finite TRS, and
/// `mesh < SceneGraph::meshes.len()`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SceneNode {
    pub name: String,
    #[serde(default)]
    pub parent: Option<usize>,
    #[serde(default)]
    pub translation: [f32; 3],
    #[serde(default = "identity_rotation")]
    pub rotation: [f32; 4],
    #[serde(default = "unit_scale")]
    pub scale: [f32; 3],
    #[serde(default)]
    pub mesh: Option<usize>,
    /// Optional index into `SceneGraph::skins` for skinned meshes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skin: Option<usize>,
    #[serde(default)]
    pub xr_traits: Option<serde_json::Value>,
    #[serde(default)]
    pub xr_normalized: Option<serde_json::Value>,
    #[serde(default)]
    pub xr_scenecore: Option<serde_json::Value>,
    #[serde(default)]
    pub xr_hubs: Option<serde_json::Value>,
    #[serde(default)]
    pub instance_matrices: Vec<f32>,
    #[serde(default)]
    pub instance_colors: Vec<f32>,
    #[serde(default)]
    pub interactivity_events: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub interactivity: Option<serde_json::Value>,
    /// Whether this node is initially visible (`KHR_node_visibility`). Defaults to `true`.
    #[serde(default = "default_true")]
    pub visible: bool,
    /// Optional surface shadow flags (`nodes[i].extras.shadow`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shadow: Option<NodeShadowConfig>,
    /// Optional external asset placeholder (`nodes[i].extras.asset`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub asset: Option<serde_json::Value>,
}

/// Surface shadow-casting and shadow-receiving flags (`nodes[i].extras.shadow`).
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub struct NodeShadowConfig {
    #[serde(default)]
    pub cast: bool,
    #[serde(default = "default_true")]
    pub receive: bool,
}

fn default_true() -> bool {
    true
}

impl Default for SceneNode {
    fn default() -> Self {
        Self {
            name: String::new(),
            parent: None,
            translation: [0.0; 3],
            rotation: identity_rotation(),
            scale: unit_scale(),
            mesh: None,
            skin: None,
            xr_traits: None,
            xr_normalized: None,
            xr_scenecore: None,
            xr_hubs: None,
            instance_matrices: Vec::new(),
            instance_colors: Vec::new(),
            interactivity_events: Vec::new(),
            interactivity: None,
            visible: true,
            shadow: None,
            asset: None,
        }
    }
}

fn identity_rotation() -> [f32; 4] {
    [0.0, 0.0, 0.0, 1.0]
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MeshMaterialGroup {
    pub start: usize,
    pub count: usize,
    pub material_index: Option<usize>,
    #[serde(default = "default_true")]
    pub use_vertex_colors: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct MorphTarget3D {
    pub position_deltas: Vec<[f32; 3]>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub normal_deltas: Vec<[f32; 3]>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Mesh3D {
    pub name: String,
    pub positions: Vec<[f32; 3]>,
    pub normals: Vec<[f32; 3]>,
    pub uvs: Vec<[f32; 2]>,
    /// Secondary UV channel (`TEXCOORD_1`), used by `MOZ_lightmap` baked lightmaps.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub uvs1: Vec<[f32; 2]>,
    #[serde(default)]
    pub colors: Vec<[f32; 3]>,
    pub indices: Vec<u32>,
    pub material_index: Option<usize>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub groups: Vec<MeshMaterialGroup>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub morph_targets: Vec<MorphTarget3D>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub morph_weights: Vec<f32>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub joint_indices: Vec<[u16; 4]>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub joint_weights: Vec<[f32; 4]>,
    #[serde(default)]
    pub variant_mappings: Option<serde_json::Value>,
    #[serde(default)]
    pub xr_traits: Option<serde_json::Value>,
    /// Canonical normalized traits (`xr-trait-schema.ts`), emitted as `extras.xr`.
    #[serde(default)]
    pub xr_normalized: Option<serde_json::Value>,
    /// Canonical `ANDROID_xr_scenecore` component map.
    #[serde(default)]
    pub xr_scenecore: Option<serde_json::Value>,
    /// Canonical `MOZ_hubs_components` map.
    #[serde(default)]
    pub xr_hubs: Option<serde_json::Value>,
    /// Node translation (world offset accumulated through the hierarchy).
    /// Legacy flat layout only; ignored when `SceneGraph::nodes` is non-empty.
    #[serde(default)]
    pub translation: [f32; 3],
    /// Node scale (accumulated through the hierarchy).
    /// Legacy flat layout only; ignored when `SceneGraph::nodes` is non-empty.
    #[serde(default = "unit_scale")]
    pub scale: [f32; 3],
}

impl Mesh3D {
    /// Returns all distinct material indices bound by this mesh (via `groups` when present, or
    /// `material_index` otherwise).
    pub fn material_indices(&self) -> Vec<usize> {
        if !self.groups.is_empty() {
            let mut out = Vec::with_capacity(self.groups.len());
            for g in &self.groups {
                if let Some(mi) = g.material_index {
                    if !out.contains(&mi) {
                        out.push(mi);
                    }
                }
            }
            out
        } else {
            self.material_index.into_iter().collect()
        }
    }
}

/// Semantic role for a baked `MOZ_lightmap` during continuous solar scrubbing.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
pub enum LightMapRole {
    #[default]
    #[serde(rename = "combined")]
    Combined,
    #[serde(rename = "sky-ambient")]
    SkyAmbient,
    #[serde(rename = "electric")]
    Electric,
}

impl LightMapRole {
    pub fn is_combined(&self) -> bool {
        *self == Self::Combined
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Combined => "combined",
            Self::SkyAmbient => "sky-ambient",
            Self::Electric => "electric",
        }
    }
}

/// Strictly parses `extras.xr.lightMapRole` (`"sky-ambient" | "electric" | "combined"`).
pub fn try_parse_lightmap_role(raw: &str) -> Option<LightMapRole> {
    let mut norm = String::new();
    let mut prev_dash = false;
    for ch in raw.trim().to_ascii_lowercase().chars() {
        if ch.is_ascii_whitespace() || ch == '_' || ch == '-' {
            if !prev_dash && !norm.is_empty() {
                norm.push('-');
                prev_dash = true;
            }
        } else {
            norm.push(ch);
            prev_dash = false;
        }
    }
    if norm.ends_with('-') {
        norm.pop();
    }
    match norm.as_str() {
        "sky-ambient" | "skyambient" => Some(LightMapRole::SkyAmbient),
        "electric" => Some(LightMapRole::Electric),
        "combined" => Some(LightMapRole::Combined),
        _ => None,
    }
}

/// Parses `extras.xr.lightMapRole`, defaulting to [`LightMapRole::Combined`].
pub fn parse_lightmap_role(raw: Option<&str>) -> LightMapRole {
    raw.and_then(try_parse_lightmap_role).unwrap_or(LightMapRole::Combined)
}

/// Per-mood baked lightmap override (`material.extras.xr.lightMapMoods[mood]`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct LightMapMood3D {
    pub texture: String,
    #[serde(default = "default_one_u32")]
    pub tex_coord: u32,
    #[serde(default = "default_one")]
    pub intensity: f32,
}

/// Sanitizes a deserialized `lightMapMoods` map (max 16 entries, rejects empty/prototype keys and
/// empty texture URIs, clamps non-finite/negative `f32` intensities to `fallback` / `>= 0.0`).
pub fn sanitize_lightmap_moods(
    raw: std::collections::BTreeMap<String, LightMapMood3D>,
    fallback_intensity: f32,
) -> std::collections::BTreeMap<String, LightMapMood3D> {
    let fb = if fallback_intensity.is_finite() { fallback_intensity.max(0.0) } else { 1.0 };
    let mut out = std::collections::BTreeMap::new();
    for (k, mut v) in raw {
        if out.len() >= 16
            || k.is_empty()
            || matches!(k.as_str(), "__proto__" | "constructor" | "prototype")
            || v.texture.is_empty()
        {
            continue;
        }
        v.intensity = if v.intensity.is_finite() { v.intensity.max(0.0) } else { fb };
        out.insert(k, v);
    }
    out
}

/// Safely converts a JSON `f64` intensity into a finite non-negative `f32` (checking `is_finite`
/// *after* narrowing to `f32` so values > `f32::MAX` don't become `inf`).
pub fn sanitize_lightmap_intensity(raw: Option<f64>, fallback: f32) -> f32 {
    raw.map(|v| v as f32).filter(|v| v.is_finite()).map(|v| v.max(0.0)).unwrap_or(fallback)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Material3D {
    pub name: String,
    pub base_color: [f32; 4],
    pub metallic: f32,
    pub roughness: f32,
    pub double_sided: bool,
    #[serde(default)]
    pub base_color_texture: Option<String>,
    #[serde(default, skip_serializing_if = "is_zero_u32")]
    pub base_color_tex_coord: u32,
    #[serde(default)]
    pub metallic_roughness_texture: Option<String>,
    #[serde(default, skip_serializing_if = "is_zero_u32")]
    pub metallic_roughness_tex_coord: u32,
    #[serde(default)]
    pub normal_texture: Option<String>,
    #[serde(default, skip_serializing_if = "is_zero_u32")]
    pub normal_tex_coord: u32,
    #[serde(default = "default_one")]
    pub normal_scale: f32,
    #[serde(default)]
    pub emissive_factor: [f32; 3],
    /// Unscaled glTF `emissiveFactor` (before `KHR_materials_emissive_strength` scaling).
    #[serde(skip)]
    pub emissive_base_factor: Option<[f32; 3]>,
    /// glTF `KHR_materials_emissive_strength.emissiveStrength` scalar (defaults to 1.0).
    #[serde(default = "default_one")]
    pub emissive_strength: f32,
    #[serde(default)]
    pub emissive_texture: Option<String>,
    #[serde(default, skip_serializing_if = "is_zero_u32")]
    pub emissive_tex_coord: u32,
    #[serde(default)]
    pub occlusion_texture: Option<String>,
    #[serde(default, skip_serializing_if = "is_zero_u32")]
    pub occlusion_tex_coord: u32,
    #[serde(default = "default_one")]
    pub occlusion_strength: f32,
    /// Optional baked indirect lightmap data URI (`extensions.MOZ_lightmap`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lightmap_texture: Option<String>,
    /// UV channel index for `MOZ_lightmap` (defaults to `1` when `TEXCOORD_1` exists, else `0`).
    #[serde(default = "default_one_u32")]
    pub lightmap_tex_coord: u32,
    /// Linear multiplier for `MOZ_lightmap` diffuse indirect irradiance (`>= 0.0`, default `1.0`).
    #[serde(default = "default_one")]
    pub lightmap_intensity: f32,
    /// Decoupled solar-scrubbing lightmap role (`extras.xr.lightMapRole`, default `combined`).
    #[serde(default, skip_serializing_if = "LightMapRole::is_combined")]
    pub lightmap_role: LightMapRole,
    /// Optional per-mood lightmap overrides (`extras.xr.lightMapMoods`).
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub lightmap_moods: std::collections::BTreeMap<String, LightMapMood3D>,
    /// Optional additive electric lightmap (`extras.xr.lightMapElectric`), modulated with role `electric`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lightmap_electric: Option<LightMapMood3D>,
    #[serde(default)]
    pub clearcoat: f32,
    #[serde(default)]
    pub clearcoat_roughness: f32,
    #[serde(default)]
    pub transmission: f32,
    /// Index of refraction. Defaults to 1.5 (the glTF `KHR_materials_ior` default)
    /// on both deserialization and `Default::default()` so the two never disagree.
    #[serde(default = "default_ior")]
    pub ior: f32,
    #[serde(default)]
    pub thickness: f32,
    /// Explicit alpha-blending flag (`THREE.Material.transparent = true`).
    #[serde(default)]
    pub alpha_blend: bool,
    /// Alpha-tested cutout flag (`glTF alphaMode == "MASK"` / `THREE.Material.alphaTest > 0`).
    #[serde(default, skip_serializing_if = "is_false")]
    pub alpha_mask: bool,
    /// Alpha-test cutoff threshold (`[0.0, 1.0]`, glTF default `0.5`).
    #[serde(default = "default_half", skip_serializing_if = "is_default_half")]
    pub alpha_cutoff: f32,
    /// Optional explicit per-material environment map intensity (`extras.envMapIntensity`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub env_map_intensity: Option<f32>,
    /// Optional validated `extras.tsl` v1 node graph payload.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tsl: Option<serde_json::Value>,
}

/// Default index of refraction, shared by `serde` and `Default`.
fn default_ior() -> f32 {
    1.5
}

fn default_one() -> f32 {
    1.0
}

fn default_one_u32() -> u32 {
    1
}

fn default_half() -> f32 {
    0.5
}

fn is_zero_u32(v: &u32) -> bool {
    *v == 0
}

fn is_false(v: &bool) -> bool {
    !*v
}

fn is_default_half(v: &f32) -> bool {
    (*v - 0.5).abs() < 1e-6
}

impl Material3D {
    fn lookup_lightmap_mood(&self, key: &str) -> Option<(&str, u32, f32)> {
        let lower = key.to_ascii_lowercase();
        let entry = self.lightmap_moods.get(key).or_else(|| {
            self.lightmap_moods
                .iter()
                .find(|(k, _)| k.to_ascii_lowercase() == lower)
                .map(|(_, v)| v)
        })?;
        let intensity = if entry.intensity.is_finite() { entry.intensity.max(0.0) } else { 1.0 };
        Some((entry.texture.as_str(), entry.tex_coord, intensity))
    }

    /// Resolves the active `(texture_uri, tex_coord, intensity)` for `mood`, falling back to
    /// the base `MOZ_lightmap` when `mood` is `None`/empty/`off` or unlisted in `lightmap_moods`.
    pub fn resolve_lightmap(&self, mood: Option<&str>) -> Option<(&str, u32, f32)> {
        self.resolve_lightmap_with_candidates(mood, &[])
    }

    /// Resolves the active `(texture_uri, tex_coord, intensity)` for `mood`, checking prioritized
    /// solar-phase `candidates` when `mood` is `None`, empty, or a finite numeric hour (excluding
    /// explicit `"off"`/`"none"`/`"false"` and named moods) before falling back to base.
    pub fn resolve_lightmap_with_candidates(
        &self,
        mood: Option<&str>,
        candidates: &[&str],
    ) -> Option<(&str, u32, f32)> {
        let key = mood.map(str::trim).unwrap_or("");
        let lower = key.to_ascii_lowercase();
        if !matches!(lower.as_str(), "off" | "none" | "false") {
            let is_numeric = !key.is_empty() && key.parse::<f64>().is_ok_and(f64::is_finite);
            if key.is_empty() || is_numeric {
                for &cand in candidates {
                    if let Some(hit) = self.lookup_lightmap_mood(cand) {
                        return Some(hit);
                    }
                }
            }
            if !key.is_empty() {
                if let Some(hit) = self.lookup_lightmap_mood(key) {
                    return Some(hit);
                }
            }
        }
        let tex = self.lightmap_texture.as_deref()?;
        let intensity = if self.lightmap_intensity.is_finite() {
            self.lightmap_intensity.max(0.0)
        } else {
            1.0
        };
        Some((tex, self.lightmap_tex_coord, intensity))
    }
}

impl Default for Material3D {
    fn default() -> Self {
        Self {
            name: "DefaultMaterial".to_string(),
            base_color: [0.8, 0.8, 0.8, 1.0],
            metallic: 0.1,
            roughness: 0.5,
            double_sided: false,
            base_color_texture: None,
            base_color_tex_coord: 0,
            metallic_roughness_texture: None,
            metallic_roughness_tex_coord: 0,
            normal_texture: None,
            normal_tex_coord: 0,
            normal_scale: default_one(),
            emissive_factor: [0.0, 0.0, 0.0],
            emissive_base_factor: None,
            emissive_strength: default_one(),
            emissive_texture: None,
            emissive_tex_coord: 0,
            occlusion_texture: None,
            occlusion_tex_coord: 0,
            occlusion_strength: default_one(),
            lightmap_texture: None,
            lightmap_tex_coord: default_one_u32(),
            lightmap_intensity: default_one(),
            lightmap_role: LightMapRole::Combined,
            lightmap_moods: std::collections::BTreeMap::new(),
            lightmap_electric: None,
            clearcoat: 0.0,
            clearcoat_roughness: 0.0,
            transmission: 0.0,
            ior: default_ior(),
            thickness: 0.0,
            alpha_blend: false,
            alpha_mask: false,
            alpha_cutoff: default_half(),
            env_map_intensity: None,
            tsl: None,
        }
    }
}

/// Minimum automatic directional shadow normal bias (meters).
pub const MIN_AUTO_SHADOW_NORMAL_BIAS: f32 = 0.001;
/// Maximum automatic directional shadow normal bias (meters). Capped at 20 mm so
/// large architectural/outdoor lots (e.g. r = 28 m) stay below standard 44 mm
/// exterior doors and avoid sunlight leaking through closed doors and walls.
pub const MAX_AUTO_SHADOW_NORMAL_BIAS: f32 = 0.02;
/// Maximum explicit authored `extras.shadow.normalBias` (meters).
pub const MAX_EXPLICIT_SHADOW_NORMAL_BIAS: f32 = 0.2;

/// Computes a texel-scaled, bounded directional shadow `normalBias` in meters
/// (parity with Web `computeDirectionalShadowNormalBias`, iOS `RenderScalePolicy`,
/// and Android `RenderScalePolicy`).
pub fn compute_directional_shadow_normal_bias(
    frustum_half_extent: f32,
    map_size: u32,
    explicit_normal_bias: Option<f32>,
) -> f32 {
    if let Some(explicit) = explicit_normal_bias {
        if explicit.is_finite() {
            return explicit.clamp(0.0, MAX_EXPLICIT_SHADOW_NORMAL_BIAS);
        }
    }
    let half = if frustum_half_extent.is_finite() && frustum_half_extent > 0.0 {
        frustum_half_extent
    } else {
        1.0
    };
    let size = if map_size > 0 { map_size.clamp(256, 4096) as f32 } else { 1024.0 };
    let texel_size = (2.0 * half) / size;
    (texel_size * 0.85).clamp(MIN_AUTO_SHADOW_NORMAL_BIAS, MAX_AUTO_SHADOW_NORMAL_BIAS)
}

/// Returns `false` for all modes: depth PCF/PCSS is always used instead of VSM
/// to avoid Chebyshev light bleeding from distant occluders (e.g. tree canopies).
pub fn shadow_mode_uses_vsm(_mode: &str) -> bool {
    false
}

/// Returns the soft PCF filter radius in texels for a `shadow-maps` mode.
pub fn shadow_mode_pcf_radius(mode: &str) -> f32 {
    match mode.trim().to_ascii_lowercase().as_str() {
        "off" => 0.0,
        "pcf" => 1.0,
        "pcss" => 3.5,
        _ => 2.0,
    }
}

/// Default maximum simultaneous shadow-casting local punctual lights (`point` / `spot`).
pub const DEFAULT_MAX_LOCAL_SHADOW_LIGHTS: usize = 4;
/// Hard upper cap for `max-local-shadow-lights`.
pub const MAX_LOCAL_SHADOW_LIGHTS_LIMIT: usize = 16;
/// Score multiplier keeping currently active local shadow lights sticky across midpoints.
pub const LOCAL_SHADOW_HYSTERESIS_FACTOR: f64 = 1.25;

/// Clamps an integer `max-local-shadow-lights` count into `0..=16`.
pub fn clamp_max_local_shadow_lights(raw: i64) -> usize {
    if raw <= 0 {
        0
    } else {
        (raw as usize).min(MAX_LOCAL_SHADOW_LIGHTS_LIMIT)
    }
}

/// Clamps a floating-point `max-local-shadow-lights` count into `0..=16` (non-finite -> `4`).
pub fn clamp_max_local_shadow_lights_f64(raw: f64) -> usize {
    if !raw.is_finite() {
        return DEFAULT_MAX_LOCAL_SHADOW_LIGHTS;
    }
    if raw <= 0.0 {
        return 0;
    }
    (raw.round() as usize).min(MAX_LOCAL_SHADOW_LIGHTS_LIMIT)
}

/// Input descriptor for deterministic nearest-N local shadow light selection.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct LocalShadowLightCandidate {
    pub id: usize,
    pub position: [f64; 3],
    pub intensity: f64,
    pub range: f64,
    pub is_currently_active: bool,
}

/// Selects up to `max_count` local punctual lights (`point` / `spot`) to cast dynamic shadows
/// using inverse-distance intensity weighting with hysteresis (`1.25x` default) and deterministic
/// ascending `id` tie-breaking. Exact parity with Web `selectNearestShadowLights`, iOS
/// `RenderScalePolicy.selectNearestLocalShadowLights`, and Android `RenderScalePolicy`.
pub fn select_nearest_shadow_lights(
    candidates: &[LocalShadowLightCandidate],
    camera_pos: [f64; 3],
    max_count: usize,
    hysteresis: f64,
) -> Vec<usize> {
    let cap = max_count.min(MAX_LOCAL_SHADOW_LIGHTS_LIMIT);
    if cap == 0 || candidates.is_empty() {
        return Vec::new();
    }
    if candidates.len() <= cap {
        let mut ids: Vec<usize> = candidates.iter().map(|c| c.id).collect();
        ids.sort_unstable();
        return ids;
    }
    let hyst = if hysteresis.is_finite() && hysteresis >= 1.0 { hysteresis } else { 1.0 };
    let cx = if camera_pos[0].is_finite() { camera_pos[0] } else { 0.0 };
    let cy = if camera_pos[1].is_finite() { camera_pos[1] } else { 0.0 };
    let cz = if camera_pos[2].is_finite() { camera_pos[2] } else { 0.0 };

    let mut scored: Vec<(usize, bool, f64)> = candidates
        .iter()
        .map(|c| {
            let [px, py, pz] = c.position;
            let valid_pos = px.is_finite() && py.is_finite() && pz.is_finite();
            let raw_dist = if valid_pos {
                let dx = px - cx;
                let dy = py - cy;
                let dz = pz - cz;
                (dx * dx + dy * dy + dz * dz).sqrt()
            } else {
                f64::INFINITY
            };
            let dist = raw_dist.max(0.1);
            let eff_range = if c.range.is_finite() && c.range > 0.0 { c.range } else { 0.0 };
            let in_range = valid_pos && !(eff_range > 0.0 && raw_dist > eff_range * 2.5);
            let eff_int = (if c.intensity.is_finite() { c.intensity } else { 0.0 }).max(1e-3);
            let base = if valid_pos { eff_int / (dist * dist + 1.0) } else { 0.0 };
            let score = if c.is_currently_active { base * hyst } else { base };
            (c.id, in_range, score)
        })
        .collect();

    scored.sort_by(|a, b| {
        b.1.cmp(&a.1)
            .then_with(|| b.2.partial_cmp(&a.2).unwrap_or(std::cmp::Ordering::Equal))
            .then_with(|| a.0.cmp(&b.0))
    });
    scored.into_iter().take(cap).map(|(id, _, _)| id).collect()
}

/// Declarative rendering quality preset (parity with `<three-live quality="auto|low|medium|high|ultra">`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum QualityPreset {
    #[default]
    Auto,
    Low,
    Medium,
    High,
    Ultra,
}

impl QualityPreset {
    /// Returns the lowercase wire/attribute name for this preset.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Auto => "auto",
            Self::Low => "low",
            Self::Medium => "medium",
            Self::High => "high",
            Self::Ultra => "ultra",
        }
    }
}

/// Screen-space AO quality specified by [`QualityPresetConfig`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum QualityPresetAoQuality {
    Off,
    Low,
    Medium,
    High,
}

/// Resolved declarative quality preset table shared verbatim across Web, Rust, iOS, and Android.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct QualityPresetConfig {
    pub preset: QualityPreset,
    pub adaptive: bool,
    pub max_dpr: Option<f64>,
    pub shadow_map_size: Option<u32>,
    pub ao_quality: Option<QualityPresetAoQuality>,
    pub bloom: Option<bool>,
    pub mirror_resolution_scale: f64,
    pub mirror_max_samples: Option<u32>,
    pub mirror_max_bounces: Option<u32>,
    pub texture_anisotropy: Option<u32>,
    pub max_active_local_lights: Option<u32>,
    pub max_local_shadow_lights: Option<usize>,
    pub transmission_scale: f64,
}

/// Default declarative quality preset.
pub const DEFAULT_QUALITY_PRESET: QualityPreset = QualityPreset::Auto;
/// Default cap on simultaneous active non-shadow local punctual lights (`auto` / `medium`).
pub const DEFAULT_MAX_ACTIVE_LOCAL_LIGHTS: u32 = 16;
/// Hard upper cap for numeric `max-active-local-lights` overrides (`None` = unlimited).
pub const MAX_ACTIVE_LOCAL_LIGHTS_LIMIT: u32 = 128;
/// Punctual lights at or below this intensity are culled without consuming an active slot.
pub const LOCAL_LIGHT_MIN_INTENSITY: f64 = 1e-3;
/// Score multiplier keeping currently active local lights sticky across midpoints.
pub const LOCAL_LIGHT_HYSTERESIS_FACTOR: f64 = 1.25;
/// Minimum camera-cone view weight applied to lights directly behind the camera.
pub const LOCAL_LIGHT_REAR_WEIGHT: f64 = 0.15;

/// Parses a `quality` preset string (trimmed, ASCII case-insensitive; unknown -> [`QualityPreset::Auto`]).
pub fn parse_quality_preset(raw: &str) -> QualityPreset {
    match raw.trim().to_ascii_lowercase().as_str() {
        "low" => QualityPreset::Low,
        "medium" => QualityPreset::Medium,
        "high" => QualityPreset::High,
        "ultra" => QualityPreset::Ultra,
        _ => QualityPreset::Auto,
    }
}

/// Resolves the canonical [`QualityPresetConfig`] for `preset`.
pub fn resolve_quality_preset_config(preset: QualityPreset) -> QualityPresetConfig {
    match preset {
        QualityPreset::Auto => QualityPresetConfig {
            preset,
            adaptive: true,
            max_dpr: None,
            shadow_map_size: None,
            ao_quality: None,
            bloom: None,
            mirror_resolution_scale: 1.0,
            mirror_max_samples: None,
            mirror_max_bounces: None,
            texture_anisotropy: None,
            max_active_local_lights: Some(16),
            max_local_shadow_lights: None,
            transmission_scale: 1.0,
        },
        QualityPreset::Low => QualityPresetConfig {
            preset,
            adaptive: false,
            max_dpr: Some(1.0),
            shadow_map_size: Some(1024),
            ao_quality: Some(QualityPresetAoQuality::Off),
            bloom: Some(false),
            mirror_resolution_scale: 0.5,
            mirror_max_samples: Some(0),
            mirror_max_bounces: Some(1),
            texture_anisotropy: Some(2),
            max_active_local_lights: Some(8),
            max_local_shadow_lights: Some(1),
            transmission_scale: 0.5,
        },
        QualityPreset::Medium => QualityPresetConfig {
            preset,
            adaptive: true,
            max_dpr: Some(1.5),
            shadow_map_size: Some(2048),
            ao_quality: Some(QualityPresetAoQuality::Low),
            bloom: Some(true),
            mirror_resolution_scale: 0.75,
            mirror_max_samples: Some(2),
            mirror_max_bounces: Some(1),
            texture_anisotropy: Some(4),
            max_active_local_lights: Some(16),
            max_local_shadow_lights: Some(2),
            transmission_scale: 0.75,
        },
        QualityPreset::High => QualityPresetConfig {
            preset,
            adaptive: false,
            max_dpr: Some(2.0),
            shadow_map_size: Some(2048),
            ao_quality: Some(QualityPresetAoQuality::Medium),
            bloom: Some(true),
            mirror_resolution_scale: 1.0,
            mirror_max_samples: Some(4),
            mirror_max_bounces: Some(2),
            texture_anisotropy: Some(8),
            max_active_local_lights: Some(24),
            max_local_shadow_lights: Some(4),
            transmission_scale: 1.0,
        },
        QualityPreset::Ultra => QualityPresetConfig {
            preset,
            adaptive: false,
            max_dpr: None,
            shadow_map_size: Some(4096),
            ao_quality: Some(QualityPresetAoQuality::High),
            bloom: Some(true),
            mirror_resolution_scale: 1.0,
            mirror_max_samples: Some(4),
            mirror_max_bounces: Some(2),
            texture_anisotropy: Some(8),
            max_active_local_lights: None,
            max_local_shadow_lights: Some(8),
            transmission_scale: 1.0,
        },
    }
}

/// Clamps a numeric `max-active-local-lights` value into `0..=128`.
/// Negative or infinite values -> `None` (unlimited); `NaN` -> `Some(16)`.
pub fn clamp_max_active_local_lights(raw: f64) -> Option<u32> {
    if raw.is_nan() {
        return Some(DEFAULT_MAX_ACTIVE_LOCAL_LIGHTS);
    }
    if raw < 0.0 || !raw.is_finite() {
        return None;
    }
    Some((raw.round() as u32).min(MAX_ACTIVE_LOCAL_LIGHTS_LIMIT))
}

/// Parses `<three-live max-active-local-lights>`:
/// empty/`"auto"` -> `None` (inherit preset), `"unlimited"|"none"|"all"|"inf"|"infinity"` or any
/// finite negative number -> `Some(None)` (unlimited), finite `>= 0` -> `Some(Some(clamped))`.
pub fn parse_max_active_local_lights(raw: &str) -> Option<Option<u32>> {
    let v = raw.trim().to_ascii_lowercase();
    if v.is_empty() || v == "auto" {
        return None;
    }
    if matches!(v.as_str(), "unlimited" | "none" | "all" | "inf" | "infinity") {
        return Some(None);
    }
    let n: f64 = v.parse().ok()?;
    if !n.is_finite() {
        return None;
    }
    if n < 0.0 {
        Some(None)
    } else {
        Some(Some((n.round() as u32).min(MAX_ACTIVE_LOCAL_LIGHTS_LIMIT)))
    }
}

/// Extended candidate descriptor for [`select_active_local_lights_oriented`] with optional
/// spotlight cone orientation (`direction`, `cone_angle_rad`) for tight bounding-sphere culling.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct LocalLightCandidate {
    pub id: usize,
    pub position: [f64; 3],
    pub intensity: f64,
    pub range: f64,
    pub is_currently_active: bool,
    pub direction: Option<[f64; 3]>,
    pub cone_angle_rad: Option<f64>,
}

impl From<&LocalShadowLightCandidate> for LocalLightCandidate {
    fn from(c: &LocalShadowLightCandidate) -> Self {
        Self {
            id: c.id,
            position: c.position,
            intensity: c.intensity,
            range: c.range,
            is_currently_active: c.is_currently_active,
            direction: None,
            cone_angle_rad: None,
        }
    }
}

/// Selects up to `max_count` active local punctual lights by perceptual (`sqrt(intensity)`)
/// lit-volume-aware proximity (`d_edge^2 + 0.25 * d^2 + 0.5` when bounded, `d^2 + 1` when
/// unbounded) with `<= 1e-3` intensity culling, optional 6-plane frustum sphere / tight
/// spotlight-cone culling, optional forward camera-cone alignment weighting
/// (`0.15 + 0.85 * (0.5 + 0.5 * dot)^2`), sticky hysteresis (`1.25x` default), and
/// deterministic ascending `id` tie-breaking.
pub fn select_active_local_lights_oriented(
    candidates: &[LocalLightCandidate],
    camera_pos: [f64; 3],
    camera_forward: Option<[f64; 3]>,
    max_count: usize,
    frustum_planes: Option<&[[f64; 4]; 6]>,
    hysteresis: f64,
) -> Vec<usize> {
    if max_count == 0 || candidates.is_empty() {
        return Vec::new();
    }
    let hyst = if hysteresis.is_finite() && hysteresis >= 1.0 { hysteresis } else { 1.0 };
    let cx = if camera_pos[0].is_finite() { camera_pos[0] } else { 0.0 };
    let cy = if camera_pos[1].is_finite() { camera_pos[1] } else { 0.0 };
    let cz = if camera_pos[2].is_finite() { camera_pos[2] } else { 0.0 };
    let fwd_unit = camera_forward.and_then(|[fx, fy, fz]| {
        if !fx.is_finite() || !fy.is_finite() || !fz.is_finite() {
            return None;
        }
        let fl = (fx * fx + fy * fy + fz * fz).sqrt();
        if fl.is_finite() && fl > 1e-6 {
            Some([fx / fl, fy / fl, fz / fl])
        } else {
            None
        }
    });

    let mut scored: Vec<(usize, f64)> = candidates
        .iter()
        .filter_map(|c| {
            if !c.intensity.is_finite() || c.intensity <= LOCAL_LIGHT_MIN_INTENSITY {
                return None;
            }
            let [px, py, pz] = c.position;
            if !px.is_finite() || !py.is_finite() || !pz.is_finite() {
                return None;
            }
            let range = if c.range.is_finite() && c.range > 0.0 { c.range } else { 0.0 };
            let (mut sx, mut sy, mut sz, mut rad, mut has_cone) = (px, py, pz, range, false);
            if range > 0.0 {
                if let (Some([dx, dy, dz]), Some(angle)) = (c.direction, c.cone_angle_rad) {
                    if dx.is_finite()
                        && dy.is_finite()
                        && dz.is_finite()
                        && angle.is_finite()
                        && angle > 0.0
                        && angle < std::f64::consts::FRAC_PI_2
                    {
                        let dl = (dx * dx + dy * dy + dz * dz).sqrt();
                        if dl.is_finite() && dl > 1e-9 {
                            let a = angle.max(0.01);
                            let ca = a.cos();
                            let h = if a < std::f64::consts::FRAC_PI_4 {
                                range / (2.0 * ca)
                            } else {
                                range * ca
                            };
                            rad = if a < std::f64::consts::FRAC_PI_4 { h } else { range * a.sin() };
                            let inv = h / dl;
                            sx = px + dx * inv;
                            sy = py + dy * inv;
                            sz = pz + dz * inv;
                            has_cone = true;
                        }
                    }
                }
            }
            if let (Some(planes), true) = (frustum_planes, rad > 0.0) {
                for p in planes {
                    if p[0] * sx + p[1] * sy + p[2] * sz + p[3] < -rad {
                        return None;
                    }
                }
            }
            let vx = px - cx;
            let vy = py - cy;
            let vz = pz - cz;
            let raw_dist = (vx * vx + vy * vy + vz * vz).sqrt();
            let dist = raw_dist.max(0.1);
            let svx = sx - cx;
            let svy = sy - cy;
            let svz = sz - cz;
            let d_center =
                if has_cone { (svx * svx + svy * svy + svz * svz).sqrt() } else { raw_dist };
            let view_weight = if let Some([fx, fy, fz]) = fwd_unit {
                let mut f_dot = if raw_dist <= 1e-4 {
                    1.0
                } else {
                    ((fx * vx + fy * vy + fz * vz) / raw_dist).clamp(-1.0, 1.0)
                };
                if has_cone {
                    let c_dot = if d_center <= 1e-4 {
                        1.0
                    } else {
                        ((fx * svx + fy * svy + fz * svz) / d_center).clamp(-1.0, 1.0)
                    };
                    if c_dot > f_dot {
                        f_dot = c_dot;
                    }
                }
                let align = 0.5 + 0.5 * f_dot;
                LOCAL_LIGHT_REAR_WEIGHT + (1.0 - LOCAL_LIGHT_REAR_WEIGHT) * align * align
            } else {
                1.0
            };
            let denom = if rad > 0.0 {
                let d_edge = (d_center - rad).max(0.0);
                d_edge * d_edge + 0.25 * dist * dist + 0.5
            } else {
                dist * dist + 1.0
            };
            let base = (c.intensity.sqrt() / denom) * view_weight;
            let score = if c.is_currently_active { base * hyst } else { base };
            Some((c.id, score))
        })
        .collect();

    scored.sort_by(|a, b| {
        b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal).then_with(|| a.0.cmp(&b.0))
    });
    scored.into_iter().take(max_count).map(|(id, _)| id).collect()
}

/// Selects up to `max_count` active local punctual lights by perceptual (`sqrt(intensity)`)
/// lit-volume-aware proximity with `<= 1e-3` intensity culling, optional 6-plane normalized
/// frustum sphere culling (`nx*x + ny*y + nz*z + d >= -range`), sticky hysteresis (`1.25x`
/// default), and deterministic ascending `id` tie-breaking.
pub fn select_active_local_lights(
    candidates: &[LocalShadowLightCandidate],
    camera_pos: [f64; 3],
    max_count: usize,
    frustum_planes: Option<&[[f64; 4]; 6]>,
    hysteresis: f64,
) -> Vec<usize> {
    let extended: Vec<LocalLightCandidate> =
        candidates.iter().map(LocalLightCandidate::from).collect();
    select_active_local_lights_oriented(
        &extended,
        camera_pos,
        None,
        max_count,
        frustum_planes,
        hysteresis,
    )
}

/// Punctual light shadow-map parameters (`extras.shadow`).
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
pub struct LightShadowConfig {
    #[serde(default = "default_true")]
    pub cast: bool,
    #[serde(default = "default_shadow_map_size", rename = "mapSize", alias = "map_size")]
    pub map_size: u32,
    #[serde(default = "default_shadow_bias")]
    pub bias: f32,
    #[serde(default = "default_shadow_normal_bias", rename = "normalBias", alias = "normal_bias")]
    pub normal_bias: f32,
    #[serde(default = "default_shadow_radius")]
    pub radius: f32,
    #[serde(default = "default_shadow_light_size", rename = "lightSize", alias = "light_size")]
    pub light_size: f32,
}

fn default_shadow_map_size() -> u32 {
    1024
}

fn default_shadow_bias() -> f32 {
    -0.0005
}

fn default_shadow_normal_bias() -> f32 {
    0.015
}

fn default_shadow_radius() -> f32 {
    1.5
}

fn default_shadow_light_size() -> f32 {
    0.15
}

impl Default for LightShadowConfig {
    fn default() -> Self {
        Self {
            cast: true,
            map_size: default_shadow_map_size(),
            bias: default_shadow_bias(),
            normal_bias: default_shadow_normal_bias(),
            radius: default_shadow_radius(),
            light_size: default_shadow_light_size(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Light3D {
    #[serde(alias = "type")]
    pub light_type: String, // "ambient", "directional", "point", "spot", "hemisphere"
    #[serde(default = "unit_scale")]
    pub color: [f32; 3],
    #[serde(default, alias = "groundColor", skip_serializing_if = "Option::is_none")]
    pub ground_color: Option<[f32; 3]>,
    #[serde(default = "default_one")]
    pub intensity: f32,
    #[serde(default)]
    pub position: [f32; 3],
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub direction: Option<[f32; 3]>,
    #[serde(default)]
    pub range: f32,
    #[serde(default, alias = "innerConeAngle")]
    pub inner_cone_angle: f32,
    #[serde(default, alias = "outerConeAngle")]
    pub outer_cone_angle: f32,
    #[serde(
        default,
        rename = "nodeIndex",
        alias = "node_index",
        skip_serializing_if = "Option::is_none"
    )]
    pub node_index: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shadow: Option<LightShadowConfig>,
    /// Optional distance decay exponent (`0..4`; `None` uses default quadratic falloff).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub decay: Option<f32>,
    /// Optional `RectAreaLight` panel width (`extras.rectAreaLight.width`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rect_width: Option<f32>,
    /// Optional `RectAreaLight` panel height (`extras.rectAreaLight.height`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rect_height: Option<f32>,
    /// Optional light role string (`extras.xr.role` / `lighting.role` / `lightRole`, e.g. `"pendant"`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub role: Option<String>,
    /// Per-mood declarative light overrides (`light.userData.xr.moods`, normalized lowercase keys).
    #[serde(
        default,
        rename = "moodOverrides",
        alias = "mood_overrides",
        skip_serializing_if = "BTreeMap::is_empty"
    )]
    pub mood_overrides: BTreeMap<String, MoodLightOverride>,
}

impl Default for Light3D {
    fn default() -> Self {
        Self {
            light_type: "directional".to_string(),
            color: [1.0, 1.0, 1.0],
            ground_color: None,
            intensity: 1.0,
            position: [0.0, 0.0, 0.0],
            direction: None,
            range: 0.0,
            inner_cone_angle: 0.0,
            outer_cone_angle: 0.0,
            node_index: None,
            shadow: None,
            decay: None,
            rect_width: None,
            rect_height: None,
            role: None,
            mood_overrides: BTreeMap::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CameraConfig {
    pub fov: f32,
    pub position: [f32; 3],
    pub target: [f32; 3],
}

fn unit_scale() -> [f32; 3] {
    [1.0, 1.0, 1.0]
}

#[cfg(test)]
mod quality_preset_tests {
    use super::*;

    #[test]
    fn quality_preset_table_matches_cross_platform_contract() {
        assert_eq!(parse_quality_preset(" LOW "), QualityPreset::Low);
        assert_eq!(parse_quality_preset("Medium"), QualityPreset::Medium);
        assert_eq!(parse_quality_preset("HIGH"), QualityPreset::High);
        assert_eq!(parse_quality_preset("ultra"), QualityPreset::Ultra);
        assert_eq!(parse_quality_preset("unknown"), QualityPreset::Auto);

        let auto = resolve_quality_preset_config(QualityPreset::Auto);
        assert!(auto.adaptive);
        assert_eq!(auto.max_active_local_lights, Some(16));
        assert_eq!(auto.mirror_resolution_scale, 1.0);
        assert_eq!(auto.transmission_scale, 1.0);

        let low = resolve_quality_preset_config(QualityPreset::Low);
        assert!(!low.adaptive);
        assert_eq!(low.max_dpr, Some(1.0));
        assert_eq!(low.shadow_map_size, Some(1024));
        assert_eq!(low.ao_quality, Some(QualityPresetAoQuality::Off));
        assert_eq!(low.bloom, Some(false));
        assert_eq!(low.mirror_resolution_scale, 0.5);
        assert_eq!(low.mirror_max_samples, Some(0));
        assert_eq!(low.mirror_max_bounces, Some(1));
        assert_eq!(low.texture_anisotropy, Some(2));
        assert_eq!(low.max_active_local_lights, Some(8));
        assert_eq!(low.max_local_shadow_lights, Some(1));
        assert_eq!(low.transmission_scale, 0.5);

        let med = resolve_quality_preset_config(QualityPreset::Medium);
        assert!(med.adaptive);
        assert_eq!(med.max_dpr, Some(1.5));
        assert_eq!(med.shadow_map_size, Some(2048));
        assert_eq!(med.ao_quality, Some(QualityPresetAoQuality::Low));
        assert_eq!(med.mirror_resolution_scale, 0.75);
        assert_eq!(med.mirror_max_samples, Some(2));
        assert_eq!(med.mirror_max_bounces, Some(1));
        assert_eq!(med.texture_anisotropy, Some(4));
        assert_eq!(med.max_active_local_lights, Some(16));
        assert_eq!(med.max_local_shadow_lights, Some(2));
        assert_eq!(med.transmission_scale, 0.75);

        let high = resolve_quality_preset_config(QualityPreset::High);
        assert!(!high.adaptive);
        assert_eq!(high.max_dpr, Some(2.0));
        assert_eq!(high.ao_quality, Some(QualityPresetAoQuality::Medium));
        assert_eq!(high.mirror_max_samples, Some(4));
        assert_eq!(high.mirror_max_bounces, Some(2));
        assert_eq!(high.max_active_local_lights, Some(24));
        assert_eq!(high.max_local_shadow_lights, Some(4));

        let ultra = resolve_quality_preset_config(QualityPreset::Ultra);
        assert!(!ultra.adaptive);
        assert_eq!(ultra.max_dpr, None);
        assert_eq!(ultra.shadow_map_size, Some(4096));
        assert_eq!(ultra.ao_quality, Some(QualityPresetAoQuality::High));
        assert_eq!(ultra.max_active_local_lights, None);
        assert_eq!(ultra.max_local_shadow_lights, Some(8));

        assert_eq!(parse_max_active_local_lights("auto"), None);
        assert_eq!(parse_max_active_local_lights("unlimited"), Some(None));
        assert_eq!(parse_max_active_local_lights("-1"), Some(None));
        assert_eq!(parse_max_active_local_lights("-5"), Some(None));
        assert_eq!(parse_max_active_local_lights("250"), Some(Some(128)));
        assert_eq!(parse_max_active_local_lights("0"), Some(Some(0)));
        assert_eq!(clamp_max_active_local_lights(f64::NAN), Some(16));
        assert_eq!(clamp_max_active_local_lights(f64::INFINITY), None);
        assert_eq!(clamp_max_active_local_lights(-1.0), None);
        // Ensure f32 daytime lamp floor (0.001_f32) is culled without f32->f64 widening drift.
        assert!(0.001_f32 <= LOCAL_LIGHT_MIN_INTENSITY as f32);
    }

    #[test]
    fn select_active_local_lights_culls_and_applies_hysteresis() {
        let planes: [[f64; 4]; 6] = [
            [1.0, 0.0, 0.0, 10.0],
            [-1.0, 0.0, 0.0, 10.0],
            [0.0, 1.0, 0.0, 10.0],
            [0.0, -1.0, 0.0, 10.0],
            [0.0, 0.0, -1.0, 0.0], // z <= 0 is in front of camera
            [0.0, 0.0, 1.0, 50.0],
        ];
        let cands = vec![
            LocalShadowLightCandidate {
                id: 1,
                position: [0.0, 0.0, -2.0],
                intensity: 0.001, // culled (<= 1e-3)
                range: 5.0,
                is_currently_active: false,
            },
            LocalShadowLightCandidate {
                id: 2,
                position: [0.0, 0.0, 8.0], // strictly behind near plane beyond range
                intensity: 100.0,
                range: 3.0,
                is_currently_active: false,
            },
            LocalShadowLightCandidate {
                id: 3,
                position: [0.0, 0.0, 8.0], // unbounded range -> kept
                intensity: 10.0,
                range: 0.0,
                is_currently_active: false,
            },
            LocalShadowLightCandidate {
                id: 4,
                position: [0.0, 0.0, -3.0], // d=3, base=1.0, active -> 1.25
                intensity: 10.0,
                range: 5.0,
                is_currently_active: true,
            },
            LocalShadowLightCandidate {
                id: 5,
                position: [0.0, 0.0, -3.0], // d=3, base=1.1 -> loses to sticky 4
                intensity: 11.0,
                range: 5.0,
                is_currently_active: false,
            },
        ];
        assert_eq!(
            select_active_local_lights(
                &cands,
                [0.0, 0.0, 0.0],
                2,
                Some(&planes),
                LOCAL_LIGHT_HYSTERESIS_FACTOR
            ),
            vec![4, 5]
        );
        assert_eq!(
            select_active_local_lights(
                &cands,
                [0.0, 0.0, 0.0],
                10,
                Some(&planes),
                LOCAL_LIGHT_HYSTERESIS_FACTOR
            ),
            vec![4, 5, 3]
        );
        assert!(select_active_local_lights(&cands, [0.0, 0.0, 0.0], 0, None, 1.25).is_empty());
    }

    #[test]
    fn select_active_local_lights_oriented_prefers_forward_and_culls_tight_spot_cone() {
        let planes: [[f64; 4]; 6] = [
            [0.866_025_403_784_438_6, 0.0, -0.5, 0.0],
            [-0.866_025_403_784_438_6, 0.0, -0.5, 0.0],
            [0.0, 0.866_025_403_784_438_6, -0.5, 0.0],
            [0.0, -0.866_025_403_784_438_6, -0.5, 0.0],
            [0.0, 0.0, -1.0, -0.5],
            [0.0, 0.0, 1.0, 40.0],
        ];
        let fwd = Some([0.0, 0.0, -1.0]);
        // Equal-distance behind-vs-forward check isolates camera_forward weighting cleanly.
        let fwd_split = [
            LocalLightCandidate {
                id: 1,
                position: [0.0, 0.0, 3.0],
                intensity: 12.0,
                range: 8.0,
                is_currently_active: false,
                direction: None,
                cone_angle_rad: None,
            },
            LocalLightCandidate {
                id: 2,
                position: [0.0, 0.0, -3.0],
                intensity: 5.0,
                range: 8.0,
                is_currently_active: false,
                direction: None,
                cone_angle_rad: None,
            },
        ];
        assert_eq!(
            select_active_local_lights_oriented(
                &fwd_split,
                [0.0, 0.0, 0.0],
                None,
                1,
                Some(&planes),
                LOCAL_LIGHT_HYSTERESIS_FACTOR
            ),
            vec![1]
        );
        assert_eq!(
            select_active_local_lights_oriented(
                &fwd_split,
                [0.0, 0.0, 0.0],
                fwd,
                1,
                Some(&planes),
                LOCAL_LIGHT_HYSTERESIS_FACTOR
            ),
            vec![2]
        );

        let dusk_repro = [
            LocalLightCandidate {
                id: 1,
                position: [3.0, 0.0, 4.0],
                intensity: 5.0,
                range: 8.0,
                is_currently_active: false,
                direction: None,
                cone_angle_rad: None,
            },
            LocalLightCandidate {
                id: 2,
                position: [0.654, 0.0, -1.35],
                intensity: 0.3,
                range: 2.0,
                is_currently_active: false,
                direction: None,
                cone_angle_rad: None,
            },
        ];
        assert_eq!(
            select_active_local_lights_oriented(
                &dusk_repro,
                [0.0, 0.0, 0.0],
                fwd,
                1,
                Some(&planes),
                LOCAL_LIGHT_HYSTERESIS_FACTOR
            ),
            vec![2]
        );

        let deg25 = 25.0_f64.to_radians();
        let spots = [
            LocalLightCandidate {
                id: 10,
                position: [0.0, 0.0, 0.2],
                intensity: 50.0,
                range: 8.0,
                is_currently_active: false,
                direction: Some([0.0, 0.0, 1.0]),
                cone_angle_rad: Some(deg25),
            },
            LocalLightCandidate {
                id: 11,
                position: [5.0, 0.0, -2.0],
                intensity: 50.0,
                range: 8.0,
                is_currently_active: false,
                direction: Some([1.0, 0.0, 0.0]),
                cone_angle_rad: Some(deg25),
            },
            LocalLightCandidate {
                id: 12,
                position: [0.0, 0.0, 2.0],
                intensity: 5.0,
                range: 8.0,
                is_currently_active: false,
                direction: Some([0.0, 0.0, -1.0]),
                cone_angle_rad: Some(deg25),
            },
            LocalLightCandidate {
                id: 13,
                position: [0.0, 0.0, 2.0],
                intensity: 10.0,
                range: 8.0,
                is_currently_active: false,
                direction: Some([0.0, 0.0, 1.0]),
                cone_angle_rad: Some(std::f64::consts::FRAC_PI_4 + 1e-6),
            },
            LocalLightCandidate {
                id: 14,
                position: [0.0, 0.0, 2.0],
                intensity: 10.0,
                range: 8.0,
                is_currently_active: false,
                direction: Some([0.0, 0.0, 1.0]),
                cone_angle_rad: Some(std::f64::consts::FRAC_PI_2),
            },
        ];
        assert_eq!(
            select_active_local_lights_oriented(
                &spots,
                [0.0, 0.0, 0.0],
                fwd,
                10,
                Some(&planes),
                LOCAL_LIGHT_HYSTERESIS_FACTOR
            ),
            vec![12, 14]
        );
    }

    #[test]
    fn select_active_local_lights_perceptual_and_lit_volume_scoring() {
        let fwd = Some([0.0, 0.0, -1.0]);

        // 1. Nearby low-intensity short-range accent beats distant bright floodlight (both in front).
        let accent_vs_flood = [
            LocalLightCandidate {
                id: 101,
                position: [0.0, 0.0, -8.0],
                intensity: 6.0,
                range: 6.0,
                is_currently_active: false,
                direction: None,
                cone_angle_rad: None,
            },
            LocalLightCandidate {
                id: 102,
                position: [0.0, 0.0, -2.0],
                intensity: 0.4,
                range: 2.0,
                is_currently_active: false,
                direction: None,
                cone_angle_rad: None,
            },
        ];
        assert_eq!(
            select_active_local_lights_oriented(
                &accent_vs_flood,
                [0.0, 0.0, 0.0],
                fwd,
                1,
                None,
                LOCAL_LIGHT_HYSTERESIS_FACTOR
            ),
            vec![102]
        );

        // 2. Equal-distance / equal-range lights still rank by brightness.
        let equal_dist = [
            LocalLightCandidate {
                id: 201,
                position: [0.0, 0.0, -3.0],
                intensity: 0.5,
                range: 5.0,
                is_currently_active: false,
                direction: None,
                cone_angle_rad: None,
            },
            LocalLightCandidate {
                id: 202,
                position: [0.0, 0.0, -3.0],
                intensity: 5.0,
                range: 5.0,
                is_currently_active: false,
                direction: None,
                cone_angle_rad: None,
            },
        ];
        assert_eq!(
            select_active_local_lights_oriented(
                &equal_dist,
                [0.0, 0.0, 0.0],
                fwd,
                2,
                None,
                LOCAL_LIGHT_HYSTERESIS_FACTOR
            ),
            vec![202, 201]
        );

        // 3. Infinite-range (range = 0) light does not unfairly beat a nearby bounded light
        //    whose lit volume contains the camera.
        let unbounded_vs_bounded = [
            LocalLightCandidate {
                id: 301,
                position: [0.0, 0.0, -2.0],
                intensity: 2.0,
                range: 0.0,
                is_currently_active: false,
                direction: None,
                cone_angle_rad: None,
            },
            LocalLightCandidate {
                id: 302,
                position: [0.0, 0.0, -2.0],
                intensity: 0.5,
                range: 3.0,
                is_currently_active: false,
                direction: None,
                cone_angle_rad: None,
            },
        ];
        assert_eq!(
            select_active_local_lights_oriented(
                &unbounded_vs_bounded,
                [0.0, 0.0, 0.0],
                fwd,
                2,
                None,
                LOCAL_LIGHT_HYSTERESIS_FACTOR
            ),
            vec![302, 301]
        );
    }
}
