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
  WalkthroughBookmark,
  WalkthroughCollisionMode,
  WalkthroughHostElement,
  WalkthroughInteractKind,
  WalkthroughInteractTarget,
  WalkthroughNavigationMode,
  WalkthroughPose,
  WalkthroughRayHit,
} from './plugins/walkthrough';

registerPlugin(walkthroughPlugin);

export {
  computeCameraPoseFromEye,
  extractWalkthroughBookmarks,
  findInteractiveTarget,
  parseCameraStart,
  parseLengthMeters,
  parseSpeedMps,
  raycastWalkthroughScene,
  WalkthroughController,
  walkthroughPlugin,
};
