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
 * Thin Web host primitives for `A4` legacy-key migration/rebind, `A5` blob
 * image preparation (`resize`, `extractJsonBase64`, `readErrorText`), and
 * `studio.host.files.save` (text and `blobId`).
 */

import {cropBlobToAspect} from './camera.ts';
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
  downloadTextScript,
  ensurePngBlob,
  loadBlobAsImage,
  sanitizeSaveFilename,
  sanitizeSaveMimeType,
  triggerBlobDownload,
} from './utils.ts';

const MAX_JSON_BLOB_BYTES = 32 * 1024 * 1024;
const MAX_DECODED_IMAGE_BYTES = 24 * 1024 * 1024;
const SECRET_KEY_RE = /^[A-Za-z0-9._-]{1,64}$/;
const PRINTABLE_ASCII_RE = /^[\x20-\x7e]{1,16384}$/;

function removeLegacyPref(key) {
  try {
    localStorage.removeItem(STORAGE_PREFIX + key);
  } catch {
    // Ignore storage errors.
  }
}

function sanitizeHostList(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (let i = 0; i < raw.length && out.length < 32; i++) {
    const h = String(raw[i] || '').trim().toLowerCase();
    if (!h || seen.has(h) || h.length > 253) continue;
    seen.add(h);
    out.push(h);
  }
  return out;
}

function getBlobsApi() {
  const a = aether();
  return a && a.blobs ? a.blobs : null;
}

function extractByDotPath(root, dotPath) {
  const parts = String(dotPath || '').split('.').filter(Boolean);
  let cur = root;
  for (let i = 0; i < parts.length; i++) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
    cur = cur[parts[i]];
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
        const hosts = sanitizeHostList(a.allowedHosts);
        if (!SECRET_KEY_RE.test(key) || hosts.length === 0) return {ok: false};
        const existing = readHostSecureEntry(key);
        if (!existing || !existing.value) return {ok: false};
        return {ok: writeHostSecureEntry(key, existing.value, hosts)};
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
        const fallbackMime = sanitizeSaveMimeType(a.fallbackMime, 'image/png').split(';')[0];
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
        const aspect = Number(a.aspectRatio);
        const maxEdge = Number(a.maxEdge) || 0;
        const targetMime = sanitizeSaveMimeType(a.mimeType, 'image/png').split(';')[0];
        const quality = Math.max(0.1, Math.min(1.0, Number(a.quality) || 0.92));
        const safeName = sanitizeSaveFilename(a.name, targetMime === 'image/jpeg' ? 'photo.jpg' : 'photo.png');
        let workBlob = srcBlob;
        if (Number.isFinite(aspect) && aspect > 0) {
          workBlob = await cropBlobToAspect(workBlob, aspect, maxEdge);
        }
        const img = await loadBlobAsImage(workBlob);
        let w = Math.max(1, img.naturalWidth || img.width || 1);
        let h = Math.max(1, img.naturalHeight || img.height || 1);
        let outBlob = workBlob;
        const needsScale = maxEdge > 0 && Math.max(w, h) > maxEdge;
        const needsReencode = targetMime && workBlob.type && workBlob.type !== targetMime;
        if (needsScale || needsReencode) {
          const scale = needsScale ? maxEdge / Math.max(w, h) : 1;
          w = Math.max(1, Math.round(w * scale));
          h = Math.max(1, Math.round(h * scale));
          const canvas = document.createElement('canvas');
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
