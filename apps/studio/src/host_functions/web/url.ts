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

import {MAX_NAV_SESSION_ENTRIES} from './constants.ts';
import {ctx, isLoopbackUrl, navSessionCache, read, rt, showToast} from './state.ts';

export function isAllowedBridgeParam(raw) {
  const s = String(raw || '').trim();
  if (!s) return false;
  try {
    const base = typeof window !== 'undefined' && window.location && window.location.href ? window.location.href : 'http://127.0.0.1/';
    const origin = typeof window !== 'undefined' && window.location && window.location.origin ? window.location.origin : '';
    const u = new URL(s, base);
    if (u.protocol === 'https:') return true;
    if (u.protocol === 'http:') return isLoopbackUrl(u.href) || (Boolean(origin) && origin !== 'null' && u.origin === origin);
    return false;
  } catch {
    return false;
  }
}

export function resolveModelParamUrl(raw, opts) {
  const allowExternalJs = Boolean(opts && opts.allowExternalJs);
  const s = String(raw || '').trim();
  if (!s) throw new Error('Model URL is empty');
  const base = typeof window !== 'undefined' && window.location && window.location.href ? window.location.href : 'http://127.0.0.1/';
  const origin = typeof window !== 'undefined' && window.location && window.location.origin ? window.location.origin : '';
  const u = new URL(s, base);
  if (u.protocol !== 'https:' && u.protocol !== 'http:') {
    throw new Error('Model URL must use https://, http://localhost, or a same-origin path');
  }
  const sameOrigin = Boolean(origin) && origin !== 'null' && u.origin === origin;
  if (u.protocol === 'http:' && !sameOrigin && !isLoopbackUrl(u.href)) {
    throw new Error('Model URL must use https://, http://localhost, or a same-origin path');
  }
  const lowerPath = u.pathname.toLowerCase();
  const seg = u.pathname.split('/').filter(Boolean).pop() || 'model.glb';
  let name = seg;
  try {
    name = decodeURIComponent(seg);
  } catch {
    name = seg;
  }
  if (lowerPath.endsWith('.glb') || lowerPath.endsWith('.gltf')) {
    return {url: u.href, kind: 'glb', name};
  }
  if (lowerPath.endsWith('.js') || lowerPath.endsWith('.mjs')) {
    if (!sameOrigin && !allowExternalJs) {
      throw new Error('External .js URLs are not allowed; use .glb/.gltf or same-origin .js');
    }
    return {url: u.href, kind: 'js', name};
  }
  throw new Error('Unsupported model URL (expected .glb, .gltf, or .js)');
}

export function resolveConfigParamUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) throw new Error('Config URL is empty');
  const base = typeof window !== 'undefined' && window.location && window.location.href ? window.location.href : 'http://127.0.0.1/';
  const origin = typeof window !== 'undefined' && window.location && window.location.origin ? window.location.origin : '';
  const u = new URL(s, base);
  if (u.protocol !== 'https:' && u.protocol !== 'http:') {
    throw new Error('Config URL must use https://, http://localhost, or a same-origin path');
  }
  const sameOrigin = Boolean(origin) && origin !== 'null' && u.origin === origin;
  if (u.protocol === 'http:' && !sameOrigin && !isLoopbackUrl(u.href)) {
    throw new Error('Config URL must use https://, http://localhost, or a same-origin path');
  }
  if (!u.pathname.toLowerCase().endsWith('.json')) {
    throw new Error('Unsupported config URL (expected .json)');
  }
  return u.href;
}

export function parseStudioUrl() {
  const searchRaw = String((typeof window !== 'undefined' && window.location && window.location.search) || '');
  const hashRaw = String((typeof window !== 'undefined' && window.location && window.location.hash) || '').replace(/^#/, '');
  const sp = new URLSearchParams(searchRaw);
  const hp = new URLSearchParams(hashRaw);
  const rawBridge = String(sp.get('bridge') || '').trim();
  const bridge = rawBridge && isAllowedBridgeParam(rawBridge) ? rawBridge : '';
  const invalidBridge = Boolean(rawBridge) && !bridge;
  const demo = String(sp.get('demo') || hp.get('p') || '').trim();
  const model = String(sp.get('model') || '').trim();
  const config = String(sp.get('config') || '').trim();
  const sceneCode = hp.get('s') || '';
  return {
    bridge,
    invalidBridge,
    demo,
    model,
    config,
    sceneCode,
    hasScene: Boolean(sceneCode || model || demo),
  };
}

export function syncDocumentTitle() {
  if (typeof document === 'undefined') return;
  try {
    const hasModel = Boolean(read('hasModel', false));
    const rawTitle = String(read('title', '') || '').trim();
    document.title =
      hasModel && rawTitle && rawTitle !== 'Three-Live Studio'
        ? rawTitle + ' — Three-Live Studio'
        : 'Three-Live Studio';
  } catch {
    // Ignore read-only document stubs.
  }
}

export function collectPinnedNavBlobUrls() {
  const pinned = new Set();
  for (const entry of navSessionCache.values()) {
    const urls = entry && entry.snap && Array.isArray(entry.snap.blobUrls) ? entry.snap.blobUrls : [];
    for (const u of urls) {
      if (u) pinned.add(u);
    }
  }
  return pinned;
}

function pruneNavSessionCache() {
  while (navSessionCache.size > MAX_NAV_SESSION_ENTRIES) {
    let evictKey = null;
    for (const k of navSessionCache.keys()) {
      if (k !== ctx.activeLocalNavId) {
        evictKey = k;
        break;
      }
    }
    if (evictKey === null) break;
    const old = navSessionCache.get(evictKey);
    navSessionCache.delete(evictKey);
    const oldUrls = old && old.snap && Array.isArray(old.snap.blobUrls) ? old.snap.blobUrls : [];
    if (oldUrls.length > 0) {
      const keep = collectPinnedNavBlobUrls();
      for (const u of ctx.activeSceneBlobUrls) keep.add(u);
      for (const u of oldUrls) {
        if (u && !keep.has(u)) {
          try {
            URL.revokeObjectURL(u);
          } catch {
            // Ignore.
          }
        }
      }
    }
  }
}

export function refreshCurrentLocalNavSnapshot() {
  if (ctx.activeLocalNavId <= 0 || !read('hasModel', false)) return;
  if (!navSessionCache.has(ctx.activeLocalNavId)) return;
  const prev = navSessionCache.get(ctx.activeLocalNavId);
  navSessionCache.set(ctx.activeLocalNavId, {...prev, snap: rt.captureSceneSnapshot()});
}

export function computeNavKey(parsed, navState) {
  if (parsed && parsed.hasScene) {
    return (
      'url:' +
      String(parsed.model || '') +
      '|' +
      String(parsed.config || '') +
      '|' +
      String(parsed.demo || '') +
      '|' +
      String(parsed.sceneCode || '')
    );
  }
  if (navState && navState.studioNav === 'scene') {
    if (navState.kind === 'local' && navState.navId) {
      return 'local:' + String(navState.navId);
    }
    if (navState.kind === 'bridge') {
      return 'bridge:' + String(navState.bridgeUrl || '');
    }
  }
  return 'home';
}

export function pushLocalNavEntry() {
  const snap = rt.captureSceneSnapshot();
  const navId = ctx.navNextId++;
  navSessionCache.set(navId, {kind: 'local', snap});
  ctx.activeLocalNavId = navId;
  pruneNavSessionCache();
  updateStudioUrl({
    clearScene: true,
    push: true,
    navState: {
      studioNav: 'scene',
      kind: 'local',
      navId,
      title: String(read('title', '') || ''),
    },
  });
}

export function updateStudioUrl(opts) {
  const o = opts || {};
  let navState = o.navState && typeof o.navState === 'object' ? o.navState : null;
  if (!navState) {
    if (o.demo) navState = {studioNav: 'scene', kind: 'demo', demo: String(o.demo)};
    else if (o.model) {
      navState = {
        studioNav: 'scene',
        kind: 'url',
        model: String(o.model),
        ...(o.config ? {config: String(o.config)} : {}),
      };
    } else if (o.sceneCode) navState = {studioNav: 'scene', kind: 'shared'};
    else if (o.clearScene) navState = {studioNav: 'home'};
  }
  if (!navState || navState.kind !== 'local') {
    ctx.activeLocalNavId = 0;
  } else if (navState.navId) {
    ctx.activeLocalNavId = navState.navId;
  }
  if (typeof window === 'undefined' || !window.location || !window.location.href || typeof history === 'undefined') {
    syncDocumentTitle();
    return;
  }
  try {
    const curPath =
      String(window.location.pathname || '') +
      String(window.location.search || '') +
      String(window.location.hash || '');
    const u = new URL(window.location.href);
    if (o.clearScene || o.demo !== undefined || o.model !== undefined || o.sceneCode !== undefined) {
      u.searchParams.delete('demo');
      u.searchParams.delete('model');
      u.searchParams.delete('config');
      const hp = new URLSearchParams(String(u.hash || '').replace(/^#/, ''));
      hp.delete('p');
      hp.delete('s');
      u.hash = hp.toString() ? '#' + hp.toString() : '';
    }
    if (o.demo) u.searchParams.set('demo', String(o.demo));
    if (o.model) u.searchParams.set('model', String(o.model));
    if (o.config) u.searchParams.set('config', String(o.config));
    if (o.sceneCode) {
      const hp = new URLSearchParams(String(u.hash || '').replace(/^#/, ''));
      hp.delete('s');
      const rest = hp.toString();
      u.hash = '#' + (rest ? rest + '&' : '') + 's=' + String(o.sceneCode);
    }
    const next = u.pathname + (u.searchParams.toString() ? '?' + u.searchParams.toString() : '') + u.hash;
    const curState = history.state && typeof history.state === 'object' ? history.state : null;
    let shouldPush = Boolean(o.push);
    if (shouldPush && next === curPath) {
      if (navState && navState.studioNav === 'home' && curState && curState.studioNav === 'home') {
        ctx.activeNavKey = 'home';
        syncDocumentTitle();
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
    if (shouldPush && typeof history.pushState === 'function') {
      history.pushState(navState, '', next);
    } else if (typeof history.replaceState === 'function') {
      history.replaceState(navState, '', next);
    }
    ctx.activeNavKey = computeNavKey(parseStudioUrl(), navState);
  } catch {
    // Ignore history errors in opaque/sandboxed origins.
  }
  syncDocumentTitle();
}

export async function handleHistoryNavigation(stateObj) {
  const parsed = parseStudioUrl();
  const navState =
    stateObj && typeof stateObj === 'object'
      ? stateObj
      : typeof history !== 'undefined' && history.state && typeof history.state === 'object'
        ? history.state
        : null;
  const targetKey = computeNavKey(parsed, navState);
  if (targetKey === ctx.activeNavKey) return;
  refreshCurrentLocalNavSnapshot();
  rt.clearPendingCompile();
  if (parsed.hasScene) {
    ctx.activeNavKey = targetKey;
    ctx.activeLocalNavId = 0;
    await rt.openFromHash();
    syncDocumentTitle();
    return;
  }
  if (navState && navState.studioNav === 'scene' && navState.kind === 'local' && navState.navId) {
    const entry = navSessionCache.get(navState.navId);
    if (entry && entry.snap) {
      ctx.hashLoadGen += 1;
      ctx.activeNavKey = targetKey;
      ctx.activeLocalNavId = navState.navId;
      rt.restoreSceneSnapshot(entry.snap, {fromHistory: true});
      syncDocumentTitle();
      return;
    }
    rt.closeProjectToHome({pushHistory: false, replaceHistory: true});
    showToast('Local model is no longer cached in this tab');
    return;
  }
  if (navState && navState.studioNav === 'scene' && navState.kind === 'bridge') {
    ctx.hashLoadGen += 1;
    ctx.activeNavKey = targetKey;
    ctx.activeLocalNavId = 0;
    const targetBridge = String(navState.bridgeUrl || read('bridgeUrl', '') || '');
    const ok = await rt.connectBridge(targetBridge, true, false, {fromHistory: true});
    if (!ok || !read('hasModel', false)) {
      rt.closeProjectToHome({pushHistory: false, replaceHistory: false});
    }
    return;
  }
  rt.closeProjectToHome({pushHistory: false, replaceHistory: false});
}
