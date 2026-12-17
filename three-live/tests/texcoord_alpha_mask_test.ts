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
 * @fileoverview Parity tests for:
 *  1. `texture.channel` -> glTF `texCoord` across ALL material texture slots
 *     (including `emissiveMap.channel = 1`), `TEXCOORD_1`/`TEXCOORD_2` mesh export,
 *     USDZ `PrimvarReader1` (`st1`) wiring + per-channel `KHR_texture_transform`,
 *     and `hydrateGLBDataToThree` `texture.channel` hydration.
 *  2. `material.alphaTest` -> glTF `alphaMode: 'MASK'` + `alphaCutoff`,
 *     USDZ `inputs:opacityThreshold` + `DiffuseTexture.outputs:a` wiring,
 *     and `hydrateGLBDataToThree` `material.alphaTest` hydration.
 */

import * as THREE from 'three';
import {packGLBDataToArrayBuffer, parseGLB} from '../src/glb-utils';
import {threeAuthorPlugin} from '../src/three-author';
import {glbToUSDZ, sceneToCanvas3D, sceneToGLB} from '../src/three-convert';
import {hydrateGLBDataToThree} from '../src/three-hydrate';

declare const process: {exitCode?: number};

let passed = 0;
let failed = 0;

function assert(cond: unknown, msg: string): void {
  if (cond) {
    passed++;
    console.log(`  PASS: ${msg}`);
  } else {
    failed++;
    console.error(`  FAIL: ${msg}`);
  }
}

function makeDataTex(rgba: number[], w = 2, h = 1): THREE.DataTexture {
  const tex = new THREE.DataTexture(new Uint8Array(rgba), w, h, THREE.RGBAFormat);
  tex.needsUpdate = true;
  return tex;
}

function extractUsdaFromUsdz(usdz: Uint8Array): string {
  const dv = new DataView(usdz.buffer, usdz.byteOffset, usdz.byteLength);
  let off = 0;
  const dec = new TextDecoder();
  while (off + 30 <= usdz.byteLength && dv.getUint32(off, true) === 0x04034b50) {
    const compLen = dv.getUint32(off + 18, true);
    const nameLen = dv.getUint16(off + 26, true);
    const extraLen = dv.getUint16(off + 28, true);
    const name = dec.decode(usdz.subarray(off + 30, off + 30 + nameLen));
    const dataStart = off + 30 + nameLen + extraLen;
    if (name.endsWith('.usda')) {
      return dec.decode(usdz.subarray(dataStart, dataStart + compLen));
    }
    off = dataStart + compLen;
  }
  return '';
}

function extractMaterialBlock(usda: string, matName: string): string {
  const marker = `def Material "${matName}"`;
  const start = usda.indexOf(marker);
  if (start < 0) return '';
  const nextMat = usda.indexOf('\ndef Material "', start + marker.length);
  const endScope = usda.indexOf('\ndef Scope "Meshes"', start + marker.length);
  const candidates = [nextMat, endScope].filter((i) => i > start);
  const end = candidates.length > 0 ? Math.min(...candidates) : usda.length;
  return usda.slice(start, end);
}

function makeQuadWithUv1(): THREE.BufferGeometry {
  const g = new THREE.PlaneGeometry(2, 2);
  const uv0 = g.attributes.uv as THREE.BufferAttribute;
  const uv1Data = new Float32Array(uv0.count * 2);
  for (let i = 0; i < uv0.count; i++) {
    uv1Data[i * 2] = uv0.getX(i) * 0.5 + 0.5;
    uv1Data[i * 2 + 1] = uv0.getY(i);
  }
  g.setAttribute('uv1', new THREE.BufferAttribute(uv1Data, 2));
  return g;
}

console.log('=== Testing texture.channel -> texCoord & material.alphaTest -> MASK ===');

// ---------------------------------------------------------------------------
// 1. texture.channel -> glTF texCoord across all texture slots + UV1/UV2 export
// ---------------------------------------------------------------------------
{
  const scene = new THREE.Scene();
  const geo = makeQuadWithUv1();
  // Also attach uv2 so we verify TEXCOORD_2 exports when uv1 + uv2 are both present.
  geo.setAttribute(
    'uv2',
    new THREE.BufferAttribute(new Float32Array((geo.attributes.uv.count) * 2), 2),
  );

  const mapTex = makeDataTex([255, 255, 255, 255, 200, 200, 200, 255]);
  mapTex.channel = 0;

  const emTex = makeDataTex([0, 0, 0, 255, 0, 255, 0, 255]);
  emTex.channel = 1;
  emTex.repeat.set(2, 3);

  const normTex = makeDataTex([128, 128, 255, 255, 128, 128, 255, 255]);
  normTex.channel = 1;

  const roughTex = makeDataTex([0, 128, 0, 255, 0, 200, 0, 255]);
  roughTex.channel = 1;

  const aoTex = makeDataTex([255, 255, 255, 255, 128, 128, 128, 255]);
  aoTex.channel = 1;

  const mat = new THREE.MeshStandardMaterial({
    name: 'MultiUvMat',
    map: mapTex,
    emissive: new THREE.Color(0xffffff),
    emissiveMap: emTex,
    normalMap: normTex,
    roughnessMap: roughTex,
    aoMap: aoTex,
  });
  scene.add(new THREE.Mesh(geo, mat));

  // Second mesh: ONLY emissiveMap on channel 1 (no aoMap, no lightMap) to verify
  // TEXCOORD_1 is exported unconditionally when uv1 exists on the geometry.
  const emOnlyGeo = makeQuadWithUv1();
  const emOnlyTex = makeDataTex([0, 0, 0, 255, 255, 128, 0, 255]);
  emOnlyTex.channel = 1;
  const emOnlyMat = new THREE.MeshStandardMaterial({
    name: 'EmOnlyUv1Mat',
    emissive: new THREE.Color(0xffffff),
    emissiveMap: emOnlyTex,
  });
  scene.add(new THREE.Mesh(emOnlyGeo, emOnlyMat));

  // Third mesh: baseColor map on channel 1 + lightMap with uv1 preserved.
  const mapUv1Geo = makeQuadWithUv1();
  const mapUv1Tex = makeDataTex([255, 0, 0, 255, 0, 0, 255, 255]);
  mapUv1Tex.channel = 1;
  const lmTex = makeDataTex([200, 200, 200, 255, 100, 100, 100, 255]);
  const mapUv1Mat = new THREE.MeshStandardMaterial({
    name: 'MapUv1AndLmMat',
    map: mapUv1Tex,
    lightMap: lmTex,
  });
  scene.add(new THREE.Mesh(mapUv1Geo, mapUv1Mat));

  // Fourth mesh: lightMap without uv1 -> auto-falls back to texCoord 0.
  const lmNoUv1Geo = new THREE.PlaneGeometry(1, 1);
  const lmNoUv1Mat = new THREE.MeshStandardMaterial({
    name: 'LmNoUv1Mat',
    lightMap: lmTex,
  });
  scene.add(new THREE.Mesh(lmNoUv1Geo, lmNoUv1Mat));

  const {gltf} = sceneToCanvas3D(scene);
  const m0 = gltf.materials[0];
  const m1 = gltf.materials[1];
  const m2 = gltf.materials[2];
  const m3 = gltf.materials[3];

  assert(
    m0.pbrMetallicRoughness.baseColorTexture.texCoord === undefined,
    'channel 0 omits texCoord on baseColorTexture',
  );
  assert(m0.emissiveTexture.texCoord === 1, 'emissiveMap.channel = 1 -> emissiveTexture.texCoord === 1');
  assert(
    Array.isArray(m0.emissiveTexture.extensions?.KHR_texture_transform?.scale) &&
      m0.emissiveTexture.extensions.KHR_texture_transform.scale[0] === 2 &&
      m0.emissiveTexture.extensions.KHR_texture_transform.scale[1] === 3,
    'emissiveMap.channel = 1 preserves KHR_texture_transform',
  );
  assert(m0.normalTexture.texCoord === 1, 'normalMap.channel = 1 -> normalTexture.texCoord === 1');
  assert(
    m0.pbrMetallicRoughness.metallicRoughnessTexture.texCoord === 1,
    'roughnessMap.channel = 1 -> metallicRoughnessTexture.texCoord === 1',
  );
  assert(m0.occlusionTexture.texCoord === 1, 'aoMap.channel = 1 -> occlusionTexture.texCoord === 1');

  const attrs0 = gltf.meshes[0].primitives[0].attributes;
  assert(typeof attrs0.TEXCOORD_0 === 'number', 'mesh 0 exports TEXCOORD_0');
  assert(typeof attrs0.TEXCOORD_1 === 'number', 'mesh 0 exports TEXCOORD_1');
  assert(typeof attrs0.TEXCOORD_2 === 'number', 'mesh 0 exports TEXCOORD_2 when uv1 + uv2 exist');

  const attrs1 = gltf.meshes[1].primitives[0].attributes;
  assert(
    typeof attrs1.TEXCOORD_1 === 'number',
    'mesh with emissiveMap.channel = 1 (no aoMap/lightMap) still exports TEXCOORD_1',
  );
  assert(m1.emissiveTexture.texCoord === 1, 'emissive-only material exports emissiveTexture.texCoord === 1');

  assert(
    m2.pbrMetallicRoughness.baseColorTexture.texCoord === 1,
    'map.channel = 1 -> baseColorTexture.texCoord === 1',
  );
  assert(
    m2.extensions?.MOZ_lightmap?.texCoord === 1,
    'lightMap with uv1 preserves MOZ_lightmap.texCoord === 1',
  );
  assert(
    m3.extensions?.MOZ_lightmap?.texCoord === 0,
    'lightMap without uv1 preserves auto fallback MOZ_lightmap.texCoord === 0',
  );

  // USDZ check: PrimvarReader1 (st1) emitted for emissiveTexture on channel 1.
  const glb = sceneToGLB(scene);
  const usdz = glbToUSDZ(glb);
  const usda = extractUsdaFromUsdz(usdz);
  assert(usda.includes('texCoord2f[] primvars:st1 ='), 'USDZ emits primvars:st1 for uv1 meshes');
  assert(
    usda.includes('def Shader "PrimvarReader1"') && usda.includes('string inputs:varname = "st1"'),
    'USDZ emits PrimvarReader1 reading st1',
  );
  assert(
    usda.includes(
      'float2 inputs:st.connect = </Root/Materials/MultiUvMat/PrimvarReader1.outputs:result>',
    ),
    'MultiUvMat wires channel-1 textures to PrimvarReader1',
  );
  assert(
    usda.includes(
      'float2 inputs:st.connect = </Root/Materials/MultiUvMat/PrimvarReader.outputs:result>',
    ),
    'MultiUvMat keeps channel-0 DiffuseTexture wired to PrimvarReader',
  );
  // EmOnlyUv1Mat only uses channel 1 -> must emit PrimvarReader1 and NOT unused PrimvarReader!
  const emOnlyBlock = extractMaterialBlock(usda, 'EmOnlyUv1Mat');
  assert(
    emOnlyBlock.includes('def Shader "PrimvarReader1"') &&
      !emOnlyBlock.includes('def Shader "PrimvarReader"\n'),
    'EmOnlyUv1Mat emits only PrimvarReader1 when all bound textures use st1',
  );

  // Hydrate GLB back into Three.js and verify channel + transform + uv1 round-trip.
  const hydrated = hydrateGLBDataToThree(parseGLB(glb), THREE);
  const hMat0 = hydrated.materials[0] as THREE.MeshStandardMaterial;
  const hMat1 = hydrated.materials[1] as THREE.MeshStandardMaterial;
  const hMat2 = hydrated.materials[2] as THREE.MeshStandardMaterial;
  assert(hMat0.map?.channel === 0, 'hydrateGLBDataToThree preserves baseColor channel 0');
  assert(
    hMat0.emissiveMap?.channel === 1,
    'hydrateGLBDataToThree hydrates emissiveTexture.texCoord = 1 -> emissiveMap.channel === 1',
  );
  assert(
    hMat0.emissiveMap?.repeat.x === 2 && hMat0.emissiveMap?.repeat.y === 3,
    'hydrateGLBDataToThree hydrates KHR_texture_transform scale onto emissiveMap',
  );
  assert(hMat0.normalMap?.channel === 1, 'hydrateGLBDataToThree hydrates normalMap.channel === 1');
  assert(hMat0.roughnessMap?.channel === 1, 'hydrateGLBDataToThree hydrates roughnessMap.channel === 1');
  assert(hMat0.aoMap?.channel === 1, 'hydrateGLBDataToThree hydrates aoMap.channel === 1');
  assert(hMat1.emissiveMap?.channel === 1, 'hydrateGLBDataToThree hydrates emissive-only channel 1');
  assert(hMat2.map?.channel === 1, 'hydrateGLBDataToThree hydrates baseColor map.channel === 1');
  const hMesh0 = hydrated.nodes[0] as THREE.Mesh;
  assert(Boolean(hMesh0.geometry.attributes.uv1), 'hydrateGLBDataToThree hydrates TEXCOORD_1 -> uv1');
  assert(Boolean(hMesh0.geometry.attributes.uv2), 'hydrateGLBDataToThree hydrates TEXCOORD_2 -> uv2');
  hydrated.dispose();
}

// ---------------------------------------------------------------------------
// 2. Shared texture index across channel 0 (map) and channel 1 (emissiveMap)
// ---------------------------------------------------------------------------
{
  const scene = new THREE.Scene();
  const sharedA = makeDataTex([255, 255, 255, 255, 0, 255, 0, 255]);
  sharedA.channel = 0;
  const sharedB = sharedA.clone();
  sharedB.channel = 1;
  const mat = new THREE.MeshStandardMaterial({
    map: sharedA,
    emissive: new THREE.Color(0xffffff),
    emissiveMap: sharedB,
  });
  scene.add(new THREE.Mesh(makeQuadWithUv1(), mat));
  const glb = sceneToGLB(scene);
  const parsed = parseGLB(glb);
  assert(
    parsed.gltf.materials[0].pbrMetallicRoughness.baseColorTexture.index ===
      parsed.gltf.materials[0].emissiveTexture.index,
    'same image+sampler shares one glTF texture index across slots',
  );
  const hydrated = hydrateGLBDataToThree(parsed, THREE);
  const hm = hydrated.materials[0] as THREE.MeshStandardMaterial;
  assert(
    hm.map?.channel === 0 && hm.emissiveMap?.channel === 1,
    'hydrateGLBDataToThree clones shared glTF texture so channel 0 and channel 1 stay isolated',
  );
  hydrated.dispose();
}

// ---------------------------------------------------------------------------
// 3. material.alphaTest -> alphaMode: 'MASK' + alphaCutoff + USDZ + hydration
// ---------------------------------------------------------------------------
{
  const scene = new THREE.Scene();
  const leafTex = makeDataTex([255, 0, 0, 255, 255, 0, 0, 0]);

  const mMaskDefault = new THREE.MeshStandardMaterial({
    name: 'LeafMask05',
    map: leafTex,
    alphaTest: 0.5,
  });
  const mMaskCustom = new THREE.MeshStandardMaterial({
    name: 'LeafMask04',
    map: leafTex,
    alphaTest: 0.4,
  });
  const mMaskQuarter = new THREE.MeshStandardMaterial({
    name: 'LeafMask025',
    map: leafTex,
    alphaTest: 0.25,
  });
  const mBlendWins = new THREE.MeshStandardMaterial({
    name: 'BlendOverMask',
    map: leafTex,
    transparent: true,
    alphaTest: 0.5,
  });
  const mOpaque = new THREE.MeshStandardMaterial({
    name: 'OpaqueZero',
    map: leafTex,
    alphaTest: 0,
  });
  const mClamped = new THREE.MeshStandardMaterial({
    name: 'MaskClamped',
    map: leafTex,
    alphaTest: 1.5,
  });
  const mTinyMask = new THREE.MeshStandardMaterial({
    name: 'MaskTiny',
    map: leafTex,
    alphaTest: 1e-6,
  });

  const mats = [
    mMaskDefault,
    mMaskCustom,
    mMaskQuarter,
    mBlendWins,
    mOpaque,
    mClamped,
    mTinyMask,
  ];
  for (const m of mats) {
    scene.add(new THREE.Mesh(new THREE.PlaneGeometry(1, 1), m));
  }

  const {gltf} = sceneToCanvas3D(scene);
  assert(
    gltf.materials[0].alphaMode === 'MASK' && gltf.materials[0].alphaCutoff === 0.5,
    'alphaTest: 0.5 -> alphaMode: MASK, alphaCutoff: 0.5',
  );
  assert(
    gltf.materials[1].alphaMode === 'MASK' && gltf.materials[1].alphaCutoff === 0.4,
    'alphaTest: 0.4 -> alphaMode: MASK, alphaCutoff: 0.4',
  );
  assert(
    gltf.materials[2].alphaMode === 'MASK' && gltf.materials[2].alphaCutoff === 0.25,
    'alphaTest: 0.25 -> alphaMode: MASK, alphaCutoff: 0.25',
  );
  assert(
    gltf.materials[3].alphaMode === 'BLEND' && gltf.materials[3].alphaCutoff === undefined,
    'transparent: true + alphaTest: 0.5 -> alphaMode: BLEND, no alphaCutoff',
  );
  assert(
    gltf.materials[4].alphaMode === undefined && gltf.materials[4].alphaCutoff === undefined,
    'alphaTest: 0 -> opaque (alphaMode & alphaCutoff omitted)',
  );
  assert(
    gltf.materials[5].alphaMode === 'MASK' && gltf.materials[5].alphaCutoff === 1,
    'alphaTest: 1.5 -> clamped alphaCutoff: 1',
  );

  // USDZ check: inputs:opacityThreshold + DiffuseTexture.outputs:a
  const glb = sceneToGLB(scene);
  const usdz = glbToUSDZ(glb);
  const usda = extractUsdaFromUsdz(usdz);
  const mask04Block = extractMaterialBlock(usda, 'LeafMask04');
  assert(
    mask04Block.includes('float inputs:opacityThreshold = 0.4'),
    'USDZ emits float inputs:opacityThreshold = 0.4 for MASK material',
  );
  assert(
    mask04Block.includes(
      'float inputs:opacity.connect = </Root/Materials/LeafMask04/DiffuseTexture.outputs:a>',
    ),
    'USDZ connects DiffuseTexture.outputs:a to inputs:opacity for MASK material',
  );
  assert(
    mask04Block.includes('float outputs:a'),
    'USDZ declares float outputs:a on DiffuseTexture for MASK material',
  );
  const tinyBlock = extractMaterialBlock(usda, 'MaskTiny');
  assert(
    tinyBlock.includes('float inputs:opacityThreshold = 0.0001'),
    'USDZ clamps near-zero MASK alphaCutoff to 0.0001 so opacityThreshold remains active',
  );
  const opaqueBlock = extractMaterialBlock(usda, 'OpaqueZero');
  assert(
    !opaqueBlock.includes('opacityThreshold') && !opaqueBlock.includes('float outputs:a'),
    'USDZ does not emit opacityThreshold or outputs:a on opaque material',
  );

  // Hydrate GLB back into Three.js and check alphaTest / transparent
  const hydrated = hydrateGLBDataToThree(parseGLB(glb), THREE);
  const hMask04 = hydrated.materials[1] as THREE.MeshStandardMaterial;
  const hBlend = hydrated.materials[3] as THREE.MeshStandardMaterial;
  const hOpaque = hydrated.materials[4] as THREE.MeshStandardMaterial;
  assert(
    hMask04.alphaTest === 0.4 && hMask04.transparent === false,
    'hydrateGLBDataToThree hydrates MASK -> alphaTest: 0.4, transparent: false',
  );
  assert(
    hBlend.transparent === true && hBlend.alphaTest === 0,
    'hydrateGLBDataToThree hydrates BLEND -> transparent: true, alphaTest: 0',
  );
  assert(
    hOpaque.transparent === false && hOpaque.alphaTest === 0,
    'hydrateGLBDataToThree hydrates OPAQUE -> transparent: false, alphaTest: 0',
  );
  hydrated.dispose();
}

// ---------------------------------------------------------------------------
// 4. Headless sandboxed THREE (`three-author.ts`) parity round-trip
// ---------------------------------------------------------------------------
{
  const authorThree = threeAuthorPlugin.THREE;
  const rawScene = new authorThree.Scene();
  const g = new authorThree.PlaneGeometry(2, 2);
  const uv0 = g.attributes.uv;
  const uv1 = new Float32Array(uv0.count * 2);
  for (let i = 0; i < uv0.count; i++) {
    uv1[i * 2] = 0.75;
    uv1[i * 2 + 1] = 0.5;
  }
  g.setAttribute('uv1', new authorThree.BufferAttribute(uv1, 2));
  const emTex = new authorThree.DataTexture(
    new Uint8Array([0, 0, 0, 255, 0, 255, 0, 255]),
    2,
    1,
  );
  emTex.channel = 1;
  const mapTex = new authorThree.DataTexture(
    new Uint8Array([255, 0, 0, 255, 255, 0, 0, 0]),
    2,
    1,
  );
  const mat = new authorThree.MeshStandardMaterial({
    name: 'HeadlessCutoutUv1',
    map: mapTex,
    emissive: 0xffffff,
    emissiveMap: emTex,
    alphaTest: 0.35,
  });
  rawScene.add(new authorThree.Mesh(g, mat));
  const {gltf} = sceneToCanvas3D(rawScene);
  assert(
    gltf.materials[0].emissiveTexture?.texCoord === 1,
    'headless three-author DataTexture.channel = 1 -> emissiveTexture.texCoord === 1',
  );
  assert(
    gltf.materials[0].pbrMetallicRoughness?.baseColorTexture?.texCoord === undefined,
    'headless three-author default map.channel = 0 omits texCoord',
  );
  assert(
    gltf.materials[0].alphaMode === 'MASK' &&
      Math.abs(gltf.materials[0].alphaCutoff - 0.35) < 1e-6,
    'headless three-author alphaTest: 0.35 -> alphaMode: MASK, alphaCutoff: 0.35',
  );
}

// ---------------------------------------------------------------------------
// 5. Audit regression tests: uv2-only + channel=2 vs legacy uv2-only + aoMap
// ---------------------------------------------------------------------------
{
  const scene = new THREE.Scene();

  // Mesh A: uv2-only geometry + map.channel = 2 -> must emit TEXCOORD_2 (not TEXCOORD_1).
  const gCh2 = new THREE.PlaneGeometry(1, 1);
  const uv0A = gCh2.attributes.uv as THREE.BufferAttribute;
  gCh2.setAttribute(
    'uv2',
    new THREE.BufferAttribute(new Float32Array(uv0A.count * 2).fill(0.5), 2),
  );
  const ch2Map = makeDataTex([255, 200, 100, 255, 100, 200, 255, 255]);
  ch2Map.channel = 2;
  scene.add(
    new THREE.Mesh(
      gCh2,
      new THREE.MeshStandardMaterial({name: 'Uv2OnlyCh2', map: ch2Map}),
    ),
  );

  // Mesh B: legacy Three.js uv2-only geometry + aoMap (default channel) -> keeps TEXCOORD_1.
  const gLegacy = new THREE.PlaneGeometry(1, 1);
  const uv0B = gLegacy.attributes.uv as THREE.BufferAttribute;
  gLegacy.setAttribute(
    'uv2',
    new THREE.BufferAttribute(new Float32Array(uv0B.count * 2).fill(0.25), 2),
  );
  const aoLegacy = makeDataTex([255, 255, 255, 255, 180, 180, 180, 255]);
  scene.add(
    new THREE.Mesh(
      gLegacy,
      new THREE.MeshStandardMaterial({name: 'Uv2LegacyAo', aoMap: aoLegacy}),
    ),
  );

  const {gltf} = sceneToCanvas3D(scene);
  const attrsCh2 = gltf.meshes[0].primitives[0].attributes;
  assert(
    typeof attrsCh2.TEXCOORD_2 === 'number' && attrsCh2.TEXCOORD_1 === undefined,
    'uv2-only + map.channel = 2 emits TEXCOORD_2 and omits TEXCOORD_1',
  );
  assert(
    gltf.materials[0].pbrMetallicRoughness?.baseColorTexture?.texCoord === 2,
    'uv2-only + map.channel = 2 sets baseColorTexture.texCoord === 2',
  );
  const attrsLegacy = gltf.meshes[1].primitives[0].attributes;
  assert(
    typeof attrsLegacy.TEXCOORD_1 === 'number' && attrsLegacy.TEXCOORD_2 === undefined,
    'legacy uv2-only + aoMap (default channel) still emits TEXCOORD_1',
  );
}

// ---------------------------------------------------------------------------
// 6. Audit regression tests: USDZ MASK alphaCutoff: 0.0 & typeComps prototype guard
// ---------------------------------------------------------------------------
{
  const scene = new THREE.Scene();
  const tex = makeDataTex([255, 0, 0, 255, 255, 0, 0, 0]);
  scene.add(
    new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshStandardMaterial({name: 'MaskZeroCutoff', map: tex, alphaTest: 0.5}),
    ),
  );
  const parsed = parseGLB(sceneToGLB(scene));
  parsed.gltf.materials[0].alphaMode = 'MASK';
  parsed.gltf.materials[0].alphaCutoff = 0.0;
  const zeroCutoffGlb = new Uint8Array(packGLBDataToArrayBuffer(parsed));
  const usda = extractUsdaFromUsdz(glbToUSDZ(zeroCutoffGlb));
  const block = extractMaterialBlock(usda, 'MaskZeroCutoff');
  assert(
    !block.includes('inputs:opacityThreshold') && !block.includes('float outputs:a'),
    'USDZ does not emit inputs:opacityThreshold = 0.0001 when glTF alphaMode=MASK has alphaCutoff=0.0',
  );

  // Untrusted GLB with accessor.type = 'toString' must not hit Object.prototype.toString.
  const protoParsed = parseGLB(sceneToGLB(scene));
  const idxAccIdx = protoParsed.gltf.meshes[0].primitives[0].indices as number;
  protoParsed.gltf.accessors[idxAccIdx].type = 'toString';
  const protoGlb = new Uint8Array(packGLBDataToArrayBuffer(protoParsed));
  let protoOk = false;
  try {
    const out = glbToUSDZ(protoGlb);
    protoOk = out.byteLength > 0;
  } catch {
    protoOk = false;
  }
  assert(
    protoOk,
    'typeComps guards Object.prototype ("toString" resolves to 1 component instead of Function/NaN)',
  );
}

// ---------------------------------------------------------------------------
// 7. Audit regression test: hydrateGLBDataToThree clone avoids Frame-1 needsUpdate
//    when async Image has not loaded (source.data == null)
// ---------------------------------------------------------------------------
{
  const scene = new THREE.Scene();
  const emTex = makeDataTex([0, 0, 0, 255, 0, 255, 0, 255]);
  emTex.channel = 1;
  scene.add(
    new THREE.Mesh(
      makeQuadWithUv1(),
      new THREE.MeshStandardMaterial({
        name: 'AsyncCloneCheck',
        emissive: new THREE.Color(0xffffff),
        emissiveMap: emTex,
      }),
    ),
  );
  const glb = sceneToGLB(scene);
  // Parsed from binary GLB (no rawImages, headless Node has no Image): source.data is null.
  const hydratedAsync = hydrateGLBDataToThree(parseGLB(glb), THREE);
  const asyncMat = hydratedAsync.materials[0] as THREE.MeshStandardMaterial;
  assert(
    asyncMat.emissiveMap?.channel === 1 && asyncMat.emissiveMap?.version === 0,
    'hydrateGLBDataToThree cloned async texture with null source.data keeps version === 0 (no Frame-1 warning)',
  );
  hydratedAsync.dispose();

  // Structured payload with rawImages (sync DataTexture): source.data is present -> version >= 1.
  const {gltf, bin, rawImages} = sceneToCanvas3D(scene, {rawImages: true});
  const hydratedSync = hydrateGLBDataToThree({gltf, bin, rawImages}, THREE);
  const syncMat = hydratedSync.materials[0] as THREE.MeshStandardMaterial;
  assert(
    syncMat.emissiveMap?.channel === 1 && (syncMat.emissiveMap?.version ?? 0) >= 1,
    'hydrateGLBDataToThree cloned DataTexture with loaded source.data keeps version >= 1',
  );
  hydratedSync.dispose();
}

console.log(`\nSummary: ${passed} passed, ${failed} failed`);
if (failed > 0) {
  process.exitCode = 1;
}
