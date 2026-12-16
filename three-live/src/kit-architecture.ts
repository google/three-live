/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Parametric Architecture / AEC domain kit bundle for `<three-live>`
 * and `<xr-live>` (`three-live-kit-architecture.min.js` / `three-live/kits/architecture`).
 */

import {registerPlugin} from './plugin';
import {
  architectureKitPlugin,
  type ArchwayOptions,
  type CeilingCutout,
  type ColumnOptions,
  type DoorGroupOptions,
  type DoorHandleStyle,
  type DoorOperation,
  type DoorOptions,
  type DoorStyle,
  type ElevatorGroupOptions,
  installArchitectureKit,
  MAX_ARCH_OPENINGS,
  MAX_ARCH_PICKETS,
  MAX_ARCH_SEGMENTS,
  MAX_ARCH_STEPS,
  MAX_ARCH_WALLS,
  type RailingOptions,
  type RecessedCoveOptions,
  type RecessedLinearChannelOptions,
  type RoofOptions,
  type RoofStyle,
  type SlabOpeningSpec,
  type SlabOptions,
  type StaircaseOptions,
  type StairCodeSpec,
  type StairFlightSpec,
  type StairFrame,
  type WallNetworkOptions,
  type WallOpeningMeta,
  type WallOpeningSpec,
  type WallOptions,
  type WallSegmentSpec,
  type WindowGroupOptions,
  type WindowOptions,
  type WindowSashInfo,
  type WindowStyle,
} from './kits/architecture';

registerPlugin(architectureKitPlugin);

export {
  architectureKitPlugin,
  installArchitectureKit,
  MAX_ARCH_OPENINGS,
  MAX_ARCH_PICKETS,
  MAX_ARCH_SEGMENTS,
  MAX_ARCH_STEPS,
  MAX_ARCH_WALLS,
  type ArchwayOptions,
  type CeilingCutout,
  type ColumnOptions,
  type DoorGroupOptions,
  type DoorHandleStyle,
  type DoorOperation,
  type DoorOptions,
  type DoorStyle,
  type ElevatorGroupOptions,
  type RailingOptions,
  type RecessedCoveOptions,
  type RecessedLinearChannelOptions,
  type RoofOptions,
  type RoofStyle,
  type SlabOpeningSpec,
  type SlabOptions,
  type StaircaseOptions,
  type StairCodeSpec,
  type StairFlightSpec,
  type StairFrame,
  type WallNetworkOptions,
  type WallOpeningMeta,
  type WallOpeningSpec,
  type WallOptions,
  type WallSegmentSpec,
  type WindowGroupOptions,
  type WindowOptions,
  type WindowSashInfo,
  type WindowStyle,
};
