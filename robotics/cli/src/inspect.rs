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

use serde::Serialize;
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
        timeline_gaps,
        matched_joint_count,
        unmatched_joint_ids,
        metadata,
    }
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
        Err("unrecognized file format (expected binary GLB 2.0 \"glTF\" or .tlrec v1 \"TLRC\")"
            .to_string())
    }
}
