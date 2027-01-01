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

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

import {
  S4A_MIGRATED_HANDLERS,
  readHostSource,
} from './_test_host_loader.mjs';
import {connectBridge, openProjectEvents, scheduleBridgeContextSync, startBridgeEdit} from '../src/lib/bridge_client.mjs';
import {MAX_NAV_SESSION_ENTRIES} from '../src/lib/bridge_setup.mjs';
import {
  clearNavSessionCache,
  handleHistoryNavigation,
  parseStudioUrl,
  pushLocalNavEntry,
  subscribeNavigation,
} from '../src/lib/navigation.mjs';
import {applyProject, closeProjectToHome, onSceneLoaded} from '../src/lib/project_lifecycle.mjs';
import {fetchModelSidecarConfig, openModelFromUrl} from '../src/lib/scene_open.mjs';
import {hideSelectedMeshes, onMeshClick, removeSelection} from '../src/lib/selection.mjs';
import {deriveSidecarUrl} from '../src/lib/sidecar_config.mjs';
import {bootStudio, dispatchHostEvent, stopHostEventListener, subscribeHostEvents} from '../src/lib/studio_boot.mjs';
import {resetStudioControllerState, sctx, setStudioRuntimeAdapter, sreg} from '../src/lib/studio_store.mjs';
import {
  apiUrl,
  isAllowedBridgeParam,
  normalizeAllowedBridgeParam,
  normalizeBaseUrl,
  parseHttpUrl,
  resolveConfigParamUrl,
  resolveModelParamUrl,
  utf8ByteLength,
} from '../src/lib/url_utils.mjs';
import {applySolarMeta, mergeSolarMeta} from '../src/lib/viewer_state.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_ROOT = path.resolve(__dirname, '..');

function makeInMemoryAdapter({
  hostHandlers = {},
  fetchFn = null,
  subscribeFn = null,
  initialLoc = {pathname: '/studio/', search: '', hash: '', origin: 'https://example.com', href: 'https://example.com/studio/', state: null},
} = {}) {
  const state = new Map();
  const writeLog = [];
  const hostCalls = [];
  const subCalls = [];
  const routerHistory = [{...initialLoc}];
  let routerIdx = 0;
  const routerListeners = new Set();

  const applyRouter = (opts, push) => {
    const cur = routerHistory[routerIdx];
    const u = new URL(cur.href);
    if (opts && opts.query) {
      for (const [k, v] of Object.entries(opts.query)) {
        if (v === null) u.searchParams.delete(k);
        else u.searchParams.set(k, String(v));
      }
    }
    if (opts && opts.hash !== undefined) {
      u.hash = opts.hash ? (String(opts.hash).startsWith('#') ? String(opts.hash) : '#' + String(opts.hash)) : '';
    }
    const next = {
      pathname: u.pathname,
      search: u.search,
      hash: u.hash,
      origin: u.origin,
      href: u.href,
      state: opts && opts.state !== undefined ? opts.state : cur.state,
    };
    if (push) {
      routerHistory.splice(routerIdx + 1);
      routerHistory.push(next);
      routerIdx = routerHistory.length - 1;
    } else {
      routerHistory[routerIdx] = next;
    }
    const source = push ? 'push' : 'replace';
    for (const fn of routerListeners) fn(next, {source});
  };

  const router = {
    location: () => routerHistory[routerIdx],
    pushLocation: (opts) => applyRouter(opts, true),
    replaceLocation: (opts) => applyRouter(opts, false),
    onLocationChange: (fn) => {
      routerListeners.add(fn);
      return () => routerListeners.delete(fn);
    },
    emit: (loc, source) => {
      for (const fn of routerListeners) fn(loc, {source});
    },
  };

  const adapter = {
    read: (k) => state.get(k),
    write: (k, v) => {
      state.set(k, v);
      writeLog.push([k, v]);
    },
    batch: (fn) => fn(),
    host: async (name, args) => {
      hostCalls.push({name, args});
      if (hostHandlers[name]) return await hostHandlers[name](args || {});
      return {};
    },
    router,
    fetch: fetchFn || (async () => new Response('Not found', {status: 404})),
    subscribe: (opts) => {
      subCalls.push(opts);
      if (subscribeFn) return subscribeFn(opts);
      return () => {};
    },
  };
  resetStudioControllerState();
  clearNavSessionCache();
  setStudioRuntimeAdapter(adapter);
  sctx.platform = 'android';
  sctx.origin = initialLoc.origin || '';
  sctx.href = initialLoc.href || '';
  sctx.baseHref = initialLoc.href || '';
  return {state, writeLog, hostCalls, subCalls, router, routerHistory, adapter};
}

test('url_utils.mjs and deriveSidecarUrl work without global URL/URLSearchParams/TextEncoder (Boa parity)', () => {
  const prevURL = globalThis.URL;
  const prevUSP = globalThis.URLSearchParams;
  const prevTE = globalThis.TextEncoder;
  const prevTD = globalThis.TextDecoder;
  globalThis.URL = undefined;
  globalThis.URLSearchParams = undefined;
  globalThis.TextEncoder = undefined;
  globalThis.TextDecoder = undefined;
  try {
    assert.equal(utf8ByteLength('hello'), 5);
    assert.equal(utf8ByteLength('é€😀'), 2 + 3 + 4);
    assert.equal(normalizeBaseUrl('  http://127.0.0.1:4310/// '), 'http://127.0.0.1:4310');
    assert.equal(apiUrl('http://127.0.0.1:4310/', '/health'), 'http://127.0.0.1:4310/health');
    const parsed = parseHttpUrl('../models/house.glb?v=1#top', 'https://example.com/a/b/index.html');
    assert.equal(parsed.href, 'https://example.com/a/models/house.glb?v=1#top');
    assert.equal(
      deriveSidecarUrl('./villa.glb?v=2#frag', 'https://example.com/studio/'),
      'https://example.com/studio/villa.studio.json',
    );
    assert.equal(
      resolveConfigParamUrl('./custom.json', {href: 'https://example.com/studio/', origin: 'https://example.com'}),
      'https://example.com/studio/custom.json',
    );
    assert.equal(
      resolveModelParamUrl('./home.glb', {}, {href: 'https://example.com/studio/', origin: 'https://example.com'}).name,
      'home.glb',
    );
    assert.equal(isAllowedBridgeParam('http://127.0.0.1:4310'), true);
    assert.equal(isAllowedBridgeParam('http://evil.example:4310'), false);
    assert.equal(isAllowedBridgeParam('https://bridge.example.com'), true);
  } finally {
    globalThis.URL = prevURL;
    globalThis.URLSearchParams = prevUSP;
    globalThis.TextEncoder = prevTE;
    globalThis.TextDecoder = prevTD;
  }
});

test('S2 solar invariants: merge viewer.solar over GLB, northYawDeg-only, optional northYaw, hasSolar written last', async () => {
  const {state, writeLog} = makeInMemoryAdapter({
    hostHandlers: {
      'studio.host.sceneLoaded': ({phase}) =>
        phase === 'read' ? {hasViewportModel: true, sceneBookmarkNames: [], savedBookmarks: []} : {queuedReplayPatches: []},
    },
  });
  try {
    // 1. mergeSolarMeta keeps GLB lat/lon while applying viewer northYawDeg-only override.
    const merged = mergeSolarMeta({latitude: 37.8, longitude: -122.25, northYawDeg: 10}, {northYawDeg: 116.5});
    assert.deepEqual(merged, {latitude: 37.8, longitude: -122.25, northYawDeg: 116.5});

    // 2. Optional northYaw stays '' when omitted; explicit 0 becomes '0'.
    writeLog.length = 0;
    assert.equal(applySolarMeta({latitude: 37.8, longitude: -122.25}, false), true);
    assert.equal(state.get('northYaw'), '');
    assert.equal(state.get('solarTz'), -8, 'omitted tzOffsetHours should derive from site longitude');
    const latIdx = writeLog.findIndex(([k]) => k === 'solarLatitude');
    const hsIdx = writeLog.findIndex(([k]) => k === 'hasSolar');
    assert.ok(latIdx >= 0 && hsIdx > latIdx, 'hasSolar must be written after solarLatitude');
    assert.equal(state.get('hasSolar'), true);

    assert.equal(applySolarMeta({latitude: 37.8, longitude: -122.25, northYawDeg: 0}, false), true);
    assert.equal(state.get('northYaw'), '0');

    // 3. onSceneLoaded applies northYawDeg-only viewer.solar on top of raw GLB solar without wiping coords.
    state.set('hasSolar', false);
    sctx.lastViewerConfig = {solar: {northYawDeg: 45}};
    sctx.activeSceneThreeLiveApplied = true;
    await onSceneLoaded({
      hasSolar: true,
      solarMetaJson: JSON.stringify({latitude: 35.68, longitude: 139.76, northYawDeg: 0}),
      meshCount: 5,
      triCount: 50,
    });
    assert.equal(state.get('hasSolar'), true);
    assert.equal(state.get('solarLatitude'), '35.68');
    assert.equal(state.get('solarLongitude'), '139.76');
    assert.equal(state.get('solarTz'), 9, 'Tokyo longitude should derive UTC+9 when tzOffsetHours is omitted');
    assert.equal(state.get('northYaw'), '45');
    // Unchanged empty `viewMood` must not be re-written (avoids mood="" -> setMood(null) wiping timeOfDay on Web).
    const moodWrites = writeLog.filter(([k]) => k === 'viewMood');
    assert.equal(moodWrites.length, 0, 'redundant empty viewMood writes should be skipped');

    // 4. Plain scene clears solar coords to '' (never 0).
    sctx.lastViewerConfig = null;
    state.set('hasSolar', false);
    await onSceneLoaded({hasSolar: false, meshCount: 2, triCount: 10});
    assert.equal(state.get('hasSolar'), false);
    assert.equal(state.get('solarLatitude'), '');
    assert.equal(state.get('solarLongitude'), '');
    assert.equal(state.get('northYaw'), '');
  } finally {
    setStudioRuntimeAdapter(null);
  }
});

test('fetchModelSidecarConfig enforces 64 KB UTF-8 cap without res.body, loopback no-store, and AbortController timeout', async () => {
  const seenInits = [];
  const {state} = makeInMemoryAdapter({
    fetchFn: async (url, init) => {
      seenInits.push({url, init});
      if (url.includes('big.studio.json')) {
        return {ok: true, headers: new Map(), body: null, text: async () => JSON.stringify({title: 'x'.repeat(70000)})};
      }
      if (url.includes('slow.studio.json')) {
        return new Promise((_, reject) => {
          init.signal?.addEventListener('abort', () => reject(new Error('Aborted')));
        });
      }
      if (url.includes('local.studio.json')) {
        return {ok: true, headers: new Map(), body: null, text: async () => JSON.stringify({title: 'Local'})};
      }
      return {ok: true, headers: new Map(), body: null, text: async () => JSON.stringify({title: 'Remote'})};
    },
  });
  const realSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms, ...rest) => realSetTimeout(fn, ms === 8000 ? 15 : ms, ...rest);
  try {
    const big = await fetchModelSidecarConfig('https://example.com/big.studio.json');
    assert.equal(big.ok, false);
    const local = await fetchModelSidecarConfig('http://127.0.0.1:4310/local.studio.json');
    assert.equal(local.ok, true);
    assert.equal(seenInits.at(-1).init.cache, 'no-store');
    assert.equal(seenInits.at(-1).init.timeoutMs, 8000);
    assert.equal(seenInits.at(-1).init.maxBytes, 65536);
    const remote = await fetchModelSidecarConfig('https://example.com/remote.studio.json');
    assert.equal(remote.ok, true);
    assert.equal(seenInits.at(-1).init.cache, 'no-cache');
    const slow = await fetchModelSidecarConfig('https://example.com/slow.studio.json');
    assert.equal(slow.ok, false);
    void state;
  } finally {
    globalThis.setTimeout = realSetTimeout;
    setStudioRuntimeAdapter(null);
  }
});

test('navigation.mjs ignores non-pop router events, sanitizes router state, and evicts LRU navSessionCache', async () => {
  const released = [];
  const {state, router} = makeInMemoryAdapter({
    hostHandlers: {
      'studio.host.snapshot': ({op, ids}) => {
        if (op === 'release') released.push(...ids);
        return {ok: true};
      },
    },
  });
  let closeCalls = 0;
  sreg.closeProjectToHome = async () => { closeCalls += 1; };
  try {
    subscribeNavigation();
    for (let i = 1; i <= MAX_NAV_SESSION_ENTRIES + 2; i++) {
      state.set('title', `Scene ${i}`);
      await pushLocalNavEntry();
    }
    assert.equal(released.length, 2, 'should evict 2 oldest snapshots past MAX_NAV_SESSION_ENTRIES');
    assert.deepEqual(released, [1, 2]);
    // Router state only contains allowlisted metadata keys.
    const topState = router.location().state;
    assert.deepEqual(Object.keys(topState).sort(), ['kind', 'navId', 'studioNav']);
    // Non-pop events are ignored.
    router.emit({pathname: '/studio/', search: '', hash: '', state: {studioNav: 'home'}}, 'push');
    router.emit({pathname: '/studio/', search: '', hash: '', state: {studioNav: 'home'}}, 'replace');
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(closeCalls, 0);
    // Pop event triggers handleHistoryNavigation.
    router.emit({pathname: '/studio/', search: '', hash: '', state: {studioNav: 'home'}}, 'pop');
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(closeCalls, 1);
  } finally {
    sctx.navUnsub?.();
    setStudioRuntimeAdapter(null);
  }
});

test('selection.mjs handles Boa numeric-string coercion ("0") for mesh names and hideSelectedMeshes', async () => {
  const {state} = makeInMemoryAdapter({
    hostHandlers: {
      'studio.host.consumePointerMods': () => ({isMulti: false}),
    },
  });
  try {
    state.set('drawerOpen', true);
    state.set('activeTab', 'edit');
    await onMeshClick({mesh: 0, nodeIndex: 0, hitX: 1, hitY: 2, hitZ: 3});
    assert.equal(state.get('selectedMeshes'), '0');
    assert.equal(state.get('selections')[0].mesh, '0');
    hideSelectedMeshes();
    assert.deepEqual(state.get('hiddenMeshList'), ['0']);
    assert.equal(state.get('selectedMeshes'), '');
    await onMeshClick({mesh: 0, nodeIndex: 0, hitX: 0, hitY: 0, hitZ: 0});
    removeSelection(0);
    assert.deepEqual(state.get('selections'), []);
  } finally {
    setStudioRuntimeAdapter(null);
  }
});

test('bridge_client.mjs uses reconnect:true for /events, reconnect:false for /edit, and debounces /context', async () => {
  const fetches = [];
  const {state, subCalls} = makeInMemoryAdapter({
    fetchFn: async (url, init) => {
      fetches.push({url, init});
      if (url.endsWith('/health')) {
        return new Response(JSON.stringify({ok: true, capabilities: ['events', 'context'], agent: 'Codex'}), {status: 200});
      }
      if (url.endsWith('/project')) {
        return new Response(JSON.stringify({title: 'Demo', versions: [], files: [], exports: []}), {status: 200});
      }
      if (url.endsWith('/edit')) {
        return new Response(JSON.stringify({streamUrl: '/edit/1/events'}), {status: 200});
      }
      return new Response(JSON.stringify({ok: true}), {status: 200});
    },
    hostHandlers: {
      'studio.host.getBridgeContextMeta': () => ({orbit: '10deg 80deg 5m', target: '0 0 0'}),
      'studio.host.prepareLoad': () => ({alreadyLoaded: false, localPatchUndoDepth: 0}),
    },
  });
  sreg.applyProject = applyProject;
  try {
    state.set('hasModel', true);
    const ok = await connectBridge('http://127.0.0.1:4310', true, true);
    assert.equal(ok, true);
    const evSub = subCalls.find((s) => s.endpoint === 'http://127.0.0.1:4310/events');
    assert.ok(evSub, 'must subscribe to /events');
    assert.equal(evSub.reconnect, true);

    await startBridgeEdit('paint wall blue', [], 'auto');
    const editSub = subCalls.find((s) => s.endpoint === 'http://127.0.0.1:4310/edit/1/events');
    assert.ok(editSub, 'must subscribe to /edit/1/events');
    assert.equal(editSub.reconnect, false);

    scheduleBridgeContextSync();
    scheduleBridgeContextSync();
    await new Promise((r) => setTimeout(r, 320));
    const ctxCalls = fetches.filter((f) => f.url.endsWith('/context'));
    assert.equal(ctxCalls.length, 1, 'rapid syncBridgeContext calls should debounce to 1 POST');
    openProjectEvents('http://127.0.0.1:4310');
    await closeProjectToHome({pushHistory: false});
    assert.equal(state.get('hasModel'), false);
  } finally {
    sctx.activeProjectUnsub?.();
    sctx.activeEditUnsub?.();
    setStudioRuntimeAdapter(null);
  }
});

test('openModelFromUrl rejects .gltf on Android/iOS and enforces 38deg FOV bounds from GLB + sidecar', async () => {
  const opened = [];
  const {state} = makeInMemoryAdapter({
    fetchFn: async (url) => {
      if (url.endsWith('.studio.json')) {
        return new Response(JSON.stringify({viewer: {maxFieldOfView: '60deg'}}), {status: 200});
      }
      return new Response('Not found', {status: 404});
    },
    hostHandlers: {
      'studio.host.openScene': (args) => {
        if (args.op === 'readGlbHeader') {
          return {threeLive: {cameraOptions: {fieldOfView: '38deg', minFieldOfView: '15deg'}}};
        }
        opened.push(args);
        return {ok: true};
      },
      'studio.host.sceneLoaded': ({phase}) =>
        phase === 'read' ? {hasViewportModel: true, sceneBookmarkNames: [], savedBookmarks: []} : {queuedReplayPatches: []},
    },
  });
  try {
    sctx.platform = 'ios';
    const gltfOk = await openModelFromUrl('https://example.com/a.gltf', false, {silentToast: true});
    assert.equal(gltfOk, false);
    const glbOk = await openModelFromUrl('https://example.com/a.glb', false, {silentToast: true});
    assert.equal(glbOk, true);
    assert.equal(opened.length, 1);
    assert.equal(opened[0].sidecar.camera.fieldOfView, '38deg');
    assert.equal(opened[0].sidecar.viewer.maxFieldOfView, '60deg');
    assert.equal(opened[0].explicitSidecar.viewer.maxFieldOfView, '60deg');
    assert.equal(opened[0].explicitSidecar.camera, undefined);
    void state;
  } finally {
    setStudioRuntimeAdapter(null);
  }
});

test('S4a lockstep handler registration parity and zero external deps in _test_host_loader.mjs', () => {
  const loaderSrc = fs.readFileSync(path.join(__dirname, '_test_host_loader.mjs'), 'utf8');
  const imports = [...loaderSrc.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
  assert.ok(imports.every((i) => i.startsWith('node:')), `loader must only import node:* built-ins, got ${imports}`);

  const collect = (platform, pat) => new Set([...readHostSource(platform, STUDIO_ROOT).matchAll(pat)].map((m) => m[1]));
  const w = collect('web', /['"](studio(?:\.host)?\.[A-Za-z0-9_.]+)['"]\s*:\s*\{/g);
  const a = collect('android', /register(?:Async)?\(\s*"(studio(?:\.host)?\.[A-Za-z0-9_.]+)"/g);
  const i = collect('ios', /register(?:Async)?\(\s*"(studio(?:\.host)?\.[A-Za-z0-9_.]+)"/g);

  for (const h of S4A_MIGRATED_HANDLERS) {
    assert.equal(w.has(h), false, `web must not register ${h}`);
    assert.equal(a.has(h), false, `android must not register ${h}`);
    assert.equal(i.has(h), false, `ios must not register ${h}`);
  }
  const retainedS4a = [
    'studio.host.init',
    'studio.host.savePref',
    'studio.host.prepareLoad',
    'studio.host.sceneLoaded',
    'studio.host.snapshot',
    'studio.host.openScene',
  ];
  for (const p of retainedS4a) {
    assert.equal(w.has(p), true, `web must register ${p}`);
    assert.equal(a.has(p), true, `android must register ${p}`);
    assert.equal(i.has(p), true, `ios must register ${p}`);
  }
  assert.deepEqual([...w].sort(), [...a].sort());
  assert.deepEqual([...a].sort(), [...i].sort());
});

test('web host emitHostEvent preserves FIFO, drops oversized events, and queues to __ae_host_events pre-runtime', async () => {
  const {createMockHostEvents, stageWebHostModule} = await import('./_test_host_loader.mjs');
  const {pathToFileURL} = await import('node:url');
  const staged = stageWebHostModule({studioRoot: STUDIO_ROOT, prefix: 'studio-s4a-events-'});
  const state = new Map();
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  globalThis.document = {querySelector: () => null, getElementById: () => null};
  globalThis.window = {
    Aether: {read: (k) => state.get(k), write: (k, v) => state.set(k, v), batch: (fn) => fn()},
    location: {origin: 'http://127.0.0.1:4310', href: 'http://127.0.0.1:4310/', pathname: '/', search: '', hash: ''},
  };
  try {
    const mod = await import(pathToFileURL(staged.entryPath).href);
    const {emitHostEvent} = await import(pathToFileURL(path.join(staged.hostDir, 'web', 'host_primitives.mjs')).href);
    const hosts = mod.default;

    // Pre-runtime: pushes to window.__ae_host_events in FIFO order.
    assert.equal(emitHostEvent({type: 'syncBridgeContext'}), true);
    assert.equal(emitHostEvent({type: 'syncTitle'}), true);
    assert.equal(emitHostEvent({type: 'reloadBridgeProject', base: 'http://127.0.0.1:4310', preserveView: true}), true);

    // Oversized single event (> 240 KB) is dropped cleanly.
    assert.equal(emitHostEvent({type: 'syncUserTouched', pad: 'z'.repeat(245_000)}), false);
    assert.equal(globalThis.window.__ae_host_events.length, 3);

    // Installing Aether host_events drains early array in FIFO order.
    const bus = createMockHostEvents({win: globalThis.window});
    globalThis.window.Aether.onHostEvent = bus.onHostEvent;
    globalThis.window.Aether.emitHostEvent = bus.emitHostEvent;
    const received = [];
    const unsub = bus.onHostEvent('studio.event', (ev) => received.push(ev.type));
    await bus.flush();
    assert.deepEqual(received, ['syncBridgeContext', 'syncTitle', 'reloadBridgeProject']);

    // Post-runtime: emits directly via Aether.emitHostEvent; refuses oversized/non-serializable/refused events.
    assert.equal(emitHostEvent({type: 'syncUserTouched', userTouchedMood: true}), true);
    assert.equal(emitHostEvent({type: 'syncUserTouched', pad: 'z'.repeat(245_000)}), false);
    await bus.flush();
    assert.deepEqual(received, ['syncBridgeContext', 'syncTitle', 'reloadBridgeProject', 'syncUserTouched']);

    // Refused by Aether.emitHostEvent returns false cleanly.
    const origEmit = globalThis.window.Aether.emitHostEvent;
    globalThis.window.Aether.emitHostEvent = () => false;
    assert.equal(emitHostEvent({type: 'syncTitle'}), false);
    globalThis.window.Aether.emitHostEvent = origEmit;
    unsub();

    // Snapshot capture advances ctx.navNextId and preserves all 7 view* keys.
    const {ctx} = await import(pathToFileURL(path.join(staged.hostDir, 'web', 'state.mjs')).href);
    state.set('hasModel', true);
    state.set('viewShadowMaps', 'pcf');
    state.set('viewShadowMapSize', '2048');
    state.set('viewBloomThreshold', '0.9');
    state.set('viewBloomRadius', '0.4');
    state.set('viewDaylightLamps', 'auto');
    state.set('viewMaxActiveLocalLights', '8');
    state.set('viewMaxLocalShadowLights', '2');
    await hosts['studio.host.snapshot'].run({args: {op: 'capture', navId: 42}});
    assert.ok(ctx.navNextId >= 43, `expected navNextId >= 43, got ${ctx.navNextId}`);
    for (const k of [
      'viewShadowMaps', 'viewShadowMapSize', 'viewBloomThreshold', 'viewBloomRadius',
      'viewDaylightLamps', 'viewMaxActiveLocalLights', 'viewMaxLocalShadowLights',
    ]) {
      state.set(k, '');
    }
    await hosts['studio.host.snapshot'].run({args: {op: 'restore', navId: 42}});
    assert.equal(state.get('viewShadowMaps'), 'pcf');
    assert.equal(state.get('viewShadowMapSize'), '2048');
    assert.equal(state.get('viewBloomThreshold'), '0.9');
    assert.equal(state.get('viewBloomRadius'), '0.4');
    assert.equal(state.get('viewDaylightLamps'), 'auto');
    assert.equal(state.get('viewMaxActiveLocalLights'), '8');
    assert.equal(state.get('viewMaxLocalShadowLights'), '2');
  } finally {
    globalThis.window = prevWin;
    globalThis.document = prevDoc;
    staged.cleanup();
  }
});

test('parseAuthority / isAllowedBridgeParam / parseStudioUrl reject userinfo, backslashes, bad ports, and control chars', () => {
  const {router} = makeInMemoryAdapter();
  void router;
  try {
    const rejected = [
      'http://evil.com\\@127.0.0.1:4310',
      'http://user@127.0.0.1:4310',
      'http://user:pass@127.0.0.1:4310',
      'http://127.0.0.1:99999',
      'http://127.0.0.1:0',
      'http://127.0.0.1:',
      'http://a:b:4310',
      'http://127.0.0.1\t:4310',
      'http://127.0.0.1:4310\n',
      'http://127.0.0.1:4310\r',
      'http://evil.com\\foo',
    ];
    for (const u of rejected) {
      assert.equal(isAllowedBridgeParam(u), false, `must reject ${JSON.stringify(u)}`);
      assert.equal(normalizeAllowedBridgeParam(u), '', `must return '' for ${JSON.stringify(u)}`);
    }
    assert.equal(normalizeAllowedBridgeParam('http://127.0.0.1:4310/'), 'http://127.0.0.1:4310');
    assert.equal(normalizeAllowedBridgeParam('http://127.0.0.1:80/'), 'http://127.0.0.1');
    assert.equal(normalizeAllowedBridgeParam('http://127.0.0.1:04310'), 'http://127.0.0.1:4310');
    assert.equal(normalizeAllowedBridgeParam('http://[::1]:4310/'), 'http://[::1]:4310');
    assert.equal(normalizeAllowedBridgeParam('https://bridge.example.com:443/sub/'), 'https://bridge.example.com/sub');

    const canonical = parseStudioUrl({search: '?bridge=' + encodeURIComponent('http://127.0.0.1:4310/'), hash: ''});
    assert.equal(canonical.bridge, 'http://127.0.0.1:4310');
    assert.equal(canonical.invalidBridge, false);

    const defPort = parseStudioUrl({search: '?bridge=' + encodeURIComponent('http://127.0.0.1:80/'), hash: ''});
    assert.equal(defPort.bridge, 'http://127.0.0.1');
    assert.equal(defPort.invalidBridge, false);

    const bypass = parseStudioUrl({search: '?bridge=' + encodeURIComponent('http://evil.com\\@127.0.0.1:4310'), hash: ''});
    assert.equal(bypass.bridge, '');
    assert.equal(bypass.invalidBridge, true);
  } finally {
    setStudioRuntimeAdapter(null);
  }
});

test('solar invariants: null/empty northYaw never becomes "0" and native bridge-to-bridge switch clears solar', async () => {
  const {state} = makeInMemoryAdapter({
    hostHandlers: {
      'studio.host.prepareLoad': () => ({alreadyLoaded: false, localPatchUndoDepth: 0}),
      'studio.host.sceneLoaded': ({phase}) =>
        phase === 'read' ? {hasViewportModel: true, sceneBookmarkNames: [], savedBookmarks: []} : {queuedReplayPatches: []},
    },
  });
  try {
    // 1. null and '' northYaw/northYawDeg without latitude stay '' (never '0').
    for (const solar of [
      {northYawDeg: null},
      {northYawDeg: ''},
      {northYaw: null},
      {northYaw: ''},
    ]) {
      state.set('hasSolar', false);
      state.set('northYaw', '30');
      sctx.lastViewerConfig = {solar};
      sctx.activeSceneThreeLiveApplied = true;
      await onSceneLoaded({hasSolar: false, meshCount: 1, triCount: 2});
      assert.equal(state.get('northYaw'), '', `expected '' for ${JSON.stringify(solar)}`);
      assert.equal(state.get('hasSolar'), false);
    }

    // 2. Android/iOS switch from solar bridge project to non-solar bridge project WITH glbUrl clears solar.
    for (const platform of ['android', 'ios']) {
      sctx.platform = platform;
      await applyProject(
        {
          title: 'Solar House',
          glbUrl: '/solar.glb',
          hasSolar: true,
          solar: {latitude: 37.8, longitude: -122.25, northYawDeg: 15},
        },
        'http://127.0.0.1:4310',
        false,
      );
      assert.equal(state.get('hasSolar'), true);
      assert.equal(state.get('solarLatitude'), '37.8');

      await applyProject(
        {
          title: 'Plain Box',
          glbUrl: '/plain.glb',
          hasSolar: false,
        },
        'http://127.0.0.1:4310',
        false,
      );
      assert.equal(state.get('hasSolar'), false, `${platform}: applyProject must clear hasSolar`);
      assert.equal(state.get('solarLatitude'), '');
      assert.equal(state.get('solarLongitude'), '');
      assert.equal(state.get('northYaw'), '');

      await onSceneLoaded({hasSolar: false, meshCount: 1, triCount: 12});
      assert.equal(state.get('hasSolar'), false, `${platform}: onSceneLoaded must keep hasSolar false`);
      assert.equal(state.get('solarLatitude'), '');
    }
  } finally {
    setStudioRuntimeAdapter(null);
  }
});

test('subscribeHostEvents preserves FIFO, unsubscribes on re-init, isolates throws, does not block on sendEdit/submitCreateFromPrompt, and handles realm reset', async () => {
  const {createMockHostEvents} = await import('./_test_host_loader.mjs');
  const bus = createMockHostEvents();
  let unsubCount = 0;
  let subCount = 0;
  const {adapter, state} = makeInMemoryAdapter({
    hostHandlers: {
      'studio.host.init': () => ({
        alreadyInitialized: true,
        platform: 'ios',
        origin: '',
        href: '',
        baseHref: '',
        isHostedCrossOrigin: false,
        defaultBridgeUrl: 'http://127.0.0.1:4310',
      }),
      'studio.host.openScene': () => new Promise(() => {}),
    },
  });
  adapter.onHostEvent = (type, fn) => {
    subCount += 1;
    const realUnsub = bus.onHostEvent(type, fn);
    return () => {
      unsubCount += 1;
      realUnsub();
    };
  };
  try {
    sctx.initialized = true;
    subscribeHostEvents();
    assert.equal(subCount, 1);
    assert.equal(unsubCount, 0);

    // Re-subscribing unsubscribes previous listener so events are never double-delivered.
    subscribeHostEvents();
    assert.equal(subCount, 2);
    assert.equal(unsubCount, 1);

    // Non-serializable payload is rejected cleanly by emitHostEvent.
    const badProject = {};
    Object.defineProperty(badProject, 'files', {enumerable: true, get() { throw new Error('boom'); }});
    assert.equal(bus.emitHostEvent('studio.event', {type: 'applyProject', project: badProject}), false);

    // Direct dispatchHostEvent isolates throwing getter on a payload without rejecting.
    await assert.doesNotReject(() => dispatchHostEvent({type: 'applyProject', project: badProject}));

    // Per-event handler exception on a valid serializable event does not break subsequent delivery;
    // sendEdit and submitCreateFromPrompt do not block subsequent syncUserTouched.
    let fetchThrew = false;
    const prevFetch = adapter.fetch;
    adapter.fetch = () => {
      fetchThrew = true;
      throw new Error('sync fetch boom');
    };
    state.set('promptText', 'add a lamp');
    assert.equal(bus.emitHostEvent('studio.event', {type: 'reloadBridgeProject', base: 'http://127.0.0.1:4310'}), true);
    assert.equal(bus.emitHostEvent('studio.event', {type: 'sendEdit'}), true);
    assert.equal(bus.emitHostEvent('studio.event', {type: 'submitCreateFromPrompt', prompt: 'a chair'}), true);
    assert.equal(bus.emitHostEvent('studio.event', {type: 'syncUserTouched', userTouchedMood: true, userTouchedView: true}), true);
    await bus.flush();
    adapter.fetch = prevFetch;
    assert.equal(fetchThrew, true, 'throwing handler must actually execute');
    assert.equal(sctx.userTouchedMood, true, 'event after throwing event must still dispatch');
    assert.equal(sctx.userTouchedView, true, 'event after sendEdit/submitCreateFromPrompt must still dispatch');

    // stopHostEventListener removes listener cleanly.
    stopHostEventListener();
    assert.equal(unsubCount, 2);
    sctx.userTouchedMood = false;
    bus.emitHostEvent('studio.event', {type: 'syncUserTouched', userTouchedMood: true});
    await bus.flush();
    assert.equal(sctx.userTouchedMood, false, 'unsubscribed listener must not receive events');

    // JS realm reset: bootStudio with alreadyInitialized: true populates metadata and subscribes.
    resetStudioControllerState();
    subCount = 0;
    await bootStudio();
    assert.equal(sctx.platform, 'ios');
    assert.equal(sctx.booted, true);
    assert.ok(typeof sctx.navUnsub === 'function', 'must subscribe navigation on realm reset');
    assert.equal(subCount, 1, 'must subscribe host events on realm reset');
  } finally {
    resetStudioControllerState();
    setStudioRuntimeAdapter(null);
  }
});

test('navSessionCache uses true LRU eviction and awaits refreshCurrentLocalNavSnapshot before restore', async () => {
  const released = [];
  const opOrder = [];
  let releaseCapture = null;
  const {state} = makeInMemoryAdapter({
    hostHandlers: {
      'studio.host.snapshot': (args) => {
        opOrder.push(args.op + (args.navId ? ':' + args.navId : ''));
        if (args.op === 'capture' && releaseCapture) {
          const wait = releaseCapture;
          releaseCapture = null;
          return wait.then(() => ({ok: true}));
        }
        if (args.op === 'restore') return {restored: true};
        if (args.op === 'release') released.push(...args.ids);
        return {ok: true};
      },
    },
  });
  try {
    state.set('hasModel', true);
    for (let i = 1; i <= MAX_NAV_SESSION_ENTRIES; i++) {
      state.set('title', `Scene ${i}`);
      await pushLocalNavEntry();
    }
    assert.equal(released.length, 0);

    // Restore navId 1 with a deferred capture of the current entry to verify ordering AND LRU touch.
    opOrder.length = 0;
    let resolveCapture;
    releaseCapture = new Promise((r) => { resolveCapture = r; });
    const navP = handleHistoryNavigation(
      {pathname: '/studio/', search: '', hash: ''},
      {studioNav: 'scene', kind: 'local', navId: 1},
    );
    await new Promise((r) => setTimeout(r, 5));
    assert.deepEqual(opOrder, [`capture:${MAX_NAV_SESSION_ENTRIES}`], 'must await capture before clearPending/restore');
    resolveCapture();
    await navP;
    assert.deepEqual(opOrder, [`capture:${MAX_NAV_SESSION_ENTRIES}`, 'clearPending', 'restore:1']);

    // Pushing one more entry must evict 2 (now LRU), NOT 1 (touched by restore).
    state.set('title', 'Scene Next');
    await pushLocalNavEntry();
    assert.deepEqual(released, [2]);
  } finally {
    setStudioRuntimeAdapter(null);
  }
});

test('index.tsx does not shadow imported identifiers with useState setters or local declarations', () => {
  const src = fs.readFileSync(path.join(STUDIO_ROOT, 'src', 'index.tsx'), 'utf8');
  const imported = new Set();
  for (const m of src.matchAll(/import\s*\{([^}]+)\}\s*from\s*['"][^'"]+['"]/g)) {
    for (const part of m[1].split(',')) {
      const cleaned = part.trim();
      if (!cleaned) continue;
      const asMatch = cleaned.match(/^(?:type\s+)?\S+\s+as\s+(\S+)$/);
      const name = asMatch ? asMatch[1] : cleaned.replace(/^type\s+/, '');
      if (name) imported.add(name);
    }
  }
  const locals = new Set();
  for (const m of src.matchAll(/const\s*\[\s*([A-Za-z_$][\w$]*)\s*,\s*([A-Za-z_$][\w$]*)\s*\]\s*=\s*useState/g)) {
    locals.add(m[1]);
    locals.add(m[2]);
  }
  for (const m of src.matchAll(/^\s*(?:const|let|var|function)\s+([A-Za-z_$][\w$]*)/gm)) {
    locals.add(m[1]);
  }
  const shadowed = [...imported].filter((name) => locals.has(name)).sort();
  assert.deepEqual(shadowed, [], `index.tsx shadows imported identifiers: ${shadowed.join(', ')}`);
  assert.ok(src.includes('applyBackendMode(mode)'));
  assert.ok(src.includes('applyBridgeUrl(url)'));
  assert.ok(src.includes('applyEditSpeedMode(mode)'));
});
