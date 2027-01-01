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

import {
  HOST_BLOOM_DEFAULT_RADIUS,
  HOST_BLOOM_DEFAULT_THRESHOLD,
} from '../src/constants';
import {
  evaluateToneMapping,
  isGLBData,
  normalizeToneMapping,
  parseGLB,
  resolveNodeWorldMatrices,
  sanitizeTextureUri,
  toGLBData,
  toneMappingShaderIndex,
  type ToneMappingMode,
} from '../src/glb-utils';
import {
  mat3NormalFromMat4,
  mat4Create,
  mat4LookAt,
  mat4Multiply,
  mat4Perspective,
  rayIntersectsTriangle,
} from '../src/math';
import {getSharedRegistry, registerPlugin} from '../src/plugin';
import {
  ikPlugin,
  IKSolver,
  quatFromUnitVectors,
  solveFABRIK,
  solveTwoBoneIK,
} from '../src/plugins/ik';
import {getLodController, lodPlugin} from '../src/plugins/lod';
import {
  getSectionCapMesh,
  sectionCapsPlugin,
} from '../src/plugins/section-caps';
import {webxrPlugin} from '../src/plugins/webxr';
import {
  buildSectionCaps,
  chainSegments,
  triangulateWithHoles,
} from '../src/section-cap';
import THREE from '../src/three-author';
import {MicroViewer, ThreeView} from '../src/three-js-view';
import {createARReticleGpu} from '../src/three-xr';
import {installLightingRuntime} from '../src/lighting-runtime';
import {installPostProcessing} from '../src/postprocessing-plugin';
import {installSectionPlane} from '../src/section-plane';
import {installFollowHost} from '../src/view-xr-hosts';

installFollowHost();
installLightingRuntime();
installPostProcessing();
installSectionPlane();
import {
  parseBloomTrait,
  parseIKTrait,
  parseOutlineTrait,
} from '../src/xr-trait-schema';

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

async function runThreeViewTests() {
  console.log('🤖 Running three-view Engine Unit Tests...\n');

  // 1. Export check
  assert(ThreeView !== undefined, 'ThreeView class is exported');
  assert(
    MicroViewer === ThreeView,
    'MicroViewer is backwards-compatible alias for ThreeView',
  );
  assert(
    typeof (ThreeView.prototype as any).setCamera === 'function',
    'ThreeView has setCamera method',
  );
  assert(
    typeof (ThreeView.prototype as any).resetCamera === 'function',
    'ThreeView has resetCamera method',
  );
  assert(
    typeof (ThreeView.prototype as any).setInitialCamera === 'function',
    'ThreeView has setInitialCamera method',
  );
  assert(
    typeof (ThreeView.prototype as any).setShadow === 'function',
    'ThreeView has setShadow method',
  );
  assert(
    typeof (ThreeView.prototype as any).getShadowIntensity === 'function',
    'ThreeView has getShadowIntensity method',
  );
  assert(
    typeof (ThreeView.prototype as any).getShadowSoftness === 'function',
    'ThreeView has getShadowSoftness method',
  );
  assert(
    typeof (ThreeView.prototype as any).setToneMapping === 'function',
    'ThreeView has setToneMapping method',
  );
  assert(
    typeof (ThreeView.prototype as any).getToneMapping === 'function',
    'ThreeView has getToneMapping method',
  );
  assert(
    typeof (ThreeView.prototype as any).playAnimation === 'function',
    'ThreeView has playAnimation method',
  );
  assert(
    typeof (ThreeView.prototype as any).pauseAnimation === 'function',
    'ThreeView has pauseAnimation method',
  );
  assert(
    typeof (ThreeView.prototype as any).getAvailableAnimations === 'function',
    'ThreeView has getAvailableAnimations method',
  );
  assert(
    typeof (ThreeView.prototype as any).evaluateAnimation === 'function',
    'ThreeView has evaluateAnimation method',
  );
  assert(
    typeof (ThreeView.prototype as any).setTarget === 'function',
    'ThreeView has setTarget method',
  );
  assert(
    typeof (ThreeView.prototype as any).getTarget === 'function',
    'ThreeView has getTarget method',
  );
  assert(
    typeof (ThreeView.prototype as any).setFieldOfView === 'function',
    'ThreeView has setFieldOfView method',
  );
  assert(
    typeof (ThreeView.prototype as any).getFieldOfView === 'function',
    'ThreeView has getFieldOfView method',
  );
  assert(
    typeof (ThreeView.prototype as any).setOrbitLimits === 'function',
    'ThreeView has setOrbitLimits method',
  );
  assert(
    typeof (ThreeView.prototype as any).getOrbitLimits === 'function',
    'ThreeView has getOrbitLimits method',
  );
  assert(
    typeof (ThreeView.prototype as any).projectPointToScreen === 'function',
    'ThreeView has projectPointToScreen method',
  );
  assert(
    typeof ThreeView.registerDecoder === 'function',
    'ThreeView has static registerDecoder method',
  );
  assert(
    typeof ThreeView.getDecoder === 'function',
    'ThreeView has static getDecoder method',
  );
  assert(
    typeof (ThreeView.prototype as any).setExposure === 'function',
    'ThreeView has setExposure method',
  );
  assert(
    typeof (ThreeView.prototype as any).getExposure === 'function',
    'ThreeView has getExposure method',
  );
  assert(
    (ThreeView.prototype as any).setEnvironmentIntensity === undefined,
    'ThreeView does not expose legacy setEnvironmentIntensity method',
  );
  assert(
    (ThreeView.prototype as any).setCameraTarget === undefined,
    'ThreeView does not expose obsolete setCameraTarget method',
  );

  // 2. glTF Binary (GLB) Parsing & Environment Intensity
  const scene = new THREE.Scene();
  assert(
    scene.environmentIntensity === 1.0,
    'Scene default environmentIntensity is 1.0',
  );
  scene.environmentIntensity = 0.75;
  assert(
    scene.environmentIntensity === 0.75,
    'Scene environmentIntensity can be modified',
  );

  const box = new THREE.Mesh(
    new THREE.BoxGeometry(2, 3, 4),
    new THREE.MeshStandardMaterial({
      color: 0x00ff88,
      roughness: 0.5,
      metalness: 0.5,
    }),
  );
  box.name = 'ViewerTestBox';
  box.position.set(1, 2, 3);
  scene.add(box);

  const ambLight = new THREE.AmbientLight(0x222222, 1.0);
  const dirLight = new THREE.DirectionalLight(0xffffff, 2.0);
  dirLight.position.set(10, 20, 30);
  scene.add(ambLight);
  scene.add(dirLight);

  const glbBytes = scene.toGLB();
  const parsed = parseGLB(glbBytes.buffer);
  assert(parsed.gltf !== null, 'parseGLB parses glTF JSON chunk');
  assert(parsed.bin.byteLength > 0, 'parseGLB parses binary BIN chunk');
  assert(parsed.gltf.meshes.length === 1, 'Parsed GLB contains 1 mesh');
  assert(parsed.gltf.materials.length === 1, 'Parsed GLB contains 1 material');
  assert(parsed.gltf.nodes.length >= 1, 'Parsed GLB contains nodes');
  assert(
    parsed.gltf.asset?.extras?.environmentIntensity === 0.75,
    'Parsed GLB preserves environmentIntensity in asset.extras',
  );

  // 3. Option B Reactive Matrix Generation & Viewer Compatibility
  const transforms = scene.getMeshTransforms();
  assert(transforms instanceof Map, 'scene.getMeshTransforms produces Map');
  assert(transforms.has('ViewerTestBox'), 'Transforms map contains named mesh');
  const matrix = transforms.get('ViewerTestBox')!;
  assert(
    matrix[12] === 1 && matrix[13] === 2 && matrix[14] === 3,
    'Matrix translation coordinates match position',
  );

  // 4. In-memory AST direct ingestion
  const ast = scene.toCanvas3D();
  assert(ast.gltf !== null, 'toCanvas3D returns gltf AST');
  assert(ast.bin instanceof ArrayBuffer, 'toCanvas3D returns bin buffer');
  assert(ast.lights!.length === 2, 'toCanvas3D returns 2 dynamic lights');
  assert(
    ast.environmentIntensity === 0.75,
    'toCanvas3D returns environmentIntensity',
  );

  // 5. Centralized format validation and normalization (toGLBData & isGLBData)
  assert(isGLBData(ast), 'isGLBData returns true for GLBData AST');
  assert(
    !isGLBData(glbBytes.buffer),
    'isGLBData returns false for ArrayBuffer',
  );
  assert(!isGLBData(glbBytes), 'isGLBData returns false for Uint8Array');
  assert(!isGLBData(null), 'isGLBData returns false for null');
  assert(!isGLBData({}), 'isGLBData returns false for empty object');

  assert(toGLBData(ast) === ast, 'toGLBData preserves in-memory AST reference');
  const normalizedFromBuf = toGLBData(glbBytes.buffer);
  assert(
    isGLBData(normalizedFromBuf) && normalizedFromBuf.gltf.meshes.length === 1,
    'toGLBData parses ArrayBuffer into valid GLBData',
  );
  const normalizedFromView = toGLBData(glbBytes);
  assert(
    isGLBData(normalizedFromView) &&
      normalizedFromView.gltf.meshes.length === 1,
    'toGLBData parses ArrayBufferView into valid GLBData',
  );

  let threwError = false;
  try {
    toGLBData(12345 as any);
  } catch (e) {
    threwError = e instanceof TypeError;
  }
  assert(threwError, 'toGLBData throws TypeError on invalid payload');

  // 6. Hierarchical glTF node transform accumulation (resolveNodeWorldMatrices)
  const mockGltf = {
    nodes: [
      // Node 0: Root positioned at (10, 0, 0), has child 1
      {
        name: 'Root',
        translation: [10, 0, 0],
        children: [1],
      },
      // Node 1: Child positioned at (0, 5, 0), rotated 90 deg around Y, has child 2
      {
        name: 'Arm',
        translation: [0, 5, 0],
        // 90 deg around Y axis: q = [0, sin(45°), 0, cos(45°)] = [0, 0.7071068, 0, 0.7071068]
        rotation: [0, 0.7071068, 0, 0.7071068],
        children: [2],
      },
      // Node 2: Grandchild positioned locally at (0, 0, 2)
      {
        name: 'Hand',
        translation: [0, 0, 2],
        mesh: 0,
      },
    ],
    scenes: [{nodes: [0]}],
    scene: 0,
  };

  const worldMats = resolveNodeWorldMatrices(mockGltf);
  assert(
    worldMats.length === 3,
    'resolveNodeWorldMatrices returns matrices for all 3 nodes',
  );
  assert(
    worldMats[0][12] === 10 && worldMats[0][13] === 0 && worldMats[0][14] === 0,
    'Root node world position is (10, 0, 0)',
  );
  assert(
    worldMats[1][12] === 10 && worldMats[1][13] === 5 && worldMats[1][14] === 0,
    'Arm node world position is (10, 5, 0)',
  );
  const handX = Math.round(worldMats[2][12]);
  const handY = Math.round(worldMats[2][13]);
  const handZ = Math.round(worldMats[2][14]);
  assert(
    handX === 12 && handY === 5 && handZ === 0,
    `Hand node world position correctly accumulates parent transforms: (${handX}, ${handY}, ${handZ}) === (12, 5, 0)`,
  );

  // 10. Pluggable Decoders & GLB Extensions Validation
  function createMockGLB(json: any): ArrayBuffer {
    const jsonStr = JSON.stringify(json);
    const jsonBytes = Buffer.from(jsonStr, 'utf8');
    const jsonPadding = (4 - (jsonBytes.length % 4)) % 4;
    const jsonChunkLen = jsonBytes.length + jsonPadding;

    const totalLen = 12 + 8 + jsonChunkLen;
    const buffer = new ArrayBuffer(totalLen);
    const dv = new DataView(buffer);
    dv.setUint32(0, 0x46546c67, true);
    dv.setUint32(4, 2, true);
    dv.setUint32(8, totalLen, true);

    dv.setUint32(12, jsonChunkLen, true);
    dv.setUint32(16, 0x4e4f534a, true);
    const u8 = new Uint8Array(buffer);
    u8.set(jsonBytes, 20);
    for (let i = 0; i < jsonPadding; i++) {
      u8[20 + jsonBytes.length + i] = 0x20;
    }
    return buffer;
  }

  const dracoGlb = createMockGLB({
    asset: {version: '2.0'},
    extensionsRequired: ['KHR_draco_mesh_compression'],
  });

  let threwMissingDraco = false;
  // `''` opts out of the default (gstatic) Draco decoder location.
  getSharedRegistry().dracoDecoderPath = '';
  try {
    parseGLB(dracoGlb);
  } catch (e: any) {
    threwMissingDraco = Boolean(
      e?.message?.includes('KHR_draco_mesh_compression'),
    );
  } finally {
    getSharedRegistry().dracoDecoderPath = null;
  }
  assert(
    threwMissingDraco,
    'parseGLB throws actionable error when KHR_draco_mesh_compression decoder is missing',
  );

  let mockDecodeCalled = false;
  ThreeView.registerDecoder('draco', {
    decodePrimitive: () => {
      mockDecodeCalled = true;
    },
  });
  assert(
    ThreeView.getDecoder('draco') !== undefined,
    'ThreeView.getDecoder returns registered draco decoder',
  );

  const parsedDracoGlb = parseGLB(dracoGlb);
  assert(
    parsedDracoGlb.gltf !== null,
    'parseGLB succeeds when required decoder is registered',
  );

  // 11. projectPointToScreen Projection & Occlusion Culling
  const proj = mat4Create();
  const view = mat4Create();
  mat4Perspective(proj, Math.PI / 4, 800 / 600, 0.1, 100);
  mat4LookAt(view, [0, 0, 3], [0, 0, 0], [0, 1, 0]);

  const mockViewerContext = {
    projMatrix: proj,
    viewMatrix: view,
    canvas: {
      getBoundingClientRect: () => ({width: 800, height: 600}),
      clientWidth: 800,
      clientHeight: 600,
      width: 800,
      height: 600,
    },
    customTarget: null,
    bounds: {center: [0, 0, 0], radius: 1},
    currDistance: 3,
    currPhi: Math.PI / 2,
    currTheta: 0,
  };

  // Center point facing camera
  const frontProj = (ThreeView.prototype as any).projectPointToScreen.call(
    mockViewerContext,
    [0, 0, 0],
    [0, 0, 1],
  );
  assert(
    Math.round(frontProj.x) === 400 && Math.round(frontProj.y) === 300,
    `Front point projects to screen center (400, 300): got (${Math.round(frontProj.x)}, ${Math.round(frontProj.y)})`,
  );
  assert(frontProj.visible === true, 'Front point facing camera is visible');

  // Center point facing away from camera (occluded)
  const backProj = (ThreeView.prototype as any).projectPointToScreen.call(
    mockViewerContext,
    [0, 0, 0],
    [0, 0, -1],
  );
  assert(
    backProj.visible === false,
    'Surface point facing away from camera is occluded (visible: false)',
  );

  // Point behind camera
  const behindProj = (ThreeView.prototype as any).projectPointToScreen.call(
    mockViewerContext,
    [0, 0, 5],
  );
  assert(
    behindProj.visible === false,
    'Point behind camera is culled (visible: false)',
  );

  // 17. Features 2.1 - 2.3: In-Browser WebXR Suite Configuration
  let shieldedSelect = false;
  const customOverlay = {
    addEventListener: (_type: string, cb: any) => {
      cb({
        preventDefault: () => {
          shieldedSelect = true;
        },
      });
    },
  };
  const mockHostWithoutSlot = {
    querySelector: () => null,
  };
  const noSlotInit: any = {optionalFeatures: []};
  webxrPlugin.onConfigureXRSessionInit?.(mockHostWithoutSlot, noSlotInit);
  assert(
    noSlotInit.optionalFeatures.includes('hit-test') &&
      noSlotInit.optionalFeatures.includes('light-estimation') &&
      !noSlotInit.domOverlay,
    'webxrPlugin adds hit-test and light-estimation without binding opaque host element when no [slot="ar-overlay"] exists',
  );

  const mockElement = {
    querySelector: (sel: string) =>
      sel === '[slot="ar-overlay"]' ? customOverlay : null,
  };
  const sessionInit: any = {optionalFeatures: []};
  webxrPlugin.onConfigureXRSessionInit?.(mockElement, sessionInit);
  assert(
    sessionInit.optionalFeatures.includes('hit-test') &&
      sessionInit.optionalFeatures.includes('light-estimation') &&
      sessionInit.optionalFeatures.includes('dom-overlay'),
    'webxrPlugin adds hit-test, light-estimation, and dom-overlay when [slot="ar-overlay"] is present',
  );
  assert(
    sessionInit.domOverlay?.root === customOverlay && shieldedSelect === true,
    'webxrPlugin sets domOverlay.root to [slot="ar-overlay"] and shields beforexrselect events',
  );

  // 18. Regression Test: Mesh Inspector Ray-Triangle Intersection (OuterOrbitRing & QuantumCore)
  const orbitRingGeo = new THREE.TorusGeometry(1.95, 0.06, 16, 64);
  const orbitRingPos = orbitRingGeo.attributes.position.array;
  const orbitRingIdx = orbitRingGeo.index!.array;
  let orbitRingHits = 0;
  // Test a ray directed at the torus ring at (x=1.95, y=0, z=0) from camera at (1.95, 0, 5)
  const ringHit = {
    distance: Infinity,
    point: [0, 0, 0] as [number, number, number],
    normal: [0, 1, 0] as [number, number, number],
  };
  for (let t = 0; t < orbitRingIdx.length / 3; t++) {
    const i0 = orbitRingIdx[t * 3];
    const i1 = orbitRingIdx[t * 3 + 1];
    const i2 = orbitRingIdx[t * 3 + 2];
    if (
      rayIntersectsTriangle(
        1.95,
        0.01,
        5.0,
        0,
        0,
        -1,
        orbitRingPos[i0 * 3],
        orbitRingPos[i0 * 3 + 1],
        orbitRingPos[i0 * 3 + 2],
        orbitRingPos[i1 * 3],
        orbitRingPos[i1 * 3 + 1],
        orbitRingPos[i1 * 3 + 2],
        orbitRingPos[i2 * 3],
        orbitRingPos[i2 * 3 + 1],
        orbitRingPos[i2 * 3 + 2],
        ringHit,
        1e-4,
      )
    ) {
      orbitRingHits++;
    }
  }
  assert(
    orbitRingHits > 0 &&
      isFinite(ringHit.distance) &&
      ringHit.distance > 4.0 &&
      ringHit.distance < 5.0,
    `rayIntersectsTriangle accurately hits OuterOrbitRing torus geometry: distance=${ringHit.distance.toFixed(3)}`,
  );

  const quantumCoreGeo = new THREE.SphereGeometry(0.95, 48, 48);
  const corePos = quantumCoreGeo.attributes.position.array;
  const coreIdx = quantumCoreGeo.index!.array;
  const coreHit = {
    distance: Infinity,
    point: [0, 0, 0] as [number, number, number],
    normal: [0, 1, 0] as [number, number, number],
  };
  // Ray targeting off-equator upper hemisphere of QuantumCore (x=0.3, y=0.6, z=5 -> dir=[0,0,-1])
  for (let t = 0; t < coreIdx.length / 3; t++) {
    const i0 = coreIdx[t * 3];
    const i1 = coreIdx[t * 3 + 1];
    const i2 = coreIdx[t * 3 + 2];
    rayIntersectsTriangle(
      0.3,
      0.6,
      5.0,
      0,
      0,
      -1,
      corePos[i0 * 3],
      corePos[i0 * 3 + 1],
      corePos[i0 * 3 + 2],
      corePos[i1 * 3],
      corePos[i1 * 3 + 1],
      corePos[i1 * 3 + 2],
      corePos[i2 * 3],
      corePos[i2 * 3 + 1],
      corePos[i2 * 3 + 2],
      coreHit,
      1e-4,
    );
  }
  assert(
    isFinite(coreHit.distance) &&
      Math.abs(coreHit.point[0] - 0.3) < 0.05 &&
      Math.abs(coreHit.point[1] - 0.6) < 0.05,
    `rayIntersectsTriangle accurately hits off-equator QuantumCore sphere geometry: point=[${coreHit.point.map((n) => n.toFixed(2)).join(', ')}]`,
  );

  // 15. Multi-file JSON .gltf helpful error detection in parseGLB
  let gltfJsonError = '';
  try {
    const jsonBytes = new TextEncoder().encode('{"asset":{"version":"2.0"}}');
    parseGLB(jsonBytes.buffer);
  } catch (e: any) {
    gltfJsonError = e.message || String(e);
  }
  assert(
    gltfJsonError.includes('Multi-file JSON .gltf is not supported'),
    'parseGLB throws helpful error message when given JSON .gltf bytes',
  );

  // 16. Imperative Camera, Material Editing, and Screen-Space Raycasting APIs
  const mockCanvas: any = {
    width: 400,
    height: 400,
    clientWidth: 400,
    clientHeight: 400,
    style: {},
    addEventListener: () => {},
    removeEventListener: () => {},
    getBoundingClientRect: () => ({
      left: 0,
      top: 0,
      width: 400,
      height: 400,
    }),
    getContext: () =>
      new Proxy(
        {
          canvas: {width: 400, height: 400},
          getShaderParameter: () => true,
          getProgramParameter: () => true,
          getAttribLocation: () => 0,
        },
        {
          get(target: any, prop: string) {
            if (prop in target) return target[prop];
            return () => ({});
          },
        },
      ),
  };

  const viewInstance = new ThreeView(mockCanvas, mockCanvas, {
    autoRotate: false,
    autoStart: false,
  });
  await viewInstance.loadModel(glbBytes.buffer);

  // Camera state APIs
  viewInstance.setCamera(30, 60, 4.0);
  viewInstance.jumpCameraToGoal();
  const orbit = viewInstance.getCameraOrbit();
  assert(
    Math.abs(orbit.theta - (30 * Math.PI) / 180) < 1e-4 &&
      Math.abs(orbit.phi - (60 * Math.PI) / 180) < 1e-4 &&
      Math.abs(orbit.radius - 4.0) < 1e-4,
    'getCameraOrbit returns spherical coordinates after jumpCameraToGoal',
  );
  const target = viewInstance.getCameraTarget();
  assert(
    typeof target.x === 'number' &&
      typeof target.y === 'number' &&
      typeof target.z === 'number',
    'getCameraTarget returns 3D target coordinates',
  );

  // Interactive toggle
  assert(
    viewInstance.isInteractive() === true,
    'Interactive is true by default',
  );
  viewInstance.setInteractive(false);
  assert(
    viewInstance.isInteractive() === false,
    'setInteractive(false) disables interaction',
  );

  // Material proxy editing
  const materials = viewInstance.getModelMaterials();
  assert(materials.length === 1, 'getModelMaterials returns 1 material proxy');
  materials[0].pbrMetallicRoughness.setBaseColorFactor([1.0, 0.2, 0.3, 1.0]);
  materials[0].pbrMetallicRoughness.setMetallicFactor(0.9);
  materials[0].pbrMetallicRoughness.setRoughnessFactor(0.1);
  assert(
    Math.abs(materials[0].pbrMetallicRoughness.baseColorFactor[0] - 1.0) <
      1e-4 &&
      Math.abs(materials[0].pbrMetallicRoughness.metallicFactor - 0.9) < 1e-4 &&
      Math.abs(materials[0].pbrMetallicRoughness.roughnessFactor - 0.1) < 1e-4,
    'Material proxy updates baseColorFactor, metallicFactor, and roughnessFactor',
  );

  // Screen-space raycast (center of canvas looking at box)
  viewInstance.setTarget(1, 2, 3);
  viewInstance.setCamera(0, 0, 5.0);
  viewInstance.jumpCameraToGoal();
  const hitCenter = viewInstance.raycastFromScreenPoint(200, 200);
  assert(
    hitCenter !== null && hitCenter.meshName === 'ViewerTestBox',
    `raycastFromScreenPoint hits ViewerTestBox at center of screen: meshName=${hitCenter?.meshName}`,
  );

  // 17. <model-viewer>-compatible Turntable Auto-Rotate (turntableRotation, resetTurntableRotation, autoRotateDelay)
  const defaultView = new ThreeView(mockCanvas, mockCanvas, {autoStart: false});
  assert(
    defaultView.getAutoRotate() === false,
    'ThreeView defaults autoRotate to false (matching <model-viewer>)',
  );
  assert(
    Math.abs(defaultView.getAutoRotateSpeed() - Math.PI / 32) < 1e-9,
    'ThreeView defaults autoRotateSpeed to <model-viewer> DEFAULT_ROTATION_SPEED (Math.PI / 32 rad/s)',
  );
  assert(
    defaultView.getAutoRotateDelay() === 3000,
    'ThreeView defaults autoRotateDelay to 3000ms',
  );
  defaultView.dispose();

  viewInstance.setAutoRotate(true);
  viewInstance.setAutoRotateSpeed(Math.PI / 2); // 90 deg/s
  viewInstance.setAutoRotateDelay(1000);
  const thetaBeforeSpin = viewInstance.getCameraOrbit().theta;
  viewInstance.stepFrame(0.1); // 0.1 second step -> +0.1 * PI/2 rad turntable rotation
  const expectedSpin = (Math.PI / 2) * 0.1;
  assert(
    Math.abs(viewInstance.turntableRotation - expectedSpin) < 1e-4,
    `auto-rotate increments turntableRotation by speed*dt: got ${viewInstance.turntableRotation.toFixed(4)}`,
  );
  assert(
    Math.abs(viewInstance.getCameraOrbit().theta - thetaBeforeSpin) < 1e-4,
    'auto-rotate rotates model on turntable without orbiting camera theta',
  );
  assert(
    Math.abs(viewInstance.modelRootMatrix[0] - Math.cos(expectedSpin)) < 1e-4 &&
      Math.abs(viewInstance.modelRootMatrix[8] - Math.sin(expectedSpin)) < 1e-4,
    'turntableRotation updates modelRootMatrix yaw around bounds.center',
  );

  // Verify autoRotateDelay pauses turntable rotation after user interaction
  (viewInstance as any).lastInteractTime =
    typeof performance !== 'undefined' ? performance.now() : Date.now();
  viewInstance.stepFrame(0.1);
  assert(
    Math.abs(viewInstance.turntableRotation - expectedSpin) < 1e-4,
    'auto-rotate pauses while within autoRotateDelay window after user interaction',
  );

  viewInstance.resetTurntableRotation(0.25);
  assert(
    Math.abs(viewInstance.turntableRotation - 0.25) < 1e-5 &&
      Math.abs(viewInstance.modelRootMatrix[0] - Math.cos(0.25)) < 1e-4,
    'resetTurntableRotation(theta) sets turntableRotation and updates modelRootMatrix',
  );
  viewInstance.resetTurntableRotation();
  assert(
    viewInstance.turntableRotation === 0 &&
      Math.abs(viewInstance.modelRootMatrix[0] - 1.0) < 1e-5,
    'resetTurntableRotation() resets turntableRotation to 0 and modelRootMatrix to identity',
  );

  // 17b. <model-viewer> standard camera: default framing, spin pivot, reload.
  {
    const yawXZ = (m: Float32Array, x: number, z: number): [number, number] => [
      m[0] * x + m[8] * z + m[12],
      m[2] * x + m[10] * z + m[14],
    ];
    const farthestCorner = (
      b: {min: number[]; max: number[]},
      t: readonly number[],
    ): number => {
      let sq = 0;
      for (let i = 0; i < 3; i++) {
        const d = Math.max(Math.abs(b.min[i] - t[i]), Math.abs(b.max[i] - t[i]));
        sq += d * d;
      }
      return Math.sqrt(sq);
    };
    const sin15 = Math.sin((15 * Math.PI) / 180);

    const fresh = new ThreeView(mockCanvas, mockCanvas, {autoStart: false});
    await fresh.loadModel(glbBytes.buffer);
    const freshCenter = [...fresh.bounds.center];
    const ideal = fresh.bounds.radius / sin15;
    const freshOrbit = fresh.getCameraOrbit();
    assert(
      Math.abs(freshOrbit.radius - 1.05 * ideal) < 1e-4 &&
        Math.abs(freshOrbit.theta) < 1e-9 &&
        Math.abs(freshOrbit.phi - (75 * Math.PI) / 180) < 1e-9,
      `default camera-orbit is <model-viewer>'s "0deg 75deg 105%" (radius=${freshOrbit.radius.toFixed(4)}, ideal=${ideal.toFixed(4)})`,
    );
    fresh.setInitialCamera(undefined, undefined, undefined, undefined, 105);
    assert(
      Math.abs(fresh.getCameraOrbit().radius - freshOrbit.radius) < 1e-6,
      'camera-orbit radius "105%" equals the default framing (% radii are relative to the 100% ideal distance)',
    );

    // Auto-rotate spins the model about the camera target (model-viewer yaws
    // its scene pivot about the target), not the bounds center.
    const tgt: [number, number, number] = [
      freshCenter[0] + 2,
      freshCenter[1],
      freshCenter[2] - 1,
    ];
    fresh.setTarget(tgt);
    fresh.resetTurntableRotation(Math.PI / 2);
    const [px, pz] = yawXZ(fresh.modelRootMatrix, tgt[0], tgt[2]);
    const [cx, cz] = yawXZ(fresh.modelRootMatrix, freshCenter[0], freshCenter[2]);
    assert(
      Math.abs(px - tgt[0]) < 1e-5 &&
        Math.abs(pz - tgt[2]) < 1e-5 &&
        Math.hypot(cx - freshCenter[0], cz - freshCenter[2]) > 1,
      'turntable pivot is the camera target: the target stays fixed while the bounds center moves',
    );
    // Changing the target while yawed re-applies the yaw about the new pivot.
    fresh.clearTarget();
    fresh.render();
    const [qx, qz] = yawXZ(fresh.modelRootMatrix, freshCenter[0], freshCenter[2]);
    assert(
      Math.abs(qx - freshCenter[0]) < 1e-5 && Math.abs(qz - freshCenter[2]) < 1e-5,
      'clearing the camera target re-pivots the existing turntable yaw about the bounds center',
    );

    // Reloading while yawed (preset switch / AI edit) measures bounds in the
    // model's own frame, so the spin pivot stays on the model.
    fresh.setTarget(tgt);
    fresh.resetTurntableRotation(1.1);
    await fresh.loadModel(glbBytes.buffer);
    assert(
      fresh.bounds.center.every((v, i) => Math.abs(v - freshCenter[i]) < 1e-5),
      `reloading with turntableRotation != 0 yields the fresh-load bounds.center (got ${fresh.bounds.center.map((n) => n.toFixed(3)).join(', ')})`,
    );
    fresh.render();
    const [rx, rz] = yawXZ(fresh.modelRootMatrix, tgt[0], tgt[2]);
    assert(
      Math.abs(fresh.modelRootMatrix[0] - Math.cos(1.1)) < 1e-5 &&
        Math.abs(rx - tgt[0]) < 1e-5 &&
        Math.abs(rz - tgt[2]) < 1e-5,
      'turntable yaw is re-applied about the camera target after a reload',
    );
    // A follow target never becomes the spin pivot (matches iOS / Android).
    fresh.follow([tgt[0] + 5, tgt[1], tgt[2] + 5]);
    fresh.resetTurntableRotation(0.7);
    const [fx, fz] = yawXZ(fresh.modelRootMatrix, tgt[0], tgt[2]);
    assert(
      Math.abs(fx - tgt[0]) < 1e-5 && Math.abs(fz - tgt[2]) < 1e-5,
      'turntable pivot ignores the follow target (camera-target ?? bounds center)',
    );
    fresh.follow(null);

    // With turntable 0, a non-turntable root shift (spatial-locomotion rig,
    // AR placement) survives a reload.
    fresh.clearTarget();
    fresh.resetTurntableRotation(0);
    fresh.modelRootMatrix.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0.5, -0.25, 2, 1]);
    await fresh.loadModel(glbBytes.buffer);
    fresh.render();
    assert(
      fresh.bounds.center.every((v, i) => Math.abs(v - freshCenter[i]) < 1e-5) &&
        Math.abs(fresh.modelRootMatrix[12] - 0.5) < 1e-6 &&
        Math.abs(fresh.modelRootMatrix[14] - 2) < 1e-6,
      'reload measures bounds in model space but keeps a non-turntable modelRootMatrix shift',
    );

    // `camera-orbit` radius `auto` = the default distance (framed about the
    // bounds center: no camera-target at this load).
    fresh.setCamera(undefined, undefined, 2);
    fresh.useDefaultDistance();
    assert(
      Math.abs(fresh.getCameraOrbit().radius - 1.05 * ideal) < 1e-4 &&
        fresh.customDistance === false,
      'useDefaultDistance() returns to the 105% default framing',
    );
    fresh.dispose();

    const absView = new ThreeView(mockCanvas, mockCanvas, {
      autoStart: false,
      distanceMode: 'absolute',
    });
    await absView.loadModel(glbBytes.buffer);
    absView.setCamera(undefined, undefined, 5);
    absView.useDefaultDistance();
    assert(
      Math.abs(absView.getCameraOrbit().radius - 3) < 1e-6,
      'absolute distance mode: the default (auto radius) distance stays 3m',
    );
    absView.dispose();

    // Like <model-viewer> updateFraming(), the framing sphere is centered on
    // the authored camera target.
    const targeted = new ThreeView(mockCanvas, mockCanvas, {
      autoStart: false,
      cameraTarget: tgt,
    });
    await targeted.loadModel(glbBytes.buffer);
    const expectedTargetDist = (1.05 * farthestCorner(targeted.bounds, tgt)) / sin15;
    assert(
      Math.abs(targeted.getCameraOrbit().radius - expectedTargetDist) < 1e-3 &&
        expectedTargetDist > 1.05 * ideal + 1e-3,
      `default framing radius is measured about camera-target (radius=${targeted.getCameraOrbit().radius.toFixed(4)}, expected=${expectedTargetDist.toFixed(4)})`,
    );
    // updateFraming() (<model-viewer> API) keeps the same model-frame,
    // about-the-target framing while the turntable is yawed.
    targeted.resetTurntableRotation(0.9);
    targeted.updateFraming();
    assert(
      targeted.bounds.center.every((v, i) => Math.abs(v - freshCenter[i]) < 1e-5) &&
        Math.abs(targeted.getCameraOrbit().radius - expectedTargetDist) < 1e-3 &&
        Math.abs(targeted.modelRootMatrix[0] - Math.cos(0.9)) < 1e-6,
      'updateFraming() measures in model space about camera-target at 105% and keeps the yaw',
    );
    targeted.dispose();

    // While the turntable swings the model about an off-center target, the
    // studio shadow frustum and near-plane sphere cover the whole sweep.
    const swinging = new ThreeView(mockCanvas, mockCanvas, {
      autoStart: false,
      autoRotate: true,
      cameraTarget: tgt,
    });
    await swinging.loadModel(glbBytes.buffer);
    const sv = swinging as any;
    const pad = Math.hypot(tgt[0] - freshCenter[0], tgt[2] - freshCenter[2]);
    const keyTgt = sv.studioKeyLight.target.position;
    const shadowCam = sv.studioKeyLight.shadow.camera;
    const bMin = swinging.bounds.min;
    const bMax = swinging.bounds.max;
    const rSweep = Math.hypot(
      Math.max(Math.abs(bMin[0] - tgt[0]), Math.abs(bMax[0] - tgt[0])),
      Math.max(Math.abs(bMin[2] - tgt[2]), Math.abs(bMax[2] - tgt[2])),
    );
    const swingRight = shadowCam.right;
    assert(
      Math.abs(keyTgt.x - tgt[0]) < 1e-6 &&
        Math.abs(keyTgt.z - tgt[2]) < 1e-6 &&
        swingRight >= rSweep &&
        swingRight < (swinging.bounds.radius + pad) * 1.45,
      'studio key-light shadow frustum is centered on the turntable pivot and tightly covers its sweep',
    );
    const farEye: [number, number, number] = [tgt[0], freshCenter[1], tgt[2] + 7];
    const nearSwing = sv.computeNearPlane(...farEye);
    swinging.setAutoRotate(false);
    swinging.render();
    const nearStill = sv.computeNearPlane(...farEye);
    assert(
      Math.abs(sv.studioKeyLight.target.position.x - freshCenter[0]) < 1e-6 &&
        shadowCam.right < swingRight &&
        nearSwing < nearStill,
      `without a turntable sweep the frustum returns to the bounds center, tightens (${shadowCam.right.toFixed(3)} < ${swingRight.toFixed(3)}), and the swept near plane is closer (near ${nearSwing.toFixed(3)} < ${nearStill.toFixed(3)})`,
    );
    swinging.dispose();
  }

  // Verify WebXR SH light probe updates cleanly on ThreeJsView (WebGL2 fallback & WebGPU LightProbe ctor)
  const shData = new Float32Array(27);
  shData[0] = 0.85;
  viewInstance.setEnvironmentSH(shData);
  assert(
    Math.abs((viewInstance as any).xrLightProbe.sh.coefficients[0].x - 0.85) <
      1e-5 && (viewInstance as any).xrLightProbe.visible === true,
    'ThreeJsView.setEnvironmentSH updates WebGL2 duck-typed LightProbe spherical harmonics',
  );
  {
    const reg = getSharedRegistry();
    const prevCtor = reg.webgpuLightProbeCtor;
    class MockWebGPULightProbe {
      public readonly isObject3D = true;
      public readonly _lightNode = 'LightProbeNode';
      public parent: any = null;
      public visible = false;
      public intensity = 1;
      public sh = {
        coefficients: Array.from({length: 9}, () => ({
          x: 0,
          y: 0,
          z: 0,
          set(x: number, y: number, z: number) {
            this.x = x;
            this.y = y;
            this.z = z;
          },
        })),
      };
      public dispatchEvent() {}
      public removeFromParent() {
        if (this.parent && Array.isArray(this.parent.children)) {
          const idx = this.parent.children.indexOf(this);
          if (idx >= 0) this.parent.children.splice(idx, 1);
        }
        this.parent = null;
      }
    }
    try {
      reg.webgpuLightProbeCtor = MockWebGPULightProbe;
      const wgpuView = new ThreeView(mockCanvas, mockCanvas, {autoStart: false});
      wgpuView.setEnvironmentSH(shData);
      const probe = (wgpuView as any).xrLightProbe;
      assert(
        probe instanceof MockWebGPULightProbe &&
          (wgpuView as any).scene.children.includes(probe) &&
          Math.abs(probe.sh.coefficients[0].x - 0.85) < 1e-5 &&
          probe.visible === true,
        'ThreeJsView.setEnvironmentSH uses registered webgpuLightProbeCtor when present',
      );
      wgpuView.dispose();
    } finally {
      reg.webgpuLightProbeCtor = prevCtor;
    }
  }

  // P1-1 (WEB-09): glTF images[].uri scheme allowlist
  assert(
    sanitizeTextureUri('https://example.com/tex.png') ===
      'https://example.com/tex.png',
    'sanitizeTextureUri allows https:// URIs',
  );
  assert(
    sanitizeTextureUri('blob:https://example.com/1234') ===
      'blob:https://example.com/1234',
    'sanitizeTextureUri allows blob: URIs',
  );
  assert(
    sanitizeTextureUri('data:image/png;base64,iVBORw0KGgo=') !== null &&
      sanitizeTextureUri('data:image/jpeg;base64,/9j/') !== null &&
      sanitizeTextureUri('data:image/webp;base64,UklGR') !== null &&
      sanitizeTextureUri('data:image/ktx2;base64,AAAA') !== null,
    'sanitizeTextureUri allows raster/compressed data:image/* URIs',
  );
  assert(
    sanitizeTextureUri('textures/albedo.png') === 'textures/albedo.png',
    'sanitizeTextureUri allows clean relative texture paths',
  );
  for (const blockedUri of [
    'javascript:alert(1)',
    'data:image/svg+xml;base64,PHN2Zz4=',
    'data:text/html,<script>alert(1)</script>',
    'file:///etc/passwd',
    '//attacker.example/steal.png',
    '../secrets/key.png',
    'https://example.com/bad\x00.png',
  ]) {
    assert(
      sanitizeTextureUri(blockedUri) === null,
      `sanitizeTextureUri blocks unsafe URI: ${blockedUri.slice(0, 28)}`,
    );
  }

  // 19. Extended Tone Mapping ('neutral' | 'aces' | 'agx' | 'reinhard' | 'none') & Post-Processing (Bloom & Outline)
  const hdrSample: [number, number, number] = [4.0, 1.5, 0.25];
  const tmNeutral = evaluateToneMapping(hdrSample, 'neutral', 1.0);
  const tmAces = evaluateToneMapping(hdrSample, 'aces', 1.0);
  const tmAgx = evaluateToneMapping(hdrSample, 'agx', 1.0);
  const tmReinhard = evaluateToneMapping(hdrSample, 'reinhard', 1.0);
  const tmNone = evaluateToneMapping(hdrSample, 'none', 1.0);
  assert(
    tmNeutral[0] > 0.7 &&
      tmNeutral[0] <= 1.0 &&
      tmAces[0] > 0.8 &&
      tmAces[0] <= 1.0 &&
      tmAgx[0] > 0.6 &&
      tmAgx[0] <= 1.0 &&
      Math.abs(tmReinhard[0] - 4.0 / 5.0) < 1e-4 &&
      tmNone[0] === 1.0,
    `evaluateToneMapping supports neutral (${tmNeutral[0].toFixed(3)}), aces (${tmAces[0].toFixed(3)}), agx (${tmAgx[0].toFixed(3)}), reinhard (${tmReinhard[0].toFixed(3)}), and none (${tmNone[0].toFixed(3)})`,
  );
  viewInstance.setToneMapping('aces');
  assert(
    viewInstance.getToneMapping() === 'aces',
    'ThreeView.setToneMapping("aces") updates toneMapping mode',
  );
  viewInstance.setToneMapping('agx');
  assert(
    viewInstance.getToneMapping() === 'agx',
    'ThreeView.setToneMapping("agx") updates toneMapping mode',
  );
  viewInstance.setToneMapping(' ACES ' as ToneMappingMode);
  assert(
    viewInstance.getToneMapping() === 'aces',
    'ThreeView.setToneMapping normalizes case and whitespace ("ACES" -> "aces")',
  );
  viewInstance.setToneMapping('bogus' as ToneMappingMode);
  assert(
    viewInstance.getToneMapping() === 'neutral',
    'ThreeView.setToneMapping falls back to "neutral" for unknown modes',
  );
  assert(
    normalizeToneMapping(null) === 'neutral' &&
      normalizeToneMapping('Reinhard') === 'reinhard',
    'normalizeToneMapping maps null to neutral and lowercases known modes',
  );
  assert(
    toneMappingShaderIndex('neutral') === 0 &&
      toneMappingShaderIndex('reinhard') === 1 &&
      toneMappingShaderIndex('none') === 2 &&
      toneMappingShaderIndex('aces') === 3 &&
      toneMappingShaderIndex('agx') === 4 &&
      toneMappingShaderIndex('bogus') === 0,
    'toneMappingShaderIndex pins the applyToneMapping mode indices',
  );
  // Cross-platform golden values (identical in the Kotlin and Swift tests).
  const toneGoldens: Array<[ToneMappingMode, [number, number, number]]> = [
    ['neutral', [0.983256, 0.554125, 0.33956]],
    ['aces', [0.934211, 0.780548, 0.215326]],
    ['agx', [0.907921, 0.704809, 0.389573]],
    ['reinhard', [0.8, 0.6, 0.2]],
    ['none', [1.0, 1.0, 0.25]],
  ];
  for (const [mode, want] of toneGoldens) {
    const got = evaluateToneMapping(hdrSample, mode, 1.0);
    assert(
      got.every((v, i) => Math.abs(v - want[i]) < 1e-5),
      `evaluateToneMapping(${mode}) golden value [${got.map((v) => v.toFixed(6))}]`,
    );
    const zeros = [
      evaluateToneMapping([NaN, -1, 0], mode, 1.0),
      evaluateToneMapping([4, 1.5, 0.25], mode, 0),
    ];
    assert(
      zeros.every((c) => c.every((v) => v === 0)),
      `evaluateToneMapping(${mode}) maps NaN/negative input and exposure 0 to black`,
    );
    let prev = -1;
    let monotonic = true;
    for (const x of [0.01, 0.1, 0.18, 0.5, 1, 2, 4, 16]) {
      const y = evaluateToneMapping([x, x, x], mode, 1.0)[0];
      if (y < prev - 1e-9) monotonic = false;
      prev = y;
    }
    assert(monotonic, `evaluateToneMapping(${mode}) is monotonic in luminance`);
  }

  {
    // Regression test: mat3NormalFromMat4 must return the column-major
    // inverse-transpose (so a pure rotation R_y(theta) * R_x(-90 deg) maps
    // local +Z [0, 0, 1] to world +Y [0, 1, 0] at every turntable angle).
    const rxMinus90 = new Float32Array([
      1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1,
    ]);
    const cosT = Math.cos(1.1);
    const sinT = Math.sin(1.1);
    const ryTurntable = new Float32Array([
      cosT,
      0,
      -sinT,
      0,
      0,
      1,
      0,
      0,
      sinT,
      0,
      cosT,
      0,
      0,
      0,
      0,
      1,
    ]);
    const combinedRot = mat4Create();
    mat4Multiply(combinedRot, ryTurntable, rxMinus90);
    const nMat = new Float32Array(9);
    mat3NormalFromMat4(nMat, combinedRot);
    // Transform local +Z normal [0, 0, 1] -> column 2 of nMat: [nMat[6], nMat[7], nMat[8]]
    assert(
      Math.abs(nMat[6]) < 1e-6 &&
        Math.abs(nMat[7] - 1.0) < 1e-6 &&
        Math.abs(nMat[8]) < 1e-6,
      'mat3NormalFromMat4 preserves world +Y normal for R_y(theta) * R_x(-90 deg) across turntable rotation',
    );
  }

  // 20. Analytic Two-Bone & FABRIK Inverse Kinematics (ikPlugin & THREE.IKSolver)
  const q90z = quatFromUnitVectors([1, 0, 0], [0, 1, 0]);
  assert(
    Math.abs(q90z[2] - Math.sin(Math.PI / 4)) < 1e-4 &&
      Math.abs(q90z[3] - Math.cos(Math.PI / 4)) < 1e-4,
    'quatFromUnitVectors rotates +X onto +Y by +90 deg around +Z',
  );
  const q180 = quatFromUnitVectors([1, 0, 0], [-1, 0, 0]);
  const q180Len = Math.hypot(q180[0], q180[1], q180[2], q180[3]);
  assert(
    Math.abs(q180Len - 1.0) < 1e-4 && Math.abs(q180[3]) < 1e-4,
    'quatFromUnitVectors handles 180-degree opposite vectors cleanly',
  );

  const twoBone = solveTwoBoneIK(
    [0, 0, 0],
    [0, 0.5, 0],
    [0, 1.0, 0],
    [0.5, 0.5, 0],
    [0, 1, 0],
  );
  const d1 = Math.hypot(
    twoBone.midPos[0],
    twoBone.midPos[1],
    twoBone.midPos[2],
  );
  const d2 = Math.hypot(
    twoBone.effectorPos[0] - twoBone.midPos[0],
    twoBone.effectorPos[1] - twoBone.midPos[1],
    twoBone.effectorPos[2] - twoBone.midPos[2],
  );
  const errTwoBone = Math.hypot(
    twoBone.effectorPos[0] - 0.5,
    twoBone.effectorPos[1] - 0.5,
    twoBone.effectorPos[2],
  );
  assert(
    Math.abs(d1 - 0.5) < 1e-4 && Math.abs(d2 - 0.5) < 1e-4 && errTwoBone < 1e-4,
    `solveTwoBoneIK reaches target [0.5, 0.5, 0] while preserving bone lengths (${d1.toFixed(3)}, ${d2.toFixed(3)})`,
  );

  const fabrik = solveFABRIK(
    [
      [0, 0, 0],
      [0, 0.4, 0],
      [0, 0.8, 0],
      [0, 1.2, 0],
    ],
    [0.6, 0.6, 0.2],
    12,
    1e-4,
  );
  const endPos = fabrik.positions[3];
  const fabrikErr = Math.hypot(
    endPos[0] - 0.6,
    endPos[1] - 0.6,
    endPos[2] - 0.2,
  );
  assert(
    fabrikErr < 1e-3 && fabrik.rotations.length === 3,
    `solveFABRIK 4-joint chain converges within 1mm (err=${fabrikErr.toFixed(5)})`,
  );

  ikPlugin.onRegister?.();
  assert(
    Boolean(THREE.IKSolver) &&
      typeof IKSolver.solveTwoBone === 'function' &&
      typeof THREE.IKSolver.solveTwoBone === 'function' &&
      typeof THREE.IKSolver.solveFABRIK === 'function' &&
      typeof THREE.IKSolver.parseIKTrait === 'function',
    'THREE.IKSolver is exposed in three-author sandbox API when ikPlugin is registered',
  );
  const ikTrait = parseIKTrait({
    solver: 'two-bone',
    root: 'Shoulder',
    mid: 'Elbow',
    effector: 'Wrist',
    target: 'TargetOrb',
    pole: [0, 1, -0.5],
    iterations: 10,
  });
  assert(
    ikTrait !== null &&
      ikTrait.solver === 'two-bone' &&
      ikTrait.root === 'Shoulder' &&
      ikTrait.mid === 'Elbow' &&
      ikTrait.effector === 'Wrist' &&
      ikTrait.target === 'TargetOrb' &&
      Array.isArray(ikTrait.pole) &&
      ikTrait.iterations === 10,
    'parseIKTrait normalizes two-bone IK trait configuration',
  );
  assert(
    ikPlugin.name === 'ik' && typeof ikPlugin.onUpdate === 'function',
    'ikPlugin exposes ThreeLivePlugin onUpdate hook',
  );
  {
    const mkBoneMesh = (
      name: string,
      pos: [number, number, number],
      xr?: Record<string, unknown>,
    ) => {
      const m = new Float32Array(16);
      m[0] = m[5] = m[10] = m[15] = 1;
      m[12] = pos[0];
      m[13] = pos[1];
      m[14] = pos[2];
      return {
        name,
        modelMatrix: m,
        extras: xr ? {xr} : {},
      };
    };
    const shoulder = mkBoneMesh('Shoulder', [0, 0, 0]);
    const elbow = mkBoneMesh('Elbow', [0, 0.5, 0]);
    const wrist = mkBoneMesh('Wrist', [0, 1.0, 0], {
      ik: {
        solver: 'two-bone',
        root: 'Shoulder',
        mid: 'Elbow',
        effector: 'Wrist',
        target: 'hand-right',
        pole: [0, 1, 0],
        weight: 0.5,
      },
    });
    const mockViewer = {
      meshes: [shoulder, elbow, wrist],
      handPoses: {right: [0.5, 0.5, 0]},
    } as unknown as Parameters<NonNullable<typeof ikPlugin.onUpdate>>[0];
    for (let f = 0; f < 10; f++) {
      ikPlugin.onUpdate?.(mockViewer, 0.016);
    }
    const len1 = Math.hypot(
      elbow.modelMatrix[12] - shoulder.modelMatrix[12],
      elbow.modelMatrix[13] - shoulder.modelMatrix[13],
      elbow.modelMatrix[14] - shoulder.modelMatrix[14],
    );
    const len2 = Math.hypot(
      wrist.modelMatrix[12] - elbow.modelMatrix[12],
      wrist.modelMatrix[13] - elbow.modelMatrix[13],
      wrist.modelMatrix[14] - elbow.modelMatrix[14],
    );
    assert(
      Math.abs(len1 - 0.5) < 1e-4 &&
        Math.abs(len2 - 0.5) < 1e-4 &&
        wrist.modelMatrix[12] > 0.1,
      `ikPlugin.onUpdate preserves bone lengths (${len1.toFixed(3)}, ${len2.toFixed(3)}) across multi-frame weight<1 blending and resolves 'hand-right' target`,
    );
  }

  // 20b. IK regression and edge-case coverage.
  {
    const finite3 = (p: readonly number[]) =>
      Number.isFinite(p[0]) && Number.isFinite(p[1]) && Number.isFinite(p[2]);
    const dist = (a: readonly number[], b: readonly number[]) =>
      Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

    // Named pole (`pole` or `poleTarget` alias) in both parsers.
    for (const parse of [parseIKTrait, IKSolver.parseIKTrait]) {
      const named = parse({root: 'A', effector: 'C', target: 'T', pole: 'P'});
      const alias = parse({
        root: 'A',
        effector: 'C',
        target: 'T',
        poleTarget: 'P',
      });
      const legacy = parse({target: 'T', poleTarget: 'P', chainLength: 2});
      assert(
        named?.pole === 'P' && alias?.pole === 'P' && legacy === null,
        'parseIKTrait accepts a named pole / poleTarget alias and rejects the root-less schema',
      );
    }

    const mkBone = (
      name: string,
      pos: [number, number, number],
      xr?: Record<string, unknown>,
    ) => {
      const m = new Float32Array(16);
      m[0] = m[5] = m[10] = m[15] = 1;
      m[12] = pos[0];
      m[13] = pos[1];
      m[14] = pos[2];
      return {name, modelMatrix: m, extras: xr ? {xr} : {}};
    };
    type IKViewer = Parameters<NonNullable<typeof ikPlugin.onUpdate>>[0];
    const pos = (m: {modelMatrix: Float32Array}) => [
      m.modelMatrix[12],
      m.modelMatrix[13],
      m.modelMatrix[14],
    ];

    // Named pole resolves through scene meshes and picks the bend side.
    for (const pz of [1, -1]) {
      const shoulder = mkBone('Shoulder', [0, 0, 0]);
      const elbow = mkBone('Elbow', [0, 0.5, 0]);
      const pole = mkBone('ElbowPole', [0, 0.25, pz]);
      const wrist = mkBone('Wrist', [0, 1, 0], {
        ik: {
          root: 'Shoulder',
          mid: 'Elbow',
          effector: 'Wrist',
          target: [0.5, 0.5, 0],
          pole: 'ElbowPole',
        },
      });
      ikPlugin.onUpdate?.(
        {meshes: [shoulder, elbow, pole, wrist]} as unknown as IKViewer,
        0.016,
      );
      assert(
        Math.sign(elbow.modelMatrix[14]) === pz &&
          dist(pos(wrist), [0.5, 0.5, 0]) < 1e-3,
        `ikPlugin resolves named pole 'ElbowPole' (z=${pz}) and bends the elbow toward it`,
      );
    }

    // Missing joint names warn once instead of silently doing nothing.
    {
      const warnings: string[] = [];
      const origWarn = console.warn;
      console.warn = (...args: unknown[]) => {
        warnings.push(args.map(String).join(' '));
      };
      try {
        const shoulder = mkBone('Shoulder', [0, 0, 0]);
        const wrist = mkBone('Wrist', [0, 1, 0], {
          ik: {
            root: 'Shoulder',
            mid: 'Elbow',
            effector: 'Wrist',
            target: [1, 0, 0],
          },
        });
        const viewer = {meshes: [shoulder, wrist]} as unknown as IKViewer;
        ikPlugin.onUpdate?.(viewer, 0.016);
        ikPlugin.onUpdate?.(viewer, 0.016);
      } finally {
        console.warn = origWarn;
      }
      assert(
        warnings.length === 1 && warnings[0].includes("'Elbow'"),
        `ikPlugin warns once when a chain joint is missing (${warnings.length} warnings)`,
      );
    }

    // World-space hand targets are mapped into scene space via modelRootMatrix.
    {
      const shoulder = mkBone('Shoulder', [0, 0, 0]);
      const elbow = mkBone('Elbow', [0, 0.5, 0]);
      const wrist = mkBone('Wrist', [0, 1, 0], {
        ik: {
          root: 'Shoulder',
          mid: 'Elbow',
          effector: 'Wrist',
          target: 'hand-right',
          pole: [0, 1, 0],
        },
      });
      const root = mat4Create();
      root[12] = 10;
      ikPlugin.onUpdate?.(
        {
          meshes: [shoulder, elbow, wrist],
          handPoses: {right: [10.5, 0.5, 0]},
          modelRootMatrix: root,
        } as unknown as IKViewer,
        0.016,
      );
      assert(
        dist(pos(wrist), [0.5, 0.5, 0]) < 1e-3,
        `ikPlugin maps world hand target through inverse modelRootMatrix (wrist=${pos(wrist).map((v) => v.toFixed(3))})`,
      );
    }

    // Weighted blending never collapses a bone to zero length.
    {
      const root = mkBone('Root', [0, 0, 0]);
      const tip = mkBone('Tip', [0, 1, 0], {
        ik: {
          root: 'Root',
          effector: 'Tip',
          target: [0, -5, 0],
          solver: 'fabrik',
          weight: 0.5,
        },
      });
      ikPlugin.onUpdate?.({meshes: [root, tip]} as unknown as IKViewer, 0.016);
      const len = dist(pos(tip), pos(root));
      assert(
        Math.abs(len - 1) < 1e-4,
        `ikPlugin weight=0.5 mirrored blend keeps bone length (${len.toFixed(4)})`,
      );
    }

    // solveTwoBoneIK edge cases.
    const unreach = solveTwoBoneIK(
      [0, 0, 0],
      [0, 0.5, 0],
      [0, 1, 0],
      [3, 0, 0],
    );
    assert(
      Math.abs(dist(unreach.effectorPos, [0, 0, 0]) - (1 - 1e-5)) < 1e-4 &&
        Math.abs(dist(unreach.midPos, [0, 0, 0]) - 0.5) < 1e-4 &&
        Math.abs(dist(unreach.effectorPos, unreach.midPos) - 0.5) < 1e-4 &&
        unreach.effectorPos[0] > 0.999,
      'solveTwoBoneIK unreachable target stretches straight toward it with lengths preserved',
    );
    const atRoot = solveTwoBoneIK([0, 0, 0], [0, 0.6, 0], [0, 1, 0], [0, 0, 0]);
    assert(
      finite3(atRoot.midPos) &&
        finite3(atRoot.effectorPos) &&
        Math.abs(dist(atRoot.effectorPos, [0, 0, 0]) - 0.2) < 1e-3,
      'solveTwoBoneIK target at root folds to |l1-l2| without NaN',
    );
    const zeroBone = solveTwoBoneIK([0, 0, 0], [0, 0, 0], [0, 1, 0], [1, 0, 0]);
    assert(
      zeroBone.rootRotation.join() === '0,0,0,1' &&
        zeroBone.midRotation.join() === '0,0,0,1' &&
        zeroBone.effectorPos.join() === '0,1,0',
      'solveTwoBoneIK zero-length bone returns identity rotations and unchanged positions',
    );
    const colinear = solveTwoBoneIK(
      [0, 0, 0],
      [0, 0.5, 0],
      [0, 1, 0],
      [0.5, 0.5, 0],
      [1, 1, 0],
    );
    assert(
      finite3(colinear.midPos) &&
        Math.abs(colinear.midPos[2]) > 0.1 &&
        dist(colinear.effectorPos, [0.5, 0.5, 0]) < 1e-4,
      'solveTwoBoneIK pole colinear with target uses a perpendicular fallback bend',
    );
    const nanT = solveTwoBoneIK([0, 0, 0], [0, 0.5, 0], [0, 1, 0], [NaN, 0, 0]);
    assert(
      finite3(nanT.midPos) &&
        finite3(nanT.effectorPos) &&
        nanT.rootRotation.every(Number.isFinite) &&
        dist(nanT.effectorPos, [0, 0, 0]) < 1e-3,
      'solveTwoBoneIK NaN target folds to minDist without NaN output',
    );

    // solveFABRIK edge cases.
    const fUnreach = solveFABRIK(
      [
        [0, 0, 0],
        [0, 1, 0],
        [0, 2, 0],
      ],
      [5, 0, 0],
    );
    assert(
      fUnreach.iterations === 1 &&
        dist(fUnreach.positions[1], [1, 0, 0]) < 1e-6 &&
        dist(fUnreach.positions[2], [2, 0, 0]) < 1e-6,
      'solveFABRIK unreachable target yields a straight collinear chain in 1 iteration',
    );
    const fZero = solveFABRIK(
      [
        [0, 0, 0],
        [0, 0, 0],
      ],
      [1, 0, 0],
    );
    assert(
      fZero.positions.every((p) => dist(p, [0, 0, 0]) < 1e-9) &&
        fZero.iterations <= 32,
      'solveFABRIK zero total length collapses to root and terminates',
    );
    const stuck: Array<[number, number, number]> = [
      [0, 0, 0],
      [0, 1, 0],
    ];
    const itersFor = (n: number) =>
      solveFABRIK(stuck, [0, 0.5, 0], n).iterations;
    assert(
      itersFor(0) === 1 && itersFor(1000) === 32 && itersFor(NaN) === 8,
      `solveFABRIK clamps maxIterations 0/1000/NaN to 1/32/8 (${itersFor(0)}/${itersFor(1000)}/${itersFor(NaN)})`,
    );
    assert(
      solveFABRIK(
        [
          [0, 0, 0],
          [0, 1, 0],
          [1, 1, 0],
        ],
        [1, 1, 0],
      ).iterations === 0,
      'solveFABRIK already-converged chain reports iterations === 0',
    );
  }

  // 20c. IK on the glTF node graph: mesh-less Group joints, rotations, and
  // child meshes following their joints.
  {
    const ident = () => {
      const m = new Float32Array(16);
      m[0] = m[5] = m[10] = m[15] = 1;
      return m;
    };
    type V3 = [number, number, number];
    const mkViewer = (target: V3, solver: string, weight = 1) => {
      // 0 Shoulder (group) -> 1 Forearm (group) -> 2 Wrist (mesh); 3 UpperLink (mesh) under Shoulder.
      const nodes = [
        {name: 'Shoulder', translation: [0, 0, 0], children: [1, 3]},
        {name: 'Forearm', translation: [0, 1, 0], children: [2]},
        {name: 'Wrist', translation: [0, 1, 0], mesh: 0},
        {name: 'UpperLink', translation: [0, 0.5, 0], mesh: 1},
      ];
      const initialNodeTransforms = nodes.map((n) => ({
        t: n.translation as V3,
        r: [0, 0, 0, 1] as [number, number, number, number],
        s: [1, 1, 1] as V3,
      }));
      const worldMatrices = [ident(), ident(), ident(), ident()];
      worldMatrices[1][13] = 1;
      worldMatrices[2][13] = 2;
      worldMatrices[3][13] = 0.5;
      const wrist = {
        name: 'Wrist',
        nodeIndex: 2,
        transform: Float32Array.from(worldMatrices[2]),
        normalMatrix: new Float32Array(9),
        userData: {
          xr: {
            ik: {
              root: 'Shoulder',
              mid: 'Forearm',
              effector: 'Wrist',
              target,
              solver,
              weight,
              pole: [1, 0, 0],
            },
          },
        },
      };
      const link = {
        name: 'UpperLink',
        nodeIndex: 3,
        transform: Float32Array.from(worldMatrices[3]),
        normalMatrix: new Float32Array(9),
      };
      return {
        viewer: {
          gltf: {nodes, scenes: [{nodes: [0]}]},
          initialNodeTransforms,
          worldMatrices,
          meshes: [wrist, link],
        },
        wrist,
        link,
      };
    };
    type IKViewer2 = Parameters<NonNullable<typeof ikPlugin.onUpdate>>[0];
    const p3 = (m: Float32Array): V3 => [m[12], m[13], m[14]];
    for (const solver of ['two-bone', 'fabrik']) {
      const {viewer, wrist, link} = mkViewer([1, 1, 0], solver);
      const warn = console.warn;
      let warned = 0;
      console.warn = () => warned++;
      ikPlugin.onUpdate?.(viewer as unknown as IKViewer2, 0.016);
      ikPlugin.onUpdate?.(viewer as unknown as IKViewer2, 0.016);
      console.warn = warn;
      const w = p3(wrist.transform);
      const elbow = p3(viewer.worldMatrices[1]);
      const l = p3(link.transform);
      const shoulderRot = viewer.worldMatrices[0];
      assert(
        warned === 0 &&
          Math.hypot(w[0] - 1, w[1] - 1, w[2]) < 2e-3 &&
          Math.abs(Math.hypot(...elbow) - 1) < 1e-4 &&
          Math.abs(
            Math.hypot(w[0] - elbow[0], w[1] - elbow[1], w[2] - elbow[2]) - 1,
          ) < 1e-4,
        `${solver}: node-graph IK reaches the target through mesh-less Group joints (wrist ${w.map((v) => v.toFixed(3))})`,
      );
      // UpperLink sits halfway along the Shoulder->Forearm bone in rest pose,
      // so after the Shoulder rotates it must stay halfway along the new bone.
      assert(
        Math.hypot(
          l[0] - elbow[0] / 2,
          l[1] - elbow[1] / 2,
          l[2] - elbow[2] / 2,
        ) < 1e-4 &&
          // The pole bends the two-bone elbow to +X, so the Shoulder must rotate.
          (solver !== 'two-bone' || Math.abs(shoulderRot[0] - 1) > 1e-3),
        `${solver}: child meshes follow the rotated joint (UpperLink ${l.map((v) => v.toFixed(3))})`,
      );
    }
    {
      const {viewer, wrist} = mkViewer([1, 1, 0], 'two-bone', 0);
      ikPlugin.onUpdate?.(viewer as unknown as IKViewer2, 0.016);
      const w = p3(wrist.transform);
      assert(
        Math.abs(w[0]) < 1e-6 && Math.abs(w[1] - 2) < 1e-6,
        'weight 0 leaves the node-graph chain in its rest pose',
      );
      const half = mkViewer([1, 1, 0], 'two-bone', 0.5);
      ikPlugin.onUpdate?.(half.viewer as unknown as IKViewer2, 0.016);
      const hw = p3(half.wrist.transform);
      const he = p3(half.viewer.worldMatrices[1]);
      assert(
        Math.abs(Math.hypot(...he) - 1) < 1e-4 &&
          Math.abs(
            Math.hypot(hw[0] - he[0], hw[1] - he[1], hw[2] - he[2]) - 1,
          ) < 1e-4 &&
          hw[0] > 0.05 &&
          Math.hypot(hw[0] - 1, hw[1] - 1, hw[2]) > 1e-2,
        'weight 0.5 blends joint rotations by slerp and keeps bone lengths',
      );
    }
  }

  // 21. Exposure & Distance-Based Level of Detail (lodPlugin & LodController)
  {
    const instView = new ThreeView(mockCanvas, mockCanvas, {
      autoRotate: false,
      autoStart: false,
    });

    // Exposure is a pre-tone-mapping multiplier, independent of IBL strength.
    instView.setExposure(2);
    const exp2 = instView.getExposure();
    instView.setExposure(Number.NaN);
    assert(
      exp2 === 2 && instView.getExposure() === 1,
      'setExposure stores a finite linear exposure (NaN -> 1) read back by getExposure',
    );
    instView.setExposure(1);

    // 25. Distance-Based Level of Detail (lodPlugin & LodController)
    {
      registerPlugin(lodPlugin);
      const lodScene = new THREE.Scene();
      const lod = new THREE.LOD();
      lod.name = 'LodStatue';
      const m0 = new THREE.Mesh(
        new THREE.BoxGeometry(1, 1, 1),
        new THREE.MeshStandardMaterial({color: 0x38bdf8}),
      );
      m0.name = 'LodStatue_L0';
      const m1 = new THREE.Mesh(
        new THREE.BoxGeometry(0.8, 0.8, 0.8),
        new THREE.MeshStandardMaterial({color: 0x22c55e}),
      );
      m1.name = 'LodStatue_L1';
      lod.addLevel(m0, 0);
      lod.addLevel(m1, 5);
      lod.userData.xr = {
        lod: {distances: [0, 5], cullDistance: 15, hysteresis: 0.05},
      };
      lodScene.add(lod);
      const lodGlb = parseGLB(lodScene.toGLB().buffer);
      await instView.loadModel(lodGlb);
      const ctrl = getLodController(instView);
      assert(
        ctrl !== undefined && ctrl.getGroups().length === 1,
        'lodPlugin registers LodController on ThreeView with 1 LOD group',
      );
      instView.setOrbitLimits({minDistance: 0.1, maxDistance: 100});
      instView.setTarget(0, 0, 0);
      instView.setCamera(0, 0, 2.0);
      instView.jumpCameraToGoal();
      lodPlugin.onUpdate?.(instView, 1 / 60);
      const activeNear = ctrl!.getActiveLevel('LodStatue');
      const visNear0 = instView.meshes[0]?.visible;
      const visNear1 = instView.meshes[1]?.visible;

      instView.setCamera(0, 0, 8.0);
      instView.jumpCameraToGoal();
      lodPlugin.onUpdate?.(instView, 1 / 60);
      const activeFar = ctrl!.getActiveLevel('LodStatue');
      const visFar0 = instView.meshes[0]?.visible;
      const visFar1 = instView.meshes[1]?.visible;

      instView.setCamera(0, 0, 20.0);
      instView.jumpCameraToGoal();
      lodPlugin.onUpdate?.(instView, 1 / 60);
      const activeCulled = ctrl!.getActiveLevel('LodStatue');
      const visCulled0 = instView.meshes[0]?.visible;
      const visCulled1 = instView.meshes[1]?.visible;

      ctrl!.forceLodLevel('LodStatue', 0);
      const activeForced = ctrl!.getActiveLevel('LodStatue');
      const visForced0 = instView.meshes[0]?.visible;
      const visForced1 = instView.meshes[1]?.visible;
      ctrl!.forceLodLevel('LodStatue', null);

      assert(
        activeNear === 0 &&
          visNear0 === true &&
          visNear1 === false &&
          activeFar === 1 &&
          visFar0 === false &&
          visFar1 === true &&
          activeCulled === -1 &&
          visCulled0 === false &&
          visCulled1 === false &&
          activeForced === 0 &&
          visForced0 === true &&
          visForced1 === false,
        'LodController switches ThreeView child mesh visibility across near, far, culled, and forced LOD levels',
      );
    }
  }

  // ---------------------------------------------------------------------------
  // Room Orbit, Single-Sided Back-Face Culling & Wall Contact-Shadow Regression
  // ---------------------------------------------------------------------------
  {
    const cullEvents: string[] = [];
    const cullGl: any = new Proxy(
      {
        CULL_FACE: 0x0b44,
        BACK: 0x0405,
        CW: 0x0900,
        CCW: 0x0901,
        TRIANGLES: 4,
        UNSIGNED_SHORT: 5123,
        FLOAT: 5126,
        ARRAY_BUFFER: 34962,
        ELEMENT_ARRAY_BUFFER: 34963,
        STATIC_DRAW: 35044,
        DEPTH_TEST: 2929,
        COLOR_BUFFER_BIT: 16384,
        DEPTH_BUFFER_BIT: 256,
        canvas: mockCanvas,
        enable: (cap: number) => {
          if (cap === 0x0b44) cullEvents.push('enable');
        },
        disable: (cap: number) => {
          if (cap === 0x0b44) cullEvents.push('disable');
        },
        frontFace: (mode: number) => {
          cullEvents.push(mode === 0x0900 ? 'cw' : 'ccw');
        },
        cullFace: () => {},
        createProgram: () => ({}),
        createShader: () => ({}),
        createBuffer: () => ({}),
        createVertexArray: () => ({}),
        createFramebuffer: () => null,
        getShaderParameter: () => true,
        getProgramParameter: () => true,
        getUniformLocation: () => ({}),
      },
      {
        get(t, p) {
          return p in t ? (t as any)[p] : () => {};
        },
      },
    );
    const roomScene = new THREE.Scene();
    const ceilingMat = new THREE.MeshStandardMaterial({
      name: 'RoomCeilingMat',
      color: 0xf4ebe0,
      side: THREE.FrontSide,
    });
    assert(
      ceilingMat.doubleSided === false && ceilingMat.side === THREE.FrontSide,
      'side: THREE.FrontSide sets material.doubleSided === false',
    );
    const defaultMat = new THREE.MeshStandardMaterial({color: 0xcccccc});
    assert(
      defaultMat.doubleSided === false && defaultMat.side === THREE.FrontSide,
      'default MeshStandardMaterial uses FrontSide (doubleSided === false)',
    );
    const defaultPhys = new THREE.MeshPhysicalMaterial({color: 0xdddddd});
    assert(
      defaultPhys.doubleSided === false && defaultPhys.side === THREE.FrontSide,
      'default MeshPhysicalMaterial uses FrontSide (doubleSided === false)',
    );
    const doubleMat = new THREE.MeshStandardMaterial({
      name: 'ExplicitDoubleSided',
      color: 0xaaaaaa,
      side: THREE.DoubleSide,
    });
    const doubleBoolMat = new THREE.MeshPhysicalMaterial({
      name: 'ExplicitDoubleSidedBool',
      color: 0x999999,
      doubleSided: true,
    });
    assert(
      doubleMat.doubleSided === true &&
        doubleMat.side === THREE.DoubleSide &&
        doubleBoolMat.doubleSided === true &&
        doubleBoolMat.side === THREE.DoubleSide,
      'explicit side: THREE.DoubleSide and doubleSided: true opt in to doubleSided === true',
    );

    const ceiling = new THREE.Mesh(new THREE.PlaneGeometry(5, 5), ceilingMat);
    ceiling.name = 'Bedroom_Ceiling';
    ceiling.rotation.x = Math.PI / 2;
    ceiling.position.set(0, 2.68, 0);
    roomScene.add(ceiling);

    const wall = new THREE.Mesh(
      new THREE.BoxGeometry(4.6, 2.68, 0.12),
      defaultMat,
    );
    wall.name = 'BackWall_CenterPier';
    wall.position.set(0, 1.34, -1.66);
    roomScene.add(wall);

    const floor = new THREE.Mesh(
      new THREE.BoxGeometry(4.6, 0.02, 4.6),
      defaultMat,
    );
    floor.name = 'Hardwood_Plank_Floor';
    floor.position.set(0, -0.01, 0.6);
    roomScene.add(floor);

    const bed = new THREE.Mesh(
      new THREE.BoxGeometry(1.8, 0.65, 1.8),
      defaultMat,
    );
    bed.name = 'Master_Bed';
    bed.position.set(0, 0.325, -0.5);
    roomScene.add(bed);

    const curtain = new THREE.Mesh(new THREE.PlaneGeometry(1, 2), doubleMat);
    curtain.name = 'Window_Curtain';
    curtain.position.set(-2.1, 1.0, 0);
    roomScene.add(curtain);

    const roomGlb = parseGLB(roomScene.toGLB());
    assert(
      roomGlb.gltf.materials[0].doubleSided === false &&
        roomGlb.gltf.materials[1].doubleSided === false &&
        roomGlb.gltf.materials[2].doubleSided === true,
      'scene.toGLB() exports doubleSided: false by default and doubleSided: true when explicitly opted in',
    );

    const cullCanvas: any = {
      ...mockCanvas,
      getContext: () => cullGl,
    };
    const roomView = new ThreeView(cullCanvas, cullCanvas, {autoStart: false});
    await roomView.loadGLBData(roomGlb);
    roomView.render();

    // Interior camera suppression of turntable auto-rotate
    roomView.setAutoRotate(true);
    roomView.setAutoRotateSpeed(Math.PI / 2);
    roomView.setAutoRotateDelay(0);
    roomView.setTarget(0, -0.04, 0.06);
    roomView.setCamera(333, 88, 3.3);
    roomView.jumpCameraToGoal();
    roomView.resetTurntableRotation(0);
    roomView.stepFrame(0.1);
    assert(
      roomView.turntableRotation === 0 && roomView.isAutoRotateBlockedByBounds() === true,
      'autoRotate pauses turntableRotation while camera eye is inside room swept bounds',
    );

    // Zooming outside the room resumes turntable auto-rotate
    roomView.setTarget(0, 1.34, 0.35);
    roomView.setCamera(0, 65, 9.5);
    roomView.jumpCameraToGoal();
    assert(
      roomView.isAutoRotateBlockedByBounds() === false,
      'isAutoRotateBlockedByBounds returns false once camera orbits outside room swept bounds',
    );
    roomView.stepFrame(0.1);
    assert(
      Math.abs(roomView.turntableRotation - (Math.PI / 2) * 0.1) < 1e-4,
      'autoRotate resumes turntableRotation once camera orbits outside room swept bounds',
    );

    // Explicitly toggling setAutoRotate(true) starts immediately even with non-zero autoRotateDelay
    roomView.setAutoRotate(false);
    roomView.setAutoRotateDelay(3000);
    (roomView as any).lastInteractTime = performance.now();
    roomView.resetTurntableRotation(0);
    roomView.setAutoRotate(true);
    roomView.stepFrame(0.1);
    assert(
      Math.abs(roomView.turntableRotation - (Math.PI / 2) * 0.1) < 1e-4,
      'setAutoRotate(true) clears stale lastInteractTime so rotation begins immediately',
    );

    // Raycast from above skips single-sided downward-facing ceiling and picks Master_Bed!
    roomView.resetTurntableRotation(0);
    roomView.setTarget(0, 0.325, -0.5);
    roomView.setCamera(0, 85, 6.0);
    roomView.jumpCameraToGoal();
    const pickFromAbove = roomView.raycastFromScreenPoint(200, 200);
    assert(
      pickFromAbove?.meshName === 'Master_Bed',
      `raycastFromScreenPoint sees through back-culled FrontSide ceiling to Master_Bed (got ${pickFromAbove?.meshName})`,
    );
    roomView.dispose();
  }

  // <three-live section-plane>: ThreeJsView binds local clipping planes on model materials
  {
    const secAttrs = new Map<string, string>();
    const secContainer: any = {
      ...mockCanvas,
      getAttribute: (n: string) => secAttrs.get(n) ?? null,
      hasAttribute: (n: string) => secAttrs.has(n),
    };
    const secScene = new THREE.Scene();
    const secBox = new THREE.Mesh(
      new THREE.BoxGeometry(2, 2, 2),
      new THREE.MeshStandardMaterial({color: 0xcccccc}),
    );
    secBox.name = 'SectionBox';
    secScene.add(secBox);
    const secView = new ThreeView(secContainer, mockCanvas, {autoStart: false});
    await secView.loadGLBData(parseGLB(secScene.toGLB()));

    secView.render();
    const mat = (secView.meshes[0]?.object3d as any)?.material;
    assert(
      !mat?.clippingPlanes || mat.clippingPlanes.length === 0,
      'ThreeJsView.render: no section-plane -> clippingPlanes empty',
    );

    secAttrs.set('section-plane', 'y:0.0');
    secView.render();
    assert(
      Array.isArray(mat?.clippingPlanes) &&
        mat.clippingPlanes.length === 1 &&
        Math.abs(mat.clippingPlanes[0].normal.y + 1) < 1e-6 &&
        Math.abs(mat.clippingPlanes[0].constant) < 1e-6,
      '<three-live section-plane="y:0.0"> binds Three.js local clipping plane (-Y, 0) on model materials',
    );

    secAttrs.set('section-plane', 'none');
    secView.render();
    assert(
      !mat?.clippingPlanes || mat.clippingPlanes.length === 0,
      'section-plane="none" clears local clipping planes on model materials',
    );
    secView.dispose();
  }

  // Synthetic AR reticle & partial plugin primitive rendering on ThreeJsView
  {
    const sView = new ThreeView(mockCanvas, mockCanvas, {autoStart: false});
    const sScene = new THREE.Scene();
    sScene.add(
      new THREE.Mesh(
        new THREE.BoxGeometry(1, 1, 1),
        new THREE.MeshStandardMaterial({color: 0x4488ff}),
      ),
    );
    await sView.loadGLBData(parseGLB(sScene.toGLB()));

    const reticle = createARReticleGpu(sView.getGLContext() as any);
    reticle.visible = true;
    (sView.meshes as unknown[]).push(reticle);

    // Also inject a bare minimal external plugin primitive missing optional PBR fields.
    (sView.meshes as unknown[]).push({
      name: '__legacy_plugin_mesh__',
      nodeIndex: -1,
      visible: true,
      transform: mat4Create(),
      normalMatrix: new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]),
      primitives: [
        {
          vao: {},
          indexCount: 3,
          indexType: 5123,
          positions: new Float32Array(9),
          indices: new Uint16Array([0, 1, 2]),
          buffers: [],
        },
      ],
    });

    let renderErr: unknown = null;
    try {
      sView.render();
    } catch (e) {
      renderErr = e;
    }
    const syncedNames: string[] = [];
    sView.scene.traverse((o: any) => {
      if (o.isMesh) syncedNames.push(o.name);
    });
    assert(
      renderErr === null &&
        syncedNames.includes('__xr_reticle__') &&
        syncedNames.includes('__legacy_plugin_mesh__') &&
        reticle.primitives[0].emissiveFactor.length === 3 &&
        reticle.primitives[0].alphaMode === 'BLEND',
      'ThreeJsView.render syncs __xr_reticle__ and partial plugin primitives cleanly without errors',
    );
    sView.dispose();
  }

  // Orbit target clearing (`camera-target="auto"`) and texture readiness.
  {
    const tView = new ThreeView(mockCanvas, mockCanvas, {
      autoRotate: false,
      autoStart: false,
    });
    tView.setTarget(1, 2, 3);
    tView.clearTarget();
    assert(
      tView.getTarget() === null,
      'ThreeView.clearTarget() returns the orbit pivot to bounds.center',
    );
    await tView.loadGLBData({
      gltf: {asset: {version: '2.0'}, meshes: []},
      bin: new ArrayBuffer(0),
    } as any);
    const t1 = Date.now();
    await tView.whenTexturesReady(5000);
    assert(
      Date.now() - t1 < 1000,
      'whenTexturesReady() resolves immediately for models without textures',
    );
    tView.destroy?.();
  }

  // Follow camera (`follow` / `frameFollow`), `section-cap-color` (back-face poché), and `boundsIgnore`.
  {
    const capAttrs = new Map<string, string>();
    let cullOn = false;
    let cullDraws = 0;
    let lastCap: number[] | null = null;
    const capGl = new Proxy(
      {
        CULL_FACE: 0x0b44,
        BACK: 0x0405,
        CCW: 0x0901,
        CW: 0x0900,
        canvas: {width: 400, height: 400},
        getShaderParameter: () => true,
        getProgramParameter: () => true,
        getUniformLocation: (_p: unknown, name: string) => ({name}),
        enable: (cap: number) => {
          if (cap === 0x0b44) cullOn = true;
        },
        disable: (cap: number) => {
          if (cap === 0x0b44) cullOn = false;
        },
        uniform4f: (
          loc: {name?: string} | null,
          x: number,
          y: number,
          z: number,
          w: number,
        ) => {
          if (loc?.name === 'uSectionCapColor') lastCap = [x, y, z, w];
        },
        drawElements: () => {
          if (cullOn) cullDraws++;
        },
      },
      {
        get(t, p) {
          return p in t
            ? (t as Record<PropertyKey, unknown>)[p]
            : () => ({});
        },
      },
    ) as unknown as WebGL2RenderingContext;
    const capCanvas = {
      ...mockCanvas,
      getContext: () => capGl,
    } as unknown as HTMLCanvasElement;
    const capContainer = {
      ...mockCanvas,
      getContext: () => capGl,
      getAttribute: (n: string) => capAttrs.get(n) ?? null,
      hasAttribute: (n: string) => capAttrs.has(n),
    } as unknown as HTMLElement;

    const scene = new THREE.Scene();
    const house = new THREE.Mesh(
      new THREE.BoxGeometry(2, 2, 2),
      new THREE.MeshStandardMaterial({
        color: 0xd9cdb8,
        side: THREE.FrontSide,
      }),
    );
    house.name = 'House';
    scene.add(house);
    const lawn = new THREE.Mesh(
      new THREE.BoxGeometry(40, 0.1, 40),
      new THREE.MeshStandardMaterial({color: 0x4b7042}),
    );
    lawn.name = 'Lawn';
    lawn.position.set(0, -1, 0);
    lawn.userData = {boundsIgnore: true};
    scene.add(lawn);

    const usdzBytes = scene.toUSDZ();
    const usdzStr = new TextDecoder('latin1').decode(usdzBytes);
    assert(
      usdzStr.includes('bool boundsIgnore = 1'),
      'scene.toUSDZ() preserves userData.boundsIgnore in customData.xr',
    );

    const fView = new ThreeView(capContainer, capCanvas, {autoStart: false});
    await fView.loadGLBData(parseGLB(scene.toGLB()));

    // Overlapping loads (context-restore reloads, rapid src swaps): only the
    // newest load's model root may land; a superseded parse is discarded.
    {
      const raceView = new ThreeView(capContainer, capCanvas, {autoStart: false});
      const glbA = parseGLB(scene.toGLB());
      const glbB = parseGLB(scene.toGLB());
      await Promise.all([raceView.loadGLBData(glbA), raceView.loadGLBData(glbB)]);
      let houses = 0;
      raceView.scene.traverse((o) => {
        if (o.name === 'House') houses++;
      });
      assert(houses === 1, `concurrent loadGLBData keeps a single model root (got ${houses})`);
      // clearScene() (e.g. src removed) cancels an in-flight parse.
      const pending = raceView.loadGLBData(parseGLB(scene.toGLB()));
      raceView.clearScene();
      await pending;
      let afterClear = 0;
      raceView.scene.traverse((o) => {
        if (o.name === 'House') afterClear++;
      });
      assert(afterClear === 0, `clearScene cancels an in-flight model load (got ${afterClear})`);
      raceView.destroy();
    }
    assert(
      fView.bounds.radius < 2.5 &&
        Math.abs(fView.bounds.center[0]) < 1e-4 &&
        Math.abs(fView.bounds.center[1]) < 1e-4,
      `boundsIgnore excludes 40m lawn from ThreeView.bounds (got radius=${fView.bounds.radius.toFixed(2)})`,
    );

    // Fallback when every mesh sets boundsIgnore.
    const allIgnoredScene = new THREE.Scene();
    const onlyLawn = new THREE.Mesh(
      new THREE.BoxGeometry(10, 1, 10),
      new THREE.MeshStandardMaterial({color: 0x4b7042}),
    );
    onlyLawn.userData = {xr: {boundsIgnore: true}};
    allIgnoredScene.add(onlyLawn);
    const fallbackView = new ThreeView(capContainer, capCanvas, {
      autoStart: false,
    });
    await fallbackView.loadGLBData(parseGLB(allIgnoredScene.toGLB()));
    assert(
      fallbackView.bounds.radius > 6.5,
      `ThreeView.bounds falls back to full scene bounds when every mesh sets boundsIgnore (radius=${fallbackView.bounds.radius.toFixed(2)})`,
    );
    fallbackView.destroy?.();

    // Follow camera polar-to-elevation conversion, min-distance bypass, and customTarget preservation.
    fView.setTarget(1, 2, 3);
    fView.follow([4, 1.5, -2]);
    fView.frameFollow(90, 0.05, -90);
    fView.jumpCameraToGoal();
    const orbitFp = fView.getCameraOrbit();
    const tgtFp = fView.getCameraTarget();
    assert(
      Math.abs((orbitFp.phi * 180) / Math.PI - 90) < 0.1 &&
        orbitFp.radius <= 0.06 &&
        Math.abs((orbitFp.theta * 180) / Math.PI + 90) < 0.1 &&
        Math.abs(tgtFp.x - 4) < 1e-4 &&
        fView.getTarget()?.[0] === 1,
      'frameFollow(90, 0.05, -90) sets horizontal polar phi=90deg, radius=0.05m, theta=-90deg while keeping customTarget',
    );
    fView.follow(null);
    fView.jumpCameraToGoal();
    const tgtRestored = fView.getCameraTarget();
    assert(
      Math.abs(tgtRestored.x - 1) < 1e-4 &&
        Math.abs(tgtRestored.y - 2) < 1e-4 &&
        fView.getCameraOrbit().radius > 1,
      'follow(null) restores customTarget and initial orbit distance',
    );
    fView.destroy?.();

    // Dollhouse cutaway toggles mesh visibility on ThreeJsView
    const cutScene = new THREE.Scene();
    const cutWall = new THREE.Mesh(
      new THREE.BoxGeometry(2, 2, 2),
      new THREE.MeshStandardMaterial({color: 0xd0c8bc}),
    );
    cutWall.name = 'CutHouse';
    cutWall.userData = {xr: {cutaway: {normal: [0, 0, 1]}}};
    cutScene.add(cutWall);
    const cutCapView = new ThreeView(capContainer, capCanvas, {autoStart: false});
    cutCapView.setInitialCamera(0, 0, 8);
    await cutCapView.loadGLBData(parseGLB(cutScene.toGLB()));
    cutCapView.render();
    const hiddenWhileCut = (cutCapView.meshes[0]?.object3d as any)?.visible === false;
    cutCapView.cutawayEnabled = false;
    cutCapView.render();
    const shownWhenOff = (cutCapView.meshes[0]?.object3d as any)?.visible === true;
    cutCapView.destroy?.();
    assert(
      hiddenWhileCut && shownWhenOff,
      'ThreeJsView hides camera-facing dollhouse cutaway walls when cutawayEnabled=true and restores them when false',
    );

    // Pure cap builder: convex, concave U, holes, oblique planes, open meshes.
    const area2 = (verts: number[][], tris: number[]) => {
      let a = 0;
      for (let t = 0; t < tris.length; t += 3) {
        const [p, q, r] = [
          verts[tris[t]],
          verts[tris[t + 1]],
          verts[tris[t + 2]],
        ];
        a +=
          ((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])) / 2;
      }
      return a;
    };
    const uShape = triangulateWithHoles([
      [0, 0],
      [3, 0],
      [3, 3],
      [2, 3],
      [2, 1],
      [1, 1],
      [1, 3],
      [0, 3],
    ]);
    const holed = triangulateWithHoles(
      [
        [0, 0],
        [4, 0],
        [4, 4],
        [0, 4],
      ],
      [
        [
          [1, 1],
          [1, 3],
          [3, 3],
          [3, 1],
        ],
        [
          [3.2, 3.2],
          [3.2, 3.6],
          [3.6, 3.6],
          [3.6, 3.2],
        ],
      ],
    );
    assert(
      Math.abs(area2(uShape.verts, uShape.tris) - 7) < 1e-9 &&
        uShape.tris.length === 18 &&
        Math.abs(area2(holed.verts, holed.tris) - (16 - 4 - 0.16)) < 1e-9,
      'triangulateWithHoles: concave U-shape and a square with two holes keep exact area',
    );
    assert(
      chainSegments([
        ['a', 'b'],
        ['b', 'c'],
      ]) === null &&
        JSON.stringify(
          chainSegments([
            ['a', 'b'],
            ['b', 'c'],
            ['c', 'a'],
          ]),
        ) === JSON.stringify([['a', 'b', 'c']]),
      'chainSegments closes loops and rejects open chains',
    );
    const boxGeo = new THREE.BoxGeometry(2, 1, 3);
    const boxSrc = {
      positions: boxGeo.getAttribute('position').array as Float32Array,
      indices: boxGeo.index!.array as Uint16Array,
      matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 5, 0, 0, 1],
    };
    const xCap = buildSectionCaps([boxSrc], {normal: [1, 0, 0], constant: 5.5});
    const oblique = buildSectionCaps([boxSrc], {
      normal: [0.6, 0.8, 0],
      constant: 3,
    });
    const openCap = buildSectionCaps(
      [{positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2]}],
      {normal: [1, 0, 0], constant: 0.5},
    );
    const triArea = (
      g: {positions: Float32Array; indices: Uint32Array},
      n: number[],
    ) => {
      let a = 0;
      for (let t = 0; t < g.indices.length; t += 3) {
        const [i, j, k] = [
          g.indices[t] * 3,
          g.indices[t + 1] * 3,
          g.indices[t + 2] * 3,
        ];
        const u = [0, 1, 2].map((c) => g.positions[j + c] - g.positions[i + c]);
        const v = [0, 1, 2].map((c) => g.positions[k + c] - g.positions[i + c]);
        a +=
          ((u[1] * v[2] - u[2] * v[1]) * n[0] +
            (u[2] * v[0] - u[0] * v[2]) * n[1] +
            (u[0] * v[1] - u[1] * v[0]) * n[2]) /
          2;
      }
      return a;
    };
    assert(
      Math.abs(triArea(xCap, [1, 0, 0]) - 3) < 1e-4 &&
        xCap.cappedMeshes === 1 &&
        triArea(oblique, [0.6, 0.8, 0]) > 3 &&
        openCap.indices.length === 0 &&
        openCap.skippedMeshes === 1 &&
        buildSectionCaps([boxSrc], {normal: [0, 1, 0], constant: 0}, 4)
          .skippedMeshes === 1,
      'buildSectionCaps: transformed / oblique cuts face +normal; open meshes and over-budget meshes are skipped',
    );
    // Mirrored (det < 0) transforms keep caps facing +normal with holes open.
    const mirrored = buildSectionCaps(
      [{...boxSrc, matrix: [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]}],
      {normal: [0, 1, 0], constant: 0.1},
    );
    // Square annulus prism: the cut is an outer loop with one hole.
    const ring = (r0: number, r1: number) => {
      const pos: number[] = [];
      const idx: number[] = [];
      // Square annulus prism (outer r1, inner r0), y in [-0.5, 0.5].
      const corners = (r: number) => [
        [-r, -r],
        [r, -r],
        [r, r],
        [-r, r],
      ];
      const o = corners(r1);
      const inn = corners(r0);
      const vtx = (x: number, y: number, z: number) => (
        pos.push(x, y, z),
        pos.length / 3 - 1
      );
      const quad = (a: number, b: number, c: number, d: number) =>
        idx.push(a, b, c, a, c, d);
      for (let k = 0; k < 4; k++) {
        const [ax, az] = o[k];
        const [bx, bz] = o[(k + 1) % 4];
        const [cx, cz] = inn[(k + 1) % 4];
        const [dx, dz] = inn[k];
        // Top (+Y) and bottom (-Y) ring faces, outer wall, inner wall.
        quad(
          vtx(ax, 0.5, -az),
          vtx(dx, 0.5, -dz),
          vtx(cx, 0.5, -cz),
          vtx(bx, 0.5, -bz),
        );
        quad(
          vtx(ax, -0.5, -az),
          vtx(bx, -0.5, -bz),
          vtx(cx, -0.5, -cz),
          vtx(dx, -0.5, -dz),
        );
        quad(
          vtx(ax, -0.5, -az),
          vtx(ax, 0.5, -az),
          vtx(bx, 0.5, -bz),
          vtx(bx, -0.5, -bz),
        );
        quad(
          vtx(dx, -0.5, -dz),
          vtx(cx, -0.5, -cz),
          vtx(cx, 0.5, -cz),
          vtx(dx, 0.5, -dz),
        );
      }
      return {positions: pos, indices: idx};
    };
    const tube = buildSectionCaps([ring(1, 2)], {
      normal: [0, 1, 0],
      constant: 0,
    });
    const throughTop = buildSectionCaps([boxSrc], {
      normal: [0, 1, 0],
      constant: 0.5,
    });
    assert(
      Math.abs(triArea(mirrored, [0, 1, 0]) - 6) < 1e-4 &&
        Math.abs(Math.abs(triArea(tube, [0, 1, 0])) - 12) < 1e-4 &&
        triArea(tube, [0, 1, 0]) > 0 &&
        throughTop.skippedMeshes === 0,
      'buildSectionCaps: mirrored transforms, annulus holes, and planes through vertices cap correctly',
    );
    const starved = triangulateWithHoles(
      [
        [0, 0],
        [4, 0],
        [4, 4],
        [0, 4],
      ],
      [
        [
          [1, 1],
          [1, 3],
          [3, 3],
          [3, 1],
        ],
      ],
      {left: 10},
    );
    assert(
      starved.tris.length === 0,
      'triangulateWithHoles stops when its work budget runs out',
    );

    // Batched touching boxes of different depths + attached open ceiling tail + corner-touching figure-8 + uniform plane offset.
    {
      const mkBox = (cx: number, cy: number, cz: number, sx: number, sy: number, sz: number) => {
        const g = new THREE.BoxGeometry(sx, sy, sz);
        const p = Array.from(g.getAttribute('position').array as Float32Array);
        for (let i = 0; i < p.length; i += 3) {
          p[i] += cx;
          p[i + 1] += cy;
          p[i + 2] += cz;
        }
        return {p, idx: Array.from(g.index!.array as Uint16Array)};
      };
      const b1 = mkBox(0, 0.5, 0.5, 2, 1, 1);
      const b2 = mkBox(0, 0.5, 1.5, 4, 1, 1);
      const pos = [...b1.p];
      const idx = [...b1.idx];
      const o2 = pos.length / 3;
      pos.push(...b2.p);
      idx.push(...b2.idx.map((v) => v + o2));
      // Open single-sheet ceiling tail attached at y=1.0, z=2.0..4.0
      const o3 = pos.length / 3;
      pos.push(-2, 1, 2, 2, 1, 2, 2, 1, 4, -2, 1, 4);
      idx.push(o3, o3 + 1, o3 + 2, o3, o3 + 2, o3 + 3);
      const batchedCap = buildSectionCaps([{positions: pos, indices: idx}], {
        normal: [1, 0, 0],
        constant: 0.25,
      });
      assert(
        batchedCap.cappedMeshes === 1 &&
          Math.abs(triArea(batchedCap, [1, 0, 0]) - 2) < 1e-3,
        `buildSectionCaps: batched touching boxes + open ceiling tail cap cleanly (area=${triArea(batchedCap, [1, 0, 0]).toFixed(4)})`,
      );

      // Corner-touching boxes (figure-8 vertex at (0.5, 1, 1)) split cleanly into two disjoint caps.
      const c1 = mkBox(0, 0.5, 0.5, 2, 1, 1);
      const c2 = mkBox(0, 1.5, 1.5, 2, 1, 1);
      const cPos = [...c1.p, ...c2.p];
      const co = c1.p.length / 3;
      const cIdx = [...c1.idx, ...c2.idx.map((v) => v + co)];
      const fig8 = buildSectionCaps([{positions: cPos, indices: cIdx}], {
        normal: [1, 0, 0],
        constant: 0.25,
      });
      assert(
        fig8.cappedMeshes === 1 && Math.abs(triArea(fig8, [1, 0, 0]) - 2) < 1e-3,
        `buildSectionCaps: corner-touching figure-8 boxes split cleanly (area=${triArea(fig8, [1, 0, 0]).toFixed(4)})`,
      );

      // Uniform scene-level cOff across small (0.5m) and large (20m) meshes.
      const smallBox = mkBox(0, 0.25, 0, 0.5, 0.5, 0.5);
      const bigBox = mkBox(10, 10, 0, 20, 20, 2);
      const mixed = buildSectionCaps(
        [
          {positions: smallBox.p, indices: smallBox.idx},
          {positions: bigBox.p, indices: bigBox.idx},
        ],
        {normal: [0, 0, 1], constant: 0.1},
      );
      const z0 = mixed.positions[2];
      let maxDz = 0;
      for (let i = 2; i < mixed.positions.length; i += 3) {
        maxDz = Math.max(maxDz, Math.abs(mixed.positions[i] - z0));
      }
      assert(
        mixed.cappedMeshes === 2 && maxDz < 1e-6,
        `buildSectionCaps: uniform plane offset across mixed mesh spans (maxDz=${maxDz})`,
      );
    }

    // Parent Group `boundsIgnore`, translucent glass skipping `section-cap-color`, and `pickMesh` section clipping.
    const grpScene = new THREE.Scene();
    const siteGrp = new THREE.Group();
    siteGrp.userData = {boundsIgnore: true};
    const grpLawn = new THREE.Mesh(
      new THREE.BoxGeometry(50, 0.1, 50),
      new THREE.MeshStandardMaterial({color: 0x4b7042}),
    );
    grpLawn.position.set(0, -1, 0);
    siteGrp.add(grpLawn);
    grpScene.add(siteGrp);

    const floorChair = new THREE.Mesh(
      new THREE.BoxGeometry(1, 0.4, 1),
      new THREE.MeshStandardMaterial({color: 0xeab308}),
    );
    floorChair.name = 'InteriorChair';
    floorChair.position.set(0, 0, 0);
    grpScene.add(floorChair);

    const upperRoof = new THREE.Mesh(
      new THREE.BoxGeometry(3, 0.2, 3),
      new THREE.MeshStandardMaterial({color: 0x991b1b}),
    );
    upperRoof.name = 'UpperRoof';
    upperRoof.position.set(0, 1.5, 0);
    grpScene.add(upperRoof);

    const glassPane = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 0.02),
      new THREE.MeshStandardMaterial({
        color: 0xbae6fd,
        transparent: true,
        opacity: 0.3,
        side: THREE.FrontSide,
      }),
    );
    glassPane.name = 'WindowGlass';
    glassPane.position.set(0, 0, 1.2);
    grpScene.add(glassPane);

    const grpUsdz = new TextDecoder('latin1').decode(grpScene.toUSDZ());
    assert(
      grpUsdz.includes('bool boundsIgnore = 1'),
      'Parent Group userData.boundsIgnore propagates to child meshes in USDZ export',
    );

    const gView = new ThreeView(capContainer, capCanvas, {autoStart: false});
    await gView.loadGLBData(parseGLB(grpScene.toGLB()));
    assert(
      gView.bounds.radius < 3.0,
      `Parent Group boundsIgnore excludes 50m child lawn from ThreeView.bounds (radius=${gView.bounds.radius.toFixed(2)})`,
    );

    // Top-down camera looking straight down through UpperRoof (y=1.5) onto InteriorChair (y=0) with section-plane="y:0.8".
    capAttrs.set('section-plane', 'y:0.8');
    gView.setTarget(0, 0, 0);
    gView.setCamera(0, 4, 6);
    gView.jumpCameraToGoal();
    gView.render();
    const hitSliced = gView.raycastFromScreenPoint(200, 200);
    assert(
      hitSliced?.meshName === 'InteriorChair',
      `raycastFromScreenPoint skips UpperRoof sliced away by section-plane="y:0.8" and hits InteriorChair (got ${hitSliced?.meshName ?? 'null'})`,
    );
    gView.destroy?.();
  }

  // Initial camera-orbit distance requested before a model loads must be
  // resolved against the real model bounds, not the placeholder radius=1 bounds.
  {
    const makeBoxGlb = (w: number, h: number, d: number) => {
      const sc = new THREE.Scene();
      const box = new THREE.Mesh(
        new THREE.BoxGeometry(w, h, d),
        new THREE.MeshStandardMaterial({color: 0x999999}),
      );
      box.position.set(0, h / 2, 0);
      sc.add(box);
      return parseGLB(sc.toGLB());
    };
    const houseGlb = makeBoxGlb(11.5, 9, 10.75);

    const preView = new ThreeView(mockCanvas, mockCanvas, {
      autoRotate: false,
      autoStart: false,
    });
    preView.setInitialCamera(28, 19, 23.47);
    const preLoadDist = (preView as any).currDistance;
    await preView.loadGLBData(houseGlb);
    assert(
      Math.abs((preView as any).currDistance - 23.47) < 1e-6 &&
        Math.abs((preView as any).targetDistance - 23.47) < 1e-6 &&
        Math.abs((preView as any).initialDistance - 23.47) < 1e-6,
      `camera-orbit distance set before load resolves against real bounds (pre-load ${preLoadDist}, after load ${(preView as any).currDistance}, want 23.47)`,
    );
    preView.resetCamera();
    assert(
      Math.abs((preView as any).targetDistance - 23.47) < 1e-6,
      'resetCamera returns to the requested 23.47 m after a pre-load camera-orbit',
    );

    // A user/API zoom after load survives a model reload.
    preView.setCamera(undefined, undefined, 30);
    await preView.loadGLBData(houseGlb);
    assert(
      Math.abs((preView as any).targetDistance - 30) < 1e-6,
      'explicit setCamera distance is not overridden by a later model reload',
    );
    preView.destroy?.();

    // Small models are not clamped *up* by the placeholder bounds either.
    const tinyView = new ThreeView(mockCanvas, mockCanvas, {
      autoRotate: false,
      autoStart: false,
    });
    tinyView.setInitialCamera(0, 0, 0.3);
    await tinyView.loadGLBData(makeBoxGlb(0.5, 0.5, 0.5));
    assert(
      Math.abs((tinyView as any).currDistance - 0.3) < 1e-6,
      `0.3 m camera-orbit on a 0.5 m part stays 0.3 m instead of the placeholder floor (got ${(tinyView as any).currDistance})`,
    );
    tinyView.destroy?.();

    // Explicit max-camera-orbit still clamps the requested distance.
    const capView = new ThreeView(mockCanvas, mockCanvas, {
      autoRotate: false,
      autoStart: false,
      maxCameraOrbit: {distance: 10},
    } as any);
    capView.setInitialCamera(28, 19, 23.47);
    await capView.loadGLBData(houseGlb);
    assert(
      Math.abs((capView as any).currDistance - 10) < 1e-6,
      `max-camera-orbit distance 10 m still clamps a 23.47 m request (got ${(capView as any).currDistance})`,
    );
    capView.destroy?.();

    // Aspect-aware 8-corner AABB perspective framing pulls back further on
    // narrow portrait viewports than on wide landscape viewports.
    const wideCanvas = {
      ...mockCanvas,
      width: 960,
      height: 540,
      clientWidth: 960,
      clientHeight: 540,
      getBoundingClientRect: () => ({width: 960, height: 540, left: 0, top: 0}),
    } as any;
    const narrowCanvas = {
      ...mockCanvas,
      width: 420,
      height: 700,
      clientWidth: 420,
      clientHeight: 700,
      getBoundingClientRect: () => ({width: 420, height: 700, left: 0, top: 0}),
    } as any;
    const wideView = new ThreeView(wideCanvas, wideCanvas, {autoRotate: false, autoStart: false} as any);
    const narrowView = new ThreeView(narrowCanvas, narrowCanvas, {autoRotate: false, autoStart: false} as any);
    const wideBox = makeBoxGlb(2.2, 0.9, 0.9);
    await wideView.loadGLBData(wideBox);
    await narrowView.loadGLBData(wideBox);
    wideView.setInitialCamera(30, 20);
    narrowView.setInitialCamera(30, 20);
    wideView.fitCameraToBounds(0.72);
    narrowView.fitCameraToBounds(0.72);
    assert(
      (narrowView as any).currDistance > (wideView as any).currDistance * 1.4,
      `fitCameraToBounds(0.72) backs out further on portrait viewport (${(narrowView as any).currDistance.toFixed(2)}m) than wide (${(wideView as any).currDistance.toFixed(2)}m)`,
    );
    wideView.destroy?.();
    narrowView.destroy?.();
  }

  // house_model #10: picking returns the real glTF node index (pivot/child
  // hierarchies), orbit taps reach plugin.onMeshSelect, and resetCamera()
  // returns to the authored camera-target.
  {
    const doorScene = new THREE.Scene();
    const mat = new THREE.MeshStandardMaterial({color: 0x999999});
    const floorMesh = new THREE.Mesh(new THREE.BoxGeometry(6, 0.1, 6), mat);
    floorMesh.name = 'Floor';
    floorMesh.position.set(0, -2, 0);
    doorScene.add(floorMesh);
    const pivot = new THREE.Group();
    pivot.name = 'DoorPivot';
    doorScene.add(pivot);
    const slab = new THREE.Mesh(new THREE.BoxGeometry(1, 2, 0.05), mat);
    slab.name = 'DoorSlab';
    pivot.add(slab);
    const doorGlb = parseGLB(doorScene.toGLB());
    const slabNode = doorGlb.gltf.nodes.findIndex((n: any) => n.name === 'DoorSlab');

    const selects: any[] = [];
    registerPlugin({name: 'test-select-recorder', onMeshSelect: (_v: any, hit: any) => selects.push(hit)} as any);
    const clicks: any[] = [];
    const doorView = new ThreeView(mockCanvas, mockCanvas, {
      autoStart: false,
      cameraTarget: [0, 0.5, 0],
      onMeshClick: (hit: any) => clicks.push(hit),
    } as any);
    await doorView.loadGLBData(doorGlb);
    doorView.setTarget(0, 0, 0);
    doorView.setCamera(0, 90, 4);
    doorView.jumpCameraToGoal();
    const doorHit = doorView.raycastFromScreenPoint(200, 200);
    assert(
      doorHit?.meshName === 'DoorSlab' &&
        doorHit.nodeIndex === slabNode &&
        doorHit.nodeIndex !== doorHit.meshIndex,
      `raycastFromScreenPoint returns the glTF nodeIndex (${doorHit?.nodeIndex}, want ${slabNode}; meshIndex ${doorHit?.meshIndex})`,
    );

    doorView.setInteractive(true);
    const ev = (type: string) =>
      ({type, pointerId: 7, pointerType: 'mouse', clientX: 200, clientY: 200, button: 0}) as any;
    (doorView as any).handlePointerDown(ev('pointerdown'));
    (doorView as any).handlePointerUp(ev('pointerup'));
    assert(
      selects.length === 1 && selects[0].meshName === 'DoorSlab' && clicks.length === 1,
      `orbit tap dispatches plugin.onMeshSelect once and meshclick once (selects=${selects.length}, clicks=${clicks.length})`,
    );
    (mockCanvas as any).getAttribute = (k: string) => (k === 'spatial-measure' ? 'tape' : null);
    (doorView as any).handlePointerDown(ev('pointerdown'));
    (doorView as any).handlePointerUp(ev('pointerup'));
    delete (mockCanvas as any).getAttribute;
    assert(
      selects.length === 1 && clicks.length === 1,
      'orbit tap while spatial-measure="tape" is active skips onMeshSelect and onMeshClick',
    );
    doorView.setInteractive(false);
    (doorView as any).handlePointerDown(ev('pointerdown'));
    (doorView as any).handlePointerUp(ev('pointerup'));
    assert(
      selects.length === 1,
      'non-interactive (walk mode) taps are left to the walkthrough plugin (no double onMeshSelect)',
    );

    doorView.setTarget(3, 3, 3);
    doorView.resetCamera();
    const t = doorView.getTarget();
    assert(
      Array.isArray(t) && t[0] === 0 && t[1] === 0.5 && t[2] === 0,
      `resetCamera() restores the authored camera-target (got ${JSON.stringify(t)})`,
    );
    doorView.setInitialTarget(null);
    doorView.resetCamera();
    assert(doorView.getTarget() === null, 'resetCamera() with no authored target returns to bounds center');
    doorView.dispose();
  }

  // Glass IBL & per-material envMapIntensity parity (handoff PR 2)
  {
    const makeEnvScene = (explicitSceneEnv?: number, withExplicitGlassEnv = true) => {
      const s = new THREE.Scene();
      if (explicitSceneEnv !== undefined) s.environmentIntensity = explicitSceneEnv;
      const drywallMat = new THREE.MeshStandardMaterial({
        name: 'MatteDrywall',
        color: 0xf4f2ed,
        roughness: 0.94,
        metalness: 0.0,
      });
      const steelMat = new THREE.MeshStandardMaterial({
        name: 'BrushedSteel',
        color: 0xd0d4d8,
        roughness: 0.25,
        metalness: 0.85,
      });
      const glassMat = new THREE.MeshPhysicalMaterial({
        name: 'Cardinal_365_Glass',
        color: 0xdbeafe,
        transparent: true,
        opacity: 0.32,
        roughness: 0.03,
        metalness: 0.0,
        clearcoat: 1.0,
        clearcoatRoughness: 0.02,
        ...(withExplicitGlassEnv ? {envMapIntensity: 1.45} : {}),
      });
      const frostedMat = new THREE.MeshPhysicalMaterial({
        name: 'FrostedShowerGlass',
        color: 0xeff6ff,
        transparent: true,
        opacity: 0.55,
        roughness: 0.45,
        metalness: 0.0,
        clearcoat: 0.6,
      });
      const zeroEnvMat = new THREE.MeshStandardMaterial({
        name: 'NoEnvMat',
        color: 0xffffff,
        roughness: 0.5,
        envMapIntensity: 0,
      });
      const box = new THREE.BoxGeometry(1, 1, 1);
      const mDry = new THREE.Mesh(box, drywallMat);
      mDry.name = 'Drywall';
      const mSteel = new THREE.Mesh(box, steelMat);
      mSteel.name = 'Steel';
      const mGlass = new THREE.Mesh(box, glassMat);
      mGlass.name = 'ClearcoatGlass';
      const mFrosted = new THREE.Mesh(box, frostedMat);
      mFrosted.name = 'FrostedGlass';
      const mZero = new THREE.Mesh(box, zeroEnvMat);
      mZero.name = 'NoEnvMesh';
      s.add(mDry, mSteel, mGlass, mFrosted, mZero);
      return s;
    };

    // 1. Explicit scene.environmentIntensity = 0.20 + explicit material envMapIntensity = 1.45 & 0
    const explicitScene = makeEnvScene(0.20, true);
    const explicitGlbBytes = explicitScene.toGLB();
    const explicitGlb = parseGLB(explicitGlbBytes);
    const gltfGlassMat = (explicitGlb.gltf.materials ?? []).find(
      (m: any) => m.name === 'Cardinal_365_Glass',
    );
    const gltfDrywallMat = (explicitGlb.gltf.materials ?? []).find(
      (m: any) => m.name === 'MatteDrywall',
    );
    const gltfZeroMat = (explicitGlb.gltf.materials ?? []).find(
      (m: any) => m.name === 'NoEnvMat',
    );
    assert(
      gltfGlassMat?.extras?.envMapIntensity === 1.45,
      `GLB round-trips extras.envMapIntensity === 1.45 (got ${gltfGlassMat?.extras?.envMapIntensity})`,
    );
    assert(
      gltfDrywallMat?.extras?.envMapIntensity === undefined,
      'default envMapIntensity (1) is omitted from glTF extras',
    );
    assert(
      gltfZeroMat?.extras?.envMapIntensity === 0,
      `explicit envMapIntensity === 0 is serialized to glTF extras (got ${gltfZeroMat?.extras?.envMapIntensity})`,
    );

    const envView = new ThreeView(mockCanvas, mockCanvas, {autoStart: false} as any);
    const fakeEnvTex1 = {isTexture: true, name: 'fakePMREM1'} as any;
    const fakeEnvTex2 = {isTexture: true, name: 'fakePMREM2'} as any;
    (envView as any).defaultEnvTarget = {texture: fakeEnvTex1, dispose() {}};
    (envView as any).scene.environment = fakeEnvTex1;
    await envView.loadGLBData(explicitGlb);

    const matByMesh = (view: any, name: string) =>
      view.meshObjects.find((m: any) => m.name === name)?.material;

    const dryM = matByMesh(envView, 'Drywall');
    const steelM = matByMesh(envView, 'Steel');
    const glassM = matByMesh(envView, 'ClearcoatGlass');
    const frostedM = matByMesh(envView, 'FrostedGlass');
    const zeroM = matByMesh(envView, 'NoEnvMesh');

    assert(
      Math.abs((envView as any).scene.environmentIntensity - 0.20) < 1e-4,
      `explicit scene.environmentIntensity=0.20 honored (got ${(envView as any).scene.environmentIntensity})`,
    );
    assert(
      dryM.envMap === null && !dryM.userData.__tlOwnedEnvMap,
      'matte drywall keeps envMap === null under explicit scene.environmentIntensity',
    );
    assert(
      frostedM.envMap === null && !frostedM.userData.__tlOwnedEnvMap,
      'frosted glass keeps envMap === null under explicit scene.environmentIntensity',
    );
    assert(
      steelM.envMap === null && !steelM.userData.__tlOwnedEnvMap,
      'metal without explicit envMapIntensity inherits explicit scene.environmentIntensity',
    );
    assert(
      glassM.envMap === fakeEnvTex1 &&
        glassM.userData.__tlOwnedEnvMap === true &&
        Math.abs(glassM.envMapIntensity - 1.45) < 1e-4,
      `clearcoat glass binds active PMREM with explicit envMapIntensity=1.45 (envMap=${glassM.envMap?.name}, owned=${glassM.userData.__tlOwnedEnvMap}, int=${glassM.envMapIntensity})`,
    );
    assert(
      zeroM.envMap === fakeEnvTex1 &&
        zeroM.userData.__tlOwnedEnvMap === true &&
        zeroM.envMapIntensity === 0,
      `explicit envMapIntensity=0 binds PMREM with intensity 0 (int=${zeroM.envMapIntensity})`,
    );

    // 2. Daylight mode modulates explicit clearcoat glass reflection down at dusk/night
    envView.setTimeOfDay('noon');
    const noonGlassInt = glassM.envMapIntensity;
    envView.setTimeOfDay('night');
    const nightGlassInt = glassM.envMapIntensity;
    assert(
      noonGlassInt > 1.3 && nightGlassInt < 0.25 && nightGlassInt < noonGlassInt * 0.25,
      `daylight dims explicit glass reflection from noon (${noonGlassInt.toFixed(2)}) to night (${nightGlassInt.toFixed(2)})`,
    );
    envView.setTimeOfDay('off');
    assert(
      Math.abs(glassM.envMapIntensity - 1.45) < 1e-4 && glassM.envMap === fakeEnvTex1,
      `disabling daylight restores studio PMREM & explicit envMapIntensity=1.45 (int=${glassM.envMapIntensity})`,
    );

    // 3. Environment swap updates owned envMap bindings cleanly; clearing detaches without stale refs
    // Also verify user-authored non-owned envMap and inactive gltfMaterials variant entries.
    const userAuthoredTex = {isTexture: true, name: 'userCustomEnv'} as any;
    const userMat = new THREE.MeshStandardMaterial({color: 0xffffff, roughness: 0.2});
    userMat.envMap = userAuthoredTex;
    userMat.envMapIntensity = 2.25;
    userMat.userData = {envMapIntensity: 0.5};
    const inactiveVariantMat = new THREE.MeshPhysicalMaterial({
      color: 0xdbeafe,
      transparent: true,
      roughness: 0.03,
      clearcoat: 1.0,
    });
    inactiveVariantMat.userData = {envMapIntensity: 1.75};
    const envModel = envView.getModel();
    const Ctor = envModel.materials[0].constructor as any;
    envModel.materials.push(
      new Ctor({onUpdate: () => {}}, envModel.materials.length, false, new Map(), new Set([userMat]), 'userMat', () => null),
      new Ctor({onUpdate: () => {}}, envModel.materials.length + 1, false, new Map(), new Set([inactiveVariantMat]), 'inactiveVar', () => null),
    );

    (envView as any).defaultEnvTarget = {texture: fakeEnvTex2, dispose() {}};
    (envView as any).applyDaylight();
    assert(
      glassM.envMap === fakeEnvTex2 && glassM.userData.__tlOwnedEnvMap === true,
      'swapping defaultEnvTarget rebinds owned envMap to new texture',
    );
    assert(
      inactiveVariantMat.envMap === fakeEnvTex2 &&
        inactiveVariantMat.userData.__tlOwnedEnvMap === true &&
        Math.abs(inactiveVariantMat.envMapIntensity - 1.75) < 1e-4,
      'inactive gltfMaterials variant entry rebinds to active PMREM with no stale refs',
    );
    assert(
      userMat.envMap === userAuthoredTex &&
        !userMat.userData.__tlOwnedEnvMap &&
        userMat.envMapIntensity === 2.25,
      'user-authored non-owned envMap and envMapIntensity are preserved untouched',
    );
    (envView as any).defaultEnvTarget = null;
    (envView as any).scene.environment = null;
    (envView as any).applyDaylight();
    assert(
      glassM.envMap === null &&
        !glassM.userData.__tlOwnedEnvMap &&
        zeroM.envMap === null &&
        !zeroM.userData.__tlOwnedEnvMap &&
        inactiveVariantMat.envMap === null &&
        !inactiveVariantMat.userData.__tlOwnedEnvMap,
      'clearing environment texture detaches all __tlOwnedEnvMap bindings (active and variant) with no stale refs',
    );
    assert(
      userMat.envMap === userAuthoredTex && userMat.envMapIntensity === 2.25,
      'clearing environment texture never detaches user-authored envMap',
    );
    envView.dispose();
    assert(
      (envView as any).scene.environment === null && (envView as any).defaultEnvTarget === null,
      'dispose() nulls scene.environment and env render targets',
    );

    // 3b. Negative / NaN / Infinity envMapIntensity sanitization in GLB round-trip
    const edgeScene = new THREE.Scene();
    const negMat = new THREE.MeshStandardMaterial({name: 'NegEnv', envMapIntensity: -0.5});
    const nanMat = new THREE.MeshStandardMaterial({name: 'NanEnv', envMapIntensity: Number.NaN});
    const infMat = new THREE.MeshStandardMaterial({name: 'InfEnv', envMapIntensity: Infinity});
    edgeScene.add(
      new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), negMat),
      new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), nanMat),
      new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), infMat),
    );
    const edgeGlb = parseGLB(edgeScene.toGLB());
    const edgeMats = edgeGlb.gltf.materials ?? [];
    assert(
      edgeMats.find((m: any) => m.name === 'NegEnv')?.extras?.envMapIntensity === 0,
      'negative envMapIntensity clamps to 0 in glTF extras',
    );
    assert(
      edgeMats.find((m: any) => m.name === 'NanEnv')?.extras?.envMapIntensity === undefined &&
        edgeMats.find((m: any) => m.name === 'InfEnv')?.extras?.envMapIntensity === undefined,
      'NaN and Infinity envMapIntensity are ignored (omitted from glTF extras)',
    );

    // 4. Default auto-balanced IBL (scene.environmentIntensity unset, hasSceneLights = true, no explicit glass envMapIntensity)
    const autoScene = makeEnvScene(undefined, false);
    const pt = new THREE.PointLight(0xffffff, 2.0, 10);
    pt.position.set(0, 2, 0);
    autoScene.add(pt);
    const autoGlb = parseGLB(autoScene.toGLB());

    const autoView = new ThreeView(mockCanvas, mockCanvas, {autoStart: false} as any);
    (autoView as any).defaultEnvTarget = {texture: fakeEnvTex1, dispose() {}};
    (autoView as any).scene.environment = fakeEnvTex1;
    await autoView.loadGLBData(autoGlb);

    const aDry = matByMesh(autoView, 'Drywall');
    const aSteel = matByMesh(autoView, 'Steel');
    const aGlass = matByMesh(autoView, 'ClearcoatGlass');
    const aFrosted = matByMesh(autoView, 'FrostedGlass');
    assert(
      aDry.envMap === null && !aDry.userData.__tlOwnedEnvMap,
      'default auto-balance leaves matte drywall on scene.environmentIntensity',
    );
    assert(
      aFrosted.envMap === null && !aFrosted.userData.__tlOwnedEnvMap,
      'default auto-balance leaves frosted glass (roughness 0.45 > 0.15) untouched',
    );
    assert(
      aSteel.envMap === fakeEnvTex1 && aSteel.userData.__tlOwnedEnvMap === true && aSteel.envMapIntensity > 0.8,
      `default auto-balance boosts brushed steel (int=${aSteel.envMapIntensity})`,
    );
    assert(
      aGlass.envMap === fakeEnvTex1 &&
        aGlass.userData.__tlOwnedEnvMap === true &&
        aGlass.envMapIntensity >= 1.0,
      `default auto-balance gives clearcoat glass owned PMREM with envMapIntensity >= 1.0 (int=${aGlass.envMapIntensity})`,
    );
    autoView.setTimeOfDay('noon');
    const autoNoonGlass = aGlass.envMapIntensity;
    autoView.setTimeOfDay('night');
    const autoNightGlass = aGlass.envMapIntensity;
    assert(
      autoNoonGlass >= 1.0 && autoNightGlass < 0.25,
      `default auto-balanced clearcoat glass reflects daylight noon (${autoNoonGlass.toFixed(2)}) and clears at night (${autoNightGlass.toFixed(2)})`,
    );
    autoView.dispose();
  }

  // 28. Clamped toggleAnimation pose persists across subsequent toggleTransform clicks (0.000 m drift)
  {
    const {interactivityPlugin} = await import('../src/plugins/interactivity');
    registerPlugin(interactivityPlugin);
    const animScene = new THREE.Scene();
    const garage = new THREE.Group();
    garage.name = 'GarageRig';
    const panel = new THREE.Mesh(
      new THREE.BoxGeometry(2.0, 0.5, 0.05),
      new THREE.MeshStandardMaterial({color: 0xd8d5cf}),
    );
    panel.name = 'GD1_Section_0';
    panel.position.set(0, 0.25, 0);
    panel.userData.interactivity = {
      onSelect: [{action: 'toggleAnimation', clip: 'GarageOpen', duration: 0.5, easing: 'easeInOut'}],
    };
    garage.add(panel);
    const clip = new THREE.AnimationClip('GarageOpen', 0.5, [
      new THREE.VectorKeyframeTrack('GD1_Section_0.position', [0, 0.5], [0, 0.25, 0, 0, 2.25, -1.2]),
      new THREE.QuaternionKeyframeTrack(
        'GD1_Section_0.quaternion',
        [0, 0.5],
        [0, 0, 0, 1, -Math.SQRT1_2, 0, 0, Math.SQRT1_2],
      ),
    ]);
    garage.animations = [clip];

    const swingDoor = new THREE.Mesh(
      new THREE.BoxGeometry(0.9, 2.1, 0.04),
      new THREE.MeshStandardMaterial({color: 0x8b6b4a}),
    );
    swingDoor.name = 'EntryDoor';
    swingDoor.position.set(3, 1.05, 0);
    swingDoor.userData.interactivity = {
      onSelect: [
        {
          action: 'toggleTransform',
          property: 'rotation',
          from: [0, 0, 0, 1],
          to: [0, Math.SQRT1_2, 0, Math.SQRT1_2],
          duration: 0,
        },
      ],
    };
    animScene.add(garage, swingDoor);

    const animGlb = parseGLB(animScene.toGLB());
    const view = new ThreeView(mockCanvas, mockCanvas, {autoStart: false} as any);
    await view.loadGLBData(animGlb);

    const gNodes = view.gltf.nodes as Array<{name?: string; translation?: number[]; rotation?: number[]}>;
    const panelNodeIdx = gNodes.findIndex((n) => n.name === 'GD1_Section_0');
    const doorNodeIdx = gNodes.findIndex((n) => n.name === 'EntryDoor');
    const panelMeshIdx = view.meshes.findIndex((m) => m.nodeIndex === panelNodeIdx);
    const doorMeshIdx = view.meshes.findIndex((m) => m.nodeIndex === doorNodeIdx);

    // Click garage panel -> start clamped toggleAnimation & step to fully open (u = 1)
    interactivityPlugin.onMeshSelect?.(view as any, {meshIndex: panelMeshIdx, nodeIndex: panelNodeIdx});
    (view as any).stepClampedAnimations(0.55);
    (view as any).syncWorldMatrices();
    const openPosY = (view as any).nodeObjects[panelNodeIdx].position.y;
    const openGltfY = gNodes[panelNodeIdx].translation?.[1] ?? 0;

    // Now click the separate toggleTransform door (which runs interactivity.ts flushSync -> resolveNodeWorldMatrices(gltf))
    interactivityPlugin.onMeshSelect?.(view as any, {meshIndex: doorMeshIdx, nodeIndex: doorNodeIdx});
    interactivityPlugin.onUpdate?.(view as any, 0.05);
    (view as any).syncMeshesToThree([0, 0, 5], false);

    const afterPosY = (view as any).nodeObjects[panelNodeIdx].position.y;
    const afterWmY = view.worldMatrices[panelNodeIdx]?.[13] ?? 0;
    const doorRotY = gNodes[doorNodeIdx].rotation?.[1] ?? 0;
    assert(
      Math.abs(openPosY - 2.25) < 1e-3 &&
        Math.abs(openGltfY - 2.25) < 1e-3 &&
        Math.abs(afterPosY - openPosY) < 1e-4 &&
        Math.abs(afterWmY - 2.25) < 1e-3 &&
        Math.abs(doorRotY - Math.SQRT1_2) < 1e-3,
      `Clamped toggleAnimation pose persists (0.000m drift) after toggleTransform click on another door (openY=${openPosY.toFixed(3)}, gltfY=${openGltfY.toFixed(3)}, afterY=${afterPosY.toFixed(3)}, wmY=${afterWmY.toFixed(3)}, doorRotY=${doorRotY.toFixed(3)})`,
    );

    // Also verify single-channel translation clip does not clobber a rotation toggleTransform on the same node
    const comboScene = new THREE.Scene();
    const comboMesh = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshStandardMaterial({color: 0x88aa88}),
    );
    comboMesh.name = 'ComboPanel';
    comboMesh.userData.interactivity = {
      onSelect: [
        {
          action: 'toggleTransform',
          property: 'rotation',
          from: [0, 0, 0, 1],
          to: [0, Math.SQRT1_2, 0, Math.SQRT1_2],
          duration: 0,
        },
      ],
    };
    comboScene.animations = [
      new THREE.AnimationClip('LiftOnly', 0.5, [
        new THREE.VectorKeyframeTrack('ComboPanel.position', [0, 0.5], [0, 0, 0, 0, 1.5, 0]),
      ]),
    ];
    comboScene.add(comboMesh);
    const comboView = new ThreeView(mockCanvas, mockCanvas, {autoStart: false} as any);
    await comboView.loadGLBData(parseGLB(comboScene.toGLB()));
    const cNodes = comboView.gltf.nodes as Array<{name?: string; translation?: number[]; rotation?: number[]}>;
    const cIdx = cNodes.findIndex((n) => n.name === 'ComboPanel');
    const cMeshIdx = comboView.meshes.findIndex((m) => m.nodeIndex === cIdx);
    // Rotate via toggleTransform (sets obj.matrixAutoUpdate = false on mesh)
    interactivityPlugin.onMeshSelect?.(comboView as any, {meshIndex: cMeshIdx, nodeIndex: cIdx});
    interactivityPlugin.onUpdate?.(comboView as any, 0.05);
    (comboView as any).syncMeshesToThree([0, 0, 5], false);
    // Now run translation-only clamped animation on the same node
    comboView.playAnimation('LiftOnly', {clamp: true, duration: 0.25, speed: 1});
    (comboView as any).stepClampedAnimations(0.3);
    (comboView as any).syncWorldMatrices();
    const cTransY = cNodes[cIdx].translation?.[1] ?? 0;
    const cRotY = cNodes[cIdx].rotation?.[1] ?? 0;
    assert(
      Math.abs(cTransY - 1.5) < 1e-3 && Math.abs(cRotY - Math.SQRT1_2) < 1e-3,
      `Single-channel translation clip preserves toggleTransform rotation on the same node (y=${cTransY.toFixed(3)}, rotY=${cRotY.toFixed(3)})`,
    );
    comboView.dispose();
    view.dispose();
  }

  // Transient pullout for Auto-rotate preserves initial framing on resetCamera()
  {
    const roomScene = new THREE.Scene();
    roomScene.add(
      new THREE.Mesh(
        new THREE.BoxGeometry(8, 3, 8),
        new THREE.MeshStandardMaterial({color: 0xcccccc}),
      ),
    );
    const rv = new ThreeView(mockCanvas, mockCanvas, {autoStart: false} as any);
    await rv.loadGLBData(parseGLB(roomScene.toGLB()));
    const initOrbit = rv.getCameraOrbit();
    const initTarget = rv.getTarget();
    // Simulate Studio pulling out transiently for Auto-rotate via setTarget/setCamera/jumpCameraToGoal
    rv.setTarget(1, 1, 1);
    rv.setCamera(45, 65, initOrbit.radius + 10);
    rv.jumpCameraToGoal();
    const pulled = rv.getCameraOrbit();
    assert(
      pulled.radius > initOrbit.radius + 5,
      `transient auto-rotate pullout moves camera outside room (radius=${pulled.radius.toFixed(2)})`,
    );
    rv.resetCamera();
    rv.jumpCameraToGoal();
    const afterReset = rv.getCameraOrbit();
    assert(
      Math.abs(afterReset.radius - initOrbit.radius) < 1e-4 &&
        Math.abs(afterReset.theta - initOrbit.theta) < 1e-4 &&
        Math.abs(afterReset.phi - initOrbit.phi) < 1e-4 &&
        rv.getTarget() === initTarget,
      `resetCamera() restores original initial framing after transient pullout (radius=${afterReset.radius.toFixed(3)} vs ${initOrbit.radius.toFixed(3)})`,
    );
    rv.dispose();
  }

  console.log(
    `\n🏆 three-view Test Results: ${passed} Passed, ${failed} Failed.`,
  );
  if (failed > 0) process.exit(1);
}

runThreeViewTests();
