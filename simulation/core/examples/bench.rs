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

//! Times one tick with 200 bodies that are kept moving.
//! `cargo run --release -p three-live-sim-core --example bench -- [ticks]`

#[path = "../tests/common/mod.rs"]
mod common;

fn main() {
    let ticks = std::env::args().nth(1).and_then(|n| n.parse().ok()).unwrap_or(3600);
    let mut run = common::Run::new(&common::scene());
    let mut times: Vec<f64> = (0..ticks)
        .map(|_| {
            let start = std::time::Instant::now();
            run.tick();
            start.elapsed().as_secs_f64() * 1e3
        })
        .collect();
    times.sort_by(f64::total_cmp);
    let at = |share: f64| times[((times.len() - 1) as f64 * share) as usize];
    println!(
        "200 moving bodies, {ticks} ticks: p50 {:.3} ms, p99 {:.3} ms, max {:.3} ms, {}",
        at(0.5),
        at(0.99),
        at(1.0),
        run.hash()
    );
}
