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

//! F3 — Continuous Physical Solar Lighting integration tests (Rust parity).
//!
//! Shares exact 6-decimal golden values verbatim with Web
//! (`three-live/tests/f3_continuous_solar_test.ts`), iOS (`DaylightControllerTests.swift`),
//! and Android (`DaylightControllerTest.kt`).

#![cfg(feature = "boa")]

use std::collections::BTreeMap;
use three_live_compiler::scene::{Light3D, Material3D, Mesh3D, SceneNode, SkyConfig};
use three_live_compiler::{
    apply_daylight_to_scene, compute_effective_lightmap_intensity, compute_solar_position,
    evaluate_daylight_state_with_solar, evaluate_solar_elevation_lighting, kelvin_to_linear_rgb,
    neutralize_sky_rgb, parse_light_mood_overrides, parse_lightmap_role, parse_mood_preset,
    parse_solar_from_xr, parse_time_of_day_with_solar, read_glb, render_scene_rgba,
    resolve_solar_event_time, solve_solar_events, solve_solar_events_with_options,
    try_parse_lightmap_role, DaylightLampsMode, LightMapMood3D, LightMapRole, PolarState,
    RenderOptions, RenderViewMode, SceneGraph, SolarOptions,
};

const GREEN_1X1_PNG_URI: &str =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNg+M8AAAICAQB7CYF4AAAAAElFTkSuQmCC";

fn approx(a: f64, b: f64, eps: f64, label: &str) {
    assert!(a.is_finite() && (a - b).abs() <= eps, "{label}: expected {b} +/- {eps}, got {a}");
}

fn pack_json_glb(json: &serde_json::Value) -> Vec<u8> {
    let mut jb = serde_json::to_vec(json).unwrap();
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
    glb
}

fn make_front_quad_scene(role: LightMapRole, with_lightmap: bool) -> SceneGraph {
    let mesh = Mesh3D {
        name: "Quad".into(),
        positions: vec![[-1.5, -1.5, 0.0], [1.5, -1.5, 0.0], [1.5, 1.5, 0.0], [-1.5, 1.5, 0.0]],
        normals: vec![[0.0, 0.0, 1.0]; 4],
        uvs: vec![[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]],
        uvs1: vec![[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]],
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
    };
    let mat = Material3D {
        name: "QuadMat".into(),
        // Mid-grey diffuse so direct light doesn't clip to 255 before green lightmap boost.
        base_color: [0.35, 0.35, 0.35, 1.0],
        roughness: 0.9,
        metallic: 0.0,
        double_sided: true,
        lightmap_texture: if with_lightmap { Some(GREEN_1X1_PNG_URI.into()) } else { None },
        lightmap_tex_coord: 1,
        lightmap_intensity: 1.6,
        lightmap_role: role,
        ..Default::default()
    };
    let node = SceneNode {
        name: "QuadNode".into(),
        mesh: Some(0),
        scale: [1.0, 1.0, 1.0],
        rotation: [0.0, 0.0, 0.0, 1.0],
        ..Default::default()
    };
    SceneGraph { meshes: vec![mesh], materials: vec![mat], nodes: vec![node], ..Default::default() }
}

fn center_green(sg: &SceneGraph, mood: &str) -> f64 {
    let (w, h, rgba) = render_scene_rgba(
        sg,
        &RenderOptions {
            width: 48,
            height: 48,
            view: RenderViewMode::Front,
            show_grid: false,
            show_annotations: false,
            mood: Some(mood.into()),
            // Aim sun behind the front quad (-Z) at noon so direct light never saturates the green channel.
            sun_azimuth_deg: 0.0,
            daylight_lamps: DaylightLampsMode::Auto,
            ..Default::default()
        },
    );
    let mut sum = 0.0;
    let mut n = 0.0;
    for y in (h / 2 - 2)..=(h / 2 + 2) {
        for x in (w / 2 - 2)..=(w / 2 + 2) {
            let idx = ((y * w + x) * 4) as usize;
            sum += rgba[idx + 1] as f64;
            n += 1.0;
        }
    }
    sum / n
}

#[test]
fn golden_parity_kelvin_and_elevation_curves() {
    let kelvin_goldens: &[(f64, [f64; 3])] = &[
        (1850.0, [1.0, 0.219944, 0.0]),
        (2800.0, [1.0, 0.403749, 0.115251]),
        (3600.0, [1.0, 0.547832, 0.288560]),
        (4800.0, [1.0, 0.745043, 0.570002]),
        (5750.0, [1.0, 0.887214, 0.789235]),
        (6200.0, [1.0, 0.950853, 0.890193]),
        (6600.0, [1.0, 0.985168, 0.989052]),
        (10000.0, [0.588681, 0.701615, 1.0]),
    ];
    for &(k, exp) in kelvin_goldens {
        let got = kelvin_to_linear_rgb(k);
        for c in 0..3 {
            approx(got[c], exp[c], 1e-4, &format!("kelvin({k})[{c}]"));
        }
    }

    // (elev, K, sun, glow, amb, hemi, skyF, lamp, horizon)
    let elev_goldens: &[(f64, f64, f64, f64, f64, f64, f64, f64, [f64; 3])] = &[
        (-18.0, 1850.0, 0.0, 0.0, 0.10, 0.09, 0.06, 1.0, [0.04, 0.06, 0.12]),
        (-6.0, 1850.0, 0.0, 0.670005, 0.24, 0.216, 0.146748, 1.0, [0.34, 0.28, 0.42]),
        (
            -1.5,
            1850.0,
            0.0,
            0.995676,
            0.374062,
            0.336656,
            0.297202,
            0.915725,
            [0.801875, 0.430937, 0.28],
        ),
        (0.0, 1850.0, 0.18, 1.0, 0.45, 0.405, 0.357422, 0.801749, [0.92, 0.49, 0.28]),
        (3.0, 2800.0, 0.78, 1.0, 0.58, 0.522, 0.485995, 0.5, [0.94, 0.60, 0.36]),
        (6.0, 3600.0, 1.38, 0.965706, 0.70, 0.63, 0.617666, 0.198251, [0.91, 0.70, 0.49]),
        (15.0, 4800.0, 2.25, 0.336077, 0.90, 0.81, 0.938324, 0.0, [0.81, 0.83, 0.88]),
        (
            45.0,
            5753.703704,
            2.740741,
            0.0,
            0.992593,
            0.893333,
            1.0,
            0.0,
            [0.754815, 0.86, 0.962593],
        ),
        (90.0, 6200.0, 2.82, 0.0, 1.0, 0.90, 1.0, 0.0, [0.73, 0.86, 0.98]),
    ];
    for &(e, k, sun, glow, amb, hemi, sky_f, lamp, hz) in elev_goldens {
        let s = evaluate_solar_elevation_lighting(e);
        approx(s.sun_color_temp_k, k, 1e-3, &format!("e={e} K"));
        approx(s.sun_intensity, sun, 1e-4, &format!("e={e} sun"));
        approx(s.sunset_glow, glow, 1e-4, &format!("e={e} glow"));
        approx(s.ambient_intensity, amb, 1e-4, &format!("e={e} amb"));
        approx(s.hemisphere_intensity, hemi, 1e-4, &format!("e={e} hemi"));
        approx(s.sky_ambient_factor, sky_f, 1e-4, &format!("e={e} skyF"));
        approx(s.auto_lamp_factor, lamp, 1e-4, &format!("e={e} lamp"));
        for c in 0..3 {
            approx(s.sky_horizon[c], hz[c], 1e-4, &format!("e={e} hz[{c}]"));
            approx(s.fog_horizon_color[c], s.sky_horizon[c], 1e-9, &format!("e={e} fog==hz"));
        }
    }
}

#[test]
fn c1_continuity_sweep_and_non_finite_guards() {
    let mut prev = evaluate_solar_elevation_lighting(-90.0);
    for step in 1..=720 {
        let e = -90.0 + (step as f64) * 0.25;
        let cur = evaluate_solar_elevation_lighting(e);
        assert!(cur.sun_intensity.is_finite() && cur.sunset_glow.is_finite());
        assert!((cur.sun_intensity - prev.sun_intensity).abs() < 0.08);
        assert!((cur.sunset_glow - prev.sunset_glow).abs() < 0.05);
        assert!((cur.sun_color_temp_k - prev.sun_color_temp_k).abs() < 125.0);
        assert!((cur.auto_lamp_factor - prev.auto_lamp_factor).abs() < 0.03);
        assert!((cur.sky_ambient_factor - prev.sky_ambient_factor).abs() < 0.02);
        for c in 0..3 {
            assert!((cur.sky_zenith[c] - prev.sky_zenith[c]).abs() < 0.05);
            assert!((cur.sky_horizon[c] - prev.sky_horizon[c]).abs() < 0.05);
            assert!((cur.ground_color[c] - prev.ground_color[c]).abs() < 0.05);
            assert!((cur.sun_color[c] - prev.sun_color[c]).abs() < 0.05);
        }
        prev = cur;
    }

    // C^1 derivative check at every knot.
    let h = 1e-4;
    for &k in &[-18.0, -12.0, -6.0, -4.0, -2.0, -1.5, 0.0, 3.0, 6.0, 15.0, 35.0, 65.0] {
        let lo = evaluate_solar_elevation_lighting(k - h);
        let mi = evaluate_solar_elevation_lighting(k);
        let hi = evaluate_solar_elevation_lighting(k + h);
        for &(a, b, c, scale) in &[
            (lo.sun_intensity, mi.sun_intensity, hi.sun_intensity, 2.82),
            (lo.sunset_glow, mi.sunset_glow, hi.sunset_glow, 1.0),
            (lo.sun_color_temp_k, mi.sun_color_temp_k, hi.sun_color_temp_k, 6200.0),
            (lo.auto_lamp_factor, mi.auto_lamp_factor, hi.auto_lamp_factor, 1.0),
            (lo.sky_ambient_factor, mi.sky_ambient_factor, hi.sky_ambient_factor, 1.0),
        ] {
            let dl = (b - a) / (h * scale);
            let dr = (c - b) / (h * scale);
            assert!((dr - dl).abs() < 1e-3, "knot {k} slope jump {}", (dr - dl).abs());
        }
    }

    approx(evaluate_solar_elevation_lighting(f64::NAN).elevation_deg, 45.0, 1e-6, "NaN elev");
    let k_nan = kelvin_to_linear_rgb(f64::NAN);
    let k_def = kelvin_to_linear_rgb(5750.0);
    for c in 0..3 {
        approx(k_nan[c], k_def[c], 1e-6, "NaN kelvin");
    }
}

#[test]
fn solar_events_seasonal_drift_polar_and_dynamic_resolution() {
    let sf_jun = solve_solar_events(37.7749, Some("2026-06-21"), 0.0);
    let sf_dec = solve_solar_events(37.7749, Some("2026-12-21"), 0.0);
    assert_eq!(sf_jun.polar_state, PolarState::Normal);
    approx(sf_jun.day_length_hours, 14.782661, 1e-4, "SF Jun day_len");
    approx(sf_jun.solar_noon_hours, 12.022141, 1e-4, "SF Jun noon");
    approx(sf_jun.sunrise.unwrap(), 4.629849, 1e-4, "SF Jun sunrise");
    approx(sf_jun.golden_hour.unwrap(), 18.761419, 1e-4, "SF Jun golden");
    approx(sf_jun.sunset.unwrap(), 19.414717, 1e-4, "SF Jun sunset");
    approx(sf_jun.blue_hour.unwrap(), 19.782453, 1e-4, "SF Jun blue");
    approx(sf_jun.dusk.unwrap(), 19.937376, 1e-4, "SF Jun dusk");
    approx(sf_jun.night.unwrap(), 21.335282, 1e-4, "SF Jun night");
    approx(sf_dec.day_length_hours, 9.546755, 1e-4, "SF Dec day_len");
    approx(sf_dec.sunset.unwrap(), 16.738614, 1e-4, "SF Dec sunset");
    assert!(sf_jun.sunset.unwrap() - sf_dec.sunset.unwrap() > 2.5);

    // Round-trip < 0.01° against compute_solar_position.
    let sunset_pos = compute_solar_position(
        &SolarOptions {
            latitude: 37.7749,
            date: Some("2026-06-21".into()),
            time_of_day: sf_jun.sunset,
            north_yaw_deg: Some(0.0),
            ..Default::default()
        },
        sf_jun.sunset.unwrap(),
    );
    approx(sunset_pos.elevation_deg, -0.833, 0.01, "SF Jun sunset elev round-trip");

    // Longitude + tz offset (SF PDT & Sydney Dec AEST).
    let sf_pdt = solve_solar_events_with_options(&SolarOptions {
        latitude: 37.7749,
        longitude: Some(-122.4194),
        date: Some("2026-06-21".into()),
        tz_offset_hours: Some(-7.0),
        north_yaw_deg: Some(0.0),
        ..Default::default()
    });
    approx(sf_pdt.sunset.unwrap(), 20.576202, 1e-4, "SF Jun PDT sunset");

    let syd_dec = solve_solar_events_with_options(&SolarOptions {
        latitude: -33.8688,
        longitude: Some(151.2093),
        date: Some("2026-12-21".into()),
        tz_offset_hours: Some(10.0),
        north_yaw_deg: Some(0.0),
        ..Default::default()
    });
    approx(syd_dec.day_length_hours, 14.406318, 1e-4, "Sydney Dec day_len");
    approx(syd_dec.sunset.unwrap(), 19.088804, 1e-4, "Sydney Dec sunset");

    // Polar day, polar night, white nights — zero NaN across every alias.
    let regimes = [
        SolarOptions { latitude: 71.0, date: Some("2026-06-21".into()), ..Default::default() },
        SolarOptions { latitude: 71.0, date: Some("2026-12-21".into()), ..Default::default() },
        SolarOptions { latitude: 60.0, date: Some("2026-06-21".into()), ..Default::default() },
    ];
    assert_eq!(solve_solar_events_with_options(&regimes[0]).polar_state, PolarState::PolarDay);
    assert_eq!(solve_solar_events_with_options(&regimes[1]).polar_state, PolarState::PolarNight);
    assert!(solve_solar_events_with_options(&regimes[2]).night.is_none());
    for sol in &regimes {
        for alias in &[
            "dawn",
            "sunrise",
            "morning",
            "midday",
            "noon",
            "afternoon",
            "golden-hour",
            "golden_hour",
            "sunset",
            "blue-hour",
            "blue_hour",
            "dusk",
            "twilight",
            "night",
            "midnight",
        ] {
            let t = resolve_solar_event_time(alias, Some(sol)).unwrap();
            assert!(t.is_finite() && (0.0..24.0).contains(&t), "alias={alias} t={t}");
        }
    }

    // parse_time_of_day_with_solar, parse_solar_from_xr, and dynamic apply_daylight_to_scene.
    let jun_sol =
        SolarOptions { latitude: 37.7749, date: Some("2026-06-21".into()), ..Default::default() };
    approx(
        parse_time_of_day_with_solar("sunset", Some(&jun_sol)).unwrap(),
        19.414717,
        1e-4,
        "parse_time_of_day_with_solar",
    );
    let mut xr_sol = parse_solar_from_xr(&serde_json::json!({
        "solar": { "latitude": 37.7749, "date": "2026-06-21", "timeOfDay": "sunset" }
    }))
    .unwrap();
    assert_eq!(xr_sol.time_of_day_event.as_deref(), Some("sunset"));
    approx(xr_sol.time_of_day.unwrap(), 19.414717, 1e-4, "parse_solar_from_xr resolves sunset");

    // P1-6b: Changing solar.date re-resolves SolarConfig.time_of_day_event even when the mood omits timeOfDay.
    let mut sg_ev = SceneGraph::default();
    sg_ev.moods = Some(serde_json::json!({ "clean": { "exposure": 1.1 } }));
    sg_ev.solar = Some(xr_sol.clone());
    let (_, ev_jun) =
        apply_daylight_to_scene(&sg_ev, "clean", 145.0, DaylightLampsMode::Auto).unwrap();
    xr_sol.date = Some("2026-12-21".into());
    sg_ev.solar = Some(xr_sol);
    let (_, ev_dec) =
        apply_daylight_to_scene(&sg_ev, "clean", 145.0, DaylightLampsMode::Auto).unwrap();
    approx(ev_jun.hour, 19.414717, 1e-4, "P1-6b SolarConfig.time_of_day_event Jun");
    approx(ev_dec.hour, 16.738614, 1e-4, "P1-6b SolarConfig.time_of_day_event Dec");
    approx(ev_dec.solar_elevation_deg, -0.833, 0.01, "P1-6b Dec sunset elevation");

    // P1-6a: Equinox / high-latitude grazing-tangent phantom crossings must return None & < 0.05 deg error.
    assert!(solve_solar_events(72.4, Some("2026-03-20"), 0.0).night.is_none());
    assert!(solve_solar_events(62.4, Some("2026-04-15"), 0.0).night.is_none());
    assert!(solve_solar_events(84.4, Some("2026-03-20"), 0.0).dusk.is_none());
    assert!(solve_solar_events(89.6, Some("2026-03-20"), 0.0).sunset.is_none());
    let mut max_err = 0.0_f64;
    for &date in &["2026-03-20", "2026-04-15", "2026-06-21", "2026-12-21"] {
        for &lat in &[60.0, 62.4, 71.0, 72.4, 78.5, 84.4, 88.0, 89.4, 89.6, 89.9] {
            let sol = SolarOptions { latitude: lat, date: Some(date.into()), ..Default::default() };
            let ev = solve_solar_events_with_options(&sol);
            for (opt_h, target) in [
                (ev.dawn, -6.0),
                (ev.blue_hour_morning, -4.5),
                (ev.sunrise, -0.833),
                (ev.golden_hour_morning, 6.0),
                (ev.morning, 15.0),
                (ev.afternoon, 25.0),
                (ev.golden_hour, 6.0),
                (ev.sunset, -0.833),
                (ev.blue_hour, -4.5),
                (ev.dusk, -6.0),
                (ev.night, -18.0),
            ] {
                if let Some(h) = opt_h {
                    let err = (compute_solar_position(&sol, h).elevation_deg - target).abs();
                    if err > max_err {
                        max_err = err;
                    }
                    assert!(err < 0.05, "lat={lat} date={date} target={target} h={h} err={err}");
                }
            }
        }
    }
    assert!(max_err < 0.01, "high-lat max crossing residual too large: {max_err}");

    let mut sg = SceneGraph::default();
    sg.solar = Some(jun_sol.clone());
    let (_, st_jun) =
        apply_daylight_to_scene(&sg, "sunset", 145.0, DaylightLampsMode::Auto).unwrap();
    sg.solar.as_mut().unwrap().date = Some("2026-12-21".into());
    let (_, st_dec) =
        apply_daylight_to_scene(&sg, "sunset", 145.0, DaylightLampsMode::Auto).unwrap();
    approx(st_jun.hour, 19.414717, 1e-4, "apply_daylight_to_scene sunset Jun");
    approx(st_dec.hour, 16.738614, 1e-4, "apply_daylight_to_scene sunset Dec");
    approx(st_jun.solar_elevation_deg, -0.833, 0.01, "st_jun elev");
    approx(st_dec.solar_elevation_deg, -0.833, 0.01, "st_dec elev");

    let preset = parse_mood_preset("golden-hour", None).unwrap();
    let gh_st = evaluate_daylight_state_with_solar(12.0, 145.0, Some(&preset), Some(&jun_sol));
    approx(gh_st.solar_elevation_deg, 6.0, 0.01, "preset golden-hour elev");
    approx(gh_st.sun_color_temp_k, 3600.0, 1.0, "preset golden-hour CCT");
}

#[test]
fn glb_lightmap_role_roundtrip_and_render_brightness_parity() {
    assert_eq!(try_parse_lightmap_role("sky-ambient"), Some(LightMapRole::SkyAmbient));
    assert_eq!(try_parse_lightmap_role("SKY_AMBIENT"), Some(LightMapRole::SkyAmbient));
    assert_eq!(try_parse_lightmap_role("electric"), Some(LightMapRole::Electric));
    assert_eq!(try_parse_lightmap_role("combined"), Some(LightMapRole::Combined));
    assert_eq!(parse_lightmap_role(Some("unknown")), LightMapRole::Combined);

    // GLB read_glb parses both camelCase lightMapRole and snake_case light_map_role.
    let glb = pack_json_glb(&serde_json::json!({
        "asset": { "version": "2.0" },
        "images": [{ "uri": GREEN_1X1_PNG_URI }],
        "textures": [{ "source": 0 }],
        "materials": [
            {
                "name": "SkyMat",
                "extensions": { "MOZ_lightmap": { "index": 0, "texCoord": 1, "intensity": 1.5 } },
                "extras": { "xr": { "lightMapRole": "sky-ambient" } }
            },
            {
                "name": "ElecMat",
                "extensions": { "MOZ_lightmap": { "index": 0, "texCoord": 1, "intensity": 1.2 } },
                "extras": { "xr": { "light_map_role": "electric" } }
            },
            {
                "name": "DefaultMat",
                "extensions": { "MOZ_lightmap": { "index": 0, "texCoord": 1, "intensity": 0.9 } }
            }
        ]
    }));
    let mut parsed = read_glb(&glb).expect("read_glb");
    assert_eq!(parsed.materials[0].lightmap_role, LightMapRole::SkyAmbient);
    assert_eq!(parsed.materials[1].lightmap_role, LightMapRole::Electric);
    assert_eq!(parsed.materials[2].lightmap_role, LightMapRole::Combined);

    // Compose with lightmap_moods + mood lightMapIntensityScale without mutating baseline SceneGraph.
    let mut moods_map = BTreeMap::new();
    moods_map.insert(
        "cozy".to_string(),
        LightMapMood3D { texture: GREEN_1X1_PNG_URI.into(), tex_coord: 1, intensity: 2.0 },
    );
    parsed.materials[0].lightmap_moods = moods_map;
    parsed.moods = Some(serde_json::json!({
        "cozy": { "timeOfDay": 22.5, "lightMapIntensityScale": 0.5 }
    }));
    let (cozy_sg, cozy_st) =
        apply_daylight_to_scene(&parsed, "cozy", 145.0, DaylightLampsMode::Auto).unwrap();
    approx(cozy_st.lightmap_intensity_scale as f64, 0.5, 1e-5, "mood scale");
    approx(
        cozy_sg.materials[0].lightmap_intensity as f64,
        1.5 * 0.06 * 0.5,
        1e-4,
        "sky-ambient base scaled",
    );
    approx(
        cozy_sg.materials[0].lightmap_moods["cozy"].intensity as f64,
        2.0 * 0.06 * 0.5,
        1e-4,
        "sky-ambient mood scaled",
    );
    approx(
        cozy_sg.materials[1].lightmap_intensity as f64,
        1.2 * 1.0 * 0.5,
        1e-4,
        "electric night scaled",
    );
    approx(cozy_sg.materials[2].lightmap_intensity as f64, 0.9 * 0.5, 1e-4, "combined moodScale");
    // Original SceneGraph untouched (zero drift).
    approx(parsed.materials[0].lightmap_intensity as f64, 1.5, 1e-6, "original sky-ambient intact");

    // Verify pure formula parity table.
    approx(
        compute_effective_lightmap_intensity(
            1.2,
            LightMapRole::SkyAmbient,
            0.5,
            0.8,
            DaylightLampsMode::Off,
            Some(0.75),
        ) as f64,
        0.45,
        1e-5,
        "sky-ambient + scale",
    );
    approx(
        compute_effective_lightmap_intensity(
            1.2,
            LightMapRole::Electric,
            0.5,
            0.8,
            DaylightLampsMode::AllPunctual,
            Some(1.5),
        ) as f64,
        1.44,
        1e-5,
        "electric all-punctual + scale",
    );

    // Software renderer pixel verification: isolate lightmap green boost (lightmapped - plain)
    // at noon vs night. SkyAmbient boosts strongly at noon and fades at night; Electric does the opposite!
    let plain = make_front_quad_scene(LightMapRole::Combined, false);
    let sky_sg = make_front_quad_scene(LightMapRole::SkyAmbient, true);
    let elec_sg = make_front_quad_scene(LightMapRole::Electric, true);

    let plain_noon = center_green(&plain, "noon");
    let plain_night = center_green(&plain, "night");
    let sky_delta_noon = center_green(&sky_sg, "noon") - plain_noon;
    let sky_delta_night = center_green(&sky_sg, "night") - plain_night;
    let elec_delta_noon = center_green(&elec_sg, "noon") - plain_noon;
    let elec_delta_night = center_green(&elec_sg, "night") - plain_night;

    assert!(
        sky_delta_noon > 25.0 && sky_delta_noon > sky_delta_night * 2.5,
        "SkyAmbient lightmap should be much brighter at noon ({sky_delta_noon:.1}) than night ({sky_delta_night:.1})"
    );
    assert!(
        elec_delta_night > 40.0 && elec_delta_noon.abs() < 2.0,
        "Electric lightmap should illuminate strongly at night ({elec_delta_night:.1}) and vanish at noon ({elec_delta_noon:.1})"
    );
}

#[test]
fn f3b_hemisphere_neutralization_and_directional_muting() {
    // 1. Hemisphere light neutralization (default 0 unchanged; scene sky + mood override neutralized/lifted).
    let base_scene = SceneGraph::default();
    let (plain_out, plain_st) =
        apply_daylight_to_scene(&base_scene, "12", 145.0, DaylightLampsMode::Auto).unwrap();
    let plain_hemi = plain_out.lights.iter().find(|l| l.light_type == "hemisphere").unwrap();
    for c in 0..3 {
        approx(
            plain_hemi.color[c] as f64,
            plain_st.sky_zenith_color[c] as f64,
            1e-5,
            "default hemi sky",
        );
        approx(
            plain_hemi.ground_color.unwrap()[c] as f64,
            plain_st.ground_color[c] as f64,
            1e-5,
            "default hemi ground",
        );
    }

    let mut neut_scene = SceneGraph {
        sky: Some(SkyConfig {
            mode: "atmospheric".into(),
            clouds: None,
            ibl_neutrality: Some(0.75),
            ibl_ground_lift: Some(0.4),
        }),
        moods: Some(serde_json::json!({
            "soft": { "timeOfDay": 12, "sky": { "iblNeutrality": 1.0, "iblGroundLift": 0.25 } },
            "sun-ov": { "timeOfDay": 15, "roleOverrides": { "sun": { "intensity": 1.5 } } },
            "per-ov": { "timeOfDay": 15 },
            "no-lamps": { "timeOfDay": 22, "lampIntensityScale": 0.0, "lightDecay": 1.1 }
        })),
        ..Default::default()
    };
    neut_scene.lights = vec![
        Light3D { light_type: "directional".into(), intensity: 2.5, ..Default::default() },
        Light3D {
            light_type: "directional".into(),
            intensity: 3.0,
            role: Some("sun".into()),
            ..Default::default()
        },
        Light3D {
            light_type: "directional".into(),
            intensity: 1.8,
            mood_overrides: parse_light_mood_overrides(&serde_json::json!({
                "per-ov": { "intensity": 2.25 }
            })),
            ..Default::default()
        },
        Light3D {
            light_type: "directional".into(),
            intensity: 0.9,
            role: Some("rim-light".into()),
            ..Default::default()
        },
        Light3D {
            light_type: "directional".into(),
            intensity: 1.2,
            role: Some("interior-lamp".into()),
            ..Default::default()
        },
        Light3D {
            light_type: "point".into(),
            intensity: 2.0,
            role: Some("sun".into()),
            ..Default::default()
        },
    ];

    let (neut_out, neut_st) =
        apply_daylight_to_scene(&neut_scene, "22", 145.0, DaylightLampsMode::Auto).unwrap();
    let hemi = neut_out.lights.iter().find(|l| l.light_type == "hemisphere").unwrap();
    let exp_sky = neutralize_sky_rgb(
        neut_st.sky_zenith_color[0] as f64,
        neut_st.sky_zenith_color[1] as f64,
        neut_st.sky_zenith_color[2] as f64,
        0.75,
        0.0,
        false,
        0.0,
    );
    let exp_gnd = neutralize_sky_rgb(
        neut_st.ground_color[0] as f64,
        neut_st.ground_color[1] as f64,
        neut_st.ground_color[2] as f64,
        0.75,
        0.4,
        true,
        1.0,
    );
    for c in 0..3 {
        approx(hemi.color[c] as f64, exp_sky[c], 1e-5, "scene-sky neutralized hemi sky");
        approx(
            hemi.ground_color.unwrap()[c] as f64,
            exp_gnd[c],
            1e-5,
            "scene-sky lifted hemi ground",
        );
    }

    // Mood sky override (neutrality=1.0 -> R == G == B)
    let (soft_out, _) =
        apply_daylight_to_scene(&neut_scene, "soft", 145.0, DaylightLampsMode::Auto).unwrap();
    let soft_hemi = soft_out.lights.iter().find(|l| l.light_type == "hemisphere").unwrap();
    approx(soft_hemi.color[0] as f64, soft_hemi.color[1] as f64, 1e-5, "mood neutrality=1 R==G");
    approx(soft_hemi.color[1] as f64, soft_hemi.color[2] as f64, 1e-5, "mood neutrality=1 G==B");

    // 2. Authored fallback directional sun muting & explicit override preservation
    approx(neut_out.lights[0].intensity as f64, 0.0, 1e-6, "untagged directional muted");
    approx(neut_out.lights[1].intensity as f64, 0.0, 1e-6, "role=sun directional muted");
    approx(neut_out.lights[2].intensity as f64, 0.0, 1e-6, "other-mood override directional muted");
    approx(
        neut_out.lights[3].intensity as f64,
        0.9,
        1e-5,
        "custom role=rim-light directional kept",
    );
    assert!(neut_out.lights[4].intensity > 0.5, "interior-lamp directional stays lit at night");
    approx(neut_out.lights[5].intensity as f64, 2.0, 1e-5, "role=sun point light kept");

    let (sun_ov_out, _) =
        apply_daylight_to_scene(&neut_scene, "sun-ov", 145.0, DaylightLampsMode::Auto).unwrap();
    approx(
        sun_ov_out.lights[0].intensity as f64,
        0.0,
        1e-6,
        "untagged dir still muted under sun-ov",
    );
    approx(sun_ov_out.lights[1].intensity as f64, 1.5, 1e-5, "roleOverrides.sun preserves dir sun");

    let (per_ov_out, _) =
        apply_daylight_to_scene(&neut_scene, "per-ov", 145.0, DaylightLampsMode::Auto).unwrap();
    approx(
        per_ov_out.lights[2].intensity as f64,
        2.25,
        1e-5,
        "per-light mood override preserves dir",
    );

    // P2-3: untraited custom-role directional ("rim-light") skips lampIntensityScale & lightDecay.
    let (no_lamps_out, _) =
        apply_daylight_to_scene(&neut_scene, "no-lamps", 145.0, DaylightLampsMode::Auto).unwrap();
    approx(
        no_lamps_out.lights[3].intensity as f64,
        0.9,
        1e-5,
        "P2-3 custom-role directional skips lampIntensityScale",
    );
    assert_eq!(no_lamps_out.lights[3].decay, None, "P2-3 custom-role directional skips lightDecay");
    approx(
        no_lamps_out.lights[4].intensity as f64,
        0.0,
        1e-6,
        "P2-3 traited interior-lamp directional still honors lampIntensityScale",
    );
}
