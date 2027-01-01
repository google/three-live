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

//! Standalone CLI for Three.js / GLB / USDZ compilation and inspection.

mod cli_joints;

use clap::{Args, Parser, Subcommand, ValueEnum};
use std::fs;
use std::io::{BufRead, Write};
use std::path::{Path, PathBuf};
use std::time::Instant;
use three_live_compiler::gym::{
    GymEpisodeFile, GymObserveOptions, GymRecordedStep, GymSession, GymStepOutput,
};
use three_live_compiler::{
    apply_explode, apply_layer_filter, build_validation_report, compute_node_world_aabbs,
    compute_node_world_matrices, encode_gif_frames, encode_png_rgba, evaluate_temporal_keyframes,
    extract_and_lint_html, is_html_source, node_matches_layers, read_glb, render_scene_rgba,
    render_scene_rgba_filtered, render_viewport_rgba, render_viewport_rgba_filtered,
    run_mcp_stdio_server, simulate_scenario_from_source, stitch_filmstrip_horizontal,
    transcode_glb_to_usdz, transcode_three_to_glb, transcode_three_to_usdz, validate_scene_source,
    CameraConfig, RenderOptions, RenderSliceFilter, RenderViewMode, SimAction, WorldAABB,
    SIM_DT_SEC,
};

#[derive(ValueEnum, Clone, Copy, Debug, PartialEq)]
enum CliViewMode {
    Camera,
    Front,
    Back,
    Top,
    Right,
    Left,
    Iso,
    Quad,
}

impl From<CliViewMode> for RenderViewMode {
    fn from(v: CliViewMode) -> Self {
        match v {
            CliViewMode::Camera => RenderViewMode::Camera,
            CliViewMode::Front => RenderViewMode::Front,
            CliViewMode::Back => RenderViewMode::Back,
            CliViewMode::Top => RenderViewMode::Top,
            CliViewMode::Right => RenderViewMode::Right,
            CliViewMode::Left => RenderViewMode::Left,
            CliViewMode::Iso => RenderViewMode::Iso,
            CliViewMode::Quad => RenderViewMode::Quad,
        }
    }
}

#[derive(ValueEnum, Clone, Copy, Debug, PartialEq)]
enum Format {
    Glb,
    Usdz,
    Html,
}

#[derive(ValueEnum, Clone, Copy, Debug, PartialEq)]
enum CliHtmlRenderer {
    /// `three-live-webgpu.min.js` (WebGPURenderer with automatic WebGL2 fallback).
    Webgpu,
    /// `three-live-viewer.min.js` for GLB mode (`three-live.min.js` for script mode).
    Webgl,
}

impl From<CliHtmlRenderer> for three_live_compiler::html_export::HtmlRenderer {
    fn from(r: CliHtmlRenderer) -> Self {
        match r {
            CliHtmlRenderer::Webgpu => Self::WebGpu,
            CliHtmlRenderer::Webgl => Self::WebGl,
        }
    }
}

#[derive(ValueEnum, Clone, Copy, Debug, PartialEq)]
enum CliHtmlEmbedSource {
    /// Gzip-9 compressed base64 GLB decoded offline via `DecompressionStream('gzip')`.
    Glb,
    /// Raw authoring JS inside `<script type="text/three-live">...</script>`.
    Script,
}

impl From<CliHtmlEmbedSource> for three_live_compiler::html_export::HtmlEmbedSource {
    fn from(m: CliHtmlEmbedSource) -> Self {
        match m {
            CliHtmlEmbedSource::Glb => Self::Glb,
            CliHtmlEmbedSource::Script => Self::Script,
        }
    }
}

#[derive(ValueEnum, Clone, Copy, Debug, PartialEq)]
enum CliHtmlNavigation {
    /// Standard camera orbit navigation.
    Orbit,
    /// First-person walkthrough navigation (auto-inlines `three-live-walkthrough.min.js`).
    Walkthrough,
    /// Free-flight navigation (auto-inlines `three-live-walkthrough.min.js`).
    Fly,
}

impl CliHtmlNavigation {
    fn as_str(self) -> &'static str {
        match self {
            Self::Orbit => "orbit",
            Self::Walkthrough => "walkthrough",
            Self::Fly => "fly",
        }
    }
}

#[derive(ValueEnum, Clone, Copy, Debug, PartialEq)]
enum CliGlbCompression {
    /// Uncompressed float32 glTF 2.0 (default).
    None,
    /// Quantize mesh attributes (`KHR_mesh_quantization`) and narrow indices to u16.
    Quantize,
    /// Quantize mesh attributes + `EXT_meshopt_compression` (smallest GLB).
    Meshopt,
}

impl From<CliGlbCompression> for three_live_compiler::GlbCompression {
    fn from(c: CliGlbCompression) -> Self {
        match c {
            CliGlbCompression::None => Self::None,
            CliGlbCompression::Quantize => Self::Quantize,
            CliGlbCompression::Meshopt => Self::Meshopt,
        }
    }
}

#[derive(ValueEnum, Clone, Copy, Debug, PartialEq, Eq)]
enum CliBatchStaticMode {
    /// Disable static mesh batching (default).
    Off,
    /// Merge compatible static `TRIANGLES` primitives into world-space batches.
    Merge,
    /// Merge compatible static primitives while preserving nodes with explicit names or IDs.
    #[value(name = "preserve-ids")]
    PreserveIds,
}

impl From<CliBatchStaticMode> for three_live_compiler::BatchStaticMode {
    fn from(m: CliBatchStaticMode) -> Self {
        match m {
            CliBatchStaticMode::Off => Self::Off,
            CliBatchStaticMode::Merge => Self::Merge,
            CliBatchStaticMode::PreserveIds => Self::PreserveIds,
        }
    }
}

#[derive(ValueEnum, Clone, Copy, Debug, PartialEq)]
enum CliTextureFormat {
    /// Lossless adaptive-filtered PNG (opaque auto-stripped to RGB8/Gray8; default).
    Png,
    /// Core glTF 2.0 JPEG for opaque baseColor/emissive only (alpha/normal/ORM stay PNG).
    Jpeg,
    /// EXT_texture_webp (lossy color, lossless normal/ORM via cwebp/ffmpeg/magick).
    Webp,
    /// KHR_texture_basisu KTX2 (ETC1S color, UASTC+Zstd linear normal/ORM via toktx).
    Ktx2,
}

impl From<CliTextureFormat> for three_live_compiler::TextureFormat {
    fn from(f: CliTextureFormat) -> Self {
        match f {
            CliTextureFormat::Png => Self::Png,
            CliTextureFormat::Jpeg => Self::Jpeg,
            CliTextureFormat::Webp => Self::Webp,
            CliTextureFormat::Ktx2 => Self::Ktx2,
        }
    }
}

#[derive(ValueEnum, Clone, Copy, Debug, PartialEq)]
enum CliProceduralTextures {
    /// Embed procedural preset PBR maps as PNGs in the GLB (default).
    Embed,
    /// Omit preset PNGs, emit canonical `extras.xr.material` (`deferred: true`), and write average
    /// linear PBR fallback factors for lazy client-side synthesis.
    Defer,
}

impl From<CliProceduralTextures> for three_live_compiler::ProceduralTexturesMode {
    fn from(m: CliProceduralTextures) -> Self {
        match m {
            CliProceduralTextures::Embed => Self::Embed,
            CliProceduralTextures::Defer => Self::Defer,
        }
    }
}

#[derive(ValueEnum, Clone, Copy, Debug, PartialEq)]
enum DiagnosticFormat {
    Text,
    Json,
}

#[derive(ValueEnum, Clone, Copy, Debug, PartialEq)]
enum CliEngineKind {
    /// In-process pure-Rust Boa sandbox (zero deps; recommended for untrusted code).
    Boa,
    /// Warm persistent local Node.js/V8 worker (faster JIT for trusted local authoring).
    Node,
}

impl From<CliEngineKind> for three_live_compiler::JsEngineKind {
    fn from(e: CliEngineKind) -> Self {
        match e {
            CliEngineKind::Boa => Self::Boa,
            CliEngineKind::Node => Self::Node,
        }
    }
}

#[derive(ValueEnum, Clone, Copy, Debug, PartialEq)]
enum CliLimitsProfile {
    /// Strict untrusted/mobile AR sandbox defaults (SECURITY_3D_*).
    Strict,
    /// Relaxed ceiling for local web-targeted scene authoring.
    Web,
    /// Generous ceiling for large multi-room architectural/CAD scenes.
    Studio,
}

impl From<CliLimitsProfile> for three_live_compiler::LimitsProfile {
    fn from(p: CliLimitsProfile) -> Self {
        match p {
            CliLimitsProfile::Strict => Self::Strict,
            CliLimitsProfile::Web => Self::Web,
            CliLimitsProfile::Studio => Self::Studio,
        }
    }
}

/// Operator-controlled compiler limit overrides (applied across CLI commands and MCP server).
///
/// Precedence: `CLI --max-*` > `THREE_LIVE_MAX_*` env > `CLI --limits-profile` >
/// `THREE_LIVE_LIMITS_PROFILE` env > `strict`.
#[derive(Args, Clone, Debug, Default)]
struct LimitsArgs {
    /// Preset quota profile [env: THREE_LIVE_LIMITS_PROFILE]
    #[arg(long, global = true, value_enum, value_name = "PROFILE")]
    limits_profile: Option<CliLimitsProfile>,

    /// Max script execution wall time in ms [env: THREE_LIVE_MAX_EXEC_MS]
    #[arg(long, global = true, value_name = "MS")]
    max_exec_ms: Option<u64>,

    /// Max GLB/USDZ transcode wall time in ms [env: THREE_LIVE_MAX_TRANSCODE_MS]
    #[arg(long, global = true, value_name = "MS")]
    max_transcode_ms: Option<u64>,

    /// Max Boa loop iterations per call frame [env: THREE_LIVE_MAX_LOOP_ITERATIONS]
    #[arg(long, global = true, value_name = "N")]
    max_loop_iterations: Option<u64>,

    /// Max JS call recursion depth [env: THREE_LIVE_MAX_RECURSION]
    #[arg(long, global = true, value_name = "N")]
    max_recursion: Option<usize>,

    /// Max JS operand stack size in KiB slots [env: THREE_LIVE_MAX_STACK_KB]
    #[arg(long, global = true, value_name = "KB")]
    max_stack_kb: Option<usize>,

    /// Max JS/native buffer & asset heap ceiling in MiB [env: THREE_LIVE_MAX_HEAP_MB]
    #[arg(long, global = true, value_name = "MB")]
    max_heap_mb: Option<usize>,

    /// Max total vertices per scene [env: THREE_LIVE_MAX_VERTICES]
    #[arg(long, global = true, value_name = "N")]
    max_vertices: Option<usize>,

    /// Max total triangle indices per scene [env: THREE_LIVE_MAX_INDICES]
    #[arg(long, global = true, value_name = "N")]
    max_indices: Option<usize>,

    /// Max meshes per scene (nodes cap is 4x) [env: THREE_LIVE_MAX_MESHES]
    #[arg(long, global = true, value_name = "N")]
    max_meshes: Option<usize>,

    /// Max unique textures per scene [env: THREE_LIVE_MAX_TEXTURES]
    #[arg(long, global = true, value_name = "N")]
    max_textures: Option<usize>,

    /// Max texture width/height in pixels [env: THREE_LIVE_MAX_TEXTURE_DIM]
    #[arg(long, global = true, value_name = "PX")]
    max_texture_dim: Option<u32>,

    /// Max input script size in KiB [env: THREE_LIVE_MAX_SCRIPT_KB]
    #[arg(long, global = true, value_name = "KB")]
    max_script_kb: Option<usize>,
}

impl LimitsArgs {
    fn resolve(&self) -> Result<three_live_compiler::CompilerLimits, String> {
        let mut lim = three_live_compiler::CompilerLimits::from_env_with_profile(
            self.limits_profile.map(Into::into),
        )?;
        fn nonzero<T: PartialEq + From<u8>>(flag: &str, v: T) -> Result<T, String> {
            if v == T::from(0) {
                return Err(format!("{} must be >= 1", flag));
            }
            Ok(v)
        }
        if let Some(v) = self.max_exec_ms {
            lim.execution_ceiling_ms = nonzero("--max-exec-ms", v)?;
        }
        if let Some(v) = self.max_transcode_ms {
            lim.transcode_ceiling_ms = nonzero("--max-transcode-ms", v)?;
        }
        if let Some(v) = self.max_loop_iterations {
            lim.loop_iteration_limit = nonzero("--max-loop-iterations", v)?;
        }
        if let Some(v) = self.max_recursion {
            lim.recursion_limit = nonzero("--max-recursion", v)?;
        }
        if let Some(v) = self.max_stack_kb {
            lim.stack_size_limit = nonzero("--max-stack-kb", v)?.saturating_mul(1024);
        }
        if let Some(v) = self.max_heap_mb {
            lim.max_heap_bytes = nonzero("--max-heap-mb", v)?.saturating_mul(1024 * 1024);
        }
        if let Some(v) = self.max_vertices {
            lim.max_vertices = nonzero("--max-vertices", v)?;
        }
        if let Some(v) = self.max_indices {
            lim.max_indices = nonzero("--max-indices", v)?;
        }
        if let Some(v) = self.max_meshes {
            lim.max_meshes = nonzero("--max-meshes", v)?;
        }
        if let Some(v) = self.max_textures {
            lim.max_textures = nonzero("--max-textures", v)?;
        }
        if let Some(v) = self.max_texture_dim {
            lim.max_texture_dimension = nonzero("--max-texture-dim", v)?;
        }
        if let Some(v) = self.max_script_kb {
            lim.max_script_bytes = nonzero("--max-script-kb", v)?.saturating_mul(1024);
        }
        Ok(lim)
    }
}

#[derive(Parser)]
#[command(name = "three-live-cli")]
#[command(about = "three-live toolkit: compile Three.js scripts and models to GLB, USDZ, or standalone HTML", long_about = None)]
struct Cli {
    /// JS execution engine: `boa` (default hardened sandbox for untrusted code) or `node`
    /// (warm local Node.js/V8 worker for faster trusted local authoring) [env: THREE_LIVE_ENGINE]
    #[arg(long, global = true, value_enum, value_name = "ENGINE")]
    engine: Option<CliEngineKind>,

    /// Path to the Node.js executable used with `--engine node` [env: THREE_LIVE_NODE_BIN]
    #[arg(long, global = true, value_name = "PATH")]
    node_bin: Option<String>,

    /// AI texture pack (`scene.textures.json`) used by every compile in this command, so
    /// `userData.xr.material.prompt` textures match the Web viewer.
    #[arg(long, global = true, value_name = "PACK")]
    texture_pack: Option<PathBuf>,

    /// Operator-approved directory of GLB files (and optional `catalog.json`) used to resolve
    /// `userData.asset = { id, fit, anchor, variant, materialOverrides }` placeholders across
    /// `validate`, `convert`, `render`, and `mcp` [env: THREE_LIVE_ASSET_DIR]
    #[arg(long, global = true, value_name = "DIR")]
    asset_dir: Option<PathBuf>,

    #[command(flatten)]
    limits: LimitsArgs,

    #[command(subcommand)]
    command: Commands,
}

#[derive(Subcommand)]
enum Commands {
    /// Convert a Three.js scene script, HTML file, or GLB into GLB, USDZ, or standalone offline HTML
    Convert {
        /// Input file path (.js script, .html page, or .glb model)
        input: PathBuf,

        /// Output file path (defaults to <input>.<format>; .html/.htm selects standalone HTML)
        #[arg(short, long)]
        output: Option<PathBuf>,

        /// Target output format (glb, usdz, or html)
        #[arg(short, long, value_enum)]
        format: Option<Format>,

        /// Skip baking `animate(t)` / `scene.userData.animate` into glTF animation tracks
        #[arg(long)]
        no_bake_animations: bool,

        /// GLB geometry compression mode (none, quantize, or meshopt)
        #[arg(long, value_enum, default_value_t = CliGlbCompression::None)]
        compress: CliGlbCompression,

        /// Embedded GLB texture encoding format (png, jpeg, webp, or ktx2)
        #[arg(long, value_enum, default_value_t = CliTextureFormat::Png)]
        texture_format: CliTextureFormat,

        /// Lossy quality (1..=100) for color textures when --texture-format=jpeg|webp|ktx2
        #[arg(long, default_value_t = 85, value_parser = clap::value_parser!(u8).range(1..=100))]
        texture_quality: u8,

        /// Inline runtime/plugins and scene payload into a self-contained offline HTML file
        /// (enabled by default for `-o *.html`/`.htm` and `--format=html`; selects HTML format
        /// when `-o`/`--format` are omitted)
        #[arg(long)]
        standalone: bool,

        /// Web renderer bundle for HTML export (webgpu or webgl; default: webgpu)
        #[arg(long, value_enum)]
        renderer: Option<CliHtmlRenderer>,

        /// Comma-separated sidecar plugin slugs to inline in HTML export
        /// (e.g. `lighting,mirrors,walkthrough` -> `three-live-<name>.min.js`)
        #[arg(long, value_delimiter = ',')]
        plugins: Option<Vec<String>>,

        /// Directory containing built `three-live*.min.js` bundles for HTML export
        /// [env: THREE_LIVE_DIST_DIR]
        #[arg(long, value_name = "DIR")]
        dist_dir: Option<PathBuf>,

        /// Custom HTML template using strict placeholder tokens (`<!--THREE_LIVE_SCRIPTS-->`,
        /// `<!--THREE_LIVE_GLB_B64-->`, `<!--THREE_LIVE_BOOTSTRAP-->`, `<!--THREE_LIVE_SOURCE-->`,
        /// `{{TITLE}}`, `{{VIEWER_ATTRS}}`)
        #[arg(long, value_name = "FILE")]
        template: Option<PathBuf>,

        /// Document `<title>` for HTML export (defaults to input filename stem)
        #[arg(long)]
        title: Option<String>,

        /// Optional `<three-live mood="...">` attribute for HTML export
        #[arg(long)]
        mood: Option<String>,

        /// Optional `<three-live navigation="...">` mode for HTML export
        #[arg(long, value_enum)]
        navigation: Option<CliHtmlNavigation>,

        /// Optional `<three-live layers-ui="...">` panel for HTML export
        /// (`--layers-ui` or `--layers-ui="top-right collapsed"`)
        #[arg(
            long,
            num_args = 0..=1,
            require_equals = true,
            default_missing_value = "",
            value_name = "OPTIONS"
        )]
        layers_ui: Option<String>,

        /// Scene payload mode for HTML export (`glb` or `script`; default: glb)
        #[arg(long, value_enum)]
        embed_source: Option<CliHtmlEmbedSource>,

        /// Opt-in static mesh batching: `--batch-static` (or `=merge`) or `=preserve-ids`
        #[arg(
            long,
            value_enum,
            num_args = 0..=1,
            require_equals = true,
            default_missing_value = "merge",
            value_name = "MODE"
        )]
        batch_static: Option<CliBatchStaticMode>,

        /// Procedural preset texture mode for GLB/HTML output (`embed` or `defer`; defaults to
        /// `embed` for scripts/USDZ and preserves existing deferred materials on `.glb` inputs)
        #[arg(long, value_enum)]
        procedural_textures: Option<CliProceduralTextures>,
    },

    /// Validate a Three.js script (.js), HTML document (.html), or binary glTF (.glb) and report
    /// compiler/schema/spatial/a11y diagnostics (TL100–TL606)
    Validate {
        /// Input JavaScript (.js), HTML (.html), or binary glTF (.glb) file path
        input: PathBuf,

        /// Output structured JSON diagnostics report
        #[arg(long)]
        json: bool,

        /// Diagnostic output format (text or json)
        #[arg(long, value_enum, default_value_t = DiagnosticFormat::Text)]
        diagnostic_format: DiagnosticFormat,
    },

    /// Measure world-space AABB gaps, exact surface clearance, datum alignment, and grounding
    /// between nodes in a .js, .html, or .glb scene
    Measure {
        /// Input JavaScript (.js), HTML (.html), or binary glTF (.glb) file path
        input: PathBuf,

        /// Source node name, unique substring, or #<index>
        #[arg(long, value_name = "NODE")]
        from: Option<String>,

        /// Target node name, unique substring, or #<index> (requires --from)
        #[arg(long, value_name = "NODE")]
        to: Option<String>,

        /// Return the K nearest non-overlapping-hierarchy named nodes to --from
        #[arg(long, value_name = "N")]
        nearest: Option<usize>,

        /// Measure only the target node's own mesh instead of aggregating its descendant subtree
        #[arg(long)]
        no_subtree: bool,

        /// Include hidden nodes (visible == false or hidden ancestor)
        #[arg(long)]
        include_hidden: bool,

        /// Contact, grounding, and datum-alignment tolerance in meters
        #[arg(long, default_value_t = three_live_compiler::DEFAULT_MEASURE_TOLERANCE_M, value_name = "METERS")]
        tolerance: f64,

        /// Skip exact triangle-to-triangle BVH surface clearance (AABB metrics only)
        #[arg(long)]
        aabb_only: bool,

        /// List all geometry-bearing nodes with world AABB and grounding
        #[arg(long)]
        list_nodes: bool,

        /// Output structured JSON measurement report
        #[arg(long)]
        json: bool,
    },

    /// Inspect a binary 3D container (GLB or USDZ)
    Info {
        /// Input file path (.glb or .usdz)
        input: PathBuf,
    },

    /// Render a Three.js script, HTML page, or GLB headlessly to a PNG contact sheet or GIF89a
    /// turntable
    Render {
        /// Input file path (.js, .html, or .glb)
        input: PathBuf,

        /// Output image file path (.png or .gif)
        #[arg(short, long)]
        output: Option<PathBuf>,

        /// Viewport layout (camera, front, back, top, right, left, iso, or quad)
        #[arg(long, value_enum, default_value_t = CliViewMode::Quad)]
        view: CliViewMode,

        /// Output image width in pixels (defaults to 1024 for quad, 512 for single view)
        #[arg(long)]
        width: Option<u32>,

        /// Output image height in pixels (defaults to 1024 for quad, 512 for single view)
        #[arg(long)]
        height: Option<u32>,

        /// Supersample multiplier applied to the default viewport dimensions (e.g. 2 or 4;
        /// overridden by explicit --width / --height; clamped to even dims <= 4096)
        #[arg(long)]
        scale: Option<f64>,

        /// Draw 1.0m / 0.25m reference ground grid and X/Y/Z origin axes
        #[arg(long)]
        grid: bool,

        /// Draw 3D AABB wireframes and 2D node name callouts
        #[arg(long)]
        annotations: bool,

        /// Render a 360-degree turntable orbit around the scene
        #[arg(long)]
        turntable: bool,

        /// Number of frames for temporal filmstrip or GIF animation
        #[arg(long)]
        frames: Option<usize>,

        /// Total duration in seconds for multi-frame capture
        #[arg(long, default_value_t = 2.0)]
        duration: f64,

        /// Optional interactive node name to trigger at t = 0
        #[arg(long)]
        trigger_select: Option<String>,

        /// Reference image to match (PNG/JPEG path or data:image/... URI). Writes a
        /// REFERENCE | RENDER | OVERLAY | SILHOUETTE DIFF sheet and prints silhouette metrics
        /// as JSON. `--view quad` is treated as `camera`; `--height` sets the panel height.
        #[arg(long)]
        reference: Option<String>,

        /// Clip world geometry with X > meters (architectural/CAD cutaway)
        #[arg(long, allow_hyphen_values = true)]
        clip_x: Option<f32>,

        /// Clip world geometry with X < meters
        #[arg(long, allow_hyphen_values = true)]
        clip_min_x: Option<f32>,

        /// Clip world geometry with Y > meters (e.g., `--view top --clip-y 1.2` for a plan cut)
        #[arg(long, allow_hyphen_values = true)]
        clip_y: Option<f32>,

        /// Clip world geometry with Y < meters
        #[arg(long, allow_hyphen_values = true)]
        clip_min_y: Option<f32>,

        /// Clip world geometry with Z > meters (architectural/CAD cutaway)
        #[arg(long, allow_hyphen_values = true)]
        clip_z: Option<f32>,

        /// Clip world geometry with Z < meters
        #[arg(long, allow_hyphen_values = true)]
        clip_min_z: Option<f32>,

        /// 6-plane world-space clip box `minX,minY,minZ,maxX,maxY,maxZ` in meters
        #[arg(long, allow_hyphen_values = true)]
        section_box: Option<String>,

        /// Comma-separated named groups/layers to render (e.g., `"Floor 1,Kitchen"`)
        #[arg(long)]
        layers: Option<String>,

        /// Explode assembly parts by factor in 0.0..=1.0 (matches `<three-live explode="...">`)
        #[arg(long)]
        explode: Option<f32>,

        /// Pose articulated robotics GLB joints before rendering, as comma-separated
        /// `joint_id=value` pairs (radians for revolute/continuous, meters for prismatic;
        /// e.g. `--joints shoulder_pan=0.5,elbow_flex=-0.8`)
        #[arg(long)]
        joints: Option<String>,

        /// Path to a `.tlrec` v1 robotics recording sidecar to replay on a robot GLB
        /// (omit to auto-detect an embedded GLB recording when present)
        #[arg(long)]
        recording: Option<PathBuf>,

        /// Timestamp in seconds at which to evaluate a robotics recording (`--recording` or
        /// embedded GLB recording) for a single-frame render
        #[arg(long)]
        time: Option<f64>,

        /// Time-of-day mood preset (dawn, morning, noon, golden-hour, dusk, night) or hour (0..24)
        #[arg(long, alias = "time-of-day")]
        mood: Option<String>,

        /// Compass sun azimuth in degrees for `--mood` lighting (default 145)
        #[arg(long, default_value_t = 145.0)]
        sun_azimuth: f64,

        /// Daylight-dependent lamp switching mode (auto, all-punctual, on, off)
        #[arg(long, default_value = "auto")]
        daylight_lamps: String,

        /// Explode layout mode (`radial`, `axial-x`, `axial-y`, `axial-z`, `hierarchical`)
        #[arg(long, default_value = "radial")]
        explode_mode: String,

        /// Multiplier (`0..10`) applied to exploded part travel distances
        #[arg(long, default_value_t = 1.5)]
        explode_scale: f32,

        /// Declarative rendering quality preset (auto, low, medium, high, ultra)
        #[arg(long, default_value = "auto")]
        quality: String,
    },

    /// Simulate interactive KHR_interactivity, orbit/explode, and xr-live-sim scenarios at 60 Hz
    Sim {
        /// Input file path (.js, .html, or .glb)
        input: PathBuf,

        /// Simulation duration in seconds (default 2.0s)
        #[arg(long, default_value_t = 2.0)]
        duration: f64,

        /// JSON array of timed actions (e.g. '[{"at":0.2,"type":"select","target":"crystal"}]')
        #[arg(long, default_value = "[]")]
        actions: String,

        /// Comma-separated 60Hz tick indices to render into --output-strip (e.g. "0,12,60,120")
        #[arg(long)]
        snapshot_frames: Option<String>,

        /// Optional output path for a keyframe filmstrip PNG or animated GIF
        #[arg(long)]
        output_strip: Option<PathBuf>,

        /// Output structured JSON simulation report
        #[arg(long)]
        json: bool,
    },

    /// Start a Model Context Protocol (MCP) server over stdio for AI coding agents
    Mcp,

    /// Validate a Three.js scene script and print a web playground link to open it on any
    /// device (optionally as a terminal QR code to scan with a phone)
    Link {
        /// Input JavaScript (.js) scene script
        input: PathBuf,

        /// Also print the link as a QR code in the terminal
        #[arg(long)]
        qr: bool,

        /// Playground page the link opens
        #[arg(long, default_value = three_live_compiler::scene_link::DEFAULT_PLAYGROUND_URL)]
        base: String,

        /// Output a structured JSON report instead of text
        #[arg(long)]
        json: bool,
    },

    /// Play a scene closed-loop, step by step, like a reinforcement-learning environment
    /// (the CLI form of the three_live_gym_* MCP tools)
    Gym {
        #[command(subcommand)]
        command: GymCommands,
    },

    /// AI textures: bake texture packs for `userData.xr.material.prompt`
    Textures {
        #[command(subcommand)]
        command: TextureCommands,
    },

    /// Reconstruct a Three.js scene script from a reference image (PNG/JPEG/WebP file, data URI,
    /// or https:// URL) via an OpenAI-compatible Chat Completions endpoint, with automatic
    /// sandbox + spatial linter (TL100-TL402) repair
    FromImage {
        /// Input image path (.png, .jpg, .webp), data:image/...;base64 URI, or https:// URL
        input: String,

        /// Optional output path (.js) to write the generated Three.js script
        #[arg(short, long)]
        output: Option<PathBuf>,

        /// Optional output path (.glb) to also compile the generated scene to binary glTF 2.0
        #[arg(long)]
        glb: Option<PathBuf>,

        /// Optional output path (.usdz) to also compile the generated scene to Apple USDZ
        #[arg(long)]
        usdz: Option<PathBuf>,

        /// Optional output path (.png) to also render a reference comparison sheet (or 4-up
        /// contact sheet)
        #[arg(long)]
        render: Option<PathBuf>,

        /// Optional natural-language instructions (e.g. "Focus on the desk and lamp, make the lamp
        /// grabbable")
        #[arg(long, default_value = "")]
        prompt: String,

        /// Optional path to a JSON file containing metric spatial priors (`AISpatialPriors`)
        #[arg(long)]
        priors: Option<PathBuf>,

        /// OpenAI-compatible Chat Completions endpoint URL (defaults to THREE_LIVE_AI_ENDPOINT or https://api.openai.com/v1/chat/completions)
        #[arg(long)]
        ai_endpoint: Option<String>,

        /// Vision-capable model identifier (defaults to THREE_LIVE_AI_MODEL or gpt-4o-mini)
        #[arg(long)]
        ai_model: Option<String>,

        /// Maximum error/warning repair turns after the initial draft (0..5)
        #[arg(long, default_value_t = 1)]
        max_repairs: usize,

        /// Closed-loop rendered 50/50 overlay + 4-up visual critique passes (0..5)
        #[arg(long, default_value_t = 0)]
        visual_turns: usize,

        /// Omit the 512x512 4-up orthographic/iso depth-check sheet during --visual-turns
        #[arg(long)]
        no_quad_view: bool,

        /// Optional directory to save step_XX.js, step_XX_cmp.png, and step_XX_quad.png per turn
        #[arg(long)]
        save_steps: Option<PathBuf>,

        /// Output a structured JSON report instead of plain text
        #[arg(long)]
        json: bool,
    },
}

#[derive(Subcommand)]
enum TextureCommands {
    /// Generate the AI textures a scene asks for (`userData.xr.material.prompt`) through an
    /// OpenAI-compatible Images endpoint and save them in a texture pack
    Bake {
        /// Three.js scene script (.js)
        input: PathBuf,

        /// Texture pack to write (defaults to <input>.textures.json; extended if it exists)
        #[arg(short, long)]
        output: Option<PathBuf>,

        /// Regenerate textures even when the pack already has them
        #[arg(long)]
        force: bool,

        /// Only textures used by these node names (comma-separated)
        #[arg(long, value_delimiter = ',')]
        only: Vec<String>,

        /// Also export the textured scene to binary glTF 2.0
        #[arg(long)]
        glb: Option<PathBuf>,

        /// Also export the textured scene to Apple USDZ
        #[arg(long)]
        usdz: Option<PathBuf>,

        /// Also render a 4-up PNG of the textured scene
        #[arg(long)]
        render: Option<PathBuf>,

        /// OpenAI-compatible Images endpoint (defaults to THREE_LIVE_AI_IMAGE_ENDPOINT)
        #[arg(long)]
        ai_image_endpoint: Option<String>,

        /// Image model (defaults to THREE_LIVE_AI_IMAGE_MODEL)
        #[arg(long)]
        ai_image_model: Option<String>,

        /// Output a structured JSON report instead of plain text
        #[arg(long)]
        json: bool,
    },
}

#[derive(Subcommand)]
enum GymCommands {
    /// Start an episode, save it to a session file, and print the t = 0 observation as JSON
    Reset {
        /// Input file path (.js, .html, or .glb)
        input: PathBuf,

        /// Session file to create (holds the scene and every step, so each call can resume)
        #[arg(long)]
        session: PathBuf,

        /// Only report these node names (comma-separated; default all, at most 64)
        #[arg(long, value_delimiter = ',')]
        watch: Vec<String>,

        #[command(flatten)]
        frame: GymFrameArgs,
    },

    /// Apply actions, advance the simulation, print the observation as JSON, and record the
    /// step in the session file
    Step {
        /// Session file from `gym reset`
        #[arg(long)]
        session: PathBuf,

        /// JSON array of actions; `at` is a delay in seconds from the start of this step
        /// (e.g. '[{"type":"moveCharacter","direction":[1,0,0],"jump":true}]')
        #[arg(long, default_value = "[]")]
        actions: String,

        /// 60 Hz ticks to advance (1..600)
        #[arg(long, default_value_t = 30)]
        ticks: usize,

        /// Override the session's watch list for this observation (comma-separated)
        #[arg(long, value_delimiter = ',')]
        watch: Option<Vec<String>>,

        #[command(flatten)]
        frame: GymFrameArgs,
    },

    /// Interactive mode: print the t = 0 observation, then read one JSON step per stdin line
    /// ({"actions": [...], "ticks": 30, "watch": [...], "frame": "out.png"}) and print one
    /// observation (or {"error": ...}) per line
    Play {
        /// Input file path (.js, .html, or .glb)
        input: PathBuf,

        /// Only report these node names (comma-separated; default all, at most 64)
        #[arg(long, value_delimiter = ',')]
        watch: Vec<String>,

        /// Viewport for per-step "frame" renders
        #[arg(long, value_enum, default_value_t = CliViewMode::Camera)]
        view: CliViewMode,

        /// Frame width in pixels
        #[arg(long, default_value_t = 384)]
        width: u32,

        /// Frame height in pixels
        #[arg(long, default_value_t = 288)]
        height: u32,
    },
}

#[derive(Args)]
struct GymFrameArgs {
    /// Also render the observation to this PNG file
    #[arg(long)]
    frame: Option<PathBuf>,

    /// Viewport for --frame
    #[arg(long, value_enum, default_value_t = CliViewMode::Camera)]
    view: CliViewMode,

    /// Frame width in pixels
    #[arg(long, default_value_t = 384)]
    width: u32,

    /// Frame height in pixels
    #[arg(long, default_value_t = 288)]
    height: u32,
}

impl GymFrameArgs {
    fn options(&self, watch: Vec<String>) -> GymObserveOptions {
        GymObserveOptions {
            watch,
            frame: self.frame.as_ref().map(|_| gym_frame_spec(self.view, self.width, self.height)),
        }
    }
}

fn gym_frame_spec(view: CliViewMode, width: u32, height: u32) -> (RenderViewMode, u32, u32) {
    (view.into(), width.clamp(64, 2048), height.clamp(64, 2048))
}

fn gym_fail(message: impl std::fmt::Display) -> ! {
    eprintln!("{}", message);
    std::process::exit(1);
}

/// Writes `out`'s frame (if any) to `frame_path` and returns the observation as JSON.
fn gym_output_json(
    out: GymStepOutput,
    frame_path: Option<&Path>,
) -> Result<serde_json::Value, String> {
    let mut value = serde_json::to_value(&out.observation).map_err(|e| e.to_string())?;
    if let (Some(png), Some(path)) = (out.frame_png, frame_path) {
        fs::write(path, &png).map_err(|e| format!("Error writing frame {:?}: {}", path, e))?;
        value["frame"] = serde_json::json!(path.to_string_lossy());
    }
    Ok(value)
}

/// Saves the session file atomically (write a sibling temp file, then rename).
fn gym_save_session(path: &Path, file: &GymEpisodeFile) -> Result<(), String> {
    let text = serde_json::to_string(file).map_err(|e| e.to_string())?;
    let mut tmp = path.as_os_str().to_owned();
    tmp.push(".tmp");
    let tmp = PathBuf::from(tmp);
    fs::write(&tmp, text).map_err(|e| format!("Error writing session {:?}: {}", tmp, e))?;
    fs::rename(&tmp, path).map_err(|e| format!("Error saving session {:?}: {}", path, e))
}

fn gym_read_input(input: &Path) -> (Vec<u8>, bool) {
    let bytes = fs::read(input)
        .unwrap_or_else(|e| gym_fail(format!("Error reading input file {:?}: {}", input, e)));
    let is_glb = bytes.len() >= 4 && &bytes[0..4] == b"glTF";
    (bytes, is_glb)
}

fn run_gym(command: GymCommands) {
    match command {
        GymCommands::Reset { input, session, watch, frame } => {
            let (bytes, is_glb) = gym_read_input(&input);
            let file = GymEpisodeFile::new(
                &bytes,
                is_glb,
                Some(input.to_string_lossy().to_string()),
                watch.clone(),
            )
            .unwrap_or_else(|e| gym_fail(e));
            let (_, out) = GymSession::reset(&bytes, is_glb, &frame.options(watch))
                .unwrap_or_else(|e| gym_fail(format!("Simulation error: {}", e)));
            let value =
                gym_output_json(out, frame.frame.as_deref()).unwrap_or_else(|e| gym_fail(e));
            gym_save_session(&session, &file).unwrap_or_else(|e| gym_fail(e));
            println!("{}", serde_json::to_string_pretty(&value).unwrap_or_default());
        }
        GymCommands::Step { session, actions, ticks, watch, frame } => {
            let text = fs::read_to_string(&session).unwrap_or_else(|e| {
                gym_fail(format!(
                    "Error reading session {:?}: {} (create one with `three-live-cli gym reset`)",
                    session, e
                ))
            });
            let mut file = GymEpisodeFile::from_json(&text).unwrap_or_else(|e| gym_fail(e));
            let actions: Vec<SimAction> = serde_json::from_str(&actions)
                .unwrap_or_else(|e| gym_fail(format!("Error parsing --actions JSON: {}", e)));
            let watch = watch.unwrap_or_else(|| file.watch.clone());
            let quiet = GymObserveOptions { watch: watch.clone(), frame: None };
            let (mut sim, _) = file.replay(&quiet).unwrap_or_else(|e| gym_fail(e));
            let out =
                sim.step(&actions, ticks, &frame.options(watch)).unwrap_or_else(|e| gym_fail(e));
            let value =
                gym_output_json(out, frame.frame.as_deref()).unwrap_or_else(|e| gym_fail(e));
            file.steps.push(GymRecordedStep { actions, ticks });
            gym_save_session(&session, &file).unwrap_or_else(|e| gym_fail(e));
            println!("{}", serde_json::to_string_pretty(&value).unwrap_or_default());
        }
        GymCommands::Play { input, watch, view, width, height } => {
            let (bytes, is_glb) = gym_read_input(&input);
            let base = GymObserveOptions { watch: watch.clone(), frame: None };
            let (mut sim, out) = GymSession::reset(&bytes, is_glb, &base)
                .unwrap_or_else(|e| gym_fail(format!("Simulation error: {}", e)));
            let stdout = std::io::stdout();
            let mut w = stdout.lock();
            let emit = |w: &mut std::io::StdoutLock<'_>, v: serde_json::Value| {
                let _ = writeln!(w, "{}", v);
                let _ = w.flush();
            };
            emit(&mut w, gym_output_json(out, None).unwrap_or_else(|e| gym_fail(e)));
            for line in std::io::stdin().lock().lines() {
                let Ok(line) = line else { break };
                if line.trim().is_empty() {
                    continue;
                }
                let result = (|| -> Result<serde_json::Value, String> {
                    let req: serde_json::Value =
                        serde_json::from_str(&line).map_err(|e| format!("Invalid JSON: {}", e))?;
                    let actions: Vec<SimAction> = match req.get("actions") {
                        None | Some(serde_json::Value::Null) => Vec::new(),
                        Some(v) => serde_json::from_value(v.clone())
                            .map_err(|e| format!("Invalid `actions`: {}", e))?,
                    };
                    let ticks = match req.get("ticks") {
                        None | Some(serde_json::Value::Null) => 30,
                        Some(v) => v
                            .as_u64()
                            .ok_or_else(|| "`ticks` must be a positive integer.".to_string())?
                            as usize,
                    };
                    let watch = match req.get("watch").and_then(|v| v.as_array()) {
                        Some(a) => {
                            a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect()
                        }
                        None => watch.clone(),
                    };
                    let frame_path = req.get("frame").and_then(|v| v.as_str()).map(PathBuf::from);
                    let opts = GymObserveOptions {
                        watch,
                        frame: frame_path.as_ref().map(|_| gym_frame_spec(view, width, height)),
                    };
                    let out = sim.step(&actions, ticks, &opts)?;
                    gym_output_json(out, frame_path.as_deref())
                })();
                match result {
                    Ok(v) => emit(&mut w, v),
                    Err(e) => emit(&mut w, serde_json::json!({ "error": e })),
                }
            }
        }
    }
}

fn inspect_glb(input: &PathBuf, data: &[u8]) {
    if data.len() < 12 {
        eprintln!("Invalid GLB file (< 12 bytes)");
        return;
    }
    let version = u32::from_le_bytes([data[4], data[5], data[6], data[7]]);
    let length = u32::from_le_bytes([data[8], data[9], data[10], data[11]]);

    println!("GLB Container Info ({:?}):", input);
    println!("  Version: {}", version);
    println!("  Header Length: {} bytes", length);
    println!("  Actual File Size: {} bytes", data.len());

    let mut offset = 12usize;
    let mut chunk_idx = 0usize;
    while let Some(header_end) = offset.checked_add(8) {
        if header_end > data.len() {
            break;
        }
        let chunk_len = u32::from_le_bytes([
            data[offset],
            data[offset + 1],
            data[offset + 2],
            data[offset + 3],
        ]) as usize;
        let chunk_type = u32::from_le_bytes([
            data[offset + 4],
            data[offset + 5],
            data[offset + 6],
            data[offset + 7],
        ]);
        let type_str = match chunk_type {
            0x4E4F534A => "JSON",
            0x004E4942 => "BIN",
            _ => "UNKNOWN",
        };
        println!("  Chunk [{}]: Type={}, Length={} bytes", chunk_idx, type_str, chunk_len);
        let Some(next_offset) = header_end.checked_add(chunk_len) else {
            break;
        };
        if next_offset > data.len() {
            break;
        }
        offset = next_offset;
        chunk_idx += 1;
    }
}

fn inspect_usdz(input: &PathBuf, data: &[u8]) {
    println!("USDZ (ZIP) Archive Info ({:?}):", input);
    println!("  Archive Size: {} bytes", data.len());

    let mut offset = 0usize;
    let mut entry_idx = 0usize;
    let mut all_aligned = true;

    while let Some(header_end) = offset.checked_add(30) {
        if header_end > data.len() {
            break;
        }
        let sig = u32::from_le_bytes([
            data[offset],
            data[offset + 1],
            data[offset + 2],
            data[offset + 3],
        ]);
        if sig != 0x04034B50 {
            break;
        }

        let comp_method = u16::from_le_bytes([data[offset + 8], data[offset + 9]]);
        let comp_size = u32::from_le_bytes([
            data[offset + 18],
            data[offset + 19],
            data[offset + 20],
            data[offset + 21],
        ]) as usize;
        let uncomp_size = u32::from_le_bytes([
            data[offset + 22],
            data[offset + 23],
            data[offset + 24],
            data[offset + 25],
        ]) as usize;
        let fn_len = u16::from_le_bytes([data[offset + 26], data[offset + 27]]) as usize;
        let extra_len = u16::from_le_bytes([data[offset + 28], data[offset + 29]]) as usize;

        let Some(fn_end) = header_end.checked_add(fn_len) else {
            break;
        };
        let filename = if fn_end <= data.len() {
            String::from_utf8_lossy(&data[header_end..fn_end]).to_string()
        } else {
            "<corrupt>".to_string()
        };

        let Some(payload_offset) = fn_end.checked_add(extra_len) else {
            break;
        };
        let Some(next_offset) = payload_offset.checked_add(comp_size) else {
            break;
        };
        if next_offset > data.len() {
            break;
        }

        let is_aligned = payload_offset % 64 == 0;
        if !is_aligned {
            all_aligned = false;
        }

        println!(
            "  Entry [{}]: {:?}, Size: {} B (Method: {}), Payload Offset: {} (64B Aligned: {})",
            entry_idx,
            filename,
            uncomp_size,
            if comp_method == 0 { "Store (0)" } else { "Compressed" },
            payload_offset,
            if is_aligned { "YES" } else { "NO ⚠️" }
        );

        offset = next_offset;
        entry_idx += 1;
    }

    println!("  Total Entries: {}", entry_idx);
    println!(
        "  Apple RealityKit 64-byte alignment: {}",
        if all_aligned { "VALID ✅" } else { "INVALID ❌" }
    );
}

fn main() {
    let cli = Cli::parse();
    let engine_kind = match cli.engine {
        Some(e) => e.into(),
        None => three_live_compiler::JsEngineKind::from_env().unwrap_or_else(|e| {
            eprintln!("Error in JS engine config: {}", e);
            std::process::exit(2);
        }),
    };
    let limits = cli.limits.resolve().unwrap_or_else(|e| {
        eprintln!("Error in compiler limits: {}", e);
        std::process::exit(2);
    });
    let asset_dir = cli.asset_dir.clone().or_else(|| {
        std::env::var_os("THREE_LIVE_ASSET_DIR").filter(|s| !s.is_empty()).map(PathBuf::from)
    });
    if let Some(ref dir) = asset_dir {
        if !dir.is_dir() {
            eprintln!(
                "Error in --asset-dir / THREE_LIVE_ASSET_DIR: {:?} is not an existing directory",
                dir
            );
            std::process::exit(2);
        }
    }
    three_live_compiler::set_default_engine_kind(engine_kind);
    three_live_compiler::set_default_node_bin(cli.node_bin.clone());
    three_live_compiler::set_default_limits(limits);
    three_live_compiler::set_default_asset_dir(asset_dir.clone());
    let pack = cli.texture_pack.as_ref().map(|p| {
        let text = fs::read_to_string(p).unwrap_or_else(|e| {
            eprintln!("Error reading --texture-pack {:?}: {}", p, e);
            std::process::exit(1);
        });
        std::sync::Arc::new(
            three_live_compiler::ai_texture::TexturePack::from_json_str(&text).unwrap_or_else(
                |e| {
                    eprintln!("Error in --texture-pack {:?}: {}", p, e);
                    std::process::exit(1);
                },
            ),
        )
    });
    let _ = three_live_compiler::with_engine_kind(engine_kind, || {
        three_live_compiler::with_node_bin(cli.node_bin.clone(), || {
            three_live_compiler::with_limits(limits, || {
                three_live_compiler::with_asset_dir(asset_dir, || {
                    three_live_compiler::ai_texture::with_texture_pack(pack, || run(cli.command))
                })
            })
        })
    });
    three_live_compiler::clear_thread_local_engine();
}

fn run_textures(command: TextureCommands) {
    use three_live_compiler::ai_texture::{
        bake_textures, generate_texture_http, with_texture_pack, BakeOptions, TexturePack,
    };
    let TextureCommands::Bake {
        input,
        output,
        force,
        only,
        glb,
        usdz,
        render,
        ai_image_endpoint,
        ai_image_model,
        json,
    } = command;
    let script = fs::read_to_string(&input).unwrap_or_else(|e| {
        eprintln!("Error reading {:?}: {}", input, e);
        std::process::exit(1);
    });
    let out_path = output.unwrap_or_else(|| input.with_extension("textures.json"));
    let mut pack = if out_path.exists() {
        let text = fs::read_to_string(&out_path).unwrap_or_default();
        TexturePack::from_json_str(&text).unwrap_or_else(|e| {
            eprintln!("Error in existing pack {:?}: {}", out_path, e);
            std::process::exit(1);
        })
    } else {
        TexturePack::default()
    };
    let env = |k: &str| std::env::var(k).ok().filter(|s| !s.trim().is_empty());
    let endpoint = ai_image_endpoint
        .filter(|s| !s.trim().is_empty())
        .or_else(|| env("THREE_LIVE_AI_IMAGE_ENDPOINT"));
    let model = ai_image_model
        .filter(|s| !s.trim().is_empty())
        .or_else(|| env("THREE_LIVE_AI_IMAGE_MODEL"));
    let api_key = env("THREE_LIVE_AI_KEY").or_else(|| env("OPENAI_API_KEY"));
    let opts = BakeOptions { force, only };
    let report = bake_textures(&script, &mut pack, &opts, |spec| {
        let ep = endpoint.as_deref().ok_or_else(|| {
            "no image endpoint: pass --ai-image-endpoint or set THREE_LIVE_AI_IMAGE_ENDPOINT"
                .to_string()
        })?;
        let img = generate_texture_http(ep, api_key.as_deref(), model.as_deref(), spec)?;
        let mut prov = serde_json::json!({"provider": "openai-images"});
        if let Some(m) = model.as_deref() {
            prov["model"] = serde_json::json!(m);
        }
        Ok((img, prov))
    })
    .unwrap_or_else(|e| {
        eprintln!("textures bake: {}", e);
        std::process::exit(1);
    });
    if !report.generated.is_empty() || !out_path.exists() {
        let text = pack
            .to_json()
            .map(|v| serde_json::to_string_pretty(&v).unwrap_or_default())
            .unwrap_or_else(|e| {
                eprintln!("textures bake: {}", e);
                std::process::exit(1);
            });
        if let Err(e) = fs::write(&out_path, text) {
            eprintln!("Error writing {:?}: {}", out_path, e);
            std::process::exit(1);
        }
    }
    let rc = std::sync::Arc::new(pack);
    let exports = || -> Result<(), String> {
        if let Some(p) = &glb {
            fs::write(p, transcode_three_to_glb(&script)?).map_err(|e| e.to_string())?;
        }
        if let Some(p) = &usdz {
            fs::write(p, transcode_three_to_usdz(&script)?).map_err(|e| e.to_string())?;
        }
        if let Some(p) = &render {
            let scene = three_live_compiler::validate_three_script(&script)?;
            let opts = three_live_compiler::render::RenderOptions {
                width: 768,
                height: 768,
                view: RenderViewMode::Quad,
                show_grid: true,
                show_annotations: true,
                label_override: None,
                ..Default::default()
            };
            let (w, h, rgba) = three_live_compiler::render::render_scene_rgba(&scene, &opts);
            let png = three_live_compiler::render::encode_png_rgba_compressed(w, h, &rgba)?;
            fs::write(p, png).map_err(|e| e.to_string())?;
        }
        Ok(())
    };
    if let (Err(e), _) = with_texture_pack(Some(rc), exports) {
        eprintln!("textures bake: export failed: {}", e);
        std::process::exit(1);
    }
    if json {
        let mut v = serde_json::to_value(&report).unwrap_or_default();
        v["pack"] = serde_json::json!(out_path.display().to_string());
        println!("{}", serde_json::to_string_pretty(&v).unwrap_or_default());
    } else {
        for t in &report.generated {
            println!(
                "generated  {}  {:?} ({} px) → {}",
                t.key,
                t.prompt,
                t.size,
                t.meshes.join(", ")
            );
        }
        for t in &report.reused {
            println!("reused     {}  {:?}", t.key, t.prompt);
        }
        for t in &report.failed {
            eprintln!("failed     {}  {:?}: {}", t.key, t.prompt, t.error.as_deref().unwrap_or(""));
        }
        println!("pack: {}", out_path.display());
    }
    if !report.failed.is_empty() {
        std::process::exit(2);
    }
}

fn run(command: Commands) {
    match command {
        Commands::Textures { command } => run_textures(command),
        Commands::Convert {
            input,
            output,
            format,
            no_bake_animations,
            compress,
            texture_format,
            texture_quality,
            standalone,
            renderer,
            plugins,
            dist_dir,
            template,
            title,
            mood,
            navigation,
            layers_ui,
            embed_source,
            batch_static,
            procedural_textures,
        } => {
            let glb_compression: three_live_compiler::GlbCompression = compress.into();
            let explicit_proc_mode: Option<three_live_compiler::ProceduralTexturesMode> =
                procedural_textures.map(Into::into);
            let proc_mode =
                explicit_proc_mode.unwrap_or(three_live_compiler::ProceduralTexturesMode::Embed);
            let batch_static_mode: three_live_compiler::BatchStaticMode =
                batch_static.map(Into::into).unwrap_or(three_live_compiler::BatchStaticMode::Off);
            let tex_opts = three_live_compiler::TextureCompressOptions {
                format: texture_format.into(),
                quality: texture_quality,
            };
            let maybe_reencode_textures = |glb: Vec<u8>, optimize_pngs: bool| -> (Vec<u8>, bool) {
                let mut cur = glb;
                let mut changed = false;
                if tex_opts.format != three_live_compiler::TextureFormat::Png {
                    match three_live_compiler::reencode_glb_textures(&cur, tex_opts) {
                        Ok((out, stats)) => {
                            if stats.converted > 0 {
                                changed = true;
                                eprintln!(
                                    "Textures ({:?} q={}): converted {}, kept original {}, {} -> {} bytes",
                                    tex_opts.format,
                                    tex_opts.quality,
                                    stats.converted,
                                    stats.kept_png,
                                    stats.bytes_before,
                                    stats.bytes_after
                                );
                            }
                            cur = out;
                        }
                        Err(err) => {
                            eprintln!("GLB texture compression error: {}", err);
                            std::process::exit(1);
                        }
                    }
                }
                // P1b-i pass-through: optimize opaque RGBA8->RGB8/Gray8 + adaptive 5-filter PNGs
                // (and migrate data:image/* URIs into BIN bufferViews) on raw .glb inputs and
                // --asset-dir composed GLBs, including PNGs retained alongside JPEG/WebP/KTX2
                // (such as MOZ_lightmap, lightMapMoods, normal, ORM, and translucent maps).
                if optimize_pngs {
                    let png_opts = three_live_compiler::TextureCompressOptions {
                        format: three_live_compiler::TextureFormat::Png,
                        quality: tex_opts.quality,
                    };
                    if let Ok((out, stats)) =
                        three_live_compiler::reencode_glb_textures(&cur, png_opts)
                    {
                        if stats.converted > 0 {
                            changed = true;
                            eprintln!(
                                "Textures (Png): optimized {}, kept {}, {} -> {} bytes",
                                stats.converted,
                                stats.kept_png,
                                stats.bytes_before,
                                stats.bytes_after
                            );
                            cur = out;
                        }
                    }
                }
                (cur, changed)
            };
            let maybe_materialize_deferred =
                |glb: Vec<u8>, force_embed: bool| -> (Vec<u8>, usize) {
                    if !(force_embed
                        || explicit_proc_mode
                            == Some(three_live_compiler::ProceduralTexturesMode::Embed))
                        || !three_live_compiler::glb_has_deferred_procedural_textures(&glb)
                    {
                        return (glb, 0);
                    }
                    let decoded = match three_live_compiler::decompress_meshopt_glb(&glb) {
                        Ok(b) => b,
                        Err(err) => {
                            eprintln!("GLB meshopt decompression error: {}", err);
                            std::process::exit(1);
                        }
                    };
                    match three_live_compiler::materialize_deferred_glb_textures(&decoded) {
                        Ok((out, count)) if count > 0 => (out, count),
                        Ok(_) => (glb, 0),
                        Err(err) => {
                            eprintln!("Procedural texture materialization error: {}", err);
                            std::process::exit(1);
                        }
                    }
                };
            let asset_dir = three_live_compiler::active_asset_dir();
            let input_bytes = match fs::read(&input) {
                Ok(b) => b,
                Err(e) => {
                    eprintln!("Error reading input file {:?}: {}", input, e);
                    std::process::exit(1);
                }
            };

            let is_input_glb = input_bytes.len() >= 4 && &input_bytes[0..4] == b"glTF";
            let is_glb_ext = input
                .extension()
                .and_then(|e| e.to_str())
                .is_some_and(|e| e.eq_ignore_ascii_case("glb"));

            // Determine target format
            let target_format = format.unwrap_or_else(|| {
                if let Some(ref out) = output {
                    if let Some(ext) = out.extension().and_then(|e| e.to_str()) {
                        if ext.eq_ignore_ascii_case("usdz") {
                            return Format::Usdz;
                        } else if ext.eq_ignore_ascii_case("glb") {
                            return Format::Glb;
                        } else if three_live_compiler::html_export::is_html_output_path(out) {
                            return Format::Html;
                        }
                    }
                }
                if standalone {
                    Format::Html
                } else if is_input_glb {
                    Format::Usdz
                } else {
                    Format::Glb
                }
            });

            if target_format != Format::Html
                && (standalone
                    || renderer.is_some()
                    || plugins.is_some()
                    || dist_dir.is_some()
                    || template.is_some()
                    || title.is_some()
                    || mood.is_some()
                    || navigation.is_some()
                    || layers_ui.is_some()
                    || embed_source.is_some())
            {
                eprintln!(
                    "Error: HTML export flags (--standalone, --renderer, --plugins, --dist-dir, --template, --title, --mood, --navigation, --layers-ui, --embed-source) can only be used with HTML output (-o *.html/.htm or --format=html)."
                );
                std::process::exit(2);
            }

            let html_prep = if target_format == Format::Html {
                use three_live_compiler::html_export::{
                    check_scripts_exist, default_title_from_path, resolve_dist_dir,
                    resolve_runtime_filenames, resolve_script_filenames, validate_template,
                    HtmlEmbedSource, HtmlExportOptions, HtmlRenderer,
                };
                let html_renderer: HtmlRenderer =
                    renderer.unwrap_or(CliHtmlRenderer::Webgpu).into();
                let embed_mode: HtmlEmbedSource =
                    embed_source.unwrap_or(CliHtmlEmbedSource::Glb).into();
                if (is_input_glb || is_glb_ext) && embed_mode == HtmlEmbedSource::Script {
                    eprintln!(
                        "Error: --embed-source=script cannot be used with a binary .glb input; use --embed-source=glb."
                    );
                    std::process::exit(1);
                }
                let plugin_list = match plugins {
                    None => Vec::new(),
                    Some(list) if list.is_empty() => {
                        eprintln!(
                            "HTML export plugin error: --plugins was provided with no valid plugin names (pass e.g. --plugins=lighting,walkthrough)."
                        );
                        std::process::exit(1);
                    }
                    Some(list) => list,
                };
                let custom_template = template.as_ref().map(|p| {
                    fs::read_to_string(p).unwrap_or_else(|e| {
                        eprintln!("Error reading --template {:?}: {}", p, e);
                        std::process::exit(1);
                    })
                });
                if let Some(ref tpl) = custom_template {
                    if let Err(err) = validate_template(tpl, embed_mode) {
                        eprintln!("HTML template error: {}", err);
                        std::process::exit(1);
                    }
                }
                let initial_scripts =
                    resolve_script_filenames(html_renderer, embed_mode, &plugin_list)
                        .unwrap_or_else(|err| {
                            eprintln!("HTML export plugin error: {}", err);
                            std::process::exit(1);
                        });
                let runtime_files = resolve_runtime_filenames(html_renderer, embed_mode);
                let resolved_dist = resolve_dist_dir(dist_dir.as_deref(), &runtime_files)
                    .unwrap_or_else(|err| {
                        eprintln!("HTML export dist-dir error: {}", err);
                        std::process::exit(1);
                    });
                // Fail fast on missing or symlink-escaping runtime / explicit plugin bundles
                // before transcoding, resolving assets, or compressing GLBs.
                if let Err(err) = check_scripts_exist(&resolved_dist, &initial_scripts) {
                    eprintln!("HTML export error: {}", err);
                    std::process::exit(1);
                }
                let html_opts = HtmlExportOptions {
                    renderer: html_renderer,
                    plugins: plugin_list,
                    title: title.unwrap_or_else(|| default_title_from_path(&input)),
                    mood,
                    navigation: navigation.map(|n| n.as_str().to_string()),
                    layers_ui,
                    custom_template,
                };
                Some((embed_mode, resolved_dist, html_opts))
            } else {
                None
            };

            let finish_html = |payload: three_live_compiler::html_export::HtmlPayload<'_>| -> (Vec<u8>, &'static str, String) {
                let (_, resolved_dist, html_opts) =
                    html_prep.as_ref().expect("html_prep populated for Format::Html");
                let res = three_live_compiler::html_export::export_standalone_html(
                    payload,
                    html_opts,
                    resolved_dist,
                )
                .unwrap_or_else(|err| {
                    eprintln!("HTML export error: {}", err);
                    std::process::exit(1);
                });
                for (bundle, reason) in &res.auto_inlined {
                    eprintln!("Note: auto-inlined {} ({}).", bundle, reason);
                }
                for warning in &res.warnings {
                    eprintln!("Warning: {}", warning);
                }
                let detail = match res.gzip_payload_bytes {
                    Some(gz) => format!(
                        "; GLB {} B -> gzip-9 {} B, {} script(s): {}",
                        res.raw_payload_bytes,
                        gz,
                        res.scripts_inlined.len(),
                        res.scripts_inlined.join(", ")
                    ),
                    None => format!(
                        "; embedded script {} B, {} script(s): {}",
                        res.raw_payload_bytes,
                        res.scripts_inlined.len(),
                        res.scripts_inlined.join(", ")
                    ),
                };
                (res.html.into_bytes(), "html", detail)
            };

            let maybe_resolve_glb = |glb: Vec<u8>| -> (Vec<u8>, usize) {
                let Some(ref dir) = asset_dir else {
                    return (glb, 0);
                };
                match three_live_compiler::asset_resolver::resolve_assets_in_glb_from_dir(
                    &glb,
                    dir,
                    &three_live_compiler::asset_resolver::AssetResolverLimits::default(),
                ) {
                    Ok((resolved_glb, report)) => {
                        for diag in &report.diagnostics {
                            eprintln!("[{}] ({}) {}", diag.code, diag.node_name, diag.message);
                        }
                        (resolved_glb, report.resolved.len())
                    }
                    Err(err) => {
                        eprintln!("Asset resolution error: {}", err);
                        std::process::exit(1);
                    }
                }
            };

            let check_usdz_texture_format = || {
                if matches!(
                    tex_opts.format,
                    three_live_compiler::TextureFormat::Webp
                        | three_live_compiler::TextureFormat::Ktx2
                ) {
                    eprintln!(
                        "Error: --texture-format={:?} is not supported for USDZ output (use png or jpeg).",
                        tex_opts.format
                    );
                    std::process::exit(1);
                }
            };

            let maybe_batch_static_glb = |glb: Vec<u8>| -> (Vec<u8>, usize) {
                if batch_static_mode == three_live_compiler::BatchStaticMode::Off {
                    return (glb, 0);
                }
                match three_live_compiler::batch_static_glb(&glb, batch_static_mode) {
                    Ok((batched, stats)) => {
                        eprintln!(
                            "Static mesh batching: {} primitives -> {} batches ({} mesh nodes, {} excluded)",
                            stats.merged_primitives,
                            stats.output_batches,
                            stats.input_mesh_nodes,
                            stats.excluded_nodes
                        );
                        (batched, stats.output_batches)
                    }
                    Err(err) => {
                        eprintln!("Static mesh batching error: {}", err);
                        std::process::exit(1);
                    }
                }
            };

            let pack_compiled_glb = |bytes: Vec<u8>| -> Vec<u8> {
                let pre_pooled = if glb_compression == three_live_compiler::GlbCompression::None
                    && batch_static_mode == three_live_compiler::BatchStaticMode::Off
                {
                    three_live_compiler::pool_glb_buffer_views(&bytes).unwrap_or(bytes)
                } else {
                    bytes
                };
                let (with_assets, resolved_count) = maybe_resolve_glb(pre_pooled);
                let (batched, _) = maybe_batch_static_glb(with_assets);
                let (resolved, _) = maybe_reencode_textures(batched, resolved_count > 0);
                let packed = if glb_compression == three_live_compiler::GlbCompression::None {
                    Ok(three_live_compiler::pool_glb_buffer_views(&resolved).unwrap_or(resolved))
                } else {
                    three_live_compiler::compress_glb(&resolved, glb_compression)
                };
                match packed {
                    Ok(out) => out,
                    Err(err) => {
                        eprintln!("GLB compression error: {}", err);
                        std::process::exit(1);
                    }
                }
            };

            let (result_bytes, ext, extra_info) = if is_input_glb {
                let (resolved_input, resolved_count) = maybe_resolve_glb(input_bytes);
                let (materialized_input, materialized_count) =
                    maybe_materialize_deferred(resolved_input, target_format == Format::Usdz);
                let (batched_input, batches_emitted) = maybe_batch_static_glb(materialized_input);
                let finalize_input_glb = |glb: Vec<u8>| -> (Vec<u8>, bool) {
                    let (tex_encoded, tex_changed) = maybe_reencode_textures(glb, true);
                    if glb_compression != three_live_compiler::GlbCompression::None {
                        match three_live_compiler::compress_glb(&tex_encoded, glb_compression) {
                            Ok(bytes) => (bytes, true),
                            Err(err) => {
                                eprintln!("GLB compression error: {}", err);
                                std::process::exit(1);
                            }
                        }
                    } else {
                        match three_live_compiler::pool_glb_buffer_views(&tex_encoded) {
                            Ok(pooled) => {
                                let pooled_changed = pooled != tex_encoded;
                                (pooled, tex_changed || pooled_changed)
                            }
                            Err(_) => (tex_encoded, tex_changed),
                        }
                    }
                };
                match target_format {
                    Format::Usdz => {
                        if proc_mode == three_live_compiler::ProceduralTexturesMode::Defer {
                            eprintln!(
                                "Warning: --procedural-textures=defer is not supported for USDZ; embedding materialized procedural textures."
                            );
                        }
                        check_usdz_texture_format();
                        let (tex_encoded, _) = maybe_reencode_textures(batched_input, true);
                        match transcode_glb_to_usdz(&tex_encoded) {
                            Ok(bytes) => (bytes, "usdz", String::new()),
                            Err(err) => {
                                eprintln!("GLB to USDZ transcoding error: {}", err);
                                std::process::exit(1);
                            }
                        }
                    }
                    Format::Glb => {
                        let (final_glb, packed_changed) = finalize_input_glb(batched_input);
                        let any_changed = resolved_count > 0
                            || materialized_count > 0
                            || batches_emitted > 0
                            || packed_changed;
                        if !any_changed
                            && glb_compression == three_live_compiler::GlbCompression::None
                            && asset_dir.is_none()
                            && batch_static_mode == three_live_compiler::BatchStaticMode::Off
                            && tex_opts.format == three_live_compiler::TextureFormat::Png
                        {
                            println!("Input is already GLB; nothing to convert.");
                        }
                        (final_glb, "glb", String::new())
                    }
                    Format::Html => {
                        let (final_glb, _) = finalize_input_glb(batched_input);
                        finish_html(three_live_compiler::html_export::HtmlPayload::Glb(&final_glb))
                    }
                }
            } else {
                let raw_source = match String::from_utf8(input_bytes) {
                    Ok(s) => s,
                    Err(_) => {
                        eprintln!("Input script is not valid UTF-8");
                        std::process::exit(1);
                    }
                };
                let filename = input.to_string_lossy();
                let script = if is_html_source(&raw_source, &filename) {
                    let (scripts, _) = extract_and_lint_html(&raw_source);
                    scripts.join("\n;\n")
                } else {
                    raw_source
                };
                match target_format {
                    Format::Glb => {
                        match three_live_compiler::transcode_three_to_glb_with_procedural_mode(
                            &script,
                            !no_bake_animations,
                            proc_mode,
                        ) {
                            Ok(bytes) => (pack_compiled_glb(bytes), "glb", String::new()),
                            Err(err) => {
                                eprintln!("Transcoding error: {}", err);
                                std::process::exit(1);
                            }
                        }
                    }
                    Format::Usdz => {
                        if proc_mode == three_live_compiler::ProceduralTexturesMode::Defer {
                            eprintln!(
                                "Warning: --procedural-textures=defer is not supported for USDZ; embedding procedural textures."
                            );
                        }
                        check_usdz_texture_format();
                        if asset_dir.is_some()
                            || batch_static_mode != three_live_compiler::BatchStaticMode::Off
                            || tex_opts.format == three_live_compiler::TextureFormat::Jpeg
                        {
                            match three_live_compiler::transcode_three_to_glb_with_options(
                                &script,
                                !no_bake_animations,
                            ) {
                                Ok(glb) => {
                                    let (with_assets, resolved_count) = maybe_resolve_glb(glb);
                                    let (batched, _) = maybe_batch_static_glb(with_assets);
                                    let (resolved, _) =
                                        maybe_reencode_textures(batched, resolved_count > 0);
                                    match transcode_glb_to_usdz(&resolved) {
                                        Ok(bytes) => (bytes, "usdz", String::new()),
                                        Err(err) => {
                                            eprintln!("GLB to USDZ transcoding error: {}", err);
                                            std::process::exit(1);
                                        }
                                    }
                                }
                                Err(err) => {
                                    eprintln!("Transcoding error: {}", err);
                                    std::process::exit(1);
                                }
                            }
                        } else {
                            match three_live_compiler::transcode_three_to_usdz_with_options(
                                &script,
                                !no_bake_animations,
                            ) {
                                Ok(bytes) => (bytes, "usdz", String::new()),
                                Err(err) => {
                                    eprintln!("Transcoding error: {}", err);
                                    std::process::exit(1);
                                }
                            }
                        }
                    }
                    Format::Html => {
                        let embed_mode = html_prep
                            .as_ref()
                            .map(|(m, _, _)| *m)
                            .unwrap_or(three_live_compiler::html_export::HtmlEmbedSource::Glb);
                        match embed_mode {
                            three_live_compiler::html_export::HtmlEmbedSource::Script => {
                                if script.trim().is_empty() {
                                    eprintln!(
                                        "Error: input {:?} contains no Three.js scene script to embed.",
                                        input
                                    );
                                    std::process::exit(1);
                                }
                                if asset_dir.is_some() {
                                    eprintln!(
                                        "Warning: --asset-dir only resolves assets when exporting compiled GLB (--embed-source=glb)."
                                    );
                                }
                                if glb_compression != three_live_compiler::GlbCompression::None {
                                    eprintln!(
                                        "Warning: --compress has no effect with --embed-source=script (only applies to --embed-source=glb)."
                                    );
                                }
                                if batch_static_mode != three_live_compiler::BatchStaticMode::Off {
                                    eprintln!(
                                        "Warning: --batch-static has no effect with --embed-source=script (only applies to --embed-source=glb)."
                                    );
                                }
                                if tex_opts.format != three_live_compiler::TextureFormat::Png {
                                    eprintln!(
                                        "Warning: --texture-format has no effect with --embed-source=script (only applies to --embed-source=glb)."
                                    );
                                }
                                if proc_mode == three_live_compiler::ProceduralTexturesMode::Defer {
                                    eprintln!(
                                        "Warning: --procedural-textures=defer has no effect with --embed-source=script (only applies to --embed-source=glb)."
                                    );
                                }
                                finish_html(three_live_compiler::html_export::HtmlPayload::Script(
                                    &script,
                                ))
                            }
                            three_live_compiler::html_export::HtmlEmbedSource::Glb => {
                                match three_live_compiler::transcode_three_to_glb_with_procedural_mode(
                                    &script,
                                    !no_bake_animations,
                                    proc_mode,
                                ) {
                                    Ok(bytes) => {
                                        let packed = pack_compiled_glb(bytes);
                                        finish_html(
                                            three_live_compiler::html_export::HtmlPayload::Glb(
                                                &packed,
                                            ),
                                        )
                                    }
                                    Err(err) => {
                                        eprintln!("Transcoding error: {}", err);
                                        std::process::exit(1);
                                    }
                                }
                            }
                        }
                    }
                }
            };

            let out_path = output.unwrap_or_else(|| {
                if target_format == Format::Html
                    && three_live_compiler::html_export::is_html_output_path(&input)
                {
                    let mut name = input
                        .file_stem()
                        .filter(|s| !s.is_empty())
                        .map(|s| s.to_os_string())
                        .unwrap_or_else(|| std::ffi::OsString::from("scene"));
                    name.push(".standalone.html");
                    input.with_file_name(name)
                } else {
                    input.with_extension(ext)
                }
            });
            if let Err(e) = fs::write(&out_path, &result_bytes) {
                eprintln!("Error writing output file {:?}: {}", out_path, e);
                std::process::exit(1);
            }
            println!(
                "Successfully compiled {:?} -> {:?} ({} bytes{})",
                input,
                out_path,
                result_bytes.len(),
                extra_info
            );
        }

        Commands::Validate { input, json: json_flag, diagnostic_format } => {
            let input_bytes = match fs::read(&input) {
                Ok(b) => b,
                Err(e) => {
                    eprintln!("Error reading input file {:?}: {}", input, e);
                    std::process::exit(1);
                }
            };

            let filename = input.to_string_lossy().to_string();
            let start = Instant::now();
            let (mut scene_opt, mut base_diags) =
                if three_live_compiler::is_glb_input(&input_bytes, &filename) {
                    three_live_compiler::validate_glb_bytes(&input_bytes)
                } else {
                    let source = match String::from_utf8(input_bytes) {
                        Ok(s) => s,
                        Err(_) => {
                            eprintln!("Input script is not valid UTF-8");
                            std::process::exit(1);
                        }
                    };
                    validate_scene_source(&source, &filename)
                };
            let asset_report = if let (Some(scene), Some(dir)) =
                (scene_opt.as_mut(), three_live_compiler::active_asset_dir())
            {
                let r = three_live_compiler::asset_resolver::resolve_assets_from_dir(
                    scene,
                    &dir,
                    &three_live_compiler::asset_resolver::AssetResolverLimits::default(),
                );
                for d in &r.diagnostics {
                    base_diags.push(three_live_compiler::Diagnostic {
                        code: d.code.clone(),
                        severity: "warning".to_string(),
                        message: d.message.clone(),
                        node: Some(d.node_name.clone()),
                        hint: Some(
                            "Check --asset-dir (or THREE_LIVE_ASSET_DIR) and optional catalog.json."
                                .to_string(),
                        ),
                        ..Default::default()
                    });
                }
                if !r.resolved.is_empty() || !r.diagnostics.is_empty() {
                    Some(r)
                } else {
                    None
                }
            } else {
                None
            };
            let elapsed_ms = (start.elapsed().as_secs_f64() * 1000.0 * 10.0).round() / 10.0;
            let report =
                build_validation_report(&filename, elapsed_ms, scene_opt.as_ref(), base_diags);
            let emit_json = json_flag || diagnostic_format == DiagnosticFormat::Json;

            if emit_json {
                let mut json_val = serde_json::to_value(&report).unwrap_or_default();
                if let (Some(ref ar), Some(obj)) = (&asset_report, json_val.as_object_mut()) {
                    obj.insert(
                        "resolvedAssets".to_string(),
                        serde_json::to_value(&ar.resolved).unwrap_or_default(),
                    );
                    obj.insert(
                        "assetDiagnostics".to_string(),
                        serde_json::to_value(&ar.diagnostics).unwrap_or_default(),
                    );
                }
                println!("{}", serde_json::to_string_pretty(&json_val).unwrap_or_default());
                if !report.valid {
                    std::process::exit(1);
                }
            } else {
                if let Some(ref summary) = report.summary {
                    println!(
                        "Scene validation {} ({:.1} ms):",
                        if !report.valid { "completed with errors" } else { "successful" },
                        elapsed_ms
                    );
                    println!(
                        "  Meshes: {} (visible: {}), Nodes: {}, Vertices: {}, Indices: {}",
                        summary.mesh_count,
                        summary.camera.visible_mesh_count,
                        summary.node_count,
                        summary.vertex_count,
                        summary.index_count
                    );
                    if let Some(ref wb) = summary.world_bounds {
                        println!(
                            "  World Bounds: min={:?}, max={:?}, size={:?}",
                            wb.min, wb.max, wb.size
                        );
                    }
                    println!(
                        "  Materials: {}, Lights: {}",
                        summary.material_count, summary.light_count
                    );
                    if let Some(ref ar) = asset_report {
                        if !ar.resolved.is_empty() {
                            println!("  Assets resolved: {}", ar.resolved.len());
                        }
                    }
                } else {
                    eprintln!("Validation failed ({:.1} ms):", elapsed_ms);
                }
                for d in &report.diagnostics {
                    let loc = match (d.line, d.column) {
                        (Some(l), Some(c)) => format!(" (line {}, col {})", l, c),
                        (Some(l), None) => format!(" (line {})", l),
                        _ => String::new(),
                    };
                    let node_str =
                        d.node.as_ref().map(|n| format!(" [node: {}]", n)).unwrap_or_default();
                    println!(
                        "  [{}] {}{}{}: {}",
                        d.code,
                        d.severity.to_uppercase(),
                        node_str,
                        loc,
                        d.message
                    );
                    if let Some(ref hint) = d.hint {
                        println!("    Hint: {}", hint);
                    }
                }
                if !report.valid {
                    std::process::exit(1);
                }
            }
        }

        Commands::Measure {
            input,
            from,
            to,
            nearest,
            no_subtree,
            include_hidden,
            tolerance,
            aabb_only,
            list_nodes,
            json: json_flag,
        } => {
            if !tolerance.is_finite()
                || !(0.0..=three_live_compiler::MAX_MEASURE_TOLERANCE_M).contains(&tolerance)
            {
                eprintln!(
                    "Error: --tolerance must be a finite number in 0..={} meters",
                    three_live_compiler::MAX_MEASURE_TOLERANCE_M
                );
                std::process::exit(2);
            }
            if to.is_some() && from.is_none() {
                eprintln!("Error: --to requires --from <NODE>");
                std::process::exit(2);
            }
            if nearest.is_some() && from.is_none() {
                eprintln!("Error: --nearest requires --from <NODE>");
                std::process::exit(2);
            }
            let input_bytes = match fs::read(&input) {
                Ok(b) => b,
                Err(e) => {
                    eprintln!("Error reading input file {:?}: {}", input, e);
                    std::process::exit(1);
                }
            };
            let filename = input.to_string_lossy().to_string();
            let mut scene =
                match three_live_compiler::load_scene_from_bytes(&input_bytes, &filename) {
                    Ok(s) => s,
                    Err(e) => {
                        if json_flag {
                            println!(
                                "{}",
                                serde_json::to_string_pretty(&serde_json::json!({
                                    "error": e,
                                    "input": filename,
                                }))
                                .unwrap_or_default()
                            );
                        } else {
                            eprintln!("Error loading {:?}: {}", input, e);
                        }
                        std::process::exit(1);
                    }
                };
            if let Some(dir) = three_live_compiler::active_asset_dir() {
                let r = three_live_compiler::asset_resolver::resolve_assets_from_dir(
                    &mut scene,
                    &dir,
                    &three_live_compiler::asset_resolver::AssetResolverLimits::default(),
                );
                for d in &r.diagnostics {
                    eprintln!("[{}] ({}) {}", d.code, d.node_name, d.message);
                }
            }
            let opts = three_live_compiler::MeasureOptions {
                include_subtree: !no_subtree,
                include_hidden,
                tolerance,
                aabb_only,
                ..Default::default()
            };
            let emit_err = |msg: String| -> ! {
                if json_flag {
                    println!(
                        "{}",
                        serde_json::to_string_pretty(&serde_json::json!({
                            "error": msg,
                            "input": filename,
                        }))
                        .unwrap_or_default()
                    );
                } else {
                    eprintln!("Error: {}", msg);
                }
                std::process::exit(1);
            };
            if list_nodes || (from.is_none() && to.is_none()) {
                let res = three_live_compiler::measure_all_nodes(&scene, opts);
                if json_flag {
                    let mut v = serde_json::to_value(&res).unwrap_or_default();
                    if let Some(o) = v.as_object_mut() {
                        o.insert("mode".to_string(), serde_json::json!("list"));
                        o.insert("input".to_string(), serde_json::json!(filename));
                    }
                    println!("{}", serde_json::to_string_pretty(&v).unwrap_or_default());
                } else {
                    print!("{}", three_live_compiler::format_node_list_text(&res));
                }
            } else if let (Some(f), Some(t)) = (from.as_deref(), to.as_deref()) {
                let res = three_live_compiler::measure_node_pair(&scene, f, t, opts)
                    .unwrap_or_else(|e| emit_err(e));
                if json_flag {
                    let mut v = serde_json::to_value(&res).unwrap_or_default();
                    if let Some(o) = v.as_object_mut() {
                        o.insert("mode".to_string(), serde_json::json!("pair"));
                        o.insert("input".to_string(), serde_json::json!(filename));
                    }
                    println!("{}", serde_json::to_string_pretty(&v).unwrap_or_default());
                } else {
                    print!("{}", three_live_compiler::format_pair_measurement_text(&res));
                }
            } else if let Some(f) = from.as_deref() {
                let res = three_live_compiler::measure_node(&scene, f, nearest.unwrap_or(0), opts)
                    .unwrap_or_else(|e| emit_err(e));
                if json_flag {
                    let mut v = serde_json::to_value(&res).unwrap_or_default();
                    if let Some(o) = v.as_object_mut() {
                        o.insert("mode".to_string(), serde_json::json!("node"));
                        o.insert("input".to_string(), serde_json::json!(filename));
                    }
                    println!("{}", serde_json::to_string_pretty(&v).unwrap_or_default());
                } else {
                    print!("{}", three_live_compiler::format_single_node_text(&res));
                }
            }
        }

        Commands::Info { input } => {
            let data = match fs::read(&input) {
                Ok(d) => d,
                Err(e) => {
                    eprintln!("Error reading file {:?}: {}", input, e);
                    std::process::exit(1);
                }
            };

            if data.len() < 4 {
                eprintln!("File too small to inspect (min 4 bytes)");
                std::process::exit(1);
            }

            if &data[0..4] == b"glTF" {
                if data.len() < 12 {
                    eprintln!("File too small to be a valid GLB (min 12 bytes)");
                    std::process::exit(1);
                }
                inspect_glb(&input, &data);
            } else if &data[0..4] == b"PK\x03\x04" {
                inspect_usdz(&input, &data);
            } else {
                eprintln!("Unrecognized format (neither GLB 'glTF' nor USDZ/ZIP 'PK\\x03\\x04')");
                std::process::exit(1);
            }
        }

        Commands::Render {
            input,
            output,
            view,
            width,
            height,
            scale,
            grid,
            annotations,
            turntable,
            frames,
            duration,
            trigger_select,
            reference,
            clip_x,
            clip_min_x,
            clip_y,
            clip_min_y,
            clip_z,
            clip_min_z,
            section_box,
            layers,
            explode,
            joints,
            recording,
            time,
            explode_mode,
            explode_scale,
            mood,
            sun_azimuth,
            daylight_lamps,
            quality,
        } => {
            let quality_preset = three_live_compiler::parse_quality_preset(&quality);
            let quality_cfg = three_live_compiler::resolve_quality_preset_config(quality_preset);
            let lamps_mode = three_live_compiler::DaylightLampsMode::parse(&daylight_lamps);
            let asset_dir = three_live_compiler::active_asset_dir();
            let mut slice_filter = RenderSliceFilter {
                clip_min_x,
                clip_x,
                clip_min_y,
                clip_y,
                clip_min_z,
                clip_z,
                layers: layers
                    .as_deref()
                    .map(|s| {
                        s.split(',')
                            .map(|p| p.trim().to_string())
                            .filter(|p| !p.is_empty())
                            .collect()
                    })
                    .unwrap_or_default(),
            };
            if let Some(ref sb) = section_box {
                let vals: Result<Vec<f32>, _> =
                    sb.split(',').map(|p| p.trim().parse::<f32>()).collect();
                let Ok(vals) = vals else {
                    eprintln!(
                        "Error: --section-box must be 6 comma-separated numbers: minX,minY,minZ,maxX,maxY,maxZ"
                    );
                    std::process::exit(1);
                };
                if vals.len() != 6 {
                    eprintln!(
                        "Error: --section-box must have exactly 6 values (minX,minY,minZ,maxX,maxY,maxZ), got {}",
                        vals.len()
                    );
                    std::process::exit(1);
                }
                if let Err(e) = slice_filter
                    .intersect_box([vals[0], vals[1], vals[2]], [vals[3], vals[4], vals[5]])
                {
                    eprintln!("Error: {e}");
                    std::process::exit(1);
                }
            }
            if let Err(e) = slice_filter.validate() {
                eprintln!("Error: {e}");
                std::process::exit(1);
            }
            let input_bytes = match fs::read(&input) {
                Ok(b) => b,
                Err(e) => {
                    eprintln!("Error reading input file {:?}: {}", input, e);
                    std::process::exit(1);
                }
            };
            let is_input_glb = input_bytes.len() >= 4 && &input_bytes[0..4] == b"glTF";
            let filename = input.to_string_lossy().to_string();
            let mut scene = if is_input_glb {
                match read_glb(&input_bytes) {
                    Ok(s) => s,
                    Err(e) => {
                        eprintln!("Error parsing GLB {:?}: {}", input, e);
                        std::process::exit(1);
                    }
                }
            } else {
                let source = match String::from_utf8(input_bytes.clone()) {
                    Ok(s) => s,
                    Err(_) => {
                        eprintln!("Input script is not valid UTF-8");
                        std::process::exit(1);
                    }
                };
                let (scene_opt, diags) = validate_scene_source(&source, &filename);
                match scene_opt {
                    Some(s) => s,
                    None => {
                        for d in diags {
                            eprintln!("[{}] {}: {}", d.code, d.severity.to_uppercase(), d.message);
                        }
                        std::process::exit(1);
                    }
                }
            };
            if let Some(ref dir) = asset_dir {
                let report = three_live_compiler::asset_resolver::resolve_assets_from_dir(
                    &mut scene,
                    dir,
                    &three_live_compiler::asset_resolver::AssetResolverLimits::default(),
                );
                for diag in &report.diagnostics {
                    eprintln!("[{}] ({}) {}", diag.code, diag.node_name, diag.message);
                }
            }
            if joints.is_some() && (recording.is_some() || time.is_some()) {
                eprintln!("Error: --joints cannot be combined with --recording or --time");
                std::process::exit(1);
            }
            if let Some(t_sec) = time {
                if !t_sec.is_finite() || t_sec < 0.0 {
                    eprintln!("Error: --time must be a finite non-negative number of seconds");
                    std::process::exit(1);
                }
            }
            let bound_recording = if let Some(ref rec_path) = recording {
                if !is_input_glb {
                    eprintln!("Error: --recording is only supported for binary .glb robot inputs");
                    std::process::exit(1);
                }
                let rec_bytes = match cli_joints::read_bounded_recording_file(rec_path) {
                    Ok(b) => b,
                    Err(e) => {
                        eprintln!("Error loading --recording: {e}");
                        std::process::exit(1);
                    }
                };
                match cli_joints::bind_glb_recording(&input_bytes, &rec_bytes) {
                    Ok(b) => Some(b),
                    Err(e) => {
                        eprintln!("Error binding --recording: {e}");
                        std::process::exit(1);
                    }
                }
            } else if is_input_glb && joints.is_none() {
                match cli_joints::bind_embedded_glb_recording(&input_bytes) {
                    Ok(opt) => {
                        if opt.is_none() && time.is_some() {
                            eprintln!(
                                "Error: --time requires --recording <ep.tlrec> or a GLB with an embedded recording"
                            );
                            std::process::exit(1);
                        }
                        opt
                    }
                    Err(e) => {
                        eprintln!("Error loading embedded recording from GLB: {e}");
                        std::process::exit(1);
                    }
                }
            } else {
                if time.is_some() {
                    eprintln!("Error: --time requires --recording <ep.tlrec> or a robot GLB");
                    std::process::exit(1);
                }
                None
            };

            let render_view: RenderViewMode = view.into();
            let out_path_preview = output.clone().unwrap_or_else(|| {
                if turntable {
                    input.with_extension("gif")
                } else {
                    input.with_extension("png")
                }
            });
            let is_gif_preview = out_path_preview
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| e.eq_ignore_ascii_case("gif"))
                .unwrap_or(turntable);
            let frame_count_preview = frames
                .unwrap_or(if turntable || is_gif_preview {
                    12
                } else if trigger_select.is_some() {
                    8
                } else {
                    1
                })
                .clamp(1, 60);
            let is_multi_frame = reference.is_none()
                && (turntable || frame_count_preview > 1 || trigger_select.is_some());
            if bound_recording.is_some() && time.is_some() && !turntable && frame_count_preview > 1
            {
                eprintln!(
                    "Error: --time selects a single frozen timestamp and cannot be combined with multi-frame/--frames/GIF recording animation (omit --time to animate across the recording, or add --turntable to orbit the frozen pose)"
                );
                std::process::exit(1);
            }

            let mut single_frame_gap_tag: Option<&'static str> = None;
            let mut single_frame_label: Option<String> = None;
            let joint_overrides = if let Some(ref spec) = joints {
                if !is_input_glb {
                    eprintln!("Error: --joints is only supported for binary .glb robot inputs");
                    std::process::exit(1);
                }
                match cli_joints::solve_glb_joints(&input_bytes, spec) {
                    Ok(ov) => Some(ov),
                    Err(e) => {
                        eprintln!("Error applying --joints: {e}");
                        std::process::exit(1);
                    }
                }
            } else if let Some(ref rec) = bound_recording {
                // Only evaluate a single timestamp upfront for single-frame renders or a
                // frozen `--time` turntable; animated multi-frame playback samples per frame.
                if !is_multi_frame || time.is_some() {
                    let t_ns = time
                        .map(|s| ((s * 1e9).round().clamp(0.0, rec.duration_ns() as f64)) as u64)
                        .unwrap_or(0);
                    match rec.sample_at(t_ns) {
                        Ok(sample) => {
                            if sample.overall_status != cli_joints::CliReplayOverallStatus::Valid {
                                let tag = match sample.overall_status {
                                    cli_joints::CliReplayOverallStatus::PartialGap => "PARTIAL GAP",
                                    cli_joints::CliReplayOverallStatus::NoData => "NO DATA",
                                    _ => "GAP",
                                };
                                single_frame_gap_tag = Some(tag);
                                single_frame_label =
                                    Some(format!("T={:.2}S ({tag})", sample.time_ns as f64 / 1e9));
                                if let Some((gs, ge)) = sample.active_gap {
                                    eprintln!(
                                        "Note: recording at t={:.3}s is in {tag} [{:.3}s..{:.3}s] (holding last valid pose)",
                                        sample.time_ns as f64 / 1e9,
                                        gs as f64 / 1e9,
                                        ge as f64 / 1e9,
                                    );
                                } else {
                                    eprintln!(
                                        "Note: recording at t={:.3}s is in {tag} (holding last valid pose)",
                                        sample.time_ns as f64 / 1e9
                                    );
                                }
                            } else if time.is_some() {
                                single_frame_label =
                                    Some(format!("T={:.2}S", sample.time_ns as f64 / 1e9));
                            }
                            Some(sample.overrides)
                        }
                        Err(e) => {
                            eprintln!("Error sampling recording: {e}");
                            std::process::exit(1);
                        }
                    }
                } else {
                    None
                }
            } else {
                None
            };
            // Preserve an un-posed, un-exploded scene for animated multi-frame recording playback
            // so `--explode` and `--mood` apply cleanly after each frame's joint/base overrides.
            let recording_base_scene =
                if is_multi_frame && bound_recording.is_some() && time.is_none() {
                    Some(scene.clone())
                } else {
                    None
                };
            if let Some(ref ov) = joint_overrides {
                cli_joints::apply_joint_overrides(&mut scene, ov);
            }
            if let Some(factor) = explode {
                apply_explode(&mut scene, factor, &explode_mode, explode_scale);
            }
            if let Some(ref m) = mood {
                let m_trim = m.trim().to_ascii_lowercase();
                if !m_trim.is_empty() && !matches!(m_trim.as_str(), "off" | "none" | "false") {
                    if let Some((mut lit_scene, state)) =
                        three_live_compiler::apply_daylight_to_scene(
                            &scene,
                            m,
                            sun_azimuth,
                            lamps_mode,
                        )
                    {
                        three_live_compiler::apply_lightmap_mood_to_scene(
                            &mut lit_scene,
                            Some(m),
                            Some(&state),
                        );
                        scene = lit_scene;
                    } else {
                        eprintln!(
                            "Error: unrecognized --mood value {:?} (expected dawn, morning, day, noon, golden-hour, dusk, night, off, hour 0..24, scene mood name, or JSON preset)",
                            m
                        );
                        std::process::exit(1);
                    }
                }
            }

            if let Some(spec) = reference {
                if turntable || frames.is_some_and(|f| f > 1) || trigger_select.is_some() {
                    eprintln!(
                        "--reference renders a single still frame; drop --turntable, --frames, \
                         and --trigger-select"
                    );
                    std::process::exit(1);
                }
                let decoded = three_live_compiler::load_reference_bytes(&spec)
                    .and_then(|b| three_live_compiler::decode_reference_image(&b));
                let (reference_img, reference_size) = match decoded {
                    Ok(r) => r,
                    Err(e) => {
                        eprintln!("Error: {}", e);
                        std::process::exit(1);
                    }
                };
                let mut ref_scene = scene.clone();
                if !slice_filter.layers.is_empty() {
                    apply_layer_filter(&mut ref_scene, &slice_filter.layers);
                }
                if scale.is_some() {
                    eprintln!("Warning: --scale is ignored in --reference comparison mode; use --height instead.");
                }
                let cmp = three_live_compiler::compare_scene_to_reference_filtered(
                    &ref_scene,
                    &reference_img,
                    reference_size,
                    render_view,
                    height.unwrap_or(512),
                    grid,
                    annotations,
                    &slice_filter,
                );
                let out_path = output.unwrap_or_else(|| input.with_extension("reference.png"));
                if !out_path
                    .extension()
                    .and_then(|e| e.to_str())
                    .is_some_and(|e| e.eq_ignore_ascii_case("png"))
                {
                    eprintln!(
                        "--reference writes a PNG comparison sheet: use an -o path ending in .png"
                    );
                    std::process::exit(1);
                }
                let png = match three_live_compiler::encode_png_rgba_compressed(
                    cmp.width, cmp.height, &cmp.rgba,
                ) {
                    Ok(b) => b,
                    Err(e) => {
                        eprintln!("PNG encoding error: {}", e);
                        std::process::exit(1);
                    }
                };
                if let Err(e) = fs::write(&out_path, &png) {
                    eprintln!("Error writing {:?}: {}", out_path, e);
                    std::process::exit(1);
                }
                eprintln!(
                    "Wrote {}x{} reference comparison to {:?}",
                    cmp.width, cmp.height, out_path
                );
                println!(
                    "{}",
                    serde_json::to_string_pretty(&cmp.metrics).unwrap_or_else(|_| "{}".to_string())
                );
                return;
            }
            let out_path = output.unwrap_or_else(|| {
                if turntable {
                    input.with_extension("gif")
                } else {
                    input.with_extension("png")
                }
            });
            let is_gif = out_path
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| e.eq_ignore_ascii_case("gif"))
                .unwrap_or(turntable);

            let frame_count = frames
                .unwrap_or(if turntable || is_gif {
                    12
                } else if trigger_select.is_some() {
                    8
                } else {
                    1
                })
                .clamp(1, 60);

            let default_dim = if render_view == RenderViewMode::Quad { 1024 } else { 512 };
            let max_dim = if turntable || frame_count > 1 || trigger_select.is_some() {
                2048
            } else {
                three_live_compiler::render::MAX_CAPTURE_DIMENSION
            };
            let (w, h) = if let Some(s) = scale {
                if !s.is_finite() || s <= 0.0 {
                    eprintln!("Warning: ignoring invalid --scale {}; falling back to 1.0", s);
                }
                let (rw, rh) = three_live_compiler::render::resolve_capture_dimensions(
                    default_dim,
                    default_dim,
                    Some(s),
                    width,
                    height,
                    Some(max_dim),
                    Some(max_dim),
                );
                (rw.clamp(64, max_dim), rh.clamp(64, max_dim))
            } else {
                (
                    width.unwrap_or(default_dim).clamp(64, max_dim),
                    height.unwrap_or(default_dim).clamp(64, max_dim),
                )
            };

            if turntable || frame_count > 1 || trigger_select.is_some() {
                let world_matrices = compute_node_world_matrices(&scene);
                let node_aabbs = compute_node_world_aabbs(&scene, &world_matrices);
                let mut bounds = WorldAABB::empty();
                for (idx, aabb_opt) in node_aabbs.iter().enumerate() {
                    if slice_filter.layers.is_empty()
                        || node_matches_layers(&scene, idx, &slice_filter.layers)
                    {
                        if let Some(aabb) = aabb_opt {
                            bounds.union(aabb);
                        }
                    }
                }
                if !bounds.is_valid() {
                    for aabb in node_aabbs.iter().flatten() {
                        bounds.union(aabb);
                    }
                }
                if !bounds.is_valid() {
                    bounds.min = [-1.0, 0.0, -1.0];
                    bounds.max = [1.0, 1.5, 1.0];
                }
                let center = bounds.center();
                let radius = (bounds.diagonal() * 1.35).max(2.5);
                let mut captured = Vec::with_capacity(frame_count);
                let frame_view = if render_view == RenderViewMode::Quad {
                    RenderViewMode::Camera
                } else {
                    render_view
                };

                let effective_duration = if let Some(ref rec) = bound_recording {
                    if time.is_none() && rec.duration_ns() > 0 {
                        rec.duration_ns() as f64 / 1e9
                    } else {
                        duration
                    }
                } else {
                    duration
                };

                let temporal_keyframes = if !turntable && bound_recording.is_none() {
                    evaluate_temporal_keyframes(
                        &input_bytes,
                        is_input_glb,
                        frame_count,
                        duration,
                        trigger_select.as_deref(),
                    )
                    .ok()
                } else {
                    None
                };

                for k in 0..frame_count {
                    let mut rec_gap_tag: Option<&'static str> = single_frame_gap_tag;
                    let (t_sec, mut frame_scene) = if let (Some(ref rec), true) =
                        (&bound_recording, time.is_none())
                    {
                        let dur_ns = rec.duration_ns();
                        let t_ns = if frame_count > 1 && dur_ns > 0 {
                            ((k as u128 * dur_ns as u128) / ((frame_count - 1) as u128)) as u64
                        } else {
                            0
                        };
                        let mut s =
                            recording_base_scene.as_ref().cloned().unwrap_or_else(|| scene.clone());
                        match rec.sample_at(t_ns) {
                            Ok(sample) => {
                                cli_joints::apply_joint_overrides(&mut s, &sample.overrides);
                                if let Some(factor) = explode {
                                    apply_explode(&mut s, factor, &explode_mode, explode_scale);
                                }
                                if let Some(ref m) = mood {
                                    let m_trim = m.trim().to_ascii_lowercase();
                                    if !m_trim.is_empty()
                                        && !matches!(m_trim.as_str(), "off" | "none" | "false")
                                    {
                                        if let Some((mut lit, state)) =
                                            three_live_compiler::apply_daylight_to_scene(
                                                &s,
                                                m,
                                                sun_azimuth,
                                                lamps_mode,
                                            )
                                        {
                                            three_live_compiler::apply_lightmap_mood_to_scene(
                                                &mut lit,
                                                Some(m),
                                                Some(&state),
                                            );
                                            s = lit;
                                        }
                                    }
                                }
                                if sample.overall_status
                                    != cli_joints::CliReplayOverallStatus::Valid
                                {
                                    rec_gap_tag = Some(match sample.overall_status {
                                        cli_joints::CliReplayOverallStatus::PartialGap => {
                                            "PARTIAL GAP"
                                        }
                                        cli_joints::CliReplayOverallStatus::NoData => "NO DATA",
                                        _ => "GAP",
                                    });
                                } else {
                                    rec_gap_tag = None;
                                }
                                (sample.time_ns as f64 / 1e9, s)
                            }
                            Err(e) => {
                                eprintln!("Error sampling recording at frame {k}: {e}");
                                std::process::exit(1);
                            }
                        }
                    } else if let Some(ref kf) = temporal_keyframes {
                        if let Some((t, mut s)) = kf.get(k).cloned() {
                            if let Some(ref dir) = asset_dir {
                                let _ = three_live_compiler::asset_resolver::resolve_assets_from_dir(
                                    &mut s,
                                    dir,
                                    &three_live_compiler::asset_resolver::AssetResolverLimits::default(),
                                );
                            }
                            if let Some(ref ov) = joint_overrides {
                                cli_joints::apply_joint_overrides(&mut s, ov);
                            }
                            if let Some(factor) = explode {
                                apply_explode(&mut s, factor, &explode_mode, explode_scale);
                            }
                            if let Some(ref m) = mood {
                                if let Some((mut lit, state)) =
                                    three_live_compiler::apply_daylight_to_scene(
                                        &s,
                                        m,
                                        sun_azimuth,
                                        lamps_mode,
                                    )
                                {
                                    three_live_compiler::apply_lightmap_mood_to_scene(
                                        &mut lit,
                                        Some(m),
                                        Some(&state),
                                    );
                                    s = lit;
                                }
                            }
                            (t, s)
                        } else {
                            (0.0, scene.clone())
                        }
                    } else {
                        let t = if frame_count > 1 {
                            (k as f64) * duration / ((frame_count - 1) as f64)
                        } else {
                            0.0
                        };
                        (t, scene.clone())
                    };
                    if turntable {
                        let angle = (k as f32) * std::f32::consts::TAU / (frame_count as f32);
                        frame_scene.camera = Some(CameraConfig {
                            fov: 40.0,
                            position: [
                                center[0] + radius * angle.sin(),
                                center[1] + radius * 0.45,
                                center[2] + radius * angle.cos(),
                            ],
                            target: center,
                        });
                    }
                    let label = if turntable {
                        if let Some(tag) = rec_gap_tag {
                            format!("TURNTABLE {:03} DEG ({tag})", ((k * 360) / frame_count.max(1)))
                        } else {
                            format!("TURNTABLE {:03} DEG", ((k * 360) / frame_count.max(1)))
                        }
                    } else if let Some(tag) = rec_gap_tag {
                        format!("T={:.2}S ({tag})", t_sec)
                    } else {
                        format!("T={:.2}S", t_sec)
                    };
                    three_live_compiler::apply_max_active_local_lights(
                        &mut frame_scene,
                        quality_cfg.max_active_local_lights,
                        [center[0] as f64, center[1] as f64, center[2] as f64],
                    );
                    let rgba = render_viewport_rgba_filtered(
                        &frame_scene,
                        w,
                        h,
                        frame_view,
                        grid,
                        annotations,
                        Some(&label),
                        t_sec as f32,
                        &slice_filter,
                    );
                    captured.push(rgba);
                }

                let bytes = if is_gif {
                    let delay_cs =
                        ((effective_duration * 100.0 / (frame_count as f64)).round() as u16).max(4);
                    match encode_gif_frames(w, h, &captured, delay_cs) {
                        Ok(b) => b,
                        Err(e) => {
                            eprintln!("GIF encoding error: {}", e);
                            std::process::exit(1);
                        }
                    }
                } else {
                    let (sw, sh, strip) = stitch_filmstrip_horizontal(w, h, &captured);
                    match encode_png_rgba(sw, sh, &strip) {
                        Ok(b) => b,
                        Err(e) => {
                            eprintln!("PNG encoding error: {}", e);
                            std::process::exit(1);
                        }
                    }
                };
                if let Err(e) = fs::write(&out_path, &bytes) {
                    eprintln!("Error writing output image {:?}: {}", out_path, e);
                    std::process::exit(1);
                }
                println!(
                    "Rendered {} frame(s) -> {:?} ({} bytes)",
                    frame_count,
                    out_path,
                    bytes.len()
                );
            } else {
                let opts = RenderOptions {
                    width: w,
                    height: h,
                    view: render_view,
                    show_grid: grid,
                    show_annotations: annotations,
                    label_override: single_frame_label,
                    quality: quality_preset,
                    max_active_local_lights: quality_cfg.max_active_local_lights,
                    texture_anisotropy: quality_cfg
                        .texture_anisotropy
                        .unwrap_or(three_live_compiler::DEFAULT_TEXTURE_ANISOTROPY),
                    max_local_shadow_lights: quality_cfg
                        .max_local_shadow_lights
                        .unwrap_or(three_live_compiler::DEFAULT_MAX_LOCAL_SHADOW_LIGHTS),
                    ..Default::default()
                };
                let (out_w, out_h, rgba) = render_scene_rgba_filtered(&scene, &opts, &slice_filter);
                let png = match encode_png_rgba(out_w, out_h, &rgba) {
                    Ok(b) => b,
                    Err(e) => {
                        eprintln!("PNG encoding error: {}", e);
                        std::process::exit(1);
                    }
                };
                if let Err(e) = fs::write(&out_path, &png) {
                    eprintln!("Error writing output PNG {:?}: {}", out_path, e);
                    std::process::exit(1);
                }
                println!(
                    "Rendered {:?} ({}x{}) -> {:?} ({} bytes)",
                    render_view,
                    out_w,
                    out_h,
                    out_path,
                    png.len()
                );
            }
        }

        Commands::Sim {
            input,
            duration,
            actions,
            snapshot_frames,
            output_strip,
            json: json_flag,
        } => {
            let input_bytes = match fs::read(&input) {
                Ok(b) => b,
                Err(e) => {
                    eprintln!("Error reading input file {:?}: {}", input, e);
                    std::process::exit(1);
                }
            };
            let is_input_glb = input_bytes.len() >= 4 && &input_bytes[0..4] == b"glTF";
            let parsed_actions: Vec<SimAction> = match serde_json::from_str(&actions) {
                Ok(a) => a,
                Err(e) => {
                    eprintln!("Error parsing --actions JSON: {}", e);
                    std::process::exit(1);
                }
            };
            let total_ticks = ((duration.max(0.0) / SIM_DT_SEC).round() as usize).max(1);
            let mut snap_ticks: Vec<usize> = if let Some(ref sf) = snapshot_frames {
                sf.split(',').filter_map(|t| t.trim().parse::<usize>().ok()).collect()
            } else if output_strip.is_some() {
                vec![0, total_ticks / 3, (total_ticks * 2) / 3, total_ticks]
            } else {
                Vec::new()
            };
            snap_ticks.sort_unstable();
            snap_ticks.dedup();

            let (report, snapshots) = match simulate_scenario_from_source(
                &input_bytes,
                is_input_glb,
                duration,
                &parsed_actions,
                &snap_ticks,
            ) {
                Ok(r) => r,
                Err(e) => {
                    eprintln!("Simulation error: {}", e);
                    std::process::exit(1);
                }
            };

            if let Some(strip_path) = output_strip {
                if !snapshots.is_empty() {
                    let fw = 320u32;
                    let fh = 320u32;
                    let captured: Vec<Vec<u8>> = snapshots
                        .iter()
                        .map(|(t_sec, snap_scene)| {
                            let label = format!("T={:.2}S", t_sec);
                            render_viewport_rgba(
                                snap_scene,
                                fw,
                                fh,
                                RenderViewMode::Camera,
                                true,
                                true,
                                Some(&label),
                            )
                        })
                        .collect();
                    let is_gif = strip_path
                        .extension()
                        .and_then(|e| e.to_str())
                        .map(|e| e.eq_ignore_ascii_case("gif"))
                        .unwrap_or(false);
                    let img_bytes = if is_gif {
                        encode_gif_frames(fw, fh, &captured, 20).unwrap_or_default()
                    } else {
                        let (sw, sh, strip) = stitch_filmstrip_horizontal(fw, fh, &captured);
                        encode_png_rgba(sw, sh, &strip).unwrap_or_default()
                    };
                    if let Err(e) = fs::write(&strip_path, &img_bytes) {
                        eprintln!("Error writing snapshot strip {:?}: {}", strip_path, e);
                        std::process::exit(1);
                    }
                }
            }

            if json_flag {
                println!("{}", serde_json::to_string_pretty(&report).unwrap_or_default());
            } else {
                println!(
                    "Simulation completed ({:.2}s, {} ticks): state={}, score={}",
                    report.duration_sec,
                    report.ticks_simulated,
                    report.scenario_state,
                    report.score
                );
                if !report.completed_objectives.is_empty() {
                    println!("  Completed objectives: {:?}", report.completed_objectives);
                }
                if !report.triggered_events.is_empty() {
                    println!("  Triggered events: {:?}", report.triggered_events);
                }
                if !report.audio_cues_fired.is_empty() {
                    println!("  Audio cues fired: {:?}", report.audio_cues_fired);
                }
                for b in &report.bodies {
                    println!(
                        "  [{}] {}: pos {:?} -> {:?}, visible={}, destroyed={}",
                        b.index,
                        b.name,
                        b.initial_translation,
                        b.final_translation,
                        b.visible,
                        b.destroyed
                    );
                }
            }
        }

        Commands::Gym { command } => run_gym(command),
        Commands::Mcp => {
            three_live_compiler::mcp::register_render_pose_hook(cli_joints::mcp_render_pose_hook);
            if let Err(e) = run_mcp_stdio_server() {
                eprintln!("MCP server error: {}", e);
                std::process::exit(1);
            }
        }
        Commands::Link { input, qr, base, json } => {
            let source = match fs::read(&input).map(String::from_utf8) {
                Ok(Ok(s)) => s,
                Ok(Err(_)) => {
                    eprintln!("Input script is not valid UTF-8");
                    std::process::exit(1);
                }
                Err(e) => {
                    eprintln!("Error reading input file {:?}: {}", input, e);
                    std::process::exit(1);
                }
            };
            let filename = input.to_string_lossy().to_string();
            match three_live_compiler::scene_link::build_scene_link(&source, &filename, &base) {
                Ok(link) => {
                    if json {
                        let mut value = link.to_json();
                        if qr {
                            if let Some(code) = link.qr.as_ref() {
                                value["qrText"] = serde_json::json!(code.to_terminal_string(2));
                            }
                        }
                        println!("{}", serde_json::to_string_pretty(&value).unwrap_or_default());
                    } else {
                        println!("{}", link.summary());
                        println!("\n{}", link.url);
                        if qr {
                            match link.qr.as_ref() {
                                Some(code) => println!("\n{}", code.to_terminal_string(2)),
                                None => println!(
                                    "\nThe link is {} characters, too long for a QR code a phone \
                                     can scan from a screen (max {}). Open it on this computer \
                                     and send it to your phone instead.",
                                    link.url.len(),
                                    three_live_compiler::scene_link::MAX_QR_URL_LEN
                                ),
                            }
                        }
                    }
                }
                Err(e) => {
                    eprintln!("{e}");
                    std::process::exit(1);
                }
            }
        }
        Commands::FromImage {
            input,
            output,
            glb,
            usdz,
            render,
            prompt,
            priors,
            ai_endpoint,
            ai_model,
            max_repairs,
            visual_turns,
            no_quad_view,
            save_steps,
            json,
        } => {
            let priors_val = if let Some(ref priors_path) = priors {
                let raw = match fs::read_to_string(priors_path) {
                    Ok(s) => s,
                    Err(e) => {
                        eprintln!("Error reading --priors {:?}: {}", priors_path, e);
                        std::process::exit(1);
                    }
                };
                match serde_json::from_str::<serde_json::Value>(&raw) {
                    Ok(v) => Some(v),
                    Err(e) => {
                        eprintln!("Error parsing --priors JSON {:?}: {}", priors_path, e);
                        std::process::exit(1);
                    }
                }
            } else {
                None
            };

            let endpoint = ai_endpoint
                .filter(|s| !s.trim().is_empty())
                .or_else(|| {
                    std::env::var("THREE_LIVE_AI_ENDPOINT").ok().filter(|s| !s.trim().is_empty())
                })
                .unwrap_or_else(|| three_live_compiler::ai_image::DEFAULT_AI_ENDPOINT.to_string());
            let model = ai_model
                .filter(|s| !s.trim().is_empty())
                .or_else(|| {
                    std::env::var("THREE_LIVE_AI_MODEL").ok().filter(|s| !s.trim().is_empty())
                })
                .unwrap_or_else(|| three_live_compiler::ai_image::DEFAULT_AI_MODEL.to_string());
            let api_key = std::env::var("THREE_LIVE_AI_KEY")
                .ok()
                .or_else(|| std::env::var("OPENAI_API_KEY").ok());

            let cfg = three_live_compiler::ai_image::FromImageConfig {
                image_spec: input,
                prompt,
                priors: priors_val,
                max_repairs: max_repairs.min(5),
                visual_turns: visual_turns.min(three_live_compiler::ai_image::MAX_VISUAL_TURNS),
                include_quad_view: !no_quad_view,
                save_steps_dir: save_steps,
            };
            let (report, ref_img) = match three_live_compiler::ai_image::compile_from_image_http(
                &cfg,
                &endpoint,
                api_key.as_deref(),
                &model,
            ) {
                Ok(pair) => pair,
                Err(e) => {
                    eprintln!("from-image error: {}", e);
                    std::process::exit(1);
                }
            };

            if !report.applied {
                if json {
                    println!("{}", serde_json::to_string_pretty(&report).unwrap_or_default());
                } else {
                    eprintln!(
                        "from-image failed after {} turn(s): {}",
                        report.turns,
                        report.error.as_deref().unwrap_or("unknown error")
                    );
                }
                std::process::exit(1);
            }

            if let Some(ref out_js) = output {
                if let Err(e) = fs::write(out_js, &report.code) {
                    eprintln!("Error writing output script {:?}: {}", out_js, e);
                    std::process::exit(1);
                }
            }
            if let Some(ref out_glb) = glb {
                match transcode_three_to_glb(&report.code) {
                    Ok(bytes) => {
                        if let Err(e) = fs::write(out_glb, &bytes) {
                            eprintln!("Error writing GLB {:?}: {}", out_glb, e);
                            std::process::exit(1);
                        }
                    }
                    Err(e) => {
                        eprintln!("Error compiling GLB: {}", e);
                        std::process::exit(1);
                    }
                }
            }
            if let Some(ref out_usdz) = usdz {
                match transcode_three_to_usdz(&report.code) {
                    Ok(bytes) => {
                        if let Err(e) = fs::write(out_usdz, &bytes) {
                            eprintln!("Error writing USDZ {:?}: {}", out_usdz, e);
                            std::process::exit(1);
                        }
                    }
                    Err(e) => {
                        eprintln!("Error compiling USDZ: {}", e);
                        std::process::exit(1);
                    }
                }
            }
            if let Some(ref out_png) = render {
                if let Ok(scene) = three_live_compiler::validate_three_script(&report.code) {
                    let png_res = if let Some(ref img) = ref_img {
                        let cmp = three_live_compiler::compare_scene_to_reference(
                            &scene,
                            img,
                            [img.width, img.height],
                            RenderViewMode::Camera,
                            384,
                            false,
                            false,
                        );
                        three_live_compiler::encode_png_rgba_compressed(
                            cmp.width, cmp.height, &cmp.rgba,
                        )
                    } else {
                        let opts = RenderOptions {
                            width: 768,
                            height: 768,
                            view: RenderViewMode::Quad,
                            show_grid: true,
                            show_annotations: true,
                            label_override: None,
                            ..Default::default()
                        };
                        let (w, h, rgba) = render_scene_rgba(&scene, &opts);
                        encode_png_rgba(w, h, &rgba)
                    };
                    match png_res {
                        Ok(bytes) => {
                            if let Err(e) = fs::write(out_png, &bytes) {
                                eprintln!("Error writing render PNG {:?}: {}", out_png, e);
                                std::process::exit(1);
                            }
                        }
                        Err(e) => {
                            eprintln!("Error encoding render PNG: {}", e);
                            std::process::exit(1);
                        }
                    }
                }
            }

            if json {
                println!("{}", serde_json::to_string_pretty(&report).unwrap_or_default());
            } else if output.is_some() {
                println!(
                    "Reconstructed scene in {} turn(s) ({} meshes: {:?}) -> {:?}",
                    report.turns,
                    report.mesh_count,
                    report.mesh_names,
                    output.as_ref().unwrap()
                );
            } else {
                println!("{}", report.code);
            }
        }
    }
}
