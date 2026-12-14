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
import {getSharedRegistry, registerPlugin} from '../src/plugin';
import {sceneToGLB} from '../src/three-convert';
import {ThreeJsView} from '../src/three-js-view';
import {ThreeLiveElement} from '../src/three-live-element';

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

function approx(a: number, b: number, eps = 1e-3): boolean {
  return Math.abs(a - b) <= eps;
}

function makeMockContainer(attrs: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(attrs));
  return {
    getAttribute: (k: string) => (map.has(k) ? map.get(k)! : null),
    hasAttribute: (k: string) => map.has(k),
    setAttribute: (k: string, v: string) => map.set(k, v),
    removeAttribute: (k: string) => map.delete(k),
    getBoundingClientRect: () => ({width: 640, height: 480}),
    appendChild: () => {},
  } as unknown as HTMLElement;
}

function makeMockCanvas() {
  const listeners = new Map<string, Array<(e: any) => void>>();
  return {
    width: 640,
    height: 480,
    style: {cssText: ''},
    getBoundingClientRect: () => ({width: 640, height: 480}),
    addEventListener: (type: string, fn: (e: any) => void) => {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type)!.push(fn);
    },
    removeEventListener: (type: string, fn: (e: any) => void) => {
      const list = listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx !== -1) list.splice(idx, 1);
    },
    dispatchEvent: (e: {type: string; [k: string]: any}) => {
      for (const fn of listeners.get(e.type) || []) fn(e);
      return true;
    },
    getContext: () => null,
  } as unknown as HTMLCanvasElement;
}

async function run(): Promise<void> {
  console.log('=== Testing PR 1: Demand Rendering, Offscreen Pause, Dynamic DPR & Context Recovery ===');

  // Install deterministic fake requestAnimationFrame / cancelAnimationFrame
  const origRaf = globalThis.requestAnimationFrame;
  const origCancel = globalThis.cancelAnimationFrame;
  const origWin = (globalThis as any).window;
  let nextRafId = 1;
  const rafQueue = new Map<number, (now: number) => void>();
  (globalThis as any).requestAnimationFrame = (cb: (now: number) => void) => {
    const id = nextRafId++;
    rafQueue.set(id, cb);
    return id;
  };
  (globalThis as any).cancelAnimationFrame = (id: number) => {
    rafQueue.delete(id);
  };
  (globalThis as any).window = {devicePixelRatio: 2};

  const flushRaf = (nowMs: number) => {
    const entries = [...rafQueue.entries()];
    rafQueue.clear();
    for (const [, cb] of entries) cb(nowMs);
    return entries.length;
  };

  try {
    const scene = new THREE.Scene();
    const box = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshStandardMaterial({color: 0x38bdf8}),
    );
    box.name = 'HeroBox';
    scene.add(box);
    const glb = sceneToGLB(scene);
    // Same scene with a baked `animate(t)` clip, for playback-restore checks.
    const animScene = new THREE.Scene();
    const animBox = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
    animBox.name = 'HeroBox';
    animScene.add(animBox);
    animScene.userData.animate = (t: number) => {
      animBox.rotation.y = t;
    };
    const animGlb = sceneToGLB(animScene);

    // 1. Demand-driven RAF sleeps when idle and wakes on mutations
    {
      const container = makeMockContainer({});
      const canvas = makeMockCanvas();
      const view = new ThreeJsView(container, canvas);
      await view.loadGLB(glb);
      view.jumpCameraToGoal();

      view.start();
      assert(!view.isIdle(), 'view schedules initial RAF frame on start()');
      const ran = flushRaf(100);
      assert(ran === 1, 'initial RAF tick executes once');
      assert(view.isIdle(), 'static settled viewer goes idle (0% idle GPU)');
      assert(rafQueue.size === 0, 'no dangling RAF callbacks when idle');

      // Camera change wakes the loop and settles back to idle
      view.setCamera(45, 25, 4.0);
      assert(!view.isIdle(), 'setCamera wakes idle viewer');
      let ticks = 0;
      let t = 116;
      while (!view.isIdle() && ticks < 200) {
        flushRaf(t);
        t += 16;
        ticks++;
      }
      assert(ticks > 1 && ticks < 200 && view.isIdle(), `camera damping settles back to idle in ${ticks} frames`);

      // Exposure mutation wakes loop for 1 frame and sleeps again
      view.setExposure(1.4);
      assert(!view.isIdle(), 'setExposure wakes idle viewer');
      flushRaf(t + 16);
      assert(view.isIdle(), 'returns to idle immediately after single-frame appearance change');

      // Pause suppresses requestRender until resumed
      view.setPaused(true);
      assert(view.isPaused(), 'setPaused(true) marks viewer paused');
      view.requestRender();
      assert(view.isIdle(), 'requestRender does not schedule RAF while paused');
      view.setPaused(false);
      assert(!view.isIdle(), 'setPaused(false) resumes and schedules a render frame');
      flushRaf(t + 32);
      assert(view.isIdle(), 'resumed frame settles cleanly to idle');

      view.dispose();
    }

    // 2. Plugin needsContinuousFrame opt-in keeps RAF alive only while active
    {
      let active = true;
      const testPlugin = {
        name: '__test_continuous_frame__',
        needsContinuousFrame: () => active,
      };
      registerPlugin(testPlugin);
      try {
        const view = new ThreeJsView(makeMockContainer({}), makeMockCanvas());
        await view.loadGLB(glb);
        view.jumpCameraToGoal();
        view.start();
        flushRaf(1000);
        assert(!view.isIdle(), 'stays active while plugin.needsContinuousFrame() is true');
        active = false;
        flushRaf(1016);
        assert(view.isIdle(), 'returns to idle once plugin.needsContinuousFrame() becomes false');
        view.dispose();
      } finally {
        const list = getSharedRegistry().plugins;
        const idx = list.findIndex((p) => p.name === '__test_continuous_frame__');
        if (idx !== -1) list.splice(idx, 1);
      }
    }

    // 2b. Re-entrant requestRender() / start() inside plugin.onUpdate() must NEVER fork duplicate RAF chains or clobber dt
    {
      let requestAgain = true;
      const seenDts: number[] = [];
      const reentrantPlugin = {
        name: '__test_reentrant_request_render__',
        onUpdate: (v: any, dt: number) => {
          seenDts.push(dt);
          if (requestAgain) {
            v.requestRender?.();
            v.start?.();
          }
        },
        needsContinuousFrame: () => requestAgain,
      };
      registerPlugin(reentrantPlugin);
      try {
        const view = new ThreeJsView(makeMockContainer({}), makeMockCanvas());
        await view.loadGLB(glb);
        view.setAutoRotate(true);
        (view as any).autoRotateDelay = 0;
        view.jumpCameraToGoal();
        const rotBefore = view.turntableRotation;
        seenDts.length = 0;
        view.start();
        let maxQueued = rafQueue.size;
        let maxExecuted = 0;
        let ts = 2000;
        for (let i = 0; i < 10; i++) {
          ts += 16;
          const ran = flushRaf(ts);
          if (ran > maxExecuted) maxExecuted = ran;
          if (rafQueue.size > maxQueued) maxQueued = rafQueue.size;
        }
        assert(maxExecuted === 1, `at most 1 RAF executes per frame under re-entrant requestRender (got ${maxExecuted})`);
        assert(maxQueued === 1, `at most 1 RAF queued per frame under re-entrant requestRender (got ${maxQueued})`);
        assert(
          seenDts.slice(1).every((d) => approx(d, 0.016, 1e-3)),
          `frame dt stays positive & accurate without lastFrameTime clobber (got ${seenDts.slice(1).map((d) => d.toFixed(4)).join(',')})`,
        );
        assert(
          view.turntableRotation > rotBefore,
          `auto-rotate advances smoothly (before=${rotBefore.toFixed(4)}, after=${view.turntableRotation.toFixed(4)})`,
        );
        requestAgain = false;
        view.setAutoRotate(false);
        flushRaf(ts + 16);
        assert(view.isIdle() && rafQueue.size === 0, 'settles cleanly to 0 queued RAFs with no orphaned loops');
        view.dispose();
      } finally {
        const list = getSharedRegistry().plugins;
        const idx = list.findIndex((p) => p.name === '__test_reentrant_request_render__');
        if (idx !== -1) list.splice(idx, 1);
      }
    }

    // 3. Adaptive Dynamic DPR steps down under heavy load and restores crisp DPR on settle
    {
      const view = new ThreeJsView(makeMockContainer({}), makeMockCanvas(), {maxDpr: 2});
      await view.loadGLB(glb);
      view.jumpCameraToGoal();
      assert(approx(view.getEffectiveDpr(), 2.0), 'starts at full maxDpr=2.0');

      // 6 slow interactive frames (> 24 ms EMA) step DPR down 2.0 -> 1.5
      for (let i = 0; i < 6; i++) {
        view.recordRenderDurationForDpr(35, true);
      }
      assert(approx(view.getEffectiveDpr(), 1.5), `steps DPR down to 1.5 (got ${view.getEffectiveDpr()})`);

      // 6 more slow interactive frames step DPR down 1.5 -> 1.0
      for (let i = 0; i < 6; i++) {
        view.recordRenderDurationForDpr(35, true);
      }
      assert(approx(view.getEffectiveDpr(), 1.0), `steps DPR down to 1.0 (got ${view.getEffectiveDpr()})`);

      // Starting loop while settled triggers final crisp full-DPR restore frame
      view.start();
      flushRaf(2000);
      assert(approx(view.getEffectiveDpr(), 2.0), 'restores full crisp maxDpr when settling into idle');
      flushRaf(2016);
      assert(view.isIdle(), 'sleeps cleanly after full-DPR settle frame');
      view.dispose();
    }

    // 4. ThreeLiveElement IntersectionObserver pause & WebGL context-loss recovery
    {
      let ioCallback: ((entries: Array<{isIntersecting: boolean}>) => void) | null = null;
      const origIO = (globalThis as any).IntersectionObserver;
      const origDoc = (globalThis as any).document;
      const origGetComputedStyle = (globalThis as any).getComputedStyle;
      let canvasRef: any = null;
      const events: Array<{type: string; detail: any}> = [];

      (globalThis as any).IntersectionObserver = class MockIO {
        constructor(cb: any) {
          ioCallback = cb;
        }
        observe() {}
        disconnect() {}
      };
      (globalThis as any).getComputedStyle = () => ({position: 'relative'});
      (globalThis as any).document = {
        createElement: (tag: string) => {
          if (tag === 'canvas') {
            canvasRef = makeMockCanvas();
            return canvasRef;
          }
          return {
            style: {cssText: ''},
            setAttribute: () => {},
            appendChild: () => {},
            remove: () => {},
            addEventListener: () => {},
          };
        },
        createElementNS: () => ({
          style: {},
          setAttribute: () => {},
          appendChild: () => {},
        }),
        createTextNode: (t: string) => ({textContent: t}),
        addEventListener: () => {},
      };

      ThreeLiveElement.registerRenderer('auto', (c, cv, o) => new ThreeJsView(c, cv, o));

      class TestEl extends ThreeLiveElement {
        private attrs = new Map<string, string>();
        style: any = {display: 'block', position: 'relative', overflow: 'hidden'};
        getAttribute(k: string) {
          return this.attrs.has(k) ? this.attrs.get(k)! : null;
        }
        hasAttribute(k: string) {
          return this.attrs.has(k);
        }
        setAttribute(k: string, v: string) {
          const prev = this.getAttribute(k);
          this.attrs.set(k, v);
          this.attributeChangedCallback(k, prev, v);
        }
        removeAttribute(k: string) {
          const prev = this.getAttribute(k);
          this.attrs.delete(k);
          this.attributeChangedCallback(k, prev, null);
        }
        querySelector() {
          return null;
        }
        querySelectorAll() {
          return [];
        }
        appendChild() {}
        dispatchEvent(ev: any) {
          events.push({type: ev.type, detail: ev.detail});
          return true;
        }
      }

      try {
        const el = new TestEl();
        el.connectedCallback();
        await el.loadModel(animGlb);
        assert(el.viewer !== null, 'viewer created on connectedCallback');
        assert(ioCallback !== null, 'IntersectionObserver registered');

        // Offscreen pauses viewer
        ioCallback!([{isIntersecting: false}]);
        assert(el.viewer!.isPaused(), 'offscreen IntersectionObserver pauses viewer');
        assert(
          events.some((e) => e.type === 'three-visibility-change' && e.detail?.visible === false),
          'fires three-visibility-change(visible:false)',
        );

        // Back on screen resumes viewer
        ioCallback!([{isIntersecting: true}]);
        assert(!el.viewer!.isPaused(), 'onscreen IntersectionObserver resumes viewer');

        // Animation playback state to carry across the restore: paused, scrubbed, 2x speed.
        assert(el.availableAnimations.length === 1, 'baked animate(t) clip available');
        el.play();
        el.pause();
        el.timeScale = 2;
        el.currentTime = 1.25;

        // WebGL context lost calls preventDefault() and pauses
        el.viewer!.setCamera(60, 20, 4.5);
        el.viewer!.jumpCameraToGoal();
        const prevViewer = el.viewer;
        let prevented = false;
        canvasRef.dispatchEvent({
          type: 'webglcontextlost',
          preventDefault: () => {
            prevented = true;
          },
        });
        assert(prevented, 'webglcontextlost calls e.preventDefault() so browser can restore context');
        assert(el.viewer!.isPaused(), 'webglcontextlost pauses viewer');
        assert(events.some((e) => e.type === 'three-context-lost'), 'fires three-context-lost');

        // WebGL context restored recreates viewer, reloads currentModel, restores camera
        const viewerProto = Object.getPrototypeOf(prevViewer) as {loadGLBData: (...a: unknown[]) => Promise<void>};
        const origLoadGLB = viewerProto.loadGLBData;
        let restoreLoads = 0;
        viewerProto.loadGLBData = function (this: unknown, ...a: unknown[]) {
          restoreLoads++;
          return origLoadGLB.apply(this, a);
        };
        canvasRef.dispatchEvent({type: 'webglcontextrestored'});
        assert(events.some((e) => e.type === 'three-context-restored'), 'fires three-context-restored synchronously');
        // Wait for async GLB reload inside recoverFromContextRestore
        for (let i = 0; i < 30; i++) {
          if (el.viewer && el.viewer.meshes.length === 1 && el.viewer.getCameraOrbit().radius > 4) break;
          await new Promise((r) => setTimeout(r, 20));
        }
        // Let any (buggy) second concurrent reload land before counting.
        await new Promise((r) => setTimeout(r, 200));
        viewerProto.loadGLBData = origLoadGLB;
        assert(el.viewer !== null && el.viewer !== prevViewer, 'recreates ThreeJsView on restore');
        assert(el.viewer!.meshes.length === 1, 'reloads currentModel meshes on restore');
        assert(restoreLoads === 1, `context restore reloads the model exactly once (got ${restoreLoads})`);
        let modelRoots = 0;
        el.viewer!.scene.traverse((o: {isMesh?: boolean}) => {
          if (o.isMesh) modelRoots++;
        });
        assert(modelRoots === 1, `context restore does not duplicate the model (got ${modelRoots} meshes)`);
        assert(
          el.paused && approx(el.currentTime, 1.25, 1e-3) && el.timeScale === 2,
          `context restore keeps paused animation time + speed (paused=${el.paused}, t=${el.currentTime}, speed=${el.timeScale})`,
        );

        // A playing animation keeps playing across a second loss/restore.
        el.play();
        const viewer2 = el.viewer;
        canvasRef.dispatchEvent({type: 'webglcontextlost', preventDefault: () => {}});
        canvasRef.dispatchEvent({type: 'webglcontextrestored'});
        for (let i = 0; i < 30; i++) {
          if (el.viewer && el.viewer !== viewer2 && el.viewer.meshes.length === 1) break;
          await new Promise((r) => setTimeout(r, 20));
        }
        await new Promise((r) => setTimeout(r, 100));
        assert(el.viewer !== viewer2 && !el.paused, 'context restore resumes a playing animation');

        // API changes made while the context is lost survive the restore.
        const viewer3 = el.viewer;
        canvasRef.dispatchEvent({type: 'webglcontextlost', preventDefault: () => {}});
        el.pause();
        el.currentTime = 0.5;
        canvasRef.dispatchEvent({type: 'webglcontextrestored'});
        for (let i = 0; i < 30; i++) {
          if (el.viewer && el.viewer !== viewer3 && el.viewer.meshes.length === 1) break;
          await new Promise((r) => setTimeout(r, 20));
        }
        await new Promise((r) => setTimeout(r, 100));
        assert(
          el.viewer !== viewer3 && el.paused && approx(el.currentTime, 0.5, 1e-3),
          `pause/seek during context loss survive the restore (paused=${el.paused}, t=${el.currentTime})`,
        );

        // Pool eviction + rehydrate carries playback too; API calls while
        // evicted are the page's latest intent and win over the snapshot.
        const elAny = el as unknown as {
          evictFromContextPool: () => void;
          rehydrateFromContextPool: () => void;
        };
        const waitViewer = async () => {
          for (let i = 0; i < 40; i++) {
            if (el.viewer && el.viewer.meshes.length === 1 && el.loaded) break;
            await new Promise((r) => setTimeout(r, 20));
          }
          await new Promise((r) => setTimeout(r, 100));
        };
        el.play();
        elAny.evictFromContextPool();
        const evictedOk = el.viewer === null;
        elAny.rehydrateFromContextPool();
        await waitViewer();
        assert(evictedOk && el.viewer !== null && !el.paused, 'pool rehydrate resumes a playing animation');
        elAny.evictFromContextPool();
        el.pause();
        elAny.rehydrateFromContextPool();
        await waitViewer();
        assert(el.viewer !== null && el.paused, 'pause() while evicted wins over the saved playing state');
        elAny.evictFromContextPool();
        el.timeScale = 3;
        el.play();
        elAny.rehydrateFromContextPool();
        await waitViewer();
        assert(el.viewer !== null && !el.paused && el.timeScale === 3, 'play() + timeScale while evicted apply after rehydrate');
        const restoredOrbit = el.viewer!.getCameraOrbit();
        assert(
          approx(restoredOrbit.theta, (60 * Math.PI) / 180, 0.05) &&
            approx(restoredOrbit.radius, 4.5, 0.05),
          `restores camera orbit after context loss (got ${restoredOrbit.toString()})`,
        );

        // Plugin state + clamped animation survive context restore, dropPendingPlayback,
        // and animation-name/autoplay attribute changes while evicted.
        let pluginCaptured = 0;
        let pluginRestoredValue: unknown = null;
        const statePlugin = {
          name: '__test_restore_state_plugin__',
          captureViewerState: () => {
            pluginCaptured++;
            return {doorOpen: true};
          },
          restoreViewerState: (_v: unknown, st: unknown) => {
            pluginRestoredValue = st;
          },
        };
        registerPlugin(statePlugin);
        try {
          const vAny = el.viewer as any;
          vAny.playAnimation(el.availableAnimations[0], {clamp: true, duration: 1});
          for (let i = 0; i < 4; i++) vAny.stepFrame(0.1);
          const uBefore = vAny.clampedAnims.get(el.availableAnimations[0])?.u ?? 0;
          assert(uBefore > 0.3, `clamped anim advanced before context loss (u=${uBefore})`);

          // Context restore calls plugin capture/restoreViewerState and keeps clamped anim.
          const viewer4 = el.viewer;
          canvasRef.dispatchEvent({type: 'webglcontextlost', preventDefault: () => {}});
          canvasRef.dispatchEvent({type: 'webglcontextrestored'});
          for (let i = 0; i < 30; i++) {
            if (el.viewer && el.viewer !== viewer4 && el.viewer.meshes.length === 1) break;
            await new Promise((r) => setTimeout(r, 20));
          }
          await new Promise((r) => setTimeout(r, 100));
          const uAfterCtx = (el.viewer as any).clampedAnims.get(el.availableAnimations[0])?.u ?? 0;
          assert(
            pluginCaptured >= 1 &&
              (pluginRestoredValue as {doorOpen?: boolean} | null)?.doorOpen === true &&
              approx(uAfterCtx, uBefore, 1e-2),
            `context restore invokes plugin state hooks and preserves clamped pose (u=${uAfterCtx})`,
          );

          // Pool eviction + pause() while evicted preserves clamped pose with running=false.
          elAny.evictFromContextPool();
          el.pause();
          elAny.rehydrateFromContextPool();
          await waitViewer();
          const stAfterPause = (el.viewer as any).clampedAnims.get(el.availableAnimations[0]);
          assert(
            Boolean(stAfterPause) && approx(stAfterPause.u, uBefore, 1e-2) && stAfterPause.running === false,
            `pause() while evicted keeps clamped pose paused (u=${stAfterPause?.u}, running=${stAfterPause?.running})`,
          );

          // Pool eviction + autoplay attribute change while evicted still preserves clamped pose.
          elAny.evictFromContextPool();
          el.setAttribute('autoplay', '');
          elAny.rehydrateFromContextPool();
          await waitViewer();
          const stAfterAttr = (el.viewer as any).clampedAnims.get(el.availableAnimations[0]);
          assert(
            Boolean(stAfterAttr) && approx(stAfterAttr.u, uBefore, 1e-2),
            `attribute change while evicted preserves clamped pose (u=${stAfterAttr?.u})`,
          );
          el.removeAttribute('autoplay');
        } finally {
          const plugins = getSharedRegistry().plugins;
          const idx = plugins.findIndex((p) => p.name === statePlugin.name);
          if (idx >= 0) plugins.splice(idx, 1);
        }

        el.disconnectedCallback();
      } finally {
        (globalThis as any).IntersectionObserver = origIO;
        (globalThis as any).document = origDoc;
        (globalThis as any).getComputedStyle = origGetComputedStyle;
      }
    }
  } finally {
    globalThis.requestAnimationFrame = origRaf;
    globalThis.cancelAnimationFrame = origCancel;
    (globalThis as any).window = origWin;
  }

  console.log(`Viewer lifecycle tests: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
