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
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {deflateRawSync, inflateRawSync} from 'node:zlib';

import {
  S4B_MIGRATED_HANDLERS,
  readHostSource,
  stageWebHostModule,
} from './_test_host_loader.mjs';
import {readStudioJsx} from './_test_studio_source.mjs';
import {
  bookmarkStorageKey,
  onBookmarkChange,
  saveBookmarkView,
  selectBookmark,
} from '../src/lib/bookmarks.mjs';
import {
  closeCreateDialog,
  compilePastedScript,
  loadStarterScript,
  openCreateDialog,
  setCreateMediaWorkflow,
  setCreatePromptWorkflow,
} from '../src/lib/create_controller.mjs';
import {
  canonicalPatchKey,
  isPatchPrefix,
  reconcilePatchSequence,
  restoreVersion,
  undoVersion,
} from '../src/lib/history.mjs';
import {onEditResult} from '../src/lib/edit_dispatch.mjs';
import {clearNavSessionCache, pushLocalNavEntry} from '../src/lib/navigation.mjs';
import {loadDemoById, openFromUrl, openModelFromUrl} from '../src/lib/scene_open.mjs';
import {
  closeScriptModal,
  downloadScript,
  notifyScriptModalDiskChange,
  openScriptModal,
  recompileScript,
  reloadScriptFromDisk,
} from '../src/lib/script_controller.mjs';
import {
  MAX_LINK_SCRIPT_BYTES,
  PUBLIC_STUDIO_URL,
  canShareBridgeEntry,
  decodeBase64UrlToUtf8,
  decodeSceneLinkPayload,
  encodeSceneLinkPayload,
  shareLink,
} from '../src/lib/share_link.mjs';
import {bootStudio, stopHostEventListener, subscribeHostEvents} from '../src/lib/studio_boot.mjs';
import {resetStudioControllerState, sctx, setStudioRuntimeAdapter, sreg} from '../src/lib/studio_store.mjs';
import {fitsUtf8Bytes, parseHttpUrl, utf8ByteLength} from '../src/lib/url_utils.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_ROOT = path.resolve(__dirname, '..');

function makeAdapter({
  hostHandlers = {},
  fetchFn = null,
  platform = 'web',
  initialLoc = {
    pathname: '/three-live/studio/',
    search: '',
    hash: '',
    origin: 'https://example.github.io',
    href: 'https://example.github.io/three-live/studio/',
    state: null,
  },
} = {}) {
  const state = new Map();
  const hostCalls = [];
  const copied = [];
  const toasts = [];
  let loc = {...initialLoc};

  resetStudioControllerState();
  clearNavSessionCache();
  sctx.platform = platform;
  sctx.initialized = true;
  sctx.origin = initialLoc.origin || '';
  sctx.href = initialLoc.href || '';
  sctx.baseHref = initialLoc.href || '';
  sctx.defaultBridgeUrl = 'http://127.0.0.1:4310';

  const router = {
    location: () => loc,
    pushLocation: (o) => {
      loc = {...loc, ...(o || {})};
    },
    replaceLocation: (o) => {
      loc = {...loc, ...(o || {})};
    },
    onLocationChange: () => () => {},
  };

  setStudioRuntimeAdapter({
    read: (k) => state.get(k),
    write: (k, v) => {
      state.set(k, v);
      if (k === 'toastMessage' && v) toasts.push(String(v));
      if (k === 'editRevision' && hostHandlers['studio.host.dispatchSceneEdit']) {
        const raw = state.get('editPayload');
        if (typeof raw === 'string' && raw) {
          queueMicrotask(async () => {
            try {
              const patch = JSON.parse(raw);
              const r = await hostHandlers['studio.host.dispatchSceneEdit']({patch});
              onEditResult(r || {});
            } catch { /* ignore */ }
          });
        }
      }
    },
    batch: (fn) => fn(),
    router,
    writeClipboard: async (text) => {
      copied.push(String(text));
    },
    fetch: (url, init) => {
      if (!fetchFn) throw new Error(`Unexpected fetch: ${url}`);
      return fetchFn(String(url), init || {});
    },
    host: async (name, args = {}) => {
      hostCalls.push({name, args});
      if (hostHandlers[name]) return await hostHandlers[name](args);
      return {ok: true};
    },
    now: () => 1000,
  });

  return {
    state,
    hostCalls,
    copied,
    toasts,
    cleanup() {
      stopHostEventListener();
      resetStudioControllerState();
      clearNavSessionCache();
      setStudioRuntimeAdapter(null);
    },
  };
}

function toB64Url(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

test('history.mjs reconciles prefix undo, redo, cross-branch replay, canonical keys, and stops on error', async () => {
  assert.equal(isPatchPrefix(['a'], ['a', 'b']), true);
  assert.equal(isPatchPrefix(['a', 'b'], ['a']), false);
  assert.equal(isPatchPrefix(['x'], ['a', 'b']), false);

  const dispatched = [];
  let depth = 2;
  let failOnTarget = '';
  const env = makeAdapter({
    hostHandlers: {
      'studio.host.dispatchSceneEdit': ({patch}) => {
        dispatched.push(patch);
        if (patch.op === 'undo') {
          depth = Math.max(0, depth - 1);
          return {applied: true, undoDepth: depth};
        }
        if (patch.target === failOnTarget) {
          return {applied: false, error: 'Missing mesh', undoDepth: depth};
        }
        depth += 1;
        return {applied: true, undoDepth: depth};
      },
    },
  });
  try {
    const pA = {op: 'remove', target: 'A'};
    const pB = {op: 'remove', target: 'B'};
    const pC = {op: 'remove', target: 'C'};
    // Undo suffix [A, B] -> [A]
    let r = await reconcilePatchSequence([pA], ['A'], ['A', 'B'], 2);
    assert.equal(r.error, '');
    assert.equal(r.undoDepth, 1);
    assert.deepEqual(dispatched.map((p) => p.op), ['undo']);

    // Redo suffix [A] -> [A, C]
    dispatched.length = 0;
    r = await reconcilePatchSequence([pA, pC], ['A', 'C'], ['A'], 1);
    assert.equal(r.error, '');
    assert.equal(r.undoDepth, 2);
    assert.deepEqual(dispatched, [{op: 'remove', target: 'C', autoAccept: true}]);

    // Cross-branch [A, C] -> [B] (undos all then replays B)
    dispatched.length = 0;
    r = await reconcilePatchSequence([pB], ['B'], ['A', 'C'], 2);
    assert.equal(r.error, '');
    assert.equal(r.undoDepth, 1);
    assert.deepEqual(dispatched.map((p) => p.op + ':' + (p.target || '')), ['undo:', 'undo:', 'remove:B']);

    // Stops on error
    dispatched.length = 0;
    failOnTarget = 'A';
    r = await reconcilePatchSequence([pA, pC], ['A', 'C'], ['B'], 1);
    assert.equal(r.error, 'Missing mesh');
    assert.deepEqual(dispatched.map((p) => p.op + ':' + (p.target || '')), ['undo:', 'remove:A']);
  } finally {
    env.cleanup();
  }
});

test('history.mjs restoreVersion handles local reloadBase, bridge canonical-key match, and undoVersion parentId walk', async () => {
  const applyArgs = [];
  const edits = [];
  const restored = [];
  const env = makeAdapter({
    hostHandlers: {
      'studio.host.snapshot': (args) => {
        if (args.op === 'localRestorePlan' && args.versionId === 'v1') {
          return {
            found: true,
            undoDepth: 0,
            sameBase: false,
            hasBaseCode: true,
            targetPatches: [],
            targetPatchKeys: [],
            prevPatchKeys: [],
          };
        }
        if (args.op === 'localRestorePlan' && args.versionId === '') {
          // Host returns sorted-key JSON (like iOS JSONSerialization .sortedKeys) while server uses insertion order.
          return {
            found: false,
            undoDepth: 1,
            activeBridgePendingPatches: ['{"op":"remove","target":"Lamp_A"}'],
          };
        }
        if (args.op === 'applyLocalRestore') {
          applyArgs.push(args);
          return {ok: true, undoDepth: 0};
        }
        return {ok: true};
      },
      'studio.host.dispatchSceneEdit': ({patch}) => {
        edits.push(patch);
        return {applied: true, undoDepth: patch.op === 'undo' ? 0 : 1};
      },
    },
    fetchFn: async (url, init) => {
      if (url.endsWith('/versions/v2/restore') && init.method === 'POST') {
        assert.equal(sctx.isRestoringVersion, true, 'must guard SSE events while restoring');
        return new Response(
          JSON.stringify({
            project: {
              glbUrl: '/files/model.glb',
              pendingPatches: [{target: 'Lamp_A', op: 'remove'}],
            },
          }),
          {status: 200},
        );
      }
      return new Response(JSON.stringify({error: 'not found'}), {status: 404});
    },
  });
  sreg.applyProject = async (proj, base, preserveView) => {
    restored.push({proj, base, preserveView});
  };
  try {
    // Local restore across different base code triggers reloadBase: true
    env.state.set('bridgeConnected', false);
    await restoreVersion('v1');
    assert.deepEqual(applyArgs, [{op: 'applyLocalRestore', versionId: 'v1', reloadBase: true}]);
    assert.equal(env.toasts.at(-1), 'Restored v1');

    // Bridge restore with identical patch serialized in different key order performs 0 edits!
    env.state.set('bridgeConnected', true);
    env.state.set('bridgeUrl', 'http://127.0.0.1:4310');
    env.state.set('hasModel', true);
    env.state.set('modelUrl', 'http://127.0.0.1:4310/files/model.glb');
    await restoreVersion('v2');
    assert.equal(sctx.isRestoringVersion, false);
    assert.equal(edits.length, 0, 'canonical key comparison must avoid redundant undo/redo');
    assert.equal(restored.length, 1);
    assert.equal(restored[0].preserveView, true);

    // undoVersion follows parentId to v1 instead of sibling v2
    applyArgs.length = 0;
    env.state.set('bridgeConnected', false);
    env.state.set('versions', [
      {id: 'v1', parentId: null, active: false},
      {id: 'v2', parentId: 'v1', active: false},
      {id: 'v3', parentId: 'v1', active: true},
    ]);
    await undoVersion();
    assert.equal(applyArgs.length, 1);
    assert.equal(applyArgs[0].versionId, 'v1');

    // undoVersion with no parentId falls back to raw patch undo when undoDepth > 0
    edits.length = 0;
    env.state.set('versions', [{id: 'v1', parentId: null, active: true}]);
    sctx.localPatchUndoDepth = 1;
    await undoVersion();
    assert.deepEqual(edits, [{op: 'undo'}]);
  } finally {
    env.cleanup();
  }
});

test('bookmarks.mjs handles onBookmarkChange clamping, Android walk-omit, and saveBookmarkView via threeLive.readCamera', async () => {
  const savedPrefs = [];
  const bridgePosts = [];
  const env = makeAdapter({
    platform: 'android',
    hostHandlers: {
      'threeLive.readCamera': () => ({
        orbit: '45deg 75deg 6m',
        target: '1m 2m 3m',
        fovDeg: 55,
        lensShift: 0.12,
        navigationMode: 'walkthrough',
        walkPose: {eyePosition: [1.5, 1.25, -3.2], yawDeg: 42, pitchDeg: -4, eyeHeight: 1.25},
      }),
      'studio.host.savePref': (args) => {
        savedPrefs.push(args);
        return {ok: true};
      },
    },
    fetchFn: async (url, init) => {
      if (url.endsWith('/project/bookmarks') && init.method === 'POST') {
        const body = JSON.parse(init.body);
        bridgePosts.push(body);
        return new Response(JSON.stringify({ok: true, savedBookmarks: [body]}), {status: 200});
      }
      return new Response('{}', {status: 404});
    },
  });
  try {
    sctx.loadedDemoId = 'studio-house';
    assert.equal(bookmarkStorageKey(), 'bookmarks.studio-house');

    onBookmarkChange({name: 'Kitchen', lensShift: 0.9});
    assert.equal(env.state.get('activeBookmark'), 'Kitchen');
    assert.equal(env.state.get('cameraLensShift'), 0.35);

    onBookmarkChange({name: 'Living', lensShift: true});
    assert.equal(env.state.get('activeBookmark'), 'Living');
    assert.equal(env.state.get('cameraLensShift'), 0.35, 'boolean lensShift must be ignored');

    // Empty name toasts
    await saveBookmarkView('   ');
    assert.match(env.toasts.at(-1), /Enter a name/i);

    // Local walkthrough save preserves walkPose.eyePosition verbatim (does NOT double-add eyeHeight!)
    env.state.set('navigation', 'walkthrough');
    env.state.set('walkFov', 68);
    env.state.set('cameraLensShift', 0.15);
    await saveBookmarkView('  Foyer  ');
    assert.equal(savedPrefs.length, 1);
    assert.equal(savedPrefs[0].key, 'bookmarks.studio-house');
    const saved = JSON.parse(savedPrefs[0].value);
    assert.equal(saved.length, 1);
    assert.equal(saved[0].name, 'Foyer');
    assert.deepEqual(saved[0].eyePosition, [1.5, 1.25, -3.2]);
    assert.equal(saved[0].eyeHeight, 1.25);
    assert.equal(saved[0].fovDeg, 68);
    assert.equal(saved[0].lensShift, 0.15);

    // Select saved walk bookmark on Android omits orbit/target when eyePosition is present
    env.hostCalls.length = 0;
    selectBookmark('foyer');
    const camEv = env.hostCalls.find((c) => c.name === 'studio.host.viewport' && c.args.op === 'bookmarkCamera');
    assert.ok(camEv);
    assert.equal(camEv.args.embedded, false);
    assert.equal(camEv.args.action.orbit, undefined);
    assert.equal(camEv.args.action.target, undefined);
    assert.deepEqual(camEv.args.action.eyePosition, [1.5, 1.25, -3.2]);

    // Saved walk bookmark without eyePosition falls back to orbit
    sctx.savedBookmarks = [{name: 'LegacyWalk', navigation: 'walkthrough', orbit: '10deg 80deg 5m'}];
    selectBookmark('LegacyWalk');
    assert.equal(env.state.get('navigation'), 'orbit');

    // Bridge save posts to /project/bookmarks and updates existing name in place
    env.state.set('bridgeConnected', true);
    env.state.set('bridgeUrl', 'http://127.0.0.1:4310');
    await saveBookmarkView('Foyer');
    assert.equal(bridgePosts.length, 1);
    assert.equal(bridgePosts[0].name, 'Foyer');
  } finally {
    env.cleanup();
  }
});

test('share_link.mjs encodes z:, decodes legacy b: strict UTF-8 without atob/TextDecoder, and enforces limits', async () => {
  const sample = 'const title = "Café 🏠 日本語";\nscene.add(new THREE.Mesh());';
  const b64 = toB64Url(Buffer.from(sample, 'utf8'));
  assert.equal(decodeBase64UrlToUtf8(b64), sample);
  assert.throws(() => decodeBase64UrlToUtf8('abc!'), /Invalid base64url/);
  assert.throws(() => decodeBase64UrlToUtf8('a'), /Invalid base64url/);
  // Overlong 2-byte UTF-8 (0xC0 0xAF) and UTF-16 surrogate (0xED 0xA0 0x80) must be rejected
  assert.throws(() => decodeBase64UrlToUtf8(toB64Url([0xc0, 0xaf])), /Invalid UTF-8/);
  assert.throws(() => decodeBase64UrlToUtf8(toB64Url([0xed, 0xa0, 0x80])), /Invalid UTF-8/);
  assert.throws(() => decodeBase64UrlToUtf8(toB64Url([0xf4, 0x90, 0x80, 0x80])), /Invalid UTF-8/);

  assert.equal(canShareBridgeEntry('src/scene.js', [{path: 'src/scene.js'}, {path: 'src/patches.js'}]), true);
  assert.equal(canShareBridgeEntry('src/scene.js', [{path: 'src/scene.js'}, {path: 'src/helper.js'}]), false);
  assert.equal(canShareBridgeEntry('model.glb', []), false);

  let shareMeta = {undoDepth: 0, loadedDemoId: '', isUnmodifiedDemo: false, activeDirectSource: '', sourceTooLarge: false, activeModelConfigUrl: ''};
  const env = makeAdapter({
    hostHandlers: {
      'threeLive.encodeSceneLink': ({code}) => {
        const raw = Buffer.from(code, 'utf8');
        if (raw.byteLength > MAX_LINK_SCRIPT_BYTES) throw new Error('Scene exceeds 128 KB.');
        return {payload: 'z:' + toB64Url(deflateRawSync(raw)), byteLength: raw.byteLength};
      },
      'threeLive.decodeSceneLink': ({payload}) => {
        const buf = inflateRawSync(Buffer.from(payload.slice(2), 'base64url'));
        return {code: buf.toString('utf8'), byteLength: buf.byteLength};
      },
      'studio.host.openScene': (a) => (a.op === 'shareMeta' ? shareMeta : {ok: true}),
    },
    fetchFn: async (url) => {
      if (url.endsWith('/files/src/scene.js')) return new Response('const x = 1;', {status: 200});
      return new Response('', {status: 404});
    },
  });
  try {
    const z = await encodeSceneLinkPayload(sample);
    assert.ok(z.startsWith('z:'));
    assert.equal(await decodeSceneLinkPayload(z), sample);
    assert.equal(await decodeSceneLinkPayload('b:' + b64), sample);
    await assert.rejects(() => decodeSceneLinkPayload('x:123'), /Unknown shared link/);
    await assert.rejects(() => encodeSceneLinkPayload('a'.repeat(MAX_LINK_SCRIPT_BYTES + 1)), /exceeds 128 KB/);

    // Demo link on native uses PUBLIC_STUDIO_URL
    sctx.platform = 'ios';
    shareMeta = {...shareMeta, loadedDemoId: 'espresso', isUnmodifiedDemo: true, undoDepth: 0};
    env.state.set('activeDemoId', 'espresso');
    await shareLink();
    assert.equal(env.copied.at(-1), PUBLIC_STUDIO_URL + '#p=espresso');
    assert.equal(env.toasts.at(-1), 'Copied demo link');

    // Inline script with pending fast patches warns in toast
    sctx.platform = 'web';
    sctx.localPatchUndoDepth = 2;
    shareMeta = {undoDepth: 2, loadedDemoId: '', isUnmodifiedDemo: false, activeDirectSource: 'const x = 2;', sourceTooLarge: false, activeModelConfigUrl: ''};
    await shareLink();
    assert.ok(env.copied.at(-1).startsWith('https://example.github.io/three-live/studio/#s=z:'));
    assert.match(env.toasts.at(-1), /fast patches are not included/);

    // Remote https:// model + config URL
    sctx.localPatchUndoDepth = 0;
    shareMeta = {undoDepth: 0, loadedDemoId: '', isUnmodifiedDemo: false, activeDirectSource: '', sourceTooLarge: false, activeModelConfigUrl: 'https://cdn.example.com/a.studio.json'};
    env.state.set('modelUrl', 'https://cdn.example.com/a.glb');
    await shareLink();
    assert.equal(
      env.copied.at(-1),
      'https://example.github.io/three-live/studio/?model=' +
        encodeURIComponent('https://cdn.example.com/a.glb') +
        '&config=' +
        encodeURIComponent('https://cdn.example.com/a.studio.json'),
    );

    // Single-file bridge scene fetched from /files/...
    env.state.set('activeDemoId', '');
    env.state.set('hasModel', true);
    env.state.set('modelUrl', 'http://127.0.0.1:4310/files/model.glb');
    env.state.set('bridgeConnected', true);
    env.state.set('bridgeUrl', 'http://127.0.0.1:4310');
    env.state.set('entryFile', 'src/scene.js');
    env.state.set('sourceFiles', [{path: 'src/scene.js'}]);
    await shareLink();
    assert.ok(env.copied.at(-1).includes('#s=z:'));
  } finally {
    env.cleanup();
  }
});

test('create_controller.mjs handles open/close, workflow toggles, starter script, compilePastedScript, and mobile 200 KB cap', async () => {
  const lifecycleRestores = [];
  const filePosts = [];
  const env = makeAdapter({
    hostHandlers: {
      'studio.host.snapshot': (a) => (a.op === 'closePending' ? {restored: true, loadedDemoId: 'prev'} : {ok: true}),
    },
    fetchFn: async (url, init) => {
      if (url.endsWith('/manifest.json')) {
        return new Response(JSON.stringify([{id: 'espresso', file: 'espresso.js', title: 'Espresso'}]), {status: 200});
      }
      if (url.endsWith('/espresso.js')) {
        return new Response('scene.add(new THREE.Mesh());', {status: 200});
      }
      if (url.endsWith('/project/files') && init.method === 'POST') {
        filePosts.push(JSON.parse(init.body));
        return new Response(JSON.stringify({project: {title: 'Updated'}}), {status: 200});
      }
      return new Response('', {status: 404});
    },
  });
  sreg.syncLifecycleFromRestore = (r) => lifecycleRestores.push(r);
  sreg.applyProject = async () => {};
  try {
    env.state.set('hasModel', true);
    openCreateDialog({tab: 'paste'});
    assert.equal(env.state.get('createModalOpen'), true);
    assert.equal(env.state.get('createModalIntent'), 'replace');
    assert.equal(env.state.get('createTab'), 'paste');

    setCreateMediaWorkflow('architecture');
    assert.equal(env.state.get('createMediaWorkflow'), 'architecture');
    setCreatePromptWorkflow('architecture');
    assert.equal(env.state.get('createPromptWorkflow'), 'architecture');
    setCreatePromptWorkflow('bogus');
    assert.equal(env.state.get('createPromptWorkflow'), 'general');

    await loadStarterScript();
    assert.equal(env.state.get('createPasteFilename'), 'espresso.js');
    assert.match(env.state.get('createPasteCode'), /THREE\.Mesh/);

    // Empty script rejected
    env.state.set('createPasteCode', '');
    await compilePastedScript({code: '   '});
    assert.match(env.state.get('createError'), /Paste a Three\.js script/i);

    // Bridge replace posts to /project/files
    env.state.set('bridgeConnected', true);
    env.state.set('bridgeUrl', 'http://127.0.0.1:4310');
    await compilePastedScript({filename: 'custom', code: 'const ok = 1;'});
    assert.equal(filePosts.length, 1);
    assert.equal(filePosts[0].path, 'custom.js');
    assert.equal(env.state.get('createModalOpen'), false);

    // Mobile 256 KB serialized JSON IPC cap on local compilePastedScript
    sctx.platform = 'ios';
    env.state.set('bridgeConnected', false);
    openCreateDialog({intent: 'create', tab: 'paste'});
    await compilePastedScript({filename: 'big.js', code: 'x'.repeat(262_000)});
    assert.equal(env.state.get('createPasteBusy'), false);
    assert.match(env.state.get('createError'), /256 KB/);

    // closeCreateDialog restores pending snapshot and clears flags
    await closeCreateDialog();
    assert.equal(env.state.get('createModalOpen'), false);
    assert.equal(lifecycleRestores.length, 1);
  } finally {
    env.cleanup();
  }
});

test('script_controller.mjs handles open/close, stale reqGen, disk change, reload, recompile, and downloadScript', async () => {
  const savedFiles = [];
  const filePosts = [];
  let diskContent = 'const v = 1;';
  let releaseFirstFetch;
  const firstFetchGate = new Promise((r) => {
    releaseFirstFetch = r;
  });
  let fetchCount = 0;

  const env = makeAdapter({
    hostHandlers: {
      'studio.host.files.save': (a) => {
        savedFiles.push(a);
        return {ok: true};
      },
      'studio.host.openScene': (a) => (a.op === 'shareMeta' ? {activeDirectSource: 'const local = 1;'} : {ok: true}),
      'studio.host.snapshot': (a) => (a.op === 'closePending' ? {restored: true} : {ok: true}),
    },
    fetchFn: async (url, init) => {
      if (init.method === 'POST' && url.endsWith('/project/files')) {
        filePosts.push(JSON.parse(init.body));
        return new Response(JSON.stringify({project: {title: 'Edited'}}), {status: 200});
      }
      if (url.endsWith('/files/src/scene.js')) {
        fetchCount += 1;
        if (fetchCount === 1) await firstFetchGate;
        return new Response(diskContent, {status: 200});
      }
      return new Response('', {status: 404});
    },
  });
  sreg.applyProject = async () => {};
  try {
    // Stale openScriptModal response is ignored after closeScriptModal
    env.state.set('bridgeConnected', true);
    env.state.set('bridgeUrl', 'http://127.0.0.1:4310');
    env.state.set('entryFile', 'src/scene.js');
    const p1 = openScriptModal({path: 'src/scene.js'});
    await closeScriptModal();
    releaseFirstFetch();
    await p1;
    assert.equal(env.state.get('scriptModalOpen'), false);
    assert.equal(env.state.get('scriptModalCode'), undefined);

    // Fresh open loads bridge file
    await openScriptModal({path: 'src/scene.js'});
    assert.equal(env.state.get('scriptModalCode'), 'const v = 1;');

    // Disk change while clean auto-updates; while dirty sets flag
    diskContent = 'const v = 2;';
    await notifyScriptModalDiskChange('http://127.0.0.1:4310');
    assert.equal(env.state.get('scriptModalCode'), 'const v = 2;');
    assert.equal(env.state.get('scriptModalDiskChanged'), false);

    env.state.set('scriptModalCode', 'const edited = true;');
    diskContent = 'const v = 3;';
    await notifyScriptModalDiskChange('http://127.0.0.1:4310');
    assert.equal(env.state.get('scriptModalDiskChanged'), true);
    assert.equal(env.state.get('scriptModalCode'), 'const edited = true;');

    // reloadScriptFromDisk pulls v3 and clears dirty flag
    await reloadScriptFromDisk();
    assert.equal(env.state.get('scriptModalCode'), 'const v = 3;');
    assert.equal(env.state.get('scriptModalDiskChanged'), false);

    // downloadScript sanitizes leaf path and calls studio.host.files.save
    await downloadScript({filename: '../../evil/my scene.js', code: 'const v = 3;'});
    assert.equal(savedFiles.length, 1);
    assert.equal(savedFiles[0].filename, 'my scene.js');
    assert.equal(savedFiles[0].text, 'const v = 3;');

    // recompileScript on bridge posts /project/files
    await recompileScript({code: 'const v = 4;'});
    assert.equal(filePosts.length, 1);
    assert.equal(filePosts[0].content, 'const v = 4;');
    assert.equal(env.state.get('scriptModalOpen'), false);

    // Local recompileScript calls executeInline (without prevInline) and enforces mobile 256 KB JSON IPC cap
    env.state.set('bridgeConnected', false);
    await openScriptModal({});
    assert.equal(env.state.get('scriptModalCode'), 'const local = 1;');
    sctx.platform = 'android';
    await recompileScript({code: 'x'.repeat(262_000)});
    assert.match(env.state.get('scriptModalError'), /256 KB/);
    sctx.platform = 'web';
    await recompileScript({code: 'const local = 2;'});
    const execCall = env.hostCalls.find((c) => c.name === 'studio.host.openScene' && c.args.op === 'executeInline');
    assert.ok(execCall);
    assert.equal(execCall.args.code, 'const local = 2;');
    assert.equal('prevInline' in execCall.args, false, 'executeInline must omit prevInline');
  } finally {
    env.cleanup();
  }
});

test('S4a audit nit regressions: empty [] host, hostEventListener teardown, and hashLoadGen after refreshCurrentLocalNavSnapshot', async () => {
  // 1. Empty [] brackets rejected by parseAuthority / parseHttpUrl
  assert.equal(parseHttpUrl('http://[]:4310'), null);
  assert.equal(parseHttpUrl('https://[]/model.glb'), null);
  assert.ok(parseHttpUrl('http://[::1]:4310'), 'valid IPv6 loopback still allowed');

  // 2. subscribeHostEvents: stale unsubscribe must not clobber newer subscription
  const unsubs = [];
  const env = makeAdapter({
    hostHandlers: {
      'studio.host.snapshot': (a) => {
        if (a.op === 'capture' && env.onCapture) return env.onCapture(a);
        return {ok: true};
      },
      'studio.host.openScene': (a) => {
        if (env.onOpenScene) return env.onOpenScene(a);
        return {ok: true};
      },
    },
    fetchFn: async () => new Response('scene.add(new THREE.Mesh());', {status: 200}),
  });
  try {
    let active = 0;
    setStudioRuntimeAdapter({
      ...{
        read: (k) => env.state.get(k),
        write: (k, v) => env.state.set(k, v),
        batch: (fn) => fn(),
        onHostEvent: () => {
          active += 1;
          let removed = false;
          const u = () => {
            if (!removed) {
              removed = true;
              active -= 1;
            }
          };
          unsubs.push(u);
          return u;
        },
      },
      host: async (name, args = {}) => {
        env.hostCalls.push({name, args});
        if (name === 'studio.host.snapshot' && args.op === 'capture' && env.onCapture) return env.onCapture(args);
        if (name === 'studio.host.openScene' && env.onOpenScene) return env.onOpenScene(args);
        return {ok: true};
      },
    });
    subscribeHostEvents();
    assert.equal(active, 1);
    subscribeHostEvents();
    assert.equal(active, 1, 're-subscribing replaces previous listener');
    // Stale unsubscribe must not clobber the newer subscription.
    unsubs[0]();
    assert.equal(active, 1, 'stale unsub must not affect active listener');
    assert.ok(typeof sctx.hostEventUnsub === 'function', 'newer hostEventUnsub remains registered');
    stopHostEventListener();
    assert.equal(active, 0);

    // 2a. Post-boot unmount + remount in the same JS realm re-subscribes studio.event.
    sctx.initialized = true;
    sctx.booted = true;
    subscribeHostEvents();
    assert.equal(active, 1);
    stopHostEventListener();
    assert.equal(active, 0);
    assert.equal(sctx.initialized, true);
    await bootStudio();
    assert.equal(active, 1, 'remount after post-boot unmount must re-subscribe');
    stopHostEventListener();
    assert.equal(active, 0);

    // 2b. Unmount during in-flight bootStudio() + remount does not drop or double-subscribe.
    resetStudioControllerState();
    let resolveFirstInit;
    let initCalls = 0;
    let inflightActive = 0;
    setStudioRuntimeAdapter({
      read: (k) => env.state.get(k),
      write: (k, v) => env.state.set(k, v),
      batch: (fn) => fn(),
      onHostEvent: () => {
        inflightActive += 1;
        let removed = false;
        return () => {
          if (!removed) {
            removed = true;
            inflightActive -= 1;
          }
        };
      },
      host: async (name) => {
        if (name === 'studio.host.init') {
          initCalls += 1;
          if (initCalls === 1) {
            return new Promise((r) => {
              resolveFirstInit = r;
            });
          }
          return {
            alreadyInitialized: true,
            platform: 'ios',
            origin: '',
            href: '',
            baseHref: '',
            isHostedCrossOrigin: false,
            defaultBridgeUrl: 'http://127.0.0.1:4310',
          };
        }
        return {ok: true};
      },
    });
    const firstBoot = bootStudio();
    assert.equal(sctx.initialized, true);
    stopHostEventListener();
    assert.equal(sctx.initialized, false, 'unmount during in-flight boot clears initialized');
    await bootStudio();
    assert.equal(sctx.booted, true);
    assert.equal(inflightActive, 1, 'remounted boot must subscribe exactly once');
    resolveFirstInit({
      alreadyInitialized: false,
      platform: 'ios',
      origin: '',
      href: '',
      baseHref: '',
      isHostedCrossOrigin: false,
      defaultBridgeUrl: 'http://127.0.0.1:4310',
      prefs: {},
    });
    await firstBoot;
    assert.equal(inflightActive, 1, 'aborted first boot resolving must not double-subscribe');
    stopHostEventListener();
    assert.equal(inflightActive, 0);

    // Restore adapter for section 3.
    const env3 = makeAdapter({
      hostHandlers: {
        'studio.host.snapshot': (a) => (a.op === 'capture' && env.onCapture ? env.onCapture(a) : {ok: true}),
        'studio.host.openScene': (a) => (env.onOpenScene ? env.onOpenScene(a) : {ok: true}),
      },
      fetchFn: async () => new Response('scene.add(new THREE.Mesh());', {status: 200}),
    });
    env.state = env3.state;

    // 3. hashLoadGen bump during await refreshCurrentLocalNavSnapshot() aborts openModelFromUrl / loadDemoById / openFromUrl
    env.state.set('hasModel', true);
    env.state.set('title', 'Current');
    await pushLocalNavEntry();
    const opened = [];
    env.onOpenScene = (a) => {
      if (a.op === 'openModel' || a.op === 'openScript') opened.push(a);
      return {ok: true};
    };
    env.onCapture = () => {
      sctx.hashLoadGen += 1;
      return {ok: true};
    };
    sctx.demoCatalog = [{id: 'espresso', file: 'espresso.js', title: 'Espresso', subtitle: ''}];
    assert.equal(await openModelFromUrl('https://example.com/a.glb', false, {silentToast: true}), false);
    assert.equal(await loadDemoById('espresso', false), false);
    await openFromUrl('https://example.com/b.glb');
    assert.equal(opened.length, 0, 'stale loads must abort after refreshCurrentLocalNavSnapshot');
  } finally {
    env.cleanup();
  }
});

test('S4b lockstep handler parity: 17 removed handlers absent across src/ and studio.host.files.save registered on W/A/I', () => {
  const collect = (platform, pat) => new Set([...readHostSource(platform, STUDIO_ROOT).matchAll(pat)].map((m) => m[1]));
  const w = collect('web', /['"](studio(?:\.host)?\.[A-Za-z0-9_.]+)['"]\s*:\s*\{/g);
  const a = collect('android', /register(?:Async)?\(\s*"(studio(?:\.host)?\.[A-Za-z0-9_.]+)"/g);
  const i = collect('ios', /register(?:Async)?\(\s*"(studio(?:\.host)?\.[A-Za-z0-9_.]+)"/g);

  assert.equal(S4B_MIGRATED_HANDLERS.length, 17);
  const jsx = readStudioJsx(STUDIO_ROOT);
  for (const h of S4B_MIGRATED_HANDLERS) {
    assert.equal(w.has(h), false, `web must not register ${h}`);
    assert.equal(a.has(h), false, `android must not register ${h}`);
    assert.equal(i.has(h), false, `ios must not register ${h}`);
    assert.equal(jsx.includes(h), false, `JSX must not call removed ${h}`);
  }
  assert.equal(w.has('studio.host.files.save'), true, 'web must register studio.host.files.save');
  assert.equal(a.has('studio.host.files.save'), true, 'android must register studio.host.files.save');
  assert.equal(i.has('studio.host.files.save'), true, 'ios must register studio.host.files.save');
  assert.deepEqual([...w].sort(), [...a].sort());
  assert.deepEqual([...a].sort(), [...i].sort());
});

test('S4b audit: utf8ByteLength Boa chunked path matches Buffer.byteLength and fitsUtf8Bytes catches JSON escape expansion', () => {
  const prevTe = globalThis.TextEncoder;
  // Build strings > 20 KB including multi-byte UTF-8, surrogate pair split across 8192 boundary, and lone surrogates.
  const splitEmoji = 'a'.repeat(8191) + '🏠' + 'b'.repeat(8190) + '日本語' + 'é'.repeat(2000);
  const loneSurr = 'x'.repeat(8190) + '\uD800' + 'y'.repeat(100) + '\uDC00' + 'z'.repeat(10_000);
  const cases = ['', 'hello', 'Café 🏠 日本語', 'k'.repeat(25_000), splitEmoji, loneSurr];
  try {
    for (const s of cases) {
      assert.equal(utf8ByteLength(s), Buffer.byteLength(s, 'utf8'));
    }
    // Disable TextEncoder to exercise Boa chunked encodeURIComponent + split('%') path (<= 8192 per chunk).
    globalThis.TextEncoder = undefined;
    for (const s of cases) {
      assert.equal(utf8ByteLength(s), Buffer.byteLength(s, 'utf8'), `Boa mismatch for len=${s.length}`);
    }
    // Dense JSON escapes: '"\n' * 80_000 is 160,000 raw chars, expands to ~320,000 bytes after JSON.stringify.
    const dense = '"\n'.repeat(80_000);
    assert.equal(fitsUtf8Bytes(dense, 256 * 1024), true);
    assert.equal(fitsUtf8Bytes(JSON.stringify({code: dense}), 256 * 1024), false);
  } finally {
    globalThis.TextEncoder = prevTe;
  }
});

test('S4b audit: decodeBase64UrlToUtf8 rejects malformed padding and routes large legacy b: to decodeLegacyB64 without atob', async () => {
  for (const bad of ['YQ=', 'YQ===', '====', 'Y===', '=', 'Y=Q=']) {
    assert.throws(() => decodeBase64UrlToUtf8(bad), /Invalid base64url/, `should reject ${bad}`);
  }
  assert.equal(decodeBase64UrlToUtf8('YQ=='), 'a');
  assert.equal(decodeBase64UrlToUtf8('YWE='), 'aa');

  // Without atob/TextDecoder (Boa), > 4096-char b: payload delegates to studio.host.openScene {op: 'decodeLegacyB64'}.
  const prevAtob = globalThis.atob;
  const prevTd = globalThis.TextDecoder;
  const big = 'const s = "🏠";\n'.repeat(1600); // > 20 KB
  const bigB64 = toB64Url(Buffer.from(big, 'utf8'));
  const delegated = [];
  const env = makeAdapter({
    platform: 'android',
    hostHandlers: {
      'studio.host.openScene': (a) => {
        if (a.op === 'decodeLegacyB64') {
          delegated.push(a.payload.length);
          return {code: Buffer.from(a.payload, 'base64url').toString('utf8')};
        }
        return {ok: true};
      },
    },
  });
  try {
    globalThis.atob = undefined;
    globalThis.TextDecoder = undefined;
    // Small payload still decodes via bounded pure-JS loop (<= 4096 chars)
    assert.equal(decodeBase64UrlToUtf8(toB64Url(Buffer.from('Café 🏠', 'utf8'))), 'Café 🏠');
    // Direct large inline call is guarded against Boa's 10k loop limit
    assert.throws(() => decodeBase64UrlToUtf8(bigB64), /inline decode limit/);
    // decodeSceneLinkPayload delegates to host decodeLegacyB64
    const decoded = await decodeSceneLinkPayload('b:' + bigB64);
    assert.equal(decoded, big);
    assert.deepEqual(delegated, [bigB64.length]);
  } finally {
    globalThis.atob = prevAtob;
    globalThis.TextDecoder = prevTd;
    env.cleanup();
  }
});

test('S4b audit: recompileScript and compilePastedScript clear busy and roll back via closePending on host rejection', async () => {
  const closed = [];
  const restoredCalls = [];
  const env = makeAdapter({
    hostHandlers: {
      'studio.host.snapshot': (a) => {
        if (a.op === 'closePending') {
          closed.push(a.kinds);
          return {restored: true};
        }
        return {ok: true};
      },
      'studio.host.openScene': (a) => {
        if (a.op === 'executeInline') throw new Error('IPC executeInline failed');
        if (a.op === 'openScript') throw new Error('IPC openScript failed');
        return {ok: true};
      },
    },
  });
  sreg.syncLifecycleFromRestore = (r) => restoredCalls.push(r);
  try {
    await recompileScript({code: 'const x = 1;'});
    assert.equal(env.state.get('scriptModalBusy'), false);
    assert.match(env.state.get('scriptModalError'), /IPC executeInline failed/);
    assert.deepEqual(closed.at(-1), ['script']);

    await compilePastedScript({filename: 'bad.js', code: 'const y = 2;'});
    assert.equal(env.state.get('createPasteBusy'), false);
    assert.match(env.state.get('createError'), /IPC openScript failed/);
    assert.deepEqual(closed.at(-1), ['paste']);
    assert.equal(restoredCalls.length, 2);

    // Dense escaped payload (160 KB raw < 256 KB, ~320 KB after JSON.stringify) rejected on mobile before IPC
    sctx.platform = 'ios';
    await recompileScript({code: '"\n'.repeat(80_000)});
    assert.equal(env.state.get('scriptModalBusy'), false);
    assert.match(env.state.get('scriptModalError'), /256 KB/);
    await compilePastedScript({filename: 'dense.js', code: '"\n'.repeat(80_000)});
    assert.equal(env.state.get('createPasteBusy'), false);
    assert.match(env.state.get('createError'), /256 KB/);
  } finally {
    env.cleanup();
  }
});

test('S4b audit: canonicalPatchKey handles 40-level nesting, shared DAG objects, and cycles without throwing', () => {
  // Shared DAG object (not a cycle) still canonicalizes cleanly
  const shared = {b: 1, a: 2};
  assert.equal(canonicalPatchKey({y: shared, x: shared}), '{"x":{"a":2,"b":1},"y":{"a":2,"b":1}}');

  // 40-level nested object falls back cleanly instead of hitting Boa's 64-frame limit
  let deep = {leaf: 1};
  for (let i = 0; i < 40; i++) deep = {next: deep};
  const deepKey = canonicalPatchKey(deep);
  assert.equal(typeof deepKey, 'string');
  assert.ok(deepKey.includes('"leaf":1'));

  // Cyclic object falls back cleanly without throwing
  const cyc = {name: 'loop'};
  cyc.self = cyc;
  assert.equal(typeof canonicalPatchKey(cyc), 'string');
});

test('S4b audit: stale non-bridge openScriptModal ignores shareMeta after closeScriptModal', async () => {
  let releaseMeta;
  const metaGate = new Promise((r) => {
    releaseMeta = r;
  });
  const env = makeAdapter({
    hostHandlers: {
      'studio.host.openScene': async (a) => {
        if (a.op === 'shareMeta') {
          await metaGate;
          return {activeDirectSource: 'const stale = 1;'};
        }
        return {ok: true};
      },
    },
  });
  try {
    env.state.set('bridgeConnected', false);
    const p = openScriptModal({});
    await closeScriptModal();
    releaseMeta();
    await p;
    assert.equal(env.state.get('scriptModalOpen'), false);
    assert.equal(env.state.get('scriptModalCode'), undefined);
  } finally {
    env.cleanup();
  }
});

test('S4b audit: studio.host.files.save sanitizes filenames and allowlists mimeType on web, with matching helpers on Android/iOS', async () => {
  const {pathToFileURL} = await import('node:url');
  const staged = stageWebHostModule({studioRoot: STUDIO_ROOT, prefix: 'studio-s4b-save-'});
  try {
    const {decodeLegacyB64Payload, sanitizeSaveFilename, sanitizeSaveMimeType} = await import(
      pathToFileURL(path.join(staged.hostDir, 'web', 'utils.mjs')).href
    );
    assert.equal(sanitizeSaveFilename('../evil.js'), 'evil.js');
    assert.equal(sanitizeSaveFilename('/'), 'scene.js');
    assert.equal(sanitizeSaveFilename('\\'), 'scene.js');
    assert.equal(sanitizeSaveFilename('.htaccess'), 'htaccess');
    assert.equal(sanitizeSaveFilename('...'), 'scene.js');
    assert.equal(sanitizeSaveFilename('a\0b\nc:d.js'), 'abc_d.js');
    const longName = 'x'.repeat(300) + '.js';
    const capped = sanitizeSaveFilename(longName);
    assert.equal(capped.length, 128);
    assert.ok(capped.endsWith('.js'));

    assert.equal(sanitizeSaveMimeType('text/plain; charset=utf-8'), 'text/plain;charset=utf-8');
    assert.equal(sanitizeSaveMimeType('text/html\r\nX-Bad: 1'), 'text/javascript;charset=utf-8');
    assert.equal(sanitizeSaveMimeType('application/json'), 'application/json');

    const b64 = toB64Url(Buffer.from('hello 🏠', 'utf8'));
    assert.deepEqual(decodeLegacyB64Payload(b64, MAX_LINK_SCRIPT_BYTES), {code: 'hello 🏠'});
    assert.ok(decodeLegacyB64Payload('bad!', MAX_LINK_SCRIPT_BYTES).error);
  } finally {
    staged.cleanup();
  }

  for (const platform of ['android', 'ios']) {
    const src = readHostSource(platform, STUDIO_ROOT);
    assert.ok(src.includes('sanitizeSaveFilename'), `${platform} missing sanitizeSaveFilename`);
    assert.ok(src.includes('decodeLegacyB64'), `${platform} missing decodeLegacyB64`);
  }
});

test('native demo catalog survives alreadyInitialized remount and falls back to demoScenes state', async () => {
  const sampleDemos = [
    {
      id: 'espresso',
      file: 'espresso.js',
      thumb: 'thumb-espresso.jpg',
      tag: 'PBR · Product',
      name: 'Espresso',
      description: 'Espresso machine',
      aliases: ['artifact'],
      featured: true,
    },
  ];
  const openCalls = [];
  const env = makeAdapter({
    hostHandlers: {
      'studio.host.init': () => ({
        alreadyInitialized: true,
        platform: 'ios',
        origin: '',
        href: '',
        baseHref: '',
        isHostedCrossOrigin: false,
        defaultBridgeUrl: 'http://127.0.0.1:4310',
        bundledDemos: sampleDemos,
      }),
      'studio.host.openScene': (args) => {
        openCalls.push(args);
        if (args.op === 'loadDemoSource') return {code: 'scene.add(new THREE.Mesh());'};
        return {ok: true};
      },
    },
  });
  try {
    // 1. alreadyInitialized carrying bundledDemos hydrates sctx.demoCatalog.
    sctx.initialized = false;
    await bootStudio();
    assert.equal(sctx.platform, 'ios');
    assert.equal(sctx.demoCatalog.length, 1);
    assert.equal(await loadDemoById('espresso', false), true);
    assert.equal(openCalls[0].op, 'loadDemoSource');
    assert.equal(openCalls[0].id, 'espresso');

    // 2. Empty sctx.demoCatalog on native falls back to StateStore demoScenes.
    openCalls.length = 0;
    sctx.demoCatalog = [];
    env.state.set('demoScenes', JSON.stringify(sampleDemos));
    assert.equal(await loadDemoById('espresso', false), true);
    assert.equal(openCalls[0].op, 'loadDemoSource');
    assert.equal(sctx.demoCatalog.length, 1);

    // 3. Null studio.host.init infers platform from sys.platform and hydrates from demoScenes.
    openCalls.length = 0;
    stopHostEventListener();
    sctx.initialized = false;
    sctx.booted = false;
    sctx.platform = 'web';
    sctx.demoCatalog = [];
    env.state.set('sys.platform', 'ios');
    env.state.set('demoScenes', JSON.stringify(sampleDemos));
    setStudioRuntimeAdapter({
      read: (k) => env.state.get(k),
      write: (k, v) => env.state.set(k, v),
      host: async (name, args) => {
        if (name === 'studio.host.init') return null;
        if (name === 'studio.host.openScene') {
          openCalls.push(args);
          if (args.op === 'loadDemoSource') return {code: 'scene.add(new THREE.Mesh());'};
          return {ok: true};
        }
        return {ok: true};
      },
    });
    await bootStudio();
    assert.equal(sctx.platform, 'ios');
    assert.equal(await loadDemoById('espresso', false), true);
    assert.equal(openCalls[0].op, 'loadDemoSource');

    // 4. Early tap before bootStudio finishes still resolves native platform & demoScenes.
    openCalls.length = 0;
    sctx.platform = 'web';
    sctx.demoCatalog = [];
    env.state.set('sys.platform', 'ios');
    env.state.set('demoScenes', JSON.stringify(sampleDemos));
    assert.equal(await loadDemoById('espresso', false), true);
    assert.equal(sctx.platform, 'ios');
    assert.equal(openCalls[0].op, 'loadDemoSource');
  } finally {
    env.cleanup();
  }

  // 5. Both Android and iOS alreadyInitialized replies include bundledDemos.
  for (const platform of ['android', 'ios']) {
    const src = readHostSource(platform, STUDIO_ROOT);
    const matches = src.match(/"bundledDemos"/g) || [];
    assert.ok(
      matches.length >= 2,
      `${platform} host must include bundledDemos in both fresh and alreadyInitialized init replies (found ${matches.length})`,
    );
  }
});
