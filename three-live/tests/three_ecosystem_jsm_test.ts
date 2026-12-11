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
 * @fileoverview End-to-end Three.js ecosystem compatibility proof test.
 *
 * Verifies that unmodified upstream `three/examples/jsm/*` modules share a
 * single `THREE.BufferGeometry` prototype identity with `three-author` and
 * compile cleanly through `scene.toGLB()`, `scene.toUSDZ()`, and `parseGLB()`.
 */

import {RoundedBoxGeometry} from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import {TeapotGeometry} from 'three/examples/jsm/geometries/TeapotGeometry.js';
import {
  mergeGeometries,
  mergeVertices,
} from 'three/examples/jsm/utils/BufferGeometryUtils.js';

import {THREE} from '../src/three-author';
import {getLastConversionDiagnostics} from '../src/three-convert';
import {parseGLB} from '../src/three-view';

let passed = 0;
let failed = 0;

function assert(cond: boolean, name: string): void {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error(`FAIL: ${name}`);
  }
}

// 1. Single BufferGeometry identity across three-author and three/examples/jsm/*
const roundedBox = new RoundedBoxGeometry(1.2, 0.8, 1.0, 4, 0.12);
const teapot = new TeapotGeometry(0.45, 8, true, true, true, false, true);
assert(
  roundedBox instanceof THREE.BufferGeometry,
  'RoundedBoxGeometry is instanceof three-author THREE.BufferGeometry',
);
assert(
  teapot instanceof THREE.BufferGeometry,
  'TeapotGeometry is instanceof three-author THREE.BufferGeometry',
);
assert(
  roundedBox.attributes.position.count > 0 && teapot.attributes.position.count > 0,
  `JSM geometries produce non-empty vertices (roundedBox=${roundedBox.attributes.position.count}, teapot=${teapot.attributes.position.count})`,
);

// 2. BufferGeometryUtils.mergeGeometries + mergeVertices operate directly on JSM + core geometries
const pedestal = new THREE.CylinderGeometry(0.75, 0.85, 0.25, 24);
pedestal.translate(0, -0.525, 0);
const roundedNonIndexed = roundedBox.index ? roundedBox.toNonIndexed() : roundedBox.clone();
const pedestalNonIndexed = pedestal.index ? pedestal.toNonIndexed() : pedestal.clone();
const merged = mergeGeometries([roundedNonIndexed, pedestalNonIndexed], false);
assert(
  merged instanceof THREE.BufferGeometry &&
    merged.attributes.position.count ===
      roundedNonIndexed.attributes.position.count + pedestalNonIndexed.attributes.position.count,
  `BufferGeometryUtils.mergeGeometries combines JSM + core geometries (${merged?.attributes.position.count} verts)`,
);

const welded = mergeVertices(merged!, 1e-4);
assert(
  welded instanceof THREE.BufferGeometry &&
    welded.index !== null &&
    welded.attributes.position.count < merged!.attributes.position.count,
  `BufferGeometryUtils.mergeVertices welds duplicate vertices (${merged!.attributes.position.count} -> ${welded.attributes.position.count})`,
);

// 3. Full Scene -> GLB -> parseGLB round-trip with zero lowering warnings
const scene = new THREE.Scene();
scene.name = 'EcosystemJsmProofScene';

const baseMesh = new THREE.Mesh(
  welded,
  new THREE.MeshStandardMaterial({
    color: 0x3b82f6,
    roughness: 0.35,
    metalness: 0.15,
  }),
);
baseMesh.name = 'RoundedPedestal';
scene.add(baseMesh);

const teapotMesh = new THREE.Mesh(
  teapot,
  new THREE.MeshPhysicalMaterial({
    color: 0xe5e7eb,
    roughness: 0.15,
    metalness: 0.85,
    clearcoat: 0.6,
  }),
);
teapotMesh.name = 'UtahTeapot';
teapotMesh.position.set(0, 0.85, 0);
scene.add(teapotMesh);

const keyLight = new THREE.DirectionalLight(0xffffff, 2.2);
keyLight.position.set(3, 5, 4);
scene.add(keyLight);

const glb: Uint8Array = scene.toGLB();
assert(
  glb instanceof Uint8Array &&
    glb.byteLength > 1024 &&
    glb[0] === 0x67 &&
    glb[1] === 0x6c &&
    glb[2] === 0x54 &&
    glb[3] === 0x46,
  `scene.toGLB() emits valid binary glTF (${glb.byteLength} bytes)`,
);

const diags = getLastConversionDiagnostics();
assert(
  diags.length === 0,
  `zero lowering diagnostics emitted for JSM scene (got ${diags.length})`,
);

const parsed = parseGLB(glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength));
const nodeNames = (parsed.gltf.nodes ?? []).map((n: any) => n.name);
assert(
  nodeNames.includes('RoundedPedestal') && nodeNames.includes('UtahTeapot'),
  `parseGLB preserves both JSM mesh nodes (${nodeNames.join(', ')})`,
);
assert(
  (parsed.gltf.meshes?.length ?? 0) === 2,
  `parseGLB contains 2 meshes (got ${parsed.gltf.meshes?.length ?? 0})`,
);

// 4. Full Scene -> USDZ round-trip
const usdz: Uint8Array = scene.toUSDZ();
assert(
  usdz instanceof Uint8Array &&
    usdz.byteLength > 1024 &&
    usdz[0] === 0x50 &&
    usdz[1] === 0x4b &&
    usdz[2] === 0x03 &&
    usdz[3] === 0x04,
  `scene.toUSDZ() emits valid ZIP/USDZ archive (${usdz.byteLength} bytes)`,
);

console.log(`three_ecosystem_jsm_test: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
