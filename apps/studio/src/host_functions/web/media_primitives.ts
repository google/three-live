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
 * Thin Web host primitives for legacy-key migration/rebind, blob image
 * preparation (`resize`, `extractJsonBase64`, `readErrorText`), and
 * `studio.host.files.save` (text, `blobId`, and validated `url` download).
 */

import {STORAGE_PREFIX} from './constants.ts';
import {
  aether,
  loadPref,
  readHostSecureEntry,
  showToast,
  writeHostSecureEntry,
} from './state.ts';
import {
  base64ToBlob,
  cropBlobToAspect,
  downloadTextScript,
  ensurePngBlob,
  loadBlobAsImage,
  sanitizeSaveFilename,
  sanitizeSaveMimeType,
  triggerBlobDownload,
} from './utils.ts';

const MAX_JSON_BLOB_BYTES = 32 * 1024 * 1024;
const MAX_ERROR_BLOB_BYTES = 4 * 1024 * 1024;
const MAX_DECODED_IMAGE_BYTES = 24 * 1024 * 1024;
const MAX_RESIZE_EDGE = 8192;
const SECRET_KEY_RE = /^[A-Za-z0-9._-]{1,64}$/;
const PRINTABLE_ASCII_RE = /^[\x20-\x7e]{1,16384}$/;
const ALLOWED_HOST_RE = /^[a-z0-9.-]+$/;
const PORT_RE = /^[0-9]{1,5}$/;
const SAFE_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif']);
const DIRECT_REBIND_DEFAULTS = Object.assign(Object.create(null), {
  'studio.direct.gemini': 'generativelanguage.googleapis.com',
  'studio.direct.openai': 'api.openai.com',
  'studio.direct.anthropic': 'api.anthropic.com',
});

function removeLegacyPref(key) {
  try {
    localStorage.removeItem(STORAGE_PREFIX + key);
  } catch {
    // Ignore storage errors.
  }
}

function normalizeAllowedHost(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 253 || /[^\x21-\x7e]/.test(trimmed)) return null;
  const s = trimmed.toLowerCase();
  if (s === '[::1]' || s === '::1') return '::1';
  if (s.startsWith('[') || s.endsWith(']') || s.includes(':')) return null;
  if (s.startsWith('.') || s.endsWith('.') || s.includes('..')) return null;
  if (!ALLOWED_HOST_RE.test(s)) return null;
  return s;
}

function sanitizeHostList(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (let i = 0; i < raw.length && out.length < 32; i++) {
    const h = normalizeAllowedHost(raw[i]);
    if (!h || seen.has(h)) continue;
    seen.add(h);
    out.push(h);
  }
  return out;
}

function deriveRebindAllowedHost(secretKey, rawEndpoint) {
  const defaultHost = DIRECT_REBIND_DEFAULTS[secretKey];
  if (!defaultHost) return null;
  const rawStr = String(rawEndpoint == null ? '' : rawEndpoint);
  if (/[\x00-\x1f\x7f\\]/.test(rawStr)) return null;
  const ep = rawStr.trim();
  if (!ep) return defaultHost;
  if (ep.length > 4096 || /\s/.test(ep)) return null;
  const lower = ep.toLowerCase();
  let scheme = '';
  let rest = '';
  if (lower.startsWith('https://')) {
    scheme = 'https:';
    rest = ep.slice(8);
  } else if (lower.startsWith('http://')) {
    scheme = 'http:';
    rest = ep.slice(7);
  } else {
    return null;
  }
  const cut = rest.search(/[/?#]/);
  const authority = cut >= 0 ? rest.slice(0, cut) : rest;
  if (!authority || authority.includes('@')) return null;
  let hostPart = '';
  let portPart = '';
  let hasPort = false;
  if (authority.startsWith('[')) {
    const end = authority.indexOf(']');
    if (end <= 1) return null;
    hostPart = authority.slice(0, end + 1);
    const tail = authority.slice(end + 1);
    if (tail) {
      if (!tail.startsWith(':')) return null;
      hasPort = true;
      portPart = tail.slice(1);
    }
  } else {
    const firstColon = authority.indexOf(':');
    if (firstColon >= 0) {
      if (authority.indexOf(':', firstColon + 1) >= 0) return null;
      hostPart = authority.slice(0, firstColon);
      hasPort = true;
      portPart = authority.slice(firstColon + 1);
    } else {
      hostPart = authority;
    }
  }
  if (hasPort) {
    if (!PORT_RE.test(portPart)) return null;
    const p = Number(portPart);
    if (!(p >= 1 && p <= 65535)) return null;
  }
  const host = normalizeAllowedHost(hostPart);
  if (!host) return null;
  if (scheme === 'http:' && host !== '127.0.0.1' && host !== 'localhost' && host !== '::1') return null;
  return host;
}

function getBlobsApi() {
  const a = aether();
  return a && a.blobs ? a.blobs : null;
}

function extractByDotPath(root, dotPath) {
  const parts = String(dotPath || '').split('.').filter(Boolean);
  let cur = root;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (part === '__proto__' || part === 'constructor' || part === 'prototype') return undefined;
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
    if (!Object.prototype.hasOwnProperty.call(cur, part)) return undefined;
    cur = cur[part];
  }
  return cur;
}

function extractJsonError(parsed) {
  if (!parsed || typeof parsed !== 'object') return '';
  if (parsed.error && typeof parsed.error === 'object' && typeof parsed.error.message === 'string') {
    return parsed.error.message;
  }
  if (typeof parsed.error === 'string') return parsed.error;
  return '';
}

function estimateBase64Bytes(b64) {
  const len = b64.length;
  if (len === 0) return 0;
  let pad = 0;
  if (b64.endsWith('==')) pad = 2;
  else if (b64.endsWith('=')) pad = 1;
  return Math.floor((len * 3) / 4) - pad;
}

export const mediaPrimitiveHandlers = {
  'studio.host.keys.migrateLegacy': {
    run: ({args}) => {
      const a = args || {};
      const op = String(a.op || 'migrate');
      if (op === 'rebind') {
        const key = String(a.secretKey || '');
        const host = deriveRebindAllowedHost(key, a.endpoint);
        if (!host) return {ok: false, error: 'Invalid secret key or endpoint'};
        const existing = readHostSecureEntry(key);
        if (!existing || !existing.value) return {ok: false, error: 'No stored key to rebind'};
        return {ok: writeHostSecureEntry(key, existing.value, [host])};
      }
      const migrated = [];
      const tryMigrate = (legacyPref, secretKey, rawHosts) => {
        if (!SECRET_KEY_RE.test(secretKey)) return;
        const legacyVal = String(loadPref(legacyPref, '') || '').trim();
        if (!legacyVal) return;
        const existing = readHostSecureEntry(secretKey);
        if (existing && existing.value) {
          removeLegacyPref(legacyPref);
          return;
        }
        const hosts = sanitizeHostList(rawHosts);
        if (hosts.length === 0 || !PRINTABLE_ASCII_RE.test(legacyVal)) return;
        if (writeHostSecureEntry(secretKey, legacyVal, hosts)) {
          removeLegacyPref(legacyPref);
          migrated.push(legacyPref);
        }
      };
      tryMigrate('directApiKey', String(a.directSecretKey || ''), a.directAllowedHosts);
      tryMigrate('photoApiKey', String(a.photoSecretKey || ''), a.photoAllowedHosts);
      return {ok: true, migrated};
    },
  },

  'studio.host.image.prepare': {
    run: async ({args}) => {
      const a = args || {};
      const op = String(a.op || '');
      const blobs = getBlobsApi();
      if (!blobs || typeof blobs.read !== 'function' || typeof blobs.register !== 'function') {
        return {error: 'Aether.blobs is unavailable'};
      }
      const blobId = String(a.blobId || '').trim();
      if (!blobId) return {error: 'Missing blobId'};
      const srcBlob = await blobs.read(blobId);
      if (!srcBlob) return {error: 'Blob not found'};

      if (op === 'readErrorText') {
        if (Number(srcBlob.size) > MAX_ERROR_BLOB_BYTES) {
          return {ok: false, error: 'Error response exceeds 4 MB limit', text: ''};
        }
        const maxBytes = Math.max(256, Math.min(16384, Number(a.maxBytes) || 4096));
        const slice = typeof srcBlob.slice === 'function' ? srcBlob.slice(0, maxBytes) : srcBlob;
        const text = typeof slice.text === 'function' ? await slice.text() : '';
        return {text: String(text || '').slice(0, maxBytes)};
      }

      if (op === 'extractJsonBase64') {
        if (Number(srcBlob.size) > MAX_JSON_BLOB_BYTES) {
          return {error: 'Response exceeds 32 MB limit'};
        }
        let parsed = null;
        try {
          parsed = JSON.parse(await srcBlob.text());
        } catch {
          return {error: 'Invalid JSON response'};
        }
        const path = String(a.path || '');
        const rawFallback = sanitizeSaveMimeType(a.fallbackMime, 'image/png').split(';')[0];
        const fallbackMime = SAFE_IMAGE_MIMES.has(rawFallback) ? rawFallback : 'image/png';
        let b64 = '';
        let mime = fallbackMime;
        if (path === 'geminiInlineData') {
          const cands = Array.isArray(parsed && parsed.candidates) ? parsed.candidates : [];
          for (let i = 0; i < cands.length && !b64; i++) {
            const parts = Array.isArray(cands[i] && cands[i].content && cands[i].content.parts)
              ? cands[i].content.parts
              : [];
            for (let j = 0; j < parts.length; j++) {
              const inline = parts[j] && (parts[j].inlineData || parts[j].inline_data);
              if (inline && typeof inline.data === 'string' && inline.data.length > 0) {
                b64 = inline.data;
                mime = sanitizeSaveMimeType(inline.mimeType || inline.mime_type, fallbackMime).split(';')[0];
                break;
              }
            }
          }
        } else if (path === 'openaiImage') {
          const item = Array.isArray(parsed && parsed.data) ? parsed.data[0] : null;
          if (item && typeof item.b64_json === 'string' && item.b64_json.length > 0) {
            b64 = item.b64_json;
          } else if (item && typeof item.url === 'string' && item.url.length > 0) {
            return {url: item.url};
          }
        } else if (path) {
          const val = extractByDotPath(parsed, path);
          if (typeof val === 'string' && val.length > 0) b64 = val;
          if (a.mimeField) {
            const mv = extractByDotPath(parsed, String(a.mimeField));
            if (typeof mv === 'string' && mv.trim()) {
              mime = sanitizeSaveMimeType(mv, fallbackMime).split(';')[0];
            }
          }
        }
        if (!b64) {
          return {error: extractJsonError(parsed) || 'Response contained no image data'};
        }
        if (!SAFE_IMAGE_MIMES.has(mime)) {
          return {ok: false, error: 'Unsupported image MIME type: ' + mime};
        }
        const comma = b64.startsWith('data:') ? b64.indexOf(',') : -1;
        const clean = (comma >= 0 ? b64.slice(comma + 1) : b64).trim();
        if (estimateBase64Bytes(clean) > MAX_DECODED_IMAGE_BYTES) {
          return {error: 'Decoded image exceeds 24 MB limit'};
        }
        let outBlob;
        try {
          outBlob = base64ToBlob(clean, mime);
        } catch {
          return {error: 'Invalid base64 image payload'};
        }
        if (outBlob.size > MAX_DECODED_IMAGE_BYTES) {
          return {error: 'Decoded image exceeds 24 MB limit'};
        }
        const safeName = sanitizeSaveFilename(a.name, 'image.png');
        const handle = await blobs.register(outBlob, {mimeType: mime, name: safeName});
        return {
          blobId: handle.blobId,
          mimeType: handle.mimeType,
          byteLength: handle.byteLength,
        };
      }

      if (op === 'resize') {
        if (Number(srcBlob.size) > MAX_JSON_BLOB_BYTES) {
          return {ok: false, error: 'Image exceeds 32 MB limit'};
        }
        let maxEdge = 0;
        if (a.maxEdge !== undefined && a.maxEdge !== null && a.maxEdge !== '') {
          if (typeof a.maxEdge === 'boolean') {
            return {ok: false, error: 'maxEdge must be between 1 and 8192'};
          }
          const parsedEdge = Number(a.maxEdge);
          if (!Number.isFinite(parsedEdge) || parsedEdge < 1 || parsedEdge > MAX_RESIZE_EDGE) {
            return {ok: false, error: 'maxEdge must be between 1 and 8192'};
          }
          maxEdge = Math.round(parsedEdge);
        }
        const aspect = Number(a.aspectRatio);
        const targetMime = sanitizeSaveMimeType(a.mimeType, 'image/png').split(';')[0];
        const quality = Math.max(0.1, Math.min(1.0, Number(a.quality) || 0.92));
        const safeName = sanitizeSaveFilename(a.name, targetMime === 'image/jpeg' ? 'photo.jpg' : 'photo.png');
        const probe = await loadBlobAsImage(srcBlob);
        if (!(Number(probe.naturalWidth || probe.width || 0) > 0) || !(Number(probe.naturalHeight || probe.height || 0) > 0)) {
          return {ok: false, error: 'Could not decode image dimensions'};
        }
        let workBlob = srcBlob;
        let img = probe;
        if (Number.isFinite(aspect) && aspect > 0) {
          workBlob = await cropBlobToAspect(workBlob, aspect, maxEdge);
          if (workBlob !== srcBlob) img = await loadBlobAsImage(workBlob);
        }
        let w = Number(img.naturalWidth || img.width || 0);
        let h = Number(img.naturalHeight || img.height || 0);
        if (!(w > 0) || !(h > 0)) {
          return {ok: false, error: 'Could not decode image dimensions'};
        }
        let outBlob = workBlob;
        const needsScale = maxEdge > 0 && Math.max(w, h) > maxEdge;
        const needsReencode = targetMime && workBlob.type && workBlob.type !== targetMime;
        if (needsScale || needsReencode) {
          const scale = needsScale ? maxEdge / Math.max(w, h) : 1;
          w = Math.max(1, Math.round(w * scale));
          h = Math.max(1, Math.round(h * scale));
          const canvas = document.createElement('canvas');
          try {
            canvas.width = w;
            canvas.height = h;
            const ctx2d = canvas.getContext('2d');
            if (ctx2d) {
              ctx2d.drawImage(img, 0, 0, w, h);
              const encoded = await new Promise((resolve) =>
                canvas.toBlob(resolve, targetMime, targetMime === 'image/jpeg' ? quality : undefined),
              );
              if (encoded) outBlob = encoded;
            }
          } finally {
            canvas.width = 0;
            canvas.height = 0;
          }
        }
        const handle = await blobs.register(outBlob, {mimeType: targetMime, name: safeName});
        return {
          blobId: handle.blobId,
          mimeType: handle.mimeType,
          byteLength: handle.byteLength,
          width: w,
          height: h,
        };
      }

      return {error: 'Unsupported image.prepare op: ' + op};
    },
  },

  'studio.host.files.save': {
    run: async ({args}) => {
      const a = args || {};
      if (a.url !== undefined && a.url !== null) {
        const rawUrl = String(a.url);
        if (/[\x00-\x1f\x7f\\]/.test(rawUrl)) return {ok: false};
        const url = rawUrl.trim();
        if (!url || !/^https?:\/\//i.test(url)) return {ok: false};
        const afterScheme = url.slice(url.indexOf('://') + 3);
        const authEnd = afterScheme.search(/[/?#]/);
        const authority = authEnd >= 0 ? afterScheme.slice(0, authEnd) : afterScheme;
        if (!authority || authority.includes('@')) return {ok: false};
        const link = document.createElement('a');
        link.href = url;
        link.rel = 'noopener noreferrer';
        const rawFn = String(a.filename || '');
        link.download = rawFn ? sanitizeSaveFilename(rawFn, 'download') : '';
        document.body.appendChild(link);
        link.click();
        link.remove();
        return {ok: true, filename: link.download};
      }
      const blobId = String(a.blobId || '').trim();
      const toastPrefix = typeof a.toastPrefix === 'string' && a.toastPrefix ? a.toastPrefix : 'Saved ';
      if (blobId) {
        const blobs = getBlobsApi();
        if (!blobs || typeof blobs.read !== 'function') return {ok: false, error: 'Aether.blobs unavailable'};
        const blob = await blobs.read(blobId);
        if (!blob) return {ok: false, error: 'File blob not found'};
        const safeName = sanitizeSaveFilename(a.filename, 'download.bin');
        const mime = sanitizeSaveMimeType(a.mimeType, blob.type || 'application/octet-stream').split(';')[0];
        const outBlob = mime === 'image/png' ? await ensurePngBlob(blob) : blob;
        triggerBlobDownload(URL.createObjectURL(outBlob), safeName, true);
        showToast(toastPrefix + safeName);
        return {ok: true, filename: safeName};
      }
      const safeName = sanitizeSaveFilename(a.filename, 'scene.js');
      const mime = sanitizeSaveMimeType(a.mimeType, 'text/javascript;charset=utf-8');
      downloadTextScript(String(a.text || ''), safeName, mime);
      return {ok: true, filename: safeName};
    },
  },
};
