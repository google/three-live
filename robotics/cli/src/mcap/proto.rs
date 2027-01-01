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

//! Zero-dependency Protobuf wire decoders for Gemini Robotics SDK (`safari_sdk`) and
//! `tensorflow.Example` messages stored in MCAP (`message_encoding = "protobuf"`).
//!
//! Field tags match the public `google-deepmind/gemini-robotics-sdk` (`safari_sdk/protos/`)
//! and TensorFlow `tensorflow/core/example/{example,feature}.proto` schemas:
//! - `safari_sdk.protos.logging.Session`: `labels` (4), `task_id` (5)
//! - `tensorflow.Example`: `features` (1) -> `map<string, Feature>` (1) ->
//!   `bytes_list` (1, skipped zero-alloc except `task_instruction`), `float_list` (2), `int64_list` (3)
//! - `safari_sdk.protos.Joints`: `positions` (1), `names` (12)
//! - `safari_sdk.protos.JointsTrajectory`: `points` (1), `time_from_previous_nsec` (2),
//!   `start_time_nsec` (4), `joint_names` (5)
//! - `safari_sdk.protos.logging.RobotBase`: `pose` (1 -> `Pose` pos=1, quat=2, source_frame=3), `frame_name` (4)
//! - `safari_sdk.protos.Transform` / `Transforms`: translation (1), rotation (2), source (3), dest (4)

use std::collections::{BTreeMap, HashSet};

const MAX_WIRE_DEPTH: usize = 32;
const MAX_PROTO_FIELD_NUM: u32 = 536_870_911; // Protobuf 29-bit max field number (2^29 - 1)
const MAX_PROTO_SEQ_LEN: usize = 65_536;
const MAX_SESSION_PROPRIO_KEYS: usize = 1024;
const MAX_TF_EXAMPLE_FEATURES: usize = 4096;
const MAX_POSE_VEC_LEN: usize = 16;
const MAX_PROTO_STRING_BYTES: usize = 64 * 1024;
const MAX_TASK_INSTRUCTION_BYTES: usize = 4096;

/// Returns `true` if `schema_name` identifies `safari_sdk.protos.logging.Session`.
pub fn is_safari_session_schema(schema_name: &str) -> bool {
    matches!(schema_name.trim(), "safari_sdk.protos.logging.Session" | "Session")
}

/// Returns `true` if `schema_name` identifies `tensorflow.Example`.
pub fn is_tf_example_schema(schema_name: &str) -> bool {
    matches!(schema_name.trim(), "tensorflow.Example" | "tensorflow.example.Example")
}

/// Returns `true` if `schema_name` identifies `safari_sdk.protos.Joints`.
pub fn is_safari_joints_schema(schema_name: &str) -> bool {
    matches!(schema_name.trim(), "safari_sdk.protos.Joints" | "safari_sdk.protos.logging.Joints")
}

/// Returns `true` if `schema_name` identifies `safari_sdk.protos.JointsTrajectory`.
pub fn is_safari_joints_trajectory_schema(schema_name: &str) -> bool {
    matches!(
        schema_name.trim(),
        "safari_sdk.protos.JointsTrajectory" | "safari_sdk.protos.logging.JointsTrajectory"
    )
}

/// Returns `true` if `schema_name` identifies `safari_sdk.protos.logging.RobotBase`.
pub fn is_safari_robot_base_schema(schema_name: &str) -> bool {
    matches!(
        schema_name.trim(),
        "safari_sdk.protos.logging.RobotBase" | "safari_sdk.protos.RobotBase"
    )
}

/// Returns `true` if `schema_name` identifies `safari_sdk.protos.Transform` or `Transforms`.
pub fn is_safari_transform_schema(schema_name: &str) -> bool {
    matches!(
        schema_name.trim(),
        "safari_sdk.protos.Transform"
            | "safari_sdk.protos.Transforms"
            | "safari_sdk.protos.logging.Transform"
            | "safari_sdk.protos.logging.Transforms"
    )
}

#[derive(Debug, Clone, Default)]
pub struct DecodedSafariSession {
    pub task_id: Option<String>,
    pub task_instruction: Option<String>,
    pub proprioceptive_observation_keys: Vec<String>,
}

#[derive(Debug, Clone, Default)]
pub struct DecodedTfExample {
    /// Numeric (`float_list` / `int64_list`) feature vectors keyed by feature name.
    pub numeric_features: BTreeMap<String, Vec<f64>>,
    /// Extracted `observation/task_instruction` (or legacy `observation/instruction`), if present.
    pub task_instruction: Option<String>,
    /// Number of non-instruction `bytes_list` features skipped zero-alloc (e.g. camera frames).
    pub skipped_bytes_features: usize,
}

#[derive(Debug, Clone, Default)]
pub struct DecodedSafariJoints {
    pub names: Vec<String>,
    pub positions: Vec<f64>,
}

#[derive(Debug, Clone, Default)]
pub struct DecodedSafariJointsTrajectory {
    pub joint_names: Vec<String>,
    pub start_time_nsec: Option<i64>,
    pub time_from_previous_nsec: Vec<i64>,
    pub points: Vec<DecodedSafariJoints>,
}

#[derive(Debug, Clone)]
pub struct DecodedSafariPose {
    pub source_frame_id: String,
    pub frame_name: String,
    pub translation: [f64; 3],
    pub rotation_xyzw: [f64; 4],
}

#[derive(Debug, Clone)]
pub struct DecodedSafariTransform {
    pub source_frame_id: String,
    pub destination_frame_id: String,
    pub translation: [f64; 3],
    pub rotation_xyzw: [f64; 4],
}

// ---------------------------------------------------------------------------
// Low-level bounded Protobuf wire reader (zero external crates)
// ---------------------------------------------------------------------------

struct WireReader<'a> {
    buf: &'a [u8],
    pos: usize,
    depth: usize,
}

impl<'a> WireReader<'a> {
    fn new(buf: &'a [u8], depth: usize) -> Result<Self, String> {
        if depth > MAX_WIRE_DEPTH {
            return Err(format!("protobuf nesting depth exceeds limit ({MAX_WIRE_DEPTH})"));
        }
        Ok(Self { buf, pos: 0, depth })
    }

    #[inline]
    fn is_eof(&self) -> bool {
        self.pos >= self.buf.len()
    }

    #[inline]
    fn read_varint(&mut self) -> Result<u64, String> {
        let mut out = 0u64;
        let mut shift = 0u32;
        for _ in 0..10 {
            if self.pos >= self.buf.len() {
                return Err("unexpected EOF while reading protobuf varint".to_string());
            }
            let b = self.buf[self.pos];
            self.pos += 1;
            if shift == 63 && b > 1 {
                return Err("protobuf varint overflow".to_string());
            }
            out |= u64::from(b & 0x7f) << shift;
            if (b & 0x80) == 0 {
                return Ok(out);
            }
            shift += 7;
        }
        Err("protobuf varint exceeded 10 bytes".to_string())
    }

    #[inline]
    fn read_tag(&mut self) -> Result<(u32, u8), String> {
        let tag = self.read_varint()?;
        let field = u32::try_from(tag >> 3)
            .ok()
            .filter(|&f| (1..=MAX_PROTO_FIELD_NUM).contains(&f))
            .ok_or_else(|| {
                "invalid protobuf field number (must be in 1..=536870911)".to_string()
            })?;
        let wire = (tag & 0x07) as u8;
        Ok((field, wire))
    }

    #[inline]
    fn read_bytes(&mut self, n: usize) -> Result<&'a [u8], String> {
        let end = self
            .pos
            .checked_add(n)
            .filter(|&e| e <= self.buf.len())
            .ok_or_else(|| "unexpected EOF in protobuf message".to_string())?;
        let slice = &self.buf[self.pos..end];
        self.pos = end;
        Ok(slice)
    }

    #[inline]
    fn read_len_delimited(&mut self) -> Result<&'a [u8], String> {
        let len_u64 = self.read_varint()?;
        let len = usize::try_from(len_u64)
            .map_err(|_| "protobuf length-delimited field overflow".to_string())?;
        self.read_bytes(len)
    }

    #[inline]
    fn read_f64(&mut self) -> Result<f64, String> {
        let b = self.read_bytes(8)?;
        Ok(f64::from_le_bytes(b.try_into().expect("8 bytes")))
    }

    #[inline]
    fn read_f32(&mut self) -> Result<f32, String> {
        let b = self.read_bytes(4)?;
        Ok(f32::from_le_bytes(b.try_into().expect("4 bytes")))
    }

    fn read_string_bounded(&mut self, max_bytes: usize) -> Result<String, String> {
        let raw = self.read_len_delimited()?;
        if raw.len() > max_bytes {
            return Err(format!(
                "protobuf string ({} bytes) exceeds limit ({max_bytes})",
                raw.len()
            ));
        }
        std::str::from_utf8(raw)
            .map(str::to_string)
            .map_err(|_| "protobuf string contains invalid UTF-8".to_string())
    }

    /// Skips an unknown/unneeded field zero-alloc (used to skip camera `bytes_list` payloads).
    fn skip_field(&mut self, field: u32, wire: u8) -> Result<(), String> {
        match wire {
            0 => {
                let _ = self.read_varint()?;
                Ok(())
            }
            1 => {
                let _ = self.read_bytes(8)?;
                Ok(())
            }
            2 => {
                let _ = self.read_len_delimited()?;
                Ok(())
            }
            3 => self.skip_group(field),
            5 => {
                let _ = self.read_bytes(4)?;
                Ok(())
            }
            other => Err(format!("unsupported protobuf wire type {other}")),
        }
    }

    fn skip_group(&mut self, start_field: u32) -> Result<(), String> {
        if self.depth >= MAX_WIRE_DEPTH {
            return Err("protobuf group nesting depth exceeded".to_string());
        }
        self.depth += 1;
        loop {
            let (f, wire) = self.read_tag()?;
            if wire == 4 {
                if f != start_field {
                    return Err(format!(
                        "mismatched protobuf END_GROUP field {f} (expected {start_field})"
                    ));
                }
                self.depth -= 1;
                return Ok(());
            }
            self.skip_field(f, wire)?;
        }
    }

    fn read_packed_f64s_capped(
        &mut self,
        dst: &mut Vec<f64>,
        max_len: usize,
    ) -> Result<(), String> {
        let raw = self.read_len_delimited()?;
        if !raw.len().is_multiple_of(8) {
            return Err("packed double field byte length is not a multiple of 8".to_string());
        }
        let count = raw.len() / 8;
        if dst.len().saturating_add(count) > max_len {
            return Err(format!("protobuf double sequence exceeds limit ({max_len})"));
        }
        dst.reserve(count.min(256));
        for &chunk in raw.as_chunks::<8>().0 {
            dst.push(f64::from_le_bytes(chunk));
        }
        Ok(())
    }

    fn read_packed_f32s_as_f64(
        &mut self,
        dst: &mut Vec<f64>,
        budget: &mut usize,
    ) -> Result<(), String> {
        let raw = self.read_len_delimited()?;
        if !raw.len().is_multiple_of(4) {
            return Err("packed float field byte length is not a multiple of 4".to_string());
        }
        let count = raw.len() / 4;
        *budget = budget.saturating_add(count);
        if *budget > MAX_PROTO_SEQ_LEN {
            return Err(format!("protobuf numeric sequence exceeds limit ({MAX_PROTO_SEQ_LEN})"));
        }
        dst.reserve(count.min(256));
        for &chunk in raw.as_chunks::<4>().0 {
            dst.push(f32::from_le_bytes(chunk) as f64);
        }
        Ok(())
    }

    fn read_packed_i64s_as_f64(
        &mut self,
        dst: &mut Vec<f64>,
        budget: &mut usize,
    ) -> Result<(), String> {
        let raw = self.read_len_delimited()?;
        let mut sub = WireReader::new(raw, self.depth + 1)?;
        while !sub.is_eof() {
            *budget = budget.saturating_add(1);
            if *budget > MAX_PROTO_SEQ_LEN {
                return Err(format!("protobuf int64 sequence exceeds limit ({MAX_PROTO_SEQ_LEN})"));
            }
            dst.push(sub.read_varint()? as i64 as f64);
        }
        Ok(())
    }

    fn read_packed_i64s(&mut self, dst: &mut Vec<i64>) -> Result<(), String> {
        let raw = self.read_len_delimited()?;
        let mut sub = WireReader::new(raw, self.depth + 1)?;
        while !sub.is_eof() {
            if dst.len() >= MAX_PROTO_SEQ_LEN {
                return Err(format!("protobuf int64 sequence exceeds limit ({MAX_PROTO_SEQ_LEN})"));
            }
            dst.push(sub.read_varint()? as i64);
        }
        Ok(())
    }
}

// ---------------------------------------------------------------------------
// 1. `safari_sdk.protos.logging.Session` + `LabelMessage` + `google.protobuf.Value`
// ---------------------------------------------------------------------------

fn decode_protobuf_value_strings(
    bytes: &[u8],
    depth: usize,
    out: &mut Vec<String>,
    max_items: usize,
) -> Result<(), String> {
    let mut r = WireReader::new(bytes, depth)?;
    while !r.is_eof() {
        let (field, wire) = r.read_tag()?;
        match (field, wire) {
            (3, 2) => {
                // google.protobuf.Value.string_value
                if out.len() < max_items {
                    out.push(r.read_string_bounded(MAX_PROTO_STRING_BYTES)?);
                } else {
                    let _ = r.read_len_delimited()?;
                }
            }
            (6, 2) => {
                // google.protobuf.Value.list_value (ListValue { repeated Value values = 1; })
                let lv = r.read_len_delimited()?;
                let mut lr = WireReader::new(lv, depth + 1)?;
                while !lr.is_eof() {
                    let (lf, lw) = lr.read_tag()?;
                    if lf == 1 && lw == 2 {
                        let elem = lr.read_len_delimited()?;
                        decode_protobuf_value_strings(elem, depth + 2, out, max_items)?;
                    } else {
                        lr.skip_field(lf, lw)?;
                    }
                }
            }
            _ => r.skip_field(field, wire)?,
        }
    }
    Ok(())
}

fn decode_label_message(bytes: &[u8], depth: usize) -> Result<(String, Vec<String>), String> {
    let mut r = WireReader::new(bytes, depth)?;
    let mut key = String::new();
    let mut vals = Vec::new();
    while !r.is_eof() {
        let (field, wire) = r.read_tag()?;
        match (field, wire) {
            (1, 2) => key = r.read_string_bounded(MAX_PROTO_STRING_BYTES)?,
            (2, 2) => {
                let vb = r.read_len_delimited()?;
                decode_protobuf_value_strings(vb, depth + 1, &mut vals, MAX_SESSION_PROPRIO_KEYS)?;
            }
            _ => r.skip_field(field, wire)?,
        }
    }
    Ok((key, vals))
}

/// Decodes `safari_sdk.protos.logging.Session` (extracting `task_id`, `task_instruction`, and
/// `proprioceptive_observation_keys` from `labels`).
pub fn decode_safari_session(bytes: &[u8]) -> Result<DecodedSafariSession, String> {
    let mut r = WireReader::new(bytes, 0)?;
    let mut out = DecodedSafariSession::default();
    let mut seen_keys: HashSet<String> = HashSet::new();
    while !r.is_eof() {
        let (field, wire) = r.read_tag()?;
        match (field, wire) {
            (4, 2) => {
                let lb = r.read_len_delimited()?;
                let (key, vals) = decode_label_message(lb, 1)?;
                if key == "proprioceptive_observation_keys" {
                    for v in vals {
                        let t = v.trim();
                        if !t.is_empty()
                            && out.proprioceptive_observation_keys.len() < MAX_SESSION_PROPRIO_KEYS
                            && seen_keys.insert(t.to_string())
                        {
                            out.proprioceptive_observation_keys.push(t.to_string());
                        }
                    }
                } else if (key == "task_instruction" || key == "instruction")
                    && out.task_instruction.is_none()
                {
                    if let Some(first) = vals.into_iter().find(|s| !s.trim().is_empty()) {
                        out.task_instruction = Some(first);
                    }
                }
            }
            (5, 2) => {
                let tid = r.read_string_bounded(MAX_PROTO_STRING_BYTES)?;
                if !tid.trim().is_empty() {
                    out.task_id = Some(tid);
                }
            }
            _ => r.skip_field(field, wire)?,
        }
    }
    Ok(out)
}

// ---------------------------------------------------------------------------
// 2. `tensorflow.Example` with zero-allocation `bytes_list` camera-frame skipping
// ---------------------------------------------------------------------------

fn is_instruction_feature_key(key: &str) -> bool {
    matches!(
        key.trim(),
        "observation/task_instruction" | "observation/instruction" | "task_instruction"
    )
}

enum DecodedFeatureKind {
    None,
    Bytes,
    Floats(Vec<f64>),
    Ints(Vec<f64>),
}

/// Validates wire structure of a skipped `Feature` zero-alloc and returns whether it has `bytes_list`.
fn scan_skipped_feature_has_bytes(fbytes: &[u8]) -> Result<bool, String> {
    let mut fr = WireReader::new(fbytes, 3)?;
    let mut is_bytes = false;
    while !fr.is_eof() {
        let (ff, fw) = fr.read_tag()?;
        match (ff, fw) {
            (1, 2) => {
                let _ = fr.read_len_delimited()?;
                is_bytes = true;
            }
            (2, 2) | (3, 2) => {
                let _ = fr.read_len_delimited()?;
                is_bytes = false;
            }
            _ => fr.skip_field(ff, fw)?,
        }
    }
    Ok(is_bytes)
}

fn decode_tf_feature_entry(
    entry_bytes: &[u8],
    wanted_keys: Option<&HashSet<String>>,
    numeric_budget: &mut usize,
    out: &mut DecodedTfExample,
) -> Result<(), String> {
    let mut r = WireReader::new(entry_bytes, 2)?;
    let mut key: Option<String> = None;
    let mut feat_slice: Option<&[u8]> = None;

    while !r.is_eof() {
        let (field, wire) = r.read_tag()?;
        match (field, wire) {
            (1, 2) => key = Some(r.read_string_bounded(MAX_PROTO_STRING_BYTES)?),
            (2, 2) => {
                // Zero-copy slice reference into `entry_bytes` — no allocation!
                feat_slice = Some(r.read_len_delimited()?);
            }
            _ => r.skip_field(field, wire)?,
        }
    }

    let k = key.unwrap_or_default();
    let is_instr = is_instruction_feature_key(&k);

    // Protobuf map semantics: last duplicate key wins (even if the later entry has empty/omitted Feature).
    out.numeric_features.remove(&k);

    let Some(fbytes) = feat_slice else {
        return Ok(());
    };

    // If caller supplied an O(1) key filter and this key is neither wanted nor task_instruction,
    // scan wire tags zero-alloc and count skipped `bytes_list` features accurately.
    if !is_instr {
        if let Some(wanted) = wanted_keys {
            if !wanted.contains(&k) {
                if scan_skipped_feature_has_bytes(fbytes)? {
                    out.skipped_bytes_features += 1;
                }
                return Ok(());
            }
        }
    }

    let mut fr = WireReader::new(fbytes, 3)?;
    let mut active_kind = DecodedFeatureKind::None;
    while !fr.is_eof() {
        let (ffield, fwire) = fr.read_tag()?;
        match (ffield, fwire) {
            (1, 2) => {
                // `bytes_list` (Field 1): ONLY decode tiny UTF-8 strings for `task_instruction`;
                // skip all camera/image `bytes_list` payloads directly in the wire reader with ZERO allocation!
                let bl = fr.read_len_delimited()?;
                active_kind = DecodedFeatureKind::Bytes;
                if is_instr {
                    let mut br = WireReader::new(bl, 4)?;
                    while !br.is_eof() {
                        let (bf, bw) = br.read_tag()?;
                        if bf == 1 && bw == 2 {
                            let sbytes = br.read_len_delimited()?;
                            if !sbytes.is_empty() && sbytes.len() <= MAX_TASK_INSTRUCTION_BYTES {
                                if let Ok(s) = std::str::from_utf8(sbytes) {
                                    let trimmed = s.trim_end_matches('\0').trim();
                                    if !trimmed.is_empty() {
                                        out.task_instruction = Some(trimmed.to_string());
                                        break;
                                    }
                                }
                            }
                        } else {
                            br.skip_field(bf, bw)?;
                        }
                    }
                } else {
                    out.skipped_bytes_features += 1;
                }
            }
            (2, 2) => {
                // `float_list` (Field 2: `repeated float value = 1`), merging repeated submessages.
                let fl = fr.read_len_delimited()?;
                let mut flr = WireReader::new(fl, 4)?;
                let mut vals = match std::mem::replace(&mut active_kind, DecodedFeatureKind::None) {
                    DecodedFeatureKind::Floats(v) => v,
                    _ => Vec::new(),
                };
                while !flr.is_eof() {
                    let (vf, vw) = flr.read_tag()?;
                    match (vf, vw) {
                        (1, 2) => flr.read_packed_f32s_as_f64(&mut vals, numeric_budget)?,
                        (1, 5) => {
                            *numeric_budget = numeric_budget.saturating_add(1);
                            if *numeric_budget > MAX_PROTO_SEQ_LEN {
                                return Err(format!(
                                    "FloatList exceeds limit ({MAX_PROTO_SEQ_LEN})"
                                ));
                            }
                            vals.push(flr.read_f32()? as f64);
                        }
                        _ => flr.skip_field(vf, vw)?,
                    }
                }
                active_kind = DecodedFeatureKind::Floats(vals);
            }
            (3, 2) => {
                // `int64_list` (Field 3: `repeated int64 value = 1`), decoded directly to `Vec<f64>`.
                let il = fr.read_len_delimited()?;
                let mut ilr = WireReader::new(il, 4)?;
                let mut vals = match std::mem::replace(&mut active_kind, DecodedFeatureKind::None) {
                    DecodedFeatureKind::Ints(v) => v,
                    _ => Vec::new(),
                };
                while !ilr.is_eof() {
                    let (vf, vw) = ilr.read_tag()?;
                    match (vf, vw) {
                        (1, 2) => ilr.read_packed_i64s_as_f64(&mut vals, numeric_budget)?,
                        (1, 0) => {
                            *numeric_budget = numeric_budget.saturating_add(1);
                            if *numeric_budget > MAX_PROTO_SEQ_LEN {
                                return Err(format!(
                                    "Int64List exceeds limit ({MAX_PROTO_SEQ_LEN})"
                                ));
                            }
                            vals.push(ilr.read_varint()? as i64 as f64);
                        }
                        _ => ilr.skip_field(vf, vw)?,
                    }
                }
                active_kind = DecodedFeatureKind::Ints(vals);
            }
            _ => fr.skip_field(ffield, fwire)?,
        }
    }

    match active_kind {
        DecodedFeatureKind::Floats(v) | DecodedFeatureKind::Ints(v) if !v.is_empty() => {
            out.numeric_features.insert(k, v);
        }
        _ => {}
    }
    Ok(())
}

/// Decodes a `tensorflow.Example` message, skipping `bytes_list` camera frames zero-alloc.
/// If `wanted_keys` is `Some`, only numeric features matching `wanted_keys` (plus `task_instruction`) are decoded.
pub fn decode_tf_example(
    bytes: &[u8],
    wanted_keys: Option<&HashSet<String>>,
) -> Result<DecodedTfExample, String> {
    let mut r = WireReader::new(bytes, 0)?;
    let mut out = DecodedTfExample::default();
    let mut entry_count = 0usize;
    let mut numeric_budget = 0usize;
    while !r.is_eof() {
        let (field, wire) = r.read_tag()?;
        if field == 1 && wire == 2 {
            // Features { map<string, Feature> feature = 1; }
            let features_bytes = r.read_len_delimited()?;
            let mut fr = WireReader::new(features_bytes, 1)?;
            while !fr.is_eof() {
                let (ef, ew) = fr.read_tag()?;
                if ef == 1 && ew == 2 {
                    entry_count += 1;
                    if entry_count > MAX_TF_EXAMPLE_FEATURES {
                        return Err(format!(
                            "tensorflow.Example exceeds maximum feature count ({MAX_TF_EXAMPLE_FEATURES})"
                        ));
                    }
                    let entry = fr.read_len_delimited()?;
                    decode_tf_feature_entry(entry, wanted_keys, &mut numeric_budget, &mut out)?;
                } else {
                    fr.skip_field(ef, ew)?;
                }
            }
        } else {
            r.skip_field(field, wire)?;
        }
    }
    Ok(out)
}

// ---------------------------------------------------------------------------
// 3. `safari_sdk.protos.Joints` & `safari_sdk.protos.JointsTrajectory`
// ---------------------------------------------------------------------------

fn decode_safari_joints_inner(bytes: &[u8], depth: usize) -> Result<DecodedSafariJoints, String> {
    let mut r = WireReader::new(bytes, depth)?;
    let mut out = DecodedSafariJoints::default();
    while !r.is_eof() {
        let (field, wire) = r.read_tag()?;
        match (field, wire) {
            (1, 2) => r.read_packed_f64s_capped(&mut out.positions, MAX_PROTO_SEQ_LEN)?,
            (1, 1) => {
                if out.positions.len() >= MAX_PROTO_SEQ_LEN {
                    return Err(format!("Joints.positions exceeds limit ({MAX_PROTO_SEQ_LEN})"));
                }
                out.positions.push(r.read_f64()?);
            }
            (12, 2) => {
                if out.names.len() >= MAX_PROTO_SEQ_LEN {
                    return Err(format!("Joints.names exceeds limit ({MAX_PROTO_SEQ_LEN})"));
                }
                out.names.push(r.read_string_bounded(MAX_PROTO_STRING_BYTES)?);
            }
            _ => r.skip_field(field, wire)?,
        }
    }
    Ok(out)
}

pub fn decode_safari_joints(bytes: &[u8]) -> Result<DecodedSafariJoints, String> {
    decode_safari_joints_inner(bytes, 0)
}

pub fn decode_safari_joints_trajectory(
    bytes: &[u8],
) -> Result<DecodedSafariJointsTrajectory, String> {
    let mut r = WireReader::new(bytes, 0)?;
    let mut out = DecodedSafariJointsTrajectory::default();
    while !r.is_eof() {
        let (field, wire) = r.read_tag()?;
        match (field, wire) {
            (1, 2) => {
                if out.points.len() >= MAX_PROTO_SEQ_LEN {
                    return Err(format!(
                        "JointsTrajectory.points exceeds limit ({MAX_PROTO_SEQ_LEN})"
                    ));
                }
                let pb = r.read_len_delimited()?;
                out.points.push(decode_safari_joints_inner(pb, 1)?);
            }
            (2, 2) => r.read_packed_i64s(&mut out.time_from_previous_nsec)?,
            (2, 0) => {
                if out.time_from_previous_nsec.len() >= MAX_PROTO_SEQ_LEN {
                    return Err(format!(
                        "JointsTrajectory.time_from_previous_nsec exceeds limit ({MAX_PROTO_SEQ_LEN})"
                    ));
                }
                out.time_from_previous_nsec.push(r.read_varint()? as i64);
            }
            (4, 0) => out.start_time_nsec = Some(r.read_varint()? as i64),
            (5, 2) => {
                if out.joint_names.len() >= MAX_PROTO_SEQ_LEN {
                    return Err(format!(
                        "JointsTrajectory.joint_names exceeds limit ({MAX_PROTO_SEQ_LEN})"
                    ));
                }
                out.joint_names.push(r.read_string_bounded(MAX_PROTO_STRING_BYTES)?);
            }
            _ => r.skip_field(field, wire)?,
        }
    }
    Ok(out)
}

// ---------------------------------------------------------------------------
// 4. `safari_sdk.protos.logging.RobotBase` & `safari_sdk.protos.Transform(s)`
// ---------------------------------------------------------------------------

#[derive(Default)]
struct PoseAccum {
    pos: Vec<f64>,
    quat: Vec<f64>,
    source_frame_id: String,
    seen: bool,
}

fn merge_safari_pose(bytes: &[u8], depth: usize, acc: &mut PoseAccum) -> Result<(), String> {
    let mut r = WireReader::new(bytes, depth)?;
    acc.seen = true;
    while !r.is_eof() {
        let (field, wire) = r.read_tag()?;
        match (field, wire) {
            (1, 2) => r.read_packed_f64s_capped(&mut acc.pos, MAX_POSE_VEC_LEN)?,
            (1, 1) => {
                if acc.pos.len() >= MAX_POSE_VEC_LEN {
                    return Err("Pose.position_meters_xyz exceeds expected length".to_string());
                }
                acc.pos.push(r.read_f64()?);
            }
            (2, 2) => r.read_packed_f64s_capped(&mut acc.quat, MAX_POSE_VEC_LEN)?,
            (2, 1) => {
                if acc.quat.len() >= MAX_POSE_VEC_LEN {
                    return Err("Pose.orientation_xyzw exceeds expected length".to_string());
                }
                acc.quat.push(r.read_f64()?);
            }
            (3, 2) => acc.source_frame_id = r.read_string_bounded(MAX_PROTO_STRING_BYTES)?,
            _ => r.skip_field(field, wire)?,
        }
    }
    Ok(())
}

/// Decodes `safari_sdk.protos.logging.RobotBase` (merging repeated `pose` submessages per protobuf rules).
pub fn decode_safari_robot_base(bytes: &[u8]) -> Result<Option<DecodedSafariPose>, String> {
    let mut r = WireReader::new(bytes, 0)?;
    let mut pose_acc = PoseAccum::default();
    let mut frame_name = String::new();
    while !r.is_eof() {
        let (field, wire) = r.read_tag()?;
        match (field, wire) {
            (1, 2) => {
                let pb = r.read_len_delimited()?;
                merge_safari_pose(pb, 1, &mut pose_acc)?;
            }
            (4, 2) => frame_name = r.read_string_bounded(MAX_PROTO_STRING_BYTES)?,
            _ => r.skip_field(field, wire)?,
        }
    }
    if !pose_acc.seen || pose_acc.pos.len() != 3 || pose_acc.quat.len() != 4 {
        return Ok(None);
    }
    Ok(Some(DecodedSafariPose {
        source_frame_id: pose_acc.source_frame_id,
        frame_name,
        translation: [pose_acc.pos[0], pose_acc.pos[1], pose_acc.pos[2]],
        rotation_xyzw: [pose_acc.quat[0], pose_acc.quat[1], pose_acc.quat[2], pose_acc.quat[3]],
    }))
}

fn decode_single_transform(
    bytes: &[u8],
    depth: usize,
) -> Result<Option<DecodedSafariTransform>, String> {
    let mut r = WireReader::new(bytes, depth)?;
    let mut pos = Vec::new();
    let mut quat = Vec::new();
    let mut source_frame_id = String::new();
    let mut destination_frame_id = String::new();
    while !r.is_eof() {
        let (field, wire) = r.read_tag()?;
        match (field, wire) {
            (1, 2) => r.read_packed_f64s_capped(&mut pos, MAX_POSE_VEC_LEN)?,
            (1, 1) => {
                if pos.len() >= MAX_POSE_VEC_LEN {
                    return Err(
                        "Transform.translation_meters_xyz exceeds expected length".to_string()
                    );
                }
                pos.push(r.read_f64()?);
            }
            (2, 2) => r.read_packed_f64s_capped(&mut quat, MAX_POSE_VEC_LEN)?,
            (2, 1) => {
                if quat.len() >= MAX_POSE_VEC_LEN {
                    return Err("Transform.rotation_xyzw exceeds expected length".to_string());
                }
                quat.push(r.read_f64()?);
            }
            (3, 2) => source_frame_id = r.read_string_bounded(MAX_PROTO_STRING_BYTES)?,
            (4, 2) => destination_frame_id = r.read_string_bounded(MAX_PROTO_STRING_BYTES)?,
            _ => r.skip_field(field, wire)?,
        }
    }
    if pos.len() != 3 || quat.len() != 4 {
        return Ok(None);
    }
    Ok(Some(DecodedSafariTransform {
        source_frame_id,
        destination_frame_id,
        translation: [pos[0], pos[1], pos[2]],
        rotation_xyzw: [quat[0], quat[1], quat[2], quat[3]],
    }))
}

/// Decodes either a single `safari_sdk.protos.Transform` or a `safari_sdk.protos.Transforms` wrapper.
pub fn decode_safari_transforms(
    schema_name: &str,
    bytes: &[u8],
) -> Result<Vec<DecodedSafariTransform>, String> {
    if schema_name.trim().ends_with("Transforms") {
        let mut r = WireReader::new(bytes, 0)?;
        let mut out = Vec::new();
        while !r.is_eof() {
            let (field, wire) = r.read_tag()?;
            if field == 1 && wire == 2 {
                if out.len() >= MAX_PROTO_SEQ_LEN {
                    return Err(format!("Transforms exceeds limit ({MAX_PROTO_SEQ_LEN})"));
                }
                let tb = r.read_len_delimited()?;
                if let Some(tf) = decode_single_transform(tb, 1)? {
                    out.push(tf);
                }
            } else {
                r.skip_field(field, wire)?;
            }
        }
        Ok(out)
    } else {
        Ok(decode_single_transform(bytes, 0)?.into_iter().collect())
    }
}
