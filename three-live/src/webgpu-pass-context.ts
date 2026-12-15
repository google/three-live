/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Extracts `WebGPURenderer`'s shared `GPUDevice`, canvas
 * color/MSAA target, and scene depth buffer attachment so WebGPU plugins
 * (such as `three-live-splat-webgpu`) can draw directly into the active WebGPU
 * framebuffer with hardware depth testing and zero CPU readback.
 *
 * Kept outside `ThreeJsView` so the WebGL2-only `three-live-viewer` bundle
 * carries zero WebGPU pass-context code. Installed automatically by
 * `three-live/webgpu` and `three-live/splat-webgpu`.
 */

import {getSharedRegistry} from './plugin';

export interface WebGPUScenePassContextResult {
  device: unknown;
  colorView: unknown;
  resolveTarget?: unknown;
  colorFormat: string;
  depthView: unknown | null;
  depthFormat: string | null;
  hasStencil: boolean;
  sampleCount: number;
  webgpuDepthNDC: boolean;
  onPresent?: () => void;
}

/**
 * Extracts the active WebGPU pass context from a `ThreeJsView` instance.
 * Returns `null` on `WebGLRenderer`, `WebGLBackend` fallback, or before
 * `backendReady` resolves.
 */
export function extractWebGPUScenePassContext(
  // tslint:disable-next-line:no-any
  viewer: any,
): WebGPUScenePassContextResult | null {
  if (
    !viewer ||
    viewer.backendType !== 'webgpu' ||
    !viewer.backendReady ||
    viewer.destroyed
  ) {
    return null;
  }
  // tslint:disable-next-line:no-any Three.js WebGPUBackend internals
  const anyR = viewer.renderer as any;
  const backend = anyR?.backend;
  if (!backend?.isWebGPUBackend || !backend.device || !backend.context) {
    return null;
  }
  try {
    const renderCam =
      viewer.cameraProjection === 'orthographic' && viewer.orthoCamera
        ? viewer.orthoCamera
        : viewer.camera;
    const webgpuDepthNDC =
      // tslint:disable-next-line:no-any
      (renderCam as any)?.coordinateSystem === 2001 ||
      anyR.coordinateSystem === 2001;

    const fbt = anyR._getFrameBufferTarget?.() ?? null;
    if (fbt?.texture) {
      const texData = backend.get?.(fbt.texture);
      const fbtDepthObj =
        fbt.depthTexture ??
        anyR._textures?.get?.(fbt)?.depthTexture ??
        null;
      const fbtDepthData = fbtDepthObj ? backend.get?.(fbtDepthObj) : null;
      const fbtDepthTex =
        fbtDepthData?.msaaTextures?.[0] ??
        fbtDepthData?.msaaTexture ??
        fbtDepthData?.texture ??
        null;
      if (texData?.texture) {
        const msaaTex = texData.msaaTexture ?? null;
        const sampleCount = msaaTex ? Number(msaaTex.sampleCount) || 4 : 1;
        const colorView = msaaTex
          ? msaaTex.createView()
          : texData.texture.createView();
        const resolveTarget = msaaTex
          ? texData.texture.createView()
          : undefined;
        const colorFormat: string =
          (msaaTex ? msaaTex.format : texData.texture.format) || 'rgba16float';
        let depthView: unknown | null = null;
        let depthFormat: string | null = null;
        if (
          fbtDepthTex &&
          (Number(fbtDepthTex.sampleCount) || 1) === sampleCount
        ) {
          depthView = fbtDepthTex.createView();
          depthFormat = fbtDepthTex.format || 'depth24plus';
        } else {
          const descs = backend.get?.(fbt)?.descriptors;
          if (descs && typeof descs === 'object') {
            for (const k of Object.keys(descs)) {
              const dView = descs[k]?.depthStencilAttachment?.view;
              if (dView) {
                depthView = dView;
                depthFormat =
                  fbtDepthTex?.format ||
                  (fbt.stencilBuffer ? 'depth24plus-stencil8' : 'depth24plus');
                break;
              }
            }
          }
        }
        return {
          device: backend.device,
          colorView,
          resolveTarget,
          colorFormat,
          depthView,
          depthFormat,
          hasStencil: Boolean(depthFormat && depthFormat.includes('stencil')),
          sampleCount,
          webgpuDepthNDC,
          onPresent:
            typeof anyR._renderOutput === 'function'
              ? () => {
                  anyR.setRenderTarget?.(null);
                  anyR._renderOutput(fbt);
                }
              : undefined,
        };
      }
    }

    const currentTex = backend.context.getCurrentTexture();
    if (!currentTex) return null;
    const canvasTarget = anyR.getCanvasTarget?.();
    const msaaColorTex = canvasTarget?.colorTexture
      ? backend.get?.(canvasTarget.colorTexture)?.texture
      : null;
    const depthTex = canvasTarget?.depthTexture
      ? backend.get?.(canvasTarget.depthTexture)?.texture
      : null;

    let colorView: unknown;
    let resolveTarget: unknown;
    let colorFormat: string = currentTex.format || 'bgra8unorm';
    let sampleCount = 1;

    if (msaaColorTex && (Number(msaaColorTex.sampleCount) || 1) > 1) {
      colorView = msaaColorTex.createView();
      resolveTarget = currentTex.createView();
      colorFormat = msaaColorTex.format || colorFormat;
      sampleCount = Number(msaaColorTex.sampleCount) || 4;
    } else {
      colorView = currentTex.createView();
    }

    let depthView: unknown | null = null;
    let depthFormat: string | null = null;
    if (depthTex && (Number(depthTex.sampleCount) || 1) === sampleCount) {
      depthView = depthTex.createView();
      depthFormat = depthTex.format || 'depth24plus';
    }
    return {
      device: backend.device,
      colorView,
      resolveTarget,
      colorFormat,
      depthView,
      depthFormat,
      hasStencil: Boolean(depthFormat && depthFormat.includes('stencil')),
      sampleCount,
      webgpuDepthNDC,
    };
  } catch {
    return null;
  }
}

export function installWebGPUPassContext(): void {
  const reg = getSharedRegistry();
  if (!reg.getWebGPUScenePassContext) {
    reg.getWebGPUScenePassContext = extractWebGPUScenePassContext;
  }
}
