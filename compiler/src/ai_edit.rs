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

//! Shared AI scene-editing core for Android and iOS (roadmap B2b-2/3).
//!
//! The web `three-live-ai` plugin (`three-live/src/plugins/ai.ts`) and the native editors
//! (`ThreeLiveAIEditor` on Android, `AIEditor` on iOS) must behave the same way: the same prompt,
//! the same reply parsing, and the same rules for rejecting an edit. Mobile apps get that logic
//! from here through one JSON call ([`ai_call`]), exposed as `three_live_ai_call` (C) and
//! `ThreeCompiler.nativeAiCall` (JNI). The voice protocols live in [`crate::ai_voice`].
//!
//! Requests are `{"op": "...", ...}`; responses are JSON objects, with `{"error": "..."}` for
//! malformed requests.

use serde_json::{json, Value};

/// System prompt for the code model (keep in sync with `SYSTEM_PROMPT` in `ai.ts`; a test checks).
pub const SYSTEM_PROMPT: &str = "You edit Three.js scene scripts for Three-Live, which compiles them to glTF for Web, Android, and iOS.\n\
Reply with the COMPLETE updated script in a single ```js code block and nothing else.\n\
Rules:\n\
- Use the pre-defined globals `THREE`, `scene`, and `camera`. No imports, renderer, loaders, DOM, network, or timers.\n\
- Change only what the instruction asks; keep every other object, name, and value as it is.\n\
- Give new meshes and groups descriptive `.name` values; keep existing names stable.\n\
- Keep objects resting on y = 0 and within view of the camera.\n\
- Supported: core geometries and materials (MeshStandardMaterial / MeshPhysicalMaterial with PBR maps, and MeshStandardNodeMaterial with loop-free THREE.TSL colorNode / emissiveNode / roughnessNode / metalnessNode / opacityNode / bumpNode / positionNode), lights, Group, InstancedMesh, THREE.CSG, THREE.SweepGeometry / HelixGeometry / LoftGeometry / PatternInstancer, domain kits when loaded (THREE.Mechanical, THREE.Architecture, THREE.Industrial, THREE.Science, THREE.Interior, THREE.Landscape, THREE.Furniture), THREE.CanvasTexture, THREE.ProceduralTexture presets (wood, marble, brick, concrete, brushedMetal, rust, leather, fabric, carbonFiber, checkerboard, grid, clapboard, shiplap, stucco, shingle, subwayTile, stackedTile, herringbone, hexTile, terrazzo, bark, asphalt, soil, turf), and declarative mesh.userData.xr traits. Optional per-frame motion: function animate(t) { ... }.\n\
- Keep every userData.xr.material preset; add a prompt (AI texture) only when the instruction asks for a specific surface.";

/// Largest script accepted from a model (matches `SECURITY_3D_MAX_SCRIPT_BYTES`).
pub const MAX_SCRIPT_BYTES: usize = 1_048_576;
/// Longest instruction forwarded.
pub const MAX_INSTRUCTION_CHARS: usize = 2000;
const MAX_SELECTION_CHARS: usize = 200;
const MAX_WARNINGS: usize = 20;

fn truncate_chars(s: &str, max: usize) -> String {
    s.chars().take(max).collect()
}

/// Most meshes one selection may hold (matches `MAX_SELECTION` in `ai-select.ts`).
pub const MAX_SELECTED: usize = 50;

/// De-duplicated, non-empty, length-limited mesh names (matches `normalizeSelection`).
pub fn normalize_selection<S: AsRef<str>>(names: &[S]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for n in names {
        let name = truncate_chars(n.as_ref(), MAX_SELECTION_CHARS);
        if !name.is_empty() && !out.contains(&name) {
            out.push(name);
        }
        if out.len() >= MAX_SELECTED {
            break;
        }
    }
    out
}

/// The prompt sentence for a selection (matches `selectionSentence` in `ai.ts`).
pub fn selection_sentence(selected: &[String]) -> String {
    match selected.len() {
        0 => String::new(),
        1 => format!(
            "The user selected the mesh named \"{}\"; the instruction refers to it.\n",
            selected[0]
        ),
        _ => format!(
            "The user selected the meshes named {}; the instruction refers to them.\n",
            selected.iter().map(|m| format!("\"{}\"", m)).collect::<Vec<_>>().join(", ")
        ),
    }
}

/// Builds the chat messages for one edit (same wording as the web plugin).
pub fn build_messages(source: &str, selection: &[String], instruction: &str) -> Value {
    let instruction = truncate_chars(instruction.trim(), MAX_INSTRUCTION_CHARS);
    let mut user = format!("Current scene script:\n```js\n{}\n```\n", source);
    user.push_str(&selection_sentence(&normalize_selection(selection)));
    user.push_str(&format!("Instruction: {}", instruction));
    json!([
        {"role": "system", "content": SYSTEM_PROMPT},
        {"role": "user", "content": user},
    ])
}

/// The follow-up turn asking the model to fix a rejected script.
pub fn repair_message(error: &str) -> String {
    format!(
        "That script was rejected by the Three-Live sandbox: {}\nReturn the complete corrected script in a single ```js code block.",
        error
    )
}

/// Extracts the script from a model reply: the first `js`/`ts` fenced block, else the first
/// fenced block, else an unterminated fence, else the raw reply when it mentions `scene`.
pub fn extract_script(reply: &str) -> String {
    let mut first: Option<String> = None;
    let mut rest = reply;
    while let Some(start) = rest.find("```") {
        let after = &rest[start + 3..];
        let Some(nl) = after.find('\n') else { break };
        let info = after[..nl].trim();
        let lang: String = info
            .chars()
            .take_while(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '+' || *c == '-')
            .collect::<String>()
            .to_ascii_lowercase();
        let body_start = &after[nl + 1..];
        let Some(end) = body_start.find("```") else {
            // Unterminated fence (truncated reply): take everything after it.
            if first.is_none() {
                return body_start.trim().to_string();
            }
            break;
        };
        let body = &body_start[..end];
        if matches!(lang.as_str(), "js" | "javascript" | "ts" | "typescript" | "mjs") {
            return body.trim().to_string();
        }
        if first.is_none() {
            first = Some(body.trim().to_string());
        }
        rest = &body_start[end + 3..];
    }
    if let Some(f) = first {
        return f;
    }
    let has_scene_word = reply
        .split(|c: char| !(c.is_ascii_alphanumeric() || c == '_' || c == '$'))
        .any(|w| w == "scene");
    if has_scene_word {
        reply.trim().to_string()
    } else {
        String::new()
    }
}

fn mentions_removal(instruction: &str) -> bool {
    instruction
        .to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .any(|w| matches!(w, "remove" | "delete" | "rename"))
}

/// Result of [`validate_edit`].
#[derive(Debug, Clone, PartialEq)]
pub struct EditValidation {
    pub ok: bool,
    pub error: Option<String>,
    pub warnings: Vec<String>,
    pub mesh_names: Vec<String>,
    pub mesh_count: usize,
}

/// Compiles `code` with the warm sandboxed engine and applies the web plugin's acceptance
/// rules: the script must compile, contain at least one mesh, and keep every selected mesh
/// (unless the instruction removes or renames something).
pub fn validate_edit(code: &str, selection: &[String], instruction: &str) -> EditValidation {
    validate_edit_inner(code, selection, instruction, None).0
}

/// Like [`validate_edit`], but evaluates the script **once** and also returns the compiled GLB
/// (byte-identical to `transcode_three_to_glb_with_options(code, bake_animations)`, i.e.
/// `ThreeCompiler.compile(code)` for `bake_animations = true`) when the edit is accepted, so the
/// caller can load it instead of compiling the accepted script again.
pub fn validate_edit_compiled(
    code: &str,
    selection: &[String],
    instruction: &str,
    bake_animations: bool,
) -> (EditValidation, Option<Vec<u8>>) {
    validate_edit_inner(code, selection, instruction, Some(bake_animations))
}

/// Runs `code` once: just the scene graph, or (`compile = Some(bake)`) the scene graph plus GLB.
pub(crate) fn run_scene(
    code: &str,
    compile: Option<bool>,
) -> Result<(crate::SceneGraph, Option<Vec<u8>>), String> {
    match compile {
        None => crate::validate_three_script(code).map(|s| (s, None)),
        Some(bake) => crate::validate_three_script_with_glb(code, bake).map(|(s, g)| (s, Some(g))),
    }
}

/// `compile` / `bakeAnimations` request fields shared by `validate` and `image_validate`.
pub(crate) fn compile_arg(req: &Value) -> Option<bool> {
    if req.get("compile").and_then(Value::as_bool) == Some(true) {
        Some(req.get("bakeAnimations").and_then(Value::as_bool).unwrap_or(true))
    } else {
        None
    }
}

/// Largest GLB returned inline (base64 inside the JSON reply). Bigger scenes report
/// `glbOmitted: "size"` and the host compiles them in `applyScene` as before.
pub const MAX_INLINE_GLB_BYTES: usize = 8 << 20;

/// Token of the process-wide texture pack (`texture_pack_set` / `texture_pack_add` change it;
/// `0` when no pack is set). A GLB is only reusable while this token is unchanged.
pub fn texture_pack_token() -> u64 {
    crate::ai_texture::active_pack().1
}

/// Adds the accepted GLB to a `validate` / `image_validate` response as `glb` (base64) plus
/// `glbBytes`, echoing the `bakeAnimations` option and the `texturePackToken` it was compiled
/// with. `pack_token` is the token read before compiling; if the pack changed during the compile
/// (or the GLB exceeds [`MAX_INLINE_GLB_BYTES`]) no GLB is returned (`glbOmitted`).
pub(crate) fn attach_glb(
    out: &mut Value,
    glb: Option<Vec<u8>>,
    bake: Option<bool>,
    pack_token: u64,
) {
    let (Some(glb), Some(bake)) = (glb, bake) else { return };
    if pack_token != texture_pack_token() {
        out["glbOmitted"] = json!("texture-pack-changed");
    } else if glb.len() > MAX_INLINE_GLB_BYTES {
        out["glbOmitted"] = json!("size");
        out["glbBytes"] = json!(glb.len());
    } else {
        out["glbBytes"] = json!(glb.len());
        out["glb"] = json!(crate::kernels::encode_base64(&glb));
        out["bakeAnimations"] = json!(bake);
        out["texturePackToken"] = json!(pack_token);
    }
}

fn is_line_col_atom(s: &[u8]) -> bool {
    s == b"?" || (!s.is_empty() && s.iter().all(u8::is_ascii_digit))
}

/// Returns the byte index of the first `:` when `bytes` ends with `:<line>:<col>` (each component
/// non-empty ASCII digits or `?`, matching Boa's `:?:?`), scanning strictly backward across only
/// the trailing location suffix.
fn line_col_suffix_start(bytes: &[u8]) -> Option<usize> {
    let mut i = bytes.len();
    while i > 0 && bytes[i - 1] != b':' {
        if !bytes[i - 1].is_ascii_digit() && bytes[i - 1] != b'?' {
            return None;
        }
        i -= 1;
    }
    if i == 0 || !is_line_col_atom(&bytes[i..]) {
        return None;
    }
    let col_colon = i - 1;
    i = col_colon;
    while i > 0 && bytes[i - 1] != b':' {
        if !bytes[i - 1].is_ascii_digit() && bytes[i - 1] != b'?' {
            return None;
        }
        i -= 1;
    }
    if i == 0 || !is_line_col_atom(&bytes[i..col_colon]) {
        return None;
    }
    Some(i - 1)
}

#[derive(Clone, Copy)]
struct CloseInfo {
    close_idx: usize,
    loc_colon_start: Option<usize>,
    /// Rightmost byte index `< loc_colon_start` that is not an ASCII digit.
    last_non_digit: Option<usize>,
}

/// Per-line stack-frame matcher with a monotonically advancing `')'` cache so scanning all
/// `" at "` occurrences on a line is strictly `O(N)` even on adversarial inputs.
struct LineScan<'a> {
    line: &'a str,
    cached_close: Option<CloseInfo>,
    no_more_close: bool,
}

impl<'a> LineScan<'a> {
    fn new(line: &'a str) -> Self {
        Self { line, cached_close: None, no_more_close: false }
    }

    fn next_close(&mut self, from: usize) -> Option<CloseInfo> {
        if let Some(info) = self.cached_close {
            if info.close_idx >= from {
                return Some(info);
            }
        }
        if self.no_more_close {
            return None;
        }
        let bytes = self.line.as_bytes();
        let Some(rel) = bytes[from..].iter().position(|&b| b == b')') else {
            self.no_more_close = true;
            return None;
        };
        let close_idx = from + rel;
        let loc_colon_start = line_col_suffix_start(&bytes[..close_idx]);
        let last_non_digit =
            loc_colon_start.and_then(|c| bytes[..c].iter().rposition(|b| !b.is_ascii_digit()));
        let info = CloseInfo { close_idx, loc_colon_start, last_non_digit };
        self.cached_close = Some(info);
        Some(info)
    }

    fn is_stack_frame(&mut self, start: usize, allow_bare_tag: bool) -> bool {
        let bytes = self.line.as_bytes();
        let mut p = start;
        // Collect at most 4 whitespace-separated tokens before `(` (e.g. `new Foo [as Bar]`).
        let mut toks = [""; 4];
        let mut ntok = 0usize;
        let mut first_end = start;
        let mut open = None;
        while p < bytes.len() {
            while p < bytes.len() && bytes[p].is_ascii_whitespace() {
                p += 1;
            }
            if p >= bytes.len() {
                break;
            }
            if bytes[p] == b'(' {
                open = Some(p);
                break;
            }
            let t_start = p;
            while p < bytes.len() && !bytes[p].is_ascii_whitespace() {
                p += 1;
            }
            if ntok == 0 {
                first_end = p;
            }
            if ntok == 4 {
                break;
            }
            toks[ntok] = &self.line[t_start..p];
            ntok += 1;
        }

        if ntok > 0 {
            let first = toks[0];
            // Bare location frame: `at file.js:10:5`, `at <anonymous>:1:1`, `at :?:?`.
            // Reject non-empty all-digit prefixes so timestamps like `12:30:45` stay intact.
            if let Some(c) = line_col_suffix_start(first.as_bytes()) {
                if c == 0 || !first.as_bytes()[..c].iter().all(u8::is_ascii_digit) {
                    return true;
                }
            }
            if allow_bare_tag {
                if matches!(first, "native" | "<main>" | "<anonymous>") {
                    let after = self.line[first_end..].trim_start();
                    if after.is_empty() || after.starts_with("at ") || after.starts_with('(') {
                        return true;
                    }
                }
                if first.starts_with('/') {
                    let tail = self.line[start..].trim_end();
                    if line_col_suffix_start(tail.as_bytes()).is_some() {
                        return true;
                    }
                }
            }
        }

        // Parenthesized frame (named or anonymous), e.g. `at (unknown at :30:227194)`,
        // `at Ow (unknown at :30:227194)`, `at Object.foo [as bar] (a.js:1:2)`, `at fn (native)`.
        let Some(open) = open else {
            return false;
        };
        if ntok >= 2
            && toks[ntok - 2] == "[as"
            && toks[ntok - 1].len() > 1
            && toks[ntok - 1].ends_with(']')
        {
            ntok -= 2;
        }
        let prefix_ok = match &toks[..ntok] {
            [] => true,
            [a] => !matches!(*a, "at" | "in" | "of") && !a.contains(',') && !a.contains(';'),
            [kw, b] => {
                matches!(*kw, "new" | "async" | "get" | "set")
                    && !b.contains(',')
                    && !b.contains(';')
            }
            _ => false,
        };
        if !prefix_ok {
            return false;
        }
        let inner_start = open + 1;
        let Some(info) = self.next_close(inner_start) else {
            return false;
        };
        if info.close_idx - inner_start == "native".len()
            && &self.line[inner_start..info.close_idx] == "native"
        {
            return true;
        }
        if let Some(colon_idx) = info.loc_colon_start {
            if colon_idx >= inner_start
                && (colon_idx == inner_start
                    || info.last_non_digit.is_some_and(|idx| idx >= inner_start))
            {
                return true;
            }
        }
        false
    }
}

/// The part of a script error worth showing the code model: the message, without the
/// (minified, engine-internal) JS stack frames. Runs in `O(N)` time on untrusted input.
pub(crate) fn model_error(e: String) -> String {
    let mut out = String::new();
    for line in e.lines() {
        let trimmed = line.trim_start();
        let lead = line.len() - trimmed.len();
        let mut scan = LineScan::new(line);
        if trimmed.starts_with("at ") && scan.is_stack_frame(lead + 3, true) {
            break;
        }
        // Frames appended on the same line (`... at f (unknown at :30:227194) at g ...`).
        let mut kept = line;
        let mut truncated = false;
        for (i, _) in line.match_indices(" at ") {
            if scan.is_stack_frame(i + 4, false) {
                kept = &line[..i];
                truncated = true;
                break;
            }
        }
        if !out.is_empty() {
            out.push('\n');
        }
        out.push_str(kept);
        if truncated {
            break;
        }
    }
    let out = out.trim_end().to_string();
    if out.is_empty() {
        e
    } else {
        out
    }
}

fn validate_edit_inner(
    code: &str,
    selection: &[String],
    instruction: &str,
    compile: Option<bool>,
) -> (EditValidation, Option<Vec<u8>>) {
    let fail = |error: String| {
        (
            EditValidation {
                ok: false,
                error: Some(error),
                warnings: Vec::new(),
                mesh_names: Vec::new(),
                mesh_count: 0,
            },
            None,
        )
    };
    if code.trim().is_empty() {
        return fail("The model reply did not contain a scene script.".to_string());
    }
    if code.len() > MAX_SCRIPT_BYTES {
        return fail("The generated script exceeds the 1 MB script limit.".to_string());
    }
    let (scene, glb) = match run_scene(code, compile) {
        Ok(s) => s,
        Err(e) => return fail(model_error(e)),
    };
    let warnings: Vec<String> = scene
        .diagnostics
        .iter()
        .filter(|d| d.severity == "warning")
        .take(MAX_WARNINGS)
        .map(|d| d.message.clone())
        .collect();
    let names: Vec<String> = if scene.nodes.is_empty() {
        scene.meshes.iter().map(|m| m.name.clone()).collect()
    } else {
        scene.nodes.iter().map(|n| n.name.clone()).collect()
    };
    let mesh_count = if scene.nodes.is_empty() {
        scene.meshes.len()
    } else {
        scene.nodes.iter().filter(|n| n.mesh.is_some()).count()
    };
    let lost: Vec<String> = normalize_selection(selection)
        .into_iter()
        .filter(|sel| !names.iter().any(|n| n == sel))
        .collect();
    let error = if mesh_count == 0 {
        Some("The edited scene contains no meshes.".to_string())
    } else if !lost.is_empty() && !mentions_removal(instruction) {
        Some(if lost.len() == 1 {
            format!("The edited scene no longer contains the selected mesh \"{}\".", lost[0])
        } else {
            format!(
                "The edited scene no longer contains the selected meshes {}.",
                lost.iter().map(|m| format!("\"{}\"", m)).collect::<Vec<_>>().join(", ")
            )
        })
    } else {
        None
    };
    let glb = if error.is_none() { glb } else { None };
    (EditValidation { ok: error.is_none(), error, warnings, mesh_names: names, mesh_count }, glb)
}

/// Short spoken summary of an edit result (matches `describeEditResult` on the web).
pub fn describe_result(applied: bool, error: Option<&str>) -> String {
    if applied {
        return "Done.".to_string();
    }
    let reason: String =
        error.unwrap_or("the edit was rejected").split_whitespace().collect::<Vec<_>>().join(" ");
    format!("Sorry, I couldn't apply that: {}", truncate_chars(&reason, 160))
}

fn str_arg<'a>(req: &'a Value, key: &str) -> Option<&'a str> {
    req.get(key).and_then(Value::as_str)
}

/// `selection` as a string (one mesh), an array of strings, or absent.
fn selection_arg(req: &Value) -> Vec<String> {
    match req.get("selection") {
        Some(Value::String(s)) => normalize_selection(&[s.as_str()]),
        Some(Value::Array(a)) => {
            normalize_selection(&a.iter().filter_map(Value::as_str).collect::<Vec<_>>())
        }
        _ => Vec::new(),
    }
}

/// One JSON request → one JSON response; the single entry point mobile apps call.
///
/// `validate` / `image_validate` accept `"compile": true` (plus optional boolean
/// `"bakeAnimations"`, default `true`; non-boolean values are ignored): an accepted script then
/// also returns `glb` (base64), `glbBytes`, `bakeAnimations`, and `texturePackToken`, compiled
/// from the same evaluation (serialized before the validation scene graph is extracted, so for
/// deterministic scripts it is byte-identical to `transcode_three_to_glb_with_options`), so
/// hosts can load it instead of compiling the script again. The GLB is omitted (`glbOmitted`)
/// when the texture pack changed during the compile or it exceeds [`MAX_INLINE_GLB_BYTES`].
/// `texture_pack_token` returns the current pack token so hosts can detect a later change.
///
/// Ops: `messages`, `repair`, `extract`, `validate`, `describe`, the image ops (`image_*`), the AI
/// texture ops (`texture_key`, `texture_derive`, `texture_pack_validate`, `texture_pack_add`,
/// `texture_image_request`, `texture_image_parse`, `texture_pack_set`, `texture_requests`), plus
/// the voice ops handled by
/// [`crate::ai_voice::voice_call`] (`voice_setup`, `voice_parse`, `voice_audio`, `voice_text`,
/// `voice_tool_result`, `voice_tools`).
pub fn ai_call(request: &str) -> String {
    let req: Value = match serde_json::from_str(request) {
        Ok(v) => v,
        Err(e) => return json!({"error": format!("invalid request JSON: {}", e)}).to_string(),
    };
    let op = str_arg(&req, "op").unwrap_or("");
    let out = match op {
        "messages" => json!({
            "messages": build_messages(
                str_arg(&req, "source").unwrap_or(""),
                &selection_arg(&req),
                str_arg(&req, "instruction").unwrap_or(""),
            )
        }),
        "repair" => json!({"message": repair_message(str_arg(&req, "error").unwrap_or(""))}),
        "extract" => json!({"code": extract_script(str_arg(&req, "reply").unwrap_or(""))}),
        "validate" => {
            let compile = compile_arg(&req);
            let pack_token = texture_pack_token();
            let (v, glb) = validate_edit_inner(
                str_arg(&req, "code").unwrap_or(""),
                &selection_arg(&req),
                str_arg(&req, "instruction").unwrap_or(""),
                compile,
            );
            let mut out = json!({
                "ok": v.ok,
                "warnings": v.warnings,
                "meshNames": v.mesh_names,
                "meshCount": v.mesh_count,
            });
            if let Some(e) = v.error {
                out["error"] = json!(e);
            }
            attach_glb(&mut out, glb, compile, pack_token);
            out
        }
        "describe" => json!({
            "text": describe_result(
                req.get("applied").and_then(Value::as_bool).unwrap_or(false),
                str_arg(&req, "error"),
            )
        }),
        "select" => crate::ai_select::select_call(&req),
        "select_messages" => crate::ai_select::select_messages_call(&req),
        "select_parse" => crate::ai_select::select_parse_call(&req),
        "select_say" => crate::ai_select::select_say_call(&req),
        "select_context" => crate::ai_select::select_context_call(&req),
        "parse_command" => {
            crate::ai_select::parse_voice_command(str_arg(&req, "text").unwrap_or("")).to_json()
        }
        "image_messages" => crate::ai_image::image_messages_call(&req),
        "image_validate" => crate::ai_image::image_validate_call(&req),
        "image_repair" => crate::ai_image::image_repair_call(&req),
        "texture_key" => crate::ai_texture::texture_key_call(&req),
        "texture_derive" => crate::ai_texture::texture_derive_call(&req),
        "texture_pack_validate" => crate::ai_texture::texture_pack_validate_call(&req),
        "texture_pack_add" => crate::ai_texture::texture_pack_add_call(&req),
        "texture_image_request" => crate::ai_texture::texture_image_request_call(&req),
        "texture_image_parse" => crate::ai_texture::texture_image_parse_call(&req),
        "texture_pack_set" => crate::ai_texture::texture_pack_set_call(&req),
        "texture_requests" => crate::ai_texture::texture_requests_call(&req),
        "texture_pack_token" => json!({"texturePackToken": texture_pack_token()}),
        _ if op.starts_with("voice_") => crate::ai_voice::voice_call(op, &req),
        _ => json!({"error": format!("unknown op '{}'", op)}),
    };
    out.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    const BASE: &str = "const roof = new THREE.Mesh(new THREE.BoxGeometry(2, 0.2, 2), new THREE.MeshStandardMaterial());\nroof.name = 'Roof';\nroof.position.y = 2;\nscene.add(roof);";

    #[test]
    fn prompt_matches_the_web_plugin() {
        let ts = include_str!("../../three-live/src/plugins/ai.ts");
        for line in SYSTEM_PROMPT.lines().filter(|l| !l.starts_with("Reply with the COMPLETE")) {
            let escaped = line.replace('\'', "\\'");
            assert!(ts.contains(&escaped), "ai.ts SYSTEM_PROMPT is missing: {}", line);
        }
    }

    #[test]
    fn messages_include_source_selection_and_instruction() {
        let m = build_messages(BASE, &["Roof".to_string()], "  make it red  ");
        assert_eq!(m[0]["role"], "system");
        let user = m[1]["content"].as_str().unwrap();
        assert!(user.contains("```js\nconst roof"));
        assert!(user.contains("The user selected the mesh named \"Roof\""));
        assert!(user.ends_with("Instruction: make it red"));
        let no_sel = build_messages(BASE, &["".to_string()], "x");
        assert!(!no_sel[1]["content"].as_str().unwrap().contains("selected"));
        let long = build_messages(BASE, &[], &"a".repeat(5000));
        assert!(long[1]["content"].as_str().unwrap().len() < BASE.len() + 2100);
    }

    #[test]
    fn extract_script_handles_fences_and_fallbacks() {
        assert_eq!(extract_script("Here:\n```js\nscene.add(a);\n```\nDone."), "scene.add(a);");
        assert_eq!(
            extract_script("```text\nnotes\n```\n```javascript\nscene.add(b);\n```"),
            "scene.add(b);"
        );
        assert_eq!(extract_script("```\nscene.add(c);\n```"), "scene.add(c);");
        assert_eq!(
            extract_script("```js\nscene.add(d);\n// truncated"),
            "scene.add(d);\n// truncated"
        );
        assert_eq!(extract_script("scene.add(e);"), "scene.add(e);");
        assert_eq!(extract_script("I can't do that."), "");
        assert_eq!(extract_script("scenery only"), "");
    }

    #[test]
    fn validate_accepts_good_edits_and_rejects_bad_ones() {
        let red =
            BASE.replace("MeshStandardMaterial()", "MeshStandardMaterial({ color: 0xff0000 })");
        let ok = validate_edit(&red, &["Roof".to_string()], "make it red");
        assert!(ok.ok, "{:?}", ok.error);
        assert_eq!(ok.mesh_count, 1);
        assert!(ok.mesh_names.contains(&"Roof".to_string()));

        let broken = validate_edit("scene.add(new THREE.Mesh(", &[], "x");
        assert!(!broken.ok && broken.error.unwrap().to_lowercase().contains("syntax"));

        let empty = validate_edit("const g = new THREE.Group(); scene.add(g);", &[], "x");
        assert_eq!(empty.error.as_deref(), Some("The edited scene contains no meshes."));

        let renamed = BASE.replace("'Roof'", "'Top'");
        let lost = validate_edit(&renamed, &["Roof".to_string()], "make it red");
        assert!(lost.error.unwrap().contains("no longer contains the selected mesh \"Roof\""));
        assert!(validate_edit(&renamed, &["Roof".to_string()], "Rename the roof to Top").ok);

        assert!(!validate_edit("", &[], "x").ok);
        assert!(validate_edit(&"x".repeat(MAX_SCRIPT_BYTES + 1), &[], "x")
            .error
            .unwrap()
            .contains("1 MB"));
    }

    #[test]
    fn multi_selection_prompt_and_validation() {
        let sel = vec!["Roof".to_string(), "Door".to_string(), "Roof".to_string(), String::new()];
        let m = build_messages(BASE, &sel, "paint them");
        let user = m[1]["content"].as_str().unwrap();
        assert!(user.contains("The user selected the meshes named \"Roof\", \"Door\"; the instruction refers to them."));
        let two = format!("{}\nconst door = new THREE.Mesh(new THREE.BoxGeometry(1, 2, 0.1), new THREE.MeshStandardMaterial());\ndoor.name = 'Door';\nscene.add(door);", BASE);
        assert!(validate_edit(&two, &sel, "paint them").ok);
        let lost = validate_edit(
            BASE,
            &["Roof".to_string(), "Door".to_string(), "Gate".to_string()],
            "paint them",
        );
        assert_eq!(
            lost.error.as_deref(),
            Some("The edited scene no longer contains the selected meshes \"Door\", \"Gate\".")
        );
        let many: Vec<String> = (0..80).map(|i| format!("M{}", i)).collect();
        assert_eq!(normalize_selection(&many).len(), MAX_SELECTED);
        let r: Value = serde_json::from_str(&ai_call(&json!({"op": "messages", "source": BASE, "selection": ["Roof", "Door"], "instruction": "x"}).to_string())).unwrap();
        assert!(r["messages"][1]["content"]
            .as_str()
            .unwrap()
            .contains("meshes named \"Roof\", \"Door\""));
    }

    #[test]
    fn selection_sentence_matches_the_web_plugin() {
        let ts = include_str!("../../three-live/src/plugins/ai.ts");
        assert!(ts.contains(
            "The user selected the mesh named \"${selected[0]}\"; the instruction refers to it."
        ));
        assert!(ts.contains("The user selected the meshes named ${selected.map((m) => `\"${m}\"`).join(', ')}; the instruction refers to them."));
    }

    #[test]
    fn describe_is_short() {
        assert_eq!(describe_result(true, None), "Done.");
        let long = describe_result(false, Some(&"bad\n".repeat(200)));
        assert!(long.starts_with("Sorry, I couldn't apply that: bad bad"));
        assert!(long.chars().count() < 200);
    }

    const ANIMATED: &str = "const roof = new THREE.Mesh(new THREE.BoxGeometry(2, 0.2, 2), new THREE.MeshStandardMaterial());\nroof.name = 'Roof';\nscene.add(roof);\nfunction animate(t) { roof.rotation.y = t; }";

    fn glb_of(r: &Value) -> Vec<u8> {
        crate::kernels::decode_base64_str(r["glb"].as_str().expect("glb"), 64 << 20).unwrap()
    }

    #[test]
    fn validate_compile_returns_the_glb_compile_would_produce() {
        let _pack = crate::ai_texture::lock_default_pack_for_test();
        for code in [BASE, ANIMATED] {
            let r: Value = serde_json::from_str(&ai_call(
                &json!({"op": "validate", "code": code, "selection": "Roof", "instruction": "x",
                        "compile": true})
                .to_string(),
            ))
            .unwrap();
            assert_eq!(r["ok"], true, "{r}");
            let glb = glb_of(&r);
            assert_eq!(r["glbBytes"], json!(glb.len()));
            assert_eq!(r["bakeAnimations"], true);
            assert_eq!(&glb[0..4], b"glTF");
            let compiled = crate::transcode_three_to_glb(code).unwrap();
            assert_eq!(glb, compiled, "validate+compile GLB must equal ThreeCompiler.compile");
        }
        // bakeAnimations: false matches the unbaked compile.
        let r: Value = serde_json::from_str(&ai_call(
            &json!({"op": "validate", "code": ANIMATED, "instruction": "x", "compile": true,
                    "bakeAnimations": false})
            .to_string(),
        ))
        .unwrap();
        assert_eq!(r["bakeAnimations"], false);
        assert_eq!(
            glb_of(&r),
            crate::transcode_three_to_glb_with_options(ANIMATED, false).unwrap()
        );
    }

    #[test]
    fn validate_compile_is_backward_compatible_and_skips_rejected_edits() {
        let _pack = crate::ai_texture::lock_default_pack_for_test();
        // No `compile`: same response as before (no GLB).
        let r: Value = serde_json::from_str(&ai_call(
            &json!({"op": "validate", "code": BASE, "instruction": "x"}).to_string(),
        ))
        .unwrap();
        assert_eq!(r["ok"], true);
        assert!(r.get("glb").is_none() && r.get("glbBytes").is_none());
        // Rejected (lost selection / compile error): never a GLB.
        let lost: Value = serde_json::from_str(&ai_call(
            &json!({"op": "validate", "code": BASE, "selection": "Lamp", "instruction": "red",
                    "compile": true})
            .to_string(),
        ))
        .unwrap();
        assert_eq!(lost["ok"], false);
        assert!(lost.get("glb").is_none());
        let broken: Value = serde_json::from_str(&ai_call(
            &json!({"op": "validate", "code": "scene.add(new THREE.Nope());", "instruction": "x",
                    "compile": true})
            .to_string(),
        ))
        .unwrap();
        assert_eq!(broken["ok"], false);
        assert!(broken.get("glb").is_none());
        // The Rust API agrees with the JSON op.
        let (v, glb) = validate_edit_compiled(BASE, &["Roof".to_string()], "x", true);
        assert!(v.ok);
        assert_eq!(v, validate_edit(BASE, &["Roof".to_string()], "x"));
        assert_eq!(glb.unwrap(), crate::transcode_three_to_glb(BASE).unwrap());
    }

    /// A SpotLight whose target sits under a group with a hand-set matrix
    /// (`matrixAutoUpdate = false`): scene-graph extraction must not clobber it before the GLB
    /// is serialized.
    const MANUAL_MATRIX: &str = "\
        const g = new THREE.Group(); g.name = 'Rig'; g.matrixAutoUpdate = false;\n\
        g.matrix.makeTranslation(5, 0, 0); g.position.set(1, 2, 3); scene.add(g);\n\
        const box = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());\n\
        box.name = 'Box'; g.add(box);\n\
        const spot = new THREE.SpotLight(0xffffff, 2); spot.position.set(0, 4, 0); scene.add(spot);\n\
        const target = new THREE.Object3D(); target.name = 'Target'; g.add(target);\n\
        spot.target = target;";

    /// Scripts whose `onSelect` handlers mutate closure state that `animate(t)` reads: the
    /// validation scene-graph extraction traces those handlers, so it must run after the GLB is
    /// serialized or the baked animation changes (vault door opens / bounce appears).
    const BYTE_IDENTITY_SCRIPTS: &[(&str, &str)] = &[
        ("vanilla/anim_07", include_str!("../../evals/scripts/vanilla/anim_07.js")),
        ("guided/anim_07", include_str!("../../evals/scripts/guided/anim_07.js")),
        ("vanilla/anim_12", include_str!("../../evals/scripts/vanilla/anim_12.js")),
        ("manual-matrix", MANUAL_MATRIX),
        ("animated", ANIMATED),
        // Multi-plane TL308 overlaps (used to flip between faces via HashMap order in
        // `spatial_lint.rs`, plus `xr_03` exercises a light/material toggle callback).
        ("fixtures/n1_kitchen", include_str!("../../evals/fixtures/n1_kitchen.js")),
        ("vanilla/xr_03", include_str!("../../evals/scripts/vanilla/xr_03.js")),
    ];

    #[test]
    fn validate_glb_is_byte_identical_for_interactive_and_manual_matrix_scripts() {
        let _pack = crate::ai_texture::lock_default_pack_for_test();
        use crate::constants::{with_procedural_textures_mode, ProceduralTexturesMode};
        for (name, code) in BYTE_IDENTITY_SCRIPTS {
            for mode in [ProceduralTexturesMode::Embed, ProceduralTexturesMode::Defer] {
                for bake in [true, false] {
                    with_procedural_textures_mode(mode, || {
                        let separate = crate::transcode_three_to_glb_with_options(code, bake)
                            .unwrap_or_else(|e| panic!("{name}: compile failed: {e}"));
                        let (scene, glb) = crate::validate_three_script_with_glb(code, bake)
                            .unwrap_or_else(|e| panic!("{name}: validate+compile failed: {e}"));
                        assert!(
                            glb == separate,
                            "{name} ({mode:?}, bake={bake}): validate GLB differs from compile \
                             ({} vs {} bytes)",
                            glb.len(),
                            separate.len()
                        );
                        // Pre-serialization extraction matches plain validation without mutating the scene.
                        let plain = crate::validate_three_script(code).unwrap();
                        let names = |s: &crate::SceneGraph| {
                            (
                                s.nodes.iter().map(|n| n.name.clone()).collect::<Vec<_>>(),
                                s.nodes.iter().filter(|n| n.mesh.is_some()).count(),
                                s.meshes.len(),
                            )
                        };
                        assert_eq!(names(&scene), names(&plain), "{name}: scene graph changed");
                        if *name == "manual-matrix" {
                            assert_eq!(
                                scene.lights[0].direction, plain.lights[0].direction,
                                "manual-matrix SpotLight direction changed"
                            );
                        }
                        // The accept/reject decision and warnings match the plain validators in
                        // both Embed and Defer modes.
                        assert_eq!(
                            validate_edit_compiled(code, &[], "x", bake).0,
                            validate_edit(code, &[], "x"),
                            "{name} ({mode:?}, bake={bake}): edit validation changed"
                        );
                        assert_eq!(
                            crate::ai_image::validate_image_scene_compiled(code, bake).0,
                            crate::ai_image::validate_image_scene(code),
                            "{name} ({mode:?}, bake={bake}): image validation changed"
                        );
                    });
                }
            }
        }
    }

    #[test]
    fn validate_glb_unnamed_object_refs_stay_byte_identical() {
        let _pack = crate::ai_texture::lock_default_pack_for_test();
        use crate::constants::{with_procedural_textures_mode, ProceduralTexturesMode};
        let cases: &[(&str, &str)] = &[
            (
                "unnamed-target-before-btn",
                "const t = new THREE.Mesh(new THREE.BoxGeometry(1,1,1), new THREE.MeshStandardMaterial());\n\
                 const b = new THREE.Mesh(new THREE.BoxGeometry(1,1,1), new THREE.MeshStandardMaterial());\n\
                 b.name = 'Btn'; b.position.x = 2;\n\
                 b.userData.interactivity = { onSelect: { action: 'toggleVisibility', target: t } };\n\
                 scene.add(t, b);",
            ),
            (
                "same-node-xr-and-asset-refs",
                "const h = new THREE.Mesh(new THREE.BoxGeometry(1,1,1), new THREE.MeshStandardMaterial());\n\
                 h.name = 'Holder';\n\
                 const x = new THREE.Mesh(new THREE.BoxGeometry(1,1,1), new THREE.MeshStandardMaterial());\n\
                 const y = new THREE.Mesh(new THREE.BoxGeometry(1,1,1), new THREE.MeshStandardMaterial());\n\
                 x.position.x = 2; y.position.x = 4;\n\
                 h.userData.xr = { ref: x }; h.userData.asset = { ref: y };\n\
                 scene.add(h, x, y);",
            ),
            (
                "unnamed-sprite-ref",
                "const h = new THREE.Mesh(new THREE.BoxGeometry(1,1,1), new THREE.MeshStandardMaterial());\n\
                 h.name = 'Holder';\n\
                 const s = new THREE.Sprite(new THREE.SpriteMaterial({ color: 0xffffff }));\n\
                 s.position.y = 2; h.userData.xr = { ref: s };\n\
                 scene.add(h, s);",
            ),
            (
                "unnamed-mesh-in-scene-fog",
                "const m = new THREE.Mesh(new THREE.BoxGeometry(1,1,1), new THREE.MeshStandardMaterial());\n\
                 scene.userData.xr = { fog: { ref: m } };\n\
                 scene.add(m);",
            ),
            (
                "animate-branches-on-unnamed-target",
                "const t = new THREE.Mesh(new THREE.BoxGeometry(1,1,1), new THREE.MeshStandardMaterial());\n\
                 const b = new THREE.Mesh(new THREE.BoxGeometry(1,1,1), new THREE.MeshStandardMaterial());\n\
                 b.name = 'Btn'; b.position.x = 2;\n\
                 b.userData.interactivity = { onSelect: { action: 'toggleVisibility', target: t } };\n\
                 scene.add(t, b);\n\
                 function animate(time) { t.position.y = t.name ? Math.sin(time) : 0; }",
            ),
        ];
        for (name, code) in cases {
            for mode in [ProceduralTexturesMode::Embed, ProceduralTexturesMode::Defer] {
                for bake in [true, false] {
                    with_procedural_textures_mode(mode, || {
                        // `Sprite`'s pre-existing `spriteAutoId` counter is not reset on warm VMs,
                        // so use fresh engines for the sprite case to compare deterministic output.
                        let (separate, scene, glb, plain) = if *name == "unnamed-sprite-ref" {
                            let mut e1 = crate::ThreeEngine::new_core().unwrap();
                            let sep = e1.compile_glb_with_options(code, bake).unwrap();
                            let mut e2 = crate::ThreeEngine::new_core().unwrap();
                            let (sc, g) = e2.execute_and_compile_glb(code, bake).unwrap();
                            let mut e3 = crate::ThreeEngine::new_core().unwrap();
                            let pl = e3.execute(code).unwrap();
                            (sep, sc, g, pl)
                        } else {
                            let sep = crate::transcode_three_to_glb_with_options(code, bake)
                                .unwrap_or_else(|e| panic!("{name}: compile failed: {e}"));
                            let (sc, g) = crate::validate_three_script_with_glb(code, bake)
                                .unwrap_or_else(|e| panic!("{name}: validate+compile failed: {e}"));
                            let pl = crate::validate_three_script(code).unwrap();
                            (sep, sc, g, pl)
                        };
                        assert!(
                            glb == separate,
                            "{name} ({mode:?}, bake={bake}): GLB mismatch ({} vs {} bytes)",
                            glb.len(),
                            separate.len()
                        );
                        assert_eq!(
                            scene.nodes.iter().map(|n| &n.name).collect::<Vec<_>>(),
                            plain.nodes.iter().map(|n| &n.name).collect::<Vec<_>>(),
                            "{name}: node names diverged from validate_three_script"
                        );
                    });
                }
            }
        }
    }

    #[test]
    fn validate_compile_stateful_callback_and_deferred_procedural_presets() {
        let _pack = crate::ai_texture::lock_default_pack_for_test();
        use crate::constants::{with_procedural_textures_mode, ProceduralTexturesMode};
        // Stateful callback: step 2 traces it once (no second trace on mutated closure state).
        let stateful = "\
            const m = new THREE.Mesh(new THREE.BoxGeometry(1,1,1), new THREE.MeshStandardMaterial());\n\
            m.name = 'Btn';\n\
            let calls = 0;\n\
            m.userData.interactivity = { onSelect: () => { calls++; m.position.x = calls; if (calls > 10) throw new Error('exhausted'); } };\n\
            scene.add(m);";
        let plain = validate_edit(stateful, &[], "x");
        let (compiled, glb) = validate_edit_compiled(stateful, &[], "x", true);
        assert!(glb.is_some());
        assert_eq!(compiled, plain, "stateful callback TL116 must match plain validate");
        assert!(
            !compiled.warnings.iter().any(|w| w.contains("exhausted")),
            "callback was traced twice: {:?}",
            compiled.warnings
        );

        // Deferred procedural preset: step 1b uses a lightweight lazy key instead of PNG-encoding,
        // and repeat clones share the same key for texture quota parity.
        let proc_script = "\
            const p1 = THREE.ProceduralTexture.wood({ size: 64, seed: 7 });\n\
            const p2 = THREE.ProceduralTexture.wood({ size: 64, seed: 7, repeat: 2 });\n\
            const a = new THREE.Mesh(new THREE.BoxGeometry(1,1,1), new THREE.MeshStandardMaterial(p1));\n\
            const b = new THREE.Mesh(new THREE.BoxGeometry(1,1,1), new THREE.MeshStandardMaterial(p2));\n\
            a.name = 'A'; b.name = 'B'; b.position.x = 3;\n\
            scene.add(a, b);";
        with_procedural_textures_mode(ProceduralTexturesMode::Defer, || {
            let separate = crate::transcode_three_to_glb_with_options(proc_script, false).unwrap();
            let (scene, glb) = crate::validate_three_script_with_glb(proc_script, false).unwrap();
            assert_eq!(glb, separate, "deferred procedural GLB mismatch");
            let u0 = scene.materials[0].base_color_texture.as_deref().unwrap_or("");
            let u1 = scene.materials[1].base_color_texture.as_deref().unwrap_or("");
            assert!(u0.starts_with("tl:"), "expected lazy key instead of PNG URI, got: {u0:.32}");
            assert_eq!(u0, u1, "repeat clone must share the same lazy texture key");
            assert_eq!(
                crate::ai_image::validate_image_scene_compiled(proc_script, false).0,
                crate::ai_image::validate_image_scene(proc_script)
            );
        });
    }

    /// Corpus check (slow; `cargo test --release --lib -- --ignored validate_glb_corpus`): for
    /// every deterministic eval script, the validate GLB equals the compile GLB in all
    /// procedural-mode / bake combinations.
    #[test]
    #[ignore]
    fn validate_glb_corpus_byte_identity() {
        let _pack = crate::ai_texture::lock_default_pack_for_test();
        use crate::constants::{with_procedural_textures_mode, ProceduralTexturesMode};
        let evals = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../evals");
        let mut files = Vec::new();
        let mut dirs = vec![evals.join("scripts"), evals.join("fixtures")];
        while let Some(d) = dirs.pop() {
            for e in std::fs::read_dir(&d).unwrap().flatten() {
                let p = e.path();
                if p.is_dir() {
                    dirs.push(p);
                } else if p.extension().is_some_and(|x| x == "js") {
                    files.push(p);
                }
            }
        }
        files.sort();
        let (mut same, mut nondet, mut both_err, mut bad) = (0, 0, 0, Vec::new());
        let (mut v_same, mut v_nondet, mut v_ser_err, mut v_bad) = (0, 0, 0, Vec::new());
        for f in &files {
            let code = std::fs::read_to_string(f).unwrap();
            // Validation results (warnings included) match the plain validators.
            let plain =
                (validate_edit(&code, &[], "x"), crate::ai_image::validate_image_scene(&code));
            let again =
                (validate_edit(&code, &[], "x"), crate::ai_image::validate_image_scene(&code));
            for bake in [true, false] {
                let compiled = (
                    validate_edit_compiled(&code, &[], "x", bake).0,
                    crate::ai_image::validate_image_scene_compiled(&code, bake).0,
                );
                if plain != again {
                    v_nondet += 1;
                } else if plain == compiled {
                    v_same += 1;
                } else if crate::transcode_three_to_glb_with_options(&code, bake).is_err() {
                    // Validates but cannot serialize: now rejected at validate time.
                    assert!(
                        !compiled.0.ok && !compiled.1.ok,
                        "{} bake={bake}: serialize failure must reject both validators",
                        f.display()
                    );
                    v_ser_err += 1;
                } else {
                    v_bad.push(format!("{} bake={bake}", f.display()));
                }
            }
            for mode in [ProceduralTexturesMode::Embed, ProceduralTexturesMode::Defer] {
                for bake in [true, false] {
                    with_procedural_textures_mode(mode, || {
                        let a = crate::transcode_three_to_glb_with_options(&code, bake);
                        let b = crate::transcode_three_to_glb_with_options(&code, bake);
                        let c = crate::validate_three_script_with_glb(&code, bake).map(|r| r.1);
                        match (a, b, c) {
                            (Err(_), _, Err(_)) => both_err += 1,
                            (Ok(a), Ok(b), Ok(_)) if a != b => nondet += 1,
                            (Ok(a), _, Ok(c)) if a == c => same += 1,
                            (Ok(a), _, Ok(c)) => {
                                // Re-check: a script whose compile output itself varies between
                                // runs (wall-clock/GC-sensitive) is nondeterministic, not a
                                // validate/compile mismatch.
                                let more: Vec<_> = (0..3)
                                    .map(|_| {
                                        crate::transcode_three_to_glb_with_options(&code, bake)
                                    })
                                    .collect();
                                if more.iter().any(|m| m.as_ref().ok() != Some(&a)) {
                                    nondet += 1;
                                } else {
                                    bad.push(format!(
                                        "{} {mode:?} bake={bake}: {} vs {} bytes",
                                        f.display(),
                                        c.len(),
                                        a.len()
                                    ));
                                }
                            }
                            _ => bad.push(format!("{} {mode:?} bake={bake}: error", f.display())),
                        }
                    });
                }
            }
        }
        eprintln!(
            "corpus: {} scripts, {same} identical, {nondet} nondeterministic, {both_err} both-error, \
             {} differing",
            files.len(),
            bad.len()
        );
        eprintln!(
            "validation: {v_same} identical, {v_nondet} nondeterministic, {v_ser_err} \
             serialize-error, {} differing",
            v_bad.len()
        );
        assert!(bad.is_empty(), "validate GLB differs from compile GLB: {bad:#?}");
        assert!(v_bad.is_empty(), "validation differs from plain validate: {v_bad:#?}");
    }

    #[test]
    fn serialization_failures_reject_with_a_trimmed_error() {
        let _pack = crate::ai_texture::lock_default_pack_for_test();
        // Validates as a scene but exceeds a loop limit while serializing to GLB.
        let code = include_str!("../../evals/scripts/guided/anim_15.js");
        let (v, glb) = validate_edit_compiled(code, &[], "x", true);
        assert!(!v.ok && glb.is_none());
        let err = v.error.unwrap();
        assert!(!err.contains('\n') && !err.contains("unknown at"), "untrimmed: {err}");
        assert_eq!(
            model_error("TypeError: x is not a function\n    at f (unknown at :30:227194)".into()),
            "TypeError: x is not a function"
        );
        assert_eq!(
            model_error(
                "sceneToGLB() failed: loop limit at Ow (unknown at :30:227194) at x".into()
            ),
            "sceneToGLB() failed: loop limit"
        );
        assert_eq!(
            model_error("sceneToGLB() failed at (unknown at :30:227194)".into()),
            "sceneToGLB() failed"
        );
        assert_eq!(
            model_error("Error at line 3 at (unknown at :30:227194)".into()),
            "Error at line 3"
        );
        assert_eq!(model_error("Error at x at (unknown at :30:227194)".into()), "Error at x");
        assert_eq!(model_error("Error at new Foo (a.js:1:2)".into()), "Error");
        assert_eq!(model_error("Error\n    at native".into()), "Error");
        assert_eq!(model_error("Error\n    at <anonymous>:1:1".into()), "Error");
        assert_eq!(model_error("Look at the door".into()), "Look at the door");
        assert_eq!(
            model_error("Unexpected token at foo (note: bar)".into()),
            "Unexpected token at foo (note: bar)"
        );
        assert_eq!(model_error("Failed at noon (12:00)".into()), "Failed at noon (12:00)");
        assert_eq!(
            model_error("SyntaxError: expected ';' at line 3, col 10".into()),
            "SyntaxError: expected ';' at line 3, col 10"
        );
        assert_eq!(
            model_error("Error at line 1\nat least one mesh".into()),
            "Error at line 1\nat least one mesh"
        );
        assert_eq!(model_error("Error at 12:30:45 UTC".into()), "Error at 12:30:45 UTC");
        assert_eq!(
            model_error("Error: failed at foo (12:30:45)".into()),
            "Error: failed at foo (12:30:45)"
        );
        assert_eq!(
            model_error("Error: failed at pos (1:2:3)".into()),
            "Error: failed at pos (1:2:3)"
        );
        assert_eq!(model_error("Error at (unknown at :?:?)".into()), "Error");
        assert_eq!(model_error("Error at :?:?".into()), "Error");
        assert_eq!(model_error("Error\n    at Object.foo [as bar] (a.js:1:2)".into()), "Error");
        assert_eq!(model_error("Error\n    at /path with spaces/a.js:1:2".into()), "Error");
        assert_eq!(model_error("Error café 🚀 at (unknown at :30:227194)".into()), "Error café 🚀");
        // Strictly O(N) on adversarial repeated `" at "` / unclosed-paren lines.
        let t0 = std::time::Instant::now();
        for pat in [
            format!("x{}", " at ".repeat(80_000)),
            format!("x{}", " at f(".repeat(80_000)),
            format!("x{}", " at f (".repeat(80_000)),
            format!("x{})", " at f (".repeat(80_000)),
            format!("x{}:1:2)", " at f (".repeat(80_000)),
            format!("x{}", " at f (12:30:45)".repeat(40_000)),
        ] {
            let _ = model_error(pat);
        }
        assert!(t0.elapsed().as_millis() < 500, "model_error was too slow: {:?}", t0.elapsed());
    }

    #[test]
    fn validate_compile_reports_the_texture_pack_token_and_size_cap() {
        let _pack = crate::ai_texture::lock_default_pack_for_test();
        let r: Value = serde_json::from_str(&ai_call(
            &json!({"op": "validate", "code": BASE, "instruction": "x", "compile": true})
                .to_string(),
        ))
        .unwrap();
        let token: Value =
            serde_json::from_str(&ai_call(&json!({"op": "texture_pack_token"}).to_string()))
                .unwrap();
        assert_eq!(r["texturePackToken"], token["texturePackToken"]);
        assert!(r.get("glbOmitted").is_none());
        // A pack change between reading the token and attaching the GLB drops the GLB.
        let mut out = json!({"ok": true});
        attach_glb(&mut out, Some(b"glTF".to_vec()), Some(true), texture_pack_token() + 1);
        assert_eq!(out["glbOmitted"], "texture-pack-changed");
        assert!(out.get("glb").is_none());
        // Oversized GLBs are not inlined.
        let mut big = json!({"ok": true});
        attach_glb(
            &mut big,
            Some(vec![0u8; MAX_INLINE_GLB_BYTES + 1]),
            Some(true),
            texture_pack_token(),
        );
        assert_eq!(big["glbOmitted"], "size");
        assert!(big.get("glb").is_none());
    }

    #[test]
    fn image_validate_compile_returns_the_compiled_glb() {
        let _pack = crate::ai_texture::lock_default_pack_for_test();
        let r: Value = serde_json::from_str(&ai_call(
            &json!({"op": "image_validate", "code": BASE, "compile": true}).to_string(),
        ))
        .unwrap();
        assert_eq!(r["ok"], true);
        assert_eq!(glb_of(&r), crate::transcode_three_to_glb(BASE).unwrap());
        let plain: Value = serde_json::from_str(&ai_call(
            &json!({"op": "image_validate", "code": BASE}).to_string(),
        ))
        .unwrap();
        assert!(plain.get("glb").is_none());
        let (v, glb) = crate::ai_image::validate_image_scene_compiled(BASE, true);
        assert_eq!(v, crate::ai_image::validate_image_scene(BASE));
        assert!(glb.is_some());
    }

    #[test]
    fn ai_call_dispatches_ops() {
        let r: Value = serde_json::from_str(&ai_call(
            &json!({"op": "messages", "source": BASE, "selection": "Roof", "instruction": "red"})
                .to_string(),
        ))
        .unwrap();
        assert_eq!(r["messages"].as_array().unwrap().len(), 2);
        let r: Value = serde_json::from_str(&ai_call(
            &json!({"op": "extract", "reply": "```js\nscene.add(x)\n```"}).to_string(),
        ))
        .unwrap();
        assert_eq!(r["code"], "scene.add(x)");
        let r: Value = serde_json::from_str(&ai_call(
            &json!({"op": "validate", "code": BASE, "selection": "Roof", "instruction": "x"})
                .to_string(),
        ))
        .unwrap();
        assert_eq!(r["ok"], true);
        assert!(r.get("error").is_none());
        let r: Value =
            serde_json::from_str(&ai_call(&json!({"op": "repair", "error": "E"}).to_string()))
                .unwrap();
        assert!(r["message"].as_str().unwrap().starts_with("That script was rejected"));
        let r: Value = serde_json::from_str(&ai_call(
            &json!({"op": "parse_command", "text": "select the lamp and make it red"}).to_string(),
        ))
        .unwrap();
        assert_eq!(r["kind"], "mixed");
        assert_eq!(r["instruction"], "make it red");
        let r: Value = serde_json::from_str(&ai_call(
            &json!({"op": "select", "query": "the lamp",
                    "entries": [{"name": "Lamp", "min": [0, 0, 0], "max": [1, 1, 1]}]})
            .to_string(),
        ))
        .unwrap();
        assert_eq!(r["names"], json!(["Lamp"]));
        let r: Value = serde_json::from_str(&ai_call(
            &json!({"op": "image_messages", "imageUrl": "data:image/png;base64,iVBORw0KGgo=", "prompt": "add chair"})
                .to_string(),
        ))
        .unwrap();
        assert_eq!(r["messages"].as_array().unwrap().len(), 2);
        let r: Value = serde_json::from_str(&ai_call(
            &json!({"op": "image_validate", "code": BASE}).to_string(),
        ))
        .unwrap();
        assert_eq!(r["ok"], true);
        let r: Value = serde_json::from_str(&ai_call(
            &json!({"op": "image_repair", "warnings": ["[TL302] Scene contains no Light"]})
                .to_string(),
        ))
        .unwrap();
        assert!(r["message"].as_str().unwrap().contains("[TL302]"));
        assert!(ai_call("{").contains("invalid request JSON"));
        assert!(ai_call("{\"op\":\"nope\"}").contains("unknown op"));
    }
}
