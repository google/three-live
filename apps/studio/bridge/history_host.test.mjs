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
import {readStudioFile, readStudioJsx} from './_test_studio_source.mjs';
import {
  S4A_MIGRATED_HANDLERS,
  S4B_MIGRATED_HANDLERS,
  attachStudioController,
  createMockAetherRouter,
  readHostSource,
  readSharedLibSource,
  stageWebHostModule,
} from './_test_host_loader.mjs';
import {
  computeHideAllLayers,
  computeLayerFilter,
  computeShowAllLayers,
  computeSoloLayer,
  computeToggleLayer,
} from '../src/lib/layers.mjs';
import {computeCreateAiSettingsState} from '../src/lib/ui_actions.mjs';
import {
  computeClearMeasure,
  computeMeasureComplete,
  computeMeasureStart,
} from '../src/lib/view_options.mjs';
import {createBridgeServer} from './server.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_ROOT = path.resolve(__dirname, '..');
const WEB_HOST_PATH = path.join(STUDIO_ROOT, 'src', 'host_functions', 'web.ts');
const ANDROID_HOST_PATH = path.join(STUDIO_ROOT, 'src', 'host_functions', 'android.kt');
const IOS_HOST_PATH = path.join(STUDIO_ROOT, 'src', 'host_functions', 'ios.swift');
const readHostByPath = (p) =>
  readHostSource(p === WEB_HOST_PATH ? 'web' : p === ANDROID_HOST_PATH ? 'android' : 'ios', STUDIO_ROOT);

function makeMinimalGlb(gltfObj) {
  let json = Buffer.from(JSON.stringify(gltfObj), 'utf8');
  const pad = (4 - (json.length % 4)) % 4;
  if (pad) json = Buffer.concat([json, Buffer.alloc(pad, 0x20)]);
  const total = 12 + 8 + json.length;
  const header = Buffer.alloc(20);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(total, 8);
  header.writeUInt32LE(json.length, 12);
  header.writeUInt32LE(0x4e4f534a, 16);
  return Buffer.concat([header, json]);
}

async function waitFor(predicate, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
}

async function startServer(opts) {
  const bridge = createBridgeServer(opts);
  await new Promise((resolve) => bridge.server.listen(0, '127.0.0.1', resolve));
  const {port} = bridge.server.address();
  return {
    bridge,
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => {
      bridge.server.closeAllConnections?.();
      return new Promise((resolve) => bridge.server.close(resolve));
    },
  };
}

/**
 * Loads `apps/studio/src/host_functions/web.ts` in an isolated Node environment
 * with mock Aether state store, `<three-live>` viewer, and Direct LLM bundle.
 */
async function createWebHostHarness(opts = {}) {
  const harnessId = `${process.pid}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;

  const state = new Map();
  const storage = new Map();
  const editLog = [];
  const executedScripts = [];
  let undoStack = [];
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
    addEventListener() {},
    removeEventListener() {},
    getCameraOrbit() {
      return {theta: 0.5, phi: 1.1, radius: 5};
    },
    getCameraTarget() {
      return {x: 0, y: 0, z: 0};
    },
    async executeScript(code) {
      executedScripts.push(code);
      undoStack = [];
    },
  };

  function dispatchPendingEdit(payloadStr) {
    const parsed = JSON.parse(payloadStr);
    editLog.push(parsed);
    if (typeof opts.onEditDispatch === 'function') {
      const custom = opts.onEditDispatch(parsed, (receipt) => {
        hosts['studio.onEditResult'].run({args: receipt});
      });
      if (custom !== undefined) return;
    }
    if (parsed.op === 'undo') {
      if (undoStack.length > 0) undoStack.pop();
    } else {
      undoStack.push(parsed);
    }
    const receipt = {
      op: parsed.op,
      applied: true,
      undoDepth: undoStack.length,
    };
    queueMicrotask(() => {
      hosts['studio.onEditResult'].run({args: receipt});
    });
  }

  let disposed = false;
  let activeSubOnDelta = null;
  let activeSubOnEvent = null;
  let activeEditSubOnEvent = null;
  const aetherApi = {
    read(k) {
      return disposed ? undefined : state.get(k);
    },
    write(k, v) {
      if (disposed) return;
      state.set(k, v);
      if (k === 'editRevision') {
        const payload = state.get('editPayload');
        if (typeof payload === 'string' && payload) {
          dispatchPendingEdit(payload);
        }
      }
    },
    batch(fn) {
      if (disposed) return;
      fn();
    },
    ...(opts.mockSubscribe
      ? {
          subscribe(first, second) {
            const subOpts = first && typeof first === 'object' && !Array.isArray(first) ? first : (second || {});
            const ep = String(subOpts.endpoint || '');
            if (typeof subOpts.onStateDelta === 'function') activeSubOnDelta = subOpts.onStateDelta;
            if (typeof subOpts.onEvent === 'function') {
              if (ep.includes('/edit/')) activeEditSubOnEvent = subOpts.onEvent;
              else activeSubOnEvent = subOpts.onEvent;
            }
            return () => {
              if (activeSubOnDelta === subOpts.onStateDelta) activeSubOnDelta = null;
              if (activeEditSubOnEvent === subOpts.onEvent) activeEditSubOnEvent = null;
              if (activeSubOnEvent === subOpts.onEvent) activeSubOnEvent = null;
            };
          },
        }
      : {}),
    host(name, args = {}) {
      if (!hosts || !hosts[name]) {
        throw new Error(`Unknown host function: ${name}`);
      }
      return hosts[name].run({args});
    },
    device: {
      showFilePicker: opts.showFilePicker || (async () => []),
    },
  };

  const prevGlobals = {
    window: globalThis.window,
    document: globalThis.document,
    localStorage: globalThis.localStorage,
    location: globalThis.location,
    MutationObserver: globalThis.MutationObserver,
    EventSource: globalThis.EventSource,
    fetch: globalThis.fetch,
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
  };

  const activeTimers = new Set();
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  const harnessSetTimeout = (fn, ms, ...rest) => {
    if (disposed) return 0;
    const id = realSetTimeout(() => {
      activeTimers.delete(id);
      if (!disposed) fn(...rest);
    }, ms);
    activeTimers.add(id);
    return id;
  };
  const harnessClearTimeout = (id) => {
    activeTimers.delete(id);
    return realClearTimeout(id);
  };
  globalThis.setTimeout = harnessSetTimeout;
  globalThis.clearTimeout = harnessClearTimeout;

  const realFetch = globalThis.fetch;
  const llmReplies = opts.llmReplies ? opts.llmReplies.slice() : [];
  const nextEditCodes = opts.editCodes ? opts.editCodes.slice() : [];

  const winListeners = new Map();
  const win = {
    Aether: aetherApi,
    location: {origin: 'http://127.0.0.1:4310', href: 'http://127.0.0.1:4310/', search: '', hash: ''},
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = winListeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    open() {},
    ThreeLiveBundle: {
      createAIChatProvider() {
        return {
          async complete() {
            const reply = llmReplies.shift();
            if (reply === undefined) throw new Error('No mocked LLM reply queued');
            return reply;
          },
        };
      },
      async editScene(_tl, prompt, {source}) {
        const nextCode = nextEditCodes.shift();
        const code = nextCode !== undefined ? nextCode : `${source}\n// edited: ${prompt}\n`;
        executedScripts.push(code);
        undoStack = [];
        return {applied: true, code};
      },
    },
  };

  const localStorageMock = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k),
  };
  const doc = {
    querySelector(sel) {
      return sel === 'three-live' ? mockViewer : null;
    },
    getElementById(id) {
      return id === 'studio_viewport' ? mockViewer : null;
    },
    addEventListener() {},
    removeEventListener() {},
    body: {appendChild() {}},
    createElement() {
      return {click() {}, remove() {}};
    },
  };
  const harnessFetch = async (url, init) => {
    if (disposed) return new Promise(() => {});
    const u = String(url);
    if (
      (opts.llmReplies || opts.editCodes) &&
      (u.includes('api.openai.com') || u.includes('generativelanguage.googleapis.com') || u.includes('api.anthropic.com'))
    ) {
      const bodyStr = String((init && init.body) || '');
      const isTier2 = bodyStr.includes('Current script:') || bodyStr.includes('complete updated');
      let content;
      if (isTier2 && nextEditCodes.length > 0) {
        content = '```js\n' + nextEditCodes.shift() + '\n```';
      } else if (llmReplies.length > 0) {
        content = llmReplies.shift();
      } else if (nextEditCodes.length > 0) {
        content = '```js\n' + nextEditCodes.shift() + '\n```';
      } else if (isTier2) {
        content = '```js\n// edited\nconst edited = 1;\n```';
      } else {
        throw new Error('No mocked LLM reply queued');
      }
      if (u.includes('generativelanguage.googleapis.com') && u.includes(':generateContent')) {
        return new Response(JSON.stringify({candidates: [{content: {parts: [{text: content}]}}]}), {
          status: 200,
          headers: {'Content-Type': 'application/json'},
        });
      }
      if (u.includes('api.anthropic.com')) {
        return new Response(JSON.stringify({content: [{type: 'text', text: content}]}), {
          status: 200,
          headers: {'Content-Type': 'application/json'},
        });
      }
      return new Response(JSON.stringify({choices: [{message: {content}}]}), {
        status: 200,
        headers: {'Content-Type': 'application/json'},
      });
    }
    if (opts.fetchWrapper) {
      const res = await opts.fetchWrapper(url, init, realFetch);
      if (res) {
        if (typeof res.text !== 'function' && typeof res.json === 'function') {
          const origJson = res.json.bind(res);
          res.text = async () => JSON.stringify(await origJson());
        }
        return res;
      }
    }
    return realFetch(url, init);
  };

  globalThis.window = win;
  globalThis.location = win.location;
  globalThis.localStorage = localStorageMock;
  globalThis.document = doc;
  globalThis.MutationObserver = class {
    observe() {}
    disconnect() {}
  };
  globalThis.EventSource = class {
    close() {}
  };
  // Note: web.ts must also update `globalThis.fetch` so host-side helpers like readBundledAssetWeb see the wrapper.
  globalThis.fetch = harnessFetch;

  // Bind per-harness browser globals lexically so any unawaited async work
  // settling after cleanup() cannot mutate a later test's globalThis.window
  // or throw ReferenceError: window is not defined.
  const envKey = `__studioWebHostEnv_${harnessId}`;
  globalThis[envKey] = {
    window: win,
    document: doc,
    location: win.location,
    localStorage: localStorageMock,
    fetch: harnessFetch,
    setTimeout: harnessSetTimeout,
    clearTimeout: harnessClearTimeout,
  };
  const envPreamble =
    `const {window, document, location, localStorage, fetch, setTimeout, clearTimeout} = globalThis.${envKey};`;
  const staged = stageWebHostModule({
    studioRoot: STUDIO_ROOT,
    prefix: 'studio-web-host-test-',
    modulePreamble: envPreamble,
  });
  const tmpDir = staged.tmpDir;
  const modPath = staged.entryPath;

  let mod;
  try {
    mod = await import(pathToFileURL(modPath).href);
  } finally {
    delete globalThis[envKey];
  }
  const router = createMockAetherRouter({loc: win.location, doc});
  aetherApi.router = router;
  const ctrl = await attachStudioController({
    staged,
    aetherApi,
    rawHosts: mod.default,
    router,
    getFetch: () => harnessFetch,
    setHostsRef: (h) => { hosts = h; },
  });
  hosts = ctrl.hosts;

  return {
    hosts,
    rawHosts: mod.default,
    runtime: ctrl.runtime,
    store: ctrl.store,
    nav: ctrl.nav,
    winListeners,
    state,
    editLog,
    executedScripts,
    mockViewer,
    drain: ctrl.drain,
    getUndoStack: () => undoStack.slice(),
    setUndoDepth: (n) => {
      undoStack = Array.from({length: n}, (_, i) => ({op: 'stub', i}));
    },
    emitSseEvent: (ev) => {
      const fn = activeEditSubOnEvent || activeSubOnEvent;
      if (fn) {
        fn({event: 'message', data: JSON.stringify(ev)});
      } else if (activeSubOnDelta) {
        activeSubOnDelta({__studioSseEvent: JSON.stringify(ev)});
      } else {
        throw new Error('No active SSE subscriber');
      }
    },
    cleanup() {
      disposed = true;
      ctrl.dispose();
      for (const id of activeTimers) realClearTimeout(id);
      activeTimers.clear();
      for (const [k, v] of Object.entries(prevGlobals)) {
        if (v === undefined) delete globalThis[k];
        else globalThis[k] = v;
      }
      fs.rmSync(tmpDir, {recursive: true, force: true});
    },
  };
}

test('web.ts offline branched history keeps sibling branches, follows parentId on Undo, and replays patches on restore', async () => {
  const h = await createWebHostHarness({
    llmReplies: [
      JSON.stringify({op: 'remove', target: 'Chair_A', summary: 'drop Chair_A'}),
      JSON.stringify({op: 'remove', target: 'Chair_B', summary: 'drop Chair_B'}),
    ],
    editCodes: ['// v4 rewritten script\nconst v = 4;\n'],
  });
  try {
    // Load initial .js script offline -> v1 (root, parentId: null)
    h.state.set('bridgeConnected', false);
    h.state.set('backendMode', 'direct');
    h.state.set('directProvider', 'openai');
    h.state.set('directApiKey', 'sk-test');
    await h.hosts['studio.saveDirectSettings'].run({});
    h.state.set('editSpeedMode', 'auto');
    h.state.set('hasModel', true);

    const fileV1 = {
      name: 'room.js',
      async text() {
        return '// v1 base script\nconst v = 1;\n';
      },
    };
    globalThis.window.Aether.device.showFilePicker = async () => ({
      status: 'picked',
      files: [{name: 'room.js', file: fileV1}],
    });
    const prevCreateObjUrl = URL.createObjectURL;
    URL.createObjectURL = () => 'blob:mock-room';
    try {
      await h.hosts['studio.pickFiles'].run({args: {mode: 'source'}});
    } finally {
      URL.createObjectURL = prevCreateObjUrl;
    }
    assert.equal(h.state.get('activeVersionId'), 'v1');
    assert.equal(h.state.get('canUndo'), false);
    assert.equal(h.state.get('versions')[0].parentId, null);

    // Branch A: Tier 1 fast patch (v1 -> v2)
    h.state.set('selections', [{mesh: 'Chair_A', hitX: 0, hitY: 0, hitZ: 0}]);
    h.state.set('promptText', 'remove Chair_A');
    await h.hosts['studio.sendEdit'].run({});
    assert.equal(h.state.get('activeVersionId'), 'v2');
    assert.equal(h.state.get('canUndo'), true);
    assert.equal(h.state.get('versions').find((v) => v.id === 'v2').parentId, 'v1');
    assert.equal(h.getUndoStack().length, 1);

    // Restore v1 -> undoes Chair_A patch AND preserves v2 in history
    await h.hosts['studio.restoreVersion'].run({args: {versionId: 'v1'}});
    assert.equal(h.state.get('activeVersionId'), 'v1');
    assert.equal(h.state.get('canUndo'), false);
    assert.equal(h.getUndoStack().length, 0);
    assert.deepEqual(
      h.state.get('versions').map((v) => v.id),
      ['v1', 'v2'],
    );

    // Branch B: Tier 1 fast patch from v1 (v1 -> v3, sibling of v2)
    h.state.set('selections', [{mesh: 'Chair_B', hitX: 0, hitY: 0, hitZ: 0}]);
    h.state.set('promptText', 'remove Chair_B');
    await h.hosts['studio.sendEdit'].run({});
    assert.equal(h.state.get('activeVersionId'), 'v3');
    assert.deepEqual(
      h.state.get('versions').map((v) => ({id: v.id, parentId: v.parentId})),
      [
        {id: 'v1', parentId: null},
        {id: 'v2', parentId: 'v1'},
        {id: 'v3', parentId: 'v1'},
      ],
    );

    // Undo from v3 must restore parentId (v1), NOT linear predecessor (v2), and NOT pop v3!
    await h.hosts['studio.undoVersion'].run({});
    await waitFor(() => h.state.get('activeVersionId') === 'v1');
    assert.equal(h.state.get('activeVersionId'), 'v1');
    assert.equal(h.getUndoStack().length, 0);
    assert.deepEqual(
      h.state.get('versions').map((v) => v.id),
      ['v1', 'v2', 'v3'],
    );

    // Forward restore to v2 replays Chair_A patch
    h.editLog.length = 0;
    await h.hosts['studio.restoreVersion'].run({args: {versionId: 'v2'}});
    assert.equal(h.state.get('activeVersionId'), 'v2');
    assert.deepEqual(
      h.editLog.map((e) => `${e.op}:${e.target || ''}`),
      ['remove:Chair_A'],
    );

    // Cross-branch restore v2 -> v3 undoes Chair_A and replays Chair_B
    h.editLog.length = 0;
    await h.hosts['studio.restoreVersion'].run({args: {versionId: 'v3'}});
    assert.equal(h.state.get('activeVersionId'), 'v3');
    assert.deepEqual(
      h.editLog.map((e) => `${e.op}:${e.target || ''}`),
      ['undo:', 'remove:Chair_B'],
    );

    // Tier 2 full edit from v3 -> v4 (parentId: v3), then Undo restores v3 (reloads v1 base + replays Chair_B)
    h.state.set('editSpeedMode', 'full');
    h.state.set('promptText', 'rewrite entire room');
    await h.hosts['studio.sendEdit'].run({});
    assert.equal(h.state.get('activeVersionId'), 'v4');
    assert.equal(h.state.get('versions').find((v) => v.id === 'v4').parentId, 'v3');

    h.editLog.length = 0;
    h.executedScripts.length = 0;
    await h.hosts['studio.undoVersion'].run({});
    await waitFor(() => h.state.get('activeVersionId') === 'v3');
    assert.equal(h.state.get('activeVersionId'), 'v3');
    assert.match(h.executedScripts[0], /v1 base script/);
    assert.deepEqual(
      h.editLog.map((e) => `${e.op}:${e.target || ''}`),
      ['remove:Chair_B'],
    );
  } finally {
    h.cleanup();
  }
});

test('web.ts Tier 2 Direct edit persists via POST /project/files?rebuild=1 and clears stale modelUrl on fallback', async () => {
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-tier2-bridge-'));
  fs.writeFileSync(path.join(projectDir, 'scene.js'), '// v1 bridge script\n');
  fs.writeFileSync(path.join(projectDir, 'model.glb'), makeMinimalGlb({asset: {version: '2.0', extras: {v: 1}}}));
  const cliStub = path.join(projectDir, 'cli_stub.mjs');
  fs.writeFileSync(
    cliStub,
    `import fs from 'node:fs';
const args = process.argv.slice(2);
const src = fs.readFileSync(args[1], 'utf8');
const j = Buffer.from(JSON.stringify({asset:{version:'2.0',extras:{src}}}));
const pad = (4 - j.length % 4) % 4;
const jb = pad ? Buffer.concat([j, Buffer.alloc(pad, 0x20)]) : j;
const hdr = Buffer.alloc(20);
hdr.writeUInt32LE(0x46546c67,0); hdr.writeUInt32LE(2,4); hdr.writeUInt32LE(20+jb.length,8); hdr.writeUInt32LE(jb.length,12); hdr.writeUInt32LE(0x4e4f534a,16);
fs.writeFileSync(args[args.indexOf('-o') + 1], Buffer.concat([hdr, jb]));
`,
  );

  let failUploads = false;
  const srv = await startServer({projectDir, entry: 'scene.js', model: 'model.glb', cliBin: cliStub});
  let h = null;
  try {
    h = await createWebHostHarness({
      editCodes: ['// v2 persisted script\n', '// v3 local fallback script\n'],
      fetchWrapper: (url, init, realFetch) => {
        if (failUploads && String(url).includes('/project/files?rebuild=1')) {
          return Promise.resolve(new Response('{"error":"build failed"}', {status: 500}));
        }
        return realFetch(url, init);
      },
    });
    h.hosts['studio.connect'].run({args: {url: srv.baseUrl}});
    for (let i = 0; i < 60 && h.state.get('activeVersionId') !== 'v1'; i++) {
      await new Promise((r) => setTimeout(r, 15));
    }
    assert.equal(h.state.get('bridgeConnected'), true);
    assert.equal(h.state.get('activeVersionId'), 'v1');

    h.state.set('backendMode', 'direct');
    h.state.set('directProvider', 'openai');
    h.state.set('directApiKey', 'sk-test');
    await h.hosts['studio.saveDirectSettings'].run({});
    h.state.set('editSpeedMode', 'full');
    h.state.set('promptText', 'update facade trim');
    await h.hosts['studio.sendEdit'].run({});

    assert.equal(h.state.get('activeVersionId'), 'v2');
    assert.match(String(h.state.get('modelUrl')), /\/versions\/v2\/model\.glb$/);
    const v2 = h.state.get('versions').find((v) => v.id === 'v2');
    assert.equal(v2.summary, 'update facade trim');
    assert.equal(v2.parentId, 'v1');
    assert.match(fs.readFileSync(path.join(projectDir, 'scene.js'), 'utf8'), /v2 persisted script/);

    // Simulate bridge rebuild failure on a subsequent Tier 2 edit -> clears stale modelUrl so restoring v1 reloads cleanly
    failUploads = true;
    h.state.set('promptText', 'fallback edit');
    await h.hosts['studio.sendEdit'].run({});
    assert.equal(h.state.get('modelUrl'), '');

    await h.hosts['studio.restoreVersion'].run({args: {versionId: 'v1'}});
    assert.equal(h.state.get('activeVersionId'), 'v1');
    assert.match(String(h.state.get('modelUrl')), /\/versions\/v1\/model\.glb$/);
  } finally {
    if (h) h.cleanup();
    await srv.close();
    fs.rmSync(projectDir, {recursive: true, force: true});
  }
});

test('web.ts bridge GLB-only branched restore replays sibling pendingPatches forward/backward and follows parentId on Undo', async () => {
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-glb-branch-'));
  fs.writeFileSync(path.join(projectDir, 'model.glb'), makeMinimalGlb({asset: {version: '2.0'}}));
  const srv = await startServer({projectDir, model: 'model.glb'});
  let h = null;
  try {
    h = await createWebHostHarness({
      llmReplies: [
        JSON.stringify({op: 'remove', target: 'Lamp_A', summary: 'drop Lamp_A'}),
        JSON.stringify({op: 'remove', target: 'Lamp_B', summary: 'drop Lamp_B'}),
      ],
    });
    h.hosts['studio.connect'].run({args: {url: srv.baseUrl}});
    for (let i = 0; i < 60 && h.state.get('activeVersionId') !== 'v1'; i++) {
      await new Promise((r) => setTimeout(r, 15));
    }
    assert.equal(h.state.get('bridgeConnected'), true);
    h.state.set('backendMode', 'direct');
    h.state.set('directProvider', 'openai');
    h.state.set('directApiKey', 'sk-test');
    await h.hosts['studio.saveDirectSettings'].run({});
    h.state.set('editSpeedMode', 'fast');

    // v1 -> v2 (Lamp_A)
    h.state.set('promptText', 'remove Lamp_A');
    await h.hosts['studio.sendEdit'].run({});
    assert.equal(h.state.get('activeVersionId'), 'v2');

    // Restore v1 (undo Lamp_A)
    await h.hosts['studio.restoreVersion'].run({args: {versionId: 'v1'}});
    assert.equal(h.state.get('activeVersionId'), 'v1');
    assert.equal(h.getUndoStack().length, 0);

    // v1 -> v3 (Lamp_B)
    h.state.set('promptText', 'remove Lamp_B');
    await h.hosts['studio.sendEdit'].run({});
    assert.equal(h.state.get('activeVersionId'), 'v3');
    assert.equal(h.state.get('versions').find((v) => v.id === 'v3').parentId, 'v1');

    // Cross-branch backward restore v3 -> v2 (same glbUrl): undoes Lamp_B, replays Lamp_A
    h.editLog.length = 0;
    await h.hosts['studio.restoreVersion'].run({args: {versionId: 'v2'}});
    assert.equal(h.state.get('activeVersionId'), 'v2');
    assert.deepEqual(
      h.editLog.map((e) => `${e.op}:${e.target || ''}`),
      ['undo:', 'remove:Lamp_A'],
    );

    // Cross-branch forward restore v2 -> v3 (same glbUrl): undoes Lamp_A, replays Lamp_B
    h.editLog.length = 0;
    await h.hosts['studio.restoreVersion'].run({args: {versionId: 'v3'}});
    assert.equal(h.state.get('activeVersionId'), 'v3');
    assert.deepEqual(
      h.editLog.map((e) => `${e.op}:${e.target || ''}`),
      ['undo:', 'remove:Lamp_B'],
    );

    // Undo on v3 restores v1 (parentId), NOT v2!
    h.editLog.length = 0;
    await h.hosts['studio.undoVersion'].run({});
    await waitFor(() => h.state.get('activeVersionId') === 'v1');
    assert.equal(h.state.get('activeVersionId'), 'v1');
    assert.deepEqual(
      h.editLog.map((e) => `${e.op}:${e.target || ''}`),
      ['undo:'],
    );
  } finally {
    if (h) h.cleanup();
    await srv.close();
    fs.rmSync(projectDir, {recursive: true, force: true});
  }
});

test('web.ts bridge SSE Tier 1 patch waits for viewer receipt and surfaces rejections instead of clobbering with Applied fast patch', async () => {
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-sse-patch-err-'));
  fs.writeFileSync(path.join(projectDir, 'model.glb'), makeMinimalGlb({asset: {version: '2.0'}}));
  const srv = await startServer({projectDir, model: 'model.glb'});
  let h = null;
  let deliverReceipt = null;
  try {
    h = await createWebHostHarness({
      mockSubscribe: true,
      onEditDispatch(_parsed, emitReceipt) {
        deliverReceipt = emitReceipt;
        return true;
      },
      fetchWrapper: (url, init, realFetch) => {
        if (String(url).endsWith('/edit') && init?.method === 'POST') {
          return Promise.resolve(
            new Response(JSON.stringify({editId: 'e1', streamUrl: '/edit/e1/stream'}), {
              status: 200,
              headers: {'Content-Type': 'application/json'},
            }),
          );
        }
        return realFetch(url, init);
      },
    });
    h.hosts['studio.connect'].run({args: {url: srv.baseUrl}});
    for (let i = 0; i < 60 && h.state.get('activeVersionId') !== 'v1'; i++) {
      await new Promise((r) => setTimeout(r, 15));
    }
    assert.equal(h.state.get('bridgeConnected'), true);

    // Case 1: Bridge emits patch + ready, then viewer asynchronously rejects the patch.
    h.state.set('backendMode', 'bridge');
    h.state.set('promptText', 'add a tesla');
    await h.hosts['studio.sendEdit'].run({});
    assert.equal(h.state.get('isEditing'), true);

    h.emitSseEvent({
      type: 'patch',
      seq: 1,
      payload: {op: 'append', code: 'scene.add(new THREE.Mesh())', summary: 'add car'},
    });
    h.emitSseEvent({
      type: 'ready',
      seq: 2,
      fastPatch: true,
      message: 'Applied fast patch',
      project: {
        title: 'Demo',
        glbUrl: '/versions/v1/model.glb',
        activeVersionId: 'v2',
        pendingPatches: [{op: 'append', code: 'scene.add(new THREE.Mesh())'}],
        versions: [
          {id: 'v1', label: 'v1', glbUrl: '/versions/v1/model.glb', active: false},
          {id: 'v2', label: 'v2', parentId: 'v1', glbUrl: '/versions/v1/model.glb', active: true},
        ],
      },
    });
    // Still waiting for viewer receipt before claiming success.
    assert.equal(h.state.get('isEditing'), true);
    assert.ok(deliverReceipt, 'Expected edit dispatch to await viewer receipt');

    deliverReceipt({
      op: 'append',
      applied: false,
      error: 'SecurityError: client-side scripts require allowClientScripts',
    });
    await waitFor(() => h.state.get('isEditing') === false);
    assert.equal(h.state.get('isEditing'), false);
    assert.match(String(h.state.get('editError')), /SecurityError: client-side scripts/);
    assert.match(String(h.state.get('toastMessage')), /Patch error: SecurityError/);
    assert.equal(h.state.get('promptText'), 'add a tesla', 'Prompt must be preserved when patch fails');

    // Case 2: Subsequent patch succeeds asynchronously after ready -> clears editError & prompt.
    deliverReceipt = null;
    await h.hosts['studio.sendEdit'].run({});
    h.emitSseEvent({
      type: 'patch',
      seq: 1,
      payload: {op: 'append', code: 'scene.add(new THREE.Mesh())', summary: 'add car'},
    });
    h.emitSseEvent({
      type: 'ready',
      seq: 2,
      fastPatch: true,
      message: 'Applied fast patch',
      project: {
        title: 'Demo',
        glbUrl: '/versions/v1/model.glb',
        activeVersionId: 'v2',
        pendingPatches: [{op: 'append', code: 'scene.add(new THREE.Mesh())'}],
        versions: [
          {id: 'v1', label: 'v1', glbUrl: '/versions/v1/model.glb', active: false},
          {id: 'v2', label: 'v2', parentId: 'v1', glbUrl: '/versions/v1/model.glb', active: true},
        ],
      },
    });
    deliverReceipt({op: 'append', applied: true, undoDepth: 1});
    await waitFor(() => h.state.get('isEditing') === false);
    assert.equal(h.state.get('isEditing'), false);
    assert.equal(h.state.get('editError'), '');
    assert.equal(h.state.get('promptText'), '');
    assert.equal(h.state.get('toastMessage'), 'Applied fast patch');
  } finally {
    if (h) h.cleanup();
    await srv.close();
    fs.rmSync(projectDir, {recursive: true, force: true});
  }
});

test('web.ts surfaces Patch replay failed on studio.onSceneLoaded when a queued pending patch fails', async () => {
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-replay-err-'));
  fs.writeFileSync(path.join(projectDir, 'model.glb'), makeMinimalGlb({asset: {version: '2.0'}}));
  const srv = await startServer({projectDir, model: 'model.glb'});
  let h = null;
  try {
    // Persist a pending patch on v2 via /project/patches so connecting queues replay on scene load.
    const pRes = await fetch(`${srv.baseUrl}/project/patches`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({op: 'append', code: 'scene.add(new THREE.Mesh())', summary: 'add prop'}),
    });
    assert.equal(pRes.status, 200);

    h = await createWebHostHarness({
      onEditDispatch(parsed, emitReceipt) {
        queueMicrotask(() => {
          emitReceipt({op: parsed.op, applied: false, error: 'Unsupported replacement features'});
        });
        return true;
      },
    });
    h.hosts['studio.connect'].run({args: {url: srv.baseUrl}});
    for (let i = 0; i < 60 && h.state.get('activeVersionId') !== 'v2'; i++) {
      await new Promise((r) => setTimeout(r, 15));
    }
    await h.hosts['studio.onSceneLoaded'].run({args: {meshCount: 1, triCount: 2}});
    await waitFor(() => /Patch replay failed/.test(String(h.state.get('editError') || '')));
    assert.match(String(h.state.get('editError')), /Patch replay failed: Unsupported replacement features/);
    assert.match(String(h.state.get('toastMessage')), /Patch replay failed: Unsupported replacement features/);
  } finally {
    if (h) h.cleanup();
    await srv.close();
    fs.rmSync(projectDir, {recursive: true, force: true});
  }
});

test('Web, Android, and iOS host implementations maintain History + Undo + Tier 2 Bridge sync parity', () => {
  const webSrc = readHostByPath(WEB_HOST_PATH);
  const androidSrc = readHostByPath(ANDROID_HOST_PATH);
  const iosSrc = readHostByPath(IOS_HOST_PATH);

  for (const [label, src] of [
    ['web.ts', webSrc],
    ['android.kt', androidSrc],
    ['ios.swift', iosSrc],
  ]) {
    assert.match(src, /resolveUndoTargetId/, `${label} must implement parent-aware resolveUndoTargetId`);
    assert.match(src, /activeLocalBaseCode/, `${label} must track activeLocalBaseCode for offline restores`);
    assert.match(src, /parentId/, `${label} must preserve parentId on version entries`);
  }
  const sharedLibSrc = readSharedLibSource(STUDIO_ROOT);
  assert.match(sharedLibSrc, /\/project\/files\?rebuild=1/, 'shared src/lib/ must persist Tier 2 edits via /project/files?rebuild=1');
  assert.match(sharedLibSrc, /reportPatchFailure/, 'shared src/lib/ must surface live Tier 1 patch errors via reportPatchFailure');
  assert.match(sharedLibSrc, /expectsLivePatch/, 'shared src/lib/ must await viewer receipt on bridge fast-patch ready events');
  assert.match(sharedLibSrc, /Patch replay failed/, 'shared src/lib/ must surface Patch replay failed errors');

  // Ensure none of the platforms destructively pop or truncate localVersions on undo/restore/branch
  assert.doesNotMatch(webSrc, /localVersions\.pop\(/, 'web.ts must not destructively pop localVersions on undo');
  assert.doesNotMatch(androidSrc, /localVersions\.removeAt\(/, 'android.kt must not truncate localVersions');
  assert.doesNotMatch(iosSrc, /localVersions\.removeSubrange\(/, 'ios.swift must not truncate localVersions');
  // Ensure iOS uses deterministic JSON key sorting for patch prefix comparisons
  assert.match(iosSrc, /\.sortedKeys/, 'ios.swift stringifyJson must use .sortedKeys for deterministic patch prefix matching');

  // Ensure Point-1 & completion measure toasts are wired through the shared view_options helper
  const indexSrc = readStudioJsx(STUDIO_ROOT);
  assert.match(indexSrc, /onMeasureStart=/, 'index.tsx must wire onMeasureStart on <ThreeLive>');
  assert.match(indexSrc, /onMeasureComplete=/, 'index.tsx must wire onMeasureComplete on <ThreeLive>');
  for (const isWeb of [true, false]) {
    const startPatch = computeMeasureStart('tape', isWeb);
    assert.ok(startPatch, `computeMeasureStart(tape, ${isWeb}) must return a patch`);
    assert.match(startPatch.toast, /Point 1 set/, `isWeb=${isWeb} must emit a Point-1 toast`);
    const donePatch = computeMeasureComplete('2.50 m', 2.5, isWeb);
    assert.equal(donePatch.measureReadout, 'Last: 2.50 m');
    assert.match(donePatch.toast, /Measured: 2\.50 m/);
  }
});

test('web.ts studio.openPhotoAiSettings reuses the single AI dialog over Photo Preview without disconnecting Bridge', async () => {
  const TINY_PNG_B64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const TINY_PNG_BUF = Buffer.from(TINY_PNG_B64, 'base64');
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-photo-settings-'));
  fs.writeFileSync(path.join(projectDir, 'model.glb'), makeMinimalGlb({asset: {version: '2.0'}}));
  const srv = await startServer({
    projectDir,
    model: 'model.glb',
    runner: 'custom',
    agentCmd: 'true',
    agentLabel: 'Custom Agent',
  });
  const prevImage = globalThis.Image;
  const prevFileReader = globalThis.FileReader;
  let h = null;
  try {
    globalThis.Image = class MockImage {
      constructor() {
        this.naturalWidth = 1280;
        this.naturalHeight = 800;
        this.width = 1280;
        this.height = 800;
      }
      set src(_v) {
        queueMicrotask(() => this.onload && this.onload());
      }
    };
    globalThis.FileReader = class MockFileReader {
      readAsDataURL() {
        this.result = 'data:image/png;base64,' + TINY_PNG_B64;
        queueMicrotask(() => this.onload && this.onload());
      }
    };
    let openAiCalls = 0;
    let nextOpenAiError = null;
    h = await createWebHostHarness({
      fetchWrapper: async (url, init, realFetch) => {
        const urlStr = String(url);
        if (urlStr === 'mock://bridge-capture.png') {
          return new Response(TINY_PNG_BUF, {status: 200, headers: {'Content-Type': 'image/png'}});
        }
        if (urlStr.includes('api.openai.com/v1/images/edits')) {
          openAiCalls++;
          if (nextOpenAiError) {
            const {status, message} = nextOpenAiError;
            nextOpenAiError = null;
            return new Response(JSON.stringify({error: {message}}), {
              status,
              headers: {'Content-Type': 'application/json'},
            });
          }
          return new Response(JSON.stringify({data: [{b64_json: TINY_PNG_B64}]}), {
            status: 200,
            headers: {'Content-Type': 'application/json'},
          });
        }
        return realFetch(url, init);
      },
    });
    const origCreateElement = globalThis.document.createElement;
    globalThis.document.createElement = (tag) => {
      if (tag === 'canvas') {
        return {
          width: 0,
          height: 0,
          getContext: () => ({drawImage() {}}),
          toDataURL: () => 'data:image/png;base64,' + TINY_PNG_B64,
          toBlob: (cb, mime) => cb(new Blob([Buffer.from(TINY_PNG_B64, 'base64')], {type: mime || 'image/png'})),
        };
      }
      return origCreateElement(tag);
    };
    h.state.set('backendMode', 'bridge');
    h.state.set('bridgeUrl', srv.baseUrl);
    h.hosts['studio.connect'].run({args: {url: srv.baseUrl}});
    for (
      let i = 0;
      i < 60 && !(h.state.get('bridgeConnected') === true && h.state.get('activeVersionId') === 'v1');
      i++
    ) {
      await new Promise((r) => setTimeout(r, 15));
    }
    assert.equal(h.state.get('backendMode'), 'bridge');
    assert.equal(h.state.get('bridgeConnected'), true);
    assert.equal(h.state.get('backendStatusLabel'), 'Local · Custom Agent');
    assert.equal(h.state.get('photoCanPhotoreal'), false);

    // Seed captured 3D photo via Aether.blobs, open single AI Backend dialog -> stays over Photo overlay & preserves Bridge
    h.state.set('photoOpen', true);
    const seedBlob = await globalThis.window.Aether.blobs.register(
      new Uint8Array(Buffer.from(TINY_PNG_B64, 'base64')),
      {mimeType: 'image/png', name: 'bridge-capture.png'},
    );
    await h.hosts['studio.onPhotoCaptured'].run({args: {blobId: seedBlob.blobId}});
    h.hosts['studio.openPhotoAiSettings'].run({});
    assert.equal(h.state.get('photoOpen'), true);
    assert.equal(h.state.get('backendModalOpen'), true);
    assert.equal(h.state.get('photoSettingsOpen'), true);
    assert.equal(h.state.get('backendMode'), 'bridge');
    assert.equal(h.state.get('backendStatusLabel'), 'Local · Custom Agent');

    // Saving dedicated OpenAI key in the shared dialog enables Photoreal, keeps Edit on Bridge, and auto-closes the dialog
    h.hosts['studio.selectPhotoProvider'].run({args: {provider: 'openai'}});
    h.state.set('photoApiKey', 'sk-photo-test');
    await h.hosts['studio.savePhotoAiSettings'].run({});
    assert.equal(openAiCalls, 0);
    assert.equal(h.state.get('photoOpen'), true);
    assert.equal(h.state.get('backendModalOpen'), false);
    assert.equal(h.state.get('backendMode'), 'bridge');
    assert.equal(h.state.get('backendStatusLabel'), 'Local · Custom Agent');
    assert.equal(h.state.get('photoCanPhotoreal'), true);
    assert.equal(h.state.get('photoBackendLabel'), 'OpenAI · gpt-image-1');

    // Subsequent 1-click Make Photoreal uses the saved key and still leaves Edit on Bridge
    await h.hosts['studio.photorealRender'].run({args: {tweak: '', prompt: ''}});
    assert.equal(openAiCalls, 1);
    assert.equal(h.state.get('backendMode'), 'bridge');
    assert.equal(h.state.get('backendStatusLabel'), 'Local · Custom Agent');
    assert.equal(h.state.get('photoViewMode'), 'split');
    assert.equal(h.state.get('photoError'), '');
    assert.match(String(h.state.get('photoRealDataUrl')), /^blob:mock\/blob_/);

    // 503 capacity failure while Photo Preview is open sets actionable photoError (and clears on dismiss)
    h.state.set('toastMessage', '');
    nextOpenAiError = {status: 503, message: 'HTTP 503 UNAVAILABLE: No capacity available'};
    await h.hosts['studio.photorealRender'].run({args: {tweak: 'warmer', prompt: ''}});
    assert.equal(h.state.get('photoRendering'), false);
    const errMsg = String(h.state.get('photoError'));
    assert.match(errMsg, /temporarily busy/i);
    assert.match(errMsg, /AI Settings/);
    assert.match(errMsg, /503/);
    assert.equal(h.state.get('toastMessage'), '', 'Avoid duplicate toast while inline banner is visible');
    h.hosts['studio.dismissPhotoError'].run({});
    assert.equal(h.state.get('photoError'), '');

    // Failure while Photo Preview is closed still surfaces via toastMessage
    h.state.set('photoOpen', false);
    nextOpenAiError = {status: 503, message: 'No capacity available'};
    await h.hosts['studio.photorealRender'].run({args: {tweak: '', prompt: ''}});
    assert.match(String(h.state.get('toastMessage')), /temporarily busy/i);

    // Saving Photo AI settings clears any stale photoError
    h.state.set('photoOpen', true);
    h.state.set('photoError', 'Image AI authentication failed.');
    await h.hosts['studio.savePhotoAiSettings'].run({});
    assert.equal(h.state.get('photoError'), '');
  } finally {
    if (prevImage === undefined) delete globalThis.Image;
    else globalThis.Image = prevImage;
    if (prevFileReader === undefined) delete globalThis.FileReader;
    else globalThis.FileReader = prevFileReader;
    if (h) h.cleanup();
    await srv.close();
    fs.rmSync(projectDir, {recursive: true, force: true});
  }
});

test('Web, Android, and iOS host implementations maintain Photo Preview + shared AI dialog parity', () => {
  const webSrc = readHostByPath(WEB_HOST_PATH);
  const androidSrc = readHostByPath(ANDROID_HOST_PATH);
  const iosSrc = readHostByPath(IOS_HOST_PATH);

  const sharedLibSrc = readSharedLibSource(STUDIO_ROOT);
  for (const fn of [
    'export function openPhotoAiSettings',
    'photoBackendLabel',
    'savePhotoAiSettings',
    'selectPhotoProvider',
    'blobUrlSafe',
  ]) {
    assert.ok(sharedLibSrc.includes(fn), `shared src/lib/ must include ${fn}`);
  }
  for (const [label, src] of [
    ['web.ts', webSrc],
    ['android.kt', androidSrc],
    ['ios.swift', iosSrc],
  ]) {
    assert.match(src, /studio\.host\.viewport/, `${label} must implement studio.host.viewport`);
    assert.match(src, /studio\.host\.image\.prepare/, `${label} must implement studio.host.image.prepare`);
    assert.doesNotMatch(src, /photoSetupOpen|studio\.togglePhotoSetup|studio\.saveAndRenderPhoto/, `${label} must not keep removed inline photo setup`);
    assert.match(src, /photoStageW/, `${label} must compute photoStageW/photoStageH`);
  }
});

test('web.ts Direct OpenAI Photoreal works with default/unkeyed photoProvider, isolates custom directEndpoint, and fits landscape phones', async () => {
  const TINY_PNG_B64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const TINY_PNG_BUF = Buffer.from(TINY_PNG_B64, 'base64');
  const seenRequests = [];
  const prevImage = globalThis.Image;
  const prevFileReader = globalThis.FileReader;
  let h = null;
  try {
    globalThis.Image = class MockImage {
      constructor() {
        this.naturalWidth = 1688;
        this.naturalHeight = 780;
        this.width = 1688;
        this.height = 780;
      }
      set src(_v) {
        queueMicrotask(() => this.onload && this.onload());
      }
    };
    globalThis.FileReader = class MockFileReader {
      readAsDataURL() {
        this.result = 'data:image/png;base64,' + TINY_PNG_B64;
        queueMicrotask(() => this.onload && this.onload());
      }
    };
    h = await createWebHostHarness({
      fetchWrapper: async (url, init, realFetch) => {
        const urlStr = String(url);
        if (urlStr.includes('generativelanguage.googleapis.com')) {
          seenRequests.push({url: urlStr, headers: init?.headers || {}});
          return new Response(
            JSON.stringify({
              candidates: [{content: {parts: [{inlineData: {mimeType: 'image/png', data: TINY_PNG_B64}}]}}],
            }),
            {status: 200, headers: {'Content-Type': 'application/json'}},
          );
        }
        if (urlStr.includes('api.openai.com/v1/images/edits')) {
          seenRequests.push({url: urlStr, headers: init?.headers || {}});
          return new Response(JSON.stringify({data: [{b64_json: TINY_PNG_B64}]}), {
            status: 200,
            headers: {'Content-Type': 'application/json'},
          });
        }
        if (urlStr.includes('custom-llm.example')) {
          seenRequests.push({url: urlStr, headers: init?.headers || {}});
          return new Response('should never send photoApiKey to custom-llm.example', {status: 500});
        }
        if (urlStr === 'mock://capture.png') {
          return new Response(TINY_PNG_BUF, {status: 200, headers: {'Content-Type': 'image/png'}});
        }
        return realFetch(url, init);
      },
    });
    const origCreateElement = globalThis.document.createElement;
    globalThis.document.createElement = (tag) => {
      if (tag === 'canvas') {
        return {
          width: 0,
          height: 0,
          getContext: () => ({drawImage() {}}),
          toDataURL: () => 'data:image/png;base64,' + TINY_PNG_B64,
          toBlob: (cb, mime) => cb(new Blob([Buffer.from(TINY_PNG_B64, 'base64')], {type: mime || 'image/png'})),
        };
      }
      return origCreateElement(tag);
    };
    // Set landscape phone viewport 844x390
    globalThis.window.innerWidth = 844;
    globalThis.window.innerHeight = 390;

    // 1) Direct OpenAI works even when photoProvider is '' or legacy 'gemini' with empty photoApiKey
    h.state.set('backendMode', 'direct');
    h.state.set('directProvider', 'openai');
    h.state.set('directApiKey', 'sk-direct-openai');
    await h.hosts['studio.saveDirectSettings'].run({});
    assert.equal(h.state.get('directApiKey'), '', 'raw API key must be cleared from StateStore after save');
    h.state.set('photoProvider', 'gemini');
    h.state.set('photoApiKey', '');
    h.hosts['studio.setBackendMode'].run({args: {mode: 'direct'}});
    assert.equal(h.state.get('photoCanPhotoreal'), true);
    assert.equal(h.state.get('photoBackendLabel'), 'OpenAI · gpt-image-1');

    // Seed captured 3D photo via studio.onPhotoCaptured with Aether.blobs handle
    const capBlob = await globalThis.window.Aether.blobs.register(
      new Uint8Array(TINY_PNG_BUF),
      {mimeType: 'image/png', name: 'capture.png'},
    );
    await h.hosts['studio.onPhotoCaptured'].run({args: {blobId: capBlob.blobId}});
    assert.match(String(h.state.get('photo3dDataUrl')), /^blob:mock\/blob_/);

    // Verify landscape phone pre-render stage fits cleanly (390 - 124 = 266)
    const stageHPre = parseInt(String(h.state.get('photoStageH')), 10);
    assert.ok(stageHPre <= 266, `expected landscape phone pre-render stageH <= 266, got ${stageHPre}`);

    // Render with reused Direct OpenAI key -> hits api.openai.com with sk-direct-openai
    // and shrinks stage cleanly for the post-render tweak row (390 - 184 = 206)
    await h.hosts['studio.photorealRender'].run({args: {prompt: 'test scene'}});
    assert.equal(seenRequests.length, 1);
    assert.equal(seenRequests[0].url, 'https://api.openai.com/v1/images/edits');
    assert.equal(seenRequests[0].headers.Authorization, 'Bearer sk-direct-openai');
    const stageHPost = parseInt(String(h.state.get('photoStageH')), 10);
    assert.ok(stageHPost <= 206, `expected landscape phone post-render stageH <= 206, got ${stageHPost}`);

    // 2) Edit uses openai-compatible with custom directEndpoint + dedicated Gemini photoApiKey
    //    MUST NOT send x-goog-api-key to custom-llm.example!
    seenRequests.length = 0;
    h.state.set('directProvider', 'openai-compatible');
    h.state.set('directEndpoint', 'https://custom-llm.example/v1/chat/completions');
    h.state.set('directApiKey', 'sk-custom-edit');
    h.hosts['studio.selectPhotoProvider'].run({args: {provider: 'gemini'}});
    h.state.set('photoApiKey', 'AIza-photo-secret');
    await h.hosts['studio.savePhotoAiSettings'].run({});
    assert.equal(h.state.get('photoApiKey'), '');
    assert.equal(h.state.get('photoCanPhotoreal'), true);
    assert.equal(h.state.get('photoBackendLabel'), 'Gemini · gemini-2.5-flash-image');

    await h.hosts['studio.photorealRender'].run({args: {prompt: 'test scene'}});
    assert.equal(seenRequests.length, 1);
    assert.equal(
      seenRequests[0].url,
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:generateContent',
    );
    assert.equal(seenRequests[0].headers['x-goog-api-key'], 'AIza-photo-secret');

    // 3) Same custom directEndpoint + dedicated OpenAI photoApiKey -> hits api.openai.com, NEVER custom-llm.example
    seenRequests.length = 0;
    h.hosts['studio.selectPhotoProvider'].run({args: {provider: 'openai'}});
    h.state.set('photoApiKey', 'sk-photo-secret');
    await h.hosts['studio.savePhotoAiSettings'].run({});
    await h.hosts['studio.photorealRender'].run({args: {prompt: 'test scene'}});
    assert.equal(seenRequests.length, 1);
    assert.equal(seenRequests[0].url, 'https://api.openai.com/v1/images/edits');
    assert.equal(seenRequests[0].headers.Authorization, 'Bearer sk-photo-secret');
  } finally {
    if (prevImage === undefined) delete globalThis.Image;
    else globalThis.Image = prevImage;
    if (prevFileReader === undefined) delete globalThis.FileReader;
    else globalThis.FileReader = prevFileReader;
    if (h) h.cleanup();
  }
});

test('Studio Layers host: toggle, solo, exit-solo via row click, hideAll/showAll, filter & 3-platform parity', async () => {
  const h = await createWebHostHarness();
  try {
    await h.hosts['studio.onSceneLoaded'].run({
      args: {
        layerNamesJson: JSON.stringify(['Floor 1', 'Floor 2', 'Roof']),
        meshCount: 12,
        triCount: 400,
      },
    });
    assert.deepEqual(h.state.get('layerNames'), ['Floor 1', 'Floor 2', 'Roof']);
    assert.equal(h.state.get('hiddenLayersStr'), '');
    assert.equal(h.state.get('soloLayer'), '');
    assert.equal(h.state.get('visibleLayerCount'), 3);
    assert.equal(h.state.get('hiddenLayerCount'), 0);

    const applyLayerPatch = (patch) => {
      if (!patch) return;
      for (const [k, v] of Object.entries(patch)) {
        if (k === 'closePopover') {
          if (v) h.state.set('layersOpen', false);
        } else {
          h.state.set(k, v);
        }
      }
    };

    // Hide Roof then unhide Roof -> hiddenLayersStr returns to ''
    applyLayerPatch(computeToggleLayer(h.state.get('layerNames'), h.state.get('hiddenLayerList'), h.state.get('soloLayer'), h.state.get('layerFilter'), 'Roof'));
    assert.equal(h.state.get('hiddenLayersStr'), 'Roof');
    assert.equal(h.state.get('visibleLayerCount'), 2);
    assert.equal(h.state.get('hiddenLayerCount'), 1);
    assert.equal(h.state.get('layerRows').find((r) => r.name === 'Roof').hidden, true);

    applyLayerPatch(computeToggleLayer(h.state.get('layerNames'), h.state.get('hiddenLayerList'), h.state.get('soloLayer'), h.state.get('layerFilter'), 'Roof'));
    assert.equal(h.state.get('hiddenLayersStr'), '');
    assert.equal(h.state.get('visibleLayerCount'), 3);
    assert.equal(h.state.get('hiddenLayerCount'), 0);

    // Solo Floor 2 -> effective row visibility dims Floor 1 and Roof; un-solo via '' restores all
    applyLayerPatch(computeSoloLayer(h.state.get('layerNames'), h.state.get('hiddenLayerList'), h.state.get('soloLayer'), h.state.get('layerFilter'), 'Floor 2'));
    assert.equal(h.state.get('soloLayer'), 'Floor 2');
    assert.equal(h.state.get('visibleLayerCount'), 1);
    assert.equal(h.state.get('hiddenLayerCount'), 2);
    assert.deepEqual(
      h.state.get('layerRows').map((r) => [r.name, r.hidden, r.solo]),
      [
        ['Floor 1', true, false],
        ['Floor 2', false, true],
        ['Roof', true, false],
      ],
    );

    // Clear solo via 1-click pill exit (name: '')
    applyLayerPatch(computeSoloLayer(h.state.get('layerNames'), h.state.get('hiddenLayerList'), h.state.get('soloLayer'), h.state.get('layerFilter'), ''));
    assert.equal(h.state.get('soloLayer'), '');
    assert.equal(h.state.get('hiddenLayersStr'), '');
    assert.equal(h.state.get('visibleLayerCount'), 3);

    // Solo Floor 2, then click dimmed Floor 1 row -> exits solo, keeps Floor 2 + Floor 1 visible, Roof hidden
    applyLayerPatch(computeSoloLayer(h.state.get('layerNames'), h.state.get('hiddenLayerList'), h.state.get('soloLayer'), h.state.get('layerFilter'), 'Floor 2'));
    applyLayerPatch(computeToggleLayer(h.state.get('layerNames'), h.state.get('hiddenLayerList'), h.state.get('soloLayer'), h.state.get('layerFilter'), 'Floor 1'));
    assert.equal(h.state.get('soloLayer'), '');
    assert.equal(h.state.get('hiddenLayersStr'), 'Roof');
    assert.equal(h.state.get('visibleLayerCount'), 2);
    assert.equal(h.state.get('hiddenLayerCount'), 1);

    // Hide all & Show all
    applyLayerPatch(computeHideAllLayers(h.state.get('layerNames'), h.state.get('layerFilter')));
    assert.equal(h.state.get('hiddenLayersStr'), 'Floor 1,Floor 2,Roof');
    assert.equal(h.state.get('visibleLayerCount'), 0);
    assert.equal(h.state.get('hiddenLayerCount'), 3);
    assert.equal(h.state.get('soloLayer'), '');

    applyLayerPatch(computeShowAllLayers(h.state.get('layerNames'), h.state.get('layerFilter')));
    assert.equal(h.state.get('hiddenLayersStr'), '');
    assert.equal(h.state.get('visibleLayerCount'), 3);
    assert.equal(h.state.get('hiddenLayerCount'), 0);

    // Filter layers (case-insensitive) while preserving global counts
    applyLayerPatch(computeToggleLayer(h.state.get('layerNames'), h.state.get('hiddenLayerList'), h.state.get('soloLayer'), h.state.get('layerFilter'), 'Roof'));
    applyLayerPatch(computeLayerFilter(h.state.get('layerNames'), h.state.get('hiddenLayerList'), h.state.get('soloLayer'), 'floor'));
    assert.deepEqual(
      h.state.get('layerRows').map((r) => r.name),
      ['Floor 1', 'Floor 2'],
    );
    assert.equal(h.state.get('visibleLayerCount'), 2);
    assert.equal(h.state.get('hiddenLayerCount'), 1);

    // Cross-platform host parity: Web, Android, iOS keep applyLayerState (layer actions live in src/lib/layers.mjs)
    for (const hostPath of [WEB_HOST_PATH, ANDROID_HOST_PATH, IOS_HOST_PATH]) {
      const src = readHostByPath(hostPath);
      assert.ok(src.includes('applyLayerState'), `${path.basename(hostPath)} must implement applyLayerState`);
      for (const removed of [
        'studio.toggleLayer',
        'studio.soloLayer',
        'studio.showAllLayers',
        'studio.hideAllLayers',
        'studio.setLayerFilter',
      ]) {
        assert.ok(!src.includes(removed), `${path.basename(hostPath)} should not register removed ${removed}`);
      }
    }
  } finally {
    h.cleanup();
  }
});

test('Studio Inspect/Edit UX: sectionFlip, persistent measureReadout, clearMeasure, edit-only selection & 3-platform parity', async () => {
  const h = await createWebHostHarness();
  try {
    h.mockViewer.viewer = {
      bounds: {min: [-5, 0, -4], max: [5, 6, 4]},
    };
    h.mockViewer.getBoundingBoxCenter = () => ({x: 0, y: 3, z: 0});
    h.mockViewer.getDimensions = () => ({x: 10, y: 6, z: 8});

    // 1. Section axis + offset + Flip ± updates sectionPlane sign cleanly
    await h.hosts['studio.setViewOption'].run({args: {key: 'sectionAxis', value: 'y'}});
    assert.equal(h.state.get('sectionAxis'), 'y');
    assert.equal(h.state.get('sectionFlipped'), undefined);
    assert.equal(h.state.get('sectionPlane'), 'y:3.000');

    await h.hosts['studio.setViewOption'].run({args: {key: 'sectionFlip', value: true}});
    assert.equal(h.state.get('sectionFlipped'), true);
    assert.equal(h.state.get('sectionPlane'), '-y:3.000');

    await h.hosts['studio.setViewOption'].run({args: {key: 'sectionOffset', value: 0.25}});
    assert.equal(h.state.get('sectionPlane'), '-y:1.500');

    await h.hosts['studio.setViewOption'].run({args: {key: 'sectionCap', value: 'none'}});
    assert.equal(h.state.get('sectionCap'), 'none');
    await h.hosts['studio.setViewOption'].run({args: {key: 'sectionCap', value: 'solid'}});
    assert.equal(h.state.get('sectionCap'), 'solid');
    await h.hosts['studio.setViewOption'].run({args: {key: 'sectionCap', value: 'invalid'}});
    assert.equal(h.state.get('sectionCap'), 'solid');

    await h.hosts['studio.setViewOption'].run({args: {key: 'sectionAxis', value: 'none'}});
    assert.equal(h.state.get('sectionFlipped'), false);
    assert.equal(h.state.get('sectionPlane'), 'none');

    // 2. Measure Bounds computes persistent W x H x D readout; Tape updates on start/complete & clearMeasure resets
    await h.hosts['studio.setViewOption'].run({args: {key: 'spatialMeasure', value: 'bounds'}});
    assert.equal(h.state.get('measureReadout'), '10.00 m × 6.00 m × 8.00 m');

    await h.hosts['studio.setViewOption'].run({args: {key: 'spatialMeasure', value: 'tape'}});
    assert.equal(h.state.get('measureReadout'), '');
    const mStart = computeMeasureStart(h.state.get('spatialMeasure'), true);
    h.state.set('measureReadout', mStart.measureReadout);
    assert.match(String(h.state.get('measureReadout')), /Point 1 set/);
    const mDone = computeMeasureComplete('2.35 m', 2.345, true);
    h.state.set('measureReadout', mDone.measureReadout);
    assert.equal(h.state.get('measureReadout'), 'Last: 2.35 m');

    const mClear = computeClearMeasure(h.state.get('measureClearRevision') || 0);
    h.state.set('measureReadout', mClear.measureReadout);
    h.state.set('measureClearRevision', mClear.measureClearRevision);
    assert.equal(h.state.get('measureReadout'), '');
    assert.equal(h.state.get('spatialMeasure'), 'tape', 'clearMeasure must keep spatialMeasure="tape" without toggling');
    assert.equal(h.state.get('measureClearRevision'), 1, 'clearMeasure must bump measureClearRevision');

    // 3. Only activeTab === 'edit' allows click-to-select (inspect/xr/project ignore & clear selection)
    await h.hosts['studio.setViewOption'].run({args: {key: 'spatialMeasure', value: 'none'}});
    h.state.set('drawerOpen', true);
    h.state.set('activeTab', 'edit');
    await h.hosts['studio.onMeshClick'].run({args: {mesh: 'RoofMesh', nodeIndex: 1}});
    assert.equal(h.state.get('selections').length, 1);
    assert.equal(h.state.get('selections')[0].mesh, 'RoofMesh');

    h.state.set('activeTab', 'inspect');
    await h.hosts['studio.onMeshClick'].run({args: {mesh: 'WallMesh', nodeIndex: 2}});
    assert.deepEqual(h.state.get('selections'), []);

    // 4. Cross-platform parity across Web, Android, and iOS (reactive measureClearRevision, zero 16ms bounce)
    const rootIndexSrc = readStudioFile('index.tsx', STUDIO_ROOT);
    assert.ok(rootIndexSrc.includes('measureClearRevision={measureClearRevision}'), 'index.tsx must bind measureClearRevision on <ThreeLive>');
    assert.ok(rootIndexSrc.includes('sectionCap={sectionCap}'), 'index.tsx must bind sectionCap on <ThreeLive>');
    const sharedLibSrc = readSharedLibSource(STUDIO_ROOT);
    for (const token of ['sectionFlip', 'sectionFlipped', 'sectionCap', 'measureReadout']) {
      assert.ok(sharedLibSrc.includes(token), `shared src/lib/ must implement ${token}`);
    }
    for (const hostPath of [WEB_HOST_PATH, ANDROID_HOST_PATH, IOS_HOST_PATH]) {
      const src = readHostByPath(hostPath);
      assert.ok(!src.includes('studio.clearMeasure'), `${path.basename(hostPath)} should not register removed studio.clearMeasure`);
      assert.ok(!src.includes('postDelayed({ store.setState("spatialMeasure"'), `${path.basename(hostPath)} must not use 16ms bounce`);
    }
    const clearSrc = computeClearMeasure.toString();
    assert.ok(!clearSrc.includes('setTimeout'), 'computeClearMeasure must not use setTimeout bounce');
    assert.ok(!clearSrc.includes('spatialMeasure'), 'computeClearMeasure must not toggle spatialMeasure');
  } finally {
    h.cleanup();
  }
});

test('Studio Project tab & Zero-State UX: closeProject, deduplicated exports, demo thumbs, wrap="soft", dock shift & 3-platform parity', async () => {
  // 1. Every demo in examples/scenes/manifest.json has a committed thumb-*.jpg & tag
  const scenesDir = path.resolve(STUDIO_ROOT, '..', '..', 'examples', 'scenes');
  const manifest = JSON.parse(fs.readFileSync(path.join(scenesDir, 'manifest.json'), 'utf8'));
  assert.ok(Array.isArray(manifest) && manifest.length >= 6);
  for (const item of manifest) {
    assert.ok(item.thumb && item.thumb.startsWith('thumb-'), `demo ${item.id} missing thumb`);
    assert.ok(item.tag && item.tag.length > 0, `demo ${item.id} missing tag`);
    const thumbPath = path.join(scenesDir, item.thumb);
    assert.ok(fs.existsSync(thumbPath) && fs.statSync(thumbPath).size > 1024, `missing thumbnail ${thumbPath}`);
  }

  // 2. index.tsx sets wrap="soft" on Edit composer textarea, shifts dock, and drops Demo Scenes from Project tab
  const indexSrc = readStudioJsx(STUDIO_ROOT);
  assert.match(indexSrc, /id="studio_prompt_input"[\s\S]{0,200}wrap="soft"/);
  assert.ok(indexSrc.includes('studio-dock-shifted'), 'index.tsx must shift #studio_dock when drawerOpen && isWide');
  const rootSrc = readStudioFile('index.tsx', STUDIO_ROOT);
  const dockSrc = readStudioFile('components/BottomDock.tsx', STUDIO_ROOT);
  const topHudSrc = readStudioFile('components/TopHud.tsx', STUDIO_ROOT);
  assert.match(
    rootSrc,
    /\{appReady && !photoMode && hasModel && arStatus === 'off' && \(\s*<BottomDock\b/,
    'index.tsx must hide <BottomDock> until hasModel is true, and in live AR',
  );
  assert.match(dockSrc, /<HStack\s+id="studio_dock"/, 'BottomDock must render #studio_dock');
  assert.ok(
    rootSrc.includes('{appReady && !photoMode && drawerOpen && isWide && ('),
    'drawer must remain un-gated on hasModel so zero-state AI builds can stream progress',
  );
  assert.ok(indexSrc.includes('studio_title_pill'), 'Studio JSX must render interactive #studio_title_pill');
  assert.match(
    topHudSrc,
    /\{appReady && !photoMode && \(\s*<HStack\s+id="studio_top_left_hud"[\s\S]*?id="studio_brand_link"[\s\S]*?href="https:\/\/google\.github\.io\/three-live\/"\s+target="_self"[\s\S]*?id="studio_title_pill"[\s\S]*?id="studio_layers_hud"/,
    'TopHud must render #studio_brand_link, #studio_title_pill, and #studio_layers_hud in one inline #studio_top_left_hud flex row',
  );
  assert.ok(!topHudSrc.includes('subtitle'), 'TopHud title pill must show only title (no subtitle)');
  const projectTabSrc = readStudioFile('components/ProjectTab.tsx', STUDIO_ROOT);
  assert.ok(projectTabSrc.includes('{subtitle && ('), 'ProjectTab must display subtitle inside Project details');
  const globalCssSrc = readStudioFile('styles/global.css', STUDIO_ROOT);
  assert.match(
    globalCssSrc,
    /\.studio-title-pill-btn\s*\{[^}]*min-width:\s*0;[^}]*\}/,
    '.studio-title-pill-btn must shrink/truncate inline inside the top bar',
  );
  assert.doesNotMatch(
    globalCssSrc,
    /\.studio-title-pill-btn\s*\{[^}]*left:\s*50%;/,
    '.studio-title-pill-btn must not overlap #studio_layers_hud via fixed left: 50% centering',
  );
  assert.match(
    globalCssSrc,
    /\.studio-layers-popover\s*\{[^}]*position:\s*fixed;/,
    '.studio-layers-popover must stay out of flex flow so opening Layers never shifts #studio_title_pill',
  );
  assert.ok(
    topHudSrc.includes('studio-top-bar-shifted') && globalCssSrc.includes('.studio-top-bar-shifted'),
    'TopHud must shift right inset clear of the desktop drawer when drawerOpen && isWide',
  );
  assert.ok(indexSrc.includes('studio_close_project_btn'), 'index.tsx must render Close project button');
  assert.ok(!indexSrc.includes('DEMO SCENES'), 'Project tab must not duplicate DEMO SCENES');

  // 3. Web host: bridge project deduplicates primary GLB into primaryGlbExportUrl + extraExportsList, closeProject resets cleanly & preserves reopenBridgeTitle
  const h = await createWebHostHarness();
  try {
    // 3a. studio.openUrl opens https://google.github.io/three-live/ in a new tab with noopener,noreferrer (and mobile hosts register studio.openUrl)
    const openedUrls = [];
    const prevOpen = globalThis.window.open;
    globalThis.window.open = (...args) => openedUrls.push(args);
    try {
      h.hosts['studio.openUrl'].run({args: {url: 'https://google.github.io/three-live/'}});
    } finally {
      globalThis.window.open = prevOpen;
    }
    assert.deepEqual(openedUrls, [['https://google.github.io/three-live/', '_blank', 'noopener,noreferrer']]);
    for (const hostPath of [WEB_HOST_PATH, ANDROID_HOST_PATH, IOS_HOST_PATH]) {
      const hostSrc = readHostByPath(hostPath);
      assert.equal(hostSrc.includes('studio.host.openUrl'), false, `${path.basename(hostPath)} must not register retired studio.host.openUrl`);
    }

    h.state.set('bridgeConnected', true);
    h.state.set('hasModel', true);
    h.state.set('title', 'Test Villa');
    h.state.set('reopenBridgeTitle', 'Test Villa');
    h.state.set('modelFile', 'villa.glb');
    h.state.set('modelUrl', 'http://127.0.0.1:4310/versions/v1/model.glb');
    h.state.set('drawerOpen', true);
    h.state.set('activeTab', 'project');
    h.state.set('layerNames', ['Floor 1', 'Roof']);
    h.state.set('hiddenLayerList', ['Roof']);
    h.state.set('canShareLink', true);

    await h.hosts['studio.closeProject'].run({});
    assert.equal(h.state.get('hasModel'), false);
    assert.equal(h.state.get('modelUrl'), '');
    assert.equal(h.state.get('inlineCode'), '');
    assert.equal(h.state.get('drawerOpen'), false);
    assert.equal(h.state.get('title'), 'Three-Live Studio');
    assert.equal(h.state.get('bridgeConnected'), true);
    assert.equal(h.state.get('reopenBridgeTitle'), 'Test Villa');
    assert.deepEqual(h.state.get('layerNames'), []);
    assert.equal(h.state.get('canShareLink'), false);
  } finally {
    h.cleanup();
  }

  // 4. Bridge single-file .js shareLink + demo/local state reset (no stale bridge files/exports)
  {
    const clipboardCalls = [];
    const fetchCalls = [];
    const bridgeProject = {
      title: 'Single Script Bridge',
      entryFile: 'scene.js',
      modelFile: 'scene.glb',
      modelBytes: 4096,
      glbUrl: '/versions/v1/model.glb',
      activeVersionId: 'v1',
      files: [
        {path: 'scene.js', name: 'scene.js', kind: 'source', bytes: 64, url: '/files/scene.js'},
        {path: 'references/plan.png', name: 'plan.png', kind: 'reference', bytes: 120, url: '/files/references/plan.png'},
      ],
      exports: [
        {id: 'primary', label: 'Export GLB', filename: 'scene.glb', bytes: 4096, url: '/versions/v1/model.glb'},
      ],
      versions: [{id: 'v1', label: 'v1', summary: 'Initial', glbUrl: '/versions/v1/model.glb', active: true}],
    };
    const h = await createWebHostHarness({
      fetchWrapper: async (url) => {
        const u = String(url);
        fetchCalls.push(u);
        if (u.endsWith('/health')) {
          return {ok: true, status: 200, json: async () => ({ok: true, runner: 'none', capabilities: ['events']})};
        }
        if (u.endsWith('/project')) {
          return {ok: true, status: 200, json: async () => bridgeProject};
        }
        if (u.endsWith('/files/scene.js')) {
          return {ok: true, status: 200, text: async () => 'const s = new THREE.Scene(); s;'};
        }
        if (u.endsWith('/scenes/manifest.json')) {
          return {ok: true, status: 200, json: async () => manifest};
        }
        if (u.endsWith('/scenes/espresso.js')) {
          return {ok: true, status: 200, text: async () => 'const espresso = 1;'};
        }
        return {ok: false, status: 404, json: async () => ({}), text: async () => ''};
      },
    });
    const prevNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        clipboard: {
          writeText: async (txt) => {
            clipboardCalls.push(txt);
          },
        },
      },
    });
    try {
      await h.hosts['studio.init'].run({});
      await waitFor(() => h.state.get('canShareLink') === true && fetchCalls.includes('/project'));
      await h.hosts['studio.connect'].run({args: {url: 'http://127.0.0.1:4310'}});
      await waitFor(
        () =>
          h.state.get('bridgeConnected') === true &&
          String(h.state.get('toastMessage') || '').startsWith('Connected to '),
      );
      assert.equal(h.state.get('canShareLink'), true, 'single-file bridge .js should enable Share link');
      assert.equal(h.state.get('files').length, 2);
      assert.equal(h.state.get('refFiles').length, 1);

      await h.hosts['studio.shareLink'].run({});
      assert.ok(
        fetchCalls.some((u) => u.endsWith('/files/scene.js')),
        'studio.shareLink should fetch /files/<entryFile> for bridge .js projects',
      );
      assert.equal(clipboardCalls.length, 1);
      assert.match(clipboardCalls[0], /#s=[zb]:/);

      // Loading a demo after a bridge project must clear stale bridge files/refs/sources/modelBytesLabel
      await h.hosts['studio.loadDemo'].run({args: {id: 'espresso'}});
      assert.equal(h.state.get('activeDemoId'), 'espresso');
      assert.deepEqual(h.state.get('files'), []);
      assert.deepEqual(h.state.get('refFiles'), []);
      assert.deepEqual(h.state.get('sourceFiles'), []);
      assert.equal(h.state.get('modelBytesLabel'), '');
      assert.equal(h.state.get('canShareLink'), true);
    } finally {
      if (prevNavDesc) Object.defineProperty(globalThis, 'navigator', prevNavDesc);
      h.cleanup();
    }
  }

  // 5. Cross-platform parity across Web, Android, iOS, and build.sh
  const buildSh = fs.readFileSync(path.resolve(WEB_HOST_PATH, '../../..', 'build.sh'), 'utf8');
  assert.match(
    buildSh,
    /rm -rf "\$NATIVE_OUT_DIR\/apps\/studio\/android\/app\/src\/main\/assets\/scenes"/,
    'build.sh should clean Android assets/scenes before staging',
  );
  const sharedLibSrc = readSharedLibSource(STUDIO_ROOT);
  for (const token of ['export function closeProject', 'export function reopenBridgeProject', 'thumbUrl', 'reopenBridgeTitle']) {
    assert.ok(sharedLibSrc.includes(token), `shared src/lib/ must implement ${token}`);
  }
  assert.ok(sharedLibSrc.includes('/files/'), 'shared src/lib/ must implement /files/');
  for (const hostPath of [WEB_HOST_PATH, ANDROID_HOST_PATH, IOS_HOST_PATH]) {
    const src = readHostByPath(hostPath);
    for (const token of [
      'extraExportsList',
      'primaryGlbExportUrl',
      'primaryGlbSizeLabel',
      'canShareLink',
      '.gltf',
    ]) {
      assert.ok(src.includes(token), `${path.basename(hostPath)} must implement ${token}`);
    }
  }
  assert.ok(sharedLibSrc.includes('threeLive.encodeSceneLink'), 'shared share_link.mjs must delegate z: encoding to A7 threeLive.encodeSceneLink');
  assert.ok(sharedLibSrc.includes('threeLive.decodeSceneLink'), 'shared share_link.mjs must delegate z: decoding to A7 threeLive.decodeSceneLink');
});

test('Studio syncs viewer ambientOcclusion* state across Web, Android, iOS, and index.tsx', async () => {
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-ao-parity-'));
  fs.writeFileSync(path.join(projectDir, 'model.glb'), makeMinimalGlb({asset: {version: '2.0'}}));
  fs.writeFileSync(
    path.join(projectDir, 'studio.json'),
    JSON.stringify({
      title: 'AO House',
      viewer: {
        ambientOcclusion: 'gtao',
        ambientOcclusionIntensity: 0.85,
        ambientOcclusionRadius: '0.35m',
        ambientOcclusionQuality: 'high',
      },
    }),
  );
  const srv = await startServer({projectDir, model: 'model.glb'});
  let h = null;
  try {
    h = await createWebHostHarness();
    await h.hosts['studio.connect'].run({args: {url: srv.baseUrl}});
    await waitFor(() => h.state.get('bridgeConnected') === true && h.state.get('activeVersionId') === 'v1');
    // Deferred while model has not yet finished loading on Web.
    assert.equal(h.state.get('viewAmbientOcclusion'), 'off');
    assert.equal(h.state.get('viewAmbientOcclusionRadius'), '');

    await h.hosts['studio.onSceneLoaded'].run({args: {}});
    assert.equal(h.state.get('viewAmbientOcclusion'), 'gtao');
    assert.equal(h.state.get('viewAmbientOcclusionIntensity'), '0.85');
    assert.equal(h.state.get('viewAmbientOcclusionRadius'), '0.35');
    assert.equal(h.state.get('viewAmbientOcclusionQuality'), 'high');

    await h.hosts['studio.closeProject'].run({});
    assert.equal(h.state.get('viewAmbientOcclusion'), 'off');
    assert.equal(h.state.get('viewAmbientOcclusionIntensity'), '');
    assert.equal(h.state.get('viewAmbientOcclusionRadius'), '');
    assert.equal(h.state.get('viewAmbientOcclusionQuality'), 'auto');
  } finally {
    if (h) h.cleanup();
    await srv.close();
    fs.rmSync(projectDir, {recursive: true, force: true});
  }

  const indexSrc = readStudioJsx(STUDIO_ROOT);
  for (const prop of [
    'ambientOcclusion={viewAmbientOcclusion}',
    'ambientOcclusionIntensity={viewAmbientOcclusionIntensity}',
    'ambientOcclusionRadius={viewAmbientOcclusionRadius}',
    'ambientOcclusionQuality={viewAmbientOcclusionQuality}',
  ]) {
    assert.ok(indexSrc.includes(prop), `index.tsx must bind ${prop}`);
  }
  for (const hostPath of [WEB_HOST_PATH, ANDROID_HOST_PATH, IOS_HOST_PATH]) {
    const src = readHostByPath(hostPath);
    for (const token of [
      'viewAmbientOcclusion',
      'viewAmbientOcclusionIntensity',
      'viewAmbientOcclusionRadius',
      'viewAmbientOcclusionQuality',
      'ambientOcclusionRadius',
    ]) {
      assert.ok(src.includes(token), `${path.basename(hostPath)} must wire ${token}`);
    }
  }
});

test('Closed Bridge + active Demo isolates Edit, Direct Edit, Restore, Undo, Context Sync & handles Tape Measure Escape', async () => {
  const scenesDir = path.resolve(STUDIO_ROOT, '..', '..', 'examples', 'scenes');
  const manifest = JSON.parse(fs.readFileSync(path.join(scenesDir, 'manifest.json'), 'utf8'));
  const outboundBridgeCalls = [];
  const bridgeProject = {
    title: 'Closed Bridge Project',
    entryFile: 'scene.js',
    modelFile: 'scene.glb',
    modelBytes: 8192,
    glbUrl: '/versions/v1/model.glb',
    activeVersionId: 'v1',
    files: [{path: 'scene.js', name: 'scene.js', kind: 'source', bytes: 64, url: '/files/scene.js'}],
    exports: [{id: 'primary', label: 'Export GLB', filename: 'scene.glb', bytes: 8192, url: '/versions/v1/model.glb'}],
    versions: [{id: 'v1', label: 'v1', summary: 'Bridge baseline', glbUrl: '/versions/v1/model.glb', active: true}],
  };

  const winListeners = [];
  const viewerListeners = new Map();
  const h = await createWebHostHarness({
    llmReplies: [JSON.stringify({op: 'remove', target: 'Cup', summary: 'Hide cup'})],
    fetchWrapper: async (url, init) => {
      const u = String(url);
      if (u.endsWith('/health')) {
        return {ok: true, status: 200, json: async () => ({ok: true, runner: 'claude', capabilities: ['events', 'context']})};
      }
      if (u.endsWith('/project')) {
        return {ok: true, status: 200, json: async () => bridgeProject};
      }
      if (u.endsWith('/scenes/manifest.json')) {
        return {ok: true, status: 200, json: async () => manifest};
      }
      if (u.endsWith('/scenes/espresso.js')) {
        return {ok: true, status: 200, text: async () => 'const espresso = "v1";'};
      }
      if (u.includes('127.0.0.1:4310')) {
        outboundBridgeCalls.push(`${(init && init.method) || 'GET'} ${u}`);
        return {ok: true, status: 200, json: async () => ({ok: true, project: bridgeProject})};
      }
      return {ok: false, status: 404, json: async () => ({}), text: async () => ''};
    },
  });
  const origWinAdd = globalThis.window.addEventListener;
  globalThis.window.addEventListener = (type, fn, opts) => {
    const capture = Boolean(typeof opts === 'object' ? opts?.capture : opts);
    winListeners.push({type, fn, capture});
    if (origWinAdd) origWinAdd.call(globalThis.window, type, fn, opts);
  };
  h.mockViewer.addEventListener = (type, fn) => {
    const list = viewerListeners.get(type) || [];
    list.push(fn);
    viewerListeners.set(type, list);
  };

  try {
    await h.hosts['studio.init'].run({});
    await new Promise((r) => setTimeout(r, 20));
    h.hosts['studio.connect'].run({args: {url: 'http://127.0.0.1:4310'}});
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(h.state.get('bridgeConnected'), true);

    // Close bridge project and open the Espresso demo while bridge stays connected
    await h.hosts['studio.closeProject'].run({});
    assert.equal(h.state.get('bridgeConnected'), true);
    await h.hosts['studio.loadDemo'].run({args: {id: 'espresso'}});
    assert.equal(
      h.state.get('activeDemoId'),
      'espresso',
      `expected espresso demo active (toast=${h.state.get('toastMessage')}, demos=${(h.state.get('demoScenes') || []).length})`,
    );
    assert.equal(h.state.get('bridgeConnected'), true);
    outboundBridgeCalls.length = 0;

    // 1. studio.sendEdit in bridge mode must NOT POST /edit to closed bridge, and must surface notice inside BackendModal (not a toast hidden behind it)
    h.state.set('toastMessage', '');
    h.state.set('backendMode', 'bridge');
    h.state.set('promptText', 'paint cup red');
    await h.hosts['studio.sendEdit'].run({});
    assert.equal(h.state.get('backendModalOpen'), true);
    assert.equal(h.state.get('backendModalContext'), 'edit-local-scene');
    assert.match(String(h.state.get('backendModalNotice') || ''), /reopen your Bridge project/i);
    assert.equal(h.state.get('toastMessage'), '', 'must not hide explanation in a toast behind BackendModal');
    assert.equal(outboundBridgeCalls.length, 0, 'bridge mode sendEdit on Demo must not call closed bridge');

    // 2a. Direct mode Tier-1 fast patch on Demo must stay local and NEVER POST /project/patches to closed bridge
    h.state.set('backendMode', 'direct');
    h.state.set('directProvider', 'openai');
    h.state.set('directApiKey', 'sk-test-123');
    await h.hosts['studio.saveDirectSettings'].run({});
    h.state.set('editSpeedMode', 'fast');
    h.state.set('promptText', 'hide cup');
    await h.hosts['studio.sendEdit'].run({});
    assert.equal(outboundBridgeCalls.length, 0, 'Direct Tier-1 patch on Demo must not POST /project/patches to closed bridge');
    assert.equal(h.state.get('versions').length, 2, 'Demo Tier-1 patch should create local v2');
    assert.equal(h.state.get('activeVersionId'), 'v2');

    // 2b. Direct mode Tier-2 full edit on Demo must save locally and NEVER POST /project/files to closed bridge
    h.state.set('editSpeedMode', 'full');
    h.state.set('promptText', 'add milk pitcher');
    await h.hosts['studio.sendEdit'].run({});
    assert.ok(h.executedScripts.length >= 1, 'Direct edit should execute edited demo script');
    assert.equal(outboundBridgeCalls.length, 0, 'Direct Tier-2 edit on Demo must not POST /project/files to closed bridge');
    assert.equal(h.state.get('versions').length, 3, 'Demo Tier-2 edit should create local v3');
    assert.equal(h.state.get('activeVersionId'), 'v3');

    // 3. studio.undoVersion & studio.restoreVersion on Demo must NOT call bridge /versions/:id/restore
    await h.hosts['studio.undoVersion'].run({});
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(h.state.get('activeVersionId'), 'v2');
    await h.hosts['studio.restoreVersion'].run({args: {versionId: 'v1'}});
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(h.state.get('activeVersionId'), 'v1');
    assert.equal(outboundBridgeCalls.length, 0, 'Demo undo/restore must not hit closed bridge');

    // 4. Web Tape Measure Escape: defaultPrevented keeps Inspect drawer open; idle Escape closes it; measurecancel clears readout
    h.state.set('backendModalOpen', false);
    h.state.set('drawerOpen', true);
    h.state.set('activeTab', 'inspect');
    h.state.set('measureReadout', 'Point 1 set — click second point');
    const keydownHandler = winListeners.find((l) => l.type === 'keydown' && !l.capture)?.fn;
    const modalCaptureHandler = winListeners.find((l) => l.type === 'keydown' && l.capture)?.fn;
    assert.ok(keydownHandler, 'studio.init must attach bubble window keydown listener');
    assert.ok(modalCaptureHandler, 'studio.init must attach capture-phase modal keydown guard');
    keydownHandler({key: 'Escape', defaultPrevented: true});
    assert.equal(h.state.get('drawerOpen'), true, 'defaultPrevented Escape (Tape Measure) must not close Inspect drawer');

    for (const fn of viewerListeners.get('measurecancel') || []) fn({});
    assert.equal(h.state.get('measureReadout'), '', 'measurecancel event must clear stale measureReadout');

    h.state.set('measureReadout', 'Last: 1.25 m');
    for (const fn of viewerListeners.get('measureclear') || []) fn({});
    assert.equal(h.state.get('measureReadout'), '', 'measureclear event must clear stale measureReadout');

    keydownHandler({key: 'Escape', defaultPrevented: false});
    assert.equal(h.state.get('drawerOpen'), false, 'idle Escape must still close drawer');

    // 4b. Keyboard shortcuts: bare E is removed (reserved for Orbit pan up / Walk interact); Cmd/Ctrl+K and I work
    h.state.set('hasModel', false);
    h.state.set('drawerOpen', false);
    h.state.set('createModalOpen', false);
    const noopEv = (extra) => ({defaultPrevented: false, preventDefault() {}, target: {tagName: 'BODY'}, ...extra});
    keydownHandler(noopEv({key: 'i'}));
    assert.equal(h.state.get('drawerOpen'), false, 'I must not open Inspect drawer on zero state');
    assert.equal(h.state.get('createModalOpen'), false, 'I must not open Create modal on zero state');
    keydownHandler(noopEv({key: 'e'}));
    assert.equal(h.state.get('drawerOpen'), false, 'bare E must not open Edit drawer on zero state');
    assert.equal(h.state.get('createModalOpen'), false, 'bare E must not open Create modal on zero state');
    keydownHandler(noopEv({key: 'E', shiftKey: true}));
    assert.equal(h.state.get('drawerOpen'), false, 'Shift+E must not open Edit drawer on zero state');
    assert.equal(h.state.get('createModalOpen'), false, 'Shift+E must not open Create modal on zero state');
    keydownHandler(noopEv({key: 'k', metaKey: true}));
    await h.drain();
    assert.equal(h.state.get('drawerOpen'), false, 'Cmd+K must not open Edit drawer on zero state');
    assert.equal(h.state.get('createModalOpen'), true, 'Cmd+K opens Create modal on zero state');
    assert.equal(h.state.get('createTab'), 'prompt', 'Cmd+K opens Create modal on Prompt tab');
    // When a Studio modal is open, capture-phase guard blocks BOTH Orbit and Walkthrough keys
    // without calling preventDefault (preserving native modal <button> Space activation),
    // regardless of warm-cache listener registration order.
    for (const ev of [
      {key: 'w', code: 'KeyW'},
      {key: 'e', code: 'KeyE'},
      {key: 'r', code: 'KeyR'},
      {key: 'ArrowRight', code: 'ArrowRight'},
      {key: ' ', code: 'Space'},
      {key: 'c', code: 'KeyC'},
      {key: 'f', code: 'KeyF'},
      {key: 'p', code: 'KeyP'},
      {key: 'Control', code: 'ControlLeft', ctrlKey: true},
    ]) {
      let stopped = false;
      let prevented = false;
      modalCaptureHandler(
        noopEv({
          ...ev,
          target: {tagName: 'BUTTON'},
          preventDefault() {
            prevented = true;
          },
          stopImmediatePropagation() {
            stopped = true;
          },
        }),
      );
      assert.equal(stopped, true, `capture modal guard must block ${ev.code} while createModalOpen=true`);
      assert.equal(prevented, false, `capture modal guard must not preventDefault on ${ev.code}`);
    }
    // Escape, Enter, F12, Ctrl+C/Cmd+C, and typing inside <input> must NOT be stopped by the modal guard.
    for (const ev of [
      {key: 'Escape', code: 'Escape', target: {tagName: 'BUTTON'}},
      {key: 'Enter', code: 'Enter', target: {tagName: 'BUTTON'}},
      {key: 'F12', code: 'F12', target: {tagName: 'BUTTON'}},
      {key: 'c', code: 'KeyC', ctrlKey: true, target: {tagName: 'BUTTON'}},
      {key: 'c', code: 'KeyC', metaKey: true, target: {tagName: 'BUTTON'}},
      {key: ' ', code: 'Space', target: {tagName: 'INPUT'}},
      {key: 'w', code: 'KeyW', target: {tagName: 'TEXTAREA'}},
    ]) {
      let stopped = false;
      modalCaptureHandler(
        noopEv({
          ...ev,
          stopImmediatePropagation() {
            stopped = true;
          },
        }),
      );
      assert.equal(stopped, false, `capture modal guard must allow ${ev.code} on ${ev.target.tagName}`);
    }
    h.state.set('createModalOpen', false);
    // Once modals are closed, capture guard stays inert so Orbit/Walkthrough keys flow normally.
    {
      let stopped = false;
      modalCaptureHandler(
        noopEv({
          key: 'w',
          code: 'KeyW',
          stopImmediatePropagation() {
            stopped = true;
          },
        }),
      );
      assert.equal(stopped, false, 'capture modal guard must not block viewport keys when modals are closed');
    }
    // When a model is loaded, bare E stays free for Orbit/Walk while Cmd/Ctrl+K and I toggle the drawer.
    h.state.set('hasModel', true);
    keydownHandler(noopEv({key: 'e'}));
    assert.equal(h.state.get('drawerOpen'), false, 'bare E must not open Edit drawer when model is loaded');
    keydownHandler(noopEv({key: 'k', ctrlKey: true}));
    assert.equal(h.state.get('drawerOpen'), true, 'Ctrl+K opens Edit drawer when model is loaded');
    assert.equal(h.state.get('activeTab'), 'edit');
    h.state.set('drawerOpen', false);
    keydownHandler(noopEv({key: 'i'}));
    assert.equal(h.state.get('drawerOpen'), true);
    assert.equal(h.state.get('activeTab'), 'inspect');
    keydownHandler(noopEv({key: 'i'}));
    assert.equal(h.state.get('drawerOpen'), false);

    // 5. Cross-platform parity: isBridgeProjectActive across Web, Android, and iOS
    for (const hostPath of [WEB_HOST_PATH, ANDROID_HOST_PATH, IOS_HOST_PATH]) {
      const src = readHostByPath(hostPath);
      assert.ok(src.includes('isBridgeProjectActive'), `${path.basename(hostPath)} must gate outbound bridge actions with isBridgeProjectActive`);
    }
  } finally {
    h.cleanup();
  }
});

test('Studio Create tile, 3-mode Create/Replace dialog, unified SCENE card, Scene Script modal & 3-platform parity', async () => {
  // 1. manifest.json has 7 featured demos (instanced, pagoda, spheres marked featured: false) -> +1 Create tile = neat 4x2 grid
  const scenesDir = path.resolve(STUDIO_ROOT, '..', '..', 'examples', 'scenes');
  const manifest = JSON.parse(fs.readFileSync(path.join(scenesDir, 'manifest.json'), 'utf8'));
  const featured = manifest.filter((d) => d.featured !== false);
  assert.equal(featured.length, 7, 'expected 7 featured demos alongside 1 Create tile');
  assert.equal(manifest.find((d) => d.id === 'instanced')?.featured, false, 'instanced demo should be featured: false');
  assert.equal(manifest.find((d) => d.id === 'pagoda')?.featured, false, 'pagoda stays linkable but leaves the zero state');
  assert.equal(manifest.find((d) => d.id === 'spheres')?.featured, false, 'living room stays linkable but leaves the zero state');
  assert.ok(featured.some((d) => d.id === 'ballpit'), 'ballpit is the zero-state XR demo');
  assert.ok(featured.some((d) => d.id === 'guest_house'), 'guest_house is featured on the zero state');
  assert.ok(featured.some((d) => d.id === 'robot_arm'), 'robot_arm is featured on the zero state');
  assert.ok(featured.some((d) => d.id === 'protein'), 'protein is featured on the zero state');
  for (const hostPath of [ANDROID_HOST_PATH, IOS_HOST_PATH]) {
    const lines = readHostByPath(hostPath).split('\n').filter((l) => l.includes('DemoScene('));
    assert.ok(lines.some((l) => l.includes('"ballpit.js"') && !l.includes('featured')), `${path.basename(hostPath)} features ballpit`);
    assert.ok(lines.some((l) => l.includes('"guest_house.js"') && !l.includes('featured')), `${path.basename(hostPath)} features guest_house`);
    assert.ok(lines.some((l) => l.includes('"so101.glb"') && !l.includes('featured')), `${path.basename(hostPath)} features robot_arm (SO-101)`);
    assert.ok(lines.some((l) => l.includes('"protein.js"') && !l.includes('featured')), `${path.basename(hostPath)} features protein`);
    assert.match(lines.find((l) => l.includes('"pagoda.js"')) || '', /featured\s*[:=]\s*false/);
    assert.match(lines.find((l) => l.includes('"living_room.js"')) || '', /featured\s*[:=]\s*false/);
  }

  // 2. index.tsx structure: single Close project button (not in Edit), unified SCENE card, Create tile, both modals, onError
  const indexSrc = readStudioJsx(STUDIO_ROOT);
  const closeMatches = indexSrc.match(/id="studio_close_project_btn"/g) || [];
  assert.equal(closeMatches.length, 1, 'Close project button must appear once (Project tab only, removed from Edit)');
  const editBlock = readStudioFile('components/EditTab.tsx', STUDIO_ROOT);
  assert.ok(!editBlock.includes('studio.closeProject'), 'Edit tab must not render Close project');
  for (const id of [
    'studio_create_tile',
    'studio_scene_card',
    'studio_replace_scene_btn',
    'studio_create_modal',
    'studio_create_tab_open',
    'studio_create_tab_paste',
    'studio_create_tab_media',
    'studio_script_modal',
    'onError={(e)',
  ]) {
    assert.ok(indexSrc.includes(id), `index.tsx missing ${id}`);
  }
  for (const retired of ['>ACTIVE MODEL<', 'SCENE SOURCE', 'Load .js', 'Open Files']) {
    assert.ok(!indexSrc.includes(retired), `index.tsx should retire "${retired}"`);
  }

  // 3. Web host flows: 5 featured demos, instanced deep-link still works, Paste JS compile/error rollback,
  //    explicit external .js URL, Direct API 1-image vs multi-image/PDF media gating, Scene Script recompile/rollback
  const createdBlobs = [];
  const revokedBlobs = [];
  const origCreateObjUrl = URL.createObjectURL;
  const origRevokeObjUrl = URL.revokeObjectURL;
  URL.createObjectURL = (blob) => {
    const id = `blob:mock/${createdBlobs.length}`;
    createdBlobs.push({id, blob});
    return id;
  };
  URL.revokeObjectURL = (u) => {
    revokedBlobs.push(String(u));
  };

  const winListeners = [];
  const h = await createWebHostHarness({
    fetchWrapper: async (url) => {
      const u = String(url);
      if (u.endsWith('/scenes/manifest.json')) {
        return {ok: true, status: 200, json: async () => manifest};
      }
      if (u.endsWith('/scenes/espresso.js')) {
        return {ok: true, status: 200, text: async () => '// espresso example\nscene;'};
      }
      if (u.endsWith('/scenes/instanced_lattice.js')) {
        return {ok: true, status: 200, text: async () => '// instanced\nscene;'};
      }
      if (u === 'https://cdn.example.com/remote_scene.js') {
        return {ok: true, status: 200, text: async () => '// remote js\nscene;'};
      }
      return {ok: false, status: 404, json: async () => ({}), text: async () => ''};
    },
  });
  const origWinAdd = globalThis.window.addEventListener;
  globalThis.window.addEventListener = (type, fn, opts) => {
    const capture = Boolean(typeof opts === 'object' ? opts?.capture : opts);
    winListeners.push({type, fn, capture});
    if (origWinAdd) origWinAdd.call(globalThis.window, type, fn, opts);
  };
  h.state.set('backendMode', 'offline');
  try {
    await h.hosts['studio.init'].run({});
    await new Promise((r) => setTimeout(r, 25));
    assert.equal((h.state.get('demoScenes') || []).length, 7, 'zero state demoScenes should exclude unfeatured instanced/pagoda/spheres');

    // Deep-linking/loading instanced by id still works
    await h.hosts['studio.loadDemo'].run({args: {id: 'instanced'}});
    assert.equal(h.state.get('activeDemoId'), 'instanced');
    await h.hosts['studio.closeProject'].run({});

    // Paste JS: load starter (zero-state example), compile success, and compile error rollback
    h.hosts['studio.openCreateDialog'].run({args: {intent: 'create', tab: 'paste'}});
    assert.equal(h.state.get('createModalOpen'), true);
    await h.hosts['studio.loadStarterScript'].run({});
    assert.equal(h.state.get('createPasteFilename'), 'espresso.js');
    assert.ok(String(h.state.get('createPasteCode')).includes('espresso example'));

    await h.hosts['studio.compilePastedScript'].run({args: {code: '// ok v1', filename: 'my_box'}});
    assert.equal(h.state.get('entryFile'), 'my_box.js');
    assert.equal(h.state.get('createPasteBusy'), true);
    await h.hosts['studio.onSceneLoaded'].run({args: {meshCount: 1, triCount: 12}});
    assert.equal(h.state.get('createModalOpen'), false);
    assert.equal(h.state.get('createPasteBusy'), false);
    assert.ok(String(h.state.get('compileMsLabel')).length > 0, 'compileMsLabel should populate on scene load');

    // Replace with broken JS -> onSceneError restores previous scene (including versions) and keeps modal open
    h.state.set('files', [{path: 'my_box.js', name: 'my_box.js', kind: 'source'}]);
    h.hosts['studio.openCreateDialog'].run({args: {intent: 'replace', tab: 'paste'}});
    await h.hosts['studio.compilePastedScript'].run({args: {code: 'BAD(', filename: 'broken.js'}});
    await h.hosts['studio.onSceneError'].run({args: {message: 'SyntaxError: bad', stage: 'script'}});
    assert.equal(h.state.get('createModalOpen'), true);
    assert.equal(h.state.get('createError'), 'SyntaxError: bad');
    assert.equal(h.state.get('entryFile'), 'my_box.js', 'failed replace paste must restore previous entryFile');
    assert.equal(h.state.get('inlineCode'), '// ok v1', 'failed replace paste must restore previous inlineCode');
    assert.equal(h.state.get('files').length, 1, 'failed replace paste must restore files');
    assert.equal(h.state.get('versions').length, 1, 'failed replace paste must restore versions');
    h.hosts['studio.closeCreateDialog'].run({});

    // Scene Script modal: open, recompile failure rolls back inlineCode, success pushes local History v2
    await h.hosts['studio.openScriptModal'].run({args: {path: 'my_box.js'}});
    assert.equal(h.state.get('scriptModalOpen'), true);
    assert.equal(h.state.get('scriptModalCode'), '// ok v1');
    await h.hosts['studio.recompileScript'].run({args: {code: 'oops()', path: 'my_box.js'}});
    await h.hosts['studio.onSceneError'].run({args: {message: 'ReferenceError: oops', stage: 'script'}});
    assert.equal(h.state.get('scriptModalOpen'), true);
    assert.equal(h.state.get('scriptModalError'), 'ReferenceError: oops');
    assert.equal(h.state.get('inlineCode'), '// ok v1');
    assert.equal(h.state.get('versions').length, 1, 'failed recompile must not add History version');

    await h.hosts['studio.recompileScript'].run({args: {code: '// ok v2', path: 'my_box.js'}});
    await h.hosts['studio.onSceneLoaded'].run({args: {meshCount: 2, triCount: 24}});
    assert.equal(h.state.get('scriptModalOpen'), false);
    assert.equal(h.state.get('versions').length, 2, 'successful recompile should push History v2');
    assert.equal(h.state.get('activeVersionId'), 'v2');

    // Explicit external .js URL works via Create -> Open
    h.hosts['studio.openCreateDialog'].run({args: {intent: 'replace', tab: 'open'}});
    await h.hosts['studio.openFromUrl'].run({args: {url: 'https://cdn.example.com/remote_scene.js'}});
    await h.hosts['studio.onSceneLoaded'].run({args: {meshCount: 1, triCount: 4}});
    assert.equal(h.state.get('entryFile'), 'remote_scene.js');
    assert.equal(h.state.get('createModalOpen'), false);

    // Offline .gltf + .bin multiselect rewrites buffer URI to local blob URL
    const gltfFile = new File([JSON.stringify({asset: {version: '2.0'}, buffers: [{uri: 'mesh.bin'}]})], 'box.gltf');
    const binFile = new File([new Uint8Array([1, 2, 3])], 'mesh.bin');
    h.state.set('createModalOpen', true);
    h.state.set('createTab', 'open');
    const dropHandler = winListeners.find((l) => l.type === 'drop')?.fn;
    assert.ok(dropHandler, 'studio.init must attach drop listener');
    dropHandler({preventDefault() {}, dataTransfer: {files: [gltfFile, binFile]}});
    await new Promise((r) => setTimeout(r, 20));
    assert.equal((h.state.get('createQueuedFiles') || []).length, 2);
    await h.hosts['studio.submitCreateFiles'].run({});
    assert.equal(h.state.get('modelFile'), 'box.gltf');
    const rewrittenGltfBlob = createdBlobs.find((b) => b.blob && b.blob.type === 'model/gltf+json');
    assert.ok(rewrittenGltfBlob, 'expected rewritten model/gltf+json blob');
    const rewrittenJson = JSON.parse(await rewrittenGltfBlob.blob.text());
    assert.ok(String(rewrittenJson.buffers[0].uri).startsWith('blob:mock/'), 'buffer URI should rewrite to blob URL');

    // Failed Replace URL over local .gltf does NOT revoke active blob URLs; succeeding revokes them
    const activeGltfUrl = h.state.get('modelUrl');
    const revokedBefore = revokedBlobs.length;
    h.hosts['studio.openCreateDialog'].run({args: {intent: 'replace', tab: 'paste'}});
    await h.hosts['studio.compilePastedScript'].run({args: {code: 'ERR(', filename: 'err.js'}});
    assert.equal(revokedBlobs.length, revokedBefore, 'blob URLs must stay alive while replacement compile is pending');
    await h.hosts['studio.onSceneError'].run({args: {message: 'boom', stage: 'script'}});
    assert.equal(h.state.get('modelUrl'), activeGltfUrl);
    assert.ok(!revokedBlobs.includes(activeGltfUrl), 'active blob URL must remain unrevoked after rollback');

    // Identical .glb URL closes cleanly without hanging on pendingCompile
    h.state.set('modelUrl', 'https://cdn.example.com/same.glb');
    h.hosts['studio.openCreateDialog'].run({args: {intent: 'replace', tab: 'open'}});
    await h.hosts['studio.openFromUrl'].run({args: {url: 'https://cdn.example.com/same.glb'}});
    assert.equal(h.state.get('createUrlBusy'), false);
    assert.equal(h.state.get('createModalOpen'), false);

    // Mode 3 media gating: offline -> blocked; Direct API allows up to 8 images (and native PDF on Gemini/Anthropic),
    // blocks >8 files, >20 MB, and PDF on OpenAI/custom Web
    await h.hosts['studio.closeProject'].run({});
    const img1 = new File([new Uint8Array([0x89, 0x50])], 'a.png', {type: 'image/png'});
    const img2 = new File([new Uint8Array([0x89, 0x50])], 'b.png', {type: 'image/png'});
    const pdf1 = new File([new Uint8Array([0x25, 0x50])], 'plan.pdf', {type: 'application/pdf'});
    dropHandler({preventDefault() {}, dataTransfer: {files: [img1]}});
    await waitFor(() => h.state.get('createModalOpen') === true);
    assert.equal(h.state.get('createModalOpen'), true, 'dropping image on zero state opens Create modal');
    assert.equal(h.state.get('createTab'), 'media');
    assert.equal(h.state.get('createMediaCanSubmit'), false, 'offline cannot submit media');

    h.state.set('backendMode', 'direct');
    h.state.set('directProvider', 'gemini');
    h.state.set('directApiKey', 'test-key');
    await h.hosts['studio.saveDirectSettings'].run({});
    assert.equal(h.state.get('createMediaMode'), 'direct-ok');
    assert.equal(h.state.get('createMediaCanSubmit'), true, 'Direct API allows 1 image');

    dropHandler({preventDefault() {}, dataTransfer: {files: [img2]}});
    await waitFor(() => (h.state.get('createMediaFiles') || []).length === 2);
    assert.equal(h.state.get('createMediaMode'), 'direct-ok');
    assert.equal(h.state.get('createMediaCanSubmit'), true, 'Direct API allows multiple images');

    const extraImgs = Array.from({length: 7}, (_, i) => new File([new Uint8Array([0x89, 0x50])], `extra_${i}.png`, {type: 'image/png'}));
    dropHandler({preventDefault() {}, dataTransfer: {files: extraImgs}});
    await waitFor(() => (h.state.get('createMediaFiles') || []).length === 9);
    assert.equal(h.state.get('createMediaFiles').length, 9);
    assert.equal(h.state.get('createMediaMode'), 'direct-limit');
    assert.equal(h.state.get('createMediaCanSubmit'), false, 'Direct API blocks >8 files');

    await h.hosts['studio.removeCreateFile'].run({args: {kind: 'media', all: 'true'}});
    assert.equal(h.state.get('createMediaFiles').length, 0, 'removeCreateFile all clears media queue');
    assert.equal(h.state.get('createMediaCanSubmit'), false);

    dropHandler({preventDefault() {}, dataTransfer: {files: [pdf1]}});
    await waitFor(() => (h.state.get('createMediaFiles') || []).length === 1);
    assert.equal(h.state.get('createMediaMode'), 'direct-ok');
    assert.equal(h.state.get('createMediaCanSubmit'), true, 'Direct API allows native PDF on Gemini');

    h.hosts['studio.selectDirectProvider'].run({args: {provider: 'anthropic'}});
    h.state.set('directApiKey', 'sk-ant-test');
    await h.hosts['studio.saveDirectSettings'].run({});
    assert.equal(h.state.get('createMediaMode'), 'direct-ok');
    assert.equal(h.state.get('createMediaCanSubmit'), true, 'Direct API allows native PDF on Anthropic');

    h.hosts['studio.selectDirectProvider'].run({args: {provider: 'openai'}});
    h.state.set('directApiKey', 'sk-openai-test');
    await h.hosts['studio.saveDirectSettings'].run({});
    assert.equal(h.state.get('createMediaMode'), 'direct-pdf-unsupported');
    assert.equal(h.state.get('createMediaCanSubmit'), false, 'Web Direct API blocks PDF on OpenAI');

    await h.hosts['studio.removeCreateFile'].run({args: {kind: 'media', all: 'true'}});
    dropHandler({preventDefault() {}, dataTransfer: {files: [img1, img2]}});
    await waitFor(() => (h.state.get('createMediaFiles') || []).length === 2);
    assert.equal(h.state.get('createMediaMode'), 'direct-ok');
    assert.equal(h.state.get('createMediaCanSubmit'), true, 'Web Direct API allows multi-PNG on OpenAI');

    h.hosts['studio.setCreateMediaWorkflow'].run({args: {workflow: 'architecture'}});
    assert.equal(h.state.get('createMediaWorkflow'), 'architecture');
    h.hosts['studio.setCreateMediaWorkflow'].run({args: {workflow: 'unknown'}});
    assert.equal(h.state.get('createMediaWorkflow'), 'general');

    // 4. 3-platform host-function parity
    const sharedLibSrc = readSharedLibSource(STUDIO_ROOT);
    for (const fn of ['pickCreateFiles', 'removeCreateFile', 'loadSampleAduDrawings', 'submitCreateFiles', 'submitCreateFromMedia']) {
      assert.ok(sharedLibSrc.includes(fn), `shared src/lib/ missing ${fn}`);
    }
    const requiredHosts = [
      'studio.host.init',
      'studio.host.savePref',
      'studio.host.prepareLoad',
      'studio.host.sceneLoaded',
      'studio.host.snapshot',
      'studio.host.openScene',
      'studio.host.viewport',
      'studio.host.files.save',
      'studio.host.pdf.renderPages',
      'studio.host.text.extractJsBlock',
    ];
    const removedHosts = [
      'studio.copyBridgeCommand',
      'studio.setSolarDate',
      'studio.onMeasureStart',
      'studio.onMeasureComplete',
      'studio.openCreateAiSettings',
      'studio.copyScript',
      'studio.revertScript',
      ...S4A_MIGRATED_HANDLERS,
      ...S4B_MIGRATED_HANDLERS,
    ];
    for (const hostPath of [WEB_HOST_PATH, ANDROID_HOST_PATH, IOS_HOST_PATH]) {
      const src = readHostByPath(hostPath);
      for (const fn of requiredHosts) {
        assert.ok(src.includes(fn), `${path.basename(hostPath)} missing ${fn}`);
      }
      for (const removed of removedHosts) {
        assert.ok(!src.includes(`'${removed}'`) && !src.includes(`"${removed}"`), `${path.basename(hostPath)} should not register removed ${removed}`);
      }
      if (hostPath !== WEB_HOST_PATH) {
        assert.ok(src.includes('featured'), `${path.basename(hostPath)} must filter featured demos`);
      }
    }
    assert.ok(readSharedLibSource(STUDIO_ROOT).includes('featured'), 'shared src/lib/ must filter featured demos');
    const ktSrc = readHostByPath(ANDROID_HOST_PATH);
    const swiftSrc = readHostByPath(IOS_HOST_PATH);
    assert.ok(sharedLibSrc.includes('showFilePicker') && sharedLibSrc.includes('Array.isArray'), 'shared src/lib/ must guard showFilePicker results');
    const ktShareMatch = ktSrc.match(/internal fun AppHostFunctions\.shareTextScript\([\s\S]*?\n\}/);
    assert.ok(ktShareMatch, 'android host must define shareTextScript');
    assert.ok(!ktShareMatch[0].includes('resolveShareablePhotoUri'), 'android.kt shareTextScript must not save .js via photo gallery fallback');
    assert.ok(swiftSrc.includes('func isBridgeProjectActive(_ store: StateStore)'), 'ios.swift isBridgeProjectActive must take StateStore');
    assert.ok(swiftSrc.includes('presentFileShareSheet'), 'ios.swift must share scripts via presentFileShareSheet instead of photo-only helper');
    assert.ok(swiftSrc.includes('maxLinkScriptBytes') && ktSrc.includes('MAX_LINK_SCRIPT_BYTES'), 'native #s= decode must enforce size caps');
    assert.ok(ktSrc.includes('PdfRenderer') && ktSrc.includes('ParcelFileDescriptor'), 'android.kt must rasterize PDFs with PdfRenderer');
    assert.ok(ktSrc.includes('skills/three-live-architecture.md') && ktSrc.includes('samples/pacific-adu'), 'android.kt must load architecture skill & sample ADU assets');
    assert.ok(swiftSrc.includes('PDFKit') && swiftSrc.includes('PDFDocument'), 'ios.swift must rasterize PDFs with PDFKit');
    assert.ok(swiftSrc.includes('three-live-architecture') && swiftSrc.includes('samples/pacific-adu'), 'ios.swift must load architecture skill & sample ADU assets');

    // Verify iOS build.sh stages sample ADU & skill into Resources/ BEFORE scaffolder.py runs
    const buildSh = fs.readFileSync(path.join(path.dirname(WEB_HOST_PATH), '..', '..', 'build.sh'), 'utf8');
    const scaffolderIdx = buildSh.indexOf('tools/scaffolder.py');
    const iosSamplesIdx = buildSh.indexOf('ios/Resources/samples/pacific-adu');
    const iosSkillIdx = buildSh.indexOf('ios/Resources/skills/three-live-architecture.md');
    assert.ok(iosSamplesIdx > 0 && iosSamplesIdx < scaffolderIdx, 'build.sh must stage iOS sample ADU before scaffolder.py');
    assert.ok(iosSkillIdx > 0 && iosSkillIdx < scaffolderIdx, 'build.sh must stage iOS architecture skill before scaffolder.py');
  } finally {
    URL.createObjectURL = origCreateObjUrl;
    URL.revokeObjectURL = origRevokeObjUrl;
    h.cleanup();
  }
});

test('PR 3: sample ADU loader, Architecture skill injection (>2000 chars), visualTurns, and compile repair', async () => {
  const pngB64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const pngBuf = Buffer.from(pngB64, 'base64');
  const repoRoot = path.resolve(path.dirname(WEB_HOST_PATH), '..', '..', '..', '..');
  const aduDir = path.join(repoRoot, 'examples', 'architecture', 'pacific-adu', 'sheets');
  const aduManifest = JSON.parse(fs.readFileSync(path.join(aduDir, 'manifest.json'), 'utf8'));
  const skillRaw = fs.readFileSync(path.join(repoRoot, 'skills', 'three-live-architecture', 'SKILL.md'), 'utf8');
  assert.ok(skillRaw.length > 5000, 'SKILL.md should exceed ai-image.ts 2000-char limit');

  const geminiCalls = [];
  const geminiReplies = [
    '```js\nBROKEN_SYNTAX(\n```',
    '```js\nconst wall = new THREE.Mesh(); scene.add(wall);\n```',
    'NO_CHANGES',
  ];
  const prevFileReader = globalThis.FileReader;
  globalThis.FileReader = class MockFileReader {
    readAsDataURL(blob) {
      Promise.resolve()
        .then(() => {
          if (!blob || typeof blob.arrayBuffer !== 'function') {
            throw new TypeError('Expected Blob in MockFileReader');
          }
          return blob.arrayBuffer();
        })
        .then((ab) => {
          const b64 = Buffer.from(ab).toString('base64');
          const mt = (blob && blob.type) || 'application/octet-stream';
          this.result = `data:${mt};base64,${b64}`;
          if (this.onload) this.onload();
        })
        .catch((err) => {
          this.error = err;
          if (this.onerror) this.onerror(err);
        });
    }
  };
  const h = await createWebHostHarness({
    fetchWrapper: async (url, init) => {
      const u = String(url);
      if (u.endsWith('/samples/pacific-adu/manifest.json')) {
        return {ok: true, status: 200, json: async () => aduManifest};
      }
      if (u.includes('/samples/pacific-adu/')) {
        const fname = decodeURIComponent(u.split('/').pop());
        const buf = fs.readFileSync(path.join(aduDir, fname));
        return {ok: true, status: 200, blob: async () => new Blob([buf], {type: 'image/png'})};
      }
      if (u.endsWith('/skills/three-live-architecture.md')) {
        return {ok: true, status: 200, text: async () => skillRaw};
      }
      if (u.includes(':generateContent')) {
        const body = JSON.parse(String(init.body || '{}'));
        geminiCalls.push({url: u, headers: init.headers, body});
        const next = geminiReplies.shift() || 'NO_CHANGES';
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({candidates: [{content: {parts: [{text: next}]}}]}),
        };
      }
      if (u.endsWith('/scenes/manifest.json')) {
        return {ok: true, status: 200, json: async () => []};
      }
      return {ok: false, status: 404, text: async () => '', json: async () => ({})};
    },
  });
  try {
    h.state.set('backendMode', 'direct');
    h.state.set('directProvider', 'gemini');
    h.state.set('directApiKey', 'test-gemini-key');
    await h.hosts['studio.saveDirectSettings'].run({});

    // 1. Sample ADU loader loads 5 PNG sheets, flips to architecture, sets prompt, deduplicates on second click
    h.hosts['studio.openCreateDialog'].run({args: {intent: 'create', tab: 'media'}});
    await h.hosts['studio.loadSampleAduDrawings'].run({});
    assert.equal(h.state.get('createMediaFiles').length, 5, 'loads all 5 Pacific ADU sheets');
    assert.equal(h.state.get('createMediaWorkflow'), 'architecture', 'auto-selects architecture workflow');
    assert.ok(String(h.state.get('createMediaPrompt')).includes('Pacific ADU'));
    assert.equal(h.state.get('createMediaCanSubmit'), true);
    assert.equal(h.state.get('createMediaSampleBusy'), false);
    await h.hosts['studio.loadSampleAduDrawings'].run({});
    assert.equal(h.state.get('createMediaFiles').length, 5, 're-clicking sample ADU replaces rather than duplicates');

    // 2. Submit Architecture 5-sheet build -> full SKILL.md injected, compile repair runs, visual pass runs and stops on NO_CHANGES
    const viewer = globalThis.document.querySelector('three-live');
    let execCount = 0;
    const origExec = viewer.executeScript.bind(viewer);
    viewer.executeScript = async (code) => {
      execCount++;
      if (String(code).includes('BROKEN_SYNTAX')) throw new Error('SyntaxError: unexpected token');
      return origExec(code);
    };
    viewer.toDataURL = () => 'data:image/png;base64,' + pngB64;

    await h.hosts['studio.submitCreateFromMedia'].run({});
    assert.equal(h.state.get('isEditing'), false);
    assert.equal(h.state.get('editError'), '', `unexpected editError: ${h.state.get('editError')}`);
    assert.equal(h.state.get('hasModel'), true);
    assert.equal(h.state.get('entryFile'), 'pacific_adu.js');
    assert.equal(execCount, 2, 'initial broken compile + 1 repaired compile');
    assert.equal(geminiCalls.length, 3, 'initial generate + 1 repair + 1 visual pass (NO_CHANGES)');
    const sysText = geminiCalls[0].body.systemInstruction.parts[0].text;
    assert.ok(sysText.length > 5000, 'full SKILL.md injected without 2000-char truncation');
    assert.ok(!sysText.startsWith('---'), 'YAML frontmatter stripped from SKILL.md');
    assert.equal(
      geminiCalls[0].body.contents[0].parts.filter((p) => p.inlineData && p.inlineData.mimeType === 'image/png').length,
      5,
      'all 5 PNG sheets sent inline to Gemini',
    );
    assert.equal(
      geminiCalls[2].body.contents[0].parts.filter((p) => p.inlineData).length,
      6,
      'visual pass sends 5 reference sheets + 1 rendered viewport PNG',
    );

    // 3. Single-image general mode runs unified multi-pass direct_media.mjs with visual refinement
    geminiCalls.length = 0;
    geminiReplies.push(
      '```js\nscene.add(new THREE.Mesh());\n```',
      'NO_CHANGES',
    );
    h.hosts['studio.openCreateDialog'].run({args: {intent: 'create', tab: 'media'}});
    const origPicker = globalThis.window.Aether.device.showFilePicker;
    globalThis.window.Aether.device.showFilePicker = async () => ({
      status: 'picked',
      files: [{name: 'chair.png', file: new File([pngBuf], 'chair.png', {type: 'image/png'})}],
    });
    try {
      await h.hosts['studio.pickCreateFiles'].run({args: {kind: 'media'}});
    } finally {
      globalThis.window.Aether.device.showFilePicker = origPicker;
    }
    await h.hosts['studio.submitCreateFromMedia'].run({args: {prompt: 'Modern oak chair'}});
    assert.equal(geminiCalls.length, 2, 'single-image general mode runs generate + visual refinement pass');
    assert.ok(
      geminiCalls[0].body.contents[0].parts.some((p) => p.inlineData && p.inlineData.mimeType === 'image/png'),
      'single-image build sends PNG inlineData via bodyBlobSubstitutions',
    );
  } finally {
    if (prevFileReader === undefined) delete globalThis.FileReader;
    else globalThis.FileReader = prevFileReader;
    h.cleanup();
  }
});

test('PR 3 audit regressions: blob picker, scene replacement, providers, cancellation, and rollbacks', async () => {
  const pngB64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const pngBuf = Buffer.from(pngB64, 'base64');
  const pdfBuf = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF\n', 'utf8');
  const repoRoot = path.resolve(path.dirname(WEB_HOST_PATH), '..', '..', '..', '..');
  const skillRaw = fs.readFileSync(path.join(repoRoot, 'skills', 'three-live-architecture', 'SKILL.md'), 'utf8');

  const blobStore = new Map();
  const revokedUrls = [];
  const origRevoke = URL.revokeObjectURL;
  URL.revokeObjectURL = (u) => {
    revokedUrls.push(String(u));
    blobStore.delete(String(u));
  };

  const prevFileReader = globalThis.FileReader;
  globalThis.FileReader = class StrictMockFileReader {
    readAsDataURL(blob) {
      Promise.resolve()
        .then(() => {
          if (!blob || typeof blob.arrayBuffer !== 'function') throw new TypeError('Invalid blob');
          return blob.arrayBuffer();
        })
        .then((ab) => {
          const b64 = Buffer.from(ab).toString('base64');
          const mt = (blob && blob.type) || 'application/octet-stream';
          this.result = `data:${mt};base64,${b64}`;
          if (this.onload) this.onload();
        })
        .catch((err) => {
          this.error = err;
          if (this.onerror) this.onerror(err);
        });
    }
  };

  let nextLlmHandler = null;
  const h = await createWebHostHarness({
    fetchWrapper: async (url, init) => {
      const u = String(url);
      if (u.startsWith('blob:')) {
        const b = blobStore.get(u);
        if (!b) return {ok: false, status: 404, blob: async () => new Blob([])};
        return {ok: true, status: 200, blob: async () => b};
      }
      if (u.endsWith('/skills/three-live-architecture.md')) {
        return {ok: true, status: 200, text: async () => skillRaw};
      }
      if (u.endsWith('/scenes/manifest.json')) {
        return {ok: true, status: 200, json: async () => []};
      }
      if (nextLlmHandler) return nextLlmHandler(u, init);
      return {ok: false, status: 404, text: async () => '', json: async () => ({})};
    },
  });

  const viewer = globalThis.document.querySelector('three-live');
  viewer.toDataURL = () => 'data:image/png;base64,' + pngB64;

  const pickFiles = async (files) => {
    const orig = globalThis.window.Aether.device.showFilePicker;
    globalThis.window.Aether.device.showFilePicker = async () => ({status: 'picked', files});
    try {
      await h.hosts['studio.pickCreateFiles'].run({args: {kind: 'media'}});
    } finally {
      globalThis.window.Aether.device.showFilePicker = orig;
    }
  };

  const setProvider = async (provider, model, endpoint = '') => {
    h.state.set('backendMode', 'direct');
    h.state.set('directProvider', provider);
    h.state.set('directApiKey', 'test-key');
    h.state.set('directModel', model);
    h.state.set('directEndpoint', endpoint);
    await h.hosts['studio.saveDirectSettings'].run({});
  };

  try {
    await setProvider('gemini', 'gemini-2.5-pro');

    // 1. BlobHandle duplicate replacement releases prior blob + scene reset & layer/bookmark preservation
    const mockBlobs = globalThis.window.Aether.blobs;
    blobStore.set('blob:http://127.0.0.1:4310/v1', new Blob([pngBuf], {type: 'image/png'}));
    blobStore.set('blob:http://127.0.0.1:4310/v2', new Blob([pngBuf], {type: 'image/png'}));
    h.hosts['studio.openCreateDialog'].run({args: {intent: 'create', tab: 'media'}});
    await pickFiles([{name: 'lamp.png', uri: 'blob:http://127.0.0.1:4310/v1'}]);
    const releasedBeforeDup = mockBlobs.released.size;
    await pickFiles([{name: 'lamp.png', uri: 'blob:http://127.0.0.1:4310/v2'}]);
    assert.ok(mockBlobs.released.size > releasedBeforeDup, 'replaced duplicate BlobHandle released');

    // Pre-populate an existing scene to verify scenesrc/code clear before compile & layer/bookmark preservation
    viewer.setAttribute('scenesrc', 'blob:http://127.0.0.1:4310/old-scene');
    viewer.setAttribute('code', 'old()');
    h.state.set('modelUrl', 'blob:http://127.0.0.1:4310/old-scene');
    h.state.set('inlineCode', 'old()');
    h.state.set('hasModel', true);
    h.state.set('entryFile', 'old.js');
    h.state.set('layerNames', ['OldLayer']);
    h.state.set('bookmarkNames', ['OldView']);

    let receivedInlineB64 = '';
    let attrsDuringCompile = null;
    let lampTurn = 0;
    const origLampExec = viewer.executeScript.bind(viewer);
    viewer.executeScript = async (code) => {
      attrsDuringCompile = {
        hasSceneSrc: viewer.hasAttribute('scenesrc'),
        hasCode: viewer.hasAttribute('code'),
        modelUrl: h.state.get('modelUrl'),
        inlineCode: h.state.get('inlineCode'),
      };
      await origLampExec(code);
      await h.hosts['studio.onSceneLoaded'].run({
        args: {
          layerNamesJson: JSON.stringify(['Shade', 'Base']),
          bookmarkNamesJson: JSON.stringify(['Front', 'Detail']),
        },
      });
    };
    nextLlmHandler = async (_u, init) => {
      lampTurn += 1;
      const body = JSON.parse(String(init.body || '{}'));
      if (lampTurn === 1) {
        const part = body.contents[0].parts.find((p) => p.inlineData);
        receivedInlineB64 = (part && part.inlineData && part.inlineData.data) || '';
        return {ok: true, status: 200, text: async () => JSON.stringify({candidates: [{content: {parts: [{text: '```js\nscene.add(new THREE.Mesh());\n```'}]}}]})};
      }
      return {ok: true, status: 200, text: async () => JSON.stringify({candidates: [{content: {parts: [{text: 'NO_CHANGES'}]}}]})};
    };
    const releasedBeforeSubmit = mockBlobs.released.size;
    try {
      await h.hosts['studio.submitCreateFromMedia'].run({args: {prompt: 'Desk lamp'}});
    } finally {
      viewer.executeScript = origLampExec;
      nextLlmHandler = null;
    }
    assert.ok(receivedInlineB64.includes(pngB64.slice(0, 16)), 'inlineData carries real PNG bytes');
    assert.ok(mockBlobs.released.size > releasedBeforeSubmit, 'submitted BlobHandle released after build');
    assert.deepEqual(attrsDuringCompile, {hasSceneSrc: false, hasCode: false, modelUrl: '', inlineCode: ''});
    assert.equal(h.state.get('modelUrl'), '', 'modelUrl stays cleared after finalize');
    assert.equal(h.state.get('inlineCode'), '', 'inlineCode stays cleared after finalize');
    assert.deepEqual(h.state.get('layerNames'), ['Shade', 'Base'], 'onSceneLoaded layers preserved');
    assert.deepEqual(h.state.get('bookmarkNames'), ['Front', 'Detail'], 'onSceneLoaded bookmarks preserved');

    // 2. closeCreateDialog releases queued BlobHandles and resets media workflow/prompt/canSubmit
    blobStore.set('blob:http://127.0.0.1:4310/temp', new Blob([pngBuf], {type: 'image/png'}));
    h.hosts['studio.openCreateDialog'].run({args: {intent: 'create', tab: 'media'}});
    await pickFiles([{name: 'temp.png', uri: 'blob:http://127.0.0.1:4310/temp'}]);
    const releasedBeforeClose = mockBlobs.released.size;
    h.hosts['studio.setCreateMediaWorkflow'].run({args: {workflow: 'architecture'}});
    h.state.set('createMediaPrompt', 'Temporary prompt');
    await h.hosts['studio.closeCreateDialog'].run({});
    assert.ok(mockBlobs.released.size > releasedBeforeClose, 'closeCreateDialog releases BlobHandle');
    assert.deepEqual(h.state.get('createMediaFiles'), []);
    assert.equal(h.state.get('createMediaWorkflow'), 'general');
    assert.equal(h.state.get('createMediaPrompt'), '');
    assert.equal(h.state.get('createMediaCanSubmit'), false);

    // 3. 0-byte and > 20 MB rejection
    blobStore.set('blob:http://127.0.0.1:4310/empty', new Blob([], {type: 'image/png'}));
    h.hosts['studio.openCreateDialog'].run({args: {intent: 'create', tab: 'media'}});
    await pickFiles([{name: 'empty.png', uri: 'blob:http://127.0.0.1:4310/empty'}]);
    await h.hosts['studio.submitCreateFromMedia'].run({});
    assert.equal(h.state.get('createMediaBusy'), false);
    assert.match(String(h.state.get('createError')), /empty/i);
    await h.hosts['studio.closeCreateDialog'].run({});

    // 3b. Known-size > 20 MB blocks submit via createMediaMode === 'direct-limit'
    const fakeHuge = {size: 21 * 1024 * 1024, type: 'application/pdf', arrayBuffer: async () => new ArrayBuffer(0)};
    h.hosts['studio.openCreateDialog'].run({args: {intent: 'create', tab: 'media'}});
    await pickFiles([{name: 'huge.pdf', file: fakeHuge}]);
    assert.equal(h.state.get('createMediaMode'), 'direct-limit');
    assert.equal(h.state.get('createMediaCanSubmit'), false);
    assert.match(String(h.state.get('createMediaHint')), /20 MB/i);
    await h.hosts['studio.closeCreateDialog'].run({});

    // 3c. Unknown-size blob: URI > 20 MB rejected during submitCreateFromMedia materialization
    blobStore.set('blob:http://127.0.0.1:4310/huge', {size: 21 * 1024 * 1024, type: 'application/pdf'});
    h.hosts['studio.openCreateDialog'].run({args: {intent: 'create', tab: 'media'}});
    await pickFiles([{name: 'huge_uri.pdf', uri: 'blob:http://127.0.0.1:4310/huge'}]);
    assert.equal(h.state.get('createMediaCanSubmit'), true);
    await h.hosts['studio.submitCreateFromMedia'].run({});
    assert.equal(h.state.get('createMediaBusy'), false);
    assert.match(String(h.state.get('createError')), /20 MB/i);
    h.hosts['studio.closeCreateDialog'].run({});

    // 4. Anthropic max_tokens tiers + native document PDF block + DEFAULT_ARCH_PROMPT (no Pacific ADU leak)
    const anthBodies = [];
    for (const [model, expectedMax] of [
      ['claude-3-haiku-20240307', 4096],
      ['claude-3-5-sonnet-20241022', 8192],
      ['claude-sonnet-4-5', 12000],
    ]) {
      await setProvider('anthropic', model);
      let callIdx = 0;
      nextLlmHandler = async (_u, init) => {
        const body = JSON.parse(String(init.body || '{}'));
        if (callIdx === 0) anthBodies.push({model, body});
        callIdx++;
        const text = callIdx === 1 ? '```js\nscene.add(new THREE.Group());\n```' : 'NO_CHANGES';
        return {ok: true, status: 200, text: async () => JSON.stringify({content: [{type: 'text', text}]})};
      };
      h.hosts['studio.openCreateDialog'].run({args: {intent: 'create', tab: 'media'}});
      h.hosts['studio.setCreateMediaWorkflow'].run({args: {workflow: 'architecture'}});
      await pickFiles([{name: 'custom_plan.pdf', file: new File([pdfBuf], 'custom_plan.pdf', {type: 'application/pdf'})}]);
      await h.hosts['studio.submitCreateFromMedia'].run({});
      assert.equal(h.state.get('editError'), '', `unexpected editError for ${model}: ${h.state.get('editError')}`);
      const recorded = anthBodies.at(-1).body;
      assert.equal(recorded.max_tokens, expectedMax, `max_tokens for ${model}`);
      const docPart = recorded.messages[0].content.find((c) => c.type === 'document');
      assert.ok(docPart && docPart.source.media_type === 'application/pdf', 'Anthropic sends native PDF document block');
      const textPart = recorded.messages[0].content.find((c) => c.type === 'text');
      assert.ok(!textPart.text.includes('Pacific ADU'), 'custom architecture upload does not leak Pacific ADU prompt');
      assert.equal(h.state.get('entryFile'), 'custom_plan.js');
    }

    // 5. Gemini proxy base-path preservation + part.thought skipped + NO_CHANGES followed by code NOT ignored
    await setProvider('gemini', 'models/gemini-2.5-pro', 'https://proxy.example/gemini-gw/v1beta/openai');
    const seenUrls = [];
    let gStep = 0;
    const origExec = viewer.executeScript.bind(viewer);
    const ranCodes = [];
    viewer.executeScript = async (code) => {
      ranCodes.push(String(code));
      return origExec(code);
    };
    nextLlmHandler = async (u) => {
      seenUrls.push(u);
      gStep++;
      if (gStep === 1) {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              candidates: [
                {
                  content: {
                    parts: [
                      {thought: true, text: '```js\nTHOUGHT_MUST_BE_SKIPPED()\n```'},
                      {text: '```js\nconst v1 = 1; scene.add(new THREE.Group());\n```'},
                    ],
                  },
                  finishReason: 'STOP',
                },
              ],
            }),
        };
      }
      if (gStep === 2) {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              candidates: [{content: {parts: [{text: 'NO_CHANGES\n```js\nconst v2 = 2;\n```'}]}, finishReason: 'STOP'}],
            }),
        };
      }
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({candidates: [{content: {parts: [{text: 'NO_CHANGES'}]}, finishReason: 'STOP'}]}),
      };
    };
    h.hosts['studio.openCreateDialog'].run({args: {intent: 'create', tab: 'media'}});
    await pickFiles([{name: 'plan.pdf', file: new File([pdfBuf], 'plan.pdf', {type: 'application/pdf'})}]);
    await h.hosts['studio.submitCreateFromMedia'].run({args: {prompt: 'Build massing'}});
    assert.equal(h.state.get('editError'), '');
    assert.equal(seenUrls[0], 'https://proxy.example/gemini-gw/v1beta/models/gemini-2.5-pro:generateContent');
    assert.ok(!ranCodes.some((c) => c.includes('THOUGHT_MUST_BE_SKIPPED')), 'Gemini thought part ignored');
    assert.ok(ranCodes.some((c) => c.includes('const v2 = 2')), 'NO_CHANGES with trailing code is applied, not skipped');

    // 6. Gemini blockReason / SAFETY / empty-MAX_TOKENS surface errors cleanly; partial unclosed fence extracts
    for (const [payload, pat] of [
      [{promptFeedback: {blockReason: 'SAFETY'}}, /SAFETY|block/i],
      [{candidates: [{finishReason: 'SAFETY', content: {parts: []}}]}, /SAFETY/i],
      [{candidates: [{finishReason: 'MAX_TOKENS', content: {parts: [{thought: true, text: 'thinking...'}]}}]}, /token limit|MAX_TOKENS/i],
    ]) {
      nextLlmHandler = async () => ({ok: true, status: 200, text: async () => JSON.stringify(payload)});
      h.hosts['studio.openCreateDialog'].run({args: {intent: 'create', tab: 'media'}});
      await pickFiles([{name: 'plan.pdf', file: new File([pdfBuf], 'plan.pdf', {type: 'application/pdf'})}]);
      await h.hosts['studio.submitCreateFromMedia'].run({args: {prompt: 'Test'}});
      assert.match(String(h.state.get('editError')), pat, `expected error matching ${pat}, got ${h.state.get('editError')}`);
      assert.equal(h.state.get('isEditing'), false);
    }
    const unclosedCodes = [];
    viewer.executeScript = async (code) => {
      unclosedCodes.push(String(code));
      return origExec(code);
    };
    let uStep = 0;
    nextLlmHandler = async () => ({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          candidates: [
            {
              finishReason: ++uStep === 1 ? 'MAX_TOKENS' : 'STOP',
              content: {parts: [{text: uStep === 1 ? '```js\nconst partial = 1;' : 'NO_CHANGES'}]},
            },
          ],
        }),
    });
    h.hosts['studio.openCreateDialog'].run({args: {intent: 'create', tab: 'media'}});
    await pickFiles([{name: 'plan.pdf', file: new File([pdfBuf], 'plan.pdf', {type: 'application/pdf'})}]);
    await h.hosts['studio.submitCreateFromMedia'].run({args: {prompt: 'Partial fence'}});
    assert.equal(h.state.get('editError'), '');
    assert.ok(unclosedCodes.some((c) => c.includes('const partial = 1;')), 'unclosed leading fence extracted cleanly');

    // 7. Compile-repair exhaustion restores prevSnap
    h.state.set('hasModel', true);
    h.state.set('entryFile', 'keep_me.js');
    h.state.set('layerNames', ['PreservedLayer']);
    viewer.executeScript = async () => {
      throw new Error('SyntaxError: boom');
    };
    nextLlmHandler = async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({candidates: [{content: {parts: [{text: '```js\nbad(;\n```'}]}, finishReason: 'STOP'}]}),
    });
    h.hosts['studio.openCreateDialog'].run({args: {intent: 'create', tab: 'media'}});
    await pickFiles([{name: 'plan.pdf', file: new File([pdfBuf], 'plan.pdf', {type: 'application/pdf'})}]);
    await h.hosts['studio.submitCreateFromMedia'].run({args: {prompt: 'Broken'}});
    assert.match(String(h.state.get('editError')), /failed to compile/i);
    assert.equal(h.state.get('entryFile'), 'keep_me.js', 'prevSnap entryFile restored on compile-repair exhaustion');
    assert.deepEqual(h.state.get('layerNames'), ['PreservedLayer'], 'prevSnap layerNames restored');

    // 8. Visual-pass compile failure + failed visual repair rolls back by re-executing bestCode
    const vpCodes = [];
    viewer.executeScript = async (code) => {
      const s = String(code);
      vpCodes.push(s);
      if (s.includes('BROKEN_VIS')) throw new Error('ReferenceError: BROKEN_VIS');
      return origExec(s);
    };
    const vpReplies = [
      '```js\nconst best = "good";\n```',
      '```js\nBROKEN_VIS_1()\n```',
      '```js\nBROKEN_VIS_2()\n```',
    ];
    nextLlmHandler = async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({candidates: [{content: {parts: [{text: vpReplies.shift() || 'NO_CHANGES'}]}}]}),
    });
    h.hosts['studio.openCreateDialog'].run({args: {intent: 'create', tab: 'media'}});
    await pickFiles([{name: 'plan.pdf', file: new File([pdfBuf], 'plan.pdf', {type: 'application/pdf'})}]);
    await h.hosts['studio.submitCreateFromMedia'].run({args: {prompt: 'Visual rollback'}});
    assert.equal(h.state.get('editError'), '');
    assert.ok(vpCodes.at(-1).includes('const best = "good"'), 'rolled back to bestCode after failed visual pass');

    // 9. Cancellation via closeProject mid-compile resets isEditing and does NOT resurrect prevSnap
    h.state.set('hasModel', true);
    h.state.set('entryFile', 'before_close.js');
    viewer.clearScene = () => {};
    let releaseCompile = null;
    let compileStarted = null;
    const compileStartedP = new Promise((r) => {
      compileStarted = r;
    });
    viewer.executeScript = () => {
      compileStarted();
      return new Promise((resolve) => {
        releaseCompile = resolve;
      });
    };
    nextLlmHandler = async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({candidates: [{content: {parts: [{text: '```js\nconst slow = 1;\n```'}]}}]}),
    });
    h.hosts['studio.openCreateDialog'].run({args: {intent: 'create', tab: 'media'}});
    await pickFiles([{name: 'plan.pdf', file: new File([pdfBuf], 'plan.pdf', {type: 'application/pdf'})}]);
    const buildP = h.hosts['studio.submitCreateFromMedia'].run({args: {prompt: 'Slow build'}});
    await compileStartedP;
    await h.hosts['studio.closeProject'].run({});
    assert.equal(h.state.get('isEditing'), false, 'closeProject resets isEditing');
    assert.equal(h.state.get('hasModel'), false, 'closeProject clears hasModel');
    releaseCompile();
    await buildP;
    assert.equal(h.state.get('hasModel'), false, 'cancelled build must NOT resurrect prevSnap after closeProject');
    assert.equal(h.state.get('isEditing'), false);

    // 10. Cross-platform parity & build.sh iOS staging-order static guardrails (shared in src/lib/ since S5b)
    const androidSrc = readHostByPath(ANDROID_HOST_PATH);
    const iosSrc = readHostByPath(IOS_HOST_PATH);
    const libDir = path.join(STUDIO_ROOT, 'src', 'lib');
    const libBundle = ['direct_edit.mjs', 'llm_prompts.mjs', 'edit_dispatch.mjs', 'create_files.mjs', 'llm_providers.mjs']
      .map((f) => fs.readFileSync(path.join(libDir, f), 'utf8'))
      .join('\n');
    const buildSh = fs.readFileSync(path.join(STUDIO_ROOT, 'build.sh'), 'utf8');
    assert.match(libBundle, /cancelDirectMediaBuild/, 'shared lib defines/calls cancelDirectMediaBuild');
    assert.match(libBundle, /resolveAnthropicMaxTokens/, 'shared lib enforces Anthropic max_tokens tiers');
    assert.match(libBundle, /beginSceneCompileWait/, 'shared lib manages scene compile waiters');
    assert.match(libBundle, /loadSampleAduDrawings/, 'shared lib implements loadSampleAduDrawings');
    assert.match(libBundle, /resolveGeminiModelEndpoint/, 'shared lib resolves Gemini model endpoints safely');
    for (const [label, src] of [
      ['android.kt', androidSrc],
      ['ios.swift', iosSrc],
    ]) {
      assert.match(src, /"readAsset"/, `${label} serves bundled readAsset samples/skills`);
      assert.match(src, /"executeScript"/, `${label} implements executeScript openScene op`);
      assert.doesNotMatch(src, /studio\.loadSampleAduDrawings/, `${label} no longer duplicates studio.loadSampleAduDrawings`);
    }
    const iosSampleIdx = buildSh.indexOf('Resources/samples/pacific-adu');
    const iosSkillIdx = buildSh.indexOf('Resources/skills');
    const scaffolderIdx = buildSh.indexOf('python3 "$AETHERUX_DIR/tools/scaffolder.py"');
    assert.ok(iosSampleIdx > 0 && iosSkillIdx > 0 && scaffolderIdx > 0, 'build.sh stages iOS samples/skills & calls scaffolder.py');
    assert.ok(iosSampleIdx < scaffolderIdx && iosSkillIdx < scaffolderIdx, 'iOS samples/skills staged BEFORE scaffolder.py');
  } finally {
    URL.revokeObjectURL = origRevoke;
    if (prevFileReader === undefined) delete globalThis.FileReader;
    else globalThis.FileReader = prevFileReader;
    h.cleanup();
  }
});

test('Studio Create Prompt tab: text-to-3D from zero state (Direct API, Architecture skill, Bridge, rollback, 3-platform parity)', async () => {
  // 1. index.tsx renders Prompt tab, workflow toggle, starter chips, and Create tile routes to prompt tab
  const indexSrc = readStudioJsx(STUDIO_ROOT);
  for (const token of [
    'studio_create_tab_prompt',
    'studio_create_prompt_input',
    'studio_create_prompt_workflow_general',
    'studio_create_prompt_workflow_arch',
    'studio_create_prompt_chip_table',
    'studio_create_prompt_chip_lantern',
    'studio_create_prompt_chip_adu',
    'studio_create_prompt_connect_ai_btn',
    'studio_create_prompt_submit_btn',
    'applyCreatePromptWorkflow',
    'onSubmitCreateFromPrompt',
  ]) {
    assert.ok(indexSrc.includes(token), `index.tsx missing ${token}`);
  }
  assert.match(
    indexSrc,
    /id="studio_create_tile"[\s\S]{0,400}onOpenCreateDialog\(\{intent:\s*'create',\s*tab:\s*'prompt'\}\)/,
    'zero-state Create tile should open Create dialog on Prompt tab',
  );

  // 2. Web host: offline gating, AI settings auto-close, Direct API text-to-3D with compile repair + visual refinement,
  //    Architecture skill injection, rollback on compile failure, and Bridge routing
  const archSkillPath = path.resolve(STUDIO_ROOT, '..', '..', 'skills', 'three-live-architecture', 'SKILL.md');
  const archSkillText = fs.readFileSync(archSkillPath, 'utf8');
  const llmRequests = [];
  const bridgeEdits = [];
  let nextLlmHandler = null;
  const winListeners = [];

  const h = await createWebHostHarness({
    fetchWrapper: async (url, init) => {
      const u = String(url);
      if (u.includes('skills/three-live-architecture.md')) {
        return {ok: true, status: 200, text: async () => archSkillText};
      }
      if (u.includes('generativelanguage.googleapis.com')) {
        const body = JSON.parse(String(init.body || '{}'));
        llmRequests.push(body);
        if (nextLlmHandler) return await nextLlmHandler(body, llmRequests.length);
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({candidates: [{content: {parts: [{text: '```js\nconst m = 1;\n```'}]}}]}),
        };
      }
      if (u.endsWith('/edit') && init && init.method === 'POST') {
        const body = JSON.parse(String(init.body || '{}'));
        bridgeEdits.push(body);
        return {
          ok: true,
          status: 200,
          json: async () => ({streamUrl: '/events/test-run'}),
        };
      }
      return {ok: false, status: 404, text: async () => '', json: async () => ({})};
    },
  });

  const origWinAdd = globalThis.window.addEventListener;
  globalThis.window.addEventListener = (type, fn, opts) => {
    const capture = Boolean(typeof opts === 'object' ? opts?.capture : opts);
    winListeners.push({type, fn, capture});
    if (origWinAdd) origWinAdd.call(globalThis.window, type, fn, opts);
  };
  const viewer = globalThis.document.querySelector('three-live');
  const executedCodes = [];
  let failNextExecute = false;
  viewer.executeScript = async (code) => {
    const s = String(code);
    executedCodes.push(s);
    if (failNextExecute) {
      failNextExecute = false;
      throw new Error('SyntaxError: unexpected token');
    }
    return {ok: true};
  };
  viewer.toDataURL = () => 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  viewer.shadowRoot = null;

  try {
    await h.hosts['studio.init'].run({});
    h.state.set('hasModel', false);
    h.state.set('backendMode', 'offline');

    // Offline state blocks submit and surfaces clear error; Connect AI opens modal with create-prompt context
    h.hosts['studio.openCreateDialog'].run({args: {intent: 'create', tab: 'prompt'}});
    assert.equal(h.state.get('createModalOpen'), true);
    assert.equal(h.state.get('createTab'), 'prompt');
    assert.equal(h.state.get('createPromptMode'), 'offline');
    assert.equal(h.state.get('createPromptCanSubmit'), false);

    await h.hosts['studio.submitCreateFromPrompt'].run({args: {prompt: '   '}});
    assert.match(String(h.state.get('createError')), /Describe the 3D scene/i);

    await h.hosts['studio.submitCreateFromPrompt'].run({args: {prompt: 'A brass desk lamp'}});
    assert.match(String(h.state.get('createError')), /Direct API key or connect a local Bridge/i);

    for (const [k, v] of Object.entries(computeCreateAiSettingsState('', 'create-prompt', true))) {
      h.state.set(k, v);
    }
    assert.equal(h.state.get('backendModalOpen'), true);
    assert.equal(h.state.get('backendModalContext'), 'create-prompt');

    // Saving Direct API settings auto-closes AI modal and enables Prompt tab
    h.state.set('directProvider', 'gemini');
    h.state.set('directApiKey', 'test-gemini-key');
    await h.hosts['studio.saveDirectSettings'].run({});
    assert.equal(h.state.get('backendModalOpen'), false, 'saving Direct settings auto-closes modal for create-prompt');
    assert.equal(h.state.get('createPromptMode'), 'direct-ok');
    assert.equal(h.state.get('createPromptCanSubmit'), true);

    // Direct API text-to-3D from zero state: turn 1 text-only -> compile error -> repair -> visual check -> NO_CHANGES
    llmRequests.length = 0;
    executedCodes.length = 0;
    failNextExecute = true;
    const replies = [
      '```js\nconst broken = (;\n```',
      '```js\nconst lamp = new THREE.Group(); scene.add(lamp);\n```',
      'NO_CHANGES',
    ];
    nextLlmHandler = async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({candidates: [{content: {parts: [{text: replies.shift() || 'NO_CHANGES'}]}}]}),
    });

    await h.hosts['studio.submitCreateFromPrompt'].run({args: {prompt: 'A mid-century walnut coffee table'}});
    assert.equal(h.state.get('createModalOpen'), false);
    assert.equal(h.state.get('drawerOpen'), true);
    assert.equal(h.state.get('activeTab'), 'edit');
    assert.equal(h.state.get('isEditing'), false);
    assert.equal(h.state.get('editError'), '');
    assert.equal(h.state.get('hasModel'), true);
    assert.equal(h.state.get('entryFile'), 'mid_century_walnut_coffee.js');
    assert.equal(llmRequests.length, 3, 'initial + repair + visual check');
    const firstTurnParts = llmRequests[0].contents[0].parts;
    assert.equal(firstTurnParts.some((p) => p.inlineData), false, 'initial prompt turn must be text-only (no inlineData)');
    assert.match(firstTurnParts[0].text, /walnut coffee table/i);
    assert.equal(
      llmRequests[2].contents[0].parts.some((p) => p.inlineData && p.inlineData.mimeType === 'image/png'),
      true,
      'visual pass sends viewport PNG screenshot',
    );
    assert.match(
      llmRequests[2].contents[0].parts.find((p) => p.text).text,
      /Requested scene:\nA mid-century walnut coffee table/,
    );

    // Architecture workflow injects three-live-architecture skill into system prompt
    llmRequests.length = 0;
    const archReplies = ['```js\nconst adu = new THREE.Group(); scene.add(adu);\n```', 'NO_CHANGES'];
    nextLlmHandler = async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({candidates: [{content: {parts: [{text: archReplies.shift() || 'NO_CHANGES'}]}}]}),
    });
    h.hosts['studio.openCreateDialog'].run({args: {intent: 'create', tab: 'prompt'}});
    h.hosts['studio.setCreatePromptWorkflow'].run({args: {workflow: 'architecture'}});
    assert.equal(h.state.get('createPromptWorkflow'), 'architecture');
    await h.hosts['studio.submitCreateFromPrompt'].run({args: {prompt: 'Modern 8m x 5m cedar ADU'}});
    const sysText = llmRequests[0].systemInstruction.parts[0].text;
    assert.ok(sysText.length > 2000, 'Architecture workflow must inject three-live-architecture skill');
    assert.equal(h.state.get('editError'), '');

    // Compile failure rollback restores zero-state snapshot (hasModel === false)
    await h.hosts['studio.closeProject'].run({});
    assert.equal(h.state.get('hasModel'), false);
    const origExec = viewer.executeScript;
    viewer.executeScript = async () => {
      throw new Error('ReferenceError: badVar');
    };
    nextLlmHandler = async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({candidates: [{content: {parts: [{text: '```js\nbadVar();\n```'}]}}]}),
    });
    h.hosts['studio.openCreateDialog'].run({args: {intent: 'create', tab: 'prompt'}});
    await h.hosts['studio.submitCreateFromPrompt'].run({args: {prompt: 'Broken prompt test'}});
    assert.equal(h.state.get('hasModel'), false, 'failed prompt build must roll back to zero state');
    assert.match(String(h.state.get('editError')), /failed to compile/i);
    viewer.executeScript = origExec;

    // Cmd/Ctrl+Enter inside #studio_create_prompt_input triggers submitCreateFromPrompt
    const keydownHandler = winListeners.find((l) => l.type === 'keydown')?.fn;
    assert.ok(keydownHandler);
    h.hosts['studio.openCreateDialog'].run({args: {intent: 'create', tab: 'prompt'}});
    h.state.set('backendMode', 'bridge');
    h.state.set('bridgeConnected', true);
    h.state.set('bridgeUrl', 'http://127.0.0.1:4310');
    h.state.set('bridgeAgent', 'claude-code');
    h.hosts['studio.setCreatePromptWorkflow'].run({args: {workflow: 'architecture'}});
    assert.equal(h.state.get('createPromptMode'), 'bridge');
    assert.equal(h.state.get('createPromptCanSubmit'), true);

    keydownHandler({
      key: 'Enter',
      metaKey: true,
      preventDefault() {},
      target: {id: 'studio_create_prompt_input', tagName: 'TEXTAREA', value: 'Glass pavilion on hillside'},
    });
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(bridgeEdits.length, 1, 'Cmd+Enter in prompt textarea submits to Bridge /edit');
    assert.equal(bridgeEdits[0].mode, 'full');
    assert.match(bridgeEdits[0].prompt, /Glass pavilion on hillside/);
    assert.match(bridgeEdits[0].prompt, /three-live-architecture\/SKILL\.md/);
    assert.equal(h.state.get('createModalOpen'), false);
    assert.equal(h.state.get('drawerOpen'), true);

    // 3. Shared controller parity (retired from host files in S5b)
    const promptSharedLib = readSharedLibSource(STUDIO_ROOT);
    for (const token of [
      'export async function submitCreateFromPrompt',
      'isPromptOnly',
      'createPromptMode',
      'createPromptCanSubmit',
      'create-prompt',
    ]) {
      assert.ok(promptSharedLib.includes(token), `shared src/lib/ must implement ${token}`);
    }
    for (const hostPath of [WEB_HOST_PATH, ANDROID_HOST_PATH, IOS_HOST_PATH]) {
      const src = readHostByPath(hostPath);
      assert.ok(!src.includes('studio.submitCreateFromPrompt'), `${path.basename(hostPath)} must not register retired studio.submitCreateFromPrompt`);
    }
  } finally {
    h.cleanup();
  }
});

test('XR tab: QR codes match the reference encoder, and rooms fit models at real size', async () => {
  const staged = stageWebHostModule({studioRoot: STUDIO_ROOT, prefix: 'studio-qr-room-test-'});
  try {
    const {encodeQr} = await import(pathToFileURL(path.join(staged.hostDir, 'web', 'qr.mjs')).href);
    const {planRoom, ROOM} = await import(pathToFileURL(path.join(staged.hostDir, 'web', 'room_preview.mjs')).href);

    // The same reference matrix that checks the Rust encoder.
    const rust = fs.readFileSync(path.join(STUDIO_ROOT, '../../compiler/src/scene_link.rs'), 'utf8');
    const want = [...rust.match(/URL_V1_MASK2[^=]*= \[([\s\S]*?)\];/)[1].matchAll(/"([#.]+)"/g)].map((m) => m[1]);
    assert.equal(want.length, 21);
    assert.deepEqual(encodeQr('https://g.co/x', 2).map((row) => row.map((d) => (d ? '#' : '.')).join('')), want);
    assert.equal(encodeQr('x'.repeat(1150)).length, 129);
    assert.equal(encodeQr('x'.repeat(4000)), null, 'too long for a code');

    const small = planRoom({min: [-0.2, 1, -0.2], max: [0.2, 1.4, 0.2]});
    assert.equal(small.clear, false, 'small models go on the coffee table');
    assert.ok(Math.abs(small.offset[1] + ROOM.table.y - 1) < 1e-9, 'resting on the table top');
    const large = planRoom({min: [-1.7, -0.9, -1.7], max: [1.7, 0.8, 1.7]});
    assert.equal(large.clear, true, 'large models get a cleared floor');
    assert.equal(large.offset[1], -0.9, 'resting on the floor');
    assert.equal(planRoom({min: [0, 0, 0], max: [12, 3, 9]}), null, 'a house does not fit in a room');
    assert.equal(planRoom({min: [0, 0, 0], max: [NaN, 1, 1]}), null);
  } finally {
    staged.cleanup();
  }
});

test('XR tab: "Open on your phone" makes a link a phone can open, or says why not', async () => {
  const h = await createWebHostHarness();
  try {
    const drawn = [];
    globalThis.document.createElement = () => ({
      getContext: () => ({fillRect: (...a) => drawn.push(a)}),
      toDataURL: () => 'data:image/png;base64,QR',
    });
    globalThis.window.location.hostname = '127.0.0.1';
    globalThis.window.location.pathname = '/';
    h.state.set('inlineCode', 'scene.add(new THREE.Mesh());');
    await h.hosts['studio.openOnPhone'].run({args: {}});
    assert.equal(h.state.get('phoneQrOpen'), true);
    assert.equal(h.state.get('phoneQr'), 'data:image/png;base64,QR');
    assert.ok(drawn.length > 200);
    await h.hosts['studio.openOnPhone'].run({args: {}});
    assert.equal(h.state.get('phoneQrOpen'), false, 'a second click hides the code');

    h.state.set('inlineCode', '');
    await h.hosts['studio.openOnPhone'].run({args: {}});
    assert.equal(h.state.get('phoneQr'), '');
    assert.match(h.state.get('phoneQrNote'), /file on your computer/);
  } finally {
    h.cleanup();
  }
});

test('Remote https:// GLB URLs support Open on your phone QR, Share link (?model=&config=), and mobile parity', async () => {
  const remoteGlb = 'https://example.com/models/sample.glb';
  const remoteCfg = 'https://example.com/models/override.studio.json';
  const copied = [];
  const prevNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const prevFetch = globalThis.fetch;
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X)',
      clipboard: {
        writeText: async (text) => {
          copied.push(text);
        },
      },
    },
  });
  globalThis.fetch = async (url) => {
    if (String(url) === remoteCfg) {
      return {
        ok: true,
        status: 200,
        headers: {get: () => null},
        text: async () => JSON.stringify({title: 'Sample Cabin', viewer: {shadowMaps: false}}),
      };
    }
    return {ok: false, status: 404, headers: {get: () => null}, text: async () => ''};
  };
  const h = await createWebHostHarness();
  try {
    const drawn = [];
    globalThis.document.createElement = () => ({
      getContext: () => ({fillRect: (...a) => drawn.push(a)}),
      toDataURL: () => 'data:image/png;base64,QR_REMOTE',
    });
    const search = `?model=${encodeURIComponent(remoteGlb)}&config=${encodeURIComponent(remoteCfg)}`;
    globalThis.window.location.origin = 'https://google.github.io';
    globalThis.window.location.hostname = 'google.github.io';
    globalThis.window.location.pathname = '/three-live/studio/';
    globalThis.window.location.search = search;
    globalThis.window.location.href = `https://google.github.io/three-live/studio/${search}`;
    await h.hosts['studio.init'].run({args: {}});
    await waitFor(() => h.state.get('modelUrl') === remoteGlb && h.state.get('canShareLink') === true);
    assert.equal(h.state.get('canShareLink'), true, 'public https:// GLB enables Share link');

    await h.hosts['studio.openOnPhone'].run({args: {}});
    assert.equal(h.state.get('phoneQrOpen'), true);
    assert.equal(h.state.get('phoneQr'), 'data:image/png;base64,QR_REMOTE');
    assert.match(h.state.get('phoneQrNote'), /Point your phone camera/);
    assert.ok(drawn.length > 200);
    await h.hosts['studio.openOnPhone'].run({args: {}});

    await h.hosts['studio.shareLink'].run({});
    assert.equal(
      copied.at(-1),
      `https://google.github.io/three-live/studio/?model=${encodeURIComponent(remoteGlb)}&config=${encodeURIComponent(remoteCfg)}`,
    );

    // Switching to a local loopback GLB clears activeModelConfigUrl and disables Share link / phone QR.
    await h.hosts['studio.openFromUrl'].run({args: {url: 'http://127.0.0.1:4321/local.glb'}});
    await waitFor(() => h.state.get('modelUrl') === 'http://127.0.0.1:4321/local.glb');
    await h.hosts['studio.onSceneLoaded'].run({args: {}});
    assert.equal(h.state.get('canShareLink'), false, 'loopback GLB cannot be shared to a phone');
    await h.hosts['studio.openOnPhone'].run({args: {}});
    assert.equal(h.state.get('phoneQr'), '');
    assert.match(h.state.get('phoneQrNote'), /file on your computer/);

    // Pasting a Studio ?model=... share URL into Open from URL also opens the remote GLB cleanly.
    const secondGlb = 'https://example.com/models/second.glb';
    await h.hosts['studio.openFromUrl'].run({
      args: {url: `https://google.github.io/three-live/studio/?model=${encodeURIComponent(secondGlb)}`},
    });
    await waitFor(() => h.state.get('modelUrl') === secondGlb);
    assert.equal(h.state.get('canShareLink'), true);
    await h.hosts['studio.shareLink'].run({});
    assert.equal(
      copied.at(-1),
      `https://google.github.io/three-live/studio/?model=${encodeURIComponent(secondGlb)}`,
    );
  } finally {
    globalThis.fetch = prevFetch;
    if (prevNavDesc) Object.defineProperty(globalThis, 'navigator', prevNavDesc);
    h.cleanup();
  }

  const sharedLibSrc = readSharedLibSource(STUDIO_ROOT);
  assert.ok(sharedLibSrc.includes('?model='), 'shared src/lib/ must emit ?model= share links');
  assert.ok(sharedLibSrc.includes('&config='), 'shared src/lib/ must emit &config= share links');
  for (const hostPath of [WEB_HOST_PATH, ANDROID_HOST_PATH, IOS_HOST_PATH]) {
    const src = readHostByPath(hostPath);
    assert.ok(src.includes('isShareableRemoteModelUrl'), `${path.basename(hostPath)} must validate shareable https:// GLB URLs`);
    assert.ok(src.includes('activeModelConfigUrl'), `${path.basename(hostPath)} must track explicit config URLs across share/snapshot`);
    assert.ok(src.includes('shareMeta'), `${path.basename(hostPath)} must expose shareMeta for shared share_link.mjs`);
  }
  for (const nativePath of [ANDROID_HOST_PATH, IOS_HOST_PATH]) {
    const src = readHostByPath(nativePath);
    assert.ok(src.includes('explicitConfig'), `${path.basename(nativePath)} must accept Studio ?model=&config= links in openSceneFromUrl`);
  }
});

test('XR tab: one main button per device, and no controls that do nothing', () => {
  const tsx = readStudioJsx(STUDIO_ROOT);
  for (const gone of ['xrMode', 'xrSimulator', 'sharedRoom']) {
    for (const file of [tsx, readHostByPath(WEB_HOST_PATH), readHostByPath(ANDROID_HOST_PATH), readHostByPath(IOS_HOST_PATH)]) {
      assert.ok(!file.includes(gone), `${gone} was removed from the XR tab`);
    }
  }
  assert.match(tsx, /xrDevice !== 'desktop' && arAvailable/);
  // The native hosts never write `xrDevice`, so its default must be a phone.
  assert.match(tsx, /useState\('phone'\)/);
  const web = readHostByPath(WEB_HOST_PATH);
  const headset = new RegExp(web.match(/isHeadsetUa = \/(.+?)\/i/)[1], 'i');
  assert.ok(headset.test('Mozilla/5.0 (X11; Linux x86_64; Quest 3) OculusBrowser/37.0'));
  assert.ok(!headset.test('Mozilla/5.0 (Linux; Android 16; Pixel 9a) Chrome/143.0 Mobile Safari/537.36'));
  assert.ok(!headset.test('Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) Safari/604.1'));

  const projectTab = readStudioFile('components/ProjectTab.tsx', STUDIO_ROOT);
  const xrTab = readStudioFile('components/XrTab.tsx', STUDIO_ROOT);
  assert.match(projectTab, /Open on your phone/);
  assert.match(projectTab, /studio-qr-img/);
  assert.ok(!xrTab.includes('studio-qr-img'), 'QR image moved to ProjectTab');
  assert.match(xrTab, /Test on a phone/);
  assert.match(xrTab, /Real-world size/);
  assert.match(xrTab, /Allow pinch to scale/);
  assert.match(xrTab, /arPlacement === 'wall'/);
  assert.match(xrTab, /IN XR/);
  assert.match(tsx, /arScale=\{arScale\}/);
  assert.match(tsx, /arPlacement=\{arPlacement\}/);
  for (const hostPath of [WEB_HOST_PATH, ANDROID_HOST_PATH, IOS_HOST_PATH]) {
    assert.ok(readHostByPath(hostPath).includes('xrTraits'), `${path.basename(hostPath)} reports xrTraits`);
  }
});

test('phone AR: Studio draws one AR button clear of the dock, and explains when the browser has no AR', () => {
  const css = fs.readFileSync(path.join(STUDIO_ROOT, 'src', 'styles', 'global.web.css'), 'utf8');
  assert.match(css, /\.studio-viewport \{\s*--ar-button-display: none;/, 'the built-in button sits under the dock');
  const tsx = fs.readFileSync(path.join(STUDIO_ROOT, 'src', 'index.tsx'), 'utf8');
  assert.match(tsx, /arPill && arAvailable && !photoMode && !drawerOpen/);
  const web = readHostByPath(WEB_HOST_PATH);
  assert.match(web, /isSessionSupported\('immersive-ar'\)/);
  assert.match(web, /Google Play Services for AR/);
});

test('native AR: both apps start it from the shared button through arKey', () => {
  for (const p of [ANDROID_HOST_PATH, IOS_HOST_PATH]) {
    const src = readHostByPath(p);
    assert.match(src, /"arPill"(, |: )true/, path.basename(p));
  }
  const tsx = readStudioJsx(STUDIO_ROOT);
  assert.match(tsx, /arKey=\{arKey\}\s+arButton=\{!arPill\}/);
  const boot = fs.readFileSync(path.join(STUDIO_ROOT, 'src', 'lib', 'studio_boot.mjs'), 'utf8');
  assert.equal(boot.match(/write\('arPill'/g).length, 2, 'web and native both show it');
  assert.match(tsx, /onArStatus=\{\(e\) => setArStatus\(e\.status\)\}/);
});

test('phone sheet: nothing that changes shares an id with the desktop drawer', () => {
  const drawer = ['Drawer.tsx', 'EditTab.tsx', 'InspectTab.tsx', 'XrTab.tsx', 'ProjectTab.tsx']
    .map((f) => readStudioFile(`components/${f}`, STUDIO_ROOT))
    .join('\n');
  const ids = [...drawer.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(ids.length > 0, 'drawer components must be scanned for fixed IDs');
  // Always shown, and never restyled by state. Check the built page before adding to this list:
  // the phone's copy must have no `ae-attr:<id>` binding.
  const fixed = ['studio_prompt_input', 'studio_scene_card', 'studio_replace_scene_btn', 'studio_close_project_btn'];
  assert.deepEqual(ids.filter((id) => !fixed.includes(id)), []);
  const web = readHostByPath(WEB_HOST_PATH);
  assert.match(web, /setAttribute\?\.\('touch-action', 'none'\)/, 'vertical drags orbit instead of scrolling');
});

test('Studio Home navigation: context-aware logo, leave confirm, Resume snapshot, beforeunload & landing links', async () => {
  // 1. UI & parity structure checks
  const topHudSrc = readStudioFile('components/TopHud.tsx', STUDIO_ROOT);
  const emptySrc = readStudioFile('components/EmptyGallery.tsx', STUDIO_ROOT);
  const projectTabSrc = readStudioFile('components/ProjectTab.tsx', STUDIO_ROOT);
  assert.match(
    topHudSrc,
    /\{hasModel \? \(\s*<Button\s+id="studio_brand_home_btn"[\s\S]*?onClick=\{\(\) => onRequestHome\(\)\}[\s\S]*?:\s*\(\s*<a\s+id="studio_brand_link"\s+href="https:\/\/google\.github\.io\/three-live\/"\s+target="_self"/,
    'TopHud brand logo must use distinct IDs per conditional branch so Aether web does not leave both visible',
  );
  const allStaticIds = [...readStudioJsx(STUDIO_ROOT).matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
  const dupIds = allStaticIds.filter((id, i) => allStaticIds.indexOf(id) !== i);
  assert.deepEqual(dupIds, [], 'Studio JSX must not reuse static id attributes across elements');
  assert.ok(
    !topHudSrc.includes('onOpenUrl'),
    'TopHud must not use onOpenUrl for the same-site brand link',
  );
  assert.ok(
    topHudSrc.includes('<Dialog open={leaveConfirmOpen}') &&
      topHudSrc.includes('className="studio-interactive"') &&
      topHudSrc.includes('className="studio-glass studio-leave-panel studio-interactive"') &&
      topHudSrc.includes('id="studio_leave_stay_btn"') &&
      topHudSrc.includes('id="studio_leave_confirm_btn"'),
    'TopHud must render cross-platform leave confirmation Dialog with pointer-events: auto override',
  );
  assert.ok(
    emptySrc.includes('id="studio_resume_local_btn"') &&
      emptySrc.includes('id="studio_home_website_link"') &&
      emptySrc.includes('href="https://google.github.io/three-live/"') &&
      emptySrc.includes('href="https://google.github.io/three-live/kits/"') &&
      (emptySrc.match(/target="_self"/g) || []).length >= 2 &&
      !emptySrc.includes('onOpenUrl') &&
      /<a\s+id="studio_home_github_link"\s+href="https:\/\/github\.com\/google\/three-live"\s+target="_blank"\s+rel="noopener noreferrer"[\s\S]*?GitHub ↗\s*<\/a>/.test(emptySrc) &&
      !emptySrc.includes('Powered by Three-Live') &&
      /Built with[\s\S]*?<a\s+id="studio_home_aetherux_link"\s+href="https:\/\/aetherux\.dev\/"\s+target="_blank"\s+rel="noopener noreferrer"[\s\S]*?AetherUX\s*<\/a>/.test(emptySrc),
    'EmptyGallery must render Resume chip, Built with AetherUX link, same-tab Three-Live/Kits links, and external GitHub link',
  );
  assert.match(
    projectTabSrc,
    /<a\s+href="https:\/\/google\.github\.io\/three-live\/"\s+target="_self"[\s\S]*?Three-Live Home\s*<\/a>/,
    'ProjectTab must include a quiet same-tab link back to Three-Live Home',
  );

  // 2. Runtime behavior & Web beforeunload guard
  const h = await createWebHostHarness();
  try {
    await h.hosts['studio.init'].run({args: {}});
    const fireBeforeUnload = () => {
      let prevented = false;
      const ev = {
        returnValue: undefined,
        preventDefault() { prevented = true; },
      };
      for (const fn of h.winListeners.get('beforeunload') || []) fn(ev);
      return prevented;
    };

    // 2a. Clean unmodified demo -> no beforeunload prompt, requestGoHome closes immediately
    h.state.set('hasModel', true);
    h.state.set('title', 'Espresso');
    h.state.set('activeDemoId', 'espresso');
    h.state.set('inlineCode', 'const a = 1;');
    h.state.set('canUndo', false);
    h.state.set('bridgeConnected', false);
    assert.equal(fireBeforeUnload(), false, 'clean demo must not trigger beforeunload');
    assert.equal(h.runtime.requestGoHome(), true, 'clean demo returns straight to Home');
    await waitFor(() => h.state.get('hasModel') === false);
    assert.equal(Boolean(h.state.get('leaveConfirmOpen')), false);
    assert.equal(h.state.get('resumeLocalTitle') || '', '', 'unmodified demo should not create stale resume chip');

    // 2b. Locally edited demo -> beforeunload guards, requestGoHome opens confirm modal,
    // confirmLeaveHome captures snapshot and populates Resume chip, resumeLocalScene restores it
    h.state.set('hasModel', true);
    h.state.set('title', 'Espresso');
    h.state.set('activeDemoId', 'espresso');
    h.state.set('inlineCode', 'const edited = 2;');
    h.state.set('canUndo', true);
    assert.equal(fireBeforeUnload(), true, 'locally edited demo must trigger beforeunload');
    assert.equal(h.runtime.requestGoHome(), false, 'edited demo must request leave confirmation');
    assert.equal(h.state.get('leaveConfirmOpen'), true);
    assert.equal(h.state.get('hasModel'), true, 'staying keeps model open until confirmed');

    await h.runtime.confirmLeaveHome();
    assert.equal(h.state.get('leaveConfirmOpen'), false);
    assert.equal(h.state.get('hasModel'), false);
    assert.equal(h.state.get('resumeLocalTitle'), 'Espresso');

    const resumed = await h.runtime.resumeLocalScene();
    assert.equal(resumed, true, 'Resume chip must restore the snapshotted local scene');
    assert.equal(h.state.get('hasModel'), true);
    assert.equal(h.state.get('title'), 'Espresso');
    assert.equal(h.state.get('inlineCode'), 'const edited = 2;');

    // 2c. Unsaved pasted/generated script (no demoId) -> beforeunload & confirm modal trigger even when canUndo is false
    h.state.set('activeDemoId', '');
    h.state.set('urlBackedScript', false);
    h.state.set('inlineCode', 'const custom = 3;');
    h.state.set('canUndo', false);
    h.store.sctx.localPatchUndoDepth = 0;
    assert.equal(fireBeforeUnload(), true, 'unsaved local script must trigger beforeunload');
    assert.equal(h.runtime.requestGoHome(), false, 'unsaved local script must prompt before leaving');
    assert.equal(h.state.get('leaveConfirmOpen'), true);
    h.state.set('leaveConfirmOpen', false);

    // 2c2. Clean URL-loaded .js / #s= shared script -> no prompt until edited
    h.state.set('hasModel', true);
    h.state.set('activeDemoId', '');
    h.state.set('urlBackedScript', true);
    h.state.set('inlineCode', 'const fromUrl = 4;');
    h.state.set('canUndo', false);
    h.store.sctx.localPatchUndoDepth = 0;
    assert.equal(fireBeforeUnload(), false, 'clean URL-loaded script must not trigger beforeunload');
    assert.equal(h.runtime.requestGoHome(), true, 'clean URL-loaded script returns straight to Home');
    await waitFor(() => h.state.get('hasModel') === false);
    assert.equal(Boolean(h.state.get('leaveConfirmOpen')), false);
    h.state.set('hasModel', true);
    h.state.set('urlBackedScript', true);
    h.state.set('canUndo', true);
    assert.equal(fireBeforeUnload(), true, 'edited URL-loaded script must trigger beforeunload');
    assert.equal(h.runtime.requestGoHome(), false, 'edited URL-loaded script must prompt before leaving');
    assert.equal(h.state.get('leaveConfirmOpen'), true);
    h.state.set('leaveConfirmOpen', false);
    h.state.set('urlBackedScript', false);

    // 2d. Saved Bridge project -> clean return without confirm unless an AI op is running
    h.state.set('bridgeConnected', true);
    h.state.set('activeDemoId', '');
    h.state.set('canUndo', true);
    h.state.set('isEditing', false);
    h.store.sctx.localOverrideSession = false;
    assert.equal(fireBeforeUnload(), false, 'saved Bridge project without active AI op must not block unload');
    assert.equal(h.runtime.requestGoHome(), true, 'saved Bridge project returns to Home without confirm');
    await waitFor(() => h.state.get('hasModel') === false);

    // 2e. Active AI edit on Bridge project -> blocks unload & prompts before leaving
    h.state.set('hasModel', true);
    h.state.set('bridgeConnected', true);
    h.state.set('isEditing', true);
    h.store.sctx.localOverrideSession = false;
    assert.equal(fireBeforeUnload(), true, 'in-flight AI edit must guard beforeunload');
    assert.equal(h.runtime.requestGoHome(), false, 'in-flight AI edit must prompt before leaving');
    assert.equal(h.state.get('leaveConfirmOpen'), true);
  } finally {
    h.cleanup();
  }
});

test('viewport inset & compact mobile sheet: stage insets clear of drawer/sheet with static ThreeLive class', () => {
  const indexSrc = fs.readFileSync(path.join(STUDIO_ROOT, 'src', 'index.tsx'), 'utf8');
  const drawerSrc = readStudioFile('components/Drawer.tsx', STUDIO_ROOT);
  const cssSrc = fs.readFileSync(path.join(STUDIO_ROOT, 'src', 'styles', 'global.css'), 'utf8');

  // 1. Dynamic inset lives on the <Box id="studio_viewport_stage"> wrapper (so AetherUX
  //    style_switch updates classes cleanly across Web/Android/iOS) while <ThreeLive> keeps
  //    a static className for native-view materialization & global.web.css hooks.
  assert.match(
    indexSrc,
    /<Box\s+id="studio_viewport_stage"\s+className=\{\s*appReady && !photoMode && hasModel && arStatus === 'off' && drawerOpen\s*\?\s*isWide\s*\?\s*'studio-viewport-stage studio-viewport-stage-drawer'\s*:\s*sheetDetent === 'peek'\s*\?\s*'studio-viewport-stage studio-viewport-stage-sheet-peek'\s*:\s*'studio-viewport-stage studio-viewport-stage-sheet-half'\s*:\s*'studio-viewport-stage'\s*\}>[\s\S]*?<ThreeLive[\s\S]*?id="studio_viewport"[\s\S]*?className="studio-viewport studio-full"/,
    'index.tsx must wrap <ThreeLive> in #studio_viewport_stage with reactive drawer/sheet inset classes',
  );

  // 2. Stage CSS must use opposing fixed insets without explicit width/height so Web CSS,
  //    Android Compose OutOfFlowLayout, and iOS SwiftUI UpbTreeLayout all stretch-size it.
  const stageRule = cssSrc.match(/\.studio-viewport-stage\s*\{([^}]*)\}/);
  assert.ok(stageRule, 'global.css must define .studio-viewport-stage');
  assert.match(stageRule[1], /position:\s*fixed;/);
  assert.match(stageRule[1], /top:\s*0;/);
  assert.match(stageRule[1], /right:\s*0;/);
  assert.match(stageRule[1], /bottom:\s*0;/);
  assert.match(stageRule[1], /left:\s*0;/);
  assert.doesNotMatch(stageRule[1], /\bwidth:/, '.studio-viewport-stage must omit width for opposing-inset sizing');
  assert.doesNotMatch(stageRule[1], /\bheight:/, '.studio-viewport-stage must omit height for opposing-inset sizing');
  assert.match(cssSrc, /\.studio-viewport-stage-drawer\s*\{\s*right:\s*372px;\s*\}/);
  assert.match(cssSrc, /\.studio-viewport-stage-sheet-peek\s*\{\s*bottom:\s*156px;\s*\}/);
  assert.match(cssSrc, /\.studio-viewport-stage-sheet-half\s*\{\s*bottom:\s*42%;\s*\}/);

  // 3. Mobile sheet uses percentage height (42% half / 82% full) to match bottom: 42% pixel-for-pixel
  //    even when mobile browser toolbars expand/collapse, and Drawer applies compact mobile classes.
  assert.match(
    indexSrc,
    /id="studio_sheet"[\s\S]*?height:\s*sheetDetent === 'peek' \? '156px' : sheetDetent === 'full' \? '82%' : '42%'/,
    '#studio_sheet must use 42% half / 82% full heights to align with .studio-viewport-stage-sheet-half',
  );
  for (const cls of ['studio-drawer-header-mobile', 'studio-btn-status-pill-mobile', 'studio-seg-item-mobile']) {
    assert.ok(drawerSrc.includes(cls), `Drawer.tsx must apply ${cls} on mobile`);
    assert.ok(cssSrc.includes(`.${cls}`), `global.css must define .${cls}`);
  }
});

test('Resume <scene> & Back/Forward replay Tier-1 patches and preserve mobile camera/FOV + savedBookmarkCount parity', async () => {
  // 1. Cross-platform parity: Android & iOS snapshotStateKeys + restoreSceneSnapshot patch replay
  const webHistorySrc = readStudioFile('host_functions/web/history.ts', STUDIO_ROOT);
  const androidHistorySrc = readStudioFile('host_functions/android/History.kt', STUDIO_ROOT);
  const iosHistorySrc = readStudioFile('host_functions/ios/StudioHistory.swift', STUDIO_ROOT);

  const requiredSnapshotKeys = [
    'savedBookmarkCount',
    'defaultCameraOrbit',
    'defaultCameraTarget',
    'defaultMinFieldOfView',
    'defaultMaxFieldOfView',
    'defaultFieldOfView',
    'pinnedCameraOrbit',
    'pinnedCameraTarget',
    'minFieldOfView',
    'maxFieldOfView',
    'fieldOfView',
    'minCameraOrbit',
    'maxCameraOrbit',
  ];
  for (const [label, src] of [
    ['android/History.kt', androidHistorySrc],
    ['ios/StudioHistory.swift', iosHistorySrc],
  ]) {
    for (const k of requiredSnapshotKeys) {
      assert.ok(src.includes(`"${k}"`), `${label} snapshotStateKeys must include ${k}`);
    }
  }
  assert.match(webHistorySrc, /willReload[\s\S]*activeLocalPatches/, 'web/history.ts must replay activeLocalPatches on reload');
  assert.match(androidHistorySrc, /willReload[\s\S]*savedActiveLocalPatchJsons[\s\S]*queuedReplayPatches\.addAll/, 'android/History.kt must replay savedActiveLocalPatchJsons on reload');
  assert.match(iosHistorySrc, /willReload[\s\S]*savedActiveLocalPatchJsons[\s\S]*queuedReplayPatchJsons\s*=/, 'ios/StudioHistory.swift must replay savedActiveLocalPatchJsons on reload');

  // 2. End-to-end Web runtime: GLB + Tier-1 fast patch -> Leave -> Resume -> reload -> patch replays + Undo works
  const patchPayload = {
    op: 'replace',
    target: 'Seat',
    code: 'mesh.material.color.set("#2563eb");',
    summary: 'Recolor seat blue',
  };
  const h = await createWebHostHarness({
    llmReplies: [JSON.stringify(patchPayload)],
    fetchWrapper: async (url) => {
      const u = String(url);
      if (u.endsWith('/chair.studio.json')) {
        return new Response(
          JSON.stringify({
            title: 'Accent Chair',
            camera: {
              orbit: '20deg 70deg 3m',
              target: '0m 0.5m 0m',
              fieldOfView: '32deg',
              minFieldOfView: '18deg',
              maxFieldOfView: '60deg',
              minOrbit: 'auto 20deg 1.5m',
              maxOrbit: 'auto 110deg 8m',
            },
          }),
          {status: 200},
        );
      }
      if (u.endsWith('/lamp.studio.json')) {
        return new Response(JSON.stringify({title: 'Desk Lamp'}), {status: 200});
      }
      return new Response('Not found', {status: 404});
    },
  });
  try {
    await h.hosts['studio.init'].run({args: {}});
    h.state.set('backendMode', 'direct');
    h.state.set('directProvider', 'openai');
    h.state.set('directApiKey', 'sk-test');
    await h.hosts['studio.saveDirectSettings'].run({});

    await h.hosts['studio.openFromUrl'].run({args: {url: 'https://example.com/chair.glb'}});
    await h.hosts['studio.onSceneLoaded'].run({args: {meshCount: 2, triCount: 24, bookmarkNamesJson: '["Front"]'}});
    h.state.set('savedBookmarkCount', 2);

    // Apply Tier-1 fast patch (leaves modelUrl & inlineCode unchanged)
    h.state.set('editSpeedMode', 'fast');
    h.state.set('selections', [{mesh: 'Seat', hitX: 0, hitY: 0, hitZ: 0}]);
    h.state.set('promptText', 'recolor seat blue');
    await h.hosts['studio.sendEdit'].run({});
    assert.equal(h.state.get('activeVersionId'), 'v2');
    assert.equal(h.state.get('canUndo'), true);
    assert.equal(h.getUndoStack().length, 1);

    // Leave to Home
    assert.equal(h.runtime.requestGoHome(), false);
    assert.equal(h.state.get('leaveConfirmOpen'), true);
    await h.runtime.confirmLeaveHome();
    assert.equal(h.state.get('hasModel'), false);
    assert.equal(h.state.get('resumeLocalTitle'), 'Accent Chair');

    // Simulate clean viewer teardown & Resume <scene>
    h.setUndoDepth(0);
    h.editLog.length = 0;
    const resumed = await h.runtime.resumeLocalScene();
    assert.equal(resumed, true);
    assert.equal(h.state.get('hasModel'), true);
    assert.equal(h.state.get('modelUrl'), 'https://example.com/chair.glb');
    assert.equal(h.state.get('activeVersionId'), 'v2');
    assert.equal(h.state.get('canUndo'), true);
    assert.equal(h.state.get('defaultCameraOrbit'), '20deg 70deg 3m');
    assert.equal(h.state.get('pinnedCameraOrbit'), '20deg 70deg 3m');
    assert.equal(h.state.get('minFieldOfView'), '18deg');
    assert.equal(h.state.get('maxFieldOfView'), '60deg');
    assert.equal(h.state.get('savedBookmarkCount'), 2);

    // Viewer finishes reloading the base GLB -> queued Tier-1 patch must replay automatically
    await h.hosts['studio.onSceneLoaded'].run({args: {meshCount: 2, triCount: 24, bookmarkNamesJson: '["Front"]'}});
    await waitFor(() => h.editLog.some((e) => e.op === 'replace' && e.target === 'Seat'));
    assert.equal(h.editLog.some((e) => e.op === 'replace' && e.target === 'Seat' && e.autoAccept === true), true);
    assert.equal(h.getUndoStack().length, 1);
    assert.equal(h.store.sctx.localPatchUndoDepth, 1);
    assert.equal(h.state.get('canUndo'), true);

    // Verify Undo still works against v2 -> v1 after Resume
    h.editLog.length = 0;
    await h.hosts['studio.undoVersion'].run({});
    await waitFor(() => h.state.get('activeVersionId') === 'v1');
    assert.equal(h.editLog[0]?.op, 'undo');
    assert.equal(h.getUndoStack().length, 0);

    // Re-apply v2, navigate away to another local scene, then verify Back restore also replays the patch
    await h.hosts['studio.restoreVersion'].run({args: {versionId: 'v2'}});
    const firstNavId = h.store.sctx.activeLocalNavId;
    await h.hosts['studio.openFromUrl'].run({args: {url: 'https://example.com/lamp.glb'}});
    await h.hosts['studio.onSceneLoaded'].run({args: {meshCount: 1, triCount: 10}});

    h.setUndoDepth(0);
    h.editLog.length = 0;
    await h.nav.handleHistoryNavigation(
      {pathname: '/', search: '', hash: ''},
      {studioNav: 'scene', kind: 'local', navId: firstNavId},
    );
    await h.hosts['studio.onSceneLoaded'].run({args: {meshCount: 2, triCount: 24}});
    await waitFor(() => h.editLog.some((e) => e.op === 'replace' && e.target === 'Seat'));
    assert.equal(h.editLog.some((e) => e.op === 'replace' && e.target === 'Seat' && e.autoAccept === true), true);
    assert.equal(h.state.get('activeVersionId'), 'v2');
    assert.equal(h.getUndoStack().length, 1);
  } finally {
    h.cleanup();
  }
});

test('Bridge scratch-edit capability allows editing detached demo scenes without opening BackendModal', async () => {
  const scenesDir = path.resolve(STUDIO_ROOT, '..', '..', 'examples', 'scenes');
  const manifest = JSON.parse(fs.readFileSync(path.join(scenesDir, 'manifest.json'), 'utf8'));
  const postedEdits = [];
  const h = await createWebHostHarness({
    fetchWrapper: async (url, init) => {
      const u = String(url);
      if (u.endsWith('/manifest.json')) return {ok: true, status: 200, json: async () => manifest};
      if (u.endsWith('/espresso.js')) {
        return {ok: true, status: 200, text: async () => fs.readFileSync(path.join(scenesDir, 'espresso.js'), 'utf8')};
      }
      if (u.includes('127.0.0.1:4310/health')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            runner: 'custom',
            agent: 'TestAgent',
            capabilities: ['files', 'versions', 'coding-agent', 'scratch-edit'],
          }),
        };
      }
      if (u.includes('127.0.0.1:4310/project')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            title: 'My Project',
            entryFile: 'scene.js',
            modelFile: 'scene.glb',
            glbUrl: '/versions/v1/model.glb',
            activeVersionId: 'v1',
            files: [],
            exports: [],
            versions: [{id: 'v1', label: 'v1', summary: 'base', glbUrl: '/versions/v1/model.glb', active: true}],
          }),
        };
      }
      if (u.includes('127.0.0.1:4310/edit')) {
        postedEdits.push(JSON.parse(String(init.body || '{}')));
        return {ok: true, status: 202, json: async () => ({editId: 'e1', streamUrl: '/edit/e1/stream'})};
      }
      return {ok: false, status: 404, json: async () => ({})};
    },
  });
  try {
    await h.hosts['studio.init'].run({});
    await new Promise((r) => setTimeout(r, 20));
    h.hosts['studio.connect'].run({args: {url: 'http://127.0.0.1:4310'}});
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(h.state.get('bridgeConnected'), true);
    assert.equal(h.state.get('bridgeScratchActive'), false);

    await h.hosts['studio.loadDemo'].run({args: {id: 'espresso'}});
    await h.hosts['studio.onSceneLoaded'].run({args: {meshCount: 5, triCount: 100}});
    assert.equal(h.state.get('bridgeScratchActive'), true);

    h.state.set('promptText', 'make the cup red');
    await h.hosts['studio.sendEdit'].run({});
    assert.notEqual(h.state.get('backendModalOpen'), true, 'must not open BackendModal when scratch-edit is supported');
    assert.equal(postedEdits.length, 1);
    assert.equal(postedEdits[0].scratch, true);
    assert.equal(postedEdits[0].prompt, 'make the cup red');
    assert.ok(postedEdits[0].scratchId && postedEdits[0].scratchId.startsWith('espresso_'));
    assert.ok(typeof postedEdits[0].sourceCode === 'string' && postedEdits[0].sourceCode.length > 0);
  } finally {
    h.cleanup();
  }
});
