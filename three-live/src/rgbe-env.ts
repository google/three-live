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
 * @fileoverview Compact, tree-shakeable Radiance `.hdr` (RGBE) environment &
 * skybox decoder for `ThreeJsView`.
 *
 * Uses named imports from `three` only (`DataTexture`, `HalfFloatType`, etc.)
 * without pulling in `DataTextureLoader` / `FileLoader` / `DataUtils`.
 */

import {
  DataTexture,
  EquirectangularReflectionMapping,
  HalfFloatType,
  LinearFilter,
  LinearSRGBColorSpace,
  RGBAFormat,
} from 'three';

const HALF_ONE = 0x3c00;
const HALF_MAX = 0x7bff;
const _f32 = new Float32Array(1);
const _u32 = new Uint32Array(_f32.buffer);

/** Converts a non-negative linear radiance float to IEEE-754 binary16. */
export function floatToHalf(val: number): number {
  if (!Number.isFinite(val) || val <= 0) return 0;
  if (val >= 65504) return HALF_MAX;
  _f32[0] = val;
  const x = _u32[0];
  const exp = ((x >> 23) & 0xff) - 112;
  const mant = x & 0x7fffff;
  if (exp <= 0) {
    if (exp < -10) return 0;
    const m = (mant | 0x800000) >> (1 - exp);
    return (m + 0x1000) >> 13;
  }
  if (exp >= 31) return HALF_MAX;
  return Math.min(HALF_MAX, (exp << 10) + ((mant + 0x1000) >> 13));
}

/** Returns `true` when `src` URL/data-URI indicates a Radiance `.hdr` file. */
export function isHdrUrl(src: string): boolean {
  const trimmed = String(src ?? '').trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('data:')) {
    const comma = lower.indexOf(',');
    const header = comma >= 0 ? lower.slice(5, comma) : lower.slice(5);
    return (
      header.includes('image/vnd.radiance') ||
      header.includes('image/x-hdr') ||
      header.includes('image/hdr')
    );
  }
  const pathPart = lower.split(/[?#]/)[0];
  return pathPart.endsWith('.hdr');
}

/** Sniffs leading ASCII Radiance RGBE magic bytes (`#?RADIANCE` or `#?RGBE`). */
export function isRGBEBuffer(buffer: ArrayBuffer | Uint8Array): boolean {
  const bytes =
    buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (bytes.byteLength < 6 || bytes[0] !== 0x23 || bytes[1] !== 0x3f) {
    return false;
  }
  let head = '';
  const maxLen = Math.min(bytes.byteLength, 16);
  for (let i = 0; i < maxLen; i++) {
    head += String.fromCharCode(bytes[i]);
  }
  return head.startsWith('#?RADIANCE') || head.startsWith('#?RGBE');
}

/** Decodes a `data:` URI (base64 or percent-encoded) to an `ArrayBuffer`. */
export function decodeDataUriToBuffer(dataUri: string): ArrayBuffer | null {
  const comma = dataUri.indexOf(',');
  if (comma < 0) return null;
  const meta = dataUri.slice(5, comma).toLowerCase();
  const payload = dataUri.slice(comma + 1);
  try {
    if (meta.includes(';base64')) {
      const clean = payload.replace(/\s+/g, '');
      if (typeof atob === 'function') {
        const bin = atob(clean);
        const out = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
        return out.buffer;
      }
      if (typeof Buffer !== 'undefined') {
        const b = Buffer.from(clean, 'base64');
        return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
      }
      return null;
    }
    const decoded = decodeURIComponent(payload);
    const out = new Uint8Array(decoded.length);
    for (let i = 0; i < decoded.length; i++) {
      out[i] = decoded.charCodeAt(i) & 0xff;
    }
    return out.buffer;
  } catch {
    return null;
  }
}

/**
 * Parses a raw Radiance RGBE `.hdr` buffer (both new-style RLE and uncompressed
 * scanlines) into an equirectangular linear `HalfFloatType` `DataTexture` ready
 * for `PMREMGenerator.fromEquirectangular` or `scene.background`.
 */
export function parseRGBEBuffer(buffer: ArrayBuffer): DataTexture {
  const bytes = new Uint8Array(buffer);
  const len = bytes.byteLength;
  let pos = 0;

  const readLine = (): string | null => {
    if (pos >= len) return null;
    const start = pos;
    while (pos < len && bytes[pos] !== 0x0a) pos++;
    let end = pos;
    if (end > start && bytes[end - 1] === 0x0d) end--;
    if (pos < len && bytes[pos] === 0x0a) pos++;
    let line = '';
    for (let i = start; i < end; i++) line += String.fromCharCode(bytes[i]);
    return line;
  };

  const magic = readLine();
  if (!magic || (!magic.startsWith('#?RADIANCE') && !magic.startsWith('#?RGBE'))) {
    throw new Error('Invalid Radiance RGBE (.hdr) header.');
  }

  let validFormat = false;
  let line: string | null;
  while ((line = readLine()) !== null) {
    if (line.length === 0) break;
    if (/^FORMAT\s*=\s*32-bit_rle_rgbe$/i.test(line.trim())) {
      validFormat = true;
    }
  }
  if (!validFormat) {
    throw new Error('Unsupported Radiance (.hdr) format; expected 32-bit_rle_rgbe.');
  }

  const resLine = readLine();
  const resMatch = resLine?.trim().match(/^([+-])Y\s+(\d+)\s+([+-])X\s+(\d+)$/);
  if (!resMatch) {
    throw new Error(`Invalid Radiance (.hdr) resolution line: "${resLine ?? ''}"`);
  }
  const flipVertical = resMatch[1] === '+';
  const flipHorizontal = resMatch[3] === '-';
  const height = parseInt(resMatch[2], 10);
  const width = parseInt(resMatch[4], 10);
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0 ||
    width > 8192 ||
    height > 8192
  ) {
    throw new Error(`Invalid Radiance (.hdr) dimensions: ${width}x${height}`);
  }

  const halfData = new Uint16Array(width * height * 4);
  const scanline = new Uint8Array(width * 4);

  for (let y = 0; y < height; y++) {
    if (pos + 4 > len) {
      throw new Error('Truncated Radiance (.hdr) scanline data.');
    }
    const isNewRle =
      width >= 8 &&
      width <= 0x7fff &&
      bytes[pos] === 2 &&
      bytes[pos + 1] === 2 &&
      ((bytes[pos + 2] << 8) | bytes[pos + 3]) === width;

    if (isNewRle) {
      pos += 4;
      for (let ch = 0; ch < 4; ch++) {
        let x = 0;
        while (x < width) {
          if (pos >= len) {
            throw new Error('Truncated Radiance (.hdr) RLE stream.');
          }
          const count = bytes[pos++];
          if (count > 128) {
            const run = count - 128;
            if (pos >= len || x + run > width) {
              throw new Error('Corrupt Radiance (.hdr) RLE run.');
            }
            const val = bytes[pos++];
            for (let k = 0; k < run; k++) {
              scanline[(x++ << 2) + ch] = val;
            }
          } else {
            if (count === 0 || pos + count > len || x + count > width) {
              throw new Error('Corrupt Radiance (.hdr) RLE literal run.');
            }
            for (let k = 0; k < count; k++) {
              scanline[(x++ << 2) + ch] = bytes[pos++];
            }
          }
        }
      }
    } else {
      // Uncompressed or legacy RLE scanline
      let x = 0;
      let rshift = 0;
      while (x < width) {
        if (pos + 4 > len) {
          throw new Error('Truncated Radiance (.hdr) uncompressed scanline.');
        }
        const r = bytes[pos++];
        const g = bytes[pos++];
        const b = bytes[pos++];
        const e = bytes[pos++];
        if (r === 1 && g === 1 && b === 1 && x > 0) {
          const run = e << rshift;
          const prev = (x - 1) << 2;
          for (let k = 0; k < run && x < width; k++, x++) {
            const dst = x << 2;
            scanline[dst] = scanline[prev];
            scanline[dst + 1] = scanline[prev + 1];
            scanline[dst + 2] = scanline[prev + 2];
            scanline[dst + 3] = scanline[prev + 3];
          }
          rshift += 8;
        } else {
          const dst = x << 2;
          scanline[dst] = r;
          scanline[dst + 1] = g;
          scanline[dst + 2] = b;
          scanline[dst + 3] = e;
          x++;
          rshift = 0;
        }
      }
    }

    const outY = flipVertical ? height - 1 - y : y;
    const rowBase = outY * width * 4;
    for (let x = 0; x < width; x++) {
      const s = x << 2;
      const outX = flipHorizontal ? width - 1 - x : x;
      const d = rowBase + (outX << 2);
      const e = scanline[s + 3];
      if (e === 0) {
        halfData[d] = 0;
        halfData[d + 1] = 0;
        halfData[d + 2] = 0;
        halfData[d + 3] = HALF_ONE;
      } else {
        const scale = Math.pow(2, e - 136);
        halfData[d] = floatToHalf(scanline[s] * scale);
        halfData[d + 1] = floatToHalf(scanline[s + 1] * scale);
        halfData[d + 2] = floatToHalf(scanline[s + 2] * scale);
        halfData[d + 3] = HALF_ONE;
      }
    }
  }

  const tex = new DataTexture(halfData, width, height, RGBAFormat, HalfFloatType);
  tex.mapping = EquirectangularReflectionMapping;
  tex.colorSpace = LinearSRGBColorSpace;
  tex.minFilter = LinearFilter;
  tex.magFilter = LinearFilter;
  tex.generateMipmaps = false;
  tex.flipY = true;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Attempts to decode `src` as a Radiance RGBE `.hdr` texture. Returns `null`
 * for standard LDR formats (`.jpg`/`.png`/`.webp` URLs, data URIs, or blobs)
 * so the caller falls back cleanly to `TextureLoader`.
 */
export async function tryLoadRGBETexture(
  src: string,
): Promise<DataTexture | null> {
  const trimmed = src.trim();
  const lower = trimmed.toLowerCase();

  if (lower.startsWith('data:')) {
    const buf = decodeDataUriToBuffer(trimmed);
    if (!buf) return null;
    if (isHdrUrl(trimmed) || isRGBEBuffer(buf)) {
      return parseRGBEBuffer(buf);
    }
    return null;
  }

  if (lower.startsWith('blob:')) {
    if (typeof fetch !== 'function') return null;
    const res = await fetch(trimmed);
    if (!res.ok) {
      throw new Error(`Failed to fetch blob environment (${res.status})`);
    }
    const buf = await res.arrayBuffer();
    if (isRGBEBuffer(buf)) {
      return parseRGBEBuffer(buf);
    }
    return null;
  }

  if (!isHdrUrl(trimmed)) {
    return null;
  }

  const res = await fetch(trimmed);
  if (!res.ok) {
    throw new Error(
      `Failed to fetch HDR environment "${trimmed}": HTTP ${res.status}`,
    );
  }
  const buf = await res.arrayBuffer();
  return parseRGBEBuffer(buf);
}
