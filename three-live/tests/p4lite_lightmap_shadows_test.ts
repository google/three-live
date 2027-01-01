/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * P4-lite tests:
 *  1. Standard `MOZ_lightmap` (`TEXCOORD_1`) + `extras.xr.lightMapMoods` export
 *     (`extensionsUsed` only, never `extensionsRequired`) and USDA `primvars:st1` fallback.
 *  2. External `.glb` hydration across BOTH `ThreeJsView` (`createMozLightmapGltfPlugin` +
 *     `applyLightMapMoodToMaterials` + `setMood` zero-drift) and `hydrateGLBDataToThree`.
 *  3. Nearest-N local light shadow selection (`selectNearestShadowLights` golden parity,
 *     1.25x hysteresis, clamping, tie-break, `DirectionalLight`/`castShadow=false` isolation,
 *     and `<three-live max-local-shadow-lights="2">` attribute/property wiring).
 */

import * as THREE from 'three';
import {GLTFLoader} from 'three/examples/jsm/loaders/GLTFLoader.js';
import {
  packGLBDataToArrayBuffer,
  parseGLB,
} from '../src/glb-utils';
import {
  applyLightMapMoodToMaterials,
  clampMaxLocalShadowLights,
  createMozLightmapGltfPlugin,
  getLightMapMoodRecord,
  installLightmapShadows,
  lightmapMoodEntries,
  parseMaxLocalShadowLights,
  parseMoodName,
  resolveLightmapTexCoord,
  selectNearestShadowLights,
  type LocalShadowLightCandidate,
} from '../src/lightmap-shadows';
import {generateUSDA, sceneToGLB} from '../src/three-convert';
import {hydrateGLBDataToThree} from '../src/three-hydrate';
import {applyTextureAnisotropyToRoot, ThreeJsView} from '../src/three-js-view';
import {ThreeLiveElement} from '../src/three-live-element';
import {createHeadlessFallbackRenderer} from '../src/three-renderer-backend';
import {getSharedRegistry} from '../src/plugin';
import {walkthroughPlugin} from '../src/plugins/walkthrough';
import {validateXRTraits} from '../src/xr-trait-schema';

// `ThreeJsView` routes MOZ_lightmap + nearest-N local shadows through the
// `three-live/lighting` host (absent in the lean viewer core).
installLightmapShadows();

function assert(cond: unknown, msg: string): void {
  if (!cond) throw new Error(`Assertion failed: ${msg}`);
}

function assertEq<T>(actual: T, expected: T, msg: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) {
    throw new Error(`${msg}: expected ${e}, got ${a}`);
  }
}

function makeSolidDataTexture(r: number, g: number, b: number, channel = 1): THREE.DataTexture {
  const data = new Uint8Array([
    r, g, b, 255, r, g, b, 255,
    r, g, b, 255, r, g, b, 255,
  ]);
  const tex = new THREE.DataTexture(data, 2, 2, THREE.RGBAFormat);
  tex.channel = channel;
  tex.needsUpdate = true;
  return tex;
}

// Minimal valid 1x1 PNG bytes for raw external GLB pass-through tests.
const TINY_PNG = new Uint8Array([
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82,
  0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0, 144, 119, 83, 222,
  0, 0, 0, 12, 73, 68, 65, 84, 8, 215, 99, 96, 248, 207, 0, 0,
  2, 3, 1, 1, 202, 166, 245, 79, 0, 0, 0, 0, 73, 69, 78, 68,
  174, 66, 96, 130,
]);

async function run(): Promise<void> {
  console.log('=== Starting P4-lite MOZ_lightmap & Nearest-N Local Shadows Tests ===');

  // 1. MOZ_lightmap + TEXCOORD_1 + lightMapMoods export & USDA fallback
  {
    const scene = new THREE.Scene();
    const geo = new THREE.PlaneGeometry(4, 4);
    const uv1Arr = new Float32Array([0.1, 0.2, 0.9, 0.2, 0.1, 0.8, 0.9, 0.8]);
    geo.setAttribute('uv1', new THREE.BufferAttribute(uv1Arr, 2));

    const dayLm = makeSolidDataTexture(60, 240, 80, 1);
    dayLm.offset.set(0.05, 0.1);
    dayLm.repeat.set(0.5, 0.5);
    const duskLm = makeSolidDataTexture(230, 120, 40, 1);
    const nightLm = makeSolidDataTexture(30, 45, 110, 0); // auto-promotes to 1 because mesh has uv1

    const wallMat = new THREE.MeshStandardMaterial({
      name: 'BakedWall',
      color: 0xffffff,
      roughness: 0.8,
      metalness: 0.0,
      lightMap: dayLm,
      lightMapIntensity: 1.35,
    });
    wallMat.userData = {
      xr: {
        lightMapMoods: {
          dusk: {map: duskLm, intensity: 0.85, texCoord: 1},
          night: {map: nightLm, intensity: 0.4},
        },
      },
    };
    const wall = new THREE.Mesh(geo, wallMat);
    wall.name = 'Wall';
    scene.add(wall);

    // Second mesh WITH existing emissiveTexture + MOZ_lightmap: USDA must NOT drop emissive!
    const emTex = makeSolidDataTexture(255, 20, 20, 0);
    const signGeo = new THREE.PlaneGeometry(1, 1);
    signGeo.setAttribute('uv1', new THREE.BufferAttribute(uv1Arr.slice(), 2));
    const signMat = new THREE.MeshStandardMaterial({
      name: 'EmissiveSign',
      color: 0xffffff,
      emissive: new THREE.Color(1, 0.5, 0.2),
      emissiveMap: emTex,
      lightMap: dayLm,
      lightMapIntensity: 0.75,
    });
    const sign = new THREE.Mesh(signGeo, signMat);
    sign.name = 'Sign';
    scene.add(sign);

    // Third mesh WITHOUT uv1 (even with channel=1): MOZ_lightmap clamps texCoord 1 -> 0.
    const noUv1Geo = new THREE.PlaneGeometry(1, 1);
    const noUv1Lm = makeSolidDataTexture(100, 100, 200, 1);
    const noUv1Mat = new THREE.MeshStandardMaterial({
      name: 'NoUv1Mat',
      color: 0xdddddd,
      lightMap: noUv1Lm,
      lightMapIntensity: 1.0,
    });
    scene.add(new THREE.Mesh(noUv1Geo, noUv1Mat));

    // Fourth mesh: mood-only lightMapMoods (no base lightMap) + vertex COLOR_0 (clones mat in three-hydrate).
    const moodOnlyGeo = new THREE.PlaneGeometry(1, 1);
    moodOnlyGeo.setAttribute('uv1', new THREE.BufferAttribute(uv1Arr.slice(), 2));
    moodOnlyGeo.setAttribute('color', new THREE.BufferAttribute(new Float32Array([1,1,1, 1,1,1, 1,1,1, 1,1,1]), 3));
    const moodOnlyMat = new THREE.MeshStandardMaterial({
      name: 'MoodOnlyVCol',
      color: 0xffffff,
    });
    moodOnlyMat.userData = {xr: {lightMapMoods: {dusk: {map: duskLm, intensity: 0.65, texCoord: 1}}}};
    const moodOnlyMesh = new THREE.Mesh(moodOnlyGeo, moodOnlyMat);
    moodOnlyMesh.name = 'MoodOnlyMesh';
    scene.add(moodOnlyMesh);

    // Also attach a local PointLight with castShadow = true to verify KHR_lights_punctual shadow export.
    const lamp = new THREE.PointLight(0xffeecc, 12, 8);
    lamp.name = 'DeskLamp';
    lamp.castShadow = true;
    lamp.position.set(1, 2, 1);
    scene.add(lamp);

    const glb = sceneToGLB(scene as any);
    const parsed = parseGLB(glb);
    const gltf = parsed.gltf;

    assert(
      Array.isArray(gltf.extensionsUsed) && gltf.extensionsUsed.includes('MOZ_lightmap'),
      'extensionsUsed must include MOZ_lightmap',
    );
    assert(
      !Array.isArray(gltf.extensionsRequired) || !gltf.extensionsRequired.includes('MOZ_lightmap'),
      'extensionsRequired must NOT include MOZ_lightmap (clean 3P viewer fallback)',
    );

    const wallPrim = gltf.meshes[0].primitives[0];
    assert(typeof wallPrim.attributes.TEXCOORD_1 === 'number', 'Wall primitive exports TEXCOORD_1');

    const gltfWallMat = gltf.materials.find((m: any) => m.name === 'BakedWall');
    assert(gltfWallMat?.extensions?.MOZ_lightmap, 'BakedWall has extensions.MOZ_lightmap');
    assertEq(gltfWallMat.extensions.MOZ_lightmap.texCoord, 1, 'BakedWall MOZ_lightmap.texCoord');
    assert(
      Math.abs(gltfWallMat.extensions.MOZ_lightmap.intensity - 1.35) < 1e-5,
      'BakedWall MOZ_lightmap.intensity preserved',
    );
    assert(
      gltfWallMat.extensions.MOZ_lightmap.extensions?.KHR_texture_transform,
      'MOZ_lightmap preserves KHR_texture_transform',
    );

    const moods = gltfWallMat.extras?.xr?.lightMapMoods;
    assert(moods?.dusk && moods?.night, 'BakedWall exports extras.xr.lightMapMoods');
    assertEq(moods.dusk.texCoord, 1, 'dusk texCoord');
    assert(Math.abs(moods.dusk.intensity - 0.85) < 1e-5, 'dusk intensity');
    assertEq(moods.night.texCoord, 1, 'night texCoord auto-resolved to 1 with uv1');
    assert(Math.abs(moods.night.intensity - 0.4) < 1e-5, 'night intensity');

    const gltfNoUv1Mat = gltf.materials.find((m: any) => m.name === 'NoUv1Mat');
    assertEq(gltfNoUv1Mat.extensions.MOZ_lightmap.texCoord, 0, 'NoUv1Mat defaults texCoord to 0');

    const khrLamp = gltf.extensions?.KHR_lights_punctual?.lights?.[0];
    assertEq(khrLamp?.extras?.shadow?.cast, true, 'PointLight castShadow exported in extras.shadow');

    // USDA export check: BakedWall binds LightmapTexture on st1; EmissiveSign keeps EmissiveTexture + customData.xr!
    const usda = generateUSDA(glb);
    assert(usda.includes('primvars:st1'), 'USDA exports primvars:st1 from TEXCOORD_1');
    assert(usda.includes('string inputs:varname = "st1"'), 'USDA emits PrimvarReader1 for st1');
    assert(
      usda.includes('def Shader "LightmapTexture"') &&
        usda.includes('inputs:emissiveColor.connect = </Root/Materials/BakedWall/LightmapTexture.outputs:rgb>'),
      'USDA binds LightmapTexture to emissiveColor when no emissive exists',
    );
    assert(
      usda.includes('inputs:emissiveColor.connect = </Root/Materials/EmissiveSign/EmissiveTexture.outputs:rgb>') &&
        usda.includes('string lightMap = "'),
      'USDA preserves existing EmissiveTexture and records MOZ_lightmap in customData.xr',
    );
    const moodOnlyBlockIdx = usda.indexOf('def Material "MoodOnlyVCol');
    assert(
      moodOnlyBlockIdx >= 0 &&
        usda.slice(moodOnlyBlockIdx, moodOnlyBlockIdx + 400).includes('string lightMapMoods = "') &&
        !usda.slice(moodOnlyBlockIdx, moodOnlyBlockIdx + 400).includes('string lightMap = ""'),
      'USDA emits lightMapMoods metadata for mood-only materials without empty lightMap string or orphaned textures',
    );

    // xr-trait-schema accepts lightMapMoods without TL2xx warnings.
    const diags = validateXRTraits({lightMapMoods: {dusk: {index: 1, texCoord: 1, intensity: 0.9}}}, 'Wall');
    assertEq(diags.length, 0, 'validateXRTraits emits zero warnings for lightMapMoods');

    // 2a. Hydrate exported GLB via `three-hydrate.ts`
    const hydrated = hydrateGLBDataToThree(glb, THREE);
    const hWall = hydrated.materials.find((m: any) => m.name === 'BakedWall');
    assert(hWall?.lightMap, 'three-hydrate populates mat.lightMap');
    assertEq(hWall.lightMap.channel, 1, 'three-hydrate sets lightMap.channel = 1');
    assertEq(hWall.lightMap.colorSpace, THREE.SRGBColorSpace, 'three-hydrate sets SRGBColorSpace');
    assert(Math.abs(hWall.lightMapIntensity - 1.35) < 1e-5, 'three-hydrate sets lightMapIntensity');
    assert(hWall.userData?.lightMapMoods?.dusk?.map, 'three-hydrate populates userData.lightMapMoods');

    const baseMapRef = hWall.lightMap;
    const duskMapRef = hWall.userData.lightMapMoods.dusk.map;
    assert(baseMapRef !== duskMapRef, 'dusk lightmap is a distinct texture');
    assertEq(duskMapRef.channel, 1, 'dusk lightmap channel = 1');
    assertEq(duskMapRef.colorSpace, THREE.SRGBColorSpace, 'dusk lightmap SRGBColorSpace');

    // Mood swap: base -> dusk -> night -> unknown -> null (zero drift!)
    assert(hydrated.applyLightMapMood('dusk'), 'applyLightMapMood(dusk) reports change');
    assert(hWall.lightMap === duskMapRef, 'dusk lightMap active');
    assert(Math.abs(hWall.lightMapIntensity - 0.85) < 1e-5, 'dusk intensity active');
    // Verify COLOR_0 cloned mesh material ALSO receives mood swap and userData stays JSON-clean!
    const hMoodMesh = hydrated.scene.getObjectByName('MoodOnlyMesh');
    assert(hMoodMesh?.material?.vertexColors === true, 'MoodOnlyMesh cloned material for COLOR_0');
    assert(hMoodMesh.material.lightMap?.isTexture === true, 'COLOR_0 cloned material swaps to live dusk Texture');
    assert(!Object.keys(hWall.userData).includes('__tlLightMapMoods'), 'no __tlLightMapMoods in enumerable userData');
    assert(!Object.keys(hWall.userData).includes('lightMapMoods'), 'lightMapMoods is non-enumerable for clone safety');
    assert(hydrated.applyLightMapMood('NIGHT'), 'case-insensitive mood match works');
    assert(Math.abs(hWall.lightMapIntensity - 0.4) < 1e-5, 'night intensity active');
    assert(hydrated.applyLightMapMood('unlisted'), 'unlisted mood restores base');
    assert(hWall.lightMap === baseMapRef && Math.abs(hWall.lightMapIntensity - 1.35) < 1e-5, 'base restored cleanly');
    assert(hMoodMesh.material.lightMap === null, 'COLOR_0 mood-only material restores null base cleanly');
    assert(!hydrated.applyLightMapMood(null), 'null when already at base is a no-op (zero drift)');
    hydrated.dispose();
    console.log('   [PASS] MOZ_lightmap export, USDA st1 fallback, schema & three-hydrate mood swap');
  }

  // 2b. External third-party `.glb` pass-through via ThreeJsView's `createMozLightmapGltfPlugin`
  //     (covers both PBR `extendMaterialParams` AND `KHR_materials_unlit` `afterRoot`, + omitted texCoord!).
  {
    const extGltf = {
      asset: {version: '2.0', generator: 'Blender-External-Test'},
      extensionsUsed: ['MOZ_lightmap', 'KHR_materials_unlit'],
      buffers: [{byteLength: TINY_PNG.byteLength}],
      bufferViews: [{buffer: 0, byteOffset: 0, byteLength: TINY_PNG.byteLength}],
      images: [
        {bufferView: 0, mimeType: 'image/png', name: 'ext_base'},
        {bufferView: 0, mimeType: 'image/png', name: 'ext_dusk'},
      ],
      textures: [
        {source: 0, name: 'extBaseTex'},
        {source: 1, name: 'extDuskTex'},
      ],
      materials: [
        {
          name: 'ExternalPbr',
          pbrMetallicRoughness: {baseColorFactor: [0.9, 0.9, 0.9, 1]},
          // texCoord intentionally omitted -> defaults to 1 because prim 0 has TEXCOORD_1
          extensions: {MOZ_lightmap: {index: 0, intensity: 1.1}},
          extras: {xr: {lightMapMoods: {dusk: {index: 1, texCoord: 1, intensity: 0.7}}}},
        },
        {
          name: 'ExternalUnlit',
          extensions: {KHR_materials_unlit: {}, MOZ_lightmap: {index: 0, texCoord: 0, intensity: 0.6}},
        },
      ],
      meshes: [
        {
          primitives: [
            {attributes: {POSITION: 0, TEXCOORD_0: 1, TEXCOORD_1: 2}, material: 0},
            {attributes: {POSITION: 0, TEXCOORD_0: 1}, material: 1},
          ],
        },
      ],
    };
    const fakeTextures = [new THREE.Texture(), new THREE.Texture()];
    fakeTextures[0]!.name = 'extBaseTex';
    fakeTextures[1]!.name = 'extDuskTex';

    const unlitMat = new THREE.MeshBasicMaterial({name: 'ExternalUnlit'});
    const associations = new Map<unknown, {materials?: number}>([[unlitMat, {materials: 1}]]);
    const mockParser = {
      json: extGltf,
      associations,
      async getDependency(_type: string, idx: number) {
        return fakeTextures[idx] ?? null;
      },
      async assignTexture(params: Record<string, any>, mapName: string, mapDef: any, colorSpace: string) {
        let tex = fakeTextures[mapDef.index]!;
        if (mapDef.texCoord !== undefined && mapDef.texCoord > 0) {
          tex = tex.clone();
          tex.channel = mapDef.texCoord;
        }
        tex.colorSpace = colorSpace as THREE.ColorSpace;
        params[mapName] = tex;
        return tex;
      },
    };

    const plugin = createMozLightmapGltfPlugin(THREE)(mockParser);
    assertEq(plugin.name, 'MOZ_lightmap', 'plugin registered under MOZ_lightmap');

    const matParams: Record<string, any> = {};
    await plugin.extendMaterialParams(0, matParams);
    assert(!matParams.userData?.__tlLightMapMoods, 'extendMaterialParams never puts live textures into userData');
    const pbrMat = new THREE.MeshStandardMaterial(matParams);
    associations.set(pbrMat, {materials: 0});
    // Simulate GLTFLoader assignExtrasToUserData (Object.assign)
    Object.assign(pbrMat.userData, extGltf.materials[0]!.extras);
    assert(pbrMat.lightMap, 'PBR lightMap hydrated');
    assertEq(pbrMat.lightMap!.name, 'extBaseTex', 'PBR lightMap texture');
    assertEq(pbrMat.lightMap!.channel, 1, 'omitted texCoord defaults to 1 when TEXCOORD_1 exists');
    assertEq(pbrMat.lightMap!.colorSpace, THREE.SRGBColorSpace, 'PBR lightMap uses SRGBColorSpace');
    assert(Math.abs(pbrMat.lightMapIntensity - 1.1) < 1e-5, 'PBR lightMapIntensity = 1.1');
    // Cached source texture must NOT have been mutated to sRGB or channel=1!
    assertEq(fakeTextures[0]!.channel, 0, 'shared cached texture channel untouched');
    assertEq(fakeTextures[0]!.colorSpace, THREE.NoColorSpace, 'shared cached texture colorSpace untouched');

    // Unlit fallback via afterRoot
    const fakeRoot = new THREE.Group();
    fakeRoot.add(new THREE.Mesh(new THREE.BufferGeometry(), pbrMat));
    fakeRoot.add(new THREE.Mesh(new THREE.BufferGeometry(), unlitMat));
    await plugin.afterRoot({scene: fakeRoot});
    assert(unlitMat.lightMap, 'Unlit MeshBasicMaterial lightMap hydrated via afterRoot');
    assertEq(unlitMat.lightMap!.channel, 0, 'Unlit lightMap texCoord = 0');
    assert(Math.abs(unlitMat.lightMapIntensity - 0.6) < 1e-5, 'Unlit lightMapIntensity = 0.6');

    // Mood swap via ThreeJsView helper: base -> dusk -> off -> base (zero drift)
    const origPbrLm = pbrMat.lightMap;
    applyLightMapMoodToMaterials([pbrMat, unlitMat], 'dusk');
    assertEq(pbrMat.lightMap!.name, 'extDuskTex', 'PBR swaps to dusk lightmap');
    assert(Math.abs(pbrMat.lightMapIntensity - 0.7) < 1e-5, 'PBR dusk intensity = 0.7');
    assert(unlitMat.lightMap!.name === 'extBaseTex', 'Unlit without dusk mood retains base');
    applyLightMapMoodToMaterials([pbrMat, unlitMat], 'off');
    assert(pbrMat.lightMap === origPbrLm && Math.abs(pbrMat.lightMapIntensity - 1.1) < 1e-5, 'off restores base with zero drift');

    // Also test ThreeJsView prototype registerLightMapTextures + applyLightMapMoods cleanly
    const createdTextures = new Set<THREE.Texture>();
    const fakeView: any = {
      gltfRoot: fakeRoot,
      meshObjects: fakeRoot.children,
      createdTextures,
    };
    (ThreeJsView.prototype as any).registerLightMapTextures.call(fakeView, fakeRoot);
    assert(createdTextures.size >= 3, 'registerLightMapTextures tracks base + dusk mood textures for disposal');
    (ThreeJsView.prototype as any).applyLightMapMoods.call(fakeView, 'dusk');
    assertEq(pbrMat.lightMap!.name, 'extDuskTex', 'ThreeJsView.applyLightMapMoods swaps to dusk');
    (ThreeJsView.prototype as any).applyLightMapMoods.call(fakeView, null);
    assert(pbrMat.lightMap === origPbrLm, 'ThreeJsView.applyLightMapMoods(null) restores base');

    // Confirm packGLBDataToArrayBuffer round-trips external GLB JSON without touching MOZ_lightmap
    const packedExt = packGLBDataToArrayBuffer({gltf: extGltf, bin: TINY_PNG.buffer.slice(TINY_PNG.byteOffset, TINY_PNG.byteOffset + TINY_PNG.byteLength)});
    const reparsed = parseGLB(packedExt);
    assertEq(reparsed.gltf.materials[0].extensions.MOZ_lightmap.index, 0, 'raw external GLB packs cleanly');
    console.log('   [PASS] External GLB MOZ_lightmap plugin (PBR + unlit + disposal + mood swap)');
  }

  // 2c. REAL Three.js GLTFLoader.parse regression test (P0-1, P1-1, P2, P2a):
  //     - Primitive has NO TANGENT / NO NORMAL (forces assignFinalMaterial -> material.clone()!)
  //     - Shared texture 0 used by linear occlusionTexture (ch 0) AND sRGB MOZ_lightmap (ch 0 via KHR_texture_transform.texCoord)
  //     - Out-of-bounds mood texture index (999) does NOT reject GLB load
  //     - Untrusted extras.__tlLightMapMoods is completely ignored (WeakMap authority)
  //     - applyTextureAnisotropyToRoot propagates anisotropy to off-active mood textures!
  {
    const pos = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const uv0 = new Float32Array([0, 0, 1, 0, 0, 1]);
    const uv1 = new Float32Array([0.1, 0.1, 0.9, 0.1, 0.1, 0.9]);
    const bin = new Uint8Array(pos.byteLength + uv0.byteLength + uv1.byteLength);
    bin.set(new Uint8Array(pos.buffer), 0);
    bin.set(new Uint8Array(uv0.buffer), pos.byteLength);
    bin.set(new Uint8Array(uv1.buffer), pos.byteLength + uv0.byteLength);
    const realGltf = {
      asset: {version: '2.0', generator: 'RealGLTFLoaderAuditTest'},
      extensionsUsed: ['MOZ_lightmap', 'KHR_texture_transform'],
      buffers: [{byteLength: bin.byteLength}],
      bufferViews: [
        {buffer: 0, byteOffset: 0, byteLength: pos.byteLength, target: 34962},
        {buffer: 0, byteOffset: pos.byteLength, byteLength: uv0.byteLength, target: 34962},
        {buffer: 0, byteOffset: pos.byteLength + uv0.byteLength, byteLength: uv1.byteLength, target: 34962},
      ],
      accessors: [
        {bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0]},
        {bufferView: 1, componentType: 5126, count: 3, type: 'VEC2'},
        {bufferView: 2, componentType: 5126, count: 3, type: 'VEC2'},
      ],
      images: [{name: 'shared_ao_lm'}, {name: 'dusk_lm'}],
      textures: [{source: 0, name: 'sharedTex'}, {source: 1, name: 'duskTex'}],
      materials: [
        {
          name: 'NoTangentClonedMat',
          pbrMetallicRoughness: {baseColorFactor: [1, 1, 1, 1]},
          occlusionTexture: {index: 0, texCoord: 0},
          extensions: {
            MOZ_lightmap: {
              index: 0,
              texCoord: 1,
              intensity: 1.2,
              // KHR_texture_transform.texCoord MUST take precedence over texCoord!
              extensions: {KHR_texture_transform: {texCoord: 0, offset: [0.25, 0.25], scale: [0.5, 0.5]}},
            },
          },
          extras: {
            __tlLightMapMoods: {base: {map: 'poison'}, moods: {}},
            xr: {
              lightMapMoods: {
                dusk: {
                  index: 1,
                  texCoord: 0,
                  intensity: 0.75,
                  extensions: {KHR_texture_transform: {texCoord: 1}},
                },
                brokenOob: {index: 999, texCoord: 1, intensity: 0.5},
              },
            },
          },
        },
      ],
      meshes: [
        {
          primitives: [
            // Intentionally no TANGENT and no NORMAL so assignFinalMaterial ALWAYS clones!
            {attributes: {POSITION: 0, TEXCOORD_0: 1, TEXCOORD_1: 2}, material: 0},
          ],
        },
      ],
      nodes: [{name: 'Tri', mesh: 0}],
      scenes: [{nodes: [0]}],
      scene: 0,
    };
    const glbBuf = packGLBDataToArrayBuffer({gltf: realGltf, bin: bin.buffer});
    const loader = new GLTFLoader();
    const texNames = ['sharedTex', 'duskTex'];
    loader.register(() => ({
      name: 'TEST_mock_texture',
      loadTexture(texIdx: number) {
        const t = new THREE.Texture();
        t.name = texNames[texIdx] ?? `t${texIdx}`;
        t.image = {width: 4, height: 4, complete: true};
        return Promise.resolve(t);
      },
    }));
    loader.register(createMozLightmapGltfPlugin(THREE));

    const gltfRes = await new Promise<any>((resolve, reject) => {
      loader.parse(glbBuf, '', resolve, reject);
    });
    const triMesh = gltfRes.scene.getObjectByName('Tri') as THREE.Mesh;
    const finalMat = triMesh.material as THREE.MeshStandardMaterial;
    assert(finalMat.flatShading === true, 'GLTFLoader assignFinalMaterial cloned material (no NORMAL/TANGENT)');
    assert(finalMat.lightMap?.isTexture === true, 'base lightMap is a live THREE.Texture');
    assertEq(finalMat.lightMap!.channel, 0, 'KHR_texture_transform.texCoord=0 overrides texCoord=1');
    assertEq(finalMat.lightMap!.colorSpace, THREE.SRGBColorSpace, 'lightMap is SRGBColorSpace');
    assert(finalMat.aoMap !== finalMat.lightMap, 'shared texture cloned rather than mutated');
    assertEq(finalMat.aoMap!.colorSpace, THREE.NoColorSpace, 'linear occlusionTexture colorSpace preserved');
    assert(getLightMapMoodRecord(finalMat)?.moods['brokenOob'] === undefined, 'OOB mood index cleanly skipped');

    // Off-active mood texture receives anisotropy via applyTextureAnisotropyToRoot (P2a)!
    const duskTex = getLightMapMoodRecord(finalMat)!.moods['dusk']!.map as THREE.Texture;
    assert(duskTex?.isTexture === true, 'off-active dusk mood texture is live THREE.Texture');
    assertEq(duskTex.channel, 1, 'dusk KHR_texture_transform.texCoord=1 overrides texCoord=0');
    applyTextureAnisotropyToRoot(gltfRes.scene, 8, 16);
    assertEq(finalMat.lightMap!.anisotropy, 8, 'active base lightMap gets anisotropy=8');
    assertEq(duskTex.anisotropy, 8, 'off-active mood lightMap gets anisotropy=8');

    // Mood swap after material.clone() produces live THREE.Texture instances (P0-1)!
    const baseTex = finalMat.lightMap!;
    assert(applyLightMapMoodToMaterials([finalMat], 'dusk'), 'swap to dusk succeeds on cloned material');
    assert(finalMat.lightMap === duskTex && finalMat.lightMap!.isTexture === true, 'dusk swap yields live Texture');
    assert(Math.abs(finalMat.lightMapIntensity - 0.75) < 1e-5, 'dusk intensity = 0.75');
    assert(applyLightMapMoodToMaterials([finalMat], null), 'restore base succeeds on cloned material');
    assert(finalMat.lightMap === baseTex && finalMat.lightMap!.isTexture === true, 'base restore yields live Texture');
    assert(Math.abs(finalMat.lightMapIntensity - 1.2) < 1e-5, 'base intensity restored');

    // Disposal registration tracks all live lightmap textures
    const tracked = new Set<THREE.Texture>();
    (ThreeJsView.prototype as any).registerLightMapTextures.call({createdTextures: tracked}, gltfRes.scene);
    assert(tracked.has(baseTex) && tracked.has(duskTex), 'both base and off-active dusk registered for disposal');

    // Utility edge cases (P1-1, P1-2, P2)
    assertEq(lightmapMoodEntries([1, 2, 3]).length, 0, 'lightmapMoodEntries rejects arrays');
    assertEq(parseMoodName('{"name":"dusk","hour":19}'), 'dusk', 'parseMoodName extracts .name from JSON mood');
    assertEq(parseMoodName('{bad'), null, 'parseMoodName ignores invalid JSON');
    assertEq(
      resolveLightmapTexCoord({texCoord: 1, extensions: {KHR_texture_transform: {texCoord: 0}}}, true),
      0,
      'resolveLightmapTexCoord prefers KHR_texture_transform.texCoord',
    );
    console.log('   [PASS] Real GLTFLoader.parse no-TANGENT WeakMap, KHR_texture_transform, OOB, clone & anisotropy');
  }

  // 3. Nearest-N local shadow lights: golden parity + hysteresis + tie-break + clamping
  {
    // Identical golden fixture shared with Rust, iOS Swift, and Android Kotlin.
    const candidates: LocalShadowLightCandidate[] = [
      {id: 0, position: [10, 0, 0], intensity: 10, range: 0, isCurrentlyActive: false},
      {id: 1, position: [1, 0, 0], intensity: 10, range: 0, isCurrentlyActive: false},
      {id: 2, position: [3, 0, 0], intensity: 10, range: 0, isCurrentlyActive: false},
      {id: 3, position: [2, 0, 0], intensity: 10, range: 0, isCurrentlyActive: false},
      {id: 4, position: [8, 0, 0], intensity: 10, range: 0, isCurrentlyActive: false},
      {id: 5, position: [4, 0, 0], intensity: 30, range: 0, isCurrentlyActive: false},
      {id: 6, position: [0.5, 0, 0], intensity: 100, range: 0.1, isCurrentlyActive: false}, // out of range (0.5 > 0.25)
      {id: 7, position: [5, 0, 0], intensity: 10, range: 0, isCurrentlyActive: false},
    ];
    assertEq(
      selectNearestShadowLights(candidates, [0, 0, 0], 4),
      [1, 3, 5, 2],
      'golden top-4 nearest/importance selection (out-of-range ranked below)',
    );
    assertEq(selectNearestShadowLights(candidates, [0, 0, 0], 0), [], 'maxCount=0 disables all');
    assertEq(
      selectNearestShadowLights(candidates.slice(0, 3), [0, 0, 0], 4),
      [0, 1, 2],
      'fewer candidates than maxCount keeps all active',
    );

    // Hysteresis: two equal lights at x=0 (active) and x=10 (inactive), maxCount=1.
    const pair: LocalShadowLightCandidate[] = [
      {id: 0, position: [0, 0, 0], intensity: 10, range: 0, isCurrentlyActive: true},
      {id: 1, position: [10, 0, 0], intensity: 10, range: 0, isCurrentlyActive: false},
    ];
    // At x=5.2 (past midpoint 5.0; distance ratio 5.2/4.8 = 1.083, score ratio 1.166 < 1.25): stays active!
    assertEq(selectNearestShadowLights(pair, [5.2, 0, 0], 1), [0], 'hysteresis retains active light near midpoint');
    // At x=5.6 (score ratio 1.589 > 1.25): switches cleanly!
    assertEq(selectNearestShadowLights(pair, [5.6, 0, 0], 1), [1], 'hysteresis switches cleanly past 1.25x');

    // Deterministic tie-break by ascending id
    const tied: LocalShadowLightCandidate[] = [
      {id: 7, position: [2, 0, 0], intensity: 10, range: 0, isCurrentlyActive: false},
      {id: 2, position: [-2, 0, 0], intensity: 10, range: 0, isCurrentlyActive: false},
      {id: 5, position: [0, 2, 0], intensity: 10, range: 0, isCurrentlyActive: false},
    ];
    assertEq(selectNearestShadowLights(tied, [0, 0, 0], 2), [2, 5], 'deterministic ascending id tie-break');

    // Clamping & attribute parsing
    assertEq(clampMaxLocalShadowLights(undefined), 4, 'default 4');
    assertEq(clampMaxLocalShadowLights(NaN), 4, 'NaN -> 4');
    assertEq(clampMaxLocalShadowLights(Infinity), 4, 'Infinity -> 4');
    assertEq(clampMaxLocalShadowLights(-5), 0, '-5 -> 0');
    assertEq(clampMaxLocalShadowLights(99), 16, '99 -> 16');
    assertEq(parseMaxLocalShadowLights(null), 4, 'attr null -> 4');
    assertEq(parseMaxLocalShadowLights(''), 4, 'attr empty -> 4');
    assertEq(parseMaxLocalShadowLights('auto'), 4, 'attr auto -> 4');
    assertEq(parseMaxLocalShadowLights('0'), 0, 'attr "0" -> 0');
    assertEq(parseMaxLocalShadowLights('2'), 2, 'attr "2" -> 2');
    assertEq(parseMaxLocalShadowLights('-3'), 0, 'attr "-3" -> 0');
    assertEq(parseMaxLocalShadowLights('99'), 16, 'attr "99" -> 16');
    assertEq(parseMaxLocalShadowLights('bad'), 4, 'attr "bad" -> 4');

    // ThreeJsView collectSceneLights + updateLocalShadowLights + setMaxLocalShadowLights
    const root = new THREE.Group();
    const sun = new THREE.DirectionalLight(0xffffff, 50);
    sun.castShadow = true;
    root.add(sun);

    const noShadowPt = new THREE.PointLight(0xffffff, 500, 0);
    noShadowPt.castShadow = false;
    noShadowPt.position.set(0.1, 0, 0);
    root.add(noShadowPt);

    const authoredLocals: THREE.Light[] = [];
    const xs = [10, 1, 3, 2, 8, 4, 9, 5];
    for (let i = 0; i < xs.length; i++) {
      const l = i % 2 === 0 ? new THREE.PointLight(0xffffff, 10, 0) : new THREE.SpotLight(0xffffff, 10, 0);
      l.position.set(xs[i]!, 0, 0);
      l.userData = {shadow: {cast: true}};
      authoredLocals.push(l);
      root.add(l);
    }
    root.updateMatrixWorld(true);

    let shadowInvalidations = 0;
    const mockView: any = {
      gltf: null,
      nodeObjects: [],
      shadowMapsMode: 'auto',
      maxLocalShadowLights: 4,
      sceneLightEntries: [],
      localShadowLights: [],
      lastLocalShadowCamPos: null,
      localShadowTmpPos: new THREE.Vector3(),
      selfTaggedFixtureEntries: [],
      originalEmissiveIntensities: new Map(),
      renderer: {shadowMap: {enabled: true}, capabilities: {maxTextureSize: 4096}},
      camera: {position: new THREE.Vector3(0, 0, 0)},
      resolveShadowMapSize: (base: number) => base,
      applyShadowMapSize: () => {},
      invalidateShadowMap: () => { shadowInvalidations++; },
      requestRender: () => {},
      updateLocalShadowLights: ThreeJsView.prototype['updateLocalShadowLights'],
    };
    (ThreeJsView.prototype as any).collectSceneLights.call(mockView, root);
    assertEq(mockView.localShadowLights.length, 8, 'collects only 8 authored local shadow lights');
    assertEq(noShadowPt.userData.__tlAuthoredCastShadow, false, 'captures false authored intent');

    (ThreeJsView.prototype as any).updateLocalShadowLights.call(mockView, true);
    const activeAt0 = authoredLocals.map((l, i) => (l.castShadow ? i : -1)).filter((i) => i >= 0);
    assertEq(activeAt0, [1, 2, 3, 5], 'top 4 nearest local lights enabled at x=0 (x=1,2,3,4)');
    assertEq(sun.castShadow, true, 'DirectionalLight untouched');
    assertEq(noShadowPt.castShadow, false, 'castShadow=false PointLight never flipped on');
    assert(shadowInvalidations > 0, 'invalidated shadow map when active set changed');

    // Clamp to 2 via setMaxLocalShadowLights
    ThreeJsView.prototype.setMaxLocalShadowLights.call(mockView, 2);
    assertEq(ThreeJsView.prototype.getMaxLocalShadowLights.call(mockView), 2, 'getMaxLocalShadowLights() === 2');
    const activeCap2 = authoredLocals.map((l, i) => (l.castShadow ? i : -1)).filter((i) => i >= 0);
    assertEq(activeCap2, [1, 3], 'cap=2 keeps x=1 and x=2');

    // Move camera near x=10 -> selects x=10 (idx 0) and x=9 (idx 6)
    mockView.camera.position.set(10, 0, 0);
    (ThreeJsView.prototype as any).updateLocalShadowLights.call(mockView, false);
    const activeAt10 = authoredLocals.map((l, i) => (l.castShadow ? i : -1)).filter((i) => i >= 0);
    assertEq(activeAt10, [0, 6], 'moving camera to x=10 promotes x=10 and x=9');

    // Cap to 0 -> disables all local lights, still leaves DirectionalLight enabled
    ThreeJsView.prototype.setMaxLocalShadowLights.call(mockView, 0);
    assert(authoredLocals.every((l) => !l.castShadow), 'cap=0 disables all local shadows');
    assertEq(sun.castShadow, true, 'cap=0 still leaves DirectionalLight enabled');

    // P0-2: WebGPU must NOT dispose shadow.map; WebGL2 disposes both map and mapPass!
    {
      let gpuDisposed = 0;
      let glMapDisposed = 0;
      let glPassDisposed = 0;
      const makeLightWithShadow = (x: number, onMap: () => void, onPass: () => void) => {
        const l = new THREE.PointLight(0xffffff, 10, 0);
        l.position.set(x, 0, 0);
        l.castShadow = true;
        (l.shadow as any).map = {dispose: onMap};
        (l.shadow as any).mapPass = {dispose: onPass};
        return l;
      };
      const gpuL = makeLightWithShadow(1, () => { gpuDisposed++; }, () => { gpuDisposed++; });
      const gpuView: any = {
        ...mockView,
        isWebGPURenderer: true,
        maxLocalShadowLights: 0,
        localShadowLights: [gpuL],
        renderer: {isWebGPURenderer: true, shadowMap: {enabled: true}},
      };
      (ThreeJsView.prototype as any).updateLocalShadowLights.call(gpuView, true);
      assertEq(gpuL.castShadow, false, 'WebGPU disables castShadow when cap=0');
      assertEq(gpuDisposed, 0, 'WebGPU never calls shadow.map.dispose()');
      assert((gpuL.shadow as any).map !== null, 'WebGPU keeps shadow.map reference intact');

      const glL = makeLightWithShadow(1, () => { glMapDisposed++; }, () => { glPassDisposed++; });
      const glView: any = {
        ...mockView,
        isWebGPURenderer: false,
        maxLocalShadowLights: 0,
        localShadowLights: [glL],
        renderer: {shadowMap: {enabled: true}},
      };
      (ThreeJsView.prototype as any).updateLocalShadowLights.call(glView, true);
      assertEq(glMapDisposed, 1, 'WebGL2 disposes shadow.map');
      assertEq(glPassDisposed, 1, 'WebGL2 disposes shadow.mapPass');
      assertEq((glL.shadow as any).map, null, 'WebGL2 clears shadow.map');
      assertEq((glL.shadow as any).mapPass, null, 'WebGL2 clears shadow.mapPass');
    }

    // P1-2: hidden ancestor lights & intensity<=0 lights excluded; explicit mapSize: 1024 preserved!
    {
      const r2 = new THREE.Group();
      const hiddenParent = new THREE.Group();
      hiddenParent.visible = false;
      const hiddenLight = new THREE.PointLight(0xffffff, 100, 0);
      hiddenLight.position.set(0.2, 0, 0);
      hiddenLight.castShadow = true;
      hiddenLight.userData = {shadow: {cast: true, mapSize: 1024}};
      hiddenParent.add(hiddenLight);
      r2.add(hiddenParent);

      const zeroLight = new THREE.PointLight(0xffffff, 0, 0);
      zeroLight.position.set(0.3, 0, 0);
      zeroLight.castShadow = true;
      zeroLight.userData = {shadow: {cast: true, mapSize: 700}};
      r2.add(zeroLight);

      const liveLight = new THREE.PointLight(0xffffff, 5, 0);
      liveLight.position.set(5, 0, 0);
      liveLight.userData = {shadow: {cast: true, mapSize: 2048}};
      r2.add(liveLight);
      r2.updateMatrixWorld(true);

      const appliedSizes = new Map<THREE.Light, number>();
      const v2: any = {
        ...mockView,
        maxLocalShadowLights: 1,
        sceneLightEntries: [],
        localShadowLights: [],
        lastLocalShadowCamPos: null,
        camera: {position: new THREE.Vector3(0, 0, 0)},
        resolveShadowMapSize: (base: number) => Math.min(base, 4096),
        applyShadowMapSize: (l: THREE.Light, sz: number) => { appliedSizes.set(l, sz); },
      };
      (ThreeJsView.prototype as any).collectSceneLights.call(v2, r2);
      assertEq(appliedSizes.get(hiddenLight), 1024, 'explicit mapSize 1024 preserved');
      assertEq(appliedSizes.get(zeroLight), 512, 'non-PoT mapSize 700 rounded to 512');
      assertEq(appliedSizes.get(liveLight), 2048, 'explicit mapSize 2048 preserved');
      (ThreeJsView.prototype as any).updateLocalShadowLights.call(v2, true);
      assertEq(hiddenLight.castShadow, false, 'hidden ancestor light excluded and castShadow=false');
      assertEq(zeroLight.castShadow, false, 'zero-intensity light excluded and castShadow=false');
      assertEq(liveLight.castShadow, true, 'live visible light selected despite farther distance');

      // When spare slots exist (cap > lit), dimmed-but-visible lights stay warm (castShadow=true)
      // with autoUpdate/needsUpdate=false so day/dusk transitions don't recompile shadow shaders,
      // while hidden lights stay false and cap overflow prefers already-active dimmed lights.
      v2.maxLocalShadowLights = 2;
      (ThreeJsView.prototype as any).updateLocalShadowLights.call(v2, true);
      assertEq(hiddenLight.castShadow, false, 'hidden ancestor light stays false with spare slot');
      assertEq(liveLight.castShadow, true, 'live light keeps slot when cap increases');
      assertEq(zeroLight.castShadow, true, 'dimmed visible light warms unused shadow slot');
      assertEq(zeroLight.shadow.autoUpdate, false, 'warm dimmed slot disables shadow.autoUpdate');
      assertEq(zeroLight.shadow.needsUpdate, false, 'warm dimmed slot does not dirty shadow.needsUpdate');

      // Dimming the last lit light keeps its slot & WebGL shadow map without invalidation thrash.
      let mapDisposed = 0;
      let v2Invalidations = 0;
      (liveLight.shadow as any).map = {dispose: () => mapDisposed++};
      v2.invalidateShadowMap = () => { v2Invalidations++; };
      liveLight.intensity = 0;
      (ThreeJsView.prototype as any).updateLocalShadowLights.call(v2, true);
      assertEq(liveLight.castShadow, true, 'dimmed light keeps castShadow=true when within cap');
      assertEq(mapDisposed, 0, 'dimmed light keeping warm slot does not dispose WebGL shadow map');
      assertEq(v2Invalidations, 0, 'keeping same active set does not invalidate shadow map');
      // Still camera with dimmed warm casters and no idle lit lights skips re-selection.
      (ThreeJsView.prototype as any).updateLocalShadowLights.call(v2, false);
      assertEq(v2Invalidations, 0, 'warm dimmed casters do not trigger per-frame re-selection');

      // When dimmed lights exceed cap, already-active casters are preserved before inactive ones.
      const extraDim = new THREE.PointLight(0xffffff, 0, 0);
      extraDim.position.set(0.1, 0, 0);
      extraDim.castShadow = false;
      v2.localShadowLights = [extraDim, zeroLight, liveLight];
      v2.maxLocalShadowLights = 2;
      (ThreeJsView.prototype as any).updateLocalShadowLights.call(v2, true);
      assertEq(extraDim.castShadow, false, 'inactive dimmed light does not evict warm active casters');
      assertEq(zeroLight.castShadow, true, 'active dimmed caster 1 stays warm');
      assertEq(liveLight.castShadow, true, 'active dimmed caster 2 stays warm');
    }

    // Local shadow light `normalBias` / `normal_bias` forwarding & clamping (parity with Android/iOS/Rust).
    {
      const r3 = new THREE.Group();
      const ptCamel = new THREE.PointLight(0xffffff, 5, 6.5);
      ptCamel.userData = {shadow: {cast: true, bias: -0.002, normalBias: 0.02}};
      const ptSnake = new THREE.SpotLight(0xffffff, 5, 0);
      ptSnake.userData = {shadow: {cast: true, normal_bias: 0.9}};
      const ptDefault = new THREE.PointLight(0xffffff, 5, 0);
      ptDefault.userData = {shadow: {cast: true, normalBias: 0}};
      const ptTiny = new THREE.PointLight(0xffffff, 5, 0.3);
      ptTiny.userData = {shadow: {cast: true}};
      r3.add(ptCamel, ptSnake, ptDefault, ptTiny);
      const v3: any = {
        ...mockView,
        sceneLightEntries: [],
        localShadowLights: [],
        resolveShadowMapSize: (base: number) => base,
        applyShadowMapSize: () => {},
      };
      (ThreeJsView.prototype as any).collectSceneLights.call(v3, r3);
      assertEq(ptCamel.shadow.bias, -0.002, 'local shadow bias forwarded');
      assertEq(ptCamel.shadow.normalBias, 0.02, 'local shadow normalBias forwarded');
      assertEq(ptCamel.shadow.camera.far, 6.5, 'PointLight shadow camera.far synced to light.distance');
      assertEq(ptSnake.shadow.normalBias, 0.2, 'local shadow normal_bias clamped to 0.2');
      assertEq(ptDefault.shadow.normalBias, 0, 'local shadow normalBias=0 leaves Three.js default');
      assertEq(ptDefault.shadow.camera.far, 500, 'unbounded PointLight keeps default shadow camera.far');
      assert(ptTiny.shadow.camera.far === 0.3 && ptTiny.shadow.camera.near < 0.3, 'tiny-range PointLight clamps shadow near < far');
    }

    // <three-live max-local-shadow-lights="2"> observedAttributes + attributeChangedCallback + property
    assert(
      ThreeLiveElement.observedAttributes.includes('max-local-shadow-lights'),
      'ThreeLiveElement observes max-local-shadow-lights',
    );
    const attrs = new Map<string, string>();
    let forwarded: number | null = null;
    const fakeEl: any = {
      getAttr: (k: string) => attrs.get(k) ?? null,
      setAttr: (k: string, v: string | null) => {
        const prev = attrs.get(k) ?? null;
        if (v === null) attrs.delete(k);
        else attrs.set(k, v);
        ThreeLiveElement.prototype.attributeChangedCallback.call(fakeEl, k, prev, v);
      },
      viewer: {
        setMaxLocalShadowLights: (n: number) => { forwarded = n; },
      },
    };
    const desc = Object.getOwnPropertyDescriptor(ThreeLiveElement.prototype, 'maxLocalShadowLights')!;
    assertEq(desc.get!.call(fakeEl), 4, 'default element maxLocalShadowLights is 4');
    desc.set!.call(fakeEl, 2);
    assertEq(attrs.get('max-local-shadow-lights'), '2', 'setter writes attribute "2"');
    assertEq(desc.get!.call(fakeEl), 2, 'getter reads 2');
    assertEq(forwarded, 2, 'attributeChangedCallback forwards 2 to viewer.setMaxLocalShadowLights');
    desc.set!.call(fakeEl, 99);
    assertEq(attrs.get('max-local-shadow-lights'), '16', 'setter clamps 99 -> "16"');
    assertEq(forwarded, 16, 'forwarded clamped 16');
    desc.set!.call(fakeEl, 0);
    assertEq(forwarded, 0, 'forwarded 0');
    console.log('   [PASS] Nearest-N local shadow selection, hysteresis, ThreeJsView & <three-live> attr');
  }

  // Defer local shadow swaps only while camera is moving (`isCameraMoving`),
  // never permanently freezing swaps during playing glTF/pointer/autoRotate animations.
  {
    const attrs = new Map<string, string>();
    const fakeContainer: any = {
      style: {},
      clientWidth: 320,
      clientHeight: 240,
      getAttribute: (k: string) => attrs.get(k) ?? null,
      hasAttribute: (k: string) => attrs.has(k),
      setAttribute: (k: string, v: string) => { attrs.set(k, String(v)); },
      removeAttribute: (k: string) => { attrs.delete(k); },
      addEventListener: () => {},
      removeEventListener: () => {},
      querySelector: () => null,
      prepend: () => {},
      dispatchEvent: () => true,
      getBoundingClientRect: () => ({left: 0, top: 0, width: 320, height: 240}),
    };
    const fakeCanvas: any = {
      width: 320,
      height: 240,
      clientWidth: 320,
      clientHeight: 240,
      style: {cssText: ''},
      getContext: () => null,
      addEventListener: () => {},
      removeEventListener: () => {},
      getBoundingClientRect: () => ({left: 0, top: 0, width: 320, height: 240}),
    };
    const view = new ThreeJsView(fakeContainer, fakeCanvas, {
      shadowIntensity: 1,
      backendFactory: (canvas: HTMLCanvasElement) => {
        const renderer = createHeadlessFallbackRenderer(canvas, null);
        return {
          renderer,
          ready: Promise.resolve(),
          backendType: 'webgl2' as const,
        };
      },
    } as any);
    try {
      view.setMaxLocalShadowLights(1);
      const roomRoot = new THREE.Group();
      const lightA = new THREE.PointLight(0xffffff, 10, 0);
      lightA.position.set(0, 1, 0);
      lightA.userData = {shadow: {cast: true}};
      const lightB = new THREE.PointLight(0xffffff, 10, 0);
      lightB.position.set(20, 1, 0);
      lightB.userData = {shadow: {cast: true}};
      roomRoot.add(lightA, lightB);
      view.scene.add(roomRoot);
      roomRoot.updateMatrixWorld(true);
      (view as any).collectSceneLights(roomRoot);

      // Start at Room A (x=0).
      (view as any).customTarget = [0, 1, 0];
      view.setCamera(0, 90, 2);
      view.jumpCameraToGoal();
      view.render();
      assertEq(lightA.castShadow, true, 'initial render at Room A enables lightA');
      assertEq(lightB.castShadow, false, 'initial render at Room A keeps lightB off');
      assert((view as any).lastLocalShadowCamPos !== null, 'initial render caches lastLocalShadowCamPos');

      // Start a real looping glTF mixer animation so syncPlay keeps playingAnimation === true
      // across stepFrame(), keeping isCurrentlyInteracting() & shouldContinueLoop() permanently true.
      const animMixer = new THREE.AnimationMixer(roomRoot);
      const track = new THREE.VectorKeyframeTrack('.position', [0, 1], [0, 0, 0, 0, 1, 0]);
      const clip = new THREE.AnimationClip('idle', 1, [track]);
      const action = animMixer.clipAction(clip);
      action.setLoop(THREE.LoopRepeat, Infinity);
      action.play();
      (view as any).mixer = animMixer;
      (view as any).activeAction = action;
      (view as any).playingAnimation = true;
      assertEq((view as any).isCurrentlyInteracting(), true, 'glTF animation keeps isCurrentlyInteracting() true');
      assertEq(view.shouldContinueLoop(), true, 'glTF animation keeps shouldContinueLoop() true');

      // Move camera to Room B (x=20) while dragging -> swap is deferred until camera settles.
      (view as any).dragging = true;
      (view as any).customTarget = [20, 1, 0];
      view.setCamera(0, 90, 2);
      view.jumpCameraToGoal();
      view.render();
      assertEq(lightA.castShadow, true, 'mid-drag render defers swap away from lightA');
      assertEq(lightB.castShadow, false, 'mid-drag render defers enabling lightB');

      // Release drag, but keep orbit damping in flight (targetTheta !== currTheta) -> still deferred.
      (view as any).dragging = false;
      view.setCamera(45, 90, 2);
      view.render();
      assertEq(lightA.castShadow, true, 'mid-damping render defers swap away from lightA');
      assertEq(lightB.castShadow, false, 'mid-damping render defers enabling lightB');

      // Settle damping at Room B while glTF animation keeps playing -> MUST swap to lightB!
      view.jumpCameraToGoal();
      view.stepFrame(0.016);
      assertEq((view as any).playingAnimation, true, 'glTF animation remains playing after stepFrame');
      assertEq(view.shouldContinueLoop(), true, 'glTF animation keeps shouldContinueLoop() true after stepFrame');
      assertEq(lightA.castShadow, false, 'settled render during glTF animation turns lightA off');
      assertEq(lightB.castShadow, true, 'settled render during glTF animation swaps to lightB');

      // Walkthrough standing stationary on static floor during glTF animation must NOT freeze swaps.
      const floorMesh = new THREE.Mesh(
        new THREE.BoxGeometry(100, 0.2, 100),
        new THREE.MeshBasicMaterial(),
      );
      floorMesh.position.set(0, 0, 0);
      view.scene.add(floorMesh);
      floorMesh.updateMatrixWorld(true);
      const reg = getSharedRegistry();
      const wtHost: any = {
        viewer: view,
        getAttribute: (k: string) => (k === 'navigation' ? 'walkthrough' : null),
        hasAttribute: (k: string) => k === 'navigation',
      };
      const hadWt = reg.plugins.includes(walkthroughPlugin);
      if (!hadWt) reg.plugins.push(walkthroughPlugin);
      try {
        walkthroughPlugin.onElementConnected!(wtHost);
        const ctrl = wtHost.walkthroughController;
        ctrl.footPos = [0, 0, 0];
        ctrl.initializedPose = true;
        ctrl.grounded = true;
        ctrl.needsSettleStep = false;
        ctrl.verticalSettling = false;
        ctrl.standingMesh = floorMesh;
        ctrl.standingLocalFoot = [0, 0, 0];
        // One step settles pose & confirms stationary floor keeps needsContinuousFrame=true, isInteracting=false.
        view.stepFrame(0.016);
        assertEq(walkthroughPlugin.needsContinuousFrame!(view), true, 'stationary walkthrough on animated scene ticks for platform carry');
        assertEq(walkthroughPlugin.isInteracting!(view), false, 'stationary walkthrough does not report isInteracting=true');
        assertEq(lightA.castShadow, true, 'stationary walkthrough during glTF animation swaps back to lightA');
        assertEq(lightB.castShadow, false, 'stationary walkthrough during glTF animation turns lightB off');
      } finally {
        walkthroughPlugin.onElementDisconnected?.(wtHost);
        view.scene.remove(floorMesh);
        if (!hadWt) {
          const idx = reg.plugins.indexOf(walkthroughPlugin);
          if (idx >= 0) reg.plugins.splice(idx, 1);
        }
      }

      // Same check with pointerAnimPlayer + playingAnimation (without mixer) when moving back to Room B.
      (view as any).mixer = null;
      (view as any).activeAction = null;
      (view as any).pointerAnimPlayer = {getClip: () => ({duration: 2}), apply: () => {}};
      (view as any).playingAnimation = true;
      (view as any).customTarget = [20, 1, 0];
      view.setCamera(0, 90, 2);
      view.jumpCameraToGoal();
      view.stepFrame(0.016);
      assertEq((view as any).playingAnimation, true, 'pointer animation remains playing after stepFrame');
      assertEq(lightA.castShadow, false, 'settled render during pointer animation turns lightA off');
      assertEq(lightB.castShadow, true, 'settled render during pointer animation swaps back to lightB');
    } finally {
      view.dispose();
    }
    console.log('   [PASS] Animated scenes swap local shadow lights once camera settles');
  }

  console.log('=== All P4-lite Tests Passed ===');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
