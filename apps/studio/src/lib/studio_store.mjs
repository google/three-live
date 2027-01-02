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
 * Shared state store, host-RPC, and coercion adapter for `src/lib/`
 * controllers. Injectable in Node unit tests via `setStudioRuntimeAdapter`.
 */

import {copyTextWithToast, scheduleToast} from './ui_actions.mjs';

let customAdapter = null;

export function setStudioRuntimeAdapter(adapter) {
  customAdapter = adapter || null;
}

function getAether() {
  if (customAdapter && customAdapter.aether) return customAdapter.aether;
  if (typeof Aether !== 'undefined' && Aether) return Aether;
  if (typeof window !== 'undefined' && window && window.Aether) return window.Aether;
  return null;
}

export function getRouter() {
  if (customAdapter && customAdapter.router) return customAdapter.router;
  const a = getAether();
  return a && a.router ? a.router : null;
}

export function getFetch() {
  if (customAdapter && typeof customAdapter.fetch === 'function') return customAdapter.fetch;
  if (typeof fetch === 'function') return fetch;
  return null;
}

export function getSubscribe() {
  if (customAdapter && typeof customAdapter.subscribe === 'function') return customAdapter.subscribe;
  const a = getAether();
  return a && typeof a.subscribe === 'function' ? a.subscribe.bind(a) : null;
}

export function getSecureStorage() {
  if (customAdapter && customAdapter.secureStorage) return customAdapter.secureStorage;
  const a = getAether();
  return a && a.secureStorage ? a.secureStorage : null;
}

export function getBlobs() {
  if (customAdapter && customAdapter.blobs) return customAdapter.blobs;
  const a = getAether();
  return a && a.blobs ? a.blobs : null;
}

export function getDevice() {
  if (customAdapter && customAdapter.device) return customAdapter.device;
  const a = getAether();
  return a && a.device ? a.device : null;
}

export function onHostEvent(type, handler) {
  if (customAdapter && typeof customAdapter.onHostEvent === 'function') {
    return customAdapter.onHostEvent(type, handler);
  }
  const a = getAether();
  if (a && typeof a.onHostEvent === 'function') {
    return a.onHostEvent(type, handler);
  }
  return () => {};
}

export function openExternalUrl(url) {
  if (customAdapter && typeof customAdapter.openUrl === 'function') {
    customAdapter.openUrl(url);
    return true;
  }
  const a = getAether();
  if (a && typeof a.openUrl === 'function') {
    a.openUrl(url);
    return true;
  }
  return false;
}

export async function releaseBlobSafe(blobId) {
  const id = asStr(blobId, '').trim();
  if (!id) return;
  const api = getBlobs();
  if (!api || typeof api.release !== 'function') return;
  try {
    await api.release(id);
  } catch {
    // Ignore already-released or unknown blob ids.
  }
}

export async function blobUrlSafe(blobId) {
  const id = asStr(blobId, '').trim();
  if (!id) return '';
  const api = getBlobs();
  if (!api || typeof api.url !== 'function') return '';
  try {
    const u = await api.url(id);
    return typeof u === 'string' ? u : '';
  } catch {
    return '';
  }
}

export function shareNative(options) {
  const opts = options && typeof options === 'object' ? options : {};
  if (customAdapter && typeof customAdapter.share === 'function') {
    return Promise.resolve(customAdapter.share(opts));
  }
  const a = getAether();
  if (!a || typeof a.share !== 'function') {
    return Promise.reject(new Error('Share unavailable'));
  }
  try {
    return Promise.resolve(a.share(opts));
  } catch (err) {
    return Promise.reject(err);
  }
}

export function read(key, fallback) {
  if (customAdapter && typeof customAdapter.read === 'function') {
    const v = customAdapter.read(key);
    return v === undefined ? fallback : v;
  }
  const a = getAether();
  if (!a || typeof a.read !== 'function') return fallback;
  const v = a.read(key);
  return v === undefined ? fallback : v;
}

export function write(key, value) {
  if (customAdapter && typeof customAdapter.write === 'function') {
    customAdapter.write(key, value);
    return;
  }
  const a = getAether();
  if (a && typeof a.write === 'function') {
    a.write(key, value);
  }
}

export function batch(fn) {
  if (customAdapter && typeof customAdapter.batch === 'function') {
    customAdapter.batch(fn);
    return;
  }
  const a = getAether();
  if (a && typeof a.batch === 'function') {
    a.batch(fn);
    return;
  }
  fn();
}

export function callHost(name, args) {
  const payload = args && typeof args === 'object' ? args : {};
  if (customAdapter && typeof customAdapter.host === 'function') {
    return Promise.resolve(customAdapter.host(name, payload));
  }
  const a = getAether();
  if (!a || typeof a.host !== 'function') {
    return Promise.resolve(undefined);
  }
  try {
    return Promise.resolve(a.host(name, payload));
  } catch (err) {
    return Promise.reject(err);
  }
}

/**
 * Coerces a `StateStore` scalar to string without losing `"0"` or `"false"`
 * when Boa parses raw strings via `serde_json::from_str`.
 */
export function asStr(val, fallback = '') {
  if (val === undefined || val === null) return fallback;
  return String(val);
}

export function readStr(key, fallback = '') {
  const v = read(key, undefined);
  if (v === undefined || v === null) return fallback;
  return String(v);
}

export function asBool(val, fallback = false) {
  if (val === undefined || val === null || val === '') return fallback;
  if (typeof val === 'boolean') return val;
  if (typeof val === 'number') return val !== 0;
  const s = String(val).trim().toLowerCase();
  if (s === 'true' || s === '1') return true;
  if (s === 'false' || s === '0') return false;
  return fallback;
}

export function readBool(key, fallback = false) {
  return asBool(read(key, undefined), fallback);
}

export function asNum(val, fallback = 0) {
  if (val === undefined || val === null || val === '') return fallback;
  const n = typeof val === 'number' ? val : Number(val);
  return Number.isFinite(n) ? n : fallback;
}

export function readNum(key, fallback = 0) {
  return asNum(read(key, undefined), fallback);
}

export function asArray(val) {
  if (Array.isArray(val)) return val;
  if (typeof val === 'string' && val.trim().startsWith('[')) {
    try {
      const parsed = JSON.parse(val);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

export function readArray(key) {
  return asArray(read(key, undefined));
}

export function nowMs() {
  if (typeof performance !== 'undefined' && performance && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

export function showToast(msg, durationMs) {
  scheduleToast(
    msg,
    durationMs,
    () => readStr('toastMessage', ''),
    (next) => write('toastMessage', next),
  );
}

export function copyText(text, okToast, errToast) {
  const payload = String(text ?? '');
  if (customAdapter && typeof customAdapter.writeClipboard === 'function') {
    Promise.resolve(customAdapter.writeClipboard(payload)).then(
      () => showToast(okToast),
      () => showToast(errToast),
    );
    return;
  }
  const a = getAether();
  if (a && a.clipboard && typeof a.clipboard.writeText === 'function') {
    try {
      Promise.resolve(a.clipboard.writeText(payload)).then(
        () => showToast(okToast),
        () => showToast(errToast),
      );
    } catch {
      showToast(errToast);
    }
    return;
  }
  copyTextWithToast(payload, okToast, errToast, showToast);
}

export function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return Math.round(n) + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  return (n / (1024 * 1024)).toFixed(2) + ' MB';
}

export function savePref(key, value) {
  void callHost('studio.host.savePref', {key: String(key), value: asStr(value, '')}).catch(() => {});
}

/**
 * Shared mutable controller state (never exposed as `export let` so
 * `aether_bundler`'s snapshot-bound named imports stay coherent).
 */
export const sctx = {
  initialized: false,
  booted: false,
  platform: 'web',
  origin: '',
  href: '',
  baseHref: '',
  isHostedCrossOrigin: false,
  defaultBridgeUrl: '',
  bridgeCapabilities: new Set(),
  bridgePhotorealLabel: '',
  bridgeCyclesLabel: '',
  activeProjectUnsub: null,
  activeEditUnsub: null,
  activeBridgePatchWait: null,
  contextSyncTimer: null,
  localOverrideSession: false,
  localPatchUndoDepth: 0,
  explicitLayersFromBridge: false,
  lastViewerConfig: null,
  activeExplicitConfig: null,
  activeExplicitTitle: false,
  activeExplicitSubtitle: false,
  activeSceneThreeLiveApplied: false,
  userTouchedMood: false,
  userTouchedView: false,
  demoCatalog: [],
  loadedDemoId: '',
  activeModelConfigUrl: '',
  hashLoadGen: 0,
  navNextId: 1,
  activeLocalNavId: 0,
  resumeLocalNavId: 0,
  activeNavKey: '',
  navSessionIds: [],
  navUnsub: null,
  sceneBookmarkNames: [],
  savedBookmarks: [],
  isReplayingPatches: false,
  isRestoringVersion: false,
  activeBridgePendingPatches: [],
  scriptModalReqGen: 0,
  hostEventUnsub: null,
  hostEventGen: 0,
  scriptCompileStartedAt: 0,
  lastCameraTarget: '',
  sceneDefaultTarget: '',
  lastWalkPitchDeg: NaN,
  lastSceneBounds: null,
  viewBoundsGen: 0,
  directHasKeys: {},
  photoHasKeys: {},
  directHasKey: false,
  photoHasKey: false,
  photo3dBlobId: '',
  photo3dUploadBlobId: '',
  photoRealBlobId: '',
  photoCaptureGen: 0,
  photoRenderGen: 0,
  frameAutoGen: 0,
  frameAutoAbort: null,
  frameUndoPose: null,
  lastWalkPose: null,
  lastCapturedFovDeg: NaN,
  blobPlaceholderSeq: 0,
  pendingEditPromise: null,
  pendingCompileWaiter: null,
  pendingImageBlobId: '',
  pendingImageName: '',
  pendingImageMime: '',
  directMediaJobGen: 0,
  directMediaAbort: null,
  cachedArchSkillText: null,
  createOpenEntries: [],
  createMediaEntries: [],
  createEntrySeq: 1,
  sampleAduReqGen: 0,
  submitCreatePromptInFlight: false,
  submitCreateMediaInFlight: false,
  submitCreateOpenInFlight: false,
  roboticsOpGen: 0,
  roboticsJointSeq: 0,
  roboticsStateProbedGen: -1,
  roboticsPickerOpen: false,
  pendingRoboticsRecordingUrl: '',
  pendingRoboticsRecordingBlobId: '',
  pendingRoboticsRecordingName: '',
  activeModelRecordingUrl: '',
  animationOpGen: 0,
  pendingAnimationName: '',
  pendingVariantName: '',
};

/** Late-bound cross-module callbacks (prevents circular ES module imports). */
export const sreg = {};

export function isBridgeProjectActive() {
  return readBool('bridgeConnected', false) && !readStr('activeDemoId', '').trim() && !sctx.localOverrideSession;
}

export function resetStudioControllerState() {
  if (sctx.activeProjectUnsub) {
    try { sctx.activeProjectUnsub(); } catch { /* ignore */ }
  }
  if (sctx.activeEditUnsub) {
    try { sctx.activeEditUnsub(); } catch { /* ignore */ }
  }
  if (sctx.navUnsub) {
    try { sctx.navUnsub(); } catch { /* ignore */ }
  }
  if (sctx.contextSyncTimer !== null && typeof clearTimeout === 'function') {
    clearTimeout(sctx.contextSyncTimer);
  }
  if (sctx.hostEventUnsub) {
    try { sctx.hostEventUnsub(); } catch { /* ignore */ }
  }
  if (sctx.frameAutoAbort) {
    try { sctx.frameAutoAbort.abort(); } catch { /* ignore */ }
  }
  if (sctx.directMediaAbort) {
    try { sctx.directMediaAbort.abort(); } catch { /* ignore */ }
  }
  if (sctx.pendingEditPromise) {
    try { sctx.pendingEditPromise.clear(); } catch { /* ignore */ }
  }
  if (sctx.pendingCompileWaiter) {
    try { sctx.pendingCompileWaiter.clear(); } catch { /* ignore */ }
  }
  void releaseBlobSafe(sctx.photo3dBlobId);
  void releaseBlobSafe(sctx.photo3dUploadBlobId);
  void releaseBlobSafe(sctx.photoRealBlobId);
  void releaseBlobSafe(sctx.pendingImageBlobId);
  void releaseBlobSafe(sctx.pendingRoboticsRecordingBlobId);
  for (let i = 0; i < sctx.createOpenEntries.length; i++) {
    void releaseBlobSafe(sctx.createOpenEntries[i] && sctx.createOpenEntries[i].blobId);
  }
  for (let i = 0; i < sctx.createMediaEntries.length; i++) {
    void releaseBlobSafe(sctx.createMediaEntries[i] && sctx.createMediaEntries[i].blobId);
  }
  sctx.initialized = false;
  sctx.booted = false;
  sctx.platform = 'web';
  sctx.origin = '';
  sctx.href = '';
  sctx.baseHref = '';
  sctx.isHostedCrossOrigin = false;
  sctx.defaultBridgeUrl = '';
  sctx.bridgeCapabilities = new Set();
  sctx.bridgePhotorealLabel = '';
  sctx.bridgeCyclesLabel = '';
  sctx.activeProjectUnsub = null;
  sctx.activeEditUnsub = null;
  sctx.activeBridgePatchWait = null;
  sctx.contextSyncTimer = null;
  sctx.localOverrideSession = false;
  sctx.localPatchUndoDepth = 0;
  sctx.explicitLayersFromBridge = false;
  sctx.lastViewerConfig = null;
  sctx.activeExplicitConfig = null;
  sctx.activeExplicitTitle = false;
  sctx.activeExplicitSubtitle = false;
  sctx.activeSceneThreeLiveApplied = false;
  sctx.userTouchedMood = false;
  sctx.userTouchedView = false;
  sctx.demoCatalog = [];
  sctx.loadedDemoId = '';
  sctx.activeModelConfigUrl = '';
  sctx.hashLoadGen = 0;
  sctx.navNextId = 1;
  sctx.activeLocalNavId = 0;
  sctx.resumeLocalNavId = 0;
  sctx.activeNavKey = '';
  sctx.navSessionIds = [];
  sctx.navUnsub = null;
  sctx.sceneBookmarkNames = [];
  sctx.savedBookmarks = [];
  sctx.isReplayingPatches = false;
  sctx.isRestoringVersion = false;
  sctx.activeBridgePendingPatches = [];
  sctx.scriptModalReqGen += 1;
  sctx.hostEventUnsub = null;
  sctx.hostEventGen += 1;
  sctx.scriptCompileStartedAt = 0;
  sctx.lastCameraTarget = '';
  sctx.sceneDefaultTarget = '';
  sctx.lastWalkPitchDeg = NaN;
  sctx.lastSceneBounds = null;
  sctx.viewBoundsGen += 1;
  sctx.directHasKeys = {};
  sctx.photoHasKeys = {};
  sctx.directHasKey = false;
  sctx.photoHasKey = false;
  sctx.photo3dBlobId = '';
  sctx.photo3dUploadBlobId = '';
  sctx.photoRealBlobId = '';
  sctx.photoCaptureGen += 1;
  sctx.photoRenderGen += 1;
  sctx.frameAutoGen += 1;
  sctx.frameAutoAbort = null;
  sctx.frameUndoPose = null;
  sctx.lastWalkPose = null;
  sctx.lastCapturedFovDeg = NaN;
  sctx.blobPlaceholderSeq = 0;
  sctx.pendingEditPromise = null;
  sctx.pendingCompileWaiter = null;
  sctx.pendingImageBlobId = '';
  sctx.pendingImageName = '';
  sctx.pendingImageMime = '';
  sctx.directMediaJobGen += 1;
  sctx.directMediaAbort = null;
  sctx.cachedArchSkillText = null;
  sctx.createOpenEntries = [];
  sctx.createMediaEntries = [];
  sctx.createEntrySeq = 1;
  sctx.sampleAduReqGen += 1;
  sctx.submitCreatePromptInFlight = false;
  sctx.submitCreateMediaInFlight = false;
  sctx.submitCreateOpenInFlight = false;
  sctx.roboticsOpGen += 1;
  sctx.roboticsJointSeq += 1;
  sctx.roboticsStateProbedGen = -1;
  sctx.roboticsPickerOpen = false;
  sctx.pendingRoboticsRecordingUrl = '';
  sctx.pendingRoboticsRecordingBlobId = '';
  sctx.pendingRoboticsRecordingName = '';
  sctx.activeModelRecordingUrl = '';
  sctx.animationOpGen += 1;
  sctx.pendingAnimationName = '';
  sctx.pendingVariantName = '';
}
