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

//! Cross-platform physical time-of-day solar model and declarative `lightRole` /
//! `emissiveRole` / `lighting` lamp switching mirroring `three-live/src/daylight.ts`,
//! `DaylightController.swift`, and `DaylightController.kt`.

use crate::scene::{Light3D, SceneGraph};
use serde_json::Value;
use std::collections::HashMap;

/// Host policy for automatic dusk/daylight lamp switching (`--daylight-lamps`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum DaylightLampsMode {
    #[default]
    Auto,
    AllPunctual,
    On,
    Off,
}

impl DaylightLampsMode {
    pub fn parse(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "all-punctual" | "all_punctual" => Self::AllPunctual,
            "on" => Self::On,
            "off" => Self::Off,
            _ => Self::Auto,
        }
    }
}

/// Normalized lighting mood metadata parsed from `userData.xr.lighting`,
/// `userData.xr.lightRole`, or `userData.xr.emissiveRole`.
#[derive(Clone, Debug, PartialEq)]
pub struct LightingTraitOptions {
    pub role: String,
    pub dusk_threshold: f64,
    pub fade_width: f64,
    pub emissive_peak: f64,
    pub target_mesh: Option<String>,
}

/// Evaluated physical solar & sky state for a given hour and compass azimuth.
#[derive(Clone, Debug, PartialEq)]
pub struct DaylightState {
    pub hour: f64,
    pub sun_azimuth_deg: f64,
    pub elevation_deg: f64,
    pub light_direction: [f32; 3],
    pub is_night: bool,
    pub sun_color: [f32; 3],
    pub sun_intensity: f32,
    pub sky_zenith_color: [f32; 3],
    pub sky_horizon_color: [f32; 3],
    pub ground_color: [f32; 3],
    pub ambient_intensity: f32,
}

#[inline]
fn clamp01(x: f64) -> f64 {
    x.clamp(0.0, 1.0)
}

#[inline]
fn smoothstep(edge0: f64, edge1: f64, x: f64) -> f64 {
    let denom = edge1 - edge0;
    if denom.abs() < 1e-6 {
        return if x >= edge1 { 1.0 } else { 0.0 };
    }
    let t = clamp01((x - edge0) / denom);
    t * t * (3.0 - 2.0 * t)
}

#[inline]
fn lerp_rgb(a: [f64; 3], b: [f64; 3], t: f64) -> [f64; 3] {
    let u = clamp01(t);
    [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u]
}

/// Normalizes canonical or shorthand lighting role names.
pub fn normalize_lighting_role(raw: &str) -> Option<&'static str> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "interior" | "interior-lamp" | "interior_lamp" => Some("interior-lamp"),
        "exterior" | "exterior-night" | "exterior_night" | "exterior-lamp" | "exterior_lamp" => {
            Some("exterior-lamp")
        }
        "task" => Some("task"),
        "accent" => Some("accent"),
        "sun" => Some("sun"),
        _ => None,
    }
}

fn default_role_params(role: &str) -> (f64, f64, f64) {
    match role {
        "interior-lamp" => (10.0, 12.0, 2.5),
        "exterior-lamp" => (2.0, 8.0, 3.0),
        "task" => (16.0, 10.0, 2.0),
        "accent" => (6.0, 12.0, 1.8),
        "sun" => (0.0, 12.0, 0.0),
        _ => (10.0, 12.0, 2.5),
    }
}

fn parse_lighting_obj(
    obj: &serde_json::Map<String, Value>,
    fallback_role: &str,
    allow_role_field: bool,
) -> LightingTraitOptions {
    let role = if allow_role_field {
        obj.get("role")
            .and_then(Value::as_str)
            .and_then(normalize_lighting_role)
            .unwrap_or(fallback_role)
    } else {
        fallback_role
    };
    let (def_dusk, def_fade, def_peak) = default_role_params(role);
    let clamp = |key: &str, lo: f64, hi: f64, fb: f64| -> f64 {
        obj.get(key)
            .and_then(Value::as_f64)
            .filter(|v| v.is_finite())
            .map(|v| v.clamp(lo, hi))
            .unwrap_or(fb)
    };
    let target_mesh = obj
        .get("targetMesh")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(256).collect());
    LightingTraitOptions {
        role: role.to_string(),
        dusk_threshold: clamp("duskThreshold", -30.0, 45.0, def_dusk),
        fade_width: clamp("fadeWidth", 0.5, 45.0, def_fade),
        emissive_peak: clamp("emissivePeak", 0.0, 20.0, def_peak),
        target_mesh,
    }
}

/// Parses lighting mood metadata from an `extras.xr` JSON object, accepting nested
/// `xr.lighting` or shorthand `xr.lightRole` / `xr.emissiveRole`.
pub fn parse_lighting_from_xr(xr: &Value) -> Option<LightingTraitOptions> {
    let obj = xr.as_object()?;
    if let Some(nested) = obj.get("lighting").and_then(Value::as_object) {
        return Some(parse_lighting_obj(nested, "interior-lamp", true));
    }
    let role =
        obj.get("lightRole").and_then(Value::as_str).and_then(normalize_lighting_role).or_else(
            || obj.get("emissiveRole").and_then(Value::as_str).and_then(normalize_lighting_role),
        )?;
    Some(parse_lighting_obj(obj, role, false))
}

/// Parses a mood preset (`dawn`, `morning`, `noon`, `golden-hour`, `dusk`, `night`) or
/// numeric hour (`0..24`) into normalized hours in `[0, 24)`. Returns `None` for `"off"`.
pub fn parse_time_of_day(raw: &str) -> Option<f64> {
    let s = raw.trim().to_ascii_lowercase();
    if s.is_empty() || matches!(s.as_str(), "off" | "none" | "false") {
        return None;
    }
    let hour = match s.as_str() {
        "dawn" => 6.0,
        "morning" => 9.0,
        "noon" => 12.0,
        "golden-hour" | "golden_hour" | "goldenhour" => 17.5,
        "dusk" => 18.25,
        "night" => 22.5,
        _ => s.parse::<f64>().ok().filter(|v| v.is_finite())?,
    };
    Some(hour.rem_euclid(24.0))
}

/// Evaluates physical solar elevation, light direction, color temperature, sky colors,
/// and ambient intensity mirroring `daylight.ts::evaluateDaylightState`.
pub fn evaluate_daylight_state(raw_hour: f64, raw_azimuth_deg: f64) -> DaylightState {
    let hour = if raw_hour.is_finite() { raw_hour.rem_euclid(24.0) } else { 12.0 };
    let sun_azimuth_deg =
        if raw_azimuth_deg.is_finite() { raw_azimuth_deg.rem_euclid(360.0) } else { 145.0 };
    let elevation_deg = 75.0 * (((hour - 6.0) / 12.0) * std::f64::consts::PI).sin();
    let el_rad = elevation_deg.to_radians();
    let az_rad = sun_azimuth_deg.to_radians();

    let cos_el = el_rad.cos();
    let sx = cos_el * az_rad.sin();
    let sy = el_rad.sin();
    let sz = cos_el * az_rad.cos();

    let is_night = elevation_deg < -4.0;
    let light_direction = if is_night {
        let mx = -sx;
        let my = (-sy).max(0.35);
        let mz = -sz;
        let len = (mx * mx + my * my + mz * mz).sqrt().max(1e-8);
        [(mx / len) as f32, (my / len) as f32, (mz / len) as f32]
    } else {
        let len = (sx * sx + sy * sy + sz * sz).sqrt().max(1e-8);
        [(sx / len) as f32, (sy / len) as f32, (sz / len) as f32]
    };

    let day_t = smoothstep(-6.0, 15.0, elevation_deg);
    let horizon_warmth = 1.0 - smoothstep(0.0, 32.0, elevation_deg.max(0.0));
    let twilight_peak =
        smoothstep(-12.0, 0.0, elevation_deg) * (1.0 - smoothstep(4.0, 24.0, elevation_deg));

    let noon_sun = [1.0, 0.98, 0.94];
    let golden_sun = [1.0, 0.62, 0.30];
    let moon_color = [0.55, 0.68, 0.92];
    let day_sun_color = lerp_rgb(noon_sun, golden_sun, horizon_warmth);
    let sun_color_64 = lerp_rgb(moon_color, day_sun_color, smoothstep(-6.0, -1.0, elevation_deg));
    let sun_intensity = if day_t > 0.0 { 0.12 + 2.68 * day_t.powf(0.85) } else { 0.12 } as f32;

    let night_zenith = [0.04, 0.06, 0.14];
    let twilight_zenith = [0.22, 0.30, 0.52];
    let day_zenith = [0.32, 0.58, 0.92];
    let sky_zenith_64 = lerp_rgb(
        lerp_rgb(night_zenith, day_zenith, smoothstep(-8.0, 22.0, elevation_deg)),
        twilight_zenith,
        twilight_peak * 0.6,
    );

    let night_horizon = [0.07, 0.09, 0.16];
    let twilight_horizon = [0.92, 0.52, 0.32];
    let day_horizon = [0.76, 0.86, 0.96];
    let sky_horizon_64 = lerp_rgb(
        lerp_rgb(night_horizon, day_horizon, smoothstep(-8.0, 22.0, elevation_deg)),
        twilight_horizon,
        twilight_peak * 0.85,
    );

    let night_ground = [0.05, 0.05, 0.07];
    let day_ground = [0.32, 0.30, 0.28];
    let ground_64 = lerp_rgb(night_ground, day_ground, smoothstep(-8.0, 20.0, elevation_deg));
    let ambient_intensity = (0.12 + 0.88 * smoothstep(-10.0, 20.0, elevation_deg)) as f32;

    DaylightState {
        hour,
        sun_azimuth_deg,
        elevation_deg,
        light_direction,
        is_night,
        sun_color: [sun_color_64[0] as f32, sun_color_64[1] as f32, sun_color_64[2] as f32],
        sun_intensity,
        sky_zenith_color: [
            sky_zenith_64[0] as f32,
            sky_zenith_64[1] as f32,
            sky_zenith_64[2] as f32,
        ],
        sky_horizon_color: [
            sky_horizon_64[0] as f32,
            sky_horizon_64[1] as f32,
            sky_horizon_64[2] as f32,
        ],
        ground_color: [ground_64[0] as f32, ground_64[1] as f32, ground_64[2] as f32],
        ambient_intensity,
    }
}

/// Evaluates the lamp output multiplier (`0.0..=1.0`) for a punctual light or emissive fixture.
pub fn evaluate_lamp_factor(
    elevation_deg: f64,
    mode: DaylightLampsMode,
    trait_opt: Option<&LightingTraitOptions>,
) -> f32 {
    if trait_opt.is_some_and(|t| t.role == "sun") {
        return 1.0;
    }
    if mode == DaylightLampsMode::On {
        return 1.0;
    }
    if mode == DaylightLampsMode::Off {
        return if trait_opt.is_some() { 0.0 } else { 1.0 };
    }
    let (dusk_threshold, fade_width) = if let Some(t) = trait_opt {
        (t.dusk_threshold, t.fade_width)
    } else if mode == DaylightLampsMode::AllPunctual {
        (10.0, 12.0)
    } else {
        return 1.0;
    };
    let half = (fade_width * 0.5).max(0.25);
    let t = clamp01((dusk_threshold + half - elevation_deg) / (2.0 * half));
    (t * t * (3.0 - 2.0 * t)) as f32
}

/// Applies physical time-of-day solar/sky lighting and declarative `lightRole` / `emissiveRole`
/// fixture modulation to a cloned [`SceneGraph`] for headless rendering (`three-live-cli render --mood`).
pub fn apply_daylight_to_scene(
    scene: &SceneGraph,
    mood: &str,
    sun_azimuth_deg: f64,
    mode: DaylightLampsMode,
) -> Option<(SceneGraph, DaylightState)> {
    let hour = parse_time_of_day(mood)?;
    let state = evaluate_daylight_state(hour, sun_azimuth_deg);
    let mut out = scene.clone();

    // Parse per-node lighting/emissive traits from nodes[*].xr_traits / xr_normalized
    let mut node_traits: HashMap<usize, LightingTraitOptions> = HashMap::new();
    let mut name_to_nodes: HashMap<String, Vec<usize>> = HashMap::new();
    for (ni, node) in out.nodes.iter().enumerate() {
        if !node.name.is_empty() {
            name_to_nodes.entry(node.name.clone()).or_default().push(ni);
        }
        if let Some(xr_val) = node.xr_traits.as_ref().or(node.xr_normalized.as_ref()) {
            if let Some(lt) = parse_lighting_from_xr(xr_val) {
                node_traits.insert(ni, lt);
            }
        }
    }

    // Resolve lighting trait for a node, walking up parent groups (matches ThreeJsView).
    let resolve_trait_for_node = |start_ni: usize| -> Option<&LightingTraitOptions> {
        let mut cur = Some(start_ni);
        let mut depth = 0usize;
        while let Some(ni) = cur {
            if depth >= 16 {
                break;
            }
            if let Some(lt) = node_traits.get(&ni) {
                return Some(lt);
            }
            cur = out.nodes.get(ni).and_then(|n| n.parent);
            depth += 1;
        }
        None
    };

    // Track per-node emissive multipliers directly by node index (supports unnamed & duplicate-named meshes)
    let mut node_emissive_peak: HashMap<usize, f32> = HashMap::new();
    let mut bump_node_emissive = |ni: usize, val: f32| {
        let entry = node_emissive_peak.entry(ni).or_insert(0.0);
        if val > *entry {
            *entry = val;
        }
    };

    // Modulate existing punctual lights & suppress authored directional suns in favor of physical sun
    for light in out.lights.iter_mut() {
        let lt = light.node_index.and_then(|ni| resolve_trait_for_node(ni));
        if light.light_type == "directional" {
            if lt.is_none_or(|t| t.role == "sun") {
                light.intensity = 0.0;
                continue;
            }
        }
        let factor = evaluate_lamp_factor(state.elevation_deg, mode, lt);
        light.intensity *= factor;
        if let Some(t) = lt {
            if let Some(ref target) = t.target_mesh {
                if let Some(indices) = name_to_nodes.get(target) {
                    for &target_ni in indices {
                        bump_node_emissive(target_ni, factor * (t.emissive_peak as f32));
                    }
                }
            }
        }
    }

    // Inject physical solar/moon directional light + hemisphere sky fill
    out.lights.push(Light3D {
        light_type: "directional".to_string(),
        color: state.sun_color,
        ground_color: None,
        intensity: state.sun_intensity,
        position: [
            state.light_direction[0] * 20.0,
            state.light_direction[1] * 20.0,
            state.light_direction[2] * 20.0,
        ],
        direction: Some(state.light_direction),
        range: 0.0,
        inner_cone_angle: 0.0,
        outer_cone_angle: 0.0,
        node_index: None,
        shadow: None,
    });
    out.lights.push(Light3D {
        light_type: "hemisphere".to_string(),
        color: state.sky_zenith_color,
        ground_color: Some(state.ground_color),
        intensity: 0.9 * state.ambient_intensity,
        position: [0.0, 10.0, 0.0],
        direction: None,
        range: 0.0,
        inner_cone_angle: 0.0,
        outer_cone_angle: 0.0,
        node_index: None,
        shadow: None,
    });

    // Self-tagged emissive meshes (`emissiveRole` / `lighting` directly on mesh node)
    for (&ni, lt) in &node_traits {
        if lt.role == "sun" {
            continue;
        }
        if let Some(node) = out.nodes.get(ni) {
            if node.mesh.is_some() {
                let factor = evaluate_lamp_factor(state.elevation_deg, mode, Some(lt));
                if let Some(ref target_name) = lt.target_mesh {
                    if let Some(indices) = name_to_nodes.get(target_name) {
                        for &target_ni in indices {
                            bump_node_emissive(target_ni, factor * (lt.emissive_peak as f32));
                        }
                    }
                } else {
                    bump_node_emissive(ni, factor * (lt.emissive_peak as f32));
                }
            }
        }
    }

    // Apply emissive intensity to targeted meshes (cloning shared materials on demand)
    let mut mesh_indices_to_update: Vec<(usize, f32)> = Vec::new();
    for (ni, intensity) in node_emissive_peak {
        if let Some(mi) = out.nodes.get(ni).and_then(|n| n.mesh) {
            mesh_indices_to_update.push((mi, intensity));
        }
    }
    for (mi, intensity) in mesh_indices_to_update {
        let Some(mat_idx) = out.meshes.get(mi).and_then(|m| m.material_index) else {
            continue;
        };
        let Some(base_mat) = out.materials.get(mat_idx).cloned() else {
            continue;
        };
        let mut cloned = base_mat;
        let has_em = cloned.emissive_factor[0] > 1e-4
            || cloned.emissive_factor[1] > 1e-4
            || cloned.emissive_factor[2] > 1e-4;
        let base_rgb = if has_em {
            let max_c = cloned.emissive_factor[0]
                .max(cloned.emissive_factor[1])
                .max(cloned.emissive_factor[2])
                .max(1e-4);
            [
                cloned.emissive_factor[0] / max_c,
                cloned.emissive_factor[1] / max_c,
                cloned.emissive_factor[2] / max_c,
            ]
        } else {
            [1.0, 0.92, 0.78]
        };
        cloned.emissive_factor =
            [base_rgb[0] * intensity, base_rgb[1] * intensity, base_rgb[2] * intensity];
        let new_mat_idx = out.materials.len();
        out.materials.push(cloned);
        if let Some(mesh) = out.meshes.get_mut(mi) {
            mesh.material_index = Some(new_mat_idx);
        }
    }

    Some((out, state))
}
