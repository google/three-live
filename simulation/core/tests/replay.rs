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

//! Every platform must end up in exactly the same state. CI runs this on Linux and macOS, and
//! `simulation/web/tests/replay_test.mjs` runs it in WebAssembly.

mod common;

#[test]
fn same_state_as_every_other_platform() {
    let expected: std::collections::BTreeMap<u32, String> =
        serde_json::from_str(include_str!("../../testdata/replay_hashes.json")).unwrap();
    let mut run = common::Run::new(&common::scene());
    let mut found = expected.clone();
    for tick in 1..=*expected.keys().last().unwrap() {
        run.tick();
        if let Some(hash) = found.get_mut(&tick) {
            let value: serde_json::Value = serde_json::from_str(&run.hash()).unwrap();
            *hash = value["hash"].as_str().unwrap().to_string();
        }
    }
    assert_eq!(found, expected, "if the change was intended, update replay_hashes.json");
}
