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
 * @fileoverview Standalone `three-view.js` / `three-view.cjs` entrypoint:
 * `ThreeJsView` with the `KHR_animation_pointer` runtime and `MOZ_lightmap` /
 * nearest-N local shadow-light hosts installed, preserving the full renderer
 * behavior for direct `ThreeJsView` users. (The lean `three-live-viewer`
 * bundle leaves both to the opt-in `three-live/animation` and
 * `three-live/lighting` plugins.)
 */

import {installAnimationPointer} from './khr-animation-pointer';
import {installLightmapShadows} from './lightmap-shadows';

installAnimationPointer();
installLightmapShadows();

export * from './three-js-view';
export {
  applyLightMapMoodToMaterials,
  createMozLightmapGltfPlugin,
  getLightMapMoodRecord,
  selectNearestShadowLights,
  setLightMapMoodRecord,
  type LocalShadowLightCandidate,
} from './lightmap-shadows';
