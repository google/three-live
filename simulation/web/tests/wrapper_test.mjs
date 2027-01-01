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

// Checks the built web package (`simulation/build.sh web`) the way a page or worker uses it.

import assert from 'node:assert';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const dist = new URL('../../dist/', import.meta.url);
vm.runInThisContext(readFileSync(new URL('three-live-simulation.min.js', dist), 'utf8'));
const simulation = await ThreeLiveSimulation.Simulation.load(readFileSync(new URL('three_live_sim.wasm', dist)));

assert.match(simulation.create('{}').error, /prefabs/);

const scene = {
  seed: 1,
  prefabs: [
    {name: 'ground', body: 'static', collider: {shape: 'box', size: [20, 1, 20], offset: [0, -0.5, 0]}},
    {name: 'walker', body: 'character', collider: {shape: 'capsule', radius: 0.3, height: 1.4}},
    {name: 'drone'},
  ],
  entities: [{prefab: 'ground'}, {prefab: 'walker', name: 'pat'}, {prefab: 'drone', at: [0, 3, 0]}],
};
const {handle} = simulation.create(JSON.stringify(scene));
assert(handle > 0);
assert.equal(simulation.advance(handle, 1 / 60, 4), 1);

// Gives the drone (the third entity) a velocity of one meter per tick.
const drone = simulation.tick(handle, new Float64Array([0, 0, 0, 0]))[32 + 2 * 12];
const data = simulation.tick(handle, new Float64Array([1, 0, 0, 1, 4, drone, 60, 0, 0, 0, 0, 0]));
assert.equal(data[16], 2);
assert(Math.abs(data[32 + 2 * 12 + 2] - 1) < 1e-6);
assert.equal(data.length, 32 + 3 * 12 + data[18] * 8);

const poses = simulation.pose(handle);
assert.equal(poses.length, 36);
const frame = simulation.frame(handle, new Float64Array([1, 2]), 'é');
assert.deepEqual([...new Uint32Array(frame.buffer, 0, 3)], [1, 2, 36]);
assert.equal(frame.length, 12 + 2 * 4 + 36 * 4 + 2);

simulation.control(handle, 1);
const saved = simulation.inspect(handle, {get: 'hash'});
simulation.tick(handle, new Float64Array([1, 0, 1, 0]));
assert.notDeepEqual(simulation.inspect(handle, {get: 'hash'}), saved);
simulation.control(handle, 2);
assert.deepEqual(simulation.inspect(handle, {get: 'hash'}), saved);
assert.equal(simulation.inspect(handle, {get: 'entities'}).entities[1].name, 'pat');
assert.equal(simulation.random(handle, 3).length, 3);
assert.equal(simulation.math(0, 0, 0), 0);
simulation.control(handle, 3);
assert.throws(() => simulation.pose(handle), /disposed/);
console.log('The web package works.');
