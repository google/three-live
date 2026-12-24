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
import {createBridgeServer} from './server.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_ROOT = path.resolve(__dirname, '..');
const WEB_HOST_PATH = path.join(STUDIO_ROOT, 'src', 'host_functions', 'web.ts');
const ANDROID_HOST_PATH = path.join(STUDIO_ROOT, 'src', 'host_functions', 'android.kt');
const IOS_HOST_PATH = path.join(STUDIO_ROOT, 'src', 'host_functions', 'ios.swift');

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
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-web-host-test-'));
  const rawSrc = fs.readFileSync(WEB_HOST_PATH, 'utf8');
  const jsSrc = rawSrc
    .replace(/^import type \{HostFunctions\} from 'aether\/host';\s*$/m, '')
    .replace(/^\}\s*satisfies\s+HostFunctions;\s*$/m, '};');
  const modPath = path.join(tmpDir, 'web_host.mjs');
  fs.writeFileSync(modPath, jsSrc, 'utf8');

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

  let activeSubOnDelta = null;
  const aetherApi = {
    read(k) {
      return state.get(k);
    },
    write(k, v) {
      state.set(k, v);
      if (k === 'editRevision') {
        const payload = state.get('editPayload');
        if (typeof payload === 'string' && payload) {
          dispatchPendingEdit(payload);
        }
      }
    },
    batch(fn) {
      fn();
    },
    ...(opts.mockSubscribe
      ? {
          subscribe(_id, subOpts) {
            activeSubOnDelta = subOpts.onStateDelta;
            return () => {
              activeSubOnDelta = null;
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

  const realFetch = globalThis.fetch;
  const llmReplies = opts.llmReplies ? opts.llmReplies.slice() : [];
  const nextEditCodes = opts.editCodes ? opts.editCodes.slice() : [];

  const win = {
    Aether: aetherApi,
    location: {origin: 'http://127.0.0.1:4310', href: 'http://127.0.0.1:4310/', search: '', hash: ''},
    addEventListener() {},
    removeEventListener() {},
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

  globalThis.window = win;
  globalThis.location = win.location;
  globalThis.localStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k),
  };
  globalThis.document = {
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
  globalThis.MutationObserver = class {
    observe() {}
    disconnect() {}
  };
  globalThis.EventSource = class {
    close() {}
  };
  if (opts.fetchWrapper) {
    globalThis.fetch = (url, init) => opts.fetchWrapper(url, init, realFetch);
  }

  const mod = await import(pathToFileURL(modPath).href);
  hosts = mod.default;

  return {
    hosts,
    state,
    editLog,
    executedScripts,
    mockViewer,
    getUndoStack: () => undoStack.slice(),
    setUndoDepth: (n) => {
      undoStack = Array.from({length: n}, (_, i) => ({op: 'stub', i}));
    },
    emitSseEvent: (ev) => {
      if (!activeSubOnDelta) throw new Error('No active SSE subscriber');
      activeSubOnDelta({__studioSseEvent: JSON.stringify(ev)});
    },
    cleanup() {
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
    h.hosts['studio.onSceneLoaded'].run({args: {meshCount: 1, triCount: 2}});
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
  const webSrc = fs.readFileSync(WEB_HOST_PATH, 'utf8');
  const androidSrc = fs.readFileSync(ANDROID_HOST_PATH, 'utf8');
  const iosSrc = fs.readFileSync(IOS_HOST_PATH, 'utf8');

  for (const [label, src] of [
    ['web.ts', webSrc],
    ['android.kt', androidSrc],
    ['ios.swift', iosSrc],
  ]) {
    assert.match(src, /resolveUndoTargetId/, `${label} must implement parent-aware resolveUndoTargetId`);
    assert.match(src, /\/project\/files\?rebuild=1/, `${label} must persist Tier 2 edits via /project/files?rebuild=1`);
    assert.match(src, /activeLocalBaseCode/, `${label} must track activeLocalBaseCode for offline restores`);
    assert.match(src, /parentId/, `${label} must preserve parentId on version entries`);
    assert.match(src, /reportPatchFailure/, `${label} must surface live and replayed Tier 1 patch errors via reportPatchFailure`);
    assert.match(src, /Patch replay failed/, `${label} must surface Patch replay failed errors instead of swallowing them`);
    assert.match(src, /expectsLivePatch/, `${label} must await viewer receipt on bridge fast-patch ready events`);
  }

  // Ensure none of the platforms destructively pop or truncate localVersions on undo/restore/branch
  assert.doesNotMatch(webSrc, /localVersions\.pop\(/, 'web.ts must not destructively pop localVersions on undo');
  assert.doesNotMatch(androidSrc, /localVersions\.removeAt\(/, 'android.kt must not truncate localVersions');
  assert.doesNotMatch(iosSrc, /localVersions\.removeSubrange\(/, 'ios.swift must not truncate localVersions');
  // Ensure iOS uses deterministic JSON key sorting for patch prefix comparisons
  assert.match(iosSrc, /\.sortedKeys/, 'ios.swift stringifyJson must use .sortedKeys for deterministic patch prefix matching');

  // Ensure Point-1 & completion measure toasts exist identically across Web, Android, and iOS
  const indexSrc = fs.readFileSync(path.resolve(__dirname, '../src/index.tsx'), 'utf8');
  assert.match(indexSrc, /onMeasureStart=/, 'index.tsx must wire onMeasureStart on <ThreeLive>');
  assert.match(indexSrc, /onMeasureComplete=/, 'index.tsx must wire onMeasureComplete on <ThreeLive>');
  for (const [label, src] of [
    ['web.ts', webSrc],
    ['android.kt', androidSrc],
    ['ios.swift', iosSrc],
  ]) {
    assert.match(src, /studio\.onMeasureStart/, `${label} must register studio.onMeasureStart`);
    assert.match(src, /Point 1 set/, `${label} must emit a Point-1 toast on studio.onMeasureStart`);
    assert.match(src, /studio\.onMeasureComplete/, `${label} must register studio.onMeasureComplete`);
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
        };
      }
      return origCreateElement(tag);
    };
    h.state.set('backendMode', 'bridge');
    h.state.set('bridgeUrl', srv.baseUrl);
    h.hosts['studio.connect'].run({args: {url: srv.baseUrl}});
    for (let i = 0; i < 60 && h.state.get('bridgeConnected') !== true; i++) {
      await new Promise((r) => setTimeout(r, 15));
    }
    assert.equal(h.state.get('backendMode'), 'bridge');
    assert.equal(h.state.get('bridgeConnected'), true);
    assert.equal(h.state.get('backendStatusLabel'), 'Local · Custom Agent');
    assert.equal(h.state.get('photoCanPhotoreal'), false);

    // Seed captured 3D photo, open single AI Backend dialog -> stays over Photo overlay & preserves Bridge
    h.state.set('photoOpen', true);
    await h.hosts['studio.onPhotoCaptured'].run({args: {filePath: 'mock://bridge-capture.png'}});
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
    assert.match(String(h.state.get('photoRealDataUrl')), /^data:image\/png;base64,/);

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
  const webSrc = fs.readFileSync(WEB_HOST_PATH, 'utf8');
  const androidSrc = fs.readFileSync(ANDROID_HOST_PATH, 'utf8');
  const iosSrc = fs.readFileSync(IOS_HOST_PATH, 'utf8');

  for (const [label, src] of [
    ['web.ts', webSrc],
    ['android.kt', androidSrc],
    ['ios.swift', iosSrc],
  ]) {
    assert.match(src, /photoBackendLabel/, `${label} must populate photoBackendLabel`);
    assert.match(src, /studio\.openPhotoAiSettings/, `${label} must implement studio.openPhotoAiSettings`);
    assert.doesNotMatch(src, /photoSetupOpen|studio\.togglePhotoSetup|studio\.saveAndRenderPhoto/, `${label} must not keep removed inline photo setup`);
    assert.match(src, /studio\.savePhotoAiSettings/, `${label} must implement studio.savePhotoAiSettings`);
    assert.match(src, /studio\.selectPhotoProvider/, `${label} must implement studio.selectPhotoProvider`);
    assert.match(src, /photoStageW/, `${label} must compute photoStageW/photoStageH`);
  }

  // Web must use data:image/png;base64, URLs (not blob: URLs) for Aether <Image> reactive binding
  assert.match(webSrc, /'data:image\/png;base64,'/, 'web.ts must bind raster data:image/png;base64, URLs for Photo Preview');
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
    h.state.set('photoProvider', 'gemini');
    h.state.set('photoApiKey', '');
    h.hosts['studio.setBackendMode'].run({args: {mode: 'direct'}});
    assert.equal(h.state.get('photoCanPhotoreal'), true);
    assert.equal(h.state.get('photoBackendLabel'), 'OpenAI · gpt-image-1');

    // Seed captured 3D photo via studio.onPhotoCaptured
    await h.hosts['studio.onPhotoCaptured'].run({args: {filePath: 'mock://capture.png'}});
    assert.match(String(h.state.get('photo3dDataUrl')), /^data:image\/png;base64,/);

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
    h.hosts['studio.savePhotoAiSettings'].run({});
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
    h.hosts['studio.savePhotoAiSettings'].run({});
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
    h.hosts['studio.onSceneLoaded'].run({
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

    // Hide Roof then unhide Roof -> hiddenLayersStr returns to ''
    h.hosts['studio.toggleLayer'].run({args: {name: 'Roof'}});
    assert.equal(h.state.get('hiddenLayersStr'), 'Roof');
    assert.equal(h.state.get('visibleLayerCount'), 2);
    assert.equal(h.state.get('hiddenLayerCount'), 1);
    assert.equal(h.state.get('layerRows').find((r) => r.name === 'Roof').hidden, true);

    h.hosts['studio.toggleLayer'].run({args: {name: 'Roof'}});
    assert.equal(h.state.get('hiddenLayersStr'), '');
    assert.equal(h.state.get('visibleLayerCount'), 3);
    assert.equal(h.state.get('hiddenLayerCount'), 0);

    // Solo Floor 2 -> effective row visibility dims Floor 1 and Roof; un-solo via '' restores all
    h.hosts['studio.soloLayer'].run({args: {name: 'Floor 2'}});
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
    h.hosts['studio.soloLayer'].run({args: {name: ''}});
    assert.equal(h.state.get('soloLayer'), '');
    assert.equal(h.state.get('hiddenLayersStr'), '');
    assert.equal(h.state.get('visibleLayerCount'), 3);

    // Solo Floor 2, then click dimmed Floor 1 row -> exits solo, keeps Floor 2 + Floor 1 visible, Roof hidden
    h.hosts['studio.soloLayer'].run({args: {name: 'Floor 2'}});
    h.hosts['studio.toggleLayer'].run({args: {name: 'Floor 1'}});
    assert.equal(h.state.get('soloLayer'), '');
    assert.equal(h.state.get('hiddenLayersStr'), 'Roof');
    assert.equal(h.state.get('visibleLayerCount'), 2);
    assert.equal(h.state.get('hiddenLayerCount'), 1);

    // Hide all & Show all
    h.hosts['studio.hideAllLayers'].run({});
    assert.equal(h.state.get('hiddenLayersStr'), 'Floor 1,Floor 2,Roof');
    assert.equal(h.state.get('visibleLayerCount'), 0);
    assert.equal(h.state.get('hiddenLayerCount'), 3);
    assert.equal(h.state.get('soloLayer'), '');

    h.hosts['studio.showAllLayers'].run({});
    assert.equal(h.state.get('hiddenLayersStr'), '');
    assert.equal(h.state.get('visibleLayerCount'), 3);
    assert.equal(h.state.get('hiddenLayerCount'), 0);

    // Filter layers (case-insensitive) while preserving global counts
    h.hosts['studio.toggleLayer'].run({args: {name: 'Roof'}});
    h.hosts['studio.setLayerFilter'].run({args: {query: 'floor'}});
    assert.deepEqual(
      h.state.get('layerRows').map((r) => r.name),
      ['Floor 1', 'Floor 2'],
    );
    assert.equal(h.state.get('visibleLayerCount'), 2);
    assert.equal(h.state.get('hiddenLayerCount'), 1);

    // Cross-platform host parity: Web, Android, iOS register all 5 layer host actions + applyLayerState
    for (const hostPath of [WEB_HOST_PATH, ANDROID_HOST_PATH, IOS_HOST_PATH]) {
      const src = fs.readFileSync(hostPath, 'utf8');
      for (const fn of [
        'studio.toggleLayer',
        'studio.soloLayer',
        'studio.showAllLayers',
        'studio.hideAllLayers',
        'studio.setLayerFilter',
        'applyLayerState',
      ]) {
        assert.ok(src.includes(fn), `${path.basename(hostPath)} must implement ${fn}`);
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
    h.hosts['studio.setViewOption'].run({args: {key: 'sectionAxis', value: 'y'}});
    assert.equal(h.state.get('sectionAxis'), 'y');
    assert.equal(h.state.get('sectionFlipped'), undefined);
    assert.equal(h.state.get('sectionPlane'), 'y:3.000');

    h.hosts['studio.setViewOption'].run({args: {key: 'sectionFlip', value: true}});
    assert.equal(h.state.get('sectionFlipped'), true);
    assert.equal(h.state.get('sectionPlane'), '-y:3.000');

    h.hosts['studio.setViewOption'].run({args: {key: 'sectionOffset', value: 0.25}});
    assert.equal(h.state.get('sectionPlane'), '-y:1.500');

    h.hosts['studio.setViewOption'].run({args: {key: 'sectionAxis', value: 'none'}});
    assert.equal(h.state.get('sectionFlipped'), false);
    assert.equal(h.state.get('sectionPlane'), 'none');

    // 2. Measure Bounds computes persistent W x H x D readout; Tape updates on start/complete & clearMeasure resets
    h.hosts['studio.setViewOption'].run({args: {key: 'spatialMeasure', value: 'bounds'}});
    assert.equal(h.state.get('measureReadout'), '10.00 m × 6.00 m × 8.00 m');

    h.hosts['studio.setViewOption'].run({args: {key: 'spatialMeasure', value: 'tape'}});
    assert.equal(h.state.get('measureReadout'), '');
    h.hosts['studio.onMeasureStart'].run({});
    assert.match(String(h.state.get('measureReadout')), /Point 1 set/);
    h.hosts['studio.onMeasureComplete'].run({args: {distanceMeters: 2.345, formatted: '2.35 m'}});
    assert.equal(h.state.get('measureReadout'), 'Last: 2.35 m');

    h.hosts['studio.clearMeasure'].run({});
    assert.equal(h.state.get('measureReadout'), '');
    assert.equal(h.state.get('spatialMeasure'), 'tape', 'clearMeasure must keep spatialMeasure="tape" without toggling');
    assert.equal(h.state.get('measureClearRevision'), 1, 'clearMeasure must bump measureClearRevision');

    // 3. Only activeTab === 'edit' allows click-to-select (inspect/xr/project ignore & clear selection)
    h.hosts['studio.setViewOption'].run({args: {key: 'spatialMeasure', value: 'none'}});
    h.state.set('drawerOpen', true);
    h.state.set('activeTab', 'edit');
    h.hosts['studio.onMeshClick'].run({args: {mesh: 'RoofMesh', nodeIndex: 1}});
    assert.equal(h.state.get('selections').length, 1);
    assert.equal(h.state.get('selections')[0].mesh, 'RoofMesh');

    h.state.set('activeTab', 'inspect');
    h.hosts['studio.onMeshClick'].run({args: {mesh: 'WallMesh', nodeIndex: 2}});
    assert.deepEqual(h.state.get('selections'), []);

    // 4. Cross-platform parity across Web, Android, and iOS (reactive measureClearRevision, zero 16ms bounce)
    const indexSrc = fs.readFileSync(path.join(STUDIO_ROOT, 'src', 'index.tsx'), 'utf8');
    assert.ok(indexSrc.includes('measureClearRevision={measureClearRevision}'), 'index.tsx must bind measureClearRevision on <ThreeLive>');
    for (const hostPath of [WEB_HOST_PATH, ANDROID_HOST_PATH, IOS_HOST_PATH]) {
      const src = fs.readFileSync(hostPath, 'utf8');
      for (const token of [
        'sectionFlip',
        'sectionFlipped',
        'measureReadout',
        'studio.clearMeasure',
        'measureClearRevision',
      ]) {
        assert.ok(src.includes(token), `${path.basename(hostPath)} must implement ${token}`);
      }
      assert.ok(!src.includes('postDelayed({ store.setState("spatialMeasure"'), `${path.basename(hostPath)} must not use 16ms bounce`);
      const clearIdx = src.indexOf('studio.clearMeasure');
      const clearBlock = clearIdx >= 0 ? src.slice(clearIdx, clearIdx + 500) : '';
      assert.ok(!clearBlock.includes('16_000_000'), `${path.basename(hostPath)} studio.clearMeasure must not use 16ms sleep bounce`);
      assert.ok(!clearBlock.includes('setTimeout'), `${path.basename(hostPath)} studio.clearMeasure must not use setTimeout bounce`);
    }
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
  const indexSrc = fs.readFileSync(path.join(STUDIO_ROOT, 'src', 'index.tsx'), 'utf8');
  assert.match(indexSrc, /id="studio_prompt_input"[\s\S]{0,200}wrap="soft"/);
  assert.ok(indexSrc.includes('studio-dock-shifted'), 'index.tsx must shift #studio_dock when drawerOpen && isWide');
  assert.ok(indexSrc.includes('studio_title_pill'), 'index.tsx must render interactive #studio_title_pill');
  assert.ok(indexSrc.includes('studio_close_project_btn'), 'index.tsx must render Close project button');
  assert.ok(!indexSrc.includes('DEMO SCENES'), 'Project tab must not duplicate DEMO SCENES');

  // 3. Web host: bridge project deduplicates primary GLB into primaryGlbExportUrl + extraExportsList, closeProject resets cleanly & preserves reopenBridgeTitle
  const h = await createWebHostHarness();
  try {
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

    h.hosts['studio.closeProject'].run({});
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
      await new Promise((r) => setTimeout(r, 10));
      await h.hosts['studio.connect'].run({args: {url: 'http://127.0.0.1:4310'}});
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
  for (const hostPath of [WEB_HOST_PATH, ANDROID_HOST_PATH, IOS_HOST_PATH]) {
    const src = fs.readFileSync(hostPath, 'utf8');
    for (const token of [
      'studio.closeProject',
      'studio.reopenBridgeProject',
      'extraExportsList',
      'primaryGlbExportUrl',
      'primaryGlbSizeLabel',
      'canShareLink',
      'reopenBridgeTitle',
      'thumbUrl',
      '/files/',
      '.gltf',
    ]) {
      assert.ok(src.includes(token), `${path.basename(hostPath)} must implement ${token}`);
    }
  }
  const iosSrc = fs.readFileSync(IOS_HOST_PATH, 'utf8');
  assert.ok(iosSrc.includes('COMPRESSION_ZLIB'), 'iOS studio.shareLink must use deflate-raw COMPRESSION_ZLIB');
  assert.ok(iosSrc.includes('"z:\\(deflated)"'), 'iOS studio.shareLink must emit z: prefix');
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

  const indexSrc = fs.readFileSync(path.resolve(WEB_HOST_PATH, '../..', 'index.tsx'), 'utf8');
  for (const prop of [
    'ambientOcclusion={viewAmbientOcclusion}',
    'ambientOcclusionIntensity={viewAmbientOcclusionIntensity}',
    'ambientOcclusionRadius={viewAmbientOcclusionRadius}',
    'ambientOcclusionQuality={viewAmbientOcclusionQuality}',
  ]) {
    assert.ok(indexSrc.includes(prop), `index.tsx must bind ${prop}`);
  }
  for (const hostPath of [WEB_HOST_PATH, ANDROID_HOST_PATH, IOS_HOST_PATH]) {
    const src = fs.readFileSync(hostPath, 'utf8');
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
  globalThis.window.addEventListener = (type, fn) => {
    winListeners.push({type, fn});
    if (origWinAdd) origWinAdd.call(globalThis.window, type, fn);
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
    h.hosts['studio.closeProject'].run({});
    assert.equal(h.state.get('bridgeConnected'), true);
    await h.hosts['studio.loadDemo'].run({args: {id: 'espresso'}});
    assert.equal(
      h.state.get('activeDemoId'),
      'espresso',
      `expected espresso demo active (toast=${h.state.get('toastMessage')}, demos=${(h.state.get('demoScenes') || []).length})`,
    );
    assert.equal(h.state.get('bridgeConnected'), true);
    outboundBridgeCalls.length = 0;

    // 1. studio.sendEdit in bridge mode must NOT POST /edit to closed bridge
    h.state.set('backendMode', 'bridge');
    h.state.set('promptText', 'paint cup red');
    await h.hosts['studio.sendEdit'].run({});
    assert.equal(h.state.get('backendModalOpen'), true);
    assert.equal(outboundBridgeCalls.length, 0, 'bridge mode sendEdit on Demo must not call closed bridge');

    // 2a. Direct mode Tier-1 fast patch on Demo must stay local and NEVER POST /project/patches to closed bridge
    h.state.set('backendMode', 'direct');
    h.state.set('directProvider', 'openai');
    h.state.set('directApiKey', 'sk-test-123');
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
    const keydownHandler = winListeners.find((l) => l.type === 'keydown')?.fn;
    assert.ok(keydownHandler, 'studio.init must attach window keydown listener');
    keydownHandler({key: 'Escape', defaultPrevented: true});
    assert.equal(h.state.get('drawerOpen'), true, 'defaultPrevented Escape (Tape Measure) must not close Inspect drawer');

    for (const fn of viewerListeners.get('measurecancel') || []) fn({});
    assert.equal(h.state.get('measureReadout'), '', 'measurecancel event must clear stale measureReadout');

    h.state.set('measureReadout', 'Last: 1.25 m');
    for (const fn of viewerListeners.get('measureclear') || []) fn({});
    assert.equal(h.state.get('measureReadout'), '', 'measureclear event must clear stale measureReadout');

    keydownHandler({key: 'Escape', defaultPrevented: false});
    assert.equal(h.state.get('drawerOpen'), false, 'idle Escape must still close drawer');

    // 5. Cross-platform parity: isBridgeProjectActive across Web, Android, and iOS
    for (const hostPath of [WEB_HOST_PATH, ANDROID_HOST_PATH, IOS_HOST_PATH]) {
      const src = fs.readFileSync(hostPath, 'utf8');
      assert.ok(src.includes('isBridgeProjectActive'), `${path.basename(hostPath)} must gate outbound bridge actions with isBridgeProjectActive`);
    }
  } finally {
    h.cleanup();
  }
});

test('Studio Create tile, 3-mode Create/Replace dialog, unified SCENE card, Scene Script modal & 3-platform parity', async () => {
  // 1. manifest.json has 5 featured demos (instanced marked featured: false) -> +1 Create tile = neat 3x2 grid
  const scenesDir = path.resolve(STUDIO_ROOT, '..', '..', 'examples', 'scenes');
  const manifest = JSON.parse(fs.readFileSync(path.join(scenesDir, 'manifest.json'), 'utf8'));
  const featured = manifest.filter((d) => d.featured !== false);
  assert.equal(featured.length, 5, 'expected 5 featured demos alongside 1 Create tile');
  assert.equal(manifest.find((d) => d.id === 'instanced')?.featured, false, 'instanced demo should be featured: false');

  // 2. index.tsx structure: single Close project button (not in Edit), unified SCENE card, Create tile, both modals, onError
  const indexSrc = fs.readFileSync(path.join(STUDIO_ROOT, 'src', 'index.tsx'), 'utf8');
  const closeMatches = indexSrc.match(/id="studio_close_project_btn"/g) || [];
  assert.equal(closeMatches.length, 1, 'Close project button must appear once (Project tab only, removed from Edit)');
  const editBlock = indexSrc.slice(indexSrc.indexOf('{/* Edit Tab'), indexSrc.indexOf('{/* Inspect Tab'));
  assert.ok(!editBlock.includes('studio.closeProject'), 'Edit tab must not render Close project');
  for (const id of [
    'studio_create_tile',
    'studio_scene_card',
    'studio_replace_scene_btn',
    'studio_view_js_btn',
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
  globalThis.window.addEventListener = (type, fn) => {
    winListeners.push({type, fn});
    if (origWinAdd) origWinAdd.call(globalThis.window, type, fn);
  };
  h.state.set('backendMode', 'offline');
  try {
    await h.hosts['studio.init'].run({});
    await new Promise((r) => setTimeout(r, 25));
    assert.equal((h.state.get('demoScenes') || []).length, 5, 'zero state demoScenes should exclude unfeatured instanced');

    // Deep-linking/loading instanced by id still works
    await h.hosts['studio.loadDemo'].run({args: {id: 'instanced'}});
    assert.equal(h.state.get('activeDemoId'), 'instanced');
    h.hosts['studio.closeProject'].run({});

    // Paste JS: load starter (zero-state example), compile success, and compile error rollback
    h.hosts['studio.openCreateDialog'].run({args: {intent: 'create', tab: 'paste'}});
    assert.equal(h.state.get('createModalOpen'), true);
    await h.hosts['studio.loadStarterScript'].run({});
    assert.equal(h.state.get('createPasteFilename'), 'espresso.js');
    assert.ok(String(h.state.get('createPasteCode')).includes('espresso example'));

    await h.hosts['studio.compilePastedScript'].run({args: {code: '// ok v1', filename: 'my_box'}});
    assert.equal(h.state.get('entryFile'), 'my_box.js');
    assert.equal(h.state.get('createPasteBusy'), true);
    h.hosts['studio.onSceneLoaded'].run({args: {meshCount: 1, triCount: 12}});
    assert.equal(h.state.get('createModalOpen'), false);
    assert.equal(h.state.get('createPasteBusy'), false);
    assert.ok(String(h.state.get('compileMsLabel')).length > 0, 'compileMsLabel should populate on scene load');

    // Replace with broken JS -> onSceneError restores previous scene (including versions) and keeps modal open
    h.state.set('files', [{path: 'my_box.js', name: 'my_box.js', kind: 'source'}]);
    h.hosts['studio.openCreateDialog'].run({args: {intent: 'replace', tab: 'paste'}});
    await h.hosts['studio.compilePastedScript'].run({args: {code: 'BAD(', filename: 'broken.js'}});
    h.hosts['studio.onSceneError'].run({args: {message: 'SyntaxError: bad', stage: 'script'}});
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
    h.hosts['studio.onSceneError'].run({args: {message: 'ReferenceError: oops', stage: 'script'}});
    assert.equal(h.state.get('scriptModalOpen'), true);
    assert.equal(h.state.get('scriptModalError'), 'ReferenceError: oops');
    assert.equal(h.state.get('inlineCode'), '// ok v1');
    assert.equal(h.state.get('versions').length, 1, 'failed recompile must not add History version');

    await h.hosts['studio.recompileScript'].run({args: {code: '// ok v2', path: 'my_box.js'}});
    h.hosts['studio.onSceneLoaded'].run({args: {meshCount: 2, triCount: 24}});
    assert.equal(h.state.get('scriptModalOpen'), false);
    assert.equal(h.state.get('versions').length, 2, 'successful recompile should push History v2');
    assert.equal(h.state.get('activeVersionId'), 'v2');

    // Explicit external .js URL works via Create -> Open
    h.hosts['studio.openCreateDialog'].run({args: {intent: 'replace', tab: 'open'}});
    await h.hosts['studio.openFromUrl'].run({args: {url: 'https://cdn.example.com/remote_scene.js'}});
    h.hosts['studio.onSceneLoaded'].run({args: {meshCount: 1, triCount: 4}});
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
    h.hosts['studio.onSceneError'].run({args: {message: 'boom', stage: 'script'}});
    assert.equal(h.state.get('modelUrl'), activeGltfUrl);
    assert.ok(!revokedBlobs.includes(activeGltfUrl), 'active blob URL must remain unrevoked after rollback');

    // Identical .glb URL closes cleanly without hanging on pendingCompile
    h.state.set('modelUrl', 'https://cdn.example.com/same.glb');
    h.hosts['studio.openCreateDialog'].run({args: {intent: 'replace', tab: 'open'}});
    await h.hosts['studio.openFromUrl'].run({args: {url: 'https://cdn.example.com/same.glb'}});
    assert.equal(h.state.get('createUrlBusy'), false);
    assert.equal(h.state.get('createModalOpen'), false);

    // Mode 3 media gating: offline -> blocked; Direct API 1 image -> allowed; Direct API 2 images or PDF -> blocked; Bridge -> allowed
    h.hosts['studio.closeProject'].run({});
    const img1 = new File([new Uint8Array([0x89, 0x50])], 'a.png', {type: 'image/png'});
    const img2 = new File([new Uint8Array([0x89, 0x50])], 'b.png', {type: 'image/png'});
    const pdf1 = new File([new Uint8Array([0x25, 0x50])], 'plan.pdf', {type: 'application/pdf'});
    dropHandler({preventDefault() {}, dataTransfer: {files: [img1]}});
    assert.equal(h.state.get('createModalOpen'), true, 'dropping image on zero state opens Create modal');
    assert.equal(h.state.get('createTab'), 'media');
    assert.equal(h.state.get('createMediaCanSubmit'), false, 'offline cannot submit media');

    h.state.set('backendMode', 'direct');
    h.state.set('directProvider', 'gemini');
    h.state.set('directApiKey', 'test-key');
    h.hosts['studio.saveDirectSettings'].run({});
    assert.equal(h.state.get('createMediaMode'), 'direct-ok');
    assert.equal(h.state.get('createMediaCanSubmit'), true, 'Direct API allows 1 image');

    dropHandler({preventDefault() {}, dataTransfer: {files: [img2]}});
    assert.equal(h.state.get('createMediaMode'), 'direct-single-only');
    assert.equal(h.state.get('createMediaCanSubmit'), false, 'Direct API blocks >1 image');

    const queuedMedia = h.state.get('createMediaFiles');
    h.hosts['studio.removeCreateFile'].run({args: {kind: 'media', id: queuedMedia[1].id}});
    assert.equal(h.state.get('createMediaCanSubmit'), true);

    h.hosts['studio.removeCreateFile'].run({args: {kind: 'media', id: queuedMedia[0].id}});
    dropHandler({preventDefault() {}, dataTransfer: {files: [pdf1]}});
    assert.equal(h.state.get('createMediaMode'), 'direct-single-only');
    assert.equal(h.state.get('createMediaCanSubmit'), false, 'Direct API blocks PDF');

    // 4. 3-platform host-function parity
    const requiredHosts = [
      'studio.openCreateDialog',
      'studio.closeCreateDialog',
      'studio.pickCreateFiles',
      'studio.removeCreateFile',
      'studio.submitCreateFiles',
      'studio.openFromUrl',
      'studio.loadStarterScript',
      'studio.compilePastedScript',
      'studio.openCreateAiSettings',
      'studio.submitCreateFromMedia',
      'studio.openScriptModal',
      'studio.closeScriptModal',
      'studio.copyScript',
      'studio.downloadScript',
      'studio.revertScript',
      'studio.reloadScriptFromDisk',
      'studio.recompileScript',
      'studio.onSceneError',
    ];
    for (const hostPath of [WEB_HOST_PATH, ANDROID_HOST_PATH, IOS_HOST_PATH]) {
      const src = fs.readFileSync(hostPath, 'utf8');
      for (const fn of requiredHosts) {
        assert.ok(src.includes(fn), `${path.basename(hostPath)} missing ${fn}`);
      }
      assert.ok(src.includes('featured'), `${path.basename(hostPath)} must filter featured demos`);
    }
    const ktSrc = fs.readFileSync(ANDROID_HOST_PATH, 'utf8');
    const swiftSrc = fs.readFileSync(IOS_HOST_PATH, 'utf8');
    assert.ok(ktSrc.includes('if (files == null)'), 'android.kt must guard nullable showFilePicker files');
    const ktShareBlock = ktSrc.slice(ktSrc.indexOf('private fun shareTextScript('), ktSrc.indexOf('private fun performSharePhoto('));
    assert.ok(!ktShareBlock.includes('resolveShareablePhotoUri'), 'android.kt shareTextScript must not save .js via photo gallery fallback');
    assert.ok(swiftSrc.includes('private func isBridgeProjectActive(_ store: StateStore)'), 'ios.swift isBridgeProjectActive must take StateStore');
    assert.ok(swiftSrc.includes('presentFileShareSheet'), 'ios.swift must share scripts via presentFileShareSheet instead of photo-only helper');
    assert.ok(swiftSrc.includes('maxLinkScriptBytes') && ktSrc.includes('MAX_LINK_SCRIPT_BYTES'), 'native #s= decode must enforce size caps');
  } finally {
    URL.createObjectURL = origCreateObjUrl;
    URL.revokeObjectURL = origRevokeObjUrl;
    h.cleanup();
  }
});
