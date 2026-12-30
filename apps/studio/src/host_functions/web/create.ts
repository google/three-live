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

import {
  DIRECT_MEDIA_VISUAL_TURNS,
  MAX_DIRECT_MEDIA_FILES,
  MAX_DIRECT_MEDIA_TOTAL_BYTES,
} from './constants.ts';
import {clearPendingCompile, restoreSceneSnapshot} from './history.ts';
import {uploadOrOpenEntries} from './project_open.ts';
import {
  apiUrl,
  batch,
  ctx,
  getDirectConfig,
  isBridgeProjectActive,
  isDirectConfigured,
  read,
  write,
} from './state.ts';
import {formatBytes, revokeCreateMediaBlobUrls} from './utils.ts';

export function pickPrimaryJsEntry(items) {
  if (!Array.isArray(items) || items.length === 0) return null;
  const preferred = ['scene.js', 'index.js', 'main.js', 'scene.mjs', 'index.mjs'];
  const curEntry = String(read('entryFile', '')).trim().toLowerCase().split('/').pop();
  if (curEntry) {
    const hit = items.find((e) => String(e.name || '').toLowerCase() === curEntry);
    if (hit) return hit;
  }
  for (const p of preferred) {
    const hit = items.find((e) => String(e.name || '').toLowerCase() === p);
    if (hit) return hit;
  }
  return items[0];
}

export function isCreateOpenUsingBridge() {
  return (
    isBridgeProjectActive() &&
    (Boolean(read('hasModel', false)) || !String(read('reopenBridgeTitle', '')).trim())
  );
}

export function syncCreateOpenUi() {
  const models = ctx.createOpenEntries.filter((e) => /\.(glb|gltf)$/i.test(e.name));
  const scripts = ctx.createOpenEntries.filter((e) => /\.m?js$/i.test(e.name));
  const primary = models[models.length - 1] || pickPrimaryJsEntry(scripts) || null;
  ctx.createOpenEntries.forEach((e) => {
    e.isEntry = Boolean(primary && e === primary && ctx.createOpenEntries.length > 1);
  });
  let notice = '';
  if (scripts.length > 1 && !isCreateOpenUsingBridge()) {
    notice = 'Single .js compiles locally; multi-file .js imports require a connected local Bridge.';
  } else if (models.length === 0 && scripts.length === 0 && ctx.createOpenEntries.length > 0) {
    notice = 'Add a .glb, .gltf, or .js file as the scene entry.';
  }
  batch(() => {
    write(
      'createQueuedFiles',
      ctx.createOpenEntries.map((e) => ({
        id: e.id,
        name: e.name,
        sizeLabel: e.sizeLabel || '',
        isEntry: Boolean(e.isEntry),
      })),
    );
    write('createOpenNotice', notice);
  });
}

export async function handleCreateOpenPicked(rawFiles) {
  const incoming = Array.isArray(rawFiles) ? rawFiles : [];
  if (incoming.length === 0) return;
  if (
    ctx.createOpenEntries.length === 0 &&
    incoming.length === 1 &&
    /\.(glb|m?js)$/i.test(String(incoming[0].name || ''))
  ) {
    try {
      const ok = await uploadOrOpenEntries(incoming, {
        forceLocal: !isCreateOpenUsingBridge(),
        throwOnError: true,
      });
      if (ok) write('createModalOpen', false);
    } catch (err) {
      write('createError', (err && err.message) || String(err));
    }
    return;
  }
  for (const f of incoming) {
    const name = String(f.name || 'file');
    const sizeLabel = f.file && f.file.size ? formatBytes(f.file.size) : '';
    const idx = ctx.createOpenEntries.findIndex((e) => e.name.toLowerCase() === name.toLowerCase());
    const rec = {id: 'co_' + ctx.createEntrySeq++, name, file: f.file, uri: f.uri, sizeLabel, isEntry: false};
    if (idx >= 0) ctx.createOpenEntries[idx] = rec;
    else ctx.createOpenEntries.push(rec);
  }
  syncCreateOpenUi();
}

export function queueCreateMediaEntries(rawFiles) {
  for (const f of Array.isArray(rawFiles) ? rawFiles : []) {
    const name = String(f.name || 'file');
    const isPdf = /\.pdf$/i.test(name);
    const size = Number((f.file && f.file.size) || f.size) || 0;
    const sizeLabel = size > 0 ? formatBytes(size) : '';
    const idx = ctx.createMediaEntries.findIndex((e) => e.name.toLowerCase() === name.toLowerCase());
    const rec = {
      id: 'cm_' + ctx.createEntrySeq++,
      name,
      file: f.file,
      uri: f.uri,
      size,
      sizeLabel,
      isPdf,
      isSampleAdu: Boolean(f.isSampleAdu),
    };
    if (idx >= 0) {
      const old = ctx.createMediaEntries[idx];
      if (old && !old.file && typeof old.uri === 'string' && old.uri.startsWith('blob:') && old.uri !== rec.uri) {
        try { URL.revokeObjectURL(old.uri); } catch { /* ignore */ }
      }
      ctx.createMediaEntries[idx] = rec;
    } else {
      ctx.createMediaEntries.push(rec);
    }
  }
  syncCreateMediaUi();
}

export function syncCreateMediaUi() {
  write(
    'createMediaFiles',
    ctx.createMediaEntries.map((e) => ({id: e.id, name: e.name, sizeLabel: e.sizeLabel || '', isPdf: e.isPdf})),
  );
  syncCreateMediaCapability();
}

export function syncCreateMediaCapability() {
  const connected = Boolean(read('bridgeConnected', false));
  const agent = String(read('bridgeAgent', ''));
  const bridgeHasRunner = connected && (ctx.bridgeCapabilities.has('coding-agent') || Boolean(agent));
  const mode = String(read('backendMode', 'bridge'));
  const cfg = getDirectConfig();
  const directReady = mode === 'direct' && isDirectConfigured(cfg);
  const count = ctx.createMediaEntries.length;
  const hasPdf = ctx.createMediaEntries.some((e) => e.isPdf);
  const totalBytes = ctx.createMediaEntries.reduce((sum, e) => sum + (Number(e.size) || 0), 0);
  const pdfSupportedDirect = cfg.provider === 'gemini' || cfg.provider === 'anthropic';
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
        'Direct API supports up to ' +
        MAX_DIRECT_MEDIA_FILES +
        ' images (plus native PDFs on Gemini/Anthropic) with 2 visual refinement passes. For full MCP + GLB audit builds, connect a local Bridge.';
      canSubmit = false;
    } else if (count > MAX_DIRECT_MEDIA_FILES) {
      mediaMode = 'direct-limit';
      hint =
        'Direct API supports up to ' +
        MAX_DIRECT_MEDIA_FILES +
        ' files at once (currently ' +
        count +
        '). Remove extra files or connect a local Bridge.';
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
    promptBtnLabel = 'Generate 3D Scene';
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

export function closeCreateDialog() {
  ctx.hashLoadGen += 1;
  ctx.sampleAduReqGen += 1;
  if (ctx.pendingCompile && (ctx.pendingCompile.kind === 'paste' || ctx.pendingCompile.kind === 'url')) {
    const prev = ctx.pendingCompile.prev;
    clearPendingCompile();
    restoreSceneSnapshot(prev);
  }
  revokeCreateMediaBlobUrls();
  ctx.createMediaEntries = [];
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

export function closeScriptModal() {
  ctx.scriptModalReqGen += 1;
  if (ctx.pendingCompile && ctx.pendingCompile.kind === 'script') {
    const prev = ctx.pendingCompile.prev;
    clearPendingCompile();
    restoreSceneSnapshot(prev);
  }
  batch(() => {
    write('scriptModalOpen', false);
    write('scriptModalBusy', false);
    write('scriptModalError', '');
    write('scriptModalDiskChanged', false);
  });
}

export function notifyScriptModalDiskChange(base) {
  if (!read('scriptModalOpen', false) || !read('scriptModalIsBridge', false)) return;
  const target = String(read('scriptModalPath', '') || read('entryFile', '')).trim();
  if (!target) return;
  const reqGen = ctx.scriptModalReqGen;
  const rel = target.replace(/\\/g, '/').split('/').map(encodeURIComponent).join('/');
  void fetch(apiUrl(base, '/files/' + rel), {cache: 'no-store'})
    .then((r) => (r.ok ? r.text() : null))
    .then((text) => {
      if (
        text === null ||
        reqGen !== ctx.scriptModalReqGen ||
        !read('scriptModalOpen', false) ||
        String(read('scriptModalPath', '')).trim() !== target
      ) {
        return;
      }
      const orig = String(read('scriptModalOriginal', ''));
      const cur = String(read('scriptModalCode', ''));
      if (text === orig) return;
      if (cur === orig) {
        batch(() => {
          write('scriptModalCode', text);
          write('scriptModalOriginal', text);
          write('scriptModalDiskChanged', false);
        });
      } else {
        write('scriptModalDiskChanged', true);
      }
    })
    .catch(() => {});
}
