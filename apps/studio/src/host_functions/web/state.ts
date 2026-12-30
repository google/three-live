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

import {DEFAULT_IMAGE_MODELS} from '../../lib/photoreal_prompt.mjs';
import {DIRECT_PROVIDER_DEFAULTS, STORAGE_PREFIX} from './constants.ts';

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
  userTouchedView: false,
  userTouchedMood: false,
  demoCatalog: [],
  loadedDemoId: '',
  loadedDemoSource: '',
  activeModelConfigUrl: '',
  hashLoadGen: 0,
  navNextId: 100000,
  activeLocalNavId: 0,
  safetyTimer: null,
  cameraActionRev: 0,
  lastCameraTarget: '',
  sceneDefaultTarget: '',
  lastWalkPitchDeg: NaN,
  savedBookmarks: [],
  sceneBookmarkNames: [],
  frameAutoGen: 0,
  frameAutoAbort: null,
  frameUndoPose: null,
  safetyRevealGen: 0,
  lastPointerMods: {shift: false, ctrl: false, meta: false, at: 0},
  lastPointerDown: null,
  lastMeshClickAt: 0,
  pendingEditPromise: null,
  pendingImage: null,
  pendingMediaJob: null,
  sampleAduReqGen: 0,
  directMediaJobGen: 0,
  directMediaAbort: null,
  submitCreateMediaInFlight: false,
  submitCreatePromptInFlight: false,
  suppressDirectMediaCompileToast: false,
  cachedArchSkillText: null,
  localVersions: [],
  localNextVersionId: 1,
  localPatchUndoDepth: 0,
  activeLocalBaseCode: null,
  activeLocalPatches: [],
  activeDirectSource: '',
  queuedReplayPatches: [],
  activeBridgePendingPatches: [],
  photo3dBlob: null,
  photo3dUploadBase64: '',
  photoRealBlob: null,
  photoCaptureGen: 0,
  photoRenderGen: 0,
  bridgePhotorealLabel: '',
  bridgeCyclesLabel: '',
  createOpenEntries: [],
  createMediaEntries: [],
  createEntrySeq: 1,
  activeSceneBlobUrls: [],
  scriptCompileStartedAt: 0,
  pendingCompile: null,
  pendingCompileTimer: null,
  scriptModalReqGen: 0,
  roomGlbPromise: null,
  roomPreviewSeq: 0,
  bridgeCapabilities: new Set(),
  isRestoringVersion: false,
  localOverrideSession: false,
  pendingHostEvents: [],
  hostEventWaiter: null,
};

export const rt = {};

export function aether() {
  return window.Aether;
}

export function write(key, value) {
  const a = aether();
  if (a && typeof a.write === 'function') {
    a.write(key, value);
  }
}

export function read(key, fallback) {
  const a = aether();
  if (!a || typeof a.read !== 'function') return fallback;
  const v = a.read(key);
  return v === undefined ? fallback : v;
}

export function batch(fn) {
  const a = aether();
  if (a && typeof a.batch === 'function') {
    a.batch(fn);
  } else {
    fn();
  }
}

export function showToast(msg, durationMs = 3600) {
  const text = String(msg || '');
  write('toastMessage', text);
  if (ctx.toastTimer) clearTimeout(ctx.toastTimer);
  ctx.toastTimer = null;
  if (text) {
    ctx.toastTimer = setTimeout(() => {
      if (String(read('toastMessage', '') ?? '') === text) {
        write('toastMessage', '');
      }
      ctx.toastTimer = null;
    }, durationMs);
  }
}

export function savePref(key, value) {
  try {
    localStorage.setItem(STORAGE_PREFIX + key, String(value ?? ''));
  } catch {
    // Ignore storage quota/privacy restrictions.
  }
}

export function loadPref(key, fallback) {
  try {
    const v = localStorage.getItem(STORAGE_PREFIX + key);
    return v === null ? fallback : v;
  } catch {
    return fallback;
  }
}

export function normalizeBaseUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  return s.replace(/\/+$/, '');
}

export function apiUrl(base, endpoint) {
  if (!endpoint) return '';
  if (/^https?:\/\//i.test(endpoint)) return endpoint;
  const b = normalizeBaseUrl(base);
  const p = endpoint.startsWith('/') ? endpoint : '/' + endpoint;
  return b ? b + p : p;
}

export function isLoopbackUrl(raw) {
  try {
    const u = new URL(String(raw || ''));
    const h = u.hostname.toLowerCase();
    return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]' || h.endsWith('.localhost');
  } catch {
    return false;
  }
}

export function isAllowedDirectEndpoint(raw) {
  try {
    const u = new URL(String(raw || '').trim());
    if (u.protocol === 'https:') return true;
    return u.protocol === 'http:' && isLoopbackUrl(u.href);
  } catch {
    return false;
  }
}

export function normalizeDirectProvider(raw) {
  const s = String(raw || 'gemini').trim().toLowerCase();
  if (s === 'gemini' || s === 'openai' || s === 'anthropic' || s === 'openai-compatible') return s;
  if (s === 'custom') return 'openai-compatible';
  return 'gemini';
}

export function getDirectConfig() {
  const provider = normalizeDirectProvider(read('directProvider', 'gemini'));
  const def = DIRECT_PROVIDER_DEFAULTS[provider] || DIRECT_PROVIDER_DEFAULTS.gemini;
  const endpoint = String(read('directEndpoint', '')).trim() || def.endpoint;
  const model = String(read('directModel', '')).trim() || def.model;
  const imageModel = String(read('directImageModel', '')).trim() || DEFAULT_IMAGE_MODELS[provider] || '';
  const apiKey = String(read('directApiKey', '')).trim();
  return {provider, label: def.label, endpoint, model, imageModel, apiKey, requiresKey: def.requiresKey};
}

export function isDirectConfigured(cfg) {
  const c = cfg || getDirectConfig();
  if (!c.endpoint || !isAllowedDirectEndpoint(c.endpoint)) return false;
  if (c.requiresKey && !c.apiKey) return false;
  return true;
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
  if (s === 'gemini' || s === 'openai') return s;
  return '';
}

export function getPhotoDirectConfig(providerOverride) {
  const direct = getDirectConfig();
  const savedPhotoProv = normalizePhotoProvider(read('photoProvider', ''));
  const dedicatedKey = String(read('photoApiKey', '')).trim();
  const provider =
    normalizePhotoProvider(providerOverride) ||
    (dedicatedKey
      ? savedPhotoProv ||
        (direct.provider === 'gemini' || direct.provider === 'openai' ? direct.provider : 'gemini')
      : direct.provider === 'gemini' || direct.provider === 'openai'
        ? direct.provider
        : savedPhotoProv || 'gemini');
  const usingDedicatedKey = dedicatedKey.length > 0 && (!savedPhotoProv || savedPhotoProv === provider);
  const apiKey = usingDedicatedKey ? dedicatedKey : direct.provider === provider ? direct.apiKey : '';
  const dedicatedModel = String(read('photoImageModel', '')).trim();
  const applyDedicatedModel = !savedPhotoProv || savedPhotoProv === provider;
  const imageModel =
    (applyDedicatedModel ? dedicatedModel : '') ||
    (direct.provider === provider ? direct.imageModel : '') ||
    DEFAULT_IMAGE_MODELS[provider] ||
    '';
  const allowDirectEndpoint = !usingDedicatedKey && direct.provider === provider;
  return {provider, apiKey, imageModel, usingDedicatedKey, allowDirectEndpoint};
}
