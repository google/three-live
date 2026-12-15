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

import THREE, {
  BoxGeometry,
  DataTexture,
  DirectionalLight,
  Mesh,
  MeshMatcapMaterial,
  MeshNormalMaterial,
  MeshStandardMaterial,
  MeshToonMaterial,
  RectAreaLight,
  Scene,
  SphereGeometry,
} from '../src/three-author';
import {parseGLB} from '../src/glb-utils';
import {
  auditSceneForLowering,
  generateUSDA,
  getLastConversionDiagnostics,
  sceneToGLB,
} from '../src/three-convert';
import {validateTslGraph} from '../src/tsl/ir';
import {patchThreeMaterialShaderWithTsl} from '../src/tsl/glsl';
import {
  buildNormalMaterialTslGraph,
  buildToonMaterialTslGraph,
} from '../src/tsl/presets';
import {resetCompilerState} from '../src/compiler-state';
import {configureSecurityLimits} from '../src/security-limits';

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

/**
 * Minimal structurally valid KHR_texture_basisu KTX2 container (ETC1S /
 * BasisLZ, 1 mip level, 2D). `opts` overrides header fields for negative tests.
 */
function makeFakeKtx2Bytes(
  width: number,
  height: number,
  extraLen = 0,
  opts: {vkFormat?: number; faceCount?: number; colorModel?: number; scheme?: number} = {},
): Uint8Array {
  const levelIndexLen = 24;
  const dfdOff = 80 + levelIndexLen;
  const dfdLen = 44;
  const dataOff = dfdOff + dfdLen;
  const buf = new Uint8Array(dataOff + extraLen);
  const magic = [0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let i = 0; i < 12; i++) buf[i] = magic[i]!;
  const dv = new DataView(buf.buffer);
  dv.setUint32(12, opts.vkFormat ?? 0, true); // VK_FORMAT_UNDEFINED
  dv.setUint32(16, 1, true); // typeSize
  dv.setUint32(20, width, true);
  dv.setUint32(24, height, true);
  dv.setUint32(36, opts.faceCount ?? 1, true);
  dv.setUint32(40, 1, true); // levelCount
  dv.setUint32(44, opts.scheme ?? 1, true); // BasisLZ
  dv.setUint32(48, dfdOff, true);
  dv.setUint32(52, dfdLen, true);
  dv.setUint32(80, dataOff, true); // level 0 byteOffset (low 32 bits)
  dv.setUint32(88, extraLen, true); // level 0 byteLength (low 32 bits)
  dv.setUint32(dfdOff, dfdLen, true); // dfdTotalSize
  dv.setUint32(dfdOff + 8, 2 | (40 << 16), true); // version 2, block size 40
  buf[dfdOff + 12] = opts.colorModel ?? 163; // KHR_DF_MODEL_ETC1S
  return buf;
}

console.log('=== Testing Phase C4: Non-PBR Materials, RectAreaLight, & KTX2 ===');

// 1. Direct preset builder TSL validation
{
  const normRes = validateTslGraph(buildNormalMaterialTslGraph());
  assert(normRes.ok, 'buildNormalMaterialTslGraph passes validateTslGraph');
  const toonRes = validateTslGraph(buildToonMaterialTslGraph([0.2, 0.6, 0.9], [0.2, 0.5, 0.8, 1.0], [1, 2, 1]));
  assert(toonRes.ok, 'buildToonMaterialTslGraph passes validateTslGraph');
}

// 2. MeshNormalMaterial & MeshToonMaterial lowering + portable COLOR_0 fallback + Matcap TL113
{
  resetCompilerState();
  const scene = new Scene();
  const keyLight = new DirectionalLight(0xffffff, 1.5);
  keyLight.position.set(1, 2, 1);
  scene.add(keyLight);

  const normalMesh = new Mesh(new SphereGeometry(0.5, 8, 8), new MeshNormalMaterial());
  normalMesh.name = 'NormalSphere';
  scene.add(normalMesh);

  const gradData = new Uint8Array(4 * 4).fill(128);
  const gradTex = new DataTexture(gradData, 4, 1);
  const toonMat = new MeshToonMaterial({color: 0x3399ff, gradientMap: gradTex});
  const toonMesh = new Mesh(new BoxGeometry(1, 1, 1), toonMat);
  toonMesh.name = 'ToonBox';
  scene.add(toonMesh);

  const matcapMesh = new Mesh(new BoxGeometry(0.5, 0.5, 0.5), new MeshMatcapMaterial());
  matcapMesh.name = 'MatcapBox';
  scene.add(matcapMesh);

  const diags = auditSceneForLowering(scene);
  assert(
    diags.some((d) => d.code === 'TL113' && d.symbol === 'MeshNormalMaterial'),
    'MeshNormalMaterial emits a TL113 approximation note (view-space normals are not representable)',
  );
  assert(
    diags.some((d) => d.code === 'TL113' && d.symbol === 'MeshToonMaterial'),
    'MeshToonMaterial always emits a TL113 approximation note',
  );
  assert(
    diags.some((d) => d.code === 'TL113' && d.symbol === 'MeshMatcapMaterial'),
    'MeshMatcapMaterial still emits TL113 warning',
  );

  const glb = sceneToGLB(scene);
  const {gltf} = parseGLB(glb);
  assert(
    gltf.extensionsUsed?.includes('KHR_materials_unlit'),
    'MeshNormalMaterial adds KHR_materials_unlit to extensionsUsed',
  );

  // NormalSphere material has extras.tsl + KHR_materials_unlit + portable COLOR_0 on primitive
  const normPrim = gltf.meshes[0].primitives[0];
  const normMat = gltf.materials[normPrim.material];
  assert(Boolean(normMat.extras?.tsl), 'MeshNormalMaterial emits extras.tsl graph');
  assert(validateTslGraph(normMat.extras.tsl).ok, 'Exported MeshNormalMaterial extras.tsl is valid');
  assert(
    Boolean(normMat.extensions?.KHR_materials_unlit),
    'MeshNormalMaterial sets KHR_materials_unlit',
  );
  assert(
    typeof normPrim.attributes.COLOR_0 === 'number',
    'Portable mode bakes object-space normal RGB into COLOR_0 for MeshNormalMaterial',
  );

  // ToonBox material has extras.tsl (4 bands from gradientMap width=4) + roughness 1, metalness 0
  const toonPrim = gltf.meshes[1].primitives[0];
  const toonMatGltf = gltf.materials[toonPrim.material];
  assert(Boolean(toonMatGltf.extras?.tsl), 'MeshToonMaterial emits extras.tsl graph');
  assert(validateTslGraph(toonMatGltf.extras.tsl).ok, 'Exported MeshToonMaterial extras.tsl is valid');
  assert(
    toonMatGltf.pbrMetallicRoughness.roughnessFactor === 1 &&
      toonMatGltf.pbrMetallicRoughness.metallicFactor === 0 &&
      toonMatGltf.pbrMetallicRoughness.metalnessFactor === undefined,
    'MeshToonMaterial PBR fallback uses roughness=1.0, metalness=0.0',
  );
  // Uniform 128/255 gradientMap: every band is the same texel value.
  const gradConst = toonMatGltf.extras.tsl.nodes.find(
    (n: any) => n.op === 'const' && n.type === 'float' && Math.abs((n.value?.[0] ?? 0) - 128 / 255) < 1e-4,
  );
  assert(Boolean(gradConst), 'MeshToonMaterial samples the real gradientMap texel values');

  // Portability 'three-live' skips portable COLOR_0 normal bake
  const glbNative = sceneToGLB(scene, {portability: 'three-live'});
  const {gltf: gltfNative} = parseGLB(glbNative);
  assert(
    gltfNative.meshes[0].primitives[0].attributes.COLOR_0 === undefined,
    "portability: 'three-live' skips portable COLOR_0 normal bake",
  );
}

// 3. RectAreaLight -> KHR_lights_punctual spot + optional emitPanel + native USD RectLight
{
  resetCompilerState();
  const scene = new Scene();
  scene.add(new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial()));
  const rect = new RectAreaLight(0xffddaa, 2.0, 4.0, 2.0);
  rect.name = 'StudioSoftbox';
  rect.position.set(0, 3, 2);
  rect.lookAt(0, 0, 0);
  rect.userData.emitPanel = true;
  scene.add(rect);

  const diags = auditSceneForLowering(scene);
  assert(
    diags.some((d) => d.code === 'TL114' && d.symbol === 'RectAreaLight'),
    'RectAreaLight emits soft TL114 approximation note',
  );

  const glb = sceneToGLB(scene);
  const {gltf} = parseGLB(glb);
  const khrLights = gltf.extensions?.KHR_lights_punctual?.lights;
  assert(Array.isArray(khrLights) && khrLights.length === 1, 'RectAreaLight emits KHR_lights_punctual light');
  const rl = khrLights[0];
  assert(rl.type === 'spot', 'RectAreaLight lowers to KHR_lights_punctual spot');
  // Three.js: RectAreaLight.power = L*w*h*PI, SpotLight.power = PI*I => I = L*w*h.
  const expectedFlux = 2.0 * 4.0 * 2.0;
  assert(
    Math.abs(rl.intensity - expectedFlux) < 1e-3,
    `RectAreaLight flux-matched intensity = ${expectedFlux.toFixed(3)} (got ${rl.intensity})`,
  );
  assert(rl.extras?.rectAreaLight?.luminance === 2.0, 'RectAreaLight stores the original luminance');
  assert(
    Math.abs(rl.spot.innerConeAngle - 0.25 * Math.PI) < 1e-4 &&
      Math.abs(rl.spot.outerConeAngle - 0.48 * Math.PI) < 1e-4,
    'RectAreaLight spot cone angles are 0.25*PI / 0.48*PI',
  );
  assert(
    rl.extras?.rectAreaLight?.width === 4.0 && rl.extras?.rectAreaLight?.height === 2.0,
    'RectAreaLight preserves extras.rectAreaLight {width, height}',
  );
  const softboxNode = gltf.nodes.find((n: any) => n.name === 'StudioSoftbox');
  assert(
    typeof softboxNode?.mesh === 'number',
    'userData.emitPanel = true attaches emissive panel mesh to RectAreaLight node',
  );

  // USDZ emits native def RectLight with recovered per-area intensity & width/height
  const usda = generateUSDA(glb);
  assert(usda.includes('def RectLight "StudioSoftbox"'), 'USDZ emits native def RectLight');
  assert(usda.includes('float inputs:width = 4.0'), 'USDZ RectLight sets inputs:width');
  assert(usda.includes('float inputs:height = 2.0'), 'USDZ RectLight sets inputs:height');
  assert(usda.includes('float inputs:intensity = 2.0'), 'USDZ RectLight recovers per-area radiance intensity');
}

// 4. KTX2 CompressedTexture pass-through + PNG fallback + cap enforcement + USDZ fallback warning
{
  resetCompilerState();
  const scene = new Scene();
  const ktxBytes = makeFakeKtx2Bytes(128, 64, 32);
  const compTex: any = new THREE.CompressedTexture([], 128, 64);
  compTex.userData = {
    ktx2Bytes: ktxBytes,
    fallbackRgba: {
      width: 2,
      height: 2,
      data: new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255]),
    },
  };
  const mat = new MeshStandardMaterial({map: compTex});
  scene.add(new Mesh(new BoxGeometry(1, 1, 1), mat));

  const diags = auditSceneForLowering(scene);
  assert(
    !diags.some((d) => d.symbol === 'CompressedTexture'),
    'Valid KTX2 CompressedTexture skips TL114 warning',
  );

  const glb = sceneToGLB(scene);
  const {gltf} = parseGLB(glb);
  assert(
    gltf.extensionsUsed?.includes('KHR_texture_basisu'),
    'KTX2 adds KHR_texture_basisu to extensionsUsed',
  );
  assert(
    !(gltf.extensionsRequired || []).includes('KHR_texture_basisu'),
    'KTX2 with a fallback keeps KHR_texture_basisu out of extensionsRequired',
  );
  const tex0 = gltf.textures[0];
  assert(
    typeof tex0.extensions?.KHR_texture_basisu?.source === 'number',
    'Texture declares KHR_texture_basisu.source',
  );
  assert(typeof tex0.source === 'number', 'Texture populates standard PNG fallback source');
  const ktxImg = gltf.images[tex0.extensions.KHR_texture_basisu.source];
  assert(ktxImg.mimeType === 'image/ktx2', 'KTX2 image has mimeType image/ktx2');
  assert(
    gltf.bufferViews[ktxImg.bufferView].target === undefined,
    'KTX2 image bufferView omits target per glTF 2.0 §5.11',
  );

  // KTX2 without fallback PNG emits USDZ TL114 diagnostic during generateUSDA
  const sceneNoFb = new Scene();
  const compNoFb: any = new THREE.CompressedTexture([], 64, 64);
  compNoFb.userData = {ktx2Bytes: makeFakeKtx2Bytes(64, 64, 16)};
  sceneNoFb.add(new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial({map: compNoFb})));
  const glbNoFb = sceneToGLB(sceneNoFb);
  const gltfNoFb = parseGLB(glbNoFb, {skipRequiredDecoderCheck: true}).gltf;
  assert(
    (gltfNoFb.extensionsRequired || []).includes('KHR_texture_basisu') &&
      gltfNoFb.textures[0].source === undefined,
    'KTX2 without a fallback lists KHR_texture_basisu in extensionsRequired (PARITY-10)',
  );
  assert(
    auditSceneForLowering(sceneNoFb).some(
      (d) => d.code === 'TL114' && d.symbol === 'KHR_texture_basisu.required',
    ),
    'KTX2 without a fallback emits a glTF TL114 extensionsRequired note',
  );
  generateUSDA(glbNoFb);
  assert(
    getLastConversionDiagnostics().some((d) => d.symbol === 'KHR_texture_basisu'),
    'KTX2 without PNG fallback emits TL114 diagnostic during USDZ conversion',
  );

  // Oversized KTX2 dimensions rejected
  const sceneBigDim = new Scene();
  const compBigDim: any = new THREE.CompressedTexture([], 8192, 8192);
  compBigDim.userData = {ktx2Bytes: makeFakeKtx2Bytes(8192, 8192, 16)};
  sceneBigDim.add(new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial({map: compBigDim})));
  const bigDimGltf = parseGLB(sceneToGLB(sceneBigDim)).gltf;
  assert(
    !(bigDimGltf.textures?.length) &&
      getLastConversionDiagnostics().some(
        (d) => d.code === 'TL114' && d.symbol === 'KTX2' && d.message.includes('SECURITY_3D_MAX_TEXTURE_DIMENSION'),
      ),
    'KTX2 exceeding maxTextureDimension is skipped with TL114 instead of aborting (SHADE-24)',
  );

  // Oversized KTX2 byte length rejected
  configureSecurityLimits({maxKtx2TextureBytes: 128});
  const sceneBigBytes = new Scene();
  const compBigBytes: any = new THREE.CompressedTexture([], 64, 64);
  compBigBytes.userData = {ktx2Bytes: makeFakeKtx2Bytes(64, 64, 200)};
  sceneBigBytes.add(new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial({map: compBigBytes})));
  const bigBytesGltf = parseGLB(sceneToGLB(sceneBigBytes)).gltf;
  const bigBytesDiag = getLastConversionDiagnostics().some(
    (d) => d.code === 'TL114' && d.symbol === 'KTX2' && d.message.includes('maxKtx2TextureBytes'),
  );
  configureSecurityLimits(undefined);
  assert(
    !(bigBytesGltf.textures?.length) && bigBytesDiag,
    'KTX2 exceeding maxKtx2TextureBytes is skipped with TL114 instead of aborting (SHADE-24)',
  );

  // FallbackDataUri security checks (null byte rejection)
  const sceneBadFb = new Scene();
  const compBadFb: any = new THREE.CompressedTexture([], 64, 64);
  compBadFb.userData = {
    ktx2Bytes: makeFakeKtx2Bytes(64, 64, 16),
    fallbackDataUri: 'data:image/png;base64,AAAA\0BBBB',
  };
  sceneBadFb.add(new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial({map: compBadFb})));
  let threwNullFb = false;
  try {
    sceneToGLB(sceneBadFb);
  } catch (e) {
    threwNullFb = String(e).includes('null byte');
  }
  assert(threwNullFb, 'KTX2 fallbackDataUri with null byte is rejected');

  // RedFormat 1-channel gradientMap does NOT emit false-positive multi-color TL113
  const sceneRedGrad = new Scene();
  const redGrad = new DataTexture(new Uint8Array([0, 64, 128, 192, 255]), 5, 1, THREE.RedFormat);
  sceneRedGrad.add(
    new Mesh(new BoxGeometry(1, 1, 1), new MeshToonMaterial({color: 0xff6600, gradientMap: redGrad})),
  );
  assert(
    !auditSceneForLowering(sceneRedGrad).some(
      (d) => d.symbol === 'MeshToonMaterial' && d.message.includes('multi-color'),
    ),
    '1-channel RedFormat gradientMap does not trigger a false-positive multi-color TL113 note',
  );

  // WebGL2 TSL shader patching on MeshBasicMaterial (guarded beginnormal_vertex) avoids undeclared objectNormal & double COLOR_0 multiply
  const normVal = validateTslGraph(buildNormalMaterialTslGraph());
  if (normVal.ok) {
    const basicShader = {
      uniforms: {},
      vertexShader:
        'void main() {\n#if defined ( USE_ENVMAP ) || defined ( USE_SKINNING )\n#include <beginnormal_vertex>\n#endif\n#include <begin_vertex>\n#include <project_vertex>\n}',
      fragmentShader: 'void main() {\n#include <color_fragment>\n}',
    };
    patchThreeMaterialShaderWithTsl(basicShader, normVal.graph, 'NormalBasicTest');
    assert(
      basicShader.vertexShader.includes('vec3 _tslObjN = normal;') &&
        basicShader.vertexShader.includes('vTslLN = _tslObjN;') &&
        !basicShader.vertexShader.includes('mat3(_tslWM) * objectNormal'),
      'WebGL2 TSL patch guards objectNormal on MeshBasicMaterial shaders (KHR_materials_unlit)',
    );
    assert(
      !basicShader.fragmentShader.includes('* vTslVC.rgb'),
      'WebGL2 TSL outputs.color does not double-multiply with portable COLOR_0',
    );
  }
}

console.log(`\nPhase C4 tests: ${passed} passed, ${failed} failed.`);
if (failed > 0) process.exit(1);
