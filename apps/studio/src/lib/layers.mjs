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

// Boa's state bridge JSON-parses raw state strings on Android/iOS, so numeric
// strings like "0" (e.g. default CAD layer "0" in soloLayer or layerFilter)
// read back as JS numbers. Normalize scalars via String(v) instead of `|| ''`.
const asStr = (v) => (v == null ? '' : String(v));

function normalizeLayerList(items) {
  if (!Array.isArray(items)) return [];
  const out = [];
  for (const item of items) {
    if (typeof item === 'string' || typeof item === 'number') {
      const s = String(item);
      if (s.length > 0) out.push(s);
    }
  }
  return out;
}

export function computeLayerState(layers, hidden, solo, filter) {
  const list = normalizeLayerList(layers);
  const layerSet = new Set(list);
  const seenHidden = new Set();
  const cleanHidden = [];
  for (const h of normalizeLayerList(hidden)) {
    if (layerSet.has(h) && !seenHidden.has(h)) {
      seenHidden.add(h);
      cleanHidden.push(h);
    }
  }
  const soloStr = asStr(solo);
  const cleanSolo = layerSet.has(soloStr) ? soloStr : '';
  const cleanFilter = asStr(filter);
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
  const name = asStr(rawName);
  const list = normalizeLayerList(layers);
  if (!name || !list.includes(name)) return null;
  const curSolo = asStr(solo);
  let nextHidden;
  if (curSolo && list.includes(curSolo)) {
    // Exiting solo via row click materializes the effective visible set before toggling `name`.
    nextHidden =
      name === curSolo
        ? list.slice()
        : list.filter((l) => l !== curSolo && l !== name);
  } else {
    const hiddenSet = new Set(normalizeLayerList(hidden));
    if (hiddenSet.has(name)) hiddenSet.delete(name);
    else hiddenSet.add(name);
    nextHidden = Array.from(hiddenSet);
  }
  return computeLayerState(list, nextHidden, '', asStr(filter));
}

export function computeSoloLayer(layers, hidden, solo, filter, rawName) {
  const name = asStr(rawName).trim();
  const list = normalizeLayerList(layers);
  const curHidden = normalizeLayerList(hidden);
  const curSolo = asStr(solo);
  const nextSolo = !name || curSolo === name ? '' : list.includes(name) ? name : curSolo;
  return computeLayerState(list, curHidden, nextSolo, asStr(filter));
}

export function computeShowAllLayers(layers, filter) {
  const list = normalizeLayerList(layers);
  return computeLayerState(list, [], '', asStr(filter));
}

export function computeHideAllLayers(layers, filter) {
  const list = normalizeLayerList(layers);
  return computeLayerState(list, list.slice(), '', asStr(filter));
}

export function computeLayerFilter(layers, hidden, solo, rawQuery) {
  const list = normalizeLayerList(layers);
  const curHidden = normalizeLayerList(hidden);
  return computeLayerState(list, curHidden, asStr(solo), asStr(rawQuery));
}
