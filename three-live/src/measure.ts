/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Optional spatial dimension & measurement add-on for `<three-live>`
 * (`three-live/measure`, `dist/three-live-measure.min.js`).
 *
 * Reuses the shared `spatialMeasurePlugin` implementation (`userData.xr.dimensions`,
 * `spatial-measure`, `measure-unit`, `measure-scale` attributes) with support for
 * `m`, `cm`, `mm`, `um`, `nm`, `angstrom`, `in`, `ft-in`, `auto`, source-scale
 * conversion, and authored point-to-point dimensions with extension lines.
 */

import {
  buildDimensionCallouts,
  buildPointToPointCallout,
  buildVectorLabelGeometry,
  computeWorldBounds,
  formatSpatialDimension,
  getSpatialMeasureController,
  parseDimensions,
  resolveSpatialMeasureConfig,
  spatialMeasurePlugin,
  XRSpatialMeasureController,
  type DimensionAxis,
  type DimensionCallout,
  type DimensionPointSpec,
  type DimensionsOptions,
  type DimensionUnit,
  type PointToPointCallout,
  type SpatialMeasureElementConfig,
  type WorldBounds,
} from './xr/plugins/spatial-measure';
import {MODEL_VIEWER_ELEMENT_TAG, PRIMARY_ELEMENT_TAG} from './brand';
import {registerPlugin} from './plugin';

registerPlugin(spatialMeasurePlugin);

if (typeof document !== 'undefined') {
  document
    .querySelectorAll(`${PRIMARY_ELEMENT_TAG}, ${MODEL_VIEWER_ELEMENT_TAG}`)
    .forEach((node) => spatialMeasurePlugin.onElementConnected?.(node));
}

export {
  buildDimensionCallouts,
  buildPointToPointCallout,
  buildVectorLabelGeometry,
  computeWorldBounds,
  formatSpatialDimension,
  getSpatialMeasureController,
  parseDimensions,
  resolveSpatialMeasureConfig,
  spatialMeasurePlugin,
  XRSpatialMeasureController,
};
export type {
  DimensionAxis,
  DimensionCallout,
  DimensionPointSpec,
  DimensionsOptions,
  DimensionUnit,
  PointToPointCallout,
  SpatialMeasureElementConfig,
  WorldBounds,
};
