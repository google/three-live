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
 * @fileoverview Prepares GLB models for `PrefabView`: checks the file and bakes
 * each mesh into model space. Needs no GPU.
 */

import {BufferAttribute, BufferGeometry, Vector4} from 'three';
import type {InterleavedBufferAttribute, Mesh, SkinnedMesh} from 'three';

const GEOMETRY_ATTRIBUTES = [
  'position', 'normal', 'tangent', 'uv', 'uv1', 'uv2', 'uv3', 'color',
] as const;

/** GLB files must be self-contained, so a model can't make the page fetch a URL. */
export function checkSelfContained(glb: Uint8Array): void {
  const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  if (glb.byteLength < 20 || view.getUint32(0, true) !== 0x46546c67) {
    throw new Error('not a GLB file');
  }
  const jsonLength = view.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + jsonLength)));
  for (const item of [...(json.buffers ?? []), ...(json.images ?? [])]) {
    if (typeof item.uri === 'string' && !item.uri.startsWith('data:')) {
      throw new Error(`external file "${item.uri}" isn't supported; embed it in the GLB`);
    }
  }
  if (json.extensionsUsed?.includes('EXT_mesh_gpu_instancing')) {
    throw new Error("EXT_mesh_gpu_instancing isn't supported; merge the copies into one mesh");
  }
}

/** Quantized or interleaved data can't be transformed in place, so copy it to plain floats. */
function toFloats(source: BufferAttribute | InterleavedBufferAttribute): BufferAttribute {
  const {count, itemSize} = source;
  const out = new Float32Array(count * itemSize);
  for (let i = 0; i < count; i++) {
    for (let c = 0; c < itemSize; c++) out[i * itemSize + c] = source.getComponent(i, c);
  }
  return new BufferAttribute(out, itemSize);
}

/**
 * Moves a mesh's vertices into model space, so every mesh of a prefab can use
 * the same instance matrices. Skinned meshes keep the pose stored in the file.
 */
export function bakeGeometry(mesh: Mesh): BufferGeometry {
  const geometry = new BufferGeometry();
  for (const name of GEOMETRY_ATTRIBUTES) {
    const attribute = mesh.geometry.getAttribute(name);
    if (attribute) geometry.setAttribute(name, toFloats(attribute));
  }
  const position = geometry.getAttribute('position') as BufferAttribute;
  let index = mesh.geometry.index?.clone() ?? null;
  if ((mesh as SkinnedMesh).isSkinnedMesh) {
    const v = new Vector4();
    for (const name of ['position', 'normal', 'tangent'] as const) {
      const attribute = geometry.getAttribute(name) as BufferAttribute | undefined;
      if (!attribute) continue;
      for (let i = 0; i < attribute.count; i++) {
        v.fromBufferAttribute(attribute, i);
        v.w = name === 'position' ? 1 : 0;
        (mesh as SkinnedMesh).applyBoneTransform(i, v);
        attribute.setXYZ(i, v.x, v.y, v.z);
      }
    }
  }
  geometry.applyMatrix4(mesh.matrixWorld);
  if (mesh.matrixWorld.determinant() < 0) {
    // A mirrored node turns triangles inside out, so swap two corners of each.
    index ??= new BufferAttribute(Uint32Array.from({length: position.count}, (_, i) => i), 1);
    for (let i = 0; i + 2 < index.count; i += 3) {
      const a = index.getX(i);
      index.setX(i, index.getX(i + 2));
      index.setX(i + 2, a);
    }
  }
  geometry.setIndex(index);
  return geometry;
}
