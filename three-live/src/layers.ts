/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Optional domain-agnostic named layers visibility add-on
 * (`three-live/layers`, `dist/three-live-layers.min.js`).
 */

import {registerPlugin} from './plugin';
import {
  LayersController,
  layersPlugin,
  resolveMeshLayerName,
} from './plugins/layers';

export type {LayerInfo, LayersHostElement, PartIdentifier} from './plugins/layers';

registerPlugin(layersPlugin);

export {LayersController, layersPlugin, resolveMeshLayerName};
