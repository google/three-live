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
 * Pure-JS URL, query-string, and UTF-8 helpers with zero dependency on
 * `URL`, `URLSearchParams`, `TextEncoder`, or `TextDecoder` (not provided in
 * AetherUX's Boa runtime).
 */

const ABS_URL_RE = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/([^/?#]*)([^?#]*)(\?[^#]*)?(#.*)?$/;
const SCHEME_PREFIX_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

let cachedTextEncoder = null;

function utf8ChunkFallback(chunk) {
  let n = 0;
  for (let i = 0; i < chunk.length; i++) {
    const c = chunk.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < chunk.length) {
      const c2 = chunk.charCodeAt(i + 1);
      if (c2 >= 0xdc00 && c2 <= 0xdfff) {
        n += 4;
        i += 1;
      } else {
        n += 3;
      }
    } else {
      n += 3;
    }
  }
  return n;
}

/**
 * Exact UTF-8 byte length (counting unpaired surrogates as 3 bytes / U+FFFD,
 * matching `TextEncoder` and `Buffer.byteLength`).
 *
 * Uses `TextEncoder` when available. In Boa (where `TextEncoder` is absent and
 * any single loop is capped at 10,000 iterations), processes 8,192-char chunks
 * via native `encodeURIComponent` + `split('%')` (<= 32 iterations for 256 KB,
 * zero regexes), stepping back 1 code unit when a chunk ends on a high surrogate.
 */
export function utf8ByteLength(str) {
  const s = str == null ? '' : String(str);
  if (s.length === 0) return 0;
  if (typeof TextEncoder === 'function') {
    if (!cachedTextEncoder) cachedTextEncoder = new TextEncoder();
    return cachedTextEncoder.encode(s).byteLength;
  }
  const CHUNK = 8192;
  let total = 0;
  let i = 0;
  while (i < s.length) {
    let end = Math.min(i + CHUNK, s.length);
    if (end < s.length) {
      const last = s.charCodeAt(end - 1);
      if (last >= 0xd800 && last <= 0xdbff) end -= 1;
    }
    const chunk = s.slice(i, end);
    try {
      const enc = encodeURIComponent(chunk);
      const pct = enc.split('%').length - 1;
      total += enc.length - 2 * pct;
    } catch {
      // Unpaired surrogate inside this <= 8,192-char chunk; inner loop is < 10k.
      total += utf8ChunkFallback(chunk);
    }
    i = end;
  }
  return total;
}

/**
 * Fast-path UTF-8 byte cap check using universal UTF-16 bounds
 * (`s.length <= utf8ByteLength(s) <= s.length * 3`) before computing exact size.
 */
export function fitsUtf8Bytes(str, maxBytes) {
  const s = str == null ? '' : String(str);
  if (s.length * 3 <= maxBytes) return true;
  if (s.length > maxBytes) return false;
  return utf8ByteLength(s) <= maxBytes;
}

export const MAX_HOST_WIRE_BYTES = 240_000;

/**
 * Checks whether the JSON-serialized UTF-8 representation of `value` fits
 * within `maxBytes` (default `240_000`, below AetherUX's `262_144`-byte
 * `Aether.host` wire cap).
 */
export function fitsHostJson(value, maxBytes = MAX_HOST_WIRE_BYTES) {
  try {
    return fitsUtf8Bytes(JSON.stringify(value), maxBytes);
  } catch {
    return false;
  }
}

export function safeDecodeComponent(raw) {
  const s = raw == null ? '' : String(raw);
  try {
    return decodeURIComponent(s.replace(/\+/g, ' '));
  } catch {
    return s;
  }
}

export function safeDecodePathSegment(raw) {
  const s = raw == null ? '' : String(raw);
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/**
 * Parses a query or hash parameter string (with optional leading `?` or `#`)
 * into an array of `[key, value]` pairs preserving order.
 */
export function parseQueryPairs(raw) {
  const s = String(raw == null ? '' : raw).replace(/^[?#]/, '');
  if (!s) return [];
  const out = [];
  const parts = s.split('&');
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (!part) continue;
    const eq = part.indexOf('=');
    if (eq < 0) {
      out.push([safeDecodeComponent(part), '']);
    } else {
      out.push([safeDecodeComponent(part.slice(0, eq)), safeDecodeComponent(part.slice(eq + 1))]);
    }
  }
  return out;
}

/** Returns the first value matching `key` (or `null`), matching `URLSearchParams.get`. */
export function getQueryParam(raw, key) {
  const pairs = parseQueryPairs(raw);
  for (let i = 0; i < pairs.length; i++) {
    if (pairs[i][0] === key) return pairs[i][1];
  }
  return null;
}

/** Serializes `[key, value]` pairs into `a=1&b=2` without a leading `?`/`#`. */
export function serializeQueryPairs(pairs) {
  if (!Array.isArray(pairs) || pairs.length === 0) return '';
  const parts = [];
  for (let i = 0; i < pairs.length; i++) {
    const k = pairs[i][0];
    const v = pairs[i][1];
    parts.push(encodeURIComponent(String(k)) + '=' + encodeURIComponent(String(v == null ? '' : v)));
  }
  return parts.join('&');
}

function normalizeDotSegments(pathname) {
  const leading = pathname.startsWith('/');
  const trailing = pathname.endsWith('/') && pathname.length > 1;
  const parts = pathname.split('/');
  const stack = [];
  for (let i = 0; i < parts.length; i++) {
    const seg = parts[i];
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (stack.length > 0) stack.pop();
    } else {
      stack.push(seg);
    }
  }
  let res = (leading ? '/' : '') + stack.join('/');
  if (trailing && res !== '/') res += '/';
  return res || '/';
}

function parseAuthority(authority, protocol) {
  // Reject whitespace, backslashes, angle brackets, control chars, non-ASCII
  // (e.g. Kelvin sign `\u212a` before `.toLowerCase()`), and `@`/userinfo on
  // the full authority before splitting so parser differentials cannot bypass
  // scheme/host checks.
  if (!authority || /[\s\\<>@\x00-\x1f\x7f]|[^\x21-\x7e]/.test(authority)) return null;
  let hostname = '';
  let port = '';
  if (authority.startsWith('[')) {
    const end = authority.indexOf(']');
    if (end <= 1) return null;
    hostname = authority.slice(0, end + 1).toLowerCase();
    const rest = authority.slice(end + 1);
    if (rest) {
      if (!rest.startsWith(':')) return null;
      port = rest.slice(1);
      if (!port) return null;
    }
  } else {
    const colon = authority.lastIndexOf(':');
    if (colon >= 0) {
      hostname = authority.slice(0, colon).toLowerCase();
      port = authority.slice(colon + 1);
      if (!port) return null;
    } else {
      hostname = authority.toLowerCase();
    }
    if (hostname.includes(':')) return null;
  }
  if (!hostname) return null;
  if (port) {
    if (!/^\d{1,5}$/.test(port)) return null;
    const portNum = Number(port);
    if (portNum < 1 || portNum > 65535) return null;
    port = String(portNum);
  }
  const defaultPort = protocol === 'http:' ? '80' : protocol === 'https:' ? '443' : '';
  const normPort = port === defaultPort ? '' : port;
  const host = normPort ? hostname + ':' + normPort : hostname;
  return {hostname, port: normPort, host};
}

/**
 * Parses an `http:` or `https:` URL (optionally resolving relative to `baseUrl`).
 * Returns `null` on invalid URLs or unsupported schemes (e.g. `blob:`, `data:`,
 * `javascript:`, `file:`).
 */
export function parseHttpUrl(raw, baseUrl) {
  const rawStr = String(raw == null ? '' : raw);
  // Reject control characters before trimming so leading/trailing tabs/newlines fail.
  if (/[\x00-\x1f\x7f]/.test(rawStr)) return null;
  const s = rawStr.trim();
  if (!s) return null;

  let m = ABS_URL_RE.exec(s);
  if (m) {
    const protocol = m[1].toLowerCase() + ':';
    if (protocol !== 'http:' && protocol !== 'https:') return null;
    const auth = parseAuthority(m[2], protocol);
    if (!auth) return null;
    const pathname = normalizeDotSegments(m[3] || '/');
    const search = m[4] || '';
    const hash = m[5] || '';
    const origin = protocol + '//' + auth.host;
    return {
      protocol,
      hostname: auth.hostname,
      port: auth.port,
      host: auth.host,
      origin,
      pathname,
      search,
      hash,
      href: origin + pathname + search + hash,
    };
  }

  if (SCHEME_PREFIX_RE.test(s) || baseUrl === undefined || baseUrl === null || baseUrl === '') {
    return null;
  }
  const base = typeof baseUrl === 'string' ? parseHttpUrl(baseUrl) : baseUrl;
  if (!base) return null;

  if (s.startsWith('//')) {
    return parseHttpUrl(base.protocol + s);
  }
  let rest = s;
  let hash = '';
  const hashIdx = rest.indexOf('#');
  if (hashIdx >= 0) {
    hash = rest.slice(hashIdx);
    rest = rest.slice(0, hashIdx);
  }
  let search = '';
  const qIdx = rest.indexOf('?');
  if (qIdx >= 0) {
    search = rest.slice(qIdx);
    rest = rest.slice(0, qIdx);
  }
  let pathname;
  if (!rest) {
    pathname = base.pathname;
    if (!search && hash) search = base.search;
  } else if (rest.startsWith('/')) {
    pathname = normalizeDotSegments(rest);
  } else {
    const slash = base.pathname.lastIndexOf('/');
    const dir = slash >= 0 ? base.pathname.slice(0, slash + 1) : '/';
    pathname = normalizeDotSegments(dir + rest);
  }
  return {
    protocol: base.protocol,
    hostname: base.hostname,
    port: base.port,
    host: base.host,
    origin: base.origin,
    pathname,
    search,
    hash,
    href: base.origin + pathname + search + hash,
  };
}

export function normalizeBaseUrl(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return '';
  return s.replace(/\/+$/, '');
}

export function apiUrl(base, endpoint) {
  if (!endpoint) return '';
  const ep = String(endpoint);
  if (/^https?:\/\//i.test(ep)) return ep;
  const b = normalizeBaseUrl(base);
  const p = ep.startsWith('/') ? ep : '/' + ep;
  return b ? b + p : p;
}

export function isStrictLoopbackHost(raw) {
  const h = String(raw == null ? '' : raw).trim().toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]';
}

export function isLoopbackUrl(raw) {
  const u = typeof raw === 'object' && raw && raw.hostname ? raw : parseHttpUrl(raw);
  if (!u) return false;
  const h = u.hostname.toLowerCase();
  return isStrictLoopbackHost(h) || h.endsWith('.localhost');
}

export function isAllowedDirectEndpoint(raw) {
  const rawStr = String(raw == null ? '' : raw);
  if (/[\x00-\x1f\x7f\\]/.test(rawStr)) return false;
  const s = rawStr.trim();
  if (!s) return false;
  const u = parseHttpUrl(s);
  if (!u) return false;
  if (u.protocol === 'https:') return true;
  return u.protocol === 'http:' && isStrictLoopbackHost(u.hostname);
}

export function isShareableRemoteModelUrl(raw) {
  const u = parseHttpUrl(raw);
  return Boolean(u && u.protocol === 'https:' && !isLoopbackUrl(u));
}

/**
 * Validates and canonicalizes a `?bridge=` query parameter, returning the
 * normalized URL (without trailing slashes) or `''` if disallowed/invalid.
 */
export function normalizeAllowedBridgeParam(raw, env) {
  const rawStr = String(raw == null ? '' : raw);
  if (/[\x00-\x1f\x7f]/.test(rawStr)) return '';
  const s = rawStr.trim();
  if (!s) return '';
  const base = (env && env.href) || 'http://127.0.0.1/';
  const origin = (env && env.origin) || '';
  const u = parseHttpUrl(s, base);
  if (!u) return '';
  const allowed =
    u.protocol === 'https:' ||
    (u.protocol === 'http:' &&
      (isLoopbackUrl(u) || (Boolean(origin) && origin !== 'null' && u.origin === origin)));
  if (!allowed) return '';
  if (u.pathname === '/' && !u.search && !u.hash) return u.origin;
  return normalizeBaseUrl(u.href);
}

export function isAllowedBridgeParam(raw, env) {
  return Boolean(normalizeAllowedBridgeParam(raw, env));
}

export function resolveModelParamUrl(raw, opts, env) {
  const allowExternalJs = Boolean(opts && opts.allowExternalJs);
  const s = String(raw == null ? '' : raw).trim();
  if (!s) throw new Error('Model URL is empty');
  const base = (env && env.href) || '';
  const origin = (env && env.origin) || '';
  const u = parseHttpUrl(s, base || undefined);
  if (!u) {
    throw new Error('Model URL must use https://, http://localhost, or a same-origin path');
  }
  const sameOrigin = Boolean(origin) && origin !== 'null' && u.origin === origin;
  if (u.protocol === 'http:' && !sameOrigin && !isLoopbackUrl(u)) {
    throw new Error('Model URL must use https://, http://localhost, or a same-origin path');
  }
  const lowerPath = u.pathname.toLowerCase();
  const segs = u.pathname.split('/').filter(Boolean);
  const seg = segs.length > 0 ? segs[segs.length - 1] : 'model.glb';
  const name = safeDecodePathSegment(seg);
  if (lowerPath.endsWith('.glb') || lowerPath.endsWith('.gltf')) {
    return {url: u.href, kind: 'glb', name, isSameOrigin: sameOrigin, ext: lowerPath.endsWith('.gltf') ? 'gltf' : 'glb'};
  }
  if (lowerPath.endsWith('.js') || lowerPath.endsWith('.mjs')) {
    if (!sameOrigin && !allowExternalJs) {
      throw new Error('External .js URLs are not allowed; use .glb/.gltf or same-origin .js');
    }
    return {url: u.href, kind: 'js', name, isSameOrigin: sameOrigin, ext: lowerPath.endsWith('.mjs') ? 'mjs' : 'js'};
  }
  throw new Error('Unsupported model URL (expected .glb, .gltf, or .js)');
}

export function resolveConfigParamUrl(raw, env) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) throw new Error('Config URL is empty');
  const base = (env && env.href) || '';
  const origin = (env && env.origin) || '';
  const u = parseHttpUrl(s, base || undefined);
  if (!u) {
    throw new Error('Config URL must use https://, http://localhost, or a same-origin path');
  }
  const sameOrigin = Boolean(origin) && origin !== 'null' && u.origin === origin;
  if (u.protocol === 'http:' && !sameOrigin && !isLoopbackUrl(u)) {
    throw new Error('Config URL must use https://, http://localhost, or a same-origin path');
  }
  if (!u.pathname.toLowerCase().endsWith('.json')) {
    throw new Error('Unsupported config URL (expected .json)');
  }
  return u.href;
}

export function resolveRecordingParamUrl(raw, env) {
  const rawStr = String(raw == null ? '' : raw);
  if (/[\x00-\x1f\x7f\\]|[^\x20-\x7e]/.test(rawStr)) {
    throw new Error('Recording URL contains disallowed characters');
  }
  const s = rawStr.trim();
  if (!s) throw new Error('Recording URL is empty');
  if (/\s/.test(s)) {
    throw new Error('Recording URL must not contain whitespace');
  }
  const base = (env && env.href) || '';
  const origin = (env && env.origin) || '';
  const u = parseHttpUrl(s, base || undefined);
  if (!u) {
    throw new Error('Recording URL must use https://, http://localhost, or a same-origin path');
  }
  const sameOrigin = Boolean(origin) && origin !== 'null' && u.origin === origin;
  if (u.protocol === 'http:' && !sameOrigin && !isStrictLoopbackHost(u.hostname)) {
    throw new Error('Recording URL must use https://, http://localhost, or a same-origin path');
  }
  const lowerPath = u.pathname.toLowerCase();
  if (!lowerPath.endsWith('.tlrec')) {
    throw new Error('Unsupported recording URL (expected .tlrec)');
  }
  const segs = u.pathname.split('/').filter(Boolean);
  const seg = segs.length > 0 ? segs[segs.length - 1] : 'recording.tlrec';
  return {url: u.href, name: safeDecodePathSegment(seg), isSameOrigin: sameOrigin};
}

export function resolveStudioAssetUrl(rel, baseHref) {
  const base = parseHttpUrl(baseHref);
  if (!base) throw new Error('Asset base URL is unavailable');
  let pathname = base.pathname;
  if (!pathname.endsWith('/') && !/\.[^/]+$/.test(pathname)) {
    pathname += '/';
  }
  const normBase = {...base, pathname, search: '', hash: '', href: base.origin + pathname};
  const clean = String(rel == null ? '' : rel).replace(/^\/+/, '');
  const resolved = parseHttpUrl(clean, normBase);
  if (!resolved || resolved.origin !== base.origin) {
    throw new Error('Asset URL must remain same-origin');
  }
  return resolved.href;
}
