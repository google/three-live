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

//! Compact `.tlrec` v1 binary recording format, deterministic `O(log N)` stateless sampler,
//! gap representation, GLB embedding, and playback clock for Three-Live Robotics.
//!
//! Because pose evaluation at any timestamp `t_ns` is a pure function of `(recording, model, t_ns)`
//! — never accumulating incremental `dt` state — jumping directly to `t_ns` and playing forward to
//! `t_ns` produce bit-for-bit identical joint angles, root poses, link poses, frame poses, and
//! gap statuses on every platform.

use crate::fk::{quat_normalize, ros_pose_to_gltf, LocalTrs, RobotModel, SolveResult, TRS_STRIDE};
use crate::schema::{
    extract_glb_chunks, RobotError, GLB_CHUNK_BIN, GLB_CHUNK_JSON, GLB_MAGIC, MAX_GLTF_JSON_BYTES,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

/// Binary container magic (`"TLRC"`).
pub const TLREC_MAGIC: &[u8; 4] = b"TLRC";
/// Binary container format version.
pub const TLREC_VERSION: u16 = 1;
/// JSON header schema version.
pub const TLREC_SCHEMA_VERSION: u32 = 1;
/// Fixed binary header size in bytes (`magic[4] + version[2] + flags[2] + header_len[4] + payload_len[4]`).
pub const TLREC_HEADER_BYTES: usize = 16;

/// Safety limits enforced against malformed or hostile `.tlrec` inputs (mirrored in TypeScript).
pub const MAX_RECORDING_BYTES: usize = 64 * 1024 * 1024;
pub const MAX_HEADER_BYTES: usize = 4 * 1024 * 1024;
pub const MAX_TIME_TABLES: usize = 256;
pub const MAX_JOINT_TRACKS: usize = 4_096;
pub const MAX_BASE_TRACKS: usize = 1_024;
pub const MAX_OBJECT_TRACKS: usize = 1_024;
pub const MAX_SAMPLES_PER_TABLE: usize = 1_000_000;
pub const MAX_GAPS_PER_TABLE: usize = 65_536;
pub const MAX_TOTAL_DECODED_VALUES: usize = 8_000_000;
/// `2^53 - 1` nanoseconds (~104.25 days) so JavaScript `Number` maintains exact integer parity.
pub const MAX_SAFE_TIME_NS: u64 = 9_007_199_254_740_991;

/// Sentinel returned in C ABI / JNI `gap_info[1..3]` when there is no active gap.
pub const NO_GAP_SENTINEL_NS: u64 = u64::MAX;

/// Per-track sampling status (also exposed as `u8` in C ABI / JNI).
#[repr(u8)]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TrackStatus {
    /// Exact sample hit or valid interpolation inside a recorded segment.
    Valid = 0,
    /// Inside an interior or trailing data gap; holding the previous valid sample without interpolating.
    Gap = 1,
    /// Leading gap before the track's first recorded sample; holding model default / identity base.
    NoData = 2,
    /// Joint or robot base is not tracked by this recording; holds default / identity without flagging a gap.
    Untracked = 3,
}

/// Overall sampling status across all tracks bound to the robot model (exposed as `u64` in C ABI / JNI).
#[repr(u8)]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReplayOverallStatus {
    /// Every bound track has valid data at `t_ns`.
    Valid = 0,
    /// Some bound tracks are valid while at least one bound track is in a gap or leading no-data span.
    PartialGap = 1,
    /// Zero bound tracks are valid and at least one bound track is holding a previous sample across a gap.
    AllGap = 2,
    /// All bound tracks are before their first sample (or the recording binds zero tracks).
    NoData = 3,
}

/// Interpolation mode within valid (non-gap) segments.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TrackInterpolation {
    Linear,
    Step,
}

/// On-disk scalar storage width for joint angle/position tracks.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ValueType {
    F32,
    F64,
}

/// Merged timeline gap classification used by scrubber UIs.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TimelineGapKind {
    All,
    Partial,
}

/// Contiguous gap interval on the recording timeline (`start_ns < end_ns <= duration_ns`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimelineGap {
    pub start_ns: u64,
    pub end_ns: u64,
    pub kind: TimelineGapKind,
}

/// Optional descriptive metadata preserved from the source recording.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingExtraMetadata {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task_instruction: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fixed_frame: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub origin_offset_ros: Option<[f64; 3]>,
}

/// On-disk JSON descriptor for a shared timestamp table.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimeTableSpec {
    pub count: usize,
    pub byte_offset: usize,
    #[serde(default)]
    pub gaps: Vec<[u64; 2]>,
}

/// On-disk JSON descriptor for a joint track.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JointTrackSpec {
    pub joint_id: String,
    pub time_table: usize,
    pub interpolation: TrackInterpolation,
    pub value_type: ValueType,
    pub byte_offset: usize,
}

/// On-disk JSON descriptor for a robot root/base 6-DoF pose track (in ROS REP-103 Z-up).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BasePoseTrackSpec {
    pub robot_id: String,
    pub frame: String,
    pub time_table: usize,
    pub interpolation: TrackInterpolation,
    pub byte_offset: usize,
}

/// Coordinate frame for an object 6-DoF pose track.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum ObjectTrackFrame {
    #[serde(rename = "ros-rep103")]
    RosRep103,
    #[serde(rename = "gltf")]
    Gltf,
}

/// On-disk JSON descriptor for a scene object 6-DoF pose track (e.g. grasped prop/cube).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ObjectTrackSpec {
    pub node_id: String,
    pub frame: ObjectTrackFrame,
    pub time_table: usize,
    pub interpolation: TrackInterpolation,
    pub byte_offset: usize,
}

/// Full `.tlrec` v1 JSON header.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingHeader {
    pub version: u32,
    pub source_format: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start_time_ns: Option<String>,
    pub duration_ns: u64,
    #[serde(default)]
    pub metadata: RecordingExtraMetadata,
    #[serde(default)]
    pub time_tables: Vec<TimeTableSpec>,
    #[serde(default)]
    pub joint_tracks: Vec<JointTrackSpec>,
    #[serde(default)]
    pub base_pose_tracks: Vec<BasePoseTrackSpec>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub object_tracks: Vec<ObjectTrackSpec>,
    #[serde(default)]
    pub timeline_gaps: Vec<TimelineGap>,
}

/// Host-facing normalized recording metadata returned over C ABI / JNI once after binding.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BoundRecordingMetadata {
    pub schema_version: u32,
    pub source_format: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub start_time_ns: Option<String>,
    pub duration_ns: u64,
    pub metadata: RecordingExtraMetadata,
    pub bound_joint_indices: Vec<usize>,
    pub bound_robot_indices: Vec<usize>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub bound_object_node_indices: Vec<usize>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub bound_object_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub bound_object_default_trs: Vec<[f64; 7]>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub ignored_mimic_joint_ids: Vec<String>,
    pub unmatched_joint_ids: Vec<String>,
    pub unmatched_robot_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub unmatched_object_ids: Vec<String>,
    pub timeline_gaps: Vec<TimelineGap>,
}

/// Decoded shared timestamp table with O(1) interior gap lookup.
#[derive(Debug, Clone, PartialEq)]
pub struct DecodedTimeTable {
    pub timestamps_ns: Vec<u64>,
    /// `gap_after[i]` is `true` iff `(timestamps_ns[i], timestamps_ns[i + 1])` is a data gap.
    pub gap_after: Vec<bool>,
    /// Sorted, disjoint gap intervals declared or implied for this time table (leading, interior, trailing).
    pub gaps: Vec<[u64; 2]>,
}

/// Decoded joint sample track (stored in `f64` for branchless evaluation).
#[derive(Debug, Clone, PartialEq)]
pub struct DecodedJointTrack {
    pub joint_id: String,
    pub time_table: usize,
    pub interpolation: TrackInterpolation,
    pub values: Vec<f64>,
}

/// Decoded robot base 6-DoF pose track (ROS REP-103 Z-up, unit quaternions).
#[derive(Debug, Clone, PartialEq)]
pub struct DecodedBasePoseTrack {
    pub robot_id: String,
    pub time_table: usize,
    pub interpolation: TrackInterpolation,
    pub poses: Vec<LocalTrs>,
}

/// Decoded scene object 6-DoF pose track (in `frame`, unit quaternions).
#[derive(Debug, Clone, PartialEq)]
pub struct DecodedObjectTrack {
    pub node_id: String,
    pub frame: ObjectTrackFrame,
    pub time_table: usize,
    pub interpolation: TrackInterpolation,
    pub poses: Vec<LocalTrs>,
}

/// Validated, in-memory `.tlrec` v1 recording (independent of any specific `RobotModel`).
#[derive(Debug, Clone, PartialEq)]
pub struct RobotRecording {
    pub source_format: String,
    pub start_time_ns: Option<String>,
    pub duration_ns: u64,
    pub metadata: RecordingExtraMetadata,
    pub time_tables: Vec<DecodedTimeTable>,
    pub joint_tracks: Vec<DecodedJointTrack>,
    pub base_pose_tracks: Vec<DecodedBasePoseTrack>,
    pub object_tracks: Vec<DecodedObjectTrack>,
    pub timeline_gaps: Vec<TimelineGap>,
}

/// Builder input for [`encode_tlrec`].
#[derive(Debug, Clone)]
pub struct TimeTableInput {
    pub timestamps_ns: Vec<u64>,
    /// Explicit interior gaps `[ts[lo], ts[lo + 1]]` (leading/trailing gaps are inferred automatically).
    pub interior_gaps: Vec<[u64; 2]>,
}

#[derive(Debug, Clone)]
pub struct JointTrackInput {
    pub joint_id: String,
    pub time_table: usize,
    pub interpolation: TrackInterpolation,
    pub value_type: ValueType,
    pub values: Vec<f64>,
}

#[derive(Debug, Clone)]
pub struct BasePoseTrackInput {
    pub robot_id: String,
    pub time_table: usize,
    pub interpolation: TrackInterpolation,
    pub poses: Vec<LocalTrs>,
}

#[derive(Debug, Clone)]
pub struct ObjectTrackInput {
    pub node_id: String,
    pub frame: ObjectTrackFrame,
    pub time_table: usize,
    pub interpolation: TrackInterpolation,
    pub poses: Vec<LocalTrs>,
}

#[derive(Debug, Clone)]
pub struct RecordingBuildInput {
    pub source_format: String,
    pub start_time_ns: Option<String>,
    pub duration_ns: u64,
    pub metadata: RecordingExtraMetadata,
    pub time_tables: Vec<TimeTableInput>,
    pub joint_tracks: Vec<JointTrackInput>,
    pub base_pose_tracks: Vec<BasePoseTrackInput>,
    pub object_tracks: Vec<ObjectTrackInput>,
}

/// Result of evaluating a bound recording at exact timestamp `t_ns`.
#[derive(Debug, Clone, PartialEq)]
pub struct ReplaySampleResult {
    pub time_ns: u64,
    pub overall_status: ReplayOverallStatus,
    pub active_gap: Option<(u64, u64)>,
    pub joint_statuses: Vec<TrackStatus>,
    pub robot_base_statuses: Vec<TrackStatus>,
    pub object_statuses: Vec<TrackStatus>,
    pub object_local_trs: Vec<LocalTrs>,
    pub solve: SolveResult,
}

#[derive(Debug, Clone)]
struct BoundObjectBinding {
    track_index: usize,
    default_trs: LocalTrs,
}

/// Recording pre-bound to a specific [`RobotModel`] for zero-allocation per-frame evaluation.
#[derive(Debug, Clone)]
pub struct BoundRecording {
    recording: RobotRecording,
    model_handle: i64,
    model_fingerprint: u64,
    joint_count: usize,
    robot_count: usize,
    /// `joint_track_for_model_joint[ji]` = index into `recording.joint_tracks`, if tracked.
    joint_track_for_model_joint: Vec<Option<usize>>,
    /// `base_track_for_robot[ri]` = index into `recording.base_pose_tracks`, if tracked.
    base_track_for_robot: Vec<Option<usize>>,
    /// Bound scene object tracks aligned with `bound_metadata.bound_object_node_indices`.
    bound_objects: Vec<BoundObjectBinding>,
    /// Cached model default joint values so leading gaps / untracked joints avoid reallocating.
    default_joints: Vec<f64>,
    /// Cached model mimic order (`(mimic_ji, driver_ji)`) so mimic joints inherit driver gap status.
    mimic_order: Vec<(usize, usize)>,
    /// Bound metadata + JSON cached once at bind time.
    bound_metadata: BoundRecordingMetadata,
    bound_metadata_json: String,
    /// Reusable scratch vectors for zero-allocation `sample_into_buffers`.
    scratch_joints: Vec<f64>,
    scratch_bases: Vec<LocalTrs>,
    scratch_objects: Vec<LocalTrs>,
}

/// Pure, deterministic playback clock (never holds pose state — always drives stateless `sample_at`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ReplayClock {
    duration_ns: u64,
    current_time_ns: u64,
    frac_ns: f64,
    playing: bool,
    speed: f64,
    looping: bool,
}

impl ReplayClock {
    pub const MIN_SPEED: f64 = 0.0625;
    pub const MAX_SPEED: f64 = 16.0;

    pub fn new(duration_ns: u64) -> Self {
        Self {
            duration_ns: duration_ns.min(MAX_SAFE_TIME_NS),
            current_time_ns: 0,
            frac_ns: 0.0,
            playing: false,
            speed: 1.0,
            looping: false,
        }
    }

    pub fn duration_ns(&self) -> u64 {
        self.duration_ns
    }

    pub fn current_time_ns(&self) -> u64 {
        self.current_time_ns
    }

    pub fn is_playing(&self) -> bool {
        self.playing
    }

    pub fn speed(&self) -> f64 {
        self.speed
    }

    pub fn is_looping(&self) -> bool {
        self.looping
    }

    pub fn play(&mut self) {
        if self.duration_ns > 0 && self.current_time_ns >= self.duration_ns {
            self.current_time_ns = 0;
            self.frac_ns = 0.0;
        }
        self.playing = true;
    }

    pub fn pause(&mut self) {
        self.playing = false;
    }

    pub fn seek(&mut self, time_ns: u64) -> u64 {
        self.current_time_ns = time_ns.min(self.duration_ns);
        self.frac_ns = 0.0;
        self.current_time_ns
    }

    pub fn set_speed(&mut self, speed: f64) -> Result<(), RobotError> {
        if !speed.is_finite() || speed <= 0.0 {
            return Err(RobotError::new("playback speed must be finite and positive"));
        }
        self.speed = speed.clamp(Self::MIN_SPEED, Self::MAX_SPEED);
        Ok(())
    }

    pub fn set_looping(&mut self, looping: bool) {
        self.looping = looping;
    }

    /// Advances playback by `dt_ns` nanoseconds of wall time and returns the new `current_time_ns`.
    pub fn advance(&mut self, dt_ns: u64) -> u64 {
        if !self.playing || dt_ns == 0 {
            return self.current_time_ns;
        }
        if self.duration_ns == 0 {
            if !self.looping {
                self.playing = false;
            }
            self.current_time_ns = 0;
            self.frac_ns = 0.0;
            return 0;
        }
        let scaled = (dt_ns as f64) * self.speed + self.frac_ns;
        let step_ns = if !scaled.is_finite() || scaled <= 0.0 {
            self.frac_ns = 0.0;
            0u64
        } else if scaled >= MAX_SAFE_TIME_NS as f64 {
            self.frac_ns = 0.0;
            MAX_SAFE_TIME_NS
        } else {
            let whole = scaled.floor();
            self.frac_ns = scaled - whole;
            whole as u64
        };
        let next = self.current_time_ns.saturating_add(step_ns);
        if next >= self.duration_ns {
            if self.looping {
                self.current_time_ns = next % self.duration_ns;
            } else {
                self.current_time_ns = self.duration_ns;
                self.frac_ns = 0.0;
                self.playing = false;
            }
        } else {
            self.current_time_ns = next;
        }
        self.current_time_ns
    }
}

impl RobotRecording {
    /// Parses and validates a `.tlrec` v1 binary container.
    pub fn from_bytes(bytes: &[u8]) -> Result<Self, RobotError> {
        if bytes.len() < TLREC_HEADER_BYTES {
            return Err(RobotError::new(format!(
                "TLRC recording is too short ({} bytes; minimum {TLREC_HEADER_BYTES})",
                bytes.len()
            )));
        }
        if bytes.len() > MAX_RECORDING_BYTES {
            return Err(RobotError::new(format!(
                "TLRC recording ({} bytes) exceeds limit ({MAX_RECORDING_BYTES} bytes)",
                bytes.len()
            )));
        }
        if &bytes[0..4] != TLREC_MAGIC {
            return Err(RobotError::new("invalid TLRC magic header (expected 'TLRC')"));
        }
        let version = u16::from_le_bytes([bytes[4], bytes[5]]);
        if version != TLREC_VERSION {
            return Err(RobotError::new(format!(
                "unsupported TLRC container version {version} (expected {TLREC_VERSION})"
            )));
        }
        let flags = u16::from_le_bytes([bytes[6], bytes[7]]);
        if flags != 0 {
            return Err(RobotError::new(format!(
                "unsupported TLRC flags 0x{flags:04x} (expected 0 in v1)"
            )));
        }
        let header_len = u32::from_le_bytes([bytes[8], bytes[9], bytes[10], bytes[11]]) as usize;
        let payload_len = u32::from_le_bytes([bytes[12], bytes[13], bytes[14], bytes[15]]) as usize;
        if header_len == 0 || header_len > MAX_HEADER_BYTES {
            return Err(RobotError::new(format!(
                "invalid TLRC header length {header_len} (must be 1..={MAX_HEADER_BYTES})"
            )));
        }
        if !header_len.is_multiple_of(8) {
            return Err(RobotError::new(format!(
                "TLRC header length {header_len} must be 8-byte aligned"
            )));
        }
        if !payload_len.is_multiple_of(8) {
            return Err(RobotError::new(format!(
                "TLRC payload length {payload_len} must be 8-byte aligned"
            )));
        }
        let payload_start = TLREC_HEADER_BYTES
            .checked_add(header_len)
            .ok_or_else(|| RobotError::new("TLRC header length overflow"))?;
        let total_expected = payload_start
            .checked_add(payload_len)
            .ok_or_else(|| RobotError::new("TLRC payload length overflow"))?;
        if total_expected != bytes.len() {
            return Err(RobotError::new(format!(
                "TLRC size mismatch: header declares {total_expected} bytes, got {} bytes",
                bytes.len()
            )));
        }

        let header_str = std::str::from_utf8(&bytes[TLREC_HEADER_BYTES..payload_start])
            .map_err(|e| RobotError::new(format!("TLRC JSON header is not valid UTF-8: {e}")))?;
        let header: RecordingHeader = serde_json::from_str(header_str)
            .map_err(|e| RobotError::new(format!("invalid TLRC JSON header: {e}")))?;

        if header.version != TLREC_SCHEMA_VERSION {
            return Err(RobotError::new(format!(
                "unsupported TLRC schema version {} (expected {TLREC_SCHEMA_VERSION})",
                header.version
            )));
        }
        if header.duration_ns > MAX_SAFE_TIME_NS {
            return Err(RobotError::new(format!(
                "TLRC durationNs ({}) exceeds safe integer limit ({MAX_SAFE_TIME_NS})",
                header.duration_ns
            )));
        }
        if let Some(ref st) = header.start_time_ns {
            validate_canonical_i64_str(st, "TLRC startTimeNs")?;
        }
        if let Some(ref origin) = header.metadata.origin_offset_ros {
            if !origin.iter().all(|v| v.is_finite()) {
                return Err(RobotError::new("TLRC metadata.originOffsetRos must be finite"));
            }
        }
        if header.time_tables.len() > MAX_TIME_TABLES {
            return Err(RobotError::new(format!(
                "TLRC timeTables count ({}) exceeds limit ({MAX_TIME_TABLES})",
                header.time_tables.len()
            )));
        }
        if header.joint_tracks.len() > MAX_JOINT_TRACKS {
            return Err(RobotError::new(format!(
                "TLRC jointTracks count ({}) exceeds limit ({MAX_JOINT_TRACKS})",
                header.joint_tracks.len()
            )));
        }
        if header.base_pose_tracks.len() > MAX_BASE_TRACKS {
            return Err(RobotError::new(format!(
                "TLRC basePoseTracks count ({}) exceeds limit ({MAX_BASE_TRACKS})",
                header.base_pose_tracks.len()
            )));
        }
        if header.object_tracks.len() > MAX_OBJECT_TRACKS {
            return Err(RobotError::new(format!(
                "TLRC objectTracks count ({}) exceeds limit ({MAX_OBJECT_TRACKS})",
                header.object_tracks.len()
            )));
        }

        let payload = &bytes[payload_start..total_expected];
        let mut decoded_value_budget: usize = 0;

        // 1. Decode and validate time tables.
        let mut time_tables = Vec::with_capacity(header.time_tables.len());
        for (ti, spec) in header.time_tables.iter().enumerate() {
            if spec.count == 0 || spec.count > MAX_SAMPLES_PER_TABLE {
                return Err(RobotError::new(format!(
                    "timeTables[{ti}].count ({}) must be in 1..={MAX_SAMPLES_PER_TABLE}",
                    spec.count
                )));
            }
            if !spec.byte_offset.is_multiple_of(8) {
                return Err(RobotError::new(format!(
                    "timeTables[{ti}].byteOffset ({}) must be 8-byte aligned",
                    spec.byte_offset
                )));
            }
            if spec.gaps.len() > MAX_GAPS_PER_TABLE {
                return Err(RobotError::new(format!(
                    "timeTables[{ti}].gaps ({}) exceeds limit ({MAX_GAPS_PER_TABLE})",
                    spec.gaps.len()
                )));
            }
            let byte_len = spec
                .count
                .checked_mul(8)
                .ok_or_else(|| RobotError::new(format!("timeTables[{ti}] byte length overflow")))?;
            let end = spec
                .byte_offset
                .checked_add(byte_len)
                .ok_or_else(|| RobotError::new(format!("timeTables[{ti}] byte range overflow")))?;
            if end > payload.len() {
                return Err(RobotError::new(format!(
                    "timeTables[{ti}] range [{}..{end}] exceeds payload ({} bytes)",
                    spec.byte_offset,
                    payload.len()
                )));
            }
            decoded_value_budget = decoded_value_budget
                .checked_add(spec.count)
                .filter(|&v| v <= MAX_TOTAL_DECODED_VALUES)
                .ok_or_else(|| {
                    RobotError::new(format!(
                        "TLRC total decoded values exceeds limit ({MAX_TOTAL_DECODED_VALUES})"
                    ))
                })?;

            let mut timestamps_ns = Vec::with_capacity(spec.count);
            let slice = &payload[spec.byte_offset..end];
            let mut prev: Option<u64> = None;
            for &chunk in slice.as_chunks::<8>().0 {
                let ts = u64::from_le_bytes(chunk);
                if ts > header.duration_ns {
                    return Err(RobotError::new(format!(
                        "timeTables[{ti}] timestamp {ts} exceeds durationNs ({})",
                        header.duration_ns
                    )));
                }
                if let Some(p) = prev {
                    if ts <= p {
                        return Err(RobotError::new(format!(
                            "timeTables[{ti}] timestamps must be strictly increasing ({p} -> {ts})"
                        )));
                    }
                }
                prev = Some(ts);
                timestamps_ns.push(ts);
            }

            // Validate gaps and build O(1) `gap_after` index.
            let mut gap_after = vec![false; spec.count];
            let mut prev_gap_end: Option<u64> = None;
            for &[a, b] in &spec.gaps {
                if a >= b || b > header.duration_ns {
                    return Err(RobotError::new(format!(
                        "timeTables[{ti}] invalid gap [{a}, {b}] for durationNs={}",
                        header.duration_ns
                    )));
                }
                if let Some(pe) = prev_gap_end {
                    if a < pe {
                        return Err(RobotError::new(format!(
                            "timeTables[{ti}] gaps must be sorted and disjoint ({pe} > {a})"
                        )));
                    }
                }
                prev_gap_end = Some(b);

                let is_leading = a == 0 && b == timestamps_ns[0];
                let is_trailing =
                    a == *timestamps_ns.last().expect("non-empty") && b == header.duration_ns;
                if is_leading || is_trailing {
                    continue;
                }
                let Ok(lo) = timestamps_ns.binary_search(&a) else {
                    return Err(RobotError::new(format!(
                        "timeTables[{ti}] gap [{a}, {b}] start does not match a sample timestamp"
                    )));
                };
                if lo + 1 >= timestamps_ns.len() || timestamps_ns[lo + 1] != b {
                    return Err(RobotError::new(format!(
                        "timeTables[{ti}] gap [{a}, {b}] must span adjacent samples"
                    )));
                }
                gap_after[lo] = true;
            }

            let gaps = collect_table_gaps(&timestamps_ns, &gap_after, header.duration_ns);
            time_tables.push(DecodedTimeTable { timestamps_ns, gap_after, gaps });
        }

        // 2. Decode and validate joint tracks.
        let mut seen_joint_ids: HashSet<String> = HashSet::with_capacity(header.joint_tracks.len());
        let mut joint_tracks = Vec::with_capacity(header.joint_tracks.len());
        for (ji, spec) in header.joint_tracks.iter().enumerate() {
            let jid = spec.joint_id.trim();
            if jid.is_empty() {
                return Err(RobotError::new(format!(
                    "jointTracks[{ji}].jointId must be non-empty"
                )));
            }
            if !seen_joint_ids.insert(jid.to_string()) {
                return Err(RobotError::new(format!("duplicate joint track for jointId `{jid}`")));
            }
            let tt = time_tables.get(spec.time_table).ok_or_else(|| {
                RobotError::new(format!(
                    "jointTracks[{ji}] references out-of-bounds timeTable {}",
                    spec.time_table
                ))
            })?;
            if !spec.byte_offset.is_multiple_of(8) {
                return Err(RobotError::new(format!(
                    "jointTracks[{ji}].byteOffset ({}) must be 8-byte aligned",
                    spec.byte_offset
                )));
            }
            let count = tt.timestamps_ns.len();
            decoded_value_budget = decoded_value_budget
                .checked_add(count)
                .filter(|&v| v <= MAX_TOTAL_DECODED_VALUES)
                .ok_or_else(|| {
                    RobotError::new(format!(
                        "TLRC total decoded values exceeds limit ({MAX_TOTAL_DECODED_VALUES})"
                    ))
                })?;
            let elem_bytes = match spec.value_type {
                ValueType::F32 => 4usize,
                ValueType::F64 => 8usize,
            };
            let byte_len = count.checked_mul(elem_bytes).ok_or_else(|| {
                RobotError::new(format!("jointTracks[{ji}] byte length overflow"))
            })?;
            let end = spec
                .byte_offset
                .checked_add(byte_len)
                .ok_or_else(|| RobotError::new(format!("jointTracks[{ji}] byte range overflow")))?;
            if end > payload.len() {
                return Err(RobotError::new(format!(
                    "jointTracks[{ji}] range [{}..{end}] exceeds payload ({} bytes)",
                    spec.byte_offset,
                    payload.len()
                )));
            }
            let slice = &payload[spec.byte_offset..end];
            let mut values = Vec::with_capacity(count);
            match spec.value_type {
                ValueType::F32 => {
                    for (si, &chunk) in slice.as_chunks::<4>().0.iter().enumerate() {
                        let v = f32::from_le_bytes(chunk) as f64;
                        if !v.is_finite() {
                            return Err(RobotError::new(format!(
                                "jointTracks[{ji}] (`{jid}`) sample {si} is non-finite"
                            )));
                        }
                        values.push(v);
                    }
                }
                ValueType::F64 => {
                    for (si, &chunk) in slice.as_chunks::<8>().0.iter().enumerate() {
                        let v = f64::from_le_bytes(chunk);
                        if !v.is_finite() {
                            return Err(RobotError::new(format!(
                                "jointTracks[{ji}] (`{jid}`) sample {si} is non-finite"
                            )));
                        }
                        values.push(v);
                    }
                }
            }
            joint_tracks.push(DecodedJointTrack {
                joint_id: jid.to_string(),
                time_table: spec.time_table,
                interpolation: spec.interpolation,
                values,
            });
        }

        // 3. Decode and validate robot base pose tracks.
        let mut seen_robot_ids: HashSet<String> =
            HashSet::with_capacity(header.base_pose_tracks.len());
        let mut base_pose_tracks = Vec::with_capacity(header.base_pose_tracks.len());
        for (bi, spec) in header.base_pose_tracks.iter().enumerate() {
            let rid = spec.robot_id.trim();
            if rid.is_empty() {
                return Err(RobotError::new(format!(
                    "basePoseTracks[{bi}].robotId must be non-empty"
                )));
            }
            if !seen_robot_ids.insert(rid.to_string()) {
                return Err(RobotError::new(format!(
                    "duplicate basePoseTrack for robotId `{rid}`"
                )));
            }
            if spec.frame != "ros-rep103" {
                return Err(RobotError::new(format!(
                    "basePoseTracks[{bi}].frame `{}` is unsupported (expected `ros-rep103`)",
                    spec.frame
                )));
            }
            let tt = time_tables.get(spec.time_table).ok_or_else(|| {
                RobotError::new(format!(
                    "basePoseTracks[{bi}] references out-of-bounds timeTable {}",
                    spec.time_table
                ))
            })?;
            if !spec.byte_offset.is_multiple_of(8) {
                return Err(RobotError::new(format!(
                    "basePoseTracks[{bi}].byteOffset ({}) must be 8-byte aligned",
                    spec.byte_offset
                )));
            }
            let count = tt.timestamps_ns.len();
            let vals = count.checked_mul(7).ok_or_else(|| {
                RobotError::new(format!("basePoseTracks[{bi}] value count overflow"))
            })?;
            decoded_value_budget = decoded_value_budget
                .checked_add(vals)
                .filter(|&v| v <= MAX_TOTAL_DECODED_VALUES)
                .ok_or_else(|| {
                    RobotError::new(format!(
                        "TLRC total decoded values exceeds limit ({MAX_TOTAL_DECODED_VALUES})"
                    ))
                })?;
            let byte_len = vals.checked_mul(8).ok_or_else(|| {
                RobotError::new(format!("basePoseTracks[{bi}] byte length overflow"))
            })?;
            let end = spec.byte_offset.checked_add(byte_len).ok_or_else(|| {
                RobotError::new(format!("basePoseTracks[{bi}] byte range overflow"))
            })?;
            if end > payload.len() {
                return Err(RobotError::new(format!(
                    "basePoseTracks[{bi}] range [{}..{end}] exceeds payload ({} bytes)",
                    spec.byte_offset,
                    payload.len()
                )));
            }
            let slice = &payload[spec.byte_offset..end];
            let mut poses = Vec::with_capacity(count);
            for (si, chunk) in slice.as_chunks::<56>().0.iter().enumerate() {
                let mut d = [0.0f64; 7];
                for (k, &c8) in chunk.as_chunks::<8>().0.iter().enumerate() {
                    let v = f64::from_le_bytes(c8);
                    if !v.is_finite() {
                        return Err(RobotError::new(format!(
                            "basePoseTracks[{bi}] (`{rid}`) sample {si} component {k} is non-finite"
                        )));
                    }
                    d[k] = v;
                }
                let q_len = (d[3] * d[3] + d[4] * d[4] + d[5] * d[5] + d[6] * d[6]).sqrt();
                if !q_len.is_finite() || q_len <= 1e-12 {
                    return Err(RobotError::new(format!(
                        "basePoseTracks[{bi}] (`{rid}`) sample {si} has zero-length quaternion"
                    )));
                }
                poses.push(LocalTrs {
                    translation: [d[0], d[1], d[2]],
                    rotation: [d[3] / q_len, d[4] / q_len, d[5] / q_len, d[6] / q_len],
                });
            }
            base_pose_tracks.push(DecodedBasePoseTrack {
                robot_id: rid.to_string(),
                time_table: spec.time_table,
                interpolation: spec.interpolation,
                poses,
            });
        }

        // 4. Decode and validate scene object pose tracks.
        let mut seen_object_ids: HashSet<String> =
            HashSet::with_capacity(header.object_tracks.len());
        let mut object_tracks = Vec::with_capacity(header.object_tracks.len());
        for (oi, spec) in header.object_tracks.iter().enumerate() {
            let nid = spec.node_id.trim();
            if nid.is_empty() {
                return Err(RobotError::new(format!(
                    "objectTracks[{oi}].nodeId must be non-empty"
                )));
            }
            if !seen_object_ids.insert(nid.to_string()) {
                return Err(RobotError::new(format!("duplicate objectTrack for nodeId `{nid}`")));
            }
            let tt = time_tables.get(spec.time_table).ok_or_else(|| {
                RobotError::new(format!(
                    "objectTracks[{oi}] references out-of-bounds timeTable {}",
                    spec.time_table
                ))
            })?;
            if !spec.byte_offset.is_multiple_of(8) {
                return Err(RobotError::new(format!(
                    "objectTracks[{oi}].byteOffset ({}) must be 8-byte aligned",
                    spec.byte_offset
                )));
            }
            let count = tt.timestamps_ns.len();
            let vals = count.checked_mul(7).ok_or_else(|| {
                RobotError::new(format!("objectTracks[{oi}] value count overflow"))
            })?;
            decoded_value_budget = decoded_value_budget
                .checked_add(vals)
                .filter(|&v| v <= MAX_TOTAL_DECODED_VALUES)
                .ok_or_else(|| {
                    RobotError::new(format!(
                        "TLRC total decoded values exceeds limit ({MAX_TOTAL_DECODED_VALUES})"
                    ))
                })?;
            let byte_len = vals.checked_mul(8).ok_or_else(|| {
                RobotError::new(format!("objectTracks[{oi}] byte length overflow"))
            })?;
            let end = spec.byte_offset.checked_add(byte_len).ok_or_else(|| {
                RobotError::new(format!("objectTracks[{oi}] byte range overflow"))
            })?;
            if end > payload.len() {
                return Err(RobotError::new(format!(
                    "objectTracks[{oi}] range [{}..{end}] exceeds payload ({} bytes)",
                    spec.byte_offset,
                    payload.len()
                )));
            }
            let slice = &payload[spec.byte_offset..end];
            let mut poses = Vec::with_capacity(count);
            for (si, chunk) in slice.as_chunks::<56>().0.iter().enumerate() {
                let mut d = [0.0f64; 7];
                for (k, &c8) in chunk.as_chunks::<8>().0.iter().enumerate() {
                    let v = f64::from_le_bytes(c8);
                    if !v.is_finite() {
                        return Err(RobotError::new(format!(
                            "objectTracks[{oi}] (`{nid}`) sample {si} component {k} is non-finite"
                        )));
                    }
                    d[k] = v;
                }
                let q_len = (d[3] * d[3] + d[4] * d[4] + d[5] * d[5] + d[6] * d[6]).sqrt();
                if !q_len.is_finite() || q_len <= 1e-12 {
                    return Err(RobotError::new(format!(
                        "objectTracks[{oi}] (`{nid}`) sample {si} has zero-length quaternion"
                    )));
                }
                poses.push(LocalTrs {
                    translation: [d[0], d[1], d[2]],
                    rotation: [d[3] / q_len, d[4] / q_len, d[5] / q_len, d[6] / q_len],
                });
            }
            object_tracks.push(DecodedObjectTrack {
                node_id: nid.to_string(),
                frame: spec.frame,
                time_table: spec.time_table,
                interpolation: spec.interpolation,
                poses,
            });
        }

        // Validate optional declared `timelineGaps` structure if provided, then derive canonical
        // merged timeline gaps from all tracks so runtime UIs always stay consistent.
        let mut prev_tg_end: Option<u64> = None;
        for tg in &header.timeline_gaps {
            if tg.start_ns >= tg.end_ns || tg.end_ns > header.duration_ns {
                return Err(RobotError::new(format!(
                    "invalid timelineGap [{}, {}] for durationNs={}",
                    tg.start_ns, tg.end_ns, header.duration_ns
                )));
            }
            if let Some(pe) = prev_tg_end {
                if tg.start_ns < pe {
                    return Err(RobotError::new("timelineGaps must be sorted and non-overlapping"));
                }
            }
            prev_tg_end = Some(tg.end_ns);
        }

        let track_table_indices: Vec<usize> = joint_tracks
            .iter()
            .map(|t| t.time_table)
            .chain(base_pose_tracks.iter().map(|t| t.time_table))
            .chain(object_tracks.iter().map(|t| t.time_table))
            .collect();
        let timeline_gaps = merge_timeline_gaps(&time_tables, &track_table_indices);

        Ok(Self {
            source_format: header.source_format,
            start_time_ns: header.start_time_ns,
            duration_ns: header.duration_ns,
            metadata: header.metadata,
            time_tables,
            joint_tracks,
            base_pose_tracks,
            object_tracks,
            timeline_gaps,
        })
    }
}

impl BoundRecording {
    /// Binds a decoded [`RobotRecording`] to a [`RobotModel`] for fast, zero-allocation sampling.
    pub fn bind(
        recording: RobotRecording,
        model: &RobotModel,
        model_handle: i64,
    ) -> Result<Self, RobotError> {
        let meta = model.metadata();
        let joint_count = meta.joints.len();
        let robot_count = meta.robots.len();

        // Build lookup tables matching Release 1's `<robotId>/<jointId>` + unqualified `<jointId>` convention.
        let mut qualified_joint: HashMap<String, usize> = HashMap::with_capacity(joint_count);
        let mut unqualified_joint: HashMap<String, Option<usize>> =
            HashMap::with_capacity(joint_count);
        for (ji, j) in meta.joints.iter().enumerate() {
            qualified_joint.insert(format!("{}/{}", j.robot_id, j.id), ji);
            unqualified_joint
                .entry(j.id.clone())
                .and_modify(|slot| *slot = None) // Ambiguous across multiple robots.
                .or_insert(Some(ji));
        }

        let mut robot_by_id: HashMap<&str, usize> = HashMap::with_capacity(robot_count);
        for (ri, r) in meta.robots.iter().enumerate() {
            robot_by_id.insert(r.id.as_str(), ri);
        }

        let mut joint_track_for_model_joint: Vec<Option<usize>> = vec![None; joint_count];
        let mut seen_model_joint: Vec<bool> = vec![false; joint_count];
        let mut bound_joint_indices: Vec<usize> = Vec::new();
        let mut ignored_mimic_joint_ids: Vec<String> = Vec::new();
        let mut unmatched_joint_ids: Vec<String> = Vec::new();
        let mut bound_table_indices: Vec<usize> = Vec::new();

        for (ti, track) in recording.joint_tracks.iter().enumerate() {
            let resolved_ji = if let Some(&ji) = qualified_joint.get(&track.joint_id) {
                Some(ji)
            } else if let Some(&opt_ji) = unqualified_joint.get(&track.joint_id) {
                match opt_ji {
                    Some(ji) => Some(ji),
                    None => {
                        return Err(RobotError::new(format!(
                            "ambiguous joint track `{}` matches multiple robots; qualify as `<robotId>/<jointId>`",
                            track.joint_id
                        )));
                    }
                }
            } else {
                None
            };

            if let Some(ji) = resolved_ji {
                if seen_model_joint[ji] {
                    return Err(RobotError::new(format!(
                        "multiple recording tracks bind to model joint `{}/{}`",
                        meta.joints[ji].robot_id, meta.joints[ji].id
                    )));
                }
                seen_model_joint[ji] = true;
                // Mimic joints are always derived from their driver joint by `RobotModel::solve`;
                // record any explicit mimic track in `ignored_mimic_joint_ids` for caller visibility.
                if meta.joints[ji].mimic.is_some() {
                    ignored_mimic_joint_ids.push(track.joint_id.clone());
                    continue;
                }
                joint_track_for_model_joint[ji] = Some(ti);
                bound_joint_indices.push(ji);
                bound_table_indices.push(track.time_table);
            } else {
                unmatched_joint_ids.push(track.joint_id.clone());
            }
        }

        let mut base_track_for_robot: Vec<Option<usize>> = vec![None; robot_count];
        let mut bound_robot_indices: Vec<usize> = Vec::new();
        let mut unmatched_robot_ids: Vec<String> = Vec::new();

        for (bi, track) in recording.base_pose_tracks.iter().enumerate() {
            let resolved_ri = if let Some(&ri) = robot_by_id.get(track.robot_id.as_str()) {
                Some(ri)
            } else if robot_count == 1 && track.robot_id == "*" {
                Some(0)
            } else {
                None
            };
            if let Some(ri) = resolved_ri {
                if base_track_for_robot[ri].is_some() {
                    return Err(RobotError::new(format!(
                        "multiple base pose tracks bind to robot `{}`",
                        meta.robots[ri].id
                    )));
                }
                if let Some(ref sf) = meta.robots[ri].source_frame {
                    if sf != "ros-rep103" {
                        return Err(RobotError::new(format!(
                            "cannot bind ros-rep103 base pose track to robot `{}` with sourceFrame `{sf}`",
                            meta.robots[ri].id
                        )));
                    }
                }
                base_track_for_robot[ri] = Some(bi);
                bound_robot_indices.push(ri);
                bound_table_indices.push(track.time_table);
            } else {
                unmatched_robot_ids.push(track.robot_id.clone());
            }
        }

        // Bind scene object pose tracks (`semanticId` priority, then unique node `name`).
        let scene_objects = model.scene_objects();
        let mut obj_by_sem: HashMap<&str, Option<usize>> =
            HashMap::with_capacity(scene_objects.len());
        let mut obj_by_name: HashMap<&str, Option<usize>> =
            HashMap::with_capacity(scene_objects.len());
        for (si, so) in scene_objects.iter().enumerate() {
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

        let mut bound_objects: Vec<BoundObjectBinding> = Vec::new();
        let mut bound_object_node_indices: Vec<usize> = Vec::new();
        let mut bound_object_ids: Vec<String> = Vec::new();
        let mut bound_object_default_trs: Vec<[f64; 7]> = Vec::new();
        let mut unmatched_object_ids: Vec<String> = Vec::new();
        let mut seen_object_nodes: HashSet<usize> = HashSet::new();

        for (oi, track) in recording.object_tracks.iter().enumerate() {
            let resolved_si = if let Some(&opt) = obj_by_sem.get(track.node_id.as_str()) {
                match opt {
                    Some(si) => Some(si),
                    None => {
                        return Err(RobotError::new(format!(
                            "ambiguous objectTrack nodeId `{}` matches multiple semanticIds",
                            track.node_id
                        )));
                    }
                }
            } else if let Some(&opt) = obj_by_name.get(track.node_id.as_str()) {
                match opt {
                    Some(si) => Some(si),
                    None => {
                        return Err(RobotError::new(format!(
                            "ambiguous objectTrack nodeId `{}` matches multiple node names",
                            track.node_id
                        )));
                    }
                }
            } else {
                None
            };

            if let Some(si) = resolved_si {
                let so = &scene_objects[si];
                if !seen_object_nodes.insert(so.node_index) {
                    return Err(RobotError::new(format!(
                        "multiple objectTracks bind to scene node {} (`{}`)",
                        so.node_index, track.node_id
                    )));
                }
                let def = LocalTrs { translation: so.bind_t, rotation: so.bind_q };
                bound_objects.push(BoundObjectBinding { track_index: oi, default_trs: def });
                bound_object_node_indices.push(so.node_index);
                bound_object_ids.push(track.node_id.clone());
                bound_object_default_trs.push([
                    def.translation[0],
                    def.translation[1],
                    def.translation[2],
                    def.rotation[0],
                    def.rotation[1],
                    def.rotation[2],
                    def.rotation[3],
                ]);
                bound_table_indices.push(track.time_table);
            } else {
                unmatched_object_ids.push(track.node_id.clone());
            }
        }

        let timeline_gaps = merge_timeline_gaps(&recording.time_tables, &bound_table_indices);
        let bound_metadata = BoundRecordingMetadata {
            schema_version: TLREC_SCHEMA_VERSION,
            source_format: recording.source_format.clone(),
            start_time_ns: recording.start_time_ns.clone(),
            duration_ns: recording.duration_ns,
            metadata: recording.metadata.clone(),
            bound_joint_indices,
            bound_robot_indices,
            bound_object_node_indices,
            bound_object_ids,
            bound_object_default_trs,
            ignored_mimic_joint_ids,
            unmatched_joint_ids,
            unmatched_robot_ids,
            unmatched_object_ids,
            timeline_gaps,
        };
        let bound_metadata_json = serde_json::to_string(&bound_metadata)
            .map_err(|e| RobotError::new(format!("failed to serialize recording metadata: {e}")))?;

        let default_joints = model.default_joint_values();
        let scratch_objects: Vec<LocalTrs> = bound_objects.iter().map(|b| b.default_trs).collect();
        Ok(Self {
            recording,
            model_handle,
            model_fingerprint: model.fingerprint(),
            joint_count,
            robot_count,
            joint_track_for_model_joint,
            base_track_for_robot,
            bound_objects,
            default_joints: default_joints.clone(),
            mimic_order: model.mimic_order().to_vec(),
            bound_metadata,
            bound_metadata_json,
            scratch_joints: default_joints,
            scratch_bases: vec![LocalTrs::IDENTITY; robot_count],
            scratch_objects,
        })
    }

    pub fn metadata(&self) -> &BoundRecordingMetadata {
        &self.bound_metadata
    }

    pub fn metadata_json(&self) -> &str {
        &self.bound_metadata_json
    }

    pub fn duration_ns(&self) -> u64 {
        self.recording.duration_ns
    }

    pub fn recording(&self) -> &RobotRecording {
        &self.recording
    }

    pub fn bound_object_count(&self) -> usize {
        self.bound_objects.len()
    }

    pub fn recording_buffer_doubles(&self, model: &RobotModel) -> usize {
        model
            .recording_buffer_doubles()
            .saturating_add(self.bound_objects.len().saturating_mul(TRS_STRIDE))
    }

    pub(crate) fn matches_model(&self, model_handle: i64, model: &RobotModel) -> bool {
        self.model_handle == model_handle && self.model_fingerprint == model.fingerprint()
    }

    /// Stateless deterministic evaluation at `t_ns` (clamped to `[0, duration_ns]`), returning owned results.
    pub fn sample_at(
        &mut self,
        t_ns: u64,
        model: &mut RobotModel,
    ) -> Result<ReplaySampleResult, RobotError> {
        if self.model_fingerprint != model.fingerprint() {
            return Err(RobotError::new("recording was bound to a different RobotModel"));
        }
        let obj_count = self.bound_objects.len();
        let mut status_buf =
            vec![TrackStatus::Untracked as u8; self.joint_count + self.robot_count + obj_count];
        let mut gap_info = [0u64; 3];
        let clamped_t = self.evaluate_tracks_into_scratch(t_ns, &mut status_buf, &mut gap_info);
        let solve = model.solve_with_bases(&self.scratch_joints, &self.scratch_bases)?;

        let overall_status = match gap_info[0] {
            0 => ReplayOverallStatus::Valid,
            1 => ReplayOverallStatus::PartialGap,
            2 => ReplayOverallStatus::AllGap,
            _ => ReplayOverallStatus::NoData,
        };
        let active_gap =
            if gap_info[1] == NO_GAP_SENTINEL_NS { None } else { Some((gap_info[1], gap_info[2])) };
        let joint_statuses =
            status_buf[..self.joint_count].iter().map(|&b| byte_to_track_status(b)).collect();
        let base_end = self.joint_count + self.robot_count;
        let robot_base_statuses = status_buf[self.joint_count..base_end]
            .iter()
            .map(|&b| byte_to_track_status(b))
            .collect();
        let object_statuses =
            status_buf[base_end..].iter().map(|&b| byte_to_track_status(b)).collect();

        Ok(ReplaySampleResult {
            time_ns: clamped_t,
            overall_status,
            active_gap,
            joint_statuses,
            robot_base_statuses,
            object_statuses,
            object_local_trs: self.scratch_objects.clone(),
            solve,
        })
    }

    /// Zero-allocation stateless evaluation writing poses into `buf` (length >=
    /// `self.recording_buffer_doubles(model)`), per-track status bytes into `out_track_status`
    /// (length >= `joint_count + robot_count + bound_object_count`), and
    /// `[overall_status, gap_start_ns, gap_end_ns]` into `out_gap_info`.
    pub fn sample_into_buffers(
        &mut self,
        t_ns: u64,
        model: &mut RobotModel,
        buf: &mut [f64],
        out_track_status: &mut [u8],
        out_gap_info: &mut [u64; 3],
    ) -> Result<(), RobotError> {
        if self.model_fingerprint != model.fingerprint() {
            return Err(RobotError::new("recording was bound to a different RobotModel"));
        }
        let base_doubles = model.recording_buffer_doubles();
        let needed_doubles = self.recording_buffer_doubles(model);
        if buf.len() < needed_doubles {
            return Err(RobotError::new(format!(
                "recording shared buffer too small: got {} doubles, need {needed_doubles}",
                buf.len()
            )));
        }
        let needed_status = self.joint_count + self.robot_count + self.bound_objects.len();
        if out_track_status.len() < needed_status {
            return Err(RobotError::new(format!(
                "track status buffer too small: got {}, need {needed_status}",
                out_track_status.len()
            )));
        }
        self.evaluate_tracks_into_scratch(
            t_ns,
            &mut out_track_status[..needed_status],
            out_gap_info,
        );
        model.solve_with_bases_into_buffer(&self.scratch_joints, &self.scratch_bases, buf)?;
        for (i, pose) in self.scratch_objects.iter().enumerate() {
            let off = base_doubles + i * TRS_STRIDE;
            buf[off] = pose.translation[0];
            buf[off + 1] = pose.translation[1];
            buf[off + 2] = pose.translation[2];
            buf[off + 3] = pose.rotation[0];
            buf[off + 4] = pose.rotation[1];
            buf[off + 5] = pose.rotation[2];
            buf[off + 6] = pose.rotation[3];
        }
        Ok(())
    }

    fn evaluate_tracks_into_scratch(
        &mut self,
        t_ns: u64,
        out_status: &mut [u8],
        out_gap_info: &mut [u64; 3],
    ) -> u64 {
        let dur = self.recording.duration_ns;
        let t = t_ns.min(dur);

        let mut bound_count = 0usize;
        let mut valid_count = 0usize;
        let mut gap_count = 0usize;
        let mut gap_start_min = u64::MAX;
        let mut gap_end_max = 0u64;

        // 1. Sample bound joint tracks.
        for (ji, status_slot) in out_status.iter_mut().enumerate().take(self.joint_count) {
            if let Some(ti) = self.joint_track_for_model_joint[ji] {
                bound_count += 1;
                let track = &self.recording.joint_tracks[ti];
                let table = &self.recording.time_tables[track.time_table];
                let (val, status, gap_span) = sample_scalar_track(
                    table,
                    &track.values,
                    track.interpolation,
                    t,
                    dur,
                    self.default_joints[ji],
                );
                self.scratch_joints[ji] = val;
                *status_slot = status as u8;
                match status {
                    TrackStatus::Valid => valid_count += 1,
                    TrackStatus::Gap => {
                        gap_count += 1;
                        if let Some((gs, ge)) = gap_span {
                            gap_start_min = gap_start_min.min(gs);
                            gap_end_max = gap_end_max.max(ge);
                        }
                    }
                    TrackStatus::NoData => {
                        if let Some((gs, ge)) = gap_span {
                            gap_start_min = gap_start_min.min(gs);
                            gap_end_max = gap_end_max.max(ge);
                        }
                    }
                    TrackStatus::Untracked => {}
                }
            } else {
                self.scratch_joints[ji] = self.default_joints[ji];
                *status_slot = TrackStatus::Untracked as u8;
            }
        }

        // Propagate driver track status to mimic joints (in topological order) so UI sliders flag
        // mimic joints consistently when their driver is in a gap.
        for &(mimic_ji, driver_ji) in &self.mimic_order {
            out_status[mimic_ji] = out_status[driver_ji];
        }

        // 2. Sample bound robot base pose tracks.
        for (ri, status_slot) in
            out_status[self.joint_count..].iter_mut().enumerate().take(self.robot_count)
        {
            if let Some(bi) = self.base_track_for_robot[ri] {
                bound_count += 1;
                let track = &self.recording.base_pose_tracks[bi];
                let table = &self.recording.time_tables[track.time_table];
                let (pose, status, gap_span) =
                    sample_pose_track(table, &track.poses, track.interpolation, t, dur);
                self.scratch_bases[ri] = pose;
                *status_slot = status as u8;
                match status {
                    TrackStatus::Valid => valid_count += 1,
                    TrackStatus::Gap => {
                        gap_count += 1;
                        if let Some((gs, ge)) = gap_span {
                            gap_start_min = gap_start_min.min(gs);
                            gap_end_max = gap_end_max.max(ge);
                        }
                    }
                    TrackStatus::NoData => {
                        if let Some((gs, ge)) = gap_span {
                            gap_start_min = gap_start_min.min(gs);
                            gap_end_max = gap_end_max.max(ge);
                        }
                    }
                    TrackStatus::Untracked => {}
                }
            } else {
                self.scratch_bases[ri] = LocalTrs::IDENTITY;
                *status_slot = TrackStatus::Untracked as u8;
            }
        }

        // 3. Sample bound scene object pose tracks.
        let obj_status_off = self.joint_count + self.robot_count;
        for (oi, binding) in self.bound_objects.iter().enumerate() {
            bound_count += 1;
            let track = &self.recording.object_tracks[binding.track_index];
            let table = &self.recording.time_tables[track.time_table];
            let (raw_pose, status, gap_span) =
                sample_pose_track(table, &track.poses, track.interpolation, t, dur);
            let gltf_pose = if status == TrackStatus::NoData {
                binding.default_trs
            } else {
                match track.frame {
                    ObjectTrackFrame::RosRep103 => ros_pose_to_gltf(raw_pose),
                    ObjectTrackFrame::Gltf => raw_pose,
                }
            };
            self.scratch_objects[oi] = gltf_pose;
            out_status[obj_status_off + oi] = status as u8;
            match status {
                TrackStatus::Valid => valid_count += 1,
                TrackStatus::Gap => {
                    gap_count += 1;
                    if let Some((gs, ge)) = gap_span {
                        gap_start_min = gap_start_min.min(gs);
                        gap_end_max = gap_end_max.max(ge);
                    }
                }
                TrackStatus::NoData => {
                    if let Some((gs, ge)) = gap_span {
                        gap_start_min = gap_start_min.min(gs);
                        gap_end_max = gap_end_max.max(ge);
                    }
                }
                TrackStatus::Untracked => {}
            }
        }

        let overall = if bound_count == 0 {
            ReplayOverallStatus::NoData
        } else if valid_count == bound_count {
            ReplayOverallStatus::Valid
        } else if valid_count > 0 {
            ReplayOverallStatus::PartialGap
        } else if gap_count > 0 {
            ReplayOverallStatus::AllGap
        } else {
            ReplayOverallStatus::NoData
        };

        out_gap_info[0] = overall as u64;
        if overall == ReplayOverallStatus::Valid || gap_start_min == u64::MAX {
            out_gap_info[1] = NO_GAP_SENTINEL_NS;
            out_gap_info[2] = NO_GAP_SENTINEL_NS;
        } else if let Some((gs, ge)) =
            find_active_timeline_gap(&self.bound_metadata.timeline_gaps, t, dur, overall)
        {
            out_gap_info[1] = gs;
            out_gap_info[2] = ge;
        } else {
            out_gap_info[1] = gap_start_min;
            out_gap_info[2] = gap_end_max;
        }
        t
    }
}

/// Encodes a [`RecordingBuildInput`] into a valid, 8-byte-aligned `.tlrec` v1 binary buffer.
pub fn encode_tlrec(input: &RecordingBuildInput) -> Result<Vec<u8>, RobotError> {
    if input.duration_ns > MAX_SAFE_TIME_NS {
        return Err(RobotError::new(format!(
            "duration_ns ({}) exceeds safe integer limit ({MAX_SAFE_TIME_NS})",
            input.duration_ns
        )));
    }
    if let Some(ref st) = input.start_time_ns {
        validate_canonical_i64_str(st, "start_time_ns")?;
    }
    if input.time_tables.len() > MAX_TIME_TABLES {
        return Err(RobotError::new(format!(
            "time_tables ({}) exceeds limit ({MAX_TIME_TABLES})",
            input.time_tables.len()
        )));
    }
    if input.joint_tracks.len() > MAX_JOINT_TRACKS {
        return Err(RobotError::new(format!(
            "joint_tracks ({}) exceeds limit ({MAX_JOINT_TRACKS})",
            input.joint_tracks.len()
        )));
    }
    if input.base_pose_tracks.len() > MAX_BASE_TRACKS {
        return Err(RobotError::new(format!(
            "base_pose_tracks ({}) exceeds limit ({MAX_BASE_TRACKS})",
            input.base_pose_tracks.len()
        )));
    }
    if input.object_tracks.len() > MAX_OBJECT_TRACKS {
        return Err(RobotError::new(format!(
            "object_tracks ({}) exceeds limit ({MAX_OBJECT_TRACKS})",
            input.object_tracks.len()
        )));
    }
    if let Some(ref origin) = input.metadata.origin_offset_ros {
        if !origin.iter().all(|v| v.is_finite()) {
            return Err(RobotError::new("origin_offset_ros must be finite"));
        }
    }

    let mut payload: Vec<u8> = Vec::new();
    let mut table_specs = Vec::with_capacity(input.time_tables.len());
    let mut decoded_tables_for_gaps = Vec::with_capacity(input.time_tables.len());
    let mut decoded_value_budget: usize = 0;

    for (ti, tt) in input.time_tables.iter().enumerate() {
        if tt.timestamps_ns.is_empty() || tt.timestamps_ns.len() > MAX_SAMPLES_PER_TABLE {
            return Err(RobotError::new(format!(
                "time_tables[{ti}] sample count ({}) must be in 1..={MAX_SAMPLES_PER_TABLE}",
                tt.timestamps_ns.len()
            )));
        }
        if tt.interior_gaps.len() > MAX_GAPS_PER_TABLE {
            return Err(RobotError::new(format!(
                "time_tables[{ti}].interior_gaps ({}) exceeds limit ({MAX_GAPS_PER_TABLE})",
                tt.interior_gaps.len()
            )));
        }
        decoded_value_budget = decoded_value_budget
            .checked_add(tt.timestamps_ns.len())
            .filter(|&v| v <= MAX_TOTAL_DECODED_VALUES)
            .ok_or_else(|| {
                RobotError::new(format!(
                    "encoded TLRC total decoded values exceeds limit ({MAX_TOTAL_DECODED_VALUES})"
                ))
            })?;
        pad_to_8(&mut payload, 0);
        let byte_offset = payload.len();
        let mut prev: Option<u64> = None;
        for &ts in &tt.timestamps_ns {
            if ts > input.duration_ns {
                return Err(RobotError::new(format!(
                    "time_tables[{ti}] timestamp {ts} exceeds duration_ns ({})",
                    input.duration_ns
                )));
            }
            if let Some(p) = prev {
                if ts <= p {
                    return Err(RobotError::new(format!(
                        "time_tables[{ti}] timestamps must be strictly increasing ({p} -> {ts})"
                    )));
                }
            }
            prev = Some(ts);
            payload.extend_from_slice(&ts.to_le_bytes());
        }

        let mut gap_after = vec![false; tt.timestamps_ns.len()];
        let mut sorted_gaps = tt.interior_gaps.clone();
        sorted_gaps.sort_unstable();
        sorted_gaps.dedup();
        for &[a, b] in &sorted_gaps {
            let Ok(lo) = tt.timestamps_ns.binary_search(&a) else {
                return Err(RobotError::new(format!(
                    "time_tables[{ti}] interior gap [{a}, {b}] start does not match a sample"
                )));
            };
            if lo + 1 >= tt.timestamps_ns.len() || tt.timestamps_ns[lo + 1] != b {
                return Err(RobotError::new(format!(
                    "time_tables[{ti}] interior gap [{a}, {b}] must span adjacent samples"
                )));
            }
            gap_after[lo] = true;
        }
        let full_gaps = collect_table_gaps(&tt.timestamps_ns, &gap_after, input.duration_ns);
        table_specs.push(TimeTableSpec {
            count: tt.timestamps_ns.len(),
            byte_offset,
            gaps: sorted_gaps,
        });
        decoded_tables_for_gaps.push(DecodedTimeTable {
            timestamps_ns: tt.timestamps_ns.clone(),
            gap_after,
            gaps: full_gaps,
        });
    }

    let mut joint_specs = Vec::with_capacity(input.joint_tracks.len());
    let mut track_table_indices =
        Vec::with_capacity(input.joint_tracks.len() + input.base_pose_tracks.len());
    let mut seen_jids: HashSet<String> = HashSet::new();

    for (ji, jt) in input.joint_tracks.iter().enumerate() {
        let jid = jt.joint_id.trim();
        if jid.is_empty() {
            return Err(RobotError::new(format!("joint_tracks[{ji}].joint_id must be non-empty")));
        }
        if !seen_jids.insert(jid.to_string()) {
            return Err(RobotError::new(format!("duplicate joint_id `{jid}`")));
        }
        let tt = input.time_tables.get(jt.time_table).ok_or_else(|| {
            RobotError::new(format!(
                "joint_tracks[{ji}] time_table {} out of bounds",
                jt.time_table
            ))
        })?;
        if jt.values.len() != tt.timestamps_ns.len() {
            return Err(RobotError::new(format!(
                "joint_tracks[{ji}] (`{jid}`) value count ({}) != time_table count ({})",
                jt.values.len(),
                tt.timestamps_ns.len()
            )));
        }
        decoded_value_budget = decoded_value_budget
            .checked_add(jt.values.len())
            .filter(|&v| v <= MAX_TOTAL_DECODED_VALUES)
            .ok_or_else(|| {
                RobotError::new(format!(
                    "encoded TLRC total decoded values exceeds limit ({MAX_TOTAL_DECODED_VALUES})"
                ))
            })?;
        pad_to_8(&mut payload, 0);
        let byte_offset = payload.len();
        for (si, &v) in jt.values.iter().enumerate() {
            if !v.is_finite() {
                return Err(RobotError::new(format!(
                    "joint_tracks[{ji}] (`{jid}`) sample {si} is non-finite"
                )));
            }
            match jt.value_type {
                ValueType::F32 => {
                    let f = v as f32;
                    if !f.is_finite() {
                        return Err(RobotError::new(format!(
                            "joint_tracks[{ji}] (`{jid}`) sample {si} overflows f32"
                        )));
                    }
                    payload.extend_from_slice(&f.to_le_bytes());
                }
                ValueType::F64 => payload.extend_from_slice(&v.to_le_bytes()),
            }
        }
        joint_specs.push(JointTrackSpec {
            joint_id: jid.to_string(),
            time_table: jt.time_table,
            interpolation: jt.interpolation,
            value_type: jt.value_type,
            byte_offset,
        });
        track_table_indices.push(jt.time_table);
    }

    let mut base_specs = Vec::with_capacity(input.base_pose_tracks.len());
    let mut seen_rids: HashSet<String> = HashSet::new();

    for (bi, bt) in input.base_pose_tracks.iter().enumerate() {
        let rid = bt.robot_id.trim();
        if rid.is_empty() {
            return Err(RobotError::new(format!(
                "base_pose_tracks[{bi}].robot_id must be non-empty"
            )));
        }
        if !seen_rids.insert(rid.to_string()) {
            return Err(RobotError::new(format!("duplicate base_pose_track robot_id `{rid}`")));
        }
        let tt = input.time_tables.get(bt.time_table).ok_or_else(|| {
            RobotError::new(format!(
                "base_pose_tracks[{bi}] time_table {} out of bounds",
                bt.time_table
            ))
        })?;
        if bt.poses.len() != tt.timestamps_ns.len() {
            return Err(RobotError::new(format!(
                "base_pose_tracks[{bi}] (`{rid}`) pose count ({}) != time_table count ({})",
                bt.poses.len(),
                tt.timestamps_ns.len()
            )));
        }
        let pose_vals = bt.poses.len().checked_mul(7).ok_or_else(|| {
            RobotError::new(format!("base_pose_tracks[{bi}] value count overflow"))
        })?;
        decoded_value_budget = decoded_value_budget
            .checked_add(pose_vals)
            .filter(|&v| v <= MAX_TOTAL_DECODED_VALUES)
            .ok_or_else(|| {
                RobotError::new(format!(
                    "encoded TLRC total decoded values exceeds limit ({MAX_TOTAL_DECODED_VALUES})"
                ))
            })?;
        pad_to_8(&mut payload, 0);
        let byte_offset = payload.len();
        for (si, pose) in bt.poses.iter().enumerate() {
            if !pose.translation.iter().all(|v| v.is_finite())
                || !pose.rotation.iter().all(|v| v.is_finite())
            {
                return Err(RobotError::new(format!(
                    "base_pose_tracks[{bi}] (`{rid}`) sample {si} is non-finite"
                )));
            }
            let q = pose.rotation;
            let q_len = (q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]).sqrt();
            if !q_len.is_finite() || q_len <= 1e-12 {
                return Err(RobotError::new(format!(
                    "base_pose_tracks[{bi}] (`{rid}`) sample {si} has zero-length quaternion"
                )));
            }
            let qn = [q[0] / q_len, q[1] / q_len, q[2] / q_len, q[3] / q_len];
            for v in pose.translation {
                payload.extend_from_slice(&v.to_le_bytes());
            }
            for v in qn {
                payload.extend_from_slice(&v.to_le_bytes());
            }
        }
        base_specs.push(BasePoseTrackSpec {
            robot_id: rid.to_string(),
            frame: "ros-rep103".to_string(),
            time_table: bt.time_table,
            interpolation: bt.interpolation,
            byte_offset,
        });
        track_table_indices.push(bt.time_table);
    }

    let mut object_specs = Vec::with_capacity(input.object_tracks.len());
    let mut seen_oids: HashSet<String> = HashSet::new();

    for (oi, ot) in input.object_tracks.iter().enumerate() {
        let nid = ot.node_id.trim();
        if nid.is_empty() {
            return Err(RobotError::new(format!("object_tracks[{oi}].node_id must be non-empty")));
        }
        if !seen_oids.insert(nid.to_string()) {
            return Err(RobotError::new(format!("duplicate object_track node_id `{nid}`")));
        }
        let tt = input.time_tables.get(ot.time_table).ok_or_else(|| {
            RobotError::new(format!(
                "object_tracks[{oi}] time_table {} out of bounds",
                ot.time_table
            ))
        })?;
        if ot.poses.len() != tt.timestamps_ns.len() {
            return Err(RobotError::new(format!(
                "object_tracks[{oi}] (`{nid}`) pose count ({}) != time_table count ({})",
                ot.poses.len(),
                tt.timestamps_ns.len()
            )));
        }
        let pose_vals =
            ot.poses.len().checked_mul(7).ok_or_else(|| {
                RobotError::new(format!("object_tracks[{oi}] value count overflow"))
            })?;
        decoded_value_budget = decoded_value_budget
            .checked_add(pose_vals)
            .filter(|&v| v <= MAX_TOTAL_DECODED_VALUES)
            .ok_or_else(|| {
                RobotError::new(format!(
                    "encoded TLRC total decoded values exceeds limit ({MAX_TOTAL_DECODED_VALUES})"
                ))
            })?;
        pad_to_8(&mut payload, 0);
        let byte_offset = payload.len();
        for (si, pose) in ot.poses.iter().enumerate() {
            if !pose.translation.iter().all(|v| v.is_finite())
                || !pose.rotation.iter().all(|v| v.is_finite())
            {
                return Err(RobotError::new(format!(
                    "object_tracks[{oi}] (`{nid}`) sample {si} is non-finite"
                )));
            }
            let q = pose.rotation;
            let q_len = (q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]).sqrt();
            if !q_len.is_finite() || q_len <= 1e-12 {
                return Err(RobotError::new(format!(
                    "object_tracks[{oi}] (`{nid}`) sample {si} has zero-length quaternion"
                )));
            }
            let qn = [q[0] / q_len, q[1] / q_len, q[2] / q_len, q[3] / q_len];
            for v in pose.translation {
                payload.extend_from_slice(&v.to_le_bytes());
            }
            for v in qn {
                payload.extend_from_slice(&v.to_le_bytes());
            }
        }
        object_specs.push(ObjectTrackSpec {
            node_id: nid.to_string(),
            frame: ot.frame,
            time_table: ot.time_table,
            interpolation: ot.interpolation,
            byte_offset,
        });
        track_table_indices.push(ot.time_table);
    }

    pad_to_8(&mut payload, 0);

    let timeline_gaps = merge_timeline_gaps(&decoded_tables_for_gaps, &track_table_indices);
    let header = RecordingHeader {
        version: TLREC_SCHEMA_VERSION,
        source_format: input.source_format.clone(),
        start_time_ns: input.start_time_ns.clone(),
        duration_ns: input.duration_ns,
        metadata: input.metadata.clone(),
        time_tables: table_specs,
        joint_tracks: joint_specs,
        base_pose_tracks: base_specs,
        object_tracks: object_specs,
        timeline_gaps,
    };

    let mut header_bytes = serde_json::to_vec(&header)
        .map_err(|e| RobotError::new(format!("failed to serialize TLRC header: {e}")))?;
    pad_to_8(&mut header_bytes, b' ');

    if header_bytes.len() > MAX_HEADER_BYTES {
        return Err(RobotError::new(format!(
            "encoded TLRC header ({} bytes) exceeds limit ({MAX_HEADER_BYTES})",
            header_bytes.len()
        )));
    }
    let total_len = TLREC_HEADER_BYTES
        .checked_add(header_bytes.len())
        .and_then(|v| v.checked_add(payload.len()))
        .ok_or_else(|| RobotError::new("encoded TLRC size overflow"))?;
    if total_len > MAX_RECORDING_BYTES {
        return Err(RobotError::new(format!(
            "encoded TLRC ({total_len} bytes) exceeds limit ({MAX_RECORDING_BYTES})"
        )));
    }

    let mut out = Vec::with_capacity(total_len);
    out.extend_from_slice(TLREC_MAGIC);
    out.extend_from_slice(&TLREC_VERSION.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&(header_bytes.len() as u32).to_le_bytes());
    out.extend_from_slice(&(payload.len() as u32).to_le_bytes());
    out.extend_from_slice(&header_bytes);
    out.extend_from_slice(&payload);
    Ok(out)
}

/// Embeds a validated `.tlrec` recording inside a binary GLB 2.0 container's BIN chunk as an
/// 8-byte-aligned `bufferView`, referenced by `scenes[active].extras.threeLive.robotics.recording`.
pub fn embed_tlrec_into_glb(glb: &[u8], tlrec: &[u8]) -> Result<Vec<u8>, RobotError> {
    // Validate both inputs upfront so callers never emit a corrupt combined GLB.
    let _ = RobotModel::from_bytes(glb)?;
    let _ = RobotRecording::from_bytes(tlrec)?;

    let (json_str, existing_bin) = extract_glb_chunks(glb)?;
    let mut root: Value = serde_json::from_str(json_str)
        .map_err(|e| RobotError::new(format!("invalid glTF JSON: {e}")))?;
    let root_obj =
        root.as_object_mut().ok_or_else(|| RobotError::new("glTF JSON root must be an object"))?;

    // 1. Append `.tlrec` to the BIN chunk at an 8-byte-aligned offset.
    let mut bin: Vec<u8> = existing_bin.map(|b| b.to_vec()).unwrap_or_default();
    pad_to_8(&mut bin, 0);
    let rec_offset = bin.len();
    bin.extend_from_slice(tlrec);
    pad_to_8(&mut bin, 0);

    // 2. Update `buffers[0].byteLength` (treating JSON `null` as absent; guarding missing BIN).
    let buffers = ensure_json_array(root_obj, "buffers", "glTF `buffers`")?;
    if buffers.is_empty() {
        buffers.push(json!({ "byteLength": bin.len() }));
    } else if let Some(b0) = buffers[0].as_object_mut() {
        if b0.contains_key("uri") {
            return Err(RobotError::new(
                "cannot embed recording into a GLB whose buffers[0] uses an external URI",
            ));
        }
        if existing_bin.is_none() && b0.get("byteLength").and_then(Value::as_u64).unwrap_or(0) > 0 {
            return Err(RobotError::new(
                "cannot embed recording into a GLB declaring non-empty buffers[0] without a BIN chunk",
            ));
        }
        b0.insert("byteLength".to_string(), json!(bin.len()));
    } else {
        return Err(RobotError::new("glTF buffers[0] must be an object"));
    }

    // 3. Append a `bufferViews` entry pointing to the embedded `.tlrec` bytes.
    let bvs = ensure_json_array(root_obj, "bufferViews", "glTF `bufferViews`")?;
    let bv_idx = bvs.len();
    bvs.push(json!({
        "buffer": 0,
        "byteOffset": rec_offset,
        "byteLength": tlrec.len(),
    }));

    // 4. Ensure an active scene exists and record `extras.threeLive.robotics.recording`.
    let node_count = root_obj.get("nodes").and_then(Value::as_array).map(|a| a.len()).unwrap_or(0);
    let has_scenes =
        root_obj.get("scenes").and_then(Value::as_array).is_some_and(|a| !a.is_empty());
    let active_scene_idx = if !has_scenes {
        // Compute root nodes for the synthetic scene 0 so we don't hide existing hierarchy.
        let mut has_parent = vec![false; node_count];
        if let Some(nodes) = root_obj.get("nodes").and_then(Value::as_array) {
            for n in nodes {
                if let Some(ch) = n.get("children").and_then(Value::as_array) {
                    for c in ch {
                        if let Some(ci) = c.as_u64().and_then(|x| usize::try_from(x).ok()) {
                            if ci < node_count {
                                has_parent[ci] = true;
                            }
                        }
                    }
                }
            }
        }
        let roots: Vec<usize> = (0..node_count).filter(|&i| !has_parent[i]).collect();
        root_obj.insert("scene".to_string(), json!(0));
        root_obj.insert("scenes".to_string(), json!([{ "nodes": roots }]));
        0usize
    } else {
        match root_obj.get("scene") {
            None | Some(Value::Null) => 0usize,
            Some(v) => v
                .as_u64()
                .and_then(|x| usize::try_from(x).ok())
                .ok_or_else(|| RobotError::new("invalid glTF `scene` index"))?,
        }
    };

    let scenes = root_obj
        .get_mut("scenes")
        .and_then(Value::as_array_mut)
        .ok_or_else(|| RobotError::new("glTF `scenes` must be an array"))?;
    let scene_obj = scenes
        .get_mut(active_scene_idx)
        .and_then(Value::as_object_mut)
        .ok_or_else(|| RobotError::new(format!("glTF scenes[{active_scene_idx}] missing")))?;
    let extras = ensure_json_object(scene_obj, "extras", "scene.extras")?;
    let tl = ensure_json_object(extras, "threeLive", "scene.extras.threeLive")?;
    let rob = ensure_json_object(tl, "robotics", "scene.extras.threeLive.robotics")?;
    rob.insert(
        "recording".to_string(),
        json!({
            "version": TLREC_SCHEMA_VERSION,
            "bufferView": bv_idx,
            "byteLength": tlrec.len(),
        }),
    );

    // 5. Serialize back to GLB 2.0, padding JSON so `json_bytes.len() % 8 == 4` (giving exact
    //    8-byte alignment of `bin[0]` and `bin[rec_offset]` from GLB byte 0, while remaining
    //    4-byte aligned per glTF 2.0 §4.4).
    let mut json_bytes = serde_json::to_vec(&root)
        .map_err(|e| RobotError::new(format!("failed to serialize glTF JSON: {e}")))?;
    while json_bytes.len() % 8 != 4 {
        json_bytes.push(b' ');
    }
    if json_bytes.len() > MAX_GLTF_JSON_BYTES {
        return Err(RobotError::new(format!(
            "embedded GLB JSON chunk ({} bytes) exceeds limit ({MAX_GLTF_JSON_BYTES} bytes)",
            json_bytes.len()
        )));
    }
    let total_len_usize = 20usize
        .checked_add(json_bytes.len())
        .and_then(|v| v.checked_add(8))
        .and_then(|v| v.checked_add(bin.len()))
        .ok_or_else(|| RobotError::new("embedded GLB size overflow"))?;
    let total_len = u32::try_from(total_len_usize)
        .map_err(|_| RobotError::new("embedded GLB exceeds 4 GiB GLB v2 container limit"))?;

    let mut out = Vec::with_capacity(total_len_usize);
    out.extend_from_slice(GLB_MAGIC);
    out.extend_from_slice(&2u32.to_le_bytes());
    out.extend_from_slice(&total_len.to_le_bytes());
    out.extend_from_slice(&(json_bytes.len() as u32).to_le_bytes());
    out.extend_from_slice(&GLB_CHUNK_JSON.to_le_bytes());
    out.extend_from_slice(&json_bytes);
    out.extend_from_slice(&(bin.len() as u32).to_le_bytes());
    out.extend_from_slice(&GLB_CHUNK_BIN.to_le_bytes());
    out.extend_from_slice(&bin);
    Ok(out)
}

fn pad_to_8(buf: &mut Vec<u8>, byte: u8) {
    while !buf.len().is_multiple_of(8) {
        buf.push(byte);
    }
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

fn validate_canonical_i64_str(s: &str, field: &str) -> Result<(), RobotError> {
    if s.is_empty() {
        return Err(RobotError::new(format!("{field} must be a non-empty decimal integer string")));
    }
    let digits = s.strip_prefix('-').unwrap_or(s);
    if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return Err(RobotError::new(format!(
            "{field} `{s}` must be a canonical decimal i64 string"
        )));
    }
    if s.parse::<i64>().is_err() {
        return Err(RobotError::new(format!("{field} `{s}` overflows signed 64-bit integer")));
    }
    Ok(())
}

fn ensure_json_array<'a>(
    obj: &'a mut serde_json::Map<String, Value>,
    key: &str,
    label: &str,
) -> Result<&'a mut Vec<Value>, RobotError> {
    if obj.get(key).is_none_or(Value::is_null) {
        obj.insert(key.to_string(), json!([]));
    }
    obj.get_mut(key)
        .and_then(Value::as_array_mut)
        .ok_or_else(|| RobotError::new(format!("{label} must be an array")))
}

fn ensure_json_object<'a>(
    obj: &'a mut serde_json::Map<String, Value>,
    key: &str,
    label: &str,
) -> Result<&'a mut serde_json::Map<String, Value>, RobotError> {
    if obj.get(key).is_none_or(Value::is_null) {
        obj.insert(key.to_string(), json!({}));
    }
    obj.get_mut(key)
        .and_then(Value::as_object_mut)
        .ok_or_else(|| RobotError::new(format!("{label} must be an object")))
}

fn find_active_timeline_gap(
    gaps: &[TimelineGap],
    t: u64,
    duration_ns: u64,
    overall: ReplayOverallStatus,
) -> Option<(u64, u64)> {
    if gaps.is_empty() {
        return None;
    }
    let desired_kind = match overall {
        ReplayOverallStatus::PartialGap => TimelineGapKind::Partial,
        ReplayOverallStatus::AllGap | ReplayOverallStatus::NoData => TimelineGapKind::All,
        ReplayOverallStatus::Valid => return None,
    };
    // First index whose `end_ns >= t` (disjoint sorted intervals).
    let idx = gaps.partition_point(|g| g.end_ns < t);
    // 1. Strict interior match (`start < t < end`) is always unique.
    if let Some(g) = gaps.get(idx) {
        if g.start_ns < t && t < g.end_ns {
            return Some((g.start_ns, g.end_ns));
        }
    }
    // 2. Leading boundary `t == 0`.
    if t == 0 {
        if let Some(g) = gaps.first() {
            if g.start_ns == 0 {
                return Some((g.start_ns, g.end_ns));
            }
        }
    }
    // 3. Trailing boundary `t == duration_ns`.
    if t == duration_ns {
        if let Some(g) = gaps.last() {
            if g.end_ns == duration_ns {
                return Some((g.start_ns, g.end_ns));
            }
        }
    }
    // 4. Touching boundary between adjacent gaps of differing kind (e.g. Partial -> All).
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

fn merge_timeline_gaps(
    time_tables: &[DecodedTimeTable],
    track_table_indices: &[usize],
) -> Vec<TimelineGap> {
    let total_tracks = track_table_indices.len();
    if total_tracks == 0 {
        return Vec::new();
    }
    // Accumulate multiplicity per unique time table so shared tables scale as O(unique table gaps)
    // instead of O(tracks * gaps), preventing OOM amplification on crafted shared-table files.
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
    // Sort ends (`-w`) before starts (`+w`) at identical timestamps so we detect when active count
    // momentarily hits 0 across an exact valid sample point (preventing coalescing touching gaps).
    events.sort_unstable_by_key(|&(t, delta)| (t, delta));

    let mut merged: Vec<TimelineGap> = Vec::new();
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
                    TimelineGapKind::All
                } else {
                    TimelineGapKind::Partial
                };
                if !hit_zero {
                    if let Some(last) = merged.last_mut() {
                        if last.end_ns == t && last.kind == kind {
                            last.end_ns = next_t;
                            continue;
                        }
                    }
                }
                merged.push(TimelineGap { start_ns: t, end_ns: next_t, kind });
            }
        }
    }
    merged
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

#[inline]
fn byte_to_track_status(b: u8) -> TrackStatus {
    match b {
        0 => TrackStatus::Valid,
        1 => TrackStatus::Gap,
        2 => TrackStatus::NoData,
        _ => TrackStatus::Untracked,
    }
}

enum Bracket {
    LeadingGap(u64, u64),
    Exact(usize),
    TrailingGap(usize, u64, u64),
    InteriorGap(usize, u64, u64),
    Interpolate(usize, usize, f64),
}

#[inline]
fn locate_bracket(table: &DecodedTimeTable, t: u64, duration_ns: u64) -> Bracket {
    let ts = &table.timestamps_ns;
    let hi = ts.partition_point(|&x| x <= t);
    if hi == 0 {
        return Bracket::LeadingGap(0, ts[0]);
    }
    let lo = hi - 1;
    if ts[lo] == t {
        return Bracket::Exact(lo);
    }
    if hi == ts.len() {
        return Bracket::TrailingGap(lo, ts[lo], duration_ns);
    }
    if table.gap_after[lo] {
        return Bracket::InteriorGap(lo, ts[lo], ts[hi]);
    }
    let span = (ts[hi] - ts[lo]) as f64;
    let alpha = ((t - ts[lo]) as f64) / span;
    Bracket::Interpolate(lo, hi, alpha)
}

#[inline]
fn sample_scalar_track(
    table: &DecodedTimeTable,
    values: &[f64],
    interpolation: TrackInterpolation,
    t: u64,
    duration_ns: u64,
    default_value: f64,
) -> (f64, TrackStatus, Option<(u64, u64)>) {
    match locate_bracket(table, t, duration_ns) {
        Bracket::LeadingGap(s, e) => (default_value, TrackStatus::NoData, Some((s, e))),
        Bracket::Exact(idx) => (values[idx], TrackStatus::Valid, None),
        Bracket::TrailingGap(lo, s, e) | Bracket::InteriorGap(lo, s, e) => {
            (values[lo], TrackStatus::Gap, Some((s, e)))
        }
        Bracket::Interpolate(lo, hi, alpha) => {
            let v = match interpolation {
                TrackInterpolation::Step => values[lo],
                TrackInterpolation::Linear => lerp_f64(values[lo], values[hi], alpha),
            };
            (v, TrackStatus::Valid, None)
        }
    }
}

#[inline]
fn sample_pose_track(
    table: &DecodedTimeTable,
    poses: &[LocalTrs],
    interpolation: TrackInterpolation,
    t: u64,
    duration_ns: u64,
) -> (LocalTrs, TrackStatus, Option<(u64, u64)>) {
    match locate_bracket(table, t, duration_ns) {
        Bracket::LeadingGap(s, e) => (LocalTrs::IDENTITY, TrackStatus::NoData, Some((s, e))),
        Bracket::Exact(idx) => (poses[idx], TrackStatus::Valid, None),
        Bracket::TrailingGap(lo, s, e) | Bracket::InteriorGap(lo, s, e) => {
            (poses[lo], TrackStatus::Gap, Some((s, e)))
        }
        Bracket::Interpolate(lo, hi, alpha) => {
            let pose = match interpolation {
                TrackInterpolation::Step => poses[lo],
                TrackInterpolation::Linear => {
                    let a = poses[lo];
                    let b = poses[hi];
                    LocalTrs {
                        translation: [
                            lerp_f64(a.translation[0], b.translation[0], alpha),
                            lerp_f64(a.translation[1], b.translation[1], alpha),
                            lerp_f64(a.translation[2], b.translation[2], alpha),
                        ],
                        rotation: slerp_shortest_arc(a.rotation, b.rotation, alpha),
                    }
                }
            };
            (pose, TrackStatus::Valid, None)
        }
    }
}

/// Shortest-arc spherical linear interpolation (`f64`) between two unit quaternions `[x, y, z, w]`.
#[inline]
pub fn slerp_shortest_arc(a: [f64; 4], b: [f64; 4], alpha: f64) -> [f64; 4] {
    let mut dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
    let mut b_adj = b;
    if dot < 0.0 {
        dot = -dot;
        b_adj = [-b[0], -b[1], -b[2], -b[3]];
    }
    if dot > 0.999_999_99 {
        return quat_normalize([
            a[0] + (b_adj[0] - a[0]) * alpha,
            a[1] + (b_adj[1] - a[1]) * alpha,
            a[2] + (b_adj[2] - a[2]) * alpha,
            a[3] + (b_adj[3] - a[3]) * alpha,
        ]);
    }
    let theta = dot.clamp(-1.0, 1.0).acos();
    let sin_theta = theta.sin();
    let wa = ((1.0 - alpha) * theta).sin() / sin_theta;
    let wb = (alpha * theta).sin() / sin_theta;
    quat_normalize([
        wa * a[0] + wb * b_adj[0],
        wa * a[1] + wb * b_adj[1],
        wa * a[2] + wb * b_adj[2],
        wa * a[3] + wb * b_adj[3],
    ])
}
