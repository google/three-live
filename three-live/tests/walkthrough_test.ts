/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as RawThree from 'three';
import {
  decodeBufferAttributeToFloat32,
  decodeIndexAttribute,
  denormalizeAccessorValue,
  readAccessorAsFloat32,
} from '../src/accessor';
import {installAOBakerExtension} from '../src/ao-baker';
import {resolveAssetsInGlb} from '../src/asset-resolver';
import {decimateGeometry} from '../src/plugins/lod';
import {installArchitectureKit} from '../src/kit-architecture';
import {mat3NormalFromMat4, mat4Create, resolveNodeWorldMatrices} from '../src/math';
import {getRegisteredPlugins, registerPlugin} from '../src/plugin';
import {interactivityPlugin} from '../src/plugins/interactivity';
import {THREE} from '../src/three-author';
import {auditSceneForLowering, sceneToGLB} from '../src/three-convert';
import {ThreeLiveElement} from '../src/three-live-element';
import {packGLBDataToArrayBuffer, parseGLB} from '../src/glb-utils';
import {
  computeCameraPoseFromEye,
  extractWalkthroughBookmarks,
  findInteractiveTarget,
  parseCameraStart,
  parseLengthMeters,
  parseSpeedMps,
  raycastWalkthroughScene,
  WalkthroughController,
  type WalkthroughHostElement,
  walkthroughPlugin,
} from '../src/walkthrough';
import {
  isWalkableSurfaceForGlide,
  resolveMeshNavHint,
  sceneHasExplicitWalkable,
  walkthroughLookSign,
} from '../src/plugins/walkthrough';

installArchitectureKit(THREE);
registerPlugin(interactivityPlugin);

let passed = 0;
function check(cond: unknown, msg: string): void {
  assert.ok(cond, msg);
  console.log(`   ✅ [PASS] ${msg}`);
  passed++;
}

// Helper: convert a BufferGeometry into a ThreeView-compatible MeshGpu stub.
function makeGpuMesh(
  name: string,
  geom: any,
  opts: {
    tx?: number;
    ty?: number;
    tz?: number;
    visible?: boolean;
    extras?: Record<string, unknown>;
    isPluginMesh?: boolean;
  } = {},
) {
  const pos = geom.getAttribute('position').array as Float32Array;
  const idx = geom.index ? (geom.index.array as Uint16Array | Uint32Array) : null;
  const wm = new Float32Array([
    1,
    0,
    0,
    0,
    0,
    1,
    0,
    0,
    0,
    0,
    1,
    0,
    opts.tx ?? 0,
    opts.ty ?? 0,
    opts.tz ?? 0,
    1,
  ]);
  return {
    name,
    visible: opts.visible ?? true,
    isPluginMesh: opts.isPluginMesh ?? false,
    extras: opts.extras ?? {},
    worldMatrix: wm,
    transform: wm,
    primitives: [{positions: pos, indices: idx}],
  };
}

// Minimal mock ThreeView + host element for headless verification.
function makeMockHost(
  attrs: Record<string, string>,
  meshes: any[],
  boundsRadius = 5,
) {
  const events: Array<{type: string; detail: any}> = [];
  const listeners = new Map<string, Set<Function>>();
  let interactive = true;
  let fovDeg = 45;
  let target: [number, number, number] = [0, 0, 0];
  let theta = 0;
  let phi = 0;
  let distance = 3;
  let minD = Math.max(0.4, boundsRadius * 0.15);
  let pickHit: any = null;

  const canvas = {
    addEventListener(type: string, fn: Function) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(fn);
    },
    removeEventListener(type: string, fn: Function) {
      listeners.get(type)?.delete(fn);
    },
  };

  const viewer: any = {
    container: null as any,
    canvas,
    meshes,
    xrSessionActive: false,
    bounds: {
      center: [0, 1, 0],
      min: [-5, 0, -5],
      max: [5, 3, 5],
      radius: boundsRadius,
    },
    isInteractive: () => interactive,
    setInteractive: (v: boolean) => {
      interactive = Boolean(v);
    },
    getFieldOfView: () => fovDeg,
    setFieldOfView: (deg: number) => {
      fovDeg = deg;
    },
    setTarget: (x: number, y: number, z: number) => {
      target = [x, y, z];
    },
    setCamera: (tDeg?: number, pDeg?: number, d?: number) => {
      if (tDeg !== undefined) theta = (tDeg * Math.PI) / 180;
      if (pDeg !== undefined) phi = (pDeg * Math.PI) / 180;
      if (d !== undefined && d > 0) distance = Math.max(minD, d);
    },
    jumpCameraToGoal: () => {},
    getCameraOrbit: () => ({theta, phi, radius: distance}),
    getComputedEye: (): [number, number, number] => {
      // Exact mirror of ThreeView's getOrbitEye() (polar phi from +Y zenith)
      const sinPhi = distance * Math.sin(phi);
      return [
        target[0] + sinPhi * Math.sin(theta),
        target[1] + distance * Math.cos(phi),
        target[2] + sinPhi * Math.cos(theta),
      ];
    },
    raycastFromScreenPoint: () => pickHit,
    setPickHit: (h: any) => {
      pickHit = h;
    },
  };

  const attrMap = new Map<string, string>(Object.entries(attrs));
  const host: any = {
    viewer,
    getAttribute: (k: string) => attrMap.get(k) ?? null,
    hasAttribute: (k: string) => attrMap.has(k),
    setAttribute: (k: string, v: string) => attrMap.set(k, v),
    removeAttribute: (k: string) => attrMap.delete(k),
    addEventListener: canvas.addEventListener,
    removeEventListener: canvas.removeEventListener,
    dispatchEvent: (ev: any) => {
      events.push({type: ev.type, detail: ev.detail});
      return true;
    },
    contains: () => false,
  };
  viewer.container = host;
  return {host: host as WalkthroughHostElement, viewer, events, listeners};
}

console.log('🚶 Running three-live-walkthrough Plugin Tests...');

// 1. Plugin auto-registration
check(
  getRegisteredPlugins().some((p) => p.name === 'three-live-walkthrough'),
  'walkthroughPlugin auto-registers under name three-live-walkthrough',
);

// 2. Attribute parsers (units & clamping)
check(
  Math.abs(parseLengthMeters('1.7m', 1.65) - 1.7) < 1e-6 &&
    Math.abs(parseLengthMeters('165cm', 1.65) - 1.65) < 1e-6 &&
    Math.abs(parseLengthMeters('65in', 1.65) - 1.651) < 1e-4 &&
    parseLengthMeters('0.01m', 1.65, 0.4, 4.0) === 0.4 &&
    parseLengthMeters('bad', 1.65) === 1.65,
  'parseLengthMeters parses m/cm/in/ft and clamps safely',
);

const parsedStart = parseCameraStart('2.5m 0.1m -3.0m 90deg -15deg');
check(
  parsedStart !== null &&
    Math.abs(parsedStart.position[0] - 2.5) < 1e-6 &&
    Math.abs(parsedStart.position[1] - 0.1) < 1e-6 &&
    Math.abs(parsedStart.position[2] + 3.0) < 1e-6 &&
    parsedStart.yawDeg === 90 &&
    parsedStart.pitchDeg === -15,
  'parseCameraStart parses x y z yaw pitch with unit suffixes',
);

// 3. Eye-to-orbit inverse math recovers exact eye position for arbitrary angles & clamped distances
for (const [eye, yaw, pitch, dist] of [
  [[1.2, 1.65, 3.4], 0, 0, 2.5],
  [[-4.0, 4.8, 2.1], 135, 30, 8.0],
  [[0.5, 2.2, -1.8], -60, -45, 0.75],
] as Array<[[number, number, number], number, number, number]>) {
  const pose = computeCameraPoseFromEye(eye, yaw, pitch, dist);
  const tRad = (pose.thetaDeg * Math.PI) / 180;
  const pRad = (pose.phiDeg * Math.PI) / 180;
  const sinPhi = pose.distance * Math.sin(pRad);
  const gotEye = [
    pose.target[0] + sinPhi * Math.sin(tRad),
    pose.target[1] + pose.distance * Math.cos(pRad),
    pose.target[2] + sinPhi * Math.cos(tRad),
  ];
  check(
    Math.hypot(gotEye[0] - eye[0], gotEye[1] - eye[1], gotEye[2] - eye[2]) < 1e-5,
    `computeCameraPoseFromEye exact inverse at yaw=${yaw} pitch=${pitch} d=${dist}`,
  );
}

// 4. Raycast against floor slab, vertical wall, blocked surface, and Architecture StaircaseGeometry
const Arch = (THREE as any).Architecture;
const floorMesh = makeGpuMesh('Floor', new THREE.BoxGeometry(10, 0.2, 10), {
  ty: -0.1,
});
const wallMesh = makeGpuMesh('NorthWall', new THREE.BoxGeometry(10, 3, 0.2), {
  ty: 1.5,
  tz: -2.0,
});
const hiddenMesh = makeGpuMesh('Hidden', new THREE.BoxGeometry(10, 3, 0.2), {
  ty: 1.5,
  tz: -1.0,
  visible: false,
});
const blockedFloor = makeGpuMesh(
  'BlockedFloor',
  new THREE.BoxGeometry(2, 0.2, 2),
  {tx: 4, ty: 0.05, extras: {xr: {navigable: 'blocked'}}},
);
const sceneMeshes = [floorMesh, wallMesh, hiddenMesh, blockedFloor];

const floorHit = raycastWalkthroughScene(
  sceneMeshes,
  [0, 1.0, 0],
  [0, -1, 0],
  2.0,
  'walkable',
);
check(
  floorHit !== null &&
    floorHit.walkable &&
    Math.abs(floorHit.point[1] - 0) < 1e-4 &&
    floorHit.meshName === 'Floor',
  'raycastWalkthroughScene hits walkable floor slab at y=0',
);

const blockedHit = raycastWalkthroughScene(
  sceneMeshes,
  [4, 1.0, 0],
  [0, -1, 0],
  2.0,
  'walkable',
);
check(
  blockedHit !== null && blockedHit.meshName === 'Floor',
  'raycastWalkthroughScene skips userData.xr.navigable="blocked" surfaces',
);

const wallHit = raycastWalkthroughScene(
  sceneMeshes,
  [0, 1.2, 0],
  [0, 0, -1],
  5.0,
  'wall',
);
check(
  wallHit !== null &&
    !wallHit.walkable &&
    wallHit.meshName === 'NorthWall' &&
    Math.abs(wallHit.point[2] + 1.9) < 1e-4,
  'raycastWalkthroughScene ignores hidden meshes and hits NorthWall front face at z=-1.9',
);

// 5. WalkthroughController: wall-sliding collision & noclip toggle
{
  const {host, viewer, events, listeners} = makeMockHost(
    {
      navigation: 'walkthrough',
      'eye-height': '1.65m',
      'camera-start': '0 0 -1.4',
    },
    sceneMeshes,
    12,
  );
  walkthroughPlugin.onElementConnected!(host);
  walkthroughPlugin.onLoadModel!(viewer);
  const ctrl = host.walkthroughController!;
  check(
    !viewer.isInteractive() && ctrl.getMode() === 'walkthrough',
    'Entering walkthrough mode disables orbit controls on ThreeView',
  );
  // Check eye lands at exact camera-start + eyeHeight even when viewer enforces minD > 1
  const startEye = viewer.getComputedEye();
  check(
    Math.abs(startEye[0] - 0) < 1e-4 &&
      Math.abs(startEye[1] - 1.65) < 1e-4 &&
      Math.abs(startEye[2] + 1.4) < 1e-4,
    `Walkthrough eye matches camera-start + eye-height under large bounds radius (${startEye.map((n: number) => n.toFixed(2)).join(',')})`,
  );

  // Move diagonally into NorthWall (at z=-1.9): should stop at z >= -1.62 and slide along +X!
  for (let i = 0; i < 20; i++) {
    ctrl.moveBy(viewer, 0.08, 0, -0.08, 1 / 60);
  }
  const afterSlide = ctrl.getPose().position;
  check(
    afterSlide[2] >= -1.65 && afterSlide[0] > 1.0,
    `Wall-sliding collision stops before z=-1.9 wall and slides smoothly along +X (pos=${afterSlide.map((n) => n.toFixed(2)).join(',')})`,
  );

  // Teleport + mode switch back to orbit restores interactive state & emits event
  host.teleportTo!(1, 0, 1, 45, -10);
  check(
    ctrl.getPose().position[0] === 1 && ctrl.getPose().yawDeg === 45,
    'el.teleportTo updates pose immediately',
  );
  host.setNavigationMode!('orbit');
  check(
    viewer.isInteractive() &&
      events.some(
        (e) => e.type === 'navigation-change' && e.detail.mode === 'orbit',
      ) &&
      (listeners.get('pointerdown')?.size ?? 0) === 0,
    'Switching back to orbit restores interactive controls, fires navigation-change, and cleans listeners',
  );
  walkthroughPlugin.onElementDisconnected!(host);
}

// 5b. Walk/fly pauses the orbit turntable (it would spin the world about the
// walking camera target) and restores auto-rotate on exit.
{
  const {host, viewer} = makeMockHost(
    {navigation: 'walkthrough', 'camera-start': '0 0 -1.4'},
    sceneMeshes,
    12,
  );
  let autoRotate = true;
  let turntable = 0.8;
  viewer.getAutoRotate = () => autoRotate;
  viewer.setAutoRotate = (v: boolean) => {
    autoRotate = Boolean(v);
  };
  viewer.resetTurntableRotation = (t = 0) => {
    turntable = t;
  };
  walkthroughPlugin.onElementConnected!(host);
  walkthroughPlugin.onLoadModel!(viewer);
  check(
    !autoRotate && turntable === 0,
    'Entering walkthrough disables auto-rotate and resets the turntable yaw to 0',
  );
  host.setNavigationMode!('orbit');
  check(autoRotate, 'Returning to orbit restores auto-rotate');
  walkthroughPlugin.onElementDisconnected!(host);
}

// 6. Stair climbing on real THREE.Architecture.StaircaseGeometry + XR session yielding
{
  const stairGeom = new Arch.StaircaseGeometry({
    mode: 'straight',
    rise: 1.5,
    width: 1.2,
    treadDepth: 0.3,
    solid: true,
  });
  const stairMesh = makeGpuMesh('Stairs', stairGeom);
  const baseFloor = makeGpuMesh('BaseFloor', new THREE.BoxGeometry(10, 0.2, 10), {
    ty: -0.1,
  });
  const {host, viewer} = makeMockHost(
    {navigation: 'walkthrough', 'camera-start': '0 0 -0.3'},
    [baseFloor, stairMesh],
    5,
  );
  walkthroughPlugin.onElementConnected!(host);
  walkthroughPlugin.onLoadModel!(viewer);
  const ctrl = host.walkthroughController!;
  // Walk UP along +Z (where straight StaircaseGeometry ascends z=0..2.7, y=0..1.5)
  for (let step = 0; step < 32; step++) {
    ctrl.moveBy(viewer, 0, 0, 0.08, 1 / 30);
  }
  const climbedY = ctrl.getPose().position[1];
  check(
    climbedY > 1.0,
    `Walkthrough climbs real THREE.Architecture.StaircaseGeometry steps smoothly (y=${climbedY.toFixed(2)}m)`,
  );
  // Walk back DOWN along -Z and verify smooth descent back to floor
  for (let step = 0; step < 32; step++) {
    ctrl.moveBy(viewer, 0, 0, -0.08, 1 / 30);
  }
  const descendedY = ctrl.getPose().position[1];
  check(
    descendedY < 0.15,
    `Walkthrough descends real THREE.Architecture.StaircaseGeometry smoothly back to floor (y=${descendedY.toFixed(2)}m)`,
  );

  // Walking straight through a real WallGeometry doorway succeeds cleanly while solid wall blocks
  const doorwayWall = makeGpuMesh(
    'DoorwayWall',
    new Arch.WallGeometry({
      length: 4.0,
      height: 2.8,
      thickness: 0.2,
      openings: [{x: 0, y: 0, width: 1.0, height: 2.1}],
    }),
    {tz: 0},
  );
  const doorHost = makeMockHost(
    {navigation: 'walkthrough', 'camera-start': '0 0 1.0'},
    [baseFloor, doorwayWall],
    5,
  );
  walkthroughPlugin.onElementConnected!(doorHost.host);
  walkthroughPlugin.onLoadModel!(doorHost.viewer);
  const doorCtrl = doorHost.host.walkthroughController!;
  for (let i = 0; i < 25; i++) {
    doorCtrl.moveBy(doorHost.viewer, 0, 0, -0.08, 1 / 30);
  }
  check(
    doorCtrl.getPose().position[2] < -0.5,
    `Walkthrough walks cleanly through WallGeometry 1.0m doorway opening (z=${doorCtrl.getPose().position[2].toFixed(2)}m)`,
  );
  walkthroughPlugin.onElementDisconnected!(doorHost.host);

  // XR session active pauses step() updates cleanly
  const beforeXr = ctrl.getPose().position.slice();
  viewer.xrSessionActive = true;
  (ctrl as any).glide = {
    from: beforeXr,
    to: [5, 0, 5],
    elapsed: 0,
    duration: 0.2,
  };
  walkthroughPlugin.onUpdate!(viewer, 0.1);
  check(
    ctrl.getPose().position[0] === beforeXr[0],
    'Walkthrough yields cleanly when viewer.xrSessionActive is true',
  );
  viewer.xrSessionActive = false;
  for (let i = 0; i < 3; i++) walkthroughPlugin.onUpdate!(viewer, 0.1);
  check(
    Math.abs(ctrl.getPose().position[0] - 5) < 1e-4,
    'Walkthrough resumes glide cleanly after XR session ends',
  );
  walkthroughPlugin.onElementDisconnected!(host);
}

// 7. Standalone controller with collision="none" allows vertical free-fly
{
  const {host, viewer} = makeMockHost(
    {navigation: 'walkthrough', collision: 'none', 'camera-start': '0 0 0'},
    sceneMeshes,
    5,
  );
  const ctrl = new WalkthroughController(host);
  ctrl.moveBy(viewer, 0, 2.5, -5.0, 1 / 60);
  check(
    Math.abs(ctrl.getPose().position[1] - 2.5) < 1e-6 &&
      Math.abs(ctrl.getPose().position[2] + 5.0) < 1e-6,
    'collision="none" permits unobstructed noclip & vertical movement',
  );
  ctrl.dispose();
}

// 8. Gravity, falling off a ledge, and safety floor clamp
{
  const upperDeck = makeGpuMesh('UpperDeck', new THREE.BoxGeometry(4, 0.2, 4), {
    tx: 0,
    ty: 1.9,
    tz: 0,
  });
  const lowerFloor = makeGpuMesh(
    'LowerFloor',
    new THREE.BoxGeometry(10, 0.2, 10),
    {tx: 0, ty: -0.1, tz: -6},
  );
  const {host, viewer} = makeMockHost(
    {navigation: 'walkthrough', 'camera-start': '0 2.0 0'},
    [upperDeck, lowerFloor],
    10,
  );
  walkthroughPlugin.onElementConnected!(host);
  walkthroughPlugin.onLoadModel!(viewer);
  const ctrl = host.walkthroughController!;

  // Step off the upper deck at z = -2 into open air above lowerFloor (y = 0)
  ctrl.moveBy(viewer, 0, 0, -2.5, 1 / 60);
  check(
    !ctrl.getPose().grounded,
    'Walking off a 2m ledge detaches from ground (grounded=false)',
  );
  for (let i = 0; i < 60; i++) {
    walkthroughPlugin.onUpdate!(viewer, 1 / 60);
  }
  const landed = ctrl.getPose();
  check(
    landed.grounded && Math.abs(landed.position[1] - 0) < 0.02 && landed.vy === 0,
    `Gravity lands walker cleanly on lower floor (y=${landed.position[1].toFixed(3)}m, grounded=${landed.grounded})`,
  );

  // Stepping out over open void (nothing walkable anywhere below) holds height
  // instead of free-falling under the scene.
  host.teleportTo!(0, 0, -20);
  for (let i = 0; i < 180; i++) {
    walkthroughPlugin.onUpdate!(viewer, 1 / 30);
  }
  const safety = ctrl.getPose();
  check(
    safety.grounded && Math.abs(safety.position[1]) < 0.02,
    `Open void holds the walker at floor height instead of dropping under the scene (y=${safety.position[1].toFixed(2)}m)`,
  );
  walkthroughPlugin.onElementDisconnected!(host);
}

// 9. Jumping arc, no double-jump, and ceiling bonk headroom clamp
{
  const floor = makeGpuMesh('Floor', new THREE.BoxGeometry(10, 0.2, 10), {
    ty: -0.1,
  });
  const lowCeil = makeGpuMesh('LowCeil', new THREE.BoxGeometry(4, 0.2, 4), {
    tx: 3,
    ty: 2.1, // underside at y=2.0m (eye=1.65m + head=0.12m => 0.23m headroom)
    tz: 0,
  });
  const {host, viewer} = makeMockHost(
    {navigation: 'walkthrough', 'camera-start': '0 0 0'},
    [floor, lowCeil],
    6,
  );
  walkthroughPlugin.onElementConnected!(host);
  walkthroughPlugin.onLoadModel!(viewer);
  const ctrl = host.walkthroughController!;
  walkthroughPlugin.onUpdate!(viewer, 1 / 60);

  check(host.jump!() === true, 'el.jump() launches jump when grounded');
  check(host.jump!() === false, 'el.jump() refuses double-jump while airborne');

  let peakY = 0;
  for (let i = 0; i < 90; i++) {
    walkthroughPlugin.onUpdate!(viewer, 1 / 60);
    peakY = Math.max(peakY, ctrl.getPose().position[1]);
  }
  check(
    peakY > 0.8 && peakY < 1.3 && ctrl.getPose().grounded && Math.abs(ctrl.getPose().position[1]) < 0.01,
    `Parabolic jump peaks at ~1.05m and lands cleanly (peakY=${peakY.toFixed(2)}m)`,
  );

  // Move under 2.0m ceiling and jump: head must bonk cleanly without clipping through y=2.0m
  host.teleportTo!(3, 0, 0);
  walkthroughPlugin.onUpdate!(viewer, 1 / 60);
  check(host.jump!() === true, 'Jump launches under 2.0m ceiling with >0.08m clearance');
  let maxHeadY = 0;
  for (let i = 0; i < 60; i++) {
    walkthroughPlugin.onUpdate!(viewer, 1 / 60);
    const p = ctrl.getPose();
    maxHeadY = Math.max(maxHeadY, p.position[1] + p.eyeHeight);
  }
  check(
    maxHeadY <= 2.0 - 0.11,
    `Ceiling bonk clamps upward jump below ceiling underside (maxHeadY=${maxHeadY.toFixed(2)}m < 1.89m)`,
  );
  walkthroughPlugin.onElementDisconnected!(host);
}

// 10. Crouching under a low lintel + ceiling headroom prevents premature standing
{
  const floor = makeGpuMesh('Floor', new THREE.BoxGeometry(10, 0.2, 10), {
    ty: -0.1,
  });
  // Low duct / lintel from y=1.35m to y=2.4m at z=-1.5 (thickness 1.0m: z=-2.0..-1.0)
  const lowLintel = makeGpuMesh('LowLintel', new THREE.BoxGeometry(6, 1.05, 1.0), {
    ty: 1.875,
    tz: -1.5,
  });
  const {host, viewer} = makeMockHost(
    {
      navigation: 'walkthrough',
      'eye-height': '1.65m',
      'crouch-height': '1.00m',
      'auto-crouch': 'false',
      'camera-start': '0 0 0',
    },
    [floor, lowLintel],
    6,
  );
  walkthroughPlugin.onElementConnected!(host);
  walkthroughPlugin.onLoadModel!(viewer);
  const ctrl = host.walkthroughController!;

  // Standing (highProbe ~ 1.53m) hits the low lintel front face at z = -1.0
  for (let i = 0; i < 20; i++) ctrl.moveBy(viewer, 0, 0, -0.1, 1 / 60);
  check(
    ctrl.getPose().position[2] > -0.8,
    `Standing walker is blocked by 1.35m low lintel (z=${ctrl.getPose().position[2].toFixed(2)}m)`,
  );

  // Crouch: eyeHeight smoothly lerps to 1.00m -> highProbe drops to 0.88m -> passes under!
  host.setCrouching!(true);
  for (let i = 0; i < 30; i++) walkthroughPlugin.onUpdate!(viewer, 1 / 30);
  check(
    ctrl.getPose().crouching && Math.abs(ctrl.getPose().eyeHeight - 1.0) < 0.02,
    `Crouching lowers eyeHeight smoothly to 1.00m (got ${ctrl.getPose().eyeHeight.toFixed(2)}m)`,
  );
  for (let i = 0; i < 10; i++) ctrl.moveBy(viewer, 0, 0, -0.08, 1 / 60);
  check(
    ctrl.getPose().position[2] < -1.1 && ctrl.getPose().position[2] > -1.9,
    `Crouched walker moves directly under 1.35m lintel (z=${ctrl.getPose().position[2].toFixed(2)}m)`,
  );

  // Attempt to stand up while still under lintel: headroom check keeps walker crouched!
  host.setCrouching!(false);
  for (let i = 0; i < 15; i++) walkthroughPlugin.onUpdate!(viewer, 1 / 30);
  check(
    ctrl.getPose().crouching && ctrl.getPose().eyeHeight < 1.1,
    'Headroom check keeps walker crouched while low lintel is overhead',
  );

  // Move clear past lintel (z < -2.4): automatically stands back up!
  for (let i = 0; i < 20; i++) ctrl.moveBy(viewer, 0, 0, -0.08, 1 / 60);
  for (let i = 0; i < 30; i++) walkthroughPlugin.onUpdate!(viewer, 1 / 30);
  check(
    !ctrl.getPose().crouching && Math.abs(ctrl.getPose().eyeHeight - 1.65) < 0.02,
    `Walker stands back up cleanly once clear of overhang (eyeHeight=${ctrl.getPose().eyeHeight.toFixed(2)}m)`,
  );
  walkthroughPlugin.onElementDisconnected!(host);
}

// 11. Free-flight mode (navigation="fly" / setFlightMode) 3D pitch movement & wall pass-through
{
  const {host, viewer, events} = makeMockHost(
    {navigation: 'walkthrough', 'camera-start': '0 0 0 0 45'},
    sceneMeshes,
    6,
  );
  walkthroughPlugin.onElementConnected!(host);
  walkthroughPlugin.onLoadModel!(viewer);
  const ctrl = host.walkthroughController!;

  host.setFlightMode!(true);
  check(
    ctrl.getPose().flying &&
      ctrl.getMode() === 'fly' &&
      events.some((e) => e.type === 'flight-change' && e.detail.flying === true),
    'setFlightMode(true) enables flight mode and emits flight-change',
  );

  // Simulate holding W while pitched +45deg: should fly UP (+Y) and THROUGH NorthWall at z=-1.9!
  (ctrl as any).keys.add('KeyW');
  for (let i = 0; i < 70; i++) walkthroughPlugin.onUpdate!(viewer, 1 / 20);
  (ctrl as any).keys.delete('KeyW');
  const flown = ctrl.getPose().position;
  check(
    flown[1] > 2.0 && flown[2] < -2.2,
    `Free-flight moves along 3D pitch look vector and flies unobstructed through walls (pos=${flown.map((n) => n.toFixed(2)).join(',')})`,
  );

  // Direct navigation="fly" attribute works on mount
  const flyHost = makeMockHost(
    {navigation: 'fly', 'camera-start': '0 1 0'},
    sceneMeshes,
    6,
  );
  walkthroughPlugin.onElementConnected!(flyHost.host);
  walkthroughPlugin.onLoadModel!(flyHost.viewer);
  check(
    flyHost.host.walkthroughController!.getPose().flying &&
      flyHost.host.getNavigationMode!() === 'fly',
    'navigation="fly" attribute initializes directly in free-flight mode',
  );
  walkthroughPlugin.onElementDisconnected!(flyHost.host);
  walkthroughPlugin.onElementDisconnected!(host);
}

// 12. Moving-platform riding (elevator cab ascending & descending)
{
  const cab = makeGpuMesh('ElevatorCab', new THREE.BoxGeometry(2, 0.2, 2), {
    ty: -0.1,
  });
  const {host, viewer} = makeMockHost(
    {navigation: 'walkthrough', 'camera-start': '0 0 0'},
    [cab],
    6,
  );
  walkthroughPlugin.onElementConnected!(host);
  walkthroughPlugin.onLoadModel!(viewer);
  const ctrl = host.walkthroughController!;
  walkthroughPlugin.onUpdate!(viewer, 1 / 60);

  // Translate elevator cab smoothly up to y = 3.0m
  for (let i = 1; i <= 30; i++) {
    cab.worldMatrix[13] = -0.1 + (3.0 * i) / 30;
    walkthroughPlugin.onUpdate!(viewer, 1 / 30);
  }
  const topPose = ctrl.getPose();
  check(
    topPose.grounded && Math.abs(topPose.position[1] - 3.0) < 0.02,
    `Standing on rising elevator carries walker smoothly to Floor 2 (y=${topPose.position[1].toFixed(3)}m)`,
  );

  // Ride back down to y = 0.0m
  for (let i = 29; i >= 0; i--) {
    cab.worldMatrix[13] = -0.1 + (3.0 * i) / 30;
    walkthroughPlugin.onUpdate!(viewer, 1 / 30);
  }
  const botPose = ctrl.getPose();
  check(
    botPose.grounded && Math.abs(botPose.position[1] - 0.0) < 0.02,
    `Standing on descending elevator returns walker smoothly to Floor 1 (y=${botPose.position[1].toFixed(3)}m)`,
  );
  walkthroughPlugin.onElementDisconnected!(host);
}

// 13. End-to-end KHR_interactivity + createDoorGroup: interact -> door swings open -> walk through!
{
  const scene = new THREE.Scene();
  const floor = new THREE.Mesh(
    new THREE.BoxGeometry(10, 0.2, 10),
    new THREE.MeshStandardMaterial({color: 0x888888}),
  );
  floor.name = 'HallFloor';
  floor.position.set(0, -0.1, 0);
  scene.add(floor);

  const doorGroup = Arch.createDoorGroup({
    name: 'FrontDoor',
    width: 1.0,
    height: 2.1,
    thickness: 0.05,
    openAngleDeg: 90,
    duration: 0.3,
  });
  doorGroup.position.set(0, 0, 0);
  scene.add(doorGroup);

  const glb = sceneToGLB(scene);
  const parsed = parseGLB(glb);
  const gltf = parsed.gltf;
  const bin = parsed.bin;
  const worldMatrices = resolveNodeWorldMatrices(gltf);

  // Build ThreeView-compatible meshes with decoded geometry + live transforms
  const glbMeshes: any[] = [];
  for (let ni = 0; ni < (gltf.nodes?.length ?? 0); ni++) {
    const nd = gltf.nodes[ni];
    if (typeof nd.mesh !== 'number') continue;
    const mDef = gltf.meshes[nd.mesh];
    const primitives: any[] = [];
    for (const p of mDef.primitives ?? []) {
      const posAcc = gltf.accessors[p.attributes.POSITION];
      const pos = readAccessorAsFloat32(gltf, bin, posAcc, 3);
      const idx =
        typeof p.indices === 'number'
          ? Uint32Array.from(
              readAccessorAsFloat32(gltf, bin, gltf.accessors[p.indices], 1) ?? [],
            )
          : null;
      primitives.push({positions: pos, indices: idx});
    }
    const transform = mat4Create();
    transform.set(worldMatrices[ni]);
    const normalMatrix = new Float32Array(9);
    mat3NormalFromMat4(normalMatrix, transform);
    glbMeshes.push({
      name: nd.name || mDef.name || `Mesh_${glbMeshes.length}`,
      nodeIndex: ni,
      transform,
      worldMatrix: transform,
      normalMatrix,
      visible: true,
      extras: nd.extras ?? {},
      primitives,
    });
  }

  const {host, viewer, events} = makeMockHost(
    {navigation: 'walkthrough', 'camera-start': '0 0 1.2'},
    glbMeshes,
    6,
  );
  viewer.gltf = gltf;
  viewer.worldMatrices = worldMatrices;
  viewer.initialNodeTransforms = gltf.nodes.map((n: any) => ({
    t: n.translation ? [...n.translation] : [0, 0, 0],
    r: n.rotation ? [...n.rotation] : [0, 0, 0, 1],
    s: n.scale ? [...n.scale] : [1, 1, 1],
  }));
  viewer.render = () => {};

  interactivityPlugin.onLoadModel!(viewer, gltf);
  walkthroughPlugin.onElementConnected!(host);
  walkthroughPlugin.onLoadModel!(viewer);
  const ctrl = host.walkthroughController!;

  // Closed door blocks walking along -Z from z=1.2
  for (let i = 0; i < 20; i++) ctrl.moveBy(viewer, 0, 0, -0.08, 1 / 60);
  check(
    ctrl.getPose().position[2] > 0.2,
    `Closed createDoorGroup blocks walkthrough collision (z=${ctrl.getPose().position[2].toFixed(2)}m)`,
  );

  // Aim at FrontDoor and interact ([E] / host.interact())
  const interacted = host.interact!();
  check(
    interacted !== null &&
      interacted.kind === 'door' &&
      events.some((e) => e.type === 'walkthrough-interact' && e.detail.kind === 'door'),
    `el.interact() detects and triggers KHR_interactivity FrontDoor (${interacted?.label})`,
  );

  // Advance interactivity animation so door swings 90deg open
  for (let i = 0; i < 12; i++) {
    interactivityPlugin.onUpdate!(viewer, 0.05);
    walkthroughPlugin.onUpdate!(viewer, 0.05);
  }

  // Now walk straight through the open doorway!
  for (let i = 0; i < 25; i++) ctrl.moveBy(viewer, 0, 0, -0.08, 1 / 60);
  check(
    ctrl.getPose().position[2] < -0.6,
    `After KHR_interactivity opens FrontDoor, dynamic live-transform collision lets walker pass right through (z=${ctrl.getPose().position[2].toFixed(2)}m)`,
  );

  // Test auto-open-doors proximity trigger (open on approach <= 1.6m, close on retreat > 2.4m)
  const autoHost = makeMockHost(
    {
      navigation: 'walkthrough',
      'camera-start': '0 0 3.2',
      'auto-open-doors': '1.6m',
    },
    glbMeshes,
    6,
  );
  autoHost.viewer.gltf = gltf;
  autoHost.viewer.worldMatrices = worldMatrices;
  walkthroughPlugin.onElementConnected!(autoHost.host);
  walkthroughPlugin.onLoadModel!(autoHost.viewer);
  // Far away (3.2m): should not trigger
  walkthroughPlugin.onUpdate!(autoHost.viewer, 0.15);
  check(
    autoHost.events.filter((e) => e.type === 'walkthrough-interact').length === 0,
    'auto-open-doors stays quiet when walker is outside radius (3.2m > 1.6m)',
  );
  // Approach to 1.0m: triggers open ONCE
  autoHost.host.teleportTo!(0, 0, 1.0);
  walkthroughPlugin.onUpdate!(autoHost.viewer, 0.15);
  walkthroughPlugin.onUpdate!(autoHost.viewer, 0.15);
  check(
    autoHost.events.filter((e) => e.type === 'walkthrough-interact').length === 1,
    'auto-open-doors fires open exactly once when entering radius (1.0m <= 1.6m)',
  );
  // Retreat to 3.2m (> 1.5 * 1.6 = 2.4m): triggers close ONCE with original target metadata
  autoHost.host.teleportTo!(0, 0, 3.2);
  walkthroughPlugin.onUpdate!(autoHost.viewer, 0.15);
  const autoEvents = autoHost.events.filter((e) => e.type === 'walkthrough-interact');
  check(
    autoEvents.length === 2 &&
      Boolean(autoEvents[1].detail.meshName) &&
      autoEvents[0].detail.fromAutoOpen === true &&
      autoEvents[1].detail.fromAutoOpen === true,
    `auto-open-doors fires close once past 1.5x radius with preserved meshName and fromAutoOpen (${autoEvents[1]?.detail?.meshName})`,
  );
  check(
    autoHost.events.filter((e) => e.type === 'meshclick').length === 0,
    'auto-open-doors does not emit synthetic DOM meshclick events (avoids spuriously selecting doors)',
  );

  // Clicking / [E] on a door inside the auto-open zone toggles it exactly once:
  // auto-open must not undo the manual toggle on the next ticks (the
  // house_model "door opens then immediately closes" bug).
  {
    const clickHost = makeMockHost(
      {navigation: 'walkthrough', 'camera-start': '0 0 3.2', 'auto-open-doors': '1.6m'},
      glbMeshes,
      6,
    );
    clickHost.viewer.gltf = gltf;
    clickHost.viewer.worldMatrices = worldMatrices;
    walkthroughPlugin.onElementConnected!(clickHost.host);
    walkthroughPlugin.onLoadModel!(clickHost.viewer);
    const interacts = () =>
      clickHost.events.filter((e) => e.type === 'walkthrough-interact').length;
    walkthroughPlugin.onUpdate!(clickHost.viewer, 0.15);
    // Walk in: auto-open fires once.
    clickHost.host.teleportTo!(0, 0, 1.0);
    walkthroughPlugin.onUpdate!(clickHost.viewer, 0.15);
    check(interacts() === 1, 'auto-open opens the door once on approach');
    // User clicks the (open) door to close it while standing in the zone.
    const t1 = clickHost.host.interact!();
    for (let i = 0; i < 8; i++) walkthroughPlugin.onUpdate!(clickHost.viewer, 0.15);
    check(
      t1 !== null && interacts() === 2,
      `manual toggle inside the zone is not undone by auto-open (interacts=${interacts()})`,
    );
    // Click again to reopen: still exactly one more toggle, none from auto logic.
    clickHost.host.interact!();
    for (let i = 0; i < 8; i++) walkthroughPlugin.onUpdate!(clickHost.viewer, 0.15);
    check(interacts() === 3, `second manual toggle sticks (interacts=${interacts()})`);
    // Walking away leaves a manually opened door alone (no surprise close).
    clickHost.host.teleportTo!(0, 0, 3.2);
    for (let i = 0; i < 4; i++) walkthroughPlugin.onUpdate!(clickHost.viewer, 0.15);
    check(interacts() === 3, 'leaving does not auto-close a door the user opened');
    // Coming back: door is believed open, so auto-open does not toggle it shut.
    clickHost.host.teleportTo!(0, 0, 1.0);
    for (let i = 0; i < 4; i++) walkthroughPlugin.onUpdate!(clickHost.viewer, 0.15);
    check(interacts() === 3, 'approaching an already-open door does not toggle it closed');

    // Viewer rebuild (context restore / pool rehydrate): captureViewerState +
    // restoreViewerState carries doorOpen, manualDoors (and promotes any
    // autoOpenedDoors to manual), and doorAnchors across onModelLoaded.
    const doorSnap = walkthroughPlugin.captureViewerState!(clickHost.viewer) as {
      open: Array<[string, boolean]>;
      manual: string[];
      anchors: Array<[string, [number, number, number]]>;
    };
    walkthroughPlugin.onLoadModel!(clickHost.viewer); // simulates fresh viewer clearing door maps
    walkthroughPlugin.restoreViewerState!(clickHost.viewer, JSON.parse(JSON.stringify(doorSnap)));
    const doorSnapAfter = walkthroughPlugin.captureViewerState!(clickHost.viewer) as typeof doorSnap;
    check(
      doorSnap.open.length > 0 &&
        doorSnapAfter.open.length === doorSnap.open.length &&
        doorSnapAfter.open.every(([, v]) => v === true) &&
        doorSnapAfter.manual.length === doorSnap.manual.length &&
        doorSnapAfter.anchors.length === doorSnap.anchors.length,
      'walkthroughPlugin capture/restoreViewerState preserves doorOpen, manual, and doorAnchors',
    );
    // Standing next to the restored open door must not auto-toggle it closed.
    for (let i = 0; i < 4; i++) walkthroughPlugin.onUpdate!(clickHost.viewer, 0.15);
    check(interacts() === 3, 'restored open door is not toggled shut on approach');

    // Auto-opened door is promoted to manual across rebuild (old hit targets are disposed).
    const autoOnlyHost = makeMockHost(
      {navigation: 'walkthrough', 'camera-start': '0 0 3.2', 'auto-open-doors': '1.6m'},
      glbMeshes,
      6,
    );
    autoOnlyHost.viewer.gltf = gltf;
    autoOnlyHost.viewer.worldMatrices = worldMatrices;
    walkthroughPlugin.onElementConnected!(autoOnlyHost.host);
    walkthroughPlugin.onLoadModel!(autoOnlyHost.viewer);
    autoOnlyHost.host.teleportTo!(0, 0, 1.0);
    walkthroughPlugin.onUpdate!(autoOnlyHost.viewer, 0.15);
    walkthroughPlugin.onUpdate!(autoOnlyHost.viewer, 0.15);
    const autoSnap = walkthroughPlugin.captureViewerState!(autoOnlyHost.viewer) as typeof doorSnap;
    walkthroughPlugin.onLoadModel!(autoOnlyHost.viewer);
    walkthroughPlugin.restoreViewerState!(autoOnlyHost.viewer, autoSnap);
    check(
      autoSnap.manual.length >= 1 && autoSnap.open.some(([, v]) => v === true),
      'auto-opened door is saved as manual across rebuild so proximity never mis-toggles it',
    );
    walkthroughPlugin.onElementDisconnected!(autoOnlyHost.host);
    walkthroughPlugin.onElementDisconnected!(clickHost.host);
  }

  // Verify findInteractiveTarget returns null for non-interactive floor mesh
  const nonInterHit = raycastWalkthroughScene(
    glbMeshes,
    [0, 1, 2],
    [0, -1, 0],
    3,
    'all',
    viewer,
  );
  check(
    findInteractiveTarget(nonInterHit, gltf) === null,
    'findInteractiveTarget returns null for plain floor mesh',
  );

  // Verify click-prioritized-over-glide on interactive door leaf & capture-phase dedup
  const doorMeshIdx = glbMeshes.findIndex((m) =>
    String(m.name).toLowerCase().includes('leaf'),
  );
  check(doorMeshIdx >= 0, 'GLB contains interactive door leaf mesh');
  {
    const dm = glbMeshes[doorMeshIdx];
    const beforeCount = events.filter((e) => e.type === 'walkthrough-interact').length;
    viewer.setPickHit({
      meshIndex: doorMeshIdx,
      meshName: dm.name,
      nodeIndex: dm.nodeIndex,
      hitPoint: [0, 1.0, 0],
      normal: [0, 1, 0], // even if normal points up, interactive door wins over floor glide!
    });
    host.teleportTo!(0, 0, 1.2);
    let stopped = false;
    (ctrl as any).onPointerDown({
      pointerType: 'mouse',
      pointerId: 1,
      clientX: 100,
      clientY: 100,
      target: viewer.canvas,
    });
    (ctrl as any).onHostPointerUpCapture({
      pointerType: 'mouse',
      pointerId: 1,
      clientX: 100,
      clientY: 100,
      target: viewer.canvas,
      stopPropagation: () => {
        stopped = true;
      },
    });
    // Subsequent window bubble call must be a no-op (no double toggle!)
    (ctrl as any).onPointerUp({
      pointerType: 'mouse',
      pointerId: 1,
      clientX: 100,
      clientY: 100,
      target: viewer.canvas,
    });
    const afterCount = events.filter((e) => e.type === 'walkthrough-interact').length;
    check(
      stopped && afterCount === beforeCount + 1 && (ctrl as any).glide === null,
      'Clicking interactive door stops propagation, fires interact exactly once, and suppresses floor glide',
    );
  }

  walkthroughPlugin.onElementDisconnected!(autoHost.host);
  walkthroughPlugin.onElementDisconnected!(host);
  interactivityPlugin.onDestroy!(null as any, viewer);
}

// 14. Click-to-glide brief subtle floor ring overlay lifecycle
{
  const floor = makeGpuMesh('Floor', new THREE.BoxGeometry(10, 0.2, 10), {ty: -0.1});
  const {host, viewer} = makeMockHost(
    {navigation: 'walkthrough', 'camera-start': '0 0 2'},
    [floor],
    6,
  );
  let appendedRing: any = null;
  let removedRing = false;
  let projCalls = 0;
  viewer.projectPointToScreen = (pt: [number, number, number]) => {
    projCalls++;
    return {x: 320 + pt[0] * 40, y: 240 + pt[2] * 20, z: 0.5, visible: true};
  };
  (host as any).appendChild = (el: any) => {
    appendedRing = el;
    return el;
  };
  const origDoc = (globalThis as any).document;
  (globalThis as any).document = {
    pointerLockElement: null,
    createElement: (tag: string) => {
      const attrs = new Map<string, string>();
      return {
        tagName: tag.toUpperCase(),
        style: {} as Record<string, string>,
        setAttribute: (k: string, v: string) => attrs.set(k, v),
        getAttribute: (k: string) => attrs.get(k) ?? null,
        remove: () => {
          removedRing = true;
        },
      };
    },
  };
  try {
    walkthroughPlugin.onElementConnected!(host);
    walkthroughPlugin.onLoadModel!(viewer);
    const ctrl = host.walkthroughController!;
    viewer.setPickHit({
      meshIndex: 0,
      meshName: 'Floor',
      nodeIndex: -1,
      hitPoint: [1.5, 0, -1.0],
      normal: [0, 1, 0],
    });
    (ctrl as any).onPointerDown({
      pointerType: 'mouse',
      pointerId: 7,
      clientX: 200,
      clientY: 200,
      target: viewer.canvas,
    });
    (ctrl as any).onPointerUp({
      pointerType: 'mouse',
      pointerId: 7,
      clientX: 200,
      clientY: 200,
      target: viewer.canvas,
    });
    check(
      appendedRing !== null &&
        appendedRing.getAttribute('data-tl-walkthrough-ring') === '' &&
        projCalls >= 1 &&
        String(appendedRing.style.transform).includes('380.0px'),
      'Click-to-glide spawns projected subtle floor ring overlay on walkable floor click',
    );
    // Advance frames past 0.45s duration -> ring fades out and removes itself cleanly
    for (let i = 0; i < 6; i++) walkthroughPlugin.onUpdate!(viewer, 0.1);
    check(
      removedRing && (ctrl as any).ringEl === null && (ctrl as any).glideRing === null,
      'Click-to-glide floor ring fades out and removes DOM overlay after duration',
    );
    walkthroughPlugin.onElementDisconnected!(host);
  } finally {
    if (origDoc === undefined) delete (globalThis as any).document;
    else (globalThis as any).document = origDoc;
  }
}

// 15. Smooth WASD acceleration/deceleration, parseSpeedMps, and walk-fov save/restore
{
  check(
    Math.abs(parseSpeedMps('3ft/s') - 0.9144) < 1e-4 &&
      Math.abs(parseSpeedMps('3fps') - 0.9144) < 1e-4 &&
      Math.abs(parseSpeedMps('1.5m/s') - 1.5) < 1e-6 &&
      parseSpeedMps('bad', 1.2) === 1.2,
    'parseSpeedMps parses m/s, ft/s, fps and falls back safely',
  );

  const floor = makeGpuMesh('Floor', new THREE.BoxGeometry(20, 0.2, 20), {ty: -0.1});
  const {host, viewer} = makeMockHost(
    {navigation: 'walkthrough', 'camera-start': '0 0 0'},
    [floor],
    10,
  );
  walkthroughPlugin.onElementConnected!(host);
  walkthroughPlugin.onLoadModel!(viewer);
  const ctrl = host.walkthroughController!;

  // Entering walkthrough widens default FOV 45 -> 70deg; orbit restores 45deg
  check(
    viewer.getFieldOfView() === 70,
    `Entering walkthrough widens default FOV to 70deg (~102deg H-FOV @ 16:9, floor visible ~2.4m ahead), got ${viewer.getFieldOfView()}`,
  );

  // Smooth acceleration on KeyW: 1st frame speed < 35% of walkSpeed, ramps smoothly up to ~1.2m/s
  (ctrl as any).keys.add('KeyW');
  walkthroughPlugin.onUpdate!(viewer, 1 / 60);
  const vFirst = Math.abs((ctrl as any).velZ);
  for (let i = 0; i < 30; i++) walkthroughPlugin.onUpdate!(viewer, 1 / 60);
  const vCruise = Math.abs((ctrl as any).velZ);
  check(
    vFirst > 0.05 && vFirst < 0.4 && vCruise > 1.1 && vCruise <= 1.21,
    `WASD accelerates smoothly from rest (v1=${vFirst.toFixed(2)} -> cruise=${vCruise.toFixed(2)} m/s)`,
  );

  // Smooth deceleration on key release: decays gracefully then snaps cleanly to 0
  (ctrl as any).keys.delete('KeyW');
  walkthroughPlugin.onUpdate!(viewer, 1 / 60);
  const vDecel1 = Math.abs((ctrl as any).velZ);
  for (let i = 0; i < 40; i++) walkthroughPlugin.onUpdate!(viewer, 1 / 60);
  const vSettled = Math.abs((ctrl as any).velZ);
  check(
    vDecel1 < vCruise && vDecel1 > 0.5 && vSettled === 0,
    `WASD decelerates smoothly on release and settles cleanly to 0 (vDecel1=${vDecel1.toFixed(2)}, vSettled=${vSettled})`,
  );

  host.setNavigationMode!('orbit');
  check(
    viewer.getFieldOfView() === 45,
    'Returning to orbit restores previous FOV (45deg)',
  );
  walkthroughPlugin.onElementDisconnected!(host);

  // Explicit field-of-view attribute is respected when walk-fov is not set
  const fovHost = makeMockHost(
    {navigation: 'walkthrough', 'field-of-view': '60deg'},
    [floor],
    6,
  );
  fovHost.viewer.setFieldOfView(60);
  walkthroughPlugin.onElementConnected!(fovHost.host);
  walkthroughPlugin.onLoadModel!(fovHost.viewer);
  check(
    fovHost.viewer.getFieldOfView() === 60,
    'Walkthrough respects explicit host field-of-view when walk-fov is omitted',
  );
  walkthroughPlugin.onElementDisconnected!(fovHost.host);
}

// 16. Named camera bookmarks (scene.userData.bookmarks + node marker -> GLB -> goToBookmark + bookmarks-ui)
{
  const scene = new THREE.Scene();
  const floor = new THREE.Mesh(
    new THREE.BoxGeometry(20, 0.2, 20),
    new THREE.MeshStandardMaterial({color: 0x999999}),
  );
  floor.position.set(0, -0.1, 0);
  scene.add(floor);
  (scene.userData as any).bookmarks = [
    {name: 'Front Approach', position: [0, 0, 8], yaw: 350, pitch: 5},
    {name: 'Kitchen', position: [3, 0, -2], yaw: 10, pitch: -4},
  ];
  const suiteMarker = new THREE.Object3D();
  suiteMarker.name = 'PrimarySuiteMarker';
  suiteMarker.position.set(-2, 3, 1);
  (suiteMarker.userData as any).bookmark = {name: 'Primary Suite', yaw: 90};
  scene.add(suiteMarker);

  const glb = sceneToGLB(scene);
  const parsed = parseGLB(glb);
  const wm = resolveNodeWorldMatrices(parsed.gltf);
  const extracted = extractWalkthroughBookmarks(parsed.gltf, wm);
  check(
    extracted.length === 3 &&
      extracted[0].name === 'Front Approach' &&
      extracted[1].name === 'Kitchen' &&
      extracted[2].name === 'Primary Suite' &&
      Math.abs(extracted[2].position[0] + 2) < 1e-4 &&
      Math.abs(extracted[2].position[1] - 3) < 1e-4,
    `scene.userData.bookmarks & node bookmark markers round-trip through GLB (${extracted.map((b) => b.name).join(', ')})`,
  );

  const floorGpu = makeGpuMesh('Floor', new THREE.BoxGeometry(20, 0.2, 20), {ty: -0.1});
  const {host, viewer, events} = makeMockHost(
    {navigation: 'walkthrough', 'bookmarks-ui': ''},
    [floorGpu],
    10,
  );
  viewer.gltf = parsed.gltf;
  viewer.worldMatrices = wm;

  let barEl: any = null;
  let barRemoved = false;
  const hostCssVars = new Map<string, string>();
  (host as any).style = {
    setProperty: (k: string, v: string) => hostCssVars.set(k, v),
    getPropertyValue: (k: string) => hostCssVars.get(k) ?? '',
    removeProperty: (k: string) => hostCssVars.delete(k),
  };
  (host as any).appendChild = (el: any) => {
    if (el.getAttribute?.('data-tl-walkthrough-bookmarks') === '') barEl = el;
    return el;
  };
  const origDoc = (globalThis as any).document;
  (globalThis as any).document = {
    pointerLockElement: null,
    createElement: (tag: string) => {
      const attrs = new Map<string, string>();
      const children: any[] = [];
      return {
        tagName: tag.toUpperCase(),
        style: {} as Record<string, string>,
        children,
        get firstChild() {
          return children[0] ?? null;
        },
        appendChild: (c: any) => {
          children.push(c);
          return c;
        },
        removeChild: (c: any) => {
          const i = children.indexOf(c);
          if (i >= 0) children.splice(i, 1);
          return c;
        },
        setAttribute: (k: string, v: string) => attrs.set(k, v),
        getAttribute: (k: string) => attrs.get(k) ?? null,
        addEventListener: () => {},
        remove: () => {
          barRemoved = true;
        },
      };
    },
  };
  try {
    walkthroughPlugin.onElementConnected!(host);
    walkthroughPlugin.onLoadModel!(viewer);
    const ctrl = host.walkthroughController!;
    check(
      host.getBookmarks!().length === 3 && barEl !== null && barEl.children.length === 3,
      'bookmarks-ui renders clickable pills for all 3 discovered scene bookmarks',
    );
    check(
      hostCssVars.get('--tl-bottom-inset') === '52px',
      `bookmarks-ui sets --tl-bottom-inset on mount root (got ${hostCssVars.get('--tl-bottom-inset')})`,
    );

    // Jump instantaneously by default to Front Approach (yaw=350)
    check(
      host.goToBookmark!('Front Approach') === true &&
        Math.abs(ctrl.getPose().position[2] - 8) < 1e-4 &&
        ctrl.getPose().yawDeg === 350 &&
        events.some((e) => e.type === 'bookmark-change' && e.detail.bookmark.name === 'Front Approach'),
      'goToBookmark(name) cuts immediately by default and emits bookmark-change',
    );

    // Smoothly transition to Kitchen (yaw=10): shortest-arc yaw goes 350 -> 360 -> 370 (NOT backward through 180!)
    check(
      host.goToBookmark!('Kitchen', {duration: 0.4}) === true,
      'goToBookmark starts smooth transition to Kitchen',
    );
    walkthroughPlugin.onUpdate!(viewer, 0.2);
    const midYaw = ctrl.getPose().yawDeg;
    for (let i = 0; i < 6; i++) walkthroughPlugin.onUpdate!(viewer, 0.05);
    const endPose = ctrl.getPose();
    check(
      midYaw > 355 &&
        midYaw < 375 &&
        Math.abs(endPose.position[0] - 3) < 1e-3 &&
        Math.abs(endPose.position[2] + 2) < 1e-3 &&
        Math.abs(endPose.pitchDeg + 4) < 1e-3,
      `goToBookmark interpolates shortest yaw arc (350->370, mid=${midYaw.toFixed(1)}deg) and lands cleanly at Kitchen`,
    );

    // Already in walkthrough mode: omitted, <= 0, and non-finite durations cut immediately.
    check(
      host.goToBookmark!('Front Approach') === true &&
        Math.abs(ctrl.getPose().position[2] - 8) < 1e-4 &&
        !(ctrl as any).bookmarkTransition,
      'goToBookmark in walkthrough mode cuts immediately when duration is omitted',
    );
    for (const badDur of [0, -0.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      host.goToBookmark!('Kitchen', {duration: badDur});
      check(
        Math.abs(ctrl.getPose().position[0] - 3) < 1e-4 && !(ctrl as any).bookmarkTransition,
        `goToBookmark cuts immediately for duration=${String(badDur)}`,
      );
      host.goToBookmark!('Front Approach');
    }
    // Positive durations clamp to [0.05, 4.0].
    host.goToBookmark!('Kitchen', {duration: 0.01});
    walkthroughPlugin.onUpdate!(viewer, 0.025);
    const tinyMidX = ctrl.getPose().position[0];
    check(tinyMidX > 0 && tinyMidX < 3, `tiny positive duration 0.01 clamps to 0.05 (midX=${tinyMidX.toFixed(3)})`);
    walkthroughPlugin.onUpdate!(viewer, 0.03);
    check(Math.abs(ctrl.getPose().position[0] - 3) < 1e-4, 'clamped 0.05s glide completes after 0.055s');
    host.goToBookmark!('Front Approach');
    host.goToBookmark!('Kitchen', {duration: 10});
    for (let i = 0; i < 40; i++) walkthroughPlugin.onUpdate!(viewer, 0.05);
    const hugeMidX = ctrl.getPose().position[0];
    check(hugeMidX > 2.5 && hugeMidX < 2.75, `large duration 10 clamps to 4.0 (2s ease-out midX=${hugeMidX.toFixed(3)})`);
    for (let i = 0; i < 41; i++) walkthroughPlugin.onUpdate!(viewer, 0.05);
    check(Math.abs(ctrl.getPose().position[0] - 3) < 1e-4, 'clamped 4.0s glide completes after 4.05s');

    walkthroughPlugin.onElementDisconnected!(host);
    check(barRemoved, 'bookmarks-ui pill bar removes itself cleanly on disconnect');
    check(
      !hostCssVars.has('--tl-bottom-inset'),
      'bookmarks-ui clears --tl-bottom-inset on disconnect',
    );
  } finally {
    if (origDoc === undefined) delete (globalThis as any).document;
    else (globalThis as any).document = origDoc;
  }
}


// ── house_model handoff: EXT_mesh_gpu_instancing collision + drag-look signs ──
{
  // An instanced street/sidewalk: one 4×0.2×4 slab geometry, 3 instances laid
  // out along +X. Only the per-instance matrices place the slabs.
  const slab = new THREE.BoxGeometry(4, 0.2, 4);
  const base = makeGpuMesh('Instanced_Street', slab);
  const inst = new Float32Array(3 * 16);
  for (let i = 0; i < 3; i++) {
    inst.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, i * 4 + 20, 0, 0, 1], i * 16);
  }
  const instancedMesh = {
    ...base,
    object3d: {isInstancedMesh: true, count: 3, instanceMatrix: {array: inst}},
  };
  const down: [number, number, number] = [0, -1, 0];
  const hit = raycastWalkthroughScene([instancedMesh], [28, 5, 0], down, 50, 'walkable');
  check(
    hit !== null && Math.abs(hit.point[1] - 0.1) < 1e-4 && hit.instanceId === 2,
    `walkable ray hits the 3rd EXT_mesh_gpu_instancing instance (got ${JSON.stringify(hit && {y: hit.point[1], id: hit.instanceId})})`,
  );
  const miss = raycastWalkthroughScene([instancedMesh], [0, 5, 0], down, 50, 'walkable');
  check(miss === null, 'no phantom hit at the un-instanced parent origin');
  const limited = {
    ...instancedMesh,
    object3d: {isInstancedMesh: true, count: 1, instanceMatrix: {array: inst}},
  };
  check(
    raycastWalkthroughScene([limited], [28, 5, 0], down, 50, 'walkable') === null,
    'InstancedMesh.count limits which instances collide',
  );

  check(walkthroughLookSign(true) === -1, 'Pointer Lock mouse-look stays FPS-style');
  check(walkthroughLookSign(false) === 1, 'click/touch drag defaults to grab-the-world');
  check(walkthroughLookSign(false, 'fps') === -1, 'drag-look="fps" opts drag into FPS signs');
  check(walkthroughLookSign(false, 'grab') === 1, 'drag-look="grab" keeps grab-drag');
}


// ── house_model #9: indoor click-to-glide clearance, max-glide-distance, wheel step, walk-fov clamp ──
{
  const floor = makeGpuMesh('RoomFloor', new THREE.BoxGeometry(10, 0.2, 10), {ty: -0.1});
  // Wall whose inner face is at z = -2 (thickness 0.2, centered at z = -2.1).
  const wall = makeGpuMesh('NorthWall', new THREE.BoxGeometry(10, 3, 0.2), {ty: 1.5, tz: -2.1});
  const {host, viewer} = makeMockHost(
    {navigation: 'walkthrough', 'camera-start': '0 0 0'},
    [floor, wall],
    8,
  );
  walkthroughPlugin.onElementConnected!(host);
  walkthroughPlugin.onLoadModel!(viewer);
  const ctrl = host.walkthroughController!;

  // Clicking the floor 5 cm from the wall glides to a point >= PLAYER_RADIUS + margin away.
  const dest = ctrl.resolveGlideDestination(viewer, [0.3, 0, -1.95]);
  check(
    Math.abs(dest[2] - (-2 + 0.28 + 0.12)) < 0.01 &&
      Math.abs(dest[0] - 0.3) < 1e-3 &&
      Math.abs(dest[1]) < 1e-3,
    `glide endpoint pulled back from wall (z=${dest[2].toFixed(3)}, wall face at -2.000)`,
  );
  const open = ctrl.resolveGlideDestination(viewer, [1, 0, 1]);
  check(
    Math.abs(open[0] - 1) < 1e-6 && Math.abs(open[2] - 1) < 1e-6,
    'glide endpoint in open floor is unchanged',
  );

  host.setAttribute!('max-glide-distance', '1.5m');
  (ctrl as any).syncFromAttributes(true);
  const capped = ctrl.resolveGlideDestination(viewer, [0, 0, 4]);
  check(
    Math.abs(Math.hypot(capped[0], capped[2]) - 1.5) < 1e-3,
    `max-glide-distance caps a 4 m click to 1.5 m (got ${Math.hypot(capped[0], capped[2]).toFixed(3)})`,
  );

  // Wheel up (deltaY < 0) steps forward 0.5 m along the heading (-Z at yaw 0).
  const before = ctrl.getPose().position.slice();
  let prevented = false;
  (ctrl as any).onWheel({deltaY: -100, deltaMode: 0, preventDefault: () => (prevented = true)});
  const after = ctrl.getPose().position;
  check(
    prevented && Math.abs(after[2] - (before[2] - 0.5)) < 1e-3,
    `wheel steps forward 0.5 m in walk mode (dz=${(after[2] - before[2]).toFixed(3)})`,
  );
  host.setAttribute!('wheel-move', 'false');
  const before2 = ctrl.getPose().position.slice();
  (ctrl as any).onWheel({deltaY: -100, deltaMode: 0, preventDefault: () => {}});
  check(
    ctrl.getPose().position[2] === before2[2],
    'wheel-move="false" leaves the wheel alone',
  );

  host.setAttribute!('walk-fov', '120');
  walkthroughPlugin.onElementDisconnected!(host);
  walkthroughPlugin.onElementConnected!(host);
  walkthroughPlugin.onLoadModel!(viewer);
  check(viewer.getFieldOfView() === 100, `walk-fov clamps at 100deg (got ${viewer.getFieldOfView()})`);
  walkthroughPlugin.onElementDisconnected!(host);
}


// ── house_model #11: hidden floor layer doesn't drop the walker; orbit view restored on exit ──
{
  const ground = makeGpuMesh('Site_Ground', new THREE.BoxGeometry(10, 0.2, 10), {ty: -0.1});
  const {host, viewer} = makeMockHost(
    {navigation: 'orbit', 'camera-start': '0 0 0'},
    [ground],
    8,
  );
  walkthroughPlugin.onElementConnected!(host);
  walkthroughPlugin.onLoadModel!(viewer);
  viewer.setCamera(30, 70, 12);
  const orbitBefore = viewer.getCameraOrbit();
  host.setNavigationMode!('walkthrough');
  const ctrl = host.walkthroughController!;
  for (let i = 0; i < 5; i++) walkthroughPlugin.onUpdate!(viewer, 1 / 60);
  ground.visible = false; // layers-ui hides "Site & Ground"
  for (let i = 0; i < 120; i++) walkthroughPlugin.onUpdate!(viewer, 1 / 30);
  check(
    Math.abs(ctrl.getPose().position[1]) < 0.02,
    `hiding the floor layer holds the walker at floor height (y=${ctrl.getPose().position[1].toFixed(2)})`,
  );
  host.setNavigationMode!('orbit');
  const orbitAfter = viewer.getCameraOrbit();
  check(
    Math.abs(orbitAfter.theta - orbitBefore.theta) < 1e-6 &&
      Math.abs(orbitAfter.phi - orbitBefore.phi) < 1e-6 &&
      Math.abs(orbitAfter.radius - orbitBefore.radius) < 1e-6,
    'leaving walk mode restores the pre-walk orbit camera',
  );
  walkthroughPlugin.onElementDisconnected!(host);
}

// ── Walkthrough auto-crouch under low ceilings & trap prevention ──
{
  const floor = makeGpuMesh('AlcoveFloor', new THREE.BoxGeometry(12, 0.2, 12), {ty: -0.1});
  // 2m x 2m ceiling slab at y in [1.50, 1.70], z in [-4, -2], x in [-1, 1]
  // Front face at z = -2 acts as a 1.50 m header (standing highProbe = 1.53 m hits it!).
  const alcoveCeiling = makeGpuMesh('AlcoveCeiling', new THREE.BoxGeometry(2, 0.2, 2), {
    ty: 1.6,
    tz: -3,
  });
  // Extra-low 0.95 m eave at x in [2, 4], z in [-4, -2], y in [0.95, 1.15]
  const lowEave = makeGpuMesh('LowEave', new THREE.BoxGeometry(2, 0.2, 2), {
    tx: 3,
    ty: 1.05,
    tz: -3,
  });
  // Sofa with 0.40 m underside gap at x in [-4, -2], z in [-4, -2], y in [0.40, 0.90]
  const sofa = makeGpuMesh('LowSofa', new THREE.BoxGeometry(2, 0.5, 2), {
    tx: -3,
    ty: 0.65,
    tz: -3,
  });

  // Decorative chandelier with collider: false at y in [1.30, 1.50] must NOT trigger auto-crouch
  const decor = makeGpuMesh('DecorChandelier', new THREE.BoxGeometry(1, 0.2, 1), {
    tx: 0,
    ty: 1.4,
    tz: 3,
  });
  decor.extras = {xr: {collider: false}};

  const {host, viewer} = makeMockHost(
    {navigation: 'walkthrough', 'camera-start': '0 0 -1.4'},
    [floor, alcoveCeiling, lowEave, sofa, decor],
    10,
  );
  walkthroughPlugin.onElementConnected!(host);
  walkthroughPlugin.onLoadModel!(viewer);
  const ctrl = host.walkthroughController!;

  // 0. measureHeadroom checks (including ignoring collider: false decorative meshes)
  check(
    ctrl.measureHeadroom(viewer, 0, 0, 0) === Infinity,
    'measureHeadroom returns Infinity in open room',
  );
  check(
    ctrl.measureHeadroom(viewer, 0, 0, 3) === Infinity,
    'measureHeadroom ignores collider: false decorative overhead mesh',
  );
  check(
    Math.abs(ctrl.measureHeadroom(viewer, 0, 0, -3) - 1.5) < 0.02,
    `measureHeadroom returns ~1.50 m under alcove ceiling (got ${ctrl.measureHeadroom(viewer, 0, 0, -3).toFixed(3)})`,
  );
  check(
    Math.abs(ctrl.measureHeadroom(viewer, -3, 0, -3) - 0.4) < 0.02,
    `measureHeadroom returns ~0.40 m under sofa (got ${ctrl.measureHeadroom(viewer, -3, 0, -3).toFixed(3)})`,
  );

  // 1. Walk forward from outside (z=-1.4) into 1.50m alcove via moveBy() -> pre-ducks & enters without flicker
  let dippedBeforeHeader = false;
  for (let i = 0; i < 20; i++) {
    ctrl.moveBy(viewer, 0, 0, -0.08, 1 / 30);
    walkthroughPlugin.onUpdate!(viewer, 1 / 30);
    const p = ctrl.getPose();
    if (p.position[2] > -2.0 && p.crouching && p.eyeHeight < 1.6) {
      dippedBeforeHeader = true;
    }
  }
  const enteredPose = ctrl.getPose();
  check(
    enteredPose.position[2] < -2.6 && enteredPose.crouching && enteredPose.eyeHeight <= 1.08 && dippedBeforeHeader,
    `walk-in auto-crouch pre-ducks and enters 1.50m alcove unobstructed (z=${enteredPose.position[2].toFixed(2)}, crouching=${enteredPose.crouching}, eye=${enteredPose.eyeHeight.toFixed(2)}, preDucked=${dippedBeforeHeader})`,
  );

  // 2a. Immediate walk-out right after teleporting into alcove at full standing eyeHeight (trap prevention!)
  ctrl.teleportTo(0, 0, 0, 0, 0);
  for (let i = 0; i < 40; i++) walkthroughPlugin.onUpdate!(viewer, 1 / 30);
  ctrl.teleportTo(0, 0, -3, 0, 0); // eyeHeight is still 1.65m!
  ctrl.moveBy(viewer, 0, 0, 0.25, 1 / 30);
  check(
    ctrl.getPose().position[2] > -2.8 && ctrl.getPose().crouching,
    `immediate walk-out from full standing eyeHeight under 1.50m slab is never trapped (z=${ctrl.getPose().position[2].toFixed(2)})`,
  );

  // 2b. Glide directly inside alcove from open floor, then walk back out -> never trapped, stands up cleanly
  ctrl.teleportTo(0, 0, 0, 0, 0);
  for (let i = 0; i < 40; i++) walkthroughPlugin.onUpdate!(viewer, 1 / 30);
  check(
    !ctrl.getPose().crouching && Math.abs(ctrl.getPose().eyeHeight - 1.65) < 0.02,
    'stands back up cleanly in open room',
  );
  const resolvedAlcove = ctrl.resolveGlideDestination(viewer, [0, 0, -3]);
  check(
    Math.abs(resolvedAlcove[2] - -3) < 0.05,
    `resolveGlideDestination keeps alcove floor destination (z=${resolvedAlcove[2].toFixed(3)})`,
  );
  (ctrl as any).glide = {
    from: [0, 0, 0],
    to: resolvedAlcove,
    elapsed: 0,
    duration: 0.35,
  };
  for (let i = 0; i < 16; i++) walkthroughPlugin.onUpdate!(viewer, 1 / 30);
  const glidedPose = ctrl.getPose();
  check(
    Math.abs(glidedPose.position[2] - -3) < 0.05 &&
      glidedPose.crouching &&
      glidedPose.eyeHeight <= 1.15,
    `gliding into 1.50m alcove engages auto-crouch (z=${glidedPose.position[2].toFixed(2)}, eye=${glidedPose.eyeHeight.toFixed(2)})`,
  );
  // Walk back out toward +Z immediately (even if eyeHeight hasn't finished easing)
  for (let i = 0; i < 25; i++) {
    ctrl.moveBy(viewer, 0, 0, 0.1, 1 / 30);
    walkthroughPlugin.onUpdate!(viewer, 1 / 30);
  }
  for (let i = 0; i < 30; i++) walkthroughPlugin.onUpdate!(viewer, 1 / 30);
  const exitedPose = ctrl.getPose();
  check(
    exitedPose.position[2] > -1.0 &&
      !exitedPose.crouching &&
      Math.abs(exitedPose.eyeHeight - 1.65) < 0.02,
    `walking out of alcove exits unobstructed and stands back up (z=${exitedPose.position[2].toFixed(2)}, eye=${exitedPose.eyeHeight.toFixed(2)})`,
  );

  // 3. Manual C toggle preserved when exiting alcove
  ctrl.teleportTo(0, 0, -3, 0, 0);
  ctrl.setCrouching(true);
  for (let i = 0; i < 25; i++) {
    ctrl.moveBy(viewer, 0, 0, 0.1, 1 / 30);
    walkthroughPlugin.onUpdate!(viewer, 1 / 30);
  }
  for (let i = 0; i < 25; i++) walkthroughPlugin.onUpdate!(viewer, 1 / 30);
  const manualPose = ctrl.getPose();
  check(
    manualPose.position[2] > -1.0 &&
      manualPose.crouching &&
      Math.abs(manualPose.eyeHeight - 1.05) < 0.02,
    `manual setCrouching(true) stays crouched after exiting alcove (z=${manualPose.position[2].toFixed(2)}, eye=${manualPose.eyeHeight.toFixed(2)})`,
  );
  ctrl.setCrouching(false);
  for (let i = 0; i < 30; i++) walkthroughPlugin.onUpdate!(viewer, 1 / 30);

  // 4. 0.40 m gap under sofa stays blocked (no auto-duck) and glide/hover rejected
  ctrl.teleportTo(-3, 0, -1.4, 0, 0);
  for (let i = 0; i < 15; i++) {
    ctrl.moveBy(viewer, 0, 0, -0.08, 1 / 30);
    walkthroughPlugin.onUpdate!(viewer, 1 / 30);
  }
  const sofaPose = ctrl.getPose();
  check(
    sofaPose.position[2] > -2.0 + 0.25 && !sofaPose.crouching,
    `0.40m under-sofa gap remains blocked without auto-crouching (z=${sofaPose.position[2].toFixed(2)}, crouching=${sofaPose.crouching})`,
  );
  check(
    !(ctrl as any).hasGlideHeadroom(viewer, [-3, 0, -3]),
    '0.40m under-sofa floor point is rejected as glide/hover target',
  );

  // 5. Ceiling below crouchEyeHeight (0.95 m eave) clamps eye below headroom - HEAD_CLEARANCE (0.83 m)
  ctrl.teleportTo(3, 0, -3, 0, 0);
  for (let i = 0; i < 40; i++) walkthroughPlugin.onUpdate!(viewer, 1 / 30);
  check(
    ctrl.getPose().crouching && ctrl.getPose().eyeHeight <= 0.85,
    `0.95m eave clamps eyeHeight to <=0.85m (got ${ctrl.getPose().eyeHeight.toFixed(2)})`,
  );

  // 6. auto-crouch="false" opts out of automatic ducking
  ctrl.teleportTo(0, 0, -1.4, 0, 0);
  for (let i = 0; i < 30; i++) walkthroughPlugin.onUpdate!(viewer, 1 / 30);
  host.setAttribute!('auto-crouch', 'false');
  (ctrl as any).syncFromAttributes(true);
  for (let i = 0; i < 15; i++) {
    ctrl.moveBy(viewer, 0, 0, -0.08, 1 / 30);
    walkthroughPlugin.onUpdate!(viewer, 1 / 30);
  }
  check(
    ctrl.getPose().position[2] > -2.0 + 0.25 && !ctrl.getPose().crouching,
    `auto-crouch="false" blocks standing walk into 1.50m alcove (z=${ctrl.getPose().position[2].toFixed(2)})`,
  );

  walkthroughPlugin.onElementDisconnected!(host);
}

// ── Per-attribute syncFromAttributes(true) & live walk-fov parity ──────────
{
  console.log('\n[walkthrough_test] per-attribute sync preserves Walk/Fly mode & pose');
  const floor = makeGpuMesh('Floor', new THREE.BoxGeometry(40, 0.2, 40), {ty: -0.1});
  // navigation="orbit" stays on the element while user enters Walk programmatically,
  // and camera-start is at origin.
  const {host, viewer, events} = makeMockHost(
    {navigation: 'orbit', 'camera-start': '0 0 0 0 0', 'walk-fov': 'inherit'},
    [floor],
  );
  walkthroughPlugin.onElementConnected!(host);
  const ctrl = host.walkthroughController!;
  check(ctrl.getMode() === 'orbit', 'starts in orbit per navigation="orbit"');
  check(viewer.getFieldOfView() === 45, 'orbit starts at host FOV 45');

  // Enter Walk programmatically (leaving navigation="orbit" attribute untouched) and move away.
  host.setNavigationMode!('walkthrough');
  host.teleportTo!(5, 0, 8, 135, -10);
  check(ctrl.getMode() === 'walkthrough', 'entered walkthrough programmatically');
  check(viewer.getFieldOfView() === 45, 'walk-fov="inherit" keeps orbit FOV 45 on entry');
  const navEventsBefore = events.filter((e) => e.type === 'navigation-change').length;

  // 1. Per-attribute MutationObserver update of walk-fov saves orbit FOV & applies live
  // without dropping Walk -> Orbit or resetting pose to camera-start.
  host.setAttribute!('walk-fov', '60');
  (ctrl as any).syncFromAttributes(true, new Set(['walk-fov']));
  let pose = ctrl.getPose();
  check(
    ctrl.getMode() === 'walkthrough' &&
      events.filter((e) => e.type === 'navigation-change').length === navEventsBefore,
    'updating walk-fov via changedAttrs keeps walkthrough mode without navigation-change',
  );
  check(
    Math.abs(pose.position[0] - 5) < 1e-6 &&
      Math.abs(pose.position[2] - 8) < 1e-6 &&
      Math.abs(pose.yawDeg - 135) < 1e-6 &&
      Math.abs(pose.pitchDeg - -10) < 1e-6,
    `updating walk-fov preserves pose (got ${pose.position.join(',')} yaw=${pose.yawDeg} pitch=${pose.pitchDeg})`,
  );
  check(viewer.getFieldOfView() === 60, 'walk-fov="60" applied live to viewer');

  // 2. Legacy 1-arg syncFromAttributes(true) (no changedAttrs) also preserves mode & pose
  // when navigation and camera-start attributes did not change.
  host.setAttribute!('walk-fov', '55deg');
  host.setAttribute!('walk-speed', '2.5m/s');
  host.setAttribute!('eye-height', '1.8m');
  (ctrl as any).syncFromAttributes(true);
  pose = ctrl.getPose();
  check(
    ctrl.getMode() === 'walkthrough' &&
      Math.abs(pose.position[0] - 5) < 1e-6 &&
      Math.abs(pose.position[2] - 8) < 1e-6 &&
      Math.abs(pose.yawDeg - 135) < 1e-6 &&
      Math.abs(pose.eyeHeight - 1.8) < 1e-6 &&
      viewer.getFieldOfView() === 55,
    '1-arg syncFromAttributes(true) applies walk-fov/eye-height live without resetting mode or pose',
  );

  // 3. Switching back to walk-fov="inherit" restores saved orbit FOV (45) without leaving Fly mode.
  host.setNavigationMode!('fly');
  host.setAttribute!('walk-fov', 'inherit');
  (ctrl as any).syncFromAttributes(true, new Set(['walk-fov']));
  pose = ctrl.getPose();
  check(
    ctrl.getMode() === 'fly' &&
      viewer.getFieldOfView() === 45 &&
      Math.abs(pose.position[0] - 5) < 1e-6 &&
      Math.abs(pose.position[2] - 8) < 1e-6,
    'walk-fov="inherit" restores saved orbit FOV (45) while keeping fly mode and pose',
  );

  // 4. Imperative host.setWalkFov / getWalkFov updates live without touching mode/pose,
  // and a subsequent 1-arg syncFromAttributes(true) for another attribute preserves it.
  host.setWalkFov!(68);
  host.setAttribute!('walk-speed', '1.9');
  host.setAttribute!('jump-speed', '   ');
  (ctrl as any).syncFromAttributes(true);
  check(
    host.getWalkFov!() === 68 &&
      viewer.getFieldOfView() === 68 &&
      ctrl.getMode() === 'fly' &&
      (ctrl as any).jumpSpeed === 4.6 &&
      Math.abs(ctrl.getPose().position[0] - 5) < 1e-6,
    'setWalkFov(68) survives 1-arg syncFromAttributes(true) and whitespace jump-speed restores default',
  );
  host.setWalkFov!(null);
  check(
    host.getWalkFov!() === null && viewer.getFieldOfView() === 45 && ctrl.getMode() === 'fly',
    'setWalkFov(null) restores saved orbit FOV cleanly',
  );

  // 5. Explicit camera-start change DOES reset pose and clears stale platform/glide state.
  (ctrl as any).standingMesh = floor;
  (ctrl as any).standingLocalFoot = [5, 0, 8];
  (ctrl as any).lastGroundY = 0;
  host.setAttribute!('camera-start', '1 50 2 45 -5');
  (ctrl as any).syncFromAttributes(true, new Set(['camera-start']));
  pose = ctrl.getPose();
  check(
    ctrl.getMode() === 'fly' &&
      Math.abs(pose.position[0] - 1) < 1e-6 &&
      Math.abs(pose.position[1] - 50) < 1e-6 &&
      Math.abs(pose.position[2] - 2) < 1e-6 &&
      Math.abs(pose.yawDeg - 45) < 1e-6 &&
      Math.abs(pose.pitchDeg - -5) < 1e-6 &&
      (ctrl as any).standingMesh === null &&
      (ctrl as any).lastGroundY === null,
    'explicit camera-start updates pose & clears stale standingMesh/lastGroundY while preserving fly mode',
  );

  // 6. Explicit navigation attribute mutation DOES switch mode back to orbit.
  host.setAttribute!('navigation', 'orbit');
  (ctrl as any).syncFromAttributes(true, new Set(['navigation']));
  check(ctrl.getMode() === 'orbit', 'explicit navigation="orbit" mutation switches mode to orbit');

  // 7. setWalkFov in orbit stores value for next Walk entry without overwriting orbit FOV.
  host.setWalkFov!(64);
  check(
    viewer.getFieldOfView() === 45 && host.getWalkFov!() === 64,
    'setWalkFov in orbit stores walk FOV without overwriting orbit FOV',
  );

  walkthroughPlugin.onElementDisconnected!(host);
}

// =========================================================================
// Test: KHR_mesh_quantization de-normalization & de-interleaving (Web P0)
// =========================================================================
{
  console.log('\n[Test] KHR_mesh_quantization CPU primitive decoding, Walkthrough, AO, LOD & AssetResolver');

  // 1. denormalizeAccessorValue covers all glTF 2.0 §3.7.2.1 integer types & clamps signed min.
  check(
    Math.abs(denormalizeAccessorValue(127, 5120, true) - 1) < 1e-6 &&
      denormalizeAccessorValue(-128, 5120, true) === -1 &&
      Math.abs(denormalizeAccessorValue(255, 5121, true) - 1) < 1e-6 &&
      Math.abs(denormalizeAccessorValue(32767, 5122, true) - 1) < 1e-6 &&
      Math.abs(denormalizeAccessorValue(-32767, 5122, true) - -1) < 1e-6 &&
      denormalizeAccessorValue(-32768, 5122, true) === -1 &&
      Math.abs(denormalizeAccessorValue(65535, 5123, true) - 1) < 1e-6 &&
      Math.abs(denormalizeAccessorValue(4294967295, 5125, true) - 1) < 1e-6 &&
      denormalizeAccessorValue(32767, 5122, false) === 32767,
    'denormalizeAccessorValue matches glTF 2.0 §3.7.2.1 for 5120/5121/5122/5123/5125 and normalized:false',
  );

  // 2. decodeBufferAttributeToFloat32: zero-copy Float32 fast path, subarray trimming,
  //    normalized Int16/Int8/Uint16/Uint8, stride-8 InterleavedBufferAttribute, cache invalidation.
  const f32Arr = new Float32Array([1, 2, 3, 4, 5, 6]);
  const f32Attr = new RawThree.BufferAttribute(f32Arr, 3, false);
  check(
    decodeBufferAttributeToFloat32(f32Attr) === f32Arr,
    'decodeBufferAttributeToFloat32 returns contiguous non-normalized Float32Array zero-copy',
  );
  const bigF32 = new Float32Array([1, 2, 3, 99, 99, 99]);
  const trimmed = decodeBufferAttributeToFloat32({
    array: bigF32,
    itemSize: 3,
    count: 1,
    normalized: false,
  });
  check(
    trimmed !== null && trimmed.buffer === bigF32.buffer && trimmed.length === 3 && trimmed[2] === 3,
    'decodeBufferAttributeToFloat32 trims oversized Float32Array zero-copy to count*itemSize',
  );

  const i16Attr = new RawThree.BufferAttribute(
    new Int16Array([32767, -32767, -32768, 16384, 0, -16384]),
    3,
    true,
  );
  const decI16 = decodeBufferAttributeToFloat32(i16Attr)!;
  check(
    decI16 instanceof Float32Array &&
      decI16.length === 6 &&
      Math.abs(decI16[0] - 1) < 1e-5 &&
      Math.abs(decI16[1] - -1) < 1e-5 &&
      decI16[2] === -1 &&
      Math.abs(decI16[3] - 0.5) < 1e-4 &&
      decodeBufferAttributeToFloat32(i16Attr) === decI16,
    'decodeBufferAttributeToFloat32 de-normalizes Int16 normalized attribute and caches via WeakMap',
  );
  // Version bump invalidates cache.
  (i16Attr.array as Int16Array)[0] = 0;
  i16Attr.needsUpdate = true;
  const decI16v2 = decodeBufferAttributeToFloat32(i16Attr)!;
  check(
    decI16v2 !== decI16 && decI16v2[0] === 0,
    'decodeBufferAttributeToFloat32 invalidates cache on attribute version bump',
  );

  // InterleavedBufferAttribute (stride = 4 Int16 = 8 bytes, matching compiler --compress=quantize).
  const ibData = new RawThree.InterleavedBuffer(
    new Int16Array([-32767, 0, 32767, 12345, 32767, 16384, -32768, -9999]),
    4,
  );
  const ibAttr = new RawThree.InterleavedBufferAttribute(ibData, 3, 0, true);
  const decIb = decodeBufferAttributeToFloat32(ibAttr)!;
  check(
    decIb.length === 6 &&
      Math.abs(decIb[0] - -1) < 1e-5 &&
      decIb[1] === 0 &&
      Math.abs(decIb[2] - 1) < 1e-5 &&
      Math.abs(decIb[3] - 1) < 1e-5 &&
      Math.abs(decIb[4] - 0.5) < 1e-4 &&
      decIb[5] === -1,
    'decodeBufferAttributeToFloat32 de-interleaves and de-normalizes stride-8 Int16 InterleavedBufferAttribute',
  );

  // Duck-typed normalized attributes without getX/getY/getZ (fallback path).
  const duckNorm = decodeBufferAttributeToFloat32({
    array: new Int8Array([127, -128, 0]),
    itemSize: 3,
    count: 1,
    normalized: true,
  })!;
  const duckUv = decodeBufferAttributeToFloat32({
    array: new Uint16Array([0, 65535]),
    itemSize: 2,
    count: 1,
    normalized: true,
  })!;
  check(
    Math.abs(duckNorm[0] - 1) < 1e-5 &&
      duckNorm[1] === -1 &&
      duckUv[0] === 0 &&
      Math.abs(duckUv[1] - 1) < 1e-5,
    'decodeBufferAttributeToFloat32 handles duck-typed normalized Int8/Uint16 without getX',
  );

  // Interleaved index attribute unpacking.
  const idxIb = new RawThree.InterleavedBufferAttribute(
    new RawThree.InterleavedBuffer(new Uint16Array([0, 99, 1, 99, 2, 99]), 2),
    1,
    0,
    false,
  );
  const decIdx = decodeIndexAttribute(idxIb)!;
  check(
    decIdx.length === 3 && decIdx[0] === 0 && decIdx[1] === 1 && decIdx[2] === 2,
    'decodeIndexAttribute unpacks interleaved index attributes cleanly',
  );

  // Verify ThreeJsView uses decodeBufferAttributeToFloat32 / decodeIndexAttribute (not raw ?.array).
  const tjvPath = fs.existsSync(path.resolve(__dirname, '../src/three-js-view.ts'))
    ? path.resolve(__dirname, '../src/three-js-view.ts')
    : path.resolve(__dirname, '../../src/three-js-view.ts');
  const tjvSrc = fs.readFileSync(tjvPath, 'utf8');
  check(
    tjvSrc.includes('positions: decodeBufferAttributeToFloat32(posAttr)') &&
      tjvSrc.includes('normals: decodeBufferAttributeToFloat32(normAttr)') &&
      tjvSrc.includes('uvs: decodeBufferAttributeToFloat32(uvAttr)') &&
      tjvSrc.includes('indices: decodeIndexAttribute(indexAttr)'),
    'ThreeJsView decodes position/normal/uv/index attributes before populating this.meshes[].primitives',
  );

  // 3. Helper: quantize a unit [-1, 1]^3 BoxGeometry into stride-8 normalized Int16
  //    (identical to compiler --compress=quantize) and wrap into a scaled mesh node.
  const makeQuantizedBoxMesh = (
    name: string,
    sx: number,
    sy: number,
    sz: number,
    tx: number,
    ty: number,
    tz: number,
    passRawArrayForDefenseInDepth: boolean,
  ) => {
    const src = new RawThree.BoxGeometry(2, 2, 2); // [-1, 1]^3
    const srcPos = src.getAttribute('position');
    const srcNorm = src.getAttribute('normal');
    const vc = srcPos.count;
    const packed = new Int16Array(vc * 4);
    const nPacked = new Int8Array(vc * 4);
    for (let i = 0; i < vc; i++) {
      packed[i * 4] = Math.round(srcPos.getX(i) * 32767);
      packed[i * 4 + 1] = Math.round(srcPos.getY(i) * 32767);
      packed[i * 4 + 2] = Math.round(srcPos.getZ(i) * 32767);
      packed[i * 4 + 3] = 0;
      nPacked[i * 4] = Math.round(srcNorm.getX(i) * 127);
      nPacked[i * 4 + 1] = Math.round(srcNorm.getY(i) * 127);
      nPacked[i * 4 + 2] = Math.round(srcNorm.getZ(i) * 127);
      nPacked[i * 4 + 3] = 0;
    }
    const qGeo = new RawThree.BufferGeometry();
    const posAttr = new RawThree.InterleavedBufferAttribute(
      new RawThree.InterleavedBuffer(packed, 4),
      3,
      0,
      true,
    );
    const normAttr = new RawThree.InterleavedBufferAttribute(
      new RawThree.InterleavedBuffer(nPacked, 4),
      3,
      0,
      true,
    );
    qGeo.setAttribute('position', posAttr);
    qGeo.setAttribute('normal', normAttr);
    qGeo.setIndex(src.getIndex()!);
    const wm = new Float32Array([
      sx, 0, 0, 0,
      0, sy, 0, 0,
      0, 0, sz, 0,
      tx, ty, tz, 1,
    ]);
    const obj3d = new RawThree.Mesh(qGeo);
    obj3d.scale.set(sx, sy, sz);
    obj3d.position.set(tx, ty, tz);
    obj3d.updateMatrixWorld(true);
    return {
      name,
      visible: true,
      isPluginMesh: false,
      extras: {},
      object3d: obj3d,
      worldMatrix: wm,
      transform: wm,
      primitives: [
        {
          positions: passRawArrayForDefenseInDepth
            ? posAttr.array
            : decodeBufferAttributeToFloat32(posAttr),
          normals: decodeBufferAttributeToFloat32(normAttr),
          indices: decodeIndexAttribute(qGeo.getIndex()),
        },
      ],
    };
  };

  for (const rawMode of [false, true]) {
    const label = rawMode ? 'raw-array defense-in-depth' : 'ThreeJsView decoded';
    // Floor top at y=0, ceiling bottom at y=2.6, 1.4m doorway at z=-2 (x in [-0.7, +0.7]).
    const qMeshes = [
      makeQuantizedBoxMesh('QFloor', 8, 0.1, 8, 0, -0.1, 0, rawMode),
      makeQuantizedBoxMesh('QCeiling', 8, 0.1, 8, 0, 2.7, 0, rawMode),
      makeQuantizedBoxMesh('QWallL', 1.5, 1.3, 0.1, -2.2, 1.3, -2.0, rawMode),
      makeQuantizedBoxMesh('QWallR', 1.5, 1.3, 0.1, 2.2, 1.3, -2.0, rawMode),
    ];
    const qDown = raycastWalkthroughScene(qMeshes, [0, 1.0, 0], [0, -1, 0], 5);
    const qUp = raycastWalkthroughScene(qMeshes, [0, 0.2, 0], [0, 1, 0], 5);
    check(
      qDown !== null &&
        Math.abs(qDown.point[1] - 0) < 0.005 &&
        qUp !== null &&
        Math.abs(qUp.point[1] - 2.6) < 0.005,
      `Walkthrough raycast on quantized room (${label}) hits floor y=0 and ceiling y=2.6`,
    );

    const {host: qHost, viewer: qViewer} = makeMockHost(
      {navigation: 'walkthrough', 'camera-start': '0 0 0 0 0'},
      qMeshes,
      8,
    );
    walkthroughPlugin.onElementConnected!(qHost);
    const qCtrl = qHost.walkthroughController!;
    qCtrl.teleportTo(0, 0, 0, 0, 0);
    for (let i = 0; i < 30; i++) {
      qCtrl.moveBy(qViewer, 0, 0, -0.1, 1 / 30);
      walkthroughPlugin.onUpdate!(qViewer, 1 / 30);
    }
    const qPose = qCtrl.getPose();
    check(
      Math.abs(qPose.position[1]) < 0.02 &&
        !qPose.crouching &&
        Math.abs(qPose.eyeHeight - 1.65) < 0.05 &&
        qPose.position[2] < -2.4,
      `Walkthrough stepping on quantized room (${label}) stays standing at y≈0 and passes 1.4m doorway (y=${qPose.position[1].toFixed(3)}, z=${qPose.position[2].toFixed(2)}, crouch=${qPose.crouching})`,
    );
    walkthroughPlugin.onElementDisconnected!(qHost);
  }

  // 4. ao-baker.ts handles quantized InterleavedBufferAttribute POSITION + Int8 NORMAL + Uint8 COLOR_0.
  const aoExt = installAOBakerExtension(RawThree);
  const aoMeshWrap = makeQuantizedBoxMesh('QAOBox', 0.5, 0.5, 0.5, 0, 0.5, 0, false);
  const aoGeo = aoMeshWrap.object3d.geometry;
  const aoVc = aoGeo.getAttribute('position').count;
  const u8Colors = new Uint8Array(aoVc * 3);
  u8Colors.fill(128); // ~0.502 once de-normalized
  aoGeo.setAttribute('color', new RawThree.BufferAttribute(u8Colors, 3, true));
  const extracted = aoExt.extractWorldMeshData(aoGeo, aoMeshWrap.transform);
  let maxAbsW = 0;
  for (let i = 0; i < extracted.wPos.length; i++) {
    maxAbsW = Math.max(maxAbsW, Math.abs(extracted.wPos[i]));
  }
  const sub = aoExt.subdivideGeometryAdaptive(aoGeo, aoMeshWrap.transform, 2.0, 2, 1000);
  check(
    maxAbsW > 0.99 && maxAbsW < 1.01 && sub === false,
    `ao-baker decodes quantized InterleavedBufferAttribute to metric bounds (maxAbs=${maxAbsW.toFixed(3)}, no spurious 32767x subdivision)`,
  );
  // Bake AO and confirm Uint8 normalized COLOR_0 (128 -> 0.502) isn't treated as 128.0.
  const aoScene = new RawThree.Scene();
  const aoMesh = new RawThree.Mesh(aoGeo, new RawThree.MeshStandardMaterial());
  aoMesh.scale.set(0.5, 0.5, 0.5);
  aoMesh.position.set(0, 0.5, 0);
  aoMesh.updateMatrixWorld(true);
  aoScene.add(aoMesh);
  aoExt.bakeSceneAO(aoScene, {samples: 8, intensity: 0.5, subdivide: false});
  const bakedCol = aoGeo.getAttribute('color');
  check(
    bakedCol &&
      bakedCol.array instanceof Float32Array &&
      bakedCol.array[0] > 0.05 &&
      bakedCol.array[0] <= 0.52,
    `ao-baker de-normalizes Uint8 COLOR_0 during AO baking (r=${bakedCol?.array?.[0]?.toFixed(3)})`,
  );

  // 5. lod.ts decimateGeometry handles normalized InterleavedBufferAttribute & Int16BufferAttribute.
  const lodSphere = new RawThree.SphereGeometry(1, 10, 8);
  const lsPos = lodSphere.getAttribute('position');
  const lsI16 = new Int16Array(lsPos.count * 4);
  for (let i = 0; i < lsPos.count; i++) {
    lsI16[i * 4] = Math.round(lsPos.getX(i) * 32767);
    lsI16[i * 4 + 1] = Math.round(lsPos.getY(i) * 32767);
    lsI16[i * 4 + 2] = Math.round(lsPos.getZ(i) * 32767);
  }
  const qLodGeo = new RawThree.BufferGeometry();
  qLodGeo.setAttribute(
    'position',
    new RawThree.InterleavedBufferAttribute(new RawThree.InterleavedBuffer(lsI16, 4), 3, 0, true),
  );
  qLodGeo.setIndex(lodSphere.getIndex()!);
  const decLod = decimateGeometry(qLodGeo, 0.5) as any;
  const decLodPos = decLod.attributes?.position?.array as Float32Array;
  let maxLodAbs = 0;
  for (let i = 0; i < decLodPos.length; i++) {
    maxLodAbs = Math.max(maxLodAbs, Math.abs(decLodPos[i]));
  }
  // Also test Int16BufferAttribute (subclass of BufferAttribute) without truncating floats to ints.
  const tightI16 = new Int16Array(lsPos.count * 3);
  for (let i = 0; i < lsPos.count; i++) {
    tightI16[i * 3] = Math.round(lsPos.getX(i) * 32767);
    tightI16[i * 3 + 1] = Math.round(lsPos.getY(i) * 32767);
    tightI16[i * 3 + 2] = Math.round(lsPos.getZ(i) * 32767);
  }
  const subLodGeo = new RawThree.BufferGeometry();
  subLodGeo.setAttribute('position', new RawThree.Int16BufferAttribute(tightI16, 3, true));
  subLodGeo.setIndex(lodSphere.getIndex()!);
  const decSub = decimateGeometry(subLodGeo, 0.5) as any;
  const decSubPos = decSub.attributes?.position?.array;
  const hasFractional = Array.from(decSubPos as Float32Array).some(
    (v) => Math.abs(v) > 0.05 && Math.abs(v - Math.round(v)) > 0.05,
  );
  // Trigger actual adaptive subdivision on a quantized unpatched Three.js BufferGeometry
  // (verifies P1: setIndex receives a real BufferAttribute with Uint16Array/Uint32Array, not raw array).
  const subTestGeo = makeQuantizedBoxMesh('QSubBox', 1.5, 1.5, 1.5, 0, 0, 0, false).object3d.geometry;
  const subMat = new Float32Array([1.5, 0, 0, 0, 0, 1.5, 0, 0, 0, 0, 1.5, 0, 0, 0, 0, 1]);
  const didSub = aoExt.subdivideGeometryAdaptive(subTestGeo, subMat, 1.0, 1, 2000);
  const subIdx = subTestGeo.getIndex();
  const subPos = subTestGeo.getAttribute('position');
  check(
    didSub === true &&
      subPos?.array instanceof Float32Array &&
      subIdx?.isBufferAttribute === true &&
      (subIdx.array instanceof Uint16Array || subIdx.array instanceof Uint32Array),
    'ao-baker subdivideGeometryAdaptive emits Float32 positions and a real integer index BufferAttribute',
  );

  // Also test Float32BufferAttribute + 2-level typed subclass on decimateGeometry (P1 regression:
  // index buffer MUST stay Uint16Array/Uint32Array, NEVER converted to Float32Array!).
  class SubInt16Attr extends RawThree.Int16BufferAttribute {}
  const f32Dec = decimateGeometry(new RawThree.SphereGeometry(1, 10, 8), 0.5) as any;
  const twoLvlGeo = new RawThree.BufferGeometry();
  twoLvlGeo.setAttribute('position', new SubInt16Attr(tightI16, 3, true));
  twoLvlGeo.setIndex(lodSphere.getIndex()!);
  const twoLvlDec = decimateGeometry(twoLvlGeo, 0.5) as any;
  check(
    (f32Dec.index?.array instanceof Uint16Array || f32Dec.index?.array instanceof Uint32Array) &&
      twoLvlDec.attributes?.position?.array instanceof Float32Array &&
      (twoLvlDec.index?.array instanceof Uint16Array || twoLvlDec.index?.array instanceof Uint32Array),
    'lod.ts decimateGeometry resolves root BufferAttribute (keeps integer index on Float32BufferAttribute and Float32 pos on 2-level Int16 subclass)',
  );

  // Empty index attribute stays empty (not treated as unindexed) and plain Array is trimmed.
  const emptyIdx = decodeIndexAttribute({array: new Uint16Array(0), count: 0});
  const trimmedArrIdx = decodeIndexAttribute({array: [0, 1, 2, 9, 9], count: 3});
  check(
    emptyIdx !== null &&
      emptyIdx.length === 0 &&
      trimmedArrIdx !== null &&
      trimmedArrIdx.length === 3 &&
      trimmedArrIdx[2] === 2,
    'decodeIndexAttribute preserves empty index buffers and trims oversized plain arrays',
  );

  check(
    decLodPos instanceof Float32Array &&
      maxLodAbs > 0.5 &&
      maxLodAbs <= 1.01 &&
      decSubPos instanceof Float32Array &&
      hasFractional,
    `lod.ts decimateGeometry outputs metric Float32Array for quantized Interleaved & Int16BufferAttribute (maxAbs=${maxLodAbs.toFixed(3)})`,
  );
}

// ── Keyboard Turning (`arrow-keys`), `turn-speed`, `keyBindings`, Input Hygiene & Focused Element Yield ──
{
  const floorGeom = new THREE.BoxGeometry(20, 0.1, 20);
  const floorMesh = makeGpuMesh('Floor', floorGeom, {ty: -0.05});
  const {host, viewer, events} = makeMockHost(
    {navigation: 'walkthrough', 'camera-start': '0 0 0 0 0'},
    [floorMesh],
    10,
  );
  walkthroughPlugin.onElementConnected!(host);
  walkthroughPlugin.onLoadModel!(viewer);
  const ctrl = host.walkthroughController!;

  const makeKeyEv = (
    code: string,
    opts: {
      key?: string;
      altKey?: boolean;
      ctrlKey?: boolean;
      metaKey?: boolean;
      shiftKey?: boolean;
      repeat?: boolean;
      isComposing?: boolean;
      defaultPrevented?: boolean;
      target?: any;
    } = {},
  ) => {
    const ev: any = {
      code,
      key: opts.key ?? code,
      altKey: Boolean(opts.altKey),
      ctrlKey: Boolean(opts.ctrlKey),
      metaKey: Boolean(opts.metaKey),
      shiftKey: Boolean(opts.shiftKey),
      repeat: Boolean(opts.repeat),
      isComposing: Boolean(opts.isComposing),
      defaultPrevented: Boolean(opts.defaultPrevented),
      target: opts.target ?? null,
      preventDefault() {
        ev.defaultPrevented = true;
      },
    };
    return ev;
  };
  const fireDown = (code: string, opts?: Parameters<typeof makeKeyEv>[1]) => {
    const ev = makeKeyEv(code, opts);
    (ctrl as any).onKeyDown(ev);
    return ev;
  };
  const fireUp = (code: string, opts?: Parameters<typeof makeKeyEv>[1]) => {
    const ev = makeKeyEv(code, opts);
    (ctrl as any).onKeyUp(ev);
    return ev;
  };

  // 1. Default arrow-keys="turn" & turn-speed=85 deg/s
  check(
    host.getArrowKeys!() === 'turn' && host.getTurnSpeed!() === 85,
    'Default arrow-keys is "turn" and default turn-speed is 85 deg/s',
  );
  const evArrowL = fireDown('ArrowLeft');
  check(evArrowL.defaultPrevented === true, 'Bound ArrowLeft calls preventDefault in walk mode');
  walkthroughPlugin.onUpdate!(viewer, 0.1);
  walkthroughPlugin.onUpdate!(viewer, 0.1);
  fireUp('ArrowLeft');
  let p = ctrl.getPose();
  check(
    Math.abs(p.yawDeg - 17) < 0.05 && Math.abs(p.position[0]) < 1e-4 && Math.abs(p.position[2]) < 1e-4,
    `ArrowLeft in default "turn" mode turns yaw CCW (+17 deg in 0.2s @ 85 deg/s) without strafing (yaw=${p.yawDeg.toFixed(2)}, x=${p.position[0].toFixed(4)})`,
  );

  fireDown('ArrowRight');
  walkthroughPlugin.onUpdate!(viewer, 0.1);
  walkthroughPlugin.onUpdate!(viewer, 0.1);
  fireUp('ArrowRight');
  p = ctrl.getPose();
  check(
    Math.abs(p.yawDeg) < 0.05,
    `ArrowRight turns yaw CW back to ~0 deg (yaw=${p.yawDeg.toFixed(2)})`,
  );

  // ArrowUp / ArrowDown still move forward / backward in "turn" mode
  fireDown('ArrowUp');
  for (let i = 0; i < 10; i++) walkthroughPlugin.onUpdate!(viewer, 0.05);
  fireUp('ArrowUp');
  p = ctrl.getPose();
  check(
    p.position[2] < -0.25 && Math.abs(p.yawDeg) < 0.05,
    `ArrowUp moves forward along -Z in "turn" mode (z=${p.position[2].toFixed(3)})`,
  );

  // Alt + ArrowLeft strafes left without turning; releasing Alt while holding ArrowLeft transitions smoothly to turn!
  ctrl.teleportTo(0, 0, 0, 0, 0);
  fireDown('AltLeft', {altKey: true});
  const evAltArrowL = fireDown('ArrowLeft', {altKey: true});
  check(evAltArrowL.defaultPrevented === true, 'Alt+ArrowLeft in "turn" mode calls preventDefault');
  for (let i = 0; i < 10; i++) walkthroughPlugin.onUpdate!(viewer, 0.05);
  p = ctrl.getPose();
  const xAfterAltStrafe = p.position[0];
  check(
    xAfterAltStrafe < -0.2 && Math.abs(p.yawDeg) < 0.05,
    `Alt+ArrowLeft strafes left (-X) without turning yaw (x=${xAfterAltStrafe.toFixed(3)}, yaw=${p.yawDeg.toFixed(2)})`,
  );
  // Release Alt BEFORE releasing ArrowLeft -> must smoothly switch to turning left!
  fireUp('AltLeft', {altKey: false});
  walkthroughPlugin.onUpdate!(viewer, 0.1);
  walkthroughPlugin.onUpdate!(viewer, 0.1);
  fireUp('ArrowLeft');
  p = ctrl.getPose();
  check(
    Math.abs(p.yawDeg - 17) < 0.1,
    `Releasing Alt before ArrowLeft smoothly transitions from strafe to turn (yaw=${p.yawDeg.toFixed(2)})`,
  );

  // Alt + ArrowUp / PageUp / PageDown pitch at 0.75 * turnSpeedDeg clamped to [-85, +85]; Home levels pitch to 0
  ctrl.teleportTo(0, 0, 0, 0, 0);
  fireDown('AltLeft', {altKey: true});
  fireDown('ArrowUp', {altKey: true});
  walkthroughPlugin.onUpdate!(viewer, 0.1);
  walkthroughPlugin.onUpdate!(viewer, 0.1);
  fireUp('ArrowUp', {altKey: true});
  fireUp('AltLeft', {altKey: false});
  p = ctrl.getPose();
  check(
    Math.abs(p.pitchDeg - 85 * 0.75 * 0.2) < 0.1 && Math.abs(p.position[2]) < 1e-4,
    `Alt+ArrowUp pitches up at 0.75*turnSpeed without moving forward (pitch=${p.pitchDeg.toFixed(2)}, z=${p.position[2].toFixed(4)})`,
  );

  // Clamp pitch at +85 and -85 via PageUp / PageDown
  fireDown('PageUp');
  for (let i = 0; i < 30; i++) walkthroughPlugin.onUpdate!(viewer, 0.1);
  fireUp('PageUp');
  check(ctrl.getPose().pitchDeg === 85, `PageUp clamps pitch at +85 deg (got ${ctrl.getPose().pitchDeg})`);
  fireDown('PageDown');
  for (let i = 0; i < 60; i++) walkthroughPlugin.onUpdate!(viewer, 0.1);
  fireUp('PageDown');
  check(ctrl.getPose().pitchDeg === -85, `PageDown clamps pitch at -85 deg (got ${ctrl.getPose().pitchDeg})`);
  const evHome = fireDown('Home');
  fireUp('Home');
  check(
    evHome.defaultPrevented === true && ctrl.getPose().pitchDeg === 0,
    `Home levels pitch back to 0 deg and prevents default (pitch=${ctrl.getPose().pitchDeg})`,
  );

  // 2. arrow-keys="look" (twin-stick: WASD moves, Arrows yaw+pitch)
  host.setArrowKeys!('look');
  ctrl.teleportTo(0, 0, 0, 0, 0);
  fireDown('ArrowUp');
  fireDown('ArrowLeft');
  walkthroughPlugin.onUpdate!(viewer, 0.1);
  fireUp('ArrowUp');
  fireUp('ArrowLeft');
  p = ctrl.getPose();
  check(
    Math.abs(p.yawDeg - 8.5) < 0.05 &&
      Math.abs(p.pitchDeg - 85 * 0.75 * 0.1) < 0.05 &&
      Math.abs(p.position[2]) < 1e-4,
    `arrow-keys="look" yaws & pitches with Arrow keys without moving (yaw=${p.yawDeg.toFixed(2)}, pitch=${p.pitchDeg.toFixed(2)})`,
  );

  // 3. arrow-keys="strafe" (legacy: Arrows duplicate WASD, PageUp/PageDown/Home still pitch/level)
  host.setArrowKeys!('strafe');
  ctrl.teleportTo(0, 0, 0, 0, 0);
  fireDown('ArrowLeft');
  for (let i = 0; i < 10; i++) walkthroughPlugin.onUpdate!(viewer, 0.05);
  fireUp('ArrowLeft');
  p = ctrl.getPose();
  check(
    p.position[0] < -0.2 && Math.abs(p.yawDeg) < 0.05,
    `arrow-keys="strafe" strafes with ArrowLeft without yaw rotation (x=${p.position[0].toFixed(3)}, yaw=${p.yawDeg.toFixed(2)})`,
  );

  // 4. turn-speed clamping [15, 360] & rate integration
  host.setArrowKeys!('turn');
  host.setTurnSpeed!(5);
  check(host.getTurnSpeed!() === 15, 'setTurnSpeed clamps lower bound to 15 deg/s');
  host.setTurnSpeed!(999);
  check(host.getTurnSpeed!() === 360, 'setTurnSpeed clamps upper bound to 360 deg/s');
  host.setTurnSpeed!(180);
  ctrl.teleportTo(0, 0, 0, 0, 0);
  fireDown('ArrowLeft');
  walkthroughPlugin.onUpdate!(viewer, 0.1);
  fireUp('ArrowLeft');
  check(
    Math.abs(ctrl.getPose().yawDeg - 18) < 0.05,
    `setTurnSpeed(180) turns +18 deg in 0.1s (yaw=${ctrl.getPose().yawDeg.toFixed(2)})`,
  );
  host.setTurnSpeed!(85);

  // 5. Turning cancels bookmarkTransition, while click-to-glide continues smoothly!
  host.setBookmarks!([{name: 'Far', position: [6, 0, 0], yawDeg: 90, pitchDeg: 10}]);
  ctrl.teleportTo(0, 0, 0, 0, 0);
  host.goToBookmark!('Far', {duration: 1.0});
  walkthroughPlugin.onUpdate!(viewer, 0.1);
  check((ctrl as any).bookmarkTransition !== null, 'Bookmark transition active before keyboard turn');
  fireDown('ArrowLeft');
  walkthroughPlugin.onUpdate!(viewer, 0.1);
  fireUp('ArrowLeft');
  check(
    (ctrl as any).bookmarkTransition === null,
    'Keyboard turning cancels active bookmarkTransition',
  );

  // Start click-to-glide (direct state mirror of floor click) and turn mid-glide!
  ctrl.teleportTo(0, 0, 0, 0, 0);
  (ctrl as any).glide = {from: [0, 0, 0], to: [0, 0, -4], elapsed: 0, duration: 0.4};
  fireDown('ArrowLeft');
  walkthroughPlugin.onUpdate!(viewer, 0.1);
  walkthroughPlugin.onUpdate!(viewer, 0.1);
  fireUp('ArrowLeft');
  p = ctrl.getPose();
  check(
    (ctrl as any).glide !== null && p.position[2] < -1.5 && Math.abs(p.yawDeg - 17) < 0.1,
    `Keyboard turning lets click-to-glide continue mid-glide (z=${p.position[2].toFixed(2)}, yaw=${p.yawDeg.toFixed(2)})`,
  );
  (ctrl as any).glide = null;

  // 6. Configurable keyBindings: partial override, preset switching preserves custom overrides,
  //    [] disables + stops preventDefault, null resets, getKeyBindings returns defensive copy.
  host.setKeyBindings!({
    turnLeft: ['KeyQ'],
    turnRight: ['KeyE'],
    jump: [],
    flyUp: [],
    crouchHold: ['KeyV'],
  });
  const kbSnap = host.getKeyBindings!();
  check(
    kbSnap.turnLeft.join(',') === 'KeyQ' &&
      kbSnap.turnRight.join(',') === 'KeyE' &&
      kbSnap.jump.length === 0 &&
      kbSnap.forward.join(',') === 'KeyW,ArrowUp',
    'setKeyBindings merges partial overrides on top of active arrow-keys preset',
  );
  // Mutating returned defensive copy must not corrupt controller bindings!
  kbSnap.forward.push('KeyZ');
  check(
    !host.getKeyBindings!().forward.includes('KeyZ'),
    'getKeyBindings() returns defensive copy',
  );
  // Space is disabled for both jump and flyUp -> must NOT jump or call preventDefault!
  ctrl.teleportTo(0, 0, 0, 0, 0);
  const evSpaceUnbound = fireDown('Space');
  fireUp('Space');
  check(
    evSpaceUnbound.defaultPrevented === false && ctrl.getPose().grounded === true,
    'Disabled Space (jump: [], flyUp: []) does not jump or call preventDefault()',
  );
  // Switching arrow-keys mode updates non-overridden defaults while preserving explicit custom overrides!
  host.setArrowKeys!('look');
  const kbAfterSwitch = host.getKeyBindings!();
  check(
    kbAfterSwitch.forward.join(',') === 'KeyW' &&
      kbAfterSwitch.lookUp.join(',') === 'ArrowUp,PageUp' &&
      kbAfterSwitch.turnLeft.join(',') === 'KeyQ' &&
      kbAfterSwitch.jump.length === 0,
    'Switching arrow-keys mode updates preset defaults while preserving explicit custom overrides',
  );
  // Remapped crouchHold (KeyV) works independently of crouch toggle (KeyC)
  fireDown('KeyV');
  walkthroughPlugin.onUpdate!(viewer, 0.1);
  check(ctrl.getPose().crouching === true, 'Remapped crouchHold (KeyV) holds crouch');
  fireUp('KeyV');
  walkthroughPlugin.onUpdate!(viewer, 0.1);
  check(ctrl.getPose().crouching === false, 'Releasing remapped crouchHold stands back up');
  // null resets all custom overrides to active preset defaults
  host.setKeyBindings!(null);
  host.setArrowKeys!('turn');
  check(
    host.getKeyBindings!().turnLeft.join(',') === 'ArrowLeft' &&
      host.getKeyBindings!().jump.join(',') === 'Space',
    'setKeyBindings(null) resets all custom overrides to active preset defaults',
  );

  // 7. Web input hygiene: defaultPrevented, metaKey, ctrlKey, repeat, form elements, blur
  ctrl.teleportTo(0, 0, 0, 0, 0);
  const evPrePrevented = fireDown('ArrowLeft', {defaultPrevented: true});
  walkthroughPlugin.onUpdate!(viewer, 0.1);
  check(
    evPrePrevented.defaultPrevented === true && Math.abs(ctrl.getPose().yawDeg) < 1e-4,
    'WalkthroughController.onKeyDown respects e.defaultPrevented',
  );
  fireDown('KeyF', {metaKey: true});
  fireDown('KeyF', {ctrlKey: true});
  fireDown('KeyF', {key: 'f'});
  check(ctrl.getMode() === 'walkthrough', 'Cmd+F, Ctrl+F, and bare F never toggle flight mode');
  fireDown('KeyF', {key: 'F', shiftKey: true});
  check(ctrl.getMode() === 'fly', 'Shift+F toggles flight mode on');
  fireDown('KeyF', {key: 'F', shiftKey: true});
  check(ctrl.getMode() === 'walkthrough', 'Shift+F toggles flight mode back off');
  fireDown('KeyC', {ctrlKey: true});
  check(!ctrl.getPose().crouching, 'Ctrl+C never toggles crouch');
  fireDown('ControlLeft', {ctrlKey: true});
  walkthroughPlugin.onUpdate!(viewer, 0.05);
  check(ctrl.getPose().crouching === true, 'Bare ControlLeft (bound to crouchHold) still activates crouchHold');
  fireUp('ControlLeft', {ctrlKey: false});
  walkthroughPlugin.onUpdate!(viewer, 0.05);

  // Ignore repeat on discrete toggle (Shift+F)
  fireDown('KeyF', {shiftKey: true, repeat: true});
  check(ctrl.getMode() === 'walkthrough', 'e.repeat ignored on discrete flyToggle');
  // Form elements (INPUT, TEXTAREA, SELECT, contentEditable) ignored
  for (const tgt of [
    {tagName: 'INPUT'},
    {tagName: 'TEXTAREA'},
    {tagName: 'SELECT'},
    {tagName: 'DIV', isContentEditable: true},
  ]) {
    fireDown('KeyF', {shiftKey: true, target: tgt});
  }
  check(ctrl.getMode() === 'walkthrough', 'INPUT/TEXTAREA/SELECT/contentEditable targets are ignored');

  // Blur clears held keys + Alt state
  fireDown('AltLeft', {altKey: true});
  fireDown('ArrowLeft', {altKey: true});
  (ctrl as any).onBlur();
  walkthroughPlugin.onUpdate!(viewer, 0.1);
  check(
    (ctrl as any).keys.size === 0 && (ctrl as any).altEventHeld === false,
    'Window blur clears held keys and Alt modifier state',
  );

  // 8. Live attribute sync via MutationObserver (changedAttrs) never resets mode or pose; malformed JSON ignored
  ctrl.teleportTo(3, 0, -4, 25, 0);
  const navEventsBefore = events.filter((e) => e.type === 'navigation-change').length;
  host.setAttribute!('arrow-keys', 'look');
  host.setAttribute!('turn-speed', '120deg/s');
  host.setAttribute!('key-bindings', '{"jump":[],"turnLeft":["KeyJ"]}');
  (ctrl as any).syncFromAttributes(true, new Set(['arrow-keys', 'turn-speed', 'key-bindings']));
  p = ctrl.getPose();
  check(
    ctrl.getMode() === 'walkthrough' &&
      events.filter((e) => e.type === 'navigation-change').length === navEventsBefore &&
      Math.abs(p.position[0] - 3) < 1e-6 &&
      Math.abs(p.position[2] + 4) < 1e-6 &&
      host.getArrowKeys!() === 'look' &&
      host.getTurnSpeed!() === 120 &&
      host.getKeyBindings!().turnLeft.join(',') === 'KeyJ' &&
      host.getKeyBindings!().jump.length === 0,
    'Live MutationObserver sync of arrow-keys/turn-speed/key-bindings preserves Walk mode and foot position',
  );
  // Malformed JSON in key-bindings attribute is silently ignored (never throws)
  host.setAttribute!('key-bindings', '{not valid json');
  (ctrl as any).syncFromAttributes(true, new Set(['key-bindings']));
  check(
    host.getKeyBindings!().turnLeft.join(',') === 'KeyJ',
    'Malformed JSON in key-bindings attribute is silently ignored without throwing or wiping bindings',
  );
  // Removing key-bindings attribute resets custom bindings back to active preset defaults
  host.removeAttribute!('key-bindings');
  (ctrl as any).syncFromAttributes(true, new Set(['key-bindings']));
  check(
    host.getKeyBindings!().turnLeft.join(',') === 'ArrowLeft' &&
      host.getKeyBindings!().jump.join(',') === 'Space',
    'Removing key-bindings attribute resets custom bindings to active preset defaults',
  );
  // 1-arg syncFromAttributes(true) without changedAttrs preserves imperative arrow-keys/turn-speed/key-bindings
  host.setArrowKeys!('turn');
  host.setTurnSpeed!(140);
  host.setKeyBindings!({turnLeft: ['KeyQ']});
  (ctrl as any).syncFromAttributes(true);
  check(
    host.getArrowKeys!() === 'turn' &&
      host.getTurnSpeed!() === 140 &&
      host.getKeyBindings!().turnLeft.join(',') === 'KeyQ',
    '1-arg syncFromAttributes(true) preserves imperative setArrowKeys/setTurnSpeed/setKeyBindings',
  );
  host.setKeyBindings!(null);
  host.setTurnSpeed!(85);

  // P1-1: Tightened e.ctrlKey guard (Ctrl+Q in Fly mode & Ctrl+X when crouchHold=['KeyX'] are ignored)
  host.setFlightMode!(true);
  ctrl.teleportTo(0, 2, 0, 0, 0);
  fireDown('KeyQ', {ctrlKey: true});
  walkthroughPlugin.onUpdate!(viewer, 0.1);
  fireUp('KeyQ', {ctrlKey: false});
  check(
    Math.abs(ctrl.getPose().position[1] - 2) < 1e-4,
    'Ctrl+Q in Fly mode is ignored (never hijacks browser quit shortcut)',
  );
  host.setFlightMode!(false);
  host.setKeyBindings!({crouchHold: ['KeyX']});
  fireDown('KeyX', {ctrlKey: true});
  walkthroughPlugin.onUpdate!(viewer, 0.1);
  fireUp('KeyX', {ctrlKey: false});
  check(
    ctrl.getPose().crouching === false,
    'Ctrl+X when crouchHold=["KeyX"] is ignored (only bare ControlLeft/ControlRight pass ctrlKey guard)',
  );

  // P1-2: Mode-scoped preventDefault — jump: [] alone stops preventDefault on Space in Walk mode,
  // while Space still prevents & executes flyUp in Fly mode!
  host.setKeyBindings!({jump: []});
  ctrl.teleportTo(0, 0, 0, 0, 0);
  walkthroughPlugin.onUpdate!(viewer, 0.05);
  const evSpaceWalk = fireDown('Space');
  fireUp('Space');
  check(
    evSpaceWalk.defaultPrevented === false && ctrl.getPose().grounded === true,
    'setKeyBindings({jump: []}) alone stops preventDefault() on Space in Walk mode',
  );
  host.setFlightMode!(true);
  ctrl.teleportTo(0, 2, 0, 0, 0);
  const evSpaceFly = fireDown('Space');
  for (let i = 0; i < 6; i++) walkthroughPlugin.onUpdate!(viewer, 0.05);
  fireUp('Space');
  check(
    evSpaceFly.defaultPrevented === true && ctrl.getPose().position[1] > 2.1,
    `setKeyBindings({jump: []}) still prevents & flies up on Space in Fly mode (y=${ctrl.getPose().position[1].toFixed(2)})`,
  );
  host.setFlightMode!(false);
  host.setKeyBindings!(null);

  // P2-6: e.isComposing ignored, and Alt+discrete menu accelerators (Alt+F/Alt+C/Alt+Home) ignored
  ctrl.teleportTo(0, 0, 0, 0, 20);
  fireDown('KeyF', {isComposing: true});
  fireDown('KeyF', {altKey: true});
  fireDown('KeyC', {altKey: true});
  const evAltHome = fireDown('Home', {altKey: true});
  check(
    ctrl.getMode() === 'walkthrough' &&
      !ctrl.getPose().crouching &&
      ctrl.getPose().pitchDeg === 20 &&
      evAltHome.defaultPrevented === false,
    'e.isComposing and Alt+F/Alt+C/Alt+Home menu accelerators are ignored',
  );

  // P2-8: Host-forwarded levelPitch()
  host.levelPitch!();
  check(ctrl.getPose().pitchDeg === 0, 'host.levelPitch() levels pitch to 0 deg');

  // P2-9: Explicitly emptied destination action in ALT_TURN_REMAP (strafeLeft: []) prevents Alt+ArrowLeft strafe
  host.setArrowKeys!('turn');
  host.setKeyBindings!({strafeLeft: []});
  ctrl.teleportTo(0, 0, 0, 0, 0);
  fireDown('AltLeft', {altKey: true});
  fireDown('ArrowLeft', {altKey: true});
  for (let i = 0; i < 8; i++) walkthroughPlugin.onUpdate!(viewer, 0.05);
  fireUp('ArrowLeft', {altKey: true});
  fireUp('AltLeft', {altKey: false});
  check(
    Math.abs(ctrl.getPose().position[0]) < 1e-4,
    `Explicitly emptied strafeLeft: [] blocks Alt+ArrowLeft strafe remap (x=${ctrl.getPose().position[0].toFixed(4)})`,
  );
  host.setKeyBindings!(null);

  // 9. Focused <three-live navigation="walkthrough" camera-controls> yields ArrowLeft from
  //    ThreeLiveElement.handleKeyDown to WalkthroughController (never orbits or swallows via defaultPrevented)!
  let nudgeCount = 0;
  const focusedEl = Object.create(ThreeLiveElement.prototype);
  let focusedInteractive = true;
  const focusedAttrs = new Map<string, string>([
    ['navigation', 'walkthrough'],
    ['camera-controls', ''],
    ['camera-start', '0 0 0 0 0'],
  ]);
  const focusedViewer: any = {
    container: focusedEl,
    canvas: {addEventListener() {}, removeEventListener() {}},
    meshes: [floorMesh],
    bounds: {center: [0, 1, 0], min: [-10, 0, -10], max: [10, 3, 10], radius: 10},
    isInteractive: () => focusedInteractive,
    setInteractive: (v: boolean) => {
      focusedInteractive = Boolean(v);
    },
    getFieldOfView: () => 45,
    setFieldOfView: () => {},
    setTarget: () => {},
    setCamera: () => {},
    jumpCameraToGoal: () => {},
    getCameraOrbit: () => ({theta: 0, phi: Math.PI / 2, radius: 3}),
    nudgeCamera: () => {
      nudgeCount++;
    },
  };
  focusedEl.viewer = focusedViewer;
  focusedEl.isRevealed = true;
  focusedEl.getAttribute = (k: string) => focusedAttrs.get(k) ?? null;
  focusedEl.hasAttribute = (k: string) => focusedAttrs.has(k);
  focusedEl.setAttribute = (k: string, v: string) => focusedAttrs.set(k, v);
  focusedEl.addEventListener = () => {};
  focusedEl.removeEventListener = () => {};
  focusedEl.dispatchEvent = () => true;
  focusedEl.contains = () => false;
  walkthroughPlugin.onElementConnected!(focusedEl);
  walkthroughPlugin.onLoadModel!(focusedViewer);
  const focusedCtrl = focusedEl.walkthroughController!;
  const focusedArrowEv = makeKeyEv('ArrowLeft', {key: 'ArrowLeft', target: focusedEl});
  // Simulate element-level capture/bubble firing BEFORE window listener
  (ThreeLiveElement.prototype as any).handleKeyDown.call(focusedEl, focusedArrowEv);
  check(
    nudgeCount === 0 && focusedArrowEv.defaultPrevented === false,
    'Focused <three-live navigation="walkthrough" camera-controls> yields ArrowLeft in ThreeLiveElement.handleKeyDown without orbiting or calling preventDefault',
  );
  // Event then reaches window listener on WalkthroughController and turns yaw!
  (focusedCtrl as any).onKeyDown(focusedArrowEv);
  walkthroughPlugin.onUpdate!(focusedViewer, 0.1);
  (focusedCtrl as any).onKeyUp(focusedArrowEv);
  check(
    focusedArrowEv.defaultPrevented === true &&
      Math.abs(focusedCtrl.getPose().yawDeg - 8.5) < 0.05,
    `ArrowLeft from focused <three-live> turns walkthrough yaw cleanly (yaw=${focusedCtrl.getPose().yawDeg.toFixed(2)})`,
  );
  // Switching back to orbit restores ThreeLiveElement.handleKeyDown arrow orbiting!
  focusedEl.setNavigationMode!('orbit');
  const orbitArrowEv = makeKeyEv('ArrowLeft', {key: 'ArrowLeft', target: focusedEl});
  (ThreeLiveElement.prototype as any).handleKeyDown.call(focusedEl, orbitArrowEv);
  check(
    nudgeCount === 1 && orbitArrowEv.defaultPrevented === true,
    'Returning to orbit restores ThreeLiveElement.handleKeyDown arrow-key orbiting',
  );

  // Open modal dialog suppression: visible <dialog open>/[role="dialog"] blocks Space/C/F/P/W
  // (no jump/crouch/fly/pointerLock/preventDefault), while hidden [role="dialog"] (display:none) does NOT.
  focusedEl.setNavigationMode!('walkthrough');
  const origModalDoc = (globalThis as any).document;
  let mockDialogs: any[] = [];
  let pointerLockCalls = 0;
  focusedViewer.canvas = {
    requestPointerLock: () => {
      pointerLockCalls++;
    },
  };
  (globalThis as any).document = {
    querySelectorAll: (sel: string) => (sel.includes('dialog') ? mockDialogs : []),
    exitPointerLock: () => {},
  };
  try {
    // 1. Visible open <dialog> suppresses Space, C, F, P, and W without preventDefault
    mockDialogs = [{tagName: 'DIALOG', style: {}, hasAttribute: () => false}];
    const spaceEv = makeKeyEv('Space', {key: ' ', target: {tagName: 'BUTTON'}});
    const crouchEv = makeKeyEv('KeyC', {key: 'c', target: {tagName: 'BUTTON'}});
    const flyEv = makeKeyEv('KeyF', {key: 'F', shiftKey: true, target: {tagName: 'BUTTON'}});
    const lockEv = makeKeyEv('KeyP', {key: 'p', target: {tagName: 'BUTTON'}});
    const walkEv = makeKeyEv('KeyW', {key: 'w', target: {tagName: 'BUTTON'}});
    (focusedCtrl as any).onKeyDown(spaceEv);
    (focusedCtrl as any).onKeyDown(crouchEv);
    (focusedCtrl as any).onKeyDown(flyEv);
    (focusedCtrl as any).onKeyDown(lockEv);
    (focusedCtrl as any).onKeyDown(walkEv);
    check(
      spaceEv.defaultPrevented === false &&
        focusedCtrl.getPose().flying === false &&
        focusedCtrl.getPose().crouching === false &&
        pointerLockCalls === 0 &&
        (focusedCtrl as any).keys.size === 0,
      'Visible open modal dialog suppresses Walkthrough Space/C/F/P/W without preventDefault',
    );

    // 2. Always-mounted hidden dialog (display: none) does NOT block Walkthrough keys
    mockDialogs = [{tagName: 'DIV', style: {display: 'none'}, hasAttribute: () => false}];
    const flyEv2 = makeKeyEv('KeyF', {key: 'F', shiftKey: true, target: {tagName: 'BODY'}});
    (focusedCtrl as any).onKeyDown(flyEv2);
    check(
      focusedCtrl.getPose().flying === true,
      'Hidden display:none [role="dialog"] does not block Walkthrough keys',
    );
    focusedCtrl.setFlightMode(false);
  } finally {
    if (origModalDoc === undefined) delete (globalThis as any).document;
    else (globalThis as any).document = origModalDoc;
  }

  walkthroughPlugin.onElementDisconnected!(focusedEl);
  walkthroughPlugin.onElementDisconnected!(host);
}

// ── PR C (P1a): Walk-mode hover ring & click-to-glide walkable/navigable filtering ──
{
  const floor = makeGpuMesh('Floor', new THREE.BoxGeometry(10, 0.2, 10), {
    ty: -0.1,
    extras: {walkable: true},
  });
  const ramp = makeGpuMesh('Ramp', new THREE.BoxGeometry(2, 0.2, 2), {
    tx: 2,
    ty: 0.2,
    extras: {xr: {navigable: 'walkable'}},
  });
  const desk = makeGpuMesh('Desk', new THREE.BoxGeometry(1.4, 0.75, 0.8), {
    tx: -2,
    ty: 0.375,
  });
  const blocked = makeGpuMesh('BlockedMat', new THREE.BoxGeometry(2, 0.1, 2), {
    tz: -3,
    ty: 0.05,
    extras: {xr: {navigable: 'blocked'}},
  });
  const scFloor: any = makeGpuMesh('SceneCoreFloor', new THREE.BoxGeometry(2, 0.2, 2), {
    tx: 4,
    ty: -0.1,
  });
  scFloor.nodeIndex = 4;
  const door: any = makeGpuMesh('FrontDoor', new THREE.BoxGeometry(1, 2.1, 0.1), {
    tz: -1.5,
    ty: 1.05,
    extras: {xr: {interact: 'door'}},
  });
  door.nodeIndex = 5;

  const {host, viewer, events} = makeMockHost(
    {navigation: 'walkthrough', 'camera-start': '0 0 0'},
    [floor, ramp, desk, blocked, scFloor, door],
    8,
  );
  viewer.gltf = {
    nodes: [
      {name: 'Floor', extras: {walkable: true}},
      {name: 'Ramp', extras: {xr: {navigable: 'walkable'}}},
      {name: 'Desk'},
      {name: 'BlockedMat', extras: {xr: {navigable: 'blocked'}}},
      {
        name: 'SceneCoreFloor',
        extensions: {ANDROID_xr_scenecore: {navigable: {mode: 'walkable'}}},
      },
      {name: 'FrontDoor', extras: {xr: {interact: 'door'}}},
    ],
  };
  viewer.projectPointToScreen = (pt: [number, number, number]) => ({
    x: 320 + pt[0] * 20,
    y: 240 + pt[2] * 20,
    z: 0.5,
    visible: true,
  });
  let hoverEl: any = null;
  (host as any).appendChild = (el: any) => {
    if (el.getAttribute?.('data-tl-walkthrough-hover-ring') === '') hoverEl = el;
    return el;
  };
  const origDoc = (globalThis as any).document;
  const origRaf = (globalThis as any).requestAnimationFrame;
  const rafQueue: FrameRequestCallback[] = [];
  (globalThis as any).requestAnimationFrame = (cb: FrameRequestCallback) => {
    rafQueue.push(cb);
    return rafQueue.length;
  };
  (globalThis as any).document = {
    pointerLockElement: null,
    createElement: (tag: string) => {
      const attrs = new Map<string, string>();
      return {
        tagName: tag.toUpperCase(),
        style: {} as Record<string, string>,
        setAttribute: (k: string, v: string) => attrs.set(k, v),
        getAttribute: (k: string) => attrs.get(k) ?? null,
        remove: () => {},
      };
    },
  };
  try {
    check(
      sceneHasExplicitWalkable(viewer) === true &&
        resolveMeshNavHint(scFloor, viewer.gltf) === 'walkable' &&
        resolveMeshNavHint(desk, viewer.gltf) === undefined &&
        resolveMeshNavHint(blocked, viewer.gltf) === 'blocked',
      'resolveMeshNavHint & sceneHasExplicitWalkable resolve walkable, xr.navigable, and ANDROID_xr_scenecore.navigable',
    );
    check(
      isWalkableSurfaceForGlide({meshIndex: 0, normal: [0, 1, 0]}, floor, viewer) === true &&
        isWalkableSurfaceForGlide({meshIndex: 0, normal: [1, 0, 0]}, floor, viewer) === false &&
        isWalkableSurfaceForGlide({meshIndex: 1, normal: [0, 0.5, 0.866]}, ramp, viewer) === true &&
        isWalkableSurfaceForGlide({meshIndex: 2, normal: [0, 1, 0]}, desk, viewer) === false &&
        isWalkableSurfaceForGlide({meshIndex: 3, normal: [0, 1, 0]}, blocked, viewer) === false &&
        isWalkableSurfaceForGlide({meshIndex: 4, nodeIndex: 4, normal: [0, 1, 0]}, scFloor, viewer) === true,
      'isWalkableSurfaceForGlide accepts tagged floor/ramp/scenecore and rejects untagged desk, vertical face, and blocked surface',
    );

    walkthroughPlugin.onElementConnected!(host);
    walkthroughPlugin.onLoadModel!(viewer);
    const ctrl = host.walkthroughController!;
    const hoverAt = (hit: any) => {
      (ctrl as any).glideRing = null;
      viewer.setPickHit(hit);
      (ctrl as any).scheduleHoverRing({
        pointerType: 'mouse',
        clientX: 160,
        clientY: 160,
        target: viewer.canvas,
      });
      while (rafQueue.length > 0) rafQueue.shift()!(0);
    };
    const clickAt = (hit: any) => {
      (ctrl as any).glide = null;
      (ctrl as any).glideRing = null;
      viewer.setPickHit(hit);
      (ctrl as any).onPointerDown({
        pointerType: 'mouse',
        pointerId: 31,
        clientX: 160,
        clientY: 160,
        target: viewer.canvas,
      });
      (ctrl as any).onPointerUp({
        pointerType: 'mouse',
        pointerId: 31,
        clientX: 160,
        clientY: 160,
        target: viewer.canvas,
      });
    };

    // Hover + click over untagged Desk (ny = 1) must be REJECTED when scene has explicit walkable floor
    hoverAt({meshIndex: 2, meshName: 'Desk', nodeIndex: 2, hitPoint: [-2, 0.75, 0], normal: [0, 1, 0]});
    check(
      (ctrl as any).hoverPoint === null && (hoverEl === null || hoverEl.style.display === 'none'),
      'Hover ring stays hidden over untagged Desk (ny=1) in explicit-walkable scene',
    );
    clickAt({meshIndex: 2, meshName: 'Desk', nodeIndex: 2, hitPoint: [-2, 0.75, 0], normal: [0, 1, 0]});
    check(
      (ctrl as any).glide === null,
      'Click-to-glide rejects untagged Desk (ny=1) in explicit-walkable scene',
    );

    // Hover + click over tagged Floor (ny = 1) succeeds
    hoverAt({meshIndex: 0, meshName: 'Floor', nodeIndex: 0, hitPoint: [0, 0, -2], normal: [0, 1, 0]});
    check(
      (ctrl as any).hoverPoint !== null && hoverEl !== null && hoverEl.style.display === '',
      'Hover ring shows over explicit walkable Floor',
    );
    clickAt({meshIndex: 0, meshName: 'Floor', nodeIndex: 0, hitPoint: [0, 0, -2], normal: [0, 1, 0]});
    check((ctrl as any).glide !== null, 'Click-to-glide glides onto explicit walkable Floor');

    // Hover + click over explicit walkable Ramp (ny = 0.5) succeeds
    hoverAt({meshIndex: 1, meshName: 'Ramp', nodeIndex: 1, hitPoint: [2, 0.3, -1], normal: [0, 0.5, 0.866]});
    check(
      (ctrl as any).hoverPoint !== null && hoverEl.style.display === '',
      'Hover ring shows over explicit xr.navigable="walkable" Ramp (ny=0.5)',
    );
    clickAt({meshIndex: 1, meshName: 'Ramp', nodeIndex: 1, hitPoint: [2, 0.3, -1], normal: [0, 0.5, 0.866]});
    check((ctrl as any).glide !== null, 'Click-to-glide glides onto explicit walkable Ramp (ny=0.5)');

    // Clicking non-walkable interactive Door STILL fires interact and does NOT glide
    const beforeInteract = events.filter((e) => e.type === 'walkthrough-interact').length;
    clickAt({meshIndex: 5, meshName: 'FrontDoor', nodeIndex: 5, hitPoint: [0, 1.1, -1.5], normal: [0, 0, 1]});
    const afterInteract = events.filter((e) => e.type === 'walkthrough-interact').length;
    check(
      afterInteract === beforeInteract + 1 && (ctrl as any).glide === null,
      'Interactive non-walkable Door still dispatches interact before walkable glide filtering',
    );

    walkthroughPlugin.onElementDisconnected!(host);

    // Untagged scene: ny > 0.65 still glides/hovers, steep slope (ny = 0.5) rejected, navigable="blocked" rejected!
    const plainFloor = makeGpuMesh('PlainFloor', new THREE.BoxGeometry(10, 0.2, 10), {ty: -0.1});
    const blockedRug = makeGpuMesh('BlockedRug', new THREE.BoxGeometry(2, 0.05, 2), {
      tx: 2,
      ty: 0.025,
      extras: {xr: {navigable: 'blocked'}},
    });
    const untagged = makeMockHost(
      {navigation: 'walkthrough', 'camera-start': '0 0 0'},
      [plainFloor, blockedRug],
      6,
    );
    untagged.viewer.projectPointToScreen = viewer.projectPointToScreen;
    walkthroughPlugin.onElementConnected!(untagged.host);
    walkthroughPlugin.onLoadModel!(untagged.viewer);
    const uCtrl = untagged.host.walkthroughController!;
    check(
      sceneHasExplicitWalkable(untagged.viewer) === false,
      'sceneHasExplicitWalkable returns false for untagged scene',
    );
    // Blocked rug rejected even with ny = 1
    untagged.viewer.setPickHit({
      meshIndex: 1,
      meshName: 'BlockedRug',
      hitPoint: [2, 0.05, 0],
      normal: [0, 1, 0],
    });
    (uCtrl as any).onPointerDown({pointerType: 'mouse', pointerId: 40, clientX: 50, clientY: 50, target: untagged.viewer.canvas});
    (uCtrl as any).onPointerUp({pointerType: 'mouse', pointerId: 40, clientX: 50, clientY: 50, target: untagged.viewer.canvas});
    check(
      (uCtrl as any).glide === null,
      'Untagged scene still rejects navigable="blocked" surface on click-to-glide',
    );
    // Steep untagged surface (ny = 0.5 <= 0.65) rejected
    untagged.viewer.setPickHit({
      meshIndex: 0,
      meshName: 'PlainFloor',
      hitPoint: [0, 0, -2],
      normal: [0, 0.5, 0.866],
    });
    (uCtrl as any).onPointerDown({pointerType: 'mouse', pointerId: 41, clientX: 50, clientY: 50, target: untagged.viewer.canvas});
    (uCtrl as any).onPointerUp({pointerType: 'mouse', pointerId: 41, clientX: 50, clientY: 50, target: untagged.viewer.canvas});
    check(
      (uCtrl as any).glide === null,
      'Untagged scene rejects steep surface (ny=0.5 <= 0.65) on click-to-glide',
    );
    // Flat untagged floor (ny = 1 > 0.65) accepted
    untagged.viewer.setPickHit({
      meshIndex: 0,
      meshName: 'PlainFloor',
      hitPoint: [0, 0, -2],
      normal: [0, 1, 0],
    });
    (uCtrl as any).onPointerDown({pointerType: 'mouse', pointerId: 42, clientX: 50, clientY: 50, target: untagged.viewer.canvas});
    (uCtrl as any).onPointerUp({pointerType: 'mouse', pointerId: 42, clientX: 50, clientY: 50, target: untagged.viewer.canvas});
    check(
      (uCtrl as any).glide !== null,
      'Untagged scene continues to glide on flat floor (ny=1 > 0.65)',
    );
    walkthroughPlugin.onElementDisconnected!(untagged.host);
  } finally {
    if (origRaf === undefined) delete (globalThis as any).requestAnimationFrame;
    else (globalThis as any).requestAnimationFrame = origRaf;
    if (origDoc === undefined) delete (globalThis as any).document;
    else (globalThis as any).document = origDoc;
  }
}

// ── PR C (P1b): Single-row horizontally scrollable bookmarks-ui (17 rooms) ──
{
  const floor = makeGpuMesh('Floor', new THREE.BoxGeometry(20, 0.2, 20), {ty: -0.1});
  const {host, viewer} = makeMockHost(
    {navigation: 'walkthrough', 'bookmarks-ui': ''},
    [floor],
    10,
  );
  let barEl: any = null;
  let barRemoved = false;
  let scrollIntoViewCalled = false;
  const scrollToCalls: Array<any> = [];
  (host as any).appendChild = (el: any) => {
    if (el.getAttribute?.('data-tl-walkthrough-bookmarks') === '') barEl = el;
    return el;
  };
  const origDoc = (globalThis as any).document;
  (globalThis as any).document = {
    pointerLockElement: null,
    createElement: (tag: string) => {
      const attrs = new Map<string, string>();
      const children: any[] = [];
      const listeners = new Map<string, Set<Function>>();
      const el: any = {
        tagName: tag.toUpperCase(),
        style: {} as Record<string, string>,
        children,
        scrollWidth: 1600,
        clientWidth: 420,
        scrollLeft: 0,
        offsetLeft: 0,
        offsetWidth: 90,
        _listeners: listeners,
        get firstChild() {
          return children[0] ?? null;
        },
        appendChild: (c: any) => {
          c.offsetLeft = children.length * 96;
          children.push(c);
          return c;
        },
        removeChild: (c: any) => {
          const i = children.indexOf(c);
          if (i >= 0) children.splice(i, 1);
          return c;
        },
        setAttribute: (k: string, v: string) => attrs.set(k, v),
        getAttribute: (k: string) => attrs.get(k) ?? null,
        addEventListener: (type: string, fn: Function) => {
          if (!listeners.has(type)) listeners.set(type, new Set());
          listeners.get(type)!.add(fn);
        },
        removeEventListener: (type: string, fn: Function) => {
          listeners.get(type)?.delete(fn);
        },
        scrollTo: (opts: any) => {
          scrollToCalls.push(opts);
        },
        scrollIntoView: () => {
          scrollIntoViewCalled = true;
        },
        remove: () => {
          barRemoved = true;
        },
      };
      return el;
    },
  };
  try {
    walkthroughPlugin.onElementConnected!(host);
    walkthroughPlugin.onLoadModel!(viewer);
    const rooms = Array.from({length: 17}, (_, i) => ({
      name: `Room ${i + 1} Gallery Wing`,
      position: [i * 0.5, 0, 0] as [number, number, number],
      yaw: 0,
      pitch: 0,
    }));
    host.setBookmarks!(rooms);
    const barCss = String(barEl?.style?.cssText ?? '');
    check(
      barEl !== null &&
        barEl.children.length === 17 &&
        barCss.includes('flex-wrap:nowrap') &&
        !barCss.includes('flex-wrap:wrap') &&
        barCss.includes('justify-content:flex-start') &&
        barCss.includes('overflow-x:auto') &&
        barCss.includes('overflow-y:hidden') &&
        barCss.includes('scrollbar-width:none') &&
        barCss.includes('-webkit-overflow-scrolling:touch') &&
        barCss.includes('box-sizing:border-box') &&
        !barCss.includes('scroll-behavior:smooth'),
      'bookmarks-ui renders 17 rooms in a single-row horizontally scrollable strip with box-sizing:border-box and no scroll-behavior:smooth wheel stall',
    );
    const allPillsNoWrap = barEl.children.every((btn: any) => {
      const css = String(btn?.style?.cssText ?? '');
      return css.includes('flex:0 0 auto') && css.includes('white-space:nowrap');
    });
    check(
      allPillsNoWrap,
      'Every bookmark pill button sets flex:0 0 auto and white-space:nowrap',
    );

    // Wheel-to-horizontal-scroll translation on vertical wheel (pixel mode)
    const wheelListeners = Array.from(barEl._listeners.get('wheel') ?? []) as Function[];
    check(wheelListeners.length === 1, 'bookmarks-ui attaches exactly one wheel listener');
    let prevented = false;
    let stopped = false;
    wheelListeners[0]({
      deltaMode: 0,
      deltaX: 0,
      deltaY: 120,
      preventDefault: () => {
        prevented = true;
      },
      stopPropagation: () => {
        stopped = true;
      },
    });
    check(
      barEl.scrollLeft === 120 && prevented && stopped,
      `Vertical wheel deltaY scrolls bookmarks strip horizontally (scrollLeft=${barEl.scrollLeft}) and stops propagation`,
    );

    // Firefox DOM_DELTA_LINE (deltaMode === 1) scales by 33px per line
    wheelListeners[0]({
      deltaMode: 1,
      deltaX: 0,
      deltaY: 3,
      preventDefault: () => {},
      stopPropagation: () => {},
    });
    check(
      barEl.scrollLeft === 219,
      `Wheel deltaMode=1 (line) scales deltaY by 33px (scrollLeft=${barEl.scrollLeft})`,
    );

    // Horizontal wheel stops propagation without hijacking native horizontal scroll
    let horizPrevented = false;
    let horizStopped = false;
    wheelListeners[0]({
      deltaMode: 0,
      deltaX: 50,
      deltaY: 4,
      preventDefault: () => {
        horizPrevented = true;
      },
      stopPropagation: () => {
        horizStopped = true;
      },
    });
    check(
      barEl.scrollLeft === 219 && !horizPrevented && horizStopped,
      'Horizontal wheel stops propagation so orbit/walk wheel does not hijack horizontal scrolling',
    );

    // Selecting bookmark 12 centers via barEl.scrollTo({left, behavior: 'smooth'}) without calling outer scrollIntoView
    scrollToCalls.length = 0;
    scrollIntoViewCalled = false;
    host.goToBookmark!(12);
    const expectedLeft = 12 * 96 - (420 - 90) * 0.5;
    check(
      !scrollIntoViewCalled &&
        scrollToCalls.length === 1 &&
        scrollToCalls[0]?.left === expectedLeft &&
        scrollToCalls[0]?.behavior === 'smooth',
      `Activating bookmark 12 calls barEl.scrollTo({left: ${expectedLeft}, behavior: smooth}) without calling scrollIntoView`,
    );

    // Fallback when scrollTo is unavailable sets scrollLeft directly
    delete barEl.scrollTo;
    barEl.scrollLeft = 0;
    host.goToBookmark!(5);
    const expectedLeft5 = 5 * 96 - (420 - 90) * 0.5;
    check(
      !scrollIntoViewCalled && barEl.scrollLeft === expectedLeft5,
      `Fallback without scrollTo sets barEl.scrollLeft directly (${barEl.scrollLeft})`,
    );

    // Re-rendering does not duplicate the wheel listener, and disconnect removes it cleanly
    check(
      (barEl._listeners.get('wheel')?.size ?? 0) === 1,
      'Re-rendering bookmarks-ui keeps a single wheel listener',
    );
    walkthroughPlugin.onElementDisconnected!(host);
    check(
      barRemoved && (barEl._listeners.get('wheel')?.size ?? 0) === 0,
      'removeBookmarksUi detaches wheel listener and removes strip cleanly',
    );
  } finally {
    if (origDoc === undefined) delete (globalThis as any).document;
    else (globalThis as any).document = origDoc;
  }
}

// ── PR C audit regressions: P0-2 ancestor inheritance, P1-3 modelIndex>0, P1-4 cyclic/proto, P1-5 precedence ──
{
  // P0-2: Parent group with extras.xr.walkable=true inherited by untagged child floor mesh;
  // child override navigable='blocked' wins over parent.
  const childFloor: any = makeGpuMesh('ChildFloor', new THREE.BoxGeometry(6, 0.2, 6), {ty: -0.1});
  childFloor.nodeIndex = 1;
  const childBlocked: any = makeGpuMesh('ChildBlocked', new THREE.BoxGeometry(2, 0.2, 2), {tx: 4, ty: -0.1});
  childBlocked.nodeIndex = 2;
  const untaggedDesk: any = makeGpuMesh('UntaggedDesk', new THREE.BoxGeometry(1, 0.8, 1), {tx: -2, ty: 0.4});
  untaggedDesk.nodeIndex = 3;
  const ancViewer: any = {
    meshes: [childFloor, childBlocked, untaggedDesk],
    gltf: {
      nodes: [
        {name: 'FloorGroup', extras: {xr: {walkable: true}}, children: [1, 2]},
        {name: 'ChildFloor', mesh: 0},
        {name: 'ChildBlocked', mesh: 1, extras: {xr: {navigable: 'blocked'}}},
        {name: 'UntaggedDesk', mesh: 2},
      ],
      meshes: [{name: 'M0'}, {name: 'M1'}, {name: 'M2'}],
    },
  };
  check(
    sceneHasExplicitWalkable(ancViewer) === true &&
      resolveMeshNavHint(childFloor, ancViewer.gltf) === true &&
      resolveMeshNavHint(childBlocked, ancViewer.gltf) === 'blocked' &&
      resolveMeshNavHint(untaggedDesk, ancViewer.gltf) === undefined &&
      isWalkableSurfaceForGlide({meshIndex: 0, nodeIndex: 1, normal: [0, 1, 0]}, childFloor, ancViewer) === true &&
      isWalkableSurfaceForGlide({meshIndex: 1, nodeIndex: 2, normal: [0, 1, 0]}, childBlocked, ancViewer) === false &&
      isWalkableSurfaceForGlide({meshIndex: 2, nodeIndex: 3, normal: [0, 1, 0]}, untaggedDesk, ancViewer) === false,
    'P0-2: Child floor inherits parent group xr.walkable=true, child navigable=blocked wins, untagged desk rejected',
  );

  // P1-3: Multi-model (modelIndex > 0) hit must NOT index Model 0's gltf.nodes[0] or Model 0's meshObj!
  const extraHitUntagged = {
    modelIndex: 1,
    meshIndex: 0,
    nodeIndex: 0,
    normal: [0, 1, 0],
  };
  const extraHitWalkable = {
    modelIndex: 1,
    meshIndex: 0,
    nodeIndex: 0,
    normal: [0, 1, 0],
    extras: {walkable: true},
  };
  check(
    isWalkableSurfaceForGlide(extraHitUntagged, childFloor, ancViewer) === false &&
      isWalkableSurfaceForGlide(extraHitWalkable, childFloor, ancViewer) === true,
    'P1-3: Extra-model hit (modelIndex > 0) resolves from hit.extras without reading Model 0 gltf.nodes[0]',
  );

  // P1-4: Cyclic {mode: self} never stack-overflows, and Object.prototype pollution is ignored.
  const cyclic: any = {};
  cyclic.mode = cyclic;
  const cyclicMesh: any = {name: 'Cyclic', extras: {xr: {navigable: cyclic}}};
  (Object.prototype as any).walkable = true;
  (Object.prototype as any).mode = 'walkable';
  try {
    const cleanMesh: any = {name: 'Clean', extras: {}};
    check(
      resolveMeshNavHint(cyclicMesh) === undefined &&
        resolveMeshNavHint(cleanMesh) === undefined &&
        resolveMeshNavHint({name: 'Arr', extras: [true]}) === undefined,
      'P1-4: Cyclic {mode: self}, prototype-inherited walkable/mode, and array extras are safely ignored',
    );
  } finally {
    delete (Object.prototype as any).walkable;
    delete (Object.prototype as any).mode;
  }

  // P1-5: Canonical precedence + independent xr.walkthrough / top walkthrough + node SceneCore beats mesh.userData.
  const scBlockedMesh: any = {
    name: 'ScBlocked',
    nodeIndex: 0,
    userData: {walkable: true}, // copied from gltf.meshes[0].extras
  };
  const precGltf = {
    nodes: [
      {
        name: 'ScBlocked',
        mesh: 0,
        extensions: {ANDROID_xr_scenecore: {navigable: {mode: 'blocked'}}},
      },
      {
        name: 'SplitWalkthrough',
        mesh: 1,
        extras: {
          xr: {walkthrough: {noCollide: false}},
          walkthrough: {walkable: true},
        },
      },
      {
        name: 'PrecedenceNode',
        mesh: 0,
        extras: {
          walkable: false,
          xr: {walkable: true, navigable: 'walkable'},
        },
      },
    ],
    meshes: [{extras: {walkable: true}}, {}],
  };
  check(
    resolveMeshNavHint(scBlockedMesh, precGltf, 0) === 'blocked' &&
      resolveMeshNavHint({name: 'SplitWalkthrough', nodeIndex: 1}, precGltf, 1) === true &&
      resolveMeshNavHint({name: 'PrecedenceNode', nodeIndex: 2}, precGltf, 2) === false,
    'P1-5: Node ANDROID_xr_scenecore beats mesh.userData, empty xr.walkthrough does not shadow top walkthrough, and node.extras.walkable has highest precedence',
  );
}

// ── Walkthrough Bookmark Ergonomics & Orbit->Walk Defaults ──
{
  // 1. target fallback & eyePosition alias on raw GLB (default 1.65m and custom 1.8m eye-height)
  const rawGltf = {
    scene: 0,
    scenes: [
      {
        extras: {
          bookmarks: [
            // position + target -> looking along -Z from eye (0, 1.65, 5) to (0, 1.65, 0) => yaw=0, pitch=0
            {name: 'LookNegZ', position: [0, 0, 5], target: [0, 1.65, 0]},
            // position + target along +X from eye (0, 1.65, 0) to (5, 1.65, 0) => yaw=-90, pitch=0
            {name: 'LookPosX', position: [0, 0, 0], target: [5, 1.65, 0]},
            // position + target along -X, 45deg down => eye (0, 1.65, 0) to (-2, -0.35, 0) => yaw=+90, pitch=-45
            {name: 'LookNegXDown', position: [0, 0, 0], target: [-2, -0.35, 0]},
            // eyePosition + target => footY = ey - eyeHeight; eye (1, 2.65, 4) -> target (1, 2.65, -1) => yaw=0, pitch=0
            {name: 'EyeTarget', eyePosition: [1, 2.65, 4], target: [1, 2.65, -1]},
            // explicit yawDeg overrides target yaw while pitchDeg is still derived
            {name: 'PartialOverride', position: [0, 0, 0], yawDeg: 33, target: [0, 3.65, -2]},
            // coincident target guard (distSq <= 1e-12) -> yawDeg & pitchDeg remain undefined
            {name: 'Coincident', position: [1, 0, 2], target: [1, 1.65, 2]},
            // vertical target guard (horiz <= 1e-6) -> yawDeg undefined, pitchDeg clamped to +85
            {name: 'Overhead', position: [0, 0, 0], target: [0, 10, 0]},
          ],
        },
      },
    ],
    nodes: [
      {
        name: 'MarkerNode',
        translation: [0, 0, 4],
        extras: {bookmark: {name: 'NodeTarget', target: [-4, 1.65, 4]}},
      },
    ],
  };

  const bmsDefault = extractWalkthroughBookmarks(rawGltf);
  const byName = (list: ReturnType<typeof extractWalkthroughBookmarks>, n: string) =>
    list.find((b) => b.name === n)!;
  check(
    bmsDefault.length === 8 &&
      Math.abs((byName(bmsDefault, 'LookNegZ').yawDeg ?? NaN) - 0) < 1e-6 &&
      Math.abs((byName(bmsDefault, 'LookNegZ').pitchDeg ?? NaN) - 0) < 1e-6 &&
      Math.abs((byName(bmsDefault, 'LookPosX').yawDeg ?? NaN) - -90) < 1e-6 &&
      Math.abs((byName(bmsDefault, 'LookNegXDown').yawDeg ?? NaN) - 90) < 1e-6 &&
      Math.abs((byName(bmsDefault, 'LookNegXDown').pitchDeg ?? NaN) - -45) < 1e-4,
    'extractWalkthroughBookmarks derives canonical yawDeg/pitchDeg from target',
  );
  const eyeBmDef = byName(bmsDefault, 'EyeTarget');
  check(
    Math.abs(eyeBmDef.position[0] - 1) < 1e-6 &&
      Math.abs(eyeBmDef.position[1] - 1.0) < 1e-6 &&
      Math.abs(eyeBmDef.position[2] - 4) < 1e-6 &&
      Math.abs((eyeBmDef.yawDeg ?? NaN) - 0) < 1e-6 &&
      Math.abs((eyeBmDef.pitchDeg ?? NaN) - 0) < 1e-6,
    'eyePosition converts to footY = ey - 1.65 and derives target look angles from ey',
  );
  const partialBm = byName(bmsDefault, 'PartialOverride');
  check(
    Math.abs((partialBm.yawDeg ?? NaN) - 33) < 1e-6 &&
      Math.abs((partialBm.pitchDeg ?? NaN) - 45) < 1e-4,
    'Explicit yawDeg overrides target yaw while pitchDeg is still derived from target',
  );
  const coinBm = byName(bmsDefault, 'Coincident');
  const overBm = byName(bmsDefault, 'Overhead');
  const nodeBm = byName(bmsDefault, 'NodeTarget');
  check(
    coinBm.yawDeg === undefined &&
      coinBm.pitchDeg === undefined &&
      overBm.yawDeg === undefined &&
      overBm.pitchDeg === 85 &&
      Math.abs((nodeBm.yawDeg ?? NaN) - 90) < 1e-6 &&
      Math.abs((nodeBm.pitchDeg ?? NaN) - 0) < 1e-6,
    'Coincident target leaves angles unset, overhead target clamps pitch +85 with unset yaw, and node marker supports target',
  );

  // Custom eye-height="1.8m" applies to both raw GLB extraction and setBookmarks()
  const floorMesh = makeGpuMesh('Floor', new THREE.BoxGeometry(20, 0.2, 20), {ty: -0.1});
  const ehHost = makeMockHost({navigation: 'walkthrough', 'eye-height': '1.8m'}, [floorMesh], 10);
  ehHost.viewer.gltf = rawGltf;
  walkthroughPlugin.onElementConnected!(ehHost.host);
  walkthroughPlugin.onLoadModel!(ehHost.viewer);
  const customEyeGlb = ehHost.host.getBookmarks!().find((b) => b.name === 'EyeTarget')!;
  check(
    Math.abs(customEyeGlb.position[1] - (2.65 - 1.8)) < 1e-6 &&
      Math.abs((customEyeGlb.pitchDeg ?? NaN) - 0) < 1e-6,
    `Custom eye-height="1.8m" applies to raw GLB eyePosition (footY=${customEyeGlb.position[1]})`,
  );
  ehHost.host.setBookmarks!([
    {name: 'ProgrammaticEye', eyePosition: [2, 3.8, 1], target: [2, 3.8, -3]},
  ]);
  const progBm = ehHost.host.getBookmarks!()[0];
  check(
    Math.abs(progBm.position[1] - 2.0) < 1e-6 &&
      Math.abs((progBm.yawDeg ?? NaN) - 0) < 1e-6 &&
      Math.abs((progBm.pitchDeg ?? NaN) - 0) < 1e-6,
    `setBookmarks() accepts WalkthroughBookmarkInput eyePosition + target with custom eye-height (footY=${progBm.position[1]})`,
  );
  // Dynamic eye-height update re-normalizes programmatic setBookmarks() inputs cleanly
  const dynHost = makeMockHost({navigation: 'walkthrough'}, [floorMesh], 10);
  walkthroughPlugin.onElementConnected!(dynHost.host);
  walkthroughPlugin.onLoadModel!(dynHost.viewer);
  dynHost.host.setBookmarks!([
    {name: 'Desk', eyePosition: [0, 2.65, 3], target: [0, 2.65, 0]},
  ]);
  dynHost.host.goToBookmark!('Desk');
  check(
    Math.abs(dynHost.host.getBookmarks!()[0].position[1] - 1.0) < 1e-6,
    'setBookmarks() uses default 1.65m eye-height initially (footY=1.0)',
  );
  dynHost.host.setAttribute!('eye-height', '1.8m');
  (dynHost.host.walkthroughController as any).syncFromAttributes(true, new Set(['eye-height']));
  const dynAfter = dynHost.host.getBookmarks!()[0];
  check(
    Math.abs(dynAfter.position[1] - 0.85) < 1e-6 &&
      (dynHost.host.walkthroughController as any).activeBookmarkIndex === 0,
    `Dynamic eye-height="1.8m" re-normalizes programmatic setBookmarks() (footY=${dynAfter.position[1]}) while preserving activeBookmarkIndex`,
  );
  walkthroughPlugin.onElementDisconnected!(dynHost.host);
  walkthroughPlugin.onElementDisconnected!(ehHost.host);

  // 2. Compile-time normalization in sceneToGLB() & auditSceneForLowering() TL201/TL202 diagnostics
  const bmScene = new THREE.Scene();
  bmScene.add(
    new THREE.Mesh(new THREE.BoxGeometry(2, 0.2, 2), new THREE.MeshStandardMaterial()),
  );
  (bmScene.userData as any).bookmarks = [
    {name: 'Entry', position: [0, 0, 5], target: [0, 1.65, 0]},
    {name: 'EyeDesk', eyePosition: [2, 2.65, 0], target: [-2, 2.65, 0]},
  ];
  const nodeMarker = new THREE.Object3D();
  nodeMarker.name = 'HallMarker';
  nodeMarker.position.set(0, 0, 4);
  (nodeMarker.userData as any).bookmark = {name: 'Hall', target: [0, 1.65, -1]};
  bmScene.add(nodeMarker);

  const cleanDiags = auditSceneForLowering(bmScene).filter(
    (d) => d.code === 'TL201' || d.code === 'TL202',
  );
  check(
    cleanDiags.length === 0,
    `Valid target & eyePosition bookmarks emit 0 TL201/TL202 warnings (got ${JSON.stringify(cleanDiags)})`,
  );

  const bmGlb = sceneToGLB(bmScene);
  const bmParsed = parseGLB(bmGlb);
  const exportedBms = bmParsed.gltf.scenes?.[0]?.extras?.bookmarks ?? [];
  const exportedNodeBm = bmParsed.gltf.nodes?.find((n: any) => n.name === 'HallMarker')?.extras
    ?.bookmark;
  check(
    exportedBms.length === 2 &&
      Math.abs(exportedBms[0].yawDeg - 0) < 1e-6 &&
      Math.abs(exportedBms[0].pitchDeg - 0) < 1e-6 &&
      Array.isArray(exportedBms[1].position) &&
      Math.abs(exportedBms[1].position[1] - 1.0) < 1e-6 &&
      exportedBms[1].eyePosition === undefined &&
      Math.abs(exportedBms[1].yawDeg - 90) < 1e-6 &&
      Math.abs(exportedBms[1].pitchDeg - 0) < 1e-6 &&
      Math.abs(exportedNodeBm?.yawDeg - 0) < 1e-6 &&
      Math.abs(exportedNodeBm?.pitchDeg - 0) < 1e-6,
    `sceneToGLB normalizes target, eyePosition->position, and node bookmark target cleanly (${JSON.stringify(exportedBms)}, node=${JSON.stringify(exportedNodeBm)})`,
  );

  // Invalid bookmarks emit TL201 (lookAt/coords/unknown) and TL202 (missing look, both pos+eyePosition, malformed vectors/angles)
  const badScene = new THREE.Scene();
  badScene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()));
  (badScene.userData as any).bookmarks = [
    {name: 'WrongKey', position: [0, 0, 5], lookAt: [0, 1, 0], coords: [0, 0, 0], extraFoo: 1},
    {name: 'BothPos', position: [0, 0, 5], eyePosition: [0, 1.65, 5], yawDeg: 0},
    {name: 'NoLook', position: [0, 0, 5]},
    {name: 'BadVec', position: [1, NaN, 0], target: [1]},
    {name: 'NullPos', position: null, eyePosition: [0, 1.65, 5], yawDeg: 0},
    {name: 'BadYawWithTarget', position: [0, 0, 5], yawDeg: '90deg', target: [0, 1.65, 0]},
  ];
  const badDiags = auditSceneForLowering(badScene);
  check(
    badDiags.some((d) => d.code === 'TL201' && d.message.includes('lookAt') && d.hint?.includes('target')) &&
      badDiags.some((d) => d.code === 'TL201' && d.message.includes('coords') && d.hint?.includes('eyePosition')) &&
      badDiags.some((d) => d.code === 'TL201' && d.message.includes('extraFoo') && d.hint?.includes('Allowed bookmark keys')) &&
      badDiags.some((d) => d.code === 'TL202' && d.message.includes("both 'position' and 'eyePosition'")) &&
      badDiags.some((d) => d.code === 'TL202' && d.message.includes("omits 'yawDeg', 'yaw', and 'target'")) &&
      badDiags.some((d) => d.code === 'TL202' && d.message.includes("invalid 'position'")) &&
      badDiags.some((d) => d.code === 'TL202' && d.message.includes("invalid 'target'") && d.hint?.includes('target')) &&
      badDiags.some((d) => d.code === 'TL202' && d.message.includes("invalid 'yawDeg'")),
    `auditSceneForLowering emits TL201/TL202 bookmark diagnostics with accurate hints (${JSON.stringify(badDiags.map((d) => [d.code, d.message, d.hint]))})`,
  );
  // Preserves unknown keys (lookAt) and malformed position:null / yawDeg:'90deg' so glb_validate.rs still flags them!
  const badExported = parseGLB(sceneToGLB(badScene)).gltf.scenes?.[0]?.extras?.bookmarks ?? [];
  check(
    Array.isArray(badExported[0]?.lookAt) &&
      badExported[4]?.position === null &&
      Array.isArray(badExported[4]?.eyePosition) &&
      badExported[5]?.yawDeg === '90deg',
    `sceneToGLB preserves unknown keys and malformed position:null/yawDeg:'90deg' without silent masking (${JSON.stringify([badExported[4], badExported[5]])})`,
  );

  // 3. Bare Orbit -> Walk / Fly handoff (with non-zero orbit.theta AND non-zero turntableRotation)
  const handoffFloor = makeGpuMesh('HandoffFloor', new THREE.BoxGeometry(20, 0.2, 20), {ty: -0.1});
  const orbitHost = makeMockHost({}, [handoffFloor], 10);
  orbitHost.viewer.setCamera(120, 65, 6);
  orbitHost.viewer.turntableRotation = (30 * Math.PI) / 180; // model rotated +30deg => model-space yaw = 120 - 30 = 90deg
  orbitHost.viewer.resetTurntableRotation = (t = 0) => {
    orbitHost.viewer.turntableRotation = t;
  };
  walkthroughPlugin.onElementConnected!(orbitHost.host);
  walkthroughPlugin.onLoadModel!(orbitHost.viewer);
  orbitHost.host.setNavigationMode!('walkthrough');
  const walkPose = orbitHost.host.walkthroughController!.getPose();
  check(
    Math.abs(walkPose.yawDeg - 90) < 1e-5 &&
      Math.abs(walkPose.pitchDeg - 0) < 1e-5 &&
      orbitHost.viewer.turntableRotation === 0,
    `Bare Orbit -> Walk seeds yawDeg=90 (theta=120 - turntable=30) with level pitch=0 (got yaw=${walkPose.yawDeg}, pitch=${walkPose.pitchDeg})`,
  );
  walkthroughPlugin.onElementDisconnected!(orbitHost.host);

  // Sloped lot / deep foundation: bounds.min.y far below y=0 must not trap Walk start underground
  const deepFloor = makeGpuMesh('GroundFloor', new THREE.BoxGeometry(20, 0.2, 20), {ty: -0.1});
  const deepHost = makeMockHost({}, [deepFloor], 12);
  deepHost.viewer.bounds = {
    min: [-10, -6.3, -10],
    max: [10, 8.0, 10],
    center: [0, 0.85, 0],
    radius: 14,
  };
  walkthroughPlugin.onElementConnected!(deepHost.host);
  walkthroughPlugin.onLoadModel!(deepHost.viewer);
  deepHost.host.setNavigationMode!('walkthrough');
  const deepPose = deepHost.host.walkthroughController!.getPose();
  check(
    Math.abs(deepPose.position[1] - 0) < 1e-3,
    `Walk initStartPose casts from above bounds.max.y so deep bounds.min.y=-6.3 lands on floor y=0 (got y=${deepPose.position[1].toFixed(3)})`,
  );
  walkthroughPlugin.onElementDisconnected!(deepHost.host);

  // Bare Orbit -> Fly seeds BOTH yawDeg and clamped pitchDeg = phiDeg - 90
  const flyOrbitHost = makeMockHost({}, [handoffFloor], 10);
  flyOrbitHost.viewer.setCamera(45, 60, 6); // phi=60deg (polar) => pitch = 60 - 90 = -30deg (looking down)
  flyOrbitHost.viewer.turntableRotation = (15 * Math.PI) / 180; // yaw = 45 - 15 = 30deg
  flyOrbitHost.viewer.resetTurntableRotation = (t = 0) => {
    flyOrbitHost.viewer.turntableRotation = t;
  };
  walkthroughPlugin.onElementConnected!(flyOrbitHost.host);
  walkthroughPlugin.onLoadModel!(flyOrbitHost.viewer);
  flyOrbitHost.host.setNavigationMode!('fly');
  const flyPose = flyOrbitHost.host.walkthroughController!.getPose();
  check(
    Math.abs(flyPose.yawDeg - 30) < 1e-5 && Math.abs(flyPose.pitchDeg - -30) < 1e-5,
    `Bare Orbit -> Fly seeds yawDeg=30 and clamped pitchDeg=-30 (got yaw=${flyPose.yawDeg}, pitch=${flyPose.pitchDeg})`,
  );
  walkthroughPlugin.onElementDisconnected!(flyOrbitHost.host);

  // camera-start precedence is preserved over Orbit heading, and goToBookmark transitions smoothly from Orbit heading
  const csHost = makeMockHost({'camera-start': '1 0 2 180 -10'}, [handoffFloor], 10);
  csHost.viewer.setCamera(75, 60, 6);
  walkthroughPlugin.onElementConnected!(csHost.host);
  walkthroughPlugin.onLoadModel!(csHost.viewer);
  csHost.host.setNavigationMode!('walkthrough');
  const csPose = csHost.host.walkthroughController!.getPose();
  check(
    Math.abs(csPose.yawDeg - 180) < 1e-5 && Math.abs(csPose.pitchDeg - -10) < 1e-5,
    'camera-start takes precedence over Orbit heading on Orbit -> Walk handoff',
  );
  walkthroughPlugin.onElementDisconnected!(csHost.host);

  // Bare Orbit -> Walk seeds directly at bookmarks[0] (not bounds.center) and skips a redundant tween
  const bmWalkHost = makeMockHost({}, [handoffFloor], 10);
  bmWalkHost.viewer.setCamera(60, 70, 6);
  bmWalkHost.viewer.turntableRotation = 0;
  walkthroughPlugin.onElementConnected!(bmWalkHost.host);
  walkthroughPlugin.onLoadModel!(bmWalkHost.viewer);
  bmWalkHost.host.setBookmarks!([
    {name: 'FirstSpot', position: [2, 0, 4], yawDeg: 45, pitchDeg: -5},
    {name: 'TargetSpot', position: [0, 0, 5], target: [-5, 1.65, 5]}, // yawDeg = +90
  ]);
  bmWalkHost.host.setNavigationMode!('walkthrough');
  const firstPose = bmWalkHost.host.walkthroughController!.getPose();
  check(
    Math.abs(firstPose.position[0] - 2) < 1e-5 &&
      Math.abs(firstPose.position[2] - 4) < 1e-5 &&
      Math.abs(firstPose.yawDeg - 45) < 1e-5 &&
      Math.abs(firstPose.pitchDeg - -5) < 1e-5,
    `Orbit -> Walk seeds directly at bookmarks[0] instead of bounds.center (got ${JSON.stringify(firstPose.position)}, yaw=${firstPose.yawDeg})`,
  );
  bmWalkHost.host.goToBookmark!('FirstSpot', {duration: 0.4});
  check(
    (bmWalkHost.host.walkthroughController as any).bookmarkTransition === null,
    'goToBookmark to already-active bookmark pose does not start a zero-distance transition',
  );
  // Jumping to another bookmark while already in Walk still transitions smoothly
  bmWalkHost.host.goToBookmark!('TargetSpot', {duration: 0.4});
  walkthroughPlugin.onUpdate!(bmWalkHost.viewer, 0.1);
  const midWalkYaw = bmWalkHost.host.walkthroughController!.getPose().yawDeg;
  for (let i = 0; i < 4; i++) walkthroughPlugin.onUpdate!(bmWalkHost.viewer, 0.1);
  const endWalkYaw = bmWalkHost.host.walkthroughController!.getPose().yawDeg;
  check(
    midWalkYaw > 50 && midWalkYaw < 85 && Math.abs(endWalkYaw - 90) < 1e-3,
    `goToBookmark while already in Walk transitions smoothly 45deg -> 90deg (mid=${midWalkYaw.toFixed(1)}, end=${endWalkYaw.toFixed(1)})`,
  );
  walkthroughPlugin.onElementDisconnected!(bmWalkHost.host);

  // goToBookmark directly from Orbit cuts straight to the target bookmark without tweening from bounds.center
  const bmOrbitHost = makeMockHost({}, [handoffFloor], 10);
  bmOrbitHost.viewer.setCamera(60, 70, 6);
  bmOrbitHost.viewer.turntableRotation = 0;
  walkthroughPlugin.onElementConnected!(bmOrbitHost.host);
  walkthroughPlugin.onLoadModel!(bmOrbitHost.viewer);
  bmOrbitHost.host.setBookmarks!([
    {name: 'FirstSpot', position: [2, 0, 4], yawDeg: 45, pitchDeg: -5},
    {name: 'TargetSpot', position: [0, 0, 5], target: [-5, 1.65, 5]}, // yawDeg = +90
  ]);
  bmOrbitHost.host.goToBookmark!('TargetSpot', {duration: 0.4});
  const cutPose = bmOrbitHost.host.walkthroughController!.getPose();
  check(
    Math.abs(cutPose.position[2] - 5) < 1e-5 &&
      Math.abs(cutPose.yawDeg - 90) < 1e-3 &&
      (bmOrbitHost.host.walkthroughController as any).bookmarkTransition === null,
    `goToBookmark from Orbit cuts directly to TargetSpot on frame 0 (pos=${JSON.stringify(cutPose.position)}, yaw=${cutPose.yawDeg.toFixed(1)})`,
  );
  walkthroughPlugin.onElementDisconnected!(bmOrbitHost.host);
}

// 6. Async check: asset-resolver.ts de-normalizes quantized POSITION accessor.min/max during fit.
(async () => {
  const placeholderScene = new THREE.Scene();
  const ph = new THREE.Mesh(
    new THREE.BoxGeometry(4, 4, 4),
    new THREE.MeshStandardMaterial(),
  );
  ph.name = 'PH';
  ph.userData = {asset: {id: 'props/qbox', fit: 'contain', anchor: 'center'}};
  placeholderScene.add(ph);
  const baseGlb = sceneToGLB(placeholderScene);

  // Quantized asset GLB: unit [-1, 1]^3 encoded as normalized Int16 with raw integer min/max.
  const qBin = new ArrayBuffer(24);
  const dv = new DataView(qBin);
  const pts: Array<[number, number, number]> = [
    [-32767, -32767, -32767],
    [32767, -32767, 0],
    [0, 32767, 32767],
  ];
  for (let i = 0; i < 3; i++) {
    dv.setInt16(i * 8, pts[i][0], true);
    dv.setInt16(i * 8 + 2, pts[i][1], true);
    dv.setInt16(i * 8 + 4, pts[i][2], true);
    dv.setInt16(i * 8 + 6, 0, true);
  }
  const qAssetBuf = packGLBDataToArrayBuffer({
    gltf: {
      asset: {version: '2.0'},
      extensionsUsed: ['KHR_mesh_quantization'],
      extensionsRequired: ['KHR_mesh_quantization'],
      scene: 0,
      scenes: [{nodes: [0]}],
      nodes: [{name: 'QAsset', mesh: 0}],
      meshes: [{primitives: [{attributes: {POSITION: 0}}]}],
      buffers: [{byteLength: 24}],
      bufferViews: [{buffer: 0, byteOffset: 0, byteLength: 24, byteStride: 8}],
      accessors: [
        {
          bufferView: 0,
          componentType: 5122,
          normalized: true,
          count: 3,
          type: 'VEC3',
          min: [-32767, -32767, -32767],
          max: [32767, 32767, 32767],
        },
      ],
    },
    bin: qBin,
  });
  const res = await resolveAssetsInGlb(baseGlb, async () => new Uint8Array(qAssetBuf));
  const phNode = res.model.gltf.nodes?.find((n: any) => n?.name === 'PH');
  const fitChildIdx = phNode?.children?.[0];
  const fitChild = typeof fitChildIdx === 'number' ? res.model.gltf.nodes?.[fitChildIdx] : null;
  const s = fitChild?.scale ?? [1, 1, 1];
  check(
    res.resolved.length === 1 &&
      res.diagnostics.length === 0 &&
      Math.abs(s[0] - 2) < 0.01 &&
      Math.abs(s[1] - 2) < 0.01 &&
      Math.abs(s[2] - 2) < 0.01,
    `asset-resolver fits quantized Int16 normalized [-1,1]^3 asset into 4m box at scale≈2.0, not 2/32767 (scale=${JSON.stringify(s)}, resolved=${res.resolved.length}, diags=${JSON.stringify(res.diagnostics)})`,
  );
  console.log(`\n🏆 walkthrough_test: ${passed} assertions passed.`);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
