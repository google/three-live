/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Opt-in post-processing plugin (`three-live/postprocessing`,
 * `dist/three-live-postprocessing.min.js`) providing Dual-Kawase 3-mip `bloom`
 * and inverted-hull silhouette `outline` / `outline-selected` passes.
 *
 * Installs `ThreePostProcessingControllerCore` onto `getSharedRegistry()` with
 * zero bundled Three.js (~5 KB gz). Included automatically in `three-live`,
 * `three-live-full`, and `three-live-webgpu`; opt-in alongside the lean
 * `three-live-viewer` bundle (activating seamlessly even if loaded after
 * initial model load).
 */

import {getSharedRegistry, wakeLiveViewers} from './plugin';
import {
  computeOutlineClipOffset,
  evaluateKawaseBloom,
  isHostOutlineStagingMesh,
  parseHexRgb,
  parseHostOutlineAttribute,
  type PostProcessingThreeDeps,
  type PostProcessingViewerLike,
  resolveMeshOutline,
  resolveViewerBloom,
  ThreePostProcessingControllerCore,
} from './postprocessing-core';

/**
 * Registers the `ThreePostProcessingController` factory on the shared
 * cross-bundle registry (idempotent).
 */
export function installPostProcessing(): void {
  const reg = getSharedRegistry();
  if (!reg.createPostProcessingController) {
    reg.createPostProcessingController = (threeDeps) =>
      new ThreePostProcessingControllerCore(threeDeps as PostProcessingThreeDeps);
    wakeLiveViewers();
  }
}

installPostProcessing();

export {
  computeOutlineClipOffset,
  evaluateKawaseBloom,
  isHostOutlineStagingMesh,
  parseHexRgb,
  parseHostOutlineAttribute,
  type PostProcessingThreeDeps,
  type PostProcessingViewerLike,
  resolveMeshOutline,
  resolveViewerBloom,
  ThreePostProcessingControllerCore,
};
