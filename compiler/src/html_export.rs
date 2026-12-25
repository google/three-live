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

//! Standalone single-file offline HTML export for `three-live-cli convert`.
//!
//! Produces a self-contained HTML document that opens directly over `file://`
//! with zero network requests:
//!
//! - Inlines the selected `three-live` IIFE runtime bundle (`.min.js`) and any
//!   explicitly requested or auto-detected sidecar plugin bundles
//!   (`three-live-<name>.min.js`) as classic `<script>` tags with JS
//!   lexical-state HTML5 script-breakout escaping.
//! - In [`HtmlEmbedSource::Glb`] mode (default), emits `capabilities="none"`
//!   (disabling CDN network fetches while permitting local `blob:` URLs),
//!   compresses the compiled or pass-through GLB with RFC 1952 gzip level 9
//!   (via `miniz_oxide` + IEEE CRC-32, deterministic `MTIME = 0`),
//!   base64-encodes it, and bootstraps `<three-live id="viewer">` using the
//!   browser's native `DecompressionStream('gzip')` and a `model/gltf-binary`
//!   `Blob` URL.
//! - In [`HtmlEmbedSource::Script`] mode, embeds the raw Three.js authoring
//!   source inside `<script type="text/three-live">...</script>`, selects the
//!   runtime bundle(s) that include the script runner (`three-live.min.js`,
//!   plus `three-live-webgpu.min.js` when `--renderer=webgpu`), and configures
//!   `ThreeLive.ThreeLiveElement.sandboxEngineSource` from the tagged runtime
//!   `<script id="three-live-runtime">` so opaque-origin `file://` sessions
//!   use `inlineEngine: true` without failing on `importScripts('blob:null/...')`.
//!
//! Custom host templates (`--template`) use strict literal placeholder tokens
//! (no regex rewriting) substituted in a single pass so substituted payloads
//! are never re-scanned:
//!
//! - `<!--THREE_LIVE_SCRIPTS-->` (required): inline `<script>` tags for the
//!   runtime and opted-in / auto-detected plugins.
//! - `<!--THREE_LIVE_GLB_B64-->` (required for `glb` mode): pure single-line
//!   RFC 4648 base64 string of the gzip-9 compressed GLB bytes.
//! - `<!--THREE_LIVE_BOOTSTRAP-->` (optional): inline `<script>` tag that
//!   reads `#three-live-glb`, gunzips via `DecompressionStream('gzip')`, and
//!   assigns a `Blob` URL to `#viewer.src`.
//! - `<!--THREE_LIVE_SOURCE-->` (required for `script` mode): inline-script-
//!   escaped Three.js authoring source (placed inside `<script type="text/three-live">`).
//! - `{{TITLE}}` (optional): HTML-escaped document title.
//! - `{{VIEWER_ATTRS}}` (optional): HTML-attribute-escaped attribute list for
//!   `<three-live>` (e.g. `camera-controls renderer="webgpu" capabilities="none" mood="..."`).

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

/// Required placeholder token replaced with inline `<script>` tags for runtime + plugins.
pub const TOKEN_SCRIPTS: &str = "<!--THREE_LIVE_SCRIPTS-->";
/// Required placeholder token (in `glb` mode) replaced with pure RFC 4648 base64 of gzip-9 GLB bytes.
pub const TOKEN_GLB_B64: &str = "<!--THREE_LIVE_GLB_B64-->";
/// Optional placeholder token replaced with the default GLB decompression/bootstrap `<script>` tag.
pub const TOKEN_BOOTSTRAP: &str = "<!--THREE_LIVE_BOOTSTRAP-->";
/// Required placeholder token (in `script` mode) replaced with inline-script-escaped authoring JS.
pub const TOKEN_SOURCE: &str = "<!--THREE_LIVE_SOURCE-->";
/// Optional placeholder token replaced with the HTML-escaped page title.
pub const TOKEN_TITLE: &str = "{{TITLE}}";
/// Optional placeholder token replaced with HTML-attribute-escaped `<three-live>` attributes.
pub const TOKEN_VIEWER_ATTRS: &str = "{{VIEWER_ATTRS}}";

/// Maximum accepted length of a plugin slug passed to `--plugins`.
const MAX_PLUGIN_NAME_LEN: usize = 64;

/// Runtime / internal bundle slugs that cannot be passed to `--plugins`.
///
/// Prevents sidecar plugin lists from accidentally overwriting the selected renderer
/// (e.g. `--renderer=webgpu --plugins=viewer|full`) or inlining internal worker/compiler payloads.
pub const RESERVED_PLUGIN_SLUGS: &[&str] =
    &["viewer", "webgpu", "full", "compiler-bundle", "sandbox-engine", "index"];

/// Supported `<three-live navigation="...">` values.
pub const VALID_NAVIGATION_MODES: &[&str] = &["orbit", "walkthrough", "fly"];

/// Runtime bundle filename for the WebGPU (+ automatic WebGLBackend fallback) viewer.
pub const RUNTIME_WEBGPU_BUNDLE: &str = "three-live-webgpu.min.js";
/// Runtime bundle filename for the lean WebGL2 viewer.
pub const RUNTIME_WEBGL_VIEWER_BUNDLE: &str = "three-live-viewer.min.js";
/// Runtime bundle filename that includes the inline `<script type="text/three-live">` runner.
pub const RUNTIME_SCRIPT_BUNDLE: &str = "three-live.min.js";
/// Plugin bundle filename for offline `EXT_meshopt_compression` decoding.
pub const PLUGIN_MESHOPT_BUNDLE: &str = "three-live-meshopt.min.js";
/// Plugin bundle filename for first-person walkthrough / free-flight navigation.
pub const PLUGIN_WALKTHROUGH_BUNDLE: &str = "three-live-walkthrough.min.js";
/// Plugin bundle filename for declarative daylight / mood / sky / fog lighting.
pub const PLUGIN_LIGHTING_BUNDLE: &str = "three-live-lighting.min.js";

/// Lowest `quality` preset `max-active-local-lights` cap (`low` = 8); scenes with more
/// point/spot light instances auto-inline the lighting plugin's `LocalLightPool`.
pub const LOWEST_PRESET_MAX_ACTIVE_LOCAL_LIGHTS: usize = 8;
/// Plugin bundle filename for `KHR_interactivity` runtime execution.
pub const PLUGIN_INTERACTIVITY_BUNDLE: &str = "three-live-interactivity.min.js";
/// Plugin bundle filename for off-axis planar reflection mirrors.
pub const PLUGIN_MIRRORS_BUNDLE: &str = "three-live-mirrors.min.js";
/// Plugin bundle filename for deferred procedural PBR material preset hydration (P1a).
pub const PLUGIN_PROCEDURAL_BUNDLE: &str = "three-live-procedural.min.js";
/// Plugin bundle filename for `KHR_animation_pointer` playback and the animated / skinned
/// USDZ writer (UsdSkel, BlendShapes, `timeSamples`), omitted by the lean WebGL viewer.
pub const PLUGIN_ANIMATION_BUNDLE: &str = "three-live-animation.min.js";
/// Plugin bundle filename for named layer discovery, visibility toggling, soloing,
/// and the optional `layers-ui` panel (not bundled in core runtimes).
pub const PLUGIN_LAYERS_BUNDLE: &str = "three-live-layers.min.js";

/// Environment variable checked when `--dist-dir` is omitted.
pub const ENV_DIST_DIR: &str = "THREE_LIVE_DIST_DIR";

/// Selected Web renderer bundle for standalone HTML export.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum HtmlRenderer {
    /// `three-live-webgpu.min.js` (WebGPURenderer with automatic WebGLBackend fallback).
    #[default]
    WebGpu,
    /// `three-live-viewer.min.js` for GLB mode (`three-live.min.js` for script mode).
    WebGl,
}

impl HtmlRenderer {
    /// Returns the `<three-live renderer="...">` attribute value.
    pub fn viewer_attr_value(self) -> &'static str {
        match self {
            Self::WebGpu => "webgpu",
            Self::WebGl => "webgl2",
        }
    }
}

/// How the scene payload is embedded inside the exported HTML file.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum HtmlEmbedSource {
    /// Embed a gzip-9 compressed, base64-encoded binary GLB decoded via `DecompressionStream`.
    #[default]
    Glb,
    /// Embed raw Three.js authoring JavaScript inside `<script type="text/three-live">`.
    Script,
}

/// Borrowed payload embedded in a standalone HTML document.
#[derive(Clone, Copy, Debug)]
pub enum HtmlPayload<'a> {
    /// Raw (un-gzipped) binary GLB bytes.
    Glb(&'a [u8]),
    /// Raw Three.js authoring JS source string.
    Script(&'a str),
}

impl HtmlPayload<'_> {
    /// Returns the corresponding [`HtmlEmbedSource`] mode.
    pub fn mode(self) -> HtmlEmbedSource {
        match self {
            Self::Glb(_) => HtmlEmbedSource::Glb,
            Self::Script(_) => HtmlEmbedSource::Script,
        }
    }
}

/// Options controlling standalone HTML generation.
#[derive(Clone, Debug, Default)]
pub struct HtmlExportOptions {
    /// Target renderer bundle (`webgpu` or `webgl`).
    pub renderer: HtmlRenderer,
    /// Ordered list of sidecar plugin slugs (e.g. `["lighting", "walkthrough"]`).
    pub plugins: Vec<String>,
    /// Document `<title>` (plain text; will be HTML-escaped).
    pub title: String,
    /// Optional `<three-live mood="...">` attribute value (plain text; will be escaped).
    pub mood: Option<String>,
    /// Optional `<three-live navigation="...">` attribute (`orbit`, `walkthrough`, or `fly`).
    pub navigation: Option<String>,
    /// Optional `<three-live layers-ui="...">` attribute (`Some("")` emits bare `layers-ui`;
    /// `Some("top-right collapsed")` emits `layers-ui="top-right collapsed"`).
    pub layers_ui: Option<String>,
    /// Optional custom HTML template using strict placeholder tokens.
    pub custom_template: Option<String>,
}

/// A named JS bundle loaded from disk (or supplied in-memory in tests).
#[derive(Clone, Debug)]
pub struct InlinedScript {
    /// Bundle filename (e.g. `three-live-webgpu.min.js`).
    pub filename: String,
    /// Raw UTF-8 JavaScript source.
    pub source: String,
}

/// Features detected in a glTF 2.0 binary GLB JSON chunk for auto-plugin & warning reporting.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct GlbFeatureFlags {
    pub uses_meshopt: bool,
    pub uses_interactivity: bool,
    pub uses_lighting: bool,
    pub uses_planar_mirror: bool,
    pub uses_deferred_procedural: bool,
    pub uses_walkthrough: bool,
    pub uses_layers: bool,
    pub uses_draco: bool,
    pub uses_basisu: bool,
    /// `KHR_animation_pointer` channels, skins, or morph targets (pointer playback and
    /// animated / skinned AR Quick Look USDZ need `three-live-animation` in the lean viewer).
    pub uses_animation_ext: bool,
}

/// Resolved script plan returned by [`plan_export_scripts`], shared between CLI and library API.
#[derive(Clone, Debug)]
pub struct ScriptPlan {
    /// Ordered, deduplicated runtime + explicit + auto-inlined bundle filenames.
    pub filenames: Vec<String>,
    /// Auto-inlined `(filename, reason)` entries appended beyond explicit runtime/plugins.
    pub auto_inlined: Vec<(String, String)>,
    /// Non-fatal export-time warnings (missing optional auto-detected plugins, Draco/BasisU, etc.).
    pub warnings: Vec<String>,
}

/// Output of standalone HTML generation along with compact size telemetry and warnings.
#[derive(Clone, Debug)]
pub struct HtmlExportResult {
    /// Complete standalone UTF-8 HTML document.
    pub html: String,
    /// Filenames of the JS bundles inlined, in exact `<script>` tag order.
    pub scripts_inlined: Vec<String>,
    /// Filenames of sidecar plugins auto-inlined based on GLB features / options.
    pub auto_inlined: Vec<(String, String)>,
    /// Non-fatal warnings surfaced during planning/export.
    pub warnings: Vec<String>,
    /// Raw payload byte length (uncompressed GLB bytes or UTF-8 script bytes).
    pub raw_payload_bytes: usize,
    /// Gzip-9 compressed byte length (present for [`HtmlPayload::Glb`]).
    pub gzip_payload_bytes: Option<usize>,
    /// Base64 encoded byte length (present for [`HtmlPayload::Glb`]).
    pub base64_payload_bytes: Option<usize>,
}

/// Default full-viewport standalone HTML template for embedded gzipped GLB payloads.
pub const DEFAULT_GLB_TEMPLATE: &str = r#"<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>{{TITLE}}</title>
  <style>
    *, *::before, *::after { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; width: 100vw; height: 100vh; overflow: hidden; background: #111; }
    three-live { display: block; width: 100%; height: 100%; }
    #three-live-error {
      position: fixed; inset: 16px; margin: auto; max-width: 560px; height: fit-content;
      padding: 16px 20px; border-radius: 8px; background: #2b1111; color: #ffd7d7;
      border: 1px solid #a33; font: 14px/1.5 system-ui, -apple-system, sans-serif; z-index: 9999;
    }
  </style>
</head>
<body>
  <div id="three-live-error" role="alert" hidden></div>
  <!--THREE_LIVE_SCRIPTS-->
  <three-live id="viewer" {{VIEWER_ATTRS}}></three-live>
  <script id="three-live-glb" type="application/gzip+base64"><!--THREE_LIVE_GLB_B64--></script>
  <!--THREE_LIVE_BOOTSTRAP-->
</body>
</html>
"#;

/// Default full-viewport standalone HTML template for embedded `<script type="text/three-live">` scenes.
pub const DEFAULT_SCRIPT_TEMPLATE: &str = r#"<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>{{TITLE}}</title>
  <style>
    *, *::before, *::after { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; width: 100vw; height: 100vh; overflow: hidden; background: #111; }
    three-live { display: block; width: 100%; height: 100%; }
    #three-live-error {
      position: fixed; inset: 16px; margin: auto; max-width: 560px; height: fit-content;
      padding: 16px 20px; border-radius: 8px; background: #2b1111; color: #ffd7d7;
      border: 1px solid #a33; font: 14px/1.5 system-ui, -apple-system, sans-serif; z-index: 9999;
    }
  </style>
</head>
<body>
  <div id="three-live-error" role="alert" hidden></div>
  <!--THREE_LIVE_SCRIPTS-->
  <three-live id="viewer" {{VIEWER_ATTRS}}>
    <script type="text/three-live">
<!--THREE_LIVE_SOURCE-->
    </script>
  </three-live>
  <!--THREE_LIVE_BOOTSTRAP-->
</body>
</html>
"#;

/// Inline classic JS bootstrap that decodes `#three-live-glb` and loads it into `#viewer`.
pub const DEFAULT_GLB_BOOTSTRAP_JS: &str = r#"(async function () {
  var viewer = document.getElementById('viewer');
  var payloadEl = document.getElementById('three-live-glb');
  var errEl = document.getElementById('three-live-error');
  function showError(msg) {
    if (errEl) {
      errEl.textContent = msg;
      errEl.hidden = false;
    }
    if (typeof console !== 'undefined' && console.error) {
      console.error('[three-live]', msg);
    }
  }
  function extractCause(ev) {
    var d = ev && ev.detail;
    if (!d) return '';
    if (typeof d === 'string') return d;
    if (typeof d.message === 'string' && d.message) return d.message;
    if (typeof d.error === 'string' && d.error) return d.error;
    if (d.error && typeof d.error.message === 'string' && d.error.message) return d.error.message;
    if (typeof d.sourceError === 'string' && d.sourceError) return d.sourceError;
    if (d.sourceError && typeof d.sourceError.message === 'string' && d.sourceError.message) return d.sourceError.message;
    return '';
  }
  try {
    if (!viewer || !payloadEl) {
      throw new Error('Missing #viewer or #three-live-glb element.');
    }
    if (typeof DecompressionStream !== 'function') {
      throw new Error('This browser does not support DecompressionStream("gzip"), which is required to open this standalone 3D scene.');
    }
    var b64 = (payloadEl.textContent || '').replace(/\s+/g, '');
    payloadEl.textContent = '';
    if (!b64) {
      throw new Error('Embedded GLB payload is empty.');
    }
    var bin = atob(b64);
    b64 = '';
    var gz = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) {
      gz[i] = bin.charCodeAt(i);
    }
    bin = '';
    var stream = new Blob([gz]).stream().pipeThrough(new DecompressionStream('gzip'));
    gz = null;
    var ab = await new Response(stream).arrayBuffer();
    var blob = new Blob([ab], { type: 'model/gltf-binary' });
    var url = URL.createObjectURL(blob);
    var revoked = false;
    function cleanup() {
      if (revoked) return;
      revoked = true;
      if (viewer.removeEventListener) {
        viewer.removeEventListener('load', onLoad);
        viewer.removeEventListener('error', onError);
      }
      if (window.removeEventListener) {
        window.removeEventListener('pagehide', cleanup);
      }
      URL.revokeObjectURL(url);
    }
    function onLoad(ev) {
      if (ev && ev.target !== undefined && ev.target !== viewer) return;
      cleanup();
    }
    function onError(ev) {
      if (ev && ev.target !== undefined && ev.target !== viewer) return;
      cleanup();
      var cause = extractCause(ev);
      showError('Failed to render embedded 3D scene' + (cause ? ': ' + cause : '.'));
    }
    viewer.addEventListener('load', onLoad);
    viewer.addEventListener('error', onError);
    window.addEventListener('pagehide', cleanup);
    if (window.customElements && typeof window.customElements.whenDefined === 'function' && !window.customElements.get('three-live')) {
      await window.customElements.whenDefined('three-live');
    }
    viewer.src = url;
  } catch (err) {
    showError('Failed to load embedded 3D scene: ' + (err && err.message ? err.message : String(err)));
  }
})();"#;

/// Lightweight error-banner listener emitted for embedded `<script type="text/three-live">` pages.
pub const DEFAULT_SCRIPT_ERROR_JS: &str = r#"(function () {
  var viewer = document.getElementById('viewer');
  var errEl = document.getElementById('three-live-error');
  if (!viewer || !errEl) return;
  viewer.addEventListener('error', function (ev) {
    if (ev && ev.target !== undefined && ev.target !== viewer) return;
    var d = ev && ev.detail;
    var cause = '';
    if (typeof d === 'string') cause = d;
    else if (d) {
      cause = (typeof d.message === 'string' && d.message)
        || (typeof d.error === 'string' && d.error)
        || (d.error && typeof d.error.message === 'string' && d.error.message)
        || (typeof d.sourceError === 'string' && d.sourceError)
        || (d.sourceError && typeof d.sourceError.message === 'string' && d.sourceError.message)
        || '';
    }
    errEl.textContent = 'Failed to run embedded 3D script' + (cause ? ': ' + cause : '.');
    errEl.hidden = false;
  });
})();"#;

/// Inline shim installed immediately after `<script id="three-live-runtime">` in script mode so
/// opaque-origin `file://` pages run sandbox workers with `inlineEngine: true`.
const SCRIPT_MODE_INLINE_ENGINE_SHIM: &str = "(function(){var _tlRt=document.getElementById('three-live-runtime');if(_tlRt&&window.ThreeLive&&window.ThreeLive.ThreeLiveElement){window.ThreeLive.ThreeLiveElement.sandboxEngineSource=_tlRt.textContent;}})();";

/// Derives a default document title from an input path's filename stem.
pub fn default_title_from_path(path: &Path) -> String {
    path.file_stem()
        .and_then(|s| s.to_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("three-live scene")
        .to_string()
}

/// Returns `true` when `path` ends with `.html` or `.htm` (ASCII case-insensitive).
pub fn is_html_output_path(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("html") || e.eq_ignore_ascii_case("htm"))
}

/// Compresses `data` into a deterministic RFC 1952 gzip stream at DEFLATE level 9.
///
/// Header uses `MTIME = 0`, `XFL = 2` (max compression), and `OS = 255` (unknown),
/// followed by raw RFC 1951 DEFLATE blocks from `miniz_oxide`, little-endian
/// IEEE 802.3 CRC-32, and little-endian `ISIZE` (`data.len() mod 2^32`).
pub fn gzip_compress_best(data: &[u8]) -> Vec<u8> {
    let deflate = miniz_oxide::deflate::compress_to_vec(data, 9);
    let crc = crate::usdz::calculate_crc32(data);
    let isize_le = (data.len() as u32).to_le_bytes();

    let mut out = Vec::with_capacity(10 + deflate.len() + 8);
    // RFC 1952 10-byte header: ID1, ID2, CM=deflate, FLG=0, MTIME=0, XFL=2 (max), OS=255.
    out.extend_from_slice(&[0x1f, 0x8b, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00, 0x02, 0xff]);
    out.extend_from_slice(&deflate);
    out.extend_from_slice(&crc.to_le_bytes());
    out.extend_from_slice(&isize_le);
    out
}

/// Escapes plain text for safe insertion into HTML text nodes (stripping raw NUL bytes).
pub fn escape_html(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '\0' => {}
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(ch),
        }
    }
    out
}

/// Escapes a value for a double-quoted HTML attribute (stripping NULs and collapsing CR/LF).
fn escape_html_attr(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '\0' => {}
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            '\r' | '\n' => out.push(' '),
            _ => out.push(ch),
        }
    }
    out
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum JsLexState {
    Code,
    SingleString,
    DoubleString,
    Template,
    LineComment,
    BlockComment,
    Regex { in_char_class: bool },
}

fn needs_inline_script_escape(js: &str) -> bool {
    let bytes = js.as_bytes();
    if bytes.contains(&0) {
        return true;
    }
    let mut i = 0usize;
    while let Some(rel) = js[i..].find('<') {
        let pos = i + rel;
        if bytes.get(pos..pos + 8).is_some_and(|s| s.eq_ignore_ascii_case(b"</script")) {
            return true;
        }
        if bytes.get(pos..pos + 4) == Some(b"<!--") {
            return true;
        }
        i = pos + 1;
    }
    false
}

fn is_js_ident_start(b: u8) -> bool {
    b.is_ascii_alphabetic() || b == b'_' || b == b'$' || b >= 0x80
}

fn is_js_ident_continue(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_' || b == b'$' || b >= 0x80
}

fn keyword_allows_regex_after(ident: &str) -> bool {
    matches!(
        ident,
        "return"
            | "case"
            | "throw"
            | "in"
            | "instanceof"
            | "typeof"
            | "void"
            | "delete"
            | "new"
            | "yield"
            | "await"
            | "of"
            | "else"
            | "do"
            | "export"
            | "default"
    )
}

fn keyword_cond_paren(ident: &str) -> bool {
    matches!(ident, "if" | "while" | "for" | "with")
}

/// Returns the byte length of a JS line terminator starting at `bytes[i..]` (`\n`, `\r`,
/// U+2028, or U+2029), or `0` if not at a line terminator.
fn js_line_terminator_len(bytes: &[u8], i: usize) -> usize {
    match bytes.get(i).copied() {
        Some(b'\n') | Some(b'\r') => 1,
        Some(0xE2)
            if bytes.get(i + 1) == Some(&0x80)
                && matches!(bytes.get(i + 2), Some(0xA8) | Some(0xA9)) =>
        {
            3
        }
        _ => 0,
    }
}

/// Escapes JavaScript source using a JS lexical-state scanner so it cannot break out of an
/// inline classic HTML `<script>` element while preserving valid JS semantics.
///
/// Handles code, `'...'` / `"..."` strings, `` `...` `` template literals (including nested
/// `${...}` expressions), `//` and `/* */` comments, and `/.../` regex literals (including
/// `[...]` character classes):
/// - **Strings & template literals**: `</script` (case-insensitive) → `<\/script`,
///   `<!--` → `\x3c!--` (folding a redundant leading `\` if present), `\0` → `\x00`.
/// - **Regex literals**: inside `[...]`, `</script` → `<\/script` (valid under default, `/u`,
///   and `/v` flags); outside `[...]`, `<` before `/script` → `\x3c` so `/` still closes the
///   regex; `<!--` → `\x3c!--`; `\0` → `\x00`.
/// - **Comments**: `</script` → `< /script`, `<!--` → `< !--`, `\0` stripped.
/// - **Code**: `</script` (e.g. `0</script/.source.length`) → `< ` + `/script...` (preserving
///   comparison `<` followed by regex literal `/script/`); `<!--` (Annex B
///   `SingleLineHTMLOpenComment` in classic `<script>`, whether at line start, trailing, or
///   `a<!--b`) → `//` (with a preceding space if right after `/` to prevent token pasting) and
///   enters `LineComment` state; `\0` stripped. `-->` in code is left untouched so `i-->0`
///   continues working (line-start `-->` still enters `LineComment` to keep string/regex state
///   aligned).
pub fn escape_inline_script(js: &str) -> String {
    if !needs_inline_script_escape(js) {
        return js.to_string();
    }

    let bytes = js.as_bytes();
    let len = bytes.len();
    let mut out = String::with_capacity(len + 32);
    let mut state = JsLexState::Code;
    let mut can_start_regex = true;
    let mut at_line_start = true;
    let mut after_dot = false;
    let mut last_keyword_is_cond = false;
    let mut paren_is_cond: Vec<bool> = Vec::new();
    let mut template_brace_depths: Vec<usize> = Vec::new();
    let mut i = 0usize;

    while i < len {
        let b = bytes[i];
        match state {
            JsLexState::Code => {
                if b == 0 {
                    i += 1;
                    continue;
                }
                let lt = js_line_terminator_len(bytes, i);
                if lt > 0 {
                    out.push_str(&js[i..i + lt]);
                    at_line_start = true;
                    i += lt;
                    continue;
                }
                if b == b' ' || b == b'\t' || b == 0x0B || b == 0x0C {
                    out.push(b as char);
                    i += 1;
                    continue;
                }
                // `//` line comment
                if b == b'/' && bytes.get(i + 1) == Some(&b'/') {
                    out.push_str("//");
                    state = JsLexState::LineComment;
                    i += 2;
                    continue;
                }
                // `/*` block comment
                if b == b'/' && bytes.get(i + 1) == Some(&b'*') {
                    out.push_str("/*");
                    state = JsLexState::BlockComment;
                    i += 2;
                    continue;
                }
                // Annex B line-start `-->` single-line HTML close comment (leave text intact,
                // track comment state so quotes inside don't confuse lexer).
                if at_line_start && bytes.get(i..i + 3) == Some(b"-->") {
                    out.push_str("-->");
                    state = JsLexState::LineComment;
                    i += 3;
                    continue;
                }
                // `<!--` in classic `<script>` code: ECMA-262 Annex B SingleLineHTMLOpenComment.
                if bytes.get(i..i + 4) == Some(b"<!--") {
                    if out.ends_with('/') {
                        out.push(' ');
                    }
                    out.push_str("//");
                    state = JsLexState::LineComment;
                    i += 4;
                    continue;
                }
                // `</script` in code (e.g. `0</script/.source.length`): break with space after `<`
                // and let the next iteration parse `/script/` as a regex literal.
                if b == b'<'
                    && bytes.get(i..i + 8).is_some_and(|s| s.eq_ignore_ascii_case(b"</script"))
                {
                    out.push_str("< ");
                    can_start_regex = true;
                    at_line_start = false;
                    after_dot = false;
                    last_keyword_is_cond = false;
                    i += 1;
                    continue;
                }
                // Regex literal vs division operator
                if b == b'/' {
                    out.push('/');
                    at_line_start = false;
                    after_dot = false;
                    last_keyword_is_cond = false;
                    if can_start_regex {
                        state = JsLexState::Regex { in_char_class: false };
                    } else {
                        // Division (`/`) or `/=`
                        if bytes.get(i + 1) == Some(&b'=') {
                            out.push('=');
                            i += 1;
                        }
                        can_start_regex = true;
                    }
                    i += 1;
                    continue;
                }
                // String & template literal openers
                if b == b'\'' {
                    out.push('\'');
                    state = JsLexState::SingleString;
                    at_line_start = false;
                    after_dot = false;
                    last_keyword_is_cond = false;
                    i += 1;
                    continue;
                }
                if b == b'"' {
                    out.push('"');
                    state = JsLexState::DoubleString;
                    at_line_start = false;
                    after_dot = false;
                    last_keyword_is_cond = false;
                    i += 1;
                    continue;
                }
                if b == b'`' {
                    out.push('`');
                    state = JsLexState::Template;
                    at_line_start = false;
                    after_dot = false;
                    last_keyword_is_cond = false;
                    i += 1;
                    continue;
                }
                // Identifiers & keywords
                if is_js_ident_start(b) {
                    let start = i;
                    let ch = js[i..].chars().next().unwrap();
                    i += ch.len_utf8();
                    while i < len && is_js_ident_continue(bytes[i]) {
                        let c = js[i..].chars().next().unwrap();
                        if c == '\u{2028}' || c == '\u{2029}' {
                            break;
                        }
                        i += c.len_utf8();
                    }
                    let ident = &js[start..i];
                    out.push_str(ident);
                    if after_dot {
                        can_start_regex = false;
                        last_keyword_is_cond = false;
                    } else {
                        can_start_regex = keyword_allows_regex_after(ident);
                        last_keyword_is_cond = keyword_cond_paren(ident);
                    }
                    after_dot = false;
                    at_line_start = false;
                    continue;
                }
                // Numeric literal
                if b.is_ascii_digit() {
                    let start = i;
                    i += 1;
                    while i < len
                        && (bytes[i].is_ascii_alphanumeric()
                            || bytes[i] == b'.'
                            || bytes[i] == b'_')
                    {
                        if (bytes[i] == b'e' || bytes[i] == b'E')
                            && matches!(bytes.get(i + 1), Some(b'+') | Some(b'-'))
                        {
                            i += 2;
                        } else {
                            i += 1;
                        }
                    }
                    out.push_str(&js[start..i]);
                    can_start_regex = false;
                    after_dot = false;
                    last_keyword_is_cond = false;
                    at_line_start = false;
                    continue;
                }
                // `++` / `--`
                if (b == b'+' && bytes.get(i + 1) == Some(&b'+'))
                    || (b == b'-' && bytes.get(i + 1) == Some(&b'-'))
                {
                    out.push(b as char);
                    out.push(b as char);
                    // Preserve `can_start_regex` for prefix `++`/`--` vs postfix (`false`).
                    // `++ /re/` is invalid either way; postfix `x++ / 2` is division.
                    can_start_regex = false;
                    after_dot = false;
                    last_keyword_is_cond = false;
                    at_line_start = false;
                    i += 2;
                    continue;
                }
                // `=>`
                if b == b'=' && bytes.get(i + 1) == Some(&b'>') {
                    out.push_str("=>");
                    can_start_regex = true;
                    after_dot = false;
                    last_keyword_is_cond = false;
                    at_line_start = false;
                    i += 2;
                    continue;
                }
                // Single ASCII punctuation
                out.push(b as char);
                at_line_start = false;
                match b {
                    b'(' => {
                        paren_is_cond.push(last_keyword_is_cond);
                        can_start_regex = true;
                        after_dot = false;
                    }
                    b')' => {
                        can_start_regex = paren_is_cond.pop().unwrap_or(false);
                        after_dot = false;
                    }
                    b'{' => {
                        if let Some(depth) = template_brace_depths.last_mut() {
                            *depth += 1;
                        }
                        can_start_regex = true;
                        after_dot = false;
                    }
                    b'}' => {
                        if let Some(depth) = template_brace_depths.last_mut() {
                            if *depth == 0 {
                                template_brace_depths.pop();
                                state = JsLexState::Template;
                            } else {
                                *depth -= 1;
                            }
                        }
                        can_start_regex = true;
                        after_dot = false;
                    }
                    b']' => {
                        can_start_regex = false;
                        after_dot = false;
                    }
                    b'.' => {
                        can_start_regex = false;
                        after_dot = true;
                    }
                    _ => {
                        can_start_regex = true;
                        after_dot = false;
                    }
                }
                last_keyword_is_cond = false;
                i += 1;
            }
            JsLexState::SingleString | JsLexState::DoubleString => {
                let quote = if state == JsLexState::SingleString { b'\'' } else { b'"' };
                if b == 0 {
                    out.push_str("\\x00");
                    i += 1;
                } else if b == b'\\' {
                    // Fold redundant `\` before `<!--` or `</script` so the escape stays exact.
                    if bytes.get(i + 1..i + 5) == Some(b"<!--") {
                        out.push_str("\\x3c!--");
                        i += 5;
                    } else if bytes
                        .get(i + 1..i + 9)
                        .is_some_and(|s| s.eq_ignore_ascii_case(b"</script"))
                    {
                        out.push_str("<\\/");
                        out.push_str(&js[i + 3..i + 9]);
                        i += 9;
                    } else {
                        out.push('\\');
                        i += 1;
                        if i < len {
                            if bytes[i] == 0 {
                                out.push_str("x00");
                                i += 1;
                            } else {
                                let ch = js[i..].chars().next().unwrap();
                                out.push(ch);
                                i += ch.len_utf8();
                            }
                        }
                    }
                } else if b == quote {
                    out.push(quote as char);
                    state = JsLexState::Code;
                    can_start_regex = false;
                    i += 1;
                } else if b == b'<'
                    && bytes.get(i..i + 8).is_some_and(|s| s.eq_ignore_ascii_case(b"</script"))
                {
                    out.push_str("<\\/");
                    out.push_str(&js[i + 2..i + 8]);
                    i += 8;
                } else if bytes.get(i..i + 4) == Some(b"<!--") {
                    out.push_str("\\x3c!--");
                    i += 4;
                } else {
                    let ch = js[i..].chars().next().unwrap();
                    out.push(ch);
                    i += ch.len_utf8();
                }
            }
            JsLexState::Template => {
                if b == 0 {
                    out.push_str("\\x00");
                    i += 1;
                } else if b == b'\\' {
                    if bytes.get(i + 1..i + 5) == Some(b"<!--") {
                        out.push_str("\\x3c!--");
                        i += 5;
                    } else if bytes
                        .get(i + 1..i + 9)
                        .is_some_and(|s| s.eq_ignore_ascii_case(b"</script"))
                    {
                        out.push_str("<\\/");
                        out.push_str(&js[i + 3..i + 9]);
                        i += 9;
                    } else {
                        out.push('\\');
                        i += 1;
                        if i < len {
                            if bytes[i] == 0 {
                                out.push_str("x00");
                                i += 1;
                            } else {
                                let ch = js[i..].chars().next().unwrap();
                                out.push(ch);
                                i += ch.len_utf8();
                            }
                        }
                    }
                } else if b == b'`' {
                    out.push('`');
                    state = JsLexState::Code;
                    can_start_regex = false;
                    i += 1;
                } else if b == b'$' && bytes.get(i + 1) == Some(&b'{') {
                    out.push_str("${");
                    template_brace_depths.push(0);
                    state = JsLexState::Code;
                    can_start_regex = true;
                    at_line_start = false;
                    after_dot = false;
                    last_keyword_is_cond = false;
                    i += 2;
                } else if b == b'<'
                    && bytes.get(i..i + 8).is_some_and(|s| s.eq_ignore_ascii_case(b"</script"))
                {
                    out.push_str("<\\/");
                    out.push_str(&js[i + 2..i + 8]);
                    i += 8;
                } else if bytes.get(i..i + 4) == Some(b"<!--") {
                    out.push_str("\\x3c!--");
                    i += 4;
                } else {
                    let ch = js[i..].chars().next().unwrap();
                    out.push(ch);
                    i += ch.len_utf8();
                }
            }
            JsLexState::LineComment => {
                if b == 0 {
                    i += 1;
                    continue;
                }
                let lt = js_line_terminator_len(bytes, i);
                if lt > 0 {
                    out.push_str(&js[i..i + lt]);
                    state = JsLexState::Code;
                    at_line_start = true;
                    i += lt;
                } else if b == b'<'
                    && bytes.get(i..i + 8).is_some_and(|s| s.eq_ignore_ascii_case(b"</script"))
                {
                    out.push_str("< /");
                    out.push_str(&js[i + 2..i + 8]);
                    i += 8;
                } else if bytes.get(i..i + 4) == Some(b"<!--") {
                    out.push_str("< !--");
                    i += 4;
                } else {
                    let ch = js[i..].chars().next().unwrap();
                    out.push(ch);
                    i += ch.len_utf8();
                }
            }
            JsLexState::BlockComment => {
                if b == 0 {
                    i += 1;
                    continue;
                }
                if b == b'*' && bytes.get(i + 1) == Some(&b'/') {
                    out.push_str("*/");
                    state = JsLexState::Code;
                    i += 2;
                    continue;
                }
                let lt = js_line_terminator_len(bytes, i);
                if lt > 0 {
                    out.push_str(&js[i..i + lt]);
                    at_line_start = true;
                    i += lt;
                } else if b == b'<'
                    && bytes.get(i..i + 8).is_some_and(|s| s.eq_ignore_ascii_case(b"</script"))
                {
                    out.push_str("< /");
                    out.push_str(&js[i + 2..i + 8]);
                    i += 8;
                } else if bytes.get(i..i + 4) == Some(b"<!--") {
                    out.push_str("< !--");
                    i += 4;
                } else {
                    let ch = js[i..].chars().next().unwrap();
                    out.push(ch);
                    i += ch.len_utf8();
                }
            }
            JsLexState::Regex { in_char_class } => {
                if b == 0 {
                    out.push_str("\\x00");
                    i += 1;
                } else if b == b'\\' {
                    if bytes.get(i + 1..i + 5) == Some(b"<!--") {
                        out.push_str("\\x3c!--");
                        i += 5;
                    } else if in_char_class
                        && bytes
                            .get(i + 1..i + 9)
                            .is_some_and(|s| s.eq_ignore_ascii_case(b"</script"))
                    {
                        out.push_str("<\\/");
                        out.push_str(&js[i + 3..i + 9]);
                        i += 9;
                    } else {
                        out.push('\\');
                        i += 1;
                        if i < len {
                            let ch = js[i..].chars().next().unwrap();
                            if ch == '\0' {
                                out.push_str("x00");
                            } else {
                                out.push(ch);
                            }
                            i += ch.len_utf8();
                        }
                    }
                } else if b == b'[' && !in_char_class {
                    out.push('[');
                    state = JsLexState::Regex { in_char_class: true };
                    i += 1;
                } else if b == b']' && in_char_class {
                    out.push(']');
                    state = JsLexState::Regex { in_char_class: false };
                    i += 1;
                } else if b == b'/' && !in_char_class {
                    out.push('/');
                    i += 1;
                    while i < len && bytes[i].is_ascii_alphabetic() {
                        out.push(bytes[i] as char);
                        i += 1;
                    }
                    state = JsLexState::Code;
                    can_start_regex = false;
                } else if js_line_terminator_len(bytes, i) > 0 {
                    // Defensive recovery on unterminated regex literal.
                    let lt = js_line_terminator_len(bytes, i);
                    out.push_str(&js[i..i + lt]);
                    state = JsLexState::Code;
                    at_line_start = true;
                    can_start_regex = true;
                    i += lt;
                } else if b == b'<'
                    && bytes.get(i..i + 8).is_some_and(|s| s.eq_ignore_ascii_case(b"</script"))
                {
                    if in_char_class {
                        out.push_str("<\\/");
                        out.push_str(&js[i + 2..i + 8]);
                        i += 8;
                    } else {
                        // Escape `<` as `\x3c` so the following `/` still terminates the regex.
                        out.push_str("\\x3c");
                        i += 1;
                    }
                } else if bytes.get(i..i + 4) == Some(b"<!--") {
                    out.push_str("\\x3c!--");
                    i += 4;
                } else {
                    let ch = js[i..].chars().next().unwrap();
                    out.push(ch);
                    i += ch.len_utf8();
                }
            }
        }
    }

    out
}

/// Validates and normalizes a `<three-live navigation="...">` mode (`orbit`, `walkthrough`, `fly`).
pub fn validate_navigation(raw: &str) -> Result<&'static str, String> {
    let trimmed = raw.trim();
    if trimmed.eq_ignore_ascii_case("orbit") {
        Ok("orbit")
    } else if trimmed.eq_ignore_ascii_case("walkthrough") {
        Ok("walkthrough")
    } else if trimmed.eq_ignore_ascii_case("fly") {
        Ok("fly")
    } else {
        Err(format!(
            "Invalid --navigation value {:?}: expected one of {}.",
            trimmed,
            VALID_NAVIGATION_MODES.join(", ")
        ))
    }
}

/// Returns `true` when `mood` activates the lighting runtime (non-empty and not `off|none|false`).
pub fn mood_enables_lighting(mood: Option<&str>) -> bool {
    let Some(raw) = mood else {
        return false;
    };
    let trimmed = raw.trim();
    !trimmed.is_empty()
        && !trimmed.eq_ignore_ascii_case("off")
        && !trimmed.eq_ignore_ascii_case("none")
        && !trimmed.eq_ignore_ascii_case("false")
}

/// Returns `true` when `layers_ui` enables the `layers-ui` panel (any value other than `"false"`).
pub fn layers_ui_enables_layers(raw: Option<&str>) -> bool {
    raw.is_some_and(|s| !s.trim().eq_ignore_ascii_case("false"))
}

fn trim_ascii_bytes(mut bytes: &[u8]) -> &[u8] {
    while let Some((&first, rest)) = bytes.split_first() {
        if first.is_ascii_whitespace() {
            bytes = rest;
        } else {
            break;
        }
    }
    while let Some((&last, rest)) = bytes.split_last() {
        if last.is_ascii_whitespace() {
            bytes = rest;
        } else {
            break;
        }
    }
    bytes
}

fn find_bytes(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || needle.len() > haystack.len() {
        return None;
    }
    haystack.windows(needle.len()).position(|w| w == needle)
}

/// Scans HTML raw-text content (`<script>` / `<style>`) from `start` for the
/// matching ASCII case-insensitive closing tag `</tag...>` and returns the byte
/// index immediately following `>`.
fn find_raw_text_end_tag(bytes: &[u8], start: usize, tag: &[u8]) -> Option<usize> {
    let mut k = start;
    while k + 2 + tag.len() < bytes.len() {
        if bytes[k] == b'<'
            && bytes[k + 1] == b'/'
            && bytes[k + 2..k + 2 + tag.len()].eq_ignore_ascii_case(tag)
        {
            let after = k + 2 + tag.len();
            if matches!(bytes[after], b' ' | b'\t' | b'\r' | b'\n' | b'/' | b'>') {
                let mut end = after;
                while end < bytes.len() && bytes[end] != b'>' {
                    end += 1;
                }
                return Some((end + 1).min(bytes.len()));
            }
        }
        k += 1;
    }
    None
}

/// Scans `<three-live ...>` / `<xr-live ...>` start tags in a custom HTML template
/// (operating strictly on byte slices so multi-byte UTF-8 never panics; skipping HTML
/// comments, `<script>`/`<style>` raw-text blocks, and quoted attribute values on all
/// start tags) and returns `true` when `layers-ui` (not `"false"`), `hidden-layers`,
/// or `solo-layer` is present.
fn template_requests_layers(template: &str) -> bool {
    let bytes = template.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i..].starts_with(b"<!--") {
            if let Some(end) = find_bytes(&bytes[i + 4..], b"-->") {
                i += 4 + end + 3;
                continue;
            }
            break;
        }
        if bytes[i] != b'<' {
            i += 1;
            continue;
        }
        let tag_start = i + 1;
        if tag_start >= bytes.len() || !bytes[tag_start].is_ascii_alphabetic() {
            i += 1;
            continue;
        }
        let mut tag_end = tag_start;
        while tag_end < bytes.len()
            && !bytes[tag_end].is_ascii_whitespace()
            && !matches!(bytes[tag_end], b'/' | b'>')
        {
            tag_end += 1;
        }
        let tag = &bytes[tag_start..tag_end];
        let is_viewer =
            tag.eq_ignore_ascii_case(b"three-live") || tag.eq_ignore_ascii_case(b"xr-live");
        let is_raw_text = tag.eq_ignore_ascii_case(b"script") || tag.eq_ignore_ascii_case(b"style");

        // Parse attributes up to the matching unquoted `>` for every start tag so
        // quoted values like `<div data-tpl="<three-live layers-ui>">` are skipped cleanly.
        let mut j = tag_end;
        while j < bytes.len() {
            while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                j += 1;
            }
            if j >= bytes.len() || bytes[j] == b'>' {
                if j < bytes.len() {
                    j += 1;
                }
                break;
            }
            if bytes[j] == b'/' {
                j += 1;
                continue;
            }
            // Skip template tokens like `{{VIEWER_ATTRS}}`.
            if bytes[j..].starts_with(b"{{") {
                if let Some(close) = find_bytes(&bytes[j + 2..], b"}}") {
                    j += 2 + close + 2;
                    continue;
                }
            }
            let name_start = j;
            while j < bytes.len()
                && !bytes[j].is_ascii_whitespace()
                && !matches!(bytes[j], b'=' | b'>' | b'/')
            {
                j += 1;
            }
            let attr_name = &bytes[name_start..j];
            while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                j += 1;
            }
            let attr_val = if j < bytes.len() && bytes[j] == b'=' {
                j += 1;
                while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                    j += 1;
                }
                if j < bytes.len() && matches!(bytes[j], b'"' | b'\'') {
                    let quote = bytes[j];
                    j += 1;
                    let val_start = j;
                    while j < bytes.len() && bytes[j] != quote {
                        j += 1;
                    }
                    let val = &bytes[val_start..j];
                    if j < bytes.len() {
                        j += 1;
                    }
                    Some(val)
                } else {
                    let val_start = j;
                    while j < bytes.len() && !bytes[j].is_ascii_whitespace() && bytes[j] != b'>' {
                        j += 1;
                    }
                    Some(&bytes[val_start..j])
                }
            } else {
                None
            };
            if is_viewer {
                if attr_name.eq_ignore_ascii_case(b"layers-ui") {
                    if !attr_val.is_some_and(|v| trim_ascii_bytes(v).eq_ignore_ascii_case(b"false"))
                    {
                        return true;
                    }
                } else if attr_name.eq_ignore_ascii_case(b"hidden-layers")
                    || attr_name.eq_ignore_ascii_case(b"solo-layer")
                {
                    if attr_val.is_some_and(|v| !trim_ascii_bytes(v).is_empty()) {
                        return true;
                    }
                }
            }
        }
        if is_raw_text {
            match find_raw_text_end_tag(bytes, j, tag) {
                Some(after_end) => i = after_end,
                None => break,
            }
        } else {
            i = j;
        }
    }
    false
}

/// Validates and normalizes a single sidecar plugin slug (e.g. `"lighting"`, `"kit-architecture"`).
///
/// Rejects path separators, dots, traversal sequences, whitespace, leading/trailing/double
/// hyphens, overly long names, non-`[a-z0-9-]` characters, and [`RESERVED_PLUGIN_SLUGS`].
pub fn validate_plugin_name(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Plugin name cannot be empty.".to_string());
    }
    if trimmed.len() > MAX_PLUGIN_NAME_LEN {
        return Err(format!(
            "Invalid plugin name {:?}: exceeds maximum length of {} characters.",
            trimmed, MAX_PLUGIN_NAME_LEN
        ));
    }
    if trimmed.contains('/') || trimmed.contains('\\') || trimmed.contains("..") {
        return Err(format!(
            "Invalid plugin name {:?}: path separators and traversal segments are not allowed (pass short names like \"lighting\" or \"walkthrough\").",
            trimmed
        ));
    }
    let normalized = trimmed.to_ascii_lowercase();
    let bytes = normalized.as_bytes();
    if !bytes.first().is_some_and(u8::is_ascii_alphanumeric)
        || !bytes.last().is_some_and(u8::is_ascii_alphanumeric)
    {
        return Err(format!(
            "Invalid plugin name {:?}: must start and end with an ASCII letter or digit.",
            trimmed
        ));
    }
    let mut prev_dash = false;
    for &b in bytes {
        if b == b'-' {
            if prev_dash {
                return Err(format!(
                    "Invalid plugin name {:?}: consecutive hyphens are not allowed.",
                    trimmed
                ));
            }
            prev_dash = true;
        } else if b.is_ascii_lowercase() || b.is_ascii_digit() {
            prev_dash = false;
        } else {
            return Err(format!(
                "Invalid plugin name {:?}: only ASCII letters, digits, and single hyphens are allowed (pass e.g. \"lighting\", \"kit-architecture\").",
                trimmed
            ));
        }
    }
    if RESERVED_PLUGIN_SLUGS.contains(&normalized.as_str()) {
        return Err(format!(
            "Invalid plugin name {:?}: reserved runtime/internal bundle cannot be loaded via --plugins (reserved: {}; use --renderer=webgpu|webgl to choose the runtime).",
            trimmed,
            RESERVED_PLUGIN_SLUGS.join(", ")
        ));
    }
    Ok(normalized)
}

/// Returns the ordered runtime bundle filename(s) for `(renderer, mode)`.
///
/// - `Glb` + `WebGpu` -> `["three-live-webgpu.min.js"]`
/// - `Glb` + `WebGl` -> `["three-live-viewer.min.js"]`
/// - `Script` + `WebGpu` -> `["three-live.min.js", "three-live-webgpu.min.js"]`
///   (`three-live.min.js` installs the inline script runner; `three-live-webgpu.min.js`
///   registers the `webgpu` backend on the shared global registry.)
/// - `Script` + `WebGl` -> `["three-live.min.js"]`
pub fn resolve_runtime_filenames(renderer: HtmlRenderer, mode: HtmlEmbedSource) -> Vec<String> {
    match (mode, renderer) {
        (HtmlEmbedSource::Glb, HtmlRenderer::WebGpu) => vec![RUNTIME_WEBGPU_BUNDLE.to_string()],
        (HtmlEmbedSource::Glb, HtmlRenderer::WebGl) => {
            vec![RUNTIME_WEBGL_VIEWER_BUNDLE.to_string()]
        }
        (HtmlEmbedSource::Script, HtmlRenderer::WebGpu) => {
            vec![RUNTIME_SCRIPT_BUNDLE.to_string(), RUNTIME_WEBGPU_BUNDLE.to_string()]
        }
        (HtmlEmbedSource::Script, HtmlRenderer::WebGl) => vec![RUNTIME_SCRIPT_BUNDLE.to_string()],
    }
}

/// Resolves validated, deduplicated, order-preserving plugin filenames (`three-live-<name>.min.js`).
///
/// Splits any comma-separated elements, trims whitespace, ignores empty entries caused by
/// trailing commas when at least one slug is present, and rejects non-empty input slices that
/// yield zero plugin names (e.g. `--plugins=""` or `--plugins=",,,"`).
pub fn resolve_plugin_filenames<S: AsRef<str>>(plugins: &[S]) -> Result<Vec<String>, String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for entry in plugins {
        for part in entry.as_ref().split(',') {
            let trimmed = part.trim();
            if trimmed.is_empty() {
                continue;
            }
            let slug = validate_plugin_name(trimmed)?;
            if seen.insert(slug.clone()) {
                out.push(format!("three-live-{}.min.js", slug));
            }
        }
    }
    if !plugins.is_empty() && out.is_empty() {
        return Err(
            "--plugins was provided with no valid plugin names (pass e.g. --plugins=lighting,walkthrough)."
                .to_string(),
        );
    }
    Ok(out)
}

/// Resolves the full ordered, deduplicated list of runtime + explicit plugin bundle filenames.
pub fn resolve_script_filenames<S: AsRef<str>>(
    renderer: HtmlRenderer,
    mode: HtmlEmbedSource,
    plugins: &[S],
) -> Result<Vec<String>, String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for name in resolve_runtime_filenames(renderer, mode) {
        if seen.insert(name.clone()) {
            out.push(name);
        }
    }
    for name in resolve_plugin_filenames(plugins)? {
        if seen.insert(name.clone()) {
            out.push(name);
        }
    }
    Ok(out)
}

/// Plans the full set of scripts to inline (runtime + explicit plugins + auto-detected plugins)
/// and collects any non-fatal offline-export warnings.
///
/// Shared by both the CLI (`three-live-cli convert`) and [`export_standalone_html`].
pub fn plan_export_scripts(
    payload: HtmlPayload<'_>,
    options: &HtmlExportOptions,
    dist_dir: &Path,
) -> Result<ScriptPlan, String> {
    let mode = payload.mode();
    let nav = match options.navigation.as_deref() {
        Some(raw) if !raw.trim().is_empty() => Some(validate_navigation(raw)?),
        Some(_) => return Err(validate_navigation("").unwrap_err()),
        None => None,
    };

    let mut filenames = resolve_script_filenames(options.renderer, mode, &options.plugins)?;
    let mut auto_candidates: Vec<(&'static str, &'static str)> = Vec::new();
    let mut warnings = Vec::new();

    if matches!(nav, Some("walkthrough" | "fly")) {
        auto_candidates.push((
            PLUGIN_WALKTHROUGH_BUNDLE,
            "--navigation=walkthrough|fly (not bundled in core runtimes)",
        ));
    }
    if layers_ui_enables_layers(options.layers_ui.as_deref())
        || options.custom_template.as_deref().is_some_and(template_requests_layers)
    {
        auto_candidates.push((
            PLUGIN_LAYERS_BUNDLE,
            "layers-ui / hidden-layers / solo-layer attribute requested (not bundled in core runtimes)",
        ));
    }

    if let HtmlPayload::Glb(glb) = payload {
        let features = inspect_glb_features(glb);
        if features.uses_meshopt {
            auto_candidates.push((PLUGIN_MESHOPT_BUNDLE, "GLB uses EXT_meshopt_compression"));
        }
        if features.uses_walkthrough && nav.is_none() {
            auto_candidates.push((
                PLUGIN_WALKTHROUGH_BUNDLE,
                "GLB declares walkthrough/fly navigation metadata (not bundled in core runtimes)",
            ));
        }
        // Neither `three-live-webgpu.min.js` nor `three-live-viewer.min.js` bundles layers.ts.
        if features.uses_layers {
            auto_candidates.push((
                PLUGIN_LAYERS_BUNDLE,
                "GLB declares layer metadata (not bundled in core runtimes)",
            ));
        }
        // Neither `three-live-webgpu.min.js` nor `three-live-viewer.min.js` bundles procedural.ts.
        if features.uses_deferred_procedural {
            auto_candidates.push((
                PLUGIN_PROCEDURAL_BUNDLE,
                "GLB declares deferred procedural material presets",
            ));
        }
        // `three-live-viewer.min.js` (WebGL GLB mode) bundles no sidecar plugins: lighting
        // (daylight / moods / fog / sky + MOZ_lightmap + nearest-N local shadows), animation
        // (KHR_animation_pointer + animated / skinned USDZ), interactivity, and mirrors are opt-in.
        if options.renderer == HtmlRenderer::WebGl {
            if mood_enables_lighting(options.mood.as_deref()) || features.uses_lighting {
                auto_candidates.push((
                    PLUGIN_LIGHTING_BUNDLE,
                    "mood/lighting metadata with lean WebGL viewer",
                ));
            }
            if features.uses_animation_ext {
                auto_candidates.push((
                    PLUGIN_ANIMATION_BUNDLE,
                    "GLB declares KHR_animation_pointer / skins / morph targets with lean WebGL viewer",
                ));
            }
            if features.uses_interactivity {
                auto_candidates.push((
                    PLUGIN_INTERACTIVITY_BUNDLE,
                    "GLB declares KHR_interactivity with lean WebGL viewer",
                ));
            }
            if features.uses_planar_mirror {
                auto_candidates.push((
                    PLUGIN_MIRRORS_BUNDLE,
                    "GLB declares planarMirror with lean WebGL viewer",
                ));
            }
        }
        if features.uses_draco {
            warnings.push(
                "GLB declares KHR_draco_mesh_compression, which has no offline-inlined decoder bundle in standalone HTML (capabilities=\"none\" blocks CDN fetches). Re-export uncompressed, quantized, or with --compress=meshopt."
                    .to_string(),
            );
        }
        if features.uses_basisu {
            warnings.push(
                "GLB declares KHR_texture_basisu (KTX2/Basis Universal), whose WASM transcoder is not offline-inlined in standalone HTML (capabilities=\"none\" blocks CDN fetches)."
                    .to_string(),
            );
        }
    }

    let mut auto_inlined = Vec::new();
    let canon_dist = fs::canonicalize(dist_dir).ok();
    for (bundle, reason) in auto_candidates {
        if filenames.iter().any(|f| f == bundle) {
            continue;
        }
        let candidate_path = dist_dir.join(bundle);
        let contained_file = candidate_path.is_file()
            && canon_dist.as_ref().is_some_and(|cd| {
                fs::canonicalize(&candidate_path).is_ok_and(|cp| cp.starts_with(cd))
            });
        if contained_file {
            filenames.push(bundle.to_string());
            auto_inlined.push((bundle.to_string(), reason.to_string()));
        } else {
            warnings.push(format!(
                "{} requires {}, but it was not found inside {:?}; feature may not work offline.",
                reason, bundle, dist_dir
            ));
        }
    }

    Ok(ScriptPlan { filenames, auto_inlined, warnings })
}

/// Builds the HTML-attribute-escaped attribute string inserted into `{{VIEWER_ATTRS}}`.
///
/// Emits `capabilities="none"` in [`HtmlEmbedSource::Glb`] mode (blocking CDN fetches while
/// permitting local `blob:` URLs) and `capabilities="scripts"` in [`HtmlEmbedSource::Script`]
/// mode. Validates `--navigation` against [`VALID_NAVIGATION_MODES`].
pub fn build_viewer_attrs(
    options: &HtmlExportOptions,
    mode: HtmlEmbedSource,
) -> Result<String, String> {
    let caps = match mode {
        HtmlEmbedSource::Glb => "none",
        HtmlEmbedSource::Script => "scripts",
    };
    let mut attrs = vec![
        "camera-controls".to_string(),
        format!("renderer=\"{}\"", options.renderer.viewer_attr_value()),
        format!("capabilities=\"{}\"", caps),
    ];
    if let Some(ref mood) = options.mood {
        let trimmed = mood.trim();
        if !trimmed.is_empty() {
            attrs.push(format!("mood=\"{}\"", escape_html_attr(trimmed)));
        }
    }
    if let Some(ref nav) = options.navigation {
        let normalized = validate_navigation(nav)?;
        attrs.push(format!("navigation=\"{}\"", normalized));
    }
    if let Some(ref layers_ui) = options.layers_ui {
        let trimmed = layers_ui.trim();
        if trimmed.is_empty() {
            attrs.push("layers-ui".to_string());
        } else {
            attrs.push(format!("layers-ui=\"{}\"", escape_html_attr(trimmed)));
        }
    }
    Ok(attrs.join(" "))
}

/// Validates that a custom HTML template contains the required placeholder tokens for `mode`.
pub fn validate_template(template: &str, mode: HtmlEmbedSource) -> Result<(), String> {
    let mut missing = Vec::new();
    if !template.contains(TOKEN_SCRIPTS) {
        missing.push(TOKEN_SCRIPTS);
    }
    match mode {
        HtmlEmbedSource::Glb => {
            if !template.contains(TOKEN_GLB_B64) {
                missing.push(TOKEN_GLB_B64);
            }
        }
        HtmlEmbedSource::Script => {
            if !template.contains(TOKEN_SOURCE) {
                missing.push(TOKEN_SOURCE);
            }
        }
    }
    if missing.is_empty() {
        return Ok(());
    }
    Err(format!(
        "Custom HTML template is missing required placeholder token(s): {}. Supported tokens: {}, {}, {}, {}, {}, {}.",
        missing.join(", "),
        TOKEN_SCRIPTS,
        TOKEN_GLB_B64,
        TOKEN_BOOTSTRAP,
        TOKEN_SOURCE,
        TOKEN_TITLE,
        TOKEN_VIEWER_ATTRS
    ))
}

fn is_truthy_extra(v: &serde_json::Value) -> bool {
    !matches!(v, serde_json::Value::Null | serde_json::Value::Bool(false))
}

fn obj_has_lighting_keys(obj: &serde_json::Map<String, serde_json::Value>) -> bool {
    ["moods", "fog", "sky", "solar", "lighting", "reflectionProbes"]
        .iter()
        .any(|k| obj.get(*k).is_some_and(is_truthy_extra))
}

fn extras_has_lighting(extras: &serde_json::Value) -> bool {
    let Some(obj) = extras.as_object() else {
        return false;
    };
    if obj_has_lighting_keys(obj) {
        return true;
    }
    ["xr", "threeLive"]
        .iter()
        .any(|sub| obj.get(*sub).and_then(|v| v.as_object()).is_some_and(obj_has_lighting_keys))
}

fn extras_has_planar_mirror(extras: &serde_json::Value) -> bool {
    let Some(obj) = extras.as_object() else {
        return false;
    };
    if obj.get("planarMirror").is_some_and(is_truthy_extra) {
        return true;
    }
    ["xr", "threeLive"].iter().any(|sub| {
        obj.get(*sub)
            .and_then(|v| v.as_object())
            .and_then(|m| m.get("planarMirror"))
            .is_some_and(is_truthy_extra)
    })
}

fn extras_has_lightmap_moods(extras: &serde_json::Value) -> bool {
    let Some(obj) = extras.as_object() else {
        return false;
    };
    let has_valid_mood = |v: &serde_json::Value| {
        v.as_object().is_some_and(|m| {
            m.iter().any(|(k, entry)| {
                !matches!(k.as_str(), "__proto__" | "constructor" | "prototype")
                    && entry.is_object()
            })
        })
    };
    if obj.get("lightMapMoods").is_some_and(has_valid_mood)
        || obj.get("lightMapElectric").is_some_and(serde_json::Value::is_object)
    {
        return true;
    }
    ["xr", "threeLive"].iter().any(|sub| {
        obj.get(*sub).is_some_and(|v| {
            v.get("lightMapMoods").is_some_and(has_valid_mood)
                || v.get("lightMapElectric").is_some_and(serde_json::Value::is_object)
        })
    })
}

fn is_enabled_walkthrough_extra(v: &serde_json::Value) -> bool {
    match v {
        serde_json::Value::Bool(b) => *b,
        serde_json::Value::String(s) => {
            let t = s.trim();
            !t.is_empty()
                && !["false", "off", "none", "orbit", "0"].iter().any(|x| t.eq_ignore_ascii_case(x))
        }
        serde_json::Value::Object(m) => {
            !m.is_empty()
                && !["enabled", "active", "walkable"]
                    .iter()
                    .any(|k| m.get(*k) == Some(&serde_json::Value::Bool(false)))
                && m.get("mode").and_then(|mv| mv.as_str()).is_none_or(|s| {
                    let t = s.trim();
                    !["orbit", "off", "none", "false"].iter().any(|x| t.eq_ignore_ascii_case(x))
                })
        }
        _ => false,
    }
}

fn obj_has_walkthrough_keys(obj: &serde_json::Map<String, serde_json::Value>) -> bool {
    if obj.get("walkthrough").is_some_and(is_enabled_walkthrough_extra) {
        return true;
    }
    let is_wt_nav = |s: &str| {
        let t = s.trim();
        t.eq_ignore_ascii_case("walkthrough") || t.eq_ignore_ascii_case("fly")
    };
    match obj.get("navigation") {
        Some(serde_json::Value::String(s)) => is_wt_nav(s),
        Some(serde_json::Value::Object(m)) => {
            m.get("mode").and_then(|v| v.as_str()).is_some_and(is_wt_nav)
        }
        _ => false,
    }
}

fn extras_has_walkthrough(extras: &serde_json::Value) -> bool {
    let Some(obj) = extras.as_object() else {
        return false;
    };
    if obj_has_walkthrough_keys(obj) {
        return true;
    }
    ["xr", "threeLive"]
        .iter()
        .any(|sub| obj.get(*sub).and_then(|v| v.as_object()).is_some_and(obj_has_walkthrough_keys))
}

fn is_enabled_layers_extra(v: &serde_json::Value) -> bool {
    match v {
        serde_json::Value::Bool(b) => *b,
        serde_json::Value::Array(arr) => arr.iter().any(|item| match item {
            serde_json::Value::String(s) => !s.trim().is_empty(),
            serde_json::Value::Object(m) => {
                !m.is_empty()
                    && !["enabled", "active"]
                        .iter()
                        .any(|k| m.get(*k) == Some(&serde_json::Value::Bool(false)))
            }
            _ => false,
        }),
        serde_json::Value::Object(m) => {
            !m.is_empty()
                && !["enabled", "active"]
                    .iter()
                    .any(|k| m.get(*k) == Some(&serde_json::Value::Bool(false)))
        }
        serde_json::Value::String(s) => {
            let t = s.trim();
            !t.is_empty()
                && !["false", "off", "none", "0"].iter().any(|x| t.eq_ignore_ascii_case(x))
        }
        _ => false,
    }
}

fn obj_has_layers_keys(obj: &serde_json::Map<String, serde_json::Value>) -> bool {
    if obj.get("layers").is_some_and(is_enabled_layers_extra) {
        return true;
    }
    obj.get("layer").and_then(serde_json::Value::as_str).is_some_and(|s| !s.trim().is_empty())
}

fn extras_has_layers(extras: &serde_json::Value) -> bool {
    let Some(obj) = extras.as_object() else {
        return false;
    };
    if obj_has_layers_keys(obj) {
        return true;
    }
    ["xr", "threeLive"]
        .iter()
        .any(|sub| obj.get(*sub).and_then(|v| v.as_object()).is_some_and(obj_has_layers_keys))
}

/// Inspects the JSON chunk of a glTF 2.0 binary GLB (`version == 2`) for extensions and extras
/// that require optional offline plugins or export-time decoder warnings.
pub fn inspect_glb_features(glb: &[u8]) -> GlbFeatureFlags {
    let mut flags = GlbFeatureFlags::default();
    if glb.len() < 20 || &glb[0..4] != b"glTF" {
        return flags;
    }
    let version = u32::from_le_bytes([glb[4], glb[5], glb[6], glb[7]]);
    if version != 2 {
        return flags;
    }
    let chunk_len = u32::from_le_bytes([glb[12], glb[13], glb[14], glb[15]]) as usize;
    let chunk_type = u32::from_le_bytes([glb[16], glb[17], glb[18], glb[19]]);
    if chunk_type != 0x4E4F534A {
        return flags;
    }
    let Some(json_end) = 20usize.checked_add(chunk_len) else {
        return flags;
    };
    let Some(json_bytes) = glb.get(20..json_end) else {
        return flags;
    };
    let Ok(root) = serde_json::from_slice::<serde_json::Value>(json_bytes) else {
        return flags;
    };

    let has_ext = |name: &str| {
        ["extensionsUsed", "extensionsRequired"].iter().any(|key| {
            root.get(*key)
                .and_then(|v| v.as_array())
                .is_some_and(|arr| arr.iter().filter_map(|v| v.as_str()).any(|e| e == name))
        })
    };

    flags.uses_meshopt = has_ext("EXT_meshopt_compression")
        || has_ext("KHR_meshopt_compression")
        || crate::glb_compress::has_meshopt_buffer_views(&root);
    flags.uses_interactivity = has_ext("KHR_interactivity")
        || root
            .get("extensions")
            .and_then(|e| e.get("KHR_interactivity"))
            .is_some_and(serde_json::Value::is_object);
    flags.uses_draco = has_ext("KHR_draco_mesh_compression")
        || root.get("meshes").and_then(|v| v.as_array()).is_some_and(|ms| {
            ms.iter().any(|m| {
                m.get("primitives").and_then(|p| p.as_array()).is_some_and(|ps| {
                    ps.iter().any(|p| {
                        p.get("extensions")
                            .and_then(|e| e.get("KHR_draco_mesh_compression"))
                            .is_some_and(serde_json::Value::is_object)
                    })
                })
            })
        });
    flags.uses_basisu = has_ext("KHR_texture_basisu")
        || root.get("textures").and_then(|v| v.as_array()).is_some_and(|ts| {
            ts.iter().any(|t| {
                t.get("extensions")
                    .and_then(|e| e.get("KHR_texture_basisu"))
                    .is_some_and(serde_json::Value::is_object)
            })
        });
    flags.uses_lighting = has_ext("MOZ_lightmap");

    let arr_of = |key: &str| root.get(key).and_then(|v| v.as_array());
    let pointer_channels = arr_of("animations").is_some_and(|anims| {
        anims.iter().any(|a| {
            a.get("channels").and_then(|c| c.as_array()).is_some_and(|chs| {
                chs.iter().any(|ch| {
                    ch.get("target").and_then(|t| t.get("path")).and_then(|p| p.as_str())
                        == Some("pointer")
                })
            })
        })
    });
    let has_skins = arr_of("skins").is_some_and(|s| !s.is_empty());
    let has_morphs = arr_of("meshes").is_some_and(|meshes| {
        meshes.iter().any(|m| {
            m.get("primitives").and_then(|p| p.as_array()).is_some_and(|prims| {
                prims.iter().any(|p| {
                    p.get("targets").and_then(|t| t.as_array()).is_some_and(|t| !t.is_empty())
                })
            })
        })
    });
    flags.uses_animation_ext =
        has_ext("KHR_animation_pointer") || pointer_channels || has_skins || has_morphs;

    // `max-active-local-lights` pooling ships with `three-live/lighting`: inline it when
    // the scene instantiates more point/spot lights than the lowest quality cap.
    let punctual_kinds: Vec<bool> = root
        .get("extensions")
        .and_then(|e| e.get("KHR_lights_punctual"))
        .and_then(|k| k.get("lights"))
        .and_then(|l| l.as_array())
        .map(|ls| {
            ls.iter()
                .map(|l| matches!(l.get("type").and_then(|t| t.as_str()), Some("point" | "spot")))
                .collect()
        })
        .unwrap_or_default();
    if !punctual_kinds.is_empty() {
        let local_instances = arr_of("nodes").map_or(0, |nodes| {
            nodes
                .iter()
                .filter_map(|n| {
                    n.get("extensions")
                        .and_then(|e| e.get("KHR_lights_punctual"))
                        .and_then(|k| k.get("light"))
                        .and_then(serde_json::Value::as_u64)
                })
                .filter(|&i| punctual_kinds.get(i as usize).copied().unwrap_or(false))
                .count()
        });
        if local_instances > LOWEST_PRESET_MAX_ACTIVE_LOCAL_LIGHTS {
            flags.uses_lighting = true;
        }
    }

    if let Some(mats) = arr_of("materials") {
        if mats.iter().any(|m| {
            m.get("extensions")
                .and_then(|e| e.get("MOZ_lightmap"))
                .is_some_and(serde_json::Value::is_object)
                || m.get("extras").is_some_and(extras_has_lightmap_moods)
        }) {
            flags.uses_lighting = true;
        }
    }

    for root_extras in
        [root.get("asset").and_then(|a| a.get("extras")), root.get("extras")].into_iter().flatten()
    {
        if extras_has_lighting(root_extras) {
            flags.uses_lighting = true;
        }
        if extras_has_walkthrough(root_extras) {
            flags.uses_walkthrough = true;
        }
        if extras_has_layers(root_extras) {
            flags.uses_layers = true;
        }
    }
    for array_key in ["scenes", "nodes"] {
        if let Some(arr) = root.get(array_key).and_then(|v| v.as_array()) {
            for item in arr {
                if let Some(extras) = item.get("extras") {
                    if !flags.uses_lighting && extras_has_lighting(extras) {
                        flags.uses_lighting = true;
                    }
                    if !flags.uses_planar_mirror && extras_has_planar_mirror(extras) {
                        flags.uses_planar_mirror = true;
                    }
                    if !flags.uses_walkthrough && extras_has_walkthrough(extras) {
                        flags.uses_walkthrough = true;
                    }
                    if !flags.uses_layers && extras_has_layers(extras) {
                        flags.uses_layers = true;
                    }
                }
            }
        }
    }
    if !flags.uses_layers {
        if let Some(meshes) = root.get("meshes").and_then(|v| v.as_array()) {
            if meshes.iter().filter_map(|item| item.get("extras")).any(extras_has_layers) {
                flags.uses_layers = true;
            }
        }
    }
    if !flags.uses_planar_mirror {
        for array_key in ["meshes", "materials"] {
            if let Some(arr) = root.get(array_key).and_then(|v| v.as_array()) {
                if arr.iter().filter_map(|item| item.get("extras")).any(extras_has_planar_mirror) {
                    flags.uses_planar_mirror = true;
                    break;
                }
            }
        }
    }

    if let Some(mats) = root.get("materials").and_then(|v| v.as_array()) {
        for m in mats {
            if let Some(e) = m.get("extras") {
                if !flags.uses_deferred_procedural
                    && crate::material_preset::parse_deferred_material_recipe(e).is_some()
                {
                    flags.uses_deferred_procedural = true;
                }
                if !flags.uses_lighting && extras_has_lightmap_moods(e) {
                    flags.uses_lighting = true;
                }
            }
        }
    }

    flags
}

/// Returns `true` if a binary glTF 2.0 GLB declares `EXT_meshopt_compression` or
/// `KHR_meshopt_compression`.
pub fn glb_uses_meshopt(glb: &[u8]) -> bool {
    inspect_glb_features(glb).uses_meshopt
}

/// Builds the ordered list of candidate `dist` directories probed during auto-discovery.
fn dist_dir_candidates(
    exe_dir: Option<&Path>,
    cwd: Option<&Path>,
    manifest_dir: &Path,
) -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    if let Some(dir) = exe_dir {
        candidates.push(dir.to_path_buf());
        candidates.push(dir.join("dist"));
        candidates.push(dir.join("three-live").join("dist"));
        // Probe parent, grandparent (`target/debug`), and great-grandparent (`compiler/target/debug`).
        let mut ancestor = dir.parent();
        for _ in 0..3 {
            let Some(a) = ancestor else { break };
            candidates.push(a.join("three-live").join("dist"));
            candidates.push(a.join("dist"));
            ancestor = a.parent();
        }
    }
    if let Some(dir) = cwd {
        candidates.push(dir.join("three-live").join("dist"));
        candidates.push(dir.join("dist"));
    }
    candidates.push(manifest_dir.join("..").join("three-live").join("dist"));
    candidates.push(manifest_dir.join("..").join("dist"));

    let mut seen = HashSet::new();
    candidates.retain(|p| seen.insert(p.clone()));
    candidates
}

/// Resolves the `three-live/dist` directory containing pre-built `.min.js` bundles.
///
/// Order of precedence:
/// 1. Explicit `explicit_dir` (`--dist-dir`).
/// 2. `THREE_LIVE_DIST_DIR` environment variable.
/// 3. Auto-discovered candidate directories (executable dir + 3 ancestor levels, `./three-live/dist`,
///    `./dist`, and compile-time `CARGO_MANIFEST_DIR/../{three-live/dist,dist}`) containing the
///    required runtime bundle(s).
pub fn resolve_dist_dir(
    explicit_dir: Option<&Path>,
    required_runtime: &[String],
) -> Result<PathBuf, String> {
    if let Some(dir) = explicit_dir {
        if dir.is_dir() {
            return Ok(dir.to_path_buf());
        }
        return Err(format!(
            "--dist-dir {:?} is not an existing directory. Pass the path to three-live/dist (built via `npm run build`).",
            dir
        ));
    }
    if let Some(env_val) = std::env::var_os(ENV_DIST_DIR).filter(|s| !s.is_empty()) {
        let dir = PathBuf::from(env_val);
        if dir.is_dir() {
            return Ok(dir);
        }
        return Err(format!("{} ({:?}) is not an existing directory.", ENV_DIST_DIR, dir));
    }

    let exe_path = std::env::current_exe().ok();
    let cwd_path = std::env::current_dir().ok();
    let candidates = dist_dir_candidates(
        exe_path.as_deref().and_then(Path::parent),
        cwd_path.as_deref(),
        Path::new(env!("CARGO_MANIFEST_DIR")),
    );

    let has_runtime =
        |dir: &Path| dir.is_dir() && required_runtime.iter().all(|f| dir.join(f).is_file());
    if let Some(found) = candidates.iter().find(|d| has_runtime(d)) {
        return Ok(found.clone());
    }
    // Second pass: return the first existing dir that holds any `three-live*.min.js` so
    // `check_scripts_exist` / `load_scripts_from_dir` report exact missing bundle name(s).
    let has_any_bundle = |dir: &Path| {
        fs::read_dir(dir).ok().is_some_and(|entries| {
            entries.flatten().any(|e| {
                e.file_name()
                    .to_str()
                    .is_some_and(|n| n.starts_with("three-live") && n.ends_with(".min.js"))
            })
        })
    };
    if let Some(found) = candidates.iter().find(|d| d.is_dir() && has_any_bundle(d)) {
        return Ok(found.clone());
    }

    let searched: Vec<String> = candidates.iter().map(|p| format!("  - {}", p.display())).collect();
    Err(format!(
        "Could not locate three-live dist directory containing {}. Searched:\n{}\nBuild the web bundles with `npm run build` (or `node scripts/build.js`) or pass `--dist-dir <path>` (or set {}).",
        required_runtime.join(", "),
        searched.join("\n"),
        ENV_DIST_DIR
    ))
}

/// Lists sorted sidecar plugin slugs available in `dist_dir` (excluding [`RESERVED_PLUGIN_SLUGS`]).
fn list_available_plugins(dist_dir: &Path) -> Vec<String> {
    let Ok(entries) = fs::read_dir(dist_dir) else {
        return Vec::new();
    };
    let mut names = Vec::new();
    for entry in entries.flatten() {
        if !entry.path().is_file() {
            continue;
        }
        let fname = entry.file_name();
        let Some(s) = fname.to_str() else { continue };
        if let Some(slug) = s.strip_prefix("three-live-").and_then(|r| r.strip_suffix(".min.js")) {
            if !slug.is_empty() && !RESERVED_PLUGIN_SLUGS.contains(&slug) {
                names.push(slug.to_string());
            }
        }
    }
    names.sort();
    names
}

/// Verifies every bundle filename in `filenames` exists as a file inside `dist_dir` and does
/// not escape `dist_dir` via symlink, returning canonicalized paths in input order.
pub fn check_scripts_exist(
    dist_dir: &Path,
    filenames: &[String],
) -> Result<Vec<(String, PathBuf)>, String> {
    if !dist_dir.is_dir() {
        return Err(format!("Dist directory {:?} does not exist or is not a directory.", dist_dir));
    }
    let canon_dist = fs::canonicalize(dist_dir)
        .map_err(|e| format!("Failed to canonicalize dist directory {:?}: {}", dist_dir, e))?;

    let mut missing = Vec::new();
    let mut escaped = Vec::new();
    let mut resolved = Vec::with_capacity(filenames.len());
    for name in filenames {
        let path = dist_dir.join(name);
        if !path.is_file() {
            missing.push(name.clone());
            continue;
        }
        let canon_path = fs::canonicalize(&path)
            .map_err(|e| format!("Failed to canonicalize bundle {:?}: {}", path, e))?;
        if !canon_path.starts_with(&canon_dist) {
            escaped.push(format!("{} -> {}", name, canon_path.display()));
            continue;
        }
        resolved.push((name.clone(), canon_path));
    }
    if !escaped.is_empty() {
        return Err(format!(
            "Refusing to inline bundle symlink(s) escaping dist directory {:?}: {}.",
            canon_dist,
            escaped.join(", ")
        ));
    }
    if !missing.is_empty() {
        let available = list_available_plugins(dist_dir);
        let available_hint = if available.is_empty() {
            String::new()
        } else {
            format!("\nAvailable plugins in {:?}: {}", dist_dir, available.join(", "))
        };
        return Err(format!(
            "Missing required bundle file(s) in {:?}: {}.{}\nRun `npm run build` / `node scripts/build.js` or check `--plugins` and `--dist-dir`.",
            dist_dir,
            missing.join(", "),
            available_hint
        ));
    }
    Ok(resolved)
}

/// Loads every script filename in `filenames` from `dist_dir` (enforcing symlink containment
/// and collecting all missing files into a single actionable error before failing).
pub fn load_scripts_from_dir(
    dist_dir: &Path,
    filenames: &[String],
) -> Result<Vec<InlinedScript>, String> {
    let resolved = check_scripts_exist(dist_dir, filenames)?;
    let mut loaded = Vec::with_capacity(resolved.len());
    for (name, canon_path) in resolved {
        let source = fs::read_to_string(&canon_path)
            .map_err(|e| format!("Failed to read bundle {:?}: {}", canon_path, e))?;
        loaded.push(InlinedScript { filename: name, source });
    }
    Ok(loaded)
}

/// Replaces literal placeholder tokens in `template` in a single left-to-right pass so
/// inserted replacement text is never re-scanned for placeholder tokens.
fn single_pass_replace(template: &str, replacements: &[(&str, &str)]) -> String {
    let extra: usize = replacements
        .iter()
        .filter(|(tok, _)| template.contains(*tok))
        .map(|(_, val)| val.len())
        .sum();
    let mut out = String::with_capacity(template.len().saturating_add(extra));
    let mut pos = 0usize;

    while pos < template.len() {
        let Some(rel) = template[pos..].find(['<', '{']) else {
            out.push_str(&template[pos..]);
            break;
        };
        let hit = pos + rel;
        out.push_str(&template[pos..hit]);

        let rest = &template[hit..];
        let mut matched = false;
        for &(token, value) in replacements {
            if rest.starts_with(token) {
                out.push_str(value);
                pos = hit + token.len();
                matched = true;
                break;
            }
        }
        if !matched {
            // `<` and `{` are 1-byte ASCII characters.
            out.push_str(&template[hit..hit + 1]);
            pos = hit + 1;
        }
    }
    out
}

/// Formats inline `<script>` tags for `scripts`, escaping each script body safely.
///
/// In [`HtmlEmbedSource::Script`] mode, tags `three-live.min.js` with `id="three-live-runtime"`
/// and emits a 1-line inline shim immediately afterward to populate
/// `ThreeLive.ThreeLiveElement.sandboxEngineSource` so opaque-origin `file://` pages run with
/// `inlineEngine: true`.
fn render_inline_scripts(scripts: &[InlinedScript], mode: HtmlEmbedSource) -> String {
    let cap: usize = scripts.iter().map(|s| s.source.len() + 64).sum();
    let mut out = String::with_capacity(cap);
    for (idx, script) in scripts.iter().enumerate() {
        if idx > 0 {
            out.push('\n');
        }
        let is_script_runtime =
            mode == HtmlEmbedSource::Script && script.filename == RUNTIME_SCRIPT_BUNDLE;
        let escaped = escape_inline_script(&script.source);
        if is_script_runtime {
            out.push_str("<script id=\"three-live-runtime\">\n");
        } else {
            out.push_str("<script>\n");
        }
        out.push_str(&escaped);
        if !escaped.ends_with('\n') {
            out.push('\n');
        }
        out.push_str("</script>");
        if is_script_runtime {
            out.push_str("\n<script>\n");
            out.push_str(&escape_inline_script(SCRIPT_MODE_INLINE_ENGINE_SHIM));
            out.push_str("\n</script>");
        }
    }
    out
}

/// Builds a standalone HTML document using pre-loaded in-memory script bundles.
pub fn build_standalone_html_with_scripts(
    payload: HtmlPayload<'_>,
    options: &HtmlExportOptions,
    scripts: &[InlinedScript],
) -> Result<HtmlExportResult, String> {
    let mode = payload.mode();
    let template = match options.custom_template.as_deref() {
        Some(custom) => {
            validate_template(custom, mode)?;
            custom
        }
        None => match mode {
            HtmlEmbedSource::Glb => DEFAULT_GLB_TEMPLATE,
            HtmlEmbedSource::Script => DEFAULT_SCRIPT_TEMPLATE,
        },
    };

    let title_escaped = escape_html(if options.title.trim().is_empty() {
        "three-live scene"
    } else {
        options.title.trim()
    });
    let viewer_attrs = build_viewer_attrs(options, mode)?;
    let scripts_html = render_inline_scripts(scripts, mode);

    let (
        raw_payload_bytes,
        gzip_payload_bytes,
        base64_payload_bytes,
        glb_b64,
        bootstrap_html,
        source_escaped,
    ) = match payload {
        HtmlPayload::Glb(glb) => {
            let gz = gzip_compress_best(glb);
            let b64 = crate::kernels::encode_base64(&gz);
            let bootstrap =
                format!("<script>\n{}\n</script>", escape_inline_script(DEFAULT_GLB_BOOTSTRAP_JS));
            (glb.len(), Some(gz.len()), Some(b64.len()), b64, bootstrap, String::new())
        }
        HtmlPayload::Script(src) => {
            let escaped = escape_inline_script(src);
            let bootstrap = if options.custom_template.is_none() {
                format!("<script>\n{}\n</script>", escape_inline_script(DEFAULT_SCRIPT_ERROR_JS))
            } else {
                String::new()
            };
            (src.len(), None, None, String::new(), bootstrap, escaped)
        }
    };

    let replacements = [
        (TOKEN_SCRIPTS, scripts_html.as_str()),
        (TOKEN_GLB_B64, glb_b64.as_str()),
        (TOKEN_BOOTSTRAP, bootstrap_html.as_str()),
        (TOKEN_SOURCE, source_escaped.as_str()),
        (TOKEN_TITLE, title_escaped.as_str()),
        (TOKEN_VIEWER_ATTRS, viewer_attrs.as_str()),
    ];
    let html = single_pass_replace(template, &replacements);

    Ok(HtmlExportResult {
        html,
        scripts_inlined: scripts.iter().map(|s| s.filename.clone()).collect(),
        auto_inlined: Vec::new(),
        warnings: Vec::new(),
        raw_payload_bytes,
        gzip_payload_bytes,
        base64_payload_bytes,
    })
}

/// Plans runtime + explicit + auto-detected plugin bundles from `dist_dir`, validates symlink
/// containment, and builds a standalone offline HTML document.
pub fn export_standalone_html(
    payload: HtmlPayload<'_>,
    options: &HtmlExportOptions,
    dist_dir: &Path,
) -> Result<HtmlExportResult, String> {
    let mode = payload.mode();
    if let Some(custom) = options.custom_template.as_deref() {
        validate_template(custom, mode)?;
    }
    let plan = plan_export_scripts(payload, options, dist_dir)?;
    let scripts = load_scripts_from_dir(dist_dir, &plan.filenames)?;
    let mut res = build_standalone_html_with_scripts(payload, options, &scripts)?;
    res.auto_inlined = plan.auto_inlined;
    res.warnings = plan.warnings;
    Ok(res)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Minimal RFC 1952 gzip decoder verifying header, CRC-32, and ISIZE.
    fn verify_and_gunzip(gz: &[u8]) -> Result<Vec<u8>, String> {
        if gz.len() < 18 {
            return Err(format!("gzip stream too short ({} bytes)", gz.len()));
        }
        if gz[0] != 0x1f || gz[1] != 0x8b || gz[2] != 0x08 || gz[3] != 0x00 {
            return Err(format!("unexpected gzip header: {:02x?}", &gz[0..10]));
        }
        if gz[4..8] != [0, 0, 0, 0] {
            return Err("expected deterministic MTIME = 0".to_string());
        }
        if gz[8] != 0x02 || gz[9] != 0xff {
            return Err(format!("unexpected XFL/OS: {:02x} {:02x}", gz[8], gz[9]));
        }
        let body = &gz[10..gz.len() - 8];
        let trailer = &gz[gz.len() - 8..];
        let expected_crc = u32::from_le_bytes([trailer[0], trailer[1], trailer[2], trailer[3]]);
        let expected_isize = u32::from_le_bytes([trailer[4], trailer[5], trailer[6], trailer[7]]);
        let inflated = miniz_oxide::inflate::decompress_to_vec(body)
            .map_err(|e| format!("raw deflate decode failed: {:?}", e))?;
        let actual_crc = crate::usdz::calculate_crc32(&inflated);
        if actual_crc != expected_crc {
            return Err(format!(
                "CRC32 mismatch: got {:#010x}, expected {:#010x}",
                actual_crc, expected_crc
            ));
        }
        if (inflated.len() as u32) != expected_isize {
            return Err(format!(
                "ISIZE mismatch: got {}, expected {}",
                inflated.len(),
                expected_isize
            ));
        }
        Ok(inflated)
    }

    fn make_temp_dist_dir(tag: &str, files: &[(&str, &str)]) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "three_live_html_export_test_{}_{}",
            tag,
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("create temp dist dir");
        for (name, body) in files {
            fs::write(dir.join(name), body).expect("write mock bundle");
        }
        dir
    }

    fn make_minimal_glb_with_version(version: u32, json_str: &str) -> Vec<u8> {
        let mut json_bytes = json_str.as_bytes().to_vec();
        while json_bytes.len() % 4 != 0 {
            json_bytes.push(b' ');
        }
        let total_len = 12 + 8 + json_bytes.len();
        let mut out = Vec::with_capacity(total_len);
        out.extend_from_slice(b"glTF");
        out.extend_from_slice(&version.to_le_bytes());
        out.extend_from_slice(&(total_len as u32).to_le_bytes());
        out.extend_from_slice(&(json_bytes.len() as u32).to_le_bytes());
        out.extend_from_slice(&0x4E4F534Au32.to_le_bytes());
        out.extend_from_slice(&json_bytes);
        out
    }

    fn make_minimal_glb(json_str: &str) -> Vec<u8> {
        make_minimal_glb_with_version(2, json_str)
    }

    fn extract_between<'a>(haystack: &'a str, start: &str, end: &str) -> &'a str {
        let s = haystack.find(start).expect("start marker missing") + start.len();
        let e = haystack[s..].find(end).expect("end marker missing") + s;
        &haystack[s..e]
    }

    #[test]
    fn gzip_compress_best_rfc1952_roundtrip_and_determinism() {
        let gz_empty = gzip_compress_best(&[]);
        assert_eq!(verify_and_gunzip(&gz_empty).unwrap(), Vec::<u8>::new());

        // CRC32("123456789") == 0xCBF43926
        let gz_vec = gzip_compress_best(b"123456789");
        let crc_offset = gz_vec.len() - 8;
        assert_eq!(
            u32::from_le_bytes(gz_vec[crc_offset..crc_offset + 4].try_into().unwrap()),
            0xCBF4_3926
        );
        assert_eq!(verify_and_gunzip(&gz_vec).unwrap(), b"123456789");

        let mut payload =
            make_minimal_glb(r#"{"asset":{"version":"2.0"},"nodes":[{"name":"Box"}]}"#);
        for i in 0..4096u32 {
            payload.extend_from_slice(&(i % 17).to_le_bytes());
        }
        let gz1 = gzip_compress_best(&payload);
        let gz2 = gzip_compress_best(&payload);
        assert_eq!(gz1, gz2, "gzip output must be deterministic");
        assert!(gz1.len() < payload.len() / 5, "expected strong compression ratio");
        assert_eq!(verify_and_gunzip(&gz1).unwrap(), payload);
    }

    #[test]
    fn escape_inline_script_lexical_states_and_nul_sanitization() {
        let js = concat!(
            "<!-- annex b line comment </script>\n",
            "const a = \"</script><!-- str -->\0\";\n",
            "const b = '</ScRiPt ><!-- sq -->';\n",
            "const t = `head </script> ${0</script/.source.length} <!-- tail -->`;\n",
            "const r1 = /<!--[\\s\\S]*?-->/gu;\n",
            "const r2 = /[</script]/u;\n",
            "const cmp = 0</script/.source.length;\n",
            "let x = 1, y = 2; const z = x<!--y\n;\n",
            "const div = x/<!-- comment\n y;\n",
            "// line </script> <!-- c\n",
            "/* block </script> <!-- c */\n",
            "while (y-->0) {}\n",
            "const u = \"é<é\";\n",
        );
        let escaped = escape_inline_script(js);
        assert!(!escaped.to_ascii_lowercase().contains("</script"), "escaped={}", escaped);
        assert!(!escaped.contains("<!--"), "escaped={}", escaped);
        assert!(!escaped.contains('\0'), "raw NUL must not survive");

        // Line-start and inline `<!--` become `//` (with space after `/` to prevent token pasting).
        assert!(escaped.starts_with("// annex b line comment < /script>\n"), "escaped={}", escaped);
        assert!(escaped.contains("const z = x//y\n"), "escaped={}", escaped);
        assert!(escaped.contains("const div = x/ // comment\n"), "escaped={}", escaped);
        // Strings & templates escape with `<\/script`, `\x3c!--`, and `\x00`.
        assert!(escaped.contains(r#"const a = "<\/script>\x3c!-- str -->\x00";"#));
        assert!(escaped.contains(r#"const b = '<\/ScRiPt >\x3c!-- sq -->';"#));
        assert!(
            escaped.contains(
                "const t = `head <\\/script> ${0< /script/.source.length} \\x3c!-- tail -->`;"
            ),
            "escaped={}",
            escaped
        );
        // Regex literals stay valid under /u.
        assert!(escaped.contains(r#"const r1 = /\x3c!--[\s\S]*?-->/gu;"#));
        assert!(escaped.contains(r#"const r2 = /[<\/script]/u;"#));
        // Code `0</script/.source.length` inserts space after `<` rather than corrupting to `0<\/script`.
        assert!(escaped.contains("const cmp = 0< /script/.source.length;"));
        // Comments use inert spaces.
        assert!(escaped.contains("// line < /script> < !-- c\n"));
        assert!(escaped.contains("/* block < /script> < !-- c */\n"));
        // Post-decrement `y-->0` preserved verbatim.
        assert!(escaped.contains("while (y-->0) {}"));
        assert!(escaped.contains("é<é"));

        // Clean input returns unchanged.
        let clean = "var x = 1 < 2 && 3 > 1;";
        assert_eq!(escape_inline_script(clean), clean);
    }

    #[test]
    fn escape_html_and_viewer_attrs_prevent_xss_and_validate_navigation() {
        let opts = HtmlExportOptions {
            renderer: HtmlRenderer::WebGpu,
            plugins: vec![],
            title: "My <script>alert(\"x\")</script> & 'Room'\0".to_string(),
            mood: Some("golden\" onclick=\"alert(1)\0\n".to_string()),
            navigation: Some("Fly".to_string()),
            layers_ui: None,
            custom_template: None,
        };
        let scripts = vec![InlinedScript {
            filename: RUNTIME_WEBGPU_BUNDLE.to_string(),
            source: "console.log('ok');".to_string(),
        }];
        let glb = make_minimal_glb(r#"{"asset":{"version":"2.0"}}"#);
        let res =
            build_standalone_html_with_scripts(HtmlPayload::Glb(&glb), &opts, &scripts).unwrap();

        let title = extract_between(&res.html, "<title>", "</title>");
        assert_eq!(
            title,
            "My &lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;Room&#39;"
        );
        assert!(res.html.contains(r#"capabilities="none""#));
        assert!(res.html.contains(r#"mood="golden&quot; onclick=&quot;alert(1)""#));
        assert!(res.html.contains(r#"navigation="fly""#));
        assert!(!res.html.contains('\0'));
        assert!(!res.html.contains(r#"onclick="alert"#));
        assert!(!res.html.contains("<script>alert"));

        // Reject invalid navigation values (e.g. "walk", XSS payloads, empty).
        for bad in ["walk", "fps", "fly' onmouseover='x", "", "   "] {
            assert!(validate_navigation(bad).is_err(), "expected {:?} rejected", bad);
        }
        assert_eq!(validate_navigation("orbit").unwrap(), "orbit");
        assert_eq!(validate_navigation("WALKTHROUGH").unwrap(), "walkthrough");
        assert_eq!(validate_navigation(" fly ").unwrap(), "fly");
    }

    #[test]
    fn default_glb_template_roundtrips_payload_and_bootstrap() {
        let glb =
            make_minimal_glb(r#"{"asset":{"version":"2.0"},"scene":0,"scenes":[{"nodes":[]}]}"#);
        let dir = make_temp_dist_dir(
            "glb_default",
            &[
                (RUNTIME_WEBGPU_BUNDLE, "/* webgpu */ var W = '</SCRIPT>';"),
                (PLUGIN_LIGHTING_BUNDLE, "/* lighting */ var L = 1;"),
                (PLUGIN_WALKTHROUGH_BUNDLE, "/* walk */ var K = 2;"),
            ],
        );
        let opts = HtmlExportOptions {
            renderer: HtmlRenderer::WebGpu,
            plugins: vec!["lighting,walkthrough".to_string(), "lighting".to_string()],
            title: "Villa Demo".to_string(),
            mood: Some("dusk".to_string()),
            navigation: Some("walkthrough".to_string()),
            layers_ui: None,
            custom_template: None,
        };
        let res = export_standalone_html(HtmlPayload::Glb(&glb), &opts, &dir).unwrap();
        let _ = fs::remove_dir_all(&dir);

        assert_eq!(
            res.scripts_inlined,
            vec![
                "three-live-webgpu.min.js",
                "three-live-lighting.min.js",
                "three-live-walkthrough.min.js"
            ]
        );
        assert!(res.auto_inlined.is_empty());
        assert!(res.warnings.is_empty());
        assert!(res.html.contains("<!DOCTYPE html>"));
        assert!(res.html.contains(
            r#"<three-live id="viewer" camera-controls renderer="webgpu" capabilities="none" mood="dusk" navigation="walkthrough"></three-live>"#
        ));
        assert!(res.html.contains("DecompressionStream('gzip')"));
        assert!(res.html.contains("model/gltf-binary"));
        assert!(res.html.contains("URL.createObjectURL"));
        assert!(res.html.contains("URL.revokeObjectURL"));
        assert!(res.html.contains("removeEventListener('load', onLoad)"));
        assert!(res.html.contains("ev.target !== viewer"));
        assert!(res.html.contains("pagehide"));
        assert!(!res.html.contains("'unload'"));
        assert!(res.html.contains("var W = '<\\/SCRIPT>';"));
        assert!(!res.html.contains("<script src="));

        let b64 = extract_between(
            &res.html,
            r#"<script id="three-live-glb" type="application/gzip+base64">"#,
            "</script>",
        );
        assert!(!b64.contains('\n'), "base64 token output should be pure single-line RFC 4648");
        let gz = crate::kernels::decode_base64_str(b64, 1024 * 1024).expect("valid base64");
        assert_eq!(verify_and_gunzip(&gz).unwrap(), glb);
        assert_eq!(res.raw_payload_bytes, glb.len());
        assert_eq!(res.gzip_payload_bytes, Some(gz.len()));
        assert_eq!(res.base64_payload_bytes, Some(b64.len()));
    }

    #[test]
    fn renderer_selection_and_auto_plugin_inlining_with_warnings() {
        assert_eq!(
            resolve_runtime_filenames(HtmlRenderer::WebGpu, HtmlEmbedSource::Glb),
            vec!["three-live-webgpu.min.js"]
        );
        assert_eq!(
            resolve_runtime_filenames(HtmlRenderer::WebGl, HtmlEmbedSource::Glb),
            vec!["three-live-viewer.min.js"]
        );
        assert_eq!(
            resolve_runtime_filenames(HtmlRenderer::WebGpu, HtmlEmbedSource::Script),
            vec!["three-live.min.js", "three-live-webgpu.min.js"]
        );
        assert_eq!(
            resolve_runtime_filenames(HtmlRenderer::WebGl, HtmlEmbedSource::Script),
            vec!["three-live.min.js"]
        );

        // Rich GLB with WebGL viewer auto-inlines walkthrough, meshopt, lighting, interactivity, mirrors.
        let rich_glb = make_minimal_glb(
            r#"{
              "asset": { "version": "2.0", "extras": { "xr": { "moods": { "dusk": {} } } } },
              "extensionsUsed": ["EXT_meshopt_compression", "KHR_interactivity", "KHR_draco_mesh_compression", "KHR_texture_basisu"],
              "nodes": [{ "name": "Mirror", "extras": { "xr": { "planarMirror": { "resolution": 512 } } } }]
            }"#,
        );
        let dir_full = make_temp_dist_dir(
            "auto_plugins_full",
            &[
                (RUNTIME_WEBGL_VIEWER_BUNDLE, "var V=1;"),
                (PLUGIN_WALKTHROUGH_BUNDLE, "var W=1;"),
                (PLUGIN_MESHOPT_BUNDLE, "var M=1;"),
                (PLUGIN_LIGHTING_BUNDLE, "var L=1;"),
                (PLUGIN_INTERACTIVITY_BUNDLE, "var I=1;"),
                (PLUGIN_MIRRORS_BUNDLE, "var R=1;"),
            ],
        );
        let opts = HtmlExportOptions {
            renderer: HtmlRenderer::WebGl,
            navigation: Some("walkthrough".to_string()),
            title: "Rich".to_string(),
            ..Default::default()
        };
        let res = export_standalone_html(HtmlPayload::Glb(&rich_glb), &opts, &dir_full).unwrap();
        let _ = fs::remove_dir_all(&dir_full);
        assert_eq!(
            res.scripts_inlined,
            vec![
                RUNTIME_WEBGL_VIEWER_BUNDLE,
                PLUGIN_WALKTHROUGH_BUNDLE,
                PLUGIN_MESHOPT_BUNDLE,
                PLUGIN_LIGHTING_BUNDLE,
                PLUGIN_INTERACTIVITY_BUNDLE,
                PLUGIN_MIRRORS_BUNDLE,
            ]
        );
        assert_eq!(res.auto_inlined.len(), 5);
        assert!(res.warnings.iter().any(|w| w.contains("KHR_draco_mesh_compression")));
        assert!(res.warnings.iter().any(|w| w.contains("KHR_texture_basisu")));
        assert!(res.html.contains(r#"renderer="webgl2" capabilities="none""#));

        // When auto-detected plugin bundles are absent from dist-dir, emit clear warnings.
        let dir_min =
            make_temp_dist_dir("auto_plugins_min", &[(RUNTIME_WEBGL_VIEWER_BUNDLE, "var V=1;")]);
        let opts_mood = HtmlExportOptions {
            renderer: HtmlRenderer::WebGl,
            mood: Some("golden-hour".to_string()),
            navigation: Some("fly".to_string()),
            title: "Min".to_string(),
            ..Default::default()
        };
        let plain_glb = make_minimal_glb(r#"{"asset":{"version":"2.0"}}"#);
        let res_min =
            export_standalone_html(HtmlPayload::Glb(&plain_glb), &opts_mood, &dir_min).unwrap();
        assert!(res_min.warnings.iter().any(|w| w.contains(PLUGIN_WALKTHROUGH_BUNDLE)));
        assert!(res_min.warnings.iter().any(|w| w.contains(PLUGIN_LIGHTING_BUNDLE)));

        // mood="off" / "none" / "false" must NOT pull lighting plugin.
        for off in ["off", "NONE", "false"] {
            assert!(!mood_enables_lighting(Some(off)));
            let opts_off = HtmlExportOptions {
                renderer: HtmlRenderer::WebGl,
                mood: Some(off.to_string()),
                ..Default::default()
            };
            let plan =
                plan_export_scripts(HtmlPayload::Glb(&plain_glb), &opts_off, &dir_min).unwrap();
            assert!(plan.warnings.is_empty(), "mood={} should not warn: {:?}", off, plan.warnings);
        }
        let _ = fs::remove_dir_all(&dir_min);

        // WebGPU already bundles lighting, interactivity, and mirrors, so only walkthrough + meshopt auto-inline.
        let dir_wgpu = make_temp_dist_dir(
            "auto_plugins_wgpu",
            &[
                (RUNTIME_WEBGPU_BUNDLE, "var G=1;"),
                (PLUGIN_WALKTHROUGH_BUNDLE, "var W=1;"),
                (PLUGIN_MESHOPT_BUNDLE, "var M=1;"),
                (PLUGIN_LIGHTING_BUNDLE, "var L=1;"),
                (PLUGIN_INTERACTIVITY_BUNDLE, "var I=1;"),
                (PLUGIN_MIRRORS_BUNDLE, "var R=1;"),
            ],
        );
        let opts_wgpu = HtmlExportOptions {
            renderer: HtmlRenderer::WebGpu,
            navigation: Some("fly".to_string()),
            ..Default::default()
        };
        let plan_wgpu =
            plan_export_scripts(HtmlPayload::Glb(&rich_glb), &opts_wgpu, &dir_wgpu).unwrap();
        let _ = fs::remove_dir_all(&dir_wgpu);
        assert_eq!(
            plan_wgpu.filenames,
            vec![RUNTIME_WEBGPU_BUNDLE, PLUGIN_WALKTHROUGH_BUNDLE, PLUGIN_MESHOPT_BUNDLE]
        );
    }

    #[test]
    fn plugin_validation_rejects_reserved_empty_and_traversal_and_hides_reserved() {
        let names = resolve_plugin_filenames(&[
            "mirrors, Lighting, kit-architecture,",
            "lighting",
            "walkthrough",
        ])
        .unwrap();
        assert_eq!(
            names,
            vec![
                "three-live-mirrors.min.js",
                "three-live-lighting.min.js",
                "three-live-kit-architecture.min.js",
                "three-live-walkthrough.min.js",
            ]
        );

        // Explicit empty / comma-only --plugins must fail (P2-5).
        assert!(resolve_plugin_filenames(&[""]).is_err());
        assert!(resolve_plugin_filenames(&[",,,", "  "]).is_err());
        // Absent (empty slice) is valid.
        assert!(resolve_plugin_filenames::<&str>(&[]).unwrap().is_empty());

        // Reject reserved runtime/internal bundle slugs (P1-7).
        for reserved in RESERVED_PLUGIN_SLUGS {
            let err = validate_plugin_name(reserved).unwrap_err();
            assert!(
                err.contains("reserved"),
                "expected reserved error for {:?}, got {}",
                reserved,
                err
            );
            assert!(validate_plugin_name(&reserved.to_ascii_uppercase()).is_err());
        }

        // Reject traversal & invalid characters.
        for bad in [
            "../secret",
            "a/b",
            r"a\b",
            "lighting.min.js",
            "..",
            "-bad",
            "bad-",
            "bad--name",
            "has space",
            "bad$name",
            "bad;rm",
            "",
        ] {
            assert!(validate_plugin_name(bad).is_err(), "expected {:?} to be rejected", bad);
        }
        let too_long = "a".repeat(MAX_PLUGIN_NAME_LEN + 1);
        assert!(validate_plugin_name(&too_long).is_err());

        // Clear actionable error listing all missing files + non-reserved available plugins only.
        let dir = make_temp_dist_dir(
            "missing_plugin",
            &[
                (RUNTIME_WEBGPU_BUNDLE, "var W=1;"),
                ("three-live-full.min.js", "var F=1;"),
                ("three-live-compiler-bundle.min.js", "var C=1;"),
                ("three-live-sandbox-engine.min.js", "var S=1;"),
                ("three-live-lighting.min.js", "var L=1;"),
            ],
        );
        let opts = HtmlExportOptions {
            renderer: HtmlRenderer::WebGpu,
            plugins: vec![
                "lighting".to_string(),
                "doesnotexist".to_string(),
                "alsomissing".to_string(),
            ],
            title: "T".to_string(),
            ..Default::default()
        };
        let err = export_standalone_html(HtmlPayload::Glb(b"glTF"), &opts, &dir).unwrap_err();
        let _ = fs::remove_dir_all(&dir);
        assert!(err.contains("three-live-doesnotexist.min.js"), "err={}", err);
        assert!(err.contains("three-live-alsomissing.min.js"), "err={}", err);
        assert!(err.contains("lighting"), "should list available plugin: err={}", err);
        assert!(!err.contains("compiler-bundle"), "should exclude reserved slugs: err={}", err);
        assert!(!err.contains("sandbox-engine"), "should exclude reserved slugs: err={}", err);
        assert!(!err.contains(": full"), "should exclude reserved slugs: err={}", err);
    }

    #[cfg(unix)]
    #[test]
    fn load_scripts_rejects_symlink_escaping_dist_dir() {
        let dir = make_temp_dist_dir("symlink_dist", &[(RUNTIME_WEBGPU_BUNDLE, "var W=1;")]);
        let outside = std::env::temp_dir()
            .join(format!("three_live_outside_bundle_{}.js", std::process::id()));
        fs::write(&outside, "var SECRET = 1;").unwrap();
        let link = dir.join("three-live-lighting.min.js");
        std::os::unix::fs::symlink(&outside, &link).unwrap();

        let err = load_scripts_from_dir(
            &dir,
            &[RUNTIME_WEBGPU_BUNDLE.to_string(), "three-live-lighting.min.js".to_string()],
        )
        .unwrap_err();
        let _ = fs::remove_dir_all(&dir);
        let _ = fs::remove_file(&outside);
        assert!(err.contains("escaping dist directory"), "err={}", err);
    }

    #[test]
    fn custom_template_strict_tokens_single_pass_and_missing_token_errors() {
        let glb = make_minimal_glb(r#"{"asset":{"version":"2.0"}}"#);
        let scripts = vec![InlinedScript {
            filename: RUNTIME_WEBGPU_BUNDLE.to_string(),
            source: "const marker = '{{TITLE}} <!--THREE_LIVE_GLB_B64-->';".to_string(),
        }];
        let custom = "<html><head><title>{{TITLE}}</title></head><body><!--THREE_LIVE_SCRIPTS--><three-live id=\"viewer\" {{VIEWER_ATTRS}}></three-live><script id=\"d\" type=\"text/plain\"><!--THREE_LIVE_GLB_B64--></script><h1>{{TITLE}}</h1></body></html>";
        let opts = HtmlExportOptions {
            renderer: HtmlRenderer::WebGpu,
            title: "Custom Showcase".to_string(),
            mood: Some("noon".to_string()),
            custom_template: Some(custom.to_string()),
            ..Default::default()
        };
        let res =
            build_standalone_html_with_scripts(HtmlPayload::Glb(&glb), &opts, &scripts).unwrap();
        assert!(res.html.contains("<title>Custom Showcase</title>"));
        assert!(res.html.contains("<h1>Custom Showcase</h1>"));
        assert!(res.html.contains("const marker = '{{TITLE}} \\x3c!--THREE_LIVE_GLB_B64-->';"));
        let b64 = extract_between(&res.html, r#"<script id="d" type="text/plain">"#, "</script>");
        let gz = crate::kernels::decode_base64_str(b64, 1024 * 1024).unwrap();
        assert_eq!(verify_and_gunzip(&gz).unwrap(), glb);

        let err1 =
            validate_template("<!--THREE_LIVE_GLB_B64-->", HtmlEmbedSource::Glb).unwrap_err();
        assert!(err1.contains(TOKEN_SCRIPTS));
        let err2 =
            validate_template("<!--THREE_LIVE_SCRIPTS-->", HtmlEmbedSource::Glb).unwrap_err();
        assert!(err2.contains(TOKEN_GLB_B64));
        let err3 = validate_template(
            "<!--THREE_LIVE_SCRIPTS--> <!--THREE_LIVE_GLB_B64-->",
            HtmlEmbedSource::Script,
        )
        .unwrap_err();
        assert!(err3.contains(TOKEN_SOURCE));
    }

    #[test]
    fn embed_source_script_mode_emits_sandbox_shim_error_listener_and_roundtrips_extract_html() {
        let dir = make_temp_dist_dir(
            "script_mode",
            &[(RUNTIME_SCRIPT_BUNDLE, "var ThreeLive={};"), (RUNTIME_WEBGPU_BUNDLE, "var WGPU=1;")],
        );
        let src = "const label = '</script><!-- x -->';\nconst m = new THREE.Mesh(new THREE.BoxGeometry(1,1,1));\nscene.add(m);";
        let opts = HtmlExportOptions {
            renderer: HtmlRenderer::WebGpu,
            title: "Parametric Box".to_string(),
            mood: Some("morning".to_string()),
            ..Default::default()
        };
        let res = export_standalone_html(HtmlPayload::Script(src), &opts, &dir).unwrap();
        let _ = fs::remove_dir_all(&dir);

        assert_eq!(res.scripts_inlined, vec!["three-live.min.js", "three-live-webgpu.min.js"]);
        assert!(res.html.contains(r#"<script id="three-live-runtime">"#));
        assert!(res.html.contains("sandboxEngineSource=_tlRt.textContent"));
        assert!(res.html.contains("Failed to run embedded 3D script"));
        assert!(res.html.contains(r#"capabilities="scripts""#));
        assert!(res.html.contains(r#"<script type="text/three-live">"#));
        assert!(res.html.contains(r#"const label = '<\/script>\x3c!-- x -->';"#));
        assert!(res.gzip_payload_bytes.is_none());
        assert!(res.base64_payload_bytes.is_none());
        assert_eq!(res.raw_payload_bytes, src.len());
        assert!(!res.html.contains("three-live-glb"));

        // P1-1: round-trip DEFAULT_SCRIPT_TEMPLATE output through is_html_source & extract_and_lint_html!
        assert!(crate::is_html_source(&res.html, "scene.txt"));
        assert!(crate::is_html_source(
            r#"<script type="text/three-live">var a=1;</script>"#,
            "a.txt"
        ));
        assert!(crate::is_html_source("<script type='TEXT/THREE-LIVE'>var a=1;</script>", "a.txt"));
        let (extracted, diags) = crate::extract_and_lint_html(&res.html);
        assert_eq!(extracted.len(), 1, "expected exactly 1 extracted text/three-live block");
        assert!(extracted[0].contains("new THREE.BoxGeometry(1,1,1)"));
        assert!(
            !diags.iter().any(|d| d.code == "TL401" || d.code == "TL403"),
            "unexpected capability diagnostics: {:?}",
            diags
        );
    }

    #[test]
    fn inspect_glb_features_checks_version_2_and_detects_extensions_and_extras() {
        let plain = make_minimal_glb(
            r#"{"asset":{"version":"2.0"},"nodes":[{"name":"EXT_meshopt_compression"}]}"#,
        );
        assert_eq!(inspect_glb_features(&plain), GlbFeatureFlags::default());

        // glTF v1 header must be ignored (P2-5).
        let v1 = make_minimal_glb_with_version(
            1,
            r#"{"asset":{"version":"1.0"},"extensionsUsed":["EXT_meshopt_compression"]}"#,
        );
        assert!(!glb_uses_meshopt(&v1));

        let with_ext = make_minimal_glb(
            r#"{"asset":{"version":"2.0"},"extensionsUsed":["EXT_meshopt_compression","KHR_draco_mesh_compression"]}"#,
        );
        let f = inspect_glb_features(&with_ext);
        assert!(f.uses_meshopt && f.uses_draco && !f.uses_basisu);

        let with_extras = make_minimal_glb(
            r#"{"asset":{"version":"2.0"},"scenes":[{"extras":{"xr":{"sky":{"turbidity":2}}}}],"meshes":[{"extras":{"planarMirror":true}}],"extensions":{"KHR_interactivity":{}}}"#,
        );
        let f2 = inspect_glb_features(&with_extras);
        assert!(f2.uses_lighting && f2.uses_planar_mirror && f2.uses_interactivity);
        assert!(!f2.uses_animation_ext);

        // MOZ_lightmap (extensionsUsed, material extension, or extras.xr.lightMapMoods) -> lighting.
        for json in [
            r#"{"asset":{"version":"2.0"},"extensionsUsed":["MOZ_lightmap"]}"#,
            r#"{"asset":{"version":"2.0"},"materials":[{"extensions":{"MOZ_lightmap":{"index":0}}}]}"#,
            r#"{"asset":{"version":"2.0"},"materials":[{"extras":{"xr":{"lightMapMoods":{"dusk":{"index":1}}}}}]}"#,
            r#"{"asset":{"version":"2.0"},"materials":[{"extras":{"xr":{"lightMapElectric":{"index":1}}}}]}"#,
        ] {
            let f = inspect_glb_features(&make_minimal_glb(json));
            assert!(f.uses_lighting && !f.uses_animation_ext, "lightmap not detected: {json}");
        }

        // KHR_animation_pointer (extension or pointer channel), skins, morph targets -> animation.
        for json in [
            r#"{"asset":{"version":"2.0"},"extensionsUsed":["KHR_animation_pointer"]}"#,
            r#"{"asset":{"version":"2.0"},"animations":[{"channels":[{"sampler":0,"target":{"path":"pointer"}}],"samplers":[]}]}"#,
            r#"{"asset":{"version":"2.0"},"skins":[{"joints":[0]}]}"#,
            r#"{"asset":{"version":"2.0"},"meshes":[{"primitives":[{"attributes":{},"targets":[{"POSITION":1}]}]}]}"#,
        ] {
            let f = inspect_glb_features(&make_minimal_glb(json));
            assert!(f.uses_animation_ext && !f.uses_lighting, "animation not detected: {json}");
        }
        // > 8 point/spot light instances (lowest preset pool cap) -> lighting (LocalLightPool).
        let lights_json = |n: usize, ty: &str| {
            let nodes: Vec<String> = (0..n)
                .map(|_| r#"{"extensions":{"KHR_lights_punctual":{"light":0}}}"#.to_string())
                .collect();
            format!(
                r#"{{"asset":{{"version":"2.0"}},"extensions":{{"KHR_lights_punctual":{{"lights":[{{"type":"{ty}"}}]}}}},"nodes":[{}]}}"#,
                nodes.join(",")
            )
        };
        assert!(inspect_glb_features(&make_minimal_glb(&lights_json(9, "point"))).uses_lighting);
        assert!(inspect_glb_features(&make_minimal_glb(&lights_json(9, "spot"))).uses_lighting);
        assert!(!inspect_glb_features(&make_minimal_glb(&lights_json(8, "point"))).uses_lighting);
        assert!(
            !inspect_glb_features(&make_minimal_glb(&lights_json(12, "directional"))).uses_lighting
        );
        // Malformed light definitions / references never trigger lighting.
        assert!(!inspect_glb_features(&make_minimal_glb(&lights_json(12, "bogus"))).uses_lighting);
        let malformed = format!(
            r#"{{"asset":{{"version":"2.0"}},"extensions":{{"KHR_lights_punctual":{{"lights":[1,"x",{{"type":"point"}}]}}}},"nodes":[{}]}}"#,
            (0..12)
                .map(|i| match i % 3 {
                    0 => r#"{"extensions":{"KHR_lights_punctual":{"light":0}}}"#,
                    1 => r#"{"extensions":{"KHR_lights_punctual":{"light":"2"}}}"#,
                    _ => r#"{"extensions":{"KHR_lights_punctual":{"light":9}}}"#,
                })
                .collect::<Vec<_>>()
                .join(",")
        );
        assert!(!inspect_glb_features(&make_minimal_glb(&malformed)).uses_lighting);

        let trs_only = make_minimal_glb(
            r#"{"asset":{"version":"2.0"},"animations":[{"channels":[{"sampler":0,"target":{"node":0,"path":"translation"}}],"samplers":[]}],"skins":[]}"#,
        );
        assert!(!inspect_glb_features(&trs_only).uses_animation_ext);

        assert!(!glb_uses_meshopt(b"not-a-glb"));
    }

    #[test]
    fn webgl_viewer_auto_inlines_animation_and_lightmap_plugins() {
        // Viewer Slim Tier 1: the lean WebGL viewer omits KHR_animation_pointer playback,
        // animated / skinned USDZ, and MOZ_lightmap; GLB exports must inline the plugins.
        let glb = make_minimal_glb(
            r#"{
              "asset": { "version": "2.0" },
              "extensionsUsed": ["KHR_animation_pointer", "MOZ_lightmap"],
              "skins": [{ "joints": [0] }],
              "materials": [{ "extensions": { "MOZ_lightmap": { "index": 0 } } }]
            }"#,
        );
        let dir = make_temp_dist_dir(
            "auto_plugins_anim_lm",
            &[
                (RUNTIME_WEBGL_VIEWER_BUNDLE, "var V=1;"),
                (RUNTIME_WEBGPU_BUNDLE, "var G=1;"),
                (PLUGIN_LIGHTING_BUNDLE, "var L=1;"),
                (PLUGIN_ANIMATION_BUNDLE, "var A=1;"),
            ],
        );
        let webgl = HtmlExportOptions { renderer: HtmlRenderer::WebGl, ..Default::default() };
        let plan = plan_export_scripts(HtmlPayload::Glb(&glb), &webgl, &dir).unwrap();
        assert_eq!(
            plan.filenames,
            vec![RUNTIME_WEBGL_VIEWER_BUNDLE, PLUGIN_LIGHTING_BUNDLE, PLUGIN_ANIMATION_BUNDLE]
        );
        assert!(plan.warnings.is_empty(), "{:?}", plan.warnings);

        // The WebGPU runtime bundles both features; no sidecars.
        let webgpu = HtmlExportOptions { renderer: HtmlRenderer::WebGpu, ..Default::default() };
        let plan_gpu = plan_export_scripts(HtmlPayload::Glb(&glb), &webgpu, &dir).unwrap();
        assert!(!plan_gpu.filenames.iter().any(|f| f == PLUGIN_ANIMATION_BUNDLE));
        assert!(!plan_gpu.filenames.iter().any(|f| f == PLUGIN_LIGHTING_BUNDLE));
        let _ = fs::remove_dir_all(&dir);

        // Missing animation bundle -> clear offline warning.
        let dir_min = make_temp_dist_dir(
            "auto_plugins_anim_min",
            &[(RUNTIME_WEBGL_VIEWER_BUNDLE, "var V=1;")],
        );
        let plan_min = plan_export_scripts(HtmlPayload::Glb(&glb), &webgl, &dir_min).unwrap();
        let _ = fs::remove_dir_all(&dir_min);
        assert!(plan_min.warnings.iter().any(|w| w.contains(PLUGIN_ANIMATION_BUNDLE)));
    }

    #[test]
    fn dist_dir_candidates_covers_compiler_target_and_parent_dist() {
        let exe_dir = Path::new("/repo/compiler/target/debug");
        let cands = dist_dir_candidates(
            Some(exe_dir),
            Some(Path::new("/work")),
            Path::new("/repo/compiler"),
        );
        assert!(cands.contains(&PathBuf::from("/repo/three-live/dist")));
        assert!(cands.contains(&PathBuf::from("/repo/dist")));
        assert!(cands.contains(&PathBuf::from("/repo/compiler/target/dist")));
        assert!(cands.contains(&PathBuf::from("/repo/compiler/dist")));
        assert!(cands.contains(&PathBuf::from("/repo/compiler/../dist")));
        assert!(cands.contains(&PathBuf::from("/work/three-live/dist")));
        assert!(cands.contains(&PathBuf::from("/work/dist")));
    }

    #[test]
    fn resolve_dist_dir_explicit_and_missing() {
        let dir = make_temp_dist_dir("resolve_dist", &[(RUNTIME_WEBGPU_BUNDLE, "var W=1;")]);
        let found = resolve_dist_dir(Some(&dir), &[RUNTIME_WEBGPU_BUNDLE.to_string()]).unwrap();
        assert_eq!(found, dir);
        let _ = fs::remove_dir_all(&dir);

        let missing = dir.join("definitely_nonexistent_subdir");
        let err =
            resolve_dist_dir(Some(&missing), &[RUNTIME_WEBGPU_BUNDLE.to_string()]).unwrap_err();
        assert!(err.contains("--dist-dir"));
    }

    #[test]
    fn custom_template_clears_unused_mode_tokens_and_supports_bootstrap() {
        let tpl = "<!--THREE_LIVE_SCRIPTS--><!--THREE_LIVE_GLB_B64--><!--THREE_LIVE_BOOTSTRAP--><!--THREE_LIVE_SOURCE-->";
        let scripts = vec![InlinedScript {
            filename: RUNTIME_WEBGPU_BUNDLE.to_string(),
            source: "var A=1;// trailing comment".to_string(),
        }];
        let opts = HtmlExportOptions {
            renderer: HtmlRenderer::WebGpu,
            custom_template: Some(tpl.to_string()),
            ..Default::default()
        };
        let glb_res =
            build_standalone_html_with_scripts(HtmlPayload::Glb(b"glTFtest"), &opts, &scripts)
                .unwrap();
        assert!(!glb_res.html.contains(TOKEN_SOURCE));
        assert!(glb_res.html.contains("DecompressionStream('gzip')"));
        assert!(glb_res.html.contains("// trailing comment\n</script>"));

        let src_res =
            build_standalone_html_with_scripts(HtmlPayload::Script("const x=1;"), &opts, &scripts)
                .unwrap();
        assert!(!src_res.html.contains(TOKEN_GLB_B64));
        assert!(!src_res.html.contains(TOKEN_BOOTSTRAP));
        assert!(src_res.html.contains("const x=1;"));
    }

    #[test]
    fn is_html_output_path_and_default_title() {
        assert!(is_html_output_path(Path::new("out.html")));
        assert!(is_html_output_path(Path::new("OUT.HTML")));
        assert!(is_html_output_path(Path::new("preview.HtM")));
        assert!(!is_html_output_path(Path::new("model.glb")));
        assert!(!is_html_output_path(Path::new("model.usdz")));
        assert_eq!(default_title_from_path(Path::new("/tmp/my_villa.glb")), "my_villa");
        assert_eq!(default_title_from_path(Path::new("")), "three-live scene");
    }

    #[test]
    fn end_to_end_compile_js_to_glb_and_export_standalone_html() {
        let glb = crate::transcode_three_to_glb(
            "const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ color: 0x336699 })); scene.add(m);",
        )
        .expect("compile minimal scene to GLB");
        assert!(glb.starts_with(b"glTF"));

        let dir = make_temp_dist_dir("e2e_js", &[(RUNTIME_WEBGPU_BUNDLE, "var W=1;")]);
        let opts = HtmlExportOptions {
            renderer: HtmlRenderer::WebGpu,
            title: "Compiled Box".to_string(),
            ..Default::default()
        };
        let res = export_standalone_html(HtmlPayload::Glb(&glb), &opts, &dir).unwrap();
        let _ = fs::remove_dir_all(&dir);

        let b64 = extract_between(
            &res.html,
            r#"<script id="three-live-glb" type="application/gzip+base64">"#,
            "</script>",
        );
        let gz = crate::kernels::decode_base64_str(b64, 4 * 1024 * 1024).unwrap();
        let decoded = verify_and_gunzip(&gz).unwrap();
        assert_eq!(decoded, glb);
        assert!(decoded.starts_with(b"glTF"));
    }

    #[test]
    fn deferred_procedural_glb_auto_inlines_procedural_plugin_for_webgpu_and_webgl() {
        let def_glb = crate::glb_compress::assemble_glb(
            &serde_json::json!({
                "asset": { "version": "2.0" },
                "materials": [{
                    "name": "deferred_brick",
                    "pbrMetallicRoughness": {},
                    "extras": { "xr": { "material": { "preset": "brick", "size": 32, "deferred": true } } }
                }]
            }),
            &[],
        )
        .unwrap();
        let emb_glb = crate::glb_compress::assemble_glb(
            &serde_json::json!({
                "asset": { "version": "2.0" },
                "materials": [{
                    "name": "embedded_brick",
                    "pbrMetallicRoughness": {},
                    "extras": { "xr": { "material": { "preset": "brick", "size": 32, "deferred": false } } }
                }]
            }),
            &[],
        )
        .unwrap();
        assert!(inspect_glb_features(&def_glb).uses_deferred_procedural);
        assert!(!inspect_glb_features(&emb_glb).uses_deferred_procedural);

        let dir = make_temp_dist_dir(
            "deferred_proc",
            &[
                (RUNTIME_WEBGPU_BUNDLE, "var W=1;"),
                (RUNTIME_WEBGL_VIEWER_BUNDLE, "var V=1;"),
                (PLUGIN_PROCEDURAL_BUNDLE, "var P=1;"),
            ],
        );
        for renderer in [HtmlRenderer::WebGpu, HtmlRenderer::WebGl] {
            let opts = HtmlExportOptions { renderer, ..Default::default() };
            let plan_def = plan_export_scripts(HtmlPayload::Glb(&def_glb), &opts, &dir).unwrap();
            assert!(
                plan_def.filenames.iter().any(|f| f == PLUGIN_PROCEDURAL_BUNDLE),
                "expected auto-inline of {PLUGIN_PROCEDURAL_BUNDLE} for {renderer:?}: {:?}",
                plan_def.filenames
            );
            let plan_emb = plan_export_scripts(HtmlPayload::Glb(&emb_glb), &opts, &dir).unwrap();
            assert!(
                !plan_emb.filenames.iter().any(|f| f == PLUGIN_PROCEDURAL_BUNDLE),
                "embedded GLB must not auto-inline {PLUGIN_PROCEDURAL_BUNDLE}: {:?}",
                plan_emb.filenames
            );
        }
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn layers_plugin_auto_inlines_for_glb_extras_layers_ui_option_and_custom_template() {
        let plain_glb = make_minimal_glb(r#"{"asset":{"version":"2.0"}}"#);
        let scene_layers_glb = make_minimal_glb(
            r#"{
              "asset": { "version": "2.0" },
              "scenes": [{ "extras": { "xr": { "layers": ["Floor 1", "Roof"] } } }]
            }"#,
        );
        let node_layers_glb = make_minimal_glb(
            r#"{
              "asset": { "version": "2.0" },
              "nodes": [{ "name": "RoofGroup", "extras": { "xr": { "layers": { "Roof": {} } } } }]
            }"#,
        );
        let node_layer_tag_glb = make_minimal_glb(
            r#"{
              "asset": { "version": "2.0" },
              "nodes": [{ "name": "Wall_1", "extras": { "xr": { "layer": "Walls" } } }]
            }"#,
        );
        let empty_layers_glb = make_minimal_glb(
            r#"{
              "asset": { "version": "2.0" },
              "scenes": [{ "extras": { "xr": { "layers": [] } } }],
              "nodes": [
                { "name": "Empty", "extras": { "xr": { "layer": "   " } } },
                { "name": "DisabledObj", "extras": { "xr": { "layers": { "enabled": false } } } },
                { "name": "NullArr", "extras": { "xr": { "layers": [null, "", "  "] } } }
              ]
            }"#,
        );

        assert!(!inspect_glb_features(&plain_glb).uses_layers);
        assert!(!inspect_glb_features(&empty_layers_glb).uses_layers);
        assert!(inspect_glb_features(&scene_layers_glb).uses_layers);
        assert!(inspect_glb_features(&node_layers_glb).uses_layers);
        assert!(inspect_glb_features(&node_layer_tag_glb).uses_layers);

        let dir = make_temp_dist_dir(
            "layers_auto",
            &[
                (RUNTIME_WEBGPU_BUNDLE, "var W=1;"),
                (RUNTIME_WEBGL_VIEWER_BUNDLE, "var V=1;"),
                (RUNTIME_SCRIPT_BUNDLE, "var S=1;"),
                (PLUGIN_LAYERS_BUNDLE, "var LY=1;"),
            ],
        );

        for renderer in [HtmlRenderer::WebGpu, HtmlRenderer::WebGl] {
            // 1. Plain GLB without layers-ui must NOT auto-inline layers.
            let plain_plan = plan_export_scripts(
                HtmlPayload::Glb(&plain_glb),
                &HtmlExportOptions { renderer, ..Default::default() },
                &dir,
            )
            .unwrap();
            assert!(
                !plain_plan.filenames.iter().any(|f| f == PLUGIN_LAYERS_BUNDLE),
                "plain GLB must not auto-inline layers for {renderer:?}: {:?}",
                plain_plan.filenames
            );

            // 2. GLB declaring extras.xr.layers (scene or node) auto-inlines layers on both renderers.
            for glb in [&scene_layers_glb, &node_layers_glb, &node_layer_tag_glb] {
                let plan = plan_export_scripts(
                    HtmlPayload::Glb(glb),
                    &HtmlExportOptions { renderer, ..Default::default() },
                    &dir,
                )
                .unwrap();
                assert!(
                    plan.filenames.iter().any(|f| f == PLUGIN_LAYERS_BUNDLE),
                    "expected auto-inline of {PLUGIN_LAYERS_BUNDLE} for {renderer:?}: {:?}",
                    plan.filenames
                );
            }

            // 3. Explicit layers_ui option auto-inlines layers and emits the viewer attribute.
            let opts_bare = HtmlExportOptions {
                renderer,
                layers_ui: Some(String::new()),
                title: "Layers Bare".to_string(),
                ..Default::default()
            };
            let res_bare =
                export_standalone_html(HtmlPayload::Glb(&plain_glb), &opts_bare, &dir).unwrap();
            assert!(res_bare.scripts_inlined.iter().any(|f| f == PLUGIN_LAYERS_BUNDLE));
            assert!(res_bare.html.contains(" capabilities=\"none\" layers-ui>"));

            let opts_pos = HtmlExportOptions {
                renderer,
                layers_ui: Some("top-right collapsed".to_string()),
                title: "Layers Pos".to_string(),
                ..Default::default()
            };
            let res_pos =
                export_standalone_html(HtmlPayload::Glb(&scene_layers_glb), &opts_pos, &dir)
                    .unwrap();
            // Deduplicated even when both layers_ui and extras.xr.layers are present.
            assert_eq!(
                res_pos
                    .scripts_inlined
                    .iter()
                    .filter(|f| f.as_str() == PLUGIN_LAYERS_BUNDLE)
                    .count(),
                1
            );
            assert!(res_pos.html.contains("layers-ui=\"top-right collapsed\""));

            // 4. layers_ui="false" must NOT auto-inline layers on a plain GLB.
            let opts_off = HtmlExportOptions {
                renderer,
                layers_ui: Some("false".to_string()),
                ..Default::default()
            };
            let plan_off =
                plan_export_scripts(HtmlPayload::Glb(&plain_glb), &opts_off, &dir).unwrap();
            assert!(!plan_off.filenames.iter().any(|f| f == PLUGIN_LAYERS_BUNDLE));
        }

        // 5. Custom template with <three-live ... layers-ui> auto-inlines layers; commented/false/data-layers-ui do not.
        let tpl_with = "<html><body><!--THREE_LIVE_SCRIPTS--><three-live {{VIEWER_ATTRS}} layers-ui=\"bottom-left\"></three-live><script><!--THREE_LIVE_GLB_B64--></script></body></html>";
        let tpl_false = "<html><body><!--THREE_LIVE_SCRIPTS--><!-- <three-live layers-ui> --><three-live {{VIEWER_ATTRS}} data-layers-ui=\"true\" layers-ui=\"false\"></three-live><script><!--THREE_LIVE_GLB_B64--></script></body></html>";
        let plan_tpl_with = plan_export_scripts(
            HtmlPayload::Glb(&plain_glb),
            &HtmlExportOptions {
                renderer: HtmlRenderer::WebGpu,
                custom_template: Some(tpl_with.to_string()),
                ..Default::default()
            },
            &dir,
        )
        .unwrap();
        assert!(plan_tpl_with.filenames.iter().any(|f| f == PLUGIN_LAYERS_BUNDLE));

        let plan_tpl_false = plan_export_scripts(
            HtmlPayload::Glb(&plain_glb),
            &HtmlExportOptions {
                renderer: HtmlRenderer::WebGpu,
                custom_template: Some(tpl_false.to_string()),
                ..Default::default()
            },
            &dir,
        )
        .unwrap();
        assert!(!plan_tpl_false.filenames.iter().any(|f| f == PLUGIN_LAYERS_BUNDLE));

        // 6. Multi-byte UTF-8, raw-text <script>/<style>, and quoted non-viewer attributes
        //    must never panic or misclassify layers-ui.
        assert!(!template_requests_layers(
            "<html><head><title>Café</title></head><body><div>🏠</div><p>Hello — world</p><three-live {{VIEWER_ATTRS}}></three-live></body></html>"
        ));
        assert!(template_requests_layers(
            "<html><head><title>Café</title></head><body><div>🏠</div><p>Hello — world</p><three-live {{VIEWER_ATTRS}} layers-ui></three-live></body></html>"
        ));
        assert!(
            !template_requests_layers(
                "<html><body><script>const tpl = '<three-live layers-ui>';</script><style>/* <three-live layers-ui> */</style><div title=\"<three-live layers-ui>\"></div><three-live {{VIEWER_ATTRS}}></three-live></body></html>"
            ),
            "script/style raw text and quoted non-viewer attributes must not false-positive"
        );
        assert!(
            template_requests_layers(
                "<html><body><script>const s = \"<!--\";</script><three-live {{VIEWER_ATTRS}} layers-ui></three-live></body></html>"
            ),
            "comment-like string inside <script> must not swallow following <three-live layers-ui>"
        );
        assert!(template_requests_layers(
            "<html><body><three-live hidden-layers=\"Roof\"></three-live></body></html>"
        ));
        assert!(template_requests_layers(
            "<html><body><xr-live solo-layer=\"Floor 1\"></xr-live></body></html>"
        ));

        // 7. Missing layers bundle emits a clear warning.
        let dir_min = make_temp_dist_dir("layers_missing", &[(RUNTIME_WEBGPU_BUNDLE, "var W=1;")]);
        let plan_warn = plan_export_scripts(
            HtmlPayload::Glb(&scene_layers_glb),
            &HtmlExportOptions { renderer: HtmlRenderer::WebGpu, ..Default::default() },
            &dir_min,
        )
        .unwrap();
        assert!(plan_warn.warnings.iter().any(|w| w.contains(PLUGIN_LAYERS_BUNDLE)));
        let plan_attr_warn = plan_export_scripts(
            HtmlPayload::Glb(&plain_glb),
            &HtmlExportOptions {
                renderer: HtmlRenderer::WebGpu,
                layers_ui: Some(String::new()),
                ..Default::default()
            },
            &dir_min,
        )
        .unwrap();
        assert!(plan_attr_warn
            .warnings
            .iter()
            .any(|w| w.contains("layers-ui / hidden-layers / solo-layer")));

        let _ = fs::remove_dir_all(&dir);
        let _ = fs::remove_dir_all(&dir_min);
    }
}
