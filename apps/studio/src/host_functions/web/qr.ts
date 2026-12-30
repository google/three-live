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

import {isShareableRemoteModelUrl} from '../../lib/url_utils.mjs';
import {MAX_LINK_PAYLOAD_CHARS, PUBLIC_STUDIO_URL} from './constants.ts';
import {
  aether,
  apiUrl,
  ctx,
  isBridgeProjectActive,
  normalizeBaseUrl,
  read,
} from './state.ts';

/** Longest link that still scans easily from a laptop screen. */
const MAX_QR_URL_LENGTH = 1150;

const QR_ECC_PER_BLOCK = [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28];

const QR_BLOCKS = [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26];

/** Returns rows of booleans (`true` is dark), or `null` when `text` is too long. */
export function encodeQr(text, forcedMask = -1) {
  const data = new TextEncoder().encode(text);
  const rawModules = (v) => {
    let n = (16 * v + 128) * v + 64;
    if (v >= 2) {
      const a = Math.floor(v / 7) + 2;
      n -= (25 * a - 10) * a - 55;
      if (v >= 7) n -= 36;
    }
    return n;
  };
  const capacity = (v) => Math.floor(rawModules(v) / 8) - QR_ECC_PER_BLOCK[v] * QR_BLOCKS[v];
  const countBits = (v) => (v <= 9 ? 8 : 16);
  let version = 1;
  while (version < QR_BLOCKS.length && 4 + countBits(version) + data.length * 8 > capacity(version) * 8) version++;
  if (version >= QR_BLOCKS.length) return null;

  const bits = [];
  const push = (value, count) => {
    for (let i = count - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  push(4, 4);
  push(data.length, countBits(version));
  for (const b of data) push(b, 8);
  const totalBits = capacity(version) * 8;
  push(0, Math.min(4, totalBits - bits.length));
  push(0, (8 - (bits.length % 8)) % 8);
  for (let pad = 0xec; bits.length < totalBits; pad ^= 0xec ^ 0x11) push(pad, 8);
  const codewords = [];
  for (let i = 0; i < bits.length; i += 8) codewords.push(parseInt(bits.slice(i, i + 8).join(''), 2));

  // Reed-Solomon error correction for each block, then interleave the blocks.
  const mul = (x, y) => {
    let z = 0;
    for (let i = 7; i >= 0; i--) z = ((z << 1) ^ ((z >>> 7) * 0x11d)) ^ (((y >>> i) & 1) * x);
    return z;
  };
  const eccLength = QR_ECC_PER_BLOCK[version];
  const divisor = new Array(eccLength).fill(0);
  divisor[eccLength - 1] = 1;
  for (let i = 0, root = 1; i < eccLength; i++, root = mul(root, 2)) {
    for (let j = 0; j < eccLength; j++) divisor[j] = mul(divisor[j], root) ^ (divisor[j + 1] || 0);
  }
  const blockCount = QR_BLOCKS[version];
  const rawBytes = Math.floor(rawModules(version) / 8);
  const shortCount = blockCount - (rawBytes % blockCount);
  const shortLength = Math.floor(rawBytes / blockCount) - eccLength;
  const blocks = [];
  for (let i = 0, k = 0; i < blockCount; i++) {
    const length = shortLength + (i >= shortCount ? 1 : 0);
    const block = codewords.slice(k, k + length);
    k += length;
    const ecc = new Array(eccLength).fill(0);
    for (const b of block) {
      const factor = b ^ ecc.shift();
      ecc.push(0);
      for (let j = 0; j < eccLength; j++) ecc[j] ^= mul(divisor[j], factor);
    }
    blocks.push({block, ecc});
  }
  const stream = [];
  for (let i = 0; i <= shortLength; i++) for (const b of blocks) if (i < b.block.length) stream.push(b.block[i]);
  for (let i = 0; i < eccLength; i++) for (const b of blocks) stream.push(b.ecc[i]);

  const size = version * 4 + 17;
  const dark = Array.from({length: size}, () => new Array(size).fill(false));
  const fixed = Array.from({length: size}, () => new Array(size).fill(false));
  const set = (x, y, on) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    dark[y][x] = Boolean(on);
    fixed[y][x] = true;
  };
  const drawFormat = (mask) => {
    let rem = mask;
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    const f = ((mask << 10) | rem) ^ 0x5412;
    const at = (i) => (f >>> i) & 1;
    for (let i = 0; i <= 5; i++) set(8, i, at(i));
    set(8, 7, at(6));
    set(8, 8, at(7));
    set(7, 8, at(8));
    for (let i = 9; i < 15; i++) set(14 - i, 8, at(i));
    for (let i = 0; i < 8; i++) set(size - 1 - i, 8, at(i));
    for (let i = 8; i < 15; i++) set(8, size - 15 + i, at(i));
    set(8, size - 8, 1);
  };
  for (let i = 0; i < size; i++) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const d = Math.max(Math.abs(dx), Math.abs(dy));
        set(cx + dx, cy + dy, d !== 2 && d !== 4);
      }
    }
  }
  if (version > 1) {
    const n = Math.floor(version / 7) + 2;
    const step = Math.floor((version * 8 + n * 3 + 5) / (n * 4 - 4)) * 2;
    const centers = [6];
    for (let i = n - 1; i >= 1; i--) centers[i] = size - 7 - (n - 1 - i) * step;
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        if ((i === 0 && j === 0) || (i === 0 && j === n - 1) || (i === n - 1 && j === 0)) continue;
        for (let dy = -2; dy <= 2; dy++) {
          for (let dx = -2; dx <= 2; dx++) {
            set(centers[i] + dx, centers[j] + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
          }
        }
      }
    }
  }
  drawFormat(0);
  if (version >= 7) {
    let rem = version;
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    const v = (version << 12) | rem;
    for (let i = 0; i < 18; i++) {
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      set(a, b, (v >>> i) & 1);
      set(b, a, (v >>> i) & 1);
    }
  }
  let next = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const y = ((right + 1) & 2) === 0 ? size - 1 - vert : vert;
        if (!fixed[y][x] && next < stream.length * 8) {
          dark[y][x] = Boolean((stream[next >>> 3] >>> (7 - (next & 7))) & 1);
          next++;
        }
      }
    }
  }
  const masks = [
    (x, y) => (x + y) % 2 === 0,
    (x, y) => y % 2 === 0,
    (x) => x % 3 === 0,
    (x, y) => (x + y) % 3 === 0,
    (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
    (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
    (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
    (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
  ];
  const applyMask = (m) => {
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) if (!fixed[y][x] && masks[m](x, y)) dark[y][x] = !dark[y][x];
    }
  };
  // Any mask is valid. Prefer the one with the fewest long runs and solid 2x2 blocks.
  const penalty = () => {
    let score = 0;
    for (const at of [(a, b) => dark[a][b], (a, b) => dark[b][a]]) {
      for (let a = 0; a < size; a++) {
        for (let b = 1, run = 1; b < size; b++) {
          run = at(a, b) === at(a, b - 1) ? run + 1 : 1;
          if (run === 5) score += 3;
          else if (run > 5) score++;
        }
      }
    }
    for (let y = 1; y < size; y++) {
      for (let x = 1; x < size; x++) {
        const c = dark[y][x];
        if (c === dark[y - 1][x] && c === dark[y][x - 1] && c === dark[y - 1][x - 1]) score += 3;
      }
    }
    return score;
  };
  let best = forcedMask;
  for (let m = 0, low = Infinity; forcedMask < 0 && m < 8; m++) {
    applyMask(m);
    drawFormat(m);
    const score = penalty();
    applyMask(m);
    if (score < low) {
      low = score;
      best = m;
    }
  }
  applyMask(best);
  drawFormat(best);
  return dark;
}

export function qrDataUrl(text) {
  const rows = text.length <= MAX_QR_URL_LENGTH ? encodeQr(text) : null;
  if (!rows) return '';
  const cell = 6;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = (rows.length + 8) * cell;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#000';
  rows.forEach((row, y) => row.forEach((on, x) => {
    if (on) ctx.fillRect((x + 4) * cell, (y + 4) * cell, cell, cell);
  }));
  return canvas.toDataURL('image/png');
}

/** A Studio link to `base` that opens the current scene, or `null` when it only exists here. */
export async function buildShareUrl(base) {
  if (
    ctx.loadedDemoId &&
    String(read('activeDemoId', '')) === ctx.loadedDemoId &&
    ctx.activeDirectSource === ctx.loadedDemoSource &&
    ctx.localPatchUndoDepth === 0
  ) {
    return {url: base + '#p=' + encodeURIComponent(ctx.loadedDemoId), isDemo: true};
  }
  let code = ctx.activeDirectSource || String(read('inlineCode', ''));
  if (!code.trim() && isBridgeProjectActive()) {
    const entryFile = String(read('entryFile', '')).trim();
    const sources = Array.isArray(read('sourceFiles', [])) ? read('sourceFiles', []) : [];
    const nonPatchSources = sources.filter(
      (f) => String((f && f.path) || '').replace(/\\/g, '/') !== 'src/patches.js',
    );
    if (entryFile && /\.m?js$/i.test(entryFile) && nonPatchSources.length <= 1) {
      const bridge = normalizeBaseUrl(read('bridgeUrl', ''));
      const relPath = entryFile.replace(/\\/g, '/').split('/').map(encodeURIComponent).join('/');
      try {
        const res = await fetch(apiUrl(bridge, '/files/' + relPath), {cache: 'no-store'});
        if (res.ok) code = await res.text();
      } catch {
        // No link without the source.
      }
    }
  }
  if (!code.trim()) {
    const modelUrl = String(read('modelUrl', '')).trim();
    if (!isShareableRemoteModelUrl(modelUrl)) return null;
    let url = base + '?model=' + encodeURIComponent(modelUrl);
    if (isShareableRemoteModelUrl(ctx.activeModelConfigUrl)) {
      url += '&config=' + encodeURIComponent(ctx.activeModelConfigUrl);
    }
    return {url, isDemo: false};
  }
  const ae = aether();
  if (!ae || typeof ae.host !== 'function') throw new Error('Scene link encoder unavailable.');
  const enc = await ae.host('threeLive.encodeSceneLink', {code});
  const payload = enc && typeof enc.payload === 'string' ? enc.payload : '';
  if (!payload) throw new Error('Could not encode scene link.');
  if (payload.length > MAX_LINK_PAYLOAD_CHARS) {
    throw new Error('Compressed scene is too large for a URL link.');
  }
  return {url: base + '#s=' + payload, isDemo: false};
}

/** Whether this browser can start a live AR session, which runs scripts and physics. */
export async function browserHasLiveAr() {
  try {
    return Boolean(await navigator.xr.isSessionSupported('immersive-ar'));
  } catch {
    return false;
  }
}

export function shareBaseUrl() {
  const origin = window.location && window.location.origin;
  return origin && origin !== 'null' ? origin + window.location.pathname : PUBLIC_STUDIO_URL;
}
