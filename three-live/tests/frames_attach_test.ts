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
 * @fileoverview Phase N3 tests for author-time `frames` tables and `THREE.Frames`
 * (`attach`, `getFrames`, `materializeSnapSocket`) across all 5 assembly kits.
 */

import {
  architectureKitPlugin,
  framesPlugin,
  industrialKitPlugin,
  installFramesHelper,
  interiorKitPlugin,
  mechanicalKitPlugin,
} from '../src/kits';
import {registerPlugin} from '../src/plugin';
import {THREE} from '../src/three-author';
import {parseGLB} from '../src/glb-utils';

registerPlugin(framesPlugin);
registerPlugin(mechanicalKitPlugin);
registerPlugin(architectureKitPlugin);
registerPlugin(industrialKitPlugin);
registerPlugin(interiorKitPlugin);

let passed = 0;
let failed = 0;

function assert(cond: boolean, name: string, detail = ''): void {
  if (cond) {
    console.log(`   ✅ [PASS] ${name}`);
    passed++;
  } else {
    console.error(`   ❌ [FAIL] ${name}${detail ? ` — ${detail}` : ''}`);
    failed++;
  }
}

function assertThrows(fn: () => void, substr: string, name: string): void {
  try {
    fn();
    assert(false, name, 'expected error to be thrown');
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    assert(msg.includes(substr), name, `got "${msg}", expected substring "${substr}"`);
  }
}

console.log('=== Running frames_attach_test.ts (Phase N3 Author-Time Frames & attach) ===');

// tslint:disable-next-line:no-any Dynamic kit namespaces on THREE proxy.
const T = THREE as any;
assert(
  Boolean(T.Frames && typeof T.Frames.attach === 'function' && Object.isFrozen(T.Frames)),
  'THREE.Frames namespace is installed and frozen',
);

// 1. Self-containment via Function.prototype.toString()
const rehydrated = new Function(`return (${installFramesHelper.toString()});`)();
const isoReg: {authorNamespace?: Record<string, unknown>} = {};
rehydrated(THREE, isoReg);
assert(
  Boolean((isoReg.authorNamespace as {Frames?: {attach?: unknown}})?.Frames?.attach),
  'installFramesHelper serializes cleanly via Function.prototype.toString()',
);

const mat = new THREE.MeshStandardMaterial({color: 0x94a3b8, roughness: 0.4});
const scene = new THREE.Scene();

// 2. Align pipe outlet <-> valve inlet (Industrial)
const pipe = new THREE.Mesh(
  new T.Industrial.PipeRunGeometry({
    waypoints: [
      [0, 0, 0],
      [1.2, 0, 0],
    ],
  }),
  mat,
);
pipe.name = 'PipeRun';
const valve = new THREE.Mesh(new T.Industrial.ValveGeometry({}), mat);
valve.name = 'Valve';
scene.add(pipe);
T.Frames.attach(valve, 'inlet', pipe, 'outlet');
scene.updateMatrixWorld(true);
const pipeOutletWorld = new THREE.Vector3(...T.Frames.getFrames(pipe).outlet.position).applyMatrix4(
  pipe.matrixWorld,
);
const valveInletWorld = new THREE.Vector3(...T.Frames.getFrames(valve).inlet.position).applyMatrix4(
  valve.matrixWorld,
);
assert(
  pipeOutletWorld.distanceTo(valveInletWorld) < 1e-4,
  `pipe outlet aligns with valve inlet (err=${pipeOutletWorld.distanceTo(valveInletWorld).toExponential(2)})`,
);

// Moving parent keeps attached child aligned
pipe.position.set(2.5, 1.0, -0.5);
pipe.rotation.y = Math.PI * 0.25;
scene.updateMatrixWorld(true);
const pipeOutletMoved = new THREE.Vector3(...T.Frames.getFrames(pipe).outlet.position).applyMatrix4(
  pipe.matrixWorld,
);
const valveInletMoved = new THREE.Vector3(...T.Frames.getFrames(valve).inlet.position).applyMatrix4(
  valve.matrixWorld,
);
assert(
  pipeOutletMoved.distanceTo(valveInletMoved) < 1e-4,
  'moving parent pipe keeps attached valve aligned in world space',
);

// 3. Align shaft end <-> bearing face (Mechanical)
const shaft = new THREE.Mesh(new T.Mechanical.ShaftGeometry({length: 0.2, radius: 0.02}), mat);
shaft.name = 'Shaft';
const bearing = new THREE.Mesh(
  new T.Mechanical.BearingGeometry({innerRadius: 0.02, outerRadius: 0.04, width: 0.02}),
  mat,
);
bearing.name = 'Bearing';
scene.add(shaft);
T.Frames.attach(bearing, 'face_neg', shaft, 'end_pos');
scene.updateMatrixWorld(true);
const shaftEndW = new THREE.Vector3(...T.Frames.getFrames(shaft).end_pos.position).applyMatrix4(
  shaft.matrixWorld,
);
const bearingFaceW = new THREE.Vector3(...T.Frames.getFrames(bearing).face_neg.position).applyMatrix4(
  bearing.matrixWorld,
);
assert(
  shaftEndW.distanceTo(bearingFaceW) < 1e-4,
  `shaft end_pos aligns with bearing face_neg (err=${shaftEndW.distanceTo(bearingFaceW).toExponential(2)})`,
);

// 4. Align door threshold <-> wall opening sill (Architecture)
const wall = new THREE.Mesh(
  new T.Architecture.WallGeometry({
    length: 4.0,
    height: 2.8,
    thickness: 0.2,
    openings: [{x: 0.5, y: 0, width: 0.9, height: 2.1}],
  }),
  mat,
);
wall.name = 'WallWithDoor';
const door = new THREE.Mesh(new T.Architecture.DoorGeometry({width: 0.9, height: 2.1}), mat);
door.name = 'DoorInWall';
scene.add(wall);
T.Frames.attach(door, 'threshold', wall, 'opening_0_sill', {oppose: false});
scene.updateMatrixWorld(true);
const wallSillW = new THREE.Vector3(...T.Frames.getFrames(wall).opening_0_sill.position).applyMatrix4(
  wall.matrixWorld,
);
const doorThreshW = new THREE.Vector3(...T.Frames.getFrames(door).threshold.position).applyMatrix4(
  door.matrixWorld,
);
assert(
  wallSillW.distanceTo(doorThreshW) < 1e-4,
  `door threshold aligns with wall opening_0_sill (err=${wallSillW.distanceTo(doorThreshW).toExponential(2)})`,
);

// 6. Opt-in runtime snapSocket materialization + GLB export
const socket = T.Frames.materializeSnapSocket(shaft, 'end_neg', {
  name: 'ShaftEndSocket',
  radius: 0.05,
  group: 'mounting',
});
assert(
  socket.userData?.xr?.snapSocket?.id === 'end_neg' &&
    socket.userData?.xr?.snapSocket?.group === 'mounting',
  'materializeSnapSocket creates child Object3D tagged with userData.xr.snapSocket',
);

const glb: Uint8Array = scene.toGLB();
const parsed = parseGLB(glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength));
const socketNode = parsed.gltf.nodes.find((n: {name?: string}) => n.name === 'ShaftEndSocket');
const shaftNode = parsed.gltf.nodes.find((n: {name?: string}) => n.name === 'Shaft');
assert(
  socketNode?.extras?.xr?.snapSocket?.id === 'end_neg' && !('frames' in (shaftNode?.extras ?? {})),
  'GLB exports opt-in snapSocket in node.extras while keeping geometry.userData.frames author-time only',
);

// 6b. Objects tagged with a semanticId export their geometry frames
{
  const tagScene = new THREE.Scene();
  const belt = (id?: string) => {
    const m = new THREE.Mesh(new T.Industrial.ConveyorGeometry({length: 3}), mat);
    m.name = id ?? 'Untagged';
    if (id) m.userData.semanticId = id;
    tagScene.add(m);
    return m;
  };
  const tagged = belt('belt-7');
  belt();
  const custom = belt('belt-8');
  custom.userData.frames = {mine: {position: [1, 2, 3], normal: [0, 1, 0]}};
  const out: Uint8Array = (tagScene as unknown as {toGLB(): Uint8Array}).toGLB();
  const nodes = parseGLB(
    out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer,
  ).gltf.nodes;
  const extrasOf = (name: string) =>
    nodes.find((n: {name?: string}) => n.name === name)?.extras ?? {};
  assert(
    JSON.stringify(extrasOf('belt-7').frames) ===
      JSON.stringify(tagged.geometry.userData.frames) &&
      Array.isArray(extrasOf('belt-7').frames?.infeed?.position) &&
      Array.isArray(extrasOf('belt-7').frames?.outfeed?.position),
    'object with semanticId exports its geometry frames to node.extras.frames',
  );
  assert(!('frames' in extrasOf('Untagged')), 'untagged object keeps geometry frames author-time only');
  assert(
    Object.keys(extrasOf('belt-8').frames).join() === 'mine' && !('frames' in tagged.userData),
    "object's own userData.frames wins, and export does not modify the source object",
  );
}

// 7. Diagnostics: unknown frame, non-finite options, and cycle detection
assertThrows(
  () => T.Frames.attach(bearing, 'nonexistent', shaft, 'end_pos'),
  'Valid frames:',
  'unknown child frame throws with list of valid frames',
);
assertThrows(
  () => T.Frames.attach(bearing, 'face_neg', shaft, 'missing_parent_frame'),
  'Valid frames:',
  'unknown parent frame throws with list of valid frames',
);
assertThrows(
  () => T.Frames.attach(bearing, 'face_neg', shaft, 'end_pos', {rollDeg: Number.NaN}),
  'finite',
  'non-finite rollDeg throws diagnostic',
);
assertThrows(
  () => T.Frames.attach(shaft, 'end_pos', shaft, 'end_neg'),
  'cycle',
  'self-attachment throws cycle diagnostic',
);
assertThrows(
  () => T.Frames.attach(shaft, 'end_neg', bearing, 'face_pos'),
  'cycle',
  '2-node cycle (shaft -> bearing -> shaft) throws cycle diagnostic',
);

console.log(`\n🏆 Phase N3 Frames & Attach Results: ${passed} Passed, ${failed} Failed.`);
if (failed > 0) {
  process.exit(1);
}
