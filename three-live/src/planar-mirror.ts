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
 * @fileoverview Standalone `PlanarMirrorController` wrapper that binds the
 * zero-`three` implementation in `./planar-mirror-core` to the local `three`
 * package. Opt-in browser plugins (`./mirrors`) import `./planar-mirror-core`
 * directly and receive `THREE` from `ThreeJsView` via `getSharedRegistry()` so
 * `three-live-mirrors.min.js` bundles zero Three.js code.
 */

import {
  Color,
  FrontSide,
  HalfFloatType,
  LinearFilter,
  LinearMipmapLinearFilter,
  Matrix4,
  PerspectiveCamera,
  Raycaster,
  ShaderMaterial,
  UnsignedByteType,
  Vector3,
  WebGLRenderTarget,
} from 'three';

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
  type PlanarMirrorRenderOptions,
  type PlanarMirrorRendererCaps,
  type PlanarMirrorThreeDeps,
  type ReflectedCameraPose,
  resolvePlanarMirrorRendererCaps,
} from './planar-mirror-core';

const THREE_DEPS: PlanarMirrorThreeDeps = {
  Color,
  FrontSide,
  HalfFloatType,
  LinearFilter,
  LinearMipmapLinearFilter,
  Matrix4,
  PerspectiveCamera,
  Raycaster,
  ShaderMaterial,
  UnsignedByteType,
  Vector3,
  WebGLRenderTarget,
};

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
  type PlanarMirrorRenderOptions,
  type PlanarMirrorRendererCaps,
  type PlanarMirrorThreeDeps,
  type ReflectedCameraPose,
  resolvePlanarMirrorRendererCaps,
};

/**
 * Manages opt-in off-axis planar reflection mirrors for `ThreeJsView`.
 * Completely dormant (zero GPU allocations, zero work) unless at least one
 * loaded mesh carries `userData.xr.planarMirror`.
 */
export class PlanarMirrorController extends PlanarMirrorControllerCore {
  constructor(config?: PlanarMirrorControllerConfig) {
    super(THREE_DEPS, config);
  }
}
