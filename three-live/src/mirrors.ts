/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Opt-in real-time planar reflection mirrors plugin
 * (`three-live/mirrors`, `dist/three-live-mirrors.min.js`).
 *
 * Installs `PlanarMirrorControllerCore` onto `getSharedRegistry()` so
 * `ThreeJsView` renders off-axis planar reflections for meshes tagged with
 * `userData.xr.planarMirror` without bundling Three.js (~8 KB gz). Included
 * automatically in `three-live`, `three-live-full`, and `three-live-webgpu`;
 * opt-in alongside the lean `three-live-viewer` bundle (which otherwise falls
 * back seamlessly to PMREM environment reflections).
 */

import {
  applyObliqueClipPlane,
  buildPlanarReflectionMatrix,
  computeDepth2ReflectedCameraTransform,
  computeDepth2SiblingKooimaCamera,
  computeKooimaMirrorCamera,
  computeMirrorRenderTargetSize,
  computeReflectedCameraTransform,
  DEFAULT_MAX_INACTIVE_MIRROR_FRAMES,
  estimateMirrorRenderTargetBytes,
  evaluatePlanarMirrorGate,
  halveMirrorRenderTargetSize,
  isQuadVisibleInMirrorFrustum,
  type KooimaMirrorCameraResult,
  type KooimaMirrorQuad,
  MAX_PLANAR_MIRRORS_PER_SCENE,
  MAX_PLANAR_MIRROR_VRAM_BYTES,
  type PlanarMirrorControllerConfig,
  PlanarMirrorControllerCore,
  type PlanarMirrorFallbackReason,
  type PlanarMirrorGateResult,
  type PlanarMirrorOcclusionStats,
  type PlanarMirrorRendererCaps,
  type PlanarMirrorThreeDeps,
  type ReflectedCameraPose,
  resolvePlanarMirrorRendererCaps,
} from './planar-mirror-core';
import {getSharedRegistry, wakeLiveViewers} from './plugin';

/**
 * Registers the `PlanarMirrorController` factory on the shared cross-bundle
 * registry (idempotent).
 */
export function installPlanarMirrors(): void {
  const reg = getSharedRegistry();
  if (!reg.createPlanarMirrorController) {
    reg.createPlanarMirrorController = (threeDeps, config) =>
      new PlanarMirrorControllerCore(
        threeDeps as PlanarMirrorThreeDeps,
        config as PlanarMirrorControllerConfig | undefined,
      );
    wakeLiveViewers();
  }
}

installPlanarMirrors();

export {
  applyObliqueClipPlane,
  buildPlanarReflectionMatrix,
  computeDepth2ReflectedCameraTransform,
  computeDepth2SiblingKooimaCamera,
  computeKooimaMirrorCamera,
  computeMirrorRenderTargetSize,
  computeReflectedCameraTransform,
  DEFAULT_MAX_INACTIVE_MIRROR_FRAMES,
  estimateMirrorRenderTargetBytes,
  evaluatePlanarMirrorGate,
  halveMirrorRenderTargetSize,
  isQuadVisibleInMirrorFrustum,
  type KooimaMirrorCameraResult,
  type KooimaMirrorQuad,
  MAX_PLANAR_MIRRORS_PER_SCENE,
  MAX_PLANAR_MIRROR_VRAM_BYTES,
  type PlanarMirrorControllerConfig,
  PlanarMirrorControllerCore,
  type PlanarMirrorFallbackReason,
  type PlanarMirrorGateResult,
  type PlanarMirrorOcclusionStats,
  type PlanarMirrorRendererCaps,
  type PlanarMirrorThreeDeps,
  type ReflectedCameraPose,
  resolvePlanarMirrorRendererCaps,
};
