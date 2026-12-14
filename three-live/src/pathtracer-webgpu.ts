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
 * Also bundles `oidn-webgpu`; OIDN weights are never bundled. By default the
 * guided HDR weights (`rt_hdr_alb_nrm.tza`, 1.8 MB, Apache-2.0) are fetched
 * from jsDelivr on the first denoised photo, SHA-256 verified and cached for
 * the page; self-host them via `configureWebGPUPathTracerDenoiser()`. Geometry BVHs
 * build in an inline blob: worker (main thread if a CSP blocks it).
 */

// @ts-ignore Resolved from the `three` package exports at bundle time.
import {FloatType, HalfFloatType, RenderTarget, WebGPURenderer} from 'three/webgpu';
// @ts-ignore Untyped upstream WebGPU entry point.
import {OIDNDenoiser, WebGPUPathTracer} from 'three-gpu-pathtracer/webgpu';
import {initUNetFromBuffer} from 'oidn-webgpu';
import {
  registerWebGPUPathTracerBackend,
  resolveWebGPUPathTracerBackend,
  type OidnDenoiserConfig,
} from './pathtracer-core/backend-registry';
import {
  createOidnWeightsLoader,
  DEFAULT_OIDN_WEIGHTS_URL,
  defaultOidnWeightsUrl,
  OIDN_WEIGHTS_VERSION,
  SMALL_OIDN_WEIGHTS_URL,
} from './pathtracer-core/oidn-weights';
import {InlineMeshBVHWorker} from './pathtracer-core/inline-bvh-worker';

const oidnLoader = createOidnWeightsLoader({
  // tslint:disable-next-line:no-any oidn-webgpu's typed device param.
  initUNetFromBuffer: initUNetFromBuffer as any,
});

/**
 * The default OIDN wiring: bundled oidn-webgpu + pinned, verified weights.
 * Builds with `THREE_LIVE_DEFAULT_DECODER_LOCATIONS: false` have no default
 * weights URL (no third-party request); configure one to enable OIDN.
 */
export const DEFAULT_OIDN_CONFIG: OidnDenoiserConfig = Object.freeze({
  initUNetFromURL: oidnLoader.initUNetFromURL,
  auxWeightsUrl: defaultOidnWeightsUrl() || undefined,
  // Lets the photo orchestrator start the download while it traces.
  prefetch: (url: string) => oidnLoader.weights(url).then(() => undefined),
});

registerWebGPUPathTracerBackend({
  // tslint:disable-next-line:no-any Untyped upstream class.
  WebGPUPathTracer: WebGPUPathTracer as any,
  WebGPURenderer,
  RenderTarget,
  FloatType,
  HalfFloatType,
  OIDNDenoiser,
  oidn: DEFAULT_OIDN_CONFIG,
  // Geometry BVHs build in inline (blob:) workers when the page allows it.
  BVHWorker: InlineMeshBVHWorker,
});

/**
 * Configures OIDN for WebGPU photos: a partial config is merged over
 * {@link DEFAULT_OIDN_CONFIG} (e.g. `{auxWeightsUrl: '/weights/rt_hdr_alb_nrm.tza'}`
 * to self-host, or `{auxWeightsUrl: SMALL_OIDN_WEIGHTS_URL}`); `null` disables
 * OIDN (photos use the À-Trous denoiser).
 */
export function configureWebGPUPathTracerDenoiser(oidn: OidnDenoiserConfig | null): void {
  const be = resolveWebGPUPathTracerBackend();
  if (!be) return;
  const defined = oidn ? Object.fromEntries(Object.entries(oidn).filter(([, v]) => v !== undefined)) : null;
  // `null` keeps the loader but drops the weights URL: OIDN is off unless a
  // photo passes `oidn: {auxWeightsUrl}`.
  registerWebGPUPathTracerBackend({
    ...be,
    oidn: defined ? {...DEFAULT_OIDN_CONFIG, ...defined} : {...DEFAULT_OIDN_CONFIG, auxWeightsUrl: undefined},
  });
}

/** Downloads (and verifies) OIDN weights ahead of the first photo. */
export function preloadOidnWeights(url: string = DEFAULT_OIDN_CONFIG.auxWeightsUrl ?? DEFAULT_OIDN_WEIGHTS_URL): Promise<void> {
  return oidnLoader.weights(url).then(() => undefined);
}

export {
  DEFAULT_OIDN_WEIGHTS_URL,
  OIDN_WEIGHTS_VERSION,
  OIDNDenoiser,
  SMALL_OIDN_WEIGHTS_URL,
  InlineMeshBVHWorker,
  WebGPUPathTracer,
};
