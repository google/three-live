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

import {ctx, rt, showToast} from './state.ts';

export function studioAssetUrl(rel) {
  const base = document.baseURI || window.location.href;
  const u = new URL(base);
  if (!u.pathname.endsWith('/') && !/\.[^/]+$/.test(u.pathname)) u.pathname += '/';
  const clean = String(rel || '').replace(/^\/+/, '');
  const resolved = new URL(clean, u);
  if (resolved.origin !== u.origin) throw new Error('Asset URL must remain same-origin');
  return resolved.href;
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
      try { URL.revokeObjectURL(url); } catch { /* ignore */ }
    }, 5000);
  }
}

export function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  return (n / (1024 * 1024)).toFixed(2) + ' MB';
}

export function revokeSceneBlobUrls() {
  const pinned = rt.collectPinnedNavBlobUrls();
  for (const u of ctx.activeSceneBlobUrls) {
    if (pinned.has(u)) continue;
    try { URL.revokeObjectURL(u); } catch { /* ignore */ }
  }
  ctx.activeSceneBlobUrls = [];
}

export function sanitizeSaveFilename(raw, fallback = 'scene.js') {
  const leaf = String(raw || '').replace(/\\/g, '/').split('/').pop() || '';
  let cleaned = leaf.replace(/[\x00-\x1f\x7f]/g, '').replace(/:/g, '_').trim();
  let start = 0;
  while (start < cleaned.length && (cleaned[start] === '.' || /\s/.test(cleaned[start]))) start += 1;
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
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Could not decode image')); };
    img.src = url;
  });
}

export async function cropBlobToAspect(blob, targetAspect, maxEdge) {
  if (!blob || !(targetAspect > 0) || typeof document === 'undefined' || typeof document.createElement !== 'function') {
    return blob;
  }
  const img = await loadBlobAsImage(blob);
  const sw = Math.max(1, img.naturalWidth || img.width || 1);
  const sh = Math.max(1, img.naturalHeight || img.height || 1);
  const srcAspect = sw / sh;
  if (Math.abs(srcAspect - targetAspect) < 0.005) return blob;
  let cw = sw;
  let ch = sh;
  if (srcAspect > targetAspect) cw = Math.max(1, Math.min(sw, Math.round(sh * targetAspect)));
  else ch = Math.max(1, Math.min(sh, Math.round(sw / targetAspect)));
  if (cw > 2 && cw % 2 === 1) cw -= 1;
  if (ch > 2 && ch % 2 === 1) ch -= 1;
  const sx = Math.max(0, Math.floor((sw - cw) / 2));
  const sy = Math.max(0, Math.floor((sh - ch) / 2));
  let dw = cw;
  let dh = ch;
  if (maxEdge > 0 && Math.max(dw, dh) > maxEdge) {
    const k = maxEdge / Math.max(dw, dh);
    dw = Math.max(2, Math.round((dw * k) / 2) * 2);
    dh = Math.max(2, Math.round((dh * k) / 2) * 2);
  }
  const canvas = document.createElement('canvas');
  try {
    canvas.width = dw;
    canvas.height = dh;
    const ctx2d = canvas.getContext('2d');
    if (!ctx2d) return blob;
    ctx2d.drawImage(img, sx, sy, cw, ch, 0, 0, dw, dh);
    const out = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    return out || blob;
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

export async function ensurePngBlob(blob) {
  if (blob && blob.type === 'image/png') return blob;
  const img = await loadBlobAsImage(blob);
  const canvas = document.createElement('canvas');
  try {
    canvas.width = img.naturalWidth || img.width || 1;
    canvas.height = img.naturalHeight || img.height || 1;
    const ctx2d = canvas.getContext('2d');
    if (!ctx2d) return blob;
    ctx2d.drawImage(img, 0, 0);
    const png = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    return png || blob;
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

export function base64ToBlob(b64, mimeType) {
  const clean = String(b64 || '').replace(/^data:[^;]+;base64,/i, '').replace(/\s+/g, '');
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], {type: mimeType || 'image/png'});
}
