/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Phase N9 cross-platform tests for 1-bounce diffuse + emissive
 * irradiance baking (`AOBaker.bake(scene, { bounce: true })`) and
 * `LIGHTING_BAKE_PRESETS`.
 */

import * as assert from 'assert';
import * as THREE from 'three';
import {installAOBakerExtension} from '../src/ao-baker';
import {LIGHTING_BAKE_PRESETS} from '../src/lighting';

const AOBaker = installAOBakerExtension(THREE).AOBaker;

let passed = 0;
let failed = 0;

function test(name: string, fn: () => void): void {
  try {
    fn();
    passed++;
  } catch (err) {
    failed++;
    console.error(`FAIL: ${name}\n`, err);
  }
}

test('cove-only night room lights ceiling/floor from emissive strip while unlit room stays dark', () => {
  const buildRoom = (emissiveIntensity: number) => {
    const scene = new THREE.Scene();
    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(2, 2, 2, 2),
      new THREE.MeshStandardMaterial({color: 0xd0d0d0}),
    );
    floor.rotation.x = -Math.PI / 2;
    scene.add(floor);

    const cove = new THREE.Mesh(
      new THREE.PlaneGeometry(2, 2, 1, 1),
      new THREE.MeshStandardMaterial({
        color: 0x333333,
        emissive: new THREE.Color(1.0, 0.7, 0.3),
        emissiveIntensity,
      }),
    );
    cove.rotation.x = Math.PI / 2;
    cove.position.y = 0.5;
    scene.add(cove);
    return {scene, floor};
  };

  const lit = buildRoom(2.0);
  const resLit = AOBaker.bake(lit.scene, {
    ...LIGHTING_BAKE_PRESETS['night-cove'],
    samples: 32,
    radius: 2.0,
    maxEdgeLength: 0,
  });
  assert.strictEqual(resLit.bounceEnabled, true);
  assert.ok(typeof resLit.bakeMs === 'number' && resLit.bakeMs >= 0);
  assert.ok(resLit.averageIrradiance);
  assert.ok(
    resLit.averageIrradiance![0] > 0.25,
    `Expected warm emissive irradiance > 0.25, got ${resLit.averageIrradiance![0]}`,
  );
  assert.ok(
    resLit.averageIrradiance![0] > resLit.averageIrradiance![2],
    'Warm cove irradiance should have R > B',
  );

  const dark = buildRoom(0.0);
  const resDark = AOBaker.bake(dark.scene, {
    ...LIGHTING_BAKE_PRESETS['night-cove'],
    samples: 32,
    radius: 2.0,
    maxEdgeLength: 0,
  });
  assert.ok(resDark.averageIrradiance);
  assert.ok(
    resDark.averageIrradiance![0] < 1e-4,
    `Unlit night room should have ~0 irradiance, got ${resDark.averageIrradiance![0]}`,
  );
});

test('daylight room bounces warm diffuse fill from sunlit red floor onto wall', () => {
  const scene = new THREE.Scene();
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(2, 2, 2, 2),
    new THREE.MeshStandardMaterial({color: new THREE.Color(0.95, 0.1, 0.1)}),
  );
  floor.rotation.x = -Math.PI / 2;
  scene.add(floor);

  const ceiling = new THREE.Mesh(
    new THREE.PlaneGeometry(2, 2, 2, 2),
    new THREE.MeshStandardMaterial({color: new THREE.Color(0.85, 0.85, 0.85)}),
  );
  ceiling.rotation.x = Math.PI / 2;
  ceiling.position.y = 0.5;
  scene.add(ceiling);

  const res = AOBaker.bake(scene, {
    bounce: true,
    samples: 32,
    radius: 2.0,
    maxEdgeLength: 0,
    sunDirection: [0, 1, 0],
    sunColor: [1, 1, 1],
    skyColor: [0, 0, 0],
    bounceIntensity: 1.0,
  });
  assert.ok(res.averageIrradiance);
  const col = ceiling.geometry.getAttribute('color');
  assert.ok(col && col.count > 0);
  // Red sunlit floor bounces redder indirect fill onto the ceiling (R > G)
  const arr = col.array as Float32Array;
  let rSum = 0;
  let gSum = 0;
  for (let i = 0; i < col.count; i++) {
    rSum += arr[i * 3];
    gSum += arr[i * 3 + 1];
  }
  assert.ok(rSum > gSum * 1.3, `Expected red bounce tint (rSum=${rSum}, gSum=${gSum})`);
});

test('bake with bounce preserves author vertex-color hue', () => {
  const scene = new THREE.Scene();
  const geo = new THREE.PlaneGeometry(1, 1, 1, 1);
  const count = geo.getAttribute('position').count;
  const cols = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    cols[i * 3] = 0.1;
    cols[i * 3 + 1] = 0.2;
    cols[i * 3 + 2] = 0.95;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  const mesh = new THREE.Mesh(
    geo,
    new THREE.MeshStandardMaterial({color: 0xffffff, vertexColors: true}),
  );
  scene.add(mesh);

  AOBaker.bake(scene, {
    ...LIGHTING_BAKE_PRESETS.studio,
    samples: 16,
    radius: 1.0,
    maxEdgeLength: 0,
  });
  const baked = geo.getAttribute('color').array as Float32Array;
  // Blue channel must remain strongly dominant over red
  assert.ok(baked[2] > baked[0] * 4.0);
});

console.log(`irradiance_bake_n9_test: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
