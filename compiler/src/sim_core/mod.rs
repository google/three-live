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

//! The shared simulation core for Android, iOS, and the agent tools.
//!
//! It covers rigid bodies, joints, character movement, the follow camera, and trigger zones. Web
//! keeps its TypeScript version, and `testdata/golden/sim_*` holds both to the same results. Part
//! of the small `kernels` library, so it must not depend on the JavaScript engine or `serde_json`.

pub mod ffi;
pub mod json;
pub mod math;
mod rigid_body;
pub mod traits;
pub mod world;

pub use json::Json;
pub use world::{Config, Event, EventKind, Input, LoadError, World};
