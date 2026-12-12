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
 * @fileoverview Official GLSL-minified Three.js web barrel for OSS bundles,
 * adding a tree-shakeable `LightShadow` re-export so `three-sandbox-wrappers`
 * works identically without pulling raw unminified `three/src/*.glsl.js` chunks.
 */

// @ts-ignore Resolved via scripts/build.js alias to node_modules/three/build/three.module.js
import {DirectionalLight} from 'three-module-entry';
// @ts-ignore Resolved via scripts/build.js alias to node_modules/three/build/three.module.js
export * from 'three-module-entry';

export const LightShadow = /*#__PURE__*/ (() =>
  Object.getPrototypeOf(
    Object.getPrototypeOf(new DirectionalLight().shadow),
  ).constructor)();
