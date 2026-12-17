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
 * @fileoverview Regression tests for:
 *  1. `<three-live solar-longitude>` and `<three-live solar-tz>` observed attrs,
 *     reflected properties, dynamic `setSkyConfig` alias clearing, Oakland PDT/PST
 *     symbolic solar-event re-resolution, `'0'` non-falsy values, removal fallback,
 *     and range clamping (`-180..180`, `-14..14`).
 *  2. Default `renderer.debug.checkShaderErrors = false` (with opt-in
 *     `ViewOptions.checkShaderErrors = true`), frozen/missing `debug` tolerance,
 *     and async WebGPU fallback renderer re-application.
 *  3. Async shader pre-warming via `renderer.compileAsync(scene, renderCam)` on
 *     `loadGLBData` (ordering vs `localLightPool`/daylight/`render()`, ortho camera,
 *     sync fallback on throw/reject/absence, WebGPU init & device-lost guards,
 *     immediate cancellation on `clearScene()` / superseding load / `dispose()` /
 *     `webglcontextlost` / `gpuDevice.lost`, and async backend pre-warm-once).
 */

import * as fs from 'fs';
import * as path from 'path';
import * as THREE from 'three';
import {computeSolarPosition, solveSolarEvents} from '../src/daylight';
import type {GLBData} from '../src/glb-utils';
import {installLightingRuntime} from '../src/lighting-runtime';
import {ThreeJsView} from '../src/three-js-view';
import {ThreeLiveElement} from '../src/three-live-element';
import {
  applyShaderErrorChecking,
  createHeadlessFallbackRenderer,
  type ThreeRendererBackendHandle,
  type ThreeRendererBackendOptions,
} from '../src/three-renderer-backend';

installLightingRuntime();

let passed = 0;
let failed = 0;

function check(cond: unknown, msg: string): void {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error('FAIL:', msg);
  }
}

function approx(a: number, b: number, eps = 1e-4): boolean {
  return Math.abs(a - b) <= eps;
}

function makeFakeContainer(): HTMLElement {
  return {
    clientWidth: 320,
    clientHeight: 240,
    addEventListener() {},
    removeEventListener() {},
  } as unknown as HTMLElement;
}

function makeFakeCanvas() {
  const listeners = new Map<string, Set<(e: unknown) => void>>();
  const canvas = {
    width: 320,
    height: 240,
    clientWidth: 320,
    clientHeight: 240,
    style: {},
    getContext() {
      return null;
    },
    addEventListener(type: string, fn: (e: unknown) => void) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (e: unknown) => void) {
      listeners.get(type)?.delete(fn);
    },
    getBoundingClientRect: () => ({width: 320, height: 240, left: 0, top: 0}),
    emit(type: string, ev: unknown = {}) {
      for (const fn of [...(listeners.get(type) ?? [])]) {
        fn(ev);
      }
    },
    listenerCount(type: string): number {
      return listeners.get(type)?.size ?? 0;
    },
  };
  return canvas;
}

function makeMinimalGlb(sceneExtras?: Record<string, unknown>): GLBData {
  return {
    gltf: {
      asset: {version: '2.0'},
      scene: 0,
      scenes: [{nodes: [0], ...(sceneExtras ? {extras: sceneExtras} : {})}],
      nodes: [{name: 'Root'}],
    },
    bin: new Uint8Array(0),
  } as unknown as GLBData;
}

function deferred<T = void>() {
  let resolve!: (v: T | PromiseLike<T>) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return {promise, resolve, reject};
}

function flushMicrotasks(): Promise<void> {
  return new Promise((r) => setTimeout(r, 0));
}

function findRepoRoot(): string {
  for (const start of [path.dirname(process.argv[1] || ''), __dirname, process.cwd()]) {
    let dir = start;
    for (let i = 0; i < 6; i++) {
      if (fs.existsSync(path.join(dir, 'three-live/src/three-renderer-backend-webgpu.ts'))) {
        return dir;
      }
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  return process.cwd();
}

async function run(): Promise<void> {
  // 1. <three-live> observedAttributes, property reflection, and attributeChangedCallback
  {
    const obs = new Set(ThreeLiveElement.observedAttributes);
    check(obs.has('solar-longitude'), '<three-live> observes solar-longitude');
    check(obs.has('solar-tz'), '<three-live> observes solar-tz');

    // tslint:disable-next-line:no-any
    const el = new ThreeLiveElement() as any;
    const attrs = new Map<string, string>();
    el.getAttribute = (k: string) => (attrs.has(k) ? attrs.get(k)! : null);
    el.setAttribute = (k: string, v: string) => {
      attrs.set(k, String(v));
    };
    el.removeAttribute = (k: string) => {
      attrs.delete(k);
    };
    const patches: Array<Record<string, unknown>> = [];
    let syncRenders = 0;
    let renderRequests = 0;
    el.viewer = {
      setSkyConfig(p: Record<string, unknown>) {
        patches.push(p);
      },
      render() {
        syncRenders++;
      },
      requestRender() {
        renderRequests++;
      },
    };

    el.solarLongitude = '-122.2711';
    el.solarTz = '-7';
    check(el.solarLongitude === '-122.2711', 'solarLongitude reflects string value');
    check(el.solarTz === '-7', 'solarTz reflects string value');

    el.attributeChangedCallback('solar-longitude', null, '-122.2711');
    el.attributeChangedCallback('solar-tz', null, '-7');
    check(
      patches.length === 2 &&
        patches[0].solarLongitude === '-122.2711' &&
        patches[1].solarTz === '-7',
      'attributeChangedCallback routes solar-longitude and solar-tz to setSkyConfig',
    );
    check(
      syncRenders === 0 && renderRequests === 2,
      'attributeChangedCallback schedules coalesced requestRender() instead of synchronous render() on solar-longitude and solar-tz',
    );

    el.solarLongitude = '0';
    el.solarTz = '0';
    check(el.solarLongitude === '0' && el.solarTz === '0', 'solarLongitude/solarTz preserve "0"');

    el.solarLongitude = null;
    el.solarTz = null;
    check(el.solarLongitude === null && el.solarTz === null, 'solarLongitude/solarTz clear to null');
    el.attributeChangedCallback('solar-tz', '-7', null);
    check(patches[2].solarTz === null, 'removing solar-tz forwards {solarTz: null}');
  }

  // 2. Oakland (37.8044, -122.2711, 2026-06-21) PDT (-7) vs PST (-8) + alias clearing + clamping
  {
    const pdt = solveSolarEvents(37.8044, '2026-06-21', 0, -122.2711, -7);
    const pst = solveSolarEvents(37.8044, '2026-06-21', 0, -122.2711, -8);
    const lmst = solveSolarEvents(37.8044, '2026-06-21', 0, -122.2711);
    check(
      approx(pdt.solarNoonHours, 13.173723, 1e-4) && approx(pst.solarNoonHours, 12.173570, 1e-4),
      `Oakland Jun 21 solar noon golden PDT/PST (got ${pdt.solarNoonHours.toFixed(6)} / ${pst.solarNoonHours.toFixed(6)})`,
    );
    check(
      approx(pdt.solarNoonHours - pst.solarNoonHours, 1.0, 1e-3),
      'PDT (-7) vs PST (-8) shifts solar noon by +1.0 h',
    );
    check(
      pdt.sunset !== null &&
        pst.sunset !== null &&
        approx(pdt.sunset, 20.567810, 1e-4) &&
        approx(pst.sunset, 19.567644, 1e-4),
      'PDT (-7) vs PST (-8) matches golden sunset and shifts by +1.0 h',
    );
    check(
      lmst.solarNoonHours > 11.9 && lmst.solarNoonHours < 12.2,
      `Omitting tz defaults to local mean solar time (~12:02, got ${lmst.solarNoonHours.toFixed(4)})`,
    );
    const clampedLo = computeSolarPosition({
      latitude: 37.8044,
      longitude: -250,
      date: '2026-06-21',
      tzOffsetHours: -20,
      timeOfDay: 12,
    });
    const edgeLo = computeSolarPosition({
      latitude: 37.8044,
      longitude: -180,
      date: '2026-06-21',
      tzOffsetHours: -14,
      timeOfDay: 12,
    });
    const clampedHi = computeSolarPosition({
      latitude: 37.8044,
      longitude: 250,
      date: '2026-06-21',
      tzOffsetHours: 20,
      timeOfDay: 12,
    });
    const edgeHi = computeSolarPosition({
      latitude: 37.8044,
      longitude: 180,
      date: '2026-06-21',
      tzOffsetHours: 14,
      timeOfDay: 12,
    });
    check(
      approx(clampedLo.elevationDeg, edgeLo.elevationDeg, 1e-6) &&
        approx(clampedLo.azimuthDeg, edgeLo.azimuthDeg, 1e-6) &&
        approx(clampedHi.elevationDeg, edgeHi.elevationDeg, 1e-6) &&
        approx(clampedHi.azimuthDeg, edgeHi.azimuthDeg, 1e-6),
      'longitude and tzOffsetHours clamp to [-180, 180] and [-14, 14] at both bounds',
    );

    // Live ThreeJsView: short aliases (solarLon, solarTzOffset) must be cleared when canonical
    // solarLongitude / solarTz are patched via setSkyConfig, and removing solarTz falls back to
    // scene default.
    const canvas = makeFakeCanvas();
    const view = new ThreeJsView(makeFakeContainer(), canvas as unknown as HTMLCanvasElement, {
      autoStart: false,
      timeOfDay: 'sunset',
      solarLat: 37.8044,
      solarLon: -100,
      solarDate: '2026-06-21',
      solarTzOffset: -5,
      // tslint:disable-next-line:no-any
    } as any);
    await view.loadGLBData(
      makeMinimalGlb({
        xr: {solar: {latitude: 37.8044, longitude: -122.2711, date: '2026-06-21', tzOffsetHours: -8}},
      }),
    );

    // Patch canonical attrs -> overrides initial short aliases solarLon / solarTzOffset.
    view.setSkyConfig({solarLongitude: '-122.2711', solarTz: '-7'});
    // tslint:disable-next-line:no-any
    const todPdt = (view as any).getTimeOfDay() as number;
    check(
      approx(todPdt, pdt.sunset!, 1e-4),
      `setSkyConfig(solarLongitude, solarTz='-7') overrides short aliases and resolves PDT sunset (got ${todPdt}, want ${pdt.sunset})`,
    );

    // Remove solarTz (null) -> falls back to scene default tzOffsetHours (-8), NOT stale solarTzOffset (-5).
    view.setSkyConfig({solarTz: null});
    // tslint:disable-next-line:no-any
    const todFallback = (view as any).getTimeOfDay() as number;
    check(
      approx(todFallback, pst.sunset!, 1e-4),
      `setSkyConfig({solarTz: null}) clears alias and falls back to scene tzOffsetHours=-8 (got ${todFallback}, want ${pst.sunset})`,
    );

    // Prime Meridian / UTC '0' must not be treated as falsy.
    view.setSkyConfig({solarLongitude: '0', solarTz: '0'});
    const utc0 = solveSolarEvents(37.8044, '2026-06-21', 0, 0, 0);
    // tslint:disable-next-line:no-any
    const todUtc = (view as any).getTimeOfDay() as number;
    check(
      approx(todUtc, utc0.sunset!, 1e-4),
      `solarLongitude='0' and solarTz='0' are honored (got ${todUtc}, want ${utc0.sunset})`,
    );
    view.dispose();
  }

  // 3. applyShaderErrorChecking + ThreeJsView default false / opt-in true / WebGPU fallback swap
  {
    const r = {debug: {checkShaderErrors: true}};
    applyShaderErrorChecking(r);
    check(r.debug.checkShaderErrors === false, 'applyShaderErrorChecking defaults to false');
    applyShaderErrorChecking(r, true);
    check(r.debug.checkShaderErrors === true, 'applyShaderErrorChecking enables when true');
    let threw = false;
    try {
      applyShaderErrorChecking(null);
      applyShaderErrorChecking({});
      applyShaderErrorChecking({debug: Object.freeze({checkShaderErrors: true})});
    } catch {
      threw = true;
    }
    check(!threw, 'applyShaderErrorChecking tolerates null, missing debug, and frozen debug');

    // Default ThreeJsView disables checkShaderErrors without forcing extra backendFactory opts.
    let seenDefaultOpts: ThreeRendererBackendOptions | undefined = {checkShaderErrors: true};
    // tslint:disable-next-line:no-any
    let defaultStub: any;
    const vDefault = new ThreeJsView(
      makeFakeContainer(),
      makeFakeCanvas() as unknown as HTMLCanvasElement,
      {
        autoStart: false,
        backendFactory: (
          c: HTMLCanvasElement,
          _prefer?: boolean,
          bOpts?: ThreeRendererBackendOptions,
        ) => {
          seenDefaultOpts = bOpts;
          // tslint:disable-next-line:no-any
          defaultStub = createHeadlessFallbackRenderer(c, null) as any;
          defaultStub.debug = {checkShaderErrors: true};
          return {renderer: defaultStub, ready: Promise.resolve(), backendType: 'webgl2'};
        },
        // tslint:disable-next-line:no-any
      } as any,
    );
    check(
      defaultStub.debug.checkShaderErrors === false,
      'ThreeJsView disables renderer.debug.checkShaderErrors by default',
    );
    check(
      seenDefaultOpts === undefined,
      'ThreeJsView keeps 2-arg backendFactory call when optional backend flags are omitted',
    );
    vDefault.dispose();

    // Opt-in checkShaderErrors: true forwards to backendFactory and re-applies on async swap.
    const readyDef = deferred<void>();
    let seenOptIn: boolean | undefined;
    // tslint:disable-next-line:no-any
    let swappedStub: any;
    const handle: ThreeRendererBackendHandle = {
      // tslint:disable-next-line:no-any
      renderer: null as any,
      ready: readyDef.promise,
      backendType: 'webgpu',
      isAsync: true,
      isWebGPURenderer: true,
    };
    const vOptIn = new ThreeJsView(
      makeFakeContainer(),
      makeFakeCanvas() as unknown as HTMLCanvasElement,
      {
        autoStart: false,
        checkShaderErrors: true,
        backendFactory: (
          c: HTMLCanvasElement,
          _prefer?: boolean,
          bOpts?: ThreeRendererBackendOptions,
        ) => {
          seenOptIn = bOpts?.checkShaderErrors;
          // tslint:disable-next-line:no-any
          const first = createHeadlessFallbackRenderer(c, null) as any;
          first.debug = {checkShaderErrors: false};
          // tslint:disable-next-line:no-any
          swappedStub = createHeadlessFallbackRenderer(c, null) as any;
          swappedStub.debug = {checkShaderErrors: false};
          handle.renderer = first;
          return handle;
        },
        // tslint:disable-next-line:no-any
      } as any,
    );
    check(seenOptIn === true, 'ViewOptions.checkShaderErrors forwards to backendFactory');
    check(
      // tslint:disable-next-line:no-any
      (handle.renderer as any).debug.checkShaderErrors === true,
      'ThreeJsView sets checkShaderErrors=true when opted in',
    );
    handle.renderer = swappedStub;
    handle.backendType = 'webgl2';
    readyDef.resolve();
    await vOptIn.backendReadyPromise;
    check(
      swappedStub.debug.checkShaderErrors === true,
      'configureRendererState re-applies checkShaderErrors on async fallback renderer swap',
    );
    vOptIn.dispose();

    // Verify WebGPU backend wires opts (preserveDrawingBuffer + applyShaderErrorChecking).
    const webgpuSrc = fs.readFileSync(
      path.join(findRepoRoot(), 'three-live/src/three-renderer-backend-webgpu.ts'),
      'utf8',
    );
    check(
      webgpuSrc.includes('opts?: ThreeRendererBackendOptions') &&
        webgpuSrc.includes('preserveDrawingBuffer: opts?.preserveDrawingBuffer === true') &&
        webgpuSrc.includes('applyShaderErrorChecking(r, opts?.checkShaderErrors)'),
      'createWebGPURendererBackend forwards preserveDrawingBuffer and calls applyShaderErrorChecking',
    );
  }

  // 4. compileAsync ordering (localLightPool -> compileAsync -> render), ortho camera, & await
  {
    const events: string[] = [];
    const compDef = deferred<void>();
    let compiledCam: THREE.Camera | null = null;
    const canvas = makeFakeCanvas();
    const view = new ThreeJsView(makeFakeContainer(), canvas as unknown as HTMLCanvasElement, {
      autoStart: false,
      backendFactory: (c: HTMLCanvasElement) => {
        // tslint:disable-next-line:no-any
        const stub = createHeadlessFallbackRenderer(c, null) as any;
        stub.compileAsync = (_s: THREE.Scene, cam: THREE.Camera) => {
          compiledCam = cam;
          events.push('compileAsync');
          return compDef.promise;
        };
        stub.render = () => {
          events.push('render');
        };
        return {renderer: stub, ready: Promise.resolve(), backendType: 'webgl2'};
      },
      // tslint:disable-next-line:no-any
    } as any);
    view.setCameraProjection('orthographic');
    events.length = 0; // Discard constructor PMREM / projection-switch renders.
    // Spy on localLightPool.update (mark active so prewarmShaders invokes it).
    // tslint:disable-next-line:no-any
    (view as any).localLightPool = {
      isActive: true,
      configure() {},
      dispose() {},
      update(_cam: THREE.Camera, force?: boolean) {
        events.push(`pool:${Boolean(force)}`);
      },
    };

    let loadResolved = false;
    const loadP = view.loadGLBData(makeMinimalGlb()).then(() => {
      loadResolved = true;
    });
    await flushMicrotasks();
    check(events.includes('compileAsync'), 'loadGLBData invokes renderer.compileAsync');
    check(!events.includes('render'), 'first render waits until compileAsync resolves');
    // Audit #1: rAF stepFrame() / direct render() / shouldContinueLoop() defer while compiling.
    view.stepFrame(1 / 60);
    view.render();
    check(!events.includes('render'), 'stepFrame() and render() defer while compileAsync is pending');
    check(view.shouldContinueLoop() === false, 'shouldContinueLoop() returns false while compileAsync is pending');
    check(!loadResolved, 'loadGLBData awaits pending compileAsync');
    check(canvas.listenerCount('webglcontextlost') === 1, 'attaches webglcontextlost guard while compiling');
    // tslint:disable-next-line:no-any
    check(compiledCam === (view as any).orthoCamera, 'compileAsync receives active orthographic camera');
    const poolIdx = events.indexOf('pool:true');
    const compIdx = events.indexOf('compileAsync');
    check(poolIdx >= 0 && poolIdx < compIdx, 'localLightPool.update(renderCam, true) runs before compileAsync');

    compDef.resolve();
    await loadP;
    check(loadResolved, 'loadGLBData resolves once compileAsync finishes');
    check(events.indexOf('render') > compIdx, 'render runs after compileAsync resolves');
    check(canvas.listenerCount('webglcontextlost') === 0, 'cleans up webglcontextlost listener after settle');
    view.dispose();
  }

  // 5. Fallback to render() on sync throw and async rejection
  {
    for (const mode of ['throw', 'reject'] as const) {
      let renders = 0;
      const view = new ThreeJsView(
        makeFakeContainer(),
        makeFakeCanvas() as unknown as HTMLCanvasElement,
        {
          autoStart: false,
          backendFactory: (c: HTMLCanvasElement) => {
            // tslint:disable-next-line:no-any
            const stub = createHeadlessFallbackRenderer(c, null) as any;
            stub.compileAsync = () => {
              if (mode === 'throw') throw new Error('boom');
              return Promise.reject(new Error('async boom'));
            };
            stub.render = () => {
              renders++;
            };
            return {renderer: stub, ready: Promise.resolve(), backendType: 'webgl2'};
          },
          // tslint:disable-next-line:no-any
        } as any,
      );
      renders = 0; // Discard constructor PMREM renders.
      await view.loadGLBData(makeMinimalGlb());
      check(renders === 1, `compileAsync ${mode} silently falls back to synchronous render()`);
      view.dispose();
    }
  }

  // 6. Cancellation on clearScene(), superseding loadGLBData(), dispose(), and webglcontextlost
  {
    for (const trigger of ['clearScene', 'dispose', 'contextlost', 'supersede'] as const) {
      const pending: Array<ReturnType<typeof deferred<void>>> = [];
      let renders = 0;
      const canvas = makeFakeCanvas();
      const view = new ThreeJsView(makeFakeContainer(), canvas as unknown as HTMLCanvasElement, {
        autoStart: false,
        backendFactory: (c: HTMLCanvasElement) => {
          // tslint:disable-next-line:no-any
          const stub = createHeadlessFallbackRenderer(c, null) as any;
          stub.compileAsync = () => {
            const d = deferred<void>();
            pending.push(d);
            return d.promise;
          };
          stub.render = () => {
            renders++;
          };
          return {renderer: stub, ready: Promise.resolve(), backendType: 'webgl2'};
        },
        // tslint:disable-next-line:no-any
      } as any);

      renders = 0; // Discard constructor PMREM renders.
      let firstDone = false;
      const p1 = view.loadGLBData(makeMinimalGlb()).then(() => {
        firstDone = true;
      });
      await flushMicrotasks();
      check(pending.length === 1 && !firstDone, `${trigger}: first compileAsync is pending`);

      let p2: Promise<void> | null = null;
      if (trigger === 'clearScene') view.clearScene();
      else if (trigger === 'dispose') view.dispose();
      else if (trigger === 'contextlost') canvas.emit('webglcontextlost');
      else p2 = view.loadGLBData(makeMinimalGlb());

      await p1; // Must resolve immediately without waiting for pending[0]!
      check(firstDone, `${trigger}: stalled compileAsync promise resolves immediately`);

      // Resolving the stale compileAsync must NOT render.
      pending[0].resolve();
      await flushMicrotasks();
      check(renders === 0, `${trigger}: settling stale compileAsync does not invoke render()`);

      if (p2) {
        check(pending.length === 2, 'supersede: second load starts fresh compileAsync');
        pending[1].resolve();
        await p2;
        check(renders === 1, 'supersede: second load renders once after its compileAsync resolves');
      }
      check(canvas.listenerCount('webglcontextlost') === 0, `${trigger}: removes webglcontextlost listener`);
      view.dispose();
    }
  }

  // 7. WebGPU uninitialized / device-lost guards + async backend pre-warm-once + gpuDevice.lost cancel
  {
    let compileCalls = 0;
    let renders = 0;
    const vUninit = new ThreeJsView(
      makeFakeContainer(),
      makeFakeCanvas() as unknown as HTMLCanvasElement,
      {
        autoStart: false,
        backendFactory: (c: HTMLCanvasElement) => {
          // tslint:disable-next-line:no-any
          const stub = createHeadlessFallbackRenderer(c, null) as any;
          stub._initialized = false;
          stub.compileAsync = () => {
            compileCalls++;
            return Promise.resolve();
          };
          stub.render = () => {
            renders++;
          };
          return {
            renderer: stub,
            ready: Promise.resolve(),
            backendType: 'webgpu',
            isAsync: false,
            isWebGPURenderer: true,
          };
        },
        // tslint:disable-next-line:no-any
      } as any,
    );
    renders = 0; // Discard constructor PMREM renders.
    await vUninit.loadGLBData(makeMinimalGlb());
    check(compileCalls === 0 && renders === 1, 'skips compileAsync when WebGPURenderer._initialized === false');
    vUninit.dispose();

    // Async backend: model loads before backendHandle.ready resolves -> pre-warms once when ready.
    const readyDef = deferred<void>();
    const devLostDef = deferred<{reason: string}>();
    let asyncCompiles = 0;
    let pendingAsyncCompile = deferred<void>();
    const vAsync = new ThreeJsView(
      makeFakeContainer(),
      makeFakeCanvas() as unknown as HTMLCanvasElement,
      {
        autoStart: false,
        backendFactory: (c: HTMLCanvasElement) => {
          // tslint:disable-next-line:no-any
          const stub = createHeadlessFallbackRenderer(c, null) as any;
          stub._initialized = true;
          stub._isDeviceLost = false;
          stub.backend = {isWebGPUBackend: true, device: {lost: devLostDef.promise}};
          stub.compileAsync = () => {
            asyncCompiles++;
            pendingAsyncCompile = deferred<void>();
            return pendingAsyncCompile.promise;
          };
          return {
            renderer: stub,
            ready: readyDef.promise,
            backendType: 'webgpu',
            isAsync: true,
            isWebGPURenderer: true,
          };
        },
        // tslint:disable-next-line:no-any
      } as any,
    );
    await vAsync.loadGLBData(makeMinimalGlb());
    check(asyncCompiles === 0, 'skips compileAsync while async backendReady === false');
    readyDef.resolve();
    await vAsync.backendReadyPromise;
    check(asyncCompiles === 1, 'async backendReadyPromise pre-warms shaders once for already-loaded model');
    pendingAsyncCompile.resolve();
    await flushMicrotasks();

    // Second load while backend is ready: gpuDevice.lost cancels pending compileAsync immediately.
    const load2 = vAsync.loadGLBData(makeMinimalGlb());
    await flushMicrotasks();
    check(asyncCompiles === 2, 'subsequent load after ready runs compileAsync');
    devLostDef.resolve({reason: 'unknown'});
    await load2;
    check(true, 'gpuDevice.lost immediately cancels and resolves pending compileAsync');
    vAsync.dispose();
  }

  // 8. Audit #3/#4: sync context loss inside compileAsync (no hang/unhandled rejection) + throwing thenables
  {
    let unhandled = 0;
    const onUnhandled = () => {
      unhandled++;
    };
    process.on('unhandledRejection', onUnhandled);
    try {
      const canvas = makeFakeCanvas();
      let renders = 0;
      const syncLostDef = deferred<void>();
      const vLost = new ThreeJsView(makeFakeContainer(), canvas as unknown as HTMLCanvasElement, {
        autoStart: false,
        backendFactory: (c: HTMLCanvasElement) => {
          // tslint:disable-next-line:no-any
          const stub = createHeadlessFallbackRenderer(c, null) as any;
          stub.compileAsync = () => {
            canvas.emit('webglcontextlost');
            return syncLostDef.promise;
          };
          stub.render = () => {
            renders++;
          };
          return {renderer: stub, ready: Promise.resolve(), backendType: 'webgl2'};
        },
        // tslint:disable-next-line:no-any
      } as any);
      renders = 0;
      await vLost.loadGLBData(makeMinimalGlb());
      syncLostDef.reject(new Error('lost after sync contextloss'));
      await flushMicrotasks();
      check(renders === 0, 'sync webglcontextlost inside compileAsync skips render and resolves');
      check(unhandled === 0, 'early-return rejected compileAsync promise does not trigger unhandledRejection');
      check(canvas.listenerCount('webglcontextlost') === 0, 'sync contextloss leaves 0 listeners');
      vLost.dispose();

      // Throwing .then getter and throwing .then() call must fall back to render and clear pending state.
      for (const mode of ['getter', 'call'] as const) {
        let rCount = 0;
        const tCanvas = makeFakeCanvas();
        const vBad = new ThreeJsView(makeFakeContainer(), tCanvas as unknown as HTMLCanvasElement, {
          autoStart: false,
          backendFactory: (c: HTMLCanvasElement) => {
            // tslint:disable-next-line:no-any
            const stub = createHeadlessFallbackRenderer(c, null) as any;
            stub.compileAsync = () => {
              if (mode === 'getter') {
                return Object.defineProperty({}, 'then', {
                  get() {
                    throw new Error('bad then getter');
                  },
                });
              }
              return {
                then() {
                  throw new Error('bad then call');
                },
              };
            };
            stub.render = () => {
              rCount++;
            };
            return {renderer: stub, ready: Promise.resolve(), backendType: 'webgl2'};
          },
          // tslint:disable-next-line:no-any
        } as any);
        rCount = 0;
        await vBad.loadGLBData(makeMinimalGlb());
        check(rCount === 1, `throwing thenable (${mode}) resolves and falls back to render()`);
        vBad.render();
        check(rCount === 2, `throwing thenable (${mode}) clears cancelPendingCompile so subsequent render() works`);
        check(tCanvas.listenerCount('webglcontextlost') === 0, `throwing thenable (${mode}) cleans up listener`);
        vBad.dispose();
      }
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  }

  console.log(`Solar attrs & compileAsync tests: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
