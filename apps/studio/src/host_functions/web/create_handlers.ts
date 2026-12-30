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

import {startBridgeEdit} from './bridge.ts';
import {
  DEFAULT_ARCH_PROMPT,
  DEMO_VIEWER_CONFIG,
  MAX_DIRECT_MEDIA_FILES,
  MAX_DIRECT_MEDIA_TOTAL_BYTES,
  SAMPLE_ADU_PROMPT,
} from './constants.ts';
import {
  closeCreateDialog,
  handleCreateOpenPicked,
  isCreateOpenUsingBridge,
  queueCreateMediaEntries,
  syncCreateMediaCapability,
  syncCreateMediaUi,
  syncCreateOpenUi,
} from './create.ts';
import {runDirectEdit} from './direct_edit.ts';
import {beginPendingCompile, captureSceneSnapshot, clearPendingCompile} from './history.ts';
import {cancelDirectMediaBuild} from './llm_client.ts';
import {loadDemoById, openModelFromUrl, uploadOrOpenEntries} from './project_open.ts';
import {applyProject, loadDemoManifest, openLocalScript} from './project.ts';
import {
  aether,
  apiUrl,
  batch,
  ctx,
  isBridgeProjectActive,
  normalizeBaseUrl,
  read,
  showToast,
  write,
} from './state.ts';
import {refreshCurrentLocalNavSnapshot} from './url.ts';
import {
  decodeSceneParam,
  entryToBlob,
  findDemo,
  readFileAsDataUrl,
  revokeCreateMediaBlobUrls,
  sceneAssetUrl,
  studioAssetUrl,
} from './utils.ts';

export const createHandlers = {
  'studio.openCreateDialog': {
    run: ({args}) => {
      const intent = String((args && args.intent) || (read('hasModel', false) ? 'replace' : 'create'));
      const tab = String((args && args.tab) || 'open');
      ctx.sampleAduReqGen += 1;
      revokeCreateMediaBlobUrls();
      ctx.createOpenEntries = [];
      ctx.createMediaEntries = [];
      batch(() => {
        write('createModalIntent', intent === 'replace' ? 'replace' : 'create');
        write('createTab', tab === 'prompt' || tab === 'paste' || tab === 'media' ? tab : 'open');
        write('createQueuedFiles', []);
        write('createOpenNotice', '');
        write('createUrl', '');
        write('createUrlBusy', false);
        write('createError', '');
        write('createPasteBusy', false);
        write('createMediaFiles', []);
        write('createMediaPrompt', '');
        write('createMediaWorkflow', 'general');
        write('createMediaSampleBusy', false);
        write('createMediaBusy', false);
        write('createPromptText', '');
        write('createPromptWorkflow', 'general');
        write('createPromptBusy', false);
        write('historyOpen', false);
        write('layersOpen', false);
        write('sunOpen', false);
        write('createModalOpen', true);
      });
      syncCreateMediaCapability();
    },
  },
  'studio.closeCreateDialog': {
    run: () => {
      closeCreateDialog();
    },
  },
  'studio.pickCreateFiles': {
    run: async ({args}) => {
      const kind = String((args && args.kind) || 'open');
      const picker = aether() && aether().device && aether().device.showFilePicker;
      if (typeof picker !== 'function') {
        showToast('File picker unavailable');
        return;
      }
      const mimeTypes =
        kind === 'media'
          ? ['.png', '.jpg', '.jpeg', '.webp', '.pdf', 'image/*', 'application/pdf']
          : [
              '.glb',
              '.gltf',
              '.js',
              '.mjs',
              '.bin',
              '.png',
              '.jpg',
              '.jpeg',
              '.webp',
              '.ktx2',
              '.hdr',
              '.exr',
              '.svg',
              'model/gltf-binary',
              'model/gltf+json',
              'text/javascript',
              'application/javascript',
              'image/*',
            ];
      try {
        const res = await picker({mimeTypes, multiple: true});
        if (!res || res.status !== 'picked' || !Array.isArray(res.files) || res.files.length === 0) return;
        write('createError', '');
        if (kind === 'media') {
          queueCreateMediaEntries(res.files);
        } else {
          await handleCreateOpenPicked(res.files);
        }
      } catch (err) {
        write('createError', 'File picker error: ' + (err && err.message ? err.message : String(err)));
      }
    },
  },
  'studio.removeCreateFile': {
    run: ({args}) => {
      if (read('createMediaBusy', false)) return;
      const kind = String((args && args.kind) || 'open');
      const clearAll = args && (args.all === true || args.all === 'true');
      const id = String((args && args.id) || '');
      if (kind === 'media' && clearAll) {
        ctx.sampleAduReqGen += 1;
        write('createMediaSampleBusy', false);
        revokeCreateMediaBlobUrls();
        ctx.createMediaEntries = [];
        syncCreateMediaUi();
        return;
      }
      if (!id) return;
      if (kind === 'media') {
        const removed = ctx.createMediaEntries.find((e) => e.id === id);
        if (removed && !removed.file && typeof removed.uri === 'string' && removed.uri.startsWith('blob:')) {
          try {
            URL.revokeObjectURL(removed.uri);
          } catch {
            // Ignore.
          }
        }
        ctx.createMediaEntries = ctx.createMediaEntries.filter((e) => e.id !== id);
        syncCreateMediaUi();
      } else {
        const removed = ctx.createOpenEntries.find((e) => e.id === id);
        if (removed && !removed.file && typeof removed.uri === 'string' && removed.uri.startsWith('blob:')) {
          try {
            URL.revokeObjectURL(removed.uri);
          } catch {
            // Ignore.
          }
        }
        ctx.createOpenEntries = ctx.createOpenEntries.filter((e) => e.id !== id);
        syncCreateOpenUi();
      }
    },
  },
  'studio.submitCreateFiles': {
    run: async () => {
      if (ctx.createOpenEntries.length === 0) return;
      const entries = ctx.createOpenEntries.slice();
      if (!entries.some((e) => /\.(glb|gltf|m?js)$/i.test(String(e.name || '')))) {
        write('createError', 'Add a .glb, .gltf, or .js file as the scene entry.');
        return;
      }
      const entryItem = entries.find((e) => e.isEntry);
      cancelDirectMediaBuild(true);
      write('createError', '');
      try {
        const ok = await uploadOrOpenEntries(entries, {
          entryName: entryItem ? entryItem.name : '',
          forceLocal: !isCreateOpenUsingBridge(),
          throwOnError: true,
        });
        if (ok) {
          ctx.createOpenEntries = [];
          batch(() => {
            write('createQueuedFiles', []);
            write('createOpenNotice', '');
            write('createModalOpen', false);
          });
        }
      } catch (err) {
        write('createError', (err && err.message) || String(err));
      }
    },
  },
  'studio.openFromUrl': {
    run: async ({args}) => {
      if (read('createUrlBusy', false) || read('createPasteBusy', false)) return;
      const inputEl = typeof document !== 'undefined' ? document.getElementById('studio_create_url_input') : null;
      const raw = String(
        (args && args.url) || (inputEl && typeof inputEl.value === 'string' ? inputEl.value : read('createUrl', '')),
      ).trim();
      if (!raw) {
        write('createError', 'Enter a .glb, .gltf, or .js URL');
        return;
      }
      const gen = ++ctx.hashLoadGen;
      cancelDirectMediaBuild(true);
      batch(() => {
        write('createUrl', raw);
        write('createUrlBusy', true);
        write('createError', '');
      });
      try {
        // Support pasting Studio #s=z: / #s=b: / #p= share URLs directly
        // (unless the URL path itself points directly to a model/script file).
        const hashIdx = raw.indexOf('#');
        const beforeHash = hashIdx >= 0 ? raw.slice(0, hashIdx) : raw;
        const beforeHashPath = beforeHash.split('?')[0];
        let targetRaw = raw;
        let explicitConfig = '';
        if (hashIdx >= 0 && !/\.(glb|gltf|m?js)$/i.test(beforeHashPath)) {
          const hp = new URLSearchParams(raw.slice(hashIdx + 1));
          const sParam = hp.get('s');
          if (sParam) {
            const code = await decodeSceneParam(sParam);
            if (gen !== ctx.hashLoadGen) return;
            refreshCurrentLocalNavSnapshot();
            const prevSnap = captureSceneSnapshot();
            beginPendingCompile('url', prevSnap, 'shared.js', false, '', {
              sceneCode: sParam,
              push: true,
            });
            ctx.localOverrideSession = true;
            openLocalScript('shared.js', code, {
              title: 'Shared scene',
              summary: 'Shared link',
              viewerConfig: DEMO_VIEWER_CONFIG,
              silentLoading: true,
              keepBlobUrls: true,
            });
            return;
          }
          const pParam = hp.get('p');
          if (pParam) {
            if (ctx.demoCatalog.length === 0) await loadDemoManifest();
            if (gen !== ctx.hashLoadGen) return;
            if (!findDemo(pParam)) {
              batch(() => {
                write('createUrlBusy', false);
                write('createError', 'Unknown demo "' + pParam + '"');
              });
              return;
            }
            const ok = await loadDemoById(pParam, true);
            write('createUrlBusy', false);
            if (ok) write('createModalOpen', false);
            else write('createError', 'Failed to load demo "' + pParam + '"');
            return;
          }
        }
        const qIdx = beforeHash.indexOf('?');
        if (qIdx >= 0 && !/\.(glb|gltf|m?js)$/i.test(beforeHashPath)) {
          const sp = new URLSearchParams(beforeHash.slice(qIdx + 1));
          const qModel = String(sp.get('model') || '').trim();
          const qConfig = String(sp.get('config') || '').trim();
          const qDemo = String(sp.get('demo') || '').trim();
          if (!qModel && qDemo) {
            if (ctx.demoCatalog.length === 0) await loadDemoManifest();
            if (gen !== ctx.hashLoadGen) return;
            if (!findDemo(qDemo)) {
              batch(() => {
                write('createUrlBusy', false);
                write('createError', 'Unknown demo "' + qDemo + '"');
              });
              return;
            }
            const ok = await loadDemoById(qDemo, true);
            write('createUrlBusy', false);
            if (ok) write('createModalOpen', false);
            else write('createError', 'Failed to load demo "' + qDemo + '"');
            return;
          }
          if (qModel) {
            targetRaw = qModel;
            explicitConfig = qConfig;
          }
        }
        await openModelFromUrl(targetRaw, true, {
          allowExternalJs: true,
          silentToast: true,
          throwOnError: true,
          silentLoading: true,
          trackPending: true,
          config: explicitConfig,
        });
      } catch (err) {
        clearPendingCompile();
        batch(() => {
          write('createUrlBusy', false);
          write('createError', (err && err.message) || String(err));
        });
      }
    },
  },
  'studio.loadStarterScript': {
    run: async () => {
      write('createError', '');
      try {
        if (ctx.demoCatalog.length === 0) await loadDemoManifest();
        const preset = findDemo('espresso') || ctx.demoCatalog.find((d) => d.featured) || ctx.demoCatalog[0];
        if (!preset) {
          throw new Error('No example scenes are available');
        }
        const res = await fetch(sceneAssetUrl(preset.file), {cache: 'no-store'});
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const code = await res.text();
        batch(() => {
          write('createPasteFilename', preset.file);
          write('createPasteCode', code);
          write('createError', '');
        });
      } catch (err) {
        write('createError', 'Could not load example: ' + ((err && err.message) || String(err)));
      }
    },
  },
  'studio.compilePastedScript': {
    run: async ({args}) => {
      if (read('createPasteBusy', false) || read('createUrlBusy', false)) return;
      const ta = typeof document !== 'undefined' ? document.getElementById('studio_create_paste_input') : null;
      const code = String(
        (args && typeof args.code === 'string' ? args.code : '') ||
          (ta && typeof ta.value === 'string' ? ta.value : read('createPasteCode', '')),
      );
      if (!code.trim()) {
        write('createError', 'Paste a Three.js script first');
        return;
      }
      ctx.hashLoadGen += 1;
      cancelDirectMediaBuild(true);
      const rawName = String((args && args.filename) || read('createPasteFilename', 'scene.js')).trim() || 'scene.js';
      const filename = /\.m?js$/i.test(rawName) ? rawName : rawName + '.js';
      batch(() => {
        write('createPasteFilename', filename);
        write('createPasteCode', code);
        write('createPasteBusy', true);
        write('createError', '');
      });
      if (isBridgeProjectActive() && read('createModalIntent', 'create') === 'replace') {
        const base = normalizeBaseUrl(read('bridgeUrl', ''));
        try {
          const res = await fetch(apiUrl(base, '/project/files'), {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({
              path: filename,
              content: code,
              rebuild: true,
              summary: 'Pasted ' + filename,
            }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error((data && data.error) || 'HTTP ' + res.status);
          if (data && data.project) applyProject(data.project, base, false);
          batch(() => {
            write('createPasteBusy', false);
            write('createModalOpen', false);
          });
          showToast('Saved & compiled ' + filename);
        } catch (err) {
          batch(() => {
            write('createPasteBusy', false);
            write('createError', (err && err.message) || String(err));
          });
        }
        return;
      }
      refreshCurrentLocalNavSnapshot();
      const prevSnap = captureSceneSnapshot();
      ctx.localOverrideSession = true;
      beginPendingCompile('paste', prevSnap, filename, false, '', {
        clearScene: true,
        push: true,
        recordLocalNav: true,
      });
      openLocalScript(filename, code, {
        title: filename.replace(/\.m?js$/i, ''),
        summary: 'Pasted script',
        viewerConfig: DEMO_VIEWER_CONFIG,
        silentLoading: true,
        keepBlobUrls: true,
      });
    },
  },
  'studio.setCreateMediaWorkflow': {
    run: ({args}) => {
      if (read('createMediaBusy', false)) return;
      const raw = String((args && args.workflow) || 'general').trim().toLowerCase();
      write('createMediaWorkflow', raw === 'architecture' ? 'architecture' : 'general');
      syncCreateMediaCapability();
    },
  },
  'studio.loadSampleAduDrawings': {
    run: async () => {
      const reqGen = ++ctx.sampleAduReqGen;
      batch(() => {
        write('createMediaSampleBusy', true);
        write('createError', '');
      });
      try {
        const res = await fetch(studioAssetUrl('samples/pacific-adu/manifest.json'), {cache: 'no-store'});
        if (!res.ok) throw new Error('Sample ADU drawings are not bundled in this build.');
        const manifest = await res.json();
        const sheets = Array.isArray(manifest && manifest.sheets) ? manifest.sheets : [];
        if (sheets.length === 0) throw new Error('Sample ADU manifest contains no sheets.');
        const loaded = [];
        for (const sh of sheets) {
          const fname = String((sh && sh.file) || '').trim();
          if (!fname || fname === '.' || /[\\/]/.test(fname) || fname.includes('..')) continue;
          const url = studioAssetUrl('samples/pacific-adu/' + encodeURIComponent(fname));
          const imgRes = await fetch(url, {cache: 'no-store'});
          if (!imgRes.ok) throw new Error('Failed to load sample sheet ' + fname);
          const blob = await imgRes.blob();
          const mime = String((sh && sh.mimeType) || 'image/png');
          const fileObj =
            typeof File === 'function' ? new File([blob], fname, {type: mime}) : blob;
          loaded.push({name: fname, file: fileObj, uri: url, size: Number(blob.size) || 0, isSampleAdu: true});
        }
        if (loaded.length === 0) throw new Error('Sample ADU manifest contains no valid sheets.');
        if (reqGen !== ctx.sampleAduReqGen) return;
        revokeCreateMediaBlobUrls();
        ctx.createMediaEntries = [];
        queueCreateMediaEntries(loaded);
        batch(() => {
          write('createMediaWorkflow', 'architecture');
          if (!String(read('createMediaPrompt', '')).trim()) {
            write('createMediaPrompt', SAMPLE_ADU_PROMPT);
          }
          write('createMediaSampleBusy', false);
        });
        syncCreateMediaCapability();
        showToast('Loaded ' + loaded.length + ' Pacific ADU sample sheets (Architecture mode)');
      } catch (err) {
        if (reqGen !== ctx.sampleAduReqGen) return;
        batch(() => {
          write('createMediaSampleBusy', false);
          write('createError', (err && err.message) || String(err));
        });
      }
    },
  },
  'studio.setCreatePromptWorkflow': {
    run: ({args}) => {
      if (read('createPromptBusy', false)) return;
      const raw = String((args && args.workflow) || 'general').trim().toLowerCase();
      write('createPromptWorkflow', raw === 'architecture' ? 'architecture' : 'general');
      syncCreateMediaCapability();
    },
  },
  'studio.submitCreateFromPrompt': {
    run: async ({args}) => {
      if (ctx.submitCreatePromptInFlight || read('createPromptBusy', false)) return;
      if (read('isEditing', false)) {
        write('createError', 'An AI build or edit is already running. Wait for it to finish first.');
        return;
      }
      const ta = typeof document !== 'undefined' ? document.getElementById('studio_create_prompt_input') : null;
      const userPrompt = String(
        (args && typeof args.prompt === 'string' ? args.prompt : '') ||
          (ta && typeof ta.value === 'string' ? ta.value : read('createPromptText', '')),
      ).trim();
      if (!userPrompt) {
        write('createError', 'Describe the 3D scene you want to generate first.');
        return;
      }
      syncCreateMediaCapability();
      const mode = String(read('createPromptMode', 'offline'));
      if (!read('createPromptCanSubmit', false) || mode === 'offline') {
        write('createError', 'Configure a Direct API key or connect a local Bridge first.');
        return;
      }
      ctx.submitCreatePromptInFlight = true;
      const workflow = String(read('createPromptWorkflow', 'general')) === 'architecture' ? 'architecture' : 'general';
      batch(() => {
        write('createPromptText', userPrompt);
        write('createPromptBusy', true);
        write('createError', '');
      });
      let pendingRun = null;
      try {
        if (mode === 'bridge') {
          const archNote =
            workflow === 'architecture'
              ? '\n\nFollow the architecture authoring workflow in skills/three-live-architecture/SKILL.md (meters, closed dimension chains, world-space door orientation via resolveDoorOrientation, checkPocketCavity, shadow-free glazing, semantic names, and curated bookmarks).'
              : '';
          const fullPrompt =
            'Create a new 3D Three-Live scene from scratch matching the prompt below. Replace the active scene entry cleanly and use the available MCP/validation tools to inspect and verify geometry, proportions, and lighting.' +
            archNote +
            '\n\nPrompt: ' +
            userPrompt;
          ctx.localOverrideSession = false;
          ctx.loadedDemoId = '';
          ctx.loadedDemoSource = '';
          batch(() => {
            write('activeDemoId', '');
            write('createPromptText', '');
            write('createPromptWorkflow', 'general');
            write('createPromptBusy', false);
            write('createModalOpen', false);
            write('drawerOpen', true);
            write('activeTab', 'edit');
          });
          pendingRun = () => startBridgeEdit(fullPrompt, [], 'full');
        } else if (mode === 'direct-ok') {
          ctx.pendingImage = null;
          ctx.pendingMediaJob = null;
          const jobToRun = {items: [], workflow, isSampleAdu: false, isPromptOnly: true};
          batch(() => {
            write('directPendingImage', '');
            write('createPromptText', '');
            write('createPromptWorkflow', 'general');
            write('createPromptBusy', false);
            write('createModalOpen', false);
            write('drawerOpen', true);
            write('activeTab', 'edit');
          });
          pendingRun = () => runDirectEdit(userPrompt, [], 'full', jobToRun);
        } else {
          throw new Error('Configure a Direct API key or connect a local Bridge first.');
        }
      } catch (err) {
        batch(() => {
          write('createPromptBusy', false);
          write('createError', (err && err.message) || String(err));
        });
      } finally {
        ctx.submitCreatePromptInFlight = false;
      }
      if (pendingRun) await pendingRun();
    },
  },
  'studio.submitCreateFromMedia': {
    run: async ({args}) => {
      if (ctx.submitCreateMediaInFlight || read('createMediaBusy', false) || read('createMediaSampleBusy', false)) return;
      if (read('isEditing', false)) {
        write('createError', 'An AI build or edit is already running. Wait for it to finish first.');
        return;
      }
      syncCreateMediaCapability();
      if (!read('createMediaCanSubmit', false) || ctx.createMediaEntries.length === 0) return;
      ctx.submitCreateMediaInFlight = true;
      ctx.sampleAduReqGen += 1;
      const mode = String(read('createMediaMode', 'offline'));
      const workflow = String(read('createMediaWorkflow', 'general')) === 'architecture' ? 'architecture' : 'general';
      const userPrompt = String((args && args.prompt) || read('createMediaPrompt', '')).trim();
      const items = ctx.createMediaEntries.slice();
      batch(() => {
        write('createMediaSampleBusy', false);
        write('createMediaBusy', true);
        write('createError', '');
      });
      let pendingRun = null;
      try {
        if (mode === 'bridge') {
          const ok = await uploadOrOpenEntries(items, {
            forceBridge: true,
            forceKind: 'reference',
            skipRebuild: true,
            skipApplyProject: true,
            throwOnError: true,
          });
          if (!ok) throw new Error('Failed to upload reference files');
          const names = items.map((e) => 'references/' + e.name).join(', ');
          const archNote =
            workflow === 'architecture'
              ? '\n\nFollow the architecture authoring workflow in skills/three-live-architecture/SKILL.md (meters, closed dimension chains, world-space door orientation via resolveDoorOrientation, checkPocketCavity, shadow-free glazing, semantic names, and curated bookmarks).'
              : '';
          const fullPrompt =
            'Construct a 3D Three-Live scene from the uploaded reference file(s): ' +
            names +
            '. Use the available MCP/validation tools to inspect and verify geometry and proportions.' +
            archNote +
            (userPrompt ? '\n\nUser instructions: ' + userPrompt : '');
          revokeCreateMediaBlobUrls();
          ctx.createMediaEntries = [];
          ctx.localOverrideSession = false;
          ctx.loadedDemoId = '';
          ctx.loadedDemoSource = '';
          batch(() => {
            write('activeDemoId', '');
            write('createMediaFiles', []);
            write('createMediaCanSubmit', false);
            write('createMediaPrompt', '');
            write('createMediaWorkflow', 'general');
            write('createMediaBusy', false);
            write('createModalOpen', false);
            write('drawerOpen', true);
            write('activeTab', 'edit');
          });
          pendingRun = () => startBridgeEdit(fullPrompt, [], 'full');
        } else if (mode === 'direct-ok') {
          if (items.length > MAX_DIRECT_MEDIA_FILES) {
            throw new Error('Direct API supports up to ' + MAX_DIRECT_MEDIA_FILES + ' files at once.');
          }
          const bundle = window.ThreeLiveBundle;
          const useSingleBundle =
            items.length === 1 &&
            !items[0].isPdf &&
            workflow === 'general' &&
            Boolean(bundle && typeof bundle.compileFromImage === 'function') &&
            /\.(png|jpe?g|webp)$/i.test(items[0].name);
          const isSampleAdu = items.length > 0 && items.every((e) => Boolean(e.isSampleAdu));
          const fallbackPrompt =
            workflow === 'architecture'
              ? (isSampleAdu ? SAMPLE_ADU_PROMPT : DEFAULT_ARCH_PROMPT)
              : 'Build a detailed 3D scene matching ' + (items.length === 1 ? 'this reference image.' : 'these reference files.');
          let jobToRun = null;
          if (useSingleBundle) {
            const first = items[0];
            // Materialize blob BEFORE revoking blob: URLs returned by Web showFilePicker.
            const blob = await entryToBlob(first);
            const sz = Number(blob && blob.size) || 0;
            if (sz <= 0) throw new Error('File ' + first.name + ' is empty.');
            if (sz > MAX_DIRECT_MEDIA_TOTAL_BYTES) {
              throw new Error('Direct API attachments exceed the 20 MB limit.');
            }
            const dataUrl = await readFileAsDataUrl(blob);
            ctx.pendingImage = {name: first.name, dataUrl};
            ctx.pendingMediaJob = null;
          } else {
            const materialized = [];
            let totalBytes = 0;
            for (const it of items) {
              const blob = await entryToBlob(it);
              const sz = Number(blob && blob.size) || 0;
              if (sz <= 0) throw new Error('File ' + it.name + ' is empty.');
              totalBytes += sz;
              if (totalBytes > MAX_DIRECT_MEDIA_TOTAL_BYTES) {
                throw new Error('Direct API attachments exceed the 20 MB limit.');
              }
              materialized.push({name: it.name, file: blob, isPdf: it.isPdf});
            }
            ctx.pendingImage = null;
            ctx.pendingMediaJob = null;
            jobToRun = {items: materialized, workflow, isSampleAdu};
          }
          const badge = items.length === 1 ? items[0].name : items.length + ' files';
          revokeCreateMediaBlobUrls();
          ctx.createMediaEntries = [];
          batch(() => {
            write('directPendingImage', badge);
            write('createMediaFiles', []);
            write('createMediaCanSubmit', false);
            write('createMediaPrompt', '');
            write('createMediaWorkflow', 'general');
            write('createMediaBusy', false);
            write('createModalOpen', false);
            write('drawerOpen', true);
            write('activeTab', 'edit');
          });
          pendingRun = () => runDirectEdit(userPrompt || fallbackPrompt, [], 'full', jobToRun);
        } else {
          throw new Error('Configure a Direct API key or connect a local Bridge first.');
        }
      } catch (err) {
        batch(() => {
          write('createMediaBusy', false);
          write('createError', (err && err.message) || String(err));
        });
      } finally {
        ctx.submitCreateMediaInFlight = false;
      }
      if (pendingRun) await pendingRun();
    },
  },
};
