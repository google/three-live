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

  // 5. ThreeJsView handles WebGPU GPUDevice.lost (including reason: 'destroyed'
  //    from WebKit GPU-process kills), ignores loss after dispose(), catches
  //    synchronous createCommandEncoder errors, and resyncs stale layout in render().
  {
    const mkView = (
      initialRect: {width: number; height: number},
      opts?: {throwOnRender?: boolean | string; rejectReady?: Error},
    ) => {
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
            const msg =
              typeof opts.throwOnRender === 'string'
                ? opts.throwOnRender
                : 'GPUDevice.createCommandEncoder: Unable to make command encoder.';
            throw new Error(msg);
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
            isAsync: Boolean(opts?.rejectReady),
            isWebGPURenderer: true,
            ready: opts?.rejectReady ? Promise.reject(opts.rejectReady) : Promise.resolve(),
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

    // 5e. WebGPU backendHandle.ready rejection triggers onDeviceLost instead of stalling backendReady=false.
    const e = mkView({width: 390, height: 844}, {rejectReady: new TypeError("Cannot read properties of null (reading 'getSupportedExtensions')")});
    await e.view.backendReadyPromise;
    assert(e.view.isContextLost() === true, 'rejected WebGPU init marks context lost');
    assert(e.lostEvents.length === 1, 'rejected WebGPU init fires onDeviceLost once');
    e.view.dispose();

    // 5f. Synchronous createBuffer RangeError triggers onDeviceLost without throwing.
    const f = mkView({width: 390, height: 844}, {throwOnRender: "Failed to execute 'createBuffer' on 'GPUDevice': createBuffer failed"});
    await f.view.backendReadyPromise;
    let fThrew = false;
    try { f.view.render(); } catch { fThrew = true; }
    assert(!fThrew && f.view.isContextLost() === true && f.lostEvents.length === 1, 'sync createBuffer error triggers onDeviceLost');
    f.view.dispose();

    // 5g. quality="low" passes antialias=false to backendFactory.
    let lowOpts: {antialias?: boolean} | undefined;
    const gCanvas = {width: 300, height: 150, style: {}, getContext: () => null, addEventListener() {}, removeEventListener() {}} as unknown as HTMLCanvasElement;
    const gContainer = {clientWidth: 300, clientHeight: 150, addEventListener() {}, removeEventListener() {}} as unknown as HTMLElement;
    const gView = new ThreeJsView(gContainer, gCanvas, {
      autoStart: false,
      quality: 'low',
      backendFactory: (c: HTMLCanvasElement, _p?: boolean, bo?: {antialias?: boolean}) => {
        lowOpts = bo;
        return {renderer: f.fakeRenderer as unknown as import('three').WebGLRenderer, backendType: 'webgl2', isAsync: false, isWebGPURenderer: false, ready: Promise.resolve()};
      },
    } as unknown as import('../src/glb-utils').ViewOptions);
    assert(lowOpts?.antialias === false, 'quality="low" forwards antialias=false to backendFactory');
    gView.dispose();

    // 5h. Silent WebGPU -> WebGL2 fallback invokes onBackendFallback.
    const fbEvents: Array<{from: string; to: string; reason: string}> = [];
    let resolveFb!: () => void;
    const fbReady = new Promise<void>((r) => { resolveFb = r; });
    const fbHandle: import('../src/three-renderer-backend').ThreeRendererBackendHandle = {
      renderer: f.fakeRenderer as unknown as import('three').WebGLRenderer,
      backendType: 'webgpu',
      isAsync: true,
      isWebGPURenderer: true,
      ready: fbReady,
    };
    const fbView = new ThreeJsView(gContainer, gCanvas, {
      autoStart: false,
      onBackendFallback: (info: {from: string; to: string; reason: string}) => fbEvents.push(info),
      backendFactory: () => fbHandle,
    } as unknown as import('../src/glb-utils').ViewOptions);
    fbHandle.backendType = 'webgl2';
    fbHandle.fellBackFromWebGPU = true;
    resolveFb();
    await fbView.backendReadyPromise;
    assert(
      fbEvents.length === 1 && fbEvents[0]!.from === 'webgpu' && fbEvents[0]!.to === 'webgl2',
      'silent WebGPU -> WebGL2 init fallback invokes onBackendFallback',
    );
    fbView.dispose();

    // 5i. jumpCameraToGoal({render: false}) and in-update jumpCameraToGoal() avoid redundant sync render().
    const {createHeadlessFallbackRenderer} = await import('../src/three-renderer-backend');
    let renderCalls = 0;
    const jRenderer = createHeadlessFallbackRenderer(gCanvas, null) as unknown as Record<string, unknown>;
    jRenderer.render = () => { renderCalls++; };
    const jView = new ThreeJsView(gContainer, gCanvas, {
      autoStart: false,
      backendFactory: () => ({
        renderer: jRenderer as unknown as import('three').WebGLRenderer,
        backendType: 'webgl2',
        isAsync: false,
        isWebGPURenderer: false,
        ready: Promise.resolve(),
      }),
    } as unknown as import('../src/glb-utils').ViewOptions);
    renderCalls = 0;
    jView.setCamera(45, 75, 4);
    jView.jumpCameraToGoal({render: false});
    assert(renderCalls === 0, 'jumpCameraToGoal({render: false}) skips synchronous render()');
    const reg = (await import('../src/plugin')).getSharedRegistry();
    let onUpdateCalls = 0;
    const jp: import('../src/plugin').ThreeLivePlugin = {
      name: '__jump_no_double_render__',
      onUpdate(v: ThreeJsView) {
        onUpdateCalls++;
        v.setCamera(50, 75, 4);
        v.jumpCameraToGoal();
      },
    };
    reg.plugins.push(jp);
    try {
      renderCalls = 0;
      onUpdateCalls = 0;
      jView.stepFrame(1 / 60);
      assert(
        renderCalls === 1 && onUpdateCalls === 1,
        `jumpCameraToGoal() inside stepFrame renders once and skips re-entrant onUpdate (renders=${renderCalls}, onUpdate=${onUpdateCalls})`,
      );
    } finally {
      const idx = reg.plugins.indexOf(jp);
      if (idx >= 0) reg.plugins.splice(idx, 1);
      jView.dispose();
    }
  }

  console.log(`\nResults: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
