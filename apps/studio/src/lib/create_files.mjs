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
 * Shared file-picker, Create modal removal/submission, sample ADU loader, and
 * prompt/media-to-3D entry points across Web, Android, and iOS.
 */

import {startBridgeEdit} from './bridge_client.mjs';
import {
  clearCreateMediaEntries,
  clearCreateOpenEntries,
  handleCreateOpenPicked,
  isCreateOpenUsingBridge,
  openFilePickerHandles,
  queueCreateMediaEntries,
  syncCreateMediaCapability,
  syncCreateMediaUi,
  syncCreateOpenUi,
  uploadOrOpenEntries,
} from './create_queue.mjs';
import {cancelDirectMediaBuild, clearPendingImage, runDirectEdit} from './direct_edit.mjs';
import {
  ARCH_BRIDGE_NOTE,
  DEFAULT_ARCH_PROMPT,
  MAX_DIRECT_MEDIA_FILES,
  MAX_DIRECT_MEDIA_TOTAL_BYTES,
  SAMPLE_ADU_PROMPT,
  isJsFilename,
  isModelFilename,
} from './llm_prompts.mjs';
import {
  asStr,
  batch,
  callHost,
  getBlobs,
  readBool,
  readStr,
  releaseBlobSafe,
  sctx,
  showToast,
  write,
} from './studio_store.mjs';

export async function pickFiles(args) {
  const mode = asStr(args && args.mode, 'all');
  const isAndroid = sctx.platform === 'android';
  const mimeTypes = isAndroid
    ? mode === 'reference'
      ? ['image/*', 'application/pdf']
      : ['*/*', 'application/octet-stream']
    : mode === 'model'
      ? ['.glb', '.gltf', '.js', '.mjs', '.bin', 'model/gltf-binary', 'model/gltf+json', 'text/javascript', 'image/*']
      : mode === 'source'
        ? ['.js', '.mjs', 'application/javascript', 'text/javascript']
        : mode === 'reference'
          ? ['.pdf', 'application/pdf', 'image/*']
          : ['.glb', '.gltf', '.js', '.mjs', '.bin', '.pdf', 'image/*', 'model/gltf-binary', 'application/pdf'];
  try {
    const handles = await openFilePickerHandles(mimeTypes, true);
    if (handles.length > 0) await uploadOrOpenEntries(handles);
  } catch (err) {
    showToast('File picker error: ' + asStr(err && err.message, String(err)));
  }
}

export async function pickCreateFiles(args) {
  const kind = asStr(args && args.kind, 'open');
  const isAndroid = sctx.platform === 'android';
  const mimeTypes = isAndroid
    ? kind === 'media'
      ? ['image/*', 'application/pdf']
      : ['*/*', 'application/octet-stream']
    : kind === 'media'
      ? ['.png', '.jpg', '.jpeg', '.webp', '.pdf', 'image/*', 'application/pdf']
      : [
          '.glb', '.gltf', '.js', '.mjs', '.bin', '.png', '.jpg', '.jpeg', '.webp',
          '.ktx2', '.hdr', '.exr', '.svg', 'model/gltf-binary', 'model/gltf+json',
          'text/javascript', 'application/javascript', 'image/*',
        ];
  try {
    const handles = await openFilePickerHandles(mimeTypes, true);
    if (handles.length === 0) return;
    write('createError', '');
    if (kind === 'media') queueCreateMediaEntries(handles);
    else await handleCreateOpenPicked(handles);
  } catch (err) {
    write('createError', 'File picker error: ' + asStr(err && err.message, String(err)));
  }
}

export function removeCreateFile(args) {
  if (readBool('createMediaBusy', false)) return;
  const a = args || {};
  const kind = asStr(a.kind, 'open');
  const clearAll = a.all === true || a.all === 'true';
  const id = asStr(a.id, '');
  if (kind === 'media' && clearAll) {
    clearCreateMediaEntries();
    write('createMediaSampleBusy', false);
    syncCreateMediaUi();
    return;
  }
  if (!id) return;
  if (kind === 'media') {
    const removed = sctx.createMediaEntries.find((e) => e.id === id);
    sctx.createMediaEntries = sctx.createMediaEntries.filter((e) => e.id !== id);
    if (removed && removed.blobId) void releaseBlobSafe(removed.blobId);
    syncCreateMediaUi();
  } else {
    const removed = sctx.createOpenEntries.find((e) => e.id === id);
    sctx.createOpenEntries = sctx.createOpenEntries.filter((e) => e.id !== id);
    if (removed && removed.blobId) void releaseBlobSafe(removed.blobId);
    syncCreateOpenUi();
  }
}

export async function submitCreateFiles() {
  if (sctx.createOpenEntries.length === 0) return;
  const entries = sctx.createOpenEntries.slice();
  if (!entries.some((e) => isModelFilename(e.name) || isJsFilename(e.name))) {
    write('createError', 'Add a .glb, .gltf, or .js file as the scene entry.');
    return;
  }
  const entryItem = entries.find((e) => e.isEntry);
  cancelDirectMediaBuild(true);
  write('createError', '');
  sctx.submitCreateOpenInFlight = true;
  try {
    const ok = await uploadOrOpenEntries(entries, {
      entryName: entryItem ? entryItem.name : '',
      forceLocal: !isCreateOpenUsingBridge(),
      throwOnError: true,
      keepHandles: true,
    });
    if (ok) {
      clearCreateOpenEntries();
      batch(() => {
        write('createQueuedFiles', []);
        write('createOpenNotice', '');
        write('createModalOpen', false);
      });
    }
  } catch (err) {
    write('createError', asStr(err && err.message, String(err)));
  } finally {
    sctx.submitCreateOpenInFlight = false;
  }
}

export async function loadSampleAduDrawings() {
  const reqGen = ++sctx.sampleAduReqGen;
  batch(() => {
    write('createMediaSampleBusy', true);
    write('createError', '');
  });
  const loaded = [];
  let committed = false;
  try {
    const manRes = await callHost('studio.host.openScene', {
      op: 'readAsset',
      path: 'samples/pacific-adu/manifest.json',
      asBlob: false,
    });
    if (!manRes || !manRes.text) throw new Error('Sample ADU drawings are not bundled in this build.');
    const manifest = JSON.parse(manRes.text);
    const sheets = Array.isArray(manifest && manifest.sheets) ? manifest.sheets : [];
    if (sheets.length === 0) throw new Error('Sample ADU manifest contains no sheets.');
    for (let i = 0; i < sheets.length; i++) {
      const sh = sheets[i];
      const fname = asStr(sh && sh.file, '').trim();
      if (!fname || fname === '.' || fname.includes('/') || fname.includes('\\') || fname.includes('..')) continue;
      const shRes = await callHost('studio.host.openScene', {
        op: 'readAsset',
        path: 'samples/pacific-adu/' + fname,
        asBlob: true,
        mimeType: asStr(sh && sh.mimeType, 'image/png'),
      });
      if (!shRes || !shRes.blobId) throw new Error('Failed to load sample sheet ' + fname);
      loaded.push({
        blobId: asStr(shRes.blobId, ''),
        name: fname,
        mimeType: asStr(shRes.mimeType, 'image/png'),
        byteLength: Number(shRes.byteLength) || 0,
        isSampleAdu: true,
      });
      if (reqGen !== sctx.sampleAduReqGen) return;
    }
    if (loaded.length === 0) throw new Error('Sample ADU manifest contains no valid sheets.');
    if (reqGen !== sctx.sampleAduReqGen) return;
    clearCreateMediaEntries();
    sctx.sampleAduReqGen = reqGen;
    queueCreateMediaEntries(loaded);
    committed = true;
    batch(() => {
      write('createMediaWorkflow', 'architecture');
      if (!readStr('createMediaPrompt', '').trim()) write('createMediaPrompt', SAMPLE_ADU_PROMPT);
      write('createMediaSampleBusy', false);
    });
    syncCreateMediaCapability();
    showToast('Loaded ' + loaded.length + ' Pacific ADU sample sheets (Architecture mode)');
  } catch (err) {
    if (reqGen !== sctx.sampleAduReqGen) return;
    batch(() => {
      write('createMediaSampleBusy', false);
      write('createError', asStr(err && err.message, String(err)));
    });
  } finally {
    if (!committed) {
      for (let i = 0; i < loaded.length; i++) void releaseBlobSafe(loaded[i].blobId);
    }
  }
}

export async function submitCreateFromPrompt(args) {
  if (sctx.submitCreatePromptInFlight || readBool('createPromptBusy', false)) return;
  if (readBool('isEditing', false)) {
    write('createError', 'An AI build or edit is already running. Wait for it to finish first.');
    return;
  }
  let userPrompt = asStr(args && typeof args.prompt === 'string' ? args.prompt : '', '').trim();
  if (!userPrompt && sctx.platform === 'web') {
    const inp = await callHost('studio.host.viewport', {op: 'readInput', id: 'studio_create_prompt_input'}).catch(() => null);
    if (inp && typeof inp.value === 'string') userPrompt = inp.value.trim();
  }
  if (!userPrompt) userPrompt = readStr('createPromptText', '').trim();
  if (!userPrompt) {
    write('createError', 'Describe the 3D scene you want to generate first.');
    return;
  }
  syncCreateMediaCapability();
  const mode = readStr('createPromptMode', 'offline');
  if (!readBool('createPromptCanSubmit', false) || mode === 'offline') {
    write('createError', 'Configure a Direct API key or connect a local Bridge first.');
    return;
  }
  sctx.submitCreatePromptInFlight = true;
  const workflow = readStr('createPromptWorkflow', 'general') === 'architecture' ? 'architecture' : 'general';
  batch(() => {
    write('createPromptText', userPrompt);
    write('createPromptBusy', true);
    write('createError', '');
  });
  let pendingRun = null;
  try {
    if (mode === 'bridge') {
      const fullPrompt =
        'Create a new 3D Three-Live scene from scratch matching the prompt below. Replace the active scene entry cleanly and use the available MCP/validation tools to inspect and verify geometry, proportions, and lighting.' +
        (workflow === 'architecture' ? ARCH_BRIDGE_NOTE : '') +
        '\n\nPrompt: ' + userPrompt;
      sctx.localOverrideSession = false;
      sctx.loadedDemoId = '';
      batch(() => {
        write('activeDemoId', '');
        write('urlBackedScript', false);
        write('createPromptText', '');
        write('createPromptWorkflow', 'general');
        write('createPromptBusy', false);
        write('createModalOpen', false);
        write('drawerOpen', true);
        write('activeTab', 'edit');
      });
      pendingRun = () => startBridgeEdit(fullPrompt, [], 'full');
    } else if (mode === 'direct-ok') {
      clearPendingImage();
      const jobToRun = {items: [], workflow, isSampleAdu: false, isPromptOnly: true};
      batch(() => {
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
      write('createError', asStr(err && err.message, String(err)));
    });
  } finally {
    sctx.submitCreatePromptInFlight = false;
  }
  if (pendingRun) await pendingRun();
}

export async function submitCreateFromMedia(args) {
  if (sctx.submitCreateMediaInFlight || readBool('createMediaBusy', false) || readBool('createMediaSampleBusy', false)) return;
  if (readBool('isEditing', false)) {
    write('createError', 'An AI build or edit is already running. Wait for it to finish first.');
    return;
  }
  syncCreateMediaCapability();
  if (!readBool('createMediaCanSubmit', false) || sctx.createMediaEntries.length === 0) return;
  sctx.submitCreateMediaInFlight = true;
  sctx.sampleAduReqGen += 1;
  const mode = readStr('createMediaMode', 'offline');
  const workflow = readStr('createMediaWorkflow', 'general') === 'architecture' ? 'architecture' : 'general';
  const userPrompt = asStr((args && args.prompt) || readStr('createMediaPrompt', ''), '').trim();
  const items = sctx.createMediaEntries.slice();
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
        keepHandles: true,
      });
      if (!ok) throw new Error('Failed to upload reference files');
      const names = items.map((e) => 'references/' + e.name).join(', ');
      const fullPrompt =
        'Construct a 3D Three-Live scene from the uploaded reference file(s): ' + names +
        '. Use the available MCP/validation tools to inspect and verify geometry and proportions.' +
        (workflow === 'architecture' ? ARCH_BRIDGE_NOTE : '') +
        (userPrompt ? '\n\nUser instructions: ' + userPrompt : '');
      clearCreateMediaEntries();
      sctx.localOverrideSession = false;
      sctx.loadedDemoId = '';
      batch(() => {
        write('activeDemoId', '');
        write('urlBackedScript', false);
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
      let totalBytes = 0;
      const resolvedSizes = [];
      const blobs = getBlobs();
      for (let i = 0; i < items.length; i++) {
        let sz = Number(items[i].size) || 0;
        if (sz <= 0 && blobs && typeof blobs.stat === 'function' && items[i].blobId) {
          const st = await blobs.stat(items[i].blobId).catch(() => null);
          if (st && typeof st.byteLength === 'number') sz = st.byteLength;
        }
        if (sz <= 0) {
          throw new Error(items[i].name + ' is empty.');
        }
        resolvedSizes.push(sz);
        totalBytes += sz;
      }
      if (totalBytes > MAX_DIRECT_MEDIA_TOTAL_BYTES) {
        throw new Error('Direct API attachments exceed the 20 MB limit.');
      }
      const isSampleAdu = items.length > 0 && items.every((e) => Boolean(e.isSampleAdu));
      const fallbackPrompt =
        workflow === 'architecture'
          ? isSampleAdu
            ? SAMPLE_ADU_PROMPT
            : DEFAULT_ARCH_PROMPT
          : 'Build a detailed 3D scene matching ' + (items.length === 1 ? 'this reference image.' : 'these reference files.');
      const transferred = items.map((it, idx) => ({
        blobId: it.blobId,
        name: it.name,
        size: resolvedSizes[idx],
        mimeType: it.mimeType,
        isPdf: it.isPdf,
      }));
      // Transfer blob ownership to `runDirectMediaBuild` without releasing yet.
      sctx.createMediaEntries = [];
      clearPendingImage();
      const jobToRun = {items: transferred, workflow, isSampleAdu, ownsBlobs: true};
      const badge = items.length === 1 ? items[0].name : items.length + ' files';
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
      write('createError', asStr(err && err.message, String(err)));
    });
  } finally {
    sctx.submitCreateMediaInFlight = false;
  }
  if (pendingRun) await pendingRun();
}
