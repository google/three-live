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
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {readStudioJsx} from './_test_studio_source.mjs';

import {
  SIDECAR_MAX_BYTES,
  SIDECAR_MAX_SUBTITLE_LEN,
  SIDECAR_MAX_TITLE_LEN,
  SIDECAR_TIMEOUT_MS,
  SIDECAR_VIEWER_ATTR_KEYS,
  deriveSidecarUrl,
  sanitizeSceneThreeLiveToSidecar,
  sanitizeSidecarConfig,
} from '../src/lib/sidecar_config.mjs';
import {readHostSource, stageWebHostModule} from './_test_host_loader.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const STUDIO_ROOT = path.resolve(__dirname, '..');
const WEB_HOST_PATH = path.join(STUDIO_ROOT, 'src', 'host_functions', 'web.ts');
const ANDROID_HOST_PATH = path.join(STUDIO_ROOT, 'src', 'host_functions', 'android.kt');
const IOS_HOST_PATH = path.join(STUDIO_ROOT, 'src', 'host_functions', 'ios.swift');
const SERVER_PATH = path.join(STUDIO_ROOT, 'bridge', 'server.mjs');
const README_PATH = path.join(STUDIO_ROOT, 'README.md');

async function waitFor(predicate, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
}

async function createSidecarWebHarness(opts = {}) {
  const staged = stageWebHostModule({
    studioRoot: STUDIO_ROOT,
    prefix: 'studio-sidecar-web-test-',
  });
  const tmpDir = staged.tmpDir;
  const modPath = staged.entryPath;

  const state = new Map();
  const storage = new Map();
  const toasts = [];
  const replacedUrls = [];
  const fetchCalls = [];
  let hosts = null;

  const mockViewer = {
    attrs: new Map(),
    loaded: false,
    setAttribute(k, v) {
      this.attrs.set(k, String(v));
    },
    getAttribute(k) {
      return this.attrs.has(k) ? this.attrs.get(k) : null;
    },
    hasAttribute(k) {
      return this.attrs.has(k);
    },
    removeAttribute(k) {
      this.attrs.delete(k);
    },
    addEventListener() {},
    removeEventListener() {},
    pause() {},
    getCameraOrbit() {
      return {theta: 0.5, phi: 1.1, radius: 5};
    },
    getCameraTarget() {
      return {x: 0, y: 0, z: 0};
    },
  };

  const aetherApi = {
    read(k) {
      return state.get(k);
    },
    write(k, v) {
      state.set(k, v);
      if (k === 'toastMessage' && v) toasts.push(String(v));
    },
    batch(fn) {
      fn();
    },
    host(name, args = {}) {
      if (!hosts || !hosts[name]) throw new Error(`Unknown host function: ${name}`);
      return hosts[name].run({args});
    },
    device: {showFilePicker: async () => []},
  };

  const initialHref = opts.href || 'https://example.github.io/preview/';
  const initialUrl = new URL(initialHref);
  const loc = {
    href: initialHref,
    origin: opts.origin !== undefined ? opts.origin : initialUrl.origin,
    protocol: initialUrl.protocol,
    pathname: initialUrl.pathname,
    search: initialUrl.search,
    hash: initialUrl.hash,
  };

  const prevGlobals = {
    window: globalThis.window,
    document: globalThis.document,
    localStorage: globalThis.localStorage,
    location: globalThis.location,
    history: globalThis.history,
    navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator'),
    MutationObserver: globalThis.MutationObserver,
    EventSource: globalThis.EventSource,
    fetch: globalThis.fetch,
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
  };

  const activeTimers = new Set();
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  const timerScale = opts.timeoutOverrideMs;
  globalThis.setTimeout = (fn, ms, ...rest) => {
    const eff = timerScale !== undefined && ms === SIDECAR_TIMEOUT_MS ? timerScale : ms;
    const id = realSetTimeout(() => {
      activeTimers.delete(id);
      fn(...rest);
    }, eff);
    activeTimers.add(id);
    return id;
  };
  globalThis.clearTimeout = (id) => {
    activeTimers.delete(id);
    return realClearTimeout(id);
  };

  const hist = {
    replaceState(_st, _title, next) {
      replacedUrls.push(String(next));
      try {
        const u = new URL(String(next), loc.href);
        loc.href = u.href;
        loc.pathname = u.pathname;
        loc.search = u.search;
        loc.hash = u.hash;
      } catch {
        // Ignore on opaque origins.
      }
    },
  };

  globalThis.window = {
    Aether: aetherApi,
    location: loc,
    history: hist,
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener() {},
    removeEventListener() {},
    open() {},
  };
  globalThis.location = loc;
  globalThis.history = hist;
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {userAgent: 'Mozilla/5.0 (X11; Linux x86_64)'},
  });
  globalThis.localStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k),
  };
  globalThis.document = {
    querySelector: (sel) => (sel === 'three-live' ? mockViewer : null),
    getElementById: (id) => (id === 'studio_viewport' ? mockViewer : null),
    addEventListener() {},
    removeEventListener() {},
    body: {appendChild() {}},
    createElement: () => ({click() {}, remove() {}}),
  };
  globalThis.MutationObserver = class {
    observe() {}
    disconnect() {}
  };
  globalThis.EventSource = class {
    close() {}
  };
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    fetchCalls.push({url: u, init});
    if (opts.onFetch) return opts.onFetch(u, init);
    return new Response('Not found', {status: 404});
  };

  const mod = await import(pathToFileURL(modPath).href);
  hosts = mod.default;

  return {
    hosts,
    state,
    toasts,
    replacedUrls,
    fetchCalls,
    mockViewer,
    cleanup() {
      for (const id of activeTimers) realClearTimeout(id);
      activeTimers.clear();
      globalThis.setTimeout = prevGlobals.setTimeout;
      globalThis.clearTimeout = prevGlobals.clearTimeout;
      globalThis.window = prevGlobals.window;
      globalThis.document = prevGlobals.document;
      globalThis.localStorage = prevGlobals.localStorage;
      globalThis.location = prevGlobals.location;
      globalThis.history = prevGlobals.history;
      if (prevGlobals.navigator) Object.defineProperty(globalThis, 'navigator', prevGlobals.navigator);
      else delete globalThis.navigator;
      globalThis.MutationObserver = prevGlobals.MutationObserver;
      globalThis.EventSource = prevGlobals.EventSource;
      globalThis.fetch = prevGlobals.fetch;
      fs.rmSync(tmpDir, {recursive: true, force: true});
    },
  };
}

test('deriveSidecarUrl derives per-model .studio.json and skips blob:/data:/invalid URLs', () => {
  assert.equal(
    deriveSidecarUrl('./house.glb', 'https://example.com/preview/'),
    'https://example.com/preview/house.studio.json',
  );
  assert.equal(
    deriveSidecarUrl('/scenes/villa_v1.glb?v=2#top', 'https://example.com/preview/'),
    'https://example.com/scenes/villa_v1.studio.json',
  );
  assert.equal(
    deriveSidecarUrl('https://example.com/models/My%20House.GLB'),
    'https://example.com/models/My%20House.studio.json',
  );
  assert.equal(
    deriveSidecarUrl('https://example.com/a/b.gltf'),
    'https://example.com/a/b.studio.json',
  );
  assert.equal(
    deriveSidecarUrl('https://example.com/a/scene.js?foo=1'),
    'https://example.com/a/scene.studio.json',
  );
  assert.equal(
    deriveSidecarUrl('https://example.com/a/scene.MJS'),
    'https://example.com/a/scene.studio.json',
  );
  assert.equal(
    deriveSidecarUrl('http://127.0.0.1:4310/models/house.v2.glb'),
    'http://127.0.0.1:4310/models/house.v2.studio.json',
  );
  assert.equal(deriveSidecarUrl('blob:https://example.com/1234-5678.glb'), null);
  assert.equal(deriveSidecarUrl('data:model/gltf-binary;base64,AAAA'), null);
  assert.equal(deriveSidecarUrl('file:///tmp/house.glb'), null);
  assert.equal(deriveSidecarUrl('https://example.com/.glb'), null);
  assert.equal(deriveSidecarUrl('https://example.com/studio.json'), null);
  assert.equal(deriveSidecarUrl(''), null);
});

test('sanitizeSidecarConfig allowlists display-safe fields and strips bridge & prototype keys', () => {
  const polluted = JSON.parse(`{
    "__proto__": {"polluted": true},
    "constructor": {"prototype": {"polluted2": true}},
    "prototype": {"polluted3": true},
    "title": "  ${'A'.repeat(150)}  ",
    "subtitle": "  ${'B'.repeat(250)}  ",
    "buildCmd": "rm -rf /",
    "checkCmd": "echo pwn",
    "photorealCmd": "curl evil",
    "photorealEndpoint": "https://evil.example/api",
    "photorealProvider": "openai",
    "photorealApiKey": "sk-secret",
    "frameCmd": "node bad.js",
    "cyclesCmd": "node bad_cycles.js",
    "blenderBin": "/tmp/evil-blender",
    "cyclesLabel": "Evil",
    "corsOrigin": "*",
    "entry": "house.js",
    "exports": [{"id": "x", "path": "/etc/passwd"}],
    "assetDir": "/etc",
    "watch": true,
    "camera": {
      "__proto__": {"camPolluted": true},
      "orbit": " 30deg 88.5deg 23.1m ",
      "target": "-0.5m 3.2m 3.5m",
      "fieldOfView": "38deg",
      "minOrbit": "auto auto 0.2m",
      "maxOrbit": "auto 165deg 68m",
      "extra": "drop-me",
      "empty": "   "
    },
    "viewer": {
      "__proto__": {"vPolluted": true},
      "renderer": "WebGPU",
      "autoplay": false,
      "exposure": 1.04,
      "toneMapping": "aces",
      "bloom": 0.14,
      "shadowMaps": "auto",
      "shadowIntensity": 0.88,
      "shadowMapSize": 4096,
      "ambientOcclusion": "gtao",
      "ambientOcclusionRadius": "0.35m",
      "screenSpaceContactShadows": "on",
      "daylightLamps": "on",
      "maxActiveLocalLights": 40,
      "autoOpenDoors": false,
      "evilKey": "drop",
      "nestedObj": {"a": 1},
      "solar": {
        "latitude": 37.846,
        "longitude": -122.248,
        "northYawDeg": 116.15,
        "extraSolar": "drop"
      }
    }
  }`);
  const clean = sanitizeSidecarConfig(polluted);
  assert.equal(({}).polluted, undefined);
  assert.equal(({}).polluted2, undefined);
  assert.equal(({}).polluted3, undefined);
  assert.equal(({}).camPolluted, undefined);
  assert.equal(({}).vPolluted, undefined);
  assert.equal(Object.prototype.hasOwnProperty.call(clean, '__proto__'), false);
  assert.equal(clean.title.length, SIDECAR_MAX_TITLE_LEN);
  assert.equal(clean.subtitle.length, SIDECAR_MAX_SUBTITLE_LEN);
  for (const dropped of [
    'buildCmd', 'checkCmd', 'photorealCmd', 'photorealEndpoint',
    'photorealProvider', 'photorealApiKey', 'frameCmd', 'cyclesCmd',
    'blenderBin', 'cyclesLabel', 'corsOrigin',
    'entry', 'exports', 'assetDir', 'watch',
  ]) {
    assert.equal(Object.prototype.hasOwnProperty.call(clean, dropped), false, `must drop ${dropped}`);
  }
  assert.deepEqual(clean.camera, {
    orbit: '30deg 88.5deg 23.1m',
    target: '-0.5m 3.2m 3.5m',
    fieldOfView: '38deg',
    minOrbit: 'auto auto 0.2m',
    maxOrbit: 'auto 165deg 68m',
  });
  assert.equal(clean.viewer.renderer, 'webgpu');
  assert.equal(clean.viewer.autoplay, false);
  assert.equal(clean.viewer.exposure, 1.04);
  assert.equal(clean.viewer.toneMapping, 'aces');
  assert.equal(clean.viewer.bloom, 0.14);
  assert.equal(clean.viewer.shadowMaps, 'auto');
  assert.equal(clean.viewer.shadowMapSize, 4096);
  assert.equal(clean.viewer.ambientOcclusion, 'gtao');
  assert.equal(clean.viewer.ambientOcclusionRadius, '0.35m');
  assert.equal(clean.viewer.screenSpaceContactShadows, 'on');
  assert.equal(clean.viewer.daylightLamps, 'on');
  assert.equal(clean.viewer.maxActiveLocalLights, 40);
  assert.equal(clean.viewer.autoOpenDoors, false);
  assert.equal(clean.viewer.evilKey, undefined);
  assert.equal(clean.viewer.nestedObj, undefined);
  assert.deepEqual(clean.viewer.solar, {latitude: 37.846, longitude: -122.248, northYawDeg: 116.15});

  assert.equal(sanitizeSidecarConfig(null), null);
  assert.equal(sanitizeSidecarConfig([]), null);
  assert.equal(sanitizeSidecarConfig({buildCmd: 'x', viewer: {exposure: NaN, renderer: 'vulkan', autoplay: 'yes'}}), null);
});

test('SIDECAR_VIEWER_ATTR_KEYS matches VIEWER_ATTR_MAP in web.ts', () => {
  const webSrc = readHostSource('web', STUDIO_ROOT);
  const m = webSrc.match(/const VIEWER_ATTR_MAP = \{([\s\S]*?)\n\};/);
  assert.ok(m, 'VIEWER_ATTR_MAP must exist in web.ts');
  const keys = [...m[1].matchAll(/^\s*([a-zA-Z0-9_]+)\s*:/gm)].map((x) => x[1]);
  assert.deepEqual([...SIDECAR_VIEWER_ATTR_KEYS], keys);
});

test('web.ts auto-loads <stem>.studio.json for ?model=, defers heavy attrs, and preserves Reset pose', async () => {
  const sidecarJson = {
    title: 'Modern Residence',
    subtitle: '37.8°N',
    buildCmd: 'should-be-dropped',
    photorealApiKey: 'sk-nope',
    camera: {
      orbit: '30deg 88.5deg 23.1m',
      target: '-0.5m 3.2m 3.5m',
      fieldOfView: '38deg',
      minOrbit: 'auto auto 0.2m',
      maxOrbit: 'auto 165deg 68m',
    },
    viewer: {
      exposure: 1.04,
      toneMapping: 'aces',
      bloom: 0.2,
      shadowMaps: 'pcf',
      ambientOcclusion: 'gtao',
      ambientOcclusionRadius: 0.35,
      daylightLamps: 'on',
      maxActiveLocalLights: 40,
      solar: {latitude: 37.846, longitude: -122.248, northYawDeg: 116.15},
    },
  };
  const h = await createSidecarWebHarness({
    href: 'https://example.github.io/preview/?model=./house.glb',
    onFetch: (u) => {
      if (u === 'https://example.github.io/preview/house.studio.json') {
        return new Response(JSON.stringify(sidecarJson), {
          status: 200,
          headers: {'Content-Type': 'application/json'},
        });
      }
      return new Response('Not found', {status: 404});
    },
  });
  try {
    h.hosts['studio.init'].run({});
    await waitFor(() => h.state.get('modelUrl') === 'https://example.github.io/preview/house.glb');

    const scCall = h.fetchCalls.find((c) => c.url === 'https://example.github.io/preview/house.studio.json');
    assert.ok(scCall, 'must probe house.studio.json');
    assert.equal(scCall.init.cache, 'no-cache');
    assert.equal(scCall.init.credentials, 'same-origin');
    assert.equal(
      h.fetchCalls.some((c) => c.url === 'https://example.github.io/preview/studio.json'),
      false,
      'must not fall back to directory studio.json',
    );

    // Base attrs + camera applied before scene load; heavy attrs deferred.
    assert.equal(h.state.get('title'), 'Modern Residence');
    assert.equal(h.state.get('subtitle'), '37.8°N');
    assert.equal(h.state.get('defaultCameraOrbit'), '30deg 88.5deg 23.1m');
    assert.equal(h.state.get('defaultCameraTarget'), '-0.5m 3.2m 3.5m');
    assert.equal(h.state.get('defaultFieldOfView'), '38deg');
    assert.equal(h.mockViewer.getAttribute('camera-orbit'), '30deg 88.5deg 23.1m');
    assert.equal(h.mockViewer.getAttribute('field-of-view'), '38deg');
    assert.equal(h.mockViewer.getAttribute('exposure'), '1.04');
    assert.equal(h.mockViewer.getAttribute('tone-mapping'), 'aces');
    assert.equal(h.mockViewer.getAttribute('daylight-lamps'), 'on');
    assert.equal(h.mockViewer.getAttribute('max-active-local-lights'), '40');
    assert.equal(h.mockViewer.getAttribute('solar-latitude'), '37.846');
    assert.equal(h.mockViewer.getAttribute('ambient-occlusion'), null, 'AO deferred until load');
    assert.equal(h.mockViewer.getAttribute('shadow-maps'), null, 'shadowMaps deferred until load');
    assert.equal(h.state.get('viewAmbientOcclusion'), 'off');

    // onSceneLoaded promotes deferred heavy attrs.
    h.mockViewer.loaded = true;
    await h.hosts['studio.onSceneLoaded'].run({args: {}});
    assert.equal(h.mockViewer.getAttribute('ambient-occlusion'), 'gtao');
    assert.equal(h.mockViewer.getAttribute('ambient-occlusion-radius'), '0.35');
    assert.equal(h.mockViewer.getAttribute('shadow-maps'), 'pcf');
    assert.equal(h.mockViewer.getAttribute('bloom'), '0.2');
    assert.equal(h.state.get('viewAmbientOcclusion'), 'gtao');

    // Mutate camera, then Reset returns to sidecar pose.
    h.state.set('pinnedCameraOrbit', '0deg 45deg 10m');
    h.mockViewer.setAttribute('camera-orbit', '0deg 45deg 10m');
    await h.hosts['studio.resetCamera'].run({});
    assert.equal(h.state.get('pinnedCameraOrbit'), '30deg 88.5deg 23.1m');
    assert.equal(h.mockViewer.getAttribute('camera-orbit'), '30deg 88.5deg 23.1m');

    // Switching to a model without a sidecar clears previous sidecar state & fails silently.
    const toastsBefore = h.toasts.length;
    h.mockViewer.loaded = false;
    await h.hosts['studio.openFromUrl'].run({args: {url: 'https://example.github.io/preview/other.glb'}});
    assert.equal(h.state.get('modelUrl'), 'https://example.github.io/preview/other.glb');
    assert.equal(h.state.get('title'), 'other');
    assert.equal(h.state.get('subtitle'), '');
    assert.equal(h.state.get('defaultCameraOrbit'), '');
    assert.equal(h.mockViewer.getAttribute('camera-orbit'), null);
    assert.equal(h.mockViewer.getAttribute('daylight-lamps'), null);
    assert.equal(h.toasts.length, toastsBefore, '404 sidecar must stay silent');
  } finally {
    h.cleanup();
  }
});

test('web.ts handles explicit ?config=, drops stale sidecar on rapid switch, and fails silently on timeout/oversize/bad JSON', async () => {
  // 1. Explicit ?config= succeeds and skips <stem>.studio.json.
  {
    const h = await createSidecarWebHarness({
      href: 'https://example.github.io/preview/?model=./house.glb&config=./shared/studio.json',
      onFetch: (u) => {
        if (u === 'https://example.github.io/preview/shared/studio.json') {
          return new Response(JSON.stringify({title: 'Shared Config', camera: {orbit: '10deg 80deg 12m'}}), {status: 200});
        }
        return new Response('nope', {status: 404});
      },
    });
    try {
      h.hosts['studio.init'].run({});
      await waitFor(() => h.state.get('modelUrl') === 'https://example.github.io/preview/house.glb');
      assert.equal(h.state.get('title'), 'Shared Config');
      assert.equal(h.mockViewer.getAttribute('camera-orbit'), '10deg 80deg 12m');
      assert.equal(h.mockViewer.getAttribute('camera-target'), null, 'omitted target stays unset');
      assert.equal(
        h.fetchCalls.some((c) => c.url.endsWith('house.studio.json')),
        false,
        'explicit ?config= skips auto-probing house.studio.json',
      );
      // Clearing project strips ?config= too.
      await h.hosts['studio.closeProject'].run({});
      assert.equal(h.replacedUrls.at(-1), '/preview/');
    } finally {
      h.cleanup();
    }
  }

  // 2. Explicit ?config= 404 shows non-fatal toast and still loads model.
  {
    const h = await createSidecarWebHarness({
      href: 'https://example.github.io/preview/?model=./house.glb&config=./missing.json',
    });
    try {
      h.hosts['studio.init'].run({});
      await waitFor(() => h.state.get('modelUrl') === 'https://example.github.io/preview/house.glb');
      assert.ok(h.toasts.some((t) => /Could not load config/i.test(t)));
    } finally {
      h.cleanup();
    }
  }

  // 3. Stale slow sidecar is dropped when hashLoadGen advances.
  {
    let releaseSlow;
    const h = await createSidecarWebHarness({
      href: 'https://example.github.io/preview/',
      onFetch: (u) => {
        if (u.endsWith('/slow.studio.json')) {
          return new Promise((resolve) => {
            releaseSlow = () =>
              resolve(new Response(JSON.stringify({title: 'STALE SLOW'}), {status: 200}));
          });
        }
        if (u.endsWith('/fast.studio.json')) {
          return Promise.resolve(new Response(JSON.stringify({title: 'FAST NEW'}), {status: 200}));
        }
        return Promise.resolve(new Response('no', {status: 404}));
      },
    });
    try {
      const p1 = h.hosts['studio.openFromUrl'].run({args: {url: 'https://example.github.io/preview/slow.glb'}});
      await waitFor(() => typeof releaseSlow === 'function');
      // Allow second open (clear busy flag as if another scene trigger ran, e.g. hash/demo/close).
      h.state.set('createUrlBusy', false);
      const p2 = h.hosts['studio.openFromUrl'].run({args: {url: 'https://example.github.io/preview/fast.glb'}});
      await p2;
      releaseSlow();
      await p1;
      assert.equal(h.state.get('modelUrl'), 'https://example.github.io/preview/fast.glb');
      assert.equal(h.state.get('title'), 'FAST NEW');
    } finally {
      h.cleanup();
    }
  }

  // 4. Silent failures on timeout, oversized body, and malformed JSON.
  for (const kind of ['timeout', 'oversize', 'badjson']) {
    const h = await createSidecarWebHarness({
      href: 'https://example.github.io/preview/?model=./house.glb',
      timeoutOverrideMs: kind === 'timeout' ? 40 : undefined,
      onFetch: (u, init) => {
        if (!u.endsWith('house.studio.json')) return new Response('no', {status: 404});
        if (kind === 'timeout') {
          return new Promise((_res, rej) => {
            init.signal.addEventListener('abort', () => rej(new DOMException('Aborted', 'AbortError')));
          });
        }
        if (kind === 'oversize') {
          const big = JSON.stringify({title: 'X'.repeat(SIDECAR_MAX_BYTES + 100)});
          return new Response(big, {status: 200});
        }
        return new Response('{not valid json', {status: 200});
      },
    });
    try {
      h.hosts['studio.init'].run({});
      await waitFor(() => h.state.get('modelUrl') === 'https://example.github.io/preview/house.glb');
      assert.equal(h.state.get('title'), 'house', `${kind} must fall back to filename title`);
      assert.equal(h.toasts.length, 0, `${kind} must fail silently with no toast`);
    } finally {
      h.cleanup();
    }
  }

  // 5. .js URL without sidecar keeps DEMO_VIEWER_CONFIG fallback; with sidecar applies it.
  {
    const h = await createSidecarWebHarness({
      href: 'https://example.github.io/preview/?model=./demo.js',
      onFetch: (u) => {
        if (u.endsWith('/demo.js')) return new Response('scene.add(new THREE.Mesh());', {status: 200});
        return new Response('no', {status: 404});
      },
    });
    try {
      h.hosts['studio.init'].run({});
      await waitFor(() => h.state.get('entryFile') === 'demo.js');
      assert.equal(h.mockViewer.getAttribute('exposure'), '1.15');
      assert.equal(h.mockViewer.getAttribute('tone-mapping'), 'aces');
      assert.equal(h.toasts.length, 0);
    } finally {
      h.cleanup();
    }
  }
  {
    const h = await createSidecarWebHarness({
      href: 'https://example.github.io/preview/?model=./custom.mjs',
      onFetch: (u) => {
        if (u.endsWith('/custom.mjs')) return new Response('scene.add(new THREE.Mesh());', {status: 200});
        if (u.endsWith('/custom.studio.json')) {
          return new Response(JSON.stringify({title: 'Custom MJS', camera: {orbit: '45deg 70deg 8m'}, viewer: {exposure: 0.9}}), {status: 200});
        }
        return new Response('no', {status: 404});
      },
    });
    try {
      h.hosts['studio.init'].run({});
      await waitFor(() => h.state.get('entryFile') === 'custom.mjs');
      assert.equal(h.state.get('title'), 'Custom MJS');
      assert.equal(h.mockViewer.getAttribute('camera-orbit'), '45deg 70deg 8m');
      assert.equal(h.mockViewer.getAttribute('exposure'), '0.9');
    } finally {
      h.cleanup();
    }
  }

  // 6. Oversized Content-Length header, invalid explicit ?config=, and opaque origin stay non-fatal.
  {
    let bodyRead = false;
    const h = await createSidecarWebHarness({
      href: 'https://example.github.io/preview/?model=./house.glb',
      onFetch: (u) => {
        if (!u.endsWith('house.studio.json')) return new Response('no', {status: 404});
        return {
          ok: true,
          status: 200,
          headers: new Headers({'content-length': String(SIDECAR_MAX_BYTES + 1)}),
          async text() {
            bodyRead = true;
            return '{}';
          },
        };
      },
    });
    try {
      h.hosts['studio.init'].run({});
      await waitFor(() => h.state.get('modelUrl') === 'https://example.github.io/preview/house.glb');
      assert.equal(bodyRead, false, 'oversized Content-Length must reject without reading body');
      assert.equal(h.toasts.length, 0);
    } finally {
      h.cleanup();
    }
  }
  {
    const h = await createSidecarWebHarness({
      href: 'https://example.github.io/preview/?model=./house.glb&config=./bad.txt',
    });
    try {
      h.hosts['studio.init'].run({});
      await waitFor(() => h.state.get('modelUrl') === 'https://example.github.io/preview/house.glb');
      assert.ok(h.toasts.some((t) => /Ignored config URL/i.test(t)));
    } finally {
      h.cleanup();
    }
  }
  {
    const h = await createSidecarWebHarness({
      href: 'https://example.github.io/preview/?model=https://cdn.example.com/house.glb',
      origin: 'null',
      onFetch: (u) => {
        if (u.endsWith('house.studio.json')) return Promise.reject(new TypeError('Failed to fetch'));
        return new Response('no', {status: 404});
      },
    });
    try {
      h.hosts['studio.init'].run({});
      await waitFor(() => h.state.get('modelUrl') === 'https://cdn.example.com/house.glb');
      assert.equal(h.state.get('title'), 'house');
      assert.equal(h.toasts.length, 0);
    } finally {
      h.cleanup();
    }
  }
});

test('Web, Android, iOS, bridge server, and README maintain sidecar config parity', () => {
  const sidecarLibSrc = fs.readFileSync(path.join(STUDIO_ROOT, 'src', 'lib', 'sidecar_config.mjs'), 'utf8');
  for (const hostPath of [WEB_HOST_PATH, ANDROID_HOST_PATH, IOS_HOST_PATH]) {
    const rawHost = readHostSource(hostPath === WEB_HOST_PATH ? 'web' : hostPath === ANDROID_HOST_PATH ? 'android' : 'ios', STUDIO_ROOT);
    const src = hostPath === WEB_HOST_PATH ? rawHost + '\n' + sidecarLibSrc : rawHost;
    for (const token of [
      'deriveSidecarUrl',
      'sanitizeSidecarConfig',
      'fetchModelSidecarConfig',
      '.studio.json',
      '64 * 1024',
      '__proto__',
      'constructor',
      'prototype',
      'northYawDeg',
    ]) {
      assert.ok(src.includes(token), `${path.basename(hostPath)} must implement ${token}`);
    }
  }
  const androidSrc = readHostSource('android', STUDIO_ROOT);
  assert.ok(androidSrc.includes('urlLoadGen'), 'android.kt must track urlLoadGen');
  assert.ok(androidSrc.includes('applySidecarState'), 'android.kt must call applySidecarState');
  const iosSrc = readHostSource('ios', STUDIO_ROOT);
  assert.ok(iosSrc.includes('urlLoadGen'), 'ios.swift must track urlLoadGen');
  assert.ok(iosSrc.includes('applySidecarState'), 'ios.swift must call applySidecarState');
  assert.ok(iosSrc.includes('httpShouldHandleCookies = false'), 'ios.swift must disable cookies on sidecar fetch');

  const serverSrc = fs.readFileSync(SERVER_PATH, 'utf8');
  assert.ok(serverSrc.includes(".endsWith('.studio.json')"), 'server.mjs must ignore *.studio.json in watch/hash');

  const readmeSrc = fs.readFileSync(README_PATH, 'utf8');
  assert.ok(readmeSrc.includes('.studio.json'), 'README.md must document <stem>.studio.json');
  assert.ok(readmeSrc.includes('?config='), 'README.md must document ?config=');
});

test('web.ts enables default shadow-intensity after load for standalone models and respects opt-out', async () => {
  // 1. Standalone GLB without sidecar gets default shadow-intensity=0.82 on scene load (deferred until load).
  {
    const h = await createSidecarWebHarness({
      href: 'https://example.github.io/preview/?model=./plain.glb',
      onFetch: () => new Response('Not found', {status: 404}),
    });
    try {
      h.hosts['studio.init'].run({});
      await waitFor(() => h.state.get('modelUrl') === 'https://example.github.io/preview/plain.glb');
      assert.equal(h.mockViewer.getAttribute('shadow-intensity'), null, 'shadow-intensity deferred until load');
      h.mockViewer.loaded = true;
      await h.hosts['studio.onSceneLoaded'].run({args: {}});
      assert.equal(h.mockViewer.getAttribute('shadow-intensity'), '0.82');
    } finally {
      h.cleanup();
    }
  }

  // 2. Explicit shadowIntensity: 0 opts out of default shadows.
  {
    const h = await createSidecarWebHarness({
      href: 'https://example.github.io/preview/?model=./noshadow.glb',
      onFetch: (u) => u.endsWith('.studio.json')
        ? new Response(JSON.stringify({viewer: {shadowIntensity: 0}}), {status: 200})
        : new Response('Not found', {status: 404}),
    });
    try {
      h.hosts['studio.init'].run({});
      await waitFor(() => h.state.get('modelUrl') === 'https://example.github.io/preview/noshadow.glb');
      h.mockViewer.loaded = true;
      await h.hosts['studio.onSceneLoaded'].run({args: {}});
      assert.equal(h.mockViewer.getAttribute('shadow-intensity'), '0');
    } finally {
      h.cleanup();
    }
  }

  // 3. Explicit shadowMaps: "off" opts out without forcing shadow-intensity back on.
  {
    const h = await createSidecarWebHarness({
      href: 'https://example.github.io/preview/?model=./off.glb',
      onFetch: (u) => u.endsWith('.studio.json')
        ? new Response(JSON.stringify({viewer: {shadowMaps: 'off'}}), {status: 200})
        : new Response('Not found', {status: 404}),
    });
    try {
      h.hosts['studio.init'].run({});
      await waitFor(() => h.state.get('modelUrl') === 'https://example.github.io/preview/off.glb');
      h.mockViewer.loaded = true;
      await h.hosts['studio.onSceneLoaded'].run({args: {}});
      assert.equal(h.mockViewer.getAttribute('shadow-maps'), 'off');
      assert.equal(h.mockViewer.getAttribute('shadow-intensity'), null);
    } finally {
      h.cleanup();
    }
  }
});

test('web.ts drives viewMood and timeOfDayExpr cleanly across solar presets, slider scrubs, sidecars, and reloads', async () => {
  const solarJson = JSON.stringify({latitude: 37.846, longitude: -122.248, tzOffsetHours: -7, date: '2026-06-21', timeOfDay: 10});
  const h = await createSidecarWebHarness({
    href: 'https://example.github.io/preview/?model=./house.glb',
    onFetch: (u) => u.endsWith('house.studio.json')
      ? new Response(JSON.stringify({viewer: {mood: 'day'}}), {status: 200})
      : new Response('Not found', {status: 404}),
  });
  try {
    h.hosts['studio.init'].run({});
    await waitFor(() => h.state.get('modelUrl') === 'https://example.github.io/preview/house.glb');
    assert.equal(h.state.get('viewMood'), 'day', 'sidecar viewer.mood initializes viewMood');

    h.mockViewer.loaded = true;
    await h.hosts['studio.onSceneLoaded'].run({args: {hasSolar: true, solarMetaJson: solarJson}});
    assert.equal(h.state.get('timeOfDayExpr'), '10');
    assert.equal(h.state.get('viewMood'), 'day');

    // Preset chip selects named mood + symbolic timeOfDayExpr (for lightMapMoods swapping).
    h.hosts['studio.setTimeOfDay'].run({args: {hour: 20.5, mood: 'dusk'}});
    assert.equal(h.state.get('timeOfDay'), 20.5);
    assert.equal(h.state.get('timeOfDayExpr'), 'dusk');
    assert.equal(h.state.get('viewMood'), 'dusk');

    // Hot-reload onSceneLoaded must preserve the user-selected Dusk mood.
    await h.hosts['studio.onSceneLoaded'].run({args: {hasSolar: true, solarMetaJson: solarJson}});
    assert.equal(h.state.get('viewMood'), 'dusk');
    assert.equal(h.state.get('timeOfDayExpr'), 'dusk');

    // Scrubbing slider away from Dusk writes numeric hour to both timeOfDayExpr and viewMood
    // so setMood(null) cannot wipe timeOfDay on Web/Android/iOS.
    h.hosts['studio.setTimeOfDay'].run({args: {hour: 14}});
    assert.equal(h.state.get('timeOfDay'), 14);
    assert.equal(h.state.get('timeOfDayExpr'), '14');
    assert.equal(h.state.get('viewMood'), '14');

    // Invalid/numeric mood tokens are ignored as named presets.
    h.hosts['studio.setTimeOfDay'].run({args: {hour: 9, mood: 'off'}});
    assert.equal(h.state.get('timeOfDayExpr'), '9');
    assert.equal(h.state.get('viewMood'), '9');

    // Switching to a model without a sidecar or solar resets mood and timeOfDayExpr.
    h.mockViewer.loaded = false;
    await h.hosts['studio.openFromUrl'].run({args: {url: 'https://example.github.io/preview/other.glb'}});
    assert.equal(h.state.get('viewMood'), '');
    assert.equal(h.state.get('timeOfDayExpr'), '');

    // Scrubbing when no mood was active leaves viewMood empty.
    h.hosts['studio.setTimeOfDay'].run({args: {hour: 15}});
    assert.equal(h.state.get('timeOfDayExpr'), '15');
    assert.equal(h.state.get('viewMood'), '');
  } finally {
    h.cleanup();
  }
});

test('Studio TSX, Web, Android, and iOS maintain solar mood binding parity', () => {
  const tsxSrc = readStudioJsx(STUDIO_ROOT);
  assert.ok(tsxSrc.includes('mood={viewMood}'), 'index.tsx must bind mood={viewMood}');
  assert.ok(tsxSrc.includes("timeOfDay={hasSolar ? (timeOfDayExpr || String(timeOfDay)) : ''}"), 'index.tsx must bind symbolic timeOfDayExpr');
  assert.ok(tsxSrc.includes("{hour: 20.5, mood: 'dusk'}"), 'Dusk chip must pass mood: dusk');
  const sidecarLibSrc = fs.readFileSync(path.join(STUDIO_ROOT, 'src', 'lib', 'sidecar_config.mjs'), 'utf8');
  for (const hostPath of [WEB_HOST_PATH, ANDROID_HOST_PATH, IOS_HOST_PATH]) {
    const rawHost = readHostSource(hostPath === WEB_HOST_PATH ? 'web' : hostPath === ANDROID_HOST_PATH ? 'android' : 'ios', STUDIO_ROOT);
    const src = hostPath === WEB_HOST_PATH ? rawHost + '\n' + sidecarLibSrc : rawHost;
    for (const token of ['normalizeSolarMood', 'isNumericMood', 'timeOfDayExpr', 'viewMood']) {
      assert.ok(src.includes(token), `${path.basename(hostPath)} must implement ${token}`);
    }
  }
  const androidSrc = readHostSource('android', STUDIO_ROOT);
  const openModelIdx = androidSrc.indexOf('internal fun AppHostFunctions.openLocalModelFile');
  assert.notEqual(openModelIdx, -1, 'android host must define openLocalModelFile');
  const applyScIdx = androidSrc.indexOf('applySidecarState(s, effectiveSidecar)', openModelIdx);
  assert.notEqual(applyScIdx, -1, 'android openLocalModelFile must call applySidecarState');
  const clearAfterSc = androidSrc.indexOf('setState("viewMood", "")', applyScIdx);
  assert.ok(clearAfterSc === -1 || clearAfterSc - applyScIdx > 1500, 'android.kt must not wipe sidecar viewMood after applySidecarState');
});

test('sidecar and Studio hosts support exposure="auto" and adaptive exposure bounds', async () => {
  const autoClean = sanitizeSidecarConfig({
    viewer: {
      exposure: ' AUTO ',
      exposureMin: 0.4,
      exposureMax: 4.0,
      exposureSpeed: 2.0,
    },
  });
  assert.deepEqual(autoClean, {
    viewer: {
      exposure: 'auto',
      exposureMin: 0.4,
      exposureMax: 4.0,
      exposureSpeed: 2.0,
    },
  });
  assert.equal(sanitizeSidecarConfig({viewer: {exposure: 'bright'}}), null);
  assert.deepEqual(sanitizeSidecarConfig({viewer: {exposure: -0.5}}), {viewer: {exposure: 0}});
  assert.equal(
    sanitizeSidecarConfig({viewer: {exposureMin: 'abc', exposureMax: true, exposureSpeed: 0}}),
    null,
  );
  assert.equal(
    sanitizeSidecarConfig({viewer: {exposureMin: -1, exposureMax: '0x10', exposureSpeed: NaN}}),
    null,
  );

  const h = await createSidecarWebHarness({
    href: 'https://example.github.io/preview/?model=./house.glb',
    onFetch: (u) => {
      if (u === 'https://example.github.io/preview/house.studio.json') {
        return new Response(
          JSON.stringify({viewer: {exposure: 'auto', exposureMin: 0.5, exposureMax: 3.5, exposureSpeed: 1.8}}),
          {status: 200, headers: {'content-type': 'application/json'}},
        );
      }
      return new Response('', {status: 404});
    },
  });
  try {
    h.hosts['studio.init'].run({});
    await waitFor(() => h.state.get('modelUrl') === 'https://example.github.io/preview/house.glb');
    assert.equal(h.state.get('viewExposureAuto'), true);
    assert.equal(h.state.get('viewExposureAttr'), 'auto');
    assert.equal(h.state.get('viewExposureLabel'), 'Auto');
    assert.equal(h.state.get('viewExposureMin'), '0.5');
    assert.equal(h.state.get('viewExposureMax'), '3.5');
    assert.equal(h.state.get('viewExposureSpeed'), '1.8');
    assert.equal(h.mockViewer.getAttribute('exposure'), 'auto');

    // Dragging the manual slider disables Auto and updates label/attr.
    h.hosts['studio.setViewOption'].run({args: {key: 'exposure', value: 1.25}});
    assert.equal(h.state.get('viewExposureAuto'), false);
    assert.equal(h.state.get('viewExposureAttr'), '1.25');
    assert.equal(h.state.get('viewExposureLabel'), '1.25');
    assert.equal(h.mockViewer.getAttribute('exposure'), '1.25');

    // Toggling Auto back on restores auto mode.
    h.hosts['studio.setViewOption'].run({args: {key: 'exposureAuto', value: true}});
    assert.equal(h.state.get('viewExposureAuto'), true);
    assert.equal(h.state.get('viewExposureAttr'), 'auto');
    assert.equal(h.state.get('viewExposureLabel'), 'Auto');
    assert.equal(h.mockViewer.getAttribute('exposure'), 'auto');

    // Toggling Auto off restores the prior manual slider value.
    h.hosts['studio.setViewOption'].run({args: {key: 'exposureAuto', value: false}});
    assert.equal(h.state.get('viewExposureAuto'), false);
    assert.equal(h.state.get('viewExposureAttr'), '1.25');
    assert.equal(h.state.get('viewExposureLabel'), '1.25');

    // Reset restores sidecar auto-exposure.
    h.hosts['studio.resetView'].run({args: {}});
    assert.equal(h.state.get('viewExposureAuto'), true);
    assert.equal(h.state.get('viewExposureAttr'), 'auto');
    assert.equal(h.state.get('viewExposureMin'), '0.5');
  } finally {
    h.cleanup();
  }

  const tsxSrc = readStudioJsx(STUDIO_ROOT);
  for (const token of ['exposure={viewExposureAttr}', 'exposureMin={viewExposureMin}', 'exposureMax={viewExposureMax}', 'exposureSpeed={viewExposureSpeed}', "key: 'exposureAuto'"]) {
    assert.ok(tsxSrc.includes(token), `index.tsx must include ${token}`);
  }
  for (const hostPath of [ANDROID_HOST_PATH, IOS_HOST_PATH]) {
    const src = readHostSource(hostPath === WEB_HOST_PATH ? 'web' : hostPath === ANDROID_HOST_PATH ? 'android' : 'ios', STUDIO_ROOT);
    for (const token of ['"exposureAuto"', '"viewExposureAuto"', '"viewExposureAttr"', '"viewExposureMin"', '"viewExposureMax"', '"viewExposureSpeed"', 'applyViewerExposure', 'lastViewerExposure']) {
      assert.ok(src.includes(token), `${path.basename(hostPath)} must include ${token}`);
    }
  }
});

test('web.ts studio.renderCycles preserves photoRenderSource on error, toasts when overlay closed, and tracks canRenderCycles', async () => {
  let renderShouldFail = true;
  let lastPayload = null;
  const h = await createSidecarWebHarness({
    href: 'http://127.0.0.1:4310/',
    onFetch: (u, init) => {
      if (u.endsWith('/health')) {
        return new Response(
          JSON.stringify({
            ok: true,
            capabilities: ['cycles'],
            cycles: {provider: 'custom', label: 'Studio Cycles'},
          }),
          {status: 200, headers: {'Content-Type': 'application/json'}},
        );
      }
      if (u.endsWith('/project')) {
        return new Response(
          JSON.stringify({title: 'House', modelFile: 'model.glb', modelUrl: '/project/model.glb'}),
          {status: 200, headers: {'Content-Type': 'application/json'}},
        );
      }
      if (u.endsWith('/project/render-cycles')) {
        lastPayload = JSON.parse(String(init && init.body));
        if (renderShouldFail) {
          return new Response(JSON.stringify({error: 'Blender exited 1'}), {
            status: 502,
            headers: {'Content-Type': 'application/json'},
          });
        }
        return new Response(
          JSON.stringify({
            ok: true,
            mimeType: 'image/png',
            imageBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ZkAAAAASUVORK5CYII=',
          }),
          {status: 200, headers: {'Content-Type': 'application/json'}},
        );
      }
      return new Response('Not found', {status: 404});
    },
  });
  try {
    h.hosts['studio.init'].run({});
    await waitFor(() => h.state.get('bridgeConnected') === true);
    assert.equal(h.state.get('bridgeHasCycles'), true);
    assert.equal(h.state.get('canRenderCycles'), true);
    assert.equal(h.state.get('bridgeCyclesLabel'), 'Studio Cycles');

    // Simulate existing photoreal result while overlay is closed; failed Cycles must keep
    // photoRenderSource='photoreal', set photoErrorSource='cycles', and toast the real error.
    h.state.set('photoRenderSource', 'photoreal');
    h.state.set('photoOpen', false);
    h.state.set('hasSolar', false);
    h.state.set('timeOfDay', 19);
    await h.hosts['studio.renderCycles'].run({args: {samples: 32}});
    assert.equal(h.state.get('photoRenderSource'), 'photoreal');
    assert.equal(h.state.get('photoPendingSource'), '');
    assert.equal(h.state.get('photoErrorSource'), 'cycles');
    assert.equal(h.state.get('photoError'), 'Blender exited 1');
    assert.ok(h.toasts.some((t) => t.includes('Blender exited 1')));
    assert.equal(lastPayload.samples, 32);
    assert.equal(lastPayload.fovDeg, 30);
    assert.equal(lastPayload.timeoutMs, 180000);
    assert.equal(Object.prototype.hasOwnProperty.call(lastPayload, 'timeOfDay'), false);

    // Dismissing clears both photoError and photoErrorSource.
    h.hosts['studio.dismissPhotoError'].run({});
    assert.equal(h.state.get('photoError'), '');
    assert.equal(h.state.get('photoErrorSource'), '');

    // Switching to a standalone URL disables canRenderCycles while bridgeHasCycles remains true.
    await h.hosts['studio.openFromUrl'].run({args: {url: 'https://example.github.io/other.glb'}});
    assert.equal(h.state.get('bridgeHasCycles'), true);
    assert.equal(h.state.get('canRenderCycles'), false);
    h.toasts.length = 0;
    await h.hosts['studio.renderCycles'].run({args: {}});
    assert.ok(h.toasts.some((t) => /active bridge project/i.test(t)));

    // Verify formatPhotoFilename maps 'cycles' -> '_cycles.png'.
    const {formatPhotoFilename} = await import(pathToFileURL(path.join(STUDIO_ROOT, 'src', 'lib', 'photoreal_prompt.mjs')).href);
    assert.ok(formatPhotoFilename('House', 'cycles').endsWith('_cycles.png'));
  } finally {
    h.cleanup();
  }
});

test('sidecar timeout is 8000 ms across platforms, loopback uses no-store, and viewer allowlists stay in lockstep', async () => {
  assert.equal(SIDECAR_TIMEOUT_MS, 8000);
  const webSrc = readHostSource('web', STUDIO_ROOT);
  const androidSrc = readHostSource('android', STUDIO_ROOT);
  const iosSrc = readHostSource('ios', STUDIO_ROOT);
  assert.ok(webSrc.includes('SIDECAR_TIMEOUT_MS'), 'web host must reuse shared SIDECAR_TIMEOUT_MS');
  assert.ok(androidSrc.includes('val timeoutMs = 8_000'), 'android.kt timeout must be 8000 ms');
  assert.ok(iosSrc.includes('req.timeoutInterval = 8.0'), 'ios.swift timeout must be 8.0 s');

  for (const [label, src] of [['android.kt', androidSrc], ['ios.swift', iosSrc]]) {
    for (const token of [
      'defaultMinFieldOfView',
      'defaultMaxFieldOfView',
      'sanitizeSceneThreeLiveToSidecar',
      'mergeSidecarOverGlbDefaults',
      'readGlbThreeLiveFromFileUri',
      'readGlbThreeLiveFromUrl',
      'lastViewerSolar',
      'threeLiveJson',
    ]) {
      assert.ok(src.includes(token), `${label} must implement ${token}`);
    }
  }
  const indexSrc = readStudioJsx(STUDIO_ROOT);
  assert.ok(
    indexSrc.includes('threeLiveJson: e.threeLiveJson'),
    'index.tsx onSceneLoaded must forward threeLiveJson',
  );

  // Loopback sidecar fetch keeps cache: 'no-store'
  const h = await createSidecarWebHarness({
    href: 'http://127.0.0.1:4310/?model=./local.glb',
    onFetch: () => new Response('Not found', {status: 404}),
  });
  try {
    h.hosts['studio.init'].run({});
    await waitFor(() => h.fetchCalls.some((c) => c.url.endsWith('/local.studio.json')));
    const call = h.fetchCalls.find((c) => c.url.endsWith('/local.studio.json'));
    assert.equal(call.init.cache, 'no-store');
  } finally {
    h.cleanup();
  }

  // Lockstep between three-live/src/scene-three-live.ts SCENE_VIEWER_ATTR_KEYS and sidecar_config.mjs
  const corePath = path.resolve(STUDIO_ROOT, '..', '..', 'three-live', 'src', 'scene-three-live.ts');
  const coreSrc = fs.readFileSync(corePath, 'utf8');
  const m = coreSrc.match(/SCENE_VIEWER_ATTR_KEYS[^=]*=\s*'([^']+)'\.split/);
  assert.ok(m, 'SCENE_VIEWER_ATTR_KEYS must exist in scene-three-live.ts');
  assert.deepEqual(m[1].split(/\s+/), [...SIDECAR_VIEWER_ATTR_KEYS]);

  // Verify index.tsx binds minFieldOfView & maxFieldOfView before fieldOfView, and server.mjs forwards both
  const tsxSrc = fs.readFileSync(path.join(STUDIO_ROOT, 'src', 'index.tsx'), 'utf8');
  assert.ok(tsxSrc.includes('minFieldOfView={minFieldOfView}'), 'index.tsx must bind minFieldOfView');
  assert.ok(tsxSrc.includes('maxFieldOfView={maxFieldOfView}'), 'index.tsx must bind maxFieldOfView');
  assert.ok(
    tsxSrc.indexOf('maxFieldOfView={maxFieldOfView}') < tsxSrc.indexOf('fieldOfView={fieldOfView}'),
    'index.tsx must bind maxFieldOfView before fieldOfView',
  );
  const serverSrc = fs.readFileSync(SERVER_PATH, 'utf8');
  assert.ok(serverSrc.includes('co.minFieldOfView'), 'server.mjs must forward co.minFieldOfView');
  assert.ok(serverSrc.includes('co.maxFieldOfView'), 'server.mjs must forward co.maxFieldOfView');

  // Verify bridge project FOV bounds (camera.fieldOfView + viewer.maxFieldOfView) sync to state & survive resetView
  {
    const hb = await createSidecarWebHarness({
      href: 'http://127.0.0.1:4310/',
      onFetch: (u) => {
        if (u.endsWith('/health')) return new Response(JSON.stringify({ok: true}), {status: 200});
        if (u.endsWith('/project')) {
          return new Response(
            JSON.stringify({
              title: 'Bridge House',
              modelFile: 'house.glb',
              modelUrl: '/project/model.glb',
              camera: {orbit: '30deg 88deg 20m', fieldOfView: '38deg'},
              viewer: {minFieldOfView: '15deg', maxFieldOfView: '60deg'},
            }),
            {status: 200},
          );
        }
        return new Response('Not found', {status: 404});
      },
    });
    try {
      hb.hosts['studio.init'].run({});
      await waitFor(() => hb.state.get('bridgeConnected') === true);
      assert.equal(hb.state.get('defaultMinFieldOfView'), '15deg');
      assert.equal(hb.state.get('defaultMaxFieldOfView'), '60deg');
      assert.equal(hb.state.get('minFieldOfView'), '15deg');
      assert.equal(hb.state.get('maxFieldOfView'), '60deg');
      assert.equal(hb.state.get('fieldOfView'), '38deg');
      assert.equal(hb.mockViewer.getAttribute('max-field-of-view'), '60deg');
      hb.state.set('maxFieldOfView', '100deg');
      hb.state.set('fieldOfView', '75deg');
      await hb.hosts['studio.resetView'].run({});
      assert.equal(hb.state.get('minFieldOfView'), '15deg');
      assert.equal(hb.state.get('maxFieldOfView'), '60deg');
      assert.equal(hb.state.get('fieldOfView'), '38deg');
      assert.equal(hb.mockViewer.getAttribute('max-field-of-view'), '60deg');
    } finally {
      hb.cleanup();
    }
  }

  // Verify Android & iOS call resolveDefaultFovBounds in both applyProject and applySidecarState
  for (const [label, src] of [['android.kt', androidSrc], ['ios.swift', iosSrc]]) {
    const matches = src.match(/resolveDefaultFovBounds\(/g) || [];
    assert.ok(matches.length >= 3, `${label} must declare and call resolveDefaultFovBounds in applyProject and applySidecarState`);
    assert.ok(
      !src.includes('setState("maxFieldOfView", "")') && !src.includes('setState(key: "maxFieldOfView", value: "")')
        || (src.match(/setState\((?:key:\s*)?"maxFieldOfView",\s*(?:value:\s*)?""\)/g) || []).length === 1,
      `${label} should only clear maxFieldOfView in clearCameraState, not resetCamera/resetView`,
    );
  }
});

test('web.ts loads self-contained GLB scenes[0].extras.threeLive, honors sidecar precedence, preserves Reset FOV bounds, and clears on plain GLB', async () => {
  const glbThreeLive = JSON.parse(`{
    "__proto__": {"polluted": true},
    "title": "Modern Residence",
    "subtitle": "San Francisco, CA",
    "buildCmd": "rm -rf /",
    "photorealApiKey": "sk-secret",
    "entry": "house.js",
    "cameraOptions": {
      "cameraOrbit": "30deg 88.5deg 23.1m",
      "cameraTarget": "-0.5m 3.2m 3.5m",
      "fieldOfView": "38deg",
      "minFieldOfView": "12deg",
      "maxFieldOfView": "60deg",
      "minCameraOrbit": "auto auto 0.2m",
      "maxCameraOrbit": "auto 165deg 68m"
    },
    "viewer": {
      "toneMapping": "aces",
      "exposure": "auto",
      "exposureMin": 0.85,
      "exposureMax": 1.4,
      "bloom": 0.28,
      "ambientOcclusion": "gtao",
      "daylightLamps": "auto",
      "mood": "day",
      "maxActiveLocalLights": 44,
      "autoOpenDoors": true,
      "solar": {"latitude": 37.77, "longitude": -122.42, "northYawDeg": 0},
      "evilKey": "drop"
    }
  }`);

  const sanitized = sanitizeSceneThreeLiveToSidecar(glbThreeLive);
  assert.equal(({}).polluted, undefined);
  assert.equal(sanitized.buildCmd, undefined);
  assert.equal(sanitized.photorealApiKey, undefined);
  assert.equal(sanitized.entry, undefined);
  assert.equal(sanitized.viewer.evilKey, undefined);
  assert.equal(sanitized.camera.orbit, '30deg 88.5deg 23.1m');
  assert.equal(sanitized.camera.maxFieldOfView, '60deg');

  // 1. Standalone GLB with NO sidecar applies GLB defaults and preserves Reset FOV bounds.
  {
    const h = await createSidecarWebHarness({
      href: 'https://example.github.io/preview/?model=./house.glb',
      onFetch: () => new Response('Not found', {status: 404}),
    });
    try {
      h.hosts['studio.init'].run({});
      await waitFor(() => h.state.get('modelUrl') === 'https://example.github.io/preview/house.glb');
      h.mockViewer.loaded = true;
      h.mockViewer.sceneThreeLive = glbThreeLive;
      await h.hosts['studio.onSceneLoaded'].run({args: {}});

      assert.equal(h.state.get('title'), 'Modern Residence');
      assert.equal(h.state.get('subtitle'), 'San Francisco, CA');
      assert.equal(h.state.get('defaultCameraOrbit'), '30deg 88.5deg 23.1m');
      assert.equal(h.state.get('defaultCameraTarget'), '-0.5m 3.2m 3.5m');
      assert.equal(h.state.get('defaultFieldOfView'), '38deg');
      assert.equal(h.state.get('defaultMinFieldOfView'), '12deg');
      assert.equal(h.state.get('defaultMaxFieldOfView'), '60deg');
      assert.equal(h.state.get('viewToneMapping'), 'aces');
      assert.equal(h.state.get('viewExposureAuto'), true);
      assert.equal(h.state.get('viewExposureMin'), '0.85');
      assert.equal(h.state.get('viewAmbientOcclusion'), 'gtao');
      assert.equal(h.state.get('viewMood'), 'day');
      assert.equal(h.state.get('hasSolar'), true, 'standalone viewer.solar enables Sun UI even without ev.hasSolar');
      assert.equal(h.mockViewer.getAttribute('max-field-of-view'), '60deg');
      assert.equal(h.mockViewer.getAttribute('min-field-of-view'), '12deg');
      assert.equal(h.mockViewer.getAttribute('field-of-view'), '38deg');
      assert.equal(h.mockViewer.getAttribute('max-active-local-lights'), '44');
      assert.equal(h.mockViewer.getAttribute('evil-key'), null);

      // Simulate Frame lens raising maxFieldOfView to 100deg, then Reset restores 60deg & 38deg.
      h.state.set('maxFieldOfView', '100deg');
      h.state.set('fieldOfView', '72deg');
      h.mockViewer.setAttribute('max-field-of-view', '100deg');
      h.mockViewer.setAttribute('field-of-view', '72deg');
      await h.hosts['studio.resetCamera'].run({});
      assert.equal(h.state.get('maxFieldOfView'), '60deg');
      assert.equal(h.state.get('minFieldOfView'), '12deg');
      assert.equal(h.state.get('fieldOfView'), '38deg');
      assert.equal(h.mockViewer.getAttribute('max-field-of-view'), '60deg');
      assert.equal(h.mockViewer.getAttribute('field-of-view'), '38deg');

      // Switching to a plain GLB clears all prior GLB-embedded defaults.
      h.mockViewer.loaded = false;
      h.mockViewer.sceneThreeLive = null;
      await h.hosts['studio.openFromUrl'].run({args: {url: 'https://example.github.io/preview/plain.glb'}});
      h.mockViewer.loaded = true;
      await h.hosts['studio.onSceneLoaded'].run({args: {}});
      assert.equal(h.state.get('title'), 'plain');
      assert.equal(h.state.get('subtitle'), '');
      assert.equal(h.state.get('defaultCameraOrbit'), '');
      assert.equal(h.state.get('defaultFieldOfView'), '');
      assert.equal(h.state.get('defaultMaxFieldOfView'), '');
      assert.equal(h.state.get('viewToneMapping'), 'neutral');
      assert.equal(h.state.get('viewExposureAuto'), false);
      assert.equal(h.state.get('hasSolar'), false, 'plain GLB clears hasSolar');
      assert.equal(h.mockViewer.getAttribute('max-field-of-view'), null);
      assert.equal(h.mockViewer.getAttribute('max-active-local-lights'), null);
    } finally {
      h.cleanup();
    }
  }

  // 2. Sidecar overrides overlapping GLB extras while inheriting unset GLB fields.
  {
    const h = await createSidecarWebHarness({
      href: 'https://example.github.io/preview/?model=./house.glb',
      onFetch: (u) => {
        if (u.endsWith('/house.studio.json')) {
          return new Response(
            JSON.stringify({
              title: 'Sidecar Title',
              camera: {fieldOfView: '42deg'},
              viewer: {toneMapping: 'agx', maxFieldOfView: '80deg'},
            }),
            {status: 200},
          );
        }
        return new Response('Not found', {status: 404});
      },
    });
    try {
      h.hosts['studio.init'].run({});
      await waitFor(() => h.state.get('modelUrl') === 'https://example.github.io/preview/house.glb');
      h.mockViewer.loaded = true;
      h.mockViewer.sceneThreeLive = glbThreeLive;
      await h.hosts['studio.onSceneLoaded'].run({args: {}});

      assert.equal(h.state.get('title'), 'Sidecar Title', 'sidecar title wins');
      assert.equal(h.state.get('subtitle'), 'San Francisco, CA', 'unset subtitle inherits GLB');
      assert.equal(h.state.get('defaultFieldOfView'), '42deg', 'sidecar FOV wins');
      assert.equal(h.state.get('defaultMaxFieldOfView'), '80deg', 'sidecar viewer.maxFieldOfView wins');
      assert.equal(h.state.get('defaultMinFieldOfView'), '12deg', 'unset minFieldOfView inherits GLB');
      assert.equal(h.state.get('defaultCameraOrbit'), '30deg 88.5deg 23.1m', 'unset orbit inherits GLB');
      assert.equal(h.state.get('viewToneMapping'), 'agx', 'sidecar toneMapping wins');
      assert.equal(h.state.get('viewExposureAuto'), true, 'unset exposure inherits GLB');
      assert.equal(h.state.get('viewAmbientOcclusion'), 'gtao', 'unset AO inherits GLB');

      // Reset preserves sidecar 80deg maxFieldOfView & 42deg FOV.
      h.state.set('maxFieldOfView', '100deg');
      await h.hosts['studio.resetCamera'].run({});
      assert.equal(h.state.get('maxFieldOfView'), '80deg');
      assert.equal(h.state.get('fieldOfView'), '42deg');
    } finally {
      h.cleanup();
    }
  }
});

test('Bridge threeLiveJson honors explicit project precedence, one-shot guard on preserveView hot-reload, and Android/iOS parity', async () => {
  const threeLivePayload = JSON.stringify({
    title: 'Embedded GLB Title',
    subtitle: 'San Francisco, CA',
    cameraOptions: {
      cameraOrbit: '15deg 75deg 18m',
      fieldOfView: '40deg',
    },
    viewer: {
      exposure: 0.9,
      toneMapping: 'agx',
      ambientOcclusion: 'gtao',
    },
  });
  let glbRev = 1;
  const makeProject = (title = 'Modern Residence') => ({
    title,
    subtitle: '',
    entryFile: 'house.js',
    modelFile: 'house.glb',
    glbUrl: `/project/model.glb?v=${glbRev}`,
    camera: {orbit: '30deg 85deg 22m'},
    viewer: {exposure: 1.25},
  });

  const h = await createSidecarWebHarness({
    href: 'http://127.0.0.1:4310/',
    onFetch: (u) => {
      if (u.endsWith('/health')) return new Response(JSON.stringify({ok: true}), {status: 200});
      if (u.endsWith('/project')) return new Response(JSON.stringify(makeProject()), {status: 200});
      if (u.endsWith('/project/files')) {
        glbRev += 1;
        return new Response(JSON.stringify({ok: true, project: makeProject()}), {status: 200});
      }
      return new Response('Not found', {status: 404});
    },
  });
  try {
    h.hosts['studio.init'].run({});
    await waitFor(() => h.state.get('bridgeConnected') === true);

    // Initial load: explicit project title/orbit/exposure win, while unset subtitle/FOV/AO inherit threeLiveJson.
    h.mockViewer.loaded = true;
    await h.hosts['studio.onSceneLoaded'].run({args: {threeLiveJson: threeLivePayload}});
    assert.equal(h.state.get('title'), 'Modern Residence');
    assert.equal(h.state.get('subtitle'), 'San Francisco, CA');
    assert.equal(h.state.get('defaultCameraOrbit'), '30deg 85deg 22m');
    assert.equal(h.state.get('defaultFieldOfView'), '40deg');
    assert.equal(h.state.get('viewExposureAttr'), '1.25');
    assert.equal(h.state.get('viewToneMapping'), 'agx');
    assert.equal(h.state.get('viewAmbientOcclusion'), 'gtao');

    // User adjusts sliders before a preserveView=true rebuild.
    h.hosts['studio.setViewOption'].run({args: {key: 'exposure', value: 1.65}});
    h.state.set('fieldOfView', '52deg');
    h.mockViewer.setAttribute('field-of-view', '52deg');

    // Rebuild with preserveView=true must NOT re-apply threeLiveJson over user sliders.
    h.state.set('scriptModalPath', 'house.js');
    h.state.set('scriptModalCode', '// rebuilt');
    await h.hosts['studio.recompileScript'].run({});
    await h.hosts['studio.onSceneLoaded'].run({args: {threeLiveJson: threeLivePayload}});
    assert.equal(h.state.get('viewExposureAttr'), '1.65');
    assert.equal(h.state.get('fieldOfView'), '52deg');

    // Fresh !preserveView project load resets the one-shot guard and re-applies defaults.
    glbRev += 1;
    h.hosts['studio.connect'].run({args: {url: 'http://127.0.0.1:4310'}});
    await waitFor(() => String(h.state.get('modelUrl') || '').includes(`?v=${glbRev}`));
    await h.hosts['studio.onSceneLoaded'].run({args: {threeLiveJson: threeLivePayload}});
    assert.equal(h.state.get('viewExposureAttr'), '1.25');
    assert.equal(h.state.get('fieldOfView'), '40deg');
  } finally {
    h.cleanup();
  }

  // Native parity checks for iOS & Android threeLiveJson sidecar precedence + one-shot guard.
  const androidSrc = readHostSource('android', STUDIO_ROOT);
  const iosSrc = readHostSource('ios', STUDIO_ROOT);

  // 1. iOS applySidecarState sets title and subtitle when non-empty (matching Android).
  const iosApplyScMatch = iosSrc.match(/(?:private )?func applySidecarState\([\s\S]*?\n  \}/);
  assert.ok(iosApplyScMatch, 'ios.swift must define applySidecarState');
  assert.ok(iosApplyScMatch[0].includes('key: "title"'), 'ios.swift applySidecarState must set title');
  assert.ok(iosApplyScMatch[0].includes('key: "subtitle"'), 'ios.swift applySidecarState must set subtitle');

  // 2. Both Android and iOS guard studio.onSceneLoaded with activeSceneThreeLiveApplied,
  //    populate activeExplicitSidecar from project in applyProject (!preserveView),
  //    and reset activeSceneThreeLiveApplied in scene-open/close paths.
  for (const [label, src, fnPrefix, closeMarker] of [
    ['android.kt', androidSrc, 'internal fun AppHostFunctions.', 'HostFunctionRegistry.register("studio.closeProject")'],
    ['ios.swift', iosSrc, 'func ', 'reg.register("studio.closeProject")'],
  ]) {
    assert.ok(src.includes('activeSceneThreeLiveApplied'), `${label} must declare activeSceneThreeLiveApplied`);
    const onSceneIdx = src.indexOf('studio.onSceneLoaded');
    const onSceneSlice = src.slice(onSceneIdx, onSceneIdx + 2400);
    assert.ok(
      onSceneSlice.includes('activeSceneThreeLiveApplied') &&
        onSceneSlice.indexOf('activeSceneThreeLiveApplied') < onSceneSlice.indexOf('mergeSidecarOverGlbDefaults'),
      `${label} studio.onSceneLoaded must guard mergeSidecarOverGlbDefaults with activeSceneThreeLiveApplied`,
    );

    const applyProjIdx = src.indexOf(`${fnPrefix}applyProject(`);
    assert.ok(applyProjIdx !== -1, `${label} must define applyProject`);
    const applyProjSlice = src.slice(applyProjIdx, applyProjIdx + 4500);
    assert.ok(
      !applyProjSlice.includes('activeExplicitSidecar = null') &&
        !applyProjSlice.includes('activeExplicitSidecar = nil'),
      `${label} applyProject must populate activeExplicitSidecar from project instead of clearing to null/nil`,
    );
    assert.ok(
      applyProjSlice.includes('activeExplicitSidecar =') &&
        applyProjSlice.includes('activeSceneThreeLiveApplied = false'),
      `${label} applyProject (!preserveView) must populate activeExplicitSidecar and reset activeSceneThreeLiveApplied`,
    );

    for (const [name, marker] of [
      ['openLocalScriptFile', `${fnPrefix}openLocalScriptFile`],
      ['openLocalModelFile', `${fnPrefix}openLocalModelFile`],
      ['loadDemoById', `${fnPrefix}loadDemoById(`],
      ['studio.closeProject', closeMarker],
    ]) {
      const fnIdx = src.indexOf(marker);
      assert.ok(fnIdx !== -1, `${label} must contain ${name}`);
      const fnSlice = src.slice(fnIdx, fnIdx + 1800);
      assert.ok(
        fnSlice.includes('activeSceneThreeLiveApplied = false'),
        `${label} ${name} must reset activeSceneThreeLiveApplied = false`,
      );
    }

    const restoreIdx = src.indexOf(`${fnPrefix}restoreSceneSnapshot(`);
    assert.ok(restoreIdx !== -1, `${label} must define restoreSceneSnapshot`);
    assert.ok(
      src.slice(restoreIdx, restoreIdx + 1200).includes('activeSceneThreeLiveApplied = true'),
      `${label} restoreSceneSnapshot must set activeSceneThreeLiveApplied = true`,
    );
  }
});
