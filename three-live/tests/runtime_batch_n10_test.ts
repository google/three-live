/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Phase N10 cross-platform runtime batch tests:
 * 1. Orthographic camera projection (`camera-projection="orthographic"`)
 * 2. Lifecycle auto-pause (`setLifecyclePaused`, `IntersectionObserver`, `visibilitychange`)
 * 3. Animation timeline controls (`currentTime`, `duration`, `timeScale`)
 * 4. Instance picking (`HitDetail.instanceId` + optional `instanceTag`)
 */

import * as assert from 'assert';
import * as THREE from 'three';
import {ThreeLiveElement} from '../src/three-live-element';
import {ThreeJsView} from '../src/three-js-view';
import type {HitDetail} from '../src/glb-utils';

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

/**
 * Creates a lightweight ThreeJsView instance wired with a mock renderer so
 * projection, lifecycle pause, animation timeline, and raycast instance picking
 * can be exercised deterministically in Node without a real WebGL context.
 */
function createHeadlessView(): {
  view: ThreeJsView;
  renderCount: () => number;
} {
  let renders = 0;
  const view = Object.create(ThreeJsView.prototype) as ThreeJsView &
    Record<string, any>;
  view.destroyed = false;
  view.cameraProjection = 'perspective';
  view.orthoCamera = null;
  view.paused = false;
  view.running = false;
  view.autoRotateWakeTimer = null;
  view.animationTimeScale = 1;
  view.animationCurrentTimeSec = 0;
  view.rafId = null;
  view.lastFrameTime = 0;
  view.fovDeg = 45;
  view.cameraFitFill = null;
  view.currTheta = 0;
  view.targetTheta = 0;
  view.currPhi = 0.25;
  view.targetPhi = 0.25;
  view.currDistance = 4;
  view.targetDistance = 4;
  view.followTarget = null;
  view.customTarget = null;
  view.bounds = {
    min: [-1, -1, -1],
    max: [1, 1, 1],
    center: [0, 0, 0],
    radius: 1.732,
  };
  view.camera = new THREE.PerspectiveCamera(45, 16 / 9, 0.05, 1000);
  view.viewMatrix = new Float32Array(16);
  view.projMatrix = new Float32Array(16);
  view.raycaster = new THREE.Raycaster();
  view.meshObjects = [];
  view.backdropMeshes = [];
  view.clipPlane = null;
  view.clipSectionEnabled = false;
  view.autoRotate = false;
  view.dragging = false;
  view.playingAnimation = false;
  view.threeClips = [];
  view.activeAction = null;
  view.mixer = null;
  view.adaptiveExposure = {enabled: false, settled: true};
  view.canvas = {
    width: 640,
    height: 360,
    getBoundingClientRect: () => ({
      left: 0,
      top: 0,
      width: 640,
      height: 360,
    }),
  };
  view.syncWorldMatrices = () => {};
  view.invalidateShadowMap = () => {};
  view.render = () => {
    renders++;
  };
  return {view, renderCount: () => renders};
}

test('camera-projection switches between perspective and orthographic and updates frustum', () => {
  const {view} = createHeadlessView();
  assert.strictEqual(view.getCameraProjection(), 'perspective');
  (view as any).updateCameraTransform();
  // Perspective projection has m[15] === 0 and m[11] === -1.
  assert.strictEqual((view as any).projMatrix[15], 0);
  assert.strictEqual((view as any).projMatrix[11], -1);

  view.setCameraProjection('orthographic');
  assert.strictEqual(view.getCameraProjection(), 'orthographic');
  assert.ok((view as any).orthoCamera instanceof THREE.OrthographicCamera);
  // Orthographic projection has m[15] === 1 and m[11] === 0.
  assert.strictEqual((view as any).projMatrix[15], 1);
  assert.strictEqual((view as any).projMatrix[11], 0);
  const expectedHalfH = 4 * Math.tan((45 * Math.PI) / 360);
  assert.ok(
    Math.abs((view as any).orthoCamera.top - expectedHalfH) < 1e-4,
    `expected ortho top ~${expectedHalfH}, got ${(view as any).orthoCamera.top}`,
  );

  // Switching back restores perspective matrix.
  view.setCameraProjection('perspective');
  assert.strictEqual((view as any).projMatrix[15], 0);
});

test('setLifecyclePaused gates stepFrame and cancels/resumes rAF cleanly', () => {
  const {view, renderCount} = createHeadlessView();
  assert.strictEqual(view.isLifecyclePaused(), false);
  view.stepFrame(1 / 60);
  assert.strictEqual(renderCount(), 1);

  view.setLifecyclePaused(true);
  assert.strictEqual(view.isLifecyclePaused(), true);
  view.stepFrame(1 / 60);
  view.stepFrame(1 / 60);
  assert.strictEqual(
    renderCount(),
    1,
    'stepFrame must not render while lifecycle-paused',
  );

  view.setLifecyclePaused(false);
  view.stepFrame(1 / 60);
  assert.strictEqual(
    renderCount(),
    2,
    'stepFrame resumes rendering after setLifecyclePaused(false)',
  );
});

test('animation timeline currentTime, duration, and timeScale scrub deterministically', () => {
  const {view} = createHeadlessView();
  const root = new THREE.Group();
  const track = new THREE.NumberKeyframeTrack(
    '.position[x]',
    [0, 2],
    [0, 10],
  );
  const clip = new THREE.AnimationClip('Slide', 2.0, [track]);
  const mixer = new THREE.AnimationMixer(root);
  const action = mixer.clipAction(clip);
  action.play();
  (view as any).mixer = mixer;
  (view as any).threeClips = [clip];
  (view as any).activeAction = action;
  (view as any).playingAnimation = true;

  assert.strictEqual(view.getDuration(), 2.0);
  assert.strictEqual(view.getTimeScale(), 1);

  // Scrubbing to 1.0s with non-unit timeScale must still land at exact 1.0s.
  view.setTimeScale(2.5);
  assert.strictEqual(view.getTimeScale(), 2.5);
  view.setCurrentTime(1.0);
  assert.ok(
    Math.abs(view.getCurrentTime() - 1.0) < 1e-5,
    `expected currentTime ~1.0, got ${view.getCurrentTime()}`,
  );
  assert.ok(
    Math.abs(root.position.x - 5.0) < 1e-4,
    `expected root.position.x ~5.0 at t=1.0, got ${root.position.x}`,
  );

  // Negative timeScale clamps to [-10, 10] and reverses playback.
  view.setTimeScale(-50);
  assert.strictEqual(view.getTimeScale(), -10);
  view.setTimeScale(50);
  assert.strictEqual(view.getTimeScale(), 10);

  // Out-of-range scrub clamps to [0, duration].
  view.setCurrentTime(99);
  assert.strictEqual(view.getCurrentTime(), 2.0);
  view.setCurrentTime(-5);
  assert.strictEqual(view.getCurrentTime(), 0);
});

test('raycastFromScreenPoint returns instanceId and instanceTag for InstancedMesh hits', () => {
  const {view} = createHeadlessView();
  view.currTheta = 0;
  view.currPhi = 0;
  view.currDistance = 5;
  (view as any).updateCameraTransform();

  const geo = new THREE.BoxGeometry(1, 1, 1);
  const mat = new THREE.MeshStandardMaterial();
  const inst = new THREE.InstancedMesh(geo, mat, 2);
  inst.name = 'BoltArray';
  inst.userData = {instanceIds: ['M6_Bolt_A', 'M6_Bolt_B']};
  const m0 = new THREE.Matrix4().makeTranslation(-2, 0, 0);
  const m1 = new THREE.Matrix4().makeTranslation(0, 0, 0);
  inst.setMatrixAt(0, m0);
  inst.setMatrixAt(1, m1);
  inst.instanceMatrix.needsUpdate = true;
  inst.computeBoundingSphere();
  inst.updateMatrixWorld(true);
  (view as any).meshObjects = [inst];

  // Center of 640x360 canvas points at origin (0,0,0) -> hits instance 1!
  const hit: HitDetail | null = (view as any).raycastFromScreenPoint(320, 180);
  assert.ok(hit !== null, 'expected center ray to hit instanced mesh');
  assert.strictEqual(hit!.meshName, 'BoltArray');
  assert.strictEqual(hit!.instanceId, 1);
  assert.strictEqual(hit!.instanceTag, 'M6_Bolt_B');
});

test('ThreeLiveElement declares camera-projection observed attribute and timeline accessors', () => {
  assert.ok(
    ThreeLiveElement.observedAttributes.includes('camera-projection'),
    'camera-projection must be in ThreeLiveElement.observedAttributes',
  );
  const proto = ThreeLiveElement.prototype as any;
  assert.ok(
    Object.getOwnPropertyDescriptor(proto, 'cameraProjection')?.get,
    'cameraProjection getter must exist',
  );
  assert.ok(
    Object.getOwnPropertyDescriptor(proto, 'currentTime')?.get,
    'currentTime getter must exist',
  );
  assert.ok(
    Object.getOwnPropertyDescriptor(proto, 'duration')?.get,
    'duration getter must exist',
  );
  assert.ok(
    Object.getOwnPropertyDescriptor(proto, 'timeScale')?.get,
    'timeScale getter must exist',
  );
});

console.log(`runtime_batch_n10_test: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
