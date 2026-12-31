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
 * Shared bookmark change, selection, and save-view controller across Web,
 * Android, and iOS using `A7` `threeLive.readCamera`.
 */

import {
  isOrbitLevel,
  mergeBookmarkNames,
  upsertSavedBookmark,
} from './camera_framing.mjs';
import {
  asStr,
  batch,
  callHost,
  getFetch,
  isBridgeProjectActive,
  readNum,
  readStr,
  savePref,
  sctx,
  showToast,
  write,
} from './studio_store.mjs';
import {apiUrl, normalizeBaseUrl} from './url_utils.mjs';
import {syncBookmarkState} from './viewer_state.mjs';

const MAX_SAVED_BOOKMARKS = 64;

export function bookmarkStorageKey() {
  const id = asStr(
    sctx.loadedDemoId || readStr('modelFile', '') || readStr('title', '') || 'default',
    'default',
  ).trim();
  return 'bookmarks.' + id.slice(0, 80);
}

function clampLensShift(raw) {
  if (raw === undefined || raw === null || raw === '' || typeof raw === 'boolean') return null;
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  return Math.max(-0.35, Math.min(0.35, n));
}

export function onBookmarkChange(args) {
  const a = args || {};
  const name = asStr(a.name, '');
  const sh = clampLensShift(a.lensShift);
  batch(() => {
    write('activeBookmark', name);
    if (sh !== null) write('cameraLensShift', sh);
  });
  if (sh !== null) {
    void callHost('studio.host.handleBridgeEvent', {type: 'sync_lens_shift', shift: sh}).catch(() => {});
  }
}

export function selectBookmark(rawName) {
  const name = asStr(rawName, '').trim();
  if (!name) return;
  const lower = name.toLowerCase();
  const match = sctx.savedBookmarks.find((b) => b && asStr(b.name, '').toLowerCase() === lower) || null;
  if (!match) {
    sctx.lastWalkPitchDeg = NaN;
    batch(() => {
      write('activeBookmark', name);
      write('viewerBookmarkName', name);
      write('cameraLensShift', 0);
    });
    void callHost('studio.host.handleBridgeEvent', {type: 'bookmark_camera', embedded: true}).catch(() => {});
    return;
  }
  const rawNav = asStr(match.navigation, '').trim() || 'orbit';
  const orbit = asStr(match.orbit, '');
  const target = asStr(match.target, '');
  const hasEyePos = Array.isArray(match.eyePosition) && match.eyePosition.length >= 3;
  const nav = (rawNav === 'walkthrough' || rawNav === 'fly') && !hasEyePos && orbit ? 'orbit' : rawNav;
  const fovDeg = typeof match.fovDeg === 'number' && Number.isFinite(match.fovDeg) ? match.fovDeg : null;
  const eyeHeight =
    typeof match.eyeHeight === 'number' && Number.isFinite(match.eyeHeight) ? match.eyeHeight : null;
  const pitchDeg =
    typeof match.pitchDeg === 'number' && Number.isFinite(match.pitchDeg) ? match.pitchDeg : null;
  const yawDeg =
    typeof match.yawDeg === 'number' && Number.isFinite(match.yawDeg) ? match.yawDeg : null;
  const sh = clampLensShift(match.lensShift);
  const lensShift = sh !== null ? sh : 0;

  if (target) sctx.lastCameraTarget = target;
  sctx.lastWalkPitchDeg = pitchDeg !== null ? pitchDeg : NaN;
  batch(() => {
    write('activeBookmark', name);
    write('viewerBookmarkName', '');
    write('navigation', nav);
    if (orbit) {
      write('pinnedCameraOrbit', orbit);
      write('frameIsLevel', isOrbitLevel(orbit));
    }
    if (target) write('pinnedCameraTarget', target);
    if (fovDeg) {
      write('maxFieldOfView', '100deg');
      if (nav === 'walkthrough' || nav === 'fly') write('walkFov', Math.round(fovDeg));
      else write('fieldOfView', fovDeg + 'deg');
    }
    if (eyeHeight) write('frameEyeHeight', eyeHeight);
    write('cameraLensShift', lensShift);
  });

  const isWalk = nav === 'walkthrough' || nav === 'fly';
  const action = {jump: true};
  if (sctx.platform !== 'android' || !isWalk || !hasEyePos) {
    if (orbit) action.orbit = orbit;
    if (target) action.target = target;
  }
  if (hasEyePos) action.eyePosition = match.eyePosition;
  if (yawDeg !== null) action.yawDeg = yawDeg;
  if (pitchDeg !== null) action.pitchDeg = pitchDeg;
  if (eyeHeight !== null) action.eyeHeight = eyeHeight;

  void callHost('studio.host.handleBridgeEvent', {
    type: 'bookmark_camera',
    embedded: false,
    nav,
    target,
    pitchDeg: pitchDeg !== null ? pitchDeg : null,
    fovDeg: fovDeg !== null ? fovDeg : null,
    lensShift,
    hasEyePos,
    action,
  }).catch(() => {});
}

export async function saveBookmarkView(rawName) {
  const name = asStr(rawName, '').replace(/\s+/g, ' ').trim().slice(0, 80);
  if (!name) {
    showToast('Enter a name to save this view');
    return;
  }
  const nav = readStr('navigation', 'orbit') || 'orbit';
  const live = await callHost('threeLive.readCamera', {}).catch(() => null);
  const liveOrbit = live && typeof live.orbit === 'string' ? live.orbit : '';
  const liveTarget = live && typeof live.target === 'string' ? live.target : '';
  const orbit = liveOrbit || readStr('lastCameraOrbit', '') || readStr('pinnedCameraOrbit', '');
  const target = liveTarget || readStr('pinnedCameraTarget', '');
  const isWalk = nav === 'walkthrough' || nav === 'fly';
  const stateFov = isWalk ? readNum('walkFov', 70) : parseFloat(readStr('fieldOfView', ''));
  const liveFov = live && typeof live.fovDeg === 'number' && Number.isFinite(live.fovDeg) ? live.fovDeg : NaN;
  const fovRaw = Number.isFinite(stateFov) ? stateFov : liveFov;

  const entry = {name, navigation: nav};
  if (orbit) entry.orbit = orbit;
  if (target) entry.target = target;
  if (Number.isFinite(fovRaw) && fovRaw >= 12 && fovRaw <= 110) entry.fovDeg = fovRaw;

  const eh = readNum('frameEyeHeight', 1.65);
  if (isWalk) {
    entry.eyeHeight = eh;
    const wp = live && live.walkPose && typeof live.walkPose === 'object' ? live.walkPose : null;
    if (wp) {
      const pEh = typeof wp.eyeHeight === 'number' && Number.isFinite(wp.eyeHeight) ? wp.eyeHeight : eh;
      if (Array.isArray(wp.eyePosition) && wp.eyePosition.length >= 3) {
        entry.eyeHeight = pEh;
        entry.eyePosition = [
          Number(wp.eyePosition[0]),
          Number(wp.eyePosition[1]),
          Number(wp.eyePosition[2]),
        ];
      }
      if (typeof wp.yawDeg === 'number' && Number.isFinite(wp.yawDeg)) entry.yawDeg = wp.yawDeg;
      if (typeof wp.pitchDeg === 'number' && Number.isFinite(wp.pitchDeg)) entry.pitchDeg = wp.pitchDeg;
    }
  }
  const sh = readNum('cameraLensShift', 0);
  if (Number.isFinite(sh) && Math.abs(sh) > 1e-4) {
    entry.lensShift = Math.max(-0.35, Math.min(0.35, sh));
  }

  const existed = mergeBookmarkNames(sctx.sceneBookmarkNames, sctx.savedBookmarks).some(
    (n) => asStr(n, '').toLowerCase() === name.toLowerCase(),
  );

  if (isBridgeProjectActive()) {
    const fetchFn = getFetch();
    if (!fetchFn) {
      showToast('Save view failed: network unavailable');
      return;
    }
    try {
      const base = normalizeBaseUrl(readStr('bridgeUrl', sctx.defaultBridgeUrl));
      const resp = await fetchFn(apiUrl(base, '/project/bookmarks'), {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify(entry),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp || !resp.ok || !data.ok) {
        throw new Error((data && data.error) || 'Failed to save view');
      }
      const nextSaved = Array.isArray(data.savedBookmarks) ? data.savedBookmarks : [];
      batch(() => {
        syncBookmarkState(sctx.sceneBookmarkNames, nextSaved);
        write('activeBookmark', name);
        write('viewerBookmarkName', '');
        write('frameSaveOpen', false);
        write('frameSaveName', '');
      });
      void callHost('studio.host.handleBridgeEvent', {
        type: 'bookmarks',
        sceneBookmarkNames: sctx.sceneBookmarkNames,
        savedBookmarks: sctx.savedBookmarks,
      }).catch(() => {});
      showToast((existed ? 'Updated "' : 'Saved "') + name + '"');
      return;
    } catch (err) {
      showToast('Save view failed: ' + ((err && err.message) || String(err)));
      return;
    }
  }

  const next = upsertSavedBookmark(sctx.savedBookmarks, entry).slice(-MAX_SAVED_BOOKMARKS);
  savePref(bookmarkStorageKey(), JSON.stringify(next));
  batch(() => {
    syncBookmarkState(sctx.sceneBookmarkNames, next);
    write('activeBookmark', name);
    write('viewerBookmarkName', '');
    write('frameSaveOpen', false);
    write('frameSaveName', '');
  });
  void callHost('studio.host.handleBridgeEvent', {
    type: 'bookmarks',
    sceneBookmarkNames: sctx.sceneBookmarkNames,
    savedBookmarks: sctx.savedBookmarks,
  }).catch(() => {});
  showToast((existed ? 'Updated "' : 'Saved "') + name + '"');
}
