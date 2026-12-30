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

import {DIRECT_MEDIA_MAX_IMAGE_EDGE, DIRECT_PROVIDER_DEFAULTS} from './constants.ts';
import {resetLocalVersions} from './history.ts';
import {
  apiUrl,
  batch,
  ctx,
  isAllowedDirectEndpoint,
  isBridgeProjectActive,
  normalizeBaseUrl,
  read,
  rt,
  write,
} from './state.ts';
import {pushLocalNavEntry, refreshCurrentLocalNavSnapshot} from './url.ts';
import {
  base64ToBlob,
  blobToMaxEdgeBase64,
  dataUrlToBase64,
  entryToBlob,
  guessMediaMime,
  loadBlobAsImage,
  readFileAsDataUrl,
  resolveAnthropicMaxTokens,
  revokeSceneBlobUrls,
  stripYamlFrontmatter,
  studioAssetUrl,
} from './utils.ts';
import {
  applyLayerState,
  applyViewerAttrs,
  cancelSafetyReveal,
  clearCameraAttrs,
  clearSelection,
  resetViewState,
} from './viewport.ts';

export function buildDirectProvider(cfg, callbacks) {
  const {provider, endpoint, model, apiKey} = cfg;
  if (!isAllowedDirectEndpoint(endpoint)) {
    throw new Error('Direct API endpoint must use https:// (or http:// on localhost).');
  }
  if (provider === 'anthropic') {
    return {
      async complete({messages, signal}) {
        const systemParts = [];
        const converted = [];
        for (const m of messages || []) {
          if (m.role === 'system') {
            systemParts.push(typeof m.content === 'string' ? m.content : '');
            continue;
          }
          if (Array.isArray(m.content)) {
            const blocks = [];
            for (const part of m.content) {
              if (part.type === 'text') {
                blocks.push({type: 'text', text: part.text});
              } else if (part.type === 'image_url' && part.image_url && part.image_url.url) {
                const match = String(part.image_url.url).match(/^data:([^;]+);base64,(.+)$/);
                if (match) {
                  blocks.push({
                    type: 'image',
                    source: {type: 'base64', media_type: match[1], data: match[2]},
                  });
                }
              }
            }
            converted.push({role: m.role === 'assistant' ? 'assistant' : 'user', content: blocks});
          } else {
            converted.push({role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content || '')});
          }
        }
        const headers = {
          'Content-Type': 'application/json',
          'anthropic-version': '2023-06-01',
          'anthropic-dangerous-direct-browser-access': 'true',
        };
        if (apiKey) headers['x-api-key'] = apiKey;
        const body = {
          model: model || DIRECT_PROVIDER_DEFAULTS.anthropic.model,
          max_tokens: 8192,
          messages: converted,
        };
        if (systemParts.length) body.system = systemParts.join('\n\n');
        const res = await fetch(endpoint, {method: 'POST', headers, body: JSON.stringify(body), signal});
        if (!res.ok) {
          const errText = await res.text();
          throw new Error('Anthropic HTTP ' + res.status + ': ' + errText.slice(0, 240));
        }
        const json = await res.json();
        const out = (Array.isArray(json.content) ? json.content : [])
          .filter((b) => b && b.type === 'text')
          .map((b) => b.text)
          .join('');
        return out;
      },
    };
  }
  const headers = {};
  if (apiKey) headers.Authorization = 'Bearer ' + apiKey;
  const bundle = window.ThreeLiveBundle;
  if (bundle && typeof bundle.createAIChatProvider === 'function') {
    return bundle.createAIChatProvider({
      endpoint,
      model: model || undefined,
      headers,
      stream: true,
      onProgress: callbacks && callbacks.onProgress,
      onStatus: callbacks && callbacks.onStatus,
    });
  }
  return {
    async complete({messages, signal}) {
      const body = {messages, temperature: 0.2, stream: false};
      if (model) body.model = model;
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {'Content-Type': 'application/json', ...headers},
        body: JSON.stringify(body),
        signal,
      });
      if (!res.ok) {
        const errText = await res.text();
        throw new Error('LLM HTTP ' + res.status + ': ' + errText.slice(0, 240));
      }
      const json = await res.json();
      return String(json && json.choices && json.choices[0] && json.choices[0].message && json.choices[0].message.content || '');
    },
  };
}

export function dispatchSceneEdit(payloadObj) {
  const rev = Number(read('editRevision', 0)) + 1;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (ctx.pendingEditPromise && ctx.pendingEditPromise.revision === rev) {
        ctx.pendingEditPromise = null;
        reject(new Error('Timed out waiting for viewer edit receipt'));
      }
    }, 30000);
    ctx.pendingEditPromise = {
      revision: rev,
      resolve: (receipt) => {
        clearTimeout(timer);
        resolve(receipt);
      },
      reject: (err) => {
        clearTimeout(timer);
        reject(err);
      },
    };
    batch(() => {
      write('editPayload', JSON.stringify(payloadObj));
      write('editRevision', rev);
    });
  });
}

export async function resolveCurrentSource() {
  if (ctx.activeDirectSource && ctx.activeDirectSource.trim()) return ctx.activeDirectSource;
  const inline = String(read('inlineCode', ''));
  if (inline.trim()) return inline;
  const connected = isBridgeProjectActive();
  const entry = String(read('entryFile', '')).trim();
  if (connected && entry) {
    const base = normalizeBaseUrl(read('bridgeUrl', ''));
    const url = apiUrl(base, '/files/' + entry.split('/').map(encodeURIComponent).join('/'));
    const res = await fetch(url, {cache: 'no-store'});
    if (res.ok) return await res.text();
  }
  return '';
}

export function cancelDirectMediaBuild(resetEditing = true) {
  const hadActive = Boolean(ctx.directMediaAbort || ctx.pendingMediaJob);
  ctx.directMediaJobGen += 1;
  if (ctx.directMediaAbort) {
    try { ctx.directMediaAbort.abort(); } catch { /* ignore */ }
    ctx.directMediaAbort = null;
  }
  ctx.pendingMediaJob = null;
  if (resetEditing && (hadActive || read('isEditing', false))) {
    ctx.pendingImage = null;
    batch(() => {
      write('directPendingImage', '');
      write('isEditing', false);
      write('isLoadingModel', false);
    });
  }
}

export async function prepareDirectMediaPart(entry, remainingBytes) {
  const name = String((entry && entry.name) || 'file');
  const blob = await entryToBlob(entry);
  const rawBytes = Number(blob && blob.size) || 0;
  if (rawBytes <= 0) throw new Error('File ' + name + ' is empty.');
  if (typeof remainingBytes === 'number' && rawBytes > remainingBytes) {
    throw new Error('Direct API attachments exceed the 20 MB limit.');
  }
  const mime = guessMediaMime(name, blob && blob.type);
  if (mime === 'application/pdf') {
    const dataUrl = await readFileAsDataUrl(blob);
    return {name, mimeType: 'application/pdf', base64: dataUrlToBase64(dataUrl), rawBytes};
  }
  try {
    const img = await loadBlobAsImage(blob);
    const w = img.naturalWidth || img.width || 1;
    const h = img.naturalHeight || img.height || 1;
    if (
      Math.max(w, h) <= DIRECT_MEDIA_MAX_IMAGE_EDGE &&
      (mime === 'image/png' || mime === 'image/jpeg' || mime === 'image/webp')
    ) {
      const dataUrl = await readFileAsDataUrl(blob);
      return {name, mimeType: mime, base64: dataUrlToBase64(dataUrl), rawBytes};
    }
    const scale = Math.min(1, DIRECT_MEDIA_MAX_IMAGE_EDGE / Math.max(w, h));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const outMime = mime === 'image/jpeg' ? 'image/jpeg' : 'image/png';
      const dataUrl = outMime === 'image/jpeg' ? canvas.toDataURL('image/jpeg', 0.88) : canvas.toDataURL('image/png');
      return {name, mimeType: outMime, base64: dataUrlToBase64(dataUrl), rawBytes};
    }
  } catch {
    if (mime === 'image/gif') {
      throw new Error('Could not convert ' + name + ' (GIF) to PNG. Please export as PNG or JPEG.');
    }
    // Fall back to raw blob if canvas/Image decoding is unavailable (e.g. test stub).
  }
  if (mime === 'image/gif') {
    throw new Error('Could not convert ' + name + ' (GIF) to PNG. Please export as PNG or JPEG.');
  }
  const dataUrl = await readFileAsDataUrl(blob);
  return {name, mimeType: mime, base64: dataUrlToBase64(dataUrl), rawBytes};
}

export async function loadArchSkillGuidance() {
  if (typeof ctx.cachedArchSkillText === 'string') return ctx.cachedArchSkillText;
  try {
    const res = await fetch(studioAssetUrl('skills/three-live-architecture.md'), {cache: 'no-store'});
    if (!res.ok) return '';
    const text = stripYamlFrontmatter(await res.text());
    ctx.cachedArchSkillText = text.length > 16000 ? text.slice(0, 16000) : text;
    return ctx.cachedArchSkillText;
  } catch {
    return '';
  }
}

export async function callDirectMultimodalLlm(cfg, systemPrompt, turns, signal) {
  const provider = cfg.provider;
  const apiKey = cfg.apiKey;
  if (provider === 'gemini') {
    if (!apiKey) throw new Error('Gemini API key required');
    const model = String(cfg.model || DIRECT_PROVIDER_DEFAULTS.gemini.model).trim();
    const url = rt.resolveGeminiModelEndpoint(cfg, model, true);
    if (!isAllowedDirectEndpoint(url)) throw new Error('Endpoint must be https:// or http://localhost');
    const contents = (turns || []).map((t) => {
      const parts = [];
      for (const p of t.parts || []) {
        parts.push({inlineData: {mimeType: p.mimeType, data: p.base64}});
      }
      if (t.text) parts.push({text: t.text});
      return {role: t.role === 'assistant' ? 'model' : 'user', parts};
    });
    const res = await fetch(url, {
      method: 'POST',
      headers: {'Content-Type': 'application/json', 'x-goog-api-key': apiKey},
      signal,
      body: JSON.stringify({
        systemInstruction: {parts: [{text: systemPrompt}]},
        contents,
        generationConfig: {temperature: 0.2},
      }),
    });
    const raw = await res.text();
    let json = null;
    try { json = JSON.parse(raw); } catch { /* handled below */ }
    if (!res.ok) {
      const msg = (json && json.error && json.error.message) || raw.slice(0, 240) || 'HTTP ' + res.status;
      throw new Error('Gemini HTTP ' + res.status + ': ' + msg);
    }
    const blockReason = json && json.promptFeedback && json.promptFeedback.blockReason;
    if (blockReason && blockReason !== 'BLOCK_REASON_UNSPECIFIED') {
      throw new Error('Gemini blocked the request (' + blockReason + ').');
    }
    const cands = Array.isArray(json && json.candidates) ? json.candidates : [];
    const first = cands[0];
    const finishReason = first && first.finishReason;
    if (finishReason && ['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII'].includes(finishReason)) {
      throw new Error('Gemini stopped generating (' + finishReason + ').');
    }
    const out = [];
    for (const part of (first && first.content && first.content.parts) || []) {
      if (part && !part.thought && typeof part.text === 'string') out.push(part.text);
    }
    const text = out.join('');
    if (!text.trim() && finishReason === 'MAX_TOKENS') {
      throw new Error('Gemini hit the output token limit before producing code.');
    }
    return text;
  }
  if (!isAllowedDirectEndpoint(cfg.endpoint)) {
    throw new Error('Direct API endpoint must use https:// (or http:// on localhost).');
  }
  if (provider === 'anthropic') {
    const headers = {
      'Content-Type': 'application/json',
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    };
    if (apiKey) headers['x-api-key'] = apiKey;
    const messages = (turns || []).map((t) => {
      const blocks = [];
      for (const p of t.parts || []) {
        if (p.mimeType === 'application/pdf') {
          blocks.push({type: 'document', source: {type: 'base64', media_type: 'application/pdf', data: p.base64}});
        } else {
          blocks.push({type: 'image', source: {type: 'base64', media_type: p.mimeType, data: p.base64}});
        }
      }
      if (t.text) blocks.push({type: 'text', text: t.text});
      return {role: t.role === 'assistant' ? 'assistant' : 'user', content: blocks};
    });
    const resolvedModel = cfg.model || DIRECT_PROVIDER_DEFAULTS.anthropic.model;
    const res = await fetch(cfg.endpoint, {
      method: 'POST',
      headers,
      signal,
      body: JSON.stringify({
        model: resolvedModel,
        max_tokens: resolveAnthropicMaxTokens(resolvedModel),
        system: systemPrompt,
        messages,
      }),
    });
    const raw = await res.text();
    let json = null;
    try { json = JSON.parse(raw); } catch { /* handled below */ }
    if (!res.ok) {
      const msg = (json && json.error && json.error.message) || raw.slice(0, 240) || 'HTTP ' + res.status;
      throw new Error('Anthropic HTTP ' + res.status + ': ' + msg);
    }
    return (Array.isArray(json && json.content) ? json.content : [])
      .filter((b) => b && b.type === 'text')
      .map((b) => b.text)
      .join('');
  }
  const headers = {'Content-Type': 'application/json'};
  if (apiKey) headers.Authorization = 'Bearer ' + apiKey;
  const messages = [{role: 'system', content: systemPrompt}];
  for (const t of turns || []) {
    const parts = t.parts || [];
    if (parts.some((p) => p.mimeType === 'application/pdf')) {
      throw new Error('PDF input via Direct API on Web requires Gemini or Anthropic. Export sheets as PNG/JPG or connect a local Bridge.');
    }
    if (parts.length === 0) {
      messages.push({role: t.role === 'assistant' ? 'assistant' : 'user', content: t.text || ''});
    } else {
      const content = [];
      if (t.text) content.push({type: 'text', text: t.text});
      for (const p of parts) {
        content.push({type: 'image_url', image_url: {url: 'data:' + p.mimeType + ';base64,' + p.base64}});
      }
      messages.push({role: t.role === 'assistant' ? 'assistant' : 'user', content});
    }
  }
  const body = {messages, temperature: 0.2, stream: false};
  if (cfg.model) body.model = cfg.model;
  const res = await fetch(cfg.endpoint, {method: 'POST', headers, signal, body: JSON.stringify(body)});
  const raw = await res.text();
  let json = null;
  try { json = JSON.parse(raw); } catch { /* handled below */ }
  if (!res.ok) {
    const msg = (json && json.error && json.error.message) || raw.slice(0, 240) || 'HTTP ' + res.status;
    throw new Error('LLM HTTP ' + res.status + ': ' + msg);
  }
  return String(
    (json && json.choices && json.choices[0] && json.choices[0].message && json.choices[0].message.content) || '',
  );
}

export async function captureViewportBase64Png(tl, maxEdge) {
  if (!tl) return '';
  const limit = maxEdge || 768;
  try {
    if (typeof requestAnimationFrame === 'function' && !(typeof document !== 'undefined' && document.hidden)) {
      await Promise.race([
        new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
        new Promise((r) => setTimeout(r, 250)),
      ]);
    }
  } catch {
    // Ignore timer failure.
  }
  if (typeof tl.toBlob === 'function') {
    try {
      const blob = await tl.toBlob({mimeType: 'image/png', scale: 1});
      if (blob && blob.size > 0) {
        return await blobToMaxEdgeBase64(blob, limit);
      }
    } catch {
      // Fall through to toDataURL.
    }
  }
  if (typeof tl.toDataURL === 'function') {
    try {
      const du = tl.toDataURL('image/png');
      if (typeof du === 'string' && /^data:image\//i.test(du)) {
        const b64 = dataUrlToBase64(du);
        try {
          return await blobToMaxEdgeBase64(base64ToBlob(b64, 'image/png'), limit);
        } catch {
          return b64;
        }
      }
    } catch {
      // Visual refinement is best-effort if the viewer cannot read back pixels.
    }
  }
  return '';
}

export async function prepareViewportForDirectMedia(tl, label, scriptNameOverride) {
  refreshCurrentLocalNavSnapshot();
  cancelSafetyReveal();
  ctx.localOverrideSession = true;
  ctx.lastViewerConfig = null;
  ctx.userTouchedMood = false;
  write('viewMood', '');
  write('timeOfDayExpr', '');
  ctx.loadedDemoId = '';
  ctx.loadedDemoSource = '';
  ctx.activeModelConfigUrl = '';
  ctx.queuedReplayPatches = [];
  ctx.activeBridgePendingPatches = [];
  ctx.sceneBookmarkNames = [];
  ctx.savedBookmarks = [];
  ctx.lastCameraTarget = '';
  ctx.sceneDefaultTarget = '';
  ctx.lastWalkPitchDeg = NaN;
  ctx.activeExplicitConfig = null;
  ctx.activeExplicitTitle = false;
  ctx.activeExplicitSubtitle = false;
  ctx.activeSceneThreeLiveApplied = false;
  resetViewState(false);
  applyViewerAttrs(null, null, false);
  clearCameraAttrs();
  clearSelection();
  if (tl && typeof tl.removeAttribute === 'function') {
    for (const attr of ['src', 'scenesrc', 'code']) {
      if (typeof tl.hasAttribute !== 'function' || tl.hasAttribute(attr)) {
        tl.removeAttribute(attr);
      }
    }
  }
  const stem = String(label || 'scene').replace(/\.[^.]+$/, '') || 'scene';
  const scriptName = scriptNameOverride || stem + '.js';
  batch(() => {
    write('modelUrl', '');
    write('inlineCode', '');
    write('title', stem);
    write('subtitle', '');
    write('activeDemoId', '');
    write('entryFile', scriptName);
    write('modelFile', '');
    write('modelBytesLabel', '');
    write('compileMsLabel', '');
    write('files', []);
    write('refFiles', []);
    write('sourceFiles', []);
    write('exportsList', []);
    write('extraExportsList', []);
    write('primaryGlbExportUrl', '');
    write('primaryGlbSizeLabel', '');
    ctx.explicitLayersFromBridge = false;
    applyLayerState([], [], '', '');
    write('hasChecks', false);
    write('checksSummary', '');
    write('checksItems', []);
    write('hasBookmarks', false);
    write('bookmarkNames', []);
    write('savedBookmarkCount', 0);
    write('defaultCameraOrbit', '');
    write('defaultCameraTarget', '');
    write('defaultMinFieldOfView', '');
    write('defaultMaxFieldOfView', '');
    write('defaultFieldOfView', '');
    write('pinnedCameraOrbit', '');
    write('pinnedCameraTarget', '');
    write('minFieldOfView', '');
    write('maxFieldOfView', '');
    write('fieldOfView', '');
    write('minCameraOrbit', '');
    write('maxCameraOrbit', '');
    write('navigation', 'orbit');
    write('activeBookmark', '');
    write('viewerBookmarkName', '');
    write('cameraLensShift', 0);
    write('hiddenMeshList', []);
    write('hiddenMeshesStr', '');
    write('canShareLink', true);
    write('hasModel', true);
  });
  rt.updateBackendStatus();
  // Flush Aether's MutationObserver before executeScript/compileFromImage so
  // `scenesrc=""` / `code=""` cannot clear the freshly compiled scene afterward.
  await Promise.resolve();
}

export function finalizeDirectMediaScene(code, label, summary) {
  revokeSceneBlobUrls();
  ctx.activeDirectSource = code;
  resetLocalVersions('code', code, summary || 'From ' + label);
  batch(() => {
    write('directPendingImage', '');
    write('isEditing', false);
    write('isLoadingModel', false);
    write('promptText', '');
  });
  pushLocalNavEntry();
}
