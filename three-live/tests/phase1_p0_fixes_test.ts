/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Unit tests for Phase 1 platform fixes:
 *  - P0.1: Non-mesh scene-graph node TRS sync in `ThreeView.syncMeshesToThree()`
 *          and `InteractivityVM.onNodeTransformChange`.
 *  - P0.2: Web Worker sandbox kit allowlist (`landscape`, `furniture`, `lighting`)
 *          and non-fatal `undefined` probe on optional plugin namespaces (`THREE.AOBaker`)
 *          while preserving strict `TL110` errors for typos/unknown symbols.
 *  - P0.3: Shadow-map invalidation in `ThreeView.syncMeshesToThree()` when mesh
 *          visibility or cutaway `castShadow` changes.
 */

import * as assert from 'assert';
import * as RawThree from 'three';

import {parseGLB} from '../src/glb-utils';
import {mat3NormalFromMat4, mat4Create, resolveNodeWorldMatrices} from '../src/math';
import {InteractivityVM} from '../src/plugins/interactivity';
import {getSandboxKitSrc, parseSandboxKits} from '../src/sandbox-runner';
import {
  clearAuthorDiagnostics,
  getAuthorDiagnostics,
  THREE,
} from '../src/three-author';
import {sceneToGLB} from '../src/three-convert';
import {
  ThreeLiveUnsupportedAPIError,
  wrapThreeNamespaceWithDiagnostics,
} from '../src/three-diagnostics';
import {ThreeView} from '../src/three-js-view';

let passed = 0;

function test(name: string, fn: () => void): void {
  fn();
  passed++;
  console.log(`  ✓ ${name}`);
}

console.log('Running Phase 1 (P0.1 / P0.2 / P0.3) platform fix tests...');

test('P0.1: InteractivityVM emits onNodeTransformChange for non-mesh pivot and ThreeView syncs Group + host child without double-transform', () => {
  // Author a scene with non-mesh PivotGroup -> DoorLeaf mesh, toggled via KHR_interactivity
  const sc = new THREE.Scene();
  const pivot = new THREE.Group();
  pivot.name = 'PivotGroup';
  pivot.position.set(1, 0, 2);
  pivot.userData.interactivity = {
    onSelect: [
      {
        action: 'toggleTransform',
        property: 'rotation',
        from: [0, 0, 0, 1],
        to: [0, Math.SQRT1_2, 0, Math.SQRT1_2],
        duration: 0,
      },
    ],
  };
  const leaf = new THREE.Mesh(
    new THREE.BoxGeometry(0.9, 2.0, 0.05),
    new THREE.MeshStandardMaterial({color: 0x8b5a2b}),
  );
  leaf.name = 'DoorLeaf';
  leaf.position.set(0.45, 1.0, 0);
  pivot.add(leaf);
  sc.add(pivot);

  const {gltf} = parseGLB(sceneToGLB(sc));
  const graph = gltf.extensions?.KHR_interactivity?.graphs?.[0];
  assert.ok(graph, 'Expected compiled KHR_interactivity graph');

  // tslint:disable-next-line:no-any
  const pivotIdx = gltf.nodes.findIndex((n: any) => n.name === 'PivotGroup');
  // tslint:disable-next-line:no-any
  const leafIdx = gltf.nodes.findIndex((n: any) => n.name === 'DoorLeaf');
  assert.ok(pivotIdx >= 0 && leafIdx >= 0, 'Expected PivotGroup and DoorLeaf nodes');

  // Build real Three.js hierarchy mirroring GLTFLoader output + a host-attached non-glTF child
  const modelRoot = new RawThree.Group();
  modelRoot.matrixAutoUpdate = false;
  const pivotObj = new RawThree.Group();
  pivotObj.name = 'PivotGroup';
  pivotObj.position.set(1, 0, 2);
  const leafObj = new RawThree.Mesh(new RawThree.BoxGeometry(0.9, 2.0, 0.05));
  leafObj.name = 'DoorLeaf';
  leafObj.position.set(0.45, 1.0, 0);
  const hostHotspot = new RawThree.Object3D();
  hostHotspot.name = 'HostHotspot';
  hostHotspot.position.set(0.9, 1.0, 0);
  pivotObj.add(leafObj, hostHotspot);
  modelRoot.add(pivotObj);
  modelRoot.updateMatrixWorld(true);

  const initialWm = resolveNodeWorldMatrices(gltf);
  const leafEntry = {
    name: 'DoorLeaf',
    nodeIndex: leafIdx,
    visible: true,
    object3d: leafObj,
    transform: new Float32Array(initialWm[leafIdx]),
    _lastTransform: new Float32Array(initialWm[leafIdx]),
    normalMatrix: new Float32Array(9),
  };
  mat3NormalFromMat4(leafEntry.normalMatrix, leafEntry.transform);

  let shadowInvalidations = 0;
  const fakeView: Record<string, unknown> = {
    turntableRotation: 0,
    lastAppliedTurntable: 0,
    lastAppliedPivotX: 0,
    lastAppliedPivotZ: 0,
    bounds: {center: [0, 0, 0]},
    lastShadowSwing: {x: 0, z: 0, pad: 0},
    turntableSwing: () => ({x: 0, z: 0, pad: 0}),
    getTurntablePivot: () => [0, 0, 0],
    modelRoot,
    modelRootMatrix: mat4Create(),
    nodeObjects: gltf.nodes.map((_: unknown, i: number) =>
      i === pivotIdx ? pivotObj : i === leafIdx ? leafObj : null,
    ),
    syncOrder: [
      {kind: 'nonMesh', nodeIdx: pivotIdx},
      {kind: 'mesh', meshIdx: 0},
    ],
    worldMatrices: initialWm.map((m) => new Float32Array(m)),
    lastNodeWorldMatrices: initialWm.map((m) => new Float32Array(m)),
    meshes: [leafEntry],
    syntheticMeshMap: new Map(),
    cutawayEnabled: false,
    renderer: {shadowMap: {enabled: true}},
    tmpMat4: new RawThree.Matrix4(),
    tmpMat4B: new RawThree.Matrix4(),
    invalidateShadowMap: () => {
      shadowInvalidations++;
    },
    render: () => {},
  };

  // Wire InteractivityVM and subscribe to onNodeTransformChange
  const vm = new InteractivityVM(fakeView, gltf, graph);
  const receivedChanges: Array<{nodeIndex: number; rotation: number[]}> = [];
  vm.onNodeTransformChange = (nodeIndex, trs) => {
    receivedChanges.push({nodeIndex, rotation: trs.rotation});
  };

  // Click descendant DoorLeaf -> parent PivotGroup's pointer/onSelect fires
  vm.fireOnSelect({meshIndex: 0, nodeIndex: leafIdx});
  assert.strictEqual(receivedChanges.length, 1, 'Expected onNodeTransformChange for PivotGroup');
  assert.strictEqual(receivedChanges[0].nodeIndex, pivotIdx, 'Expected PivotGroup nodeIndex');

  // Invoke real ThreeView.prototype.syncMeshesToThree
  // tslint:disable-next-line:no-any
  (ThreeView.prototype as any).syncMeshesToThree.call(fakeView, [0, 1, 5], false);

  // Verify PivotGroup quaternion rotated ~90 deg around Y
  const euler = new RawThree.Euler().setFromQuaternion(pivotObj.quaternion, 'YXZ');
  assert.ok(
    Math.abs(euler.y - Math.PI / 2) < 1e-3,
    `Expected PivotGroup yaw ~PI/2, got ${euler.y}`,
  );
  // Verify host-attached non-glTF child updated in world space:
  // Pivot at (1,0,2), rotated +90 deg around Y maps local +X (0.9,1,0) -> (1, 1, 2 - 0.9) = (1, 1, 1.1)
  const hotspotWorld = new RawThree.Vector3();
  hostHotspot.getWorldPosition(hotspotWorld);
  assert.ok(
    Math.abs(hotspotWorld.x - 1.0) < 1e-3 && Math.abs(hotspotWorld.z - 1.1) < 1e-3,
    `Expected HostHotspot world pos (1,1,1.1), got (${hotspotWorld.x.toFixed(3)}, ${hotspotWorld.y.toFixed(3)}, ${hotspotWorld.z.toFixed(3)})`,
  );
  // Verify DoorLeaf world position matches wm[leafIdx] with ZERO double-transform:
  // local (0.45, 1, 0) rotated +90 deg around Y -> (1, 1, 2 - 0.45) = (1, 1, 1.55)
  const leafWorld = new RawThree.Vector3().setFromMatrixPosition(leafObj.matrixWorld);
  assert.ok(
    Math.abs(leafWorld.x - 1.0) < 1e-3 && Math.abs(leafWorld.z - 1.55) < 1e-3,
    `Expected DoorLeaf world pos (1,1,1.55) without double transform, got (${leafWorld.x.toFixed(3)}, ${leafWorld.y.toFixed(3)}, ${leafWorld.z.toFixed(3)})`,
  );
  assert.strictEqual(shadowInvalidations, 1, 'Expected shadow map invalidation after transform change');
});

test('P0.1 audit regression: mesh parent -> non-mesh child socket avoids double-transform, and zero-scale parent preserves child local TRS', () => {
  // 1. Mesh parent (ArmMesh) -> non-mesh child (HandSocket at local [1, 0, 0])
  const modelRoot = new RawThree.Group();
  modelRoot.matrixAutoUpdate = false;
  const armMesh = new RawThree.Mesh(new RawThree.BoxGeometry(1, 0.2, 0.2));
  const handSocket = new RawThree.Group();
  handSocket.position.set(1, 0, 0);
  armMesh.add(handSocket);
  modelRoot.add(armMesh);
  modelRoot.updateMatrixWorld(true);

  const idMat = mat4Create();
  const initHand = new RawThree.Matrix4().makeTranslation(1, 0, 0).elements;
  const rot90 = new RawThree.Matrix4().makeRotationY(Math.PI / 2);
  const newHand = new RawThree.Matrix4().multiplyMatrices(
    rot90,
    new RawThree.Matrix4().makeTranslation(1, 0, 0),
  );

  const armEntry = {
    name: 'ArmMesh',
    nodeIndex: 0,
    visible: true,
    object3d: armMesh,
    transform: new Float32Array(rot90.elements),
    _lastTransform: new Float32Array(idMat),
    normalMatrix: new Float32Array(9),
  };

  const fakeView: Record<string, unknown> = {
    turntableRotation: 0,
    lastAppliedTurntable: 0,
    lastAppliedPivotX: 0,
    lastAppliedPivotZ: 0,
    bounds: {center: [0, 0, 0]},
    lastShadowSwing: {x: 0, z: 0, pad: 0},
    turntableSwing: () => ({x: 0, z: 0, pad: 0}),
    getTurntablePivot: () => [0, 0, 0],
    modelRoot,
    modelRootMatrix: mat4Create(),
    nodeObjects: [armMesh, handSocket],
    syncOrder: [
      {kind: 'mesh', meshIdx: 0},
      {kind: 'nonMesh', nodeIdx: 1},
    ],
    worldMatrices: [new Float32Array(rot90.elements), new Float32Array(newHand.elements)],
    lastNodeWorldMatrices: [new Float32Array(idMat), new Float32Array(initHand)],
    meshes: [armEntry],
    syntheticMeshMap: new Map(),
    cutawayEnabled: false,
    renderer: {shadowMap: {enabled: true}},
    tmpMat4: new RawThree.Matrix4(),
    tmpMat4B: new RawThree.Matrix4(),
    invalidateShadowMap: () => {},
  };

  // tslint:disable-next-line:no-any
  (ThreeView.prototype as any).syncMeshesToThree.call(fakeView, [0, 1, 5], false);
  // Simulate renderer.render() calling scene.updateMatrixWorld()
  modelRoot.updateMatrixWorld(true);

  // HandSocket at local (1,0,0) rotated +90 deg Y must land at (0, 0, -1), NOT (-1, 0, 0) double-rotated!
  const handWorld = new RawThree.Vector3();
  handSocket.getWorldPosition(handWorld);
  assert.ok(
    Math.abs(handWorld.x) < 1e-3 && Math.abs(handWorld.z - -1.0) < 1e-3,
    `Expected HandSocket at (0,0,-1) without double transform, got (${handWorld.x.toFixed(3)}, ${handWorld.y.toFixed(3)}, ${handWorld.z.toFixed(3)})`,
  );
  assert.ok(
    Math.abs(handSocket.position.x - 1.0) < 1e-3 && Math.abs(handSocket.position.z) < 1e-3,
    `Expected HandSocket local position to remain (1,0,0), got (${handSocket.position.x.toFixed(3)}, ${handSocket.position.z.toFixed(3)})`,
  );

  // 2. Zero-scale singular parent must not clobber child's local TRS to (0,0,0)
  armMesh.scale.set(0, 0, 0);
  armMesh.matrix.makeScale(0, 0, 0);
  armMesh.matrixWorld.makeScale(0, 0, 0);
  (fakeView.worldMatrices as Float32Array[])[1] = new Float32Array(
    new RawThree.Matrix4().makeTranslation(0, 0, 0).elements,
  );
  // tslint:disable-next-line:no-any
  (ThreeView.prototype as any).syncMeshesToThree.call(fakeView, [0, 1, 5], false);
  assert.ok(
    Math.abs(handSocket.position.x - 1.0) < 1e-3 && handSocket.scale.x > 0.5,
    `Zero-scale parent must preserve child local TRS, got pos=${handSocket.position.x}, scale=${handSocket.scale.x}`,
  );
});

test('P0.2: SANDBOX_KIT_NAMES accepts landscape, furniture, and lighting add-on; probing THREE.AOBaker returns undefined without TL110', () => {
  const engine = 'https://cdn.example/dist/three-live-sandbox-engine.min.js';
  assert.deepStrictEqual(
    parseSandboxKits('architecture, interior, landscape, furniture, lighting'),
    ['architecture', 'interior', 'landscape', 'furniture', 'lighting'],
  );
  assert.deepStrictEqual(
    parseSandboxKits('landscape, furniture, all, lighting'),
    ['all', 'lighting'],
  );
  assert.strictEqual(
    getSandboxKitSrc('landscape', engine),
    'https://cdn.example/dist/three-live-kit-landscape.min.js',
  );
  assert.strictEqual(
    getSandboxKitSrc('furniture', engine),
    'https://cdn.example/dist/three-live-kit-furniture.min.js',
  );
  assert.strictEqual(
    getSandboxKitSrc('lighting', engine),
    'https://cdn.example/dist/three-live-lighting.min.js',
  );
  assert.strictEqual(getSandboxKitSrc('unknown-kit', engine), null);

  // Probing optional namespaces on strict diagnostics proxy must return undefined without TL110
  clearAuthorDiagnostics();
  const strictProxy = wrapThreeNamespaceWithDiagnostics({BoxGeometry: class {}});
  assert.strictEqual((strictProxy as Record<string, unknown>)['AOBaker'], undefined);
  assert.strictEqual((strictProxy as Record<string, unknown>)['Landscape'], undefined);
  assert.strictEqual((strictProxy as Record<string, unknown>)['Furniture'], undefined);
  assert.strictEqual(
    getAuthorDiagnostics().filter((d) => d.code === 'TL110').length,
    0,
    'Optional plugin namespace probe must not record TL110',
  );

  // Probing THREE.AOBaker directly on author proxy when lighting is not installed must not throw
  assert.doesNotThrow(() => {
    // eslint-disable-next-line @typescript-eslint/no-unused-expressions
    if (THREE.AOBaker) {
      // ok if installed
    }
  });
  assert.strictEqual(
    getAuthorDiagnostics().filter((d) => d.code === 'TL110').length,
    0,
    'THREE.AOBaker probe must not record TL110',
  );

  // Unknown typos MUST still throw strict TL110
  assert.throws(
    () => (strictProxy as Record<string, unknown>)['BoxGeometery'],
    (err: unknown) => err instanceof ThreeLiveUnsupportedAPIError && err.code === 'TL110',
  );
  assert.throws(
    () => THREE.DefinitelyNotARealSymbol,
    (err: unknown) => err instanceof ThreeLiveUnsupportedAPIError && err.code === 'TL110',
  );
  clearAuthorDiagnostics();
});

test('P0.3: ThreeView.syncMeshesToThree invalidates cached shadow map on visibility toggles (layers / KHR_node_visibility)', () => {
  const modelRoot = new RawThree.Group();
  modelRoot.matrixAutoUpdate = false;
  const meshObj = new RawThree.Mesh(new RawThree.BoxGeometry(1, 1, 1));
  meshObj.visible = true;
  meshObj.castShadow = true;
  modelRoot.add(meshObj);
  modelRoot.updateMatrixWorld(true);

  const idMat = mat4Create();
  const entry = {
    name: 'WallMesh',
    nodeIndex: 0,
    visible: true,
    object3d: meshObj,
    transform: new Float32Array(idMat),
    _lastTransform: new Float32Array(idMat),
    normalMatrix: new Float32Array(9),
  };

  let shadowInvalidations = 0;
  const fakeView: Record<string, unknown> = {
    turntableRotation: 0,
    lastAppliedTurntable: 0,
    lastAppliedPivotX: 0,
    lastAppliedPivotZ: 0,
    bounds: {center: [0, 0, 0]},
    lastShadowSwing: {x: 0, z: 0, pad: 0},
    turntableSwing: () => ({x: 0, z: 0, pad: 0}),
    getTurntablePivot: () => [0, 0, 0],
    modelRoot,
    modelRootMatrix: mat4Create(),
    nodeObjects: [meshObj],
    syncOrder: [{kind: 'mesh', meshIdx: 0}],
    worldMatrices: [new Float32Array(idMat)],
    lastNodeWorldMatrices: [new Float32Array(idMat)],
    meshes: [entry],
    syntheticMeshMap: new Map(),
    cutawayEnabled: false,
    renderer: {shadowMap: {enabled: true}},
    tmpMat4: new RawThree.Matrix4(),
    tmpMat4B: new RawThree.Matrix4(),
    invalidateShadowMap: () => {
      shadowInvalidations++;
    },
  };

  // Steady-state frame: no shadow invalidation
  // tslint:disable-next-line:no-any
  (ThreeView.prototype as any).syncMeshesToThree.call(fakeView, [0, 1, 5], false);
  assert.strictEqual(shadowInvalidations, 0, 'Steady-state frame must not invalidate shadows');

  // Hide mesh (e.g., layer off or KHR_node_visibility = false): MUST invalidate shadows
  entry.visible = false;
  // tslint:disable-next-line:no-any
  (ThreeView.prototype as any).syncMeshesToThree.call(fakeView, [0, 1, 5], false);
  assert.strictEqual(meshObj.visible, false, 'Mesh object must become hidden');
  assert.strictEqual(shadowInvalidations, 1, 'Hiding mesh must invalidate cached shadow map');

  // Repeated hidden frame: no redundant invalidation
  // tslint:disable-next-line:no-any
  (ThreeView.prototype as any).syncMeshesToThree.call(fakeView, [0, 1, 5], false);
  assert.strictEqual(shadowInvalidations, 1, 'Steady-state hidden frame must not re-invalidate shadows');

  // Show mesh again: MUST invalidate shadows
  entry.visible = true;
  // tslint:disable-next-line:no-any
  (ThreeView.prototype as any).syncMeshesToThree.call(fakeView, [0, 1, 5], false);
  assert.strictEqual(meshObj.visible, true, 'Mesh object must become visible');
  assert.strictEqual(shadowInvalidations, 2, 'Showing mesh must invalidate cached shadow map');
});

console.log(`All ${passed} Phase 1 platform fix tests passed!`);
