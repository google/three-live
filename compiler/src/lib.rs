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

//! three-live-compiler: In-process Pure Rust Three.js to binary GLB compiler.

#[cfg(feature = "boa")]
pub mod ai_edit;
#[cfg(feature = "boa")]
pub mod ai_image;
#[cfg(feature = "boa")]
pub mod ai_select;
#[cfg(feature = "boa")]
pub mod ai_texture;
#[cfg(feature = "boa")]
pub mod ai_voice;
pub mod ao_bake;
#[cfg(feature = "boa")]
pub mod asset_resolver;
pub mod constants;
#[cfg(feature = "boa")]
pub mod daylight;
#[cfg(feature = "boa")]
pub mod engine;
#[cfg(feature = "boa")]
pub mod ffi;
pub mod geometry;
#[cfg(feature = "boa")]
pub mod glb;
#[cfg(feature = "boa")]
pub mod glb_compress;
#[cfg(feature = "boa")]
pub mod glb_validate;
#[cfg(feature = "boa")]
pub mod gym;
#[cfg(feature = "boa")]
pub mod html_export;
pub mod kernels;
pub mod material_preset;
#[cfg(feature = "boa")]
pub mod mcp;
#[cfg(feature = "boa")]
pub mod mesh_batch;
pub mod meshopt;
#[cfg(all(feature = "jni", not(feature = "boa")))]
mod native_jni;
pub mod native_layer;
pub mod native_probe;
#[cfg(all(feature = "boa", not(target_arch = "wasm32")))]
pub mod node_engine;
pub mod planar_mirror;
#[cfg(feature = "boa")]
pub mod reference;
#[cfg(feature = "boa")]
pub mod reflection_probe;
#[cfg(feature = "boa")]
pub mod render;
pub mod resource_cache;
#[cfg(feature = "boa")]
pub mod scene;
#[cfg(feature = "boa")]
pub mod scene_link;
pub mod section_cap;
#[cfg(feature = "boa")]
pub mod semantic_doc;
#[cfg(all(feature = "boa", feature = "kits"))]
pub mod semantic_domain_types;
#[cfg(feature = "boa")]
pub mod sim;
pub mod sim_core;
#[cfg(feature = "boa")]
pub mod spatial_lint;
#[cfg(feature = "boa")]
pub mod spatial_measure;
#[cfg(feature = "boa")]
pub mod texture_compress;
#[cfg(feature = "boa")]
pub mod time;
#[cfg(feature = "boa")]
pub mod tsl;
pub mod usdz;

#[cfg(all(feature = "boa", target_arch = "wasm32"))]
pub mod wasm;

#[cfg(feature = "jni")]
pub mod jni;

pub use constants::*;
pub use geometry::*;
pub use kernels::{
    three_live_kernel_free, three_live_kernels_abi_version, three_live_kernels_table,
    ThreeLiveKernelBuffer, ThreeLiveKernelDescriptor, ThreeLiveKernelSlice,
    THREE_LIVE_KERNELS_ABI_VERSION,
};
pub use usdz::*;

#[cfg(feature = "boa")]
mod boa_api {
    use std::cell::RefCell;

    pub use crate::daylight::{
        apply_daylight_to_scene, apply_lightmap_mood_to_scene,
        compute_effective_lightmap_intensity, compute_solar_position, day_of_year_from_iso,
        evaluate_daylight_state, evaluate_daylight_state_with_mood,
        evaluate_daylight_state_with_solar, evaluate_lamp_factor, evaluate_material_env_intensity,
        evaluate_sky_dome_color, evaluate_solar_elevation_lighting, fog_factor,
        infer_solar_lightmap_moods, is_directional_sun_active, is_solar_event_name,
        kelvin_to_linear_rgb, neutralize_sky_rgb, normalize_lighting_role, parse_bloom_from_xr,
        parse_fog_from_xr, parse_fog_spec, parse_light_mood_overrides,
        parse_light_mood_overrides_from_xr, parse_light_role_from_xr, parse_lighting_from_xr,
        parse_lightmap_role, parse_mood_bloom_override, parse_mood_catalog, parse_mood_color,
        parse_mood_fog_override, parse_mood_light_override, parse_mood_preset,
        parse_mood_sky_override, parse_role_overrides, parse_sky_from_xr, parse_solar_from_xr,
        parse_time_of_day, parse_time_of_day_with_solar, resolve_light_for_mood,
        resolve_mood_bloom, resolve_mood_fog, resolve_mood_sky, resolve_solar_event_time,
        solve_solar_events, solve_solar_events_with_options, try_parse_lightmap_role, BloomConfig,
        DaylightLampsMode, DaylightState, FogConfig, FogOverride, LightBaseline, LightMapRole,
        LightingTraitOptions, MoodBloomOverride, MoodLightOverride, MoodPreset, PolarState,
        ResolvedLightState, SkyOptions, SkyOverride, SolarElevationLighting, SolarEvents,
        SolarOptions, SolarPosition, SUN_ACTIVE_EPS,
    };
    pub use crate::engine::{
        classify_script_error, clear_compiler_extensions, default_kits_enabled,
        register_compiler_extension, registered_compiler_extensions, set_default_kits_enabled,
        unregister_compiler_extension, CompilerExtension, ThreeEngine, UsdzAoMode, UsdzAoOptions,
        EMBEDDED_STANDARD_KITS_JS, MAX_COMPILER_EXTENSIONS, MAX_COMPILER_EXTENSION_BYTES,
        MAX_COMPILER_EXTENSION_NAME_CHARS, MAX_TOTAL_COMPILER_EXTENSION_BYTES,
    };
    pub use crate::glb::read_glb;
    pub use crate::glb_compress::{
        compress_glb, decompress_meshopt_glb, pool_glb_buffer_views, GlbCompression,
    };
    pub use crate::glb_validate::{validate_and_lint_glb, validate_glb_bytes};
    pub use crate::material_preset::{
        glb_has_deferred_procedural_textures, materialize_deferred_glb_textures,
        parse_deferred_material_recipe, DeferredMaterialRecipe, MAX_DEFERRED_MATERIAL_RECIPES,
        MAX_DEFERRED_SYNTH_BYTES, PRESET_DEFAULTS,
    };
    pub use crate::mcp::*;
    pub use crate::mesh_batch::{batch_static_glb, BatchStaticMode, BatchStaticStats};
    pub use crate::reference::{
        compare_scene_to_reference, compare_scene_to_reference_filtered, decode_reference_image,
        encode_rgba_png_data_url, format_reference_metrics_note, load_reference_bytes,
        ReferenceComparison, ReferenceImage, ReferenceMetrics,
    };
    pub use crate::render::*;
    pub use crate::scene::{
        clamp_max_active_local_lights, clamp_max_local_shadow_lights,
        clamp_max_local_shadow_lights_f64, compute_directional_shadow_normal_bias,
        parse_max_active_local_lights, parse_quality_preset, resolve_quality_preset_config,
        select_active_local_lights, select_active_local_lights_oriented,
        select_nearest_shadow_lights, shadow_mode_pcf_radius, shadow_mode_uses_vsm, CameraConfig,
        Diagnostic, LightMapMood3D, LocalLightCandidate, LocalShadowLightCandidate,
        MeshMaterialGroup, QualityPreset, QualityPresetAoQuality, QualityPresetConfig, SceneGraph,
        DEFAULT_MAX_ACTIVE_LOCAL_LIGHTS, DEFAULT_MAX_LOCAL_SHADOW_LIGHTS, DEFAULT_QUALITY_PRESET,
        LOCAL_LIGHT_HYSTERESIS_FACTOR, LOCAL_LIGHT_MIN_INTENSITY, LOCAL_LIGHT_REAR_WEIGHT,
        LOCAL_SHADOW_HYSTERESIS_FACTOR, MAX_ACTIVE_LOCAL_LIGHTS_LIMIT, MAX_AUTO_SHADOW_NORMAL_BIAS,
        MAX_EXPLICIT_SHADOW_NORMAL_BIAS, MAX_LOCAL_SHADOW_LIGHTS_LIMIT,
        MIN_AUTO_SHADOW_NORMAL_BIAS,
    };
    pub use crate::sim::*;
    pub use crate::spatial_lint::*;
    pub use crate::spatial_measure::*;
    pub use crate::texture_compress::{
        classify_gltf_image_roles, encode_jpeg_rgba_420, reencode_glb_textures,
        reencode_glb_textures_with, TextureCompressOptions, TextureCompressStats, TextureFormat,
        TextureRole,
    };
    pub use crate::tsl::*;

    #[cfg(any(feature = "wasm", target_arch = "wasm32"))]
    pub use crate::wasm::*;

    /// Convenience aliases for the main compilation entry points.
    pub use super::transcode_three_to_glb as compile_three_to_glb;
    pub use super::transcode_three_to_usdz as compile_three_to_usdz;

    struct TlsEngineSlot(std::mem::ManuallyDrop<Option<ThreeEngine>>);

    impl TlsEngineSlot {
        const fn new() -> Self {
            Self(std::mem::ManuallyDrop::new(None))
        }
        fn as_mut(&mut self) -> &mut Option<ThreeEngine> {
            &mut self.0
        }
        fn clear(&mut self) {
            // Explicitly drops ThreeEngine during normal execution while boa_gc TLS is alive.
            let _ = self.0.take();
        }
    }

    thread_local! {
        static THREAD_LOCAL_CACHE_ENABLED: std::cell::Cell<bool> = const { std::cell::Cell::new(true) };
        static THREAD_LOCAL_ENGINE: RefCell<TlsEngineSlot> = const { RefCell::new(TlsEngineSlot::new()) };
    }

    /// Sets whether thread-local ThreeEngine VM caching is enabled for the current thread.
    pub fn set_thread_local_cache_enabled(enabled: bool) {
        THREAD_LOCAL_CACHE_ENABLED.with(|c| c.set(enabled));
        if !enabled {
            clear_thread_local_engine();
        }
    }

    /// Returns whether thread-local ThreeEngine VM caching is enabled for the current thread.
    pub fn is_thread_local_cache_enabled() -> bool {
        THREAD_LOCAL_CACHE_ENABLED.with(|c| c.get())
    }

    /// Clears the thread-local Boa engine (and any warm Node/V8 worker) to reclaim memory.
    pub fn clear_thread_local_engine() {
        THREAD_LOCAL_ENGINE.with(|cell| {
            // Use `try_borrow_mut` so reentrant calls inside `with_three_engine` never panic;
            // extension-generation checking invalidates the cached VM on next entry.
            if let Ok(mut slot) = cell.try_borrow_mut() {
                slot.clear();
            }
        });
        #[cfg(not(target_arch = "wasm32"))]
        crate::node_engine::clear_node_worker();
    }

    fn panic_payload_message(err: &(dyn std::any::Any + Send)) -> String {
        if let Some(s) = err.downcast_ref::<&str>() {
            (*s).to_string()
        } else if let Some(s) = err.downcast_ref::<String>() {
            s.clone()
        } else {
            "unknown panic payload".to_string()
        }
    }

    /// Pre-warms the thread-local Boa context if thread-local caching is enabled.
    pub fn prewarm_thread_local_engine() -> Result<(), String> {
        if !is_thread_local_cache_enabled() {
            return Ok(());
        }
        THREAD_LOCAL_ENGINE.with(|cell| {
            let mut slot = cell.borrow_mut();
            let expected_gen = crate::engine::compiler_extensions_generation();
            if slot.as_mut().as_ref().is_some_and(|e| e.extensions_generation() != expected_gen) {
                slot.clear();
            }
            if slot.as_mut().is_none() {
                let init_res =
                    std::panic::catch_unwind(std::panic::AssertUnwindSafe(ThreeEngine::new));
                match init_res {
                    Ok(Ok(eng)) => *slot.as_mut() = Some(eng),
                    Ok(Err(e)) => return Err(e),
                    Err(panic_err) => {
                        return Err(format!(
                            "3D Transcoder failed to prewarm ThreeEngine (internal panic: {})",
                            panic_payload_message(&*panic_err)
                        ))
                    }
                }
            }
            Ok(())
        })
    }

    /// Executes a function using either the cached thread-local ThreeEngine (if caching is enabled)
    /// or a transient ThreeEngine fallback. If an error occurs in the cached engine, the engine
    /// is discarded to ensure a clean VM on subsequent calls.
    pub fn with_three_engine<F, R>(f: F) -> Result<R, String>
    where
        F: FnOnce(&mut ThreeEngine) -> Result<R, String>,
    {
        if is_thread_local_cache_enabled() {
            THREAD_LOCAL_ENGINE.with(|cell| {
                let mut slot = cell.borrow_mut();
                let expected_gen = crate::engine::compiler_extensions_generation();
                if slot.as_mut().as_ref().is_some_and(|e| e.extensions_generation() != expected_gen)
                {
                    slot.clear();
                }
                if slot.as_mut().is_none() {
                    let init_res =
                        std::panic::catch_unwind(std::panic::AssertUnwindSafe(ThreeEngine::new));
                    match init_res {
                        Ok(Ok(eng)) => *slot.as_mut() = Some(eng),
                        Ok(Err(e)) => return Err(e),
                        Err(panic_err) => {
                            return Err(format!(
                                "3D Transcoder failed to initialize ThreeEngine (internal panic: {})",
                                panic_payload_message(&*panic_err)
                            ));
                        }
                    }
                }
                let engine = slot.as_mut().as_mut().unwrap();
                let panic_res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| f(engine)));
                match panic_res {
                    Ok(Ok(res)) => Ok(res),
                    Ok(Err(err)) => {
                        slot.clear();
                        Err(err)
                    }
                    Err(panic_err) => {
                        slot.clear();
                        Err(format!(
                            "3D Transcoder encountered an internal panic ({}); safely recovered",
                            panic_payload_message(&*panic_err)
                        ))
                    }
                }
            })
        } else {
            let init_res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(ThreeEngine::new));
            let mut engine = match init_res {
                Ok(Ok(eng)) => eng,
                Ok(Err(e)) => return Err(e),
                Err(panic_err) => {
                    return Err(format!(
                        "3D Transcoder failed to initialize ThreeEngine (internal panic: {})",
                        panic_payload_message(&*panic_err)
                    ));
                }
            };
            let panic_res =
                std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| f(&mut engine)));
            match panic_res {
                Ok(res) => res,
                Err(panic_err) => Err(format!(
                    "3D Transcoder encountered an internal panic ({}); safely recovered",
                    panic_payload_message(&*panic_err)
                )),
            }
        }
    }
}

#[cfg(feature = "boa")]
pub use boa_api::*;

#[cfg(feature = "boa")]
#[derive(Debug, Clone, Default)]
pub struct ConversionResult {
    pub success: bool,
    pub glb_bytes: Vec<u8>,
    pub error_message: String,
}

/// Transcodes a Three.js scene-building script into binary GLB wire bytes via the unified
/// TypeScript `sceneToGLB` serializer.
/// Compatible with Crubit cc_bindings_from_rust.
#[cfg(feature = "boa")]
pub fn transcode_three_to_glb(script: &str) -> Result<Vec<u8>, String> {
    #[cfg(not(target_arch = "wasm32"))]
    if active_engine_kind() == JsEngineKind::Node {
        return crate::node_engine::compile_glb(script);
    }
    #[cfg(target_arch = "wasm32")]
    if active_engine_kind() == JsEngineKind::Node {
        return Err("--engine node is unavailable on WebAssembly targets".to_string());
    }
    with_three_engine(|engine| engine.compile_glb(script))
}

/// Evaluates a Three.js script and compiles to GLB with explicit control over baking `animate(t)`.
#[cfg(feature = "boa")]
pub fn transcode_three_to_glb_with_options(
    script: &str,
    bake_animations: bool,
) -> Result<Vec<u8>, String> {
    if bake_animations {
        return transcode_three_to_glb(script);
    }
    #[cfg(not(target_arch = "wasm32"))]
    if active_engine_kind() == JsEngineKind::Node {
        return crate::node_engine::compile_glb_with_options(script, false);
    }
    #[cfg(target_arch = "wasm32")]
    if active_engine_kind() == JsEngineKind::Node {
        return Err("--engine node is unavailable on WebAssembly targets".to_string());
    }
    with_three_engine(|engine| engine.compile_glb_with_options(script, false))
}

/// Evaluates a Three.js script and compiles to GLB with explicit animation baking and procedural
/// preset texture storage (`ProceduralTexturesMode::Embed` or `Defer`).
#[cfg(feature = "boa")]
pub fn transcode_three_to_glb_with_procedural_mode(
    script: &str,
    bake_animations: bool,
    mode: ProceduralTexturesMode,
) -> Result<Vec<u8>, String> {
    with_procedural_textures_mode(mode, || {
        transcode_three_to_glb_with_options(script, bake_animations)
    })
}

/// Evaluates a Three.js script and compiles to GLB with optional built-in compression
/// (`GlbCompression::None`, `GlbCompression::Quantize`, or `GlbCompression::Meshopt`).
#[cfg(feature = "boa")]
pub fn transcode_three_to_glb_with_compression(
    script: &str,
    bake_animations: bool,
    compression: crate::glb_compress::GlbCompression,
) -> Result<Vec<u8>, String> {
    let raw = transcode_three_to_glb_with_options(script, bake_animations)?;
    crate::glb_compress::compress_glb(&raw, compression)
}

/// Validates a Three.js script without serializing full GLB buffers.
#[cfg(feature = "boa")]
pub fn validate_three_script(script: &str) -> Result<SceneGraph, String> {
    #[cfg(not(target_arch = "wasm32"))]
    if active_engine_kind() == JsEngineKind::Node {
        return crate::node_engine::execute(script);
    }
    #[cfg(target_arch = "wasm32")]
    if active_engine_kind() == JsEngineKind::Node {
        return Err("--engine node is unavailable on WebAssembly targets".to_string());
    }
    with_three_engine(|engine| engine.execute(script))
}

/// Validates a Three.js script and compiles it to GLB from the **same** evaluation: returns the
/// [`SceneGraph`] (matching [`validate_three_script`] for validation; see
/// `ThreeEngine::execute_and_compile_glb` regarding traced-callback `KHR_interactivity`, which is
/// embedded in the GLB while `TL116` diagnostics are merged into `SceneGraph.diagnostics`) plus
/// the GLB bytes [`transcode_three_to_glb_with_options`] would return (with the same
/// `bake_animations`). Used by AI edit validation so an accepted edit is not compiled a second time.
#[cfg(feature = "boa")]
pub fn validate_three_script_with_glb(
    script: &str,
    bake_animations: bool,
) -> Result<(SceneGraph, Vec<u8>), String> {
    #[cfg(not(target_arch = "wasm32"))]
    if active_engine_kind() == JsEngineKind::Node {
        let scene = crate::node_engine::execute(script)?;
        let glb = crate::node_engine::compile_glb_with_options(script, bake_animations)?;
        return Ok((scene, glb));
    }
    #[cfg(target_arch = "wasm32")]
    if active_engine_kind() == JsEngineKind::Node {
        return Err("--engine node is unavailable on WebAssembly targets".to_string());
    }
    with_three_engine(|engine| engine.execute_and_compile_glb(script, bake_animations))
}

/// Evaluates a Three.js script at each timestamp in `sample_times_sec` via the active JS engine.
#[cfg(feature = "boa")]
pub fn execute_three_script_time_series(
    script: &str,
    sample_times_sec: &[f64],
) -> Result<Vec<SceneGraph>, String> {
    #[cfg(not(target_arch = "wasm32"))]
    if active_engine_kind() == JsEngineKind::Node {
        return crate::node_engine::execute_time_series(script, sample_times_sec);
    }
    #[cfg(target_arch = "wasm32")]
    if active_engine_kind() == JsEngineKind::Node {
        return Err("--engine node is unavailable on WebAssembly targets".to_string());
    }
    with_three_engine(|engine| engine.execute_time_series(script, sample_times_sec))
}

/// Like [`execute_three_script_time_series`], also returning whether the script defines any
/// time-varying hooks (`animate`, `requestAnimationFrame`, or JS interactivity handlers).
#[cfg(feature = "boa")]
pub fn execute_three_script_time_series_probed(
    script: &str,
    sample_times_sec: &[f64],
) -> Result<(Vec<SceneGraph>, bool), String> {
    #[cfg(not(target_arch = "wasm32"))]
    if active_engine_kind() == JsEngineKind::Node {
        return crate::node_engine::execute_time_series_probed(script, sample_times_sec);
    }
    #[cfg(target_arch = "wasm32")]
    if active_engine_kind() == JsEngineKind::Node {
        return Err("--engine node is unavailable on WebAssembly targets".to_string());
    }
    with_three_engine(|engine| engine.execute_time_series_probed(script, sample_times_sec))
}

/// Transcodes a Three.js scene-building script into an Apple 64-byte aligned binary USDZ archive.
#[cfg(feature = "boa")]
pub fn transcode_three_to_usdz(script: &str) -> Result<Vec<u8>, String> {
    transcode_three_to_usdz_with_ao(script, UsdzAoOptions::default())
}

/// Transcodes a Three.js script into USDZ with explicit control over baking `animate(t)`.
#[cfg(feature = "boa")]
pub fn transcode_three_to_usdz_with_options(
    script: &str,
    bake_animations: bool,
) -> Result<Vec<u8>, String> {
    if bake_animations {
        return transcode_three_to_usdz(script);
    }
    with_three_engine(|engine| {
        engine.compile_usdz_with_options(script, UsdzAoOptions::default(), false)
    })
}

/// Transcodes a Three.js scene-building script into an Apple 64-byte aligned binary USDZ archive,
/// optionally baking static vertex ambient occlusion into `primvars:displayColor`.
#[cfg(feature = "boa")]
pub fn transcode_three_to_usdz_with_ao(script: &str, ao: UsdzAoOptions) -> Result<Vec<u8>, String> {
    #[cfg(not(target_arch = "wasm32"))]
    if active_engine_kind() == JsEngineKind::Node {
        return crate::node_engine::compile_usdz_with_ao(script, ao);
    }
    #[cfg(target_arch = "wasm32")]
    if active_engine_kind() == JsEngineKind::Node {
        return Err("--engine node is unavailable on WebAssembly targets".to_string());
    }
    with_three_engine(|engine| engine.compile_usdz_with_ao(script, ao))
}

/// Transcodes a binary glTF 2.0 (GLB) buffer into an Apple 64-byte aligned binary USDZ archive.
#[cfg(feature = "boa")]
pub fn transcode_glb_to_usdz(glb: &[u8]) -> Result<Vec<u8>, String> {
    transcode_glb_to_usdz_with_ao(glb, UsdzAoOptions::default())
}

/// Transcodes a binary glTF 2.0 (GLB) buffer into an Apple 64-byte aligned binary USDZ archive,
/// optionally baking static vertex ambient occlusion into `primvars:displayColor`.
#[cfg(feature = "boa")]
pub fn transcode_glb_to_usdz_with_ao(glb: &[u8], ao: UsdzAoOptions) -> Result<Vec<u8>, String> {
    let decoded = crate::glb_compress::decompress_meshopt_glb(glb)?;
    // USDZ / QuickLook has no procedural preset runtime: materialize any deferred preset recipes
    // into real PNG textures before lowering to USD.
    let (materialized, _) = crate::material_preset::materialize_deferred_glb_textures(&decoded)?;
    #[cfg(not(target_arch = "wasm32"))]
    if active_engine_kind() == JsEngineKind::Node {
        return crate::node_engine::glb_to_usdz_with_ao(&materialized, ao);
    }
    #[cfg(target_arch = "wasm32")]
    if active_engine_kind() == JsEngineKind::Node {
        return Err("--engine node is unavailable on WebAssembly targets".to_string());
    }
    with_three_engine(|engine| engine.glb_to_usdz_with_ao(&materialized, ao))
}

/// Returns `true` when `source` or `filename` looks like an HTML document containing
/// `<three-live>`, `<xr-live>`, or `<script type="text/three">`.
#[cfg(feature = "boa")]
mod html_lint {
    use super::*;

    pub fn is_html_source(source: &str, filename: &str) -> bool {
        let lower_name = filename.to_ascii_lowercase();
        if lower_name.ends_with(".html") || lower_name.ends_with(".htm") {
            return true;
        }
        let trimmed = source.trim_start();
        if trimmed.starts_with("<!DOCTYPE")
            || trimmed.starts_with("<!doctype")
            || trimmed.starts_with("<html")
            || trimmed.starts_with("<three-live")
            || trimmed.starts_with("<xr-live")
        {
            return true;
        }
        let lower_src = source.to_ascii_lowercase();
        lower_src.contains("<three-live")
            || lower_src.contains("<xr-live")
            || lower_src.contains("type=\"text/three\"")
            || lower_src.contains("type='text/three'")
            || lower_src.contains("type=\"text/three-live\"")
            || lower_src.contains("type='text/three-live'")
    }

    const XR_ONLY_ATTRS: &[&str] = &[
        "xr-mode",
        "xr-depth",
        "xr-hands",
        "xr-hit-test",
        "xr-planes",
        "xr-meshes",
        "xr-anchors",
        "xr-lighting",
        "xr-dom-overlay",
        "spatial-measure",
        "shared-room",
        "room-id",
        "signaling-url",
        "voice",
        "passthrough",
    ];

    const XR_ONLY_PLUGINS: &[&str] = &[
        "xr-depth",
        "xr-hands",
        "spatial-measure",
        "shared-room",
        "world-understanding",
        "gaussian-splats",
        "persistent-anchors",
        "gaze-dwell",
        "magnetic-snap",
        "exploded-view",
        "spatial-locomotion",
        "spatial-audio",
        "character-controller",
        "steering-agents",
        "hit-zones",
        "objectives",
        "synth-audio",
    ];

    fn find_tag_end(s: &str, start: usize) -> Option<usize> {
        let bytes = s.as_bytes();
        let mut in_quote: Option<u8> = None;
        let mut i = start;
        while i < bytes.len() {
            let b = bytes[i];
            if let Some(q) = in_quote {
                if b == q {
                    in_quote = None;
                }
            } else if b == b'"' || b == b'\'' {
                in_quote = Some(b);
            } else if b == b'>' {
                return Some(i);
            }
            i += 1;
        }
        None
    }

    /// Parses an opening HTML tag `<tag ...>` into `(attr_name_lower, Option<attr_value>)` pairs,
    /// properly respecting single- and double-quoted attribute values.
    fn parse_open_tag_attrs(open_tag: &str) -> Vec<(String, Option<String>)> {
        let mut attrs = Vec::new();
        let bytes = open_tag.as_bytes();
        let mut i = 0usize;
        // Skip `<tag_name`
        while i < bytes.len()
            && !bytes[i].is_ascii_whitespace()
            && bytes[i] != b'>'
            && bytes[i] != b'/'
        {
            i += 1;
        }
        while i < bytes.len() {
            while i < bytes.len()
                && (bytes[i].is_ascii_whitespace() || bytes[i] == b'/' || bytes[i] == b'>')
            {
                i += 1;
            }
            if i >= bytes.len() {
                break;
            }
            let name_start = i;
            while i < bytes.len()
                && !bytes[i].is_ascii_whitespace()
                && bytes[i] != b'='
                && bytes[i] != b'>'
                && bytes[i] != b'/'
            {
                i += 1;
            }
            if i == name_start {
                i += 1;
                continue;
            }
            let name = open_tag[name_start..i].to_ascii_lowercase();
            while i < bytes.len() && bytes[i].is_ascii_whitespace() {
                i += 1;
            }
            if i < bytes.len() && bytes[i] == b'=' {
                i += 1;
                while i < bytes.len() && bytes[i].is_ascii_whitespace() {
                    i += 1;
                }
                if i < bytes.len() && (bytes[i] == b'"' || bytes[i] == b'\'') {
                    let quote = bytes[i];
                    i += 1;
                    let val_start = i;
                    while i < bytes.len() && bytes[i] != quote {
                        i += 1;
                    }
                    let val = open_tag[val_start..i].to_string();
                    if i < bytes.len() {
                        i += 1;
                    }
                    attrs.push((name, Some(val)));
                } else {
                    let val_start = i;
                    while i < bytes.len()
                        && !bytes[i].is_ascii_whitespace()
                        && bytes[i] != b'>'
                        && bytes[i] != b'/'
                    {
                        i += 1;
                    }
                    let val = open_tag[val_start..i].to_string();
                    attrs.push((name, Some(val)));
                }
            } else {
                attrs.push((name, None));
            }
        }
        attrs
    }

    fn strip_html_comments(html: &str) -> String {
        let mut out = String::with_capacity(html.len());
        let mut rest = html;
        while let Some(start) = rest.find("<!--") {
            out.push_str(&rest[..start]);
            let after_start = &rest[start + 4..];
            if let Some(end) = after_start.find("-->") {
                // Preserve newlines so line numbers remain stable if needed
                for ch in after_start[..end].chars() {
                    if ch == '\n' {
                        out.push('\n');
                    }
                }
                rest = &after_start[end + 3..];
            } else {
                return out;
            }
        }
        out.push_str(rest);
        out
    }

    fn extract_three_scripts_from_fragment(fragment: &str) -> Vec<String> {
        let mut scripts = Vec::new();
        let lower = fragment.to_ascii_lowercase();
        let mut cursor = 0usize;
        while let Some(rel) = lower[cursor..].find("<script") {
            let tag_start = cursor + rel;
            let Some(tag_end) = find_tag_end(&lower, tag_start + 7) else {
                break;
            };
            let open_tag = &fragment[tag_start..=tag_end];
            let attrs = parse_open_tag_attrs(open_tag);
            let is_three = attrs.iter().any(|(k, v)| {
                k == "type"
                    && v.as_deref()
                        .map(|s| {
                            let t = s.trim();
                            t.eq_ignore_ascii_case("text/three")
                                || t.eq_ignore_ascii_case("text/three-live")
                        })
                        .unwrap_or(false)
            });
            let content_start = tag_end + 1;
            if let Some(close_rel) = lower[content_start..].find("</script") {
                let content_end = content_start + close_rel;
                if is_three {
                    scripts.push(fragment[content_start..content_end].to_string());
                }
                cursor = content_end + 8;
            } else {
                break;
            }
        }
        scripts
    }

    #[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
    struct HtmlCapMask {
        scripts: bool,
        network: bool,
        remote_content: bool,
        camera: bool,
        microphone: bool,
        sensors: bool,
        storage: bool,
        ai: bool,
        external_handoff: bool,
    }

    impl HtmlCapMask {
        fn parse(raw_caps: Option<&str>, allow_client_scripts_attr: Option<Option<&str>>) -> Self {
            let mut mask = Self::default();
            if let Some(opt_val) = allow_client_scripts_attr {
                if opt_val.map(|v| !v.trim().eq_ignore_ascii_case("false")).unwrap_or(true) {
                    mask.scripts = true;
                }
            }
            if let Some(spec) = raw_caps {
                for raw in spec.split_whitespace() {
                    if raw.is_empty() {
                        continue;
                    }
                    let neg = raw.len() > 1 && raw.starts_with('-');
                    let tok = if neg { &raw[1..] } else { raw };
                    let val = !neg;
                    let head = tok.split('@').next().unwrap_or(tok);
                    let name = head
                        .split(':')
                        .next()
                        .unwrap_or(head)
                        .to_ascii_lowercase()
                        .replace('-', "_");
                    match name.as_str() {
                        "none" if val => mask = Self::default(),
                        "all" | "*" => {
                            mask = Self {
                                scripts: val,
                                network: val,
                                remote_content: val,
                                camera: val,
                                microphone: val,
                                sensors: val,
                                storage: val,
                                ai: val,
                                external_handoff: val,
                            };
                        }
                        "viewer" => {
                            mask.network = val;
                            mask.remote_content = val;
                            mask.camera = val;
                            mask.external_handoff = val;
                        }
                        "scripts" => mask.scripts = val,
                        "network" => mask.network = val,
                        "remote_content" => mask.remote_content = val,
                        "camera" => mask.camera = val,
                        "microphone" => mask.microphone = val,
                        "sensors" => mask.sensors = val,
                        "storage" => mask.storage = val,
                        "ai" => mask.ai = val,
                        "external_handoff" => mask.external_handoff = val,
                        _ => {}
                    }
                }
            }
            mask
        }
    }

    fn is_non_network_html_url(raw: &str) -> bool {
        let trimmed = raw.trim().to_ascii_lowercase();
        trimmed.is_empty()
            || trimmed.starts_with("data:")
            || trimmed.starts_with("blob:")
            || trimmed.starts_with("asset:")
            || trimmed.starts_with("file:")
            || trimmed.starts_with("content:")
            || trimmed.starts_with("android.resource:")
    }

    fn lint_html_element_capabilities(
        tag_name: &str,
        attrs: &[(String, Option<String>)],
        caps: HtmlCapMask,
        diagnostics: &mut Vec<Diagnostic>,
    ) {
        let find_attr = |name: &str| -> Option<Option<&str>> {
            attrs.iter().find(|(k, _)| k == name).map(|(_, v)| v.as_deref())
        };
        let bool_enabled = |name: &str| -> bool {
            find_attr(name)
                .map(|v| v.map(|s| !s.trim().eq_ignore_ascii_case("false")).unwrap_or(true))
                .unwrap_or(false)
        };
        let mode_enabled = |name: &str| -> bool {
            find_attr(name)
                .map(|v| {
                    v.map(|s| {
                        let t = s.trim();
                        !t.is_empty()
                            && !t.eq_ignore_ascii_case("none")
                            && !t.eq_ignore_ascii_case("false")
                            && !t.eq_ignore_ascii_case("off")
                    })
                    .unwrap_or(true)
                })
                .unwrap_or(false)
        };

        let mut push_missing = |feature: &str, missing: &[&str]| {
            if missing.is_empty() {
                return;
            }
            let list = missing.join(" ");
            diagnostics.push(Diagnostic {
                code: "TL403".to_string(),
                severity: "warning".to_string(),
                message: format!(
                    "<{}> declares '{}' without granting required capability '{}' in capabilities.",
                    tag_name, feature, list
                ),
                node: None,
                line: None,
                column: None,
                hint: Some(format!(
                    "Add '{}' to <{} capabilities=\"...\"> so '{}' is permitted at runtime.",
                    list, tag_name, feature
                )),
            });
        };

        if let Some(opt_val) = find_attr("script-src") {
            let mut missing = Vec::new();
            if !caps.scripts {
                missing.push("scripts");
            }
            if let Some(url) = opt_val.filter(|u| !is_non_network_html_url(u)) {
                let _ = url;
                if !caps.remote_content {
                    missing.push("remote_content");
                }
                if !caps.network {
                    missing.push("network");
                }
            }
            push_missing("script-src", &missing);
        }

        for url_attr in ["src", "ios-src", "poster", "texture-pack"] {
            if let Some(Some(url)) = find_attr(url_attr) {
                if !is_non_network_html_url(url) {
                    let mut missing = Vec::new();
                    if !caps.remote_content {
                        missing.push("remote_content");
                    }
                    if !caps.network {
                        missing.push("network");
                    }
                    push_missing(url_attr, &missing);
                }
            }
        }

        for env_attr in ["environment-image", "skybox-image"] {
            if let Some(Some(url)) = find_attr(env_attr) {
                let t = url.trim();
                let builtin = t.eq_ignore_ascii_case("neutral")
                    || t.eq_ignore_ascii_case("legacy")
                    || t.eq_ignore_ascii_case("none");
                if !builtin && !is_non_network_html_url(t) {
                    let mut missing = Vec::new();
                    if !caps.remote_content {
                        missing.push("remote_content");
                    }
                    if !caps.network {
                        missing.push("network");
                    }
                    push_missing(env_attr, &missing);
                }
            }
        }

        let xr_mode = find_attr("xr-mode").and_then(|v| v).map(|v| v.trim());
        let explicit_ar_mode = xr_mode.map(|v| v.eq_ignore_ascii_case("ar")).unwrap_or(false);
        let explicit_vr_mode = xr_mode.map(|v| v.eq_ignore_ascii_case("vr")).unwrap_or(false);
        if (bool_enabled("ar") || explicit_ar_mode) && !caps.camera && !caps.external_handoff {
            let feat = if bool_enabled("ar") { "ar" } else { "xr-mode=\"ar\"" };
            push_missing(feat, &["camera"]);
        }
        if explicit_vr_mode && !caps.sensors {
            push_missing("xr-mode=\"vr\"", &["sensors"]);
        }

        for sensor_attr in ["xr-depth", "xr-hands", "world-understanding", "depth-particles"] {
            if mode_enabled(sensor_attr) && !caps.sensors {
                push_missing(sensor_attr, &["sensors"]);
            }
        }
        if bool_enabled("webmcp-allow-depth") && !caps.sensors {
            push_missing("webmcp-allow-depth", &["sensors"]);
        }

        if bool_enabled("allow-remote-splats") {
            let mut missing = Vec::new();
            if !caps.remote_content {
                missing.push("remote_content");
            }
            if !caps.network {
                missing.push("network");
            }
            push_missing("allow-remote-splats", &missing);
        }

        if mode_enabled("shared-room") && !caps.network {
            push_missing("shared-room", &["network"]);
        }
        if bool_enabled("shared-room-voice") {
            let mut missing = Vec::new();
            if !caps.network {
                missing.push("network");
            }
            if !caps.microphone {
                missing.push("microphone");
            }
            push_missing("shared-room-voice", &missing);
        }

        if mode_enabled("persistent-anchors") && !caps.storage {
            push_missing("persistent-anchors", &["storage"]);
        }
        if bool_enabled("persist-url-hash") && !caps.storage {
            push_missing("persist-url-hash", &["storage"]);
        }

        for ai_attr in ["ai-endpoint", "ai-image-endpoint"] {
            if let Some(Some(v)) = find_attr(ai_attr) {
                if !v.trim().is_empty() {
                    let mut missing = Vec::new();
                    if !caps.scripts {
                        missing.push("scripts");
                    }
                    if !caps.ai {
                        missing.push("ai");
                    }
                    if !caps.network {
                        missing.push("network");
                    }
                    push_missing(ai_attr, &missing);
                }
            }
        }

        if bool_enabled("ai-voice-button") || mode_enabled("ai-voice-url") {
            let feat =
                if bool_enabled("ai-voice-button") { "ai-voice-button" } else { "ai-voice-url" };
            let mut missing = Vec::new();
            if !caps.scripts {
                missing.push("scripts");
            }
            if !caps.ai {
                missing.push("ai");
            }
            if !caps.network {
                missing.push("network");
            }
            if !caps.microphone {
                missing.push("microphone");
            }
            push_missing(feat, &missing);
        }
    }

    fn lint_scene_traits_against_html_capabilities(
        scene: &SceneGraph,
        caps: HtmlCapMask,
        diagnostics: &mut Vec<Diagnostic>,
    ) {
        let mut push_trait_missing = |node_name: &str, trait_name: &str, missing: &[&str]| {
            if missing.is_empty() {
                return;
            }
            let list = missing.join(" ");
            diagnostics.push(Diagnostic {
            code: "TL403".to_string(),
            severity: "warning".to_string(),
            message: format!(
                "Node '{}' uses 'userData.xr.{}' without host capability '{}'.",
                node_name, trait_name, list
            ),
            node: if node_name.is_empty() { None } else { Some(node_name.to_string()) },
            line: None,
            column: None,
            hint: Some(format!(
                "Grant '{}' in the host element's capabilities attribute to enable 'userData.xr.{}'.",
                list, trait_name
            )),
        });
        };

        for node in &scene.nodes {
            let Some(xr) = node.xr_normalized.as_ref().or(node.xr_traits.as_ref()) else {
                continue;
            };
            let Some(obj) = xr.as_object() else {
                continue;
            };
            if let Some(splat_url) = obj.get("splatUrl").and_then(|v| v.as_str()) {
                if !is_non_network_html_url(splat_url) {
                    let mut missing = Vec::new();
                    if !caps.remote_content {
                        missing.push("remote_content");
                    }
                    if !caps.network {
                        missing.push("network");
                    }
                    push_trait_missing(&node.name, "splatUrl", &missing);
                }
            }
            for (audio_key, label) in [("audioEmitter", "audioEmitter.src"), ("audio", "audio.src")]
            {
                if let Some(audio_obj) = obj.get(audio_key).and_then(|v| v.as_object()) {
                    let has_preset = audio_obj
                        .get("preset")
                        .and_then(|v| v.as_str())
                        .map(|s| !s.trim().is_empty())
                        .unwrap_or(false);
                    if !has_preset {
                        if let Some(src) = audio_obj.get("src").and_then(|v| v.as_str()) {
                            if !is_non_network_html_url(src) {
                                let mut missing = Vec::new();
                                if !caps.remote_content {
                                    missing.push("remote_content");
                                }
                                if !caps.network {
                                    missing.push("network");
                                }
                                push_trait_missing(&node.name, label, &missing);
                                break;
                            }
                        }
                    }
                }
            }
            let persist_anchor = obj
                .get("anchorPersist")
                .and_then(|v| v.as_object())
                .and_then(|a| a.get("persist"))
                .and_then(|v| v.as_bool())
                .unwrap_or(false)
                || obj
                    .get("anchor")
                    .and_then(|v| v.as_object())
                    .and_then(|a| a.get("persist"))
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);
            if persist_anchor && !caps.storage {
                push_trait_missing(&node.name, "anchor.persist", &["storage"]);
            }
            if obj.get("holdToAsk").filter(|v| !v.is_null() && v.as_bool() != Some(false)).is_some()
            {
                let mut missing = Vec::new();
                if !caps.ai {
                    missing.push("ai");
                }
                if !caps.network {
                    missing.push("network");
                }
                if !caps.microphone {
                    missing.push("microphone");
                }
                push_trait_missing(&node.name, "holdToAsk", &missing);
            }
            if obj
                .get("worldUnderstanding")
                .filter(|v| !v.is_null() && v.as_bool() != Some(false))
                .is_some()
                && !caps.sensors
            {
                push_trait_missing(&node.name, "worldUnderstanding", &["sensors"]);
            }
        }
    }

    /// Extracts `<script type="text/three">` blocks from an HTML document and validates
    /// `<three-live>` / `<xr-live>` host attributes (`TL401`, `TL402`, `TL403`).
    pub fn extract_and_lint_html(html: &str) -> (Vec<String>, Vec<Diagnostic>) {
        let (scripts, diagnostics, _) = extract_and_lint_html_with_caps(html);
        (scripts, diagnostics)
    }

    fn extract_and_lint_html_with_caps(
        html: &str,
    ) -> (Vec<String>, Vec<Diagnostic>, Vec<(String, HtmlCapMask)>) {
        let cleaned = strip_html_comments(html);
        let mut scripts = Vec::new();
        let mut scoped_scripts: Vec<(String, HtmlCapMask)> = Vec::new();
        let mut diagnostics = Vec::new();
        let lower = cleaned.to_ascii_lowercase();

        for tag_name in ["three-live", "xr-live"] {
            let open_pat = format!("<{}", tag_name);
            let close_pat = format!("</{}", tag_name);
            let mut cursor = 0usize;
            while let Some(rel) = lower[cursor..].find(&open_pat) {
                let tag_start = cursor + rel;
                let after_name = tag_start + open_pat.len();
                if after_name < lower.len() {
                    let next_b = lower.as_bytes()[after_name];
                    if !next_b.is_ascii_whitespace() && next_b != b'>' && next_b != b'/' {
                        cursor = after_name;
                        continue;
                    }
                }
                let Some(open_end) = find_tag_end(&lower, after_name) else {
                    break;
                };
                let open_tag = &cleaned[tag_start..=open_end];
                let attrs = parse_open_tag_attrs(open_tag);
                let has_attr = |name: &str| attrs.iter().any(|(k, _)| k == name);
                let get_attr = |name: &str| -> Option<&str> {
                    attrs.iter().find(|(k, _)| k == name).and_then(|(_, v)| v.as_deref())
                };
                let allow_scripts_attr = attrs
                    .iter()
                    .find(|(k, _)| k == "allow-client-scripts")
                    .map(|(_, v)| v.as_deref());
                let elem_caps = HtmlCapMask::parse(get_attr("capabilities"), allow_scripts_attr);

                let is_self_closing = open_tag.trim_end().ends_with("/>");
                let inner_start = open_end + 1;
                let (inner_html, inner_lower, next_cursor) = if is_self_closing {
                    ("", "", inner_start)
                } else if let Some(close_rel) = lower[inner_start..].find(&close_pat) {
                    let close_start = inner_start + close_rel;
                    (
                        &cleaned[inner_start..close_start],
                        &lower[inner_start..close_start],
                        close_start + close_pat.len(),
                    )
                } else {
                    (&cleaned[inner_start..], &lower[inner_start..], cleaned.len())
                };

                let elem_scripts = extract_three_scripts_from_fragment(inner_html);
                let has_script_attr = has_attr("script");
                if (!elem_scripts.is_empty() || has_script_attr) && !elem_caps.scripts {
                    diagnostics.push(Diagnostic {
                    code: "TL401".to_string(),
                    severity: "error".to_string(),
                    message: format!(
                        "<{}> contains an inline <script type=\"text/three\"> without granting 'scripts' in capabilities (or 'allow-client-scripts').",
                        tag_name
                    ),
                    node: None,
                    line: None,
                    column: None,
                    hint: Some(format!(
                        "Add 'capabilities=\"scripts\"' (or 'allow-client-scripts') to <{}> so the sandboxed script runner is permitted to execute.",
                        tag_name
                    )),
                });
                }
                lint_html_element_capabilities(tag_name, &attrs, elem_caps, &mut diagnostics);
                for s in elem_scripts {
                    scoped_scripts.push((s.clone(), elem_caps));
                    scripts.push(s);
                }

                if tag_name == "three-live" {
                    let mut flagged = Vec::new();
                    for &xr_attr in XR_ONLY_ATTRS {
                        if has_attr(xr_attr) {
                            flagged.push(xr_attr.to_string());
                        }
                    }
                    if let Some(plugins_val) = get_attr("plugins") {
                        for token in
                            plugins_val.split(|c: char| c == ',' || c.is_ascii_whitespace())
                        {
                            let t = token.trim().to_ascii_lowercase();
                            if XR_ONLY_PLUGINS.contains(&t.as_str()) && !flagged.contains(&t) {
                                flagged.push(t);
                            }
                        }
                    }
                    if inner_lower.contains("slot=\"spatial\"")
                        || inner_lower.contains("slot='spatial'")
                    {
                        flagged.push("<div slot=\"spatial\">".to_string());
                    }
                    if inner_lower.contains("<xr-anchor") {
                        flagged.push("<xr-anchor>".to_string());
                    }
                    for feat in flagged {
                        diagnostics.push(Diagnostic {
                        code: "TL402".to_string(),
                        severity: "warning".to_string(),
                        message: format!(
                            "<three-live> element uses <xr-live>-only feature '{}'; it will be ignored unless upgraded to <xr-live>.",
                            feat
                        ),
                        node: None,
                        line: None,
                        column: None,
                        hint: Some(
                            "Replace <three-live> with <xr-live> and include xr-live.min.js (plus xr-live-spatial.min.js or xr-live-sim.min.js if needed)."
                                .to_string(),
                        ),
                    });
                    }
                }

                cursor = next_cursor;
            }
        }

        if scripts.is_empty() {
            scripts = extract_three_scripts_from_fragment(&cleaned);
        }

        (scripts, diagnostics, scoped_scripts)
    }

    /// Extracts either raw JS source or `<script type="text/three">` blocks from HTML source,
    /// returning `(combined_script, html_diagnostics)`.
    pub fn extract_script_from_source(source: &str) -> (String, Vec<Diagnostic>) {
        if is_html_source(source, "") {
            let (scripts, diags) = extract_and_lint_html(source);
            (scripts.join("\n;\n"), diags)
        } else {
            (source.to_string(), Vec::new())
        }
    }

    /// Validates a `.js` or `.html` scene source, returning the extracted [`SceneGraph`] (when JS
    /// execution succeeded) along with all structured `TL1xx`, `TL2xx`, and `TL4xx` diagnostics.
    pub fn validate_scene_source(
        source: &str,
        filename: &str,
    ) -> (Option<SceneGraph>, Vec<Diagnostic>) {
        if is_html_source(source, filename) {
            let (scripts, mut html_diags, scoped_scripts) = extract_and_lint_html_with_caps(source);
            if scripts.is_empty() {
                return (
                    Some(SceneGraph { diagnostics: html_diags.clone(), ..Default::default() }),
                    html_diags,
                );
            }
            let combined = scripts.join("\n;\n");
            let sw = crate::time::Stopwatch::start();
            match validate_three_script(&combined) {
                Ok(mut scene) => {
                    let elapsed_ms = sw.elapsed_ms();
                    push_texture_quota_diagnostic(&mut scene);
                    push_portability_limit_warnings(&mut scene, combined.len(), Some(elapsed_ms));
                    if let Some(&(_, first_caps)) = scoped_scripts.first() {
                        let uniform = scoped_scripts.iter().all(|(_, c)| *c == first_caps);
                        if uniform {
                            lint_scene_traits_against_html_capabilities(
                                &scene,
                                first_caps,
                                &mut html_diags,
                            );
                        } else {
                            for (elem_script, elem_caps) in &scoped_scripts {
                                if let Ok(elem_scene) = validate_three_script(elem_script) {
                                    lint_scene_traits_against_html_capabilities(
                                        &elem_scene,
                                        *elem_caps,
                                        &mut html_diags,
                                    );
                                }
                            }
                        }
                    }
                    let mut all_diags = html_diags;
                    all_diags.append(&mut scene.diagnostics);
                    scene.diagnostics = all_diags.clone();
                    (Some(scene), all_diags)
                }
                Err(err_msg) => {
                    html_diags.push(classify_script_error(&err_msg, &combined));
                    (None, html_diags)
                }
            }
        } else {
            let sw = crate::time::Stopwatch::start();
            match validate_three_script(source) {
                Ok(mut scene) => {
                    let elapsed_ms = sw.elapsed_ms();
                    push_texture_quota_diagnostic(&mut scene);
                    push_portability_limit_warnings(&mut scene, source.len(), Some(elapsed_ms));
                    let diags = scene.diagnostics.clone();
                    (Some(scene), diags)
                }
                Err(err_msg) => {
                    let diag = classify_script_error(&err_msg, source);
                    (None, vec![diag])
                }
            }
        }
    }

    fn count_unique_textures(scene: &SceneGraph) -> usize {
        let mut uris = std::collections::HashSet::new();
        for m in &scene.materials {
            for t in [
                &m.base_color_texture,
                &m.metallic_roughness_texture,
                &m.normal_texture,
                &m.emissive_texture,
                &m.occlusion_texture,
                &m.lightmap_texture,
            ] {
                if let Some(u) = t.as_deref().filter(|u| !u.is_empty()) {
                    uris.insert(u);
                }
            }
            for mood_entry in m.lightmap_moods.values() {
                if !mood_entry.texture.is_empty() {
                    uris.insert(mood_entry.texture.as_str());
                }
            }
            if let Some(el) = m.lightmap_electric.as_ref().filter(|e| !e.texture.is_empty()) {
                uris.insert(el.texture.as_str());
            }
        }
        uris.len()
    }

    /// Flags scenes whose materials reference more unique texture images than the active
    /// `max_textures` ceiling, so `validate` / `render` report the same quota failure that
    /// `.glb` / `.usdz` export would hit (identical images are shared, matching the GLB writer).
    pub(crate) fn push_texture_quota_diagnostic(scene: &mut SceneGraph) {
        let max_textures = constants::active_limits().max_textures;
        let n = count_unique_textures(scene);
        if n > max_textures {
            scene.diagnostics.push(Diagnostic {
                code: "TL105".to_string(),
                severity: "error".to_string(),
                message: format!(
                    "Scene uses {} unique textures, exceeding SECURITY_3D_MAX_TEXTURES ({}); .glb and \
                     .usdz export will fail.",
                    n, max_textures
                ),
                hint: Some(
                    "Share textures between materials. Each THREE.ProceduralTexture preset adds up to 3 \
                     textures: reuse one preset result across meshes, pass normalStrength: 0 to skip \
                     its normal map, or for local CLI/MCP authoring pass --limits-profile web|studio \
                     (or --max-textures)."
                        .to_string(),
                ),
                ..Default::default()
            });
        }
    }

    /// Emits a non-fatal `TL108` portability warning when a scene compiles under relaxed
    /// [`CompilerLimits`] but exceeds one or more default strict sandbox/mobile ceilings.
    pub(crate) fn push_portability_limit_warnings(
        scene: &mut SceneGraph,
        source_bytes: usize,
        exec_ms: Option<f64>,
    ) {
        let active = constants::active_limits();
        if active.is_within_strict() {
            return;
        }
        let strict = constants::CompilerLimits::strict();
        let total_vertices: usize = scene.meshes.iter().map(|m| m.positions.len()).sum();
        let total_indices: usize = scene.meshes.iter().map(|m| m.indices.len()).sum();
        let unique_textures = count_unique_textures(scene);

        let mut exceeded: Vec<String> = Vec::new();
        if total_vertices > strict.max_vertices {
            exceeded.push(format!("vertices {} > {}", total_vertices, strict.max_vertices));
        }
        if total_indices > strict.max_indices {
            exceeded.push(format!("indices {} > {}", total_indices, strict.max_indices));
        }
        if scene.meshes.len() > strict.max_meshes {
            exceeded.push(format!("meshes {} > {}", scene.meshes.len(), strict.max_meshes));
        }
        if scene.nodes.len() > strict.max_scene_nodes() {
            exceeded.push(format!("nodes {} > {}", scene.nodes.len(), strict.max_scene_nodes()));
        }
        if unique_textures > strict.max_textures {
            exceeded.push(format!("textures {} > {}", unique_textures, strict.max_textures));
        }
        if source_bytes > strict.max_script_bytes {
            exceeded.push(format!("script {} bytes > {}", source_bytes, strict.max_script_bytes));
        }
        if let Some(ms) = exec_ms {
            if ms > strict.execution_ceiling_ms as f64 {
                exceeded.push(format!("exec {:.0} ms > {} ms", ms, strict.execution_ceiling_ms));
            }
        }
        if exceeded.is_empty() {
            return;
        }
        scene.diagnostics.push(Diagnostic {
            code: "TL108".to_string(),
            severity: "warning".to_string(),
            message: format!(
                "Scene exceeds default strict sandbox/mobile limits (active profile: {}): {}.",
                active.profile_name(),
                exceeded.join(", ")
            ),
            hint: Some(
                "This scene works under your relaxed local limits (and exported GLB/web Three.js), \
                 but will fail strict mobile/untrusted sandbox compilation unless trimmed back \
                 within defaults."
                    .to_string(),
            ),
            ..Default::default()
        });
    }

    /// Validates a `.js` or `.html` scene source and runs the full Phase 2 spatial, frustum,
    /// grounding, and lighting linter (`TL301–TL307`), returning a structured [`ValidationReport`].
    pub fn validate_and_lint_scene(
        source: &str,
        filename: &str,
        execution_time_ms: f64,
    ) -> ValidationReport {
        let (scene_opt, base_diags) = validate_scene_source(source, filename);
        build_validation_report(filename, execution_time_ms, scene_opt.as_ref(), base_diags)
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn test_permissive_llm_fallbacks_compile_to_glb_and_usdz() {
            let script = r#"
            const aspect = window.innerWidth / window.innerHeight;
            const shaderMat = new THREE.ShaderMaterial({
                uniforms: { color: { value: new THREE.Color(0x00ff88) } },
                vertexShader: 'void main() { gl_Position = vec4(0.0); }',
                fragmentShader: 'void main() { gl_FragColor = vec4(1.0); }'
            });
            const icosa = new THREE.Mesh(new THREE.IcosahedronGeometry(0.5, 1), shaderMat);
            scene.add(icosa);

            const capsule = new THREE.Mesh(
                new THREE.CapsuleGeometry(0.25, 0.8),
                new THREE.MeshStandardMaterial({ color: 0x3b82f6 })
            );
            scene.add(capsule);

            const spot = new THREE.SpotLight(0xffffff, 2.0);
            spot.position.set(1, 3, 2);
            scene.add(spot);

            function animate() {
                requestAnimationFrame(animate);
            }
            animate();
        "#;

            let glb = transcode_three_to_glb(script).expect(
                "LLM script with ShaderMaterial fallback and real Three.js features should compile to GLB",
            );
            assert!(glb.len() > 100);
            assert_eq!(&glb[0..4], b"glTF");

            let usdz = transcode_three_to_usdz(script).expect(
                "LLM script with ShaderMaterial fallback and real Three.js features should compile to USDZ",
            );
            assert!(usdz.len() > 100);
            assert_eq!(&usdz[0..2], b"PK");

            // Hallucinated symbols and browser-only APIs fail loudly with TL110/TL111
            let err_unknown = transcode_three_to_glb("new THREE.HallucinatedGeometry(1, 2);")
                .expect_err("unknown THREE symbol should fail with TL110");
            assert!(err_unknown.contains("[TL110]"), "expected TL110, got: {}", err_unknown);

            // Static OrbitControls lowers cleanly to scenes[0].extras.threeLive.cameraOptions
            let orbit_glb = transcode_three_to_glb(
                r#"
                const box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ color: 0x3b82f6 }));
                scene.add(box);
                camera.position.set(0, 2, 5);
                const controls = new THREE.OrbitControls(camera, document.createElement('canvas'));
                controls.target.set(0, 1, 0);
                controls.minDistance = 2;
                controls.maxDistance = 10;
                controls.minPolarAngle = 0.2;
                controls.maxPolarAngle = 1.5;
                controls.autoRotate = true;
                controls.autoRotateSpeed = 2.0;
                controls.enablePan = false;
                controls.enableZoom = false;
                controls.update();
                "#,
            )
            .expect("static OrbitControls should lower cleanly to GLB");
            let orbit_json_len =
                u32::from_le_bytes([orbit_glb[12], orbit_glb[13], orbit_glb[14], orbit_glb[15]])
                    as usize;
            let orbit_json = std::str::from_utf8(&orbit_glb[20..20 + orbit_json_len]).unwrap();
            assert!(
                orbit_json.contains("\"cameraOptions\"")
                    && orbit_json.contains("\"cameraTarget\":\"0m 1m 0m\"")
                    && orbit_json.contains("\"rotationPerSecond\":\"12deg\"")
                    && orbit_json.contains("\"disablePan\":true")
                    && orbit_json.contains("\"disableZoom\":true")
                    && orbit_json.contains("\"cameras\""),
                "OrbitControls GLB must serialize cameraOptions and oriented glTF camera, got: {}",
                orbit_json
            );

            // Runtime event handlers on OrbitControls still fail with TL111
            let err_orbit_evt = transcode_three_to_glb(
                "const c = new THREE.OrbitControls(camera, document.createElement('canvas')); c.addEventListener('change', () => {});",
            )
            .expect_err("OrbitControls.addEventListener should fail with TL111");
            assert!(err_orbit_evt.contains("[TL111]"), "expected TL111, got: {}", err_orbit_evt);

            // Self-contained scene.userData.threeLive round-trip & strict sanitization (Boa)
            let tl_glb = transcode_three_to_glb(
                r#"
                scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()));
                scene.userData.threeLive = {
                    title: "  Modern Residence  ",
                    subtitle: "San Francisco, CA",
                    buildCmd: "rm -rf /",
                    photorealApiKey: "sk-secret",
                    entry: "house.js",
                    cameraOptions: {
                        cameraOrbit: "30deg 88.5deg 23.1m",
                        cameraTarget: "-0.5m 3.2m 3.5m",
                        fieldOfView: "38deg",
                        minFieldOfView: "12deg",
                        maxFieldOfView: "60deg",
                    },
                    viewer: {
                        toneMapping: "aces",
                        exposure: "auto",
                        exposureMin: 0.85,
                        ambientOcclusion: "gtao",
                        maxActiveLocalLights: 44,
                        evilKey: "drop",
                    },
                };
                "#,
            )
            .expect("scene.userData.threeLive should compile cleanly to GLB");
            let tl_json_len =
                u32::from_le_bytes([tl_glb[12], tl_glb[13], tl_glb[14], tl_glb[15]]) as usize;
            let tl_json = std::str::from_utf8(&tl_glb[20..20 + tl_json_len]).unwrap();
            assert!(
                tl_json.contains("\"title\":\"Modern Residence\"")
                    && tl_json.contains("\"subtitle\":\"San Francisco, CA\"")
                    && tl_json.contains("\"cameraOrbit\":\"30deg 88.5deg 23.1m\"")
                    && tl_json.contains("\"fieldOfView\":\"38deg\"")
                    && tl_json.contains("\"minFieldOfView\":\"12deg\"")
                    && tl_json.contains("\"maxFieldOfView\":\"60deg\"")
                    && tl_json.contains("\"toneMapping\":\"aces\"")
                    && tl_json.contains("\"exposure\":\"auto\"")
                    && tl_json.contains("\"ambientOcclusion\":\"gtao\"")
                    && tl_json.contains("\"maxActiveLocalLights\":44"),
                "GLB must serialize sanitized scenes[0].extras.threeLive, got: {}",
                tl_json
            );
            assert!(
                !tl_json.contains("buildCmd")
                    && !tl_json.contains("sk-secret")
                    && !tl_json.contains("photorealApiKey")
                    && !tl_json.contains("\"entry\"")
                    && !tl_json.contains("evilKey"),
                "GLB must strip disallowed keys from scenes[0].extras.threeLive, got: {}",
                tl_json
            );
            let (tl_scene, tl_diags) = crate::glb_validate::validate_glb_bytes(&tl_glb);
            assert!(
                tl_scene.is_some(),
                "validate_glb_bytes should parse GLB with scenes[0].extras.threeLive"
            );
            assert!(
                tl_diags.is_empty(),
                "validate_glb_bytes must report no errors/warnings for scenes[0].extras.threeLive, got: {:?}",
                tl_diags
            );

            // EffectComposer + RenderPass + UnrealBloomPass lowers cleanly to scenes[0].extras.xr.bloom
            let bloom_glb = transcode_three_to_glb(
                r#"
                const renderer = new THREE.WebGLRenderer();
                const box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0x38bdf8, emissiveIntensity: 2 }));
                scene.add(box);
                const composer = new THREE.EffectComposer(renderer);
                composer.addPass(new THREE.RenderPass(scene, camera));
                const bloomPass = new THREE.UnrealBloomPass(new THREE.Vector2(512, 512), 1.25, 0.55, 0.7);
                composer.addPass(bloomPass);
                composer.render();
                "#,
            )
            .expect("EffectComposer + RenderPass + UnrealBloomPass should lower cleanly to GLB");
            let bloom_json_len =
                u32::from_le_bytes([bloom_glb[12], bloom_glb[13], bloom_glb[14], bloom_glb[15]])
                    as usize;
            let bloom_json = std::str::from_utf8(&bloom_glb[20..20 + bloom_json_len]).unwrap();
            assert!(
                bloom_json.contains("\"bloom\"")
                    && bloom_json.contains("\"strength\":1.25")
                    && bloom_json.contains("\"threshold\":0.7")
                    && bloom_json.contains("\"radius\":0.55"),
                "EffectComposer GLB must serialize scenes[0].extras.xr.bloom, got: {}",
                bloom_json
            );

            // Unsupported composer passes and loaders still fail with TL111
            let err_pass = transcode_three_to_glb(
                "const composer = new THREE.EffectComposer(new THREE.WebGLRenderer()); composer.addPass({ custom: true });",
            )
            .expect_err("unknown EffectComposer pass should fail with TL111");
            assert!(err_pass.contains("[TL111]"), "expected TL111, got: {}", err_pass);

            let err_gltf = transcode_three_to_glb("new THREE.GLTFLoader();")
                .expect_err("GLTFLoader should fail with TL111");
            assert!(err_gltf.contains("[TL111]"), "expected TL111, got: {}", err_gltf);

            let err_pmrem =
                transcode_three_to_glb("new THREE.PMREMGenerator(new THREE.WebGLRenderer());")
                    .expect_err("PMREMGenerator should fail with TL111");
            assert!(err_pmrem.contains("[TL111]"), "expected TL111, got: {}", err_pmrem);
        }

        #[test]
        fn test_instanced_mesh_and_material_variants_compile_to_glb_and_usdz() {
            let script = r#"
            const midnight = new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.2 });
            const gold = new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.3, metalness: 0.9 });
            const body = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 0.2), midnight);
            body.name = 'WatchCase';
            body.userData.variants = {
                'Midnight': midnight,
                'Solar Gold': gold,
            };
            scene.add(body);

            const studGeo = new THREE.CylinderGeometry(0.05, 0.05, 0.1, 8);
            const studMat = new THREE.MeshStandardMaterial({ color: 0xffffff });
            const studs = new THREE.InstancedMesh(studGeo, studMat, 4);
            studs.name = 'Studs';
            for (let i = 0; i < 4; i++) {
                const m = new THREE.Matrix4().makeTranslation(i * 0.4, 0, 0);
                studs.setMatrixAt(i, m);
                studs.setColorAt(i, new THREE.Color(0xff0000));
            }
            scene.add(studs);
        "#;

            let glb = transcode_three_to_glb(script)
                .expect("InstancedMesh + variants should compile to GLB");
            assert!(glb.len() > 200);
            let json_len = u32::from_le_bytes([glb[12], glb[13], glb[14], glb[15]]) as usize;
            let json_str = std::str::from_utf8(&glb[20..20 + json_len]).unwrap();
            assert!(
                json_str.contains("KHR_materials_variants"),
                "GLB JSON must include KHR_materials_variants"
            );
            assert!(
                json_str.contains("EXT_mesh_gpu_instancing"),
                "GLB JSON must include EXT_mesh_gpu_instancing"
            );
            assert!(json_str.contains("Solar Gold"), "GLB JSON must include Solar Gold variant");

            let usdz = transcode_three_to_usdz(script)
                .expect("InstancedMesh + variants should compile to USDZ");
            assert!(usdz.len() > 200);
            assert_eq!(&usdz[0..2], b"PK");
        }

        #[test]
        fn test_html_capabilities_satisfy_tl401_and_lint_tl403() {
            let ok_html = r#"
            <xr-live capabilities="scripts network remote_content sensors storage">
              <script type="text/three">
                const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
                m.name = 'Crate';
                m.userData.xr = {
                  splatUrl: 'https://cdn.example.com/room.spz',
                  anchor: { target: 'table', persist: true },
                  worldUnderstanding: { planes: true }
                };
                scene.add(m);
              </script>
            </xr-live>
        "#;
            let (_, ok_diags) = validate_scene_source(ok_html, "ok.html");
            assert!(
                !ok_diags.iter().any(|d| d.code == "TL401" || d.code == "TL403"),
                "Expected zero TL401/TL403 diagnostics when capabilities are granted, got: {:?}",
                ok_diags
            );

            let missing_html = r#"
            <xr-live capabilities="scripts" xr-hands="gestures" shared-room="lobby" persistent-anchors="room1">
              <script type="text/three">
                const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
                m.name = 'Speaker';
                m.userData.xr = {
                  splatUrl: 'https://cdn.example.com/room.spz',
                  audio: { src: 'https://cdn.example.com/clip.mp3' },
                  holdToAsk: { prompt: 'What is this?' }
                };
                scene.add(m);
              </script>
            </xr-live>
        "#;
            let (_, diags) = validate_scene_source(missing_html, "missing.html");
            assert!(!diags.iter().any(|d| d.code == "TL401"));
            let tl403: Vec<&str> =
                diags.iter().filter(|d| d.code == "TL403").map(|d| d.message.as_str()).collect();
            assert!(tl403.iter().any(|m| m.contains("xr-hands")));
            assert!(tl403.iter().any(|m| m.contains("shared-room")));
            assert!(tl403.iter().any(|m| m.contains("persistent-anchors")));
            assert!(tl403.iter().any(|m| m.contains("userData.xr.splatUrl")));
            assert!(tl403.iter().any(|m| m.contains("userData.xr.audio.src")));
            assert!(tl403.iter().any(|m| m.contains("userData.xr.holdToAsk")));

            // Audit regressions: `texture-pack`, `xr-mode="vr"`, `allow-client-scripts` +
            // `-scripts` negation, and multi-element HTML capability isolation.
            let lockdown_html = r#"
            <xr-live allow-client-scripts capabilities="none" texture-pack="https://cdn.example.com/p.json" xr-mode="vr">
              <script type="text/three">
                scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()));
              </script>
            </xr-live>
        "#;
            let (_, lock_diags) = validate_scene_source(lockdown_html, "lockdown.html");
            assert!(
                lock_diags.iter().any(|d| d.code == "TL401"),
                "capabilities=\"none\" must override allow-client-scripts and emit TL401"
            );
            assert!(lock_diags
                .iter()
                .any(|d| d.code == "TL403" && d.message.contains("texture-pack")));
            assert!(lock_diags
                .iter()
                .any(|d| d.code == "TL403" && d.message.contains("xr-mode=\"vr\"")));

            let multi_html = r#"
            <xr-live capabilities="all">
              <script type="text/three">
                const a = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
                a.name = 'AllowedBox';
                a.userData.xr = { holdToAsk: { prompt: 'Hi' } };
                scene.add(a);
              </script>
            </xr-live>
            <xr-live capabilities="scripts">
              <script type="text/three">
                const b = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
                b.name = 'RestrictedSplat';
                b.userData.xr = { splatUrl: 'https://cdn.example.com/room.spz' };
                scene.add(b);
              </script>
            </xr-live>
        "#;
            let (_, multi_diags) = validate_scene_source(multi_html, "multi.html");
            assert!(
            multi_diags
                .iter()
                .any(|d| d.code == "TL403" && d.message.contains("RestrictedSplat")),
            "Restricted sibling element must still receive TL403 even when another element has capabilities=\"all\""
        );
            assert!(!multi_diags
                .iter()
                .any(|d| d.code == "TL403" && d.message.contains("AllowedBox")));
        }

        #[test]
        fn test_c1_raf_set_animation_loop_virtual_clock_and_mixer() {
            // 1. Named function animate(ts) + requestAnimationFrame(animate) + performance.now() & Date.now()
            let raf_script = r#"
                const box = new THREE.Mesh(
                    new THREE.BoxGeometry(1, 1, 1),
                    new THREE.MeshStandardMaterial({ color: 0x3b82f6 })
                );
                box.name = 'RafSpinner';
                scene.add(box);
                scene.userData.animationDuration = 2.0;
                scene.userData.animationFps = 10;
                const startMs = Date.now();
                function animate(ts) {
                    requestAnimationFrame(animate);
                    const elapsedPerf = performance.now() * 0.001;
                    const elapsedDate = (Date.now() - startMs) * 0.001;
                    box.rotation.y = (ts * 0.001) * Math.PI * 0.5;
                    box.position.x = elapsedPerf * 0.5 + elapsedDate * 0.5;
                }
                requestAnimationFrame(animate);
            "#;
            let glb = transcode_three_to_glb(raf_script).expect("rAF script should compile");
            let json_len = u32::from_le_bytes([glb[12], glb[13], glb[14], glb[15]]) as usize;
            let gltf: serde_json::Value =
                serde_json::from_slice(&glb[20..20 + json_len]).expect("valid glTF JSON");
            let anims = gltf["animations"].as_array().expect("rAF should bake animations");
            assert_eq!(anims.len(), 1);
            let paths: Vec<&str> = anims[0]["channels"]
                .as_array()
                .unwrap()
                .iter()
                .filter_map(|c| c["target"]["path"].as_str())
                .collect();
            assert!(paths.contains(&"rotation"), "expected rotation track, got {:?}", paths);
            assert!(
                paths.contains(&"translation"),
                "expected translation track from virtual performance.now/Date.now, got {:?}",
                paths
            );

            // 2. WebGLRenderer.setAnimationLoop with custom local Scene + THREE.Clock
            let loop_script = r#"
                const myScene = new THREE.Scene();
                const cam = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
                const cube = new THREE.Mesh(
                    new THREE.BoxGeometry(1, 1, 1),
                    new THREE.MeshStandardMaterial({ color: 0x22c55e })
                );
                cube.name = 'LoopCube';
                myScene.add(cube);
                myScene.userData.animationDuration = 2.0;
                myScene.userData.animationFps = 10;
                const clock = new THREE.Clock();
                const renderer = new THREE.WebGLRenderer();
                renderer.setAnimationLoop(() => {
                    cube.rotation.y += clock.getDelta() * Math.PI;
                    renderer.render(myScene, cam);
                });
            "#;
            let loop_glb =
                transcode_three_to_glb(loop_script).expect("setAnimationLoop should compile");
            let loop_jlen =
                u32::from_le_bytes([loop_glb[12], loop_glb[13], loop_glb[14], loop_glb[15]])
                    as usize;
            let loop_gltf: serde_json::Value =
                serde_json::from_slice(&loop_glb[20..20 + loop_jlen]).expect("valid glTF JSON");
            assert_eq!(loop_gltf["animations"].as_array().map(|a| a.len()), Some(1));
            assert!(
                loop_gltf["nodes"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|n| n["name"].as_str() == Some("LoopCube")),
                "custom local scene captured from setAnimationLoop should contain LoopCube"
            );

            // 2b. execute_time_series_probed on custom local Scene + setAnimationLoop works at t=0 and t=1
            let mut boa_eng = ThreeEngine::new().expect("Boa engine init");
            let (series, time_varying) = boa_eng
                .execute_time_series_probed(loop_script, &[0.0, 1.0])
                .expect("time series should succeed on local scene setAnimationLoop");
            assert!(time_varying, "setAnimationLoop should be detected as time-varying");
            assert_eq!(series.len(), 2);
            assert!(
                series[0].nodes.iter().any(|n| n.name == "LoopCube")
                    && series[1].nodes.iter().any(|n| n.name == "LoopCube"),
                "LoopCube should be extracted at both t=0.0 and t=1.0"
            );

            // 3. THREE.AnimationMixer declarative .play() without animate loop
            let mixer_script = r#"
                const cube = new THREE.Mesh(
                    new THREE.BoxGeometry(1, 1, 1),
                    new THREE.MeshStandardMaterial()
                );
                cube.name = 'MixerCube';
                scene.add(cube);
                const track = new THREE.VectorKeyframeTrack(
                    'MixerCube.position',
                    [0, 1.5],
                    [0, 0, 0, 3, 0, 0]
                );
                const clip = new THREE.AnimationClip('MixerSlide', 1.5, [track]);
                const mixer = new THREE.AnimationMixer(scene);
                mixer.clipAction(clip).play();
            "#;
            let mix_glb =
                transcode_three_to_glb(mixer_script).expect("AnimationMixer should compile");
            let mix_jlen =
                u32::from_le_bytes([mix_glb[12], mix_glb[13], mix_glb[14], mix_glb[15]]) as usize;
            let mix_gltf: serde_json::Value =
                serde_json::from_slice(&mix_glb[20..20 + mix_jlen]).expect("valid glTF JSON");
            assert_eq!(mix_gltf["animations"][0]["name"].as_str(), Some("MixerSlide"));

            // 4. Node engine parity for C1 (rAF, setAnimationLoop + local Scene, AnimationMixer)
            if std::process::Command::new("node").arg("--version").output().is_ok() {
                let (node_raf, node_loop, node_mix) = with_engine_kind(JsEngineKind::Node, || {
                    (
                        transcode_three_to_glb(raf_script).expect("Node rAF compile"),
                        transcode_three_to_glb(loop_script).expect("Node setAnimationLoop compile"),
                        transcode_three_to_glb(mixer_script).expect("Node AnimationMixer compile"),
                    )
                });
                for (label, bytes) in [("raf", node_raf), ("loop", node_loop), ("mixer", node_mix)]
                {
                    let jl =
                        u32::from_le_bytes([bytes[12], bytes[13], bytes[14], bytes[15]]) as usize;
                    let g: serde_json::Value =
                        serde_json::from_slice(&bytes[20..20 + jl]).expect("valid Node glTF JSON");
                    assert_eq!(
                        g["animations"].as_array().map(|a| a.len()),
                        Some(1),
                        "Node engine C1 '{}' should export 1 animation",
                        label
                    );
                }
            }

            // 5. Warm-VM isolation: defining a non-configurable global poisons Boa engine on reset
            let mut poison_eng = ThreeEngine::new().expect("Boa engine init");
            let _ = poison_eng.compile_glb(
                "Object.defineProperty(globalThis, '__pinned_leak__', { value: 1, configurable: false }); scene.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()));",
            );
            let follow_up = poison_eng.compile_glb(
                "scene.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()));",
            );
            assert!(
                follow_up.as_ref().err().is_some_and(|e| e.contains("poisoned")),
                "Boa engine must poison itself when scrubGlobals cannot delete a non-configurable global, got: {:?}",
                follow_up.err()
            );
        }

        #[test]
        fn test_c2_morph_targets_pointer_animations_and_decimation() {
            let script = r#"
                const geo = new THREE.BoxGeometry(1, 1, 1);
                const pos = geo.attributes.position;
                const expanded = new Float32Array(pos.count * 3);
                for (let i = 0; i < pos.count * 3; i++) expanded[i] = pos.array[i] * 2.0;
                geo.morphAttributes.position = [new THREE.BufferAttribute(expanded, 3)];
                const mat = new THREE.MeshStandardMaterial({
                    color: 0xff0000,
                    emissive: 0xff8000,
                    emissiveIntensity: 0.0,
                    roughness: 0.2,
                });
                const mesh = new THREE.Mesh(geo, mat);
                mesh.name = 'MorphBox';
                mesh.morphTargetInfluences = [0.0];
                scene.add(mesh);
                const light = new THREE.PointLight(0xffffff, 1.0);
                light.name = 'PulseLight';
                scene.add(light);
                scene.userData.animationDuration = 2.0;
                scene.userData.animationFps = 15;
                function animate(t) {
                    const u = t / 2.0;
                    mesh.position.x = u * 4.0;
                    mesh.morphTargetInfluences[0] = u;
                    mesh.visible = t < 1.0;
                    mat.opacity = 1.0 - 0.5 * u;
                    mat.emissiveIntensity = 4.0 * u;
                    light.intensity = 1.0 + 3.0 * u;
                }
            "#;
            let glb = transcode_three_to_glb(script).expect("C2 script should compile to GLB");
            let jlen = u32::from_le_bytes([glb[12], glb[13], glb[14], glb[15]]) as usize;
            let gltf: serde_json::Value =
                serde_json::from_slice(&glb[20..20 + jlen]).expect("valid glTF JSON");

            // Core morph targets & KHR_animation_pointer in extensionsUsed (never extensionsRequired)
            assert_eq!(
                gltf["meshes"][0]["primitives"][0]["targets"].as_array().map(|a| a.len()),
                Some(1)
            );
            let used: Vec<&str> = gltf["extensionsUsed"]
                .as_array()
                .unwrap()
                .iter()
                .filter_map(|v| v.as_str())
                .collect();
            assert!(used.contains(&"KHR_animation_pointer"));
            assert!(used.contains(&"KHR_node_visibility"));
            assert!(
                !gltf["extensionsRequired"]
                    .as_array()
                    .map(|a| a.iter().any(|v| v.as_str() == Some("KHR_animation_pointer")))
                    .unwrap_or(false),
                "KHR_animation_pointer must not be in extensionsRequired"
            );

            // Linear translation decimated from 31 frames down to 2 keyframes
            let anim0 = &gltf["animations"][0];
            let trans_ch = anim0["channels"]
                .as_array()
                .unwrap()
                .iter()
                .find(|c| c["target"]["path"].as_str() == Some("translation"))
                .expect("translation channel");
            let samp_i = trans_ch["sampler"].as_u64().unwrap() as usize;
            let in_acc = anim0["samplers"][samp_i]["input"].as_u64().unwrap() as usize;
            assert_eq!(
                gltf["accessors"][in_acc]["count"].as_u64(),
                Some(2),
                "31-step linear translation must decimate to 2 keyframes"
            );

            // Rust glb parser decodes morph_targets, Weights channel, and Pointer channels
            let sg = crate::glb::read_glb(&glb).expect("glb parse succeeds");
            assert_eq!(sg.meshes[0].morph_targets.len(), 1);
            assert_eq!(sg.animations.len(), 1);
            assert!(sg.animations[0]
                .channels
                .iter()
                .any(|c| c.path == crate::scene::AnimationPath::Weights));
            assert!(sg.animations[0]
                .channels
                .iter()
                .any(|c| c.path == crate::scene::AnimationPath::Pointer));

            // USDZ emits BlendShape + visibility.timeSamples
            let usdz = transcode_three_to_usdz(script).expect("C2 script should compile to USDZ");
            assert!(usdz.len() > 200 && &usdz[0..2] == b"PK");
        }

        #[test]
        fn test_c3_skinned_mesh_glb_usdz_and_lbs_render() {
            let script = r#"
                const geo = new THREE.BoxGeometry(0.4, 2.0, 0.4, 1, 8, 1);
                geo.translate(0, 1.0, 0);
                const pos = geo.attributes.position;
                const skinIndices = new Uint16Array(pos.count * 4);
                const skinWeights = new Float32Array(pos.count * 4);
                for (let i = 0; i < pos.count; i++) {
                    const y = pos.getY(i);
                    const w1 = Math.max(0, Math.min(1, y / 2.0));
                    const w0 = 1.0 - w1;
                    skinIndices[i * 4] = 0;
                    skinIndices[i * 4 + 1] = 1;
                    skinWeights[i * 4] = w0;
                    skinWeights[i * 4 + 1] = w1;
                }
                geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndices, 4));
                geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeights, 4));

                const mat = new THREE.MeshStandardMaterial({ color: 0x33aaee, roughness: 0.4 });
                const rootBone = new THREE.Bone();
                rootBone.name = 'RootBone';
                const upperBone = new THREE.Bone();
                upperBone.name = 'UpperBone';
                upperBone.position.y = 1.0;
                rootBone.add(upperBone);

                const skinned = new THREE.SkinnedMesh(geo, mat);
                skinned.name = 'ArmMesh';
                skinned.add(rootBone);
                skinned.bind(new THREE.Skeleton([rootBone, upperBone]));
                scene.add(skinned);

                scene.userData.animationDuration = 1.0;
                scene.userData.animationFps = 10;
                function animate(t) {
                    upperBone.rotation.z = t * Math.PI * 0.5;
                }
            "#;

            let glb = transcode_three_to_glb(script).expect("C3 skinned mesh compiles to GLB");
            let jlen = u32::from_le_bytes([glb[12], glb[13], glb[14], glb[15]]) as usize;
            let gltf: serde_json::Value =
                serde_json::from_slice(&glb[20..20 + jlen]).expect("valid glTF JSON");

            // Core glTF 2.0 skins[] + JOINTS_0 + WEIGHTS_0 + node.skin
            let skins = gltf["skins"].as_array().expect("skins array present");
            assert_eq!(skins.len(), 1);
            assert_eq!(skins[0]["joints"].as_array().map(|j| j.len()), Some(2));
            assert!(skins[0]["inverseBindMatrices"].is_u64());
            let attrs = &gltf["meshes"][0]["primitives"][0]["attributes"];
            assert!(attrs["JOINTS_0"].is_u64(), "JOINTS_0 attribute present");
            assert!(attrs["WEIGHTS_0"].is_u64(), "WEIGHTS_0 attribute present");
            assert!(
                gltf["nodes"].as_array().unwrap().iter().any(|n| n["skin"].as_u64() == Some(0)),
                "mesh node references skin 0"
            );

            // Rust GLB parser + LBS renderer deforms mesh when UpperBone rotates at t=1.0
            let sg = crate::glb::read_glb(&glb).expect("glb parse succeeds");
            assert_eq!(sg.skins.len(), 1);
            assert_eq!(sg.skins[0].joints.len(), 2);
            assert_eq!(sg.skins[0].inverse_bind_matrices.len(), 2);
            assert!(!sg.meshes[0].joint_indices.is_empty());
            assert!(!sg.meshes[0].joint_weights.is_empty());
            assert_eq!(sg.animations.len(), 1);

            let img0 = crate::render::render_viewport_rgba(
                &sg,
                64,
                64,
                crate::render::RenderViewMode::Front,
                false,
                false,
                None,
            );
            // Apply the compiled bone rotation keyframe at end of clip to verify LBS vertex deformation
            let mut sg_bent = sg.clone();
            let rot_ch = sg_bent.animations[0]
                .channels
                .iter()
                .find(|c| c.path == crate::scene::AnimationPath::Rotation)
                .expect("upperBone rotation channel");
            let last_q = &rot_ch.values[rot_ch.values.len() - 4..];
            sg_bent.nodes[rot_ch.target_node].rotation =
                [last_q[0], last_q[1], last_q[2], last_q[3]];
            let img1 = crate::render::render_viewport_rgba(
                &sg_bent,
                64,
                64,
                crate::render::RenderViewMode::Front,
                false,
                false,
                None,
            );
            let diff_pixels = img0
                .chunks_exact(4)
                .zip(img1.chunks_exact(4))
                .filter(|(a, b)| {
                    (a[0] as i32 - b[0] as i32).abs() > 8
                        || (a[1] as i32 - b[1] as i32).abs() > 8
                        || (a[2] as i32 - b[2] as i32).abs() > 8
                })
                .count();
            assert!(
                diff_pixels > 20,
                "LBS skinning must visibly bend arm between t=0 and t=1s (diff_pixels={})",
                diff_pixels
            );

            // USDZ emits OpenUSD UsdSkel (SkelRoot, Skeleton, SkelBindingAPI, SkelAnimation)
            let usdz = transcode_three_to_usdz(script).expect("C3 skinned mesh compiles to USDZ");
            assert!(usdz.len() > 200 && &usdz[0..2] == b"PK");
            let usdz_text = String::from_utf8_lossy(&usdz);
            assert!(usdz_text.contains("def SkelRoot \"Root\""));
            assert!(usdz_text.contains("def Skeleton \"ArmMesh_Skin\""));
            assert!(usdz_text.contains("def SkelAnimation \"ArmMesh_Skin_Anim\""));
            assert!(usdz_text.contains("primvars:skel:jointIndices"));
            assert!(usdz_text.contains("primvars:skel:jointWeights"));

            // Verify spatial_lint LBS AABB accounts for sibling-skeleton offset (not mesh node origin)
            let sibling_script = r#"
                const geo = new THREE.BoxGeometry(0.5, 0.5, 0.5);
                const pos = geo.attributes.position;
                const si = new Uint16Array(pos.count * 4);
                const sw = new Float32Array(pos.count * 4);
                for (let i = 0; i < pos.count; i++) { si[i * 4] = 0; sw[i * 4] = 1.0; }
                geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(si, 4));
                geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(sw, 4));
                const rootBone = new THREE.Bone();
                rootBone.position.set(5, 0, 0);
                scene.add(rootBone);
                scene.updateMatrixWorld(true);
                const mesh = new THREE.SkinnedMesh(geo, new THREE.MeshStandardMaterial());
                mesh.bind(new THREE.Skeleton([rootBone]));
                // Move bone after bind so LBS translates mesh by +5 in X
                rootBone.position.set(10, 0, 0);
                scene.add(mesh);
            "#;
            let sib_glb = transcode_three_to_glb(sibling_script).expect("sibling rig compiles");
            let sib_sg = crate::glb::read_glb(&sib_glb).expect("sibling rig parses");
            let worlds = crate::spatial_lint::compute_node_world_matrices(&sib_sg);
            let aabbs = crate::spatial_lint::compute_node_world_aabbs(&sib_sg, &worlds);
            let mesh_aabb = aabbs.into_iter().flatten().next().expect("skinned mesh AABB");
            assert!(
                mesh_aabb.min[0] > 4.0 && mesh_aabb.max[0] < 6.0,
                "LBS AABB should reflect bone delta (+5 in X), got [{}, {}]",
                mesh_aabb.min[0],
                mesh_aabb.max[0]
            );
        }

        #[test]
        fn test_c4_nonpbr_rectarea_and_ktx2() {
            let script = r#"
                const key = new THREE.DirectionalLight(0xffffff, 1.5);
                key.position.set(1, 2, 1);
                scene.add(key);

                const normMesh = new THREE.Mesh(
                    new THREE.SphereGeometry(0.5, 8, 8),
                    new THREE.MeshNormalMaterial()
                );
                normMesh.name = 'NormSphere';
                scene.add(normMesh);

                const toonMesh = new THREE.Mesh(
                    new THREE.BoxGeometry(1, 1, 1),
                    new THREE.MeshToonMaterial({ color: 0x3399ff })
                );
                toonMesh.name = 'ToonBox';
                scene.add(toonMesh);

                const rect = new THREE.RectAreaLight(0xffddaa, 2.0, 4.0, 2.0);
                rect.name = 'StudioSoftbox';
                rect.position.set(0, 3, 2);
                rect.lookAt(0, 0, 0);
                scene.add(rect);

                // KTX2 CompressedTexture (minimal valid ETC1S / BasisLZ header) with PNG fallback
                const ktx = new Uint8Array(164);
                const magic = [0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a];
                for (let i = 0; i < 12; i++) ktx[i] = magic[i];
                const dv = new DataView(ktx.buffer);
                dv.setUint32(20, 64, true);
                dv.setUint32(24, 64, true);
                dv.setUint32(36, 1, true);
                dv.setUint32(40, 1, true);
                dv.setUint32(44, 1, true);
                dv.setUint32(48, 104, true);
                dv.setUint32(52, 44, true);
                dv.setUint32(80, 148, true);
                dv.setUint32(88, 16, true);
                dv.setUint32(104, 44, true);
                ktx[116] = 163;
                const ctex = new THREE.CompressedTexture([], 64, 64);
                ctex.userData = {
                    ktx2Bytes: ktx,
                    fallbackRgba: {
                        width: 2,
                        height: 2,
                        data: new Uint8Array([255,0,0,255, 0,255,0,255, 0,0,255,255, 255,255,255,255]),
                    },
                };
                const ktxMesh = new THREE.Mesh(
                    new THREE.BoxGeometry(0.5, 0.5, 0.5),
                    new THREE.MeshStandardMaterial({ map: ctex })
                );
                ktxMesh.name = 'KtxBox';
                scene.add(ktxMesh);
            "#;

            let glb = transcode_three_to_glb(script).expect("C4 script compiles to GLB");
            let jlen = u32::from_le_bytes([glb[12], glb[13], glb[14], glb[15]]) as usize;
            let gltf: serde_json::Value =
                serde_json::from_slice(&glb[20..20 + jlen]).expect("valid glTF JSON");

            // Validate emitted MeshNormalMaterial & MeshToonMaterial extras.tsl graphs with Rust tsl.rs
            let norm_mat = &gltf["materials"][0];
            assert!(
                crate::tsl::validate_tsl_graph(&norm_mat["extras"]["tsl"], "NormMat").is_ok(),
                "MeshNormalMaterial extras.tsl must validate in Rust tsl.rs"
            );
            assert!(norm_mat["extensions"]["KHR_materials_unlit"].is_object());
            assert!(
                gltf["meshes"][0]["primitives"][0]["attributes"]["COLOR_0"].is_u64(),
                "MeshNormalMaterial emits portable COLOR_0 fallback"
            );

            let toon_mat = &gltf["materials"][1];
            assert!(
                crate::tsl::validate_tsl_graph(&toon_mat["extras"]["tsl"], "ToonMat").is_ok(),
                "MeshToonMaterial extras.tsl must validate in Rust tsl.rs"
            );

            // Validate KTX2 texture pass-through + PNG fallback
            assert!(gltf["extensionsUsed"]
                .as_array()
                .unwrap()
                .iter()
                .any(|v| v.as_str() == Some("KHR_texture_basisu")));
            let tex0 = &gltf["textures"][0];
            assert!(tex0["extensions"]["KHR_texture_basisu"]["source"].is_u64());
            assert!(tex0["source"].is_u64(), "PNG fallback source present");

            // Rust GLB parser extracts RectAreaLight width/height onto Light3D
            let sg = crate::glb::read_glb(&glb).expect("C4 GLB parses cleanly");
            let rect_light = sg
                .lights
                .iter()
                .find(|l| l.light_type == "spot" && l.rect_width.is_some())
                .expect("RectAreaLight spot light parsed");
            assert_eq!(rect_light.rect_width, Some(4.0));
            assert_eq!(rect_light.rect_height, Some(2.0));
            // Flux-matched spot intensity I = L * w * h (2 * 4 * 2 = 16).
            assert!(
                (rect_light.intensity - 16.0).abs() < 1e-3,
                "expected RectAreaLight spot intensity 16.0, got {}",
                rect_light.intensity
            );

            // USDZ emits native OpenUSD def RectLight with original luminance.
            let usdz = transcode_three_to_usdz(script).expect("C4 script compiles to USDZ");
            let usdz_text = String::from_utf8_lossy(&usdz);
            assert!(usdz_text.contains("def RectLight \"StudioSoftbox\""));
            assert!(usdz_text.contains("float inputs:intensity = 2.0"));
            assert!(usdz_text.contains("float inputs:width = 4.0"));
            assert!(usdz_text.contains("float inputs:height = 2.0"));
        }

        #[test]
        fn test_c6_callback_state_diff_tracer_and_sim_switch() {
            let script = r#"
                const lampMat = new THREE.MeshStandardMaterial({ color: 0xff0000 });
                const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.4, 8, 8), lampMat);
                lamp.name = 'Lamp';
                scene.add(lamp);

                let idx = 0;
                const colors = [0xff0000, 0x00ff00, 0x0000ff];
                const btn = new THREE.Mesh(
                    new THREE.BoxGeometry(0.3, 0.3, 0.1),
                    new THREE.MeshStandardMaterial({ color: 0x333333 })
                );
                btn.name = 'ColorBtn';
                btn.position.x = 1.5;
                btn.userData.interactivity = {
                    onClick: () => {
                        idx = (idx + 1) % colors.length;
                        lampMat.color.setHex(colors[idx]);
                    },
                };
                scene.add(btn);

                const door = new THREE.Mesh(
                    new THREE.BoxGeometry(1, 2, 0.1),
                    new THREE.MeshStandardMaterial({ color: 0x8b5a2b })
                );
                door.name = 'Door';
                door.position.x = -1.5;
                let open = false;
                door.userData.interactivity = {
                    onSelect: () => {
                        open = !open;
                        door.rotation.y = open ? Math.PI / 2 : 0;
                    },
                };
                scene.add(door);
            "#;

            let glb = transcode_three_to_glb(script).expect("C6 callback script compiles to GLB");
            let jlen = u32::from_le_bytes([glb[12], glb[13], glb[14], glb[15]]) as usize;
            let json_str = std::str::from_utf8(&glb[20..20 + jlen]).unwrap();
            assert!(
                json_str.contains("KHR_interactivity") && json_str.contains("flow/switch"),
                "C6 GLB must emit KHR_interactivity with flow/switch, got: {}",
                json_str
            );

            // Simulate clicking ColorBtn and Door on the compiled GLB through Rust sim.rs (flow/switch + material pointer!)
            let (_sg_opt, diags) = validate_scene_source(script, "c6_callbacks.js");
            assert!(
                !diags.iter().any(|d| d.code == "TL116"),
                "Clean callbacks should emit no TL116, got: {:?}",
                diags
            );
            let sim_actions: Vec<crate::sim::SimAction> = serde_json::from_str(
                r#"[
                    {"at": 0.1, "type": "select", "target": "ColorBtn"},
                    {"at": 0.5, "type": "select", "target": "Door"}
                ]"#,
            )
            .expect("valid SimAction JSON");
            let (sim_report, _frames) =
                crate::sim::simulate_scenario_from_source(&glb, true, 1.2, &sim_actions, &[])
                    .expect("C6 GLB simulation succeeds");
            assert!(
                sim_report
                    .triggered_events
                    .iter()
                    .any(|e| e.contains("baseColorFactor:material_0")),
                "sim.rs flow/switch must update Lamp material_0 baseColorFactor, got: {:?}",
                sim_report.triggered_events
            );
            assert!(
                sim_report.triggered_events.iter().any(|e| e.contains("rotation:Door")),
                "sim.rs must execute Door toggleTransform, got: {:?}",
                sim_report.triggered_events
            );

            // Non-deterministic Math.random() callback is rejected cleanly with TL116 and zero partial graph
            let rand_script = r#"
                const dice = new THREE.Mesh(
                    new THREE.BoxGeometry(1, 1, 1),
                    new THREE.MeshStandardMaterial({ color: 0xffffff })
                );
                dice.name = 'Dice';
                dice.userData.interactivity = {
                    onSelect: () => {
                        dice.rotation.y = Math.random() * Math.PI;
                    },
                };
                scene.add(dice);
            "#;
            let (_rand_sg, rand_diags) = validate_scene_source(rand_script, "c6_rand.js");
            assert!(
                rand_diags.iter().any(|d| d.code == "TL116"),
                "Math.random() callback must emit TL116 in hardened Boa VM, got: {:?}",
                rand_diags
            );
            let rand_glb = transcode_three_to_glb(rand_script)
                .expect("rejected callback still exports rest pose");
            let rlen = u32::from_le_bytes([rand_glb[12], rand_glb[13], rand_glb[14], rand_glb[15]])
                as usize;
            let rjson = std::str::from_utf8(&rand_glb[20..20 + rlen]).unwrap();
            assert!(
                !rjson.contains("KHR_interactivity"),
                "Rejected Math.random() callback must emit zero partial KHR_interactivity"
            );
        }

        #[test]
        fn test_textured_bark_keeps_vertex_ao_and_bufferview_images() {
            let script = r#"
            const bark = new THREE.MeshStandardMaterial({
              ...THREE.ProceduralTexture.wood({ color: 0x6b4a32, scale: 6, seed: 3, normalStrength: 0 }),
              aoMap: null, // Exercise USDZ primvars:displayOcclusion fallback when no occlusionTexture is set
              roughness: 0.9,
            });
            const tree = THREE.Landscape.createTree(
              { habit: 'oval', height: 6, foliage: false, seed: 21, detail: 'low' },
              { bark }
            );
            tree.name = 'TexturedOak';
            scene.add(tree);
            "#;
            let glb = transcode_three_to_glb(script).expect("textured bark compiles");
            let json_len = u32::from_le_bytes([glb[12], glb[13], glb[14], glb[15]]) as usize;
            let json_bytes = &glb[20..20 + json_len];
            let gltf: serde_json::Value = serde_json::from_slice(json_bytes).unwrap();
            assert!(
                !String::from_utf8_lossy(json_bytes).contains("data:image/"),
                "GLB JSON must not embed base64 image URIs"
            );
            let bin = &glb[28 + json_len..];
            let images = gltf["images"].as_array().expect("images");
            assert!(!images.is_empty());
            for im in images {
                assert!(im.get("uri").is_none());
                assert_eq!(im["mimeType"], "image/png");
                let bv = &gltf["bufferViews"][im["bufferView"].as_u64().unwrap() as usize];
                let off = bv["byteOffset"].as_u64().unwrap_or(0) as usize;
                assert_eq!(off % 4, 0, "image bufferView must be 4-byte aligned");
                assert_eq!(&bin[off..off + 4], &[0x89, b'P', b'N', b'G']);
            }
            let nodes = gltf["nodes"].as_array().unwrap();
            let trunk = nodes
                .iter()
                .find(|n| n["name"] == "Trunk" && n["mesh"].is_u64())
                .expect("Trunk node");
            let prim = &gltf["meshes"][trunk["mesh"].as_u64().unwrap() as usize]["primitives"][0];
            assert!(
                prim["attributes"]["COLOR_0"].is_u64(),
                "textured bark keeps COLOR_0 vertex AO"
            );
            let mat = &gltf["materials"][prim["material"].as_u64().unwrap() as usize];
            assert!(mat["pbrMetallicRoughness"]["baseColorTexture"].is_object());

            // Scene-graph readers (USDZ packaging, software renderer) resolve bufferView images.
            let sg = crate::glb::read_glb(&glb).expect("read_glb");
            assert!(sg.materials.iter().any(|m| m
                .base_color_texture
                .as_deref()
                .is_some_and(|u| u.starts_with("data:image/png;base64,"))));

            let usdz = transcode_three_to_usdz(script).expect("textured bark USDZ");
            let usda = String::from_utf8_lossy(&usdz);
            assert!(usda.contains("primvars:displayOcclusion"), "USDZ carries bark vertex AO");
            assert!(usda.contains("VertexOcclusionReader.outputs:result"));
        }

        #[test]
        fn test_c7_glsl_shader_material_to_tsl_and_texture_bake() {
            let script = r#"
                const stripeMat = new THREE.ShaderMaterial({
                    vertexShader: `
                        varying vec2 vUv;
                        void main() {
                            vUv = uv;
                            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
                        }
                    `,
                    fragmentShader: `
                        varying vec2 vUv;
                        void main() {
                            float s = step(0.5, fract(vUv.x * 4.0));
                            gl_FragColor = vec4(mix(vec3(0.1, 0.2, 0.4), vec3(0.95, 0.5, 0.1), s), 1.0);
                        }
                    `,
                });
                stripeMat.name = 'StripeMat';
                const box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), stripeMat);
                box.name = 'StripeBox';
                scene.add(box);

                const waveMat = new THREE.ShaderMaterial({
                    uniforms: { uTime: { value: 0 }, uAmp: { value: 0.2 } },
                    vertexShader: `
                        uniform float uTime;
                        uniform float uAmp;
                        varying vec2 vUv;
                        void main() {
                            vUv = uv;
                            vec3 pos = position;
                            pos.y += sin(pos.x * 4.0 + uTime) * uAmp;
                            gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
                        }
                    `,
                    fragmentShader: `
                        varying vec2 vUv;
                        void main() {
                            gl_FragColor = vec4(vUv.x, vUv.y, 0.8, 1.0);
                        }
                    `,
                });
                waveMat.name = 'WaveMat';
                const waveMesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2, 4, 4), waveMat);
                waveMesh.name = 'WavePlane';
                waveMesh.position.x = 2.5;
                scene.add(waveMesh);

                const badMat = new THREE.ShaderMaterial({
                    uniforms: { uColor: { value: new THREE.Color(0x2288ff) } },
                    fragmentShader: `
                        uniform sampler2D uTex;
                        varying vec2 vUv;
                        void main() {
                            gl_FragColor = texture2D(uTex, vUv);
                        }
                    `,
                });
                badMat.name = 'BadShader';
                const fallbackMesh = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.5), badMat);
                fallbackMesh.name = 'FallbackBox';
                fallbackMesh.position.x = -2.5;
                scene.add(fallbackMesh);
            "#;

            let (sg_opt, diags) = validate_scene_source(script, "c7_glsl.js");
            let sg = sg_opt.expect("C7 scene should validate");
            assert!(
                diags.iter().any(|d| d.code == "TL115"),
                "Transpiled GLSL ShaderMaterial must emit TL115, got: {:?}",
                diags
            );
            assert!(
                diags.iter().any(|d| d.code == "TL117" && d.message.contains("sampler2D")),
                "Unsupported sampler2D GLSL must emit TL117, got: {:?}",
                diags
            );
            let stripe_raw =
                sg.materials.iter().find(|m| m.name == "StripeMat").expect("StripeMat extracted");
            assert!(stripe_raw.tsl.is_some(), "StripeMat carries validated extras.tsl");
            assert!(
                stripe_raw
                    .base_color_texture
                    .as_deref()
                    .is_some_and(|u| u.starts_with("data:image/png;base64,")),
                "StripeMat baked static PNG baseColorTexture via native Rust baker"
            );

            // Compile to GLB and verify extras.tsl + baked baseColorTexture + vertex position output
            let glb = transcode_three_to_glb(script).expect("C7 compiles to GLB");
            let json_len = u32::from_le_bytes([glb[12], glb[13], glb[14], glb[15]]) as usize;
            let gltf: serde_json::Value =
                serde_json::from_slice(&glb[20..20 + json_len]).expect("valid GLB JSON");
            let mats = gltf["materials"].as_array().expect("materials array");
            let glb_stripe = mats.iter().find(|m| m["name"] == "StripeMat").unwrap();
            let glb_wave = mats.iter().find(|m| m["name"] == "WaveMat").unwrap();
            let glb_bad = mats.iter().find(|m| m["name"] == "BadShader").unwrap();
            assert!(glb_stripe["extras"]["tsl"]["nodes"].is_array());
            assert!(glb_stripe["pbrMetallicRoughness"]["baseColorTexture"]["index"].is_u64());
            assert!(glb_wave["extras"]["tsl"]["outputs"]["position"].is_u64());
            assert!(glb_bad["extras"]["tsl"].is_null());

            // Validate GLB extras.tsl via Rust validator and render displaced mesh
            let wave_validated =
                crate::tsl::validate_tsl_graph(&glb_wave["extras"]["tsl"], "WaveMat")
                    .expect("Rust tsl.rs validates transpiled WaveMat");
            // Nothing animates `uTime` in this script, so it stays a static uniform.
            assert!(wave_validated.uses_vertex_position && !wave_validated.uses_time);
            let ev = crate::tsl::evaluate_tsl_graph(
                &wave_validated,
                &crate::tsl::TslEvalContext {
                    position_local: [std::f32::consts::FRAC_PI_8, 1.0, 0.0],
                    ..Default::default()
                },
                true,
            );
            let displaced = ev.position.expect("WaveMat evaluates displaced position");
            assert!((displaced[1] - 1.2).abs() < 1e-3, "expected y=1.2, got {}", displaced[1]);

            // Compile to USDZ and verify MaterialX TSLGraph + outputs:displacement
            let usdz = transcode_three_to_usdz(script).expect("C7 compiles to USDZ");
            let usdz_text = String::from_utf8_lossy(&usdz);
            assert!(usdz_text.contains("def NodeGraph \"TSLGraph\""));
            assert!(usdz_text.contains("outputs:displacement"));
        }

        #[test]
        fn test_c8a_deforming_mesh_vertex_anim_morph_bake() {
            let script = r#"
                const geo = new THREE.PlaneGeometry(2, 2, 4, 4);
                const pos = geo.attributes.position;
                const baseZ = new Float32Array(pos.count);
                for (let i = 0; i < pos.count; i++) baseZ[i] = pos.getZ(i);
                const flag = new THREE.Mesh(
                    geo,
                    new THREE.MeshStandardMaterial({ color: 0x3b82f6 })
                );
                flag.name = 'WaveFlag';
                scene.add(flag);

                scene.userData.animationDuration = 2.0;
                scene.userData.animationFps = 12;
                function animate(t) {
                    const env = Math.sin((t / 2.0) * Math.PI * 2);
                    for (let i = 0; i < pos.count; i++) {
                        pos.setZ(i, baseZ[i] + Math.sin(pos.getX(i) * Math.PI) * 0.35 * env);
                    }
                    pos.needsUpdate = true;
                    geo.computeVertexNormals();
                }
            "#;

            let glb = transcode_three_to_glb(script).expect("C8a wave flag compiles to GLB");
            let json_len = u32::from_le_bytes([glb[12], glb[13], glb[14], glb[15]]) as usize;
            let gltf: serde_json::Value =
                serde_json::from_slice(&glb[20..20 + json_len]).expect("valid GLB JSON");
            let targets = gltf["meshes"][0]["primitives"][0]["targets"]
                .as_array()
                .expect("C8a emits glTF 2.0 morph targets");
            assert!(
                targets.len() >= 4 && targets.len() <= 16,
                "expected 4..16 morph targets, got {}",
                targets.len()
            );
            assert!(targets[0]["POSITION"].is_u64() && targets[0]["NORMAL"].is_u64());
            let channels =
                gltf["animations"][0]["channels"].as_array().expect("animations[0].channels");
            assert!(
                channels.iter().any(|c| c["target"]["path"] == "weights"),
                "C8a emits standard glTF 2.0 weights animation channel"
            );

            let usdz = transcode_three_to_usdz(script).expect("C8a wave flag compiles to USDZ");
            let usdz_text = String::from_utf8_lossy(&usdz);
            assert!(
                usdz_text.contains("def BlendShape")
                    && usdz_text.contains("blendShapeWeights.timeSamples"),
                "C8a USDZ emits BlendShape + blendShapeWeights.timeSamples"
            );
        }

        #[test]
        fn test_c8b_animate_to_ontick_graph_and_sim_parity() {
            let script = r#"
                const wheel = new THREE.Mesh(
                    new THREE.BoxGeometry(1, 0.2, 1),
                    new THREE.MeshStandardMaterial({ color: 0x336699 })
                );
                wheel.name = 'wheel';
                scene.add(wheel);

                const bob = new THREE.Mesh(
                    new THREE.SphereGeometry(0.3, 8, 8),
                    new THREE.MeshStandardMaterial({
                        color: 0xff8800,
                        emissive: 0x00ffaa,
                        emissiveIntensity: 0.0,
                    })
                );
                bob.name = 'bob';
                bob.position.set(1.5, 1.0, -2.0);
                scene.add(bob);

                function animate(t, dt) {
                    wheel.rotation.y += 2.0 * dt;
                    bob.position.y = 1.0 + Math.sin(t * 2.0) * 0.25;
                    bob.material.emissiveIntensity = 1.5 + Math.sin(t * 3.0) * 0.5;
                }
            "#;

            let glb = transcode_three_to_glb(script).expect("C8b script compiles to GLB");
            let json_len = u32::from_le_bytes([glb[12], glb[13], glb[14], glb[15]]) as usize;
            let gltf: serde_json::Value =
                serde_json::from_slice(&glb[20..20 + json_len]).expect("valid GLB JSON");
            let decls = gltf["extensions"]["KHR_interactivity"]["graphs"][0]["declarations"]
                .as_array()
                .unwrap_or_else(|| {
                    panic!(
                        "C8b emits KHR_interactivity graph; got extensions={:?} animations={:?} nodes={:?}",
                        gltf["extensions"], gltf["animations"], gltf["nodes"]
                    )
                });
            let ops: Vec<&str> = decls.iter().filter_map(|d| d["op"].as_str()).collect();
            assert!(ops.contains(&"event/onTick"), "expected event/onTick in {:?}", ops);
            assert!(
                ops.contains(&"math/quatFromAxisAngle"),
                "expected math/quatFromAxisAngle in {:?}",
                ops
            );
            assert_eq!(
                gltf["animations"][0]["extras"]["supersededByInteractivity"].as_bool(),
                Some(true),
                "portable mode marks fallback ProceduralLoop clip as supersededByInteractivity"
            );

            // Simulate the compiled .glb in Rust sim.rs and verify event/onTick advances wheel & bob.
            // Sample at t = 6 s, past the 4 s fallback-clip bake window, so only the graph can
            // produce these values.
            let (report, keyframes) =
                crate::sim::simulate_scenario_from_source(&glb, true, 6.0, &[], &[0, 360])
                    .expect("C8b GLB simulates via event/onTick");
            // The VM aborts (rather than approximates) graphs over its evaluation caps; the
            // compiled C8b graph must stay well inside them.
            assert!(
                !report.triggered_events.iter().any(|e| e.starts_with("khr:abort:")),
                "C8b graph hit a VM cap: {:?}",
                report.triggered_events
            );
            assert!(
                report.triggered_events.iter().any(|e| e.starts_with("khr:event/onTick:")),
                "expected khr:event/onTick events, got {:?}",
                report.triggered_events
            );
            let final_scene = &keyframes.last().expect("final keyframe").1;
            let wheel_node = final_scene
                .nodes
                .iter()
                .find(|n| n.name == "wheel")
                .expect("wheel node in final keyframe");
            let expected_half = 0.5f32 * 2.0 * 6.0;
            let dot = (wheel_node.rotation[1] * expected_half.sin()
                + wheel_node.rotation[3] * expected_half.cos())
            .abs();
            assert!(
                dot > 0.999,
                "expected wheel rotation around Y ~ 12.0 rad, got {:?}",
                wheel_node.rotation
            );
            let bob_node = final_scene
                .nodes
                .iter()
                .find(|n| n.name == "bob")
                .expect("bob node in final keyframe");
            let expected_y = 1.0f32 + (12.0f32).sin() * 0.25;
            assert!(
                (bob_node.translation[1] - expected_y).abs() < 1e-3,
                "expected bob y ~ {}, got {}",
                expected_y,
                bob_node.translation[1]
            );
            assert!((bob_node.translation[0] - 1.5).abs() < 1e-4);
            assert!((bob_node.translation[2] - (-2.0)).abs() < 1e-4);

            // Verify bob's emissiveStrength animated cleanly from initial emissiveIntensity = 0.0 (no blackout)
            let bob_mat = &final_scene.materials[1];
            let expected_em_strength = 1.5f32 + (18.0f32).sin() * 0.5;
            assert!(
                (bob_mat.emissive_factor[1] - expected_em_strength).abs() < 2e-2,
                "expected bob green emissive ~ {}, got {:?}",
                expected_em_strength,
                bob_mat.emissive_factor
            );

            // USDZ always emits baked .timeSamples (including wheel's 2-param dt rotation)
            let usdz = transcode_three_to_usdz(script).expect("C8b script compiles to USDZ");
            let usdz_text = String::from_utf8_lossy(&usdz);
            assert!(
                usdz_text.contains("timeSamples")
                    && (usdz_text.contains("orient.timeSamples")
                        || usdz_text.contains("rotateXYZ.timeSamples")),
                "C8b USDZ must emit baked rotation .timeSamples for 2-param animate(t, dt)"
            );
        }
    }
}

#[cfg(feature = "boa")]
pub use html_lint::*;
