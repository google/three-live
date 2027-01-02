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

//! Deterministic `f64` forward kinematics, joint clamping, mimic resolution, and frame poses.

use crate::schema::{
    parse_bytes, parse_gltf_json, EvalNode, FrameBinding, JointKind, ParsedScene, RobotError,
    RobotMetadata,
};

/// Doubles written per TRS pose (`[tx, ty, tz, qx, qy, qz, qw]`).
pub const TRS_STRIDE: usize = 7;

/// Standard ROS REP-103 Z-up (`+X` forward, `+Y` left, `+Z` up) to glTF Y-up (`+Z` forward,
/// `+X` left, `+Y` up) rigid rotation quaternion `[x, y, z, w]`.
pub const Q_ROS_TO_GLTF_FRONT_Z: [f64; 4] = [-0.5, -0.5, -0.5, 0.5];

/// Converts an absolute ROS REP-103 Z-up pose into glTF Y-up scene space.
#[inline]
pub fn ros_pose_to_gltf(pose: LocalTrs) -> LocalTrs {
    LocalTrs {
        translation: quat_rotate(Q_ROS_TO_GLTF_FRONT_Z, pose.translation),
        rotation: quat_normalize(quat_mul(Q_ROS_TO_GLTF_FRONT_Z, pose.rotation)),
    }
}

/// Local translation + unit quaternion of a glTF node.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct LocalTrs {
    pub translation: [f64; 3],
    pub rotation: [f64; 4],
}

impl LocalTrs {
    pub const IDENTITY: Self = Self { translation: [0.0; 3], rotation: [0.0, 0.0, 0.0, 1.0] };
}

/// World-space (glTF scene-space) translation + unit quaternion.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct WorldTrs {
    pub translation: [f64; 3],
    pub rotation: [f64; 4],
}

/// Named frame pose in glTF scene space.
pub type FramePose = WorldTrs;

/// Layout of the single host-owned shared `f64` buffer used by C ABI and JNI callers.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BufferLayout {
    pub joint_count: usize,
    pub movable_node_count: usize,
    pub link_count: usize,
    pub frame_count: usize,
    pub resolved_joints_offset: usize,
    pub movable_local_trs_offset: usize,
    pub link_world_trs_offset: usize,
    pub frame_world_trs_offset: usize,
    pub total_doubles: usize,
}

impl BufferLayout {
    pub fn as_i32_array(&self) -> [i32; 8] {
        [
            self.joint_count as i32,
            self.movable_node_count as i32,
            self.link_count as i32,
            self.frame_count as i32,
            self.resolved_joints_offset as i32,
            self.movable_local_trs_offset as i32,
            self.link_world_trs_offset as i32,
            self.frame_world_trs_offset as i32,
        ]
    }
}

/// Result of evaluating forward kinematics in pure Rust.
#[derive(Debug, Clone, PartialEq)]
pub struct SolveResult {
    pub resolved_joints: Vec<f64>,
    pub movable_local_trs: Vec<LocalTrs>,
    pub root_local_trs: Vec<LocalTrs>,
    pub link_world_trs: Vec<WorldTrs>,
    pub frame_world_trs: Vec<FramePose>,
}

/// Compiled articulated robot model ready for zero-allocation FK evaluation.
#[derive(Debug, Clone)]
pub struct RobotModel {
    parsed: ParsedScene,
    layout: BufferLayout,
    metadata_json: String,
    fingerprint: u64,
    // Reusable scratch buffers so `solve_into_buffer` performs zero heap allocations per call.
    scratch_joints: Vec<f64>,
    scratch_base_t: Vec<[f64; 3]>,
    scratch_base_q: Vec<[f64; 4]>,
    scratch_local_t: Vec<[f64; 3]>,
    scratch_local_q: Vec<[f64; 4]>,
    scratch_world_t: Vec<[f64; 3]>,
    scratch_world_q: Vec<[f64; 4]>,
    scratch_world_s: Vec<f64>,
    scratch_frame_world: Vec<WorldTrs>,
}

impl RobotModel {
    /// Parses a binary GLB 2.0 or UTF-8 glTF JSON byte slice.
    pub fn from_bytes(bytes: &[u8]) -> Result<Self, RobotError> {
        Self::from_parsed(parse_bytes(bytes)?)
    }

    /// Parses a glTF JSON string.
    pub fn from_gltf_json(json: &str) -> Result<Self, RobotError> {
        Self::from_parsed(parse_gltf_json(json)?)
    }

    fn from_parsed(parsed: ParsedScene) -> Result<Self, RobotError> {
        let joint_count = parsed.metadata.joints.len();
        let movable_node_count = parsed.metadata.movable_nodes.len();
        let link_count = parsed.metadata.links.len();
        let frame_count = parsed.metadata.frames.len();

        let resolved_joints_offset = joint_count;
        let movable_local_trs_offset = resolved_joints_offset
            .checked_add(joint_count)
            .ok_or_else(|| RobotError::new("buffer layout overflow"))?;
        let link_world_trs_offset = movable_local_trs_offset
            .checked_add(
                movable_node_count
                    .checked_mul(TRS_STRIDE)
                    .ok_or_else(|| RobotError::new("buffer layout overflow"))?,
            )
            .ok_or_else(|| RobotError::new("buffer layout overflow"))?;
        let frame_world_trs_offset = link_world_trs_offset
            .checked_add(
                link_count
                    .checked_mul(TRS_STRIDE)
                    .ok_or_else(|| RobotError::new("buffer layout overflow"))?,
            )
            .ok_or_else(|| RobotError::new("buffer layout overflow"))?;
        let total_doubles = frame_world_trs_offset
            .checked_add(
                frame_count
                    .checked_mul(TRS_STRIDE)
                    .ok_or_else(|| RobotError::new("buffer layout overflow"))?,
            )
            .ok_or_else(|| RobotError::new("buffer layout overflow"))?;

        if total_doubles > i32::MAX as usize {
            return Err(RobotError::new("buffer layout exceeds i32::MAX doubles"));
        }

        let layout = BufferLayout {
            joint_count,
            movable_node_count,
            link_count,
            frame_count,
            resolved_joints_offset,
            movable_local_trs_offset,
            link_world_trs_offset,
            frame_world_trs_offset,
            total_doubles,
        };

        let metadata_json = serde_json::to_string(&parsed.metadata)
            .map_err(|e| RobotError::new(format!("failed to serialize robot metadata: {e}")))?;
        let fingerprint = fnv1a_64(metadata_json.as_bytes());

        let robot_count = parsed.metadata.robots.len();
        let eval_len = parsed.eval_nodes.len();
        Ok(Self {
            parsed,
            layout,
            metadata_json,
            fingerprint,
            scratch_joints: vec![0.0; joint_count],
            scratch_base_t: vec![[0.0; 3]; robot_count],
            scratch_base_q: vec![[0.0, 0.0, 0.0, 1.0]; robot_count],
            scratch_local_t: vec![[0.0; 3]; eval_len],
            scratch_local_q: vec![[0.0, 0.0, 0.0, 1.0]; eval_len],
            scratch_world_t: vec![[0.0; 3]; eval_len],
            scratch_world_q: vec![[0.0, 0.0, 0.0, 1.0]; eval_len],
            scratch_world_s: vec![1.0; eval_len],
            scratch_frame_world: vec![
                WorldTrs {
                    translation: [0.0; 3],
                    rotation: [0.0, 0.0, 0.0, 1.0]
                };
                frame_count
            ],
        })
    }

    pub fn metadata(&self) -> &RobotMetadata {
        &self.parsed.metadata
    }

    pub fn metadata_json(&self) -> &str {
        &self.metadata_json
    }

    pub(crate) fn fingerprint(&self) -> u64 {
        self.fingerprint
    }

    pub(crate) fn mimic_order(&self) -> &[(usize, usize)] {
        &self.parsed.mimic_order
    }

    pub(crate) fn scene_objects(&self) -> &[crate::schema::SceneObjectNode] {
        &self.parsed.scene_objects
    }

    pub fn layout(&self) -> BufferLayout {
        self.layout
    }

    /// Required shared `f64` buffer length for [`crate::recording::BoundRecording::sample_into_buffers`]:
    /// standard [`BufferLayout::total_doubles`] followed by `robot_count * 7` root local TRS doubles.
    pub fn recording_buffer_doubles(&self) -> usize {
        self.layout
            .total_doubles
            .saturating_add(self.parsed.metadata.robots.len().saturating_mul(TRS_STRIDE))
    }

    /// Returns the default joint values vector (aligned with `metadata().joints`), already
    /// consistent with joint limits and mimic relationships.
    pub fn default_joint_values(&self) -> Vec<f64> {
        self.parsed.metadata.joints.iter().map(|j| j.default_value).collect()
    }

    /// Evaluates FK for `joint_values` (identity base pose per robot) and returns owned results.
    pub fn solve(&mut self, joint_values: &[f64]) -> Result<SolveResult, RobotError> {
        self.reset_base_poses();
        self.evaluate_internal(joint_values)?;
        self.collect_solve_result()
    }

    /// Evaluates FK for `joint_values` and per-robot ROS-space base poses (`base_poses.len() == robots.len()`).
    pub fn solve_with_bases(
        &mut self,
        joint_values: &[f64],
        base_poses: &[LocalTrs],
    ) -> Result<SolveResult, RobotError> {
        self.set_base_poses(base_poses)?;
        self.evaluate_internal(joint_values)?;
        self.collect_solve_result()
    }

    fn collect_solve_result(&self) -> Result<SolveResult, RobotError> {
        let movable_local_trs = self
            .parsed
            .movable_eval_indices
            .iter()
            .map(|&ei| LocalTrs {
                translation: self.scratch_local_t[ei],
                rotation: self.scratch_local_q[ei],
            })
            .collect();

        let root_local_trs = self
            .parsed
            .robot_eval_indices
            .iter()
            .map(|&ei| LocalTrs {
                translation: self.scratch_local_t[ei],
                rotation: self.scratch_local_q[ei],
            })
            .collect();

        let link_world_trs = self
            .parsed
            .link_eval_indices
            .iter()
            .map(|&ei| WorldTrs {
                translation: self.scratch_world_t[ei],
                rotation: self.scratch_world_q[ei],
            })
            .collect();

        let frame_world_trs = self
            .parsed
            .frame_bindings
            .iter()
            .map(|fb| self.compute_frame_world(fb))
            .collect::<Result<Vec<_>, _>>()?;

        Ok(SolveResult {
            resolved_joints: self.scratch_joints.clone(),
            movable_local_trs,
            root_local_trs,
            link_world_trs,
            frame_world_trs,
        })
    }

    /// Evaluates FK in-place on the single host-owned shared buffer with zero allocations.
    pub fn solve_into_buffer(&mut self, buf: &mut [f64]) -> Result<(), RobotError> {
        self.reset_base_poses();
        let l = self.layout;
        if buf.len() < l.total_doubles {
            return Err(RobotError::new(format!(
                "shared buffer too small: got {} doubles, need {}",
                buf.len(),
                l.total_doubles
            )));
        }
        if l.total_doubles == 0 {
            return Ok(());
        }
        // Copy inputs into scratch first so `buf` can be written safely without aliasing.
        for (dst, &src) in self.scratch_joints.iter_mut().zip(&buf[..l.joint_count]) {
            if !src.is_finite() {
                return Err(RobotError::new("joint input must be finite"));
            }
            *dst = src;
        }
        self.resolve_and_propagate()?;
        self.write_outputs_to_buffer(buf, false, false)
    }

    /// Evaluates FK with explicit joint values and per-robot base poses directly into a
    /// host-owned shared buffer (`buf.len() >= recording_buffer_doubles()`), writing standard
    /// outputs plus `root_local_trs` at offset `layout.total_doubles`, with zero allocations.
    pub(crate) fn solve_with_bases_into_buffer(
        &mut self,
        joint_values: &[f64],
        base_poses: &[LocalTrs],
        buf: &mut [f64],
    ) -> Result<(), RobotError> {
        let needed = self.recording_buffer_doubles();
        if buf.len() < needed {
            return Err(RobotError::new(format!(
                "recording shared buffer too small: got {} doubles, need {needed}",
                buf.len()
            )));
        }
        if needed == 0 {
            return Ok(());
        }
        self.set_base_poses(base_poses)?;
        self.evaluate_internal(joint_values)?;
        self.write_outputs_to_buffer(buf, true, true)
    }

    fn write_outputs_to_buffer(
        &mut self,
        buf: &mut [f64],
        include_roots: bool,
        write_inputs_from_resolved: bool,
    ) -> Result<(), RobotError> {
        let l = self.layout;
        // Validate ALL frame world transforms into scratch BEFORE mutating any output in `buf`.
        for (i, fb) in self.parsed.frame_bindings.iter().enumerate() {
            self.scratch_frame_world[i] = self.compute_frame_world(fb)?;
        }

        if write_inputs_from_resolved {
            buf[..l.joint_count].copy_from_slice(&self.scratch_joints);
        }

        // 1. Resolved joint values (post-clamp + mimic).
        buf[l.resolved_joints_offset..l.resolved_joints_offset + l.joint_count]
            .copy_from_slice(&self.scratch_joints);

        // 2. Local TRS per movable glTF node.
        for (i, &ei) in self.parsed.movable_eval_indices.iter().enumerate() {
            write_trs(
                &mut buf[l.movable_local_trs_offset + i * TRS_STRIDE..],
                self.scratch_local_t[ei],
                self.scratch_local_q[ei],
            );
        }

        // 3. World TRS per link.
        for (i, &ei) in self.parsed.link_eval_indices.iter().enumerate() {
            write_trs(
                &mut buf[l.link_world_trs_offset + i * TRS_STRIDE..],
                self.scratch_world_t[ei],
                self.scratch_world_q[ei],
            );
        }

        // 4. World TRS per frame.
        for (i, pose) in self.scratch_frame_world.iter().enumerate() {
            write_trs(
                &mut buf[l.frame_world_trs_offset + i * TRS_STRIDE..],
                pose.translation,
                pose.rotation,
            );
        }

        // 5. Optional local TRS per robot root node (immediately after `frame_world_trs`).
        if include_roots {
            let root_offset = l.total_doubles;
            for (i, &ei) in self.parsed.robot_eval_indices.iter().enumerate() {
                write_trs(
                    &mut buf[root_offset + i * TRS_STRIDE..],
                    self.scratch_local_t[ei],
                    self.scratch_local_q[ei],
                );
            }
        }

        Ok(())
    }

    fn reset_base_poses(&mut self) {
        self.scratch_base_t.fill([0.0; 3]);
        self.scratch_base_q.fill([0.0, 0.0, 0.0, 1.0]);
    }

    fn set_base_poses(&mut self, base_poses: &[LocalTrs]) -> Result<(), RobotError> {
        let rc = self.parsed.metadata.robots.len();
        if base_poses.len() != rc {
            return Err(RobotError::new(format!(
                "expected {rc} robot base poses, got {}",
                base_poses.len()
            )));
        }
        for (i, pose) in base_poses.iter().enumerate() {
            if !is_finite3(pose.translation) || !is_finite4(pose.rotation) {
                return Err(RobotError::new(format!("robot {i} base pose must be finite")));
            }
            let q = pose.rotation;
            let len = (q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]).sqrt();
            if !len.is_finite() || len <= 1e-12 {
                return Err(RobotError::new(format!(
                    "robot {i} base pose quaternion has zero or non-finite length"
                )));
            }
            self.scratch_base_t[i] = pose.translation;
            self.scratch_base_q[i] = [q[0] / len, q[1] / len, q[2] / len, q[3] / len];
        }
        Ok(())
    }

    fn evaluate_internal(&mut self, joint_values: &[f64]) -> Result<(), RobotError> {
        let jc = self.layout.joint_count;
        if joint_values.len() != jc {
            return Err(RobotError::new(format!(
                "expected {jc} joint values, got {}",
                joint_values.len()
            )));
        }
        for (dst, &src) in self.scratch_joints.iter_mut().zip(joint_values) {
            if !src.is_finite() {
                return Err(RobotError::new("joint input must be finite"));
            }
            *dst = src;
        }
        self.resolve_and_propagate()
    }

    fn resolve_and_propagate(&mut self) -> Result<(), RobotError> {
        let joints = &self.parsed.metadata.joints;

        // 1. Clamp independent (non-mimic) bounded joints.
        for (ji, j) in joints.iter().enumerate() {
            if j.mimic.is_none() {
                self.scratch_joints[ji] = clamp_joint(self.scratch_joints[ji], j.lower, j.upper);
            }
        }

        // 2. Evaluate mimic joints in topological dependency order, clamping bounded dependents
        //    and rejecting non-finite intermediate values.
        for &(ji, driver) in &self.parsed.mimic_order {
            let j = &joints[ji];
            if let Some(ref m) = j.mimic {
                let raw = m.multiplier * self.scratch_joints[driver] + m.offset;
                if !raw.is_finite() {
                    return Err(RobotError::new(format!(
                        "mimic joint `{}` overflowed to a non-finite value",
                        j.id
                    )));
                }
                self.scratch_joints[ji] = clamp_joint(raw, j.lower, j.upper);
            }
        }

        // 3. Compute local and scene-world transforms in topological order (always from bind pose).
        for (ei, node) in self.parsed.eval_nodes.iter().enumerate() {
            let (lt, lq) = compute_local_trs(
                node,
                joints,
                &self.scratch_joints,
                &self.scratch_base_t,
                &self.scratch_base_q,
            );
            if !is_finite3(lt) || !is_finite4(lq) {
                return Err(RobotError::new("local joint transform overflowed to non-finite"));
            }
            self.scratch_local_t[ei] = lt;
            self.scratch_local_q[ei] = lq;

            if let Some(pe) = node.eval_parent {
                let pt = self.scratch_world_t[pe];
                let pq = self.scratch_world_q[pe];
                let ps = self.scratch_world_s[pe];
                let scaled = [lt[0] * ps, lt[1] * ps, lt[2] * ps];
                let rot_t = quat_rotate(pq, scaled);
                let wt = [pt[0] + rot_t[0], pt[1] + rot_t[1], pt[2] + rot_t[2]];
                let wq = quat_normalize(quat_mul(pq, lq));
                let ws = ps * node.bind_scale;
                if !is_finite3(wt) || !is_finite4(wq) || !ws.is_finite() {
                    return Err(RobotError::new("world transform overflowed to non-finite"));
                }
                self.scratch_world_t[ei] = wt;
                self.scratch_world_q[ei] = wq;
                self.scratch_world_s[ei] = ws;
            } else {
                self.scratch_world_t[ei] = lt;
                self.scratch_world_q[ei] = lq;
                self.scratch_world_s[ei] = node.bind_scale;
            }
        }
        Ok(())
    }

    fn compute_frame_world(&self, fb: &FrameBinding) -> Result<WorldTrs, RobotError> {
        match *fb {
            FrameBinding::Node(ei) => Ok(WorldTrs {
                translation: self.scratch_world_t[ei],
                rotation: self.scratch_world_q[ei],
            }),
            FrameBinding::LinkOffset { link_eval_index, local_t, local_q } => {
                let pt = self.scratch_world_t[link_eval_index];
                let pq = self.scratch_world_q[link_eval_index];
                let ps = self.scratch_world_s[link_eval_index];
                let rot_t = quat_rotate(pq, [local_t[0] * ps, local_t[1] * ps, local_t[2] * ps]);
                let wt = [pt[0] + rot_t[0], pt[1] + rot_t[1], pt[2] + rot_t[2]];
                let wq = quat_normalize(quat_mul(pq, local_q));
                if !is_finite3(wt) || !is_finite4(wq) {
                    return Err(RobotError::new("frame world transform overflowed to non-finite"));
                }
                Ok(WorldTrs { translation: wt, rotation: wq })
            }
        }
    }
}

#[inline]
fn is_finite3(v: [f64; 3]) -> bool {
    v[0].is_finite() && v[1].is_finite() && v[2].is_finite()
}

#[inline]
fn is_finite4(v: [f64; 4]) -> bool {
    v[0].is_finite() && v[1].is_finite() && v[2].is_finite() && v[3].is_finite()
}

#[inline]
fn clamp_joint(v: f64, lower: Option<f64>, upper: Option<f64>) -> f64 {
    match (lower, upper) {
        (Some(lo), Some(hi)) => v.clamp(lo, hi),
        _ => v,
    }
}

#[inline]
fn compute_local_trs(
    node: &EvalNode,
    joints: &[crate::schema::RobotJointMeta],
    resolved: &[f64],
    base_t: &[[f64; 3]],
    base_q: &[[f64; 4]],
) -> ([f64; 3], [f64; 4]) {
    let (mut t, mut q) = (node.bind_t, node.bind_q);
    if let Some(ri) = node.robot_index {
        let bt = base_t[ri];
        let bq = base_q[ri];
        if bt != [0.0; 3] || bq != [0.0, 0.0, 0.0, 1.0] {
            let scaled =
                [bt[0] * node.bind_scale, bt[1] * node.bind_scale, bt[2] * node.bind_scale];
            let rot_t = quat_rotate(q, scaled);
            t = [t[0] + rot_t[0], t[1] + rot_t[1], t[2] + rot_t[2]];
            q = quat_normalize(quat_mul(q, bq));
        }
    }
    let Some(ji) = node.joint_index else {
        return (t, q);
    };
    let j = &joints[ji];
    let q_val = resolved[ji];
    match j.kind {
        JointKind::Fixed => (t, q),
        JointKind::Revolute | JointKind::Continuous => {
            let half = 0.5 * q_val;
            let (s, c) = half.sin_cos();
            let q_motion = [j.axis[0] * s, j.axis[1] * s, j.axis[2] * s, c];
            (t, quat_normalize(quat_mul(q, q_motion)))
        }
        JointKind::Prismatic => {
            let scaled_q = q_val * node.bind_scale;
            let delta_local = [j.axis[0] * scaled_q, j.axis[1] * scaled_q, j.axis[2] * scaled_q];
            let delta_parent = quat_rotate(q, delta_local);
            ([t[0] + delta_parent[0], t[1] + delta_parent[1], t[2] + delta_parent[2]], q)
        }
    }
}

fn fnv1a_64(bytes: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for &b in bytes {
        h ^= b as u64;
        h = h.wrapping_mul(0x0100_0000_01b3);
    }
    h
}

#[inline]
fn write_trs(dst: &mut [f64], t: [f64; 3], q: [f64; 4]) {
    dst[0] = t[0];
    dst[1] = t[1];
    dst[2] = t[2];
    dst[3] = q[0];
    dst[4] = q[1];
    dst[5] = q[2];
    dst[6] = q[3];
}

#[inline]
pub(crate) fn quat_mul(a: [f64; 4], b: [f64; 4]) -> [f64; 4] {
    let [ax, ay, az, aw] = a;
    let [bx, by, bz, bw] = b;
    [
        aw * bx + ax * bw + ay * bz - az * by,
        aw * by - ax * bz + ay * bw + az * bx,
        aw * bz + ax * by - ay * bx + az * bw,
        aw * bw - ax * bx - ay * by - az * bz,
    ]
}

#[inline]
pub(crate) fn quat_normalize(q: [f64; 4]) -> [f64; 4] {
    let l = (q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]).sqrt();
    if l > 0.0 && l.is_finite() {
        [q[0] / l, q[1] / l, q[2] / l, q[3] / l]
    } else {
        [0.0, 0.0, 0.0, 1.0]
    }
}

#[inline]
pub(crate) fn quat_rotate(q: [f64; 4], v: [f64; 3]) -> [f64; 3] {
    let [qx, qy, qz, qw] = q;
    let [vx, vy, vz] = v;
    let tx = 2.0 * (qy * vz - qz * vy);
    let ty = 2.0 * (qz * vx - qx * vz);
    let tz = 2.0 * (qx * vy - qy * vx);
    [
        vx + qw * tx + (qy * tz - qz * ty),
        vy + qw * ty + (qz * tx - qx * tz),
        vz + qw * tz + (qx * ty - qy * tx),
    ]
}
