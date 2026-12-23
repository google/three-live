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
 * `ThreeJsView` with the `KHR_animation_pointer` runtime, `MOZ_lightmap` /
 * nearest-N local shadow-light hosts, the local light pool, `onMeshHover`
 * dispatch, and deferred procedural hydration glue installed, preserving the
 * full renderer behavior for direct `ThreeJsView` users. (The lean
 * `three-live-viewer` bundle leaves these to the opt-in `three-live/animation`,
 * `three-live/lighting`, `three-live/interactivity`, and
 * `three-live/procedural` plugins.)
 */

import {AdaptiveQualityController, installAdaptiveQuality} from './adaptive-quality';
import {installExtraModel} from './extra-model';
import {installAnimationPointer} from './khr-animation-pointer';
import {installLightmapShadows} from './lightmap-shadows';
import {installLocalLightPool} from './local-light-pool';
import {installMeshHover} from './mesh-hover';
import {installProceduralView} from './procedural-view';
import {installResourceCache} from './resource-lru-cache';
import {installSectionPlane} from './section-plane';

installAnimationPointer();
installLightmapShadows();
installLocalLightPool();
installMeshHover();
installProceduralView();
installResourceCache();
installAdaptiveQuality();
installExtraModel();
installSectionPlane();

export * from './three-js-view';
export {AdaptiveQualityController};
export {
  applyLightMapMoodToMaterials,
  createMozLightmapGltfPlugin,
  getLightMapMoodRecord,
  selectNearestShadowLights,
  setLightMapMoodRecord,
  type LocalShadowLightCandidate,
} from './lightmap-shadows';
