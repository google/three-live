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
 * @fileoverview Default Three.js renderer backend (`THREE.WebGLRenderer`).
 *
 * Used by Google3 Blaze builds targeting vetted `//third_party/javascript/threejs/r161`
 * (and as a fallback wherever WebGPU is disabled). OSS builds targeting
 * `three@0.171+` alias this module to `three-renderer-backend-webgpu.ts`, which
 * instantiates `WebGPURenderer` (with automatic WebGL2 fallback).
 */

import type * as THREE from 'three';
import {
  Color as _T_Color,
  NoToneMapping as _T_NoToneMapping,
  PCFShadowMap as _T_PCFShadowMap,
  SRGBColorSpace as _T_SRGBColorSpace,
  WebGLRenderer as _T_WebGLRenderer,
} from 'three';
const THREE = {
  Color: _T_Color,
  NoToneMapping: _T_NoToneMapping,
  PCFShadowMap: _T_PCFShadowMap,
  SRGBColorSpace: _T_SRGBColorSpace,
  WebGLRenderer: _T_WebGLRenderer,
};

export interface ThreeRendererBackendHandle {
  // tslint:disable-next-line:no-any
  renderer: THREE.WebGLRenderer & {
    init?: () => Promise<void>;
    isWebGPURenderer?: boolean;
    // tslint:disable-next-line:no-any
    backend?: {isWebGPUBackend?: boolean; device?: any};
  };
  ready: Promise<void>;
  backendType: 'webgl2' | 'webgpu';
  /** True when `renderer.init()` must resolve before first render / PMREM bake. */
  isAsync?: boolean;
  /** True when backed by Three.js `WebGPURenderer` (even on its WebGLBackend fallback). */
  isWebGPURenderer?: boolean;
  /** True when WebGPU was requested and present, but initialization fell back to `WebGLBackend`. */
  fellBackFromWebGPU?: boolean;
}

export interface ThreeRendererBackendOptions {
  /** Enable default-framebuffer MSAA (defaults to `true`). */
  antialias?: boolean;
  preserveDrawingBuffer?: boolean;
  /**
   * Enable Three.js per-shader compile/link `getShaderParameter` error checks.
   * Defaults to `false` to avoid synchronous GPU pipeline stalls during first render;
   * pass `true` when debugging custom shaders.
   */
  checkShaderErrors?: boolean;
}

/**
 * Applies `renderer.debug.checkShaderErrors` (default `false`) while tolerating
 * headless mocks and frozen/read-only `debug` objects.
 */
export function applyShaderErrorChecking(
  // tslint:disable-next-line:no-any Three.js WebGL/WebGPU renderer or mock.
  renderer: any,
  enabled = false,
): void {
  try {
    const dbg = renderer?.debug;
    if (dbg && typeof dbg === 'object') {
      dbg.checkShaderErrors = enabled === true;
    }
  } catch {
    // Ignore frozen or read-only debug properties on custom/mock renderers.
  }
}

export type ThreeRendererBackendFactory = (
  canvas: HTMLCanvasElement,
  preferWebGPU?: boolean,
  opts?: ThreeRendererBackendOptions,
) => ThreeRendererBackendHandle;

export function createHeadlessFallbackRenderer(
  canvas: HTMLCanvasElement,
  // tslint:disable-next-line:no-any Mock WebGL context in headless tests.
  gl: any,
  // tslint:disable-next-line:no-any
): THREE.WebGLRenderer & {init?: () => Promise<void>} {
  let pixelRatio = 1;
  let clearAlpha = 0;
  const clearColor = new THREE.Color(0, 0, 0);
  // tslint:disable-next-line:no-any
  const stub: any = {
    domElement: canvas,
    coordinateSystem: 2000, // THREE.WebGLCoordinateSystem
    outputColorSpace: THREE.SRGBColorSpace,
    toneMapping: THREE.NoToneMapping,
    toneMappingExposure: 1,
    localClippingEnabled: false,
    autoClear: true,
    shadowMap: {
      enabled: false,
      type: THREE.PCFShadowMap,
      autoUpdate: false,
      needsUpdate: false,
    },
    xr: {enabled: false},
    getContext: () => gl,
    getActiveCubeFace: () => 0,
    getActiveMipmapLevel: () => 0,
    getPixelRatio: () => pixelRatio,
    setPixelRatio: (pr: number) => {
      pixelRatio = pr || 1;
    },
    setSize: (w: number, h: number) => {
      if (canvas) {
        canvas.width = Math.max(1, Math.round(w * pixelRatio));
        canvas.height = Math.max(1, Math.round(h * pixelRatio));
      }
    },
    getClearColor: (target: THREE.Color) => target.copy(clearColor),
    getClearAlpha: () => clearAlpha,
    setClearColor: (color: THREE.Color | number, alpha = 1) => {
      if (color instanceof THREE.Color) {
        clearColor.copy(color);
      } else {
        clearColor.set(color);
      }
      clearAlpha = alpha;
      gl?.clearColor?.(clearColor.r, clearColor.g, clearColor.b, clearAlpha);
    },
    clear: () => {
      if (gl?.clear) {
        gl.clear((gl.COLOR_BUFFER_BIT ?? 16384) | (gl.DEPTH_BUFFER_BIT ?? 256));
      }
    },
    setViewport: (x: number, y: number, w: number, h: number) => {
      gl?.viewport?.(
        Math.round(x * pixelRatio),
        Math.round(y * pixelRatio),
        Math.round(w * pixelRatio),
        Math.round(h * pixelRatio),
      );
    },
    setScissor: () => {},
    setScissorTest: () => {},
    resetState: () => {},
    render: () => {
      if (stub.autoClear && gl?.clear) {
        gl.clearColor?.(clearColor.r, clearColor.g, clearColor.b, clearAlpha);
        gl.clear((gl.COLOR_BUFFER_BIT ?? 16384) | (gl.DEPTH_BUFFER_BIT ?? 256));
      }
    },
    dispose: () => {},
    getRenderTarget: () => null,
    setRenderTarget: () => {},
    readRenderTargetPixels: () => {},
  };
  return stub;
}

export function createThreeRendererBackend(
  canvas: HTMLCanvasElement,
  _preferWebGPU = false,
  opts?: ThreeRendererBackendOptions,
): ThreeRendererBackendHandle {
  // In headless Node environments (no browser WebGL2RenderingContext), use the
  // lightweight fallback directly without creating a half-initialized renderer.
  if (typeof WebGL2RenderingContext === 'undefined') {
    const gl =
      typeof canvas?.getContext === 'function'
        ? canvas.getContext('webgl2') ?? canvas.getContext('webgl')
        : null;
    return {
      renderer: createHeadlessFallbackRenderer(canvas, gl),
      ready: Promise.resolve(),
      backendType: 'webgl2',
    };
  }
  try {
    const renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: opts?.antialias !== false,
      alpha: true,
      preserveDrawingBuffer: opts?.preserveDrawingBuffer === true,
      powerPreference: 'high-performance',
    });
    applyShaderErrorChecking(renderer, opts?.checkShaderErrors);
    return {
      renderer,
      ready: Promise.resolve(),
      backendType: 'webgl2',
    };
  } catch (err) {
    const gl =
      typeof canvas?.getContext === 'function'
        ? canvas.getContext('webgl2') ?? canvas.getContext('webgl')
        : null;
    if (!(gl instanceof WebGL2RenderingContext)) {
      return {
        renderer: createHeadlessFallbackRenderer(canvas, gl),
        ready: Promise.resolve(),
        backendType: 'webgl2',
      };
    }
    throw err;
  }
}
