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
 * @fileoverview In-memory `GLBData` -> `GLTFLoader` parsing used by
 * `ThreeJsView.loadGLBData` (no `.glb` packing / JSON re-parse).
 */

import assert from 'node:assert/strict';
import * as THREE from 'three';
import {GLTFLoader} from 'three/examples/jsm/loaders/GLTFLoader.js';

import {packGLBDataToArrayBuffer, type GLBData} from '../src/glb-utils';
import {canParseInMemory, parseGLBDataWithLoader} from '../src/gltf-structured';
import {decodeStoredPngRgba} from '../src/raw-image';
import THREE_AUTHOR, {sceneToCanvas3D} from '../src/three-author';

function buildScene(meshes: number) {
  const T = THREE_AUTHOR as any;
  const scene = new T.Scene();
  const group = new T.Group();
  group.name = 'Props';
  for (let i = 0; i < meshes; i++) {
    const m = new T.Mesh(
      i % 2 ? new T.SphereGeometry(0.4, 12, 8) : new T.BoxGeometry(0.6, 0.8, 0.6),
      new T.MeshStandardMaterial({color: 0x3366ff + i, roughness: 0.4}),
    );
    m.name = `Prop_${i}`;
    m.position.set((i % 10) * 1.2, Math.floor(i / 10) * 1.2, 0);
    group.add(m);
  }
  scene.add(group);
  return sceneToCanvas3D(scene) as GLBData;
}

function parsePacked(loader: GLTFLoader, data: GLBData): Promise<any> {
  return new Promise((res, rej) =>
    loader.parse(packGLBDataToArrayBuffer(data), '', res, rej),
  );
}

function summarize(gltf: any) {
  const out: string[] = [];
  gltf.scene.updateMatrixWorld(true);
  gltf.scene.traverse((o: any) => {
    if (!o.isMesh) return;
    const pos = o.geometry.getAttribute('position');
    const wp = new THREE.Vector3().setFromMatrixPosition(o.matrixWorld);
    out.push(
      [
        o.name,
        pos.count,
        o.geometry.index?.count ?? 0,
        o.material.color.getHexString(),
        wp.toArray().map((v: number) => v.toFixed(3)).join(','),
      ].join('|'),
    );
  });
  return out.sort();
}

async function run() {
  console.log('=== gltf_structured_test ===');
  const loader = new GLTFLoader();

  // 1. Same scene graph as packing a .glb.
  const data = buildScene(24);
  assert.ok(canParseInMemory(data));
  const packed = await parsePacked(loader, data);
  const inMemory = await parseGLBDataWithLoader(loader, data);
  assert.deepEqual(summarize(inMemory), summarize(packed));
  assert.equal(summarize(inMemory).length, 24);
  console.log('  PASS: in-memory parse matches packed .glb parse');

  // 2. The loader stays usable for regular .glb parses and concurrent loads.
  const [a, b, c] = await Promise.all([
    parseGLBDataWithLoader(loader, buildScene(3)),
    parseGLBDataWithLoader(loader, buildScene(5)),
    parsePacked(loader, buildScene(7)),
  ]);
  assert.equal(summarize(a).length, 3);
  assert.equal(summarize(b).length, 5);
  assert.equal(summarize(c).length, 7);
  console.log('  PASS: concurrent in-memory and packed parses on one loader');

  // 3. Raw RGBA8 images (structured sandbox payloads) upload as DataTextures.
  {
    const T = THREE_AUTHOR as any;
    const scene = new T.Scene();
    const px = new Uint8Array(4 * 2 * 4).map((_, i) => (i * 37) & 255);
    const tex = new T.DataTexture(px, 4, 2, T.RGBAFormat);
    tex.needsUpdate = true;
    const m = new T.Mesh(new T.PlaneGeometry(1, 1), new T.MeshStandardMaterial({map: tex}));
    m.name = 'Poster';
    scene.add(m);
    const data = sceneToCanvas3D(scene) as GLBData;
    // Do what the sandbox worker does in structured mode.
    const uri: string = data.gltf.images[0].uri;
    const decoded = decodeStoredPngRgba(
      Uint8Array.from(atob(uri.split(',')[1]), (c) => c.charCodeAt(0)),
    )!;
    assert.ok(decoded, 'engine textures are stored PNGs');
    const rawData: GLBData = {
      ...data,
      gltf: {...data.gltf, images: [{mimeType: 'image/png', extras: {threeLiveRawImage: true}}]},
      rawImages: [decoded],
    };
    assert.ok(canParseInMemory(rawData));
    const gltf = await parseGLBDataWithLoader(loader, rawData);
    let map: any = null;
    gltf.scene.traverse((o: any) => {
      if (o.isMesh && o.name === 'Poster') map = o.material.map;
    });
    assert.ok(map instanceof THREE.DataTexture, 'raw image -> DataTexture');
    assert.equal(map.image.width, 4);
    assert.equal(map.image.height, 2);
    assert.deepEqual(Array.from(map.image.data), Array.from(decoded.data));
    assert.equal(map.colorSpace, THREE.SRGBColorSpace, 'GLTFLoader still assigns color space');
    assert.equal(map.flipY, false);
    console.log('  PASS: raw RGBA8 images load as DataTextures in memory');
  }

  // 4. Falls back to packing when the data can't be parsed in memory.
  const external = {...data, gltf: {...data.gltf, buffers: [{uri: 'x.bin', byteLength: 4}]}};
  assert.equal(canParseInMemory(external as GLBData), false);
  assert.equal(canParseInMemory({gltf: data.gltf} as any), false);
  console.log('  PASS: canParseInMemory guards');

  // 5. Timing (informational).
  const big = buildScene(100);
  const time = async (fn: () => Promise<unknown>) => {
    await fn();
    const t0 = performance.now();
    for (let i = 0; i < 10; i++) await fn();
    return (performance.now() - t0) / 10;
  };
  const packedMs = await time(() => parsePacked(loader, big));
  const memMs = await time(() => parseGLBDataWithLoader(loader, big));
  console.log(
    `  INFO: 100-mesh scene GLTFLoader load: packed ${packedMs.toFixed(2)} ms, in-memory ${memMs.toFixed(2)} ms`,
  );
  console.log('gltf_structured_test: all passed');
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
