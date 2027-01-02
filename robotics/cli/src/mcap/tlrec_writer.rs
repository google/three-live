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
//! `.tlrec` v1 binary emission, and `--embed-into` GLB embedding for both ROS 2 CDR
//! and Gemini Robotics SDK (`safari_sdk`) Protobuf MCAP recordings (single-file or sharded).

use crate::mcap::cdr::{
    decode_joint_state_cdr, decode_tf_message_cdr, is_joint_state_schema, is_tf_message_schema,
};
use crate::mcap::proto::{
    decode_safari_joints, decode_safari_joints_trajectory, decode_safari_robot_base,
    decode_safari_session, decode_safari_transforms, decode_tf_example, is_safari_joints_schema,
    is_safari_joints_trajectory_schema, is_safari_robot_base_schema, is_safari_session_schema,
    is_safari_transform_schema, is_tf_example_schema,
};
use crate::mcap::reader::stream_mcap_messages_with_budget;
use crate::mcap::safari::{
    extract_proprio_vector, resolve_mcap_input_shards, validate_unique_joint_map, JointMapEntry,
};
use crate::mcap::tf_tree::{normalize_frame_id, TfTree};
use crate::urdf::package_resolver::read_bounded_file;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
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
    /// Optional robot GLB used to validate joint bindings, infer `--base-frame`, auto-bind
    /// positional `safari_sdk` vectors, and support `--embed-into`.
    pub robot_glb: Option<PathBuf>,
    /// Optional topic allowlist for joint/timestep telemetry (empty = auto-discover).
    pub joint_topics: Vec<String>,
    /// Fixed world frame for `/tf` or `safari_sdk.protos.Transform` base pose extraction.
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
    /// Optional task ID metadata (overrides `/session` `task_id` if provided).
    pub task_id: Option<String>,
    /// Optional task instruction metadata (overrides `/session` or `/timestep` instruction if provided).
    pub task_instruction: Option<String>,
    /// Optional episode prefix/UUID selector when converting a sharded `safari_sdk` episode directory.
    pub episode: Option<String>,
    /// Optional `tensorflow.Example` feature key (e.g. `joints_pos` or `observation/joints_pos`).
    pub proprio_key: Option<String>,
    /// Optional explicit positional joint mappings (`--joint-map` / `--joint-map-file`).
    pub joint_map: Vec<JointMapEntry>,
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
            episode: None,
            proprio_key: None,
            joint_map: Vec::new(),
        }
    }
}

#[derive(Debug, Clone)]
pub struct McapConvertStats {
    pub source_format: String,
    pub shards_read: usize,
    pub duration_ns: u64,
    pub time_table_count: usize,
    pub joint_track_count: usize,
    pub base_pose_track_count: usize,
    pub timeline_gap_count: usize,
    pub tlrec_bytes: usize,
    pub chunks_read: usize,
    pub chunks_skipped: usize,
    pub skipped_bytes_features: usize,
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
    interpolation: TrackInterpolation,
    timestamps_ns: Vec<i64>,
    values: Vec<f64>,
    interior_gaps_abs: Vec<[i64; 2]>,
}

fn prepare_joint_stream(
    joint_id: String,
    interpolation: TrackInterpolation,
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

    Some(PreparedJointStream { joint_id, interpolation, timestamps_ns, values, interior_gaps_abs })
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

        let mut last_kept = timestamps_ns[seg_start];
        out_ts.push(last_kept);
        out_vals.push(values[seg_start]);

        for i in (seg_start + 1)..seg_end {
            let t = timestamps_ns[i];
            if t.saturating_sub(last_kept) >= min_dt_ns {
                out_ts.push(t);
                out_vals.push(values[i]);
                last_kept = t;
            }
        }

        if seg_end > seg_start {
            out_ts.push(timestamps_ns[seg_end]);
            out_vals.push(values[seg_end]);
        }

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

/// Backward-compatible alias for [`convert_mcap`].
pub fn convert_ros2_mcap(
    mcap_path: &Path,
    opts: &McapConvertOptions,
    embed_into_robot: bool,
) -> Result<McapConvertResult, String> {
    convert_mcap(mcap_path, opts, embed_into_robot)
}

/// Converts a single `.mcap` file OR sharded `safari_sdk` episode directory (ROS 2 CDR and/or
/// Gemini Robotics SDK Protobuf) into `.tlrec` v1 bytes (and optionally embeds into `--robot`).
pub fn convert_mcap(
    input_path: &Path,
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
    validate_unique_joint_map(&opts.joint_map)?;

    let shard_paths = resolve_mcap_input_shards(input_path, opts.episode.as_deref())?;
    let mut warnings: Vec<String> = Vec::new();

    // Load optional robot GLB up front so we can infer base_frame, robot_id, and positional bindings.
    let (robot_glb_bytes, robot_model) = if let Some(ref robot_path) = opts.robot_glb {
        let bytes = read_bounded_file(robot_path, MAX_ROBOT_GLB_BYTES, "robot GLB")?;
        let model = RobotModel::from_bytes(&bytes).map_err(|e| {
            format!("failed to parse --robot GLB \"{}\": {e}", robot_path.display())
        })?;
        (Some(bytes), Some(model))
    } else {
        (None, None)
    };

    let qualify_robot_joints = robot_model.as_ref().is_some_and(|m| {
        let meta = m.metadata();
        if meta.robots.len() > 1 {
            return true;
        }
        let mut seen = HashSet::new();
        meta.joints.iter().any(|j| !seen.insert(j.id.as_str()))
    });
    let fmt_joint_id = |j: &three_live_robotics::RobotJointMeta| -> String {
        if qualify_robot_joints {
            format!("{}/{}", j.robot_id, j.id)
        } else {
            j.id.clone()
        }
    };
    let independent_robot_joints: Vec<String> = robot_model
        .as_ref()
        .map(|m| {
            m.metadata().joints.iter().filter(|j| j.mimic.is_none()).map(fmt_joint_id).collect()
        })
        .unwrap_or_default();
    let all_robot_joints: Vec<String> = robot_model
        .as_ref()
        .map(|m| m.metadata().joints.iter().map(fmt_joint_id).collect())
        .unwrap_or_default();

    let want_tf = opts.fixed_frame.is_some();
    let explicit_base_frame: Option<String> = if let Some(ref bf) = opts.base_frame {
        let norm = normalize_frame_id(bf);
        if norm.is_empty() {
            return Err("--base-frame must be non-empty".to_string());
        }
        Some(norm.to_string())
    } else {
        None
    };
    let base_frame_resolved: Option<String> = if explicit_base_frame.is_some() {
        explicit_base_frame.clone()
    } else if let Some(ref model) = robot_model {
        let meta = model.metadata();
        let first_robot_id = meta.robots.first().map(|r| r.id.as_str());
        let inferred = meta
            .links
            .iter()
            .find(|l| first_robot_id.is_none_or(|rid| l.robot_id == rid))
            .or_else(|| meta.links.first())
            .map(|l| l.semantic_id.clone());
        if want_tf && inferred.is_none() {
            return Err("cannot infer --base-frame: robot GLB has no links".to_string());
        }
        inferred
    } else if want_tf {
        return Err(
            "--fixed-frame requires --base-frame <link_name> (or --robot <robot.glb> to infer the root link)"
                .to_string(),
        );
    } else {
        None
    };

    let joint_topic_filter: BTreeSet<String> =
        opts.joint_topics.iter().map(|t| t.trim().to_string()).filter(|t| !t.is_empty()).collect();

    // Shared cumulative decompression budget across all shards & passes (2 GiB total cap).
    let mut total_decompressed = 0u64;

    // Pass 1 (indexed-only O(1) summary check): read `/session` ONLY on indexed shards that declare `/session`.
    // Pure ROS 2 MCAPs and unindexed MCAPs skip Pass 1 with 0 chunks read (preventing double-decompression).
    let mut session_task_id: Option<String> = None;
    let mut session_task_instruction: Option<String> = None;
    let mut session_proprio_keys: Vec<String> = Vec::new();
    let mut session_proprio_seen: HashSet<String> = HashSet::new();
    let mut saw_safari_msgs = false;
    let mut saw_ros2_msgs = false;
    let mut total_chunks_read = 0usize;
    let mut total_chunks_skipped = 0usize;
    let mut shard_has_indexed_session: Vec<bool> = Vec::with_capacity(shard_paths.len());

    for shard in &shard_paths {
        let mut saw_in_shard = false;
        let (_sum, p1_stats) = stream_mcap_messages_with_budget(
            shard,
            &mut total_decompressed,
            true,
            |ch, schema| {
                ch.message_encoding == "protobuf"
                    && (schema.is_some_and(|s| is_safari_session_schema(&s.name))
                        || ch.topic == "/session")
            },
            |_ch, _schema, msg| {
                saw_in_shard = true;
                apply_safari_session_msg(
                    msg.data,
                    &mut saw_safari_msgs,
                    &mut session_task_id,
                    &mut session_task_instruction,
                    &mut session_proprio_keys,
                    &mut session_proprio_seen,
                    &mut warnings,
                );
                Ok(())
            },
        )?;
        total_chunks_read += p1_stats.chunks_read;
        shard_has_indexed_session.push(saw_in_shard);
    }

    // Build O(1) feature-key filter for `tensorflow.Example` on observation topics.
    // Note: `/action` topics use `explicit_wanted_keys` only so `/session` observation keys never hide `"action"`.
    let explicit_wanted_keys: Option<HashSet<String>> = opts.proprio_key.as_ref().map(|pk| {
        let t = pk.trim();
        let mut set = HashSet::new();
        set.insert(t.to_string());
        if !t.contains('/') {
            set.insert(format!("observation/{t}"));
            set.insert(format!("action/{t}"));
        }
        set
    });
    let build_obs_wanted_keys = |session_keys: &[String]| -> Option<HashSet<String>> {
        if let Some(ref ek) = explicit_wanted_keys {
            return Some(ek.clone());
        }
        if !session_keys.is_empty() {
            let mut set = HashSet::new();
            for sk in session_keys {
                set.insert(sk.clone());
                if !sk.contains('/') {
                    set.insert(format!("observation/{sk}"));
                    set.insert(format!("action/{sk}"));
                }
            }
            Some(set)
        } else {
            None
        }
    };
    let mut obs_wanted_keys = build_obs_wanted_keys(&session_proprio_keys);

    let mut raw_joints: BTreeMap<String, Vec<RawJointSample>> = BTreeMap::new();
    let mut joint_interp: BTreeMap<String, TrackInterpolation> = BTreeMap::new();
    let mut joint_topics_seen: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    let mut total_raw_joint_samples = 0usize;
    let mut tf_tree = TfTree::default();
    let mut safari_base_source_frame: Option<String> = None;
    let mut safari_base_frame_name: Option<String> = None;
    let mut dropped_joint_non_finite = 0usize;
    let mut dropped_joint_f32_overflow = 0usize;
    let mut saw_sim_time = false;
    let mut saw_wall_time = false;
    let mut total_skipped_bytes_features = 0usize;
    let mut warned_positional_fallback = false;
    let mut warned_oob_joint_map: BTreeSet<String> = BTreeSet::new();
    let mut example_task_instruction: Option<String> = None;

    let mut push_joint_raw = |jname: &str,
                              topic: &str,
                              ts: i64,
                              val_opt: Option<f64>,
                              interp: TrackInterpolation|
     -> Result<(), String> {
        let jname = jname.trim();
        if jname.is_empty() {
            return Ok(());
        }
        let sample = match val_opt {
            None => None,
            Some(val) if !val.is_finite() => {
                dropped_joint_non_finite += 1;
                None
            }
            Some(val) if opts.value_type == ValueType::F32 && !(val as f32).is_finite() => {
                dropped_joint_f32_overflow += 1;
                None
            }
            Some(val) => Some(val),
        };
        if !raw_joints.contains_key(jname) && raw_joints.len() >= MAX_RAW_JOINT_NAMES {
            return Err(format!(
                "MCAP exceeds maximum unique joint track count ({MAX_RAW_JOINT_NAMES})"
            ));
        }
        if total_raw_joint_samples >= MAX_TOTAL_RAW_JOINT_SAMPLES {
            return Err(format!(
                "MCAP exceeds maximum raw joint sample count ({MAX_TOTAL_RAW_JOINT_SAMPLES})"
            ));
        }
        total_raw_joint_samples += 1;
        joint_topics_seen.entry(jname.to_string()).or_default().insert(topic.to_string());
        joint_interp.entry(jname.to_string()).or_insert(interp);
        raw_joints
            .entry(jname.to_string())
            .or_default()
            .push(RawJointSample { ts_ns: ts, value: sample });
        Ok(())
    };

    // Pass 2: stream selected telemetry topics across all ordered shards (skipping camera chunks via ChunkIndex!).
    let want_action_examples = !joint_topic_filter.is_empty()
        || opts.proprio_key.as_deref().is_some_and(|k| k.trim().starts_with("action"));

    for (shard_idx, shard) in shard_paths.iter().enumerate() {
        let allow_inline_session = !shard_has_indexed_session[shard_idx];
        let (_summary, stream_stats) = stream_mcap_messages_with_budget(
            shard,
            &mut total_decompressed,
            false,
            |ch, schema| {
                let sname = schema.map(|s| s.name.as_str()).unwrap_or("");
                if ch.message_encoding == "cdr" {
                    if is_joint_state_schema(sname) {
                        return joint_topic_filter.is_empty()
                            || joint_topic_filter.contains(&ch.topic);
                    }
                    if want_tf && is_tf_message_schema(sname) {
                        return matches!(
                            ch.topic.as_str(),
                            "/tf" | "tf" | "/tf_static" | "tf_static"
                        );
                    }
                    return false;
                }
                if ch.message_encoding == "protobuf" {
                    if allow_inline_session
                        && (is_safari_session_schema(sname) || ch.topic == "/session")
                    {
                        return true;
                    }
                    if is_tf_example_schema(sname) {
                        if !joint_topic_filter.is_empty() {
                            return joint_topic_filter.contains(&ch.topic);
                        }
                        if ch.topic == "/action" || ch.topic.ends_with("/action") {
                            return want_action_examples;
                        }
                        return ch.topic == "/timestep" || ch.topic.ends_with("/timestep");
                    }
                    if is_safari_joints_schema(sname) || is_safari_joints_trajectory_schema(sname) {
                        return joint_topic_filter.is_empty()
                            || joint_topic_filter.contains(&ch.topic);
                    }
                    if is_safari_robot_base_schema(sname) {
                        return true;
                    }
                    if want_tf && is_safari_transform_schema(sname) {
                        return true;
                    }
                }
                false
            },
            |ch, schema, msg| {
                let sname = schema.map(|s| s.name.as_str()).unwrap_or("");

                // --- ROS 2 CDR ---
                if ch.message_encoding == "cdr" {
                    if is_joint_state_schema(sname) {
                        saw_ros2_msgs = true;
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
                            push_joint_raw(
                                &decoded.names[i],
                                &ch.topic,
                                ts,
                                Some(decoded.positions[i]),
                                TrackInterpolation::Linear,
                            )?;
                        }
                    } else if want_tf && is_tf_message_schema(sname) {
                        saw_ros2_msgs = true;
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
                                let Some(ts) = pick_timestamp(
                                    tf.stamp_ns,
                                    msg.log_time,
                                    opts.timestamp_source,
                                ) else {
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
                    return Ok(());
                }

                // --- Gemini Robotics SDK (`safari_sdk`) Protobuf ---
                if ch.message_encoding == "protobuf" {
                    if is_safari_session_schema(sname) || ch.topic == "/session" {
                        apply_safari_session_msg(
                            msg.data,
                            &mut saw_safari_msgs,
                            &mut session_task_id,
                            &mut session_task_instruction,
                            &mut session_proprio_keys,
                            &mut session_proprio_seen,
                            &mut warnings,
                        );
                        obs_wanted_keys = build_obs_wanted_keys(&session_proprio_keys);
                        return Ok(());
                    }

                    // In `safari_sdk` EpisodicLogger, `publish_time` carries the real robot step
                    // timestamp while `log_time` is flush time; honor `--timestamp-source`.
                    let pub_i64 = Some(msg.publish_time)
                        .filter(|&t| t > 0)
                        .and_then(|t| i64::try_from(t).ok());
                    let Some(ts) = pick_timestamp(pub_i64, msg.log_time, opts.timestamp_source)
                    else {
                        return Ok(());
                    };
                    if (0..SIM_TIME_THRESHOLD_NS).contains(&ts) {
                        saw_sim_time = true;
                    } else if ts >= WALL_TIME_THRESHOLD_NS {
                        saw_wall_time = true;
                    }

                    let is_action = ch.topic == "/action" || ch.topic.ends_with("/action");
                    let interp = if is_action {
                        TrackInterpolation::Step
                    } else {
                        TrackInterpolation::Linear
                    };

                    if is_tf_example_schema(sname) {
                        let filter = if is_action {
                            explicit_wanted_keys.as_ref()
                        } else {
                            obs_wanted_keys.as_ref()
                        };
                        let ex = decode_tf_example(msg.data, filter)?;
                        saw_safari_msgs = true;
                        total_skipped_bytes_features += ex.skipped_bytes_features;
                        if example_task_instruction.is_none() {
                            example_task_instruction = ex.task_instruction;
                        }
                        let sess_keys: &[String] =
                            if is_action { &[] } else { &session_proprio_keys };
                        if let Some(vec) = extract_proprio_vector(
                            &ex.numeric_features,
                            opts.proprio_key.as_deref(),
                            sess_keys,
                        ) {
                            emit_positional_vector(
                                &vec,
                                &[],
                                &opts.joint_map,
                                robot_model.is_some(),
                                &independent_robot_joints,
                                &all_robot_joints,
                                &ch.topic,
                                ts,
                                interp,
                                &mut warned_positional_fallback,
                                &mut warned_oob_joint_map,
                                &mut warnings,
                                &mut push_joint_raw,
                            )?;
                        }
                    } else if is_safari_joints_schema(sname) {
                        let j = decode_safari_joints(msg.data)?;
                        saw_safari_msgs = true;
                        if !j.positions.is_empty() {
                            emit_positional_vector(
                                &j.positions,
                                &j.names,
                                &opts.joint_map,
                                robot_model.is_some(),
                                &independent_robot_joints,
                                &all_robot_joints,
                                &ch.topic,
                                ts,
                                interp,
                                &mut warned_positional_fallback,
                                &mut warned_oob_joint_map,
                                &mut warnings,
                                &mut push_joint_raw,
                            )?;
                        }
                    } else if is_safari_joints_trajectory_schema(sname) {
                        let traj = decode_safari_joints_trajectory(msg.data)?;
                        saw_safari_msgs = true;
                        let mut cur_t = traj.start_time_nsec.filter(|&v| v > 0).unwrap_or(ts);
                        let dt_len = traj.time_from_previous_nsec.len();
                        let pt_len = traj.points.len();
                        let dt_mode_same = dt_len == pt_len;
                        let dt_mode_edges = pt_len > 0 && dt_len == pt_len - 1;
                        if dt_len > 0 && !dt_mode_same && !dt_mode_edges {
                            return Err(format!(
                                "JointsTrajectory on \"{}\" has {} time_from_previous_nsec entries for {} points",
                                ch.topic, dt_len, pt_len
                            ));
                        }
                        for (pi, pt) in traj.points.iter().enumerate() {
                            if pi > 0 {
                                let dt_opt = if dt_mode_same {
                                    traj.time_from_previous_nsec.get(pi)
                                } else if dt_mode_edges {
                                    traj.time_from_previous_nsec.get(pi - 1)
                                } else {
                                    None
                                };
                                if let Some(&dt) = dt_opt {
                                    if dt < 0 {
                                        return Err(format!(
                                            "JointsTrajectory on \"{}\" has negative time_from_previous_nsec ({dt})",
                                            ch.topic
                                        ));
                                    }
                                    cur_t = cur_t.checked_add(dt).ok_or_else(|| {
                                        format!(
                                            "JointsTrajectory timestamp overflow on \"{}\"",
                                            ch.topic
                                        )
                                    })?;
                                }
                            }
                            let names =
                                if pt.names.is_empty() { &traj.joint_names } else { &pt.names };
                            if !pt.positions.is_empty() {
                                emit_positional_vector(
                                    &pt.positions,
                                    names,
                                    &opts.joint_map,
                                    robot_model.is_some(),
                                    &independent_robot_joints,
                                    &all_robot_joints,
                                    &ch.topic,
                                    cur_t,
                                    interp,
                                    &mut warned_positional_fallback,
                                    &mut warned_oob_joint_map,
                                    &mut warnings,
                                    &mut push_joint_raw,
                                )?;
                            }
                        }
                    } else if is_safari_robot_base_schema(sname) {
                        if let Some(rb) = decode_safari_robot_base(msg.data)? {
                            saw_safari_msgs = true;
                            let norm_src = normalize_frame_id(&rb.source_frame_id);
                            let parent = if norm_src.is_empty() { "world" } else { norm_src };
                            let norm_fn = normalize_frame_id(&rb.frame_name);
                            let child = if norm_fn.is_empty() {
                                base_frame_resolved.as_deref().unwrap_or("base")
                            } else {
                                norm_fn
                            };
                            if safari_base_source_frame.is_none() {
                                safari_base_source_frame = Some(parent.to_string());
                                safari_base_frame_name = Some(child.to_string());
                            }
                            tf_tree.add_dynamic_transform(
                                ts,
                                parent,
                                child,
                                rb.translation,
                                rb.rotation_xyzw,
                            )?;
                        }
                    } else if want_tf && is_safari_transform_schema(sname) {
                        for tf in decode_safari_transforms(sname, msg.data)? {
                            saw_safari_msgs = true;
                            // `transform.proto`: point_dst = dst_transform_src * point_src
                            // => parent = destination_frame_id, child = source_frame_id!
                            tf_tree.add_dynamic_transform(
                                ts,
                                &tf.destination_frame_id,
                                &tf.source_frame_id,
                                tf.translation,
                                tf.rotation_xyzw,
                            )?;
                        }
                    }
                }
                Ok(())
            },
        )?;
        total_chunks_read += stream_stats.chunks_read;
        total_chunks_skipped += stream_stats.chunks_skipped;
    }

    if saw_ros2_msgs && saw_safari_msgs {
        warnings.push(
            "mixed ROS 2 CDR and Gemini Robotics SDK Protobuf messages detected in the same conversion"
                .to_string(),
        );
    }
    if saw_sim_time && saw_wall_time {
        warnings.push(
            "mixed sim_time and wall-clock timestamps detected across topics; consider --timestamp-source log"
                .to_string(),
        );
    }
    if dropped_joint_non_finite > 0 {
        warnings.push(format!(
            "stripped {dropped_joint_non_finite} non-finite joint sample(s) and marked explicit gaps"
        ));
    }
    if dropped_joint_f32_overflow > 0 {
        warnings.push(format!(
            "stripped {dropped_joint_f32_overflow} joint sample(s) overflowing f32 and marked explicit gaps (pass --f64 to preserve full f64 range)"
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
            "joint(s) published on multiple topics were merged: {}; pass --joint-topic <topic> to select one",
            multi_topic_joints.join("; ")
        ));
    }

    let mut prepared_joints: Vec<PreparedJointStream> = Vec::new();
    for (jid, samples) in raw_joints {
        let interp = joint_interp.get(&jid).copied().unwrap_or(TrackInterpolation::Linear);
        if let Some(stream) = prepare_joint_stream(jid, interp, &samples, opts.gap_policy) {
            prepared_joints.push(stream);
        }
    }

    // Resolve base pose track from explicit `--fixed-frame` OR auto-discovered `safari_sdk.protos.logging.RobotBase`.
    let effective_fixed_base = if let Some(ref fixed) = opts.fixed_frame {
        let base = if let Some(ref exp_bf) = explicit_base_frame {
            Some(exp_bf.clone())
        } else if let Some(ref inferred) = base_frame_resolved {
            if tf_tree.has_frame(inferred) || safari_base_frame_name.is_none() {
                Some(inferred.clone())
            } else {
                safari_base_frame_name.clone()
            }
        } else {
            safari_base_frame_name.clone()
        };
        base.map(|b| (fixed.clone(), b))
    } else if let Some(ref fixed) = safari_base_source_frame {
        let base = explicit_base_frame.clone().or_else(|| safari_base_frame_name.clone());
        base.map(|b| (fixed.clone(), b))
    } else {
        None
    };

    if effective_fixed_base.is_none() && (opts.zero_origin || opts.base_frame.is_some()) {
        warnings.push(
            "--base-frame / --zero-origin have no effect without --fixed-frame (or a RobotBase track)"
                .to_string(),
        );
    }

    let resolved_base = if let Some((ref fixed, ref base)) = effective_fixed_base {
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
            "no JointState, /tf, or Gemini Robotics SDK telemetry samples found in MCAP (run `three-live-robotics inspect <file.mcap>` to inspect available topics, or pass `--joint-topic <topic>`)"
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
            interpolation: j.interpolation,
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

    let source_format = if saw_safari_msgs && !saw_ros2_msgs {
        "safari-mcap".to_string()
    } else {
        "ros2-mcap".to_string()
    };
    let final_task_id = opts.task_id.clone().or(session_task_id);
    let final_task_instruction =
        opts.task_instruction.clone().or(example_task_instruction).or(session_task_instruction);

    let input = RecordingBuildInput {
        source_format: source_format.clone(),
        start_time_ns: if t_min != 0 || duration_ns > 0 { Some(t_min.to_string()) } else { None },
        duration_ns,
        metadata: RecordingExtraMetadata {
            task_id: final_task_id,
            task_instruction: final_task_instruction,
            fixed_frame: fixed_frame_meta,
            origin_offset_ros: origin_offset_meta,
        },
        time_tables,
        joint_tracks,
        base_pose_tracks,
        object_tracks: vec![],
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
        source_format,
        shards_read: shard_paths.len(),
        duration_ns,
        time_table_count: parsed_rec.time_tables.len(),
        joint_track_count: parsed_rec.joint_tracks.len(),
        base_pose_track_count: parsed_rec.base_pose_tracks.len(),
        timeline_gap_count,
        tlrec_bytes: tlrec.len(),
        chunks_read: total_chunks_read,
        chunks_skipped: total_chunks_skipped,
        skipped_bytes_features: total_skipped_bytes_features,
        matched_joint_count,
        unmatched_joint_ids,
        ignored_mimic_joint_ids,
        warnings,
    };

    Ok(McapConvertResult { tlrec, embedded_glb, stats })
}

#[allow(clippy::too_many_arguments)]
fn apply_safari_session_msg(
    data: &[u8],
    saw_safari_msgs: &mut bool,
    session_task_id: &mut Option<String>,
    session_task_instruction: &mut Option<String>,
    session_proprio_keys: &mut Vec<String>,
    session_proprio_seen: &mut HashSet<String>,
    warnings: &mut Vec<String>,
) {
    match decode_safari_session(data) {
        Ok(sess) => {
            *saw_safari_msgs = true;
            if session_task_id.is_none() {
                *session_task_id = sess.task_id;
            }
            if session_task_instruction.is_none() {
                *session_task_instruction = sess.task_instruction;
            }
            for k in sess.proprioceptive_observation_keys {
                if session_proprio_keys.len() < 1024 && session_proprio_seen.insert(k.clone()) {
                    session_proprio_keys.push(k);
                }
            }
        }
        Err(e) => warnings.push(format!("failed to decode /session message: {e}")),
    }
}

#[allow(clippy::too_many_arguments)]
fn emit_positional_vector<F>(
    values: &[f64],
    embedded_names: &[String],
    joint_map: &[JointMapEntry],
    has_robot: bool,
    independent_robot_joints: &[String],
    all_robot_joints: &[String],
    topic: &str,
    ts: i64,
    interp: TrackInterpolation,
    warned_positional: &mut bool,
    warned_oob_joint_map: &mut BTreeSet<String>,
    warnings: &mut Vec<String>,
    push: &mut F,
) -> Result<(), String>
where
    F: FnMut(&str, &str, i64, Option<f64>, TrackInterpolation) -> Result<(), String>,
{
    if !joint_map.is_empty() {
        for entry in joint_map {
            if let Some(&raw) = values.get(entry.index) {
                let calibrated = raw * entry.scale + entry.offset;
                push(&entry.joint_id, topic, ts, Some(calibrated), interp)?;
            } else {
                // Emit an explicit gap marker instead of silently bridging across a short vector!
                push(&entry.joint_id, topic, ts, None, interp)?;
                if warned_oob_joint_map.insert(entry.joint_id.clone()) {
                    warnings.push(format!(
                        "--joint-map index {} (for \"{}\") is out of range for vector of length {} on \"{}\"",
                        entry.index,
                        entry.joint_id,
                        values.len(),
                        topic
                    ));
                }
            }
        }
        return Ok(());
    }

    if !embedded_names.is_empty() {
        let n = embedded_names.len().min(values.len());
        for i in 0..n {
            push(&embedded_names[i], topic, ts, Some(values[i]), interp)?;
        }
        return Ok(());
    }

    if has_robot {
        let target_names = if values.len() == independent_robot_joints.len() {
            independent_robot_joints
        } else if values.len() == all_robot_joints.len() {
            all_robot_joints
        } else {
            return Err(format!(
                "positional joint vector on \"{topic}\" has length {}, which does not match --robot independent movable joint count ({}) or total joint count ({}); pass --joint-map or --joint-map-file",
                values.len(),
                independent_robot_joints.len(),
                all_robot_joints.len()
            ));
        };
        for (i, jname) in target_names.iter().enumerate() {
            push(jname, topic, ts, Some(values[i]), interp)?;
        }
        return Ok(());
    }

    if !*warned_positional {
        *warned_positional = true;
        warnings.push(format!(
            "topic \"{topic}\" contains unnamed positional joint vectors (length {}); emitting joint_0..joint_{} (pass --robot or --joint-map to map real joint IDs)",
            values.len(),
            values.len().saturating_sub(1)
        ));
    }
    for (i, &val) in values.iter().enumerate() {
        let name = format!("joint_{i}");
        push(&name, topic, ts, Some(val), interp)?;
    }
    Ok(())
}
