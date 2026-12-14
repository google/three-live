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
 * @fileoverview Backend-agnostic path-traced photo orchestrator.
 *
 * `renderPhotoResult()` prepares a reversible scene session, runs the best
 * available backend (WebGPU `WebGPUPathTracer` with light tree + optional OIDN,
 * else the legacy WebGL `WebGLPathTracer`), falls back automatically when a
 * backend fails (device loss, compile failure, stalls), then denoises,
 * auto-exposes and tone maps the linear HDR result. Rendering is
 * progressive and non-blocking (rAF/macrotask yields, abortable).
 */

import {
  resolvePathTracerBackend,
  resolvePathTracerBVHWorker,
  resolveWebGPUPathTracerBackend,
  type OidnDenoiserConfig,
  type WebGLPathTracerConstructor,
  type WebGLPathTracerLike,
  type WebGPUPathTracerBackend,
} from './backend-registry';
import {canUseGpuPostPipeline, PhotoPostPipeline} from './denoise';
import {makeFloatDataTexture} from './environment';
import {compositeLinearToSrgb8, computeAutoExposure, TONE_NEUTRAL} from './exposure';
import {
  BVH_BUILD_TIMEOUT_MS,
  BVHBuildInterrupted,
  canUseBVHWorker,
  createBVHWorker,
  raceBuild,
} from './bvh-workers';
import {runExclusivePhoto} from './coordination';
import {
  beginSceneSession,
  photoCameraOf,
  sharedTexturesOf,
  threeClassesOf,
  type SceneSession,
  type SceneSessionStats,
} from './scene-session';

// tslint:disable:no-any Host three.js objects and upstream path tracers.

export const MAX_PT_SAMPLES = 1024;
export const MAX_PT_BOUNCES = 8;
export const MAX_PT_RESOLUTION = 2048;
export const DEFAULT_PT_SAMPLES = 64;
export const DEFAULT_PT_BOUNCES = 5;
/** Default uniformly sampled light budget for the legacy WebGL backend. */
export const DEFAULT_PT_MAX_LIGHTS = 32;
/** A backend that renders nothing new for this long (while not compiling) has failed. */
const STALL_MS = 30000;
/** Max wait for OIDN (weights download + inference) once sampling finished. */
const DENOISE_TIMEOUT_MS = 120000;
/** Max wait for OIDN's first tile after sampling (weights fetch is capped at 30 s). */
const DENOISE_START_TIMEOUT_MS = 45000;
const HALF_FLOAT_TYPE = 1016;

export type PathTraceBackendName = 'webgpu' | 'webgl' | 'raster';

export interface PathTraceProgressDetail {
  readonly sample: number;
  readonly maxSamples: number;
  readonly converged: boolean;
  readonly elapsedMs: number;
  readonly backend?: PathTraceBackendName;
  readonly stage?: 'building' | 'compiling' | 'rendering' | 'denoising';
}

export interface RenderPhotoOptions {
  width?: number;
  height?: number;
  samples?: number;
  bounces?: number;
  /** @deprecated Reserved; depth of field is not implemented yet and is ignored. */
  aperture?: number;
  /** @deprecated Reserved; depth of field is not implemented yet and is ignored. */
  focusDistance?: number | 'auto';
  /** Keep escaped rays transparent (PNG/WebP alpha) instead of showing the environment. */
  transparent?: boolean;
  format?: 'png' | 'webp';
  /** Throw instead of falling back to a raster snapshot. */
  strict?: boolean;
  /** `'auto'` (default) prefers WebGPU, then WebGL. */
  backend?: 'auto' | 'webgpu' | 'webgl';
  /** Denoise the result (OIDN on WebGPU when configured, else G-buffer À-Trous). Default `true`. */
  denoise?: boolean;
  /** `'auto'` (default) meters the image; `'viewer'` reuses the raster exposure; or a multiplier. */
  exposure?: 'auto' | 'viewer' | number;
  /** Exposure compensation in stops applied on top of `exposure`. */
  exposureCompensation?: number;
  /** Uniform light-sampling budget (legacy WebGL backend only). */
  maxLights?: number;
  /** Proxy small emissive fixtures as point lights (legacy WebGL backend only). */
  emissiveLights?: boolean;
  /**
   * OIDN for the WebGPU backend: a partial config merged over the registered
   * default (e.g. `{auxWeightsUrl: '/weights/rt_hdr_alb_nrm.tza'}`), or `false`
   * to use the À-Trous denoiser instead.
   */
  oidn?: OidnDenoiserConfig | false;
  /** Aborts the render (rejects with an `AbortError`). */
  signal?: AbortSignal;
  /** Hard wall-clock cap per backend attempt (default 10 minutes). */
  timeoutMs?: number;
  onProgress?: (detail: PathTraceProgressDetail) => void;
  /** Receives a composited preview canvas every `previewInterval` samples. */
  onPreview?: (canvas: HTMLCanvasElement, detail: PathTraceProgressDetail) => void;
  previewInterval?: number;
}

export interface PathTracedPhoto {
  readonly blob: Blob;
  /** Final (denoised when enabled) image. `null` outside the DOM. */
  readonly canvas: HTMLCanvasElement | null;
  /** Same render without denoising, for comparison. `null` when unavailable. */
  readonly noisyCanvas: HTMLCanvasElement | null;
  readonly backend: PathTraceBackendName;
  readonly denoiser: 'oidn' | 'atrous' | 'none';
  readonly samples: number;
  readonly exposure: number;
  readonly elapsedMs: number;
  readonly stats: SceneSessionStats | null;
  /** Backend errors that triggered a fallback, in order. */
  readonly fallbackErrors: readonly string[];
}

function clamp(v: unknown, lo: number, hi: number, fb: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : fb;
}

function now(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

function abortError(): Error {
  const e = new Error('Path-traced photo render aborted.');
  e.name = 'AbortError';
  return e;
}

/**
 * Thrown when the host WebGL context is lost mid-render (e.g. a crashing
 * WebGPU device took the GPU process down). The host viewer is unusable
 * until `<three-live>` rebuilds it, so no raster fallback is attempted;
 * `<three-live>.renderPhoto()` retries once on the rebuilt viewer.
 */
export class PathTracerContextLostError extends Error {
  readonly contextLost = true;
  constructor() {
    super('WebGL context lost during path tracing.');
    this.name = 'PathTracerContextLostError';
  }
}

/** True when the viewer's WebGL context has been lost. */
export function isViewerContextLost(viewer: any): boolean {
  try {
    return viewer?.renderer?.getContext?.()?.isContextLost?.() === true;
  } catch {
    return false;
  }
}

/** Yields to the event loop (next animation frame when available). */
export function yieldFrame(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === 'function' && typeof document !== 'undefined' && !document.hidden) {
      let done = false;
      const finish = () => {
        if (!done) {
          done = true;
          resolve();
        }
      };
      requestAnimationFrame(finish);
      // rAF is throttled in background tabs; never stall the render on it.
      setTimeout(finish, 50);
    } else {
      setTimeout(resolve, 0);
    }
  });
}

function makeCanvas(rgba: Uint8ClampedArray | null, w: number, h: number): HTMLCanvasElement | null {
  if (!rgba || typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  if (!ctx || typeof ImageData === 'undefined') return null;
  ctx.putImageData(new ImageData(rgba as any, w, h), 0, 0);
  return c;
}

function copyCanvas(src: HTMLCanvasElement | null | undefined): HTMLCanvasElement | null {
  if (!src || typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = src.width;
  c.height = src.height;
  try {
    c.getContext('2d')?.drawImage(src, 0, 0);
  } catch {
    return null;
  }
  return c;
}

async function canvasBlob(canvas: HTMLCanvasElement | null | undefined, mime: string): Promise<Blob> {
  if (canvas && typeof canvas.toBlob === 'function') {
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob((b) => resolve(b), mime));
    if (blob) return blob;
  }
  return new Blob([], {type: mime});
}

interface ResolvedConfig {
  width: number;
  height: number;
  samples: number;
  bounces: number;
  mime: string;
  denoise: boolean;
  previewInterval: number;
  timeoutMs: number;
  maxLights: number;
  emissiveLights: boolean;
}

interface TraceOutcome {
  /** GPU texture holding linear HDR radiance (WebGL backend). */
  texture?: any;
  /** CPU linear HDR RGBA floats, top-down rows (WebGPU backend). */
  data?: Float32Array;
  /** The tracer drew a tone-mapped image directly into the viewer canvas. */
  canvasOnly?: boolean;
  samples: number;
  oidn: boolean;
  dispose(): void;
}

interface TraceContext {
  viewer: any;
  cfg: ResolvedConfig;
  options: RenderPhotoOptions;
  startMs: number;
  pipeline: PhotoPostPipeline | null;
  emit(sample: number, backend: PathTraceBackendName, stage?: PathTraceProgressDetail['stage']): void;
  preview(outcome: Partial<TraceOutcome>, sample: number, backend: PathTraceBackendName): Promise<void>;
}

function checkAbort(ctx: TraceContext, attemptStart: number): void {
  if (ctx.options.signal?.aborted) throw abortError();
  if (now() - attemptStart > ctx.cfg.timeoutMs) {
    throw new Error(`Path tracer timed out after ${Math.round(ctx.cfg.timeoutMs / 1000)}s.`);
  }
}

/**
 * Fully disposes a legacy `WebGLPathTracer`: upstream `dispose()` frees only
 * its blit quad and accumulation targets, leaking the BVH / material /
 * texture-atlas / env-CDF / light uniform textures of the path tracing
 * material(s) and the low-res preview renderer.
 */
export function disposeWebGLPathTracer(tracer: any, foreign: Iterable<any> = []): void {
  if (!tracer) return;
  const materials = new Set<any>();
  for (const pt of [tracer._pathTracer, tracer._lowResPathTracer]) {
    if (pt?.material) materials.add(pt.material);
  }
  // Textures the tracer only references (scene env/background, host
  // sources, session caches) must survive; it owns everything else.
  const notOwned = new Set<any>([...foreign, tracer.scene?.environment, tracer.scene?.background].filter(Boolean));
  const stub = {dispose() {}};
  try {
    tracer.dispose?.();
  } catch {}
  try {
    tracer._lowResPathTracer?.dispose?.();
  } catch {}
  for (const m of materials) {
    for (const [name, u] of Object.entries<any>(m.uniforms ?? {})) {
      const v = u?.value;
      if (!v || name === 'backgroundMap' || notOwned.has(v)) continue;
      try {
        // EquirectHdrInfoUniform.dispose() also disposes its source `map`.
        if (v.map && notOwned.has(v.map)) v.map = stub;
        // Array textures belong to a RenderTarget2DArray (framebuffers + quad).
        if (v.isTexture && v.renderTarget && typeof v.renderTarget.dispose === 'function') v.renderTarget.dispose();
        v.dispose?.();
      } catch {}
    }
    try {
      m.dispose?.();
    } catch {}
  }
  for (const k of ['_internalBackground', '_internalEnvironment', '_colorBackground']) {
    try {
      tracer[k]?.dispose?.();
    } catch {}
  }
}

async function traceWebGL(ctx: TraceContext, Ctor: WebGLPathTracerConstructor): Promise<TraceOutcome> {
  const {viewer, cfg} = ctx;
  let tracer = new Ctor(viewer.renderer);
  const useTexture = Boolean(ctx.pipeline);
  let bvhWorker: any = null;
  const disposeWorker = () => {
    try {
      bvhWorker?.dispose?.();
    } catch {}
    bvhWorker = null;
  };
  const configure = (t: WebGLPathTracerLike) => {
    t.bounces = cfg.bounces;
    t.transmissiveBounces = Math.max(8, cfg.bounces);
    t.renderScale = 1;
    const tileDiv = cfg.width > 1280 || cfg.height > 720 ? 4 : 2;
    t.tiles?.set(tileDiv, tileDiv);
    t.renderDelay = 0;
    t.minSamples = 1;
    t.fadeDuration = 0;
    t.dynamicLowRes = false;
    t.rasterizeScene = false;
    t.synchronizeRenderSize = true;
    t.multipleImportanceSampling = true;
    t.renderToCanvas = !useTexture;
  };
  try {
    configure(tracer);
    // Build the BVH in a worker when one can start on this page (no
    // main-thread hitch); otherwise fall back to the synchronous build.
    ctx.emit(0, 'webgl', 'building');
    await yieldFrame();
    bvhWorker = tracer.setSceneAsync && tracer.setBVHWorker ? await createBVHWorker(resolvePathTracerBVHWorker()) : null;
    if (bvhWorker) {
      try {
        tracer.setBVHWorker!(bvhWorker);
        await raceBuild(tracer.setSceneAsync!(viewer.scene, photoCameraOf(viewer)), {
          signal: ctx.options.signal,
          timeoutMs: Math.min(BVH_BUILD_TIMEOUT_MS, cfg.timeoutMs),
        });
      } catch (err) {
        if (err instanceof BVHBuildInterrupted && err.reason === 'aborted') throw abortError();
        // Hung/dead worker or failed async build: the tracer's generator is
        // left mid-build, so rebuild synchronously on a fresh tracer.
        disposeWorker();
        disposeWebGLPathTracer(tracer, sharedTexturesOf(viewer));
        tracer = new Ctor(viewer.renderer);
        configure(tracer);
        tracer.setScene(viewer.scene, photoCameraOf(viewer));
      }
      // The worker is only needed for the build.
      disposeWorker();
      if (ctx.options.signal?.aborted) throw abortError();
    } else {
      tracer.setScene(viewer.scene, photoCameraOf(viewer));
    }
    const attemptStart = now();
    let last = 0;
    let progressAt = now();
    let frameStart = now();
    while (last < cfg.samples) {
      checkAbort(ctx, attemptStart);
      if (isViewerContextLost(viewer)) throw new PathTracerContextLostError();
      tracer.renderSample();
      const raw = typeof tracer.samples === 'number' ? tracer.samples : last + 1;
      const cur = Math.min(cfg.samples, Math.floor(raw + 1e-6));
      if (cur > last) {
        for (let s = last + 1; s <= cur; s++) ctx.emit(s, 'webgl', 'rendering');
        if (ctx.options.onPreview && (cur % ctx.cfg.previewInterval === 0 || cur === cfg.samples)) {
          await ctx.preview({texture: tracer.target?.texture, canvasOnly: !useTexture}, cur, 'webgl');
        }
        last = cur;
        progressAt = now();
      } else if (tracer.isCompiling) {
        progressAt = now();
      } else if (now() - progressAt > STALL_MS) {
        throw new Error('WebGL path tracer stopped accumulating samples.');
      }
      // Time-sliced: keep the page responsive and let async shader compiles land.
      if (now() - frameStart > 24 || tracer.isCompiling) {
        await yieldFrame();
        frameStart = now();
      }
    }
    const texture = useTexture ? tracer.target?.texture ?? null : null;
    return {
      texture,
      canvasOnly: !texture,
      samples: last,
      oidn: false,
      dispose: () => {
        disposeWorker();
        disposeWebGLPathTracer(tracer, sharedTexturesOf(viewer));
      },
    };
  } catch (err) {
    disposeWorker();
    disposeWebGLPathTracer(tracer, sharedTexturesOf(viewer));
    throw err;
  }
}

async function traceWebGPU(ctx: TraceContext, be: WebGPUPathTracerBackend): Promise<TraceOutcome> {
  const {viewer, cfg} = ctx;
  if (typeof document === 'undefined' || typeof navigator === 'undefined' || !(navigator as any).gpu) {
    throw new Error('WebGPU is not available in this browser.');
  }
  const canvas = document.createElement('canvas');
  canvas.width = cfg.width;
  canvas.height = cfg.height;
  const renderer = new be.WebGPURenderer({canvas, antialias: false, alpha: true});
  let pt: any = null;
  let denoiser: any = null;
  const rts = new Map<number, any>();
  let lost: string | null = null;
  const cleanup = () => {
    // Upstream dispose() doesn't abort an in-flight setScene: abort it so
    // worker BVHs can't be written onto host geometries after the scene
    // session restored them (its finally also terminates the workers).
    try {
      pt?._sceneAbortController?.abort?.();
    } catch {}
    try {
      pt?.dispose?.();
    } catch {}
    // Upstream: "An attached denoiser or upscaler isn't disposed."
    try {
      denoiser?.dispose?.();
    } catch {}
    for (const rt of rts.values()) {
      try {
        rt.dispose?.();
      } catch {}
    }
    try {
      renderer.dispose?.();
    } catch {}
  };
  try {
    renderer.setPixelRatio?.(1);
    renderer.setSize?.(cfg.width, cfg.height, false);
    await renderer.init();
    if (!renderer.backend?.isWebGPUBackend) {
      throw new Error('WebGPURenderer fell back to WebGL2; the WebGPU path tracer needs WebGPU compute.');
    }
    renderer.backend.device?.lost?.then?.((info: any) => {
      lost = `WebGPU device lost (${info?.reason ?? 'unknown'}): ${info?.message ?? ''}`;
    });
    pt = new be.WebGPUPathTracer(renderer);
    pt.maxBounces = cfg.bounces;
    pt.maxSamples = cfg.samples;
    pt.renderDelay = 0;
    pt.fadeDuration = 0;
    pt.minSamples = 1;
    pt.dynamicLowRes = false;
    pt.renderScale = 1;
    pt.synchronizeRenderSize = false;
    pt.setSize?.(cfg.width, cfg.height);
    // Off-main-thread BVH builds when blob: workers can start on this page.
    const useWorkers = Boolean(be.BVHWorker && pt.setBVHWorker && (await canUseBVHWorker(be.BVHWorker)));
    if (useWorkers) pt.setBVHWorker!(be.BVHWorker);
    // Per-photo partial configs merge over the registered config (undefined
    // keys never clobber it); `oidn: false` opts out.
    const perPhoto = ctx.options.oidn
      ? Object.fromEntries(Object.entries(ctx.options.oidn).filter(([, v]) => v !== undefined))
      : {};
    const oidnCfg = ctx.options.oidn === false ? null : ({...be.oidn, ...perPhoto} as OidnDenoiserConfig);
    let useOidn = Boolean(
      cfg.denoise && be.OIDNDenoiser && pt.setDenoiser && oidnCfg?.initUNetFromURL && oidnCfg?.auxWeightsUrl,
    );
    let denoiseFailed = false;
    let denoiseProgressAt = 0;
    if (useOidn) {
      // Overlap the weights download with tracing (only ready after sampling otherwise).
      oidnCfg!.prefetch?.(oidnCfg!.auxWeightsUrl!).catch(() => {});
      denoiser = new be.OIDNDenoiser!({...oidnCfg});
      denoiser.addEventListener?.('error', (e: any) => {
        denoiseFailed = true;
        if (typeof console !== 'undefined') {
          console.warn('[three-live-pathtracer] OIDN denoiser failed; using À-Trous.', e?.error ?? e);
        }
      });
      denoiser.addEventListener?.('progress', () => {
        denoiseProgressAt = now();
      });
      pt.setDenoiser(denoiser);
    }

    let samplesMin = 0;
    let complete = false;
    let stage = 'building' as PathTraceProgressDetail['stage'];
    let progressAt = now();
    const onProgress = (e: any) => {
      stage = e?.stage ?? stage;
      progressAt = now();
      const s = e?.samples;
      if (s && typeof s.min === 'number') samplesMin = Math.max(samplesMin, s.min);
    };
    const onComplete = () => {
      complete = true;
    };
    pt.addEventListener?.('progress', onProgress);
    pt.addEventListener?.('complete', onComplete);
    ctx.emit(0, 'webgpu', 'building');
    // Upstream switches the camera it traces to WebGPU clip conventions;
    // hand it a clone so the host WebGL camera is never touched.
    const hostCam = photoCameraOf(viewer);
    const cam = typeof hostCam?.clone === 'function' ? hostCam.clone() : hostCam;
    cam?.updateMatrixWorld?.(true);
    try {
      await raceBuild(pt.setScene(viewer.scene, cam), {
        signal: ctx.options.signal,
        timeoutMs: useWorkers ? Math.min(BVH_BUILD_TIMEOUT_MS, cfg.timeoutMs) : cfg.timeoutMs,
      });
    } catch (err) {
      if (err instanceof BVHBuildInterrupted && err.reason === 'aborted') throw abortError();
      if (!useWorkers || lost) throw err;
      // A per-call BVH worker failed to start or hung (the probe only
      // verifies one): retry with main-thread BVH builds. A new setScene
      // supersedes (aborts) the stuck one upstream.
      pt.setBVHWorker!(null);
      try {
        await raceBuild(pt.setScene(viewer.scene, cam), {signal: ctx.options.signal, timeoutMs: cfg.timeoutMs});
      } catch (err2) {
        if (err2 instanceof BVHBuildInterrupted && err2.reason === 'aborted') throw abortError();
        throw err2;
      }
    }
    const attemptStart = now();
    let last = 0;
    let lastPreviewAt = 0;
    let samplesDoneAt = 0;
    while (!complete) {
      checkAbort(ctx, attemptStart);
      if (lost) throw new Error(lost);
      pt.renderSample();
      await yieldFrame();
      const cur = Math.min(cfg.samples, Math.floor(samplesMin));
      if (cur > last) {
        for (let s = last + 1; s <= cur; s++) ctx.emit(s, 'webgpu', 'rendering');
        last = cur;
        if (ctx.options.onPreview && now() - lastPreviewAt > 1000 && cur < cfg.samples) {
          lastPreviewAt = now();
          const data = await readWebGPU(renderer, pt, be, cfg, 'accumulated');
          await ctx.preview({data}, cur, 'webgpu');
        }
      } else if (stage === 'denoising') {
        ctx.emit(last, 'webgpu', 'denoising');
      }
      if (last >= cfg.samples) {
        if (!useOidn) break;
        // OIDN failed (e.g. weights 404/CORS) or is taking too long: keep the
        // finished accumulation and denoise with À-Trous instead.
        if (!samplesDoneAt) samplesDoneAt = now();
        // Before OIDN's first tile (download / prepare) allow less time than
        // between tiles, so an unreachable weights host can't stall photos.
        const limit = denoiseProgressAt ? DENOISE_TIMEOUT_MS : DENOISE_START_TIMEOUT_MS;
        if (denoiseFailed || now() - Math.max(samplesDoneAt, denoiseProgressAt) > limit) {
          useOidn = false;
          break;
        }
        progressAt = now();
      }
      // Compiles of large scenes can take a while; only fail if nothing at all happens.
      if (!pt.compiling && now() - progressAt > STALL_MS) {
        throw new Error('WebGPU path tracer stopped reporting progress.');
      }
    }
    if (lost) throw new Error(lost);
    const data = await readWebGPU(renderer, pt, be, cfg, useOidn ? 'beauty' : 'accumulated');
    pt.removeEventListener?.('progress', onProgress);
    pt.removeEventListener?.('complete', onComplete);
    cleanup();
    return {data, samples: Math.min(cfg.samples, Math.max(last, Math.floor(samplesMin))), oidn: useOidn, dispose: () => {}};
  } catch (err) {
    cleanup();
    throw err;
  }

  async function readWebGPU(
    r: any,
    tracer: any,
    backend: WebGPUPathTracerBackend,
    c: ResolvedConfig,
    output: 'beauty' | 'accumulated',
  ): Promise<Float32Array> {
    // 'beauty' blends, so it needs a blendable (half-float) target; rgba32float
    // is only blendable with the optional `float32-blendable` feature.
    const type = output === 'beauty' ? backend.HalfFloatType ?? HALF_FLOAT_TYPE : backend.FloatType;
    let rt = rts.get(type);
    if (!rt) {
      rt = new backend.RenderTarget(c.width, c.height, {type});
      rts.set(type, rt);
    }
    tracer.renderTo?.(rt, {output, resize: false});
    const px = await r.readRenderTargetPixelsAsync(rt, 0, 0, c.width, c.height);
    if (!px || px.length < c.width * c.height * 4) {
      throw new Error('WebGPU path tracer readback failed.');
    }
    if (px instanceof Float32Array) return px;
    if (px instanceof Uint16Array) return halfToFloat32(px);
    return Float32Array.from(px as ArrayLike<number>);
  }
}

/** Decodes IEEE 754 binary16 values (half-float readbacks). */
export function halfToFloat32(src: Uint16Array): Float32Array {
  const out = new Float32Array(src.length);
  for (let i = 0; i < src.length; i++) {
    const h = src[i];
    const sign = h & 0x8000 ? -1 : 1;
    const e = (h >> 10) & 0x1f;
    const m = h & 0x3ff;
    out[i] = e === 0 ? sign * m * 2 ** -24 : e === 31 ? (m ? NaN : sign * Infinity) : sign * (1 + m / 1024) * 2 ** (e - 15);
  }
  return out;
}

/** Flips top-down RGBA float rows to GL's bottom-up order. */
function flipRowsF32(data: Float32Array, w: number, h: number): Float32Array {
  const out = new Float32Array(w * h * 4);
  const row = w * 4;
  for (let y = 0; y < h; y++) out.set(data.subarray((h - 1 - y) * row, (h - y) * row), y * row);
  return out;
}

function resolveBackendOrder(options: RenderPhotoOptions): Array<'webgpu' | 'webgl'> {
  const want = options.backend ?? 'auto';
  const order: Array<'webgpu' | 'webgl'> = want === 'webgl' ? ['webgl'] : want === 'webgpu' ? ['webgpu'] : ['webgpu', 'webgl'];
  return order.filter((b) =>
    b === 'webgpu' ? Boolean(resolveWebGPUPathTracerBackend()) : Boolean(resolvePathTracerBackend()),
  );
}

/**
 * Renders a path-traced photo of `viewer`'s current view and returns the
 * final + noisy canvases, PNG/WebP blob and render stats.
 */
export async function renderPhotoResult(
  viewer: any,
  options: RenderPhotoOptions = {},
): Promise<PathTracedPhoto> {
  // Sessions mutate the live scene and must nest strictly: one photo per
  // viewer at a time (later calls queue), with idle mode suspended.
  if (!viewer || typeof viewer !== 'object') return renderPhotoResultImpl(viewer, options);
  if (options.signal?.aborted) throw abortError();
  return runExclusivePhoto(viewer, () => renderPhotoResultImpl(viewer, options));
}

async function renderPhotoResultImpl(viewer: any, options: RenderPhotoOptions): Promise<PathTracedPhoto> {
  const startMs = now();
  const cfg: ResolvedConfig = {
    width: Math.round(clamp(options.width ?? 1280, 64, MAX_PT_RESOLUTION, 1280)),
    height: Math.round(clamp(options.height ?? 720, 64, MAX_PT_RESOLUTION, 720)),
    samples: Math.round(clamp(options.samples ?? DEFAULT_PT_SAMPLES, 1, MAX_PT_SAMPLES, DEFAULT_PT_SAMPLES)),
    bounces: Math.round(clamp(options.bounces ?? DEFAULT_PT_BOUNCES, 1, MAX_PT_BOUNCES, DEFAULT_PT_BOUNCES)),
    mime: options.format === 'webp' ? 'image/webp' : 'image/png',
    denoise: options.denoise !== false,
    previewInterval: Math.round(clamp(options.previewInterval ?? 8, 1, MAX_PT_SAMPLES, 8)),
    timeoutMs: clamp(options.timeoutMs ?? 600000, 1000, 3600000, 600000),
    maxLights: clamp(options.maxLights ?? DEFAULT_PT_MAX_LIGHTS, 1, 4096, DEFAULT_PT_MAX_LIGHTS),
    emissiveLights: Boolean(options.emissiveLights),
  };
  const usable = Boolean(viewer?.renderer && viewer?.scene && viewer?.camera);
  const order = usable ? resolveBackendOrder(options) : [];
  const fallbackErrors: string[] = [];
  let contextLost = false;
  const rasterFallback = async (): Promise<PathTracedPhoto> => {
    if (options.strict) {
      throw new Error(
        fallbackErrors.length
          ? `renderPhoto() path tracing failed: ${fallbackErrors.join('; ')}`
          : 'renderPhoto() requires ThreeJsView and a path tracer backend (load three-live-pathtracer-webgpu.min.js or three-live-pathtracer-webgl.min.js, or call registerPathTracerBackend()).',
      );
    }
    viewer?.render?.();
    const blob = await canvasBlob(viewer?.canvas, cfg.mime);
    return {
      blob,
      canvas: null,
      noisyCanvas: null,
      backend: 'raster',
      denoiser: 'none',
      samples: 0,
      exposure: viewer?.renderer?.toneMappingExposure ?? 1,
      elapsedMs: now() - startMs,
      stats: null,
      fallbackErrors,
    };
  };
  if (!order.length) return rasterFallback();

  const rasterExposure = Number(viewer.renderer.toneMappingExposure) || 1;
  const toneMapping = Number(viewer.renderer.toneMapping ?? TONE_NEUTRAL) | 0;
  const evScale = Math.pow(2, clamp(options.exposureCompensation ?? 0, -10, 10, 0));

  for (const kind of order) {
    if (options.signal?.aborted) throw abortError();
    if (kind === 'webgl' && fallbackErrors.length) {
      // A crashing WebGPU device can take the GPU process (and the host's
      // WebGL context) down with it; the loss event lands a few frames later.
      for (let i = 0; i < 3; i++) await yieldFrame();
      await new Promise((r) => setTimeout(r, 250));
    }
    if (isViewerContextLost(viewer)) throw new PathTracerContextLostError();
    let session: SceneSession | null = null;
    let pipeline: PhotoPostPipeline | null = null;
    let outcome: TraceOutcome | null = null;
    let tmpTexture: any = null;
    try {
      session = beginSceneSession(viewer, {
        width: cfg.width,
        height: cfg.height,
        backend: kind,
        maxLights: kind === 'webgl' ? cfg.maxLights : Infinity,
        emissiveLights: kind === 'webgl' && cfg.emissiveLights,
        flattenInstances: kind === 'webgl',
        // Only the legacy tracer renders through the host canvas; WebGPU and
        // the post pipeline use their own targets, so keep the live view intact.
        resize: kind === 'webgl',
        cameraAspect: true,
        transparentBackground: Boolean(options.transparent),
        PointLight: findPointLightCtor(viewer),
      });
      pipeline = canUseGpuPostPipeline(viewer) ? new PhotoPostPipeline(viewer, cfg.width, cfg.height) : null;
      // The G-buffer guides the denoiser and masks background out of the meter.
      if (pipeline) pipeline.renderGBuffer(viewer.scene, photoCameraOf(viewer));

      const resolveExposure = (texture: any, data: Float32Array | undefined): number => {
        const ex = options.exposure ?? 'auto';
        let e: number;
        if (typeof ex === 'number' && Number.isFinite(ex) && ex > 0) e = ex;
        else if (ex === 'viewer') e = rasterExposure;
        else if (texture && pipeline) e = pipeline.measureExposure(texture);
        else if (data) e = computeAutoExposure(data, cfg.width, cfg.height);
        else e = rasterExposure;
        return e * evScale;
      };
      const toTexture = (data: Float32Array) => {
        const Tex = threeClassesOf(viewer)['Texture'];
        if (!Tex) return null;
        tmpTexture?.dispose?.();
        tmpTexture = makeFloatDataTexture(Tex, flipRowsF32(data, cfg.width, cfg.height), cfg.width, cfg.height, false);
        return tmpTexture;
      };
      const compositeTo = (
        texture: any,
        data: Float32Array | undefined,
        denoise: boolean,
        exposure: number,
      ): Uint8ClampedArray | null => {
        const transparent = Boolean(options.transparent);
        if (pipeline && texture) return pipeline.composite(texture, {denoise, exposure, toneMapping, transparent});
        if (data) return compositeLinearToSrgb8(data, cfg.width, cfg.height, exposure, toneMapping, true, transparent);
        return null;
      };
      let previewExposure: number | null = null;
      const ctx: TraceContext = {
        viewer,
        cfg,
        options,
        startMs,
        pipeline,
        emit(sample, backend, stage) {
          options.onProgress?.({
            sample,
            maxSamples: cfg.samples,
            converged: sample >= cfg.samples,
            elapsedMs: Math.max(0, now() - startMs),
            backend,
            stage,
          });
        },
        async preview(out, sample, backend) {
          if (!options.onPreview) return;
          const tex = out.texture ?? (out.data ? toTexture(out.data) : null);
          const exposure = previewExposure ?? resolveExposure(tex, out.data);
          previewExposure = exposure;
          const rgba = out.canvasOnly ? null : compositeTo(tex, out.data, cfg.denoise, exposure);
          // Never hand out the live viewer canvas (callers may re-parent it).
          const canvas = rgba ? makeCanvas(rgba, cfg.width, cfg.height) : copyCanvas(viewer.canvas);
          if (canvas) {
            options.onPreview(canvas, {
              sample,
              maxSamples: cfg.samples,
              converged: sample >= cfg.samples,
              elapsedMs: Math.max(0, now() - startMs),
              backend,
              stage: 'rendering',
            });
          }
        },
      };

      if (kind === 'webgpu') {
        outcome = await traceWebGPU(ctx, resolveWebGPUPathTracerBackend()!);
      } else {
        outcome = await traceWebGL(ctx, resolvePathTracerBackend()!);
      }

      // Composite final + noisy images while the session state is still active.
      let canvas: HTMLCanvasElement | null = null;
      let noisyCanvas: HTMLCanvasElement | null = null;
      let exposure = rasterExposure;
      let denoiser: PathTracedPhoto['denoiser'] = 'none';
      let blob: Blob;
      if (outcome.canvasOnly) {
        blob = await canvasBlob(viewer.canvas, cfg.mime);
      } else {
        const texture = outcome.texture ?? (outcome.data ? toTexture(outcome.data) : null);
        exposure = resolveExposure(texture, outcome.data);
        const atrous = cfg.denoise && !outcome.oidn && Boolean(pipeline?.gbufferReady && texture);
        denoiser = outcome.oidn ? 'oidn' : atrous ? 'atrous' : 'none';
        const finalRgba = compositeTo(texture, outcome.data, atrous, exposure);
        canvas = makeCanvas(finalRgba, cfg.width, cfg.height);
        if (atrous) {
          noisyCanvas = makeCanvas(compositeTo(texture, outcome.data, false, exposure), cfg.width, cfg.height);
        } else if (!outcome.oidn) {
          noisyCanvas = canvas;
        }
        blob = await canvasBlob(canvas ?? viewer.canvas, cfg.mime);
      }
      ctx.emit(outcome.samples, kind, undefined);
      return {
        blob,
        canvas,
        noisyCanvas,
        backend: kind,
        denoiser,
        samples: outcome.samples,
        exposure,
        elapsedMs: now() - startMs,
        stats: session.stats,
        fallbackErrors,
      };
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') throw err;
      if (err instanceof PathTracerContextLostError || isViewerContextLost(viewer)) {
        contextLost = true;
        throw err instanceof PathTracerContextLostError ? err : new PathTracerContextLostError();
      }
      fallbackErrors.push(`${kind}: ${(err as Error)?.message ?? String(err)}`);
      if (typeof console !== 'undefined') {
        console.warn(`[three-live-pathtracer] ${kind} backend failed; trying fallback.`, err);
      }
    } finally {
      try {
        outcome?.dispose();
      } catch {}
      tmpTexture?.dispose?.();
      pipeline?.dispose();
      session?.restore();
      if (!contextLost) viewer.render?.();
    }
  }
  return rasterFallback();
}

function findPointLightCtor(viewer: any): any {
  const C = threeClassesOf(viewer);
  if (C['PointLight']) return C['PointLight'];
  let ctor: any = null;
  viewer?.scene?.traverse?.((o: any) => {
    if (!ctor && o.isPointLight) ctor = o.constructor;
  });
  return ctor;
}

/** Renders a path-traced photo and resolves its PNG/WebP `Blob`. */
export async function renderPhoto(viewer: any, options: RenderPhotoOptions = {}): Promise<Blob> {
  return (await renderPhotoResult(viewer, options)).blob;
}
