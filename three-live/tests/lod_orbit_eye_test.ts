/**
 * Copyright 2026 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

// Regression test: the LOD plugin rebuilds the eye from `getCameraOrbit()`,
// whose `phi` is the polar angle from +Y (model-viewer orbit semantics).

import * as assert from 'assert';

import {LodController, lodPlugin} from '../src/plugins/lod';

let lastEye: number[] = [];
// tslint:disable-next-line:no-any
(LodController.prototype as any).update = function (eye: number[]) {
  lastEye = eye;
};

let orbit = {theta: 0, phi: 0, radius: 4};
const viewer = {
  meshes: [],
  getCameraOrbit: () => orbit,
  getCameraTarget: () => ({x: 1, y: 2, z: 3}),
};
// tslint:disable-next-line:no-any
const plugin = lodPlugin as any;
plugin.onLoadModel(viewer, {nodes: []});

const near = (a: number[], b: number[]) =>
  a.length === 3 && a.every((v, i) => Math.abs(v - b[i]) < 1e-9);

// phi = 0: straight above the target.
plugin.onUpdate(viewer);
assert.ok(near(lastEye, [1, 6, 3]), `top-down eye, got ${lastEye}`);

// phi = 90 deg, theta = 0: level, in front of the target (+Z).
orbit = {theta: 0, phi: Math.PI / 2, radius: 4};
plugin.onUpdate(viewer);
assert.ok(near(lastEye, [1, 2, 7]), `level eye, got ${lastEye}`);

// phi = 90 deg, theta = 90 deg: level, to the +X side.
orbit = {theta: Math.PI / 2, phi: Math.PI / 2, radius: 4};
plugin.onUpdate(viewer);
assert.ok(near(lastEye, [5, 2, 3]), `side eye, got ${lastEye}`);

console.log('lod_orbit_eye_test: 3 passed, 0 failed');
