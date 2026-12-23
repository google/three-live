/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Regression tests for USDZ / GLB export:
 * 1. `Model.exportToGltf` preserves `ArrayBuffer` and offset `ArrayBufferView`
 *    `baseBin` bytes when appending textures (no silent zero-fill from
 *    `Uint8Array.prototype.set(ArrayBuffer)`).
 * 2. `glbToUSDZ` / `generateUSDZ` enforce `securityLimits` by default and honor
 *    trusted `options.limits` overrides (including `maxTextures` and `maxVertices`).
 * 3. `ThreeLiveElement.prepareUSDZ` uses `UNBOUNDED_HOST_SCENE_LIMITS` for
 *    trusted models and preserves `currentModelLimits` for sandboxed models.
 * 4. `THREE.glbToUSDZ`, `THREE.generateUSDZ`, and `compileGlbToUSDZ` strip
 *    `options.limits` so callers cannot bypass `securityLimits`.
 */

import * as assert from 'assert';
import * as RawThree from 'three';

import {
  UNBOUNDED_HOST_SCENE_LIMITS,
  type GLBData,
} from '../src/glb-utils';
import {getSharedRegistry} from '../src/plugin';
import {Model, Texture} from '../src/scene-graph';
import {THREE} from '../src/three-author';
import {createUSDZBlob, generateUSDZ, glbToUSDZ} from '../src/three-convert';
import {ThreeLiveElement} from '../src/three-live-element';

// 1x1 transparent PNG.
const TINY_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
const TINY_PNG_BYTES = Uint8Array.from(Buffer.from(TINY_PNG_B64, 'base64'));

function makeFakeCanvas() {
  return {
    width: 1,
    height: 1,
    getContext: () => ({
      clearRect: () => {},
      drawImage: () => {},
      createImageData: (cw: number, ch: number) => ({
        data: new Uint8ClampedArray(cw * ch * 4),
      }),
      putImageData: () => {},
    }),
    toBlob: (cb: (b: Blob | null) => void, mime = 'image/png') => {
      cb(new Blob([TINY_PNG_BYTES], {type: mime}));
    },
    toDataURL: (mime = 'image/png') => `data:${mime};base64,${TINY_PNG_B64}`,
  };
}

function makeTriGlb(opts: {imageCount?: number; vertexCount?: number} = {}): GLBData {
  const vertexCount = opts.vertexCount ?? 3;
  const pos = new Float32Array(vertexCount * 3);
  pos[3] = 1;
  pos[7] = 1;
  const idx = new Uint32Array([0, 1, 2]);
  const posBytes = new Uint8Array(pos.buffer);
  const idxBytes = new Uint8Array(idx.buffer);
  const bin = new Uint8Array(posBytes.byteLength + idxBytes.byteLength);
  bin.set(posBytes, 0);
  bin.set(idxBytes, posBytes.byteLength);

  const imageCount = opts.imageCount ?? 0;
  const images = Array.from({length: imageCount}, () => ({
    uri: `data:image/png;base64,${TINY_PNG_B64}`,
    mimeType: 'image/png',
  }));
  return {
    gltf: {
      asset: {version: '2.0'},
      scene: 0,
      scenes: [{nodes: [0]}],
      nodes: [{name: 'Tri', mesh: 0}],
      meshes: [
        {
          name: 'TriMesh',
          primitives: [{attributes: {POSITION: 0}, indices: 1}],
        },
      ],
      accessors: [
        {
          bufferView: 0,
          componentType: 5126,
          count: vertexCount,
          type: 'VEC3',
          min: [0, 0, 0],
          max: [1, 1, 0],
        },
        {
          bufferView: 1,
          componentType: 5125,
          count: 3,
          type: 'SCALAR',
        },
      ],
      bufferViews: [
        {buffer: 0, byteOffset: 0, byteLength: posBytes.byteLength},
        {buffer: 0, byteOffset: posBytes.byteLength, byteLength: idxBytes.byteLength},
      ],
      buffers: [{byteLength: bin.byteLength}],
      ...(imageCount > 0 ? {images} : {}),
    },
    bin: bin.buffer,
  };
}

let passed = 0;

async function test(name: string, fn: () => void | Promise<void>): Promise<void> {
  await fn();
  passed++;
  console.log(`  ✓ ${name}`);
}

async function main(): Promise<void> {
  console.log('Running USDZ export buffer & limits regression tests...');

  await test('Model.exportToGltf preserves ArrayBuffer and offset DataView baseBin when appending a texture', async () => {
    const raw = new Uint8Array([0xde, 0xad, 0xbe, 0xef, 0x11, 0x22, 0x33, 0x44]);
    const rawBuf = raw.buffer.slice(0);
    const padded = new Uint8Array([0x99, 0x88, ...raw, 0x77, 0x66]);
    const view = new DataView(padded.buffer, 2, raw.byteLength);

    const phys = new RawThree.MeshStandardMaterial({name: 'Mat'});
    const mesh = new RawThree.Mesh(new RawThree.BoxGeometry(1, 1, 1), phys);
    mesh.userData = {__tlGltfMesh: 0, __tlGltfPrim: 0};
    const baseGltf = {
      asset: {version: '2.0'},
      buffers: [{byteLength: raw.byteLength}],
      materials: [{name: 'Mat', pbrMetallicRoughness: {}}],
      meshes: [{primitives: [{material: 0}]}],
    };
    const assoc = new Map<object, {materials?: number}>([[phys, {materials: 0}]]);
    const model = new Model({
      gltf: baseGltf,
      meshes: [mesh],
      parser: {associations: assoc},
      onUpdate: () => {},
    });

    // No appended texture: still returns a Uint8Array with identical bytes.
    const unchanged = await model.exportToGltf(baseGltf, rawBuf);
    assert.ok(unchanged.bin instanceof Uint8Array, 'unchanged export returns Uint8Array');
    assert.deepStrictEqual(Array.from(unchanged.bin), Array.from(raw));

    // Attach a new texture so exportToGltf concatenates parts[0] + PNG bytes.
    // tslint:disable-next-line:no-any
    const threeTex = new RawThree.CanvasTexture(makeFakeCanvas() as any);
    threeTex.name = 'synthesized';
    const tex = new Texture(() => {}, threeTex, {name: 'synthesized'});
    model.materials[0].pbrMetallicRoughness.baseColorTexture.setTexture(tex);

    // tslint:disable-next-line:no-any
    const prevDoc = (globalThis as any).document;
    // tslint:disable-next-line:no-any
    (globalThis as any).document = {createElement: () => makeFakeCanvas()};
    try {
      const fromBuf = await model.exportToGltf(baseGltf, rawBuf);
      assert.ok(fromBuf.bin instanceof Uint8Array);
      assert.ok(fromBuf.bin.byteLength > raw.byteLength, 'appended PNG increases bin byteLength');
      assert.deepStrictEqual(
        Array.from(fromBuf.bin.subarray(0, raw.byteLength)),
        Array.from(raw),
        'ArrayBuffer baseBin prefix must not be zero-filled when textures are appended',
      );
      // Verify appended PNG signature.
      assert.deepStrictEqual(
        Array.from(fromBuf.bin.subarray(raw.byteLength, raw.byteLength + 4)),
        [0x89, 0x50, 0x4e, 0x47],
        'appended PNG bytes start with PNG magic',
      );

      const fromView = await model.exportToGltf(baseGltf, view);
      assert.deepStrictEqual(
        Array.from(fromView.bin.subarray(0, raw.byteLength)),
        Array.from(raw),
        'offset DataView baseBin prefix must preserve exact slice bytes',
      );
    } finally {
      // tslint:disable-next-line:no-any
      (globalThis as any).document = prevDoc;
    }
  });

  await test('glbToUSDZ and generateUSDZ enforce securityLimits by default and honor options.limits', () => {
    const manyImages = makeTriGlb({imageCount: 20});
    assert.throws(() => glbToUSDZ(manyImages), /MAX_TEXTURES/);
    assert.throws(() => generateUSDZ(manyImages), /MAX_TEXTURES/);

    const okImages = glbToUSDZ(manyImages, {limits: UNBOUNDED_HOST_SCENE_LIMITS});
    assert.ok(okImages instanceof Uint8Array && okImages.byteLength > 100);
    assert.strictEqual(okImages[0], 0x50);
    assert.strictEqual(okImages[1], 0x4b);

    const manyVerts = makeTriGlb({vertexCount: 100_050});
    assert.throws(() => glbToUSDZ(manyVerts), /vertices/);
    const okVerts = glbToUSDZ(manyVerts, {limits: UNBOUNDED_HOST_SCENE_LIMITS});
    assert.ok(okVerts instanceof Uint8Array && okVerts.byteLength > 100);
  });

  await test('THREE.glbToUSDZ and THREE.generateUSDZ ignore options.limits', () => {
    const manyImages = makeTriGlb({imageCount: 20});
    const inherited = Object.create({limits: UNBOUNDED_HOST_SCENE_LIMITS});
    assert.throws(
      () => THREE.glbToUSDZ(manyImages, {limits: UNBOUNDED_HOST_SCENE_LIMITS}),
      /MAX_TEXTURES/,
    );
    assert.throws(
      () => THREE.glbToUSDZ(manyImages, inherited),
      /MAX_TEXTURES/,
    );
    assert.throws(
      () => THREE.generateUSDZ(manyImages, {limits: UNBOUNDED_HOST_SCENE_LIMITS}),
      /MAX_TEXTURES/,
    );
    assert.throws(
      () => THREE.generateUSDZ(manyImages, inherited),
      /MAX_TEXTURES/,
    );
  });

  await test('ThreeLiveElement.prepareUSDZ unlocks trusted loads and keeps currentModelLimits for sandboxed loads', async () => {
    const reg = getSharedRegistry();
    const prevAR = reg.arProvider;
    const prevCreate = URL.createObjectURL;
    let seq = 0;
    try {
      reg.arProvider = {
        ...prevAR,
        createUSDZBlob,
      };
      // tslint:disable-next-line:no-any
      (URL as any).createObjectURL = () => `blob:https://test.local/usdz-${++seq}`;

      const manyImages = makeTriGlb({imageCount: 20});
      // tslint:disable-next-line:no-any
      const el: any = Object.create(ThreeLiveElement.prototype);
      Object.assign(el, {
        isModelLoaded: true,
        isConnectedEl: true,
        currentModel: manyImages,
        currentModelLimits: undefined,
        viewer: {
          hasPrimaryModel: () => true,
          getExtraModelExportEntries: () => [],
          getExtraModels: () => [],
          getModel: () => ({
            // tslint:disable-next-line:no-any
            exportToGltf: async (gltf: any, bin: any) => ({gltf, bin}),
          }),
        },
        getAttr: () => null,
        hasAttribute: () => false,
        getAttribute: () => null,
      });

      const url = await el.prepareUSDZ();
      assert.ok(url.startsWith('blob:'), 'trusted model exports above default 16-texture limit');

      el.currentModelLimits = {
        maxMeshes: 10,
        maxTextures: 5,
        maxVertices: 1000,
        maxIndices: 3000,
      };
      await assert.rejects(() => el.prepareUSDZ(), /MAX_TEXTURES/);
    } finally {
      reg.arProvider = prevAR;
      URL.createObjectURL = prevCreate;
    }
  });

  console.log(`usdz_export_buffer_and_limits_test: ${passed} passed`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
