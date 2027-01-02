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
 * Cross-platform same-route navigation built on `Aether.router` (`A8`).
 *
 * Router `state` stores only `{studioNav, kind, navId, bridgeUrl}`. Heavy scene
 * snapshots (scripts, local version trees, blob URLs) remain in host memory
 * keyed by `navId` and are tracked via the bounded LRU `navSessionCache` here
 * so nothing over AetherUX's 256 KB RPC limit crosses the boundary.
 */

import {MAX_NAV_SESSION_ENTRIES} from './bridge_setup.mjs';
import {
  asStr,
  callHost,
  getRouter,
  isBridgeProjectActive,
  readBool,
  readStr,
  sctx,
  showToast,
  sreg,
  write,
} from './studio_store.mjs';
import {
  getQueryParam,
  normalizeAllowedBridgeParam,
  parseQueryPairs,
  serializeQueryPairs,
} from './url_utils.mjs';

export const navSessionCache = new Map();

export function currentUrlEnv() {
  const router = getRouter();
  const loc = router && typeof router.location === 'function' ? router.location() : null;
  const search = loc && typeof loc.search === 'string' ? loc.search : '';
  const hash = loc && typeof loc.hash === 'string' ? loc.hash : '';
  const pathname = loc && typeof loc.pathname === 'string' ? loc.pathname : '';
  let href = sctx.href || '';
  if (sctx.origin && sctx.origin !== 'null' && pathname) {
    href = sctx.origin + pathname + search + hash;
  }
  return {
    origin: sctx.origin || '',
    href,
    pathname,
    search,
    hash,
    state: loc && loc.state && typeof loc.state === 'object' ? loc.state : null,
  };
}

export function parseStudioUrl(locOverride) {
  const env = currentUrlEnv();
  const searchRaw = locOverride && typeof locOverride.search === 'string' ? locOverride.search : env.search;
  const hashRaw = String(
    locOverride && typeof locOverride.hash === 'string' ? locOverride.hash : env.hash,
  ).replace(/^#/, '');
  const rawBridge = asStr(getQueryParam(searchRaw, 'bridge'), '');
  const trimmedBridge = rawBridge.trim();
  const bridge = rawBridge ? normalizeAllowedBridgeParam(rawBridge, env) : '';
  const invalidBridge = Boolean(trimmedBridge || rawBridge) && !bridge;
  const demo = asStr(getQueryParam(searchRaw, 'demo') || getQueryParam(hashRaw, 'p'), '').trim();
  const model = asStr(getQueryParam(searchRaw, 'model'), '').trim();
  const config = asStr(getQueryParam(searchRaw, 'config'), '').trim();
  const recording = asStr(getQueryParam(searchRaw, 'recording'), '').trim();
  const animation = asStr(getQueryParam(searchRaw, 'animation') || getQueryParam(hashRaw, 'animation'), '').trim();
  const variant = asStr(getQueryParam(searchRaw, 'variant') || getQueryParam(hashRaw, 'variant'), '').trim();
  const sceneCode = asStr(getQueryParam(hashRaw, 's'), '');
  return {
    bridge,
    invalidBridge,
    demo,
    model,
    config,
    recording,
    animation,
    variant,
    sceneCode,
    hasScene: Boolean(sceneCode || model || demo),
  };
}

export function computeDocumentTitle() {
  const hasModel = readBool('hasModel', false);
  const rawTitle = readStr('title', '').trim();
  return hasModel && rawTitle && rawTitle !== 'Three-Live Studio'
    ? rawTitle + ' — Three-Live Studio'
    : 'Three-Live Studio';
}

export function syncDocumentTitle() {
  const title = computeDocumentTitle();
  void callHost('studio.host.viewport', {op: 'syncTitle', title}).catch(() => {});
  return title;
}

function sanitizeNavState(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const out = {};
  if (raw.studioNav === 'home' || raw.studioNav === 'scene') out.studioNav = raw.studioNav;
  if (typeof raw.kind === 'string' && raw.kind) out.kind = raw.kind;
  if (typeof raw.navId === 'number' && Number.isFinite(raw.navId) && raw.navId > 0) {
    out.navId = raw.navId;
  }
  if (typeof raw.bridgeUrl === 'string' && raw.bridgeUrl) out.bridgeUrl = raw.bridgeUrl;
  return Object.keys(out).length > 0 ? out : null;
}

export function computeNavKey(parsed, navState) {
  if (parsed && parsed.hasScene) {
    return (
      'url:' +
      asStr(parsed.model, '') +
      '|' +
      asStr(parsed.config, '') +
      '|' +
      asStr(parsed.recording, '') +
      '|' +
      asStr(parsed.demo, '') +
      '|' +
      asStr(parsed.sceneCode, '')
    );
  }
  if (navState && navState.studioNav === 'scene') {
    if (navState.kind === 'local' && navState.navId) {
      return 'local:' + String(navState.navId);
    }
    if (navState.kind === 'bridge') {
      return 'bridge:' + asStr(navState.bridgeUrl, '');
    }
  }
  return 'home';
}

export function syncResumeLocalState() {
  let lastEntry = null;
  for (const entry of navSessionCache.values()) {
    if (entry && entry.kind === 'local' && entry.navId > 0) {
      lastEntry = entry;
    }
  }
  if (lastEntry) {
    sctx.resumeLocalNavId = lastEntry.navId;
    const label = asStr(lastEntry.title, '').trim();
    write('resumeLocalTitle', label && label !== 'Three-Live Studio' ? label : 'scene');
  } else {
    sctx.resumeLocalNavId = 0;
    write('resumeLocalTitle', '');
  }
}

export function hasUnsavedStudioWork() {
  if (!readBool('hasModel', false)) return false;
  if (
    readBool('isEditing', false) ||
    readBool('frameAutoBusy', false) ||
    readBool('createMediaBusy', false)
  ) {
    return true;
  }
  if (isBridgeProjectActive()) return false;
  if (readBool('canUndo', false) || sctx.localPatchUndoDepth > 0) return true;
  const demoId = readStr('activeDemoId', '').trim();
  const inlineCode = readStr('inlineCode', '').trim();
  const urlBacked = readBool('urlBackedScript', false);
  return Boolean(inlineCode && !demoId && !urlBacked);
}

function pruneNavSessionCache() {
  const evicted = [];
  while (navSessionCache.size > MAX_NAV_SESSION_ENTRIES) {
    let evictKey = null;
    for (const k of navSessionCache.keys()) {
      if (k !== sctx.activeLocalNavId) {
        evictKey = k;
        break;
      }
    }
    if (evictKey === null) break;
    navSessionCache.delete(evictKey);
    evicted.push(evictKey);
  }
  if (evicted.length > 0) {
    void callHost('studio.host.snapshot', {op: 'release', ids: evicted}).catch(() => {});
  }
  syncResumeLocalState();
}

export function refreshCurrentLocalNavSnapshot() {
  if (sctx.activeLocalNavId <= 0 || !readBool('hasModel', false)) return Promise.resolve();
  if (!navSessionCache.has(sctx.activeLocalNavId)) return Promise.resolve();
  const navId = sctx.activeLocalNavId;
  const prev = navSessionCache.get(navId);
  navSessionCache.delete(navId);
  navSessionCache.set(navId, {...prev, title: readStr('title', '')});
  syncResumeLocalState();
  return callHost('studio.host.snapshot', {op: 'capture', navId}).catch(() => {});
}

export async function captureLocalSnapshotBeforeClose() {
  if (!readBool('hasModel', false) || isBridgeProjectActive()) return;
  if (sctx.activeLocalNavId > 0 && navSessionCache.has(sctx.activeLocalNavId)) {
    await refreshCurrentLocalNavSnapshot();
    return;
  }
  if (!hasUnsavedStudioWork()) return;
  const navId = sctx.navNextId++;
  await callHost('studio.host.snapshot', {op: 'capture', navId}).catch(() => {});
  navSessionCache.set(navId, {kind: 'local', navId, title: readStr('title', '')});
  pruneNavSessionCache();
}

export function requestGoHome() {
  if (!readBool('hasModel', false)) return false;
  if (hasUnsavedStudioWork()) {
    write('leaveConfirmOpen', true);
    return false;
  }
  if (typeof sreg.closeProject === 'function') {
    void sreg.closeProject();
  }
  return true;
}

export function confirmLeaveHome() {
  write('leaveConfirmOpen', false);
  if (typeof sreg.closeProject === 'function') {
    return sreg.closeProject();
  }
  return Promise.resolve();
}

export async function resumeLocalScene() {
  const navId = sctx.resumeLocalNavId;
  if (navId <= 0 || !navSessionCache.has(navId)) {
    syncResumeLocalState();
    return false;
  }
  const res = await callHost('studio.host.snapshot', {op: 'restore', navId}).catch(() => null);
  if (res && res.restored) {
    const entry = navSessionCache.get(navId);
    if (entry) {
      navSessionCache.delete(navId);
      navSessionCache.set(navId, entry);
    }
    sctx.hashLoadGen += 1;
    sctx.activeLocalNavId = navId;
    if (typeof sreg.syncLifecycleFromRestore === 'function') {
      sreg.syncLifecycleFromRestore(res);
    }
    updateStudioUrl({
      clearScene: true,
      push: true,
      navState: {studioNav: 'scene', kind: 'local', navId},
    });
    syncResumeLocalState();
    return true;
  }
  navSessionCache.delete(navId);
  syncResumeLocalState();
  showToast('Local model is no longer cached in this tab');
  return false;
}

export async function pushLocalNavEntry() {
  const navId = sctx.navNextId++;
  await callHost('studio.host.snapshot', {op: 'capture', navId});
  registerLocalNavEntry(navId);
  return navId;
}

export function registerLocalNavEntry(navId) {
  const id = Number(navId);
  if (!Number.isFinite(id) || id <= 0) return;
  if (id >= sctx.navNextId) sctx.navNextId = id + 1;
  navSessionCache.delete(id);
  navSessionCache.set(id, {kind: 'local', navId: id, title: readStr('title', '')});
  sctx.activeLocalNavId = id;
  pruneNavSessionCache();
  updateStudioUrl({
    clearScene: true,
    push: true,
    navState: {studioNav: 'scene', kind: 'local', navId: id},
  });
}

function buildUpdatedHash(curHash, clearScene, sceneCode) {
  const pairs = parseQueryPairs(String(curHash || '').replace(/^#/, ''));
  const kept = clearScene || sceneCode !== undefined
    ? pairs.filter((p) => p[0] !== 'p' && p[0] !== 's')
    : pairs.slice();
  const rest = serializeQueryPairs(kept);
  if (sceneCode) {
    return '#' + (rest ? rest + '&' : '') + 's=' + String(sceneCode);
  }
  return rest ? '#' + rest : '';
}

function buildUpdatedSearchPreview(curSearch, queryPatch) {
  const pairs = parseQueryPairs(curSearch);
  const out = [];
  const keys = Object.keys(queryPatch);
  const handled = new Set();
  for (let i = 0; i < pairs.length; i++) {
    const k = pairs[i][0];
    if (Object.prototype.hasOwnProperty.call(queryPatch, k)) {
      const v = queryPatch[k];
      if (v === null) continue;
      if (v === undefined) {
        out.push(pairs[i]);
      } else if (!handled.has(k)) {
        handled.add(k);
        out.push([k, String(v)]);
      }
    } else {
      out.push(pairs[i]);
    }
  }
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const v = queryPatch[k];
    if (v !== null && v !== undefined && !handled.has(k)) {
      out.push([k, String(v)]);
    }
  }
  const s = serializeQueryPairs(out);
  return s ? '?' + s : '';
}

export function updateStudioUrl(opts) {
  const o = opts || {};
  let rawState = o.navState && typeof o.navState === 'object' ? o.navState : null;
  if (!rawState) {
    if (o.demo) rawState = {studioNav: 'scene', kind: 'demo'};
    else if (o.model) rawState = {studioNav: 'scene', kind: 'url'};
    else if (o.sceneCode) rawState = {studioNav: 'scene', kind: 'shared'};
    else if (o.clearScene) rawState = {studioNav: 'home'};
  }
  const navState = sanitizeNavState(rawState);
  if (!navState || navState.kind !== 'local') {
    sctx.activeLocalNavId = 0;
  } else if (navState.navId) {
    sctx.activeLocalNavId = navState.navId;
  }
  const title = syncDocumentTitle();
  const router = getRouter();
  if (!router || typeof router.location !== 'function') {
    return;
  }
  try {
    const loc = router.location() || {};
    const curSearch = typeof loc.search === 'string' ? (loc.search === '?' ? '' : loc.search) : '';
    const curHash = typeof loc.hash === 'string' ? (loc.hash === '#' ? '' : loc.hash) : '';
    const curState = loc.state && typeof loc.state === 'object' ? loc.state : null;
    const clearScene = Boolean(
      o.clearScene || o.demo !== undefined || o.model !== undefined || o.sceneCode !== undefined,
    );
    const queryPatch = {};
    if (clearScene) {
      queryPatch.demo = null;
      queryPatch.model = null;
      queryPatch.config = null;
      queryPatch.recording = null;
    }
    if (o.demo) queryPatch.demo = String(o.demo);
    if (o.model) queryPatch.model = String(o.model);
    if (o.config) queryPatch.config = String(o.config);
    if (o.recording) queryPatch.recording = String(o.recording);
    const nextSearch = buildUpdatedSearchPreview(curSearch, queryPatch);
    const nextHash = clearScene ? buildUpdatedHash(curHash, true, o.sceneCode) : curHash;
    const sameUrl = nextSearch === curSearch && nextHash === curHash;

    let shouldPush = Boolean(o.push);
    if (shouldPush && sameUrl) {
      if (navState && navState.studioNav === 'home' && curState && curState.studioNav === 'home') {
        sctx.activeNavKey = 'home';
        return;
      }
      if (
        navState &&
        navState.studioNav === 'scene' &&
        navState.kind !== 'local' &&
        curState &&
        curState.studioNav === 'scene' &&
        curState.kind === navState.kind
      ) {
        shouldPush = false;
      }
    }
    const updateOpts = {state: navState, title};
    if (Object.keys(queryPatch).length > 0) updateOpts.query = queryPatch;
    if (clearScene) updateOpts.hash = nextHash ? nextHash : null;

    if (shouldPush && typeof router.pushLocation === 'function') {
      router.pushLocation(updateOpts);
    } else if (typeof router.replaceLocation === 'function') {
      router.replaceLocation(updateOpts);
    }
    const afterLoc = router.location() || {search: nextSearch, hash: nextHash};
    sctx.activeNavKey = computeNavKey(parseStudioUrl(afterLoc), navState);
  } catch {
    // Ignore history errors in opaque/sandboxed origins.
  }
}

export async function handleHistoryNavigation(locOverride, stateOverride) {
  const router = getRouter();
  const loc = locOverride || (router && typeof router.location === 'function' ? router.location() : null);
  const parsed = parseStudioUrl(loc || undefined);
  const navState =
    stateOverride !== undefined
      ? (stateOverride && typeof stateOverride === 'object' ? stateOverride : null)
      : loc && loc.state && typeof loc.state === 'object'
        ? loc.state
        : null;
  const targetKey = computeNavKey(parsed, navState);
  if (targetKey === sctx.activeNavKey) return;

  await refreshCurrentLocalNavSnapshot();
  await callHost('studio.host.snapshot', {op: 'clearPending'}).catch(() => {});

  if (parsed.hasScene) {
    sctx.activeNavKey = targetKey;
    sctx.activeLocalNavId = 0;
    if (typeof sreg.openFromHash === 'function') {
      await sreg.openFromHash();
    }
    syncDocumentTitle();
    return;
  }
  if (navState && navState.studioNav === 'scene' && navState.kind === 'local' && navState.navId) {
    if (navSessionCache.has(navState.navId)) {
      const res = await callHost('studio.host.snapshot', {
        op: 'restore',
        navId: navState.navId,
        fromHistory: true,
      }).catch(() => null);
      if (res && res.restored) {
        const entry = navSessionCache.get(navState.navId);
        if (entry) {
          navSessionCache.delete(navState.navId);
          navSessionCache.set(navState.navId, entry);
        }
        sctx.hashLoadGen += 1;
        sctx.activeNavKey = targetKey;
        sctx.activeLocalNavId = navState.navId;
        if (typeof sreg.syncLifecycleFromRestore === 'function') {
          sreg.syncLifecycleFromRestore(res);
        }
        syncDocumentTitle();
        return;
      }
      navSessionCache.delete(navState.navId);
      syncResumeLocalState();
    }
    if (typeof sreg.closeProjectToHome === 'function') {
      await sreg.closeProjectToHome({pushHistory: false, replaceHistory: true});
    }
    showToast('Local model is no longer cached in this tab');
    return;
  }
  if (navState && navState.studioNav === 'scene' && navState.kind === 'bridge') {
    sctx.hashLoadGen += 1;
    sctx.activeNavKey = targetKey;
    sctx.activeLocalNavId = 0;
    const targetBridge = asStr(navState.bridgeUrl, '') || readStr('bridgeUrl', '');
    const ok =
      typeof sreg.connectBridge === 'function'
        ? await sreg.connectBridge(targetBridge, true, false, {fromHistory: true})
        : false;
    if (!ok || !readBool('hasModel', false)) {
      if (typeof sreg.closeProjectToHome === 'function') {
        await sreg.closeProjectToHome({pushHistory: false, replaceHistory: false});
      }
    }
    return;
  }
  if (typeof sreg.closeProjectToHome === 'function') {
    await sreg.closeProjectToHome({pushHistory: false, replaceHistory: false});
  }
}

export function subscribeNavigation() {
  if (sctx.navUnsub) return;
  const router = getRouter();
  if (!router || typeof router.onLocationChange !== 'function') return;
  sctx.navUnsub = router.onLocationChange((loc, info) => {
    if (info && info.source && info.source !== 'pop') return;
    void handleHistoryNavigation(loc);
  });
}

export function clearNavSessionCache() {
  navSessionCache.clear();
  sctx.activeLocalNavId = 0;
  sctx.resumeLocalNavId = 0;
  sctx.activeNavKey = '';
  sctx.navNextId = 1;
  write('resumeLocalTitle', '');
}
