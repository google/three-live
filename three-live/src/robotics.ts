/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Optional articulated robotics viewer add-on (`three-live/robotics`,
 * `dist/three-live-robotics.min.js`). Zero bytes added to core `<three-live>` bundles.
 */

import {registerPlugin} from './plugin';
import {
  parseRoboticsUiOptions,
  RoboticsController,
  roboticsPlugin,
} from './plugins/robotics';
import {
  extractGltfFromBytes,
  hasRoboticsMetadata,
  ROBOTICS_SCHEMA_VERSION,
  RobotModel,
} from './plugins/robotics-fk';

export type {
  JointKind,
  LocalTrs,
  MimicSpec,
  MovableNodeMeta,
  Quat,
  RobotFrameMeta,
  RobotJointMeta,
  RobotLinkMeta,
  RobotMetadata,
  RobotRootMeta,
  SolveResult,
  Vec3,
  WorldTrs,
} from './plugins/robotics-fk';
export type {
  RobotFramePoseResult,
  RobotFrameState,
  RobotJointState,
  RobotLinkSelection,
  RoboticsHostElement,
  RoboticsUiPosition,
} from './plugins/robotics';

registerPlugin(roboticsPlugin);

export {
  extractGltfFromBytes,
  hasRoboticsMetadata,
  parseRoboticsUiOptions,
  ROBOTICS_SCHEMA_VERSION,
  RoboticsController,
  RobotModel,
  roboticsPlugin,
};
