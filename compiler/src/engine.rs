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

//! ThreeEngine runs Three.js scene-building scripts inside pure Rust Boa JS VM.
//!
//! Features:
//! - Direct zero-copy TypedArray extraction bypassing JSON.stringify/serde_json.
//! - Native Rust geometry kernels for complex procedural shapes.
//! - Resource quotas: execution ceiling, loop iteration limits, vertex & mesh quotas.

use crate::constants::*;
use crate::geometry::register_native_geometry_callables;
use crate::material_preset::register_native_material_callables;
use crate::scene::{
    CameraConfig, Diagnostic, Light3D, Material3D, Mesh3D, MeshMaterialGroup, SceneGraph, SceneNode,
};
use crate::time::Stopwatch;
use crate::usdz::register_native_usdz_callables;
use boa_engine::{
    builtins::typed_array::TypedArrayKind,
    js_string,
    object::builtins::{JsArray, JsArrayBuffer, JsTypedArray},
    Context, JsObject, JsString, JsValue, Source,
};

use std::borrow::Cow;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{OnceLock, RwLock};

#[cfg(not(cargo_build))]
pub use three_author_engine_asset::EMBEDDED_THREE_AUTHOR_ENGINE_JS;

#[cfg(cargo_build)]
pub const EMBEDDED_THREE_AUTHOR_ENGINE_JS: &str =
    include_str!(concat!(env!("OUT_DIR"), "/three-author-engine.min.js"));

/// Embedded Layer 4 first-party domain kits bundle (`three-live-kits.min.js`),
/// loaded into new JS realms before `installSandboxHardening()` when the `kits`
/// Cargo feature is active and [`default_kits_enabled()`] is `true`.
#[cfg(all(cargo_build, feature = "kits"))]
pub const EMBEDDED_STANDARD_KITS_JS: &str =
    include_str!(concat!(env!("OUT_DIR"), "/three-live-kits.min.js"));

#[cfg(not(all(cargo_build, feature = "kits")))]
pub const EMBEDDED_STANDARD_KITS_JS: &str = "";

/// Per-namespace Layer 4 domain kit asset evaluated lazily on first `THREE.<namespace>` read.
struct LazyKitSpec {
    namespace: &'static str,
    plugin_name: &'static str,
    installer_export: &'static str,
    bundle_js: &'static str,
}

#[cfg(all(cargo_build, feature = "kits"))]
const EMBEDDED_LAZY_KITS: &[LazyKitSpec] = &[
    LazyKitSpec {
        namespace: "Frames",
        plugin_name: "kit-frames",
        installer_export: "installFramesHelper",
        bundle_js: include_str!(concat!(env!("OUT_DIR"), "/lazy-kit-frames.min.js")),
    },
    LazyKitSpec {
        namespace: "Mechanical",
        plugin_name: "kit-mechanical",
        installer_export: "installMechanicalKit",
        bundle_js: include_str!(concat!(env!("OUT_DIR"), "/lazy-kit-mechanical.min.js")),
    },
    LazyKitSpec {
        namespace: "Architecture",
        plugin_name: "kit-architecture",
        installer_export: "installArchitectureKit",
        bundle_js: include_str!(concat!(env!("OUT_DIR"), "/lazy-kit-architecture.min.js")),
    },
    LazyKitSpec {
        namespace: "Industrial",
        plugin_name: "kit-industrial",
        installer_export: "installIndustrialKit",
        bundle_js: include_str!(concat!(env!("OUT_DIR"), "/lazy-kit-industrial.min.js")),
    },
    LazyKitSpec {
        namespace: "Science",
        plugin_name: "kit-science",
        installer_export: "installScienceKit",
        bundle_js: include_str!(concat!(env!("OUT_DIR"), "/lazy-kit-science.min.js")),
    },
    LazyKitSpec {
        namespace: "Interior",
        plugin_name: "kit-interior",
        installer_export: "installInteriorKit",
        bundle_js: include_str!(concat!(env!("OUT_DIR"), "/lazy-kit-interior.min.js")),
    },
    LazyKitSpec {
        namespace: "Landscape",
        plugin_name: "kit-landscape",
        installer_export: "installLandscapeKit",
        bundle_js: include_str!(concat!(env!("OUT_DIR"), "/lazy-kit-landscape.min.js")),
    },
    LazyKitSpec {
        namespace: "Furniture",
        plugin_name: "kit-furniture",
        installer_export: "installFurnitureKit",
        bundle_js: include_str!(concat!(env!("OUT_DIR"), "/lazy-kit-furniture.min.js")),
    },
];

#[cfg(not(all(cargo_build, feature = "kits")))]
const EMBEDDED_LAZY_KITS: &[LazyKitSpec] = &[];

thread_local! {
    /// Cumulative wall-clock ms spent parsing trusted embedded Layer 4 lazy kits on this thread.
    /// Subtracted from `eval_with_deadline` elapsed time so cold-realm compiles under strict
    /// 1,000 ms ceilings are not penalized for deferred one-time first-party kit bootstrap
    /// (each of the 8 fixed kits can only load once per realm lifetime).
    static LAZY_KIT_BOOTSTRAP_MS: std::cell::Cell<f64> = const { std::cell::Cell::new(0.0) };
}

#[cfg(test)]
thread_local! {
    /// Records lazy kit namespaces materialized on the current thread (unit-test instrumentation).
    static TEST_LAZY_KIT_LOADS: std::cell::RefCell<Vec<&'static str>> =
        const { std::cell::RefCell::new(Vec::new()) };
}

#[inline]
fn lazy_kit_bootstrap_ms() -> f64 {
    LAZY_KIT_BOOTSTRAP_MS.with(|c| c.get())
}

#[inline]
fn raw_extraction_message(e: RawExtractionError) -> String {
    match e {
        RawExtractionError::Quota(q_err) => q_err,
        RawExtractionError::Format(fmt_err) => {
            format!("Direct scene graph extraction failed: {}", fmt_err)
        }
    }
}

fn execution_ceiling_message(elapsed_ms: f64, ceiling_ms: u64) -> String {
    format!(
        "3D total execution time ({:.1} ms) exceeded SECURITY_3D_EXECUTION_CEILING_MS ({} ms)",
        elapsed_ms, ceiling_ms
    )
}

#[derive(serde::Deserialize)]
struct LoweringDiag {
    code: String,
    #[serde(default)]
    message: String,
    #[serde(default)]
    hint: Option<String>,
    #[serde(default, rename = "nodeName")]
    node_name: Option<String>,
}

/// Appends unique `TL116` callback-tracer diagnostics captured during `serializeCurrentSceneToGLB`
/// (`options.diagnosticsOut`), matching `extractSceneRawFn`'s `pushDiag` shape and deduplication
/// without running a second extraction or invoking stateful user callbacks twice.
fn merge_tl116_diagnostics(graph: &mut SceneGraph, json_str: &str) {
    let Ok(items) = serde_json::from_str::<Vec<LoweringDiag>>(json_str) else {
        return;
    };
    for item in items {
        if item.code != "TL116" {
            continue;
        }
        let raw_node = item.node_name.filter(|s| !s.is_empty());
        // `extractSceneRawFn` auto-names unnamed interactive mesh nodes (`Mesh_k` / `Node_ref_k`),
        // whereas `sceneToCanvas3D` keeps `node.name` empty so `callback-tracer` falls back to
        // `Node_<i>`. Remap `Node_<i>` to match `graph.nodes[i].name` when auto-named and no node
        // is literally named `Node_<i>`.
        let (node, message) = match raw_node.as_deref() {
            Some(old) => match old
                .strip_prefix("Node_")
                .and_then(|s| s.parse::<usize>().ok())
                .and_then(|i| graph.nodes.get(i))
            {
                Some(n)
                    if (n.name.starts_with("Mesh_") || n.name.starts_with("Node_ref_"))
                        && !graph.nodes.iter().any(|x| x.name == old) =>
                {
                    let msg = item.message.replace(&format!("'{old}'"), &format!("'{}'", n.name));
                    (Some(n.name.clone()), msg)
                }
                _ => (raw_node, item.message),
            },
            None => (raw_node, item.message),
        };
        let dup = graph
            .diagnostics
            .iter()
            .any(|d| d.code == "TL116" && d.node == node && d.message == message);
        if !dup {
            graph.diagnostics.push(Diagnostic {
                code: item.code,
                severity: "warning".to_string(),
                message,
                node,
                line: None,
                column: None,
                hint: Some(item.hint.unwrap_or_default()),
            });
        }
    }
}

fn elapsed_excluding_lazy_kits(clock: &Stopwatch, lazy_start_ms: f64) -> f64 {
    let delta = (lazy_kit_bootstrap_ms() - lazy_start_ms).max(0.0);
    (clock.elapsed_ms() - delta).max(0.0)
}

/// Returns a [`Stopwatch`] carrying `clock`'s elapsed time minus any lazy-kit bootstrap spent
/// since `lazy_start_ms`, so `eval_with_deadline`'s upfront check does not count prior kit loads.
#[inline]
fn clock_excluding_lazy_kits(clock: &Stopwatch, lazy_start_ms: f64) -> Stopwatch {
    if lazy_kit_bootstrap_ms() != lazy_start_ms {
        Stopwatch::started_ms_ago(elapsed_excluding_lazy_kits(clock, lazy_start_ms))
    } else {
        *clock
    }
}

/// Host-only native callback backing the per-namespace lazy getters on `THREE.*`.
/// Never registered on `globalThis`; passed solely to `__three_live_register_lazy_kit__`
/// prior to sandbox hardening.
///
/// Uses Boa's intrinsic indirect `%eval%` (`context.intrinsics().objects().eval()`) rather than
/// `Script::evaluate` because `Script::prepare_run` in Boa 0.21 does not pop the active JS
/// closure environment stack before evaluating a global-scoped script, whereas indirect `%eval%`
/// calls `pop_to_global()` and restores the caller's environment stack via an RAII guard.
/// `globalThis.eval` and `Function` remain permanently blocked for user scripts.
fn load_embedded_lazy_kit(
    _this: &JsValue,
    args: &[JsValue],
    context: &mut Context,
) -> boa_engine::JsResult<JsValue> {
    let name = args
        .first()
        .and_then(|v| v.as_string())
        .map(|s| s.to_std_string_escaped())
        .unwrap_or_default();
    let Some(spec) = EMBEDDED_LAZY_KITS.iter().find(|k| k.namespace == name) else {
        return Err(boa_engine::JsNativeError::reference()
            .with_message(format!("Unknown lazy domain kit '{}'", name))
            .into());
    };
    #[cfg(test)]
    TEST_LAZY_KIT_LOADS.with(|log| log.borrow_mut().push(spec.namespace));
    let sw = Stopwatch::start();
    let wrapped = format!(
        "\"use strict\";(function() {{\n{}\nreturn __tl_kit.{};\n}})();",
        spec.bundle_js, spec.installer_export
    );
    let eval_fn = context.intrinsics().objects().eval();
    let src_val = JsValue::from(JsString::from(wrapped.as_str()));
    // Embedded kit assets are already esbuild-minified; skip Boa's AST optimizer pass.
    let prev_opt = context.optimizer_options();
    context.set_optimizer_options(boa_engine::optimizer::OptimizerOptions::empty());
    let res = eval_fn.call(&JsValue::undefined(), &[src_val], context);
    context.set_optimizer_options(prev_opt);
    let spent = sw.elapsed_ms();
    LAZY_KIT_BOOTSTRAP_MS.with(|c| c.set(c.get() + spent));
    res
}

fn register_lazy_standard_kits(context: &mut Context) -> Result<(), String> {
    if EMBEDDED_LAZY_KITS.is_empty() {
        return Ok(());
    }
    let registrar = context
        .global_object()
        .get(js_string!("__three_live_register_lazy_kit__"), context)
        .map_err(|e| format!("Failed to locate lazy kit registrar: {}", e))?
        .as_callable()
        .ok_or_else(|| "Missing __three_live_register_lazy_kit__ bootstrap hook".to_string())?;
    let loader_fn = boa_engine::NativeFunction::from_fn_ptr(load_embedded_lazy_kit)
        .to_js_function(context.realm());
    let loader_val = JsValue::from(loader_fn);
    for spec in EMBEDDED_LAZY_KITS {
        registrar
            .call(
                &JsValue::undefined(),
                &[
                    JsValue::from(js_string!(spec.namespace)),
                    JsValue::from(js_string!(spec.plugin_name)),
                    loader_val.clone(),
                ],
                context,
            )
            .map_err(|e| {
                format!("Failed to register lazy domain kit '{}': {}", spec.namespace, e)
            })?;
    }
    Ok(())
}

/// Maximum Unicode scalar length of a registered compiler extension name.
pub const MAX_COMPILER_EXTENSION_NAME_CHARS: usize = 128;
/// Maximum UTF-8 byte length of a single registered compiler extension JS bundle.
pub const MAX_COMPILER_EXTENSION_BYTES: usize = 16 * 1024 * 1024;
/// Maximum cumulative UTF-8 byte length across all custom registered extensions.
pub const MAX_TOTAL_COMPILER_EXTENSION_BYTES: usize = 32 * 1024 * 1024;
/// Maximum number of distinct custom compiler extensions registered concurrently.
pub const MAX_COMPILER_EXTENSIONS: usize = 64;

/// A trusted host-supplied JavaScript extension bundle (e.g. a domain kit) evaluated
/// into each newly created compiler realm before `ThreeEngine.installSandboxHardening()`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CompilerExtension {
    pub name: String,
    pub script: String,
}

struct ExtensionRegistryState {
    generation: u64,
    default_kits_enabled: bool,
    extensions: Vec<CompilerExtension>,
}

static EXTENSION_REGISTRY: OnceLock<RwLock<ExtensionRegistryState>> = OnceLock::new();
static EXTENSION_GENERATION: AtomicU64 = AtomicU64::new(0);

fn extension_registry() -> &'static RwLock<ExtensionRegistryState> {
    EXTENSION_REGISTRY.get_or_init(|| {
        RwLock::new(ExtensionRegistryState {
            generation: 0,
            default_kits_enabled: true,
            extensions: Vec::new(),
        })
    })
}

fn validate_compiler_extension(name: &str, script: &str) -> Result<String, String> {
    if name.contains('\0') {
        return Err("Compiler extension name must not contain NUL bytes".to_string());
    }
    let trimmed = name.trim();
    if trimmed.is_empty() || trimmed.chars().count() > MAX_COMPILER_EXTENSION_NAME_CHARS {
        return Err(format!(
            "Compiler extension name must be 1..={} characters",
            MAX_COMPILER_EXTENSION_NAME_CHARS
        ));
    }
    if script.contains('\0') {
        return Err(format!("Compiler extension '{}' script must not contain NUL bytes", trimmed));
    }
    if script.trim().is_empty() {
        return Err(format!("Compiler extension '{}' script must not be empty", trimmed));
    }
    if script.len() > MAX_COMPILER_EXTENSION_BYTES {
        return Err(format!(
            "Compiler extension '{}' script ({} bytes) exceeds max {} bytes",
            trimmed,
            script.len(),
            MAX_COMPILER_EXTENSION_BYTES
        ));
    }
    Ok(trimmed.to_string())
}

/// Registers (or replaces by `name`) a trusted JS compiler extension bundle to load into
/// subsequent `ThreeEngine` realms before sandbox lockdown. Invalidates warm engines across
/// all threads via the monotonic extension generation counter.
pub fn register_compiler_extension(
    name: impl AsRef<str>,
    script: impl Into<String>,
) -> Result<(), String> {
    let script = script.into();
    let trimmed = validate_compiler_extension(name.as_ref(), &script)?;
    {
        let mut state = extension_registry().write().unwrap_or_else(|p| p.into_inner());
        let existing_idx = state.extensions.iter().position(|e| e.name == trimmed);
        if existing_idx.is_none() && state.extensions.len() >= MAX_COMPILER_EXTENSIONS {
            return Err(format!(
                "Cannot register compiler extension '{}': limit of {} extensions reached",
                trimmed, MAX_COMPILER_EXTENSIONS
            ));
        }
        let existing_bytes: usize = state.extensions.iter().map(|e| e.script.len()).sum();
        let replaced_bytes = existing_idx.map(|i| state.extensions[i].script.len()).unwrap_or(0);
        let new_total = existing_bytes.saturating_sub(replaced_bytes).saturating_add(script.len());
        if new_total > MAX_TOTAL_COMPILER_EXTENSION_BYTES {
            return Err(format!(
                "Cannot register compiler extension '{}': total extension bytes ({}) exceeds max {}",
                trimmed, new_total, MAX_TOTAL_COMPILER_EXTENSION_BYTES
            ));
        }
        let entry = CompilerExtension { name: trimmed, script };
        if let Some(i) = existing_idx {
            state.extensions[i] = entry;
        } else {
            state.extensions.push(entry);
        }
        state.generation = state.generation.wrapping_add(1);
        EXTENSION_GENERATION.store(state.generation, Ordering::Release);
    }
    crate::clear_thread_local_engine();
    Ok(())
}

/// Removes a registered custom compiler extension by name. Returns `true` if removed.
pub fn unregister_compiler_extension(name: &str) -> bool {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return false;
    }
    let removed = {
        let mut state = extension_registry().write().unwrap_or_else(|p| p.into_inner());
        let before = state.extensions.len();
        state.extensions.retain(|e| e.name != trimmed);
        let did_remove = state.extensions.len() != before;
        if did_remove {
            state.generation = state.generation.wrapping_add(1);
            EXTENSION_GENERATION.store(state.generation, Ordering::Release);
        }
        did_remove
    };
    if removed {
        crate::clear_thread_local_engine();
    }
    removed
}

/// Removes all registered custom compiler extensions (does not alter [`default_kits_enabled`]).
pub fn clear_compiler_extensions() {
    let changed = {
        let mut state = extension_registry().write().unwrap_or_else(|p| p.into_inner());
        let had = !state.extensions.is_empty();
        state.extensions.clear();
        if had {
            state.generation = state.generation.wrapping_add(1);
            EXTENSION_GENERATION.store(state.generation, Ordering::Release);
        }
        had
    };
    if changed {
        crate::clear_thread_local_engine();
    }
}

/// Returns a snapshot of all registered custom compiler extensions in load order.
pub fn registered_compiler_extensions() -> Vec<CompilerExtension> {
    extension_registry().read().unwrap_or_else(|p| p.into_inner()).extensions.clone()
}

/// Controls whether the embedded Layer 4 standard kits bundle (`EMBEDDED_STANDARD_KITS_JS`)
/// is automatically loaded into new `ThreeEngine::new()` realms before hardening.
pub fn set_default_kits_enabled(enabled: bool) {
    let changed = {
        let mut state = extension_registry().write().unwrap_or_else(|p| p.into_inner());
        let diff = state.default_kits_enabled != enabled;
        if diff {
            state.default_kits_enabled = enabled;
            state.generation = state.generation.wrapping_add(1);
            EXTENSION_GENERATION.store(state.generation, Ordering::Release);
        }
        diff
    };
    if changed {
        crate::clear_thread_local_engine();
    }
}

/// Returns whether the embedded Layer 4 standard kits bundle is enabled for `ThreeEngine::new()`.
pub fn default_kits_enabled() -> bool {
    extension_registry().read().unwrap_or_else(|p| p.into_inner()).default_kits_enabled
}

/// Monotonic generation bumped whenever default-kit toggle or custom extensions change.
pub(crate) fn compiler_extensions_generation() -> u64 {
    EXTENSION_GENERATION.load(Ordering::Acquire)
}

/// Atomically snapshots `(generation, load_default_kits, custom_extensions)` for
/// [`ThreeEngine::new`], which attaches embedded Layer 4 kits lazily per namespace.
fn active_lazy_kit_state_with_gen() -> (u64, bool, Vec<(String, String)>) {
    let state = extension_registry().read().unwrap_or_else(|p| p.into_inner());
    let custom = state.extensions.iter().map(|e| (e.name.clone(), e.script.clone())).collect();
    (state.generation, state.default_kits_enabled && !EMBEDDED_LAZY_KITS.is_empty(), custom)
}

/// Atomically snapshots `(generation, active_extension_scripts)` in load order.
///
/// Reuses [`EMBEDDED_LAZY_KITS`] rather than duplicating [`EMBEDDED_STANDARD_KITS_JS`] into
/// binaries that only load default kits through Boa lazy registration and the Node.js worker.
pub(crate) fn active_extension_scripts_with_gen() -> (u64, Vec<(String, Cow<'static, str>)>) {
    let state = extension_registry().read().unwrap_or_else(|p| p.into_inner());
    let mut out = Vec::with_capacity(state.extensions.len() + EMBEDDED_LAZY_KITS.len());
    if state.default_kits_enabled && !EMBEDDED_LAZY_KITS.is_empty() {
        for spec in EMBEDDED_LAZY_KITS {
            let script = format!(
                "{}\nThreeEngine.registerExtension(__tl_kit.{}, '{}');",
                spec.bundle_js, spec.installer_export, spec.plugin_name
            );
            out.push((spec.plugin_name.to_string(), Cow::Owned(script)));
        }
    }
    for ext in &state.extensions {
        out.push((ext.name.clone(), Cow::Owned(ext.script.clone())));
    }
    (state.generation, out)
}

#[derive(Debug)]
enum RawExtractionError {
    Quota(String),
    Format(String),
}

/// True when the evaluated scene has hooks that `__three_live_step_js__` advances over time.
pub(crate) const TIME_VARYING_PROBE_JS: &str = "(function () {\
    var g = globalThis;\
    if (typeof g.animate === 'function' || (typeof g.__three_live_has_raf_cb__ === 'function' && g.__three_live_has_raf_cb__())) return true;\
    var found = false;\
    if (g.scene && typeof g.scene.traverse === 'function') {\
        g.scene.traverse(function (n) {\
            var i = n && n.userData && n.userData.interactivity;\
            if (!found && i && typeof i === 'object') {\
                found = ['onSelect', 'onClick', 'toggle', 'onActivate', 'update'].some(function (k) {\
                    return typeof i[k] === 'function';\
                });\
            }\
        });\
    }\
    return found;\
})()";

/// Ambient occlusion mode passed into USDZ compilation / GLB-to-USDZ transcoding.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum UsdzAoMode {
    #[default]
    Off = 0,
    Gtao = 1,
    Bake = 2,
    Auto = 3,
}

impl UsdzAoMode {
    pub fn from_u32(code: u32) -> Self {
        match code {
            1 => Self::Gtao,
            2 => Self::Bake,
            3 => Self::Auto,
            _ => Self::Off,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Off => "off",
            Self::Gtao => "gtao",
            Self::Bake => "bake",
            Self::Auto => "auto",
        }
    }
}

/// Optional automatic baked-AO configuration for USDZ export (`compile_usdz_with_ao` /
/// `glb_to_usdz_with_ao`). `radius <= 0.0` (or non-finite) selects automatic scene-scaled radius.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct UsdzAoOptions {
    pub mode: UsdzAoMode,
    pub intensity: f32,
    pub radius: f32,
}

impl Default for UsdzAoOptions {
    fn default() -> Self {
        Self { mode: UsdzAoMode::Off, intensity: 1.0, radius: 0.0 }
    }
}

impl UsdzAoOptions {
    pub(crate) fn to_js_literal(self) -> Option<String> {
        if self.mode == UsdzAoMode::Off {
            return None;
        }
        let intensity =
            if self.intensity.is_finite() { self.intensity.clamp(0.0, 2.0) } else { 1.0 };
        let radius_js = if self.radius.is_finite() && self.radius > 0.0 {
            format!("{:.6}", self.radius.clamp(0.05, 10.0))
        } else {
            "\"auto\"".to_string()
        };
        Some(format!(
            "{{ambientOcclusion:\"{}\",ambientOcclusionIntensity:{:.6},ambientOcclusionRadius:{}}}",
            self.mode.as_str(),
            intensity,
            radius_js,
        ))
    }
}

pub struct ThreeEngine {
    context: Context,
    /// Shared per-context `ArrayBuffer` byte cap read live by [`ThreeLiveHostHooks`].
    max_heap_bytes: std::rc::Rc<std::cell::Cell<u64>>,
    /// Host-only JS limits setter captured before `installSandboxHardening()` removes and locks
    /// `globalThis.__three_live_set_limits__` from untrusted user code.
    set_limits_fn: Option<JsObject>,
    /// Host-only isolated-script prep hook (quota charge + sim reset + captured `animate` source)
    /// captured before hardening deletes it.
    prepare_isolated_fn: Option<JsObject>,
    /// Host-only `__three_live_set_procedural_textures__` hook (zero-rasterize deferred
    /// `THREE.ProceduralTexture` presets under `--procedural-textures defer`), captured
    /// before hardening deletes it.
    set_procedural_textures_fn: Option<JsObject>,
    /// Most recent [`CompilerLimits`] synced into Boa `RuntimeLimits` and the JS authoring layer.
    applied_limits: Option<CompilerLimits>,
    /// Extension registry generation active when this VM was initialized & hardened.
    extensions_generation: u64,
    /// Set when the execution deadline forced us to abandon a running future, which
    /// leaves a call frame on the VM stack. The engine must not be reused afterwards.
    poisoned: bool,
}

/// Host hooks constraining what the sandboxed script may allocate.
///
/// `SECURITY_3D_MAX_HEAP_BYTES` was documented as the per-context heap ceiling but was
/// only ever applied per-buffer inside the extraction helpers — the Boa context itself
/// ran with the stock 1.5 GiB default. Enforcing it here catches the allocation at the
/// source, before any native hook gets a chance to be handed an oversized buffer.
#[derive(Debug, Clone)]
struct ThreeLiveHostHooks {
    max_heap_bytes: std::rc::Rc<std::cell::Cell<u64>>,
}

impl boa_engine::context::HostHooks for ThreeLiveHostHooks {
    fn max_buffer_size(&self, _context: &mut Context) -> u64 {
        self.max_heap_bytes.get()
    }
}

/// `boa_gc` 0.21 starts every thread at a hardcoded 1 MiB threshold with no public setter.
const BOA_GC_DEFAULT_THRESHOLD_BYTES: usize = 1024 * 1024;
/// Upper bound on primed `boa_gc` collection threshold per thread (kept modest on `wasm32`
/// where linear memory cannot shrink back to the host).
#[cfg(not(target_arch = "wasm32"))]
const BOA_GC_MAX_PRIMED_THRESHOLD_BYTES: usize = 64 * 1024 * 1024;
#[cfg(target_arch = "wasm32")]
const BOA_GC_MAX_PRIMED_THRESHOLD_BYTES: usize = 8 * 1024 * 1024;
/// Small stack-safe chunk size for transient `boa_gc` threshold priming (<= ~32 KiB stack even
/// in unoptimized debug builds before copy elision).
const BOA_GC_BALLAST_CHUNK_BYTES: usize = 8 * 1024;

#[allow(dead_code)] // Size alone drives `boa_gc`'s monotonic `bytes_allocated` accounting.
struct GcBallast([u8; BOA_GC_BALLAST_CHUNK_BYTES]);

impl boa_engine::gc::Finalize for GcBallast {}

// SAFETY: `GcBallast` contains only plain `u8` bytes and owns no `Gc` handles, so tracing
// and finalization are O(1) no-ops.
unsafe impl boa_engine::gc::Trace for GcBallast {
    unsafe fn trace(&self, _tracer: &mut boa_engine::gc::Tracer) {}
    unsafe fn trace_non_roots(&self) {}
    fn run_finalizer(&self) {}
}

#[inline(never)]
fn alloc_gc_ballast_chunk() -> boa_engine::gc::Gc<GcBallast> {
    boa_engine::gc::Gc::new(GcBallast([0u8; BOA_GC_BALLAST_CHUNK_BYTES]))
}

thread_local! {
    /// Highest `boa_gc` target threshold already primed on this thread.
    static BOA_GC_PRIMED_THRESHOLD: std::cell::Cell<usize> =
        const { std::cell::Cell::new(BOA_GC_DEFAULT_THRESHOLD_BYTES) };
}

/// Computes the desired `boa_gc` collection threshold for a given `CompilerLimits::max_heap_bytes`
/// (`strict` 16 MiB -> 8 MiB, `web` 64 MiB -> 32 MiB, `studio` 256 MiB -> 64 MiB; `wasm32` capped
/// at 8 MiB).
#[inline]
fn target_boa_gc_threshold(max_heap_bytes: usize) -> usize {
    (max_heap_bytes / 2).min(BOA_GC_MAX_PRIMED_THRESHOLD_BYTES)
}

/// Raises `boa_gc`'s strictly monotonic thread-local collection threshold to at least
/// `target_boa_gc_threshold(max_heap_bytes)` using transient zero-trace ballast that is
/// immediately dropped and reclaimed via `force_collect()` (zero permanently pinned RAM).
///
/// `boa_gc` 0.21 exposes no public threshold configuration API; leaving it at the 1 MiB default
/// forces ~100+ full mark-sweep passes on large procedural scenes. Priming once before
/// `Context::builder().build()` scans only empty-trace chunks on an empty heap.
fn prime_boa_gc_threshold(max_heap_bytes: usize) {
    let target = target_boa_gc_threshold(max_heap_bytes);
    if !boa_engine::gc::finalizer_safe() {
        return;
    }
    let already = BOA_GC_PRIMED_THRESHOLD.with(|c| c.get());
    if target <= already {
        return;
    }
    let count = target.div_ceil(BOA_GC_BALLAST_CHUNK_BYTES);
    let mut ballast = Vec::with_capacity(count);
    for _ in 0..count {
        ballast.push(alloc_gc_ballast_chunk());
    }
    // `boa_gc::Allocator::manage_state` runs prior to adding the incoming allocation's size, so
    // one tiny sentinel allocation while all ballast is rooted ensures the final bump executes.
    let trigger = boa_engine::gc::Gc::new(0u8);
    drop((trigger, ballast));
    boa_engine::gc::force_collect();
    BOA_GC_PRIMED_THRESHOLD.with(|c| c.set(target));
}

impl ThreeEngine {
    /// Creates a hardened `ThreeEngine` loaded with the embedded Layer 4 standard kits
    /// (when the `kits` feature and [`default_kits_enabled()`] are true) plus any custom
    /// extensions registered via [`register_compiler_extension`].
    pub fn new() -> Result<Self, String> {
        let (ext_gen, load_lazy_kits, custom) = active_lazy_kit_state_with_gen();
        let refs: Vec<(&str, &str)> =
            custom.iter().map(|(n, s)| (n.as_str(), s.as_str())).collect();
        Self::with_extensions_internal(&refs, ext_gen, false, load_lazy_kits)
    }

    /// Creates a pure Layer 3 hardened `ThreeEngine` with zero domain kits or custom extensions.
    pub fn new_core() -> Result<Self, String> {
        Self::with_extensions_internal(&[], 0, false, false)
    }

    /// Creates a hardened `ThreeEngine` with an explicit list of trusted `(name, script)`
    /// extension bundles evaluated in order before `ThreeEngine.installSandboxHardening()`.
    pub fn with_extensions(extensions: &[(&str, &str)]) -> Result<Self, String> {
        Self::with_extensions_internal(extensions, 0, true, false)
    }

    /// Returns the extension registry generation snapshot used to initialize this VM.
    pub(crate) fn extensions_generation(&self) -> u64 {
        self.extensions_generation
    }

    fn with_extensions_internal(
        extensions: &[(&str, &str)],
        extensions_generation: u64,
        validate_entries: bool,
        load_lazy_standard_kits: bool,
    ) -> Result<Self, String> {
        if validate_entries {
            if extensions.len() > MAX_COMPILER_EXTENSIONS {
                return Err(format!(
                    "Too many compiler extensions ({}); max is {}",
                    extensions.len(),
                    MAX_COMPILER_EXTENSIONS
                ));
            }
            let mut total = 0usize;
            for (name, script) in extensions {
                validate_compiler_extension(name, script)?;
                total = total.saturating_add(script.len());
                if total > MAX_TOTAL_COMPILER_EXTENSION_BYTES {
                    return Err(format!(
                        "Total compiler extension bytes ({}) exceeds max {}",
                        total, MAX_TOTAL_COMPILER_EXTENSION_BYTES
                    ));
                }
            }
        }
        let initial_limits = active_limits();
        // Prime `boa_gc`'s thread-local threshold while the heap is empty so both realm init
        // and large procedural compiles avoid repeated full mark-sweeps from the 1 MiB default.
        prime_boa_gc_threshold(initial_limits.max_heap_bytes);
        let max_heap_bytes =
            std::rc::Rc::new(std::cell::Cell::new(initial_limits.max_heap_bytes as u64));
        let mut context = Context::builder()
            .host_hooks(std::rc::Rc::new(ThreeLiveHostHooks {
                max_heap_bytes: max_heap_bytes.clone(),
            }))
            .module_loader(std::rc::Rc::new(boa_engine::module::IdleModuleLoader))
            .build()
            .map_err(|e| format!("Failed to build JS context: {}", e))?;

        // 1. Set runtime limits for DoS / infinite loop protection (strict by default;
        //    re-synced from `active_limits()` prior to each compile).
        let mut limits = boa_engine::vm::RuntimeLimits::default();
        limits.set_loop_iteration_limit(initial_limits.loop_iteration_limit);
        limits.set_recursion_limit(initial_limits.recursion_limit);
        limits.set_stack_size_limit(initial_limits.stack_size_limit);
        context.set_runtime_limits(limits);

        // 2. Register native SIMD geometry accelerators
        register_native_geometry_callables(&mut context)
            .map_err(|e| format!("Failed to register native geometry callables: {}", e))?;

        // 2.1. Register native USDZ accelerators
        register_native_usdz_callables(&mut context)
            .map_err(|e| format!("Failed to register native USDZ callables: {}", e))?;

        // 2.1b. Register native material preset kernels (`THREE.ProceduralTexture.*`)
        register_native_material_callables(&mut context)
            .map_err(|e| format!("Failed to register native material callables: {}", e))?;

        // 2.1c. Register the AI texture pack lookup (`userData.xr.material.prompt`, B5)
        crate::ai_texture::register_native_texture_callables(&mut context)
            .map_err(|e| format!("Failed to register native texture callables: {}", e))?;

        // 2.1d. Register native BVH ambient occlusion baker (`THREE.AOBaker`)
        crate::ao_bake::register_native_ao_callables(&mut context)
            .map_err(|e| format!("Failed to register native AO callables: {}", e))?;

        // 2.1e. Register native TSL static PBR texture baker (`__three_live_native_bake_tsl_pbr__`)
        crate::tsl::register_native_tsl_callables(&mut context)
            .map_err(|e| format!("Failed to register native TSL callables: {}", e))?;

        // 3. Pre-warm context with Three.js shim + hosted compiler bundle (`ThreeEngine`).
        //    Embedded bundles are already minified/folded by esbuild, so disabling Boa's
        //    AST constant-folding pass during bootstrap saves ~150-200 ms of cold-start parse time.
        context.set_optimizer_options(boa_engine::optimizer::OptimizerOptions::empty());
        let init_author_res =
            context.eval(Source::from_bytes(EMBEDDED_THREE_AUTHOR_ENGINE_JS.as_bytes()));
        context.set_optimizer_options(boa_engine::optimizer::OptimizerOptions::OPTIMIZE_ALL);
        init_author_res.map_err(|e| format!("Failed to initialize THREE shim: {}", e))?;

        // 3.5. Capture host-only JS bootstrap hooks BEFORE extensions & hardening remove and lock
        //      them off `globalThis`.
        let set_limits_fn = context
            .global_object()
            .get(js_string!("__three_live_set_limits__"), &mut context)
            .ok()
            .and_then(|v| v.as_callable());
        let prepare_isolated_fn = context
            .global_object()
            .get(js_string!("__three_live_prepare_isolated__"), &mut context)
            .ok()
            .and_then(|v| v.as_callable());
        let set_procedural_textures_fn = context
            .global_object()
            .get(js_string!("__three_live_set_procedural_textures__"), &mut context)
            .ok()
            .and_then(|v| v.as_callable());

        // 3.6. Register per-namespace lazy Layer 4 standard kits (parsed & frozen on first
        //      `THREE.<Kit>` read) and evaluate any trusted host extensions before lockdown.
        if load_lazy_standard_kits {
            register_lazy_standard_kits(&mut context)?;
        }
        for (ext_name, ext_script) in extensions {
            let wrapped = format!("(function() {{\n{}\n}})();", ext_script);
            let is_prebuilt_kits = *ext_name == "standard-kits";
            if is_prebuilt_kits {
                context.set_optimizer_options(boa_engine::optimizer::OptimizerOptions::empty());
            }
            let ext_res = context.eval(Source::from_bytes(wrapped.as_bytes()));
            if is_prebuilt_kits {
                context
                    .set_optimizer_options(boa_engine::optimizer::OptimizerOptions::OPTIMIZE_ALL);
            }
            ext_res
                .map_err(|e| format!("Failed to load compiler extension '{}': {}", ext_name, e))?;
        }

        // 4. Harden VM intrinsics, freeze prototypes, and block dynamic code evaluation
        let hardening = "ThreeEngine.installSandboxHardening({ disableSyncCompile: true });";
        context
            .eval(Source::from_bytes(hardening.as_bytes()))
            .map_err(|e| format!("Failed to harden VM environment: {}", e))?;

        let mut engine = Self {
            context,
            max_heap_bytes,
            set_limits_fn,
            prepare_isolated_fn,
            set_procedural_textures_fn,
            applied_limits: None,
            extensions_generation,
            poisoned: false,
        };
        engine.sync_limits()?;
        Ok(engine)
    }

    /// Sets the JS procedural preset mode through the captured host-only hook (no-op for
    /// bundles that predate it).
    fn set_procedural_textures_mode(&mut self, defer: bool) {
        if let Some(f) = self.set_procedural_textures_fn.clone() {
            let mode = if defer { js_string!("defer") } else { js_string!("embed") };
            let _ = f.call(&JsValue::undefined(), &[JsValue::from(mode)], &mut self.context);
        }
    }

    /// Syncs the thread's active [`CompilerLimits`] into Boa `RuntimeLimits`, the `HostHooks`
    /// allocation cap, and the hidden JS `securityLimits` object (no-op when unchanged).
    pub(crate) fn sync_limits(&mut self) -> Result<CompilerLimits, String> {
        let lim = active_limits();
        if self.applied_limits == Some(lim) {
            return Ok(lim);
        }
        self.max_heap_bytes.set(lim.max_heap_bytes as u64);
        prime_boa_gc_threshold(lim.max_heap_bytes);
        let mut rt = boa_engine::vm::RuntimeLimits::default();
        rt.set_loop_iteration_limit(lim.loop_iteration_limit);
        rt.set_recursion_limit(lim.recursion_limit);
        rt.set_stack_size_limit(lim.stack_size_limit);
        self.context.set_runtime_limits(rt);
        if let Some(ref setter) = self.set_limits_fn {
            let obj = JsObject::with_null_proto();
            let _ = obj.set(
                js_string!("maxHeapBytes"),
                JsValue::from(lim.max_heap_bytes as f64),
                false,
                &mut self.context,
            );
            let _ = obj.set(
                js_string!("maxVertices"),
                JsValue::from(lim.max_vertices as f64),
                false,
                &mut self.context,
            );
            let _ = obj.set(
                js_string!("maxMeshes"),
                JsValue::from(lim.max_meshes as f64),
                false,
                &mut self.context,
            );
            let _ = obj.set(
                js_string!("maxIndices"),
                JsValue::from(lim.max_indices as f64),
                false,
                &mut self.context,
            );
            let _ = obj.set(
                js_string!("maxTextures"),
                JsValue::from(lim.max_textures as f64),
                false,
                &mut self.context,
            );
            let _ = obj.set(
                js_string!("maxTextureDimension"),
                JsValue::from(lim.max_texture_dimension as f64),
                false,
                &mut self.context,
            );
            let _ = obj.set(
                js_string!("maxScriptBytes"),
                JsValue::from(lim.max_script_bytes as f64),
                false,
                &mut self.context,
            );
            setter
                .call(&JsValue::undefined(), &[JsValue::from(obj)], &mut self.context)
                .map_err(|e| format!("Failed to apply compiler limits to JS runtime: {}", e))?;
        }
        self.applied_limits = Some(lim);
        Ok(lim)
    }

    /// Resets the active scene, camera, and global properties on globalThis to pristine initial
    /// state.
    pub fn reset_scene(&mut self) -> Result<(), String> {
        // A poisoned context has an abandoned call frame still on the VM stack (see
        // `eval_isolated_script`). Evaluating anything further on it is undefined
        // behavior as far as the VM's own invariants go, and the engine is about to be
        // thrown away regardless, so there is nothing to reset.
        if self.poisoned {
            return Ok(());
        }
        let reset_call = "if (typeof __three_live_scrub_globals__ === 'function') { __three_live_scrub_globals__(); } else if (typeof __three_live_reset_scene__ === 'function') { __three_live_reset_scene__(); }";
        if let Err(e) = self.context.eval(Source::from_bytes(reset_call.as_bytes())) {
            // Fail closed: if global scrubbing failed (e.g., non-configurable user global),
            // mark this warm VM poisoned so it is never reused for another compile.
            self.poisoned = true;
            return Err(format!("Scene reset error: {}", e));
        }
        Ok(())
    }

    /// Evaluates `source` under a preemptive wall-clock deadline (`ceiling_ms`) using
    /// Boa's opcode-budgeted async evaluator (`evaluate_async_with_budget`).
    fn eval_with_deadline(
        &mut self,
        source: &str,
        clock: &Stopwatch,
        ceiling_ms: u64,
        ceiling_name: &str,
        err_prefix: &str,
    ) -> Result<JsValue, String> {
        if self.poisoned {
            return Err("SecurityError: JS engine is poisoned after a prior timeout".to_string());
        }
        // Reject immediately when the caller's clock has already spent the entire ceiling
        // (e.g. a carried-over budget from an earlier phase) so we neither parse/poll a full
        // opcode batch nor poison the VM.
        let already_ms = clock.elapsed_ms();
        if already_ms >= ceiling_ms as f64 {
            return Err(format!(
                "3D execution time ({:.1} ms) exceeded {} ({} ms)",
                already_ms, ceiling_name, ceiling_ms
            ));
        }
        let parsed = boa_engine::Script::parse(
            Source::from_bytes(source.as_bytes()),
            None,
            &mut self.context,
        )
        .map_err(|e| format!("{}: {}", err_prefix, e))?;

        let mut future = std::pin::pin!(parsed
            .evaluate_async_with_budget(&mut self.context, SECURITY_3D_INTERRUPT_CHECK_OPCODES));

        let waker = std::task::Waker::noop();
        let mut task_cx = std::task::Context::from_waker(waker);

        let lazy_start_ms = lazy_kit_bootstrap_ms();
        // Nothing ever wakes this future from the outside: the only suspension point is
        // the engine's own budget yield, so we re-poll immediately and use the gap to
        // check the deadline.
        loop {
            match std::future::Future::poll(future.as_mut(), &mut task_cx) {
                std::task::Poll::Ready(Ok(val)) => return Ok(val),
                std::task::Poll::Ready(Err(e)) => return Err(format!("{}: {}", err_prefix, e)),
                std::task::Poll::Pending => {
                    let elapsed_ms = elapsed_excluding_lazy_kits(clock, lazy_start_ms);
                    if elapsed_ms > ceiling_ms as f64 {
                        // Dropping the future here skips Boa's `pop_frame()`, leaving the
                        // context inconsistent. That is acceptable only because the engine
                        // is now unusable and we say so: `reset_scene` turns into a no-op
                        // and `with_three_engine` discards the cached engine on any `Err`.
                        self.poisoned = true;
                        return Err(format!(
                            "3D execution time ({:.1} ms) exceeded {} ({} ms)",
                            elapsed_ms, ceiling_name, ceiling_ms
                        ));
                    }
                }
            }
        }
    }

    /// Runs `script` through the isolated runner under a preemptive wall-clock deadline.
    ///
    /// The resource ceiling used to be measured only after the script had already
    /// returned, which made it a report rather than a limit. Boa's
    /// `loop_iteration_limit` was the intended backstop, but that counter lives on the
    /// `CallFrame` and is re-initialized to zero for every invocation — so a helper
    /// called in a loop simply multiplies the two budgets, and the recursion limit
    /// doesn't apply because the calls are sequential rather than nested. A short
    /// script could occupy the calling thread for a hundred seconds against a 500 ms
    /// ceiling. On Android that is an ANR, because a Kotlin coroutine cancellation
    /// cannot interrupt a blocking JNI call.
    ///
    /// `Script::evaluate_async_with_budget` yields at the VM instruction level, so the
    /// budget covers nested function frames. Driving it by hand lets us check the clock
    /// at every yield point and stop.
    fn eval_isolated_script(&mut self, script: &str, clock: &Stopwatch) -> Result<(), String> {
        if self.poisoned {
            return Err("SecurityError: JS engine is poisoned after a prior timeout".to_string());
        }
        // Scrub globals first. This is the trusted, bounded half of what the old
        // `__three_live_run_isolated__` JS helper did, so running it synchronously is
        // fine.
        self.context
            .eval(Source::from_bytes(b"__three_live_scrub_globals__();"))
            .map_err(|e| format!("Failed to reset sandbox globals: {}", e))?;

        let lim = self.sync_limits()?;

        // Single-parse Rust fast path: check JS delimiter balance and extract `animate` source
        // directly on UTF-8 bytes (<0.5 ms on 500 KB scripts vs 120-1050 ms in interpreted JS),
        // falling back to Boa's authoritative `Parser::parse_script` whenever delimiters are
        // unbalanced or a `/` follows `}`. We still execute via `Script::parse` on the IIFE
        // wrapper (never `new Function`), avoiding Boa 0.21's `create_dynamic_function` scope
        // and EOF bugs while preserving exact line numbers and UTF-8 zero-roundtrip parsing.
        if let Some(prepare_fn) = self.prepare_isolated_fn.clone() {
            if check_js_delimiters_balanced(script) != JsBalance::Balanced {
                let mut parser =
                    boa_engine::parser::Parser::new(Source::from_bytes(script.as_bytes()));
                let scope = self.context.realm().scope().clone();
                parser
                    .parse_script(&scope, self.context.interner_mut())
                    .map_err(|e| format!("Three.js script error: SyntaxError: {}", e))?;
            }
            let anim_val = match extract_animate_source_rust(script) {
                Some(s) => JsValue::from(js_string!(s)),
                None => JsValue::null(),
            };
            prepare_fn
                .call(
                    &JsValue::undefined(),
                    &[JsValue::from(script.len() as f64), anim_val],
                    &mut self.context,
                )
                .map_err(|e| format!("Three.js script error: {}", e))?;
            const WRAP_HEAD: &str = "(function(){\n";
            const WRAP_TAIL: &str = "\n;\n\
if (typeof scene === 'object' && scene !== null && Array.isArray(scene.children)) { globalThis.scene = scene; }\n\
if (typeof camera === 'object' && camera !== null && camera.position) { globalThis.camera = camera; }\n\
if (typeof animate === 'function') { globalThis.animate = animate; }\n\
})()";
            let mut wrapped =
                String::with_capacity(WRAP_HEAD.len() + script.len() + WRAP_TAIL.len());
            wrapped.push_str(WRAP_HEAD);
            wrapped.push_str(script);
            wrapped.push_str(WRAP_TAIL);
            self.eval_with_deadline(
                &wrapped,
                clock,
                lim.execution_ceiling_ms,
                "SECURITY_3D_EXECUTION_CEILING_MS",
                "Three.js script error",
            )?;
            return Ok(());
        }

        // Fallback for custom bundles lacking `__three_live_prepare_isolated__`.
        let engine_obj = self
            .context
            .global_object()
            .get(js_string!("ThreeEngine"), &mut self.context)
            .ok()
            .and_then(|v| v.as_object())
            .ok_or_else(|| "ThreeEngine is missing from globalThis".to_string())?;
        let wrap_fn = engine_obj
            .get(js_string!("wrapIsolatedScript"), &mut self.context)
            .ok()
            .and_then(|v| v.as_callable())
            .ok_or_else(|| "ThreeEngine.wrapIsolatedScript is missing".to_string())?;
        let wrapped_val = wrap_fn
            .call(
                &JsValue::from(engine_obj),
                &[JsValue::from(js_string!(script))],
                &mut self.context,
            )
            .map_err(|e| format!("Three.js script error: {}", e))?;
        let wrapped = wrapped_val
            .as_string()
            .map(|s| s.to_std_string_escaped())
            .ok_or_else(|| "wrapIsolatedScript did not return a string".to_string())?;
        self.eval_with_deadline(
            &wrapped,
            clock,
            lim.execution_ceiling_ms,
            "SECURITY_3D_EXECUTION_CEILING_MS",
            "Three.js script error",
        )?;
        Ok(())
    }

    pub fn execute(&mut self, script: &str) -> Result<SceneGraph, String> {
        if self.poisoned {
            return Err("SecurityError: JS engine is poisoned after a prior timeout".to_string());
        }
        let lim = self.sync_limits()?;
        // 0. Check script length
        if script.len() > lim.max_script_bytes {
            return Err(format!(
                "Script length ({} bytes) exceeds SECURITY_3D_MAX_SCRIPT_BYTES ({})",
                script.len(),
                lim.max_script_bytes
            ));
        }

        let clock = Stopwatch::start();
        let lazy_start_ms = lazy_kit_bootstrap_ms();

        // 1. Evaluate script in isolated FunctionBody scope (also scrubs globals & resets scene).
        //    The ceiling is enforced *during* this call, not after it.
        if let Err(e) = self.eval_isolated_script(script, &clock) {
            let _ = self.reset_scene();
            return Err(e);
        }

        // 2. Zero Fallbacks: Direct ArrayBuffer extraction only
        let extract_clock = clock_excluding_lazy_kits(&clock, lazy_start_ms);
        let scene_graph = self.extract_scene_raw(&extract_clock).map_err(|e| {
            let _ = self.reset_scene();
            match e {
                RawExtractionError::Quota(q_err) => q_err,
                RawExtractionError::Format(fmt_err) => {
                    format!("Direct scene graph extraction failed: {}", fmt_err)
                }
            }
        })?;

        // 3. Check the cumulative ceiling after extraction. Extraction walks native Rust data
        //    structures with no VM yield points, so it can only be checked after.
        let total_elapsed_ms = elapsed_excluding_lazy_kits(&clock, lazy_start_ms);
        if total_elapsed_ms > lim.execution_ceiling_ms as f64 {
            let _ = self.reset_scene();
            return Err(format!(
                "3D total execution time ({:.1} ms) exceeded SECURITY_3D_EXECUTION_CEILING_MS ({} ms)",
                total_elapsed_ms, lim.execution_ceiling_ms
            ));
        }

        // 5. Scrub globals and reset scene graph to free large geometry buffers in JS heap
        let _ = self.reset_scene();

        Ok(scene_graph)
    }

    /// Evaluates `script` at `t = 0.0` and steps `globalThis.animate(t, dt)` (or the
    /// captured `requestAnimationFrame` callback) at 60 Hz across each timestamp in
    /// `sample_times_sec`, returning the extracted [`SceneGraph`] at each requested timestamp.
    pub fn execute_time_series(
        &mut self,
        script: &str,
        sample_times_sec: &[f64],
    ) -> Result<Vec<SceneGraph>, String> {
        self.execute_time_series_probed(script, sample_times_sec).map(|(graphs, _)| graphs)
    }

    /// Like [`ThreeEngine::execute_time_series`], but also reports whether the scene can change
    /// over time on its own: it defines `animate`, registers a `requestAnimationFrame` /
    /// `setAnimationLoop` callback, or has `userData.interactivity` function handlers (the same
    /// hooks `__three_live_step_js__` drives). When `false`, every sample equals the `t = 0` one.
    pub fn execute_time_series_probed(
        &mut self,
        script: &str,
        sample_times_sec: &[f64],
    ) -> Result<(Vec<SceneGraph>, bool), String> {
        if self.poisoned {
            return Err("SecurityError: JS engine is poisoned after a prior timeout".to_string());
        }
        let lim = self.sync_limits()?;
        if script.len() > lim.max_script_bytes {
            return Err(format!(
                "Script length ({} bytes) exceeds SECURITY_3D_MAX_SCRIPT_BYTES ({})",
                script.len(),
                lim.max_script_bytes
            ));
        }
        let series_ceiling_ms = lim.transcode_ceiling_ms.saturating_mul(3);

        let clock = Stopwatch::start();
        let mut lazy_start_ms = lazy_kit_bootstrap_ms();
        if let Err(e) = self.eval_isolated_script(script, &clock) {
            let _ = self.reset_scene();
            return Err(e);
        }
        let mut clock = clock_excluding_lazy_kits(&clock, lazy_start_ms);
        lazy_start_ms = lazy_kit_bootstrap_ms();
        let time_varying = match self.eval_with_deadline(
            TIME_VARYING_PROBE_JS,
            &clock,
            series_ceiling_ms,
            "SECURITY_3D_TRANSCODE_CEILING_MS",
            "animation probe error",
        ) {
            Ok(v) => v.to_boolean(),
            Err(e) => {
                let _ = self.reset_scene();
                return Err(e);
            }
        };

        let times: Vec<f64> =
            if sample_times_sec.is_empty() { vec![0.0] } else { sample_times_sec.to_vec() };
        let mut results = Vec::with_capacity(times.len());
        let mut current_t = 0.0f64;
        let dt = 1.0f64 / 60.0f64;

        for &target_t in &times {
            let clamped_t = target_t.clamp(0.0, 60.0);
            let span_dt = ((clamped_t - current_t) / 16.0).max(dt);
            while current_t + 1e-6 < clamped_t {
                let step_dt = (clamped_t - current_t).min(span_dt);
                current_t += step_dt;
                let step_call =
                    format!("__three_live_step_js__({:.6}, {:.6});", current_t, step_dt);
                if let Err(e) = self.eval_with_deadline(
                    &step_call,
                    &clock,
                    series_ceiling_ms,
                    "SECURITY_3D_TRANSCODE_CEILING_MS",
                    "animate(t) step error",
                ) {
                    let _ = self.reset_scene();
                    return Err(e);
                }
                clock = clock_excluding_lazy_kits(&clock, lazy_start_ms);
                lazy_start_ms = lazy_kit_bootstrap_ms();
            }
            let extract_clock = Stopwatch::start();
            let sg = self.extract_scene_raw(&extract_clock).map_err(|e| {
                let _ = self.reset_scene();
                match e {
                    RawExtractionError::Quota(q_err) => q_err,
                    RawExtractionError::Format(fmt_err) => {
                        format!("Direct scene graph extraction failed: {}", fmt_err)
                    }
                }
            })?;
            results.push(sg);
        }

        let _ = self.reset_scene();
        Ok((results, time_varying))
    }

    /// Directly compiles a Three.js scene script into a binary glTF 2.0 (`.glb`) archive using
    /// the unified TypeScript `sceneToGLB` serializer with zero-copy native buffer capture.
    pub fn compile_glb(&mut self, script: &str) -> Result<Vec<u8>, String> {
        self.compile_glb_with_options(script, true)
    }

    /// Compiles a Three-Live JS script into a binary glTF 2.0 (`.glb`) buffer, with an explicit
    /// toggle for baking procedural `animate(t)` callbacks (`true` by default).
    pub fn compile_glb_with_options(
        &mut self,
        script: &str,
        bake_animations: bool,
    ) -> Result<Vec<u8>, String> {
        self.compile_glb_impl(script, bake_animations, false).map(|(_, glb)| glb)
    }

    /// Evaluates `script` **once** and returns both the extracted [`SceneGraph`] (for validation,
    /// matching [`ThreeEngine::execute`]) and the binary GLB (byte-identical to
    /// [`ThreeEngine::compile_glb_with_options`]), so AI edit validation does not have to run
    /// the script a second time to produce the scene it just accepted.
    ///
    /// For scenes with function interactivity callbacks, `TL116` diagnostics are merged from the
    /// single GLB serialization pass (avoiding a second trace on stateful callbacks), while the
    /// traced-callback `KHR_interactivity` graph is emitted into the returned GLB rather than
    /// populated in `SceneGraph.interactivity` (declarative interactivity is preserved).
    pub fn execute_and_compile_glb(
        &mut self,
        script: &str,
        bake_animations: bool,
    ) -> Result<(SceneGraph, Vec<u8>), String> {
        let (scene, glb) = self.compile_glb_impl(script, bake_animations, true)?;
        scene.map(|s| (s, glb)).ok_or_else(|| "scene graph extraction failed".to_string())
    }

    fn compile_glb_impl(
        &mut self,
        script: &str,
        bake_animations: bool,
        extract_scene: bool,
    ) -> Result<(Option<SceneGraph>, Vec<u8>), String> {
        if self.poisoned {
            return Err("SecurityError: JS engine is poisoned after a prior timeout".to_string());
        }
        let lim = self.sync_limits()?;
        if script.len() > lim.max_script_bytes {
            return Err(format!(
                "Script length ({} bytes) exceeds SECURITY_3D_MAX_SCRIPT_BYTES ({})",
                script.len(),
                lim.max_script_bytes
            ));
        }

        let clock = Stopwatch::start();
        let lazy_start_ms = lazy_kit_bootstrap_ms();

        // 1. Evaluate user script under active execution ceiling (deferred presets skip
        //    full-res synthesis while the script runs; always reset to embed afterwards).
        let defer_proc = crate::constants::active_procedural_textures_mode()
            == crate::constants::ProceduralTexturesMode::Defer;
        self.set_procedural_textures_mode(defer_proc);
        let eval_res = self.eval_isolated_script(script, &clock);
        self.set_procedural_textures_mode(false);
        if let Err(e) = eval_res {
            let _ = self.reset_scene();
            return Err(e);
        }
        let eval_ms = elapsed_excluding_lazy_kits(&clock, lazy_start_ms);

        // 1b. Optionally extract the validation scene graph *before* serializing, so it describes
        //     the same scene `execute()` sees (serializing bakes `animate(t)` and traces callbacks,
        //     which can leave state behind). Callback tracing is skipped here because it invokes
        //     user handlers (mutating closure state that `animate(t)` may read), which would change
        //     the GLB; the extractor is otherwise read-only. Same execution ceiling as `execute()`.
        let mut trace_skipped = false;
        let mut scene_graph = if extract_scene {
            let xclock = clock_excluding_lazy_kits(&clock, lazy_start_ms);
            let x_lazy_start_ms = lazy_kit_bootstrap_ms();
            let (graph, skipped) = self.extract_scene_raw_with(&xclock, false).map_err(|e| {
                let _ = self.reset_scene();
                raw_extraction_message(e)
            })?;
            trace_skipped = skipped;
            let elapsed_ms = elapsed_excluding_lazy_kits(&xclock, x_lazy_start_ms);
            if elapsed_ms > lim.execution_ceiling_ms as f64 {
                let _ = self.reset_scene();
                return Err(execution_ceiling_message(elapsed_ms, lim.execution_ceiling_ms));
            }
            Some(graph)
        } else {
            None
        };

        // 2. Serialize populated scene via `ThreeEngine.serializeCurrentSceneToGLB()` with direct
        //    zero-copy Rust capture (`__three_live_native_stash_glb__`).
        //    Charge only eval + serialize (not step 1b's extraction or step 1's lazy-kit load)
        //    against the transcode ceiling so `extract_scene = true` matches `compile_glb_with_options`.
        //    When function interactivity callbacks were skipped in step 1b, capture `TL116`
        //    diagnostics from step 2's single trace pass via `diagnosticsOut` instead of re-running
        //    extraction (which would double-charge `execution_ceiling_ms` and re-invoke stateful
        //    callbacks on already-mutated closure state).
        let (ser_clock, ser_lazy_start_ms) = if extract_scene {
            (Stopwatch::started_ms_ago(eval_ms), lazy_kit_bootstrap_ms())
        } else if lazy_kit_bootstrap_ms() != lazy_start_ms {
            (clock_excluding_lazy_kits(&clock, lazy_start_ms), lazy_kit_bootstrap_ms())
        } else {
            (clock, lazy_start_ms)
        };
        let capture_tl116 = extract_scene && trace_skipped;
        let glb_call = match (bake_animations, defer_proc, capture_tl116) {
            (true, false, false) => "ThreeEngine.serializeCurrentSceneToGLB();",
            (false, false, false) => {
                "ThreeEngine.serializeCurrentSceneToGLB({ bakeAnimations: false });"
            }
            (true, true, false) => {
                "ThreeEngine.serializeCurrentSceneToGLB({ proceduralTextures: 'defer' });"
            }
            (false, true, false) => {
                "ThreeEngine.serializeCurrentSceneToGLB({ bakeAnimations: false, proceduralTextures: 'defer' });"
            }
            (true, false, true) => {
                "(()=>{const d=[],g=ThreeEngine.serializeCurrentSceneToGLB({diagnosticsOut:d});return[g,JSON.stringify(d.filter(x=>x&&x.code==='TL116'))];})()"
            }
            (false, false, true) => {
                "(()=>{const d=[],g=ThreeEngine.serializeCurrentSceneToGLB({bakeAnimations:false,diagnosticsOut:d});return[g,JSON.stringify(d.filter(x=>x&&x.code==='TL116'))];})()"
            }
            (true, true, true) => {
                "(()=>{const d=[],g=ThreeEngine.serializeCurrentSceneToGLB({proceduralTextures:'defer',diagnosticsOut:d});return[g,JSON.stringify(d.filter(x=>x&&x.code==='TL116'))];})()"
            }
            (false, true, true) => {
                "(()=>{const d=[],g=ThreeEngine.serializeCurrentSceneToGLB({bakeAnimations:false,proceduralTextures:'defer',diagnosticsOut:d});return[g,JSON.stringify(d.filter(x=>x&&x.code==='TL116'))];})()"
            }
        };
        let (eval_res, stashed_glb) = crate::usdz::with_direct_glb_capture(|| {
            self.eval_with_deadline(
                glb_call,
                &ser_clock,
                lim.transcode_ceiling_ms,
                "SECURITY_3D_TRANSCODE_CEILING_MS",
                "sceneToGLB() evaluation failed",
            )
        });
        let glb_val = match eval_res {
            Ok(val) => val,
            Err(e) => {
                let _ = self.reset_scene();
                return Err(e);
            }
        };

        let (glb_bytes, tl116_json) = if capture_tl116 {
            let pair = glb_val.as_object();
            let bytes = match stashed_glb {
                Some(bytes) => bytes,
                None => {
                    let g = pair
                        .as_ref()
                        .and_then(|o| o.get(0u32, &mut self.context).ok())
                        .unwrap_or_default();
                    crate::usdz::extract_byte_buffer(&g, &mut self.context).map_err(|e| {
                        let _ = self.reset_scene();
                        format!("Failed to extract GLB binary bytes: {}", e)
                    })?
                }
            };
            let diag_json = pair.and_then(|o| o.get(1u32, &mut self.context).ok()).and_then(|v| {
                v.as_string()
                    .filter(|s| s.len() <= MAX_INTERACTIVITY_JSON_BYTES)
                    .map(|s| s.to_std_string_escaped())
            });
            (bytes, diag_json)
        } else {
            let bytes = match stashed_glb {
                Some(bytes) => bytes,
                None => {
                    crate::usdz::extract_byte_buffer(&glb_val, &mut self.context).map_err(|e| {
                        let _ = self.reset_scene();
                        format!("Failed to extract GLB binary bytes: {}", e)
                    })?
                }
            };
            (bytes, None)
        };

        let total_elapsed_ms = elapsed_excluding_lazy_kits(&ser_clock, ser_lazy_start_ms);
        if total_elapsed_ms > lim.transcode_ceiling_ms as f64 {
            let _ = self.reset_scene();
            return Err(format!(
                "3D GLB compilation time ({:.1} ms) exceeded SECURITY_3D_TRANSCODE_CEILING_MS ({} ms)",
                total_elapsed_ms, lim.transcode_ceiling_ms
            ));
        }

        if let (Some(graph), Some(json_str)) = (scene_graph.as_mut(), tl116_json.as_deref()) {
            merge_tl116_diagnostics(graph, json_str);
        }

        let _ = self.reset_scene();
        Ok((scene_graph, glb_bytes))
    }

    /// Directly compiles a Three.js scene script into an Apple 64-byte aligned USDZ archive.
    pub fn compile_usdz(&mut self, script: &str) -> Result<Vec<u8>, String> {
        self.compile_usdz_with_ao(script, UsdzAoOptions::default())
    }

    /// Directly compiles a Three.js scene script into an Apple 64-byte aligned USDZ archive,
    /// optionally auto-baking static vertex AO into `primvars:displayColor` for RealityKit /
    /// AR Quick Look when `ao.mode` is enabled.
    pub fn compile_usdz_with_ao(
        &mut self,
        script: &str,
        ao: UsdzAoOptions,
    ) -> Result<Vec<u8>, String> {
        self.compile_usdz_with_options(script, ao, true)
    }

    /// Directly compiles a Three.js scene script into a USDZ archive with explicit AO and
    /// `animate(t)` baking controls.
    pub fn compile_usdz_with_options(
        &mut self,
        script: &str,
        ao: UsdzAoOptions,
        bake_animations: bool,
    ) -> Result<Vec<u8>, String> {
        if self.poisoned {
            return Err("SecurityError: JS engine is poisoned after a prior timeout".to_string());
        }
        let lim = self.sync_limits()?;
        if script.len() > lim.max_script_bytes {
            return Err(format!(
                "Script length ({} bytes) exceeds SECURITY_3D_MAX_SCRIPT_BYTES ({})",
                script.len(),
                lim.max_script_bytes
            ));
        }

        let clock = Stopwatch::start();
        let lazy_start_ms = lazy_kit_bootstrap_ms();

        // 1. Evaluate script in isolated FunctionBody scope, under the wall-clock deadline
        if let Err(e) = self.eval_isolated_script(script, &clock) {
            let _ = self.reset_scene();
            return Err(e);
        }

        // 3. Serialize via ThreeEngine.serializeCurrentSceneToUSDZ() (never user-mutable
        //    `scene.toUSDZ()`) with direct zero-copy native capture and preemptive deadline.
        let usdz_call = match (ao.to_js_literal(), bake_animations) {
            (Some(opts), true) => format!("ThreeEngine.serializeCurrentSceneToUSDZ({});", opts),
            (Some(opts), false) => {
                format!(
                    "ThreeEngine.serializeCurrentSceneToUSDZ(Object.assign({}, {{ bakeAnimations: false }}));",
                    opts
                )
            }
            (None, true) => "ThreeEngine.serializeCurrentSceneToUSDZ();".to_string(),
            (None, false) => {
                "ThreeEngine.serializeCurrentSceneToUSDZ({ bakeAnimations: false });".to_string()
            }
        };
        let usdz_clock = clock_excluding_lazy_kits(&clock, lazy_start_ms);
        let (eval_res, stashed_usdz) = crate::usdz::with_direct_usdz_capture(|| {
            self.eval_with_deadline(
                &usdz_call,
                &usdz_clock,
                lim.transcode_ceiling_ms,
                "SECURITY_3D_TRANSCODE_CEILING_MS",
                "sceneToUSDZ() evaluation failed",
            )
        });
        let usdz_val = match eval_res {
            Ok(val) => val,
            Err(e) => {
                let _ = self.reset_scene();
                return Err(e);
            }
        };

        let usdz_bytes = match stashed_usdz {
            Some(bytes) => bytes,
            None => {
                crate::usdz::extract_byte_buffer(&usdz_val, &mut self.context).map_err(|e| {
                    let _ = self.reset_scene();
                    format!("Failed to extract USDZ binary bytes: {}", e)
                })?
            }
        };

        // 3. Check cumulative wall-clock ceiling after USDZ packaging.
        let total_elapsed_ms = elapsed_excluding_lazy_kits(&clock, lazy_start_ms);
        if total_elapsed_ms > lim.transcode_ceiling_ms as f64 {
            let _ = self.reset_scene();
            return Err(format!(
                "3D USDZ compilation time ({:.1} ms) exceeded SECURITY_3D_TRANSCODE_CEILING_MS ({} ms)",
                total_elapsed_ms, lim.transcode_ceiling_ms
            ));
        }

        // 4. Reset scene graph to free memory
        let _ = self.reset_scene();

        Ok(usdz_bytes)
    }

    /// Transcodes a binary glTF 2.0 (GLB) buffer into an Apple 64-byte aligned USDZ archive.
    pub fn glb_to_usdz(&mut self, glb: &[u8]) -> Result<Vec<u8>, String> {
        self.glb_to_usdz_with_ao(glb, UsdzAoOptions::default())
    }

    /// Transcodes a binary glTF 2.0 (GLB) buffer into an Apple 64-byte aligned USDZ archive,
    /// optionally auto-baking static vertex AO into `primvars:displayColor` for RealityKit /
    /// AR Quick Look when `ao.mode` is enabled (skipping GLBs already marked `threeLiveAOBaked`).
    pub fn glb_to_usdz_with_ao(
        &mut self,
        glb: &[u8],
        ao: UsdzAoOptions,
    ) -> Result<Vec<u8>, String> {
        if self.poisoned {
            return Err("SecurityError: JS engine is poisoned after a prior timeout".to_string());
        }
        let lim = self.sync_limits()?;
        if glb.len() > lim.max_heap_bytes {
            return Err(format!(
                "GLB input size ({} bytes) exceeds SECURITY_3D_MAX_HEAP_BYTES ({})",
                glb.len(),
                lim.max_heap_bytes
            ));
        }

        let clock = Stopwatch::start();

        let uint8_arr = crate::usdz::js_uint8_array_from_slice(glb, &mut self.context)
            .map_err(|e| format!("Failed to create Uint8Array for GLB: {}", e))?;

        self.context
            .global_object()
            .set(js_string!("__three_live_temp_glb__"), uint8_arr, false, &mut self.context)
            .map_err(|e| format!("Failed to set temp GLB: {}", e))?;

        let convert_call = match ao.to_js_literal() {
            Some(opts) => format!(
                "(() => {{ try {{ return ThreeEngine.glbToUSDZ(__three_live_temp_glb__, {}); }} finally {{ delete globalThis.__three_live_temp_glb__; }} }})();",
                opts
            ),
            None => "(() => { try { return ThreeEngine.glbToUSDZ(__three_live_temp_glb__); } finally { delete globalThis.__three_live_temp_glb__; } })();".to_string(),
        };
        let (eval_res, stashed_usdz) = crate::usdz::with_direct_usdz_capture(|| {
            self.eval_with_deadline(
                &convert_call,
                &clock,
                lim.transcode_ceiling_ms,
                "SECURITY_3D_TRANSCODE_CEILING_MS",
                "THREE.glbToUSDZ() failed",
            )
        });
        let usdz_val = eval_res?;

        let usdz_bytes = match stashed_usdz {
            Some(bytes) => bytes,
            None => crate::usdz::extract_byte_buffer(&usdz_val, &mut self.context)
                .map_err(|e| format!("Failed to extract converted USDZ binary bytes: {}", e))?,
        };

        let total_elapsed_ms = clock.elapsed_ms();
        if total_elapsed_ms > lim.transcode_ceiling_ms as f64 {
            let _ = self.reset_scene();
            return Err(format!(
                "GLB to USDZ conversion time ({:.1} ms) exceeded SECURITY_3D_TRANSCODE_CEILING_MS ({} ms)",
                total_elapsed_ms, lim.transcode_ceiling_ms
            ));
        }

        Ok(usdz_bytes)
    }

    /// High-performance zero-copy scene graph extraction directly from Boa VM objects.
    fn extract_scene_raw(&mut self, clock: &Stopwatch) -> Result<SceneGraph, RawExtractionError> {
        self.extract_scene_raw_with(clock, true).map(|(graph, _)| graph)
    }

    /// [`Self::extract_scene_raw`]; `trace = false` skips interactivity callback tracing, which
    /// invokes user handlers, so the scene can be inspected without side effects. Also returns
    /// whether tracing was skipped for a scene that has interactivity callbacks to trace.
    fn extract_scene_raw_with(
        &mut self,
        clock: &Stopwatch,
        trace: bool,
    ) -> Result<(SceneGraph, bool), RawExtractionError> {
        let lim = active_limits();
        let extract_call = if trace {
            "__three_live_extract_scene_raw__()"
        } else {
            "__three_live_extract_scene_raw__({ trace: false })"
        };
        let raw_val = self
            .eval_with_deadline(
                extract_call,
                clock,
                lim.execution_ceiling_ms,
                "SECURITY_3D_EXECUTION_CEILING_MS",
                "Raw extraction call failed",
            )
            .map_err(|e| {
                if e.contains("SECURITY_3D") || e.contains("exceeded") {
                    RawExtractionError::Quota(e)
                } else {
                    RawExtractionError::Format(e)
                }
            })?;

        let scene_obj = raw_val.as_object().ok_or_else(|| {
            RawExtractionError::Format("Raw extraction result is not an object".to_string())
        })?;
        let trace_skipped = scene_obj
            .get(js_string!("trace_skipped"), &mut self.context)
            .map(|v| v.to_boolean())
            .unwrap_or(false);

        // 1. Meshes
        let meshes_val = scene_obj
            .get(js_string!("meshes"), &mut self.context)
            .map_err(|e| RawExtractionError::Format(format!("Failed to get meshes: {}", e)))?;
        let meshes_obj = meshes_val
            .as_object()
            .ok_or_else(|| RawExtractionError::Format("Meshes is not an object".to_string()))?;
        let meshes_arr = JsArray::from_object(meshes_obj.clone())
            .map_err(|e| RawExtractionError::Format(format!("Meshes is not an array: {}", e)))?;

        let meshes_len = meshes_arr.length(&mut self.context).map_err(|e| {
            RawExtractionError::Format(format!("Failed to get meshes length: {}", e))
        })? as usize;

        if meshes_len > lim.max_meshes {
            return Err(RawExtractionError::Quota(format!(
                "Scene exceeds maximum allowed meshes ({}/{})",
                meshes_len, lim.max_meshes
            )));
        }

        let mut total_vertices = 0usize;
        let mut total_indices = 0usize;
        let mut rust_meshes = Vec::with_capacity(meshes_len);

        for i in 0..meshes_len {
            let mesh_val = meshes_arr.at(i as i64, &mut self.context).map_err(|e| {
                RawExtractionError::Format(format!("Failed to get mesh {}: {}", i, e))
            })?;
            let mesh_obj = mesh_val.as_object().ok_or_else(|| {
                RawExtractionError::Format(format!("Mesh {} is not an object", i))
            })?;

            let name = mesh_obj
                .get(js_string!("name"), &mut self.context)
                .ok()
                .and_then(|v| {
                    v.as_string().filter(|s| s.len() <= 1024).map(|s| s.to_std_string_escaped())
                })
                .unwrap_or_else(|| format!("Mesh_{}", i));

            let pos_val =
                mesh_obj.get(js_string!("pos"), &mut self.context).unwrap_or(JsValue::undefined());
            let pos_trans = extract_f32_3(&pos_val, [0.0, 0.0, 0.0], &mut self.context);

            let scale_val = mesh_obj
                .get(js_string!("scale"), &mut self.context)
                .unwrap_or(JsValue::undefined());
            let scale_trans = extract_f32_3(&scale_val, [1.0, 1.0, 1.0], &mut self.context);

            // Raw positions (source of truth for actual vertex count)
            let raw_pos_val = mesh_obj
                .get(js_string!("raw_positions"), &mut self.context)
                .unwrap_or(JsValue::undefined());
            let raw_positions =
                extract_float_buffer(&raw_pos_val, &mut self.context).map_err(|e| {
                    if e.contains("SECURITY_3D") || e.contains("exceeds") {
                        RawExtractionError::Quota(e)
                    } else {
                        RawExtractionError::Format(e)
                    }
                })?;

            let vertex_count = raw_positions.len() / 3;
            total_vertices = total_vertices.saturating_add(vertex_count);
            if total_vertices > lim.max_vertices {
                return Err(RawExtractionError::Quota(format!(
                    "Scene exceeds maximum allowed vertices ({}/{})",
                    total_vertices, lim.max_vertices
                )));
            }

            // Vertices stay in mesh-local space; the world offset/scale become the
            // glTF node's `translation`/`scale`, so runtime transforms (follow,
            // handles, KHR_interactivity pointers) pivot about the mesh origin
            // exactly as on the web.
            let mut positions = Vec::with_capacity(vertex_count);
            for chunk in raw_positions.as_chunks::<3>().0 {
                positions.push([chunk[0], chunk[1], chunk[2]]);
            }

            // Raw normals
            let raw_norm_val = mesh_obj
                .get(js_string!("raw_normals"), &mut self.context)
                .unwrap_or(JsValue::undefined());
            let raw_normals = extract_float_buffer(&raw_norm_val, &mut self.context)
                .map_err(RawExtractionError::Format)?;
            let mut normals = Vec::with_capacity(raw_normals.len() / 3);
            for chunk in raw_normals.as_chunks::<3>().0 {
                normals.push([chunk[0], chunk[1], chunk[2]]);
            }

            // Raw UVs
            let raw_uv_val = mesh_obj
                .get(js_string!("raw_uvs"), &mut self.context)
                .unwrap_or(JsValue::undefined());
            let raw_uvs = extract_float_buffer(&raw_uv_val, &mut self.context)
                .map_err(RawExtractionError::Format)?;
            let mut uvs = Vec::with_capacity(raw_uvs.len() / 2);
            for chunk in raw_uvs.as_chunks::<2>().0 {
                uvs.push([chunk[0], chunk[1]]);
            }

            // Secondary UVs (TEXCOORD_1)
            let raw_uv1_val = mesh_obj
                .get(js_string!("raw_uvs1"), &mut self.context)
                .unwrap_or(JsValue::undefined());
            let raw_uvs1 = extract_float_buffer(&raw_uv1_val, &mut self.context)
                .map_err(RawExtractionError::Format)?;
            let mut uvs1 = Vec::with_capacity(raw_uvs1.len() / 2);
            for chunk in raw_uvs1.as_chunks::<2>().0 {
                uvs1.push([chunk[0], chunk[1]]);
            }

            // Raw Vertex Colors (RGB)
            let raw_col_val = mesh_obj
                .get(js_string!("raw_colors"), &mut self.context)
                .unwrap_or(JsValue::undefined());
            let raw_colors = extract_float_buffer(&raw_col_val, &mut self.context)
                .map_err(RawExtractionError::Format)?;
            let mut colors = Vec::with_capacity(raw_colors.len() / 3);
            for chunk in raw_colors.as_chunks::<3>().0 {
                colors.push([chunk[0], chunk[1], chunk[2]]);
            }

            // Raw indices
            let raw_idx_val = mesh_obj
                .get(js_string!("raw_indices"), &mut self.context)
                .unwrap_or(JsValue::undefined());
            let indices = extract_u32_buffer(&raw_idx_val, vertex_count, &mut self.context)
                .map_err(|e| {
                    if e.contains("SECURITY_3D")
                        || e.contains("exceeds")
                        || e.contains("out of bounds")
                    {
                        RawExtractionError::Quota(e)
                    } else {
                        RawExtractionError::Format(e)
                    }
                })?;

            let raw_groups_val = mesh_obj
                .get(js_string!("raw_groups"), &mut self.context)
                .unwrap_or(JsValue::undefined());
            let raw_groups_u32 = extract_raw_u32_slice(&raw_groups_val, &mut self.context)
                .map_err(|e| {
                    if e.contains("SECURITY_3D") || e.contains("exceeds") {
                        RawExtractionError::Quota(e)
                    } else {
                        RawExtractionError::Format(e)
                    }
                })?;
            let mut groups = Vec::with_capacity(raw_groups_u32.len() / 4);
            let mut group_index_sum = 0usize;
            for chunk in raw_groups_u32.as_chunks::<4>().0 {
                let start = (chunk[0] as usize).min(indices.len());
                let count = (chunk[1] as usize).min(indices.len().saturating_sub(start));
                if count == 0 {
                    continue;
                }
                group_index_sum = group_index_sum.saturating_add(count);
                let material_index = (chunk[2] != u32::MAX).then_some(chunk[2] as usize);
                let use_vertex_colors = chunk[3] != 0;
                groups.push(MeshMaterialGroup { start, count, material_index, use_vertex_colors });
            }

            total_indices = total_indices.saturating_add(indices.len().max(group_index_sum));
            if total_indices > lim.max_indices {
                return Err(RawExtractionError::Quota(format!(
                    "Scene exceeds maximum allowed indices ({}/{})",
                    total_indices, lim.max_indices
                )));
            }

            let mat_idx_val = mesh_obj
                .get(js_string!("material_index"), &mut self.context)
                .unwrap_or(JsValue::undefined());
            let material_index = mat_idx_val.as_number().map(|n| n as usize);

            let xr_traits = mesh_obj
                .get(js_string!("xr_traits_json"), &mut self.context)
                .ok()
                .and_then(|v| {
                    v.as_string()
                        .filter(|s| s.len() <= 16 * 1024)
                        .map(|s| s.to_std_string_escaped())
                })
                .and_then(|json_str| serde_json::from_str::<serde_json::Value>(&json_str).ok());
            let xr_normalized = read_json_field(
                &mesh_obj,
                "xr_normalized_json",
                MAX_XR_JSON_BYTES,
                &mut self.context,
            );
            let xr_scenecore = read_json_field(
                &mesh_obj,
                "xr_scenecore_json",
                MAX_XR_JSON_BYTES,
                &mut self.context,
            );

            let variant_mappings = read_json_field(
                &mesh_obj,
                "variant_mappings_json",
                MAX_XR_JSON_BYTES,
                &mut self.context,
            );

            rust_meshes.push(Mesh3D {
                name,
                positions,
                normals,
                uvs,
                uvs1,
                colors,
                indices,
                material_index,
                groups,
                morph_targets: Vec::new(),
                morph_weights: Vec::new(),
                joint_indices: Vec::new(),
                joint_weights: Vec::new(),
                variant_mappings,
                xr_traits,
                xr_normalized,
                xr_scenecore,
                xr_hubs: read_json_field(
                    &mesh_obj,
                    "xr_hubs_json",
                    MAX_XR_JSON_BYTES,
                    &mut self.context,
                ),
                translation: pos_trans,
                scale: scale_trans,
            });
        }

        // 2. Materials
        let mats_val = scene_obj
            .get(js_string!("materials"), &mut self.context)
            .unwrap_or(JsValue::undefined());
        let mut rust_materials = Vec::new();
        if let Some(mats_obj) = mats_val.as_object() {
            if let Ok(mats_arr) = JsArray::from_object(mats_obj.clone()) {
                let mats_len =
                    (mats_arr.length(&mut self.context).unwrap_or(0) as usize).min(lim.max_meshes);
                for i in 0..mats_len {
                    if let Ok(mat_val) = mats_arr.at(i as i64, &mut self.context) {
                        if let Some(mat_obj) = mat_val.as_object() {
                            let name = mat_obj
                                .get(js_string!("name"), &mut self.context)
                                .ok()
                                .and_then(|v| {
                                    v.as_string()
                                        .filter(|s| s.len() <= 1024)
                                        .map(|s| s.to_std_string_escaped())
                                })
                                .unwrap_or_else(|| format!("Material_{}", i));

                            let base_color_val = mat_obj
                                .get(js_string!("base_color"), &mut self.context)
                                .unwrap_or(JsValue::undefined());
                            let base_color = extract_f32_4(
                                &base_color_val,
                                [1.0, 1.0, 1.0, 1.0],
                                &mut self.context,
                            );

                            let metallic = mat_obj
                                .get(js_string!("metallic"), &mut self.context)
                                .ok()
                                .and_then(|v| v.as_number())
                                .unwrap_or(0.0) as f32;

                            let roughness = mat_obj
                                .get(js_string!("roughness"), &mut self.context)
                                .ok()
                                .and_then(|v| v.as_number())
                                .unwrap_or(0.5) as f32;

                            let double_sided = mat_obj
                                .get(js_string!("double_sided"), &mut self.context)
                                .ok()
                                .and_then(|v| v.as_boolean())
                                .unwrap_or(false);

                            let base_color_texture = mat_obj
                                .get(js_string!("base_color_texture"), &mut self.context)
                                .ok()
                                .and_then(|v| {
                                    v.as_string()
                                        .filter(|s| s.len() <= lim.max_heap_bytes)
                                        .map(|s| s.to_std_string_escaped())
                                });

                            let metallic_roughness_texture = mat_obj
                                .get(js_string!("metallic_roughness_texture"), &mut self.context)
                                .ok()
                                .and_then(|v| {
                                    v.as_string()
                                        .filter(|s| s.len() <= lim.max_heap_bytes)
                                        .map(|s| s.to_std_string_escaped())
                                });

                            let normal_texture = mat_obj
                                .get(js_string!("normal_texture"), &mut self.context)
                                .ok()
                                .and_then(|v| {
                                    v.as_string()
                                        .filter(|s| s.len() <= lim.max_heap_bytes)
                                        .map(|s| s.to_std_string_escaped())
                                });

                            let normal_scale = mat_obj
                                .get(js_string!("normal_scale"), &mut self.context)
                                .ok()
                                .and_then(|v| v.as_number())
                                .filter(|v| v.is_finite())
                                .unwrap_or(1.0)
                                as f32;

                            let emissive_val = mat_obj
                                .get(js_string!("emissive_factor"), &mut self.context)
                                .unwrap_or(JsValue::undefined());
                            let emissive_factor =
                                extract_f32_3(&emissive_val, [0.0, 0.0, 0.0], &mut self.context);

                            let emissive_texture = mat_obj
                                .get(js_string!("emissive_texture"), &mut self.context)
                                .ok()
                                .and_then(|v| {
                                    v.as_string()
                                        .filter(|s| s.len() <= lim.max_heap_bytes)
                                        .map(|s| s.to_std_string_escaped())
                                });

                            let occlusion_texture = mat_obj
                                .get(js_string!("occlusion_texture"), &mut self.context)
                                .ok()
                                .and_then(|v| {
                                    v.as_string()
                                        .filter(|s| s.len() <= lim.max_heap_bytes)
                                        .map(|s| s.to_std_string_escaped())
                                });

                            let occlusion_strength = mat_obj
                                .get(js_string!("occlusion_strength"), &mut self.context)
                                .ok()
                                .and_then(|v| v.as_number())
                                .filter(|v| v.is_finite())
                                .unwrap_or(1.0)
                                .clamp(0.0, 1.0)
                                as f32;

                            let lightmap_texture = mat_obj
                                .get(js_string!("lightmap_texture"), &mut self.context)
                                .ok()
                                .and_then(|v| {
                                    v.as_string()
                                        .filter(|s| s.len() <= lim.max_heap_bytes)
                                        .map(|s| s.to_std_string_escaped())
                                });

                            let lightmap_tex_coord = mat_obj
                                .get(js_string!("lightmap_tex_coord"), &mut self.context)
                                .ok()
                                .and_then(|v| v.as_number())
                                .filter(|v| v.is_finite() && *v >= 0.0)
                                .map(|v| v.round() as u32)
                                .unwrap_or(1);

                            let lightmap_intensity = crate::scene::sanitize_lightmap_intensity(
                                mat_obj
                                    .get(js_string!("lightmap_intensity"), &mut self.context)
                                    .ok()
                                    .and_then(|v| v.as_number()),
                                1.0,
                            );

                            let lightmap_role = crate::scene::parse_lightmap_role(
                                mat_obj
                                    .get(js_string!("lightmap_role"), &mut self.context)
                                    .ok()
                                    .and_then(|v| {
                                        v.as_string()
                                            .filter(|s| s.len() <= 64)
                                            .map(|s| s.to_std_string_escaped())
                                    })
                                    .as_deref(),
                            );

                            let lightmap_moods = mat_obj
                                .get(js_string!("lightmap_moods_json"), &mut self.context)
                                .ok()
                                .and_then(|v| {
                                    v.as_string()
                                        .filter(|s| s.len() <= lim.max_heap_bytes)
                                        .map(|s| s.to_std_string_escaped())
                                })
                                .and_then(|s| serde_json::from_str(&s).ok())
                                .map(|m| {
                                    crate::scene::sanitize_lightmap_moods(m, lightmap_intensity)
                                })
                                .unwrap_or_default();

                            let clearcoat = mat_obj
                                .get(js_string!("clearcoat"), &mut self.context)
                                .ok()
                                .and_then(|v| v.as_number())
                                .unwrap_or(0.0) as f32;

                            let clearcoat_roughness = mat_obj
                                .get(js_string!("clearcoat_roughness"), &mut self.context)
                                .ok()
                                .and_then(|v| v.as_number())
                                .unwrap_or(0.0)
                                as f32;

                            let transmission = mat_obj
                                .get(js_string!("transmission"), &mut self.context)
                                .ok()
                                .and_then(|v| v.as_number())
                                .unwrap_or(0.0)
                                as f32;

                            let ior = mat_obj
                                .get(js_string!("ior"), &mut self.context)
                                .ok()
                                .and_then(|v| v.as_number())
                                .unwrap_or(1.5) as f32;

                            let thickness = mat_obj
                                .get(js_string!("thickness"), &mut self.context)
                                .ok()
                                .and_then(|v| v.as_number())
                                .unwrap_or(0.0) as f32;

                            let read_tc = |key: &str, ctx: &mut boa_engine::Context| -> u32 {
                                mat_obj
                                    .get(boa_engine::JsString::from(key), ctx)
                                    .ok()
                                    .and_then(|v| v.as_number())
                                    .filter(|v| v.is_finite() && *v >= 0.0)
                                    .map(|v| v.round() as u32)
                                    .unwrap_or(0)
                            };
                            let base_color_tex_coord =
                                read_tc("base_color_tex_coord", &mut self.context);
                            let metallic_roughness_tex_coord =
                                read_tc("metallic_roughness_tex_coord", &mut self.context);
                            let normal_tex_coord = read_tc("normal_tex_coord", &mut self.context);
                            let emissive_tex_coord =
                                read_tc("emissive_tex_coord", &mut self.context);
                            let occlusion_tex_coord =
                                read_tc("occlusion_tex_coord", &mut self.context);

                            let alpha_blend = mat_obj
                                .get(js_string!("alpha_blend"), &mut self.context)
                                .ok()
                                .and_then(|v| v.as_boolean())
                                .unwrap_or(false);

                            let alpha_mask = mat_obj
                                .get(js_string!("alpha_mask"), &mut self.context)
                                .ok()
                                .and_then(|v| v.as_boolean())
                                .unwrap_or(false);

                            let alpha_cutoff = mat_obj
                                .get(js_string!("alpha_cutoff"), &mut self.context)
                                .ok()
                                .and_then(|v| v.as_number())
                                .filter(|v| v.is_finite())
                                .map(|v| (v as f32).clamp(0.0, 1.0))
                                .unwrap_or(0.5);

                            let env_map_intensity = mat_obj
                                .get(js_string!("env_map_intensity"), &mut self.context)
                                .ok()
                                .and_then(|v| v.as_number())
                                .filter(|v| v.is_finite())
                                .map(|v| (v as f32).max(0.0));

                            let raw_tsl = read_json_field(
                                &mat_obj,
                                "tsl_json",
                                MAX_INTERACTIVITY_JSON_BYTES,
                                &mut self.context,
                            );

                            rust_materials.push(Material3D {
                                name,
                                base_color,
                                metallic,
                                roughness,
                                double_sided,
                                base_color_texture,
                                base_color_tex_coord,
                                metallic_roughness_texture,
                                metallic_roughness_tex_coord,
                                normal_texture,
                                normal_tex_coord,
                                normal_scale,
                                emissive_factor,
                                emissive_texture,
                                emissive_tex_coord,
                                occlusion_texture,
                                occlusion_tex_coord,
                                occlusion_strength,
                                lightmap_texture,
                                lightmap_tex_coord,
                                lightmap_intensity,
                                lightmap_role,
                                lightmap_moods,
                                lightmap_electric: None,
                                clearcoat,
                                clearcoat_roughness,
                                transmission,
                                ior,
                                thickness,
                                alpha_blend,
                                alpha_mask,
                                alpha_cutoff,
                                env_map_intensity,
                                tsl: raw_tsl,
                                emissive_base_factor: None,
                                emissive_strength: 1.0,
                            });
                        }
                    }
                }
            }
        }

        // 3. Lights
        let lights_val =
            scene_obj.get(js_string!("lights"), &mut self.context).unwrap_or(JsValue::undefined());
        let mut rust_lights = Vec::new();
        if let Some(lights_obj) = lights_val.as_object() {
            if let Ok(lights_arr) = JsArray::from_object(lights_obj.clone()) {
                let lights_len =
                    (lights_arr.length(&mut self.context).unwrap_or(0) as usize).min(64);
                for i in 0..lights_len {
                    if let Ok(light_val) = lights_arr.at(i as i64, &mut self.context) {
                        if let Some(light_obj) = light_val.as_object() {
                            let light_type = light_obj
                                .get(js_string!("light_type"), &mut self.context)
                                .ok()
                                .and_then(|v| v.as_string().map(|s| s.to_std_string_escaped()))
                                .unwrap_or_else(|| "directional".to_string());

                            let color_val = light_obj
                                .get(js_string!("color"), &mut self.context)
                                .unwrap_or(JsValue::undefined());
                            let color =
                                extract_f32_3(&color_val, [1.0, 1.0, 1.0], &mut self.context);

                            let intensity = light_obj
                                .get(js_string!("intensity"), &mut self.context)
                                .ok()
                                .and_then(|v| v.as_number())
                                .unwrap_or(1.0) as f32;

                            let pos_val = light_obj
                                .get(js_string!("position"), &mut self.context)
                                .unwrap_or(JsValue::undefined());
                            let position =
                                extract_f32_3(&pos_val, [0.0, 10.0, 10.0], &mut self.context);

                            let dir_val = light_obj
                                .get(js_string!("direction"), &mut self.context)
                                .unwrap_or(JsValue::undefined());
                            let direction = if dir_val.is_undefined() || dir_val.is_null() {
                                None
                            } else {
                                Some(extract_f32_3(&dir_val, [0.0, -1.0, 0.0], &mut self.context))
                            };

                            let range = light_obj
                                .get(js_string!("range"), &mut self.context)
                                .ok()
                                .and_then(|v| v.as_number())
                                .unwrap_or(0.0) as f32;

                            let inner_cone_angle = light_obj
                                .get(js_string!("inner_cone_angle"), &mut self.context)
                                .ok()
                                .and_then(|v| v.as_number())
                                .unwrap_or(0.0)
                                as f32;

                            let outer_cone_angle = light_obj
                                .get(js_string!("outer_cone_angle"), &mut self.context)
                                .ok()
                                .and_then(|v| v.as_number())
                                .unwrap_or(std::f64::consts::FRAC_PI_3)
                                as f32;

                            let gnd_val = light_obj
                                .get(js_string!("ground_color"), &mut self.context)
                                .unwrap_or(JsValue::undefined());
                            let ground_color = if gnd_val.is_undefined() || gnd_val.is_null() {
                                None
                            } else {
                                Some(extract_f32_3(&gnd_val, [0.2, 0.2, 0.2], &mut self.context))
                            };

                            let node_index =
                                match read_index(&light_obj, "node_index", &mut self.context) {
                                    IndexField::Some(idx) => Some(idx),
                                    _ => None,
                                };

                            let shadow = light_obj
                                .get(js_string!("shadow"), &mut self.context)
                                .ok()
                                .and_then(|v| v.as_object())
                                .and_then(|sh_obj| {
                                    let cast = sh_obj
                                        .get(js_string!("cast"), &mut self.context)
                                        .ok()
                                        .and_then(|v| v.as_boolean())
                                        .unwrap_or(false);
                                    if !cast {
                                        return None;
                                    }
                                    let map_size = sh_obj
                                        .get(js_string!("map_size"), &mut self.context)
                                        .ok()
                                        .and_then(|v| v.as_number())
                                        .or_else(|| {
                                            sh_obj
                                                .get(js_string!("mapSize"), &mut self.context)
                                                .ok()
                                                .and_then(|v| v.as_number())
                                        })
                                        .filter(|v| v.is_finite())
                                        .map(|v| (v.round() as i64).clamp(256, 2048) as u32)
                                        .unwrap_or(1024);
                                    let bias = sh_obj
                                        .get(js_string!("bias"), &mut self.context)
                                        .ok()
                                        .and_then(|v| v.as_number())
                                        .filter(|v| v.is_finite())
                                        .map(|v| v.clamp(-0.05, 0.05) as f32)
                                        .unwrap_or(-0.0005);
                                    let normal_bias = sh_obj
                                        .get(js_string!("normal_bias"), &mut self.context)
                                        .ok()
                                        .and_then(|v| v.as_number())
                                        .or_else(|| {
                                            sh_obj
                                                .get(js_string!("normalBias"), &mut self.context)
                                                .ok()
                                                .and_then(|v| v.as_number())
                                        })
                                        .filter(|v| v.is_finite())
                                        .map(|v| {
                                            v.clamp(
                                                0.0,
                                                crate::scene::MAX_EXPLICIT_SHADOW_NORMAL_BIAS
                                                    as f64,
                                            ) as f32
                                        })
                                        .unwrap_or(0.015);
                                    let radius = sh_obj
                                        .get(js_string!("radius"), &mut self.context)
                                        .ok()
                                        .and_then(|v| v.as_number())
                                        .filter(|v| v.is_finite())
                                        .map(|v| v.clamp(0.0, 16.0) as f32)
                                        .unwrap_or(1.5);
                                    let light_size = sh_obj
                                        .get(js_string!("light_size"), &mut self.context)
                                        .ok()
                                        .and_then(|v| v.as_number())
                                        .or_else(|| {
                                            sh_obj
                                                .get(js_string!("lightSize"), &mut self.context)
                                                .ok()
                                                .and_then(|v| v.as_number())
                                        })
                                        .filter(|v| v.is_finite())
                                        .map(|v| v.clamp(0.01, 5.0) as f32)
                                        .unwrap_or(0.15);
                                    Some(crate::scene::LightShadowConfig {
                                        cast: true,
                                        map_size,
                                        bias,
                                        normal_bias,
                                        radius,
                                        light_size,
                                    })
                                });

                            let decay = light_obj
                                .get(js_string!("decay"), &mut self.context)
                                .ok()
                                .and_then(|v| v.as_number())
                                .filter(|v| v.is_finite() && *v >= 0.0)
                                .map(|v| v.min(4.0) as f32);

                            let role = light_obj
                                .get(js_string!("role"), &mut self.context)
                                .ok()
                                .and_then(|v| v.as_string().map(|s| s.to_std_string_escaped()))
                                .map(|s| s.trim().to_ascii_lowercase())
                                .filter(|s| {
                                    !s.is_empty()
                                        && !matches!(
                                            s.as_str(),
                                            "__proto__" | "constructor" | "prototype"
                                        )
                                })
                                .map(|s| s.chars().take(64).collect());

                            let mood_overrides = read_json_field(
                                &light_obj,
                                "moods_json",
                                MAX_INTERACTIVITY_JSON_BYTES,
                                &mut self.context,
                            )
                            .map(|v| crate::daylight::parse_light_mood_overrides(&v))
                            .unwrap_or_default();

                            rust_lights.push(Light3D {
                                light_type,
                                color,
                                ground_color,
                                intensity,
                                position,
                                direction,
                                range,
                                inner_cone_angle,
                                outer_cone_angle,
                                node_index,
                                shadow,
                                decay,
                                rect_width: None,
                                rect_height: None,
                                role,
                                mood_overrides,
                            });
                        }
                    }
                }
            }
        }

        // 4. Camera
        let cam_val =
            scene_obj.get(js_string!("camera"), &mut self.context).unwrap_or(JsValue::undefined());
        let mut camera_config = None;
        if let Some(cam_obj) = cam_val.as_object() {
            let fov = cam_obj
                .get(js_string!("fov"), &mut self.context)
                .ok()
                .and_then(|v| v.as_number())
                .unwrap_or(45.0) as f32;

            let pos_val = cam_obj
                .get(js_string!("position"), &mut self.context)
                .unwrap_or(JsValue::undefined());
            let position = extract_f32_3(&pos_val, [0.0, 0.0, 5.0], &mut self.context);

            let target_val = cam_obj
                .get(js_string!("target"), &mut self.context)
                .unwrap_or(JsValue::undefined());
            let target = extract_f32_3(&target_val, [0.0, 0.0, 0.0], &mut self.context);

            camera_config = Some(CameraConfig { fov, position, target });
        }

        let interactivity = read_json_field(
            &scene_obj,
            "interactivity_json",
            MAX_INTERACTIVITY_JSON_BYTES,
            &mut self.context,
        )
        .filter(|v| v.is_object());

        let variants = read_json_field(
            &scene_obj,
            "variants_json",
            MAX_INTERACTIVITY_JSON_BYTES,
            &mut self.context,
        )
        .filter(|v| v.is_object());

        let moods = read_json_field(
            &scene_obj,
            "moods_json",
            MAX_INTERACTIVITY_JSON_BYTES,
            &mut self.context,
        )
        .filter(|v| v.is_object());

        let env_xr = read_json_field(
            &scene_obj,
            "env_xr_json",
            MAX_INTERACTIVITY_JSON_BYTES,
            &mut self.context,
        )
        .filter(|v| v.is_object());
        let fog = env_xr.as_ref().and_then(crate::daylight::parse_fog_from_xr);
        let sky = env_xr.as_ref().and_then(crate::daylight::parse_sky_from_xr);
        let solar = env_xr.as_ref().and_then(crate::daylight::parse_solar_from_xr);
        let bloom = env_xr.as_ref().and_then(crate::daylight::parse_bloom_from_xr);

        let mut diagnostics: Vec<Diagnostic> = scene_obj
            .get(js_string!("diagnostics_json"), &mut self.context)
            .ok()
            .and_then(|v| {
                v.as_string()
                    .filter(|s| s.len() <= MAX_INTERACTIVITY_JSON_BYTES)
                    .map(|s| s.to_std_string_escaped())
            })
            .and_then(|json_str| serde_json::from_str::<Vec<Diagnostic>>(&json_str).ok())
            .unwrap_or_default();

        for mat in &mut rust_materials {
            if let Some(ref tsl_val) = mat.tsl {
                if let Err(diag) = crate::tsl::validate_tsl_graph(tsl_val, &mat.name) {
                    diagnostics.push(diag);
                    mat.tsl = None;
                }
            }
        }

        // 5. Scene hierarchy (absent on legacy engine assets -> flat layout).
        let nodes = self.extract_nodes(&scene_obj, rust_meshes.len())?;

        Ok((
            SceneGraph {
                meshes: rust_meshes,
                materials: rust_materials,
                lights: rust_lights,
                camera: camera_config,
                interactivity,
                variants,
                nodes,
                diagnostics,
                animations: Vec::new(),
                skins: Vec::new(),
                moods,
                exposure: None,
                fog,
                sky,
                solar,
                bloom,
            },
            trace_skipped,
        ))
    }

    /// Reads and validates `raw_nodes` (the `nodes` array of the extraction
    /// result). Every node's parent must precede it (a forest with no cycles),
    /// mesh references must be in range, and transforms are sanitized to finite
    /// values with a unit quaternion.
    fn extract_nodes(
        &mut self,
        scene_obj: &JsObject,
        mesh_count: usize,
    ) -> Result<Vec<SceneNode>, RawExtractionError> {
        let nodes_val = scene_obj
            .get(js_string!("nodes"), &mut self.context)
            .map_err(|e| RawExtractionError::Format(format!("Failed to get nodes: {}", e)))?;
        if nodes_val.is_undefined() || nodes_val.is_null() {
            return Ok(Vec::new());
        }
        let nodes_arr = nodes_val
            .as_object()
            .and_then(|o| JsArray::from_object(o.clone()).ok())
            .ok_or_else(|| RawExtractionError::Format("Nodes is not an array".to_string()))?;
        let nodes_len = nodes_arr
            .length(&mut self.context)
            .map_err(|e| RawExtractionError::Format(format!("Failed to get nodes length: {}", e)))?
            as usize;
        let max_nodes = active_limits().max_scene_nodes();
        if nodes_len > max_nodes {
            return Err(RawExtractionError::Quota(format!(
                "Scene exceeds maximum allowed nodes ({}/{})",
                nodes_len, max_nodes
            )));
        }

        let mut nodes = Vec::with_capacity(nodes_len);
        for i in 0..nodes_len {
            let node_val = nodes_arr.at(i as i64, &mut self.context).map_err(|e| {
                RawExtractionError::Format(format!("Failed to get node {}: {}", i, e))
            })?;
            let node_obj = node_val.as_object().ok_or_else(|| {
                RawExtractionError::Format(format!("Node {} is not an object", i))
            })?;

            let name = node_obj
                .get(js_string!("name"), &mut self.context)
                .ok()
                .and_then(|v| {
                    v.as_string().filter(|s| s.len() <= 1024).map(|s| s.to_std_string_escaped())
                })
                .unwrap_or_default();

            let parent = match read_index(&node_obj, "parent", &mut self.context) {
                IndexField::None => None,
                IndexField::Some(p) if p < i => Some(p),
                _ => {
                    return Err(RawExtractionError::Format(format!(
                        "Node {} has an invalid parent (must precede the node)",
                        i
                    )))
                }
            };
            let mesh = match read_index(&node_obj, "mesh", &mut self.context) {
                IndexField::None => None,
                IndexField::Some(m) if m < mesh_count => Some(m),
                _ => {
                    return Err(RawExtractionError::Format(format!(
                        "Node {} references an invalid mesh",
                        i
                    )))
                }
            };

            let t_val = node_obj
                .get(js_string!("translation"), &mut self.context)
                .unwrap_or(JsValue::undefined());
            let r_val = node_obj
                .get(js_string!("rotation"), &mut self.context)
                .unwrap_or(JsValue::undefined());
            let s_val = node_obj
                .get(js_string!("scale"), &mut self.context)
                .unwrap_or(JsValue::undefined());
            let translation =
                finite_or(extract_f32_3(&t_val, [0.0; 3], &mut self.context), [0.0; 3]);
            let rotation =
                unit_quaternion(extract_f32_4(&r_val, [0.0, 0.0, 0.0, 1.0], &mut self.context));
            let scale = finite_or(extract_f32_3(&s_val, [1.0; 3], &mut self.context), [1.0; 3]);

            let (xr_traits, xr_normalized, xr_scenecore, xr_hubs) =
                read_xr_fields(&node_obj, &mut self.context);

            let inst_mat_val = node_obj
                .get(js_string!("instance_matrices"), &mut self.context)
                .unwrap_or(JsValue::undefined());
            let instance_matrices =
                extract_float_buffer(&inst_mat_val, &mut self.context).unwrap_or_default();

            let inst_col_val = node_obj
                .get(js_string!("instance_colors"), &mut self.context)
                .unwrap_or(JsValue::undefined());
            let instance_colors =
                extract_float_buffer(&inst_col_val, &mut self.context).unwrap_or_default();

            let interactivity_events: Vec<String> = node_obj
                .get(js_string!("interactivity_events_json"), &mut self.context)
                .ok()
                .and_then(|v| {
                    v.as_string().filter(|s| s.len() <= 4096).map(|s| s.to_std_string_escaped())
                })
                .and_then(|json_str| serde_json::from_str::<Vec<String>>(&json_str).ok())
                .unwrap_or_default();

            let interactivity = read_json_field(
                &node_obj,
                "interactivity_raw_json",
                MAX_XR_JSON_BYTES,
                &mut self.context,
            );

            let visible = node_obj
                .get(js_string!("visible"), &mut self.context)
                .ok()
                .and_then(|v| v.as_boolean())
                .unwrap_or(true);

            let shadow_cast = node_obj
                .get(js_string!("cast_shadow"), &mut self.context)
                .ok()
                .and_then(|v| v.as_boolean())
                .or_else(|| {
                    node_obj
                        .get(js_string!("shadow_cast"), &mut self.context)
                        .ok()
                        .and_then(|v| v.as_boolean())
                });
            let shadow_receive = node_obj
                .get(js_string!("receive_shadow"), &mut self.context)
                .ok()
                .and_then(|v| v.as_boolean())
                .or_else(|| {
                    node_obj
                        .get(js_string!("shadow_receive"), &mut self.context)
                        .ok()
                        .and_then(|v| v.as_boolean())
                });
            let shadow = if shadow_cast.is_some() || shadow_receive.is_some() {
                Some(crate::scene::NodeShadowConfig {
                    cast: shadow_cast.unwrap_or(false),
                    receive: shadow_receive.unwrap_or(true),
                })
            } else {
                None
            };

            nodes.push(SceneNode {
                name,
                parent,
                translation,
                rotation,
                scale,
                mesh,
                skin: None,
                xr_traits,
                xr_normalized,
                xr_scenecore,
                xr_hubs,
                instance_matrices,
                instance_colors,
                interactivity_events,
                interactivity,
                visible,
                shadow,
                asset: read_json_field(
                    &node_obj,
                    "asset_json",
                    MAX_XR_JSON_BYTES,
                    &mut self.context,
                ),
            });
        }
        Ok(nodes)
    }
}

/// Parses Boa JS parse/runtime errors into a structured `TL100` (syntax/runtime),
/// `TL105` (security/quota), `TL110` (unknown `THREE.*` symbol), or `TL111`
/// (unsupported browser/renderer-only API) [`Diagnostic`], adjusting line numbers
/// by `-1` for the `{\n` block wrapper in [`ThreeEngine::eval_isolated_script`].
pub fn classify_script_error(err_msg: &str, script: &str) -> Diagnostic {
    let max_line = script.lines().count().max(1) as u32;
    let (raw_line, column) = parse_boa_line_col(err_msg);
    let line = raw_line.map(|l| l.saturating_sub(1).clamp(1, max_line));

    for tag in ["[TL110]", "[TL111]"] {
        if let Some(pos) = err_msg.find(tag) {
            let code = &tag[1..6];
            let body = err_msg[pos + tag.len()..].trim();
            let hint = if code == "TL110" {
                "Verify the symbol name against Three.js r161 headless exports or Three-Live plugins."
            } else {
                "Remove browser/renderer-only Three.js APIs (TrackballControls, ShaderPass, OrbitControls event listeners, loaders, Web Audio, PMREMGenerator, render targets) and use declarative Three-Live scene/XR traits."
            };
            return Diagnostic {
                code: code.to_string(),
                severity: "error".to_string(),
                message: body.to_string(),
                node: None,
                line,
                column,
                hint: Some(hint.to_string()),
            };
        }
    }

    let lower = err_msg.to_ascii_lowercase();
    let is_quota = err_msg.contains("SECURITY_3D")
        || lower.contains("exceeded")
        || lower.contains("exceeds")
        || lower.contains("maximum allowed")
        || lower.contains("loop iteration limit")
        || lower.contains("recursion limit")
        || lower.contains("stack size limit")
        || lower.contains("sandbox string limit")
        || lower.contains("poisoned")
        || lower.contains("out of bounds");

    if is_quota {
        return Diagnostic {
            code: "TL105".to_string(),
            severity: "error".to_string(),
            message: err_msg.to_string(),
            node: None,
            line: None,
            column: None,
            hint: Some(
                "Reduce geometry segment counts, use THREE.InstancedMesh for repeated props, or for local CLI/MCP authoring pass --limits-profile web|studio (or --max-* flags)."
                    .to_string(),
            ),
        };
    }

    let hint = if err_msg.contains("EvalError") || err_msg.contains("Dynamic code evaluation") {
        "Avoid eval() and new Function(); write declarative Three.js scene construction directly."
    } else if err_msg.contains("ReferenceError") {
        "Use standard Three.js globals provided by the sandbox: THREE, scene, camera, window, document."
    } else {
        "Fix the JavaScript syntax or runtime error in your Three.js scene script."
    };

    Diagnostic {
        code: "TL100".to_string(),
        severity: "error".to_string(),
        message: err_msg.to_string(),
        node: None,
        line,
        column,
        hint: Some(hint.to_string()),
    }
}

fn parse_boa_line_col(msg: &str) -> (Option<u32>, Option<u32>) {
    // Pattern 1: "at line <L>, col <C>" or "at line <L>, column <C>"
    let lower = msg.to_ascii_lowercase();
    if let Some(pos) = lower.find("line ") {
        let rest = &lower[pos + 5..];
        let line_digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
        if let Ok(line) = line_digits.parse::<u32>() {
            let after_line = &rest[line_digits.len()..];
            let col = after_line
                .find("col")
                .map(|cpos| {
                    let after_col = &after_line[cpos..];
                    let digits: String = after_col
                        .chars()
                        .skip_while(|c| !c.is_ascii_digit())
                        .take_while(|c| c.is_ascii_digit())
                        .collect();
                    digits.parse::<u32>().ok()
                })
                .flatten();
            return (Some(line), col);
        }
    }
    // Pattern 2: ":<L>:<C>" at the end or inside parentheses
    let bytes = msg.as_bytes();
    for i in 0..bytes.len() {
        if bytes[i] == b':' || bytes[i] == b'(' {
            let s1 = &msg[i + 1..];
            let d1: String = s1.chars().take_while(|c| c.is_ascii_digit()).collect();
            if !d1.is_empty() && s1[d1.len()..].starts_with(':') {
                let s2 = &s1[d1.len() + 1..];
                let d2: String = s2.chars().take_while(|c| c.is_ascii_digit()).collect();
                if !d2.is_empty() {
                    if let (Ok(l), Ok(c)) = (d1.parse::<u32>(), d2.parse::<u32>()) {
                        return (Some(l), Some(c));
                    }
                }
            }
        }
    }
    (None, None)
}

/// A non-negative integer index field; `-1`, `null` and absent mean "none".
enum IndexField {
    None,
    Some(usize),
    Invalid,
}

fn read_index(obj: &JsObject, key: &str, context: &mut Context) -> IndexField {
    let v = obj.get(JsString::from(key), context).unwrap_or(JsValue::undefined());
    if v.is_undefined() || v.is_null() {
        return IndexField::None;
    }
    match v.as_number() {
        Some(n) if n == -1.0 => IndexField::None,
        Some(n) if n >= 0.0 && n.fract() == 0.0 && n < usize::MAX as f64 => {
            IndexField::Some(n as usize)
        }
        _ => IndexField::Invalid,
    }
}

/// Replaces each non-finite component with the corresponding default.
pub(crate) fn finite_or<const N: usize>(v: [f32; N], default: [f32; N]) -> [f32; N] {
    let mut out = v;
    for i in 0..N {
        if !out[i].is_finite() {
            out[i] = default[i];
        }
    }
    out
}

/// Returns a finite unit quaternion: non-finite or zero-length input becomes the
/// identity, and a non-unit quaternion is normalized (glTF requires unit
/// rotations).
pub(crate) fn unit_quaternion(q: [f32; 4]) -> [f32; 4] {
    const IDENTITY: [f32; 4] = [0.0, 0.0, 0.0, 1.0];
    if !q.iter().all(|c| c.is_finite()) {
        return IDENTITY;
    }
    let len = q.iter().map(|c| (*c as f64) * (*c as f64)).sum::<f64>().sqrt();
    if !len.is_finite() || len < 1e-12 {
        return IDENTITY;
    }
    if (len - 1.0).abs() <= 1e-5 {
        return q;
    }
    [
        (q[0] as f64 / len) as f32,
        (q[1] as f64 / len) as f32,
        (q[2] as f64 / len) as f32,
        (q[3] as f64 / len) as f32,
    ]
}

/// Raw / canonical normalized / SceneCore / Hubs XR trait payloads.
type XrFields = (
    Option<serde_json::Value>,
    Option<serde_json::Value>,
    Option<serde_json::Value>,
    Option<serde_json::Value>,
);

/// Reads the four per-node XR trait JSON payloads, each bounded by
/// [`MAX_XR_JSON_BYTES`].
fn read_xr_fields(obj: &JsObject, context: &mut Context) -> XrFields {
    (
        read_json_field(obj, "xr_traits_json", MAX_XR_JSON_BYTES, context),
        read_json_field(obj, "xr_normalized_json", MAX_XR_JSON_BYTES, context),
        read_json_field(obj, "xr_scenecore_json", MAX_XR_JSON_BYTES, context),
        read_json_field(obj, "xr_hubs_json", MAX_XR_JSON_BYTES, context),
    )
}

/// Maximum size of a per-mesh canonical XR trait JSON payload.
pub(crate) const MAX_XR_JSON_BYTES: usize = 16 * 1024;
/// Maximum size of the compiled scene `KHR_interactivity` JSON payload.
pub(crate) const MAX_INTERACTIVITY_JSON_BYTES: usize = 256 * 1024;

/// Reads an optional JSON-string field from a JS object and parses it, ignoring
/// non-strings, oversized payloads, and malformed JSON.
fn read_json_field(
    obj: &JsObject,
    key: &str,
    max_bytes: usize,
    context: &mut Context,
) -> Option<serde_json::Value> {
    obj.get(JsString::from(key), context)
        .ok()
        .and_then(|v| {
            v.as_string().filter(|s| s.len() <= max_bytes).map(|s| s.to_std_string_escaped())
        })
        .and_then(|json_str| serde_json::from_str::<serde_json::Value>(&json_str).ok())
}

/// Extracts a geometry attribute float buffer capped at `active_limits().max_attribute_floats()`
/// (3 components per vertex for the widest attribute) rather than the generic heap ceiling, so a
/// rejected buffer never triggers a giant transient allocation before being thrown away.
pub(crate) fn extract_float_buffer(
    val: &JsValue,
    context: &mut Context,
) -> Result<Vec<f32>, String> {
    let max_attribute_floats = active_limits().max_attribute_floats();
    if let Some(obj) = val.as_object() {
        if let Ok(typed_arr) = JsTypedArray::from_object(obj.clone()) {
            let buf_val =
                typed_arr.buffer(context).map_err(|e| format!("Buffer access error: {}", e))?;
            if let Some(buf_obj) = buf_val.as_object() {
                if let Ok(arr_buf) = JsArrayBuffer::from_object(buf_obj.clone()) {
                    if let Some(data) = arr_buf.data() {
                        let offset = typed_arr.byte_offset(context).unwrap_or(0);
                        let len = typed_arr
                            .byte_length(context)
                            .unwrap_or(data.len().saturating_sub(offset));
                        let end = offset.saturating_add(len).min(data.len());
                        let start = offset.min(end);
                        let slice = &data[start..end];

                        // The element type has to be checked before reinterpreting the
                        // bytes. Reading a Float64Array as f32 doesn't fail, it just
                        // yields twice as many meaningless values — which then flows
                        // straight into the glTF accessor counts.
                        let kind = typed_arr.kind();
                        let floats: Vec<f32> = match kind {
                            Some(TypedArrayKind::Float32) => {
                                let count = slice.len() / 4;
                                if count > max_attribute_floats {
                                    return Err(format!(
                                        "Float32Array length ({}) exceeds SECURITY_3D_MAX_VERTICES * 3 ({})",
                                        count, max_attribute_floats
                                    ));
                                }
                                slice
                                    .as_chunks::<4>()
                                    .0
                                    .iter()
                                    .map(|c| f32::from_ne_bytes([c[0], c[1], c[2], c[3]]))
                                    .collect()
                            }
                            Some(TypedArrayKind::Float64) => {
                                let count = slice.len() / 8;
                                if count > max_attribute_floats {
                                    return Err(format!(
                                        "Float64Array length ({}) exceeds SECURITY_3D_MAX_VERTICES * 3 ({})",
                                        count, max_attribute_floats
                                    ));
                                }
                                slice
                                    .as_chunks::<8>()
                                    .0
                                    .iter()
                                    .map(|c| {
                                        f64::from_ne_bytes([
                                            c[0], c[1], c[2], c[3], c[4], c[5], c[6], c[7],
                                        ]) as f32
                                    })
                                    .collect()
                            }
                            other => {
                                return Err(format!(
                                    "Geometry attribute must be a Float32Array or Float64Array, got {:?}",
                                    other
                                ));
                            }
                        };
                        return Ok(floats);
                    }
                }
            }
        }
        if let Ok(js_arr) = JsArray::from_object(obj.clone()) {
            let len = js_arr.length(context).unwrap_or(0) as usize;
            if len > max_attribute_floats {
                return Err(format!(
                    "Float array length ({}) exceeds SECURITY_3D_MAX_VERTICES * 3 ({})",
                    len, max_attribute_floats
                ));
            }
            let mut floats = Vec::with_capacity(len);
            for i in 0..len {
                let v = js_arr.at(i as i64, context).unwrap_or(JsValue::undefined());
                floats.push(v.as_number().unwrap_or(0.0) as f32);
            }
            return Ok(floats);
        }
    }
    Ok(Vec::new())
}

fn extract_u32_buffer(
    val: &JsValue,
    default_count: usize,
    context: &mut Context,
) -> Result<Vec<u32>, String> {
    let lim = active_limits();
    let indices = if let Some(obj) = val.as_object() {
        if let Ok(typed_arr) = JsTypedArray::from_object(obj.clone()) {
            let buf_val =
                typed_arr.buffer(context).map_err(|e| format!("Buffer access error: {}", e))?;
            if let Some(buf_obj) = buf_val.as_object() {
                if let Ok(arr_buf) = JsArrayBuffer::from_object(buf_obj.clone()) {
                    if let Some(data) = arr_buf.data() {
                        let offset = typed_arr.byte_offset(context).unwrap_or(0);
                        let len = typed_arr
                            .byte_length(context)
                            .unwrap_or(data.len().saturating_sub(offset));
                        let end = offset.saturating_add(len).min(data.len());
                        let start = offset.min(end);
                        let slice = &data[start..end];
                        if slice.len() > lim.max_heap_bytes {
                            return Err(format!(
                                "Index TypedArray byte length ({}) exceeds SECURITY_3D_MAX_HEAP_BYTES ({})",
                                slice.len(),
                                lim.max_heap_bytes
                            ));
                        }
                        if typed_arr.kind() == Some(TypedArrayKind::Uint8) {
                            slice.iter().map(|&b| b as u32).collect()
                        } else if typed_arr.kind() == Some(TypedArrayKind::Uint16) {
                            slice
                                .as_chunks::<2>()
                                .0
                                .iter()
                                .map(|c| u16::from_ne_bytes([c[0], c[1]]) as u32)
                                .collect()
                        } else if typed_arr.kind() == Some(TypedArrayKind::Uint32) {
                            slice
                                .as_chunks::<4>()
                                .0
                                .iter()
                                .map(|c| u32::from_ne_bytes([c[0], c[1], c[2], c[3]]))
                                .collect()
                        } else {
                            Vec::new()
                        }
                    } else {
                        Vec::new()
                    }
                } else {
                    Vec::new()
                }
            } else {
                Vec::new()
            }
        } else if let Ok(js_arr) = JsArray::from_object(obj.clone()) {
            let len = js_arr.length(context).unwrap_or(0) as usize;
            if len > lim.max_indices {
                return Err(format!(
                    "Index array length ({}) exceeds SECURITY_3D_MAX_INDICES ({})",
                    len, lim.max_indices
                ));
            }
            let mut arr_indices = Vec::with_capacity(len);
            for i in 0..len {
                let v = js_arr.at(i as i64, context).unwrap_or(JsValue::undefined());
                arr_indices.push(v.as_number().unwrap_or(0.0) as u32);
            }
            arr_indices
        } else {
            (0..default_count as u32).collect()
        }
    } else {
        (0..default_count as u32).collect()
    };

    if indices.len() > lim.max_indices {
        return Err(format!(
            "Index buffer count ({}) exceeds SECURITY_3D_MAX_INDICES ({})",
            indices.len(),
            lim.max_indices
        ));
    }

    if default_count > 0 {
        let max_idx = default_count as u32;
        for &idx in &indices {
            if idx >= max_idx {
                return Err(format!(
                    "Vertex index out of bounds: index {} >= vertex_count {}",
                    idx, max_idx
                ));
            }
        }
    } else if !indices.is_empty() {
        return Err("Non-empty index buffer on mesh with 0 vertices".to_string());
    }

    Ok(indices)
}

fn extract_raw_u32_slice(val: &JsValue, context: &mut Context) -> Result<Vec<u32>, String> {
    let Some(obj) = val.as_object() else {
        return Ok(Vec::new());
    };
    if let Ok(typed_arr) = JsTypedArray::from_object(obj.clone()) {
        let buf_val =
            typed_arr.buffer(context).map_err(|e| format!("Buffer access error: {}", e))?;
        let Some(buf_obj) = buf_val.as_object() else {
            return Ok(Vec::new());
        };
        let Ok(arr_buf) = JsArrayBuffer::from_object(buf_obj.clone()) else {
            return Ok(Vec::new());
        };
        let Some(data) = arr_buf.data() else {
            return Ok(Vec::new());
        };
        let offset = typed_arr.byte_offset(context).unwrap_or(0);
        let len = typed_arr.byte_length(context).unwrap_or(data.len().saturating_sub(offset));
        let end = offset.saturating_add(len).min(data.len());
        let start = offset.min(end);
        let slice = &data[start..end];
        let max_heap = active_limits().max_heap_bytes;
        if slice.len() > max_heap {
            return Err(format!(
                "Group TypedArray byte length ({}) exceeds SECURITY_3D_MAX_HEAP_BYTES ({})",
                slice.len(),
                max_heap
            ));
        }
        if typed_arr.kind() == Some(TypedArrayKind::Uint32) {
            return Ok(slice
                .as_chunks::<4>()
                .0
                .iter()
                .map(|c| u32::from_ne_bytes([c[0], c[1], c[2], c[3]]))
                .collect());
        }
    }
    Ok(Vec::new())
}

fn extract_f32_3(val: &JsValue, default: [f32; 3], context: &mut Context) -> [f32; 3] {
    if let Some(obj) = val.as_object() {
        if let Ok(arr) = JsArray::from_object(obj.clone()) {
            let x = arr.at(0, context).ok().and_then(|v| v.as_number()).unwrap_or(default[0] as f64)
                as f32;
            let y = arr.at(1, context).ok().and_then(|v| v.as_number()).unwrap_or(default[1] as f64)
                as f32;
            let z = arr.at(2, context).ok().and_then(|v| v.as_number()).unwrap_or(default[2] as f64)
                as f32;
            return [x, y, z];
        }
    }
    default
}

fn extract_f32_4(val: &JsValue, default: [f32; 4], context: &mut Context) -> [f32; 4] {
    if let Some(obj) = val.as_object() {
        if let Ok(arr) = JsArray::from_object(obj.clone()) {
            let x = arr.at(0, context).ok().and_then(|v| v.as_number()).unwrap_or(default[0] as f64)
                as f32;
            let y = arr.at(1, context).ok().and_then(|v| v.as_number()).unwrap_or(default[1] as f64)
                as f32;
            let z = arr.at(2, context).ok().and_then(|v| v.as_number()).unwrap_or(default[2] as f64)
                as f32;
            let w = arr.at(3, context).ok().and_then(|v| v.as_number()).unwrap_or(default[3] as f64)
                as f32;
            return [x, y, z, w];
        }
    }
    default
}

#[cfg(test)]
mod vm_tuning_tests {
    use super::*;

    #[test]
    fn test_jsvalue_layout_matches_target_and_feature() {
        #[cfg(not(any(target_os = "android", feature = "jsvalue-enum")))]
        assert_eq!(
            std::mem::size_of::<JsValue>(),
            8,
            "non-Android builds should use 8-byte NaN-boxed JsValue unless `jsvalue-enum` is enabled"
        );
        #[cfg(all(
            target_pointer_width = "64",
            any(target_os = "android", feature = "jsvalue-enum")
        ))]
        assert_eq!(
            std::mem::size_of::<JsValue>(),
            16,
            "Android and `jsvalue-enum` builds must retain 16-byte enum JsValue for >48-bit pointers"
        );
    }

    #[test]
    fn test_target_boa_gc_threshold_scales_with_profile() {
        assert_eq!(target_boa_gc_threshold(1024 * 1024), 512 * 1024);
        assert_eq!(
            target_boa_gc_threshold(CompilerLimits::strict().max_heap_bytes),
            8 * 1024 * 1024
        );
        #[cfg(not(target_arch = "wasm32"))]
        {
            assert_eq!(
                target_boa_gc_threshold(CompilerLimits::web().max_heap_bytes),
                32 * 1024 * 1024
            );
            assert_eq!(
                target_boa_gc_threshold(CompilerLimits::studio().max_heap_bytes),
                64 * 1024 * 1024
            );
        }
        #[cfg(target_arch = "wasm32")]
        {
            assert_eq!(
                target_boa_gc_threshold(CompilerLimits::web().max_heap_bytes),
                8 * 1024 * 1024
            );
            assert_eq!(
                target_boa_gc_threshold(CompilerLimits::studio().max_heap_bytes),
                8 * 1024 * 1024
            );
        }
    }

    #[test]
    fn test_prime_boa_gc_threshold_is_idempotent_and_safe_on_upgrade() {
        let strict_bytes = CompilerLimits::strict().max_heap_bytes;
        let web_bytes = CompilerLimits::web().max_heap_bytes;
        prime_boa_gc_threshold(strict_bytes);
        let after_first = BOA_GC_PRIMED_THRESHOLD.with(|c| c.get());
        assert!(after_first >= target_boa_gc_threshold(strict_bytes));
        prime_boa_gc_threshold(strict_bytes);
        assert_eq!(BOA_GC_PRIMED_THRESHOLD.with(|c| c.get()), after_first);

        let mut engine = ThreeEngine::new_core().expect("new_core after GC priming");
        let glb = with_limits(CompilerLimits::web(), || {
            engine.compile_glb(
                "scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()));",
            )
        })
        .expect("compile succeeds after live strict->web threshold upgrade");
        assert!(glb.starts_with(b"glTF"));
        assert!(BOA_GC_PRIMED_THRESHOLD.with(|c| c.get()) >= target_boa_gc_threshold(web_bytes));
        assert_eq!(SECURITY_3D_INTERRUPT_CHECK_OPCODES, 100_000);
    }

    #[test]
    fn test_eval_with_deadline_rejects_exhausted_clock_without_poisoning() {
        let mut engine = ThreeEngine::new_core().expect("new_core");
        let exhausted = Stopwatch::started_ms_ago(100.0);
        let err = engine
            .eval_with_deadline(
                "globalThis.__should_not_run__ = 1; 42",
                &exhausted,
                100,
                "SECURITY_3D_EXECUTION_CEILING_MS",
                "test",
            )
            .unwrap_err();
        assert!(err.contains("SECURITY_3D_EXECUTION_CEILING_MS"), "unexpected: {err}");
        assert!(!engine.poisoned, "upfront deadline rejection must not poison the VM");
        let fresh = Stopwatch::start();
        let ran = engine
            .eval_with_deadline("typeof globalThis.__should_not_run__", &fresh, 1_000, "C", "test")
            .expect("engine remains usable")
            .as_string()
            .unwrap()
            .to_std_string_escaped();
        assert_eq!(ran, "undefined");
    }

    #[test]
    fn test_merge_tl116_diagnostics_dedupes_and_filters() {
        let mut g = SceneGraph {
            diagnostics: vec![Diagnostic {
                code: "TL100".to_string(),
                severity: "warning".to_string(),
                message: "existing".to_string(),
                ..Default::default()
            }],
            interactivity: Some(serde_json::json!({"keep": 1})),
            ..Default::default()
        };
        let payload = serde_json::json!([
            {"code": "TL115", "message": "ignore non-tl116"},
            {"code": "TL116", "message": "bad cb", "nodeName": "Btn", "hint": "use decl"},
            {"code": "TL116", "message": "bad cb", "nodeName": "Btn", "hint": "dup"},
            {"code": "TL116", "message": "anon", "nodeName": ""}
        ])
        .to_string();
        merge_tl116_diagnostics(&mut g, &payload);
        assert_eq!(g.diagnostics.len(), 3);
        assert_eq!(g.diagnostics[1].code, "TL116");
        assert_eq!(g.diagnostics[1].node.as_deref(), Some("Btn"));
        assert_eq!(g.diagnostics[1].hint.as_deref(), Some("use decl"));
        assert_eq!(g.diagnostics[2].node, None);
        assert_eq!(g.diagnostics[2].hint.as_deref(), Some(""));
        assert_eq!(g.interactivity, Some(serde_json::json!({"keep": 1})));
    }

    #[test]
    fn test_extract_trace_skipped_only_for_function_handlers() {
        let mut engine = ThreeEngine::new_core().expect("new_core");
        let clock = Stopwatch::start();
        engine
            .eval_isolated_script(
                "const m = new THREE.Mesh(new THREE.BoxGeometry(1,1,1), new THREE.MeshStandardMaterial());\n\
                 m.name = 'Btn';\n\
                 m.userData.interactivity = { onSelect: { action: 'toggleVisibility' } };\n\
                 scene.add(m);",
                &clock,
            )
            .expect("declarative script");
        let (_, skipped) = engine.extract_scene_raw_with(&clock, false).expect("extract");
        assert!(!skipped, "declarative-only interactivity must not set trace_skipped");
        let _ = engine.reset_scene();

        let clock = Stopwatch::start();
        engine
            .eval_isolated_script(
                "const m = new THREE.Mesh(new THREE.BoxGeometry(1,1,1), new THREE.MeshStandardMaterial());\n\
                 m.name = 'Btn';\n\
                 m.userData.interactivity = { onSelect: () => { m.visible = !m.visible; } };\n\
                 scene.add(m);",
                &clock,
            )
            .expect("callback script");
        let (_, skipped) = engine.extract_scene_raw_with(&clock, false).expect("extract");
        assert!(skipped, "function callback interactivity must set trace_skipped");
        let _ = engine.reset_scene();
    }
}

#[cfg(test)]
mod lazy_kits_tests {
    use super::*;

    struct LazyGuard;
    impl Drop for LazyGuard {
        fn drop(&mut self) {
            clear_compiler_extensions();
            set_default_kits_enabled(true);
            TEST_LAZY_KIT_LOADS.with(|log| log.borrow_mut().clear());
        }
    }

    fn take_loads() -> Vec<&'static str> {
        TEST_LAZY_KIT_LOADS.with(|log| std::mem::take(&mut *log.borrow_mut()))
    }

    #[test]
    fn test_lazy_domain_kits_load_on_demand_cache_and_freeze() {
        let _guard = LazyGuard;
        clear_compiler_extensions();
        set_default_kits_enabled(true);
        if EMBEDDED_LAZY_KITS.is_empty() {
            return;
        }
        take_loads();

        // 1. Cold realm initialization loads zero Layer 4 kits.
        let mut engine = ThreeEngine::new().expect("ThreeEngine::new");
        assert!(
            take_loads().is_empty(),
            "ThreeEngine::new() must not eagerly evaluate any Layer 4 domain kit"
        );

        // 2. Kit-free scenes, `'Kit' in THREE` checks, and TL110 errors load zero kits;
        //    bootstrap registrar global must be deleted and locked off globalThis.
        let core_glb = engine
            .compile_glb(
                r#"
                if (!('Mechanical' in THREE) || !('Frames' in THREE) || !('Furniture' in THREE)) {
                    throw new Error('lazy kit missing from `in THREE`');
                }
                const regDesc = Object.getOwnPropertyDescriptor(globalThis, '__three_live_register_lazy_kit__');
                if (!regDesc || regDesc.value !== undefined || regDesc.writable || regDesc.configurable) {
                    throw new Error('__three_live_register_lazy_kit__ must be locked undefined');
                }
                scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()));
                "#,
            )
            .expect("kit-free compile succeeds");
        assert!(core_glb.starts_with(b"glTF"));
        assert!(
            take_loads().is_empty(),
            "kit-free scene and `in THREE` must not trigger kit loads"
        );

        let unknown_err = engine.compile_glb("void THREE.NonExistentKitSymbolXyz;");
        assert!(unknown_err.is_err());
        assert!(take_loads().is_empty(), "TL110 suggestion scan must not trigger lazy kit loads");

        // 3. First read of THREE.Mechanical evaluates ONLY Mechanical, caches it, and freezes it.
        let mech_glb = engine
            .compile_glb(
                r#"
                const g = new THREE.Mechanical.SpurGearGeometry({teeth: 12, module: 0.04, thickness: 0.05});
                if (!Object.isFrozen(THREE.Mechanical)) throw new Error('Mechanical not frozen');
                if (!Object.isFrozen(THREE.Mechanical.SpurGearGeometry)) throw new Error('SpurGearGeometry not frozen');
                if (Object.isExtensible(THREE.Mechanical.SpurGearGeometry.prototype)) throw new Error('prototype extensible');
                (function() {
                    'use strict';
                    let threw = false;
                    try { THREE.Mechanical.injected = 1; } catch (_) { threw = true; }
                    if (!threw) throw new Error('expected strict-mode write to fail');
                })();
                scene.add(new THREE.Mesh(g, new THREE.MeshStandardMaterial()));
                "#,
            )
            .expect("Mechanical lazy load compile");
        assert!(mech_glb.starts_with(b"glTF"));
        assert_eq!(take_loads(), vec!["Mechanical"]);

        // 4. Subsequent accesses hit the cached namespace with zero additional Rust loads.
        engine
            .compile_glb(
                "scene.add(new THREE.Mesh(new THREE.Mechanical.BoltGeometry(), new THREE.MeshStandardMaterial()));",
            )
            .expect("cached Mechanical compile");
        assert!(take_loads().is_empty(), "second Mechanical access must use cached namespace");

        // 5. All remaining 7 lazy namespaces load cleanly post-hardening and are frozen.
        let all_ok = engine.compile_glb(
            r#"
            const expected = ['Frames', 'Architecture', 'Industrial', 'Science', 'Interior', 'Landscape', 'Furniture'];
            for (const name of expected) {
                const ns = THREE[name];
                if (!ns || typeof ns !== 'object') throw new Error('missing ' + name);
                if (!Object.isFrozen(ns)) throw new Error('unfrozen ' + name);
            }
            if (typeof THREE.Frames.attach !== 'function') throw new Error('Frames.attach missing');
            scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()));
            "#,
        );
        assert!(all_ok.is_ok(), "all lazy kits should load and freeze: {:?}", all_ok.err());
        let mut loaded = take_loads();
        loaded.sort();
        assert_eq!(
            loaded,
            vec![
                "Architecture",
                "Frames",
                "Furniture",
                "Industrial",
                "Interior",
                "Landscape",
                "Science"
            ]
        );

        // 6. new_core() and set_default_kits_enabled(false) expose zero lazy kits.
        let mut core = ThreeEngine::new_core().expect("new_core");
        core.compile_glb(
            "if ('Mechanical' in THREE || 'Frames' in THREE) throw new Error('core must not expose lazy kits');",
        )
        .expect("core has no lazy kits");
        assert!(take_loads().is_empty());

        // 7. Cross-kit lookup: Furniture accessing reg.authorNamespace.Interior loads Interior lazily.
        let mut cross = ThreeEngine::new().expect("fresh engine for cross-kit lookup");
        take_loads();
        let cross_glb = cross
            .compile_glb(
                r#"
                const sofa = new THREE.Furniture.SofaGeometry({ width: 1.8 });
                const grp = new THREE.Group();
                grp.add(new THREE.Mesh(sofa, THREE.Furniture.materials ? undefined : new THREE.MeshStandardMaterial()));
                if (THREE.Furniture.resolveFinish) {
                    THREE.Furniture.resolveFinish('white_oak');
                }
                scene.add(grp);
                "#,
            )
            .expect("Furniture lazy load works in fresh realm");
        assert!(cross_glb.starts_with(b"glTF"));
        let cross_loaded = take_loads();
        assert!(cross_loaded.contains(&"Furniture"), "expected Furniture load: {:?}", cross_loaded);
        assert!(
            !cross_loaded.contains(&"Science"),
            "must not load unrelated Science: {:?}",
            cross_loaded
        );
        assert!(
            !cross_loaded.contains(&"Mechanical"),
            "must not load unrelated Mechanical: {:?}",
            cross_loaded
        );
    }
}

#[cfg(test)]
mod extension_registry_tests {
    use super::*;

    struct ExtGuard;
    impl Drop for ExtGuard {
        fn drop(&mut self) {
            clear_compiler_extensions();
            set_default_kits_enabled(true);
        }
    }

    const CUSTOM_KIT_JS: &str = r#"
        ThreeEngine.registerExtension(function(T, reg) {
            class PegGeometry extends T.BoxGeometry {
                constructor(w) { super(w || 0.2, 0.5, 0.2); }
            }
            if (!reg.authorNamespace) reg.authorNamespace = {};
            reg.authorNamespace.CustomRustKit = { PegGeometry, meta: { rev: 1 } };
        }, 'custom-rust-kit');
    "#;

    #[test]
    fn test_pluggable_compiler_extensions_core_custom_and_registry() {
        let _guard = ExtGuard;
        clear_compiler_extensions();
        set_default_kits_enabled(true);

        // 1. Pure Layer 3 engine has no Layer 4 domain kits installed, while core + CSG still work.
        let mut core = ThreeEngine::new_core().expect("new_core");
        let core_glb = core
            .compile_glb(
                "scene.add(new THREE.Mesh(new THREE.BoxGeometry(1,1,1), new THREE.MeshStandardMaterial()));",
            )
            .expect("core compiles box");
        assert!(core_glb.starts_with(b"glTF"));
        let mech_err = core.compile_glb(
            "scene.add(new THREE.Mesh(new THREE.Mechanical.SpurGearGeometry({teeth:12,module:0.04,thickness:0.05}), new THREE.MeshStandardMaterial()));",
        );
        assert!(mech_err.is_err(), "new_core() must not load THREE.Mechanical");

        // 2. Explicit with_extensions loads custom kit before hardening & freezes its namespace.
        let mut custom =
            ThreeEngine::with_extensions(&[("custom-rust-kit", CUSTOM_KIT_JS)]).expect("custom");
        let custom_glb = custom
            .compile_glb(
                "scene.add(new THREE.Mesh(new THREE.CustomRustKit.PegGeometry(0.3), new THREE.MeshStandardMaterial()));",
            )
            .expect("custom kit compiles GLB");
        assert!(custom_glb.starts_with(b"glTF"));
        let mutate_err = custom.compile_glb(
            "THREE.CustomRustKit.meta.rev = 99; if (THREE.CustomRustKit.meta.rev !== 1) throw new Error('mutated'); 'use strict'; (function(){ 'use strict'; THREE.CustomRustKit.meta.rev = 99; })();",
        );
        assert!(mutate_err.is_err(), "custom kit nested namespace must be frozen");
        let still_frozen = custom.compile_glb(
            "if (!Object.isFrozen(THREE.CustomRustKit) || !Object.isFrozen(THREE.CustomRustKit.meta) || THREE.CustomRustKit.meta.rev !== 1) throw new Error('not frozen');",
        );
        assert!(still_frozen.is_ok(), "custom kit nested namespace remains frozen at rev=1");
        let post_harden_err =
            custom.compile_glb("ThreeEngine.registerExtension(() => {}, 'evil');");
        assert!(post_harden_err.is_err(), "user script must not invoke registerExtension");

        // 3. Global registry validation (empty, NUL, too-long name, blank script, replace-in-place).
        assert!(register_compiler_extension("   ", "1;").is_err());
        assert!(register_compiler_extension("bad\0name", "1;").is_err());
        assert!(register_compiler_extension("x".repeat(129), "1;").is_err());
        assert!(register_compiler_extension("ok", "   ").is_err());
        assert!(register_compiler_extension("ok", "var a = '\0';").is_err());
        assert!(register_compiler_extension("custom-rust-kit", "/* v1 */").is_ok());
        assert!(register_compiler_extension(" custom-rust-kit ", CUSTOM_KIT_JS).is_ok());
        assert_eq!(registered_compiler_extensions().len(), 1);
        assert_eq!(registered_compiler_extensions()[0].name, "custom-rust-kit");

        // 4. Toggling default kits off invalidates warm TLS engine & keeps custom extension live.
        set_default_kits_enabled(false);
        assert!(!default_kits_enabled());
        assert!(crate::transcode_three_to_glb(
            "scene.add(new THREE.Mesh(new THREE.Mechanical.SpurGearGeometry({teeth:12,module:0.04,thickness:0.05}), new THREE.MeshStandardMaterial()));"
        )
        .is_err());
        let glb2 = crate::transcode_three_to_glb(
            "scene.add(new THREE.Mesh(new THREE.CustomRustKit.PegGeometry(0.25), new THREE.MeshStandardMaterial()));",
        )
        .expect("transcode uses registered custom extension");
        assert!(glb2.starts_with(b"glTF"));

        // 5. Unregistering removes custom extension & re-enabling default kits restores Layer 4.
        assert!(unregister_compiler_extension("custom-rust-kit"));
        assert!(!unregister_compiler_extension("custom-rust-kit"));
        assert!(crate::transcode_three_to_glb(
            "scene.add(new THREE.Mesh(new THREE.CustomRustKit.PegGeometry(0.25), new THREE.MeshStandardMaterial()));"
        )
        .is_err());
        set_default_kits_enabled(true);
        if !EMBEDDED_STANDARD_KITS_JS.is_empty() {
            let mech_glb = crate::transcode_three_to_glb(
                "scene.add(new THREE.Mesh(new THREE.Mechanical.SpurGearGeometry({teeth:12,module:0.04,thickness:0.05}), new THREE.MeshStandardMaterial()));",
            )
            .expect("re-enabling default kits restores THREE.Mechanical");
            assert!(mech_glb.starts_with(b"glTF"));
        }
    }

    #[test]
    fn rust_delimiter_balance_and_animate_extract_match_js_contract() {
        assert_eq!(check_js_delimiters_balanced("const x = (1 + 2) / 3;"), JsBalance::Balanced);
        assert_eq!(
            check_js_delimiters_balanced(
                "const s = '}'; const r = /a\\/[}\\]]/g; /* } */ // }\nconst t = `x${{a:1}}y`;"
            ),
            JsBalance::Balanced
        );
        assert_eq!(check_js_delimiters_balanced("if (x) /}/.test(s);"), JsBalance::Balanced);
        assert_eq!(
            check_js_delimiters_balanced("const a = obj.return / 2; const b = x++ / 4;"),
            JsBalance::Balanced
        );
        assert_eq!(
            check_js_delimiters_balanced("}}); globalThis.pwned = 1; (() => {{"),
            JsBalance::Unbalanced
        );
        assert_eq!(
            check_js_delimiters_balanced("})(); globalThis.pwned = 1; (function(){"),
            JsBalance::Unbalanced
        );
        assert_eq!(check_js_delimiters_balanced("const x = 1; }"), JsBalance::Unbalanced);
        assert_eq!(check_js_delimiters_balanced("function f() {"), JsBalance::Unbalanced);
        assert_eq!(check_js_delimiters_balanced("{a: 1} / 2"), JsBalance::Ambiguous);

        // extract_animate_source_rust parity with animate-to-interactivity.ts
        assert_eq!(extract_animate_source_rust("const x = 1;"), None);
        assert_eq!(
            extract_animate_source_rust(
                "// function animate(dt) {}\n/* const animate = (dt) => {} */\nconst s = \"function animate(dt){}\";\nconst t = `let animate = () => {}`;"
            ),
            None
        );
        assert_eq!(
            extract_animate_source_rust(
                "const a = 1; function animate(dt) { const o = { k: '}' }; wheel.rotation.y += dt; }"
            )
            .as_deref(),
            Some("function animate(dt) { const o = { k: '}' }; wheel.rotation.y += dt; }")
        );
        assert_eq!(
            extract_animate_source_rust(
                "const animate = (t, dt) => { wheel.position.y = Math.sin(t); };"
            )
            .as_deref(),
            Some("(t, dt) => { wheel.position.y = Math.sin(t); }")
        );
        assert_eq!(
            extract_animate_source_rust("const animate = dt => wheel.rotation.y += dt;").as_deref(),
            Some("dt => wheel.rotation.y += dt")
        );
        assert_eq!(
            extract_animate_source_rust("function animate(dt) {} animate = () => {};"),
            None
        );
        assert_eq!(
            extract_animate_source_rust("function animate(dt) {} globalThis.animate = () => {};"),
            None
        );
        assert_eq!(
            extract_animate_source_rust("function animate(dt) {} window.animate = () => {};"),
            None
        );
        assert_eq!(
            extract_animate_source_rust("function animate(dt) {} function animate(t) {}"),
            None
        );
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum JsBalance {
    Balanced,
    Ambiguous,
    Unbalanced,
}

#[inline]
fn is_js_ident_start(b: u8) -> bool {
    b.is_ascii_alphabetic() || b == b'_' || b == b'$' || b >= 0x80
}

#[inline]
fn is_js_ident_char(b: u8) -> bool {
    is_js_ident_start(b) || b.is_ascii_digit()
}

#[inline]
fn is_utf8_line_sep(bytes: &[u8], i: usize) -> bool {
    i + 2 < bytes.len()
        && bytes[i] == 0xE2
        && bytes[i + 1] == 0x80
        && (bytes[i + 2] == 0xA8 || bytes[i + 2] == 0xA9)
}

#[inline]
fn advance_escape(bytes: &[u8], mut i: usize) -> usize {
    // Skip `\` plus the next character (handling CRLF and multi-byte UTF-8).
    i += 1;
    if i >= bytes.len() {
        return i;
    }
    if bytes[i] == b'\r' && i + 1 < bytes.len() && bytes[i + 1] == b'\n' {
        return i + 2;
    }
    i += 1;
    while i < bytes.len() && (bytes[i] & 0xC0) == 0x80 {
        i += 1;
    }
    i
}

/// Fast, conservative single-pass JS delimiter balance check on UTF-8 bytes.
///
/// Returning `JsBalance::Balanced` proves the script cannot break out of a `(function(){\n...\n})()`
/// wrapper (zero unmatched `}` / `)` / `]` outside comments, strings, templates, and regexes).
/// Any delimiter mismatch, unterminated literal, or `/` immediately following `}` returns
/// `Unbalanced` / `Ambiguous`, deferring to Boa's authoritative `Parser::parse_script`.
fn check_js_delimiters_balanced(src: &str) -> JsBalance {
    #[derive(Clone, Copy, PartialEq, Eq)]
    enum Delim {
        Brace,
        Bracket,
        Paren { allows_regex_after: bool },
        Template,
    }

    let b = src.as_bytes();
    let n = b.len();
    let mut stack: Vec<Delim> = Vec::with_capacity(32);
    let mut i = 0usize;
    let mut prev_allows_regex = true;
    let mut prev_was_ctrl_kw = false;
    let mut prev_was_dot = false;
    let mut prev_was_rbrace = false;

    let scan_template_chunk = |mut p: usize, st: &mut Vec<Delim>| -> Option<usize> {
        while p < n {
            let c = b[p];
            if c == b'\\' {
                p = advance_escape(b, p);
                continue;
            }
            if c == b'`' {
                return Some(p + 1);
            }
            if c == b'$' && p + 1 < n && b[p + 1] == b'{' {
                st.push(Delim::Template);
                return Some(p + 2);
            }
            p += 1;
        }
        None
    };

    while i < n {
        let ch = b[i];
        if ch.is_ascii_whitespace() {
            i += 1;
            continue;
        }
        if is_utf8_line_sep(b, i) {
            i += 3;
            continue;
        }
        if ch == b'/' {
            if i + 1 < n && b[i + 1] == b'/' {
                i += 2;
                while i < n && b[i] != b'\n' && b[i] != b'\r' && !is_utf8_line_sep(b, i) {
                    i += 1;
                }
                continue;
            }
            if i + 1 < n && b[i + 1] == b'*' {
                i += 2;
                let mut closed = false;
                while i + 1 < n {
                    if b[i] == b'*' && b[i + 1] == b'/' {
                        i += 2;
                        closed = true;
                        break;
                    }
                    i += 1;
                }
                if !closed {
                    return JsBalance::Unbalanced;
                }
                continue;
            }
            if prev_was_rbrace {
                return JsBalance::Ambiguous;
            }
            if prev_allows_regex {
                // Scan RegExp literal `/pattern/flags`.
                i += 1;
                let mut in_class = false;
                let mut closed = false;
                while i < n {
                    let c = b[i];
                    if c == b'\\' {
                        if i + 1 >= n || b[i + 1] == b'\n' || b[i + 1] == b'\r' {
                            return JsBalance::Unbalanced;
                        }
                        i = advance_escape(b, i);
                        continue;
                    }
                    if c == b'\n' || c == b'\r' || is_utf8_line_sep(b, i) {
                        return JsBalance::Unbalanced;
                    }
                    if c == b'[' {
                        in_class = true;
                    } else if c == b']' {
                        in_class = false;
                    } else if c == b'/' && !in_class {
                        i += 1;
                        while i < n && is_js_ident_char(b[i]) {
                            i += 1;
                        }
                        closed = true;
                        break;
                    }
                    i += 1;
                }
                if !closed {
                    return JsBalance::Unbalanced;
                }
                prev_allows_regex = false;
                prev_was_ctrl_kw = false;
                prev_was_dot = false;
                prev_was_rbrace = false;
                continue;
            }
            // Division operator `/` or `/=`.
            i += if i + 1 < n && b[i + 1] == b'=' { 2 } else { 1 };
            prev_allows_regex = true;
            prev_was_ctrl_kw = false;
            prev_was_dot = false;
            prev_was_rbrace = false;
            continue;
        }
        if ch == b'\'' || ch == b'"' {
            let q = ch;
            i += 1;
            let mut closed = false;
            while i < n {
                let c = b[i];
                if c == b'\\' {
                    i = advance_escape(b, i);
                    continue;
                }
                if c == b'\n' || c == b'\r' {
                    return JsBalance::Unbalanced;
                }
                i += 1;
                if c == q {
                    closed = true;
                    break;
                }
            }
            if !closed {
                return JsBalance::Unbalanced;
            }
            prev_allows_regex = false;
            prev_was_ctrl_kw = false;
            prev_was_dot = false;
            prev_was_rbrace = false;
            continue;
        }
        if ch == b'`' {
            let prev_len = stack.len();
            let Some(next_i) = scan_template_chunk(i + 1, &mut stack) else {
                return JsBalance::Unbalanced;
            };
            i = next_i;
            prev_allows_regex = stack.len() > prev_len; // inside `${ ... }`
            prev_was_ctrl_kw = false;
            prev_was_dot = false;
            prev_was_rbrace = false;
            continue;
        }
        if ch == b'{' {
            stack.push(Delim::Brace);
            i += 1;
            prev_allows_regex = true;
            prev_was_ctrl_kw = false;
            prev_was_dot = false;
            prev_was_rbrace = false;
            continue;
        }
        if ch == b'}' {
            match stack.pop() {
                Some(Delim::Template) => {
                    let prev_len = stack.len();
                    let Some(next_i) = scan_template_chunk(i + 1, &mut stack) else {
                        return JsBalance::Unbalanced;
                    };
                    i = next_i;
                    prev_allows_regex = stack.len() > prev_len;
                    prev_was_ctrl_kw = false;
                    prev_was_dot = false;
                    prev_was_rbrace = false;
                }
                Some(Delim::Brace) => {
                    i += 1;
                    prev_allows_regex = true;
                    prev_was_ctrl_kw = false;
                    prev_was_dot = false;
                    prev_was_rbrace = true;
                }
                _ => return JsBalance::Unbalanced,
            }
            continue;
        }
        if ch == b'(' {
            stack.push(Delim::Paren { allows_regex_after: prev_was_ctrl_kw });
            i += 1;
            prev_allows_regex = true;
            prev_was_ctrl_kw = false;
            prev_was_dot = false;
            prev_was_rbrace = false;
            continue;
        }
        if ch == b')' {
            match stack.pop() {
                Some(Delim::Paren { allows_regex_after }) => {
                    i += 1;
                    prev_allows_regex = allows_regex_after;
                    prev_was_ctrl_kw = false;
                    prev_was_dot = false;
                    prev_was_rbrace = false;
                }
                _ => return JsBalance::Unbalanced,
            }
            continue;
        }
        if ch == b'[' {
            stack.push(Delim::Bracket);
            i += 1;
            prev_allows_regex = true;
            prev_was_ctrl_kw = false;
            prev_was_dot = false;
            prev_was_rbrace = false;
            continue;
        }
        if ch == b']' {
            if stack.pop() != Some(Delim::Bracket) {
                return JsBalance::Unbalanced;
            }
            i += 1;
            prev_allows_regex = false;
            prev_was_ctrl_kw = false;
            prev_was_dot = false;
            prev_was_rbrace = false;
            continue;
        }
        if is_js_ident_start(ch) {
            let start = i;
            i += 1;
            while i < n && is_js_ident_char(b[i]) {
                i += 1;
            }
            let word = &b[start..i];
            if prev_was_dot {
                prev_allows_regex = false;
                prev_was_ctrl_kw = false;
            } else {
                prev_was_ctrl_kw = matches!(word, b"if" | b"while" | b"for" | b"with");
                prev_allows_regex = matches!(
                    word,
                    b"return"
                        | b"case"
                        | b"throw"
                        | b"in"
                        | b"instanceof"
                        | b"typeof"
                        | b"void"
                        | b"delete"
                        | b"new"
                        | b"do"
                        | b"else"
                        | b"yield"
                        | b"await"
                        | b"of"
                );
            }
            prev_was_dot = false;
            prev_was_rbrace = false;
            continue;
        }
        if ch.is_ascii_digit() {
            i += 1;
            while i < n && (b[i].is_ascii_alphanumeric() || b[i] == b'_' || b[i] == b'.') {
                if (b[i] == b'e' || b[i] == b'E')
                    && i + 1 < n
                    && (b[i + 1] == b'+' || b[i + 1] == b'-')
                {
                    i += 2;
                    continue;
                }
                i += 1;
            }
            prev_allows_regex = false;
            prev_was_ctrl_kw = false;
            prev_was_dot = false;
            prev_was_rbrace = false;
            continue;
        }
        if (ch == b'+' || ch == b'-') && i + 1 < n && b[i + 1] == ch {
            i += 2;
            prev_allows_regex = false;
            prev_was_ctrl_kw = false;
            prev_was_dot = false;
            prev_was_rbrace = false;
            continue;
        }
        prev_was_dot = ch == b'.' && !(i + 1 < n && b[i + 1] == b'.');
        prev_allows_regex = !prev_was_dot;
        prev_was_ctrl_kw = false;
        prev_was_rbrace = false;
        i += 1;
    }

    if stack.is_empty() {
        JsBalance::Balanced
    } else {
        JsBalance::Unbalanced
    }
}

/// Pure-Rust port of `three-live/src/animate-to-interactivity.ts::extractAnimateSourceFromScript`.
/// Eliminates interpreted per-character scanning (~500-1050 ms in Boa on ~450 KB scripts).
fn extract_animate_source_rust(script: &str) -> Option<String> {
    const MAX_SCAN_UNITS: usize = 512 * 1024;
    const MAX_SOURCE_CHARS: usize = 8192;
    if script.is_empty()
        || (script.len() > MAX_SCAN_UNITS
            && (script.is_ascii() || script.encode_utf16().count() > MAX_SCAN_UNITS))
        || !script.contains("animate")
    {
        return None;
    }
    let b = script.as_bytes();
    let n = b.len();
    let is_id_start = |c: u8| c.is_ascii_alphabetic() || c == b'_' || c == b'$';
    let is_id_char = |c: u8| is_id_start(c) || c.is_ascii_digit();

    let skip_ws_and_comments = |mut p: usize| -> usize {
        while p < n {
            let ch = b[p];
            if matches!(ch, b' ' | b'\t' | b'\n' | b'\r') {
                p += 1;
            } else if ch == b'/' && p + 1 < n && b[p + 1] == b'/' {
                p += 2;
                while p < n && b[p] != b'\n' {
                    p += 1;
                }
            } else if ch == b'/' && p + 1 < n && b[p + 1] == b'*' {
                p += 2;
                while p + 1 < n && !(b[p] == b'*' && b[p + 1] == b'/') {
                    p += 1;
                }
                p = (p + 2).min(n);
            } else {
                break;
            }
        }
        p
    };

    let skip_quoted = |pos: usize| -> usize {
        let q = b[pos];
        let mut p = pos + 1;
        while p < n {
            if b[p] == b'\\' {
                p = advance_escape(b, p);
                continue;
            }
            if b[p] == q {
                return p + 1;
            }
            p += 1;
        }
        n
    };

    let scan_balanced_braces = |open_idx: usize| -> Option<usize> {
        if open_idx >= n || b[open_idx] != b'{' {
            return None;
        }
        let mut d = 0usize;
        let mut p = open_idx;
        while p < n {
            let ch = b[p];
            if matches!(ch, b'\'' | b'"' | b'`') {
                p = skip_quoted(p);
                continue;
            }
            if ch == b'/' && p + 1 < n && b[p + 1] == b'/' {
                p += 2;
                while p < n && b[p] != b'\n' {
                    p += 1;
                }
                continue;
            }
            if ch == b'/' && p + 1 < n && b[p + 1] == b'*' {
                p += 2;
                while p + 1 < n && !(b[p] == b'*' && b[p + 1] == b'/') {
                    p += 1;
                }
                p = (p + 2).min(n);
                continue;
            }
            if ch == b'{' {
                d += 1;
            } else if ch == b'}' {
                d -= 1;
                if d == 0 {
                    return Some(p + 1);
                }
            }
            p += 1;
        }
        None
    };

    let mut i = 0usize;
    let mut brace_depth = 0usize;
    let mut found: Option<&str> = None;

    while i < n {
        let ch = b[i];
        if matches!(ch, b'\'' | b'"' | b'`') {
            i = skip_quoted(i);
            continue;
        }
        if ch == b'/' && i + 1 < n && b[i + 1] == b'/' {
            i += 2;
            while i < n && b[i] != b'\n' {
                i += 1;
            }
            continue;
        }
        if ch == b'/' && i + 1 < n && b[i + 1] == b'*' {
            i += 2;
            while i + 1 < n && !(b[i] == b'*' && b[i + 1] == b'/') {
                i += 1;
            }
            i = (i + 2).min(n);
            continue;
        }
        if ch == b'{' {
            brace_depth += 1;
            i += 1;
            continue;
        }
        if ch == b'}' {
            brace_depth = brace_depth.saturating_sub(1);
            i += 1;
            continue;
        }
        if brace_depth == 0 && is_id_start(ch) {
            let id_start = i;
            i += 1;
            while i < n && is_id_char(b[i]) {
                i += 1;
            }
            match &b[id_start..i] {
                b"function" => {
                    let name_pos = skip_ws_and_comments(i);
                    let mut p = name_pos;
                    while p < n && is_id_char(b[p]) {
                        p += 1;
                    }
                    if &b[name_pos..p] == b"animate" {
                        let paren_pos = skip_ws_and_comments(p);
                        if paren_pos < n && b[paren_pos] == b'(' {
                            let mut q = paren_pos + 1;
                            let mut pd = 1usize;
                            while q < n && pd > 0 {
                                if b[q] == b'(' {
                                    pd += 1;
                                } else if b[q] == b')' {
                                    pd -= 1;
                                }
                                q += 1;
                            }
                            let body_open = skip_ws_and_comments(q);
                            if let Some(body_end) = scan_balanced_braces(body_open) {
                                if found.is_some() {
                                    return None;
                                }
                                let cand = &script[id_start..body_end];
                                if cand.encode_utf16().count() > MAX_SOURCE_CHARS {
                                    return None;
                                }
                                found = Some(cand);
                                i = body_end;
                                continue;
                            }
                        }
                    }
                }
                b"const" | b"let" | b"var" => {
                    let name_pos = skip_ws_and_comments(i);
                    let mut p = name_pos;
                    while p < n && is_id_char(b[p]) {
                        p += 1;
                    }
                    if &b[name_pos..p] == b"animate" {
                        let eq_pos = skip_ws_and_comments(p);
                        if eq_pos < n && b[eq_pos] == b'=' && b.get(eq_pos + 1) != Some(&b'=') {
                            let rhs_start = skip_ws_and_comments(eq_pos + 1);
                            let mut q = rhs_start;
                            let mut pd = 0usize;
                            let mut body_open = None;
                            while q < n && q - rhs_start < 256 {
                                match b[q] {
                                    b'(' => pd += 1,
                                    b')' => pd = pd.saturating_sub(1),
                                    b'{' if pd == 0 => {
                                        body_open = Some(q);
                                        break;
                                    }
                                    b';' if pd == 0 => break,
                                    _ => {}
                                }
                                q += 1;
                            }
                            if let Some(bo) = body_open {
                                if let Some(body_end) = scan_balanced_braces(bo) {
                                    if found.is_some() {
                                        return None;
                                    }
                                    let cand = &script[rhs_start..body_end];
                                    if cand.encode_utf16().count() > MAX_SOURCE_CHARS {
                                        return None;
                                    }
                                    found = Some(cand);
                                    i = body_end;
                                    continue;
                                }
                            } else if q < n && b[q] == b';' {
                                let cand = script[rhs_start..q].trim();
                                if cand.contains("=>")
                                    && cand.encode_utf16().count() <= MAX_SOURCE_CHARS
                                {
                                    if found.is_some() {
                                        return None;
                                    }
                                    found = Some(cand);
                                    i = q + 1;
                                    continue;
                                }
                            }
                        }
                    }
                }
                b"animate" => {
                    let after = skip_ws_and_comments(i);
                    if after < n && b[after] == b'=' && b.get(after + 1) != Some(&b'=') {
                        return None;
                    }
                }
                b"globalThis" | b"window" => {
                    let dot = skip_ws_and_comments(i);
                    if dot < n && b[dot] == b'.' {
                        let prop_start = skip_ws_and_comments(dot + 1);
                        let mut p = prop_start;
                        while p < n && is_id_char(b[p]) {
                            p += 1;
                        }
                        if &b[prop_start..p] == b"animate" {
                            let after = skip_ws_and_comments(p);
                            if after < n && b[after] == b'=' && b.get(after + 1) != Some(&b'=') {
                                return None;
                            }
                        }
                    }
                }
                _ => {}
            }
            continue;
        }
        i += 1;
    }

    found.map(str::to_owned)
}
