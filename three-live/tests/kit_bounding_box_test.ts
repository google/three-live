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

// Regression test: kit geometries installed against real Three.js must populate
// `boundingBox` as a `THREE.Box3` instance (not a plain `{min, max}` object) so
// downstream `geom.computeBoundingBox()` calls do not throw.

import assert from 'node:assert';
import * as THREE from 'three';
import {installArchitectureKit} from '../src/kits/architecture';
import {installIndustrialKit} from '../src/kits/industrial';
import {installMechanicalKit} from '../src/kits/mechanical';
import {installScienceKit} from '../src/kits/science';

const {Architecture} = installArchitectureKit(THREE);
const {Industrial} = installIndustrialKit(THREE);
const {Mechanical} = installMechanicalKit(THREE);
const {Science} = installScienceKit(THREE);

const cases: Array<[string, () => THREE.BufferGeometry]> = [
  ['Mechanical.SpurGearGeometry', () => new Mechanical.SpurGearGeometry({module: 0.015, teeth: 16, thickness: 0.04})],
  ['Architecture.ColumnGeometry', () => new Architecture.ColumnGeometry({height: 2, radius: 0.2})],
  ['Industrial.StorageTankGeometry', () => new Industrial.StorageTankGeometry({radius: 0.5, height: 1})],
  ['Science.Axes3DGeometry', () => new Science.Axes3DGeometry({length: 1})],
];

for (const [name, create] of cases) {
  const g = create();
  assert.ok(g.boundingBox instanceof THREE.Box3, `${name}: boundingBox is THREE.Box3`);
  g.computeBoundingBox();
  const size = new THREE.Vector3();
  g.boundingBox!.getSize(size);
  assert.ok(size.x > 0 && size.y > 0 && size.z > 0, `${name}: non-empty boundingBox after computeBoundingBox()`);
  console.log(`   ✅ [PASS] ${name}`);
}

// Verify SpurGearGeometry axis is local Y (matching README.md rotation.y).
const gear = new Mechanical.SpurGearGeometry({module: 0.015, teeth: 16, thickness: 0.04});
const gSize = new THREE.Vector3();
gear.boundingBox!.getSize(gSize);
assert.ok(Math.abs(gSize.y - 0.04) < 1e-4, `expected gear thickness along Y (0.04), got ${gSize.y}`);
assert.ok(gSize.x > 0.2 && gSize.z > 0.2, `expected gear diameter in XZ, got ${gSize.x} x ${gSize.z}`);
console.log('   ✅ [PASS] SpurGearGeometry axis is local Y');

console.log('✅ All kit boundingBox tests passed!');
