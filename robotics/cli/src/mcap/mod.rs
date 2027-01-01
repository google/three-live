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

//! Streaming MCAP → `.tlrec` v1 conversion (ROS 2 `JointState` + `/tf` & `/tf_static`,
//! and Gemini Robotics SDK `safari_sdk` Protobuf + sharded episode directories).

pub mod cdr;
pub mod proto;
pub mod reader;
pub mod safari;
pub mod tf_tree;
pub mod tlrec_writer;

pub use reader::{
    check_not_sqlite_bag, read_mcap_summary, stream_mcap_messages, McapChannel, McapChunkIndex,
    McapMessageRef, McapSchema, McapStatistics, McapStreamStats, McapSummary, MCAP_MAGIC,
};
pub use safari::{
    list_mcap_episodes_in_dir, parse_joint_map_file, parse_joint_map_spec,
    resolve_mcap_input_shards, JointMapEntry,
};
pub use tlrec_writer::{
    convert_mcap, convert_ros2_mcap, GapPolicy, McapConvertOptions, McapConvertResult,
    McapConvertStats, TimestampSource,
};
