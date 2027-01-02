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

//! Parser and validator for `extras.threeLive.robotics` (v1) metadata inside binary GLB or glTF JSON.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::fmt;

/// Supported `extras.threeLive.robotics.version`.
pub const ROBOTICS_SCHEMA_VERSION: u32 = 1;

/// Safety limits enforced against malformed or hostile inputs.
pub const MAX_GLTF_JSON_BYTES: usize = 32 * 1024 * 1024;
pub const MAX_NODES: usize = 65_536;
pub const MAX_ROBOTS: usize = 1_024;
pub const MAX_JOINTS: usize = 4_096;
pub const MAX_LINKS: usize = 4_096;
pub const MAX_FRAMES: usize = 4_096;

/// GLB magic (`"glTF"`), JSON chunk type (`"JSON"`), and BIN chunk type (`"BIN\0"`).
pub(crate) const GLB_MAGIC: &[u8; 4] = b"glTF";
const GLB_VERSION_2: u32 = 2;
pub(crate) const GLB_CHUNK_JSON: u32 = 0x4E4F_534A;
pub(crate) const GLB_CHUNK_BIN: u32 = 0x004E_4942;

/// Structured validation or parsing error.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RobotError {
    pub message: String,
}

impl RobotError {
    pub fn new(msg: impl Into<String>) -> Self {
        Self { message: msg.into() }
    }
}

impl fmt::Display for RobotError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for RobotError {}

/// Supported Release 1 joint kinds.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum JointKind {
    Fixed,
    Revolute,
    Continuous,
    Prismatic,
}

/// Linear mimic relationship (`value = multiplier * driver + offset`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MimicSpec {
    pub joint: String,
    pub multiplier: f64,
    pub offset: f64,
}

/// Normalized robot root metadata returned to hosts.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RobotRootMeta {
    pub id: String,
    pub node_index: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_format: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_frame: Option<String>,
}

/// Normalized movable joint metadata returned to hosts (ordered by joint index).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RobotJointMeta {
    pub id: String,
    pub robot_id: String,
    pub node_index: usize,
    pub link_semantic_id: String,
    pub kind: JointKind,
    pub axis: [f64; 3],
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lower: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub upper: Option<f64>,
    pub default_value: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mimic: Option<MimicSpec>,
}

/// Mapping from an entry in `movable_local_trs` back to its glTF node & joint.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MovableNodeMeta {
    pub node_index: usize,
    pub joint_index: usize,
    pub joint_id: String,
    pub robot_id: String,
    pub link_semantic_id: String,
}

/// Normalized robot link metadata (ordered topologically: parents before children).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RobotLinkMeta {
    pub node_index: usize,
    pub semantic_id: String,
    pub robot_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parent_node_index: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub joint_index: Option<usize>,
}

/// Normalized named frame metadata (e.g. `tool0`, `flange`, or `extras.frames` entries).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RobotFrameMeta {
    pub id: String,
    pub robot_id: String,
    pub link_semantic_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub node_index: Option<usize>,
}

/// Host-facing normalized metadata JSON returned once at load time.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RobotMetadata {
    pub schema_version: u32,
    pub robots: Vec<RobotRootMeta>,
    pub joints: Vec<RobotJointMeta>,
    pub movable_nodes: Vec<MovableNodeMeta>,
    pub links: Vec<RobotLinkMeta>,
    pub frames: Vec<RobotFrameMeta>,
}

/// Internal parsed representation consumed by [`crate::fk::RobotModel`].
#[derive(Debug, Clone)]
pub(crate) struct ParsedScene {
    pub metadata: RobotMetadata,
    /// Full topological chain of all scene nodes needed to compute world poses of robots, links,
    /// and frames (ancestors of robots + all robot links + frame nodes).
    pub eval_nodes: Vec<EvalNode>,
    /// Index into `eval_nodes` for each `metadata.robots[i]`.
    pub robot_eval_indices: Vec<usize>,
    /// Index into `eval_nodes` for each `metadata.links[i]`.
    pub link_eval_indices: Vec<usize>,
    /// Index into `eval_nodes` for each `metadata.movable_nodes[i]`.
    pub movable_eval_indices: Vec<usize>,
    /// Frame evaluation descriptors aligned with `metadata.frames[i]`.
    pub frame_bindings: Vec<FrameBinding>,
    /// Topological evaluation order for mimic joints: `(joint_index, driver_joint_index)`.
    pub mimic_order: Vec<(usize, usize)>,
    /// Non-robot active-scene nodes eligible for `.tlrec` `objectTracks` binding.
    pub scene_objects: Vec<SceneObjectNode>,
}

#[derive(Debug, Clone)]
pub(crate) struct SceneObjectNode {
    pub node_index: usize,
    pub semantic_id: Option<String>,
    pub name: String,
    pub bind_t: [f64; 3],
    pub bind_q: [f64; 4],
}

#[derive(Debug, Clone)]
pub(crate) struct EvalNode {
    /// Parent index in `eval_nodes` (`None` for scene roots).
    pub eval_parent: Option<usize>,
    pub bind_t: [f64; 3],
    pub bind_q: [f64; 4],
    pub bind_scale: f64,
    /// Optional robot root driven by a dynamic base pose (`index` into `metadata.robots`).
    pub robot_index: Option<usize>,
    /// Optional movable joint driving this node (`index` into `metadata.joints`).
    pub joint_index: Option<usize>,
}

#[derive(Debug, Clone)]
pub(crate) enum FrameBinding {
    /// Dedicated glTF node (e.g. `semanticType: "robotics.frame"`), indexed into `eval_nodes`.
    Node(usize),
    /// Local offset frame from `extras.frames` on a link (`eval_node_index`, local_t, local_q).
    LinkOffset { link_eval_index: usize, local_t: [f64; 3], local_q: [f64; 4] },
}

/// Validates a 20-byte GLB 2.0 header + first chunk header and returns `(total_len, json_chunk_len)`.
pub(crate) fn parse_glb_header(
    hdr: &[u8; 20],
    input_len: usize,
) -> Result<(usize, usize), RobotError> {
    if &hdr[0..4] != GLB_MAGIC {
        return Err(RobotError::new("invalid GLB magic header"));
    }
    let version = u32::from_le_bytes([hdr[4], hdr[5], hdr[6], hdr[7]]);
    if version != GLB_VERSION_2 {
        return Err(RobotError::new(format!("unsupported GLB version {version} (expected 2)")));
    }
    let total_len = u32::from_le_bytes([hdr[8], hdr[9], hdr[10], hdr[11]]) as usize;
    if total_len < 20 || total_len > input_len {
        return Err(RobotError::new(format!(
            "invalid GLB declared length {total_len} for {input_len} input bytes"
        )));
    }
    if !total_len.is_multiple_of(4) {
        return Err(RobotError::new(format!(
            "GLB declared length {total_len} is not 4-byte aligned"
        )));
    }
    let chunk_len = u32::from_le_bytes([hdr[12], hdr[13], hdr[14], hdr[15]]) as usize;
    let chunk_type = u32::from_le_bytes([hdr[16], hdr[17], hdr[18], hdr[19]]);
    if chunk_type != GLB_CHUNK_JSON {
        return Err(RobotError::new("GLB first chunk is not JSON"));
    }
    if !chunk_len.is_multiple_of(4) {
        return Err(RobotError::new(format!(
            "GLB JSON chunk length {chunk_len} is not 4-byte aligned"
        )));
    }
    if chunk_len > MAX_GLTF_JSON_BYTES {
        return Err(RobotError::new(format!(
            "GLB JSON chunk ({chunk_len} bytes) exceeds limit ({MAX_GLTF_JSON_BYTES} bytes)"
        )));
    }
    let end = 20usize
        .checked_add(chunk_len)
        .ok_or_else(|| RobotError::new("GLB JSON chunk length overflow"))?;
    if end > total_len {
        return Err(RobotError::new("GLB JSON chunk extends past declared GLB length"));
    }
    Ok((total_len, chunk_len))
}

/// Extracts the UTF-8 JSON chunk and optional BIN chunk from a binary GLB 2.0 container.
pub fn extract_glb_chunks(glb: &[u8]) -> Result<(&str, Option<&[u8]>), RobotError> {
    if glb.len() < 20 {
        return Err(RobotError::new("GLB is too short (minimum 20 bytes)"));
    }
    let hdr: &[u8; 20] = glb[0..20].try_into().expect("slice length checked >= 20");
    let (total_len, chunk_len) = parse_glb_header(hdr, glb.len())?;
    let json_str = std::str::from_utf8(&glb[20..20 + chunk_len])
        .map_err(|e| RobotError::new(format!("GLB JSON chunk is not valid UTF-8: {e}")))?;

    let mut pos = 20 + chunk_len;
    let mut chunk_idx = 1usize;
    let mut bin_chunk: Option<&[u8]> = None;
    while pos < total_len {
        let hdr_end =
            pos.checked_add(8).ok_or_else(|| RobotError::new("GLB chunk offset overflow"))?;
        if hdr_end > total_len {
            return Err(RobotError::new(format!(
                "truncated GLB chunk {chunk_idx} header at offset {pos}"
            )));
        }
        let clen =
            u32::from_le_bytes([glb[pos], glb[pos + 1], glb[pos + 2], glb[pos + 3]]) as usize;
        let ctype = u32::from_le_bytes([glb[pos + 4], glb[pos + 5], glb[pos + 6], glb[pos + 7]]);
        if !clen.is_multiple_of(4) {
            return Err(RobotError::new(format!(
                "GLB chunk {chunk_idx} length {clen} is not 4-byte aligned"
            )));
        }
        let data_end = hdr_end
            .checked_add(clen)
            .ok_or_else(|| RobotError::new("GLB chunk length overflow"))?;
        if data_end > total_len {
            return Err(RobotError::new(format!(
                "GLB chunk {chunk_idx} extends past declared GLB length"
            )));
        }
        if chunk_idx == 1 && ctype == GLB_CHUNK_BIN {
            bin_chunk = Some(&glb[hdr_end..data_end]);
        }
        pos = data_end;
        chunk_idx += 1;
    }
    Ok((json_str, bin_chunk))
}

/// Extracts the UTF-8 JSON chunk from a binary GLB 2.0 container.
pub fn extract_gltf_json_from_glb(glb: &[u8]) -> Result<&str, RobotError> {
    if glb.len() < 20 {
        return Err(RobotError::new("GLB is too short (minimum 20 bytes)"));
    }
    let hdr: &[u8; 20] = glb[0..20].try_into().expect("slice length checked >= 20");
    let (_, chunk_len) = parse_glb_header(hdr, glb.len())?;
    std::str::from_utf8(&glb[20..20 + chunk_len])
        .map_err(|e| RobotError::new(format!("GLB JSON chunk is not valid UTF-8: {e}")))
}

/// Parses a GLB's JSON chunk to locate an optional embedded `.tlrec` slice `(byte_offset, byte_len)`
/// inside GLB buffer 0 (the BIN chunk), without requiring the BIN chunk bytes in memory.
pub(crate) fn parse_embedded_recording_slice_spec(
    json_str: &str,
) -> Result<Option<(usize, usize)>, RobotError> {
    if json_str.len() > MAX_GLTF_JSON_BYTES {
        return Err(RobotError::new(format!(
            "glTF JSON ({} bytes) exceeds limit ({MAX_GLTF_JSON_BYTES} bytes)",
            json_str.len()
        )));
    }
    let root: Value = serde_json::from_str(json_str)
        .map_err(|e| RobotError::new(format!("invalid glTF JSON: {e}")))?;

    let Some(scenes) = root.get("scenes").and_then(Value::as_array) else {
        return Ok(None);
    };
    if scenes.is_empty() {
        return Ok(None);
    }
    let scene_idx = match root.get("scene") {
        None | Some(Value::Null) => 0usize,
        Some(v) => v.as_u64().and_then(|x| usize::try_from(x).ok()).ok_or_else(|| {
            RobotError::new(format!("glTF `scene` index must be a non-negative integer, got {v}"))
        })?,
    };
    let scene = scenes.get(scene_idx).ok_or_else(|| {
        RobotError::new(format!(
            "glTF active scene index {scene_idx} out of bounds (scenes={})",
            scenes.len()
        ))
    })?;

    let Some(rec_val) = scene
        .get("extras")
        .and_then(Value::as_object)
        .and_then(|e| e.get("threeLive"))
        .and_then(Value::as_object)
        .and_then(|tl| tl.get("robotics"))
        .and_then(Value::as_object)
        .and_then(|r| r.get("recording"))
    else {
        return Ok(None);
    };
    if rec_val.is_null() {
        return Ok(None);
    }
    let rec_obj = rec_val.as_object().ok_or_else(|| {
        RobotError::new("scenes[*].extras.threeLive.robotics.recording must be an object")
    })?;
    let ver = rec_obj
        .get("version")
        .and_then(Value::as_u64)
        .ok_or_else(|| RobotError::new("embedded recording metadata missing integer `version`"))?;
    if ver != ROBOTICS_SCHEMA_VERSION as u64 {
        return Err(RobotError::new(format!(
            "unsupported embedded recording version {ver} (expected {ROBOTICS_SCHEMA_VERSION})"
        )));
    }
    let bv_idx = rec_obj
        .get("bufferView")
        .and_then(Value::as_u64)
        .and_then(|x| usize::try_from(x).ok())
        .ok_or_else(|| {
            RobotError::new("embedded recording metadata missing non-negative integer `bufferView`")
        })?;

    let bvs = root.get("bufferViews").and_then(Value::as_array).ok_or_else(|| {
        RobotError::new("GLB has embedded recording reference but no `bufferViews`")
    })?;
    let bv = bvs.get(bv_idx).and_then(Value::as_object).ok_or_else(|| {
        RobotError::new(format!(
            "embedded recording bufferView {bv_idx} out of bounds (bufferViews={})",
            bvs.len()
        ))
    })?;
    let buffer_val = bv.get("buffer").ok_or_else(|| {
        RobotError::new(format!("embedded recording bufferView {bv_idx} missing required `buffer`"))
    })?;
    let buffer_idx = buffer_val.as_u64().ok_or_else(|| {
        RobotError::new(format!(
            "embedded recording bufferView {bv_idx} `buffer` must be integer 0, got {buffer_val}"
        ))
    })?;
    if buffer_idx != 0 {
        return Err(RobotError::new(format!(
            "embedded recording bufferView {bv_idx} must reference GLB buffer 0 (got {buffer_idx})"
        )));
    }
    let bv_offset = bv
        .get("byteOffset")
        .map(|v| {
            v.as_u64()
                .and_then(|x| usize::try_from(x).ok())
                .ok_or_else(|| RobotError::new("invalid bufferView `byteOffset`"))
        })
        .transpose()?
        .unwrap_or(0);
    let bv_len = bv
        .get("byteLength")
        .and_then(Value::as_u64)
        .and_then(|x| usize::try_from(x).ok())
        .ok_or_else(|| RobotError::new("embedded recording bufferView missing `byteLength`"))?;

    let rec_len = match rec_obj.get("byteLength") {
        None | Some(Value::Null) => bv_len,
        Some(v) => {
            let n = v.as_u64().and_then(|x| usize::try_from(x).ok()).ok_or_else(|| {
                RobotError::new("embedded recording `byteLength` must be a non-negative integer")
            })?;
            if n > bv_len {
                return Err(RobotError::new(format!(
                    "embedded recording byteLength ({n}) exceeds bufferView byteLength ({bv_len})"
                )));
            }
            n
        }
    };
    Ok(Some((bv_offset, rec_len)))
}

/// Extracts an optional embedded `.tlrec` binary slice referenced by
/// `scenes[active].extras.threeLive.robotics.recording` from a binary GLB 2.0 container.
///
/// Returns `Ok(None)` when the GLB has no embedded recording reference.
pub fn extract_embedded_recording_from_glb(glb: &[u8]) -> Result<Option<&[u8]>, RobotError> {
    let (json_str, bin_chunk) = extract_glb_chunks(glb)?;
    let Some((bv_offset, rec_len)) = parse_embedded_recording_slice_spec(json_str)? else {
        return Ok(None);
    };
    let bin = bin_chunk.ok_or_else(|| {
        RobotError::new("GLB declares an embedded recording bufferView but has no BIN chunk")
    })?;
    let end = bv_offset
        .checked_add(rec_len)
        .ok_or_else(|| RobotError::new("embedded recording byteOffset + byteLength overflow"))?;
    if end > bin.len() {
        return Err(RobotError::new(format!(
            "embedded recording slice [{bv_offset}..{end}] exceeds GLB BIN chunk ({} bytes)",
            bin.len()
        )));
    }
    Ok(Some(&bin[bv_offset..end]))
}

/// Accepts either a binary GLB 2.0 or raw UTF-8 glTF JSON bytes and extracts the JSON string.
pub(crate) fn extract_gltf_json(bytes: &[u8]) -> Result<&str, RobotError> {
    if bytes.len() >= 4 && &bytes[0..4] == GLB_MAGIC {
        extract_gltf_json_from_glb(bytes)
    } else {
        if bytes.len() > MAX_GLTF_JSON_BYTES {
            return Err(RobotError::new(format!(
                "glTF JSON ({} bytes) exceeds limit ({MAX_GLTF_JSON_BYTES} bytes)",
                bytes.len()
            )));
        }
        std::str::from_utf8(bytes)
            .map_err(|e| RobotError::new(format!("glTF JSON is not valid UTF-8: {e}")))
    }
}

/// Validates a binary GLB and returns its normalized [`RobotMetadata`].
pub fn validate_robot_glb(glb: &[u8]) -> Result<RobotMetadata, RobotError> {
    let json_str = extract_gltf_json_from_glb(glb)?;
    validate_robot_gltf_json(json_str)
}

/// Validates a glTF JSON string and returns its normalized [`RobotMetadata`].
pub fn validate_robot_gltf_json(json_str: &str) -> Result<RobotMetadata, RobotError> {
    Ok(parse_gltf_json(json_str)?.metadata)
}

#[derive(Debug, Clone)]
struct RawJoint {
    id: String,
    kind: JointKind,
    axis: [f64; 3],
    lower: Option<f64>,
    upper: Option<f64>,
    default_value: f64,
    explicit_default: bool,
    mimic: Option<MimicSpec>,
}

#[derive(Debug, Clone)]
struct RawRoboticsExt {
    source_format: Option<String>,
    source_frame: Option<String>,
    is_frame: bool,
    joint: Option<RawJoint>,
}

#[derive(Debug, Clone)]
struct RawNodeInfo {
    semantic_id: Option<String>,
    semantic_type: Option<String>,
    name: String,
    robotics: Option<RawRoboticsExt>,
}

pub(crate) fn parse_bytes(bytes: &[u8]) -> Result<ParsedScene, RobotError> {
    let json_str = extract_gltf_json(bytes)?;
    parse_gltf_json(json_str)
}

pub(crate) fn parse_gltf_json(json_str: &str) -> Result<ParsedScene, RobotError> {
    if json_str.len() > MAX_GLTF_JSON_BYTES {
        return Err(RobotError::new(format!(
            "glTF JSON ({} bytes) exceeds limit ({MAX_GLTF_JSON_BYTES} bytes)",
            json_str.len()
        )));
    }
    let root: Value = serde_json::from_str(json_str)
        .map_err(|e| RobotError::new(format!("invalid glTF JSON: {e}")))?;
    let nodes = root
        .get("nodes")
        .and_then(Value::as_array)
        .ok_or_else(|| RobotError::new("glTF JSON has no `nodes` array"))?;
    if nodes.len() > MAX_NODES {
        return Err(RobotError::new(format!(
            "glTF node count ({}) exceeds limit ({MAX_NODES})",
            nodes.len()
        )));
    }
    let node_count = nodes.len();

    // 1. Validate parent-child hierarchy (bounds, single parent, acyclicity).
    let mut parent_of: Vec<Option<usize>> = vec![None; node_count];
    let mut children_of: Vec<Vec<usize>> = vec![Vec::new(); node_count];
    for (ni, node) in nodes.iter().enumerate() {
        let Some(children) = node.get("children") else { continue };
        if children.is_null() {
            continue;
        }
        let Some(arr) = children.as_array() else {
            return Err(RobotError::new(format!("node {ni} has non-array `children`")));
        };
        for c in arr {
            let ci = c
                .as_u64()
                .and_then(|v| usize::try_from(v).ok())
                .ok_or_else(|| RobotError::new(format!("node {ni} has invalid child index {c}")))?;
            if ci >= node_count {
                return Err(RobotError::new(format!(
                    "node {ni} references out-of-bounds child {ci} (node_count={node_count})"
                )));
            }
            if ci == ni {
                return Err(RobotError::new(format!("node {ni} cannot be its own child")));
            }
            if let Some(prev) = parent_of[ci] {
                return Err(RobotError::new(format!(
                    "node {ci} has multiple parents ({prev} and {ni})"
                )));
            }
            parent_of[ci] = Some(ni);
            children_of[ni].push(ci);
        }
    }

    // Cycle check across all nodes (covers cycles unreachable from roots too).
    let mut color = vec![0u8; node_count]; // 0 = unvisited, 1 = visiting, 2 = done
    for start in 0..node_count {
        if color[start] != 0 {
            continue;
        }
        let mut stack: Vec<(usize, usize)> = vec![(start, 0)];
        color[start] = 1;
        while let Some((u, idx)) = stack.last_mut() {
            let u_val = *u;
            if *idx < children_of[u_val].len() {
                let v = children_of[u_val][*idx];
                *idx += 1;
                if color[v] == 1 {
                    return Err(RobotError::new(format!(
                        "cycle detected in glTF node hierarchy involving node {v}"
                    )));
                }
                if color[v] == 0 {
                    color[v] = 1;
                    stack.push((v, 0));
                }
            } else {
                color[u_val] = 2;
                stack.pop();
            }
        }
    }

    // Active scene roots (default to all hierarchy roots if `scenes` is omitted).
    let scene_roots = extract_active_scene_roots(&root, node_count, &parent_of)?;

    // 2. Active-scene topological pre-order traversal.
    let mut active_order: Vec<usize> = Vec::with_capacity(node_count);
    let mut in_active = vec![false; node_count];
    {
        let mut stack: Vec<usize> = scene_roots.iter().rev().copied().collect();
        while let Some(u) = stack.pop() {
            if in_active[u] {
                continue;
            }
            in_active[u] = true;
            active_order.push(u);
            for &c in children_of[u].iter().rev() {
                stack.push(c);
            }
        }
    }

    // Parse node metadata ONLY for active-scene nodes so inactive scenes cannot break active robots.
    let mut raw_nodes: Vec<Option<RawNodeInfo>> = vec![None; node_count];
    for &ni in &active_order {
        raw_nodes[ni] = Some(parse_node_info(ni, &nodes[ni])?);
    }

    // 3. Two-pass robot root scoping (order-independent across siblings):
    //    Pass 3a: explicit `robotics.robot` roots and their subtrees.
    //    Pass 3b: implicit robots for unassigned robotics links/frames, rooted at the node itself
    //             (never retroactively claiming a shared parent).
    let mut robot_roots: Vec<RobotRootMeta> = Vec::new();
    let mut node_robot_idx: Vec<Option<usize>> = vec![None; node_count];
    let mut seen_robot_ids: HashSet<String> = HashSet::new();

    for &ni in &active_order {
        let info = raw_nodes[ni].as_ref().expect("active node parsed");
        let parent_robot = parent_of[ni].and_then(|p| node_robot_idx[p]);
        let is_explicit_robot = info.semantic_type.as_deref() == Some("robotics.robot")
            || (info.robotics.as_ref().is_some_and(|r| r.joint.is_none() && !r.is_frame)
                && parent_robot.is_none()
                && info.semantic_type.as_deref() != Some("robotics.link")
                && info.semantic_type.as_deref() != Some("robotics.frame"));

        if is_explicit_robot {
            if parent_robot.is_some() {
                return Err(RobotError::new(format!(
                    "nested robotics.robot node {ni} inside another robot is not supported"
                )));
            }
            if robot_roots.len() >= MAX_ROBOTS {
                return Err(RobotError::new(format!("robot count exceeds limit ({MAX_ROBOTS})")));
            }
            let rid = resolve_node_id(info, ni, "robot");
            if !seen_robot_ids.insert(rid.clone()) {
                return Err(RobotError::new(format!("duplicate robot semanticId `{rid}`")));
            }
            let r_idx = robot_roots.len();
            robot_roots.push(RobotRootMeta {
                id: rid,
                node_index: ni,
                source_format: info.robotics.as_ref().and_then(|r| r.source_format.clone()),
                source_frame: info.robotics.as_ref().and_then(|r| r.source_frame.clone()),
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
        let info = raw_nodes[ni].as_ref().expect("active node parsed");
        let is_robotics_node = info.robotics.is_some()
            || info.semantic_type.as_deref() == Some("robotics.link")
            || info.semantic_type.as_deref() == Some("robotics.frame");
        if is_robotics_node {
            if robot_roots.len() >= MAX_ROBOTS {
                return Err(RobotError::new(format!("robot count exceeds limit ({MAX_ROBOTS})")));
            }
            let rid = resolve_node_id(info, ni, "robot");
            if !seen_robot_ids.insert(rid.clone()) {
                return Err(RobotError::new(format!("duplicate robot semanticId `{rid}`")));
            }
            let r_idx = robot_roots.len();
            robot_roots.push(RobotRootMeta {
                id: rid,
                node_index: ni,
                source_format: info.robotics.as_ref().and_then(|r| r.source_format.clone()),
                source_frame: info.robotics.as_ref().and_then(|r| r.source_frame.clone()),
            });
            node_robot_idx[ni] = Some(r_idx);
        }
    }

    // 4. Identify which nodes are links, movable joints, frames, and required ancestors.
    let mut is_link = vec![false; node_count];
    let mut is_frame_node = vec![false; node_count];
    let mut needed = vec![false; node_count];

    for &ni in &active_order {
        let Some(_r_idx) = node_robot_idx[ni] else { continue };
        let info = raw_nodes[ni].as_ref().expect("active node parsed");
        let explicit_frame = info.semantic_type.as_deref() == Some("robotics.frame")
            || info.robotics.as_ref().is_some_and(|r| r.is_frame);
        let has_joint = info.robotics.as_ref().and_then(|r| r.joint.as_ref()).is_some();
        let explicit_link = info.semantic_type.as_deref() == Some("robotics.link");

        if explicit_frame {
            if let Some(j) = info.robotics.as_ref().and_then(|r| r.joint.as_ref()) {
                if j.kind != JointKind::Fixed {
                    return Err(RobotError::new(format!(
                        "robotics.frame node {ni} (`{}`) cannot have non-fixed joint `{}`",
                        resolve_node_id(info, ni, "frame"),
                        j.id
                    )));
                }
            }
            is_frame_node[ni] = true;
            mark_with_ancestors(ni, &parent_of, &mut needed);
        } else if explicit_link || has_joint {
            is_link[ni] = true;
            mark_with_ancestors(ni, &parent_of, &mut needed);
        }
    }
    for r in &robot_roots {
        mark_with_ancestors(r.node_index, &parent_of, &mut needed);
    }

    // 5. Build topological `eval_nodes`, `joints`, `movable_nodes`, `links`, and verify cumulative scale.
    let mut eval_nodes: Vec<EvalNode> = Vec::new();
    let mut eval_cum_scale: Vec<f64> = Vec::new();
    let mut node_to_eval: Vec<Option<usize>> = vec![None; node_count];

    let mut joints: Vec<RobotJointMeta> = Vec::new();
    let mut joint_explicit_default: Vec<bool> = Vec::new();
    let mut movable_nodes: Vec<MovableNodeMeta> = Vec::new();
    let mut movable_eval_indices: Vec<usize> = Vec::new();
    let mut links: Vec<RobotLinkMeta> = Vec::new();
    let mut link_eval_indices: Vec<usize> = Vec::new();

    // Per-robot uniqueness maps.
    let mut joint_id_to_index: HashMap<(usize, String), usize> = HashMap::new();
    let mut fixed_joint_ids: HashSet<(usize, String)> = HashSet::new();
    let mut link_ids_per_robot: HashSet<(usize, String)> = HashSet::new();

    for &ni in &active_order {
        if !needed[ni] {
            continue;
        }
        let info = raw_nodes[ni].as_ref().expect("active node parsed");
        let (bind_t, bind_q, bind_scale) = parse_node_rigid_transform(ni, &nodes[ni])?;
        let eval_parent = parent_of[ni].and_then(|p| node_to_eval[p]);
        let cum_scale = match eval_parent {
            Some(pe) => eval_cum_scale[pe] * bind_scale,
            None => bind_scale,
        };
        if !cum_scale.is_finite() || cum_scale <= 1e-12 {
            return Err(RobotError::new(format!(
                "node {ni}: cumulative scale ({cum_scale}) overflowed or underflowed"
            )));
        }
        let eval_idx = eval_nodes.len();

        let mut joint_index: Option<usize> = None;
        if let Some(r_idx) = node_robot_idx[ni] {
            let robot_id = robot_roots[r_idx].id.clone();

            // Record fixed joints declared on `robotics.frame` nodes too, preventing ID collisions.
            if is_frame_node[ni] {
                if let Some(raw_joint) = info.robotics.as_ref().and_then(|r| r.joint.as_ref()) {
                    if fixed_joint_ids.contains(&(r_idx, raw_joint.id.clone()))
                        || joint_id_to_index.contains_key(&(r_idx, raw_joint.id.clone()))
                    {
                        return Err(RobotError::new(format!(
                            "duplicate joint id `{}` in robot `{robot_id}`",
                            raw_joint.id
                        )));
                    }
                    fixed_joint_ids.insert((r_idx, raw_joint.id.clone()));
                }
            }

            if is_link[ni] {
                let link_id = resolve_node_id(info, ni, "link");
                if !link_ids_per_robot.insert((r_idx, link_id.clone())) {
                    return Err(RobotError::new(format!(
                        "duplicate link semanticId `{link_id}` in robot `{robot_id}`"
                    )));
                }
                if let Some(raw_joint) = info.robotics.as_ref().and_then(|r| r.joint.as_ref()) {
                    if fixed_joint_ids.contains(&(r_idx, raw_joint.id.clone()))
                        || joint_id_to_index.contains_key(&(r_idx, raw_joint.id.clone()))
                    {
                        return Err(RobotError::new(format!(
                            "duplicate joint id `{}` in robot `{robot_id}`",
                            raw_joint.id
                        )));
                    }
                    if raw_joint.kind == JointKind::Fixed {
                        fixed_joint_ids.insert((r_idx, raw_joint.id.clone()));
                    } else {
                        if joints.len() >= MAX_JOINTS {
                            return Err(RobotError::new(format!(
                                "joint count exceeds limit ({MAX_JOINTS})"
                            )));
                        }
                        let ji = joints.len();
                        joint_id_to_index.insert((r_idx, raw_joint.id.clone()), ji);
                        joints.push(RobotJointMeta {
                            id: raw_joint.id.clone(),
                            robot_id: robot_id.clone(),
                            node_index: ni,
                            link_semantic_id: link_id.clone(),
                            kind: raw_joint.kind,
                            axis: raw_joint.axis,
                            lower: raw_joint.lower,
                            upper: raw_joint.upper,
                            default_value: raw_joint.default_value,
                            mimic: raw_joint.mimic.clone(),
                        });
                        joint_explicit_default.push(raw_joint.explicit_default);
                        movable_nodes.push(MovableNodeMeta {
                            node_index: ni,
                            joint_index: ji,
                            joint_id: raw_joint.id.clone(),
                            robot_id: robot_id.clone(),
                            link_semantic_id: link_id.clone(),
                        });
                        movable_eval_indices.push(eval_idx);
                        joint_index = Some(ji);
                    }
                }

                if links.len() >= MAX_LINKS {
                    return Err(RobotError::new(format!("link count exceeds limit ({MAX_LINKS})")));
                }
                links.push(RobotLinkMeta {
                    node_index: ni,
                    semantic_id: link_id,
                    robot_id,
                    parent_node_index: parent_of[ni],
                    joint_index,
                });
                link_eval_indices.push(eval_idx);
            }
        }

        let robot_index = robot_roots.iter().position(|r| r.node_index == ni);
        eval_nodes.push(EvalNode {
            eval_parent,
            bind_t,
            bind_q,
            bind_scale,
            robot_index,
            joint_index,
        });
        eval_cum_scale.push(cum_scale);
        node_to_eval[ni] = Some(eval_idx);
    }

    let robot_eval_indices: Vec<usize> = robot_roots
        .iter()
        .map(|r| node_to_eval[r.node_index].expect("every robot root was marked needed"))
        .collect();

    // 6. Collect named frames: dedicated `robotics.frame` nodes first, then `extras.frames`
    //    parsed ONLY on active robot links. A link `extras.frames` entry whose name matches a
    //    dedicated `robotics.frame` node on the same robot is deduplicated cleanly (converter
    //    mirror); duplicate `extras.frames` keys across links of the same robot are rejected.
    let mut frames: Vec<RobotFrameMeta> = Vec::new();
    let mut frame_bindings: Vec<FrameBinding> = Vec::new();
    let mut dedicated_frames: HashSet<(usize, String)> = HashSet::new();
    let mut link_offset_frames: HashSet<(usize, String)> = HashSet::new();

    for &ni in &active_order {
        if !is_frame_node[ni] {
            continue;
        }
        let Some(r_idx) = node_robot_idx[ni] else { continue };
        let Some(eval_idx) = node_to_eval[ni] else { continue };
        let info = raw_nodes[ni].as_ref().expect("active node parsed");
        let frame_id = resolve_node_id(info, ni, "frame");
        let robot_id = robot_roots[r_idx].id.clone();
        if !dedicated_frames.insert((r_idx, frame_id.clone())) {
            return Err(RobotError::new(format!(
                "duplicate frame `{frame_id}` in robot `{robot_id}`"
            )));
        }
        let link_semantic_id = nearest_ancestor_link_id(ni, &parent_of, &is_link, &raw_nodes)
            .unwrap_or_else(|| robot_id.clone());
        if frames.len() >= MAX_FRAMES {
            return Err(RobotError::new(format!("frame count exceeds limit ({MAX_FRAMES})")));
        }
        frames.push(RobotFrameMeta {
            id: frame_id,
            robot_id,
            link_semantic_id,
            node_index: Some(ni),
        });
        frame_bindings.push(FrameBinding::Node(eval_idx));
    }

    for &ni in &active_order {
        if !is_link[ni] {
            continue;
        }
        let Some(r_idx) = node_robot_idx[ni] else { continue };
        let Some(link_eval_index) = node_to_eval[ni] else { continue };
        let info = raw_nodes[ni].as_ref().expect("active node parsed");
        let link_id = resolve_node_id(info, ni, "link");
        let robot_id = robot_roots[r_idx].id.clone();
        let link_frames = parse_link_frames(ni, &nodes[ni])?;
        for (frame_id, local_t, local_q) in link_frames {
            // Skip if a dedicated 6-DoF `robotics.frame` node already declared this frame.
            if dedicated_frames.contains(&(r_idx, frame_id.clone())) {
                continue;
            }
            if !link_offset_frames.insert((r_idx, frame_id.clone())) {
                return Err(RobotError::new(format!(
                    "duplicate link frame `{frame_id}` in robot `{robot_id}`"
                )));
            }
            if frames.len() >= MAX_FRAMES {
                return Err(RobotError::new(format!("frame count exceeds limit ({MAX_FRAMES})")));
            }
            frames.push(RobotFrameMeta {
                id: frame_id,
                robot_id: robot_id.clone(),
                link_semantic_id: link_id.clone(),
                node_index: None,
            });
            frame_bindings.push(FrameBinding::LinkOffset { link_eval_index, local_t, local_q });
        }
    }

    // 7. Resolve and topologically sort mimic dependencies, then propagate `default_value` so
    //    `metadata.joints[*].default_value` is always a consistent fixed point of `solve()`.
    let mimic_order = resolve_mimic_order(&joints, &robot_roots, &joint_id_to_index)?;
    for &(ji, driver) in &mimic_order {
        let driver_default = joints[driver].default_value;
        let m = joints[ji].mimic.as_ref().expect("mimic_order only contains mimic joints");
        let derived_raw = m.multiplier * driver_default + m.offset;
        if !derived_raw.is_finite() {
            return Err(RobotError::new(format!(
                "joint `{}`: default mimic value overflowed",
                joints[ji].id
            )));
        }
        let derived = match (joints[ji].lower, joints[ji].upper) {
            (Some(lo), Some(hi)) => derived_raw.clamp(lo, hi),
            _ => derived_raw,
        };
        if joint_explicit_default[ji] && (joints[ji].default_value - derived).abs() > 1e-6 {
            return Err(RobotError::new(format!(
                "joint `{}`: explicit default ({}) disagrees with mimic value ({derived})",
                joints[ji].id, joints[ji].default_value
            )));
        }
        joints[ji].default_value = derived;
    }

    let mut scene_objects: Vec<SceneObjectNode> = Vec::new();
    for &ni in &active_order {
        if node_robot_idx[ni].is_some() || needed[ni] {
            continue;
        }
        let info = raw_nodes[ni].as_ref().expect("active node parsed");
        if info.semantic_id.is_none() && info.name.is_empty() {
            continue;
        }
        if nodes[ni].get("matrix").is_some_and(|v| !v.is_null()) {
            continue;
        }
        let (bind_t, bind_q) = extract_soft_node_local_tq(&nodes[ni]);
        scene_objects.push(SceneObjectNode {
            node_index: ni,
            semantic_id: info.semantic_id.clone(),
            name: info.name.clone(),
            bind_t,
            bind_q,
        });
    }

    let metadata = RobotMetadata {
        schema_version: ROBOTICS_SCHEMA_VERSION,
        robots: robot_roots,
        joints,
        movable_nodes,
        links,
        frames,
    };

    Ok(ParsedScene {
        metadata,
        eval_nodes,
        robot_eval_indices,
        link_eval_indices,
        movable_eval_indices,
        frame_bindings,
        mimic_order,
        scene_objects,
    })
}

fn extract_active_scene_roots(
    root: &Value,
    node_count: usize,
    parent_of: &[Option<usize>],
) -> Result<Vec<usize>, RobotError> {
    let scenes_val = root.get("scenes");
    if let Some(sv) = scenes_val {
        if !sv.is_null() {
            let scenes =
                sv.as_array().ok_or_else(|| RobotError::new("glTF `scenes` must be an array"))?;
            if !scenes.is_empty() {
                let scene_idx = match root.get("scene") {
                    None | Some(Value::Null) => 0usize,
                    Some(v) => {
                        v.as_u64().and_then(|x| usize::try_from(x).ok()).ok_or_else(|| {
                            RobotError::new(format!(
                                "glTF `scene` index must be a non-negative integer, got {v}"
                            ))
                        })?
                    }
                };
                let scene = scenes.get(scene_idx).ok_or_else(|| {
                    RobotError::new(format!(
                        "glTF active scene index {scene_idx} out of bounds (scenes={})",
                        scenes.len()
                    ))
                })?;
                let raw_roots = match scene.get("nodes") {
                    None | Some(Value::Null) => return Ok(Vec::new()),
                    Some(nv) => nv.as_array().ok_or_else(|| {
                        RobotError::new(format!("glTF scenes[{scene_idx}].nodes must be an array"))
                    })?,
                };
                let mut roots = Vec::with_capacity(raw_roots.len());
                let mut seen_roots = HashSet::with_capacity(raw_roots.len());
                for v in raw_roots {
                    let ni = v
                        .as_u64()
                        .and_then(|x| usize::try_from(x).ok())
                        .ok_or_else(|| RobotError::new(format!("invalid scene root index {v}")))?;
                    if ni >= node_count {
                        return Err(RobotError::new(format!(
                            "scene root index {ni} out of bounds (node_count={node_count})"
                        )));
                    }
                    if parent_of[ni].is_some() {
                        return Err(RobotError::new(format!(
                            "scene root node {ni} is also referenced as a child of another node"
                        )));
                    }
                    if !seen_roots.insert(ni) {
                        return Err(RobotError::new(format!(
                            "scene root node {ni} is listed more than once"
                        )));
                    }
                    roots.push(ni);
                }
                return Ok(roots);
            } else if let Some(v) = root.get("scene") {
                if !v.is_null() {
                    return Err(RobotError::new(
                        "glTF specifies `scene` index with an empty `scenes` array",
                    ));
                }
            }
        }
    } else if let Some(v) = root.get("scene") {
        if !v.is_null() {
            return Err(RobotError::new("glTF specifies `scene` without a `scenes` array"));
        }
    }
    Ok((0..node_count).filter(|&i| parent_of[i].is_none()).collect())
}

fn mark_with_ancestors(mut ni: usize, parent_of: &[Option<usize>], needed: &mut [bool]) {
    while !needed[ni] {
        needed[ni] = true;
        match parent_of[ni] {
            Some(p) => ni = p,
            None => break,
        }
    }
}

fn nearest_ancestor_link_id(
    ni: usize,
    parent_of: &[Option<usize>],
    is_link: &[bool],
    raw_nodes: &[Option<RawNodeInfo>],
) -> Option<String> {
    let mut cur = parent_of[ni];
    while let Some(p) = cur {
        if is_link[p] {
            if let Some(info) = raw_nodes[p].as_ref() {
                return Some(resolve_node_id(info, p, "link"));
            }
        }
        cur = parent_of[p];
    }
    None
}

fn resolve_node_id(info: &RawNodeInfo, ni: usize, prefix: &str) -> String {
    if let Some(ref sid) = info.semantic_id {
        if !sid.is_empty() {
            return sid.clone();
        }
    }
    if !info.name.is_empty() {
        return info.name.clone();
    }
    format!("{prefix}_{ni}")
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

fn parse_node_info(ni: usize, node: &Value) -> Result<RawNodeInfo, RobotError> {
    let name = node.get("name").and_then(Value::as_str).unwrap_or("").trim().to_string();
    let extras = node.get("extras").and_then(Value::as_object);

    let semantic_id = extras.and_then(|e| {
        let pick =
            |v: &Value| v.as_str().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
        e.get("semanticId").and_then(pick).or_else(|| {
            e.get("threeLive")
                .and_then(Value::as_object)
                .and_then(|tl| tl.get("semanticId"))
                .and_then(pick)
        })
    });

    let semantic_type = extras
        .and_then(|e| e.get("semanticType"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let robotics = match extras
        .and_then(|e| e.get("threeLive"))
        .and_then(Value::as_object)
        .and_then(|tl| tl.get("robotics"))
    {
        None | Some(Value::Null) => None,
        Some(v) => Some(parse_robotics_ext(ni, v)?),
    };

    Ok(RawNodeInfo { semantic_id, semantic_type, name, robotics })
}

type LocalFrameEntry = (String, [f64; 3], [f64; 4]);

fn parse_link_frames(ni: usize, node: &Value) -> Result<Vec<LocalFrameEntry>, RobotError> {
    let mut frames = Vec::new();
    let Some(raw_frames) = node
        .get("extras")
        .and_then(Value::as_object)
        .and_then(|e| e.get("frames"))
        .and_then(Value::as_object)
    else {
        return Ok(frames);
    };
    let mut keys: Vec<&String> = raw_frames.keys().collect();
    keys.sort();
    let mut seen_trimmed: HashSet<String> = HashSet::new();
    for fname in keys {
        let trimmed = fname.trim();
        if trimmed.is_empty() {
            return Err(RobotError::new(format!(
                "node {ni}: `extras.frames` contains an empty frame name"
            )));
        }
        if !seen_trimmed.insert(trimmed.to_string()) {
            return Err(RobotError::new(format!(
                "node {ni}: duplicate frame `{trimmed}` after trimming whitespace"
            )));
        }
        let (pos, quat) = parse_attach_frame(ni, trimmed, &raw_frames[fname])?;
        frames.push((trimmed.to_string(), pos, quat));
    }
    Ok(frames)
}

fn parse_robotics_ext(ni: usize, val: &Value) -> Result<RawRoboticsExt, RobotError> {
    let obj = val.as_object().ok_or_else(|| {
        RobotError::new(format!("node {ni}: `extras.threeLive.robotics` must be an object"))
    })?;
    let ver = obj.get("version").and_then(Value::as_u64).ok_or_else(|| {
        RobotError::new(format!("node {ni}: `extras.threeLive.robotics.version` must be integer 1"))
    })?;
    if ver != u64::from(ROBOTICS_SCHEMA_VERSION) {
        return Err(RobotError::new(format!(
            "node {ni}: unsupported `extras.threeLive.robotics.version` {ver} (expected {ROBOTICS_SCHEMA_VERSION})"
        )));
    }
    let source_format = obj
        .get("sourceFormat")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let source_frame = obj
        .get("sourceFrame")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let is_frame = obj.get("frame").and_then(Value::as_bool).unwrap_or(false);

    let joint = match obj.get("joint") {
        None | Some(Value::Null) => None,
        Some(jv) => Some(parse_joint(ni, jv)?),
    };

    Ok(RawRoboticsExt { source_format, source_frame, is_frame, joint })
}

fn parse_joint(ni: usize, val: &Value) -> Result<RawJoint, RobotError> {
    let obj = val.as_object().ok_or_else(|| {
        RobotError::new(format!("node {ni}: `threeLive.robotics.joint` must be an object"))
    })?;
    let id = obj
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            RobotError::new(format!("node {ni}: joint `id` must be a non-empty string"))
        })?
        .to_string();

    let kind_str = obj
        .get("kind")
        .and_then(Value::as_str)
        .map(str::trim)
        .ok_or_else(|| RobotError::new(format!("joint `{id}`: missing string `kind`")))?;
    let kind = match kind_str {
        "fixed" => JointKind::Fixed,
        "revolute" => JointKind::Revolute,
        "continuous" => JointKind::Continuous,
        "prismatic" => JointKind::Prismatic,
        other => {
            return Err(RobotError::new(format!(
                "joint `{id}`: unsupported joint kind `{other}` (supported: fixed, revolute, continuous, prismatic)"
            )));
        }
    };

    let axis = if kind == JointKind::Fixed {
        if let Some(av) = obj.get("axis") {
            if !av.is_null() {
                let raw = parse_vec3(av, &format!("joint `{id}` axis"))?;
                normalize3(raw).ok_or_else(|| {
                    RobotError::new(format!("joint `{id}`: axis has zero length"))
                })?;
            }
        }
        [0.0, 0.0, 1.0]
    } else {
        let raw_axis = parse_vec3(
            obj.get("axis").ok_or_else(|| {
                RobotError::new(format!("joint `{id}` ({kind_str}): missing `axis` [x, y, z]"))
            })?,
            &format!("joint `{id}` axis"),
        )?;
        normalize3(raw_axis)
            .ok_or_else(|| RobotError::new(format!("joint `{id}`: axis has zero length")))?
    };

    let raw_lower = parse_opt_finite(obj.get("lower"), &format!("joint `{id}` lower"))?;
    let raw_upper = parse_opt_finite(obj.get("upper"), &format!("joint `{id}` upper"))?;

    let (lower, upper) = match kind {
        JointKind::Revolute | JointKind::Prismatic => {
            let lo = raw_lower.ok_or_else(|| {
                RobotError::new(format!("joint `{id}` ({kind_str}): missing numeric `lower` limit"))
            })?;
            let hi = raw_upper.ok_or_else(|| {
                RobotError::new(format!("joint `{id}` ({kind_str}): missing numeric `upper` limit"))
            })?;
            if lo > hi {
                return Err(RobotError::new(format!(
                    "joint `{id}`: lower limit ({lo}) exceeds upper limit ({hi})"
                )));
            }
            (Some(lo), Some(hi))
        }
        JointKind::Continuous => {
            if raw_lower.is_some() || raw_upper.is_some() {
                return Err(RobotError::new(format!(
                    "joint `{id}` (continuous): cannot define `lower`/`upper` limits; use `revolute` for bounded joints"
                )));
            }
            (None, None)
        }
        JointKind::Fixed => {
            if raw_lower.is_some() || raw_upper.is_some() {
                return Err(RobotError::new(format!(
                    "joint `{id}` (fixed): cannot define `lower`/`upper` limits"
                )));
            }
            (None, None)
        }
    };

    let explicit_default_val =
        parse_opt_finite(obj.get("default"), &format!("joint `{id}` default"))?;
    let explicit_default = explicit_default_val.is_some();
    if kind == JointKind::Fixed && explicit_default_val.is_some_and(|d| d != 0.0) {
        return Err(RobotError::new(format!(
            "joint `{id}` (fixed): cannot define a non-zero `default`"
        )));
    }
    let default_value = match (explicit_default_val, lower, upper) {
        (Some(d), Some(lo), Some(hi)) => {
            if d < lo - 1e-6 || d > hi + 1e-6 {
                return Err(RobotError::new(format!(
                    "joint `{id}`: explicit default ({d}) is outside [{lo}, {hi}]"
                )));
            }
            d.clamp(lo, hi)
        }
        (Some(d), _, _) => d,
        (None, Some(lo), Some(hi)) => 0.0f64.clamp(lo, hi),
        (None, _, _) => 0.0,
    };

    let mimic = match obj.get("mimic") {
        None | Some(Value::Null) => None,
        Some(mv) => {
            if kind == JointKind::Fixed {
                return Err(RobotError::new(format!(
                    "joint `{id}`: fixed joint cannot declare `mimic`"
                )));
            }
            let mobj = mv.as_object().ok_or_else(|| {
                RobotError::new(format!("joint `{id}`: `mimic` must be an object"))
            })?;
            let target = mobj
                .get("joint")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    RobotError::new(format!(
                        "joint `{id}`: `mimic.joint` must be a non-empty string"
                    ))
                })?
                .to_string();
            let multiplier = parse_opt_finite(
                mobj.get("multiplier"),
                &format!("joint `{id}` mimic.multiplier"),
            )?
            .unwrap_or(1.0);
            let offset =
                parse_opt_finite(mobj.get("offset"), &format!("joint `{id}` mimic.offset"))?
                    .unwrap_or(0.0);
            Some(MimicSpec { joint: target, multiplier, offset })
        }
    };

    Ok(RawJoint { id, kind, axis, lower, upper, default_value, explicit_default, mimic })
}

fn resolve_mimic_order(
    joints: &[RobotJointMeta],
    robot_roots: &[RobotRootMeta],
    joint_id_to_index: &HashMap<(usize, String), usize>,
) -> Result<Vec<(usize, usize)>, RobotError> {
    let robot_index_by_id: HashMap<&str, usize> =
        robot_roots.iter().enumerate().map(|(i, r)| (r.id.as_str(), i)).collect();

    let mut driver_of: Vec<Option<usize>> = vec![None; joints.len()];
    for (ji, j) in joints.iter().enumerate() {
        let Some(ref mimic) = j.mimic else { continue };
        let r_idx = robot_index_by_id[j.robot_id.as_str()];
        let driver =
            joint_id_to_index.get(&(r_idx, mimic.joint.clone())).copied().ok_or_else(|| {
                RobotError::new(format!(
                    "joint `{}` mimics unknown or fixed joint `{}` in robot `{}`",
                    j.id, mimic.joint, j.robot_id
                ))
            })?;
        if driver == ji {
            return Err(RobotError::new(format!("joint `{}` cannot mimic itself", j.id)));
        }
        driver_of[ji] = Some(driver);
    }

    // DFS topological order: evaluate drivers before dependents; detect cycles.
    let mut state = vec![0u8; joints.len()]; // 0=unvisited, 1=visiting, 2=done
    let mut order: Vec<(usize, usize)> = Vec::new();
    for start in 0..joints.len() {
        if state[start] != 0 || driver_of[start].is_none() {
            continue;
        }
        let mut chain: Vec<usize> = Vec::new();
        let mut cur = Some(start);
        while let Some(u) = cur {
            if state[u] == 2 {
                break;
            }
            if state[u] == 1 {
                return Err(RobotError::new(format!(
                    "mimic cycle detected involving joint `{}`",
                    joints[u].id
                )));
            }
            state[u] = 1;
            chain.push(u);
            cur = driver_of[u];
        }
        for u in chain.into_iter().rev() {
            state[u] = 2;
            if let Some(d) = driver_of[u] {
                order.push((u, d));
            }
        }
    }
    Ok(order)
}

fn parse_attach_frame(
    ni: usize,
    fname: &str,
    val: &Value,
) -> Result<([f64; 3], [f64; 4]), RobotError> {
    let Some(obj) = val.as_object() else {
        return Err(RobotError::new(format!("node {ni}: frame `{fname}` must be an object")));
    };
    let pos = parse_vec3(
        obj.get("position").ok_or_else(|| {
            RobotError::new(format!("node {ni}: frame `{fname}` missing `position`"))
        })?,
        &format!("node {ni} frame `{fname}` position"),
    )?;
    let normal = parse_vec3(
        obj.get("normal").ok_or_else(|| {
            RobotError::new(format!("node {ni}: frame `{fname}` missing `normal`"))
        })?,
        &format!("node {ni} frame `{fname}` normal"),
    )?;
    let up = match obj.get("up") {
        None | Some(Value::Null) => None,
        Some(v) => Some(parse_vec3(v, &format!("node {ni} frame `{fname}` up"))?),
    };
    let quat = basis_to_quat(normal, up).ok_or_else(|| {
        RobotError::new(format!("node {ni}: frame `{fname}` has degenerate normal"))
    })?;
    Ok((pos, quat))
}

/// Converts `(normal, up)` to a unit quaternion using the right-handed basis of
/// `THREE.Frames.buildBasis` (`three-live/src/kits/frames.ts`), with overflow/underflow-safe
/// normalization of `up_hint`.
pub(crate) fn basis_to_quat(normal: [f64; 3], up_hint: Option<[f64; 3]>) -> Option<[f64; 4]> {
    let z = normalize3(normal)?;
    let mut up = up_hint.and_then(normalize3).unwrap_or_else(|| {
        if z[1].abs() < 0.99 {
            [0.0, 1.0, 0.0]
        } else {
            [0.0, 0.0, 1.0]
        }
    });
    let mut x_raw = cross3(up, z);
    if len3(x_raw) < 1e-6 {
        up = if z[0].abs() < 0.99 { [1.0, 0.0, 0.0] } else { [0.0, 0.0, 1.0] };
        x_raw = cross3(up, z);
    }
    let x = normalize3(x_raw)?;
    let y = cross3(z, x);
    Some(mat3_cols_to_quat(x, y, z))
}

fn has_non_null(node: &Value, key: &str) -> bool {
    node.get(key).is_some_and(|v| !v.is_null())
}

fn parse_node_rigid_transform(
    ni: usize,
    node: &Value,
) -> Result<([f64; 3], [f64; 4], f64), RobotError> {
    let has_matrix = has_non_null(node, "matrix");
    let has_trs = has_non_null(node, "translation")
        || has_non_null(node, "rotation")
        || has_non_null(node, "scale");
    if has_matrix && has_trs {
        return Err(RobotError::new(format!(
            "node {ni}: cannot specify both `matrix` and `translation`/`rotation`/`scale` (glTF 2.0 §5.22)"
        )));
    }
    if has_matrix {
        let mval = &node["matrix"];
        let arr = mval
            .as_array()
            .filter(|a| a.len() == 16)
            .ok_or_else(|| RobotError::new(format!("node {ni}: `matrix` must have 16 numbers")))?;
        let mut m = [0.0f64; 16];
        for (i, v) in arr.iter().enumerate() {
            let x = v.as_f64().filter(|f| f.is_finite()).ok_or_else(|| {
                RobotError::new(format!("node {ni}: `matrix[{i}]` must be a finite number"))
            })?;
            m[i] = x;
        }
        if m[3].abs() > 1e-5
            || m[7].abs() > 1e-5
            || m[11].abs() > 1e-5
            || (m[15] - 1.0).abs() > 1e-5
        {
            return Err(RobotError::new(format!(
                "node {ni}: `matrix` must be affine (bottom row [0, 0, 0, 1])"
            )));
        }
        let t = [m[12], m[13], m[14]];
        let c0 = [m[0], m[1], m[2]];
        let c1 = [m[4], m[5], m[6]];
        let c2 = [m[8], m[9], m[10]];
        let sx = len3(c0);
        let sy = len3(c1);
        let sz = len3(c2);
        let min_s = sx.min(sy).min(sz);
        let max_s = sx.max(sy).max(sz);
        if !min_s.is_finite() || !max_s.is_finite() || min_s <= 1e-6 {
            return Err(RobotError::new(format!(
                "node {ni}: degenerate scale ([{sx}, {sy}, {sz}]) is not supported on articulated robotics chains"
            )));
        }
        let u0 = [c0[0] / sx, c0[1] / sx, c0[2] / sx];
        let u1 = [c1[0] / sy, c1[1] / sy, c1[2] / sy];
        let u2 = [c2[0] / sz, c2[1] / sz, c2[2] / sz];
        let det = dot3(u0, cross3(u1, u2));
        if det <= 0.0 {
            return Err(RobotError::new(format!(
                "node {ni}: negative-determinant (mirrored) matrix is not supported on articulated robotics chains"
            )));
        }
        if dot3(u0, u1).abs() > 1e-4 || dot3(u0, u2).abs() > 1e-4 || dot3(u1, u2).abs() > 1e-4 {
            return Err(RobotError::new(format!(
                "node {ni}: sheared matrix is not supported on articulated robotics chains"
            )));
        }
        if (max_s - min_s) / max_s > 1e-4 {
            return Err(RobotError::new(format!(
                "node {ni}: non-uniform scale ([{sx}, {sy}, {sz}]) is not supported on articulated robotics chains"
            )));
        }
        let avg_scale = sx / 3.0 + sy / 3.0 + sz / 3.0;
        let q = mat3_cols_to_quat(u0, u1, u2);
        return Ok((t, q, avg_scale));
    }

    let t = match node.get("translation") {
        None | Some(Value::Null) => [0.0, 0.0, 0.0],
        Some(v) => parse_vec3(v, &format!("node {ni} translation"))?,
    };
    let q = match node.get("rotation") {
        None | Some(Value::Null) => [0.0, 0.0, 0.0, 1.0],
        Some(v) => {
            let raw = parse_vec4(v, &format!("node {ni} rotation"))?;
            normalize4(raw).ok_or_else(|| {
                RobotError::new(format!("node {ni}: zero-length rotation quaternion"))
            })?
        }
    };
    let scale = match node.get("scale") {
        None | Some(Value::Null) => 1.0,
        Some(v) => {
            let s = parse_vec3(v, &format!("node {ni} scale"))?;
            if s[0] <= 1e-6 || s[1] <= 1e-6 || s[2] <= 1e-6 {
                return Err(RobotError::new(format!(
                    "node {ni}: non-positive scale ({s:?}) is not supported on articulated robotics chains"
                )));
            }
            let min_s = s[0].min(s[1]).min(s[2]);
            let max_s = s[0].max(s[1]).max(s[2]);
            if (max_s - min_s) / max_s > 1e-4 {
                return Err(RobotError::new(format!(
                    "node {ni}: non-uniform scale ({s:?}) is not supported on articulated robotics chains"
                )));
            }
            s[0] / 3.0 + s[1] / 3.0 + s[2] / 3.0
        }
    };
    Ok((t, q, scale))
}

fn parse_opt_finite(val: Option<&Value>, label: &str) -> Result<Option<f64>, RobotError> {
    match val {
        None | Some(Value::Null) => Ok(None),
        Some(v) => v
            .as_f64()
            .filter(|x| x.is_finite())
            .map(Some)
            .ok_or_else(|| RobotError::new(format!("{label}: must be a finite number"))),
    }
}

fn parse_vec3(val: &Value, label: &str) -> Result<[f64; 3], RobotError> {
    let arr = val
        .as_array()
        .filter(|a| a.len() == 3)
        .ok_or_else(|| RobotError::new(format!("{label}: must be a 3-number array")))?;
    let mut out = [0.0f64; 3];
    for (i, v) in arr.iter().enumerate() {
        out[i] = v
            .as_f64()
            .filter(|x| x.is_finite())
            .ok_or_else(|| RobotError::new(format!("{label}[{i}]: must be a finite number")))?;
    }
    Ok(out)
}

fn parse_vec4(val: &Value, label: &str) -> Result<[f64; 4], RobotError> {
    let arr = val
        .as_array()
        .filter(|a| a.len() == 4)
        .ok_or_else(|| RobotError::new(format!("{label}: must be a 4-number array")))?;
    let mut out = [0.0f64; 4];
    for (i, v) in arr.iter().enumerate() {
        out[i] = v
            .as_f64()
            .filter(|x| x.is_finite())
            .ok_or_else(|| RobotError::new(format!("{label}[{i}]: must be a finite number")))?;
    }
    Ok(out)
}

#[inline]
fn dot3(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

#[inline]
fn cross3(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

/// Overflow- and underflow-safe Euclidean norm of a 3-vector.
#[inline]
fn len3(v: [f64; 3]) -> f64 {
    let m = v[0].abs().max(v[1].abs()).max(v[2].abs());
    if m == 0.0 || !m.is_finite() {
        return m;
    }
    let x = v[0] / m;
    let y = v[1] / m;
    let z = v[2] / m;
    m * (x * x + y * y + z * z).sqrt()
}

#[inline]
fn normalize3(v: [f64; 3]) -> Option<[f64; 3]> {
    let m = v[0].abs().max(v[1].abs()).max(v[2].abs());
    if !m.is_finite() || m < 1e-12 {
        return None;
    }
    let x = v[0] / m;
    let y = v[1] / m;
    let z = v[2] / m;
    let l = (x * x + y * y + z * z).sqrt();
    if !l.is_finite() || l == 0.0 {
        None
    } else {
        Some([x / l, y / l, z / l])
    }
}

#[inline]
fn normalize4(v: [f64; 4]) -> Option<[f64; 4]> {
    let m = v[0].abs().max(v[1].abs()).max(v[2].abs()).max(v[3].abs());
    if !m.is_finite() || m < 1e-12 {
        return None;
    }
    let a = v[0] / m;
    let b = v[1] / m;
    let c = v[2] / m;
    let d = v[3] / m;
    let l = (a * a + b * b + c * c + d * d).sqrt();
    if !l.is_finite() || l == 0.0 {
        None
    } else {
        Some([a / l, b / l, c / l, d / l])
    }
}

/// Converts a right-handed 3x3 rotation matrix (columns `c0`, `c1`, `c2`) to a unit quaternion `[x, y, z, w]`.
pub(crate) fn mat3_cols_to_quat(c0: [f64; 3], c1: [f64; 3], c2: [f64; 3]) -> [f64; 4] {
    let (m00, m10, m20) = (c0[0], c0[1], c0[2]);
    let (m01, m11, m21) = (c1[0], c1[1], c1[2]);
    let (m02, m12, m22) = (c2[0], c2[1], c2[2]);
    let tr = m00 + m11 + m22;
    let (x, y, z, w) = if tr > 0.0 {
        let s = 0.5 / (tr + 1.0).sqrt();
        ((m21 - m12) * s, (m02 - m20) * s, (m10 - m01) * s, 0.25 / s)
    } else if m00 > m11 && m00 > m22 {
        let s = 2.0 * (1.0 + m00 - m11 - m22).sqrt();
        (0.25 * s, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s)
    } else if m11 > m22 {
        let s = 2.0 * (1.0 + m11 - m00 - m22).sqrt();
        ((m01 + m10) / s, 0.25 * s, (m12 + m21) / s, (m02 - m20) / s)
    } else {
        let s = 2.0 * (1.0 + m22 - m00 - m11).sqrt();
        ((m02 + m20) / s, (m12 + m21) / s, 0.25 * s, (m10 - m01) / s)
    };
    normalize4([x, y, z, w]).unwrap_or([0.0, 0.0, 0.0, 1.0])
}
