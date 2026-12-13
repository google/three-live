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
 * Thin declarative wrapper over upstream `three-gpu-pathtracer`
 * (`WebGLPathTracer`) directly driving `ThreeJsView`'s live `THREE.Scene`,
 * `THREE.Camera`, and `THREE.WebGLRenderer`:
 *
 * - 60 fps interactive `ThreeJsView` rasterizer while orbiting, walking,
 *   animating, or editing; seamlessly converges via `WebGLPathTracer` once
 *   idle `>= pathtrace-idle-ms` and halts completely at `pathtrace-samples`
 *   (`0%` idle GPU).
 * - Imperative `el.renderPhoto(options)` tiled offscreen snapshot API with
 *   hard TDR/security caps and graceful raster fallback.
 * - Strictly a la carte and Web-only (`0 B` on core/full bundles).
 */

import {getSharedRegistry, type ThreeLivePlugin} from '../plugin';

export type PathTraceMode = 'off' | 'idle' | 'always';

export const MAX_PT_SAMPLES = 1024;
export const MAX_PT_BOUNCES = 8;
export const MAX_PT_RESOLUTION = 2048;
export const DEFAULT_PT_SAMPLES = 64;
export const DEFAULT_PT_BOUNCES = 5;
export const DEFAULT_PT_IDLE_MS = 250;
export const DEFAULT_PT_SCALE = 1.0;

export interface PathTraceProgressDetail {
  readonly sample: number;
  readonly maxSamples: number;
  readonly converged: boolean;
  readonly elapsedMs: number;
}

export interface RenderPhotoOptions {
  width?: number;
  height?: number;
  samples?: number;
  bounces?: number;
  aperture?: number;
  focusDistance?: number | 'auto';
  transparent?: boolean;
  format?: 'png' | 'webp';
  strict?: boolean;
  onProgress?: (detail: PathTraceProgressDetail) => void;
}

/** Minimal duck-typed contract satisfied by `three-gpu-pathtracer`'s `WebGLPathTracer`. */
export interface WebGLPathTracerLike {
  bounces?: number;
  renderScale?: number;
  samples?: number;
  tiles?: {set(x: number, y: number): void};
  setScene(scene: unknown, camera: unknown): void;
  updateCamera?(): void;
  updateLights?(): void;
  updateEnvironment?(): void;
  updateMaterials?(): void;
  reset?(): void;
  renderSample(): void;
  dispose?(): void;
}

export type WebGLPathTracerConstructor = new (
  renderer: unknown,
) => WebGLPathTracerLike;

let registeredBackend: WebGLPathTracerConstructor | null = null;

/** Registers `WebGLPathTracer` from `three-gpu-pathtracer` explicitly. */
export function registerPathTracerBackend(
  ctor: WebGLPathTracerConstructor | null,
): void {
  registeredBackend = ctor;
}

/** Resolves the registered or global `WebGLPathTracer` constructor, if loaded. */
export function resolvePathTracerBackend(): WebGLPathTracerConstructor | null {
  if (registeredBackend) return registeredBackend;
  if (typeof globalThis !== 'undefined') {
    const g = globalThis as Record<string, unknown>;
    const direct = g['WebGLPathTracer'];
    if (typeof direct === 'function') {
      return direct as WebGLPathTracerConstructor;
    }
    const ns = g['ThreeGpuPathtracer'] as Record<string, unknown> | undefined;
    if (ns && typeof ns['WebGLPathTracer'] === 'function') {
      return ns['WebGLPathTracer'] as WebGLPathTracerConstructor;
    }
  }
  return null;
}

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
    idleMs: clamp(
      Number(get('pathtrace-idle-ms')),
      0,
      5000,
      DEFAULT_PT_IDLE_MS,
    ),
    scale: clamp(Number(get('pathtrace-scale')), 0.25, 2.0, DEFAULT_PT_SCALE),
  };
}

interface ViewerPathTraceState {
  tracer: WebGLPathTracerLike | null;
  sceneBound: boolean;
  lastActivityMs: number;
  traceStartMs: number;
  sampleCount: number;
  converged: boolean;
  lastCameraSig: string;
}

const viewerStates = new WeakMap<object, ViewerPathTraceState>();

function getState(viewer: object): ViewerPathTraceState {
  let s = viewerStates.get(viewer);
  if (!s) {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    s = {
      tracer: null,
      sceneBound: false,
      lastActivityMs: now,
      traceStartMs: now,
      sampleCount: 0,
      converged: false,
      lastCameraSig: '',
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
  if (!s.tracer || !s.sceneBound) return;
  if (kind === 'all') {
    // tslint:disable-next-line:no-any
    const v = viewer as any;
    if (v?.scene && v?.camera) {
      s.tracer.setScene(v.scene, v.camera);
    }
  } else if (kind === 'lights') {
    s.tracer.updateLights?.();
  } else if (kind === 'environment') {
    s.tracer.updateEnvironment?.();
  } else if (kind === 'materials') {
    s.tracer.updateMaterials?.();
  }
  resetPathTracer(viewer);
}

/** Advances at most one progressive path-tracing sample when eligible. */
// tslint:disable-next-line:no-any
export function stepPathTracer(viewer: any, nowMs?: number): PathTraceProgressDetail | null {
  if (!viewer || viewer.backendName !== 'threejs' || !viewer.renderer || !viewer.scene || !viewer.camera) {
    return null;
  }
  if (viewer.xrSessionActive || viewer.playingAnimation) {
    resetPathTracer(viewer);
    return null;
  }

  const host = hostOf(viewer);
  const cfg = readPathTracerConfig(host);
  if (cfg.mode === 'off') return null;

  const ctor = resolvePathTracerBackend();
  if (!ctor) return null;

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
    s.tracer?.updateCamera?.();
    s.tracer?.reset?.();
    if (cfg.mode === 'idle') return null;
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
    };
  }

  if (!s.tracer) {
    s.tracer = new ctor(viewer.renderer);
    s.sceneBound = false;
  }
  s.tracer.bounces = cfg.bounces;
  s.tracer.renderScale = cfg.scale;
  s.tracer.tiles?.set(2, 2);
  if (!s.sceneBound) {
    s.tracer.setScene(viewer.scene, viewer.camera);
    s.sceneBound = true;
    s.traceStartMs = now;
  }

  s.tracer.renderSample();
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
  };

  if (host && typeof host.dispatchEvent === 'function' && typeof CustomEvent !== 'undefined') {
    host.dispatchEvent(new CustomEvent('three-pathtrace-progress', {detail}));
  }
  return detail;
}

/**
 * On-demand tiled studio photo render (`el.renderPhoto(options)`).
 * Falls back gracefully to raster canvas capture when `three-gpu-pathtracer`
 * is unavailable unless `options.strict === true`.
 */
export async function renderPhoto(
  // tslint:disable-next-line:no-any
  viewer: any,
  options: RenderPhotoOptions = {},
): Promise<Blob> {
  const width = Math.round(clamp(options.width ?? 1280, 64, MAX_PT_RESOLUTION, 1280));
  const height = Math.round(clamp(options.height ?? 720, 64, MAX_PT_RESOLUTION, 720));
  const samples = Math.round(
    clamp(options.samples ?? DEFAULT_PT_SAMPLES, 1, MAX_PT_SAMPLES, DEFAULT_PT_SAMPLES),
  );
  const bounces = Math.round(
    clamp(options.bounces ?? DEFAULT_PT_BOUNCES, 1, MAX_PT_BOUNCES, DEFAULT_PT_BOUNCES),
  );
  const mime = options.format === 'webp' ? 'image/webp' : 'image/png';

  const ctor = resolvePathTracerBackend();
  if (!ctor || !viewer?.renderer || !viewer?.scene || !viewer?.camera) {
    if (options.strict) {
      throw new Error(
        'renderPhoto() requires ThreeJsView and three-gpu-pathtracer (call registerPathTracerBackend(WebGLPathTracer)).',
      );
    }
    return captureCanvasBlob(viewer?.canvas, mime);
  }

  const startMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const prevWidth = viewer.canvas?.width || width;
  const prevHeight = viewer.canvas?.height || height;
  const tracer = new ctor(viewer.renderer);
  try {
    viewer.renderer.setSize?.(width, height, false);
    if (viewer.camera && typeof viewer.camera.aspect === 'number') {
      viewer.camera.aspect = width / height;
      viewer.camera.updateProjectionMatrix?.();
    }
    tracer.bounces = bounces;
    tracer.renderScale = 1.0;
    const tileDiv = width > 1280 || height > 720 ? 4 : 2;
    tracer.tiles?.set(tileDiv, tileDiv);
    tracer.setScene(viewer.scene, viewer.camera);
    for (let i = 1; i <= samples; i++) {
      tracer.renderSample();
      options.onProgress?.({
        sample: i,
        maxSamples: samples,
        converged: i === samples,
        elapsedMs: Math.max(
          0,
          (typeof performance !== 'undefined' ? performance.now() : Date.now()) - startMs,
        ),
      });
    }
    return await captureCanvasBlob(viewer.canvas, mime);
  } finally {
    tracer.dispose?.();
    viewer.renderer.setSize?.(prevWidth, prevHeight, false);
    viewer.resize?.();
    viewer.render?.();
  }
}

async function captureCanvasBlob(
  canvas: HTMLCanvasElement | undefined,
  mime: string,
): Promise<Blob> {
  if (canvas && typeof canvas.toBlob === 'function') {
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), mime),
    );
    if (blob) return blob;
  }
  return new Blob([], {type: mime});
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
    s.sceneBound = false;
    resetPathTracer(viewer);
  },

  onUpdate(viewer) {
    stepPathTracer(viewer);
  },

  needsContinuousFrame(viewer) {
    const host = hostOf(viewer);
    const cfg = readPathTracerConfig(host);
    if (cfg.mode === 'off' || !resolvePathTracerBackend()) return false;
    const s = viewerStates.get(viewer);
    return !s || !s.converged;
  },

  onCameraChange(viewer) {
    resetPathTracer(viewer);
  },

  onClearScene(viewer) {
    const s = viewerStates.get(viewer);
    if (s) {
      s.tracer?.dispose?.();
      s.tracer = null;
      s.sceneBound = false;
      s.sampleCount = 0;
      s.converged = false;
    }
  },

  onDispose(viewer) {
    const s = viewerStates.get(viewer);
    if (s) {
      s.tracer?.dispose?.();
      s.tracer = null;
      viewerStates.delete(viewer);
    }
  },
};

// Expose `renderPhoto` on SharedThreeLiveRegistry so `<three-live>.renderPhoto()` delegates cleanly.
getSharedRegistry().renderPhoto = renderPhoto;
