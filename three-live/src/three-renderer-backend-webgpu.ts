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
 * @fileoverview OSS `three@0.180+` WebGPU renderer backend (`WebGPURenderer`
 * with automatic `WebGLBackend` fallback).
 *
 * Used by the opt-in `three-live/webgpu` (`dist/three-live-webgpu.min.js`)
 * bundle where `scripts/build.js` aliases `three` to `three-webgpu.ts`
 * (`three/build/three.webgpu.js`). Never imported by `three-live-viewer.min.js`
 * or Google3 `r161` builds.
 */

// @ts-ignore `ClippingGroup`, `LightProbe`, & `WebGPURenderer` are provided via `three-webgpu.ts` in `three-live-webgpu` builds.
import {ClippingGroup, LightProbe, WebGPURenderer} from 'three';
import {getSharedRegistry} from './plugin';
import {
  applyShaderErrorChecking,
  createHeadlessFallbackRenderer,
  type ThreeRendererBackendHandle,
  type ThreeRendererBackendOptions,
} from './three-renderer-backend';
import {installWebGPUPassContext} from './webgpu-pass-context';

installWebGPUPassContext();
if (typeof LightProbe === 'function') {
  getSharedRegistry().webgpuLightProbeCtor = LightProbe;
}
if (typeof ClippingGroup === 'function') {
  getSharedRegistry().webgpuClippingGroupCtor = ClippingGroup;
}

export function createWebGPURendererBackend(
  canvas: HTMLCanvasElement,
  preferWebGPU = true,
  opts?: ThreeRendererBackendOptions,
): ThreeRendererBackendHandle {
  const hasWebGPU =
    preferWebGPU &&
    typeof navigator !== 'undefined' &&
    'gpu' in navigator &&
    Boolean((navigator as Navigator & {gpu?: unknown}).gpu);

  const hasBrowserCanvasContext =
    hasWebGPU || typeof WebGL2RenderingContext !== 'undefined';

  if (!hasBrowserCanvasContext) {
    const gl =
      typeof canvas?.getContext === 'function'
        ? canvas.getContext('webgl2') ?? canvas.getContext('webgl')
        : null;
    return {
      renderer: createHeadlessFallbackRenderer(canvas, gl),
      ready: Promise.resolve(),
      backendType: 'webgl2',
      isAsync: false,
      isWebGPURenderer: false,
    };
  }

  const isMobileUa =
    typeof navigator !== 'undefined' &&
    /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || '');
  const defaultAntialias =
    opts?.antialias !== undefined ? opts.antialias !== false : !isMobileUa;

  // tslint:disable-next-line:no-any WebGPURenderer from three/webgpu
  const makeRenderer = (forceWebGL: boolean, antialias = defaultAntialias): any => {
    const r = new WebGPURenderer({
      canvas,
      antialias,
      alpha: true,
      preserveDrawingBuffer: opts?.preserveDrawingBuffer === true,
      forceWebGL,
      powerPreference: 'high-performance',
    });
    applyShaderErrorChecking(r, opts?.checkShaderErrors);
    return r;
  };

  let renderer = makeRenderer(!hasWebGPU);
  const handle: ThreeRendererBackendHandle = {
    renderer,
    ready: Promise.resolve(),
    backendType: hasWebGPU ? 'webgpu' : 'webgl2',
    isAsync: true,
    isWebGPURenderer: true,
  };

  handle.ready = (async () => {
    try {
      if (typeof renderer.init === 'function') {
        await renderer.init();
      }
      const resolvedWebGPU = Boolean(renderer.backend?.isWebGPUBackend);
      handle.backendType = resolvedWebGPU ? 'webgpu' : 'webgl2';
      if (hasWebGPU && !resolvedWebGPU) {
        handle.fellBackFromWebGPU = true;
      }
    } catch (err) {
      if (hasWebGPU) {
        // Once `canvas.getContext('webgpu')` has locked the canvas, `getContext('webgl2')`
        // returns null on the same element; let the host swap in a fresh canvas.
        const canvasLocked = Boolean(
          renderer.backend?.context ||
            renderer.backend?.get?.(renderer.getCanvasTarget?.())?.context,
        );
        try {
          renderer.dispose?.();
        } catch {}
        if (canvasLocked) throw err;
        // Adapter unavailable / blocked before locking canvas: retry with WebGLBackend
        // and MSAA disabled (matching handleWebGPUDeviceLost recovery).
        renderer = makeRenderer(true, false);
        handle.renderer = renderer;
        if (typeof renderer.init === 'function') {
          await renderer.init();
        }
        handle.backendType = 'webgl2';
        handle.fellBackFromWebGPU = true;
        return;
      }
      throw err;
    }
  })();

  return handle;
}

export {
  applyShaderErrorChecking,
  createWebGPURendererBackend as createThreeRendererBackend,
  type ThreeRendererBackendOptions,
};
