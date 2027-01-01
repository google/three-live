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

//! Comprehensive unit & integration tests for `three-live-robotics mcap` (ROS 2 JointState,
//! multi-hop `/tf` + `/tf_static`, LZ4/uncompressed chunk skipping, sequential fallback,
//! `.db3` guard, decimation, and `--embed-into` GLB round-trip).

use serde_json::Value;
use std::collections::BTreeMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use three_live_robotics::{
    extract_embedded_recording_from_glb, BoundRecording, ReplayOverallStatus, RobotModel,
    RobotRecording, TrackStatus,
};
use three_live_robotics_cli::inspect::inspect_mcap_path;
use three_live_robotics_cli::mcap::cdr::{decode_joint_state_cdr, decode_tf_message_cdr};
use three_live_robotics_cli::mcap::{
    check_not_sqlite_bag, convert_ros2_mcap, GapPolicy, McapConvertOptions, TimestampSource,
    MCAP_MAGIC,
};

static TEMP_SEQ: AtomicU64 = AtomicU64::new(0);

struct TempDir(PathBuf);

impl TempDir {
    fn new(prefix: &str) -> Self {
        let id = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("{prefix}-{}-{id}", std::process::id()));
        fs::create_dir_all(&dir).expect("create temp dir");
        Self(dir)
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn cli_bin() -> PathBuf {
    PathBuf::from(env!("CARGO_BIN_EXE_three-live-robotics"))
}

fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap().parent().unwrap().to_path_buf()
}

// ---------------------------------------------------------------------------
// Minimal pure-Rust MCAP v0 + ROS 2 CDR test builders
// ---------------------------------------------------------------------------

fn crc32_ieee(bytes: &[u8]) -> u32 {
    let mut crc: u32 = 0xffff_ffff;
    for &b in bytes {
        crc ^= b as u32;
        for _ in 0..8 {
            let mask = (crc & 1).wrapping_neg();
            crc = (crc >> 1) ^ (0xedb8_8320 & mask);
        }
    }
    !crc
}

fn push_mcap_str(out: &mut Vec<u8>, s: &str) {
    out.extend_from_slice(&(s.len() as u32).to_le_bytes());
    out.extend_from_slice(s.as_bytes());
}

fn push_mcap_record(out: &mut Vec<u8>, op: u8, body: &[u8]) {
    out.push(op);
    out.extend_from_slice(&(body.len() as u64).to_le_bytes());
    out.extend_from_slice(body);
}

fn encode_schema_body(id: u16, name: &str, encoding: &str, data: &[u8]) -> Vec<u8> {
    let mut b = Vec::new();
    b.extend_from_slice(&id.to_le_bytes());
    push_mcap_str(&mut b, name);
    push_mcap_str(&mut b, encoding);
    b.extend_from_slice(&(data.len() as u32).to_le_bytes());
    b.extend_from_slice(data);
    b
}

fn encode_channel_body(id: u16, schema_id: u16, topic: &str, encoding: &str) -> Vec<u8> {
    let mut b = Vec::new();
    b.extend_from_slice(&id.to_le_bytes());
    b.extend_from_slice(&schema_id.to_le_bytes());
    push_mcap_str(&mut b, topic);
    push_mcap_str(&mut b, encoding);
    b.extend_from_slice(&0u32.to_le_bytes()); // empty metadata map
    b
}

fn encode_message_body(ch_id: u16, seq: u32, log_time: u64, data: &[u8]) -> Vec<u8> {
    let mut b = Vec::with_capacity(22 + data.len());
    b.extend_from_slice(&ch_id.to_le_bytes());
    b.extend_from_slice(&seq.to_le_bytes());
    b.extend_from_slice(&log_time.to_le_bytes());
    b.extend_from_slice(&log_time.to_le_bytes());
    b.extend_from_slice(data);
    b
}

struct TestChunkSpec {
    compression: &'static str,
    messages: Vec<(u16, u32, u64, Vec<u8>)>,
    corrupt_crc: bool,
}

fn build_mcap_bytes(
    schemas: &[(u16, &str, &str)],
    channels: &[(u16, u16, &str, &str)],
    chunks: &[TestChunkSpec],
    write_summary: bool,
) -> Vec<u8> {
    let mut out = Vec::new();
    out.extend_from_slice(MCAP_MAGIC);

    // Header (0x01)
    let mut hdr = Vec::new();
    push_mcap_str(&mut hdr, "ros2");
    push_mcap_str(&mut hdr, "test-builder");
    push_mcap_record(&mut out, 0x01, &hdr);

    // Emit schemas and channels in Data section too (needed for sequential fallback).
    for &(id, name, enc) in schemas {
        push_mcap_record(&mut out, 0x03, &encode_schema_body(id, name, enc, b""));
    }
    for &(id, sid, topic, enc) in channels {
        push_mcap_record(&mut out, 0x04, &encode_channel_body(id, sid, topic, enc));
    }

    let mut chunk_index_bodies: Vec<Vec<u8>> = Vec::new();
    let mut ch_counts: BTreeMap<u16, u64> = BTreeMap::new();
    let mut total_msgs = 0u64;
    let mut global_min = u64::MAX;
    let mut global_max = 0u64;

    for ch in chunks {
        let mut raw_records = Vec::new();
        let mut ch_min = u64::MAX;
        let mut ch_max = 0u64;
        let mut msg_idx_offsets: BTreeMap<u16, u64> = BTreeMap::new();

        for (cid, seq, ts, data) in &ch.messages {
            ch_min = ch_min.min(*ts);
            ch_max = ch_max.max(*ts);
            global_min = global_min.min(*ts);
            global_max = global_max.max(*ts);
            *ch_counts.entry(*cid).or_default() += 1;
            total_msgs += 1;
            msg_idx_offsets.entry(*cid).or_insert(0);
            push_mcap_record(&mut raw_records, 0x05, &encode_message_body(*cid, *seq, *ts, data));
        }

        let uncompressed_size = raw_records.len() as u64;
        let mut crc = crc32_ieee(&raw_records);
        if ch.corrupt_crc {
            crc ^= 0xdead_beef;
        }
        let compressed = match ch.compression {
            "" => raw_records,
            "lz4" => {
                let mut enc = lz4_flex::frame::FrameEncoder::new(Vec::new());
                enc.write_all(&raw_records).unwrap();
                enc.finish().unwrap()
            }
            "zstd" => {
                // RFC 8878 valid ZSTD frame using raw uncompressed block(s) to exercise `ruzstd`.
                let mut z = Vec::with_capacity(raw_records.len() + 16);
                z.extend_from_slice(&[0x28, 0xb5, 0x2f, 0xfd]); // ZSTD magic
                z.push(0xa0); // FHD: Single_Segment=1, FCS_flag=2 (4-byte LE content size)
                z.extend_from_slice(&(raw_records.len() as u32).to_le_bytes());
                let max_block = 64 * 1024usize;
                if raw_records.is_empty() {
                    let bh: u32 = 1; // last=1, type=Raw(0), size=0
                    z.extend_from_slice(&bh.to_le_bytes()[..3]);
                } else {
                    let mut off = 0usize;
                    while off < raw_records.len() {
                        let end = (off + max_block).min(raw_records.len());
                        let last = u32::from(end == raw_records.len());
                        let blen = (end - off) as u32;
                        let bh: u32 = (blen << 3) | last;
                        z.extend_from_slice(&bh.to_le_bytes()[..3]);
                        z.extend_from_slice(&raw_records[off..end]);
                        off = end;
                    }
                }
                z
            }
            other => panic!("unsupported test compression {other}"),
        };

        let chunk_start_offset = out.len() as u64;
        let mut cb = Vec::new();
        cb.extend_from_slice(&(if ch.messages.is_empty() { 0 } else { ch_min }).to_le_bytes());
        cb.extend_from_slice(&(if ch.messages.is_empty() { 0 } else { ch_max }).to_le_bytes());
        cb.extend_from_slice(&uncompressed_size.to_le_bytes());
        cb.extend_from_slice(&crc.to_le_bytes());
        push_mcap_str(&mut cb, ch.compression);
        cb.extend_from_slice(&(compressed.len() as u64).to_le_bytes());
        cb.extend_from_slice(&compressed);
        push_mcap_record(&mut out, 0x06, &cb);
        let chunk_length = (out.len() as u64) - chunk_start_offset;

        // Build ChunkIndex body (0x08)
        let mut ci = Vec::new();
        ci.extend_from_slice(&(if ch.messages.is_empty() { 0 } else { ch_min }).to_le_bytes());
        ci.extend_from_slice(&(if ch.messages.is_empty() { 0 } else { ch_max }).to_le_bytes());
        ci.extend_from_slice(&chunk_start_offset.to_le_bytes());
        ci.extend_from_slice(&chunk_length.to_le_bytes());
        let mut map_bytes = Vec::new();
        for (cid, off) in msg_idx_offsets {
            map_bytes.extend_from_slice(&cid.to_le_bytes());
            map_bytes.extend_from_slice(&off.to_le_bytes());
        }
        ci.extend_from_slice(&(map_bytes.len() as u32).to_le_bytes());
        ci.extend_from_slice(&map_bytes);
        ci.extend_from_slice(&0u64.to_le_bytes()); // message_index_length
        push_mcap_str(&mut ci, ch.compression);
        ci.extend_from_slice(&(compressed.len() as u64).to_le_bytes());
        ci.extend_from_slice(&uncompressed_size.to_le_bytes());
        chunk_index_bodies.push(ci);
    }

    // DataEnd (0x0F)
    push_mcap_record(&mut out, 0x0F, &0u32.to_le_bytes());

    let summary_start = if write_summary {
        let s_off = out.len() as u64;
        for &(id, name, enc) in schemas {
            push_mcap_record(&mut out, 0x03, &encode_schema_body(id, name, enc, b""));
        }
        for &(id, sid, topic, enc) in channels {
            push_mcap_record(&mut out, 0x04, &encode_channel_body(id, sid, topic, enc));
        }
        for ci in &chunk_index_bodies {
            push_mcap_record(&mut out, 0x08, ci);
        }
        // Statistics (0x0B)
        let mut st = Vec::new();
        st.extend_from_slice(&total_msgs.to_le_bytes());
        st.extend_from_slice(&(schemas.len() as u16).to_le_bytes());
        st.extend_from_slice(&(channels.len() as u32).to_le_bytes());
        st.extend_from_slice(&0u32.to_le_bytes()); // attachments
        st.extend_from_slice(&0u32.to_le_bytes()); // metadata
        st.extend_from_slice(&(chunks.len() as u32).to_le_bytes());
        st.extend_from_slice(&(if total_msgs > 0 { global_min } else { 0 }).to_le_bytes());
        st.extend_from_slice(&(if total_msgs > 0 { global_max } else { 0 }).to_le_bytes());
        let mut cm = Vec::new();
        for (cid, cnt) in ch_counts {
            cm.extend_from_slice(&cid.to_le_bytes());
            cm.extend_from_slice(&cnt.to_le_bytes());
        }
        st.extend_from_slice(&(cm.len() as u32).to_le_bytes());
        st.extend_from_slice(&cm);
        push_mcap_record(&mut out, 0x0B, &st);
        s_off
    } else {
        0u64
    };

    // Footer (0x02)
    let mut foot = Vec::with_capacity(20);
    foot.extend_from_slice(&summary_start.to_le_bytes());
    foot.extend_from_slice(&0u64.to_le_bytes());
    foot.extend_from_slice(&0u32.to_le_bytes());
    push_mcap_record(&mut out, 0x02, &foot);
    out.extend_from_slice(MCAP_MAGIC);
    out
}

struct CdrWriter {
    payload: Vec<u8>,
    le: bool,
}

impl CdrWriter {
    fn new(le: bool) -> Self {
        Self { payload: Vec::new(), le }
    }

    fn align(&mut self, n: usize) {
        let rem = self.payload.len() & (n - 1);
        if rem != 0 {
            self.payload.resize(self.payload.len() + (n - rem), 0);
        }
    }

    fn u32(&mut self, v: u32) {
        self.align(4);
        self.payload.extend_from_slice(&if self.le { v.to_le_bytes() } else { v.to_be_bytes() });
    }

    fn i32(&mut self, v: i32) {
        self.u32(v as u32);
    }

    fn f64(&mut self, v: f64) {
        self.align(8);
        self.payload.extend_from_slice(&if self.le { v.to_le_bytes() } else { v.to_be_bytes() });
    }

    fn string(&mut self, s: &str) {
        self.u32((s.len() + 1) as u32);
        self.payload.extend_from_slice(s.as_bytes());
        self.payload.push(0);
    }

    fn header(&mut self, sec: i32, nanosec: u32, frame_id: &str) {
        self.i32(sec);
        self.u32(nanosec);
        self.string(frame_id);
    }

    fn finish(self) -> Vec<u8> {
        let mut out = Vec::with_capacity(4 + self.payload.len());
        out.extend_from_slice(if self.le {
            &[0x00, 0x01, 0x00, 0x00]
        } else {
            &[0x00, 0x00, 0x00, 0x00]
        });
        out.extend_from_slice(&self.payload);
        out
    }
}

fn encode_joint_state(
    le: bool,
    sec: i32,
    nanosec: u32,
    names: &[&str],
    positions: &[f64],
) -> Vec<u8> {
    let mut w = CdrWriter::new(le);
    w.header(sec, nanosec, "base");
    w.u32(names.len() as u32);
    for n in names {
        w.string(n);
    }
    w.u32(positions.len() as u32);
    for &p in positions {
        w.f64(p);
    }
    w.u32(0); // velocity
    w.u32(0); // effort
    w.finish()
}

type TfSpec<'a> = (i32, u32, &'a str, &'a str, [f64; 3], [f64; 4]);

fn encode_tf_message(le: bool, transforms: &[TfSpec<'_>]) -> Vec<u8> {
    let mut w = CdrWriter::new(le);
    w.u32(transforms.len() as u32);
    for &(sec, ns, parent, child, t, q) in transforms {
        w.header(sec, ns, parent);
        w.string(child);
        w.f64(t[0]);
        w.f64(t[1]);
        w.f64(t[2]);
        w.f64(q[0]);
        w.f64(q[1]);
        w.f64(q[2]);
        w.f64(q[3]);
    }
    w.finish()
}

// ---------------------------------------------------------------------------
// 1. CDR LE & BE unit tests
// ---------------------------------------------------------------------------
#[test]
fn cdr_decodes_little_endian_and_big_endian_joint_state_and_tf() {
    for le in [true, false] {
        let js_bytes = encode_joint_state(le, 10, 500_000_000, &["j1", "j_two"], &[0.25, -1.5]);
        let js = decode_joint_state_cdr(&js_bytes).unwrap();
        assert_eq!(js.stamp_ns, Some(10_500_000_000));
        assert_eq!(js.names, vec!["j1", "j_two"]);
        assert_eq!(js.positions, vec![0.25, -1.5]);

        let tf_bytes = encode_tf_message(
            le,
            &[(20, 123, "/odom", "/base_link", [1.0, 2.0, 3.0], [0.0, 0.0, 0.0, 1.0])],
        );
        let tfs = decode_tf_message_cdr(&tf_bytes).unwrap();
        assert_eq!(tfs.len(), 1);
        assert_eq!(tfs[0].stamp_ns, Some(20_000_000_123));
        assert_eq!(tfs[0].parent_frame, "/odom");
        assert_eq!(tfs[0].child_frame, "/base_link");
        assert_eq!(tfs[0].translation, [1.0, 2.0, 3.0]);
    }
}

// ---------------------------------------------------------------------------
// 2. LZ4 ChunkIndex camera-chunk skipping + gap detection + NaN stripping + --embed-into
// ---------------------------------------------------------------------------
#[test]
fn lz4_chunk_index_skips_camera_chunks_detects_gaps_and_embeds_into_so101() {
    let tmp = TempDir::new("mcap-lz4");
    let so101_glb_path = repo_root().join("examples/robotics/assets/so101.glb");
    let joints =
        ["shoulder_pan", "shoulder_lift", "elbow_flex", "wrist_flex", "wrist_roll", "gripper"];

    // Build 3 chunks: camera (skipped), LZ4 JointState with 1.5s dropout + NaN, camera (skipped).
    let mut js_msgs = Vec::new();
    let t0_sec = 1_735_718_400i32;
    let mut seq = 0u32;
    // Segment 1: 0.0s .. 0.5s @ 10 Hz (6 samples)
    for k in 0..=5 {
        let ns = k * 100_000_000u32;
        let angle = 0.1 * k as f64;
        let data = encode_joint_state(true, t0_sec, ns, &joints, &[angle, 0.0, 0.0, 0.0, 0.0, 0.2]);
        js_msgs.push((2u16, seq, (t0_sec as u64) * 1_000_000_000 + ns as u64, data));
        seq += 1;
    }
    // 1.5s interior dropout gap (0.5s -> 2.0s)!
    // Segment 2: 2.0s, 2.1s (corrupt NaN on shoulder_pan!), 2.2s, 2.3s
    for (idx, ms) in [2000u64, 2100, 2200, 2300].into_iter().enumerate() {
        let sec = t0_sec + (ms / 1000) as i32;
        let ns = ((ms % 1000) * 1_000_000) as u32;
        let sp = if idx == 1 { f64::NAN } else { 0.8 + 0.05 * idx as f64 };
        let data = encode_joint_state(true, sec, ns, &joints, &[sp, -0.3, 0.4, 0.0, 0.0, 0.5]);
        js_msgs.push((2u16, seq, (t0_sec as u64) * 1_000_000_000 + ms * 1_000_000, data));
        seq += 1;
    }

    let mcap_bytes = build_mcap_bytes(
        &[(1, "sensor_msgs/msg/Image", "ros2msg"), (2, "sensor_msgs/msg/JointState", "ros2msg")],
        &[(1, 1, "/camera/rgb", "cdr"), (2, 2, "/joint_states", "cdr")],
        &[
            TestChunkSpec {
                compression: "lz4",
                messages: vec![(1, 0, (t0_sec as u64) * 1_000_000_000, vec![0xaa; 256 * 1024])],
                corrupt_crc: false,
            },
            TestChunkSpec { compression: "lz4", messages: js_msgs, corrupt_crc: false },
            TestChunkSpec {
                compression: "lz4",
                messages: vec![(
                    1,
                    1,
                    (t0_sec as u64) * 1_000_000_000 + 2_000_000_000,
                    vec![0xbb; 256 * 1024],
                )],
                corrupt_crc: false,
            },
        ],
        true,
    );
    let mcap_path = tmp.path().join("so101_cam_gap.mcap");
    fs::write(&mcap_path, &mcap_bytes).unwrap();

    // Verify `inspect_mcap_path` reads Summary cleanly.
    let info = inspect_mcap_path(&mcap_path).unwrap();
    assert_eq!(info.format, "mcap");
    assert!(info.has_summary);
    assert_eq!(info.chunk_count, 3);
    assert_eq!(info.compressions, vec!["lz4"]);
    assert_eq!(info.topics.len(), 2);

    // Convert + embed into SO-101 GLB!
    let res = convert_ros2_mcap(
        &mcap_path,
        &McapConvertOptions { robot_glb: Some(so101_glb_path.clone()), ..Default::default() },
        true,
    )
    .unwrap();
    assert_eq!(res.stats.chunks_skipped, 2, "must skip both camera-only chunks");
    assert_eq!(res.stats.chunks_read, 1, "must read only the JointState chunk");
    assert_eq!(res.stats.matched_joint_count, Some(6));
    assert!(res.stats.unmatched_joint_ids.is_empty());
    // shoulder_pan has 2 gaps (0.5..2.0 AND 2.0..2.2 across stripped NaN), others have 1 gap (0.5..2.0) -> 2 time tables!
    assert_eq!(res.stats.time_table_count, 2);
    assert!(res.stats.warnings.iter().any(|w| w.contains("non-finite")));

    // Verify sampling on embedded GLB matches standalone `.tlrec` and shows both gaps cleanly!
    let emb_glb = res.embedded_glb.as_ref().unwrap();
    let mut model = RobotModel::from_bytes(emb_glb).unwrap();
    let emb_tlrec = extract_embedded_recording_from_glb(emb_glb).unwrap().unwrap();
    assert_eq!(emb_tlrec, res.tlrec.as_slice());

    let rec = RobotRecording::from_bytes(emb_tlrec).unwrap();
    let mut bound = BoundRecording::bind(rec, &model, 0).unwrap();

    // At t = 1.2s (inside 0.5..2.0 all-joint gap): status is AllGap, holding shoulder_pan = 0.5!
    let s_gap = bound.sample_at(1_200_000_000, &mut model).unwrap();
    assert_eq!(s_gap.overall_status, ReplayOverallStatus::AllGap);
    assert!((s_gap.solve.resolved_joints[0] - 0.5).abs() < 1e-6);

    // At t = 2.1s (where shoulder_pan had NaN stripped, while other 5 joints are valid): PartialGap!
    let s_nan_gap = bound.sample_at(2_100_000_000, &mut model).unwrap();
    assert_eq!(s_nan_gap.overall_status, ReplayOverallStatus::PartialGap);
    assert_eq!(s_nan_gap.joint_statuses[0], TrackStatus::Gap);
    assert_eq!(s_nan_gap.joint_statuses[1], TrackStatus::Valid);
    assert!((s_nan_gap.solve.resolved_joints[0] - 0.8).abs() < 1e-6); // holds 2.0s value without interpolating!
}

// ---------------------------------------------------------------------------
// 3. Multi-hop /tf + /tf_static + edge inversion + --zero-origin + TF gap propagation
// ---------------------------------------------------------------------------
#[test]
fn multihop_tf_static_inversion_zero_origin_and_gap_propagation() {
    let tmp = TempDir::new("mcap-tf");
    let t0_sec = 100i32;

    // Static edges:
    //   map -> odom: translation [10, 20, 0], yaw +90 deg (q = [0, 0, sin(45), cos(45)])
    //   base -> base_footprint (INVERTED!): translation [0, 0, -0.35], identity quat
    //     so base_footprint -> base has translation [0, 0, +0.35]!
    let s45 = std::f64::consts::FRAC_1_SQRT_2;
    let tf_static = encode_tf_message(
        true,
        &[
            (t0_sec, 0, "/map", "/odom", [10.0, 20.0, 0.0], [0.0, 0.0, s45, s45]),
            (t0_sec, 0, "base", "base_footprint", [0.0, 0.0, -0.35], [0.0, 0.0, 0.0, 1.0]),
        ],
    );

    // Dynamic /tf: odom -> base_footprint moves +1m along odom +X (which is map +Y due to +90 deg yaw!)
    // Includes a 1.0s interior dropout between t=0.2s and t=1.2s!
    let mut tf_msgs = Vec::new();
    for (seq, (ms, ox)) in
        [(0u64, 0.0), (100, 0.5), (200, 1.0), (1200, 2.0), (1300, 2.5)].into_iter().enumerate()
    {
        let sec = t0_sec + (ms / 1000) as i32;
        let ns = ((ms % 1000) * 1_000_000) as u32;
        let msg = encode_tf_message(
            true,
            &[(sec, ns, "odom", "base_footprint", [ox, 0.0, 0.0], [0.0, 0.0, 0.0, 1.0])],
        );
        tf_msgs.push((2u16, seq as u32, (t0_sec as u64) * 1_000_000_000 + ms * 1_000_000, msg));
    }

    let mcap_bytes = build_mcap_bytes(
        &[(1, "tf2_msgs/msg/TFMessage", "ros2msg")],
        &[(1, 1, "/tf_static", "cdr"), (2, 1, "/tf", "cdr")],
        &[TestChunkSpec {
            compression: "zstd",
            messages: {
                let mut v = vec![(1u16, 0u32, (t0_sec as u64) * 1_000_000_000, tf_static)];
                v.extend(tf_msgs);
                v
            },
            corrupt_crc: false,
        }],
        true,
    );
    let mcap_path = tmp.path().join("walk.mcap");
    fs::write(&mcap_path, &mcap_bytes).unwrap();

    let res = convert_ros2_mcap(
        &mcap_path,
        &McapConvertOptions {
            fixed_frame: Some("map".to_string()),
            base_frame: Some("base".to_string()),
            zero_origin: true,
            ..Default::default()
        },
        false,
    )
    .unwrap();
    assert_eq!(res.stats.base_pose_track_count, 1);
    assert_eq!(res.stats.timeline_gap_count, 1);

    let rec = RobotRecording::from_bytes(&res.tlrec).unwrap();
    assert_eq!(rec.metadata.fixed_frame.as_deref(), Some("map"));
    // Initial world pose in `map` was [10.0, 20.0, 0.35], so origin_offset_ros = [10, 20, 0.35]!
    let off = rec.metadata.origin_offset_ros.unwrap();
    assert!((off[0] - 10.0).abs() < 1e-12);
    assert!((off[1] - 20.0).abs() < 1e-12);
    assert!((off[2] - 0.35).abs() < 1e-12);

    // At t=0: rebased translation is [0, 0, 0] with yaw +90 deg!
    let p0 = rec.base_pose_tracks[0].poses[0];
    assert!(p0.translation[0].abs() < 1e-12);
    assert!(p0.translation[1].abs() < 1e-12);
    assert!(p0.translation[2].abs() < 1e-12);
    assert!((p0.rotation[2] - s45).abs() < 1e-12);
    assert!((p0.rotation[3] - s45).abs() < 1e-12);

    // At t=0.2s (odom +1.0 X -> map +1.0 Y after +90 deg yaw): rebased translation is [0, 1.0, 0]!
    let p2 = rec.base_pose_tracks[0].poses[2];
    assert!(p2.translation[0].abs() < 1e-12);
    assert!((p2.translation[1] - 1.0).abs() < 1e-12);
    assert!(p2.translation[2].abs() < 1e-12);

    // Interior gap [200ms, 1200ms] preserved cleanly!
    assert_eq!(rec.time_tables[0].gaps, vec![[200_000_000, 1_200_000_000]]);
}

// ---------------------------------------------------------------------------
// 4. Multi-rate time-table dedup, --max-hz decimation preserving gaps, sequential fallback, CRC, .db3 guard
// ---------------------------------------------------------------------------
#[test]
fn multi_rate_decimation_sequential_fallback_crc_and_sqlite_guard() {
    let tmp = TempDir::new("mcap-misc");
    let t0_sec = 500i32;

    // 4a. Multi-rate: 4 arm joints at 50 Hz (with gap [0.4s, 1.0s]) + 1 gripper joint at 10 Hz (no gap).
    let mut msgs = Vec::new();
    let mut seq = 0u32;
    for k in 0..=70 {
        let ms = k * 20u64; // 0..1400ms @ 50Hz
        if ms > 400 && ms < 1000 {
            continue; // 0.6s interior gap on arm!
        }
        let sec = t0_sec + (ms / 1000) as i32;
        let ns = ((ms % 1000) * 1_000_000) as u32;
        let v = ms as f64 * 0.001;
        let d =
            encode_joint_state(true, sec, ns, &["a1", "a2", "a3", "a4"], &[v, -v, 0.5 * v, 0.0]);
        msgs.push((1u16, seq, (t0_sec as u64) * 1_000_000_000 + ms * 1_000_000, d));
        seq += 1;
    }
    for k in 0..=14 {
        let ms = k * 100u64; // 0..1400ms @ 10Hz
        let sec = t0_sec + (ms / 1000) as i32;
        let ns = ((ms % 1000) * 1_000_000) as u32;
        let d = encode_joint_state(true, sec, ns, &["grip"], &[0.3]);
        msgs.push((2u16, seq, (t0_sec as u64) * 1_000_000_000 + ms * 1_000_000, d));
        seq += 1;
    }

    // Write WITHOUT summary (`write_summary = false`) to test sequential fallback!
    let unindexed = build_mcap_bytes(
        &[(1, "sensor_msgs/msg/JointState", "ros2msg")],
        &[(1, 1, "/arm/joint_states", "cdr"), (2, 1, "/gripper/joint_states", "cdr")],
        &[TestChunkSpec { compression: "", messages: msgs.clone(), corrupt_crc: false }],
        false,
    );
    let unidx_path = tmp.path().join("unindexed.mcap");
    fs::write(&unidx_path, &unindexed).unwrap();

    let res = convert_ros2_mcap(
        &unidx_path,
        &McapConvertOptions {
            max_hz: Some(10.0),
            gap_policy: GapPolicy::Auto,
            timestamp_source: TimestampSource::Auto,
            ..Default::default()
        },
        false,
    )
    .unwrap();
    // 5 joints grouped into 2 shared time tables!
    assert_eq!(res.stats.joint_track_count, 5);
    assert_eq!(res.stats.time_table_count, 2);
    let rec = RobotRecording::from_bytes(&res.tlrec).unwrap();
    // Arm time table was decimated from 42 samples down to ~10 samples, AND kept exact gap [400ms, 1000ms]!
    let arm_tt = &rec.time_tables[rec.joint_tracks[0].time_table];
    assert!(arm_tt.timestamps_ns.len() < 15, "decimated count: {}", arm_tt.timestamps_ns.len());
    assert_eq!(arm_tt.gaps, vec![[400_000_000, 1_000_000_000]]);

    // 4b. Corrupt chunk CRC-32 must be rejected!
    let bad_crc = build_mcap_bytes(
        &[(1, "sensor_msgs/msg/JointState", "ros2msg")],
        &[(1, 1, "/arm/joint_states", "cdr")],
        &[TestChunkSpec { compression: "", messages: msgs[..3].to_vec(), corrupt_crc: true }],
        true,
    );
    let bad_path = tmp.path().join("bad_crc.mcap");
    fs::write(&bad_path, &bad_crc).unwrap();
    let err = convert_ros2_mcap(&bad_path, &McapConvertOptions::default(), false).unwrap_err();
    assert!(err.contains("CRC-32 mismatch"), "got: {err}");

    // 4c. Legacy ROS 2 SQLite3 (.db3) guard on both file and bag directory!
    let db3_file = tmp.path().join("legacy_0.db3");
    fs::write(&db3_file, b"SQLite format 3\0dummy").unwrap();
    let err = check_not_sqlite_bag(&db3_file).unwrap_err();
    assert!(err.contains("ros2 bag convert"), "got: {err}");

    let bag_dir = tmp.path().join("sqlite_bag");
    fs::create_dir_all(&bag_dir).unwrap();
    fs::write(
        bag_dir.join("metadata.yaml"),
        "rosbag2_bagfile_information:\n  storage_identifier: sqlite3\n",
    )
    .unwrap();
    let err = check_not_sqlite_bag(&bag_dir).unwrap_err();
    assert!(err.contains("ros2 bag convert"), "got: {err}");

    // 4d. CLI end-to-end: `three-live-robotics inspect <mcap>` + `mcap convert -o ...`
    let out_tlrec = tmp.path().join("cli_out.tlrec");
    let conv_out = Command::new(cli_bin())
        .args([
            "mcap",
            "convert",
            unidx_path.to_str().unwrap(),
            "-o",
            out_tlrec.to_str().unwrap(),
            "--max-hz",
            "10",
        ])
        .output()
        .unwrap();
    assert!(
        conv_out.status.success(),
        "cli mcap convert failed: {}",
        String::from_utf8_lossy(&conv_out.stderr)
    );
    assert!(out_tlrec.exists());

    let insp_out =
        Command::new(cli_bin()).args(["inspect", unidx_path.to_str().unwrap()]).output().unwrap();
    assert!(insp_out.status.success());
    let insp_json: Value = serde_json::from_slice(&insp_out.stdout).unwrap();
    assert_eq!(insp_json["format"], "mcap");
    assert_eq!(insp_json["topics"].as_array().unwrap().len(), 2);
    assert_eq!(insp_json["compressions"], serde_json::json!(["none"]));
}

fn encode_zstd_raw_frame(data: &[u8]) -> Vec<u8> {
    let mut z = Vec::with_capacity(data.len() + 16);
    z.extend_from_slice(&[0x28, 0xb5, 0x2f, 0xfd]);
    z.push(0xa0); // Single_Segment=1, FCS_flag=2 (4-byte LE content size)
    z.extend_from_slice(&(data.len() as u32).to_le_bytes());
    if data.is_empty() {
        z.extend_from_slice(&1u32.to_le_bytes()[..3]);
    } else {
        let mut off = 0usize;
        while off < data.len() {
            let end = (off + 64 * 1024).min(data.len());
            let last = u32::from(end == data.len());
            let bh: u32 = (((end - off) as u32) << 3) | last;
            z.extend_from_slice(&bh.to_le_bytes()[..3]);
            z.extend_from_slice(&data[off..end]);
            off = end;
        }
    }
    z
}

fn finalize_mcap_with_footer(out: &mut Vec<u8>, summary_start: u64, write_summary_crc: bool) {
    let mut foot = Vec::with_capacity(20);
    foot.extend_from_slice(&summary_start.to_le_bytes());
    foot.extend_from_slice(&0u64.to_le_bytes()); // summary_offset_start
    let crc = if write_summary_crc && summary_start > 0 {
        let mut tmp = out[summary_start as usize..].to_vec();
        tmp.push(0x02);
        tmp.extend_from_slice(&20u64.to_le_bytes());
        tmp.extend_from_slice(&summary_start.to_le_bytes());
        tmp.extend_from_slice(&0u64.to_le_bytes());
        crc32_ieee(&tmp)
    } else {
        0u32
    };
    foot.extend_from_slice(&crc.to_le_bytes());
    push_mcap_record(out, 0x02, &foot);
    out.extend_from_slice(MCAP_MAGIC);
}

// ---------------------------------------------------------------------------
// 5. Adversarial audit regressions (H1-H5, M6-M13, L14-L18)
// ---------------------------------------------------------------------------
#[test]
fn audit_regressions_mcap_security_compliance_and_tf_edge_cases() {
    let tmp = TempDir::new("mcap-audit");

    // 5a. CDR 8-byte alignment padding (`names = ["j1"]` puts positions.len() at offset 36 % 8 == 4)
    //     and PL_CDR rejection (0x0002 / 0x0003).
    let odd_js = encode_joint_state(true, 1, 0, &["j1"], &[1.25]);
    let dec = decode_joint_state_cdr(&odd_js).unwrap();
    assert_eq!(dec.names, vec!["j1"]);
    assert_eq!(dec.positions, vec![1.25]);
    for pl_scheme in [0x0002u16, 0x0003u16] {
        let mut bad = odd_js.clone();
        bad[0..2].copy_from_slice(&pl_scheme.to_be_bytes());
        let err = decode_joint_state_cdr(&bad).unwrap_err();
        assert!(err.contains("PL_CDR"), "expected PL_CDR rejection, got: {err}");
    }

    // 5b. Static-only `/tf_static` chain + dynamic `/joint_states` must NOT create a fake trailing gap,
    //     AND standalone `--fixed-frame` without `--robot` must emit `robot_id = "*"`,
    //     AND an all-corrupt dynamic TF edge must NOT shadow a valid `/tf_static` edge!
    {
        let tf_static = encode_tf_message(
            true,
            &[(10, 0, "world", "base", [1.0, 2.0, 0.0], [0.0, 0.0, 0.0, 1.0])],
        );
        let tf_corrupt = encode_tf_message(
            true,
            &[(10, 0, "world", "base", [f64::NAN, 0.0, 0.0], [0.0, 0.0, 0.0, 1.0])],
        );
        let mut msgs = vec![
            (1u16, 0u32, 10_000_000_000u64, tf_static),
            (2u16, 0u32, 10_000_000_000u64, tf_corrupt),
        ];
        for k in 0..=4u32 {
            let ns = k * 100_000_000;
            let d = encode_joint_state(true, 10, ns, &["shoulder_pan"], &[0.1 * k as f64]);
            msgs.push((3u16, k, 10_000_000_000 + ns as u64, d));
        }
        let mcap_bytes = build_mcap_bytes(
            &[
                (1, "tf2_msgs/msg/TFMessage", "ros2msg"),
                (2, "sensor_msgs/msg/JointState", "ros2msg"),
            ],
            &[(1, 1, "/tf_static", "cdr"), (2, 1, "/tf", "cdr"), (3, 2, "/joint_states", "cdr")],
            &[TestChunkSpec { compression: "", messages: msgs, corrupt_crc: false }],
            true,
        );
        let p = tmp.path().join("static_base.mcap");
        fs::write(&p, &mcap_bytes).unwrap();
        let res = convert_ros2_mcap(
            &p,
            &McapConvertOptions {
                fixed_frame: Some("world".to_string()),
                base_frame: Some("base".to_string()),
                ..Default::default()
            },
            false,
        )
        .unwrap();
        let rec = RobotRecording::from_bytes(&res.tlrec).unwrap();
        assert_eq!(rec.base_pose_tracks[0].robot_id, "*");
        assert!(rec.timeline_gaps.is_empty(), "static base must not create trailing gap");

        // Bind standalone recording to SO-101 GLB and verify Valid at t = duration_ns!
        let so101_glb = fs::read(repo_root().join("examples/robotics/assets/so101.glb")).unwrap();
        let mut model = RobotModel::from_bytes(&so101_glb).unwrap();
        let mut bound = BoundRecording::bind(rec, &model, 0).unwrap();
        assert!(bound.metadata().unmatched_robot_ids.is_empty());
        let end_sample = bound.sample_at(400_000_000, &mut model).unwrap();
        assert_eq!(end_sample.overall_status, ReplayOverallStatus::Valid);
        assert_eq!(end_sample.robot_base_statuses[0], TrackStatus::Valid);
    }

    // 5c. Multi-frame ZSTD (+ skippable frame) and multi-frame LZ4 (+ skippable frame) chunks,
    //     plus valid non-zero Footer `summary_crc` and corrupt `summary_crc` rejection!
    for comp in ["zstd", "lz4"] {
        let mut raw_a = Vec::new();
        let mut raw_b = Vec::new();
        let d0 = encode_joint_state(true, 1, 0, &["j1"], &[0.25]);
        let d1 = encode_joint_state(true, 1, 100_000_000, &["j1"], &[0.75]);
        push_mcap_record(&mut raw_a, 0x05, &encode_message_body(1, 0, 1_000_000_000, &d0));
        push_mcap_record(&mut raw_b, 0x05, &encode_message_body(1, 1, 1_100_000_000, &d1));
        let mut all_raw = raw_a.clone();
        all_raw.extend_from_slice(&raw_b);
        let crc = crc32_ieee(&all_raw);

        let compressed = if comp == "zstd" {
            let mut c = encode_zstd_raw_frame(&raw_a);
            // ZSTD skippable frame (magic 0x184D2A50, 3-byte payload)
            c.extend_from_slice(&0x184d_2a50u32.to_le_bytes());
            c.extend_from_slice(&3u32.to_le_bytes());
            c.extend_from_slice(b"abc");
            c.extend_from_slice(&encode_zstd_raw_frame(&raw_b));
            c
        } else {
            let mut enc1 = lz4_flex::frame::FrameEncoder::new(Vec::new());
            enc1.write_all(&raw_a).unwrap();
            let mut c = enc1.finish().unwrap();
            // LZ4 skippable frame (magic 0x184D2A51, 4-byte payload)
            c.extend_from_slice(&0x184d_2a51u32.to_le_bytes());
            c.extend_from_slice(&4u32.to_le_bytes());
            c.extend_from_slice(b"skip");
            let mut enc2 = lz4_flex::frame::FrameEncoder::new(Vec::new());
            enc2.write_all(&raw_b).unwrap();
            c.extend_from_slice(&enc2.finish().unwrap());
            c
        };

        let mut out = Vec::new();
        out.extend_from_slice(MCAP_MAGIC);
        let mut hdr = Vec::new();
        push_mcap_str(&mut hdr, "ros2");
        push_mcap_str(&mut hdr, "multiframe-test");
        push_mcap_record(&mut out, 0x01, &hdr);
        let chunk_start = out.len() as u64;
        let mut cb = Vec::new();
        cb.extend_from_slice(&1_000_000_000u64.to_le_bytes());
        cb.extend_from_slice(&1_100_000_000u64.to_le_bytes());
        cb.extend_from_slice(&(all_raw.len() as u64).to_le_bytes());
        cb.extend_from_slice(&crc.to_le_bytes());
        push_mcap_str(&mut cb, comp);
        cb.extend_from_slice(&(compressed.len() as u64).to_le_bytes());
        cb.extend_from_slice(&compressed);
        push_mcap_record(&mut out, 0x06, &cb);
        let chunk_len = (out.len() as u64) - chunk_start;
        push_mcap_record(&mut out, 0x0F, &0u32.to_le_bytes());

        let summary_start = out.len() as u64;
        push_mcap_record(
            &mut out,
            0x03,
            &encode_schema_body(1, "sensor_msgs/msg/JointState", "ros2msg", b""),
        );
        push_mcap_record(&mut out, 0x04, &encode_channel_body(1, 1, "/joint_states", "cdr"));
        let mut ci = Vec::new();
        ci.extend_from_slice(&1_000_000_000u64.to_le_bytes());
        ci.extend_from_slice(&1_100_000_000u64.to_le_bytes());
        ci.extend_from_slice(&chunk_start.to_le_bytes());
        ci.extend_from_slice(&chunk_len.to_le_bytes());
        ci.extend_from_slice(&0u32.to_le_bytes());
        ci.extend_from_slice(&0u64.to_le_bytes());
        push_mcap_str(&mut ci, comp);
        ci.extend_from_slice(&(compressed.len() as u64).to_le_bytes());
        ci.extend_from_slice(&(all_raw.len() as u64).to_le_bytes());
        push_mcap_record(&mut out, 0x08, &ci);
        finalize_mcap_with_footer(&mut out, summary_start, true);

        let p = tmp.path().join(format!("multiframe_{comp}.mcap"));
        fs::write(&p, &out).unwrap();
        let res = convert_ros2_mcap(&p, &McapConvertOptions::default(), false).unwrap();
        let rec = RobotRecording::from_bytes(&res.tlrec).unwrap();
        assert_eq!(rec.joint_tracks[0].values.len(), 2);

        // Corrupt Footer summary_crc -> must be rejected!
        let mut bad_crc = out.clone();
        let crc_pos = bad_crc.len() - 8 - 4;
        bad_crc[crc_pos] ^= 0xff;
        let bad_p = tmp.path().join(format!("bad_sumcrc_{comp}.mcap"));
        fs::write(&bad_p, &bad_crc).unwrap();
        let err = convert_ros2_mcap(&bad_p, &McapConvertOptions::default(), false).unwrap_err();
        assert!(err.contains("MCAP Summary CRC-32 mismatch"), "got: {err}");
    }

    // 5d. Duplicate / overlapping ChunkIndex and Schema.id == 0 must be rejected!
    {
        let d0 = encode_joint_state(true, 1, 0, &["j1"], &[0.1]);
        let mut raw = Vec::new();
        push_mcap_record(&mut raw, 0x05, &encode_message_body(1, 0, 1_000_000_000, &d0));
        let mut out = Vec::new();
        out.extend_from_slice(MCAP_MAGIC);
        let mut hdr = Vec::new();
        push_mcap_str(&mut hdr, "ros2");
        push_mcap_str(&mut hdr, "dup-ci");
        push_mcap_record(&mut out, 0x01, &hdr);
        let chunk_start = out.len() as u64;
        let mut cb = Vec::new();
        cb.extend_from_slice(&1_000_000_000u64.to_le_bytes());
        cb.extend_from_slice(&1_000_000_000u64.to_le_bytes());
        cb.extend_from_slice(&(raw.len() as u64).to_le_bytes());
        cb.extend_from_slice(&crc32_ieee(&raw).to_le_bytes());
        push_mcap_str(&mut cb, "");
        cb.extend_from_slice(&(raw.len() as u64).to_le_bytes());
        cb.extend_from_slice(&raw);
        push_mcap_record(&mut out, 0x06, &cb);
        let chunk_len = (out.len() as u64) - chunk_start;
        push_mcap_record(&mut out, 0x0F, &0u32.to_le_bytes());
        let summary_start = out.len() as u64;
        push_mcap_record(
            &mut out,
            0x03,
            &encode_schema_body(1, "sensor_msgs/msg/JointState", "ros2msg", b""),
        );
        push_mcap_record(&mut out, 0x04, &encode_channel_body(1, 1, "/joint_states", "cdr"));
        let mut ci = Vec::new();
        ci.extend_from_slice(&1_000_000_000u64.to_le_bytes());
        ci.extend_from_slice(&1_000_000_000u64.to_le_bytes());
        ci.extend_from_slice(&chunk_start.to_le_bytes());
        ci.extend_from_slice(&chunk_len.to_le_bytes());
        ci.extend_from_slice(&0u32.to_le_bytes());
        ci.extend_from_slice(&0u64.to_le_bytes());
        push_mcap_str(&mut ci, "");
        ci.extend_from_slice(&(raw.len() as u64).to_le_bytes());
        ci.extend_from_slice(&(raw.len() as u64).to_le_bytes());
        // Emit the exact same ChunkIndex twice!
        push_mcap_record(&mut out, 0x08, &ci);
        push_mcap_record(&mut out, 0x08, &ci);
        finalize_mcap_with_footer(&mut out, summary_start, false);

        let p = tmp.path().join("dup_ci.mcap");
        fs::write(&p, &out).unwrap();
        let err = convert_ros2_mcap(&p, &McapConvertOptions::default(), false).unwrap_err();
        assert!(err.contains("overlapping or duplicate"), "got: {err}");

        // Schema id == 0 must be rejected!
        let bad_schema = build_mcap_bytes(
            &[(0, "sensor_msgs/msg/JointState", "ros2msg")],
            &[(1, 0, "/joint_states", "cdr")],
            &[],
            true,
        );
        let p0 = tmp.path().join("schema0.mcap");
        fs::write(&p0, &bad_schema).unwrap();
        let err = convert_ros2_mcap(&p0, &McapConvertOptions::default(), false).unwrap_err();
        assert!(err.contains("schema_id 0 is reserved"), "got: {err}");
    }

    // 5e. Mixed chunked + unchunked OP_MESSAGE compliance (unchunked `/tf_static` + chunked `/joint_states`
    //     + skipped camera chunk).
    {
        let mut out = Vec::new();
        out.extend_from_slice(MCAP_MAGIC);
        let mut hdr = Vec::new();
        push_mcap_str(&mut hdr, "ros2");
        push_mcap_str(&mut hdr, "mixed-test");
        push_mcap_record(&mut out, 0x01, &hdr);
        push_mcap_record(
            &mut out,
            0x03,
            &encode_schema_body(1, "sensor_msgs/msg/JointState", "ros2msg", b""),
        );
        push_mcap_record(
            &mut out,
            0x03,
            &encode_schema_body(2, "tf2_msgs/msg/TFMessage", "ros2msg", b""),
        );
        push_mcap_record(
            &mut out,
            0x03,
            &encode_schema_body(3, "sensor_msgs/msg/Image", "ros2msg", b""),
        );
        push_mcap_record(&mut out, 0x04, &encode_channel_body(1, 1, "/joint_states", "cdr"));
        push_mcap_record(&mut out, 0x04, &encode_channel_body(2, 2, "/tf_static", "cdr"));
        push_mcap_record(&mut out, 0x04, &encode_channel_body(3, 3, "/camera", "cdr"));

        // Top-level unchunked `/tf_static` message!
        let tf_st = encode_tf_message(
            true,
            &[(1, 0, "map", "base", [3.0, 0.0, 0.0], [0.0, 0.0, 0.0, 1.0])],
        );
        push_mcap_record(&mut out, 0x05, &encode_message_body(2, 0, 1_000_000_000, &tf_st));

        // Chunk 1: camera only (skipped!)
        let mut cam_raw = Vec::new();
        push_mcap_record(
            &mut cam_raw,
            0x05,
            &encode_message_body(3, 0, 1_000_000_000, &[9u8; 256]),
        );
        let c1_start = out.len() as u64;
        let mut cb1 = Vec::new();
        cb1.extend_from_slice(&1_000_000_000u64.to_le_bytes());
        cb1.extend_from_slice(&1_000_000_000u64.to_le_bytes());
        cb1.extend_from_slice(&(cam_raw.len() as u64).to_le_bytes());
        cb1.extend_from_slice(&crc32_ieee(&cam_raw).to_le_bytes());
        push_mcap_str(&mut cb1, "");
        cb1.extend_from_slice(&(cam_raw.len() as u64).to_le_bytes());
        cb1.extend_from_slice(&cam_raw);
        push_mcap_record(&mut out, 0x06, &cb1);
        let c1_len = (out.len() as u64) - c1_start;

        // Chunk 2: JointState
        let mut js_raw = Vec::new();
        let d0 = encode_joint_state(true, 1, 0, &["j1"], &[0.5]);
        let d1 = encode_joint_state(true, 1, 200_000_000, &["j1"], &[1.0]);
        push_mcap_record(&mut js_raw, 0x05, &encode_message_body(1, 0, 1_000_000_000, &d0));
        push_mcap_record(&mut js_raw, 0x05, &encode_message_body(1, 1, 1_200_000_000, &d1));
        let c2_start = out.len() as u64;
        let mut cb2 = Vec::new();
        cb2.extend_from_slice(&1_000_000_000u64.to_le_bytes());
        cb2.extend_from_slice(&1_200_000_000u64.to_le_bytes());
        cb2.extend_from_slice(&(js_raw.len() as u64).to_le_bytes());
        cb2.extend_from_slice(&crc32_ieee(&js_raw).to_le_bytes());
        push_mcap_str(&mut cb2, "");
        cb2.extend_from_slice(&(js_raw.len() as u64).to_le_bytes());
        cb2.extend_from_slice(&js_raw);
        push_mcap_record(&mut out, 0x06, &cb2);
        let c2_len = (out.len() as u64) - c2_start;
        push_mcap_record(&mut out, 0x0F, &0u32.to_le_bytes());

        let summary_start = out.len() as u64;
        push_mcap_record(
            &mut out,
            0x03,
            &encode_schema_body(1, "sensor_msgs/msg/JointState", "ros2msg", b""),
        );
        push_mcap_record(
            &mut out,
            0x03,
            &encode_schema_body(2, "tf2_msgs/msg/TFMessage", "ros2msg", b""),
        );
        push_mcap_record(
            &mut out,
            0x03,
            &encode_schema_body(3, "sensor_msgs/msg/Image", "ros2msg", b""),
        );
        push_mcap_record(&mut out, 0x04, &encode_channel_body(1, 1, "/joint_states", "cdr"));
        push_mcap_record(&mut out, 0x04, &encode_channel_body(2, 2, "/tf_static", "cdr"));
        push_mcap_record(&mut out, 0x04, &encode_channel_body(3, 3, "/camera", "cdr"));

        for (start, len, ch_id, rlen) in
            [(c1_start, c1_len, 3u16, cam_raw.len()), (c2_start, c2_len, 1u16, js_raw.len())]
        {
            let mut ci = Vec::new();
            ci.extend_from_slice(&1_000_000_000u64.to_le_bytes());
            ci.extend_from_slice(&1_200_000_000u64.to_le_bytes());
            ci.extend_from_slice(&start.to_le_bytes());
            ci.extend_from_slice(&len.to_le_bytes());
            let mut m = Vec::new();
            m.extend_from_slice(&ch_id.to_le_bytes());
            m.extend_from_slice(&0u64.to_le_bytes());
            ci.extend_from_slice(&(m.len() as u32).to_le_bytes());
            ci.extend_from_slice(&m);
            ci.extend_from_slice(&0u64.to_le_bytes());
            push_mcap_str(&mut ci, "");
            ci.extend_from_slice(&(rlen as u64).to_le_bytes());
            ci.extend_from_slice(&(rlen as u64).to_le_bytes());
            push_mcap_record(&mut out, 0x08, &ci);
        }
        finalize_mcap_with_footer(&mut out, summary_start, true);

        let p = tmp.path().join("mixed.mcap");
        fs::write(&p, &out).unwrap();
        let res = convert_ros2_mcap(
            &p,
            &McapConvertOptions {
                fixed_frame: Some("map".to_string()),
                base_frame: Some("base".to_string()),
                ..Default::default()
            },
            false,
        )
        .unwrap();
        assert_eq!(res.stats.chunks_skipped, 1);
        assert_eq!(res.stats.chunks_read, 1);
        assert_eq!(res.stats.joint_track_count, 1);
        assert_eq!(res.stats.base_pose_track_count, 1);
    }

    // 5f. f32 overflow (`1e40`) strips with `--f64` hint under default F32 + multi-topic warning
    //     + sub-nanosecond `--gap-threshold` CLI exit code 2.
    {
        let msgs = vec![
            (1u16, 0u32, 1_000_000_000u64, encode_joint_state(true, 1, 0, &["j1"], &[0.5])),
            (
                1u16,
                1u32,
                1_100_000_000u64,
                encode_joint_state(true, 1, 100_000_000, &["j1"], &[1e40]),
            ),
            (
                2u16,
                0u32,
                1_200_000_000u64,
                encode_joint_state(true, 1, 200_000_000, &["j1"], &[0.7]),
            ),
        ];
        let mcap_bytes = build_mcap_bytes(
            &[(1, "sensor_msgs/msg/JointState", "ros2msg")],
            &[(1, 1, "/joint_states", "cdr"), (2, 1, "/command/joint_states", "cdr")],
            &[TestChunkSpec { compression: "", messages: msgs, corrupt_crc: false }],
            true,
        );
        let p = tmp.path().join("f32_overflow_multitopic.mcap");
        fs::write(&p, &mcap_bytes).unwrap();

        let res = convert_ros2_mcap(&p, &McapConvertOptions::default(), false).unwrap();
        assert!(res.stats.warnings.iter().any(|w| w.contains("--f64")));
        assert!(res.stats.warnings.iter().any(|w| w.contains("--joint-topic")));
        let rec = RobotRecording::from_bytes(&res.tlrec).unwrap();
        assert_eq!(rec.time_tables[0].gaps, vec![[0, 200_000_000]]);

        let cli_res = Command::new(cli_bin())
            .args([
                "mcap",
                "convert",
                p.to_str().unwrap(),
                "-o",
                tmp.path().join("x.tlrec").to_str().unwrap(),
                "--gap-threshold",
                "1e-12",
            ])
            .output()
            .unwrap();
        assert_eq!(cli_res.status.code(), Some(2));
    }

    // 5g. Negative ROS header.stamp.sec paired with large log_time must not panic on i64 subtraction!
    {
        let mut tree = three_live_robotics_cli::mcap::tf_tree::TfTree::default();
        tree.add_dynamic_transform(
            -2_000_000_000_000_000_000,
            "map",
            "odom",
            [0.0, 0.0, 0.0],
            [0.0, 0.0, 0.0, 1.0],
        )
        .unwrap();
        tree.add_dynamic_transform(
            8_000_000_000_000_000_000,
            "map",
            "odom",
            [1.0, 0.0, 0.0],
            [0.0, 0.0, 0.0, 1.0],
        )
        .unwrap();
        tree.add_dynamic_transform(0, "odom", "base", [0.0, 0.0, 0.0], [0.0, 0.0, 0.0, 1.0])
            .unwrap();
        // Should cleanly resolve (either gap or valid interpolation) without panicking!
        let _ = tree.resolve_base_track("map", "base", GapPolicy::Auto, false);
    }

    // 5h. ZSTD 128 MiB window bomb frame must be rejected cleanly without allocating 128 MiB!
    {
        // ZSTD frame with Single_Segment=0, Window_Descriptor=0xC0 -> exponent=24 (1 << (10+24) = 16 GiB? Let's use 128 MiB: exp=17 -> 17<<3 = 0x88 => 1<<(10+17)=128 MiB!)
        let mut z = vec![0x28, 0xb5, 0x2f, 0xfd, 0x00, 0x88]; // magic, FHD=0, WD=0x88 (128 MiB window)
        z.extend_from_slice(&1u32.to_le_bytes()[..3]); // empty last raw block
        let mut out = Vec::new();
        out.extend_from_slice(MCAP_MAGIC);
        let mut hdr = Vec::new();
        push_mcap_str(&mut hdr, "ros2");
        push_mcap_str(&mut hdr, "winbomb");
        push_mcap_record(&mut out, 0x01, &hdr);
        let mut cb = Vec::new();
        cb.extend_from_slice(&0u64.to_le_bytes());
        cb.extend_from_slice(&0u64.to_le_bytes());
        cb.extend_from_slice(&16u64.to_le_bytes());
        cb.extend_from_slice(&0u32.to_le_bytes());
        push_mcap_str(&mut cb, "zstd");
        cb.extend_from_slice(&(z.len() as u64).to_le_bytes());
        cb.extend_from_slice(&z);
        push_mcap_record(&mut out, 0x06, &cb);
        finalize_mcap_with_footer(&mut out, 0, false);

        let p = tmp.path().join("winbomb.mcap");
        fs::write(&p, &out).unwrap();
        let err = convert_ros2_mcap(&p, &McapConvertOptions::default(), false).unwrap_err();
        assert!(err.contains("WindowSizeTooBig") || err.contains("window"), "got: {err}");
    }
}
