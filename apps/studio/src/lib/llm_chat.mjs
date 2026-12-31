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
 * Shared Direct LLM text and multimodal chat client across Web, Android, and
 * iOS using `Aether.secureStorage` (`secretHeaders`) and `Aether.blobs`
 * (`bodyBlobSubstitutions` + `responseType: 'blob'`).
 */

import {
  MAX_INLINE_REGEX_CHARS,
  resolveAnthropicMaxTokens,
  writeTextToBlob,
} from './llm_prompts.mjs';
import {
  DIRECT_PROVIDER_DEFAULTS,
  buildSecretHeaders,
  makeUniqueBlobPlaceholder,
  readBlobErrorSnippet,
  resolveGeminiModelEndpoint,
} from './llm_providers.mjs';
import {
  asStr,
  callHost,
  getFetch,
  releaseBlobSafe,
  sctx,
} from './studio_store.mjs';
import {MAX_HOST_WIRE_BYTES, fitsUtf8Bytes, isAllowedDirectEndpoint} from './url_utils.mjs';

const MAX_BLOB_SUBSTITUTIONS = 16;

function registerPartSubstitution(subs, haystacks, blobId) {
  const id = asStr(blobId, '').trim();
  if (!id) throw new Error('Missing attachment blobId');
  const keys = Object.keys(subs);
  for (let i = 0; i < keys.length; i++) {
    const existing = subs[keys[i]];
    if (existing && existing.blobId === id && existing.encoding === 'base64') {
      return keys[i];
    }
  }
  if (keys.length >= MAX_BLOB_SUBSTITUTIONS) {
    throw new Error('Too many attachments (maximum 16 images per request).');
  }
  const token = makeUniqueBlobPlaceholder(haystacks, subs);
  subs[token] = {blobId: id, encoding: 'base64'};
  return token;
}

async function parseLlmResponseBlob(provider, respBlobId, label) {
  const res = await callHost('studio.host.text.extractJsBlock', {
    op: 'extractLlmText',
    blobId: respBlobId,
    provider,
  });
  if (!res || res.error) {
    throw new Error(asStr(res && res.error, label + ' returned an invalid response'));
  }
  const outBlobId = asStr(res.blobId, '');
  const byteLength = Number(res.byteLength) || 0;
  let text = typeof res.text === 'string' ? res.text : '';
  if (!text && outBlobId && byteLength > 0 && byteLength <= MAX_INLINE_REGEX_CHARS) {
    try {
      const rd = await callHost('studio.host.text.readBlob', {
        blobId: outBlobId,
        offset: 0,
        maxBytes: MAX_INLINE_REGEX_CHARS,
      });
      if (rd && typeof rd.text === 'string') text = rd.text;
    } catch (err) {
      await releaseBlobSafe(outBlobId);
      throw err;
    }
  }
  return {text, blobId: outBlobId, byteLength};
}

function buildRequestSpec(cfg, systemPrompt, turns) {
  const provider = cfg.provider;
  const subs = {};
  const safeTurns = Array.isArray(turns) ? turns : [];
  const seed = [asStr(systemPrompt, '')];
  for (let i = 0; i < safeTurns.length; i++) {
    const txt = asStr(safeTurns[i] && safeTurns[i].text, '');
    if (txt) seed.push(txt);
  }

  if (provider === 'gemini') {
    if (!cfg.hasKey || !cfg.secretKey) throw new Error('Gemini API key required');
    const model = asStr(cfg.model || DIRECT_PROVIDER_DEFAULTS.gemini.model, '').trim();
    const url = resolveGeminiModelEndpoint(cfg, model, true);
    if (!isAllowedDirectEndpoint(url)) throw new Error('Endpoint must be https:// or http://localhost');
    const contents = [];
    for (let i = 0; i < safeTurns.length; i++) {
      const t = safeTurns[i];
      const parts = [];
      const tParts = Array.isArray(t && t.parts) ? t.parts : [];
      for (let j = 0; j < tParts.length; j++) {
        const p = tParts[j];
        const ph = registerPartSubstitution(subs, seed, p.blobId);
        parts.push({inlineData: {mimeType: asStr(p.mimeType, 'image/png'), data: ph}});
      }
      if (t && t.text) parts.push({text: asStr(t.text, '')});
      contents.push({role: t && t.role === 'assistant' ? 'model' : 'user', parts});
    }
    return {
      provider,
      label: 'Gemini',
      url,
      headers: {'Content-Type': 'application/json'},
      secretHeaders: buildSecretHeaders('x-goog-api-key', cfg.secretKey),
      body: JSON.stringify({
        systemInstruction: {parts: [{text: asStr(systemPrompt, '')}]},
        contents,
        generationConfig: {temperature: 0.2},
      }),
      subs,
    };
  }

  if (!isAllowedDirectEndpoint(cfg.endpoint)) {
    throw new Error('Direct API endpoint must use https:// (or http:// on localhost).');
  }

  if (provider === 'anthropic') {
    const messages = [];
    for (let i = 0; i < safeTurns.length; i++) {
      const t = safeTurns[i];
      const blocks = [];
      const tParts = Array.isArray(t && t.parts) ? t.parts : [];
      for (let j = 0; j < tParts.length; j++) {
        const p = tParts[j];
        const mime = asStr(p.mimeType, 'image/png');
        const ph = registerPartSubstitution(subs, seed, p.blobId);
        if (mime === 'application/pdf') {
          blocks.push({type: 'document', source: {type: 'base64', media_type: 'application/pdf', data: ph}});
        } else {
          blocks.push({type: 'image', source: {type: 'base64', media_type: mime, data: ph}});
        }
      }
      if (t && t.text) blocks.push({type: 'text', text: asStr(t.text, '')});
      messages.push({role: t && t.role === 'assistant' ? 'assistant' : 'user', content: blocks});
    }
    const resolvedModel = asStr(cfg.model || DIRECT_PROVIDER_DEFAULTS.anthropic.model, '').trim();
    return {
      provider,
      label: 'Anthropic',
      url: cfg.endpoint,
      headers: {
        'Content-Type': 'application/json',
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      secretHeaders: cfg.hasKey ? buildSecretHeaders('x-api-key', cfg.secretKey) : undefined,
      body: JSON.stringify({
        model: resolvedModel,
        max_tokens: resolveAnthropicMaxTokens(resolvedModel),
        system: asStr(systemPrompt, ''),
        messages,
      }),
      subs,
    };
  }

  const messages = [{role: 'system', content: asStr(systemPrompt, '')}];
  for (let i = 0; i < safeTurns.length; i++) {
    const t = safeTurns[i];
    const tParts = Array.isArray(t && t.parts) ? t.parts : [];
    for (let j = 0; j < tParts.length; j++) {
      if (asStr(tParts[j] && tParts[j].mimeType, '') === 'application/pdf') {
        throw new Error(
          sctx.platform === 'web'
            ? 'PDF input via Direct API on Web requires Gemini or Anthropic. Export sheets as PNG/JPG or connect a local Bridge.'
            : 'PDF rasterization failed for this provider.',
        );
      }
    }
    if (tParts.length === 0) {
      messages.push({role: t && t.role === 'assistant' ? 'assistant' : 'user', content: asStr(t && t.text, '')});
    } else {
      const content = [];
      if (t && t.text) content.push({type: 'text', text: asStr(t.text, '')});
      for (let j = 0; j < tParts.length; j++) {
        const p = tParts[j];
        const mime = asStr(p.mimeType, 'image/png');
        const ph = registerPartSubstitution(subs, seed, p.blobId);
        content.push({type: 'image_url', image_url: {url: 'data:' + mime + ';base64,' + ph}});
      }
      messages.push({role: t && t.role === 'assistant' ? 'assistant' : 'user', content});
    }
  }
  const bodyObj = {messages, temperature: 0.2, stream: false};
  if (cfg.model) bodyObj.model = cfg.model;
  return {
    provider,
    label: 'LLM',
    url: cfg.endpoint,
    headers: {'Content-Type': 'application/json'},
    secretHeaders: cfg.hasKey ? buildSecretHeaders('Authorization', cfg.secretKey, 'Bearer ') : undefined,
    body: JSON.stringify(bodyObj),
    subs,
  };
}

/**
 * Sends a text or multimodal LLM completion request with native `secretHeaders`
 * and `bodyBlobSubstitutions`. Returns `{text, blobId, byteLength}`. Caller
 * must release `blobId` when non-empty.
 */
export async function callDirectMultimodalLlm(cfg, systemPrompt, turns, signal) {
  const fetchFn = getFetch();
  if (!fetchFn) throw new Error('Network fetch unavailable');
  const spec = buildRequestSpec(cfg, systemPrompt, turns);
  const hasSubs = Object.keys(spec.subs).length > 0;
  const init = {
    method: 'POST',
    headers: spec.headers,
    responseType: 'blob',
    maxBytes: 32 * 1024 * 1024,
    timeoutMs: 180000,
  };
  let bodyBlobId = '';
  let respBlobId = '';
  try {
    if (fitsUtf8Bytes(spec.body, MAX_HOST_WIRE_BYTES)) {
      init.body = spec.body;
      if (hasSubs) init.bodyBlobSubstitutions = spec.subs;
    } else if (hasSubs) {
      // AetherUX rejects combining `bodyBlobId` with `bodyBlobSubstitutions`.
      throw new Error(
        'Request template exceeds the 240 KB limit with attachments; shorten the prompt or script size.',
      );
    } else {
      bodyBlobId = await writeTextToBlob(spec.body, 'application/json', 'llm-request.json');
      init.bodyBlobId = bodyBlobId;
    }
    if (spec.secretHeaders) init.secretHeaders = spec.secretHeaders;
    if (signal) init.signal = signal;

    const res = await fetchFn(spec.url, init);
    respBlobId = res && res.blob ? asStr(res.blob.blobId, '') : '';
    if (!res || !res.ok) {
      const status = res ? res.status : 'error';
      const snippet = await readBlobErrorSnippet(respBlobId, 'HTTP ' + status);
      throw new Error(spec.label + ' HTTP ' + status + ': ' + snippet);
    }
    if (!respBlobId) {
      throw new Error(spec.label + ' returned an empty response');
    }
    return await parseLlmResponseBlob(spec.provider, respBlobId, spec.label);
  } finally {
    if (bodyBlobId) await releaseBlobSafe(bodyBlobId);
    if (respBlobId) await releaseBlobSafe(respBlobId);
  }
}

export async function callDirectTextLlm(cfg, systemPrompt, userMsg, signal) {
  return await callDirectMultimodalLlm(
    cfg,
    systemPrompt,
    [{role: 'user', text: asStr(userMsg, ''), parts: []}],
    signal,
  );
}
