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
import {
  BoundRecording,
  extractEmbeddedRecordingFromGlb,
  extractEmbeddedRecordingFromGltfBin,
  MAX_RECORDING_BYTES,
  MAX_SAFE_TIME_NS,
  ReplayClock,
  RobotRecording,
  slerpShortestArc,
  TLREC_SCHEMA_VERSION,
  TLREC_VERSION,
} from './plugins/robotics-replay';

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
  SceneObjectNode,
  SolveResult,
  Vec3,
  WorldTrs,
} from './plugins/robotics-fk';
export type {
  BoundRecordingMetadata,
  DecodedBasePoseTrack,
  DecodedJointTrack,
  DecodedObjectTrack,
  DecodedTimeTable,
  ObjectTrackFrame,
  RecordingExtraMetadata,
  ReplayOverallStatus,
  ReplaySampleResult,
  TimelineGap,
  TimelineGapKind,
  TrackInterpolation,
  TrackStatus,
} from './plugins/robotics-replay';
export type {
  RobotFramePoseResult,
  RobotFrameState,
  RobotJointState,
  RobotLinkSelection,
  RobotRecordingSource,
  RobotReplayState,
  RoboticsHostElement,
  RoboticsUiPosition,
} from './plugins/robotics';

registerPlugin(roboticsPlugin);

export {
  BoundRecording,
  extractEmbeddedRecordingFromGlb,
  extractEmbeddedRecordingFromGltfBin,
  extractGltfFromBytes,
  hasRoboticsMetadata,
  MAX_RECORDING_BYTES,
  MAX_SAFE_TIME_NS,
  parseRoboticsUiOptions,
  ReplayClock,
  ROBOTICS_SCHEMA_VERSION,
  RoboticsController,
  RobotModel,
  RobotRecording,
  roboticsPlugin,
  slerpShortestArc,
  TLREC_SCHEMA_VERSION,
  TLREC_VERSION,
};
