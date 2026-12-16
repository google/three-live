/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Standalone, zero-Three.js Khronos glTF 2.0 `KHR_interactivity`
 * Behavior Graph VM plugin (`three-live/interactivity`,
 * `dist/three-live-interactivity.min.js`).
 *
 * Registers {@link interactivityPlugin} (`khr-interactivity`) on
 * `getSharedRegistry()` so `<three-live>` / `<model-viewer>` bundles (including
 * lean `three-live-viewer.min.js`, `three-live.min.js`, and
 * `three-live-webgpu.min.js`) execute declarative `KHR_interactivity` graphs
 * (`event/onStart`, `pointer/onSelect`, `animation/start`, node transforms,
 * visibility, tweens, custom events, and `xr.orbit`) without bundling Three.js
 * or pulling in `lod` / `section-caps` from `three-live-studio`.
 *
 * Also re-exports the renderer-independent {@link ThreeInteractivityRuntime}
 * adapter (including material pointers and morph weights) for apps driving
 * upstream Three.js scenes directly.
 */

import {
  getInteractivityVM,
  installInteractivity,
  installInteractivityTrsSync,
  type InteractivityDeclaration,
  type InteractivityEventDef,
  type InteractivityFlowTarget,
  type InteractivityGraph,
  type InteractivityNode,
  interactivityPlugin,
  type InteractivityValue,
  type InteractivityValueSocket,
  type InteractivityVariableDef,
  InteractivityVM,
  type InteractivityVMState,
  MAX_ACTIVE_DELAYS,
  MAX_ACTIVE_TWEENS,
  MAX_GRAPH_NODES,
  MAX_STEPS_PER_INVOCATION,
  MAX_VARIABLES,
  parseSafeGltfPointer,
  sendInteractivityEvent,
} from './plugins/interactivity';
import {
  createThreeInteractivityRuntime,
  type ThreeInteractivityBinding,
  type ThreeInteractivityEvent,
  type ThreeInteractivityEventListener,
  ThreeInteractivityRuntime,
  type ThreeSelectHitLike,
} from './three-interactivity';
import {installMeshHover} from './mesh-hover';

installInteractivity();

export {
  createThreeInteractivityRuntime,
  getInteractivityVM,
  installInteractivity,
  installInteractivityTrsSync,
  installMeshHover,
  interactivityPlugin,
  InteractivityVM,
  MAX_ACTIVE_DELAYS,
  MAX_ACTIVE_TWEENS,
  MAX_GRAPH_NODES,
  MAX_STEPS_PER_INVOCATION,
  MAX_VARIABLES,
  parseSafeGltfPointer,
  sendInteractivityEvent,
  ThreeInteractivityRuntime,
  type InteractivityDeclaration,
  type InteractivityEventDef,
  type InteractivityFlowTarget,
  type InteractivityGraph,
  type InteractivityNode,
  type InteractivityValue,
  type InteractivityValueSocket,
  type InteractivityVariableDef,
  type InteractivityVMState,
  type ThreeInteractivityBinding,
  type ThreeInteractivityEvent,
  type ThreeInteractivityEventListener,
  type ThreeSelectHitLike,
};
