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
 * @fileoverview Unit tests for PR 3 WebGPURenderer native `three/tsl`
 * `NodeMaterial` shaders (contact shadows, silhouette outlines, transparent-
 * safe Dual-Kawase bloom, and `extras.tsl` -> `MeshStandardNodeMaterial`
 * hydrator).
 */

import * as THREE from 'three';
import {setElectricLightMapIntensity} from '../src/lightmap-shadows';
import {getSharedRegistry} from '../src/plugin';
import {THREE as AuthorTHREE} from '../src/three-author';
import {tslPlugin} from '../src/tsl';
import {
  TSL_EXTRAS_KEY,
  validateTslGraph,
  type TslMaterialGraph,
} from '../src/tsl/ir';
import {hydrateTslGraphToWebGPUMaterial} from '../src/tsl/webgpu-nodes';
import {createWebGPUNodeShaderProvider} from '../src/webgpu-tsl-materials';
import {registerWebGPURenderer} from '../src/webgpu-viewer';

let passed = 0;
let failed = 0;

function assert(cond: boolean, msg: string): void {
  if (cond) {
    passed++;
    console.log(`  PASS: ${msg}`);
  } else {
    failed++;
    console.error(`  FAIL: ${msg}`);
  }
}

console.log('=== Three WebGPU TSL Shaders & Hydrator Tests ===');

// 1. WebGPUNodeShaderProvider: contact shadow, outline, bloom NodeMaterials
{
  const provider = createWebGPUNodeShaderProvider();
  const rtA = new THREE.Texture();
  const rtB = new THREE.Texture();
  const cs = provider.createContactShadowMaterials(rtA, rtB, 0.4);
  assert(Boolean((cs.depthMat as {isNodeMaterial?: boolean}).isNodeMaterial), 'contactShadow depthMat is NodeMaterial');
  assert(cs.blurMatsH.length === 2 && cs.blurMatsV.length === 2, 'contactShadow allocates dedicated 2-pass H/V blur NodeMaterials');
  assert(Boolean((cs.catcherMat as {isNodeMaterial?: boolean}).isNodeMaterial), 'contactShadow catcherMat is NodeMaterial');
  cs.setBlurStep(0, 0.005);
  cs.setBlurStep(1, 0.003);
  cs.setCatcherOpacity(0.65);
  cs.dispose();
  assert(true, 'contactShadow materials update uniforms and dispose cleanly');

  const outline = provider.createOutlineMaterial(800, 600, 3.5);
  assert(Boolean((outline.material as {isNodeMaterial?: boolean}).isNodeMaterial), 'outline material is NodeMaterial');
  outline.setParams(1280, 720, 4.0, 1.0, 0.2, 0.5);
  (outline.material as {dispose(): void}).dispose();
  assert(true, 'outline material updates params and disposes cleanly');

  const sceneTex = new THREE.Texture();
  const mips = [new THREE.Texture(), new THREE.Texture(), new THREE.Texture()];
  const bloom = provider.createBloomMaterials(sceneTex, mips, 800, 600);
  assert(bloom.downMats.length === 3 && bloom.upMats.length === 3, 'bloom allocates 3 down + 3 up NodeMaterials');
  bloom.setDownParams(0, 1 / 800, 1 / 600, 0.8);
  bloom.setUpParams(2, 1 / 400, 1 / 300, 0.5, 0.45);
  bloom.dispose();
  assert(true, 'bloom materials update params and dispose cleanly');

  const mirrorTex = new THREE.Texture();
  const mirrorTex2 = new THREE.Texture();
  const mirror = provider.createPlanarMirrorMaterial!(mirrorTex, THREE.FrontSide);
  assert(
    Boolean((mirror.material as {isNodeMaterial?: boolean}).isNodeMaterial) &&
      (mirror.material as {toneMapped?: boolean}).toneMapped === true,
    'planarMirror material is a tone-mapped TSL NodeMaterial',
  );
  mirror.setParams(
    mirrorTex2,
    new THREE.Matrix4().elements,
    {r: 0.96, g: 0.98, b: 1.0},
    {r: 0.85, g: 0.83, b: 0.79},
    {x: 0, y: 0, z: 1},
    0.05,
    0.9,
    1 / 512,
    1 / 256,
    THREE.DoubleSide,
  );
  assert((mirror.material as {side?: number}).side === THREE.DoubleSide, 'planarMirror updates side and uniforms');
  assert((mirror.material as {fog?: boolean}).fog === false, 'planarMirror disables scene fog to avoid double-fogging (WebGL2 parity)');
  mirror.dispose();

  const mirrorFb = provider.createPlanarMirrorFallbackMaterial!({r: 0.85, g: 0.83, b: 0.79}, THREE.FrontSide);
  assert(
    Boolean((mirrorFb.material as {isNodeMaterial?: boolean}).isNodeMaterial) &&
      (mirrorFb.material as {toneMapped?: boolean}).toneMapped === true &&
      (mirrorFb.material as {fog?: boolean}).fog === false,
    'planarMirror fallback material is a tone-mapped fog-free TSL NodeMaterial',
  );
  mirrorFb.setColor({r: 0.7, g: 0.7, b: 0.7}, THREE.DoubleSide);
  mirrorFb.dispose();

  // End-to-end PlanarMirrorControllerCore + real WebGPU TSL NodeMaterial + real RenderTarget
  const reg = getSharedRegistry();
  registerWebGPURenderer();
  const mirrorCtrl = reg.createPlanarMirrorController!(
    {
      Color: THREE.Color,
      FrontSide: THREE.FrontSide,
      HalfFloatType: THREE.HalfFloatType,
      LinearFilter: THREE.LinearFilter,
      LinearMipmapLinearFilter: THREE.LinearMipmapLinearFilter,
      Matrix4: THREE.Matrix4,
      PerspectiveCamera: THREE.PerspectiveCamera,
      ShaderMaterial: function () {
        throw new Error('must not allocate GLSL ShaderMaterial on WebGPU');
      },
      UnsignedByteType: THREE.UnsignedByteType,
      Vector3: THREE.Vector3,
      WebGLRenderTarget: THREE.WebGLRenderTarget,
    },
  );
  const mScene = new THREE.Scene();
  const mOrig = new THREE.MeshStandardMaterial({metalness: 1, roughness: 0.04});
  const mMesh = new THREE.Mesh(new THREE.PlaneGeometry(1.6, 0.8), mOrig);
  mMesh.userData.xr = {planarMirror: {resolution: 256, samples: 4, maxDistance: 8, fallbackColor: '#d8d3ca'}};
  mScene.add(mMesh);
  mScene.updateMatrixWorld(true);
  const mCam = new THREE.PerspectiveCamera(50, 1, 0.1, 40);
  mCam.position.set(0, 0, 2);
  mCam.lookAt(0, 0, 0);
  mCam.updateMatrixWorld(true);
  let curRt: any = null;
  let capturedRt: any = null;
  const fakeWg = {
    isWebGPURenderer: true,
    _initialized: true,
    coordinateSystem: THREE.WebGPUCoordinateSystem,
    autoClear: true,
    backend: {isWebGPUBackend: true, device: {limits: {maxTextureDimension2D: 4096}}},
    getMaxAnisotropy: () => 16,
    getMRT: () => null,
    setMRT: () => {},
    getRenderTarget: () => curRt,
    setRenderTarget: (rt: any) => {
      curRt = rt;
    },
    render: () => {
      capturedRt = curRt;
    },
  };
  assert(mirrorCtrl.collectFromScene(mScene) === 1, 'WebGPU mirror controller discovers planarMirror mesh');
  assert(mirrorCtrl.render(fakeWg, mScene, mCam, false, true) === 1, 'WebGPU mirror controller renders live pass');
  assert(
    Boolean((mMesh.material as {isNodeMaterial?: boolean}).isNodeMaterial) &&
      capturedRt?.width === 256 &&
      capturedRt?.height === 128 &&
      capturedRt?.texture?.type === THREE.HalfFloatType &&
      capturedRt?.samples === 4,
    'WebGPU mirror controller binds real TSL MeshBasicNodeMaterial with aspect-matched 4x MSAA HalfFloat RenderTarget',
  );
  mirrorCtrl.dispose();
  assert(mMesh.material === mOrig, 'WebGPU mirror controller restores original material on dispose');
}

// 2. Native `extras.tsl` -> `MeshStandardNodeMaterial` hydrator covering ALL ops & outputs
{
  const fullGraph: TslMaterialGraph = {
    version: 1,
    uniforms: {
      tint: {type: 'vec3', value: [0.2, 0.8, 1.0]},
      speed: {type: 'float', value: 1.5},
      offset2: {type: 'vec2', value: [0.1, 0.2]},
      params4: {type: 'vec4', value: [0.5, 0.25, 0.75, 1.0]},
    },
    nodes: [
      {op: 'builtin', type: 'vec3', name: 'positionLocal'},           // 0
      {op: 'builtin', type: 'vec3', name: 'positionWorld'},           // 1
      {op: 'builtin', type: 'vec3', name: 'normalLocal'},             // 2
      {op: 'builtin', type: 'vec3', name: 'normalWorld'},             // 3
      {op: 'builtin', type: 'vec3', name: 'viewDirection'},           // 4
      {op: 'builtin', type: 'vec2', name: 'uv'},                      // 5
      {op: 'builtin', type: 'vec4', name: 'vertexColor'},             // 6
      {op: 'builtin', type: 'float', name: 'instanceIndex'},          // 7
      {op: 'builtin', type: 'float', name: 'time'},                   // 8
      {op: 'uniform', type: 'vec3', name: 'tint'},                    // 9
      {op: 'uniform', type: 'float', name: 'speed'},                  // 10
      {op: 'uniform', type: 'vec2', name: 'offset2'},                 // 11
      {op: 'uniform', type: 'vec4', name: 'params4'},                 // 12
      {op: 'const', type: 'float', value: [2.0]},                     // 13
      {op: 'const', type: 'float', value: [0.5]},                     // 14
      {op: 'const', type: 'float', value: [0.05]},                    // 15
      {op: 'mul', type: 'float', args: [8, 10]},                      // 16: time * speed
      {op: 'sin', type: 'float', args: [16]},                         // 17
      {op: 'cos', type: 'float', args: [16]},                         // 18
      {op: 'abs', type: 'float', args: [17]},                         // 19
      {op: 'neg', type: 'float', args: [18]},                         // 20
      {op: 'sign', type: 'float', args: [20]},                        // 21
      {op: 'floor', type: 'float', args: [16]},                       // 22
      {op: 'ceil', type: 'float', args: [16]},                        // 23
      {op: 'fract', type: 'float', args: [16]},                       // 24
      {op: 'sqrt', type: 'float', args: [19]},                        // 25
      {op: 'exp', type: 'float', args: [14]},                         // 26
      {op: 'log', type: 'float', args: [26]},                         // 27
      {op: 'add', type: 'vec2', args: [5, 11]},                       // 28: uv + offset2
      {op: 'simplexNoise2D', type: 'float', args: [28]},              // 29
      {op: 'simplexNoise3D', type: 'float', args: [1]},               // 30
      {op: 'voronoi2D', type: 'float', args: [28, 14]},               // 31
      {op: 'checker', type: 'float', args: [28]},                     // 32
      {op: 'triplanar', type: 'float', args: [1, 13]},                // 33
      {op: 'fresnel', type: 'float', args: [13]},                     // 34
      {op: 'hueShift', type: 'vec3', args: [9, 17]},                  // 35
      {op: 'dot', type: 'float', args: [3, 4]},                       // 36
      {op: 'cross', type: 'vec3', args: [2, 3]},                      // 37
      {op: 'length', type: 'float', args: [37]},                      // 38
      {op: 'distance', type: 'float', args: [0, 1]},                  // 39
      {op: 'normalize', type: 'vec3', args: [3]},                     // 40
      {op: 'reflect', type: 'vec3', args: [4, 40]},                   // 41
      {op: 'swizzle', type: 'float', args: [12], mask: 'x'},          // 42
      {op: 'div', type: 'float', args: [29, 13]},                     // 43
      {op: 'mod', type: 'float', args: [38, 13]},                     // 44
      {op: 'pow', type: 'float', args: [31, 13]},                     // 45
      {op: 'atan2', type: 'float', args: [17, 18]},                   // 46
      {op: 'min', type: 'float', args: [25, 27]},                     // 47
      {op: 'max', type: 'float', args: [30, 32]},                     // 48
      {op: 'step', type: 'float', args: [14, 33]},                    // 49
      {op: 'clamp', type: 'float', args: [43, 14, 13]},               // 50
      {op: 'smoothstep', type: 'float', args: [14, 13, 39]},          // 51
      {op: 'sub', type: 'float', args: [48, 47]},                     // 52
      {op: 'mix', type: 'vec3', args: [35, 41, 34]},                  // 53: color
      {op: 'bumpFromHeight', type: 'vec3', args: [29, 14]},           // 54: bump
      {op: 'mul', type: 'float', args: [17, 15]},                     // 55: disp amp
      {op: 'mul', type: 'vec3', args: [2, 55]},                       // 56: normalLocal * amp
      {op: 'add', type: 'vec3', args: [0, 56]},                       // 57: displaced pos
      {op: 'construct', type: 'vec3', args: [44, 45, 46]},            // 58: emissive
      {op: 'add', type: 'float', args: [21, 22]},                     // 59
      {op: 'add', type: 'float', args: [23, 24]},                     // 60
      {op: 'add', type: 'float', args: [59, 60]},                     // 61
      {op: 'add', type: 'float', args: [61, 7]},                      // 62
      {op: 'swizzle', type: 'float', args: [6], mask: 'w'},           // 63
      {op: 'mul', type: 'float', args: [34, 63]},                     // 64: opacity
      {op: 'add', type: 'float', args: [49, 50]},                     // 65
      {op: 'add', type: 'float', args: [51, 52]},                     // 66
      {op: 'add', type: 'float', args: [65, 66]},                     // 67
      {op: 'mul', type: 'float', args: [67, 42]},                     // 68: roughness
      {op: 'add', type: 'float', args: [36, 62]},                     // 69: metalness
    ],
    outputs: {
      color: 53,
      opacity: 64,
      emissive: 58,
      roughness: 68,
      metalness: 69,
      normalScale: 14,
      bump: 54,
      position: 57,
    },
  };

  const validated = validateTslGraph(fullGraph);
  assert(
    validated.ok,
    `all-ops TSL graph passes IR validation${validated.ok ? '' : ': ' + validated.issue.code + ' ' + validated.issue.message}`,
  );
  if (validated.ok) {
    const srcMat = new THREE.MeshStandardMaterial({
      name: 'HoloShield',
      roughness: 0.2,
      metalness: 0.7,
    });
    srcMat.userData[TSL_EXTRAS_KEY] = fullGraph;

    const hydrated = hydrateTslGraphToWebGPUMaterial(srcMat, validated.graph, 1.25);
    assert(hydrated !== null, 'hydrateTslGraphToWebGPUMaterial returns hydrated handle');
    if (hydrated) {
      // tslint:disable-next-line:no-any
      const m = hydrated.material as any;
      assert(m.isMeshStandardNodeMaterial === true, 'hydrated material is MeshStandardNodeMaterial');
      assert(m.name === 'HoloShield', 'hydrated material preserves source material name');
      assert(m.transparent === true && m.depthWrite === false, 'opacity output sets transparent=true and depthWrite=false');
      assert(Boolean(m.colorNode), 'colorNode assigned');
      assert(Boolean(m.opacityNode), 'opacityNode assigned');
      assert(Boolean(m.emissiveNode), 'emissiveNode assigned');
      assert(Boolean(m.roughnessNode), 'roughnessNode assigned');
      assert(Boolean(m.metalnessNode), 'metalnessNode assigned');
      assert(Boolean(m.normalNode), 'normalNode assigned for bump output');
      assert(Boolean(m.positionNode), 'positionNode assigned for vertex displacement');

      hydrated.setTime(4.5);
      hydrated.setUniform(0, [1.0, 0.2, 0.1, 0.0]);
      m.dispose();
      assert(true, 'live setTime and setUniform update cleanly without throwing');
    }
  }
}

// 3. registerWebGPURenderer wires both providers on the shared registry
{
  registerWebGPURenderer();
  const reg = getSharedRegistry();
  assert(
    typeof reg.webgpuNodeShaderProvider?.createContactShadowMaterials === 'function',
    'registerWebGPURenderer installs webgpuNodeShaderProvider on shared registry',
  );
  assert(
    typeof reg.tslWebGPUHydrator === 'function',
    'registerWebGPURenderer installs tslWebGPUHydrator on shared registry',
  );
}

// 4. End-to-end tslPlugin onLoadModel / onUpdate / setUniform on WebGPURenderer vs WebGLRenderer
{
  const simpleGraph: TslMaterialGraph = {
    version: 1,
    uniforms: {
      tint: {type: 'vec3', value: [0.1, 0.5, 0.9]},
    },
    nodes: [
      {op: 'uniform', type: 'vec3', name: 'tint'},
      {op: 'builtin', type: 'float', name: 'time'},
      {op: 'sin', type: 'float', args: [1]},
      {op: 'abs', type: 'float', args: [2]},
      {op: 'mul', type: 'vec3', args: [0, 3]},
    ],
    outputs: {color: 4},
  };
  const sharedMat = new THREE.MeshStandardMaterial({name: 'PulseAlloy'});
  sharedMat.userData[TSL_EXTRAS_KEY] = simpleGraph;
  const objA = {material: sharedMat};
  const objB = {material: sharedMat};
  let renderRequested = 0;
  const webgpuViewer = {
    isWebGPURenderer: true,
    meshes: [{object3d: objA}, {object3d: objB}],
    requestRender() {
      renderRequested++;
    },
  };
  tslPlugin.onLoadModel?.(webgpuViewer);
  // tslint:disable-next-line:no-any
  const hydratedA = objA.material as any;
  // tslint:disable-next-line:no-any
  const hydratedB = objB.material as any;
  assert(
    hydratedA !== sharedMat && hydratedA.isMeshStandardNodeMaterial === true,
    'tslPlugin upgrades extras.tsl material to MeshStandardNodeMaterial on WebGPURenderer',
  );
  assert(
    hydratedA === hydratedB,
    'tslPlugin deduplicates shared hydrated MeshStandardNodeMaterial across meshes',
  );
  tslPlugin.onUpdate?.(webgpuViewer, 0.05);
  const okUniform = tslPlugin.setUniform?.(
    webgpuViewer,
    'PulseAlloy',
    'tint',
    [0.9, 0.2, 0.1],
  );
  assert(
    okUniform === true &&
      renderRequested === 2 &&
      tslPlugin.needsContinuousFrame?.(webgpuViewer) === true,
    'tslPlugin onUpdate, needsContinuousFrame, and setUniform drive live WebGPU NodeMaterial uniforms',
  );
  tslPlugin.onClearScene?.(webgpuViewer);

  // Standard WebGLRenderer stays on `onBeforeCompile` GLSL path without replacing material
  const glMat = new THREE.MeshStandardMaterial({name: 'GlAlloy'});
  glMat.userData[TSL_EXTRAS_KEY] = simpleGraph;
  const glObj = {material: glMat};
  const glViewer = {
    isWebGPURenderer: false,
    meshes: [{object3d: glObj}],
    requestRender() {},
  };
  tslPlugin.onLoadModel?.(glViewer);
  assert(
    glObj.material === glMat && glMat.userData.__tlTslPatched === true,
    'tslPlugin keeps onBeforeCompile GLSL path on WebGLRenderer',
  );
  tslPlugin.onClearScene?.(glViewer);
}

// 4. Standalone `three-live/webgpu` registers KHR_interactivity runtime plugin + TRS sync idempotently
{
  const reg = getSharedRegistry();
  const savedPlugins = reg.plugins.slice();
  const savedTrsSync = reg.interactivityTrsSync;
  try {
    reg.plugins.splice(0, reg.plugins.length, ...savedPlugins.filter((p) => p.name !== 'khr-interactivity'));
    delete reg.interactivityTrsSync;
    registerWebGPURenderer();
    registerWebGPURenderer();
    const matches = reg.plugins.filter((p) => p.name === 'khr-interactivity');
    assert(
      matches.length === 1 && Boolean(reg.interactivityTrsSync),
      'registerWebGPURenderer() installs khr-interactivity plugin (idempotently) and interactivityTrsSync hook',
    );
  } finally {
    reg.plugins.splice(0, reg.plugins.length, ...savedPlugins);
    reg.interactivityTrsSync = savedTrsSync;
  }
}

// 5. Under `three/webgpu` aliasing, AuthorTHREE.TSL and MeshStandardNodeMaterial
//    must resolve to Three-Live's portable authoring extension (not upstream three/tsl).
{
  const TSL = AuthorTHREE.TSL;
  assert(
    typeof TSL?.uv?.mul === 'function' &&
      typeof TSL?.voronoi2D === 'function' &&
      typeof TSL?.triplanar === 'function' &&
      typeof TSL?.fresnel === 'function' &&
      typeof TSL?.bumpFromHeight === 'function' &&
      typeof TSL?.hueShift === 'function',
    'AuthorTHREE.TSL exposes portable fluent API (TSL.uv.mul, voronoi2D, triplanar, fresnel, hueShift) even under three/webgpu',
  );
  const cell = TSL.voronoi2D(TSL.uv.mul(7.0), 0.85);
  const mat = new AuthorTHREE.MeshStandardNodeMaterial({name: 'WebGpuTslAuthorCheck', metalness: 0.9});
  mat.colorNode = TSL.mix(TSL.color(0x1e293b), TSL.color(0xe2e8f0), cell);
  mat.roughnessNode = TSL.remap(cell, 0.0, 1.0, 0.12, 0.52);
  mat.bumpNode = TSL.bumpFromHeight(cell, 0.35);
  const serialized = typeof mat._serializeTslGraph === 'function' ? mat._serializeTslGraph() : null;
  const validated = serialized ? validateTslGraph(serialized) : null;
  assert(
    Boolean(validated && validated.ok),
    'AuthorTHREE.MeshStandardNodeMaterial serializes a valid TSL IR graph under three/webgpu',
  );
}

// 6. WebGPUNodeShaderProvider.rasterizeTexture uses MeshBasicNodeMaterial + readRenderTargetPixelsAsync
async function testWebGPURasterizeTexture(): Promise<void> {
  const provider = createWebGPUNodeShaderProvider();
  assert(
    typeof provider.rasterizeTexture === 'function',
    'createWebGPUNodeShaderProvider exposes rasterizeTexture',
  );
  // tslint:disable-next-line:no-any
  let renderedMat: any = null;
  let asyncReadCalls = 0;
  let passedFlipY: boolean | null = null;
  const fakeRenderer = {
    toneMapping: 4,
    toneMappingExposure: 1.5,
    backend: {isWebGLBackend: false},
    getRenderTarget: () => null,
    setRenderTarget: () => {},
    render: (scene: {children: Array<{material?: unknown}>}) => {
      renderedMat = scene.children[0]?.material ?? null;
    },
    readRenderTargetPixelsAsync: async () => {
      asyncReadCalls++;
      return new Uint8Array(2 * 2 * 4).fill(180);
    },
  };
  const tex = new THREE.Texture();
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.flipY = false;
  const fakeCanvas = {tagName: 'CANVAS'} as unknown as HTMLCanvasElement;
  const out = await provider.rasterizeTexture!(
    fakeRenderer,
    tex,
    2,
    2,
    (src, sw, sh, _w, _h, flipY) => {
      passedFlipY = flipY;
      return src.length === sw * sh * 4 ? fakeCanvas : null;
    },
  );
  assert(out === fakeCanvas, 'rasterizeTexture resolves canvas via readRenderTargetPixelsAsync');
  assert(
    Boolean(renderedMat?.isMeshBasicNodeMaterial && renderedMat?.fragmentNode),
    'rasterizeTexture renders with MeshBasicNodeMaterial + TSL fragmentNode (not GLSL ShaderMaterial)',
  );
  assert(asyncReadCalls === 1, 'rasterizeTexture calls readRenderTargetPixelsAsync once');
  assert(passedFlipY === true, 'WebGPU native backend flips flipY=false RT rows to top-left canvas');
  assert(
    fakeRenderer.toneMapping === 4 && fakeRenderer.toneMappingExposure === 1.5,
    'rasterizeTexture restores renderer toneMapping & exposure',
  );
}

// 9. Dual additive lightMapElectric NodeMaterial / MeshBasicNodeMaterial setupLightMap patch
{
  const sky = new THREE.Texture();
  sky.channel = 1;
  const elec = new THREE.Texture();
  elec.channel = 1;
  const stdMat = new THREE.MeshStandardMaterial({lightMap: sky, lightMapIntensity: 1.0});
  setElectricLightMapIntensity(stdMat, {map: elec, intensity: 0.6, texCoord: 1}, 0.6);
  // Converted NodeMaterial sharing userData (mirrors NodeLibrary.fromMaterial).
  const stdNode = new (THREE as unknown as {MeshStandardNodeMaterial: new () => THREE.Material & {lightMap: THREE.Texture | null; setupLightMap(b: unknown): unknown; setupObserver(b: unknown): {hasNode: boolean}}}).MeshStandardNodeMaterial();
  stdNode.userData = stdMat.userData;
  stdNode.lightMap = sky;
  const builder1: {material: unknown; objectSpecific: boolean} = {material: stdNode, objectSpecific: false};
  const irr = stdNode.setupLightMap(builder1) as {
    isLightingNode?: boolean;
    node?: {
      op?: string;
      bNode?: {
        aNode?: {node?: {updateReference(s: unknown): unknown; updateValue(): void; setup(b: unknown): {uvNode?: unknown; updateMatrix?: boolean; value?: unknown}}};
        bNode?: {updateReference(s: unknown): unknown; updateValue(): void; setup(b: unknown): {value?: number}};
      };
    };
    constructor?: {type?: string};
  } | null;
  assert(Boolean(irr && irr.isLightingNode && irr.constructor?.type === 'IrradianceNode'), 'NodeMaterial setupLightMap wraps dual electric into IrradianceNode');
  assert(irr?.node?.op === '+', 'NodeMaterial IrradianceNode adds electric node to materialLightMap');
  assert(builder1.objectSpecific === false, 'setupLightMap keeps builder.objectSpecific=false so dual-lightmap meshes share nodeBuilderCache');

  // Second distinct dual-lightmap material shares the exact same MaterialReferenceNodes
  // while resolving its own distinct texture & intensity per draw.
  const elecB = new THREE.Texture();
  elecB.channel = 1;
  const stdMatB = new THREE.MeshStandardMaterial({lightMap: sky, lightMapIntensity: 1.0});
  setElectricLightMapIntensity(stdMatB, {map: elecB, intensity: 0.9, texCoord: 1}, 0.9);
  const stdNodeB = new (THREE as unknown as {MeshStandardNodeMaterial: new () => THREE.Material & {lightMap: THREE.Texture | null; setupLightMap(b: unknown): unknown}}).MeshStandardNodeMaterial();
  stdNodeB.userData = stdMatB.userData;
  stdNodeB.lightMap = sky;
  const builder2 = {material: stdNodeB, objectSpecific: false};
  const irrB = stdNodeB.setupLightMap(builder2) as typeof irr;
  const texRefA = irr?.node?.bNode?.aNode?.node;
  const intRefA = irr?.node?.bNode?.bNode;
  const texRefB = irrB?.node?.bNode?.aNode?.node;
  const intRefB = irrB?.node?.bNode?.bNode;
  assert(Boolean(texRefA && texRefA === texRefB), 'distinct dual-lightmap materials share one electric texture ReferenceNode');
  assert(Boolean(intRefA && intRefA === intRefB), 'distinct dual-lightmap materials share one electric intensity ReferenceNode');
  texRefA!.updateReference({material: stdNode});
  const texNode = texRefA!.setup({}) as {uvNode?: unknown; updateMatrix?: boolean; value?: unknown; mergeable?: boolean};
  assert(texNode.value === elec && texNode.updateMatrix === true, 'shared electric texture ref resolves matA and enables updateMatrix');
  assert(texNode.mergeable === false, 'shared electric texture node disables mergeable to prevent aliasing with lightMap');
  texRefA!.updateReference({material: stdNodeB});
  texRefA!.updateValue();
  assert(texNode.value === elecB, 'shared electric texture ref switches cleanly to matB');
  // Cleared or direct-mode material falls back to a valid non-null 1x1 black DataTexture and 0 intensity.
  const directMat = new THREE.MeshStandardMaterial();
  setElectricLightMapIntensity(directMat, {map: elec, intensity: 0.7, texCoord: 1}, 0.7);
  const directNode = new (THREE as unknown as {MeshStandardNodeMaterial: new () => THREE.Material}).MeshStandardNodeMaterial();
  directNode.userData = directMat.userData;
  texRefA!.updateReference({material: directNode});
  texRefA!.updateValue();
  assert(texNode.value instanceof THREE.DataTexture && texNode.value !== elec, 'direct-mode electric ref resolves to non-null fallback DataTexture');
  intRefA!.updateReference({material: directNode});
  const intNode = intRefA!.setup({}) as {value?: number};
  assert(intNode.value === 0, 'direct-mode electric intensity ref resolves to 0');
  const clearedNode = new (THREE as unknown as {MeshStandardNodeMaterial: new () => THREE.Material}).MeshStandardNodeMaterial();
  texRefA!.updateReference({material: clearedNode});
  texRefA!.updateValue();
  assert(texNode.value instanceof THREE.DataTexture, 'cleared electric ref resolves to non-null fallback DataTexture');
  intRefA!.updateReference({material: stdNode});
  intRefA!.updateValue();
  assert(Math.abs((intNode.value ?? 0) - 0.6) < 1e-6, 'shared electric intensity ref resolves matA');
  setElectricLightMapIntensity(stdMat, {map: elec, intensity: 0.6, texCoord: 1}, 0.2);
  intRefA!.updateValue();
  assert(Math.abs((intNode.value ?? 0) - 0.2) < 1e-6, 'setElectricLightMapIntensity updates resolved intensity in place');
  intRefA!.updateReference({material: stdNodeB});
  intRefA!.updateValue();
  assert(Math.abs((intNode.value ?? 0) - 0.9) < 1e-6, 'matB intensity stays isolated from matA');

  // setupObserver sets obs.hasNode = true so objectGroup uniforms refresh on static meshes.
  const obs = stdNode.setupObserver({material: stdNode, object: {isSkinnedMesh: false}, context: {}});
  assert(obs.hasNode === true, 'setupObserver sets hasNode=true for dual-lightmap material');

  // MeshBasicNodeMaterial.prototype.setupLightMap must also be patched (not skipped via inherited Symbol).
  const basicNode = new (THREE as unknown as {MeshBasicNodeMaterial: new () => THREE.Material & {lightMap: THREE.Texture | null; setupLightMap(b: unknown): unknown}}).MeshBasicNodeMaterial();
  basicNode.userData = stdMat.userData;
  basicNode.lightMap = sky;
  const builderBasic: {material: unknown; objectSpecific: boolean} = {material: basicNode, objectSpecific: false};
  const bIrr = basicNode.setupLightMap(builderBasic) as {isLightingNode?: boolean; lightMapNode?: {op?: string}; constructor?: {type?: string}} | null;
  assert(Boolean(bIrr && bIrr.isLightingNode && bIrr.constructor?.type === 'BasicLightMapNode'), 'MeshBasicNodeMaterial setupLightMap wraps dual electric into BasicLightMapNode');
  assert(bIrr?.lightMapNode?.op === '+', 'MeshBasicNodeMaterial BasicLightMapNode actually adds electric node');
  assert(builderBasic.objectSpecific === false, 'MeshBasicNodeMaterial keeps builder.objectSpecific=false');

  // Plain material without electric lightmap leaves builder.objectSpecific false.
  const plainNode = new (THREE as unknown as {MeshStandardNodeMaterial: new () => THREE.Material & {lightMap: THREE.Texture | null; setupLightMap(b: unknown): unknown}}).MeshStandardNodeMaterial();
  plainNode.lightMap = sky;
  const builderPlain = {material: plainNode, objectSpecific: false};
  const pIrr = plainNode.setupLightMap(builderPlain) as {node?: {op?: string}} | null;
  assert(pIrr?.node?.op !== '+', 'plain NodeMaterial lightMap is untouched');
  assert(builderPlain.objectSpecific === false, 'plain NodeMaterial keeps builder.objectSpecific=false');
}

// 10. syncSceneEnvironmentNode reuses one persistent environmentNode across compatible PMREM swaps
{
  const provider = createWebGPUNodeShaderProvider();
  const sync = provider.syncSceneEnvironmentNode!;
  const scene = new THREE.Scene() as THREE.Scene & {environmentNode?: {id: number; value?: unknown; isCubeTextureNode?: boolean} | null};
  const makePmrem = (isCube = true) => {
    const t = (isCube ? new THREE.CubeTexture() : new THREE.Texture()) as THREE.Texture & {
      isPMREMTexture?: boolean;
      mipmaps: Array<{width: number; height: number}>;
    };
    t.isPMREMTexture = true;
    t.mipmaps = [{width: 64, height: 64}];
    return t;
  };
  const t1 = makePmrem(true);
  const t2 = makePmrem(true);
  sync(scene, t1);
  const node1 = scene.environmentNode;
  assert(Boolean(node1 && node1.isCubeTextureNode && node1.value === t1), 'syncSceneEnvironmentNode binds CubeTextureNode for cube PMREM');
  // NodeMaterialObserver.needsRefresh forces FULL once per RenderObject (including static meshes) on env swap.
  const THREEAny = THREE as unknown as {
    NodeMaterialObserver: {prototype: {needsRefresh: (ro: unknown, nf: unknown) => number}};
    RenderObjectRefreshType: {NONE: number; FULL: number};
  };
  const fakeObs = Object.create(THREEAny.NodeMaterialObserver.prototype) as {
    hasNode: boolean; hasAnimation: boolean; renderId: number;
    hasDynamicInstancing: () => boolean; firstInitialization: () => boolean; needsVelocity: () => boolean;
    getRenderObjectData: () => Record<string, unknown>; getOutputTarget: () => unknown;
    needsRefresh: (ro: unknown, nf: unknown) => number;
  };
  fakeObs.hasNode = false;
  fakeObs.hasAnimation = false;
  fakeObs.renderId = 1;
  fakeObs.hasDynamicInstancing = () => false;
  fakeObs.firstInitialization = () => false;
  fakeObs.needsVelocity = () => false;
  const roData = {outputTarget: null, attributesDisposeVersion: 0};
  fakeObs.getRenderObjectData = () => roData;
  fakeObs.getOutputTarget = () => null;
  const staticRo = {
    scene,
    material: {envMap: null, userData: {}},
    object: {static: true},
    bundle: null,
    _geometries: {attributes: {disposeVersion: 0}},
  };
  const explicitEnvRo = {
    scene,
    material: {envMap: new THREE.Texture(), userData: {}},
    object: {static: true},
    bundle: null,
    _geometries: {attributes: {disposeVersion: 0}},
  };
  const nf = {renderId: 1, renderer: {}};
  fakeObs.needsRefresh(staticRo, nf);
  fakeObs.needsRefresh(explicitEnvRo, nf);
  assert(fakeObs.needsRefresh(staticRo, nf) === THREEAny.RenderObjectRefreshType.NONE, 'unchanged env epoch returns NONE for static mesh');
  sync(scene, t2);
  assert(scene.environmentNode === node1 && node1!.value === t2, 'compatible cube PMREM swap reuses same environmentNode (preserving id)');
  assert(fakeObs.needsRefresh(staticRo, nf) === THREEAny.RenderObjectRefreshType.FULL, 'env swap forces FULL refresh for static mesh once');
  assert(fakeObs.needsRefresh(staticRo, nf) === THREEAny.RenderObjectRefreshType.NONE, 'subsequent frame after env swap returns NONE for static mesh');
  assert(fakeObs.needsRefresh(explicitEnvRo, nf) === THREEAny.RenderObjectRefreshType.NONE, 'explicit non-owned material.envMap is not forced to FULL on scene env swap');
  // Disposing the active PMREM texture detaches the owned node cleanly; disposing a previous one does not.
  t1.dispose();
  assert(scene.environmentNode === node1, 'disposing replaced PMREM texture leaves active owned node intact');
  t2.dispose();
  assert(scene.environmentNode === null, 'disposing active PMREM texture detaches owned environmentNode');
  // Re-bind and verify non-PMREM & empty-mipmap PMREM clear owned node (delegating to NodeManager.updateEnvironment).
  const t3 = makePmrem(true);
  sync(scene, t3);
  const node3 = scene.environmentNode;
  const tNonPmrem = new THREE.Texture();
  sync(scene, tNonPmrem);
  assert(scene.environmentNode === null, 'non-PMREM texture clears owned environmentNode');
  sync(scene, t3);
  const tEmptyMips = new THREE.CubeTexture() as THREE.CubeTexture & {isPMREMTexture?: boolean};
  tEmptyMips.isPMREMTexture = true;
  tEmptyMips.mipmaps = [];
  sync(scene, tEmptyMips);
  assert(scene.environmentNode === null, 'PMREM with empty mipmaps clears owned environmentNode');
  // Incompatible PMREM (normalized mismatch or 2D PMREM) replaces owned node.
  sync(scene, t3);
  const t3Node = scene.environmentNode;
  const t2dPmrem = makePmrem(false);
  sync(scene, t2dPmrem);
  assert(scene.environmentNode !== t3Node && !scene.environmentNode?.isCubeTextureNode && scene.environmentNode?.value === t2dPmrem, 'incompatible 2D PMREM replaces environmentNode');
  const t2dNode = scene.environmentNode;
  const t2dNorm = makePmrem(false) as THREE.Texture & {normalized?: boolean};
  t2dNorm.normalized = true;
  sync(scene, t2dNorm);
  assert(scene.environmentNode !== t2dNode && scene.environmentNode?.value === t2dNorm, 'normalized mismatch replaces environmentNode');
  sync(scene, null);
  assert(scene.environmentNode === null, 'syncSceneEnvironmentNode(null) clears owned environmentNode');
  const userNode = {id: 999999, isNode: true};
  scene.environmentNode = userNode;
  sync(scene, t3);
  assert(scene.environmentNode === userNode, 'syncSceneEnvironmentNode never overwrites caller-supplied environmentNode');
  sync(scene, null);
  assert(scene.environmentNode === userNode, 'syncSceneEnvironmentNode(null) preserves caller-supplied environmentNode');
  void node3;
}

testWebGPURasterizeTexture()
  .then(() => {
    console.log(`\nResults: ${passed} passed, ${failed} failed`);
    if (failed > 0) process.exit(1);
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
