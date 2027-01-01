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

//! Streaming MCAP-to-`.tlrec` converter module (ROS 2 `JointState` + `/tf` & `/tf_static`).

pub mod cdr;
pub mod reader;
pub mod tf_tree;
pub mod tlrec_writer;

pub use reader::{check_not_sqlite_bag, read_mcap_summary, McapSummary, MCAP_MAGIC};
pub use tlrec_writer::{
    convert_ros2_mcap, GapPolicy, McapConvertOptions, McapConvertResult, McapConvertStats,
    TimestampSource,
};
