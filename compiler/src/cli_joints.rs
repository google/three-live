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
    mimic: Option<MimicSpec>,
}

/// Solved local transform override for one movable glTF node.
#[derive(Clone, Debug)]
pub(crate) struct NodeLocalOverride {
    pub(crate) node_index: usize,
    pub(crate) translation: [f32; 3],
    pub(crate) rotation: [f32; 4],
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

/// Parses `extras.threeLive.robotics` v1 from a binary GLB and solves local TRS overrides
/// for every movable joint node after applying `spec` (e.g. `"shoulder_pan=0.5,elbow_flex=-0.8"`).
pub(crate) fn solve_glb_joints(
    glb_bytes: &[u8],
    spec: &str,
) -> Result<Vec<NodeLocalOverride>, String> {
    let overrides = parse_joints_arg(spec)?;
    let gltf = extract_glb_json(glb_bytes)?;
    solve_gltf_joints(&gltf, &overrides)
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

fn extract_glb_json(bytes: &[u8]) -> Result<Value, String> {
    if bytes.len() < 20 || &bytes[0..4] != b"glTF" {
        return Err("--joints requires a binary GLB 2.0 input carrying extras.threeLive.robotics"
            .to_string());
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
    serde_json::from_slice(&bytes[20..json_end])
        .map_err(|e| format!("failed to parse GLB JSON chunk: {e}"))
}

fn solve_gltf_joints(
    root: &Value,
    overrides: &[(String, f64)],
) -> Result<Vec<NodeLocalOverride>, String> {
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
    let mut robot_ids: Vec<String> = Vec::new();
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
            if robot_ids.len() >= MAX_ROBOTS {
                return Err(format!("robot count exceeds limit ({MAX_ROBOTS})"));
            }
            let rid = resolve_node_id(node, ni, "robot");
            if !seen_robot_ids.insert(rid.clone()) {
                return Err(format!("duplicate robot id `{rid}`"));
            }
            let r_idx = robot_ids.len();
            robot_ids.push(rid);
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
            if robot_ids.len() >= MAX_ROBOTS {
                return Err(format!("robot count exceeds limit ({MAX_ROBOTS})"));
            }
            let rid = resolve_node_id(node, ni, "robot");
            if !seen_robot_ids.insert(rid.clone()) {
                return Err(format!("duplicate robot id `{rid}`"));
            }
            let r_idx = robot_ids.len();
            robot_ids.push(rid);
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

        let robot_id = robot_ids[r_idx].clone();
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

        let (bind_t, bind_q) = parse_node_bind_tr(ni, node)?;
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
            mimic,
        });
    }

    if joints.is_empty() {
        return Err(
            "GLB contains no movable `extras.threeLive.robotics` joints; cannot apply --joints"
                .to_string(),
        );
    }

    // Mimic topological order, cycle check, & default propagation (matches `schema.rs`).
    let robot_idx_by_id: HashMap<&str, usize> =
        robot_ids.iter().enumerate().map(|(i, id)| (id.as_str(), i)).collect();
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

    // Start from default values, apply CLI overrides, clamp, and propagate mimics.
    let mut values: Vec<f64> = joints.iter().map(|j| j.default_value).collect();
    let mut assigned_idx = HashSet::new();
    for (key, val) in overrides {
        let Some(&ji) = joint_lookup.get(key) else {
            let available: Vec<&str> = joints.iter().map(|j| j.id.as_str()).collect();
            return Err(format!(
                "unknown joint `{key}` (available joints: {})",
                available.join(", ")
            ));
        };
        if !assigned_idx.insert(ji) {
            return Err(format!("--joints specifies joint `{}` more than once", joints[ji].id));
        }
        if let Some(ref m) = joints[ji].mimic {
            return Err(format!(
                "joint `{}` is a mimic joint driven by `{}`; set `{}` instead",
                joints[ji].id, m.joint, m.joint
            ));
        }
        values[ji] = *val;
    }

    let mut resolved = vec![0.0f64; joints.len()];
    for (i, j) in joints.iter().enumerate() {
        resolved[i] = match (j.lower, j.upper) {
            (Some(lo), Some(hi)) => values[i].clamp(lo, hi),
            _ => values[i],
        };
    }
    for &(dep, drv) in &mimic_order {
        let j = &joints[dep];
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

    // Compute local TRS per movable joint node.
    let mut out = Vec::with_capacity(joints.len());
    for (i, j) in joints.iter().enumerate() {
        let q_val = resolved[i];
        let (lt, lq) = match j.kind {
            JointKind::Revolute | JointKind::Continuous => {
                let half = 0.5 * q_val;
                let (s, c) = half.sin_cos();
                let qm = [j.axis[0] * s, j.axis[1] * s, j.axis[2] * s, c];
                (j.bind_t, quat_normalize(quat_mul(j.bind_q, qm)))
            }
            JointKind::Prismatic => {
                let delta = quat_rotate(
                    j.bind_q,
                    [j.axis[0] * q_val, j.axis[1] * q_val, j.axis[2] * q_val],
                );
                ([j.bind_t[0] + delta[0], j.bind_t[1] + delta[1], j.bind_t[2] + delta[2]], j.bind_q)
            }
            JointKind::Fixed => unreachable!("fixed joints are skipped above"),
        };
        let t32 = [lt[0] as f32, lt[1] as f32, lt[2] as f32];
        let q32 = [lq[0] as f32, lq[1] as f32, lq[2] as f32, lq[3] as f32];
        if !t32.iter().all(|x| x.is_finite()) || !q32.iter().all(|x| x.is_finite()) {
            return Err(format!("joint `{}` transform overflowed f32 range", j.id));
        }
        out.push(NodeLocalOverride { node_index: j.node_index, translation: t32, rotation: q32 });
    }
    Ok(out)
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

fn node_semantic_type(node: &Value) -> Option<String> {
    node.get("extras")
        .and_then(|e| e.get("semanticType"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

fn resolve_node_id(node: &Value, ni: usize, prefix: &str) -> String {
    if let Some(sid) = node
        .get("extras")
        .and_then(|e| e.get("semanticId"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return sid.to_string();
    }
    if let Some(name) =
        node.get("name").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty())
    {
        return name.to_string();
    }
    format!("{prefix}_{ni}")
}

fn parse_node_bind_tr(ni: usize, node: &Value) -> Result<([f64; 3], [f64; 4]), String> {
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
        return Ok(([m[12], m[13], m[14]], mat3_cols_to_quat(u0, u1, u2)));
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
    }
    Ok((t, q))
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
}
