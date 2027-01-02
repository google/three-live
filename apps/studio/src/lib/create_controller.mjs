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

/**
 * Shared Create/Replace modal dialog, workflow toggles, starter script loader,
 * and pasted-script compile controller across Web, Android, and iOS.
 */

import {DEMO_VIEWER_CONFIG} from './bridge_setup.mjs';
import {refreshCurrentLocalNavSnapshot} from './navigation.mjs';
import {findDemo, loadDemoManifest, loadDemoSource} from './scene_open.mjs';
import {
  asStr,
  batch,
  callHost,
  getFetch,
  isBridgeProjectActive,
  nowMs,
  readBool,
  readStr,
  sctx,
  showToast,
  sreg,
  write,
} from './studio_store.mjs';
import {apiUrl, fitsUtf8Bytes, normalizeBaseUrl} from './url_utils.mjs';

const MAX_MOBILE_HOST_ARGS_BYTES = 256 * 1024 - 2048;

export function openCreateDialog(args) {
  const a = args || {};
  const intent = asStr(a.intent, readBool('hasModel', false) ? 'replace' : 'create');
  const rawTab = asStr(a.tab, 'open');
  const tab = rawTab === 'prompt' || rawTab === 'paste' || rawTab === 'media' ? rawTab : 'open';
  batch(() => {
    write('createModalIntent', intent === 'replace' ? 'replace' : 'create');
    write('createTab', tab);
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
  if (typeof sreg.clearCreateOpenEntries === 'function') sreg.clearCreateOpenEntries();
  if (typeof sreg.clearCreateMediaEntries === 'function') sreg.clearCreateMediaEntries();
  if (typeof sreg.syncCreateMediaCapability === 'function') sreg.syncCreateMediaCapability();
}

export async function closeCreateDialog() {
  sctx.hashLoadGen += 1;
  sctx.sampleAduReqGen += 1;
  write('createMediaSampleBusy', false);
  if (!sctx.submitCreateOpenInFlight && typeof sreg.clearCreateOpenEntries === 'function') {
    sreg.clearCreateOpenEntries();
  }
  if (typeof sreg.clearCreateMediaEntries === 'function') sreg.clearCreateMediaEntries();
  const restored = await callHost('studio.host.snapshot', {
    op: 'closePending',
    kinds: ['paste', 'url'],
  }).catch(() => null);
  if (restored && restored.restored && typeof sreg.syncLifecycleFromRestore === 'function') {
    sreg.syncLifecycleFromRestore(restored);
  }
  batch(() => {
    write('createModalOpen', false);
    write('createUrlBusy', false);
    write('createPasteBusy', false);
    write('createMediaFiles', []);
    write('createMediaCanSubmit', false);
    write('createMediaPrompt', '');
    write('createMediaWorkflow', 'general');
    write('createMediaSampleBusy', false);
    write('createMediaBusy', false);
    write('createPromptText', '');
    write('createPromptWorkflow', 'general');
    write('createPromptBusy', false);
    write('createError', '');
  });
}

export function setCreateMediaWorkflow(workflow) {
  if (readBool('createMediaBusy', false)) return;
  const raw = asStr(workflow, 'general').trim().toLowerCase();
  write('createMediaWorkflow', raw === 'architecture' ? 'architecture' : 'general');
  if (typeof sreg.syncCreateMediaCapability === 'function') sreg.syncCreateMediaCapability();
}

export function setCreatePromptWorkflow(workflow) {
  if (readBool('createPromptBusy', false)) return;
  const raw = asStr(workflow, 'general').trim().toLowerCase();
  write('createPromptWorkflow', raw === 'architecture' ? 'architecture' : 'general');
  if (typeof sreg.syncCreateMediaCapability === 'function') sreg.syncCreateMediaCapability();
}

export async function loadStarterScript() {
  write('createError', '');
  try {
    if (sctx.demoCatalog.length === 0) await loadDemoManifest();
    const preset =
      findDemo('espresso') ||
      sctx.demoCatalog.find((d) => d.featured && /\.m?js$/i.test(d.file)) ||
      sctx.demoCatalog.find((d) => /\.m?js$/i.test(d.file));
    if (!preset) {
      throw new Error('No example scenes are available');
    }
    const code = await loadDemoSource(preset);
    batch(() => {
      write('createPasteFilename', preset.file);
      write('createPasteCode', code);
      write('createError', '');
    });
  } catch (err) {
    write('createError', 'Could not load example: ' + ((err && err.message) || String(err)));
  }
}

export async function compilePastedScript(args) {
  if (readBool('createPasteBusy', false) || readBool('createUrlBusy', false)) return;
  const gen = ++sctx.hashLoadGen;
  batch(() => {
    write('createPasteBusy', true);
    write('createError', '');
  });
  const a = args || {};
  let code = typeof a.code === 'string' && a.code ? a.code : '';
  if (!code && sctx.platform === 'web') {
    const inp = await callHost('studio.host.viewport', {
      op: 'readInput',
      id: 'studio_create_paste_input',
    }).catch(() => null);
    if (gen !== sctx.hashLoadGen) {
      return;
    }
    if (inp && typeof inp.value === 'string' && inp.value) code = inp.value;
  }
  if (!code) code = readStr('createPasteCode', '');
  if (!code.trim()) {
    batch(() => {
      write('createPasteBusy', false);
      write('createError', 'Paste a Three.js script first');
    });
    return;
  }
  if (typeof sreg.cancelDirectMediaBuild === 'function') sreg.cancelDirectMediaBuild(true);
  if (gen !== sctx.hashLoadGen) {
    return;
  }
  const rawName = asStr(a.filename, readStr('createPasteFilename', 'scene.js')).trim() || 'scene.js';
  const filename = /\.m?js$/i.test(rawName) ? rawName : rawName + '.js';
  batch(() => {
    write('createPasteFilename', filename);
    write('createPasteCode', code);
  });

  if (isBridgeProjectActive() && readStr('createModalIntent', 'create') === 'replace') {
    const fetchFn = getFetch();
    const base = normalizeBaseUrl(readStr('bridgeUrl', sctx.defaultBridgeUrl));
    try {
      if (!fetchFn) throw new Error('Network unavailable');
      const res = await fetchFn(apiUrl(base, '/project/files'), {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          path: filename,
          content: code,
          rebuild: true,
          summary: 'Pasted ' + filename,
        }),
      });
      if (gen !== sctx.hashLoadGen) {
        return;
      }
      const data = await res.json().catch(() => ({}));
      if (!res || !res.ok) throw new Error((data && data.error) || 'HTTP ' + (res ? res.status : 'error'));
      if (gen !== sctx.hashLoadGen) {
        return;
      }
      if (data && data.project && typeof sreg.applyProject === 'function') {
        await sreg.applyProject(data.project, base, false);
        if (gen !== sctx.hashLoadGen) {
          return;
        }
      }
      batch(() => {
        write('createPasteBusy', false);
        write('createModalOpen', false);
      });
      showToast('Saved & compiled ' + filename);
    } catch (err) {
      if (gen !== sctx.hashLoadGen) {
        return;
      }
      batch(() => {
        write('createPasteBusy', false);
        write('createError', (err && err.message) || String(err));
      });
    }
    return;
  }

  write('urlBackedScript', false);
  const openPayload = {
    op: 'openScript',
    name: filename,
    text: code,
    title: filename.replace(/\.m?js$/i, ''),
    subtitle: '',
    demoId: '',
    summary: 'Pasted script',
    viewerConfig: DEMO_VIEWER_CONFIG,
    sidecar: null,
    silentLoading: true,
    keepBlobUrls: true,
  };
  if (sctx.platform !== 'web' && !fitsUtf8Bytes(JSON.stringify(openPayload), MAX_MOBILE_HOST_ARGS_BYTES)) {
    batch(() => {
      write('createPasteBusy', false);
      write('createError', 'Script exceeds 256 KB IPC limit for in-app compilation — edit via a local Bridge.');
    });
    return;
  }

  let pendingStarted = false;
  try {
    await refreshCurrentLocalNavSnapshot();
    if (gen !== sctx.hashLoadGen) {
      return;
    }
    await callHost('studio.host.snapshot', {
      op: 'beginPending',
      kind: 'paste',
      name: filename,
      pushHistory: false,
      nextCode: '',
      pendingUrlUpdate: {clearScene: true, push: true, recordLocalNav: true},
    });
    pendingStarted = true;
    if (gen !== sctx.hashLoadGen) {
      const restored = await callHost('studio.host.snapshot', {op: 'closePending', kinds: ['paste']}).catch(
        () => null,
      );
      if (restored && restored.restored && typeof sreg.syncLifecycleFromRestore === 'function') {
        sreg.syncLifecycleFromRestore(restored);
      }
      return;
    }
    sctx.lastViewerConfig = DEMO_VIEWER_CONFIG;
    sctx.activeExplicitConfig = null;
    sctx.activeExplicitTitle = true;
    sctx.activeExplicitSubtitle = false;
    sctx.activeSceneThreeLiveApplied = false;
    sctx.userTouchedMood = false;
    sctx.userTouchedView = false;
    sctx.localOverrideSession = true;
    sctx.explicitLayersFromBridge = false;
    sctx.loadedDemoId = '';
    sctx.activeModelConfigUrl = '';
    sctx.scriptCompileStartedAt = nowMs();
    await callHost('studio.host.openScene', openPayload);
  } catch (err) {
    if (pendingStarted) {
      const restored = await callHost('studio.host.snapshot', {
        op: 'closePending',
        kinds: ['paste'],
      }).catch(() => null);
      if (restored && restored.restored && typeof sreg.syncLifecycleFromRestore === 'function') {
        sreg.syncLifecycleFromRestore(restored);
      }
    }
    if (gen === sctx.hashLoadGen) {
      batch(() => {
        write('createPasteBusy', false);
        write('createError', (err && err.message) || String(err));
      });
    }
  }
}
