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

pub use crate::scene::{
    parse_lightmap_role, try_parse_lightmap_role, BloomConfig, FogConfig, LightMapRole,
    MoodLightOverride, SkyConfig as SkyOptions, SolarConfig as SolarOptions,
};
use crate::scene::{Light3D, SceneGraph};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap};

/// Evaluated NOAA/Spencer (1971) geographic solar ephemeris position.
/// Mirrored identically in `three-live/src/daylight.ts`, `DaylightController.swift`,
/// and `DaylightController.kt`.
#[derive(Clone, Debug, PartialEq)]
pub struct SolarPosition {
    pub elevation_deg: f64,
    pub azimuth_deg: f64,
    pub declination_deg: f64,
    pub eq_time_minutes: f64,
    pub day_of_year: u32,
    pub unit_dir: [f64; 3],
}

/// Converts an ISO `"YYYY-MM-DD"` date string or numeric day-of-year (`1..=366`) into a
/// 1-based day of year. Defaults to `172` (June 21 on a non-leap year).
pub fn day_of_year_from_iso(date: Option<&str>) -> u32 {
    let Some(raw) = date else {
        return 172;
    };
    let s = raw.trim();
    if s.is_empty() {
        return 172;
    }
    let parts: Vec<&str> = s.split('-').collect();
    if parts.len() == 3
        && parts[0].len() == 4
        && parts[1].len() == 2
        && parts[2].len() == 2
        && parts.iter().all(|p| p.bytes().all(|b| b.is_ascii_digit()))
    {
        if let (Ok(y), Ok(m), Ok(d)) =
            (parts[0].parse::<i32>(), parts[1].parse::<u32>(), parts[2].parse::<u32>())
        {
            if (1..=12).contains(&m) {
                let leap = (y % 4 == 0 && y % 100 != 0) || (y % 400 == 0);
                let lens = [31, if leap { 29 } else { 28 }, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
                let ml = lens[(m - 1) as usize];
                if d >= 1 && d <= ml {
                    let prev: u32 = lens[..(m - 1) as usize].iter().sum();
                    return prev + d;
                }
            }
        }
        return 172;
    }
    if let Ok(n) = s.parse::<f64>() {
        if n.is_finite() {
            return n.round().clamp(1.0, 366.0) as u32;
        }
    }
    172
}

/// Polar day/night classification for a latitude and date (against `-0.833°` horizon).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PolarState {
    Normal,
    PolarDay,
    PolarNight,
}

impl PolarState {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Normal => "normal",
            Self::PolarDay => "polar-day",
            Self::PolarNight => "polar-night",
        }
    }
}

/// Analytically solved daily solar event times in `[0, 24)` (`None` when uncrossed).
/// Mirrors `SolarEvents` in `daylight.ts`, `DaylightController.swift`, and `DaylightController.kt`.
#[derive(Clone, Debug, PartialEq)]
pub struct SolarEvents {
    pub polar_state: PolarState,
    pub day_length_hours: f64,
    pub min_elevation_deg: f64,
    pub max_elevation_deg: f64,
    pub solar_noon_hours: f64,
    pub solar_midnight_hours: f64,
    pub declination_deg: f64,
    pub eq_time_minutes: f64,
    pub day_of_year: u32,
    pub north_yaw_deg: f64,
    pub dawn: Option<f64>,
    pub blue_hour_morning: Option<f64>,
    pub sunrise: Option<f64>,
    pub golden_hour_morning: Option<f64>,
    pub morning: Option<f64>,
    pub midday: f64,
    pub afternoon: Option<f64>,
    pub golden_hour: Option<f64>,
    pub sunset: Option<f64>,
    pub blue_hour: Option<f64>,
    pub dusk: Option<f64>,
    pub night: Option<f64>,
}

/// Continuous C1 elevation-driven physical solar lighting (all colors in linear RGB).
/// Mirrors `SolarElevationLighting` in `daylight.ts`, `DaylightController.swift`, and `DaylightController.kt`.
#[derive(Clone, Debug, PartialEq)]
pub struct SolarElevationLighting {
    pub elevation_deg: f64,
    pub sky_zenith: [f64; 3],
    pub sky_horizon: [f64; 3],
    pub ground_color: [f64; 3],
    pub fog_horizon_color: [f64; 3],
    pub sun_color_temp_k: f64,
    pub sun_color: [f64; 3],
    pub sun_intensity: f64,
    pub sunset_glow: f64,
    pub ambient_intensity: f64,
    pub hemisphere_intensity: f64,
    pub sky_ambient_factor: f64,
    pub auto_lamp_factor: f64,
}

#[inline]
fn spencer_decl_eq(doy: u32, hour: f64) -> (f64, f64) {
    let gamma = (2.0 * std::f64::consts::PI / 365.0) * ((doy - 1) as f64 + (hour - 12.0) / 24.0);
    let (sg, cg) = gamma.sin_cos();
    let (s2, c2) = (2.0 * gamma).sin_cos();
    let (s3, c3) = (3.0 * gamma).sin_cos();
    let eq = 229.18 * (0.000075 + 0.001868 * cg - 0.032077 * sg - 0.014615 * c2 - 0.040849 * s2);
    let decl = 0.006918 - 0.399912 * cg + 0.070257 * sg - 0.006758 * c2 + 0.000907 * s2
        - 0.002697 * c3
        + 0.00148 * s3;
    (eq, decl)
}

/// Analytically solves daily solar event clock hours in `[0, 24)` for local solar time.
pub fn solve_solar_events(
    latitude_deg: f64,
    date: Option<&str>,
    north_yaw_deg: f64,
) -> SolarEvents {
    let opts = SolarOptions {
        latitude: latitude_deg,
        longitude: None,
        date: date.map(str::to_string),
        time_of_day: None,
        time_of_day_event: None,
        tz_offset_hours: None,
        north_yaw_deg: Some(north_yaw_deg),
    };
    solve_solar_events_with_options(&opts)
}

/// Analytically solves daily solar event clock hours in `[0, 24)` using full [`SolarOptions`].
pub fn solve_solar_events_with_options(opts: &SolarOptions) -> SolarEvents {
    let lat_deg = if opts.latitude.is_finite() { opts.latitude.clamp(-90.0, 90.0) } else { 0.0 };
    let lon_deg =
        opts.longitude.filter(|v| v.is_finite()).map(|v| v.clamp(-180.0, 180.0)).unwrap_or(0.0);
    let tz = opts
        .tz_offset_hours
        .filter(|v| v.is_finite())
        .map(|v| v.clamp(-14.0, 14.0))
        .unwrap_or(lon_deg / 15.0);
    let north_yaw =
        opts.north_yaw_deg.filter(|v| v.is_finite()).map(|v| v.rem_euclid(360.0)).unwrap_or(0.0);
    let doy = day_of_year_from_iso(opts.date.as_deref());
    let (sin_lat, cos_lat) = lat_deg.to_radians().sin_cos();

    let (eq0, _) = spencer_decl_eq(doy, 12.0);
    let noon0 = ((720.0 - 4.0 * lon_deg - eq0 + 60.0 * tz) / 60.0).rem_euclid(24.0);
    let (eq_n, decl_n) = spencer_decl_eq(doy, noon0);
    let solar_noon_hours = ((720.0 - 4.0 * lon_deg - eq_n + 60.0 * tz) / 60.0).rem_euclid(24.0);
    let solar_midnight_hours = (solar_noon_hours + 12.0).rem_euclid(24.0);
    let (sin_d, cos_d) = decl_n.sin_cos();
    let max_elevation_deg =
        (sin_lat * sin_d + cos_lat * cos_d).clamp(-1.0, 1.0).asin().to_degrees();
    let min_elevation_deg =
        (sin_lat * sin_d - cos_lat * cos_d).clamp(-1.0, 1.0).asin().to_degrees();

    let sin_rise = (-0.833_f64).to_radians().sin();
    let denom = cos_lat * cos_d;
    let cos_rise = if denom.abs() < 1e-12 {
        if sin_lat * sin_d >= sin_rise {
            -2.0
        } else {
            2.0
        }
    } else {
        (sin_rise - sin_lat * sin_d) / denom
    };
    let polar_state = if cos_rise <= -1.0 {
        PolarState::PolarDay
    } else if cos_rise >= 1.0 {
        PolarState::PolarNight
    } else {
        PolarState::Normal
    };
    let day_length_hours = match polar_state {
        PolarState::PolarDay => 24.0,
        PolarState::PolarNight => 0.0,
        PolarState::Normal => (2.0 * cos_rise.acos().to_degrees()) / 15.0,
    };

    let solve_crossing = |target_deg: f64, rising: bool| -> Option<f64> {
        let sin_t = target_deg.to_radians().sin();
        let at = |eq: f64, decl: f64| -> Option<f64> {
            let d = cos_lat * decl.cos();
            if d.abs() < 1e-12 {
                return None;
            }
            let cos_ha = (sin_t - sin_lat * decl.sin()) / d;
            if !(-1.0..=1.0).contains(&cos_ha) {
                return None;
            }
            let ha_deg = cos_ha.acos().to_degrees() * if rising { -1.0 } else { 1.0 };
            Some(((720.0 + 4.0 * ha_deg - 4.0 * lon_deg - eq + 60.0 * tz) / 60.0).rem_euclid(24.0))
        };
        let mut h = at(eq_n, decl_n)?;
        for _ in 0..6 {
            let (eq_i, decl_i) = spencer_decl_eq(doy, h);
            let next = at(eq_i, decl_i)?;
            let raw_diff = (next - h).abs();
            let diff = if raw_diff > 12.0 { 24.0 - raw_diff } else { raw_diff };
            h = next;
            if diff <= 1e-5 {
                break;
            }
        }
        let (eq_v, decl_v) = spencer_decl_eq(doy, h);
        let tst = (h * 60.0 + eq_v + 4.0 * lon_deg - 60.0 * tz).rem_euclid(1440.0);
        let ha = (tst / 4.0 - 180.0).to_radians();
        let ev = (sin_lat * decl_v.sin() + cos_lat * decl_v.cos() * ha.cos())
            .clamp(-1.0, 1.0)
            .asin()
            .to_degrees();
        if (ev - target_deg).abs() <= 0.05 {
            Some(h)
        } else {
            None
        }
    };

    SolarEvents {
        polar_state,
        day_length_hours,
        min_elevation_deg,
        max_elevation_deg,
        solar_noon_hours,
        solar_midnight_hours,
        declination_deg: decl_n.to_degrees(),
        eq_time_minutes: eq_n,
        day_of_year: doy,
        north_yaw_deg: north_yaw,
        dawn: solve_crossing(-6.0, true),
        blue_hour_morning: solve_crossing(-4.5, true),
        sunrise: solve_crossing(-0.833, true),
        golden_hour_morning: solve_crossing(6.0, true),
        morning: solve_crossing(15.0, true),
        midday: solar_noon_hours,
        afternoon: solve_crossing(25.0, false),
        golden_hour: solve_crossing(6.0, false),
        sunset: solve_crossing(-0.833, false),
        blue_hour: solve_crossing(-4.5, false),
        dusk: solve_crossing(-6.0, false),
        night: solve_crossing(-18.0, false),
    }
}

/// Computes geographic solar position via the Spencer (1971) / NOAA fractional-year ephemeris.
/// Compass azimuth is clockwise from North (`0=N, 90=E, 180=S, 270=W`).
/// World `unit_dir` is right-handed Y-up (`north_yaw_deg = 0` -> `-Z` North, `+X` East).
pub fn compute_solar_position(opts: &SolarOptions, time_of_day: f64) -> SolarPosition {
    let lat_deg = if opts.latitude.is_finite() { opts.latitude.clamp(-90.0, 90.0) } else { 0.0 };
    let lon_deg =
        opts.longitude.filter(|v| v.is_finite()).map(|v| v.clamp(-180.0, 180.0)).unwrap_or(0.0);
    let doy = day_of_year_from_iso(opts.date.as_deref());
    let hour = if time_of_day.is_finite() { time_of_day.rem_euclid(24.0) } else { 12.0 };
    let tz = opts
        .tz_offset_hours
        .filter(|v| v.is_finite())
        .map(|v| v.clamp(-14.0, 14.0))
        .unwrap_or(lon_deg / 15.0);
    let north_yaw =
        opts.north_yaw_deg.filter(|v| v.is_finite()).map(|v| v.rem_euclid(360.0)).unwrap_or(0.0);

    let (eq_time_minutes, decl) = spencer_decl_eq(doy, hour);

    let tst = hour * 60.0 + eq_time_minutes + 4.0 * lon_deg - 60.0 * tz;
    let ha = (tst / 4.0 - 180.0).to_radians();
    let (sin_lat, cos_lat) = lat_deg.to_radians().sin_cos();
    let (sin_decl, cos_decl) = decl.sin_cos();
    let (sin_ha, cos_ha) = ha.sin_cos();

    let sin_el = (sin_lat * sin_decl + cos_lat * cos_decl * cos_ha).clamp(-1.0, 1.0);
    let el_r = sin_el.asin();
    let az_r = (-sin_ha * cos_decl).atan2(cos_lat * sin_decl - sin_lat * cos_decl * cos_ha);
    let azimuth_deg = az_r.to_degrees().rem_euclid(360.0);
    let (sin_phi, cos_phi) = (azimuth_deg + north_yaw).to_radians().sin_cos();
    let cos_el = el_r.cos();
    let ux = cos_el * sin_phi;
    let uy = sin_el;
    let uz = -cos_el * cos_phi;
    let len = (ux * ux + uy * uy + uz * uz).sqrt().max(1e-12);

    SolarPosition {
        elevation_deg: el_r.to_degrees(),
        azimuth_deg,
        declination_deg: decl.to_degrees(),
        eq_time_minutes,
        day_of_year: doy,
        unit_dir: [ux / len, uy / len, uz / len],
    }
}

/// Desaturates linear RGB sky radiance toward Rec. 709 luma by `neutrality` (`0..=1`)
/// while preserving ground-hemisphere hue (scaled by `1.0 - ground_factor` across the
/// horizon blend when `is_ground` is true), and lifts dark ground samples by
/// `ground_lift` (`0..=0.5`, scaled by `ground_factor` in `0..=1`) without stripping hue.
pub fn neutralize_sky_rgb(
    r: f64,
    g: f64,
    b: f64,
    neutrality: f64,
    ground_lift: f64,
    is_ground: bool,
    ground_factor: f64,
) -> [f64; 3] {
    let n = if neutrality.is_finite() { neutrality.clamp(0.0, 1.0) } else { 0.0 };
    let gl = if ground_lift.is_finite() { ground_lift.clamp(0.0, 0.5) } else { 0.0 };
    let gf =
        if is_ground && ground_factor.is_finite() { ground_factor.clamp(0.0, 1.0) } else { 0.0 };
    let sn = n * (1.0 - gf);
    let luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    let mut or = r + (luma - r) * sn;
    let mut og = g + (luma - g) * sn;
    let mut ob = b + (luma - b) * sn;
    if gf > 0.0 && gl > 0.0 {
        let amt = gl * gf;
        let base_l = luma.max(0.55);
        if luma > 1e-6 {
            let s = 1.0 + (base_l / luma - 1.0) * amt;
            or *= s;
            og *= s;
            ob *= s;
        } else {
            or += (base_l - or) * amt;
            og += (base_l - og) * amt;
            ob += (base_l - ob) * amt;
        }
    }
    [or, og, ob]
}

fn normalize_fog_hex_str(raw: &str) -> Option<String> {
    let t = raw.trim();
    let hex = t
        .strip_prefix('#')
        .or_else(|| t.strip_prefix("0x"))
        .or_else(|| t.strip_prefix("0X"))
        .unwrap_or(t);
    if !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let low = hex.to_ascii_lowercase();
    if low.len() == 3 {
        let b = low.as_bytes();
        return Some(format!("#{0}{0}{1}{1}{2}{2}", b[0] as char, b[1] as char, b[2] as char));
    }
    if low.len() == 6 {
        return Some(format!("#{low}"));
    }
    None
}

fn normalize_fog_hex_val(val: &Value) -> Option<String> {
    if let Some(s) = val.as_str() {
        return normalize_fog_hex_str(s);
    }
    if let Some(n) = val.as_f64().filter(|v| v.is_finite()) {
        let u = n.round().clamp(0.0, 0x00ff_ffff as f64) as u32;
        return Some(format!("#{u:06x}"));
    }
    if let Some(arr) = val.as_array() {
        if arr.len() >= 3 {
            let a = arr[0].as_f64().filter(|v| v.is_finite())?;
            let b = arr[1].as_f64().filter(|v| v.is_finite())?;
            let c = arr[2].as_f64().filter(|v| v.is_finite())?;
            let scale = if a > 1.0 || b > 1.0 || c > 1.0 { 1.0 } else { 255.0 };
            let r = (a * scale).round().clamp(0.0, 255.0) as u8;
            let g = (b * scale).round().clamp(0.0, 255.0) as u8;
            let bl = (c * scale).round().clamp(0.0, 255.0) as u8;
            return Some(format!("#{r:02x}{g:02x}{bl:02x}"));
        }
    }
    None
}

/// Decodes a `#rrggbb` / `#rgb` hex color into sRGB `[u8; 3]` (default `#dbe8f2`).
pub fn fog_color_srgb(hex: &str) -> [u8; 3] {
    if let Some(norm) = normalize_fog_hex_str(hex) {
        let r = u8::from_str_radix(&norm[1..3], 16).unwrap_or(219);
        let g = u8::from_str_radix(&norm[3..5], 16).unwrap_or(232);
        let b = u8::from_str_radix(&norm[5..7], 16).unwrap_or(242);
        return [r, g, b];
    }
    [219, 232, 242]
}

fn linear_rgb_to_hex(rgb: [f32; 3]) -> String {
    let ch = |v: f32| -> u8 {
        let c = v.clamp(0.0, 1.0) as f64;
        let s = if c <= 0.0031308 { c * 12.92 } else { 1.055 * c.powf(1.0 / 2.4) - 0.055 };
        (s * 255.0).round().clamp(0.0, 255.0) as u8
    };
    format!("#{:02x}{:02x}{:02x}", ch(rgb[0]), ch(rgb[1]), ch(rgb[2]))
}

/// Computes analytic distance fog blend factor in `[0.0, 1.0]` (`0` = clear, `1` = full fog).
#[inline]
pub fn fog_factor(fog: &FogConfig, dist: f32) -> f32 {
    if !dist.is_finite() || dist <= 0.0 {
        return 0.0;
    }
    let dist_d = f64::from(dist);
    if fog.fog_type == "exp2" {
        let d =
            fog.density.map(f64::from).filter(|v| v.is_finite()).unwrap_or(0.01).clamp(0.0, 10.0);
        let x = d * dist_d;
        (1.0 - (-(x * x)).exp()).clamp(0.0, 1.0) as f32
    } else {
        let near =
            fog.near.map(f64::from).filter(|v| v.is_finite()).unwrap_or(10.0).clamp(0.0, 1e6);
        let far = fog
            .far
            .map(f64::from)
            .filter(|v| v.is_finite())
            .map(|v| v.clamp(0.0, 1e6).max(near + 0.01))
            .unwrap_or_else(|| (near + 1.0).max(100.0));
        ((dist_d - near) / (far - near).max(0.01)).clamp(0.0, 1.0) as f32
    }
}

/// Parses a JSON value (object or string) representing `extras.xr.fog`.
pub fn parse_fog_value(val: &Value) -> Option<FogConfig> {
    if let Some(s) = val.as_str() {
        return parse_fog_spec(s);
    }
    let obj = val.as_object()?;
    let raw_type =
        obj.get("type").and_then(Value::as_str).unwrap_or("").trim().to_ascii_lowercase();
    if matches!(raw_type.as_str(), "none" | "off" | "false") {
        return None;
    }
    let fog_type = match raw_type.as_str() {
        "linear" => "linear",
        "exp2" => "exp2",
        "" => {
            if obj.contains_key("density") && !obj.contains_key("near") && !obj.contains_key("far")
            {
                "exp2"
            } else {
                "linear"
            }
        }
        _ => return None,
    };
    let auto_col = obj
        .get("color")
        .and_then(Value::as_str)
        .is_some_and(|s| s.trim().eq_ignore_ascii_case("auto"));
    let color =
        obj.get("color").and_then(normalize_fog_hex_val).unwrap_or_else(|| "#dbe8f2".into());
    let auto_match_horizon = auto_col
        || obj
            .get("autoMatchHorizon")
            .or_else(|| obj.get("auto_match_horizon"))
            .and_then(Value::as_bool)
            .unwrap_or(false);
    if fog_type == "exp2" {
        let density = obj
            .get("density")
            .and_then(Value::as_f64)
            .filter(|v| v.is_finite())
            .map(|v| v.clamp(0.0, 10.0) as f32)
            .unwrap_or(0.01);
        Some(FogConfig {
            fog_type: "exp2".into(),
            color,
            near: None,
            far: None,
            density: Some(density),
            auto_match_horizon,
        })
    } else {
        let near_d = obj
            .get("near")
            .and_then(Value::as_f64)
            .filter(|v| v.is_finite())
            .map(|v| v.clamp(0.0, 1e6))
            .unwrap_or(10.0);
        let far_d = obj
            .get("far")
            .and_then(Value::as_f64)
            .filter(|v| v.is_finite())
            .map(|v| v.clamp(0.0, 1e6).max(near_d + 0.01))
            .unwrap_or_else(|| (near_d + 1.0).max(100.0));
        Some(FogConfig {
            fog_type: "linear".into(),
            color,
            near: Some(near_d as f32),
            far: Some(far_d as f32),
            density: None,
            auto_match_horizon,
        })
    }
}

fn parse_fog_spec_override(s: &str) -> Option<FogOverride> {
    let mut parts = s.split_whitespace();
    let kind = parts.next()?.to_ascii_lowercase();
    if kind != "linear" && kind != "exp2" {
        return None;
    }
    let mut color: Option<String> = None;
    let mut auto_match_horizon: Option<bool> = None;
    let mut nums: Vec<f64> = Vec::new();
    for tok in parts {
        let tl = tok.to_ascii_lowercase();
        if tl == "auto" || tl == "auto-horizon" {
            auto_match_horizon = Some(true);
            continue;
        }
        if tok.starts_with('#') || tl.starts_with("0x") {
            if let Some(h) = normalize_fog_hex_str(tok) {
                color = Some(h);
                continue;
            }
        }
        if let Ok(n) = tok.parse::<f64>() {
            if n.is_finite() {
                nums.push(n);
                continue;
            }
        }
        if let Some(h) = normalize_fog_hex_str(tok) {
            color = Some(h);
        }
    }
    if kind == "exp2" {
        let density = nums.first().copied().map(|v| v.clamp(0.0, 10.0) as f32);
        Some(FogOverride {
            fog_type: Some("exp2".into()),
            color,
            near: None,
            far: None,
            density,
            auto_match_horizon,
        })
    } else {
        let near = nums.first().copied().map(|v| v.clamp(0.0, 1e6) as f32);
        let far = nums.get(1).copied().map(|v| v.clamp(0.0, 1e6) as f32);
        Some(FogOverride {
            fog_type: Some("linear".into()),
            color,
            near,
            far,
            density: None,
            auto_match_horizon,
        })
    }
}

/// Parses a `<three-live fog="...">` attribute string (`"linear #dbe8f2 65 240"`,
/// `"exp2 #dbe8f2 0.008"`, `"none"`, or JSON object).
pub fn parse_fog_spec(raw: &str) -> Option<FogConfig> {
    let s = raw.trim();
    if s.is_empty() {
        return None;
    }
    let low = s.to_ascii_lowercase();
    if matches!(low.as_str(), "none" | "off" | "false") {
        return None;
    }
    if s.starts_with('{') && s.ends_with('}') {
        let v: Value = serde_json::from_str(s).ok()?;
        return parse_fog_value(&v);
    }
    let ov = parse_fog_spec_override(s)?;
    resolve_mood_fog(None, Some(&Some(ov)))
}

/// Parses scene-level `extras.xr.fog`.
pub fn parse_fog_from_xr(xr: &Value) -> Option<FogConfig> {
    parse_fog_value(xr.as_object()?.get("fog")?)
}

/// Parses scene-level `extras.xr.sky`.
pub fn parse_sky_from_xr(xr: &Value) -> Option<SkyOptions> {
    let raw = xr.as_object()?.get("sky")?;
    let norm_mode = |s: &str| -> Option<String> {
        let m = s.trim().to_ascii_lowercase();
        if matches!(m.as_str(), "gradient" | "atmospheric" | "twilight") {
            Some(m)
        } else {
            None
        }
    };
    if let Some(s) = raw.as_str() {
        return Some(SkyOptions {
            mode: norm_mode(s)?,
            clouds: None,
            ibl_neutrality: None,
            ibl_ground_lift: None,
        });
    }
    let obj = raw.as_object()?;
    let mode = match obj.get("mode") {
        Some(v) => norm_mode(v.as_str()?)?,
        None => "atmospheric".to_string(),
    };
    let get_c = |keys: &[&str], lo: f64, hi: f64| -> Option<f32> {
        keys.iter()
            .find_map(|k| obj.get(*k))
            .and_then(Value::as_f64)
            .filter(|v| v.is_finite())
            .map(|v| v.clamp(lo, hi) as f32)
    };
    Some(SkyOptions {
        mode,
        clouds: get_c(&["clouds", "skyClouds", "sky_clouds"], 0.0, 1.0),
        ibl_neutrality: get_c(&["iblNeutrality", "ibl_neutrality"], 0.0, 1.0),
        ibl_ground_lift: get_c(&["iblGroundLift", "ibl_ground_lift"], 0.0, 0.5),
    })
}

/// Parses scene-level `extras.xr.solar`.
pub fn parse_solar_from_xr(xr: &Value) -> Option<SolarOptions> {
    let obj = xr.as_object()?.get("solar")?.as_object()?;
    let lat = obj.get("latitude").and_then(Value::as_f64).filter(|v| v.is_finite())?;
    let get_f = |keys: &[&str]| -> Option<f64> {
        keys.iter().find_map(|k| obj.get(*k)).and_then(Value::as_f64).filter(|v| v.is_finite())
    };
    let date = obj.get("date").and_then(|v| {
        if let Some(s) = v.as_str() {
            let t = s.trim();
            if !t.is_empty() {
                Some(t.to_string())
            } else {
                None
            }
        } else {
            v.as_f64()
                .filter(|n| n.is_finite())
                .map(|n| format!("{}", n.round().clamp(1.0, 366.0) as u32))
        }
    });
    let mut base = SolarOptions {
        latitude: lat.clamp(-90.0, 90.0),
        longitude: get_f(&["longitude"]).map(|v| v.clamp(-180.0, 180.0)),
        date,
        time_of_day: None,
        time_of_day_event: obj
            .get("timeOfDayEvent")
            .or_else(|| obj.get("time_of_day_event"))
            .and_then(Value::as_str)
            .and_then(is_solar_event_name)
            .map(str::to_string),
        tz_offset_hours: get_f(&["tzOffsetHours", "tz_offset_hours", "tzOffset"])
            .map(|v| v.clamp(-14.0, 14.0)),
        north_yaw_deg: get_f(&["northYawDeg", "north_yaw_deg", "northYaw"])
            .map(|v| v.rem_euclid(360.0)),
    };
    if let Some(v) = obj.get("timeOfDay").or_else(|| obj.get("time_of_day")) {
        if let Some(n) = v.as_f64().filter(|x| x.is_finite()) {
            base.time_of_day = Some(n.rem_euclid(24.0));
        } else if let Some(s) = v.as_str() {
            if let Some(ev) = is_solar_event_name(s) {
                base.time_of_day_event = Some(ev.to_string());
            }
            base.time_of_day = parse_time_of_day_with_solar(s, Some(&base));
        }
    } else if let Some(ref ev) = base.time_of_day_event {
        base.time_of_day = resolve_solar_event_time(ev, Some(&base));
    }
    Some(base)
}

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

/// Per-mood post-processing bloom override (`mood.bloom`).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct MoodBloomOverride {
    pub enabled: Option<bool>,
    pub strength: Option<f32>,
    pub threshold: Option<f32>,
    pub radius: Option<f32>,
}

/// Partial procedural sky override layered over baseline sky (`mood.sky`).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct SkyOverride {
    pub mode: Option<String>,
    pub clouds: Option<f32>,
    pub ibl_neutrality: Option<f32>,
    pub ibl_ground_lift: Option<f32>,
}

/// Partial distance fog override layered over baseline fog (`mood.fog`).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct FogOverride {
    pub fog_type: Option<String>,
    pub color: Option<String>,
    pub near: Option<f32>,
    pub far: Option<f32>,
    pub density: Option<f32>,
    pub auto_match_horizon: Option<bool>,
}

/// Immutable baseline snapshot for a punctual light prior to mood modulation.
#[derive(Clone, Debug, PartialEq)]
pub struct LightBaseline {
    pub intensity: f32,
    pub color: [f32; 3],
    pub decay: Option<f32>,
}

/// Resolved effective punctual light properties for an active mood.
#[derive(Clone, Debug, PartialEq)]
pub struct ResolvedLightState {
    pub intensity: f32,
    pub color: [f32; 3],
    pub decay: Option<f32>,
}

/// Declarative lighting mood preset overriding physical time-of-day defaults
/// (custom dusk/twilight sky & sun colors, punctual light decay, ground bounce
/// toggle, glass reflection attenuation, lamp/emissive scaling, exposure,
/// per-role light overrides, and layered bloom/sky/fog overrides).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct MoodPreset {
    pub name: Option<String>,
    pub time_of_day: Option<f64>,
    pub time_of_day_event: Option<String>,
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
    /// Optional per-mood `MOZ_lightmap` intensity scale (`0.0..=10.0`, default `1.0`).
    pub lightmap_intensity_scale: Option<f32>,
    /// Per-role punctual light overrides (`roleOverrides` / `role_overrides`, lowercase keys).
    pub role_overrides: BTreeMap<String, MoodLightOverride>,
    /// `None` = inherit baseline; `Some(None)` = explicit `null` disable; `Some(Some(ov))` = merge.
    pub bloom: Option<Option<MoodBloomOverride>>,
    /// Partial procedural sky override merged onto baseline sky.
    pub sky: Option<SkyOverride>,
    /// `None` = inherit baseline; `Some(None)` = explicit `null` suppress; `Some(Some(ov))` = merge.
    pub fog: Option<Option<FogOverride>>,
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
    pub solar_elevation_deg: f64,
    pub solar_azimuth_deg: f64,
    pub sun_direction: [f32; 3],
    pub sun_color_temp_k: f64,
    pub sunset_glow: f32,
    pub fog_horizon_color: [f32; 3],
    pub auto_lamp_factor: f32,
    pub sky_ambient_factor: f32,
    pub lightmap_intensity_scale: f32,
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

#[inline]
fn sky_hash3(ix: i32, iy: i32, iz: i32) -> f64 {
    let mut h = ix
        .wrapping_mul(374_761_393)
        .wrapping_add(iy.wrapping_mul(668_265_263))
        .wrapping_add(iz.wrapping_mul(2_147_483_647));
    h = (h ^ ((h as u32) >> 13) as i32).wrapping_mul(1_274_126_177);
    let u = ((h as u32) ^ ((h as u32) >> 16)) as f64;
    u / 4_294_967_295.0
}

fn sky_noise3(x: f64, y: f64, z: f64) -> f64 {
    let cx = if x.is_finite() { x.floor().clamp(-1e9, 1e9) } else { 0.0 };
    let cy = if y.is_finite() { y.floor().clamp(-1e9, 1e9) } else { 0.0 };
    let cz = if z.is_finite() { z.floor().clamp(-1e9, 1e9) } else { 0.0 };
    let (ix, iy, iz) = (cx as i32, cy as i32, cz as i32);
    let fx = if x.is_finite() { x - cx } else { 0.0 };
    let fy = if y.is_finite() { y - cy } else { 0.0 };
    let fz = if z.is_finite() { z - cz } else { 0.0 };
    let ux = fx * fx * (3.0 - 2.0 * fx);
    let uy = fy * fy * (3.0 - 2.0 * fy);
    let uz = fz * fz * (3.0 - 2.0 * fz);
    let lx = |dy: i32, dz: i32| {
        let a = sky_hash3(ix, iy.wrapping_add(dy), iz.wrapping_add(dz));
        a + (sky_hash3(ix.wrapping_add(1), iy.wrapping_add(dy), iz.wrapping_add(dz)) - a) * ux
    };
    let n0 = lx(0, 0) + (lx(1, 0) - lx(0, 0)) * uy;
    let n1 = lx(0, 1) + (lx(1, 1) - lx(0, 1)) * uy;
    n0 + (n1 - n0) * uz
}

/// Evaluates linear RGB procedural sky dome radiance along `direction` for a given
/// [`DaylightState`] and optional [`SkyOptions`] (`gradient`/`atmospheric`/`twilight` plus
/// seamless 3D fBM clouds). Mirrors `renderEquirectangularSkyRGBA` in `daylight.ts`,
/// `DaylightController.evaluateSkyDomeColor` on iOS, and `DaylightController.evaluateSkyDomeColor`
/// on Android, smoothly tapering `twilight` glow/mid-sky bands to `0` at/below `-12°` elevation.
pub fn evaluate_sky_dome_color(
    direction: [f32; 3],
    state: &DaylightState,
    sky: Option<&SkyOptions>,
) -> [f32; 3] {
    let dx = f64::from(direction[0]);
    let dy = f64::from(direction[1]);
    let dz = f64::from(direction[2]);
    let len = (dx * dx + dy * dy + dz * dz).sqrt();
    let inv = if len > 0.0 { 1.0 / len } else { 1.0 };
    let (nx, ny, nz) = (dx * inv, dy * inv, dz * inv);

    let mode = sky.map(|s| s.mode.as_str()).unwrap_or("gradient");
    let clouds = sky
        .and_then(|s| s.clouds)
        .map(f64::from)
        .filter(|v| v.is_finite())
        .map(clamp01)
        .unwrap_or(0.0);
    let elev = state.elevation_deg;
    let glow = if state.sunset_glow.is_finite() {
        clamp01(f64::from(state.sunset_glow))
    } else {
        smoothstep(-14.0, -1.0, elev) * (1.0 - smoothstep(4.0, 22.0, elev))
    };
    let day_w = smoothstep(-6.0, -1.0, elev);
    let dir_vis = smoothstep(-2.0, 0.5, elev);
    let s_dir = state.sun_direction;
    let s_hlen = (f64::from(s_dir[0]).powi(2) + f64::from(s_dir[2]).powi(2)).sqrt();
    let (hlx, hlz) = if s_hlen > 1e-6 {
        (f64::from(s_dir[0]) / s_hlen, f64::from(s_dir[2]) / s_hlen)
    } else {
        (1.0, 0.0)
    };
    let n_hlen = (nx * nx + nz * nz).sqrt();
    let (cpx, spz) = if n_hlen > 1e-6 { (nx / n_hlen, nz / n_hlen) } else { (1.0, 0.0) };
    let az_align = if n_hlen > 1e-6 { (cpx * hlx + spz * hlz).max(0.0) } else { 0.0 };

    let hc = [
        f64::from(state.sky_horizon_color[0]),
        f64::from(state.sky_horizon_color[1]),
        f64::from(state.sky_horizon_color[2]),
    ];
    let zc = [
        f64::from(state.sky_zenith_color[0]),
        f64::from(state.sky_zenith_color[1]),
        f64::from(state.sky_zenith_color[2]),
    ];
    let gc = [
        f64::from(state.ground_color[0]),
        f64::from(state.ground_color[1]),
        f64::from(state.ground_color[2]),
    ];
    let sc = [
        f64::from(state.sun_color[0]),
        f64::from(state.sun_color[1]),
        f64::from(state.sun_color[2]),
    ];

    if sky.is_none() || (mode == "gradient" && clouds <= 0.0) {
        let ay = if ny < 0.0 { 0.0 } else { ny };
        let mut base = if ny < 0.0 { hc } else { lerp_rgb(hc, zc, clamp01(ny).powf(0.55)) };
        if glow > 1e-4 {
            let gw = (1.0 - ay).powi(4) * glow * (0.15 + 0.85 * az_align.powf(1.5)) * 0.45;
            base = lerp_rgb(base, [0.98, 0.48, 0.24], gw);
        }
        if ny < 0.0 {
            let g = smoothstep(0.0, 0.25, -ny);
            let out = lerp_rgb(base, gc, g);
            return [out[0] as f32, out[1] as f32, out[2] as f32];
        }
        let ld = state.light_direction;
        let sun_dot = nx * f64::from(ld[0]) + ny * f64::from(ld[1]) + nz * f64::from(ld[2]);
        let clamped_dot = sun_dot.max(0.0);
        let halo = clamped_dot.powf(24.0 - 10.0 * day_w) * (0.25 + 0.20 * day_w);
        let disc = smoothstep(0.9992, 0.99985, sun_dot) * (1.2 + 3.3 * day_w);
        let boost = (halo + disc) * dir_vis;
        return [
            (base[0] + sc[0] * boost) as f32,
            (base[1] + sc[1] * boost) as f32,
            (base[2] + sc[2] * boost) as f32,
        ];
    }

    let mix = |a: f64, b: f64, t: f64| a + (b - a) * t;
    let ld = state.light_direction;
    let l_len =
        (f64::from(ld[0]).powi(2) + f64::from(ld[1]).powi(2) + f64::from(ld[2]).powi(2)).sqrt();
    let l_inv = if l_len > 0.0 { 1.0 / l_len } else { 1.0 };
    let (ldx, ldy, ldz) =
        (f64::from(ld[0]) * l_inv, f64::from(ld[1]) * l_inv, f64::from(ld[2]) * l_inv);
    let warm_h = 1.0 - smoothstep(0.0, 32.0, elev.max(0.0));
    let twilight_fade = if elev.is_finite() {
        smoothstep(-12.0, -6.0, elev)
    } else if state.is_night {
        0.0
    } else {
        1.0
    };
    let twi = match mode {
        "twilight" => twilight_fade,
        "atmospheric" => glow * 0.78,
        _ => glow,
    };
    let gg = 0.78 - 0.06 * day_w;

    let gnd = ny < 0.0;
    let ay = if gnd { 0.0 } else { ny };
    let gb = if gnd { smoothstep(0.0, 0.25, -ny) } else { 0.0 };
    let zt = if gnd { 0.0 } else { ay.powf(if mode == "gradient" { 0.55 } else { 0.48 }) };
    let mut r = if gnd { hc[0] } else { mix(hc[0], zc[0], zt) };
    let mut g = if gnd { hc[1] } else { mix(hc[1], zc[1], zt) };
    let mut b = if gnd { hc[2] } else { mix(hc[2], zc[2], zt) };
    let sd = nx * ldx + ny * ldy + nz * ldz;
    let cd = sd.max(0.0);
    let belt = (1.0 - ay).powi(4) * twi;
    if mode != "gradient" {
        let mid = if mode == "twilight" {
            (-((ay - 0.24) / 0.16).powi(2)).exp() * 0.45 * twilight_fade
        } else {
            0.0
        };
        if mid > 0.0 {
            r = mix(r, 0.36, mid);
            g = mix(g, 0.22, mid);
            b = mix(b, 0.48, mid);
        }
        if !gnd && (mode != "twilight" || twilight_fade < 1.0) {
            let haze = (-ny * 3.4).exp()
                * 0.22
                * if mode == "twilight" { 1.0 - twilight_fade } else { 1.0 };
            r = mix(r, hc[0], haze);
            g = mix(g, hc[1], haze);
            b = mix(b, hc[2], haze);
        }
        if belt > 1e-4 {
            let bw = belt * (0.35 + 0.65 * az_align.powf(1.5)) * 0.65;
            r = mix(r, if mode == "twilight" { 0.98 } else { 0.96 }, bw);
            g = mix(g, if mode == "twilight" { 0.44 } else { 0.58 }, bw);
            b = mix(b, if mode == "twilight" { 0.24 } else { 0.32 }, bw);
        }
    } else if belt > 1e-4 {
        let bw = belt * (0.15 + 0.85 * az_align.powf(1.5)) * 0.45;
        r = mix(r, 0.98, bw);
        g = mix(g, 0.48, bw);
        b = mix(b, 0.24, bw);
    }
    if gnd {
        r = mix(r, gc[0], gb);
        g = mix(g, gc[1], gb);
        b = mix(b, gc[2], gb);
    }
    let boost_fade = smoothstep(-0.08, 0.04, ny) * dir_vis;
    if boost_fade > 0.0 {
        let boost = if mode == "gradient" {
            cd.powf(24.0 - 10.0 * day_w) * (0.25 + 0.20 * day_w)
                + smoothstep(0.9992, 0.99985, sd) * (1.2 + 3.3 * day_w)
        } else {
            let dn = (1.0 + gg * gg - 2.0 * gg * sd).max(1e-6);
            ((1.0 - gg * gg) / (dn * dn.sqrt())) * (0.025 + (0.03 + 0.05 * warm_h) * day_w)
                + cd.powf(48.0 - 16.0 * day_w) * (0.18 + 0.20 * day_w)
                + smoothstep(0.9985, 0.9996, sd) * (1.4 + 3.1 * day_w)
        };
        r += sc[0] * boost * boost_fade;
        g += sc[1] * boost * boost_fade;
        b += sc[2] * boost * boost_fade;
    }
    if !gnd && clouds > 0.0 && ny > 0.01 {
        let cf = smoothstep(0.03, 0.25, ny);
        if cf > 0.0 {
            let c_proj = 1.85 / (ny + 0.28);
            let px = nx * c_proj + 4.2;
            let py = ny * 1.4 - 1.7;
            let pz = nz * c_proj + 8.5;
            let fv = 0.57 * sky_noise3(px, py, pz)
                + 0.29 * sky_noise3(px * 2.03 + 11.3, py * 2.03 - 5.7, pz * 2.03 + 3.1)
                + 0.14 * sky_noise3(px * 4.07 - 7.9, py * 4.07 + 13.4, pz * 4.07 - 9.2);
            let lo = 0.74 - clouds * 0.48;
            let mk = smoothstep(lo, lo + 0.26, fv) * cf * (clouds * 1.15).min(1.0);
            if mk > 1e-4 {
                let sv = cd.powi(6) * (0.12 + 0.30 * day_w);
                let lb = 0.16 + 0.70 * day_w;
                r = mix(r, lb * (0.45 * hc[0] + 0.55 * sc[0]) + sc[0] * sv, mk);
                g = mix(g, lb * (0.45 * hc[1] + 0.55 * sc[1]) + sc[1] * sv, mk);
                b = mix(b, lb * (0.45 * hc[2] + 0.55 * sc[2]) + sc[2] * sv, mk);
            }
        }
    }
    [r as f32, g as f32, b as f32]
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
    let role = obj
        .get("lightRole")
        .and_then(Value::as_str)
        .and_then(normalize_lighting_role)
        .or_else(|| {
            obj.get("emissiveRole").and_then(Value::as_str).and_then(normalize_lighting_role)
        })
        .or_else(|| obj.get("role").and_then(Value::as_str).and_then(normalize_lighting_role))?;
    Some(parse_lighting_obj(obj, role, false))
}

/// Continuous C1 Tanner/Planckian correlated color temperature (`1000..=40000 K`)
/// to linear sRGB `[r, g, b]` in `[0, 1]`. Mirrors `daylight.ts::kelvinToLinearRgb`.
pub fn kelvin_to_linear_rgb(kelvin: f64) -> [f64; 3] {
    let k = if kelvin.is_finite() { kelvin.clamp(1000.0, 40000.0) } else { 5750.0 };
    let t = k / 100.0;
    let r_lo = 1.0;
    let g_lo = clamp01((99.4708025861 * t.ln() - 161.1195681661) / 255.0);
    let b_lo = if t <= 19.0 {
        0.0
    } else {
        clamp01((138.5177312231 * (t - 10.0).ln() - 305.0447927307) / 255.0)
            * smoothstep(19.0, 20.5, t)
    };
    let lin = |c: f64| -> f64 {
        let x = clamp01(c);
        if x <= 0.04045 {
            x / 12.92
        } else {
            ((x + 0.055) / 1.055).powf(2.4)
        }
    };
    if t <= 64.0 {
        return [lin(r_lo), lin(g_lo), lin(b_lo)];
    }
    let r_hi = clamp01((329.698727446 * (t - 60.0).powf(-0.1332047592)) / 255.0);
    let g_hi = clamp01((288.1221695283 * (t - 60.0).powf(-0.0755148492)) / 255.0);
    let b_hi = 1.0;
    let w = smoothstep(64.0, 68.0, t);
    [lin(r_lo + (r_hi - r_lo) * w), lin(g_lo + (g_hi - g_lo) * w), lin(b_lo + (b_hi - b_lo) * w)]
}

// Physical solar-elevation knots (strictly ascending deg):
// [elev, zR,zG,zB, hR,hG,hB, gR,gG,gB, sunCCT_K, sunIntensity, ambientIntensity]
const SOLAR_ELEVATION_KNOTS: [[f64; 13]; 11] = [
    [-18.0, 0.02, 0.03, 0.08, 0.04, 0.06, 0.12, 0.03, 0.03, 0.05, 1850.0, 0.00, 0.10],
    [-12.0, 0.04, 0.07, 0.17, 0.09, 0.12, 0.24, 0.05, 0.05, 0.08, 1850.0, 0.00, 0.14],
    [-6.0, 0.09, 0.16, 0.36, 0.34, 0.28, 0.42, 0.08, 0.08, 0.11, 1850.0, 0.00, 0.24],
    [-2.0, 0.16, 0.25, 0.48, 0.78, 0.42, 0.28, 0.12, 0.11, 0.12, 1850.0, 0.00, 0.36],
    [0.0, 0.20, 0.32, 0.56, 0.92, 0.49, 0.28, 0.15, 0.13, 0.13, 1850.0, 0.18, 0.45],
    [3.0, 0.24, 0.41, 0.69, 0.94, 0.60, 0.36, 0.20, 0.18, 0.16, 2800.0, 0.78, 0.58],
    [6.0, 0.27, 0.48, 0.78, 0.91, 0.70, 0.49, 0.24, 0.22, 0.20, 3600.0, 1.38, 0.70],
    [15.0, 0.31, 0.56, 0.89, 0.81, 0.83, 0.88, 0.30, 0.28, 0.26, 4800.0, 2.25, 0.90],
    [35.0, 0.32, 0.58, 0.92, 0.76, 0.86, 0.96, 0.32, 0.30, 0.28, 5650.0, 2.72, 0.99],
    [65.0, 0.30, 0.57, 0.94, 0.74, 0.86, 0.97, 0.33, 0.31, 0.29, 6050.0, 2.80, 1.00],
    [90.0, 0.28, 0.56, 0.95, 0.73, 0.86, 0.98, 0.33, 0.31, 0.29, 6200.0, 2.82, 1.00],
];

/// Evaluates pure, deterministic, C1-continuous physical solar & sky lighting solely from
/// solar elevation (`elevation_deg` clamped to `[-90, 90]`).
/// Mirrors `daylight.ts::evaluateSolarElevationLighting` 1:1.
pub fn evaluate_solar_elevation_lighting(elevation_deg: f64) -> SolarElevationLighting {
    let e = if elevation_deg.is_finite() { elevation_deg.clamp(-90.0, 90.0) } else { 45.0 };
    let last = SOLAR_ELEVATION_KNOTS.len() - 1;
    let mut i = 0usize;
    if e >= SOLAR_ELEVATION_KNOTS[last][0] {
        i = last - 1;
    } else if e > SOLAR_ELEVATION_KNOTS[0][0] {
        while i < last - 1 && e > SOLAR_ELEVATION_KNOTS[i + 1][0] {
            i += 1;
        }
    }
    let a = &SOLAR_ELEVATION_KNOTS[i];
    let b = &SOLAR_ELEVATION_KNOTS[i + 1];
    let u = smoothstep(a[0], b[0], e);
    let mix_k = |k: usize| a[k] + (b[k] - a[k]) * u;
    let sky_zenith = [mix_k(1), mix_k(2), mix_k(3)];
    let sky_horizon = [mix_k(4), mix_k(5), mix_k(6)];
    let ground_color = [mix_k(7), mix_k(8), mix_k(9)];
    let sun_color_temp_k = mix_k(10);
    let sun_color = kelvin_to_linear_rgb(sun_color_temp_k);
    let sun_intensity = if e <= -1.5 {
        0.0
    } else if e < 0.0 {
        0.18 * smoothstep(-1.5, 0.0, e)
    } else {
        mix_k(11)
    };
    let sunset_glow = smoothstep(-14.0, -1.0, e) * (1.0 - smoothstep(4.0, 22.0, e));
    let ambient_intensity = mix_k(12);
    let hemisphere_intensity = 0.9 * ambient_intensity;
    let sky_ambient_factor = 0.06 + 0.94 * smoothstep(-12.0, 20.0, e);
    let auto_lamp_factor = smoothstep(10.0, -4.0, e);
    SolarElevationLighting {
        elevation_deg: e,
        sky_zenith,
        sky_horizon,
        ground_color,
        fog_horizon_color: sky_horizon,
        sun_color_temp_k,
        sun_color,
        sun_intensity,
        sunset_glow,
        ambient_intensity,
        hemisphere_intensity,
        sky_ambient_factor,
        auto_lamp_factor,
    }
}

/// Computes effective decoupled `MOZ_lightmap` intensity for continuous solar scrubbing.
/// Mirrors `daylight.ts::computeEffectiveLightmapIntensity`.
pub fn compute_effective_lightmap_intensity(
    base_intensity: f32,
    role: LightMapRole,
    sky_ambient_factor: f32,
    auto_lamp_factor: f32,
    mode: DaylightLampsMode,
    mood_scale: Option<f32>,
) -> f32 {
    let base =
        if base_intensity.is_finite() && base_intensity > 0.0 { base_intensity } else { 0.0 };
    let ms = mood_scale.filter(|v| v.is_finite() && *v >= 0.0).map(|v| v.min(10.0)).unwrap_or(1.0);
    match role {
        LightMapRole::SkyAmbient => {
            let sf = if sky_ambient_factor.is_finite() {
                sky_ambient_factor.clamp(0.0, 1.0)
            } else {
                1.0
            };
            base * sf * ms
        }
        LightMapRole::Electric => {
            let af =
                if auto_lamp_factor.is_finite() { auto_lamp_factor.clamp(0.0, 1.0) } else { 0.0 };
            let ef = match mode {
                DaylightLampsMode::Off => 0.0,
                DaylightLampsMode::On => 1.0,
                DaylightLampsMode::Auto | DaylightLampsMode::AllPunctual => af,
            };
            base * ef * ms
        }
        LightMapRole::Combined => base * ms,
    }
}

/// Returns prioritized `extras.xr.lightMapMoods` candidate keys for a continuous solar state
/// (`elevation_deg`, `hour`), or `&[]` during full daylight (`> 8°`) so the base `MOZ_lightmap`
/// stays bound. Mirrors `daylight.ts::inferSolarLightMapMoods`.
pub fn infer_solar_lightmap_moods(elevation_deg: f32, hour: f32) -> &'static [&'static str] {
    if !elevation_deg.is_finite() || elevation_deg > 8.0 {
        return &[];
    }
    let am = (if hour.is_finite() { hour.rem_euclid(24.0) } else { 12.0 }) < 12.0;
    if elevation_deg <= -10.0 {
        &["night", "midnight", "dusk", "blue-hour"]
    } else if elevation_deg <= -4.0 {
        if am {
            &["dawn", "blue-hour-morning", "blue-hour", "dusk", "night"]
        } else {
            &["dusk", "blue-hour-evening", "blue-hour", "twilight", "night"]
        }
    } else if elevation_deg <= 1.0 {
        if am {
            &["sunrise", "dawn", "dusk"]
        } else {
            &["sunset", "dusk"]
        }
    } else if am {
        &["golden-hour-morning", "golden-hour", "sunrise"]
    } else {
        &["golden-hour-evening", "golden-hour", "sunset"]
    }
}

/// Applies each material's resolved `lightmap_moods` binding (inferring solar candidates from
/// `state` via [`infer_solar_lightmap_moods`] when `mood` is `None`, empty, or numeric) onto its
/// active `lightmap_texture` / `lightmap_tex_coord` / `lightmap_intensity`.
/// Returns `true` if any material changed.
pub fn apply_lightmap_mood_to_scene(
    scene: &mut SceneGraph,
    mood: Option<&str>,
    state: Option<&DaylightState>,
) -> bool {
    let candidates: &[&str] = match state {
        Some(st) => infer_solar_lightmap_moods(st.elevation_deg as f32, st.hour as f32),
        None => &[],
    };
    let mut changed = false;
    for m in &mut scene.materials {
        if m.lightmap_moods.is_empty() {
            continue;
        }
        if let Some((uri, tc, inten)) = m.resolve_lightmap_with_candidates(mood, candidates) {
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
    changed
}

/// Returns the canonical symbolic solar event key if `raw` names a known solar event.
pub fn is_solar_event_name(raw: &str) -> Option<&'static str> {
    let norm = normalize_mood_key(raw);
    match norm.as_str() {
        "dawn" => Some("dawn"),
        "blue-hour-morning" | "bluehour-morning" => Some("blue-hour-morning"),
        "sunrise" => Some("sunrise"),
        "golden-hour-morning" | "goldenhour-morning" => Some("golden-hour-morning"),
        "morning" => Some("morning"),
        "day" => Some("day"),
        "noon" => Some("noon"),
        "midday" => Some("midday"),
        "afternoon" => Some("afternoon"),
        "golden-hour" | "goldenhour" => Some("golden-hour"),
        "golden-hour-evening" | "goldenhour-evening" => Some("golden-hour-evening"),
        "sunset" => Some("sunset"),
        "blue-hour" | "bluehour" => Some("blue-hour"),
        "blue-hour-evening" | "bluehour-evening" => Some("blue-hour-evening"),
        "dusk" => Some("dusk"),
        "twilight" => Some("twilight"),
        "night" => Some("night"),
        "midnight" => Some("midnight"),
        _ => None,
    }
}

fn fallback_solar_event_hour(canon: &str) -> Option<f64> {
    match canon {
        "dawn" => Some(6.0),
        "blue-hour-morning" => Some(5.75),
        "sunrise" => Some(6.0),
        "golden-hour-morning" => Some(6.5),
        "morning" => Some(9.0),
        "day" | "noon" | "midday" => Some(12.0),
        "afternoon" => Some(16.5),
        "golden-hour" | "golden-hour-evening" => Some(17.5),
        "sunset" => Some(18.0),
        "blue-hour" | "blue-hour-evening" => Some(18.2),
        "dusk" | "twilight" => Some(18.25),
        "night" => Some(22.5),
        "midnight" => Some(0.0),
        _ => None,
    }
}

/// Resolves a symbolic solar event name into a clock hour in `[0, 24)`.
/// Dynamically solves against [`SolarOptions`] when provided (clamping uncrossed polar/white-night
/// targets to solar midnight or solar noon — zero `NaN`).
pub fn resolve_solar_event_time(name: &str, solar: Option<&SolarOptions>) -> Option<f64> {
    let key = is_solar_event_name(name)?;
    let Some(sol) = solar.filter(|s| s.latitude.is_finite()) else {
        return fallback_solar_event_hour(key);
    };
    let ev = solve_solar_events_with_options(sol);
    let pick = |val: Option<f64>, target_deg: f64| -> f64 {
        val.unwrap_or(if ev.min_elevation_deg >= target_deg {
            ev.solar_midnight_hours
        } else {
            ev.solar_noon_hours
        })
    };
    Some(match key {
        "dawn" => pick(ev.dawn, -6.0),
        "blue-hour-morning" => pick(ev.blue_hour_morning, -4.5),
        "sunrise" => pick(ev.sunrise, -0.833),
        "golden-hour-morning" => pick(ev.golden_hour_morning, 6.0),
        "morning" => pick(ev.morning, 15.0),
        "midday" | "noon" | "day" => ev.midday,
        "afternoon" => pick(ev.afternoon, 25.0),
        "golden-hour" | "golden-hour-evening" => pick(ev.golden_hour, 6.0),
        "sunset" => pick(ev.sunset, -0.833),
        "blue-hour" | "blue-hour-evening" => pick(ev.blue_hour, -4.5),
        "dusk" | "twilight" => pick(ev.dusk, -6.0),
        "night" => pick(ev.night, -18.0),
        "midnight" => ev.solar_midnight_hours,
        _ => fallback_solar_event_hour(key)?,
    })
}

/// Parses a solar event name or numeric hour (`0..24`) into normalized hours in `[0, 24)`.
/// Resolves symbolic events dynamically against `solar` when provided.
pub fn parse_time_of_day_with_solar(raw: &str, solar: Option<&SolarOptions>) -> Option<f64> {
    let s = raw.trim().to_ascii_lowercase();
    if s.is_empty() || matches!(s.as_str(), "off" | "none" | "false") {
        return None;
    }
    if let Some(h) = resolve_solar_event_time(&s, solar) {
        return Some(h.rem_euclid(24.0));
    }
    let hour = s.parse::<f64>().ok().filter(|v| v.is_finite())?;
    Some(hour.rem_euclid(24.0))
}

/// Parses a mood preset / solar event name or numeric hour (`0..24`) into normalized hours in
/// `[0, 24)`. Returns `None` for `"off"`.
pub fn parse_time_of_day(raw: &str) -> Option<f64> {
    parse_time_of_day_with_solar(raw, None)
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

fn is_forbidden_key(k: &str) -> bool {
    matches!(k, "__proto__" | "constructor" | "prototype")
}

fn normalize_mood_key(raw: &str) -> String {
    let trimmed_low = raw.trim().to_ascii_lowercase();
    if is_forbidden_key(&trimmed_low) {
        return String::new();
    }
    let mut out = String::new();
    let mut prev_dash = false;
    for ch in trimmed_low.chars() {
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
    let capped: String = out.chars().take(64).collect();
    if is_forbidden_key(&capped) {
        String::new()
    } else {
        capped
    }
}

fn normalize_role_key(raw: &str) -> String {
    let k: String = raw.trim().to_ascii_lowercase().chars().take(64).collect();
    if k.is_empty() || is_forbidden_key(&k) {
        String::new()
    } else {
        k
    }
}

fn non_neg_f32(val: Option<&Value>, hi: f64) -> Option<f32> {
    let v = val?.as_f64()?;
    if !v.is_finite() || v < 0.0 {
        return None;
    }
    Some(v.min(hi) as f32)
}

fn non_null<'a>(obj: &'a serde_json::Map<String, Value>, keys: &[&str]) -> Option<&'a Value> {
    keys.iter().find_map(|k| obj.get(*k).filter(|v| !v.is_null()))
}

/// Parses a single `MoodLightOverride` (rejecting negative/non-finite numbers).
pub fn parse_mood_light_override(val: &Value) -> Option<MoodLightOverride> {
    let obj = val.as_object()?;
    let intensity = non_neg_f32(obj.get("intensity"), 1e6);
    let intensity_scale = non_neg_f32(non_null(obj, &["intensityScale", "intensity_scale"]), 100.0);
    let color = obj.get("color").and_then(parse_mood_color);
    let decay = non_neg_f32(obj.get("decay"), 4.0);
    if intensity.is_none() && intensity_scale.is_none() && color.is_none() && decay.is_none() {
        return None;
    }
    Some(MoodLightOverride { intensity, intensity_scale, color, decay })
}

/// Parses `mood.roleOverrides` / `role_overrides` (capped at 64 lowercase keys).
pub fn parse_role_overrides(val: &Value) -> BTreeMap<String, MoodLightOverride> {
    let mut out = BTreeMap::new();
    let Some(map) = val.as_object() else {
        return out;
    };
    for (k, v) in map {
        if is_forbidden_key(k) {
            continue;
        }
        let key = normalize_role_key(k);
        if key.is_empty() {
            continue;
        }
        if !out.contains_key(&key) && out.len() >= 64 {
            break;
        }
        if let Some(ov) = parse_mood_light_override(v) {
            out.insert(key, ov);
        }
    }
    out
}

/// Parses per-light `userData.xr.moods` (capped at 32 normalized mood keys).
pub fn parse_light_mood_overrides(val: &Value) -> BTreeMap<String, MoodLightOverride> {
    let mut out = BTreeMap::new();
    let Some(map) = val.as_object() else {
        return out;
    };
    for (k, v) in map {
        if is_forbidden_key(k) {
            continue;
        }
        let key = normalize_mood_key(k);
        if key.is_empty() || matches!(key.as_str(), "off" | "none" | "false") {
            continue;
        }
        if !out.contains_key(&key) && out.len() >= 32 {
            break;
        }
        if let Some(ov) = parse_mood_light_override(v) {
            out.insert(key, ov);
        }
    }
    out
}

/// Extracts normalized per-light `moods` overrides from an `extras.xr` object.
pub fn parse_light_mood_overrides_from_xr(xr: &Value) -> BTreeMap<String, MoodLightOverride> {
    xr.as_object().and_then(|o| o.get("moods")).map(parse_light_mood_overrides).unwrap_or_default()
}

/// Extracts a light's role string (preserving custom roles such as `"pendant"` or `"sconce"`).
pub fn parse_light_role_from_xr(xr: &Value) -> Option<String> {
    let obj = xr.as_object()?;
    let lighting_role = obj.get("lighting").and_then(Value::as_object).and_then(|l| l.get("role"));
    for cand in [obj.get("role"), lighting_role, obj.get("lightRole"), obj.get("emissiveRole")] {
        if let Some(s) = cand.and_then(Value::as_str) {
            let k = normalize_role_key(s);
            if !k.is_empty() {
                return Some(k);
            }
        }
    }
    None
}

/// Parses scene-level `extras.xr.bloom` into a normalized [`BloomConfig`].
pub fn parse_bloom_from_xr(xr: &Value) -> Option<BloomConfig> {
    let raw = xr.as_object()?.get("bloom")?;
    let ov = parse_mood_bloom_override(raw)?;
    resolve_mood_bloom(None, Some(&ov))
}

/// Parses `mood.bloom`. Returns `None` if invalid (inherit), `Some(None)` if explicitly
/// disabled (`null` / `false`), or `Some(Some(override))`.
pub fn parse_mood_bloom_override(val: &Value) -> Option<Option<MoodBloomOverride>> {
    if val.is_null() || val.as_bool() == Some(false) {
        return Some(None);
    }
    if val.as_bool() == Some(true) {
        return Some(Some(MoodBloomOverride { enabled: Some(true), ..Default::default() }));
    }
    if let Some(n) = val.as_f64() {
        if !n.is_finite() || n < 0.0 {
            return None;
        }
        let s = n.min(5.0) as f32;
        return Some(Some(MoodBloomOverride {
            enabled: Some(s > 0.0),
            strength: Some(s),
            threshold: None,
            radius: None,
        }));
    }
    let obj = val.as_object()?;
    let enabled = obj.get("enabled").and_then(Value::as_bool);
    let strength = non_neg_f32(non_null(obj, &["strength", "intensity"]), 5.0);
    let threshold = non_neg_f32(obj.get("threshold"), 4.0);
    let radius = non_neg_f32(obj.get("radius"), 2.0);
    if enabled.is_none() && strength.is_none() && threshold.is_none() && radius.is_none() {
        return None;
    }
    Some(Some(MoodBloomOverride { enabled, strength, threshold, radius }))
}

/// Parses partial `mood.sky` override without injecting a default `mode`.
pub fn parse_mood_sky_override(val: &Value) -> Option<SkyOverride> {
    let norm_mode = |s: &str| -> Option<String> {
        let m = s.trim().to_ascii_lowercase();
        if matches!(m.as_str(), "gradient" | "atmospheric" | "twilight") {
            Some(m)
        } else {
            None
        }
    };
    if let Some(s) = val.as_str() {
        return Some(SkyOverride { mode: Some(norm_mode(s)?), ..Default::default() });
    }
    let obj = val.as_object()?;
    let mode = obj.get("mode").and_then(Value::as_str).and_then(norm_mode);
    let clouds = non_neg_f32(non_null(obj, &["clouds", "skyClouds", "sky_clouds"]), 1.0);
    let ibl_neutrality = non_neg_f32(non_null(obj, &["iblNeutrality", "ibl_neutrality"]), 1.0);
    let ibl_ground_lift = non_neg_f32(non_null(obj, &["iblGroundLift", "ibl_ground_lift"]), 0.5);
    if mode.is_none() && clouds.is_none() && ibl_neutrality.is_none() && ibl_ground_lift.is_none() {
        return None;
    }
    Some(SkyOverride { mode, clouds, ibl_neutrality, ibl_ground_lift })
}

fn parse_mood_fog_obj(obj: &serde_json::Map<String, Value>) -> Option<Option<FogOverride>> {
    let fog_type = if let Some(tv) = obj.get("type") {
        let s = tv.as_str()?.trim().to_ascii_lowercase();
        if matches!(s.as_str(), "none" | "off" | "false") {
            return Some(None);
        }
        if matches!(s.as_str(), "linear" | "exp2") {
            Some(s)
        } else {
            return None;
        }
    } else {
        None
    };
    let auto_col = obj
        .get("color")
        .and_then(Value::as_str)
        .is_some_and(|s| s.trim().eq_ignore_ascii_case("auto"));
    let color = if auto_col { None } else { obj.get("color").and_then(normalize_fog_hex_val) };
    let auto_match_horizon = if auto_col {
        Some(true)
    } else {
        non_null(obj, &["autoMatchHorizon", "auto_match_horizon"]).and_then(Value::as_bool)
    };
    let near = non_neg_f32(obj.get("near"), 1e6);
    let far = non_neg_f32(obj.get("far"), 1e6);
    let density = non_neg_f32(obj.get("density"), 10.0);
    if fog_type.is_none()
        && color.is_none()
        && auto_match_horizon.is_none()
        && near.is_none()
        && far.is_none()
        && density.is_none()
    {
        return None;
    }
    Some(Some(FogOverride { fog_type, color, near, far, density, auto_match_horizon }))
}

/// Parses partial `mood.fog`. Returns `None` if invalid (inherit), `Some(None)` if explicitly
/// suppressed (`null`, `false`, `"none"|"off"|"false"`, `{type:"none"}`), or `Some(Some(ov))`.
pub fn parse_mood_fog_override(val: &Value) -> Option<Option<FogOverride>> {
    if val.is_null() || val.as_bool() == Some(false) {
        return Some(None);
    }
    if let Some(obj) = val.as_object() {
        return parse_mood_fog_obj(obj);
    }
    let s = val.as_str()?.trim();
    if s.is_empty() {
        return None;
    }
    let low = s.to_ascii_lowercase();
    if matches!(low.as_str(), "none" | "off" | "false") {
        return Some(None);
    }
    if s.starts_with('{') && s.ends_with('}') {
        let j: Value = serde_json::from_str(s).ok()?;
        return parse_mood_fog_obj(j.as_object()?);
    }
    Some(Some(parse_fog_spec_override(s)?))
}

/// Layers a partial `mood.sky` override onto baseline sky options without mutating `base`.
pub fn resolve_mood_sky(
    base: Option<&SkyOptions>,
    override_opt: Option<&SkyOverride>,
) -> Option<SkyOptions> {
    let Some(ov) = override_opt else {
        return base.cloned();
    };
    Some(SkyOptions {
        mode: ov
            .mode
            .clone()
            .or_else(|| base.map(|b| b.mode.clone()))
            .unwrap_or_else(|| "atmospheric".to_string()),
        clouds: ov.clouds.or_else(|| base.and_then(|b| b.clouds)),
        ibl_neutrality: ov.ibl_neutrality.or_else(|| base.and_then(|b| b.ibl_neutrality)),
        ibl_ground_lift: ov.ibl_ground_lift.or_else(|| base.and_then(|b| b.ibl_ground_lift)),
    })
}

/// Layers a partial `mood.fog` override onto baseline fog without mutating `base`.
/// `override_opt = None` inherits `base`; `Some(None)` suppresses fog (`None`).
pub fn resolve_mood_fog(
    base: Option<&FogConfig>,
    override_opt: Option<&Option<FogOverride>>,
) -> Option<FogConfig> {
    let Some(inner) = override_opt else {
        return base.cloned();
    };
    let ov = inner.as_ref()?;
    let fog_type = if let Some(ref t) = ov.fog_type {
        t.clone()
    } else if ov.density.is_some() && ov.near.is_none() && ov.far.is_none() {
        "exp2".to_string()
    } else if (ov.near.is_some() || ov.far.is_some()) && ov.density.is_none() {
        "linear".to_string()
    } else {
        base.map(|b| b.fog_type.clone()).unwrap_or_else(|| "linear".to_string())
    };
    let color = ov
        .color
        .clone()
        .or_else(|| base.map(|b| b.color.clone()))
        .unwrap_or_else(|| "#dbe8f2".to_string());
    let auto_match_horizon = ov.auto_match_horizon.unwrap_or_else(|| {
        if ov.color.is_some() {
            false
        } else {
            base.is_some_and(|b| b.auto_match_horizon)
        }
    });
    if fog_type == "exp2" {
        let density = ov
            .density
            .or_else(|| base.and_then(|b| b.density))
            .map(f64::from)
            .filter(|v| v.is_finite() && *v >= 0.0)
            .map(|v| v.clamp(0.0, 10.0) as f32)
            .unwrap_or(0.01);
        Some(FogConfig {
            fog_type,
            color,
            near: None,
            far: None,
            density: Some(density),
            auto_match_horizon,
        })
    } else {
        let near_d = ov
            .near
            .or_else(|| base.and_then(|b| b.near))
            .map(f64::from)
            .filter(|v| v.is_finite() && *v >= 0.0)
            .map(|v| v.clamp(0.0, 1e6))
            .unwrap_or(10.0);
        let far_d = ov
            .far
            .or_else(|| base.and_then(|b| b.far))
            .map(f64::from)
            .filter(|v| v.is_finite() && *v >= 0.0)
            .map(|v| v.clamp(0.0, 1e6).max(near_d + 0.01))
            .unwrap_or_else(|| (near_d + 1.0).max(100.0));
        Some(FogConfig {
            fog_type,
            color,
            near: Some(near_d as f32),
            far: Some(far_d as f32),
            density: None,
            auto_match_horizon,
        })
    }
}

/// Resolves effective bloom from baseline and mood bloom override.
/// `override_opt = None` inherits baseline; `Some(None)` or `enabled == Some(false)` returns `None`.
pub fn resolve_mood_bloom(
    base: Option<&BloomConfig>,
    override_opt: Option<&Option<MoodBloomOverride>>,
) -> Option<BloomConfig> {
    let norm_base = base.filter(|b| b.enabled).and_then(|b| {
        let s = f64::from(b.strength);
        if !s.is_finite() || s <= 0.0 {
            return None;
        }
        let thr = f64::from(b.threshold);
        let rad = f64::from(b.radius);
        Some(BloomConfig {
            enabled: true,
            strength: s.min(5.0) as f32,
            threshold: if thr.is_finite() && thr >= 0.0 { thr.min(4.0) as f32 } else { 0.8 },
            radius: if rad.is_finite() && rad >= 0.0 { rad.min(2.0) as f32 } else { 0.5 },
        })
    });
    let Some(inner) = override_opt else {
        return norm_base;
    };
    let ov = inner.as_ref()?;
    if ov.enabled == Some(false) {
        return None;
    }
    let strength = ov
        .strength
        .map(f64::from)
        .filter(|v| v.is_finite() && *v >= 0.0)
        .map(|v| v.min(5.0) as f32)
        .or_else(|| norm_base.as_ref().map(|b| b.strength))
        .unwrap_or(0.35);
    if strength <= 0.0 {
        return None;
    }
    let threshold = ov
        .threshold
        .map(f64::from)
        .filter(|v| v.is_finite() && *v >= 0.0)
        .map(|v| v.min(4.0) as f32)
        .or_else(|| norm_base.as_ref().map(|b| b.threshold))
        .unwrap_or(0.8);
    let radius = ov
        .radius
        .map(f64::from)
        .filter(|v| v.is_finite() && *v >= 0.0)
        .map(|v| v.min(2.0) as f32)
        .or_else(|| norm_base.as_ref().map(|b| b.radius))
        .unwrap_or(0.5);
    Some(BloomConfig { enabled: true, strength, threshold, radius })
}

fn lookup_role_override<'a>(
    map: &'a BTreeMap<String, MoodLightOverride>,
    role: &str,
) -> Option<&'a MoodLightOverride> {
    let key = normalize_role_key(role);
    if key.is_empty() {
        return None;
    }
    if let Some(ov) = map.get(&key) {
        return Some(ov);
    }
    for (k, v) in map {
        if normalize_role_key(k) == key {
            return Some(v);
        }
    }
    let canon = normalize_lighting_role(&key)?;
    if let Some(ov) = map.get(canon) {
        return Some(ov);
    }
    for (k, v) in map {
        if normalize_lighting_role(&normalize_role_key(k)) == Some(canon) {
            return Some(v);
        }
    }
    None
}

fn lookup_mood_light_override<'a>(
    map: &'a BTreeMap<String, MoodLightOverride>,
    mood_key: &str,
) -> Option<&'a MoodLightOverride> {
    if mood_key.is_empty() {
        return None;
    }
    if let Some(ov) = map.get(mood_key) {
        return Some(ov);
    }
    for (k, v) in map {
        if normalize_mood_key(k) == mood_key {
            return Some(v);
        }
    }
    None
}

/// Resolves a single punctual light's effective `{intensity, color, decay}` from its
/// immutable baseline snapshot, mirroring `daylight.ts::resolveEffectiveLightForMood` 1:1.
/// Precedence: `per_light_moods[mood]` > `preset.role_overrides[role]` > global > `baseline`.
/// `intensity` replaces; else `intensity_scale` multiplies `baseline.intensity` directly.
pub fn resolve_light_for_mood(
    baseline: &LightBaseline,
    role: Option<&str>,
    per_light_moods: Option<&BTreeMap<String, MoodLightOverride>>,
    mood_name: Option<&str>,
    preset: Option<&MoodPreset>,
    global_lamp_factor: f32,
    global_decay: Option<f32>,
) -> ResolvedLightState {
    let base_int = if baseline.intensity.is_finite() && baseline.intensity >= 0.0 {
        baseline.intensity
    } else {
        0.0
    };
    let g_factor = if global_lamp_factor.is_finite() && global_lamp_factor >= 0.0 {
        global_lamp_factor
    } else {
        1.0
    };
    let mut intensity = base_int * g_factor;
    let mut color = baseline.color;
    let mut decay = match global_decay {
        Some(d) if d.is_finite() && d >= 0.0 => Some(d.min(4.0)),
        _ => baseline.decay,
    };

    let mut apply_ov = |ov: &MoodLightOverride| {
        if let Some(abs_i) = ov.intensity.filter(|v| v.is_finite() && *v >= 0.0) {
            intensity = abs_i.min(1e6);
        } else if let Some(sc) = ov.intensity_scale.filter(|v| v.is_finite() && *v >= 0.0) {
            intensity = base_int * sc.min(100.0);
        }
        if let Some(c) = ov.color {
            color = c;
        }
        if let Some(d) = ov.decay.filter(|v| v.is_finite() && *v >= 0.0) {
            decay = Some(d.min(4.0));
        }
    };

    if let (Some(p), Some(r)) = (preset, role) {
        if !p.role_overrides.is_empty() {
            if let Some(ov) = lookup_role_override(&p.role_overrides, r) {
                apply_ov(ov);
            }
        }
    }
    if let Some(plm) = per_light_moods {
        let req_key = mood_name.map(normalize_mood_key).unwrap_or_default();
        let preset_key =
            preset.and_then(|p| p.name.as_deref()).map(normalize_mood_key).unwrap_or_default();
        let ov = (!req_key.is_empty())
            .then(|| lookup_mood_light_override(plm, &req_key))
            .flatten()
            .or_else(|| {
                (!preset_key.is_empty() && preset_key != req_key)
                    .then(|| lookup_mood_light_override(plm, &preset_key))
                    .flatten()
            });
        if let Some(ov) = ov {
            apply_ov(ov);
        }
    }

    ResolvedLightState { intensity, color, decay }
}

fn parse_mood_obj(obj: &serde_json::Map<String, Value>, fallback_name: Option<&str>) -> MoodPreset {
    let name = obj
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(64).collect::<String>())
        .or_else(|| fallback_name.map(|s| s.trim().chars().take(64).collect()));

    let explicit_event = non_null(obj, &["timeOfDayEvent", "time_of_day_event"])
        .and_then(Value::as_str)
        .and_then(is_solar_event_name)
        .map(str::to_string);
    let tod_val = obj.get("timeOfDay").or_else(|| obj.get("time_of_day"));
    let (time_of_day, time_of_day_event) = if let Some(v) = tod_val {
        if let Some(n) = v.as_f64().filter(|x| x.is_finite()) {
            (Some(n.rem_euclid(24.0)), explicit_event)
        } else if let Some(s) = v.as_str() {
            (
                parse_time_of_day(s),
                explicit_event.or_else(|| is_solar_event_name(s).map(str::to_string)),
            )
        } else {
            (None, explicit_event)
        }
    } else if let Some(ev) = explicit_event {
        (fallback_solar_event_hour(&ev), Some(ev))
    } else if let Some(ev) = name.as_deref().and_then(is_solar_event_name) {
        (fallback_solar_event_hour(ev), Some(ev.to_string()))
    } else {
        (None, None)
    };

    let get_f64 = |a: &str, b: &str| -> Option<f64> {
        non_null(obj, &[a, b]).and_then(Value::as_f64).filter(|v| v.is_finite())
    };
    let get_f32_clamped = |a: &str, b: &str, lo: f64, hi: f64| -> Option<f32> {
        get_f64(a, b).map(|v| v.clamp(lo, hi) as f32)
    };
    let get_color = |a: &str, b: &str| -> Option<[f32; 3]> {
        non_null(obj, &[a, b]).and_then(parse_mood_color)
    };

    MoodPreset {
        name,
        time_of_day,
        time_of_day_event,
        sun_azimuth: get_f64("sunAzimuth", "sun_azimuth").map(|v| v.rem_euclid(360.0)),
        daylight_lamps: non_null(obj, &["daylightLamps", "daylight_lamps"])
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
        bounce_off: non_null(obj, &["bounceOff", "bounce_off"]).and_then(Value::as_bool),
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
        lightmap_intensity_scale: non_neg_f32(
            non_null(obj, &["lightMapIntensityScale", "light_map_intensity_scale"]),
            10.0,
        ),
        role_overrides: non_null(obj, &["roleOverrides", "role_overrides"])
            .map(parse_role_overrides)
            .unwrap_or_default(),
        bloom: obj.get("bloom").and_then(parse_mood_bloom_override),
        sky: obj.get("sky").and_then(parse_mood_sky_override),
        fog: obj.get("fog").and_then(parse_mood_fog_override),
    }
}

/// Merges `asset.extras.xr.moods` and `scenes[active].extras.xr.moods` under normalized keys so
/// scene entries always override asset entries regardless of case / `BTreeMap` sort order.
pub fn merge_mood_catalog_json(
    asset_moods: Option<&serde_json::Map<String, Value>>,
    scene_moods: Option<&serde_json::Map<String, Value>>,
) -> Option<Value> {
    if asset_moods.is_none() && scene_moods.is_none() {
        return None;
    }
    let mut merged = serde_json::Map::new();
    let mut insert_map = |src: &serde_json::Map<String, Value>| {
        for (k, v) in src {
            if is_forbidden_key(k) {
                continue;
            }
            let key = normalize_mood_key(k);
            if key.is_empty() || matches!(key.as_str(), "off" | "none" | "false") {
                continue;
            }
            let Some(obj) = v.as_object() else {
                continue;
            };
            if !merged.contains_key(&key) && merged.len() >= 32 {
                continue;
            }
            let mut entry = obj.clone();
            let has_name =
                entry.get("name").and_then(Value::as_str).is_some_and(|s| !s.trim().is_empty());
            if !has_name {
                let raw_name: String = k.trim().chars().take(64).collect();
                if !raw_name.is_empty() {
                    entry.insert("name".to_string(), Value::String(raw_name));
                }
            }
            merged.insert(key, Value::Object(entry));
        }
    };
    if let Some(am) = asset_moods {
        insert_map(am);
    }
    if let Some(sm) = scene_moods {
        insert_map(sm);
    }
    Some(Value::Object(merged))
}

/// Parses a scene-authored mood catalog (`asset.extras.xr.moods`, capped at 32 entries).
pub fn parse_mood_catalog(val: &Value) -> HashMap<String, MoodPreset> {
    let mut out = HashMap::new();
    let Some(map) = val.as_object() else {
        return out;
    };
    for (k, v) in map {
        let key = normalize_mood_key(k);
        if key.is_empty() || matches!(key.as_str(), "off" | "none" | "false") {
            continue;
        }
        if !out.contains_key(&key) && out.len() >= 32 {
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
    let time_of_day_event = is_solar_event_name(trimmed).map(str::to_string);
    Some(MoodPreset {
        name: Some(key),
        time_of_day: Some(hour),
        time_of_day_event,
        ..Default::default()
    })
}

/// Minimum directional `sun_intensity` considered active for lighting and shadow casting.
pub const SUN_ACTIVE_EPS: f32 = 1e-4;

/// Returns true when a directional solar/mood light intensity is active (`> SUN_ACTIVE_EPS`).
pub fn is_directional_sun_active(sun_intensity: f32) -> bool {
    sun_intensity.is_finite() && sun_intensity > SUN_ACTIVE_EPS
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
    evaluate_daylight_state_with_solar(raw_hour, raw_azimuth_deg, preset, None)
}

/// Evaluates physical daylight state with optional [`MoodPreset`] and geographic [`SolarOptions`].
pub fn evaluate_daylight_state_with_solar(
    raw_hour: f64,
    raw_azimuth_deg: f64,
    preset: Option<&MoodPreset>,
    solar: Option<&SolarOptions>,
) -> DaylightState {
    let valid_solar = solar.filter(|s| s.latitude.is_finite());
    let effective_hour = preset
        .and_then(|p| p.time_of_day_event.as_deref())
        .and_then(|ev| valid_solar.and_then(|sol| resolve_solar_event_time(ev, Some(sol))))
        .or_else(|| preset.and_then(|p| p.time_of_day))
        .unwrap_or(raw_hour);
    let hour = if effective_hour.is_finite() { effective_hour.rem_euclid(24.0) } else { 12.0 };
    let (sun_azimuth_deg, elevation_deg, sx, sy, sz) = if let Some(sol) = valid_solar {
        let pos = compute_solar_position(sol, hour);
        (pos.azimuth_deg, pos.elevation_deg, pos.unit_dir[0], pos.unit_dir[1], pos.unit_dir[2])
    } else {
        let effective_az = preset.and_then(|p| p.sun_azimuth).unwrap_or(raw_azimuth_deg);
        let az_deg = if effective_az.is_finite() { effective_az.rem_euclid(360.0) } else { 145.0 };
        let el_deg = 75.0 * (((hour - 6.0) / 12.0) * std::f64::consts::PI).sin();
        let el_rad = el_deg.to_radians();
        let az_rad = az_deg.to_radians();
        let cos_el = el_rad.cos();
        (az_deg, el_deg, cos_el * az_rad.sin(), el_rad.sin(), cos_el * az_rad.cos())
    };

    let s_len = (sx * sx + sy * sy + sz * sz).sqrt().max(1e-8);
    let sun_direction = [(sx / s_len) as f32, (sy / s_len) as f32, (sz / s_len) as f32];
    let is_night = elevation_deg < -4.0;
    let light_direction = if sun_direction[1] >= 0.0 {
        sun_direction
    } else {
        // Project onto the horizon preserving true solar azimuth (no 180° flip, no underground
        // light, and no nadir singularity at -90°).
        let hx = f64::from(sun_direction[0]);
        let hz = f64::from(sun_direction[2]);
        let h_len = hx.hypot(hz);
        if h_len > 1e-6 {
            [(hx / h_len) as f32, 0.0, (hz / h_len) as f32]
        } else {
            [0.0, 0.0, 1.0]
        }
    };

    let solar_l = evaluate_solar_elevation_lighting(elevation_deg);
    let night_tint_color = [0.55, 0.68, 0.92];
    let sun_color_64 =
        lerp_rgb(night_tint_color, solar_l.sun_color, smoothstep(-6.0, -1.0, elevation_deg));
    // No synthetic opposite-azimuth moonlight: solar_l.sun_intensity smoothly reaches 0 at <= -1.5°.
    let base_sun_intensity = solar_l.sun_intensity as f32;
    let sky_zenith_64 = solar_l.sky_zenith;
    let sky_horizon_64 = solar_l.sky_horizon;
    let ground_64 = solar_l.ground_color;
    let base_ambient = solar_l.ambient_intensity as f32;

    let bounce_off = preset.and_then(|p| p.bounce_off).unwrap_or(false);
    let sun_color = preset.and_then(|p| p.sun_color).unwrap_or([
        sun_color_64[0] as f32,
        sun_color_64[1] as f32,
        sun_color_64[2] as f32,
    ]);
    let raw_sun_scale = preset.and_then(|p| p.sun_intensity_scale).unwrap_or(1.0);
    let sun_scale = if raw_sun_scale.is_finite() { raw_sun_scale.max(0.0) } else { 0.0 };
    let raw_sun_intensity = preset.and_then(|p| p.sun_intensity).unwrap_or(base_sun_intensity);
    let sun_intensity =
        (if raw_sun_intensity.is_finite() { raw_sun_intensity.max(0.0) } else { 0.0 }) * sun_scale;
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
    let lightmap_intensity_scale = preset.and_then(|p| p.lightmap_intensity_scale).unwrap_or(1.0);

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
        solar_elevation_deg: elevation_deg,
        solar_azimuth_deg: sun_azimuth_deg,
        sun_direction,
        sun_color_temp_k: solar_l.sun_color_temp_k,
        sunset_glow: solar_l.sunset_glow as f32,
        fog_horizon_color: sky_horizon_color,
        auto_lamp_factor: solar_l.auto_lamp_factor as f32,
        sky_ambient_factor: solar_l.sky_ambient_factor as f32,
        lightmap_intensity_scale,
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
    let metal = if metallic.is_finite() { metallic.clamp(0.0, 1.0) } else { 0.0 };
    if let Some(exp) = explicit_env.filter(|v| v.is_finite()) {
        let base = exp.max(0.0);
        let atten = if !transparent && metal > 0.1 { 1.0 } else { glass_atten };
        return Some(if let Some(d) = dl { base * d * atten } else { base });
    }
    let orig = if orig_env.is_finite() { orig_env.max(0.0) } else { 1.0 };
    let cc = if clearcoat.is_finite() { clearcoat.clamp(0.0, 1.0) } else { 0.0 };
    let is_glass = transparent && cc >= 0.5 && roughness.is_finite() && roughness <= 0.15;
    if let Some(d) = dl {
        return if is_glass { Some(orig * (1.0 + 0.35 * cc) * d * glass_atten) } else { None };
    }
    if let Some(de) = dielec_env.filter(|v| v.is_finite()) {
        if is_glass {
            return Some(orig * de.max(1.0 + 0.35 * cc));
        }
        if !transparent && metal > 0.1 {
            return Some(orig * (de + (1.05 - de) * metal.powf(0.65)));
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
    if let Some(t) = trait_opt {
        let half = (t.fade_width * 0.5).max(0.25);
        return smoothstep(t.dusk_threshold + half, t.dusk_threshold - half, elevation_deg) as f32;
    }
    if mode == DaylightLampsMode::AllPunctual {
        return smoothstep(10.0, -4.0, elevation_deg) as f32;
    }
    1.0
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
    let base_hour = preset
        .time_of_day_event
        .as_deref()
        .and_then(|ev| scene.solar.as_ref().and_then(|s| resolve_solar_event_time(ev, Some(s))))
        .or(preset.time_of_day)
        .or_else(|| {
            scene.solar.as_ref().and_then(|s| {
                s.time_of_day_event
                    .as_deref()
                    .and_then(|ev| resolve_solar_event_time(ev, Some(s)))
                    .or(s.time_of_day)
            })
        })
        .unwrap_or(12.0);
    let state = evaluate_daylight_state_with_solar(
        base_hour,
        sun_azimuth_deg,
        Some(&preset),
        scene.solar.as_ref(),
    );
    let effective_mode = preset.daylight_lamps.unwrap_or(mode);
    let mut out = scene.clone();
    out.sky = resolve_mood_sky(scene.sky.as_ref(), preset.sky.as_ref());
    out.fog = resolve_mood_fog(scene.fog.as_ref(), preset.fog.as_ref());
    out.bloom = resolve_mood_bloom(scene.bloom.as_ref(), preset.bloom.as_ref());
    if let Some(ref mut fog) = out.fog {
        if fog.auto_match_horizon {
            fog.color = linear_rgb_to_hex(state.sky_horizon_color);
        }
    }

    // Parse per-node lighting/emissive traits, custom roles, and per-light mood overrides
    let mut node_traits: HashMap<usize, LightingTraitOptions> = HashMap::new();
    let mut node_roles: HashMap<usize, String> = HashMap::new();
    let mut node_light_moods: HashMap<usize, BTreeMap<String, MoodLightOverride>> = HashMap::new();
    let mut name_to_nodes: HashMap<String, Vec<usize>> = HashMap::new();
    for (ni, node) in out.nodes.iter().enumerate() {
        if !node.name.is_empty() {
            name_to_nodes.entry(node.name.clone()).or_default().push(ni);
        }
        if let Some(xr_val) = node.xr_traits.as_ref().or(node.xr_normalized.as_ref()) {
            if let Some(lt) = parse_lighting_from_xr(xr_val) {
                node_traits.insert(ni, lt);
            }
            if let Some(r) = parse_light_role_from_xr(xr_val) {
                node_roles.insert(ni, r);
            }
            let lm = parse_light_mood_overrides_from_xr(xr_val);
            if !lm.is_empty() {
                node_light_moods.insert(ni, lm);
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

    let resolve_role_for_node = |start_ni: usize| -> Option<String> {
        let mut cur = Some(start_ni);
        let mut depth = 0usize;
        while let Some(ni) = cur {
            if depth >= 16 {
                break;
            }
            if let Some(r) = node_roles.get(&ni) {
                return Some(r.clone());
            }
            cur = out.nodes.get(ni).and_then(|n| n.parent);
            depth += 1;
        }
        None
    };

    let resolve_moods_for_node = |start_ni: usize| -> BTreeMap<String, MoodLightOverride> {
        let mut chain = Vec::new();
        let mut cur = Some(start_ni);
        let mut depth = 0usize;
        while let Some(ni) = cur {
            if depth >= 16 {
                break;
            }
            chain.push(ni);
            cur = out.nodes.get(ni).and_then(|n| n.parent);
            depth += 1;
        }
        let mut merged = BTreeMap::new();
        for ni in chain.into_iter().rev() {
            if let Some(m) = node_light_moods.get(&ni) {
                for (k, v) in m {
                    merged.insert(k.clone(), v.clone());
                }
            }
        }
        merged
    };

    let trimmed_mood = mood.trim();
    let raw_requested_mood = if !trimmed_mood.is_empty() && !trimmed_mood.starts_with('{') {
        Some(trimmed_mood)
    } else {
        None
    };
    let active_mood_name = raw_requested_mood.or(preset.name.as_deref());
    let req_mood_key = raw_requested_mood.map(normalize_mood_key).unwrap_or_default();
    let preset_name_key = preset.name.as_deref().map(normalize_mood_key).unwrap_or_default();
    let empty_json_obj = serde_json::Map::new();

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
        let lt = light.node_index.and_then(&resolve_trait_for_node);
        let role = light
            .role
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .or_else(|| light.node_index.and_then(&resolve_role_for_node))
            .or_else(|| lt.map(|t| t.role.clone()));
        let synth_lt = if lt.is_none() {
            role.as_deref()
                .and_then(normalize_lighting_role)
                .map(|r| parse_lighting_obj(&empty_json_obj, r, false))
        } else {
            None
        };
        let eff_lt = lt.or(synth_lt.as_ref());
        let mut merged_moods = light.node_index.map(&resolve_moods_for_node).unwrap_or_default();
        for (k, v) in &light.mood_overrides {
            merged_moods.insert(k.clone(), v.clone());
        }
        let has_explicit_override = role
            .as_deref()
            .is_some_and(|r| lookup_role_override(&preset.role_overrides, r).is_some())
            || lookup_mood_light_override(&merged_moods, &req_mood_key).is_some()
            || lookup_mood_light_override(&merged_moods, &preset_name_key).is_some();
        let norm_role = role.as_deref().map(normalize_role_key);
        let is_sun_or_untagged = norm_role.as_deref().is_none_or(|r| {
            r.is_empty() || r == "sun" || normalize_lighting_role(r) == Some("sun")
        }) && eff_lt.is_none_or(|t| t.role == "sun");
        if light.light_type == "directional" && is_sun_or_untagged && !has_explicit_override {
            light.intensity = 0.0;
            continue;
        }
        let is_sun = norm_role.as_deref() == Some("sun")
            || norm_role.as_deref().and_then(normalize_lighting_role) == Some("sun");
        let is_lamp = !is_sun && (light.light_type != "directional" || eff_lt.is_some());
        let factor = evaluate_lamp_factor(state.elevation_deg, effective_mode, eff_lt);
        let baseline =
            LightBaseline { intensity: light.intensity, color: light.color, decay: light.decay };
        let resolved = resolve_light_for_mood(
            &baseline,
            role.as_deref(),
            if merged_moods.is_empty() { None } else { Some(&merged_moods) },
            active_mood_name,
            Some(&preset),
            if is_lamp { factor * state.lamp_intensity_scale } else { factor },
            if is_lamp { state.light_decay } else { None },
        );
        light.intensity = resolved.intensity;
        light.color = resolved.color;
        light.decay = resolved.decay;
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

    // Inject physical solar directional light only when active (> SUN_ACTIVE_EPS), followed by
    // hemisphere sky fill (unless bounce_off zeroes it). Below the horizon, no directional light
    // is injected unless an explicit MoodPreset.sun_intensity override activates it.
    if is_directional_sun_active(state.sun_intensity) {
        out.lights.push(Light3D {
            light_type: "directional".to_string(),
            color: state.sun_color,
            intensity: state.sun_intensity,
            position: [
                state.light_direction[0] * 20.0,
                state.light_direction[1] * 20.0,
                state.light_direction[2] * 20.0,
            ],
            direction: Some(state.light_direction),
            ..Default::default()
        });
    }
    // Always push the hemisphere light (with intensity 0.0 when bounce_off) so
    // the software renderer uses the explicit daylight hemisphere branch instead
    // of falling back to its default bright studio ambient + camera headlight.
    let ibl_neut = out.sky.as_ref().and_then(|s| s.ibl_neutrality).unwrap_or(0.0) as f64;
    let ibl_gnd_lift = out.sky.as_ref().and_then(|s| s.ibl_ground_lift).unwrap_or(0.0) as f64;
    let hemi_sky = if ibl_neut > 0.0 {
        let nr = neutralize_sky_rgb(
            state.sky_zenith_color[0] as f64,
            state.sky_zenith_color[1] as f64,
            state.sky_zenith_color[2] as f64,
            ibl_neut,
            0.0,
            false,
            0.0,
        );
        [nr[0] as f32, nr[1] as f32, nr[2] as f32]
    } else {
        state.sky_zenith_color
    };
    let hemi_ground = if ibl_neut > 0.0 || ibl_gnd_lift > 0.0 {
        let nr = neutralize_sky_rgb(
            state.ground_color[0] as f64,
            state.ground_color[1] as f64,
            state.ground_color[2] as f64,
            ibl_neut,
            ibl_gnd_lift,
            true,
            1.0,
        );
        [nr[0] as f32, nr[1] as f32, nr[2] as f32]
    } else {
        state.ground_color
    };
    out.lights.push(Light3D {
        light_type: "hemisphere".to_string(),
        color: hemi_sky,
        ground_color: Some(hemi_ground),
        intensity: state.hemisphere_intensity,
        position: [0.0, 10.0, 0.0],
        ..Default::default()
    });
    out.exposure = state.exposure;

    // Attenuate clearcoat glass / explicit envMapIntensity materials via glass_env_attenuation
    // and modulate decoupled `MOZ_lightmap` roles (`sky-ambient` / `electric` / `combined`).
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
        if mat.lightmap_texture.is_some() || !mat.lightmap_moods.is_empty() {
            mat.lightmap_intensity = compute_effective_lightmap_intensity(
                mat.lightmap_intensity,
                mat.lightmap_role,
                state.sky_ambient_factor,
                state.auto_lamp_factor,
                effective_mode,
                Some(state.lightmap_intensity_scale),
            );
            for entry in mat.lightmap_moods.values_mut() {
                entry.intensity = compute_effective_lightmap_intensity(
                    entry.intensity,
                    mat.lightmap_role,
                    state.sky_ambient_factor,
                    state.auto_lamp_factor,
                    effective_mode,
                    Some(state.lightmap_intensity_scale),
                );
            }
        }
        if let Some(ref mut el) = mat.lightmap_electric {
            el.intensity = compute_effective_lightmap_intensity(
                el.intensity,
                LightMapRole::Electric,
                state.sky_ambient_factor,
                state.auto_lamp_factor,
                effective_mode,
                Some(state.lightmap_intensity_scale),
            );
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scene::{CameraConfig, Material3D, Mesh3D, SceneNode};

    #[test]
    fn test_day_of_year_from_iso() {
        assert_eq!(day_of_year_from_iso(None), 172);
        assert_eq!(day_of_year_from_iso(Some("2026-01-01")), 1);
        assert_eq!(day_of_year_from_iso(Some("2026-06-21")), 172);
        assert_eq!(day_of_year_from_iso(Some("2026-12-21")), 355);
        assert_eq!(day_of_year_from_iso(Some("2024-03-01")), 61); // leap year
        assert_eq!(day_of_year_from_iso(Some("2026-03-01")), 60);
        assert_eq!(day_of_year_from_iso(Some("200")), 200);
        assert_eq!(day_of_year_from_iso(Some("invalid")), 172);
    }

    #[test]
    fn test_compute_solar_position_golden_values() {
        // 1. San Francisco summer solstice noon PDT (tz = -7)
        let sf = SolarOptions {
            latitude: 37.7749,
            longitude: Some(-122.4194),
            date: Some("2026-06-21".into()),
            time_of_day: Some(12.0),
            time_of_day_event: None,
            tz_offset_hours: Some(-7.0),
            north_yaw_deg: Some(0.0),
        };
        let p1 = compute_solar_position(&sf, 12.0);
        assert_eq!(p1.day_of_year, 172);
        assert!((p1.elevation_deg - 69.130188).abs() < 1e-4, "elev={}", p1.elevation_deg);
        assert!((p1.azimuth_deg - 128.266373).abs() < 1e-4, "az={}", p1.azimuth_deg);
        assert!((p1.declination_deg - 23.452046).abs() < 1e-4);
        assert!((p1.eq_time_minutes - (-1.328237)).abs() < 1e-4);

        // 2. San Francisco summer solstice 19:30 & 20:00 PDT (WNW)
        let p2 = compute_solar_position(&sf, 19.5);
        assert!((p2.elevation_deg - 10.602515).abs() < 1e-4, "elev={}", p2.elevation_deg);
        assert!((p2.azimuth_deg - 291.544214).abs() < 1e-4, "az={}", p2.azimuth_deg);
        assert!((p2.unit_dir[0] - (-0.914255)).abs() < 1e-4);
        assert!((p2.unit_dir[1] - 0.183994).abs() < 1e-4);
        assert!((p2.unit_dir[2] - (-0.360950)).abs() < 1e-4);

        let p2b = compute_solar_position(&sf, 20.0);
        assert!((p2b.elevation_deg - 5.174933).abs() < 1e-4);
        assert!((p2b.azimuth_deg - 295.811867).abs() < 1e-4);

        // 3. Sydney southern summer solstice noon AEST (tz = +10) -> North (-Z)
        let syd = SolarOptions {
            latitude: -33.8688,
            longitude: Some(151.2093),
            date: Some("2026-12-21".into()),
            time_of_day: Some(12.0),
            time_of_day_event: None,
            tz_offset_hours: Some(10.0),
            north_yaw_deg: Some(0.0),
        };
        let p3 = compute_solar_position(&syd, 12.0);
        assert_eq!(p3.day_of_year, 355);
        assert!((p3.elevation_deg - 79.439167).abs() < 1e-4, "elev={}", p3.elevation_deg);
        assert!((p3.azimuth_deg - 351.195438).abs() < 1e-4, "az={}", p3.azimuth_deg);
        assert!(p3.unit_dir[2] < 0.0, "Sydney noon sun should be to the North (-Z)");

        // 4. Default tz = lon / 15 (local solar time) & north_yaw = 90° rotation
        let sf_yaw = SolarOptions { north_yaw_deg: Some(90.0), ..sf };
        let p4 = compute_solar_position(&sf_yaw, 19.5);
        assert!((p4.unit_dir[0] - 0.360950).abs() < 1e-4);
        assert!((p4.unit_dir[2] - (-0.914255)).abs() < 1e-4);
    }

    #[test]
    fn test_neutralize_sky_rgb_and_ground_lift() {
        let (r, g, b): (f64, f64, f64) = (0.32, 0.58, 0.92);
        let orig_diff = (r - b).abs();
        let out = neutralize_sky_rgb(r, g, b, 0.8, 0.0, false, 0.0);
        let new_diff = (out[0] - out[2]).abs();
        let reduction = 1.0 - new_diff / orig_diff;
        assert!((reduction - 0.8).abs() < 1e-6, "expected 80% reduction, got {reduction}");

        let lifted = neutralize_sky_rgb(0.10, 0.10, 0.12, 0.5, 0.4, true, 1.0);
        assert!(lifted[0] > 0.25 && lifted[1] > 0.25 && lifted[2] > 0.25);

        let g_keep = neutralize_sky_rgb(0.33, 0.31, 0.29, 0.85, 0.0, true, 1.0);
        assert!((g_keep[0] - 0.33).abs() < 1e-6);
        assert!((g_keep[1] - 0.31).abs() < 1e-6);
        assert!((g_keep[2] - 0.29).abs() < 1e-6);

        let g_lift = neutralize_sky_rgb(0.33, 0.31, 0.29, 0.85, 0.35, true, 1.0);
        assert!(g_lift[1] > 0.31);
        assert!((g_lift[0] / g_lift[2] - 0.33 / 0.29).abs() < 1e-6);

        let g_mid = neutralize_sky_rgb(0.32, 0.58, 0.92, 0.8, 0.0, true, 0.5);
        let mid_red = 1.0 - (g_mid[0] - g_mid[2]).abs() / (0.32_f64 - 0.92).abs();
        assert!((mid_red - 0.4).abs() < 1e-6);

        let g_black = neutralize_sky_rgb(0.0, 0.0, 0.0, 0.8, 0.4, true, 1.0);
        assert!((g_black[0] - 0.22).abs() < 1e-6);
    }

    #[test]
    fn test_parse_fog_spec_and_factor() {
        assert!(parse_fog_spec("none").is_none());
        assert!(parse_fog_spec("off").is_none());
        assert!(parse_fog_spec("").is_none());

        let lin = parse_fog_spec("linear #DBE8F2 65 240 auto").expect("linear fog");
        assert_eq!(lin.fog_type, "linear");
        assert_eq!(lin.color, "#dbe8f2");
        assert_eq!(lin.near, Some(65.0));
        assert_eq!(lin.far, Some(240.0));
        assert!(lin.auto_match_horizon);
        assert!((fog_factor(&lin, 65.0) - 0.0).abs() < 1e-5);
        assert!((fog_factor(&lin, 152.5) - 0.5).abs() < 1e-5);
        assert!((fog_factor(&lin, 240.0) - 1.0).abs() < 1e-5);

        let exp = parse_fog_spec("exp2 #abc 0.008").expect("exp2 fog");
        assert_eq!(exp.fog_type, "exp2");
        assert_eq!(exp.color, "#aabbcc");
        assert!((exp.density.unwrap() - 0.008).abs() < 1e-6);
        assert!(fog_factor(&exp, 100.0) > 0.4 && fog_factor(&exp, 100.0) < 0.6);

        let js = parse_fog_spec(r##"{"type":"linear","color":"#dbe8f2","near":10,"far":50}"##)
            .expect("json fog");
        assert_eq!(js.near, Some(10.0));
        assert_eq!(js.far, Some(50.0));
    }

    #[test]
    fn test_glb_read_scene_xr_fog_sky_solar() {
        let json = r##"{
            "asset": {"version": "2.0"},
            "scene": 0,
            "scenes": [{
                "extras": {
                    "xr": {
                        "fog": {"type": "linear", "color": "#dbe8f2", "near": 20, "far": 120, "autoMatchHorizon": true},
                        "sky": {"mode": "atmospheric", "clouds": 0.4, "iblNeutrality": 0.8, "iblGroundLift": 0.25},
                        "solar": {"latitude": 37.7749, "longitude": -122.4194, "date": "2026-06-21", "timeOfDay": 19.5, "tzOffsetHours": -7, "northYawDeg": 15}
                    }
                }
            }]
        }"##;
        let mut jb = json.as_bytes().to_vec();
        while jb.len() % 4 != 0 {
            jb.push(b' ');
        }
        let total = 12 + 8 + jb.len();
        let mut glb = Vec::with_capacity(total);
        glb.extend_from_slice(&0x46546C67u32.to_le_bytes());
        glb.extend_from_slice(&2u32.to_le_bytes());
        glb.extend_from_slice(&(total as u32).to_le_bytes());
        glb.extend_from_slice(&(jb.len() as u32).to_le_bytes());
        glb.extend_from_slice(&0x4E4F534Au32.to_le_bytes());
        glb.extend_from_slice(&jb);

        let sg = crate::glb::read_glb(&glb).expect("read_glb");
        let fog = sg.fog.expect("fog parsed");
        assert_eq!(fog.fog_type, "linear");
        assert_eq!(fog.color, "#dbe8f2");
        assert_eq!(fog.near, Some(20.0));
        assert_eq!(fog.far, Some(120.0));
        assert!(fog.auto_match_horizon);
        let sky = sg.sky.expect("sky parsed");
        assert_eq!(sky.mode, "atmospheric");
        assert!((sky.clouds.unwrap() - 0.4).abs() < 1e-5);
        assert!((sky.ibl_neutrality.unwrap() - 0.8).abs() < 1e-5);
        assert!((sky.ibl_ground_lift.unwrap() - 0.25).abs() < 1e-5);
        let solar = sg.solar.expect("solar parsed");
        assert!((solar.latitude - 37.7749).abs() < 1e-5);
        assert_eq!(solar.date.as_deref(), Some("2026-06-21"));
        assert!((solar.north_yaw_deg.unwrap() - 15.0).abs() < 1e-5);
    }

    #[test]
    fn test_render_applies_distance_fog() {
        let mut scene = SceneGraph::default();
        scene.materials.push(Material3D {
            name: "Dark".into(),
            base_color: [0.02, 0.02, 0.02, 1.0],
            roughness: 1.0,
            metallic: 0.0,
            ..Default::default()
        });
        scene.meshes.push(Mesh3D {
            name: "Wall".into(),
            positions: vec![
                [-10.0, -10.0, 0.0],
                [10.0, -10.0, 0.0],
                [10.0, 10.0, 0.0],
                [-10.0, 10.0, 0.0],
            ],
            normals: vec![[0.0, 0.0, 1.0]; 4],
            uvs: vec![[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]],
            uvs1: Vec::new(),
            colors: Vec::new(),
            indices: vec![0, 1, 2, 0, 2, 3],
            material_index: Some(0),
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
        });
        scene.nodes.push(SceneNode {
            name: "Wall".into(),
            mesh: Some(0),
            visible: true,
            scale: [1.0, 1.0, 1.0],
            rotation: [0.0, 0.0, 0.0, 1.0],
            ..Default::default()
        });
        scene.camera =
            Some(CameraConfig { fov: 45.0, position: [0.0, 0.0, 10.0], target: [0.0, 0.0, 0.0] });
        let opts = crate::render::RenderOptions {
            width: 64,
            height: 64,
            view: crate::render::RenderViewMode::Camera,
            show_grid: false,
            show_annotations: false,
            ..Default::default()
        };
        let (_, _, clear_px) = crate::render::render_scene_rgba(&scene, &opts);
        scene.fog = parse_fog_spec("linear #ff8040 1 5");
        let (_, _, fog_px) = crate::render::render_scene_rgba(&scene, &opts);
        let mid = (32 * 64 + 32) * 4;
        assert!(fog_px[mid] >= 250 && fog_px[mid + 1] >= 120 && fog_px[mid + 1] <= 136);
        assert!(fog_px[mid] > clear_px[mid] + 100);
    }

    #[test]
    fn test_spatial_lint_tl311_solar_mismatch() {
        let mut scene = SceneGraph::default();
        let solar = SolarOptions {
            latitude: 37.7749,
            longitude: Some(-122.4194),
            date: Some("2026-06-21".into()),
            time_of_day: Some(19.5),
            time_of_day_event: None,
            tz_offset_hours: Some(-7.0),
            north_yaw_deg: Some(0.0),
        };
        let pos = compute_solar_position(&solar, 19.5);
        scene.solar = Some(solar);
        // Contradicting sun pointing opposite direction -> emits TL311
        scene.lights.push(Light3D {
            light_type: "directional".into(),
            color: [1.0, 1.0, 1.0],
            intensity: 2.0,
            position: [20.0, 5.0, 10.0],
            direction: Some([
                -pos.unit_dir[0] as f32,
                pos.unit_dir[1] as f32,
                -pos.unit_dir[2] as f32,
            ]),
            ..Default::default()
        });
        let rep =
            crate::spatial_lint::build_validation_report("test", 0.0, Some(&scene), Vec::new());
        assert!(rep.diagnostics.iter().any(|d| d.code == "TL311"), "expected TL311 mismatch");

        // Aligned sun -> zero TL311
        scene.lights[0].direction =
            Some([pos.unit_dir[0] as f32, pos.unit_dir[1] as f32, pos.unit_dir[2] as f32]);
        let rep_ok =
            crate::spatial_lint::build_validation_report("test", 0.0, Some(&scene), Vec::new());
        assert!(
            !rep_ok.diagnostics.iter().any(|d| d.code == "TL311"),
            "expected no TL311 when aligned"
        );

        // Nighttime (elevation < -4 deg) -> elevated moonlight must NOT emit TL311
        scene.solar.as_mut().unwrap().time_of_day = Some(23.0);
        scene.lights[0].direction = Some([0.0, 1.0, 0.0]);
        let rep_night =
            crate::spatial_lint::build_validation_report("test", 0.0, Some(&scene), Vec::new());
        assert!(
            !rep_night.diagnostics.iter().any(|d| d.code == "TL311"),
            "expected no TL311 at night (elevation < -4 deg)"
        );
    }

    #[test]
    fn test_fog_factor_large_near_and_strict_doy_ascii_digits() {
        // P1-10: near >= 262_144 where f32 ulp > 0.01 must never produce NaN or panic.
        let huge = FogConfig {
            fog_type: "linear".into(),
            color: "#ffffff".into(),
            near: Some(300_000.0),
            far: Some(300_000.0),
            density: None,
            auto_match_horizon: false,
        };
        let f0 = fog_factor(&huge, 300_000.0);
        let f1 = fog_factor(&huge, 300_001.0);
        assert!(f0.is_finite() && (0.0..=1.0).contains(&f0));
        assert!(f1.is_finite() && (f1 - 1.0).abs() < 1e-6);

        let nan_fog = FogConfig {
            fog_type: "linear".into(),
            color: "#ffffff".into(),
            near: Some(f32::NAN),
            far: Some(f32::INFINITY),
            density: None,
            auto_match_horizon: false,
        };
        assert!(fog_factor(&nan_fog, 55.0).is_finite());

        let parsed_hi = parse_fog_spec("linear #fff 1000000 1000000").unwrap();
        assert!(fog_factor(&parsed_hi, 1_000_000.0).is_finite());
        let parsed_json_hi = parse_fog_value(
            &serde_json::json!({"type": "linear", "near": 1_000_000.0, "far": 1_000_000.0}),
        )
        .unwrap();
        assert!(fog_factor(&parsed_json_hi, 1_000_000.0).is_finite());

        // P2: strict ASCII digit check rejects signed ISO date segments
        assert_eq!(day_of_year_from_iso(Some("+202-06-21")), 172);
        assert_eq!(day_of_year_from_iso(Some("2026-+6-21")), 172);
        assert_eq!(day_of_year_from_iso(Some("2026-06-+1")), 172);
        assert_eq!(day_of_year_from_iso(Some("2026-01-15")), 15);
    }

    #[test]
    fn test_p7b_richer_moods_golden_parity_and_zero_drift() {
        let catalog_json = serde_json::json!({
            "day": { "timeOfDay": 12.0 },
            "dusk": {
                "time_of_day": 18.4,
                "lamp_intensity_scale": 0.0,
                "light_decay": 1.6,
                "role_overrides": {
                    "  Pendant ": { "intensity_scale": 2.0, "color": "#ffd0a0", "decay": 1.4 },
                    "Sconce": { "intensity": 1.75, "intensity_scale": 9.0, "decay": 1.2 },
                    "interior-lamp": { "intensityScale": 0.5 },
                    "__proto__": { "intensity": 99.0 }
                },
                "bloom": { "strength": 0.9, "threshold": 0.6 },
                "sky": { "mode": "twilight", "clouds": 0.6, "ibl_neutrality": 0.4, "ibl_ground_lift": 0.15 },
                "fog": { "color": "#222038", "far": 1800.0 }
            },
            "clean": { "timeOfDay": 14.0, "bloom": null, "fog": null },
            "fog_none": { "timeOfDay": 14.0, "bloom": false, "fog": { "type": "none" } },
            "__proto__": { "timeOfDay": 1.0 }
        });
        let cat = parse_mood_catalog(&catalog_json);
        assert!(!cat.contains_key("__proto__"));
        let day = parse_mood_preset("day", Some(&cat)).unwrap();
        let dusk = parse_mood_preset("DUSK", Some(&cat)).unwrap();
        let clean = parse_mood_preset("clean", Some(&cat)).unwrap();
        let fog_none = parse_mood_preset("fog-none", Some(&cat)).unwrap();

        assert!(!dusk.role_overrides.contains_key("__proto__"));
        assert!(day.fog.is_none() && day.bloom.is_none(), "omitted => None (inherit)");
        assert_eq!(clean.fog, Some(None), "fog: null => Some(None) suppress");
        assert_eq!(clean.bloom, Some(None), "bloom: null => Some(None) disable");
        assert_eq!(fog_none.fog, Some(None));
        assert_eq!(fog_none.bloom, Some(None));

        let base = LightBaseline { intensity: 1.5, color: [0.8, 0.85, 0.9], decay: Some(2.0) };
        let per_light = parse_light_mood_overrides(&serde_json::json!({
            "DAY": { "intensity": 0.0 },
            "Dusk": { "intensity": 2.4, "color": "#ffca8a", "decay": 1.3 },
            "constructor": { "intensity": 5.0 }
        }));
        assert!(!per_light.contains_key("constructor"));
        let warm_role = parse_mood_color(&serde_json::json!("#ffd0a0")).unwrap();
        let warm_light = parse_mood_color(&serde_json::json!("#ffca8a")).unwrap();

        // Global fallback
        let r_glob = resolve_light_for_mood(
            &base,
            Some("other"),
            None,
            Some("dusk"),
            Some(&dusk),
            0.0,
            Some(1.6),
        );
        assert_eq!(r_glob.intensity, 0.0);
        assert_eq!(r_glob.color, [0.8, 0.85, 0.9]);
        assert_eq!(r_glob.decay, Some(1.6));

        // roleOverrides.intensityScale multiplies baseline directly even when global_lamp_factor == 0
        let r_role = resolve_light_for_mood(
            &base,
            Some("PENDANT"),
            None,
            Some("dusk"),
            Some(&dusk),
            0.0,
            Some(1.6),
        );
        assert!((r_role.intensity - 3.0).abs() < 1e-5);
        assert!((r_role.color[0] - warm_role[0]).abs() < 1e-5);
        assert!((r_role.decay.unwrap() - 1.4).abs() < 1e-5);

        // intensity beats intensityScale
        let r_abs = resolve_light_for_mood(
            &base,
            Some("sconce"),
            None,
            Some("dusk"),
            Some(&dusk),
            0.5,
            Some(1.6),
        );
        assert!((r_abs.intensity - 1.75).abs() < 1e-5);
        assert!((r_abs.decay.unwrap() - 1.2).abs() < 1e-5);

        // Shorthand role alias 'interior' -> 'interior-lamp'
        let r_alias = resolve_light_for_mood(
            &base,
            Some("interior"),
            None,
            Some("dusk"),
            Some(&dusk),
            1.0,
            None,
        );
        assert!((r_alias.intensity - 0.75).abs() < 1e-5);

        // Per-light overrides win over roleOverrides & global
        let r_per = resolve_light_for_mood(
            &base,
            Some("pendant"),
            Some(&per_light),
            Some("dusk"),
            Some(&dusk),
            0.0,
            Some(1.6),
        );
        assert!((r_per.intensity - 2.4).abs() < 1e-5);
        assert!((r_per.color[0] - warm_light[0]).abs() < 1e-5);
        assert!((r_per.decay.unwrap() - 1.3).abs() < 1e-5);

        // Explicit intensity: 0 honored & un-overridden fields stay bit-exact baseline
        let r_zero = resolve_light_for_mood(
            &base,
            Some("pendant"),
            Some(&per_light),
            Some("day"),
            Some(&day),
            1.0,
            None,
        );
        assert_eq!(r_zero.intensity, 0.0);
        assert_eq!(r_zero.color, [0.8, 0.85, 0.9]);
        assert_eq!(r_zero.decay, Some(2.0));

        // Partial sky / fog / bloom merge + suppression + negative rejection
        let base_sky = SkyOptions {
            mode: "atmospheric".into(),
            clouds: Some(0.1),
            ibl_neutrality: Some(0.8),
            ibl_ground_lift: Some(0.05),
        };
        let p_sky = parse_mood_sky_override(&serde_json::json!({ "clouds": 0.65 })).unwrap();
        let m_sky = resolve_mood_sky(Some(&base_sky), Some(&p_sky)).unwrap();
        assert_eq!(m_sky.mode, "atmospheric");
        assert!((m_sky.clouds.unwrap() - 0.65).abs() < 1e-5);
        assert!((m_sky.ibl_neutrality.unwrap() - 0.8).abs() < 1e-5);

        let base_fog = FogConfig {
            fog_type: "linear".into(),
            color: "#dbe8f2".into(),
            near: Some(25.0),
            far: Some(200.0),
            density: None,
            auto_match_horizon: true,
        };
        let m_fog = resolve_mood_fog(Some(&base_fog), dusk.fog.as_ref()).unwrap();
        assert_eq!(m_fog.color, "#222038");
        assert_eq!(m_fog.near, Some(25.0));
        assert_eq!(m_fog.far, Some(1800.0));
        assert!(!m_fog.auto_match_horizon);
        assert!(resolve_mood_fog(Some(&base_fog), clean.fog.as_ref()).is_none());
        assert_eq!(resolve_mood_fog(Some(&base_fog), day.fog.as_ref()), Some(base_fog.clone()));

        let base_bloom = BloomConfig { enabled: true, strength: 0.4, threshold: 0.85, radius: 0.4 };
        let m_bloom = resolve_mood_bloom(Some(&base_bloom), dusk.bloom.as_ref()).unwrap();
        assert!((m_bloom.strength - 0.9).abs() < 1e-5);
        assert!((m_bloom.threshold - 0.6).abs() < 1e-5);
        assert!((m_bloom.radius - 0.4).abs() < 1e-5);
        assert!(resolve_mood_bloom(Some(&base_bloom), clean.bloom.as_ref()).is_none());
        assert_eq!(
            resolve_mood_bloom(Some(&base_bloom), day.bloom.as_ref()),
            Some(base_bloom.clone())
        );

        assert!(parse_mood_light_override(
            &serde_json::json!({ "intensity": -1.0, "decay": -0.5, "color": "not-hex" })
        )
        .is_none());

        // Zero-drift apply_daylight_to_scene: day -> dusk -> day never mutates baseline SceneGraph
        let mut scene = SceneGraph {
            moods: Some(catalog_json),
            sky: Some(base_sky.clone()),
            fog: Some(base_fog.clone()),
            bloom: Some(base_bloom.clone()),
            ..Default::default()
        };
        scene.lights.push(Light3D {
            light_type: "point".into(),
            color: [0.8, 0.85, 0.9],
            intensity: 1.5,
            decay: Some(2.0),
            role: Some("pendant".into()),
            mood_overrides: per_light,
            ..Default::default()
        });
        let (s_dusk, _) =
            apply_daylight_to_scene(&scene, "dusk", 145.0, DaylightLampsMode::Auto).unwrap();
        assert!((s_dusk.lights[0].intensity - 2.4).abs() < 1e-5);
        assert_eq!(s_dusk.fog.as_ref().unwrap().far, Some(1800.0));
        assert_eq!(s_dusk.sky.as_ref().unwrap().mode, "twilight");
        assert!((s_dusk.bloom.as_ref().unwrap().strength - 0.9).abs() < 1e-5);

        let (s_clean, _) =
            apply_daylight_to_scene(&scene, "clean", 145.0, DaylightLampsMode::Auto).unwrap();
        assert!(s_clean.fog.is_none());
        assert!(s_clean.bloom.is_none());

        let (s_day, _) =
            apply_daylight_to_scene(&scene, "day", 145.0, DaylightLampsMode::Auto).unwrap();
        assert_eq!(s_day.lights[0].intensity, 0.0);
        assert_eq!(s_day.lights[0].color, [0.8, 0.85, 0.9]);
        assert_eq!(s_day.lights[0].decay, Some(2.0));
        assert_eq!(s_day.sky, Some(base_sky));
        assert_eq!(s_day.bloom, Some(base_bloom));
        // Original baseline untouched
        assert_eq!(scene.lights[0].intensity, 1.5);
        assert_eq!(scene.lights[0].color, [0.8, 0.85, 0.9]);
        assert_eq!(scene.fog, Some(base_fog));
    }

    #[test]
    fn test_p7b_audit_regressions() {
        // P1-1: normalized asset + scene mood merge (scene "Dusk" overrides asset "dusk" even at 32 entries)
        let mut asset_map = serde_json::Map::new();
        asset_map.insert("dusk".into(), serde_json::json!({ "timeOfDay": 18.0, "exposure": 1.0 }));
        for i in 0..31 {
            asset_map.insert(format!("m{i:02}"), serde_json::json!({ "timeOfDay": 12.0 }));
        }
        let mut scene_map = serde_json::Map::new();
        scene_map.insert("Dusk".into(), serde_json::json!({ "timeOfDay": 19.5, "exposure": 0.7 }));
        let merged = merge_mood_catalog_json(Some(&asset_map), Some(&scene_map)).unwrap();
        let cat = parse_mood_catalog(&merged);
        assert_eq!(cat.len(), 32);
        assert_eq!(cat["dusk"].time_of_day, Some(19.5));
        assert!((cat["dusk"].exposure.unwrap() - 0.7).abs() < 1e-5);
        assert_eq!(cat["dusk"].name.as_deref(), Some("Dusk"));

        // P1-2: per-light xr.moods matches catalog key AND custom display name (catalog key wins)
        let named_cat = serde_json::json!({
            "dusk": { "name": "Warm Evening", "timeOfDay": 18.4, "lampIntensityScale": 0.0 }
        });
        let mut s_named = SceneGraph { moods: Some(named_cat), ..Default::default() };
        s_named.lights.push(Light3D {
            light_type: "point".into(),
            intensity: 1.0,
            mood_overrides: parse_light_mood_overrides(&serde_json::json!({
                "dusk": { "intensity": 2.2 },
                "warm-evening": { "intensity": 4.4 }
            })),
            ..Default::default()
        });
        s_named.lights.push(Light3D {
            light_type: "point".into(),
            intensity: 1.0,
            mood_overrides: parse_light_mood_overrides(&serde_json::json!({
                "warm-evening": { "intensity": 3.3 }
            })),
            ..Default::default()
        });
        let (r_named, _) =
            apply_daylight_to_scene(&s_named, "dusk", 145.0, DaylightLampsMode::Auto).unwrap();
        assert!((r_named.lights[0].intensity - 2.2).abs() < 1e-5);
        assert!((r_named.lights[1].intensity - 3.3).abs() < 1e-5);

        // P1-5: xr.role === "sun" skips lampIntensityScale & lightDecay; canonical xr.role parses as trait
        assert_eq!(
            parse_lighting_from_xr(&serde_json::json!({ "role": "interior" })).unwrap().role,
            "interior-lamp"
        );
        let mut s_sun = SceneGraph {
            moods: Some(serde_json::json!({
                "dusk": { "timeOfDay": 18.4, "lampIntensityScale": 0.0, "lightDecay": 1.1 }
            })),
            ..Default::default()
        };
        s_sun.lights.push(Light3D {
            light_type: "point".into(),
            intensity: 2.0,
            decay: Some(2.0),
            role: Some("sun".into()),
            ..Default::default()
        });
        let (r_sun, _) =
            apply_daylight_to_scene(&s_sun, "dusk", 145.0, DaylightLampsMode::Auto).unwrap();
        assert_eq!(r_sun.lights[0].decay, Some(2.0));

        // P2: disabled baseline bloom does not leak strength into partial override
        let disabled_base =
            BloomConfig { enabled: false, strength: 2.5, threshold: 0.2, radius: 1.5 };
        let partial_ov =
            Some(Some(MoodBloomOverride { enabled: Some(true), ..Default::default() }));
        let rb = resolve_mood_bloom(Some(&disabled_base), partial_ov.as_ref()).unwrap();
        assert!((rb.strength - 0.35).abs() < 1e-5);
        assert!((rb.threshold - 0.8).abs() < 1e-5);
        assert!((rb.radius - 0.5).abs() < 1e-5);

        // P2: exact normalized key beats alias in unnormalized roleOverrides map
        let mut unnorm = BTreeMap::new();
        unnorm.insert(
            "interior-lamp".into(),
            MoodLightOverride { intensity: Some(1.0), ..Default::default() },
        );
        unnorm.insert(
            " Interior ".into(),
            MoodLightOverride { intensity: Some(5.0), ..Default::default() },
        );
        assert_eq!(lookup_role_override(&unnorm, "interior").unwrap().intensity, Some(5.0));

        // P2: JSON null on camelCase falls back to snake_case; fog { type: null, far: 100 } rejected
        let ov_null = parse_mood_light_override(
            &serde_json::json!({ "intensityScale": null, "intensity_scale": 2.5 }),
        )
        .unwrap();
        assert!((ov_null.intensity_scale.unwrap() - 2.5).abs() < 1e-5);
        let sky_null = parse_mood_sky_override(
            &serde_json::json!({ "iblNeutrality": null, "ibl_neutrality": 0.6 }),
        )
        .unwrap();
        assert!((sky_null.ibl_neutrality.unwrap() - 0.6).abs() < 1e-5);
        assert!(
            parse_mood_fog_override(&serde_json::json!({ "type": null, "far": 100.0 })).is_none()
        );

        // P1-1 / P1-7 / P2 glb::read_glb: OOB scene -> 0, scene bloom:null suppresses asset bloom,
        // scene "Dusk" beats asset "dusk", malformed decay/role doesn't drop light
        let gltf = serde_json::json!({
            "asset": {
                "version": "2.0",
                "extras": {
                    "xr": {
                        "bloom": { "strength": 0.8 },
                        "moods": { "dusk": { "timeOfDay": 18.0 } }
                    },
                    "lights": [{
                        "type": "point",
                        "color": [1.0, 1.0, 1.0],
                        "intensity": 1.25,
                        "decay": "bad-decay",
                        "role": 123
                    }]
                }
            },
            "scene": 99,
            "scenes": [{
                "extras": {
                    "xr": {
                        "bloom": null,
                        "moods": { "Dusk": { "timeOfDay": 19.25 } }
                    }
                }
            }]
        });
        let mut jb = serde_json::to_vec(&gltf).unwrap();
        while jb.len() % 4 != 0 {
            jb.push(b' ');
        }
        let mut glb = Vec::with_capacity(20 + jb.len());
        glb.extend_from_slice(b"glTF");
        glb.extend_from_slice(&2u32.to_le_bytes());
        glb.extend_from_slice(&((20 + jb.len()) as u32).to_le_bytes());
        glb.extend_from_slice(&(jb.len() as u32).to_le_bytes());
        glb.extend_from_slice(&0x4E4F534Au32.to_le_bytes());
        glb.extend_from_slice(&jb);
        let parsed = crate::glb::read_glb(&glb).unwrap();
        assert_eq!(parsed.lights.len(), 1);
        assert!(parsed.lights[0].decay.is_none());
        assert!(parsed.lights[0].role.is_none());
        assert!(parsed.bloom.is_none());
        let parsed_cat = parse_mood_catalog(parsed.moods.as_ref().unwrap());
        assert_eq!(parsed_cat["dusk"].time_of_day, Some(19.25));
    }

    #[test]
    fn f3_solar_curves_events_and_lightmap_roles() {
        // Golden Planckian CCT curve
        let k1850 = kelvin_to_linear_rgb(1850.0);
        assert!(
            (k1850[0] - 1.0).abs() < 1e-4
                && (k1850[1] - 0.219944).abs() < 1e-4
                && k1850[2].abs() < 1e-4
        );
        let k5750 = kelvin_to_linear_rgb(5750.0);
        assert!((k5750[1] - 0.887214).abs() < 1e-4 && (k5750[2] - 0.789235).abs() < 1e-4);
        let k10000 = kelvin_to_linear_rgb(10000.0);
        assert!(
            (k10000[0] - 0.588681).abs() < 1e-4
                && (k10000[1] - 0.701615).abs() < 1e-4
                && (k10000[2] - 1.0).abs() < 1e-4
        );

        // Elevation curve golden points
        let e0 = evaluate_solar_elevation_lighting(0.0);
        assert!((e0.sun_intensity - 0.18).abs() < 1e-4);
        assert!((e0.sunset_glow - 1.0).abs() < 1e-4);
        assert!((e0.auto_lamp_factor - 0.801749).abs() < 1e-4);
        assert!((e0.sky_ambient_factor - 0.357422).abs() < 1e-4);
        let e3 = evaluate_solar_elevation_lighting(3.0);
        assert!((e3.sun_color_temp_k - 2800.0).abs() < 1e-3);
        assert!((e3.auto_lamp_factor - 0.5).abs() < 1e-4);
        let e45 = evaluate_solar_elevation_lighting(45.0);
        assert!((e45.sun_color_temp_k - 5753.703704).abs() < 1e-3);
        assert!((e45.sun_intensity - 2.740741).abs() < 1e-4);

        // Solar event solver + polar regimes
        let sf_jun = solve_solar_events(37.7749, Some("2026-06-21"), 0.0);
        let sf_dec = solve_solar_events(37.7749, Some("2026-12-21"), 0.0);
        assert_eq!(sf_jun.polar_state, PolarState::Normal);
        assert!((sf_jun.sunset.unwrap() - 19.414717).abs() < 1e-4);
        assert!((sf_dec.sunset.unwrap() - 16.738614).abs() < 1e-4);
        assert!(sf_jun.sunset.unwrap() - sf_dec.sunset.unwrap() > 2.5);

        let tr_jun = solve_solar_events(71.0, Some("2026-06-21"), 0.0);
        assert_eq!(tr_jun.polar_state, PolarState::PolarDay);
        assert!(tr_jun.sunset.is_none());
        let tr_dec = solve_solar_events(71.0, Some("2026-12-21"), 0.0);
        assert_eq!(tr_dec.polar_state, PolarState::PolarNight);
        assert!(tr_dec.sunrise.is_none());
        let oslo = solve_solar_events(60.0, Some("2026-06-21"), 0.0);
        assert!(oslo.night.is_none());
        let oslo_opts =
            SolarOptions { latitude: 60.0, date: Some("2026-06-21".into()), ..Default::default() };
        let resolved_night = resolve_solar_event_time("night", Some(&oslo_opts)).unwrap();
        assert!((resolved_night - oslo.solar_midnight_hours).abs() < 1e-4);

        // Decoupled lightmap modulation
        assert!(
            (compute_effective_lightmap_intensity(
                1.2,
                LightMapRole::SkyAmbient,
                0.5,
                0.8,
                DaylightLampsMode::Auto,
                None
            ) - 0.6)
                .abs()
                < 1e-5
        );
        assert!(
            (compute_effective_lightmap_intensity(
                1.2,
                LightMapRole::Electric,
                0.5,
                0.8,
                DaylightLampsMode::Auto,
                None
            ) - 0.96)
                .abs()
                < 1e-5
        );
        assert!(
            (compute_effective_lightmap_intensity(
                1.2,
                LightMapRole::Electric,
                0.5,
                0.8,
                DaylightLampsMode::Off,
                None
            ) - 0.0)
                .abs()
                < 1e-5
        );
        assert!(
            (compute_effective_lightmap_intensity(
                1.2,
                LightMapRole::Electric,
                0.5,
                0.8,
                DaylightLampsMode::On,
                None
            ) - 1.2)
                .abs()
                < 1e-5
        );
        assert!(
            (compute_effective_lightmap_intensity(
                1.2,
                LightMapRole::Combined,
                0.06,
                1.0,
                DaylightLampsMode::Auto,
                Some(0.5)
            ) - 0.6)
                .abs()
                < 1e-5
        );

        assert!(infer_solar_lightmap_moods(f32::NAN, 23.0).is_empty());
        assert!(infer_solar_lightmap_moods(8.01, 18.0).is_empty());
        assert_eq!(
            infer_solar_lightmap_moods(8.0, 7.0),
            &["golden-hour-morning", "golden-hour", "sunrise"]
        );
        assert_eq!(
            infer_solar_lightmap_moods(8.0, 17.0),
            &["golden-hour-evening", "golden-hour", "sunset"]
        );
        assert_eq!(infer_solar_lightmap_moods(1.0, 25.0), &["sunrise", "dawn", "dusk"]);
        assert_eq!(infer_solar_lightmap_moods(1.0, -1.0), &["sunset", "dusk"]);
        assert_eq!(
            infer_solar_lightmap_moods(-4.0, 6.0),
            &["dawn", "blue-hour-morning", "blue-hour", "dusk", "night"]
        );
        assert_eq!(
            infer_solar_lightmap_moods(-4.0, 18.0),
            &["dusk", "blue-hour-evening", "blue-hour", "twilight", "night"]
        );
        assert_eq!(
            infer_solar_lightmap_moods(-10.0, 23.0),
            &["night", "midnight", "dusk", "blue-hour"]
        );

        // apply_lightmap_mood_to_scene & render_scene_rgba_filtered wire solar inference for numeric/empty moods.
        let mut lm_scene = crate::scene::SceneGraph::default();
        let mut lm_moods = std::collections::BTreeMap::new();
        lm_moods.insert(
            "dusk".to_string(),
            crate::scene::LightMapMood3D {
                texture: "data:image/png;base64,DUSK".into(),
                tex_coord: 1,
                intensity: 3.76,
            },
        );
        lm_moods.insert(
            "night".to_string(),
            crate::scene::LightMapMood3D {
                texture: "data:image/png;base64,NIGHT".into(),
                tex_coord: 1,
                intensity: 3.57,
            },
        );
        lm_scene.materials.push(crate::scene::Material3D {
            name: "Stucco".into(),
            lightmap_texture: Some("data:image/png;base64,DAY".into()),
            lightmap_tex_coord: 1,
            lightmap_intensity: 3.88,
            lightmap_role: LightMapRole::Combined,
            lightmap_moods: lm_moods,
            ..Default::default()
        });
        let (mut s23, st23) =
            apply_daylight_to_scene(&lm_scene, "23", 145.0, DaylightLampsMode::Auto).unwrap();
        assert!(apply_lightmap_mood_to_scene(&mut s23, Some("23"), Some(&st23)));
        assert_eq!(
            s23.materials[0].lightmap_texture.as_deref(),
            Some("data:image/png;base64,NIGHT")
        );
        assert!((s23.materials[0].lightmap_intensity - 3.57).abs() < 1e-4);

        let mut s_none = lm_scene.clone();
        assert!(apply_lightmap_mood_to_scene(&mut s_none, None, Some(&st23)));
        assert_eq!(
            s_none.materials[0].lightmap_texture.as_deref(),
            Some("data:image/png;base64,NIGHT")
        );

        let mut s_off = lm_scene.clone();
        assert!(!apply_lightmap_mood_to_scene(&mut s_off, Some("off"), Some(&st23)));
        assert_eq!(
            s_off.materials[0].lightmap_texture.as_deref(),
            Some("data:image/png;base64,DAY")
        );

        let mut s_unlisted = lm_scene.clone();
        assert!(!apply_lightmap_mood_to_scene(&mut s_unlisted, Some("unlisted"), Some(&st23)));
        assert_eq!(
            s_unlisted.materials[0].lightmap_texture.as_deref(),
            Some("data:image/png;base64,DAY")
        );

        let (mut s12, st12) =
            apply_daylight_to_scene(&lm_scene, "12", 145.0, DaylightLampsMode::Auto).unwrap();
        assert!(!apply_lightmap_mood_to_scene(&mut s12, Some("12"), Some(&st12)));
        assert_eq!(s12.materials[0].lightmap_texture.as_deref(), Some("data:image/png;base64,DAY"));

        // Dual additive lightmap_electric is modulated independently with LightMapRole::Electric.
        let mut scene = crate::scene::SceneGraph::default();
        scene.materials.push(crate::scene::Material3D {
            name: "DualWall".into(),
            lightmap_texture: Some("data:image/png;base64,iVBOR".into()),
            lightmap_intensity: 1.0,
            lightmap_role: LightMapRole::SkyAmbient,
            lightmap_electric: Some(crate::scene::LightMapMood3D {
                texture: "data:image/png;base64,iVBOR".into(),
                tex_coord: 1,
                intensity: 1.5,
            }),
            ..Default::default()
        });
        scene.materials.push(crate::scene::Material3D {
            name: "ElecOnly".into(),
            lightmap_electric: Some(crate::scene::LightMapMood3D {
                texture: "data:image/png;base64,iVBOR".into(),
                tex_coord: 1,
                intensity: 2.0,
            }),
            ..Default::default()
        });
        let (at_noon, _) =
            apply_daylight_to_scene(&scene, "noon", 145.0, DaylightLampsMode::Auto).unwrap();
        let (at_night, _) =
            apply_daylight_to_scene(&scene, "night", 145.0, DaylightLampsMode::Auto).unwrap();
        let (at_night_off, _) =
            apply_daylight_to_scene(&scene, "night", 145.0, DaylightLampsMode::Off).unwrap();
        assert!(at_noon.materials[0].lightmap_intensity > 0.7);
        assert!(at_noon.materials[0].lightmap_electric.as_ref().unwrap().intensity < 0.05);
        assert!(at_night.materials[0].lightmap_intensity < 0.15);
        assert!(
            (at_night.materials[0].lightmap_electric.as_ref().unwrap().intensity - 1.5).abs()
                < 0.05
        );
        assert!(
            (at_night.materials[1].lightmap_electric.as_ref().unwrap().intensity - 2.0).abs()
                < 0.05
        );
        assert!(
            (at_night_off.materials[0].lightmap_electric.as_ref().unwrap().intensity).abs() < 1e-5
        );
    }

    #[test]
    fn solar_longitude_and_tz_offset_parity() {
        let oak_pdt = SolarOptions {
            latitude: 37.8044,
            longitude: Some(-122.2711),
            date: Some("2026-06-21".into()),
            tz_offset_hours: Some(-7.0),
            ..Default::default()
        };
        let oak_pst = SolarOptions { tz_offset_hours: Some(-8.0), ..oak_pdt.clone() };
        let oak_lmst = SolarOptions { tz_offset_hours: None, ..oak_pdt.clone() };
        let pdt = solve_solar_events_with_options(&oak_pdt);
        let pst = solve_solar_events_with_options(&oak_pst);
        let lmst = solve_solar_events_with_options(&oak_lmst);
        assert!((pdt.solar_noon_hours - 13.173723).abs() < 1e-4);
        assert!((pst.solar_noon_hours - 12.173570).abs() < 1e-4);
        assert!(((pdt.solar_noon_hours - pst.solar_noon_hours) - 1.0).abs() < 1e-3);
        assert!((pdt.sunset.unwrap() - 20.567810).abs() < 1e-4);
        assert!((pst.sunset.unwrap() - 19.567644).abs() < 1e-4);
        assert!(lmst.solar_noon_hours > 11.9 && lmst.solar_noon_hours < 12.2);

        // Zero longitude/tz (Prime Meridian / UTC) and clamping (-180..180, -14..14).
        let utc0 = solve_solar_events_with_options(&SolarOptions {
            latitude: 37.8044,
            longitude: Some(0.0),
            date: Some("2026-06-21".into()),
            tz_offset_hours: Some(0.0),
            ..Default::default()
        });
        assert!((utc0.solar_noon_hours - lmst.solar_noon_hours).abs() < 1e-4);
        for (raw_lon, raw_tz, exp_lon, exp_tz) in
            [(-250.0, -20.0, -180.0, -14.0), (250.0, 20.0, 180.0, 14.0)]
        {
            let clamped = compute_solar_position(
                &SolarOptions {
                    latitude: 37.8044,
                    longitude: Some(raw_lon),
                    date: Some("2026-06-21".into()),
                    tz_offset_hours: Some(raw_tz),
                    ..Default::default()
                },
                12.0,
            );
            let edge = compute_solar_position(
                &SolarOptions {
                    latitude: 37.8044,
                    longitude: Some(exp_lon),
                    date: Some("2026-06-21".into()),
                    tz_offset_hours: Some(exp_tz),
                    ..Default::default()
                },
                12.0,
            );
            assert!((clamped.elevation_deg - edge.elevation_deg).abs() < 1e-6);
            assert!((clamped.azimuth_deg - edge.azimuth_deg).abs() < 1e-6);
        }
    }

    #[test]
    fn twilight_sky_fades_below_minus_12_and_stays_vivid_at_dusk() {
        let twi_sky = SkyOptions {
            mode: "twilight".into(),
            clouds: Some(0.0),
            ibl_neutrality: None,
            ibl_ground_lift: None,
        };
        let atm_sky = SkyOptions {
            mode: "atmospheric".into(),
            clouds: Some(0.0),
            ibl_neutrality: None,
            ibl_ground_lift: None,
        };
        // Midnight (timeOfDay = 0 -> solar elevation well below -12°): twilight matches dark night sky.
        let midnight = evaluate_daylight_state(0.0, 145.0);
        assert!(
            midnight.elevation_deg <= -12.0,
            "expected midnight elev <= -12, got {}",
            midnight.elevation_deg
        );
        let dir_horizon = [midnight.sun_direction[0], 0.05, midnight.sun_direction[2]];
        let dir_mid = [midnight.sun_direction[0], 0.24, midnight.sun_direction[2]];
        let mid_twi_h = evaluate_sky_dome_color(dir_horizon, &midnight, Some(&twi_sky));
        let mid_atm_h = evaluate_sky_dome_color(dir_horizon, &midnight, Some(&atm_sky));
        let mid_twi_m = evaluate_sky_dome_color(dir_mid, &midnight, Some(&twi_sky));
        let mid_atm_m = evaluate_sky_dome_color(dir_mid, &midnight, Some(&atm_sky));
        for c in 0..3 {
            assert!(
                (mid_twi_h[c] - mid_atm_h[c]).abs() < 1e-5,
                "midnight twilight horizon must equal atmospheric night sky: twi={mid_twi_h:?} atm={mid_atm_h:?}"
            );
            assert!(
                (mid_twi_m[c] - mid_atm_m[c]).abs() < 1e-5,
                "midnight twilight mid-sky must equal atmospheric night sky: twi={mid_twi_m:?} atm={mid_atm_m:?}"
            );
        }
        assert!(
            mid_twi_h[0] < 0.12 && mid_twi_m[0] < 0.12,
            "midnight sky must stay dark: {mid_twi_h:?} {mid_twi_m:?}"
        );

        // Real dusk (18.25h -> civil twilight around -4.25°): vivid warm orange sunset horizon belt remains intact.
        let real_dusk = evaluate_daylight_state(18.25, 145.0);
        assert!(
            real_dusk.elevation_deg > -6.0 && real_dusk.elevation_deg < 0.0,
            "expected real dusk elev in (-6, 0), got {}",
            real_dusk.elevation_deg
        );
        let real_dusk_dir = [real_dusk.sun_direction[0], 0.05, real_dusk.sun_direction[2]];
        let real_dusk_h = evaluate_sky_dome_color(real_dusk_dir, &real_dusk, Some(&twi_sky));
        assert!(
            real_dusk_h[0] > 0.5 && real_dusk_h[0] - real_dusk_h[2] > 0.25,
            "real dusk twilight must retain warm sunset horizon belt: {real_dusk_h:?}"
        );

        // Synthetic elevation sweep (-4° civil twilight vs -9° nautical twilight vs midnight):
        // isolates twilightFade = smoothstep(-12, -6, elev) with identical base palette.
        let mut dusk = midnight.clone();
        dusk.elevation_deg = -4.0;
        dusk.solar_elevation_deg = -4.0;
        dusk.is_night = false;
        let dusk_h = evaluate_sky_dome_color(dir_horizon, &dusk, Some(&twi_sky));
        assert!(
            dusk_h[0] > 0.35
                && dusk_h[0] - dusk_h[2] > 0.10
                && dusk_h[0] > mid_twi_h[0] + 0.25,
            "dusk (-4°) twilight must retain warm sunset horizon belt: {dusk_h:?} vs mid={mid_twi_h:?}"
        );

        let mut naut = midnight.clone();
        naut.elevation_deg = -9.0;
        naut.solar_elevation_deg = -9.0;
        let naut_h = evaluate_sky_dome_color(dir_horizon, &naut, Some(&twi_sky));
        assert!(
            naut_h[0] > mid_twi_h[0] + 0.08 && naut_h[0] < dusk_h[0] - 0.08,
            "nautical (-9°) twilight should taper smoothly between midnight and dusk: mid={mid_twi_h:?} naut={naut_h:?} dusk={dusk_h:?}"
        );
    }

    #[test]
    fn fog_string_override_inherits_scene_density_and_color() {
        let scene_fog = FogConfig {
            fog_type: "exp2".into(),
            color: "#1a2b3c".into(),
            near: None,
            far: None,
            density: Some(0.0025),
            auto_match_horizon: true,
        };
        let ov_mode_only = parse_mood_fog_override(&serde_json::json!("exp2")).unwrap();
        let merged = resolve_mood_fog(Some(&scene_fog), Some(&ov_mode_only)).unwrap();
        assert_eq!(merged.fog_type, "exp2");
        assert_eq!(merged.color, "#1a2b3c");
        assert!((merged.density.unwrap() - 0.0025).abs() < 1e-6);
        assert!(merged.auto_match_horizon);

        let ov_density = parse_mood_fog_override(&serde_json::json!("exp2 0.008")).unwrap();
        let merged_d = resolve_mood_fog(Some(&scene_fog), Some(&ov_density)).unwrap();
        assert!((merged_d.density.unwrap() - 0.008).abs() < 1e-6);
        assert_eq!(merged_d.color, "#1a2b3c");
        assert!(merged_d.auto_match_horizon);

        let ov_off = parse_mood_fog_override(&serde_json::json!("off")).unwrap();
        assert!(resolve_mood_fog(Some(&scene_fog), Some(&ov_off)).is_none());

        let ov_json = parse_mood_fog_override(&serde_json::json!("{\"type\":\"exp2\"}")).unwrap();
        let merged_j = resolve_mood_fog(Some(&scene_fog), Some(&ov_json)).unwrap();
        assert!((merged_j.density.unwrap() - 0.0025).abs() < 1e-6);
    }

    #[test]
    fn clear_sky_midday_contrast_band_parity() {
        let luma = |c: [f32; 3]| -> f32 { 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2] };
        let noon = evaluate_daylight_state(12.0, 145.0);
        let sky_l = luma(noon.sky_zenith_color);
        let sun_l = luma(noon.sun_color);
        let hi = noon.hemisphere_intensity;
        // Mirrors render.rs calibrated single-hemisphere ambient fill + Lambertian direct sun
        let amb_up = sky_l * 0.42 * hi + 0.05 * hi * 0.7;
        let sun_up = (0.96 / std::f32::consts::PI)
            * noon.sun_intensity
            * sun_l
            * noon.light_direction[1].max(0.0);
        let ground_ratio = (amb_up + sun_up) / amb_up;
        assert!(
            ground_ratio >= 3.0 && ground_ratio <= 6.5,
            "midday ground lit/shaded ratio should stay in outdoor >=3.0:1 band, got {ground_ratio:.2}:1"
        );

        let aft = evaluate_daylight_state(16.0, 145.0);
        let aft_sky_l = luma(aft.sky_zenith_color);
        let aft_gnd_l = luma(aft.ground_color);
        let aft_sun_l = luma(aft.sun_color);
        let aft_hi = aft.hemisphere_intensity;
        let amb_wall =
            0.5 * (aft_sky_l * 0.42 * aft_hi + aft_gnd_l * 0.30 * aft_hi) + 0.05 * aft_hi * 0.7;
        let horiz_cos = (aft.light_direction[0].powi(2) + aft.light_direction[2].powi(2)).sqrt();
        let sun_wall = (0.96 / std::f32::consts::PI) * aft.sun_intensity * aft_sun_l * horiz_cos;
        let wall_ratio = (amb_wall + sun_wall) / amb_wall;
        assert!(
            wall_ratio >= 3.0 && wall_ratio <= 6.5,
            "mid-afternoon vertical wall lit/shaded ratio should stay in outdoor >=3.0:1 band, got {wall_ratio:.2}:1"
        );

        // During daylight, opaque metals (brushed stainless & bare metal) inherit calibrated scene
        // ambient IBL across all platforms (never decoupled even if a non-None dielec_env is passed).
        assert_eq!(
            evaluate_material_env_intensity(
                false,
                0.85,
                0.27,
                0.0,
                1.0,
                None,
                Some(0.45),
                Some(noon.ambient_intensity),
                1.0,
            ),
            None,
            "brushed stainless must inherit calibrated scene IBL during daylight"
        );
        assert_eq!(
            evaluate_material_env_intensity(
                false,
                1.0,
                0.15,
                0.0,
                1.0,
                None,
                Some(0.45),
                Some(noon.ambient_intensity),
                1.0,
            ),
            None,
            "bare opaque metal must inherit calibrated scene IBL during daylight"
        );
        assert_eq!(
            evaluate_material_env_intensity(
                false,
                0.0,
                0.9,
                0.0,
                1.0,
                None,
                Some(0.45),
                Some(noon.ambient_intensity),
                1.0,
            ),
            None
        );
        assert_eq!(
            evaluate_material_env_intensity(
                false,
                1.0,
                0.15,
                0.0,
                1.0,
                None,
                None,
                Some(noon.ambient_intensity),
                1.0,
            ),
            None
        );

        // Studio mode (daylight_ambient = None) still boosts opaque metals against dimmed dielectrics.
        for de in [0.32_f32, 0.56_f32] {
            let expected_stainless = de + (1.05 - de) * 0.85_f32.powf(0.65);
            let studio_stainless = evaluate_material_env_intensity(
                false,
                0.85,
                0.27,
                0.0,
                1.0,
                None,
                Some(de),
                None,
                1.0,
            );
            assert!(
                studio_stainless.is_some_and(|v| (v - expected_stainless).abs() < 1e-5),
                "studio mode (de={de}) must boost brushed stainless to {expected_stainless}, got {studio_stainless:?}"
            );
            let studio_bare = evaluate_material_env_intensity(
                false,
                1.0,
                0.15,
                0.0,
                1.0,
                None,
                Some(de),
                None,
                1.0,
            );
            assert!(
                studio_bare.is_some_and(|v| (v - 1.05).abs() < 1e-5),
                "studio mode (de={de}) must boost bare metal to 1.05, got {studio_bare:?}"
            );
        }

        // Clearcoat glass and explicit envMapIntensity still decouple during daylight and honor glass_atten.
        let glass_day = evaluate_material_env_intensity(
            true,
            0.0,
            0.03,
            1.0,
            1.0,
            None,
            Some(0.45),
            Some(noon.ambient_intensity),
            0.5,
        );
        assert!(
            glass_day.is_some_and(|v| (v - 1.35 * noon.ambient_intensity * 0.5).abs() < 1e-5),
            "daylight clearcoat glass must decouple and scale by dl * glass_atten, got {glass_day:?}"
        );
        let explicit_metal_day = evaluate_material_env_intensity(
            false,
            0.85,
            0.27,
            0.0,
            1.0,
            Some(1.45),
            Some(0.45),
            Some(noon.ambient_intensity),
            0.5,
        );
        assert!(
            explicit_metal_day.is_some_and(|v| (v - 1.45 * noon.ambient_intensity).abs() < 1e-5),
            "opaque metal explicit envMapIntensity must ignore glass_atten, got {explicit_metal_day:?}"
        );
        let explicit_glass_day = evaluate_material_env_intensity(
            true,
            0.0,
            0.03,
            1.0,
            1.0,
            Some(1.45),
            Some(0.45),
            Some(noon.ambient_intensity),
            0.5,
        );
        assert!(
            explicit_glass_day
                .is_some_and(|v| (v - 1.45 * noon.ambient_intensity * 0.5).abs() < 1e-5),
            "transparent glass explicit envMapIntensity must still honor glass_atten, got {explicit_glass_day:?}"
        );
        let explicit_dielec_day = evaluate_material_env_intensity(
            false,
            0.0,
            0.2,
            0.0,
            1.0,
            Some(1.45),
            Some(0.45),
            Some(noon.ambient_intensity),
            0.5,
        );
        assert!(
            explicit_dielec_day
                .is_some_and(|v| (v - 1.45 * noon.ambient_intensity * 0.5).abs() < 1e-5),
            "opaque dielectric explicit envMapIntensity must still honor glass_atten, got {explicit_dielec_day:?}"
        );
    }

    #[test]
    fn no_synthetic_moonlight_or_directional_shadows_below_horizon() {
        let sf_solar = SolarOptions {
            latitude: 37.7749,
            date: Some("2026-06-21".into()),
            ..Default::default()
        };

        // Dusk (-6°), blue-hour (-4.5°), and night (-18°): sun_intensity == 0, horizon-clamped
        // unit vector preserving true solar azimuth (no 180° flip), and NO directional light
        // injected by apply_daylight_to_scene (only hemisphere + authored lamps).
        for ev in ["blue-hour", "dusk", "night"] {
            let h = resolve_solar_event_time(ev, Some(&sf_solar)).expect("solar event time");
            let st = evaluate_daylight_state_with_solar(h, 145.0, None, Some(&sf_solar));
            assert_eq!(
                st.sun_intensity, 0.0,
                "{ev} must have zero synthetic directional intensity"
            );
            assert_eq!(st.light_direction[1], 0.0, "{ev} light_direction must sit on horizon");
            let len = (st.light_direction[0].powi(2)
                + st.light_direction[1].powi(2)
                + st.light_direction[2].powi(2))
            .sqrt();
            assert!((len - 1.0).abs() < 1e-5, "{ev} light_direction must be unit length ({len})");
            let h_dot = st.light_direction[0] * st.sun_direction[0]
                + st.light_direction[2] * st.sun_direction[2];
            assert!(
                h_dot > 0.0,
                "{ev} light_direction must preserve true solar azimuth (h_dot={h_dot})"
            );
            assert!(!is_directional_sun_active(st.sun_intensity));

            let mut scene = SceneGraph { solar: Some(sf_solar.clone()), ..Default::default() };
            scene.lights.push(Light3D {
                light_type: "point".into(),
                intensity: 2.0,
                ..Default::default()
            });
            let (out, applied_st) =
                apply_daylight_to_scene(&scene, ev, 145.0, DaylightLampsMode::Auto)
                    .expect("apply_daylight_to_scene");
            assert_eq!(applied_st.sun_intensity, 0.0);
            let dir_count = out.lights.iter().filter(|l| l.light_type == "directional").count();
            let hemi_count = out.lights.iter().filter(|l| l.light_type == "hemisphere").count();
            assert_eq!(dir_count, 0, "{ev} must NOT inject a directional light");
            assert_eq!(hemi_count, 1, "{ev} must still inject hemisphere light");
        }

        // Near-nadir (-90°) at equator equinox midnight: unit vector on horizon, no NaN/singularity.
        let eq_solar =
            SolarOptions { latitude: 0.0, date: Some("2026-03-20".into()), ..Default::default() };
        let nadir = evaluate_daylight_state_with_solar(0.0, 145.0, None, Some(&eq_solar));
        assert!(nadir.elevation_deg < -85.0);
        assert!(nadir.light_direction.iter().all(|v| v.is_finite()));
        assert_eq!(nadir.light_direction[1], 0.0);
        let nadir_len = (nadir.light_direction[0].powi(2)
            + nadir.light_direction[1].powi(2)
            + nadir.light_direction[2].powi(2))
        .sqrt();
        assert!((nadir_len - 1.0).abs() < 1e-5);

        // Above -1.5° (sunrise, midday, sunset): directional light IS injected with expected dir/intensity.
        let base_scene = SceneGraph { solar: Some(sf_solar.clone()), ..Default::default() };
        for ev in ["sunrise", "midday", "sunset"] {
            let (out, st) =
                apply_daylight_to_scene(&base_scene, ev, 145.0, DaylightLampsMode::Auto)
                    .expect("apply_daylight_to_scene day");
            assert!(st.sun_intensity > 0.0, "{ev} must have sun_intensity > 0");
            assert!(is_directional_sun_active(st.sun_intensity));
            let dir = out
                .lights
                .iter()
                .find(|l| l.light_type == "directional")
                .expect("daytime event must inject directional sun");
            assert!((dir.intensity - st.sun_intensity).abs() < 1e-5);
            assert_eq!(dir.direction, Some(st.light_direction));
            if st.sun_direction[1] >= 0.0 {
                assert_eq!(st.light_direction, st.sun_direction);
            }
        }

        // Explicit MoodPreset.sun_intensity > 0 at night DOES inject directional light with
        // intensity = 0.25, cool night tint, and non-flipped horizon direction.
        let scene_ov = SceneGraph {
            solar: Some(sf_solar.clone()),
            moods: Some(serde_json::json!({
                "moonlit": { "timeOfDay": "night", "sunIntensity": 0.25 }
            })),
            ..Default::default()
        };
        let (ov_out, ov_st) =
            apply_daylight_to_scene(&scene_ov, "moonlit", 145.0, DaylightLampsMode::Auto)
                .expect("apply_daylight_to_scene moonlit");
        assert!((ov_st.sun_intensity - 0.25).abs() < 1e-6);
        assert!(ov_st.sun_color[2] > ov_st.sun_color[0], "explicit night override keeps cool tint");
        assert_eq!(ov_st.light_direction[1], 0.0);
        let ov_hdot = ov_st.light_direction[0] * ov_st.sun_direction[0]
            + ov_st.light_direction[2] * ov_st.sun_direction[2];
        assert!(ov_hdot > 0.0, "explicit night override preserves true solar azimuth");
        let ov_dir = ov_out
            .lights
            .iter()
            .find(|l| l.light_type == "directional")
            .expect("explicit MoodPreset.sun_intensity > 0 must inject directional light");
        assert!((ov_dir.intensity - 0.25).abs() < 1e-6);
        assert_eq!(ov_dir.direction, Some(ov_st.light_direction));
    }

    #[test]
    fn mood_parser_preserves_explicit_time_of_day_event_with_numeric_time_of_day() {
        let oakland_solar = SolarOptions {
            latitude: 37.846,
            longitude: Some(-122.248),
            date: Some("2026-06-21".into()),
            tz_offset_hours: Some(-7.0),
            north_yaw_deg: Some(116.15),
            ..Default::default()
        };
        let raw = serde_json::json!({
            "sunset": { "timeOfDay": 18.0, "timeOfDayEvent": "sunset" },
            "dusk": { "time_of_day": 18.3333, "time_of_day_event": "dusk" },
            "eventOnly": { "timeOfDayEvent": "dusk" },
            "invalidEvent": { "timeOfDay": 18.0, "timeOfDayEvent": "not-a-solar-event" },
            "pinnedNumeric": { "name": "dusk", "timeOfDay": 18.3333 }
        });
        let cat = parse_mood_catalog(&raw);
        let sunset = cat.get("sunset").expect("sunset mood");
        assert_eq!(sunset.time_of_day, Some(18.0));
        assert_eq!(sunset.time_of_day_event.as_deref(), Some("sunset"));

        let dusk = cat.get("dusk").expect("dusk mood");
        assert!((dusk.time_of_day.unwrap() - 18.3333).abs() < 1e-4);
        assert_eq!(dusk.time_of_day_event.as_deref(), Some("dusk"));

        let ev_only = cat.get("eventonly").expect("eventonly mood");
        assert_eq!(ev_only.time_of_day_event.as_deref(), Some("dusk"));
        assert!(ev_only.time_of_day.is_some());

        let invalid = cat.get("invalidevent").expect("invalidevent mood");
        assert_eq!(invalid.time_of_day, Some(18.0));
        assert_eq!(invalid.time_of_day_event, None);

        let pinned = cat.get("pinnednumeric").expect("pinnednumeric mood");
        assert!((pinned.time_of_day.unwrap() - 18.3333).abs() < 1e-4);
        assert_eq!(pinned.time_of_day_event, None);

        let sunset_st =
            evaluate_daylight_state_with_solar(12.0, 145.0, Some(sunset), Some(&oakland_solar));
        assert!(
            (sunset_st.hour - 20.57).abs() < 0.08
                && (sunset_st.elevation_deg - (-0.833)).abs() < 0.5,
            "Oakland June 21 sunset expected ~20.57h/-0.83deg, got {:.2}h/{:.2}deg",
            sunset_st.hour,
            sunset_st.elevation_deg
        );
        let dusk_st =
            evaluate_daylight_state_with_solar(12.0, 145.0, Some(dusk), Some(&oakland_solar));
        assert!(
            (dusk_st.hour - 21.09).abs() < 0.08 && (dusk_st.elevation_deg - (-6.0)).abs() < 0.5,
            "Oakland June 21 dusk expected ~21.09h/-6.0deg, got {:.2}h/{:.2}deg",
            dusk_st.hour,
            dusk_st.elevation_deg
        );
        let sunset_no_solar = evaluate_daylight_state_with_solar(12.0, 145.0, Some(sunset), None);
        assert!((sunset_no_solar.hour - 18.0).abs() < 1e-4);

        let pinned_st =
            evaluate_daylight_state_with_solar(12.0, 145.0, Some(pinned), Some(&oakland_solar));
        assert!((pinned_st.hour - 18.3333).abs() < 1e-4);
    }
}
