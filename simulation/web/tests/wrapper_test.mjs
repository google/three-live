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
import {existsSync, readFileSync} from 'node:fs';
import vm from 'node:vm';

const dist = new URL('../../dist/', import.meta.url);
vm.runInThisContext(readFileSync(new URL('three-live-simulation.min.js', dist), 'utf8'));
const simulation = await ThreeLiveSimulation.Simulation.load(readFileSync(new URL('three_live_sim.wasm', dist)));

const module = await import(new URL('three-live-simulation.mjs', dist));
assert.equal(typeof module.Simulation.load, 'function');
assert.equal(module.SimulationAction.Save, 1);

// Everything the npm package promises is there, and all packages have Three-Live's version.
const root = new URL('../', dist);
const npm = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'));
for (const entry of Object.values(npm.exports).flatMap((e) => (typeof e === 'string' ? e : Object.values(e)))) {
  assert(existsSync(new URL(entry, root)), entry);
}
const {version} = JSON.parse(readFileSync(new URL('../package.json', root), 'utf8'));
assert.equal(npm.version, version);
assert(readFileSync(new URL('android/build.gradle.kts', root), 'utf8').includes(`version = "${version}"`));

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

// Exercise the >4096-byte inspect retry path and verify every free matches its exact allocation size.
const wasmBytes = readFileSync(new URL('three_live_sim.wasm', dist));
const {instance: {exports: rawCore}} = await WebAssembly.instantiate(wasmBytes, {});
const liveAllocs = new Map();
let maxAlloc = 0;
const trackedCore = new Proxy(
  {},
  {
    get(_target, prop) {
      if (prop === 'three_live_sim_alloc') {
        return (bytes) => {
          const ptr = rawCore.three_live_sim_alloc(bytes);
          liveAllocs.set(ptr, bytes);
          if (bytes > maxAlloc) maxAlloc = bytes;
          return ptr;
        };
      }
      if (prop === 'three_live_sim_free') {
        return (ptr, bytes) => {
          assert.equal(liveAllocs.get(ptr), bytes, `free size mismatch for ptr ${ptr}: expected ${liveAllocs.get(ptr)}, got ${bytes}`);
          liveAllocs.delete(ptr);
          return rawCore.three_live_sim_free(ptr, bytes);
        };
      }
      return rawCore[prop];
    },
  },
);
const tracked = new ThreeLiveSimulation.Simulation(trackedCore);
const manyEntities = [{prefab: 'ground'}];
for (let i = 0; i < 80; i++) {
  manyEntities.push({prefab: 'drone', name: `drone_${i}_long_identifier`, at: [i, 2, 0]});
}
const {handle: largeHandle} = tracked.create(JSON.stringify({seed: 2, prefabs: scene.prefabs, entities: manyEntities}));
assert(largeHandle > 0);
const inspected = tracked.inspect(largeHandle, {get: 'entities'});
assert.equal(inspected.entities.length, 81);
assert(JSON.stringify(inspected).length > 4096, 'expected inspect JSON to exceed initial 4096-byte buffer');
assert(maxAlloc > 4096, 'expected inspect retry allocation > 4096 bytes');
assert.equal(inspected.entities[80].name, 'drone_79_long_identifier');
tracked.control(largeHandle, 3);
assert.equal(liveAllocs.size, 0, 'expected all tracked WASM buffers to be freed');
console.log('The web package works.');
