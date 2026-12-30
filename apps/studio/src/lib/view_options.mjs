// Copyright 2026 Google LLC
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

/**
 * Pure inspect/view-option state transitions (cutaway, hidden-mesh restore,
 * and tape-measure readouts) shared across Web, Android, and iOS.
 */

export function computeToggleCutaway(cutawayMode) {
  return String(cutawayMode || 'auto') === 'off' ? 'auto' : 'off';
}

export function computeRestoreHiddenMeshes(hiddenMeshList) {
  if (!Array.isArray(hiddenMeshList) || hiddenMeshList.length === 0) return null;
  return {
    hiddenMeshList: [],
    hiddenMeshesStr: '',
    toast: 'Restored hidden meshes',
  };
}

export function computeClearMeasure(measureClearRevision) {
  return {
    measureReadout: '',
    measureClearRevision: (Number(measureClearRevision) || 0) + 1,
    toast: 'Measurements cleared',
  };
}

export function computeMeasureStart(spatialMeasure, isWeb) {
  if (String(spatialMeasure || 'none') !== 'tape') return null;
  return {
    measureReadout: isWeb ? 'Point 1 set — click second point' : 'Point 1 set — tap second point',
    toast: isWeb
      ? 'Point 1 set — click a second point to measure (Esc to cancel)'
      : 'Point 1 set — tap a second point to measure',
  };
}

export function computeMeasureComplete(formatted, distanceMeters, isWeb) {
  const cleanFormatted = String(formatted || '').trim();
  const meters = distanceMeters === '' || distanceMeters == null ? NaN : Number(distanceMeters);
  const label =
    cleanFormatted ||
    (Number.isFinite(meters)
      ? meters < 1
        ? (meters * 100).toFixed(1) + ' cm'
        : meters.toFixed(2) + ' m'
      : '');
  if (!label) return null;
  return {
    measureReadout: 'Last: ' + label,
    toast: isWeb
      ? 'Measured: ' + label + ' (click two points for another, Esc to clear)'
      : 'Measured: ' + label,
  };
}
