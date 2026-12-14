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

import * as THREE from 'three';
import {
  extractMeshesFromGLB,
  glbToUSDZ,
  sceneToGLB,
} from '../src/three-convert.ts';

function assert(cond: unknown, msg: string): void {
  if (!cond) throw new Error(`Assertion failed: ${msg}`);
}

function parseGlbJson(glb: Uint8Array): {gltf: any; bin: ArrayBuffer} {
  const dv = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  assert(dv.getUint32(0, true) === 0x46546c67, 'valid GLB magic');
  const jsonLen = dv.getUint32(12, true);
  const gltf = JSON.parse(
    new TextDecoder().decode(glb.subarray(20, 20 + jsonLen)),
  );
  const binOff = 20 + jsonLen;
  const binLen = binOff + 8 <= glb.byteLength ? dv.getUint32(binOff, true) : 0;
  const bin = glb.buffer.slice(
    glb.byteOffset + binOff + 8,
    glb.byteOffset + binOff + 8 + binLen,
  );
  return {gltf, bin};
}

function run() {
  console.log('Running P1.1 Web GLB quantization tests...');

  const scene = new THREE.Scene();
  const sphereGeo = new THREE.SphereGeometry(1.2, 32, 24);
  const count = sphereGeo.attributes.position.count;
  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    colors[i * 3] = 0.2 + 0.6 * (i / count);
    colors[i * 3 + 1] = 0.5;
    colors[i * 3 + 2] = 0.8;
  }
  sphereGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));

  const mesh = new THREE.Mesh(
    sphereGeo,
    new THREE.MeshStandardMaterial({color: 0xffffff, vertexColors: true}),
  );
  mesh.name = 'QuantizedSphere';
  scene.add(mesh);

  const box = new THREE.Mesh(
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshStandardMaterial({color: 0x336699}),
  );
  box.name = 'QuantizedBox';
  box.position.set(3, 0, 0);
  scene.add(box);

  const rawGlb = sceneToGLB(scene);
  const quantGlb = sceneToGLB(scene, {compress: 'quantize'});

  assert(
    quantGlb.byteLength < rawGlb.byteLength,
    `Expected quantized GLB (${quantGlb.byteLength}) < raw GLB (${rawGlb.byteLength})`,
  );

  const {gltf, bin} = parseGlbJson(quantGlb);
  assert(
    Array.isArray(gltf.extensionsUsed) &&
      gltf.extensionsUsed.includes('KHR_mesh_quantization'),
    'extensionsUsed must include KHR_mesh_quantization',
  );
  assert(
    Array.isArray(gltf.extensionsRequired) &&
      gltf.extensionsRequired.includes('KHR_mesh_quantization'),
    'extensionsRequired must include KHR_mesh_quantization',
  );

  const prim = gltf.meshes[0].primitives[0];
  const normAcc = gltf.accessors[prim.attributes.NORMAL];
  const sphereUvAcc = gltf.accessors[prim.attributes.TEXCOORD_0];
  const colAcc = gltf.accessors[prim.attributes.COLOR_0];
  const idxAcc = gltf.accessors[prim.indices];
  const boxUvAcc = gltf.accessors[gltf.meshes[1].primitives[0].attributes.TEXCOORD_0];

  assert(
    normAcc.componentType === 5120 && normAcc.normalized === true,
    'NORMAL quantized to BYTE normalized',
  );
  assert(
    gltf.bufferViews[normAcc.bufferView].byteStride === 4,
    'NORMAL bufferView has 4-byte aligned byteStride',
  );
  assert(
    sphereUvAcc.componentType === 5126,
    'SphereGeometry pole-offset UVs outside [0,1] safely stay FLOAT32 without clipping',
  );
  assert(
    boxUvAcc.componentType === 5123 && boxUvAcc.normalized === true,
    'BoxGeometry TEXCOORD_0 in [0,1] quantized to UNSIGNED_SHORT normalized',
  );
  assert(
    colAcc.componentType === 5121 && colAcc.normalized === true,
    'COLOR_0 in [0,1] quantized to UNSIGNED_BYTE normalized',
  );
  assert(idxAcc.componentType === 5123, 'indices narrowed to UNSIGNED_SHORT');

  // Round-trip via extractMeshesFromGLB and glbToUSDZ
  const extracted = extractMeshesFromGLB({gltf, bin});
  assert(extracted.length === 2, 'extracted 2 meshes from quantized GLB');
  assert(
    extracted[0].normals.length === count * 3,
    'decoded full normals array from quantized GLB',
  );
  // Check a few unit normals remain normalized
  const nx = extracted[0].normals[0];
  const ny = extracted[0].normals[1];
  const nz = extracted[0].normals[2];
  const nLen = Math.hypot(nx, ny, nz);
  assert(Math.abs(nLen - 1.0) < 0.03, `decoded normal length ~1 (got ${nLen})`);

  const usdz = glbToUSDZ(quantGlb);
  assert(
    usdz.byteLength > 100 && usdz[0] === 0x50 && usdz[1] === 0x4b,
    'glbToUSDZ succeeds on quantized GLB',
  );

  console.log(
    `  ✓ sceneToGLB({ compress: 'quantize' }) shrunk ${rawGlb.byteLength} B -> ${quantGlb.byteLength} B and round-tripped cleanly to USDZ`,
  );
  console.log('All P1.1 Web quantization tests passed!');
}

run();
