/**
 * Copyright 2026 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import assert from 'node:assert/strict';
import * as THREE from 'three';
import {installArchitectureKit} from '../src/kits/architecture.js';
import {installInteriorKit} from '../src/kits/interior.js';
import {sceneToGLB} from '../src/three-convert.js';
import {ThreeInteractivityRuntime} from '../src/three-interactivity.js';

// tslint:disable-next-line:no-any
const T: any = {...THREE};
installArchitectureKit(T);
installInteriorKit(T);
const Arch = T.Architecture;
const Interior = T.Interior;

function testRailingCornerAndSlopeTransitionPosts(): void {
  // L-shaped balcony cable railing turning 90° (`dotH = 0 < 0.94`) then descending stairs (`slope = -0.5`)
  const rail = new Arch.RailingGeometry({
    style: 'cable',
    path: [
      [0, 0, 0],
      [2.4, 0, 0],
      [2.4, 0, 2.0],
      [4.4, -1.0, 2.0],
    ],
    postSpacing: 1.5,
  });
  assert.ok(rail.attributes.position.count > 200, 'Expected cable railing vertices');
  assert.equal(
    rail.parameters.cornerPosts,
    2,
    `Expected 2 sharp horizontal corner posts (90° turns), got ${rail.parameters.cornerPosts}`,
  );
  assert.equal(
    rail.parameters.transitionPosts,
    1,
    `Expected 1 slope-transition post, got ${rail.parameters.transitionPosts}`,
  );

  // Straight level run has 0 corner/transition posts
  const straight = new Arch.RailingGeometry({
    style: 'cable',
    path: [
      [0, 0, 0],
      [2.0, 0, 0],
      [4.0, 0, 0],
    ],
  });
  assert.equal(straight.parameters.cornerPosts, 0);
  assert.equal(straight.parameters.transitionPosts, 0);
}

function testWindowDualFinishAndSmoothCircular(): void {
  // Smooth circular oculus (>= 48 segs by default, 64 default) + dual interior/exterior wallDepth returns
  const roundGeo = new Arch.WindowGeometry({
    style: 'round',
    width: 1.4,
    frameDepth: 0.14,
    wallDepth: 0.28,
    exteriorFinish: 0x22252a,
    interiorFinish: 0xd8c3a5,
  });
  assert.ok(
    roundGeo.parameters.segments >= 48,
    `Expected circular segments >= 48, got ${roundGeo.parameters.segments}`,
  );
  assert.equal(roundGeo.parameters.splitFrame, true);
  assert.equal(roundGeo.parameters.wallDepth, 0.28);
  const groupIndices = new Set(roundGeo.groups.map((g: {materialIndex?: number}) => g.materialIndex));
  assert.ok(groupIndices.has(0), 'Expected exterior frame group 0');
  assert.ok(groupIndices.has(1), 'Expected glass group 1');
  assert.ok(groupIndices.has(3), 'Expected interior frame/return group 3');

  const bb = roundGeo.boundingBox!;
  assert.ok(
    bb.max.z - bb.min.z >= 0.275,
    `Expected jamb returns to span wallDepth 0.28m, got ${(bb.max.z - bb.min.z).toFixed(4)}`,
  );

  // createWindowGroup accepts exteriorFinish & interiorFinish directly without manual 4-slot arrays
  const extMat = new THREE.MeshStandardMaterial({color: 0x1b1e23, name: 'BronzeExt'});
  const intMat = new THREE.MeshStandardMaterial({color: 0xe6d7c3, name: 'OakInt'});
  const winGroup = Arch.createWindowGroup({
    name: 'Oculus',
    style: 'round',
    width: 1.2,
    wallDepth: 0.24,
    exteriorFinish: extMat,
    interiorFinish: intMat,
  });
  const frameMesh = winGroup.children.find((c: THREE.Object3D) => c.name === 'Oculus_frame') as THREE.Mesh;
  assert.ok(frameMesh && Array.isArray(frameMesh.material), 'Expected multi-material clad frame');
  assert.equal((frameMesh.material as THREE.Material[])[0], extMat);
  assert.equal((frameMesh.material as THREE.Material[])[3], intMat);
  assert.equal(
    ((frameMesh.material as THREE.Material[])[1] as THREE.MeshStandardMaterial).transparent,
    true,
    'Default glass slot with exteriorFinish/interiorFinish must be translucent, not opaque extMat',
  );

  // Operable casement window also spans wallDepth with dual interior/exterior jamb returns
  const casementGrp = Arch.createWindowGroup({
    name: 'CasementDual',
    style: 'casement',
    width: 1.0,
    height: 1.2,
    frameDepth: 0.12,
    wallDepth: 0.28,
    exteriorFinish: extMat,
    interiorFinish: intMat,
  });
  const casFrame = casementGrp.children.find((c: THREE.Object3D) => c.name === 'CasementDual_frame') as THREE.Mesh;
  assert.ok(casFrame);
  const cbb = (casFrame.geometry as THREE.BufferGeometry).boundingBox!;
  assert.ok(cbb.max.z - cbb.min.z >= 0.275, `Operable casement frame must span wallDepth 0.28m, got ${(cbb.max.z - cbb.min.z).toFixed(4)}`);
}

function testSectionalOverheadDoorWithToggleAnimation(): void {
  // Static DoorGeometry at openFraction=0 vs openFraction=1
  const closedGeo = new Arch.DoorGeometry({
    operation: 'sectional',
    style: 'vision-lite',
    width: 4.8,
    height: 2.2,
    sections: 4,
    openFraction: 0,
  });
  const openGeo = new Arch.DoorGeometry({
    operation: 'sectional',
    style: 'vision-lite',
    width: 4.8,
    height: 2.2,
    sections: 4,
    openFraction: 1,
  });
  assert.equal(closedGeo.userData.leaves.length, 4);
  assert.equal(openGeo.userData.leaves.length, 4);

  // Interactive createDoorGroup({ operation: 'sectional' }) generates AnimationClip + toggleAnimation
  const scene = new THREE.Scene();
  const garage = Arch.createDoorGroup({
    name: 'GarageMain',
    operation: 'sectional',
    style: 'vision-lite',
    width: 4.8,
    height: 2.2,
    sections: 4,
    duration: 1.0,
  });
  scene.add(garage);

  assert.equal(garage.userData.sectional.sections, 4);
  assert.equal(garage.userData.sectional.clipName, 'GarageMain_sectionalToggle');
  assert.equal(garage.animations.length, 1, 'Expected 1 sectional AnimationClip on root');
  const clip: THREE.AnimationClip = garage.animations[0];
  assert.equal(clip.tracks.length, 8, 'Expected 4 position + 4 quaternion tracks');

  // Verify sceneToGLB auto-collects group.animations & compiles KHR_interactivity toggleAnimation!
  const glb = sceneToGLB(scene);
  const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  const jsonLen = view.getUint32(12, true);
  const gltf = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + jsonLen)));
  assert.equal(gltf.animations?.length, 1, 'GLB should export GarageMain_sectionalToggle clip');
  assert.equal(gltf.animations[0].name, 'GarageMain_sectionalToggle');
  assert.ok(gltf.extensions?.KHR_interactivity, 'GLB should emit KHR_interactivity');

  // Top panel (panel3) must sit strictly vertical (zero tilt/double-rotation) when closed!
  const panel3 = garage.getObjectByName('GarageMain_panel3')!;
  assert.ok(panel3);
  assert.ok(
    Math.abs(panel3.quaternion.x) < 1e-6,
    `Top sectional panel3 must be strictly vertical when closed, got q.x=${panel3.quaternion.x}`,
  );
  // Node extras must not be bloated with serialized AnimationClip Float32Arrays
  const rootNode = gltf.nodes.find((n: {name?: string}) => n.name === 'GarageMain');
  assert.equal(rootNode?.extras?.animations, undefined, 'root.userData.animations must not bloat node.extras');

  // Drive toggleAnimation in ThreeInteractivityRuntime: panel 0 must rise & rotate overhead!
  const panel0 = garage.getObjectByName('GarageMain_panel0')!;
  assert.ok(panel0);
  const startY = panel0.position.y;
  const startZ = panel0.position.z;
  const gltfNodeIdx = gltf.nodes.findIndex((n: {name?: string}) => n.name === 'GarageMain_panel0');
  assert.ok(gltfNodeIdx >= 0);
  panel0.userData.gltfNodeIndex = gltfNodeIdx;
  const nodesArray: THREE.Object3D[] = gltf.nodes.map((n: {name?: string}) =>
    n.name ? (scene.getObjectByName(n.name) ?? new THREE.Object3D()) : new THREE.Object3D(),
  );
  const rt = new ThreeInteractivityRuntime(
    {
      THREE,
      root: scene,
      gltf,
      nodes: nodesArray,
      materials: [],
      animations: [clip],
    },
    gltf.extensions.KHR_interactivity.graphs[0],
  );
  rt.start();
  rt.select(panel0);
  for (let i = 0; i < 6; i++) rt.tick(0.25);
  assert.ok(
    panel0.position.y > startY + 1.5,
    `Panel 0 should lift overhead (startY=${startY.toFixed(2)}, now=${panel0.position.y.toFixed(2)})`,
  );
  assert.ok(
    panel0.position.z < startZ - 0.1,
    `Panel 0 should travel back into overhead track (startZ=${startZ.toFixed(2)}, now=${panel0.position.z.toFixed(2)})`,
  );
  // Click again: smoothly closes back to closed vertical pose
  rt.select(panel0);
  for (let i = 0; i < 6; i++) rt.tick(0.25);
  assert.ok(
    Math.abs(panel0.position.y - startY) < 0.02,
    `Panel 0 should close back to startY=${startY.toFixed(2)}, got ${panel0.position.y.toFixed(2)}`,
  );
}

function testVanityMirrorFrontLitAndRecessed(): void {
  const stdVanity = new Interior.VanityGeometry({
    width: 1.2,
    mirror: {shape: 'rounded-rect', frame: 'thin-metal', frontLit: true, recessed: true},
  });
  const slots: string[] = stdVanity.userData.materialSlots ?? [];
  assert.ok(slots.includes('emissive'), `frontLit mirror must emit 'emissive' slot, got ${slots}`);

  const surfaceMirror = new Interior.VanityGeometry({
    width: 1.2,
    mirror: {shape: 'rect', medicineCabinet: true, depth: 0.14, recessed: false},
  });
  const recessedMirror = new Interior.VanityGeometry({
    width: 1.2,
    mirror: {shape: 'rect', medicineCabinet: true, depth: 0.14, recessed: true},
  });
  assert.ok(
    recessedMirror.boundingBox!.min.z < surfaceMirror.boundingBox!.min.z - 0.05,
    `Recessed medicine cabinet should recess into wall (min.z ${recessedMirror.boundingBox!.min.z.toFixed(3)} vs ${surfaceMirror.boundingBox!.min.z.toFixed(3)})`,
  );
  // Recessed beveled mirror must still stay proud of wall plane (-d/2), never buried behind wall!
  const recBevel = new Interior.VanityGeometry({
    width: 1.2,
    depth: 0.56,
    mirror: {shape: 'rect', frame: 'beveled', recessed: true},
  });
  assert.ok(
    recBevel.boundingBox!.min.z >= -0.285,
    `Recessed beveled mirror must not bury behind wall (min.z=${recBevel.boundingBox!.min.z.toFixed(4)})`,
  );

  // Interactive medicine cabinet door with frontLit + recessed
  const vanityGrp = Interior.createVanityGroup({
    name: 'BathVanity',
    width: 1.2,
    mirror: {medicineCabinet: true, frontLit: true, recessed: true},
  });
  const doorMesh = vanityGrp.getObjectByName('BathVanity_mirrorDoor0_mesh') as THREE.Mesh;
  assert.ok(doorMesh, 'Expected interactive mirror door mesh');
  const doorSlots: string[] = (doorMesh.geometry as THREE.BufferGeometry).userData.materialSlots ?? [];
  assert.ok(doorSlots.includes('emissive'), 'Interactive frontLit medicine cabinet door must include emissive slot');
}

function testCabinetRunContinuousToeKick(): void {
  const modules = [
    {width: 0.6, fronts: [{type: 'doors' as const, count: 2}]},
    {width: 0.9, fronts: [{type: 'drawer' as const, height: 0.18}, {type: 'doors' as const, count: 2}]},
    {width: 0.6, fronts: [{type: 'doors' as const, count: 2}]},
  ];
  const sepRun = Interior.createCabinetRunGroup({
    name: 'SepRun',
    modules,
    continuousToeKick: false,
  });
  const contRun = Interior.createCabinetRunGroup({
    name: 'ContRun',
    modules,
    continuousToeKick: true,
  });
  // Continuous toe kick removes per-module toe-kick boxes from child modules and emits 1 seamless plinth on _top!
  const sepMod0 = sepRun.getObjectByName('SepRun_mod0_carcass') as THREE.Mesh;
  const contMod0 = contRun.getObjectByName('ContRun_mod0_carcass') as THREE.Mesh;
  assert.ok(sepMod0 && contMod0);
  const sepVerts = (sepMod0.geometry as THREE.BufferGeometry).attributes.position.count;
  const contVerts = (contMod0.geometry as THREE.BufferGeometry).attributes.position.count;
  assert.ok(
    contVerts < sepVerts,
    `Child cabinet module under continuousToeKick should omit per-module toe-kick (${contVerts} < ${sepVerts})`,
  );
  const topMesh = contRun.getObjectByName('ContRun_top') as THREE.Mesh;
  assert.ok(topMesh, 'Expected ContRun_top holding continuous toe-kick & countertop');
  const topSlots: string[] = (topMesh.geometry as THREE.BufferGeometry).userData.materialSlots ?? [];
  assert.ok(topSlots.includes('cabinet_box'), 'Continuous toe-kick must be emitted on cabinet_box slot');
  assert.ok(
    topMesh.geometry.boundingBox!.min.y <= 0.002,
    `Continuous toe-kick should ground at y=0, got min.y=${topMesh.geometry.boundingBox!.min.y}`,
  );

  // Also test CabinetRunGeometry directly with a gap (e.g. freestanding range)
  const runGeo = new Interior.CabinetRunGeometry({
    modules: [
      {width: 0.6, fronts: [{type: 'doors', count: 2}]},
      {kind: 'gap', width: 0.76},
      {width: 0.6, fronts: [{type: 'doors', count: 2}]},
    ],
    continuousToeKick: true,
  });
  assert.ok(runGeo.boundingBox!.min.y <= 0.002);
}

testRailingCornerAndSlopeTransitionPosts();
testWindowDualFinishAndSmoothCircular();
testSectionalOverheadDoorWithToggleAnimation();
testVanityMirrorFrontLitAndRecessed();
testCabinetRunContinuousToeKick();
console.log('phase4_kit_polish_test: ALL PASSED');
