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

//! Shared robotics kinematics core for Three-Live.
//!
//! Parses and validates `extras.threeLive.robotics` (v1) metadata from binary GLB or glTF JSON
//! scenes, resolves joint limits and mimic dependencies, and evaluates `f64` forward kinematics
//! for articulated links and named frames.
//!
//! Used directly in Rust (CLI / tests), via C ABI on iOS/macOS, and via JNI on Android.
//! Base `three-live` does not depend on this crate, and this crate has no dependency on Boa,
//! Rapier, `simulation`, or any renderer.

pub mod api;
pub mod fk;
#[cfg(feature = "jni")]
pub mod jni;
pub mod schema;

// Handles, panic guard, and shared buffer checks shared with Three-Live's stateful native modules.
#[allow(dead_code)]
#[path = "../../../compiler/src/native_layer.rs"]
mod native_layer;

pub use fk::{BufferLayout, FramePose, LocalTrs, RobotModel, SolveResult, WorldTrs};
pub use schema::{
    extract_gltf_json_from_glb, validate_robot_glb, validate_robot_gltf_json, JointKind, MimicSpec,
    MovableNodeMeta, RobotError, RobotFrameMeta, RobotJointMeta, RobotLinkMeta, RobotMetadata,
    RobotRootMeta, ROBOTICS_SCHEMA_VERSION,
};
