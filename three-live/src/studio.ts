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
 * Shadow maps, IBL/envmap, PBR materials, and postprocessing are now handled
 * natively by `ThreeJsView` (`THREE.WebGPURenderer` / `WebGLRenderer`).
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
  applyMeshoptFilter,
  decodeMeshoptBuffer,
  decodeMeshoptGLB,
  encodeMeshoptBuffer,
  meshoptDecoder,
  meshoptPlugin,
  type MeshoptFilter,
  type MeshoptMode,
} from './plugins/meshopt';
import {
  DEFAULT_SECTION_CAP_COLOR,
  getSectionCapMesh,
  isSectionCapEligible,
  renderSectionCaps,
  sectionCapsPlugin,
} from './plugins/section-caps';
import {
  extractMaterialVariants,
  extractPrimitiveVariantMappings,
  selectMaterialVariant,
  variantsPlugin,
  type VariantMapping,
} from './plugins/variants';

registerPlugin(hotspotPlugin);
registerPlugin(variantsPlugin);
registerPlugin(meshoptPlugin);
registerPlugin(interactivityPlugin);
registerPlugin(lodPlugin);
registerPlugin(sectionCapsPlugin);

export {
  applyMeshoptFilter,
  decimateGeometry,
  decodeMeshoptBuffer,
  decodeMeshoptGLB,
  DEFAULT_SECTION_CAP_COLOR,
  encodeMeshoptBuffer,
  extractMaterialVariants,
  extractPrimitiveVariantMappings,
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
  meshoptDecoder,
  meshoptPlugin,
  parseLod,
  parseSafeGltfPointer,
  renderSectionCaps,
  sectionCapsPlugin,
  selectLodLevelIndex,
  selectMaterialVariant,
  sendInteractivityEvent,
  variantsPlugin,
  type LodGroupState,
  type LodLevel,
  type LodOptions,
  type MeshoptFilter,
  type MeshoptMode,
  type VariantMapping,
};
