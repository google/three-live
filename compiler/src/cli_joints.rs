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

//! CLI-only articulated joint posing (`three-live-cli render --joints j1=0.5,j2=-0.3`)
//! for GLB 2.0 files carrying `extras.threeLive.robotics` v1 metadata.
//!
//! Kept private to the `three-live-cli` binary (never compiled into `three_live_compiler`
//! library / `kernels` / mobile / WASM builds) with zero extra crate dependencies.

use serde_json::Value;
use std::collections::{HashMap, HashSet};
use three_live_compiler::SceneGraph;

const MAX_GLTF_JSON_BYTES: usize = 32 * 1024 * 1024;
const MAX_NODES: usize = 65_536;
const MAX_ROBOTS: usize = 1024;
const MAX_JOINTS: usize = 4096;

const TLREC_MAGIC: &[u8; 4] = b"TLRC";
const TLREC_HEADER_BYTES: usize = 16;
const MAX_RECORDING_BYTES: usize = 64 * 1024 * 1024;
const MAX_TLREC_HEADER_BYTES: usize = 4 * 1024 * 1024;
const MAX_TIME_TABLES: usize = 256;
const MAX_BASE_TRACKS: usize = 1024;
const MAX_OBJECT_TRACKS: usize = 1024;
const MAX_SAMPLES_PER_TABLE: usize = 1_000_000;
const MAX_GAPS_PER_TABLE: usize = 65_536;
const MAX_TOTAL_DECODED_VALUES: usize = 8_000_000;
const MAX_SAFE_TIME_NS: u64 = 9_007_199_254_740_991;
const Q_ROS_TO_GLTF_FRONT_Z: [f64; 4] = [-0.5, -0.5, -0.5, 0.5];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum JointKind {
    Fixed,
    Revolute,
    Continuous,
    Prismatic,
}

#[derive(Clone, Debug)]
struct MimicSpec {
    joint: String,
    multiplier: f64,
    offset: f64,
}

#[derive(Clone, Debug)]
struct RobotRootDef {
    id: String,
    node_index: usize,
    source_frame: Option<String>,
    bind_t: [f64; 3],
    bind_q: [f64; 4],
    bind_scale: f64,
}

#[derive(Clone, Debug)]
struct JointDef {
    id: String,
    robot_id: String,
    node_index: usize,
    kind: JointKind,
    axis: [f64; 3],
    lower: Option<f64>,
    upper: Option<f64>,
    default_value: f64,
    explicit_default: bool,
    bind_t: [f64; 3],
    bind_q: [f64; 4],
    bind_scale: f64,
    mimic: Option<MimicSpec>,
}

/// Solved local transform override for one robot root or movable glTF node.
#[derive(Clone, Debug)]
pub(crate) struct NodeLocalOverride {
    pub(crate) node_index: usize,
    pub(crate) translation: [f32; 3],
    pub(crate) rotation: [f32; 4],
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum CliReplayOverallStatus {
    Valid,
    PartialGap,
    AllGap,
    NoData,
}

#[derive(Clone, Debug)]
pub(crate) struct CliReplaySample {
    pub(crate) time_ns: u64,
    pub(crate) overall_status: CliReplayOverallStatus,
    pub(crate) active_gap: Option<(u64, u64)>,
    pub(crate) overrides: Vec<NodeLocalOverride>,
    #[cfg_attr(not(test), allow(dead_code))]
    pub(crate) resolved_joints: Vec<f64>,
}

struct CliSceneObjectNode {
    node_index: usize,
    semantic_id: Option<String>,
    name: String,
    bind_t: [f64; 3],
    bind_q: [f64; 4],
}

struct ParsedCliRobot {
    robots: Vec<RobotRootDef>,
    joints: Vec<JointDef>,
    joint_lookup: HashMap<String, usize>,
    mimic_order: Vec<(usize, usize)>,
    scene_objects: Vec<CliSceneObjectNode>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum CliTimelineGapKind {
    All,
    Partial,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct CliTimelineGap {
    start_ns: u64,
    end_ns: u64,
    kind: CliTimelineGapKind,
}

/// Pre-bound `.tlrec` v1 recording ready for stateless deterministic `O(log N)` CLI frame sampling.
pub(crate) struct BoundCliRecording {
    robot: ParsedCliRobot,
    duration_ns: u64,
    time_tables: Vec<CliTimeTable>,
    joint_tracks: Vec<CliJointTrack>,
    base_pose_tracks: Vec<CliBasePoseTrack>,
    object_tracks: Vec<CliObjectTrack>,
    joint_to_track: Vec<Option<usize>>,
    robot_to_base_track: Vec<Option<usize>>,
    bound_objects: Vec<BoundCliObject>,
    timeline_gaps: Vec<CliTimelineGap>,
}

struct CliTimeTable {
    timestamps_ns: Vec<u64>,
    gap_after: Vec<bool>,
    gaps: Vec<[u64; 2]>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum CliInterp {
    Linear,
    Step,
}

struct CliJointTrack {
    joint_id: String,
    time_table: usize,
    interp: CliInterp,
    values: Vec<f64>,
}

type Pose3d = ([f64; 3], [f64; 4]);

struct CliBasePoseTrack {
    robot_id: String,
    time_table: usize,
    interp: CliInterp,
    poses: Vec<Pose3d>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum CliObjectTrackFrame {
    RosRep103,
    Gltf,
}

struct CliObjectTrack {
    node_id: String,
    frame: CliObjectTrackFrame,
    time_table: usize,
    interp: CliInterp,
    poses: Vec<Pose3d>,
}

struct BoundCliObject {
    node_index: usize,
    track_index: usize,
    default_pose: Pose3d,
}

/// Parses `--joints "j1=0.5,j2=-0.3"` into `(joint_id, value)` pairs.
pub(crate) fn parse_joints_arg(spec: &str) -> Result<Vec<(String, f64)>, String> {
    let trimmed = spec.trim();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }
    let mut out = Vec::new();
    let mut seen_keys = HashSet::new();
    for raw_pair in trimmed.split(',') {
        let pair = raw_pair.trim();
        if pair.is_empty() {
            return Err(format!("--joints contains an empty entry in {spec:?}"));
        }
        let Some((raw_key, raw_val)) = pair.split_once('=') else {
            return Err(format!(
                "--joints entry {pair:?} must have the form <joint_id>=<radians_or_meters>"
            ));
        };
        let key = raw_key.trim();
        let val_str = raw_val.trim();
        if key.is_empty() || val_str.is_empty() {
            return Err(format!(
                "--joints entry {pair:?} must have a non-empty joint id and numeric value"
            ));
        }
        if !seen_keys.insert(key.to_string()) {
            return Err(format!("--joints specifies duplicate joint `{key}`"));
        }
        let val: f64 = val_str.parse().map_err(|_| {
            format!("--joints entry {pair:?}: {val_str:?} is not a valid finite number")
        })?;
        if !val.is_finite() {
            return Err(format!("--joints entry {pair:?}: value must be finite"));
        }
        out.push((key.to_string(), val));
    }
    Ok(out)
}

/// Parses `joints` from an MCP JSON argument (either a comma-separated string or a JSON object
/// mapping joint IDs to finite numeric radians/meters).
fn parse_mcp_joints_value(val: &Value) -> Result<Vec<(String, f64)>, String> {
    if let Some(s) = val.as_str() {
        if s.trim().is_empty() {
            return Err("`joints` string must specify at least one joint override".to_string());
        }
        return parse_joints_arg(s).map_err(|e| e.replace("--joints", "`joints`"));
    }
    let Some(obj) = val.as_object() else {
        return Err("`joints` must be a JSON object or comma-separated string".to_string());
    };
    if obj.is_empty() {
        return Err("`joints` object must specify at least one joint override".to_string());
    }
    let mut out = Vec::with_capacity(obj.len());
    let mut seen = HashSet::with_capacity(obj.len());
    for (raw_k, raw_v) in obj {
        let k = raw_k.trim();
        if k.is_empty() {
            return Err("`joints` contains an empty joint ID".to_string());
        }
        if !seen.insert(k.to_string()) {
            return Err(format!("`joints` specifies duplicate joint `{k}`"));
        }
        let v = raw_v
            .as_f64()
            .filter(|x| x.is_finite())
            .ok_or_else(|| format!("`joints.{k}` must be a finite number"))?;
        out.push((k.to_string(), v));
    }
    Ok(out)
}

/// Lenient pre-check matching `read_glb` for implicit embedded-recording auto-detection so valid
/// non-robotics GLBs (e.g. unaligned `total_len` or out-of-range `scene`) are never rejected when
/// no explicit robotics arguments (`joints`/`recording`/`time`) were provided.
fn glb_declares_embedded_recording_lenient(bytes: &[u8]) -> bool {
    if bytes.len() < 20 || &bytes[0..4] != b"glTF" {
        return false;
    }
    let json_len = u32::from_le_bytes([bytes[12], bytes[13], bytes[14], bytes[15]]) as usize;
    let chunk_type = u32::from_le_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
    if chunk_type != 0x4E4F_534A || json_len == 0 || json_len > MAX_GLTF_JSON_BYTES {
        return false;
    }
    let Some(json_end) = 20usize.checked_add(json_len).filter(|&e| e <= bytes.len()) else {
        return false;
    };
    let Ok(gltf) = serde_json::from_slice::<Value>(&bytes[20..json_end]) else {
        return false;
    };
    let Some(scenes) = gltf.get("scenes").and_then(Value::as_array) else {
        return false;
    };
    if scenes.is_empty() {
        return false;
    }
    let si = gltf
        .get("scene")
        .and_then(Value::as_u64)
        .and_then(|x| usize::try_from(x).ok())
        .filter(|&x| x < scenes.len())
        .unwrap_or(0);
    scenes[si]
        .get("extras")
        .and_then(|e| e.get("threeLive"))
        .and_then(|t| t.get("robotics"))
        .and_then(|r| r.get("recording"))
        .is_some_and(|v| !v.is_null())
}

fn overrides_to_tuples(ovs: &[NodeLocalOverride]) -> Vec<(usize, [f32; 3], [f32; 4])> {
    ovs.iter().map(|o| (o.node_index, o.translation, o.rotation)).collect()
}

fn status_str(status: CliReplayOverallStatus) -> &'static str {
    match status {
        CliReplayOverallStatus::Valid => "valid",
        CliReplayOverallStatus::PartialGap => "partial_gap",
        CliReplayOverallStatus::AllGap => "all_gap",
        CliReplayOverallStatus::NoData => "no_data",
    }
}

fn gap_tag_for_status(status: CliReplayOverallStatus) -> Option<&'static str> {
    match status {
        CliReplayOverallStatus::Valid => None,
        CliReplayOverallStatus::PartialGap => Some("PARTIAL GAP"),
        CliReplayOverallStatus::NoData => Some("NO DATA"),
        CliReplayOverallStatus::AllGap => Some("GAP"),
    }
}

/// CLI-private MCP `three_live_render` pose/recording hook registered by `three-live-cli mcp`.
pub(crate) fn mcp_render_pose_hook(
    req: &three_live_compiler::mcp::McpPoseRequest<'_>,
) -> Result<Option<three_live_compiler::mcp::McpPosePlan>, String> {
    use three_live_compiler::mcp::{McpPoseFrame, McpPosePlan};

    if let Some(jv) = req.joints {
        if !req.is_glb {
            return Err("`joints` is only supported for binary `.glb` robot inputs.".to_string());
        }
        let parsed = parse_mcp_joints_value(jv)?;
        let (gltf, _) = extract_glb_chunks(req.raw_bytes)?;
        let robot = parse_cli_robot(&gltf, true).map_err(|e| e.replace("--joints", "`joints`"))?;
        let ovs = robot
            .solve_with_cli_overrides(&parsed)
            .map_err(|e| e.replace("--joints", "`joints`"))?;
        let count = ovs.len();
        return Ok(Some(McpPosePlan {
            duration_sec: None,
            single_frame_label: None,
            single_frame_gap_tag: None,
            frames: vec![McpPoseFrame {
                time_sec: 0.0,
                overrides: overrides_to_tuples(&ovs),
                gap_tag: None,
            }],
            metadata: serde_json::json!({
                "mode": "joints",
                "overriddenNodes": count,
            }),
        }));
    }

    let bound = if let Some(rec_path) = req.recording_path {
        if !req.is_glb {
            return Err("`recording` is only supported for binary `.glb` robot inputs.".to_string());
        }
        let rec_bytes = read_bounded_recording_file(std::path::Path::new(rec_path))?;
        Some(bind_glb_recording(req.raw_bytes, &rec_bytes)?)
    } else if req.is_glb {
        if req.time_sec.is_none() && !glb_declares_embedded_recording_lenient(req.raw_bytes) {
            None
        } else {
            match bind_embedded_glb_recording(req.raw_bytes)? {
                Some(b) => Some(b),
                None => {
                    if req.time_sec.is_some() {
                        return Err(
                            "`time` requires `recording` (path to `.tlrec`) or a robot `.glb` with an embedded recording."
                                .to_string(),
                        );
                    }
                    None
                }
            }
        }
    } else {
        if req.time_sec.is_some() {
            return Err("`time` requires `recording` (path to `.tlrec`) or a binary robot `.glb`."
                .to_string());
        }
        None
    };

    let Some(rec) = bound else {
        return Ok(None);
    };

    if req.time_sec.is_some() && !req.turntable && req.is_multi_frame {
        return Err(
            "`time` selects a single frozen timestamp and cannot be combined with animated `frames` > 1 / `.gif` output (omit `time` to animate across the recording, or set `turntable: true` to orbit the frozen pose)."
                .to_string(),
        );
    }

    let dur_ns = rec.duration_ns();
    let dur_sec = dur_ns as f64 / 1e9;

    if !req.is_multi_frame || req.time_sec.is_some() {
        let t_ns =
            req.time_sec.map(|s| ((s * 1e9).round().clamp(0.0, dur_ns as f64)) as u64).unwrap_or(0);
        let sample = rec.sample_at(t_ns)?;
        let t_sec = sample.time_ns as f64 / 1e9;
        let gap_tag = gap_tag_for_status(sample.overall_status);
        let single_frame_label = if let Some(tag) = gap_tag {
            Some(format!("T={:.2}S ({tag})", t_sec))
        } else if req.time_sec.is_some() {
            Some(format!("T={:.2}S", t_sec))
        } else {
            None
        };
        let active_gap_sec = sample.active_gap.map(|(a, b)| [a as f64 / 1e9, b as f64 / 1e9]);
        return Ok(Some(McpPosePlan {
            duration_sec: Some(dur_sec),
            single_frame_label,
            single_frame_gap_tag: gap_tag,
            frames: vec![McpPoseFrame {
                time_sec: t_sec,
                overrides: overrides_to_tuples(&sample.overrides),
                gap_tag,
            }],
            metadata: serde_json::json!({
                "mode": "recording",
                "durationSec": dur_sec,
                "timeSec": t_sec,
                "overallStatus": status_str(sample.overall_status),
                "activeGapSec": active_gap_sec,
            }),
        }));
    }

    let mut frames = Vec::with_capacity(req.frame_count);
    let mut gap_frames = 0usize;
    for k in 0..req.frame_count {
        let t_ns = if req.frame_count > 1 && dur_ns > 0 {
            ((k as u128 * dur_ns as u128) / ((req.frame_count - 1) as u128)) as u64
        } else {
            0
        };
        let sample = rec.sample_at(t_ns)?;
        let gap_tag = gap_tag_for_status(sample.overall_status);
        if gap_tag.is_some() {
            gap_frames += 1;
        }
        frames.push(McpPoseFrame {
            time_sec: sample.time_ns as f64 / 1e9,
            overrides: overrides_to_tuples(&sample.overrides),
            gap_tag,
        });
    }

    Ok(Some(McpPosePlan {
        duration_sec: Some(dur_sec),
        single_frame_label: None,
        single_frame_gap_tag: None,
        frames,
        metadata: serde_json::json!({
            "mode": "recording",
            "durationSec": dur_sec,
            "frames": req.frame_count,
            "gapFrames": gap_frames,
        }),
    }))
}

/// Parses `extras.threeLive.robotics` v1 from a binary GLB and solves local TRS overrides
/// for every movable joint node after applying `spec` (e.g. `"shoulder_pan=0.5,elbow_flex=-0.8"`).
pub(crate) fn solve_glb_joints(
    glb_bytes: &[u8],
    spec: &str,
) -> Result<Vec<NodeLocalOverride>, String> {
    let overrides = parse_joints_arg(spec)?;
    let (gltf, _) = extract_glb_chunks(glb_bytes)?;
    let robot = parse_cli_robot(&gltf, true)?;
    robot.solve_with_cli_overrides(&overrides)
}

/// Reads a bounded `.tlrec` file from disk (rejecting FIFOs/non-regular files and > 64 MiB).
pub(crate) fn read_bounded_recording_file(path: &std::path::Path) -> Result<Vec<u8>, String> {
    use std::io::Read;
    let pre = std::fs::metadata(path)
        .map_err(|e| format!("failed to stat recording \"{}\": {e}", path.display()))?;
    if !pre.is_file() {
        return Err(format!("recording path \"{}\" is not a regular file", path.display()));
    }
    let f = std::fs::File::open(path)
        .map_err(|e| format!("failed to open recording \"{}\": {e}", path.display()))?;
    let meta = f
        .metadata()
        .map_err(|e| format!("failed to stat recording \"{}\": {e}", path.display()))?;
    if !meta.is_file() {
        return Err(format!("recording path \"{}\" is not a regular file", path.display()));
    }
    if meta.len() > MAX_RECORDING_BYTES as u64 {
        return Err(format!(
            "recording \"{}\" ({} bytes) exceeds 64 MiB limit",
            path.display(),
            meta.len()
        ));
    }
    let mut out = Vec::with_capacity((meta.len() as usize).min(1024 * 1024));
    f.take((MAX_RECORDING_BYTES as u64) + 1)
        .read_to_end(&mut out)
        .map_err(|e| format!("failed to read recording \"{}\": {e}", path.display()))?;
    if out.len() > MAX_RECORDING_BYTES {
        return Err(format!("recording \"{}\" exceeds 64 MiB limit", path.display()));
    }
    Ok(out)
}

/// Loads and binds a standalone `.tlrec` v1 recording against a binary robot GLB.
pub(crate) fn bind_glb_recording(
    glb_bytes: &[u8],
    tlrec_bytes: &[u8],
) -> Result<BoundCliRecording, String> {
    let (gltf, _) = extract_glb_chunks(glb_bytes)?;
    let robot = parse_cli_robot(&gltf, false)?;
    BoundCliRecording::from_parts(robot, tlrec_bytes)
}

/// Auto-detects and binds an embedded `.tlrec` v1 recording from a robot GLB's BIN chunk,
/// returning `Ok(None)` if `scenes[active].extras.threeLive.robotics.recording` is absent.
pub(crate) fn bind_embedded_glb_recording(
    glb_bytes: &[u8],
) -> Result<Option<BoundCliRecording>, String> {
    let (gltf, bin) = extract_glb_chunks(glb_bytes)?;
    let Some(slice) = extract_embedded_recording_slice(&gltf, bin)? else {
        return Ok(None);
    };
    let robot = parse_cli_robot(&gltf, false)?;
    BoundCliRecording::from_parts(robot, slice).map(Some)
}

/// Applies pre-solved local TRS overrides onto a parsed `SceneGraph`.
pub(crate) fn apply_joint_overrides(scene: &mut SceneGraph, overrides: &[NodeLocalOverride]) {
    for ov in overrides {
        if let Some(node) = scene.nodes.get_mut(ov.node_index) {
            node.translation = ov.translation;
            node.rotation = ov.rotation;
        }
    }
}

fn extract_glb_chunks(bytes: &[u8]) -> Result<(Value, Option<&[u8]>), String> {
    if bytes.len() < 20 || &bytes[0..4] != b"glTF" {
        return Err(
            "robotics posing/replay requires a binary GLB 2.0 input carrying extras.threeLive.robotics"
                .to_string(),
        );
    }
    let version = u32::from_le_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]);
    if version != 2 {
        return Err(format!("unsupported GLB version {version} (expected 2)"));
    }
    let total_len = u32::from_le_bytes([bytes[8], bytes[9], bytes[10], bytes[11]]) as usize;
    if total_len < 20 || total_len > bytes.len() || !total_len.is_multiple_of(4) {
        return Err("invalid GLB total length".to_string());
    }
    let json_len = u32::from_le_bytes([bytes[12], bytes[13], bytes[14], bytes[15]]) as usize;
    let chunk_type = u32::from_le_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
    if json_len > MAX_GLTF_JSON_BYTES {
        return Err(format!(
            "GLB JSON chunk ({json_len} bytes) exceeds limit ({MAX_GLTF_JSON_BYTES})"
        ));
    }
    let Some(json_end) = 20usize.checked_add(json_len) else {
        return Err("GLB JSON chunk length overflow".to_string());
    };
    if chunk_type != 0x4E4F_534A || !json_len.is_multiple_of(4) || json_end > total_len {
        return Err("invalid GLB JSON chunk".to_string());
    }
    let gltf: Value = serde_json::from_slice(&bytes[20..json_end])
        .map_err(|e| format!("failed to parse GLB JSON chunk: {e}"))?;

    let mut bin: Option<&[u8]> = None;
    let mut off = json_end;
    let mut chunk_idx = 1usize;
    while off < total_len {
        if off + 8 > total_len {
            return Err("truncated GLB chunk header".to_string());
        }
        let clen = u32::from_le_bytes([bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]])
            as usize;
        let ctype =
            u32::from_le_bytes([bytes[off + 4], bytes[off + 5], bytes[off + 6], bytes[off + 7]]);
        let Some(end) = off.checked_add(8).and_then(|v| v.checked_add(clen)) else {
            return Err("GLB chunk length overflow".to_string());
        };
        if !clen.is_multiple_of(4) || end > total_len {
            return Err("GLB chunk out of bounds".to_string());
        }
        if chunk_idx == 1 && ctype == 0x004E_4942 {
            bin = Some(&bytes[off + 8..end]);
        }
        off = end;
        chunk_idx += 1;
    }
    Ok((gltf, bin))
}

fn extract_embedded_recording_slice<'a>(
    gltf: &Value,
    bin: Option<&'a [u8]>,
) -> Result<Option<&'a [u8]>, String> {
    let Some(scenes) = gltf.get("scenes").and_then(Value::as_array) else {
        return Ok(None);
    };
    if scenes.is_empty() {
        return Ok(None);
    }
    let si = match gltf.get("scene").filter(|v| !v.is_null()) {
        None => 0usize,
        Some(v) => v
            .as_u64()
            .and_then(|x| usize::try_from(x).ok())
            .filter(|&x| x < scenes.len())
            .ok_or_else(|| format!("invalid active glTF scene index {v}"))?,
    };
    let Some(ptr) = scenes[si]
        .get("extras")
        .and_then(|e| e.get("threeLive"))
        .and_then(|t| t.get("robotics"))
        .and_then(|r| r.get("recording"))
        .filter(|v| !v.is_null())
    else {
        return Ok(None);
    };
    let obj = ptr
        .as_object()
        .ok_or_else(|| "embedded recording metadata must be an object".to_string())?;
    if obj.get("version").and_then(Value::as_u64) != Some(1) {
        return Err("unsupported embedded recording version (expected 1)".to_string());
    }
    let bv_idx = obj
        .get("bufferView")
        .and_then(Value::as_u64)
        .and_then(|x| usize::try_from(x).ok())
        .ok_or_else(|| "invalid embedded recording bufferView index".to_string())?;
    let bvs = gltf
        .get("bufferViews")
        .and_then(Value::as_array)
        .ok_or_else(|| "missing glTF bufferViews for embedded recording".to_string())?;
    let bv = bvs
        .get(bv_idx)
        .and_then(Value::as_object)
        .ok_or_else(|| format!("embedded recording bufferView {bv_idx} out of bounds"))?;
    if bv.get("buffer").and_then(Value::as_u64) != Some(0) {
        return Err("embedded recording must reference GLB buffer 0".to_string());
    }
    if gltf
        .get("buffers")
        .and_then(Value::as_array)
        .and_then(|a| a.first())
        .and_then(|b| b.get("uri"))
        .is_some_and(|v| !v.is_null())
    {
        return Err("embedded recording requires inline GLB buffer 0 without uri".to_string());
    }
    let off = match bv.get("byteOffset").filter(|v| !v.is_null()) {
        None => 0usize,
        Some(v) => v
            .as_u64()
            .and_then(|x| usize::try_from(x).ok())
            .ok_or_else(|| "invalid embedded recording bufferView byteOffset".to_string())?,
    };
    let bv_len = bv
        .get("byteLength")
        .and_then(Value::as_u64)
        .and_then(|x| usize::try_from(x).ok())
        .ok_or_else(|| "embedded recording bufferView missing byteLength".to_string())?;
    let len = match obj.get("byteLength").filter(|v| !v.is_null()) {
        None => bv_len,
        Some(v) => v
            .as_u64()
            .and_then(|x| usize::try_from(x).ok())
            .ok_or_else(|| "invalid embedded recording byteLength".to_string())?,
    };
    if !off.is_multiple_of(4) || len == 0 || len > bv_len || len > MAX_RECORDING_BYTES {
        return Err("invalid embedded recording byte range".to_string());
    }
    let bin_bytes =
        bin.ok_or_else(|| "missing GLB BIN chunk for embedded recording".to_string())?;
    let end = off
        .checked_add(len)
        .filter(|&e| e <= bin_bytes.len())
        .ok_or_else(|| "embedded recording exceeds GLB BIN chunk".to_string())?;
    Ok(Some(&bin_bytes[off..end]))
}

fn parse_cli_robot(root: &Value, require_movable: bool) -> Result<ParsedCliRobot, String> {
    let nodes = root
        .get("nodes")
        .and_then(Value::as_array)
        .ok_or_else(|| "GLB JSON has no `nodes` array".to_string())?;
    let node_count = nodes.len();
    if node_count > MAX_NODES {
        return Err(format!("glTF node count ({node_count}) exceeds limit ({MAX_NODES})"));
    }

    let mut parent_of: Vec<Option<usize>> = vec![None; node_count];
    let mut children_of: Vec<Vec<usize>> = vec![Vec::new(); node_count];
    for (ni, node) in nodes.iter().enumerate() {
        let Some(ch_val) = node.get("children").filter(|v| !v.is_null()) else {
            continue;
        };
        let ch =
            ch_val.as_array().ok_or_else(|| format!("node {ni}: `children` must be an array"))?;
        for c in ch {
            let Some(ci) = c.as_u64().and_then(|v| usize::try_from(v).ok()) else {
                return Err(format!("node {ni}: invalid child index"));
            };
            if ci >= node_count || ci == ni {
                return Err(format!("node {ni}: child index {ci} out of bounds"));
            }
            if parent_of[ci].is_some() {
                return Err(format!("node {ci}: multiple parents"));
            }
            parent_of[ci] = Some(ni);
            children_of[ni].push(ci);
        }
    }

    // 3-color cycle check across all glTF nodes (matches `robotics/core/src/schema.rs`).
    let mut color = vec![0u8; node_count];
    for start in 0..node_count {
        if color[start] != 0 {
            continue;
        }
        let mut dfs: Vec<(usize, usize)> = vec![(start, 0)];
        color[start] = 1;
        while let Some((u, idx)) = dfs.last_mut() {
            let u_val = *u;
            if *idx < children_of[u_val].len() {
                let v = children_of[u_val][*idx];
                *idx += 1;
                if color[v] == 1 {
                    return Err(format!(
                        "cycle detected in glTF node hierarchy involving node {v}"
                    ));
                }
                if color[v] == 0 {
                    color[v] = 1;
                    dfs.push((v, 0));
                }
            } else {
                color[u_val] = 2;
                dfs.pop();
            }
        }
    }

    let active_roots = resolve_active_roots(root, node_count, &parent_of)?;
    let mut active_order = Vec::with_capacity(node_count);
    let mut visited = vec![false; node_count];
    let mut stack: Vec<usize> = active_roots.into_iter().rev().collect();
    while let Some(u) = stack.pop() {
        if visited[u] {
            continue;
        }
        visited[u] = true;
        active_order.push(u);
        for &c in children_of[u].iter().rev() {
            stack.push(c);
        }
    }

    // Two-pass robot root scoping (matches `robotics/core/src/schema.rs`).
    let mut robots: Vec<RobotRootDef> = Vec::new();
    let mut seen_robot_ids: HashSet<String> = HashSet::new();
    let mut node_robot_idx: Vec<Option<usize>> = vec![None; node_count];

    for &ni in &active_order {
        let node = &nodes[ni];
        let parent_robot = parent_of[ni].and_then(|p| node_robot_idx[p]);
        let st = node_semantic_type(node);
        let rob =
            node.get("extras").and_then(|e| e.get("threeLive")).and_then(|t| t.get("robotics"));
        let has_rob_obj = rob.is_some_and(Value::is_object);
        let has_joint = rob.and_then(|r| r.get("joint")).is_some_and(|v| !v.is_null());
        let is_frame = rob.and_then(|r| r.get("frame")).and_then(Value::as_bool).unwrap_or(false);
        let is_explicit_robot = st.as_deref() == Some("robotics.robot")
            || (has_rob_obj
                && !has_joint
                && !is_frame
                && parent_robot.is_none()
                && st.as_deref() != Some("robotics.link")
                && st.as_deref() != Some("robotics.frame"));
        if is_explicit_robot {
            if parent_robot.is_some() {
                return Err(format!("nested robotics.robot root at node {ni}"));
            }
            if robots.len() >= MAX_ROBOTS {
                return Err(format!("robot count exceeds limit ({MAX_ROBOTS})"));
            }
            let rid = resolve_node_id(node, ni, "robot");
            if !seen_robot_ids.insert(rid.clone()) {
                return Err(format!("duplicate robot id `{rid}`"));
            }
            let (bind_t, bind_q, bind_scale) = parse_node_bind_trs(ni, node)?;
            let source_frame = parse_robot_source_frame(node, ni)?;
            let r_idx = robots.len();
            robots.push(RobotRootDef {
                id: rid,
                node_index: ni,
                source_frame,
                bind_t,
                bind_q,
                bind_scale,
            });
            node_robot_idx[ni] = Some(r_idx);
        } else if let Some(pr) = parent_robot {
            node_robot_idx[ni] = Some(pr);
        }
    }
    for &ni in &active_order {
        if node_robot_idx[ni].is_some() {
            continue;
        }
        if let Some(pr) = parent_of[ni].and_then(|p| node_robot_idx[p]) {
            node_robot_idx[ni] = Some(pr);
            continue;
        }
        let node = &nodes[ni];
        let st = node_semantic_type(node);
        let has_rob = node
            .get("extras")
            .and_then(|e| e.get("threeLive"))
            .and_then(|t| t.get("robotics"))
            .is_some_and(|v| !v.is_null());
        if has_rob
            || st.as_deref() == Some("robotics.link")
            || st.as_deref() == Some("robotics.frame")
        {
            if robots.len() >= MAX_ROBOTS {
                return Err(format!("robot count exceeds limit ({MAX_ROBOTS})"));
            }
            let rid = resolve_node_id(node, ni, "robot");
            if !seen_robot_ids.insert(rid.clone()) {
                return Err(format!("duplicate robot id `{rid}`"));
            }
            let (bind_t, bind_q, bind_scale) = parse_node_bind_trs(ni, node)?;
            let source_frame = parse_robot_source_frame(node, ni)?;
            let r_idx = robots.len();
            robots.push(RobotRootDef {
                id: rid,
                node_index: ni,
                source_frame,
                bind_t,
                bind_q,
                bind_scale,
            });
            node_robot_idx[ni] = Some(r_idx);
        }
    }

    // Extract & validate all joints (including fixed joints for duplicate/schema checks).
    let mut joints: Vec<JointDef> = Vec::new();
    let mut joint_by_robot_and_id: HashMap<(usize, String), usize> = HashMap::new();
    let mut fixed_joint_ids: HashSet<(usize, String)> = HashSet::new();
    let mut joint_lookup: HashMap<String, usize> = HashMap::new();

    for &ni in &active_order {
        let Some(r_idx) = node_robot_idx[ni] else { continue };
        let node = &nodes[ni];
        let st = node_semantic_type(node);
        let Some(rob) =
            node.get("extras").and_then(|e| e.get("threeLive")).and_then(|t| t.get("robotics"))
        else {
            continue;
        };
        if rob.is_null() {
            continue;
        }
        if !rob.is_object() {
            return Err(format!("node {ni}: `extras.threeLive.robotics` must be an object"));
        }
        let ver = rob.get("version").and_then(Value::as_u64);
        if ver != Some(1) {
            return Err(format!(
                "node {ni}: unsupported extras.threeLive.robotics.version {ver:?} (expected 1)"
            ));
        }
        let is_frame_node = st.as_deref() == Some("robotics.frame")
            || rob.get("frame").and_then(Value::as_bool).unwrap_or(false);
        let Some(jv) = rob.get("joint").filter(|v| !v.is_null()) else { continue };
        let j_obj = jv.as_object().ok_or_else(|| format!("node {ni}: joint must be an object"))?;
        let id = j_obj
            .get("id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| format!("node {ni}: missing joint.id"))?
            .to_string();
        let kind_str = j_obj
            .get("kind")
            .and_then(Value::as_str)
            .map(str::trim)
            .ok_or_else(|| format!("joint `{id}`: missing joint.kind"))?;
        let kind = match kind_str {
            "fixed" => JointKind::Fixed,
            "revolute" => JointKind::Revolute,
            "continuous" => JointKind::Continuous,
            "prismatic" => JointKind::Prismatic,
            other => return Err(format!("joint `{id}`: unsupported kind `{other}`")),
        };
        if is_frame_node && kind != JointKind::Fixed {
            return Err(format!("robotics.frame node {ni} cannot declare non-fixed joint `{id}`"));
        }
        let axis = if kind == JointKind::Fixed {
            if let Some(av) = j_obj.get("axis").filter(|v| !v.is_null()) {
                let raw = parse_vec3(av, &format!("joint `{id}` axis"))?;
                normalize3(raw).ok_or_else(|| format!("joint `{id}`: axis has zero length"))?;
            }
            [0.0, 0.0, 1.0]
        } else {
            let axis_raw = parse_vec3(
                j_obj.get("axis").ok_or_else(|| format!("joint `{id}`: missing axis"))?,
                &format!("joint `{id}` axis"),
            )?;
            normalize3(axis_raw).ok_or_else(|| format!("joint `{id}`: axis has zero length"))?
        };
        let raw_lo = parse_opt_finite(j_obj.get("lower"), "lower")?;
        let raw_hi = parse_opt_finite(j_obj.get("upper"), "upper")?;
        let (lower, upper) = match kind {
            JointKind::Revolute | JointKind::Prismatic => {
                let lo = raw_lo.ok_or_else(|| format!("joint `{id}`: missing lower limit"))?;
                let hi = raw_hi.ok_or_else(|| format!("joint `{id}`: missing upper limit"))?;
                if lo > hi {
                    return Err(format!("joint `{id}`: lower ({lo}) > upper ({hi})"));
                }
                (Some(lo), Some(hi))
            }
            JointKind::Continuous | JointKind::Fixed => {
                if raw_lo.is_some() || raw_hi.is_some() {
                    return Err(format!(
                        "joint `{id}` ({kind_str}): cannot define `lower`/`upper` limits"
                    ));
                }
                (None, None)
            }
        };
        let raw_default = parse_opt_finite(j_obj.get("default"), "default")?;
        let explicit_default = raw_default.is_some();
        if kind == JointKind::Fixed && raw_default.is_some_and(|d| d != 0.0) {
            return Err(format!("joint `{id}` (fixed): cannot define non-zero `default`"));
        }
        let default_value = match raw_default {
            Some(d) => match (lower, upper) {
                (Some(lo), Some(hi)) => {
                    if d < lo - 1e-6 || d > hi + 1e-6 {
                        return Err(format!("joint `{id}`: default ({d}) is outside [{lo}, {hi}]"));
                    }
                    d.clamp(lo, hi)
                }
                _ => d,
            },
            None => match (lower, upper) {
                (Some(lo), Some(hi)) => 0.0_f64.clamp(lo, hi),
                _ => 0.0,
            },
        };
        let mimic = match j_obj.get("mimic").filter(|v| !v.is_null()) {
            None => None,
            Some(mv) => {
                if kind == JointKind::Fixed {
                    return Err(format!("joint `{id}` (fixed): cannot declare `mimic`"));
                }
                let m_obj =
                    mv.as_object().ok_or_else(|| format!("joint `{id}`: mimic must be object"))?;
                let target = m_obj
                    .get("joint")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| format!("joint `{id}`: mimic.joint must be non-empty"))?
                    .to_string();
                let multiplier =
                    parse_opt_finite(m_obj.get("multiplier"), "mimic.multiplier")?.unwrap_or(1.0);
                let offset = parse_opt_finite(m_obj.get("offset"), "mimic.offset")?.unwrap_or(0.0);
                Some(MimicSpec { joint: target, multiplier, offset })
            }
        };

        let robot_id = robots[r_idx].id.clone();
        let key = (r_idx, id.clone());
        if fixed_joint_ids.contains(&key) || joint_by_robot_and_id.contains_key(&key) {
            return Err(format!("duplicate joint id `{id}` in robot `{robot_id}`"));
        }
        if kind == JointKind::Fixed {
            fixed_joint_ids.insert(key);
            continue;
        }
        if joints.len() >= MAX_JOINTS {
            return Err(format!("joint count exceeds limit ({MAX_JOINTS})"));
        }

        let (bind_t, bind_q, bind_scale) = parse_node_bind_trs(ni, node)?;
        let ji = joints.len();
        joint_by_robot_and_id.insert(key, ji);
        joint_lookup.entry(id.clone()).or_insert(ji);
        joint_lookup.insert(format!("{robot_id}/{id}"), ji);
        joints.push(JointDef {
            id,
            robot_id,
            node_index: ni,
            kind,
            axis,
            lower,
            upper,
            default_value,
            explicit_default,
            bind_t,
            bind_q,
            bind_scale,
            mimic,
        });
    }

    if require_movable && joints.is_empty() {
        return Err(
            "GLB contains no movable `extras.threeLive.robotics` joints; cannot apply --joints"
                .to_string(),
        );
    }

    // Mimic topological order, cycle check, & default propagation (matches `schema.rs`).
    let robot_idx_by_id: HashMap<&str, usize> =
        robots.iter().enumerate().map(|(i, r)| (r.id.as_str(), i)).collect();
    let mut driver_of: Vec<Option<usize>> = vec![None; joints.len()];
    for (ji, j) in joints.iter().enumerate() {
        if let Some(ref m) = j.mimic {
            let r_idx = robot_idx_by_id[j.robot_id.as_str()];
            let Some(&driver) = joint_by_robot_and_id.get(&(r_idx, m.joint.clone())) else {
                return Err(format!(
                    "joint `{}` mimics unknown or fixed joint `{}`",
                    j.id, m.joint
                ));
            };
            if driver == ji {
                return Err(format!("joint `{}` cannot mimic itself", j.id));
            }
            driver_of[ji] = Some(driver);
        }
    }
    let mut state = vec![0u8; joints.len()];
    let mut mimic_order: Vec<(usize, usize)> = Vec::new();
    for start in 0..joints.len() {
        if state[start] != 0 || driver_of[start].is_none() {
            continue;
        }
        let mut chain = Vec::new();
        let mut cur = Some(start);
        while let Some(u) = cur {
            if state[u] == 2 {
                break;
            }
            if state[u] == 1 {
                return Err(format!("mimic cycle detected involving joint `{}`", joints[u].id));
            }
            state[u] = 1;
            chain.push(u);
            cur = driver_of[u];
        }
        for &u in chain.iter().rev() {
            state[u] = 2;
            if let Some(drv) = driver_of[u] {
                mimic_order.push((u, drv));
            }
        }
    }
    for &(dep, drv) in &mimic_order {
        let m = joints[dep].mimic.as_ref().unwrap();
        let mut derived = m.multiplier * joints[drv].default_value + m.offset;
        if !derived.is_finite() {
            return Err(format!("joint `{}`: mimic default overflowed", joints[dep].id));
        }
        if let (Some(lo), Some(hi)) = (joints[dep].lower, joints[dep].upper) {
            derived = derived.clamp(lo, hi);
        }
        if joints[dep].explicit_default && (joints[dep].default_value - derived).abs() > 1e-6 {
            return Err(format!(
                "joint `{}`: explicit default ({}) conflicts with mimic value ({derived})",
                joints[dep].id, joints[dep].default_value
            ));
        }
        joints[dep].default_value = derived;
    }

    let mut excluded_from_objects = vec![false; node_count];
    for (ni, r_opt) in node_robot_idx.iter().enumerate() {
        if r_opt.is_some() {
            let mut cur = Some(ni);
            while let Some(u) = cur {
                if excluded_from_objects[u] {
                    break;
                }
                excluded_from_objects[u] = true;
                cur = parent_of[u];
            }
        }
    }
    let mut scene_objects: Vec<CliSceneObjectNode> = Vec::new();
    for &ni in &active_order {
        if excluded_from_objects[ni] {
            continue;
        }
        let node = &nodes[ni];
        if node.get("matrix").is_some_and(|v| !v.is_null()) {
            continue;
        }
        let semantic_id = extract_semantic_id(node);
        let name = node.get("name").and_then(Value::as_str).unwrap_or("").trim().to_string();
        if semantic_id.is_none() && name.is_empty() {
            continue;
        }
        let (bind_t, bind_q) = extract_soft_node_local_tq(node);
        scene_objects.push(CliSceneObjectNode {
            node_index: ni,
            semantic_id,
            name,
            bind_t,
            bind_q,
        });
    }

    Ok(ParsedCliRobot { robots, joints, joint_lookup, mimic_order, scene_objects })
}

impl ParsedCliRobot {
    fn solve_with_cli_overrides(
        &self,
        overrides: &[(String, f64)],
    ) -> Result<Vec<NodeLocalOverride>, String> {
        let mut values: Vec<f64> = self.joints.iter().map(|j| j.default_value).collect();
        let mut assigned_idx = HashSet::new();
        for (key, val) in overrides {
            let Some(&ji) = self.joint_lookup.get(key) else {
                let available: Vec<&str> = self.joints.iter().map(|j| j.id.as_str()).collect();
                return Err(format!(
                    "unknown joint `{key}` (available joints: {})",
                    available.join(", ")
                ));
            };
            if !assigned_idx.insert(ji) {
                return Err(format!(
                    "--joints specifies joint `{}` more than once",
                    self.joints[ji].id
                ));
            }
            if let Some(ref m) = self.joints[ji].mimic {
                return Err(format!(
                    "joint `{}` is a mimic joint driven by `{}`; set `{}` instead",
                    self.joints[ji].id, m.joint, m.joint
                ));
            }
            values[ji] = *val;
        }
        let (ov, _) = self.solve_values_and_bases(&values, None)?;
        Ok(ov)
    }

    fn solve_values_and_bases(
        &self,
        values: &[f64],
        base_poses: Option<&[([f64; 3], [f64; 4])]>,
    ) -> Result<(Vec<NodeLocalOverride>, Vec<f64>), String> {
        let mut resolved = vec![0.0f64; self.joints.len()];
        for (i, j) in self.joints.iter().enumerate() {
            resolved[i] = match (j.lower, j.upper) {
                (Some(lo), Some(hi)) => values[i].clamp(lo, hi),
                _ => values[i],
            };
        }
        for &(dep, drv) in &self.mimic_order {
            let j = &self.joints[dep];
            let m = j.mimic.as_ref().unwrap();
            let mut v = m.multiplier * resolved[drv] + m.offset;
            if !v.is_finite() {
                return Err(format!("joint `{}` mimic evaluation overflowed", j.id));
            }
            if let (Some(lo), Some(hi)) = (j.lower, j.upper) {
                v = v.clamp(lo, hi);
            }
            resolved[dep] = v;
        }

        let mut out = Vec::with_capacity(
            self.joints.len() + if base_poses.is_some() { self.robots.len() } else { 0 },
        );
        // Track robot root overrides first so any implicit-root movable joint composes on top.
        let mut root_trs_by_node: HashMap<usize, ([f64; 3], [f64; 4])> = HashMap::new();
        if let Some(bases) = base_poses {
            for (ri, r) in self.robots.iter().enumerate() {
                let (bt, bq) = bases[ri];
                let (mut lt, mut lq) = (r.bind_t, r.bind_q);
                if bt[0] != 0.0
                    || bt[1] != 0.0
                    || bt[2] != 0.0
                    || bq[0] != 0.0
                    || bq[1] != 0.0
                    || bq[2] != 0.0
                    || bq[3] != 1.0
                {
                    let rot_t = quat_rotate(
                        lq,
                        [bt[0] * r.bind_scale, bt[1] * r.bind_scale, bt[2] * r.bind_scale],
                    );
                    lt = [lt[0] + rot_t[0], lt[1] + rot_t[1], lt[2] + rot_t[2]];
                    lq = quat_normalize(quat_mul(lq, bq));
                }
                root_trs_by_node.insert(r.node_index, (lt, lq));
                let t32 = [lt[0] as f32, lt[1] as f32, lt[2] as f32];
                let q32 = [lq[0] as f32, lq[1] as f32, lq[2] as f32, lq[3] as f32];
                if !t32.iter().all(|x| x.is_finite()) || !q32.iter().all(|x| x.is_finite()) {
                    return Err(format!("robot `{}` root transform overflowed f32 range", r.id));
                }
                out.push(NodeLocalOverride {
                    node_index: r.node_index,
                    translation: t32,
                    rotation: q32,
                });
            }
        }

        for (i, j) in self.joints.iter().enumerate() {
            let q_val = resolved[i];
            let (base_t, base_q) =
                root_trs_by_node.get(&j.node_index).copied().unwrap_or((j.bind_t, j.bind_q));
            let (lt, lq) = match j.kind {
                JointKind::Revolute | JointKind::Continuous => {
                    let half = 0.5 * q_val;
                    let (s, c) = half.sin_cos();
                    let qm = [j.axis[0] * s, j.axis[1] * s, j.axis[2] * s, c];
                    (base_t, quat_normalize(quat_mul(base_q, qm)))
                }
                JointKind::Prismatic => {
                    let sq = q_val * j.bind_scale;
                    let delta =
                        quat_rotate(base_q, [j.axis[0] * sq, j.axis[1] * sq, j.axis[2] * sq]);
                    ([base_t[0] + delta[0], base_t[1] + delta[1], base_t[2] + delta[2]], base_q)
                }
                JointKind::Fixed => unreachable!("fixed joints are skipped above"),
            };
            let t32 = [lt[0] as f32, lt[1] as f32, lt[2] as f32];
            let q32 = [lq[0] as f32, lq[1] as f32, lq[2] as f32, lq[3] as f32];
            if !t32.iter().all(|x| x.is_finite()) || !q32.iter().all(|x| x.is_finite()) {
                return Err(format!("joint `{}` transform overflowed f32 range", j.id));
            }
            out.push(NodeLocalOverride {
                node_index: j.node_index,
                translation: t32,
                rotation: q32,
            });
        }
        Ok((out, resolved))
    }
}

// ---------------------------------------------------------------------------
// Standalone `.tlrec` v1 binary reader & stateless deterministic sampler (CLI-only)
// ---------------------------------------------------------------------------

impl BoundCliRecording {
    pub(crate) fn duration_ns(&self) -> u64 {
        self.duration_ns
    }

    fn from_parts(robot: ParsedCliRobot, bytes: &[u8]) -> Result<Self, String> {
        if bytes.len() < TLREC_HEADER_BYTES || bytes.len() > MAX_RECORDING_BYTES {
            return Err("invalid .tlrec byte length".to_string());
        }
        if &bytes[0..4] != TLREC_MAGIC {
            return Err("invalid .tlrec magic (expected \"TLRC\")".to_string());
        }
        let version = u16::from_le_bytes([bytes[4], bytes[5]]);
        let flags = u16::from_le_bytes([bytes[6], bytes[7]]);
        if version != 1 || flags != 0 {
            return Err(format!("unsupported .tlrec version={version} flags={flags}"));
        }
        let header_len = u32::from_le_bytes([bytes[8], bytes[9], bytes[10], bytes[11]]) as usize;
        let payload_len = u32::from_le_bytes([bytes[12], bytes[13], bytes[14], bytes[15]]) as usize;
        if header_len == 0
            || header_len > MAX_TLREC_HEADER_BYTES
            || !header_len.is_multiple_of(8)
            || !payload_len.is_multiple_of(8)
        {
            return Err("invalid .tlrec header/payload alignment or length".to_string());
        }
        let payload_start = TLREC_HEADER_BYTES
            .checked_add(header_len)
            .filter(|&ps| ps.checked_add(payload_len) == Some(bytes.len()))
            .ok_or_else(|| ".tlrec header + payload length mismatch".to_string())?;
        let hdr_str = std::str::from_utf8(&bytes[TLREC_HEADER_BYTES..payload_start])
            .map_err(|_| ".tlrec JSON header is not valid UTF-8".to_string())?;
        let hdr: Value = serde_json::from_str(hdr_str)
            .map_err(|e| format!("failed to parse .tlrec JSON header: {e}"))?;
        if hdr.get("version").and_then(Value::as_u64) != Some(1) {
            return Err("unsupported .tlrec JSON schema version".to_string());
        }
        if hdr.get("sourceFormat").and_then(Value::as_str).map(str::trim).is_none_or(str::is_empty)
        {
            return Err("missing or empty .tlrec sourceFormat".to_string());
        }
        if let Some(st) = hdr.get("startTimeNs").filter(|v| !v.is_null()) {
            let s = st.as_str().ok_or_else(|| {
                ".tlrec startTimeNs must be a canonical decimal i64 string".to_string()
            })?;
            let digits = s.strip_prefix('-').unwrap_or(s);
            if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
                return Err(format!("invalid .tlrec startTimeNs `{s}`"));
            }
            s.parse::<i64>().map_err(|_| format!("invalid .tlrec startTimeNs `{s}`"))?;
        }
        let duration_ns = hdr
            .get("durationNs")
            .and_then(Value::as_u64)
            .filter(|&d| d <= MAX_SAFE_TIME_NS)
            .ok_or_else(|| "invalid .tlrec durationNs".to_string())?;
        if let Some(meta) = hdr.get("metadata").filter(|v| !v.is_null()) {
            let m_obj =
                meta.as_object().ok_or_else(|| ".tlrec metadata must be an object".to_string())?;
            if let Some(orig) = m_obj.get("originOffsetRos").filter(|v| !v.is_null()) {
                let _ = parse_vec3(orig, ".tlrec metadata.originOffsetRos")?;
            }
        }
        if let Some(tg_val) = hdr.get("timelineGaps").filter(|v| !v.is_null()) {
            let tgs = tg_val
                .as_array()
                .ok_or_else(|| ".tlrec timelineGaps must be an array".to_string())?;
            let mut prev_end: Option<u64> = None;
            for (gi, g) in tgs.iter().enumerate() {
                let obj = g
                    .as_object()
                    .ok_or_else(|| format!(".tlrec timelineGaps[{gi}] must be an object"))?;
                let a = obj
                    .get("startNs")
                    .and_then(Value::as_u64)
                    .ok_or_else(|| format!(".tlrec timelineGaps[{gi}].startNs invalid"))?;
                let b = obj
                    .get("endNs")
                    .and_then(Value::as_u64)
                    .ok_or_else(|| format!(".tlrec timelineGaps[{gi}].endNs invalid"))?;
                let kind = obj.get("kind").and_then(Value::as_str);
                if !matches!(kind, Some("all" | "partial")) {
                    return Err(format!(".tlrec timelineGaps[{gi}].kind invalid"));
                }
                if a >= b || b > duration_ns || prev_end.is_some_and(|pe| a < pe) {
                    return Err(format!(
                        ".tlrec timelineGaps[{gi}] [{a}, {b}] invalid or unsorted"
                    ));
                }
                prev_end = Some(b);
            }
        }

        let payload = &bytes[payload_start..];
        let mut budget = 0usize;
        let mut add_budget = |n: usize| -> Result<(), String> {
            budget = budget.saturating_add(n);
            if budget > MAX_TOTAL_DECODED_VALUES {
                return Err("recording exceeds maximum decoded value budget".to_string());
            }
            Ok(())
        };

        let raw_tables = match hdr.get("timeTables").filter(|v| !v.is_null()) {
            None => Vec::new(),
            Some(v) => v
                .as_array()
                .ok_or_else(|| ".tlrec timeTables must be an array".to_string())?
                .clone(),
        };
        if raw_tables.len() > MAX_TIME_TABLES {
            return Err("recording exceeds maximum time table count".to_string());
        }
        let mut time_tables = Vec::with_capacity(raw_tables.len());
        for (ti, sp) in raw_tables.iter().enumerate() {
            let count = sp
                .get("count")
                .and_then(Value::as_u64)
                .and_then(|x| usize::try_from(x).ok())
                .filter(|&c| c > 0 && c <= MAX_SAMPLES_PER_TABLE)
                .ok_or_else(|| format!("invalid count in timeTables[{ti}]"))?;
            let off = sp
                .get("byteOffset")
                .and_then(Value::as_u64)
                .and_then(|x| usize::try_from(x).ok())
                .filter(|&o| o.is_multiple_of(8))
                .ok_or_else(|| format!("invalid byteOffset in timeTables[{ti}]"))?;
            add_budget(count)?;
            let end = off
                .checked_add(count * 8)
                .filter(|&e| e <= payload.len())
                .ok_or_else(|| format!("timeTables[{ti}] out of payload bounds"))?;
            let mut ts = Vec::with_capacity(count);
            for &ch in payload[off..end].as_chunks::<8>().0 {
                let v = u64::from_le_bytes(ch);
                if v > duration_ns || ts.last().is_some_and(|&prev| v <= prev) {
                    return Err(format!(
                        "non-monotonic or out-of-range timestamp in timeTables[{ti}]"
                    ));
                }
                ts.push(v);
            }
            let mut gap_after = vec![false; count];
            if let Some(gv) = sp.get("gaps").filter(|v| !v.is_null()) {
                let gaps = gv
                    .as_array()
                    .ok_or_else(|| format!("timeTables[{ti}].gaps must be an array"))?;
                if gaps.len() > MAX_GAPS_PER_TABLE {
                    return Err(format!("timeTables[{ti}] exceeds gap limit"));
                }
                let mut prev_end: Option<u64> = None;
                for g in gaps {
                    let pair = g
                        .as_array()
                        .filter(|a| a.len() == 2)
                        .ok_or_else(|| format!("invalid gap pair in timeTables[{ti}]"))?;
                    let a = pair[0].as_u64().ok_or_else(|| "invalid gap start".to_string())?;
                    let b = pair[1].as_u64().ok_or_else(|| "invalid gap end".to_string())?;
                    if a >= b || b > duration_ns || prev_end.is_some_and(|pe| a < pe) {
                        return Err(format!("invalid/unsorted gap [{a}, {b}] in timeTables[{ti}]"));
                    }
                    prev_end = Some(b);
                    if (a == 0 && b == ts[0]) || (a == *ts.last().unwrap() && b == duration_ns) {
                        continue;
                    }
                    let hi = ts.partition_point(|&x| x <= a);
                    if hi == 0 || ts[hi - 1] != a || hi >= ts.len() || ts[hi] != b {
                        return Err(format!("gap [{a}, {b}] not adjacent in timeTables[{ti}]"));
                    }
                    gap_after[hi - 1] = true;
                }
            }
            let gaps = collect_table_gaps(&ts, &gap_after, duration_ns);
            time_tables.push(CliTimeTable { timestamps_ns: ts, gap_after, gaps });
        }

        let parse_interp = |sp: &Value| -> Result<CliInterp, String> {
            match sp.get("interpolation").and_then(Value::as_str) {
                Some("linear") => Ok(CliInterp::Linear),
                Some("step") => Ok(CliInterp::Step),
                _ => Err("invalid track interpolation".to_string()),
            }
        };

        let raw_joints = match hdr.get("jointTracks").filter(|v| !v.is_null()) {
            None => Vec::new(),
            Some(v) => v
                .as_array()
                .ok_or_else(|| ".tlrec jointTracks must be an array".to_string())?
                .clone(),
        };
        if raw_joints.len() > MAX_JOINTS {
            return Err("recording exceeds maximum joint track count".to_string());
        }
        let mut joint_tracks = Vec::with_capacity(raw_joints.len());
        let mut seen_j = HashSet::new();
        for sp in &raw_joints {
            let jid = sp
                .get("jointId")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "invalid jointId in .tlrec".to_string())?
                .to_string();
            if !seen_j.insert(jid.clone()) {
                return Err(format!("duplicate jointTrack `{jid}`"));
            }
            let tt = sp
                .get("timeTable")
                .and_then(Value::as_u64)
                .and_then(|x| usize::try_from(x).ok())
                .filter(|&i| i < time_tables.len())
                .ok_or_else(|| format!("invalid timeTable on jointTrack `{jid}`"))?;
            let interp = parse_interp(sp)?;
            let is_f32 = match sp.get("valueType").and_then(Value::as_str) {
                Some("f32") => true,
                Some("f64") => false,
                _ => return Err(format!("invalid valueType on jointTrack `{jid}`")),
            };
            let off = sp
                .get("byteOffset")
                .and_then(Value::as_u64)
                .and_then(|x| usize::try_from(x).ok())
                .filter(|&o| o.is_multiple_of(8))
                .ok_or_else(|| format!("invalid byteOffset on jointTrack `{jid}`"))?;
            let count = time_tables[tt].timestamps_ns.len();
            add_budget(count)?;
            let elem_bytes = if is_f32 { 4 } else { 8 };
            let end = off
                .checked_add(count * elem_bytes)
                .filter(|&e| e <= payload.len())
                .ok_or_else(|| format!("jointTrack `{jid}` out of bounds"))?;
            let mut values = Vec::with_capacity(count);
            if is_f32 {
                for &ch in payload[off..end].as_chunks::<4>().0 {
                    let v = f32::from_le_bytes(ch) as f64;
                    if !v.is_finite() {
                        return Err(format!("non-finite sample in jointTrack `{jid}`"));
                    }
                    values.push(v);
                }
            } else {
                for &ch in payload[off..end].as_chunks::<8>().0 {
                    let v = f64::from_le_bytes(ch);
                    if !v.is_finite() {
                        return Err(format!("non-finite sample in jointTrack `{jid}`"));
                    }
                    values.push(v);
                }
            }
            joint_tracks.push(CliJointTrack { joint_id: jid, time_table: tt, interp, values });
        }

        let raw_bases = match hdr.get("basePoseTracks").filter(|v| !v.is_null()) {
            None => Vec::new(),
            Some(v) => v
                .as_array()
                .ok_or_else(|| ".tlrec basePoseTracks must be an array".to_string())?
                .clone(),
        };
        if raw_bases.len() > MAX_BASE_TRACKS {
            return Err("recording exceeds maximum base pose track count".to_string());
        }
        let mut base_pose_tracks = Vec::with_capacity(raw_bases.len());
        let mut seen_r = HashSet::new();
        for sp in &raw_bases {
            if sp.get("frame").and_then(Value::as_str) != Some("ros-rep103") {
                return Err("unsupported basePoseTrack frame".to_string());
            }
            let rid = sp
                .get("robotId")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "invalid robotId in .tlrec".to_string())?
                .to_string();
            if !seen_r.insert(rid.clone()) {
                return Err(format!("duplicate basePoseTrack `{rid}`"));
            }
            let tt = sp
                .get("timeTable")
                .and_then(Value::as_u64)
                .and_then(|x| usize::try_from(x).ok())
                .filter(|&i| i < time_tables.len())
                .ok_or_else(|| format!("invalid timeTable on basePoseTrack `{rid}`"))?;
            let interp = parse_interp(sp)?;
            let off = sp
                .get("byteOffset")
                .and_then(Value::as_u64)
                .and_then(|x| usize::try_from(x).ok())
                .filter(|&o| o.is_multiple_of(8))
                .ok_or_else(|| format!("invalid byteOffset on basePoseTrack `{rid}`"))?;
            let count = time_tables[tt].timestamps_ns.len();
            add_budget(count * 7)?;
            let end = off
                .checked_add(count * 56)
                .filter(|&e| e <= payload.len())
                .ok_or_else(|| format!("basePoseTrack `{rid}` out of bounds"))?;
            let mut poses = Vec::with_capacity(count);
            for &ch in payload[off..end].as_chunks::<56>().0 {
                let f = |i: usize| f64::from_le_bytes(ch[i * 8..i * 8 + 8].try_into().unwrap());
                let t = [f(0), f(1), f(2)];
                let q = normalize4([f(3), f(4), f(5), f(6)]).ok_or_else(|| {
                    format!("zero/non-finite quaternion in basePoseTrack `{rid}`")
                })?;
                if !t.iter().all(|x| x.is_finite()) {
                    return Err(format!("non-finite translation in basePoseTrack `{rid}`"));
                }
                poses.push((t, q));
            }
            base_pose_tracks.push(CliBasePoseTrack {
                robot_id: rid,
                time_table: tt,
                interp,
                poses,
            });
        }

        let raw_objs = match hdr.get("objectTracks") {
            None => Vec::new(),
            Some(v) => v
                .as_array()
                .ok_or_else(|| ".tlrec objectTracks must be an array".to_string())?
                .clone(),
        };
        if raw_objs.len() > MAX_OBJECT_TRACKS {
            return Err("recording exceeds maximum object track count".to_string());
        }
        let mut object_tracks = Vec::with_capacity(raw_objs.len());
        let mut seen_o = HashSet::new();
        for sp in &raw_objs {
            let frame = match sp.get("frame").and_then(Value::as_str) {
                Some("ros-rep103") => CliObjectTrackFrame::RosRep103,
                Some("gltf") => CliObjectTrackFrame::Gltf,
                _ => return Err("unsupported objectTrack frame".to_string()),
            };
            let nid = sp
                .get("nodeId")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "invalid nodeId in .tlrec".to_string())?
                .to_string();
            if !seen_o.insert(nid.clone()) {
                return Err(format!("duplicate objectTrack `{nid}`"));
            }
            let tt = sp
                .get("timeTable")
                .and_then(Value::as_u64)
                .and_then(|x| usize::try_from(x).ok())
                .filter(|&i| i < time_tables.len())
                .ok_or_else(|| format!("invalid timeTable on objectTrack `{nid}`"))?;
            let interp = parse_interp(sp)?;
            let off = sp
                .get("byteOffset")
                .and_then(Value::as_u64)
                .and_then(|x| usize::try_from(x).ok())
                .filter(|&o| o.is_multiple_of(8))
                .ok_or_else(|| format!("invalid byteOffset on objectTrack `{nid}`"))?;
            let count = time_tables[tt].timestamps_ns.len();
            add_budget(count * 7)?;
            let end = off
                .checked_add(count * 56)
                .filter(|&e| e <= payload.len())
                .ok_or_else(|| format!("objectTrack `{nid}` out of bounds"))?;
            let mut poses = Vec::with_capacity(count);
            for &ch in payload[off..end].as_chunks::<56>().0 {
                let f = |i: usize| f64::from_le_bytes(ch[i * 8..i * 8 + 8].try_into().unwrap());
                let t = [f(0), f(1), f(2)];
                let q = normalize4([f(3), f(4), f(5), f(6)])
                    .ok_or_else(|| format!("zero/non-finite quaternion in objectTrack `{nid}`"))?;
                if !t.iter().all(|x| x.is_finite()) {
                    return Err(format!("non-finite translation in objectTrack `{nid}`"));
                }
                poses.push((t, q));
            }
            object_tracks.push(CliObjectTrack {
                node_id: nid,
                frame,
                time_table: tt,
                interp,
                poses,
            });
        }

        // Bind tracks to robot joints & roots (matching `robotics/core/src/recording.rs`).
        let mut qual: HashMap<String, usize> = HashMap::new();
        let mut unqual: HashMap<String, Option<usize>> = HashMap::new();
        for (ji, j) in robot.joints.iter().enumerate() {
            qual.insert(format!("{}/{}", j.robot_id, j.id), ji);
            unqual.entry(j.id.clone()).and_modify(|v| *v = None).or_insert(Some(ji));
        }
        let mut joint_to_track: Vec<Option<usize>> = vec![None; robot.joints.len()];
        let mut seen_bound = vec![false; robot.joints.len()];
        let mut bound_table_indices: Vec<usize> = Vec::new();
        for (ti, tr) in joint_tracks.iter().enumerate() {
            let ji_opt = if let Some(&ji) = qual.get(&tr.joint_id) {
                Some(ji)
            } else if let Some(&u) = unqual.get(&tr.joint_id) {
                match u {
                    Some(ji) => Some(ji),
                    None => {
                        return Err(format!(
                            "ambiguous joint track `{}`; qualify as <robotId>/<jointId>",
                            tr.joint_id
                        ));
                    }
                }
            } else {
                None
            };
            if let Some(ji) = ji_opt {
                if seen_bound[ji] {
                    return Err(format!("duplicate binding for joint `{}`", tr.joint_id));
                }
                seen_bound[ji] = true;
                if robot.joints[ji].mimic.is_none() {
                    joint_to_track[ji] = Some(ti);
                    bound_table_indices.push(tr.time_table);
                }
            }
        }

        let r_by_id: HashMap<&str, usize> =
            robot.robots.iter().enumerate().map(|(i, r)| (r.id.as_str(), i)).collect();
        let mut robot_to_base_track: Vec<Option<usize>> = vec![None; robot.robots.len()];
        for (bi, bt) in base_pose_tracks.iter().enumerate() {
            let ri_opt = if let Some(&ri) = r_by_id.get(bt.robot_id.as_str()) {
                Some(ri)
            } else if robot.robots.len() == 1 && bt.robot_id == "*" {
                Some(0)
            } else {
                None
            };
            if let Some(ri) = ri_opt {
                if robot_to_base_track[ri].is_some() {
                    return Err(format!(
                        "duplicate basePoseTrack binding for robot `{}`",
                        bt.robot_id
                    ));
                }
                if let Some(ref sf) = robot.robots[ri].source_frame {
                    if sf != "ros-rep103" {
                        return Err(format!(
                            "cannot bind ros-rep103 base pose track to robot `{}` with sourceFrame `{sf}`",
                            robot.robots[ri].id
                        ));
                    }
                }
                robot_to_base_track[ri] = Some(bi);
                bound_table_indices.push(bt.time_table);
            }
        }

        // Bind scene object pose tracks (`semanticId` priority, then unique node `name`).
        let mut obj_by_sem: HashMap<&str, Option<usize>> =
            HashMap::with_capacity(robot.scene_objects.len());
        let mut obj_by_name: HashMap<&str, Option<usize>> =
            HashMap::with_capacity(robot.scene_objects.len());
        for (si, so) in robot.scene_objects.iter().enumerate() {
            if let Some(ref sid) = so.semantic_id {
                obj_by_sem.entry(sid.as_str()).and_modify(|slot| *slot = None).or_insert(Some(si));
            }
            if !so.name.is_empty() {
                obj_by_name
                    .entry(so.name.as_str())
                    .and_modify(|slot| *slot = None)
                    .or_insert(Some(si));
            }
        }
        let mut bound_objects: Vec<BoundCliObject> = Vec::new();
        let mut seen_object_nodes: HashSet<usize> = HashSet::new();
        for (oi, tr) in object_tracks.iter().enumerate() {
            let resolved_si = if let Some(&opt) = obj_by_sem.get(tr.node_id.as_str()) {
                match opt {
                    Some(si) => Some(si),
                    None => {
                        return Err(format!(
                            "ambiguous objectTrack nodeId `{}` matches multiple semanticIds",
                            tr.node_id
                        ));
                    }
                }
            } else if let Some(&opt) = obj_by_name.get(tr.node_id.as_str()) {
                match opt {
                    Some(si) => Some(si),
                    None => {
                        return Err(format!(
                            "ambiguous objectTrack nodeId `{}` matches multiple node names",
                            tr.node_id
                        ));
                    }
                }
            } else {
                None
            };
            if let Some(si) = resolved_si {
                let so = &robot.scene_objects[si];
                if !seen_object_nodes.insert(so.node_index) {
                    return Err(format!(
                        "multiple objectTracks bind to scene node {} (`{}`)",
                        so.node_index, tr.node_id
                    ));
                }
                bound_objects.push(BoundCliObject {
                    node_index: so.node_index,
                    track_index: oi,
                    default_pose: (so.bind_t, so.bind_q),
                });
                bound_table_indices.push(tr.time_table);
            }
        }

        let timeline_gaps = merge_timeline_gaps(&time_tables, &bound_table_indices);

        Ok(Self {
            robot,
            duration_ns,
            time_tables,
            joint_tracks,
            base_pose_tracks,
            object_tracks,
            joint_to_track,
            robot_to_base_track,
            bound_objects,
            timeline_gaps,
        })
    }

    /// Stateless deterministic sampling at `time_ns` (exact parity with `robotics/core`).
    pub(crate) fn sample_at(&self, time_ns: u64) -> Result<CliReplaySample, String> {
        let t = time_ns.min(self.duration_ns);
        let mut values: Vec<f64> = self.robot.joints.iter().map(|j| j.default_value).collect();
        let mut bases: Vec<([f64; 3], [f64; 4])> =
            vec![([0.0, 0.0, 0.0], [0.0, 0.0, 0.0, 1.0]); self.robot.robots.len()];

        let mut bound_count = 0usize;
        let mut valid_count = 0usize;
        let mut gap_count = 0usize;

        for (ji, &tr_opt) in self.joint_to_track.iter().enumerate() {
            let Some(ti) = tr_opt else { continue };
            bound_count += 1;
            let tr = &self.joint_tracks[ti];
            let tt = &self.time_tables[tr.time_table];
            let (v, st) = sample_scalar_track(
                tt,
                &tr.values,
                tr.interp,
                t,
                self.robot.joints[ji].default_value,
            );
            values[ji] = v;
            match st {
                0 => valid_count += 1,
                1 => gap_count += 1,
                _ => {}
            }
        }

        for (ri, &bi_opt) in self.robot_to_base_track.iter().enumerate() {
            let Some(bi) = bi_opt else { continue };
            bound_count += 1;
            let tr = &self.base_pose_tracks[bi];
            let tt = &self.time_tables[tr.time_table];
            let (pose, st) = sample_pose_track(tt, &tr.poses, tr.interp, t);
            bases[ri] = pose;
            match st {
                0 => valid_count += 1,
                1 => gap_count += 1,
                _ => {}
            }
        }

        let mut object_overrides = Vec::with_capacity(self.bound_objects.len());
        for bo in &self.bound_objects {
            bound_count += 1;
            let tr = &self.object_tracks[bo.track_index];
            let tt = &self.time_tables[tr.time_table];
            let (raw_pose, st) = sample_pose_track(tt, &tr.poses, tr.interp, t);
            let (lt, lq) = if st == 2 {
                bo.default_pose
            } else {
                match tr.frame {
                    CliObjectTrackFrame::RosRep103 => ros_pose_to_gltf(raw_pose),
                    CliObjectTrackFrame::Gltf => raw_pose,
                }
            };
            match st {
                0 => valid_count += 1,
                1 => gap_count += 1,
                _ => {}
            }
            let t32 = [lt[0] as f32, lt[1] as f32, lt[2] as f32];
            let q32 = [lq[0] as f32, lq[1] as f32, lq[2] as f32, lq[3] as f32];
            if !t32.iter().all(|x| x.is_finite()) || !q32.iter().all(|x| x.is_finite()) {
                return Err(format!("object `{}` transform overflowed f32 range", tr.node_id));
            }
            object_overrides.push(NodeLocalOverride {
                node_index: bo.node_index,
                translation: t32,
                rotation: q32,
            });
        }

        let overall_status = if bound_count == 0 {
            CliReplayOverallStatus::NoData
        } else if valid_count == bound_count {
            CliReplayOverallStatus::Valid
        } else if valid_count > 0 {
            CliReplayOverallStatus::PartialGap
        } else if gap_count > 0 {
            CliReplayOverallStatus::AllGap
        } else {
            CliReplayOverallStatus::NoData
        };
        let active_gap = if overall_status == CliReplayOverallStatus::Valid {
            None
        } else {
            find_active_timeline_gap(&self.timeline_gaps, t, self.duration_ns, overall_status)
        };

        let (mut overrides, resolved_joints) =
            self.robot.solve_values_and_bases(&values, Some(&bases))?;
        overrides.extend(object_overrides);
        Ok(CliReplaySample { time_ns: t, overall_status, active_gap, overrides, resolved_joints })
    }
}

#[inline]
fn lerp_f64(a: f64, b: f64, alpha: f64) -> f64 {
    let d = b - a;
    if d.is_finite() {
        a + d * alpha
    } else {
        a * (1.0 - alpha) + b * alpha
    }
}

/// Returns `(value, status_code: 0=Valid 1=Gap 2=NoData)`.
fn sample_scalar_track(
    tt: &CliTimeTable,
    vals: &[f64],
    interp: CliInterp,
    t: u64,
    default_val: f64,
) -> (f64, u8) {
    let ts = &tt.timestamps_ns;
    let hi = ts.partition_point(|&x| x <= t);
    if hi == 0 {
        return (default_val, 2);
    }
    if ts[hi - 1] == t {
        return (vals[hi - 1], 0);
    }
    if hi == ts.len() {
        return (vals[ts.len() - 1], 1);
    }
    let lo = hi - 1;
    if tt.gap_after[lo] {
        return (vals[lo], 1);
    }
    let v = match interp {
        CliInterp::Step => vals[lo],
        CliInterp::Linear => {
            let alpha = (t - ts[lo]) as f64 / (ts[hi] - ts[lo]) as f64;
            lerp_f64(vals[lo], vals[hi], alpha)
        }
    };
    (v, 0)
}

fn sample_pose_track(
    tt: &CliTimeTable,
    poses: &[Pose3d],
    interp: CliInterp,
    t: u64,
) -> (Pose3d, u8) {
    let id = ([0.0, 0.0, 0.0], [0.0, 0.0, 0.0, 1.0]);
    let ts = &tt.timestamps_ns;
    let hi = ts.partition_point(|&x| x <= t);
    if hi == 0 {
        return (id, 2);
    }
    if ts[hi - 1] == t {
        return (poses[hi - 1], 0);
    }
    if hi == ts.len() {
        return (poses[ts.len() - 1], 1);
    }
    let lo = hi - 1;
    if tt.gap_after[lo] {
        return (poses[lo], 1);
    }
    let p = match interp {
        CliInterp::Step => poses[lo],
        CliInterp::Linear => {
            let alpha = (t - ts[lo]) as f64 / (ts[hi] - ts[lo]) as f64;
            let (ta, qa) = poses[lo];
            let (tb, qb) = poses[hi];
            let pos = [
                lerp_f64(ta[0], tb[0], alpha),
                lerp_f64(ta[1], tb[1], alpha),
                lerp_f64(ta[2], tb[2], alpha),
            ];
            (pos, slerp_shortest_arc(qa, qb, alpha))
        }
    };
    (p, 0)
}

fn collect_table_gaps(
    timestamps_ns: &[u64],
    gap_after: &[bool],
    duration_ns: u64,
) -> Vec<[u64; 2]> {
    let mut gaps = Vec::new();
    if timestamps_ns.is_empty() {
        return gaps;
    }
    if timestamps_ns[0] > 0 {
        gaps.push([0, timestamps_ns[0]]);
    }
    for i in 0..timestamps_ns.len().saturating_sub(1) {
        if gap_after[i] {
            gaps.push([timestamps_ns[i], timestamps_ns[i + 1]]);
        }
    }
    let last = *timestamps_ns.last().expect("non-empty");
    if last < duration_ns {
        gaps.push([last, duration_ns]);
    }
    gaps
}

fn merge_timeline_gaps(
    time_tables: &[CliTimeTable],
    track_table_indices: &[usize],
) -> Vec<CliTimelineGap> {
    let total_tracks = track_table_indices.len();
    if total_tracks == 0 {
        return Vec::new();
    }
    let mut weights = vec![0i32; time_tables.len()];
    for &ti in track_table_indices {
        weights[ti] = weights[ti].saturating_add(1);
    }
    let mut events: Vec<(u64, i32)> = Vec::new();
    for (ti, &w) in weights.iter().enumerate() {
        if w == 0 {
            continue;
        }
        for &[start, end] in &time_tables[ti].gaps {
            if start < end {
                events.push((start, w));
                events.push((end, -w));
            }
        }
    }
    if events.is_empty() {
        return Vec::new();
    }
    events.sort_unstable_by_key(|&(t, delta)| (t, delta));

    let mut merged: Vec<CliTimelineGap> = Vec::new();
    let mut active: i32 = 0;
    let mut i = 0usize;
    while i < events.len() {
        let t = events[i].0;
        let mut hit_zero = false;
        while i < events.len() && events[i].0 == t {
            active += events[i].1;
            if active == 0 {
                hit_zero = true;
            }
            i += 1;
        }
        if i < events.len() && active > 0 {
            let next_t = events[i].0;
            if next_t > t {
                let kind = if active as usize >= total_tracks {
                    CliTimelineGapKind::All
                } else {
                    CliTimelineGapKind::Partial
                };
                if !hit_zero {
                    if let Some(last) = merged.last_mut() {
                        if last.end_ns == t && last.kind == kind {
                            last.end_ns = next_t;
                            continue;
                        }
                    }
                }
                merged.push(CliTimelineGap { start_ns: t, end_ns: next_t, kind });
            }
        }
    }
    merged
}

fn find_active_timeline_gap(
    gaps: &[CliTimelineGap],
    t: u64,
    duration_ns: u64,
    overall: CliReplayOverallStatus,
) -> Option<(u64, u64)> {
    if gaps.is_empty() {
        return None;
    }
    let desired_kind = match overall {
        CliReplayOverallStatus::PartialGap => CliTimelineGapKind::Partial,
        CliReplayOverallStatus::AllGap | CliReplayOverallStatus::NoData => CliTimelineGapKind::All,
        CliReplayOverallStatus::Valid => return None,
    };
    let idx = gaps.partition_point(|g| g.end_ns < t);
    if let Some(g) = gaps.get(idx) {
        if g.start_ns < t && t < g.end_ns {
            return Some((g.start_ns, g.end_ns));
        }
    }
    if t == 0 {
        if let Some(g) = gaps.first() {
            if g.start_ns == 0 {
                return Some((g.start_ns, g.end_ns));
            }
        }
    }
    if t == duration_ns {
        if let Some(g) = gaps.last() {
            if g.end_ns == duration_ns {
                return Some((g.start_ns, g.end_ns));
            }
        }
    }
    let mut fallback: Option<(u64, u64)> = None;
    for offset in 0..=1usize {
        if let Some(g) = gaps.get(idx + offset) {
            if g.start_ns <= t && t <= g.end_ns {
                if g.kind == desired_kind {
                    return Some((g.start_ns, g.end_ns));
                }
                fallback.get_or_insert((g.start_ns, g.end_ns));
            }
        }
    }
    fallback
}

fn slerp_shortest_arc(a: [f64; 4], b: [f64; 4], alpha: f64) -> [f64; 4] {
    let mut dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
    let mut b2 = b;
    if dot < 0.0 {
        dot = -dot;
        b2 = [-b[0], -b[1], -b[2], -b[3]];
    }
    if dot > 0.999_999_99 {
        return quat_normalize([
            a[0] + (b2[0] - a[0]) * alpha,
            a[1] + (b2[1] - a[1]) * alpha,
            a[2] + (b2[2] - a[2]) * alpha,
            a[3] + (b2[3] - a[3]) * alpha,
        ]);
    }
    let theta = dot.clamp(-1.0, 1.0).acos();
    let sin_t = theta.sin();
    let wa = ((1.0 - alpha) * theta).sin() / sin_t;
    let wb = (alpha * theta).sin() / sin_t;
    quat_normalize([
        wa * a[0] + wb * b2[0],
        wa * a[1] + wb * b2[1],
        wa * a[2] + wb * b2[2],
        wa * a[3] + wb * b2[3],
    ])
}

fn resolve_active_roots(
    root: &Value,
    node_count: usize,
    parent_of: &[Option<usize>],
) -> Result<Vec<usize>, String> {
    if let Some(sv) = root.get("scenes").filter(|v| !v.is_null()) {
        let scenes = sv.as_array().ok_or_else(|| "glTF `scenes` must be an array".to_string())?;
        if !scenes.is_empty() {
            let scene_idx = match root.get("scene").filter(|v| !v.is_null()) {
                None => 0usize,
                Some(v) => v.as_u64().and_then(|x| usize::try_from(x).ok()).ok_or_else(|| {
                    format!("glTF `scene` index must be a non-negative integer, got {v}")
                })?,
            };
            let scene = scenes
                .get(scene_idx)
                .ok_or_else(|| format!("glTF scene index {scene_idx} out of bounds"))?;
            let Some(nv) = scene.get("nodes").filter(|v| !v.is_null()) else {
                return Ok(Vec::new());
            };
            let raw_roots = nv
                .as_array()
                .ok_or_else(|| format!("glTF scenes[{scene_idx}].nodes must be an array"))?;
            let mut roots = Vec::with_capacity(raw_roots.len());
            let mut seen_roots = HashSet::with_capacity(raw_roots.len());
            for v in raw_roots {
                let ni = v
                    .as_u64()
                    .and_then(|x| usize::try_from(x).ok())
                    .filter(|&x| x < node_count)
                    .ok_or_else(|| format!("invalid scene root index {v}"))?;
                if parent_of[ni].is_some() {
                    return Err(format!(
                        "scene root node {ni} is also referenced as a child of another node"
                    ));
                }
                if !seen_roots.insert(ni) {
                    return Err(format!("scene root node {ni} is listed more than once"));
                }
                roots.push(ni);
            }
            return Ok(roots);
        }
    } else if root.get("scene").is_some_and(|v| !v.is_null()) {
        return Err("glTF specifies `scene` without a `scenes` array".to_string());
    }
    Ok((0..node_count).filter(|&i| parent_of[i].is_none()).collect())
}

fn parse_robot_source_frame(node: &Value, ni: usize) -> Result<Option<String>, String> {
    let Some(rob) = node
        .get("extras")
        .and_then(|e| e.get("threeLive"))
        .and_then(|t| t.get("robotics"))
        .filter(|v| !v.is_null())
    else {
        return Ok(None);
    };
    let Some(sf) = rob.get("sourceFrame").filter(|v| !v.is_null()) else {
        return Ok(None);
    };
    let s = sf.as_str().map(str::trim).filter(|s| !s.is_empty()).ok_or_else(|| {
        format!("node {ni}: extras.threeLive.robotics.sourceFrame must be a non-empty string")
    })?;
    Ok(Some(s.to_string()))
}

fn node_semantic_type(node: &Value) -> Option<String> {
    node.get("extras")
        .and_then(|e| e.get("semanticType"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

fn extract_semantic_id(node: &Value) -> Option<String> {
    let pick = |v: &Value| v.as_str().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
    let e = node.get("extras")?.as_object()?;
    e.get("semanticId").and_then(pick).or_else(|| {
        e.get("threeLive")
            .and_then(Value::as_object)
            .and_then(|tl| tl.get("semanticId"))
            .and_then(pick)
    })
}

fn resolve_node_id(node: &Value, ni: usize, prefix: &str) -> String {
    if let Some(sid) = extract_semantic_id(node) {
        return sid;
    }
    if let Some(name) =
        node.get("name").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty())
    {
        return name.to_string();
    }
    format!("{prefix}_{ni}")
}

fn ros_pose_to_gltf(pose: Pose3d) -> Pose3d {
    (
        quat_rotate(Q_ROS_TO_GLTF_FRONT_Z, pose.0),
        quat_normalize(quat_mul(Q_ROS_TO_GLTF_FRONT_Z, pose.1)),
    )
}

fn extract_soft_node_local_tq(node: &Value) -> ([f64; 3], [f64; 4]) {
    let mut t = [0.0f64; 3];
    let mut q = [0.0f64, 0.0, 0.0, 1.0];
    if let Some(arr) = node.get("translation").and_then(Value::as_array) {
        if arr.len() == 3 {
            if let (Some(x), Some(y), Some(z)) = (arr[0].as_f64(), arr[1].as_f64(), arr[2].as_f64())
            {
                if x.is_finite() && y.is_finite() && z.is_finite() {
                    t = [x, y, z];
                }
            }
        }
    }
    if let Some(arr) = node.get("rotation").and_then(Value::as_array) {
        if arr.len() == 4 {
            if let (Some(x), Some(y), Some(z), Some(w)) =
                (arr[0].as_f64(), arr[1].as_f64(), arr[2].as_f64(), arr[3].as_f64())
            {
                let len = (x * x + y * y + z * z + w * w).sqrt();
                if len.is_finite() && len > 1e-12 {
                    q = [x / len, y / len, z / len, w / len];
                }
            }
        }
    }
    (t, q)
}

fn parse_node_bind_trs(ni: usize, node: &Value) -> Result<([f64; 3], [f64; 4], f64), String> {
    let has_matrix = node.get("matrix").is_some_and(|v| !v.is_null());
    let has_trs = node.get("translation").is_some_and(|v| !v.is_null())
        || node.get("rotation").is_some_and(|v| !v.is_null())
        || node.get("scale").is_some_and(|v| !v.is_null());
    if has_matrix && has_trs {
        return Err(format!("node {ni}: cannot specify both `matrix` and TRS (glTF 2.0 §5.22)"));
    }
    if has_matrix {
        let arr = node["matrix"]
            .as_array()
            .filter(|a| a.len() == 16)
            .ok_or_else(|| format!("node {ni}: matrix must have 16 numbers"))?;
        let mut m = [0.0f64; 16];
        for (k, v) in arr.iter().enumerate() {
            m[k] = v
                .as_f64()
                .filter(|x| x.is_finite())
                .ok_or_else(|| format!("node {ni}: matrix[{k}] must be finite"))?;
        }
        if m[3].abs() > 1e-5
            || m[7].abs() > 1e-5
            || m[11].abs() > 1e-5
            || (m[15] - 1.0).abs() > 1e-5
        {
            return Err(format!("node {ni}: matrix must be affine"));
        }
        let c0 = [m[0], m[1], m[2]];
        let c1 = [m[4], m[5], m[6]];
        let c2 = [m[8], m[9], m[10]];
        let sx = len3(c0);
        let sy = len3(c1);
        let sz = len3(c2);
        let min_s = sx.min(sy).min(sz);
        let max_s = sx.max(sy).max(sz);
        if !min_s.is_finite() || !max_s.is_finite() || min_s <= 1e-6 {
            return Err(format!("node {ni}: degenerate matrix scale"));
        }
        let u0 = [c0[0] / sx, c0[1] / sx, c0[2] / sx];
        let u1 = [c1[0] / sy, c1[1] / sy, c1[2] / sy];
        let u2 = [c2[0] / sz, c2[1] / sz, c2[2] / sz];
        if dot3(u0, cross3(u1, u2)) <= 0.0 {
            return Err(format!(
                "node {ni}: reflected matrix (negative determinant) not supported"
            ));
        }
        if dot3(u0, u1).abs() > 1e-4 || dot3(u0, u2).abs() > 1e-4 || dot3(u1, u2).abs() > 1e-4 {
            return Err(format!("node {ni}: sheared matrix is not supported"));
        }
        if (max_s - min_s) / max_s > 1e-4 {
            return Err(format!("node {ni}: non-uniform matrix scale is not supported"));
        }
        return Ok((
            [m[12], m[13], m[14]],
            mat3_cols_to_quat(u0, u1, u2),
            sx / 3.0 + sy / 3.0 + sz / 3.0,
        ));
    }
    let t = match node.get("translation").filter(|v| !v.is_null()) {
        None => [0.0, 0.0, 0.0],
        Some(v) => parse_vec3(v, &format!("node {ni} translation"))?,
    };
    let q = match node.get("rotation").filter(|v| !v.is_null()) {
        None => [0.0, 0.0, 0.0, 1.0],
        Some(v) => {
            let arr = v
                .as_array()
                .filter(|a| a.len() == 4)
                .ok_or_else(|| format!("node {ni} rotation must have 4 numbers"))?;
            let mut raw = [0.0f64; 4];
            for (k, x) in arr.iter().enumerate() {
                raw[k] = x
                    .as_f64()
                    .filter(|f| f.is_finite())
                    .ok_or_else(|| format!("node {ni} rotation[{k}] must be finite"))?;
            }
            normalize4(raw).ok_or_else(|| format!("node {ni}: zero-length rotation quaternion"))?
        }
    };
    let mut scale = 1.0;
    if let Some(sv) = node.get("scale").filter(|v| !v.is_null()) {
        let s = parse_vec3(sv, &format!("node {ni} scale"))?;
        if s[0] <= 1e-6 || s[1] <= 1e-6 || s[2] <= 1e-6 {
            return Err(format!("node {ni}: non-positive scale is not supported"));
        }
        let min_s = s[0].min(s[1]).min(s[2]);
        let max_s = s[0].max(s[1]).max(s[2]);
        if (max_s - min_s) / max_s > 1e-4 {
            return Err(format!("node {ni}: non-uniform scale is not supported"));
        }
        scale = s[0] / 3.0 + s[1] / 3.0 + s[2] / 3.0;
    }
    Ok((t, q, scale))
}

fn parse_opt_finite(val: Option<&Value>, label: &str) -> Result<Option<f64>, String> {
    match val {
        None | Some(Value::Null) => Ok(None),
        Some(v) => v
            .as_f64()
            .filter(|x| x.is_finite())
            .map(Some)
            .ok_or_else(|| format!("{label} must be a finite number")),
    }
}

fn parse_vec3(val: &Value, label: &str) -> Result<[f64; 3], String> {
    let arr = val
        .as_array()
        .filter(|a| a.len() == 3)
        .ok_or_else(|| format!("{label} must be a 3-number array"))?;
    let mut out = [0.0f64; 3];
    for (i, v) in arr.iter().enumerate() {
        out[i] = v
            .as_f64()
            .filter(|x| x.is_finite())
            .ok_or_else(|| format!("{label}[{i}] must be finite"))?;
    }
    Ok(out)
}

fn dot3(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn cross3(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

fn len3(v: [f64; 3]) -> f64 {
    let m = v[0].abs().max(v[1].abs()).max(v[2].abs());
    if m == 0.0 || !m.is_finite() {
        return m;
    }
    let (x, y, z) = (v[0] / m, v[1] / m, v[2] / m);
    m * (x * x + y * y + z * z).sqrt()
}

fn normalize3(v: [f64; 3]) -> Option<[f64; 3]> {
    let m = v[0].abs().max(v[1].abs()).max(v[2].abs());
    if !m.is_finite() || m < 1e-12 {
        return None;
    }
    let (x, y, z) = (v[0] / m, v[1] / m, v[2] / m);
    let l = (x * x + y * y + z * z).sqrt();
    if !l.is_finite() || l == 0.0 {
        None
    } else {
        Some([x / l, y / l, z / l])
    }
}

fn normalize4(q: [f64; 4]) -> Option<[f64; 4]> {
    let m = q[0].abs().max(q[1].abs()).max(q[2].abs()).max(q[3].abs());
    if !m.is_finite() || m < 1e-12 {
        return None;
    }
    let (x, y, z, w) = (q[0] / m, q[1] / m, q[2] / m, q[3] / m);
    let l = (x * x + y * y + z * z + w * w).sqrt();
    if !l.is_finite() || l == 0.0 {
        None
    } else {
        Some([x / l, y / l, z / l, w / l])
    }
}

fn quat_mul(a: [f64; 4], b: [f64; 4]) -> [f64; 4] {
    [
        a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
        a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
        a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
        a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
    ]
}

fn quat_normalize(q: [f64; 4]) -> [f64; 4] {
    normalize4(q).unwrap_or([0.0, 0.0, 0.0, 1.0])
}

fn quat_rotate(q: [f64; 4], v: [f64; 3]) -> [f64; 3] {
    let (qx, qy, qz, qw) = (q[0], q[1], q[2], q[3]);
    let tx = 2.0 * (qy * v[2] - qz * v[1]);
    let ty = 2.0 * (qz * v[0] - qx * v[2]);
    let tz = 2.0 * (qx * v[1] - qy * v[0]);
    [
        v[0] + qw * tx + (qy * tz - qz * ty),
        v[1] + qw * ty + (qz * tx - qx * tz),
        v[2] + qw * tz + (qx * ty - qy * tx),
    ]
}

fn mat3_cols_to_quat(x: [f64; 3], y: [f64; 3], z: [f64; 3]) -> [f64; 4] {
    let (m00, m10, m20) = (x[0], x[1], x[2]);
    let (m01, m11, m21) = (y[0], y[1], y[2]);
    let (m02, m12, m22) = (z[0], z[1], z[2]);
    let tr = m00 + m11 + m22;
    let q = if tr > 0.0 {
        let s = (tr + 1.0).sqrt() * 2.0;
        [(m21 - m12) / s, (m02 - m20) / s, (m10 - m01) / s, 0.25 * s]
    } else if m00 > m11 && m00 > m22 {
        let s = (1.0 + m00 - m11 - m22).max(1e-18).sqrt() * 2.0;
        [0.25 * s, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s]
    } else if m11 > m22 {
        let s = (1.0 + m11 - m00 - m22).max(1e-18).sqrt() * 2.0;
        [(m01 + m10) / s, 0.25 * s, (m12 + m21) / s, (m02 - m20) / s]
    } else {
        let s = (1.0 + m22 - m00 - m11).max(1e-18).sqrt() * 2.0;
        [(m02 + m20) / s, (m12 + m21) / s, 0.25 * s, (m10 - m01) / s]
    };
    quat_normalize(q)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pack_glb(json_bytes: &[u8]) -> Vec<u8> {
        let pad = (4 - (json_bytes.len() % 4)) % 4;
        let json_len = json_bytes.len() + pad;
        let total_len = 20 + json_len;
        let mut out = Vec::with_capacity(total_len);
        out.extend_from_slice(b"glTF");
        out.extend_from_slice(&2u32.to_le_bytes());
        out.extend_from_slice(&(total_len as u32).to_le_bytes());
        out.extend_from_slice(&(json_len as u32).to_le_bytes());
        out.extend_from_slice(&0x4E4F_534Au32.to_le_bytes());
        out.extend_from_slice(json_bytes);
        out.resize(total_len, 0x20);
        out
    }

    #[test]
    fn parse_joints_arg_handles_valid_and_invalid_inputs() {
        let parsed = parse_joints_arg("shoulder_pan=0.5, elbow_flex = -0.8 ").unwrap();
        assert_eq!(parsed.len(), 2);
        assert_eq!(parsed[0], ("shoulder_pan".to_string(), 0.5));
        assert_eq!(parsed[1], ("elbow_flex".to_string(), -0.8));
        assert!(parse_joints_arg("").unwrap().is_empty());
        assert!(parse_joints_arg("bad_entry").is_err());
        assert!(parse_joints_arg("j1=NaN").is_err());
        assert!(parse_joints_arg("j1=inf").is_err());
        assert!(parse_joints_arg("j1=0.5,").is_err());
        assert!(parse_joints_arg("j1=0.1,j1=0.2").is_err());
    }

    #[test]
    fn cli_joints_matches_shared_fk_goldens_when_present() {
        let td = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../robotics/testdata");
        let goldens_path = td.join("fk_goldens.json");
        if !goldens_path.exists() {
            return;
        }
        let goldens: Value =
            serde_json::from_str(&std::fs::read_to_string(&goldens_path).unwrap()).unwrap();
        for case in goldens["cases"].as_array().unwrap() {
            if case.get("source").and_then(Value::as_str) == Some("mujoco_mj_forward") {
                continue;
            }
            let model_rel = case["model"].as_str().unwrap();
            let model_bytes = std::fs::read(td.join(model_rel)).unwrap();
            let glb = pack_glb(&model_bytes);
            let gltf: Value = serde_json::from_slice(&model_bytes).unwrap();
            let zero_ov = solve_glb_joints(&glb, "").unwrap();
            let nodes = gltf["nodes"].as_array().unwrap();
            let mut parent = vec![None; nodes.len()];
            for (p, n) in nodes.iter().enumerate() {
                if let Some(ch) = n.get("children").and_then(Value::as_array) {
                    for c in ch {
                        parent[c.as_u64().unwrap() as usize] = Some(p);
                    }
                }
            }
            let j_info: Vec<(String, bool)> = zero_ov
                .iter()
                .map(|ov| {
                    let mut cur = Some(ov.node_index);
                    let mut rid = String::new();
                    while let Some(u) = cur {
                        let n = &nodes[u];
                        if node_semantic_type(n).as_deref() == Some("robotics.robot") {
                            rid = resolve_node_id(n, u, "robot");
                            break;
                        }
                        cur = parent[u];
                    }
                    let j = &nodes[ov.node_index]["extras"]["threeLive"]["robotics"]["joint"];
                    let jid = j["id"].as_str().unwrap();
                    let is_mimic = j.get("mimic").is_some_and(|v| !v.is_null());
                    let qual =
                        if rid.is_empty() { jid.to_string() } else { format!("{rid}/{jid}") };
                    (qual, is_mimic)
                })
                .collect();
            for pose in case["poses"].as_array().unwrap() {
                let inputs = pose["input"].as_array().unwrap();
                let spec = j_info
                    .iter()
                    .zip(inputs.iter())
                    .filter(|((_, is_mimic), _)| !*is_mimic)
                    .map(|((id, _), v)| format!("{id}={}", v.as_f64().unwrap()))
                    .collect::<Vec<_>>()
                    .join(",");
                let solved = solve_glb_joints(&glb, &spec).unwrap();
                let expected = pose["movableLocalTrs"].as_array().unwrap();
                assert_eq!(solved.len(), expected.len());
                for (got, exp) in solved.iter().zip(expected.iter()) {
                    assert_eq!(got.node_index, exp["nodeIndex"].as_u64().unwrap() as usize);
                    let et = exp["translation"].as_array().unwrap();
                    let eq = exp["rotation"].as_array().unwrap();
                    for (&g, e) in got.translation.iter().zip(et.iter()) {
                        assert!((g as f64 - e.as_f64().unwrap()).abs() < 1e-5);
                    }
                    let dot: f64 =
                        (0..4).map(|k| got.rotation[k] as f64 * eq[k].as_f64().unwrap()).sum();
                    assert!(dot.abs() > 0.999999, "rotation mismatch on {model_rel}");
                }
            }
        }
    }

    #[test]
    fn cli_joints_rejects_malformed_hierarchies_matrices_mimics_and_overflows() {
        // 1. Unknown joint lists available joints.
        let valid_one = serde_json::json!({
            "asset": {"version": "2.0"},
            "nodes": [{
                "name": "arm",
                "extras": {
                    "semanticType": "robotics.link",
                    "threeLive": {"robotics": {"version": 1, "joint": {
                        "id": "shoulder", "kind": "revolute", "axis": [0, 0, 1], "lower": -1.0, "upper": 1.0
                    }}}
                }
            }]
        });
        let err =
            solve_glb_joints(&pack_glb(valid_one.to_string().as_bytes()), "bad=0.5").unwrap_err();
        assert!(err.contains("shoulder"), "error should list valid joints: {err}");

        // 2. Cycle in children rejected.
        let cycle = serde_json::json!({
            "asset": {"version": "2.0"},
            "scenes": [{"nodes": [0]}],
            "nodes": [
                {"name": "a", "children": [1], "extras": {"semanticType": "robotics.link", "threeLive": {"robotics": {"version": 1, "joint": {"id": "j0", "kind": "continuous", "axis": [0,0,1]}}}}},
                {"name": "b", "children": [0]}
            ]
        });
        assert!(solve_glb_joints(&pack_glb(cycle.to_string().as_bytes()), "").is_err());

        // 3. Reflected matrix rejected.
        let reflected = serde_json::json!({
            "asset": {"version": "2.0"},
            "nodes": [{
                "name": "a",
                "matrix": [-1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1],
                "extras": {"semanticType": "robotics.link", "threeLive": {"robotics": {"version": 1, "joint": {"id": "j0", "kind": "continuous", "axis": [0,0,1]}}}}
            }]
        });
        assert!(solve_glb_joints(&pack_glb(reflected.to_string().as_bytes()), "").is_err());

        // 4. Continuous joint with limits rejected.
        let bad_cont = serde_json::json!({
            "asset": {"version": "2.0"},
            "nodes": [{
                "name": "a",
                "extras": {"semanticType": "robotics.link", "threeLive": {"robotics": {"version": 1, "joint": {"id": "j0", "kind": "continuous", "axis": [0,0,1], "lower": -1.0, "upper": 1.0}}}}
            }]
        });
        assert!(solve_glb_joints(&pack_glb(bad_cont.to_string().as_bytes()), "").is_err());

        // 5. Setting a mimic joint directly via --joints is rejected with driver hint.
        let mimic_glb = serde_json::json!({
            "asset": {"version": "2.0"},
            "nodes": [
                {"name": "a", "extras": {"semanticType": "robotics.link", "threeLive": {"robotics": {"version": 1, "joint": {"id": "driver", "kind": "prismatic", "axis": [1,0,0], "lower": 0.0, "upper": 0.1}}}}},
                {"name": "b", "extras": {"semanticType": "robotics.link", "threeLive": {"robotics": {"version": 1, "joint": {"id": "follower", "kind": "prismatic", "axis": [1,0,0], "lower": 0.0, "upper": 0.1, "mimic": {"joint": "driver", "multiplier": 1.0}}}}}}
            ]
        });
        let m_err = solve_glb_joints(&pack_glb(mimic_glb.to_string().as_bytes()), "follower=0.05")
            .unwrap_err();
        assert!(m_err.contains("driver"), "mimic error should name driver: {m_err}");

        // 6. Prismatic overflow past f32::MAX rejected.
        let huge_prismatic = serde_json::json!({
            "asset": {"version": "2.0"},
            "nodes": [{
                "name": "a",
                "extras": {"semanticType": "robotics.link", "threeLive": {"robotics": {"version": 1, "joint": {"id": "slide", "kind": "prismatic", "axis": [1,0,0], "lower": 0.0, "upper": 1e300}}}}
            }]
        });
        assert!(solve_glb_joints(&pack_glb(huge_prismatic.to_string().as_bytes()), "slide=1e50")
            .is_err());
    }

    #[test]
    fn cli_joints_poses_so101_glb_and_changes_rendered_pixels() {
        let so101 = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../examples/robotics/assets/so101.glb");
        if !so101.exists() {
            return;
        }
        let glb = std::fs::read(&so101).unwrap();
        let home_scene = three_live_compiler::read_glb(&glb).unwrap();
        let mut posed_scene = home_scene.clone();
        let ov = solve_glb_joints(&glb, "shoulder_pan=0.7,elbow_flex=0.9,gripper=1.1").unwrap();
        apply_joint_overrides(&mut posed_scene, &ov);

        let opts = three_live_compiler::RenderOptions {
            width: 128,
            height: 128,
            view: three_live_compiler::RenderViewMode::Iso,
            ..Default::default()
        };
        let (hw, hh, home_rgba) = three_live_compiler::render_scene_rgba(&home_scene, &opts);
        let (pw, ph, posed_rgba) = three_live_compiler::render_scene_rgba(&posed_scene, &opts);
        assert_eq!((hw, hh), (pw, ph));
        assert_eq!(home_rgba.len(), posed_rgba.len());
        let diff_pixels = home_rgba
            .chunks_exact(4)
            .zip(posed_rgba.chunks_exact(4))
            .filter(|(a, b)| a != b)
            .count();
        assert!(
            diff_pixels > 500,
            "expected posed SO-101 render to differ significantly from home (diff_pixels={diff_pixels})"
        );
    }

    fn pack_glb_with_embedded_tlrec(json_bytes: &[u8], tlrec: &[u8]) -> Vec<u8> {
        let mut root: Value = serde_json::from_slice(json_bytes).unwrap();
        let bin_pad = (8 - (tlrec.len() % 8)) % 8;
        let mut bin = Vec::with_capacity(tlrec.len() + bin_pad);
        bin.extend_from_slice(tlrec);
        bin.resize(tlrec.len() + bin_pad, 0);
        root["buffers"] = serde_json::json!([{ "byteLength": bin.len() }]);
        root["bufferViews"] =
            serde_json::json!([{ "buffer": 0, "byteOffset": 0, "byteLength": tlrec.len() }]);
        if root.get("scenes").and_then(Value::as_array).is_none_or(|a| a.is_empty()) {
            root["scenes"] = serde_json::json!([{ "nodes": [0] }]);
            root["scene"] = serde_json::json!(0);
        }
        let si = root.get("scene").and_then(Value::as_u64).unwrap_or(0) as usize;
        root["scenes"][si]["extras"]["threeLive"]["robotics"]["recording"] = serde_json::json!({
            "version": 1,
            "bufferView": 0,
            "byteLength": tlrec.len()
        });
        let raw_json = serde_json::to_vec(&root).unwrap();
        let mut json_len = raw_json.len();
        while json_len % 8 != 4 {
            json_len += 1;
        }
        let total_len = 20 + json_len + 8 + bin.len();
        let mut out = Vec::with_capacity(total_len);
        out.extend_from_slice(b"glTF");
        out.extend_from_slice(&2u32.to_le_bytes());
        out.extend_from_slice(&(total_len as u32).to_le_bytes());
        out.extend_from_slice(&(json_len as u32).to_le_bytes());
        out.extend_from_slice(&0x4E4F_534Au32.to_le_bytes());
        out.extend_from_slice(&raw_json);
        out.resize(20 + json_len, 0x20);
        out.extend_from_slice(&(bin.len() as u32).to_le_bytes());
        out.extend_from_slice(&0x004E_4942u32.to_le_bytes());
        out.extend_from_slice(&bin);
        out
    }

    #[test]
    fn cli_recording_matches_replay_goldens_seek_vs_play_and_embedded_glb() {
        let td = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../robotics/testdata");
        let goldens_path = td.join("replay_goldens.json");
        if !goldens_path.exists() {
            return;
        }
        let goldens: Value =
            serde_json::from_str(&std::fs::read_to_string(&goldens_path).unwrap()).unwrap();
        let j_tol = goldens["jointTolerance"].as_f64().unwrap();
        let pos_tol = goldens["positionToleranceMeters"].as_f64().unwrap().max(1e-5);
        let rot_tol = goldens["rotationToleranceRadians"].as_f64().unwrap().max(1e-5);

        let quat_angle = |a: [f32; 4], b: [f64; 4]| -> f64 {
            let na = quat_normalize([a[0] as f64, a[1] as f64, a[2] as f64, a[3] as f64]);
            let nb = quat_normalize(b);
            let dot = na[0] * nb[0] + na[1] * nb[1] + na[2] * nb[2] + na[3] * nb[3];
            let s = if dot < 0.0 { -1.0 } else { 1.0 };
            let diff = (0..4).map(|k| (na[k] - s * nb[k]).powi(2)).sum::<f64>().sqrt();
            let sum = (0..4).map(|k| (na[k] + s * nb[k]).powi(2)).sum::<f64>().sqrt();
            2.0 * diff.atan2(sum)
        };

        for case in goldens["cases"].as_array().unwrap() {
            let name = case["name"].as_str().unwrap();
            let model_bytes = std::fs::read(td.join(case["model"].as_str().unwrap())).unwrap();
            let tlrec_bytes = std::fs::read(td.join(case["recording"].as_str().unwrap())).unwrap();
            let glb = pack_glb(&model_bytes);
            let emb_glb = pack_glb_with_embedded_tlrec(&model_bytes, &tlrec_bytes);

            assert!(bind_embedded_glb_recording(&glb).unwrap().is_none());
            let standalone = bind_glb_recording(&glb, &tlrec_bytes).unwrap();
            let embedded = bind_embedded_glb_recording(&emb_glb).unwrap().unwrap();
            assert_eq!(standalone.duration_ns(), case["durationNs"].as_u64().unwrap());
            assert_eq!(embedded.duration_ns(), standalone.duration_ns());

            let samples = case["samples"].as_array().unwrap();
            let mut forward = HashMap::new();
            for s in samples {
                let q_t = s["queryTimeNs"].as_u64().unwrap();
                let res = standalone.sample_at(q_t).unwrap();
                forward.insert(q_t, res);
            }
            // Reverse seek order -> assert bit-exact seek-vs-play equivalence & embedded parity!
            for s in samples.iter().rev() {
                let q_t = s["queryTimeNs"].as_u64().unwrap();
                let rev = embedded.sample_at(q_t).unwrap();
                let fwd = &forward[&q_t];
                assert_eq!(rev.time_ns, fwd.time_ns, "{name} t={q_t}");
                assert_eq!(rev.overall_status, fwd.overall_status, "{name} t={q_t}");
                assert_eq!(rev.resolved_joints, fwd.resolved_joints, "{name} t={q_t}");

                let exp_status = match s["overallStatus"].as_str().unwrap() {
                    "valid" => CliReplayOverallStatus::Valid,
                    "partial_gap" => CliReplayOverallStatus::PartialGap,
                    "all_gap" => CliReplayOverallStatus::AllGap,
                    _ => CliReplayOverallStatus::NoData,
                };
                assert_eq!(rev.overall_status, exp_status, "{name} t={q_t}");
                let exp_gap = s["activeGap"]
                    .as_array()
                    .map(|a| (a[0].as_u64().unwrap(), a[1].as_u64().unwrap()));
                assert_eq!(rev.active_gap, exp_gap, "{name} t={q_t} activeGap");
                let exp_j = s["resolvedJoints"].as_array().unwrap();
                for (ji, ej) in exp_j.iter().enumerate() {
                    assert!(
                        (rev.resolved_joints[ji] - ej.as_f64().unwrap()).abs() <= j_tol,
                        "{name} t={q_t} joint[{ji}]"
                    );
                }

                // Verify both rootLocalTrs (mobile /tf) and movableLocalTrs against goldens!
                let exp_roots = s["rootLocalTrs"].as_array().unwrap();
                let exp_mov = s["movableLocalTrs"].as_array().unwrap();
                assert_eq!(
                    rev.overrides.len(),
                    exp_roots.len() + exp_mov.len(),
                    "{name} t={q_t} override count"
                );
                for (idx, exp_trs) in exp_roots.iter().chain(exp_mov.iter()).enumerate() {
                    let ov = &rev.overrides[idx];
                    let et = exp_trs["translation"].as_array().unwrap();
                    let eq = exp_trs["rotation"].as_array().unwrap();
                    for a in 0..3 {
                        assert!(
                            (ov.translation[a] as f64 - et[a].as_f64().unwrap()).abs() <= pos_tol,
                            "{name} t={q_t} override[{idx}].t[{a}]"
                        );
                    }
                    let ang = quat_angle(
                        ov.rotation,
                        [
                            eq[0].as_f64().unwrap(),
                            eq[1].as_f64().unwrap(),
                            eq[2].as_f64().unwrap(),
                            eq[3].as_f64().unwrap(),
                        ],
                    );
                    assert!(ang <= rot_tol, "{name} t={q_t} override[{idx}] rot err={ang}");
                }
            }
        }

        // Regression tests for audit findings: staggered overlapping active_gap,
        // non-ros-rep103 sourceFrame rejection, multi-robot "*" unmatched, negative i64 startTimeNs,
        // empty recording with omitted timeTables, and extreme-value lerp_f64.
        let two_joint_gltf = serde_json::json!({
            "asset": { "version": "2.0" },
            "scenes": [{ "nodes": [0] }],
            "scene": 0,
            "nodes": [
                {
                    "name": "r0",
                    "children": [1, 2],
                    "extras": { "semanticType": "robotics.robot", "semanticId": "r0", "threeLive": { "robotics": { "version": 1, "sourceFrame": "ros-rep103" } } }
                },
                {
                    "name": "l1",
                    "extras": { "semanticType": "robotics.link", "semanticId": "l1", "threeLive": { "robotics": { "version": 1, "joint": { "id": "j1", "kind": "revolute", "axis": [0,0,1], "lower": -3.0, "upper": 3.0 } } } }
                },
                {
                    "name": "l2",
                    "extras": { "semanticType": "robotics.link", "semanticId": "l2", "threeLive": { "robotics": { "version": 1, "joint": { "id": "j2", "kind": "revolute", "axis": [0,0,1], "lower": -3.0, "upper": 3.0 } } } }
                }
            ]
        });
        let glb_2j = pack_glb(&serde_json::to_vec(&two_joint_gltf).unwrap());

        let pack_tlrec = |hdr: Value, payload: &[u8]| -> Vec<u8> {
            let mut hb = serde_json::to_vec(&hdr).unwrap();
            while !hb.len().is_multiple_of(8) {
                hb.push(b' ');
            }
            let mut pb = payload.to_vec();
            while !pb.len().is_multiple_of(8) {
                pb.push(0);
            }
            let mut out = Vec::with_capacity(16 + hb.len() + pb.len());
            out.extend_from_slice(b"TLRC");
            out.extend_from_slice(&1u16.to_le_bytes());
            out.extend_from_slice(&0u16.to_le_bytes());
            out.extend_from_slice(&(hb.len() as u32).to_le_bytes());
            out.extend_from_slice(&(pb.len() as u32).to_le_bytes());
            out.extend_from_slice(&hb);
            out.extend_from_slice(&pb);
            out
        };

        // Staggered overlapping gaps: j1 gap [1s, 3s], j2 gap [2s, 4s] -> at t=2.5s active_gap=(2s, 3s).
        let mut p = Vec::new();
        let t0_off = p.len();
        for ts in [0u64, 1_000_000_000, 3_000_000_000, 5_000_000_000] {
            p.extend_from_slice(&ts.to_le_bytes());
        }
        let t1_off = p.len();
        for ts in [0u64, 2_000_000_000, 4_000_000_000, 5_000_000_000] {
            p.extend_from_slice(&ts.to_le_bytes());
        }
        let v0_off = p.len();
        for v in [0.0f64, 0.5, 1.0, 1.5] {
            p.extend_from_slice(&v.to_le_bytes());
        }
        let v1_off = p.len();
        for v in [0.0f64, -0.5, -1.0, -1.5] {
            p.extend_from_slice(&v.to_le_bytes());
        }
        let stag_rec = pack_tlrec(
            serde_json::json!({
                "version": 1,
                "sourceFormat": "synthetic",
                "startTimeNs": "-42",
                "durationNs": 5_000_000_000u64,
                "timeTables": [
                    { "count": 4, "byteOffset": t0_off, "gaps": [[1_000_000_000u64, 3_000_000_000u64]] },
                    { "count": 4, "byteOffset": t1_off, "gaps": [[2_000_000_000u64, 4_000_000_000u64]] }
                ],
                "jointTracks": [
                    { "jointId": "j1", "timeTable": 0, "interpolation": "linear", "valueType": "f64", "byteOffset": v0_off },
                    { "jointId": "j2", "timeTable": 1, "interpolation": "linear", "valueType": "f64", "byteOffset": v1_off }
                ],
                "basePoseTracks": []
            }),
            &p,
        );
        let bound_stag = bind_glb_recording(&glb_2j, &stag_rec).unwrap();
        let s_mid = bound_stag.sample_at(2_500_000_000).unwrap();
        assert_eq!(s_mid.overall_status, CliReplayOverallStatus::AllGap);
        assert_eq!(s_mid.active_gap, Some((2_000_000_000, 3_000_000_000)));
        let s_part = bound_stag.sample_at(1_500_000_000).unwrap();
        assert_eq!(s_part.overall_status, CliReplayOverallStatus::PartialGap);
        assert_eq!(s_part.active_gap, Some((1_000_000_000, 2_000_000_000)));

        // Non-ros-rep103 sourceFrame rejects basePoseTrack binding.
        let mut bad_sf = two_joint_gltf.clone();
        bad_sf["nodes"][0]["extras"]["threeLive"]["robotics"]["sourceFrame"] =
            serde_json::json!("custom-yup");
        let glb_bad_sf = pack_glb(&serde_json::to_vec(&bad_sf).unwrap());
        let mut bp = Vec::new();
        bp.extend_from_slice(&0u64.to_le_bytes());
        for f in [0.0f64, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0] {
            bp.extend_from_slice(&f.to_le_bytes());
        }
        let base_rec = pack_tlrec(
            serde_json::json!({
                "version": 1,
                "sourceFormat": "synthetic",
                "durationNs": 1_000_000_000u64,
                "timeTables": [{ "count": 1, "byteOffset": 0, "gaps": [] }],
                "jointTracks": [],
                "basePoseTracks": [{ "robotId": "*", "frame": "ros-rep103", "timeTable": 0, "interpolation": "linear", "byteOffset": 8 }]
            }),
            &bp,
        );
        assert!(bind_glb_recording(&glb_bad_sf, &base_rec).is_err());

        // Empty recording omitting `timeTables` is accepted (matches robotics/core).
        let empty_rec = pack_tlrec(
            serde_json::json!({ "version": 1, "sourceFormat": "synthetic", "durationNs": 0 }),
            &[],
        );
        let bound_empty = bind_glb_recording(&glb_2j, &empty_rec).unwrap();
        assert_eq!(
            bound_empty.sample_at(0).unwrap().overall_status,
            CliReplayOverallStatus::NoData
        );

        // Overflow-safe linear interpolation matches robotics/core.
        assert!(lerp_f64(-1e308, 1e308, 0.5).is_finite());

        // Verify SO-101 demo recording replay binds cleanly, detects its interior gap, and changes
        // rendered pixels across timestamps!
        let so101 = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../examples/robotics/assets/so101.glb");
        let rec_path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../examples/robotics/assets/so101_pick_demo.tlrec");
        if so101.exists() && rec_path.exists() {
            let glb = std::fs::read(&so101).unwrap();
            let rec = std::fs::read(&rec_path).unwrap();
            let bound = bind_glb_recording(&glb, &rec).unwrap();
            assert_eq!(bound.duration_ns(), 6_000_000_000);
            let base_scene = three_live_compiler::read_glb(&glb).unwrap();
            let mut s0 = base_scene.clone();
            let mut s1 = base_scene;
            let p0 = bound.sample_at(0).unwrap();
            let p_gap = bound.sample_at(2_950_000_000).unwrap();
            let p1 = bound.sample_at(1_600_000_000).unwrap();
            assert_eq!(p0.overall_status, CliReplayOverallStatus::Valid);
            assert_eq!(p0.active_gap, None);
            assert_eq!(p_gap.overall_status, CliReplayOverallStatus::AllGap);
            assert_eq!(p_gap.active_gap, Some((2_200_000_000, 3_700_000_000)));
            assert_eq!(p1.overall_status, CliReplayOverallStatus::Valid);
            // Seek-vs-play equivalence: jumping to gap holds the exact 2.20s sample pose.
            let p_edge = bound.sample_at(2_200_000_000).unwrap();
            assert_eq!(p_gap.resolved_joints, p_edge.resolved_joints);
            apply_joint_overrides(&mut s0, &p0.overrides);
            apply_joint_overrides(&mut s1, &p1.overrides);
            let opts = three_live_compiler::RenderOptions {
                width: 96,
                height: 96,
                view: three_live_compiler::RenderViewMode::Iso,
                ..Default::default()
            };
            let (_, _, img0) = three_live_compiler::render_scene_rgba(&s0, &opts);
            let (_, _, img1) = three_live_compiler::render_scene_rgba(&s1, &opts);
            let diff =
                img0.chunks_exact(4).zip(img1.chunks_exact(4)).filter(|(a, b)| a != b).count();
            assert!(diff > 300, "expected SO-101 replay frames to differ (diff={diff})");
        }
    }

    #[test]
    fn mcp_three_live_render_supports_robotics_joints_and_recordings() {
        let so101 = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../examples/robotics/assets/so101.glb");
        let rec_path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../examples/robotics/assets/so101_pick_demo.tlrec");
        if !so101.exists() || !rec_path.exists() {
            return;
        }
        three_live_compiler::mcp::register_render_pose_hook(mcp_render_pose_hook);

        let call = |args: Value| -> Value {
            let req = serde_json::json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "tools/call",
                "params": { "name": "three_live_render", "arguments": args }
            });
            three_live_compiler::mcp::handle_mcp_request(&req).unwrap()["result"].clone()
        };

        // 1. Default pose vs object `joints` vs string `joints`
        let r_default = call(serde_json::json!({
            "inputPath": so101.to_str().unwrap(),
            "view": "iso",
            "width": 96,
            "height": 96
        }));
        assert_eq!(r_default["isError"], false);
        let r_obj = call(serde_json::json!({
            "inputPath": so101.to_str().unwrap(),
            "joints": { "shoulder_pan": 0.7, "elbow_flex": 0.9, "gripper": 1.1 },
            "view": "iso",
            "width": 96,
            "height": 96
        }));
        assert_eq!(r_obj["isError"], false);
        let r_str = call(serde_json::json!({
            "inputPath": so101.to_str().unwrap(),
            "joints": "shoulder_pan=0.7,elbow_flex=0.9,gripper=1.1",
            "view": "iso",
            "width": 96,
            "height": 96
        }));
        assert_eq!(r_str["isError"], false);
        assert_ne!(r_default["content"][0]["data"], r_obj["content"][0]["data"]);
        assert_eq!(r_obj["content"][0]["data"], r_str["content"][0]["data"]);
        let meta_j: Value =
            serde_json::from_str(r_obj["content"][1]["text"].as_str().unwrap()).unwrap();
        assert_eq!(meta_j["robotics"]["mode"], "joints");
        assert!(meta_j["robotics"]["overriddenNodes"].as_u64().unwrap() >= 6);

        // 2. Recording at interior gap timestamp (2.95s -> all_gap [2.2, 3.7])
        let r_gap = call(serde_json::json!({
            "inputPath": so101.to_str().unwrap(),
            "recording": rec_path.to_str().unwrap(),
            "time": 2.95,
            "view": "quad",
            "width": 128,
            "height": 128
        }));
        assert_eq!(r_gap["isError"], false);
        let meta_gap: Value =
            serde_json::from_str(r_gap["content"][1]["text"].as_str().unwrap()).unwrap();
        assert_eq!(meta_gap["robotics"]["mode"], "recording");
        assert_eq!(meta_gap["robotics"]["overallStatus"], "all_gap");
        assert_eq!(meta_gap["robotics"]["activeGapSec"], serde_json::json!([2.2, 3.7]));

        // 3. Multi-frame recording filmstrip (5 frames over 6.0s hits t=3.0s inside [2.2s, 3.7s] gap)
        let r_strip = call(serde_json::json!({
            "inputPath": so101.to_str().unwrap(),
            "recording": rec_path.to_str().unwrap(),
            "frames": 5,
            "view": "iso",
            "width": 64,
            "height": 64
        }));
        assert_eq!(r_strip["isError"], false);
        let meta_strip: Value =
            serde_json::from_str(r_strip["content"][1]["text"].as_str().unwrap()).unwrap();
        assert_eq!(meta_strip["robotics"]["frames"], 5);
        assert_eq!(meta_strip["robotics"]["gapFrames"], 1);

        // 4. Error cases: joints+recording, time+frames without turntable, recording+triggerSelect,
        // empty joints string, negative time, non-GLB
        assert_eq!(
            call(serde_json::json!({
                "inputPath": so101.to_str().unwrap(),
                "joints": { "shoulder_pan": 0.5 },
                "recording": rec_path.to_str().unwrap()
            }))["isError"],
            true
        );
        assert_eq!(
            call(serde_json::json!({
                "inputPath": so101.to_str().unwrap(),
                "recording": rec_path.to_str().unwrap(),
                "time": 1.0,
                "frames": 4
            }))["isError"],
            true
        );
        assert_eq!(
            call(serde_json::json!({
                "inputPath": so101.to_str().unwrap(),
                "recording": rec_path.to_str().unwrap(),
                "triggerSelect": "btn"
            }))["isError"],
            true
        );
        assert_eq!(
            call(serde_json::json!({
                "inputPath": so101.to_str().unwrap(),
                "joints": "   "
            }))["isError"],
            true
        );
        assert_eq!(
            call(serde_json::json!({
                "inputPath": so101.to_str().unwrap(),
                "recording": rec_path.to_str().unwrap(),
                "time": -0.5
            }))["isError"],
            true
        );
        assert_eq!(
            call(serde_json::json!({
                "code": "scene.add(new THREE.Mesh(new THREE.BoxGeometry(1,1,1), new THREE.MeshStandardMaterial()));",
                "joints": { "shoulder_pan": 0.5 }
            }))["isError"],
            true
        );

        // 5. Audit regression (#4): non-robotics GLB with out-of-range `scene` (accepted by
        // read_glb, rejected by strict bind_embedded_glb_recording) still renders cleanly when
        // RENDER_POSE_HOOK is registered!
        let non_rob_glb = pack_glb(
            br#"{"asset":{"version":"2.0"},"scene":99,"scenes":[{"nodes":[0]}],"nodes":[{"name":"box"}]}"#,
        );
        assert!(bind_embedded_glb_recording(&non_rob_glb).is_err());
        let tmp_glb = std::env::temp_dir().join("three_live_mcp_non_robotics_regression.glb");
        std::fs::write(&tmp_glb, &non_rob_glb).unwrap();
        let r_non_rob = call(serde_json::json!({
            "inputPath": tmp_glb.to_str().unwrap(),
            "view": "iso",
            "width": 64,
            "height": 64
        }));
        let _ = std::fs::remove_file(&tmp_glb);
        assert_eq!(r_non_rob["isError"], false, "unexpected non-robotics GLB error: {r_non_rob}");

        // 6. Audit regression (#6): `reference` + `joints` preserves `meta["robotics"]`.
        let ref_png =
            format!("data:image/png;base64,{}", r_default["content"][0]["data"].as_str().unwrap());
        let r_ref = call(serde_json::json!({
            "inputPath": so101.to_str().unwrap(),
            "joints": { "shoulder_pan": 0.7 },
            "reference": ref_png,
            "view": "iso",
            "height": 96
        }));
        assert_eq!(r_ref["isError"], false);
        let meta_ref: Value =
            serde_json::from_str(r_ref["content"][1]["text"].as_str().unwrap()).unwrap();
        assert_eq!(meta_ref["robotics"]["mode"], "joints");
    }

    #[test]
    fn cli_recording_object_tracks_gltf_ros_gap_and_unmatched() {
        let gltf = serde_json::json!({
            "asset": { "version": "2.0" },
            "scenes": [{ "nodes": [0, 1, 2] }],
            "scene": 0,
            "nodes": [
                {
                    "name": "r0",
                    "extras": {
                        "semanticType": "robotics.robot",
                        "semanticId": "r0",
                        "threeLive": { "robotics": { "version": 1 } }
                    }
                },
                {
                    "name": "cube_a_raw",
                    "translation": [0.1, 0.2, 0.3],
                    "rotation": [0.0, 0.0, 0.0, 1.0],
                    "extras": { "semanticId": "cube_a" }
                },
                {
                    "name": "cube_b",
                    "translation": [0.5, 0.6, 0.7]
                }
            ]
        });
        let glb = pack_glb(&serde_json::to_vec(&gltf).unwrap());

        let pack_tlrec = |hdr: Value, payload: &[u8]| -> Vec<u8> {
            let mut hb = serde_json::to_vec(&hdr).unwrap();
            while !hb.len().is_multiple_of(8) {
                hb.push(b' ');
            }
            let mut pb = payload.to_vec();
            while !pb.len().is_multiple_of(8) {
                pb.push(0);
            }
            let mut out = Vec::with_capacity(16 + hb.len() + pb.len());
            out.extend_from_slice(b"TLRC");
            out.extend_from_slice(&1u16.to_le_bytes());
            out.extend_from_slice(&0u16.to_le_bytes());
            out.extend_from_slice(&(hb.len() as u32).to_le_bytes());
            out.extend_from_slice(&(pb.len() as u32).to_le_bytes());
            out.extend_from_slice(&hb);
            out.extend_from_slice(&pb);
            out
        };

        let mut p = Vec::new();
        // Leading gap [0, 1s], valid [1s, 2s], interior gap [2s, 4s], valid at 4s.
        let t_off = p.len();
        for ts in [1_000_000_000u64, 2_000_000_000, 4_000_000_000] {
            p.extend_from_slice(&ts.to_le_bytes());
        }
        let push_pose = |buf: &mut Vec<u8>, t: [f64; 3], q: [f64; 4]| {
            for v in t {
                buf.extend_from_slice(&v.to_le_bytes());
            }
            for v in q {
                buf.extend_from_slice(&v.to_le_bytes());
            }
        };
        // cube_a in gltf frame
        let oa_off = p.len();
        push_pose(&mut p, [1.0, 2.0, 3.0], [0.0, 0.0, 0.0, 1.0]);
        push_pose(&mut p, [3.0, 4.0, 5.0], [0.0, 1.0, 0.0, 0.0]);
        push_pose(&mut p, [9.0, 9.0, 9.0], [0.0, 0.0, 0.0, 1.0]);
        // cube_b in ros-rep103 frame: (+1, 0, 0) ROS -> (0, 0, +1) glTF? Check with Q_ROS_TO_GLTF_FRONT_Z
        let ob_off = p.len();
        push_pose(&mut p, [1.0, 2.0, 3.0], [0.0, 0.0, 0.0, 1.0]);
        push_pose(&mut p, [1.0, 2.0, 3.0], [0.0, 0.0, 0.0, 1.0]);
        push_pose(&mut p, [4.0, 5.0, 6.0], [0.0, 0.0, 0.0, 1.0]);

        let rec = pack_tlrec(
            serde_json::json!({
                "version": 1,
                "sourceFormat": "synthetic",
                "durationNs": 4_000_000_000u64,
                "timeTables": [{
                    "count": 3,
                    "byteOffset": t_off,
                    "gaps": [[2_000_000_000u64, 4_000_000_000u64]]
                }],
                "jointTracks": [],
                "basePoseTracks": [],
                "objectTracks": [
                    { "nodeId": "cube_a", "frame": "gltf", "timeTable": 0, "interpolation": "linear", "byteOffset": oa_off },
                    { "nodeId": "cube_b", "frame": "ros-rep103", "timeTable": 0, "interpolation": "step", "byteOffset": ob_off },
                    { "nodeId": "nonexistent_prop", "frame": "gltf", "timeTable": 0, "interpolation": "linear", "byteOffset": oa_off }
                ]
            }),
            &p,
        );
        let bound = bind_glb_recording(&glb, &rec).unwrap();

        // Leading gap -> NoData, default/bind TRS preserved.
        let s0 = bound.sample_at(500_000_000).unwrap();
        assert_eq!(s0.overall_status, CliReplayOverallStatus::NoData);
        assert_eq!(s0.active_gap, Some((0, 1_000_000_000)));
        assert_eq!(s0.overrides.len(), 3); // 1 robot root + 2 bound objects (unmatched skipped)
        let ov_a0 = s0.overrides.iter().find(|o| o.node_index == 1).unwrap();
        assert!((ov_a0.translation[0] - 0.1).abs() < 1e-6);
        assert!((ov_a0.translation[1] - 0.2).abs() < 1e-6);
        assert!((ov_a0.translation[2] - 0.3).abs() < 1e-6);

        // Midpoint interpolation at t=1.5s.
        let s1 = bound.sample_at(1_500_000_000).unwrap();
        assert_eq!(s1.overall_status, CliReplayOverallStatus::Valid);
        assert_eq!(s1.active_gap, None);
        let ov_a1 = s1.overrides.iter().find(|o| o.node_index == 1).unwrap();
        assert!((ov_a1.translation[0] - 2.0).abs() < 1e-5);
        assert!((ov_a1.translation[1] - 3.0).abs() < 1e-5);
        assert!((ov_a1.translation[2] - 4.0).abs() < 1e-5);
        let expected_b = ros_pose_to_gltf(([1.0, 2.0, 3.0], [0.0, 0.0, 0.0, 1.0]));
        let ov_b1 = s1.overrides.iter().find(|o| o.node_index == 2).unwrap();
        for k in 0..3 {
            assert!((ov_b1.translation[k] as f64 - expected_b.0[k]).abs() < 1e-5);
        }
        for k in 0..4 {
            assert!((ov_b1.rotation[k] as f64 - expected_b.1[k]).abs() < 1e-5);
        }

        // Interior gap at t=3.0s -> AllGap, holds t=2.0s sample.
        let s_gap = bound.sample_at(3_000_000_000).unwrap();
        assert_eq!(s_gap.overall_status, CliReplayOverallStatus::AllGap);
        assert_eq!(s_gap.active_gap, Some((2_000_000_000, 4_000_000_000)));
        let ov_ag = s_gap.overrides.iter().find(|o| o.node_index == 1).unwrap();
        assert!((ov_ag.translation[0] - 3.0).abs() < 1e-5);
        assert!((ov_ag.translation[1] - 4.0).abs() < 1e-5);
        assert!((ov_ag.translation[2] - 5.0).abs() < 1e-5);

        // Duplicate binding to same node via semanticId and name is rejected.
        let dup_rec = pack_tlrec(
            serde_json::json!({
                "version": 1,
                "sourceFormat": "synthetic",
                "durationNs": 4_000_000_000u64,
                "timeTables": [{ "count": 3, "byteOffset": t_off, "gaps": [] }],
                "objectTracks": [
                    { "nodeId": "cube_a", "frame": "gltf", "timeTable": 0, "interpolation": "linear", "byteOffset": oa_off },
                    { "nodeId": "cube_a_raw", "frame": "gltf", "timeTable": 0, "interpolation": "linear", "byteOffset": oa_off }
                ]
            }),
            &p,
        );
        assert!(bind_glb_recording(&glb, &dup_rec).is_err());

        // Ambiguous node name is rejected.
        let amb_gltf = serde_json::json!({
            "asset": { "version": "2.0" },
            "scenes": [{ "nodes": [0, 1] }],
            "scene": 0,
            "nodes": [{ "name": "dup" }, { "name": "dup" }]
        });
        let amb_glb = pack_glb(&serde_json::to_vec(&amb_gltf).unwrap());
        let amb_rec = pack_tlrec(
            serde_json::json!({
                "version": 1,
                "sourceFormat": "synthetic",
                "durationNs": 4_000_000_000u64,
                "timeTables": [{ "count": 3, "byteOffset": t_off, "gaps": [] }],
                "objectTracks": [
                    { "nodeId": "dup", "frame": "gltf", "timeTable": 0, "interpolation": "linear", "byteOffset": oa_off }
                ]
            }),
            &p,
        );
        assert!(bind_glb_recording(&amb_glb, &amb_rec).is_err());

        // Robot-owned node `r0` is excluded from objectTracks (stays unmatched).
        let rob_rec = pack_tlrec(
            serde_json::json!({
                "version": 1,
                "sourceFormat": "synthetic",
                "durationNs": 4_000_000_000u64,
                "timeTables": [{ "count": 3, "byteOffset": t_off, "gaps": [] }],
                "objectTracks": [
                    { "nodeId": "r0", "frame": "gltf", "timeTable": 0, "interpolation": "linear", "byteOffset": oa_off }
                ]
            }),
            &p,
        );
        let bound_rob = bind_glb_recording(&glb, &rob_rec).unwrap();
        assert_eq!(bound_rob.sample_at(1_500_000_000).unwrap().overrides.len(), 1);
        // only robot root
    }
}
