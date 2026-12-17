/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Parametric Landscape / Site & Vegetation domain kit bundle for
 * `<three-live>` and `<xr-live>` (`three-live-kit-landscape.min.js` /
 * `three-live/kits/landscape`).
 */

import {
  type DeckOptions,
  type DeckPostsOptions,
  type FenceGradeMode,
  type FenceOptions,
  type FenceOrientation,
  type FencePostSide,
  type FenceStyle,
  type GateGroupOptions,
  type GateLatchStyle,
  type GateOptions,
  installLandscapeKit,
  type LandscapeDetail,
  landscapeKitPlugin,
  MAX_LAND_BOARDS,
  MAX_LAND_BRANCHES,
  MAX_LAND_INSTANCES,
  MAX_LAND_POINTS,
  MAX_LAND_SEGMENTS,
  MAX_LAND_TRIANGLES,
  type PathOptions,
  type PlantKind,
  type PlantOptions,
  type PlantPatchMaterials,
  type PlantPatchOptions,
  type RetainingWallOptions,
  type TerrainGroupOptions,
  type TerrainOptions,
  type TerrainRadialSkirtOptions,
  type TreeClearZone,
  type TreeCrownOptions,
  type TreeHabit,
  type TreeLimbSpec,
  type TreeMaterials,
  type TreeOptions,
  type TreePruneBounds,
} from './kits/landscape';
import {registerPlugin} from './plugin';

registerPlugin(landscapeKitPlugin);

export {
  installLandscapeKit,
  landscapeKitPlugin,
  MAX_LAND_BOARDS,
  MAX_LAND_BRANCHES,
  MAX_LAND_INSTANCES,
  MAX_LAND_POINTS,
  MAX_LAND_SEGMENTS,
  MAX_LAND_TRIANGLES,
  type DeckOptions,
  type DeckPostsOptions,
  type FenceGradeMode,
  type FenceOptions,
  type FenceOrientation,
  type FencePostSide,
  type FenceStyle,
  type GateGroupOptions,
  type GateLatchStyle,
  type GateOptions,
  type LandscapeDetail,
  type PathOptions,
  type PlantKind,
  type PlantOptions,
  type PlantPatchMaterials,
  type PlantPatchOptions,
  type RetainingWallOptions,
  type TerrainGroupOptions,
  type TerrainOptions,
  type TerrainRadialSkirtOptions,
  type TreeClearZone,
  type TreeCrownOptions,
  type TreeHabit,
  type TreeLimbSpec,
  type TreeMaterials,
  type TreeOptions,
  type TreePruneBounds,
};
