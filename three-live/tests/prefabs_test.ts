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

/**
 * @fileoverview Tests for `three-live/prefabs` that need no GPU: pose slots to
 * instance matrices, and GLB preparation. `scripts/test-prefabs-e2e.mjs` checks
 * the rendered pixels in Chrome.
 */

import assert from 'node:assert/strict';
import * as THREE from 'three';

import {PREFAB_POSE_STRIDE, PrefabBatches} from '../src/prefab-batches';
import {bakeGeometry, checkSelfContained} from '../src/prefab-glb';

/** One slot. `id` is the prefab index + 1, or 0 for an empty slot. */
function slot(id: number, x = 0, rest: Partial<Record<'gen' | 's', number>> = {}): number[] {
  return [id, rest.gen ?? 1, x, 0, 0, 0, 0, 0, 1, rest.s ?? 1, 1, 1];
}

const poses = (...slots: number[][]) => Float32Array.from(slots.flat());

/** The x positions drawn for one prefab. */
const xs = (b: PrefabBatches, prefab: number) =>
  Array.from({length: b.counts[prefab]!}, (_, i) => b.matrices[prefab]![i * 16 + 12]);

function glb(json: unknown): Uint8Array {
  const text = new TextEncoder().encode(JSON.stringify(json).padEnd(400));
  const out = new Uint8Array(20 + text.length);
  new DataView(out.buffer).setUint32(0, 0x46546c67, true);
  new DataView(out.buffer).setUint32(12, text.length, true);
  out.set(text, 20);
  return out;
}

const tests: Record<string, () => void> = {
  'live slots are packed per prefab and empty slots are skipped'() {
    const b = new PrefabBatches(2);
    b.update(poses(slot(2, 5), slot(0, 9), slot(1, 6), slot(2, 7)));
    assert.deepEqual(xs(b, 0), [6]);
    assert.deepEqual(xs(b, 1), [5, 7]);
  },

  'removed, reused and truncated slots disappear'() {
    const b = new PrefabBatches(2);
    b.update(poses(slot(1, 1), slot(1, 2), slot(1, 3)));
    b.update(poses(slot(0), slot(2, 2, {gen: 2}), slot(1, 3)));
    assert.deepEqual([xs(b, 0), xs(b, 1)], [[3], [2]]);
    b.update(poses(slot(1, 4)));
    assert.deepEqual([xs(b, 0), xs(b, 1)], [[4], []]);
  },

  'unknown prefabs, bad numbers and partial slots are not drawn'() {
    const b = new PrefabBatches(1);
    const partial = slot(1, 8).slice(0, PREFAB_POSE_STRIDE - 1);
    b.update(
      poses(slot(2), slot(-1), slot(0.5), slot(NaN), slot(Infinity), slot(1, NaN),
        slot(1, 0, {s: Infinity}), slot(1, 7), partial),
    );
    assert.deepEqual(xs(b, 0), [7]);
  },

  'arrays grow when needed and are reused otherwise'() {
    const b = new PrefabBatches(1);
    const many = (n: number) => poses(...Array.from({length: n}, (_, i) => slot(1, i)));
    b.update(many(100));
    assert.deepEqual(xs(b, 0), Array.from({length: 100}, (_, i) => i));
    const array = b.matrices[0];
    b.update(many(100));
    b.update(many(3));
    assert.equal(b.matrices[0], array);
    assert.equal(b.counts[0], 3);
  },

  'matrices match three.js compose()'() {
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.4, -1.1, 2.3));
    const b = new PrefabBatches(1);
    b.update(Float32Array.of(1, 1, 3, -4, 5, q.x, q.y, q.z, q.w, 2.5, 0.5, 4));
    const expected = new THREE.Matrix4().compose(
      new THREE.Vector3(3, -4, 5), q, new THREE.Vector3(2.5, 0.5, 4));
    expected.elements.forEach((v, i) => {
      assert.ok(Math.abs(b.matrices[0]![i]! - v) < 1e-5, `element ${i}`);
    });
  },

  'GLB files that fetch or that use unsupported instancing are rejected'() {
    checkSelfContained(glb({buffers: [{}], images: [{uri: 'data:image/png;base64,AA=='}]}));
    assert.throws(() => checkSelfContained(new Uint8Array(40)), /not a GLB/);
    assert.throws(
      () => checkSelfContained(glb({images: [{uri: 'https://example.com/a.png'}]})),
      /embed it/,
    );
    assert.throws(
      () => checkSelfContained(glb({extensionsUsed: ['EXT_mesh_gpu_instancing']})),
      /EXT_mesh_gpu_instancing/,
    );
  },

  'baking moves quantized vertices into model space at full precision'() {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute(
      'position', new THREE.BufferAttribute(Int16Array.of(0, 0, 0, 32767, 0, 0, 0, 32767, 0), 3, true));
    const mesh = new THREE.Mesh(geometry);
    mesh.position.set(10, 0, 0);
    mesh.scale.setScalar(4);
    mesh.updateMatrixWorld();
    const baked = bakeGeometry(mesh);
    assert.deepEqual(Array.from(baked.getAttribute('position').array), [10, 0, 0, 14, 0, 0, 10, 4, 0]);
    // The loaded geometry may be shared by other nodes, so it must not change.
    assert.equal(geometry.getAttribute('position').array[3], 32767);
  },

  'baking keeps mirrored nodes facing outward'() {
    for (const indexed of [true, false]) {
      const box = new THREE.BoxGeometry();
      const mesh = new THREE.Mesh(indexed ? box : box.toNonIndexed());
      mesh.scale.x = -1;
      mesh.updateMatrixWorld();
      const baked = bakeGeometry(mesh).toNonIndexed();
      const p = baked.getAttribute('position');
      for (let i = 0; i < p.count; i += 3) {
        const [a, b, c] = [0, 1, 2].map((k) => new THREE.Vector3().fromBufferAttribute(p, i + k));
        const normal = b!.clone().sub(a!).cross(c!.clone().sub(a!));
        assert.ok(normal.dot(a!.clone().add(b!).add(c!)) > 0, `triangle ${i / 3} faces inward`);
      }
    }
  },

  'baking keeps the skinned pose stored in the file'() {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([1, 0, 0], 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute([1, 0, 0], 3));
    geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute([0, 0, 0, 0], 4));
    geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute([1, 0, 0, 0], 4));
    const bone = new THREE.Bone();
    const mesh = new THREE.SkinnedMesh(geometry);
    mesh.add(bone);
    mesh.updateMatrixWorld(true);
    mesh.bind(new THREE.Skeleton([bone]));
    bone.position.y = 2;
    bone.rotation.z = Math.PI / 2;
    mesh.updateMatrixWorld(true);
    const baked = bakeGeometry(mesh);
    const near = (name: string, expected: number[]) =>
      expected.forEach((v, i) =>
        assert.ok(Math.abs(baked.getAttribute(name).array[i]! - v) < 1e-5, `${name}[${i}]`));
    near('position', [0, 3, 0]);
    near('normal', [0, 1, 0]);
  },
};

console.log('=== Starting Prefab Tests ===');
for (const [name, run] of Object.entries(tests)) {
  run();
  console.log(`   [PASS] ${name}`);
}
