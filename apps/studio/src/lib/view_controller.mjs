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
 * Shared view options, solar time-of-day, reset view, and copy-context-prompt
 * controller across Web, Android, and iOS.
 */

import {DEFAULT_VIEW_EXPOSURE} from './bridge_setup.mjs';
import {resetCamera, resolveLiveOrbitAndTarget} from './camera_controller.mjs';
import {releasePhotoBlobs} from './photo_controller.mjs';
import {formatHour} from './solar.mjs';
import {dispatchSliderCommit, dispatchSliderInput} from './slider_throttle.mjs';
import {
  asStr,
  batch,
  callHost,
  copyText,
  readArray,
  readBool,
  readNum,
  readStr,
  sctx,
  showToast,
  write,
} from './studio_store.mjs';
import {applyViewerState, resetViewStateKeys} from './viewer_state.mjs';

function parseFiniteNum(v) {
  if (v === '' || v === null || v === undefined || typeof v === 'boolean') return NaN;
  const n = Number(v);
  return Number.isFinite(n) ? n : NaN;
}

export function normalizeSolarMood(raw) {
  const s = asStr(raw, '').trim().toLowerCase();
  if (!s || s === 'off' || s === 'none' || s === 'false' || /^-?\d+(\.\d+)?$/.test(s)) return '';
  return /^[a-z][a-z0-9_-]{0,31}$/.test(s) ? s : '';
}

function parseBoolArg(raw) {
  if (raw === true || raw === 1) return true;
  if (typeof raw === 'string') {
    const s = raw.trim().toLowerCase();
    return s === 'true' || s === '1';
  }
  return false;
}

export function formatBoundsDimensions(bounds) {
  if (!bounds) return '';
  let dx = NaN;
  let dy = NaN;
  let dz = NaN;
  if (Array.isArray(bounds.size) && bounds.size.length >= 3) {
    dx = Math.max(0, Number(bounds.size[0]));
    dy = Math.max(0, Number(bounds.size[1]));
    dz = Math.max(0, Number(bounds.size[2]));
  } else if (Array.isArray(bounds.min) && bounds.min.length >= 3 && Array.isArray(bounds.max) && bounds.max.length >= 3) {
    dx = Math.max(0, Number(bounds.max[0]) - Number(bounds.min[0]));
    dy = Math.max(0, Number(bounds.max[1]) - Number(bounds.min[1]));
    dz = Math.max(0, Number(bounds.max[2]) - Number(bounds.min[2]));
  }
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(dz)) return '';
  const fmtDim = (m) => (m < 1 ? (m * 100).toFixed(1) + ' cm' : m.toFixed(2) + ' m');
  return fmtDim(dx) + ' × ' + fmtDim(dy) + ' × ' + fmtDim(dz);
}

export function computeSectionPlane(axis, normOffset, flipped, bounds) {
  const t = Math.max(0, Math.min(1, Number(normOffset)));
  if (axis !== 'x' && axis !== 'y' && axis !== 'z') {
    return {spec: 'none', label: '50%'};
  }
  const signedAxis = flipped ? '-' + axis : axis;
  const idx = axis === 'x' ? 0 : axis === 'y' ? 1 : 2;
  if (bounds && Array.isArray(bounds.center) && Array.isArray(bounds.size)) {
    const c = Number(bounds.center[idx]);
    const d = Number(bounds.size[idx]);
    if (Number.isFinite(c) && Number.isFinite(d) && d > 1e-4) {
      const val = c - d * 0.5 + t * d;
      return {spec: signedAxis + ':' + val.toFixed(3), label: val.toFixed(2) + ' m'};
    }
  }
  if (Math.abs(t - 0.5) < 0.005) {
    return {spec: signedAxis, label: '50%'};
  }
  const fallbackVal = (t - 0.5) * 10;
  return {spec: signedAxis + ':' + fallbackVal.toFixed(2), label: Math.round(t * 100) + '%'};
}

async function fetchSceneBounds() {
  const b = await callHost('threeLive.getBounds', {}).catch(() => null);
  if (b && Array.isArray(b.size) && b.size.length >= 3) {
    sctx.lastSceneBounds = b;
    return b;
  }
  return null;
}

function applyTimeOfDayNow(h, mood, isLive) {
  const prevMood = readStr('viewMood', '').trim();
  sctx.userTouchedMood = true;
  batch(() => {
    write('timeOfDay', h);
    write('timeOfDayLabel', formatHour(h));
    if (mood) {
      write('timeOfDayExpr', mood);
      write('viewMood', mood);
    } else {
      const hourStr = String(h);
      write('timeOfDayExpr', hourStr);
      // Write numeric hour instead of `""` when scrubbing off a named mood so
      // `setMood(null)` does not clear `timeOfDay` on Web/Android/iOS.
      if (prevMood) write('viewMood', hourStr);
    }
  });
  if (!isLive) {
    void callHost('studio.host.viewport', {op: 'syncUserTouched', userTouchedMood: true}).catch(() => {});
  }
}

export function setTimeOfDay(args) {
  const a = args || {};
  const raw = parseFiniteNum(a.hour);
  if (!Number.isFinite(raw)) return;
  const h = Math.max(0, Math.min(24, raw));
  const mood = normalizeSolarMood(a.mood);
  const isLive = Boolean(a.live);
  if (isLive) {
    dispatchSliderInput('view:timeOfDay', h, (val) => applyTimeOfDayNow(val, mood, true), {
      onPreview: (val) => write('timeOfDayLabel', formatHour(val)),
    });
  } else {
    dispatchSliderCommit('view:timeOfDay', h, (val) => applyTimeOfDayNow(val, mood, false));
  }
}

export async function setViewOption(keyRaw, raw, isLive) {
  const key = asStr(keyRaw, '');
  if (key === 'exposure' || key === 'bloom' || key === 'explode' || key === 'sectionOffset') {
    const n = parseFiniteNum(raw);
    if (!Number.isFinite(n)) return;
    if (isLive) {
      dispatchSliderInput('view:' + key, n, (val) => applyViewOptionImmediate(key, val, true), {
        onPreview: (val) => {
          if (key === 'exposure') write('viewExposureLabel', Math.max(0.4, Math.min(2.5, val)).toFixed(2));
          else if (key === 'bloom') write('viewBloomLabel', Math.max(0, Math.min(1, val)).toFixed(2));
          else if (key === 'explode') write('explodeLabel', Math.round(Math.max(0, Math.min(1, val)) * 100) + '%');
          else if (key === 'sectionOffset') {
            const axis = readStr('sectionAxis', 'none');
            if (axis === 'x' || axis === 'y' || axis === 'z') {
              write(
                'sectionOffsetLabel',
                computeSectionPlane(axis, Math.max(0, Math.min(1, val)), readBool('sectionFlipped', false), sctx.lastSceneBounds).label,
              );
            }
          }
        },
      });
      return;
    }
    await dispatchSliderCommit('view:' + key, n, (val) => applyViewOptionImmediate(key, val, false));
    return;
  }
  await applyViewOptionImmediate(key, raw, false);
}

async function applyViewOptionImmediate(key, raw, isLive) {
  if (key === 'autoRotate') {
    const next = parseBoolArg(raw);
    sctx.userTouchedView = true;
    batch(() => {
      if (next && readStr('navigation', 'orbit') === 'walkthrough') {
        write('navigation', 'orbit');
      }
      write('autoRotate', next);
    });
    void callHost('studio.host.viewport', {
      op: 'autoRotate',
      enabled: next,
    }).catch(() => {});
  } else if (key === 'exposure') {
    const n = parseFiniteNum(raw);
    if (!Number.isFinite(n)) return;
    const clamped = Math.max(0.4, Math.min(2.5, n));
    sctx.userTouchedView = true;
    batch(() => {
      write('viewExposureAuto', false);
      write('viewExposure', clamped);
      write('viewExposureAttr', String(clamped));
      write('viewExposureLabel', clamped.toFixed(2));
    });
    try {
      await callHost('studio.host.viewport', {op: 'setExposureAttr', value: String(clamped)});
    } catch {
      // Ignore transient RPC failures during fast slider drags.
    }
  } else if (key === 'exposureAuto') {
    const next = parseBoolArg(raw);
    const curRaw = readNum('viewExposure', DEFAULT_VIEW_EXPOSURE);
    const cur = Number.isFinite(curRaw) ? Math.max(0, curRaw) : DEFAULT_VIEW_EXPOSURE;
    const nextAttr = next ? 'auto' : String(cur);
    sctx.userTouchedView = true;
    batch(() => {
      write('viewExposureAuto', next);
      write('viewExposureAttr', nextAttr);
      write('viewExposureLabel', next ? 'Auto' : cur.toFixed(2));
    });
    void callHost('studio.host.viewport', {op: 'setExposureAttr', value: nextAttr}).catch(() => {});
  } else if (key === 'toneMapping') {
    const s = asStr(raw, '').trim().toLowerCase();
    if (s !== 'neutral' && s !== 'aces' && s !== 'agx' && s !== 'reinhard') return;
    sctx.userTouchedView = true;
    write('viewToneMapping', s);
    void callHost('studio.host.viewport', {op: 'syncUserTouched', userTouchedView: true}).catch(() => {});
  } else if (key === 'bloom') {
    const n = parseFiniteNum(raw);
    if (!Number.isFinite(n)) return;
    const clamped = Math.max(0, Math.min(1, n));
    sctx.userTouchedView = true;
    batch(() => {
      write('viewBloom', clamped);
      write('viewBloomLabel', clamped.toFixed(2));
    });
    if (!isLive) {
      void callHost('studio.host.viewport', {op: 'syncUserTouched', userTouchedView: true}).catch(() => {});
    }
  } else if (key === 'explode') {
    const n = parseFiniteNum(raw);
    if (!Number.isFinite(n)) return;
    const clamped = Math.max(0, Math.min(1, n));
    batch(() => {
      write('explode', clamped);
      write('explodeLabel', Math.round(clamped * 100) + '%');
    });
  } else if (key === 'sectionAxis') {
    const axis = asStr(raw, 'none').trim().toLowerCase() || 'none';
    if (axis !== 'none' && axis !== 'x' && axis !== 'y' && axis !== 'z') return;
    if (axis === 'none') {
      sctx.viewBoundsGen += 1;
      batch(() => {
        write('sectionAxis', 'none');
        write('sectionOffset', 0.5);
        write('sectionOffsetLabel', '50%');
        write('sectionFlipped', false);
        write('sectionPlane', 'none');
      });
    } else {
      const gen = ++sctx.viewBoundsGen;
      const bounds = await fetchSceneBounds();
      if (gen !== sctx.viewBoundsGen) return;
      const offset = 0.5;
      const flipped = readBool('sectionFlipped', false);
      const resolved = computeSectionPlane(axis, offset, flipped, bounds);
      batch(() => {
        write('sectionAxis', axis);
        write('sectionOffset', offset);
        write('sectionOffsetLabel', resolved.label);
        write('sectionPlane', resolved.spec);
      });
    }
  } else if (key === 'sectionOffset') {
    const n = parseFiniteNum(raw);
    if (!Number.isFinite(n)) return;
    const clamped = Math.max(0, Math.min(1, n));
    const axis = readStr('sectionAxis', 'none');
    if (axis !== 'x' && axis !== 'y' && axis !== 'z') return;
    const flipped = readBool('sectionFlipped', false);
    const gen = ++sctx.viewBoundsGen;
    const bounds = sctx.lastSceneBounds || (await fetchSceneBounds());
    if (gen !== sctx.viewBoundsGen) return;
    const resolved = computeSectionPlane(axis, clamped, flipped, bounds);
    batch(() => {
      write('sectionOffset', clamped);
      write('sectionOffsetLabel', resolved.label);
      write('sectionPlane', resolved.spec);
    });
  } else if (key === 'sectionFlip') {
    const nextFlipped = parseBoolArg(raw);
    const axis = readStr('sectionAxis', 'none');
    if (axis !== 'x' && axis !== 'y' && axis !== 'z') {
      write('sectionFlipped', nextFlipped);
      return;
    }
    const offset = readNum('sectionOffset', 0.5);
    const gen = ++sctx.viewBoundsGen;
    const bounds = sctx.lastSceneBounds || (await fetchSceneBounds());
    if (gen !== sctx.viewBoundsGen) return;
    const resolved = computeSectionPlane(axis, Number.isFinite(offset) ? offset : 0.5, nextFlipped, bounds);
    batch(() => {
      write('sectionFlipped', nextFlipped);
      write('sectionOffsetLabel', resolved.label);
      write('sectionPlane', resolved.spec);
    });
  } else if (key === 'sectionCap') {
    const norm =
      raw === true || raw === 1
        ? 'solid'
        : raw === false || raw === 0
          ? 'none'
          : asStr(raw, '').trim().toLowerCase();
    if (norm !== 'solid' && norm !== 'none' && norm !== 'true' && norm !== 'false' && norm !== '1' && norm !== '0') {
      return;
    }
    write('sectionCap', norm === 'solid' || norm === 'true' || norm === '1' ? 'solid' : 'none');
  } else if (key === 'spatialMeasure') {
    const mode = asStr(raw, 'none').trim().toLowerCase() || 'none';
    if (mode !== 'none' && mode !== 'bounds' && mode !== 'tape') return;
    const gen = ++sctx.viewBoundsGen;
    let readout = '';
    if (mode === 'bounds') {
      const bounds = await fetchSceneBounds();
      if (gen !== sctx.viewBoundsGen) return;
      readout = formatBoundsDimensions(bounds) || (sctx.platform === 'web' ? '' : 'Bounds overlay active');
    }
    batch(() => {
      write('spatialMeasure', mode);
      write('measureReadout', readout);
    });
    if (mode === 'tape') {
      showToast(
        sctx.platform === 'web'
          ? 'Tape measure: click two points on the model (Esc to clear)'
          : 'Tape measure: tap two points on the model',
      );
    } else if (mode === 'bounds') {
      if (readout && readout !== 'Bounds overlay active') {
        showToast('Bounds: ' + readout);
      } else if (sctx.platform !== 'web') {
        showToast('Bounds dimensions enabled');
      }
    }
  }
}

export function resetView() {
  sctx.viewBoundsGen += 1;
  if (sctx.photo3dBlobId || sctx.photo3dUploadBlobId || sctx.photoRealBlobId) {
    void releasePhotoBlobs(true);
  }
  const loadGen = sctx.hashLoadGen;
  resetViewStateKeys();
  const p = callHost('studio.host.viewport', {op: 'resetView'}).catch(() => {});
  if (sctx.platform !== 'web' && sctx.lastViewerConfig) {
    void p.then(() => {
      if (loadGen === sctx.hashLoadGen && sctx.lastViewerConfig && !sctx.userTouchedView) {
        applyViewerState(sctx.lastViewerConfig, true, {skipSolarCoords: true, skipMood: true});
      }
    });
  }
  resetCamera();
}

export function buildCopyPromptText(liveOrbit) {
  const prompt = readStr('promptText', '').trim();
  const selections = readArray('selections');
  const orbit = asStr(liveOrbit, '') || readStr('lastCameraOrbit', '');
  const nav = readStr('navigation', 'orbit') || 'orbit';
  const bm = readStr('activeBookmark', '');
  const lines = [];
  if (prompt) lines.push(prompt);
  if (selections.length > 0) {
    lines.push('');
    lines.push('Target meshes:');
    for (let i = 0; i < selections.length; i++) {
      const s = selections[i];
      if (!s) continue;
      lines.push(
        '- @' +
          asStr(s.mesh, '') +
          ' (' +
          Number(s.hitX).toFixed(3) +
          ', ' +
          Number(s.hitY).toFixed(3) +
          ', ' +
          Number(s.hitZ).toFixed(3) +
          ')',
      );
    }
  }
  const camParts = ['mode=' + nav];
  if (orbit) camParts.push('orbit=' + orbit);
  if (bm) camParts.push('bookmark=' + bm);
  lines.push('');
  lines.push('Camera: ' + camParts.join(', '));
  return lines.join('\n').trim();
}

export async function copyPrompt() {
  const live = await callHost('threeLive.readCamera', {}).catch(() => null);
  const text = buildCopyPromptText(resolveLiveOrbitAndTarget(live).orbit);
  if (!text) return;
  copyText(text, 'Copied context prompt', 'Could not write to clipboard');
}
