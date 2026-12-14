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
 * @fileoverview A la carte WebGPU path tracer backend bundle
 * (`three-live/pathtracer-webgpu`, `dist/three-live-pathtracer-webgpu.min.js`).
 *
 * Bundles `three/webgpu`, `three-gpu-pathtracer/webgpu` and `three-mesh-bvh`
 * and registers them on the shared registry, so `three-live-pathtracer`'s
 * `renderPhoto()` traces the live viewer scene on an offscreen
 * `WebGPURenderer` (light tree + emissive-triangle sampling, optional OIDN).
 * OIDN weights are never bundled: pass `oidn: {initUNetFromURL, auxWeightsUrl}`
 * to `renderPhoto()` or `configureWebGPUPathTracerDenoiser()`. Geometry BVHs
 * build on the main thread unless the host registers a `BVHWorker`.
 */

// @ts-ignore Resolved from the `three` package exports at bundle time.
import {FloatType, HalfFloatType, RenderTarget, WebGPURenderer} from 'three/webgpu';
// @ts-ignore Untyped upstream WebGPU entry point.
import {OIDNDenoiser, WebGPUPathTracer} from 'three-gpu-pathtracer/webgpu';
import {
  registerWebGPUPathTracerBackend,
  resolveWebGPUPathTracerBackend,
  type OidnDenoiserConfig,
} from './pathtracer-core/backend-registry';

registerWebGPUPathTracerBackend({
  // tslint:disable-next-line:no-any Untyped upstream class.
  WebGPUPathTracer: WebGPUPathTracer as any,
  WebGPURenderer,
  RenderTarget,
  FloatType,
  HalfFloatType,
  OIDNDenoiser,
});

/** Sets (or clears) the default OIDN weights used by WebGPU photos. */
export function configureWebGPUPathTracerDenoiser(oidn: OidnDenoiserConfig | null): void {
  const be = resolveWebGPUPathTracerBackend();
  if (!be) return;
  registerWebGPUPathTracerBackend({...be, oidn: oidn ?? undefined});
}

export {OIDNDenoiser, WebGPUPathTracer};
