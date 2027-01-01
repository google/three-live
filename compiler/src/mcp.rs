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

//! Model Context Protocol (MCP) stdio server (`three-live-cli mcp`).
//!
//! Exposes Three-Live's headless compiler, 3D spatial linter (`TL100`–`TL402`),
//! pure-Rust 4-up PBR contact-sheet rasterizer, and 60 Hz simulation engine over
//! JSON-RPC 2.0 (`stdin`/`stdout`) for AI coding agents (Claude Code, Cursor,
//! Gemini CLI, Windsurf, Zed, Cline, and MCP Inspector).

use crate::glb::read_glb;
use crate::glb_validate::validate_glb_bytes;
use crate::gym::{GymObserveOptions, GymSession, GymStepOutput};
use crate::reference::{
    compare_scene_to_reference, compare_scene_to_reference_filtered, decode_reference_image,
    load_reference_bytes,
};
use crate::render::{
    encode_gif_frames, encode_png_rgba, encode_png_rgba_compressed, node_matches_layers,
    render_scene_rgba, render_scene_rgba_filtered, render_viewport_rgba,
    render_viewport_rgba_filtered, stitch_filmstrip_horizontal, RenderOptions, RenderSliceFilter,
    RenderViewMode,
};
use crate::scene::{CameraConfig, Diagnostic, SceneGraph};
use crate::sim::{
    evaluate_temporal_keyframes, simulate_scenario_from_source, SimAction, SIM_DT_SEC,
};
use crate::spatial_lint::{
    build_validation_report, compute_node_world_aabbs, compute_node_world_matrices, WorldAABB,
};
use crate::spatial_measure::{
    is_glb_input, load_scene_from_bytes_with_format, measure_all_nodes, measure_node,
    measure_node_pair, measure_node_pairs_batch, MeasureOptions, DEFAULT_MEASURE_TOLERANCE_M,
    MAX_BATCH_PAIRS, MAX_MEASURE_TOLERANCE_M, MAX_NEAREST_NEIGHBORS,
};
use crate::time::Stopwatch;
use crate::{
    extract_and_lint_html, is_html_source, transcode_glb_to_usdz, transcode_three_to_glb,
    transcode_three_to_usdz, validate_scene_source,
};
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::fs;
use std::io::{self, BufRead, BufReader, Write};
use std::path::Path;
use std::sync::{Arc, Mutex, OnceLock, RwLock};

/// Single solved pose frame produced by an optional CLI render pose hook.
pub struct McpPoseFrame {
    pub time_sec: f64,
    pub overrides: Vec<(usize, [f32; 3], [f32; 4])>,
    pub gap_tag: Option<&'static str>,
}

/// Planned pose overrides and metadata returned by an optional CLI render pose hook.
pub struct McpPosePlan {
    pub duration_sec: Option<f64>,
    pub single_frame_label: Option<String>,
    pub single_frame_gap_tag: Option<&'static str>,
    pub frames: Vec<McpPoseFrame>,
    pub metadata: Value,
}

/// Inputs passed to an optional CLI render pose hook during `three_live_render`.
pub struct McpPoseRequest<'a> {
    pub raw_bytes: &'a [u8],
    pub is_glb: bool,
    pub joints: Option<&'a Value>,
    pub recording_path: Option<&'a str>,
    pub time_sec: Option<f64>,
    pub frame_count: usize,
    pub turntable: bool,
    pub is_multi_frame: bool,
}

/// Hook function type registered by `three-live-cli` so binary-private kinematics / recording
/// posing integrates with `three_live_render` without adding bytes to `libthree_live_compiler`.
pub type McpPoseHook = fn(&McpPoseRequest<'_>) -> Result<Option<McpPosePlan>, String>;

static RENDER_POSE_HOOK: OnceLock<RwLock<Option<McpPoseHook>>> = OnceLock::new();

/// Registers the optional CLI pose/recording hook used by `three_live_render`.
pub fn register_render_pose_hook(hook: McpPoseHook) {
    let lock = RENDER_POSE_HOOK.get_or_init(|| RwLock::new(None));
    if let Ok(mut guard) = lock.write() {
        *guard = Some(hook);
    }
}

fn current_render_pose_hook() -> Option<McpPoseHook> {
    RENDER_POSE_HOOK.get().and_then(|lock| lock.read().ok().and_then(|g| *g))
}

fn apply_mcp_pose_overrides(scene: &mut SceneGraph, overrides: &[(usize, [f32; 3], [f32; 4])]) {
    for &(node_index, translation, rotation) in overrides {
        if let Some(node) = scene.nodes.get_mut(node_index) {
            node.translation = translation;
            node.rotation = rotation;
        }
    }
}

/// Default MCP protocol version advertised by the server when the client does not specify one.
pub const DEFAULT_MCP_PROTOCOL_VERSION: &str = "2024-11-05";

/// Supported MCP protocol versions.
const SUPPORTED_PROTOCOL_VERSIONS: &[&str] = &["2025-06-18", "2025-03-26", "2024-11-05"];

const BASE64_ALPHABET: &[u8; 64] =
    b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/// Encodes binary bytes as standard RFC 4648 Base64.
pub fn encode_base64(input: &[u8]) -> String {
    if input.is_empty() {
        return String::new();
    }
    let mut out = Vec::with_capacity(input.len().div_ceil(3) * 4);
    let mut chunks = input.chunks_exact(3);
    for chunk in &mut chunks {
        let b0 = chunk[0] as usize;
        let b1 = chunk[1] as usize;
        let b2 = chunk[2] as usize;
        out.push(BASE64_ALPHABET[b0 >> 2]);
        out.push(BASE64_ALPHABET[((b0 & 0x03) << 4) | (b1 >> 4)]);
        out.push(BASE64_ALPHABET[((b1 & 0x0f) << 2) | (b2 >> 6)]);
        out.push(BASE64_ALPHABET[b2 & 0x3f]);
    }
    let rem = chunks.remainder();
    if rem.len() == 1 {
        let b0 = rem[0] as usize;
        out.push(BASE64_ALPHABET[b0 >> 2]);
        out.push(BASE64_ALPHABET[(b0 & 0x03) << 4]);
        out.push(b'=');
        out.push(b'=');
    } else if rem.len() == 2 {
        let b0 = rem[0] as usize;
        let b1 = rem[1] as usize;
        out.push(BASE64_ALPHABET[b0 >> 2]);
        out.push(BASE64_ALPHABET[((b0 & 0x03) << 4) | (b1 >> 4)]);
        out.push(BASE64_ALPHABET[(b1 & 0x0f) << 2]);
        out.push(b'=');
    }
    String::from_utf8(out).unwrap_or_default()
}

const AUTHORING_GUIDE_RESOURCE_URI: &str = "three-live://docs/authoring-guide";

const AUTHORING_GUIDE_MARKDOWN: &str = r#"# Three-Live Authoring Guide for AI Coding Agents

- **Execution Model**: `THREE` and `scene` (`THREE.Scene`) are pre-defined globals in a sandboxed VM. Build your scene and attach root objects with `scene.add(...)`.
- **Target Parity**: The exact same Three.js script compiles on-device to native **Android (Google Filament & Jetpack XR SceneCore)**, **iOS & visionOS (Apple RealityKit & Quick Look `.usdz`)**, **headless CLI/MCP (`three-live-cli`)**, and **Web (`<three-live>` / `<xr-live>`)**.
- **Allowed Three.js Primitives**:
  - Geometries: `BoxGeometry`, `SphereGeometry`, `CylinderGeometry`, `ConeGeometry`, `PlaneGeometry`, `TorusGeometry`, `TorusKnotGeometry`, `CapsuleGeometry`, `CircleGeometry`, `RingGeometry`, `IcosahedronGeometry`, `OctahedronGeometry`, `TetrahedronGeometry`, `DodecahedronGeometry`, `LatheGeometry`, `TubeGeometry`, `ExtrudeGeometry`, `ShapeGeometry`, `TextGeometry`, `BufferGeometry`.
  - CAD, Curves, CSG & Domain Kits: `THREE.Shape`, `THREE.Path` (`add`, `splineThru`), `LineCurve`, `QuadraticBezierCurve`, `CubicBezierCurve`, `SplineCurve`, `EllipseCurve`, `ArcCurve`, `CurvePath`, `CatmullRomCurve3`, `THREE.CSG.union(a, b)`, `THREE.CSG.subtract(a, b)`, `THREE.CSG.intersect(a, b)`, plus 7 parametric domain kits: `THREE.Mechanical` (`SpurGearGeometry`, `BevelGearGeometry`, `InternalRingGearGeometry`, `RackGeometry`, `PulleyGeometry`, `BoltGeometry`, `NutGeometry`, `WasherGeometry`, `ShaftGeometry`, `ShaftCouplerGeometry`, `BearingGeometry`, `PillowBlockGeometry`, `HelicalSpringGeometry`, `FlangePlateGeometry`, `ProfileExtrusionGeometry`, `metricFastener("M8x25")`, `gearMeshDistance(g1, g2)`), `THREE.Architecture` (`WallGeometry`, `WallNetworkGeometry`, `buildWallNetwork`, `SlabGeometry`, `createCeilingGroup` (coves & stepped/beveled `tray` ceilings), `StaircaseGeometry`, `RoofGeometry`, `DoorGeometry`, `createDoorGroup`, `resolveDoorOrientation`, `checkPocketCavity`, `WindowGeometry`, `createWindowGroup`, `createElevatorGroup`, `RailingGeometry`, `WallHandrailGeometry`, `createWallHandrailGroup`, `createRecessedCove`, `createRecessedLinearChannel`, `ColumnGeometry`, `ArchwayGeometry`, `codeStairSpec`), `THREE.Industrial` (`PipeRunGeometry`, `PipeFittingGeometry`, `ValveGeometry`, `CentrifugalPumpGeometry`, `PalletRackGeometry`, `ConveyorGeometry`, `IndustrialLadderGeometry`, `CatwalkPlatformGeometry`, `SafetyBarrierGeometry`, `StorageTankGeometry`, `nominalPipeSpec`), `THREE.Science` (`MoleculeGeometry`, `RibbonGeometry`, `CrystalLatticeGeometry`, `AtomicOrbitalGeometry`, `OpticalElementGeometry`, `SurfacePlotGeometry`, `ParametricSurfaceGeometry`, `VectorFieldGeometry`, `IsoSurfaceGeometry`, `StreamlineGeometry`, `Axes3DGeometry`, `DoubleHelixGeometry`, `DashedLineGeometry`, `AngleArcGeometry`, `sampleColormap`, `colormapTexture`, `applyVertexColormap`, `ribbonColorMap`, `elementSpec`), `THREE.Interior` (`CabinetGeometry`, `createCabinetGroup`, `CabinetRunGeometry`, `VanityGeometry`, `ShowerEnclosureGeometry`, `TubGeometry`, `ToiletGeometry`, `SinkGeometry`, `FaucetGeometry`, `FinishZoneGeometry`, `standardClearances`), `THREE.Landscape` (`TreeGeometry`, `createTree`, `PlantGeometry`, `createPlantPatch`, `TerrainGeometry`, `RetainingWallGeometry`, `PathGeometry`, `FenceGeometry`), and `THREE.Furniture` (`SofaGeometry`, `LoungeChairGeometry`, `BedGeometry`, `NightstandGeometry`, `TableGeometry`, `ChairGeometry`, `DeskGeometry`, `StoolGeometry`, `CredenzaGeometry`, `RugGeometry`, `LampGeometry`, `PlanterGeometry`, `createDiningSet`, `createPlanter`, `createLampGroup`, `createCredenzaGroup`, `createNightstandGroup`, `materials`, `createMaterial`, `FINISH_PRESETS`).
  - Materials: `MeshStandardMaterial`, `MeshPhysicalMaterial` (`map`, `normalMap`, `normalScale`, `roughnessMap`, `metalnessMap`, `emissiveMap`, `aoMap`, `aoMapIntensity`, `bumpMap`, `bumpScale`, `clearcoat`, `transmission`, `ior`, `thickness`, `sheen`, `iridescence`, `anisotropy`), `MeshStandardNodeMaterial` / `MeshPhysicalNodeMaterial` with loop-free `THREE.TSL` (`colorNode`, `opacityNode`, `emissiveNode`, `roughnessNode`, `metalnessNode`, `normalScaleNode`, `bumpNode`, `positionNode`, `TSL.uv`, `TSL.time`, `TSL.positionLocal`, `TSL.positionWorld`, `TSL.normalLocal`, `TSL.normalWorld`, `TSL.viewDirection`, `TSL.fresnel`, `TSL.simplexNoise2D`, `TSL.simplexNoise3D`, `TSL.voronoi2D`, `TSL.checker`, `TSL.triplanar`, `TSL.hueShift`, `TSL.bumpFromHeight`, `TSL.remap`, `TSL.uniform(val, name)`; max 128 nodes, max 16 uniforms, no `TSL.Loop`), `MeshBasicMaterial`, `MeshLambertMaterial`, `MeshPhongMaterial`, `SpriteMaterial`.
  - Scene, Helpers & Instancing: `Group`, `Object3D`, `Mesh`, `InstancedMesh`, `Sprite`, `GridHelper`, `AxesHelper`, `ArrowHelper`, `BoxHelper`, `Box3Helper`, `LOD`, `Box3`, `Sphere`, `ImprovedNoise`, `SimplexNoise`, `MathUtils.seededRandom`, `DirectionalLight`, `PointLight`, `SpotLight`, `AmbientLight`, `HemisphereLight`, `DataTexture`, `CanvasTexture` (`document.createElement("canvas").getContext("2d")`), and seamless PBR presets `ProceduralTexture.wood|marble|brick|concrete|brushedMetal|rust|leather|fabric|carbonFiber|checkerboard|grid|clapboard|shiplap|stucco|shingle|subwayTile|stackedTile|herringbone|hexTile|terrazzo|bark|asphalt|soil|turf({ color, color2, scale, seed, roughness, normalStrength, aoStrength, size, repeat })` (spread into `MeshStandardMaterial`, with packed `orm.R` cavity AO → `aoMap` on 17 relief/outdoor presets, or declaratively `mesh.userData.xr = { material: "wood" }`).
- **Spatial Traits (`mesh.userData.xr`)**:
  - Manipulation & Follow: `grab` (`"1-hand"` | `"2-hand"`), `scale` (`{ min, max }`), `billboard` (`"cylindrical"` | `"spherical"` | `"capsule"`), `follow` (`"head"` | `"hand-left"` | `"hand-right"` or `{ mode, distance, stiffness }`), `orbit` (`{ target, radius, speed, height }`), `handles` (`true`).
  - CAD & World: `dimensions` (`{ unit: "mm"|"cm"|"m"|"in" }`), `explode` (`{ layer, direction }`), `snapTo` (`{ grid, angleDeg, socketTag }`), `gaze` (`{ action: "select"|"ask", dwellMs }`), `anchor` (`{ target: "floor"|"wall"|"ceiling"|"table"|"horizontal"|"vertical", persist: true }`).
  - 60 Hz Simulation (`xr-live-sim`): `rigidBody` (`{ type: "dynamic"|"static"|"kinematic", collider: "box"|"sphere"|"cylinder", mass, restitution, friction }`), `joint` (`{ type: "hinge"|"slider"|"spring"|"ball", target: "<nodeName>"|"world", anchor, axis, limits, stiffness, damping, motorSpeed }`), `character`, `agent` (`{ mode: "patrol"|"chase"|"flee"|"wander"|"follow", target, speed, waypoints }`), `integrity`, `zone`, `spawner`, `objective`, `audioEmitter`, `audioCues`.
- **Approved External GLB Assets (`node.userData.asset`)**:
  - Never use `GLTFLoader`/`fetch` (blocked in sandbox). Instead, when an operator asset catalog is enabled (`--asset-dir` / `THREE_LIVE_ASSET_DIR`), call `three_live_list_assets` to discover approved IDs, sizes (meters), material names, and `KHR_materials_variants`, then attach `proxy.userData.asset = { id, fit: "contain"|"cover"|"stretch"|"none", anchor: "bottom"|"center"|"origin", variant, materialOverrides }` to a sized proxy mesh or Group. Repeated IDs are deduplicated automatically across `three_live_validate`, `three_live_render`, and `three_live_convert`.
- **Verification Loop**:
  1. Call `three_live_validate` to check for compiler errors (`TL1xx`), schema warnings (`TL2xx`), spatial/frustum/grounding diagnostics (`TL301`–`TL308`), and loop-free TSL node-graph diagnostics (`TL501`–`TL504`).
  2. Call `three_live_render` (`view: "quad"`, `grid: true`, `annotations: true`) to inspect the 4-up orthographic/camera contact sheet (`CAMERA`, `FRONT +Z`, `TOP +Y FRUSTUM`, `ISO 45°`).
  3. Call `three_live_sim` to verify interactive `KHR_interactivity` and 60 Hz physics trajectories.
  3b. Games and interactive scenes: call `three_live_gym_reset`, then `three_live_gym_step` in a loop (`actions` such as `{ "type": "moveCharacter", "direction": [1, 0, 0] }`, `ticks`) to play the scene closed-loop and read back positions, `events`, `reward`, and `done`, so you can check the level is winnable and tune it.
  4. Building from a photo, mockup, sketch, or blueprint? Call `three_live_render` with `reference` (PNG/JPEG path or data URI) and a matching `view` to get a REFERENCE | RENDER | OVERLAY | SILHOUETTE DIFF sheet plus `silhouetteIou`, `aspectError`, and `guidance` (or use the `build_from_reference` prompt).
"#;

/// Wire framing detected from the incoming MCP stream.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum WireFraming {
    /// Standard MCP newline-delimited JSON (`\n`).
    NewlineDelimited,
    /// Content-Length HTTP-style header framing (`Content-Length: <N>\r\n\r\n<payload>`).
    ContentLength,
}

/// Runs the MCP server over process `stdin` and `stdout`.
pub fn run_mcp_stdio_server() -> Result<(), String> {
    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut reader = BufReader::new(stdin.lock());
    let mut writer = stdout.lock();
    run_mcp_io(&mut reader, &mut writer)
}

/// Runs the MCP request loop over any buffered reader and writer (used by both stdio and tests).
pub fn run_mcp_io<R: BufRead, W: Write>(reader: &mut R, writer: &mut W) -> Result<(), String> {
    while let Some((framing, raw_json)) = read_next_mcp_message(reader)? {
        let trimmed = raw_json.trim();
        if trimmed.is_empty() {
            continue;
        }
        let parsed: Value = match serde_json::from_str(trimmed) {
            Ok(v) => v,
            Err(err) => {
                let err_resp = jsonrpc_error_response(
                    Value::Null,
                    -32700,
                    format!("Parse error: {}", err),
                    None,
                );
                write_mcp_message(writer, framing, &err_resp)?;
                continue;
            }
        };

        if let Some(arr) = parsed.as_array() {
            let mut batch_responses = Vec::new();
            for item in arr {
                if let Some(resp) = handle_mcp_request(item) {
                    batch_responses.push(resp);
                }
            }
            if !batch_responses.is_empty() {
                write_mcp_message(writer, framing, &Value::Array(batch_responses))?;
            }
        } else if let Some(resp) = handle_mcp_request(&parsed) {
            write_mcp_message(writer, framing, &resp)?;
        }
    }
    Ok(())
}

fn read_next_mcp_message<R: BufRead>(
    reader: &mut R,
) -> Result<Option<(WireFraming, String)>, String> {
    let mut line = String::new();
    loop {
        line.clear();
        let bytes_read =
            reader.read_line(&mut line).map_err(|e| format!("Failed reading stdin: {}", e))?;
        if bytes_read == 0 {
            return Ok(None);
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if trimmed.to_ascii_lowercase().starts_with("content-length:") {
            let mut content_length: Option<usize> = parse_content_length_header(trimmed);
            // Consume remaining headers until blank line.
            loop {
                let mut hdr = String::new();
                let n = reader
                    .read_line(&mut hdr)
                    .map_err(|e| format!("Failed reading MCP header line: {}", e))?;
                if n == 0 {
                    return Ok(None);
                }
                let h_trim = hdr.trim();
                if h_trim.is_empty() {
                    break;
                }
                if content_length.is_none() {
                    content_length = parse_content_length_header(h_trim);
                }
            }
            let len =
                content_length.ok_or_else(|| "Missing valid Content-Length header".to_string())?;
            if len > 32 * 1024 * 1024 {
                return Err(format!(
                    "MCP message Content-Length ({} bytes) exceeds 32 MB ceiling",
                    len
                ));
            }
            let mut buf = vec![0u8; len];
            reader
                .read_exact(&mut buf)
                .map_err(|e| format!("Failed reading MCP message body of {} bytes: {}", len, e))?;
            let body = String::from_utf8(buf)
                .map_err(|e| format!("MCP message body is not valid UTF-8: {}", e))?;
            return Ok(Some((WireFraming::ContentLength, body)));
        }
        return Ok(Some((WireFraming::NewlineDelimited, trimmed.to_string())));
    }
}

fn parse_content_length_header(line: &str) -> Option<usize> {
    let (name, val) = line.split_once(':')?;
    if name.trim().eq_ignore_ascii_case("content-length") {
        val.trim().parse::<usize>().ok()
    } else {
        None
    }
}

fn write_mcp_message<W: Write>(
    writer: &mut W,
    framing: WireFraming,
    msg: &Value,
) -> Result<(), String> {
    let serialized = serde_json::to_string(msg)
        .map_err(|e| format!("Failed serializing MCP response: {}", e))?;
    match framing {
        WireFraming::NewlineDelimited => {
            writer
                .write_all(serialized.as_bytes())
                .and_then(|_| writer.write_all(b"\n"))
                .and_then(|_| writer.flush())
                .map_err(|e| format!("Failed writing MCP newline response: {}", e))?;
        }
        WireFraming::ContentLength => {
            let header = format!("Content-Length: {}\r\n\r\n", serialized.len());
            writer
                .write_all(header.as_bytes())
                .and_then(|_| writer.write_all(serialized.as_bytes()))
                .and_then(|_| writer.flush())
                .map_err(|e| format!("Failed writing MCP Content-Length response: {}", e))?;
        }
    }
    Ok(())
}

fn jsonrpc_success_response(id: Value, result: Value) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": result,
    })
}

fn jsonrpc_error_response(id: Value, code: i64, message: String, data: Option<Value>) -> Value {
    let mut err_obj = Map::new();
    err_obj.insert("code".to_string(), json!(code));
    err_obj.insert("message".to_string(), json!(message));
    if let Some(d) = data {
        err_obj.insert("data".to_string(), d);
    }
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": Value::Object(err_obj),
    })
}

/// Processes a single JSON-RPC 2.0 request or notification and returns `Some(response)` for
/// requests or `None` for notifications.
pub fn handle_mcp_request(req: &Value) -> Option<Value> {
    let Some(obj) = req.as_object() else {
        return Some(jsonrpc_error_response(
            Value::Null,
            -32600,
            "Invalid Request: expected JSON object".to_string(),
            None,
        ));
    };

    let id_opt = obj.get("id").cloned();
    let Some(method) = obj.get("method").and_then(Value::as_str) else {
        // If there is an id, report invalid request; otherwise ignore malformed notification.
        return id_opt.map(|id| {
            jsonrpc_error_response(
                id,
                -32600,
                "Invalid Request: missing string 'method'".to_string(),
                None,
            )
        });
    };

    // Notifications do not have an `id` field and must not produce a response.
    let Some(id) = id_opt else {
        return None;
    };

    let params = obj.get("params").cloned().unwrap_or_else(|| json!({}));

    match method {
        "initialize" => {
            let requested_version = params
                .get("protocolVersion")
                .and_then(Value::as_str)
                .unwrap_or(DEFAULT_MCP_PROTOCOL_VERSION);
            let negotiated_version = if SUPPORTED_PROTOCOL_VERSIONS.contains(&requested_version) {
                requested_version
            } else {
                DEFAULT_MCP_PROTOCOL_VERSION
            };
            let base_instructions = "Three-Live 3D, CAD & Spatial XR compiler, headless 4-up contact sheet renderer, spatial linter (TL100-TL402), and 60 Hz simulation engine. Use three_live_validate and three_live_render to verify Three.js scenes visually and spatially (pass `reference` to three_live_render to compare against a photo, sketch, or blueprint), three_live_convert to export .glb or Apple .usdz, three_live_sim to step KHR_interactivity and 60 Hz physics, three_live_gym_reset / three_live_gym_step to play a scene closed-loop (act, observe positions, events, and rewards, then react), and three_live_link to give the user a playground link (or QR code) that opens the scene on any phone or desktop browser.";
            let active = crate::constants::active_limits();
            let engine_kind = crate::constants::active_engine_kind();
            let mut instructions = base_instructions.to_string();
            if engine_kind == crate::constants::JsEngineKind::Node {
                instructions.push_str(" Active JS engine: node (local V8 worker).");
            }
            if !active.is_within_strict() {
                instructions.push_str(&format!(
                    " Operator-configured compiler limits profile: {} (max {} vertices, {} indices, {} meshes, {} textures, {} px texture dim, {} MB heap, {} ms exec); scenes exceeding strict mobile defaults emit TL108 warnings.",
                    active.profile_name(),
                    active.max_vertices,
                    active.max_indices,
                    active.max_meshes,
                    active.max_textures,
                    active.max_texture_dimension,
                    active.max_heap_bytes / (1024 * 1024),
                    active.execution_ceiling_ms,
                ));
            }
            if crate::constants::active_asset_dir().is_some() {
                instructions.push_str(
                    " Operator-configured GLB asset catalog is enabled. Call `three_live_list_assets` to discover approved asset IDs, metric dimensions, material names, and KHR_materials_variants, then attach `node.userData.asset = { id, fit: 'contain', anchor: 'bottom', variant, materialOverrides }` to proxy meshes; `three_live_validate`, `three_live_render`, and `three_live_convert` resolve them automatically.",
                );
            }
            Some(jsonrpc_success_response(
                id,
                json!({
                    "protocolVersion": negotiated_version,
                    "capabilities": {
                        "tools": {
                            "listChanged": false
                        },
                        "resources": {
                            "subscribe": false,
                            "listChanged": false
                        },
                        "prompts": {
                            "listChanged": false
                        }
                    },
                    "serverInfo": {
                        "name": "three-live-mcp",
                        "version": env!("CARGO_PKG_VERSION"),
                    },
                    "instructions": instructions
                }),
            ))
        }
        "ping" => Some(jsonrpc_success_response(id, json!({}))),
        "tools/list" => Some(jsonrpc_success_response(
            id,
            json!({
                "tools": mcp_tool_definitions()
            }),
        )),
        "tools/call" => Some(handle_tools_call(id, &params)),
        "resources/list" => Some(jsonrpc_success_response(
            id,
            json!({
                "resources": [
                    {
                        "uri": AUTHORING_GUIDE_RESOURCE_URI,
                        "name": "Three-Live & XR-Live Authoring Guide",
                        "description": "Concise Three.js primitives allowlist, userData.xr spatial traits, CAD/CSG helpers, and visual verification workflow.",
                        "mimeType": "text/markdown"
                    }
                ]
            }),
        )),
        "resources/templates/list" => Some(jsonrpc_success_response(
            id,
            json!({
                "resourceTemplates": []
            }),
        )),
        "resources/read" => {
            let uri = params.get("uri").and_then(Value::as_str).unwrap_or("");
            if uri == AUTHORING_GUIDE_RESOURCE_URI {
                Some(jsonrpc_success_response(
                    id,
                    json!({
                        "contents": [
                            {
                                "uri": AUTHORING_GUIDE_RESOURCE_URI,
                                "mimeType": "text/markdown",
                                "text": AUTHORING_GUIDE_MARKDOWN
                            }
                        ]
                    }),
                ))
            } else {
                Some(jsonrpc_error_response(
                    id,
                    -32602,
                    format!("Unknown resource URI: {}", uri),
                    None,
                ))
            }
        }
        "prompts/list" => Some(jsonrpc_success_response(
            id,
            json!({
                "prompts": [
                    {
                        "name": "author_three_live_scene",
                        "description": "Author and visually verify a cross-platform Three.js 3D, CAD, or Spatial XR scene for Android (Filament/SceneCore), iOS/visionOS (RealityKit), and Web.",
                        "arguments": [
                            {
                                "name": "description",
                                "description": "What 3D model, CAD part, or spatial XR scene to build.",
                                "required": true
                            },
                            {
                                "name": "target",
                                "description": "Primary target platform (android, ios, web, or xr).",
                                "required": false
                            }
                        ]
                    },
                    {
                        "name": "build_from_reference",
                        "description": "Build an editable, named Three.js scene that matches a reference photo, product shot, mockup, sketch, or blueprint, verifying proportions with three_live_render's reference comparison.",
                        "arguments": [
                            {
                                "name": "reference",
                                "description": "Local PNG/JPEG path (or data:image/... URI) of the reference image.",
                                "required": true
                            },
                            {
                                "name": "description",
                                "description": "Optional notes: what the subject is, known real-world dimensions, which parts must be separate or interactive.",
                                "required": false
                            },
                            {
                                "name": "view",
                                "description": "How the reference was captured: camera (perspective photo, default), front, back, right, left, or top (orthographic blueprint / elevation).",
                                "required": false
                            }
                        ]
                    }
                ]
            }),
        )),
        "prompts/get" => {
            let name = params.get("name").and_then(Value::as_str).unwrap_or("");
            if name == "author_three_live_scene" {
                let args = params.get("arguments").cloned().unwrap_or_else(|| json!({}));
                let desc = args
                    .get("description")
                    .and_then(Value::as_str)
                    .unwrap_or("an interactive 3D scene");
                let target =
                    args.get("target").and_then(Value::as_str).unwrap_or("android, ios, and web");
                let prompt_text = format!(
                    "Create a Three-Live scene for `{}` targeting `{}`.\n\n\
                     Follow this verification workflow:\n\
                     1. Write standard Three.js code adding named meshes to the pre-defined `scene` global.\n\
                     2. Run `three_live_validate` on your code and resolve any `TL1xx`–`TL3xx` diagnostics (such as off-screen meshes, AABB collisions, or missing lighting).\n\
                     3. Run `three_live_render` with `view: \"quad\"`, `grid: true`, and `annotations: true` to inspect the 4-up orthographic/camera contact sheet.\n\
                     4. If interactive traits or physics are used, run `three_live_sim` to verify the 60 Hz trajectory.\n\n\
                     Reference Rules:\n{}",
                    desc, target, AUTHORING_GUIDE_MARKDOWN
                );
                Some(jsonrpc_success_response(
                    id,
                    json!({
                        "description": "Three-Live scene authoring & visual verification prompt",
                        "messages": [
                            {
                                "role": "user",
                                "content": {
                                    "type": "text",
                                    "text": prompt_text
                                }
                            }
                        ]
                    }),
                ))
            } else if name == "build_from_reference" {
                let args = params.get("arguments").cloned().unwrap_or_else(|| json!({}));
                let reference = args.get("reference").and_then(Value::as_str).unwrap_or("");
                if reference.trim().is_empty() {
                    return Some(jsonrpc_error_response(
                        id,
                        -32602,
                        "Missing required prompt argument: reference".to_string(),
                        None,
                    ));
                }
                let notes = args.get("description").and_then(Value::as_str).unwrap_or("");
                let view = match args.get("view").and_then(Value::as_str).unwrap_or("camera") {
                    v @ ("front" | "back" | "right" | "left" | "top" | "camera") => v,
                    _ => "camera",
                };
                let reference_arg = if reference.len() > 512 {
                    "<the reference image data URI>".to_string()
                } else {
                    format!("{:?}", reference)
                };
                let prompt_text = format!(
                    "Build a Three-Live scene that matches the reference image `{}`.{}\n\n\
                     Workflow:\n\
                     1. Study the reference: list the distinct parts, their shapes, colors/materials, and \
                     relative proportions. Use any known real-world dimension to set scale in meters \
                     (otherwise estimate from typical sizes), with the subject resting on y = 0.\n\
                     2. Write standard Three.js code that adds one named mesh or group per part to the \
                     pre-defined `scene` global (e.g. `Lamp_Base`, `Lamp_Arm`), so every part stays editable.\n\
                     3. Run `three_live_validate` and fix any `TL1xx`-`TL3xx` diagnostics.\n\
                     4. Run `three_live_render` with `reference: {}` and `view: \"{}\"`. For perspective \
                     photos, also tune `cameraPosition`, `cameraTarget`, and `cameraFov` until the RENDER \
                     panel's perspective matches the photo; for orthographic blueprints use `front`, \
                     `right`, or `top`. On plain backgrounds the OVERLAY panel is auto-aligned for \
                     position and scale, so remaining mismatches are true proportion differences.\n\
                     5. Iterate on proportions using the returned `reference` metrics: shrink geometry \
                     where the DIFF panel is orange (render-only), extend it where it is cyan \
                     (reference-only), and follow `guidance`. When `silhouetteReliable` is true, aim for \
                     `silhouetteIou` >= 0.85 and |`aspectError`| < 0.05; otherwise judge by the OVERLAY panel.\n\
                     6. Match colors and materials, then run `three_live_render` with `view: \"quad\"` \
                     to check the other sides, and offer `three_live_link` or `three_live_convert`.\n\n\
                     Reference Rules:\n{}",
                    reference_arg,
                    if notes.is_empty() { String::new() } else { format!(" Notes: {}", notes) },
                    reference_arg,
                    view,
                    AUTHORING_GUIDE_MARKDOWN
                );
                Some(jsonrpc_success_response(
                    id,
                    json!({
                        "description": "Build an editable Three.js scene from a reference image",
                        "messages": [
                            {
                                "role": "user",
                                "content": {
                                    "type": "text",
                                    "text": prompt_text
                                }
                            }
                        ]
                    }),
                ))
            } else {
                Some(jsonrpc_error_response(
                    id,
                    -32602,
                    format!("Unknown prompt name: {}", name),
                    None,
                ))
            }
        }
        _ => {
            Some(jsonrpc_error_response(id, -32601, format!("Method not found: {}", method), None))
        }
    }
}

fn mcp_tool_definitions() -> Value {
    let mut defs = mcp_tool_definitions_base();
    if let Some(list) = defs.as_array_mut() {
        for t in list.iter_mut() {
            if TEXTURE_PACK_PROPS.contains(&t["name"].as_str().unwrap_or("")) {
                if let (Some(props), Some(extra)) = (
                    t["inputSchema"]["properties"].as_object_mut(),
                    texture_pack_schema().as_object(),
                ) {
                    for (k, v) in extra {
                        props.insert(k.clone(), v.clone());
                    }
                }
            }
        }
    }
    defs
}

fn mcp_tool_definitions_base() -> Value {
    let section_box_schema = json!({
        "type": "object",
        "description": "Optional 6-plane world-space clip box `{ min: [x, y, z], max: [x, y, z] }` in meters (retains geometry with `min[i] <= pos[i] <= max[i]`; intersects with any `clip*`/`clipMin*` planes).",
        "properties": {
            "min": {
                "type": "array",
                "items": {"type": "number"},
                "minItems": 3,
                "maxItems": 3
            },
            "max": {
                "type": "array",
                "items": {"type": "number"},
                "minItems": 3,
                "maxItems": 3
            }
        },
        "required": ["min", "max"],
        "additionalProperties": false
    });
    let validate_tool = json!({
            "name": "three_live_validate",
            "description": "Validate a Three.js script (.js), HTML document (<three-live>/<xr-live>), or .glb binary and run the 3D spatial, camera frustum, grounding, AABB collision, lighting, and 3D/XR accessibility linter (TL100-TL606).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "code": {
                        "type": "string",
                        "description": "Inline Three.js scene script (using pre-defined `THREE` and `scene` globals) or HTML document. Provide `code`, `glbBase64`, or `inputPath`."
                    },
                    "glbBase64": {
                        "type": "string",
                        "description": "Optional base64-encoded binary glTF 2.0 (.glb) payload (supports optional `data:model/gltf-binary;base64,` prefix; decoded size capped by active compiler limits)."
                    },
                    "inputPath": {
                        "type": "string",
                        "description": "Path to a .js, .html, or .glb file on disk when `code` and `glbBase64` are not provided."
                    },
                    "cameraPosition": {
                        "type": "array",
                        "items": { "type": "number" },
                        "minItems": 3,
                        "maxItems": 3,
                        "description": "Optional camera eye position override [x, y, z] in meters for frustum and visibility checks."
                    },
                    "cameraTarget": {
                        "type": "array",
                        "items": { "type": "number" },
                        "minItems": 3,
                        "maxItems": 3,
                        "description": "Optional camera look-at target override [x, y, z] in meters."
                    },
                    "cameraFov": {
                        "type": "number",
                        "description": "Optional vertical field of view in degrees (default 45)."
                    }
                }
            },
            "annotations": {
                "title": "Validate Three.js Scene & Spatial Layout",
                "readOnlyHint": true,
                "idempotentHint": true,
                "openWorldHint": false
            }
    });
    let render_tool = json!({
            "name": "three_live_render",
            "description": "Render a Three.js script, HTML document, or .glb headlessly (zero GPU required) into a 4-up orthographic/camera contact sheet PNG (CAMERA, FRONT +Z, TOP +Y FRUSTUM, ISO 45 deg), single viewport PNG, or temporal filmstrip / 360-degree turntable GIF. Returns the base64 image directly to vision-capable agents along with spatial diagnostics. Pass `reference` (a photo, product shot, mockup, sketch, or blueprint as a PNG/JPEG path or data URI) to get a REFERENCE | RENDER | OVERLAY | SILHOUETTE DIFF comparison sheet rendered at the reference's aspect ratio, plus silhouette IoU, aspect-ratio error, and guidance for matching its proportions.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "code": {
                        "type": "string",
                        "description": "Inline Three.js scene script or HTML document. Provide either `code` or `inputPath`."
                    },
                    "inputPath": {
                        "type": "string",
                        "description": "Path to a .js, .html, or .glb file on disk when `code` is not provided."
                    },
                    "view": {
                        "type": "string",
                        "enum": ["quad", "camera", "front", "back", "top", "right", "left", "iso"],
                        "default": "quad",
                        "description": "Viewport mode: `quad` (default 4-up contact sheet) or single view (`camera`, `front`, `back`, `top`, `right`, `left`, `iso`). With `reference`, defaults to `camera` (use `front` / `back` / `right` / `left` / `top` for orthographic blueprints)."
                    },
                    "reference": {
                        "type": "string",
                        "description": "Optional reference image to match: a local PNG/JPEG file path or a `data:image/png;base64,...` / `data:image/jpeg;base64,...` URI (remote URLs are not fetched). Renders a single still view at the reference's aspect ratio and returns a comparison sheet plus `reference` metrics (`silhouetteIou`, `aspectError`, `guidance`). `height` sets the panel height (default 512, reduced as needed to keep the sheet at most 2560 px wide); `grid` and `annotations` default to false. Cannot be combined with `turntable`, `frames` > 1, or `triggerSelect`."
                    },
                    "grid": {
                        "type": "boolean",
                        "default": true,
                        "description": "Draw 1.0m / 0.25m reference ground grid and X/Y/Z origin axes."
                    },
                    "annotations": {
                        "type": "boolean",
                        "default": true,
                        "description": "Draw 3D AABB wireframes and 2D node name callouts."
                    },
                    "width": {
                        "type": "integer",
                        "minimum": 64,
                        "maximum": 2048,
                        "description": "Output image width in pixels (defaults to 1024 for `quad`, 512 for single view)."
                    },
                    "height": {
                        "type": "integer",
                        "minimum": 64,
                        "maximum": 2048,
                        "description": "Output image height in pixels (defaults to 1024 for `quad`, 512 for single view)."
                    },
                    "turntable": {
                        "type": "boolean",
                        "default": false,
                        "description": "Render a 360-degree turntable orbit across multiple frames."
                    },
                    "frames": {
                        "type": "integer",
                        "minimum": 1,
                        "maximum": 60,
                        "description": "Number of frames for temporal filmstrip or turntable capture."
                    },
                    "duration": {
                        "type": "number",
                        "default": 2.0,
                        "description": "Duration in seconds for multi-frame temporal capture."
                    },
                    "triggerSelect": {
                        "type": "string",
                        "description": "Optional interactive node name to trigger `onSelect` at t = 0."
                    },
                    "outputPath": {
                        "type": "string",
                        "description": "Optional file path (.png or .gif) to also save the rendered image on disk."
                    },
                    "clipX": {
                        "type": "number",
                        "description": "Optional world-space max X section plane in meters (clips geometry with X > clipX)."
                    },
                    "clipMinX": {
                        "type": "number",
                        "description": "Optional world-space min X section plane in meters (clips geometry with X < clipMinX)."
                    },
                    "clipY": {
                        "type": "number",
                        "description": "Optional world-space max Y section plane in meters (e.g. `view: \"top\", clipY: 1.2` for a floor-plan cut)."
                    },
                    "clipMinY": {
                        "type": "number",
                        "description": "Optional world-space min Y section plane in meters (clips geometry with Y < clipMinY)."
                    },
                    "clipZ": {
                        "type": "number",
                        "description": "Optional world-space max Z section plane in meters (clips geometry with Z > clipZ)."
                    },
                    "clipMinZ": {
                        "type": "number",
                        "description": "Optional world-space min Z section plane in meters (clips geometry with Z < clipMinZ)."
                    },
                    "sectionBox": section_box_schema,
                    "layers": {
                        "description": "Optional named groups/layers to render (array of strings or comma-separated string, e.g. `[\"Floor 1\", \"Kitchen\"]`).",
                        "oneOf": [
                            {"type": "string"},
                            {"type": "array", "items": {"type": "string"}}
                        ]
                    },
                    "joints": {
                        "description": "Optional articulated robot joint pose overrides for binary .glb inputs carrying `extras.threeLive.robotics` v1 metadata: either an object (`{\"shoulder_pan\": 0.7, \"elbow_flex\": 0.9}`) or comma-separated string (`\"shoulder_pan=0.7,elbow_flex=0.9\"`, radians for revolute/continuous, meters for prismatic). Cannot be combined with `recording` or `time`.",
                        "oneOf": [
                            {"type": "string"},
                            {"type": "object", "additionalProperties": {"type": "number"}}
                        ]
                    },
                    "recording": {
                        "type": "string",
                        "description": "Optional local file path to a `.tlrec` v1 robotics recording sidecar to replay on a binary robot `.glb` (omit to auto-detect an embedded GLB recording when present). Cannot be combined with `joints`."
                    },
                    "time": {
                        "type": "number",
                        "minimum": 0,
                        "description": "Optional timestamp in seconds at which to evaluate a robotics recording (`recording` or embedded GLB recording) for a single-frame (or `turntable`) render. Cannot be combined with `joints` or animated `frames` > 1 without `turntable`."
                    }
                }
            },
            "annotations": {
                "title": "Render Headless 3D Contact Sheet",
                "readOnlyHint": false,
                "idempotentHint": true,
                "openWorldHint": false
            }
    });
    json!([
        validate_tool,
        render_tool,
        {
            "name": "three_live_convert",
            "description": "Compile a Three.js script, HTML document, or .glb into a binary glTF 2.0 (.glb) or Apple 64-byte-aligned Universal Scene Description (.usdz) asset for Android (Filament / Jetpack XR SceneCore), iOS/visionOS (RealityKit / Quick Look), and Web.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "code": {
                        "type": "string",
                        "description": "Inline Three.js scene script or HTML document. Provide either `code` or `inputPath`."
                    },
                    "inputPath": {
                        "type": "string",
                        "description": "Path to an input .js, .html, or .glb file on disk."
                    },
                    "outputPath": {
                        "type": "string",
                        "description": "Optional destination path to write the compiled .glb or .usdz binary on disk."
                    },
                    "format": {
                        "type": "string",
                        "enum": ["glb", "usdz"],
                        "description": "Target container format (`glb` or `usdz`). Inferred from `outputPath` extension when omitted (defaults to `glb`)."
                    }
                }
            },
            "annotations": {
                "title": "Compile Three.js to GLB or USDZ",
                "readOnlyHint": false,
                "idempotentHint": true,
                "openWorldHint": false
            }
        },
        {
            "name": "three_live_sim",
            "description": "Simulate interactive KHR_interactivity behavior graphs, orbit/explode traits, and 60 Hz xr-live-sim rigid-body physics, mechanical joints (hinge, slider, spring, ball), character controllers, steering agents, hit zones, and objectives deterministically at 60 Hz.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "code": {
                        "type": "string",
                        "description": "Inline Three.js scene script or HTML document. Provide either `code` or `inputPath`."
                    },
                    "inputPath": {
                        "type": "string",
                        "description": "Path to a .js, .html, or .glb file on disk when `code` is not provided."
                    },
                    "duration": {
                        "type": "number",
                        "default": 2.0,
                        "description": "Simulation duration in seconds (default 2.0s, max 60.0s)."
                    },
                    "actions": {
                        "type": "array",
                        "description": "Optional timed interaction events (e.g. `[{\"at\": 0.2, \"type\": \"select\", \"target\": \"crystal\"}]`).",
                        "items": {
                            "type": "object",
                            "properties": {
                                "at": { "type": "number", "description": "Timestamp in seconds (>= 0)." },
                                "type": {
                                    "type": "string",
                                    "enum": ["select", "explode", "moveCharacter", "sendEvent", "damage", "heal"]
                                },
                                "target": { "type": "string", "description": "Target node name." },
                                "factor": { "type": "number", "description": "Explosion factor (0.0..1.0) for `explode`." },
                                "direction": {
                                    "type": "array",
                                    "items": { "type": "number" },
                                    "minItems": 3,
                                    "maxItems": 3
                                },
                                "duration": { "type": "number" },
                                "jump": { "type": "boolean" },
                                "eventId": { "type": "string" },
                                "amount": { "type": "number" }
                            },
                            "required": ["type"]
                        }
                    },
                    "snapshotFrames": {
                        "type": "array",
                        "items": { "type": "integer" },
                        "description": "Optional 60 Hz tick indices (e.g. [0, 30, 60, 120]) to render into a horizontal filmstrip."
                    },
                    "includeFilmstrip": {
                        "type": "boolean",
                        "default": false,
                        "description": "When true, renders a keyframe filmstrip PNG and includes it as an image content block."
                    },
                    "outputStripPath": {
                        "type": "string",
                        "description": "Optional file path (.png or .gif) to write the rendered keyframe strip on disk."
                    }
                }
            },
            "annotations": {
                "title": "Run 60 Hz Spatial & Physics Simulation",
                "readOnlyHint": false,
                "idempotentHint": true,
                "openWorldHint": false
            }
        },
        {
            "name": "three_live_link",
            "description": "Validate a Three.js scene script and return a web playground link that opens it on any desktop or phone browser (with View in AR on iPhone and Android). The scene rides in the URL fragment (raw DEFLATE + base64url), so nothing is uploaded. Optionally returns the link as a QR code (terminal text and SVG) for the user to scan with a phone. Fails, listing the errors, when the scene does not compile.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "code": {
                        "type": "string",
                        "description": "Inline Three.js scene script (using pre-defined `THREE` and `scene` globals). Provide either `code` or `inputPath`."
                    },
                    "inputPath": {
                        "type": "string",
                        "description": "Path to a .js scene script on disk when `code` is not provided."
                    },
                    "qr": {
                        "type": "boolean",
                        "default": false,
                        "description": "Also return the link as a QR code (`qrText` for terminals, `qrSvg`) when it is short enough to scan."
                    },
                    "base": {
                        "type": "string",
                        "description": "Playground page the link opens (default https://google.github.io/three-live/studio/)."
                    }
                }
            },
            "annotations": {
                "title": "Share Three.js Scene as a Playground Link",
                "readOnlyHint": true,
                "idempotentHint": true,
                "openWorldHint": false
            }
        },
        {
            "name": "three_live_gym_reset",
            "description": "Start a closed-loop agent gym episode: compile a scene with userData.xr traits (character controllers, objectives, hit zones, agents, joints, physics) and return a `sessionId` plus the t = 0 observation (body positions, health, score, scenario state). Then call three_live_gym_step repeatedly to act, observe, and react, like a reinforcement-learning environment. The simulation is deterministic at 60 Hz.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "code": {
                        "type": "string",
                        "description": "Inline Three.js scene script or HTML document. Provide either `code` or `inputPath`."
                    },
                    "inputPath": {
                        "type": "string",
                        "description": "Path to a .js, .html, or .glb file on disk when `code` is not provided."
                    },
                    "watch": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "Only report these node names in observations (default: all nodes, at most 64)."
                    },
                    "includeFrame": {
                        "type": "boolean",
                        "default": false,
                        "description": "Also return a rendered PNG of the observation."
                    },
                    "view": {
                        "type": "string",
                        "enum": ["camera", "front", "back", "top", "right", "left", "iso"],
                        "default": "camera",
                        "description": "Viewport for `includeFrame`."
                    },
                    "width": { "type": "integer", "minimum": 64, "maximum": 1024, "description": "Frame width (default 384)." },
                    "height": { "type": "integer", "minimum": 64, "maximum": 1024, "description": "Frame height (default 288)." }
                }
            },
            "annotations": {
                "title": "Start Agent Gym Episode",
                "readOnlyHint": true,
                "idempotentHint": false,
                "openWorldHint": false
            }
        },
        {
            "name": "three_live_gym_step",
            "description": "Advance a gym episode: apply actions now (or `at` seconds into the step), simulate `ticks` 60 Hz ticks, and return the new observation with `reward` (score gained this step), `events`, `audioCues`, and `newObjectives` fired during the step, and `done` when the scenario reaches victory or defeat or the episode hits its 120 s / 240-step limit. moveCharacter actions last the whole step unless `duration` is given.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "sessionId": { "type": "string", "description": "Id returned by three_live_gym_reset." },
                    "actions": {
                        "type": "array",
                        "description": "Actions to apply this step (e.g. `[{\"type\": \"moveCharacter\", \"direction\": [1, 0, 0], \"jump\": true}]`).",
                        "items": {
                            "type": "object",
                            "properties": {
                                "at": { "type": "number", "description": "Delay in seconds after the start of this step (default 0)." },
                                "type": {
                                    "type": "string",
                                    "enum": ["select", "explode", "moveCharacter", "sendEvent", "damage", "heal"]
                                },
                                "target": { "type": "string", "description": "Target node name." },
                                "factor": { "type": "number", "description": "Explosion factor (0.0..1.0) for `explode`." },
                                "direction": {
                                    "type": "array",
                                    "items": { "type": "number" },
                                    "minItems": 3,
                                    "maxItems": 3
                                },
                                "duration": { "type": "number", "description": "Seconds a moveCharacter lasts (default: rest of the step)." },
                                "jump": { "type": "boolean" },
                                "eventId": { "type": "string" },
                                "amount": { "type": "number" }
                            },
                            "required": ["type"]
                        }
                    },
                    "ticks": {
                        "type": "integer",
                        "minimum": 1,
                        "maximum": 600,
                        "default": 30,
                        "description": "60 Hz ticks to advance (default 30 = 0.5 s)."
                    },
                    "watch": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "Only report these node names (default: the reset's `watch`)."
                    },
                    "includeFrame": { "type": "boolean", "default": false, "description": "Also return a rendered PNG of the new state." },
                    "view": {
                        "type": "string",
                        "enum": ["camera", "front", "back", "top", "right", "left", "iso"],
                        "default": "camera"
                    },
                    "width": { "type": "integer", "minimum": 64, "maximum": 1024 },
                    "height": { "type": "integer", "minimum": 64, "maximum": 1024 }
                },
                "required": ["sessionId"]
            },
            "annotations": {
                "title": "Step Agent Gym Episode",
                "readOnlyHint": true,
                "idempotentHint": false,
                "openWorldHint": false
            }
        },
        {
            "name": "three_live_gym_close",
            "description": "End a gym episode and free its session (sessions are also evicted, oldest first, beyond 16).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "sessionId": { "type": "string", "description": "Id returned by three_live_gym_reset." }
                },
                "required": ["sessionId"]
            },
            "annotations": {
                "title": "Close Agent Gym Episode",
                "readOnlyHint": true,
                "idempotentHint": true,
                "openWorldHint": false
            }
        },
        {
            "name": "three_live_from_image",
            "description": "Reconstruct a Three.js scene script from a reference image (local PNG/JPEG/WebP file path, `data:image/...;base64` URI, or `https://` URL) using a multimodal Chat Completions endpoint, with automatic sandbox + spatial linter (`TL100-TL502`) repair, optional closed-loop 50/50 overlay + 4-up visual refinement (`visualTurns`: 0..5), and optional metric spatial priors (`AISpatialPriors`). Also returns a rendered `REFERENCE | RENDER | OVERLAY | SILHOUETTE DIFF` comparison sheet (or 4-up contact sheet) when `includeContactSheet` is true.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "image": {
                        "type": "string",
                        "description": "Local PNG/JPEG/WebP image file path, `data:image/(png|jpeg|webp);base64,...` URI, or `https://` URL."
                    },
                    "prompt": {
                        "type": "string",
                        "description": "Optional natural-language instructions (e.g. 'Focus on the desk and lamp, make the lamp grabbable')."
                    },
                    "priors": {
                        "type": "object",
                        "description": "Optional metric spatial priors (`AISpatialPriors`) in world meters (+Y up): `{ floorY?: number, camera?: { eye: [x,y,z], target: [x,y,z], fovDeg?: number }, planes?: [...], objects?: [...] }`."
                    },
                    "aiEndpoint": {
                        "type": "string",
                        "description": "Optional OpenAI-compatible Chat Completions URL (defaults to `THREE_LIVE_AI_ENDPOINT` or `https://api.openai.com/v1/chat/completions`)."
                    },
                    "aiModel": {
                        "type": "string",
                        "description": "Optional vision-capable model identifier (defaults to `THREE_LIVE_AI_MODEL` or `gpt-4o-mini`)."
                    },
                    "maxRepairs": {
                        "type": "integer",
                        "minimum": 0,
                        "maximum": 5,
                        "default": 1,
                        "description": "Maximum error/warning repair turns after the initial draft (default 1, max 5)."
                    },
                    "visualTurns": {
                        "type": "integer",
                        "minimum": 0,
                        "maximum": 5,
                        "default": 0,
                        "description": "Closed-loop rendered `REFERENCE | RENDER | OVERLAY 50/50` + 4-up visual critique passes after initial compilation (default 0, max 5)."
                    },
                    "includeQuadView": {
                        "type": "boolean",
                        "default": true,
                        "description": "When `visualTurns > 0`, also attach a 512x512 `CAMERA | FRONT | TOP | ISO` 4-up depth check on each visual turn (default true)."
                    },
                    "outputPath": {
                        "type": "string",
                        "description": "Optional file path (.js) to save the generated Three.js scene script on disk."
                    },
                    "includeContactSheet": {
                        "type": "boolean",
                        "default": true,
                        "description": "When true (default), renders a reference comparison sheet (or 4-up contact sheet) PNG and includes it as an image content block."
                    },
                    "includeComparisonImage": {
                        "type": "boolean",
                        "description": "Alias for `includeContactSheet`: attach the final `REFERENCE | RENDER | OVERLAY 50/50` PNG as an MCP image content block."
                    }
                },
                "required": ["image"]
            },
            "annotations": {
                "title": "Reconstruct Three.js Scene from Image",
                "readOnlyHint": false,
                "idempotentHint": false,
                "openWorldHint": true
            }
        },
        {
            "name": "three_live_bake_textures",
            "description": "Generate the AI textures a scene asks for (`mesh.userData.xr = { material: { preset, prompt, size: 256 | 512 | 1024, seed } }`) through an OpenAI-compatible Images endpoint and save them in a texture pack. Use it last, after geometry and presets look right: it needs a configured image endpoint and costs money per texture. Returns a preset-vs-AI comparison image and the bake report. Pass the pack to `three_live_render` / `three_live_convert` (`texturePack` / `texturePackPath`) and ship it with the scene (`<three-live texture-pack=...>`).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "code": {"type": "string", "description": "Inline Three.js scene script. Provide either `code` or `inputPath`."},
                    "inputPath": {"type": "string", "description": "Path to a .js scene script when `code` is not provided."},
                    "texturePack": {"type": "object", "description": "Optional existing pack to extend (entries it already has are reused)."},
                    "texturePackPath": {"type": "string", "description": "Optional path to an existing pack JSON file to extend."},
                    "outputPath": {"type": "string", "description": "Recommended: where to write the pack JSON. Without it the pack is returned inline."},
                    "only": {"type": "array", "items": {"type": "string"}, "description": "Optional node names; only their textures are generated."},
                    "force": {"type": "boolean", "default": false, "description": "Regenerate textures the pack already has (bump `seed` instead to keep the old one)."},
                    "aiImageEndpoint": {"type": "string", "description": "Optional Images endpoint URL (defaults to `THREE_LIVE_AI_IMAGE_ENDPOINT`)."},
                    "aiImageModel": {"type": "string", "description": "Optional image model (defaults to `THREE_LIVE_AI_IMAGE_MODEL`)."}
                }
            },
            "annotations": {
                "title": "Bake AI Textures into a Texture Pack",
                "readOnlyHint": false,
                "idempotentHint": false,
                "openWorldHint": true
            }
        },
        {
            "name": "three_live_list_assets",
            "description": "List approved GLB assets available in the operator-configured `--asset-dir` (or `THREE_LIVE_ASSET_DIR`) catalog, including metric dimensions (`size`, `boundsMin`, `boundsMax`), triangle/mesh/node counts, PBR material names (for `materialOverrides`), `KHR_materials_variants` names (for `variant`), and optional `catalog.json` metadata. Attach discovered assets to proxy meshes via `node.userData.asset = { id, fit, anchor, variant, materialOverrides }`; `three_live_validate`, `three_live_render`, and `three_live_convert` resolve them automatically. Read-only; returns `{ configured: false, assets: [] }` when no asset directory is enabled.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "query": {
                        "type": "string",
                        "description": "Optional case-insensitive substring filter matching asset id, title, category, notes, tags, materials, or variants."
                    },
                    "category": {
                        "type": "string",
                        "description": "Optional case-insensitive exact category filter (from catalog.json or top-level directory prefix)."
                    },
                    "limit": {
                        "type": "integer",
                        "minimum": 1,
                        "maximum": 256,
                        "default": 50,
                        "description": "Maximum number of assets to return (default 50, max 256)."
                    }
                },
                "additionalProperties": false
            },
            "annotations": {
                "title": "List Approved GLB Assets",
                "readOnlyHint": true,
                "idempotentHint": true,
                "openWorldHint": false
            }
        },
        {
            "name": "three_live_measure",
            "description": "Measure world-space node-to-node spatial relationships in a Three.js script (.js), HTML page (.html), or binary glTF (.glb, including KHR_mesh_quantization and EXT_meshopt_compression). Returns exact world AABBs, grounding (offset from y=0 and nearest support below with triangle refinement), signed per-axis AABB gaps, head/bottom/center-Y datum alignment, and exact BVH-accelerated 3D triangle-to-triangle minimum surface clearance. Modes: `from`+`to` (pair), `pairs` (batch up to 64 pairs), `from` with optional `nearest` (single node + top-K nearest named nodes), or omit both / `listNodes: true` (all geometry-bearing nodes).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "code": {
                        "type": "string",
                        "description": "Inline Three.js scene script or HTML document. Provide `code`, `glbBase64`, or `inputPath`."
                    },
                    "glbBase64": {
                        "type": "string",
                        "description": "Base64-encoded binary glTF 2.0 (.glb) payload (optional `data:model/gltf-binary;base64,` prefix; decoded size capped by active compiler limits)."
                    },
                    "inputPath": {
                        "type": "string",
                        "description": "Path to a .js, .html, or .glb file on disk when `code` and `glbBase64` are not provided."
                    },
                    "from": {
                        "type": "string",
                        "description": "Source node name (exact, case-insensitive, unique substring) or `#<index>`."
                    },
                    "to": {
                        "type": "string",
                        "description": "Target node name or `#<index>` for pairwise measurement (requires `from`)."
                    },
                    "pairs": {
                        "type": "array",
                        "maxItems": MAX_BATCH_PAIRS,
                        "items": {
                            "type": "object",
                            "properties": {
                                "from": { "type": "string" },
                                "to": { "type": "string" }
                            },
                            "required": ["from", "to"],
                            "additionalProperties": false
                        },
                        "description": "Batch of `{from, to}` node pairs to measure against a single scene index (max 64)."
                    },
                    "nearest": {
                        "type": "integer",
                        "minimum": 0,
                        "maximum": MAX_NEAREST_NEIGHBORS,
                        "default": 0,
                        "description": "When measuring a single `from` node, return the K nearest non-overlapping-hierarchy named nodes (max 64)."
                    },
                    "includeSubtree": {
                        "type": "boolean",
                        "default": true,
                        "description": "Aggregate geometry from descendant nodes (default true; false measures only the node's own mesh)."
                    },
                    "includeHidden": {
                        "type": "boolean",
                        "default": false,
                        "description": "Include hidden nodes (`visible == false` or hidden ancestor; default false)."
                    },
                    "tolerance": {
                        "type": "number",
                        "minimum": 0,
                        "maximum": MAX_MEASURE_TOLERANCE_M,
                        "default": DEFAULT_MEASURE_TOLERANCE_M,
                        "description": "Contact, grounding, and datum-alignment tolerance in meters (0..=1000, default 0.002)."
                    },
                    "aabbOnly": {
                        "type": "boolean",
                        "default": false,
                        "description": "Skip exact triangle-to-triangle BVH surface clearance and return AABB metrics only (default false)."
                    },
                    "listNodes": {
                        "type": "boolean",
                        "default": false,
                        "description": "List all geometry-bearing nodes with world AABBs and grounding."
                    }
                },
                "additionalProperties": false
            },
            "annotations": {
                "title": "Measure World-Space Node Clearances & Alignment",
                "readOnlyHint": true,
                "idempotentHint": true,
                "openWorldHint": false
            }
        }
    ])
}

struct LoadedSource {
    raw_bytes: Vec<u8>,
    filename: String,
    is_glb: bool,
}

fn load_source_from_args(args: &Value, default_name: &str) -> Result<LoadedSource, String> {
    let raw_b64_val = args.get("glbBase64").filter(|v| !v.is_null());
    let inline_code_val = args
        .get("code")
        .or_else(|| args.get("source"))
        .or_else(|| args.get("script"))
        .filter(|v| !v.is_null());
    if raw_b64_val.is_some() && inline_code_val.is_some() {
        return Err("Provide either `code` or `glbBase64`, not both.".to_string());
    }
    if let Some(b64_v) = raw_b64_val {
        let raw_b64 = b64_v.as_str().ok_or_else(|| "`glbBase64` must be a string.".to_string())?;
        let trimmed = raw_b64.trim();
        let payload = if trimmed.get(..5).is_some_and(|h| h.eq_ignore_ascii_case("data:")) {
            let rest = &trimmed[5..];
            let (meta, body) = rest.split_once(',').ok_or_else(|| {
                "Invalid data URI in `glbBase64` (expected `;base64,`).".to_string()
            })?;
            if !meta.split(';').any(|p| p.trim().eq_ignore_ascii_case("base64")) {
                return Err("Invalid data URI in `glbBase64` (expected `;base64,`).".to_string());
            }
            body
        } else {
            trimmed
        };
        let max_bytes = crate::constants::active_limits().max_heap_bytes;
        let non_ws = payload.bytes().filter(|b| !b.is_ascii_whitespace()).count();
        let pad = payload
            .bytes()
            .rev()
            .filter(|b| !b.is_ascii_whitespace())
            .take_while(|&b| b == b'=')
            .count()
            .min(2);
        let est_bytes = (non_ws / 4).saturating_mul(3).saturating_sub(pad);
        if est_bytes > max_bytes || non_ws > max_bytes.div_ceil(3).saturating_mul(4) {
            return Err(format!(
                "`glbBase64` decoded size exceeds active limit ({} bytes).",
                max_bytes
            ));
        }
        let raw_bytes = crate::kernels::decode_base64_str(payload, max_bytes).ok_or_else(|| {
            format!(
                "Invalid or oversized base64 payload in `glbBase64` (max {} decoded bytes).",
                max_bytes
            )
        })?;
        let filename = args
            .get("inputPath")
            .or_else(|| args.get("path"))
            .and_then(Value::as_str)
            .unwrap_or("inline.glb")
            .to_string();
        return Ok(LoadedSource { raw_bytes, filename, is_glb: true });
    }
    if let Some(code_v) = inline_code_val {
        let code = code_v.as_str().ok_or_else(|| "`code` must be a string.".to_string())?;
        let filename = args
            .get("inputPath")
            .or_else(|| args.get("path"))
            .and_then(Value::as_str)
            .unwrap_or(default_name)
            .to_string();
        let raw_bytes = code.as_bytes().to_vec();
        let is_glb = raw_bytes.len() >= 4 && &raw_bytes[0..4] == b"glTF";
        return Ok(LoadedSource { raw_bytes, filename, is_glb });
    }
    let path_arg = args.get("inputPath").or_else(|| args.get("path")).and_then(Value::as_str);
    if let Some(path_str) = path_arg {
        let raw_bytes = fs::read(path_str)
            .map_err(|e| format!("Failed reading inputPath {:?}: {}", path_str, e))?;
        let is_glb = is_glb_input(&raw_bytes, path_str);
        return Ok(LoadedSource { raw_bytes, filename: path_str.to_string(), is_glb });
    }
    Err(
        "Either `code` (string), `glbBase64` (base64-encoded GLB), or `inputPath` (file path) must be provided."
            .to_string(),
    )
}

fn parse_vec3_opt(val: Option<&Value>) -> Option<[f32; 3]> {
    let arr = val?.as_array()?;
    if arr.len() != 3 {
        return None;
    }
    let x = arr[0].as_f64()? as f32;
    let y = arr[1].as_f64()? as f32;
    let z = arr[2].as_f64()? as f32;
    if x.is_finite() && y.is_finite() && z.is_finite() {
        Some([x, y, z])
    } else {
        None
    }
}

fn apply_camera_overrides(scene: &mut SceneGraph, args: &Value) {
    let pos_override = parse_vec3_opt(args.get("cameraPosition"));
    let target_override = parse_vec3_opt(args.get("cameraTarget"));
    let fov_override =
        args.get("cameraFov").and_then(Value::as_f64).map(|v| (v as f32).clamp(10.0, 150.0));

    if pos_override.is_none() && target_override.is_none() && fov_override.is_none() {
        return;
    }
    let existing = scene.camera.clone().unwrap_or(CameraConfig {
        fov: 45.0,
        position: [0.0, 1.4, 3.2],
        target: [0.0, 0.5, 0.0],
    });
    scene.camera = Some(CameraConfig {
        fov: fov_override.unwrap_or(existing.fov),
        position: pos_override.unwrap_or(existing.position),
        target: target_override.unwrap_or(existing.target),
    });
}

fn decode_scene_with_diags(src: &LoadedSource) -> (Option<SceneGraph>, Vec<Diagnostic>) {
    if src.is_glb {
        validate_glb_bytes(&src.raw_bytes)
    } else {
        match String::from_utf8(src.raw_bytes.clone()) {
            Ok(source_str) => validate_scene_source(&source_str, &src.filename),
            Err(_) => (
                None,
                vec![Diagnostic {
                    code: "TL100".to_string(),
                    severity: "error".to_string(),
                    message: "Input source is not valid UTF-8".to_string(),
                    ..Default::default()
                }],
            ),
        }
    }
}

fn tool_error_result(message: String) -> Value {
    json!({
        "content": [
            {
                "type": "text",
                "text": message
            }
        ],
        "isError": true
    })
}

fn handle_tools_call(id: Value, params: &Value) -> Value {
    let Some(tool_name) = params.get("name").and_then(Value::as_str) else {
        return jsonrpc_error_response(
            id,
            -32602,
            "Invalid params: missing string `name` in tools/call".to_string(),
            None,
        );
    };
    let args = params.get("arguments").cloned().unwrap_or_else(|| json!({}));

    // Optional AI texture pack for any compiling tool (`userData.xr.material.prompt`).
    let pack = match texture_pack_from_args(&args) {
        Ok(p) => p.map(std::sync::Arc::new),
        Err(e) => return jsonrpc_success_response(id, tool_error_result(e)),
    };
    // Without a per-call pack, keep the server-wide one (`three-live-cli --texture-pack … mcp`).
    let result = match pack {
        Some(p) => {
            crate::ai_texture::with_texture_pack(Some(p), || dispatch_tool(tool_name, &args)).0
        }
        None => dispatch_tool(tool_name, &args),
    };
    match result {
        Some(result) => jsonrpc_success_response(id, result),
        None => {
            jsonrpc_error_response(id, -32602, format!("Unknown tool name: {}", tool_name), None)
        }
    }
}

/// Parses `texturePack` (object or JSON string) or `texturePackPath` from tool arguments.
fn texture_pack_from_args(args: &Value) -> Result<Option<crate::ai_texture::TexturePack>, String> {
    use crate::ai_texture::TexturePack;
    if let Some(v) = args.get("texturePack").filter(|v| !v.is_null()) {
        return match v {
            Value::String(s) => TexturePack::from_json_str(s).map(Some),
            v => TexturePack::from_json(v).map(Some),
        };
    }
    if let Some(p) = args.get("texturePackPath").and_then(Value::as_str) {
        let text = fs::read_to_string(p)
            .map_err(|e| format!("Failed reading texturePackPath {:?}: {}", p, e))?;
        return TexturePack::from_json_str(&text).map(Some);
    }
    Ok(None)
}

fn dispatch_tool(tool_name: &str, args: &Value) -> Option<Value> {
    let args = args.clone();
    Some(match tool_name {
        "three_live_validate" => call_tool_validate(&args),
        "three_live_render" => call_tool_render(&args),
        "three_live_convert" => call_tool_convert(&args),
        "three_live_sim" => call_tool_sim(&args),
        "three_live_link" => call_tool_link(&args),
        "three_live_gym_reset" => call_tool_gym_reset(&args),
        "three_live_gym_step" => call_tool_gym_step(&args),
        "three_live_gym_close" => call_tool_gym_close(&args),
        "three_live_from_image" => call_tool_from_image(&args),
        "three_live_bake_textures" => call_tool_bake_textures(&args),
        "three_live_list_assets" => call_tool_list_assets(&args),
        "three_live_measure" => call_tool_measure(&args),
        _ => return None,
    })
}

const TEXTURE_PACK_PROPS: [&str; 4] =
    ["three_live_validate", "three_live_render", "three_live_convert", "three_live_sim"];

fn texture_pack_schema() -> Value {
    json!({
        "texturePack": {
            "type": "object",
            "description": "Optional AI texture pack (`{format: \"three-live-texture-pack\", version: 1, entries}`) so `userData.xr.material.prompt` textures resolve; without it the preset fallback is used."
        },
        "texturePackPath": {
            "type": "string",
            "description": "Optional path to a texture pack JSON file (e.g. written by `three_live_bake_textures`)."
        }
    })
}

#[cfg(target_arch = "wasm32")]
fn call_tool_bake_textures(_args: &Value) -> Value {
    tool_error_result("three_live_bake_textures is unavailable in WebAssembly builds".to_string())
}

#[cfg(not(target_arch = "wasm32"))]
fn call_tool_bake_textures(args: &Value) -> Value {
    use crate::ai_texture::{bake_textures, generate_texture_http, with_texture_pack, BakeOptions};
    let src = match load_source_from_args(args, "inline.js") {
        Ok(s) => s,
        Err(e) => return tool_error_result(e),
    };
    if src.is_glb {
        return tool_error_result(
            "three_live_bake_textures needs a Three.js scene script, not a .glb.".to_string(),
        );
    }
    let script = String::from_utf8_lossy(&src.raw_bytes).to_string();
    let mut pack = match texture_pack_from_args(args) {
        Ok(p) => p.unwrap_or_default(),
        Err(e) => return tool_error_result(e),
    };
    let env = |k: &str| std::env::var(k).ok().filter(|s| !s.trim().is_empty());
    let pick = |k: &str| {
        args.get(k)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from)
    };
    let endpoint = pick("aiImageEndpoint").or_else(|| env("THREE_LIVE_AI_IMAGE_ENDPOINT"));
    let model = pick("aiImageModel").or_else(|| env("THREE_LIVE_AI_IMAGE_MODEL"));
    let api_key = env("THREE_LIVE_AI_KEY").or_else(|| env("OPENAI_API_KEY"));
    let opts = BakeOptions {
        force: args.get("force").and_then(Value::as_bool).unwrap_or(false),
        only: args
            .get("only")
            .and_then(Value::as_array)
            .map(|a| a.iter().filter_map(Value::as_str).map(String::from).collect())
            .unwrap_or_default(),
    };
    let report = match bake_textures(&script, &mut pack, &opts, |spec| {
        let ep = endpoint.as_deref().ok_or_else(|| {
            "no image endpoint: pass aiImageEndpoint or set THREE_LIVE_AI_IMAGE_ENDPOINT"
                .to_string()
        })?;
        let img = generate_texture_http(ep, api_key.as_deref(), model.as_deref(), spec)?;
        let mut prov = json!({"provider": "openai-images"});
        if let Some(m) = model.as_deref() {
            prov["model"] = json!(m);
        }
        Ok((img, prov))
    }) {
        Ok(r) => r,
        Err(e) => return tool_error_result(e),
    };
    let pack_json = match pack.to_json() {
        Ok(v) => v,
        Err(e) => return tool_error_result(e),
    };
    let output_path = pick("outputPath");
    if let Some(p) = &output_path {
        if let Err(e) = fs::write(p, serde_json::to_string_pretty(&pack_json).unwrap_or_default()) {
            return tool_error_result(format!("Failed writing texture pack to {:?}: {}", p, e));
        }
    }

    // Before (preset fallback) | after (AI textures), camera view.
    let mut content: Vec<Value> = Vec::new();
    let opts = RenderOptions {
        width: 384,
        height: 384,
        view: RenderViewMode::Camera,
        show_grid: true,
        show_annotations: false,
        label_override: None,
        ..Default::default()
    };
    let render = |p: Option<std::sync::Arc<crate::ai_texture::TexturePack>>| {
        with_texture_pack(p, || crate::validate_three_script(&script))
            .0
            .ok()
            .map(|sc| render_scene_rgba(&sc, &opts))
    };
    if let (Some((w, h, a)), Some((_, _, b))) =
        (render(None), render(Some(std::sync::Arc::new(pack.clone()))))
    {
        let (w, h) = (w as usize, h as usize);
        let mut sheet = vec![0u8; w * 2 * h * 4];
        for y in 0..h {
            sheet[y * w * 8..y * w * 8 + w * 4].copy_from_slice(&a[y * w * 4..(y + 1) * w * 4]);
            sheet[y * w * 8 + w * 4..(y + 1) * w * 8]
                .copy_from_slice(&b[y * w * 4..(y + 1) * w * 4]);
        }
        if let Ok(png) = encode_png_rgba_compressed((w * 2) as u32, h as u32, &sheet) {
            content.push(
                json!({"type": "image", "data": encode_base64(&png), "mimeType": "image/png"}),
            );
        }
    }
    let mut summary = serde_json::to_value(&report).unwrap_or_else(|_| json!({}));
    summary["note"] = json!("Image: preset fallback (left) | AI textures (right).");
    match &output_path {
        Some(p) => summary["texturePackPath"] = json!(p),
        None => summary["texturePack"] = pack_json,
    }
    content.push(
        json!({"type": "text", "text": serde_json::to_string_pretty(&summary).unwrap_or_default()}),
    );
    json!({"content": content, "isError": !report.failed.is_empty()})
}

fn call_tool_link(args: &Value) -> Value {
    let src = match load_source_from_args(args, "inline.js") {
        Ok(s) => s,
        Err(e) => return tool_error_result(e),
    };
    if src.is_glb {
        return tool_error_result(
            "three_live_link takes a Three.js scene script, not a GLB.".to_string(),
        );
    }
    let Ok(script) = String::from_utf8(src.raw_bytes) else {
        return tool_error_result("Input source is not valid UTF-8".to_string());
    };
    let base = args
        .get("base")
        .and_then(Value::as_str)
        .unwrap_or(crate::scene_link::DEFAULT_PLAYGROUND_URL);
    match crate::scene_link::build_scene_link(&script, &src.filename, base) {
        Ok(link) => {
            let mut value = link.to_json();
            if args.get("qr").and_then(Value::as_bool).unwrap_or(false) {
                if let Some(code) = link.qr.as_ref() {
                    value["qrText"] = json!(code.to_terminal_string(2));
                    value["qrSvg"] = json!(code.to_svg(4));
                }
            }
            let text = serde_json::to_string_pretty(&value).unwrap_or_else(|_| "{}".to_string());
            json!({
                "content": [
                    {
                        "type": "text",
                        "text": text
                    }
                ],
                "isError": false
            })
        }
        Err(e) => tool_error_result(e),
    }
}

#[cfg(target_arch = "wasm32")]
fn call_tool_list_assets(_args: &Value) -> Value {
    tool_error_result("three_live_list_assets is unavailable in WebAssembly builds.".to_string())
}

#[cfg(not(target_arch = "wasm32"))]
fn call_tool_list_assets(args: &Value) -> Value {
    let Some(dir) = crate::constants::active_asset_dir() else {
        let payload = json!({
            "configured": false,
            "totalFound": 0,
            "returned": 0,
            "truncated": false,
            "hasCatalogManifest": false,
            "assets": [],
            "note": "No operator asset directory is configured. Start three-live-cli with --asset-dir <DIR> or set THREE_LIVE_ASSET_DIR to enable approved external GLB assets."
        });
        return json!({
            "content": [{
                "type": "text",
                "text": serde_json::to_string_pretty(&payload).unwrap_or_else(|_| "{}".to_string())
            }],
            "isError": false
        });
    };
    let filter = crate::asset_resolver::AssetListFilter {
        query: args.get("query").and_then(Value::as_str).map(str::to_string),
        category: args.get("category").and_then(Value::as_str).map(str::to_string),
        limit: Some(
            args.get("limit")
                .and_then(Value::as_u64)
                .map(|v| usize::try_from(v).unwrap_or(usize::MAX))
                .unwrap_or(50)
                .clamp(1, 256),
        ),
    };
    match crate::asset_resolver::list_assets_in_dir(&dir, &filter) {
        Ok(listing) => {
            let mut val = serde_json::to_value(&listing).unwrap_or_else(|_| json!({}));
            if let Some(obj) = val.as_object_mut() {
                obj.insert("configured".to_string(), json!(true));
            }
            json!({
                "content": [{
                    "type": "text",
                    "text": serde_json::to_string_pretty(&val).unwrap_or_else(|_| "{}".to_string())
                }],
                "isError": false
            })
        }
        Err(_) => tool_error_result(
            "Failed to inspect configured asset directory (check --asset-dir / THREE_LIVE_ASSET_DIR)."
                .to_string(),
        ),
    }
}

#[cfg(target_arch = "wasm32")]
fn maybe_resolve_scene_assets(
    _scene: &mut SceneGraph,
) -> Option<crate::asset_resolver::AssetResolveReport> {
    None
}

#[cfg(not(target_arch = "wasm32"))]
fn maybe_resolve_scene_assets(
    scene: &mut SceneGraph,
) -> Option<crate::asset_resolver::AssetResolveReport> {
    let dir = crate::constants::active_asset_dir()?;
    let report = crate::asset_resolver::resolve_assets_from_dir(
        scene,
        &dir,
        &crate::asset_resolver::AssetResolverLimits::default(),
    );
    if report.resolved.is_empty() && report.diagnostics.is_empty() {
        None
    } else {
        Some(report)
    }
}

#[cfg(target_arch = "wasm32")]
fn maybe_resolve_glb_assets(
    glb: Vec<u8>,
) -> Result<(Vec<u8>, Option<crate::asset_resolver::AssetResolveReport>), String> {
    Ok((glb, None))
}

#[cfg(not(target_arch = "wasm32"))]
fn maybe_resolve_glb_assets(
    glb: Vec<u8>,
) -> Result<(Vec<u8>, Option<crate::asset_resolver::AssetResolveReport>), String> {
    let Some(dir) = crate::constants::active_asset_dir() else {
        return Ok((glb, None));
    };
    let (resolved, report) = crate::asset_resolver::resolve_assets_in_glb_from_dir(
        &glb,
        &dir,
        &crate::asset_resolver::AssetResolverLimits::default(),
    )?;
    if report.resolved.is_empty() && report.diagnostics.is_empty() {
        Ok((resolved, None))
    } else {
        Ok((resolved, Some(report)))
    }
}

fn push_asset_validation_warnings(
    base_diags: &mut Vec<Diagnostic>,
    report: Option<&crate::asset_resolver::AssetResolveReport>,
) {
    let Some(r) = report else { return };
    for d in &r.diagnostics {
        base_diags.push(Diagnostic {
            code: d.code.clone(),
            severity: "warning".to_string(),
            message: d.message.clone(),
            node: Some(d.node_name.clone()),
            hint: Some(
                "Call `three_live_list_assets` to verify approved IDs, variants, and material names."
                    .to_string(),
            ),
            ..Default::default()
        });
    }
}

fn attach_asset_report(
    val: &mut Value,
    report: Option<&crate::asset_resolver::AssetResolveReport>,
) {
    let (Some(r), Some(obj)) = (report, val.as_object_mut()) else { return };
    obj.insert(
        "resolvedAssets".to_string(),
        serde_json::to_value(&r.resolved).unwrap_or_else(|_| json!([])),
    );
    obj.insert(
        "assetDiagnostics".to_string(),
        serde_json::to_value(&r.diagnostics).unwrap_or_else(|_| json!([])),
    );
}

fn call_tool_measure(args: &Value) -> Value {
    let tolerance = match args.get("tolerance").filter(|v| !v.is_null()) {
        None => DEFAULT_MEASURE_TOLERANCE_M,
        Some(v) => match v.as_f64() {
            Some(t) if t.is_finite() && (0.0..=MAX_MEASURE_TOLERANCE_M).contains(&t) => t,
            _ => {
                return tool_error_result(format!(
                    "`tolerance` must be a finite number in 0..={} meters.",
                    MAX_MEASURE_TOLERANCE_M
                ))
            }
        },
    };
    let include_subtree = args.get("includeSubtree").and_then(Value::as_bool).unwrap_or(true);
    let include_hidden = args.get("includeHidden").and_then(Value::as_bool).unwrap_or(false);
    let aabb_only = args.get("aabbOnly").and_then(Value::as_bool).unwrap_or(false);
    let list_nodes = args.get("listNodes").and_then(Value::as_bool).unwrap_or(false);
    let nearest = match args.get("nearest").filter(|v| !v.is_null()) {
        None => 0usize,
        Some(v) => match v.as_u64().and_then(|u| usize::try_from(u).ok()) {
            Some(k) if k <= MAX_NEAREST_NEIGHBORS => k,
            _ => {
                return tool_error_result(format!(
                    "`nearest` must be an integer in 0..={}.",
                    MAX_NEAREST_NEIGHBORS
                ))
            }
        },
    };
    let from_opt = args.get("from").and_then(Value::as_str);
    let to_opt = args.get("to").and_then(Value::as_str);
    let pairs_opt = match args.get("pairs").filter(|v| !v.is_null()) {
        None => None,
        Some(v) => {
            let Some(arr) = v.as_array() else {
                return tool_error_result(
                    "`pairs` must be an array of `{from, to}` objects.".to_string(),
                );
            };
            if arr.len() > MAX_BATCH_PAIRS {
                return tool_error_result(format!(
                    "`pairs` contains {} entries (maximum {}).",
                    arr.len(),
                    MAX_BATCH_PAIRS
                ));
            }
            let mut parsed = Vec::with_capacity(arr.len());
            for (i, item) in arr.iter().enumerate() {
                let Some(f) = item.get("from").and_then(Value::as_str) else {
                    return tool_error_result(format!("`pairs[{}].from` must be a string.", i));
                };
                let Some(t) = item.get("to").and_then(Value::as_str) else {
                    return tool_error_result(format!("`pairs[{}].to` must be a string.", i));
                };
                parsed.push((f.to_string(), t.to_string()));
            }
            Some(parsed)
        }
    };
    if to_opt.is_some() && from_opt.is_none() {
        return tool_error_result("`to` requires `from`.".to_string());
    }
    if nearest > 0 && from_opt.is_none() {
        return tool_error_result("`nearest` requires `from`.".to_string());
    }

    let src = match load_source_from_args(args, "inline.js") {
        Ok(s) => s,
        Err(e) => return tool_error_result(e),
    };
    let mut scene =
        match load_scene_from_bytes_with_format(&src.raw_bytes, &src.filename, src.is_glb) {
            Ok(s) => s,
            Err(e) => return tool_error_result(e),
        };
    let asset_report = maybe_resolve_scene_assets(&mut scene);
    let opts = MeasureOptions {
        include_subtree,
        include_hidden,
        tolerance,
        aabb_only,
        ..Default::default()
    };

    let mut payload = if let Some(pairs) = pairs_opt {
        let results = match measure_node_pairs_batch(&scene, &pairs, opts) {
            Ok(r) => r,
            Err(e) => return tool_error_result(e),
        };
        json!({
            "mode": "batch",
            "input": src.filename,
            "tolerance": tolerance,
            "count": results.len(),
            "pairs": results,
        })
    } else if list_nodes || (from_opt.is_none() && to_opt.is_none()) {
        let list = measure_all_nodes(&scene, opts);
        let mut v = serde_json::to_value(&list).unwrap_or_else(|_| json!({}));
        if let Some(o) = v.as_object_mut() {
            o.insert("mode".to_string(), json!("list"));
            o.insert("input".to_string(), json!(src.filename));
        }
        v
    } else if let (Some(f), Some(t)) = (from_opt, to_opt) {
        let res = match measure_node_pair(&scene, f, t, opts) {
            Ok(r) => r,
            Err(e) => return tool_error_result(e),
        };
        let mut v = serde_json::to_value(&res).unwrap_or_else(|_| json!({}));
        if let Some(o) = v.as_object_mut() {
            o.insert("mode".to_string(), json!("pair"));
            o.insert("input".to_string(), json!(src.filename));
        }
        v
    } else if let Some(f) = from_opt {
        let res = match measure_node(&scene, f, nearest, opts) {
            Ok(r) => r,
            Err(e) => return tool_error_result(e),
        };
        let mut v = serde_json::to_value(&res).unwrap_or_else(|_| json!({}));
        if let Some(o) = v.as_object_mut() {
            o.insert("mode".to_string(), json!("node"));
            o.insert("input".to_string(), json!(src.filename));
        }
        v
    } else {
        unreachable!()
    };

    attach_asset_report(&mut payload, asset_report.as_ref());
    let json_text = serde_json::to_string_pretty(&payload).unwrap_or_else(|_| "{}".to_string());
    json!({
        "content": [
            {
                "type": "text",
                "text": json_text
            }
        ],
        "isError": false
    })
}

fn call_tool_validate(args: &Value) -> Value {
    let src = match load_source_from_args(args, "inline.js") {
        Ok(s) => s,
        Err(e) => return tool_error_result(e),
    };
    let sw = Stopwatch::start();
    let (mut scene_opt, mut base_diags) = decode_scene_with_diags(&src);
    let mut asset_report = None;
    if let Some(ref mut scene) = scene_opt {
        asset_report = maybe_resolve_scene_assets(scene);
        push_asset_validation_warnings(&mut base_diags, asset_report.as_ref());
        apply_camera_overrides(scene, args);
    }
    let elapsed_ms = (sw.elapsed_ms() * 10.0).round() / 10.0;
    let report = build_validation_report(&src.filename, elapsed_ms, scene_opt.as_ref(), base_diags);
    let mut report_val = serde_json::to_value(&report).unwrap_or_else(|_| json!({}));
    attach_asset_report(&mut report_val, asset_report.as_ref());
    let json_text = serde_json::to_string_pretty(&report_val).unwrap_or_else(|_| "{}".to_string());
    json!({
        "content": [
            {
                "type": "text",
                "text": json_text
            }
        ],
        "isError": !report.valid
    })
}

fn parse_render_view_mode(view_str: Option<&str>) -> RenderViewMode {
    match view_str.unwrap_or("quad").to_ascii_lowercase().as_str() {
        "camera" => RenderViewMode::Camera,
        "front" => RenderViewMode::Front,
        "back" => RenderViewMode::Back,
        "top" => RenderViewMode::Top,
        "right" => RenderViewMode::Right,
        "left" => RenderViewMode::Left,
        "iso" => RenderViewMode::Iso,
        _ => RenderViewMode::Quad,
    }
}

fn parse_render_slice_filter(args: &Value) -> Result<RenderSliceFilter, String> {
    let read_opt_f32 = |key: &str| -> Result<Option<f32>, String> {
        match args.get(key) {
            None | Some(Value::Null) => Ok(None),
            Some(v) => v
                .as_f64()
                .filter(|n| n.is_finite() && (*n as f32).is_finite())
                .map(|n| Some(n as f32))
                .ok_or_else(|| format!("`{key}` must be a finite number")),
        }
    };
    let mut filter = RenderSliceFilter {
        clip_min_x: read_opt_f32("clipMinX")?,
        clip_x: read_opt_f32("clipX")?,
        clip_min_y: read_opt_f32("clipMinY")?,
        clip_y: read_opt_f32("clipY")?,
        clip_min_z: read_opt_f32("clipMinZ")?,
        clip_z: read_opt_f32("clipZ")?,
        layers: match args.get("layers") {
            Some(Value::String(s)) => {
                s.split(',').map(|p| p.trim().to_string()).filter(|p| !p.is_empty()).collect()
            }
            Some(Value::Array(arr)) => arr
                .iter()
                .filter_map(Value::as_str)
                .map(|p| p.trim().to_string())
                .filter(|p| !p.is_empty())
                .collect(),
            _ => Vec::new(),
        },
    };
    if let Some(sb) = args.get("sectionBox").filter(|v| !v.is_null()) {
        let obj = sb.as_object().ok_or_else(|| {
            "`sectionBox` must be an object `{ min: [x,y,z], max: [x,y,z] }`".to_string()
        })?;
        for k in obj.keys() {
            if k != "min" && k != "max" {
                return Err(format!("`sectionBox` contains unexpected property `{k}` (expected only `min` and `max`)"));
            }
        }
        let read_vec3 = |field: &str| -> Result<[f32; 3], String> {
            let arr =
                obj.get(field).and_then(Value::as_array).filter(|a| a.len() == 3).ok_or_else(
                    || format!("`sectionBox.{field}` must be an array of 3 finite numbers"),
                )?;
            let mut out = [0.0f32; 3];
            for (i, item) in arr.iter().enumerate() {
                let n = item
                    .as_f64()
                    .filter(|v| v.is_finite() && (*v as f32).is_finite())
                    .ok_or_else(|| format!("`sectionBox.{field}[{i}]` must be a finite number"))?;
                out[i] = n as f32;
            }
            Ok(out)
        };
        let min = read_vec3("min")?;
        let max = read_vec3("max")?;
        filter.intersect_box(min, max)?;
    }
    filter.validate()?;
    Ok(filter)
}

fn call_tool_render(args: &Value) -> Value {
    let slice_filter = match parse_render_slice_filter(args) {
        Ok(f) => f,
        Err(e) => return tool_error_result(e),
    };
    let src = match load_source_from_args(args, "inline.js") {
        Ok(s) => s,
        Err(e) => return tool_error_result(e),
    };
    let sw = Stopwatch::start();
    let (mut scene_opt, mut base_diags) = decode_scene_with_diags(&src);
    let mut asset_report = None;
    if let Some(ref mut scene) = scene_opt {
        asset_report = maybe_resolve_scene_assets(scene);
        push_asset_validation_warnings(&mut base_diags, asset_report.as_ref());
        apply_camera_overrides(scene, args);
    }
    let elapsed_ms = (sw.elapsed_ms() * 10.0).round() / 10.0;
    let validation =
        build_validation_report(&src.filename, elapsed_ms, scene_opt.as_ref(), base_diags);
    let Some(mut scene) = scene_opt else {
        let diag_json =
            serde_json::to_string_pretty(&validation).unwrap_or_else(|_| "{}".to_string());
        return tool_error_result(format!("Scene failed to compile for rendering:\n{}", diag_json));
    };

    let joints_arg = args.get("joints").filter(|v| !v.is_null());
    if joints_arg.is_some_and(|jv| !jv.is_string() && !jv.is_object()) {
        return tool_error_result(
            "`joints` must be an object mapping joint IDs to numbers or a comma-separated string (e.g. \"shoulder_pan=0.5,elbow_flex=-0.8\").".to_string(),
        );
    }
    let recording_arg = match args.get("recording").filter(|v| !v.is_null()) {
        None => None,
        Some(v) => match v.as_str().map(str::trim).filter(|s| !s.is_empty()) {
            Some(s) => Some(s),
            None => {
                return tool_error_result(
                    "`recording` must be a non-empty file path string to a `.tlrec` v1 file."
                        .to_string(),
                )
            }
        },
    };
    let time_arg = match args.get("time").filter(|v| !v.is_null()) {
        None => None,
        Some(v) => match v.as_f64() {
            Some(t) if t.is_finite() && t >= 0.0 => Some(t),
            _ => {
                return tool_error_result(
                    "`time` must be a finite non-negative number of seconds.".to_string(),
                )
            }
        },
    };
    if joints_arg.is_some() && (recording_arg.is_some() || time_arg.is_some()) {
        return tool_error_result(
            "`joints` cannot be combined with `recording` or `time`.".to_string(),
        );
    }
    let trigger_select_present = args.get("triggerSelect").and_then(Value::as_str).is_some();
    if trigger_select_present && (recording_arg.is_some() || time_arg.is_some()) {
        return tool_error_result(
            "`recording` and `time` cannot be combined with `triggerSelect`.".to_string(),
        );
    }

    let render_view = parse_render_view_mode(args.get("view").and_then(Value::as_str));
    let default_dim = if render_view == RenderViewMode::Quad { 1024 } else { 512 };
    let w = args
        .get("width")
        .and_then(Value::as_u64)
        .map(|v| v as u32)
        .unwrap_or(default_dim)
        .clamp(64, 2048);
    let h = args
        .get("height")
        .and_then(Value::as_u64)
        .map(|v| v as u32)
        .unwrap_or(default_dim)
        .clamp(64, 2048);
    let grid = args.get("grid").and_then(Value::as_bool).unwrap_or(true);
    let annotations = args.get("annotations").and_then(Value::as_bool).unwrap_or(true);
    let turntable = args.get("turntable").and_then(Value::as_bool).unwrap_or(false);
    let duration = args.get("duration").and_then(Value::as_f64).unwrap_or(2.0).clamp(0.1, 60.0);
    let trigger_select = args.get("triggerSelect").and_then(Value::as_str).map(str::to_string);
    let out_path_opt = args.get("outputPath").and_then(Value::as_str).map(str::to_string);
    let reference_spec_opt = args.get("reference").filter(|v| !v.is_null());

    let is_gif = out_path_opt
        .as_deref()
        .and_then(|p| Path::new(p).extension())
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("gif"))
        .unwrap_or(turntable);

    let frame_count = args
        .get("frames")
        .and_then(Value::as_u64)
        .map(|v| v as usize)
        .unwrap_or(if turntable || is_gif {
            12
        } else if trigger_select.is_some() {
            8
        } else {
            1
        })
        .clamp(1, 60);

    let is_multi_frame =
        reference_spec_opt.is_none() && (turntable || frame_count > 1 || trigger_select.is_some());
    let has_explicit_pose_args =
        joints_arg.is_some() || recording_arg.is_some() || time_arg.is_some();

    let pose_plan = if has_explicit_pose_args || src.is_glb {
        match current_render_pose_hook() {
            Some(hook) => {
                let req = McpPoseRequest {
                    raw_bytes: &src.raw_bytes,
                    is_glb: src.is_glb,
                    joints: joints_arg,
                    recording_path: recording_arg,
                    time_sec: time_arg,
                    frame_count,
                    turntable,
                    is_multi_frame,
                };
                match hook(&req) {
                    Ok(plan) => plan,
                    Err(e) => return tool_error_result(e),
                }
            }
            None if has_explicit_pose_args => {
                return tool_error_result(
                    "`joints`, `recording`, and `time` require the `three-live-cli` robotics render hook."
                        .to_string(),
                );
            }
            None => None,
        }
    } else {
        None
    };

    let animated_pose_frames = pose_plan.as_ref().is_some_and(|p| {
        is_multi_frame
            && p.frames.len() == frame_count
            && time_arg.is_none()
            && joints_arg.is_none()
    });
    let pose_base_scene = if animated_pose_frames { Some(scene.clone()) } else { None };
    if !animated_pose_frames {
        if let Some(frame) = pose_plan.as_ref().and_then(|p| p.frames.first()) {
            apply_mcp_pose_overrides(&mut scene, &frame.overrides);
        }
    }

    if let Some(reference_spec) = reference_spec_opt {
        return call_tool_render_reference(
            &scene,
            &validation,
            asset_report.as_ref(),
            pose_plan.as_ref().map(|p| &p.metadata),
            reference_spec,
            args,
            &slice_filter,
        );
    }

    let (img_bytes, mime_type, final_w, final_h) = if is_multi_frame {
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
        let frame_view =
            if render_view == RenderViewMode::Quad { RenderViewMode::Camera } else { render_view };

        let effective_duration = if animated_pose_frames {
            pose_plan.as_ref().and_then(|p| p.duration_sec).filter(|&d| d > 0.0).unwrap_or(duration)
        } else {
            duration
        };

        let temporal_keyframes = if !turntable && !animated_pose_frames {
            evaluate_temporal_keyframes(
                &src.raw_bytes,
                src.is_glb,
                frame_count,
                duration,
                trigger_select.as_deref(),
            )
            .ok()
        } else {
            None
        };

        let single_gap_tag = pose_plan.as_ref().and_then(|p| p.single_frame_gap_tag);
        for k in 0..frame_count {
            let mut rec_gap_tag: Option<&'static str> = single_gap_tag;
            let (t_sec, mut frame_scene) = if animated_pose_frames {
                let pf = &pose_plan.as_ref().unwrap().frames[k];
                let mut s = pose_base_scene.as_ref().cloned().unwrap_or_else(|| scene.clone());
                apply_mcp_pose_overrides(&mut s, &pf.overrides);
                rec_gap_tag = pf.gap_tag;
                (pf.time_sec, s)
            } else if let Some(ref kf) = temporal_keyframes {
                if let Some((t, mut s)) = kf.get(k).cloned() {
                    let _ = maybe_resolve_scene_assets(&mut s);
                    apply_camera_overrides(&mut s, args);
                    if let Some(frame) = pose_plan.as_ref().and_then(|p| p.frames.first()) {
                        apply_mcp_pose_overrides(&mut s, &frame.overrides);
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

        if is_gif {
            let delay_cs =
                ((effective_duration * 100.0 / (frame_count as f64)).round() as u16).max(4);
            match encode_gif_frames(w, h, &captured, delay_cs) {
                Ok(bytes) => (bytes, "image/gif", w, h),
                Err(e) => return tool_error_result(format!("GIF encoding error: {}", e)),
            }
        } else {
            let (sw_px, sh_px, strip) = stitch_filmstrip_horizontal(w, h, &captured);
            match encode_png_rgba(sw_px, sh_px, &strip) {
                Ok(bytes) => (bytes, "image/png", sw_px, sh_px),
                Err(e) => return tool_error_result(format!("PNG encoding error: {}", e)),
            }
        }
    } else {
        let opts = RenderOptions {
            width: w,
            height: h,
            view: render_view,
            show_grid: grid,
            show_annotations: annotations,
            label_override: pose_plan.as_ref().and_then(|p| p.single_frame_label.clone()),
            ..Default::default()
        };
        let (out_w, out_h, rgba) = render_scene_rgba_filtered(&scene, &opts, &slice_filter);
        match encode_png_rgba(out_w, out_h, &rgba) {
            Ok(bytes) => (bytes, "image/png", out_w, out_h),
            Err(e) => return tool_error_result(format!("PNG encoding error: {}", e)),
        }
    };

    if let Some(ref out_path) = out_path_opt {
        if let Err(e) = fs::write(out_path, &img_bytes) {
            return tool_error_result(format!("Failed writing outputPath {:?}: {}", out_path, e));
        }
    }

    let b64 = encode_base64(&img_bytes);
    let mut meta = json!({
        "valid": validation.valid,
        "width": final_w,
        "height": final_h,
        "frames": frame_count,
        "mimeType": mime_type,
        "byteLength": img_bytes.len(),
        "outputPath": out_path_opt,
        "summary": validation.summary,
        "diagnostics": validation.diagnostics,
    });
    if let (Some(plan), Some(obj)) =
        (pose_plan.as_ref().filter(|p| !p.metadata.is_null()), meta.as_object_mut())
    {
        obj.insert("robotics".to_string(), plan.metadata.clone());
    }
    attach_asset_report(&mut meta, asset_report.as_ref());

    json!({
        "content": [
            {
                "type": "image",
                "data": b64,
                "mimeType": mime_type
            },
            {
                "type": "text",
                "text": serde_json::to_string_pretty(&meta).unwrap_or_else(|_| "{}".to_string())
            }
        ],
        "isError": false
    })
}

fn call_tool_render_reference(
    scene: &SceneGraph,
    validation: &crate::spatial_lint::ValidationReport,
    asset_report: Option<&crate::asset_resolver::AssetResolveReport>,
    robotics_meta: Option<&Value>,
    reference_spec: &Value,
    args: &Value,
    slice_filter: &RenderSliceFilter,
) -> Value {
    let Some(spec) = reference_spec.as_str() else {
        return tool_error_result(
            "`reference` must be a string (PNG/JPEG file path or data:image/... URI).".to_string(),
        );
    };
    let multi_frame = args.get("turntable").and_then(Value::as_bool).unwrap_or(false)
        || args.get("frames").and_then(Value::as_u64).is_some_and(|f| f > 1)
        || args.get("triggerSelect").and_then(Value::as_str).is_some();
    if multi_frame {
        return tool_error_result(
            "`reference` renders a single still frame: drop `turntable`, `frames` > 1, and \
             `triggerSelect` (or render those separately)."
                .to_string(),
        );
    }
    let bytes = match load_reference_bytes(spec) {
        Ok(b) => b,
        Err(e) => return tool_error_result(e),
    };
    let (reference, reference_size) = match decode_reference_image(&bytes) {
        Ok(r) => r,
        Err(e) => return tool_error_result(e),
    };
    let view = match args.get("view").and_then(Value::as_str) {
        None => RenderViewMode::Camera,
        Some(v) => match parse_render_view_mode(Some(v)) {
            RenderViewMode::Quad => RenderViewMode::Camera,
            m => m,
        },
    };
    let panel_h =
        args.get("height").and_then(Value::as_u64).map(|v| v.min(4096) as u32).unwrap_or(512);
    let grid = args.get("grid").and_then(Value::as_bool).unwrap_or(false);
    let annotations = args.get("annotations").and_then(Value::as_bool).unwrap_or(false);
    let cmp = compare_scene_to_reference_filtered(
        scene,
        &reference,
        reference_size,
        view,
        panel_h,
        grid,
        annotations,
        slice_filter,
    );
    let png = match encode_png_rgba_compressed(cmp.width, cmp.height, &cmp.rgba) {
        Ok(b) => b,
        Err(e) => return tool_error_result(format!("PNG encoding error: {}", e)),
    };
    let out_path_opt = args.get("outputPath").and_then(Value::as_str).map(str::to_string);
    if let Some(ref out_path) = out_path_opt {
        let is_png = Path::new(out_path)
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("png"));
        if !is_png {
            return tool_error_result(
                "Reference comparison sheets are PNG images: use an `outputPath` ending in .png."
                    .to_string(),
            );
        }
        if let Err(e) = fs::write(out_path, &png) {
            return tool_error_result(format!("Failed writing outputPath {:?}: {}", out_path, e));
        }
    }
    let mut meta = json!({
        "valid": validation.valid,
        "width": cmp.width,
        "height": cmp.height,
        "frames": 1,
        "mimeType": "image/png",
        "byteLength": png.len(),
        "outputPath": out_path_opt,
        "reference": cmp.metrics,
        "summary": validation.summary,
        "diagnostics": validation.diagnostics,
    });
    if let (Some(rm), Some(obj)) = (robotics_meta.filter(|v| !v.is_null()), meta.as_object_mut()) {
        obj.insert("robotics".to_string(), rm.clone());
    }
    attach_asset_report(&mut meta, asset_report);
    json!({
        "content": [
            {
                "type": "image",
                "data": encode_base64(&png),
                "mimeType": "image/png"
            },
            {
                "type": "text",
                "text": serde_json::to_string_pretty(&meta).unwrap_or_else(|_| "{}".to_string())
            }
        ],
        "isError": false
    })
}

fn call_tool_convert(args: &Value) -> Value {
    let src = match load_source_from_args(args, "inline.js") {
        Ok(s) => s,
        Err(e) => return tool_error_result(e),
    };
    let out_path_opt = args.get("outputPath").and_then(Value::as_str).map(str::to_string);
    let format_str = args
        .get("format")
        .and_then(Value::as_str)
        .map(|s| s.to_ascii_lowercase())
        .or_else(|| {
            out_path_opt
                .as_deref()
                .and_then(|p| Path::new(p).extension())
                .and_then(|e| e.to_str())
                .map(|e| e.to_ascii_lowercase())
        })
        .unwrap_or_else(|| if src.is_glb { "usdz".to_string() } else { "glb".to_string() });

    let target_usdz = format_str == "usdz";
    let sw = Stopwatch::start();
    let has_asset_dir = crate::constants::active_asset_dir().is_some();

    let (compiled_bytes, validation, asset_report) = if src.is_glb {
        let (resolved_glb, asset_report) = match maybe_resolve_glb_assets(src.raw_bytes.clone()) {
            Ok(pair) => pair,
            Err(e) => return tool_error_result(format!("Asset resolution error: {}", e)),
        };
        let (scene_opt, mut base_diags) = match read_glb(&resolved_glb) {
            Ok(scene) => (Some(scene), Vec::new()),
            Err(e) => (
                None,
                vec![Diagnostic {
                    code: "TL100".to_string(),
                    severity: "error".to_string(),
                    message: e,
                    ..Default::default()
                }],
            ),
        };
        push_asset_validation_warnings(&mut base_diags, asset_report.as_ref());
        let bytes = if target_usdz {
            match transcode_glb_to_usdz(&resolved_glb) {
                Ok(b) => b,
                Err(e) => return tool_error_result(format!("GLB to USDZ error: {}", e)),
            }
        } else {
            resolved_glb
        };
        let elapsed_ms = (sw.elapsed_ms() * 10.0).round() / 10.0;
        let report =
            build_validation_report(&src.filename, elapsed_ms, scene_opt.as_ref(), base_diags);
        (bytes, report, asset_report)
    } else {
        let raw_source = match String::from_utf8(src.raw_bytes.clone()) {
            Ok(s) => s,
            Err(_) => return tool_error_result("Input script is not valid UTF-8".to_string()),
        };
        let script = if is_html_source(&raw_source, &src.filename) {
            let (scripts, _) = extract_and_lint_html(&raw_source);
            scripts.join("\n;\n")
        } else {
            raw_source.clone()
        };
        let (bytes, asset_report) = if target_usdz {
            if has_asset_dir {
                let glb = match transcode_three_to_glb(&script) {
                    Ok(b) => b,
                    Err(e) => return tool_error_result(format!("Three.js to GLB error: {}", e)),
                };
                let (resolved_glb, asset_report) = match maybe_resolve_glb_assets(glb) {
                    Ok(pair) => pair,
                    Err(e) => return tool_error_result(format!("Asset resolution error: {}", e)),
                };
                let usdz = match transcode_glb_to_usdz(&resolved_glb) {
                    Ok(b) => b,
                    Err(e) => return tool_error_result(format!("GLB to USDZ error: {}", e)),
                };
                (usdz, asset_report)
            } else {
                match transcode_three_to_usdz(&script) {
                    Ok(b) => (b, None),
                    Err(e) => return tool_error_result(format!("Three.js to USDZ error: {}", e)),
                }
            }
        } else {
            let glb = match transcode_three_to_glb(&script) {
                Ok(b) => b,
                Err(e) => return tool_error_result(format!("Three.js to GLB error: {}", e)),
            };
            match maybe_resolve_glb_assets(glb) {
                Ok(pair) => pair,
                Err(e) => return tool_error_result(format!("Asset resolution error: {}", e)),
            }
        };
        let (mut scene_opt, mut base_diags) = validate_scene_source(&raw_source, &src.filename);
        if let Some(ref mut scene) = scene_opt {
            let _ = maybe_resolve_scene_assets(scene);
        }
        push_asset_validation_warnings(&mut base_diags, asset_report.as_ref());
        let elapsed_ms = (sw.elapsed_ms() * 10.0).round() / 10.0;
        let report =
            build_validation_report(&src.filename, elapsed_ms, scene_opt.as_ref(), base_diags);
        (bytes, report, asset_report)
    };

    if let Some(ref out_path) = out_path_opt {
        if let Err(e) = fs::write(out_path, &compiled_bytes) {
            return tool_error_result(format!("Failed writing outputPath {:?}: {}", out_path, e));
        }
    }

    let mut result_json = json!({
        "format": if target_usdz { "usdz" } else { "glb" },
        "outputPath": out_path_opt,
        "byteLength": compiled_bytes.len(),
        "valid": validation.valid,
        "summary": validation.summary,
        "diagnostics": validation.diagnostics,
    });
    attach_asset_report(&mut result_json, asset_report.as_ref());

    json!({
        "content": [
            {
                "type": "text",
                "text": serde_json::to_string_pretty(&result_json).unwrap_or_else(|_| "{}".to_string())
            }
        ],
        "isError": false
    })
}

fn call_tool_sim(args: &Value) -> Value {
    let src = match load_source_from_args(args, "inline.js") {
        Ok(s) => s,
        Err(e) => return tool_error_result(e),
    };
    let duration = args.get("duration").and_then(Value::as_f64).unwrap_or(2.0).clamp(0.0, 60.0);
    let parsed_actions: Vec<SimAction> = match args.get("actions") {
        Some(v) if v.is_array() => match serde_json::from_value(v.clone()) {
            Ok(a) => a,
            Err(e) => return tool_error_result(format!("Invalid `actions` array: {}", e)),
        },
        Some(v) if v.is_string() => match serde_json::from_str(v.as_str().unwrap_or("[]")) {
            Ok(a) => a,
            Err(e) => return tool_error_result(format!("Invalid `actions` JSON string: {}", e)),
        },
        _ => Vec::new(),
    };

    let include_filmstrip = args.get("includeFilmstrip").and_then(Value::as_bool).unwrap_or(false);
    let output_strip_opt = args.get("outputStripPath").and_then(Value::as_str).map(str::to_string);

    let total_ticks = ((duration / SIM_DT_SEC).round() as usize).max(1);
    let mut snap_ticks: Vec<usize> =
        if let Some(arr) = args.get("snapshotFrames").and_then(Value::as_array) {
            arr.iter().filter_map(Value::as_u64).map(|v| v as usize).collect()
        } else if include_filmstrip || output_strip_opt.is_some() {
            vec![0, total_ticks / 3, (total_ticks * 2) / 3, total_ticks]
        } else {
            Vec::new()
        };
    snap_ticks.sort_unstable();
    snap_ticks.dedup();

    let (report, snapshots) = match simulate_scenario_from_source(
        &src.raw_bytes,
        src.is_glb,
        duration,
        &parsed_actions,
        &snap_ticks,
    ) {
        Ok(r) => r,
        Err(e) => return tool_error_result(format!("Simulation error: {}", e)),
    };

    let mut content_blocks = Vec::new();
    if !snapshots.is_empty()
        && (include_filmstrip || output_strip_opt.is_some() || args.get("snapshotFrames").is_some())
    {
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
        let is_gif = output_strip_opt
            .as_deref()
            .and_then(|p| Path::new(p).extension())
            .and_then(|e| e.to_str())
            .map(|e| e.eq_ignore_ascii_case("gif"))
            .unwrap_or(false);
        let (img_bytes, mime_type) = if is_gif {
            (encode_gif_frames(fw, fh, &captured, 20).unwrap_or_default(), "image/gif")
        } else {
            let (sw, sh, strip) = stitch_filmstrip_horizontal(fw, fh, &captured);
            (encode_png_rgba(sw, sh, &strip).unwrap_or_default(), "image/png")
        };
        if let Some(ref strip_path) = output_strip_opt {
            if let Err(e) = fs::write(strip_path, &img_bytes) {
                return tool_error_result(format!(
                    "Failed writing outputStripPath {:?}: {}",
                    strip_path, e
                ));
            }
        }
        if !img_bytes.is_empty() {
            content_blocks.push(json!({
                "type": "image",
                "data": encode_base64(&img_bytes),
                "mimeType": mime_type
            }));
        }
    }

    content_blocks.push(json!({
        "type": "text",
        "text": serde_json::to_string_pretty(&report).unwrap_or_else(|_| "{}".to_string())
    }));

    json!({
        "content": content_blocks,
        "isError": false
    })
}

/// Most concurrent gym sessions; the least recently used is evicted beyond this.
const GYM_MAX_SESSIONS: usize = 16;

struct GymEntry {
    session: Arc<Mutex<GymSession>>,
    watch: Vec<String>,
    last_used: u64,
}

#[derive(Default)]
struct GymStore {
    sessions: HashMap<String, GymEntry>,
    next_id: u64,
    clock: u64,
}

fn gym_store() -> &'static Mutex<GymStore> {
    static STORE: OnceLock<Mutex<GymStore>> = OnceLock::new();
    STORE.get_or_init(|| Mutex::new(GymStore::default()))
}

fn lock_gym_store() -> std::sync::MutexGuard<'static, GymStore> {
    gym_store().lock().unwrap_or_else(|e| e.into_inner())
}

fn parse_gym_watch(args: &Value) -> Option<Vec<String>> {
    args.get("watch")
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect())
}

fn parse_gym_frame(args: &Value) -> Option<(RenderViewMode, u32, u32)> {
    if !args.get("includeFrame").and_then(Value::as_bool).unwrap_or(false) {
        return None;
    }
    let view = match args.get("view").and_then(Value::as_str) {
        None => RenderViewMode::Camera,
        Some(v) => match parse_render_view_mode(Some(v)) {
            RenderViewMode::Quad => RenderViewMode::Camera,
            m => m,
        },
    };
    let dim = |key: &str, default: u32| {
        args.get(key).and_then(Value::as_u64).map(|v| v.min(1024) as u32).unwrap_or(default).max(64)
    };
    Some((view, dim("width", 384), dim("height", 288)))
}

fn gym_result(session_id: &str, out: GymStepOutput) -> Value {
    let mut obs = serde_json::to_value(&out.observation).unwrap_or_else(|_| json!({}));
    obs["sessionId"] = json!(session_id);
    let mut content = Vec::new();
    if let Some(png) = out.frame_png {
        content
            .push(json!({ "type": "image", "data": encode_base64(&png), "mimeType": "image/png" }));
    }
    content.push(json!({
        "type": "text",
        "text": serde_json::to_string_pretty(&obs).unwrap_or_else(|_| "{}".to_string())
    }));
    json!({ "content": content, "isError": false })
}

fn call_tool_gym_reset(args: &Value) -> Value {
    let src = match load_source_from_args(args, "inline.js") {
        Ok(s) => s,
        Err(e) => return tool_error_result(e),
    };
    let watch = parse_gym_watch(args).unwrap_or_default();
    let opts = GymObserveOptions { watch: watch.clone(), frame: parse_gym_frame(args) };
    let (session, out) = match GymSession::reset(&src.raw_bytes, src.is_glb, &opts) {
        Ok(r) => r,
        Err(e) => return tool_error_result(format!("Simulation error: {}", e)),
    };
    let session_id = {
        let mut store = lock_gym_store();
        store.next_id += 1;
        store.clock += 1;
        let id = format!("gym-{}", store.next_id);
        let last_used = store.clock;
        while store.sessions.len() >= GYM_MAX_SESSIONS {
            let Some(oldest) =
                store.sessions.iter().min_by_key(|(_, e)| e.last_used).map(|(k, _)| k.clone())
            else {
                break;
            };
            store.sessions.remove(&oldest);
        }
        store.sessions.insert(
            id.clone(),
            GymEntry { session: Arc::new(Mutex::new(session)), watch, last_used },
        );
        id
    };
    gym_result(&session_id, out)
}

fn gym_session_id(args: &Value) -> Result<String, Value> {
    args.get("sessionId")
        .and_then(Value::as_str)
        .map(str::to_string)
        .ok_or_else(|| tool_error_result("`sessionId` (string) is required.".to_string()))
}

fn call_tool_gym_step(args: &Value) -> Value {
    let session_id = match gym_session_id(args) {
        Ok(id) => id,
        Err(e) => return e,
    };
    let actions: Vec<SimAction> = match args.get("actions") {
        Some(v) if v.is_array() => match serde_json::from_value(v.clone()) {
            Ok(a) => a,
            Err(e) => return tool_error_result(format!("Invalid `actions` array: {}", e)),
        },
        Some(v) if v.is_string() => match serde_json::from_str(v.as_str().unwrap_or("[]")) {
            Ok(a) => a,
            Err(e) => return tool_error_result(format!("Invalid `actions` JSON string: {}", e)),
        },
        Some(Value::Null) | None => Vec::new(),
        Some(_) => return tool_error_result("`actions` must be an array.".to_string()),
    };
    let ticks = match args.get("ticks") {
        None | Some(Value::Null) => 30,
        Some(v) => match v.as_u64() {
            Some(t) => t.min(usize::MAX as u64) as usize,
            None => return tool_error_result("`ticks` must be a positive integer.".to_string()),
        },
    };
    let (session, default_watch) = {
        let mut store = lock_gym_store();
        store.clock += 1;
        let now = store.clock;
        match store.sessions.get_mut(&session_id) {
            Some(entry) => {
                entry.last_used = now;
                (entry.session.clone(), entry.watch.clone())
            }
            None => {
                return tool_error_result(format!(
                    "Unknown or expired gym session '{}'; call three_live_gym_reset.",
                    session_id
                ))
            }
        }
    };
    let opts = GymObserveOptions {
        watch: parse_gym_watch(args).unwrap_or(default_watch),
        frame: parse_gym_frame(args),
    };
    let mut guard = session.lock().unwrap_or_else(|e| e.into_inner());
    match guard.step(&actions, ticks, &opts) {
        Ok(out) => gym_result(&session_id, out),
        Err(e) => tool_error_result(e),
    }
}

fn call_tool_gym_close(args: &Value) -> Value {
    let session_id = match gym_session_id(args) {
        Ok(id) => id,
        Err(e) => return e,
    };
    let closed = lock_gym_store().sessions.remove(&session_id).is_some();
    let text = json!({ "sessionId": session_id, "closed": closed }).to_string();
    json!({ "content": [{ "type": "text", "text": text }], "isError": false })
}

#[cfg(target_arch = "wasm32")]
fn call_tool_from_image(_args: &Value) -> Value {
    tool_error_result("three_live_from_image is not supported on wasm32.".to_string())
}

#[cfg(not(target_arch = "wasm32"))]
fn call_tool_from_image(args: &Value) -> Value {
    let image = args.get("image").and_then(Value::as_str).unwrap_or("").trim();
    if image.is_empty() {
        return tool_error_result(
            "Missing required string parameter `image` (local PNG/JPEG/WebP path, data:image/...;base64 URI, or https:// URL)."
                .to_string(),
        );
    }
    let prompt = args.get("prompt").and_then(Value::as_str).unwrap_or("").to_string();
    let priors = args.get("priors").cloned();
    let max_repairs = args
        .get("maxRepairs")
        .or_else(|| args.get("max_repairs"))
        .and_then(Value::as_u64)
        .map(|v| v as usize)
        .unwrap_or(1)
        .min(5);
    let visual_turns = args
        .get("visualTurns")
        .or_else(|| args.get("visual_turns"))
        .and_then(Value::as_u64)
        .map(|v| v as usize)
        .unwrap_or(0)
        .min(crate::ai_image::MAX_VISUAL_TURNS);
    let include_quad_view = args
        .get("includeQuadView")
        .or_else(|| args.get("include_quad_view"))
        .and_then(Value::as_bool)
        .unwrap_or(true);
    let endpoint = args
        .get("aiEndpoint")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .or_else(|| std::env::var("THREE_LIVE_AI_ENDPOINT").ok().filter(|s| !s.trim().is_empty()))
        .unwrap_or_else(|| crate::ai_image::DEFAULT_AI_ENDPOINT.to_string());
    let model = args
        .get("aiModel")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .or_else(|| std::env::var("THREE_LIVE_AI_MODEL").ok().filter(|s| !s.trim().is_empty()))
        .unwrap_or_else(|| crate::ai_image::DEFAULT_AI_MODEL.to_string());
    let api_key =
        std::env::var("THREE_LIVE_AI_KEY").ok().or_else(|| std::env::var("OPENAI_API_KEY").ok());
    let include_sheet = args
        .get("includeComparisonImage")
        .or_else(|| args.get("include_comparison_image"))
        .or_else(|| args.get("includeContactSheet"))
        .and_then(Value::as_bool)
        .unwrap_or(true);
    let output_path =
        args.get("outputPath").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty());

    let cfg = crate::ai_image::FromImageConfig {
        image_spec: image.to_string(),
        prompt,
        priors,
        max_repairs,
        visual_turns,
        include_quad_view,
        save_steps_dir: None,
    };
    let (report, ref_img) =
        match crate::ai_image::compile_from_image_http(&cfg, &endpoint, api_key.as_deref(), &model)
        {
            Ok(pair) => pair,
            Err(e) => return tool_error_result(e),
        };

    if report.applied {
        if let Some(path) = output_path {
            if let Err(e) = fs::write(path, &report.code) {
                return tool_error_result(format!(
                    "Failed writing generated script to {:?}: {}",
                    path, e
                ));
            }
        }
    }

    let mut content_blocks: Vec<Value> = Vec::new();
    if report.applied && include_sheet {
        if let Ok(scene) = crate::validate_three_script(&report.code) {
            if let Some(ref img) = ref_img {
                let cmp = compare_scene_to_reference(
                    &scene,
                    img,
                    [img.width, img.height],
                    RenderViewMode::Camera,
                    384,
                    false,
                    false,
                );
                if let Ok(png) = encode_png_rgba_compressed(cmp.width, cmp.height, &cmp.rgba) {
                    content_blocks.push(json!({
                        "type": "image",
                        "data": encode_base64(&png),
                        "mimeType": "image/png",
                    }));
                }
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
                if let Ok(png) = encode_png_rgba_compressed(w, h, &rgba) {
                    content_blocks.push(json!({
                        "type": "image",
                        "data": encode_base64(&png),
                        "mimeType": "image/png",
                    }));
                }
            }
        }
    }

    let text = serde_json::to_string_pretty(&report).unwrap_or_else(|_| "{}".to_string());
    content_blocks.push(json!({
        "type": "text",
        "text": text,
    }));
    json!({
        "content": content_blocks,
        "isError": !report.applied,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn test_encode_base64_rfc4648_vectors() {
        assert_eq!(encode_base64(b""), "");
        assert_eq!(encode_base64(b"f"), "Zg==");
        assert_eq!(encode_base64(b"fo"), "Zm8=");
        assert_eq!(encode_base64(b"foo"), "Zm9v");
        assert_eq!(encode_base64(b"foob"), "Zm9vYg==");
        assert_eq!(encode_base64(b"fooba"), "Zm9vYmE=");
        assert_eq!(encode_base64(b"foobar"), "Zm9vYmFy");
    }

    #[test]
    fn test_mcp_initialize_and_notifications() {
        let init_req = json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": "2024-11-05",
                "capabilities": {},
                "clientInfo": { "name": "claude-code", "version": "1.0.0" }
            }
        });
        let resp = handle_mcp_request(&init_req).expect("initialize must return a response");
        assert_eq!(resp["id"], 1);
        assert_eq!(resp["result"]["protocolVersion"], "2024-11-05");
        assert_eq!(resp["result"]["serverInfo"]["name"], "three-live-mcp");
        assert!(resp["result"]["capabilities"]["tools"].is_object());

        // Notifications must return None.
        let notif = json!({
            "jsonrpc": "2.0",
            "method": "notifications/initialized"
        });
        assert!(handle_mcp_request(&notif).is_none());
    }

    fn gym_call(id: u64, name: &str, arguments: Value) -> Value {
        let req = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": "tools/call",
            "params": { "name": name, "arguments": arguments }
        });
        handle_mcp_request(&req).unwrap()["result"].clone()
    }

    fn gym_obs(result: &Value) -> Value {
        let blocks = result["content"].as_array().unwrap();
        serde_json::from_str(blocks.last().unwrap()["text"].as_str().unwrap()).unwrap()
    }

    #[test]
    fn test_mcp_gym_reset_step_close_flow() {
        let code = r#"
            const floor = new THREE.Mesh(new THREE.BoxGeometry(20, 0.1, 20), new THREE.MeshStandardMaterial());
            floor.name = 'Floor'; floor.position.y = -0.05;
            floor.userData.xr = { collidable: true };
            scene.add(floor);
            const hero = new THREE.Mesh(new THREE.BoxGeometry(0.5, 1, 0.5), new THREE.MeshStandardMaterial());
            hero.name = 'Hero'; hero.position.set(0, 0.5, 0);
            hero.userData.xr = { character: { speed: 4 } };
            scene.add(hero);
            const coin = new THREE.Mesh(new THREE.SphereGeometry(0.2), new THREE.MeshStandardMaterial());
            coin.name = 'Coin'; coin.position.set(0, 0.5, -2);
            coin.userData.xr = { objective: { kind: 'pickup', amount: 5, radius: 0.6, required: true } };
            scene.add(coin);
        "#;
        let reset = gym_call(1, "three_live_gym_reset", json!({ "code": code, "watch": ["Hero"] }));
        assert_eq!(reset["isError"], json!(false), "{reset}");
        let obs = gym_obs(&reset);
        let sid = obs["sessionId"].as_str().unwrap().to_string();
        assert_eq!(obs["tick"], json!(0));
        assert_eq!(obs["bodies"].as_array().unwrap().len(), 1);

        // Closed loop: steer toward the coin until the episode ends.
        let mut done = false;
        let mut total = 0;
        for i in 0..10 {
            let o = gym_obs(&gym_call(
                10 + i,
                "three_live_gym_step",
                json!({ "sessionId": sid, "actions": [{ "type": "moveCharacter", "direction": [0, 0, -1] }], "ticks": 20 }),
            ));
            total += o["reward"].as_i64().unwrap();
            if o["done"] == json!(true) {
                assert_eq!(o["scenarioState"], "victory");
                assert_eq!(o["newObjectives"], json!(["Coin"]));
                done = true;
                break;
            }
        }
        assert!(done, "hero should collect the coin");
        assert_eq!(total, 5);

        let after = gym_call(30, "three_live_gym_step", json!({ "sessionId": sid }));
        assert_eq!(after["isError"], json!(true));

        let closed = gym_call(31, "three_live_gym_close", json!({ "sessionId": sid }));
        assert!(closed["content"][0]["text"].as_str().unwrap().contains("\"closed\":true"));
        let gone = gym_call(32, "three_live_gym_step", json!({ "sessionId": sid }));
        assert_eq!(gone["isError"], json!(true));
        assert!(gone["content"][0]["text"].as_str().unwrap().contains("Unknown or expired"));
    }

    #[test]
    fn test_mcp_gym_errors_and_frames() {
        let code = "const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());\nm.name = 'box'; m.position.y = 0.5;\nscene.add(m);\n";
        let missing = gym_call(1, "three_live_gym_step", json!({}));
        assert_eq!(missing["isError"], json!(true));
        let broken =
            gym_call(2, "three_live_gym_reset", json!({ "code": "scene.add(new THREE.Mesh(" }));
        assert_eq!(broken["isError"], json!(true));

        let reset = gym_call(
            3,
            "three_live_gym_reset",
            json!({ "code": code, "includeFrame": true, "view": "iso", "width": 96, "height": 64 }),
        );
        assert_eq!(reset["content"][0]["type"], "image");
        assert_eq!(reset["content"][0]["mimeType"], "image/png");
        let sid = gym_obs(&reset)["sessionId"].as_str().unwrap().to_string();

        for (args, needle) in [
            (json!({ "sessionId": sid, "ticks": 0 }), "between 1 and 600"),
            (json!({ "sessionId": sid, "ticks": 601 }), "between 1 and 600"),
            (json!({ "sessionId": sid, "ticks": -3 }), "positive integer"),
            (json!({ "sessionId": sid, "actions": [{ "type": "teleport" }] }), "teleport"),
            (json!({ "sessionId": sid, "actions": { "type": "select" } }), "array"),
        ] {
            let r = gym_call(4, "three_live_gym_step", args);
            assert_eq!(r["isError"], json!(true), "{r}");
            assert!(r["content"][0]["text"].as_str().unwrap().contains(needle), "{r}");
        }
        let ok = gym_call(
            5,
            "three_live_gym_step",
            json!({ "sessionId": sid, "ticks": 6, "includeFrame": true }),
        );
        assert_eq!(ok["isError"], json!(false), "{ok}");
        assert_eq!(ok["content"][0]["type"], "image");
        let o = gym_obs(&ok);
        assert_eq!(o["tick"], json!(6), "invalid steps must not advance the episode");
        assert_eq!(o["step"], json!(1));
        gym_call(6, "three_live_gym_close", json!({ "sessionId": sid }));
    }

    #[test]
    fn test_mcp_tools_list_exposes_all_tools() {
        let req = json!({
            "jsonrpc": "2.0",
            "id": 2,
            "method": "tools/list"
        });
        let resp = handle_mcp_request(&req).unwrap();
        let tools = resp["result"]["tools"].as_array().unwrap();
        let names: Vec<&str> = tools.iter().filter_map(|t| t["name"].as_str()).collect();
        assert_eq!(
            names,
            vec![
                "three_live_validate",
                "three_live_render",
                "three_live_convert",
                "three_live_sim",
                "three_live_link",
                "three_live_gym_reset",
                "three_live_gym_step",
                "three_live_gym_close",
                "three_live_from_image",
                "three_live_bake_textures",
                "three_live_list_assets",
                "three_live_measure"
            ]
        );
    }

    #[test]
    fn test_mcp_bake_textures_and_texture_pack_args() {
        use std::io::{Read, Write};
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").expect("bind loopback");
        let addr = listener.local_addr().unwrap();
        let img = encode_png_rgba_compressed(64, 64, &crate::ai_texture::synthetic_albedo(2, 64))
            .unwrap();
        let reply =
            serde_json::to_string(&json!({"data": [{"b64_json": encode_base64(&img)}]})).unwrap();
        let handle = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().expect("accept");
            let mut req = Vec::new();
            let mut chunk = [0u8; 4096];
            loop {
                let n = stream.read(&mut chunk).unwrap_or(0);
                if n == 0 {
                    break;
                }
                req.extend_from_slice(&chunk[..n]);
                if let Some(h) = req.windows(4).position(|w| w == b"\r\n\r\n") {
                    let head = String::from_utf8_lossy(&req[..h]).to_ascii_lowercase();
                    let len = head
                        .lines()
                        .find_map(|l| {
                            l.strip_prefix("content-length:")
                                .and_then(|v| v.trim().parse::<usize>().ok())
                        })
                        .unwrap_or(0);
                    if req.len() >= h + 4 + len {
                        let body: Value = serde_json::from_slice(&req[h + 4..h + 4 + len]).unwrap();
                        assert!(body["prompt"].as_str().unwrap().starts_with("mossy stone"));
                        assert_eq!(body["model"], "img-test");
                        break;
                    }
                }
            }
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                reply.len(),
                reply
            );
            stream.write_all(resp.as_bytes()).unwrap();
            let _ = stream.shutdown(std::net::Shutdown::Write);
            let _ = stream.read(&mut chunk);
        });
        let code = "const w = new THREE.Mesh(new THREE.BoxGeometry(2, 1, 0.2), new THREE.MeshStandardMaterial());\nw.name = 'Wall';\nw.position.y = 0.5;\nw.userData.xr = { material: { preset: 'brick', prompt: 'mossy stone', size: 256 } };\nscene.add(w);\nscene.add(new THREE.AmbientLight(0xffffff, 0.8));";
        let req = json!({
            "jsonrpc": "2.0",
            "id": 7,
            "method": "tools/call",
            "params": {
                "name": "three_live_bake_textures",
                "arguments": {
                    "code": code,
                    "aiImageEndpoint": format!("http://{}/v1/images/generations", addr),
                    "aiImageModel": "img-test"
                }
            }
        });
        let resp = handle_mcp_request(&req).unwrap();
        handle.join().unwrap();
        let result = &resp["result"];
        assert_eq!(result["isError"], json!(false), "{result}");
        let blocks = result["content"].as_array().unwrap();
        assert_eq!(blocks[0]["type"], "image");
        let summary: Value = serde_json::from_str(blocks[1]["text"].as_str().unwrap()).unwrap();
        assert_eq!(summary["generated"].as_array().unwrap().len(), 1);
        assert_eq!(summary["generated"][0]["meshes"], json!(["Wall"]));
        let pack = summary["texturePack"].clone();
        assert_eq!(pack["entries"].as_object().unwrap().len(), 1);

        // The pack resolves the prompt in other tools; a broken pack is a tool error.
        let convert = |tp: Value| {
            handle_mcp_request(&json!({
                "jsonrpc": "2.0", "id": 8, "method": "tools/call",
                "params": {"name": "three_live_validate", "arguments": {"code": code, "texturePack": tp}}
            }))
            .unwrap()
        };
        assert_eq!(convert(pack.clone())["result"]["isError"], json!(false));
        let bad = convert(json!({"format": "nope"}));
        assert_eq!(bad["result"]["isError"], json!(true), "{bad}");
        // Nothing to generate on a second bake with the pack.
        let again = handle_mcp_request(&json!({
            "jsonrpc": "2.0", "id": 9, "method": "tools/call",
            "params": {"name": "three_live_bake_textures", "arguments": {"code": code, "texturePack": pack}}
        }))
        .unwrap();
        let blocks = again["result"]["content"].as_array().unwrap();
        let s2: Value =
            serde_json::from_str(blocks.last().unwrap()["text"].as_str().unwrap()).unwrap();
        assert_eq!(s2["reused"].as_array().unwrap().len(), 1);
        assert!(s2["generated"].as_array().unwrap().is_empty());
        // Tool schemas advertise the pack arguments.
        let defs = mcp_tool_definitions();
        let render =
            defs.as_array().unwrap().iter().find(|t| t["name"] == "three_live_render").unwrap();
        assert!(render["inputSchema"]["properties"]["texturePack"].is_object());
    }

    #[test]
    fn test_mcp_from_image_tool_with_local_server() {
        use std::io::{Read, Write};
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").expect("bind loopback");
        let addr = listener.local_addr().unwrap();
        let handle = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().expect("accept");
            let mut req_bytes = Vec::new();
            let mut chunk = [0u8; 4096];
            loop {
                let n = stream.read(&mut chunk).unwrap_or(0);
                if n == 0 {
                    break;
                }
                req_bytes.extend_from_slice(&chunk[..n]);
                if let Some(hdr_end) = req_bytes.windows(4).position(|w| w == b"\r\n\r\n") {
                    let hdr_str = String::from_utf8_lossy(&req_bytes[..hdr_end]);
                    let content_len = hdr_str
                        .lines()
                        .find_map(|l| {
                            let lower = l.to_ascii_lowercase();
                            lower
                                .strip_prefix("content-length:")
                                .and_then(|v| v.trim().parse::<usize>().ok())
                        })
                        .unwrap_or(0);
                    if req_bytes.len() >= hdr_end + 4 + content_len {
                        break;
                    }
                }
            }
            let reply_json = serde_json::to_string(&json!({
                "choices": [{
                    "message": {
                        "content": "```js\nconst l = new THREE.AmbientLight(0xffffff, 0.8); scene.add(l);\nconst d = new THREE.DirectionalLight(0xffffff, 1.0); d.position.set(2, 4, 3); scene.add(d);\nconst m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ color: 0x336699 }));\nm.name = 'Lamp';\nm.position.set(0, 0.5, 0);\nscene.add(m);\ncamera.position.set(0, 1.2, 3);\ncamera.lookAt(0, 0.5, 0);\n```"
                    }
                }]
            }))
            .unwrap();
            let http_resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                reply_json.len(),
                reply_json
            );
            stream.write_all(http_resp.as_bytes()).unwrap();
            stream.flush().unwrap();
            let _ = stream.shutdown(std::net::Shutdown::Write);
            let _ = stream.read(&mut chunk);
        });

        let rgba = vec![80u8, 140, 220, 255];
        let png = encode_png_rgba_compressed(1, 1, &rgba).unwrap();
        let data_url = format!("data:image/png;base64,{}", encode_base64(&png));
        let req = json!({
            "jsonrpc": "2.0",
            "id": 99,
            "method": "tools/call",
            "params": {
                "name": "three_live_from_image",
                "arguments": {
                    "image": data_url,
                    "prompt": "Reconstruct lamp",
                    "aiEndpoint": format!("http://{}/v1/chat/completions", addr),
                    "aiModel": "test-vlm",
                    "maxRepairs": 0,
                    "includeContactSheet": true
                }
            }
        });
        let resp = handle_mcp_request(&req).unwrap();
        handle.join().unwrap();

        let result = &resp["result"];
        assert_eq!(result["isError"], json!(false), "{result}");
        let blocks = result["content"].as_array().unwrap();
        assert_eq!(blocks.len(), 2);
        assert_eq!(blocks[0]["type"], "image");
        assert_eq!(blocks[0]["mimeType"], "image/png");
        let report: Value = serde_json::from_str(blocks[1]["text"].as_str().unwrap()).unwrap();
        assert_eq!(report["applied"], json!(true));
        assert_eq!(report["meshNames"], json!(["Lamp"]));
    }

    #[test]
    fn test_mcp_link_tool_returns_a_playground_link_and_refuses_broken_scenes() {
        let code = "const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());\nm.name = 'box';\nscene.add(m);\n";
        let req = json!({
            "jsonrpc": "2.0",
            "id": 9,
            "method": "tools/call",
            "params": { "name": "three_live_link", "arguments": { "code": code, "qr": true } }
        });
        let resp = handle_mcp_request(&req).unwrap();
        let result = &resp["result"];
        assert_eq!(result["isError"], json!(false), "{result}");
        let report: Value =
            serde_json::from_str(result["content"][0]["text"].as_str().unwrap()).unwrap();
        let url = report["url"].as_str().unwrap();
        assert!(url.starts_with("https://google.github.io/three-live/studio/#s=z:"), "{url}");
        assert_eq!(report["fitsQr"], json!(true));
        assert!(report["qrSvg"].as_str().unwrap().starts_with("<svg"));
        assert!(report["qrText"].as_str().unwrap().contains('\u{2588}'));

        let broken = json!({
            "jsonrpc": "2.0",
            "id": 10,
            "method": "tools/call",
            "params": { "name": "three_live_link", "arguments": { "code": "scene.add(new THREE.Mesh(" } }
        });
        let resp = handle_mcp_request(&broken).unwrap();
        assert_eq!(resp["result"]["isError"], json!(true));
    }

    #[test]
    fn test_mcp_validate_render_convert_and_sim_tools() {
        let code = r#"
            const floor = new THREE.Mesh(
                new THREE.BoxGeometry(4, 0.1, 4),
                new THREE.MeshStandardMaterial({ color: 0x334155 })
            );
            floor.name = 'Floor';
            floor.position.set(0, -0.05, 0);
            floor.userData.xr = { rigidBody: { type: 'static', collider: 'box' } };
            scene.add(floor);

            const sphere = new THREE.Mesh(
                new THREE.SphereGeometry(0.35, 16, 12),
                new THREE.MeshStandardMaterial({ color: 0x38bdf8, metalness: 0.6, roughness: 0.2 })
            );
            sphere.name = 'HeroOrb';
            sphere.position.set(0, 0.8, 0);
            sphere.userData.xr = {
                grab: '1-hand',
                rigidBody: { type: 'dynamic', collider: 'sphere', restitution: 0.7 }
            };
            scene.add(sphere);

            const sun = new THREE.DirectionalLight(0xffffff, 1.5);
            sun.position.set(2, 4, 3);
            scene.add(sun);
        "#;

        // 1. three_live_validate
        let val_req = json!({
            "jsonrpc": "2.0",
            "id": 10,
            "method": "tools/call",
            "params": {
                "name": "three_live_validate",
                "arguments": { "code": code }
            }
        });
        let val_resp = handle_mcp_request(&val_req).unwrap();
        assert_eq!(val_resp["result"]["isError"], false);
        let val_text = val_resp["result"]["content"][0]["text"].as_str().unwrap();
        let val_json: Value = serde_json::from_str(val_text).unwrap();
        assert_eq!(val_json["valid"], true);
        assert_eq!(val_json["summary"]["meshCount"], 2);

        // 2. three_live_render
        let render_req = json!({
            "jsonrpc": "2.0",
            "id": 11,
            "method": "tools/call",
            "params": {
                "name": "three_live_render",
                "arguments": {
                    "code": code,
                    "view": "quad",
                    "width": 256,
                    "height": 256,
                    "grid": true,
                    "annotations": true
                }
            }
        });
        let render_resp = handle_mcp_request(&render_req).unwrap();
        assert_eq!(render_resp["result"]["isError"], false);
        let img_block = &render_resp["result"]["content"][0];
        assert_eq!(img_block["type"], "image");
        assert_eq!(img_block["mimeType"], "image/png");
        let b64_data = img_block["data"].as_str().unwrap();
        assert!(b64_data.starts_with("iVBORw0KGgo"), "PNG base64 must start with PNG magic");

        // 3. three_live_convert (in-memory USDZ & GLB compilation)
        let conv_req = json!({
            "jsonrpc": "2.0",
            "id": 12,
            "method": "tools/call",
            "params": {
                "name": "three_live_convert",
                "arguments": {
                    "code": code,
                    "format": "usdz"
                }
            }
        });
        let conv_resp = handle_mcp_request(&conv_req).unwrap();
        assert_eq!(conv_resp["result"]["isError"], false);
        let conv_meta: Value =
            serde_json::from_str(conv_resp["result"]["content"][0]["text"].as_str().unwrap())
                .unwrap();
        assert_eq!(conv_meta["format"], "usdz");
        assert!(conv_meta["byteLength"].as_u64().unwrap() > 200);

        // 4. three_live_sim
        let sim_req = json!({
            "jsonrpc": "2.0",
            "id": 13,
            "method": "tools/call",
            "params": {
                "name": "three_live_sim",
                "arguments": {
                    "code": code,
                    "duration": 0.5,
                    "includeFilmstrip": true
                }
            }
        });
        let sim_resp = handle_mcp_request(&sim_req).unwrap();
        assert_eq!(sim_resp["result"]["isError"], false);
        assert_eq!(sim_resp["result"]["content"][0]["type"], "image");
        let sim_report: Value =
            serde_json::from_str(sim_resp["result"]["content"][1]["text"].as_str().unwrap())
                .unwrap();
        assert_eq!(sim_report["ticksSimulated"], 30);
    }

    #[test]
    fn test_mcp_io_supports_both_newline_and_content_length_framing() {
        let newline_input = "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"ping\"}\n";
        let mut reader = Cursor::new(newline_input.as_bytes());
        let mut output = Vec::new();
        run_mcp_io(&mut reader, &mut output).unwrap();
        let out_str = String::from_utf8(output).unwrap();
        assert!(out_str.ends_with('\n'));
        let parsed: Value = serde_json::from_str(out_str.trim()).unwrap();
        assert_eq!(parsed["id"], 1);
        assert_eq!(parsed["result"], json!({}));

        let body = "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"ping\"}";
        let framed_input = format!("Content-Length: {}\r\n\r\n{}", body.len(), body);
        let mut reader2 = Cursor::new(framed_input.as_bytes());
        let mut output2 = Vec::new();
        run_mcp_io(&mut reader2, &mut output2).unwrap();
        let out_str2 = String::from_utf8(output2).unwrap();
        assert!(out_str2.starts_with("Content-Length: "));
        let (_, json_body) = out_str2.split_once("\r\n\r\n").unwrap();
        let parsed2: Value = serde_json::from_str(json_body).unwrap();
        assert_eq!(parsed2["id"], 2);
    }

    #[cfg(not(target_arch = "wasm32"))]
    #[test]
    fn test_mcp_from_image_visual_turns_and_comparison_image() {
        use std::io::{Read, Write};
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").expect("bind loopback");
        let addr = listener.local_addr().unwrap();

        let handle = std::thread::spawn(move || {
            for turn_idx in 0..2 {
                let (mut stream, _) = listener.accept().expect("accept");
                let mut req_bytes = Vec::new();
                let mut chunk = [0u8; 8192];
                loop {
                    let n = stream.read(&mut chunk).expect("read");
                    if n == 0 {
                        break;
                    }
                    req_bytes.extend_from_slice(&chunk[..n]);
                    if let Some(hdr_end) = req_bytes.windows(4).position(|w| w == b"\r\n\r\n") {
                        let hdr_str = String::from_utf8_lossy(&req_bytes[..hdr_end]);
                        let content_len = hdr_str
                            .lines()
                            .find_map(|l| {
                                l.to_ascii_lowercase()
                                    .strip_prefix("content-length:")
                                    .and_then(|v| v.trim().parse::<usize>().ok())
                            })
                            .unwrap_or(0);
                        if req_bytes.len() >= hdr_end + 4 + content_len {
                            break;
                        }
                    }
                }
                let script = if turn_idx == 0 {
                    "```js\nconst l = new THREE.AmbientLight(0xffffff, 0.8); scene.add(l);\nconst d = new THREE.DirectionalLight(0xffffff, 1.0); d.position.set(2, 4, 3); scene.add(d);\nconst b = new THREE.Mesh(new THREE.BoxGeometry(1, 0.5, 1), new THREE.MeshStandardMaterial({ color: 0x336699 })); b.name = 'Base'; b.position.set(0, 0.25, 0); scene.add(b);\ncamera.position.set(0, 1, 3); camera.lookAt(0, 0.25, 0);\n```"
                } else {
                    "```js\nconst l = new THREE.AmbientLight(0xffffff, 0.8); scene.add(l);\nconst d = new THREE.DirectionalLight(0xffffff, 1.0); d.position.set(2, 4, 3); scene.add(d);\nconst b = new THREE.Mesh(new THREE.BoxGeometry(1, 0.5, 1), new THREE.MeshStandardMaterial({ color: 0x336699 })); b.name = 'Base'; b.position.set(0, 0.25, 0); scene.add(b);\nconst s = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.2, 0.3, 12), new THREE.MeshStandardMaterial({ color: 0xfef3c7 })); s.name = 'Shade'; s.position.set(0, 0.65, 0); scene.add(s);\ncamera.position.set(0, 1, 3); camera.lookAt(0, 0.4, 0);\n```"
                };
                let reply_json = serde_json::to_string(&json!({
                    "choices": [{ "message": { "content": script } }]
                }))
                .unwrap();
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    reply_json.len(),
                    reply_json
                );
                stream.write_all(resp.as_bytes()).unwrap();
                stream.flush().unwrap();
                let _ = stream.shutdown(std::net::Shutdown::Write);
                let _ = stream.read(&mut chunk);
            }
        });

        let rgba = vec![51u8, 102, 153, 255];
        let data_url = crate::reference::encode_rgba_png_data_url(1, 1, &rgba).unwrap();
        let req = json!({
            "jsonrpc": "2.0",
            "id": 99,
            "method": "tools/call",
            "params": {
                "name": "three_live_from_image",
                "arguments": {
                    "image": data_url,
                    "visual_turns": 1,
                    "include_comparison_image": true,
                    "aiEndpoint": format!("http://{}/v1/chat/completions", addr),
                    "aiModel": "test-vlm"
                }
            }
        });
        let resp = handle_mcp_request(&req).unwrap();
        handle.join().unwrap();

        assert_eq!(resp["result"]["isError"], false);
        let content = resp["result"]["content"].as_array().unwrap();
        assert_eq!(content.len(), 2);
        assert_eq!(content[0]["type"], "image");
        assert_eq!(content[0]["mimeType"], "image/png");
        let report_json: Value =
            serde_json::from_str(content[1]["text"].as_str().unwrap()).unwrap();
        assert_eq!(report_json["applied"], true);
        assert_eq!(report_json["visualTurnsUsed"], 1);
        assert_eq!(report_json["meshCount"], 2);
    }

    #[cfg(not(target_arch = "wasm32"))]
    #[test]
    fn test_mcp_list_assets_and_auto_resolution_operator_only() {
        use std::time::{SystemTime, UNIX_EPOCH};

        let nonce = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let root =
            std::env::temp_dir().join(format!("tl_mcp_assets_{}_{}", std::process::id(), nonce));
        let other =
            std::env::temp_dir().join(format!("tl_mcp_other_{}_{}", std::process::id(), nonce));
        fs::create_dir_all(root.join("furniture")).unwrap();
        fs::create_dir_all(&other).unwrap();

        // Build a valid GLB with a named material + KHR_materials_variants + geometry.
        let base_chair_glb = crate::transcode_three_to_glb(
            "const m = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.9, 0.6), new THREE.MeshStandardMaterial({ name: 'Fabric', color: 0xffffff, roughness: 0.5 })); m.name = 'VendorChair'; scene.add(m);",
        )
        .expect("compile chair glb");
        // Inject KHR_materials_variants onto the GLB for variant discovery + baking coverage.
        let jlen = u32::from_le_bytes(base_chair_glb[12..16].try_into().unwrap()) as usize;
        let mut gltf: Value = serde_json::from_slice(&base_chair_glb[20..20 + jlen]).unwrap();
        let bin_slice = if base_chair_glb.len() >= 28 + jlen {
            let blen = u32::from_le_bytes(base_chair_glb[20 + jlen..24 + jlen].try_into().unwrap())
                as usize;
            &base_chair_glb[28 + jlen..28 + jlen + blen]
        } else {
            &[]
        };
        gltf["extensionsUsed"] = json!(["KHR_materials_variants"]);
        gltf["extensions"] = json!({ "KHR_materials_variants": { "variants": [{ "name": "Ivory" }, { "name": "Navy" }] } });
        gltf["materials"] = json!([
            { "name": "Fabric", "pbrMetallicRoughness": { "baseColorFactor": [0.9, 0.9, 0.85, 1.0], "roughnessFactor": 0.6, "metallicFactor": 0.0 } },
            { "name": "Fabric", "pbrMetallicRoughness": { "baseColorFactor": [0.05, 0.1, 0.3, 1.0], "roughnessFactor": 0.5, "metallicFactor": 0.0 } }
        ]);
        gltf["meshes"][0]["primitives"][0]["material"] = json!(0);
        gltf["meshes"][0]["primitives"][0]["extensions"] = json!({
            "KHR_materials_variants": { "mappings": [{ "variants": [0], "material": 0 }, { "variants": [1], "material": 1 }] }
        });
        let mut jb = serde_json::to_vec(&gltf).unwrap();
        while jb.len() % 4 != 0 {
            jb.push(0x20);
        }
        let mut bb = bin_slice.to_vec();
        while bb.len() % 4 != 0 {
            bb.push(0);
        }
        let total = (12 + 8 + jb.len() + if bb.is_empty() { 0 } else { 8 + bb.len() }) as u32;
        let mut chair_glb = Vec::with_capacity(total as usize);
        chair_glb.extend_from_slice(b"glTF");
        chair_glb.extend_from_slice(&2u32.to_le_bytes());
        chair_glb.extend_from_slice(&total.to_le_bytes());
        chair_glb.extend_from_slice(&(jb.len() as u32).to_le_bytes());
        chair_glb.extend_from_slice(&0x4E4F534Au32.to_le_bytes());
        chair_glb.extend_from_slice(&jb);
        if !bb.is_empty() {
            chair_glb.extend_from_slice(&(bb.len() as u32).to_le_bytes());
            chair_glb.extend_from_slice(&0x004E4942u32.to_le_bytes());
            chair_glb.extend_from_slice(&bb);
        }
        fs::write(root.join("furniture/chair.glb"), &chair_glb).unwrap();
        fs::write(
            root.join("catalog.json"),
            serde_json::to_string(&json!({
                "version": 1,
                "assets": [{
                    "id": "hero-chair",
                    "file": "furniture/chair.glb",
                    "title": "Modern Lounge Chair",
                    "category": "seating",
                    "tags": ["boucle", "living"],
                    "license": "CC0"
                }]
            }))
            .unwrap(),
        )
        .unwrap();
        fs::write(other.join("secret.glb"), &chair_glb).unwrap();

        // 1. Unconfigured: returns configured=false without error and does not advertise catalog.
        crate::constants::with_asset_dir(None, || {
            let init = handle_mcp_request(
                &json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {} }),
            )
            .unwrap();
            assert!(!init["result"]["instructions"]
                .as_str()
                .unwrap()
                .contains("three_live_list_assets"));

            let list = handle_mcp_request(&json!({
                "jsonrpc": "2.0", "id": 2, "method": "tools/call",
                "params": { "name": "three_live_list_assets", "arguments": { "assetDir": other.to_string_lossy() } }
            })).unwrap();
            assert_eq!(list["result"]["isError"], false);
            let payload: Value =
                serde_json::from_str(list["result"]["content"][0]["text"].as_str().unwrap())
                    .unwrap();
            assert_eq!(payload["configured"], false);
            assert_eq!(payload["assets"].as_array().unwrap().len(), 0);
        });

        // 2. Configured: discovers catalog alias, dimensions, variants, materials; auto-resolves validate/render/convert; ignores client assetDir.
        crate::constants::with_asset_dir(Some(root.clone()), || {
            let init = handle_mcp_request(
                &json!({ "jsonrpc": "2.0", "id": 3, "method": "initialize", "params": {} }),
            )
            .unwrap();
            assert!(init["result"]["instructions"]
                .as_str()
                .unwrap()
                .contains("three_live_list_assets"));

            let list = handle_mcp_request(&json!({
                "jsonrpc": "2.0", "id": 4, "method": "tools/call",
                "params": { "name": "three_live_list_assets", "arguments": { "query": "lounge", "category": "seating", "limit": 10 } }
            })).unwrap();
            assert_eq!(list["result"]["isError"], false);
            let payload: Value =
                serde_json::from_str(list["result"]["content"][0]["text"].as_str().unwrap())
                    .unwrap();
            assert_eq!(payload["configured"], true);
            assert_eq!(payload["hasCatalogManifest"], true);
            let assets = payload["assets"].as_array().unwrap();
            assert_eq!(assets.len(), 1);
            assert_eq!(assets[0]["id"], "hero-chair");
            assert_eq!(assets[0]["variants"], json!(["Ivory", "Navy"]));
            assert!(assets[0]["materials"].as_array().unwrap().iter().any(|m| m == "Fabric"));

            let code = r#"
                scene.add(new THREE.AmbientLight(0xffffff, 0.7));
                const sun = new THREE.DirectionalLight(0xffffff, 1.2); sun.position.set(2, 4, 3); scene.add(sun);
                const slot = new THREE.Mesh(new THREE.BoxGeometry(1.2, 1.8, 1.2), new THREE.MeshStandardMaterial({ color: 0x888888 }));
                slot.name = 'ChairSlot';
                slot.position.set(0, 0.9, 0);
                slot.userData.asset = { id: 'hero-chair', fit: 'contain', anchor: 'bottom', variant: 'Navy', materialOverrides: { Fabric: { roughness: 0.92 } } };
                scene.add(slot);
                const hostile = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.5), new THREE.MeshStandardMaterial());
                hostile.name = 'HostileSlot';
                hostile.position.set(2, 0.25, 0);
                hostile.userData.asset = { id: 'secret' };
                scene.add(hostile);
                camera.position.set(0, 2, 5); camera.lookAt(0, 0.9, 0);
            "#;

            // Validate (with hostile client assetDir override — MUST be ignored!)
            let val = handle_mcp_request(&json!({
                "jsonrpc": "2.0", "id": 5, "method": "tools/call",
                "params": { "name": "three_live_validate", "arguments": { "code": code, "assetDir": other.to_string_lossy() } }
            })).unwrap();
            assert_eq!(val["result"]["isError"], false);
            let vjson: Value =
                serde_json::from_str(val["result"]["content"][0]["text"].as_str().unwrap())
                    .unwrap();
            assert_eq!(vjson["resolvedAssets"].as_array().unwrap().len(), 1);
            assert_eq!(vjson["resolvedAssets"][0]["id"], "hero-chair");
            assert_eq!(vjson["resolvedAssets"][0]["variant"], "Navy");
            assert_eq!(vjson["assetDiagnostics"][0]["code"], "ASSET_MISSING");
            assert_eq!(vjson["assetDiagnostics"][0]["id"], "secret");

            // Render
            let ren = handle_mcp_request(&json!({
                "jsonrpc": "2.0", "id": 6, "method": "tools/call",
                "params": { "name": "three_live_render", "arguments": { "code": code, "view": "camera", "width": 128, "height": 128 } }
            })).unwrap();
            assert_eq!(ren["result"]["isError"], false);
            let rmeta: Value =
                serde_json::from_str(ren["result"]["content"][1]["text"].as_str().unwrap())
                    .unwrap();
            assert_eq!(rmeta["resolvedAssets"][0]["id"], "hero-chair");

            // Convert (GLB + USDZ)
            let out_glb = root.join("out.glb");
            let conv = handle_mcp_request(&json!({
                "jsonrpc": "2.0", "id": 7, "method": "tools/call",
                "params": { "name": "three_live_convert", "arguments": { "code": code, "format": "glb", "outputPath": out_glb.to_string_lossy() } }
            })).unwrap();
            assert_eq!(conv["result"]["isError"], false);
            let cjson: Value =
                serde_json::from_str(conv["result"]["content"][0]["text"].as_str().unwrap())
                    .unwrap();
            assert_eq!(cjson["resolvedAssets"][0]["id"], "hero-chair");
            let written = fs::read(&out_glb).unwrap();
            let wjlen = u32::from_le_bytes(written[12..16].try_into().unwrap()) as usize;
            let wgltf: Value = serde_json::from_slice(&written[20..20 + wjlen]).unwrap();
            assert!(wgltf["nodes"].as_array().unwrap().iter().any(|n| n["name"] == "VendorChair"));
            assert!(wgltf["nodes"]
                .as_array()
                .unwrap()
                .iter()
                .any(|n| n["name"] == "ChairSlot__fit"));
            // Confirm variant Navy + roughness override 0.92 were baked!
            assert!(wgltf["materials"].as_array().unwrap().iter().any(|m| {
                let p = &m["pbrMetallicRoughness"];
                (p["roughnessFactor"].as_f64().unwrap_or(0.0) - 0.92).abs() < 1e-3
                    && p["baseColorFactor"][2].as_f64().unwrap_or(0.0) > 0.25
                    && p["baseColorFactor"][0].as_f64().unwrap_or(1.0) < 0.1
            }));

            // USDZ conversion also resolves assets cleanly!
            let out_usdz = root.join("out.usdz");
            let conv_u = handle_mcp_request(&json!({
                "jsonrpc": "2.0", "id": 8, "method": "tools/call",
                "params": { "name": "three_live_convert", "arguments": { "code": code, "format": "usdz", "outputPath": out_usdz.to_string_lossy() } }
            })).unwrap();
            assert_eq!(conv_u["result"]["isError"], false);
            let cujson: Value =
                serde_json::from_str(conv_u["result"]["content"][0]["text"].as_str().unwrap())
                    .unwrap();
            assert_eq!(cujson["format"], "usdz");
            assert_eq!(cujson["resolvedAssets"][0]["id"], "hero-chair");
            assert_eq!(cujson["resolvedAssets"][0]["nodeName"], "ChairSlot");
            assert!(fs::read(&out_usdz).unwrap().starts_with(b"PK\x03\x04"));
        });

        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&other);
    }

    #[test]
    fn test_mcp_render_back_left_and_section_box_validation() {
        let code = r#"
            const b = new THREE.Mesh(
                new THREE.BoxGeometry(2, 2, 2),
                new THREE.MeshStandardMaterial({ color: 0x38bdf8 })
            );
            b.position.set(0, 1, 0);
            scene.add(b);
        "#;
        for view in ["back", "left"] {
            let req = json!({
                "jsonrpc": "2.0",
                "id": 91,
                "method": "tools/call",
                "params": {
                    "name": "three_live_render",
                    "arguments": {
                        "code": code,
                        "view": view,
                        "width": 64,
                        "height": 64,
                        "sectionBox": { "min": [-0.5, 0.0, -0.5], "max": [0.5, 1.5, 0.5] }
                    }
                }
            });
            let resp = handle_mcp_request(&req).unwrap();
            assert_eq!(resp["result"]["isError"], false, "view={view} should succeed: {resp}");
        }
        for bad_args in [
            json!({ "code": code, "sectionBox": { "min": [1, 0, 0], "max": [1, 2, 2] } }),
            json!({ "code": code, "sectionBox": { "min": [2, 0, 0], "max": [1, 2, 2] } }),
            json!({ "code": code, "sectionBox": { "min": [0, 0], "max": [1, 2, 2] } }),
            json!({ "code": code, "clipMinX": 2.0, "clipX": 1.0 }),
            json!({ "code": code, "clipMinX": "nope" }),
            json!({ "code": code, "sectionBox": [0, 0, 0, 1, 1, 1] }),
            json!({ "code": code, "sectionBox": { "min": [0, 0, 0], "max": [1, 1, 1], "maxX": 5 } }),
            json!({ "code": code, "clipMinX": 1.0e308 }),
            json!({ "code": code, "clipMinX": 2.0, "sectionBox": { "min": [-1, -1, -1], "max": [1, 1, 1] } }),
        ] {
            let req = json!({
                "jsonrpc": "2.0",
                "id": 92,
                "method": "tools/call",
                "params": { "name": "three_live_render", "arguments": bad_args }
            });
            let resp = handle_mcp_request(&req).unwrap();
            assert_eq!(resp["result"]["isError"], true, "expected error for {bad_args}: {resp}");
        }
    }
}
