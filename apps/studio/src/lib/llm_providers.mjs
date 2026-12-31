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
 * Shared LLM and image-generation provider metadata, secret-slot naming,
 * `allowedHosts` scoping, and `Aether.secureStorage` + `Aether.blobs` fetch
 * adapters across Web, Android, and iOS (`A4` + `A5`).
 *
 * Raw API keys never enter this module; authenticated requests supply
 * `secretHeaders` references injected natively on the host.
 */

import {buildAutoFrameSystemPrompt, parseAutoFrameResponse} from './camera_framing.mjs';
import {DEFAULT_IMAGE_MODELS} from './photoreal_prompt.mjs';
import {asStr, callHost, getFetch, readStr, releaseBlobSafe, sctx} from './studio_store.mjs';
import {isAllowedDirectEndpoint, parseHttpUrl} from './url_utils.mjs';

export const DIRECT_PROVIDERS = ['gemini', 'openai', 'anthropic', 'openai-compatible'];
export const PHOTO_PROVIDERS = ['gemini', 'openai'];

export const DIRECT_PROVIDER_DEFAULTS = {
  gemini: {
    label: 'Gemini',
    endpoint: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    host: 'generativelanguage.googleapis.com',
    model: 'gemini-2.5-flash',
    requiresKey: true,
  },
  openai: {
    label: 'OpenAI',
    endpoint: 'https://api.openai.com/v1/chat/completions',
    host: 'api.openai.com',
    model: 'gpt-4o-mini',
    requiresKey: true,
  },
  anthropic: {
    label: 'Anthropic',
    endpoint: 'https://api.anthropic.com/v1/messages',
    host: 'api.anthropic.com',
    model: 'claude-sonnet-4-20250514',
    requiresKey: true,
  },
  'openai-compatible': {
    label: 'Custom',
    endpoint: '',
    host: '',
    model: '',
    requiresKey: false,
  },
};

export function directSecretKey(provider) {
  return 'studio.direct.' + normalizeDirectProvider(provider);
}

export function photoSecretKey(provider) {
  const p = normalizePhotoProvider(provider);
  return 'studio.photo.' + (p || 'gemini');
}

export function normalizeDirectProvider(raw) {
  const s = asStr(raw, 'gemini').trim().toLowerCase();
  if (s === 'gemini' || s === 'openai' || s === 'anthropic' || s === 'openai-compatible') return s;
  if (s === 'custom') return 'openai-compatible';
  return 'gemini';
}

export function normalizePhotoProvider(raw) {
  const s = asStr(raw, '').trim().toLowerCase();
  if (s === 'gemini' || s === 'openai') return s;
  return '';
}

export function normalizeAllowedHost(raw) {
  const rawStr = asStr(raw, '').trim();
  if (!rawStr || rawStr.length > 253 || /[^\x21-\x7e]/.test(rawStr)) return '';
  const s = rawStr.toLowerCase();
  if (s === '[::1]' || s === '::1') return '::1';
  if (s.startsWith('[') || s.endsWith(']') || s.includes(':')) return '';
  if (s.startsWith('.') || s.endsWith('.') || s.includes('..')) return '';
  if (!/^[a-z0-9.-]+$/.test(s)) return '';
  return s;
}

export function extractAllowedHostFromEndpoint(raw) {
  const rawStr = asStr(raw, '');
  if (!rawStr || /[\x00-\x1f\x7f\\]|[^\x20-\x7e]/.test(rawStr)) return '';
  const s = rawStr.trim();
  if (!s) return '';
  const u = parseHttpUrl(s);
  if (!u || !isAllowedDirectEndpoint(u.href)) return '';
  return normalizeAllowedHost(u.hostname);
}

export function computeDirectAllowedHosts(providerRaw, endpointRaw) {
  const provider = normalizeDirectProvider(providerRaw);
  const def = DIRECT_PROVIDER_DEFAULTS[provider] || DIRECT_PROVIDER_DEFAULTS.gemini;
  const ep = asStr(endpointRaw, '').trim();
  if (ep) {
    const h = extractAllowedHostFromEndpoint(ep);
    return h ? [h] : [];
  }
  return def.host ? [def.host] : [];
}

export function computePhotoAllowedHosts(providerRaw) {
  const provider = normalizePhotoProvider(providerRaw) || 'gemini';
  return provider === 'openai' ? ['api.openai.com'] : ['generativelanguage.googleapis.com'];
}

export function hasDirectKeyFor(providerRaw) {
  const p = normalizeDirectProvider(providerRaw);
  return Boolean(sctx.directHasKeys && sctx.directHasKeys[p]);
}

export function hasPhotoKeyFor(providerRaw) {
  const p = normalizePhotoProvider(providerRaw);
  if (!p) return false;
  return Boolean(sctx.photoHasKeys && sctx.photoHasKeys[p]);
}

export function getDirectConfigMeta() {
  const provider = normalizeDirectProvider(readStr('directProvider', 'gemini'));
  const def = DIRECT_PROVIDER_DEFAULTS[provider] || DIRECT_PROVIDER_DEFAULTS.gemini;
  const customEndpoint = readStr('directEndpoint', '').trim();
  const endpoint = customEndpoint || def.endpoint;
  const model = readStr('directModel', '').trim() || def.model;
  const imageModel = readStr('directImageModel', '').trim() || DEFAULT_IMAGE_MODELS[provider] || '';
  const hasKey = hasDirectKeyFor(provider);
  return {
    provider,
    label: def.label,
    endpoint,
    customEndpoint,
    model,
    imageModel,
    hasKey,
    secretKey: directSecretKey(provider),
    requiresKey: def.requiresKey,
  };
}

export function isDirectConfiguredMeta(cfg) {
  const c = cfg || getDirectConfigMeta();
  if (!c.endpoint || !isAllowedDirectEndpoint(c.endpoint)) return false;
  if (c.requiresKey && !c.hasKey) return false;
  return true;
}

export function getPhotoDirectConfigMeta(providerOverride) {
  const direct = getDirectConfigMeta();
  const savedPhotoProv = normalizePhotoProvider(readStr('photoProvider', ''));
  const dedicatedProv =
    savedPhotoProv ||
    (direct.provider === 'gemini' || direct.provider === 'openai' ? direct.provider : 'gemini');
  const requested = normalizePhotoProvider(providerOverride);
  let provider = requested;
  if (!provider) {
    if (savedPhotoProv && hasPhotoKeyFor(savedPhotoProv)) {
      provider = savedPhotoProv;
    } else if (!savedPhotoProv && (direct.provider === 'gemini' || direct.provider === 'openai') && direct.hasKey) {
      provider = direct.provider;
    } else if (hasPhotoKeyFor('gemini')) {
      provider = 'gemini';
    } else if (hasPhotoKeyFor('openai')) {
      provider = 'openai';
    } else if ((direct.provider === 'gemini' || direct.provider === 'openai') && direct.hasKey) {
      provider = direct.provider;
    } else {
      provider = dedicatedProv;
    }
  }
  const hasDedicatedForProv = hasPhotoKeyFor(provider) && (!savedPhotoProv || savedPhotoProv === provider);
  const usingDedicatedKey = hasDedicatedForProv;
  const secretKey = usingDedicatedKey
    ? photoSecretKey(provider)
    : direct.provider === provider && direct.hasKey
      ? direct.secretKey
      : '';
  const dedicatedModel = readStr('photoImageModel', '').trim();
  const applyDedicatedModel = !savedPhotoProv || savedPhotoProv === provider;
  const imageModel =
    (applyDedicatedModel ? dedicatedModel : '') ||
    (direct.provider === provider ? direct.imageModel : '') ||
    DEFAULT_IMAGE_MODELS[provider] ||
    '';
  const allowDirectEndpoint = !usingDedicatedKey && direct.provider === provider;
  return {
    provider,
    hasKey: Boolean(secretKey),
    secretKey,
    imageModel,
    usingDedicatedKey,
    allowDirectEndpoint,
    customDirectEndpoint: allowDirectEndpoint ? direct.customEndpoint : '',
  };
}

export function resolveGeminiModelEndpoint(cfg, modelOverride, allowDirectEndpoint) {
  const rawModel = asStr(modelOverride || (cfg && cfg.model) || DIRECT_PROVIDER_DEFAULTS.gemini.model, '').trim();
  const model = rawModel.replace(/^models\//i, '');
  const custom = allowDirectEndpoint
    ? asStr(
        cfg && cfg.customDirectEndpoint !== undefined ? cfg.customDirectEndpoint : readStr('directEndpoint', ''),
        '',
      ).trim()
    : '';
  if (custom && /:generateContent(?:\?|$)/i.test(custom)) {
    if (modelOverride) {
      return custom.replace(
        /\/models\/[^/?:]+:generateContent/i,
        '/models/' + encodeURIComponent(model) + ':generateContent',
      );
    }
    return custom;
  }
  if (custom) {
    const u = parseHttpUrl(custom);
    if (u) {
      let prefix = u.pathname.replace(/\/+$/, '');
      const v1Idx = prefix.search(/\/v1beta(?:\/|$)/i);
      const oaIdx = prefix.search(/\/openai(?:\/|$)/i);
      if (v1Idx >= 0) prefix = prefix.slice(0, v1Idx);
      else if (oaIdx >= 0) prefix = prefix.slice(0, oaIdx);
      else if (/\/chat\/completions$/i.test(prefix)) prefix = prefix.replace(/\/chat\/completions$/i, '');
      return u.origin + prefix + '/v1beta/models/' + encodeURIComponent(model) + ':generateContent';
    }
  }
  return 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent';
}

export function resolveGeminiImageEndpoint(cfg) {
  return resolveGeminiModelEndpoint(
    cfg,
    (cfg && cfg.imageModel) || DEFAULT_IMAGE_MODELS.gemini,
    Boolean(cfg && cfg.allowDirectEndpoint),
  );
}

export function resolveOpenAiImageEditEndpoint(cfg) {
  const custom =
    cfg && cfg.allowDirectEndpoint
      ? asStr(cfg.customDirectEndpoint !== undefined ? cfg.customDirectEndpoint : readStr('directEndpoint', ''), '').trim()
      : '';
  if (custom && /\/images\/edits(?:\?|$)/i.test(custom)) return custom;
  if (custom) {
    const u = parseHttpUrl(custom);
    if (u) return u.origin + '/v1/images/edits';
  }
  return 'https://api.openai.com/v1/images/edits';
}

export function activeNamedMood(fallbackMood) {
  const stateMood = readStr('viewMood', '').trim();
  const raw = stateMood || asStr(fallbackMood, '').trim();
  if (!raw) return '';
  const low = raw.toLowerCase();
  if (low === 'off' || low === 'none' || low === 'false' || /^-?\d+(\.\d+)?$/.test(low)) return '';
  return raw;
}

export function buildSecretHeaders(headerName, secretKey, prefix) {
  if (!secretKey) return undefined;
  const entry = {headerName, secretKey};
  if (prefix) entry.prefix = prefix;
  return [entry];
}

function randomPlaceholderEntropy() {
  try {
    const c = typeof crypto !== 'undefined' ? crypto : null;
    if (c && typeof c.getRandomValues === 'function') {
      const buf = new Uint8Array(9);
      c.getRandomValues(buf);
      let hex = '';
      for (let i = 0; i < buf.length; i++) hex += buf[i].toString(16).padStart(2, '0');
      return hex;
    }
  } catch {
    // Fall back to Math.random below.
  }
  return (
    Math.random().toString(36).slice(2, 10) +
    Math.random().toString(36).slice(2, 10)
  );
}

export function makeUniqueBlobPlaceholder(seedText, existingKeys = null) {
  const haystacks = Array.isArray(seedText)
    ? seedText.map((h) => asStr(h, '')).filter(Boolean)
    : [asStr(seedText, '')].filter(Boolean);
  for (let i = 0; i < 32; i++) {
    sctx.blobPlaceholderSeq += 1;
    const token =
      '__TL_STUDIO_BLOB_' +
      sctx.blobPlaceholderSeq +
      '_' +
      Date.now().toString(36) +
      '_' +
      randomPlaceholderEntropy() +
      '__';
    if (existingKeys && Object.prototype.hasOwnProperty.call(existingKeys, token)) continue;
    let collides = false;
    for (let j = 0; j < haystacks.length; j++) {
      if (haystacks[j].includes(token)) {
        collides = true;
        break;
      }
    }
    if (!collides) return token;
  }
  throw new Error('Could not generate a unique blob substitution placeholder.');
}

export function isAbortError(err) {
  return Boolean(err && (err.name === 'AbortError' || /abort/i.test(asStr(err.message, ''))));
}

export async function readBlobErrorSnippet(blobId, fallback) {
  if (!blobId) return fallback;
  try {
    const r = await callHost('studio.host.image.prepare', {op: 'readErrorText', blobId, maxBytes: 4096});
    const text = asStr(r && r.text, '').trim();
    if (!text) return fallback;
    try {
      const parsed = JSON.parse(text);
      const msg =
        (parsed && parsed.error && typeof parsed.error === 'object' ? parsed.error.message : parsed && parsed.error) ||
        (parsed && parsed.message);
      if (typeof msg === 'string' && msg.trim()) return msg.trim().slice(0, 240);
    } catch {
      // Plain text error body.
    }
    return text.slice(0, 240);
  } catch {
    return fallback;
  }
}

export async function callDirectGeminiPhotoreal(cfg, uploadBlobId, fullPrompt, outputName) {
  if (!cfg || !cfg.secretKey) throw new Error('Gemini API key required');
  const url = resolveGeminiImageEndpoint(cfg);
  if (!isAllowedDirectEndpoint(url)) throw new Error('Endpoint must be https:// or http://localhost');
  const fetchFn = getFetch();
  if (!fetchFn) throw new Error('Network fetch unavailable');
  const placeholder = makeUniqueBlobPlaceholder(fullPrompt);
  const body = JSON.stringify({
    contents: [
      {
        parts: [
          {text: fullPrompt},
          {inlineData: {mimeType: 'image/png', data: placeholder}},
        ],
      },
    ],
    generationConfig: {
      responseModalities: ['IMAGE', 'TEXT'],
    },
  });
  const res = await fetchFn(url, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    secretHeaders: buildSecretHeaders('x-goog-api-key', cfg.secretKey),
    body,
    bodyBlobSubstitutions: {[placeholder]: {blobId: uploadBlobId, encoding: 'base64'}},
    responseType: 'blob',
    maxBytes: 32 * 1024 * 1024,
    timeoutMs: 180000,
  });
  const respBlobId = res && res.blob ? asStr(res.blob.blobId, '') : '';
  try {
    if (!res || !res.ok) {
      const snippet = await readBlobErrorSnippet(respBlobId, 'HTTP ' + (res ? res.status : 'error'));
      throw new Error('Gemini HTTP ' + (res ? res.status : 'error') + ': ' + snippet);
    }
    if (!respBlobId) throw new Error('Gemini returned no image data');
    const extracted = await callHost('studio.host.image.prepare', {
      op: 'extractJsonBase64',
      blobId: respBlobId,
      path: 'geminiInlineData',
      fallbackMime: 'image/png',
      name: outputName || 'photoreal.png',
    });
    if (!extracted || !extracted.blobId) {
      throw new Error(asStr(extracted && extracted.error, 'Gemini returned no image data'));
    }
    return extracted;
  } finally {
    await releaseBlobSafe(respBlobId);
  }
}

export async function callDirectOpenAiPhotoreal(cfg, uploadBlobId, fullPrompt, outputName) {
  if (!cfg || !cfg.secretKey) throw new Error('OpenAI API key required');
  const url = resolveOpenAiImageEditEndpoint(cfg);
  if (!isAllowedDirectEndpoint(url)) throw new Error('Endpoint must be https:// or http://localhost');
  const fetchFn = getFetch();
  if (!fetchFn) throw new Error('Network fetch unavailable');
  const model = asStr(cfg.imageModel || DEFAULT_IMAGE_MODELS.openai, '').trim();
  const res = await fetchFn(url, {
    method: 'POST',
    secretHeaders: buildSecretHeaders('Authorization', cfg.secretKey, 'Bearer '),
    bodyMultipart: [
      {name: 'model', value: model},
      {name: 'prompt', value: fullPrompt},
      {name: 'image', blobId: uploadBlobId, filename: 'scene.png'},
    ],
    responseType: 'blob',
    maxBytes: 32 * 1024 * 1024,
    timeoutMs: 180000,
  });
  const respBlobId = res && res.blob ? asStr(res.blob.blobId, '') : '';
  try {
    if (!res || !res.ok) {
      const snippet = await readBlobErrorSnippet(respBlobId, 'HTTP ' + (res ? res.status : 'error'));
      throw new Error('OpenAI HTTP ' + (res ? res.status : 'error') + ': ' + snippet);
    }
    if (!respBlobId) throw new Error('OpenAI returned no image data');
    const extracted = await callHost('studio.host.image.prepare', {
      op: 'extractJsonBase64',
      blobId: respBlobId,
      path: 'openaiImage',
      fallbackMime: 'image/png',
      name: outputName || 'photoreal.png',
    });
    if (extracted && extracted.blobId) return extracted;
    const remoteUrl = asStr(extracted && extracted.url, '').trim();
    if (remoteUrl) {
      const parsed = parseHttpUrl(remoteUrl);
      if (!parsed || parsed.protocol !== 'https:') {
        throw new Error('OpenAI output image URL must use https://');
      }
      const imgRes = await fetchFn(parsed.href, {
        responseType: 'blob',
        maxBytes: 24 * 1024 * 1024,
        timeoutMs: 60000,
      });
      const imgBlobId = imgRes && imgRes.blob ? asStr(imgRes.blob.blobId, '') : '';
      if (!imgRes || !imgRes.ok || !imgBlobId) {
        await releaseBlobSafe(imgBlobId);
        throw new Error('Failed to fetch OpenAI output image: HTTP ' + (imgRes ? imgRes.status : 'error'));
      }
      return imgRes.blob;
    }
    throw new Error(asStr(extracted && extracted.error, 'OpenAI returned no image data'));
  } finally {
    await releaseBlobSafe(respBlobId);
  }
}

export async function callDirectVisionAutoFrame(cfg, imageBlobId, mimeType, userText, signal) {
  if (!cfg || !isAllowedDirectEndpoint(cfg.endpoint)) {
    throw new Error('Endpoint must be https:// or http://localhost');
  }
  const fetchFn = getFetch();
  if (!fetchFn) throw new Error('Network fetch unavailable');
  const systemPrompt = buildAutoFrameSystemPrompt();
  const placeholder = makeUniqueBlobPlaceholder(userText + systemPrompt);
  const mime = asStr(mimeType, 'image/png') || 'image/png';

  if (cfg.provider === 'anthropic') {
    const body = JSON.stringify({
      model: cfg.model || 'claude-sonnet-4-20250514',
      max_tokens: 512,
      system: systemPrompt,
      messages: [
        {
          role: 'user',
          content: [
            {type: 'image', source: {type: 'base64', media_type: mime, data: placeholder}},
            {type: 'text', text: userText},
          ],
        },
      ],
    });
    const res = await fetchFn(cfg.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      ...(cfg.hasKey ? {secretHeaders: buildSecretHeaders('x-api-key', cfg.secretKey)} : {}),
      signal,
      body,
      bodyBlobSubstitutions: {[placeholder]: {blobId: imageBlobId, encoding: 'base64'}},
    });
    const text = await res.text();
    if (!res.ok) throw new Error('Anthropic HTTP ' + res.status + ': ' + text.slice(0, 200));
    const parsed = JSON.parse(text);
    const out = (Array.isArray(parsed && parsed.content) ? parsed.content : [])
      .filter((b) => b && b.type === 'text')
      .map((b) => b.text)
      .join('');
    return parseAutoFrameResponse(out);
  }

  const payload = {
    temperature: 0.2,
    stream: false,
    messages: [
      {role: 'system', content: systemPrompt},
      {
        role: 'user',
        content: [
          {type: 'text', text: userText},
          {type: 'image_url', image_url: {url: 'data:' + mime + ';base64,' + placeholder}},
        ],
      },
    ],
  };
  if (cfg.model) payload.model = cfg.model;
  const res = await fetchFn(cfg.endpoint, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    ...(cfg.hasKey ? {secretHeaders: buildSecretHeaders('Authorization', cfg.secretKey, 'Bearer ')} : {}),
    signal,
    body: JSON.stringify(payload),
    bodyBlobSubstitutions: {[placeholder]: {blobId: imageBlobId, encoding: 'base64'}},
  });
  const text = await res.text();
  if (!res.ok) throw new Error(cfg.label + ' HTTP ' + res.status + ': ' + text.slice(0, 200));
  const parsed = JSON.parse(text);
  const content =
    parsed && parsed.choices && parsed.choices[0] && parsed.choices[0].message
      ? parsed.choices[0].message.content
      : '';
  return parseAutoFrameResponse(asStr(content, ''));
}
