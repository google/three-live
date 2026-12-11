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

import {AOBaker} from '../src/ao-baker';
import {THREE} from '../src/three-author';
import {
  buildXRSceneCoreExtension,
  flattenXRTraitsForUsd,
  inferMobility,
  normalizeXRTraits,
  parseMobilityMode,
} from '../src/xr-trait-schema';

let passed = 0;
let failed = 0;

function assert(cond: boolean, msg: string): void {
  if (cond) passed++;
  else {
    failed++;
    console.error(`FAIL: ${msg}`);
  }
}

console.log('=== Testing PR 2: Static/Dynamic Mobility & Spatial Acceleration ===');

// 1. parseMobilityMode
assert(parseMobilityMode('static') === 'static', 'parseMobilityMode("static")');
assert(parseMobilityMode(' DYNAMIC ') === 'dynamic', 'parseMobilityMode(" DYNAMIC ")');
assert(parseMobilityMode('invalid') === undefined, 'parseMobilityMode("invalid") -> undefined');

// 2. inferMobility auto-inference & explicit override
assert(inferMobility(null) === 'static', 'untagged node defaults to static');
assert(
  inferMobility(normalizeXRTraits({grab: '1-hand'})) === 'dynamic',
  'grabbable node infers dynamic',
);
assert(
  inferMobility(normalizeXRTraits({physics: 'dynamic'})) === 'dynamic',
  'dynamic physics node infers dynamic',
);
assert(
  inferMobility(normalizeXRTraits({physics: 'static'})) === 'static',
  'static physics node stays static',
);
assert(
  inferMobility(normalizeXRTraits({orbit: {radius: 1}})) === 'dynamic',
  'orbiting node infers dynamic',
);
assert(
  inferMobility(null, {hasAnimation: true}) === 'dynamic',
  'animated node infers dynamic',
);
assert(
  inferMobility(null, {hasSkin: true}) === 'dynamic',
  'skinned node infers dynamic',
);
assert(
  inferMobility(normalizeXRTraits({grab: '1-hand', mobility: 'static'})) === 'static',
  'explicit mobility="static" overrides inference',
);
assert(
  inferMobility(normalizeXRTraits({mobility: 'dynamic'})) === 'dynamic',
  'explicit mobility="dynamic" overrides default',
);

// 3. Canonical serialization (SceneCore + USDZ customData)
const norm = normalizeXRTraits({mobility: 'dynamic'})!;
assert(norm.mobility === 'dynamic', 'normalizeXRTraits preserves mobility');
const sc = buildXRSceneCoreExtension(norm);
assert(sc['mobility'] === 'dynamic', 'buildXRSceneCoreExtension includes mobility');
const usd = flattenXRTraitsForUsd(norm);
assert(usd['mobility'] === 'dynamic', 'flattenXRTraitsForUsd includes mobility');

// 4. AOBaker skips dynamic nodes by default (and includes them when includeDynamic: true)
const scene = new THREE.Scene();
const floor = new THREE.Mesh(
  new THREE.BoxGeometry(4, 0.2, 4),
  new THREE.MeshStandardMaterial({color: 0xcccccc}),
);
floor.name = 'StaticFloor';
scene.add(floor);

const door = new THREE.Mesh(
  new THREE.BoxGeometry(0.9, 2.1, 0.08),
  new THREE.MeshStandardMaterial({color: 0x8b5a2b}),
);
door.name = 'DynamicDoor';
door.position.set(0, 1.15, 0);
door.userData.xr = {mobility: 'dynamic'};
scene.add(door);

const crate = new THREE.Mesh(
  new THREE.BoxGeometry(0.5, 0.5, 0.5),
  new THREE.MeshStandardMaterial({color: 0xaa8866}),
);
crate.name = 'GrabbableCrate';
crate.position.set(1, 0.35, 0);
crate.userData.xr = {grab: '1-hand'};
scene.add(crate);

const resDefault = AOBaker.bake(scene, {samples: 8, maxEdgeLength: 0});
assert(
  resDefault.meshCount === 1,
  `AOBaker default skips dynamic & grabbable meshes (expected 1 baked, got ${resDefault.meshCount})`,
);
assert(
  floor.geometry.getAttribute('color') !== undefined,
  'StaticFloor receives baked AO COLOR_0',
);
assert(
  door.geometry.getAttribute('color') === undefined,
  'DynamicDoor is skipped by default AO bake',
);
assert(
  crate.geometry.getAttribute('color') === undefined,
  'GrabbableCrate (inferred dynamic) is skipped by default AO bake',
);

const resAll = AOBaker.bake(scene, {
  samples: 8,
  maxEdgeLength: 0,
  includeDynamic: true,
});
assert(
  resAll.meshCount === 3,
  `AOBaker includeDynamic: true bakes all 3 meshes (got ${resAll.meshCount})`,
);

console.log(`Mobility & Spatial Accel tests: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
