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

//! Inspection helpers for robot GLB (`threeLive.robotics` v1) and `.tlrec` v1 binary recordings.

use crate::mcap::{check_not_sqlite_bag, list_mcap_episodes_in_dir, read_mcap_summary, MCAP_MAGIC};
use serde::Serialize;
use std::fs::{self, File};
use std::io::Read;
use std::path::Path;
use three_live_robotics::{
    extract_embedded_recording_from_glb, BoundRecording, MimicSpec, RecordingExtraMetadata,
    RobotModel, RobotRecording, TimelineGap, TLREC_MAGIC, TLREC_SCHEMA_VERSION,
};

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectedRobotRoot {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_format: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_frame: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectedJoint {
    pub id: String,
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lower: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub upper: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mimic: Option<MimicSpec>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectedRecordingTrack {
    pub id: String,
    pub sample_count: usize,
    pub gap_count: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectedRecording {
    pub format: &'static str,
    pub schema_version: u32,
    pub source_format: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub start_time_ns: Option<String>,
    pub duration_ns: u64,
    pub duration_sec: f64,
    pub time_table_count: usize,
    pub joint_tracks: Vec<InspectedRecordingTrack>,
    pub base_pose_tracks: Vec<InspectedRecordingTrack>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub object_tracks: Vec<InspectedRecordingTrack>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub timeline_gaps: Option<Vec<TimelineGap>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub matched_joint_count: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unmatched_joint_ids: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub metadata: Option<RecordingExtraMetadata>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectedRobot {
    pub robots: Vec<InspectedRobotRoot>,
    pub joints: Vec<InspectedJoint>,
    pub links: Vec<String>,
    pub frames: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub embedded_recording: Option<InspectedRecording>,
}

/// Extracts a summary of `threeLive.robotics` metadata (and optional embedded `.tlrec`) from a binary GLB 2.0 buffer.
pub fn inspect_robot_glb(glb: &[u8]) -> Result<InspectedRobot, String> {
    let model = RobotModel::from_bytes(glb).map_err(|e| e.to_string())?;
    let meta = model.metadata();

    let robots = meta
        .robots
        .iter()
        .map(|r| InspectedRobotRoot {
            id: r.id.clone(),
            source_format: r.source_format.clone(),
            source_frame: r.source_frame.clone(),
        })
        .collect();

    let joints = meta
        .joints
        .iter()
        .map(|j| {
            let kind = serde_json::to_value(j.kind)
                .ok()
                .and_then(|v| v.as_str().map(str::to_string))
                .unwrap_or_else(|| "unknown".to_string());
            InspectedJoint {
                id: j.id.clone(),
                kind,
                lower: j.lower,
                upper: j.upper,
                mimic: j.mimic.clone(),
            }
        })
        .collect();

    let links = meta.links.iter().map(|l| l.semantic_id.clone()).collect();
    let frames = meta.frames.iter().map(|f| f.id.clone()).collect();

    let embedded_recording = match extract_embedded_recording_from_glb(glb) {
        Ok(Some(rec_bytes)) => {
            let rec = RobotRecording::from_bytes(rec_bytes).map_err(|e| e.to_string())?;
            let bound = BoundRecording::bind(rec.clone(), &model, 0).map_err(|e| e.to_string())?;
            let bmeta = bound.metadata();
            let gaps = if bmeta.timeline_gaps.is_empty() {
                None
            } else {
                Some(bmeta.timeline_gaps.clone())
            };
            let unmatched = if bmeta.unmatched_joint_ids.is_empty() {
                None
            } else {
                Some(bmeta.unmatched_joint_ids.clone())
            };
            Some(summarize_recording(&rec, gaps, Some(bmeta.bound_joint_indices.len()), unmatched))
        }
        Ok(None) => None,
        Err(e) => return Err(format!("invalid embedded recording in GLB: {e}")),
    };

    Ok(InspectedRobot { robots, joints, links, frames, embedded_recording })
}

/// Extracts a summary of a standalone `.tlrec` v1 binary recording.
pub fn inspect_tlrec(bytes: &[u8]) -> Result<InspectedRecording, String> {
    let rec = RobotRecording::from_bytes(bytes).map_err(|e| e.to_string())?;
    let gaps = if rec.timeline_gaps.is_empty() { None } else { Some(rec.timeline_gaps.clone()) };
    Ok(summarize_recording(&rec, gaps, None, None))
}

fn summarize_recording(
    rec: &RobotRecording,
    timeline_gaps: Option<Vec<TimelineGap>>,
    matched_joint_count: Option<usize>,
    unmatched_joint_ids: Option<Vec<String>>,
) -> InspectedRecording {
    let tables = &rec.time_tables;
    let joint_tracks = rec
        .joint_tracks
        .iter()
        .map(|t| InspectedRecordingTrack {
            id: t.joint_id.clone(),
            sample_count: t.values.len(),
            gap_count: tables.get(t.time_table).map_or(0, |tt| tt.gaps.len()),
        })
        .collect();
    let base_pose_tracks = rec
        .base_pose_tracks
        .iter()
        .map(|t| InspectedRecordingTrack {
            id: t.robot_id.clone(),
            sample_count: t.poses.len(),
            gap_count: tables.get(t.time_table).map_or(0, |tt| tt.gaps.len()),
        })
        .collect();
    let object_tracks = rec
        .object_tracks
        .iter()
        .map(|t| InspectedRecordingTrack {
            id: t.node_id.clone(),
            sample_count: t.poses.len(),
            gap_count: tables.get(t.time_table).map_or(0, |tt| tt.gaps.len()),
        })
        .collect();

    let has_meta = rec.metadata.task_id.is_some()
        || rec.metadata.task_instruction.is_some()
        || rec.metadata.fixed_frame.is_some()
        || rec.metadata.origin_offset_ros.is_some();
    let metadata = if has_meta { Some(rec.metadata.clone()) } else { None };
    InspectedRecording {
        format: "tlrec",
        schema_version: TLREC_SCHEMA_VERSION,
        source_format: rec.source_format.clone(),
        start_time_ns: rec.start_time_ns.clone(),
        duration_ns: rec.duration_ns,
        duration_sec: rec.duration_ns as f64 / 1e9,
        time_table_count: tables.len(),
        joint_tracks,
        base_pose_tracks,
        object_tracks,
        timeline_gaps,
        matched_joint_count,
        unmatched_joint_ids,
        metadata,
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectedMcapTopic {
    pub channel_id: u16,
    pub topic: String,
    pub message_encoding: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub schema: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message_count: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectedMcap {
    pub format: &'static str,
    pub profile: String,
    pub library: String,
    pub has_summary: bool,
    pub chunk_count: usize,
    pub compressions: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message_count: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duration_ns: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duration_sec: Option<f64>,
    pub topics: Vec<InspectedMcapTopic>,
}

/// Inspects an MCAP file on disk via its Summary section (constant memory on multi-GB files).
pub fn inspect_mcap_path(path: &Path) -> Result<InspectedMcap, String> {
    let summary = read_mcap_summary(path)?;
    let topics = summary
        .channels
        .values()
        .map(|ch| {
            let schema = summary.schemas.get(&ch.schema_id).map(|s| s.name.clone());
            let message_count = summary
                .statistics
                .as_ref()
                .and_then(|st| st.channel_message_counts.get(&ch.id).copied());
            InspectedMcapTopic {
                channel_id: ch.id,
                topic: ch.topic.clone(),
                message_encoding: ch.message_encoding.clone(),
                schema,
                message_count,
            }
        })
        .collect();

    let (message_count, duration_ns, duration_sec, chunk_count) =
        if let Some(ref st) = summary.statistics {
            let dur = if st.message_count > 0 && st.message_end_time >= st.message_start_time {
                Some(st.message_end_time - st.message_start_time)
            } else {
                Some(0)
            };
            (
                Some(st.message_count),
                dur,
                dur.map(|d| d as f64 / 1e9),
                if summary.chunk_indexes.is_empty() {
                    st.chunk_count as usize
                } else {
                    summary.chunk_indexes.len()
                },
            )
        } else {
            (None, None, None, summary.chunk_indexes.len())
        };

    Ok(InspectedMcap {
        format: "mcap",
        profile: summary.profile,
        library: summary.library,
        has_summary: summary.has_summary,
        chunk_count,
        compressions: summary.compressions,
        message_count,
        duration_ns,
        duration_sec,
        topics,
    })
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectedMcapEpisode {
    pub episode_id: String,
    pub shard_count: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub first_shard: Option<InspectedMcap>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectedMcapDirectory {
    pub format: &'static str,
    pub episodes: Vec<InspectedMcapEpisode>,
}

/// Inspects a directory of MCAP files / sharded `safari_sdk` episodes.
pub fn inspect_mcap_dir(path: &Path) -> Result<InspectedMcapDirectory, String> {
    let groups = list_mcap_episodes_in_dir(path)?;
    let mut episodes = Vec::with_capacity(groups.len());
    for (episode_id, shards) in groups {
        match inspect_mcap_path(&shards[0]) {
            Ok(first_shard) => episodes.push(InspectedMcapEpisode {
                episode_id,
                shard_count: shards.len(),
                first_shard: Some(first_shard),
                error: None,
            }),
            Err(err) => episodes.push(InspectedMcapEpisode {
                episode_id,
                shard_count: shards.len(),
                first_shard: None,
                error: Some(err),
            }),
        }
    }
    Ok(InspectedMcapDirectory { format: "mcap-directory", episodes })
}

/// Returns `true` if `path` starts with MCAP v0 magic (or is a `.db3` bag that should be guarded).
pub fn peek_is_mcap_or_sqlite(path: &Path) -> Result<bool, String> {
    check_not_sqlite_bag(path)?;
    let meta =
        fs::metadata(path).map_err(|e| format!("failed to stat \"{}\": {e}", path.display()))?;
    if !meta.is_file() {
        return Err(format!("path \"{}\" is not a regular file", path.display()));
    }
    let mut f =
        File::open(path).map_err(|e| format!("failed to open \"{}\": {e}", path.display()))?;
    if !f.metadata().is_ok_and(|m| m.is_file()) {
        return Err(format!("path \"{}\" is not a regular file", path.display()));
    }
    let mut head = [0u8; 8];
    Ok(f.read_exact(&mut head).is_ok() && &head == MCAP_MAGIC)
}

/// Inspects a GLB 2.0 or `.tlrec` v1 byte buffer by magic header, returning formatted JSON.
pub fn inspect_bytes_to_json(bytes: &[u8]) -> Result<serde_json::Value, String> {
    if bytes.len() >= 4 && &bytes[0..4] == b"glTF" {
        let info = inspect_robot_glb(bytes)?;
        serde_json::to_value(&info).map_err(|e| format!("JSON serialize error: {e}"))
    } else if bytes.len() >= 4 && &bytes[0..4] == TLREC_MAGIC {
        let info = inspect_tlrec(bytes)?;
        serde_json::to_value(&info).map_err(|e| format!("JSON serialize error: {e}"))
    } else {
        Err(
            "unrecognized file format (expected binary GLB 2.0 \"glTF\", .tlrec v1 \"TLRC\", or MCAP v0)"
                .to_string(),
        )
    }
}
