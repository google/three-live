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
import {pathToFileURL} from 'node:url';

import {
  DEFAULT_STUDIO_ROOT,
  S5A_HOST_PRIMITIVES,
  S5A_MIGRATED_HANDLERS,
  createMockBlobs,
  createMockSecureStorage,
  dispatchFetchWithAetherOptions,
  readHostSource,
  stageWebHostModule,
} from './_test_host_loader.mjs';
import {readStudioJsx} from './_test_studio_source.mjs';
import {autoFrameShot, cancelAutoFrame, undoFrame} from '../src/lib/auto_frame.mjs';
import {
  computeDirectAllowedHosts,
  makeUniqueBlobPlaceholder,
  normalizeAllowedHost,
  resolveGeminiModelEndpoint,
} from '../src/lib/llm_providers.mjs';
import {clearNavSessionCache} from '../src/lib/navigation.mjs';
import {
  exitPhotoMode,
  onPhotoCaptured,
  savePhoto,
  sharePhoto,
  shootPhoto,
} from '../src/lib/photo_controller.mjs';
import {photorealRender, renderCycles} from '../src/lib/photo_render.mjs';
import {
  applyProject,
  closeProjectToHome,
  syncLifecycleFromRestore,
} from '../src/lib/project_lifecycle.mjs';
import {exportModel} from '../src/lib/scene_actions.mjs';
import {
  migrateLegacyKeys,
  saveDirectSettings,
  savePhotoAiSettings,
  selectDirectProvider,
  selectPhotoProvider,
  updateBackendStatus,
} from '../src/lib/settings_controller.mjs';
import {drainHostEvents} from '../src/lib/studio_boot.mjs';
import {resetStudioControllerState, sctx, setStudioRuntimeAdapter} from '../src/lib/studio_store.mjs';
import {resetView} from '../src/lib/view_controller.mjs';

const TINY_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

function makeEnv({platform = 'web', initial = {}, hostHandlers = {}, fetchHandler = null} = {}) {
  const state = new Map(Object.entries(initial));
  const hostCalls = [];
  const prefs = new Map();
  const shares = [];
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
    share: async (opts) => {
      shares.push(opts);
    },
  };

  const baseFetch =
    fetchHandler ||
    (async () => new Response(JSON.stringify({error: 'unmocked'}), {status: 404, headers: {'Content-Type': 'application/json'}}));

  setStudioRuntimeAdapter({
    aether,
    read: aether.read,
    write: aether.write,
    batch: aether.batch,
    blobs,
    secureStorage,
    share: aether.share,
    host: async (name, args) => {
      hostCalls.push({name, args: args || {}});
      if (name === 'studio.host.savePref') {
        prefs.set(args.key, args.value);
        return {ok: true};
      }
      if (hostHandlers[name]) return hostHandlers[name](args || {});
      return {ok: true};
    },
    fetch: (url, init) => dispatchFetchWithAetherOptions(baseFetch, url, init, {secureStorage, blobs}),
    subscribe: () => () => {},
  });

  return {
    state,
    hostCalls,
    prefs,
    shares,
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

test('settings_controller: secureStorage scoping, validation, clearing, rebind, and no secret in StateStore', async (t) => {
  const prevLs = globalThis.localStorage;
  const lsMap = new Map();
  globalThis.localStorage = {
    getItem: (k) => (lsMap.has(k) ? lsMap.get(k) : null),
    setItem: (k, v) => lsMap.set(k, String(v)),
    removeItem: (k) => lsMap.delete(k),
  };
  const env = makeEnv({
    initial: {directProvider: 'gemini', directModel: 'gemini-2.5-flash'},
  });
  t.after(() => {
    env.cleanup();
    if (prevLs === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = prevLs;
  });

  assert.equal(normalizeAllowedHost('[::1]'), '::1');
  assert.deepEqual(computeDirectAllowedHosts('openai-compatible', 'http://[::1]:8080/v1/chat'), ['::1']);
  assert.deepEqual(computeDirectAllowedHosts('gemini', ''), ['generativelanguage.googleapis.com']);

  // Rejects invalid / unsafe endpoints before touching secureStorage.
  env.state.set('directEndpoint', 'http://evil.example/v1/chat');
  env.state.set('directApiKey', 'AIza-secret');
  await saveDirectSettings();
  assert.match(env.toasts.at(-1), /https:\/\/ or http:\/\/localhost/);
  assert.equal(await env.secureStorage.has('studio.direct.gemini'), false);

  env.state.set('directEndpoint', 'https://user:pass@evil.example/v1/chat');
  await saveDirectSettings();
  assert.equal(await env.secureStorage.has('studio.direct.gemini'), false);

  // Rejects non-printable ASCII secret.
  env.state.set('directEndpoint', '');
  env.state.set('directApiKey', 'bad\nkey');
  await saveDirectSettings();
  assert.match(env.toasts.at(-1), /printable ASCII/i);
  assert.equal(await env.secureStorage.has('studio.direct.gemini'), false);

  // Valid save stores under per-provider slot, clears StateStore input, sets directHasKey.
  env.state.set('directApiKey', 'AIza-real-123');
  await saveDirectSettings();
  assert.equal(env.state.get('directApiKey'), '');
  assert.equal(env.state.get('directHasKey'), true);
  assert.deepEqual(env.secureStorage._readEntry('studio.direct.gemini'), {
    value: 'AIza-real-123',
    allowedHosts: ['generativelanguage.googleapis.com'],
  });
  assert.equal(env.prefs.has('directApiKey'), false);

  // Switching provider isolates Gemini key (does NOT show directHasKey for OpenAI).
  selectDirectProvider('openai');
  assert.equal(env.state.get('directHasKey'), false);

  // Rebinding same provider when updating endpoint calls studio.host.keys.migrateLegacy {op: 'rebind'}.
  selectDirectProvider('gemini');
  assert.equal(env.state.get('directHasKey'), true);
  env.state.set('directEndpoint', 'https://proxy.example/gemini');
  await saveDirectSettings();
  const rebind = env.hostCalls.find((c) => c.name === 'studio.host.keys.migrateLegacy' && c.args.op === 'rebind');
  assert.ok(rebind);
  assert.equal(rebind.args.secretKey, 'studio.direct.gemini');
  assert.deepEqual(rebind.args.allowedHosts, ['proxy.example']);

  // Clear key removes from secureStorage and flips directHasKey to false.
  await saveDirectSettings({clearKey: true});
  assert.equal(await env.secureStorage.has('studio.direct.gemini'), false);
  assert.equal(env.state.get('directHasKey'), false);

  // Photo provider save/clear preserves backendMode and locks allowedHosts.
  env.state.set('backendMode', 'bridge');
  selectPhotoProvider('openai');
  env.state.set('photoApiKey', 'sk-photo-999');
  await savePhotoAiSettings();
  assert.equal(env.state.get('photoApiKey'), '');
  assert.equal(env.state.get('photoHasKey'), true);
  assert.equal(env.state.get('backendMode'), 'bridge');
  assert.deepEqual(env.secureStorage._readEntry('studio.photo.openai'), {
    value: 'sk-photo-999',
    allowedHosts: ['api.openai.com'],
  });
  await savePhotoAiSettings({clearKey: true});
  assert.equal(await env.secureStorage.has('studio.photo.openai'), false);
  assert.equal(env.state.get('photoHasKey'), false);
});

test('llm_providers: placeholder collision guard and resolveGeminiModelEndpoint', () => {
  const first = makeUniqueBlobPlaceholder('');
  const second = makeUniqueBlobPlaceholder(first);
  assert.notEqual(first, second);
  assert.equal(first.startsWith('__TL_STUDIO_BLOB_'), true);
  assert.equal(
    resolveGeminiModelEndpoint({model: 'models/gemini-2.5-pro'}, '', false),
    'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:generateContent',
  );
  assert.equal(
    resolveGeminiModelEndpoint({customDirectEndpoint: 'https://gw.example/v1beta/openai/chat/completions'}, 'gemini-2.5-flash-image', true),
    'https://gw.example/v1beta/models/gemini-2.5-flash-image:generateContent',
  );
});

test('photo_controller & photo_render: shootPhoto, photorealRender, renderCycles, savePhoto, sharePhoto & blob release', async (t) => {
  const prevLs = globalThis.localStorage;
  const lsMap = new Map();
  globalThis.localStorage = {
    getItem: (k) => (lsMap.has(k) ? lsMap.get(k) : null),
    setItem: (k, v) => lsMap.set(k, String(v)),
    removeItem: (k) => lsMap.delete(k),
  };
  const seen = [];
  const saved = [];
  const env = makeEnv({
    platform: 'ios',
    initial: {
      hasModel: true,
      title: 'Garden House',
      backendMode: 'direct',
      directProvider: 'gemini',
      directApiKey: 'AIza-gem',
      bridgeConnected: true,
      photoOrientation: 'landscape',
    },
    hostHandlers: {
      'studio.host.photo': (args) => {
        if (args.op === 'viewport') return {width: 390, height: 844, canNativeShare: true};
        if (args.op === 'silentCapture') return {consumed: true};
        return {ok: true};
      },
      'threeLive.capturePhoto': async () => {
        const h = await env.blobs.register(new Uint8Array([1, 2, 3, 4]), {mimeType: 'image/png', name: 'raw.png'});
        return {...h, width: 1920, height: 1440, fovDeg: 40, visibleNames: ['Wall'], walkPose: null};
      },
      'threeLive.readCamera': async () => ({orbit: '45deg 75deg 5m', target: '0m 1m 0m', fovDeg: 40}),
      'studio.host.image.prepare': async (args) => {
        if (args.op === 'resize') {
          const h = await env.blobs.register(new Uint8Array([5, 6, 7]), {mimeType: 'image/png', name: args.name || 'r.png'});
          return {...h, width: args.maxEdge === 1600 ? 1600 : 1920, height: args.maxEdge === 1600 ? 1200 : 1440};
        }
        if (args.op === 'extractJsonBase64') {
          const h = await env.blobs.register(new Uint8Array([9, 8, 7]), {mimeType: 'image/png', name: args.name || 'out.png'});
          return h;
        }
        if (args.op === 'readErrorText') {
          const b = await env.blobs.read(args.blobId);
          return {text: b ? await b.text() : ''};
        }
        return {error: 'unknown'};
      },
      'studio.host.files.save': async (args) => {
        saved.push(args);
        return {ok: true, filename: args.filename};
      },
    },
    fetchHandler: async (url, init) => {
      seen.push({url: String(url), headers: init.headers || {}, body: init.body});
      if (String(url).includes(':generateContent')) {
        return new Response(
          JSON.stringify({candidates: [{content: {parts: [{inlineData: {mimeType: 'image/png', data: TINY_PNG_B64}}]}}]}),
          {status: 200, headers: {'Content-Type': 'application/json'}},
        );
      }
      if (String(url).endsWith('/project/render-cycles')) {
        return new Response(JSON.stringify({imageBase64: TINY_PNG_B64, mimeType: 'image/png'}), {
          status: 200,
          headers: {'Content-Type': 'application/json'},
        });
      }
      return new Response('nope', {status: 404});
    },
  });
  sctx.bridgeCapabilities = new Set(['cycles']);
  t.after(() => {
    env.cleanup();
    if (prevLs === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = prevLs;
  });

  await saveDirectSettings();
  await shootPhoto({action: 'photoreal'});
  assert.equal(seen.length, 1);
  assert.equal(seen[0].headers['x-goog-api-key'], 'AIza-gem');
  assert.match(String(env.state.get('photo3dDataUrl')), /^aether-blob:\/\/blob_/);
  assert.match(String(env.state.get('photoRealDataUrl')), /^aether-blob:\/\/blob_/);
  assert.equal(env.state.get('photoRenderSource'), 'photoreal');

  // savePhoto & sharePhoto pass opaque blobId.
  const realId = sctx.photoRealBlobId;
  await savePhoto({variant: 'photoreal'});
  assert.equal(saved.at(-1).blobId, realId);
  assert.ok(saved.at(-1).filename.endsWith('_photoreal.png'));
  await sharePhoto({variant: 'photoreal'});
  assert.equal(env.shares.at(-1).blobId, realId);

  // renderCycles replaces real blob and releases previous real blob + temp response JSON blob.
  await renderCycles({samples: 16});
  assert.equal(env.state.get('photoRenderSource'), 'cycles');
  assert.ok(env.blobs.released.has(realId), 'replaced photoreal blob must be released');
  assert.equal(env.blobs.entries.size, 3, 'only photo3d, photo3dUpload, and new photoReal should remain live');

  // Mobile onPhotoCaptured forwards silent capture to host.
  await onPhotoCaptured({revision: 7, filePath: '/tmp/x.png'});
  assert.ok(env.hostCalls.some((c) => c.name === 'studio.host.photo' && c.args.op === 'silentCapture' && c.args.revision === 7));

  // exitPhotoMode releases all remaining photo blobs.
  exitPhotoMode();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(env.blobs.entries.size, 0, 'all photo blobs must be released on exitPhotoMode');
});

test('auto_frame: multi-step loop, undoFrame, cancelAutoFrame, and blob cleanup', async (t) => {
  const prevLs = globalThis.localStorage;
  const lsMap = new Map();
  globalThis.localStorage = {
    getItem: (k) => (lsMap.has(k) ? lsMap.get(k) : null),
    setItem: (k, v) => lsMap.set(k, String(v)),
    removeItem: (k) => lsMap.delete(k),
  };
  let llmStep = 0;
  let abortedObserved = false;
  const env = makeEnv({
    platform: 'web',
    initial: {
      hasModel: true,
      backendMode: 'direct',
      directProvider: 'anthropic',
      directApiKey: 'sk-ant-1',
      navigation: 'orbit',
    },
    hostHandlers: {
      'studio.host.photo': (args) => (args.op === 'viewport' ? {width: 1280, height: 800, canNativeShare: false} : {ok: true}),
      'threeLive.readCamera': async () => ({orbit: '20deg 80deg 6m', target: '0m 1m 0m', fovDeg: 35}),
      'threeLive.capturePhoto': async () => {
        const h = await env.blobs.register(new Uint8Array([1, 2]), {mimeType: 'image/png', name: 'af.png'});
        return {...h, width: 800, height: 600, fovDeg: 35, visibleNames: ['Sofa'], walkPose: null};
      },
      'studio.host.image.prepare': async () => {
        const h = await env.blobs.register(new Uint8Array([3, 4]), {mimeType: 'image/png', name: 'af-small.png'});
        return {...h, width: 768, height: 576};
      },
    },
    fetchHandler: async (_url, init) => {
      assert.equal(init.headers['x-api-key'], 'sk-ant-1');
      llmStep += 1;
      if (llmStep === 1) {
        return new Response(
          JSON.stringify({content: [{type: 'text', text: '{"done":true,"orbit":"30deg 90deg 5m","critique":"Balanced"}'}]}),
          {status: 200, headers: {'Content-Type': 'application/json'}},
        );
      }
      return new Promise((_resolve, reject) => {
        if (init.signal) {
          init.signal.addEventListener('abort', () => {
            abortedObserved = true;
            reject(new DOMException('Aborted', 'AbortError'));
          });
        }
      });
    },
  });
  t.after(() => {
    env.cleanup();
    if (prevLs === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = prevLs;
  });

  await saveDirectSettings();
  await autoFrameShot();
  assert.equal(llmStep, 1);
  assert.equal(env.state.get('frameHasUndo'), true);
  assert.equal(env.state.get('frameAutoBusy'), false);
  assert.equal(env.blobs.entries.size, 0, 'all temporary auto-frame blobs released');
  assert.ok(env.hostCalls.some((c) => c.name === 'studio.host.handleBridgeEvent' && c.args.type === 'camera'));

  undoFrame();
  assert.equal(env.state.get('frameHasUndo'), false);
  assert.ok(env.hostCalls.some((c) => c.name === 'studio.host.camera' && c.args.op === 'applyUndoFrame'));

  // Cancel aborts in-flight fetch and releases blobs.
  const pending = autoFrameShot();
  for (let i = 0; i < 40 && !sctx.frameAutoAbort; i++) await new Promise((r) => setTimeout(r, 5));
  for (let i = 0; i < 40 && llmStep < 2; i++) await new Promise((r) => setTimeout(r, 5));
  cancelAutoFrame();
  await pending;
  assert.equal(abortedObserved, true);
  assert.equal(env.state.get('frameAutoBusy'), false);
  assert.equal(env.blobs.entries.size, 0);
});

test('exportModel uses threeLive.exportModel + studio.host.files.save and releases blob in finally', async (t) => {
  let exportedId = '';
  const saved = [];
  const env = makeEnv({
    platform: 'android',
    initial: {hasModel: true, title: 'Studio Loft'},
    hostHandlers: {
      'threeLive.exportModel': async (args) => {
        const h = await env.blobs.register(new Uint8Array([1, 2, 3]), {mimeType: 'model/gltf-binary', name: 'scene.' + args.format});
        exportedId = h.blobId;
        return h;
      },
      'studio.host.files.save': async (args) => {
        saved.push(args);
        return {ok: true, filename: args.filename};
      },
    },
  });
  t.after(() => env.cleanup());

  await exportModel('glb');
  assert.equal(saved.length, 1);
  assert.equal(saved[0].blobId, exportedId);
  assert.equal(saved[0].filename, 'studio-loft.glb');
  assert.equal(env.blobs.entries.size, 0, 'exported blob must be released in finally');
});

test('web media_primitives: migrateLegacy and image.prepare extractJsonBase64 / caps', async (t) => {
  const staged = stageWebHostModule({studioRoot: DEFAULT_STUDIO_ROOT});
  const blobs = createMockBlobs({platform: 'web'});
  const lsMap = new Map();
  const prevWin = globalThis.window;
  const prevLs = globalThis.localStorage;
  globalThis.localStorage = {
    getItem: (k) => (lsMap.has(k) ? lsMap.get(k) : null),
    setItem: (k, v) => lsMap.set(k, String(v)),
    removeItem: (k) => lsMap.delete(k),
  };
  globalThis.window = {
    location: {origin: 'http://127.0.0.1:4310', href: 'http://127.0.0.1:4310/'},
    Aether: {read: () => undefined, write() {}, batch: (f) => f(), blobs},
  };
  t.after(() => {
    staged.cleanup();
    if (prevWin === undefined) delete globalThis.window;
    else globalThis.window = prevWin;
    if (prevLs === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = prevLs;
  });

  const mod = await import(pathToFileURL(path.join(staged.hostDir, 'web', 'media_primitives.mjs')).href);
  const {mediaPrimitiveHandlers} = mod;

  // Legacy migration moves key directly into __aether_sec__ slot without returning plaintext.
  lsMap.set('threeLiveStudio.directApiKey', 'AIza-legacy-1');
  const mig = await mediaPrimitiveHandlers['studio.host.keys.migrateLegacy'].run({
    args: {
      op: 'migrate',
      directSecretKey: 'studio.direct.gemini',
      directAllowedHosts: ['generativelanguage.googleapis.com'],
    },
  });
  assert.equal(mig.ok, true);
  assert.deepEqual(mig.migrated, ['directApiKey']);
  assert.equal(JSON.stringify(mig).includes('AIza-legacy-1'), false);
  assert.equal(lsMap.has('threeLiveStudio.directApiKey'), false);

  // extractJsonBase64 for Gemini, OpenAI url, dot path, and readErrorText.
  const gemBlob = await blobs.register(
    JSON.stringify({candidates: [{content: {parts: [{inline_data: {mime_type: 'image/png', data: TINY_PNG_B64}}]}}]}),
    {mimeType: 'application/json'},
  );
  const gemOut = await mediaPrimitiveHandlers['studio.host.image.prepare'].run({
    args: {op: 'extractJsonBase64', blobId: gemBlob.blobId, path: 'geminiInlineData', name: 'g.png'},
  });
  assert.ok(gemOut.blobId);
  assert.equal(gemOut.mimeType, 'image/png');

  const oaUrlBlob = await blobs.register(
    JSON.stringify({data: [{url: 'https://cdn.openai.example/img.png'}]}),
    {mimeType: 'application/json'},
  );
  const oaUrlOut = await mediaPrimitiveHandlers['studio.host.image.prepare'].run({
    args: {op: 'extractJsonBase64', blobId: oaUrlBlob.blobId, path: 'openaiImage'},
  });
  assert.equal(oaUrlOut.url, 'https://cdn.openai.example/img.png');

  const cycBlob = await blobs.register(
    JSON.stringify({imageBase64: TINY_PNG_B64, mimeType: 'image/jpeg'}),
    {mimeType: 'application/json'},
  );
  const cycOut = await mediaPrimitiveHandlers['studio.host.image.prepare'].run({
    args: {op: 'extractJsonBase64', blobId: cycBlob.blobId, path: 'imageBase64', mimeField: 'mimeType'},
  });
  assert.ok(cycOut.blobId);
  assert.equal(cycOut.mimeType, 'image/jpeg');

  const errBlob = await blobs.register(JSON.stringify({error: {message: 'Quota exceeded'}}), {mimeType: 'application/json'});
  const errOut = await mediaPrimitiveHandlers['studio.host.image.prepare'].run({
    args: {op: 'readErrorText', blobId: errBlob.blobId, maxBytes: 512},
  });
  assert.match(errOut.text, /Quota exceeded/);

  // 32 MiB JSON response cap (34 MB payload rejected before JSON.parse).
  const hugeJson = await blobs.register(JSON.stringify({imageBase64: 'A'.repeat(34_000_000)}), {mimeType: 'application/json'});
  const hugeOut = await mediaPrimitiveHandlers['studio.host.image.prepare'].run({
    args: {op: 'extractJsonBase64', blobId: hugeJson.blobId, path: 'imageBase64'},
  });
  assert.match(hugeOut.error, /32 MB|24 MB/);
});

test('S4c folded nits: syncCamera empty pitchDeg -> NaN, viewBoundsGen bumped on lifecycle transitions', async (t) => {
  let pendingEvents = [{type: 'syncCamera', hasPitch: true, pitchDeg: ''}];
  const env = makeEnv({
    hostHandlers: {
      'studio.host.drainEvents': () => {
        const ev = pendingEvents;
        pendingEvents = [];
        return {events: ev, more: false};
      },
      'studio.host.prepareLoad': () => ({alreadyLoaded: false}),
    },
  });
  t.after(() => env.cleanup());

  sctx.lastWalkPitchDeg = 12;
  await drainHostEvents();
  assert.equal(Number.isNaN(sctx.lastWalkPitchDeg), true, 'empty pitchDeg must become NaN, not 0');

  const g0 = sctx.viewBoundsGen;
  await applyProject({title: 'A', files: [], exports: [], versions: []}, 'http://127.0.0.1:4310', false);
  assert.ok(sctx.viewBoundsGen > g0);
  const g1 = sctx.viewBoundsGen;
  syncLifecycleFromRestore({});
  assert.ok(sctx.viewBoundsGen > g1);
  const g2 = sctx.viewBoundsGen;
  await closeProjectToHome({});
  assert.ok(sctx.viewBoundsGen > g2);
});

test('S5a lockstep handler parity: 11 removed handlers absent, studio.* 12/10/10, studio.host.* 20/20/20, no secrets in init', () => {
  const web = readHostSource('web');
  const android = readHostSource('android');
  const ios = readHostSource('ios');
  const jsx = readStudioJsx();

  for (const h of S5A_MIGRATED_HANDLERS) {
    assert.ok(!web.includes(`'${h}'`), `web still has ${h}`);
    assert.ok(!android.includes(`"${h}"`), `android still has ${h}`);
    assert.ok(!ios.includes(`"${h}"`), `ios still has ${h}`);
    assert.ok(!jsx.includes(`'${h}'`) && !jsx.includes(`"${h}"`), `jsx still references ${h}`);
  }

  for (const p of S5A_HOST_PRIMITIVES) {
    assert.ok(web.includes(`'${p}'`), `web missing ${p}`);
    assert.ok(android.includes(`"${p}"`), `android missing ${p}`);
    assert.ok(ios.includes(`"${p}"`), `ios missing ${p}`);
  }

  // studio.host.init must never write stored secrets into StateStore.
  assert.doesNotMatch(web, /write\('directApiKey',\s*loadPref/);
  assert.doesNotMatch(web, /write\('photoApiKey',\s*loadPref/);
  assert.doesNotMatch(android, /setState\("directApiKey",\s*directApiKey\)/);
  assert.doesNotMatch(android, /setState\("photoApiKey",\s*photoApiKey\)/);
  assert.doesNotMatch(ios, /setState\(key:\s*"directApiKey",\s*value:\s*savedKey\)/);
  assert.doesNotMatch(ios, /setState\(key:\s*"photoApiKey",\s*value:\s*savedPhotoApiKey\)/);

  const extract = (src, re) => new Set([...src.matchAll(re)].map((m) => m[1]));
  const wStudio = extract(web, /'(studio\.(?!host\.)[A-Za-z0-9_.]+)'\s*:\s*\{/g);
  const aStudio = extract(android, /register(?:Async)?\("(studio\.(?!host\.)[A-Za-z0-9_.]+)"\)/g);
  const iStudio = extract(ios, /register(?:Async)?\("(studio\.(?!host\.)[A-Za-z0-9_.]+)"\)/g);
  assert.equal(wStudio.size, 12);
  assert.equal(aStudio.size, 10);
  assert.equal(iStudio.size, 10);
  assert.deepEqual([...wStudio].filter((x) => !aStudio.has(x)).sort(), ['studio.openOnPhone', 'studio.setRoomPreview']);
  assert.deepEqual([...aStudio].filter((x) => !iStudio.has(x)), []);
  assert.deepEqual([...iStudio].filter((x) => !aStudio.has(x)), []);

  const wHost = extract(web, /'(studio\.host\.[A-Za-z0-9_.]+)'\s*:\s*\{/g);
  const aHost = extract(android, /register(?:Async)?\("(studio\.host\.[A-Za-z0-9_.]+)"\)/g);
  const iHost = extract(ios, /register(?:Async)?\("(studio\.host\.[A-Za-z0-9_.]+)"\)/g);
  assert.equal(wHost.size, 20);
  assert.equal(aHost.size, 20);
  assert.equal(iHost.size, 20);
  assert.deepEqual([...wHost].sort(), [...aHost].sort());
  assert.deepEqual([...wHost].sort(), [...iHost].sort());
});

// Keep imports referenced.
test('S5a auxiliary exports: resetView & migrateLegacyKeys & updateBackendStatus', async (t) => {
  const prevLs = globalThis.localStorage;
  const lsMap = new Map();
  globalThis.localStorage = {
    getItem: (k) => (lsMap.has(k) ? lsMap.get(k) : null),
    setItem: (k, v) => lsMap.set(k, String(v)),
    removeItem: (k) => lsMap.delete(k),
  };
  const env = makeEnv({initial: {directProvider: 'gemini', backendMode: 'direct'}});
  t.after(() => {
    env.cleanup();
    if (prevLs === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = prevLs;
  });
  await env.secureStorage.set('studio.direct.gemini', 'AIza-ok', {allowedHosts: ['generativelanguage.googleapis.com']});
  await migrateLegacyKeys();
  updateBackendStatus();
  assert.equal(env.state.get('directHasKey'), true);
  assert.equal(env.state.get('backendStatusLabel'), 'Direct · Gemini');
  const h = await env.blobs.register(new Uint8Array([1, 2]), {mimeType: 'image/png'});
  sctx.photo3dBlobId = h.blobId;
  resetView();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(env.blobs.entries.size, 0, 'resetView releases lingering photo blob');
});
