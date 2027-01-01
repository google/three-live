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

import {computeToastDurationMs} from '../../lib/ui_actions.mjs';
import {isLoopbackUrl, utf8ByteLength} from '../../lib/url_utils.mjs';
import {STORAGE_PREFIX} from './constants.ts';

export const ctx = {
  initialized: false,
  toastTimer: null,
  dragDepth: 0,
  lastViewerConfig: null,
  activeExplicitConfig: null,
  activeExplicitTitle: false,
  activeExplicitSubtitle: false,
  activeSceneThreeLiveApplied: false,
  hostOpenedScene: false,
  explicitLayersFromBridge: false,
  defaultRendererAttr: null,
  isMobile: false,
  safeMode: false,
  contextLostTimer: null,
  userTouchedView: false,
  userTouchedMood: false,
  loadedDemoId: '',
  loadedDemoSource: '',
  activeModelConfigUrl: '',
  navNextId: 100000,
  activeLocalNavId: 0,
  safetyTimer: null,
  safetyRevealGen: 0,
  qualityRamp: null,
  cameraActionRev: 0,
  lastCameraTarget: '',
  sceneDefaultTarget: '',
  lastWalkPitchDeg: NaN,
  savedBookmarks: [],
  sceneBookmarkNames: [],
  lastPointerMods: {shift: false, ctrl: false, meta: false, at: 0},
  lastPointerDown: null,
  lastMeshClickAt: 0,
  suppressDirectMediaCompileToast: false,
  localVersions: [],
  localNextVersionId: 1,
  localPatchUndoDepth: 0,
  activeLocalBaseCode: null,
  activeLocalPatches: [],
  activeDirectSource: '',
  queuedReplayPatches: [],
  activeBridgePendingPatches: [],
  activeSceneBlobUrls: [],
  scriptCompileStartedAt: 0,
  pendingCompile: null,
  pendingCompileTimer: null,
  roomGlbPromise: null,
  roomPreviewSeq: 0,
  isRestoringVersion: false,
  localOverrideSession: false,
};

export const rt = {};

export function aether() {
  return window.Aether;
}

export function write(key, value) {
  const a = aether();
  if (a && typeof a.write === 'function') a.write(key, value);
}

export function read(key, fallback) {
  const a = aether();
  if (!a || typeof a.read !== 'function') return fallback;
  const v = a.read(key);
  return v === undefined ? fallback : v;
}

export function batch(fn) {
  const a = aether();
  if (a && typeof a.batch === 'function') a.batch(fn);
  else fn();
}

export function showToast(msg, durationMs) {
  const text = String(msg || '');
  write('toastMessage', text);
  if (ctx.toastTimer) clearTimeout(ctx.toastTimer);
  ctx.toastTimer = null;
  if (text) {
    const delay = typeof durationMs === 'number' && durationMs > 0 ? durationMs : computeToastDurationMs(text);
    ctx.toastTimer = setTimeout(() => {
      if (String(read('toastMessage', '') ?? '') === text) write('toastMessage', '');
      ctx.toastTimer = null;
    }, delay);
  }
}

export function savePref(key, value) {
  try { localStorage.setItem(STORAGE_PREFIX + key, String(value ?? '')); } catch { /* ignore */ }
}

export function loadPref(key, fallback) {
  try {
    const v = localStorage.getItem(STORAGE_PREFIX + key);
    return v === null ? fallback : v;
  } catch {
    return fallback;
  }
}

function secureStorageSlot(key) {
  try {
    const origin = window && window.location && window.location.origin ? String(window.location.origin) : '';
    if (!origin || origin === 'null') return '';
    return '__aether_sec__:' + utf8ByteLength(origin) + ':' + origin + ':' + key;
  } catch {
    return '';
  }
}

// Used solely by `studio.host.keys.migrateLegacy` (one-time migration & host-derived rebind).
export function readHostSecureEntry(key) {
  const slot = secureStorageSlot(key);
  if (!slot) return null;
  try {
    const raw = localStorage.getItem(slot);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed.v !== 'string' || !Array.isArray(parsed.h)) return null;
    return {value: parsed.v, allowedHosts: parsed.h.filter((h) => typeof h === 'string')};
  } catch {
    return null;
  }
}

export function writeHostSecureEntry(key, value, allowedHosts) {
  const slot = secureStorageSlot(key);
  if (!slot) return false;
  try {
    localStorage.setItem(slot, JSON.stringify({v: String(value), h: allowedHosts}));
    return true;
  } catch {
    return false;
  }
}

export function isHostedCrossOrigin() {
  try {
    const loc = window.location;
    if (!loc || !loc.origin || loc.origin === 'null') return false;
    return !isLoopbackUrl(loc.origin);
  } catch {
    return false;
  }
}

export function isBridgeProjectActive() {
  return Boolean(read('bridgeConnected', false)) && !String(read('activeDemoId', '')).trim() && !ctx.localOverrideSession;
}

export function normalizePhotoProvider(raw) {
  const s = String(raw || '').trim().toLowerCase();
  return s === 'gemini' || s === 'openai' ? s : '';
}
