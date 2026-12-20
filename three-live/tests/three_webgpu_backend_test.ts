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
 * @fileoverview Unit tests for the opt-in `three-live/webgpu` backend and
 * `ThreeJsView` async WebGPURenderer lifecycle.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import {getSharedRegistry} from '../src/plugin';
import {
  clearWebRendererFactories,
  getWebRendererFactory,
} from '../src/renderer-adapter';
import {ThreeJsView} from '../src/three-js-view';
import {createWebGPURendererBackend} from '../src/three-renderer-backend-webgpu';
import {
  createWebGPUThreeJsRenderer,
  registerWebGPURenderer,
} from '../src/webgpu-viewer';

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

async function main(): Promise<void> {
  console.log('=== Three WebGPU Backend Tests ===');

  // 1. createWebGPURendererBackend handles headless Node environment gracefully
  {
    const canvas = {
      width: 300,
      height: 200,
      clientWidth: 300,
      clientHeight: 200,
      addEventListener() {},
      removeEventListener() {},
      getBoundingClientRect: () => ({width: 300, height: 200, left: 0, top: 0}),
    } as unknown as HTMLCanvasElement;
    const handle = createWebGPURendererBackend(canvas, true);
    assert(handle.isWebGPURenderer === false, 'headless Node fallback marks isWebGPURenderer=false');
    assert(handle.isAsync === false, 'headless Node fallback marks isAsync=false');
    await handle.ready;
    assert(
      handle.backendType === 'webgl2',
      `headless Node fallback resolves to webgl2 (${handle.backendType})`,
    );
    handle.renderer.dispose?.();
  }

  // 2. ThreeJsView gates render() until async backendFactory.ready resolves
  {
    let renderCalls = 0;
    let resolveBackend!: () => void;
    const readyPromise = new Promise<void>((r) => {
      resolveBackend = r;
    });
    const fakeRenderer = {
      domElement: {} as HTMLCanvasElement,
      shadowMap: {enabled: false, type: 0},
      toneMapping: 0,
      toneMappingExposure: 1,
      outputColorSpace: 'srgb',
      coordinateSystem: 2000,
      backend: {isWebGPUBackend: true},
      setPixelRatio() {},
      setSize() {},
      setClearColor() {},
      clear() {},
      render() {
        renderCalls++;
      },
      dispose() {},
      getContext() {
        throw new Error('getContext must NOT be called on WebGPU backend!');
      },
      getRenderTarget: () => null,
      setRenderTarget() {},
      getActiveCubeFace: () => 0,
      getActiveMipmapLevel: () => 0,
    };
    const fakeHandle = {
      renderer: fakeRenderer as unknown as import('three').WebGLRenderer,
      backendType: 'webgpu' as const,
      isAsync: true,
      isWebGPURenderer: true,
      ready: readyPromise,
      dispose() {},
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
      getContext() {
        return null;
      },
      addEventListener() {},
      removeEventListener() {},
      getBoundingClientRect: () => ({width: 320, height: 240, left: 0, top: 0}),
    } as unknown as HTMLCanvasElement;

    const view = new ThreeJsView(container, canvas, {
      backendFactory: () => fakeHandle,
    });
    assert(view.isWebGPURenderer === true, 'ThreeJsView exposes isWebGPURenderer=true');
    assert(view.backendReady === false, 'ThreeJsView starts with backendReady=false for async backend');
    assert(view.gl === null, 'ThreeJsView does not extract WebGL context for WebGPU backend');
    assert(
      view.getGLContext() === null,
      'getGLContext() returns null without calling renderer.getContext() before WebGPU ready',
    );

    // Calling render() before ready resolves must be a safe no-op.
    view.render();
    assert(renderCalls === 0, 'render() is gated until backendReadyPromise resolves');

    resolveBackend();
    await view.backendReadyPromise;
    assert(view.backendReady === true, 'backendReady flips to true after ready resolves');
    assert(view.backendType === 'webgpu', 'backendType reflects resolved backend');

    view.render();
    assert(renderCalls >= 1, 'render() executes after backendReadyPromise resolves');
    view.destroy();
  }

  // 3. registerWebGPURenderer registers on the shared cross-bundle registry
  {
    clearWebRendererFactories();
    registerWebGPURenderer();
    const shared = getSharedRegistry();
    assert(
      shared.rendererFactories.get('webgpu') === createWebGPUThreeJsRenderer,
      'registerWebGPURenderer installs factory on shared registry',
    );
    assert(
      getWebRendererFactory('webgpu') === createWebGPUThreeJsRenderer,
      'getWebRendererFactory("webgpu") returns WebGPU renderer factory',
    );
    assert(
      getWebRendererFactory('auto') === createWebGPUThreeJsRenderer,
      'standalone registerWebGPURenderer also wires default "auto" slot when empty',
    );

    // When another bundle already owns "auto", registerWebGPURenderer preserves it
    // while still exposing "webgpu".
    clearWebRendererFactories();
    const sentinel = (() => ({})) as unknown as typeof createWebGPUThreeJsRenderer;
    shared.rendererFactories.set('auto', sentinel);
    registerWebGPURenderer();
    assert(
      getWebRendererFactory('auto') === sentinel,
      'registerWebGPURenderer preserves existing "auto" renderer when loaded as add-on',
    );
    assert(
      getWebRendererFactory('webgpu') === createWebGPUThreeJsRenderer,
      'registerWebGPURenderer always registers "webgpu" slot when loaded as add-on',
    );
    clearWebRendererFactories();
  }

  // 4. Built single-bundle full-webgpu replacement contains WebGPU runtime
  // and sandbox bootstrap without WebGL2 GTAOPass duplication.
  {
    const bundlePath = path.resolve(
      process.cwd(),
      'dist/three-live-full-webgpu.min.js',
    );
    if (fs.existsSync(bundlePath)) {
      const code = fs.readFileSync(bundlePath, 'utf8');
      assert(
        code.includes('WGSLNodeBuilder') && code.includes('WebGPUBackend'),
        'dist/three-live-full-webgpu.min.js bundles three/webgpu backend',
      );
      assert(
        code.includes('ThreeLiveBundle') && code.includes('setSandboxEngineSource'),
        'dist/three-live-full-webgpu.min.js exports ThreeLiveBundle and sandbox bootstrap',
      );
      assert(
        !code.includes('GTAOPass'),
        'dist/three-live-full-webgpu.min.js excludes WebGL2 GTAOPass',
      );
    }
  }

  console.log(`\nResults: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
