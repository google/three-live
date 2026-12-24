/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Opt-in `<extra-model>` multi-model composition plugin
 * (`three-live/extra-model`, `dist/three-live-extra-model.min.js`).
 *
 * Registers the `<extra-model>` custom element (`ExtraModelElement`), CSS
 * transform vector parser, multi-model GLB merger (`mergeGLBModels`), and
 * raw-image PNG materializer on `getSharedRegistry()` with zero bundled
 * Three.js (~4.3 KB gz). Included automatically in `three-live`,
 * `three-live/full`, `three-live/webgpu`, and `three-live/view`; opt-in
 * alongside the lean `three-live-viewer` bundle.
 */

import {
  defineExtraModel,
  eulerYXZToQuat,
  ExtraModelElement,
  installExtraModel,
  mergeGLBModels,
  parseExtraVec3,
  type ExtraModelChangedDetail,
} from './extra-model';

installExtraModel();

export {
  defineExtraModel,
  eulerYXZToQuat,
  ExtraModelElement,
  installExtraModel,
  mergeGLBModels,
  parseExtraVec3,
  type ExtraModelChangedDetail,
};
