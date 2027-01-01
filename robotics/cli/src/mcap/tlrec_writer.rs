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

//! Gap detection, segment-preserving decimation, shared time-table deduplication,
//! `.tlrec` v1 binary emission, and `--embed-into` GLB embedding.

use crate::mcap::cdr::{
    decode_joint_state_cdr, decode_tf_message_cdr, is_joint_state_schema, is_tf_message_schema,
};
use crate::mcap::reader::stream_mcap_messages;
use crate::mcap::tf_tree::{normalize_frame_id, TfTree};
use crate::urdf::package_resolver::read_bounded_file;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use three_live_robotics::recording::MAX_SAFE_TIME_NS;
use three_live_robotics::{
    embed_tlrec_into_glb, encode_tlrec, extract_embedded_recording_from_glb, BasePoseTrackInput,
    BoundRecording, JointTrackInput, RecordingBuildInput, RecordingExtraMetadata, RobotModel,
    RobotRecording, TimeTableInput, TrackInterpolation, ValueType,
};

const MAX_ROBOT_GLB_BYTES: u64 = 512 * 1024 * 1024;
const MAX_RAW_JOINT_NAMES: usize = 4096;
const MAX_TOTAL_RAW_JOINT_SAMPLES: usize = 50_000_000;
const AUTO_GAP_MIN_NS: u64 = 250_000_000; // 0.25 s
const SIM_TIME_THRESHOLD_NS: i64 = 1_000_000_000_000_000; // ~11.5 days
const WALL_TIME_THRESHOLD_NS: i64 = 1_000_000_000_000_000_000; // ~year 2001 in Unix ns

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum GapPolicy {
    /// Automatic threshold per time table: `max(0.25 s, 4 * median_dt)`.
    #[default]
    Auto,
    /// Fixed threshold in nanoseconds.
    FixedNs(u64),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TimestampSource {
    /// Use ROS `header.stamp` when non-zero & valid, falling back to MCAP `log_time`.
    #[default]
    Auto,
    /// Always require ROS `header.stamp` (skip messages with zero stamp).
    Header,
    /// Always use MCAP `log_time`.
    Log,
}

#[derive(Debug, Clone)]
pub struct McapConvertOptions {
    /// Optional robot GLB used to validate joint bindings, infer `--base-frame`, and support `--embed-into`.
    pub robot_glb: Option<PathBuf>,
    /// Optional topic allowlist for `JointState` (empty = auto-discover all `JointState` topics).
    pub joint_topics: Vec<String>,
    /// Fixed world frame for `/tf` base pose extraction (e.g. `odom`, `map`, `world`).
    pub fixed_frame: Option<String>,
    /// Robot base frame for `/tf` base pose extraction (defaults to robot root link when `--robot` is given).
    pub base_frame: Option<String>,
    /// Subtract initial base translation so the robot starts at the scene origin.
    pub zero_origin: bool,
    /// Gap detection policy (`auto` or fixed nanoseconds).
    pub gap_policy: GapPolicy,
    /// Timestamp source (`auto`, `header`, or `log`).
    pub timestamp_source: TimestampSource,
    /// Optional max output sample rate in Hz (decimates strictly within valid non-gap segments).
    pub max_hz: Option<f64>,
    /// On-disk float width for joint angle/position tracks (default `F32`).
    pub value_type: ValueType,
    /// Optional task ID metadata.
    pub task_id: Option<String>,
    /// Optional task instruction metadata.
    pub task_instruction: Option<String>,
}

impl Default for McapConvertOptions {
    fn default() -> Self {
        Self {
            robot_glb: None,
            joint_topics: Vec::new(),
            fixed_frame: None,
            base_frame: None,
            zero_origin: false,
            gap_policy: GapPolicy::Auto,
            timestamp_source: TimestampSource::Auto,
            max_hz: None,
            value_type: ValueType::F32,
            task_id: None,
            task_instruction: None,
        }
    }
}

#[derive(Debug, Clone)]
pub struct McapConvertStats {
    pub duration_ns: u64,
    pub time_table_count: usize,
    pub joint_track_count: usize,
    pub base_pose_track_count: usize,
    pub timeline_gap_count: usize,
    pub tlrec_bytes: usize,
    pub chunks_read: usize,
    pub chunks_skipped: usize,
    pub matched_joint_count: Option<usize>,
    pub unmatched_joint_ids: Vec<String>,
    pub ignored_mimic_joint_ids: Vec<String>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct McapConvertResult {
    pub tlrec: Vec<u8>,
    pub embedded_glb: Option<Vec<u8>>,
    pub stats: McapConvertStats,
}

/// Computes `max(0.25 s, 4 * median_dt)` from positive sample intervals.
pub fn compute_auto_threshold_ns(deltas_ns: &mut [u64]) -> u64 {
    if deltas_ns.is_empty() {
        return AUTO_GAP_MIN_NS;
    }
    deltas_ns.sort_unstable();
    let mid = deltas_ns.len() / 2;
    let median = if deltas_ns.len().is_multiple_of(2) {
        deltas_ns[mid - 1].midpoint(deltas_ns[mid])
    } else {
        deltas_ns[mid]
    };
    median.saturating_mul(4).max(AUTO_GAP_MIN_NS)
}

#[derive(Debug, Clone)]
struct RawJointSample {
    ts_ns: i64,
    /// `None` marks a stripped non-finite sample so gap detection never bridges across it.
    value: Option<f64>,
}

struct PreparedJointStream {
    joint_id: String,
    timestamps_ns: Vec<i64>,
    values: Vec<f64>,
    interior_gaps_abs: Vec<[i64; 2]>,
}

fn prepare_joint_stream(
    joint_id: String,
    raw: &[RawJointSample],
    gap_policy: GapPolicy,
) -> Option<PreparedJointStream> {
    let mut sorted = raw.to_vec();
    sorted.sort_by_key(|s| s.ts_ns);

    let mut dedup: Vec<RawJointSample> = Vec::with_capacity(sorted.len());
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
    let mut values = Vec::with_capacity(dedup.len());
    let mut forced_gap_after: Vec<bool> = Vec::new();
    let mut saw_corrupt = false;

    for s in dedup {
        if let Some(v) = s.value {
            if !timestamps_ns.is_empty() {
                forced_gap_after.push(saw_corrupt);
            }
            timestamps_ns.push(s.ts_ns);
            values.push(v);
            saw_corrupt = false;
        } else if !timestamps_ns.is_empty() {
            saw_corrupt = true;
        }
    }

    if timestamps_ns.is_empty() {
        return None;
    }

    let threshold_ns = match gap_policy {
        GapPolicy::Auto => {
            let mut deltas = Vec::new();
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

    let mut interior_gaps_abs = Vec::new();
    for i in 0..timestamps_ns.len().saturating_sub(1) {
        let dt = timestamps_ns[i + 1].abs_diff(timestamps_ns[i]);
        if forced_gap_after[i] || dt > threshold_ns {
            interior_gaps_abs.push([timestamps_ns[i], timestamps_ns[i + 1]]);
        }
    }

    Some(PreparedJointStream { joint_id, timestamps_ns, values, interior_gaps_abs })
}

/// Decimates a track strictly inside contiguous non-gap segments, always keeping segment endpoints.
fn decimate_preserving_gaps<T: Copy>(
    timestamps_ns: &[u64],
    values: &[T],
    interior_gaps: &[[u64; 2]],
    min_dt_ns: u64,
) -> (Vec<u64>, Vec<T>, Vec<[u64; 2]>) {
    if timestamps_ns.len() <= 2 || min_dt_ns == 0 {
        return (timestamps_ns.to_vec(), values.to_vec(), interior_gaps.to_vec());
    }
    let gap_set: BTreeSet<[u64; 2]> = interior_gaps.iter().copied().collect();

    // Split indices into contiguous non-gap segments `[seg_start..=seg_end]`.
    let mut out_ts = Vec::with_capacity(timestamps_ns.len());
    let mut out_vals = Vec::with_capacity(values.len());
    let mut out_gaps = Vec::with_capacity(interior_gaps.len());

    let mut seg_start = 0usize;
    while seg_start < timestamps_ns.len() {
        let mut seg_end = seg_start;
        while seg_end + 1 < timestamps_ns.len()
            && !gap_set.contains(&[timestamps_ns[seg_end], timestamps_ns[seg_end + 1]])
        {
            seg_end += 1;
        }

        // Always keep segment start.
        let mut last_kept = timestamps_ns[seg_start];
        out_ts.push(last_kept);
        out_vals.push(values[seg_start]);

        // Keep intermediate samples spaced by >= min_dt_ns.
        for i in (seg_start + 1)..seg_end {
            let t = timestamps_ns[i];
            if t.saturating_sub(last_kept) >= min_dt_ns {
                out_ts.push(t);
                out_vals.push(values[i]);
                last_kept = t;
            }
        }

        // Always keep segment end if distinct from start.
        if seg_end > seg_start {
            out_ts.push(timestamps_ns[seg_end]);
            out_vals.push(values[seg_end]);
        }

        // Preserve exact gap boundary to the next segment.
        if seg_end + 1 < timestamps_ns.len() {
            out_gaps.push([timestamps_ns[seg_end], timestamps_ns[seg_end + 1]]);
        }
        seg_start = seg_end + 1;
    }

    (out_ts, out_vals, out_gaps)
}

fn pick_timestamp(
    header_stamp_ns: Option<i64>,
    log_time_ns: u64,
    src: TimestampSource,
) -> Option<i64> {
    let log_i64 = i64::try_from(log_time_ns).ok();
    match src {
        TimestampSource::Header => header_stamp_ns,
        TimestampSource::Log => log_i64,
        TimestampSource::Auto => header_stamp_ns.or(log_i64),
    }
}

/// Converts a ROS 2 MCAP recording into `.tlrec` v1 bytes (and optionally embeds into a copy of `--robot`).
pub fn convert_ros2_mcap(
    mcap_path: &Path,
    opts: &McapConvertOptions,
    embed_into_robot: bool,
) -> Result<McapConvertResult, String> {
    if let Some(hz) = opts.max_hz {
        if !hz.is_finite() || hz <= 0.0 {
            return Err(format!("--max-hz must be a finite positive number, got {hz}"));
        }
    }
    if embed_into_robot && opts.robot_glb.is_none() {
        return Err("--embed-into requires --robot <robot.glb>".to_string());
    }

    let mut warnings: Vec<String> = Vec::new();

    // Load optional robot GLB up front so we can infer base_frame and robot_id.
    let (robot_glb_bytes, robot_model) = if let Some(ref robot_path) = opts.robot_glb {
        let bytes = read_bounded_file(robot_path, MAX_ROBOT_GLB_BYTES, "robot GLB")?;
        let model = RobotModel::from_bytes(&bytes).map_err(|e| {
            format!("failed to parse --robot GLB \"{}\": {e}", robot_path.display())
        })?;
        (Some(bytes), Some(model))
    } else {
        (None, None)
    };

    let want_tf = opts.fixed_frame.is_some();
    let base_frame_resolved: Option<String> = if want_tf {
        if let Some(ref bf) = opts.base_frame {
            let norm = normalize_frame_id(bf);
            if norm.is_empty() {
                return Err("--base-frame must be non-empty".to_string());
            }
            Some(norm.to_string())
        } else if let Some(ref model) = robot_model {
            let meta = model.metadata();
            let first_robot_id = meta.robots.first().map(|r| r.id.as_str());
            meta.links
                .iter()
                .find(|l| first_robot_id.is_none_or(|rid| l.robot_id == rid))
                .or_else(|| meta.links.first())
                .map(|l| l.semantic_id.clone())
                .ok_or_else(|| "cannot infer --base-frame: robot GLB has no links".to_string())
                .map(Some)?
        } else {
            return Err(
                "--fixed-frame requires --base-frame <link_name> (or --robot <robot.glb> to infer the root link)"
                    .to_string(),
            );
        }
    } else {
        None
    };

    let joint_topic_filter: BTreeSet<String> =
        opts.joint_topics.iter().map(|t| t.trim().to_string()).filter(|t| !t.is_empty()).collect();

    let mut raw_joints: BTreeMap<String, Vec<RawJointSample>> = BTreeMap::new();
    let mut joint_topics_seen: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    let mut total_raw_joint_samples = 0usize;
    let mut tf_tree = TfTree::default();
    let mut dropped_joint_non_finite = 0usize;
    let mut dropped_joint_f32_overflow = 0usize;
    let mut saw_sim_time = false;
    let mut saw_wall_time = false;

    let (_summary, stream_stats) = stream_mcap_messages(
        mcap_path,
        |ch, schema| {
            if ch.message_encoding != "cdr" {
                return false;
            }
            let sname = schema.map(|s| s.name.as_str()).unwrap_or("");
            if is_joint_state_schema(sname) {
                return joint_topic_filter.is_empty() || joint_topic_filter.contains(&ch.topic);
            }
            if want_tf && is_tf_message_schema(sname) {
                return matches!(ch.topic.as_str(), "/tf" | "tf" | "/tf_static" | "tf_static");
            }
            false
        },
        |ch, schema, msg| {
            let sname = schema.map(|s| s.name.as_str()).unwrap_or("");
            if is_joint_state_schema(sname) {
                let decoded = decode_joint_state_cdr(msg.data)?;
                if decoded.names.is_empty() || decoded.positions.is_empty() {
                    return Ok(());
                }
                let Some(ts) =
                    pick_timestamp(decoded.stamp_ns, msg.log_time, opts.timestamp_source)
                else {
                    return Ok(());
                };
                if (0..SIM_TIME_THRESHOLD_NS).contains(&ts) {
                    saw_sim_time = true;
                } else if ts >= WALL_TIME_THRESHOLD_NS {
                    saw_wall_time = true;
                }
                let n = decoded.names.len().min(decoded.positions.len());
                for i in 0..n {
                    let jname = decoded.names[i].trim();
                    if jname.is_empty() {
                        continue;
                    }
                    let val = decoded.positions[i];
                    let sample = if !val.is_finite() {
                        dropped_joint_non_finite += 1;
                        None
                    } else if opts.value_type == ValueType::F32 && !(val as f32).is_finite() {
                        dropped_joint_f32_overflow += 1;
                        None
                    } else {
                        Some(val)
                    };
                    if !raw_joints.contains_key(jname) && raw_joints.len() >= MAX_RAW_JOINT_NAMES {
                        return Err(format!(
                            "MCAP exceeds maximum unique joint track count ({MAX_RAW_JOINT_NAMES})"
                        ));
                    }
                    if total_raw_joint_samples >= MAX_TOTAL_RAW_JOINT_SAMPLES {
                        return Err(format!(
                            "MCAP exceeds maximum raw JointState sample count ({MAX_TOTAL_RAW_JOINT_SAMPLES})"
                        ));
                    }
                    total_raw_joint_samples += 1;
                    joint_topics_seen
                        .entry(jname.to_string())
                        .or_default()
                        .insert(ch.topic.clone());
                    raw_joints
                        .entry(jname.to_string())
                        .or_default()
                        .push(RawJointSample { ts_ns: ts, value: sample });
                }
            } else if want_tf && is_tf_message_schema(sname) {
                let is_static = matches!(ch.topic.as_str(), "/tf_static" | "tf_static");
                let transforms = decode_tf_message_cdr(msg.data)?;
                for tf in transforms {
                    if is_static {
                        tf_tree.add_static_transform(
                            &tf.parent_frame,
                            &tf.child_frame,
                            tf.translation,
                            tf.rotation_xyzw,
                        )?;
                    } else {
                        let Some(ts) =
                            pick_timestamp(tf.stamp_ns, msg.log_time, opts.timestamp_source)
                        else {
                            continue;
                        };
                        if (0..SIM_TIME_THRESHOLD_NS).contains(&ts) {
                            saw_sim_time = true;
                        } else if ts >= WALL_TIME_THRESHOLD_NS {
                            saw_wall_time = true;
                        }
                        tf_tree.add_dynamic_transform(
                            ts,
                            &tf.parent_frame,
                            &tf.child_frame,
                            tf.translation,
                            tf.rotation_xyzw,
                        )?;
                    }
                }
            }
            Ok(())
        },
    )?;

    if saw_sim_time && saw_wall_time {
        warnings.push(
            "mixed sim_time and wall-clock timestamps detected across topics; consider --timestamp-source log"
                .to_string(),
        );
    }
    if dropped_joint_non_finite > 0 {
        warnings.push(format!(
            "stripped {dropped_joint_non_finite} non-finite JointState sample(s) and marked explicit gaps"
        ));
    }
    if dropped_joint_f32_overflow > 0 {
        warnings.push(format!(
            "stripped {dropped_joint_f32_overflow} JointState sample(s) overflowing f32 and marked explicit gaps (pass --f64 to preserve full f64 range)"
        ));
    }
    let multi_topic_joints: Vec<String> = joint_topics_seen
        .iter()
        .filter(|(_, topics)| topics.len() > 1)
        .map(|(j, topics)| {
            let list: Vec<&str> = topics.iter().map(String::as_str).collect();
            format!("{j} ({})", list.join(", "))
        })
        .collect();
    if !multi_topic_joints.is_empty() {
        warnings.push(format!(
            "joint(s) published on multiple JointState topics were merged: {}; pass --joint-topic <topic> to select one",
            multi_topic_joints.join("; ")
        ));
    }

    // Prepare joint streams & optional TF base track.
    let mut prepared_joints: Vec<PreparedJointStream> = Vec::new();
    for (jid, samples) in raw_joints {
        if let Some(stream) = prepare_joint_stream(jid, &samples, opts.gap_policy) {
            prepared_joints.push(stream);
        }
    }

    let resolved_base = if let (Some(ref fixed), Some(ref base)) =
        (&opts.fixed_frame, &base_frame_resolved)
    {
        let mut r = tf_tree.resolve_base_track(fixed, base, opts.gap_policy, opts.zero_origin)?;
        warnings.append(&mut r.warnings);
        if r.timestamps_ns.is_empty() {
            None
        } else {
            Some(r)
        }
    } else {
        None
    };

    if prepared_joints.is_empty() && resolved_base.is_none() {
        return Err(
            "no JointState or /tf pose samples found in MCAP (run `three-live-robotics inspect <file.mcap>` to inspect available topics)"
                .to_string(),
        );
    }

    // Compute global `[t_min, t_max]` across all dynamic tracks.
    let mut t_min = i64::MAX;
    let mut t_max = i64::MIN;
    let has_dynamic_base = resolved_base.as_ref().is_some_and(|b| !b.is_static_only);

    for j in &prepared_joints {
        t_min = t_min.min(*j.timestamps_ns.first().expect("non-empty"));
        t_max = t_max.max(*j.timestamps_ns.last().expect("non-empty"));
    }
    if has_dynamic_base {
        if let Some(ref b) = resolved_base {
            t_min = t_min.min(*b.timestamps_ns.first().expect("non-empty"));
            t_max = t_max.max(*b.timestamps_ns.last().expect("non-empty"));
        }
    } else if t_min == i64::MAX {
        // Static-only TF recording.
        t_min = 0;
        t_max = 0;
    }

    let span_i128 = (t_max as i128) - (t_min as i128);
    if span_i128 < 0 || span_i128 > MAX_SAFE_TIME_NS as i128 {
        return Err(format!(
            "recording duration ({span_i128} ns) exceeds maximum supported span ({MAX_SAFE_TIME_NS} ns; check for mixed sim_time vs wall clock and try --timestamp-source log)"
        ));
    }
    let duration_ns = span_i128 as u64;
    let min_dt_ns = opts.max_hz.map(|hz| (1e9 / hz).round().max(1.0) as u64).unwrap_or(0);

    // Deduplicate shared time tables by exact `(timestamps_ns, interior_gaps)`.
    let mut time_tables: Vec<TimeTableInput> = Vec::new();
    let mut table_dedup: HashMap<(Vec<u64>, Vec<[u64; 2]>), usize> = HashMap::new();
    let mut intern_table = |ts: Vec<u64>, gaps: Vec<[u64; 2]>| -> usize {
        let key = (ts, gaps);
        if let Some(&idx) = table_dedup.get(&key) {
            idx
        } else {
            let idx = time_tables.len();
            time_tables.push(TimeTableInput {
                timestamps_ns: key.0.clone(),
                interior_gaps: key.1.clone(),
            });
            table_dedup.insert(key, idx);
            idx
        }
    };

    let mut joint_tracks: Vec<JointTrackInput> = Vec::with_capacity(prepared_joints.len());
    for j in prepared_joints {
        let rel_ts: Vec<u64> = j.timestamps_ns.iter().map(|&t| t.abs_diff(t_min)).collect();
        let rel_gaps: Vec<[u64; 2]> = j
            .interior_gaps_abs
            .iter()
            .map(|&[a, b]| [a.abs_diff(t_min), b.abs_diff(t_min)])
            .collect();
        let (final_ts, final_vals, final_gaps) =
            decimate_preserving_gaps(&rel_ts, &j.values, &rel_gaps, min_dt_ns);
        let tt_idx = intern_table(final_ts, final_gaps);
        joint_tracks.push(JointTrackInput {
            joint_id: j.joint_id,
            time_table: tt_idx,
            interpolation: TrackInterpolation::Linear,
            value_type: opts.value_type,
            values: final_vals,
        });
    }

    let mut base_pose_tracks: Vec<BasePoseTrackInput> = Vec::new();
    let mut fixed_frame_meta = None;
    let mut origin_offset_meta = None;
    if let Some(b) = resolved_base {
        fixed_frame_meta = Some(b.fixed_frame.clone());
        origin_offset_meta = b.origin_offset_ros;
        let robot_id = robot_model
            .as_ref()
            .and_then(|m| {
                let meta = m.metadata();
                meta.links
                    .iter()
                    .find(|l| normalize_frame_id(&l.semantic_id) == b.base_frame)
                    .map(|l| l.robot_id.clone())
                    .or_else(|| meta.robots.first().map(|r| r.id.clone()))
            })
            .unwrap_or_else(|| "*".to_string());
        let (rel_ts, raw_poses, rel_gaps) = if b.is_static_only {
            // Span the full recording duration so a static `/tf_static` base stays Valid (no fake trailing gap).
            if duration_ns > 0 {
                (vec![0, duration_ns], vec![b.poses[0], b.poses[0]], Vec::new())
            } else {
                (vec![0], vec![b.poses[0]], Vec::new())
            }
        } else {
            let ts: Vec<u64> = b.timestamps_ns.iter().map(|&t| t.abs_diff(t_min)).collect();
            let gaps: Vec<[u64; 2]> = b
                .interior_gaps_abs
                .iter()
                .map(|&[a, b_t]| [a.abs_diff(t_min), b_t.abs_diff(t_min)])
                .collect();
            (ts, b.poses, gaps)
        };
        let (final_ts, final_poses, final_gaps) =
            decimate_preserving_gaps(&rel_ts, &raw_poses, &rel_gaps, min_dt_ns);
        let tt_idx = intern_table(final_ts, final_gaps);
        base_pose_tracks.push(BasePoseTrackInput {
            robot_id,
            time_table: tt_idx,
            interpolation: TrackInterpolation::Linear,
            poses: final_poses,
        });
    }

    let input = RecordingBuildInput {
        source_format: "ros2-mcap".to_string(),
        start_time_ns: if t_min != 0 || duration_ns > 0 { Some(t_min.to_string()) } else { None },
        duration_ns,
        metadata: RecordingExtraMetadata {
            task_id: opts.task_id.clone(),
            task_instruction: opts.task_instruction.clone(),
            fixed_frame: fixed_frame_meta,
            origin_offset_ros: origin_offset_meta,
        },
        time_tables,
        joint_tracks,
        base_pose_tracks,
    };

    let tlrec = encode_tlrec(&input).map_err(|e| format!("failed to encode .tlrec: {e}"))?;
    let parsed_rec = RobotRecording::from_bytes(&tlrec)
        .map_err(|e| format!("internal self-validation failed on emitted .tlrec: {e}"))?;

    let mut matched_joint_count = None;
    let mut unmatched_joint_ids = Vec::new();
    let mut ignored_mimic_joint_ids = Vec::new();
    let mut timeline_gap_count = parsed_rec.timeline_gaps.len();

    if let Some(ref model) = robot_model {
        let bound = BoundRecording::bind(parsed_rec.clone(), model, 0)
            .map_err(|e| format!("failed to bind recording to --robot GLB: {e}"))?;
        let bmeta = bound.metadata();
        matched_joint_count = Some(bmeta.bound_joint_indices.len());
        unmatched_joint_ids = bmeta.unmatched_joint_ids.clone();
        ignored_mimic_joint_ids = bmeta.ignored_mimic_joint_ids.clone();
        timeline_gap_count = bmeta.timeline_gaps.len();
        if !unmatched_joint_ids.is_empty() {
            warnings.push(format!(
                "{} recording joint track(s) did not match --robot GLB: {}",
                unmatched_joint_ids.len(),
                unmatched_joint_ids.join(", ")
            ));
        }
    }

    let embedded_glb = if embed_into_robot {
        let glb_in = robot_glb_bytes.as_ref().expect("checked robot_glb present");
        let out_glb = embed_tlrec_into_glb(glb_in, &tlrec)
            .map_err(|e| format!("failed to embed .tlrec into GLB: {e}"))?;
        // Self-validate embedded GLB round-trip!
        let out_model = RobotModel::from_bytes(&out_glb)
            .map_err(|e| format!("embedded GLB self-validation failed: {e}"))?;
        let slice = extract_embedded_recording_from_glb(&out_glb)
            .map_err(|e| format!("embedded GLB recording extraction failed: {e}"))?
            .ok_or_else(|| "embedded GLB missing recording pointer after embed".to_string())?;
        let rec_rt = RobotRecording::from_bytes(slice)
            .map_err(|e| format!("embedded .tlrec round-trip failed: {e}"))?;
        BoundRecording::bind(rec_rt, &out_model, 0)
            .map_err(|e| format!("embedded .tlrec bind round-trip failed: {e}"))?;
        Some(out_glb)
    } else {
        None
    };

    let stats = McapConvertStats {
        duration_ns,
        time_table_count: parsed_rec.time_tables.len(),
        joint_track_count: parsed_rec.joint_tracks.len(),
        base_pose_track_count: parsed_rec.base_pose_tracks.len(),
        timeline_gap_count,
        tlrec_bytes: tlrec.len(),
        chunks_read: stream_stats.chunks_read,
        chunks_skipped: stream_stats.chunks_skipped,
        matched_joint_count,
        unmatched_joint_ids,
        ignored_mimic_joint_ids,
        warnings,
    };

    Ok(McapConvertResult { tlrec, embedded_glb, stats })
}
