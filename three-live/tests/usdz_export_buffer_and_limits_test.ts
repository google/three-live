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
 * 4. `THREE.glbToUSDZ` and `THREE.generateUSDZ` strip `options.limits` across
 *    plain objects, prototype chains, function objects, and primitives.
 * 5. `Model.exportToGltf` and `ThreeLiveElement.prepareUSDZ` retain deferred
 *    procedural textures hydrated onto Three.js materials by
 *    `ThreeJsView.kickDeferredProcedural()` after `Model` construction (without
 *    manual `TextureInfo.setTexture()`), clear `extras.xr.material.deferred`,
 *    and still honor explicit `setTexture(null)` removal.
 */

import * as assert from 'assert';
import * as RawThree from 'three';

import {
  UNBOUNDED_HOST_SCENE_LIMITS,
  type GLBData,
} from '../src/glb-utils';
import {getSharedRegistry, registerPlugin} from '../src/plugin';
import {proceduralPlugin} from '../src/plugins/procedural';
import {installProceduralView} from '../src/procedural-view';
import {Model, Texture} from '../src/scene-graph';
import {THREE} from '../src/three-author';
import {createUSDZBlob, generateUSDZ, glbToUSDZ} from '../src/three-convert';
import {ThreeJsView} from '../src/three-js-view';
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
    const fnOpts = Object.assign(() => {}, {limits: UNBOUNDED_HOST_SCENE_LIMITS});
    assert.throws(
      () => THREE.glbToUSDZ(manyImages, {limits: UNBOUNDED_HOST_SCENE_LIMITS}),
      /MAX_TEXTURES/,
    );
    assert.throws(
      () => THREE.glbToUSDZ(manyImages, inherited),
      /MAX_TEXTURES/,
    );
    assert.throws(
      () => THREE.glbToUSDZ(manyImages, fnOpts),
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
    assert.throws(
      () => THREE.generateUSDZ(manyImages, fnOpts),
      /MAX_TEXTURES/,
    );
    // Polluted primitive prototype cannot bypass limits either.
    // tslint:disable-next-line:no-any
    (Number.prototype as any).limits = UNBOUNDED_HOST_SCENE_LIMITS;
    try {
      assert.throws(() => THREE.glbToUSDZ(manyImages, 1), /MAX_TEXTURES/);
      assert.throws(() => THREE.generateUSDZ(manyImages, 1), /MAX_TEXTURES/);
    } finally {
      // tslint:disable-next-line:no-any
      delete (Number.prototype as any).limits;
    }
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

  await test('exportToGltf and prepareUSDZ retain deferred procedural textures hydrated via kickDeferredProcedural', async () => {
    registerPlugin(proceduralPlugin);
    installProceduralView();

    const pos = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const uv = new Float32Array([0, 0, 1, 0, 0, 1]);
    const idx = new Uint32Array([0, 1, 2]);
    const bin = new Uint8Array(pos.byteLength + uv.byteLength + idx.byteLength);
    bin.set(new Uint8Array(pos.buffer), 0);
    bin.set(new Uint8Array(uv.buffer), pos.byteLength);
    bin.set(new Uint8Array(idx.buffer), pos.byteLength + uv.byteLength);
    const origPrefix = Array.from(bin);

    const deferredExtras = {
      xr: {
        material: {
          preset: 'turf',
          size: 16,
          seed: 9,
          deferred: true,
          baseRoughness: 1,
          slots: ['map', 'normalMap', 'roughnessMap', 'aoMap'],
        },
      },
    };
    const deferredGlb: GLBData = {
      gltf: {
        asset: {version: '2.0'},
        scene: 0,
        scenes: [{nodes: [0]}],
        nodes: [{name: 'Lawn', mesh: 0}],
        meshes: [
          {
            name: 'LawnMesh',
            primitives: [{attributes: {POSITION: 0, TEXCOORD_0: 1}, indices: 2, material: 0}],
          },
        ],
        materials: [
          {
            name: 'LawnMat',
            pbrMetallicRoughness: {baseColorFactor: [0.2, 0.5, 0.2, 1], roughnessFactor: 0.9},
            extras: JSON.parse(JSON.stringify(deferredExtras)),
          },
        ],
        accessors: [
          {bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0]},
          {bufferView: 1, componentType: 5126, count: 3, type: 'VEC2'},
          {bufferView: 2, componentType: 5125, count: 3, type: 'SCALAR'},
        ],
        bufferViews: [
          {buffer: 0, byteOffset: 0, byteLength: pos.byteLength},
          {buffer: 0, byteOffset: pos.byteLength, byteLength: uv.byteLength},
          {buffer: 0, byteOffset: pos.byteLength + uv.byteLength, byteLength: idx.byteLength},
        ],
        buffers: [{byteLength: bin.byteLength}],
      },
      bin: bin.buffer.slice(0),
    };

    const threeMat = new RawThree.MeshStandardMaterial({name: 'LawnMat', roughness: 0.9});
    threeMat.userData = JSON.parse(JSON.stringify(deferredExtras));
    const threeMesh = new RawThree.Mesh(new RawThree.BoxGeometry(1, 1, 1), threeMat);
    threeMesh.userData = {__tlGltfMesh: 0, __tlGltfPrim: 0};
    const root = new RawThree.Group();
    root.add(threeMesh);

    // Build Model BEFORE hydration (matching ThreeJsView.loadGLBData calling
    // rebuildSceneModel() before prewarmShaders invokes kickDeferredProcedural()).
    const assoc = new Map<object, {materials?: number}>([[threeMat, {materials: 0}]]);
    const model = new Model({
      gltf: deferredGlb.gltf,
      meshes: [threeMesh],
      parser: {associations: assoc},
      onUpdate: () => {},
    });
    assert.strictEqual(threeMat.map, null);
    assert.strictEqual(model.materials[0].pbrMetallicRoughness.baseColorTexture.texture, null);

    // Before hydration: deferred flag remains intact and no textures are added.
    const before = await model.exportToGltf(deferredGlb.gltf, deferredGlb.bin);
    assert.strictEqual(before.gltf.materials[0].extras?.xr?.material?.deferred, true);
    assert.strictEqual(before.gltf.images, undefined);

    // Hydrate via real ThreeJsView.kickDeferredProcedural() without TextureInfo.setTexture().
    // tslint:disable-next-line:no-any
    const fakeViewer: any = {
      destroyed: false,
      modelReady: true,
      gltfRoot: root,
      gltf: deferredGlb.gltf,
      procHydrateDone: false,
      deferredProceduralPromise: Promise.resolve(0),
      createdTextures: new Set(),
      renderer: {capabilities: {getMaxAnisotropy: () => 4}},
      loadedModelPlugins: new WeakSet(),
      requestRender: () => {},
      // tslint:disable-next-line:no-any
      kickDeferredProcedural: (ThreeJsView.prototype as any).kickDeferredProcedural,
      // tslint:disable-next-line:no-any
      procHydrate: (ThreeJsView.prototype as any).procHydrate,
      hasPrimaryModel: () => true,
      getExtraModelExportEntries: () => [],
      getExtraModels: () => [],
      getModel: () => model,
    };
    fakeViewer.kickDeferredProcedural();
    const hydratedCount = await fakeViewer.deferredProceduralPromise;
    assert.strictEqual(hydratedCount, 1);
    assert.ok(threeMat.map instanceof RawThree.DataTexture, 'kickDeferredProcedural populated mat.map');
    assert.ok(threeMat.roughnessMap instanceof RawThree.DataTexture, 'kickDeferredProcedural populated mat.roughnessMap');
    assert.strictEqual(
      model.materials[0].pbrMetallicRoughness.baseColorTexture.texture,
      null,
      'TextureInfo.texture stays null (reproducing post-load hydration ordering)',
    );

    // tslint:disable-next-line:no-any
    const prevDoc = (globalThis as any).document;
    const reg = getSharedRegistry();
    const prevAR = reg.arProvider;
    const prevCreate = URL.createObjectURL;
    let capturedBlob: Blob | null = null;
    // tslint:disable-next-line:no-any
    (globalThis as any).document = {createElement: () => makeFakeCanvas()};
    reg.arProvider = {...prevAR, createUSDZBlob};
    // tslint:disable-next-line:no-any
    (URL as any).createObjectURL = (b: Blob) => {
      capturedBlob = b;
      return 'blob:https://test.local/usdz-deferred';
    };
    try {
      const exported = await model.exportToGltf(deferredGlb.gltf, deferredGlb.bin);
      assert.deepStrictEqual(
        Array.from(exported.bin.subarray(0, origPrefix.length)),
        origPrefix,
        'original ArrayBuffer geometry prefix preserved',
      );
      const outMat = exported.gltf.materials[0];
      assert.strictEqual(typeof outMat.pbrMetallicRoughness?.baseColorTexture?.index, 'number', 'exports hydrated baseColorTexture');
      assert.strictEqual(typeof outMat.pbrMetallicRoughness?.metallicRoughnessTexture?.index, 'number', 'exports hydrated metallicRoughnessTexture (roughnessMap-only)');
      assert.strictEqual(typeof outMat.normalTexture?.index, 'number', 'exports hydrated normalTexture');
      assert.strictEqual(typeof outMat.occlusionTexture?.index, 'number', 'exports hydrated occlusionTexture');
      assert.ok(Array.isArray(exported.gltf.images) && exported.gltf.images.length >= 3, 'embeds hydrated PNG images');
      assert.strictEqual(outMat.extras?.xr?.material?.deferred, undefined, 'clears extras.xr.material.deferred once hydrated textures are written');

      // Verify prepareUSDZ() embeds the hydrated PNG maps in the USDZ archive.
      // tslint:disable-next-line:no-any
      const el: any = Object.create(ThreeLiveElement.prototype);
      Object.assign(el, {
        isModelLoaded: true,
        isConnectedEl: true,
        currentModel: deferredGlb,
        currentModelLimits: undefined,
        viewer: fakeViewer,
        getAttr: () => null,
        hasAttribute: () => false,
        getAttribute: () => null,
      });
      const url = await el.prepareUSDZ();
      assert.ok(url.startsWith('blob:') && capturedBlob !== null);
      const usdzBytes = new Uint8Array(await (capturedBlob as Blob).arrayBuffer());
      const dv = new DataView(usdzBytes.buffer, usdzBytes.byteOffset, usdzBytes.byteLength);
      const entries = new Map<string, Uint8Array>();
      for (let off = 0; off + 30 <= usdzBytes.byteLength && dv.getUint32(off, true) === 0x04034b50;) {
        const compSize = dv.getUint32(off + 18, true);
        const nameLen = dv.getUint16(off + 26, true);
        const extraLen = dv.getUint16(off + 28, true);
        const name = Buffer.from(usdzBytes.subarray(off + 30, off + 30 + nameLen)).toString('utf8');
        const dataStart = off + 30 + nameLen + extraLen;
        entries.set(name, usdzBytes.subarray(dataStart, dataStart + compSize));
        off = dataStart + compSize;
      }
      assert.ok(entries.has('model.usda'), 'USDZ contains model.usda');
      const pngNames = Array.from(entries.keys()).filter((n) => /^texture_\d+\.png$/.test(n));
      assert.ok(pngNames.length >= 3, `USDZ embeds hydrated PNG textures (got ${pngNames.join(', ')})`);
      for (const n of pngNames) {
        const data = entries.get(n)!;
        assert.deepStrictEqual(Array.from(data.subarray(0, 4)), [0x89, 0x50, 0x4e, 0x47], `${n} has PNG magic`);
      }

      // Explicit setTexture(null) still removes baseColorTexture on subsequent export.
      model.materials[0].pbrMetallicRoughness.baseColorTexture.setTexture(null);
      const cleared = await model.exportToGltf(deferredGlb.gltf, deferredGlb.bin);
      assert.strictEqual(cleared.gltf.materials[0].pbrMetallicRoughness?.baseColorTexture, undefined);
    } finally {
      // tslint:disable-next-line:no-any
      (globalThis as any).document = prevDoc;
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
