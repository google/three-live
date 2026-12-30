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
 * Pure layer-visibility state transitions shared across Web, Android, and iOS.
 */

export function computeLayerState(layers, hidden, solo, filter) {
  const list = Array.isArray(layers) ? layers.filter((n) => typeof n === 'string' && n.length > 0) : [];
  const layerSet = new Set(list);
  const seenHidden = new Set();
  const cleanHidden = [];
  for (const h of Array.isArray(hidden) ? hidden : []) {
    if (layerSet.has(h) && !seenHidden.has(h)) {
      seenHidden.add(h);
      cleanHidden.push(h);
    }
  }
  const cleanSolo = typeof solo === 'string' && layerSet.has(solo) ? solo : '';
  const cleanFilter = typeof filter === 'string' ? filter : '';
  const q = cleanFilter.trim().toLowerCase();
  const visibleCount = cleanSolo ? 1 : Math.max(0, list.length - cleanHidden.length);
  const hiddenCount = Math.max(0, list.length - visibleCount);
  const rows = list
    .filter((name) => !q || name.toLowerCase().includes(q))
    .map((name) => ({
      name,
      hidden: cleanSolo ? name !== cleanSolo : seenHidden.has(name),
      solo: cleanSolo === name,
    }));
  return {
    layerNames: list,
    hiddenLayerList: cleanHidden,
    hiddenLayersStr: cleanHidden.join(','),
    soloLayer: cleanSolo,
    layerFilter: cleanFilter,
    visibleLayerCount: visibleCount,
    hiddenLayerCount: hiddenCount,
    layerRows: rows,
    closePopover: list.length === 0,
  };
}

export function computeToggleLayer(layers, hidden, solo, filter, rawName) {
  const name = String(rawName || '');
  const list = Array.isArray(layers) ? layers : [];
  if (!name || !list.includes(name)) return null;
  const curSolo = String(solo || '');
  let nextHidden;
  if (curSolo && list.includes(curSolo)) {
    // Exiting solo via row click materializes the effective visible set before toggling `name`.
    nextHidden =
      name === curSolo
        ? list.slice()
        : list.filter((l) => l !== curSolo && l !== name);
  } else {
    const hiddenSet = new Set(Array.isArray(hidden) ? hidden : []);
    if (hiddenSet.has(name)) hiddenSet.delete(name);
    else hiddenSet.add(name);
    nextHidden = Array.from(hiddenSet);
  }
  return computeLayerState(list, nextHidden, '', String(filter || ''));
}

export function computeSoloLayer(layers, hidden, solo, filter, rawName) {
  const name = String(rawName || '').trim();
  const list = Array.isArray(layers) ? layers : [];
  const curHidden = Array.isArray(hidden) ? hidden : [];
  const curSolo = String(solo || '');
  const nextSolo = !name || curSolo === name ? '' : list.includes(name) ? name : curSolo;
  return computeLayerState(list, curHidden, nextSolo, String(filter || ''));
}

export function computeShowAllLayers(layers, filter) {
  const list = Array.isArray(layers) ? layers : [];
  return computeLayerState(list, [], '', String(filter || ''));
}

export function computeHideAllLayers(layers, filter) {
  const list = Array.isArray(layers) ? layers : [];
  return computeLayerState(list, list.slice(), '', String(filter || ''));
}

export function computeLayerFilter(layers, hidden, solo, rawQuery) {
  const list = Array.isArray(layers) ? layers : [];
  const curHidden = Array.isArray(hidden) ? hidden : [];
  return computeLayerState(list, curHidden, String(solo || ''), String(rawQuery || ''));
}
