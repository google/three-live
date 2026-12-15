/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import * as assert from 'assert';
import {readAccessorAsFloat32} from '../src/accessor';
import {installArchitectureKit} from '../src/kit-architecture';
import {mat3NormalFromMat4, mat4Create, resolveNodeWorldMatrices} from '../src/math';
import {getRegisteredPlugins, registerPlugin} from '../src/plugin';
import {interactivityPlugin} from '../src/plugins/interactivity';
import {THREE} from '../src/three-author';
import {sceneToGLB} from '../src/three-convert';
import {parseGLB} from '../src/glb-utils';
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
import {walkthroughLookSign} from '../src/plugins/walkthrough';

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
    autoEvents.length === 2 && Boolean(autoEvents[1].detail.meshName),
    `auto-open-doors fires close once past 1.5x radius with preserved meshName (${autoEvents[1]?.detail?.meshName})`,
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

    // Jump instantaneously to Front Approach (yaw=350)
    check(
      host.goToBookmark!('Front Approach', {instant: true}) === true &&
        Math.abs(ctrl.getPose().position[2] - 8) < 1e-4 &&
        ctrl.getPose().yawDeg === 350 &&
        events.some((e) => e.type === 'bookmark-change' && e.detail.bookmark.name === 'Front Approach'),
      'goToBookmark(name, {instant: true}) moves pose and emits bookmark-change',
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

    walkthroughPlugin.onElementDisconnected!(host);
    check(barRemoved, 'bookmarks-ui pill bar removes itself cleanly on disconnect');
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

console.log(`\n🏆 walkthrough_test: ${passed} assertions passed.`);
