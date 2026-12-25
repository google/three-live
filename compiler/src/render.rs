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

//! Pure-Rust Headless PBR Software Rasterizer, 4-Up Quad Contact Sheet,
//! Temporal Filmstrip PNG, and Animated GIF89a Encoder (`three-live-cli render`).

use crate::scene::{CameraConfig, Light3D, Material3D, SceneGraph};
use crate::spatial_lint::{
    compute_effective_node_visibility, compute_node_world_aabbs, compute_node_world_matrices,
    mat4_look_at, mat4_mul, mat4_perspective, mat4_transform_point, mat4_transform_vec4, WorldAABB,
};
use crate::usdz::calculate_crc32;

/// Camera / viewport selection for headless rendering.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RenderViewMode {
    Camera,
    Front,
    Back,
    Top,
    Right,
    Left,
    Iso,
    Quad,
}

/// Default sampler anisotropy cap (parity with `<three-live texture-anisotropy="8">`).
pub const DEFAULT_TEXTURE_ANISOTROPY: u32 = 8;
/// Minimum sampler anisotropy cap (`1` disables anisotropic filtering).
pub const MIN_TEXTURE_ANISOTROPY: u32 = 1;
/// Maximum sampler anisotropy cap across Web, iOS, and Android.
pub const MAX_TEXTURE_ANISOTROPY: u32 = 16;

/// Clamps a requested texture anisotropy value to `[1, 16]`, defaulting to `8` for non-finite/non-positive values.
pub fn clamp_texture_anisotropy(raw: f64) -> u32 {
    if !raw.is_finite() || raw <= 0.0 {
        return DEFAULT_TEXTURE_ANISOTROPY;
    }
    raw.clamp(MIN_TEXTURE_ANISOTROPY as f64, MAX_TEXTURE_ANISOTROPY as f64).round() as u32
}

/// Computes the effective anisotropy given a requested cap and device maximum.
pub fn effective_texture_anisotropy(requested: u32, device_max: u32) -> u32 {
    let req = clamp_texture_anisotropy(requested as f64);
    let max_cap = device_max.clamp(MIN_TEXTURE_ANISOTROPY, MAX_TEXTURE_ANISOTROPY);
    req.min(max_cap)
}

/// Returns `true` when glTF 2.0 sampler filter codes are mipmapped linear (anisotropy-eligible).
/// glTF codes: `9729` (`LINEAR`), `9985` (`LINEAR_MIPMAP_NEAREST`), `9986` (`NEAREST_MIPMAP_LINEAR`), `9987` (`LINEAR_MIPMAP_LINEAR`).
pub fn is_anisotropy_eligible_sampler(min_filter: u32, mag_filter: u32) -> bool {
    mag_filter == 9729 && matches!(min_filter, 9985 | 9986 | 9987)
}

/// Options for rendering a single frame or quad contact sheet.
#[derive(Debug, Clone)]
pub struct RenderOptions {
    pub width: u32,
    pub height: u32,
    pub view: RenderViewMode,
    pub show_grid: bool,
    pub show_annotations: bool,
    pub label_override: Option<String>,
    /// Optional time-of-day mood preset (`dawn`, `morning`, `noon`, `golden-hour`, `dusk`,
    /// `night`, or numeric hour `0..24`) applied via `daylight::apply_daylight_to_scene`.
    pub mood: Option<String>,
    /// Compass sun azimuth in degrees (default `145.0`).
    pub sun_azimuth_deg: f64,
    /// Policy for automatic daylight-dependent lamp switching (`auto`, `all-punctual`, `on`, `off`).
    pub daylight_lamps: crate::daylight::DaylightLampsMode,
    /// Maximum sampler anisotropy cap (`1..=16`, default `8`; parity with `<three-live texture-anisotropy>`).
    pub texture_anisotropy: u32,
    /// Reserved cap for simultaneous shadow-casting local punctual lights (`0..=16`, default `4`;
    /// parity with `<three-live max-local-shadow-lights>` — the CPU software rasterizer does not
    /// yet render dynamic local shadow maps).
    pub max_local_shadow_lights: usize,
    /// Declarative quality preset (`auto`, `low`, `medium`, `high`, `ultra`; parity with
    /// `<three-live quality>` — CLI `render --quality` derives `max_active_local_lights`,
    /// `texture_anisotropy`, and `max_local_shadow_lights` from the shared table).
    pub quality: crate::scene::QualityPreset,
    /// Maximum simultaneous active non-shadow local punctual lights (`None` = unlimited, default
    /// `Some(16)`; enforced via [`select_active_local_lights`] in [`render_scene_rgba_filtered`]
    /// alongside `<= LOCAL_LIGHT_MIN_INTENSITY as f32` intensity culling in the software shader).
    pub max_active_local_lights: Option<u32>,
}

impl Default for RenderOptions {
    fn default() -> Self {
        Self {
            width: 512,
            height: 512,
            view: RenderViewMode::Quad,
            show_grid: false,
            show_annotations: false,
            label_override: None,
            mood: None,
            sun_azimuth_deg: 145.0,
            daylight_lamps: crate::daylight::DaylightLampsMode::Auto,
            texture_anisotropy: DEFAULT_TEXTURE_ANISOTROPY,
            max_local_shadow_lights: crate::scene::DEFAULT_MAX_LOCAL_SHADOW_LIGHTS,
            quality: crate::scene::DEFAULT_QUALITY_PRESET,
            max_active_local_lights: Some(crate::scene::DEFAULT_MAX_ACTIVE_LOCAL_LIGHTS),
        }
    }
}

/// Hard upper bound (in pixels) for supersampled frame capture (`--scale` / `toBlob` / `toDataURL`).
pub const MAX_CAPTURE_DIMENSION: u32 = 4096;

/// Resolves even, aspect-preserving output dimensions for supersampled frame capture, matching
/// Web `resolveCaptureDimensions`, iOS `XRFrameCapture.resolvePhotoDimensions`, and Android
/// `PhotoCaptureDimensions.resolve`.
///
/// Explicit `width`/`height` override `scale`. Non-finite or `<= 0` inputs fall back cleanly
/// (`scale -> 1.0`, ignored invalid overrides). Results are clamped proportionally to
/// `min(max_dimension, device_max, MAX_CAPTURE_DIMENSION)` (even, `>= 2`).
pub fn resolve_capture_dimensions(
    base_w: u32,
    base_h: u32,
    scale: Option<f64>,
    width: Option<u32>,
    height: Option<u32>,
    max_dimension: Option<u32>,
    device_max: Option<u32>,
) -> (u32, u32) {
    let cap_raw = max_dimension
        .filter(|&v| v > 0)
        .unwrap_or(MAX_CAPTURE_DIMENSION)
        .min(device_max.filter(|&v| v > 0).unwrap_or(MAX_CAPTURE_DIMENSION))
        .min(MAX_CAPTURE_DIMENSION);
    let cap = (cap_raw & !1).max(2);
    let bw = (if base_w > 0 { base_w } else { 512 }) as f64;
    let bh = (if base_h > 0 { base_h } else { 512 }) as f64;
    let base_max = bw.max(bh);
    let rw = bw / base_max;
    let rh = bh / base_max;
    let cap_f = cap as f64;
    let ow = width.filter(|&v| v > 0).map(|v| v as f64);
    let oh = height.filter(|&v| v > 0).map(|v| v as f64);
    let (mut w, mut h) = match (ow, oh) {
        (Some(w), Some(h)) => (w, h),
        (Some(w), None) => {
            let h = if rw > 0.0 { (w / rw) * rh } else { cap_f };
            if h.is_finite() {
                (w, h)
            } else {
                (rw * cap_f, rh * cap_f)
            }
        }
        (None, Some(h)) => {
            let w = if rh > 0.0 { (h / rh) * rw } else { cap_f };
            if w.is_finite() {
                (w, h)
            } else {
                (rw * cap_f, rh * cap_f)
            }
        }
        (None, None) => {
            let raw_s = scale.filter(|v| v.is_finite() && *v > 0.0).unwrap_or(1.0);
            let s = raw_s.min(cap_f / base_max);
            (bw * s, bh * s)
        }
    };
    let longest = w.max(h);
    if !longest.is_finite() {
        w = rw * cap_f;
        h = rh * cap_f;
    } else if longest > cap_f {
        let k = cap_f / longest;
        w *= k;
        h *= k;
    }
    let to_even = |v: f64| -> u32 {
        let c = v.clamp(2.0, cap_f);
        (((c / 2.0).round() as u32) * 2).clamp(2, cap)
    };
    (to_even(w), to_even(h))
}

/// Optional world-space section clip planes (`clip_min_a <= a <= clip_a`)
/// and named layer/group filter applied during headless rendering
/// (`--clip-x/y/z`, `--clip-min-x/y/z`, `--section-box`, `--layers`).
#[derive(Debug, Clone, Default)]
pub struct RenderSliceFilter {
    pub clip_min_x: Option<f32>,
    pub clip_x: Option<f32>,
    pub clip_min_y: Option<f32>,
    pub clip_y: Option<f32>,
    pub clip_min_z: Option<f32>,
    pub clip_z: Option<f32>,
    pub layers: Vec<String>,
}

impl RenderSliceFilter {
    pub fn has_clips(&self) -> bool {
        self.clip_min_x.is_some()
            || self.clip_x.is_some()
            || self.clip_min_y.is_some()
            || self.clip_y.is_some()
            || self.clip_min_z.is_some()
            || self.clip_z.is_some()
    }

    /// Validates that every clip bound is finite and every min/max pair is strictly ordered (`min < max`).
    pub fn validate(&self) -> Result<(), String> {
        for (axis, lo, hi) in [
            ("X", self.clip_min_x, self.clip_x),
            ("Y", self.clip_min_y, self.clip_y),
            ("Z", self.clip_min_z, self.clip_z),
        ] {
            if let Some(v) = lo {
                if !v.is_finite() {
                    return Err(format!("Invalid clip_min_{}: must be a finite number", axis));
                }
            }
            if let Some(v) = hi {
                if !v.is_finite() {
                    return Err(format!("Invalid clip_{}: must be a finite number", axis));
                }
            }
            if let (Some(a), Some(b)) = (lo, hi) {
                if a >= b {
                    return Err(format!(
                        "Invalid {axis} clip bounds: min ({a}) must be strictly less than max ({b})"
                    ));
                }
            }
        }
        Ok(())
    }

    /// Tightens (intersects) this filter's 6 clip bounds with an axis-aligned `[min, max]` box.
    /// Leaves `self` unchanged if `self` or the intersected bounds are invalid.
    pub fn intersect_box(&mut self, min: [f32; 3], max: [f32; 3]) -> Result<(), String> {
        self.validate()?;
        let mut next = self.clone();
        let clamp_axis = |axis: &str,
                          lo: &mut Option<f32>,
                          hi: &mut Option<f32>,
                          a: f32,
                          b: f32|
         -> Result<(), String> {
            if !a.is_finite() || !b.is_finite() {
                return Err(format!("Invalid sectionBox {axis} bounds: must be finite numbers"));
            }
            if a >= b {
                return Err(format!(
                    "Invalid sectionBox {axis} bounds: min ({a}) must be strictly less than max ({b})"
                ));
            }
            *lo = Some(lo.map_or(a, |prev| prev.max(a)));
            *hi = Some(hi.map_or(b, |prev| prev.min(b)));
            Ok(())
        };
        clamp_axis("X", &mut next.clip_min_x, &mut next.clip_x, min[0], max[0])?;
        clamp_axis("Y", &mut next.clip_min_y, &mut next.clip_y, min[1], max[1])?;
        clamp_axis("Z", &mut next.clip_min_z, &mut next.clip_z, min[2], max[2])?;
        next.validate()?;
        *self = next;
        Ok(())
    }

    /// Returns `true` if `aabb` overlaps the active 6-plane clip volume.
    pub fn intersects_aabb(&self, aabb: &WorldAABB) -> bool {
        if self.clip_min_x.is_some_and(|lo| aabb.max[0] < lo) {
            return false;
        }
        if self.clip_x.is_some_and(|hi| aabb.min[0] > hi) {
            return false;
        }
        if self.clip_min_y.is_some_and(|lo| aabb.max[1] < lo) {
            return false;
        }
        if self.clip_y.is_some_and(|hi| aabb.min[1] > hi) {
            return false;
        }
        if self.clip_min_z.is_some_and(|lo| aabb.max[2] < lo) {
            return false;
        }
        if self.clip_z.is_some_and(|hi| aabb.min[2] > hi) {
            return false;
        }
        true
    }
}

/// Returns true if node `node_idx` belongs to one of the requested `layers`
/// (case-insensitive match against `node.name`, `node.xr_traits["layer"]`, or
/// any ancestor node's name/layer). Returns `true` when `layers` is empty.
pub fn node_matches_layers(scene: &SceneGraph, node_idx: usize, layers: &[String]) -> bool {
    if layers.is_empty() {
        return true;
    }
    let matches_str = |s: &str| {
        let t = s.trim();
        !t.is_empty() && layers.iter().any(|l| l.trim().eq_ignore_ascii_case(t))
    };
    if scene.nodes.is_empty() {
        return scene.meshes.get(node_idx).is_some_and(|m| matches_str(&m.name));
    }
    let mut cur = Some(node_idx);
    let mut guard = 0;
    while let Some(idx) = cur {
        if guard > 64 {
            break;
        }
        guard += 1;
        let Some(node) = scene.nodes.get(idx) else {
            break;
        };
        if matches_str(&node.name) {
            return true;
        }
        fn non_empty_layer(v: &Option<serde_json::Value>) -> Option<&str> {
            v.as_ref()
                .and_then(|x| x.get("layer"))
                .and_then(serde_json::Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
        }
        if let Some(layer_val) =
            non_empty_layer(&node.xr_traits).or_else(|| non_empty_layer(&node.xr_normalized))
        {
            if matches_str(layer_val) {
                return true;
            }
        }
        cur = node.parent;
    }
    false
}

/// Hides mesh-bearing nodes in `scene` that do not match `layers` (no-op if empty).
pub fn apply_layer_filter(scene: &mut SceneGraph, layers: &[String]) {
    if layers.is_empty() || scene.nodes.is_empty() {
        return;
    }
    let keep: Vec<bool> =
        (0..scene.nodes.len()).map(|i| node_matches_layers(scene, i, layers)).collect();
    for (i, node) in scene.nodes.iter_mut().enumerate() {
        if node.mesh.is_some() && !keep[i] {
            node.visible = false;
        }
    }
}

/// Computes staggered per-layer explosion progress in `[0..1]`, matching
/// `computeLayerFactor` in `xr-live/src/plugins/exploded-view.ts`.
pub fn compute_explode_layer_factor(factor: f32, layer: u32, max_layer: u32) -> f32 {
    let f = if factor.is_finite() { factor.clamp(0.0, 1.0) } else { 0.0 };
    if f <= 0.0 {
        return 0.0;
    }
    if f >= 1.0 {
        return 1.0;
    }
    let max_l = max_layer.clamp(1, 10);
    if max_l <= 1 {
        return f * f * (3.0 - 2.0 * f);
    }
    let clamped_l = layer.clamp(1, max_l);
    let stagger = 0.35_f32;
    let span = 1.0 / (1.0 + (max_l - 1) as f32 * stagger);
    let start = (clamped_l - 1) as f32 * stagger * span;
    let u = ((f - start) / span).clamp(0.0, 1.0);
    u * u * (3.0 - 2.0 * u)
}

/// Applies an exploded-view translation offset (`--explode <0..1>`) to `scene.nodes`.
///
/// Mirrors `exploded-view.ts` / `ExplodedView.swift` / `ExplodedView.kt`:
/// if any node carries `userData.xr.explode`, only nodes with `explode` enabled move;
/// otherwise all mesh-bearing nodes expand along `mode` (`radial`, `axial-x`, `axial-y`,
/// `axial-z`, `hierarchical`) scaled by `scale`.
pub fn apply_explode(scene: &mut SceneGraph, factor: f32, mode: &str, scale: f32) {
    let f = if factor.is_finite() { factor.clamp(0.0, 1.0) } else { 0.0 };
    if f <= 1e-6 || scene.nodes.is_empty() {
        return;
    }
    let sc = if scale.is_finite() { scale.clamp(0.0, 10.0) } else { 1.5 };
    let mut explicit_any = false;
    let mut max_layer: u32 = 1;
    let mut sum = [0.0_f32; 3];
    let mut count = 0usize;

    for node in &scene.nodes {
        if node.mesh.is_none() {
            continue;
        }
        if let Some(ex) = node.xr_traits.as_ref().and_then(|v| v.get("explode")) {
            let enabled = match ex {
                serde_json::Value::Bool(b) => *b,
                serde_json::Value::Object(map) => {
                    map.get("enabled").and_then(serde_json::Value::as_bool).unwrap_or(true)
                }
                _ => false,
            };
            if enabled {
                explicit_any = true;
                if let Some(l) = ex.get("layer").and_then(serde_json::Value::as_f64) {
                    max_layer = max_layer.max((l.round() as u32).clamp(1, 10));
                }
            }
        }
        sum[0] += node.translation[0];
        sum[1] += node.translation[1];
        sum[2] += node.translation[2];
        count += 1;
    }
    if count == 0 {
        return;
    }
    let center = [sum[0] / count as f32, sum[1] / count as f32, sum[2] / count as f32];
    let mut radius: f32 = 0.0;
    for node in &scene.nodes {
        if node.mesh.is_none() {
            continue;
        }
        let dx = node.translation[0] - center[0];
        let dy = node.translation[1] - center[1];
        let dz = node.translation[2] - center[2];
        radius = radius.max((dx * dx + dy * dy + dz * dz).sqrt());
    }
    let radius = radius.max(0.25);

    let mode_norm = mode.trim().to_ascii_lowercase();
    for (idx, node) in scene.nodes.iter_mut().enumerate() {
        if node.mesh.is_none() {
            continue;
        }
        let ex_opt = node.xr_traits.as_ref().and_then(|v| v.get("explode"));
        let mut explicit_dir: Option<[f32; 3]> = None;
        let mut explicit_dist: Option<f32> = None;
        let mut layer: u32 = 1;
        let mut enabled = !explicit_any;

        if let Some(ex) = ex_opt {
            match ex {
                serde_json::Value::Bool(b) => {
                    enabled = *b;
                }
                serde_json::Value::Object(map) => {
                    enabled =
                        map.get("enabled").and_then(serde_json::Value::as_bool).unwrap_or(true);
                    if let Some(l) = map.get("layer").and_then(serde_json::Value::as_f64) {
                        layer = (l.round() as u32).clamp(1, 10);
                    }
                    if let Some(raw_dir) = map.get("direction").or_else(|| map.get("offset")) {
                        if let Some(arr) = raw_dir.as_array() {
                            if arr.len() >= 3 {
                                let x = arr[0].as_f64().unwrap_or(0.0) as f32;
                                let y = arr[1].as_f64().unwrap_or(0.0) as f32;
                                let z = arr[2].as_f64().unwrap_or(0.0) as f32;
                                let len = (x * x + y * y + z * z).sqrt();
                                if len > 1e-7 && len.is_finite() {
                                    explicit_dir = Some([x / len, y / len, z / len]);
                                    if map.get("direction").is_none() {
                                        explicit_dist = Some(len);
                                    }
                                }
                            }
                        }
                    }
                    if let Some(d) = map.get("distance").and_then(serde_json::Value::as_f64) {
                        if d.is_finite() {
                            explicit_dist = Some((d.abs() as f32).clamp(0.0, 10.0));
                        }
                    }
                }
                _ => {}
            }
        }
        if !enabled {
            continue;
        }

        let t = compute_explode_layer_factor(f, layer, max_layer);
        let rel = [
            node.translation[0] - center[0],
            node.translation[1] - center[1],
            node.translation[2] - center[2],
        ];
        let dir = if let Some(d) = explicit_dir {
            d
        } else {
            match mode_norm.as_str() {
                "axial-x" => [if rel[0] >= 0.0 { 1.0 } else { -1.0 }, 0.0, 0.0],
                "axial-y" => [0.0, if rel[1] >= 0.0 { 1.0 } else { -1.0 }, 0.0],
                "axial-z" => [0.0, 0.0, if rel[2] >= 0.0 { 1.0 } else { -1.0 }],
                _ => {
                    let rlen = (rel[0] * rel[0] + rel[1] * rel[1] + rel[2] * rel[2]).sqrt();
                    if rlen > 1e-5 {
                        [rel[0] / rlen, rel[1] / rlen, rel[2] / rlen]
                    } else {
                        let angle = (idx as f32) * 2.3999632;
                        [angle.cos(), 0.25, angle.sin()]
                    }
                }
            }
        };
        let dir = normalize3(dir);
        let base_dist = explicit_dist.unwrap_or_else(|| {
            if mode_norm == "hierarchical" {
                0.35 * (layer as f32)
            } else {
                radius * 0.6
            }
        });
        let mag = t * base_dist * sc;
        node.translation[0] += dir[0] * mag;
        node.translation[1] += dir[1] * mag;
        node.translation[2] += dir[2] * mag;
    }
}

/// Builds a right-handed orthographic projection matrix (`NDC x,y,z in [-1, 1]`).
pub fn mat4_ortho(left: f32, right: f32, bottom: f32, top: f32, near: f32, far: f32) -> [f32; 16] {
    let rl = (right - left).max(1e-5);
    let tb = (top - bottom).max(1e-5);
    let fn_diff = (far - near).max(1e-5);
    [
        2.0 / rl,
        0.0,
        0.0,
        0.0,
        0.0,
        2.0 / tb,
        0.0,
        0.0,
        0.0,
        0.0,
        -2.0 / fn_diff,
        0.0,
        -(right + left) / rl,
        -(top + bottom) / tb,
        -(far + near) / fn_diff,
        1.0,
    ]
}

#[inline]
fn normalize3(v: [f32; 3]) -> [f32; 3] {
    let len = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
    if len > 1e-7 && len.is_finite() {
        [v[0] / len, v[1] / len, v[2] / len]
    } else {
        [0.0, 1.0, 0.0]
    }
}

#[inline]
fn dot3(a: [f32; 3], b: [f32; 3]) -> f32 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

#[inline]
fn cross3(a: [f32; 3], b: [f32; 3]) -> [f32; 3] {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

#[inline]
fn mat4_normal_cofactor_and_det(m: &[f32; 16]) -> ([f32; 9], f32) {
    let c0 = [m[0], m[1], m[2]];
    let c1 = [m[4], m[5], m[6]];
    let c2 = [m[8], m[9], m[10]];
    let n0 = cross3(c1, c2);
    let n1 = cross3(c2, c0);
    let n2 = cross3(c0, c1);
    let det = dot3(c0, n0);
    let sign = if det < 0.0 { -1.0 } else { 1.0 };
    if det.abs() > 1e-8 && det.is_finite() {
        (
            [
                n0[0] * sign,
                n0[1] * sign,
                n0[2] * sign,
                n1[0] * sign,
                n1[1] * sign,
                n1[2] * sign,
                n2[0] * sign,
                n2[1] * sign,
                n2[2] * sign,
            ],
            sign,
        )
    } else {
        ([c0[0], c0[1], c0[2], c1[0], c1[1], c1[2], c2[0], c2[1], c2[2]], 1.0)
    }
}

#[inline]
fn mat3_transform_normal(nmat: &[f32; 9], d: [f32; 3]) -> [f32; 3] {
    normalize3([
        nmat[0] * d[0] + nmat[3] * d[1] + nmat[6] * d[2],
        nmat[1] * d[0] + nmat[4] * d[1] + nmat[7] * d[2],
        nmat[2] * d[0] + nmat[5] * d[1] + nmat[8] * d[2],
    ])
}

/// Evaluates Cook-Torrance metallic-roughness PBR + hemisphere studio lighting.
#[allow(clippy::too_many_arguments)]
fn shade_pbr_ext(
    world_pos: [f32; 3],
    normal: [f32; 3],
    view_pos: [f32; 3],
    mat: &Material3D,
    base_tex_linear: Option<[f32; 4]>,
    rough_scale: f32,
    metal_scale: f32,
    ao_factor: f32,
    emissive_add: [f32; 3],
    lightmap_irradiance: Option<[f32; 3]>,
    instance_tint: Option<[f32; 3]>,
    lights: &[Light3D],
    exposure: f32,
) -> [u8; 4] {
    let mut base = [mat.base_color[0], mat.base_color[1], mat.base_color[2]];
    let mut base_alpha = mat.base_color[3];
    if let Some(bt) = base_tex_linear {
        base[0] *= bt[0];
        base[1] *= bt[1];
        base[2] *= bt[2];
        base_alpha *= bt[3];
    }
    if let Some(tint) = instance_tint {
        base[0] *= tint[0];
        base[1] *= tint[1];
        base[2] *= tint[2];
    }
    let metallic = (mat.metallic * metal_scale).clamp(0.0, 1.0);
    let roughness = (mat.roughness * rough_scale).clamp(0.08, 1.0);
    let ao = ao_factor.clamp(0.0, 1.0);
    let v = normalize3([
        view_pos[0] - world_pos[0],
        view_pos[1] - world_pos[1],
        view_pos[2] - world_pos[2],
    ]);
    let mut n = normal;
    if mat.double_sided && dot3(n, v) < 0.0 {
        n = [-n[0], -n[1], -n[2]];
    }
    let n_dot_v = dot3(n, v).max(0.001);

    // F0 dielectric = 0.04 blended with base_color for metals
    let f0 = [
        0.04 * (1.0 - metallic) + base[0] * metallic,
        0.04 * (1.0 - metallic) + base[1] * metallic,
        0.04 * (1.0 - metallic) + base[2] * metallic,
    ];
    let diffuse_albedo =
        [base[0] * (1.0 - metallic), base[1] * (1.0 - metallic), base[2] * (1.0 - metallic)];

    // Hemisphere ambient fill (use physical hemisphere light from --mood/daylight when present)
    let hemi_light_idx = lights.iter().position(|l| l.light_type == "hemisphere");
    let hemi_light = hemi_light_idx.map(|i| &lights[i]);
    let hemi_dir = hemi_light
        .filter(|hl| {
            let d2 = dot3(hl.position, hl.position);
            d2.is_finite() && d2 > 1e-12
        })
        .map(|hl| normalize3(hl.position))
        .unwrap_or([0.0, 1.0, 0.0]);
    let hemi_t = (0.5 * (dot3(n, hemi_dir) + 1.0)).clamp(0.0, 1.0);
    let (sky_amb, gnd_amb, amb_scale, headlight) = if let Some(hl) = hemi_light {
        let hi = hl.intensity.clamp(0.0, 5.0);
        let gnd = hl.ground_color.unwrap_or([0.08, 0.08, 0.10]);
        (
            [hl.color[0] * 0.42 * hi, hl.color[1] * 0.42 * hi, hl.color[2] * 0.42 * hi],
            [gnd[0] * 0.30 * hi, gnd[1] * 0.30 * hi, gnd[2] * 0.30 * hi],
            1.0f32,
            0.05 * hi * n_dot_v,
        )
    } else {
        (
            [0.38f32, 0.44, 0.54],
            [0.16f32, 0.18, 0.22],
            if lights.is_empty() { 0.85 } else { 0.45 },
            0.28 * n_dot_v,
        )
    };
    let env_map_scale = mat.env_map_intensity.unwrap_or(1.0).clamp(0.0, 5.0);
    let mut lo = [0.0f32; 3];
    for c in 0..3 {
        let env = gnd_amb[c] + hemi_t * (sky_amb[c] - gnd_amb[c]) + headlight;
        // Metallic & glass environment reflection approximation modulated by envMapIntensity
        let spec_env = f0[c]
            * (1.0 - 0.5 * roughness)
            * (0.45 + 0.55 * hemi_t + 0.35 * n_dot_v.powi(4))
            * env_map_scale;
        lo[c] = (diffuse_albedo[c] * env * ao + spec_env * (0.5 + 0.5 * ao)) * amb_scale;
    }

    let default_lights: [Light3D; 2] = [
        Light3D {
            light_type: "directional".to_string(),
            color: [1.0, 0.98, 0.95],
            intensity: 1.35,
            position: [4.0, 7.0, 5.0],
            ..Default::default()
        },
        Light3D {
            light_type: "directional".to_string(),
            color: [0.55, 0.70, 0.95],
            intensity: 0.55,
            position: [-4.0, 3.0, -3.0],
            ..Default::default()
        },
    ];
    let active_lights: &[Light3D] = if lights.is_empty() { &default_lights } else { lights };

    let alpha = roughness * roughness;
    let alpha2 = (alpha * alpha).max(0.0001);
    let k = ((roughness + 1.0) * (roughness + 1.0)) / 8.0;

    for (li, light) in active_lights.iter().enumerate() {
        let lt = light.light_type.as_str();
        if lt == "ambient" {
            for c in 0..3 {
                lo[c] += diffuse_albedo[c] * light.color[c] * (light.intensity * 0.35);
            }
            continue;
        }
        if lt == "hemisphere" {
            // The primary hemisphere light is already applied as the calibrated ambient fill
            // above; skip it here so unshadowed sky/ground fill is never double-counted.
            if hemi_light_idx == Some(li) {
                continue;
            }
            let gnd = light.ground_color.unwrap_or([0.2, 0.2, 0.2]);
            let dir = if dot3(light.position, light.position) > 1e-12 {
                normalize3(light.position)
            } else {
                [0.0, 1.0, 0.0]
            };
            let w = (0.5 * (dot3(n, dir) + 1.0)).clamp(0.0, 1.0);
            for c in 0..3 {
                let irr = gnd[c] + w * (light.color[c] - gnd[c]);
                lo[c] += diffuse_albedo[c] * irr * (light.intensity * 0.55) * ao;
            }
            continue;
        }
        if (lt == "point" || lt == "spot")
            && (!light.intensity.is_finite()
                || light.intensity <= crate::scene::LOCAL_LIGHT_MIN_INTENSITY as f32)
        {
            continue;
        }
        let (l, atten) = if lt == "point" {
            let dx = light.position[0] - world_pos[0];
            let dy = light.position[1] - world_pos[1];
            let dz = light.position[2] - world_pos[2];
            let d2 = (dx * dx + dy * dy + dz * dz).max(0.05);
            let falloff = match light.decay {
                Some(dec) if dec.is_finite() => d2.sqrt().powf(dec.clamp(0.0, 4.0)),
                _ => d2,
            };
            (normalize3([dx, dy, dz]), 1.0 / (1.0 + 0.08 * falloff))
        } else if lt == "spot" {
            let dx = light.position[0] - world_pos[0];
            let dy = light.position[1] - world_pos[1];
            let dz = light.position[2] - world_pos[2];
            let d2 = (dx * dx + dy * dy + dz * dz).max(0.05);
            let l_dir = normalize3([dx, dy, dz]);
            let falloff = match light.decay {
                Some(dec) if dec.is_finite() => d2.sqrt().powf(dec.clamp(0.0, 4.0)),
                _ => d2,
            };
            let mut dist_atten = 1.0 / (1.0 + 0.08 * falloff);
            if light.range > 0.0 {
                let d = d2.sqrt();
                let r_ratio = (d / light.range).clamp(0.0, 1.0);
                let r2 = r_ratio * r_ratio;
                let window = (1.0 - r2 * r2).max(0.0);
                dist_atten *= window * window;
            }
            let spot_dir = light.direction.map(normalize3).unwrap_or([0.0, -1.0, 0.0]);
            let cos_theta = dot3([-l_dir[0], -l_dir[1], -l_dir[2]], spot_dir);
            let outer = if light.outer_cone_angle > 0.0 {
                light.outer_cone_angle
            } else {
                std::f32::consts::FRAC_PI_3
            };
            let inner = light.inner_cone_angle.clamp(0.0, outer);
            let cos_outer = outer.cos();
            let cos_inner = inner.cos();
            let t = ((cos_theta - cos_outer) / (cos_inner - cos_outer).max(1e-4)).clamp(0.0, 1.0);
            let cone_atten = t * t * (3.0 - 2.0 * t);
            (l_dir, dist_atten * cone_atten)
        } else {
            (normalize3(light.position), 1.0)
        };

        let n_dot_l = dot3(n, l).max(0.0);
        if n_dot_l <= 0.0 {
            continue;
        }
        let h = normalize3([v[0] + l[0], v[1] + l[1], v[2] + l[2]]);
        let n_dot_h = dot3(n, h).max(0.0);
        let v_dot_h = dot3(v, h).max(0.0);

        // GGX D
        let denom = n_dot_h * n_dot_h * (alpha2 - 1.0) + 1.0;
        let d_ggx = alpha2 / (std::f32::consts::PI * denom * denom + 1e-5);
        // Smith G
        let g_v = n_dot_v / (n_dot_v * (1.0 - k) + k);
        let g_l = n_dot_l / (n_dot_l * (1.0 - k) + k);
        let g = g_v * g_l;

        let one_minus_vh5 = (1.0 - v_dot_h).clamp(0.0, 1.0).powi(5);
        let radiance_scale = light.intensity * atten * n_dot_l;

        for c in 0..3 {
            let f = f0[c] + (1.0 - f0[c]) * one_minus_vh5;
            let spec = (d_ggx * g * f) / (4.0 * n_dot_v * n_dot_l + 1e-4);
            let kd = (1.0 - f) * (1.0 - metallic);
            let diff = kd * diffuse_albedo[c] / std::f32::consts::PI;
            lo[c] += (diff + spec) * light.color[c] * radiance_scale;
        }
    }

    if let Some(lm) = lightmap_irradiance {
        // Lambertian diffuse BRDF factor `1 / PI` matches Three.js WebGL2
        // `RE_IndirectDiffuse_Physical` and WebGPU `LightMapNode` irradiance conventions.
        for c in 0..3 {
            if lm[c].is_finite() && lm[c] > 0.0 {
                lo[c] += diffuse_albedo[c] * lm[c] * std::f32::consts::FRAC_1_PI;
            }
        }
    }

    for c in 0..3 {
        if emissive_add[c].is_finite() && emissive_add[c] > 0.0 {
            lo[c] += emissive_add[c];
        }
    }

    // ACES / Neutral tone map + gamma 2.2
    let exp_mult = if exposure.is_finite() { exposure.clamp(0.1, 4.0) } else { 1.0 };
    let mut rgb = [0u8; 3];
    for c in 0..3 {
        let x = (lo[c] * exp_mult).max(0.0);
        let mapped = (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14);
        let srgb = mapped.clamp(0.0, 1.0).powf(1.0 / 2.2);
        rgb[c] = (srgb * 255.0).round() as u8;
    }
    let alpha_u8 = (base_alpha.clamp(0.15, 1.0) * 255.0).round() as u8;
    [rgb[0], rgb[1], rgb[2], alpha_u8]
}

fn shade_pbr(
    world_pos: [f32; 3],
    normal: [f32; 3],
    view_pos: [f32; 3],
    mat: &Material3D,
    instance_tint: Option<[f32; 3]>,
    lights: &[Light3D],
    exposure: f32,
) -> [u8; 4] {
    shade_pbr_ext(
        world_pos,
        normal,
        view_pos,
        mat,
        None,
        1.0,
        1.0,
        1.0,
        mat.emissive_factor,
        None,
        instance_tint,
        lights,
        exposure,
    )
}

#[derive(Clone)]
struct DecodedTexture {
    width: usize,
    height: usize,
    rgba: Vec<[u8; 4]>,
    avg_srgb: [u8; 4],
}

impl DecodedTexture {
    #[inline]
    fn sample_srgb(&self, uv: [f32; 2]) -> [u8; 4] {
        if self.width == 0 || self.height == 0 || self.rgba.is_empty() {
            return [255, 255, 255, 255];
        }
        let u = if uv[0].is_finite() { uv[0].rem_euclid(1.0) } else { 0.0 };
        let v = if uv[1].is_finite() { uv[1].rem_euclid(1.0) } else { 0.0 };
        let x = ((u * self.width as f32) as usize).min(self.width - 1);
        let y = ((v * self.height as f32) as usize).min(self.height - 1);
        self.rgba[y * self.width + x]
    }
}

pub(crate) fn decode_base64_str(s: &str, max_bytes: usize) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity((s.len() * 3) / 4);
    let mut buf = 0u32;
    let mut bits = 0u8;
    for b in s.bytes() {
        let val = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            b'=' => break,
            b' ' | b'\t' | b'\r' | b'\n' => continue,
            _ => return None,
        };
        buf = (buf << 6) | (val as u32);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((buf >> bits) & 0xff) as u8);
            if out.len() > max_bytes {
                return None;
            }
        }
    }
    Some(out)
}

/// Decodes an inline `data:image/(png|jpeg|jpg);base64,...` texture URI into raw RGBA8 texels
/// for software rasterization (supports PNG + P1b-ii `--texture-format=jpeg` textures).
fn decode_png_data_uri(uri: &str) -> Option<DecodedTexture> {
    let trimmed = uri.trim();
    let rest = trimmed.strip_prefix("data:")?;
    let (mime, b64) = rest.split_once(";base64,")?;
    let is_png = mime.eq_ignore_ascii_case("image/png");
    let is_jpeg = mime.eq_ignore_ascii_case("image/jpeg") || mime.eq_ignore_ascii_case("image/jpg");
    if !is_png && !is_jpeg {
        return None;
    }
    let lim = crate::constants::active_limits();
    let max_dim = lim.max_texture_dimension as usize;
    // Allow a stored uncompressed RGBA PNG up to max_dim² (plus framing) or max_heap_bytes.
    let max_img_bytes = max_dim
        .saturating_mul(max_dim)
        .saturating_mul(4)
        .saturating_add(1024 * 1024)
        .max(lim.max_heap_bytes);
    let raw = decode_base64_str(b64, max_img_bytes)?;
    let img = if is_png {
        if raw.len() < 33 || &raw[0..8] != b"\x89PNG\r\n\x1a\n" {
            return None;
        }
        crate::reference::decode_png(&raw).ok()?
    } else {
        if raw.len() < 3 || raw[0] != 0xFF || raw[1] != 0xD8 {
            return None;
        }
        crate::reference::decode_jpeg(&raw).ok()?
    };
    let (width, height) = (img.width as usize, img.height as usize);
    if width == 0 || height == 0 || width > max_dim || height > max_dim {
        return None;
    }
    let mut rgba = Vec::with_capacity(width * height);
    let mut sums = [0u64; 4];
    for px in img.rgba.chunks_exact(4) {
        rgba.push([px[0], px[1], px[2], px[3]]);
        for c in 0..4 {
            sums[c] += px[c] as u64;
        }
    }
    let cnt = (width * height) as u64;
    let avg_srgb = [
        (sums[0] / cnt) as u8,
        (sums[1] / cnt) as u8,
        (sums[2] / cnt) as u8,
        (sums[3] / cnt) as u8,
    ];
    Some(DecodedTexture { width, height, rgba, avg_srgb })
}

#[derive(Clone, Copy)]
struct ClipVertex {
    clip: [f32; 4],
    world_pos: [f32; 3],
    world_norm: [f32; 3],
    local_pos: [f32; 3],
    local_norm: [f32; 3],
    uv: [f32; 2],
    uv1: [f32; 2],
    color: [f32; 3],
}

impl ClipVertex {
    fn lerp(a: &Self, b: &Self, t: f32) -> Self {
        Self {
            clip: [
                a.clip[0] + t * (b.clip[0] - a.clip[0]),
                a.clip[1] + t * (b.clip[1] - a.clip[1]),
                a.clip[2] + t * (b.clip[2] - a.clip[2]),
                a.clip[3] + t * (b.clip[3] - a.clip[3]),
            ],
            world_pos: [
                a.world_pos[0] + t * (b.world_pos[0] - a.world_pos[0]),
                a.world_pos[1] + t * (b.world_pos[1] - a.world_pos[1]),
                a.world_pos[2] + t * (b.world_pos[2] - a.world_pos[2]),
            ],
            world_norm: normalize3([
                a.world_norm[0] + t * (b.world_norm[0] - a.world_norm[0]),
                a.world_norm[1] + t * (b.world_norm[1] - a.world_norm[1]),
                a.world_norm[2] + t * (b.world_norm[2] - a.world_norm[2]),
            ]),
            local_pos: [
                a.local_pos[0] + t * (b.local_pos[0] - a.local_pos[0]),
                a.local_pos[1] + t * (b.local_pos[1] - a.local_pos[1]),
                a.local_pos[2] + t * (b.local_pos[2] - a.local_pos[2]),
            ],
            local_norm: normalize3([
                a.local_norm[0] + t * (b.local_norm[0] - a.local_norm[0]),
                a.local_norm[1] + t * (b.local_norm[1] - a.local_norm[1]),
                a.local_norm[2] + t * (b.local_norm[2] - a.local_norm[2]),
            ]),
            uv: [a.uv[0] + t * (b.uv[0] - a.uv[0]), a.uv[1] + t * (b.uv[1] - a.uv[1])],
            uv1: [a.uv1[0] + t * (b.uv1[0] - a.uv1[0]), a.uv1[1] + t * (b.uv1[1] - a.uv1[1])],
            color: [
                a.color[0] + t * (b.color[0] - a.color[0]),
                a.color[1] + t * (b.color[1] - a.color[1]),
                a.color[2] + t * (b.color[2] - a.color[2]),
            ],
        }
    }
}

/// Clips a triangle against a world-space plane (`world_pos[axis] <= limit` when `keep_le`,
/// or `world_pos[axis] >= limit` when `!keep_le`).
fn clip_triangle_world_plane(
    tri: [ClipVertex; 3],
    axis: usize,
    limit: f32,
    keep_le: bool,
    out: &mut Vec<[ClipVertex; 3]>,
) {
    let dist = |v: &ClipVertex| {
        if keep_le {
            limit - v.world_pos[axis]
        } else {
            v.world_pos[axis] - limit
        }
    };
    let mut inside = Vec::with_capacity(4);
    let mut prev = tri[2];
    let mut prev_d = dist(&prev);

    for &curr in &tri {
        let curr_d = dist(&curr);
        if curr_d >= 0.0 {
            if prev_d < 0.0 {
                let denom = prev_d - curr_d;
                let t = if denom.abs() > 1e-6 { (prev_d / denom).clamp(0.0, 1.0) } else { 0.5 };
                inside.push(ClipVertex::lerp(&prev, &curr, t));
            }
            inside.push(curr);
        } else if prev_d >= 0.0 {
            let denom = prev_d - curr_d;
            let t = if denom.abs() > 1e-6 { (prev_d / denom).clamp(0.0, 1.0) } else { 0.5 };
            inside.push(ClipVertex::lerp(&prev, &curr, t));
        }
        prev = curr;
        prev_d = curr_d;
    }

    if inside.len() >= 3 {
        out.push([inside[0], inside[1], inside[2]]);
        if inside.len() == 4 {
            out.push([inside[0], inside[2], inside[3]]);
        }
    }
}

/// Clips a triangle against the near plane `clip.z + clip.w >= 0` (`ndc_z >= -1`).
fn clip_triangle_near(tri: [ClipVertex; 3], out: &mut Vec<[ClipVertex; 3]>) {
    let dist = |v: &ClipVertex| v.clip[2] + v.clip[3];
    let mut inside = Vec::with_capacity(4);
    let mut prev = tri[2];
    let mut prev_d = dist(&prev);

    for &curr in &tri {
        let curr_d = dist(&curr);
        if curr_d >= 0.0 {
            if prev_d < 0.0 {
                let denom = prev_d - curr_d;
                let t = if denom.abs() > 1e-6 { (prev_d / denom).clamp(0.0, 1.0) } else { 0.5 };
                inside.push(ClipVertex::lerp(&prev, &curr, t));
            }
            inside.push(curr);
        } else if prev_d >= 0.0 {
            let denom = prev_d - curr_d;
            let t = if denom.abs() > 1e-6 { (prev_d / denom).clamp(0.0, 1.0) } else { 0.5 };
            inside.push(ClipVertex::lerp(&prev, &curr, t));
        }
        prev = curr;
        prev_d = curr_d;
    }

    if inside.len() >= 3 {
        out.push([inside[0], inside[1], inside[2]]);
        if inside.len() == 4 {
            out.push([inside[0], inside[2], inside[3]]);
        }
    }
}

struct RasterBuffer {
    w: usize,
    h: usize,
    color: Vec<[u8; 4]>,
    depth: Vec<f32>,
    /// Mesh-triangle coverage (grid, frustum, and annotation lines excluded). Empty unless
    /// a silhouette mask was requested.
    cov: Vec<bool>,
}

impl RasterBuffer {
    fn new_with_studio_gradient(w: usize, h: usize) -> Self {
        let mut color = vec![[15u8, 23, 42, 255]; w * h];
        for y in 0..h {
            let t = y as f32 / (h.max(1) as f32);
            let r = (13.0 + t * 15.0) as u8;
            let g = (19.0 + t * 20.0) as u8;
            let b = (34.0 + t * 26.0) as u8;
            let row = &mut color[y * w..(y + 1) * w];
            for px in row {
                *px = [r, g, b, 255];
            }
        }
        Self { w, h, color, depth: vec![f32::INFINITY; w * h], cov: Vec::new() }
    }

    fn new_with_sky_gradient(
        w: usize,
        h: usize,
        zenith: [f32; 3],
        ground: [f32; 3],
        intensity: f32,
    ) -> Self {
        let mut color = vec![[0u8, 0, 0, 255]; w * h];
        let scale = intensity.clamp(0.05, 1.5);
        let to_srgb = |v: f32| -> u8 {
            let c = (v * scale).clamp(0.0, 1.0);
            let s = if c <= 0.0031308 { 12.92 * c } else { 1.055 * c.powf(1.0 / 2.4) - 0.055 };
            (s.clamp(0.0, 1.0) * 255.0).round() as u8
        };
        for y in 0..h {
            let t = y as f32 / (h.max(1) as f32);
            let r = to_srgb(zenith[0] * (1.0 - t) + ground[0] * t);
            let g = to_srgb(zenith[1] * (1.0 - t) + ground[1] * t);
            let b = to_srgb(zenith[2] * (1.0 - t) + ground[2] * t);
            let row = &mut color[y * w..(y + 1) * w];
            for px in row {
                *px = [r, g, b, 255];
            }
        }
        Self { w, h, color, depth: vec![f32::INFINITY; w * h], cov: Vec::new() }
    }

    #[inline]
    fn blend_pixel(&mut self, x: usize, y: usize, z: f32, rgba: [u8; 4]) {
        if x >= self.w || y >= self.h {
            return;
        }
        let idx = y * self.w + x;
        if z <= self.depth[idx] {
            let a = rgba[3] as u32;
            if a >= 250 {
                self.color[idx] = [rgba[0], rgba[1], rgba[2], 255];
                self.depth[idx] = z;
            } else {
                let dst = self.color[idx];
                let inv_a = 255 - a;
                self.color[idx] = [
                    ((rgba[0] as u32 * a + dst[0] as u32 * inv_a) / 255) as u8,
                    ((rgba[1] as u32 * a + dst[1] as u32 * inv_a) / 255) as u8,
                    ((rgba[2] as u32 * a + dst[2] as u32 * inv_a) / 255) as u8,
                    255,
                ];
            }
        }
    }

    /// Draws a 3D line segment clipped against `clip.z + clip.w >= 0`.
    fn draw_line_3d(
        &mut self,
        vp: &[f32; 16],
        p0: [f32; 3],
        p1: [f32; 3],
        rgba: [u8; 4],
        depth_bias: f32,
        thickness: i32,
    ) {
        let mut c0 = mat4_transform_vec4(vp, p0);
        let mut c1 = mat4_transform_vec4(vp, p1);
        let d0 = c0[2] + c0[3];
        let d1 = c1[2] + c1[3];
        if d0 < 0.0 && d1 < 0.0 {
            return;
        }
        if d0 < 0.0 {
            let t = (d0 / (d0 - d1)).clamp(0.0, 1.0);
            for k in 0..4 {
                c0[k] += t * (c1[k] - c0[k]);
            }
        } else if d1 < 0.0 {
            let t = (d0 / (d0 - d1)).clamp(0.0, 1.0);
            for k in 0..4 {
                c1[k] = c0[k] + t * (c1[k] - c0[k]);
            }
        }
        let w0 = c0[3].abs().max(1e-5);
        let w1 = c1[3].abs().max(1e-5);
        let nx0 = c0[0] / w0;
        let ny0 = c0[1] / w0;
        let nz0 = c0[2] / w0 + depth_bias;
        let nx1 = c1[0] / w1;
        let ny1 = c1[1] / w1;
        let nz1 = c1[2] / w1 + depth_bias;
        if !nx0.is_finite()
            || !ny0.is_finite()
            || !nz0.is_finite()
            || !nx1.is_finite()
            || !ny1.is_finite()
            || !nz1.is_finite()
        {
            return;
        }

        let sx0 = ((nx0 * 0.5 + 0.5) * (self.w as f32)) as i32;
        let sy0 = ((0.5 - ny0 * 0.5) * (self.h as f32)) as i32;
        let sx1 = ((nx1 * 0.5 + 0.5) * (self.w as f32)) as i32;
        let sy1 = ((0.5 - ny1 * 0.5) * (self.h as f32)) as i32;

        let dx = (sx1 - sx0).abs();
        let dy = (sy1 - sy0).abs();
        let steps = dx.max(dy).clamp(1, (self.w.max(self.h) * 2) as i32);
        for s in 0..=steps {
            let t = s as f32 / (steps as f32);
            let x = sx0 + ((sx1 - sx0) as f32 * t).round() as i32;
            let y = sy0 + ((sy1 - sy0) as f32 * t).round() as i32;
            let z = nz0 + t * (nz1 - nz0);
            for oy in -thickness..=thickness {
                for ox in -thickness..=thickness {
                    let px = x + ox;
                    let py = y + oy;
                    if px >= 0 && py >= 0 && (px as usize) < self.w && (py as usize) < self.h {
                        self.blend_pixel(px as usize, py as usize, z, rgba);
                    }
                }
            }
        }
    }
}

/// Computes `(view_matrix, proj_matrix, eye_pos, is_ortho)` for the requested view mode.
fn compute_view_camera(
    scene: &SceneGraph,
    scene_aabb: &WorldAABB,
    mode: RenderViewMode,
    aspect: f32,
) -> ([f32; 16], [f32; 16], [f32; 3], bool) {
    let authored = scene.camera.clone().unwrap_or(CameraConfig {
        fov: 45.0,
        position: [0.0, 2.0, 5.0],
        target: [0.0, 0.0, 0.0],
    });

    if mode == RenderViewMode::Camera {
        let view = mat4_look_at(authored.position, authored.target, [0.0, 1.0, 0.0]);
        let proj = mat4_perspective(authored.fov, aspect, 0.1, 1000.0);
        return (view, proj, authored.position, false);
    }

    let mut bounds = if scene_aabb.is_valid() {
        *scene_aabb
    } else {
        WorldAABB { min: [-1.0, 0.0, -1.0], max: [1.0, 1.5, 1.0] }
    };
    // Include y = 0.0 in elevation views so the ground floor reference is always framed
    if matches!(
        mode,
        RenderViewMode::Front
            | RenderViewMode::Back
            | RenderViewMode::Right
            | RenderViewMode::Left
            | RenderViewMode::Iso
    ) {
        bounds.include_point([bounds.center()[0], 0.0, bounds.center()[2]]);
    }
    let center = bounds.center();
    let size = bounds.size();
    let max_span = size[0].max(size[1]).max(size[2]).max(0.25);
    let half = max_span * 0.68;
    let dist = max_span * 2.5 + 1.0;

    match mode {
        RenderViewMode::Front => {
            let eye = [center[0], center[1], center[2] + dist];
            let view = mat4_look_at(eye, center, [0.0, 1.0, 0.0]);
            let proj = mat4_ortho(-half * aspect, half * aspect, -half, half, 0.05, dist * 4.0);
            (view, proj, eye, true)
        }
        RenderViewMode::Back => {
            let eye = [center[0], center[1], center[2] - dist];
            let view = mat4_look_at(eye, center, [0.0, 1.0, 0.0]);
            let proj = mat4_ortho(-half * aspect, half * aspect, -half, half, 0.05, dist * 4.0);
            (view, proj, eye, true)
        }
        RenderViewMode::Top => {
            // Also include authored camera position in top-down view if reasonably close
            let mut top_bounds = bounds;
            let cam_dist = ((authored.position[0] - center[0]).powi(2)
                + (authored.position[2] - center[2]).powi(2))
            .sqrt();
            if cam_dist < max_span * 3.5 {
                top_bounds.include_point(authored.position);
            }
            let tc = top_bounds.center();
            let ts = top_bounds.size();
            let thalf = (ts[0].max(ts[2]).max(0.6)) * 0.68;
            let tdist = max_span * 2.5 + 4.0;
            let eye = [tc[0], tc[1] + tdist, tc[2]];
            let view = mat4_look_at(eye, tc, [0.0, 0.0, -1.0]);
            let proj =
                mat4_ortho(-thalf * aspect, thalf * aspect, -thalf, thalf, 0.05, tdist * 4.0);
            (view, proj, eye, true)
        }
        RenderViewMode::Right => {
            let eye = [center[0] + dist, center[1], center[2]];
            let view = mat4_look_at(eye, center, [0.0, 1.0, 0.0]);
            let proj = mat4_ortho(-half * aspect, half * aspect, -half, half, 0.05, dist * 4.0);
            (view, proj, eye, true)
        }
        RenderViewMode::Left => {
            let eye = [center[0] - dist, center[1], center[2]];
            let view = mat4_look_at(eye, center, [0.0, 1.0, 0.0]);
            let proj = mat4_ortho(-half * aspect, half * aspect, -half, half, 0.05, dist * 4.0);
            (view, proj, eye, true)
        }
        RenderViewMode::Iso | RenderViewMode::Quad | RenderViewMode::Camera => {
            let iso_dist = max_span * 1.45 + 0.15;
            let eye = [
                center[0] + iso_dist * 0.78,
                center[1] + iso_dist * 0.62,
                center[2] + iso_dist * 0.78,
            ];
            let view = mat4_look_at(eye, center, [0.0, 1.0, 0.0]);
            let proj = mat4_perspective(38.0, aspect, 0.05, iso_dist * 8.0 + 100.0);
            (view, proj, eye, false)
        }
    }
}

fn draw_ground_grid(buf: &mut RasterBuffer, vp: &[f32; 16], extent_m: i32) {
    let ext = extent_m.clamp(3, 20) as f32;
    let minor_col = [42u8, 56, 78, 150];
    let major_col = [71u8, 85, 105, 210];

    // 0.25m minor lines within [-3m, 3m]
    for step in -12..=12 {
        if step % 4 == 0 {
            continue;
        }
        let v = step as f32 * 0.25;
        buf.draw_line_3d(vp, [v, 0.0, -3.0], [v, 0.0, 3.0], minor_col, 0.0005, 0);
        buf.draw_line_3d(vp, [-3.0, 0.0, v], [3.0, 0.0, v], minor_col, 0.0005, 0);
    }

    // 1.0m major lines
    for m in -extent_m.clamp(3, 20)..=extent_m.clamp(3, 20) {
        if m == 0 {
            continue;
        }
        let v = m as f32;
        buf.draw_line_3d(vp, [v, 0.0, -ext], [v, 0.0, ext], major_col, 0.0003, 0);
        buf.draw_line_3d(vp, [-ext, 0.0, v], [ext, 0.0, v], major_col, 0.0003, 0);
    }

    // Origin axes: X (Red), Y (Green), Z (Blue)
    buf.draw_line_3d(vp, [-ext, 0.0, 0.0], [0.0, 0.0, 0.0], major_col, 0.0002, 0);
    buf.draw_line_3d(vp, [0.0, 0.0, -ext], [0.0, 0.0, 0.0], major_col, 0.0002, 0);
    buf.draw_line_3d(vp, [0.0, 0.0, 0.0], [ext, 0.0, 0.0], [239, 68, 68, 240], -0.0002, 1);
    buf.draw_line_3d(vp, [0.0, 0.0, 0.0], [0.0, 1.5, 0.0], [34, 197, 94, 240], -0.0002, 1);
    buf.draw_line_3d(vp, [0.0, 0.0, 0.0], [0.0, 0.0, ext], [56, 189, 248, 240], -0.0002, 1);
}

fn draw_aabb_wireframe(buf: &mut RasterBuffer, vp: &[f32; 16], aabb: &WorldAABB, rgba: [u8; 4]) {
    let c = aabb.corners();
    const EDGES: [(usize, usize); 12] = [
        (0, 1),
        (2, 3),
        (4, 5),
        (6, 7),
        (0, 2),
        (1, 3),
        (4, 6),
        (5, 7),
        (0, 4),
        (1, 5),
        (2, 6),
        (3, 7),
    ];
    for &(i0, i1) in &EDGES {
        buf.draw_line_3d(vp, c[i0], c[i1], rgba, -0.001, 1);
    }
}

/// Renders a single viewport of size `width x height` into an RGBA8 buffer.
pub fn render_viewport_rgba(
    scene: &SceneGraph,
    width: u32,
    height: u32,
    mode: RenderViewMode,
    show_grid: bool,
    show_annotations: bool,
    header_label: Option<&str>,
) -> Vec<u8> {
    render_viewport_impl(
        scene,
        width,
        height,
        mode,
        show_grid,
        show_annotations,
        header_label,
        false,
        0.0,
        None,
    )
    .0
}

/// Renders a single viewport with an explicit [`RenderSliceFilter`]
/// (`--clip-x/y/z`, `--clip-min-x/y/z`, `--section-box`, `--layers`).
/// Camera framing stays locked to the unclipped layer bounds for consistent
/// cut-to-cut alignment, while AABB annotations skip fully clipped-away nodes.
#[allow(clippy::too_many_arguments)]
pub fn render_viewport_rgba_filtered(
    scene: &SceneGraph,
    width: u32,
    height: u32,
    mode: RenderViewMode,
    show_grid: bool,
    show_annotations: bool,
    header_label: Option<&str>,
    time_sec: f32,
    filter: &RenderSliceFilter,
) -> Vec<u8> {
    render_viewport_impl(
        scene,
        width,
        height,
        mode,
        show_grid,
        show_annotations,
        header_label,
        false,
        time_sec,
        Some(filter),
    )
    .0
}

/// Renders a single viewport at an explicit simulation `time_sec` (drives `TSL.time` shaders).
#[allow(clippy::too_many_arguments)]
pub fn render_viewport_rgba_at_time(
    scene: &SceneGraph,
    width: u32,
    height: u32,
    mode: RenderViewMode,
    show_grid: bool,
    show_annotations: bool,
    header_label: Option<&str>,
    time_sec: f32,
) -> Vec<u8> {
    render_viewport_impl(
        scene,
        width,
        height,
        mode,
        show_grid,
        show_annotations,
        header_label,
        false,
        time_sec,
        None,
    )
    .0
}

/// Like [`render_viewport_rgba`], but also returns a `w x h` mesh silhouette mask (`255` where
/// scene triangles cover at least 2 of the 4 SSAA subsamples, else `0`). Grid lines, the camera
/// frustum, and annotation overlays never contribute to the mask. Output dimensions are
/// `width` / `height` clamped to `32..=2048`.
#[allow(clippy::too_many_arguments)]
pub fn render_viewport_rgba_with_mask(
    scene: &SceneGraph,
    width: u32,
    height: u32,
    mode: RenderViewMode,
    show_grid: bool,
    show_annotations: bool,
    header_label: Option<&str>,
) -> (Vec<u8>, Vec<u8>) {
    let (rgba, mask) = render_viewport_impl(
        scene,
        width,
        height,
        mode,
        show_grid,
        show_annotations,
        header_label,
        true,
        0.0,
        None,
    );
    (rgba, mask.unwrap_or_default())
}

/// Like [`render_viewport_rgba_with_mask`], applying an explicit [`RenderSliceFilter`].
#[allow(clippy::too_many_arguments)]
pub fn render_viewport_rgba_with_mask_filtered(
    scene: &SceneGraph,
    width: u32,
    height: u32,
    mode: RenderViewMode,
    show_grid: bool,
    show_annotations: bool,
    header_label: Option<&str>,
    filter: &RenderSliceFilter,
) -> (Vec<u8>, Vec<u8>) {
    let (rgba, mask) = render_viewport_impl(
        scene,
        width,
        height,
        mode,
        show_grid,
        show_annotations,
        header_label,
        true,
        0.0,
        if filter.has_clips() || !filter.layers.is_empty() { Some(filter) } else { None },
    );
    (rgba, mask.unwrap_or_default())
}

#[allow(clippy::too_many_arguments)]
fn render_viewport_impl(
    scene: &SceneGraph,
    width: u32,
    height: u32,
    mode: RenderViewMode,
    show_grid: bool,
    show_annotations: bool,
    header_label: Option<&str>,
    want_mask: bool,
    time_sec: f32,
    filter: Option<&RenderSliceFilter>,
) -> (Vec<u8>, Option<Vec<u8>>) {
    let w = width.clamp(32, MAX_CAPTURE_DIMENSION) as usize;
    let h = height.clamp(32, MAX_CAPTURE_DIMENSION) as usize;
    // 2x2 SSAA up to 2048px; drop to 1x above 2048px so 4096x4096 stays <= 128 MiB.
    let ss = if w.max(h) > 2048 { 1usize } else { 2usize };
    let ss_w = w * ss;
    let ss_h = h * ss;
    let mut ss_buf = if let Some(hl) = scene.lights.iter().find(|l| l.light_type == "hemisphere") {
        RasterBuffer::new_with_sky_gradient(
            ss_w,
            ss_h,
            hl.color,
            hl.ground_color.unwrap_or([0.08, 0.08, 0.10]),
            hl.intensity,
        )
    } else {
        RasterBuffer::new_with_studio_gradient(ss_w, ss_h)
    };
    if want_mask {
        ss_buf.cov = vec![false; ss_w * ss_h];
    }

    let world_matrices = compute_node_world_matrices(scene);
    let node_aabbs = compute_node_world_aabbs(scene, &world_matrices);
    let mut scene_aabb = WorldAABB::empty();
    for (idx, aabb_opt) in node_aabbs.iter().enumerate() {
        let init_vis = scene.nodes.get(idx).map(|n| n.visible).unwrap_or(true);
        let layer_ok = filter
            .is_none_or(|f| f.layers.is_empty() || node_matches_layers(scene, idx, &f.layers));
        if init_vis && layer_ok {
            if let Some(aabb) = aabb_opt {
                scene_aabb.union(aabb);
            }
        }
    }
    if !scene_aabb.is_valid() {
        for aabb in node_aabbs.iter().flatten() {
            scene_aabb.union(aabb);
        }
    }

    let scene_fog = scene.fog.as_ref();
    let scene_fog_rgb =
        scene_fog.map(|f| crate::daylight::fog_color_srgb(&f.color)).unwrap_or([0; 3]);
    let aspect = (w as f32) / (h as f32);
    let (view, proj, eye_pos, _is_ortho) = compute_view_camera(scene, &scene_aabb, mode, aspect);
    let vp = mat4_mul(&proj, &view);
    let effective_vis = compute_effective_node_visibility(scene, &world_matrices, eye_pos);

    // Optional reference ground grid (or automatic floor line on Front/Top views)
    if show_grid || mode == RenderViewMode::Top || mode == RenderViewMode::Iso {
        let span = if scene_aabb.is_valid() {
            (scene_aabb.diagonal().ceil() as i32).clamp(4, 16)
        } else {
            5
        };
        draw_ground_grid(&mut ss_buf, &vp, span);
    } else if matches!(
        mode,
        RenderViewMode::Front | RenderViewMode::Back | RenderViewMode::Right | RenderViewMode::Left
    ) {
        // Draw y = 0.0m reference floor line
        let span = if scene_aabb.is_valid() { scene_aabb.diagonal().max(4.0) } else { 4.0 };
        ss_buf.draw_line_3d(
            &vp,
            [-span, 0.0, 0.0],
            [span, 0.0, 0.0],
            [34, 197, 94, 210],
            -0.0005,
            1,
        );
        ss_buf.draw_line_3d(
            &vp,
            [0.0, 0.0, -span],
            [0.0, 0.0, span],
            [34, 197, 94, 210],
            -0.0005,
            1,
        );
    }

    // In Top view, draw camera frustum indicator so agents see where the camera is looking
    if mode == RenderViewMode::Top {
        let cam = scene.camera.clone().unwrap_or(CameraConfig {
            fov: 45.0,
            position: [0.0, 2.0, 5.0],
            target: [0.0, 0.0, 0.0],
        });
        let fx = cam.target[0] - cam.position[0];
        let fz = cam.target[2] - cam.position[2];
        let flen = (fx * fx + fz * fz).sqrt();
        if flen > 1e-3 {
            let dx = fx / flen;
            let dz = fz / flen;
            let rx = -dz;
            let rz = dx;
            let half_fov = (cam.fov * 0.5).to_radians().tan();
            let cone_len = flen.clamp(1.2, 4.0);
            let left_pt = [
                cam.position[0] + (dx - rx * half_fov) * cone_len,
                cam.position[1],
                cam.position[2] + (dz - rz * half_fov) * cone_len,
            ];
            let right_pt = [
                cam.position[0] + (dx + rx * half_fov) * cone_len,
                cam.position[1],
                cam.position[2] + (dz + rz * half_fov) * cone_len,
            ];
            let cam_col = [245u8, 158, 11, 240];
            ss_buf.draw_line_3d(&vp, cam.position, left_pt, cam_col, -0.002, 1);
            ss_buf.draw_line_3d(&vp, cam.position, right_pt, cam_col, -0.002, 1);
            ss_buf.draw_line_3d(&vp, left_pt, right_pt, [245, 158, 11, 140], -0.002, 0);
        }
    }

    // Rasterize all meshes
    #[derive(Default)]
    struct DecodedMaterialMaps {
        base_color: Option<DecodedTexture>,
        metallic_roughness: Option<DecodedTexture>,
        normal: Option<DecodedTexture>,
        emissive: Option<DecodedTexture>,
        occlusion: Option<DecodedTexture>,
        lightmap: Option<(DecodedTexture, u32, f32)>,
        lightmap_electric: Option<(DecodedTexture, u32, f32)>,
        tsl: Option<crate::tsl::ValidatedTslGraph>,
    }
    let default_mat = Material3D::default();
    let default_maps = DecodedMaterialMaps::default();
    let decoded_maps: Vec<DecodedMaterialMaps> = scene
        .materials
        .iter()
        .map(|m| DecodedMaterialMaps {
            base_color: m.base_color_texture.as_deref().and_then(decode_png_data_uri),
            metallic_roughness: m
                .metallic_roughness_texture
                .as_deref()
                .and_then(decode_png_data_uri),
            normal: m.normal_texture.as_deref().and_then(decode_png_data_uri),
            emissive: m.emissive_texture.as_deref().and_then(decode_png_data_uri),
            occlusion: m.occlusion_texture.as_deref().and_then(decode_png_data_uri),
            lightmap: m
                .resolve_lightmap(None)
                .and_then(|(uri, tc, inten)| decode_png_data_uri(uri).map(|t| (t, tc, inten))),
            lightmap_electric: m.lightmap_electric.as_ref().and_then(|e| {
                let inten = if e.intensity.is_finite() { e.intensity.max(0.0) } else { 1.0 };
                decode_png_data_uri(&e.texture).map(|t| (t, e.tex_coord, inten))
            }),
            tsl: m.tsl.as_ref().and_then(|v| crate::tsl::validate_tsl_graph(v, &m.name).ok()),
        })
        .collect();
    let mut clipped_tris = Vec::with_capacity(4);
    let mut world_clip_a = Vec::with_capacity(4);
    let mut world_clip_b = Vec::with_capacity(4);
    let clip_planes: [(usize, Option<f32>, bool); 6] = match filter {
        Some(f) => [
            (0, f.clip_x, true),
            (0, f.clip_min_x, false),
            (1, f.clip_y, true),
            (1, f.clip_min_y, false),
            (2, f.clip_z, true),
            (2, f.clip_min_z, false),
        ],
        None => [
            (0, None, true),
            (0, None, false),
            (1, None, true),
            (1, None, false),
            (2, None, true),
            (2, None, false),
        ],
    };

    let node_count = if !scene.nodes.is_empty() { scene.nodes.len() } else { scene.meshes.len() };

    for node_idx in 0..node_count {
        if !effective_vis.get(node_idx).copied().unwrap_or(true) {
            continue;
        }
        if let Some(f) = filter {
            if !f.layers.is_empty() && !node_matches_layers(scene, node_idx, &f.layers) {
                continue;
            }
        }
        let (mesh_idx_opt, mut base_world, inst_matrices, inst_colors) = if !scene.nodes.is_empty()
        {
            let n = &scene.nodes[node_idx];
            let mut bw = world_matrices[node_idx];
            let bb_mode = n
                .xr_normalized
                .as_ref()
                .and_then(|v| v.get("billboard"))
                .or_else(|| n.xr_traits.as_ref().and_then(|v| v.get("billboard")));
            let bb_str = match bb_mode {
                Some(serde_json::Value::String(s)) if !s.is_empty() && s != "false" => {
                    Some(s.as_str())
                }
                Some(serde_json::Value::Bool(true)) => Some("capsule"),
                _ => None,
            };
            if let Some(mode_s) = bb_str {
                let sx = ((bw[0] * bw[0] + bw[1] * bw[1] + bw[2] * bw[2]).sqrt()).max(1e-6);
                let sy = ((bw[4] * bw[4] + bw[5] * bw[5] + bw[6] * bw[6]).sqrt()).max(1e-6);
                let sz = ((bw[8] * bw[8] + bw[9] * bw[9] + bw[10] * bw[10]).sqrt()).max(1e-6);
                let y_only = mode_s == "y" || mode_s == "cylindrical" || mode_s == "capsule";
                if y_only {
                    let dx = eye_pos[0] - bw[12];
                    let dz = eye_pos[2] - bw[14];
                    let dl = (dx * dx + dz * dz).sqrt();
                    let (bx, bz) = if dl > 1e-5 { (dx / dl, dz / dl) } else { (0.0, 1.0) };
                    bw[0] = bz * sx;
                    bw[1] = 0.0;
                    bw[2] = -bx * sx;
                    bw[4] = 0.0;
                    bw[5] = sy;
                    bw[6] = 0.0;
                    bw[8] = bx * sz;
                    bw[9] = 0.0;
                    bw[10] = bz * sz;
                } else {
                    bw[0] = view[0] * sx;
                    bw[1] = view[4] * sx;
                    bw[2] = view[8] * sx;
                    bw[4] = view[1] * sy;
                    bw[5] = view[5] * sy;
                    bw[6] = view[9] * sy;
                    bw[8] = view[2] * sz;
                    bw[9] = view[6] * sz;
                    bw[10] = view[10] * sz;
                }
            }
            (n.mesh, bw, n.instance_matrices.as_slice(), n.instance_colors.as_slice())
        } else {
            (Some(node_idx), world_matrices[node_idx], &[][..], &[][..])
        };
        let _ = &mut base_world;

        let Some(mesh_idx) = mesh_idx_opt else {
            continue;
        };
        let Some(mesh) = scene.meshes.get(mesh_idx) else {
            continue;
        };
        if mesh.positions.is_empty() {
            continue;
        }
        let draw_limit =
            if !mesh.indices.is_empty() { mesh.indices.len() } else { mesh.positions.len() };
        let fallback_group = [crate::scene::MeshMaterialGroup {
            start: 0,
            count: draw_limit,
            material_index: mesh.material_index,
            use_vertex_colors: !mesh.colors.is_empty(),
        }];
        let active_groups: &[crate::scene::MeshMaterialGroup] =
            if mesh.groups.is_empty() { &fallback_group } else { &mesh.groups };
        let has_uvs = !mesh.uvs.is_empty();
        let has_uvs1 = !mesh.uvs1.is_empty();
        let tri_count: usize =
            active_groups.iter().map(|g| g.count.min(draw_limit.saturating_sub(g.start)) / 3).sum();

        // Linear Blend Skinning (LBS): precompute joint_world * IBM matrices for skinned nodes.
        let joint_world_mats: Vec<Option<[f32; 16]>> = if !scene.nodes.is_empty()
            && !scene.skins.is_empty()
            && !mesh.joint_indices.is_empty()
            && mesh.joint_indices.len() == mesh.positions.len()
            && mesh.joint_weights.len() == mesh.positions.len()
        {
            scene
                .nodes
                .get(node_idx)
                .and_then(|n| n.skin)
                .and_then(|si| scene.skins.get(si))
                .map(|sk| {
                    sk.joints
                        .iter()
                        .enumerate()
                        .map(|(ji, &j_node)| {
                            let jw = world_matrices.get(j_node)?;
                            let ibm = sk.inverse_bind_matrices.get(ji).copied().unwrap_or([
                                1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0,
                                0.0, 0.0, 1.0,
                            ]);
                            Some(mat4_mul(jw, &ibm))
                        })
                        .collect()
                })
                .unwrap_or_default()
        } else {
            Vec::new()
        };
        let is_skinned = joint_world_mats.iter().any(|m| m.is_some());

        let inst_count = (inst_matrices.len() / 16).max(1);
        let has_inst = inst_matrices.len() >= 16;

        for inst in 0..inst_count {
            let model_mat = if has_inst {
                let mut im = [0.0f32; 16];
                im.copy_from_slice(&inst_matrices[inst * 16..(inst + 1) * 16]);
                mat4_mul(&base_world, &im)
            } else {
                base_world
            };
            let (normal_mat, det_sign) = mat4_normal_cofactor_and_det(&model_mat);
            let inst_tint = if has_inst && (inst + 1) * 3 <= inst_colors.len() {
                Some([inst_colors[inst * 3], inst_colors[inst * 3 + 1], inst_colors[inst * 3 + 2]])
            } else {
                None
            };

            let mut grp_idx = 0usize;
            let mut grp_tri_start = 0usize;

            for t_idx in 0..tri_count {
                while grp_idx < active_groups.len() {
                    let g = &active_groups[grp_idx];
                    let g_tris = g.count.min(draw_limit.saturating_sub(g.start)) / 3;
                    if t_idx < grp_tri_start + g_tris {
                        break;
                    }
                    grp_tri_start += g_tris;
                    grp_idx += 1;
                }
                let grp = &active_groups[grp_idx];
                let base_elem = grp.start + (t_idx - grp_tri_start) * 3;
                let mat = grp
                    .material_index
                    .and_then(|mi| scene.materials.get(mi))
                    .unwrap_or(&default_mat);
                let maps =
                    grp.material_index.and_then(|mi| decoded_maps.get(mi)).unwrap_or(&default_maps);
                let tex_opt = maps.base_color.as_ref();
                let tsl_opt = maps.tsl.as_ref();
                let has_tsl_frag =
                    tsl_opt.is_some_and(|tg| tg.fragment_reachable.iter().any(|&r| r));
                let has_pbr_maps = has_tsl_frag
                    || ((has_uvs || has_uvs1)
                        && (maps.lightmap.is_some()
                            || maps.lightmap_electric.is_some()
                            || maps.metallic_roughness.is_some()
                            || maps.normal.is_some()
                            || maps.emissive.is_some()
                            || maps.occlusion.is_some()));

                let (i0, i1, i2) = if !mesh.indices.is_empty() {
                    (
                        mesh.indices[base_elem] as usize,
                        mesh.indices[base_elem + 1] as usize,
                        mesh.indices[base_elem + 2] as usize,
                    )
                } else {
                    (base_elem, base_elem + 1, base_elem + 2)
                };
                if i0 >= mesh.positions.len()
                    || i1 >= mesh.positions.len()
                    || i2 >= mesh.positions.len()
                {
                    continue;
                }

                let uv0 = mesh.uvs.get(i0).copied().unwrap_or([0.0, 0.0]);
                let uv1 = mesh.uvs.get(i1).copied().unwrap_or([0.0, 0.0]);
                let uv2 = mesh.uvs.get(i2).copied().unwrap_or([0.0, 0.0]);
                let uv1_0 = mesh.uvs1.get(i0).copied().unwrap_or(uv0);
                let uv1_1 = mesh.uvs1.get(i1).copied().unwrap_or(uv1);
                let uv1_2 = mesh.uvs1.get(i2).copied().unwrap_or(uv2);

                let eval_vtx_norm = |vi: usize| -> [f32; 3] {
                    let mut ln = mesh.normals.get(vi).copied().unwrap_or([0.0, 1.0, 0.0]);
                    if !mesh.morph_targets.is_empty() && !mesh.morph_weights.is_empty() {
                        let mut morphed_n = false;
                        for (mt, &w) in mesh.morph_targets.iter().zip(mesh.morph_weights.iter()) {
                            if w.is_finite() && w.abs() > 1e-6 && !mt.normal_deltas.is_empty() {
                                if let Some(dn) = mt.normal_deltas.get(vi) {
                                    ln[0] += dn[0] * w;
                                    ln[1] += dn[1] * w;
                                    ln[2] += dn[2] * w;
                                    morphed_n = true;
                                }
                            }
                        }
                        if morphed_n {
                            ln = normalize3(ln);
                        }
                    }
                    ln
                };
                let ln0_raw = eval_vtx_norm(i0);
                let ln1_raw = eval_vtx_norm(i1);
                let ln2_raw = eval_vtx_norm(i2);

                let use_vc = grp.use_vertex_colors && !mesh.colors.is_empty();
                let it = inst_tint.unwrap_or([1.0, 1.0, 1.0]);
                let vtx_col = |vi: usize| -> [f32; 3] {
                    let c = if use_vc {
                        mesh.colors.get(vi).copied().unwrap_or([1.0, 1.0, 1.0])
                    } else {
                        [1.0, 1.0, 1.0]
                    };
                    [c[0] * it[0], c[1] * it[1], c[2] * it[2]]
                };
                let vc0 = vtx_col(i0);
                let vc1 = vtx_col(i1);
                let vc2 = vtx_col(i2);

                let eval_vtx_pos =
                    |vi: usize, uv_v: [f32; 2], ln_v: [f32; 3], vc_v: [f32; 3]| -> [f32; 3] {
                        let mut lp = mesh.positions[vi];
                        if !mesh.morph_targets.is_empty() && !mesh.morph_weights.is_empty() {
                            for (mt, &w) in mesh.morph_targets.iter().zip(mesh.morph_weights.iter())
                            {
                                if w.is_finite() && w.abs() > 1e-6 {
                                    if let Some(d) = mt.position_deltas.get(vi) {
                                        lp[0] += d[0] * w;
                                        lp[1] += d[1] * w;
                                        lp[2] += d[2] * w;
                                    }
                                }
                            }
                        }
                        if let Some(tg) = tsl_opt.filter(|g| g.uses_vertex_position) {
                            let wp_init = mat4_transform_point(&model_mat, lp);
                            let wn_init = mat3_transform_normal(&normal_mat, ln_v);
                            let vctx = crate::tsl::TslEvalContext {
                                position_local: lp,
                                position_world: wp_init,
                                normal_local: ln_v,
                                normal_world: wn_init,
                                view_direction: [0.0, 0.0, 1.0],
                                uv: uv_v,
                                vertex_color: [vc_v[0], vc_v[1], vc_v[2], 1.0],
                                instance_index: inst as f32,
                                time: time_sec,
                                uniform_overrides: None,
                            };
                            crate::tsl::evaluate_tsl_graph(tg, &vctx, true).position.unwrap_or(lp)
                        } else {
                            lp
                        }
                    };

                let lp0 = eval_vtx_pos(i0, uv0, ln0_raw, vc0);
                let lp1 = eval_vtx_pos(i1, uv1, ln1_raw, vc1);
                let lp2 = eval_vtx_pos(i2, uv2, ln2_raw, vc2);

                let skin_blend_mat = |vi: usize| -> [f32; 16] {
                    let ji = mesh.joint_indices[vi];
                    let jw = mesh.joint_weights[vi];
                    let mut m = [0.0f32; 16];
                    let mut wsum = 0.0f32;
                    for k in 0..4 {
                        let w = jw[k];
                        if w > 1e-6 {
                            if let Some(Some(jm)) = joint_world_mats.get(ji[k] as usize) {
                                for c in 0..16 {
                                    m[c] += jm[c] * w;
                                }
                                wsum += w;
                            }
                        }
                    }
                    if wsum <= 1e-6 {
                        model_mat
                    } else {
                        if (wsum - 1.0).abs() > 1e-5 {
                            let inv = 1.0 / wsum;
                            for c in &mut m {
                                *c *= inv;
                            }
                        }
                        m
                    }
                };
                let skin_xf_norm = |m: &[f32; 16], n: [f32; 3]| -> [f32; 3] {
                    let (cof, _) = mat4_normal_cofactor_and_det(m);
                    mat3_transform_normal(&cof, n)
                };

                let (wp0, wp1, wp2, sm0, sm1, sm2) = if is_skinned {
                    let m0 = skin_blend_mat(i0);
                    let m1 = skin_blend_mat(i1);
                    let m2 = skin_blend_mat(i2);
                    (
                        mat4_transform_point(&m0, lp0),
                        mat4_transform_point(&m1, lp1),
                        mat4_transform_point(&m2, lp2),
                        Some(m0),
                        Some(m1),
                        Some(m2),
                    )
                } else {
                    (
                        mat4_transform_point(&model_mat, lp0),
                        mat4_transform_point(&model_mat, lp1),
                        mat4_transform_point(&model_mat, lp2),
                        None,
                        None,
                        None,
                    )
                };

                let raw_face = cross3(
                    [wp1[0] - wp0[0], wp1[1] - wp0[1], wp1[2] - wp0[2]],
                    [wp2[0] - wp0[0], wp2[1] - wp0[1], wp2[2] - wp0[2]],
                );
                let tri_det_sign = match sm0 {
                    Some(ref m) => mat4_normal_cofactor_and_det(m).1,
                    None => det_sign,
                };
                let face_n = normalize3([
                    raw_face[0] * tri_det_sign,
                    raw_face[1] * tri_det_sign,
                    raw_face[2] * tri_det_sign,
                ]);
                let displaced_vtx = tsl_opt.is_some_and(|g| g.uses_vertex_position);
                let wn0 = if displaced_vtx {
                    face_n
                } else if ln0_raw[0] * ln0_raw[0]
                    + ln0_raw[1] * ln0_raw[1]
                    + ln0_raw[2] * ln0_raw[2]
                    > 1e-4
                    && !mesh.normals.is_empty()
                {
                    match sm0 {
                        Some(ref m) => skin_xf_norm(m, ln0_raw),
                        None => mat3_transform_normal(&normal_mat, ln0_raw),
                    }
                } else {
                    face_n
                };
                let wn1 = if displaced_vtx {
                    face_n
                } else if ln1_raw[0] * ln1_raw[0]
                    + ln1_raw[1] * ln1_raw[1]
                    + ln1_raw[2] * ln1_raw[2]
                    > 1e-4
                    && !mesh.normals.is_empty()
                {
                    match sm1 {
                        Some(ref m) => skin_xf_norm(m, ln1_raw),
                        None => mat3_transform_normal(&normal_mat, ln1_raw),
                    }
                } else {
                    face_n
                };
                let wn2 = if displaced_vtx {
                    face_n
                } else if ln2_raw[0] * ln2_raw[0]
                    + ln2_raw[1] * ln2_raw[1]
                    + ln2_raw[2] * ln2_raw[2]
                    > 1e-4
                    && !mesh.normals.is_empty()
                {
                    match sm2 {
                        Some(ref m) => skin_xf_norm(m, ln2_raw),
                        None => mat3_transform_normal(&normal_mat, ln2_raw),
                    }
                } else {
                    face_n
                };

                let v0 = ClipVertex {
                    clip: mat4_transform_vec4(&vp, wp0),
                    world_pos: wp0,
                    world_norm: wn0,
                    local_pos: lp0,
                    local_norm: normalize3(ln0_raw),
                    uv: uv0,
                    uv1: uv1_0,
                    color: vc0,
                };
                let v1 = ClipVertex {
                    clip: mat4_transform_vec4(&vp, wp1),
                    world_pos: wp1,
                    world_norm: wn1,
                    local_pos: lp1,
                    local_norm: normalize3(ln1_raw),
                    uv: uv1,
                    uv1: uv1_1,
                    color: vc1,
                };
                let v2 = ClipVertex {
                    clip: mat4_transform_vec4(&vp, wp2),
                    world_pos: wp2,
                    world_norm: wn2,
                    local_pos: lp2,
                    local_norm: normalize3(ln2_raw),
                    uv: uv2,
                    uv1: uv1_2,
                    color: vc2,
                };

                clipped_tris.clear();
                if filter.is_some_and(RenderSliceFilter::has_clips) {
                    world_clip_a.clear();
                    world_clip_a.push([v0, v1, v2]);
                    for &(axis, lim_opt, keep_le) in &clip_planes {
                        if let Some(limit) = lim_opt {
                            world_clip_b.clear();
                            for &tri in &world_clip_a {
                                clip_triangle_world_plane(
                                    tri,
                                    axis,
                                    limit,
                                    keep_le,
                                    &mut world_clip_b,
                                );
                            }
                            std::mem::swap(&mut world_clip_a, &mut world_clip_b);
                            if world_clip_a.is_empty() {
                                break;
                            }
                        }
                    }
                    for &wtri in &world_clip_a {
                        clip_triangle_near(wtri, &mut clipped_tris);
                    }
                } else {
                    clip_triangle_near([v0, v1, v2], &mut clipped_tris);
                }

                for ctri in &clipped_tris {
                    let inv_w0 = 1.0 / ctri[0].clip[3].abs().max(1e-5);
                    let inv_w1 = 1.0 / ctri[1].clip[3].abs().max(1e-5);
                    let inv_w2 = 1.0 / ctri[2].clip[3].abs().max(1e-5);

                    let sx0 = (ctri[0].clip[0] * inv_w0 * 0.5 + 0.5) * (ss_w as f32);
                    let sy0 = (0.5 - ctri[0].clip[1] * inv_w0 * 0.5) * (ss_h as f32);
                    let sz0 = ctri[0].clip[2] * inv_w0;

                    let sx1 = (ctri[1].clip[0] * inv_w1 * 0.5 + 0.5) * (ss_w as f32);
                    let sy1 = (0.5 - ctri[1].clip[1] * inv_w1 * 0.5) * (ss_h as f32);
                    let sz1 = ctri[1].clip[2] * inv_w1;

                    let sx2 = (ctri[2].clip[0] * inv_w2 * 0.5 + 0.5) * (ss_w as f32);
                    let sy2 = (0.5 - ctri[2].clip[1] * inv_w2 * 0.5) * (ss_h as f32);
                    let sz2 = ctri[2].clip[2] * inv_w2;

                    if !sx0.is_finite()
                        || !sy0.is_finite()
                        || !sz0.is_finite()
                        || !sx1.is_finite()
                        || !sy1.is_finite()
                        || !sz1.is_finite()
                        || !sx2.is_finite()
                        || !sy2.is_finite()
                        || !sz2.is_finite()
                    {
                        continue;
                    }

                    let area = (sx1 - sx0) * (sy2 - sy0) - (sy1 - sy0) * (sx2 - sx0);
                    if area.abs() < 1e-4 {
                        continue;
                    }
                    if !mat.double_sided && (area * det_sign) > 0.0 {
                        // In screen coords (+Y down), CCW in NDC has negative signed area
                        continue;
                    }

                    let min_x_f = sx0.min(sx1).min(sx2).floor();
                    let max_x_f = sx0.max(sx1).max(sx2).ceil();
                    let min_y_f = sy0.min(sy1).min(sy2).floor();
                    let max_y_f = sy0.max(sy1).max(sy2).ceil();
                    if max_x_f < 0.0
                        || min_x_f >= ss_w as f32
                        || max_y_f < 0.0
                        || min_y_f >= ss_h as f32
                    {
                        continue;
                    }
                    let min_x = min_x_f.max(0.0) as usize;
                    let max_x = (max_x_f as usize).min(ss_w - 1);
                    let min_y = min_y_f.max(0.0) as usize;
                    let max_y = (max_y_f as usize).min(ss_h - 1);
                    if min_x > max_x || min_y > max_y {
                        continue;
                    }

                    // Per-triangle world tangent/bitangent frame when normal mapping is active
                    let norm_use_uv1 = mat.normal_tex_coord == 1 && has_uvs1;
                    let (tri_t, tri_b) = if maps.normal.is_some() && (norm_use_uv1 || has_uvs) {
                        let dp1 = [
                            ctri[1].world_pos[0] - ctri[0].world_pos[0],
                            ctri[1].world_pos[1] - ctri[0].world_pos[1],
                            ctri[1].world_pos[2] - ctri[0].world_pos[2],
                        ];
                        let dp2 = [
                            ctri[2].world_pos[0] - ctri[0].world_pos[0],
                            ctri[2].world_pos[1] - ctri[0].world_pos[1],
                            ctri[2].world_pos[2] - ctri[0].world_pos[2],
                        ];
                        let (nu0, nu1, nu2) = if norm_use_uv1 {
                            (ctri[0].uv1, ctri[1].uv1, ctri[2].uv1)
                        } else {
                            (ctri[0].uv, ctri[1].uv, ctri[2].uv)
                        };
                        let du1 = nu1[0] - nu0[0];
                        let dv1 = nu1[1] - nu0[1];
                        let du2 = nu2[0] - nu0[0];
                        let dv2 = nu2[1] - nu0[1];
                        let uv_det = du1 * dv2 - dv1 * du2;
                        if uv_det.abs() > 1e-7 {
                            let inv = 1.0 / uv_det;
                            let t = normalize3([
                                (dp1[0] * dv2 - dp2[0] * dv1) * inv,
                                (dp1[1] * dv2 - dp2[1] * dv1) * inv,
                                (dp1[2] * dv2 - dp2[2] * dv1) * inv,
                            ]);
                            let b = normalize3([
                                (dp2[0] * du1 - dp1[0] * du2) * inv,
                                (dp2[1] * du1 - dp1[1] * du2) * inv,
                                (dp2[2] * du1 - dp1[2] * du2) * inv,
                            ]);
                            (t, b)
                        } else {
                            let ref_up = if face_n[1].abs() < 0.9 {
                                [0.0, 1.0, 0.0]
                            } else {
                                [1.0, 0.0, 0.0]
                            };
                            let t = normalize3(cross3(ref_up, face_n));
                            let b = normalize3(cross3(face_n, t));
                            (t, b)
                        }
                    } else {
                        ([1.0, 0.0, 0.0], [0.0, 1.0, 0.0])
                    };

                    // Per-vertex shading (fast Gouraud path when no per-pixel PBR maps are present)
                    let scene_exposure = scene.exposure.unwrap_or(1.0);
                    let (c0, c1, c2) = if !has_pbr_maps {
                        (
                            shade_pbr(
                                ctri[0].world_pos,
                                ctri[0].world_norm,
                                eye_pos,
                                mat,
                                Some(ctri[0].color),
                                &scene.lights,
                                scene_exposure,
                            ),
                            shade_pbr(
                                ctri[1].world_pos,
                                ctri[1].world_norm,
                                eye_pos,
                                mat,
                                Some(ctri[1].color),
                                &scene.lights,
                                scene_exposure,
                            ),
                            shade_pbr(
                                ctri[2].world_pos,
                                ctri[2].world_norm,
                                eye_pos,
                                mat,
                                Some(ctri[2].color),
                                &scene.lights,
                                scene_exposure,
                            ),
                        )
                    } else {
                        ([0; 4], [0; 4], [0; 4])
                    };

                    let inv_area = 1.0 / area;
                    for py in min_y..=max_y {
                        let fy = py as f32 + 0.5;
                        for px in min_x..=max_x {
                            let fx = px as f32 + 0.5;
                            let w0 = ((sx1 - fx) * (sy2 - fy) - (sy1 - fy) * (sx2 - fx)) * inv_area;
                            let w1 = ((sx2 - fx) * (sy0 - fy) - (sy2 - fy) * (sx0 - fx)) * inv_area;
                            let w2 = 1.0 - w0 - w1;
                            if w0 >= -1e-4 && w1 >= -1e-4 && w2 >= -1e-4 {
                                let z = w0 * sz0 + w1 * sz1 + w2 * sz2;
                                if z >= -1.0 && z <= 1.0 {
                                    let pw0 = (w0 * inv_w0).max(0.0);
                                    let pw1 = (w1 * inv_w1).max(0.0);
                                    let pw2 = (w2 * inv_w2).max(0.0);
                                    let psum = (pw0 + pw1 + pw2).max(1e-6);
                                    let b0 = pw0 / psum;
                                    let b1 = pw1 / psum;
                                    let b2 = pw2 / psum;
                                    let u = b0 * ctri[0].uv[0]
                                        + b1 * ctri[1].uv[0]
                                        + b2 * ctri[2].uv[0];
                                    let v = b0 * ctri[0].uv[1]
                                        + b1 * ctri[1].uv[1]
                                        + b2 * ctri[2].uv[1];
                                    let (u1, v1) = if has_uvs1 {
                                        (
                                            b0 * ctri[0].uv1[0]
                                                + b1 * ctri[1].uv1[0]
                                                + b2 * ctri[2].uv1[0],
                                            b0 * ctri[0].uv1[1]
                                                + b1 * ctri[1].uv1[1]
                                                + b2 * ctri[2].uv1[1],
                                        )
                                    } else {
                                        (u, v)
                                    };
                                    let uv_for = |tc: u32| -> [f32; 2] {
                                        if tc == 1 && has_uvs1 {
                                            [u1, v1]
                                        } else {
                                            [u, v]
                                        }
                                    };
                                    let mut rgba = if has_pbr_maps {
                                        let base_tex_lin = tex_opt.map(|tex| {
                                            let ts = if mat.base_color_tex_coord == 1 && has_uvs1 {
                                                tex.sample_srgb([u1, v1])
                                            } else if has_uvs {
                                                tex.sample_srgb([u, v])
                                            } else {
                                                tex.avg_srgb
                                            };
                                            [
                                                (ts[0] as f32 / 255.0).powf(2.2),
                                                (ts[1] as f32 / 255.0).powf(2.2),
                                                (ts[2] as f32 / 255.0).powf(2.2),
                                                ts[3] as f32 / 255.0,
                                            ]
                                        });
                                        if mat.alpha_mask && !has_tsl_frag {
                                            let eff_alpha = mat.base_color[3]
                                                * base_tex_lin.map_or(1.0, |bt| bt[3]);
                                            if eff_alpha < mat.alpha_cutoff {
                                                continue;
                                            }
                                        }
                                        let wp = [
                                            b0 * ctri[0].world_pos[0]
                                                + b1 * ctri[1].world_pos[0]
                                                + b2 * ctri[2].world_pos[0],
                                            b0 * ctri[0].world_pos[1]
                                                + b1 * ctri[1].world_pos[1]
                                                + b2 * ctri[2].world_pos[1],
                                            b0 * ctri[0].world_pos[2]
                                                + b1 * ctri[1].world_pos[2]
                                                + b2 * ctri[2].world_pos[2],
                                        ];
                                        let mut n = normalize3([
                                            b0 * ctri[0].world_norm[0]
                                                + b1 * ctri[1].world_norm[0]
                                                + b2 * ctri[2].world_norm[0],
                                            b0 * ctri[0].world_norm[1]
                                                + b1 * ctri[1].world_norm[1]
                                                + b2 * ctri[2].world_norm[1],
                                            b0 * ctri[0].world_norm[2]
                                                + b1 * ctri[1].world_norm[2]
                                                + b2 * ctri[2].world_norm[2],
                                        ]);
                                        if let Some(ref norm_tex) = maps.normal {
                                            let ns = mat.normal_scale.max(0.0);
                                            let tn =
                                                norm_tex.sample_srgb(uv_for(mat.normal_tex_coord));
                                            let tx = ((tn[0] as f32 / 255.0) * 2.0 - 1.0) * ns;
                                            let ty = ((tn[1] as f32 / 255.0) * 2.0 - 1.0) * ns;
                                            let tz = ((tn[2] as f32 / 255.0) * 2.0 - 1.0).max(0.05);
                                            n = normalize3([
                                                tri_t[0] * tx + tri_b[0] * ty + n[0] * tz,
                                                tri_t[1] * tx + tri_b[1] * ty + n[1] * tz,
                                                tri_t[2] * tx + tri_b[2] * ty + n[2] * tz,
                                            ]);
                                        }
                                        let (rough_scale, metal_scale) =
                                            if let Some(ref mr_tex) = maps.metallic_roughness {
                                                let mr = mr_tex.sample_srgb(uv_for(
                                                    mat.metallic_roughness_tex_coord,
                                                ));
                                                (mr[1] as f32 / 255.0, mr[2] as f32 / 255.0)
                                            } else {
                                                (1.0, 1.0)
                                            };
                                        let ao_factor = if let Some(ref occ_tex) = maps.occlusion {
                                            let occ = occ_tex
                                                .sample_srgb(uv_for(mat.occlusion_tex_coord));
                                            let os = mat.occlusion_strength.clamp(0.0, 1.0);
                                            1.0 + os * ((occ[0] as f32 / 255.0) - 1.0)
                                        } else {
                                            1.0
                                        };
                                        let mut emissive_add =
                                            if let Some(ref em_tex) = maps.emissive {
                                                let em = em_tex
                                                    .sample_srgb(uv_for(mat.emissive_tex_coord));
                                                [
                                                    mat.emissive_factor[0]
                                                        * ((em[0] as f32 / 255.0).powf(2.2)),
                                                    mat.emissive_factor[1]
                                                        * ((em[1] as f32 / 255.0).powf(2.2)),
                                                    mat.emissive_factor[2]
                                                        * ((em[2] as f32 / 255.0).powf(2.2)),
                                                ]
                                            } else {
                                                mat.emissive_factor
                                            };
                                        let vc_interp = [
                                            b0 * ctri[0].color[0]
                                                + b1 * ctri[1].color[0]
                                                + b2 * ctri[2].color[0],
                                            b0 * ctri[0].color[1]
                                                + b1 * ctri[1].color[1]
                                                + b2 * ctri[2].color[1],
                                            b0 * ctri[0].color[2]
                                                + b1 * ctri[1].color[2]
                                                + b2 * ctri[2].color[2],
                                        ];
                                        let mut pixel_mat;
                                        let active_mat_pair = if let Some(tg) =
                                            tsl_opt.filter(|_| has_tsl_frag)
                                        {
                                            let lp_interp = [
                                                b0 * ctri[0].local_pos[0]
                                                    + b1 * ctri[1].local_pos[0]
                                                    + b2 * ctri[2].local_pos[0],
                                                b0 * ctri[0].local_pos[1]
                                                    + b1 * ctri[1].local_pos[1]
                                                    + b2 * ctri[2].local_pos[1],
                                                b0 * ctri[0].local_pos[2]
                                                    + b1 * ctri[1].local_pos[2]
                                                    + b2 * ctri[2].local_pos[2],
                                            ];
                                            let ln_interp = normalize3([
                                                b0 * ctri[0].local_norm[0]
                                                    + b1 * ctri[1].local_norm[0]
                                                    + b2 * ctri[2].local_norm[0],
                                                b0 * ctri[0].local_norm[1]
                                                    + b1 * ctri[1].local_norm[1]
                                                    + b2 * ctri[2].local_norm[1],
                                                b0 * ctri[0].local_norm[2]
                                                    + b1 * ctri[1].local_norm[2]
                                                    + b2 * ctri[2].local_norm[2],
                                            ]);
                                            let view_dir = normalize3([
                                                eye_pos[0] - wp[0],
                                                eye_pos[1] - wp[1],
                                                eye_pos[2] - wp[2],
                                            ]);
                                            let v_col =
                                                [vc_interp[0], vc_interp[1], vc_interp[2], 1.0];
                                            let fctx = crate::tsl::TslEvalContext {
                                                position_local: lp_interp,
                                                position_world: wp,
                                                normal_local: ln_interp,
                                                normal_world: n,
                                                view_direction: view_dir,
                                                uv: [u, v],
                                                vertex_color: v_col,
                                                instance_index: inst as f32,
                                                time: time_sec,
                                                uniform_overrides: None,
                                            };
                                            let mut tsl_wrote_color = false;
                                            let ev =
                                                crate::tsl::evaluate_tsl_graph(tg, &fctx, false);
                                            pixel_mat = mat.clone();
                                            if let Some(col) = ev.color {
                                                pixel_mat.base_color[0] = col[0];
                                                pixel_mat.base_color[1] = col[1];
                                                pixel_mat.base_color[2] = col[2];
                                                tsl_wrote_color = true;
                                            }
                                            if let Some(opac) = ev.opacity {
                                                pixel_mat.base_color[3] = opac;
                                            }
                                            if let Some(r) = ev.roughness {
                                                pixel_mat.roughness = r;
                                            }
                                            if let Some(m_val) = ev.metalness {
                                                pixel_mat.metallic = m_val;
                                            }
                                            if let Some(em) = ev.emissive {
                                                emissive_add = em;
                                            }
                                            if let Some(bn) = ev.bump {
                                                let ns = ev.normal_scale.unwrap_or(1.0);
                                                n = normalize3([
                                                    n[0] + (bn[0] - n[0]) * ns,
                                                    n[1] + (bn[1] - n[1]) * ns,
                                                    n[2] + (bn[2] - n[2]) * ns,
                                                ]);
                                            }
                                            (Some(&pixel_mat), tsl_wrote_color)
                                        } else {
                                            (None, false)
                                        };
                                        let active_mat = active_mat_pair.0.unwrap_or(mat);
                                        if mat.alpha_mask && has_tsl_frag {
                                            let eff_alpha = active_mat.base_color[3]
                                                * base_tex_lin.map_or(1.0, |bt| bt[3]);
                                            if eff_alpha < mat.alpha_cutoff {
                                                continue;
                                            }
                                        }
                                        let tsl_wrote_color = active_mat_pair.1;
                                        let mut lightmap_irradiance = maps.lightmap.as_ref().map(
                                            |(lm_tex, lm_tc, lm_int)| {
                                                let s = lm_tex.sample_srgb(uv_for(*lm_tc));
                                                [
                                                    (s[0] as f32 / 255.0).powf(2.2) * *lm_int,
                                                    (s[1] as f32 / 255.0).powf(2.2) * *lm_int,
                                                    (s[2] as f32 / 255.0).powf(2.2) * *lm_int,
                                                ]
                                            },
                                        );
                                        if let Some((el_tex, el_tc, el_int)) =
                                            maps.lightmap_electric.as_ref()
                                        {
                                            let s = el_tex.sample_srgb(uv_for(*el_tc));
                                            let add = [
                                                (s[0] as f32 / 255.0).powf(2.2) * *el_int,
                                                (s[1] as f32 / 255.0).powf(2.2) * *el_int,
                                                (s[2] as f32 / 255.0).powf(2.2) * *el_int,
                                            ];
                                            lightmap_irradiance = Some(match lightmap_irradiance {
                                                Some(b) => {
                                                    [b[0] + add[0], b[1] + add[1], b[2] + add[2]]
                                                }
                                                None => add,
                                            });
                                        }
                                        let mut shaded = shade_pbr_ext(
                                            wp,
                                            n,
                                            eye_pos,
                                            active_mat,
                                            base_tex_lin,
                                            rough_scale,
                                            metal_scale,
                                            ao_factor,
                                            emissive_add,
                                            lightmap_irradiance,
                                            if tsl_wrote_color { None } else { Some(vc_interp) },
                                            &scene.lights,
                                            scene_exposure,
                                        );
                                        if mat.alpha_mask {
                                            shaded[3] = 255;
                                        }
                                        shaded
                                    } else {
                                        let texel_opt = tex_opt.map(|tex| {
                                            if mat.base_color_tex_coord == 1 && has_uvs1 {
                                                tex.sample_srgb([u1, v1])
                                            } else if has_uvs {
                                                tex.sample_srgb([u, v])
                                            } else {
                                                tex.avg_srgb
                                            }
                                        });
                                        if mat.alpha_mask {
                                            let eff_alpha = mat.base_color[3]
                                                * texel_opt.map_or(1.0, |tx| tx[3] as f32 / 255.0);
                                            if eff_alpha < mat.alpha_cutoff {
                                                continue;
                                            }
                                        }
                                        let mut out = [
                                            (b0 * c0[0] as f32
                                                + b1 * c1[0] as f32
                                                + b2 * c2[0] as f32)
                                                .round()
                                                as u8,
                                            (b0 * c0[1] as f32
                                                + b1 * c1[1] as f32
                                                + b2 * c2[1] as f32)
                                                .round()
                                                as u8,
                                            (b0 * c0[2] as f32
                                                + b1 * c1[2] as f32
                                                + b2 * c2[2] as f32)
                                                .round()
                                                as u8,
                                            c0[3],
                                        ];
                                        if let Some(texel) = texel_opt {
                                            out[0] = ((out[0] as u32 * texel[0] as u32 + 127) / 255)
                                                as u8;
                                            out[1] = ((out[1] as u32 * texel[1] as u32 + 127) / 255)
                                                as u8;
                                            out[2] = ((out[2] as u32 * texel[2] as u32 + 127) / 255)
                                                as u8;
                                            out[3] = ((out[3] as u32 * texel[3] as u32 + 127) / 255)
                                                as u8;
                                        }
                                        if mat.alpha_mask {
                                            out[3] = 255;
                                        }
                                        out
                                    };
                                    if let Some(fog) = scene_fog {
                                        let fx = b0 * ctri[0].world_pos[0]
                                            + b1 * ctri[1].world_pos[0]
                                            + b2 * ctri[2].world_pos[0]
                                            - eye_pos[0];
                                        let fy = b0 * ctri[0].world_pos[1]
                                            + b1 * ctri[1].world_pos[1]
                                            + b2 * ctri[2].world_pos[1]
                                            - eye_pos[1];
                                        let fz = b0 * ctri[0].world_pos[2]
                                            + b1 * ctri[1].world_pos[2]
                                            + b2 * ctri[2].world_pos[2]
                                            - eye_pos[2];
                                        let dist = (fx * fx + fy * fy + fz * fz).sqrt();
                                        let ff = crate::daylight::fog_factor(fog, dist);
                                        if ff > 1e-4 {
                                            let srgb_to_lin = |s: f32| -> f32 {
                                                if s <= 0.04045 {
                                                    s / 12.92
                                                } else {
                                                    ((s + 0.055) / 1.055).powf(2.4)
                                                }
                                            };
                                            let lin_to_srgb = |l: f32| -> f32 {
                                                if l <= 0.0031308 {
                                                    l * 12.92
                                                } else {
                                                    1.055 * l.powf(1.0 / 2.4) - 0.055
                                                }
                                            };
                                            for c in 0..3 {
                                                let l0 = srgb_to_lin((rgba[c] as f32) / 255.0);
                                                let l1 =
                                                    srgb_to_lin((scene_fog_rgb[c] as f32) / 255.0);
                                                let blended = lin_to_srgb(l0 + (l1 - l0) * ff);
                                                rgba[c] =
                                                    (blended * 255.0).round().clamp(0.0, 255.0)
                                                        as u8;
                                            }
                                        }
                                    }
                                    if !ss_buf.cov.is_empty() && rgba[3] >= 32 {
                                        let ci = py * ss_buf.w + px;
                                        if ci < ss_buf.cov.len() && z <= ss_buf.depth[ci] {
                                            ss_buf.cov[ci] = true;
                                        }
                                    }
                                    ss_buf.blend_pixel(px, py, z, rgba);
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // Optional AABB wireframes (de-cluttered: top 6 largest nodes + overall scene AABB)
    let mut ranked_aabbs: Vec<(usize, &WorldAABB, f32)> = Vec::new();
    if show_annotations {
        for (idx, aabb_opt) in node_aabbs.iter().enumerate() {
            let layer_ok = filter
                .is_none_or(|f| f.layers.is_empty() || node_matches_layers(scene, idx, &f.layers));
            if effective_vis.get(idx).copied().unwrap_or(true) && layer_ok {
                if let Some(aabb) = aabb_opt {
                    if filter.is_some_and(|f| !f.intersects_aabb(aabb)) {
                        continue;
                    }
                    let diag = aabb.diagonal();
                    if diag > 1e-4 && diag.is_finite() {
                        ranked_aabbs.push((idx, aabb, diag));
                    }
                }
            }
        }
        ranked_aabbs.sort_by(|a, b| b.2.partial_cmp(&a.2).unwrap_or(std::cmp::Ordering::Equal));
        if ranked_aabbs.len() > 6 && scene_aabb.is_valid() {
            draw_aabb_wireframe(&mut ss_buf, &vp, &scene_aabb, [56, 189, 248, 150]);
        }
        for &(_idx, aabb, _diag) in ranked_aabbs.iter().take(6) {
            draw_aabb_wireframe(&mut ss_buf, &vp, aabb, [56, 189, 248, 200]);
        }
    }

    // Downsample 2x2 SSAA (or copy 1x when > 2048px) -> w x h
    let mask = if want_mask {
        let mut m = vec![0u8; w * h];
        if ss == 1 {
            for (dst, &cov) in m.iter_mut().zip(ss_buf.cov.iter()) {
                if cov {
                    *dst = 255;
                }
            }
        } else {
            for y in 0..h {
                for x in 0..w {
                    let r0 = (y * 2) * ss_w + x * 2;
                    let r1 = r0 + ss_w;
                    let hits = ss_buf.cov[r0] as u8
                        + ss_buf.cov[r0 + 1] as u8
                        + ss_buf.cov[r1] as u8
                        + ss_buf.cov[r1 + 1] as u8;
                    if hits >= 2 {
                        m[y * w + x] = 255;
                    }
                }
            }
        }
        Some(m)
    } else {
        None
    };
    let mut out_rgba = vec![0u8; w * h * 4];
    if ss == 1 {
        for (i, p) in ss_buf.color.iter().enumerate() {
            let dst = i * 4;
            out_rgba[dst] = p[0];
            out_rgba[dst + 1] = p[1];
            out_rgba[dst + 2] = p[2];
            out_rgba[dst + 3] = 255;
        }
    } else {
        for y in 0..h {
            for x in 0..w {
                let p00 = ss_buf.color[(y * 2) * ss_w + (x * 2)];
                let p10 = ss_buf.color[(y * 2) * ss_w + (x * 2 + 1)];
                let p01 = ss_buf.color[(y * 2 + 1) * ss_w + (x * 2)];
                let p11 = ss_buf.color[(y * 2 + 1) * ss_w + (x * 2 + 1)];
                let dst = (y * w + x) * 4;
                out_rgba[dst] =
                    ((p00[0] as u32 + p10[0] as u32 + p01[0] as u32 + p11[0] as u32 + 2) >> 2)
                        as u8;
                out_rgba[dst + 1] =
                    ((p00[1] as u32 + p10[1] as u32 + p01[1] as u32 + p11[1] as u32 + 2) >> 2)
                        as u8;
                out_rgba[dst + 2] =
                    ((p00[2] as u32 + p10[2] as u32 + p01[2] as u32 + p11[2] as u32 + 2) >> 2)
                        as u8;
                out_rgba[dst + 3] = 255;
            }
        }
    }

    // Draw non-overlapping 2D node name labels (up to 6 largest nodes) if annotations enabled
    if show_annotations {
        let mut placed_boxes: Vec<[i32; 4]> = vec![[0, 0, 180, 26]];
        for &(i, aabb, _diag) in &ranked_aabbs {
            if placed_boxes.len() >= 7 {
                break;
            }
            let label_name = if !scene.nodes.is_empty() {
                let n = &scene.nodes[i];
                if !n.name.is_empty() {
                    n.name.as_str()
                } else if let Some(mi) = n.mesh {
                    scene.meshes.get(mi).map(|m| m.name.as_str()).unwrap_or("")
                } else {
                    ""
                }
            } else {
                scene.meshes.get(i).map(|m| m.name.as_str()).unwrap_or("")
            };
            if label_name.is_empty() {
                continue;
            }
            let top_center = [aabb.center()[0], aabb.max[1], aabb.center()[2]];
            let clip = mat4_transform_vec4(&vp, top_center);
            if clip[3] > 0.05 {
                let nx = clip[0] / clip[3];
                let ny = clip[1] / clip[3];
                if (-0.98..=0.98).contains(&nx) && (-0.98..=0.98).contains(&ny) {
                    let sx = ((nx * 0.5 + 0.5) * (w as f32)) as i32;
                    let sy = ((0.5 - ny * 0.5) * (h as f32)) as i32 - 10;
                    let truncated: String = label_name.chars().take(18).collect();
                    let text_w = (truncated.len() as i32) * 6;
                    let box_w = text_w + 8;
                    let box_h = 15;
                    let lx = (sx - text_w / 2).clamp(4, (w as i32 - box_w - 4).max(4));
                    let ly = sy.clamp(24, (h as i32 - box_h - 4).max(24));
                    let candidate = [lx - 4, ly - 3, lx + box_w + 4, ly + box_h + 3];
                    let overlaps = placed_boxes.iter().any(|b| {
                        candidate[0] < b[2]
                            && candidate[2] > b[0]
                            && candidate[1] < b[3]
                            && candidate[3] > b[1]
                    });
                    if !overlaps {
                        placed_boxes.push(candidate);
                        draw_label_badge(
                            &mut out_rgba,
                            w,
                            h,
                            lx as usize,
                            ly as usize,
                            &truncated,
                            [56, 189, 248, 255],
                            1,
                        );
                    }
                }
            }
        }
    }

    if let Some(hdr) = header_label {
        draw_label_badge(&mut out_rgba, w, h, 8, 8, hdr, [248, 250, 252, 255], 1);
    }

    (out_rgba, mask)
}

/// Renders the scene according to [`RenderOptions`] (Single View or 4-Up Quad Contact Sheet)
/// and returns `(final_width, final_height, rgba_bytes)`.
pub fn render_scene_rgba(scene: &SceneGraph, opts: &RenderOptions) -> (u32, u32, Vec<u8>) {
    render_scene_rgba_filtered(scene, opts, &RenderSliceFilter::default())
}

/// Caps non-shadow `point`/`spot` lights in `scene` to `max_active` (subtracting shadow-casting
/// local lights) using [`crate::scene::select_active_local_lights_oriented`]. Returns `true` if modified.
pub fn apply_max_active_local_lights(
    scene: &mut SceneGraph,
    max_active: Option<u32>,
    fallback_cam: [f64; 3],
) -> bool {
    let Some(cap) = max_active else { return false };
    let mut unmanaged_local = 0usize;
    let mut candidates = Vec::new();
    for (idx, l) in scene.lights.iter().enumerate() {
        let lt = l.light_type.as_str();
        if lt != "point" && lt != "spot" {
            continue;
        }
        if l.shadow.as_ref().is_some_and(|s| s.cast) {
            if l.intensity > crate::scene::LOCAL_LIGHT_MIN_INTENSITY as f32 {
                unmanaged_local += 1;
            }
            continue;
        }
        candidates.push(crate::scene::LocalLightCandidate {
            id: idx,
            position: [l.position[0] as f64, l.position[1] as f64, l.position[2] as f64],
            intensity: if l.intensity <= crate::scene::LOCAL_LIGHT_MIN_INTENSITY as f32 {
                0.0
            } else {
                l.intensity as f64
            },
            range: l.range as f64,
            is_currently_active: false,
            direction: if lt == "spot" {
                Some(
                    l.direction
                        .map(|d| [d[0] as f64, d[1] as f64, d[2] as f64])
                        .unwrap_or([0.0, -1.0, 0.0]),
                )
            } else {
                None
            },
            cone_angle_rad: if lt == "spot" {
                Some(if l.outer_cone_angle > 0.0 {
                    l.outer_cone_angle as f64
                } else {
                    std::f64::consts::FRAC_PI_3
                })
            } else {
                None
            },
        });
    }
    let budget = (cap as usize).saturating_sub(unmanaged_local);
    if candidates.len() <= budget {
        return false;
    }
    let cam_pos = scene
        .camera
        .as_ref()
        .map(|c| [c.position[0] as f64, c.position[1] as f64, c.position[2] as f64])
        .unwrap_or(fallback_cam);
    let cam_fwd = scene.camera.as_ref().map(|c| {
        [
            c.target[0] as f64 - c.position[0] as f64,
            c.target[1] as f64 - c.position[1] as f64,
            c.target[2] as f64 - c.position[2] as f64,
        ]
    });
    let keep: std::collections::HashSet<usize> = crate::scene::select_active_local_lights_oriented(
        &candidates,
        cam_pos,
        cam_fwd,
        budget,
        None,
        crate::scene::LOCAL_LIGHT_HYSTERESIS_FACTOR,
    )
    .into_iter()
    .collect();
    let eligible: std::collections::HashSet<usize> = candidates.iter().map(|c| c.id).collect();
    let mut idx = 0usize;
    let before = scene.lights.len();
    scene.lights.retain(|_| {
        let cur = idx;
        idx += 1;
        !eligible.contains(&cur) || keep.contains(&cur)
    });
    scene.lights.len() != before
}

/// Renders the scene according to [`RenderOptions`] with optional world-space clip planes
/// and layer filtering ([`RenderSliceFilter`]).
pub fn render_scene_rgba_filtered(
    scene: &SceneGraph,
    opts: &RenderOptions,
    filter: &RenderSliceFilter,
) -> (u32, u32, Vec<u8>) {
    let mood_owned = opts.mood.as_deref().and_then(|m| {
        crate::daylight::apply_daylight_to_scene(
            scene,
            m,
            opts.sun_azimuth_deg,
            opts.daylight_lamps,
        )
    });
    let base_scene = mood_owned.as_ref().map(|(s, _)| s).unwrap_or(scene);
    let lm_mood_owned = opts.mood.as_deref().and_then(|mood_name| {
        if !base_scene.materials.iter().any(|m| !m.lightmap_moods.is_empty()) {
            return None;
        }
        let mut cloned = base_scene.clone();
        let mut changed = false;
        for m in &mut cloned.materials {
            if let Some((uri, tc, inten)) = m.resolve_lightmap(Some(mood_name)) {
                let uri_owned = uri.to_string();
                if m.lightmap_texture.as_deref() != Some(uri_owned.as_str())
                    || m.lightmap_tex_coord != tc
                    || (m.lightmap_intensity - inten).abs() > 1e-6
                {
                    m.lightmap_texture = Some(uri_owned);
                    m.lightmap_tex_coord = tc;
                    m.lightmap_intensity = inten;
                    changed = true;
                }
            }
        }
        if changed {
            Some(cloned)
        } else {
            None
        }
    });
    let pre_cap_scene = lm_mood_owned.as_ref().unwrap_or(base_scene);
    let capped_owned = opts.max_active_local_lights.and_then(|cap| {
        let local_cnt = pre_cap_scene
            .lights
            .iter()
            .filter(|l| l.light_type == "point" || l.light_type == "spot")
            .count();
        if local_cnt <= cap as usize {
            return None;
        }
        let mut cloned = pre_cap_scene.clone();
        if apply_max_active_local_lights(&mut cloned, Some(cap), [0.0, 0.0, 0.0]) {
            Some(cloned)
        } else {
            None
        }
    });
    let scene = capped_owned.as_ref().unwrap_or(pre_cap_scene);
    if opts.view == RenderViewMode::Quad {
        let cell_w = (opts.width / 2).clamp(128, MAX_CAPTURE_DIMENSION / 2);
        let cell_h = (opts.height / 2).clamp(128, MAX_CAPTURE_DIMENSION / 2);
        let full_w = (cell_w * 2) as usize;
        let full_h = (cell_h * 2) as usize;

        let q_cam = render_viewport_rgba_filtered(
            scene,
            cell_w,
            cell_h,
            RenderViewMode::Camera,
            opts.show_grid,
            opts.show_annotations,
            Some("CAMERA"),
            0.0,
            filter,
        );
        let q_front = render_viewport_rgba_filtered(
            scene,
            cell_w,
            cell_h,
            RenderViewMode::Front,
            opts.show_grid,
            opts.show_annotations,
            Some("FRONT +Z (Y=0 FLOOR)"),
            0.0,
            filter,
        );
        let q_top = render_viewport_rgba_filtered(
            scene,
            cell_w,
            cell_h,
            RenderViewMode::Top,
            true,
            opts.show_annotations,
            Some("TOP +Y (FRUSTUM)"),
            0.0,
            filter,
        );
        let q_iso = render_viewport_rgba_filtered(
            scene,
            cell_w,
            cell_h,
            RenderViewMode::Iso,
            true,
            opts.show_annotations,
            Some("ISO 45 DEG"),
            0.0,
            filter,
        );

        let mut canvas = vec![0u8; full_w * full_h * 4];
        let cw = cell_w as usize;
        let ch = cell_h as usize;

        let blit = |dst: &mut [u8], src: &[u8], ox: usize, oy: usize| {
            for y in 0..ch {
                let dst_row = ((oy + y) * full_w + ox) * 4;
                let src_row = y * cw * 4;
                dst[dst_row..dst_row + cw * 4].copy_from_slice(&src[src_row..src_row + cw * 4]);
            }
        };
        blit(&mut canvas, &q_cam, 0, 0);
        blit(&mut canvas, &q_front, cw, 0);
        blit(&mut canvas, &q_top, 0, ch);
        blit(&mut canvas, &q_iso, cw, ch);

        // Draw crisp 2px divider crosshairs between the 4 viewports
        for y in 0..full_h {
            for dx in [cw.saturating_sub(1), cw] {
                let idx = (y * full_w + dx) * 4;
                canvas[idx..idx + 4].copy_from_slice(&[51, 65, 85, 255]);
            }
        }
        for x in 0..full_w {
            for dy in [ch.saturating_sub(1), ch] {
                let idx = (dy * full_w + x) * 4;
                canvas[idx..idx + 4].copy_from_slice(&[51, 65, 85, 255]);
            }
        }

        (full_w as u32, full_h as u32, canvas)
    } else {
        let default_hdr = match opts.view {
            RenderViewMode::Camera => "CAMERA",
            RenderViewMode::Front => "FRONT +Z",
            RenderViewMode::Back => "BACK -Z",
            RenderViewMode::Top => "TOP +Y",
            RenderViewMode::Right => "RIGHT +X",
            RenderViewMode::Left => "LEFT -X",
            RenderViewMode::Iso => "ISO 45 DEG",
            RenderViewMode::Quad => "QUAD",
        };
        let hdr = opts.label_override.as_deref().unwrap_or(default_hdr);
        let out_w = opts.width.clamp(32, MAX_CAPTURE_DIMENSION);
        let out_h = opts.height.clamp(32, MAX_CAPTURE_DIMENSION);
        let rgba = render_viewport_rgba_filtered(
            scene,
            out_w,
            out_h,
            opts.view,
            opts.show_grid,
            opts.show_annotations,
            Some(hdr),
            0.0,
            filter,
        );
        (out_w, out_h, rgba)
    }
}

/// Stitches multiple `(width, height, rgba)` frames horizontally into a single Filmstrip RGBA
/// image.
pub fn stitch_filmstrip_horizontal(
    frame_w: u32,
    frame_h: u32,
    frames: &[Vec<u8>],
) -> (u32, u32, Vec<u8>) {
    if frames.is_empty() {
        return (1, 1, vec![0, 0, 0, 255]);
    }
    let fw = frame_w as usize;
    let fh = frame_h as usize;
    let count = frames.len();
    let total_w = fw * count;
    let mut strip = vec![0u8; total_w * fh * 4];

    for (k, frame) in frames.iter().enumerate() {
        let ox = k * fw;
        for y in 0..fh {
            let dst_start = (y * total_w + ox) * 4;
            let src_start = y * fw * 4;
            if src_start + fw * 4 <= frame.len() {
                strip[dst_start..dst_start + fw * 4]
                    .copy_from_slice(&frame[src_start..src_start + fw * 4]);
            }
        }
        if k > 0 {
            for y in 0..fh {
                let idx = (y * total_w + ox) * 4;
                strip[idx..idx + 4].copy_from_slice(&[56, 189, 248, 255]);
            }
        }
    }

    (total_w as u32, frame_h, strip)
}

/// 5x7 crisp ASCII bitmap font for viewport badges and node callouts.
fn glyph_5x7(ch: char) -> [u8; 7] {
    match ch.to_ascii_uppercase() {
        'A' => [0b01110, 0b10001, 0b10001, 0b11111, 0b10001, 0b10001, 0b10001],
        'B' => [0b11110, 0b10001, 0b10001, 0b11110, 0b10001, 0b10001, 0b11110],
        'C' => [0b01110, 0b10001, 0b10000, 0b10000, 0b10000, 0b10001, 0b01110],
        'D' => [0b11100, 0b10010, 0b10001, 0b10001, 0b10001, 0b10010, 0b11100],
        'E' => [0b11111, 0b10000, 0b10000, 0b11110, 0b10000, 0b10000, 0b11111],
        'F' => [0b11111, 0b10000, 0b10000, 0b11110, 0b10000, 0b10000, 0b10000],
        'G' => [0b01110, 0b10001, 0b10000, 0b10111, 0b10001, 0b10001, 0b01110],
        'H' => [0b10001, 0b10001, 0b10001, 0b11111, 0b10001, 0b10001, 0b10001],
        'I' => [0b01110, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100, 0b01110],
        'J' => [0b00111, 0b00010, 0b00010, 0b00010, 0b10010, 0b10010, 0b01100],
        'K' => [0b10001, 0b10010, 0b10100, 0b11000, 0b10100, 0b10010, 0b10001],
        'L' => [0b10000, 0b10000, 0b10000, 0b10000, 0b10000, 0b10000, 0b11111],
        'M' => [0b10001, 0b11011, 0b10101, 0b10101, 0b10001, 0b10001, 0b10001],
        'N' => [0b10001, 0b11001, 0b10101, 0b10011, 0b10001, 0b10001, 0b10001],
        'O' => [0b01110, 0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b01110],
        'P' => [0b11110, 0b10001, 0b10001, 0b11110, 0b10000, 0b10000, 0b10000],
        'Q' => [0b01110, 0b10001, 0b10001, 0b10001, 0b10101, 0b10010, 0b01101],
        'R' => [0b11110, 0b10001, 0b10001, 0b11110, 0b10100, 0b10010, 0b10001],
        'S' => [0b01111, 0b10000, 0b10000, 0b01110, 0b00001, 0b00001, 0b11110],
        'T' => [0b11111, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100],
        'U' => [0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b01110],
        'V' => [0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b01010, 0b00100],
        'W' => [0b10001, 0b10001, 0b10001, 0b10101, 0b10101, 0b11011, 0b10001],
        'X' => [0b10001, 0b10001, 0b01010, 0b00100, 0b01010, 0b10001, 0b10001],
        'Y' => [0b10001, 0b10001, 0b01010, 0b00100, 0b00100, 0b00100, 0b00100],
        'Z' => [0b11111, 0b00001, 0b00010, 0b00100, 0b01000, 0b10000, 0b11111],
        '0' => [0b01110, 0b10001, 0b10011, 0b10101, 0b11001, 0b10001, 0b01110],
        '1' => [0b00100, 0b01100, 0b00100, 0b00100, 0b00100, 0b00100, 0b01110],
        '2' => [0b01110, 0b10001, 0b00001, 0b00110, 0b01000, 0b10000, 0b11111],
        '3' => [0b11110, 0b00001, 0b00001, 0b01110, 0b00001, 0b00001, 0b11110],
        '4' => [0b00010, 0b00110, 0b01010, 0b10010, 0b11111, 0b00010, 0b00010],
        '5' => [0b11111, 0b10000, 0b11110, 0b00001, 0b00001, 0b10001, 0b01110],
        '6' => [0b00110, 0b01000, 0b10000, 0b11110, 0b10001, 0b10001, 0b01110],
        '7' => [0b11111, 0b00001, 0b00010, 0b00100, 0b01000, 0b01000, 0b01000],
        '8' => [0b01110, 0b10001, 0b10001, 0b01110, 0b10001, 0b10001, 0b01110],
        '9' => [0b01110, 0b10001, 0b10001, 0b01111, 0b00001, 0b00010, 0b01100],
        '+' => [0b00000, 0b00100, 0b00100, 0b11111, 0b00100, 0b00100, 0b00000],
        '-' => [0b00000, 0b00000, 0b00000, 0b11111, 0b00000, 0b00000, 0b00000],
        '=' => [0b00000, 0b00000, 0b11111, 0b00000, 0b11111, 0b00000, 0b00000],
        '.' => [0b00000, 0b00000, 0b00000, 0b00000, 0b00000, 0b01100, 0b01100],
        ':' => [0b00000, 0b01100, 0b01100, 0b00000, 0b01100, 0b01100, 0b00000],
        '(' => [0b00010, 0b00100, 0b01000, 0b01000, 0b01000, 0b00100, 0b00010],
        ')' => [0b01000, 0b00100, 0b00010, 0b00010, 0b00010, 0b00100, 0b01000],
        '_' => [0b00000, 0b00000, 0b00000, 0b00000, 0b00000, 0b00000, 0b11111],
        '/' => [0b00001, 0b00010, 0b00100, 0b00100, 0b01000, 0b10000, 0b00000],
        ',' => [0b00000, 0b00000, 0b00000, 0b00000, 0b00110, 0b00100, 0b01000],
        '%' => [0b11001, 0b11010, 0b00010, 0b00100, 0b01000, 0b01011, 0b10011],
        '[' => [0b01110, 0b01000, 0b01000, 0b01000, 0b01000, 0b01000, 0b01110],
        ']' => [0b01110, 0b00010, 0b00010, 0b00010, 0b00010, 0b00010, 0b01110],
        '#' => [0b01010, 0b11111, 0b01010, 0b01010, 0b11111, 0b01010, 0b00000],
        '!' => [0b00100, 0b00100, 0b00100, 0b00100, 0b00100, 0b00000, 0b00100],
        '?' => [0b01110, 0b10001, 0b00010, 0b00100, 0b00100, 0b00000, 0b00100],
        _ => [0; 7],
    }
}

pub(crate) fn draw_label_badge(
    rgba: &mut [u8],
    w: usize,
    h: usize,
    x0: usize,
    y0: usize,
    text: &str,
    fg: [u8; 4],
    scale: usize,
) {
    let sc = scale.max(1);
    let pad_x = 4 * sc;
    let pad_y = 3 * sc;
    let text_w = text.chars().count() * 6 * sc;
    let box_w = text_w + pad_x * 2;
    let box_h = 7 * sc + pad_y * 2;

    for by in y0..(y0 + box_h).min(h) {
        for bx in x0..(x0 + box_w).min(w) {
            let idx = (by * w + bx) * 4;
            let is_border = bx == x0 || bx + 1 == x0 + box_w || by == y0 || by + 1 == y0 + box_h;
            if is_border {
                rgba[idx] = 51;
                rgba[idx + 1] = 65;
                rgba[idx + 2] = 85;
                rgba[idx + 3] = 255;
            } else {
                // Dark translucent backdrop
                rgba[idx] = ((rgba[idx] as u32 + 15 * 3) >> 2) as u8;
                rgba[idx + 1] = ((rgba[idx + 1] as u32 + 23 * 3) >> 2) as u8;
                rgba[idx + 2] = ((rgba[idx + 2] as u32 + 42 * 3) >> 2) as u8;
                rgba[idx + 3] = 255;
            }
        }
    }

    for (ci, ch) in text.chars().enumerate() {
        let rows = glyph_5x7(ch);
        let cx = x0 + pad_x + ci * 6 * sc;
        let cy = y0 + pad_y;
        for (ry, &bits) in rows.iter().enumerate() {
            for rx in 0..5 {
                if (bits >> (4 - rx)) & 1 != 0 {
                    for sy in 0..sc {
                        for sx in 0..sc {
                            let px = cx + rx * sc + sx;
                            let py = cy + ry * sc + sy;
                            if px < w && py < h {
                                let idx = (py * w + px) * 4;
                                rgba[idx..idx + 4].copy_from_slice(&fg);
                            }
                        }
                    }
                }
            }
        }
    }
}

/// Pure-Rust PNG encoder (RGBA8, uncompressed DEFLATE store blocks + Adler32 + IEEE CRC32).
/// Encodes an RGBA8 buffer as a zlib-compressed PNG with per-row adaptive filtering
/// (minimum-sum-of-absolute-differences heuristic). Produces far smaller files than
/// [`encode_png_rgba`] for large composites such as reference comparison sheets.
pub use crate::kernels::{
    compress_png_data_uri, encode_png_rgba_level, recompress_stored_png, TEXTURE_PNG_LEVEL,
};

pub fn encode_png_rgba_compressed(width: u32, height: u32, rgba: &[u8]) -> Result<Vec<u8>, String> {
    encode_png_rgba_level(width, height, rgba, 6)
}

pub fn encode_png_rgba(width: u32, height: u32, rgba: &[u8]) -> Result<Vec<u8>, String> {
    if width == 0 || height == 0 {
        return Err("PNG dimensions must be >= 1x1".to_string());
    }
    let w = width as usize;
    let h = height as usize;
    if rgba.len() < w * h * 4 {
        return Err(format!(
            "RGBA buffer too small for {}x{} PNG ({} < {})",
            w,
            h,
            rgba.len(),
            w * h * 4
        ));
    }

    // Build raw filtered scanlines: 1 byte filter (0 = None) + w*4 bytes per row
    let row_bytes = w * 4;
    let raw_len = h * (1 + row_bytes);
    let mut raw = Vec::with_capacity(raw_len);
    for y in 0..h {
        raw.push(0u8);
        let start = y * row_bytes;
        raw.extend_from_slice(&rgba[start..start + row_bytes]);
    }

    // Zlib stream: CMF=0x78, FLG=0x01 + uncompressed DEFLATE blocks (max 65535 B each) + Adler32
    let num_blocks = (raw.len() / 65535) + 1;
    let mut zlib = Vec::with_capacity(2 + raw.len() + num_blocks * 5 + 4);
    zlib.push(0x78);
    zlib.push(0x01);

    let mut offset = 0usize;
    while offset < raw.len() || offset == 0 {
        let rem = raw.len() - offset;
        let chunk_len = rem.min(65535);
        let is_final = offset + chunk_len >= raw.len();
        zlib.push(if is_final { 0x01 } else { 0x00 });
        let len_u16 = chunk_len as u16;
        let nlen_u16 = !len_u16;
        zlib.extend_from_slice(&len_u16.to_le_bytes());
        zlib.extend_from_slice(&nlen_u16.to_le_bytes());
        zlib.extend_from_slice(&raw[offset..offset + chunk_len]);
        offset += chunk_len;
        if offset >= raw.len() {
            break;
        }
    }

    // Adler-32 checksum
    let mut s1: u32 = 1;
    let mut s2: u32 = 0;
    for chunk in raw.chunks(5552) {
        for &b in chunk {
            s1 += b as u32;
            s2 += s1;
        }
        s1 %= 65521;
        s2 %= 65521;
    }
    let adler = (s2 << 16) | s1;
    zlib.extend_from_slice(&adler.to_be_bytes());

    let mut png = Vec::with_capacity(64 + zlib.len());
    png.extend_from_slice(b"\x89PNG\r\n\x1a\n");

    let write_chunk = |out: &mut Vec<u8>, chunk_type: &[u8; 4], data: &[u8]| {
        out.extend_from_slice(&(data.len() as u32).to_be_bytes());
        let crc_start = out.len();
        out.extend_from_slice(chunk_type);
        out.extend_from_slice(data);
        let crc = calculate_crc32(&out[crc_start..]);
        out.extend_from_slice(&crc.to_be_bytes());
    };

    let mut ihdr = [0u8; 13];
    ihdr[0..4].copy_from_slice(&width.to_be_bytes());
    ihdr[4..8].copy_from_slice(&height.to_be_bytes());
    ihdr[8] = 8; // bit depth 8
    ihdr[9] = 6; // color type 6 = RGBA
    ihdr[10] = 0;
    ihdr[11] = 0;
    ihdr[12] = 0;
    write_chunk(&mut png, b"IHDR", &ihdr);
    write_chunk(&mut png, b"IDAT", &zlib);
    write_chunk(&mut png, b"IEND", &[]);

    Ok(png)
}

/// Pure-Rust Animated GIF89a encoder (256-color palette + 12-bit LZW).
pub fn encode_gif_frames(
    width: u32,
    height: u32,
    frames_rgba: &[Vec<u8>],
    delay_cs: u16,
) -> Result<Vec<u8>, String> {
    if width == 0 || height == 0 {
        return Err("GIF dimensions must be >= 1x1".to_string());
    }
    if frames_rgba.is_empty() {
        return Err("encode_gif_frames requires at least 1 frame".to_string());
    }
    let w = width.clamp(1, 4096) as u16;
    let h = height.clamp(1, 4096) as u16;
    let pixel_count = (w as usize) * (h as usize);

    let mut out = Vec::with_capacity(1024 + frames_rgba.len() * pixel_count / 2);
    out.extend_from_slice(b"GIF89a");
    out.extend_from_slice(&w.to_le_bytes());
    out.extend_from_slice(&h.to_le_bytes());
    // Packed field: Global Color Table Flag (1) | Color Resolution (7) | Sort (0) | Size of GCT (7
    // -> 256 colors)
    out.push(0xF7);
    out.push(0); // Background color index
    out.push(0); // Pixel aspect ratio

    // Global Color Table: 216 (6x6x6 RGB cube) + 40 studio slate/gray ramp entries = 256 colors
    for r in 0..6u8 {
        for g in 0..6u8 {
            for b in 0..6u8 {
                out.push(r * 51);
                out.push(g * 51);
                out.push(b * 51);
            }
        }
    }
    for i in 0..40u8 {
        let v = (i as u32 * 255 / 39) as u8;
        out.push(v);
        out.push(v);
        out.push(v);
    }

    // Netscape 2.0 infinite loop extension
    out.extend_from_slice(&[
        0x21, 0xFF, 0x0B, b'N', b'E', b'T', b'S', b'C', b'A', b'P', b'E', b'2', b'.', b'0', 0x03,
        0x01, 0x00, 0x00, 0x00,
    ]);

    let mut indices = vec![0u8; pixel_count];
    for frame in frames_rgba {
        if frame.len() < pixel_count * 4 {
            return Err("GIF frame RGBA buffer smaller than width*height*4".to_string());
        }
        // Quantize RGBA8 -> 256-color index with subtle 2x2 Bayer dither
        let w_usize = w as usize;
        for i in 0..pixel_count {
            let x = i % w_usize;
            let y = i / w_usize;
            let dither: i32 = match (x & 1, y & 1) {
                (0, 0) => -6,
                (1, 1) => 2,
                (1, 0) => 6,
                _ => -2,
            };
            let r = (frame[i * 4] as i32 + dither).clamp(0, 255) as u8;
            let g = (frame[i * 4 + 1] as i32 + dither).clamp(0, 255) as u8;
            let b = (frame[i * 4 + 2] as i32 + dither).clamp(0, 255) as u8;
            let ri = ((r as u16 + 25) / 51) as u8;
            let gi = ((g as u16 + 25) / 51) as u8;
            let bi = ((b as u16 + 25) / 51) as u8;
            indices[i] = ri * 36 + gi * 6 + bi;
        }

        // Graphic Control Extension
        out.extend_from_slice(&[0x21, 0xF9, 0x04, 0x04]);
        out.extend_from_slice(&delay_cs.max(2).to_le_bytes());
        out.push(0x00);
        out.push(0x00);

        // Image Descriptor
        out.push(0x2C);
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&w.to_le_bytes());
        out.extend_from_slice(&h.to_le_bytes());
        out.push(0x00);

        // LZW Minimum Code Size = 8
        out.push(8);
        let lzw_bytes = gif_lzw_encode_8bit(&indices);
        for sub in lzw_bytes.chunks(255) {
            out.push(sub.len() as u8);
            out.extend_from_slice(sub);
        }
        out.push(0x00); // Block terminator
    }

    out.push(0x3B); // GIF Trailer
    Ok(out)
}

fn gif_lzw_encode_8bit(indices: &[u8]) -> Vec<u8> {
    const CLEAR_CODE: u16 = 256;
    const EOI_CODE: u16 = 257;
    const MAX_CODE: u16 = 4095;

    // Flat dictionary table `[prefix_code * 256 + byte] -> code`
    let mut table = vec![u16::MAX; 4096 * 256];
    let mut next_code: u16 = 258;
    let mut code_size: u32 = 9;

    let mut out = Vec::with_capacity(indices.len());
    let mut bit_buf: u32 = 0;
    let mut bit_cnt: u32 = 0;

    let emit = |code: u16, bits: u32, out: &mut Vec<u8>, buf: &mut u32, cnt: &mut u32| {
        *buf |= (code as u32) << *cnt;
        *cnt += bits;
        while *cnt >= 8 {
            out.push((*buf & 0xFF) as u8);
            *buf >>= 8;
            *cnt -= 8;
        }
    };

    emit(CLEAR_CODE, code_size, &mut out, &mut bit_buf, &mut bit_cnt);
    if indices.is_empty() {
        emit(EOI_CODE, code_size, &mut out, &mut bit_buf, &mut bit_cnt);
        if bit_cnt > 0 {
            out.push((bit_buf & 0xFF) as u8);
        }
        return out;
    }

    let mut prefix: u16 = indices[0] as u16;
    for &k in &indices[1..] {
        let slot = (prefix as usize) * 256 + (k as usize);
        let existing = table[slot];
        if existing != u16::MAX {
            prefix = existing;
        } else {
            emit(prefix, code_size, &mut out, &mut bit_buf, &mut bit_cnt);
            if next_code <= MAX_CODE {
                table[slot] = next_code;
                if next_code == (1u16 << code_size) && code_size < 12 {
                    code_size += 1;
                }
                next_code += 1;
            } else {
                emit(CLEAR_CODE, code_size, &mut out, &mut bit_buf, &mut bit_cnt);
                table.fill(u16::MAX);
                next_code = 258;
                code_size = 9;
            }
            prefix = k as u16;
        }
    }

    emit(prefix, code_size, &mut out, &mut bit_buf, &mut bit_cnt);
    emit(EOI_CODE, code_size, &mut out, &mut bit_buf, &mut bit_cnt);
    if bit_cnt > 0 {
        out.push((bit_buf & 0xFF) as u8);
    }
    out
}

#[cfg(test)]
mod slice_filter_tests {
    use super::*;
    use crate::scene::{Mesh3D, SceneNode};

    fn make_unit_box_mesh(name: &str, mat_idx: usize) -> Mesh3D {
        let mut positions = Vec::new();
        let mut normals = Vec::new();
        let mut indices = Vec::new();
        let faces: [([f32; 3], [[f32; 3]; 4]); 6] = [
            (
                [0.0, 0.0, 1.0],
                [[-0.5, 0.0, 0.5], [0.5, 0.0, 0.5], [0.5, 1.0, 0.5], [-0.5, 1.0, 0.5]],
            ),
            (
                [0.0, 0.0, -1.0],
                [[0.5, 0.0, -0.5], [-0.5, 0.0, -0.5], [-0.5, 1.0, -0.5], [0.5, 1.0, -0.5]],
            ),
            (
                [1.0, 0.0, 0.0],
                [[0.5, 0.0, 0.5], [0.5, 0.0, -0.5], [0.5, 1.0, -0.5], [0.5, 1.0, 0.5]],
            ),
            (
                [-1.0, 0.0, 0.0],
                [[-0.5, 0.0, -0.5], [-0.5, 0.0, 0.5], [-0.5, 1.0, 0.5], [-0.5, 1.0, -0.5]],
            ),
            (
                [0.0, 1.0, 0.0],
                [[-0.5, 1.0, 0.5], [0.5, 1.0, 0.5], [0.5, 1.0, -0.5], [-0.5, 1.0, -0.5]],
            ),
            (
                [0.0, -1.0, 0.0],
                [[-0.5, 0.0, -0.5], [0.5, 0.0, -0.5], [0.5, 0.0, 0.5], [-0.5, 0.0, 0.5]],
            ),
        ];
        for (n, verts) in faces {
            let base = positions.len() as u32;
            for v in verts {
                positions.push(v);
                normals.push(n);
            }
            indices.extend_from_slice(&[base, base + 1, base + 2, base, base + 2, base + 3]);
        }
        Mesh3D {
            name: name.to_string(),
            positions,
            normals,
            uvs: Vec::new(),
            uvs1: Vec::new(),
            colors: Vec::new(),
            indices,
            material_index: Some(mat_idx),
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
            translation: [0.0, 0.0, 0.0],
            scale: [1.0, 1.0, 1.0],
        }
    }

    fn build_two_story_test_scene() -> SceneGraph {
        let mut scene = SceneGraph::default();
        scene.materials.push(Material3D {
            name: "red".to_string(),
            base_color: [0.95, 0.1, 0.1, 1.0],
            roughness: 0.6,
            metallic: 0.0,
            ..Default::default()
        });
        scene.materials.push(Material3D {
            name: "blue".to_string(),
            base_color: [0.1, 0.2, 0.95, 1.0],
            roughness: 0.6,
            metallic: 0.0,
            ..Default::default()
        });
        scene.meshes.push(make_unit_box_mesh("LowerBox", 0));
        scene.meshes.push(make_unit_box_mesh("UpperBox", 1));

        // Node 0: group "level_1"
        scene.nodes.push(SceneNode { name: "level_1".to_string(), ..Default::default() });
        // Node 1: lower red box y in [0, 1]
        scene.nodes.push(SceneNode {
            name: "ground_wall".to_string(),
            mesh: Some(0),
            parent: Some(0),
            ..Default::default()
        });
        // Node 2: upper blue box y in [1, 2], tagged via xr_traits.layer
        scene.nodes.push(SceneNode {
            name: "roof_cap".to_string(),
            mesh: Some(1),
            translation: [0.0, 1.0, 0.0],
            xr_traits: Some(serde_json::json!({ "layer": "roof" })),
            ..Default::default()
        });
        scene.camera =
            Some(CameraConfig { fov: 45.0, position: [0.0, 1.0, 4.0], target: [0.0, 1.0, 0.0] });
        scene
    }

    fn count_dominant_channel(rgba: &[u8], channel: usize) -> usize {
        let mut count = 0usize;
        for px in rgba.chunks_exact(4) {
            let r = px[0] as i32;
            let g = px[1] as i32;
            let b = px[2] as i32;
            let hit = match channel {
                0 => r > b + 40 && r > g + 30,
                2 => b > r + 40 && b > g + 20,
                _ => false,
            };
            if hit {
                count += 1;
            }
        }
        count
    }

    #[test]
    fn test_clip_y_removes_upper_box_while_keeping_lower_box() {
        let scene = build_two_story_test_scene();
        let full =
            render_viewport_rgba(&scene, 128, 128, RenderViewMode::Front, false, false, None);
        let full_red = count_dominant_channel(&full, 0);
        let full_blue = count_dominant_channel(&full, 2);
        assert!(full_red > 100, "expected red pixels in full render, got {}", full_red);
        assert!(full_blue > 100, "expected blue pixels in full render, got {}", full_blue);

        let filter = RenderSliceFilter { clip_y: Some(0.95), ..Default::default() };
        let cut = render_viewport_rgba_filtered(
            &scene,
            128,
            128,
            RenderViewMode::Front,
            false,
            false,
            None,
            0.0,
            &filter,
        );
        let cut_red = count_dominant_channel(&cut, 0);
        let cut_blue = count_dominant_channel(&cut, 2);
        assert!(cut_red > 100, "lower red box should remain after clip_y=0.95, got {}", cut_red);
        assert_eq!(cut_blue, 0, "upper blue box should be clipped out at clip_y=0.95");
    }

    #[test]
    fn test_clip_x_and_clip_z_reduce_visible_geometry() {
        let scene = build_two_story_test_scene();
        let full =
            render_viewport_rgba(&scene, 128, 128, RenderViewMode::Front, false, false, None);
        let full_red = count_dominant_channel(&full, 0);

        let filter_x = RenderSliceFilter { clip_x: Some(0.0), ..Default::default() };
        let cut_x = render_viewport_rgba_filtered(
            &scene,
            128,
            128,
            RenderViewMode::Front,
            false,
            false,
            None,
            0.0,
            &filter_x,
        );
        let cut_x_red = count_dominant_channel(&cut_x, 0);
        assert!(
            cut_x_red > 20 && cut_x_red < (full_red * 3) / 4,
            "clip_x=0.0 should roughly halve red box width (full={}, cut={})",
            full_red,
            cut_x_red
        );

        let filter_z = RenderSliceFilter { clip_z: Some(-0.6), ..Default::default() };
        let cut_z = render_viewport_rgba_filtered(
            &scene,
            128,
            128,
            RenderViewMode::Front,
            false,
            false,
            None,
            0.0,
            &filter_z,
        );
        assert_eq!(
            count_dominant_channel(&cut_z, 0),
            0,
            "clip_z=-0.6 should clip away box spanning z in [-0.5, 0.5]"
        );

        let filter_min_y = RenderSliceFilter { clip_min_y: Some(1.05), ..Default::default() };
        let cut_min_y = render_viewport_rgba_filtered(
            &scene,
            128,
            128,
            RenderViewMode::Front,
            false,
            false,
            None,
            0.0,
            &filter_min_y,
        );
        assert_eq!(count_dominant_channel(&cut_min_y, 0), 0, "clip_min_y=1.05 drops lower red box");
        assert!(
            count_dominant_channel(&cut_min_y, 2) > 100,
            "clip_min_y=1.05 keeps upper blue box"
        );

        let mut box_filter = RenderSliceFilter::default();
        box_filter.intersect_box([-0.6, 0.0, -0.6], [0.6, 0.95, 0.6]).unwrap();
        let cut_box = render_viewport_rgba_filtered(
            &scene,
            128,
            128,
            RenderViewMode::Front,
            false,
            false,
            None,
            0.0,
            &box_filter,
        );
        assert!(count_dominant_channel(&cut_box, 0) > 100, "sectionBox keeps lower red box");
        assert_eq!(count_dominant_channel(&cut_box, 2), 0, "sectionBox clips upper blue box");
    }

    #[test]
    fn test_back_and_left_views_and_clip_box_validation() {
        // Place red box at +Z (front) and blue box at -Z (back), plus larger occlusion so back/front differ.
        let mut scene = SceneGraph::default();
        scene.materials.push(Material3D {
            name: "red".to_string(),
            base_color: [0.95, 0.1, 0.1, 1.0],
            ..Default::default()
        });
        scene.materials.push(Material3D {
            name: "blue".to_string(),
            base_color: [0.1, 0.2, 0.95, 1.0],
            ..Default::default()
        });
        scene.meshes.push(make_unit_box_mesh("FrontRed", 0));
        scene.meshes.push(make_unit_box_mesh("BackBlue", 1));
        scene.nodes.push(SceneNode {
            name: "front_red".to_string(),
            mesh: Some(0),
            translation: [0.0, 0.0, 1.0],
            ..Default::default()
        });
        scene.nodes.push(SceneNode {
            name: "back_blue".to_string(),
            mesh: Some(1),
            translation: [0.0, 0.0, -1.0],
            ..Default::default()
        });
        let front =
            render_viewport_rgba(&scene, 128, 128, RenderViewMode::Front, false, false, None);
        let back = render_viewport_rgba(&scene, 128, 128, RenderViewMode::Back, false, false, None);
        assert!(count_dominant_channel(&front, 0) > count_dominant_channel(&front, 2));
        assert!(count_dominant_channel(&back, 2) > count_dominant_channel(&back, 0));

        // Left (-X) vs Right (+X)
        scene.nodes[0].translation = [1.0, 0.0, 0.0];
        scene.nodes[1].translation = [-1.0, 0.0, 0.0];
        let right =
            render_viewport_rgba(&scene, 128, 128, RenderViewMode::Right, false, false, None);
        let left = render_viewport_rgba(&scene, 128, 128, RenderViewMode::Left, false, false, None);
        assert!(count_dominant_channel(&right, 0) > count_dominant_channel(&right, 2));
        assert!(count_dominant_channel(&left, 2) > count_dominant_channel(&left, 0));

        // Horizontal handedness: Back looks toward +Z so right is -X; Left looks toward +X so right is +Z.
        let count_half = |rgba: &[u8], w: usize, h: usize, ch: usize, right_half: bool| -> usize {
            let mut n = 0usize;
            for y in 0..h {
                let xs = if right_half { w / 2..w } else { 0..w / 2 };
                for x in xs {
                    let i = (y * w + x) * 4;
                    let c = rgba[i + ch] as i32;
                    let o1 = rgba[i + (ch + 1) % 3] as i32;
                    let o2 = rgba[i + (ch + 2) % 3] as i32;
                    if c > o1 + 40 && c > o2 + 40 {
                        n += 1;
                    }
                }
            }
            n
        };
        let back_lr =
            render_viewport_rgba(&scene, 128, 128, RenderViewMode::Back, false, false, None);
        assert!(
            count_half(&back_lr, 128, 128, 0, false) > count_half(&back_lr, 128, 128, 0, true),
            "Back view puts +X red on screen left"
        );
        assert!(
            count_half(&back_lr, 128, 128, 2, true) > count_half(&back_lr, 128, 128, 2, false),
            "Back view puts -X blue on screen right"
        );
        scene.nodes[0].translation = [0.0, 0.0, 1.0];
        scene.nodes[1].translation = [0.0, 0.0, -1.0];
        let left_lr =
            render_viewport_rgba(&scene, 128, 128, RenderViewMode::Left, false, false, None);
        assert!(
            count_half(&left_lr, 128, 128, 0, true) > count_half(&left_lr, 128, 128, 0, false),
            "Left view puts +Z red on screen right"
        );
        assert!(
            count_half(&left_lr, 128, 128, 2, false) > count_half(&left_lr, 128, 128, 2, true),
            "Left view puts -Z blue on screen left"
        );

        // Standalone clip_min_x and clip_min_z
        let f_min_z = RenderSliceFilter { clip_min_z: Some(0.0), ..Default::default() };
        let cut_min_z = render_viewport_rgba_filtered(
            &scene,
            128,
            128,
            RenderViewMode::Left,
            false,
            false,
            None,
            0.0,
            &f_min_z,
        );
        assert_eq!(count_dominant_channel(&cut_min_z, 2), 0, "clip_min_z=0 drops -Z blue box");
        assert!(count_dominant_channel(&cut_min_z, 0) > 50, "clip_min_z=0 keeps +Z red box");
        scene.nodes[0].translation = [1.0, 0.0, 0.0];
        scene.nodes[1].translation = [-1.0, 0.0, 0.0];
        let f_min_x = RenderSliceFilter { clip_min_x: Some(0.0), ..Default::default() };
        let cut_min_x = render_viewport_rgba_filtered(
            &scene,
            128,
            128,
            RenderViewMode::Front,
            false,
            false,
            None,
            0.0,
            &f_min_x,
        );
        assert_eq!(count_dominant_channel(&cut_min_x, 2), 0, "clip_min_x=0 drops -X blue box");
        assert!(count_dominant_channel(&cut_min_x, 0) > 50, "clip_min_x=0 keeps +X red box");

        // Validation rejects inverted, equal, non-finite bounds, and pre-existing NaN without partial mutation
        let mut f = RenderSliceFilter::default();
        assert!(f.intersect_box([1.0, 0.0, 0.0], [1.0, 2.0, 2.0]).is_err());
        assert!(f.intersect_box([2.0, 0.0, 0.0], [1.0, 2.0, 2.0]).is_err());
        assert!(f.intersect_box([f32::NAN, 0.0, 0.0], [1.0, 2.0, 2.0]).is_err());
        assert!(f.intersect_box([0.0, 5.0, 0.0], [1.0, 2.0, 2.0]).is_err());
        assert!(
            f.clip_min_x.is_none() && f.clip_x.is_none(),
            "intersect_box must not partially mutate on error"
        );
        let mut with_nan = RenderSliceFilter { clip_min_x: Some(f32::NAN), ..Default::default() };
        assert!(with_nan.intersect_box([0.0, 0.0, 0.0], [1.0, 1.0, 1.0]).is_err());
        let bad =
            RenderSliceFilter { clip_min_y: Some(3.0), clip_y: Some(2.0), ..Default::default() };
        assert!(bad.validate().is_err());
    }

    #[test]
    fn test_layer_filter_matches_ancestor_group_and_xr_traits() {
        let mut scene = build_two_story_test_scene();
        assert!(node_matches_layers(&scene, 1, &["LEVEL_1".to_string()]));
        assert!(!node_matches_layers(&scene, 2, &["LEVEL_1".to_string()]));
        assert!(node_matches_layers(&scene, 2, &["roof".to_string()]));
        assert!(!node_matches_layers(&scene, 1, &["roof".to_string()]));

        let filter_l1 =
            RenderSliceFilter { layers: vec!["level_1".to_string()], ..Default::default() };
        let rgba_l1 = render_viewport_rgba_filtered(
            &scene,
            128,
            128,
            RenderViewMode::Front,
            false,
            false,
            None,
            0.0,
            &filter_l1,
        );
        assert!(count_dominant_channel(&rgba_l1, 0) > 100);
        assert_eq!(count_dominant_channel(&rgba_l1, 2), 0);

        let opts = RenderOptions {
            width: 256,
            height: 256,
            view: RenderViewMode::Quad,
            show_grid: false,
            show_annotations: false,
            label_override: None,
            ..Default::default()
        };
        let filter_roof =
            RenderSliceFilter { layers: vec!["roof".to_string()], ..Default::default() };
        let (qw, qh, qrgba) = render_scene_rgba_filtered(&scene, &opts, &filter_roof);
        assert_eq!((qw, qh), (256, 256));
        assert!(count_dominant_channel(&qrgba, 2) > 100);

        apply_layer_filter(&mut scene, &["roof".to_string()]);
        assert!(!scene.nodes[1].visible);
        assert!(scene.nodes[2].visible);

        // Filtered Quad render must match rendering the explicitly layer-pruned scene byte-for-byte.
        let (_, _, expected_qrgba) = render_scene_rgba(&scene, &opts);
        assert_eq!(qrgba, expected_qrgba);
    }

    #[test]
    fn test_apply_explode_radial_and_explicit_traits() {
        let mut scene = build_two_story_test_scene();
        let orig_a = scene.nodes[1].translation;
        let orig_b = scene.nodes[2].translation;

        // factor = 0 is a no-op
        apply_explode(&mut scene, 0.0, "radial", 1.5);
        assert_eq!(scene.nodes[1].translation, orig_a);
        assert_eq!(scene.nodes[2].translation, orig_b);

        // factor = 1.0 radially separates nodes outward from assembly center
        apply_explode(&mut scene, 1.0, "radial", 1.0);
        let dist_before = ((orig_b[0] - orig_a[0]).powi(2)
            + (orig_b[1] - orig_a[1]).powi(2)
            + (orig_b[2] - orig_a[2]).powi(2))
        .sqrt();
        let dist_after = ((scene.nodes[2].translation[0] - scene.nodes[1].translation[0]).powi(2)
            + (scene.nodes[2].translation[1] - scene.nodes[1].translation[1]).powi(2)
            + (scene.nodes[2].translation[2] - scene.nodes[1].translation[2]).powi(2))
        .sqrt();
        assert!(dist_after > dist_before + 0.1);

        // Explicit userData.xr.explode moves only tagged nodes along authored direction
        let mut explicit = build_two_story_test_scene();
        explicit.nodes[2].xr_traits = Some(serde_json::json!({
            "explode": { "direction": [0.0, 1.0, 0.0], "distance": 0.5, "layer": 1 }
        }));
        let y_before = explicit.nodes[2].translation[1];
        apply_explode(&mut explicit, 1.0, "radial", 1.0);
        assert_eq!(explicit.nodes[1].translation, orig_a);
        assert!((explicit.nodes[2].translation[1] - (y_before + 0.5)).abs() < 1e-4);
    }

    #[test]
    fn texture_anisotropy_policy_clamps_and_filters_samplers() {
        assert_eq!(RenderOptions::default().texture_anisotropy, 8);
        assert_eq!(clamp_texture_anisotropy(8.0), 8);
        assert_eq!(clamp_texture_anisotropy(1.0), 1);
        assert_eq!(clamp_texture_anisotropy(0.25), 1);
        assert_eq!(clamp_texture_anisotropy(64.0), 16);
        assert_eq!(clamp_texture_anisotropy(0.0), 8);
        assert_eq!(clamp_texture_anisotropy(-4.0), 8);
        assert_eq!(clamp_texture_anisotropy(f64::NAN), 8);
        assert_eq!(clamp_texture_anisotropy(f64::INFINITY), 8);
        assert_eq!(effective_texture_anisotropy(8, 16), 8);
        assert_eq!(effective_texture_anisotropy(8, 4), 4);
        assert_eq!(effective_texture_anisotropy(1, 16), 1);
        assert_eq!(effective_texture_anisotropy(8, 0), 1);
        assert!(is_anisotropy_eligible_sampler(9987, 9729));
        assert!(is_anisotropy_eligible_sampler(9985, 9729));
        assert!(is_anisotropy_eligible_sampler(9986, 9729));
        assert!(!is_anisotropy_eligible_sampler(9728, 9729));
        assert!(!is_anisotropy_eligible_sampler(9729, 9729));
        assert!(!is_anisotropy_eligible_sampler(9984, 9729));
        assert!(!is_anisotropy_eligible_sampler(9987, 9728));
    }

    #[test]
    fn test_resolve_capture_dimensions_parity() {
        // 2x supersample
        assert_eq!(
            resolve_capture_dimensions(960, 540, Some(2.0), None, None, None, Some(8192)),
            (1920, 1080)
        );
        // 16x clamps proportionally to 4096 hard cap, even dimensions
        assert_eq!(
            resolve_capture_dimensions(960, 540, Some(16.0), None, None, None, Some(8192)),
            (4096, 2304)
        );
        // max_dimension and device_max both clamp
        assert_eq!(
            resolve_capture_dimensions(960, 540, Some(4.0), None, None, Some(2048), Some(8192)),
            (2048, 1152)
        );
        assert_eq!(
            resolve_capture_dimensions(960, 540, Some(4.0), None, None, Some(4096), Some(1024)),
            (1024, 576)
        );
        // Explicit width/height override scale
        assert_eq!(
            resolve_capture_dimensions(960, 540, Some(3.0), Some(1280), None, None, None),
            (1280, 720)
        );
        assert_eq!(
            resolve_capture_dimensions(960, 540, Some(3.0), None, Some(1080), None, None),
            (1920, 1080)
        );
        assert_eq!(
            resolve_capture_dimensions(960, 540, Some(3.0), Some(800), Some(800), None, None),
            (800, 800)
        );
        // Guard against scale <= 0 and non-finite values
        for bad in [0.0, -2.0, f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            assert_eq!(
                resolve_capture_dimensions(960, 540, Some(bad), None, None, None, None),
                (960, 540),
                "bad scale {bad:?} must fall back to 1x"
            );
        }
        // Extreme finite scale clamps proportionally to cap without overflow (even if base > cap).
        assert_eq!(
            resolve_capture_dimensions(512, 512, Some(1e308), None, None, None, None),
            (4096, 4096)
        );
        assert_eq!(
            resolve_capture_dimensions(8000, 4000, Some(1e308), None, None, None, None),
            (4096, 2048)
        );
        // Tiny subnormal scale clamps safely down to (2, 2).
        assert_eq!(
            resolve_capture_dimensions(960, 540, Some(1e-323), None, None, None, None),
            (2, 2)
        );
        // Odd dimensions round to even within cap
        let (ow, oh) = resolve_capture_dimensions(101, 51, Some(1.0), None, None, Some(101), None);
        assert_eq!(ow % 2, 0);
        assert_eq!(oh % 2, 0);
        assert!(ow <= 100 && oh <= 100);
        // Single-view render > 2048px (P0-1 regression) produces matching buffer & valid PNG!
        let scene = build_two_story_test_scene();
        let (rw, rh, rgba) = render_scene_rgba(
            &scene,
            &RenderOptions {
                width: 2200,
                height: 64,
                view: RenderViewMode::Camera,
                ..Default::default()
            },
        );
        assert_eq!((rw, rh), (2200, 64));
        assert_eq!(rgba.len(), 2200 * 64 * 4);
        let png = encode_png_rgba(rw, rh, &rgba).expect("PNG encode >2048px");
        assert_eq!(&png[0..8], b"\x89PNG\r\n\x1a\n");
    }

    #[test]
    fn test_apply_max_active_local_lights_culls_f32_floor_and_preserves_unmanaged() {
        let mut scene = build_two_story_test_scene();
        scene.lights.clear();
        scene.lights.push(Light3D {
            light_type: "directional".to_string(),
            intensity: 2.0,
            ..Default::default()
        });
        scene.lights.push(Light3D {
            light_type: "point".to_string(),
            intensity: 5.0,
            position: [0.0, 2.0, 0.0],
            shadow: Some(crate::scene::LightShadowConfig {
                cast: true,
                map_size: 512,
                bias: -0.0005,
                normal_bias: 0.0,
                radius: 0.0,
                light_size: 0.0,
            }),
            ..Default::default()
        });
        for i in 0..12 {
            scene.lights.push(Light3D {
                light_type: "point".to_string(),
                intensity: if i < 6 { 0.001_f32 } else { 10.0 },
                position: [i as f32, 1.0, 0.0],
                ..Default::default()
            });
        }
        assert!(0.001_f32 <= crate::scene::LOCAL_LIGHT_MIN_INTENSITY as f32);
        assert!(apply_max_active_local_lights(&mut scene, Some(8), [0.0, 0.0, 0.0]));
        // 1 directional + 1 shadow point + 6 lit points (6 daytime 0.001_f32 points culled).
        assert_eq!(scene.lights.len(), 8);
        assert!(!apply_max_active_local_lights(&mut scene, None, [0.0, 0.0, 0.0]));
    }

    #[test]
    fn test_apply_max_active_local_lights_prefers_in_view_over_behind_camera_flood() {
        let mut scene = build_two_story_test_scene();
        scene.lights.clear();
        scene.camera = Some(crate::scene::CameraConfig {
            fov: 60.0,
            position: [0.0, 0.0, 0.0],
            target: [0.0, 0.0, -10.0],
        });
        scene.lights.push(Light3D {
            light_type: "point".to_string(),
            intensity: 5.0,
            position: [3.0, 0.0, 4.0],
            range: 8.0,
            color: [1.0, 0.0, 0.0],
            ..Default::default()
        });
        scene.lights.push(Light3D {
            light_type: "point".to_string(),
            intensity: 0.3,
            position: [0.654, 0.0, -1.35],
            range: 2.0,
            color: [0.0, 1.0, 0.0],
            ..Default::default()
        });
        assert!(apply_max_active_local_lights(&mut scene, Some(1), [0.0, 0.0, 0.0]));
        assert_eq!(scene.lights.len(), 1);
        assert_eq!(scene.lights[0].color, [0.0, 1.0, 0.0]);

        // Default spotlight direction ([0, -1, 0]) and outer_cone_angle (FRAC_PI_3) match
        // software shading when authored direction is None and outer_cone_angle is 0.
        scene.lights.clear();
        scene.camera = Some(crate::scene::CameraConfig {
            fov: 60.0,
            position: [0.0, 0.0, 0.0],
            target: [0.0, -10.0, 0.0],
        });
        scene.lights.push(Light3D {
            light_type: "point".to_string(),
            intensity: 4.0,
            position: [0.0, 4.0, 0.0],
            range: 8.0,
            color: [1.0, 0.0, 0.0],
            ..Default::default()
        });
        // Spotlight directly behind camera at y=+4 with default direction [0,-1,0] and
        // default FRAC_PI_3 cone has coneCenter = (0, 0, 0) == cam_pos -> viewWeight = 1.0!
        scene.lights.push(Light3D {
            light_type: "spot".to_string(),
            intensity: 2.0,
            position: [0.0, 4.0, 0.0],
            range: 8.0,
            direction: None,
            outer_cone_angle: 0.0,
            color: [0.0, 0.0, 1.0],
            ..Default::default()
        });
        assert!(apply_max_active_local_lights(&mut scene, Some(1), [0.0, 0.0, 0.0]));
        assert_eq!(scene.lights.len(), 1);
        assert_eq!(scene.lights[0].color, [0.0, 0.0, 1.0]);
    }

    #[test]
    fn test_daylight_midday_contrast_does_not_double_count_hemisphere() {
        let invert_aces_u8 = |u: u8| -> f32 {
            let m = (u as f32 / 255.0).clamp(0.0, 0.995).powf(2.2);
            // Invert (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14) = m
            let a = 2.51 - 2.43 * m;
            let b = 0.03 - 0.59 * m;
            let c = -0.14 * m;
            ((-b + (b * b - 4.0 * a * c).max(0.0).sqrt()) / (2.0 * a)).max(0.0)
        };
        let luma_u8 = |px: [u8; 4]| -> f32 {
            0.2126 * invert_aces_u8(px[0])
                + 0.7152 * invert_aces_u8(px[1])
                + 0.0722 * invert_aces_u8(px[2])
        };

        let base_scene = SceneGraph::default();
        let (day_scene, day_state) = crate::daylight::apply_daylight_to_scene(
            &base_scene,
            "day",
            145.0,
            crate::daylight::DaylightLampsMode::Auto,
        )
        .expect("apply_daylight_to_scene(day)");
        let hemi_only: Vec<Light3D> =
            day_scene.lights.iter().filter(|l| l.light_type == "hemisphere").cloned().collect();
        assert_eq!(hemi_only.len(), 1, "daylight injects a single hemisphere light");

        let mat = Material3D {
            base_color: [0.5, 0.5, 0.5, 1.0],
            roughness: 0.9,
            metallic: 0.0,
            ..Default::default()
        };
        let view_pos = [0.0, 2.0, 2.0];
        let ground_lit = shade_pbr_ext(
            [0.0, 0.0, 0.0],
            [0.0, 1.0, 0.0],
            view_pos,
            &mat,
            None,
            1.0,
            1.0,
            1.0,
            [0.0; 3],
            None,
            None,
            &day_scene.lights,
            1.0,
        );
        let ground_shaded = shade_pbr_ext(
            [0.0, 0.0, 0.0],
            [0.0, 1.0, 0.0],
            view_pos,
            &mat,
            None,
            1.0,
            1.0,
            1.0,
            [0.0; 3],
            None,
            None,
            &hemi_only,
            1.0,
        );
        let ground_ratio = luma_u8(ground_lit) / luma_u8(ground_shaded).max(1e-5);
        assert!(
            ground_ratio >= 3.0 && ground_ratio <= 6.5,
            "Rust midday clear-sky ground contrast must stay in >=3.0:1 outdoor band (got {ground_ratio:.2}:1, lit={ground_lit:?}, shaded={ground_shaded:?}, elev={})",
            day_state.elevation_deg
        );

        // Mid-afternoon (~37 deg sun): vertical wall facing sun vs opposite shaded wall
        let (aft_scene, aft_state) = crate::daylight::apply_daylight_to_scene(
            &base_scene,
            "16",
            145.0,
            crate::daylight::DaylightLampsMode::Auto,
        )
        .expect("apply_daylight_to_scene(16)");
        let ld = aft_state.light_direction;
        let hlen = (ld[0] * ld[0] + ld[2] * ld[2]).sqrt().max(1e-5);
        let sun_wall_n = [ld[0] / hlen, 0.0, ld[2] / hlen];
        let opp_wall_n = [-sun_wall_n[0], 0.0, -sun_wall_n[2]];
        let wall_lit = shade_pbr_ext(
            [0.0, 0.0, 0.0],
            sun_wall_n,
            [sun_wall_n[0] * 3.0, 1.0, sun_wall_n[2] * 3.0],
            &mat,
            None,
            1.0,
            1.0,
            1.0,
            [0.0; 3],
            None,
            None,
            &aft_scene.lights,
            1.0,
        );
        let wall_shaded = shade_pbr_ext(
            [0.0, 0.0, 0.0],
            opp_wall_n,
            [opp_wall_n[0] * 3.0, 1.0, opp_wall_n[2] * 3.0],
            &mat,
            None,
            1.0,
            1.0,
            1.0,
            [0.0; 3],
            None,
            None,
            &aft_scene.lights,
            1.0,
        );
        let wall_ratio = luma_u8(wall_lit) / luma_u8(wall_shaded).max(1e-5);
        assert!(
            wall_ratio >= 3.0 && wall_ratio <= 6.5,
            "Rust mid-afternoon vertical wall sunlit/shaded contrast must stay in >=3.0:1 outdoor band (got {wall_ratio:.2}:1, lit={wall_lit:?}, shaded={wall_shaded:?}, elev={})",
            aft_state.elevation_deg
        );
    }
}
