/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Optional exploded-view add-on for `<three-live>`
 * (`three-live/explode`, `dist/three-live-explode.min.js`).
 *
 * Reuses the shared `explodedViewPlugin` implementation (`userData.xr.explode`,
 * `explode`, `explode-mode`, `explode-scale` attributes) without adding a
 * separate section entry point.
 */

import {
  computeExplodedNodeOffset,
  computeLayerFactor,
  explodedViewPlugin,
  getExplodedViewController,
  parseExplode,
  resolveExplodedViewConfig,
  XRExplodedViewController,
  type ExplodedNodeOffsetParams,
  type ExplodedViewElementConfig,
  type ExplodeMode,
  type ExplodeOptions,
} from './xr/plugins/exploded-view';
import {MODEL_VIEWER_ELEMENT_TAG, PRIMARY_ELEMENT_TAG} from './brand';
import {registerPlugin} from './plugin';

registerPlugin(explodedViewPlugin);

if (typeof document !== 'undefined') {
  document
    .querySelectorAll(`${PRIMARY_ELEMENT_TAG}, ${MODEL_VIEWER_ELEMENT_TAG}`)
    .forEach((node) => explodedViewPlugin.onElementConnected?.(node));
}

export {
  computeExplodedNodeOffset,
  computeLayerFactor,
  explodedViewPlugin,
  getExplodedViewController,
  parseExplode,
  resolveExplodedViewConfig,
  XRExplodedViewController,
};
export type {
  ExplodedNodeOffsetParams,
  ExplodedViewElementConfig,
  ExplodeMode,
  ExplodeOptions,
};
