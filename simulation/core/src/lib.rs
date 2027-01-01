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

//! The simulation package's core: entities, a fixed-step clock, events, snapshots, seeded random
//! numbers, and optional physics on [Rapier](https://rapier.rs).
//!
//! The same code runs on Android and iOS (C ABI), on the web (WebAssembly) and in agent tools.
//! Given the same scene, seed, inputs and commands, every platform reaches the same state, which
//! [`World::state_hash`] makes easy to check.
//!
//! It knows nothing about games or rendering. `three-live` does not depend on it.

pub mod api;
mod kernels;
pub mod reach;
pub mod scene;
pub mod world;

#[cfg(feature = "physics")]
mod physics;

// Handles and error codes are shared with Three-Live's other stateful native modules.
#[allow(dead_code)]
#[path = "../../../compiler/src/native_layer.rs"]
mod native_layer;

pub use scene::Scene;
pub use world::{Command, Event, EventKind, Input, World, STEP};
