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
 * Shared Create modal file/media queue state, capability derivation, drag-drop
 * intake, and bridge-upload / local-open orchestration (`BlobHandle`-backed).
 */

import {
  DIRECT_MEDIA_VISUAL_TURNS,
  MAX_DIRECT_MEDIA_FILES,
  MAX_DIRECT_MEDIA_TOTAL_BYTES,
  guessMediaMime,
  isGltfFilename,
  isImageFilename,
  isJsFilename,
  isMediaFilename,
  isModelFilename,
  isPdfFilename,
} from './llm_prompts.mjs';
import {getDirectConfigMeta, isDirectConfiguredMeta} from './llm_providers.mjs';
import {pushLocalNavEntry, refreshCurrentLocalNavSnapshot} from './navigation.mjs';
import {
  asStr,
  batch,
  callHost,
  formatBytes,
  getDevice,
  getFetch,
  isBridgeProjectActive,
  readBool,
  readStr,
  releaseBlobSafe,
  sctx,
  showToast,
  sreg,
  write,
} from './studio_store.mjs';
import {apiUrl, normalizeBaseUrl} from './url_utils.mjs';

const PREFERRED_JS_ENTRIES = ['scene.js', 'index.js', 'main.js', 'scene.mjs', 'index.mjs'];

function pickPrimaryJsEntry(items) {
  if (!Array.isArray(items) || items.length === 0) return null;
  const curEntry = readStr('entryFile', '').trim().toLowerCase().split('/').pop();
  if (curEntry) {
    const hit = items.find((e) => asStr(e && e.name, '').toLowerCase() === curEntry);
    if (hit) return hit;
  }
  for (let i = 0; i < PREFERRED_JS_ENTRIES.length; i++) {
    const hit = items.find((e) => asStr(e && e.name, '').toLowerCase() === PREFERRED_JS_ENTRIES[i]);
    if (hit) return hit;
  }
  return items[0];
}

export function isCreateOpenUsingBridge() {
  return (
    isBridgeProjectActive() &&
    (readBool('hasModel', false) || !readStr('reopenBridgeTitle', '').trim())
  );
}

export async function openFilePickerHandles(mimeTypes, multiple = true) {
  const dev = getDevice();
  if (!dev || typeof dev.showFilePicker !== 'function') {
    throw new Error('File picker unavailable');
  }
  const res = await dev.showFilePicker({mimeTypes, multiple, returnHandles: true});
  if (Array.isArray(res)) return res;
  if (res && res.status === 'picked' && Array.isArray(res.files)) return res.files;
  return [];
}

function normalizeHandle(h) {
  if (!h || typeof h !== 'object') return null;
  const blobId = asStr(h.blobId, '').trim();
  if (!blobId) return null;
  const name = asStr(h.name, 'file') || 'file';
  const size = Number(h.byteLength !== undefined ? h.byteLength : h.size) || 0;
  const mimeType = asStr(h.mimeType, '') || guessMediaMime(name, '');
  return {blobId, name, size, mimeType, isSampleAdu: Boolean(h.isSampleAdu)};
}

export function clearCreateOpenEntries() {
  const prev = sctx.createOpenEntries.slice();
  sctx.createOpenEntries = [];
  for (let i = 0; i < prev.length; i++) {
    void releaseBlobSafe(prev[i] && prev[i].blobId);
  }
}

export function clearCreateMediaEntries() {
  sctx.sampleAduReqGen += 1;
  const prev = sctx.createMediaEntries.slice();
  sctx.createMediaEntries = [];
  for (let i = 0; i < prev.length; i++) {
    void releaseBlobSafe(prev[i] && prev[i].blobId);
  }
}

export function syncCreateOpenUi() {
  const models = sctx.createOpenEntries.filter((e) => isModelFilename(e.name));
  const scripts = sctx.createOpenEntries.filter((e) => isJsFilename(e.name));
  const primary = models[models.length - 1] || pickPrimaryJsEntry(scripts) || null;
  for (let i = 0; i < sctx.createOpenEntries.length; i++) {
    sctx.createOpenEntries[i].isEntry = Boolean(
      primary && sctx.createOpenEntries[i] === primary && sctx.createOpenEntries.length > 1,
    );
  }
  let notice = '';
  if (scripts.length > 1 && !isCreateOpenUsingBridge()) {
    notice = 'Single .js compiles locally; multi-file .js imports require a connected local Bridge.';
  } else if (models.length === 0 && scripts.length === 0 && sctx.createOpenEntries.length > 0) {
    notice = 'Add a .glb, .gltf, or .js file as the scene entry.';
  }
  batch(() => {
    write(
      'createQueuedFiles',
      sctx.createOpenEntries.map((e) => ({
        id: e.id,
        name: e.name,
        sizeLabel: e.sizeLabel || '',
        isEntry: Boolean(e.isEntry),
      })),
    );
    write('createOpenNotice', notice);
  });
}

export function syncCreateMediaCapability() {
  const connected = readBool('bridgeConnected', false);
  const agent = readStr('bridgeAgent', '');
  const bridgeHasRunner = connected && (sctx.bridgeCapabilities.has('coding-agent') || Boolean(agent));
  const mode = readStr('backendMode', 'bridge');
  const cfg = getDirectConfigMeta();
  const directReady = mode === 'direct' && isDirectConfiguredMeta(cfg);
  const count = sctx.createMediaEntries.length;
  const hasPdf = sctx.createMediaEntries.some((e) => e.isPdf);
  let totalBytes = 0;
  for (let i = 0; i < sctx.createMediaEntries.length; i++) {
    totalBytes += Number(sctx.createMediaEntries[i].size) || 0;
  }
  const pdfSupportedDirect =
    sctx.platform !== 'web' || cfg.provider === 'gemini' || cfg.provider === 'anthropic';

  let mediaMode = 'offline';
  let hint =
    'Connect a Direct API key (up to 8 images/PDFs with visual refinement) or a local Bridge + AI runner (full MCP reconstruction).';
  let btnLabel = 'Build 3D Scene';
  let canSubmit = false;
  if (bridgeHasRunner) {
    mediaMode = 'bridge';
    hint = '';
    btnLabel = 'Build 3D Scene';
    canSubmit = count > 0;
  } else if (directReady) {
    btnLabel = 'Generate Draft';
    if (count === 0) {
      mediaMode = 'direct-ok';
      hint =
        'Direct API supports up to ' + MAX_DIRECT_MEDIA_FILES +
        ' images (plus native PDFs on Gemini/Anthropic) with 2 visual refinement passes. For full MCP + GLB audit builds, connect a local Bridge.';
      canSubmit = false;
    } else if (count > MAX_DIRECT_MEDIA_FILES) {
      mediaMode = 'direct-limit';
      hint =
        'Direct API supports up to ' + MAX_DIRECT_MEDIA_FILES +
        ' files at once (currently ' + count + '). Remove extra files or connect a local Bridge.';
      canSubmit = false;
    } else if (totalBytes > MAX_DIRECT_MEDIA_TOTAL_BYTES) {
      mediaMode = 'direct-limit';
      hint = 'Direct API attachments exceed the 20 MB limit. Remove a file or connect a local Bridge.';
      canSubmit = false;
    } else if (hasPdf && !pdfSupportedDirect) {
      mediaMode = 'direct-pdf-unsupported';
      hint =
        'PDF input via Direct API on Web requires Gemini or Anthropic. Switch provider, export sheets as PNG/JPG, or connect a local Bridge.';
      canSubmit = false;
    } else {
      mediaMode = 'direct-ok';
      hint =
        'Uses Direct API for a multi-pass draft (compile repair + up to ' +
        DIRECT_MEDIA_VISUAL_TURNS +
        ' visual refinement passes). For full MCP + GLB audit builds, connect a local Bridge.';
      canSubmit = true;
    }
  }

  let promptMode = 'offline';
  let promptHint =
    'Connect a Direct API key (multi-pass text-to-3D with visual refinement) or a local Bridge + AI runner (full MCP + GLB builds).';
  let promptBtnLabel = 'Generate 3D Scene';
  let promptCanSubmit = false;
  if (mode === 'direct' && directReady) {
    promptMode = 'direct-ok';
    promptHint =
      'Uses Direct API for a multi-pass 3D build (compile repair + up to ' +
      DIRECT_MEDIA_VISUAL_TURNS +
      ' visual refinement passes). For full MCP + GLB audit builds, connect a local Bridge.';
    promptCanSubmit = true;
  } else if (mode !== 'offline' && bridgeHasRunner) {
    promptMode = 'bridge';
    promptHint = '';
    promptBtnLabel = 'Build 3D Scene';
    promptCanSubmit = true;
  }

  batch(() => {
    write('createMediaMode', mediaMode);
    write('createMediaHint', hint);
    write('createMediaBtnLabel', btnLabel);
    write('createMediaCanSubmit', canSubmit);
    write('createPromptMode', promptMode);
    write('createPromptHint', promptHint);
    write('createPromptBtnLabel', promptBtnLabel);
    write('createPromptCanSubmit', promptCanSubmit);
  });
}

export function syncCreateMediaUi() {
  write(
    'createMediaFiles',
    sctx.createMediaEntries.map((e) => ({id: e.id, name: e.name, sizeLabel: e.sizeLabel || '', isPdf: e.isPdf})),
  );
  syncCreateMediaCapability();
}

export function queueCreateMediaEntries(rawHandles) {
  const list = Array.isArray(rawHandles) ? rawHandles : [];
  for (let i = 0; i < list.length; i++) {
    const h = normalizeHandle(list[i]);
    if (!h) continue;
    const isPdf = isPdfFilename(h.name);
    const rec = {
      id: 'cm_' + sctx.createEntrySeq++,
      name: h.name,
      blobId: h.blobId,
      size: h.size,
      sizeLabel: h.size > 0 ? formatBytes(h.size) : '',
      mimeType: h.mimeType,
      isPdf,
      isSampleAdu: h.isSampleAdu,
    };
    const idx = sctx.createMediaEntries.findIndex((e) => e.name.toLowerCase() === h.name.toLowerCase());
    if (idx >= 0) {
      const old = sctx.createMediaEntries[idx];
      sctx.createMediaEntries[idx] = rec;
      if (old && old.blobId && old.blobId !== rec.blobId) void releaseBlobSafe(old.blobId);
    } else {
      sctx.createMediaEntries.push(rec);
    }
  }
  syncCreateMediaUi();
}

export async function uploadOrOpenEntries(rawHandles, opts) {
  const entries = (Array.isArray(rawHandles) ? rawHandles : []).map(normalizeHandle).filter(Boolean);
  if (entries.length === 0) return false;
  const o = opts || {};
  const connected = o.forceLocal
    ? false
    : o.forceBridge
      ? readBool('bridgeConnected', false)
      : isBridgeProjectActive();
  const base = normalizeBaseUrl(readStr('bridgeUrl', sctx.defaultBridgeUrl));
  const keepHandles = Boolean(o.keepHandles);
  const ownedIds = keepHandles ? [] : entries.map((e) => e.blobId);
  const preservedIds = new Set();

  try {
    if (connected) {
      const fetchFn = getFetch();
      if (!fetchFn) throw new Error('Network fetch unavailable');
      const modelItems = entries.filter((e) => isModelFilename(e.name));
      const jsItems = entries.filter((e) => isJsFilename(e.name));
      const hasModelInBatch = modelItems.length > 0;
      const primaryJs =
        (o.entryName && jsItems.find((e) => e.name === o.entryName)) || pickPrimaryJsEntry(jsItems);
      const primaryModel = modelItems[modelItems.length - 1] || null;
      const primary = primaryModel || primaryJs || null;
      const ordered = primary ? entries.filter((e) => e !== primary).concat([primary]) : entries.slice();
      let lastProject = null;
      for (let i = 0; i < ordered.length; i++) {
        const entry = ordered[i];
        const name = entry.name;
        const isJs = isJsFilename(name);
        const isModel = isModelFilename(name);
        const isPrimary = entry === primary;
        const isLast = i === ordered.length - 1;
        const kind = o.forceKind
          ? String(o.forceKind)
          : isModel
            ? 'model'
            : isJs
              ? 'source'
              : hasModelInBatch
                ? 'asset'
                : 'reference';
        showToast('Uploading ' + name + '...');
        const shouldRebuild = !o.skipRebuild && isLast && isJs && isPrimary;
        const safeHeaderName = name.replace(/[^\x20-\x7e]/g, '_') || 'upload.bin';
        const headers = {
          'Content-Type': 'application/octet-stream',
          'X-File-Name': safeHeaderName,
          'X-File-Kind': kind,
          'X-File-Activate': isPrimary || (!primary && (isModel || isJs)) ? '1' : '0',
        };
        if (isLast && ordered.length > 1) {
          headers['X-File-Summary'] = ('Uploaded ' + ordered.map((e) => e.name).join(', '))
            .replace(/[^\x20-\x7e]/g, ' ')
            .slice(0, 72);
        }
        const url = apiUrl(base, '/project/files' + (shouldRebuild ? '?rebuild=1' : ''));
        const res = await fetchFn(url, {method: 'POST', headers, bodyBlobId: entry.blobId});
        if (!res || !res.ok) {
          let msg = 'HTTP ' + (res ? res.status : 'error');
          try {
            const j = await res.json();
            if (j && j.error) msg = j.error;
          } catch { /* ignore */ }
          showToast('Upload failed: ' + msg);
          if (o.throwOnError) throw new Error(msg);
          return false;
        }
        const data = await res.json();
        if (data && data.project) lastProject = data.project;
      }
      if (lastProject && !o.skipApplyProject && typeof sreg.applyProject === 'function') {
        await sreg.applyProject(lastProject, base, false, {pushHistory: !readBool('hasModel', false)});
        showToast('Uploaded ' + entries.map((e) => e.name).join(', '));
      }
      return true;
    }

    const modelItems = entries.filter((e) => isModelFilename(e.name));
    const jsItems = entries.filter((e) => isJsFilename(e.name));
    const gltfEntry = modelItems.find((e) => isGltfFilename(e.name));
    if (gltfEntry && entries.length > 1) {
      await refreshCurrentLocalNavSnapshot();
      sctx.localOverrideSession = true;
      if (typeof sreg.resetRoboticsState === 'function') sreg.resetRoboticsState();
      const res = await callHost('studio.host.openScene', {
        op: 'openGltfBundle',
        gltfBlobId: gltfEntry.blobId,
        gltfName: gltfEntry.name,
        entries: entries.map((e) => ({blobId: e.blobId, name: e.name, size: e.size, mimeType: e.mimeType})),
      });
      if (res && res.error) {
        showToast(asStr(res.error, 'Could not open glTF bundle'));
        if (o.throwOnError) throw new Error(asStr(res.error, 'Could not open glTF bundle'));
        return false;
      }
      await pushLocalNavEntry();
      showToast('Opened ' + gltfEntry.name + ' with ' + (entries.length - 1) + ' linked asset(s)');
      return true;
    }

    if (modelItems.length > 0) {
      await refreshCurrentLocalNavSnapshot();
      sctx.localOverrideSession = true;
      if (typeof sreg.resetRoboticsState === 'function') sreg.resetRoboticsState();
      const entry = modelItems[modelItems.length - 1];
      const res = await callHost('studio.host.openScene', {
        op: 'openBlob',
        kind: 'model',
        blobId: entry.blobId,
        name: entry.name,
        sizeLabel: entry.size > 0 ? formatBytes(entry.size) : '',
      });
      if (res && res.error) {
        showToast(asStr(res.error, 'Could not open model'));
        if (o.throwOnError) throw new Error(asStr(res.error, 'Could not open model'));
        return false;
      }
      await pushLocalNavEntry();
      showToast('Opened ' + entry.name + ' locally');
      return true;
    }

    if (jsItems.length > 0) {
      await refreshCurrentLocalNavSnapshot();
      sctx.localOverrideSession = true;
      if (typeof sreg.resetRoboticsState === 'function') sreg.resetRoboticsState();
      const entry = (o.entryName && jsItems.find((e) => e.name === o.entryName)) || pickPrimaryJsEntry(jsItems) || jsItems[0];
      const res = await callHost('studio.host.openScene', {
        op: 'openBlob',
        kind: 'script',
        blobId: entry.blobId,
        name: entry.name,
        summary: 'Initial script',
      });
      if (res && res.error) {
        showToast(asStr(res.error, 'Could not open script'));
        if (o.throwOnError) throw new Error(asStr(res.error, 'Could not open script'));
        return false;
      }
      await pushLocalNavEntry();
      showToast(
        jsItems.length > 1
          ? 'Loaded ' + entry.name + ' (multi-file .js imports require a local bridge)'
          : 'Loaded ' + entry.name + ' in local sandbox',
      );
      return true;
    }

    const mediaItems = entries.filter((e) => isMediaFilename(e.name));
    if (mediaItems.length > 0) {
      if (!readBool('hasModel', false) || readBool('createModalOpen', false) || o.preferCreateMedia) {
        for (let i = 0; i < mediaItems.length; i++) preservedIds.add(mediaItems[i].blobId);
        queueCreateMediaEntries(mediaItems);
        batch(() => {
          write('createModalIntent', readBool('hasModel', false) ? 'replace' : 'create');
          write('createTab', 'media');
          write('createError', '');
          write('createModalOpen', true);
        });
        return true;
      }
      const firstImg = mediaItems.find((e) => isImageFilename(e.name));
      if (firstImg && mediaItems.length === 1) {
        preservedIds.add(firstImg.blobId);
        const prev = sctx.pendingImageBlobId;
        sctx.pendingImageBlobId = firstImg.blobId;
        sctx.pendingImageName = firstImg.name;
        sctx.pendingImageMime = firstImg.mimeType;
        batch(() => {
          write('directPendingImage', firstImg.name);
          write('drawerOpen', true);
          write('activeTab', 'edit');
        });
        if (prev && prev !== firstImg.blobId) void releaseBlobSafe(prev);
        showToast(
          readStr('backendMode', 'bridge') === 'direct'
            ? 'Attached ' + firstImg.name + ' — describe the 3D scene and press Send'
            : 'Attached ' + firstImg.name + ' (switch AI Backend to Direct API or connect a bridge)',
        );
        return true;
      }
      for (let i = 0; i < mediaItems.length; i++) preservedIds.add(mediaItems[i].blobId);
      queueCreateMediaEntries(mediaItems);
      batch(() => {
        write('createModalIntent', 'replace');
        write('createTab', 'media');
        write('createError', '');
        write('createModalOpen', true);
      });
      return true;
    }

    showToast('Unsupported file: ' + entries[0].name);
    return false;
  } finally {
    for (let i = 0; i < ownedIds.length; i++) {
      const id = ownedIds[i];
      if (id && !preservedIds.has(id)) void releaseBlobSafe(id);
    }
  }
}

export async function handleCreateOpenPicked(rawHandles) {
  const incoming = (Array.isArray(rawHandles) ? rawHandles : []).map(normalizeHandle).filter(Boolean);
  if (incoming.length === 0) return;
  if (
    sctx.createOpenEntries.length === 0 &&
    incoming.length === 1 &&
    (incoming[0].name.toLowerCase().endsWith('.glb') || isJsFilename(incoming[0].name))
  ) {
    try {
      const ok = await uploadOrOpenEntries(incoming, {forceLocal: !isCreateOpenUsingBridge(), throwOnError: true});
      if (ok) write('createModalOpen', false);
    } catch (err) {
      write('createError', asStr(err && err.message, String(err)));
    }
    return;
  }
  for (let i = 0; i < incoming.length; i++) {
    const h = incoming[i];
    const rec = {
      id: 'co_' + sctx.createEntrySeq++,
      name: h.name,
      blobId: h.blobId,
      size: h.size,
      sizeLabel: h.size > 0 ? formatBytes(h.size) : '',
      mimeType: h.mimeType,
      isEntry: false,
    };
    const idx = sctx.createOpenEntries.findIndex((e) => e.name.toLowerCase() === h.name.toLowerCase());
    if (idx >= 0) {
      const old = sctx.createOpenEntries[idx];
      sctx.createOpenEntries[idx] = rec;
      if (old && old.blobId && old.blobId !== rec.blobId) void releaseBlobSafe(old.blobId);
    } else {
      sctx.createOpenEntries.push(rec);
    }
  }
  syncCreateOpenUi();
}

export async function handleDroppedFiles(rawHandles) {
  if (readBool('createMediaBusy', false)) {
    const list = Array.isArray(rawHandles) ? rawHandles : [];
    for (let i = 0; i < list.length; i++) void releaseBlobSafe(list[i] && list[i].blobId);
    return;
  }
  const incoming = (Array.isArray(rawHandles) ? rawHandles : []).map(normalizeHandle).filter(Boolean);
  if (incoming.length === 0) return;
  const onlyMedia = incoming.every((it) => isMediaFilename(it.name));
  if (readBool('createModalOpen', false)) {
    const tab = readStr('createTab', 'open');
    if (tab === 'media' || onlyMedia) {
      const media = [];
      for (let i = 0; i < incoming.length; i++) {
        if (isMediaFilename(incoming[i].name)) media.push(incoming[i]);
        else void releaseBlobSafe(incoming[i].blobId);
      }
      queueCreateMediaEntries(media);
      write('createTab', 'media');
    } else {
      await handleCreateOpenPicked(incoming);
    }
    return;
  }
  if (!readBool('hasModel', false) && onlyMedia) {
    queueCreateMediaEntries(incoming);
    batch(() => {
      write('createModalIntent', 'create');
      write('createTab', 'media');
      write('createError', '');
      write('createModalOpen', true);
    });
    return;
  }
  await uploadOrOpenEntries(incoming);
}
