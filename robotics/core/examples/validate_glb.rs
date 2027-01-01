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

//! Validates a robotics GLB/glTF file against `three-live-robotics-core` and solves sample poses.

use std::env;
use std::fs;
use std::process;
use three_live_robotics::RobotModel;

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    if args.is_empty() {
        eprintln!("usage: validate_glb <robot.glb> [--joints v0,v1,...]");
        process::exit(2);
    }
    let glb_path = &args[0];
    let mut custom_joints: Option<Vec<f64>> = None;
    let mut i = 1;
    while i < args.len() {
        if args[i] == "--joints" && i + 1 < args.len() {
            let parsed: Result<Vec<f64>, _> = args[i + 1]
                .split(',')
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::parse::<f64>)
                .collect();
            match parsed {
                Ok(v) => custom_joints = Some(v),
                Err(e) => {
                    eprintln!("invalid --joints value: {e}");
                    process::exit(2);
                }
            }
            i += 2;
        } else {
            eprintln!("unexpected argument: {}", args[i]);
            process::exit(2);
        }
    }

    let bytes = fs::read(glb_path).unwrap_or_else(|e| {
        eprintln!("failed to read {glb_path}: {e}");
        process::exit(1);
    });

    let mut model = RobotModel::from_bytes(&bytes).unwrap_or_else(|e| {
        eprintln!("three-live-robotics-core rejected {glb_path}: {e}");
        process::exit(1);
    });

    let meta = model.metadata().clone();
    let q = custom_joints.unwrap_or_else(|| model.default_joint_values());
    if q.len() != meta.joints.len() {
        eprintln!("expected {} joint values, got {}", meta.joints.len(), q.len());
        process::exit(2);
    }

    let mut verify_pose = |values: &[f64], label: &str| {
        let out = model.solve(values).unwrap_or_else(|e| {
            eprintln!("solve({label}) failed on {glb_path}: {e}");
            process::exit(1);
        });
        for (idx, p) in out.link_world_trs.iter().enumerate() {
            assert!(
                p.translation.iter().all(|v| v.is_finite())
                    && p.rotation.iter().all(|v| v.is_finite()),
                "{glb_path} ({label}): non-finite link pose at index {idx}"
            );
            let qnorm = (p.rotation[0].powi(2)
                + p.rotation[1].powi(2)
                + p.rotation[2].powi(2)
                + p.rotation[3].powi(2))
            .sqrt();
            assert!(
                (qnorm - 1.0).abs() < 1e-6,
                "{glb_path} ({label}): non-unit link quat norm {qnorm} at index {idx}"
            );
        }
        for (idx, p) in out.frame_world_trs.iter().enumerate() {
            assert!(
                p.translation.iter().all(|v| v.is_finite())
                    && p.rotation.iter().all(|v| v.is_finite()),
                "{glb_path} ({label}): non-finite frame pose at index {idx}"
            );
            let qnorm = (p.rotation[0].powi(2)
                + p.rotation[1].powi(2)
                + p.rotation[2].powi(2)
                + p.rotation[3].powi(2))
            .sqrt();
            assert!(
                (qnorm - 1.0).abs() < 1e-6,
                "{glb_path} ({label}): non-unit frame quat norm {qnorm} at index {idx}"
            );
        }
        out
    };

    // Solve requested (or default) pose, plus lower/upper/midpoint bounds to exercise limits & mimics.
    let solved = verify_pose(&q, "requested");
    if !meta.joints.is_empty() {
        let lowers: Vec<f64> = meta.joints.iter().map(|j| j.lower.unwrap_or(-1.0)).collect();
        let uppers: Vec<f64> = meta.joints.iter().map(|j| j.upper.unwrap_or(1.0)).collect();
        let mids: Vec<f64> =
            lowers.iter().zip(uppers.iter()).map(|(a, b)| a * 0.5 + b * 0.5).collect();
        verify_pose(&lowers, "lower");
        verify_pose(&uppers, "upper");
        verify_pose(&mids, "mid");
    }

    let link_poses: Vec<[f64; 7]> = solved
        .link_world_trs
        .iter()
        .map(|p| {
            [
                p.translation[0],
                p.translation[1],
                p.translation[2],
                p.rotation[0],
                p.rotation[1],
                p.rotation[2],
                p.rotation[3],
            ]
        })
        .collect();
    let frame_poses: Vec<[f64; 7]> = solved
        .frame_world_trs
        .iter()
        .map(|p| {
            [
                p.translation[0],
                p.translation[1],
                p.translation[2],
                p.rotation[0],
                p.rotation[1],
                p.rotation[2],
                p.rotation[3],
            ]
        })
        .collect();

    let report = serde_json::json!({
        "robots": meta.robots,
        "jointCount": meta.joints.len(),
        "linkCount": meta.links.len(),
        "frameCount": meta.frames.len(),
        "joints": meta.joints,
        "links": meta.links,
        "frames": meta.frames,
        "effectiveJointValues": solved.resolved_joints,
        "linkWorldPoses": link_poses,
        "frameWorldPoses": frame_poses,
    });
    println!("{}", serde_json::to_string(&report).expect("serialize report"));
}
