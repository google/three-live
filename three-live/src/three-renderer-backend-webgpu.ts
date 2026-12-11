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
 * @fileoverview OSS `three@0.171+` renderer backend (`WebGPURenderer` with
 * automatic WebGL2 fallback).
 *
 * Aliased in place of `three-renderer-backend.ts` by `scripts/build.js` when
 * bundling against `three@0.171+`. Uses WebGPU when `navigator.gpu` is
 * available (and `preferWebGPU !== false`) and falls back transparently to
 * WebGL2 otherwise.
 */

// @ts-ignore `three/webgpu` is provided by `three@0.171+` in OSS builds.
import {WebGPURenderer} from 'three/webgpu';
import type {ThreeRendererBackendHandle} from './three-renderer-backend';

export function createThreeRendererBackend(
  canvas: HTMLCanvasElement,
  preferWebGPU = true,
): ThreeRendererBackendHandle {
  const hasWebGPU =
    preferWebGPU &&
    typeof navigator !== 'undefined' &&
    'gpu' in navigator &&
    Boolean((navigator as Navigator & {gpu?: unknown}).gpu);

  const renderer = new WebGPURenderer({
    canvas,
    antialias: true,
    alpha: true,
    forceWebGL: !hasWebGPU,
    powerPreference: 'high-performance',
  });

  const ready: Promise<void> =
    typeof renderer.init === 'function'
      ? renderer.init().then(() => undefined)
      : Promise.resolve();

  return {
    renderer,
    ready,
    backendType: hasWebGPU ? 'webgpu' : 'webgl2',
  };
}
