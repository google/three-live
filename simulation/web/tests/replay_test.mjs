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

// Runs the scene of `simulation/core/tests/common/mod.rs` in WebAssembly and checks that it ends
// up in the same state as on every other platform. Keep the two in step.
//
//   cargo build --release -p three-live-sim-core --target wasm32-unknown-unknown
//   node simulation/web/tests/replay_test.mjs

import assert from 'node:assert';
import {readFileSync} from 'node:fs';

const root = new URL('../../../', import.meta.url);
const target = process.env.CARGO_TARGET_DIR ? `file://${process.env.CARGO_TARGET_DIR}/` : new URL('target/', root);
const wasm = readFileSync(new URL('wasm32-unknown-unknown/release/three_live_sim.wasm', target));
const expected = JSON.parse(readFileSync(new URL('simulation/testdata/replay_hashes.json', root), 'utf8'));

const {instance: {exports: sim}} = await WebAssembly.instantiate(wasm, {});
const write = (text) => {
  const bytes = new TextEncoder().encode(text);
  const at = sim.three_live_sim_alloc(bytes.length);
  new Uint8Array(sim.memory.buffer, at, bytes.length).set(bytes);
  return [at, bytes.length];
};

const entities = [{prefab: 'floor'}, {prefab: 'hero', at: [0, 0, 9]}];
for (let i = 0; i < 200; i++) {
  entities.push({
    prefab: ['box', 'ball', 'pill'][i % 3],
    at: [(i % 10) * 1.25 - 6, Math.floor(i / 50) * 1.5 + 0.5, (Math.floor(i / 10) % 5) * 1.25 - 3],
    rotation: [0, sim.three_live_sim_math(0, i * 0.05, 0), 0, sim.three_live_sim_math(1, i * 0.05, 0)],
  });
}
const prefabs = [
  {name: 'floor', body: 'static', collider: {shape: 'box', size: [40, 1, 40], offset: [0, -0.5, 0]}},
  {name: 'hero', body: 'character', collider: {shape: 'capsule', radius: 0.3, height: 1.4}},
  {name: 'box', body: 'dynamic', collider: {shape: 'box', size: [0.8, 0.8, 0.8]}},
  {name: 'ball', body: 'dynamic', collider: {shape: 'sphere', radius: 0.4}},
  {name: 'pill', body: 'dynamic', collider: {shape: 'capsule', radius: 0.3, height: 1}},
];

const handle = sim.three_live_sim_create(...write(JSON.stringify({seed: 11, prefabs, entities})), 0, 0);
assert(handle > 0n, 'scene rejected');
const length = sim.three_live_sim_buffer_len(handle);
const at = sim.three_live_sim_alloc(length * 8);
assert.equal(sim.three_live_sim_reset(handle, at, length), 0);
const request = write('{"get": "hash"}');
const out = sim.three_live_sim_alloc(64);
const hash = () => {
  const n = sim.three_live_sim_inspect(handle, ...request, out, 64);
  return JSON.parse(new TextDecoder().decode(new Uint8Array(sim.memory.buffer, out, n))).hash;
};

const found = {};
const times = [];
for (let tick = 0; tick < Math.max(...Object.keys(expected)); tick++) {
  const start = performance.now();
  const data = new Float64Array(sim.memory.buffer, at, length);
  const random = () => sim.three_live_sim_random(handle);
  for (let k = 0; k < 8; k++) {
    const slot = 2 + Math.floor(random() * 200);
    const c = length - 256 * 8 + k * 8;
    data[c] = 4;
    data[c + 1] = data[32 + slot * 12];
    data[c + 2] = random() * 6 - 3;
    data[c + 3] = random() * 5;
    data[c + 4] = random() * 6 - 3;
  }
  data[3] = 8;
  data[0] = sim.three_live_sim_math(1, tick * 0.05, 0);
  data[1] = sim.three_live_sim_math(0, tick * 0.05, 0);
  data[2] = tick % 50 === 0 ? 1 : 0;
  assert.equal(sim.three_live_sim_tick(handle, at, length), 0);
  times.push(performance.now() - start);
  if (expected[tick + 1] !== undefined) found[tick + 1] = hash();
}
times.sort((a, b) => a - b);
const share = (s) => times[Math.floor((times.length - 1) * s)].toFixed(3);
console.log(`200 moving bodies, ${times.length} ticks: p50 ${share(0.5)} ms, p99 ${share(0.99)} ms, max ${share(1)} ms`);
assert.deepEqual(found, expected);
console.log('WebAssembly reaches the same state as native.');
