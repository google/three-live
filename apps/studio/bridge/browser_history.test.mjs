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
import {
  attachStudioController,
  createMockAetherRouter,
  stageWebHostModule,
} from './_test_host_loader.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const STUDIO_ROOT = path.resolve(__dirname, '..');

async function waitFor(predicate, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
}

async function createBrowserHistoryHarness(opts = {}) {
  const staged = stageWebHostModule({
    studioRoot: STUDIO_ROOT,
    prefix: 'studio-browser-history-test-',
  });
  const tmpDir = staged.tmpDir;
  const modPath = staged.entryPath;

  const state = new Map();
  const storage = new Map();
  const toasts = [];
  const fetchCalls = [];
  const winListeners = new Map();
  const createdBlobs = [];
  const revokedBlobs = [];
  let blobSeq = 1;
  let pickerFiles = [];
  let clearSceneCalls = 0;
  let hosts = null;

  const mockViewer = {
    attrs: new Map(),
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
    clearScene() {
      clearSceneCalls += 1;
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
    device: {
      showFilePicker: async () => ({status: 'picked', files: pickerFiles}),
    },
  };

  const initialHref = opts.href || 'https://example.github.io/three-live/studio/';
  const u0 = new URL(initialHref);
  const loc = {
    href: u0.href,
    origin: u0.origin,
    protocol: u0.protocol,
    pathname: u0.pathname,
    search: u0.search,
    hash: u0.hash,
  };

  const syncLoc = (nextHref) => {
    const u = new URL(nextHref, loc.href);
    loc.href = u.href;
    loc.origin = u.origin;
    loc.protocol = u.protocol;
    loc.pathname = u.pathname;
    loc.search = u.search;
    loc.hash = u.hash;
  };

  const entries = [{url: u0.pathname + u0.search + u0.hash, state: null}];
  let idx = 0;

  const emitWindowEvent = (type, ev) => {
    const list = winListeners.get(type) || [];
    for (const fn of list) fn(ev);
  };

  const hist = {
    get length() {
      return entries.length;
    },
    get state() {
      return entries[idx] ? entries[idx].state : null;
    },
    pushState(st, _title, next) {
      const u = new URL(String(next), loc.href);
      const rel = u.pathname + u.search + u.hash;
      entries.splice(idx + 1);
      entries.push({url: rel, state: st ? JSON.parse(JSON.stringify(st)) : null});
      idx = entries.length - 1;
      syncLoc(u.href);
    },
    replaceState(st, _title, next) {
      const u = new URL(String(next), loc.href);
      const rel = u.pathname + u.search + u.hash;
      entries[idx] = {url: rel, state: st ? JSON.parse(JSON.stringify(st)) : null};
      syncLoc(u.href);
    },
    back() {
      if (idx <= 0) return false;
      const prevHash = loc.hash;
      idx -= 1;
      syncLoc(entries[idx].url);
      emitWindowEvent('popstate', {state: entries[idx].state});
      if (loc.hash !== prevHash) emitWindowEvent('hashchange', {});
      return true;
    },
    forward() {
      if (idx >= entries.length - 1) return false;
      const prevHash = loc.hash;
      idx += 1;
      syncLoc(entries[idx].url);
      emitWindowEvent('popstate', {state: entries[idx].state});
      if (loc.hash !== prevHash) emitWindowEvent('hashchange', {});
      return true;
    },
    navigateExternal(nextUrl, nextState = null) {
      const prevHash = loc.hash;
      entries.splice(idx + 1);
      const u = new URL(String(nextUrl), loc.href);
      entries.push({url: u.pathname + u.search + u.hash, state: nextState});
      idx = entries.length - 1;
      syncLoc(u.href);
      emitWindowEvent('popstate', {state: nextState});
      if (loc.hash !== prevHash) emitWindowEvent('hashchange', {});
    },
    entries,
    get index() {
      return idx;
    },
  };

  const doc = {
    title: 'Three-Live Studio',
    querySelector: (sel) => (sel === 'three-live' ? mockViewer : null),
    getElementById: (id) => (id === 'studio_viewport' ? mockViewer : null),
    addEventListener() {},
    removeEventListener() {},
    body: {appendChild() {}},
    createElement: () => ({click() {}, remove() {}}),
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
    createObjectURL: URL.createObjectURL,
    revokeObjectURL: URL.revokeObjectURL,
  };

  const activeTimers = new Set();
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  globalThis.setTimeout = (fn, ms, ...rest) => {
    const id = realSetTimeout(() => {
      activeTimers.delete(id);
      fn(...rest);
    }, ms);
    activeTimers.add(id);
    return id;
  };
  globalThis.clearTimeout = (id) => {
    activeTimers.delete(id);
    return realClearTimeout(id);
  };

  URL.createObjectURL = () => {
    const id = `blob:studio-test-${blobSeq++}`;
    createdBlobs.push(id);
    return id;
  };
  URL.revokeObjectURL = (u) => {
    revokedBlobs.push(String(u));
  };

  globalThis.window = {
    Aether: aetherApi,
    location: loc,
    history: hist,
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = winListeners.get(type) || [];
      const i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
    },
    open() {},
  };
  globalThis.location = loc;
  globalThis.history = hist;
  globalThis.document = doc;
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {userAgent: 'Mozilla/5.0 (X11; Linux x86_64)'},
  });
  globalThis.localStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k),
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
    fetchCalls.push(u);
    if (opts.onFetch) return opts.onFetch(u, init);
    return new Response('Not found', {status: 404});
  };

  const router = createMockAetherRouter({
    loc,
    hist,
    doc,
    addWindowListener: (type, fn) => {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
  });
  aetherApi.router = router;

  const mod = await import(pathToFileURL(modPath).href);
  const ctrl = await attachStudioController({
    staged,
    aetherApi,
    rawHosts: mod.default,
    router,
    setHostsRef: (h) => { hosts = h; },
  });
  hosts = ctrl.hosts;

  return {
    hosts,
    state,
    toasts,
    fetchCalls,
    hist,
    loc,
    doc,
    mockViewer,
    createdBlobs,
    revokedBlobs,
    get clearSceneCalls() {
      return clearSceneCalls;
    },
    setPickerFiles(files) {
      pickerFiles = files;
    },
    cleanup() {
      ctrl.dispose();
      for (const id of activeTimers) realClearTimeout(id);
      activeTimers.clear();
      globalThis.setTimeout = prevGlobals.setTimeout;
      globalThis.clearTimeout = prevGlobals.clearTimeout;
      URL.createObjectURL = prevGlobals.createObjectURL;
      URL.revokeObjectURL = prevGlobals.revokeObjectURL;
      globalThis.window = prevGlobals.window;
      globalThis.document = prevGlobals.document;
      globalThis.localStorage = prevGlobals.localStorage;
      globalThis.location = prevGlobals.location;
      globalThis.history = prevGlobals.history;
      if (prevGlobals.navigator) {
        Object.defineProperty(globalThis, 'navigator', prevGlobals.navigator);
      } else {
        delete globalThis.navigator;
      }
      globalThis.MutationObserver = prevGlobals.MutationObserver;
      globalThis.EventSource = prevGlobals.EventSource;
      globalThis.fetch = prevGlobals.fetch;
      fs.rmSync(tmpDir, {recursive: true, force: true});
    },
  };
}

test('browser history: Home -> Demo -> Back returns to Home and Forward restores Demo', async () => {
  const manifest = [
    {id: 'chair', name: 'Lounge Chair', file: 'chair.js', description: 'Mid-century chair', featured: true},
    {id: 'house', name: 'Glass House', file: 'house.js', description: 'Modern house', featured: true},
  ];
  const h = await createBrowserHistoryHarness({
    href: 'https://example.github.io/three-live/studio/',
    onFetch: async (url) => {
      if (url.endsWith('/scenes/manifest.json')) {
        return new Response(JSON.stringify(manifest), {status: 200});
      }
      if (url.endsWith('/scenes/chair.js')) {
        return new Response('// chair scene\nscene.add(new THREE.Mesh());', {status: 200});
      }
      if (url.endsWith('/scenes/house.js')) {
        return new Response('// house scene\nscene.add(new THREE.Mesh());', {status: 200});
      }
      return new Response('Not found', {status: 404});
    },
  });

  try {
    h.hosts['studio.init'].run({});
    await waitFor(() => h.state.get('appReady') === true);
    assert.equal(h.hist.length, 1);
    assert.equal(h.hist.state?.studioNav, 'home');
    assert.equal(h.doc.title, 'Three-Live Studio');
    assert.equal(h.state.get('hasModel'), undefined);

    // Home -> Demo pushes a history entry.
    await h.hosts['studio.loadDemo'].run({args: {id: 'chair'}});
    assert.equal(h.hist.length, 2);
    assert.equal(h.loc.search, '?demo=chair');
    assert.equal(h.hist.state?.studioNav, 'scene');
    assert.equal(h.hist.state?.kind, 'demo');
    assert.equal(h.state.get('hasModel'), true);
    assert.equal(h.state.get('activeDemoId'), 'chair');
    assert.equal(h.doc.title, 'Lounge Chair — Three-Live Studio');

    // View tweaks / camera reset must not push browser history entries.
    h.hosts['studio.setViewOption'].run({args: {key: 'autoRotate', value: true}});
    h.hosts['studio.resetCamera'].run({});
    assert.equal(h.hist.length, 2);

    // Back returns to Home zero-state instead of leaving Studio.
    assert.equal(h.hist.back(), true);
    await waitFor(() => h.state.get('hasModel') === false);
    assert.equal(h.loc.search, '');
    assert.equal(h.state.get('inlineCode'), '');
    assert.equal(h.state.get('activeDemoId'), '');
    assert.equal(h.doc.title, 'Three-Live Studio');
    assert.ok(h.clearSceneCalls >= 1, 'Back to Home should clear the viewport scene');

    // Forward restores the demo cleanly without pushing a duplicate entry.
    assert.equal(h.hist.forward(), true);
    await waitFor(() => h.state.get('hasModel') === true && h.state.get('activeDemoId') === 'chair');
    assert.equal(h.hist.length, 2);
    assert.equal(h.loc.search, '?demo=chair');
    assert.equal(h.doc.title, 'Lounge Chair — Three-Live Studio');
  } finally {
    h.cleanup();
  }
});

test('browser history: Home -> Model A -> Model B, dedup same URL, failed load rollback, Back/Forward', async () => {
  const h = await createBrowserHistoryHarness({
    href: 'https://serve.example/asset/demo/',
    onFetch: async (url) => {
      if (url.endsWith('/house.studio.json')) {
        return new Response(JSON.stringify({title: 'Modern Residence'}), {status: 200});
      }
      if (url.endsWith('/villa.studio.json')) {
        return new Response(JSON.stringify({title: 'Hillside Villa'}), {status: 200});
      }
      return new Response('Not found', {status: 404});
    },
  });

  try {
    h.hosts['studio.init'].run({});
    await waitFor(() => h.state.get('appReady') === true);
    assert.equal(h.hist.length, 1);

    // Open Model A via Create -> URL and complete compile.
    await h.hosts['studio.openFromUrl'].run({args: {url: './house.glb'}});
    await h.hosts['studio.onSceneLoaded'].run({args: {meshCount: 10, triCount: 100}});
    assert.equal(h.hist.length, 2);
    assert.equal(h.loc.search, '?model=.%2Fhouse.glb');
    assert.equal(h.doc.title, 'Modern Residence — Three-Live Studio');

    // Open Model B via Create -> URL and complete compile.
    await h.hosts['studio.openFromUrl'].run({args: {url: './villa.glb'}});
    await h.hosts['studio.onSceneLoaded'].run({args: {meshCount: 12, triCount: 120}});
    assert.equal(h.hist.length, 3);
    assert.equal(h.loc.search, '?model=.%2Fvilla.glb');
    assert.equal(h.doc.title, 'Hillside Villa — Three-Live Studio');

    // Re-opening the already open URL must not push a duplicate history entry.
    await h.hosts['studio.openFromUrl'].run({args: {url: './villa.glb'}});
    assert.equal(h.hist.length, 3);

    // Failed URL load rolls back without pushing a broken history entry.
    await h.hosts['studio.openFromUrl'].run({args: {url: './broken.glb'}});
    await h.hosts['studio.onSceneError'].run({args: {message: 'HTTP 404'}});
    assert.equal(h.hist.length, 3);
    assert.equal(h.loc.search, '?model=.%2Fvilla.glb');
    assert.equal(h.doc.title, 'Hillside Villa — Three-Live Studio');

    // Back: Model B -> Model A -> Home.
    assert.equal(h.hist.back(), true);
    await waitFor(() => String(h.state.get('modelUrl') || '').endsWith('/house.glb'));
    assert.equal(h.state.get('hasModel'), true);
    assert.equal(h.doc.title, 'Modern Residence — Three-Live Studio');

    assert.equal(h.hist.back(), true);
    await waitFor(() => h.state.get('hasModel') === false);
    assert.equal(h.loc.search, '');
    assert.equal(h.doc.title, 'Three-Live Studio');

    // Forward: Home -> Model A.
    assert.equal(h.hist.forward(), true);
    await waitFor(() => String(h.state.get('modelUrl') || '').endsWith('/house.glb'));
    assert.equal(h.state.get('hasModel'), true);
  } finally {
    h.cleanup();
  }
});

test('browser history: direct deep link follows standard web behavior (no synthetic Home) and Close pushes Home', async () => {
  const h = await createBrowserHistoryHarness({
    href: 'https://serve.example/asset/3b56/?model=./house.glb',
    onFetch: async (url) => {
      if (url.endsWith('/house.studio.json')) {
        return new Response(JSON.stringify({title: 'Oakland House'}), {status: 200});
      }
      return new Response('Not found', {status: 404});
    },
  });

  try {
    h.hosts['studio.init'].run({});
    await waitFor(() => h.state.get('appReady') === true);
    // Standard web behavior: single entry in browser history on direct deep link.
    assert.equal(h.hist.length, 1);
    assert.equal(h.hist.state?.studioNav, 'scene');
    assert.equal(h.hist.state?.kind, 'url');
    assert.equal(h.state.get('hasModel'), true);
    assert.equal(h.doc.title, 'Oakland House — Three-Live Studio');

    // Clicking Home pushes a Home entry so Back returns to the model.
    await h.hosts['studio.closeProject'].run({});
    assert.equal(h.hist.length, 2);
    assert.equal(h.hist.state?.studioNav, 'home');
    assert.equal(h.loc.pathname + h.loc.search, '/asset/3b56/');
    assert.equal(h.state.get('hasModel'), false);
    assert.equal(h.doc.title, 'Three-Live Studio');

    // Clicking Home while already on Home does not push a duplicate entry.
    await h.hosts['studio.closeProject'].run({});
    assert.equal(h.hist.length, 2);

    // Back returns to the deep-linked model; Forward returns to Home.
    assert.equal(h.hist.back(), true);
    await waitFor(() => h.state.get('hasModel') === true && String(h.state.get('modelUrl') || '').endsWith('/house.glb'));
    assert.equal(h.doc.title, 'Oakland House — Three-Live Studio');

    assert.equal(h.hist.forward(), true);
    await waitFor(() => h.state.get('hasModel') === false);
    assert.equal(h.doc.title, 'Three-Live Studio');
  } finally {
    h.cleanup();
  }
});

test('browser history: local dropped GLB and pasted script support Back/Forward with blob pinning and deduped hashchange', async () => {
  const h = await createBrowserHistoryHarness({
    href: 'https://example.github.io/three-live/studio/',
  });

  try {
    h.hosts['studio.init'].run({});
    await waitFor(() => h.state.get('appReady') === true);
    assert.equal(h.hist.length, 1);

    // Open local GLB via file picker (creates blob URL).
    h.setPickerFiles([
      {
        name: 'custom_house.glb',
        file: {size: 12345},
      },
    ]);
    await h.hosts['studio.pickCreateFiles'].run({args: {kind: 'open'}});
    assert.equal(h.hist.length, 2);
    assert.equal(h.hist.state?.studioNav, 'scene');
    assert.equal(h.hist.state?.kind, 'local');
    const localBlob = h.state.get('modelUrl');
    assert.ok(String(localBlob).startsWith('blob:'), 'expected local blob URL');
    assert.equal(h.doc.title, 'custom_house — Three-Live Studio');

    const flushNav = () => new Promise((r) => setTimeout(r, 10));
    // Back to Home preserves the pinned blob URL so Forward can restore it.
    assert.equal(h.hist.back(), true);
    await flushNav();
    assert.equal(h.state.get('hasModel'), false);
    assert.equal(h.doc.title, 'Three-Live Studio');
    assert.ok(!h.revokedBlobs.includes(localBlob), 'pinned local nav blob URL must not be revoked on Back');

    // Forward restores the local GLB without re-uploading.
    assert.equal(h.hist.forward(), true);
    await flushNav();
    assert.equal(h.state.get('hasModel'), true);
    assert.equal(h.state.get('modelUrl'), localBlob);
    assert.equal(h.doc.title, 'custom_house — Three-Live Studio');

    // Paste a script -> pushes a second local history entry on compile success.
    await h.hosts['studio.compilePastedScript'].run({
      args: {filename: 'pavilion.js', code: 'scene.add(new THREE.Mesh());'},
    });
    await h.hosts['studio.onSceneLoaded'].run({args: {meshCount: 1, triCount: 12}});
    assert.equal(h.hist.length, 3);
    assert.equal(h.state.get('inlineCode'), 'scene.add(new THREE.Mesh());');
    assert.equal(h.doc.title, 'pavilion — Three-Live Studio');

    // Back -> local GLB, Back -> Home, Forward x2 -> pasted script.
    assert.equal(h.hist.back(), true);
    await flushNav();
    assert.equal(h.state.get('modelUrl'), localBlob);
    assert.equal(h.state.get('inlineCode'), '');
    assert.equal(h.doc.title, 'custom_house — Three-Live Studio');

    assert.equal(h.hist.back(), true);
    await flushNav();
    assert.equal(h.state.get('hasModel'), false);

    assert.equal(h.hist.forward(), true);
    await flushNav();
    assert.equal(h.state.get('modelUrl'), localBlob);
    assert.equal(h.hist.forward(), true);
    await flushNav();
    assert.equal(h.state.get('inlineCode'), 'scene.add(new THREE.Mesh());');

    // Stale/evicted local navId (e.g. restored browser tab) falls back cleanly to Home.
    h.hist.navigateExternal('/three-live/studio/', {studioNav: 'scene', kind: 'local', navId: 9999});
    await flushNav();
    assert.equal(h.state.get('hasModel'), false);
    assert.ok(h.toasts.some((t) => /no longer cached/i.test(t)));

    // Pasting a #s= share URL into Open from URL pushes a bookmarkable hash URL and deduplicates popstate+hashchange.
    const rawCode = 'scene.add(new THREE.Mesh(new THREE.BoxGeometry()));';
    const b64 = Buffer.from(rawCode, 'utf8')
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
    await h.hosts['studio.openFromUrl'].run({
      args: {url: `https://example.github.io/three-live/studio/#s=b:${b64}`},
    });
    await h.hosts['studio.onSceneLoaded'].run({args: {meshCount: 1, triCount: 12}});
    assert.equal(h.loc.hash, `#s=b:${b64}`);
    const beforeBackToasts = h.toasts.length;
    assert.equal(h.hist.back(), true);
    await flushNav();
    assert.equal(h.state.get('hasModel'), false);
    // Forward triggers both popstate and hashchange; Shared scene toast must only fire once.
    assert.equal(h.hist.forward(), true);
    await waitFor(() => h.state.get('hasModel') === true);
    const sharedToasts = h.toasts.slice(beforeBackToasts).filter((t) => t === 'Loaded shared scene');
    assert.equal(sharedToasts.length, 1, 'popstate + hashchange should not double-load shared scene');
  } finally {
    h.cleanup();
  }
});
