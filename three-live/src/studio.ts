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
 * @fileoverview Portable Studio plugin bundle for `<three-live>`
 * (`three-live-studio.min.js`).
 *
 * Shadow maps, IBL/envmap, PBR materials, postprocessing, WebXR,
 * `KHR_materials_variants`, and `EXT_meshopt_compression` decoding are now
 * handled natively by `ThreeJsView` (`THREE.WebGLRenderer` / `WebGPURenderer` +
 * `GLTFLoader`). This bundle registers the portable scene/interaction plugins:
 * Hotspots, KHR_interactivity VM, LOD, and Section Caps.
 */

import {registerPlugin} from './plugin';
import {hotspotPlugin} from './plugins/hotspots';
import {
  getInteractivityVM,
  interactivityPlugin,
  InteractivityVM,
  parseSafeGltfPointer,
  sendInteractivityEvent,
} from './plugins/interactivity';
import {
  decimateGeometry,
  getLodController,
  installLodExtension,
  LOD,
  LodController,
  lodPlugin,
  parseLod,
  selectLodLevelIndex,
  type LodGroupState,
  type LodLevel,
  type LodOptions,
} from './plugins/lod';
import {
  DEFAULT_SECTION_CAP_COLOR,
  getSectionCapMesh,
  isSectionCapEligible,
  renderSectionCaps,
  sectionCapsPlugin,
} from './plugins/section-caps';

registerPlugin(hotspotPlugin);
registerPlugin(interactivityPlugin);
registerPlugin(lodPlugin);
registerPlugin(sectionCapsPlugin);

export {
  decimateGeometry,
  DEFAULT_SECTION_CAP_COLOR,
  getInteractivityVM,
  getLodController,
  getSectionCapMesh,
  hotspotPlugin,
  installLodExtension,
  interactivityPlugin,
  InteractivityVM,
  isSectionCapEligible,
  LOD,
  LodController,
  lodPlugin,
  parseLod,
  parseSafeGltfPointer,
  renderSectionCaps,
  sectionCapsPlugin,
  selectLodLevelIndex,
  sendInteractivityEvent,
  type LodGroupState,
  type LodLevel,
  type LodOptions,
};
