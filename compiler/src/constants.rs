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

//! Execution limits, ceilings, and quotas for 3D Transcoding.

use std::cell::{Cell, RefCell};
use std::fmt;
use std::str::FromStr;
use std::sync::Mutex;

/// Maximum glTF morph targets per mesh (mirrors `MAX_MORPH_TARGETS_PER_MESH` in JS).
pub const SECURITY_3D_MAX_MORPH_TARGETS_PER_MESH: usize = 16;

/// Maximum joints per glTF skin (mirrors `MAX_BONES_PER_SKIN` in JS).
pub const SECURITY_3D_MAX_BONES_PER_SKIN: usize = 128;

/// Maximum skins per glTF scene (mirrors `MAX_SKINS_PER_SCENE` in JS).
pub const SECURITY_3D_MAX_SKINS_PER_SCENE: usize = 32;

/// Maximum raw byte size of an embedded KTX2 texture payload (8 MiB).
pub const SECURITY_3D_MAX_KTX2_TEXTURE_BYTES: usize = 8 * 1024 * 1024;

/// Maximum wall-clock time permitted for *untrusted script* execution, in milliseconds.
///
/// This is the security-critical bound. It is what stops hostile or runaway AI-generated
/// script from occupying the calling thread, and `ThreeEngine::eval_isolated_script`
/// enforces it *preemptively* — the clock is re-checked every
/// `SECURITY_3D_INTERRUPT_CHECK_OPCODES` opcodes and the script is abandoned mid-execution
/// once it is exceeded. Keep this tight; it bounds the damage a malicious script can do.
///
/// The debug value is deliberately generous because an unoptimized Boa interpreter is
/// roughly 25x slower than a release build, and CI / Blaze fastbuild runners are slower
/// still. In release builds, complex domain-kit scenes (`THREE.Interior` bathroom fixtures,
/// `n2_bathroom_dressing.js`) take ~450-510 ms under thin-LTO `ci-release` on shared CI
/// runners, so 1,000 ms provides ~2x headroom while still preempting runaway scripts in
/// <= 1 s (3x tighter than the 3,000 ms Web Worker watchdog).
#[cfg(debug_assertions)]
pub const SECURITY_3D_EXECUTION_CEILING_MS: u64 = 4_000;
#[cfg(not(debug_assertions))]
pub const SECURITY_3D_EXECUTION_CEILING_MS: u64 = 1_000;

/// Maximum wall-clock time permitted for *binary asset packaging and transcoding*, in
/// milliseconds — `scene.toUSDZ()` and `THREE.glbToUSDZ()`.
///
/// This is a performance-regression tripwire rather than a security bound, and it is
/// separate from `SECURITY_3D_EXECUTION_CEILING_MS` for a reason. The work it covers runs
/// *trusted* author-engine code over input whose size is already capped by
/// `SECURITY_3D_MAX_HEAP_BYTES`, and its cost scales with model complexity rather than with
/// anything an attacker controls directly. Folding it into the script ceiling would force
/// that ceiling up by an order of magnitude and give back most of the DoS protection the
/// preemptive deadline buys.
///
/// Measured baseline: GLB -> USDZ of a 16x16 sphere costs 41-52 ms in a release LTO build
/// on a workstation, measured across both an idle machine and a fully parallel test run.
/// The previous 50 ms limit sat about 6% above that, which is why it failed intermittently
/// rather than consistently. The value here leaves roughly 20x headroom for larger models
/// and slower mobile hardware; tighten it if the transcode path is optimized.
#[cfg(debug_assertions)]
pub const SECURITY_3D_TRANSCODE_CEILING_MS: u64 = 20_000;
#[cfg(not(debug_assertions))]
pub const SECURITY_3D_TRANSCODE_CEILING_MS: u64 = 2_000;

/// Instruction check interval (opcodes executed) before re-checking wall-clock deadline in the
/// interrupt hook (~15-20 ms cadence in release builds vs. the 1,000 ms execution ceiling).
pub const SECURITY_3D_INTERRUPT_CHECK_OPCODES: u32 = 100_000;

/// Default Boa VM loop iteration cap per call frame in strict mode.
pub const SECURITY_3D_LOOP_ITERATION_LIMIT: u64 = 250_000;

/// Default Boa VM call recursion limit in strict mode.
pub const SECURITY_3D_RECURSION_LIMIT: usize = 256;

/// Default Boa VM operand stack size limit (slots) in strict mode.
pub const SECURITY_3D_STACK_SIZE_LIMIT: usize = 1024 * 256;

/// Maximum heap allocation allowed per 3D context in bytes (16 MB).
pub const SECURITY_3D_MAX_HEAP_BYTES: usize = 16 * 1024 * 1024;

/// Maximum vertex count per 3D scene (prevents GPU/memory exhaustion).
pub const SECURITY_3D_MAX_VERTICES: usize = 100_000;

/// Maximum GLSL shader source length accepted by the GLSL-to-TSL transpiler (Phase C7).
pub const SECURITY_3D_MAX_GLSL_SOURCE_CHARS: usize = 16_384;

/// Maximum static `for` loop unroll count in GLSL-to-TSL transpilation (Phase C7).
pub const SECURITY_3D_MAX_GLSL_UNROLL: usize = 8;

/// Maximum baked fallback PBR shader textures per scene (Phase C7).
pub const SECURITY_3D_MAX_BAKED_SHADER_TEXTURES: usize = 8;

/// Maximum baked vertex-animation morph target deltas across a scene (Phase C8a).
pub const SECURITY_3D_MAX_BAKED_MORPH_DELTAS_PER_SCENE: usize = 131_072;

/// Maximum sub-meshes allowed in a single 3D scene.
pub const SECURITY_3D_MAX_MESHES: usize = 1_000;

/// Maximum triangle index count per 3D scene.
pub const SECURITY_3D_MAX_INDICES: usize = 300_000;

/// Maximum texture assets referenced in a single 3D scene.
pub const SECURITY_3D_MAX_TEXTURES: usize = 16;

/// Maximum texture dimension (width or height) in pixels.
///
/// Enforcement point: the JavaScript authoring layer (injected via `DEFAULT_DEFINES`
/// in `scripts/build.js`). The Rust compiler never decodes texture payloads — it only
/// records URIs — so it has no pixel dimensions to validate against.
pub const SECURITY_3D_MAX_TEXTURE_DIMENSION: u32 = 2048;

/// Client-side sandboxed 3D execution watchdog timeout in milliseconds.
///
/// Enforcement point: the JavaScript host (Web Worker watchdog). This is the outer
/// bound around a whole compile request; the inner, per-script bound that the Rust
/// engine enforces is `SECURITY_3D_EXECUTION_CEILING_MS`.
pub const SECURITY_3D_SANDBOX_TIMEOUT_MS: u64 = 3_000;

/// Maximum procedural 3D script source length in bytes (1 MB).
pub const SECURITY_3D_MAX_SCRIPT_BYTES: usize = 1024 * 1024;

/// Maximum concurrent in-process 3D compilation tasks before applying backpressure.
///
/// Enforcement point: the JavaScript host scheduler. The Rust engine is single-threaded
/// per context and has no visibility into the caller's task queue.
pub const SECURITY_3D_MAX_CONCURRENT_TASKS: usize = 32;

/// Named preset profiles for [`CompilerLimits`].
///
/// - `Strict` (default): matches the `SECURITY_3D_*` untrusted/mobile AR sandbox quotas.
/// - `Web`: relaxed ceiling for local authoring of web-targeted scenes (e.g., full rooms).
/// - `Studio`: generous ceiling for large multi-room architectural/CAD scenes in local CLI/MCP loops.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum LimitsProfile {
    #[default]
    Strict,
    Web,
    Studio,
}

impl LimitsProfile {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Strict => "strict",
            Self::Web => "web",
            Self::Studio => "studio",
        }
    }

    pub const fn limits(self) -> CompilerLimits {
        match self {
            Self::Strict => CompilerLimits::strict(),
            Self::Web => CompilerLimits::web(),
            Self::Studio => CompilerLimits::studio(),
        }
    }
}

impl fmt::Display for LimitsProfile {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for LimitsProfile {
    type Err = String;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.trim().to_ascii_lowercase().as_str() {
            "strict" => Ok(Self::Strict),
            "web" => Ok(Self::Web),
            "studio" => Ok(Self::Studio),
            other => Err(format!(
                "Invalid limits profile {:?} (expected: strict, web, or studio)",
                other
            )),
        }
    }
}

/// Operator-configurable execution, VM, and scene-size quotas for local CLI/MCP compilation.
///
/// Untrusted mobile FFI/JNI entry points always pin [`CompilerLimits::strict`] via
/// [`with_limits`]; only trusted local hosts (CLI flags / `THREE_LIVE_*` env vars) should
/// relax these values.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CompilerLimits {
    pub execution_ceiling_ms: u64,
    pub transcode_ceiling_ms: u64,
    pub loop_iteration_limit: u64,
    pub recursion_limit: usize,
    pub stack_size_limit: usize,
    pub max_heap_bytes: usize,
    pub max_vertices: usize,
    pub max_meshes: usize,
    pub max_indices: usize,
    pub max_textures: usize,
    pub max_texture_dimension: u32,
    pub max_script_bytes: usize,
}

impl CompilerLimits {
    /// Strict untrusted/mobile sandbox limits (identical to the `SECURITY_3D_*` constants).
    pub const fn strict() -> Self {
        Self {
            execution_ceiling_ms: SECURITY_3D_EXECUTION_CEILING_MS,
            transcode_ceiling_ms: SECURITY_3D_TRANSCODE_CEILING_MS,
            loop_iteration_limit: SECURITY_3D_LOOP_ITERATION_LIMIT,
            recursion_limit: SECURITY_3D_RECURSION_LIMIT,
            stack_size_limit: SECURITY_3D_STACK_SIZE_LIMIT,
            max_heap_bytes: SECURITY_3D_MAX_HEAP_BYTES,
            max_vertices: SECURITY_3D_MAX_VERTICES,
            max_meshes: SECURITY_3D_MAX_MESHES,
            max_indices: SECURITY_3D_MAX_INDICES,
            max_textures: SECURITY_3D_MAX_TEXTURES,
            max_texture_dimension: SECURITY_3D_MAX_TEXTURE_DIMENSION,
            max_script_bytes: SECURITY_3D_MAX_SCRIPT_BYTES,
        }
    }

    /// Relaxed limits for local authoring of web-targeted scenes.
    pub const fn web() -> Self {
        #[cfg(debug_assertions)]
        let (exec_ms, transcode_ms) = (40_000, 80_000);
        #[cfg(not(debug_assertions))]
        let (exec_ms, transcode_ms) = (10_000, 20_000);
        Self {
            execution_ceiling_ms: exec_ms,
            transcode_ceiling_ms: transcode_ms,
            loop_iteration_limit: 2_000_000,
            recursion_limit: 512,
            stack_size_limit: 1024 * 1024,
            max_heap_bytes: 64 * 1024 * 1024,
            max_vertices: 500_000,
            max_meshes: 5_000,
            max_indices: 1_500_000,
            max_textures: 64,
            max_texture_dimension: 4096,
            max_script_bytes: 4 * 1024 * 1024,
        }
    }

    /// Generous limits for complex multi-room architectural/CAD scenes during local CLI/MCP loops.
    pub const fn studio() -> Self {
        #[cfg(debug_assertions)]
        let (exec_ms, transcode_ms) = (120_000, 240_000);
        #[cfg(not(debug_assertions))]
        let (exec_ms, transcode_ms) = (30_000, 60_000);
        Self {
            execution_ceiling_ms: exec_ms,
            transcode_ceiling_ms: transcode_ms,
            loop_iteration_limit: 10_000_000,
            recursion_limit: 1_024,
            stack_size_limit: 4 * 1024 * 1024,
            max_heap_bytes: 256 * 1024 * 1024,
            max_vertices: 2_000_000,
            max_meshes: 20_000,
            max_indices: 6_000_000,
            max_textures: 256,
            max_texture_dimension: 4096,
            max_script_bytes: 16 * 1024 * 1024,
        }
    }

    /// Returns the matching preset name (`"strict"`, `"web"`, `"studio"`), or `"custom"`.
    pub fn profile_name(&self) -> &'static str {
        if *self == Self::strict() {
            "strict"
        } else if *self == Self::web() {
            "web"
        } else if *self == Self::studio() {
            "studio"
        } else {
            "custom"
        }
    }

    /// True if every field is at or below [`CompilerLimits::strict`].
    pub const fn is_within_strict(&self) -> bool {
        self.execution_ceiling_ms <= SECURITY_3D_EXECUTION_CEILING_MS
            && self.transcode_ceiling_ms <= SECURITY_3D_TRANSCODE_CEILING_MS
            && self.loop_iteration_limit <= SECURITY_3D_LOOP_ITERATION_LIMIT
            && self.recursion_limit <= SECURITY_3D_RECURSION_LIMIT
            && self.stack_size_limit <= SECURITY_3D_STACK_SIZE_LIMIT
            && self.max_heap_bytes <= SECURITY_3D_MAX_HEAP_BYTES
            && self.max_vertices <= SECURITY_3D_MAX_VERTICES
            && self.max_meshes <= SECURITY_3D_MAX_MESHES
            && self.max_indices <= SECURITY_3D_MAX_INDICES
            && self.max_textures <= SECURITY_3D_MAX_TEXTURES
            && self.max_texture_dimension <= SECURITY_3D_MAX_TEXTURE_DIMENSION
            && self.max_script_bytes <= SECURITY_3D_MAX_SCRIPT_BYTES
    }

    /// Derived glTF scene node cap (`max_meshes * 4`).
    #[inline]
    pub const fn max_scene_nodes(&self) -> usize {
        self.max_meshes.saturating_mul(4)
    }

    /// Derived per-attribute float cap (`max_vertices * 3`).
    #[inline]
    pub const fn max_attribute_floats(&self) -> usize {
        self.max_vertices.saturating_mul(3)
    }

    /// Derived USDZ archive size cap (`max_heap_bytes * 2`).
    #[inline]
    pub const fn max_usdz_archive_bytes(&self) -> usize {
        self.max_heap_bytes.saturating_mul(2)
    }

    /// Derived maximum native `Float32Array` conversion length (`max_vertices * 16`).
    #[inline]
    pub const fn max_native_f32_len(&self) -> usize {
        self.max_vertices.saturating_mul(16)
    }

    /// Resolves limits from `THREE_LIVE_*` environment variables layered on top of
    /// `THREE_LIVE_LIMITS_PROFILE` (defaulting to `strict`).
    pub fn from_env() -> Result<Self, String> {
        Self::from_env_with_profile(None)
    }

    /// Like [`from_env`](Self::from_env), except `profile_override` (e.g. CLI `--limits-profile`)
    /// takes precedence over `THREE_LIVE_LIMITS_PROFILE` before granular `THREE_LIVE_MAX_*`
    /// overrides are applied.
    pub fn from_env_with_profile(profile_override: Option<LimitsProfile>) -> Result<Self, String> {
        Self::from_lookup_with_profile(profile_override, |k| std::env::var(k).ok())
    }

    /// Resolves limits from an arbitrary env-like lookup function (useful in tests).
    pub fn from_lookup<F>(lookup: F) -> Result<Self, String>
    where
        F: Fn(&str) -> Option<String>,
    {
        Self::from_lookup_with_profile(None, lookup)
    }

    /// Resolves limits using `profile_override ?? THREE_LIVE_LIMITS_PROFILE ?? Strict`, then
    /// overlays any granular `THREE_LIVE_MAX_*` entries returned by `lookup`.
    pub fn from_lookup_with_profile<F>(
        profile_override: Option<LimitsProfile>,
        lookup: F,
    ) -> Result<Self, String>
    where
        F: Fn(&str) -> Option<String>,
    {
        let get = |k: &str| lookup(k).map(|v| v.trim().to_string()).filter(|v| !v.is_empty());
        let mut limits = match profile_override {
            Some(p) => p.limits(),
            None => match get("THREE_LIVE_LIMITS_PROFILE") {
                Some(p) => p.parse::<LimitsProfile>()?.limits(),
                None => Self::strict(),
            },
        };
        let parse_pos_u64 = |key: &str| -> Result<Option<u64>, String> {
            match get(key) {
                None => Ok(None),
                Some(raw) => {
                    let v: u64 = raw
                        .parse()
                        .map_err(|_| format!("Invalid integer for {}: {:?}", key, raw))?;
                    if v == 0 {
                        return Err(format!("{} must be >= 1", key));
                    }
                    Ok(Some(v))
                }
            }
        };
        let parse_pos_usize = |key: &str| -> Result<Option<usize>, String> {
            parse_pos_u64(key)?
                .map(|v| usize::try_from(v).map_err(|_| format!("{} out of range: {}", key, v)))
                .transpose()
        };
        if let Some(v) = parse_pos_u64("THREE_LIVE_MAX_EXEC_MS")? {
            limits.execution_ceiling_ms = v;
        }
        if let Some(v) = parse_pos_u64("THREE_LIVE_MAX_TRANSCODE_MS")? {
            limits.transcode_ceiling_ms = v;
        }
        if let Some(v) = parse_pos_u64("THREE_LIVE_MAX_LOOP_ITERATIONS")? {
            limits.loop_iteration_limit = v;
        }
        if let Some(v) = parse_pos_usize("THREE_LIVE_MAX_RECURSION")? {
            limits.recursion_limit = v;
        }
        if let Some(v) = parse_pos_usize("THREE_LIVE_MAX_STACK_KB")? {
            limits.stack_size_limit = v.saturating_mul(1024);
        }
        if let Some(v) = parse_pos_usize("THREE_LIVE_MAX_HEAP_MB")? {
            limits.max_heap_bytes = v.saturating_mul(1024 * 1024);
        }
        if let Some(v) = parse_pos_usize("THREE_LIVE_MAX_VERTICES")? {
            limits.max_vertices = v;
        }
        if let Some(v) = parse_pos_usize("THREE_LIVE_MAX_MESHES")? {
            limits.max_meshes = v;
        }
        if let Some(v) = parse_pos_usize("THREE_LIVE_MAX_INDICES")? {
            limits.max_indices = v;
        }
        if let Some(v) = parse_pos_usize("THREE_LIVE_MAX_TEXTURES")? {
            limits.max_textures = v;
        }
        if let Some(v) = parse_pos_u64("THREE_LIVE_MAX_TEXTURE_DIM")? {
            limits.max_texture_dimension = u32::try_from(v)
                .map_err(|_| format!("THREE_LIVE_MAX_TEXTURE_DIM out of range: {}", v))?;
        }
        if let Some(v) = parse_pos_usize("THREE_LIVE_MAX_SCRIPT_KB")? {
            limits.max_script_bytes = v.saturating_mul(1024);
        }
        Ok(limits)
    }
}

impl Default for CompilerLimits {
    fn default() -> Self {
        Self::strict()
    }
}

static DEFAULT_LIMITS: Mutex<CompilerLimits> = Mutex::new(CompilerLimits::strict());

thread_local! {
    static ACTIVE_LIMITS: Cell<Option<CompilerLimits>> = const { Cell::new(None) };
}

/// Sets the process-wide default [`CompilerLimits`] used outside any [`with_limits`] scope.
pub fn set_default_limits(limits: CompilerLimits) {
    if let Ok(mut slot) = DEFAULT_LIMITS.lock() {
        *slot = limits;
    }
}

/// Returns the process-wide default [`CompilerLimits`].
pub fn default_limits() -> CompilerLimits {
    DEFAULT_LIMITS.lock().map(|g| *g).unwrap_or_else(|_| CompilerLimits::strict())
}

/// Returns the [`CompilerLimits`] currently in effect for this thread (scoped override via
/// [`with_limits`], falling back to the process-wide default, which starts at `strict`).
#[inline]
pub fn active_limits() -> CompilerLimits {
    ACTIVE_LIMITS.with(|c| c.get()).unwrap_or_else(default_limits)
}

struct LimitsGuard(Option<CompilerLimits>);

impl Drop for LimitsGuard {
    fn drop(&mut self) {
        ACTIVE_LIMITS.with(|c| c.set(self.0));
    }
}

/// Executes `f` with `limits` active on the current thread, restoring the previous setting
/// on return or panic. Nested calls cleanly restore the outer scope.
pub fn with_limits<R>(limits: CompilerLimits, f: impl FnOnce() -> R) -> R {
    let prev = ACTIVE_LIMITS.with(|c| c.replace(Some(limits)));
    let _guard = LimitsGuard(prev);
    f()
}

/// JavaScript execution backend for compiling Three.js authoring scripts.
///
/// - `Boa` (default): in-process, zero-dependency pure-Rust sandbox suitable for untrusted code
///   and mobile FFI/JNI builds.
/// - `Node`: warm persistent local Node.js/V8 worker (`node:vm`, with `--permission` when
///   supported) for faster trusted local CLI/MCP authoring loops.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum JsEngineKind {
    #[default]
    Boa,
    Node,
}

impl JsEngineKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Boa => "boa",
            Self::Node => "node",
        }
    }

    /// Resolves the engine kind from `THREE_LIVE_ENGINE` (defaulting to `Boa`).
    pub fn from_env() -> Result<Self, String> {
        Self::from_lookup(|k| std::env::var(k).ok())
    }

    /// Resolves the engine kind from an arbitrary env-like lookup function.
    pub fn from_lookup<F>(lookup: F) -> Result<Self, String>
    where
        F: Fn(&str) -> Option<String>,
    {
        match lookup("THREE_LIVE_ENGINE").map(|v| v.trim().to_string()).filter(|v| !v.is_empty()) {
            Some(v) => v.parse(),
            None => Ok(Self::Boa),
        }
    }
}

impl fmt::Display for JsEngineKind {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for JsEngineKind {
    type Err = String;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.trim().to_ascii_lowercase().as_str() {
            "boa" => Ok(Self::Boa),
            "node" | "v8" => Ok(Self::Node),
            other => Err(format!("Invalid JS engine {:?} (expected: boa or node)", other)),
        }
    }
}

/// Controls how `THREE.ProceduralTexture.*` preset textures are emitted in GLB exports.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum ProceduralTexturesMode {
    /// Bake procedural preset maps as embedded PNG textures (default, universal glTF 2.0).
    #[default]
    Embed,
    /// Omit preset PNGs, emit canonical `material.extras.xr.material` with `deferred: true`,
    /// and store average linear PBR fallback factors for external viewers.
    Defer,
}

impl ProceduralTexturesMode {
    /// Canonical lowercase CLI/JS identifier (`"embed"` or `"defer"`).
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Embed => "embed",
            Self::Defer => "defer",
        }
    }
}

impl fmt::Display for ProceduralTexturesMode {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for ProceduralTexturesMode {
    type Err = String;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.trim().to_ascii_lowercase().as_str() {
            "embed" => Ok(Self::Embed),
            "defer" => Ok(Self::Defer),
            other => Err(format!(
                "Invalid procedural textures mode {:?} (expected: embed or defer)",
                other
            )),
        }
    }
}

static DEFAULT_ENGINE_KIND: Mutex<JsEngineKind> = Mutex::new(JsEngineKind::Boa);
static DEFAULT_NODE_BIN: Mutex<Option<String>> = Mutex::new(None);
static DEFAULT_ASSET_DIR: Mutex<Option<std::path::PathBuf>> = Mutex::new(None);
static DEFAULT_PROCEDURAL_TEXTURES_MODE: Mutex<ProceduralTexturesMode> =
    Mutex::new(ProceduralTexturesMode::Embed);

thread_local! {
    static ACTIVE_ENGINE_KIND: Cell<Option<JsEngineKind>> = const { Cell::new(None) };
    static ACTIVE_NODE_BIN: RefCell<Option<Option<String>>> = const { RefCell::new(None) };
    static ACTIVE_ASSET_DIR: RefCell<Option<Option<std::path::PathBuf>>> = const { RefCell::new(None) };
    static ACTIVE_PROCEDURAL_TEXTURES_MODE: Cell<Option<ProceduralTexturesMode>> = const { Cell::new(None) };
}

/// Sets the process-wide default [`ProceduralTexturesMode`] used outside any
/// [`with_procedural_textures_mode`] scope.
pub fn set_default_procedural_textures_mode(mode: ProceduralTexturesMode) {
    if let Ok(mut slot) = DEFAULT_PROCEDURAL_TEXTURES_MODE.lock() {
        *slot = mode;
    }
}

/// Returns the [`ProceduralTexturesMode`] active on the current thread (defaulting to `Embed`).
#[inline]
pub fn active_procedural_textures_mode() -> ProceduralTexturesMode {
    ACTIVE_PROCEDURAL_TEXTURES_MODE.with(|c| c.get()).unwrap_or_else(|| {
        DEFAULT_PROCEDURAL_TEXTURES_MODE.lock().map(|g| *g).unwrap_or(ProceduralTexturesMode::Embed)
    })
}

/// Executes `f` with `mode` active on the current thread, restoring the previous value on exit or
/// panic.
pub fn with_procedural_textures_mode<R>(mode: ProceduralTexturesMode, f: impl FnOnce() -> R) -> R {
    struct ProcModeGuard(Option<ProceduralTexturesMode>);
    impl Drop for ProcModeGuard {
        fn drop(&mut self) {
            ACTIVE_PROCEDURAL_TEXTURES_MODE.with(|c| c.set(self.0));
        }
    }
    let prev = ACTIVE_PROCEDURAL_TEXTURES_MODE.with(|c| c.replace(Some(mode)));
    let _guard = ProcModeGuard(prev);
    f()
}

/// Sets the process-wide default [`JsEngineKind`] used outside any [`with_engine_kind`] scope.
pub fn set_default_engine_kind(kind: JsEngineKind) {
    if let Ok(mut slot) = DEFAULT_ENGINE_KIND.lock() {
        *slot = kind;
    }
}

/// Returns the process-wide default [`JsEngineKind`].
pub fn default_engine_kind() -> JsEngineKind {
    DEFAULT_ENGINE_KIND.lock().map(|g| *g).unwrap_or(JsEngineKind::Boa)
}

/// Returns the [`JsEngineKind`] active on the current thread (defaulting to `Boa`).
#[inline]
pub fn active_engine_kind() -> JsEngineKind {
    ACTIVE_ENGINE_KIND.with(|c| c.get()).unwrap_or_else(default_engine_kind)
}

struct EngineKindGuard(Option<JsEngineKind>);

impl Drop for EngineKindGuard {
    fn drop(&mut self) {
        ACTIVE_ENGINE_KIND.with(|c| c.set(self.0));
    }
}

/// Executes `f` with `kind` active on the current thread, restoring the previous setting on
/// return or panic.
pub fn with_engine_kind<R>(kind: JsEngineKind, f: impl FnOnce() -> R) -> R {
    let prev = ACTIVE_ENGINE_KIND.with(|c| c.replace(Some(kind)));
    let _guard = EngineKindGuard(prev);
    f()
}

/// Sets the process-wide default Node.js executable path used by [`JsEngineKind::Node`].
pub fn set_default_node_bin(path: Option<String>) {
    let cleaned = path.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    if let Ok(mut slot) = DEFAULT_NODE_BIN.lock() {
        *slot = cleaned;
    }
}

/// Returns the Node.js executable path active on the current thread (`with_node_bin` >
/// `set_default_node_bin` > `THREE_LIVE_NODE_BIN` > `"node"`).
pub fn active_node_bin() -> String {
    if let Some(scoped) = ACTIVE_NODE_BIN.with(|c| c.borrow().clone()) {
        if let Some(p) = scoped.filter(|s| !s.trim().is_empty()) {
            return p;
        }
    }
    if let Some(def) = DEFAULT_NODE_BIN.lock().ok().and_then(|g| g.clone()) {
        return def;
    }
    std::env::var("THREE_LIVE_NODE_BIN")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "node".to_string())
}

struct NodeBinGuard(Option<Option<String>>);

impl Drop for NodeBinGuard {
    fn drop(&mut self) {
        let prev = self.0.take();
        ACTIVE_NODE_BIN.with(|c| {
            let _ = c.replace(prev);
        });
    }
}

/// Executes `f` with a scoped Node.js executable override on the current thread.
pub fn with_node_bin<R>(path: Option<String>, f: impl FnOnce() -> R) -> R {
    let prev = ACTIVE_NODE_BIN.with(|c| c.replace(Some(path)));
    let _guard = NodeBinGuard(prev);
    f()
}

/// Sets the process-wide operator-configured GLB asset directory (`--asset-dir`).
///
/// Only set from trusted operator CLI flags / environment variables — never from
/// untrusted scene scripts or MCP tool call arguments.
pub fn set_default_asset_dir(path: Option<std::path::PathBuf>) {
    let cleaned = path.filter(|p| !p.as_os_str().is_empty());
    let mut slot = DEFAULT_ASSET_DIR.lock().unwrap_or_else(|p| p.into_inner());
    *slot = cleaned;
}

/// Returns the active operator-configured GLB asset directory (`with_asset_dir` >
/// `set_default_asset_dir` > `THREE_LIVE_ASSET_DIR` env var > `None`).
/// Always returns `None` on `wasm32`.
pub fn active_asset_dir() -> Option<std::path::PathBuf> {
    #[cfg(target_arch = "wasm32")]
    {
        return None;
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        if let Some(scoped) = ACTIVE_ASSET_DIR.with(|c| c.borrow().clone()) {
            return scoped.filter(|p| !p.as_os_str().is_empty());
        }
        let def = DEFAULT_ASSET_DIR.lock().unwrap_or_else(|p| p.into_inner()).clone();
        if let Some(d) = def.filter(|p| !p.as_os_str().is_empty()) {
            return Some(d);
        }
        std::env::var_os("THREE_LIVE_ASSET_DIR")
            .filter(|s| !s.is_empty())
            .map(std::path::PathBuf::from)
    }
}

/// Runs `f` with a thread-local GLB asset directory override (restored even on panic).
/// Passing `None` explicitly suppresses any default or env-var asset directory.
pub fn with_asset_dir<R>(dir: Option<std::path::PathBuf>, f: impl FnOnce() -> R) -> R {
    struct AssetDirGuard(Option<Option<std::path::PathBuf>>);
    impl Drop for AssetDirGuard {
        fn drop(&mut self) {
            ACTIVE_ASSET_DIR.with(|c| *c.borrow_mut() = self.0.take());
        }
    }
    let cleaned = dir.filter(|p| !p.as_os_str().is_empty());
    let prev = ACTIVE_ASSET_DIR.with(|c| c.borrow_mut().replace(cleaned));
    let _guard = AssetDirGuard(prev);
    f()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    #[test]
    fn profiles_are_strictly_ordered_and_named() {
        let s = CompilerLimits::strict();
        let w = CompilerLimits::web();
        let st = CompilerLimits::studio();

        assert_eq!(s.profile_name(), "strict");
        assert_eq!(w.profile_name(), "web");
        assert_eq!(st.profile_name(), "studio");
        assert!(s.is_within_strict());
        assert!(!w.is_within_strict());
        assert!(!st.is_within_strict());

        assert!(s.execution_ceiling_ms < w.execution_ceiling_ms);
        assert!(w.execution_ceiling_ms < st.execution_ceiling_ms);
        assert!(s.max_vertices < w.max_vertices && w.max_vertices < st.max_vertices);
        assert!(s.max_meshes < w.max_meshes && w.max_meshes < st.max_meshes);
        assert!(s.max_indices < w.max_indices && w.max_indices < st.max_indices);
        assert!(s.max_textures < w.max_textures && w.max_textures < st.max_textures);
        assert!(s.max_heap_bytes < w.max_heap_bytes && w.max_heap_bytes < st.max_heap_bytes);
        assert!(s.max_texture_dimension <= w.max_texture_dimension);
        assert!(w.max_texture_dimension <= st.max_texture_dimension);

        let mut custom = s;
        custom.max_textures = 8;
        assert_eq!(custom.profile_name(), "custom");
        assert!(custom.is_within_strict());
    }

    #[test]
    fn from_lookup_precedence_and_validation() {
        let env: HashMap<&str, &str> = [
            ("THREE_LIVE_LIMITS_PROFILE", "web"),
            ("THREE_LIVE_MAX_TEXTURES", "42"),
            ("THREE_LIVE_MAX_HEAP_MB", "128"),
            ("THREE_LIVE_MAX_STACK_KB", "512"),
            ("THREE_LIVE_MAX_SCRIPT_KB", "2048"),
        ]
        .into_iter()
        .collect();
        let lookup = |k: &str| env.get(k).map(|s| (*s).to_string());

        let from_env = CompilerLimits::from_lookup(lookup).unwrap();
        assert_eq!(from_env.max_vertices, CompilerLimits::web().max_vertices);
        assert_eq!(from_env.max_textures, 42);
        assert_eq!(from_env.max_heap_bytes, 128 * 1024 * 1024);
        assert_eq!(from_env.stack_size_limit, 512 * 1024);
        assert_eq!(from_env.max_script_bytes, 2048 * 1024);

        // Explicit CLI profile overrides THREE_LIVE_LIMITS_PROFILE while keeping granular env vars.
        let with_cli_profile =
            CompilerLimits::from_lookup_with_profile(Some(LimitsProfile::Studio), lookup).unwrap();
        assert_eq!(with_cli_profile.max_vertices, CompilerLimits::studio().max_vertices);
        assert_eq!(with_cli_profile.max_textures, 42);

        // Zero and invalid values are rejected.
        assert!(CompilerLimits::from_lookup(
            |k| (k == "THREE_LIVE_MAX_EXEC_MS").then(|| "0".into())
        )
        .is_err());
        assert!(CompilerLimits::from_lookup(
            |k| (k == "THREE_LIVE_LIMITS_PROFILE").then(|| "unlimited".into())
        )
        .is_err());
        assert!(CompilerLimits::from_lookup(
            |k| (k == "THREE_LIVE_MAX_VERTICES").then(|| "abc".into())
        )
        .is_err());
    }

    #[test]
    fn with_limits_nests_and_restores_on_panic() {
        assert_eq!(active_limits(), CompilerLimits::strict());
        with_limits(CompilerLimits::web(), || {
            assert_eq!(active_limits(), CompilerLimits::web());
            let caught = std::panic::catch_unwind(|| {
                with_limits(CompilerLimits::studio(), || {
                    assert_eq!(active_limits(), CompilerLimits::studio());
                    panic!("boom");
                });
            });
            assert!(caught.is_err());
            assert_eq!(active_limits(), CompilerLimits::web());
        });
        assert_eq!(active_limits(), CompilerLimits::strict());
    }

    #[test]
    fn engine_kind_parsing_and_scoping() {
        assert_eq!(active_engine_kind(), JsEngineKind::Boa);
        assert_eq!("boa".parse::<JsEngineKind>().unwrap(), JsEngineKind::Boa);
        assert_eq!("node".parse::<JsEngineKind>().unwrap(), JsEngineKind::Node);
        assert_eq!("V8".parse::<JsEngineKind>().unwrap(), JsEngineKind::Node);
        assert!("spidermonkey".parse::<JsEngineKind>().is_err());

        assert_eq!(
            JsEngineKind::from_lookup(|k| (k == "THREE_LIVE_ENGINE").then(|| "node".into()))
                .unwrap(),
            JsEngineKind::Node
        );
        assert_eq!(JsEngineKind::from_lookup(|_| None).unwrap(), JsEngineKind::Boa);

        with_engine_kind(JsEngineKind::Node, || {
            assert_eq!(active_engine_kind(), JsEngineKind::Node);
            let caught = std::panic::catch_unwind(|| {
                with_engine_kind(JsEngineKind::Boa, || {
                    assert_eq!(active_engine_kind(), JsEngineKind::Boa);
                    panic!("boom");
                });
            });
            assert!(caught.is_err());
            assert_eq!(active_engine_kind(), JsEngineKind::Node);
        });
        assert_eq!(active_engine_kind(), JsEngineKind::Boa);

        with_node_bin(Some("/custom/node".to_string()), || {
            assert_eq!(active_node_bin(), "/custom/node");
        });
    }

    #[test]
    fn with_asset_dir_nests_overrides_none_and_restores_on_panic() {
        let a = std::path::PathBuf::from("/tmp/tl-assets-a");
        let b = std::path::PathBuf::from("/tmp/tl-assets-b");
        with_asset_dir(None, || {
            assert_eq!(active_asset_dir(), None);
            with_asset_dir(Some(a.clone()), || {
                assert_eq!(active_asset_dir(), Some(a.clone()));
                // Explicit None overrides outer directory (used by FFI/JNI).
                with_asset_dir(None, || {
                    assert_eq!(active_asset_dir(), None);
                });
                // Empty PathBuf normalizes to None.
                with_asset_dir(Some(std::path::PathBuf::new()), || {
                    assert_eq!(active_asset_dir(), None);
                });
                assert_eq!(active_asset_dir(), Some(a.clone()));
                let caught = std::panic::catch_unwind(|| {
                    with_asset_dir(Some(b.clone()), || {
                        assert_eq!(active_asset_dir(), Some(b.clone()));
                        panic!("boom");
                    });
                });
                assert!(caught.is_err());
                assert_eq!(active_asset_dir(), Some(a.clone()));
            });
            assert_eq!(active_asset_dir(), None);
        });
    }
}
