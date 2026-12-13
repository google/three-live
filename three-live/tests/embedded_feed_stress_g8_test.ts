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
 * @fileoverview Phase G8 20-instance embedded-feed stress test verifying:
 * 1. 20 concurrent `SemanticDocumentStore` instances maintain strict per-doc isolation.
 * 2. 20 concurrent `<three-live>` / `ThreeJsView` instances honor Phase N10 offscreen
 *    lifecycle auto-pause/resume and clean disposal with zero shared render state.
 * 3. 20 concurrent `ThreeLiveSandbox` (`three-live/sandbox`) instances compile, hydrate,
 *    and dispose cleanly in parallel with zero cross-contamination.
 * 4. 20 concurrent `three-live/r3f` (`createR3FAdapter` `SandboxedScene`) instances mount,
 *    tick via `useFrame`, and unmount/dispose cleanly with zero leaked handles.
 */

import * as vm from 'node:vm';
import * as THREE from 'three';
import {
  framesPlugin,
  industrialKitPlugin,
  interiorKitPlugin,
  scienceKitPlugin,
} from '../src/kits';
import {registerPlugin} from '../src/plugin';
import {createR3FAdapter, type HydratedThreeScene} from '../src/r3f';
import {
  buildSandboxWorkerSource,
  type ScriptExecutionCallbacks,
  type ScriptExecutionOptions,
  type ScriptRunner,
  ThreeLiveSandbox,
  validateSandboxWorkerMessage,
} from '../src/sandbox';
import {STANDARD_SEMANTIC_DOMAIN_PACKS} from '../src/kits/semantic-domain-types';
import {SemanticDocumentStore} from '../src/semantic-document';
import THREE_AUTHOR from '../src/three-author';
import {ThreeJsView} from '../src/three-js-view';
import {ThreeLiveElement} from '../src/three-live-element';

registerPlugin(framesPlugin);
registerPlugin(industrialKitPlugin);
registerPlugin(interiorKitPlugin);
registerPlugin(scienceKitPlugin);

const INSTANCE_COUNT = 20;
let passed = 0;
let failed = 0;

function assert(cond: boolean, name: string, detail = ''): void {
  if (cond) {
    console.log(`   ✅ [PASS] ${name}`);
    passed++;
  } else {
    console.error(`   ❌ [FAIL] ${name}${detail ? ` — ${detail}` : ''}`);
    failed++;
  }
}

/**
 * Isolated per-compile Node VM runner mirroring `three-live`'s real Worker
 * bootstrap and `validateSandboxWorkerMessage` nonce boundary.
 */
function createVmSandboxRunner(): {
  runner: ScriptRunner;
  activeWorkers: () => number;
  totalSpawned: () => number;
} {
  let active = 0;
  let spawned = 0;
  const runner: ScriptRunner = {
    async execute(
      script: string,
      _sandbox: string,
      callbacks: ScriptExecutionCallbacks,
      options?: ScriptExecutionOptions,
    ) {
      spawned++;
      active++;
      const nonce = `feed-nonce-${spawned}-${Math.random().toString(16).slice(2)}`;
      const workerSource = buildSandboxWorkerSource(
        'inline:three-live-bundle',
        nonce,
        {
          allowClientScripts: options?.allowClientScripts ?? true,
          inlineEngineSource: '/* inline engine provided via context */',
          transferMode: options?.transferMode,
        },
      );
      let onMessageHandler: ((e: {data: unknown}) => void) | null = null;
      let terminated = false;
      const finish = () => {
        if (!terminated) {
          terminated = true;
          active = Math.max(0, active - 1);
        }
      };

      const hostReceive = (rawMsg: unknown) => {
        if (terminated) return;
        const validated = validateSandboxWorkerMessage(rawMsg, nonce);
        if (!validated) return;
        if (validated.type === 'READY') {
          onMessageHandler?.({
            data: {
              type: 'EXECUTE',
              nonce,
              script,
              texturePack: options?.texturePack ?? null,
            },
          });
        } else if (validated.type === '3D_MODEL_READY') {
          callbacks.onModelReady(validated.payload);
        } else if (validated.type === 'ERROR') {
          finish();
          callbacks.onError?.(new Error(validated.message));
        } else if (validated.type === 'DONE') {
          finish();
        }
      };

      const workerProto = {
        fetch: () => {
          throw new Error('SHOULD_BE_REVOKED');
        },
        WebSocket: function () {},
        importScripts: () => {},
        postMessage: (msg: unknown) => hostReceive(structuredClone(msg)),
      };
      const workerGlobal = Object.create(workerProto);
      workerGlobal.self = workerGlobal;
      workerGlobal.THREE = THREE_AUTHOR;
      workerGlobal.postMessage = (msg: unknown) => hostReceive(structuredClone(msg));
      Object.defineProperty(workerGlobal, 'onmessage', {
        configurable: true,
        set(fn) {
          onMessageHandler = fn;
        },
        get() {
          return onMessageHandler;
        },
      });
      workerGlobal.Uint8Array = Uint8Array;
      workerGlobal.Float32Array = Float32Array;
      workerGlobal.Uint16Array = Uint16Array;
      workerGlobal.Uint32Array = Uint32Array;
      workerGlobal.Int32Array = Int32Array;
      workerGlobal.ArrayBuffer = ArrayBuffer;
      workerGlobal.DataView = DataView;
      workerGlobal.Math = Math;
      workerGlobal.JSON = JSON;
      workerGlobal.Object = Object;
      workerGlobal.Array = Array;
      workerGlobal.Map = Map;
      workerGlobal.Set = Set;
      workerGlobal.Number = Number;
      workerGlobal.String = String;
      workerGlobal.Boolean = Boolean;
      workerGlobal.Error = Error;
      workerGlobal.TypeError = TypeError;
      workerGlobal.RangeError = RangeError;
      workerGlobal.setTimeout = (fn: () => void) => {
        if (!terminated) fn();
        return 0;
      };
      workerGlobal.clearTimeout = () => {};
      workerGlobal.console = {log() {}, warn() {}, error() {}};

      const ctx = vm.createContext(workerGlobal);
      queueMicrotask(() => {
        if (terminated) return;
        try {
          vm.runInContext(workerSource, ctx, {timeout: 2000});
        } catch (err) {
          finish();
          callbacks.onError?.(err instanceof Error ? err : new Error(String(err)));
        }
      });

      return {
        terminate() {
          finish();
        },
      };
    },
  };
  return {
    runner,
    activeWorkers: () => active,
    totalSpawned: () => spawned,
  };
}

/**
 * Headless `ThreeJsView` instance mirroring `runtime_batch_n10_test.ts` to
 * stress N10 offscreen lifecycle pause/resume & disposal across 20 cards.
 */
function createHeadlessFeedView(cardIndex: number): {
  view: ThreeJsView;
  renderCount: () => number;
  isDestroyed: () => boolean;
} {
  let renders = 0;
  const view = Object.create(ThreeJsView.prototype) as ThreeJsView &
    Record<string, any>;
  view.destroyed = false;
  view.cameraProjection = cardIndex % 2 === 0 ? 'perspective' : 'orthographic';
  view.orthoCamera = null;
  view.paused = false;
  view.running = false;
  view.autoRotateWakeTimer = null;
  view.animationTimeScale = 1;
  view.animationCurrentTimeSec = 0;
  view.rafId = null;
  view.lastFrameTime = 0;
  view.fovDeg = 45;
  view.cameraFitFill = null;
  view.currTheta = cardIndex * 0.1;
  view.targetTheta = cardIndex * 0.1;
  view.currPhi = 0.25;
  view.targetPhi = 0.25;
  view.currDistance = 4;
  view.targetDistance = 4;
  view.followTarget = null;
  view.customTarget = null;
  view.bounds = {
    min: [-1, -1, -1],
    max: [1, 1, 1],
    center: [0, 0, 0],
    radius: 1.732,
  };
  view.camera = new THREE.PerspectiveCamera(45, 16 / 9, 0.05, 1000);
  view.viewMatrix = new Float32Array(16);
  view.projMatrix = new Float32Array(16);
  view.raycaster = new THREE.Raycaster();
  view.meshObjects = [];
  view.backdropMeshes = [];
  view.clipPlane = null;
  view.clipSectionEnabled = false;
  view.autoRotate = false;
  view.dragging = false;
  view.playingAnimation = false;
  view.threeClips = [];
  view.activeAction = null;
  view.mixer = null;
  view.adaptiveExposure = {enabled: false, settled: true};
  view.canvas = {
    width: 320,
    height: 180,
    getBoundingClientRect: () => ({left: 0, top: 0, width: 320, height: 180}),
    removeEventListener: () => {},
  };
  view.activePointers = new Map();
  view.prevPinchDist = null;
  view.daylightPmremTimer = null;
  view.daylightEnvTarget = null;
  view.daylightSkyDome = null;
  view.daylightSkyMat = null;
  view.defaultEnvTarget = null;
  view.customEnvTarget = null;
  view.customSkyboxTexture = null;
  view.meterTarget = null;
  view.pmremGenerator = null;
  view.renderer = {dispose: () => {}};
  view.compressionLoaders = {dispose: () => {}};
  view.contactShadow = {dispose: () => {}};
  view.postProcessing = {dispose: () => {}};
  view.disposeMeterPbos = () => {};
  view.clearScene = () => {
    view.meshObjects = [];
  };
  view.clearBackdrop = () => {
    view.backdropMeshes = [];
  };
  view.syncWorldMatrices = () => {};
  view.invalidateShadowMap = () => {};
  view.render = () => {
    renders++;
  };
  return {
    view,
    renderCount: () => renders,
    isDestroyed: () => Boolean(view.destroyed),
  };
}

function feedCardScript(idx: number): string {
  const color = (0x204080 + idx * 0x050703) & 0xffffff;
  const x = (idx - 10) * 0.15;
  return `
    const mesh = new THREE.Mesh(
      new THREE.BoxGeometry(${(0.4 + idx * 0.02).toFixed(3)}, 0.5, 0.4),
      new THREE.MeshStandardMaterial({ color: ${color}, roughness: 0.4 })
    );
    mesh.name = "FeedCard_${idx}";
    mesh.position.set(${x.toFixed(3)}, 0.25, 0);
    scene.add(mesh);
  `;
}

async function main() {
  console.log(
    `=== Running embedded_feed_stress_g8_test.ts (${INSTANCE_COUNT}-Instance Embedded-Feed Stress Test) ===`,
  );

  // 1. 20 concurrent SemanticDocumentStore instances (zero shared state)
  const docs = Array.from({length: INSTANCE_COUNT}, (_, i) => {
    const store = new SemanticDocumentStore(`feed_doc_${i}`, {
      domainPacks: STANDARD_SEMANTIC_DOMAIN_PACKS,
    });
    const type =
      i % 3 === 0
        ? 'industrial.pump'
        : i % 3 === 1
          ? 'interior.cabinet'
          : 'science.scalarField';
    const props =
      i % 3 === 0
        ? {motorPowerKw: 5 + i}
        : i % 3 === 1
          ? {width: 0.6 + (i % 4) * 0.15}
          : {resolution: 10, isoLevel: i * 0.05};
    const r = store.apply({
      baseRevision: 0,
      ops: [
        {
          op: 'addNode',
          node: {id: 'shared_node_id', type, props, transform: {position: [i * 0.5, 0, 0]}},
        },
      ],
    });
    if (!r.ok) throw new Error(`Doc ${i} add failed: ${r.error}`);
    return store;
  });

  // Mutate doc #7 and verify none of the other 19 documents changed
  docs[7].apply({
    baseRevision: 1,
    ops: [{op: 'setTransform', id: 'shared_node_id', transform: {position: [99, 0, 0]}}],
  });
  const docIsolationOk = docs.every((d, i) => {
    const node = d.get('shared_node_id') as {transform?: {position?: number[]}} | null;
    const posX = node?.transform?.position?.[0];
    return i === 7 ? posX === 99 && d.revision === 2 : posX === i * 0.5 && d.revision === 1;
  });
  assert(
    docIsolationOk,
    `${INSTANCE_COUNT} concurrent SemanticDocumentStore instances remain strictly isolated`,
  );

  // 2. 20 concurrent <three-live> (`ThreeLiveElement` + real `ThreeJsView.destroy()`) with
  //    real IntersectionObserver, visibilitychange, and disconnectedCallback cleanup.
  assert(
    ThreeLiveElement.observedAttributes.includes('camera-projection'),
    'ThreeLiveElement exposes Phase N10 attributes for embedded feed cards',
  );
  const ioCallbacks = new Map<unknown, (entries: Array<{isIntersecting: boolean}>) => void>();
  let ioDisconnectedCount = 0;
  const origIO = (globalThis as any).IntersectionObserver;
  const origDocument = (globalThis as any).document;
  const docListeners = new Set<() => void>();
  const mockDoc = {
    hidden: false,
    visibilityState: 'visible' as 'visible' | 'hidden',
    addEventListener(ev: string, fn: () => void) {
      if (ev === 'visibilitychange') docListeners.add(fn);
    },
    removeEventListener(ev: string, fn: () => void) {
      if (ev === 'visibilitychange') docListeners.delete(fn);
    },
  };
  (globalThis as any).document = mockDoc;
  (globalThis as any).IntersectionObserver = class MockIntersectionObserver {
    private readonly cb: (entries: Array<{isIntersecting: boolean}>) => void;
    private target: unknown = null;
    constructor(cb: (entries: Array<{isIntersecting: boolean}>) => void) {
      this.cb = cb;
    }
    observe(target: unknown) {
      this.target = target;
      ioCallbacks.set(target, this.cb);
    }
    disconnect() {
      ioDisconnectedCount++;
      if (this.target) ioCallbacks.delete(this.target);
    }
  };

  try {
    const feedCards = Array.from({length: INSTANCE_COUNT}, (_, i) => {
      const fv = createHeadlessFeedView(i);
      const el = Object.create(ThreeLiveElement.prototype) as ThreeLiveElement &
        Record<string, any>;
      el.isConnectedEl = true;
      el.isInViewport = true;
      el.evictedByPool = false;
      el.deferredLazyLoad = false;
      el.isRevealed = true;
      el.intersectionObserver = null;
      el.resizeObserver = null;
      el.mutationObserver = null;
      el.visibilityChangeHandler = null;
      el.viewer = fv.view;
      el.loadController = null;
      el.scriptHandle = null;
      el.fireEvent = () => {};
      el.setupIntersectionObserver();
      el.setupVisibilityListener();
      return {el, fv};
    });

    // Viewport shows cards 0..4; IntersectionObserver marks cards 5..19 offscreen
    for (let i = 5; i < INSTANCE_COUNT; i++) {
      ioCallbacks.get(feedCards[i].el)?.([{isIntersecting: false}]);
    }
    for (let f = 0; f < 5; f++) {
      for (const {fv} of feedCards) fv.view.stepFrame(1 / 60);
    }
    const initialPauseOk = feedCards.every(({fv}, i) =>
      i < 5 ? fv.renderCount() === 5 : fv.renderCount() === 0,
    );
    assert(
      initialPauseOk,
      'real ThreeLiveElement IntersectionObserver suspends all 15 offscreen cards while 5 visible cards render',
    );

    // Tab hidden via visibilitychange pauses all 20 cards
    mockDoc.hidden = true;
    mockDoc.visibilityState = 'hidden';
    for (const fn of docListeners) fn();
    for (const {fv} of feedCards) fv.view.stepFrame(1 / 60);
    assert(
      feedCards.every(({fv}, i) => (i < 5 ? fv.renderCount() === 5 : fv.renderCount() === 0)),
      'visibilitychange(hidden=true) suspends rendering across all 20 cards',
    );
    mockDoc.hidden = false;
    mockDoc.visibilityState = 'visible';
    for (const fn of docListeners) fn();

    // Scroll feed via IntersectionObserver: pause 0..4, resume 5..9
    for (let i = 0; i < 5; i++) ioCallbacks.get(feedCards[i].el)?.([{isIntersecting: false}]);
    for (let i = 5; i < 10; i++) ioCallbacks.get(feedCards[i].el)?.([{isIntersecting: true}]);
    for (let f = 0; f < 3; f++) {
      for (const {fv} of feedCards) fv.view.stepFrame(1 / 60);
    }
    const scrollSwapOk = feedCards.every(({fv}, i) => {
      if (i < 5) return fv.renderCount() === 5;
      if (i < 10) return fv.renderCount() === 3;
      return fv.renderCount() === 0;
    });
    assert(
      scrollSwapOk,
      'scrolling feed via IntersectionObserver pauses exited cards (0..4) and resumes newly visible cards (5..9)',
    );

    // Disconnect all 20 elements -> runs real disconnectedCallback + real ThreeJsView.prototype.destroy()
    const countsBeforeDestroy = feedCards.map(({fv}) => fv.renderCount());
    for (const {el} of feedCards) el.disconnectedCallback();
    for (const {fv} of feedCards) fv.view.stepFrame(1 / 60);
    assert(
      feedCards.every(
        ({fv}, i) => fv.isDestroyed() && fv.renderCount() === countsBeforeDestroy[i],
      ) &&
        ioDisconnectedCount === INSTANCE_COUNT &&
        docListeners.size === 0,
      `all ${INSTANCE_COUNT} ThreeLiveElement & ThreeJsView instances dispose cleanly (0 post-destroy renders, 0 leaked listeners/observers)`,
    );
  } finally {
    (globalThis as any).IntersectionObserver = origIO;
    (globalThis as any).document = origDocument;
  }

  // 3. 20 concurrent ThreeLiveSandbox (`three-live/sandbox`) instances
  const vmPool = createVmSandboxRunner();
  const sandboxes = Array.from(
    {length: INSTANCE_COUNT},
    () => new ThreeLiveSandbox({runner: vmPool.runner}),
  );
  const hydratedScenes = await Promise.all(
    sandboxes.map((sb, i) => sb.compileToThree(feedCardScript(i), THREE)),
  );
  let sandboxIsolationOk = true;
  for (let i = 0; i < INSTANCE_COUNT; i++) {
    const hs = hydratedScenes[i];
    const own = hs.nodesByName.get(`FeedCard_${i}`);
    const neighbor = hs.nodesByName.get(`FeedCard_${(i + 1) % INSTANCE_COUNT}`);
    if (!own || neighbor) {
      sandboxIsolationOk = false;
      break;
    }
    const expectedX = Number(((i - 10) * 0.15).toFixed(3));
    if (Math.abs(own.position.x - expectedX) > 1e-3) {
      sandboxIsolationOk = false;
      break;
    }
  }
  assert(
    sandboxIsolationOk && vmPool.totalSpawned() === INSTANCE_COUNT,
    `${INSTANCE_COUNT} concurrent ThreeLiveSandbox instances compile & hydrate with zero cross-contamination`,
  );

  // Dispose every hydrated scene and sandbox
  for (let i = 0; i < INSTANCE_COUNT; i++) {
    hydratedScenes[i].dispose();
    sandboxes[i].dispose();
  }
  assert(
    hydratedScenes.every((hs) => hs.scene.children.length === 0) && vmPool.activeWorkers() === 0,
    `all ${INSTANCE_COUNT} ThreeLiveSandbox instances & hydrated scenes dispose cleanly (0 active workers)`,
  );

  // 4. 20 concurrent `three-live/r3f` (`createR3FAdapter` `SandboxedScene`) instances
  const r3fPool = createVmSandboxRunner();
  interface MountedR3FCard {
    idx: number;
    readyScene: HydratedThreeScene | null;
    frameCallback: ((state: unknown, delta: number) => void) | null;
    cleanups: Array<() => void>;
    render: () => any;
  }
  const r3fCards: MountedR3FCard[] = [];
  for (let i = 0; i < INSTANCE_COUNT; i++) {
    const states: unknown[] = [];
    const refs: Array<{current: unknown}> = [];
    const cleanups: Array<() => void> = [];
    let stateIdx = 0;
    let refIdx = 0;
    let mounted = false;

    const card: MountedR3FCard = {
      idx: i,
      readyScene: null,
      frameCallback: null,
      cleanups,
      render: () => null,
    };

    const mockReact = {
      useState<T>(initial: T | (() => T)) {
        const idx = stateIdx++;
        if (states.length <= idx) {
          states.push(typeof initial === 'function' ? (initial as () => T)() : initial);
        }
        const set = (next: T | ((prev: T) => T)) => {
          states[idx] =
            typeof next === 'function' ? (next as (prev: T) => T)(states[idx] as T) : next;
        };
        return [states[idx] as T, set] as [T, typeof set];
      },
      useEffect(effect: () => void | (() => void), _deps?: readonly unknown[]) {
        if (!mounted) {
          const cleanup = effect();
          if (typeof cleanup === 'function') cleanups.push(cleanup);
        }
      },
      useRef<T>(initial: T) {
        const idx = refIdx++;
        if (refs.length <= idx) refs.push({current: initial});
        return refs[idx] as {current: T};
      },
      useCallback<T extends (...args: never[]) => unknown>(fn: T) {
        return fn;
      },
      createElement(type: unknown, props?: Record<string, unknown> | null) {
        return {type, props};
      },
    };

    const {SandboxedScene} = createR3FAdapter({
      React: mockReact,
      THREE,
      r3f: {
        useFrame(cb) {
          card.frameCallback = cb;
        },
      },
    });

    card.render = () => {
      stateIdx = 0;
      refIdx = 0;
      return SandboxedScene({
        code: feedCardScript(i),
        runner: r3fPool.runner,
        onReady: (s) => {
          card.readyScene = s;
        },
      });
    };

    // Initial mount kicks off sandbox compile
    card.render();
    mounted = true;
    r3fCards.push(card);
  }

  // Wait for all 20 async R3F sandbox compiles to settle
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline && r3fCards.some((c) => c.readyScene === null)) {
    await new Promise((r) => setTimeout(r, 15));
  }

  const r3fReadyOk = r3fCards.every((c) => {
    if (!c.readyScene) return false;
    const el = c.render();
    c.frameCallback?.({}, 1 / 60);
    return (
      el?.type === 'primitive' &&
      c.readyScene.nodesByName.has(`FeedCard_${c.idx}`) &&
      !c.readyScene.nodesByName.has(`FeedCard_${(c.idx + 1) % INSTANCE_COUNT}`)
    );
  });
  assert(
    r3fReadyOk && r3fPool.totalSpawned() === INSTANCE_COUNT,
    `${INSTANCE_COUNT} concurrent three-live/r3f SandboxedScene instances mount, render, and tick with zero cross-talk`,
  );

  // Unmount all 20 R3F cards and confirm clean disposal
  for (const c of r3fCards) {
    for (const cleanup of c.cleanups) cleanup();
  }
  assert(
    r3fCards.every((c) => c.readyScene !== null && c.readyScene.scene.children.length === 0) &&
      r3fPool.activeWorkers() === 0,
    `all ${INSTANCE_COUNT} three-live/r3f instances unmount and dispose cleanly (0 active workers)`,
  );

  console.log(`\nResults: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
