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
 * @fileoverview Conformance tests for renderer-independent `glb-utils`,
 * `WebSceneRenderer` factory registration, and `<three-live renderer="threejs">`
 * dispatch.
 */

import {
  evaluateToneMapping,
  extractKhrLights,
  getDecoder,
  isGLBData,
  normalizeToneMapping,
  packGLBDataToArrayBuffer,
  parseGLB,
  registerDecoder,
  SANDBOX_HOST_SCENE_LIMITS,
  toGLBData,
  toneMappingShaderIndex,
} from '../src/glb-utils';
import {getSharedRegistry} from '../src/plugin';
import {
  clearWebRendererFactories,
  getWebRendererFactory,
  registerWebRendererFactory,
  type WebSceneRenderer,
} from '../src/renderer-adapter';
import {THREE} from '../src/three-author';
import {sceneToGLB} from '../src/three-convert';
import {ThreeJsView} from '../src/three-js-view';
import {ThreeLiveElement} from '../src/three-live-element';
import {installWebGPUPassContext} from '../src/webgpu-pass-context';

installWebGPUPassContext();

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

console.log('=== Web Renderer Conformance Tests ===');

// 1. GLB pack <-> parse round-trip
{
  const scene = new THREE.Scene();
  const box = new THREE.Mesh(
    new THREE.BoxGeometry(1, 2, 3),
    new THREE.MeshStandardMaterial({color: 0x336699, roughness: 0.4, metalness: 0.2}),
  );
  box.name = 'test_box';
  scene.add(box);
  const rawGlb = sceneToGLB(scene);
  const parsed = parseGLB(rawGlb);
  assert(isGLBData(parsed), 'parseGLB produces valid GLBData');
  assert(
    Array.isArray(parsed.gltf.meshes) && parsed.gltf.meshes.length === 1,
    'parsed GLB has 1 mesh',
  );

  const repacked = packGLBDataToArrayBuffer(parsed);
  const reparsed = parseGLB(repacked);
  assert(
    reparsed.gltf.meshes.length === 1 &&
      reparsed.bin.byteLength === parsed.bin.byteLength,
    'packGLBDataToArrayBuffer round-trips cleanly',
  );

  const viaToGLB = toGLBData(rawGlb);
  assert(isGLBData(viaToGLB) && toGLBData(viaToGLB) === viaToGLB, 'toGLBData normalizes ArrayBuffer and is idempotent on GLBData');
}

// 2. Tone mapping normalization & evaluation
{
  assert(normalizeToneMapping('ACES') === 'aces', 'normalizeToneMapping case-insensitive');
  assert(normalizeToneMapping('unknown') === 'neutral', 'normalizeToneMapping defaults to neutral');
  assert(toneMappingShaderIndex('agx') === 4, 'toneMappingShaderIndex maps agx -> 4');
  const dark = evaluateToneMapping([0.5, 0.5, 0.5], 'aces', 0.3);
  const bright = evaluateToneMapping([0.5, 0.5, 0.5], 'aces', 2.0);
  assert(bright[0] > dark[0], 'evaluateToneMapping scales monotonically with exposure');
}

// 3. KHR_lights_punctual extraction
{
  const gltf = {
    nodes: [{name: 'sun', extensions: {KHR_lights_punctual: {light: 0}}}],
    extensions: {
      KHR_lights_punctual: {
        lights: [{type: 'directional', color: [1, 0.9, 0.8], intensity: 2.5}],
      },
    },
  };
  const lights = extractKhrLights(gltf);
  assert(
    lights.length === 1 && lights[0].type === 'directional' && lights[0].intensity === 2.5,
    'extractKhrLights resolves directional light from KHR_lights_punctual',
  );
}

// 4. Decoder registry & SANDBOX_HOST_SCENE_LIMITS
{
  const dummyDecoder = {decodePrimitive: () => {}};
  registerDecoder('draco', dummyDecoder);
  assert(getDecoder('DRACO') === dummyDecoder, 'decoder registry is case-insensitive');
  assert(
    SANDBOX_HOST_SCENE_LIMITS.maxMeshes === 1000 &&
      SANDBOX_HOST_SCENE_LIMITS.maxVertices === 1_000_000,
    'SANDBOX_HOST_SCENE_LIMITS preserved',
  );
}

// 5. WebSceneRenderer factory registry
{
  clearWebRendererFactories();
  assert(getWebRendererFactory('threejs') === undefined, 'empty registry returns undefined');
  const sentinel = {backendName: 'threejs'} as unknown as WebSceneRenderer;
  registerWebRendererFactory('ThreeJS', () => sentinel);
  const factory = getWebRendererFactory('threejs');
  assert(typeof factory === 'function', 'factory lookup is case-insensitive');
  assert(
    factory!({} as HTMLElement, {} as HTMLCanvasElement, {}) === sentinel,
    'factory returns registered WebSceneRenderer instance',
  );
  clearWebRendererFactories();
}

// 6. <three-live renderer="threejs"> element dispatch
{
  clearWebRendererFactories();
  let dispatched = false;
  const mockViewer = {
    backendName: 'threejs',
    cutawayEnabled: false,
    setInteractive() {},
    setSkyboxImage: () => Promise.resolve(),
    resize() {},
    render() {},
    destroy() {},
  } as unknown as WebSceneRenderer;
  ThreeLiveElement.registerRenderer('threejs', () => {
    dispatched = true;
    return mockViewer;
  });
  const el = Object.create(ThreeLiveElement.prototype) as ThreeLiveElement & {
    canvas: HTMLCanvasElement;
    getAttr: (k: string) => string | null;
    hasAttribute: (k: string) => boolean;
    initViewer: () => void;
    updateHotspots: () => void;
    fireEvent: () => void;
    defaultRendererName: string;
  };
  el.defaultRendererName = 'auto';
  el.canvas = {} as HTMLCanvasElement;
  el.getAttr = (k: string) => (k === 'renderer' ? 'threejs' : null);
  el.hasAttribute = (k: string) => k === 'renderer';
  el.updateHotspots = () => {};
  el.fireEvent = () => {};
  el.initViewer();
  assert(
    dispatched && (el.viewer as unknown) === mockViewer,
    '<three-live renderer="threejs"> dispatches to registered ThreeJsView factory',
  );

  // 7. <three-live renderer="webgpu"> cross-bundle shared registry dispatch
  let webgpuDispatched = false;
  const mockWebGPUViewer = {
    backendName: 'threejs',
    backendType: 'webgpu',
    isWebGPURenderer: true,
    cutawayEnabled: false,
    setInteractive() {},
    setSkyboxImage: () => Promise.resolve(),
    resize() {},
    render() {},
    destroy() {},
  } as unknown as WebSceneRenderer;
  ThreeLiveElement.registerRenderer('webgpu', () => {
    webgpuDispatched = true;
    return mockWebGPUViewer;
  });
  assert(
    getSharedRegistry().rendererFactories?.get('webgpu') !== undefined,
    'registerRenderer("webgpu") populates cross-bundle shared registry',
  );
  el.getAttr = (k: string) => (k === 'renderer' ? 'webgpu' : null);
  el.initViewer();
  assert(
    webgpuDispatched && (el.viewer as unknown) === mockWebGPUViewer,
    '<three-live renderer="webgpu"> dispatches to registered WebGPURenderer factory',
  );
  clearWebRendererFactories();
}

// 8. Async backendFactory lifecycle, WebGLBackend fallback, and getWebGPUScenePassContext
async function runAsyncConformance(): Promise<void> {
  let renderCalls = 0;
  let resolveReady!: () => void;
  const ready = new Promise<void>((r) => {
    resolveReady = r;
  });
  const colorView = {id: 'color'};
  const depthView = {id: 'depth'};
  const mockDepthTex = {sampleCount: 1, format: 'depth24plus', createView: () => depthView};
  const mockColorTex = {sampleCount: 1, format: 'rgba16float', createView: () => colorView};
  const fbt = {texture: {id: 'fbt-c'}, depthTexture: {id: 'fbt-d'}};
  const fakeDevice = {id: 'gpu-device'};
  const fakeRenderer = {
    domElement: {} as HTMLCanvasElement,
    shadowMap: {enabled: false, type: 0},
    toneMapping: 0,
    toneMappingExposure: 1,
    outputColorSpace: 'srgb',
    coordinateSystem: 2001,
    backend: {
      isWebGPUBackend: true,
      device: fakeDevice,
      context: {getCurrentTexture: () => mockColorTex},
      get: (obj: unknown) =>
        obj === fbt.texture
          ? {texture: mockColorTex}
          : obj === fbt.depthTexture
            ? {texture: mockDepthTex}
            : null,
    },
    _getFrameBufferTarget: () => fbt,
    _renderOutput() {},
    setPixelRatio() {},
    setSize() {},
    setClearColor() {},
    clear() {},
    render() {
      renderCalls++;
    },
    dispose() {},
    getContext() {
      throw new Error('getContext must not be called on WebGPUBackend');
    },
    getRenderTarget: () => null,
    setRenderTarget() {},
    getActiveCubeFace: () => 0,
    getActiveMipmapLevel: () => 0,
  };
  const handle = {
    renderer: fakeRenderer as unknown as import('three').WebGLRenderer,
    backendType: 'webgpu' as const,
    isAsync: true,
    isWebGPURenderer: true,
    ready,
  };
  const container = {
    clientWidth: 320,
    clientHeight: 240,
    addEventListener() {},
    removeEventListener() {},
  } as unknown as HTMLElement;
  const canvas = {
    width: 320,
    height: 240,
    clientWidth: 320,
    clientHeight: 240,
    style: {},
    getContext: () => null,
    addEventListener() {},
    removeEventListener() {},
    getBoundingClientRect: () => ({width: 320, height: 240, left: 0, top: 0}),
  } as unknown as HTMLCanvasElement;

  const view = new ThreeJsView(container, canvas, {
    autoStart: false,
    backendFactory: () => handle,
  });
  assert(view.backendReady === false, 'async WebGPU backend starts with backendReady=false');
  assert(
    view.getWebGPUScenePassContext() === null,
    'getWebGPUScenePassContext returns null before backendReady resolves',
  );
  view.render();
  assert(renderCalls === 0, 'render() waits for async backendReadyPromise');

  resolveReady();
  await view.backendReadyPromise;
  assert(view.backendReady === true && view.backendType === 'webgpu', 'backend transitions cleanly to ready webgpu');
  const passCtx = view.getWebGPUScenePassContext();
  assert(
    passCtx !== null &&
      passCtx.device === fakeDevice &&
      passCtx.colorView === colorView &&
      passCtx.depthView === depthView &&
      passCtx.depthFormat === 'depth24plus' &&
      passCtx.webgpuDepthNDC === true &&
      typeof passCtx.onPresent === 'function',
    'getWebGPUScenePassContext exposes shared GPUDevice, color/depth views, and onPresent hook',
  );
  view.render();
  assert(renderCalls >= 1, 'render() executes after backendReady resolves');
  view.destroy();

  // Fallback path: WebGLBackend returns null from getWebGPUScenePassContext()
  const fallbackView = new ThreeJsView(container, canvas, {
    autoStart: false,
    backendFactory: () => ({
      renderer: {
        ...fakeRenderer,
        backend: {isWebGPUBackend: false},
        getContext: () => null,
      } as unknown as import('three').WebGLRenderer,
      backendType: 'webgl2',
      isAsync: false,
      isWebGPURenderer: true,
      ready: Promise.resolve(),
    }),
  });
  assert(
    fallbackView.backendType === 'webgl2' &&
      fallbackView.isWebGPURenderer === true &&
      fallbackView.getWebGPUScenePassContext() === null,
    'WebGLBackend fallback exposes backendType="webgl2" and null WebGPU scene pass context',
  );
  fallbackView.destroy();
}

runAsyncConformance()
  .then(() => {
    console.log(`\nResults: ${passed} passed, ${failed} failed`);
    if (failed > 0) process.exit(1);
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
