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
 * @fileoverview Standalone Three.js wrapper around
 * {@link ThreePostProcessingControllerCore} preserving `new
 * ThreePostProcessingController()` and all pure helper exports for direct
 * callers and tests.
 */

import {
  AddEquation,
  BackSide,
  ClampToEdgeWrapping,
  CustomBlending,
  FramebufferTexture,
  InstancedMesh,
  LessEqualDepth,
  LinearFilter,
  Mesh,
  NoBlending,
  NoColorSpace,
  OneFactor,
  OneMinusSrcAlphaFactor,
  OrthographicCamera,
  PlaneGeometry,
  Scene,
  ShaderMaterial,
  SkinnedMesh,
  Vector2,
  Vector4,
  WebGLRenderTarget,
} from 'three';
import {
  computeOutlineClipOffset,
  evaluateKawaseBloom,
  isHostOutlineStagingMesh,
  parseHexRgb,
  parseHostOutlineAttribute,
  type PostProcessingThreeDeps,
  type PostProcessingViewerLike,
  resolveMeshOutline,
  resolveViewerBloom,
  ThreePostProcessingControllerCore,
} from './postprocessing-core';

const THREE_DEPS: PostProcessingThreeDeps = {
  AddEquation,
  BackSide,
  ClampToEdgeWrapping,
  CustomBlending,
  FramebufferTexture,
  InstancedMesh,
  LessEqualDepth,
  LinearFilter,
  Mesh,
  NoBlending,
  NoColorSpace,
  OneFactor,
  OneMinusSrcAlphaFactor,
  OrthographicCamera,
  PlaneGeometry,
  Scene,
  ShaderMaterial,
  SkinnedMesh,
  Vector2,
  Vector4,
  WebGLRenderTarget,
};

/**
 * Manages isolated silhouette outlines and lazy Dual-Kawase bloom targets for a
 * `ThreeJsView` instance. Allocates zero GPU resources until an outline or
 * bloom effect is actually active.
 */
export class ThreePostProcessingController extends ThreePostProcessingControllerCore {
  constructor() {
    super(THREE_DEPS);
  }
}

export {
  computeOutlineClipOffset,
  evaluateKawaseBloom,
  isHostOutlineStagingMesh,
  parseHexRgb,
  parseHostOutlineAttribute,
  type PostProcessingThreeDeps,
  type PostProcessingViewerLike,
  resolveMeshOutline,
  resolveViewerBloom,
  ThreePostProcessingControllerCore,
};
