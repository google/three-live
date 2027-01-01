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

//! Comprehensive unit & integration tests for Gemini Robotics SDK (`safari_sdk`) MCAP
//! ingestion: Protobuf wire decoding, zero-alloc `bytes_list` camera-frame skipping,
//! sharded episode directories, `--episode`, `--proprio-key`, `--joint-map` / `--joint-map-file`,
//! positional auto-binding against `--robot`, `Joints`/`JointsTrajectory`, `RobotBase`,
//! `Transform`/`Transforms`, `/action` step interpolation, and hostile protobuf hardening.

use serde_json::Value;
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use three_live_robotics::{
    extract_embedded_recording_from_glb, BoundRecording, ReplayOverallStatus, RobotModel,
    RobotRecording, TrackInterpolation, TrackStatus,
};
use three_live_robotics_cli::inspect::inspect_mcap_dir;
use three_live_robotics_cli::mcap::proto::{
    decode_safari_joints, decode_safari_joints_trajectory, decode_safari_robot_base,
    decode_safari_session, decode_safari_transforms, decode_tf_example,
};
use three_live_robotics_cli::mcap::{
    convert_mcap, parse_joint_map_spec, GapPolicy, McapConvertOptions, MCAP_MAGIC,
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
// Minimal pure-Rust Protobuf wire builders (matching `google-deepmind/gemini-robotics-sdk`)
// ---------------------------------------------------------------------------

fn pb_varint(out: &mut Vec<u8>, mut v: u64) {
    loop {
        let byte = (v & 0x7f) as u8;
        v >>= 7;
        if v == 0 {
            out.push(byte);
            break;
        }
        out.push(byte | 0x80);
    }
}

fn pb_tag(out: &mut Vec<u8>, field: u32, wire: u8) {
    pb_varint(out, ((field as u64) << 3) | (wire as u64));
}

fn pb_bytes(out: &mut Vec<u8>, field: u32, data: &[u8]) {
    pb_tag(out, field, 2);
    pb_varint(out, data.len() as u64);
    out.extend_from_slice(data);
}

fn pb_str(out: &mut Vec<u8>, field: u32, s: &str) {
    pb_bytes(out, field, s.as_bytes());
}

fn pb_packed_f32(out: &mut Vec<u8>, field: u32, vals: &[f32]) {
    let mut raw = Vec::with_capacity(vals.len() * 4);
    for &v in vals {
        raw.extend_from_slice(&v.to_le_bytes());
    }
    pb_bytes(out, field, &raw);
}

fn pb_packed_f64(out: &mut Vec<u8>, field: u32, vals: &[f64]) {
    let mut raw = Vec::with_capacity(vals.len() * 8);
    for &v in vals {
        raw.extend_from_slice(&v.to_le_bytes());
    }
    pb_bytes(out, field, &raw);
}

fn pb_packed_i64(out: &mut Vec<u8>, field: u32, vals: &[i64]) {
    let mut raw = Vec::new();
    for &v in vals {
        pb_varint(&mut raw, v as u64);
    }
    pb_bytes(out, field, &raw);
}

fn encode_session(task_id: &str, proprio_keys: &[&str], label_instr: Option<&str>) -> Vec<u8> {
    let mut out = Vec::new();
    if !proprio_keys.is_empty() {
        let mut list_val = Vec::new();
        for &k in proprio_keys {
            let mut val = Vec::new();
            pb_str(&mut val, 3, k); // Value.string_value = 3
            pb_bytes(&mut list_val, 1, &val); // ListValue.values = 1
        }
        let mut outer_val = Vec::new();
        pb_bytes(&mut outer_val, 6, &list_val); // Value.list_value = 6
        let mut label = Vec::new();
        pb_str(&mut label, 1, "proprioceptive_observation_keys");
        pb_bytes(&mut label, 2, &outer_val);
        pb_bytes(&mut out, 4, &label); // Session.labels = 4
    }
    if let Some(instr) = label_instr {
        let mut outer_val = Vec::new();
        pb_str(&mut outer_val, 3, instr);
        let mut label = Vec::new();
        pb_str(&mut label, 1, "task_instruction");
        pb_bytes(&mut label, 2, &outer_val);
        pb_bytes(&mut out, 4, &label);
    }
    if !task_id.is_empty() {
        pb_str(&mut out, 5, task_id); // Session.task_id = 5
    }
    out
}

enum TfFeat<'a> {
    Floats(&'a [f32]),
    Ints(&'a [i64]),
    Bytes(&'a [u8]),
}

fn encode_tf_example(entries: &[(&str, TfFeat<'_>)]) -> Vec<u8> {
    let mut features = Vec::new();
    for (k, feat) in entries {
        let mut fmsg = Vec::new();
        match feat {
            TfFeat::Bytes(b) => {
                let mut bl = Vec::new();
                pb_bytes(&mut bl, 1, b);
                pb_bytes(&mut fmsg, 1, &bl);
            }
            TfFeat::Floats(vals) => {
                let mut fl = Vec::new();
                pb_packed_f32(&mut fl, 1, vals);
                pb_bytes(&mut fmsg, 2, &fl);
            }
            TfFeat::Ints(vals) => {
                let mut il = Vec::new();
                pb_packed_i64(&mut il, 1, vals);
                pb_bytes(&mut fmsg, 3, &il);
            }
        }
        let mut map_entry = Vec::new();
        pb_str(&mut map_entry, 1, k);
        pb_bytes(&mut map_entry, 2, &fmsg);
        pb_bytes(&mut features, 1, &map_entry);
    }
    let mut ex = Vec::new();
    pb_bytes(&mut ex, 1, &features);
    ex
}

fn encode_safari_joints(names: &[&str], positions: &[f64]) -> Vec<u8> {
    let mut out = Vec::new();
    pb_packed_f64(&mut out, 1, positions);
    for &n in names {
        pb_str(&mut out, 12, n);
    }
    out
}

fn encode_safari_joints_trajectory(
    joint_names: &[&str],
    start_time_nsec: i64,
    dts: &[i64],
    points: &[&[f64]],
) -> Vec<u8> {
    let mut out = Vec::new();
    for &p in points {
        let pt = encode_safari_joints(&[], p);
        pb_bytes(&mut out, 1, &pt);
    }
    pb_packed_i64(&mut out, 2, dts);
    if start_time_nsec != 0 {
        pb_tag(&mut out, 4, 0);
        pb_varint(&mut out, start_time_nsec as u64);
    }
    for &n in joint_names {
        pb_str(&mut out, 5, n);
    }
    out
}

fn encode_safari_robot_base(
    source_frame: &str,
    frame_name: &str,
    pos: [f64; 3],
    quat_xyzw: [f64; 4],
) -> Vec<u8> {
    let mut pose = Vec::new();
    pb_packed_f64(&mut pose, 1, &pos);
    pb_packed_f64(&mut pose, 2, &quat_xyzw);
    if !source_frame.is_empty() {
        pb_str(&mut pose, 3, source_frame);
    }
    let mut rb = Vec::new();
    pb_bytes(&mut rb, 1, &pose);
    if !frame_name.is_empty() {
        pb_str(&mut rb, 4, frame_name);
    }
    rb
}

fn encode_safari_transform(
    src_frame: &str,
    dst_frame: &str,
    t: [f64; 3],
    q_xyzw: [f64; 4],
) -> Vec<u8> {
    let mut tf = Vec::new();
    pb_packed_f64(&mut tf, 1, &t);
    pb_packed_f64(&mut tf, 2, &q_xyzw);
    pb_str(&mut tf, 3, src_frame);
    pb_str(&mut tf, 4, dst_frame);
    tf
}

// ---------------------------------------------------------------------------
// Minimal pure-Rust MCAP v0 builder for protobuf streams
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

type TestMsg = (u16, u32, u64, Vec<u8>);

fn build_mcap_proto(
    schemas: &[(u16, &str)],
    channels: &[(u16, u16, &str)],
    chunks: &[Vec<TestMsg>],
) -> Vec<u8> {
    let mut out = Vec::new();
    out.extend_from_slice(MCAP_MAGIC);

    let mut hdr = Vec::new();
    push_mcap_str(&mut hdr, "");
    push_mcap_str(&mut hdr, "safari-sdk-test");
    push_mcap_record(&mut out, 0x01, &hdr);

    let encode_schema = |id: u16, name: &str| {
        let mut b = Vec::new();
        b.extend_from_slice(&id.to_le_bytes());
        push_mcap_str(&mut b, name);
        push_mcap_str(&mut b, "protobuf");
        b.extend_from_slice(&0u32.to_le_bytes());
        b
    };
    let encode_channel = |id: u16, sid: u16, topic: &str| {
        let mut b = Vec::new();
        b.extend_from_slice(&id.to_le_bytes());
        b.extend_from_slice(&sid.to_le_bytes());
        push_mcap_str(&mut b, topic);
        push_mcap_str(&mut b, "protobuf");
        b.extend_from_slice(&0u32.to_le_bytes());
        b
    };

    for &(id, name) in schemas {
        push_mcap_record(&mut out, 0x03, &encode_schema(id, name));
    }
    for &(id, sid, topic) in channels {
        push_mcap_record(&mut out, 0x04, &encode_channel(id, sid, topic));
    }

    let mut chunk_index_bodies: Vec<Vec<u8>> = Vec::new();
    let mut ch_counts: BTreeMap<u16, u64> = BTreeMap::new();
    let mut total_msgs = 0u64;
    let mut global_min = u64::MAX;
    let mut global_max = 0u64;

    for msgs in chunks {
        let mut raw = Vec::new();
        let mut cmin = u64::MAX;
        let mut cmax = 0u64;
        let mut chunk_ch_ids: Vec<u16> = Vec::new();

        for &(cid, seq, ts, ref data) in msgs {
            cmin = cmin.min(ts);
            cmax = cmax.max(ts);
            global_min = global_min.min(ts);
            global_max = global_max.max(ts);
            total_msgs += 1;
            *ch_counts.entry(cid).or_default() += 1;
            if !chunk_ch_ids.contains(&cid) {
                chunk_ch_ids.push(cid);
            }
            let mut mb = Vec::with_capacity(22 + data.len());
            mb.extend_from_slice(&cid.to_le_bytes());
            mb.extend_from_slice(&seq.to_le_bytes());
            mb.extend_from_slice(&ts.to_le_bytes());
            mb.extend_from_slice(&ts.to_le_bytes());
            mb.extend_from_slice(data);
            push_mcap_record(&mut raw, 0x05, &mb);
        }
        if cmin == u64::MAX {
            cmin = 0;
        }
        let crc = crc32_ieee(&raw);
        let compressed = lz4_flex::frame::FrameEncoder::new(Vec::new());
        let mut enc = compressed;
        std::io::Write::write_all(&mut enc, &raw).unwrap();
        let comp = enc.finish().unwrap();

        let mut chunk_body = Vec::new();
        chunk_body.extend_from_slice(&cmin.to_le_bytes());
        chunk_body.extend_from_slice(&cmax.to_le_bytes());
        chunk_body.extend_from_slice(&(raw.len() as u64).to_le_bytes());
        chunk_body.extend_from_slice(&crc.to_le_bytes());
        push_mcap_str(&mut chunk_body, "lz4");
        chunk_body.extend_from_slice(&(comp.len() as u64).to_le_bytes());
        chunk_body.extend_from_slice(&comp);

        let chunk_start = out.len() as u64;
        push_mcap_record(&mut out, 0x06, &chunk_body);
        let chunk_len = (out.len() as u64) - chunk_start;

        let mut ci = Vec::new();
        ci.extend_from_slice(&cmin.to_le_bytes());
        ci.extend_from_slice(&cmax.to_le_bytes());
        ci.extend_from_slice(&chunk_start.to_le_bytes());
        ci.extend_from_slice(&chunk_len.to_le_bytes());
        ci.extend_from_slice(&((chunk_ch_ids.len() * 10) as u32).to_le_bytes());
        for cid in &chunk_ch_ids {
            ci.extend_from_slice(&cid.to_le_bytes());
            ci.extend_from_slice(&0u64.to_le_bytes());
        }
        ci.extend_from_slice(&0u64.to_le_bytes());
        push_mcap_str(&mut ci, "lz4");
        ci.extend_from_slice(&(comp.len() as u64).to_le_bytes());
        ci.extend_from_slice(&(raw.len() as u64).to_le_bytes());
        chunk_index_bodies.push(ci);
    }

    push_mcap_record(&mut out, 0x0F, &0u32.to_le_bytes()); // DataEnd
    let summary_start = out.len() as u64;
    for &(id, name) in schemas {
        push_mcap_record(&mut out, 0x03, &encode_schema(id, name));
    }
    for &(id, sid, topic) in channels {
        push_mcap_record(&mut out, 0x04, &encode_channel(id, sid, topic));
    }
    for ci in &chunk_index_bodies {
        push_mcap_record(&mut out, 0x08, ci);
    }
    let mut stats = Vec::new();
    stats.extend_from_slice(&total_msgs.to_le_bytes());
    stats.extend_from_slice(&(schemas.len() as u16).to_le_bytes());
    stats.extend_from_slice(&(channels.len() as u32).to_le_bytes());
    stats.extend_from_slice(&0u32.to_le_bytes());
    stats.extend_from_slice(&0u32.to_le_bytes());
    stats.extend_from_slice(&(chunks.len() as u32).to_le_bytes());
    stats.extend_from_slice(&(if global_min == u64::MAX { 0 } else { global_min }).to_le_bytes());
    stats.extend_from_slice(&global_max.to_le_bytes());
    stats.extend_from_slice(&((ch_counts.len() * 10) as u32).to_le_bytes());
    for (cid, cnt) in &ch_counts {
        stats.extend_from_slice(&cid.to_le_bytes());
        stats.extend_from_slice(&cnt.to_le_bytes());
    }
    push_mcap_record(&mut out, 0x0B, &stats);

    // MCAP spec: summary_crc covers from summary_start through the first 16 bytes of Footer body!
    out.push(0x02);
    out.extend_from_slice(&20u64.to_le_bytes());
    out.extend_from_slice(&summary_start.to_le_bytes());
    out.extend_from_slice(&0u64.to_le_bytes());
    let summary_crc = crc32_ieee(&out[summary_start as usize..]);
    out.extend_from_slice(&summary_crc.to_le_bytes());
    out.extend_from_slice(MCAP_MAGIC);
    out
}

#[test]
fn safari_sharded_episode_session_zero_alloc_camera_skip_and_so101_embed() {
    let dir = TempDir::new("safari-shards");
    let so101 = repo_root().join("examples/robotics/assets/so101.glb");
    let schemas = &[
        (1, "safari_sdk.protos.logging.Session"),
        (2, "tensorflow.Example"),
        (3, "sensor_msgs/msg/Image"),
    ];
    let channels = &[(1, 1, "/session"), (2, 2, "/timestep"), (3, 3, "/camera/rgb")];
    let base_ts: u64 = 1_735_718_400_000_000_000;
    let fake_jpeg = vec![0xFFu8; 64 * 1024];

    // Shard 0: /session + camera-only chunk (skipped by ChunkIndex) + timesteps 0..300 ms
    let sess_bytes = encode_session("pick_cube_v1", &["joints_pos"], None);
    let mut s0_msgs = vec![(1u16, 0u32, base_ts, sess_bytes)];
    for (i, ms) in [0u64, 100, 200, 300].into_iter().enumerate() {
        let ex = encode_tf_example(&[
            ("observation/images/overhead_cam", TfFeat::Bytes(&fake_jpeg)),
            ("observation/images/wrist_cam", TfFeat::Bytes(&fake_jpeg)),
            ("observation/task_instruction", TfFeat::Bytes(b"pick up the red cube")),
            (
                "observation/joints_pos",
                TfFeat::Floats(&[ms as f32 * 0.001, -0.2, 0.4, 0.1, 0.0, 0.5]),
            ),
        ]);
        s0_msgs.push((2, i as u32 + 1, base_ts + ms * 1_000_000, ex));
    }
    let cam_chunk = vec![(3u16, 0u32, base_ts, vec![0xAAu8; 32 * 1024])];
    let shard0 = build_mcap_proto(schemas, channels, &[cam_chunk, s0_msgs]);
    fs::write(dir.path().join("episode_abc123_shard0.mcap"), shard0).unwrap();

    // Shard 1: explicit 1.2s gap (300 ms -> 1500 ms), then timesteps 1500..1800 ms
    let mut s1_msgs = Vec::new();
    for (i, ms) in [1500u64, 1600, 1700, 1800].into_iter().enumerate() {
        let ex = encode_tf_example(&[
            ("observation/images/overhead_cam", TfFeat::Bytes(&fake_jpeg)),
            (
                "observation/joints_pos",
                TfFeat::Floats(&[ms as f32 * 0.001, -0.1, 0.3, 0.2, 0.0, 0.8]),
            ),
        ]);
        s1_msgs.push((2, i as u32, base_ts + ms * 1_000_000, ex));
    }
    let shard1 = build_mcap_proto(schemas, channels, &[s1_msgs]);
    fs::write(dir.path().join("episode_abc123_shard1.mcap"), shard1).unwrap();

    // Also add a second episode to verify multi-episode detection + `--episode` selection!
    let other_ex = encode_tf_example(&[(
        "observation/joints_pos",
        TfFeat::Floats(&[0.0, 0.0, 0.0, 0.0, 0.0, 0.0]),
    )]);
    let other_shard = build_mcap_proto(schemas, channels, &[vec![(2, 0, base_ts, other_ex)]]);
    fs::write(dir.path().join("episode_zzz999_shard0.mcap"), other_shard).unwrap();

    // 1. Directory inspect lists both episodes with shard counts
    let dir_info = inspect_mcap_dir(dir.path()).expect("inspect dir");
    assert_eq!(dir_info.format, "mcap-directory");
    assert_eq!(dir_info.episodes.len(), 2);
    assert_eq!(dir_info.episodes[0].episode_id, "episode_abc123");
    assert_eq!(dir_info.episodes[0].shard_count, 2);

    // 2. Converting multi-episode dir without --episode fails cleanly with available IDs
    let err = convert_mcap(
        dir.path(),
        &McapConvertOptions { robot_glb: Some(so101.clone()), ..Default::default() },
        false,
    )
    .expect_err("multi-episode dir must require --episode");
    assert!(err.contains("--episode"), "got: {err}");
    assert!(err.contains("episode_abc123"), "got: {err}");

    // 3. Converting with `--episode abc123` + `--robot so101.glb` + `--embed-into` succeeds!
    let res = convert_mcap(
        dir.path(),
        &McapConvertOptions {
            robot_glb: Some(so101.clone()),
            episode: Some("abc123".to_string()),
            ..Default::default()
        },
        true,
    )
    .expect("convert sharded safari episode");

    assert_eq!(res.stats.source_format, "safari-mcap");
    assert_eq!(res.stats.shards_read, 2);
    assert_eq!(res.stats.matched_joint_count, Some(6));
    assert!(res.stats.chunks_skipped >= 1, "camera-only chunk must be skipped");
    assert_eq!(
        res.stats.skipped_bytes_features, 12,
        "4*2 camera features in shard0 + 4*1 in shard1 must be skipped zero-alloc"
    );

    let rec = RobotRecording::from_bytes(&res.tlrec).unwrap();
    assert_eq!(rec.source_format, "safari-mcap");
    assert_eq!(rec.metadata.task_id.as_deref(), Some("pick_cube_v1"));
    assert_eq!(rec.metadata.task_instruction.as_deref(), Some("pick up the red cube"));
    assert_eq!(rec.duration_ns, 1_800_000_000);
    assert_eq!(rec.timeline_gaps.len(), 1);
    assert_eq!(rec.timeline_gaps[0].start_ns, 300_000_000);
    assert_eq!(rec.timeline_gaps[0].end_ns, 1_500_000_000);

    // Verify embedded GLB round-trip & deterministic gap hold
    let emb = res.embedded_glb.expect("embedded glb");
    let mut model = RobotModel::from_bytes(&emb).unwrap();
    let emb_rec =
        RobotRecording::from_bytes(extract_embedded_recording_from_glb(&emb).unwrap().unwrap())
            .unwrap();
    let mut bound = BoundRecording::bind(emb_rec, &model, 0).unwrap();
    let in_gap = bound.sample_at(900_000_000, &mut model).unwrap();
    assert_eq!(in_gap.overall_status, ReplayOverallStatus::AllGap);
    assert_eq!(in_gap.joint_statuses[0], TrackStatus::Gap);
    // Holds last sample before gap (t=300 ms -> shoulder_pan = 0.3 rad)
    assert!((in_gap.solve.resolved_joints[0] - 0.3).abs() < 1e-6);
}

#[test]
fn safari_joint_map_action_step_joints_trajectory_robot_base_and_transform() {
    let dir = TempDir::new("safari-features");
    let base_ts: u64 = 10_000_000_000;

    // 1. `/action` (`tensorflow.Example`) with `--joint-map-file` (scale + offset) -> Step interpolation!
    let schemas_act = &[(1, "tensorflow.Example")];
    let channels_act = &[(1, 1, "/action")];
    let act_msgs = vec![
        (1, 0, base_ts, encode_tf_example(&[("action/cmd", TfFeat::Ints(&[10, 20, 30]))])),
        (
            1,
            1,
            base_ts + 200_000_000,
            encode_tf_example(&[("action/cmd", TfFeat::Ints(&[50, 60, 70]))]),
        ),
    ];
    let act_path = dir.path().join("action.mcap");
    fs::write(&act_path, build_mcap_proto(schemas_act, channels_act, &[act_msgs])).unwrap();

    let map_path = dir.path().join("jmap.json");
    fs::write(
        &map_path,
        r#"{ "shoulder_pan": { "index": 2, "scale": 0.01, "offset": -0.1 }, "gripper": 0 }"#,
    )
    .unwrap();
    let tlrec_act = dir.path().join("action.tlrec");
    let out = Command::new(cli_bin())
        .args([
            "mcap",
            "convert",
            act_path.to_str().unwrap(),
            "--joint-topic",
            "/action",
            "--proprio-key",
            "action/cmd",
            "--joint-map-file",
            map_path.to_str().unwrap(),
            "-o",
            tlrec_act.to_str().unwrap(),
        ])
        .output()
        .expect("run cli");
    assert!(out.status.success(), "stderr={}", String::from_utf8_lossy(&out.stderr));
    let rec_act = RobotRecording::from_bytes(&fs::read(&tlrec_act).unwrap()).unwrap();
    let sp = rec_act.joint_tracks.iter().find(|t| t.joint_id == "shoulder_pan").unwrap();
    assert_eq!(sp.interpolation, TrackInterpolation::Step);
    assert!((sp.values[0] - (30.0 * 0.01 - 0.1)).abs() < 1e-6);
    assert!((sp.values[1] - (70.0 * 0.01 - 0.1)).abs() < 1e-6);

    // 2. `safari_sdk.protos.Joints` + `RobotBase` (auto base pose WITHOUT --fixed-frame!) + --zero-origin
    let schemas_rb = &[(1, "safari_sdk.protos.Joints"), (2, "safari_sdk.protos.logging.RobotBase")];
    let channels_rb = &[(1, 1, "/joints"), (2, 2, "/robot_base")];
    let rb_msgs = vec![
        (1, 0, base_ts, encode_safari_joints(&["j0", "j1"], &[0.25, -0.5])),
        (
            2,
            0,
            base_ts,
            encode_safari_robot_base("world", "base_link", [10.0, 2.0, 0.0], [0.0, 0.0, 0.0, 1.0]),
        ),
        (1, 1, base_ts + 100_000_000, encode_safari_joints(&["j0", "j1"], &[0.75, 0.5])),
        (
            2,
            1,
            base_ts + 100_000_000,
            encode_safari_robot_base("world", "base_link", [11.5, 2.0, 0.0], [0.0, 0.0, 0.0, 1.0]),
        ),
    ];
    let rb_path = dir.path().join("robot_base.mcap");
    fs::write(&rb_path, build_mcap_proto(schemas_rb, channels_rb, &[rb_msgs])).unwrap();
    let res_rb = convert_mcap(
        &rb_path,
        &McapConvertOptions { zero_origin: true, ..Default::default() },
        false,
    )
    .expect("convert RobotBase");
    // Must NOT emit false warning about `--zero-origin` having no effect!
    assert!(
        !res_rb.stats.warnings.iter().any(|w| w.contains("--zero-origin")),
        "unexpected warning: {:?}",
        res_rb.stats.warnings
    );
    let rec_rb = RobotRecording::from_bytes(&res_rb.tlrec).unwrap();
    assert_eq!(rec_rb.base_pose_tracks.len(), 1);
    assert_eq!(rec_rb.metadata.fixed_frame.as_deref(), Some("world"));
    assert_eq!(rec_rb.metadata.origin_offset_ros, Some([10.0, 2.0, 0.0]));
    // First base pose zeroed to [0, 0, 0], second at [1.5, 0, 0]
    assert!((rec_rb.base_pose_tracks[0].poses[0].translation[0]).abs() < 1e-12);
    assert!((rec_rb.base_pose_tracks[0].poses[1].translation[0] - 1.5).abs() < 1e-12);

    // 3. `safari_sdk.protos.JointsTrajectory` + `safari_sdk.protos.Transform`
    let schemas_tr =
        &[(1, "safari_sdk.protos.JointsTrajectory"), (2, "safari_sdk.protos.Transform")];
    let channels_tr = &[(1, 1, "/traj"), (2, 2, "/transforms")];
    let tr_msgs = vec![
        (
            1,
            0,
            base_ts,
            encode_safari_joints_trajectory(
                &["arm_0"],
                base_ts as i64,
                &[0, 50_000_000, 50_000_000],
                &[&[0.1], &[0.2], &[0.3]],
            ),
        ),
        (
            2,
            0,
            base_ts,
            encode_safari_transform("base", "map", [1.0, 0.0, 0.0], [0.0, 0.0, 0.0, 1.0]),
        ),
        (
            2,
            1,
            base_ts + 100_000_000,
            encode_safari_transform("base", "map", [2.0, 0.0, 0.0], [0.0, 0.0, 0.0, 1.0]),
        ),
    ];
    let tr_path = dir.path().join("traj_tf.mcap");
    fs::write(&tr_path, build_mcap_proto(schemas_tr, channels_tr, &[tr_msgs])).unwrap();
    let res_tr = convert_mcap(
        &tr_path,
        &McapConvertOptions {
            fixed_frame: Some("map".to_string()),
            base_frame: Some("base".to_string()),
            gap_policy: GapPolicy::Auto,
            ..Default::default()
        },
        false,
    )
    .expect("convert trajectory + transform");
    let rec_tr = RobotRecording::from_bytes(&res_tr.tlrec).unwrap();
    assert_eq!(rec_tr.joint_tracks[0].values.len(), 3);
    assert_eq!(rec_tr.base_pose_tracks.len(), 1);
    assert!((rec_tr.base_pose_tracks[0].poses[1].translation[0] - 2.0).abs() < 1e-12);
}

#[test]
fn safari_hostile_protobuf_and_joint_map_validation() {
    // 1. Deeply nested Value.list_value (> 32 levels) rejected cleanly without stack overflow
    let mut nested = Vec::new();
    pb_str(&mut nested, 3, "leaf");
    for _ in 0..40 {
        let mut lv = Vec::new();
        pb_bytes(&mut lv, 1, &nested);
        let mut outer = Vec::new();
        pb_bytes(&mut outer, 6, &lv);
        nested = outer;
    }
    let mut label = Vec::new();
    pb_str(&mut label, 1, "proprioceptive_observation_keys");
    pb_bytes(&mut label, 2, &nested);
    let mut sess = Vec::new();
    pb_bytes(&mut sess, 4, &label);
    let err = decode_safari_session(&sess).expect_err("deep nesting must fail");
    assert!(err.contains("depth"), "got: {err}");

    // 2. Truncated varint & unsupported wire type & misaligned packed doubles
    assert!(decode_tf_example(&[0x80, 0x80, 0x80], None).is_err());
    assert!(decode_safari_joints(&[0x0e]).is_err()); // wire type 6
    assert!(decode_safari_joints(&[0x0a, 0x05, 1, 2, 3, 4, 5]).is_err()); // packed f64 len 5
    assert!(decode_safari_joints_trajectory(&[0x0a, 0xff, 0xff, 0xff, 0xff, 0x0f]).is_err());
    assert!(decode_safari_robot_base(&[0x0a, 0x02, 0x0a, 0x03]).is_err());
    assert!(decode_safari_transforms("safari_sdk.protos.Transforms", &[0x0a, 0x05]).is_err());

    // 3. CLI `--joint-map` parser accepts both `<idx>=<joint>` and `<joint>=<idx>` + rejects bad inputs
    let m1 = parse_joint_map_spec("2=elbow_flex:-1.5:0.25").unwrap();
    assert_eq!(m1.joint_id, "elbow_flex");
    assert_eq!(m1.index, 2);
    assert!((m1.scale + 1.5).abs() < 1e-12);
    assert!((m1.offset - 0.25).abs() < 1e-12);

    let m2 = parse_joint_map_spec("gripper=5").unwrap();
    assert_eq!(m2.joint_id, "gripper");
    assert_eq!(m2.index, 5);

    assert!(parse_joint_map_spec("no_equals").is_err());
    assert!(parse_joint_map_spec("foo=bar").is_err());
    assert!(parse_joint_map_spec("0=j:NaN").is_err());

    // 4. Positional mismatch with `--robot` errors clearly asking for `--joint-map`
    let dir = TempDir::new("safari-mismatch");
    let so101 = repo_root().join("examples/robotics/assets/so101.glb");
    let bad_ex = encode_tf_example(&[("observation/joints_pos", TfFeat::Floats(&[0.1, 0.2]))]);
    let p = dir.path().join("short.mcap");
    fs::write(
        &p,
        build_mcap_proto(
            &[(1, "tensorflow.Example")],
            &[(1, 1, "/timestep")],
            &[vec![(1, 0, 1_000_000_000, bad_ex)]],
        ),
    )
    .unwrap();
    let err = convert_mcap(
        &p,
        &McapConvertOptions { robot_glb: Some(so101), ..Default::default() },
        false,
    )
    .expect_err("vector length 2 != SO-101 6 joints must error");
    assert!(err.contains("--joint-map"), "got: {err}");

    // 5. CLI inspect on directory returns JSON `format: "mcap-directory"`
    let insp_out = Command::new(cli_bin())
        .args(["inspect", dir.path().to_str().unwrap()])
        .output()
        .expect("inspect dir cli");
    assert!(insp_out.status.success());
    let val: Value = serde_json::from_slice(&insp_out.stdout).unwrap();
    assert_eq!(val["format"], "mcap-directory");
}

#[test]
fn safari_audit_regressions_publish_time_hyphen_shards_action_wire_and_bounds() {
    use std::collections::BTreeMap as Map;
    use three_live_robotics_cli::mcap::safari::{
        extract_proprio_vector, validate_unique_joint_map, JointMapEntry,
    };
    use three_live_robotics_cli::mcap::TimestampSource;

    let dir = TempDir::new("safari-audit");

    // 1. H2 + H3 + H6: hyphenated `-shard<N>.mcap` naming, batched flush `log_time` vs true `publish_time`,
    //    AND `--joint-topic /action` working even when `/session` sets `proprioceptive_observation_keys`!
    let schemas: &[(u16, &str)] =
        &[(1, "safari_sdk.protos.logging.Session"), (2, "tensorflow.Example")];
    let channels: &[(u16, u16, &str)] =
        &[(1, 1, "/session"), (2, 2, "/timestep"), (3, 2, "/action")];
    let t0: u64 = 1_735_718_400_000_000_000;
    let flush_log: u64 = t0 + 9_000_000_000;

    // Build custom MCAP helper with distinct (log_time, publish_time)
    let build_with_pub = |msgs: &[(u16, u32, u64, u64, Vec<u8>)]| -> Vec<u8> {
        let mut out = Vec::new();
        out.extend_from_slice(MCAP_MAGIC);
        let mut hdr = Vec::new();
        push_mcap_str(&mut hdr, "");
        push_mcap_str(&mut hdr, "audit");
        push_mcap_record(&mut out, 0x01, &hdr);
        for &(id, name) in schemas {
            let mut b = Vec::new();
            b.extend_from_slice(&id.to_le_bytes());
            push_mcap_str(&mut b, name);
            push_mcap_str(&mut b, "protobuf");
            b.extend_from_slice(&0u32.to_le_bytes());
            push_mcap_record(&mut out, 0x03, &b);
        }
        for &(id, sid, topic) in channels {
            let mut b = Vec::new();
            b.extend_from_slice(&id.to_le_bytes());
            b.extend_from_slice(&sid.to_le_bytes());
            push_mcap_str(&mut b, topic);
            push_mcap_str(&mut b, "protobuf");
            b.extend_from_slice(&0u32.to_le_bytes());
            push_mcap_record(&mut out, 0x04, &b);
        }
        for &(cid, seq, log_t, pub_t, ref data) in msgs {
            let mut mb = Vec::with_capacity(22 + data.len());
            mb.extend_from_slice(&cid.to_le_bytes());
            mb.extend_from_slice(&seq.to_le_bytes());
            mb.extend_from_slice(&log_t.to_le_bytes());
            mb.extend_from_slice(&pub_t.to_le_bytes());
            mb.extend_from_slice(data);
            push_mcap_record(&mut out, 0x05, &mb);
        }
        push_mcap_record(&mut out, 0x0F, &0u32.to_le_bytes());
        // Unindexed footer (summary_start = 0) to ALSO verify single-pass unindexed `/session` handling (M7)!
        let footer = [0u8; 20];
        push_mcap_record(&mut out, 0x02, &footer);
        out.extend_from_slice(MCAP_MAGIC);
        out
    };

    let s0 = build_with_pub(&[
        (1, 0, flush_log, t0, encode_session("t_pub", &["joints_pos"], None)),
        (
            2,
            1,
            flush_log + 1000,
            t0,
            encode_tf_example(&[("observation/joints_pos", TfFeat::Floats(&[0.1]))]),
        ),
        (3, 1, flush_log + 1000, t0, encode_tf_example(&[("action", TfFeat::Floats(&[0.5]))])),
    ]);
    let s1 = build_with_pub(&[
        (
            2,
            2,
            flush_log + 2000,
            t0 + 1_000_000_000,
            encode_tf_example(&[("observation/joints_pos", TfFeat::Floats(&[0.9]))]),
        ),
        (
            3,
            2,
            flush_log + 2000,
            t0 + 1_000_000_000,
            encode_tf_example(&[("action", TfFeat::Floats(&[1.5]))]),
        ),
    ]);
    fs::write(dir.path().join("episode-hyp-shard0.mcap"), s0).unwrap();
    fs::write(dir.path().join("episode-hyp-shard1.mcap"), s1).unwrap();

    // Auto uses `publish_time` -> 1.0 s duration (NOT 1 us flush burst!) and reads unindexed `/session` in single pass!
    let res_pub = convert_mcap(dir.path(), &McapConvertOptions::default(), false).unwrap();
    assert_eq!(res_pub.stats.shards_read, 2);
    assert_eq!(res_pub.stats.duration_ns, 1_000_000_000);
    let rec_pub = RobotRecording::from_bytes(&res_pub.tlrec).unwrap();
    assert_eq!(rec_pub.metadata.task_id.as_deref(), Some("t_pub"));

    // `--timestamp-source log` explicitly switches to `log_time` (1000 ns span).
    let res_log = convert_mcap(
        dir.path(),
        &McapConvertOptions { timestamp_source: TimestampSource::Log, ..Default::default() },
        false,
    )
    .unwrap();
    assert_eq!(res_log.stats.duration_ns, 1000);

    // H6: `--joint-topic /action` succeeds even though `/session` set `proprioceptive_observation_keys = ["joints_pos"]`!
    let res_act = convert_mcap(
        dir.path(),
        &McapConvertOptions { joint_topics: vec!["/action".to_string()], ..Default::default() },
        false,
    )
    .unwrap();
    let rec_act = RobotRecording::from_bytes(&res_act.tlrec).unwrap();
    assert_eq!(rec_act.joint_tracks[0].interpolation, TrackInterpolation::Step);
    assert_eq!(rec_act.joint_tracks[0].values.len(), 2);

    // 2. M9: Mismatched END_GROUP field number & 29-bit field overflow rejected; last-key-wins on duplicate map key!
    // START_GROUP field 2 (tag (2<<3)|3 = 0x13), END_GROUP field 3 (tag (3<<3)|4 = 0x1c)
    assert!(decode_safari_joints(&[0x13, 0x1c]).is_err());
    // Field number > 536_870_911 (tag = (536_870_912 << 3) | 0)
    let mut bad_field = Vec::new();
    pb_varint(&mut bad_field, 536_870_912u64 << 3);
    pb_varint(&mut bad_field, 1);
    assert!(decode_safari_joints(&bad_field).is_err());
    // Duplicate map key in tensorflow.Example where second entry is empty bytes_list clears earlier float_list!
    let dup_ex = encode_tf_example(&[
        ("observation/joints_pos", TfFeat::Floats(&[1.0, 2.0])),
        ("observation/joints_pos", TfFeat::Bytes(b"override")),
    ]);
    let decoded_dup = decode_tf_example(&dup_ex, None).unwrap();
    assert!(!decoded_dup.numeric_features.contains_key("observation/joints_pos"));

    // 3. M11: Negative `dt` in `JointsTrajectory` rejected cleanly!
    let bad_traj =
        encode_safari_joints_trajectory(&["j0"], 1_000_000, &[0, -50], &[&[0.1], &[0.2]]);
    let bad_traj_path = dir.path().join("bad_traj.mcap");
    fs::write(
        &bad_traj_path,
        build_mcap_proto(
            &[(1, "safari_sdk.protos.JointsTrajectory")],
            &[(1, 1, "/traj")],
            &[vec![(1, 0, 1_000_000, bad_traj)]],
        ),
    )
    .unwrap();
    assert!(convert_mcap(&bad_traj_path, &McapConvertOptions::default(), false).is_err());

    // 4. M12: Partial multi-key frame returns None instead of silently shifting indices!
    let mut partial_feats = Map::new();
    partial_feats.insert("observation/right_arm".to_string(), vec![1.0, 2.0]);
    assert!(extract_proprio_vector(
        &partial_feats,
        None,
        &["left_arm".to_string(), "right_arm".to_string()],
    )
    .is_none());

    // 5. L14: Joint ID with colon parses cleanly & duplicate whitespace-trimmed joint IDs are rejected!
    let colon_map = parse_joint_map_spec("0=arm:left").unwrap();
    assert_eq!(colon_map.joint_id, "arm:left");
    assert!((colon_map.scale - 1.0).abs() < 1e-12);
    assert!(validate_unique_joint_map(&[
        JointMapEntry { joint_id: "j0".to_string(), index: 0, scale: 1.0, offset: 0.0 },
        JointMapEntry { joint_id: " j0 ".to_string(), index: 1, scale: 1.0, offset: 0.0 },
    ])
    .is_err());
}
