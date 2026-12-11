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
import {
  clearWebRendererFactories,
  getWebRendererFactory,
  registerWebRendererFactory,
  type WebSceneRenderer,
} from '../src/renderer-adapter';
import {THREE} from '../src/three-author';
import {sceneToGLB} from '../src/three-convert';
import {ThreeLiveElement} from '../src/three-live-element';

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
  clearWebRendererFactories();
}

console.log(`\nResults: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
