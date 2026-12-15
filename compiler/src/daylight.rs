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

/// Declarative lighting mood preset overriding physical time-of-day defaults
/// (custom dusk/twilight sky & sun colors, punctual light decay, ground bounce
/// toggle, glass reflection attenuation, lamp/emissive scaling, and exposure).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct MoodPreset {
    pub name: Option<String>,
    pub time_of_day: Option<f64>,
    pub sun_azimuth: Option<f64>,
    pub daylight_lamps: Option<DaylightLampsMode>,
    pub sun_color: Option<[f32; 3]>,
    pub sky_zenith_color: Option<[f32; 3]>,
    pub sky_horizon_color: Option<[f32; 3]>,
    pub ground_color: Option<[f32; 3]>,
    pub sun_intensity: Option<f32>,
    pub sun_intensity_scale: Option<f32>,
    pub ambient_intensity: Option<f32>,
    pub ambient_scale: Option<f32>,
    pub hemisphere_intensity: Option<f32>,
    pub bounce_off: Option<bool>,
    pub light_decay: Option<f32>,
    pub lamp_intensity_scale: Option<f32>,
    pub emissive_scale: Option<f32>,
    pub glass_env_attenuation: Option<f32>,
    pub exposure: Option<f32>,
}

/// Evaluated physical solar & sky state for a given hour, compass azimuth, and optional mood preset.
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
    pub hemisphere_intensity: f32,
    pub bounce_off: bool,
    pub light_decay: Option<f32>,
    pub lamp_intensity_scale: f32,
    pub emissive_scale: f32,
    pub glass_env_attenuation: f32,
    pub exposure: Option<f32>,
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

/// Parses a mood preset (`dawn`, `morning`, `day`, `noon`, `golden-hour`, `dusk`, `night`) or
/// numeric hour (`0..24`) into normalized hours in `[0, 24)`. Returns `None` for `"off"`.
pub fn parse_time_of_day(raw: &str) -> Option<f64> {
    let s = raw.trim().to_ascii_lowercase();
    if s.is_empty() || matches!(s.as_str(), "off" | "none" | "false") {
        return None;
    }
    let hour = match s.as_str() {
        "dawn" => 6.0,
        "morning" => 9.0,
        "day" | "noon" => 12.0,
        "golden-hour" | "golden_hour" | "goldenhour" => 17.5,
        "dusk" => 18.25,
        "night" => 22.5,
        _ => s.parse::<f64>().ok().filter(|v| v.is_finite())?,
    };
    Some(hour.rem_euclid(24.0))
}

#[inline]
fn srgb_to_linear(c: f64) -> f32 {
    let x = clamp01(c);
    let lin = if x <= 0.04045 { x / 12.92 } else { ((x + 0.055) / 1.055).powf(2.4) };
    lin as f32
}

/// Parses a hex string (`#rgb` / `#rrggbb`, sRGB -> linear) or 3-element linear RGB JSON array.
pub fn parse_mood_color(val: &Value) -> Option<[f32; 3]> {
    if let Some(s) = val.as_str() {
        let hex = s.trim().strip_prefix('#').unwrap_or(s.trim());
        if hex.len() == 3 && hex.bytes().all(|b| b.is_ascii_hexdigit()) {
            let b = hex.as_bytes();
            let nibble = |ch: u8| -> f64 {
                let d = (ch as char).to_digit(16).unwrap_or(0);
                ((d << 4) | d) as f64 / 255.0
            };
            return Some([
                srgb_to_linear(nibble(b[0])),
                srgb_to_linear(nibble(b[1])),
                srgb_to_linear(nibble(b[2])),
            ]);
        }
        if hex.len() == 6 && hex.bytes().all(|b| b.is_ascii_hexdigit()) {
            let r = u8::from_str_radix(&hex[0..2], 16).ok()? as f64 / 255.0;
            let g = u8::from_str_radix(&hex[2..4], 16).ok()? as f64 / 255.0;
            let b = u8::from_str_radix(&hex[4..6], 16).ok()? as f64 / 255.0;
            return Some([srgb_to_linear(r), srgb_to_linear(g), srgb_to_linear(b)]);
        }
        return None;
    }
    if let Some(arr) = val.as_array() {
        if arr.len() >= 3 {
            let r = arr[0].as_f64().filter(|v| v.is_finite())?;
            let g = arr[1].as_f64().filter(|v| v.is_finite())?;
            let b = arr[2].as_f64().filter(|v| v.is_finite())?;
            return Some([
                r.clamp(0.0, 10.0) as f32,
                g.clamp(0.0, 10.0) as f32,
                b.clamp(0.0, 10.0) as f32,
            ]);
        }
    }
    None
}

fn normalize_mood_key(raw: &str) -> String {
    let mut out = String::new();
    let mut prev_dash = false;
    for ch in raw.trim().to_ascii_lowercase().chars() {
        if ch.is_ascii_whitespace() || ch == '_' || ch == '-' {
            if !prev_dash && !out.is_empty() {
                out.push('-');
                prev_dash = true;
            }
        } else {
            out.push(ch);
            prev_dash = false;
        }
    }
    if out.ends_with('-') {
        out.pop();
    }
    out
}

fn parse_named_time_of_day(key: &str) -> Option<f64> {
    match key {
        "dawn" => Some(6.25),
        "morning" => Some(9.0),
        "noon" | "day" => Some(12.0),
        "golden-hour" => Some(17.5),
        "dusk" => Some(18.25),
        "night" => Some(22.0),
        _ => None,
    }
}

fn parse_mood_obj(obj: &serde_json::Map<String, Value>, fallback_name: Option<&str>) -> MoodPreset {
    let name = obj
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(64).collect::<String>())
        .or_else(|| fallback_name.map(|s| s.trim().chars().take(64).collect()));

    let tod_val = obj.get("timeOfDay").or_else(|| obj.get("time_of_day"));
    let time_of_day = if let Some(v) = tod_val {
        if let Some(n) = v.as_f64().filter(|x| x.is_finite()) {
            Some(n.rem_euclid(24.0))
        } else if let Some(s) = v.as_str() {
            parse_time_of_day(s)
        } else {
            None
        }
    } else {
        name.as_deref().and_then(|n| parse_named_time_of_day(&normalize_mood_key(n)))
    };

    let get_f64 = |a: &str, b: &str| -> Option<f64> {
        obj.get(a).or_else(|| obj.get(b)).and_then(Value::as_f64).filter(|v| v.is_finite())
    };
    let get_f32_clamped = |a: &str, b: &str, lo: f64, hi: f64| -> Option<f32> {
        get_f64(a, b).map(|v| v.clamp(lo, hi) as f32)
    };
    let get_color = |a: &str, b: &str| -> Option<[f32; 3]> {
        obj.get(a).or_else(|| obj.get(b)).and_then(parse_mood_color)
    };

    MoodPreset {
        name,
        time_of_day,
        sun_azimuth: get_f64("sunAzimuth", "sun_azimuth").map(|v| v.rem_euclid(360.0)),
        daylight_lamps: obj
            .get("daylightLamps")
            .or_else(|| obj.get("daylight_lamps"))
            .and_then(Value::as_str)
            .map(DaylightLampsMode::parse),
        sun_color: get_color("sunColor", "sun_color"),
        sky_zenith_color: get_color("skyZenithColor", "sky_zenith_color"),
        sky_horizon_color: get_color("skyHorizonColor", "sky_horizon_color"),
        ground_color: get_color("groundColor", "ground_color"),
        sun_intensity: get_f32_clamped("sunIntensity", "sun_intensity", 0.0, 20.0),
        sun_intensity_scale: get_f32_clamped("sunIntensityScale", "sun_intensity_scale", 0.0, 5.0),
        ambient_intensity: get_f32_clamped("ambientIntensity", "ambient_intensity", 0.0, 5.0),
        ambient_scale: get_f32_clamped("ambientScale", "ambient_scale", 0.0, 5.0),
        hemisphere_intensity: get_f32_clamped(
            "hemisphereIntensity",
            "hemisphere_intensity",
            0.0,
            5.0,
        ),
        bounce_off: obj.get("bounceOff").or_else(|| obj.get("bounce_off")).and_then(Value::as_bool),
        light_decay: get_f32_clamped("lightDecay", "light_decay", 0.0, 4.0),
        lamp_intensity_scale: get_f32_clamped(
            "lampIntensityScale",
            "lamp_intensity_scale",
            0.0,
            10.0,
        ),
        emissive_scale: get_f32_clamped("emissiveScale", "emissive_scale", 0.0, 10.0),
        glass_env_attenuation: get_f32_clamped(
            "glassEnvAttenuation",
            "glass_env_attenuation",
            0.0,
            2.0,
        ),
        exposure: get_f32_clamped("exposure", "exposure", 0.1, 4.0),
    }
}

/// Parses a scene-authored mood catalog (`asset.extras.xr.moods`, capped at 32 entries).
pub fn parse_mood_catalog(val: &Value) -> HashMap<String, MoodPreset> {
    let mut out = HashMap::new();
    let Some(map) = val.as_object() else {
        return out;
    };
    for (k, v) in map {
        if out.len() >= 32 {
            break;
        }
        let key = normalize_mood_key(k);
        if key.is_empty() || matches!(key.as_str(), "off" | "none" | "false") {
            continue;
        }
        if let Some(obj) = v.as_object() {
            out.insert(key, parse_mood_obj(obj, Some(k.as_str())));
        }
    }
    out
}

/// Resolves a mood specifier (preset name, numeric hour, or inline JSON object) against an
/// optional scene-authored catalog and built-in solar presets. Returns `None` for `"off"`.
pub fn parse_mood_preset(
    raw: &str,
    catalog: Option<&HashMap<String, MoodPreset>>,
) -> Option<MoodPreset> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let lower = trimmed.to_ascii_lowercase();
    if matches!(lower.as_str(), "off" | "none" | "false") {
        return None;
    }
    if trimmed.starts_with('{') && trimmed.ends_with('}') {
        let json: Value = serde_json::from_str(trimmed).ok()?;
        let obj = json.as_object()?;
        if let Some(tod) = obj.get("timeOfDay").or_else(|| obj.get("time_of_day")) {
            if let Some(s) = tod.as_str() {
                let s_low = s.trim().to_ascii_lowercase();
                if matches!(s_low.as_str(), "off" | "none" | "false") {
                    return None;
                }
            }
        }
        return Some(parse_mood_obj(obj, None));
    }
    let key = normalize_mood_key(trimmed);
    if let Some(cat) = catalog {
        if let Some(preset) = cat.get(&key) {
            return Some(preset.clone());
        }
    }
    let hour = parse_time_of_day(trimmed)?;
    Some(MoodPreset { name: Some(key), time_of_day: Some(hour), ..Default::default() })
}

/// Evaluates physical solar elevation, light direction, color temperature, sky colors,
/// and ambient intensity mirroring `daylight.ts::evaluateDaylightState`.
pub fn evaluate_daylight_state(raw_hour: f64, raw_azimuth_deg: f64) -> DaylightState {
    evaluate_daylight_state_with_mood(raw_hour, raw_azimuth_deg, None)
}

/// Evaluates physical daylight state with optional declarative [`MoodPreset`] overrides.
pub fn evaluate_daylight_state_with_mood(
    raw_hour: f64,
    raw_azimuth_deg: f64,
    preset: Option<&MoodPreset>,
) -> DaylightState {
    let effective_hour = preset.and_then(|p| p.time_of_day).unwrap_or(raw_hour);
    let hour = if effective_hour.is_finite() { effective_hour.rem_euclid(24.0) } else { 12.0 };
    let effective_az = preset.and_then(|p| p.sun_azimuth).unwrap_or(raw_azimuth_deg);
    let sun_azimuth_deg =
        if effective_az.is_finite() { effective_az.rem_euclid(360.0) } else { 145.0 };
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
    let base_sun_intensity = if day_t > 0.0 { 0.12 + 2.68 * day_t.powf(0.85) } else { 0.12 } as f32;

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
    let base_ambient = (0.12 + 0.88 * smoothstep(-10.0, 20.0, elevation_deg)) as f32;

    let bounce_off = preset.and_then(|p| p.bounce_off).unwrap_or(false);
    let sun_color = preset.and_then(|p| p.sun_color).unwrap_or([
        sun_color_64[0] as f32,
        sun_color_64[1] as f32,
        sun_color_64[2] as f32,
    ]);
    let sun_scale = preset.and_then(|p| p.sun_intensity_scale).unwrap_or(1.0);
    let sun_intensity =
        preset.and_then(|p| p.sun_intensity).unwrap_or(base_sun_intensity) * sun_scale;
    let sky_zenith_color = preset.and_then(|p| p.sky_zenith_color).unwrap_or([
        sky_zenith_64[0] as f32,
        sky_zenith_64[1] as f32,
        sky_zenith_64[2] as f32,
    ]);
    let sky_horizon_color = preset.and_then(|p| p.sky_horizon_color).unwrap_or([
        sky_horizon_64[0] as f32,
        sky_horizon_64[1] as f32,
        sky_horizon_64[2] as f32,
    ]);
    let ground_color = preset.and_then(|p| p.ground_color).unwrap_or_else(|| {
        if bounce_off {
            [0.0, 0.0, 0.0]
        } else {
            [ground_64[0] as f32, ground_64[1] as f32, ground_64[2] as f32]
        }
    });
    let ambient_scale = preset.and_then(|p| p.ambient_scale).unwrap_or(1.0);
    let ambient_intensity =
        preset.and_then(|p| p.ambient_intensity).unwrap_or(base_ambient) * ambient_scale;
    let hemisphere_intensity = preset
        .and_then(|p| p.hemisphere_intensity)
        .unwrap_or(if bounce_off { 0.0 } else { 0.9 * ambient_intensity });
    let light_decay = preset.and_then(|p| p.light_decay);
    let lamp_intensity_scale = preset.and_then(|p| p.lamp_intensity_scale).unwrap_or(1.0);
    let emissive_scale = preset.and_then(|p| p.emissive_scale).unwrap_or(1.0);
    let glass_env_attenuation = preset.and_then(|p| p.glass_env_attenuation).unwrap_or(1.0);
    let exposure = preset.and_then(|p| p.exposure);

    DaylightState {
        hour,
        sun_azimuth_deg,
        elevation_deg,
        light_direction,
        is_night,
        sun_color,
        sun_intensity,
        sky_zenith_color,
        sky_horizon_color,
        ground_color,
        ambient_intensity,
        hemisphere_intensity,
        bounce_off,
        light_decay,
        lamp_intensity_scale,
        emissive_scale,
        glass_env_attenuation,
        exposure,
    }
}

/// Evaluates per-material PMREM reflection intensity mirroring `daylight.ts::evaluateMaterialEnvIntensity`.
#[allow(clippy::too_many_arguments)]
pub fn evaluate_material_env_intensity(
    transparent: bool,
    metallic: f32,
    roughness: f32,
    clearcoat: f32,
    orig_env: f32,
    explicit_env: Option<f32>,
    dielec_env: Option<f32>,
    daylight_ambient: Option<f32>,
    glass_env_attenuation: f32,
) -> Option<f32> {
    let dl = daylight_ambient.filter(|v| v.is_finite()).map(|v| v.clamp(0.0, 5.0));
    let glass_atten =
        if glass_env_attenuation.is_finite() { glass_env_attenuation.clamp(0.0, 2.0) } else { 1.0 };
    if let Some(exp) = explicit_env.filter(|v| v.is_finite()) {
        let base = exp.max(0.0);
        return Some(if let Some(d) = dl { base * d * glass_atten } else { base });
    }
    let orig = if orig_env.is_finite() { orig_env.max(0.0) } else { 1.0 };
    let cc = if clearcoat.is_finite() { clearcoat.clamp(0.0, 1.0) } else { 0.0 };
    let is_glass = transparent && cc >= 0.5 && roughness.is_finite() && roughness <= 0.15;
    if let Some(d) = dl {
        return if is_glass { Some(orig * (1.0 + 0.35 * cc) * d * glass_atten) } else { None };
    }
    if let Some(de) = dielec_env.filter(|v| v.is_finite()) {
        let metal = if metallic.is_finite() { metallic.clamp(0.0, 1.0) } else { 0.0 };
        if !transparent && metal > 0.1 {
            return Some(orig * (de + (1.05 - de) * metal.powf(0.65)));
        }
        if is_glass {
            return Some(orig * de.max(1.0 + 0.35 * cc));
        }
    }
    None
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
    let catalog = scene.moods.as_ref().map(parse_mood_catalog);
    let preset = parse_mood_preset(mood, catalog.as_ref())?;
    let base_hour = preset.time_of_day.unwrap_or(12.0);
    let state = evaluate_daylight_state_with_mood(base_hour, sun_azimuth_deg, Some(&preset));
    let effective_mode = preset.daylight_lamps.unwrap_or(mode);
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
        let is_sun = lt.is_some_and(|t| t.role == "sun");
        let factor = evaluate_lamp_factor(state.elevation_deg, effective_mode, lt);
        light.intensity *= if is_sun { factor } else { factor * state.lamp_intensity_scale };
        if !is_sun {
            if let Some(decay) = state.light_decay {
                light.decay = Some(decay);
            }
        }
        if let Some(t) = lt {
            if let Some(ref target) = t.target_mesh {
                if let Some(indices) = name_to_nodes.get(target) {
                    for &target_ni in indices {
                        bump_node_emissive(
                            target_ni,
                            factor * (t.emissive_peak as f32) * state.emissive_scale,
                        );
                    }
                }
            }
        }
    }

    // Inject physical solar/moon directional light + hemisphere sky fill (unless bounce_off zeroes it)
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
        decay: None,
        rect_width: None,
        rect_height: None,
    });
    // Always push the hemisphere light (with intensity 0.0 when bounce_off) so
    // the software renderer uses the explicit daylight hemisphere branch instead
    // of falling back to its default bright studio ambient + camera headlight.
    out.lights.push(Light3D {
        light_type: "hemisphere".to_string(),
        color: state.sky_zenith_color,
        ground_color: Some(state.ground_color),
        intensity: state.hemisphere_intensity,
        position: [0.0, 10.0, 0.0],
        direction: None,
        range: 0.0,
        inner_cone_angle: 0.0,
        outer_cone_angle: 0.0,
        node_index: None,
        shadow: None,
        decay: None,
        rect_width: None,
        rect_height: None,
    });
    out.exposure = state.exposure;

    // Attenuate clearcoat glass / explicit envMapIntensity materials via glass_env_attenuation
    for mat in out.materials.iter_mut() {
        let transparent = mat.alpha_blend || mat.base_color[3] < 0.99 || mat.transmission > 0.0;
        if let Some(target_env) = evaluate_material_env_intensity(
            transparent,
            mat.metallic,
            mat.roughness,
            mat.clearcoat,
            mat.env_map_intensity.unwrap_or(1.0),
            mat.env_map_intensity,
            None,
            Some(state.ambient_intensity),
            state.glass_env_attenuation,
        ) {
            mat.env_map_intensity = Some(target_env);
        }
    }

    // Self-tagged emissive meshes (`emissiveRole` / `lighting` directly on mesh node)
    for (&ni, lt) in &node_traits {
        if lt.role == "sun" {
            continue;
        }
        if let Some(node) = out.nodes.get(ni) {
            if node.mesh.is_some() {
                let factor = evaluate_lamp_factor(state.elevation_deg, effective_mode, Some(lt));
                if let Some(ref target_name) = lt.target_mesh {
                    if let Some(indices) = name_to_nodes.get(target_name) {
                        for &target_ni in indices {
                            bump_node_emissive(
                                target_ni,
                                factor * (lt.emissive_peak as f32) * state.emissive_scale,
                            );
                        }
                    }
                } else {
                    bump_node_emissive(
                        ni,
                        factor * (lt.emissive_peak as f32) * state.emissive_scale,
                    );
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
