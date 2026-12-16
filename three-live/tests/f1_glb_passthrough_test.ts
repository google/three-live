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
 * @fileoverview F1 — First-class `.glb` pass-through Web parity tests:
 * 1. Processed external-style GLB (`MOZ_lightmap` + `extras.xr.lightMapMoods` + `TEXCOORD_1` +
 *    pooled `bufferViews` with non-zero `accessor.byteOffset` + RGB8 PNG) parses & swaps moods
 *    cleanly via `parseGLB`, `createMozLightmapGltfPlugin`, and `hydrateGLBDataToThree`.
 * 2. `resolveAssetsInGlb` remaps `MOZ_lightmap.index` (incl. `intensity` + `KHR_texture_transform`)
 *    and `extras.xr.lightMapMoods[*].index` by `texBase > 0`, auto-propagates `MOZ_lightmap` into
 *    root `extensionsUsed`, and rejects out-of-range lightmap / mood indices.
 * 3. `glbToUSDZ` on a raw external GLB preserves `primvars:st1`, `LightmapTexture`,
 *    `lightMapMoods`, AND bakes `MOZ_lightmap.extensions.KHR_texture_transform` into `primvars:st1`.
 * 4. `three-author.ts` `ENABLE_SERVER_EXTRACT` (`__three_live_extract_scene_raw__`) remaps
 *    `raw_uvs1` across seam-split `uvSpace: 'world-metric'` meshes (single-group & multi-group).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import * as THREE from 'three';
import {resolveAssetsInGlb} from '../src/asset-resolver';
import {packGLBDataToArrayBuffer, parseGLB} from '../src/glb-utils';
import {
  applyLightMapMoodToMaterials,
  createMozLightmapGltfPlugin,
} from '../src/lightmap-shadows';
import {glbToUSDZ} from '../src/three-convert';
import {hydrateGLBDataToThree} from '../src/three-hydrate';

// Minimal valid 1x1 opaque RGB8 PNG (IHDR colorType = 2).
const RGB8_PNG_1X1 = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
  0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41,
  0x54, 0x78, 0x9c, 0x63, 0xf8, 0xcf, 0xc0, 0x00,
  0x00, 0x03, 0x01, 0x01, 0x00, 0xc9, 0xfe, 0x92,
  0xef, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
  0x44, 0xae, 0x42, 0x60, 0x82,
]);

function concatAligned4(chunks: Uint8Array[]): {bin: Uint8Array; offsets: number[]} {
  const offsets: number[] = [];
  let total = 0;
  for (const c of chunks) {
    total = (total + 3) & ~3;
    offsets.push(total);
    total += c.byteLength;
  }
  total = (total + 3) & ~3;
  const bin = new Uint8Array(total);
  for (let i = 0; i < chunks.length; i++) {
    bin.set(chunks[i]!, offsets[i]!);
  }
  return {bin, offsets};
}

function asBytes(arr: ArrayBufferView): Uint8Array {
  return new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
}

function extractUsdaFromUsdz(usdz: Uint8Array): string {
  let pos = 0;
  const dv = new DataView(usdz.buffer, usdz.byteOffset, usdz.byteLength);
  const td = new TextDecoder();
  while (pos + 30 <= usdz.byteLength && dv.getUint32(pos, true) === 0x04034b50) {
    const compLen = dv.getUint32(pos + 18, true);
    const nameLen = dv.getUint16(pos + 26, true);
    const extraLen = dv.getUint16(pos + 28, true);
    const name = td.decode(usdz.subarray(pos + 30, pos + 30 + nameLen));
    const dataStart = pos + 30 + nameLen + extraLen;
    if (name.endsWith('.usda')) {
      return td.decode(usdz.subarray(dataStart, dataStart + compLen));
    }
    pos = dataStart + compLen;
  }
  throw new Error('No .usda entry found in USDZ');
}

async function run(): Promise<void> {
  assert.equal(RGB8_PNG_1X1[25], 2, 'fixture PNG is opaque RGB8 (colorType=2)');

  // 1. Pooled external-style GLB (shared stride-12 POS/NRM BV & stride-8 UV0/UV1 BV with non-zero
  //    accessor.byteOffset + RGB8 PNG + MOZ_lightmap + lightMapMoods + KHR_texture_transform).
  const pos = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const nrm = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]);
  const uv0 = new Float32Array([0, 0, 1, 0, 0, 1]);
  const uv1 = new Float32Array([0.1, 0.2, 0.7, 0.2, 0.1, 0.7]);
  const idx = new Uint16Array([0, 1, 2]);
  const pooledVec3 = new Uint8Array(pos.byteLength + nrm.byteLength);
  pooledVec3.set(asBytes(pos), 0);
  pooledVec3.set(asBytes(nrm), pos.byteLength);
  const pooledVec2 = new Uint8Array(uv0.byteLength + uv1.byteLength);
  pooledVec2.set(asBytes(uv0), 0);
  pooledVec2.set(asBytes(uv1), uv0.byteLength);

  const {bin, offsets} = concatAligned4([
    RGB8_PNG_1X1,
    RGB8_PNG_1X1,
    RGB8_PNG_1X1,
    pooledVec3,
    pooledVec2,
    asBytes(idx),
  ]);
  const extGltf = {
    asset: {version: '2.0', generator: 'F1-Pooled-Test'},
    extensionsUsed: ['MOZ_lightmap', 'KHR_texture_transform'],
    buffers: [{byteLength: bin.byteLength}],
    bufferViews: [
      {buffer: 0, byteOffset: offsets[0], byteLength: RGB8_PNG_1X1.byteLength},
      {buffer: 0, byteOffset: offsets[1], byteLength: RGB8_PNG_1X1.byteLength},
      {buffer: 0, byteOffset: offsets[2], byteLength: RGB8_PNG_1X1.byteLength},
      {buffer: 0, byteOffset: offsets[3], byteLength: pooledVec3.byteLength, byteStride: 12, target: 34962},
      {buffer: 0, byteOffset: offsets[4], byteLength: pooledVec2.byteLength, byteStride: 8, target: 34962},
      {buffer: 0, byteOffset: offsets[5], byteLength: idx.byteLength, target: 34963},
    ],
    accessors: [
      {bufferView: 3, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0]},
      {bufferView: 3, byteOffset: 36, componentType: 5126, count: 3, type: 'VEC3'},
      {bufferView: 4, componentType: 5126, count: 3, type: 'VEC2'},
      {bufferView: 4, byteOffset: 24, componentType: 5126, count: 3, type: 'VEC2'},
      {bufferView: 5, componentType: 5123, count: 3, type: 'SCALAR'},
    ],
    images: [
      {bufferView: 0, mimeType: 'image/png', name: 'lm_day_rgb8'},
      {bufferView: 1, mimeType: 'image/png', name: 'lm_dusk_rgb8'},
      {bufferView: 2, mimeType: 'image/png', name: 'lm_night_rgb8'},
    ],
    textures: [
      {source: 0, name: 'lmDay'},
      {source: 1, name: 'lmDusk'},
      {source: 2, name: 'lmNight'},
    ],
    materials: [
      {
        name: 'PooledBakedWall',
        pbrMetallicRoughness: {baseColorFactor: [1, 1, 1, 1], roughnessFactor: 0.9, metallicFactor: 0},
        extensions: {
          MOZ_lightmap: {
            index: 0,
            texCoord: 1,
            intensity: 1.4,
            extensions: {KHR_texture_transform: {offset: [0.05, 0.1], scale: [0.5, 0.5]}},
          },
        },
        extras: {
          xr: {
            lightMapMoods: {
              dusk: {index: 1, texCoord: 1, intensity: 0.85},
              night: {index: 2, intensity: 0.35},
            },
          },
        },
      },
    ],
    meshes: [
      {
        name: 'Batch_default_mat0_0',
        primitives: [
          {attributes: {POSITION: 0, NORMAL: 1, TEXCOORD_0: 2, TEXCOORD_1: 3}, indices: 4, material: 0},
        ],
      },
    ],
    nodes: [{name: 'Batch_default_mat0_0', mesh: 0}],
    scenes: [{nodes: [0]}],
    scene: 0,
  };
  const glbBuf = packGLBDataToArrayBuffer({gltf: extGltf, bin: bin.buffer});
  const parsed = parseGLB(glbBuf);
  assert.equal(parsed.gltf.bufferViews.length, 6);
  assert.equal(parsed.gltf.accessors[3].byteOffset, 24);

  // Hydrate via `createMozLightmapGltfPlugin` (GLTFLoader path) & swap moods cleanly.
  const fakeTex = [new THREE.Texture(), new THREE.Texture(), new THREE.Texture()];
  fakeTex[0]!.name = 'lmDay';
  fakeTex[1]!.name = 'lmDusk';
  fakeTex[2]!.name = 'lmNight';
  const associations = new Map<unknown, {materials?: number}>();
  const plugin = createMozLightmapGltfPlugin(THREE)({
    json: parsed.gltf,
    associations,
    async assignTexture(params: Record<string, any>, mapName: string, mapDef: any, cs: string) {
      const t = fakeTex[mapDef.index]!.clone();
      t.channel = mapDef.texCoord ?? 0;
      t.colorSpace = cs as THREE.ColorSpace;
      params[mapName] = t;
      return t;
    },
  });
  const matParams: Record<string, any> = {};
  await plugin.extendMaterialParams(0, matParams);
  const mat = new THREE.MeshStandardMaterial(matParams);
  associations.set(mat, {materials: 0});
  await plugin.afterRoot({scene: new THREE.Mesh(new THREE.BufferGeometry(), mat)});
  assert.equal(mat.lightMap?.name, 'lmDay');
  assert.equal(mat.lightMap?.channel, 1);
  assert.equal(mat.lightMap?.colorSpace, THREE.SRGBColorSpace);
  assert(Math.abs(mat.lightMapIntensity - 1.4) < 1e-6);

  assert.equal(applyLightMapMoodToMaterials([mat], 'dusk'), true);
  assert.equal(mat.lightMap?.name, 'lmDusk');
  assert(Math.abs(mat.lightMapIntensity - 0.85) < 1e-6);
  assert.equal(applyLightMapMoodToMaterials([mat], 'NIGHT'), true);
  assert.equal(mat.lightMap?.name, 'lmNight');
  assert(Math.abs(mat.lightMapIntensity - 0.35) < 1e-6);
  assert.equal(applyLightMapMoodToMaterials([mat], 'unlisted'), true);
  assert.equal(mat.lightMap?.name, 'lmDay');
  assert.equal(applyLightMapMoodToMaterials([mat], null), false, 'zero drift at base');

  // Hydrate via `hydrateGLBDataToThree` as well (verifies pooled TEXCOORD_1 byteOffset!).
  const hydrated = hydrateGLBDataToThree(parsed, THREE);
  const meshObj = hydrated.scene.getObjectByName('Batch_default_mat0_0') as THREE.Mesh;
  const hUv1 = meshObj.geometry.getAttribute('uv1') as THREE.BufferAttribute;
  assert(hUv1 && hUv1.count === 3, 'pooled TEXCOORD_1 hydrated');
  assert(Math.abs(hUv1.getX(1) - 0.7) < 1e-5 && Math.abs(hUv1.getY(2) - 0.7) < 1e-5);
  assert.equal(hydrated.applyLightMapMood('dusk'), true);
  assert.equal(hydrated.applyLightMapMood(null), true);
  hydrated.dispose();
  console.log('   [PASS] Pooled external GLB MOZ_lightmap + lightMapMoods + TEXCOORD_1 hydration');

  // 2. `resolveAssetsInGlb` remaps MOZ_lightmap (with intensity) + lightMapMoods by texBase > 0!
  const assetNoExtDecl = structuredClone(extGltf);
  assetNoExtDecl.extensionsUsed = ['KHR_texture_transform']; // omit MOZ_lightmap intentionally
  const assetGlb = packGLBDataToArrayBuffer({gltf: assetNoExtDecl, bin: bin.buffer});
  const baseGltf = {
    asset: {version: '2.0'},
    buffers: [{byteLength: bin.byteLength}],
    bufferViews: [
      {buffer: 0, byteOffset: offsets[0], byteLength: RGB8_PNG_1X1.byteLength},
      {buffer: 0, byteOffset: offsets[1], byteLength: RGB8_PNG_1X1.byteLength},
    ],
    images: [
      {bufferView: 0, mimeType: 'image/png', name: 'base0'},
      {bufferView: 1, mimeType: 'image/png', name: 'base1'},
    ],
    textures: [{source: 0, name: 'baseTex0'}, {source: 1, name: 'baseTex1'}],
    materials: [{name: 'Base', pbrMetallicRoughness: {baseColorTexture: {index: 0}}}],
    meshes: [],
    nodes: [{name: 'Slot', extras: {asset: {id: 'baked', fit: 'none', anchor: 'origin'}}}],
    scenes: [{nodes: [0]}],
    scene: 0,
  };
  const baseGlb = packGLBDataToArrayBuffer({gltf: baseGltf, bin: bin.buffer});
  const spliced = await resolveAssetsInGlb(baseGlb, async () => assetGlb);
  assert.equal(spliced.resolved.length, 1);
  assert.equal(spliced.diagnostics.length, 0);
  const sMat = spliced.model.gltf.materials[1];
  assert.equal(sMat.extensions.MOZ_lightmap.index, 2, 'MOZ_lightmap shifted by +2');
  assert.equal(sMat.extras.xr.lightMapMoods.dusk.index, 3, 'dusk shifted by +2');
  assert.equal(sMat.extras.xr.lightMapMoods.night.index, 4, 'night shifted by +2');
  assert(spliced.model.gltf.extensionsUsed.includes('MOZ_lightmap'), 'MOZ_lightmap propagated');

  // Out-of-range lightMapMoods index rejected!
  const badAssetGltf = structuredClone(extGltf);
  badAssetGltf.materials[0]!.extras.xr.lightMapMoods.dusk.index = 99;
  const badAssetGlb = packGLBDataToArrayBuffer({gltf: badAssetGltf, bin: bin.buffer});
  const badRes = await resolveAssetsInGlb(baseGlb, async () => badAssetGlb);
  assert.equal(badRes.resolved.length, 0);
  assert.equal(badRes.diagnostics[0]?.code, 'ASSET_INVALID_GLB');

  // P1-5 & P2: hasOwn prototype guard + null MOZ_lightmap ignored + EXT_lightmap shifted & propagated.
  const extLmGltf = structuredClone(extGltf) as any;
  extLmGltf.extensionsUsed = [];
  extLmGltf.materials[0].extensions = {MOZ_lightmap: null, EXT_lightmap: {index: 1, intensity: 0.9}};
  delete extLmGltf.materials[0].extras;
  const protoKey = 'lightMapMoods';
  Object.defineProperty(Object.prototype, protoKey, {
    value: {evil: {index: 999}},
    configurable: true,
    writable: true,
  });
  let extLmSpliced;
  try {
    extLmSpliced = await resolveAssetsInGlb(
      baseGlb,
      async () => packGLBDataToArrayBuffer({gltf: extLmGltf, bin: bin.buffer}),
    );
  } finally {
    delete (Object.prototype as any)[protoKey];
  }
  assert.equal(extLmSpliced.resolved.length, 1, 'inherited lightMapMoods must not fail validation');
  assert.equal(extLmSpliced.model.gltf.materials[1].extensions.EXT_lightmap.index, 3);
  assert(extLmSpliced.model.gltf.extensionsUsed.includes('EXT_lightmap'));
  assert(!extLmSpliced.model.gltf.extensionsUsed.includes('MOZ_lightmap'), 'null MOZ_lightmap not propagated');
  console.log('   [PASS] resolveAssetsInGlb MOZ_lightmap + lightMapMoods remap, hasOwn & validation');

  // 3. `glbToUSDZ` preserves primvars:st1, LightmapTexture, lightMapMoods & bakes KHR_texture_transform!
  const usdz = glbToUSDZ(glbBuf);
  const usda = extractUsdaFromUsdz(new Uint8Array(usdz));
  assert(usda.includes('primvars:st1'), 'USDZ emits primvars:st1');
  assert(usda.includes('def Shader "LightmapTexture"'), 'USDZ emits LightmapTexture');
  assert(usda.includes('string lightMapMoods = "'), 'USDZ emits lightMapMoods');
  const st1Start = usda.indexOf('primvars:st1 = [');
  const st1End = usda.indexOf(']', st1Start);
  const st1 = usda.slice(st1Start, st1End);
  // uv1=(0.7, 0.2) -> u=0.4, v=0.2 -> USD flipped v=0.8; uv1=(0.1, 0.7) -> u=0.1, v=0.45 -> v=0.55.
  assert(st1.includes('(0.4, 0.8)'), `expected transformed+V-flipped (0.4, 0.8) in primvars:st1, got ${st1}`);
  assert(st1.includes('(0.1, 0.55)'), `expected transformed+V-flipped (0.1, 0.55) in primvars:st1, got ${st1}`);
  assert(!st1.includes('(0.7, '), `unexpected untransformed u=0.7 in primvars:st1: ${st1}`);

  // P1-4: MOZ_lightmap targeting texCoord: 0 applies KHR_texture_transform to primvars:st (not st1).
  const tc0Gltf = structuredClone(extGltf) as any;
  tc0Gltf.materials[0].extensions.MOZ_lightmap.texCoord = 0;
  tc0Gltf.materials[0].extensions.MOZ_lightmap.extensions.KHR_texture_transform = {
    offset: [0.2, 0.1],
    scale: [0.5, 0.5],
  };
  const usdaTc0 = extractUsdaFromUsdz(
    new Uint8Array(glbToUSDZ(packGLBDataToArrayBuffer({gltf: tc0Gltf, bin: bin.buffer}))),
  );
  const st0S = usdaTc0.indexOf('primvars:st = [');
  const st0 = usdaTc0.slice(st0S, usdaTc0.indexOf(']', st0S));
  const st1S0 = usdaTc0.indexOf('primvars:st1 = [');
  const st1Unchanged = usdaTc0.slice(st1S0, usdaTc0.indexOf(']', st1S0));
  // uv0=(1, 0) -> u=0.7, v=0.1 -> USD flipped v=0.9; uv1=(0.7, 0.2) -> untouched (0.7, 0.8).
  assert(st0.includes('(0.7, 0.9)'), `expected texCoord:0 transform in primvars:st, got ${st0}`);
  assert(st1Unchanged.includes('(0.7, 0.8)'), `expected primvars:st1 untouched when lmTc=0, got ${st1Unchanged}`);
  console.log('   [PASS] glbToUSDZ bakes MOZ_lightmap KHR_texture_transform per texCoord (st & st1)');

  // 4. `three-author.ts` ENABLE_SERVER_EXTRACT (`__three_live_extract_scene_raw__`) raw_uvs1 remap
  //    on seam-split `uvSpace: 'world-metric'` welded cube (both single-group and multi-group!).
  const thisDir = typeof __dirname === 'string' && __dirname.length > 0
    ? __dirname
    : (typeof import.meta.url === 'string' && import.meta.url.startsWith('file:')
      ? path.dirname(fileURLToPath(import.meta.url))
      : process.cwd());
  const bundleCandidates = [
    path.resolve(thisDir, '../three-live-compiler-bundle.min.js'),
    path.resolve(thisDir, '../dist/three-live-compiler-bundle.min.js'),
    path.resolve(thisDir, '../../dist/three-live-compiler-bundle.min.js'),
    path.resolve(thisDir, '../../../dist/three-live-compiler-bundle.min.js'),
    path.resolve(process.cwd(), 'three-live/dist/three-live-compiler-bundle.min.js'),
    path.resolve(process.cwd(), 'dist/three-live-compiler-bundle.min.js'),
  ];
  const bundlePath = bundleCandidates.find((p) => fs.existsSync(p));
  assert(bundlePath, `three-live-compiler-bundle.min.js not found in: ${bundleCandidates.join(', ')}`);
  const bundleSrc = fs.readFileSync(bundlePath, 'utf8');
  const realm = vm.createContext({
    console,
    Math,
    Date,
    setTimeout,
    clearTimeout,
    TextEncoder,
    TextDecoder,
    URL,
    Uint8Array,
    Int8Array,
    Uint16Array,
    Int16Array,
    Uint32Array,
    Int32Array,
    Float32Array,
    Float64Array,
    ArrayBuffer,
    DataView,
  });
  vm.runInContext(bundleSrc, realm);
  const extracted: Array<{name: string; vc: number; pos: number[]; uv1: number[] | null}> = vm.runInContext(
    `(() => {
      globalThis.__three_live_reset_scene__();
      function makeWeldedBox() {
        const c = [[0,0,0],[1,0,0],[1,1,0],[0,1,0],[0,0,1],[1,0,1],[1,1,1],[0,1,1]];
        const p = new Float32Array(24), u0 = new Float32Array(16), u1 = new Float32Array(16);
        for (let i = 0; i < 8; i++) {
          const [x,y,z] = c[i];
          p[i*3]=x; p[i*3+1]=y; p[i*3+2]=z;
          u0[i*2]=x; u0[i*2+1]=y;
          u1[i*2]=(x+2*y)*0.25+0.1; u1[i*2+1]=(z+2*x)*0.25+0.15;
        }
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(p, 3));
        g.setAttribute('uv', new THREE.BufferAttribute(u0, 2));
        g.setAttribute('uv1', new THREE.BufferAttribute(u1, 2));
        g.setIndex([4,5,6,4,6,7, 1,0,3,1,3,2, 1,5,6,1,6,2, 0,4,7,0,7,3, 3,2,6,3,6,7, 0,1,5,0,5,4]);
        return g;
      }
      const wm = new THREE.MeshStandardMaterial({color: 0xffffff});
      wm.userData = {xr: {material: {uvSpace: 'world-metric', tileSizeMeters: 0.5}}};
      const pl = new THREE.MeshStandardMaterial({color: 0x888888});
      const s = new THREE.Mesh(makeWeldedBox(), wm); s.name = 'Single'; scene.add(s);
      const mg = makeWeldedBox(); mg.clearGroups(); mg.addGroup(0, 24, 0); mg.addGroup(24, 12, 1);
      const m = new THREE.Mesh(mg, [wm, pl]); m.name = 'Multi'; m.position.x = 3; scene.add(m);
      const trunc = makeWeldedBox();
      trunc.setAttribute('uv1', new THREE.BufferAttribute(new Float32Array(4), 2)); // truncated < 8*2
      const t = new THREE.Mesh(trunc, wm); t.name = 'TruncUv1'; t.position.x = 6; scene.add(t);
      const raw = globalThis.__three_live_extract_scene_raw__();
      return raw.meshes.map(rm => ({
        name: rm.name,
        vc: rm.vertex_count,
        pos: Array.from(rm.raw_positions),
        uv1: rm.raw_uvs1 ? Array.from(rm.raw_uvs1) : null,
      }));
    })()`,
    realm,
  );
  assert.equal(extracted.length, 3);
  for (const m of extracted.slice(0, 2)) {
    assert(m.vc > 8, `${m.name}: expected seam split > 8 verts, got ${m.vc}`);
    assert(m.uv1 && m.uv1.length === m.vc * 2, `${m.name}: raw_uvs1 length must match vertex_count * 2`);
    for (let i = 0; i < m.vc; i++) {
      const x = m.pos[i * 3]!;
      const y = m.pos[i * 3 + 1]!;
      const z = m.pos[i * 3 + 2]!;
      assert(Math.abs(m.uv1[i * 2]! - ((x + 2 * y) * 0.25 + 0.1)) < 1e-5, `${m.name} u1[${i}]`);
      assert(Math.abs(m.uv1[i * 2 + 1]! - ((z + 2 * x) * 0.25 + 0.15)) < 1e-5, `${m.name} v1[${i}]`);
    }
  }
  assert.equal(extracted[2]!.uv1, null, 'truncated raw_uvs1 cleared to null after seam split');
  console.log('   [PASS] __three_live_extract_scene_raw__ remaps raw_uvs1 on single & multi-group seam splits');
  console.log('ALL f1_glb_passthrough_test CHECKS PASSED');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
