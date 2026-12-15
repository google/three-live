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

import {applyTextureTransform, textureTransformOf} from '../src/accessor';
import {
  getRafCallback,
  resetCompilerState,
} from '../src/compiler-state';
import {createHeadlessThreeNamespace} from '../src/three-sandbox-wrappers';
import THREE, {
  BoxGeometry,
  BufferGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  DataTexture,
  DirectionalLight,
  Float32BufferAttribute,
  Group,
  InstancedMesh,
  Mesh,
  MeshStandardMaterial,
  Scene,
  SphereGeometry,
} from '../src/three-author';
import {registerPlugin} from '../src/plugin';
import {cadPlugin} from '../src/plugins/cad';
import {parseGLB} from '../src/glb-utils';
import {
  buildUSDZZip,
  calculateCRC32,
  detectAnimateTakesDt,
  generateUSDA,
  generateUSDZ,
  glbToUSDZ,
  sanitizeUsdStringLiteral,
  sceneToCanvas3D,
  sceneToGLB,
  sceneToUSDZ,
} from '../src/three-convert';

let passed = 0;
let failed = 0;

function assert(condition: boolean, testName: string) {
  if (condition) {
    console.log(`   ✅ [PASS] ${testName}`);
    passed++;
  } else {
    console.error(`   ❌ [FAIL] ${testName}`);
    failed++;
  }
}

function verifyUSDZAlignment(usdzBytes: Uint8Array, label: string): boolean {
  const dv = new DataView(
    usdzBytes.buffer,
    usdzBytes.byteOffset,
    usdzBytes.byteLength,
  );
  let offset = 0;
  let entryCount = 0;

  while (offset < usdzBytes.byteLength) {
    const sig = dv.getUint32(offset, true);
    if (sig === 0x04034b50) {
      // Local file header
      entryCount++;
      const fnLen = dv.getUint16(offset + 26, true);
      const extraLen = dv.getUint16(offset + 28, true);
      const compressedSize = dv.getUint32(offset + 18, true);
      const payloadOffset = offset + 30 + fnLen + extraLen;

      if (payloadOffset % 64 !== 0) {
        console.error(
          `      ❌ Alignment failure in ${label}: payload offset ${payloadOffset} is not a multiple of 64 (remainder: ${payloadOffset % 64})`,
        );
        return false;
      }
      offset = payloadOffset + compressedSize;
    } else if (sig === 0x02014b50 || sig === 0x06054b50) {
      // Central directory or EOCD reached
      break;
    } else {
      offset++;
    }
  }

  return entryCount > 0;
}

async function runTests() {
  console.log('🔄 Running three-convert Universal 3D Transcoding Tests...\n');

  // -------------------------------------------------------------------------
  // 1. In-Memory Canvas3D Serialization
  // -------------------------------------------------------------------------
  const scene = new Scene();
  const boxMesh = new Mesh(
    new BoxGeometry(1, 1, 1),
    new MeshStandardMaterial({
      color: new Color(0xff0000),
      roughness: 0.2,
      metalness: 0.8,
    }),
  );
  boxMesh.name = 'RedBox';
  scene.add(boxMesh);

  const light = new DirectionalLight(0xffffff, 2.0);
  light.position.set(5, 10, 5);
  scene.add(light);

  const canvas3d = sceneToCanvas3D(scene);
  assert(!!canvas3d.gltf, 'sceneToCanvas3D produces glTF document');
  assert(
    canvas3d.bin instanceof ArrayBuffer,
    'sceneToCanvas3D produces BIN ArrayBuffer',
  );
  assert(
    canvas3d.gltf.meshes.length >= 1,
    'sceneToCanvas3D registers mesh primitive',
  );
  assert(
    canvas3d.lights.length >= 1,
    'sceneToCanvas3D preserves dynamic lights',
  );

  // -------------------------------------------------------------------------
  // 2. Binary GLB Serialization
  // -------------------------------------------------------------------------
  const glb = sceneToGLB(scene);
  assert(glb instanceof Uint8Array, 'sceneToGLB returns Uint8Array');
  assert(glb.byteLength > 100, 'sceneToGLB produces non-trivial binary');

  const glbDv = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  const glbMagic = glbDv.getUint32(0, true);
  const glbVersion = glbDv.getUint32(4, true);
  const glbTotalLength = glbDv.getUint32(8, true);
  assert(glbMagic === 0x46546c67, 'GLB magic matches "glTF" (0x46546c67)');
  assert(glbVersion === 2, 'GLB version is 2');
  assert(
    glbTotalLength === glb.byteLength,
    'GLB header length matches actual byte length',
  );

  // -------------------------------------------------------------------------
  // 3. Direct Scene to USDZ Compilation (Single Pass, Zero-Intermediate)
  // -------------------------------------------------------------------------
  const sceneUSDZ = sceneToUSDZ(scene);
  assert(sceneUSDZ instanceof Uint8Array, 'sceneToUSDZ returns Uint8Array');
  assert(sceneUSDZ.byteLength > 200, 'sceneToUSDZ output is non-empty');
  assert(
    verifyUSDZAlignment(sceneUSDZ, 'sceneToUSDZ'),
    'sceneToUSDZ complies strictly with Apple 64-byte payload offset alignment',
  );

  // -------------------------------------------------------------------------
  // 4. Binary GLB to USDZ Transcoding
  // -------------------------------------------------------------------------
  const glbUSDZ = glbToUSDZ(glb);
  assert(glbUSDZ instanceof Uint8Array, 'glbToUSDZ returns Uint8Array');
  assert(glbUSDZ.byteLength > 200, 'glbToUSDZ output is non-empty');
  assert(
    verifyUSDZAlignment(glbUSDZ, 'glbToUSDZ'),
    'glbToUSDZ complies strictly with Apple 64-byte payload offset alignment',
  );

  // -------------------------------------------------------------------------
  // 5. Polymorphic generateUSDZ API
  // -------------------------------------------------------------------------
  const usdzFromScene = generateUSDZ(scene);
  const usdzFromGLB = generateUSDZ(glb);
  const usdzFromCanvas3D = generateUSDZ(canvas3d);
  assert(usdzFromScene.byteLength > 0, 'generateUSDZ(Scene) succeeds');
  assert(usdzFromGLB.byteLength > 0, 'generateUSDZ(GLB Uint8Array) succeeds');
  assert(usdzFromCanvas3D.byteLength > 0, 'generateUSDZ(GLBData) succeeds');

  // -------------------------------------------------------------------------
  // 6. Scene Instance Convenience Methods
  // -------------------------------------------------------------------------
  const sceneMethodCanvas3D = scene.toCanvas3D();
  const sceneMethodGLB = scene.toGLB();
  const sceneMethodUSDZ = scene.toUSDZ();
  assert(sceneMethodCanvas3D.bin.byteLength > 0, 'scene.toCanvas3D() works');
  assert(
    sceneMethodGLB.byteLength === glb.byteLength,
    'scene.toGLB() matches sceneToGLB',
  );
  assert(
    verifyUSDZAlignment(sceneMethodUSDZ, 'scene.toUSDZ()'),
    'scene.toUSDZ() returns 64-byte aligned package',
  );

  // -------------------------------------------------------------------------
  // 7. Nested Hierarchy & Transform Baking in USDZ
  // -------------------------------------------------------------------------
  const hierarchyScene = new Scene();
  const parentGroup = new Group();
  parentGroup.position.set(10, 0, 0);
  parentGroup.scale.set(2, 2, 2);

  const childSphere = new Mesh(
    new SphereGeometry(0.5, 8, 8),
    new MeshStandardMaterial({color: new Color(0x00ff00)}),
  );
  childSphere.position.set(0, 5, 0);
  parentGroup.add(childSphere);
  hierarchyScene.add(parentGroup);

  const hierarchyUSDZ = sceneToUSDZ(hierarchyScene);
  assert(
    verifyUSDZAlignment(hierarchyUSDZ, 'hierarchyUSDZ'),
    'Hierarchical scene compiles to 64-byte aligned USDZ',
  );

  const usdaText = generateUSDA(hierarchyScene);
  assert(
    usdaText.includes('#usda 1.0'),
    'USDA contains standard "#usda 1.0" header',
  );
  assert(usdaText.includes('def Xform "Root"'), 'USDA defines Root Xform');
  assert(
    usdaText.includes('UsdPreviewSurface'),
    'USDA defines UsdPreviewSurface material',
  );
  assert(
    usdaText.includes('point3f[] points'),
    'USDA contains point definitions',
  );

  // -------------------------------------------------------------------------
  // 8. Custom buildUSDZZip Multi-file Alignment
  // -------------------------------------------------------------------------
  const file1 = new TextEncoder().encode('File 1 sample payload');
  const file2 = new TextEncoder().encode(
    'File 2 longer sample payload for alignment test',
  );
  const multiZip = buildUSDZZip([
    {filename: 'model.usda', data: file1},
    {filename: 'texture.png', data: file2},
  ]);
  assert(
    verifyUSDZAlignment(multiZip, 'multi-file buildUSDZZip'),
    'Multi-file archive maintains 64-byte alignment for all member entries',
  );

  // -------------------------------------------------------------------------
  // 9. CRC32 Integrity
  // -------------------------------------------------------------------------
  const testBytes = new TextEncoder().encode('123456789');
  const crc = calculateCRC32(testBytes);
  // -------------------------------------------------------------------------
  // 10. Physical PBR Material Transcoding (GLB Extensions & UsdPreviewSurface)
  // -------------------------------------------------------------------------
  const luxuryScene = new Scene();
  const glassMat = new MeshStandardMaterial({
    color: new Color(0xffffff),
    roughness: 0.05,
    metalness: 0.0,
    clearcoat: 0.9,
    clearcoatRoughness: 0.1,
    transmission: 0.95,
    ior: 1.52,
    thickness: 0.8,
    emissive: new Color(0.1, 0.2, 0.3),
    emissiveIntensity: 2.0,
  });
  const glassMesh = new Mesh(new SphereGeometry(1, 8, 8), glassMat);
  luxuryScene.add(glassMesh);

  const luxuryCanvas = sceneToCanvas3D(luxuryScene);
  const gltfMat = luxuryCanvas.gltf.materials[0];
  assert(
    gltfMat?.extensions?.KHR_materials_clearcoat?.clearcoatFactor === 0.9,
    'sceneToCanvas3D emits KHR_materials_clearcoat extension',
  );
  assert(
    gltfMat?.extensions?.KHR_materials_transmission?.transmissionFactor ===
      0.95,
    'sceneToCanvas3D emits KHR_materials_transmission extension',
  );
  assert(
    gltfMat?.extensions?.KHR_materials_ior?.ior === 1.52,
    'sceneToCanvas3D emits KHR_materials_ior extension',
  );
  assert(
    gltfMat?.extensions?.KHR_materials_volume?.thicknessFactor === 0.8,
    'sceneToCanvas3D emits KHR_materials_volume extension',
  );

  const luxuryUSDA = generateUSDA(luxuryScene);
  assert(
    luxuryUSDA.includes('float inputs:clearcoat = 0.9'),
    'USDA emits UsdPreviewSurface inputs:clearcoat',
  );
  assert(
    luxuryUSDA.includes('float inputs:ior = 1.52'),
    'USDA emits UsdPreviewSurface inputs:ior',
  );
  assert(
    luxuryUSDA.includes('float inputs:opacity = 0.05'),
    'USDA derives UsdPreviewSurface inputs:opacity from transmission (1 - 0.95 = 0.05)',
  );

  // -------------------------------------------------------------------------
  // 11. P1-5 (WEB-11): USDA String Literal Sanitization for userData.xr
  // -------------------------------------------------------------------------
  const escapedLiteral = sanitizeUsdStringLiteral(
    'free"\n}\ndef Xform "Injected" {\n\\payload',
  );
  assert(
    !escapedLiteral.includes('\n') &&
      escapedLiteral.includes('\\"') &&
      escapedLiteral.includes('\\\\'),
    'sanitizeUsdStringLiteral escapes quotes/backslashes and strips newlines',
  );

  const injectionScene = new Scene();
  const injectedMesh = new Mesh(
    new BoxGeometry(1, 1, 1),
    new MeshStandardMaterial(),
  );
  injectedMesh.userData = {
    xr: {
      grab: 'free"\n}\ndef Xform "InjectedPrim" {\nstring x = "',
    },
  };
  injectionScene.add(injectedMesh);
  const injectedUSDA = generateUSDA(injectionScene);
  assert(
    !injectedUSDA.includes('\ndef Xform "InjectedPrim"') &&
      injectedUSDA.includes('\\"InjectedPrim\\"'),
    'generateUSDA escapes userData.xr traits and prevents USDA block injection',
  );

  // -------------------------------------------------------------------------
  // 12. Issue #13: USDZ Hierarchy & Local Mesh Coordinates (Scene & GLB)
  // -------------------------------------------------------------------------
  const armScene = new Scene();
  const armGroup = new Group();
  armGroup.name = 'Arm';
  armGroup.position.set(1, 0, 0);
  armGroup.rotation.y = Math.PI / 2;

  const handMesh = new Mesh(
    new BoxGeometry(1, 1, 1),
    new MeshStandardMaterial({color: 0xffffff}),
  );
  handMesh.name = 'Hand';
  handMesh.position.set(0, 2, 0);

  const fingerMesh = new Mesh(
    new BoxGeometry(0.2, 0.2, 0.2),
    new MeshStandardMaterial({color: 0xff0000}),
  );
  fingerMesh.name = 'Finger';
  fingerMesh.position.set(0, 0.6, 0);
  handMesh.add(fingerMesh);
  armGroup.add(handMesh);
  armScene.add(armGroup);

  const armUSDA = generateUSDA(armScene);
  assert(
    armUSDA.includes('def Xform "Arm"') &&
      armUSDA.includes('double3 xformOp:translate = (1.0, 0, 0)'),
    'Issue #13: generateUSDA(scene) preserves parent Group as Xform with local translate',
  );
  assert(
    armUSDA.includes('def Xform "Hand"') &&
      armUSDA.includes('def Mesh "Hand_mesh"') &&
      armUSDA.includes('double3 xformOp:translate = (0, 2.0, 0)') &&
      armUSDA.includes('def Mesh "Finger"'),
    'Issue #13: Mesh with child Mesh wraps in Xform + sibling _mesh (no nested Gprims)',
  );
  assert(
    armUSDA.includes('(-0.5, -0.5, 0.5)') ||
      armUSDA.includes('(-0.5, -0.5, -0.5)'),
    'Issue #13: Mesh vertices stay in local space instead of baked world space',
  );

  const armGlbUSDA = generateUSDA(sceneToGLB(armScene));
  assert(
    armGlbUSDA.includes('def Xform "Arm"') &&
      armGlbUSDA.includes('double3 xformOp:translate = (1.0, 0, 0)') &&
      armGlbUSDA.includes('double3 xformOp:translate = (0, 2.0, 0)'),
    'Issue #13: glbToUSDZ / generateUSDA(glb) preserves node hierarchy and local TRS',
  );

  // -------------------------------------------------------------------------
  // 13. Issue #14 & #15: USDZ Parent Group Animation & No Double-Transform
  // -------------------------------------------------------------------------
  const animScene = new Scene();
  const orbit = new Group();
  orbit.name = 'Orbit';
  const moon = new Mesh(
    new BoxGeometry(1, 1, 1),
    new MeshStandardMaterial({color: 0xcccccc}),
  );
  moon.name = 'Moon';
  moon.position.set(3, 0, 0);
  orbit.add(moon);

  const slider = new Mesh(
    new BoxGeometry(1, 1, 1),
    new MeshStandardMaterial({color: 0x00ccff}),
  );
  slider.name = 'Slider';
  slider.position.set(2, 0, 0);
  animScene.add(orbit);
  animScene.add(slider);
  animScene.userData.animate = (t: number) => {
    orbit.rotation.y = t;
    slider.position.x = 2 + Math.sin(t);
  };

  const animUSDA = generateUSDA(animScene, {duration: 1.0, fps: 4});
  const orbitBlock = animUSDA.split('def Xform "Orbit"')[1]?.split('def Mesh "Moon"')[0] || '';
  const moonBlock = animUSDA.split('def Mesh "Moon"')[1]?.split('def Mesh "Slider"')[0] || '';
  const sliderBlock = animUSDA.split('def Mesh "Slider"')[1] || '';
  assert(
    orbitBlock.includes('quatf xformOp:orient.timeSamples'),
    'Issue #14: Animated parent Group exports xformOp:orient.timeSamples in USDZ',
  );
  assert(
    moonBlock.includes('double3 xformOp:translate = (3.0, 0, 0)') &&
      !moonBlock.includes('timeSamples'),
    'Issue #14: Unanimated child under animated Group keeps static local xformOp',
  );
  assert(
    sliderBlock.includes('0: (2.0, 0, 0)') &&
      (sliderBlock.includes('(-0.5, -0.5, 0.5)') ||
        sliderBlock.includes('(-0.5, -0.5, -0.5)')),
    'Issue #15: Self-animated Mesh keeps local points and starts timeSamples at (2, 0, 0) without double transform',
  );

  // -------------------------------------------------------------------------
  // 14. Issue #17: MaterialBindingAPI Schema Applied on USDZ Meshes
  // -------------------------------------------------------------------------
  const schemaScene = new Scene();
  const plainMesh = new Mesh(
    new BoxGeometry(1, 1, 1),
    new MeshStandardMaterial({color: 0xff8800}),
  );
  plainMesh.name = 'PlainCrate';
  const physMesh = new Mesh(
    new BoxGeometry(1, 1, 1),
    new MeshStandardMaterial({color: 0x0088ff}),
  );
  physMesh.name = 'DynamicCrate';
  physMesh.userData = {xr: {physics: 'dynamic'}};
  schemaScene.add(plainMesh);
  schemaScene.add(physMesh);

  const schemaUSDA = generateUSDA(schemaScene);
  assert(
    schemaUSDA.includes('prepend apiSchemas = ["MaterialBindingAPI"]'),
    'Issue #17: Standard Mesh applies prepend apiSchemas = ["MaterialBindingAPI"]',
  );
  assert(
    schemaUSDA.includes(
      'prepend apiSchemas = ["MaterialBindingAPI", "PhysicsBodyAPI", "PhysicsCollisionAPI"]',
    ),
    'Issue #17: Physics Mesh merges MaterialBindingAPI with PhysicsBodyAPI and PhysicsCollisionAPI',
  );

  // -------------------------------------------------------------------------
  // 15. Issue #18: sRGB-to-Linear Hex/CSS Color & Default Metalness = 0.0
  // -------------------------------------------------------------------------
  const colorScene = new Scene();
  const grayMat = new MeshStandardMaterial({color: 0x808080});
  grayMat.name = 'MidGray';
  const blueMat = new MeshStandardMaterial({color: 0x3366ff});
  blueMat.name = 'BrandBlue';
  colorScene.add(new Mesh(new BoxGeometry(1, 1, 1), grayMat));
  colorScene.add(new Mesh(new BoxGeometry(1, 1, 1), blueMat));

  const colorCanvas = sceneToCanvas3D(colorScene);
  const grayGltf = colorCanvas.gltf.materials[0].pbrMetallicRoughness;
  const blueGltf = colorCanvas.gltf.materials[1].pbrMetallicRoughness;
  assert(
    Math.abs(grayGltf.baseColorFactor[0] - 0.21586) < 1e-4 &&
      grayGltf.metallicFactor === 0,
    'Issue #18: GLB exports 0x808080 as linear ~0.21586 and default metallicFactor = 0',
  );
  assert(
    Math.abs(blueGltf.baseColorFactor[0] - 0.0331) < 1e-4 &&
      Math.abs(blueGltf.baseColorFactor[1] - 0.13287) < 1e-4 &&
      Math.abs(blueGltf.baseColorFactor[2] - 1.0) < 1e-4,
    'Issue #18: GLB exports 0x3366ff as linear (0.03310, 0.13287, 1.0)',
  );

  const colorUSDA = generateUSDA(colorScene);
  assert(
    colorUSDA.includes('color3f inputs:diffuseColor = (0.21586, 0.21586, 0.21586)') &&
      colorUSDA.includes('color3f inputs:diffuseColor = (0.0331, 0.13287, 1.0)') &&
      colorUSDA.includes('float inputs:metallic = 0'),
    'Issue #18: USDZ UsdPreviewSurface exports linear diffuseColor and default metallic = 0',
  );

  // -------------------------------------------------------------------------
  // 16. Issue #16: glbToUSDZ & sceneToUSDZ Texture Packaging & UsdUVTexture
  // -------------------------------------------------------------------------
  const parseZipEntries = (
    zipBytes: Uint8Array,
  ): Array<{filename: string; data: Uint8Array; extraLen: number}> => {
    const dv = new DataView(
      zipBytes.buffer,
      zipBytes.byteOffset,
      zipBytes.byteLength,
    );
    const out: Array<{filename: string; data: Uint8Array; extraLen: number}> =
      [];
    let off = 0;
    const dec = new TextDecoder();
    while (off + 30 <= zipBytes.byteLength) {
      const sig = dv.getUint32(off, true);
      if (sig !== 0x04034b50) break;
      const compSize = dv.getUint32(off + 18, true);
      const fnLen = dv.getUint16(off + 26, true);
      const extraLen = dv.getUint16(off + 28, true);
      const filename = dec.decode(zipBytes.subarray(off + 30, off + 30 + fnLen));
      const payloadStart = off + 30 + fnLen + extraLen;
      const data = zipBytes.subarray(payloadStart, payloadStart + compSize);
      out.push({filename, data, extraLen});
      off = payloadStart + compSize;
    }
    return out;
  };

  // 16a. Construct a Khronos BoxTextured-style binary GLB with an embedded PNG
  //      in bufferViews[3] and NO baseColorFactor on pbrMetallicRoughness.
  const baseScene = new Scene();
  baseScene.add(new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial()));
  const baseCanvas = sceneToCanvas3D(baseScene);
  const fakePng = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
    0x49, 0x48, 0x44, 0x52,
  ]);
  const fakeJpg = new Uint8Array([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
  ]);
  const origBin = new Uint8Array(baseCanvas.bin);
  const combinedBin = new Uint8Array(
    origBin.byteLength + fakePng.byteLength + fakeJpg.byteLength,
  );
  combinedBin.set(origBin, 0);
  combinedBin.set(fakePng, origBin.byteLength);
  combinedBin.set(fakeJpg, origBin.byteLength + fakePng.byteLength);

  const gltfDoc = JSON.parse(JSON.stringify(baseCanvas.gltf));
  const pngBvIdx = gltfDoc.bufferViews.length;
  gltfDoc.bufferViews.push({
    buffer: 0,
    byteOffset: origBin.byteLength,
    byteLength: fakePng.byteLength,
  });
  const jpgBvIdx = gltfDoc.bufferViews.length;
  gltfDoc.bufferViews.push({
    buffer: 0,
    byteOffset: origBin.byteLength + fakePng.byteLength,
    byteLength: fakeJpg.byteLength,
  });
  gltfDoc.buffers[0].byteLength = combinedBin.byteLength;
  gltfDoc.samplers = [{wrapS: 33071, wrapT: 33648}]; // CLAMP_TO_EDGE, MIRRORED_REPEAT
  gltfDoc.images = [
    {bufferView: pngBvIdx, mimeType: 'image/png'},
    {bufferView: jpgBvIdx, mimeType: 'image/jpeg'},
  ];
  gltfDoc.textures = [
    {sampler: 0, source: 0},
    {source: 1},
  ];
  gltfDoc.materials = [
    {
      name: 'TexturedMat',
      // Omit baseColorFactor on purpose (glTF 2.0 default is [1, 1, 1, 1])
      pbrMetallicRoughness: {
        baseColorTexture: {index: 0},
        metallicRoughnessTexture: {index: 0},
        metallicFactor: 0.4,
        roughnessFactor: 0.6,
      },
      normalTexture: {index: 1},
      emissiveTexture: {index: 0},
      emissiveFactor: [0.5, 0.25, 1.0],
      occlusionTexture: {index: 1},
    },
  ];

  const texturedUsdz = glbToUSDZ({gltf: gltfDoc, bin: combinedBin.buffer});
  assert(
    verifyUSDZAlignment(texturedUsdz, 'Issue #16 textured glbToUSDZ'),
    'Issue #16: Textured glbToUSDZ archive maintains 64-byte payload alignment across all entries',
  );
  const zipEntries = parseZipEntries(texturedUsdz);
  assert(
    zipEntries.length === 3 &&
      zipEntries[0].filename === 'model.usda' &&
      zipEntries[1].filename === 'texture_0.png' &&
      zipEntries[2].filename === 'texture_1.jpg',
    `Issue #16: glbToUSDZ packages model.usda + texture_0.png + texture_1.jpg (got ${zipEntries.map((e) => e.filename).join(', ')})`,
  );
  assert(
    zipEntries.every((e) => e.extraLen === 0 || e.extraLen >= 4),
    'Issue #16: Every USDZ ZIP entry has valid extra field length (0 or >= 4 bytes)',
  );
  assert(
    zipEntries[1].data.byteLength === fakePng.byteLength &&
      zipEntries[1].data[0] === 0x89 &&
      zipEntries[1].data[1] === 0x50 &&
      zipEntries[2].data.byteLength === fakeJpg.byteLength &&
      zipEntries[2].data[0] === 0xff &&
      zipEntries[2].data[1] === 0xd8,
    'Issue #16: Extracted texture_0.png and texture_1.jpg match embedded GLB bufferView bytes',
  );

  const texturedUsda = new TextDecoder().decode(zipEntries[0].data);
  assert(
    texturedUsda.includes('uniform token info:id = "UsdPrimvarReader_float2"') &&
      texturedUsda.includes('string inputs:varname = "st"') &&
      texturedUsda.includes('uniform token info:id = "UsdUVTexture"') &&
      texturedUsda.includes('asset inputs:file = @texture_0.png@') &&
      texturedUsda.includes('asset inputs:file = @texture_1.jpg@'),
    'Issue #16: USDA emits UsdPrimvarReader_float2 and UsdUVTexture shader nodes',
  );
  assert(
    texturedUsda.includes(
      'color3f inputs:diffuseColor.connect = </Root/Materials/TexturedMat/DiffuseTexture.outputs:rgb>',
    ) &&
      texturedUsda.includes(
        'float inputs:metallic.connect = </Root/Materials/TexturedMat/MetallicRoughnessTexture.outputs:b>',
      ) &&
      texturedUsda.includes(
        'float inputs:roughness.connect = </Root/Materials/TexturedMat/MetallicRoughnessTexture.outputs:g>',
      ) &&
      texturedUsda.includes(
        'normal3f inputs:normal.connect = </Root/Materials/TexturedMat/NormalTexture.outputs:rgb>',
      ) &&
      texturedUsda.includes(
        'color3f inputs:emissiveColor.connect = </Root/Materials/TexturedMat/EmissiveTexture.outputs:rgb>',
      ) &&
      texturedUsda.includes(
        'float inputs:occlusion.connect = </Root/Materials/TexturedMat/OcclusionTexture.outputs:r>',
      ),
    'Issue #16: UsdPreviewSurface connects diffuseColor, metallic, roughness, normal, emissiveColor, and occlusion',
  );
  assert(
    texturedUsda.includes('token inputs:wrapS = "clamp"') &&
      texturedUsda.includes('token inputs:wrapT = "mirror"') &&
      texturedUsda.includes('float4 inputs:scale = (2.0, 2.0, 2.0, 1.0)') &&
      texturedUsda.includes('float4 inputs:bias = (-1.0, -1.0, -1.0, 0)'),
    'Issue #16: UsdUVTexture preserves glTF sampler wrap modes and normal map scale/bias',
  );

  // 16b. Untextured GLB material omitting baseColorFactor defaults to (1, 1, 1) per glTF 2.0 spec
  const defaultFactorDoc = JSON.parse(JSON.stringify(baseCanvas.gltf));
  defaultFactorDoc.materials = [{name: 'NoFactorMat', pbrMetallicRoughness: {}}];
  const defaultFactorUsda = generateUSDA({
    gltf: defaultFactorDoc,
    bin: baseCanvas.bin,
  });
  assert(
    defaultFactorUsda.includes('color3f inputs:diffuseColor = (1.0, 1.0, 1.0)'),
    'Issue #16: glTF material without baseColorFactor defaults to diffuseColor = (1.0, 1.0, 1.0)',
  );

  // 16c. sceneToUSDZ with THREE.DataTexture packages texture_0.png and connects UsdUVTexture
  const dtScene = new Scene();
  const dtPixels = new Uint8Array(4 * 4 * 4);
  for (let i = 0; i < dtPixels.length; i += 4) {
    dtPixels[i] = 240;
    dtPixels[i + 1] = 120;
    dtPixels[i + 2] = 30;
    dtPixels[i + 3] = 255;
  }
  const dataTex = new DataTexture(dtPixels, 4, 4);
  const dtMesh = new Mesh(
    new BoxGeometry(1, 1, 1),
    new MeshStandardMaterial({map: dataTex, normalMap: dataTex}),
  );
  dtScene.add(dtMesh);
  const dtUsdz = sceneToUSDZ(dtScene);
  assert(
    verifyUSDZAlignment(dtUsdz, 'Issue #16 DataTexture sceneToUSDZ'),
    'Issue #16: sceneToUSDZ with THREE.DataTexture maintains 64-byte alignment',
  );
  const dtEntries = parseZipEntries(dtUsdz);
  assert(
    dtEntries.length === 2 &&
      dtEntries[0].filename === 'model.usda' &&
      dtEntries[1].filename === 'texture_0.png' &&
      dtEntries[1].data[0] === 0x89 &&
      dtEntries[1].data[1] === 0x50,
    'Issue #16: sceneToUSDZ with THREE.DataTexture embeds texture_0.png in USDZ archive',
  );
  const dtUsdaStr = new TextDecoder().decode(dtEntries[0].data);
  assert(
    dtUsdaStr.includes('DiffuseTexture.outputs:rgb') &&
      dtUsdaStr.includes('NormalTexture.outputs:rgb'),
    'Issue #16: sceneToUSDZ with THREE.DataTexture wires DiffuseTexture and NormalTexture shaders',
  );

  // 17. Multi-material Mesh & BufferGeometry.groups (six-color BoxGeometry, Cylinder/Cone/Extrude, custom indexed & non-indexed groups)
  registerPlugin(cadPlugin);
  {
    const faceSpecs: Array<{
      hex: number;
      expectedRgb: [number, number, number];
      normal: [number, number, number];
      label: string;
    }> = [
      {hex: 0xff0000, expectedRgb: [1, 0, 0], normal: [1, 0, 0], label: '+X'},
      {hex: 0x00ff00, expectedRgb: [0, 1, 0], normal: [-1, 0, 0], label: '-X'},
      {hex: 0x0000ff, expectedRgb: [0, 0, 1], normal: [0, 1, 0], label: '+Y'},
      {hex: 0xffff00, expectedRgb: [1, 1, 0], normal: [0, -1, 0], label: '-Y'},
      {hex: 0x00ffff, expectedRgb: [0, 1, 1], normal: [0, 0, 1], label: '+Z'},
      {hex: 0xff00ff, expectedRgb: [1, 0, 1], normal: [0, 0, -1], label: '-Z'},
    ];
    const boxMaterials = faceSpecs.map(
      (f, idx) =>
        new MeshStandardMaterial({
          name: `Face_${idx}_${f.label}`,
          color: f.hex,
          roughness: 0.4,
          metalness: 0.0,
        }),
    );
    const sixBoxGeo = new BoxGeometry(2, 2, 2);
    assert(
      sixBoxGeo.groups.length === 6,
      'BoxGeometry populates 6 Three.js face groups',
    );
    const sixBox = new Mesh(sixBoxGeo, boxMaterials);
    sixBox.name = 'SixColorBox';
    assert(
      Array.isArray(sixBox.material) && sixBox.material.length === 6,
      'Mesh constructor preserves full Material[] array instead of collapsing to material[0]',
    );
    const clonedBox = sixBox.clone() as Mesh;
    assert(
      Array.isArray(clonedBox.material) &&
        clonedBox.material.length === 6 &&
        clonedBox.material !== sixBox.material &&
        clonedBox.geometry.groups.length === 6,
      'Mesh.clone() and BufferGeometry.clone() preserve Material[] and groups',
    );

    const sixScene = new Scene();
    sixScene.add(sixBox);
    const sixGlbBytes = sceneToGLB(sixScene);
    const parsedSix = parseGLB(sixGlbBytes);
    const sixGltf = parsedSix.gltf;
    const sixBin = parsedSix.bin;
    assert(
      sixGltf.meshes?.length === 1 &&
        sixGltf.meshes[0].primitives?.length === 6 &&
        sixGltf.materials?.length === 6,
      'Six-color BoxGeometry serializes to 1 glTF mesh with 6 primitives and 6 materials',
    );

    const prims = sixGltf.meshes[0].primitives;
    const sharedPosAcc = prims[0].attributes.POSITION;
    const sharedNormAcc = prims[0].attributes.NORMAL;
    const sharedUvAcc = prims[0].attributes.TEXCOORD_0;
    assert(
      prims.every(
        (p: any) =>
          p.attributes.POSITION === sharedPosAcc &&
          p.attributes.NORMAL === sharedNormAcc &&
          p.attributes.TEXCOORD_0 === sharedUvAcc,
      ),
      'All 6 primitives share a single POSITION/NORMAL/TEXCOORD_0 vertex buffer without duplication',
    );

    const normAcc = sixGltf.accessors[sharedNormAcc];
    const normBv = sixGltf.bufferViews[normAcc.bufferView];
    const normFloats = new Float32Array(
      sixBin,
      (normBv.byteOffset ?? 0) + (normAcc.byteOffset ?? 0),
      normAcc.count * 3,
    );

    for (let i = 0; i < 6; i++) {
      const prim = prims[i];
      const mat = sixGltf.materials[prim.material];
      const bc = mat?.pbrMetallicRoughness?.baseColorFactor;
      const [er, eg, eb] = faceSpecs[i].expectedRgb;
      const colorOk =
        Array.isArray(bc) &&
        Math.abs(bc[0] - er) < 1e-4 &&
        Math.abs(bc[1] - eg) < 1e-4 &&
        Math.abs(bc[2] - eb) < 1e-4;

      const idxAcc = sixGltf.accessors[prim.indices];
      const idxBv = sixGltf.bufferViews[idxAcc.bufferView];
      const byteOff = (idxBv.byteOffset ?? 0) + (idxAcc.byteOffset ?? 0);
      const triIndices =
        idxAcc.componentType === 5125
          ? new Uint32Array(sixBin, byteOff, idxAcc.count)
          : new Uint16Array(sixBin, byteOff, idxAcc.count);
      const [enx, eny, enz] = faceSpecs[i].normal;
      let normalsMatch = idxAcc.count === 6;
      for (let k = 0; k < triIndices.length; k++) {
        const vi = triIndices[k] * 3;
        if (
          Math.abs(normFloats[vi] - enx) > 1e-4 ||
          Math.abs(normFloats[vi + 1] - eny) > 1e-4 ||
          Math.abs(normFloats[vi + 2] - enz) > 1e-4
        ) {
          normalsMatch = false;
        }
      }
      assert(
        colorOk && normalsMatch,
        `Six-color BoxGeometry primitive ${i} (${faceSpecs[i].label}) binds material ${i} and exact face normal`,
      );
    }

    // USDZ export preserves all 6 materials and 64-byte alignment
    const sixUsdz = glbToUSDZ(sixGlbBytes);
    assert(
      verifyUSDZAlignment(sixUsdz, 'Six-color BoxGeometry glbToUSDZ'),
      'Six-color BoxGeometry USDZ maintains 64-byte alignment',
    );
    const sixUsda = new TextDecoder().decode(parseZipEntries(sixUsdz)[0].data);
    assert(
      (sixUsda.match(/rel material:binding =/g) || []).length === 6,
      'Six-color BoxGeometry USDZ binds all 6 primitives to their per-face materials',
    );

    // Single-material BoxGeometry keeps emitting a single primitive (zero draw-call regression)
    const singleBoxScene = new Scene();
    singleBoxScene.add(
      new Mesh(
        new BoxGeometry(1, 1, 1),
        new MeshStandardMaterial({color: 0x336699}),
      ),
    );
    const singleBoxGltf = sceneToCanvas3D(singleBoxScene).gltf;
    assert(
      singleBoxGltf.meshes[0].primitives.length === 1 &&
        singleBoxGltf.accessors[singleBoxGltf.meshes[0].primitives[0].indices]
          .count === 36,
      'Single-material BoxGeometry still emits 1 unified 36-index primitive',
    );

    // Single-material mesh with an explicit partial group still exports full geometry
    const explicitGroupBoxGeo = new BoxGeometry(1, 1, 1);
    explicitGroupBoxGeo.clearGroups();
    explicitGroupBoxGeo.addGroup(0, 6, 0);
    const explicitGroupSingleScene = new Scene();
    explicitGroupSingleScene.add(
      new Mesh(
        explicitGroupBoxGeo,
        new MeshStandardMaterial({color: 0x336699}),
      ),
    );
    const explicitGroupSingleGltf = sceneToCanvas3D(
      explicitGroupSingleScene,
    ).gltf;
    assert(
      explicitGroupSingleGltf.meshes[0].primitives.length === 1 &&
        explicitGroupSingleGltf.accessors[
          explicitGroupSingleGltf.meshes[0].primitives[0].indices
        ].count === 36,
      'Single-material BoxGeometry with one explicit 6-index group preserves all 36 indices',
    );

    // CylinderGeometry (side=0, top=1, bottom=2), ConeGeometry (side=0, bottom=2), and ExtrudeGeometry (caps=0, sides=1)
    const cylScene = new Scene();
    const m0 = new MeshStandardMaterial({color: 0xff0000});
    const m1 = new MeshStandardMaterial({color: 0x00ff00});
    const m2 = new MeshStandardMaterial({color: 0x0000ff});
    cylScene.add(new Mesh(new CylinderGeometry(1, 1, 2, 8), [m0, m1, m2]));
    cylScene.add(new Mesh(new ConeGeometry(1, 2, 8), [m0, m1, m2]));
    const sq = new (THREE as any).Shape();
    sq.moveTo(0, 0);
    sq.lineTo(1, 0);
    sq.lineTo(1, 1);
    sq.lineTo(0, 1);
    sq.closePath();
    cylScene.add(
      new Mesh(
        new (THREE as any).ExtrudeGeometry(sq, {depth: 1, bevelEnabled: false}),
        [m0, m1],
      ),
    );
    const cylGltf = sceneToCanvas3D(cylScene).gltf;
    assert(
      cylGltf.meshes[0].primitives.length === 3 &&
        cylGltf.meshes[1].primitives.length === 2 &&
        cylGltf.meshes[1].primitives[1].material ===
          cylGltf.meshes[0].primitives[2].material &&
        cylGltf.meshes[2].primitives.length === 2,
      'CylinderGeometry (3 groups), ConeGeometry (torso + bottom cap slot 2), and ExtrudeGeometry (caps + sides) emit exact multi-material primitives',
    );

    // Custom non-indexed BufferGeometry.addGroup + null/invisible material skipping
    const customGeo = new BufferGeometry();
    customGeo.setAttribute(
      'position',
      new Float32BufferAttribute(
        [
          0, 0, 0, 1, 0, 0, 0, 1, 0,
          0, 0, 1, 1, 0, 1, 0, 1, 1,
          0, 0, 2, 1, 0, 2, 0, 1, 2,
        ],
        3,
      ),
    );
    customGeo.computeVertexNormals();
    customGeo.addGroup(0, 3, 0);
    customGeo.addGroup(3, 3, 1);
    customGeo.addGroup(6, 3, 2);
    const hiddenMat = new MeshStandardMaterial({color: 0xffffff});
    hiddenMat.visible = false;
    const customScene = new Scene();
    customScene.add(new Mesh(customGeo, [m0, null as any, hiddenMat]));
    const customGltf = sceneToCanvas3D(customScene).gltf;
    assert(
      customGltf.meshes[0].primitives.length === 1 &&
        customGltf.accessors[customGltf.meshes[0].primitives[0].indices]
          .count === 3,
      'Custom non-indexed BufferGeometry.addGroup emits synthesized index ranges and skips null/invisible group materials',
    );
    customGeo.clearGroups();
    assert(
      customGeo.groups.length === 0,
      'BufferGeometry.clearGroups() clears explicit groups',
    );

    // Material({ visible: false }) constructor + single- vs multi-material visibility parity
    const ctorHidden = new MeshStandardMaterial({color: 0xff0000, visible: false});
    const ctorVisible = new MeshStandardMaterial({color: 0x00ff00});
    assert(
      ctorHidden.visible === false && ctorVisible.visible === true,
      'Material constructor initializes visible from params (default true)',
    );
    const singleHiddenScene = new Scene();
    singleHiddenScene.add(new Mesh(new BoxGeometry(1, 1, 1), ctorHidden));
    const singleHiddenGltf = sceneToCanvas3D(singleHiddenScene).gltf;
    assert(
      !singleHiddenGltf.meshes &&
        !singleHiddenGltf.materials &&
        !singleHiddenGltf.accessors &&
        singleHiddenGltf.nodes?.length === 1 &&
        singleHiddenGltf.nodes[0].mesh === undefined,
      'Single-material Mesh with Material({visible: false}) omits mesh, materials, and orphaned accessors',
    );
    const partialHiddenScene = new Scene();
    partialHiddenScene.add(
      new Mesh(new BoxGeometry(1, 1, 1), [
        new MeshStandardMaterial({color: 0xff0000, visible: false}),
        new MeshStandardMaterial({color: 0x00ff00}),
        new MeshStandardMaterial({color: 0x0000ff, visible: false}),
        new MeshStandardMaterial({color: 0xffff00}),
        new MeshStandardMaterial({color: 0x00ffff}),
        new MeshStandardMaterial({color: 0xff00ff}),
      ]),
    );
    const partialHiddenGltf = sceneToCanvas3D(partialHiddenScene).gltf;
    assert(
      partialHiddenGltf.meshes[0].primitives.length === 4 &&
        partialHiddenGltf.materials.length === 4,
      'Multi-material BoxGeometry omits groups whose Material({visible: false}) was set via constructor',
    );
    const allHiddenScene = new Scene();
    allHiddenScene.add(
      new Mesh(
        new BoxGeometry(1, 1, 1),
        Array.from({length: 6}, () => new MeshStandardMaterial({visible: false})),
      ),
    );
    const allHiddenGltf = sceneToCanvas3D(allHiddenScene).gltf;
    assert(
      !allHiddenGltf.meshes && !allHiddenGltf.accessors,
      'Multi-material BoxGeometry with all 6 faces {visible: false} omits mesh and accessors',
    );

    const instMulti = new InstancedMesh(
      new CylinderGeometry(1, 1, 2, 16),
      [
        new MeshStandardMaterial({color: 0xff0000}),
        new MeshStandardMaterial({color: 0x00ff00}),
        new MeshStandardMaterial({color: 0x0000ff}),
      ],
      3,
    );
    const instMultiScene = new Scene();
    instMultiScene.add(instMulti);
    const instMultiGltf = sceneToCanvas3D(instMultiScene).gltf;
    assert(
      instMultiGltf.meshes[0].primitives.length === 3 &&
        Boolean(instMultiGltf.nodes[0].extensions?.EXT_mesh_gpu_instancing),
      'InstancedMesh accepts Material[] and exports 3 primitives with EXT_mesh_gpu_instancing',
    );

    const instHidden = new InstancedMesh(
      new BoxGeometry(1, 1, 1),
      Array.from({length: 6}, () => new MeshStandardMaterial({visible: false})),
      2,
    );
    const instHiddenScene = new Scene();
    instHiddenScene.add(instHidden);
    const instHiddenGltf = sceneToCanvas3D(instHiddenScene).gltf;
    assert(
      !instHiddenGltf.meshes &&
        !instHiddenGltf.nodes[0].extensions?.EXT_mesh_gpu_instancing,
      'Hidden InstancedMesh omits both mesh and EXT_mesh_gpu_instancing',
    );
  }

  // Texture.repeat / offset / rotation / center -> KHR_texture_transform,
  // and wrapS / wrapT -> per-texture glTF samplers.
  {
    console.log('\n--- Texture transforms and samplers ---');
    const px = new Uint8Array(4 * 4 * 4).fill(180);
    const texScene = (
      ...maps: Array<ConstructorParameters<typeof MeshStandardMaterial>[0]>
    ) => {
      const sc = new Scene();
      maps.forEach((mp, i) => {
        const mesh = new Mesh(
          new BoxGeometry(1, 1, 1),
          new MeshStandardMaterial(mp),
        );
        mesh.position.x = i * 2;
        sc.add(mesh);
      });
      return sceneToCanvas3D(sc).gltf;
    };
    // tslint:disable-next-line:no-any glTF JSON.
    type Json = any;
    const baseInfo = (g: Json, i = 0) =>
      g.materials[i].pbrMetallicRoughness.baseColorTexture;
    const samplerOf = (g: Json, info: Json) =>
      g.samplers[g.textures[info.index].sampler];

    const plain = new DataTexture(px, 4, 4);
    const plainGltf = texScene({map: plain});
    assert(
      !baseInfo(plainGltf).extensions &&
        !(plainGltf.extensionsUsed || []).includes('KHR_texture_transform'),
      'Identity Texture transform emits no KHR_texture_transform',
    );
    const clampTex = new DataTexture(px, 4, 4);
    clampTex.wrapS = clampTex.wrapT = THREE.ClampToEdgeWrapping;
    const clampGltf = texScene({map: clampTex});
    assert(
      samplerOf(plainGltf, baseInfo(plainGltf)).wrapS === 10497 &&
        samplerOf(plainGltf, baseInfo(plainGltf)).wrapT === 10497 &&
        samplerOf(clampGltf, baseInfo(clampGltf)).wrapS === 33071 &&
        samplerOf(clampGltf, baseInfo(clampGltf)).wrapT === 33071,
      'DataTexture defaults to REPEAT; explicit ClampToEdgeWrapping exports CLAMP_TO_EDGE',
    );

    const tiled = new DataTexture(px, 4, 4);
    tiled.wrapS = THREE.RepeatWrapping;
    tiled.wrapT = THREE.MirroredRepeatWrapping;
    tiled.repeat.set(0.25, 1);
    const tiledGltf = texScene({map: tiled});
    const tiledXf = baseInfo(tiledGltf).extensions?.KHR_texture_transform;
    assert(
      JSON.stringify(tiledXf) === JSON.stringify({scale: [0.25, 1]}) &&
        tiledGltf.extensionsUsed.includes('KHR_texture_transform') &&
        !(tiledGltf.extensionsRequired || []).includes('KHR_texture_transform'),
      'Texture.repeat exports KHR_texture_transform.scale in extensionsUsed only',
    );
    assert(
      samplerOf(tiledGltf, baseInfo(tiledGltf)).wrapS === 10497 &&
        samplerOf(tiledGltf, baseInfo(tiledGltf)).wrapT === 33648,
      'RepeatWrapping / MirroredRepeatWrapping map to REPEAT / MIRRORED_REPEAT',
    );

    // three.js Matrix3.setUvTransform (scale after rotation) vs the
    // KHR_texture_transform spec order T * R * S that applyTextureTransform
    // (and three.js GLTFLoader) use.
    const threeUv = (
      sx: number,
      sy: number,
      r: number,
      [ox, oy]: number[],
      [cx, cy]: number[],
    ) => {
      const [c, sn] = [Math.cos(r), Math.sin(r)];
      return (u: number, v: number) => [
        sx * c * u + sx * sn * v - sx * (c * cx + sn * cy) + cx + ox,
        -sy * sn * u + sy * c * v - sy * (-sn * cx + c * cy) + cy + oy,
      ];
    };
    const specUv = (xf: Json) => (u: number, v: number) => {
      const [sx, sy] = xf?.scale ?? [1, 1];
      const [ox, oy] = xf?.offset ?? [0, 0];
      const r = xf?.rotation ?? 0;
      const [c, sn] = [Math.cos(r), Math.sin(r)];
      return [c * sx * u + sn * sy * v + ox, -sn * sx * u + c * sy * v + oy];
    };
    const probeUvs = [
      [0, 0],
      [1, 0],
      [0.3, 0.8],
      [-2, 5],
    ];
    const matches = (a: (u: number, v: number) => number[], xf: Json) => {
      const probe = new Float32Array(probeUvs.flat());
      applyTextureTransform(probe, xf);
      return probeUvs.every(([u, v], k) => {
        const [wa, wb] = a(u, v);
        const [sa, sb] = specUv(xf)(u, v);
        return (
          Math.abs(wa - probe[2 * k]) < 1e-5 &&
          Math.abs(wb - probe[2 * k + 1]) < 1e-5 &&
          Math.abs(sa - wa) < 1e-5 &&
          Math.abs(sb - wb) < 1e-5
        );
      });
    };
    const xfOf = (
      repeat: number[],
      rotation: number,
      offset: number[],
      center: number[],
    ) => {
      const t = new DataTexture(px, 4, 4);
      t.repeat.set(repeat[0], repeat[1]);
      t.rotation = rotation;
      t.offset.set(offset[0], offset[1]);
      t.center.set(center[0], center[1]);
      return baseInfo(texScene({map: t})).extensions?.KHR_texture_transform;
    };
    // Exact cases: uniform scale, no rotation, or quarter turns (scale swap).
    const exact: Array<[number[], number, number[], number[]]> = [
      [[2, 2], 0.7, [0.1, -0.2], [0.5, 0.5]],
      [[3, 0.5], 0, [0.25, 0], [0.5, 0.5]],
      [[4, 1], Math.PI / 2, [0, 0.1], [0.5, 0.5]],
      [[4, 1], -Math.PI / 2, [0, 0], [0, 0]],
    ];
    assert(
      exact.every(([rp, r, o, ctr]) =>
        matches(threeUv(rp[0], rp[1], r, o, ctr), xfOf(rp, r, o, ctr)),
      ) &&
        JSON.stringify(xfOf([4, 1], Math.PI / 2, [0, 0], [0, 0])?.scale) ===
          '[1,4]',
      'KHR_texture_transform matches setUvTransform and the spec (T*R*S) for exact cases',
    );
    // Non-uniform scale + arbitrary rotation needs shear: exports
    // scale = repeat like three.js GLTFExporter, with an exact origin.
    const approx = xfOf([2, 3], 0.7, [0.1, -0.2], [0.5, 0.5]);
    const [o0, o1] = threeUv(2, 3, 0.7, [0.1, -0.2], [0.5, 0.5])(0, 0);
    assert(
      approx?.rotation === 0.7 &&
        JSON.stringify(approx?.scale) === '[2,3]' &&
        Math.abs(approx.offset[0] - o0) < 1e-6 &&
        Math.abs(approx.offset[1] - o1) < 1e-6,
      'Non-uniform rotated repeat exports scale = repeat with the exact UV origin',
    );
    const nanProbe = new Float32Array([0.5, 0.5]);
    applyTextureTransform(nanProbe, {rotation: Infinity, scale: [NaN, 2]});
    assert(
      nanProbe[0] === 0.5 && nanProbe[1] === 1,
      'applyTextureTransform treats non-finite components as identity',
    );
    const halfTurn = new DataTexture(px, 4, 4);
    halfTurn.rotation = Math.PI;
    halfTurn.center.set(0.5, 0.5);
    const htXf = baseInfo(texScene({map: halfTurn})).extensions
      ?.KHR_texture_transform;
    assert(
      JSON.stringify(htXf?.offset) === '[1,1]' && htXf?.rotation === Math.PI,
      'Centered half-turn rotation exports offset [1, 1] without float noise',
    );
    assert(
      textureTransformOf({repeat: {x: NaN, y: 1}, offset: {x: Infinity}}) ===
        null && textureTransformOf('tex.png') === null,
      'textureTransformOf ignores non-finite components and non-objects',
    );

    // Same image, different samplers -> separate textures sharing one image;
    // identical wrap pairs share one sampler.
    const clampA = new DataTexture(px, 4, 4);
    const clampB = new DataTexture(px, 4, 4);
    clampA.wrapS = clampA.wrapT = clampB.wrapS = clampB.wrapT = 1001;
    const rep = new DataTexture(px, 4, 4);
    const shareGltf = texScene({map: clampA}, {map: clampB}, {map: rep});
    const [ia, ib, ir] = [0, 1, 2].map((i) => baseInfo(shareGltf, i).index);
    assert(
      shareGltf.images.length === 1 &&
        ia === ib &&
        ia !== ir &&
        shareGltf.textures[ia].source === shareGltf.textures[ir].source &&
        shareGltf.samplers.length === 2,
      'Textures dedupe by (image, sampler); samplers dedupe by wrap pair',
    );

    // Packed metallic-roughness (`_packPbr`) keeps the source map's transform.
    const roughTex = new DataTexture(px, 4, 4);
    roughTex.wrapS = roughTex.wrapT = THREE.RepeatWrapping;
    roughTex.repeat.set(4, 4);
    const metalTex = new DataTexture(px.slice().fill(40), 4, 4);
    const packedGltf = texScene({
      roughnessMap: roughTex,
      metalnessMap: metalTex,
    });
    const mrInfo =
      packedGltf.materials[0].pbrMetallicRoughness.metallicRoughnessTexture;
    assert(
      JSON.stringify(mrInfo?.extensions?.KHR_texture_transform) ===
        JSON.stringify({scale: [4, 4]}) &&
        samplerOf(packedGltf, mrInfo).wrapS === 10497,
      'Packed metallicRoughnessTexture uses the roughnessMap transform and sampler',
    );

    // USDZ bakes the transform into primvars:st (one st primvar per mesh).
    const usdTex = new DataTexture(px, 4, 4);
    usdTex.wrapS = usdTex.wrapT = THREE.RepeatWrapping;
    usdTex.repeat.set(0.25, 1);
    usdTex.offset.set(0.5, 0);
    const usdScene = new Scene();
    usdScene.add(
      new Mesh(
        new BoxGeometry(1, 1, 1),
        new MeshStandardMaterial({map: usdTex}),
      ),
    );
    const usda = generateUSDA(usdScene);
    const stLine =
      usda.split('\n').find((l) => l.includes('primvars:st')) || '';
    const us = [...stLine.matchAll(/\(([-\d.e]+), [-\d.e]+\)/g)].map((m) =>
      Number(m[1]),
    );
    assert(
      us.length > 0 && us.every((u) => u >= 0.5 - 1e-6 && u <= 0.75 + 1e-6),
      'USDZ primvars:st bakes KHR_texture_transform (u in [0.5, 0.75])',
    );

    const shared = new DataTexture(px, 4, 4);
    const copy = shared.clone();
    copy.repeat.set(3, 3);
    assert(
      shared.repeat.x === 1 &&
        copy.repeat.x === 3 &&
        copy instanceof DataTexture &&
        copy.source === shared.source,
      'Texture.clone() shares the image but not repeat/offset/center',
    );
  }

  // Test: USD scenegraph instancing deduplicates repeated InstancedMesh geometry
  {
    const instScene = new Scene();
    const instGeo = new BoxGeometry(0.4, 0.4, 0.4);
    const instMat = new MeshStandardMaterial({color: 0x44aa55});
    const inst = new InstancedMesh(instGeo, instMat, 12);
    inst.name = 'LeafSprigs';
    for (let i = 0; i < 12; i++) {
      const m = new THREE.Matrix4().makeTranslation(i * 0.6, 0.2, 0);
      inst.setMatrixAt(i, m);
    }
    instScene.add(inst);
    const instUsda = generateUSDA(instScene);
    const protoCount = (instUsda.match(/def Xform "Proto_\d+"/g) || []).length;
    const refCount = (instUsda.match(/instanceable = true/g) || []).length;
    const pointsCount = (instUsda.match(/point3f\[\] points =/g) || []).length;
    assert(
      instUsda.includes('class "_Prototypes"') &&
        protoCount === 1 &&
        refCount === 12 &&
        pointsCount === 1,
      `generateUSDA uses USD scenegraph instancing for InstancedMesh (protos=${protoCount}, refs=${refCount}, pointsArrays=${pointsCount})`,
    );
  }

  // Test C1: detectAnimateTakesDt handles comments, arrows, functions, and method shorthand
  {
    const obj = {
      animate(dt: number) {
        return dt;
      },
    };
    assert(
      detectAnimateTakesDt(function animate(dt: number) { return dt; }) === true &&
        detectAnimateTakesDt((delta: number) => delta) === true &&
        detectAnimateTakesDt(obj.animate) === true &&
        detectAnimateTakesDt(function (/* dt */ t: number) { return t; }) === false &&
        detectAnimateTakesDt((time: number) => time) === false,
      'detectAnimateTakesDt identifies dt/delta params (incl. method shorthand) while ignoring comments',
    );
  }

  // Test C1: WebGLRenderer.setAnimationLoop + virtual THREE.Clock bakes into GLB & USDZ without negative delta
  {
    resetCompilerState();
    try {
      const animScene = new Scene();
      const box = new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial());
      box.name = 'LoopBox';
      animScene.add(box);
      animScene.userData.animationDuration = 2.0;
      animScene.userData.animationFps = 10;
      const clock = new THREE.Clock();
      const observedDeltas: number[] = [];
      const renderer = new THREE.WebGLRenderer();
      renderer.setAnimationLoop((_tsMs: number) => {
        const dt = clock.getDelta();
        observedDeltas.push(dt);
        box.rotation.y += dt * Math.PI * 0.5;
        renderer.render(animScene, new THREE.PerspectiveCamera());
      });
      const glb = sceneToGLB(animScene);
      const parsed = parseGLB(glb);
      assert(
        Array.isArray(parsed.gltf.animations) &&
          parsed.gltf.animations.length === 1 &&
          parsed.gltf.animations[0].channels.some(
            (c: any) => c.target.path === 'rotation',
          ) &&
          observedDeltas.length > 5 &&
          observedDeltas.every((d) => d >= -1e-9),
        'setAnimationLoop + virtual THREE.Clock bakes rotation animation into GLB with non-negative deltas',
      );
      // Rest pose restored after baking
      assert(
        Math.abs(box.rotation.y) < 1e-5,
        'setAnimationLoop bake restores original node rotation',
      );
      observedDeltas.length = 0;
      const usda = generateUSDA(animScene);
      assert(
        usda.includes('xformOp:orient.timeSamples') &&
          observedDeltas.length > 5 &&
          observedDeltas.every((d) => d >= -1e-9),
        'Sequential generateUSDA after sceneToGLB rebases virtual Clock with zero negative delta',
      );
      renderer.setAnimationLoop(null);
      assert(
        getRafCallback() === null,
        'setAnimationLoop(null) clears registered animation loop',
      );
    } finally {
      resetCompilerState();
    }
  }

  // Test C1: Named `function animate(ts)` + `requestAnimationFrame(animate)` receives milliseconds
  {
    resetCompilerState();
    const g = globalThis as Record<string, unknown>;
    const prevAnim = g['animate'];
    try {
      const rafScene = new Scene();
      const box = new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial());
      box.name = 'NamedRafBox';
      rafScene.add(box);
      rafScene.userData.animationDuration = 2.0;
      rafScene.userData.animationFps = 10;
      let maxArg = 0;
      function animate(ts: number) {
        if (ts > maxArg) maxArg = ts;
        box.position.x = ts * 0.001;
      }
      g['animate'] = animate;
      (globalThis as any).requestAnimationFrame(animate);
      const glb = sceneToGLB(rafScene);
      const parsed = parseGLB(glb);
      assert(
        Math.abs(maxArg - 2000) < 1e-3 &&
          Array.isArray(parsed.gltf.animations) &&
          parsed.gltf.animations.length === 1,
        'Named function animate(ts) registered via requestAnimationFrame receives ms (2000) instead of seconds (2)',
      );
    } finally {
      if (prevAnim === undefined) delete g['animate'];
      else g['animate'] = prevAnim;
      resetCompilerState();
    }
  }

  // Test C1: THREE.AnimationMixer played clips (incl. sub-root .position, string clip name, and mixed procedural + mixer)
  {
    resetCompilerState();
    try {
      const mixScene = new Scene();
      const boxA = new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial());
      boxA.name = 'SpinBox';
      const boxB = new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial());
      boxB.name = 'MixerBox';
      mixScene.add(boxA, boxB);
      mixScene.userData.animationDuration = 1.0;
      mixScene.userData.animationFps = 5;
      mixScene.userData.animate = (t: number) => {
        boxA.rotation.y = t;
      };
      // Sub-root AnimationMixer targeting `boxB` with `.position` relative track and string clip lookup
      const track = new THREE.VectorKeyframeTrack(
        '.position',
        [0, 1.5],
        [0, 0, 0, 2, 0, 0],
      );
      const clip = new THREE.AnimationClip('SlideClip', 1.5, [track]);
      boxB.animations = [clip];
      const mixer = new THREE.AnimationMixer(boxB);
      mixer.clipAction('SlideClip' as any).play();
      const glb = sceneToGLB(mixScene);
      const parsed = parseGLB(glb);
      const names = (parsed.gltf.animations || []).map((a: any) => a.name);
      assert(
        names.includes('ProceduralLoop') && names.includes('SlideClip'),
        'Mixed procedural loop + sub-root AnimationMixer (string clip + .position track) export both clips cleanly',
      );
    } finally {
      resetCompilerState();
    }
  }

  // Test C1: Headless BoilerplateWebGLRenderer guards against recursive serialization in setAnimationLoop
  {
    resetCompilerState();
    try {
      let renderCalls = 0;
      const headlessThree = createHeadlessThreeNamespace({
        onRendererRender: (s: any) => {
          renderCalls++;
          sceneToGLB(s);
        },
      });
      const hScene = new headlessThree.Scene();
      const hMesh = new headlessThree.Mesh(
        new headlessThree.BoxGeometry(1, 1, 1),
        new headlessThree.MeshStandardMaterial(),
      );
      hScene.add(hMesh);
      hScene.userData.animationDuration = 1.0;
      hScene.userData.animationFps = 5;
      const hRenderer = new headlessThree.WebGLRenderer();
      hRenderer.setAnimationLoop((ts: number) => {
        hMesh.rotation.y = ts * 0.001;
        hRenderer.render(hScene, new headlessThree.PerspectiveCamera());
      });
      hRenderer.render(hScene, new headlessThree.PerspectiveCamera());
      assert(
        renderCalls === 1,
        'BoilerplateWebGLRenderer.render() skips recursive onRender callbacks during animation baking',
      );
    } finally {
      resetCompilerState();
    }
  }

  // Summary
  console.log(`\n========================================`);
  console.log(`Tests finished: ${passed} passed, ${failed} failed`);
  console.log(`========================================\n`);

  if (failed > 0) {
    process.exit(1);
  }
}

runTests().catch((err) => {
  console.error('Unhandled error in three_convert_test:', err);
  process.exit(1);
});
