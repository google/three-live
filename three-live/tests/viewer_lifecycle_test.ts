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
import {installAdaptiveQuality} from '../src/adaptive-quality';
import {installLightingRuntime} from '../src/lighting-runtime';
import {getSharedRegistry, registerPlugin} from '../src/plugin';
import {Model as SceneGraphModel} from '../src/scene-graph';
import {sceneToGLB} from '../src/three-convert';
import {ThreeJsView} from '../src/three-js-view';
import {ThreeLiveElement} from '../src/three-live-element';

installLightingRuntime();
installAdaptiveQuality();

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

      // Starting loop while settled debounces crisp full-DPR restore (250 ms) without spinning RAF
      const origSetTimeout = globalThis.setTimeout;
      const origClearTimeout = globalThis.clearTimeout;
      const pendingTimers = new Map<number, () => void>();
      let nextTid = 1;
      (globalThis as any).setTimeout = (fn: () => void) => {
        const id = nextTid++;
        pendingTimers.set(id, fn);
        return id;
      };
      (globalThis as any).clearTimeout = (id: number) => {
        pendingTimers.delete(id);
      };
      try {
        view.start();
        flushRaf(2000);
        assert(
          approx(view.getEffectiveDpr(), 1.0) && view.isIdle() && pendingTimers.size === 1,
          'debounces full-DPR settle without spinning RAF while idle',
        );
        for (const fn of [...pendingTimers.values()]) fn();
        pendingTimers.clear();
        assert(approx(view.getEffectiveDpr(), 2.0), 'restores full crisp maxDpr when settling into idle');
        flushRaf(2260);
        assert(view.isIdle(), 'sleeps cleanly after full-DPR settle frame');
      } finally {
        globalThis.setTimeout = origSetTimeout;
        globalThis.clearTimeout = origClearTimeout;
      }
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
            const cv = makeMockCanvas();
            if (!canvasRef) canvasRef = cv;
            return cv;
          }
          if (tag === 'video') {
            const v: Record<string, any> = {
              src: '',
              muted: false,
              playsInline: false,
              loop: false,
              paused: false,
              play: () => {
                v.paused = false;
                return Promise.resolve();
              },
              pause: () => {
                v.paused = true;
              },
              removeAttribute: (k: string) => {
                if (k === 'src') v.src = '';
              },
              load: () => {},
            };
            return v;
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

        // Unedited model (el.model never accessed) returns null from captureMaterialEdits (no pinning).
        assert(
          (el.viewer as any).captureMaterialEdits() === null,
          'captureMaterialEdits() returns null when el.model was never accessed or mutated',
        );

        // Runtime material edits (scene-graph API) survive a viewer rebuild,
        // and facades held from before keep working afterwards (including render,
        // physical upgrades, renames, user textures, selection highlights, and multi-rebuild chains).
        const heldMat = el.model.materials[0];
        heldMat.name = 'CustomPaint';
        heldMat.pbrMetallicRoughness.setBaseColorFactor([1, 0, 0, 1]);
        heldMat.setDoubleSided(true);
        heldMat.setEmissiveFactor([0, 0.5, 0]);
        const canvasTex = el.createCanvasTexture()!;
        const videoTex = el.createVideoTexture('blob:demo')!;
        heldMat.pbrMetallicRoughness.baseColorTexture.setTexture(canvasTex);
        heldMat.emissiveTexture.setTexture(videoTex);
        const videoEl = videoTex.source.element as any;
        const meshName = el.viewer!.meshes[0].name;
        el.viewer!.setSelectedMeshes([meshName]);
        // Edit emissive while selected -> authored emissive updates to [0.9, 0.1, 0.2].
        heldMat.setEmissiveFactor([0.9, 0.1, 0.2]);

        const viewer4 = el.viewer;
        const origCanvasRef = canvasRef;
        // The evictions above replaced the canvas.
        const liveCanvas = (el as any).canvas;
        liveCanvas.dispatchEvent({type: 'webglcontextlost', preventDefault: () => {}});
        liveCanvas.dispatchEvent({type: 'webglcontextrestored'});
        await waitViewer();
        const newMat = el.model.materials[0];
        const bc = newMat.pbrMetallicRoughness.baseColorFactor;
        const liveThreeMat = el.viewer!.scene.children
          .flatMap((c: any) => {
            const out: any[] = [];
            c.traverse?.((o: any) => { if (o.isMesh) out.push(o.material); });
            return out;
          })[0];
        assert(
          el.viewer !== viewer4 &&
            bc[0] === 1 &&
            bc[1] === 0 &&
            newMat.getDoubleSided() &&
            newMat.name === 'CustomPaint' &&
            heldMat.name === 'CustomPaint',
          `material edits + rename survive context restore (color=${bc}, doubleSided=${newMat.getDoubleSided()}, name=${newMat.name})`,
        );
        // Selection highlight is STILL applied on top of restored emissive; deselecting restores [0.9, 0.1, 0.2].
        assert(
          approx(liveThreeMat.emissive.r, 0.15, 1e-2) && approx(liveThreeMat.emissive.b, 0.6, 1e-2),
          `selection highlight stays active on top of restored emissive (got ${liveThreeMat.emissive.r},${liveThreeMat.emissive.b})`,
        );
        el.viewer!.setSelectedMeshes([]);
        assert(
          approx(newMat.emissiveFactor[0], 0.9, 1e-3) &&
            approx(newMat.emissiveFactor[1], 0.1, 1e-3) &&
            approx(newMat.emissiveFactor[2], 0.2, 1e-3),
          `deselecting after rebuild restores user-edited emissiveFactor (got ${newMat.emissiveFactor})`,
        );
        // User textures + video survived oldViewer.destroy(), getters match, and canvasTex.source.update() renders on NEW viewer.
        assert(
          newMat.pbrMetallicRoughness.baseColorTexture.texture === canvasTex &&
            newMat.emissiveTexture.texture === videoTex &&
            videoEl.src === 'blob:demo' &&
            !videoEl.paused,
          'user-created CanvasTexture & VideoTexture survive rebuild intact with synced TextureInfo getters',
        );
        let newViewerRenders = 0;
        const origReqRender = el.viewer!.requestRender.bind(el.viewer);
        el.viewer!.requestRender = () => {
          newViewerRenders++;
          origReqRender();
        };
        canvasTex.source.update();
        assert(newViewerRenders > 0, 'canvasTex.source.update() triggers render on the NEW viewer after rebuild');
        newViewerRenders = 0;
        heldMat.pbrMetallicRoughness.setRoughnessFactor(0.25);
        assert(
          newViewerRenders > 0 && Math.abs(el.model.materials[0].pbrMetallicRoughness.roughnessFactor - 0.25) < 1e-6,
          'held facade triggers render on NEW viewer and edits live material',
        );
        // Physical upgrade through heldMat upgrades the NEW live mesh material (not the old destroyed one!).
        heldMat.setClearcoatFactor(0.75);
        const upgradedLiveMat = (() => {
          let found: any = null;
          el.viewer!.scene.traverse((o: any) => { if (o.isMesh && !found) found = o.material; });
          return found;
        })();
        assert(
          Boolean(upgradedLiveMat?.isMeshPhysicalMaterial) &&
            approx(upgradedLiveMat.clearcoat, 0.75, 1e-3) &&
            approx(el.model.materials[0].clearcoatFactor, 0.75, 1e-3),
          'held facade physical upgrade swaps live scene mesh to MeshPhysicalMaterial',
        );
        // Rebuild #2 (pool eviction + rehydrate): mutating heldMat WHILE evicted wins, and heldMat keeps working after rebuild #2.
        elAny.evictFromContextPool();
        heldMat.pbrMetallicRoughness.setRoughnessFactor(0.4);
        elAny.rehydrateFromContextPool();
        await waitViewer();
        assert(
          el.model.materials[0].pbrMetallicRoughness.baseColorFactor[0] === 1 &&
            Math.abs(el.model.materials[0].pbrMetallicRoughness.roughnessFactor - 0.4) < 1e-6 &&
            approx(el.model.materials[0].clearcoatFactor, 0.75, 1e-3) &&
            el.model.materials[0].pbrMetallicRoughness.baseColorTexture.texture === canvasTex,
          'material edits (incl. edits while evicted + physical + canvasTex) survive pool eviction + rehydrate',
        );
        // Held facade from before rebuild #1 STILL works after rebuild #2!
        let v2Renders = 0;
        const origReq2 = el.viewer!.requestRender.bind(el.viewer);
        el.viewer!.requestRender = () => { v2Renders++; origReq2(); };
        heldMat.pbrMetallicRoughness.setMetallicFactor(0.85);
        assert(
          v2Renders > 0 && approx(el.model.materials[0].pbrMetallicRoughness.metallicFactor, 0.85, 1e-3),
          'held facade stays bound across multiple consecutive rebuilds (chain #1 -> #2)',
        );
        // setTexture(null) persists across rebuild.
        heldMat.pbrMetallicRoughness.baseColorTexture.setTexture(null);
        elAny.evictFromContextPool();
        elAny.rehydrateFromContextPool();
        await waitViewer();
        assert(
          el.model.materials[0].pbrMetallicRoughness.baseColorTexture.texture === null,
          'setTexture(null) persists across rebuild',
        );

        // Orbit survived context restore + pool eviction/rehydrate.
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
          const viewer5 = el.viewer;
          (el as any).canvas.dispatchEvent({type: 'webglcontextlost', preventDefault: () => {}});
          (el as any).canvas.dispatchEvent({type: 'webglcontextrestored'});
          for (let i = 0; i < 30; i++) {
            if (el.viewer && el.viewer !== viewer5 && el.viewer.meshes.length === 1) break;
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

        // Changing model while evicted clears pendingRestoreSnapshot so old edits do not leak onto a new model.
        const freshScene = new THREE.Scene();
        const freshBox = new THREE.Mesh(
          new THREE.BoxGeometry(1, 1, 1),
          new THREE.MeshStandardMaterial({color: 0x00ff00}),
        );
        freshScene.add(freshBox);
        const freshGlb = sceneToGLB(freshScene);
        elAny.evictFromContextPool();
        await el.loadModel(freshGlb);
        elAny.rehydrateFromContextPool();
        await waitViewer();
        const freshColor = el.model.materials[0].pbrMetallicRoughness.baseColorFactor;
        assert(
          freshColor[0] < 0.1 && freshColor[1] > 0.9 && !el.model.materials[0].getDoubleSided(),
          `changing model while evicted clears pending snapshot (got color=${freshColor})`,
        );

        // Disconnecting while context is lost clears contextLostSnapshot cleanly.
        assert(Boolean(origCanvasRef), 'canvas ref intact');
        (el as any).canvas.dispatchEvent({type: 'webglcontextlost', preventDefault: () => {}});
        assert((el as any).contextLostSnapshot !== null, 'contextLostSnapshot populated on context lost');
        el.disconnectedCallback();
        assert((el as any).contextLostSnapshot === null, 'disconnectedCallback clears contextLostSnapshot');
      } finally {
        (globalThis as any).IntersectionObserver = origIO;
        (globalThis as any).document = origDoc;
        (globalThis as any).getComputedStyle = origGetComputedStyle;
      }
    }
    // 5. Scene-graph Model edit restore edge cases:
    //    - async KHR_materials_variants lazy material edits
    //    - KHR_texture_transform (matrixAutoUpdate=false) + sampler edits + Texture/Image names
    //    - cross-slot glTF texture assignment by gltfIndex + exportToGltf sync
    //    - daylight/night emissiveIntensity dimming preservation
    {
      const makeVariantFixture = () => {
        const tex0 = new THREE.DataTexture(new Uint8Array([255, 0, 0, 255]), 1, 1);
        tex0.name = 'Tex0';
        tex0.matrixAutoUpdate = false;
        tex0.matrix.set(2, 0, 0, 0, 2, 0, 0, 0, 1);
        const tex1 = new THREE.DataTexture(new Uint8Array([0, 255, 0, 255]), 1, 1);
        tex1.name = 'Tex1';
        const mat0 = new THREE.MeshStandardMaterial({name: 'Base', color: 0xffffff, map: tex0});
        const lazyMat1 = new THREE.MeshStandardMaterial({name: 'Midnight', color: 0x112233});
        const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat0);
        mesh.userData.__tlGltfMesh = 0;
        mesh.userData.__tlGltfPrim = 0;
        const associations = new Map<any, any>([
          [mat0, {materials: 0}],
          [lazyMat1, {materials: 1}],
          [tex0, {textures: 0}],
          [tex1, {textures: 1}],
        ]);
        const gltf = {
          asset: {version: '2.0'},
          extensions: {KHR_materials_variants: {variants: [{name: 'Midnight'}]}},
          materials: [{name: 'Base', pbrMetallicRoughness: {baseColorTexture: {index: 0}}}, {name: 'Midnight'}],
          textures: [{name: 'Tex0', source: 0}, {name: 'Tex1', source: 1}],
          images: [{name: 'Img0', uri: 'tex0.png'}, {name: 'Img1', uri: 'tex1.png'}],
          meshes: [{
            primitives: [{
              material: 0,
              extensions: {KHR_materials_variants: {mappings: [{material: 1, variants: [0]}]}},
            }],
          }],
        };
        let updates = 0;
        const parser = {
          associations,
          getDependency: async (type: string, idx: number) => {
            await new Promise((r) => setTimeout(r, 15));
            if (type === 'material' && idx === 1) return lazyMat1;
            return null;
          },
        };
        const model = new SceneGraphModel({
          gltf,
          meshes: [mesh],
          parser,
          onUpdate: () => { updates++; },
          upgradeMaterial: (m) => {
            const phys = new THREE.MeshPhysicalMaterial();
            THREE.MeshStandardMaterial.prototype.copy.call(phys, m);
            return phys;
          },
        });
        return {model, mesh, tex0, tex1, lazyMat1, gltf, getUpdates: () => updates};
      };

      const a = makeVariantFixture();
      // Edit base material sampler (KHR_texture_transform), names, and assign tex0 to emissive (cross-slot)
      const baseTex = a.model.materials[0].pbrMetallicRoughness.baseColorTexture.texture!;
      baseTex.name = 'RenamedTex0';
      baseTex.source.name = 'RenamedImg0';
      baseTex.sampler.setScale({u: 3, v: 4});
      baseTex.sampler.setMinFilter(9728); // NearestFilter -> generateMipmaps = false
      a.model.materials[0].emissiveTexture.setTexture(baseTex);
      // Select lazy variant 'Midnight' and edit its color + clearcoat
      a.model.switchVariant('Midnight');
      await a.model.whenVariantReady();
      a.model.materials[1].pbrMetallicRoughness.setBaseColorFactor([0.2, 0.8, 0.4, 1]);
      a.model.materials[1].setClearcoatFactor(0.6);
      const snap = a.model.captureEdits();
      assert(
        snap.materials[0]?.slots.baseColor?.tex === null &&
          snap.materials[0]?.slots.baseColor?.gltfIndex === 0,
        'glTF texture snapshot stores index + params without pinning old THREE.Texture bitmap',
      );

      // Rebuild B -> Rebuild C BEFORE lazy variant 'Midnight' is loaded:
      // pending edits (mat._pe) must survive a 2nd rebuild too!
      const b = makeVariantFixture();
      assert(b.model.applyEdits(snap), 'applyEdits succeeds on rebuilt variant model');
      b.model.rebindStaleFacades(a.model);
      const snap2 = b.model.captureEdits();
      const c = makeVariantFixture();
      assert(c.model.applyEdits(snap2), 'applyEdits succeeds on 2nd rebuild');
      c.model.rebindStaleFacades(b.model);
      // Base texture transforms, matrixAutoUpdate, matrix, generateMipmaps, and names restored on NEW tex0
      assert(
        c.tex0.matrixAutoUpdate === true &&
          approx(c.tex0.repeat.x, 3) &&
          approx(c.tex0.repeat.y, 4) &&
          c.tex0.generateMipmaps === false &&
          c.model.materials[0].pbrMetallicRoughness.baseColorTexture.texture?.name === 'RenamedTex0' &&
          c.model.materials[0].pbrMetallicRoughness.baseColorTexture.texture?.source.name === 'RenamedImg0' &&
          c.model.materials[0].pbrMetallicRoughness.baseColorTexture.texture?.sampler._d === true,
        'restores KHR_texture_transform matrixAutoUpdate/repeat/generateMipmaps/names/sampler dirty flag on new glTF texture',
      );
      // Cross-slot glTF texture assignment resolves to NEW viewer's tex0 (not old a.tex0)!
      assert(
        c.model.materials[0].emissiveTexture.texture?._t === c.tex0 &&
          c.model.materials[0].emissiveTexture.texture?._t !== a.tex0,
        'cross-slot glTF texture assignment resolves by gltfIndex to new viewer texture',
      );
      // Export preserves sampler + KHR_texture_transform + cleared/assigned slots
      const exp = await c.model.exportToGltf(c.gltf, new Uint8Array(0));
      assert(
        Array.isArray(exp.gltf.samplers) &&
          exp.gltf.samplers.length > 0 &&
          exp.gltf.materials[0].emissiveTexture?.index === 0,
        'exportToGltf preserves restored sampler edits and cross-slot glTF texture assignment',
      );
      // Switch to lazy variant 'Midnight' on 2nd rebuild -> pending edits survive 2 rebuilds and apply on ensureLoaded()!
      c.model.switchVariant('Midnight');
      await c.model.whenVariantReady();
      const midColor = c.model.materials[1].pbrMetallicRoughness.baseColorFactor;
      assert(
        approx(midColor[0], 0.2, 1e-3) &&
          approx(midColor[1], 0.8, 1e-3) &&
          approx(c.model.materials[1].clearcoatFactor, 0.6, 1e-3),
        `lazy variant material edits survive 2 consecutive rebuilds and apply when variant loads (color=${midColor}, cc=${c.model.materials[1].clearcoatFactor})`,
      );

      // Lottie 'enterFrame' listener is cleanly removed during detachHeavyRefs (no listener leak across rebuilds)
      const lottieListeners = new Set<() => void>();
      const lottieTex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
      (lottieTex as any).animation = {
        addEventListener: (_e: string, cb: () => void) => lottieListeners.add(cb),
        removeEventListener: (_e: string, cb: () => void) => lottieListeners.delete(cb),
      };
      const lottieView1 = new ThreeJsView(makeMockContainer(), makeMockCanvas() as any);
      const lottieMat1 = new THREE.MeshStandardMaterial({color: 0xffffff});
      const lottieMesh1 = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), lottieMat1);
      (lottieView1 as any).gltfRoot = lottieMesh1;
      (lottieView1 as any).meshObjects = [lottieMesh1];
      const wrappedLottie = (lottieView1 as any).wrapSceneTexture(lottieTex, 'lottie');
      lottieView1.getModel().materials[0].pbrMetallicRoughness.baseColorTexture.setTexture(wrappedLottie);
      assert(lottieListeners.size === 1, 'Lottie enterFrame listener registered');
      const lottieSnap = lottieView1.captureMaterialEdits();
      lottieView1.detachMaterialEditResources(lottieSnap);
      lottieView1.dispose();
      assert(lottieListeners.size === 0, 'detachHeavyRefs + dispose removes exact Lottie enterFrame listener (no leak)');

      // Physical extension edits made on a held MeshStandardMaterial while evicted upgrade on rehydrate
      const evView1 = new ThreeJsView(makeMockContainer(), makeMockCanvas() as any);
      const evMat1 = new THREE.MeshStandardMaterial({color: 0xffffff});
      const evMesh1 = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), evMat1);
      (evView1 as any).gltfRoot = evMesh1;
      (evView1 as any).meshObjects = [evMesh1];
      const evHeld = evView1.getModel().materials[0];
      const evSnap = evView1.captureMaterialEdits();
      evView1.detachMaterialEditResources(evSnap);
      evView1.dispose();
      evHeld.setClearcoatFactor(0.9);
      evHeld.setClearcoatNormalScale(0.4);
      evHeld.setIridescenceThicknessMinimum(150);
      const evView2 = new ThreeJsView(makeMockContainer(), makeMockCanvas() as any);
      const evMat2 = new THREE.MeshStandardMaterial({color: 0xffffff});
      const evMesh2 = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), evMat2);
      (evView2 as any).gltfRoot = evMesh2;
      (evView2 as any).meshObjects = [evMesh2];
      evView2.restoreMaterialEdits(evSnap);
      assert(
        Boolean((evMesh2.material as any).isMeshPhysicalMaterial) &&
          approx(evView2.getModel().materials[0].clearcoatFactor, 0.9, 1e-3) &&
          approx(evView2.getModel().materials[0].clearcoatNormalScale, 0.4, 1e-3) &&
          approx(evView2.getModel().materials[0].iridescenceThicknessMinimum, 150, 1e-3),
        'physical extension edits made on held MeshStandardMaterial while evicted upgrade & apply on rehydrate',
      );
      evView2.dispose();

      // Read-only el.model exposure during daytime does NOT zero originalEmissiveIntensities on restore
      const roLamp1 = new ThreeJsView(makeMockContainer(), makeMockCanvas() as any);
      const roMat1 = new THREE.MeshStandardMaterial({color: 0xffffff, emissive: 0xffdd88, emissiveIntensity: 2.0});
      const roMesh1 = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), roMat1);
      roMesh1.name = 'RoLamp';
      roMesh1.userData.xr = {lightRole: 'interior', emissiveRole: 'lamp'};
      (roLamp1 as any).gltfRoot = roMesh1;
      (roLamp1 as any).meshObjects = [roMesh1];
      (roLamp1 as any).originalEmissiveIntensities.set(roMat1, 2.0);
      (roLamp1 as any).selfTaggedFixtureEntries = [{mesh: roMesh1, trait: {lightRole: 'interior', emissiveRole: 'lamp'}}];
      roLamp1.setTimeOfDay(12);
      roLamp1.getModel(); // read-only exposure, no mutations -> state === null
      const roSnap = roLamp1.captureMaterialEdits();
      assert(roSnap !== null && roSnap.primary?.state === null, 'read-only model exposure captures null state');
      const roLamp2 = new ThreeJsView(makeMockContainer(), makeMockCanvas() as any);
      const roMat2 = new THREE.MeshStandardMaterial({color: 0xffffff, emissive: 0xffdd88, emissiveIntensity: 2.0});
      const roMesh2 = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), roMat2);
      roMesh2.name = 'RoLamp';
      roMesh2.userData.xr = {lightRole: 'interior', emissiveRole: 'lamp'};
      (roLamp2 as any).gltfRoot = roMesh2;
      (roLamp2 as any).meshObjects = [roMesh2];
      (roLamp2 as any).originalEmissiveIntensities.set(roMat2, 2.0);
      (roLamp2 as any).selfTaggedFixtureEntries = [{mesh: roMesh2, trait: {lightRole: 'interior', emissiveRole: 'lamp'}}];
      roLamp2.setTimeOfDay(12);
      roLamp2.restoreMaterialEdits(roSnap);
      roLamp2.setTimeOfDay(null);
      assert(
        approx(roMat2.emissiveIntensity, 2.0, 1e-3),
        `read-only restore during daytime preserves unedited lamp baseline (got ${roMat2.emissiveIntensity})`,
      );
      roLamp1.dispose();
      roLamp2.dispose();

      // Daylight dimming + emissiveStrength edit across rebuild:
      const lampView1 = new ThreeJsView(makeMockContainer(), makeMockCanvas() as any);
      const lampMat1 = new THREE.MeshStandardMaterial({color: 0xffffff, emissive: 0xffdd88, emissiveIntensity: 1.5});
      const lampMesh1 = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), lampMat1);
      lampMesh1.name = 'FixtureLamp';
      lampMesh1.userData.xr = {lightRole: 'interior', emissiveRole: 'lamp'};
      (lampView1 as any).gltfRoot = lampMesh1;
      (lampView1 as any).meshObjects = [lampMesh1];
      (lampView1 as any).originalEmissiveIntensities.set(lampMat1, 1.5);
      (lampView1 as any).selfTaggedFixtureEntries = [{mesh: lampMesh1, trait: {lightRole: 'interior', emissiveRole: 'lamp'}}];
      lampView1.setTimeOfDay(12); // daytime -> dims lamp to 0
      assert(approx(lampMat1.emissiveIntensity, 0, 1e-3), 'daytime dims interior fixture lamp to 0');
      const lampSg1 = lampView1.getModel().materials[0];
      lampSg1.setEmissiveStrength(4.0);
      assert(
        approx((lampView1 as any).originalEmissiveIntensities.get(lampMat1), 4.0, 1e-3) &&
          approx(lampMat1.emissiveIntensity, 0, 1e-3),
        'setEmissiveStrength during daytime updates authored baseline while keeping lamp dimmed',
      );
      const lampSnap = lampView1.captureMaterialEdits();

      const lampView2 = new ThreeJsView(makeMockContainer(), makeMockCanvas() as any);
      const lampMat2 = new THREE.MeshStandardMaterial({color: 0xffffff, emissive: 0xffdd88, emissiveIntensity: 1.5});
      const lampMesh2 = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), lampMat2);
      lampMesh2.name = 'FixtureLamp';
      lampMesh2.userData.xr = {lightRole: 'interior', emissiveRole: 'lamp'};
      (lampView2 as any).gltfRoot = lampMesh2;
      (lampView2 as any).meshObjects = [lampMesh2];
      (lampView2 as any).originalEmissiveIntensities.set(lampMat2, 1.5);
      (lampView2 as any).selfTaggedFixtureEntries = [{mesh: lampMesh2, trait: {lightRole: 'interior', emissiveRole: 'lamp'}}];
      lampView2.setTimeOfDay(12);
      lampView2.restoreMaterialEdits(lampSnap);
      assert(
        approx(lampMat2.emissiveIntensity, 0, 1e-3) &&
          approx((lampView2 as any).originalEmissiveIntensities.get(lampMat2), 4.0, 1e-3),
        'restoreMaterialEdits keeps daytime lamp dimmed while updating authored emissiveIntensity baseline',
      );
      lampView2.setTimeOfDay(null);
      assert(
        approx(lampMat2.emissiveIntensity, 4.0, 1e-3),
        `clearing time-of-day after rebuild restores user-edited emissiveStrength (got ${lampMat2.emissiveIntensity})`,
      );
      lampView1.dispose();
      lampView2.dispose();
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
