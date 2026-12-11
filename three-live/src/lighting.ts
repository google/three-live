/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Cross-platform baked AO lighting add-on (`three-live/lighting`).
 *
 * Real-time web GTAO is now provided upstream by Three.js (`GTAOPass` /
 * `three/tsl` `ao()`). This entry point retains `AOBaker` for cross-platform
 * adaptive-subdivision baked vertex AO (USDZ / mobile).
 */

import {
  AOBaker,
  type AOBakeOptions,
  type AOBakeResult,
  bakeUsdzMeshesAO,
  installAOBakerExtension,
} from './ao-baker';
import {getSharedRegistry} from './plugin';

getSharedRegistry().bakeUsdzMeshesAO = bakeUsdzMeshesAO;

if (typeof globalThis !== 'undefined') {
  (globalThis as Record<string, unknown>)['__tlLightingInstalled'] = true;
}

export {
  AOBaker,
  bakeUsdzMeshesAO,
  installAOBakerExtension,
  type AOBakeOptions,
  type AOBakeResult,
};
