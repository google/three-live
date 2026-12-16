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
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SolarConfig {
    pub latitude: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub longitude: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub date: Option<String>,
    #[serde(default, rename = "timeOfDay", skip_serializing_if = "Option::is_none")]
    pub time_of_day: Option<f64>,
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

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Material3D {
    pub name: String,
    pub base_color: [f32; 4],
    pub metallic: f32,
    pub roughness: f32,
    pub double_sided: bool,
    #[serde(default)]
    pub base_color_texture: Option<String>,
    #[serde(default)]
    pub metallic_roughness_texture: Option<String>,
    #[serde(default)]
    pub normal_texture: Option<String>,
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
    #[serde(default)]
    pub occlusion_texture: Option<String>,
    #[serde(default = "default_one")]
    pub occlusion_strength: f32,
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

impl Default for Material3D {
    fn default() -> Self {
        Self {
            name: "DefaultMaterial".to_string(),
            base_color: [0.8, 0.8, 0.8, 1.0],
            metallic: 0.1,
            roughness: 0.5,
            double_sided: true,
            base_color_texture: None,
            metallic_roughness_texture: None,
            normal_texture: None,
            normal_scale: default_one(),
            emissive_factor: [0.0, 0.0, 0.0],
            emissive_base_factor: None,
            emissive_strength: default_one(),
            emissive_texture: None,
            occlusion_texture: None,
            occlusion_strength: default_one(),
            clearcoat: 0.0,
            clearcoat_roughness: 0.0,
            transmission: 0.0,
            ior: default_ior(),
            thickness: 0.0,
            alpha_blend: false,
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
