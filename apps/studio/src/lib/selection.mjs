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
 * Shared mesh selection and hide-selected-meshes handlers across Web, Android,
 * and iOS.
 */

import {MAX_SELECTED_MESHES} from './bridge_setup.mjs';
import {selectRobotLinkForNode} from './robotics_controller.mjs';
import {
  asNum,
  asStr,
  batch,
  callHost,
  readArray,
  readBool,
  readStr,
  showToast,
  sreg,
  write,
} from './studio_store.mjs';

export function serializeSelectedMeshes(selections) {
  const names = [];
  if (Array.isArray(selections)) {
    for (let i = 0; i < selections.length; i++) {
      const s = selections[i];
      const raw = typeof s === 'string' ? s : s && s.mesh != null ? String(s.mesh) : '';
      const m = raw.slice(0, 200);
      if (m && !names.includes(m)) names.push(m);
      if (names.length >= MAX_SELECTED_MESHES) break;
    }
  }
  if (names.length === 0) return '';
  return names.length === 1 && names[0].trim()[0] !== '[' ? names[0] : JSON.stringify(names);
}

export function applySelection(next) {
  const list = Array.isArray(next) ? next : [];
  const encoded = serializeSelectedMeshes(list);
  batch(() => {
    write('selections', list);
    write('selectedMeshes', encoded);
  });
  void callHost('studio.host.viewport', {op: 'applySelectionDom', encoded}).catch(() => {});
  if (typeof sreg.scheduleBridgeContextSync === 'function') {
    sreg.scheduleBridgeContextSync();
  }
}

export function clearSelection() {
  const prev = readArray('selections');
  const hadMesh = Boolean(readStr('selectedMeshes', ''));
  if (prev.length === 0 && !hadMesh) return false;
  applySelection([]);
  return true;
}

export function removeSelection(meshRaw) {
  const mesh = asStr(meshRaw, '');
  const prev = readArray('selections');
  const next = prev.filter((s) => asStr(s && s.mesh, '') !== mesh);
  applySelection(next);
}

export async function onMeshClick(ev) {
  const mods = await callHost('studio.host.viewport', {op: 'consumePointerMods'}).catch(() => null);
  const isMulti = Boolean(mods && mods.isMulti);
  if (readStr('spatialMeasure', 'none') === 'tape') {
    return;
  }
  const rawNodeEarly = ev ? ev.nodeIndex : undefined;
  const earlyNodeIndex =
    typeof rawNodeEarly === 'number' && Number.isInteger(rawNodeEarly)
      ? rawNodeEarly
      : rawNodeEarly != null && rawNodeEarly !== '' && /^-?\d+$/.test(String(rawNodeEarly).trim())
        ? parseInt(String(rawNodeEarly).trim(), 10)
        : -1;
  if (readBool('roboticsReady', false)) {
    void selectRobotLinkForNode(earlyNodeIndex);
  }
  const canSelect =
    (readBool('drawerOpen', false) && readStr('activeTab', 'edit') === 'edit') ||
    readBool('frameOpen', false) ||
    readBool('photoMode', false);
  if (!canSelect) {
    clearSelection();
    return;
  }
  const mesh = asStr(ev && ev.mesh, '').trim();
  if (!mesh) {
    clearSelection();
    return;
  }
  const hitX = asNum(ev && ev.hitX, 0);
  const hitY = asNum(ev && ev.hitY, 0);
  const hitZ = asNum(ev && ev.hitZ, 0);
  const hitNX = asNum(ev && ev.hitNX, 0);
  const hitNY = asNum(ev && ev.hitNY, 0);
  const hitNZ = asNum(ev && ev.hitNZ, 0);
  const entry = {
    mesh,
    nodeIndex: earlyNodeIndex,
    hitX,
    hitY,
    hitZ,
    hitNX,
    hitNY,
    hitNZ,
    coordsLabel: hitX.toFixed(2) + ', ' + hitY.toFixed(2) + ', ' + hitZ.toFixed(2),
  };
  const prev = readArray('selections').slice();
  let next;
  if (isMulti) {
    const idx = prev.findIndex((s) => asStr(s && s.mesh, '') === mesh);
    if (idx >= 0) {
      prev.splice(idx, 1);
      next = prev;
    } else {
      prev.push(entry);
      next = prev;
    }
  } else if (prev.length === 1 && asStr(prev[0] && prev[0].mesh, '') === mesh) {
    next = [];
  } else {
    next = [entry];
  }
  applySelection(next);
}

export function hideSelectedMeshes() {
  const sels = readArray('selections');
  if (sels.length === 0) return;
  const cur = readArray('hiddenMeshList').slice();
  const seen = new Set(cur.map((v) => asStr(v, '')));
  let added = 0;
  for (let i = 0; i < sels.length; i++) {
    const name = asStr(sels[i] && sels[i].mesh, '').trim();
    if (name && !seen.has(name)) {
      seen.add(name);
      cur.push(name);
      added += 1;
    }
  }
  if (added === 0) return;
  const encoded = JSON.stringify(cur);
  clearSelection();
  batch(() => {
    write('hiddenMeshList', cur);
    write('hiddenMeshesStr', encoded);
  });
  showToast('Hid ' + added + (added === 1 ? ' mesh' : ' meshes'));
}
