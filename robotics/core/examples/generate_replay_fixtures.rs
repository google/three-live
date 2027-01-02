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

//! Deterministically generates the 4 checked-in `.tlrec` v1 replay fixtures and
//! `robotics/testdata/replay_goldens.json` shared across Rust, Web TS, Android, iOS, and CLI.

use serde_json::{json, Value};
use std::fs;
use std::path::PathBuf;
use three_live_robotics::{
    encode_tlrec, BasePoseTrackInput, BoundRecording, JointTrackInput, LocalTrs,
    RecordingBuildInput, RecordingExtraMetadata, RobotModel, RobotRecording, TimeTableInput,
    TrackInterpolation, ValueType,
};

const MS: u64 = 1_000_000;

fn quat_z(yaw: f64) -> [f64; 4] {
    let h = 0.5 * yaw;
    [0.0, 0.0, h.sin(), h.cos()]
}

fn build_so101_pick_with_gap() -> Vec<u8> {
    // Duration 5.0 s:
    //   Leading gap:  [0, 200ms]
    //   Segment 1:    200ms ..= 1800ms (step 200ms, 9 samples)
    //   Interior gap: (1800ms, 3300ms) (1.5 s dropout)
    //   Segment 2:    3300ms ..= 4700ms (step 200ms, 8 samples)
    //   Trailing gap: (4700ms, 5000ms]
    let mut ts = Vec::new();
    for k in 0..=8u64 {
        ts.push((200 + k * 200) * MS);
    }
    for k in 0..=7u64 {
        ts.push((3300 + k * 200) * MS);
    }
    let joints: [(&str, f64, f64); 6] = [
        ("Rotation", 0.0, 0.85),
        ("Pitch", -0.2, -1.35),
        ("Elbow", 0.15, 1.45),
        ("Wrist_Pitch", -0.1, 0.65),
        ("Wrist_Roll", 0.0, 0.9),
        ("Jaw", 0.05, 1.1),
    ];
    let joint_tracks = joints
        .iter()
        .enumerate()
        .map(|(idx, &(id, v0, v1))| {
            let values = ts
                .iter()
                .map(|&t| {
                    let s = (t as f64) / (5000.0 * MS as f64);
                    let wave = (std::f64::consts::PI * s + 0.2 * idx as f64).sin();
                    v0 + (v1 - v0) * (0.5 + 0.5 * wave)
                })
                .collect();
            JointTrackInput {
                joint_id: id.to_string(),
                time_table: 0,
                interpolation: TrackInterpolation::Linear,
                value_type: ValueType::F32,
                values,
            }
        })
        .collect();

    encode_tlrec(&RecordingBuildInput {
        source_format: "ros2-mcap".to_string(),
        start_time_ns: Some("1735718400000000000".to_string()),
        duration_ns: 5000 * MS,
        metadata: RecordingExtraMetadata {
            task_id: Some("so101_pick_with_gap".to_string()),
            task_instruction: None,
            fixed_frame: Some("base".to_string()),
            origin_offset_ros: None,
        },
        time_tables: vec![TimeTableInput {
            timestamps_ns: ts,
            interior_gaps: vec![[1800 * MS, 3300 * MS]],
        }],
        joint_tracks,
        base_pose_tracks: vec![],
        object_tracks: vec![],
    })
    .expect("encode so101_pick_with_gap")
}

fn build_quadruped_walk_tf() -> Vec<u8> {
    // Duration 4.0 s on Go2 (12 joints + ROS /tf base pose):
    //   Table 0 (joints): 0ms ..= 4000ms every 200ms (continuous, no gaps)
    //   Table 1 (/tf base pose): 0ms ..= 1400ms (step 200ms), GAP (1400ms, 2600ms), 2600ms ..= 4000ms
    let joint_ts: Vec<u64> = (0..=20u64).map(|k| k * 200 * MS).collect();
    let mut tf_ts: Vec<u64> = (0..=7u64).map(|k| k * 200 * MS).collect();
    for k in 0..=7u64 {
        tf_ts.push((2600 + k * 200) * MS);
    }

    let joint_ids = [
        "FL_hip_joint",
        "FL_thigh_joint",
        "FL_calf_joint",
        "FR_hip_joint",
        "FR_thigh_joint",
        "FR_calf_joint",
        "RL_hip_joint",
        "RL_thigh_joint",
        "RL_calf_joint",
        "RR_hip_joint",
        "RR_thigh_joint",
        "RR_calf_joint",
    ];
    let joint_tracks = joint_ids
        .iter()
        .enumerate()
        .map(|(idx, &id)| {
            let phase = (idx % 4) as f64 * 0.5 * std::f64::consts::PI;
            let values = joint_ts
                .iter()
                .map(|&t| {
                    let sec = t as f64 / 1e9;
                    match idx % 3 {
                        0 => 0.12 * (2.0 * sec + phase).sin(),
                        1 => 0.75 + 0.25 * (2.0 * sec + phase).sin(),
                        _ => -1.55 + 0.22 * (2.0 * sec + phase).cos(),
                    }
                })
                .collect();
            JointTrackInput {
                joint_id: id.to_string(),
                time_table: 0,
                interpolation: TrackInterpolation::Linear,
                value_type: ValueType::F32,
                values,
            }
        })
        .collect();

    let poses: Vec<LocalTrs> = tf_ts
        .iter()
        .map(|&t| {
            let sec = t as f64 / 1e9;
            // Drive forward in ROS +X, gentle curve in +Y, and rotate yaw around ROS +Z.
            LocalTrs {
                translation: [0.45 * sec, 0.15 * (0.6 * sec).sin(), 0.02 * (3.0 * sec).sin()],
                rotation: quat_z(0.35 * sec),
            }
        })
        .collect();

    encode_tlrec(&RecordingBuildInput {
        source_format: "ros2-mcap".to_string(),
        start_time_ns: Some("1735718500000000000".to_string()),
        duration_ns: 4000 * MS,
        metadata: RecordingExtraMetadata {
            task_id: Some("quadruped_walk_tf".to_string()),
            task_instruction: None,
            fixed_frame: Some("odom".to_string()),
            origin_offset_ros: Some([12.5, -4.25, 0.0]),
        },
        time_tables: vec![
            TimeTableInput { timestamps_ns: joint_ts, interior_gaps: vec![] },
            TimeTableInput { timestamps_ns: tf_ts, interior_gaps: vec![[1400 * MS, 2600 * MS]] },
        ],
        joint_tracks,
        base_pose_tracks: vec![BasePoseTrackInput {
            robot_id: "go2".to_string(),
            time_table: 1,
            interpolation: TrackInterpolation::Linear,
            poses,
        }],
        object_tracks: vec![],
    })
    .expect("encode quadruped_walk_tf")
}

fn build_multi_rate_arm_gripper() -> Vec<u8> {
    // Duration 3.0 s on `mimic_gripper.gltf.json` (`gripper_bot`):
    //   Table 0 (wrist_roll, continuous @ 50 Hz): 0ms ..= 3000ms every 20ms (no gaps)
    //   Table 1 (finger_left, prismatic driver @ 10 Hz): 100ms ..= 900ms, GAP (900ms, 2100ms), 2100ms ..= 2800ms
    let wrist_ts: Vec<u64> = (0..=150u64).map(|k| k * 20 * MS).collect();
    let mut finger_ts: Vec<u64> = (1..=9u64).map(|k| k * 100 * MS).collect();
    for k in 21..=28u64 {
        finger_ts.push(k * 100 * MS);
    }

    let wrist_vals: Vec<f64> = wrist_ts.iter().map(|&t| 1.8 * (t as f64 / 1e9)).collect();
    let finger_vals: Vec<f64> = finger_ts
        .iter()
        .map(|&t| {
            let s = (t as f64) / (3000.0 * MS as f64);
            0.005 + 0.03 * (0.5 - 0.5 * (std::f64::consts::TAU * s).cos())
        })
        .collect();

    encode_tlrec(&RecordingBuildInput {
        source_format: "ros2-mcap".to_string(),
        start_time_ns: Some("1735718600000000000".to_string()),
        duration_ns: 3000 * MS,
        metadata: RecordingExtraMetadata::default(),
        time_tables: vec![
            TimeTableInput { timestamps_ns: wrist_ts, interior_gaps: vec![] },
            TimeTableInput { timestamps_ns: finger_ts, interior_gaps: vec![[900 * MS, 2100 * MS]] },
        ],
        joint_tracks: vec![
            JointTrackInput {
                joint_id: "wrist_roll".to_string(),
                time_table: 0,
                interpolation: TrackInterpolation::Linear,
                value_type: ValueType::F64,
                values: wrist_vals,
            },
            JointTrackInput {
                joint_id: "finger_left".to_string(),
                time_table: 1,
                interpolation: TrackInterpolation::Linear,
                value_type: ValueType::F64,
                values: finger_vals,
            },
        ],
        base_pose_tracks: vec![],
        object_tracks: vec![],
    })
    .expect("encode multi_rate_arm_gripper")
}

fn build_safari_episode_synthetic() -> Vec<u8> {
    // Duration 2.0 s @ 20 Hz (50ms step), `sourceFormat: "safari-mcap"`, `step` on Jaw + `linear` on arm.
    let ts: Vec<u64> = (0..=40u64).map(|k| k * 50 * MS).collect();
    let specs: [(&str, TrackInterpolation, f64, f64); 6] = [
        ("Rotation", TrackInterpolation::Linear, -0.4, 0.5),
        ("Pitch", TrackInterpolation::Linear, -0.5, -1.6),
        ("Elbow", TrackInterpolation::Linear, 0.4, 1.8),
        ("Wrist_Pitch", TrackInterpolation::Linear, -0.3, 0.45),
        ("Wrist_Roll", TrackInterpolation::Linear, -0.6, 0.6),
        ("Jaw", TrackInterpolation::Step, 0.0, 1.2),
    ];
    let joint_tracks = specs
        .iter()
        .map(|&(id, interp, a, b)| {
            let values = ts
                .iter()
                .map(|&t| {
                    let u = (t as f64) / (2000.0 * MS as f64);
                    a + (b - a) * u
                })
                .collect();
            JointTrackInput {
                joint_id: id.to_string(),
                time_table: 0,
                interpolation: interp,
                value_type: ValueType::F64,
                values,
            }
        })
        .collect();

    encode_tlrec(&RecordingBuildInput {
        source_format: "safari-mcap".to_string(),
        start_time_ns: Some("1735718700000000000".to_string()),
        duration_ns: 2000 * MS,
        metadata: RecordingExtraMetadata {
            task_id: Some("aloha_sim_pick_banana".to_string()),
            task_instruction: Some("Pick up the banana and place it in the bowl".to_string()),
            fixed_frame: None,
            origin_offset_ros: None,
        },
        time_tables: vec![TimeTableInput { timestamps_ns: ts, interior_gaps: vec![] }],
        joint_tracks,
        base_pose_tracks: vec![],
        object_tracks: vec![],
    })
    .expect("encode safari_episode_synthetic")
}

fn status_name(s: three_live_robotics::TrackStatus) -> &'static str {
    match s {
        three_live_robotics::TrackStatus::Valid => "valid",
        three_live_robotics::TrackStatus::Gap => "gap",
        three_live_robotics::TrackStatus::NoData => "no_data",
        three_live_robotics::TrackStatus::Untracked => "untracked",
    }
}

fn overall_name(s: three_live_robotics::ReplayOverallStatus) -> &'static str {
    match s {
        three_live_robotics::ReplayOverallStatus::Valid => "valid",
        three_live_robotics::ReplayOverallStatus::PartialGap => "partial_gap",
        three_live_robotics::ReplayOverallStatus::AllGap => "all_gap",
        three_live_robotics::ReplayOverallStatus::NoData => "no_data",
    }
}

fn main() {
    let td = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../testdata");
    let rec_dir = td.join("recordings");
    fs::create_dir_all(&rec_dir).expect("create recordings dir");

    struct CaseSpec {
        name: &'static str,
        model_rel: &'static str,
        rec_rel: &'static str,
        bytes: Vec<u8>,
        probes_ns: Vec<u64>,
    }

    let cases = vec![
        CaseSpec {
            name: "so101_pick_with_gap",
            model_rel: "mujoco/so_arm100_mjcf.gltf.json",
            rec_rel: "recordings/so101_pick_with_gap.tlrec",
            bytes: build_so101_pick_with_gap(),
            probes_ns: vec![
                0,
                100 * MS,  // leading gap
                200 * MS,  // exact first sample
                500 * MS,  // mid-interpolation
                1800 * MS, // exact pre-gap boundary
                1801 * MS, // 1ms into interior gap
                2550 * MS, // mid interior gap
                3299 * MS, // 1ms before gap end
                3300 * MS, // exact post-gap sample
                4050 * MS, // mid segment 2
                4850 * MS, // trailing gap
                5500 * MS, // out-of-bounds clamp (> duration)
            ],
        },
        CaseSpec {
            name: "quadruped_walk_tf",
            model_rel: "mujoco/go2_mjcf.gltf.json",
            rec_rel: "recordings/quadruped_walk_tf.tlrec",
            bytes: build_quadruped_walk_tf(),
            probes_ns: vec![
                0,
                100 * MS,
                500 * MS,
                1400 * MS, // exact pre-tf-gap
                1500 * MS, // partial gap (tf gapped, joints valid)
                2000 * MS, // mid partial gap
                2599 * MS, // end of partial gap
                2600 * MS, // exact tf resume
                3100 * MS, // interpolated joints + SLERP base pose
                3500 * MS,
                4000 * MS, // exact end
                4500 * MS, // clamp to end
            ],
        },
        CaseSpec {
            name: "multi_rate_arm_gripper",
            model_rel: "synthetic/mimic_gripper.gltf.json",
            rec_rel: "recordings/multi_rate_arm_gripper.tlrec",
            bytes: build_multi_rate_arm_gripper(),
            probes_ns: vec![
                0,         // wrist valid, finger leading no_data (+ mimic inherits no_data)
                50 * MS,   // partial leading no_data
                100 * MS,  // exact finger start (all valid)
                450 * MS,  // mid both valid
                900 * MS,  // exact pre-gap boundary
                950 * MS,  // partial gap (finger + mimics gapped, wrist valid)
                1500 * MS, // mid gripper gap
                2100 * MS, // exact gripper resume
                2450 * MS, // both valid
                2800 * MS, // exact finger end
                2900 * MS, // partial trailing gap on finger
                3000 * MS, // end
            ],
        },
        CaseSpec {
            name: "safari_episode_synthetic",
            model_rel: "mujoco/so_arm100_mjcf.gltf.json",
            rec_rel: "recordings/safari_episode_synthetic.tlrec",
            bytes: build_safari_episode_synthetic(),
            probes_ns: vec![
                0,
                25 * MS,   // linear on arm, step on Jaw
                50 * MS,   // exact hit
                475 * MS,  // mid-step
                1000 * MS, // midpoint
                1525 * MS,
                1999 * MS,
                2000 * MS,
                2500 * MS, // clamp
            ],
        },
    ];

    let mut json_cases: Vec<Value> = Vec::new();
    for c in &cases {
        fs::write(td.join(c.rec_rel), &c.bytes).expect("write .tlrec");
        let model_json = fs::read_to_string(td.join(c.model_rel)).expect("read model");
        let mut model = RobotModel::from_gltf_json(&model_json).expect("parse model");
        let rec = RobotRecording::from_bytes(&c.bytes).expect("parse .tlrec");
        let mut bound = BoundRecording::bind(rec, &model, 1).expect("bind recording");

        let mut samples = Vec::new();
        for &t_ns in &c.probes_ns {
            let res = bound.sample_at(t_ns, &mut model).expect("sample_at");
            samples.push(json!({
                "queryTimeNs": t_ns,
                "clampedTimeNs": res.time_ns,
                "overallStatus": overall_name(res.overall_status),
                "activeGap": res.active_gap.map(|(a, b)| json!([a, b])),
                "jointStatuses": res.joint_statuses.iter().map(|&s| status_name(s)).collect::<Vec<_>>(),
                "robotBaseStatuses": res.robot_base_statuses.iter().map(|&s| status_name(s)).collect::<Vec<_>>(),
                "resolvedJoints": res.solve.resolved_joints,
                "rootLocalTrs": res.solve.root_local_trs.iter().map(|p| json!({
                    "translation": p.translation,
                    "rotation": p.rotation,
                })).collect::<Vec<_>>(),
                "movableLocalTrs": res.solve.movable_local_trs.iter().map(|p| json!({
                    "translation": p.translation,
                    "rotation": p.rotation,
                })).collect::<Vec<_>>(),
                "frameWorldTrs": res.solve.frame_world_trs.iter().map(|p| json!({
                    "translation": p.translation,
                    "rotation": p.rotation,
                })).collect::<Vec<_>>(),
            }));
        }
        json_cases.push(json!({
            "name": c.name,
            "model": c.model_rel,
            "recording": c.rec_rel,
            "durationNs": bound.duration_ns(),
            "timelineGaps": bound.metadata().timeline_gaps,
            "samples": samples,
        }));
        println!("Wrote {} ({} bytes, {} probes)", c.rec_rel, c.bytes.len(), c.probes_ns.len());
    }

    let doc = json!({
        "schemaVersion": 1,
        "jointTolerance": 1e-12,
        "positionToleranceMeters": 1e-12,
        "rotationToleranceRadians": 1e-12,
        "cases": json_cases,
    });
    let out_path = td.join("replay_goldens.json");
    fs::write(&out_path, serde_json::to_string_pretty(&doc).unwrap() + "\n")
        .expect("write replay_goldens.json");
    println!("Wrote {}", out_path.display());
}
