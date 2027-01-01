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

//! Multi-hop ROS 2 `/tf` & `/tf_static` transform tree resolver with REP-105 normalization,
//! edge inversion, gap propagation across dynamic edges, and `--zero-origin` rebasing.

use crate::mcap::tlrec_writer::{compute_auto_threshold_ns, GapPolicy};
use crate::urdf::math::{hypot4, quat_mul, quat_normalize, quat_rotate};
use std::collections::{BTreeMap, BTreeSet, HashMap, VecDeque};
use three_live_robotics::{slerp_shortest_arc, LocalTrs};

const MAX_TF_EDGES: usize = 16_384;
const MAX_TOTAL_RAW_TF_SAMPLES: usize = 10_000_000;

/// REP-105 frame normalization: trims whitespace and strips any leading `'/'`.
#[inline]
pub fn normalize_frame_id(raw: &str) -> &str {
    raw.trim().trim_start_matches('/')
}

#[inline]
fn validate_local_trs(translation: [f64; 3], rotation_xyzw: [f64; 4]) -> Option<LocalTrs> {
    if !translation.iter().all(|v| v.is_finite()) || !rotation_xyzw.iter().all(|v| v.is_finite()) {
        return None;
    }
    let qlen = hypot4(rotation_xyzw[0], rotation_xyzw[1], rotation_xyzw[2], rotation_xyzw[3]);
    if !qlen.is_finite() || qlen <= 1e-12 {
        return None;
    }
    Some(LocalTrs {
        translation,
        rotation: [
            rotation_xyzw[0] / qlen,
            rotation_xyzw[1] / qlen,
            rotation_xyzw[2] / qlen,
            rotation_xyzw[3] / qlen,
        ],
    })
}

#[inline]
fn trs_inverse(a: LocalTrs) -> LocalTrs {
    let q_inv = [-a.rotation[0], -a.rotation[1], -a.rotation[2], a.rotation[3]];
    let r_t = quat_rotate(q_inv, a.translation);
    LocalTrs { translation: [-r_t[0], -r_t[1], -r_t[2]], rotation: q_inv }
}

#[inline]
fn trs_compose(a: LocalTrs, b: LocalTrs) -> LocalTrs {
    let rt = quat_rotate(a.rotation, b.translation);
    let q = quat_normalize(quat_mul(a.rotation, b.rotation));
    LocalTrs {
        translation: [a.translation[0] + rt[0], a.translation[1] + rt[1], a.translation[2] + rt[2]],
        rotation: q,
    }
}

#[inline]
fn trs_interpolate(a: LocalTrs, b: LocalTrs, alpha: f64) -> LocalTrs {
    let omt = 1.0 - alpha;
    LocalTrs {
        translation: [
            a.translation[0] * omt + b.translation[0] * alpha,
            a.translation[1] * omt + b.translation[1] * alpha,
            a.translation[2] * omt + b.translation[2] * alpha,
        ],
        rotation: slerp_shortest_arc(a.rotation, b.rotation, alpha),
    }
}

#[derive(Debug, Clone)]
struct RawTfSample {
    ts_ns: i64,
    /// `None` marks a dropped non-finite / invalid quaternion sample so we never interpolate across it.
    pose: Option<LocalTrs>,
}

#[derive(Debug, Clone)]
struct PreparedDynamicEdge {
    timestamps_ns: Vec<i64>,
    poses: Vec<LocalTrs>,
    /// `gap_after[i]` is true iff `(timestamps_ns[i], timestamps_ns[i + 1])` is a gap.
    gap_after: Vec<bool>,
}

impl PreparedDynamicEdge {
    fn from_raw(raw: &[RawTfSample], gap_policy: GapPolicy) -> Self {
        // Sort stably by timestamp and deduplicate identical timestamps (keep last).
        let mut sorted: Vec<RawTfSample> = raw.to_vec();
        sorted.sort_by_key(|s| s.ts_ns);

        let mut dedup: Vec<RawTfSample> = Vec::with_capacity(sorted.len());
        for s in sorted {
            if let Some(last) = dedup.last_mut() {
                if last.ts_ns == s.ts_ns {
                    *last = s;
                    continue;
                }
            }
            dedup.push(s);
        }

        let mut timestamps_ns = Vec::with_capacity(dedup.len());
        let mut poses = Vec::with_capacity(dedup.len());
        let mut forced_gap_after: Vec<bool> = Vec::new();
        let mut saw_corrupt_since_last_valid = false;

        for s in dedup {
            if let Some(p) = s.pose {
                if !timestamps_ns.is_empty() {
                    forced_gap_after.push(saw_corrupt_since_last_valid);
                }
                timestamps_ns.push(s.ts_ns);
                poses.push(p);
                saw_corrupt_since_last_valid = false;
            } else if !timestamps_ns.is_empty() {
                saw_corrupt_since_last_valid = true;
            }
        }

        let threshold_ns = match gap_policy {
            GapPolicy::Auto => {
                let mut deltas: Vec<u64> = Vec::new();
                for i in 0..timestamps_ns.len().saturating_sub(1) {
                    if !forced_gap_after[i] {
                        let dt = timestamps_ns[i + 1].abs_diff(timestamps_ns[i]);
                        if dt > 0 {
                            deltas.push(dt);
                        }
                    }
                }
                compute_auto_threshold_ns(&mut deltas)
            }
            GapPolicy::FixedNs(ns) => ns,
        };

        let mut gap_after = Vec::with_capacity(forced_gap_after.len());
        for i in 0..timestamps_ns.len().saturating_sub(1) {
            let dt = timestamps_ns[i + 1].abs_diff(timestamps_ns[i]);
            gap_after.push(forced_gap_after[i] || dt > threshold_ns);
        }

        Self { timestamps_ns, poses, gap_after }
    }

    fn sample_at(&self, t_ns: i64) -> Option<LocalTrs> {
        if self.timestamps_ns.is_empty() {
            return None;
        }
        let hi = self.timestamps_ns.partition_point(|&ts| ts <= t_ns);
        if hi == 0 {
            return None; // Leading gap on this edge
        }
        if self.timestamps_ns[hi - 1] == t_ns {
            return Some(self.poses[hi - 1]);
        }
        if hi == self.timestamps_ns.len() {
            return None; // Trailing gap on this edge
        }
        let lo = hi - 1;
        if self.gap_after[lo] {
            return None; // Interior gap on this edge
        }
        let t0 = self.timestamps_ns[lo];
        let t1 = self.timestamps_ns[hi];
        let alpha = (t_ns as i128 - t0 as i128) as f64 / (t1 as i128 - t0 as i128) as f64;
        Some(trs_interpolate(self.poses[lo], self.poses[hi], alpha))
    }

    /// Returns true if `(t_lo, t_hi)` crosses or touches any gap on this dynamic edge.
    fn has_gap_in_open_interval(&self, t_lo: i64, t_hi: i64) -> bool {
        if self.timestamps_ns.is_empty() {
            return true;
        }
        let first = *self.timestamps_ns.first().expect("non-empty");
        let last = *self.timestamps_ns.last().expect("non-empty");
        if t_lo < first || t_hi > last {
            return true;
        }
        // Any edge gap `[ts[i], ts[i+1]]` overlapping `(t_lo, t_hi)` satisfies `ts[i] < t_hi && ts[i+1] > t_lo`.
        let start_i = self.timestamps_ns.partition_point(|&ts| ts <= t_lo).saturating_sub(1);
        for i in start_i..self.gap_after.len() {
            let a = self.timestamps_ns[i];
            let b = self.timestamps_ns[i + 1];
            if a >= t_hi {
                break;
            }
            if self.gap_after[i] && b > t_lo {
                return true;
            }
        }
        false
    }
}

/// Collected `/tf` and `/tf_static` edges from an MCAP recording.
#[derive(Debug, Default)]
pub struct TfTree {
    /// Static latched edges `(parent, child) -> pose` (last message wins).
    static_edges: BTreeMap<(String, String), LocalTrs>,
    /// Dynamic edges `(parent, child) -> timestamped samples`.
    dynamic_edges: BTreeMap<(String, String), Vec<RawTfSample>>,
    /// Distinct parents observed per child frame (for diagnostics).
    parents_by_child: BTreeMap<String, BTreeSet<String>>,
    total_dynamic_samples: usize,
    pub dropped_non_finite_count: usize,
}

#[derive(Debug, Clone)]
pub struct ResolvedBaseTrack {
    pub fixed_frame: String,
    pub base_frame: String,
    /// True if every hop in `fixed -> base` came purely from `/tf_static`.
    pub is_static_only: bool,
    /// Absolute timestamps in nanoseconds (strictly increasing).
    pub timestamps_ns: Vec<i64>,
    /// ROS REP-103 Z-up poses aligned with `timestamps_ns`.
    pub poses: Vec<LocalTrs>,
    /// Explicit interior gaps `[ts_a, ts_b]` (absolute ns) where any dynamic TF edge dropped out.
    pub interior_gaps_abs: Vec<[i64; 2]>,
    /// Applied `--zero-origin` offset `[tx0, ty0, tz0]` in ROS coordinates, if any.
    pub origin_offset_ros: Option<[f64; 3]>,
    pub warnings: Vec<String>,
}

impl TfTree {
    pub fn is_empty(&self) -> bool {
        self.static_edges.is_empty() && self.dynamic_edges.is_empty()
    }

    pub fn add_static_transform(
        &mut self,
        parent: &str,
        child: &str,
        translation: [f64; 3],
        rotation_xyzw: [f64; 4],
    ) -> Result<(), String> {
        let p = normalize_frame_id(parent);
        let c = normalize_frame_id(child);
        if p.is_empty() || c.is_empty() || p == c {
            return Ok(());
        }
        let key = (p.to_string(), c.to_string());
        if !self.static_edges.contains_key(&key)
            && self.static_edges.len() + self.dynamic_edges.len() >= MAX_TF_EDGES
        {
            return Err(format!("MCAP exceeds maximum TF edge count ({MAX_TF_EDGES})"));
        }
        if let Some(pose) = validate_local_trs(translation, rotation_xyzw) {
            self.parents_by_child.entry(c.to_string()).or_default().insert(p.to_string());
            self.static_edges.insert(key, pose);
        } else {
            self.dropped_non_finite_count += 1;
        }
        Ok(())
    }

    pub fn add_dynamic_transform(
        &mut self,
        ts_ns: i64,
        parent: &str,
        child: &str,
        translation: [f64; 3],
        rotation_xyzw: [f64; 4],
    ) -> Result<(), String> {
        let p = normalize_frame_id(parent);
        let c = normalize_frame_id(child);
        if p.is_empty() || c.is_empty() || p == c {
            return Ok(());
        }
        let key = (p.to_string(), c.to_string());
        if !self.dynamic_edges.contains_key(&key)
            && self.static_edges.len() + self.dynamic_edges.len() >= MAX_TF_EDGES
        {
            return Err(format!("MCAP exceeds maximum TF edge count ({MAX_TF_EDGES})"));
        }
        if self.total_dynamic_samples >= MAX_TOTAL_RAW_TF_SAMPLES {
            return Err(format!(
                "MCAP exceeds maximum dynamic TF sample count ({MAX_TOTAL_RAW_TF_SAMPLES})"
            ));
        }
        let pose = validate_local_trs(translation, rotation_xyzw);
        if pose.is_none() {
            self.dropped_non_finite_count += 1;
        } else {
            self.parents_by_child.entry(c.to_string()).or_default().insert(p.to_string());
        }
        self.total_dynamic_samples += 1;
        self.dynamic_edges.entry(key).or_default().push(RawTfSample { ts_ns, pose });
        Ok(())
    }

    pub fn has_frame(&self, frame: &str) -> bool {
        let norm = normalize_frame_id(frame);
        !norm.is_empty()
            && self
                .static_edges
                .keys()
                .chain(self.dynamic_edges.keys())
                .any(|(p, c)| p == norm || c == norm)
    }

    pub fn available_frames(&self) -> Vec<String> {
        let mut set = BTreeSet::new();
        for (p, c) in self.static_edges.keys().chain(self.dynamic_edges.keys()) {
            set.insert(p.clone());
            set.insert(c.clone());
        }
        set.into_iter().collect()
    }

    /// Resolves a multi-hop base pose trajectory `T_{fixed -> base}(t)` across `/tf` and `/tf_static`.
    pub fn resolve_base_track(
        &self,
        fixed_frame: &str,
        base_frame: &str,
        gap_policy: GapPolicy,
        zero_origin: bool,
    ) -> Result<ResolvedBaseTrack, String> {
        let fixed = normalize_frame_id(fixed_frame);
        let base = normalize_frame_id(base_frame);
        if fixed.is_empty() || base.is_empty() {
            return Err("fixed_frame and base_frame must be non-empty".to_string());
        }

        let mut warnings = Vec::new();
        if self.dropped_non_finite_count > 0 {
            warnings.push(format!(
                "dropped {} non-finite or zero-quaternion /tf transform(s) and marked gaps",
                self.dropped_non_finite_count
            ));
        }

        if fixed == base {
            warnings.push(format!(
                "fixed frame \"{fixed}\" equals base frame \"{base}\"; emitting identity base pose"
            ));
            return Ok(ResolvedBaseTrack {
                fixed_frame: fixed.to_string(),
                base_frame: base.to_string(),
                is_static_only: true,
                timestamps_ns: Vec::new(),
                poses: Vec::new(),
                interior_gaps_abs: Vec::new(),
                origin_offset_ros: None,
                warnings,
            });
        }

        for (child, parents) in &self.parents_by_child {
            if parents.len() > 1 {
                let list: Vec<&str> = parents.iter().map(String::as_str).collect();
                warnings.push(format!(
                    "TF frame \"{child}\" has multiple parents ({}); shortest path will be used",
                    list.join(", ")
                ));
            }
        }

        // Build undirected adjacency list. Dynamic edges take precedence if the same pair exists in both.
        #[derive(Clone)]
        struct AdjEdge {
            next: String,
            key: (String, String),
            is_dynamic: bool,
            inverted: bool,
        }

        let mut adj: HashMap<String, Vec<AdjEdge>> = HashMap::new();
        let mut seen_dir: BTreeSet<(String, String)> = BTreeSet::new();
        for ((p, c), samples) in &self.dynamic_edges {
            // Only let a dynamic edge shadow a static edge if it has at least one valid sample.
            if !samples.iter().any(|s| s.pose.is_some()) {
                continue;
            }
            seen_dir.insert((p.clone(), c.clone()));
            adj.entry(p.clone()).or_default().push(AdjEdge {
                next: c.clone(),
                key: (p.clone(), c.clone()),
                is_dynamic: true,
                inverted: false,
            });
            adj.entry(c.clone()).or_default().push(AdjEdge {
                next: p.clone(),
                key: (p.clone(), c.clone()),
                is_dynamic: true,
                inverted: true,
            });
        }
        for (p, c) in self.static_edges.keys() {
            if seen_dir.contains(&(p.clone(), c.clone())) {
                continue;
            }
            adj.entry(p.clone()).or_default().push(AdjEdge {
                next: c.clone(),
                key: (p.clone(), c.clone()),
                is_dynamic: false,
                inverted: false,
            });
            adj.entry(c.clone()).or_default().push(AdjEdge {
                next: p.clone(),
                key: (p.clone(), c.clone()),
                is_dynamic: false,
                inverted: true,
            });
        }

        // BFS from `fixed` to `base`.
        let mut prev: HashMap<String, (String, AdjEdge)> = HashMap::new();
        let mut q = VecDeque::new();
        let mut visited: BTreeSet<String> = BTreeSet::new();
        visited.insert(fixed.to_string());
        q.push_back(fixed.to_string());

        let mut found = false;
        while let Some(cur) = q.pop_front() {
            if cur == base {
                found = true;
                break;
            }
            if let Some(edges) = adj.get(&cur) {
                for e in edges {
                    if visited.insert(e.next.clone()) {
                        prev.insert(e.next.clone(), (cur.clone(), e.clone()));
                        q.push_back(e.next.clone());
                    }
                }
            }
        }

        if !found {
            let frames = self.available_frames();
            let list = if frames.is_empty() {
                "(no /tf or /tf_static frames found in MCAP)".to_string()
            } else {
                frames.join(", ")
            };
            return Err(format!(
                "no TF transform path from fixed frame \"{fixed}\" to base frame \"{base}\"; available TF frames: {list}"
            ));
        }

        let mut chain: Vec<AdjEdge> = Vec::new();
        let mut cur = base.to_string();
        while cur != fixed {
            let (p, edge) = prev.remove(&cur).expect("BFS parent exists");
            chain.push(edge);
            cur = p;
        }
        chain.reverse();

        // Prepare dynamic edges along the chain and collect union of timestamps.
        enum ChainHop {
            Static(LocalTrs),
            Dynamic { edge: PreparedDynamicEdge, inverted: bool },
        }

        let mut hops: Vec<ChainHop> = Vec::with_capacity(chain.len());
        let mut all_ts_set: BTreeSet<i64> = BTreeSet::new();
        for e in &chain {
            if e.is_dynamic {
                let prepared =
                    PreparedDynamicEdge::from_raw(&self.dynamic_edges[&e.key], gap_policy);
                for &ts in &prepared.timestamps_ns {
                    all_ts_set.insert(ts);
                }
                hops.push(ChainHop::Dynamic { edge: prepared, inverted: e.inverted });
            } else {
                let raw = self.static_edges[&e.key];
                let pose = if e.inverted { trs_inverse(raw) } else { raw };
                hops.push(ChainHop::Static(pose));
            }
        }

        // All-static chain (no dynamic edges at all).
        let has_dynamic = hops.iter().any(|h| matches!(h, ChainHop::Dynamic { .. }));
        if !has_dynamic {
            let mut composed = LocalTrs::IDENTITY;
            for h in &hops {
                if let ChainHop::Static(p) = h {
                    composed = trs_compose(composed, *p);
                }
            }
            let (pose, origin_offset) = if zero_origin {
                let off = composed.translation;
                (LocalTrs { translation: [0.0; 3], rotation: composed.rotation }, Some(off))
            } else {
                (composed, None)
            };
            return Ok(ResolvedBaseTrack {
                fixed_frame: fixed.to_string(),
                base_frame: base.to_string(),
                is_static_only: true,
                timestamps_ns: vec![0],
                poses: vec![pose],
                interior_gaps_abs: Vec::new(),
                origin_offset_ros: origin_offset,
                warnings,
            });
        }

        // Evaluate composed pose at every candidate timestamp; mark missing/broken timestamps as gaps.
        let mut timestamps_ns: Vec<i64> = Vec::new();
        let mut poses: Vec<LocalTrs> = Vec::new();
        let mut gap_before_next = false;
        let mut forced_gaps: Vec<bool> = Vec::new();

        for ts in all_ts_set {
            let mut composed = LocalTrs::IDENTITY;
            let mut valid = true;
            for h in &hops {
                match h {
                    ChainHop::Static(p) => composed = trs_compose(composed, *p),
                    ChainHop::Dynamic { edge, inverted } => {
                        if let Some(p) = edge.sample_at(ts) {
                            let step = if *inverted { trs_inverse(p) } else { p };
                            composed = trs_compose(composed, step);
                        } else {
                            valid = false;
                            break;
                        }
                    }
                }
            }
            if valid {
                if !timestamps_ns.is_empty() {
                    forced_gaps.push(gap_before_next);
                }
                timestamps_ns.push(ts);
                poses.push(composed);
                gap_before_next = false;
            } else if !timestamps_ns.is_empty() {
                gap_before_next = true;
            }
        }

        if timestamps_ns.is_empty() {
            return Err(format!(
                "TF chain \"{fixed}\" -> \"{base}\" has no overlapping valid dynamic timestamps"
            ));
        }

        // Propagate gaps: any consecutive pair where an underlying dynamic edge had a gap in `(t_i, t_{i+1})`
        // OR where an invalid timestamp fell between them becomes an explicit interior gap.
        let mut interior_gaps_abs: Vec<[i64; 2]> = Vec::new();
        for i in 0..timestamps_ns.len().saturating_sub(1) {
            let t0 = timestamps_ns[i];
            let t1 = timestamps_ns[i + 1];
            let edge_gap = hops.iter().any(|h| match h {
                ChainHop::Static(_) => false,
                ChainHop::Dynamic { edge, .. } => edge.has_gap_in_open_interval(t0, t1),
            });
            if forced_gaps[i] || edge_gap {
                interior_gaps_abs.push([t0, t1]);
            }
        }

        let origin_offset_ros = if zero_origin {
            let off = poses[0].translation;
            for p in &mut poses {
                p.translation[0] -= off[0];
                p.translation[1] -= off[1];
                p.translation[2] -= off[2];
            }
            Some(off)
        } else {
            None
        };

        Ok(ResolvedBaseTrack {
            fixed_frame: fixed.to_string(),
            base_frame: base.to_string(),
            is_static_only: false,
            timestamps_ns,
            poses,
            interior_gaps_abs,
            origin_offset_ros,
            warnings,
        })
    }
}
