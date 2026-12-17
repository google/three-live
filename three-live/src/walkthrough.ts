/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Optional lightweight first-person walkthrough navigation add-on
 * (`three-live/walkthrough`, `dist/three-live-walkthrough.min.js`).
 */

import {registerPlugin} from './plugin';
import {
  computeCameraPoseFromEye,
  DEFAULT_BATCHED_COLLISION_MAX_MESH_TRIS,
  DEFAULT_COLLISION_MAX_MESH_TRIS,
  extractWalkthroughBookmarks,
  findInteractiveTarget,
  parseCameraStart,
  parseLengthMeters,
  parseSpeedMps,
  raycastWalkthroughScene,
  WalkthroughController,
  walkthroughPlugin,
} from './plugins/walkthrough';

export type {
  WalkthroughAction,
  WalkthroughArrowKeysMode,
  WalkthroughBookmark,
  WalkthroughBookmarkInput,
  WalkthroughCollisionMode,
  WalkthroughHostElement,
  WalkthroughInteractKind,
  WalkthroughInteractTarget,
  WalkthroughKeyBindings,
  WalkthroughKeyBindingsInput,
  WalkthroughNavigationMode,
  WalkthroughPose,
  WalkthroughRayHit,
} from './plugins/walkthrough';

registerPlugin(walkthroughPlugin);

export {
  computeCameraPoseFromEye,
  DEFAULT_BATCHED_COLLISION_MAX_MESH_TRIS,
  DEFAULT_COLLISION_MAX_MESH_TRIS,
  extractWalkthroughBookmarks,
  findInteractiveTarget,
  parseCameraStart,
  parseLengthMeters,
  parseSpeedMps,
  raycastWalkthroughScene,
  WalkthroughController,
  walkthroughPlugin,
};
