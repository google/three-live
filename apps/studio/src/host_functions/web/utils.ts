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
  TIER1_ADD_CUES,
  TIER1_REMOVE_CUES,
  TIER1_REPLACE_CUES,
  TIER2_CUES,
} from './constants.ts';
import {aether, ctx, rt, showToast} from './state.ts';

export function slugFromPrompt(prompt) {
  const words = String(prompt || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((w) => w && !['a', 'an', 'the', 'of', 'with', 'in', 'on', 'and', 'to', 'for'].includes(w))
    .slice(0, 4);
  const slug = words.join('_').slice(0, 28).replace(/_+$/, '');
  return slug || 'prompt_scene';
}

export function studioAssetUrl(rel) {
  const base = document.baseURI || window.location.href;
  const u = new URL(base);
  if (!u.pathname.endsWith('/') && !/\.[^/]+$/.test(u.pathname)) {
    u.pathname += '/';
  }
  const clean = String(rel || '').replace(/^\/+/, '');
  const resolved = new URL(clean, u);
  if (resolved.origin !== u.origin) {
    throw new Error('Asset URL must remain same-origin');
  }
  return resolved.href;
}

export function slugifyFilename(raw, fallback) {
  const s = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return s || fallback;
}

export function triggerBlobDownload(url, filename, revoke) {
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  if (revoke) {
    setTimeout(() => {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Ignore.
      }
    }, 5000);
  }
}

export async function writeClipboardText(text) {
  if (aether() && aether().clipboard && typeof aether().clipboard.writeText === 'function') {
    await aether().clipboard.writeText(text);
    return;
  }
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    await navigator.clipboard.writeText(text);
    return;
  }
  throw new Error('Clipboard unavailable');
}

export function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  return (n / (1024 * 1024)).toFixed(2) + ' MB';
}

export function localIsoDate() {
  const d = new Date();
  return (
    d.getFullYear() +
    '-' +
    String(d.getMonth() + 1).padStart(2, '0') +
    '-' +
    String(d.getDate()).padStart(2, '0')
  );
}

export function classifyEditTier(prompt, selections, mode, hasSource) {
  const norm = String(mode || 'auto').toLowerCase();
  if (norm === 'fast' || norm === 'patch') return 'tier1';
  if (norm === 'full') return 'tier2';
  if (!hasSource) return 'tier1';
  const text = String(prompt || '').trim();
  if (!text) return 'tier2';
  const hasSel = Array.isArray(selections) && selections.length > 0;
  if (TIER2_CUES.test(text)) return 'tier2';
  if (hasSel && TIER1_REMOVE_CUES.test(text)) return 'tier1';
  if (hasSel && TIER1_REPLACE_CUES.test(text)) return 'tier1';
  if (TIER1_ADD_CUES.test(text) && text.length <= 200) return 'tier1';
  return 'tier2';
}

export function parsePatchJson(rawText) {
  let s = String(rawText || '').trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1].trim();
  const firstBrace = s.indexOf('{');
  const lastBrace = s.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    s = s.slice(firstBrace, lastBrace + 1);
  }
  const parsed = JSON.parse(s);
  if (!parsed || typeof parsed !== 'object') throw new Error('Patch response was not a JSON object');
  const op = String(parsed.op || '').trim().toLowerCase();
  if (op !== 'remove' && op !== 'append' && op !== 'replace') {
    throw new Error('Unsupported patch op: ' + op);
  }
  parsed.op = op;
  return parsed;
}

export function extractJsBlock(raw) {
  const s = String(raw || '').trim();
  const match = s.match(/```(?:js|javascript|mjs)?\s*([\s\S]*?)```/i);
  if (match) return match[1].trim();
  // Handle truncated responses (e.g. MAX_TOKENS) with an unclosed opening fence.
  const open = s.match(/^```(?:js|javascript|mjs)?\s*\r?\n([\s\S]*)$/i);
  return open ? open[1].trim() : s;
}

export function resolveAnthropicMaxTokens(model) {
  const m = String(model || '').toLowerCase();
  if (/^claude-3-(?:opus|sonnet|haiku)(?:[-@]|$)/.test(m)) return 4096;
  if (/^claude-3[.-]5/.test(m)) return 8192;
  return 12000;
}

export function isAbortError(err) {
  return Boolean(err && (err.name === 'AbortError' || /abort/i.test(String(err.message || ''))));
}

export function stripYamlFrontmatter(raw) {
  return String(raw || '').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n*/, '').trim();
}

export function guessMediaMime(name, fallback) {
  const low = String(name || '').toLowerCase();
  if (low.endsWith('.pdf')) return 'application/pdf';
  if (low.endsWith('.jpg') || low.endsWith('.jpeg')) return 'image/jpeg';
  if (low.endsWith('.webp')) return 'image/webp';
  if (low.endsWith('.gif')) return 'image/gif';
  if (low.endsWith('.png')) return 'image/png';
  return fallback || 'image/png';
}

export function dataUrlToBase64(dataUrl) {
  const s = String(dataUrl || '');
  const comma = s.indexOf(',');
  return comma >= 0 ? s.slice(comma + 1) : s;
}

export async function entryToBlob(entry) {
  if (entry && entry.file) return entry.file;
  const uri = String((entry && entry.uri) || '').trim();
  if (!uri) throw new Error('Missing file payload for ' + String((entry && entry.name) || 'file'));
  if (/^data:/i.test(uri)) {
    const m = uri.match(/^data:([^;,]+)(?:;[^;,]+)*;base64,([\s\S]+)$/i);
    if (!m) throw new Error('Unsupported data URI for ' + String(entry.name || 'file'));
    return base64ToBlob(m[2], m[1].trim());
  }
  const isBlob = /^blob:/i.test(uri);
  if (!isBlob) {
    let parsed;
    let baseOrigin = '';
    try {
      const base = document.baseURI || window.location.href;
      parsed = new URL(uri, base);
      baseOrigin = new URL(base).origin;
    } catch {
      throw new Error('Invalid file URL for ' + String(entry.name || 'file'));
    }
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.origin !== baseOrigin) {
      throw new Error('File URL must be same-origin or blob: for ' + String(entry.name || 'file'));
    }
  }
  const res = await fetch(uri, isBlob ? {cache: 'no-store'} : {cache: 'no-store', credentials: 'omit'});
  if (!res.ok) throw new Error('Failed to load ' + String(entry.name || 'file') + ' (HTTP ' + res.status + ')');
  return await res.blob();
}

export function revokeSceneBlobUrls() {
  const pinned = rt.collectPinnedNavBlobUrls();
  for (const u of ctx.activeSceneBlobUrls) {
    if (pinned.has(u)) continue;
    try {
      URL.revokeObjectURL(u);
    } catch {
      // Ignore.
    }
  }
  ctx.activeSceneBlobUrls = [];
}

export function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to read ' + (file && file.name ? file.name : 'file')));
    reader.readAsDataURL(file);
  });
}

export function revokeCreateMediaBlobUrls() {
  for (const e of ctx.createMediaEntries) {
    if (e && !e.file && typeof e.uri === 'string' && e.uri.startsWith('blob:')) {
      try { URL.revokeObjectURL(e.uri); } catch { /* ignore */ }
    }
  }
}

export function sanitizeSaveFilename(raw, fallback = 'scene.js') {
  const leaf = String(raw || '')
    .replace(/\\/g, '/')
    .split('/')
    .pop() || '';
  let cleaned = leaf
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/:/g, '_')
    .trim();
  let start = 0;
  while (start < cleaned.length && (cleaned[start] === '.' || /\s/.test(cleaned[start]))) {
    start += 1;
  }
  cleaned = cleaned.slice(start).trim();
  if (!cleaned || cleaned === '.' || cleaned === '..') return fallback;
  if (cleaned.length <= 128) return cleaned;
  const dot = cleaned.lastIndexOf('.');
  if (dot > 0 && cleaned.length - dot <= 16) {
    const ext = cleaned.slice(dot);
    return cleaned.slice(0, 128 - ext.length) + ext;
  }
  return cleaned.slice(0, 128);
}

export function sanitizeSaveMimeType(raw, fallback = 'text/javascript;charset=utf-8') {
  const trimmed = String(raw || '').trim();
  const base = trimmed.split(';')[0].trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/.test(base)) return fallback;
  const hasUtf8 = /;\s*charset\s*=\s*utf-8\s*$/i.test(trimmed);
  return hasUtf8 ? base + ';charset=utf-8' : base;
}

export function decodeLegacyB64Payload(raw, maxBytes) {
  const s = String(raw || '');
  if (!s) return {code: ''};
  if (s.length % 4 === 1 || !/^[A-Za-z0-9_-]+$/.test(s)) return {error: 'Invalid base64url link.'};
  if (Math.floor((s.length * 3) / 4) > maxBytes) return {error: 'Scene exceeds 128 KB.'};
  try {
    const pad = s.length % 4 === 0 ? '' : '='.repeat(4 - (s.length % 4));
    const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + pad);
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    return {code: new TextDecoder('utf-8', {fatal: true}).decode(bytes)};
  } catch {
    return {error: 'Invalid UTF-8 in shared link.'};
  }
}

export function downloadTextScript(code, filename, mimeType = 'text/javascript;charset=utf-8') {
  const blob = new Blob([String(code || '')], {type: mimeType || 'text/javascript;charset=utf-8'});
  triggerBlobDownload(URL.createObjectURL(blob), filename || 'scene.js', true);
  showToast('Downloaded ' + (filename || 'scene.js'));
}

export function loadBlobAsImage(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Could not decode image'));
    };
    img.src = url;
  });
}

export async function blobToMaxEdgeBase64(blob, maxEdge) {
  const img = await loadBlobAsImage(blob);
  const w = img.naturalWidth || img.width || 1;
  const h = img.naturalHeight || img.height || 1;
  const scale = Math.min(1, maxEdge / Math.max(w, h));
  const outW = Math.max(1, Math.round(w * scale));
  const outH = Math.max(1, Math.round(h * scale));
  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D unavailable');
  ctx.drawImage(img, 0, 0, outW, outH);
  const dataUrl = canvas.toDataURL('image/png');
  const comma = dataUrl.indexOf(',');
  return comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
}

export async function ensurePngBlob(blob) {
  if (blob && blob.type === 'image/png') return blob;
  const img = await loadBlobAsImage(blob);
  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth || img.width || 1;
  canvas.height = img.naturalHeight || img.height || 1;
  const ctx = canvas.getContext('2d');
  if (!ctx) return blob;
  ctx.drawImage(img, 0, 0);
  const png = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  return png || blob;
}

export function base64ToBlob(b64, mimeType) {
  const clean = String(b64 || '').replace(/^data:[^;]+;base64,/i, '').replace(/\s+/g, '');
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], {type: mimeType || 'image/png'});
}
