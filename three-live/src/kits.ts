/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview All-in-one Domain Kits bundle for `<three-live>` and `<xr-live>`
 * (`three-live-kits.min.js` / `three-live/kits`).
 *
 * Domain kits are intentionally a la carte (NOT bundled in `three-live-full.min.js`
 * or `xr-live-full.min.js`) so general 3D viewers do not pay for industry-specific
 * parametric geometry libraries unless opted in via `three-live-kits.min.js` or
 * an individual `three-live-kit-<domain>.min.js` bundle:
 * - `kit-mechanical`: `THREE.Mechanical`
 * - `kit-architecture`: `THREE.Architecture`
 * - `kit-industrial`: `THREE.Industrial`
 * - `kit-science`: `THREE.Science`
 * - `kit-interior`: `THREE.Interior`
 * - `kit-landscape`: `THREE.Landscape`
 * - `kit-furniture`: `THREE.Furniture`
 */

import {registerPlugin} from './plugin';
import {
  framesPlugin,
  installFramesHelper,
  type AttachFrame,
  type AttachOptions,
  type MaterializeSnapSocketOptions,
} from './kits/frames';

registerPlugin(framesPlugin);

export {
  framesPlugin,
  installFramesHelper,
  type AttachFrame,
  type AttachOptions,
  type MaterializeSnapSocketOptions,
};
export * from './kit-mechanical';
export * from './kit-architecture';
export * from './kit-industrial';
export * from './kit-science';
export * from './kit-interior';
export * from './kit-landscape';
export * from './kit-furniture';
