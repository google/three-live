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
 * Shared `#s=` / `#p=` / `?model=` share-link encoding, decoding, and
 * clipboard copy across Web, Android, and iOS.
 *
 * Uses `@aether/three-live`'s `threeLive.encodeSceneLink` /
 * `threeLive.decodeSceneLink` (`A7`) for `z:` raw-DEFLATE links, plus a
 * pure-JS strict UTF-8 base64url decoder for legacy `b:` links (no `atob` or
 * `TextDecoder`, matching Boa).
 */

import {currentUrlEnv} from './navigation.mjs';
import {
  asStr,
  batch,
  callHost,
  copyText,
  getFetch,
  isBridgeProjectActive,
  readArray,
  readBool,
  readStr,
  sctx,
  showToast,
  write,
} from './studio_store.mjs';
import {
  apiUrl,
  fitsUtf8Bytes,
  isShareableRemoteModelUrl,
  normalizeBaseUrl,
  utf8ByteLength,
} from './url_utils.mjs';

export const MAX_LINK_SCRIPT_BYTES = 128 * 1024;
export const MAX_LINK_PAYLOAD_CHARS = 64 * 1024;
export const PUBLIC_STUDIO_URL = 'https://google.github.io/three-live/studio/';

const INLINE_B64_MAX_CHARS = 4096;
const B64URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
let b64UrlTable = null;
let cachedTextDecoder = null;

function b64Lookup(code) {
  if (!b64UrlTable) {
    const tbl = new Int16Array(128).fill(-1);
    for (let i = 0; i < B64URL_ALPHABET.length; i++) {
      tbl[B64URL_ALPHABET.charCodeAt(i)] = i;
    }
    b64UrlTable = tbl;
  }
  return code < 128 ? b64UrlTable[code] : -1;
}

/**
 * Validates length and optional trailing `=` padding without regexes or
 * unbounded loops, returning the unpadded base64url body.
 */
function stripAndValidateB64UrlPadding(raw, maxBytes) {
  const input = asStr(raw, '');
  if (input.length === 0) return '';
  let eq = 0;
  while (eq < input.length && eq < 3 && input.charCodeAt(input.length - 1 - eq) === 61) {
    eq += 1;
  }
  if (eq > 2) throw new Error('Invalid base64url link.');
  if (eq > 0 && input.length % 4 !== 0) throw new Error('Invalid base64url link.');
  const bodyLen = input.length - eq;
  if (Math.floor((bodyLen * 3) / 4) > maxBytes) throw new Error('Scene exceeds 128 KB.');
  const s = eq > 0 ? input.slice(0, bodyLen) : input;
  if (eq > 0 && s.length === 0) throw new Error('Invalid base64url link.');
  if (s.length % 4 === 1) throw new Error('Invalid base64url link.');
  return s;
}

/**
 * Decodes a base64url string (with optional strict `=` padding) into strict UTF-8.
 * Uses native `atob` + `TextDecoder` on Web/Node, and a bounded pure-JS loop
 * (<= 4,096 chars / <= 3,072 bytes, safely under Boa's 10,000-iteration limit)
 * when `atob` is unavailable. Larger legacy `b:` links on Boa are routed through
 * `studio.host.openScene` `{op: 'decodeLegacyB64'}` by `decodeSceneLinkPayload`.
 */
export function decodeBase64UrlToUtf8(raw, maxBytes = MAX_LINK_SCRIPT_BYTES) {
  const s = stripAndValidateB64UrlPadding(raw, maxBytes);
  if (s.length === 0) return '';
  if (typeof atob === 'function' && typeof TextDecoder === 'function') {
    if (!/^[A-Za-z0-9_-]+$/.test(s)) throw new Error('Invalid base64url link.');
    const pad = s.length % 4 === 0 ? '' : '='.repeat(4 - (s.length % 4));
    let bin;
    try {
      bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + pad);
    } catch {
      throw new Error('Invalid base64url link.');
    }
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    if (!cachedTextDecoder) cachedTextDecoder = new TextDecoder('utf-8', {fatal: true});
    try {
      return cachedTextDecoder.decode(bytes);
    } catch {
      throw new Error('Invalid UTF-8 in shared link.');
    }
  }
  if (s.length > INLINE_B64_MAX_CHARS) {
    throw new Error('Legacy shared link exceeds inline decode limit.');
  }
  const estLen = Math.floor((s.length * 3) / 4);
  const bytes = new Uint8Array(estLen);
  let out = 0;
  for (let i = 0; i < s.length; i += 4) {
    const c0 = s.charCodeAt(i);
    const c1 = s.charCodeAt(i + 1);
    const c2 = i + 2 < s.length ? s.charCodeAt(i + 2) : -1;
    const c3 = i + 3 < s.length ? s.charCodeAt(i + 3) : -1;
    const v0 = b64Lookup(c0);
    const v1 = b64Lookup(c1);
    const v2 = c2 === -1 ? 0 : b64Lookup(c2);
    const v3 = c3 === -1 ? 0 : b64Lookup(c3);
    if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) {
      throw new Error('Invalid base64url link.');
    }
    const triple = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    bytes[out++] = (triple >> 16) & 0xff;
    if (c2 !== -1) bytes[out++] = (triple >> 8) & 0xff;
    if (c3 !== -1) bytes[out++] = triple & 0xff;
  }
  const chars = [];
  let i = 0;
  while (i < out) {
    const b0 = bytes[i++];
    if (b0 < 0x80) {
      chars.push(String.fromCharCode(b0));
    } else if (b0 >= 0xc2 && b0 <= 0xdf) {
      if (i >= out) throw new Error('Invalid UTF-8 in shared link.');
      const b1 = bytes[i++];
      if ((b1 & 0xc0) !== 0x80) throw new Error('Invalid UTF-8 in shared link.');
      chars.push(String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f)));
    } else if (b0 >= 0xe0 && b0 <= 0xef) {
      if (i + 1 >= out) throw new Error('Invalid UTF-8 in shared link.');
      const b1 = bytes[i++];
      const b2 = bytes[i++];
      if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80) {
        throw new Error('Invalid UTF-8 in shared link.');
      }
      const cp = ((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f);
      if (cp < 0x800 || (cp >= 0xd800 && cp <= 0xdfff)) {
        throw new Error('Invalid UTF-8 in shared link.');
      }
      chars.push(String.fromCharCode(cp));
    } else if (b0 >= 0xf0 && b0 <= 0xf4) {
      if (i + 2 >= out) throw new Error('Invalid UTF-8 in shared link.');
      const b1 = bytes[i++];
      const b2 = bytes[i++];
      const b3 = bytes[i++];
      if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80 || (b3 & 0xc0) !== 0x80) {
        throw new Error('Invalid UTF-8 in shared link.');
      }
      const cp = ((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f);
      if (cp < 0x10000 || cp > 0x10ffff) throw new Error('Invalid UTF-8 in shared link.');
      const off = cp - 0x10000;
      chars.push(String.fromCharCode(0xd800 | (off >> 10), 0xdc00 | (off & 0x3ff)));
    } else {
      throw new Error('Invalid UTF-8 in shared link.');
    }
  }
  return chars.join('');
}

export async function encodeSceneLinkPayload(code) {
  const src = asStr(code, '');
  if (!fitsUtf8Bytes(src, MAX_LINK_SCRIPT_BYTES)) {
    throw new Error('Scene exceeds 128 KB.');
  }
  const res = await callHost('threeLive.encodeSceneLink', {code: src});
  const payload = asStr(res && res.payload, '');
  if (!payload) {
    throw new Error('Could not encode scene link.');
  }
  if (payload.length > MAX_LINK_PAYLOAD_CHARS) {
    throw new Error('Compressed scene is too large for a URL link.');
  }
  return payload;
}

export async function decodeSceneLinkPayload(value) {
  const str = asStr(value, '');
  if (str.length > MAX_LINK_PAYLOAD_CHARS) {
    throw new Error('Shared link is too long.');
  }
  if (str.startsWith('z:')) {
    const res = await callHost('threeLive.decodeSceneLink', {payload: str});
    const code = res && typeof res.code === 'string' ? res.code : null;
    if (code === null) {
      throw new Error((res && res.error) || 'Could not decode shared scene link.');
    }
    const byteLen =
      typeof res.byteLength === 'number' && Number.isFinite(res.byteLength)
        ? res.byteLength
        : utf8ByteLength(code);
    if (byteLen > MAX_LINK_SCRIPT_BYTES) {
      throw new Error('Scene exceeds 128 KB.');
    }
    return code;
  }
  if (str.startsWith('b:')) {
    const raw = str.slice(2);
    const s = stripAndValidateB64UrlPadding(raw, MAX_LINK_SCRIPT_BYTES);
    if (s.length > INLINE_B64_MAX_CHARS && !(typeof atob === 'function' && typeof TextDecoder === 'function')) {
      const res = await callHost('studio.host.openScene', {op: 'decodeLegacyB64', payload: s});
      if (!res || typeof res.code !== 'string') {
        throw new Error((res && res.error) || 'Could not decode shared scene link.');
      }
      return res.code;
    }
    return decodeBase64UrlToUtf8(raw, MAX_LINK_SCRIPT_BYTES);
  }
  throw new Error('Unknown shared link format.');
}

export function canShareBridgeEntry(entryFile, sourceFiles) {
  const entry = asStr(entryFile, '').trim();
  if (!entry || !/\.m?js$/i.test(entry)) return false;
  const list = Array.isArray(sourceFiles) ? sourceFiles : [];
  const nonPatch = list.filter(
    (f) => asStr(f && f.path, '').replace(/\\/g, '/') !== 'src/patches.js',
  );
  return nonPatch.length <= 1;
}

export function shareBaseUrl() {
  if (sctx.platform === 'web') {
    const env = currentUrlEnv();
    if (env.origin && env.origin !== 'null') {
      return env.origin + (env.pathname || '/');
    }
  }
  return PUBLIC_STUDIO_URL;
}

export async function buildShareUrl(base) {
  const meta = await callHost('studio.host.openScene', {op: 'shareMeta'}).catch(() => null);
  const undoDepth = sctx.localPatchUndoDepth;
  const demoId = asStr(meta && meta.loadedDemoId, sctx.loadedDemoId);
  const activeDemo = readStr('activeDemoId', '');
  if (
    demoId &&
    activeDemo === demoId &&
    meta &&
    meta.isUnmodifiedDemo &&
    (undoDepth === 0 || !asStr(meta.activeDirectSource, '').trim())
  ) {
    return {url: base + '#p=' + encodeURIComponent(demoId), isDemo: undoDepth === 0, undoDepth};
  }
  if (meta && meta.sourceTooLarge) {
    throw new Error('Scene exceeds 128 KB.');
  }
  let code = asStr(meta && meta.activeDirectSource, '') || readStr('inlineCode', '');
  if (!code.trim() && isBridgeProjectActive()) {
    const entryFile = readStr('entryFile', '').trim();
    const sources = readArray('sourceFiles');
    if (canShareBridgeEntry(entryFile, sources)) {
      const fetchFn = getFetch();
      if (fetchFn) {
        const bridge = normalizeBaseUrl(readStr('bridgeUrl', sctx.defaultBridgeUrl));
        const relPath = entryFile.replace(/\\/g, '/').split('/').map(encodeURIComponent).join('/');
        try {
          const res = await fetchFn(apiUrl(bridge, '/files/' + relPath), {cache: 'no-store'});
          if (res && res.ok) code = await res.text();
        } catch {
          // No link without the source.
        }
      }
    }
  }
  if (!code.trim()) {
    const modelUrl = readStr('modelUrl', '').trim();
    if (!isShareableRemoteModelUrl(modelUrl)) return null;
    let url = base + '?model=' + encodeURIComponent(modelUrl);
    const cfgUrl = asStr(meta && meta.activeModelConfigUrl, sctx.activeModelConfigUrl);
    if (isShareableRemoteModelUrl(cfgUrl)) {
      url += '&config=' + encodeURIComponent(cfgUrl);
    }
    const recUrl = asStr(sctx.activeModelRecordingUrl, '').trim();
    if (isShareableRemoteModelUrl(recUrl)) {
      url += '&recording=' + encodeURIComponent(recUrl);
    }
    const activeVariant = readStr('activeVariantName', '').trim();
    if (activeVariant) {
      url += '&variant=' + encodeURIComponent(activeVariant);
    }
    const activeAnim = readStr('animationActiveName', '').trim();
    if (activeAnim && readBool('hasAnimationsPlugin', false)) {
      url += '&animation=' + encodeURIComponent(activeAnim);
    }
    return {url, isDemo: false, undoDepth};
  }
  const encoded = await encodeSceneLinkPayload(code);
  return {url: base + '#s=' + encoded, isDemo: false, undoDepth};
}

export async function shareLink() {
  let link = null;
  try {
    link = await buildShareUrl(shareBaseUrl());
  } catch (err) {
    showToast('Share link failed: ' + (err && err.message ? err.message : String(err)));
    return;
  }
  if (!link) {
    showToast(
      'Share link works for single-file .js scenes, demos, and https:// model URLs (export .glb to share local files)',
    );
    return;
  }
  const okToast = link.isDemo
    ? 'Copied demo link'
    : link.undoDepth > 0
      ? 'Copied share link (fast patches are not included)'
      : 'Copied share link';
  copyText(link.url, okToast, 'Could not write link to clipboard');
}

export async function openOnPhone(opts) {
  const forceOpen = Boolean(opts && opts.forceOpen);
  if (readBool('phoneQrOpen', false)) {
    if (forceOpen) return;
    write('phoneQrOpen', false);
    return;
  }
  const env = currentUrlEnv();
  const host = asStr(env && env.hostname, '');
  const base = /^(localhost|127\.|\[::1\]|::1|0\.0\.0\.0)/.test(host) ? PUBLIC_STUDIO_URL : shareBaseUrl();
  let qr = '';
  let note = '';
  try {
    const link = await buildShareUrl(base);
    if (!link) {
      note =
        'This model is a file on your computer, so a phone cannot open it from a link. Open the file in Studio on your phone instead.';
    } else {
      const enc = await callHost('studio.host.qr.encode', {text: link.url}).catch(() => null);
      if (enc && enc.unsupported) {
        note = 'Copy the link above to open this scene on another device.';
      } else {
        qr = asStr(enc && enc.dataUrl, '');
        note = qr
          ? 'Point your phone camera at the code to open this scene on your phone.'
          : 'This scene is too long for a QR code. Copy the link above and send it to your phone.';
        if (qr && (link.undoDepth > 0 || sctx.localPatchUndoDepth > 0)) {
          note += ' Fast patches are not included.';
        }
      }
    }
  } catch (err) {
    note = 'Could not make a link: ' + asStr(err && err.message, String(err));
  }
  batch(() => {
    write('phoneQr', qr);
    write('phoneQrNote', note);
    write('phoneQrOpen', true);
  });
}
