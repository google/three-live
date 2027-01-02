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

use serde_json::Value;
use std::path::PathBuf;
use three_live_robotics::api::{
    three_live_robotics_create, three_live_robotics_destroy, three_live_robotics_layout,
    three_live_robotics_recording_create, three_live_robotics_recording_create_from_glb,
    three_live_robotics_recording_destroy, three_live_robotics_recording_metadata_json,
    three_live_robotics_recording_sample,
};
use three_live_robotics::{
    embed_tlrec_into_glb, encode_tlrec, extract_embedded_recording_from_glb, ros_pose_to_gltf,
    slerp_shortest_arc, BasePoseTrackInput, BoundRecording, JointTrackInput, LocalTrs,
    ObjectTrackFrame, ObjectTrackInput, RecordingBuildInput, RecordingExtraMetadata, ReplayClock,
    ReplayOverallStatus, RobotModel, RobotRecording, TimeTableInput, TrackInterpolation,
    TrackStatus, ValueType, NO_GAP_SENTINEL_NS, TRS_STRIDE,
};

fn testdata_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../testdata")
}

fn pack_glb(json_str: &str, bin_payload: Option<&[u8]>) -> Vec<u8> {
    let mut json_bytes = json_str.as_bytes().to_vec();
    while !json_bytes.len().is_multiple_of(4) {
        json_bytes.push(b' ');
    }
    let mut bin_bytes = bin_payload.unwrap_or(&[]).to_vec();
    if bin_payload.is_some() {
        while !bin_bytes.len().is_multiple_of(4) {
            bin_bytes.push(0);
        }
    }
    let bin_chunk_total = if bin_payload.is_some() { 8 + bin_bytes.len() } else { 0 };
    let total_len = (20 + json_bytes.len() + bin_chunk_total) as u32;
    let mut out = Vec::with_capacity(total_len as usize);
    out.extend_from_slice(b"glTF");
    out.extend_from_slice(&2u32.to_le_bytes());
    out.extend_from_slice(&total_len.to_le_bytes());
    out.extend_from_slice(&(json_bytes.len() as u32).to_le_bytes());
    out.extend_from_slice(&0x4E4F_534Au32.to_le_bytes());
    out.extend_from_slice(&json_bytes);
    if bin_payload.is_some() {
        out.extend_from_slice(&(bin_bytes.len() as u32).to_le_bytes());
        out.extend_from_slice(&0x004E_4942u32.to_le_bytes());
        out.extend_from_slice(&bin_bytes);
    }
    out
}

fn quat_angle_err(a: [f64; 4], b: [f64; 4]) -> f64 {
    let [ax, ay, az, aw] = [-a[0], -a[1], -a[2], a[3]];
    let [bx, by, bz, bw] = b;
    let rx = aw * bx + ax * bw + ay * bz - az * by;
    let ry = aw * by - ax * bz + ay * bw + az * bx;
    let rz = aw * bz + ax * by - ay * bx + az * bw;
    let rw = aw * bw - ax * bx - ay * by - az * bz;
    2.0 * (rx * rx + ry * ry + rz * rz).sqrt().atan2(rw.abs())
}

fn vec3_err(a: [f64; 3], b: [f64; 3]) -> f64 {
    ((a[0] - b[0]).powi(2) + (a[1] - b[1]).powi(2) + (a[2] - b[2]).powi(2)).sqrt()
}

fn as_vec3(v: &Value) -> [f64; 3] {
    let a = v.as_array().unwrap();
    [a[0].as_f64().unwrap(), a[1].as_f64().unwrap(), a[2].as_f64().unwrap()]
}

fn as_vec4(v: &Value) -> [f64; 4] {
    let a = v.as_array().unwrap();
    [a[0].as_f64().unwrap(), a[1].as_f64().unwrap(), a[2].as_f64().unwrap(), a[3].as_f64().unwrap()]
}

fn status_code_from_str(s: &str) -> TrackStatus {
    match s {
        "valid" => TrackStatus::Valid,
        "gap" => TrackStatus::Gap,
        "no_data" => TrackStatus::NoData,
        "untracked" => TrackStatus::Untracked,
        other => panic!("unexpected track status {other}"),
    }
}

fn overall_from_str(s: &str) -> ReplayOverallStatus {
    match s {
        "valid" => ReplayOverallStatus::Valid,
        "partial_gap" => ReplayOverallStatus::PartialGap,
        "all_gap" => ReplayOverallStatus::AllGap,
        "no_data" => ReplayOverallStatus::NoData,
        other => panic!("unexpected overall status {other}"),
    }
}

#[test]
fn shared_replay_goldens_match_rust_api_c_abi_and_embedded_glb() {
    let td = testdata_dir();
    let goldens: Value =
        serde_json::from_str(&std::fs::read_to_string(td.join("replay_goldens.json")).unwrap())
            .unwrap();
    let j_tol = goldens["jointTolerance"].as_f64().unwrap();
    let pos_tol = goldens["positionToleranceMeters"].as_f64().unwrap();
    let rot_tol = goldens["rotationToleranceRadians"].as_f64().unwrap();

    for case in goldens["cases"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let model_json = std::fs::read_to_string(td.join(case["model"].as_str().unwrap())).unwrap();
        let tlrec_bytes = std::fs::read(td.join(case["recording"].as_str().unwrap())).unwrap();
        let glb = pack_glb(&model_json, Some(&[1, 2, 3, 4]));

        let mut model = RobotModel::from_bytes(&glb).expect(name);
        let rec = RobotRecording::from_bytes(&tlrec_bytes).expect(name);
        let mut bound = BoundRecording::bind(rec, &model, 1).expect(name);

        // Verify C ABI standalone recording AND embedded-in-GLB recording produce bit-exact parity.
        let embedded_glb = embed_tlrec_into_glb(&glb, &tlrec_bytes).expect("embed_tlrec_into_glb");
        assert!(extract_embedded_recording_from_glb(&glb).unwrap().is_none());
        assert_eq!(
            extract_embedded_recording_from_glb(&embedded_glb).unwrap(),
            Some(tlrec_bytes.as_slice())
        );

        let mut err_buf = [0u8; 256];
        let m_handle = unsafe {
            three_live_robotics_create(glb.as_ptr(), glb.len(), err_buf.as_mut_ptr(), err_buf.len())
        };
        assert!(m_handle > 0);
        let r_handle = unsafe {
            three_live_robotics_recording_create(
                m_handle,
                tlrec_bytes.as_ptr(),
                tlrec_bytes.len(),
                err_buf.as_mut_ptr(),
                err_buf.len(),
            )
        };
        assert!(r_handle > 0);
        let no_emb_handle = unsafe {
            three_live_robotics_recording_create_from_glb(
                m_handle,
                glb.as_ptr(),
                glb.len(),
                err_buf.as_mut_ptr(),
                err_buf.len(),
            )
        };
        assert_eq!(no_emb_handle, 0);
        let emb_handle = unsafe {
            three_live_robotics_recording_create_from_glb(
                m_handle,
                embedded_glb.as_ptr(),
                embedded_glb.len(),
                err_buf.as_mut_ptr(),
                err_buf.len(),
            )
        };
        assert!(emb_handle > 0);

        // Query metadata JSON via C ABI.
        let meta_len = unsafe {
            three_live_robotics_recording_metadata_json(r_handle, std::ptr::null_mut(), 0)
        };
        assert!(meta_len > 0);
        let mut meta_buf = vec![0u8; meta_len as usize];
        let meta_len2 = unsafe {
            three_live_robotics_recording_metadata_json(
                r_handle,
                meta_buf.as_mut_ptr(),
                meta_buf.len(),
            )
        };
        assert_eq!(meta_len, meta_len2);
        let meta_val: Value = serde_json::from_slice(&meta_buf).unwrap();
        assert_eq!(meta_val["durationNs"], case["durationNs"]);
        assert_eq!(meta_val["timelineGaps"], case["timelineGaps"]);

        let mut layout = [0i32; 8];
        let v1_doubles =
            unsafe { three_live_robotics_layout(m_handle, layout.as_mut_ptr(), layout.len()) };
        assert!(v1_doubles >= 0);
        let rc = model.metadata().robots.len();
        let jc = model.metadata().joints.len();
        let rec_doubles = (v1_doubles as usize) + rc * TRS_STRIDE;

        let mut buf_a = vec![0.0f64; rec_doubles];
        let mut status_a = vec![0u8; jc + rc];
        let mut gap_a = [0u64; 3];
        let mut buf_b = vec![0.0f64; rec_doubles];
        let mut status_b = vec![0u8; jc + rc];
        let mut gap_b = [0u64; 3];

        for sample in case["samples"].as_array().unwrap() {
            let t_ns = sample["queryTimeNs"].as_u64().unwrap();
            let got = bound.sample_at(t_ns, &mut model).expect(name);

            assert_eq!(got.time_ns, sample["clampedTimeNs"].as_u64().unwrap(), "{name} t={t_ns}");
            assert_eq!(
                got.overall_status,
                overall_from_str(sample["overallStatus"].as_str().unwrap()),
                "{name} t={t_ns}"
            );
            let exp_gap = sample["activeGap"]
                .as_array()
                .map(|a| (a[0].as_u64().unwrap(), a[1].as_u64().unwrap()));
            assert_eq!(got.active_gap, exp_gap, "{name} t={t_ns}");

            let exp_js: Vec<TrackStatus> = sample["jointStatuses"]
                .as_array()
                .unwrap()
                .iter()
                .map(|v| status_code_from_str(v.as_str().unwrap()))
                .collect();
            assert_eq!(got.joint_statuses, exp_js, "{name} t={t_ns}");

            let exp_bs: Vec<TrackStatus> = sample["robotBaseStatuses"]
                .as_array()
                .unwrap()
                .iter()
                .map(|v| status_code_from_str(v.as_str().unwrap()))
                .collect();
            assert_eq!(got.robot_base_statuses, exp_bs, "{name} t={t_ns}");

            for (i, exp) in sample["resolvedJoints"].as_array().unwrap().iter().enumerate() {
                assert!(
                    (got.solve.resolved_joints[i] - exp.as_f64().unwrap()).abs() <= j_tol,
                    "{name} t={t_ns} joint[{i}]"
                );
            }
            for (i, exp) in sample["rootLocalTrs"].as_array().unwrap().iter().enumerate() {
                assert!(
                    vec3_err(got.solve.root_local_trs[i].translation, as_vec3(&exp["translation"]))
                        <= pos_tol
                );
                assert!(
                    quat_angle_err(got.solve.root_local_trs[i].rotation, as_vec4(&exp["rotation"]))
                        <= rot_tol
                );
            }
            for (i, exp) in sample["movableLocalTrs"].as_array().unwrap().iter().enumerate() {
                assert!(
                    vec3_err(
                        got.solve.movable_local_trs[i].translation,
                        as_vec3(&exp["translation"])
                    ) <= pos_tol
                );
                assert!(
                    quat_angle_err(
                        got.solve.movable_local_trs[i].rotation,
                        as_vec4(&exp["rotation"])
                    ) <= rot_tol
                );
            }
            for (i, exp) in sample["frameWorldTrs"].as_array().unwrap().iter().enumerate() {
                assert!(
                    vec3_err(
                        got.solve.frame_world_trs[i].translation,
                        as_vec3(&exp["translation"])
                    ) <= pos_tol
                );
                assert!(
                    quat_angle_err(
                        got.solve.frame_world_trs[i].rotation,
                        as_vec4(&exp["rotation"])
                    ) <= rot_tol
                );
            }

            // C ABI standalone vs embedded GLB must agree bit-for-bit with Rust API.
            let rc_a = unsafe {
                three_live_robotics_recording_sample(
                    m_handle,
                    r_handle,
                    t_ns,
                    buf_a.as_mut_ptr(),
                    buf_a.len(),
                    status_a.as_mut_ptr(),
                    status_a.len(),
                    gap_a.as_mut_ptr(),
                    gap_a.len(),
                )
            };
            let rc_b = unsafe {
                three_live_robotics_recording_sample(
                    m_handle,
                    emb_handle,
                    t_ns,
                    buf_b.as_mut_ptr(),
                    buf_b.len(),
                    status_b.as_mut_ptr(),
                    status_b.len(),
                    gap_b.as_mut_ptr(),
                    gap_b.len(),
                )
            };
            assert_eq!(rc_a, 0);
            assert_eq!(rc_b, 0);
            assert_eq!(buf_a, buf_b);
            assert_eq!(status_a, status_b);
            assert_eq!(gap_a, gap_b);

            assert_eq!(gap_a[0], got.overall_status as u64);
            match got.active_gap {
                None => {
                    assert_eq!(gap_a[1], NO_GAP_SENTINEL_NS);
                    assert_eq!(gap_a[2], NO_GAP_SENTINEL_NS);
                }
                Some((gs, ge)) => {
                    assert_eq!(gap_a[1], gs);
                    assert_eq!(gap_a[2], ge);
                }
            }
            let res_off = layout[4] as usize;
            assert_eq!(&buf_a[res_off..res_off + jc], got.solve.resolved_joints.as_slice());
            let root_off = v1_doubles as usize;
            for (ri, r) in got.solve.root_local_trs.iter().enumerate() {
                let s = root_off + ri * TRS_STRIDE;
                assert_eq!(&buf_a[s..s + 3], &r.translation);
                assert_eq!(&buf_a[s + 3..s + 7], &r.rotation);
            }
        }

        assert_eq!(three_live_robotics_recording_destroy(emb_handle), 0);
        assert_eq!(three_live_robotics_recording_destroy(r_handle), 0);
        assert_eq!(three_live_robotics_destroy(m_handle), 0);
    }
}

#[test]
fn seek_to_moment_matches_playing_up_to_it_across_all_fixtures() {
    let td = testdata_dir();
    let goldens: Value =
        serde_json::from_str(&std::fs::read_to_string(td.join("replay_goldens.json")).unwrap())
            .unwrap();

    for case in goldens["cases"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let model_json = std::fs::read_to_string(td.join(case["model"].as_str().unwrap())).unwrap();
        let tlrec_bytes = std::fs::read(td.join(case["recording"].as_str().unwrap())).unwrap();

        let mut model_play = RobotModel::from_gltf_json(&model_json).unwrap();
        let mut model_seek = RobotModel::from_gltf_json(&model_json).unwrap();
        let mut bound_play =
            BoundRecording::bind(RobotRecording::from_bytes(&tlrec_bytes).unwrap(), &model_play, 1)
                .unwrap();
        let mut bound_seek =
            BoundRecording::bind(RobotRecording::from_bytes(&tlrec_bytes).unwrap(), &model_seek, 2)
                .unwrap();

        let probes: Vec<u64> = case["samples"]
            .as_array()
            .unwrap()
            .iter()
            .map(|s| s["clampedTimeNs"].as_u64().unwrap())
            .collect();

        // Play forward from 0 using irregular frame steps & changing speeds, recording poses at each probe.
        let mut clock = ReplayClock::new(bound_play.duration_ns());
        clock.play();
        let speeds = [0.5, 1.0, 2.5, 1.0];
        let mut play_results = Vec::with_capacity(probes.len());
        let mut cur_t = 0u64;
        for (pi, &target_t) in probes.iter().enumerate() {
            clock.set_speed(speeds[pi % speeds.len()]).unwrap();
            // Step forward in irregular sub-steps up to `target_t`, exercising `sample_at` on every tick.
            while cur_t < target_t {
                let remaining = target_t - cur_t;
                let step = remaining.min(17_333_333); // ~57.7 Hz irregular frame delta
                let wall_dt = ((step as f64) / clock.speed()).round().max(1.0) as u64;
                let next = clock.advance(wall_dt).min(target_t);
                // Re-align exact probe timestamp on the final sub-step.
                cur_t = if next >= target_t || target_t - cur_t <= 17_333_333 {
                    clock.seek(target_t)
                } else {
                    next
                };
                let _ = bound_play.sample_at(cur_t, &mut model_play).unwrap();
            }
            let res = bound_play.sample_at(target_t, &mut model_play).unwrap();
            play_results.push((target_t, res));
        }

        // Now jump directly in reverse order and then scrambled order: must match bit-for-bit.
        for &(target_t, ref played) in play_results.iter().rev() {
            let jumped = bound_seek.sample_at(target_t, &mut model_seek).unwrap();
            assert_eq!(jumped, *played, "{name}: reverse seek({target_t}) != play({target_t})");
        }
        // Scrambled order (evens then odds).
        for &(target_t, ref played) in
            play_results.iter().step_by(2).chain(play_results.iter().skip(1).step_by(2))
        {
            let jumped = bound_seek.sample_at(target_t, &mut model_seek).unwrap();
            assert_eq!(jumped, *played, "{name}: random seek({target_t}) != play({target_t})");
        }
    }
}

#[test]
fn base_pose_composition_and_slerp_shortest_arc_are_exact() {
    // ROS +X forward (+1m) and +90 deg yaw about ROS +Z must map to glTF +Z (+1m) and +90 deg about glTF +Y.
    let td = testdata_dir();
    let model_json = std::fs::read_to_string(td.join("synthetic/two_link_arm.gltf.json")).unwrap();
    let mut model = RobotModel::from_gltf_json(&model_json).unwrap();
    let defaults = model.default_joint_values();

    let base_res = model.solve(&defaults).unwrap();
    let half_90 = std::f64::consts::FRAC_PI_4;
    let moved_res = model
        .solve_with_bases(
            &defaults,
            &[LocalTrs {
                translation: [1.0, 0.0, 0.0],
                rotation: [0.0, 0.0, half_90.sin(), half_90.cos()],
            }],
        )
        .unwrap();

    // Root translation moved +1m along glTF +Z (ROS +X -> glTF +Z via [-0.5,-0.5,-0.5,0.5]).
    assert!(vec3_err(moved_res.root_local_trs[0].translation, [0.0, 0.0, 1.0]) < 1e-12);
    // Any frame at bind [fx, fy, fz] in glTF world rotated +90 deg around glTF +Y -> [fz, fy, -fx] + [0,0,1].
    let f0 = base_res.frame_world_trs[0].translation;
    let f1 = moved_res.frame_world_trs[0].translation;
    assert!(vec3_err(f1, [f0[2], f0[1], -f0[0] + 1.0]) < 1e-12);

    // SLERP antipodal hemisphere test: q and -q represent the same orientation, so mid-slerp must stay unit & unchanged.
    let q = [0.1, -0.2, 0.3, 0.9273618495495704];
    let neg_q = [-q[0], -q[1], -q[2], -q[3]];
    let mid = slerp_shortest_arc(q, neg_q, 0.5);
    assert!(quat_angle_err(q, mid) < 1e-12);
}

#[test]
fn replay_clock_handles_clamping_looping_zero_duration_and_invalid_speed() {
    let mut c = ReplayClock::new(1_000_000_000);
    assert!(!c.is_playing());
    assert_eq!(c.advance(500_000_000), 0); // paused does not advance
    assert!(c.set_speed(0.0).is_err());
    assert!(c.set_speed(-1.0).is_err());
    assert!(c.set_speed(f64::NAN).is_err());
    assert!(c.set_speed(f64::INFINITY).is_err());

    c.set_speed(2.0).unwrap();
    c.play();
    assert_eq!(c.advance(300_000_000), 600_000_000);
    assert_eq!(c.advance(300_000_000), 1_000_000_000);
    assert!(!c.is_playing()); // auto-pauses at end when not looping

    // Calling play() at end restarts from 0.
    c.play();
    assert_eq!(c.current_time_ns(), 0);
    assert!(c.is_playing());

    // Looping wraps modulo duration.
    c.set_looping(true);
    assert_eq!(c.advance(600_000_000), 200_000_000);
    assert!(c.is_playing());

    // Zero-duration recording never divides by zero.
    let mut z = ReplayClock::new(0);
    z.set_looping(true);
    z.play();
    assert_eq!(z.advance(100_000_000), 0);
    z.set_looping(false);
    assert_eq!(z.advance(100_000_000), 0);
    assert!(!z.is_playing());
}

#[test]
fn malformed_tlrec_and_c_abi_misuse_are_rejected_cleanly() {
    // 1. Short / bad magic / bad version / non-zero flags / trailing bytes.
    assert!(RobotRecording::from_bytes(b"TLRC").is_err());
    let valid = encode_tlrec(&RecordingBuildInput {
        source_format: "synthetic".to_string(),
        start_time_ns: None,
        duration_ns: 1_000_000_000,
        metadata: RecordingExtraMetadata::default(),
        time_tables: vec![TimeTableInput {
            timestamps_ns: vec![0, 500_000_000, 1_000_000_000],
            interior_gaps: vec![],
        }],
        joint_tracks: vec![JointTrackInput {
            joint_id: "j1".to_string(),
            time_table: 0,
            interpolation: TrackInterpolation::Linear,
            value_type: ValueType::F32,
            values: vec![0.0, 0.5, 1.0],
        }],
        base_pose_tracks: vec![],
        object_tracks: vec![],
    })
    .unwrap();

    let mut bad = valid.clone();
    bad[0] = b'X';
    assert!(RobotRecording::from_bytes(&bad).is_err());

    let mut bad = valid.clone();
    bad[4] = 2; // version 2
    assert!(RobotRecording::from_bytes(&bad).is_err());

    let mut bad = valid.clone();
    bad[6] = 1; // flags != 0
    assert!(RobotRecording::from_bytes(&bad).is_err());

    let mut bad = valid.clone();
    bad.push(0); // trailing byte
    assert!(RobotRecording::from_bytes(&bad).is_err());

    // 2. Non-monotonic timestamps, NaN values, zero-length quaternion, bad startTimeNs, bad gaps.
    assert!(encode_tlrec(&RecordingBuildInput {
        source_format: "synthetic".to_string(),
        start_time_ns: Some("not-a-number".to_string()),
        duration_ns: 100,
        metadata: RecordingExtraMetadata::default(),
        time_tables: vec![TimeTableInput { timestamps_ns: vec![0, 100], interior_gaps: vec![] }],
        joint_tracks: vec![],
        base_pose_tracks: vec![],
        object_tracks: vec![],
    })
    .is_err());

    assert!(encode_tlrec(&RecordingBuildInput {
        source_format: "synthetic".to_string(),
        start_time_ns: None,
        duration_ns: 100,
        metadata: RecordingExtraMetadata::default(),
        time_tables: vec![TimeTableInput { timestamps_ns: vec![50, 50], interior_gaps: vec![] }],
        joint_tracks: vec![],
        base_pose_tracks: vec![],
        object_tracks: vec![],
    })
    .is_err());

    assert!(encode_tlrec(&RecordingBuildInput {
        source_format: "synthetic".to_string(),
        start_time_ns: None,
        duration_ns: 100,
        metadata: RecordingExtraMetadata::default(),
        time_tables: vec![TimeTableInput { timestamps_ns: vec![0, 100], interior_gaps: vec![] }],
        joint_tracks: vec![JointTrackInput {
            joint_id: "j1".to_string(),
            time_table: 0,
            interpolation: TrackInterpolation::Linear,
            value_type: ValueType::F64,
            values: vec![0.0, f64::NAN],
        }],
        base_pose_tracks: vec![],
        object_tracks: vec![],
    })
    .is_err());

    assert!(encode_tlrec(&RecordingBuildInput {
        source_format: "synthetic".to_string(),
        start_time_ns: None,
        duration_ns: 100,
        metadata: RecordingExtraMetadata::default(),
        time_tables: vec![TimeTableInput { timestamps_ns: vec![0, 100], interior_gaps: vec![] }],
        joint_tracks: vec![],
        base_pose_tracks: vec![BasePoseTrackInput {
            robot_id: "r1".to_string(),
            time_table: 0,
            interpolation: TrackInterpolation::Linear,
            poses: vec![
                LocalTrs::IDENTITY,
                LocalTrs { translation: [0.0; 3], rotation: [0.0, 0.0, 0.0, 0.0] },
            ],
        }],
        object_tracks: vec![],
    })
    .is_err());

    // 3. Mismatched model handle in C ABI must be rejected cleanly.
    let td = testdata_dir();
    let m1_json = std::fs::read_to_string(td.join("synthetic/two_link_arm.gltf.json")).unwrap();
    let m2_json = std::fs::read_to_string(td.join("synthetic/mimic_gripper.gltf.json")).unwrap();
    let mut err = [0u8; 128];
    let h1 = unsafe {
        three_live_robotics_create(m1_json.as_ptr(), m1_json.len(), err.as_mut_ptr(), err.len())
    };
    let h2 = unsafe {
        three_live_robotics_create(m2_json.as_ptr(), m2_json.len(), err.as_mut_ptr(), err.len())
    };
    let rh = unsafe {
        three_live_robotics_recording_create(
            h1,
            valid.as_ptr(),
            valid.len(),
            err.as_mut_ptr(),
            err.len(),
        )
    };
    assert!(h1 > 0 && h2 > 0 && rh > 0);
    let mut buf = vec![0.0f64; 256];
    let mut status = vec![0u8; 32];
    let mut gap = [0u64; 3];
    let bad_rc = unsafe {
        three_live_robotics_recording_sample(
            h2,
            rh,
            0,
            buf.as_mut_ptr(),
            buf.len(),
            status.as_mut_ptr(),
            status.len(),
            gap.as_mut_ptr(),
            gap.len(),
        )
    };
    assert_eq!(bad_rc, -2); // ERR_ARGUMENT: bound to h1, not h2

    // 4. Destroyed model_handle must return ERR_HANDLE (-1), NOT 0, on create_from_glb even when
    //    the GLB has no embedded recording.
    let glb_no_rec = pack_glb(&m1_json, None);
    assert_eq!(three_live_robotics_recording_destroy(rh), 0);
    assert_eq!(three_live_robotics_recording_destroy(rh), -1); // double destroy -> ERR_HANDLE
    assert_eq!(three_live_robotics_destroy(h1), 0);
    let dead_rc = unsafe {
        three_live_robotics_recording_create_from_glb(
            h1,
            glb_no_rec.as_ptr(),
            glb_no_rec.len(),
            err.as_mut_ptr(),
            err.len(),
        )
    };
    assert_eq!(dead_rc, -1); // ERR_HANDLE

    // 5. Undersized `buf_len` must fail with ERR_ARGUMENT without mutating `out_track_status`.
    let rh2 = unsafe {
        three_live_robotics_recording_create(
            h2,
            valid.as_ptr(),
            valid.len(),
            err.as_mut_ptr(),
            err.len(),
        )
    };
    assert!(rh2 > 0);
    let mut sentinel_status = vec![0xAAu8; 32];
    let mut sentinel_gap = [0xDEADu64; 3];
    let short_rc = unsafe {
        three_live_robotics_recording_sample(
            h2,
            rh2,
            0,
            buf.as_mut_ptr(),
            1, // too small
            sentinel_status.as_mut_ptr(),
            sentinel_status.len(),
            sentinel_gap.as_mut_ptr(),
            sentinel_gap.len(),
        )
    };
    assert_eq!(short_rc, -2);
    assert!(sentinel_status.iter().all(|&b| b == 0xAA), "out_track_status mutated on error");
    assert_eq!(sentinel_gap, [0xDEADu64; 3], "out_gap_info mutated on error");

    assert_eq!(three_live_robotics_recording_destroy(rh2), 0);
    assert_eq!(three_live_robotics_destroy(h2), 0);
}

#[test]
fn hostile_raw_tlrec_shared_tables_staggered_gaps_and_embed_edge_cases() {
    use serde_json::json;

    // Helper to build raw TLRC bytes from an arbitrary JSON header + raw binary payload.
    let build_raw_tlrec = |hdr: &Value, payload: &[u8]| -> Vec<u8> {
        let mut hb = serde_json::to_vec(hdr).unwrap();
        while !hb.len().is_multiple_of(8) {
            hb.push(b' ');
        }
        let mut pb = payload.to_vec();
        while !pb.len().is_multiple_of(8) {
            pb.push(0);
        }
        let mut out = Vec::new();
        out.extend_from_slice(b"TLRC");
        out.extend_from_slice(&1u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&(hb.len() as u32).to_le_bytes());
        out.extend_from_slice(&(pb.len() as u32).to_le_bytes());
        out.extend_from_slice(&hb);
        out.extend_from_slice(&pb);
        out
    };

    // 1. Unaligned byteOffset, out-of-bounds byteOffset, invalid frame, canonical startTimeNs.
    let mut payload = Vec::new();
    payload.extend_from_slice(&0u64.to_le_bytes());
    payload.extend_from_slice(&100u64.to_le_bytes());
    payload.extend_from_slice(&0.0f64.to_le_bytes());
    payload.extend_from_slice(&1.0f64.to_le_bytes());

    let bad_unaligned = build_raw_tlrec(
        &json!({
            "version": 1, "sourceFormat": "raw", "durationNs": 100,
            "timeTables": [{"count": 2, "byteOffset": 4, "gaps": []}],
            "jointTracks": [], "basePoseTracks": []
        }),
        &payload,
    );
    assert!(RobotRecording::from_bytes(&bad_unaligned).is_err());

    let bad_frame = build_raw_tlrec(
        &json!({
            "version": 1, "sourceFormat": "raw", "durationNs": 100,
            "timeTables": [{"count": 2, "byteOffset": 0, "gaps": []}],
            "jointTracks": [],
            "basePoseTracks": [{"robotId": "r", "frame": "gltf-yup", "timeTable": 0, "interpolation": "linear", "byteOffset": 16}]
        }),
        &[0u8; 16 + 112],
    );
    assert!(RobotRecording::from_bytes(&bad_frame).is_err());

    // Strict canonical i64 startTimeNs rejects '+' prefix and >64-bit integers.
    for bad_st in ["+100", "99999999999999999999999999", " 100", ""] {
        let raw = build_raw_tlrec(
            &json!({
                "version": 1, "sourceFormat": "raw", "startTimeNs": bad_st, "durationNs": 100,
                "timeTables": [], "jointTracks": [], "basePoseTracks": []
            }),
            &[],
        );
        assert!(RobotRecording::from_bytes(&raw).is_err(), "expected rejection for {bad_st:?}");
    }

    // 2. Single-sample table splits touching leading [0, 500] and trailing [500, 1000] gaps across valid t=500.
    let single_rec = encode_tlrec(&RecordingBuildInput {
        source_format: "synthetic".to_string(),
        start_time_ns: Some("1735718400000000000".to_string()),
        duration_ns: 1000,
        metadata: RecordingExtraMetadata::default(),
        time_tables: vec![TimeTableInput { timestamps_ns: vec![500], interior_gaps: vec![] }],
        joint_tracks: vec![JointTrackInput {
            joint_id: "j1".to_string(),
            time_table: 0,
            interpolation: TrackInterpolation::Linear,
            value_type: ValueType::F64,
            values: vec![0.42],
        }],
        base_pose_tracks: vec![],
        object_tracks: vec![],
    })
    .unwrap();
    let parsed_single = RobotRecording::from_bytes(&single_rec).unwrap();
    assert_eq!(parsed_single.timeline_gaps.len(), 2);
    assert_eq!(
        (parsed_single.timeline_gaps[0].start_ns, parsed_single.timeline_gaps[0].end_ns),
        (0, 500)
    );
    assert_eq!(
        (parsed_single.timeline_gaps[1].start_ns, parsed_single.timeline_gaps[1].end_ns),
        (500, 1000)
    );

    // 3. Staggered overlapping gaps across 2 tracks: active_gap must match timeline_gaps at every timestamp.
    let td = testdata_dir();
    let arm_json = std::fs::read_to_string(td.join("synthetic/two_link_arm.gltf.json")).unwrap();
    let mut arm_model = RobotModel::from_gltf_json(&arm_json).unwrap();
    let j0_id = arm_model.metadata().joints[0].id.clone();
    let j1_id = arm_model.metadata().joints[1].id.clone();
    let stag_bytes = encode_tlrec(&RecordingBuildInput {
        source_format: "synthetic".to_string(),
        start_time_ns: None,
        duration_ns: 6000,
        metadata: RecordingExtraMetadata::default(),
        time_tables: vec![
            TimeTableInput {
                timestamps_ns: vec![0, 1000, 3000, 6000],
                interior_gaps: vec![[1000, 3000]],
            },
            TimeTableInput {
                timestamps_ns: vec![0, 2000, 5000, 6000],
                interior_gaps: vec![[2000, 5000]],
            },
        ],
        joint_tracks: vec![
            JointTrackInput {
                joint_id: j0_id,
                time_table: 0,
                interpolation: TrackInterpolation::Linear,
                value_type: ValueType::F64,
                values: vec![0.0, 0.2, 0.4, 0.6],
            },
            JointTrackInput {
                joint_id: j1_id,
                time_table: 1,
                interpolation: TrackInterpolation::Linear,
                value_type: ValueType::F64,
                values: vec![0.0, 0.1, 0.3, 0.5],
            },
        ],
        base_pose_tracks: vec![],
        object_tracks: vec![],
    })
    .unwrap();
    let mut stag_bound =
        BoundRecording::bind(RobotRecording::from_bytes(&stag_bytes).unwrap(), &arm_model, 1)
            .unwrap();
    assert_eq!(stag_bound.metadata().timeline_gaps.len(), 3);
    // [1000,2000] Partial, [2000,3000] All, [3000,5000] Partial
    let s1500 = stag_bound.sample_at(1500, &mut arm_model).unwrap();
    assert_eq!(s1500.overall_status, ReplayOverallStatus::PartialGap);
    assert_eq!(s1500.active_gap, Some((1000, 2000)));
    let s2500 = stag_bound.sample_at(2500, &mut arm_model).unwrap();
    assert_eq!(s2500.overall_status, ReplayOverallStatus::AllGap);
    assert_eq!(s2500.active_gap, Some((2000, 3000)));
    let s4000 = stag_bound.sample_at(4000, &mut arm_model).unwrap();
    assert_eq!(s4000.overall_status, ReplayOverallStatus::PartialGap);
    assert_eq!(s4000.active_gap, Some((3000, 5000)));

    // 4. Shared time-table multiplicity: 200 tracks sharing 1 table with 1,000 gaps must parse fast & cleanly.
    let many_ts: Vec<u64> = (0..=1000u64).map(|k| k * 1000).collect();
    let many_gaps: Vec<[u64; 2]> =
        (0..1000u64).step_by(2).map(|k| [k * 1000, (k + 1) * 1000]).collect();
    let many_tracks: Vec<JointTrackInput> = (0..200)
        .map(|i| JointTrackInput {
            joint_id: format!("j_{i}"),
            time_table: 0,
            interpolation: TrackInterpolation::Linear,
            value_type: ValueType::F32,
            values: vec![0.1; many_ts.len()],
        })
        .collect();
    let many_bytes = encode_tlrec(&RecordingBuildInput {
        source_format: "synthetic".to_string(),
        start_time_ns: None,
        duration_ns: 1_000_000,
        metadata: RecordingExtraMetadata::default(),
        time_tables: vec![TimeTableInput { timestamps_ns: many_ts, interior_gaps: many_gaps }],
        joint_tracks: many_tracks,
        base_pose_tracks: vec![],
        object_tracks: vec![],
    })
    .unwrap();
    let many_parsed = RobotRecording::from_bytes(&many_bytes).unwrap();
    assert_eq!(many_parsed.timeline_gaps.len(), 500);

    // 5. Large opposite-sign f64 linear interpolation does not overflow to Inf.
    let extreme_bytes = encode_tlrec(&RecordingBuildInput {
        source_format: "synthetic".to_string(),
        start_time_ns: None,
        duration_ns: 1000,
        metadata: RecordingExtraMetadata::default(),
        time_tables: vec![TimeTableInput { timestamps_ns: vec![0, 1000], interior_gaps: vec![] }],
        joint_tracks: vec![JointTrackInput {
            joint_id: "wrist_roll".to_string(),
            time_table: 0,
            interpolation: TrackInterpolation::Linear,
            value_type: ValueType::F64,
            values: vec![-1e308, 1e308],
        }],
        base_pose_tracks: vec![],
        object_tracks: vec![],
    })
    .unwrap();
    let grip_json = std::fs::read_to_string(td.join("synthetic/mimic_gripper.gltf.json")).unwrap();
    let mut grip_model = RobotModel::from_gltf_json(&grip_json).unwrap();
    let mut grip_bound =
        BoundRecording::bind(RobotRecording::from_bytes(&extreme_bytes).unwrap(), &grip_model, 1)
            .unwrap();
    let mid = grip_bound.sample_at(500, &mut grip_model).unwrap();
    assert!(mid.solve.resolved_joints[0].is_finite());

    // 6. Duplicate mimic binding rejected; single mimic track recorded in `ignored_mimic_joint_ids`.
    let dup_mimic = encode_tlrec(&RecordingBuildInput {
        source_format: "synthetic".to_string(),
        start_time_ns: None,
        duration_ns: 100,
        metadata: RecordingExtraMetadata::default(),
        time_tables: vec![TimeTableInput { timestamps_ns: vec![0, 100], interior_gaps: vec![] }],
        joint_tracks: vec![
            JointTrackInput {
                joint_id: "finger_right".to_string(),
                time_table: 0,
                interpolation: TrackInterpolation::Linear,
                value_type: ValueType::F64,
                values: vec![0.0, -0.01],
            },
            JointTrackInput {
                joint_id: "gripper_bot/finger_right".to_string(),
                time_table: 0,
                interpolation: TrackInterpolation::Linear,
                value_type: ValueType::F64,
                values: vec![0.0, -0.01],
            },
        ],
        base_pose_tracks: vec![],
        object_tracks: vec![],
    })
    .unwrap();
    assert!(BoundRecording::bind(RobotRecording::from_bytes(&dup_mimic).unwrap(), &grip_model, 1)
        .is_err());

    // 7. ReplayClock sub-nanosecond fractional accumulator never stalls at 0.0625x.
    let mut slow_clock = ReplayClock::new(100);
    slow_clock.set_speed(ReplayClock::MIN_SPEED).unwrap();
    slow_clock.play();
    for _ in 0..32 {
        slow_clock.advance(1); // 32 * 0.0625 = 2 ns
    }
    assert_eq!(slow_clock.current_time_ns(), 2);

    // 8. `embed_tlrec_into_glb` works on GLBs with no BIN chunk, no `scenes`, or null extras,
    //    and aligns BIN chunk on 8-byte boundary from GLB byte 0.
    let no_scene_gltf = json!({
        "asset": {"version": "2.0"},
        "buffers": null,
        "bufferViews": null,
        "nodes": [{
            "name": "r",
            "rotation": [-0.5, -0.5, -0.5, 0.5],
            "extras": {"semanticId": "r", "semanticType": "robotics.robot", "threeLive": {"robotics": {"version": 1, "sourceFrame": "ros-rep103"}}}
        }]
    });
    let no_bin_glb = pack_glb(&no_scene_gltf.to_string(), None);
    let embedded = embed_tlrec_into_glb(&no_bin_glb, &single_rec).unwrap();
    // Verify BIN chunk data begins at 8-byte-aligned offset from GLB byte 0.
    let json_len = u32::from_le_bytes(embedded[12..16].try_into().unwrap()) as usize;
    assert_eq!((20 + json_len + 8) % 8, 0);
    assert_eq!(
        extract_embedded_recording_from_glb(&embedded).unwrap(),
        Some(single_rec.as_slice())
    );

    // Rejects malformed `bufferView.buffer` (non-integer or non-zero) on extract.
    let bad_bv_glb = pack_glb(
        &json!({
            "asset": {"version": "2.0"},
            "scene": 0,
            "scenes": [{"nodes": [], "extras": {"threeLive": {"robotics": {"recording": {"version": 1, "bufferView": 0}}}}}],
            "bufferViews": [{"buffer": "external", "byteOffset": 0, "byteLength": 16}],
            "nodes": []
        })
        .to_string(),
        Some(&[0u8; 16]),
    );
    assert!(extract_embedded_recording_from_glb(&bad_bv_glb).is_err());
}

#[test]
fn object_tracks_decode_bind_sample_gap_and_c_abi() {
    use serde_json::json;

    let gltf = json!({
        "asset": {"version": "2.0"},
        "scene": 0,
        "scenes": [{"nodes": [0, 1, 2]}],
        "nodes": [
            {
                "name": "r0",
                "extras": {
                    "semanticId": "r0",
                    "semanticType": "robotics.robot",
                    "threeLive": {"robotics": {"version": 1}}
                }
            },
            {
                "name": "cube_raw",
                "translation": [0.1, 0.2, 0.3],
                "rotation": [0.0, 0.0, 0.0, 1.0],
                "extras": {"semanticId": "cube_a"}
            },
            {
                "name": "cube_b",
                "translation": [0.4, 0.5, 0.6]
            }
        ]
    });
    let gltf_str = gltf.to_string();
    let mut model = RobotModel::from_gltf_json(&gltf_str).unwrap();

    let rec_bytes = encode_tlrec(&RecordingBuildInput {
        source_format: "synthetic".to_string(),
        start_time_ns: None,
        duration_ns: 4_000_000_000,
        metadata: RecordingExtraMetadata::default(),
        time_tables: vec![TimeTableInput {
            timestamps_ns: vec![1_000_000_000, 2_000_000_000, 4_000_000_000],
            interior_gaps: vec![[2_000_000_000, 4_000_000_000]],
        }],
        joint_tracks: vec![],
        base_pose_tracks: vec![],
        object_tracks: vec![
            ObjectTrackInput {
                node_id: "cube_a".to_string(),
                frame: ObjectTrackFrame::Gltf,
                time_table: 0,
                interpolation: TrackInterpolation::Linear,
                poses: vec![
                    LocalTrs { translation: [1.0, 2.0, 3.0], rotation: [0.0, 0.0, 0.0, 1.0] },
                    LocalTrs { translation: [3.0, 4.0, 5.0], rotation: [0.0, 1.0, 0.0, 0.0] },
                    LocalTrs { translation: [9.0, 9.0, 9.0], rotation: [0.0, 0.0, 0.0, 1.0] },
                ],
            },
            ObjectTrackInput {
                node_id: "cube_b".to_string(),
                frame: ObjectTrackFrame::RosRep103,
                time_table: 0,
                interpolation: TrackInterpolation::Step,
                poses: vec![
                    LocalTrs { translation: [1.0, 2.0, 3.0], rotation: [0.0, 0.0, 0.0, 1.0] },
                    LocalTrs { translation: [1.0, 2.0, 3.0], rotation: [0.0, 0.0, 0.0, 1.0] },
                    LocalTrs { translation: [4.0, 5.0, 6.0], rotation: [0.0, 0.0, 0.0, 1.0] },
                ],
            },
            ObjectTrackInput {
                node_id: "missing_obj".to_string(),
                frame: ObjectTrackFrame::Gltf,
                time_table: 0,
                interpolation: TrackInterpolation::Linear,
                poses: vec![LocalTrs::IDENTITY; 3],
            },
            // Robot-owned node must stay unmatched.
            ObjectTrackInput {
                node_id: "r0".to_string(),
                frame: ObjectTrackFrame::Gltf,
                time_table: 0,
                interpolation: TrackInterpolation::Linear,
                poses: vec![LocalTrs::IDENTITY; 3],
            },
        ],
    })
    .unwrap();

    let rec = RobotRecording::from_bytes(&rec_bytes).unwrap();
    let mut bound = BoundRecording::bind(rec, &model, 1).unwrap();
    assert_eq!(bound.metadata().bound_object_node_indices, vec![1, 2]);
    assert_eq!(bound.metadata().bound_object_ids, vec!["cube_a", "cube_b"]);
    assert_eq!(bound.metadata().unmatched_object_ids, vec!["missing_obj", "r0"]);
    assert_eq!(bound.metadata().bound_object_default_trs[0], [0.1, 0.2, 0.3, 0.0, 0.0, 0.0, 1.0]);

    // Leading gap -> NoData keeps default TRS.
    let s0 = bound.sample_at(500_000_000, &mut model).unwrap();
    assert_eq!(s0.overall_status, ReplayOverallStatus::NoData);
    assert_eq!(s0.active_gap, Some((0, 1_000_000_000)));
    assert_eq!(s0.object_statuses, vec![TrackStatus::NoData, TrackStatus::NoData]);
    assert_eq!(s0.object_local_trs[0].translation, [0.1, 0.2, 0.3]);

    // Midpoint linear interp + ros-rep103 conversion.
    let s1 = bound.sample_at(1_500_000_000, &mut model).unwrap();
    assert_eq!(s1.overall_status, ReplayOverallStatus::Valid);
    assert_eq!(s1.object_statuses, vec![TrackStatus::Valid, TrackStatus::Valid]);
    assert!((s1.object_local_trs[0].translation[0] - 2.0).abs() < 1e-12);
    assert!((s1.object_local_trs[0].translation[1] - 3.0).abs() < 1e-12);
    assert!((s1.object_local_trs[0].translation[2] - 4.0).abs() < 1e-12);
    let exp_b =
        ros_pose_to_gltf(LocalTrs { translation: [1.0, 2.0, 3.0], rotation: [0.0, 0.0, 0.0, 1.0] });
    for k in 0..3 {
        assert!((s1.object_local_trs[1].translation[k] - exp_b.translation[k]).abs() < 1e-12);
    }

    // Interior gap -> AllGap holds last valid sample.
    let sg = bound.sample_at(3_000_000_000, &mut model).unwrap();
    assert_eq!(sg.overall_status, ReplayOverallStatus::AllGap);
    assert_eq!(sg.active_gap, Some((2_000_000_000, 4_000_000_000)));
    assert_eq!(sg.object_statuses, vec![TrackStatus::Gap, TrackStatus::Gap]);
    assert_eq!(sg.object_local_trs[0].translation, [3.0, 4.0, 5.0]);

    // Duplicate binding to the same node via semanticId and name is rejected.
    let dup_bytes = encode_tlrec(&RecordingBuildInput {
        source_format: "synthetic".to_string(),
        start_time_ns: None,
        duration_ns: 1_000_000_000,
        metadata: RecordingExtraMetadata::default(),
        time_tables: vec![TimeTableInput { timestamps_ns: vec![0], interior_gaps: vec![] }],
        joint_tracks: vec![],
        base_pose_tracks: vec![],
        object_tracks: vec![
            ObjectTrackInput {
                node_id: "cube_a".to_string(),
                frame: ObjectTrackFrame::Gltf,
                time_table: 0,
                interpolation: TrackInterpolation::Step,
                poses: vec![LocalTrs::IDENTITY],
            },
            ObjectTrackInput {
                node_id: "cube_raw".to_string(),
                frame: ObjectTrackFrame::Gltf,
                time_table: 0,
                interpolation: TrackInterpolation::Step,
                poses: vec![LocalTrs::IDENTITY],
            },
        ],
    })
    .unwrap();
    assert!(
        BoundRecording::bind(RobotRecording::from_bytes(&dup_bytes).unwrap(), &model, 1).is_err()
    );

    // Verify C ABI metadata & buffer sampling includes object TRS.
    let glb = pack_glb(&gltf_str, None);
    let mut err_buf = [0u8; 256];
    let mh = unsafe {
        three_live_robotics_create(glb.as_ptr(), glb.len(), err_buf.as_mut_ptr(), err_buf.len())
    };
    assert!(mh > 0);
    let rh = unsafe {
        three_live_robotics_recording_create(
            mh,
            rec_bytes.as_ptr(),
            rec_bytes.len(),
            err_buf.as_mut_ptr(),
            err_buf.len(),
        )
    };
    assert!(rh > 0);
    let meta_len =
        unsafe { three_live_robotics_recording_metadata_json(rh, std::ptr::null_mut(), 0) };
    assert!(meta_len > 0);
    let mut meta_buf = vec![0u8; meta_len as usize];
    let meta_len2 = unsafe {
        three_live_robotics_recording_metadata_json(rh, meta_buf.as_mut_ptr(), meta_buf.len())
    };
    assert_eq!(meta_len, meta_len2);
    let meta_val: Value = serde_json::from_slice(&meta_buf).unwrap();
    assert_eq!(meta_val["boundObjectNodeIndices"], json!([1, 2]));
    let mut buf = vec![0.0f64; model.recording_buffer_doubles() + 2 * TRS_STRIDE];
    let mut statuses = vec![0u8; 1 + 2];
    let mut gap_info = [0u64; 3];
    assert_eq!(
        unsafe {
            three_live_robotics_recording_sample(
                mh,
                rh,
                1_500_000_000,
                buf.as_mut_ptr(),
                buf.len(),
                statuses.as_mut_ptr(),
                statuses.len(),
                gap_info.as_mut_ptr(),
                gap_info.len(),
            )
        },
        0
    );
    let obj_off = model.recording_buffer_doubles();
    assert!((buf[obj_off] - 2.0).abs() < 1e-12);
    assert_eq!(statuses[1], TrackStatus::Valid as u8);
    assert_eq!(three_live_robotics_recording_destroy(rh), 0);
    assert_eq!(three_live_robotics_destroy(mh), 0);
}
