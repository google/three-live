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
import {
  createWebGPURendererBackend,
  isIOSWebKit,
} from '../src/three-renderer-backend-webgpu';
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

  // 5. isIOSWebKit() identifies iOS/iPadOS browsers (including iPadOS MacIntel)
  //    and excludes desktop & Android so native WebGPU stays off on WebKit iOS.
  {
    const origDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    const setNav = (nav: Record<string, unknown>) => {
      Object.defineProperty(globalThis, 'navigator', {
        value: nav,
        configurable: true,
        writable: true,
      });
    };
    try {
      setNav({userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X) CriOS/134.0.0.0 Mobile/15E148 Safari/604.1', platform: 'iPhone', maxTouchPoints: 5});
      assert(isIOSWebKit() === true, 'isIOSWebKit detects Chrome on iPhone (CriOS)');
      setNav({userAgent: 'Mozilla/5.0 (iPad; CPU OS 18_4 like Mac OS X) AppleWebKit/605.1.15', platform: 'iPad', maxTouchPoints: 5});
      assert(isIOSWebKit() === true, 'isIOSWebKit detects iPad');
      setNav({userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15', platform: 'MacIntel', maxTouchPoints: 5});
      assert(isIOSWebKit() === true, 'isIOSWebKit detects iPadOS desktop-mode UA');
      setNav({userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15', platform: 'MacIntel', maxTouchPoints: 0});
      assert(isIOSWebKit() === false, 'isIOSWebKit excludes macOS Safari');
      setNav({userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/134.0.0.0 Mobile Safari/537.36', platform: 'Linux armv8l', maxTouchPoints: 5});
      assert(isIOSWebKit() === false, 'isIOSWebKit excludes Android Chrome');
    } finally {
      if (origDesc) Object.defineProperty(globalThis, 'navigator', origDesc);
      else delete (globalThis as Record<string, unknown>)['navigator'];
    }
  }

  // 6. ThreeJsView handles WebGPU GPUDevice.lost (including reason: 'destroyed'
  //    from WebKit GPU-process kills), ignores loss after dispose(), catches
  //    synchronous createCommandEncoder errors, and resyncs stale layout in render().
  {
    const mkView = (initialRect: {width: number; height: number}, opts?: {throwOnRender?: boolean}) => {
      let rect = {...initialRect};
      let renderCalls = 0;
      let setSizeCalls: Array<[number, number]> = [];
      let resolveLost!: (info: {reason?: string; message?: string}) => void;
      const lostPromise = new Promise<{reason?: string; message?: string}>((r) => {
        resolveLost = r;
      });
      const fakeRenderer: Record<string, unknown> = {
        domElement: {} as HTMLCanvasElement,
        shadowMap: {enabled: false, type: 0},
        toneMapping: 0,
        toneMappingExposure: 1,
        outputColorSpace: 'srgb',
        coordinateSystem: 2000,
        isWebGPURenderer: true,
        backend: {isWebGPUBackend: true, device: {lost: lostPromise}},
        setPixelRatio() {},
        setSize(w: number, h: number) {
          setSizeCalls.push([w, h]);
          canvas.width = w;
          canvas.height = h;
        },
        setClearColor() {},
        clear() {},
        render() {
          if (opts?.throwOnRender) {
            throw new Error('GPUDevice.createCommandEncoder: Unable to make command encoder.');
          }
          renderCalls++;
        },
        dispose() {},
        getRenderTarget: () => null,
        setRenderTarget() {},
        getActiveCubeFace: () => 0,
        getActiveMipmapLevel: () => 0,
      };
      const canvas = {
        width: 300,
        height: 150,
        clientWidth: initialRect.width,
        clientHeight: initialRect.height,
        style: {},
        getContext() {
          return null;
        },
        addEventListener() {},
        removeEventListener() {},
        getBoundingClientRect: () => ({...rect, left: 0, top: 0}),
      };
      const container = {
        clientWidth: initialRect.width,
        clientHeight: initialRect.height,
        addEventListener() {},
        removeEventListener() {},
        getBoundingClientRect: () => ({...rect, left: 0, top: 0}),
      };
      const lostEvents: Array<{reason?: string; message?: string}> = [];
      const view = new ThreeJsView(
        container as unknown as HTMLElement,
        canvas as unknown as HTMLCanvasElement,
        {
          autoStart: false,
          onDeviceLost: (info) => lostEvents.push(info),
          backendFactory: () => ({
            renderer: fakeRenderer as unknown as import('three').WebGLRenderer,
            backendType: 'webgpu',
            isAsync: false,
            isWebGPURenderer: true,
            ready: Promise.resolve(),
          }),
        } as unknown as import('../src/glb-utils').ViewOptions,
      );
      return {
        view,
        canvas,
        fakeRenderer,
        lostEvents,
        resolveLost,
        setRect: (w: number, h: number) => {
          rect = {width: w, height: h};
          container.clientWidth = canvas.clientWidth = w;
          container.clientHeight = canvas.clientHeight = h;
        },
        getRenderCalls: () => renderCalls,
        getSetSizeCalls: () => setSizeCalls,
      };
    };

    // 6a. reason: 'destroyed' while live triggers recovery & gates render().
    const a = mkView({width: 390, height: 844});
    await a.view.backendReadyPromise;
    assert(a.view.isContextLost() === false, 'live WebGPU view is not context-lost');
    a.resolveLost({reason: 'destroyed', message: 'GPU process exited'});
    await Promise.resolve();
    await Promise.resolve();
    assert(a.view.isContextLost() === true, 'WebGPU device.lost with reason=destroyed marks context lost');
    assert(a.fakeRenderer['_isDeviceLost'] === true, 'WebGPU device.lost sets renderer._isDeviceLost');
    assert(a.lostEvents.length === 1 && a.lostEvents[0].reason === 'destroyed', 'onDeviceLost fires for reason=destroyed when viewer is live');
    a.view.render();
    assert(a.getRenderCalls() === 0, 'render() is a no-op after WebGPU device loss');
    a.view.dispose();

    // 6b. dispose() followed by device.lost does NOT fire onDeviceLost.
    const b = mkView({width: 390, height: 844});
    await b.view.backendReadyPromise;
    b.view.dispose();
    b.resolveLost({reason: 'destroyed'});
    await Promise.resolve();
    await Promise.resolve();
    assert(b.lostEvents.length === 0, 'onDeviceLost does not fire after intentional dispose()');

    // 6c. Synchronous createCommandEncoder error triggers onDeviceLost without throwing.
    const c = mkView({width: 390, height: 844}, {throwOnRender: true});
    await c.view.backendReadyPromise;
    let threw = false;
    try {
      c.view.render();
    } catch {
      threw = true;
    }
    assert(!threw, 'render() catches synchronous WebGPU createCommandEncoder error');
    assert(c.view.isContextLost() === true, 'sync createCommandEncoder error marks context lost');
    assert(c.lostEvents.length === 1, 'sync createCommandEncoder error fires onDeviceLost once');
    c.view.dispose();

    // 6d. Stale 0x0 -> 300x150 fallback resyncs to portrait 390x844 on render().
    const d = mkView({width: 0, height: 0});
    await d.view.backendReadyPromise;
    assert(d.canvas.width === 300 && d.canvas.height === 150, 'initial 0x0 layout falls back to 300x150');
    d.setRect(390, 844);
    d.view.render();
    const camAspect = (d.view as unknown as {camera: {aspect: number}}).camera.aspect;
    assert(
      d.canvas.width === 390 && d.canvas.height === 844 && Math.abs(camAspect - 390 / 844) < 1e-3,
      `render() resyncs stale 300x150 layout to 390x844 (got ${d.canvas.width}x${d.canvas.height}, aspect=${camAspect.toFixed(4)})`,
    );
    d.view.dispose();
  }

  console.log(`\nResults: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
