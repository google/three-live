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
import {pathToFileURL} from 'node:url';

import {
  DEFAULT_STUDIO_ROOT,
  S5B_HOST_PRIMITIVES,
  S5B_MIGRATED_HANDLERS,
  createMockBlobs,
  createMockSecureStorage,
  dispatchFetchWithAetherOptions,
  readHostSource,
  stageWebHostModule,
} from './_test_host_loader.mjs';
import {
  loadSampleAduDrawings,
  pickCreateFiles,
  pickFiles,
  removeCreateFile,
  submitCreateFiles,
  submitCreateFromMedia,
  submitCreateFromPrompt,
} from '../src/lib/create_files.mjs';
import {
  cancelDirectMediaBuild,
  clearPendingImage,
  resolveCurrentSource,
  runDirectEdit,
  sendEdit,
} from '../src/lib/direct_edit.mjs';
import {
  beginSceneCompileWait,
  cancelSceneCompileWait,
  dispatchSceneEdit,
  notifySceneCompileResult,
  onEditResult,
  setEditStep,
  updateRunningStep,
} from '../src/lib/edit_dispatch.mjs';
import {
  extractAllowedHostFromEndpoint,
  makeUniqueBlobPlaceholder,
  normalizeAllowedHost,
} from '../src/lib/llm_providers.mjs';
import {
  extractJsBlockLocal,
  readBlobUtf8Chunked,
  writeTextToBlob,
} from '../src/lib/llm_prompts.mjs';
import {clearNavSessionCache} from '../src/lib/navigation.mjs';
import {photorealRender} from '../src/lib/photo_render.mjs';
import {exportModel, setRoomPreview} from '../src/lib/scene_actions.mjs';
import {saveDirectSettings} from '../src/lib/settings_controller.mjs';
import {openOnPhone} from '../src/lib/share_link.mjs';
import {dispatchHostEvent} from '../src/lib/studio_boot.mjs';
import {resetStudioControllerState, sctx, setStudioRuntimeAdapter, sreg} from '../src/lib/studio_store.mjs';
import {isAllowedDirectEndpoint, parseHttpUrl} from '../src/lib/url_utils.mjs';
import {formatSizeReadout, formatXrTraitsSummary, refreshModelSizeFromBounds} from '../src/lib/viewer_state.mjs';

const TINY_PNG_BYTES = new Uint8Array(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  ),
);

const RETIRED_S5B_HOST_PRIMITIVES = [
  'studio.host.dispatchSceneEdit',
  'studio.host.setBridgeMeta',
  'studio.host.getBridgeContextMeta',
  'studio.host.handleBridgeEvent',
  'studio.host.consumePointerMods',
  'studio.host.applySelectionDom',
  'studio.host.syncTitle',
  'studio.host.camera',
  'studio.host.photo',
  'studio.host.drainEvents',
  'studio.host.openUrl',
];

function makeEnv({platform = 'web', initial = {}, hostHandlers = {}, fetchHandler = null, picker = null} = {}) {
  const state = new Map(Object.entries(initial));
  const hostCalls = [];
  const toasts = [];
  const blobs = createMockBlobs({platform});
  const secureStorage = createMockSecureStorage({getOrigin: () => 'http://127.0.0.1:4310'});

  resetStudioControllerState();
  clearNavSessionCache();
  sctx.platform = platform;
  sctx.initialized = true;
  sctx.booted = true;
  sctx.origin = 'http://127.0.0.1:4310';
  sctx.href = 'http://127.0.0.1:4310/';
  sctx.baseHref = 'http://127.0.0.1:4310/';
  sctx.defaultBridgeUrl = 'http://127.0.0.1:4310';

  const aether = {
    read: (k) => state.get(k),
    write: (k, v) => {
      state.set(k, v);
      if (k === 'toastMessage' && v) toasts.push(String(v));
    },
    batch: (fn) => fn(),
    blobs,
    secureStorage,
    device: {
      showFilePicker: async (opts) => (picker ? picker(opts) : []),
    },
  };

  const baseFetch =
    fetchHandler ||
    (async () =>
      new Response(JSON.stringify({error: 'unmocked'}), {
        status: 404,
        headers: {'Content-Type': 'application/json'},
      }));

  setStudioRuntimeAdapter({
    aether,
    read: aether.read,
    write: aether.write,
    batch: aether.batch,
    blobs,
    secureStorage,
    device: aether.device,
    host: async (name, args) => {
      const a = args || {};
      const argBytes = Buffer.byteLength(JSON.stringify(a), 'utf8');
      if (argBytes > 262_144) {
        throw new RangeError(`Aether.host(${name}) args exceed 262144 JSON bytes (${argBytes})`);
      }
      hostCalls.push({name, args: a});
      let result;
      if (hostHandlers[name]) {
        result = await hostHandlers[name](a);
      } else if (name === 'studio.host.text.extractJsBlock' && a.op === 'extractLlmText') {
        const b = await blobs.read(a.blobId);
        const raw = b ? JSON.parse(await b.text()) : {};
        let text = '';
        if (a.provider === 'gemini') {
          text = ((raw.candidates?.[0]?.content?.parts) || []).map((p) => p.text || '').join('');
        } else if (a.provider === 'anthropic') {
          text = (raw.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('');
        } else {
          text = raw.choices?.[0]?.message?.content || '';
        }
        const byteLength = Buffer.byteLength(text, 'utf8');
        if (byteLength > 16_384) {
          const h = await blobs.register(text, {mimeType: 'text/plain', name: 'llm-reply.txt'});
          const withText = {text, blobId: h.blobId, byteLength: h.byteLength};
          result = Buffer.byteLength(JSON.stringify(withText), 'utf8') <= 240_000
            ? withText
            : {text: '', blobId: h.blobId, byteLength: h.byteLength};
        } else {
          result = {text, blobId: '', byteLength};
        }
      } else if (name === 'studio.host.text.extractJsBlock') {
        let input = String(a.text || '');
        if (a.blobId) {
          const b = await blobs.read(a.blobId);
          if (!b) result = {error: 'Blob not found'};
          else input = await b.text();
        }
        if (!result) {
          const extracted = extractJsBlockLocal(input);
          const h = await blobs.register(extracted, {mimeType: 'text/javascript', name: 'extracted.js'});
          const withText = {blobId: h.blobId, byteLength: h.byteLength, found: Boolean(extracted), text: extracted};
          result = Buffer.byteLength(JSON.stringify(withText), 'utf8') <= 240_000
            ? withText
            : {blobId: h.blobId, byteLength: h.byteLength, found: Boolean(extracted), text: ''};
        }
      } else if (name === 'studio.host.text.readBlob') {
        const b = await blobs.read(a.blobId);
        if (!b) {
          result = {error: 'Blob not found'};
        } else {
          const buf = Buffer.from(await b.arrayBuffer());
          const offset = Math.max(0, Math.min(buf.length, Math.floor(Number(a.offset) || 0)));
          const maxBytes = Math.max(1, Math.min(240 * 1024, Math.floor(Number(a.maxBytes) || 240 * 1024)));
          let end = Math.min(buf.length, offset + maxBytes);
          while (true) {
            const rep = {
              text: buf.subarray(offset, end).toString('utf8'),
              offset,
              byteLength: end - offset,
              totalBytes: buf.length,
              done: end >= buf.length,
            };
            if (end <= offset + 1 || Buffer.byteLength(JSON.stringify(rep), 'utf8') <= 240_000) {
              result = rep;
              break;
            }
            end = offset + Math.max(1, Math.floor((end - offset) / 2));
          }
        }
      } else if (name === 'studio.host.text.writeBlob') {
        const chunk = Buffer.from(String(a.text || ''), 'utf8');
        let combined = chunk;
        if (a.appendToBlobId) {
          const prev = await blobs.read(a.appendToBlobId);
          combined = Buffer.concat([Buffer.from(await prev.arrayBuffer()), chunk]);
        }
        const h = await blobs.register(combined, {mimeType: String(a.mimeType || 'text/plain'), name: String(a.name || 'text.txt')});
        result = {blobId: h.blobId, byteLength: h.byteLength, mimeType: h.mimeType};
      } else {
        result = {ok: true};
      }
      const resBytes = Buffer.byteLength(JSON.stringify(result === undefined ? null : result), 'utf8');
      if (resBytes > 262_144) {
        throw new RangeError(`Aether.host(${name}) result exceeds 262144 JSON bytes (${resBytes})`);
      }
      return result;
    },
    fetch: async (url, init) => {
      if (init && typeof init.body === 'string') {
        const bodyBytes = Buffer.byteLength(init.body, 'utf8');
        if (bodyBytes > 262_144) {
          throw new RangeError(`http.fetch body exceeds 262144 UTF-8 bytes (${bodyBytes})`);
        }
      }
      return dispatchFetchWithAetherOptions(baseFetch, url, init, {secureStorage, blobs});
    },
    subscribe: () => () => {},
  });

  return {
    state,
    hostCalls,
    toasts,
    blobs,
    secureStorage,
    cleanup() {
      setStudioRuntimeAdapter(null);
      resetStudioControllerState();
      clearNavSessionCache();
    },
  };
}

function withLocalStorage(t) {
  const prevLs = globalThis.localStorage;
  const lsMap = new Map();
  globalThis.localStorage = {
    getItem: (k) => (lsMap.has(k) ? lsMap.get(k) : null),
    setItem: (k, v) => lsMap.set(k, String(v)),
    removeItem: (k) => lsMap.delete(k),
  };
  t.after(() => {
    if (prevLs === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = prevLs;
  });
  return lsMap;
}

function listFilesRecursive(dir, out = []) {
  for (const ent of fs.readdirSync(dir, {withFileTypes: true})) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) listFilesRecursive(full, out);
    else out.push(full);
  }
  return out;
}

test('edit_dispatch: dispatchSceneEdit/onEditResult, supersede, undoDepth, editSteps ids, compile waiter', async (t) => {
  const env = makeEnv({initial: {versions: []}});
  t.after(() => env.cleanup());

  setEditStep('Step A', 'running');
  updateRunningStep('Step A updated');
  setEditStep('Step B', 'running');
  const steps = env.state.get('editSteps');
  assert.equal(steps.length, 2);
  assert.equal(steps[0].status, 'done');
  assert.equal(steps[0].message, 'Step A updated');
  assert.ok(steps[0].id && steps[1].id && steps[0].id !== steps[1].id, 'steps carry distinct ids');

  const p1 = dispatchSceneEdit({op: 'color', target: 'Box', color: '#ff0000'});
  assert.equal(env.state.get('editRevision'), 1);
  const p2 = dispatchSceneEdit({op: 'color', target: 'Box', color: '#00ff00'});
  assert.equal(env.state.get('editRevision'), 2);
  await assert.rejects(p1, /Superseded/);

  onEditResult({applied: true, op: 'color', undoDepth: 2});
  const receipt = await p2;
  assert.deepEqual(receipt, {applied: true, op: 'color', error: '', undoDepth: 2});
  assert.equal(sctx.localPatchUndoDepth, 2);
  assert.equal(env.state.get('canUndo'), true);

  const w1 = beginSceneCompileWait(5000);
  notifySceneCompileResult(true);
  assert.deepEqual(await w1, {ok: true, error: ''});

  const w2 = beginSceneCompileWait(5000);
  cancelSceneCompileWait('Stopped');
  assert.deepEqual(await w2, {ok: false, error: 'Stopped', cancelled: true});
});

test('direct_edit: clearPendingImage, cancelDirectMediaBuild preserves bridge isEditing, Tier 1 & Tier 2 chunked blob', async (t) => {
  withLocalStorage(t);
  let llmMode = 'tier1';
  const patchPosts = [];
  const filePosts = [];
  const executed = [];
  let hugeBlobId = '';
  const hugeScript = '// ' + 'x'.repeat(260_000) + '\nscene.add(new THREE.Mesh());\n';

  const env = makeEnv({
    platform: 'web',
    initial: {
      hasModel: true,
      backendMode: 'direct',
      directProvider: 'openai',
      directApiKey: 'sk-oa-test',
      entryFile: 'scene.js',
      editSpeedMode: 'fast',
      promptText: 'paint box red',
    },
    hostHandlers: {
      'studio.host.openScene': (a) => {
        if (a.op === 'resolveSource') {
          if (llmMode === 'tier2-huge') return {code: '', blobId: hugeBlobId, owned: true};
          return {code: 'scene.add(new THREE.Mesh());', blobId: '', owned: false};
        }
        if (a.op === 'executeScript') {
          executed.push(a);
          queueMicrotask(() => notifySceneCompileResult(true));
          return {ok: true};
        }
        return {ok: true};
      },
      'studio.host.snapshot': (a) => (a.op === 'pushLocalVersion' ? {ok: true} : {ok: true}),
      'threeLive.readCamera': async () => ({orbit: '0deg 75deg 4m', target: '0m 0m 0m', fovDeg: 38}),
    },
    fetchHandler: async (url, init) => {
      const u = String(url);
      if (u.endsWith('/project/patches')) {
        patchPosts.push(JSON.parse(String(init.body)));
        return new Response(JSON.stringify({ok: true, project: {versions: []}}), {status: 200});
      }
      if (u.includes('/project/files?rebuild=1')) {
        filePosts.push(JSON.parse(String(init.body)));
        return new Response(JSON.stringify({ok: true, project: {title: 'Updated'}}), {status: 200});
      }
      const rawBody = init.body instanceof Blob ? await init.body.text() : String(init.body);
      const body = JSON.parse(rawBody);
      if (llmMode === 'tier1') {
        return new Response(
          JSON.stringify({choices: [{message: {content: JSON.stringify({op: 'remove', target: 'Box', summary: 'Remove box'})}}]}),
          {status: 200},
        );
      }
      assert.ok(init.body instanceof Blob, 'Tier 2 > 240 KB request spilled to bodyBlobId');
      assert.ok(body.messages[1].content.includes('x'.repeat(1000)), 'Tier 2 receives chunk-read huge source');
      return new Response(
        JSON.stringify({choices: [{message: {content: '```js\nscene.add(new THREE.Group());\n```'}}]}),
        {status: 200},
      );
    },
  });
  t.after(() => env.cleanup());

  await saveDirectSettings();

  // clearPendingImage releases BlobHandle.
  const img = await env.blobs.register(TINY_PNG_BYTES, {mimeType: 'image/png', name: 'ref.png'});
  sctx.pendingImageBlobId = img.blobId;
  sctx.pendingImageName = 'ref.png';
  env.state.set('directPendingImage', 'ref.png');
  clearPendingImage();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(env.state.get('directPendingImage'), '');
  assert.ok(env.blobs.released.has(img.blobId));

  // cancelDirectMediaBuild must NOT clobber isEditing during an active bridge edit.
  env.state.set('isEditing', true);
  cancelDirectMediaBuild(true);
  assert.equal(env.state.get('isEditing'), true);

  // Offline/unconfigured sendEdit opens backendModalOpen.
  env.state.set('isEditing', false);
  sctx.directHasKey = false;
  sctx.directHasKeys = {openai: false};
  await sendEdit();
  assert.equal(env.state.get('backendModalOpen'), true);

  // Restore key and run Tier 1 local fast patch.
  env.state.set('directApiKey', 'sk-oa-test');
  env.state.set('backendModalOpen', false);
  await saveDirectSettings();
  const tier1Run = runDirectEdit('paint box red', [{mesh: 'Box', hitX: 0, hitY: 0, hitZ: 0}], 'fast');
  for (let i = 0; i < 40 && !sctx.pendingEditPromise; i++) await new Promise((r) => setTimeout(r, 5));
  onEditResult({applied: true, op: 'remove', undoDepth: 1});
  await tier1Run;
  assert.equal(env.state.get('isEditing'), false);
  assert.equal(env.state.get('canUndo'), true);
  assert.ok(env.hostCalls.some((c) => c.name === 'studio.host.snapshot' && c.args.op === 'pushLocalVersion'));

  // Tier 2 with > 200 KB owned blobId reads chunked text, compiles, persists to bridge, and releases blob.
  llmMode = 'tier2-huge';
  const hb = await env.blobs.register(hugeScript, {mimeType: 'text/javascript', name: 'scene.js'});
  hugeBlobId = hb.blobId;
  const resolved = await resolveCurrentSource();
  assert.equal(resolved.blobId, hugeBlobId);
  assert.equal(resolved.owned, true);

  env.state.set('backendMode', 'bridge');
  env.state.set('bridgeConnected', true);
  env.state.set('bridgeStatus', 'connected');
  env.state.set('bridgeUrl', 'http://127.0.0.1:4310');
  sctx.localOverrideSession = false;
  const prevApply = sreg.applyProject;
  sreg.applyProject = async () => {};
  try {
    await runDirectEdit('replace with group', [], 'full');
  } finally {
    sreg.applyProject = prevApply;
  }
  assert.equal(executed.length, 1);
  assert.equal(filePosts.length, 1);
  assert.ok(filePosts[0].files[0].content.includes('THREE.Group'));
  assert.ok(env.blobs.released.has(hugeBlobId), 'owned source blobId released in finally');
});

test('create_files & direct_media: pick/remove/submit, sample ADU, prompt & native PDF renderPages + blob cleanup', async (t) => {
  withLocalStorage(t);
  let nextPicked = [];
  const opened = [];
  const renderedPdfs = [];
  let llmTurn = 0;

  const env = makeEnv({
    platform: 'android',
    initial: {
      backendMode: 'direct',
      directProvider: 'openai',
      directApiKey: 'sk-oa-2',
    },
    picker: async () => nextPicked,
    hostHandlers: {
      'studio.host.openScene': async (a) => {
        if (a.op === 'openBlob' || a.op === 'openGltfBundle') {
          opened.push(a);
          return {ok: true};
        }
        if (a.op === 'executeScript') {
          queueMicrotask(() => notifySceneCompileResult(true));
          return {ok: true};
        }
        if (a.op === 'readAsset') {
          if (a.path === 'samples/pacific-adu/manifest.json') {
            return {text: JSON.stringify({sheets: [{file: 'plan.png', mimeType: 'image/png'}]})};
          }
          if (a.path === 'samples/pacific-adu/plan.png') {
            const h = await env.blobs.register(TINY_PNG_BYTES, {mimeType: 'image/png', name: 'plan.png'});
            return {...h, name: 'plan.png'};
          }
          return {text: '---\ntitle: Arch\n---\nAlways use meters.'};
        }
        return {ok: true};
      },
      'studio.host.pdf.renderPages': async (a) => {
        renderedPdfs.push(a);
        const p = await env.blobs.register(TINY_PNG_BYTES, {mimeType: 'image/png', name: 'page-1.png'});
        return {pages: [{...p, width: 600, height: 800, mimeType: 'image/png'}]};
      },
      'studio.host.image.prepare': async () => {
        const h = await env.blobs.register(TINY_PNG_BYTES, {mimeType: 'image/png', name: 'resized.png'});
        return {...h, width: 512, height: 512};
      },
      'threeLive.capturePhoto': async () => {
        const h = await env.blobs.register(TINY_PNG_BYTES, {mimeType: 'image/png', name: 'vp.png'});
        return {...h, width: 512, height: 512};
      },
      'studio.host.snapshot': () => ({ok: true}),
    },
    fetchHandler: async () => {
      llmTurn += 1;
      const content = llmTurn % 2 === 1 ? '```js\nscene.add(new THREE.Mesh());\n```' : 'NO_CHANGES';
      return new Response(JSON.stringify({choices: [{message: {content}}]}), {status: 200});
    },
  });
  t.after(() => env.cleanup());
  await saveDirectSettings();

  // pickCreateFiles + removeCreateFile releases BlobHandle.
  const imgH = await env.blobs.register(TINY_PNG_BYTES, {mimeType: 'image/png', name: 'sketch.png'});
  nextPicked = [imgH];
  await pickCreateFiles({kind: 'media'});
  assert.equal(env.state.get('createMediaFiles').length, 1);
  const entryId = env.state.get('createMediaFiles')[0].id;
  removeCreateFile({kind: 'media', id: entryId});
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(env.state.get('createMediaFiles').length, 0);
  assert.ok(env.blobs.released.has(imgH.blobId));

  // pickFiles (model) + submitCreateFiles opens multi-file .gltf bundle.
  const gltfH = await env.blobs.register('{"asset":{"version":"2.0"}}', {mimeType: 'model/gltf+json', name: 'a.gltf'});
  const binH = await env.blobs.register(new Uint8Array([1, 2, 3, 4]), {mimeType: 'application/octet-stream', name: 'a.bin'});
  nextPicked = [gltfH, binH];
  await pickCreateFiles({kind: 'open'});
  assert.equal(env.state.get('createQueuedFiles').length, 2);
  await submitCreateFiles();
  assert.ok(opened.some((o) => o.op === 'openGltfBundle' || o.op === 'openBlob'));
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(env.blobs.entries.size, 0, 'open bundle blobs cleaned up');

  // Direct pickFiles (single .glb).
  const glbH = await env.blobs.register(new Uint8Array([0x67, 0x6c, 0x54, 0x46]), {mimeType: 'model/gltf-binary', name: 'm.glb'});
  nextPicked = [glbH];
  await pickFiles({mode: 'model'});
  assert.ok(opened.some((o) => o.op === 'openBlob'));

  // loadSampleAduDrawings loads manifest + blob.
  await loadSampleAduDrawings();
  assert.equal(env.state.get('createMediaFiles').length, 1);
  assert.equal(env.state.get('createMediaWorkflow'), 'architecture');
  removeCreateFile({kind: 'media', id: env.state.get('createMediaFiles')[0].id});
  await new Promise((r) => setTimeout(r, 5));

  // submitCreateFromPrompt builds a scene and leaves zero leaked blobs.
  llmTurn = 0;
  await submitCreateFromPrompt({prompt: 'Simple wooden chair'});
  assert.equal(env.state.get('createPromptBusy'), false);
  assert.equal(env.blobs.entries.size, 0);

  // submitCreateFromMedia with PDF on Android (OpenAI provider) calls pdf.renderPages and cleans all blobs.
  const pdfH = await env.blobs.register(new Uint8Array([0x25, 0x50, 0x44, 0x46]), {mimeType: 'application/pdf', name: 'sheet.pdf'});
  nextPicked = [pdfH];
  await pickCreateFiles({kind: 'media'});
  llmTurn = 0;
  await submitCreateFromMedia({prompt: 'Build house'});
  assert.equal(renderedPdfs.length, 1);
  assert.equal(env.state.get('createMediaBusy'), false);
  assert.equal(env.blobs.entries.size, 0, 'all PDF/page/resize/viewport blobs released');

  // 0-byte rejection releases nothing prematurely and surfaces error.
  const emptyH = await env.blobs.register(new Uint8Array(0), {mimeType: 'image/png', name: 'zero.png'});
  nextPicked = [emptyH];
  await pickCreateFiles({kind: 'media'});
  await submitCreateFromMedia({prompt: 'fail'});
  assert.match(String(env.state.get('createError')), /empty/i);
  assert.equal(env.state.get('createMediaBusy'), false);
});

test('openOnPhone, setRoomPreview, and exportModel(js) owned blobId cleanup', async (t) => {
  const saved = [];
  let ownedId = '';
  const env = makeEnv({
    platform: 'web',
    initial: {hasModel: true, title: 'My Cabin', entryFile: 'cabin.js', activeDemoId: 'house', phoneQrOpen: false},
    hostHandlers: {
      'studio.host.qr.encode': () => ({dataUrl: 'data:image/png;base64,QR'}),
      'studio.host.roomPreview.set': () => ({ok: true}),
      'studio.host.openScene': (a) => {
        if (a.op === 'shareMeta') return {loadedDemoId: 'house', isUnmodifiedDemo: true};
        if (a.op === 'resolveSource') return {code: '', blobId: ownedId, owned: true};
        return {ok: true};
      },
      'studio.host.files.save': (a) => {
        saved.push(a);
        return {ok: true};
      },
    },
  });
  t.after(() => env.cleanup());

  await openOnPhone();
  assert.equal(env.state.get('phoneQrOpen'), true);
  assert.equal(env.state.get('phoneQr'), 'data:image/png;base64,QR');
  await openOnPhone({forceOpen: true});
  assert.equal(env.state.get('phoneQrOpen'), true, 'forceOpen keeps the QR open');
  await openOnPhone();
  assert.equal(env.state.get('phoneQrOpen'), false);

  setRoomPreview({on: true});
  await new Promise((r) => setTimeout(r, 5));
  assert.ok(env.hostCalls.some((c) => c.name === 'studio.host.roomPreview.set' && c.args.on === true));

  const b = await env.blobs.register('console.log(1);', {mimeType: 'text/javascript', name: 'cabin.js'});
  ownedId = b.blobId;
  await exportModel('js');
  assert.equal(saved.length, 1);
  assert.equal(saved[0].blobId, ownedId);
  assert.equal(saved[0].filename, 'cabin.js');
  assert.ok(env.blobs.released.has(ownedId));
});

test('formatSizeReadout, formatXrTraitsSummary, and refreshModelSizeFromBounds', async (t) => {
  assert.equal(formatSizeReadout([0.5, 1.25, 0.08]), '50.0 cm × 1.25 m × 8.0 cm');
  assert.equal(formatSizeReadout(null), '');
  assert.deepEqual(formatXrTraitsSummary(null), {summary: '', physicsCount: 0});
  assert.deepEqual(
    formatXrTraitsSummary({physicsDynamic: 18, grab: 18, scale: 18, passThrough: 4, noCollider: 8}),
    {summary: '18 dynamic bodies · 18 grabbable & scalable · 4 tap-through · 8 non-colliding', physicsCount: 18},
  );
  assert.deepEqual(
    formatXrTraitsSummary({physicsDynamic: 1, physicsStatic: 2, grab: 1, scale: 0, triggers: 1}),
    {summary: '1 dynamic body · 2 static physics · 1 grabbable · 1 trigger', physicsCount: 1},
  );

  let nextBounds = {size: [3.4, 0.9, 3.4]};
  const env = makeEnv({
    platform: 'ios',
    initial: {hasModel: true, modelSize: ''},
    hostHandlers: {'threeLive.getBounds': () => nextBounds},
  });
  t.after(() => env.cleanup());

  const gen = sctx.viewBoundsGen;
  await refreshModelSizeFromBounds(gen);
  assert.equal(env.state.get('modelSize'), '3.40 m × 90.0 cm × 3.40 m');

  nextBounds = {size: [9, 9, 9]};
  sctx.viewBoundsGen += 1;
  await refreshModelSizeFromBounds(gen);
  assert.equal(env.state.get('modelSize'), '3.40 m × 90.0 cm × 3.40 m', 'stale bounds ignored');
});

test('web text_primitives: extractJsBlock, extractLlmText, readBlob UTF-8 boundary, writeBlob append/cap, pdf/qr/room', async (t) => {
  const staged = stageWebHostModule({studioRoot: DEFAULT_STUDIO_ROOT});
  const blobs = createMockBlobs({platform: 'web'});
  const prevWin = globalThis.window;
  globalThis.window = {
    location: {origin: 'http://127.0.0.1:4310', href: 'http://127.0.0.1:4310/'},
    Aether: {read: () => undefined, write() {}, batch: (f) => f(), blobs},
  };
  t.after(() => {
    staged.cleanup();
    if (prevWin === undefined) delete globalThis.window;
    else globalThis.window = prevWin;
  });

  const {textAndPdfPrimitiveHandlers: h} = await import(
    pathToFileURL(path.join(staged.hostDir, 'web', 'text_primitives.mjs')).href
  );

  // pdf.renderPages unsupported on Web.
  assert.deepEqual(h['studio.host.pdf.renderPages'].run({args: {}}), {unsupported: true, pages: []});

  // extractJsBlock fenced + stripFrontmatter.
  const ext = await h['studio.host.text.extractJsBlock'].run({
    args: {text: 'Intro\n```js\nconst a = 1;\n```\nOutro'},
  });
  assert.equal(ext.found, true);
  assert.equal(ext.text, 'const a = 1;');

  const fm = await h['studio.host.text.extractJsBlock'].run({
    args: {text: '---\nkey: val\n---\nBody text', stripFrontmatter: true},
  });
  assert.equal(fm.text, 'Body text');

  // extractLlmText for Gemini (thought filtered + SAFETY block), Anthropic, OpenAI.
  const gemOk = await blobs.register(
    JSON.stringify({candidates: [{content: {parts: [{thought: true, text: 'skip'}, {text: 'ok'}]}}]}),
    {mimeType: 'application/json'},
  );
  assert.equal((await h['studio.host.text.extractJsBlock'].run({args: {op: 'extractLlmText', provider: 'gemini', blobId: gemOk.blobId}})).text, 'ok');

  const gemSafe = await blobs.register(
    JSON.stringify({candidates: [{finishReason: 'SAFETY', content: {parts: []}}]}),
    {mimeType: 'application/json'},
  );
  assert.match((await h['studio.host.text.extractJsBlock'].run({args: {op: 'extractLlmText', provider: 'gemini', blobId: gemSafe.blobId}})).error, /SAFETY/);

  const anth = await blobs.register(
    JSON.stringify({content: [{type: 'text', text: 'hi '}, {type: 'tool_use'}, {type: 'text', text: 'there'}]}),
    {mimeType: 'application/json'},
  );
  assert.equal((await h['studio.host.text.extractJsBlock'].run({args: {op: 'extractLlmText', provider: 'anthropic', blobId: anth.blobId}})).text, 'hi there');

  const oa = await blobs.register(
    JSON.stringify({choices: [{message: {content: 'hello'}}]}),
    {mimeType: 'application/json'},
  );
  assert.equal((await h['studio.host.text.extractJsBlock'].run({args: {op: 'extractLlmText', provider: 'openai', blobId: oa.blobId}})).text, 'hello');

  // readBlob UTF-8 boundary alignment: 'ab' (2B) + 'é' (2B) + 'c' (1B) = 5B; maxBytes=3 backs up to 2B ('ab').
  const utf = await blobs.register('abéc', {mimeType: 'text/plain'});
  const c1 = await h['studio.host.text.readBlob'].run({args: {blobId: utf.blobId, offset: 0, maxBytes: 3}});
  assert.equal(c1.text, 'ab');
  assert.equal(c1.byteLength, 2);
  assert.equal(c1.done, false);
  const c2 = await h['studio.host.text.readBlob'].run({args: {blobId: utf.blobId, offset: 2, maxBytes: 10}});
  assert.equal(c2.text, 'éc');
  assert.equal(c2.done, true);

  // writeBlob append + 240 KiB cap.
  const w1 = await h['studio.host.text.writeBlob'].run({args: {text: 'hello ', mimeType: 'text/plain'}});
  const w2 = await h['studio.host.text.writeBlob'].run({args: {text: 'world', appendToBlobId: w1.blobId}});
  assert.equal(w2.byteLength, 11);
  const tooBig = await h['studio.host.text.writeBlob'].run({args: {text: 'a'.repeat(250 * 1024)}});
  assert.match(tooBig.error, /240 KB/i);
});

test('folded S5a nits: trailing empty port, control chars before trim, Kelvin sign, maxEdge < 1, stale photoRenderGen toast', async (t) => {
  // 1. url_utils isAllowedDirectEndpoint & llm_providers normalizeAllowedHost.
  assert.equal(isAllowedDirectEndpoint('https://example.com:'), false);
  assert.equal(isAllowedDirectEndpoint('http://[::1]:'), false);
  assert.equal(isAllowedDirectEndpoint('\nhttps://api.openai.com/v1'), false);
  assert.equal(isAllowedDirectEndpoint('https://api.openai.com/v1\t'), false);
  assert.equal(normalizeAllowedHost('\u212a.com'), '');
  assert.equal(normalizeAllowedHost('EXAMPLE.COM'), 'example.com');

  // 2. web media_primitives rebind & resize maxEdge < 1.
  const staged = stageWebHostModule({studioRoot: DEFAULT_STUDIO_ROOT});
  const blobs = createMockBlobs({platform: 'web'});
  const prevWin = globalThis.window;
  const lsMap = withLocalStorage(t);
  globalThis.window = {
    location: {origin: 'http://127.0.0.1:4310', href: 'http://127.0.0.1:4310/'},
    Aether: {read: () => undefined, write() {}, batch: (f) => f(), blobs},
  };
  t.after(() => {
    staged.cleanup();
    if (prevWin === undefined) delete globalThis.window;
    else globalThis.window = prevWin;
  });

  const {mediaPrimitiveHandlers} = await import(
    pathToFileURL(path.join(staged.hostDir, 'web', 'media_primitives.mjs')).href
  );
  lsMap.set('__aether_sec__::http://127.0.0.1:4310::studio.direct.openai', JSON.stringify({value: 'sk-1', allowedHosts: ['api.openai.com']}));
  for (const bad of ['https://example.com:', 'http://[::1]:', '\x07https://api.openai.com', 'https://\u212a.com']) {
    const r = await mediaPrimitiveHandlers['studio.host.keys.migrateLegacy'].run({
      args: {op: 'rebind', secretKey: 'studio.direct.openai', endpoint: bad},
    });
    assert.equal(r.ok, false, 'rebind must reject ' + JSON.stringify(bad));
  }
  const png = await blobs.register(TINY_PNG_BYTES, {mimeType: 'image/png', name: 'p.png'});
  const badResize = await mediaPrimitiveHandlers['studio.host.image.prepare'].run({
    args: {op: 'resize', blobId: png.blobId, maxEdge: 0.4},
  });
  assert.equal(Boolean(badResize.ok), false, 'resize must reject maxEdge < 1');

  // 3. photo_render stale photoRenderGen suppresses toast after releaseBlobSafe.
  const env = makeEnv({
    platform: 'web',
    initial: {
      photoOpen: true,
      backendMode: 'direct',
      photoProvider: 'openai',
      photoApiKey: 'sk-img-1',
    },
    hostHandlers: {
      'studio.host.image.prepare': async (a) => {
        if (a.op === 'extractJsonBase64') {
          const h = await env.blobs.register(TINY_PNG_BYTES, {mimeType: 'image/png', name: 'out.png'});
          return {...h};
        }
        return {ok: true};
      },
    },
    fetchHandler: async () =>
      new Response(JSON.stringify({data: [{b64_json: Buffer.from(TINY_PNG_BYTES).toString('base64')}]}), {
        status: 200,
        headers: {'Content-Type': 'application/json'},
      }),
  });
  t.after(() => env.cleanup());
  const srcB = await env.blobs.register(TINY_PNG_BYTES, {mimeType: 'image/png', name: 'src.png'});
  const prevReal = await env.blobs.register(TINY_PNG_BYTES, {mimeType: 'image/png', name: 'old.png'});
  sctx.photo3dBlobId = srcB.blobId;
  sctx.photoRealBlobId = prevReal.blobId;
  sctx.photoHasKey = true;
  sctx.photoHasKeys = {openai: true};
  await env.secureStorage.set('studio.photo.openai', 'sk-img-1', {allowedHosts: ['api.openai.com']});
  const origRelease = env.blobs.release.bind(env.blobs);
  env.blobs.release = async (id) => {
    if (id === prevReal.blobId) sctx.photoRenderGen += 1;
    return origRelease(id);
  };
  await photorealRender({});
  assert.equal(env.toasts.length, 0, 'stale photoRenderGen must suppress toast');
});

test('S5b final lockstep parity: 0/0/0 studio.*, 16/16/16 studio.host.*, 22/22/22 viewport ops, 0 Aether.host in TSX, <= 800L per file', () => {
  const srcDir = path.join(DEFAULT_STUDIO_ROOT, 'src');
  const expectedHost = new Set(S5B_HOST_PRIMITIVES);
  const hostFiles = {
    web: readHostSource('web'),
    android: readHostSource('android'),
    ios: readHostSource('ios'),
  };

  for (const [plat, text] of Object.entries(hostFiles)) {
    const studioRegRe =
      plat === 'web'
        ? /['"](studio\.(?!host\.)[A-Za-z0-9_.]+)['"]\s*:\s*\{/g
        : /register(?:Async|Sync)?\(\s*"(studio\.(?!host\.)[A-Za-z0-9_.]+)"/g;
    const studioMatches = new Set();
    let sm;
    while ((sm = studioRegRe.exec(text)) !== null) studioMatches.add(sm[1]);
    assert.equal(studioMatches.size, 0, plat + ' has unexpected studio.* handlers: ' + [...studioMatches].join(', '));

    const hostRegRe =
      plat === 'web'
        ? /['"](studio\.host\.[A-Za-z0-9_.]+)['"]\s*:\s*\{/g
        : /register(?:Async|Sync)?\(\s*"(studio\.host\.[A-Za-z0-9_.]+)"/g;
    const found = new Set();
    let m;
    while ((m = hostRegRe.exec(text)) !== null) found.add(m[1]);
    assert.deepEqual([...found].sort(), [...expectedHost].sort(), plat + ' studio.host.* mismatch');

    for (const h of S5B_MIGRATED_HANDLERS) {
      assert.equal(text.includes(h), false, plat + ' still contains migrated ' + h);
    }
    for (const r of RETIRED_S5B_HOST_PRIMITIVES) {
      assert.equal(text.includes(r), false, plat + ' still contains retired ' + r);
    }
    assert.equal(text.includes('readHostSecureKey'), false, plat + ' still contains readHostSecureKey');
    assert.equal(text.includes('readHostDirectApiKey'), false, plat + ' still contains readHostDirectApiKey');
  }

  // Native SDK helpers for HostEvents and serialized SecureStorageRegistry.
  assert.ok(hostFiles.android.includes('HostEvents.emit('), 'android must use HostEvents.emit');
  assert.ok(hostFiles.ios.includes('HostEvents.emit('), 'ios must use HostEvents.emit');
  for (const fn of ['migrateIfAbsent', 'rebindAllowedHosts', 'normalizeHost']) {
    assert.ok(
      hostFiles.android.includes(`SecureStorageRegistry.${fn}`),
      `android must use SecureStorageRegistry.${fn}`,
    );
    assert.ok(
      hostFiles.ios.includes(`SecureStorageRegistry.${fn}`) ||
        hostFiles.ios.includes(`SecureStorageRegistry.shared.${fn}`),
      `ios must use SecureStorageRegistry.${fn}`,
    );
  }
  assert.equal(
    hostFiles.android.includes('AndroidKeystoreSecureStorageBackend'),
    false,
    'android must not bypass SecureStorageRegistry lock with AndroidKeystoreSecureStorageBackend',
  );

  // Exact 22/22/22 studio.host.viewport op parity across Web, Android, and iOS.
  const webVpSrc = fs.readFileSync(path.join(srcDir, 'host_functions', 'web', 'viewport_handler.ts'), 'utf8');
  const andVpSrc = fs.readFileSync(path.join(srcDir, 'host_functions', 'android', 'ViewportHandler.kt'), 'utf8');
  const iosVpSrc = fs.readFileSync(path.join(srcDir, 'host_functions', 'ios', 'StudioViewportHandler.swift'), 'utf8');
  const collectQuotedList = (src, lineRe) => {
    const out = new Set();
    for (const m of src.matchAll(lineRe)) {
      for (const q of m[1].matchAll(/"([A-Za-z0-9_]+)"/g)) out.add(q[1]);
    }
    return out;
  };
  const webVpOps = new Set([...webVpSrc.matchAll(/\bop\s*===\s*'([A-Za-z0-9_]+)'/g)].map((m) => m[1]));
  const andVpOps = collectQuotedList(andVpSrc, /^\s*("(?:[A-Za-z0-9_]+)"(?:\s*,\s*"(?:[A-Za-z0-9_]+)")*)\s*->/gm);
  const iosVpOps = collectQuotedList(iosVpSrc, /^\s*case\s+("(?:[A-Za-z0-9_]+)"(?:\s*,\s*"(?:[A-Za-z0-9_]+)")*)\s*:/gm);
  assert.equal(webVpOps.size, 22, 'expected 22 web viewport ops, got ' + [...webVpOps].sort().join(', '));
  assert.deepEqual([...andVpOps].sort(), [...webVpOps].sort(), 'android studio.host.viewport ops mismatch');
  assert.deepEqual([...iosVpOps].sort(), [...webVpOps].sort(), 'ios studio.host.viewport ops mismatch');

  // Zero Aether.host( calls in TSX.
  const tsxFiles = [path.join(srcDir, 'index.tsx'), ...listFilesRecursive(path.join(srcDir, 'components'))].filter((f) =>
    f.endsWith('.tsx'),
  );
  for (const f of tsxFiles) {
    const content = fs.readFileSync(f, 'utf8');
    assert.equal(/Aether\.host\s*\(/.test(content), false, path.basename(f) + ' calls Aether.host(');
  }

  // Every file in src/host_functions/ and src/lib/ strictly <= 800 lines.
  for (const sub of ['host_functions', 'lib']) {
    for (const f of listFilesRecursive(path.join(srcDir, sub))) {
      const lines = fs.readFileSync(f, 'utf8').split('\n').length - 1;
      assert.ok(lines <= 800, path.relative(srcDir, f) + ' is ' + lines + ' lines (> 800)');
    }
  }
});

test('S5b audit blockers 1, 2, 9: 256 KiB JSON-escape wire cap, readBlob shrink, writeTextToBlob, linear fence', async (t) => {
  // Blocker #1: 60,000 control chars escape to 360,000 JSON bytes (> 262,144).
  const staged = stageWebHostModule({studioRoot: DEFAULT_STUDIO_ROOT});
  const blobs = createMockBlobs({platform: 'web'});
  const prevWin = globalThis.window;
  globalThis.window = {
    location: {origin: 'http://127.0.0.1:4310', href: 'http://127.0.0.1:4310/'},
    Aether: {read: () => undefined, write() {}, batch: (f) => f(), blobs},
  };
  t.after(() => {
    staged.cleanup();
    if (prevWin === undefined) delete globalThis.window;
    else globalThis.window = prevWin;
  });

  const {textAndPdfPrimitiveHandlers: h} = await import(
    pathToFileURL(path.join(staged.hostDir, 'web', 'text_primitives.mjs')).href
  );
  const ctrl = '\u0001'.repeat(60_000);
  const llmJson = await blobs.register(JSON.stringify({choices: [{message: {content: ctrl}}]}), {mimeType: 'application/json'});
  const extLlm = await h['studio.host.text.extractJsBlock'].run({args: {op: 'extractLlmText', provider: 'openai', blobId: llmJson.blobId}});
  assert.ok(extLlm.blobId, 'oversized-JSON-escaped extractLlmText spills to blobId');
  assert.equal(extLlm.text, '', 'oversized-JSON-escaped extractLlmText omits inline text');
  assert.ok(Buffer.byteLength(JSON.stringify(extLlm), 'utf8') <= 262_144);

  // readBlob shrinks slice so serialized JSON stays <= 240,000 bytes, and clamps maxBytes: 0 to 1.
  const ctrlBlob = await blobs.register(ctrl, {mimeType: 'text/plain'});
  const r0 = await h['studio.host.text.readBlob'].run({args: {blobId: ctrlBlob.blobId, offset: 0, maxBytes: 0}});
  assert.equal(r0.byteLength, 1);
  const r1 = await h['studio.host.text.readBlob'].run({args: {blobId: ctrlBlob.blobId, offset: 0, maxBytes: 240_000}});
  assert.ok(r1.byteLength >= 1 && r1.byteLength < 60_000);
  assert.ok(Buffer.byteLength(JSON.stringify(r1), 'utf8') <= 240_000);

  // writeBlob sanitizes filename & readBlob/writeTextToBlob round-trip under strict 262 KiB cap.
  const wb = await h['studio.host.text.writeBlob'].run({args: {text: 'hi', name: '../../. .evil.txt'}});
  assert.ok(wb.blobId);
  const wbStat = await blobs.stat(wb.blobId);
  assert.equal(wbStat.name.startsWith('.'), false);

  const env = makeEnv({platform: 'web'});
  t.after(() => env.cleanup());
  const bigEscaped = '\u0002'.repeat(70_000);
  const writtenId = await writeTextToBlob(bigEscaped, 'text/plain', 'esc.txt');
  assert.equal(env.blobs.entries.size, 1, 'intermediate writeBlob chunks released');
  const roundTripped = await readBlobUtf8Chunked(writtenId, 1024 * 1024);
  assert.equal(roundTripped, bigEscaped);

  // Blocker #9: linear fence scan on 100 KB of backticks/spaces completes quickly (no ReDoS).
  const evil = '```js' + ' '.repeat(100_000);
  const t0 = Date.now();
  assert.equal(extractJsBlockLocal(evil), evil.trim());
  assert.ok(Date.now() - t0 < 200, 'extractJsBlockLocal is linear-time');
  assert.equal(extractJsBlockLocal('```js\nlet x = 1;\n```'), 'let x = 1;');
  assert.equal(extractJsBlockLocal('```json\n{"a":1}\n```'), 'json\n{"a":1}');
});

test('S5b audit blockers 4, 5, 6, 7: raster cap, full-template placeholder entropy, Android MIME, non-ASCII URL', async (t) => {
  withLocalStorage(t);
  // Blocker #7: Kelvin sign & control chars before trim rejected in parseHttpUrl & extractAllowedHostFromEndpoint.
  assert.equal(parseHttpUrl('https://\u212a.com/v1'), null);
  assert.equal(extractAllowedHostFromEndpoint('https://\u212a.com/v1'), '');
  assert.equal(extractAllowedHostFromEndpoint('https://example.com\n'), '');
  assert.equal(extractAllowedHostFromEndpoint('\thttps://example.com'), '');

  // Blocker #5: placeholder includes entropy and checks full haystacks beyond 4096 chars + existingKeys.
  const tok = makeUniqueBlobPlaceholder(['a'.repeat(10_000), 'user turn text'], {existing: true});
  assert.match(tok, /^__TL_STUDIO_BLOB_\d+_[a-z0-9]+_[a-z0-9]+__$/);

  // Blocker #6: Android pickFiles & pickCreateFiles send valid MIME types (no dot-extensions).
  const seenMimes = [];
  const env = makeEnv({
    platform: 'android',
    initial: {backendMode: 'direct', directProvider: 'openai', directApiKey: 'sk-oa-3'},
    picker: async (opts) => {
      seenMimes.push(opts.mimeTypes);
      return [];
    },
    hostHandlers: {
      'studio.host.pdf.renderPages': async (a) => {
        const pages = [];
        for (let i = 0; i < a.maxPages; i++) {
          const p = await env.blobs.register(TINY_PNG_BYTES, {mimeType: 'image/png', name: `p${i}.png`});
          pages.push({...p, width: 100, height: 100, mimeType: 'image/png'});
        }
        return {pages};
      },
      'studio.host.image.prepare': async (a) => ({blobId: a.blobId, width: 100, height: 100, mimeType: 'image/png'}),
      'studio.host.openScene': (a) => {
        if (a.op === 'executeScript') queueMicrotask(() => notifySceneCompileResult(true));
        return {ok: true};
      },
      'threeLive.capturePhoto': async () => {
        const h = await env.blobs.register(TINY_PNG_BYTES, {mimeType: 'image/png', name: 'vp.png'});
        return {...h, width: 100, height: 100};
      },
      'studio.host.snapshot': () => ({ok: true, snapId: 't_1'}),
    },
    fetchHandler: async (_u, init) => {
      const body = JSON.parse(String(init.body));
      const parts = body.messages[1].content.filter((c) => c.type === 'image_url');
      assert.ok(parts.length <= 16, 'never exceed 16 image substitutions including viewport shot');
      return new Response(JSON.stringify({choices: [{message: {content: '```js\nscene.add(new THREE.Mesh());\n```'}}]}), {status: 200});
    },
  });
  t.after(() => env.cleanup());
  await saveDirectSettings();
  await pickFiles({mode: 'model'});
  await pickCreateFiles({kind: 'open'});
  await pickCreateFiles({kind: 'media'});
  assert.ok(seenMimes[0].includes('*/*') && seenMimes[0].includes('application/octet-stream'));
  assert.ok(seenMimes[0].every((m) => !m.startsWith('.')));
  assert.ok(seenMimes[1].includes('*/*'));
  assert.deepEqual(seenMimes[2], ['image/*', 'application/pdf']);

  // Blocker #4: 3 images + 1 PDF -> PDF maxPages capped at 15 - 3 = 12 (so +3 images +1 viewport = 16).
  const pdfCalls = [];
  const origHost = env.hostCalls;
  const img1 = await env.blobs.register(TINY_PNG_BYTES, {mimeType: 'image/png', name: '1.png'});
  const img2 = await env.blobs.register(TINY_PNG_BYTES, {mimeType: 'image/png', name: '2.png'});
  const img3 = await env.blobs.register(TINY_PNG_BYTES, {mimeType: 'image/png', name: '3.png'});
  const pdf = await env.blobs.register(new Uint8Array([0x25, 0x50]), {mimeType: 'application/pdf', name: 'a.pdf'});
  await runDirectEdit('build', [], 'full', {
    items: [
      {blobId: img1.blobId, name: '1.png', size: img1.byteLength, mimeType: 'image/png', isPdf: false},
      {blobId: pdf.blobId, name: 'a.pdf', size: pdf.byteLength, mimeType: 'application/pdf', isPdf: true},
      {blobId: img2.blobId, name: '2.png', size: img2.byteLength, mimeType: 'image/png', isPdf: false},
      {blobId: img3.blobId, name: '3.png', size: img3.byteLength, mimeType: 'image/png', isPdf: false},
    ],
    workflow: 'general',
    ownsBlobs: true,
  });
  for (const c of origHost) if (c.name === 'studio.host.pdf.renderPages') pdfCalls.push(c.args.maxPages);
  assert.deepEqual(pdfCalls, [12]);
  assert.equal(env.blobs.entries.size, 0);
});

test('S5b audit blockers 10, 11, 12 + static guards 3, 8, 13: snapId cleanup, abort isEditing, leaked blobs, non-blocking pump', async (t) => {
  withLocalStorage(t);
  let resolveFetch;
  const env = makeEnv({
    platform: 'web',
    initial: {hasModel: true, backendMode: 'direct', directProvider: 'openai', directApiKey: ''},
    hostHandlers: {
      'studio.host.snapshot': (a) => (a.op === 'captureTemp' ? {snapId: 'snap_9'} : {ok: true}),
      'studio.host.openScene': () => ({ok: true}),
    },
    fetchHandler: () =>
      new Promise((resolve) => {
        resolveFetch = resolve;
      }),
  });
  t.after(() => env.cleanup());

  // Blocker #11: unconfigured runDirectEdit releases owned override blobs before returning early.
  const b1 = await env.blobs.register(TINY_PNG_BYTES, {mimeType: 'image/png', name: 'x.png'});
  await runDirectEdit('hi', [], 'full', {items: [{blobId: b1.blobId, name: 'x.png'}], ownsBlobs: true});
  assert.ok(env.blobs.released.has(b1.blobId));

  // Blocker #11: non-user AbortError clears isEditing & isLoadingModel (no stuck busy state).
  env.state.set('directApiKey', 'sk-oa-4');
  await saveDirectSettings();
  const abortRun = runDirectEdit('chair', [], 'full', {items: [], workflow: 'general', isPromptOnly: true});
  for (let i = 0; i < 40 && !resolveFetch; i++) await new Promise((r) => setTimeout(r, 5));
  resolveFetch(Promise.reject(new DOMException('Timeout abort', 'AbortError')));
  await abortRun;
  assert.equal(env.state.get('isEditing'), false);
  assert.equal(env.state.get('isLoadingModel'), false);

  // Blocker #12: dispatchHostEvent does not await sendEdit / submitCreateFromPrompt.
  resolveFetch = null;
  env.state.set('promptText', 'lamp');
  const pumpDone = await Promise.race([
    dispatchHostEvent({type: 'sendEdit'}).then(() => 'returned'),
    new Promise((r) => setTimeout(() => r('blocked'), 100)),
  ]);
  assert.equal(pumpDone, 'returned');
  cancelDirectMediaBuild(true);

  // Blocker #10: snapId is released in finally when build is cancelled after captureTemp.
  let holdExec;
  const releasedSnaps = [];
  const envSnap = makeEnv({
    platform: 'web',
    initial: {hasModel: true, backendMode: 'direct', directProvider: 'openai', directApiKey: 'sk-oa-5'},
    hostHandlers: {
      'studio.host.snapshot': (a) => {
        if (a.op === 'captureTemp') return {snapId: 'snap_99'};
        if (a.op === 'releaseTemp') releasedSnaps.push(a.snapId);
        return {ok: true};
      },
      'studio.host.openScene': (a) => {
        if (a.op === 'executeScript') return new Promise((r) => { holdExec = r; });
        return {ok: true};
      },
    },
    fetchHandler: async () =>
      new Response(JSON.stringify({choices: [{message: {content: '```js\nscene.add(new THREE.Mesh());\n```'}}]}), {status: 200}),
  });
  t.after(() => envSnap.cleanup());
  await saveDirectSettings();
  const buildToCancel = runDirectEdit('desk', [], 'full', {items: [], workflow: 'general', isPromptOnly: true});
  for (let i = 0; i < 40 && !holdExec; i++) await new Promise((r) => setTimeout(r, 5));
  cancelDirectMediaBuild(true);
  holdExec({ok: true});
  await buildToCancel;
  assert.deepEqual(releasedSnaps, ['snap_99']);

  // Blockers #10 (tempSnapshots cap), #3 (Android runCatching + finally), #8 (iOS PDFKit safety), #13 (Android isNull).
  const webSrc = readHostSource('web');
  const andSrc = readHostSource('android');
  const iosSrc = readHostSource('ios');
  assert.match(webSrc, /tempSnapshots\.size >= 16/);
  assert.match(webSrc, /studio_create_prompt_input/);
  assert.match(webSrc, /el\.type === 'password'/);
  assert.match(andSrc, /!pf\.isNull\("blockReason"\)/);
  assert.match(andSrc, /tmp\?\.delete\(\)/);
  assert.match(andSrc, /replace\("\+", "%2B"\)/);
  assert.match(iosSrc, /guard !doc\.isLocked/);
  assert.match(iosSrc, /autoreleasepool/);
  assert.match(iosSrc, /\.mediaBox\)\.standardized/);
  assert.match(iosSrc, /DispatchQueue\.global\(qos: \.userInitiated\)/);

  // edit_dispatch revision matching ignores stale revision.
  const p = dispatchSceneEdit({op: 'remove', target: 'A'});
  const rev = envSnap.state.get('editRevision');
  onEditResult({applied: false, op: 'remove', error: 'stale', revision: rev - 1});
  onEditResult({applied: true, op: 'remove', revision: rev});
  assert.equal((await p).applied, true);
});
