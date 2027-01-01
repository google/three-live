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

//! A busy scene, driven through the C ABI. `simulation/web/tests/replay_test.mjs` runs exactly the
//! same one through WebAssembly, so keep the two in step.

use three_live_sim::api::*;

/// 200 boxes, balls and capsules on a floor, with a character running and jumping among them.
pub fn scene() -> String {
    let mut entities = vec![
        r#"{"prefab": "floor"}"#.to_string(),
        r#"{"prefab": "hero", "at": [0, 0, 9]}"#.to_string(),
    ];
    for i in 0..200 {
        let prefab = ["box", "ball", "pill"][i % 3];
        let (x, y, z) = (i % 10, i / 50, (i / 10) % 5);
        let half = i as f64 * 0.05;
        entities.push(format!(
            r#"{{"prefab": "{prefab}", "at": [{}, {}, {}], "rotation": [0, {}, 0, {}]}}"#,
            x as f64 * 1.25 - 6.0,
            y as f64 * 1.5 + 0.5,
            z as f64 * 1.25 - 3.0,
            three_live_sim_math(0, half, 0.0),
            three_live_sim_math(1, half, 0.0)
        ));
    }
    format!(
        r#"{{"seed": 11, "prefabs": [
        {{"name": "floor", "body": "static", "collider": {{"shape": "box", "size": [40, 1, 40], "offset": [0, -0.5, 0]}}}},
        {{"name": "hero", "body": "character", "collider": {{"shape": "capsule", "radius": 0.3, "height": 1.4}}}},
        {{"name": "box", "body": "dynamic", "collider": {{"shape": "box", "size": [0.8, 0.8, 0.8]}}}},
        {{"name": "ball", "body": "dynamic", "collider": {{"shape": "sphere", "radius": 0.4}}}},
        {{"name": "pill", "body": "dynamic", "collider": {{"shape": "capsule", "radius": 0.3, "height": 1}}}}],
        "entities": [{}]}}"#,
        entities.join(",")
    )
}

pub struct Run {
    handle: i64,
    data: Vec<f64>,
    tick: u32,
}

impl Run {
    pub fn new(scene: &str) -> Run {
        // SAFETY: the pointer and length describe `scene`; a null message is allowed.
        let handle =
            unsafe { three_live_sim_create(scene.as_ptr(), scene.len(), std::ptr::null_mut(), 0) };
        assert!(handle > 0, "scene rejected");
        let mut data = vec![0.0; three_live_sim_buffer_len(handle) as usize];
        // SAFETY: `data` is live and has the length given.
        unsafe { three_live_sim_reset(handle, data.as_mut_ptr(), data.len()) };
        Run { handle, data, tick: 0 }
    }

    /// One tick. Tosses eight bodies at random so that nothing comes to rest.
    pub fn tick(&mut self) {
        let random = || three_live_sim_random(self.handle);
        let commands = self.data.len() - 256 * 8;
        for k in 0..8 {
            let slot = 2 + (random() * 200.0) as usize;
            let velocity = [random() * 6.0 - 3.0, random() * 5.0, random() * 6.0 - 3.0];
            let c = commands + k * 8;
            self.data[c] = 4.0;
            self.data[c + 1] = self.data[32 + slot * 12];
            self.data[c + 2..c + 5].copy_from_slice(&velocity);
        }
        self.data[3] = 8.0;
        let angle = self.tick as f64 * 0.05;
        self.data[0] = three_live_sim_math(1, angle, 0.0);
        self.data[1] = three_live_sim_math(0, angle, 0.0);
        self.data[2] = f64::from(self.tick.is_multiple_of(50));
        // SAFETY: `data` is live and has the length given.
        let status =
            unsafe { three_live_sim_tick(self.handle, self.data.as_mut_ptr(), self.data.len()) };
        assert_eq!(status, 0);
        self.tick += 1;
    }

    pub fn hash(&self) -> String {
        let (request, mut out) = (r#"{"get": "hash"}"#, [0u8; 64]);
        // SAFETY: both pointers come from live buffers of the lengths given.
        let n = unsafe {
            three_live_sim_inspect(
                self.handle,
                request.as_ptr(),
                request.len(),
                out.as_mut_ptr(),
                out.len(),
            )
        };
        String::from_utf8_lossy(&out[..n as usize]).into_owned()
    }
}

impl Drop for Run {
    fn drop(&mut self) {
        three_live_sim_dispose(self.handle);
    }
}
