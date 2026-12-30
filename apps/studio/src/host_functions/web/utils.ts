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
  MAX_LINK_PAYLOAD_CHARS,
  MAX_LINK_SCRIPT_BYTES,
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

export function sceneAssetUrl(rel) {
  return studioAssetUrl('scenes/' + rel);
}

export function hasSceneHash() {
  return rt.parseStudioUrl().hasScene;
}

function fromBase64Url(text) {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) throw new Error('Invalid base64url link.');
  const b64 = text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4);
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

function toBase64Url(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, Math.min(i + 0x8000, bytes.length)));
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function decodeSceneParam(value) {
  const str = String(value || '');
  if (str.length > MAX_LINK_PAYLOAD_CHARS) throw new Error('Shared link is too long.');
  const kind = str.slice(0, 2);
  const raw = fromBase64Url(str.slice(2));
  let bytes = raw;
  if (kind === 'z:') {
    if (typeof DecompressionStream !== 'function') {
      throw new Error('This browser cannot decode compressed scene links.');
    }
    const reader = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      const {done, value: chunk} = await reader.read();
      if (done) break;
      total += chunk.length;
      if (total > MAX_LINK_SCRIPT_BYTES) {
        await reader.cancel();
        throw new Error('Scene exceeds 128 KB.');
      }
      chunks.push(chunk);
    }
    bytes = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
      bytes.set(c, offset);
      offset += c.length;
    }
  } else if (kind !== 'b:') {
    throw new Error('Unknown shared link format.');
  }
  if (bytes.length > MAX_LINK_SCRIPT_BYTES) throw new Error('Scene exceeds 128 KB.');
  return new TextDecoder('utf-8', {fatal: true}).decode(bytes);
}

export async function encodeSceneParam(code) {
  const bytes = new TextEncoder().encode(String(code || ''));
  if (bytes.length > MAX_LINK_SCRIPT_BYTES) throw new Error('Scene exceeds 128 KB.');
  let encoded;
  if (typeof CompressionStream === 'function') {
    const reader = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw')).getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      const {done, value: chunk} = await reader.read();
      if (done) break;
      total += chunk.length;
      chunks.push(chunk);
    }
    const out = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
      out.set(c, offset);
      offset += c.length;
    }
    encoded = 'z:' + toBase64Url(out);
  } else {
    encoded = 'b:' + toBase64Url(bytes);
  }
  if (encoded.length > MAX_LINK_PAYLOAD_CHARS) {
    throw new Error('Compressed scene is too large for a URL link.');
  }
  return encoded;
}

export function findDemo(key) {
  const k = String(key || '').trim();
  if (!k) return null;
  return ctx.demoCatalog.find((p) => p.id === k || (Array.isArray(p.aliases) && p.aliases.includes(k))) || null;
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

export function downloadTextScript(code, filename) {
  const blob = new Blob([String(code || '')], {type: 'text/javascript;charset=utf-8'});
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
