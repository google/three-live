/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Phase G3 tests verifying cross-platform `animate(t)` baking by
 * default in `ThreeEngine.compileToGLB` (matching Web `scene.toGLB()`), explicit
 * `{ bakeAnimations: false }` opt-out, and the `MAX_BAKE_STEPS = 300` cap with
 * `TL114` diagnostic.
 */

import * as assert from 'assert';

import * as ThreeEngine from '../src/compiler-bundle';
import {parseGLB} from '../src/glb-utils';
import {THREE} from '../src/three-author';
import {
  getLastConversionDiagnostics,
  MAX_BAKE_STEPS,
  sceneToGLB,
} from '../src/three-convert';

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

const SPIN_SCRIPT = `
  const box = new THREE.Mesh(
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshStandardMaterial({ color: 0x3b82f6 })
  );
  box.name = 'Spinner';
  scene.add(box);
  scene.userData.animationDuration = 2.0;
  scene.userData.animationFps = 15;
  scene.userData.animate = (t) => {
    box.rotation.y = t * Math.PI;
  };
`;

test('ThreeEngine.compileToGLB bakes animate(t) by default identically to Web scene.toGLB()', () => {
  // Web path
  const webScene = new THREE.Scene();
  new Function('THREE', 'scene', SPIN_SCRIPT)(THREE, webScene);
  const webParsed = parseGLB(sceneToGLB(webScene as any));
  assert.ok(webParsed?.gltf, 'web GLB parsed');

  // Native compiler-bundle path (default bakeAnimations: true)
  const nativeParsed = parseGLB(ThreeEngine.compileToGLB(SPIN_SCRIPT));
  assert.ok(nativeParsed?.gltf, 'native compileToGLB parsed');

  const webAnims = webParsed!.gltf.animations ?? [];
  const nativeAnims = nativeParsed!.gltf.animations ?? [];
  assert.strictEqual(nativeAnims.length, 1, 'expected 1 baked clip');
  assert.strictEqual(nativeAnims.length, webAnims.length, 'clip count matches Web');
  assert.strictEqual(
    nativeAnims[0].channels.length,
    webAnims[0].channels.length,
    'channel count matches Web',
  );

  const webTimeAcc = webParsed!.gltf.accessors[webAnims[0].samplers[0].input];
  const natTimeAcc = nativeParsed!.gltf.accessors[nativeAnims[0].samplers[0].input];
  assert.ok(
    natTimeAcc.count >= 2 && natTimeAcc.count <= 31,
    `decimated 2.0s @ 15fps keyframes in [2, 31], got ${natTimeAcc.count}`,
  );
  assert.strictEqual(natTimeAcc.count, webTimeAcc.count, 'keyframe count matches Web');
  assert.ok(Math.abs(natTimeAcc.max[0] - 2.0) < 1e-4, `expected duration 2.0, got ${natTimeAcc.max[0]}`);
});

test('ThreeEngine.compileToGLB({ bakeAnimations: false }) omits animations and emits no spurious TL114', () => {
  const staticParsed = parseGLB(
    ThreeEngine.compileToGLB(SPIN_SCRIPT, {bakeAnimations: false}),
  );
  assert.ok(staticParsed?.gltf, 'static GLB parsed');
  assert.strictEqual(
    staticParsed!.gltf.animations,
    undefined,
    'bakeAnimations: false must omit animations[]',
  );

  // Even with oversized userData duration*fps, bakeAnimations: false must not emit TL114.
  const longScene = new THREE.Scene();
  const box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
  longScene.add(box);
  longScene.userData.animationDuration = 20.0;
  longScene.userData.animationFps = 30;
  longScene.userData.animate = (t: number) => {
    box.position.x = Math.sin(t);
  };
  sceneToGLB(longScene as any, {bakeAnimations: false});
  assert.strictEqual(
    getLastConversionDiagnostics().some((d) => d.code === 'TL114' && d.symbol === 'animate.bakeSteps'),
    false,
    'bakeAnimations: false must not emit spurious TL114',
  );
});

test('MAX_BAKE_STEPS = 300 clamps excessive duration * fps and emits TL114 warning', () => {
  assert.strictEqual(MAX_BAKE_STEPS, 300);
  const scene = new THREE.Scene();
  const box = new THREE.Mesh(
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshStandardMaterial(),
  );
  box.name = 'LongSpin';
  scene.add(box);
  scene.userData.animationDuration = 20.0;
  scene.userData.animationFps = 30;
  scene.userData.animate = (t: number) => {
    box.position.x = Math.sin(t);
  };

  const parsed = parseGLB(sceneToGLB(scene as any));
  const anim = parsed?.gltf?.animations?.[0];
  assert.ok(anim, 'clamped animation clip emitted');
  const timeAcc = parsed!.gltf.accessors[anim.samplers[0].input];
  assert.ok(
    timeAcc.count >= 2 && timeAcc.count <= 300,
    `expected clamped <= 300 steps, got ${timeAcc.count}`,
  );
  assert.ok(Math.abs(timeAcc.max[0] - 20.0) < 1e-4, 'duration preserved at 20.0s');

  const diags = getLastConversionDiagnostics();
  assert.ok(
    diags.some((d) => d.code === 'TL114' && d.symbol === 'animate.bakeSteps'),
    `expected TL114 clamp diagnostic, got: ${JSON.stringify(diags)}`,
  );
});

console.log(`bake_animations_g3_test: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
