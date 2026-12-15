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
 * @fileoverview Opt-in Web Path Tracer plugin (`three-live/pathtracer`,
 * `three-live-pathtracer.min.js`).
 *
 * Backend-agnostic orchestrator over upstream `three-gpu-pathtracer`:
 *
 * - `el.renderPhoto()` / `renderPhotoResult()`: WebGPU `WebGPUPathTracer`
 *   (light tree with emissive-triangle sampling, optional OIDN denoiser) with
 *   automatic fallback to the legacy WebGL `WebGLPathTracer`, a reversible
 *   physically based scene session, auto-exposure and a G-buffer guided
 *   À-Trous denoiser. Non-blocking, abortable, progressive previews.
 * - `<three-live pathtrace="idle">`: 60 fps raster while interacting, then
 *   converges with the WebGL backend once idle and halts at
 *   `pathtrace-samples` (0% idle GPU).
 *
 * Backends ship as separate a la carte bundles
 * (`three-live-pathtracer-webgpu.min.js`, `three-live-pathtracer-webgl.min.js`)
 * or can be registered from npm via `registerWebGPUPathTracerBackend()` /
 * `registerPathTracerBackend()`. Web-only (`0 B` on core bundles).
 */

import {getSharedRegistry, type ThreeLivePlugin} from '../plugin';
import {
  registerPathTracerBackend,
  registerWebGPUPathTracerBackend,
  resolvePathTracerBackend,
  resolveWebGPUPathTracerBackend,
  type OidnDenoiserConfig,
  type WebGLPathTracerConstructor,
  type WebGLPathTracerLike,
  type WebGPUPathTracerBackend,
  type WebGPUPathTracerLike,
} from '../pathtracer-core/backend-registry';
import {
  DEFAULT_PT_BOUNCES,
  DEFAULT_PT_MAX_LIGHTS,
  DEFAULT_PT_SAMPLES,
  MAX_PT_BOUNCES,
  MAX_PT_RESOLUTION,
  MAX_PT_SAMPLES,
  renderPhoto,
  renderPhotoResult,
  type PathTraceBackendName,
  type PathTracedPhoto,
  type PathTraceProgressDetail,
  type RenderPhotoOptions,
  disposeWebGLPathTracer,
} from '../pathtracer-core/photo';
import {resolvePathTracerBVHWorker} from '../pathtracer-core/backend-registry';
import {BVHBuildInterrupted, createBVHWorker, raceBuild} from '../pathtracer-core/bvh-workers';

/**
 * Idle builds keep the last raster frame frozen, so give up on a hung worker
 * sooner than photos do, scaled for huge scenes (~2 s per million triangles
 * on slow machines, with 2x headroom).
 */
const IDLE_BVH_BUILD_MIN_TIMEOUT_MS = 30000;
const IDLE_BVH_BUILD_MS_PER_MTRI = 4000;

// tslint:disable-next-line:no-any
function idleBuildTimeoutMs(scene: any): number {
  let tris = 0;
  scene?.traverseVisible?.((o: any) => {
    const g = o?.isMesh ? o.geometry : null;
    if (!g) return;
    const n = g.index ? g.index.count : g.attributes?.position?.count ?? 0;
    tris += (n / 3) * (o.isInstancedMesh ? Math.max(1, o.count | 0) : 1);
  });
  return Math.max(IDLE_BVH_BUILD_MIN_TIMEOUT_MS, (tris / 1e6) * IDLE_BVH_BUILD_MS_PER_MTRI);
}
import {isPhotoActive, onPhotoStart} from '../pathtracer-core/coordination';
import {
  beginSceneSession,
  disposeSessionCaches,
  photoCameraOf,
  sharedTexturesOf,
  type SceneSession,
} from '../pathtracer-core/scene-session';

export {
  DEFAULT_PT_BOUNCES,
  DEFAULT_PT_MAX_LIGHTS,
  DEFAULT_PT_SAMPLES,
  MAX_PT_BOUNCES,
  MAX_PT_RESOLUTION,
  MAX_PT_SAMPLES,
  registerPathTracerBackend,
  registerWebGPUPathTracerBackend,
  renderPhoto,
  renderPhotoResult,
  resolvePathTracerBackend,
  resolveWebGPUPathTracerBackend,
  type OidnDenoiserConfig,
  type PathTraceBackendName,
  type PathTracedPhoto,
  type PathTraceProgressDetail,
  type RenderPhotoOptions,
  type WebGLPathTracerConstructor,
  type WebGLPathTracerLike,
  type WebGPUPathTracerBackend,
  type WebGPUPathTracerLike,
};

export type PathTraceMode = 'off' | 'idle' | 'always';

export const DEFAULT_PT_IDLE_MS = 250;
export const DEFAULT_PT_SCALE = 1.0;

function clamp(v: number, lo: number, hi: number, fb: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : fb;
}

export function parsePathTraceMode(raw: unknown): PathTraceMode {
  if (typeof raw !== 'string') return 'off';
  const s = raw.trim().toLowerCase();
  if (s === 'idle' || s === 'always' || s === 'off') return s;
  return 'off';
}

export interface PathTracerConfig {
  readonly mode: PathTraceMode;
  readonly samples: number;
  readonly bounces: number;
  readonly idleMs: number;
  readonly scale: number;
}

export function readPathTracerConfig(host: HTMLElement | null): PathTracerConfig {
  const get = (attr: string): string | null =>
    host && typeof host.getAttribute === 'function'
      ? host.getAttribute(attr)
      : null;
  return {
    mode: parsePathTraceMode(get('pathtrace')),
    samples: Math.round(
      clamp(Number(get('pathtrace-samples')), 1, MAX_PT_SAMPLES, DEFAULT_PT_SAMPLES),
    ),
    bounces: Math.round(
      clamp(Number(get('pathtrace-bounces')), 1, MAX_PT_BOUNCES, DEFAULT_PT_BOUNCES),
    ),
    idleMs: clamp(Number(get('pathtrace-idle-ms')), 0, 5000, DEFAULT_PT_IDLE_MS),
    scale: clamp(Number(get('pathtrace-scale')), 0.25, 2.0, DEFAULT_PT_SCALE),
  };
}

interface ViewerPathTraceState {
  tracer: WebGLPathTracerLike | null;
  sceneBound: boolean;
  session: SceneSession | null;
  lastActivityMs: number;
  traceStartMs: number;
  sampleCount: number;
  converged: boolean;
  lastCameraSig: string;
  /** Set after `setScene` failed; cleared by the next model load / clear. */
  disabled: boolean;
  /** Undoes the idle `requestRender` interception. */
  unhookRequestRender: (() => void) | null;
  /** In-flight worker BVH build (no samples until it lands). */
  building: Promise<void> | null;
  /** Bumped per build; a build finishing for an ended session is discarded. */
  buildToken: number;
  // tslint:disable-next-line:no-any three-mesh-bvh worker instance.
  bvhWorker: any;
  /** `false` once workers proved unavailable (CSP / hung): build synchronously. */
  workerOk: boolean | null;
  /** Cancels the in-flight build (its upstream promise may never settle). */
  cancelBuild: (() => void) | null;
  /** 'always' mode: host edits arrived during the build; refresh when it lands. */
  dirtyDuringBuild: boolean;
  // tslint:disable-next-line:no-any The viewer (to dispose shared-texture-aware).
  viewer: any;
}

const viewerStates = new WeakMap<object, ViewerPathTraceState>();

function getState(viewer: object): ViewerPathTraceState {
  let s = viewerStates.get(viewer);
  if (!s) {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    s = {
      tracer: null,
      sceneBound: false,
      session: null,
      lastActivityMs: now,
      traceStartMs: now,
      sampleCount: 0,
      converged: false,
      lastCameraSig: '',
      disabled: false,
      unhookRequestRender: null,
      building: null,
      buildToken: 0,
      bvhWorker: null,
      workerOk: null,
      cancelBuild: null,
      dirtyDuringBuild: false,
      viewer,
    };
    viewerStates.set(viewer, s);
  }
  return s;
}

// tslint:disable-next-line:no-any
function cameraSignature(viewer: any): string {
  const cam = viewer?.camera;
  if (!cam?.position || !cam?.quaternion) return '';
  return [
    cam.position.x.toFixed(4),
    cam.position.y.toFixed(4),
    cam.position.z.toFixed(4),
    cam.quaternion.x.toFixed(4),
    cam.quaternion.y.toFixed(4),
    cam.quaternion.z.toFixed(4),
    cam.quaternion.w.toFixed(4),
    String(cam.fov ?? ''),
    String(cam.aspect ?? ''),
  ].join(',');
}

// tslint:disable-next-line:no-any
function hostOf(viewer: any): HTMLElement | null {
  const c = viewer?.container;
  if (!c) return null;
  if (typeof c.getAttribute === 'function' && c.getAttribute('pathtrace') !== null) {
    return c as HTMLElement;
  }
  if (typeof c.getRootNode === 'function') {
    const root = c.getRootNode();
    if (root && root.host) return root.host as HTMLElement;
  }
  const parent = c.parentElement;
  if (parent && typeof parent.getAttribute === 'function' && parent.getAttribute('pathtrace') !== null) {
    return parent as HTMLElement;
  }
  return (parent ?? c) as HTMLElement;
}

/** Ends the idle-mode scene session so the rasterizer sees the original scene. */
function endIdleSession(s: ViewerPathTraceState): void {
  // A worker build in flight is cancelled by disposing its tracer + worker:
  // the terminated worker's promise never settles, so its results (texture
  // atlas, env CDF, lights) can never land on the shared renderer later,
  // e.g. in the middle of a photo.
  if (s.building) disposeIdleTracer(s.viewer, s);
  const unhook = s.unhookRequestRender;
  s.unhookRequestRender = null;
  unhook?.();
  if (s.session) {
    const session = s.session;
    s.session = null;
    session.restore();
  }
  s.sceneBound = false;
}

// tslint:disable-next-line:no-any
function disposeIdleTracer(viewer: any, s: ViewerPathTraceState): void {
  const tracer = s.tracer;
  s.tracer = null;
  s.buildToken++;
  s.building = null;
  s.dirtyDuringBuild = false;
  const cancel = s.cancelBuild;
  s.cancelBuild = null;
  cancel?.();
  try {
    s.bvhWorker?.dispose?.();
  } catch {}
  s.bvhWorker = null;
  disposeWebGLPathTracer(tracer, sharedTexturesOf(viewer));
}

/**
 * While an idle session is active, any host `requestRender()` (scene edits,
 * material/env changes, animation, outlines) means the traced image is stale:
 * end the session so the edit shows immediately and tracing restarts after
 * the idle delay.
 */
// tslint:disable-next-line:no-any
function hookRequestRender(viewer: any, s: ViewerPathTraceState, mode: PathTraceMode): void {
  if (typeof viewer.requestRender !== 'function') return;
  const had = Object.prototype.hasOwnProperty.call(viewer, 'requestRender');
  const prev = viewer.requestRender;
  let live = true;
  const hook = function (this: unknown, ...args: unknown[]) {
    // Stale (unhooked while another wrapper sat on top): pass through only.
    if (live) {
      if (mode === 'always' && s.building) {
        // Don't cancel the build: refresh materials/lights once it lands.
        s.dirtyDuringBuild = true;
      } else if (mode === 'always' && s.sceneBound) {
        // No idle delay to wait for: refresh in place instead of rebuilding.
        s.tracer?.updateMaterials?.();
        s.tracer?.updateLights?.();
        s.tracer?.reset?.();
        s.sampleCount = 0;
        s.converged = false;
      } else {
        endIdleSession(s);
        const t = typeof performance !== 'undefined' ? performance.now() : Date.now();
        s.lastActivityMs = t;
        s.sampleCount = 0;
        s.converged = false;
      }
    }
    return prev.apply(viewer, args);
  };
  viewer.requestRender = hook;
  s.unhookRequestRender = () => {
    live = false;
    if (viewer.requestRender !== hook) return;
    if (had) viewer.requestRender = prev;
    else delete viewer.requestRender;
  };
}

// Photos own the scene while they run: stand idle mode down first.
onPhotoStart((viewer) => {
  const s = viewerStates.get(viewer);
  if (!s) return;
  endIdleSession(s);
  s.sampleCount = 0;
  s.converged = false;
  s.lastCameraSig = '';
});

/** Resets accumulated samples for `viewer` (e.g. after camera/light/scene edits). */
export function resetPathTracer(viewer: object): void {
  const s = getState(viewer);
  const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
  s.lastActivityMs = now;
  s.traceStartMs = now;
  s.sampleCount = 0;
  s.converged = false;
  s.tracer?.reset?.();
}

/** Syncs light/environment/material changes into the active path tracer. */
export function syncPathTracerScene(
  viewer: object,
  kind: 'all' | 'lights' | 'environment' | 'materials' = 'all',
): void {
  const s = getState(viewer);
  if (!s.tracer || (!s.sceneBound && !s.building)) return;
  if (s.building && kind !== 'all' && readPathTracerConfig(hostOf(viewer)).mode === 'always') {
    // Continuous light/material/env syncs (e.g. a time-of-day slider) must
    // not starve the build: refresh once it lands.
    s.dirtyDuringBuild = true;
    return;
  }
  if (kind === 'all' || s.building) {
    // Rebuild the session + BVH from the (possibly edited) live scene.
    endIdleSession(s);
  } else if (kind === 'lights') {
    s.tracer.updateLights?.();
  } else if (kind === 'environment') {
    s.tracer.updateEnvironment?.();
  } else if (kind === 'materials') {
    s.tracer.updateMaterials?.();
  }
  resetPathTracer(viewer);
}

/**
 * Builds the idle scene BVH in a worker (no main-thread hitch). The session
 * is active (raster paused) meanwhile; if it ends before the build lands
 * (camera move, host edit, photo), the result is discarded and the next idle
 * period rebuilds. Falls back to the synchronous build if workers can't start.
 */
// tslint:disable-next-line:no-any
function startWorkerBuild(viewer: any, s: ViewerPathTraceState, mode: PathTraceMode, WorkerCtor: any): void {
  const token = ++s.buildToken;
  const session = s.session;
  const tracer = s.tracer!;
  const stale = () => token !== s.buildToken || s.session !== session || s.tracer !== tracer;
  let cancel!: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    cancel = () => reject(new BVHBuildInterrupted('cancelled'));
  });
  cancelled.catch(() => {});
  s.cancelBuild = cancel;
  // Edits during the build cancel it (idle) or are refreshed after it ('always').
  hookRequestRender(viewer, s, mode);
  let p: Promise<void> | null = null;
  p = (async () => {
    if (!s.bvhWorker) {
      const starting = createBVHWorker(WorkerCtor);
      let w: any = null;
      try {
        w = await raceBuild(starting, {cancelled});
      } catch (err) {
        // Cancelled while the worker was starting: dispose it once it's up.
        starting.then((x: any) => x?.dispose?.(), () => {});
        throw err;
      }
      if (stale()) {
        w?.dispose?.();
        return;
      }
      s.bvhWorker = w;
    }
    if (!s.bvhWorker) {
      s.workerOk = false;
      tracer.setScene(viewer.scene, photoCameraOf(viewer));
    } else {
      tracer.setBVHWorker!(s.bvhWorker);
      try {
        await raceBuild(tracer.setSceneAsync!(viewer.scene, photoCameraOf(viewer)), {
          cancelled,
          timeoutMs: idleBuildTimeoutMs(viewer.scene),
        });
        s.workerOk = true;
      } catch (err) {
        if (err instanceof BVHBuildInterrupted && err.reason === 'cancelled') return;
        // Hung or dead worker: the tracer's generator is stuck mid-build.
        // Drop both; the next idle period rebuilds synchronously.
        s.workerOk = false;
        if (!stale()) {
          endIdleSession(s);
          disposeIdleTracer(viewer, s);
        }
        if (err instanceof BVHBuildInterrupted) return;
        throw err;
      }
    }
    if (stale()) return;
    s.sceneBound = true;
    s.traceStartMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (s.dirtyDuringBuild) {
      s.dirtyDuringBuild = false;
      tracer.updateMaterials?.();
      tracer.updateLights?.();
      tracer.updateEnvironment?.();
      tracer.reset?.();
    }
  })()
    .catch((err) => {
      if (stale()) return;
      endIdleSession(s);
      disposeIdleTracer(viewer, s);
      s.disabled = true;
      if (typeof console !== 'undefined') {
        console.warn('[three-live-pathtracer] idle path tracing disabled after a scene build failure.', err);
      }
    })
    .finally(() => {
      if (s.building === p) s.building = null;
      if (s.cancelBuild === cancel) s.cancelBuild = null;
    });
  s.building = p;
}

/** Advances at most one progressive path-tracing sample when eligible. */
// tslint:disable-next-line:no-any
export function stepPathTracer(viewer: any, nowMs?: number): PathTraceProgressDetail | null {
  if (!viewer || viewer.backendName !== 'threejs' || !viewer.renderer || !viewer.scene || !viewer.camera) {
    return null;
  }
  // The progressive idle mode drives the legacy WebGL backend on the viewer's
  // own WebGLRenderer; WebGPU viewers use `renderPhoto()` instead.
  if (viewer.isWebGPURenderer) return null;
  // A photo session is active: never touch the scene or compare signatures.
  if (isPhotoActive(viewer)) return null;
  const s0 = viewerStates.get(viewer);
  if (viewer.xrSessionActive || viewer.playingAnimation) {
    if (s0) endIdleSession(s0);
    resetPathTracer(viewer);
    return null;
  }

  const host = hostOf(viewer);
  const cfg = readPathTracerConfig(host);
  if (cfg.mode === 'off') {
    if (s0) endIdleSession(s0);
    return null;
  }

  const ctor = resolvePathTracerBackend();
  if (!ctor || s0?.disabled) return null;

  const now =
    nowMs ?? (typeof performance !== 'undefined' ? performance.now() : Date.now());
  const s = getState(viewer);
  const sig = cameraSignature(viewer);
  if (sig !== s.lastCameraSig) {
    s.lastCameraSig = sig;
    s.lastActivityMs = now;
    s.traceStartMs = now;
    s.sampleCount = 0;
    s.converged = false;
    if (cfg.mode === 'idle') {
      // Hand the frame back to the rasterizer immediately.
      endIdleSession(s);
      s.tracer?.reset?.();
      return null;
    }
    s.tracer?.updateCamera?.();
    s.tracer?.reset?.();
  }

  if (cfg.mode === 'idle' && now - s.lastActivityMs < cfg.idleMs) {
    return null;
  }

  if (s.converged && s.sampleCount >= cfg.samples) {
    // 0% idle GPU once converged.
    return {
      sample: s.sampleCount,
      maxSamples: cfg.samples,
      converged: true,
      elapsedMs: Math.max(0, now - s.traceStartMs),
      backend: 'webgl',
    };
  }

  if (!s.tracer) {
    s.tracer = new ctor(viewer.renderer);
    s.sceneBound = false;
    // Never rasterize the session-modified scene (dark flash) or fade: the
    // last raster frame stays on screen until the first traced sample.
    s.tracer.rasterizeScene = false;
    s.tracer.minSamples = 1;
    s.tracer.fadeDuration = 0;
    s.tracer.renderDelay = 0;
    s.tracer.dynamicLowRes = false;
  }
  s.tracer.bounces = cfg.bounces;
  s.tracer.transmissiveBounces = Math.max(8, cfg.bounces);
  s.tracer.renderScale = cfg.scale;
  s.tracer.tiles?.set(2, 2);
  // A worker BVH build is in flight: keep the last raster frame on screen.
  if (s.building) return null;

  if (!s.sceneBound) {
    if (s.session) endIdleSession(s);
    const WorkerCtor = resolvePathTracerBVHWorker();
    const useWorker = Boolean(WorkerCtor && s.workerOk !== false && s.tracer.setSceneAsync && s.tracer.setBVHWorker);
    try {
      s.session = beginSceneSession(viewer, {
        width: viewer.canvas?.width || 1,
        height: viewer.canvas?.height || 1,
        backend: 'webgl',
        maxLights: DEFAULT_PT_MAX_LIGHTS,
        flattenInstances: true,
        resize: false,
        pauseRaster: 'render',
      });
      if (useWorker) {
        startWorkerBuild(viewer, s, cfg.mode, WorkerCtor);
        return null;
      }
      s.tracer.setScene(viewer.scene, photoCameraOf(viewer));
    } catch (err) {
      // Restore the scene, drop the tracer and stop retrying every frame.
      endIdleSession(s);
      disposeIdleTracer(viewer, s);
      s.disabled = true;
      if (typeof console !== 'undefined') {
        console.warn('[three-live-pathtracer] idle path tracing disabled after a scene build failure.', err);
      }
      return null;
    }
    s.sceneBound = true;
    s.traceStartMs = now;
    hookRequestRender(viewer, s, cfg.mode);
  }

  try {
    s.tracer.renderSample();
  } catch (err) {
    endIdleSession(s);
    disposeIdleTracer(viewer, s);
    s.disabled = true;
    if (typeof console !== 'undefined') {
      console.warn('[three-live-pathtracer] idle path tracing disabled after a render failure.', err);
    }
    return null;
  }
  s.sampleCount =
    typeof s.tracer.samples === 'number' && s.tracer.samples > s.sampleCount
      ? Math.floor(s.tracer.samples)
      : s.sampleCount + 1;
  s.converged = s.sampleCount >= cfg.samples;

  const detail: PathTraceProgressDetail = {
    sample: s.sampleCount,
    maxSamples: cfg.samples,
    converged: s.converged,
    elapsedMs: Math.max(0, now - s.traceStartMs),
    backend: 'webgl',
  };

  if (host && typeof host.dispatchEvent === 'function' && typeof CustomEvent !== 'undefined') {
    host.dispatchEvent(new CustomEvent('three-pathtrace-progress', {detail}));
  }
  return detail;
}

/** Optional `ThreeLivePlugin` registering progressive path tracing & `renderPhoto`. */
export const pathTracerPlugin: ThreeLivePlugin = {
  name: 'pathtracer',
  observedAttributes: [
    'pathtrace',
    'pathtrace-samples',
    'pathtrace-bounces',
    'pathtrace-idle-ms',
    'pathtrace-scale',
  ],

  onLoadModel(viewer) {
    const s = getState(viewer);
    endIdleSession(s);
    s.disabled = false;
    resetPathTracer(viewer);
  },

  onUpdate(viewer) {
    stepPathTracer(viewer);
  },

  needsContinuousFrame(viewer) {
    const host = hostOf(viewer);
    const cfg = readPathTracerConfig(host);
    if (cfg.mode === 'off' || !resolvePathTracerBackend() || isPhotoActive(viewer)) return false;
    const s = viewerStates.get(viewer);
    if (s?.disabled) return false;
    return !s || !s.converged;
  },

  onCameraChange(viewer) {
    resetPathTracer(viewer);
  },

  onClearScene(viewer) {
    const s = viewerStates.get(viewer);
    if (s) {
      endIdleSession(s);
      disposeIdleTracer(viewer, s);
      s.disabled = false;
      s.sampleCount = 0;
      s.converged = false;
    }
  },

  onDispose(viewer) {
    const s = viewerStates.get(viewer);
    if (s) {
      endIdleSession(s);
      disposeIdleTracer(viewer, s);
      viewerStates.delete(viewer);
    }
    disposeSessionCaches(viewer);
  },
};

/** Resolves once a lost WebGL context is restored and the model reloaded. */
// tslint:disable-next-line:no-any
function waitForContextRecovery(el: any, lost: unknown, timeoutMs: number): Promise<void> {
  return new Promise((resolve) => {
    const hasModel = Boolean(el.getLoadedModel?.());
    if (el.viewer && el.viewer !== lost && (!hasModel || el.loaded)) {
      resolve();
      return;
    }
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      el.removeEventListener?.('load', onLoad);
      el.removeEventListener?.('three-context-restored', onRestored);
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    const onLoad = () => finish();
    const onRestored = () => {
      if (!el.getLoadedModel?.() || el.loaded) finish();
    };
    el.addEventListener?.('load', onLoad);
    el.addEventListener?.('three-context-restored', onRestored);
  });
}

// Expose `renderPhoto` on SharedThreeLiveRegistry so `<three-live>.renderPhoto()`
// delegates cleanly, including one WebGL retry if a crashing WebGPU path tracer
// takes the GPU process (and host WebGL context) down.
getSharedRegistry().renderPhoto = async (viewer, options = {}, hostEl) => {
  try {
    return await renderPhoto(viewer, options);
  } catch (err) {
    // An explicit `backend: 'webgpu'` request is not silently downgraded.
    if (
      !hostEl ||
      !(err as {contextLost?: boolean})?.contextLost ||
      options['backend'] === 'webgpu'
    ) {
      throw err;
    }
    await waitForContextRecovery(hostEl, viewer, 20000);
    if (!hostEl.viewer || hostEl.viewer === viewer) throw err;
    await (
      hostEl.viewer as {whenTexturesReady?: (ms?: number) => Promise<void>}
    ).whenTexturesReady?.(5000);
    // Let the restored orbit/camera snapshot apply before the retry captures it.
    await new Promise((r) => setTimeout(r, 100));
    return renderPhoto(hostEl.viewer, {...options, backend: 'webgl'});
  }
};
