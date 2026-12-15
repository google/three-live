/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Tests `embedGltfDataUriImages` (base64 `data:image/*` URIs →
 * 4-byte aligned GLB BIN bufferViews) and that `sceneToGLB` emits no image
 * data URIs on any platform.
 */

import {embedGltfDataUriImages} from '../src/glb-image-embed';
import {parseGLB} from '../src/glb-utils';
import {THREE} from '../src/three-author';
import {sceneToGLB} from '../src/three-convert';

// tslint:disable-next-line:no-any
const T = THREE as any;

let passed = 0;
let failed = 0;
function check(cond: unknown, msg: string, detail = ''): void {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error(`   ❌ [FAIL] ${msg}${detail ? ` — ${detail}` : ''}`);
  }
}

const b64 = (bytes: number[]) => Buffer.from(bytes).toString('base64');
const PNG_A = [137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3];
const JPG_B = [255, 216, 255, 224, 9, 9];

// 1. Basic embedding, dedupe, alignment, mime normalization.
{
  const uriA = `data:image/png;base64,${b64(PNG_A)}`;
  const gltf = {
    asset: {version: '2.0'},
    buffers: [{byteLength: 5}],
    bufferViews: [{buffer: 0, byteOffset: 0, byteLength: 5}],
    images: [
      {uri: uriA, name: 'a'},
      {uri: `data:image/jpg;base64,${b64(JPG_B)}`},
      {uri: uriA},
      {bufferView: 0, mimeType: 'image/png'},
      {uri: 'data:image/png;base64,@@@not-base64'},
    ],
  };
  const bin = new Uint8Array([1, 2, 3, 4, 5]);
  const {gltf: out, bin: outBin} = embedGltfDataUriImages(gltf, bin);
  // tslint:disable-next-line:no-any
  const o = out as any;
  check(o.images[0].bufferView === 1 && o.images[0].mimeType === 'image/png' && !('uri' in o.images[0]), 'PNG URI → bufferView');
  check(o.images[0].name === 'a', 'Other image fields preserved');
  check(o.images[1].mimeType === 'image/jpeg', 'image/jpg normalized to image/jpeg');
  check(o.images[2].bufferView === o.images[0].bufferView, 'Identical URIs share one bufferView');
  check(o.images[3].bufferView === 0, 'Existing bufferView images untouched');
  check(typeof o.images[4].uri === 'string', 'Malformed base64 left as-is');
  check(o.bufferViews.length === 3, 'Two new bufferViews appended', String(o.bufferViews.length));
  const bvA = o.bufferViews[o.images[0].bufferView];
  const bvB = o.bufferViews[o.images[1].bufferView];
  check(bvA.byteOffset % 4 === 0 && bvB.byteOffset % 4 === 0, 'bufferViews 4-byte aligned');
  check(
    Array.from(outBin.subarray(bvA.byteOffset, bvA.byteOffset + bvA.byteLength)).join() === PNG_A.join(),
    'PNG bytes copied verbatim',
  );
  check(
    Array.from(outBin.subarray(bvB.byteOffset, bvB.byteOffset + bvB.byteLength)).join() === JPG_B.join(),
    'JPEG bytes copied verbatim',
  );
  check(Array.from(outBin.subarray(0, 5)).join() === '1,2,3,4,5', 'Original BIN prefix preserved');
  check(Array.from(bin).join() === '1,2,3,4,5' && bin.length === 5, 'Input BIN not mutated');
  check(o.buffers[0].byteLength === outBin.byteLength && outBin.byteLength % 4 === 0, 'buffers[0].byteLength updated & padded');
}

// 2. No buffers yet → buffers[0] created; external-URI buffer → skipped.
{
  const {gltf: o1, bin: b1} = embedGltfDataUriImages(
    {images: [{uri: `data:image/png;base64,${b64(PNG_A)}`}]},
    new Uint8Array(0),
  );
  // tslint:disable-next-line:no-any
  check((o1 as any).buffers?.[0]?.byteLength === b1.byteLength && b1.byteLength >= PNG_A.length, 'Creates buffers[0] when absent');
  const ext = {buffers: [{uri: 'x.bin', byteLength: 4}], images: [{uri: `data:image/png;base64,${b64(PNG_A)}`}]};
  embedGltfDataUriImages(ext, new Uint8Array(4));
  check(typeof ext.images[0].uri === 'string', 'Skips when buffers[0] is external');
}

// 3. sceneToGLB stores textures in BIN and is smaller than the base64 JSON equivalent.
{
  const px = new Uint8Array(32 * 32 * 4);
  for (let i = 0; i < px.length; i++) px[i] = (i * 37) & 255;
  const tex = new T.DataTexture(px, 32, 32);
  tex.needsUpdate = true;
  const scene = new T.Scene();
  scene.add(new T.Mesh(new T.BoxGeometry(1, 1, 1), new T.MeshStandardMaterial({map: tex})));
  const glb = sceneToGLB(scene);
  const parsed = parseGLB(glb);
  // tslint:disable-next-line:no-any
  const j = parsed.gltf as any;
  const jsonText = JSON.stringify(j);
  check(!/data:image\//.test(jsonText), 'sceneToGLB JSON contains no data:image URIs');
  check(j.images?.length === 1 && typeof j.images[0].bufferView === 'number', 'sceneToGLB image uses bufferView');
  const bv = j.bufferViews[j.images[0].bufferView];
  check(bv.byteOffset + bv.byteLength <= (parsed.bin?.byteLength ?? 0), 'Image bufferView lies within BIN');
}

console.log(`\n=== glb_image_embed_test.ts: ${passed} passed, ${failed} failed ===`);
if (failed > 0) process.exit(1);
