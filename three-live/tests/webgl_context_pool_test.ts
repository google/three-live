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

import * as THREE from 'three';
import {sceneToGLB} from '../src/three-convert';
import {ThreeJsView} from '../src/three-js-view';
import {ThreeLiveElement} from '../src/three-live-element';
import {
  DEFAULT_MAX_ACTIVE_WEBGL_CONTEXTS,
  getWebGLContextBudgetManager,
  WebGLContextBudgetManager,
  type WebGLContextClient,
} from '../src/webgl-context-pool';

let passed = 0;
let failed = 0;

function assert(cond: boolean, msg: string): void {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error('FAIL:', msg);
  }
}

async function run(): Promise<void> {
  console.log('=== Testing Multi-Viewer LRU WebGL Context Pool ===');

  // 1. Unit tests for WebGLContextBudgetManager
  {
    const mgr = new WebGLContextBudgetManager();
    assert(
      mgr.getMaxActive() === DEFAULT_MAX_ACTIVE_WEBGL_CONTEXTS,
      'default maxActiveWebGLContexts is 8',
    );
    mgr.setMaxActive(3);

    const evicted: string[] = [];
    const makeClient = (
      id: string,
      opts: {inView?: boolean; xr?: boolean} = {},
    ): WebGLContextClient & {inView: boolean; xr: boolean} => {
      const c = {
        inView: opts.inView ?? true,
        xr: opts.xr ?? false,
        isInViewport: () => c.inView,
        isProtectedFromEviction: () => c.xr,
        evictWebGLContext: () => {
          evicted.push(id);
        },
      };
      return c;
    };

    const a = makeClient('A', {inView: true});
    const b = makeClient('B', {inView: false});
    const c = makeClient('C', {inView: false, xr: true});
    const d = makeClient('D', {inView: true});

    mgr.acquire(a);
    mgr.acquire(b);
    mgr.acquire(c);
    assert(mgr.activeCount === 3, '3 clients acquired within cap');

    // Acquiring D must evict offscreen unprotected B (not visible A, not XR-protected C)
    const res = mgr.acquire(d);
    assert(
      res.evicted === 1 && evicted.join(',') === 'B',
      'evicts offscreen unprotected LRU client B before visible A or XR C',
    );
    assert(mgr.activeCount === 3 && !mgr.has(b) && mgr.has(d), 'active count remains capped at 3');

    // Touch A so D becomes older, then acquire E -> evicts oldest unprotected D (since C is XR)
    mgr.touch(a);
    const e = makeClient('E', {inView: true});
    mgr.acquire(e);
    assert(
      evicted.join(',') === 'B,D' && mgr.has(a) && mgr.has(c) && mgr.has(e),
      'respects touch() LRU ordering and skips XR-protected client C',
    );

    // Lowering cap trims excess immediately
    mgr.setMaxActive(2);
    assert(mgr.activeCount === 2, 'lowering maxActive trims active pool immediately');
  }

  // 2. End-to-end 12-<three-live> grid test with maxActiveWebGLContexts = 4
  {
    const ioCallbacks = new Map<any, (entries: any[]) => void>();
    const prevIO = (globalThis as any).IntersectionObserver;
    (globalThis as any).IntersectionObserver = class {
      private cb: (entries: any[]) => void;
      constructor(cb: (entries: any[]) => void) {
        this.cb = cb;
      }
      observe(target: any) {
        ioCallbacks.set(target, this.cb);
      }
      disconnect() {}
    };

    let loseContextCalls = 0;
    const makeMockEl = (tag: string): any => {
      const attrs = new Map<string, string>();
      const listeners = new Map<string, Function[]>();
      const el: any = {
        tagName: tag.toUpperCase(),
        style: {cssText: '', touchAction: '', opacity: '', display: ''},
        children: [] as any[],
        dataset: {},
        textContent: '',
        className: '',
        id: '',
        alt: '',
        src: '',
        width: 320,
        height: 240,
        setAttribute: (k: string, v: string) => attrs.set(k, v),
        getAttribute: (k: string) => attrs.get(k) ?? null,
        hasAttribute: (k: string) => attrs.has(k),
        removeAttribute: (k: string) => attrs.delete(k),
        addEventListener: (ev: string, fn: Function) => {
          const list = listeners.get(ev) ?? [];
          list.push(fn);
          listeners.set(ev, list);
        },
        removeEventListener: () => {},
        appendChild: (c: any) => {
          el.children.push(c);
          return c;
        },
        remove: () => {
          el._removed = true;
        },
        getBoundingClientRect: () => ({left: 0, top: 0, width: 320, height: 240}),
        toDataURL: () => 'data:image/png;base64,AAAA',
        getContext: () => null,
      };
      return el;
    };

    const headChildren: any[] = [];
    (globalThis as any).document = {
      readyState: 'complete',
      head: {appendChild: (n: any) => headChildren.push(n)},
      getElementById: (id: string) => headChildren.find((c) => c.id === id) ?? null,
      createElement: makeMockEl,
      createElementNS: (_ns: string, tag: string) => makeMockEl(tag),
      querySelectorAll: () => [],
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    (globalThis as any).getComputedStyle = () => ({position: 'relative'});

    class GridThreeLive extends ThreeLiveElement {
      public attrs = new Map<string, string>();
      public override style: any = {};
      public domChildren: any[] = [];
      public events: string[] = [];

      override getAttribute(name: string): string | null {
        return this.attrs.get(name) ?? null;
      }
      override setAttribute(name: string, value: string): void {
        const old = this.getAttribute(name);
        this.attrs.set(name, String(value));
        this.attributeChangedCallback(name, old, String(value));
      }
      override removeAttribute(name: string): void {
        const old = this.getAttribute(name);
        this.attrs.delete(name);
        this.attributeChangedCallback(name, old, null);
      }
      override hasAttribute(name: string): boolean {
        return this.attrs.has(name);
      }
      override addEventListener(): void {}
      override removeEventListener(): void {}
      override dispatchEvent(ev: any): boolean {
        this.events.push(ev.type);
        return true;
      }
      override querySelector(sel: string): any {
        if (sel === 'canvas') {
          return this.domChildren.find((c) => c.tagName === 'CANVAS' && !c._removed) ?? null;
        }
        return null;
      }
      override querySelectorAll(): any {
        return [];
      }
      override appendChild(child: any): any {
        child.replaceWith = (next: any) => {
          const idx = this.domChildren.indexOf(child);
          if (idx >= 0) this.domChildren[idx] = next;
          else this.domChildren.push(next);
          child._removed = true;
          next.replaceWith = child.replaceWith;
        };
        this.domChildren.push(child);
        return child;
      }
    }

    const pool = getWebGLContextBudgetManager();
    pool.reset();
    ThreeLiveElement.maxActiveWebGLContexts = 4;

    ThreeLiveElement.registerRenderer('auto', (container, canvas, opts) => {
      const view = new ThreeJsView(container, canvas, opts);
      // Expose a mock WEBGL_lose_context extension so we can verify explicit release
      (view as any).getGLContext = () => ({
        getExtension: (name: string) =>
          name === 'WEBGL_lose_context'
            ? {
                loseContext: () => {
                  loseContextCalls++;
                },
              }
            : null,
      });
      return view;
    });

    const scene = new THREE.Scene();
    scene.add(
      new THREE.Mesh(
        new THREE.BoxGeometry(1, 1, 1),
        new THREE.MeshStandardMaterial({color: 0x38bdf8}),
      ),
    );
    const glb = sceneToGLB(scene);

    const elements: GridThreeLive[] = [];
    let maxObservedActive = 0;

    try {
      for (let i = 0; i < 12; i++) {
        const el = new GridThreeLive();
        el.connectedCallback();
        await el.loadModel(glb);
        el.viewer!.setCamera(i * 20, 25, 3.5);
        el.viewer!.jumpCameraToGoal();
        elements.push(el);

        // Simulate scrolling earlier cards offscreen as later cards enter
        if (i >= 3) {
          const off = elements[i - 3];
          ioCallbacks.get(off)?.([{isIntersecting: false}]);
        }

        const liveViewers = elements.filter((e) => e.viewer !== null).length;
        if (liveViewers > maxObservedActive) maxObservedActive = liveViewers;
        assert(
          pool.activeCount <= 4 && liveViewers <= 4,
          `card ${i}: active contexts (${pool.activeCount}) and live viewers (${liveViewers}) stay <= 4`,
        );
      }

      assert(maxObservedActive === 4, 'pool utilizes up to the configured cap of 4');
      assert(loseContextCalls >= 8, `explicitly released >= 8 evicted WebGL contexts (got ${loseContextCalls})`);

      // Verify evicted element 0 has snapshot poster & evicted event
      const el0 = elements[0];
      assert(el0.viewer === null, 'offscreen card 0 was evicted');
      assert(
        el0.events.includes('three-context-evicted'),
        'evicted card 0 dispatched three-context-evicted',
      );
      const posterImg = el0.domChildren.find((c) => c.tagName === 'IMG');
      assert(
        Boolean(posterImg && posterImg.src.startsWith('data:image/png')),
        'evicted card 0 snapshotted canvas into poster <img>',
      );

      // Protect card 11 with an active XR session; scroll card 0 back into viewport
      const el11 = elements[11];
      assert(el11.viewer !== null, 'latest card 11 is active');
      el11.viewer!.xrSessionActive = true;
      ioCallbacks.get(el11)?.([{isIntersecting: false}]);

      const oldCanvas0 = el0.querySelector('canvas');
      ioCallbacks.get(el0)?.([{isIntersecting: true}]);
      await el0.whenReady(2000);

      assert(el0.viewer !== null, 'scrolling card 0 back into view rehydrates its ThreeJsView');
      assert(
        el0.querySelector('canvas') !== oldCanvas0,
        'rehydration swaps in a fresh <canvas> so WebGL2 is not bound to a lost context',
      );

      // Rebuilding in one step (as leaving AR does) releases the old context, whose
      // 'webglcontextlost' then arrives late, on the canvas that was replaced.
      const xrEl = new GridThreeLive();
      xrEl.connectedCallback();
      await xrEl.loadModel(glb);
      const arCanvas = xrEl.querySelector('canvas');
      const onCanvas: Record<string, (e: unknown) => void> = {};
      arCanvas.addEventListener = (type: string, fn: (e: unknown) => void) => {
        onCanvas[type] = fn;
      };
      arCanvas.__tlCtxBound = false;
      const xrInternals = xrEl as unknown as {
        xrNeedsWebGL: boolean;
        bindCanvasContextListeners(c: unknown): void;
      };
      xrInternals.bindCanvasContextListeners(arCanvas);
      xrInternals.xrNeedsWebGL = true;
      xrEl._releaseXRViewer();
      onCanvas['webglcontextlost']({preventDefault: () => {}});
      await xrEl.whenReady(2000);
      assert(
        xrEl.viewer !== null && !xrEl.viewer.isPaused(),
        'a late context loss on the replaced canvas does not pause the new viewer',
      );
      const rebuilt = xrEl.viewer;
      onCanvas['webglcontextrestored']({});
      assert(
        xrEl.viewer === rebuilt && !xrEl.events.includes('three-context-lost'),
        'context events from the replaced canvas are ignored',
      );
      xrEl.disconnectedCallback();
      assert(
        el0.events.includes('three-context-rehydrated'),
        'rehydrated card 0 dispatched three-context-rehydrated',
      );
      assert(
        el11.viewer !== null,
        'active WebXR card 11 was protected from eviction during rehydration',
      );
      assert(
        pool.activeCount <= 4 && elements.filter((e) => e.viewer !== null).length <= 4,
        'active contexts remain <= 4 after rehydration',
      );

      // Saved camera orbit on card 0 (theta=0, phi=25deg, radius=3.5) restored!
      const restoredOrbit = el0.viewer!.getCameraOrbit();
      assert(
        Math.abs((restoredOrbit.phi * 180) / Math.PI - 25) < 0.5 &&
          Math.abs(restoredOrbit.radius - 3.5) < 0.05,
        'rehydrated card 0 restores its pre-eviction camera orbit',
      );

      // Teardown releases all slots cleanly
      for (const el of elements) {
        el.disconnectedCallback();
      }
      assert(pool.activeCount === 0, 'disconnecting all elements releases all pool slots');

      // 4. WebGPU GPUDevice loss replaces canvas and falls back to 'webgl2' factory.
      {
        const {
          getWebRendererFactory,
          registerWebRendererFactory,
        } = await import('../src/renderer-adapter');
        const {createHeadlessFallbackRenderer} = await import(
          '../src/three-renderer-backend'
        );
        const prevWebgpu = getWebRendererFactory('webgpu');
        const prevWebgl2 = getWebRendererFactory('webgl2');
        let lastWebgpuOpts: {onDeviceLost?: (info: {reason?: string; message?: string}) => void} | null = null;
        let webgpuBuilds = 0;
        let webgl2Builds = 0;
        let lastWebgl2Opts: {antialias?: boolean} | null = null;
        try {
          registerWebRendererFactory('webgpu', (container, canvas, opts) => {
            webgpuBuilds++;
            lastWebgpuOpts = opts;
            return new (ThreeJsView as any)(container, canvas, {
              ...opts,
              backendFactory: (c: HTMLCanvasElement) => ({
                renderer: createHeadlessFallbackRenderer(c, null),
                backendType: 'webgpu',
                isAsync: false,
                isWebGPURenderer: true,
                ready: Promise.resolve(),
              }),
            });
          });
          registerWebRendererFactory('webgl2', (container, canvas, opts) => {
            webgl2Builds++;
            lastWebgl2Opts = opts;
            return new (ThreeJsView as any)(container, canvas, {
              ...opts,
              backendFactory: (c: HTMLCanvasElement) => ({
                renderer: createHeadlessFallbackRenderer(c, null),
                backendType: 'webgl2',
                isAsync: false,
                isWebGPURenderer: false,
                ready: Promise.resolve(),
              }),
            });
          });
          const wgEl = new GridThreeLive();
          wgEl.setAttribute('renderer', 'webgpu');
          wgEl.connectedCallback();
          await wgEl.loadModel(glb);
          const firstCanvas = wgEl.querySelector('canvas');
          const firstViewer = wgEl.viewer;
          assert(webgpuBuilds === 1 && webgl2Builds === 0, 'WebGPU element starts on webgpu factory');

          lastWebgpuOpts?.onDeviceLost?.({reason: 'destroyed', message: 'GPU jetsam'});
          await wgEl.whenReady(2000);
          assert(webgl2Builds === 1 && webgpuBuilds === 1, 'WebGPU device loss switches to webgl2 factory');
          assert(lastWebgl2Opts?.antialias === false, 'WebGPU fallback disables MSAA (antialias=false)');
          assert(wgEl.viewer !== firstViewer && wgEl.viewer !== null, 'WebGPU device loss creates a fresh viewer');
          assert(wgEl.querySelector('canvas') !== firstCanvas, 'WebGPU device loss replaces the dead canvas');
          assert(wgEl.events.includes('three-context-lost'), 'WebGPU device loss fires three-context-lost');
          assert(wgEl.events.includes('three-context-restored'), 'WebGPU device loss fires three-context-restored');

          // Subsequent loads stay latched on webgl2 and succeed.
          await wgEl.loadModel(glb);
          assert(webgpuBuilds === 1 && wgEl.isModelLoaded, 'subsequent model load succeeds on latched webgl2 fallback');
          wgEl.disconnectedCallback();
        } finally {
          if (prevWebgpu) registerWebRendererFactory('webgpu', prevWebgpu);
          if (prevWebgl2) registerWebRendererFactory('webgl2', prevWebgl2);
        }
      }
    } finally {
      pool.reset();
      ThreeLiveElement.maxActiveWebGLContexts = DEFAULT_MAX_ACTIVE_WEBGL_CONTEXTS;
      (globalThis as any).IntersectionObserver = prevIO;
    }
  }

  console.log(`=== WebGL Context Pool tests: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
