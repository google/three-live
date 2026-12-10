/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import * as assert from 'assert';
import {installArchitectureKit} from '../src/kit-architecture';
import {getRegisteredPlugins} from '../src/plugin';
import {THREE} from '../src/three-author';
import {
  computeCameraPoseFromEye,
  parseCameraStart,
  parseLengthMeters,
  raycastWalkthroughScene,
  WalkthroughController,
  type WalkthroughHostElement,
  walkthroughPlugin,
} from '../src/walkthrough';

installArchitectureKit(THREE);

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
      // Exact mirror of ThreeView's getOrbitEye()
      const cosPhi = distance * Math.cos(phi);
      return [
        target[0] + cosPhi * Math.sin(theta),
        target[1] + distance * Math.sin(phi),
        target[2] + cosPhi * Math.cos(theta),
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
  const cosPhi = pose.distance * Math.cos(pRad);
  const gotEye = [
    pose.target[0] + cosPhi * Math.sin(tRad),
    pose.target[1] + pose.distance * Math.sin(pRad),
    pose.target[2] + cosPhi * Math.cos(tRad),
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

console.log(`\n🏆 walkthrough_test: ${passed} assertions passed.`);
