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
 * @fileoverview Phase 5a tests for zero-copy structured GLB export
 * (`rawImages: true`, single-pass bin assembly, subarray attribute views) and
 * deferred native AO security boundary (`setDeferredNativeAO` / `takeDeferredNativeAO`).
 */

import assert from 'node:assert/strict';
import {GLTFLoader} from 'three/examples/jsm/loaders/GLTFLoader.js';

import {
  packGLBDataToArrayBuffer,
  type GLBData,
} from '../src/glb-utils';
import {
  canParseInMemory,
  parseGLBDataWithLoader,
} from '../src/gltf-structured';
import {installProceduralExtension} from '../src/plugins/procedural';
import {getSharedRegistry} from '../src/plugin';
import THREE_AUTHOR, {sceneToCanvas3D, sceneToGLB} from '../src/three-author';
import {
  compileToGLB,
  setDeferredNativeAO,
  takeDeferredNativeAO,
} from '../src/compiler-bundle';

async function runTests() {
  const T = THREE_AUTHOR as any;
  installProceduralExtension(T, getSharedRegistry());

  // 1. Direct rawImages structured export bypasses PNG/Base64 for DataTexture & CanvasTexture
  {
    const scene = new T.Scene();

    // 4x2 DataTexture with distinct top/bottom colors to verify flipY pixel order
    const dtPixels = new Uint8Array(4 * 2 * 4);
    for (let x = 0; x < 4; x++) {
      // row 0 (bottom in OpenGL / flipped to bottom when flipY=true): red
      dtPixels[x * 4] = 255;
      dtPixels[x * 4 + 1] = 10;
      dtPixels[x * 4 + 2] = 20;
      dtPixels[x * 4 + 3] = 255;
      // row 1: blue
      const o = (4 + x) * 4;
      dtPixels[o] = 30;
      dtPixels[o + 1] = 40;
      dtPixels[o + 2] = 250;
      dtPixels[o + 3] = 255;
    }
    const dataTex = new T.DataTexture(dtPixels, 4, 2);
    dataTex.flipY = true;
    dataTex.needsUpdate = true;

    const canvas = (globalThis as any).document?.createElement
      ? (globalThis as any).document.createElement('canvas')
      : new T.VirtualCanvas(8, 8);
    canvas.width = 8;
    canvas.height = 8;
    const ctx = canvas.getContext('2d');
    // Two-tone VirtualCanvas (top half red, bottom half blue) to verify flipY preservation
    ctx.fillStyle = '#ff1020';
    ctx.fillRect(0, 0, 8, 4);
    ctx.fillStyle = '#1020ff';
    ctx.fillRect(0, 4, 8, 4);
    const canvasTex = new T.CanvasTexture(canvas);
    canvasTex.flipY = true;

    // Cloned DataTexture with flipY=false sharing the same backing image must NOT alias rawImageCache
    const dataTexNoFlip = new T.DataTexture(dtPixels, 4, 2);
    dataTexNoFlip.flipY = false;
    dataTexNoFlip.needsUpdate = true;

    // HDR Float32Array DataTexture (v = 1.5 -> clamped to 255, not 1.5!)
    const hdrPixels = new Float32Array([1.5, 0.5, 0.0, 1.0]);
    const hdrTex = new T.DataTexture(hdrPixels, 1, 1);
    hdrTex.type = T.FloatType ?? 1015;
    hdrTex.needsUpdate = true;

    const boxA = new T.Mesh(
      new T.BoxGeometry(1, 1, 1),
      new T.MeshStandardMaterial({map: dataTex}),
    );
    boxA.name = 'DataTexBox';
    const boxB = new T.Mesh(
      new T.BoxGeometry(1, 1, 1),
      new T.MeshStandardMaterial({map: canvasTex}),
    );
    boxB.name = 'CanvasTexBox';
    boxB.position.x = 2;
    // Reuse canvasTex on a third mesh to verify rawImageCache deduplication
    const boxC = new T.Mesh(
      new T.BoxGeometry(0.5, 0.5, 0.5),
      new T.MeshStandardMaterial({map: canvasTex}),
    );
    boxC.name = 'CanvasTexBoxDup';
    boxC.position.x = 4;
    const boxD = new T.Mesh(
      new T.BoxGeometry(0.5, 0.5, 0.5),
      new T.MeshStandardMaterial({map: dataTexNoFlip}),
    );
    boxD.name = 'DataTexNoFlipBox';
    boxD.position.x = 6;
    const boxE = new T.Mesh(
      new T.BoxGeometry(0.5, 0.5, 0.5),
      new T.MeshStandardMaterial({map: hdrTex}),
    );
    boxE.name = 'HdrTexBox';
    boxE.position.x = 8;
    scene.add(boxA, boxB, boxC, boxD, boxE);

    const structured = sceneToCanvas3D(scene, {rawImages: true}) as GLBData;
    assert.equal(canParseInMemory(structured), true);
    assert.equal(
      structured.gltf.images.length,
      4,
      'shared CanvasTexture must deduplicate while distinct flipY/HDR textures stay separate',
    );
    assert.equal(structured.gltf.images[0].uri, undefined);
    assert.equal(structured.gltf.images[0].extras?.threeLiveRawImage, true);
    assert.equal(structured.gltf.images[1].uri, undefined);
    assert.equal(structured.gltf.images[1].extras?.threeLiveRawImage, true);
    assert.ok(
      structured.rawImages &&
        structured.rawImages[0] &&
        structured.rawImages[1] &&
        structured.rawImages[2] &&
        structured.rawImages[3],
    );

    // Verify DataTexture flipY=true flipped row 1 (blue) to row 0 of top-down RGBA
    const dtOut = structured.rawImages[0]!;
    assert.equal(dtOut.width, 4);
    assert.equal(dtOut.height, 2);
    assert.equal(dtOut.data[0], 30);
    assert.equal(dtOut.data[2], 250);
    assert.equal(dtOut.data[4 * 4], 255);
    assert.equal(dtOut.data[4 * 4 + 2], 20);

    // Verify two-tone VirtualCanvas raw RGBA bytes preserve top-down row order (row 0 red, row 7 blue)
    const cvOut = structured.rawImages[1]!;
    assert.equal(cvOut.width, 8);
    assert.equal(cvOut.height, 8);
    assert.equal(cvOut.data[0], 0xff);
    assert.equal(cvOut.data[2], 0x20);
    const bottomRowOff = 7 * 8 * 4;
    assert.equal(cvOut.data[bottomRowOff], 0x10);
    assert.equal(cvOut.data[bottomRowOff + 2], 0xff);

    // Verify flipY=false DataTexture kept row 0 as red (no cache aliasing with flipY=true)
    const dtNoFlipOut = structured.rawImages[2]!;
    assert.equal(dtNoFlipOut.data[0], 255);
    assert.equal(dtNoFlipOut.data[2], 20);

    // Verify HDR float DataTexture converted 1.5 -> 255 and 0.5 -> ~128
    const hdrOut = structured.rawImages[3]!;
    assert.equal(hdrOut.data[0], 255);
    assert.ok(Math.abs(hdrOut.data[1] - 128) <= 1, `Expected ~128, got ${hdrOut.data[1]}`);
    assert.equal(hdrOut.data[2], 0);
    assert.equal(hdrOut.data[3], 255);

    // Verify in-memory GLTFLoader parse + fallback GLB pack both succeed
    const loader = new GLTFLoader();
    const loaded = await parseGLBDataWithLoader(loader, structured);
    assert.ok(loaded.scene.getObjectByName('DataTexBox'));
    assert.ok(loaded.scene.getObjectByName('CanvasTexBox'));
    const packed = packGLBDataToArrayBuffer(structured);
    assert.ok(packed.byteLength > 100);
  }

  // 2. Zero-copy buffer staging, subarray views, odd-byte alignment padding, TOCTOU snapshot isolation, and clean vertex colors
  {
    const scene = new T.Scene();
    const backing = new Float32Array(24);
    // Offset slice inside a larger ArrayBuffer (non-zero byteOffset!)
    const posSlice = backing.subarray(3, 12);
    posSlice.set([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const colSlice = backing.subarray(12, 21);
    colSlice.set([0.2, 0.4, 0.8, 0.5, 0.5, 0.5, 0.9, 0.1, 0.3]);

    const geo = new T.BufferGeometry();
    geo.setAttribute('position', new T.BufferAttribute(posSlice, 3));
    geo.setAttribute('color', new T.BufferAttribute(colSlice, 3));
    // 3 uint16 indices = 6 bytes -> requires 2 zero padding bytes in BIN chunk
    geo.setIndex(new T.BufferAttribute(new Uint16Array([0, 1, 2]), 1));

    const mesh = new T.Mesh(
      geo,
      new T.MeshStandardMaterial({vertexColors: true, color: 0xffffff}),
    );
    mesh.name = 'SubarrayTri';
    scene.add(mesh);

    const data = scene.toCanvas3D({rawImages: true}) as GLBData;
    assert.equal(data.bin.byteLength % 4, 0, 'BIN buffer must be 4-byte aligned');
    const posAcc = data.gltf.accessors[data.gltf.meshes[0].primitives[0].attributes.POSITION];
    assert.deepEqual(posAcc.min, [0, 0, 0]);
    assert.deepEqual(posAcc.max, [1, 1, 0]);

    // Mutate source typed array AFTER sceneToCanvas3D (simulating animate(t) mutating buffers):
    // rest-pose staged BIN chunk must remain immutable and unaffected.
    posSlice.set([99, 99, 99, 99, 99, 99, 99, 99, 99]);
    const loader = new GLTFLoader();
    const parsed = await parseGLBDataWithLoader(loader, data);
    const obj = parsed.scene.getObjectByName('SubarrayTri') as any;
    assert.ok(obj?.geometry?.attributes?.color, 'COLOR_0 must survive zero-copy staging');
    assert.ok(Math.abs(obj.geometry.attributes.color.array[0] - 0.2) < 1e-5);
    assert.ok(
      Math.abs(obj.geometry.attributes.position.array[0] - 0.0) < 1e-5,
      'Mutating geometry position array after export must not corrupt staged BIN buffer',
    );

    // Reset posSlice and verify packed GLB too
    posSlice.set([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const glb = sceneToGLB(scene);
    assert.equal(glb.byteLength % 4, 0);
  }

  // 3. Deferred native AO control hooks are strictly host-only (blocked from user scripts)
  {
    setDeferredNativeAO(false);
    assert.equal(takeDeferredNativeAO(), null);
    assert.throws(
      () =>
        compileToGLB(`
          if (typeof ThreeEngine !== 'undefined' && ThreeEngine.setDeferredNativeAO) {
            ThreeEngine.setDeferredNativeAO(true);
          } else {
            throw new EvalError('SecurityError: blocked');
          }
        `),
      /SecurityError|cannot be invoked/i,
    );
    assert.throws(
      () =>
        compileToGLB(`
          if (typeof ThreeEngine !== 'undefined' && ThreeEngine.takeDeferredNativeAO) {
            ThreeEngine.takeDeferredNativeAO();
          } else {
            throw new EvalError('SecurityError: blocked');
          }
        `),
      /SecurityError|cannot be invoked/i,
    );
  }

  // 4. AOBaker.weldAndSmooth welds coplanar seams, preserves 90-deg corners, smooths interior,
  //    preserves RGBA alpha, and forwards opt-in bake() flags into deferred native AO requests.
  {
    const mkMesh = (
      pos: number[],
      norm: number[],
      col: number[],
      idx?: number[],
      tx = 0,
      colStride = 3,
    ) => {
      const geo = new T.BufferGeometry();
      geo.setAttribute('position', new T.BufferAttribute(new Float32Array(pos), 3));
      geo.setAttribute('normal', new T.BufferAttribute(new Float32Array(norm), 3));
      geo.setAttribute('color', new T.BufferAttribute(new Float32Array(col), colStride));
      if (idx) geo.setIndex(new T.BufferAttribute(new Uint16Array(idx), 1));
      const mesh = new T.Mesh(geo, new T.MeshStandardMaterial({vertexColors: true}));
      mesh.position.set(tx, 0, 0);
      mesh.updateMatrixWorld(true);
      return mesh;
    };
    const mA = mkMesh(
      [0, 0, 0, 1, 0, 0, 0, 1, 0],
      [0, 0, 1, 0, 0, 1, 0, 0, 1],
      [0.2, 0.2, 0.2, 0.4, 0.4, 0.4, 0.2, 0.2, 0.2],
      [0, 1, 2],
      0,
    );
    // Mesh B translated by +1 on X so local (0,0,0) meets mA's (1,0,0) with same +Z normal;
    // v1 also sits at world (1,0,0) with orthogonal +X normal (must stay crisp at 0.1).
    const mB = mkMesh(
      [0, 0, 0, 0, 0, 0, 1, 0, 0],
      [0, 0, 1, 1, 0, 0, 0, 0, 1],
      [0.8, 0.8, 0.8, 0.75, 0.1, 0.1, 0.1, 0.5, 1.0, 1.0, 1.0, 0.25],
      undefined,
      1,
      4,
    );
    const res = T.AOBaker.weldAndSmooth([mA, mB], {
      weldCoplanar: true,
      smoothPasses: 0,
    });
    assert.equal(res.meshCount, 2);
    assert.equal(res.vertexCount, 6);
    assert.ok(Math.abs(mA.geometry.attributes.color.array[3] - 0.6) < 1e-5);
    assert.ok(Math.abs(mB.geometry.attributes.color.array[0] - 0.6) < 1e-5);
    assert.ok(Math.abs(mB.geometry.attributes.color.array[4] - 0.1) < 1e-5, '90-deg corner stays crisp');
    assert.ok(Math.abs(mB.geometry.attributes.color.array[3] - 0.75) < 1e-5, 'RGBA alpha preserved');

    // Laplacian smooth with RGB channels + post-smooth re-weld
    const mC = mkMesh(
      [0, 0, 0, 1, 0, 0, 0, 1, 0],
      [0, 0, 1, 0, 0, 1, 0, 0, 1],
      [1, 0, 0, 0, 1, 0, 0, 0, 1],
      [0, 1, 2],
    );
    T.AOBaker.weldAndSmooth([mC], {
      weldCoplanar: false,
      smoothPasses: 1,
      smoothSelfWeight: 0.55,
      smoothMinVerts: 3,
    });
    assert.ok(Math.abs(mC.geometry.attributes.color.array[0] - 0.55) < 1e-5);
    assert.ok(Math.abs(mC.geometry.attributes.color.array[1] - 0.225) < 1e-5);

    // Deferred native AO forwarding
    setDeferredNativeAO(true);
    try {
      const s2 = new T.Scene();
      s2.add(new T.Mesh(new T.BoxGeometry(1, 1, 1), new T.MeshStandardMaterial()));
      T.AOBaker.bake(s2, {samples: 8, maxEdgeLength: 0, weldCoplanar: true, smoothPasses: 2});
      const req = takeDeferredNativeAO() as Record<string, unknown> | null;
      assert.ok(req);
      assert.equal(req['weldCoplanar'], true);
      assert.equal(req['smoothPasses'], 2);
    } finally {
      setDeferredNativeAO(false);
    }
  }

  console.log('phase5a_export_ao_test: ALL PASSED');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
