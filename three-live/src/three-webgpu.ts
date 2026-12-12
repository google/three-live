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
 * @fileoverview Official `three/webgpu` barrel for `three-live-webgpu.min.js`.
 *
 * Re-exports `three/build/three.webgpu.js` (including WebGPU-compatible
 * `PMREMGenerator`, `RenderTarget`, `PostProcessing`, `NodeMaterial`s, and
 * `WebGPURenderer`) alongside compatibility aliases (`WebGLRenderer`,
 * `LightShadow`) so `ThreeJsView` compiles cleanly against `three/webgpu`
 * without pulling in a duplicate `three.module.js` bundle.
 */

// @ts-ignore Resolved via scripts/build.js alias to node_modules/three/build/three.webgpu.js
import {DirectionalLight, RenderTarget, WebGPURenderer} from 'three-webgpu-entry';
// @ts-ignore Resolved via scripts/build.js alias to node_modules/three/build/three.webgpu.js
export * from 'three-webgpu-entry';

export {RenderTarget as WebGLRenderTarget, WebGPURenderer as WebGLRenderer};

export const LightShadow = /*#__PURE__*/ (() =>
  Object.getPrototypeOf(
    Object.getPrototypeOf(new DirectionalLight().shadow),
  ).constructor)();
