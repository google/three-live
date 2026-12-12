/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Phase G2 tests verifying unconditional `KHR_lights_punctual`
 * emission for plain `PointLight`, `SpotLight`, and `DirectionalLight` (even
 * when `castShadow === false` and no `userData.xr.lighting` trait is attached),
 * clean USDZ export, selective `extras.shadow`, and `N2` fixture parity.
 */

import * as assert from 'assert';
import * as fs from 'node:fs';
import * as path from 'node:path';

import {parseGLB} from '../src/glb-utils';
import {interiorKitPlugin} from '../src/kit-interior';
import {registerPlugin} from '../src/plugin';
import {THREE} from '../src/three-author';
import {sceneToUSDZ} from '../src/three-convert';

// tslint:disable-next-line:no-any
registerPlugin(interiorKitPlugin as any);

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

test('plain unshadowed PointLight, SpotLight, and DirectionalLight export KHR_lights_punctual without extras.shadow', () => {
  const scene = new THREE.Scene();
  scene.add(
    new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshStandardMaterial({color: 0xd0d0d0}),
    ),
  );

  const pt = new THREE.PointLight(0xffd8a8, 2.5, 6);
  pt.name = 'PlainPoint';
  pt.position.set(1, 2, 1);
  scene.add(pt);

  const spot = new THREE.SpotLight(0x88ccff, 3.0, 10, Math.PI / 5, 0.25);
  spot.name = 'PlainSpot';
  spot.position.set(-2, 4, 2);
  scene.add(spot);

  const dir = new THREE.DirectionalLight(0xffffff, 1.8);
  dir.name = 'PlainDir';
  dir.position.set(3, 5, 4);
  scene.add(dir);

  const glbBytes = scene.toGLB();
  const parsed = parseGLB(glbBytes);
  assert.ok(parsed?.gltf, 'valid GLB parsed');
  assert.ok(
    parsed!.gltf.extensionsUsed?.includes('KHR_lights_punctual'),
    'extensionsUsed includes KHR_lights_punctual',
  );
  const khrLights = parsed!.gltf.extensions?.KHR_lights_punctual?.lights;
  assert.strictEqual(khrLights?.length, 3, `expected 3 punctual lights, got ${khrLights?.length}`);

  const byName = new Map<string, any>();
  for (const l of khrLights!) byName.set(l.name, l);

  const pDef = byName.get('PlainPoint');
  assert.strictEqual(pDef?.type, 'point');
  assert.strictEqual(pDef?.intensity, 2.5);
  assert.strictEqual(pDef?.range, 6);
  assert.strictEqual(pDef?.extras?.shadow, undefined, 'unshadowed point must not emit extras.shadow');

  const sDef = byName.get('PlainSpot');
  assert.strictEqual(sDef?.type, 'spot');
  assert.strictEqual(sDef?.intensity, 3.0);
  assert.strictEqual(sDef?.range, 10);
  assert.ok(sDef?.spot?.outerConeAngle > 0, 'spot has outerConeAngle');
  assert.strictEqual(sDef?.extras?.shadow, undefined, 'unshadowed spot must not emit extras.shadow');

  const dDef = byName.get('PlainDir');
  assert.strictEqual(dDef?.type, 'directional');
  assert.strictEqual(dDef?.intensity, 1.8);
  assert.strictEqual(dDef?.extras?.shadow, undefined, 'unshadowed directional must not emit extras.shadow');

  // USDZ export handles unshadowed punctual lights cleanly.
  const usdz = sceneToUSDZ(scene as any);
  assert.ok(usdz.byteLength > 200 && usdz[0] === 0x50 && usdz[1] === 0x4b, 'valid USDZ ZIP');
});

test('shadow extras are attached strictly to lights with castShadow = true', () => {
  const scene = new THREE.Scene();
  scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()));

  const key = new THREE.DirectionalLight(0xffffff, 2.0);
  key.name = 'ShadowKey';
  key.castShadow = true;
  key.position.set(2, 5, 3);
  scene.add(key);

  const fill = new THREE.PointLight(0xffeedd, 1.2, 5);
  fill.name = 'NoShadowFill';
  fill.position.set(-1, 2, 1);
  scene.add(fill);

  const parsed = parseGLB(scene.toGLB());
  const khrLights = parsed?.gltf?.extensions?.KHR_lights_punctual?.lights ?? [];
  assert.strictEqual(khrLights.length, 2);
  const keyDef = khrLights.find((l: any) => l.name === 'ShadowKey');
  const fillDef = khrLights.find((l: any) => l.name === 'NoShadowFill');
  assert.strictEqual(keyDef?.extras?.shadow?.cast, true);
  assert.strictEqual(fillDef?.extras?.shadow, undefined);
});

test('ambient and hemisphere lights alone do not emit KHR_lights_punctual', () => {
  const scene = new THREE.Scene();
  scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()));
  scene.add(new THREE.AmbientLight(0xffffff, 0.6));
  scene.add(new THREE.HemisphereLight(0xaaccff, 0x332211, 0.5));

  const parsed = parseGLB(scene.toGLB());
  assert.strictEqual(
    parsed?.gltf?.extensions?.KHR_lights_punctual,
    undefined,
    'non-punctual lights alone must leave studio lighting active',
  );
});

test('negative light intensity, NaN color/intensity, and default SpotLight cone angles conform to glTF spec', () => {
  const scene = new THREE.Scene();
  scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()));
  const pt = new THREE.PointLight(0xffffff, -5, 4);
  pt.name = 'NegativePoint';
  pt.color.setRGB(-2, NaN, 5);
  scene.add(pt);

  const defaultSpot = new THREE.SpotLight(0xffffff, NaN);
  defaultSpot.name = 'DefaultSpot';
  defaultSpot.position.set(0, 3, 0);
  scene.add(defaultSpot);

  const parsed = parseGLB(scene.toGLB());
  const lights = parsed?.gltf?.extensions?.KHR_lights_punctual?.lights ?? [];
  const pDef = lights.find((l: any) => l.name === 'NegativePoint');
  assert.strictEqual(pDef?.intensity, 0);
  assert.deepStrictEqual(pDef?.color, [0, 1, 1], 'color channels clamped to [0, 1] with NaN fallback');

  const sDef = lights.find((l: any) => l.name === 'DefaultSpot');
  assert.strictEqual(sDef?.intensity, 1, 'NaN intensity falls back to 1');
  assert.ok(
    sDef?.spot?.innerConeAngle < sDef?.spot?.outerConeAngle,
    `glTF requires innerConeAngle < outerConeAngle, got ${JSON.stringify(sDef?.spot)}`,
  );
});

test('parented directional/spot lights convert rotation into parent-local space without double-rotating', () => {
  const scene = new THREE.Scene();
  scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()));

  const rig = new THREE.Group();
  rig.name = 'LampRig';
  rig.position.set(2, 0, 0);
  rig.rotation.y = Math.PI / 2;
  const spot = new THREE.SpotLight(0xffffff, 2, 10, Math.PI / 4, 0.2);
  spot.name = 'ParentedSpot';
  spot.position.set(0, 3, 0);
  spot.target.position.set(2, 0, 0);
  rig.add(spot);
  scene.add(rig);
  scene.add(spot.target);

  const parsed = parseGLB(scene.toGLB());
  const gltf = parsed!.gltf;
  const rigNode = gltf.nodes.find((n: any) => n.name === 'LampRig');
  const spotNode = gltf.nodes.find((n: any) => n.name === 'ParentedSpot');
  assert.ok(rigNode && spotNode, 'both LampRig and ParentedSpot nodes exported');
  // Multiply parent rotation * child rotation and apply to glTF forward (0, 0, -1):
  // must point straight down (0, -1, 0) in world space!
  const qMul = (a: number[], b: number[]) => [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
  const worldQ = qMul(rigNode.rotation ?? [0, 0, 0, 1], spotNode.rotation ?? [0, 0, 0, 1]);
  const [qx, qy, qz, qw] = worldQ;
  // Rotate (0, 0, -1) by worldQ:
  const fx = -2 * (qx * qz + qw * qy);
  const fy = -2 * (qy * qz - qw * qx);
  const fz = -(1 - 2 * (qx * qx + qy * qy));
  assert.ok(
    Math.abs(fx) < 1e-3 && Math.abs(fy + 1) < 1e-3 && Math.abs(fz) < 1e-3,
    `expected world forward (0, -1, 0), got (${fx.toFixed(4)}, ${fy.toFixed(4)}, ${fz.toFixed(4)})`,
  );
});

test('N2 bathroom fixture exports N2_CoveLight via KHR_lights_punctual without castShadow workaround', () => {
  let repoRoot = __dirname;
  while (!fs.existsSync(path.join(repoRoot, 'evals/fixtures/n2_bathroom_dressing.js'))) {
    const parent = path.dirname(repoRoot);
    if (parent === repoRoot) {
      repoRoot = process.cwd();
      break;
    }
    repoRoot = parent;
  }
  const src = fs.readFileSync(
    path.join(repoRoot, 'evals/fixtures/n2_bathroom_dressing.js'),
    'utf8',
  );
  const scene = new THREE.Scene();
  new Function('THREE', 'scene', src)(THREE, scene);
  const parsed = parseGLB(scene.toGLB());
  const cove = parsed?.gltf?.extensions?.KHR_lights_punctual?.lights?.find(
    (l: any) => l.name === 'N2_CoveLight',
  );
  assert.ok(cove, 'N2_CoveLight must be exported in KHR_lights_punctual');
  assert.strictEqual(cove.type, 'point');
  assert.strictEqual(cove.extras?.shadow, undefined, 'N2_CoveLight no longer needs castShadow');
});

console.log(`punctual_lights_g2_test: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
