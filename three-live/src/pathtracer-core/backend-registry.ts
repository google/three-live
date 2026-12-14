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
 * @fileoverview Cross-bundle path tracer backend registry.
 *
 * Backends live on the shared `globalThis` registry so the a la carte backend
 * bundles (`three-live-pathtracer-webgl.min.js`,
 * `three-live-pathtracer-webgpu.min.js`) can register themselves regardless of
 * load order, without pulling the orchestrator code into their bundles.
 */

import {getSharedRegistry} from '../plugin';

/** Minimal duck-typed contract of `three-gpu-pathtracer@<=0.0.28` `WebGLPathTracer`. */
export interface WebGLPathTracerLike {
  bounces?: number;
  transmissiveBounces?: number;
  renderScale?: number;
  readonly samples?: number;
  readonly target?: {texture?: unknown; width?: number; height?: number} | null;
  readonly isCompiling?: boolean;
  tiles?: {set(x: number, y: number): void};
  renderDelay?: number;
  minSamples?: number;
  fadeDuration?: number;
  dynamicLowRes?: boolean;
  rasterizeScene?: boolean;
  renderToCanvas?: boolean;
  synchronizeRenderSize?: boolean;
  multipleImportanceSampling?: boolean;
  filterGlossyFactor?: number;
  setScene(scene: unknown, camera: unknown, options?: unknown): unknown;
  setSceneAsync?(scene: unknown, camera: unknown, options?: unknown): Promise<unknown>;
  updateCamera?(): void;
  updateLights?(): void;
  updateEnvironment?(): void;
  updateMaterials?(): void;
  reset?(): void;
  renderSample(): void;
  /** Legacy backend: worker for `setSceneAsync` BVH builds. */
  setBVHWorker?(worker: unknown): void;
  /** Legacy backend: builds the scene BVH in the registered worker. */
  setSceneAsync?(scene: unknown, camera: unknown, options?: unknown): Promise<unknown>;
  dispose?(): void;
}

export type WebGLPathTracerConstructor = new (
  renderer: unknown,
) => WebGLPathTracerLike;

/** Minimal duck-typed contract of `three-gpu-pathtracer/webgpu` `WebGPUPathTracer` (>=0.0.29). */
export interface WebGPUPathTracerLike {
  maxBounces?: number;
  maxSamples?: number;
  renderDelay?: number;
  minSamples?: number;
  fadeDuration?: number;
  dynamicLowRes?: boolean;
  renderScale?: number;
  synchronizeRenderSize?: boolean;
  readonly complete?: boolean;
  readonly compiling?: boolean;
  setScene(scene: unknown, camera: unknown): Promise<void> | void;
  setSize?(x: number, y: number): void;
  setDenoiser?(denoiser: unknown): void;
  setBVHWorker?(worker: unknown): void;
  renderSample(): void;
  renderTo?(target: unknown, options?: {output?: 'beauty' | 'accumulated'; resize?: boolean}): void;
  addEventListener?(type: string, fn: (e: {[k: string]: unknown}) => void): void;
  removeEventListener?(type: string, fn: (e: {[k: string]: unknown}) => void): void;
  dispose?(): void;
}

/**
 * OIDN denoiser wiring. The WebGPU backend bundle registers a complete
 * default (bundled `oidn-webgpu` + pinned, hash-verified CDN weights); a
 * partial config (e.g. only a self-hosted `auxWeightsUrl`) is merged over it.
 */
export interface OidnDenoiserConfig {
  /** `initUNetFromURL(url, {device}, options)` (`oidn-webgpu` 0.6 contract). */
  // tslint:disable-next-line:no-any
  readonly initUNetFromURL?: (...args: any[]) => unknown;
  /** Guided HDR weights (`rt_hdr_alb_nrm*.tza`). */
  readonly auxWeightsUrl?: string;
  readonly colorWeightsUrl?: string;
  /** Max OIDN tile edge in pixels (`null`/unset keeps oidn-webgpu defaults). */
  readonly maxTileSize?: number | null;
  /** Starts downloading `url` early so it overlaps tracing (optional). */
  readonly prefetch?: (url: string) => Promise<void>;
}

/** Everything needed to run `WebGPUPathTracer` on an offscreen `WebGPURenderer`. */
export interface WebGPUPathTracerBackend {
  // tslint:disable-next-line:no-any Upstream constructors from `three/webgpu`.
  readonly WebGPUPathTracer: new (renderer: any) => WebGPUPathTracerLike;
  // tslint:disable-next-line:no-any
  readonly WebGPURenderer: new (params?: any) => any;
  // tslint:disable-next-line:no-any
  readonly RenderTarget: new (w: number, h: number, options?: any) => any;
  readonly FloatType: number;
  /** Half-float type constant (blendable target for OIDN `beauty`; defaults to 1016). */
  readonly HalfFloatType?: number;
  // tslint:disable-next-line:no-any `OIDNDenoiser` from `three-gpu-pathtracer/webgpu`.
  readonly OIDNDenoiser?: new (options: any) => any;
  readonly oidn?: OidnDenoiserConfig;
  // tslint:disable-next-line:no-any `GenerateMeshBVHWorker` from `three-mesh-bvh`.
  readonly BVHWorker?: any;
}

/**
 * A `GenerateMeshBVHWorker`-compatible class (three-mesh-bvh): `new Ctor()`,
 * `generate(geometry, options) -> Promise<MeshBVH>`, `dispose()`.
 */
// tslint:disable-next-line:no-any
export type BVHWorkerConstructor = new () => any;

interface PathTracerBackendSlots {
  webgl: WebGLPathTracerConstructor | null;
  webgpu: WebGPUPathTracerBackend | null;
  /** BVH worker class for the legacy WebGL backend (photos + idle mode). */
  webglBVHWorker?: BVHWorkerConstructor | null;
}

function slots(): PathTracerBackendSlots {
  const reg = getSharedRegistry() as unknown as {
    pathTracerBackends?: PathTracerBackendSlots;
  };
  if (!reg.pathTracerBackends) {
    reg.pathTracerBackends = {webgl: null, webgpu: null};
  }
  return reg.pathTracerBackends;
}

/** Registers `WebGLPathTracer` from `three-gpu-pathtracer@<=0.0.28` explicitly. */
export function registerPathTracerBackend(
  ctor: WebGLPathTracerConstructor | null,
): void {
  slots().webgl = ctor;
}

/**
 * Registers the BVH worker class the legacy WebGL backend builds scene BVHs
 * with (off the main thread); `null` builds on the main thread.
 */
export function registerPathTracerBVHWorker(ctor: BVHWorkerConstructor | null): void {
  slots().webglBVHWorker = typeof ctor === 'function' ? ctor : null;
}

/** The registered WebGL-backend BVH worker class, if any. */
export function resolvePathTracerBVHWorker(): BVHWorkerConstructor | null {
  return slots().webglBVHWorker ?? null;
}

/** Registers the WebGPU path tracer backend (`three-gpu-pathtracer/webgpu`). */
export function registerWebGPUPathTracerBackend(
  backend: WebGPUPathTracerBackend | null,
): void {
  slots().webgpu =
    backend &&
    typeof backend.WebGPUPathTracer === 'function' &&
    typeof backend.WebGPURenderer === 'function' &&
    typeof backend.RenderTarget === 'function'
      ? backend
      : null;
}

/** Resolves the registered or global `WebGLPathTracer` constructor, if loaded. */
export function resolvePathTracerBackend(): WebGLPathTracerConstructor | null {
  const s = slots();
  if (s.webgl) return s.webgl;
  if (typeof globalThis !== 'undefined') {
    const g = globalThis as Record<string, unknown>;
    const direct = g['WebGLPathTracer'];
    if (typeof direct === 'function') {
      return direct as WebGLPathTracerConstructor;
    }
    for (const nsName of ['ThreeGpuPathtracer', 'ThreeGpuPathTracer']) {
      const ns = g[nsName] as Record<string, unknown> | undefined;
      if (ns && typeof ns['WebGLPathTracer'] === 'function') {
        return ns['WebGLPathTracer'] as WebGLPathTracerConstructor;
      }
    }
  }
  return null;
}

/** Resolves the registered WebGPU path tracer backend, if loaded. */
export function resolveWebGPUPathTracerBackend(): WebGPUPathTracerBackend | null {
  return slots().webgpu;
}
