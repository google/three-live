/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Dual additive lightmap (`extras.xr.lightMapElectric`) tests:
 *  1. `createMozLightmapGltfPlugin` parses `extras.xr.lightMapElectric` alongside `MOZ_lightmap`
 *     and as electric-only, visits it in `eachLightMapTexture`, and keeps `material.clone()` safe.
 *  2. `setElectricLightMapIntensity` binds electric-only directly to `mat.lightMap` and attaches
 *     a zero-recompile WebGL2 `onBeforeCompile` hook for dual PBR + `MeshBasicMaterial` (shared
 *     UV, separate UV channel, `KHR_texture_transform` matrix, `customProgramCacheKey` chaining,
 *     and `isNodeMaterial` `userData` lookup).
 *  3. `applyLightMapMoodToMaterial` transitions cleanly between mood-backed dual lightmaps and
 *     direct electric-only fallback.
 *  4. `hydrateGLBDataToThree`, `validateXRTraits`, and `AssetResolver` handle `lightMapElectric`.
 *  5. Regression coverage for unsynced matrices, UV-mode transitions, clear, `texCoord` clamping,
 *     clone re-binding, `sceneToGLB` export/stripping, and prototype-chain isolation.
 */

import * as fs from 'fs';
import * as path from 'path';
import * as THREE from 'three';
import {packGLBDataToArrayBuffer, parseGLB} from '../src/glb-utils';
import {resolveAssetsInGlb} from '../src/asset-resolver';
import {
  applyLightMapMoodToMaterial,
  createMozLightmapGltfPlugin,
  eachLightMapTexture,
  getElectricLightMapState,
  getLightMapMoodRecord,
  installLightmapShadows,
  resolveLightmapTexCoord,
  setElectricLightMapIntensity,
  setLightMapMoodRecord,
} from '../src/lightmap-shadows';
import {installLightingRuntime} from '../src/lighting-runtime';
import {getSharedRegistry} from '../src/plugin';
import {sceneToGLB} from '../src/three-convert';
import {hydrateGLBDataToThree} from '../src/three-hydrate';
import {validateXRTraits} from '../src/xr-trait-schema';

installLightmapShadows();
installLightingRuntime();

function assert(cond: unknown, msg: string): void {
  if (!cond) throw new Error(`Assertion failed: ${msg}`);
}

function assertClose(a: number, b: number, eps: number, msg: string): void {
  if (Math.abs(a - b) > eps) throw new Error(`${msg}: expected ${b} ± ${eps}, got ${a}`);
}

function makeTex(name: string, channel = 1): THREE.DataTexture {
  const t = new THREE.DataTexture(new Uint8Array([200, 180, 160, 255]), 1, 1, THREE.RGBAFormat);
  t.name = name;
  t.channel = channel;
  t.colorSpace = THREE.SRGBColorSpace;
  t.needsUpdate = true;
  return t;
}

const TINY_PNG = new Uint8Array([
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82,
  0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0, 144, 119, 83, 222,
  0, 0, 0, 12, 73, 68, 65, 84, 8, 215, 99, 96, 248, 207, 0, 0,
  2, 3, 1, 1, 202, 166, 245, 79, 0, 0, 0, 0, 73, 69, 78, 68,
  174, 66, 96, 130,
]);

async function run(): Promise<void> {
  // 1. GLTFLoader plugin parsing (dual + electric-only + invalid index) & disposal
  {
    const tex0 = makeTex('sky', 1);
    const tex1 = makeTex('elec', 1);
    const assoc = new Map<unknown, {materials: number}>();
    const dualMat = new THREE.MeshStandardMaterial({name: 'DualWall'});
    const elecOnlyMat = new THREE.MeshStandardMaterial({name: 'ElecOnly'});
    const badMat = new THREE.MeshStandardMaterial({name: 'BadElec'});
    assoc.set(dualMat, {materials: 0});
    assoc.set(elecOnlyMat, {materials: 1});
    assoc.set(badMat, {materials: 2});

    const parser = {
      json: {
        textures: [{source: 0}, {source: 1}],
        materials: [
          {
            extensions: {MOZ_lightmap: {index: 0, texCoord: 1, intensity: 1.3}},
            extras: {xr: {lightMapRole: 'sky-ambient', lightMapElectric: {index: 1, intensity: 0.85}}},
          },
          {
            extras: {xr: {lightMapElectric: {index: 1}}},
          },
          {
            extras: {xr: {lightMapElectric: {index: 99}}},
          },
        ],
        meshes: [
          {primitives: [{attributes: {POSITION: 0, TEXCOORD_1: 1}, material: 0}]},
          {primitives: [{attributes: {POSITION: 0}, material: 1}]},
          {primitives: [{attributes: {POSITION: 0}, material: 2}]},
        ],
      },
      associations: assoc,
      getDependency: (_kind: string, idx: number) => Promise.resolve(idx === 0 ? tex0 : tex1),
    };
    const plugin = createMozLightmapGltfPlugin(THREE)(parser);
    const mp0: Record<string, unknown> = {};
    await plugin.extendMaterialParams(0, mp0);
    assert(mp0.lightMap === tex0, 'dual primary lightMap assigned');
    assertClose(mp0.lightMapIntensity as number, 1.3, 1e-6, 'dual primary intensity');
    await plugin.extendMaterialParams(1, {});
    await plugin.extendMaterialParams(2, {});

    dualMat.lightMap = mp0.lightMap as THREE.Texture;
    dualMat.lightMapIntensity = mp0.lightMapIntensity as number;
    const root = {
      traverse: (fn: (o: {material: THREE.Material}) => void) => {
        fn({material: dualMat});
        fn({material: elecOnlyMat});
        fn({material: badMat});
      },
    };
    await plugin.afterRoot({scene: root});

    const rec0 = getLightMapMoodRecord(dualMat)!;
    assert(rec0 && rec0.role === 'sky-ambient', 'dual role parsed');
    assert(rec0.electric?.map?.isTexture, 'dual electric texture parsed');
    assert(rec0.electric?.texCoord === 1, 'dual electric inherits texCoord 1 when TEXCOORD_1 present');
    assertClose(rec0.electric!.intensity, 0.85, 1e-6, 'dual electric intensity');

    const visited: unknown[] = [];
    eachLightMapTexture(dualMat, (t) => visited.push(t));
    assert(visited.length === 2, `eachLightMapTexture visits base + electric (got ${visited.length})`);

    // material.clone() must not throw (no textures in userData).
    const cloned = dualMat.clone();
    assert(cloned instanceof THREE.MeshStandardMaterial, 'dual material.clone() succeeds');
    assert(getElectricLightMapState(cloned) === undefined, 'cloned material does not share electric state');

    // Converted NodeMaterial sharing userData finds the same live state.
    const fakeNodeMat = {isNodeMaterial: true, userData: dualMat.userData};
    assert(getElectricLightMapState(fakeNodeMat) === getElectricLightMapState(dualMat), 'NodeMaterial lookup via userData');
    // Unrelated plain MeshStandardMaterial sharing userData does not inherit state.
    const plainOther = {isNodeMaterial: false, userData: dualMat.userData};
    assert(getElectricLightMapState(plainOther) === undefined, 'plain material does not inherit via userData');

    // Electric-only binds directly to mat.lightMap without shader patch.
    const st1 = getElectricLightMapState(elecOnlyMat)!;
    assert(st1.direct === true, 'electric-only uses direct mat.lightMap');
    assert(elecOnlyMat.lightMap?.isTexture, 'electric-only sets mat.lightMap');
    assert(elecOnlyMat.lightMap?.channel === 0, 'electric-only without TEXCOORD_1 defaults to channel 0');
    assertClose(elecOnlyMat.lightMapIntensity, 1.0, 1e-6, 'electric-only default intensity is 1.0');
    assert(getLightMapMoodRecord(badMat) === undefined, 'out-of-range electric index ignored');
    // Shared normalized lightmap Texture clones across materials & mood entries
    // (prevents WebGPURenderer from allocating one GPUTexture per material clone).
    const rawShared = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, THREE.RGBAFormat);
    rawShared.channel = 0;
    rawShared.colorSpace = THREE.NoColorSpace;
    let cloneCalls = 0;
    const origClone = rawShared.clone.bind(rawShared);
    rawShared.clone = () => {
      cloneCalls++;
      return origClone();
    };
    const mA = new THREE.MeshStandardMaterial({name: 'SharedA'});
    const mB = new THREE.MeshStandardMaterial({name: 'SharedB'});
    const mCh0 = new THREE.MeshStandardMaterial({name: 'SharedCh0'});
    const sAssoc = new Map<unknown, {materials: number}>([
      [mA, {materials: 0}],
      [mB, {materials: 1}],
      [mCh0, {materials: 2}],
    ]);
    const sParser = {
      json: {
        textures: [{source: 0}],
        materials: [
          {
            extensions: {MOZ_lightmap: {index: 0, texCoord: 1}},
            extras: {xr: {lightMapMoods: {dusk: {index: 0, texCoord: 1}, night: {index: 0, texCoord: 1}}}},
          },
          {
            extensions: {MOZ_lightmap: {index: 0, texCoord: 1}},
            extras: {xr: {lightMapElectric: {index: 0, texCoord: 1}}},
          },
          {
            extensions: {MOZ_lightmap: {index: 0, texCoord: 0}},
          },
        ],
        meshes: [
          {primitives: [{attributes: {POSITION: 0, TEXCOORD_1: 1}, material: 0}]},
          {primitives: [{attributes: {POSITION: 0, TEXCOORD_1: 1}, material: 1}]},
          {primitives: [{attributes: {POSITION: 0}, material: 2}]},
        ],
      },
      associations: sAssoc,
      getDependency: () => Promise.resolve(rawShared),
    };
    const sPlugin = createMozLightmapGltfPlugin(THREE)(sParser);
    const smpA: Record<string, unknown> = {};
    const smpB: Record<string, unknown> = {};
    const smp0: Record<string, unknown> = {};
    await Promise.all([
      sPlugin.extendMaterialParams(0, smpA),
      sPlugin.extendMaterialParams(1, smpB),
      sPlugin.extendMaterialParams(2, smp0),
    ]);
    mA.lightMap = smpA.lightMap as THREE.Texture;
    mB.lightMap = smpB.lightMap as THREE.Texture;
    mCh0.lightMap = smp0.lightMap as THREE.Texture;
    await sPlugin.afterRoot({
      scene: {traverse: (fn: (o: {material: THREE.Material}) => void) => { fn({material: mA}); fn({material: mB}); fn({material: mCh0}); }},
    });
    const sRecA = getLightMapMoodRecord(mA)!;
    const sRecB = getLightMapMoodRecord(mB)!;
    const sRec0 = getLightMapMoodRecord(mCh0)!;
    assert(cloneCalls === 2, `raw lightmap cloned once per (index, texCoord), got ${cloneCalls}`);
    assert(sRecA.base.map !== rawShared && sRecA.base.map === sRecB.base.map, 'materials share normalized channel-1 clone');
    assert(sRecA.moods.dusk.map === sRecA.base.map && sRecA.moods.night.map === sRecA.base.map, 'mood entries share normalized clone');
    assert(sRecB.electric?.map === sRecA.base.map, 'electric entry shares normalized clone');
    assert(sRec0.base.map !== sRecA.base.map && sRec0.base.map?.channel === 0, 'distinct texCoord gets distinct clone');
    assert(rawShared.channel === 0 && rawShared.colorSpace === THREE.NoColorSpace, 'raw texture untouched');

    // KHR_texture_transform cache canonicalization: identity & {texCoord} coalesce, null/NaN skip cache, rejected promise evicted.
    let xtCalls = 0;
    let failFirst = true;
    const rawXt = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, THREE.RGBAFormat);
    rawXt.channel = 0;
    rawXt.colorSpace = THREE.NoColorSpace;
    const xtParser = {
      json: {
        textures: [{source: 0}],
        materials: [
          {extensions: {MOZ_lightmap: {index: 0, texCoord: 1}}},
          {extensions: {MOZ_lightmap: {index: 0, texCoord: 1}}},
          {extensions: {MOZ_lightmap: {index: 0, texCoord: 1, extensions: {KHR_texture_transform: {offset: [0, -0], rotation: 0, scale: [1, 1], texCoord: 1}}}}},
          {extensions: {MOZ_lightmap: {index: 0, texCoord: 1, extensions: {KHR_texture_transform: {offset: [0.5, 0]}}}}},
          {extensions: {MOZ_lightmap: {index: 0, texCoord: 1, extensions: {KHR_texture_transform: {offset: [0.5, 0], texCoord: 1}}}}},
          {extensions: {MOZ_lightmap: {index: 0, texCoord: 1, extensions: {KHR_texture_transform: {rotation: Number.NaN}}}}},
          {extensions: {MOZ_lightmap: {index: 0, texCoord: 1, extensions: {KHR_texture_transform: {offset: null}}}}},
        ],
        meshes: Array.from({length: 7}, (_, i) => ({primitives: [{attributes: {POSITION: 0, TEXCOORD_1: 1}, material: i}]})),
      },
      extensions: {
        KHR_texture_transform: {
          extendTexture: (t: THREE.Texture) => {
            xtCalls++;
            return t.clone();
          },
        },
      },
      associations: new Map(),
      getDependency: () => {
        if (failFirst) {
          failFirst = false;
          return Promise.reject(new Error('transient'));
        }
        return Promise.resolve(rawXt);
      },
    };
    const xtPlugin = createMozLightmapGltfPlugin(THREE)(xtParser);
    const p0: Record<string, unknown> = {};
    await xtPlugin.extendMaterialParams(0, p0);
    assert(p0.lightMap === undefined, 'transient rejected texture load yields no lightMap');
    const p0Retry: Record<string, unknown> = {};
    const pId: Record<string, unknown> = {};
    const pOffA: Record<string, unknown> = {};
    const pOffB: Record<string, unknown> = {};
    const pNan: Record<string, unknown> = {};
    const pNull: Record<string, unknown> = {};
    await xtPlugin.extendMaterialParams(1, p0Retry);
    await xtPlugin.extendMaterialParams(2, pId);
    await xtPlugin.extendMaterialParams(3, pOffA);
    await xtPlugin.extendMaterialParams(4, pOffB);
    await xtPlugin.extendMaterialParams(5, pNan);
    await xtPlugin.extendMaterialParams(6, pNull);
    assert(Boolean(p0Retry.lightMap), 'rejected load promise is evicted so retry succeeds');
    assert(p0Retry.lightMap === pId.lightMap, 'identity KHR_texture_transform coalesces with plain lightmap key');
    assert(pOffA.lightMap === pOffB.lightMap && pOffA.lightMap !== p0Retry.lightMap, 'identical offset transforms share cache entry regardless of redundant texCoord');
    assert(pNan.lightMap !== pNull.lightMap && pNan.lightMap !== p0Retry.lightMap && pNull.lightMap !== p0Retry.lightMap, 'NaN/null transform fields bypass cache without colliding');
    assert(xtCalls === 3, `extendTexture invoked once for shared offset + twice for uncached NaN/null (got ${xtCalls})`);
  }

  // 2. WebGL2 onBeforeCompile injection (PBR shared UV, separate UV, transform, MeshBasicMaterial, chaining)
  {
    const sky = makeTex('sky', 1);
    const elec = makeTex('elec', 1);
    const mat = new THREE.MeshStandardMaterial({lightMap: sky, lightMapIntensity: 1.0});
    let origCalled = false;
    mat.onBeforeCompile = () => {
      origCalled = true;
    };
    mat.customProgramCacheKey = () => 'custom-base';
    setElectricLightMapIntensity(mat, {map: elec, intensity: 0.6, texCoord: 1}, 0.6);
    const keyShared = mat.customProgramCacheKey();
    assert(keyShared === 'custom-base|tlElecLm:s', `shared UV cache key (got ${keyShared})`);

    const shader = {
      uniforms: {} as Record<string, {value: unknown}>,
      vertexShader: '#include <common>\nvoid main() {\n#include <uv_vertex>\n}',
      fragmentShader: '#include <lightmap_pars_fragment>\nvoid main() {\n#include <lights_fragment_maps>\n}',
    };
    mat.onBeforeCompile(shader as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer);
    assert(origCalled, 'existing onBeforeCompile chained');
    assert(shader.uniforms.tlElecLm?.value === elec, 'tlElecLm uniform set');
    assertClose(shader.uniforms.tlElecLmInt?.value as number, 0.6, 1e-6, 'tlElecLmInt uniform set');
    assert(shader.fragmentShader.includes('texture2D( tlElecLm, vLightMapUv ).rgb * tlElecLmInt'), 'PBR shared UV fragment patched');
    assert(!shader.vertexShader.includes('vTlElecLmUv'), 'shared UV does not add extra varying');

    // Zero-recompile update mutates uniform holder in place.
    const prevVersion = mat.version;
    setElectricLightMapIntensity(mat, {map: elec, intensity: 0.6, texCoord: 1}, 0.25);
    assertClose(shader.uniforms.tlElecLmInt?.value as number, 0.25, 1e-6, 'uniform mutated in place');
    assert(mat.version === prevVersion, 'intensity update does not bump material.version');

    // Separate UV channel (texCoord 2) emits guarded attribute & varying.
    const elecUv2 = makeTex('elec2', 2);
    elecUv2.offset.set(0.5, 0.25);
    setElectricLightMapIntensity(mat, {map: elecUv2, intensity: 1.0, texCoord: 2}, 1.0);
    assert(mat.customProgramCacheKey() === 'custom-base|tlElecLm:2', 'separate UV cache key includes channel');
    const shader2 = {
      uniforms: {} as Record<string, {value: unknown}>,
      vertexShader: '#include <common>\nvoid main() {\n#include <uv_vertex>\n}',
      fragmentShader: '#include <lightmap_pars_fragment>\nvoid main() {\n#include <lights_fragment_maps>\n}',
    };
    mat.onBeforeCompile(shader2 as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer);
    assert(shader2.vertexShader.includes('#ifndef USE_UV2'), 'uv2 attribute guarded by USE_UV2');
    assert(shader2.vertexShader.includes('vTlElecLmUv = ( tlElecLmMat * vec3( uv2, 1.0 ) ).xy;'), 'transform matrix applied');
    assert(shader2.fragmentShader.includes('texture2D( tlElecLm, vTlElecLmUv ).rgb * tlElecLmInt'), 'separate UV sampled');

    // MeshBasicMaterial uses RECIPROCAL_PI parity.
    const basic = new THREE.MeshBasicMaterial({lightMap: sky, lightMapIntensity: 1.0});
    setElectricLightMapIntensity(basic, {map: elec, intensity: 0.7, texCoord: 1}, 0.7);
    const bShader = {
      uniforms: {} as Record<string, {value: unknown}>,
      vertexShader: '#include <common>\nvoid main() {\n#include <uv_vertex>\n}',
      fragmentShader:
        '#include <lightmap_pars_fragment>\nvoid main() {\nreflectedLight.indirectDiffuse += lightMapTexel.rgb * lightMapIntensity * RECIPROCAL_PI;\n}',
    };
    basic.onBeforeCompile(bShader as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer);
    assert(
      bShader.fragmentShader.includes('( lightMapTexel.rgb * lightMapIntensity + texture2D( tlElecLm, vLightMapUv ).rgb * tlElecLmInt ) * RECIPROCAL_PI'),
      'MeshBasicMaterial applies RECIPROCAL_PI to additive electric lightmap',
    );
  }

  // 3. Mood swap transitioning between mood-only + electric (no base) and dual
  {
    const dusk = makeTex('dusk', 1);
    const elec = makeTex('elec', 1);
    const mat = new THREE.MeshStandardMaterial();
    getSharedRegistry().lightmapShadows!.set(mat, {
      base: {map: null, intensity: 1, texCoord: 1},
      moods: {dusk: {map: dusk, intensity: 0.8, texCoord: 1}},
      electric: {map: elec, intensity: 0.5, texCoord: 1},
    });
    setElectricLightMapIntensity(mat, {map: elec, intensity: 0.5, texCoord: 1}, 0.5);
    assert(getElectricLightMapState(mat)!.direct === true, 'starts direct electric-only');
    applyLightMapMoodToMaterial(mat, 'dusk');
    assert(mat.lightMap === dusk, 'mood swap installs dusk on mat.lightMap');
    assert(getElectricLightMapState(mat)!.direct === false, 'electric switches to additive when mood active');
    assertClose(getElectricLightMapState(mat)!.uInt.value, 0.5, 1e-6, 'additive electric intensity preserved');
    applyLightMapMoodToMaterial(mat, 'off');
    assert(mat.lightMap === elec, 'clearing mood falls back to direct electric lightMap');
    assert(getElectricLightMapState(mat)!.direct === true, 'back to direct electric');
  }

  // 4. Schema validation & three-hydrate + AssetResolver round-trip
  {
    const diags = validateXRTraits({
      lightMapRole: 'sky-ambient',
      lightMapElectric: {index: 1, texCoord: 1, intensity: 0.9},
    });
    assert(diags.filter((d) => d.code === 'TL201').length === 0, 'lightMapElectric is in CANONICAL_XR_KEYS');

    const pad = (n: number) => (n + 3) & ~3;
    const pngLen = TINY_PNG.byteLength;
    const bin = new Uint8Array(pad(pngLen));
    bin.set(TINY_PNG, 0);
    const gltf = {
      asset: {version: '2.0'},
      buffers: [{byteLength: bin.byteLength}],
      bufferViews: [{buffer: 0, byteOffset: 0, byteLength: pngLen}],
      images: [{bufferView: 0, mimeType: 'image/png'}],
      textures: [{name: 't0', source: 0}, {name: 't1', source: 0}],
      materials: [
        {
          name: 'HydratedDual',
          extensions: {MOZ_lightmap: {index: 0, texCoord: 0, intensity: 1.1}},
          extras: {xr: {lightMapRole: 'sky-ambient', lightMapElectric: {index: 1, texCoord: 0, intensity: 0.75}}},
        },
      ],
      meshes: [],
      nodes: [],
      scenes: [{nodes: []}],
      scene: 0,
    };
    const glb = packGLBDataToArrayBuffer({gltf, bin});
    const hydrated = hydrateGLBDataToThree(parseGLB(glb), THREE as never);
    const hMat = (hydrated.materials as THREE.MeshStandardMaterial[])[0];
    const hRec = getLightMapMoodRecord(hMat);
    assert(Boolean(hRec?.electric?.map), 'hydrateGLBDataToThree hydrates lightMapElectric');
    assertClose(hRec!.electric!.intensity, 0.75, 1e-6, 'hydrated electric intensity');
    assertClose(getElectricLightMapState(hMat)!.intensity, 0.75, 1e-6, 'hydrated electric state set');
    hydrated.dispose();

    // AssetResolver remaps & rejects out-of-range lightMapElectric.index
    const baseGlb = packGLBDataToArrayBuffer({
      gltf: {
        asset: {version: '2.0'},
        buffers: [{byteLength: bin.byteLength}],
        bufferViews: [{buffer: 0, byteOffset: 0, byteLength: pngLen}],
        images: [{bufferView: 0, mimeType: 'image/png'}],
        textures: [{name: 'base0', source: 0}, {name: 'base1', source: 0}],
        nodes: [{name: 'Ref', extras: {asset: {id: 'prop', fit: 'none', anchor: 'origin'}}}],
        scenes: [{nodes: [0]}],
        scene: 0,
      },
      bin,
    });
    const makeProp = (elIdx: number) =>
      packGLBDataToArrayBuffer({
        gltf: {
          asset: {version: '2.0'},
          buffers: [{byteLength: bin.byteLength}],
          bufferViews: [{buffer: 0, byteOffset: 0, byteLength: pngLen}],
          images: [{bufferView: 0, mimeType: 'image/png'}],
          textures: [{name: 'p0', source: 0}, {name: 'p1', source: 0}],
          materials: [{extras: {xr: {lightMapElectric: {index: elIdx}}}}],
          nodes: [{name: 'P'}],
          scenes: [{nodes: [0]}],
          scene: 0,
        },
        bin,
      });
    const ok = await resolveAssetsInGlb(new Uint8Array(baseGlb), async () => new Uint8Array(makeProp(1)));
    assert(ok.resolved.length === 1, `AssetResolver splices valid lightMapElectric asset: ${JSON.stringify(ok.diagnostics)}`);
    const outMats = ok.model.gltf.materials as Array<{extras?: {xr?: {lightMapElectric?: {index: number}}}}>;
    assert(outMats[0]?.extras?.xr?.lightMapElectric?.index === 3, `lightMapElectric index shifted by 2 (got ${outMats[0]?.extras?.xr?.lightMapElectric?.index})`);
    const bad = await resolveAssetsInGlb(new Uint8Array(baseGlb), async () => new Uint8Array(makeProp(99)));
    assert(bad.resolved.length === 0 && bad.diagnostics[0]?.code === 'ASSET_INVALID_GLB', 'AssetResolver rejects out-of-range lightMapElectric index');
  }

  // 5. Audit regressions: unsynced primary matrix, UV-mode flip, clear, texCoord bounds, clone re-bind, sceneToGLB, prototype guard
  {
    // Unsynced primary offset triggers separate UV path on same texCoord.
    const pSky = makeTex('pSky', 1);
    pSky.offset.set(0.25, 0.0); // matrix not manually updated yet
    const pElec = makeTex('pElec', 1);
    const uMat = new THREE.MeshStandardMaterial({lightMap: pSky, lightMapIntensity: 1.0});
    setElectricLightMapIntensity(uMat, {map: pElec, intensity: 0.5, texCoord: 1}, 0.5);
    assert(uMat.customProgramCacheKey().endsWith('|tlElecLm:1'), 'unsynced primary offset uses separate UV path');

    // Flipping from shared to separate UV on same texCoord bumps mat.version.
    pSky.offset.set(0, 0);
    setElectricLightMapIntensity(uMat, {map: pElec, intensity: 0.5, texCoord: 1}, 0.5);
    assert(uMat.customProgramCacheKey().endsWith('|tlElecLm:s'), 'returns to shared UV path');
    const vBefore = uMat.version;
    pElec.offset.set(0.1, 0.2);
    setElectricLightMapIntensity(uMat, {map: pElec, intensity: 0.5, texCoord: 1}, 0.5);
    assert(uMat.version > vBefore, 'UV-mode flip on same texCoord triggers needsUpdate');

    // Swapping binding.map with a different filter/type/channel/mapping bumps mat.version on same texCoord.
    const pElecNear = makeTex('pElecNear', 1);
    pElecNear.minFilter = THREE.NearestFilter;
    const vBeforeFilter = uMat.version;
    setElectricLightMapIntensity(uMat, {map: pElecNear, intensity: 0.5, texCoord: 1}, 0.5);
    assert(uMat.version > vBeforeFilter, 'sampler filter change on same texCoord triggers needsUpdate');
    setElectricLightMapIntensity(uMat, {map: pElec, intensity: 0.5, texCoord: 1}, 0.5);

    // Clearing electric binding in dual mode clears tlElecLm and bumps mat.version.
    assert((uMat as unknown as {tlElecLm?: unknown}).tlElecLm === pElec, 'dual electric sets tlElecLm for WebGPU sampler cache key');
    const vBeforeClear = uMat.version;
    setElectricLightMapIntensity(uMat, null, 0);
    assert(
      !('tlElecLm' in uMat) && uMat.version > vBeforeClear,
      'clearing dual electric deletes tlElecLm and triggers needsUpdate',
    );

    // Unbounded / NaN texCoord clamped safely (no invalid GLSL identifier).
    assert(resolveLightmapTexCoord({texCoord: 1e21}, true) === 1, 'non-safe integer texCoord rejected');
    assert(resolveLightmapTexCoord({texCoord: 99}, false) === 7, 'texCoord > 7 clamped to 7');
    const nanMat = new THREE.MeshStandardMaterial({lightMap: pSky});
    setElectricLightMapIntensity(nanMat, {map: makeTex('e', 1), intensity: 1, texCoord: Number.NaN}, 1);
    assert(!nanMat.customProgramCacheKey().includes('NaN'), 'NaN texCoord does not leak into cache key');

    // Clone / promotion re-bind via setLightMapMoodRecord(dst, rec, src) preserves direct electric without double-applying.
    const eoSrc = new THREE.MeshStandardMaterial();
    const eoTex = makeTex('eo', 1);
    const eoRec = {base: {map: null, intensity: 1, texCoord: 1}, moods: {}, electric: {map: eoTex, intensity: 0.8, texCoord: 1}};
    setLightMapMoodRecord(eoSrc, eoRec);
    setElectricLightMapIntensity(eoSrc, eoRec.electric, 0.4);
    const eoClone = eoSrc.clone();
    setLightMapMoodRecord(eoClone, eoRec, eoSrc);
    const eoCloneSt = getElectricLightMapState(eoClone)!;
    assert(eoCloneSt.direct === true && Math.abs(eoClone.lightMapIntensity - 0.4) < 1e-6, 'cloned electric-only preserves direct mode & intensity');

    // sceneToGLB strips stale lightMapElectric index & omits MOZ_lightmap for direct electric-only.
    const expScene = new THREE.Scene();
    const geo = new THREE.PlaneGeometry(1, 1);
    geo.setAttribute('uv1', geo.attributes.uv.clone());
    const staleMat = new THREE.MeshStandardMaterial({name: 'StaleMat'});
    staleMat.userData = {xr: {lightMapElectric: {index: 42}}};
    expScene.add(new THREE.Mesh(geo, staleMat));
    expScene.add(new THREE.Mesh(geo.clone(), eoSrc));
    const expGltf = parseGLB(sceneToGLB(expScene as never)).gltf;
    const expMats = expGltf.materials as Array<{name?: string; extensions?: {MOZ_lightmap?: unknown}; extras?: {xr?: {lightMapElectric?: unknown}}}>;
    assert(expMats.find((m) => m.name === 'StaleMat')?.extras?.xr?.lightMapElectric === undefined, 'stale lightMapElectric.index stripped on re-export');
    const expEo = expMats.find((m) => m.name !== 'StaleMat');
    assert(expEo?.extensions?.MOZ_lightmap === undefined && expEo?.extras?.xr?.lightMapElectric !== undefined, 'electric-only exports lightMapElectric without MOZ_lightmap');

    // Prototype-chain lightMapElectric is ignored by hydrateGLBDataToThree.
    const protoKey = 'lightMapElectric';
    Object.defineProperty(Object.prototype, protoKey, {value: {index: 0}, configurable: true, writable: true});
    try {
      const pad = (n: number) => (n + 3) & ~3;
      const bin = new Uint8Array(pad(TINY_PNG.byteLength));
      bin.set(TINY_PNG, 0);
      const pGlb = packGLBDataToArrayBuffer({
        gltf: {
          asset: {version: '2.0'},
          buffers: [{byteLength: bin.byteLength}],
          bufferViews: [{buffer: 0, byteOffset: 0, byteLength: TINY_PNG.byteLength}],
          images: [{bufferView: 0, mimeType: 'image/png'}],
          textures: [{source: 0}],
          materials: [{extras: {xr: {}}}],
          meshes: [], nodes: [], scenes: [{nodes: []}], scene: 0,
        },
        bin,
      });
      const hy = hydrateGLBDataToThree(parseGLB(pGlb), THREE as never);
      assert(getLightMapMoodRecord((hy.materials as THREE.Material[])[0]) === undefined, 'inherited prototype lightMapElectric ignored');
      hy.dispose();
    } finally {
      delete (Object.prototype as Record<string, unknown>)[protoKey];
    }
  }

  // 6. Lean viewer bundle isolation (0 references to tlElecLm in three-live-viewer.min.js)
  {
    const viewerPath = path.resolve(process.cwd(), 'dist/three-live-viewer.min.js');
    if (fs.existsSync(viewerPath)) {
      const code = fs.readFileSync(viewerPath, 'utf8');
      assert(!code.includes('tlElecLm'), 'tlElecLm stays out of lean three-live-viewer.min.js');
    }
  }

  console.log('=== Dual additive lightmap tests passed ===');
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
