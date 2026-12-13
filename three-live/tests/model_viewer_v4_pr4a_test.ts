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
 * @fileoverview `<model-viewer>` v4.4.0 parity, PR 4a:
 * Scene-graph classes (`Model`, `Material`, `PBRMetallicRoughness`,
 * `TextureInfo`, `Texture`, `Sampler`, `Image`), `createTexture`,
 * `createVideoTexture`, `createCanvasTexture`, `createLottieTexture`,
 * `originalGltfJson`, `KHR_texture_transform` & `KHR_materials_variants`
 * authoring and export round-trip.
 */

import * as fs from 'fs';
import * as path from 'path';
import * as THREE from 'three';
import {toGLBData} from '../src/glb-utils';
import {
  Image,
  Material,
  Model,
  PBRMetallicRoughness,
  Sampler,
  Texture,
  TextureInfo,
} from '../src/scene-graph';
import {ThreeJsView} from '../src/three-js-view';
import {ThreeLiveElement} from '../src/three-live-element';

let passed = 0;
let failed = 0;

function assert(cond: boolean, msg: string): void {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error('FAIL:', msg);
  }
}

function near(a: number, b: number, eps = 1e-5): boolean {
  return Math.abs(a - b) <= eps;
}

function makeFakeCanvas(w = 4, h = 4) {
  const pngBytes = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  ]);
  const b64 = Buffer.from(pngBytes).toString('base64');
  return {
    tagName: 'CANVAS',
    width: w,
    height: h,
    getContext: () => ({
      drawImage: () => {},
      createImageData: (cw: number, ch: number) => ({
        data: new Uint8ClampedArray(cw * ch * 4),
      }),
      putImageData: () => {},
    }),
    toBlob: (cb: (b: Blob | null) => void, mime = 'image/png') => {
      cb(new Blob([pngBytes], {type: mime}));
    },
    toDataURL: (mime = 'image/png') => `data:${mime};base64,${b64}`,
  };
}

async function main(): Promise<void> {
  // 1. All 7 scene-graph statics exposed on ThreeLiveElement
  assert(ThreeLiveElement.Model === Model, 'ThreeLiveElement.Model static');
  assert(ThreeLiveElement.Material === Material, 'ThreeLiveElement.Material static');
  assert(
    ThreeLiveElement.PBRMetallicRoughness === PBRMetallicRoughness,
    'ThreeLiveElement.PBRMetallicRoughness static',
  );
  assert(
    ThreeLiveElement.TextureInfo === TextureInfo,
    'ThreeLiveElement.TextureInfo static',
  );
  assert(ThreeLiveElement.Texture === Texture, 'ThreeLiveElement.Texture static');
  assert(ThreeLiveElement.Sampler === Sampler, 'ThreeLiveElement.Sampler static');
  assert(ThreeLiveElement.Image === Image, 'ThreeLiveElement.Image static');

  // 2. Sampler glTF enum <-> Three.js enum mappings + rotation/scale/offset + reset
  {
    let updates = 0;
    const t = new THREE.Texture();
    t.name = 'heroTex';
    const s = new Sampler(() => updates++, t, 'heroSampler');
    assert(s instanceof ThreeLiveElement.Sampler, 'sampler instanceof Sampler');
    assert(s.name === 'heroSampler', 'sampler name');

    const minPairs: Array<[9728 | 9729 | 9984 | 9985 | 9986 | 9987, number]> = [
      [9728, THREE.NearestFilter],
      [9729, THREE.LinearFilter],
      [9984, THREE.NearestMipmapNearestFilter],
      [9985, THREE.LinearMipmapNearestFilter],
      [9986, THREE.NearestMipmapLinearFilter],
      [9987, THREE.LinearMipmapLinearFilter],
    ];
    for (const [gltfVal, threeVal] of minPairs) {
      s.setMinFilter(gltfVal);
      assert(t.minFilter === threeVal && s.minFilter === gltfVal, `minFilter ${gltfVal} round-trip`);
    }
    const prevUpdates = updates;
    s.setMinFilter(12345 as any);
    assert(s.minFilter === 9987 && updates === prevUpdates, 'invalid minFilter ignored');

    s.setMagFilter(9728);
    assert(t.magFilter === THREE.NearestFilter && s.magFilter === 9728, 'magFilter Nearest');
    s.setMagFilter(9729);
    assert(t.magFilter === THREE.LinearFilter && s.magFilter === 9729, 'magFilter Linear');
    s.setMagFilter(9987 as any);
    assert(s.magFilter === 9729, 'invalid magFilter ignored');

    s.setWrapS(33071);
    assert(t.wrapS === THREE.ClampToEdgeWrapping && s.wrapS === 33071, 'wrapS ClampToEdge');
    s.setWrapS(33648);
    assert(t.wrapS === THREE.MirroredRepeatWrapping && s.wrapS === 33648, 'wrapS MirroredRepeat');
    s.setWrapT(10497);
    assert(t.wrapT === THREE.RepeatWrapping && s.wrapT === 10497, 'wrapT Repeat');
    s.setWrapT(999 as any);
    assert(s.wrapT === 10497, 'invalid wrapT ignored');

    s.setRotation(0.25);
    s.setScale({u: 2, v: 3});
    s.setOffset({u: 0.1, v: 0.4});
    assert(near(s.rotation, 0.25) && near(t.rotation, 0.25), 'sampler rotation');
    assert(near(s.scale.u, 2) && near(s.scale.v, 3) && near(t.repeat.x, 2) && near(t.repeat.y, 3), 'sampler scale');
    assert(near(s.offset.u, 0.1) && near(s.offset.v, 0.4) && near(t.offset.x, 0.1) && near(t.offset.y, 0.4), 'sampler offset');
    assert(s.scale.toString() === '2 3', 'sampler scale toString');

    s.setRotation(null);
    s.setScale(null);
    s.setOffset(null);
    assert(s.rotation === 0 && s.scale.u === 1 && s.scale.v === 1 && s.offset.u === 0 && s.offset.v === 0, 'sampler reset on null');
  }

  // 3. Image API (external, embedded, element, animation, update, createThumbnail)
  {
    const prevDoc = (globalThis as any).document;
    const prevCreateObj = URL.createObjectURL;
    (globalThis as any).document = {createElement: () => makeFakeCanvas()};
    URL.createObjectURL = () => 'blob:mock-thumb';
    try {
      let updates = 0;
      const tExt = new THREE.Texture(makeFakeCanvas() as any);
      (tExt as any).isCanvasTexture = true;
      const imgExt = new Image(() => updates++, tExt, {uri: 'https://example.com/tex.png', name: 'tex.png'});
      assert(imgExt instanceof ThreeLiveElement.Image, 'image instanceof Image');
      assert(imgExt.type === 'external' && imgExt.uri === 'https://example.com/tex.png', 'external image metadata');
      assert(imgExt.element !== undefined, 'image exposes backing canvas element');
      imgExt.name = 'renamed.png';
      assert(imgExt.name === 'renamed.png', 'image name setter');
      const vBefore = tExt.version;
      imgExt.update();
      assert(tExt.version > vBefore && updates === 1, 'image.update increments needsUpdate and requests render');
      const thumbUrl = await imgExt.createThumbnail(32, 32);
      assert(thumbUrl === 'blob:mock-thumb', 'image.createThumbnail returns object URL');

      const tEmb = new THREE.Texture();
      (tEmb as any).animation = {play: () => {}, addEventListener: () => {}};
      const imgEmb = new Image(() => {}, tEmb, {bufferView: 2, name: 'emb'});
      assert(imgEmb.type === 'embedded' && imgEmb.bufferView === 2 && imgEmb.uri === undefined, 'embedded image metadata');
      assert(typeof imgEmb.animation?.play === 'function', 'image.animation exposed for Lottie');
    } finally {
      (globalThis as any).document = prevDoc;
      URL.createObjectURL = prevCreateObj;
    }
  }

  // 4. TextureInfo on all 5 slots + colorSpace + Video & Lottie dynamic ticks
  {
    let updates = 0;
    let videoActiveDeltaSum = 0;
    const m0 = new THREE.MeshStandardMaterial({name: 'Mat0'});
    const m1 = new THREE.MeshStandardMaterial({name: 'Mat1'});
    const baseTex = new THREE.Texture();
    const gltf = {
      asset: {version: '2.0'},
      materials: [{name: 'Mat0'}, {name: 'Mat1'}],
      meshes: [
        {primitives: [{material: 0}]},
        {primitives: [{material: 1}]},
      ],
    };
    const mesh0 = new THREE.Mesh(new THREE.BoxGeometry(), m0);
    mesh0.userData.__tlGltfMesh = 0;
    mesh0.userData.__tlGltfPrim = 0;
    const mesh1 = new THREE.Mesh(new THREE.BoxGeometry(), m1);
    mesh1.userData.__tlGltfMesh = 1;
    mesh1.userData.__tlGltfPrim = 0;

    const model = new Model({
      gltf,
      meshes: [mesh0, mesh1],
      gltfMaterials: [m0, m1],
      onUpdate: () => updates++,
      onVideoActiveChange: (d) => (videoActiveDeltaSum += d),
    });

    assert(model instanceof ThreeLiveElement.Model, 'model instanceof Model');
    const mat0 = model.materials[0];
    assert(mat0 instanceof ThreeLiveElement.Material, 'mat instanceof Material');
    assert(mat0.pbrMetallicRoughness instanceof ThreeLiveElement.PBRMetallicRoughness, 'pbr instanceof PBRMetallicRoughness');
    assert(mat0.pbrMetallicRoughness.baseColorTexture instanceof ThreeLiveElement.TextureInfo, 'baseColorTexture instanceof TextureInfo');
    assert(mat0.pbrMetallicRoughness.metallicRoughnessTexture instanceof ThreeLiveElement.TextureInfo, 'metallicRoughnessTexture instanceof TextureInfo');
    assert(mat0.normalTexture instanceof ThreeLiveElement.TextureInfo, 'normalTexture instanceof TextureInfo');
    assert(mat0.occlusionTexture instanceof ThreeLiveElement.TextureInfo, 'occlusionTexture instanceof TextureInfo');
    assert(mat0.emissiveTexture instanceof ThreeLiveElement.TextureInfo, 'emissiveTexture instanceof TextureInfo');

    const wrapped = new Texture(() => updates++, baseTex, {name: 'albedo'});
    assert(wrapped instanceof ThreeLiveElement.Texture, 'wrapped instanceof Texture');
    mat0.pbrMetallicRoughness.baseColorTexture.setTexture(wrapped);
    assert(m0.map === baseTex && baseTex.colorSpace === THREE.SRGBColorSpace, 'baseColorTexture sets map + SRGBColorSpace');

    const mrThree = new THREE.Texture();
    mat0.pbrMetallicRoughness.metallicRoughnessTexture.setTexture(new Texture(() => {}, mrThree));
    assert(
      m0.metalnessMap === mrThree &&
        m0.roughnessMap === mrThree &&
        mrThree.colorSpace === THREE.NoColorSpace,
      'metallicRoughnessTexture sets BOTH metalnessMap & roughnessMap with NoColorSpace',
    );

    const normThree = new THREE.Texture();
    mat0.normalTexture.setTexture(new Texture(() => {}, normThree));
    assert(m0.normalMap === normThree && normThree.colorSpace === THREE.NoColorSpace, 'normalTexture sets normalMap + NoColorSpace');

    const aoThree = new THREE.Texture();
    mat0.occlusionTexture.setTexture(new Texture(() => {}, aoThree));
    assert(m0.aoMap === aoThree && aoThree.colorSpace === THREE.NoColorSpace, 'occlusionTexture sets aoMap + NoColorSpace');

    const emThree = new THREE.Texture();
    mat0.emissiveTexture.setTexture(new Texture(() => {}, emThree));
    assert(m0.emissiveMap === emThree && emThree.colorSpace === THREE.SRGBColorSpace, 'emissiveTexture sets emissiveMap + SRGBColorSpace');

    // Clearing slot sets map to null
    mat0.normalTexture.setTexture(null);
    assert(m0.normalMap === null && mat0.normalTexture.texture === null, 'setTexture(null) clears slot');

    // VideoTexture registers continuous tick loop and cleans up on replace & dispose
    const vidThree = new THREE.Texture();
    (vidThree as any).isVideoTexture = true;
    mat0.pbrMetallicRoughness.baseColorTexture.setTexture(new Texture(() => {}, vidThree));
    assert(videoActiveDeltaSum === 1, 'video texture activates continuous frame ticks');

    // Lottie animation subscribes/unsubscribes enterFrame
    let lottieAdded = 0;
    let lottieRemoved = 0;
    const lotThree = new THREE.Texture();
    (lotThree as any).animation = {
      addEventListener: (ev: string) => { if (ev === 'enterFrame') lottieAdded++; },
      removeEventListener: (ev: string) => { if (ev === 'enterFrame') lottieRemoved++; },
    };
    mat0.pbrMetallicRoughness.baseColorTexture.setTexture(new Texture(() => {}, lotThree));
    assert(videoActiveDeltaSum === 0 && lottieAdded === 1, 'replacing video with Lottie stops video tick & subscribes enterFrame');
    model.dispose();
    assert(lottieRemoved === 1, 'model.dispose unsubscribes Lottie enterFrame');

    // Material name setter, CSS color string, and backwards-compat getters
    mat0.name = 'HeroMat';
    assert(mat0.name === 'HeroMat' && m0.name === 'HeroMat', 'material.name setter updates Three material');
    mat0.pbrMetallicRoughness.setBaseColorFactor('#ff0000');
    assert(near(mat0.baseColorFactor![0], 1, 0.02) && near(mat0.baseColorFactor![1], 0, 0.02), 'CSS color string + live-delegating baseColorFactor');
    mat0.setAlphaMode('MASK');
    mat0.setAlphaCutoff(0.35);
    mat0.setDoubleSided(true);
    assert(mat0.alphaMode === 'MASK' && mat0.getAlphaMode() === 'MASK', 'alphaMode getter & method');
    assert(near(mat0.alphaCutoff, 0.35) && near(mat0.getAlphaCutoff(), 0.35), 'alphaCutoff getter & method');
    assert(mat0.doubleSided === true && mat0.getDoubleSided() === true, 'doubleSided getter & method');
  }

  // 5. Lazy-loaded material semantics (`isLoaded`, `ensureLoaded()`)
  {
    const unloadedThree = new THREE.MeshStandardMaterial({name: 'LazyMat'});
    const matLazy = new Material(
      {onUpdate: () => {}},
      0,
      false,
      new Map(),
      new Set(),
      'LazyMat',
      () => null,
      async () => unloadedThree,
    );
    assert(matLazy.isLoaded === false, 'lazy material starts unloaded');
    let threw = false;
    try {
      void matLazy.pbrMetallicRoughness;
    } catch {
      threw = true;
    }
    assert(threw, 'accessing unloaded material throws before ensureLoaded()');
    await matLazy.ensureLoaded();
    assert(matLazy.isLoaded === true, 'ensureLoaded marks material loaded');
    assert(matLazy.pbrMetallicRoughness instanceof PBRMetallicRoughness, 'pbrMetallicRoughness accessible after ensureLoaded');
  }

  // 6. Variant authoring + KHR_texture_transform & KHR_materials_variants exportScene() round-trip
  {
    const prevDoc = (globalThis as any).document;
    (globalThis as any).document = {createElement: () => makeFakeCanvas()};
    try {
      const m0 = new THREE.MeshStandardMaterial({name: 'purple', color: new THREE.Color(0.5, 0, 0.5)});
      const m1 = new THREE.MeshStandardMaterial({name: 'yellow', color: new THREE.Color(1, 1, 0)});
      const m2 = new THREE.MeshStandardMaterial({name: 'red', color: new THREE.Color(1, 0, 0)});
      const origTex = new THREE.Texture();
      m0.map = origTex;

      const baseGltf = {
        asset: {version: '2.0'},
        extensionsUsed: ['KHR_materials_variants'],
        extensions: {
          KHR_materials_variants: {
            variants: [{name: 'Purple Yellow'}, {name: 'Yellow Yellow'}, {name: 'Yellow Red'}],
          },
        },
        samplers: [{minFilter: 9987, magFilter: 9729, wrapS: 10497, wrapT: 10497}],
        images: [{uri: 'box.png'}],
        textures: [{source: 0, sampler: 0, name: 'boxTex'}],
        materials: [
          {name: 'purple', pbrMetallicRoughness: {baseColorFactor: [0.5, 0, 0.5, 1], baseColorTexture: {index: 0}}},
          {name: 'yellow', pbrMetallicRoughness: {baseColorFactor: [1, 1, 0, 1]}},
          {name: 'red', pbrMetallicRoughness: {baseColorFactor: [1, 0, 0, 1]}},
        ],
        meshes: [
          {
            name: 'Box',
            primitives: [
              {
                material: 0,
                extensions: {
                  KHR_materials_variants: {
                    mappings: [
                      {material: 0, variants: [0]},
                      {material: 1, variants: [1, 2]},
                    ],
                  },
                },
              },
            ],
          },
          {
            name: 'Box_1',
            primitives: [
              {
                material: 1,
                extensions: {
                  KHR_materials_variants: {
                    mappings: [
                      {material: 1, variants: [0, 1]},
                      {material: 2, variants: [2]},
                    ],
                  },
                },
              },
            ],
          },
        ],
      };

      const mesh0 = new THREE.Mesh(new THREE.BoxGeometry(), m0);
      mesh0.name = 'Box';
      mesh0.userData.__tlGltfMesh = 0;
      mesh0.userData.__tlGltfPrim = 0;
      const mesh1 = new THREE.Mesh(new THREE.BoxGeometry(), m1);
      mesh1.name = 'Box_1';
      mesh1.userData.__tlGltfMesh = 1;
      mesh1.userData.__tlGltfPrim = 0;

      const associations = new Map<any, any>([
        [m0, {materials: 0}],
        [m1, {materials: 1}],
        [m2, {materials: 2}],
        [origTex, {textures: 0}],
      ]);

      const model = new Model({
        gltf: baseGltf,
        meshes: [mesh0, mesh1],
        gltfMaterials: [m0, m1, m2],
        parser: {associations},
        onUpdate: () => {},
        rasterizeTexture: (_t, w, h) => makeFakeCanvas(w, h) as any,
      });

      assert(model.getAvailableVariants().join(',') === 'Purple Yellow,Yellow Yellow,Yellow Red', 'initial availableVariants');
      assert(model.materials[0].isActive && model.materials[1].isActive && !model.materials[2].isActive, 'initial isActive flags');
      assert(model.materials[2].hasVariant('Yellow Red') && !model.materials[2].hasVariant('Purple Yellow'), 'Material.hasVariant');

      // Switch variant & revert to null
      assert(model.switchVariant('Yellow Red') === true, 'switchVariant Yellow Red');
      assert(mesh0.material === m1 && mesh1.material === m2, 'variant switch swaps mesh materials');
      assert(!model.materials[0].isActive && model.materials[1].isActive && model.materials[2].isActive, 'isActive updated after switch');
      assert(model.switchVariant(null) === true && mesh0.material === m0 && mesh1.material === m1, 'null variant reverts to initial materials');

      // Sampler transform + filter edits
      const samp = model.materials[0].pbrMetallicRoughness.baseColorTexture.texture!.sampler;
      samp.setMinFilter(9728);
      samp.setWrapS(33071);
      samp.setRotation(0.1);
      samp.setOffset({u: 0.2, v: 0.3});
      samp.setScale({u: 0.4, v: 0.5});

      // Attach a newly created KTX2 compressed texture onto material 1
      const ktxThree = new THREE.Texture();
      (ktxThree as any).isCompressedTexture = true;
      ktxThree.image = {width: 8, height: 8};
      ktxThree.userData.mimeType = 'image/png';
      model.materials[1].pbrMetallicRoughness.baseColorTexture.setTexture(
        new Texture(() => {}, ktxThree, {name: 'ktx2_tex', imageMeta: {uri: 'logo.ktx2'}}),
      );

      // Variant authoring: collision returns null, createVariant + duplicate noop, clone, rename, delete
      assert(
        model.createMaterialInstanceForVariant(0, 'dup', 'Purple Yellow') === null,
        'createMaterialInstanceForVariant returns null on variant collision',
      );
      const cloned = model.createMaterialInstanceForVariant(0, 'Emerald', 'GreenVar', true);
      assert(cloned !== null && cloned.index === 3 && cloned.name === 'Emerald', 'cloned variant material created');
      assert(cloned!.isActive === true && !model.materials[0].isActive, 'activateVariant=true activates cloned material');
      assert(model.hasVariant('GreenVar') && cloned!.hasVariant('GreenVar'), 'hasVariant true for new variant');
      cloned!.pbrMetallicRoughness.setBaseColorFactor([0, 0.8, 0.2, 1]);

      model.createVariant('EmptyVar');
      model.createVariant('EmptyVar');
      assert(model.getAvailableVariants().filter((v) => v === 'EmptyVar').length === 1, 'createVariant duplicate is noop');
      model.setMaterialToVariant(2, 'EmptyVar');
      assert(model.materials[2].hasVariant('EmptyVar'), 'setMaterialToVariant maps primitive using material 2');

      model.updateVariantName('Yellow Red', 'RenamedRed');
      assert(model.hasVariant('RenamedRed') && !model.hasVariant('Yellow Red'), 'updateVariantName renames variant');

      model.deleteVariant('Yellow Yellow');
      assert(!model.hasVariant('Yellow Yellow') && !model.materials[1].hasVariant('Yellow Yellow'), 'deleteVariant removes variant');
      model.createVariant('AfterDelete');
      assert(model.hasVariant('AfterDelete'), 'createVariant after delete allocates unique index');

      // Export round-trip via Model.exportToGltf
      const exported = await model.exportToGltf(baseGltf, new Uint8Array([1, 2, 3, 4]));
      const eg = exported.gltf;
      assert(eg.extensionsUsed.includes('KHR_texture_transform'), 'export marks KHR_texture_transform used');
      assert(eg.extensionsUsed.includes('KHR_materials_variants'), 'export marks KHR_materials_variants used');
      const tf = eg.materials[0].pbrMetallicRoughness.baseColorTexture.extensions.KHR_texture_transform;
      assert(
        near(tf.rotation, 0.1) && near(tf.offset[0], 0.2) && near(tf.offset[1], 0.3) && near(tf.scale[0], 0.4) && near(tf.scale[1], 0.5),
        'KHR_texture_transform values exported accurately',
      );
      const sIdx = eg.textures[0].sampler;
      assert(
        sIdx === 1 &&
          eg.samplers[sIdx].minFilter === 9728 &&
          eg.samplers[sIdx].wrapS === 33071 &&
          eg.samplers[0].minFilter === 9987,
        'dirty sampler pushes new sampler without mutating shared sampler in place',
      );
      assert(eg.materials.length === 4 && eg.materials[3].name === 'Emerald', 'cloned variant material exported');
      assert(eg.materials[1].pbrMetallicRoughness.baseColorTexture.index === 1, 'newly added KTX2 texture embedded into exported glTF');
      assert(eg.images[1].mimeType === 'image/png' && typeof eg.images[1].bufferView === 'number', 'KTX2 texture encoded as PNG bufferView');
      assert(exported.bin.byteLength > 4, 'exported BIN contains appended PNG bytes');

      const varNames = eg.extensions.KHR_materials_variants.variants.map((v: any) => v.name);
      assert(
        varNames.includes('Purple Yellow') &&
          varNames.includes('RenamedRed') &&
          varNames.includes('GreenVar') &&
          !varNames.includes('Yellow Yellow'),
        'exported KHR_materials_variants list reflects rename, create, and delete',
      );
      // Primitive 0 default material stays 0 (original) even though GreenVar was active!
      assert(eg.meshes[0].primitives[0].material === 0, 'primitive default material preserved during variant export');
      const boxMaps = eg.meshes[0].primitives[0].extensions.KHR_materials_variants.mappings;
      assert(boxMaps.some((mp: any) => mp.material === 3), 'cloned variant material mapping exported on Box primitive');
    } finally {
      (globalThis as any).document = prevDoc;
    }
  }

  // 7. ThreeLiveElement capability checks, mapURLs(), originalGltfJson, and Lottie dynamic loader
  {
    const el = Object.create(ThreeLiveElement.prototype) as ThreeLiveElement;
    (el as any)._attrs = new Map<string, string>([['capabilities', 'none']]);
    (el as any).getAttribute = (k: string) => (el as any)._attrs.get(k) ?? null;
    (el as any).hasAttribute = (k: string) => (el as any)._attrs.has(k);
    (el as any).dispatchEvent = () => true;

    // originalGltfJson returns null before load, deep copy after load
    assert(el.originalGltfJson === null, 'originalGltfJson is null when no model loaded');
    (el as any)._originalGltfJson = JSON.parse(JSON.stringify({asset: {version: '2.0'}, materials: [{name: 'Orig'}]}));
    assert(el.originalGltfJson?.materials?.[0]?.name === 'Orig', 'originalGltfJson returns loaded JSON');

    // capabilities="none" denies remote URLs on createTexture, createVideoTexture, createLottieTexture
    let deniedImg = false;
    try {
      await el.createTexture('https://evil.example/a.png');
    } catch (e: any) {
      deniedImg = /remote_content/.test(String(e?.message));
    }
    assert(deniedImg, 'createTexture denies network URL under capabilities="none"');

    let deniedVid = false;
    try {
      el.createVideoTexture('https://evil.example/v.mp4');
    } catch (e: any) {
      deniedVid = /remote_content/.test(String(e?.message));
    }
    assert(deniedVid, 'createVideoTexture denies network URL under capabilities="none"');

    let deniedLottie = false;
    try {
      await el.createLottieTexture('https://evil.example/anim.json');
    } catch (e: any) {
      deniedLottie = /remote_content/.test(String(e?.message));
    }
    assert(deniedLottie, 'createLottieTexture denies network URL under capabilities="none"');

    // mapURLs() applies before capability check & loader invocation, and createVideoTexture/createCanvasTexture are sync
    (el as any)._attrs.set('capabilities', 'viewer');
    let seenMappedUri = '';
    const mockCanvas = makeFakeCanvas();
    const mockTex = new Texture(() => {}, new THREE.CanvasTexture(mockCanvas as any));
    (el as any).viewer = {
      createTextureFromUri: async (_u: string, mapped: string) => {
        seenMappedUri = mapped;
        return mockTex;
      },
      createVideoTextureFromUri: (_u: string, mapped: string) => {
        seenMappedUri = mapped;
        return mockTex;
      },
      createCanvasTexture: () => mockTex,
      createLottieTextureFromUri: async (_u: string, mapped: string, loaderUrl: string, q: number) => {
        seenMappedUri = `${mapped}|${loaderUrl}|${q}`;
        return mockTex;
      },
    };

    ThreeLiveElement.mapURLs((u) => u.replace('/old/', '/new/'));
    try {
      const t1 = await el.createTexture('/old/tex.png');
      assert(t1 === mockTex && seenMappedUri === '/new/tex.png', 'createTexture applies mapURLs()');
      const tv = el.createVideoTexture('/old/vid.mp4');
      assert(tv instanceof Texture && seenMappedUri === '/new/vid.mp4', 'createVideoTexture is synchronous and applies mapURLs()');
      const tc = el.createCanvasTexture();
      assert(tc instanceof Texture, 'createCanvasTexture is synchronous');

      // Dynamic LottieLoader URL test: https:, same-origin relative .js, and disallowed scheme rejection
      const prevLottie = ThreeLiveElement.lottieLoaderLocation;
      const prevLoc = (globalThis as any).location;
      try {
        // Reject data:, blob:, javascript:, file:, and non-JS relative paths
        for (const bad of [
          'data:text/javascript,export class LottieLoader{}',
          'blob:https://example.com/uuid',
          'javascript:alert(1)',
          'file:///etc/passwd',
        ]) {
          ThreeLiveElement.lottieLoaderLocation = bad;
          let rejected = false;
          try {
            await el.createLottieTexture('data:application/json,{}');
          } catch (e: any) {
            rejected = /Disallowed lottieLoader URL/.test(String(e?.message));
          }
          assert(rejected, `createLottieTexture rejects disallowed loader URL scheme: ${bad.split(':')[0]}:`);
        }

        // Cross-origin https: URL allowed under capabilities="viewer"
        ThreeLiveElement.lottieLoaderLocation = 'https://cdn.example.com/LottieLoader.js';
        const tlHttps = await el.createLottieTexture('/old/anim.json', 2);
        assert(
          tlHttps === mockTex && seenMappedUri === '/new/anim.json|https://cdn.example.com/LottieLoader.js|2',
          'createLottieTexture passes mapped URL, https lottieLoaderLocation, and quality',
        );

        // Same-origin relative .js allowed when location has non-opaque origin; non-.js rejected
        (globalThis as any).location = {origin: 'https://app.example', href: 'https://app.example/index.html'};
        ThreeLiveElement.lottieLoaderLocation = '/local/LottieLoader.js';
        const tlRel = await el.createLottieTexture('/old/anim.json', 3);
        assert(
          tlRel === mockTex && seenMappedUri === '/new/anim.json|/local/LottieLoader.js|3',
          'createLottieTexture allows same-origin relative .js loader URL',
        );
        ThreeLiveElement.lottieLoaderLocation = '/local/not-a-script.txt';
        let rejectedNonJs = false;
        try {
          await el.createLottieTexture('/old/anim.json');
        } catch (e: any) {
          rejectedNonJs = /Disallowed lottieLoader URL/.test(String(e?.message));
        }
        assert(rejectedNonJs, 'createLottieTexture rejects relative non-.js/.mjs loader URL');
      } finally {
        ThreeLiveElement.lottieLoaderLocation = prevLottie;
        (globalThis as any).location = prevLoc;
      }
    } finally {
      ThreeLiveElement.mapURLs(null);
    }

    // exportScene() delegates to liveModel.exportToGltf when available
    const glbIn = {
      gltf: {asset: {version: '2.0'}, materials: [{name: 'Orig', pbrMetallicRoughness: {baseColorFactor: [1, 1, 1, 1]}}]},
      bin: new Uint8Array([1, 2, 3, 4]),
    };
    const liveM = new THREE.MeshStandardMaterial({name: 'Orig', color: new THREE.Color(0, 1, 0)});
    const liveModel = new Model({
      gltf: glbIn.gltf,
      meshes: [new THREE.Mesh(new THREE.BoxGeometry(), liveM)],
      gltfMaterials: [liveM],
      onUpdate: () => {},
    });
    liveModel.materials[0].name = 'Edited';
    liveModel.createVariant('ExportVar');
    (el as any).currentModel = glbIn;
    (el as any).viewer = {getModel: () => liveModel};
    const blob = await el.exportScene({binary: true});
    const parsed = toGLBData(await blob.arrayBuffer());
    assert(parsed.gltf.materials[0].name === 'Edited', 'exportScene syncs live Model material name');
    assert(
      parsed.gltf.extensions?.KHR_materials_variants?.variants?.[0]?.name === 'ExportVar',
      'exportScene exports live Model variants',
    );
  }

  // 8. Audit regression tests (real ThreeJsView methods, empty baseBin, lazy race, rvfc dedup, Lottie cleanup, Image spec)
  {
    // 8a. Real ThreeJsView: createVideoTextureFromUri, createCanvasTexture, RepeatWrapping, rasterizeTextureToCanvas ShaderMaterial, clearScene() texture+Lottie cleanup
    const prevDoc = (globalThis as any).document;
    const mockVideos: any[] = [];
    let shaderMatSeen: any = null;
    const mockRenderer = {
      getRenderTarget: () => null,
      setRenderTarget: () => {},
      render: (scene: any) => {
        const mesh = scene?.children?.[0];
        if (mesh?.material) shaderMatSeen = mesh.material;
      },
      readRenderTargetPixels: (_rt: any, _x: number, _y: number, _w: number, _h: number, buf: Uint8Array) => {
        buf.fill(200);
      },
    };
    (globalThis as any).document = {
      createElement: (tag: string) => {
        if (tag === 'video') {
          const v = {
            tagName: 'VIDEO',
            crossOrigin: '',
            src: '',
            muted: false,
            playsInline: false,
            loop: false,
            paused: false,
            play: () => Promise.resolve(),
            pause: function () { this.paused = true; },
            removeAttribute: function (k: string) { if (k === 'src') this.src = ''; },
            load: () => {},
          };
          mockVideos.push(v);
          return v;
        }
        return makeFakeCanvas();
      },
    };
    try {
      const view: any = Object.create(ThreeJsView.prototype);
      view.destroyed = false;
      view.renderer = mockRenderer;
      view.createdVideos = new Set();
      view.createdTextures = new Set();
      view.meshObjects = [];
      view.nodeObjects = [];
      view.meshes = [];
      view.worldMatrices = [];
      view.initialNodeTransforms = [];
      view.originalEmissives = new Map();
      view.meshMobilities = new Map();
      view.originalEmissiveIntensities = new Map();
      view.selectedMeshNames = new Set();
      view.syntheticMeshMap = new Map();
      view.modelRoot = new THREE.Group();
      view.contactShadow = {invalidate: () => {}};
      view.postProcessing = {clearScene: () => {}};
      view.applyDefaultEnvBalance = () => {};
      view.clearMeshBVHs = () => {};
      view.render = () => {};
      view.requestRender = () => {};

      const vTex = view.createVideoTextureFromUri('vid.mp4', 'vid.mp4', false);
      assert(vTex instanceof Texture && (vTex._t as any).isVideoTexture === true, 'ThreeJsView.createVideoTextureFromUri constructs real VideoTexture');
      assert(vTex._t.wrapS === THREE.RepeatWrapping && vTex._t.wrapT === THREE.RepeatWrapping, 'wrapSceneTexture sets RepeatWrapping');
      assert(vTex.source.element === mockVideos[0], 'VideoTexture source.element exposes HTMLVideoElement');

      const cTex = view.createCanvasTexture();
      assert(cTex instanceof Texture && (cTex._t as any).isCanvasTexture === true, 'ThreeJsView.createCanvasTexture constructs real CanvasTexture');
      assert(cTex.source.element?.tagName === 'CANVAS', 'CanvasTexture source.element exposes HTMLCanvasElement');

      // rasterizeTextureToCanvas uses ShaderMaterial with uSrgb=1 for SRGBColorSpace and 0 for linear
      const srgbTex = new THREE.Texture();
      srgbTex.colorSpace = THREE.SRGBColorSpace;
      const outSrgb = view.rasterizeTextureToCanvas(srgbTex, 4, 4);
      assert(outSrgb !== null && shaderMatSeen instanceof THREE.ShaderMaterial, 'rasterizeTextureToCanvas uses ShaderMaterial');
      assert(shaderMatSeen?.uniforms?.uSrgb?.value === 1 && shaderMatSeen?.uniforms?.tMap?.value === srgbTex, 'rasterizeTextureToCanvas enables sRGB OETF for SRGBColorSpace');

      const linTex = new THREE.Texture();
      linTex.colorSpace = THREE.NoColorSpace;
      view.rasterizeTextureToCanvas(linTex, 4, 4);
      assert(shaderMatSeen?.uniforms?.uSrgb?.value === 0, 'rasterizeTextureToCanvas disables sRGB OETF for linear textures');

      // Lottie animation.destroy() & GPU texture.dispose() on clearScene()
      let lottieDestroyed = 0;
      let texDisposed = 0;
      const lottieThree = new THREE.Texture();
      (lottieThree as any).animation = {destroy: () => lottieDestroyed++};
      lottieThree.dispose = () => { texDisposed++; };
      view.createdTextures.add(lottieThree);
      view.clearScene();
      assert(lottieDestroyed === 1 && texDisposed === 1 && view.createdTextures.size === 0, 'clearScene destroys Lottie animation and disposes createdTextures');
      assert(mockVideos[0].paused === true && view.createdVideos.size === 0, 'clearScene pauses and clears createdVideos');
    } finally {
      (globalThis as any).document = prevDoc;
    }

    // 8b. Empty baseBin + 1 new texture export creates/updates gltf.buffers[0] without uri
    {
      const prevDoc2 = (globalThis as any).document;
      (globalThis as any).document = {createElement: () => makeFakeCanvas()};
      try {
        const m0 = new THREE.MeshStandardMaterial({name: 'Mat'});
        const mesh0 = new THREE.Mesh(new THREE.BoxGeometry(), m0);
        const baseGltf = {
          asset: {version: '2.0'},
          buffers: [{uri: 'external.bin', byteLength: 0}],
          materials: [{name: 'Mat'}],
          meshes: [{primitives: [{material: 0}]}],
        };
        const model = new Model({
          gltf: baseGltf,
          meshes: [mesh0],
          parser: {associations: new Map([[m0, {materials: 0}]])},
          onUpdate: () => {},
        });
        const newT = new THREE.CanvasTexture(makeFakeCanvas() as any);
        model.materials[0].pbrMetallicRoughness.baseColorTexture.setTexture(new Texture(() => {}, newT));
        const res = await model.exportToGltf(baseGltf, new Uint8Array(0));
        assert(res.bin.byteLength > 0, 'empty baseBin + 1 texture produces non-empty bin');
        assert(
          res.gltf.buffers?.[0]?.byteLength === res.bin.byteLength && res.gltf.buffers[0].uri === undefined,
          'empty baseBin + 1 texture updates buffers[0].byteLength and deletes uri',
        );
      } finally {
        (globalThis as any).document = prevDoc2;
      }
    }

    // 8c. Lazy material loading (isLoaded === false, concurrent ensureLoaded() dedup, async switchVariant race guard)
    {
      const m0 = new THREE.MeshStandardMaterial({name: 'Init'});
      const mA = new THREE.MeshStandardMaterial({name: 'SlowA'});
      const mB = new THREE.MeshStandardMaterial({name: 'FastB'});
      const mesh0 = new THREE.Mesh(new THREE.BoxGeometry(), m0);
      mesh0.userData.__tlGltfMesh = 0;
      mesh0.userData.__tlGltfPrim = 0;
      let resolveSlowA!: (m: THREE.Material) => void;
      let loadCallsA = 0;
      const gltf = {
        asset: {version: '2.0'},
        extensions: {KHR_materials_variants: {variants: [{name: 'SlowA'}, {name: 'FastB'}]}},
        materials: [{name: 'Init'}, {name: 'SlowA'}, {name: 'FastB'}],
        meshes: [{
          primitives: [{
            material: 0,
            extensions: {
              KHR_materials_variants: {
                mappings: [{material: 1, variants: [0]}, {material: 2, variants: [1]}],
              },
            },
          }],
        }],
      };
      const parser = {
        associations: new Map([[m0, {materials: 0}]]),
        getDependency: (_type: string, idx: number) => {
          if (idx === 1) {
            loadCallsA++;
            return new Promise<THREE.Material>((r) => { resolveSlowA = r; });
          }
          return Promise.resolve(mB);
        },
      };
      const model = new Model({gltf, meshes: [mesh0], parser, onUpdate: () => {}});
      assert(model.materials[0].isLoaded === true && model.materials[1].isLoaded === false && model.materials[2].isLoaded === false, 'unused variant materials start lazy (isLoaded === false)');

      // Concurrent ensureLoaded() on SlowA invokes getDependency only once
      const p1 = model.materials[1].ensureLoaded();
      const p2 = model.materials[1].ensureLoaded();
      assert(loadCallsA === 1, 'concurrent ensureLoaded() deduplicates getDependency calls');

      // Switch to SlowA (still pending), then immediately switch to FastB
      model.switchVariant('SlowA');
      model.switchVariant('FastB');
      await model.whenVariantReady();
      assert(mesh0.material === mB && model.materials[2].isActive, 'FastB applied cleanly');
      // Now SlowA finishes later — monotonic _vseq guard prevents clobbering FastB!
      resolveSlowA(mA);
      await Promise.all([p1, p2]);
      await new Promise((r) => setTimeout(r, 0));
      assert(mesh0.material === mB && model.materials[2].isActive && !model.materials[1].isActive, 'stale async variant switch does not clobber newer variant');
      assert(model.materials[1].isLoaded === true, 'SlowA is now loaded after ensureLoaded');
    }

    // 8d. Sampler transform setters enable matrixAutoUpdate on glTF textures loaded with matrixAutoUpdate = false
    {
      const t = new THREE.Texture();
      let updateMatrixCount = 0;
      t.updateMatrix = () => { updateMatrixCount++; };
      const s = new Sampler(() => {}, t);
      t.matrixAutoUpdate = false;
      s.setRotation(0.3);
      assert(t.matrixAutoUpdate === true && updateMatrixCount === 1, 'setRotation sets matrixAutoUpdate=true and calls updateMatrix');
      t.matrixAutoUpdate = false;
      s.setScale({u: 2, v: 2});
      assert(t.matrixAutoUpdate === true && updateMatrixCount === 2, 'setScale sets matrixAutoUpdate=true and calls updateMatrix');
      t.matrixAutoUpdate = false;
      s.setOffset({u: 0.5, v: 0.5});
      assert(t.matrixAutoUpdate === true && updateMatrixCount === 3, 'setOffset sets matrixAutoUpdate=true and calls updateMatrix');
    }

    // 8e. createMaterialInstanceForVariant(..., true) syncs el.variantName & variant-name attr, + cloned material preserves source JSON fields
    {
      const m0 = new THREE.MeshStandardMaterial({name: 'Base', color: new THREE.Color(1, 1, 1)});
      const mesh0 = new THREE.Mesh(new THREE.BoxGeometry(), m0);
      mesh0.userData.__tlGltfMesh = 0;
      mesh0.userData.__tlGltfPrim = 0;
      const baseGltf = {
        asset: {version: '2.0'},
        materials: [{
          name: 'Base',
          emissiveFactor: [0.1, 0.2, 0.3],
          extensions: {KHR_materials_clearcoat: {clearcoatFactor: 0.5}},
          pbrMetallicRoughness: {baseColorFactor: [1, 1, 1, 1]},
        }],
        meshes: [{primitives: [{material: 0}]}],
      };
      let trackedVar: string | null = null;
      const el = Object.create(ThreeLiveElement.prototype) as any;
      el._attrs = new Map<string, string>();
      el.getAttribute = (k: string) => el._attrs.get(k) ?? null;
      el.hasAttribute = (k: string) => el._attrs.has(k);
      el.setAttribute = (k: string, v: string) => el._attrs.set(k, String(v));
      el.removeAttribute = (k: string) => el._attrs.delete(k);
      el._syncingVariant = false;
      const firedEvents: any[] = [];
      el.fireEvent = (name: string, detail?: any) => firedEvents.push({name, detail});
      const model = new Model({
        gltf: baseGltf,
        meshes: [mesh0],
        parser: {associations: new Map([[m0, {materials: 0}]])},
        onUpdate: () => {},
        onVariantStateChange: (n) => {
          trackedVar = n;
          el._syncingVariant = true;
          el.setAttr('variant-name', n);
          el._syncingVariant = false;
        },
      });
      el.viewer = {
        getModel: () => model,
        getVariantName: () => trackedVar,
        selectVariant: (n: string | null) => model.switchVariant(n),
        whenVariantReady: () => model.whenVariantReady(),
      };
      const cloned = model.createMaterialInstanceForVariant(0, 'Cloned', 'NewVar', true);
      assert(cloned !== null && el.variantName === 'NewVar' && el.getAttribute('variant-name') === 'NewVar', 'createMaterialInstanceForVariant(..., true) syncs el.variantName & attribute');
      model.updateVariantName('NewVar', 'RenamedVar');
      assert(el.variantName === 'RenamedVar' && el.getAttribute('variant-name') === 'RenamedVar', 'updateVariantName syncs el.variantName & attribute');
      model.deleteVariant('RenamedVar');
      assert(el.variantName === null && el.getAttribute('variant-name') === null, 'deleteVariant clears el.variantName & attribute');

      // selectVariant waits for whenVariantReady() before firing variant-applied
      let resolveReady!: () => void;
      el.viewer.whenVariantReady = () => new Promise<void>((r) => { resolveReady = r; });
      firedEvents.length = 0;
      el.selectVariant(null);
      await Promise.resolve();
      await Promise.resolve();
      assert(firedEvents.length === 0, 'variant-applied does not fire before whenVariantReady resolves');
      resolveReady();
      await new Promise((r) => setTimeout(r, 0));
      assert(firedEvents.length === 1 && firedEvents[0].name === 'variant-applied', 'variant-applied fires after whenVariantReady resolves');

      // Cloned variant material inherits source material JSON fields in exportToGltf
      const exp = await model.exportToGltf(baseGltf, undefined);
      assert(
        exp.gltf.materials[1]?.emissiveFactor?.[1] === 0.2 &&
          exp.gltf.materials[1]?.extensions?.KHR_materials_clearcoat?.clearcoatFactor === 0.5,
        'cloned variant material preserves source material JSON fields on export',
      );
    }

    // 8f. Double setTexture(videoTex) deduplicates requestVideoFrameCallback via generation counter
    {
      const rvfcCallbacks: Array<() => void> = [];
      let updates = 0;
      const vidTex = new THREE.Texture({
        requestVideoFrameCallback: (cb: () => void) => rvfcCallbacks.push(cb),
      } as any);
      (vidTex as any).isVideoTexture = true;
      const mat = new THREE.MeshStandardMaterial();
      const ti = new TextureInfo({onUpdate: () => updates++}, 'baseColor', null, new Set([mat]));
      const wrapped = new Texture(() => {}, vidTex);
      ti.setTexture(wrapped);
      ti.setTexture(wrapped);
      assert(rvfcCallbacks.length === 2, 'two setTexture calls registered two callbacks');
      const uBefore = updates;
      rvfcCallbacks[0](); // stale first-generation callback!
      assert(updates === uBefore && rvfcCallbacks.length === 2, 'stale rvfc callback is ignored and does not re-register');
      rvfcCallbacks[1](); // active second-generation callback!
      assert(updates === uBefore + 1 && rvfcCallbacks.length === 3, 'active rvfc callback ticks and re-registers');
      ti.dispose();
    }

    // 8g. Image.element & Image.update() match upstream spec
    {
      let updates = 0;
      const regularTex = new THREE.Texture({width: 8, height: 8} as any);
      const regularImg = new Image(() => updates++, regularTex);
      assert(regularImg.element === undefined, 'Image.element is undefined for regular non-canvas/non-video texture');
      const vReg = regularTex.version;
      regularImg.update();
      assert(regularTex.version === vReg && updates === 0, 'Image.update() is no-op for non-canvas texture');

      const lottieTex = new THREE.Texture(makeFakeCanvas() as any);
      (lottieTex as any).isCanvasTexture = true;
      (lottieTex as any).animation = {play: () => {}};
      const lottieImg = new Image(() => updates++, lottieTex);
      assert(lottieImg.element !== undefined, 'Image.element is defined for canvas/Lottie texture');
      lottieImg.update();
      assert(updates === 0, 'Image.update() is no-op for Lottie canvas texture');
    }
  }

  // 9. Native iOS Swift & Android Kotlin parity files exist with expected APIs
  {
    const root = path.resolve(__dirname, '../../..');
    const iosSg = fs.readFileSync(
      path.join(root, 'mobile/ios/Sources/ThreeLiveRuntime/XRSceneGraph.swift'),
      'utf8',
    );
    const iosSession = fs.readFileSync(
      path.join(root, 'mobile/ios/Sources/ThreeLiveRuntime/XRLiveRuntimeSession.swift'),
      'utf8',
    );
    const androidSg = fs.readFileSync(
      path.join(root, 'mobile/android-runtime/src/main/java/com/google/threelive/SceneGraphState.kt'),
      'utf8',
    );
    const androidSession = fs.readFileSync(
      path.join(root, 'mobile/android-runtime/src/main/java/com/google/threelive/XRLiveRuntimeSession.kt'),
      'utf8',
    );
    assert(iosSg.includes('struct XRSamplerState') && iosSg.includes('struct XRMaterialTextureSlots'), 'iOS XRSceneGraph.swift defines sampler/texture state');
    assert(
      iosSession.includes('func createVariant(') &&
        iosSession.includes('func createMaterialInstanceForVariant(') &&
        iosSession.includes('func deleteVariant(') &&
        iosSession.includes('func updateVariantName('),
      'iOS XRLiveRuntimeSession implements full variant authoring',
    );
    assert(androidSg.includes('data class SamplerState') && androidSg.includes('class MaterialTextureSlots'), 'Android SceneGraphState.kt defines sampler/texture state');
    assert(
      androidSession.includes('fun createVariant(') &&
        androidSession.includes('fun createMaterialInstanceForVariant(') &&
        androidSession.includes('fun deleteVariant(') &&
        androidSession.includes('fun updateVariantName('),
      'Android XRLiveRuntimeSession implements full variant authoring',
    );
  }

  console.log(`PR 4a scene-graph/textures/samplers/variants tests: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
