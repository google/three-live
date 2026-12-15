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
  computeKooimaMirrorCamera,
  computeReflectedCameraTransform,
  evaluatePlanarMirrorGate,
  type KooimaMirrorCameraResult,
  type KooimaMirrorQuad,
  MAX_PLANAR_MIRRORS_PER_SCENE,
  PlanarMirrorControllerCore,
  type PlanarMirrorFallbackReason,
  type PlanarMirrorGateResult,
  type PlanarMirrorThreeDeps,
  type ReflectedCameraPose,
} from './planar-mirror-core';
import {getSharedRegistry, wakeLiveViewers} from './plugin';

/**
 * Registers the `PlanarMirrorController` factory on the shared cross-bundle
 * registry (idempotent).
 */
export function installPlanarMirrors(): void {
  const reg = getSharedRegistry();
  if (!reg.createPlanarMirrorController) {
    reg.createPlanarMirrorController = (threeDeps) =>
      new PlanarMirrorControllerCore(threeDeps as PlanarMirrorThreeDeps);
    wakeLiveViewers();
  }
}

installPlanarMirrors();

export {
  applyObliqueClipPlane,
  buildPlanarReflectionMatrix,
  computeKooimaMirrorCamera,
  computeReflectedCameraTransform,
  evaluatePlanarMirrorGate,
  type KooimaMirrorCameraResult,
  type KooimaMirrorQuad,
  MAX_PLANAR_MIRRORS_PER_SCENE,
  PlanarMirrorControllerCore,
  type PlanarMirrorFallbackReason,
  type PlanarMirrorGateResult,
  type PlanarMirrorThreeDeps,
  type ReflectedCameraPose,
};
