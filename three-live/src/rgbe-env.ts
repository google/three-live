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
 * @fileoverview Compact, tree-shakeable Radiance `.hdr` (RGBE) and UltraHDR
 * gainmap JPEG (Adobe XMP `hdrgm:` 1.0 + ISO 21496-1) environment & skybox
 * decoders for `ThreeJsView`.
 *
 * Uses named imports from `three` only (`DataTexture`, `Texture`,
 * `HalfFloatType`, etc.) without pulling in external gainmap dependencies.
 */

import {
  DataTexture,
  EquirectangularReflectionMapping,
  HalfFloatType,
  LinearFilter,
  LinearSRGBColorSpace,
  RGBAFormat,
} from 'three';
import {getSharedRegistry} from './plugin';
import type {BoundedLruCache} from './resource-lru-cache';

declare const THREE_LIVE_BUNDLED_HOSTS: boolean;
const BUNDLED_HOSTS = typeof THREE_LIVE_BUNDLED_HOSTS !== 'undefined' && THREE_LIVE_BUNDLED_HOSTS;
const DEFAULT_ENV_CACHE_SIZE = 4;
const DEFAULT_ENV_CACHE_BYTES = 64 * 1024 * 1024;

interface DecodedHdrPayload {
  d: Uint16Array;
  w: number;
  h: number;
  ns?: boolean;
}
interface EnvPayloadStore {
  cache: BoundedLruCache<DecodedHdrPayload>;
  inFlight: Map<string, Promise<DecodedHdrPayload | null>>;
}

function getEnvPayloadStore(): EnvPayloadStore | null {
  const reg = getSharedRegistry();
  const rc = reg.resourceCacheHost;
  if (!BUNDLED_HOSTS && !rc) return null;
  let st = reg.envPayloadCache as EnvPayloadStore | undefined;
  if (!st) {
    st = {
      cache: rc!.createLru<DecodedHdrPayload>(DEFAULT_ENV_CACHE_SIZE, DEFAULT_ENV_CACHE_BYTES),
      inFlight: new Map(),
    };
    reg.envPayloadCache = st;
  }
  return st;
}

/** Clears the shared decoded HDR/UltraHDR payload cache and all active viewers' GPU env caches. */
export function clearEnvironmentPayloadCache(): void {
  const reg = getSharedRegistry();
  const st = reg.envPayloadCache as EnvPayloadStore | undefined;
  if (st) {
    st.cache.clear();
    st.inFlight.clear();
  }
  reg.envCacheClearers?.forEach((fn) => { try { fn(); } catch { /* ignore */ } });
}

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

  return makeHdrDataTexture(halfData, width, height);
}

function makeHdrDataTexture(
  halfData: Uint16Array,
  width: number,
  height: number,
  noStore = false,
): DataTexture {
  const tex = new DataTexture(halfData, width, height, RGBAFormat, HalfFloatType);
  tex.mapping = EquirectangularReflectionMapping;
  tex.colorSpace = LinearSRGBColorSpace;
  tex.minFilter = LinearFilter;
  tex.magFilter = LinearFilter;
  tex.generateMipmaps = false;
  tex.flipY = true;
  if (noStore) tex.userData.noStore = true;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Attempts to decode `src` as a Radiance RGBE `.hdr` texture. Returns `null`
 * for standard LDR formats so the caller falls back cleanly to `TextureLoader`.
 */
export async function tryLoadRGBETexture(
  src: string,
  withCredentials = false,
): Promise<DataTexture | null> {
  return loadEnvTexture(src, withCredentials, false);
}

// ---- UltraHDR Gainmap JPEG (Adobe XMP `hdrgm:` 1.0 + ISO 21496-1) ----

export type Vec3Tuple = [number, number, number];

export interface UltraHDRMetadata {
  gainMapMin: Vec3Tuple;
  gainMapMax: Vec3Tuple;
  gamma: Vec3Tuple;
  offsetSDR: Vec3Tuple;
  offsetHDR: Vec3Tuple;
  hdrCapacityMin: number;
  hdrCapacityMax: number;
  baseRenditionIsHDR: boolean;
}

export interface ExtractedUltraHDR {
  primary: Uint8Array;
  gainMap: Uint8Array;
  metadata: UltraHDRMetadata;
}

const XMP_ID = 'http://ns.adobe.com/xap/1.0/\0';
const ISO_ID = 'urn:iso:std:iso:ts:21496:-1\0';
const MAX_ENV_DIM = 8192;
let _srgbLut: Float32Array | null = null;
let _td: TextDecoder | null = null;

/** Returns `true` when `src` URL or `data:` URI indicates a JPEG image. */
export function isJpegUrl(src: string): boolean {
  const low = String(src ?? '').trim().toLowerCase();
  if (low.startsWith('data:')) return /^data:image\/jpe?g[,;]/.test(low);
  const pathPart = low.split(/[?#]/)[0];
  return pathPart.endsWith('.jpg') || pathPart.endsWith('.jpeg');
}

/** Returns `true` when `buffer` starts with a JPEG SOI marker (`0xFF 0xD8`). */
export function isJpegBuffer(buf: ArrayBuffer | Uint8Array): boolean {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  return b.byteLength >= 4 && b[0] === 0xff && b[1] === 0xd8;
}

function startsAscii(b: Uint8Array, off: number, s: string): boolean {
  if (off + s.length > b.byteLength) return false;
  for (let i = 0; i < s.length; i++) if (b[off + i] !== s.charCodeAt(i)) return false;
  return true;
}

/** Scans one JPEG frame (APP1 XMP, APP2 ISO 21496-1 / MPF) through its EOI. */
function scanJpegFrame(b: Uint8Array, start: number, requireSignal: boolean) {
  let meta: UltraHDRMetadata | null = null;
  let signal = false;
  const n = b.byteLength;
  let p = start + 2;
  let inScan = false;
  while (p + 1 < n) {
    if (b[p] !== 0xff) {
      if (!inScan) return {meta, signal, end: -1};
      p++;
      continue;
    }
    while (p < n && b[p] === 0xff) p++;
    if (p >= n) break;
    const m = b[p++];
    if (m === 0xd9) return {meta, signal, end: p};
    if (m === 0x00 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) continue;
    if (m === 0xd8) {
      if (!inScan) return {meta, signal, end: -1};
      continue;
    }
    if (p + 2 > n) break;
    const len = (b[p] << 8) | b[p + 1];
    if (len < 2 || p + len > n) break;
    if (m === 0xda) {
      if (requireSignal && !signal && !meta) return {meta, signal, end: -1};
      inScan = true;
    } else {
      const ps = p + 2, pe = p + len;
      if (m === 0xe1 && startsAscii(b, ps, XMP_ID)) {
        const sl = b.subarray(ps + XMP_ID.length, pe);
        const x = (_td ??= new TextDecoder()).decode(sl);
        if (x.includes('hdrgm:') || x.includes('GainMap')) signal = true;
        meta ??= parseGainMapXmp(x);
      } else if (m === 0xe2 && startsAscii(b, ps, ISO_ID)) {
        const sl = b.subarray(ps + ISO_ID.length, pe);
        if (sl.byteLength >= 4) signal = true;
        meta ??= parseIso21496Metadata(sl);
      } else if (m === 0xe2 && startsAscii(b, ps, 'MPF\0')) {
        signal = true;
      }
    }
    p += len;
  }
  return {meta, signal, end: -1};
}

const v3 = (a: number[] | null, fb: number): Vec3Tuple =>
  !a?.length ? [fb, fb, fb] : [a[0], a[1] ?? a[0], a[2] ?? a[1] ?? a[0]];

function xmpNums(xmp: string, name: string): number[] | null | undefined {
  const am = new RegExp(`(?:^|\\s)hdrgm:${name}\\s*=\\s*(["'])([^"']*)\\1`).exec(xmp);
  if (am) {
    const s = am[2].trim();
    const v = s ? Number(s) : Number.NaN;
    return Number.isFinite(v) ? [v] : null;
  }
  if (!xmp.includes(`</hdrgm:${name}>`)) return undefined;
  const em = new RegExp(`<hdrgm:${name}(?:\\s[^>]*[^/>])?>([\\s\\S]*?)</hdrgm:${name}>`).exec(xmp);
  if (!em) return undefined;
  const raw = em[1];
  const items = [...raw.matchAll(/<rdf:li\b[^>]*>([^<]*)<\/rdf:li>/g)].map((r) => r[1]);
  const list = items.length ? items.slice(0, 3) : [raw];
  const nums = list.map((s) => (s.trim() ? Number(s.trim()) : Number.NaN));
  return nums.every(Number.isFinite) ? nums : null;
}

/** Parses Adobe HDR Gain Map 1.0 (`hdrgm:`) XMP metadata (scalar or RGB `<rdf:Seq>`). */
export function parseGainMapXmp(xmp: string): UltraHDRMetadata | null {
  if (!xmp.includes('hdrgm:')) return null;
  const rawMax = xmpNums(xmp, 'GainMapMax');
  const rawGam = xmpNums(xmp, 'Gamma');
  if (!rawMax || rawGam === null) return null;
  const gainMapMax = v3(rawMax, 0);
  const gamma = v3(rawGam ?? null, 1);
  if (gamma.some((g) => g <= 0)) return null;
  const cMin = xmpNums(xmp, 'HDRCapacityMin');
  const cMax = xmpNums(xmp, 'HDRCapacityMax');
  return {
    gainMapMin: v3(xmpNums(xmp, 'GainMapMin') ?? null, 0),
    gainMapMax,
    gamma,
    offsetSDR: v3(xmpNums(xmp, 'OffsetSDR') ?? null, 1 / 64),
    offsetHDR: v3(xmpNums(xmp, 'OffsetHDR') ?? null, 1 / 64),
    hdrCapacityMin: cMin ? cMin[0] : 0,
    hdrCapacityMax: cMax ? cMax[0] : Math.max(...gainMapMax),
    baseRenditionIsHDR:
      /(?:^|\s)hdrgm:BaseRenditionIsHDR\s*=\s*(["'])true\1|<hdrgm:BaseRenditionIsHDR(?:\s[^>]*[^/>])?>\s*true\s*<\/hdrgm:BaseRenditionIsHDR>/i.test(
        xmp,
      ),
  };
}

/** Parses ISO/IEC 21496-1 binary gainmap metadata (final + writer_version 0 draft, 1 or 3 ch). */
export function parseIso21496Metadata(payload: Uint8Array): UltraHDRMetadata | null {
  if (payload.byteLength < 5) return null;
  const dv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  if (dv.getUint16(0) !== 0) return null;
  const wv = dv.getUint16(2);
  const f = dv.getUint8(4);
  const ch = f & 0x80 ? 3 : 1;
  const com = wv === 0 && Boolean(f & 0x08) && dv.byteLength === 17 + 20 * ch;
  if (dv.byteLength < (com ? 17 + 20 * ch : 21 + 40 * ch)) return null;
  let o = 5;
  const cd = com ? dv.getUint32((o += 4) - 4) : 0;
  if (com && !cd) return null;
  const rd = (sig: boolean) => {
    const num = sig ? dv.getInt32(o) : dv.getUint32(o);
    const den = com ? cd : dv.getUint32(o + 4);
    o += com ? 4 : 8;
    return den ? num / den : Number.NaN;
  };
  const bH = rd(false), aH = rd(false);
  if (!Number.isFinite(bH) || !Number.isFinite(aH)) return null;
  const cols: number[][] = [[], [], [], [], []];
  for (let c = 0; c < ch; c++) {
    const r = [rd(true), rd(true), rd(false), rd(true), rd(true)];
    if (r.some((x) => !Number.isFinite(x)) || r[2] <= 0) return null;
    for (let k = 0; k < 5; k++) cols[k].push(r[k]);
  }
  const baseHdr = (wv === 0 && Boolean(f & 0x04)) || bH > aH;
  return {
    gainMapMin: v3(cols[0], 0),
    gainMapMax: v3(cols[1], 0),
    gamma: v3(cols[2], 1),
    offsetSDR: v3(cols[baseHdr ? 4 : 3], 1 / 64),
    offsetHDR: v3(cols[baseHdr ? 3 : 4], 1 / 64),
    hdrCapacityMin: Math.min(bH, aH),
    hdrCapacityMax: Math.max(bH, aH),
    baseRenditionIsHDR: baseHdr,
  };
}

/** Extracts primary SDR JPEG, GainMap JPEG, and metadata from an UltraHDR JPEG (`null` for LDR). */
export function extractUltraHDR(buffer: ArrayBuffer | Uint8Array): ExtractedUltraHDR | null {
  const b = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (!isJpegBuffer(b)) return null;
  const p0 = scanJpegFrame(b, 0, true);
  if (p0.end < 4) return null;
  const primary = b.subarray(0, p0.end);
  let cur = p0.end;
  let fb: Uint8Array | null = null;
  for (let tries = 0; tries < 32 && cur + 4 <= b.byteLength; tries++) {
    while (cur + 1 < b.byteLength && !(b[cur] === 0xff && b[cur + 1] === 0xd8)) cur++;
    if (cur + 4 > b.byteLength) break;
    const sub = scanJpegFrame(b, cur, false);
    if (sub.end <= cur) {
      if (sub.meta) return {primary, gainMap: b.subarray(cur), metadata: sub.meta};
      cur += 2;
      continue;
    }
    const slice = b.subarray(cur, sub.end);
    if (sub.meta) return {primary, gainMap: slice, metadata: sub.meta};
    if (!fb && p0.meta) fb = slice;
    cur = sub.end;
  }
  return fb && p0.meta ? {primary, gainMap: fb, metadata: p0.meta} : null;
}

function getSrgbLut(): Float32Array {
  return (_srgbLut ??= Float32Array.from({length: 256}, (_, i) => {
    const s = i / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }));
}

function srgbRgbaToHalf(rgba: Uint8Array | Uint8ClampedArray, n: number): Uint16Array {
  const srgb = getSrgbLut();
  const out = new Uint16Array(n);
  for (let i = 0; i < n; i += 4) {
    out[i] = floatToHalf(srgb[rgba[i]]);
    out[i + 1] = floatToHalf(srgb[rgba[i + 1]]);
    out[i + 2] = floatToHalf(srgb[rgba[i + 2]]);
    out[i + 3] = HALF_ONE;
  }
  return out;
}

/**
 * Converts an LDR sRGB skybox image into a linear `HalfFloatType`
 * equirectangular `DataTexture` so Three.js `WebGLBackground` applies active
 * `toneMapping` and `toneMappingExposure` identically to `<model-viewer>`'s
 * `HDRJPGLoader` (Three.js skips tone mapping on `SRGBColorSpace` backgrounds).
 */
export function srgbImageToLinearHalfTexture(img: unknown): DataTexture | null {
  if (!img || typeof document === 'undefined') return null;
  const src = img as {naturalWidth?: number; naturalHeight?: number; width?: number; height?: number};
  const w = src.naturalWidth || src.width || 0;
  const h = src.naturalHeight || src.height || 0;
  if (!w || !h || w > MAX_ENV_DIM || h > MAX_ENV_DIM || w * h > MAX_ENV_DIM * 4096) return null;
  const canvas = document.createElement('canvas');
  try {
    canvas.width = w;
    canvas.height = h;
    const ctx =
      canvas.getContext('2d', {willReadFrequently: true, colorSpace: 'srgb'}) ??
      canvas.getContext('2d', {willReadFrequently: true});
    if (!ctx) return null;
    ctx.drawImage(img as CanvasImageSource, 0, 0, w, h);
    return makeHdrDataTexture(srgbRgbaToHalf(ctx.getImageData(0, 0, w, h).data, w * h * 4), w, h);
  } catch {
    return null;
  } finally {
    canvas.width = canvas.height = 0;
  }
}

/**
 * Reconstructs linear IEEE-754 half-float RGBA pixels from decoded 8-bit sRGB
 * SDR and gainmap RGBA buffers matching Adobe Gain Map 1.0 / ISO 21496-1 /
 * `@monogrid/gainmap-js`.
 */
export function reconstructUltraHDR(
  sdr: Uint8Array | Uint8ClampedArray,
  gm: Uint8Array | Uint8ClampedArray,
  w: number,
  h: number,
  meta: UltraHDRMetadata,
): Uint16Array {
  const n = w * h * 4;
  if (!Number.isInteger(w) || !Number.isInteger(h) || w <= 0 || h <= 0 ||
      w > MAX_ENV_DIM || h > MAX_ENV_DIM || w * h > MAX_ENV_DIM * 4096 ||
      sdr.length < n || gm.length < n) {
    throw new Error(`Invalid UltraHDR: ${w}x${h}`);
  }
  if (meta.baseRenditionIsHDR || meta.hdrCapacityMax <= meta.hdrCapacityMin) {
    return srgbRgbaToHalf(sdr, n);
  }
  const srgb = getSrgbLut();
  const out = new Uint16Array(n);
  const [b0, b1, b2] = [0, 1, 2].map((c) => {
    const mn = meta.gainMapMin[c], mx = meta.gainMapMax[c], g = Math.max(meta.gamma[c], 1e-6);
    return Float32Array.from({length: 256}, (_, i) => {
      const r = g === 1 ? i / 255 : (i / 255) ** (1 / g);
      return 2 ** Math.max(-24, Math.min(24, mn * (1 - r) + mx * r));
    });
  });
  const [os0, os1, os2] = meta.offsetSDR;
  const [oh0, oh1, oh2] = meta.offsetHDR;
  for (let i = 0; i < n; i += 4) {
    const r = (srgb[sdr[i]] + os0) * b0[gm[i]] - oh0;
    const g = (srgb[sdr[i + 1]] + os1) * b1[gm[i + 1]] - oh1;
    const b = (srgb[sdr[i + 2]] + os2) * b2[gm[i + 2]] - oh2;
    out[i] = r >= 65504 ? HALF_MAX : floatToHalf(r);
    out[i + 1] = g >= 65504 ? HALF_MAX : floatToHalf(g);
    out[i + 2] = b >= 65504 ? HALF_MAX : floatToHalf(b);
    out[i + 3] = HALF_ONE;
  }
  return out;
}

/** Decodes an UltraHDR gainmap JPEG buffer into a linear `HalfFloatType` equirectangular `DataTexture`. */
export async function decodeUltraHDRBuffer(buffer: ArrayBuffer): Promise<DataTexture | null> {
  const ex = extractUltraHDR(buffer);
  if (!ex || ex.metadata.baseRenditionIsHDR ||
      ex.metadata.hdrCapacityMax <= ex.metadata.hdrCapacityMin ||
      typeof createImageBitmap !== 'function' || typeof document === 'undefined') {
    return null;
  }
  let sdr: ImageBitmap | null = null, gm: ImageBitmap | null = null;
  const canvas = document.createElement('canvas');
  try {
    const pBlob = new Blob([new Uint8Array(buffer, ex.primary.byteOffset, ex.primary.byteLength)], {type: 'image/jpeg'});
    const gBlob = new Blob([new Uint8Array(buffer, ex.gainMap.byteOffset, ex.gainMap.byteLength)], {type: 'image/jpeg'});
    await Promise.all([
      createImageBitmap(pBlob).then((b) => { sdr = b; }),
      createImageBitmap(gBlob, {colorSpaceConversion: 'none'})
        .catch(() => createImageBitmap(gBlob))
        .then((b) => { gm = b; }),
    ]);
    const sb = sdr as ImageBitmap | null, gb = gm as ImageBitmap | null;
    if (!sb || !gb) return null;
    const {width: w, height: h} = sb;
    if (!w || !h || w > MAX_ENV_DIM || h > MAX_ENV_DIM || w * h > MAX_ENV_DIM * 4096 ||
        !gb.width || !gb.height) {
      return null;
    }
    canvas.width = w;
    canvas.height = h;
    let ctx = canvas.getContext('2d', {willReadFrequently: true, colorSpace: 'srgb'});
    if (!ctx) ctx = canvas.getContext('2d', {willReadFrequently: true});
    if (!ctx) return null;
    ctx.drawImage(gb, 0, 0, w, h);
    const gmPx = ctx.getImageData(0, 0, w, h).data;
    ctx.drawImage(sb, 0, 0, w, h);
    return makeHdrDataTexture(reconstructUltraHDR(ctx.getImageData(0, 0, w, h).data, gmPx, w, h, ex.metadata), w, h);
  } finally {
    (sdr as ImageBitmap | null)?.close?.();
    (gm as ImageBitmap | null)?.close?.();
    canvas.width = canvas.height = 0;
  }
}

async function loadEnvTexture(src: string, withCreds: boolean, ultraHdr: boolean): Promise<DataTexture | null> {
  const s = src.trim(), low = s.toLowerCase();
  const isHdr = isHdrUrl(s);
  const isBlob = low.startsWith('blob:');
  const isData = low.startsWith('data:');
  const canFetch = isBlob || isHdr || (ultraHdr && isJpegUrl(s) && typeof createImageBitmap === 'function');
  if (!isData && !canFetch) return null;
  if (!isData && typeof fetch !== 'function') return null;

  const rc = getSharedRegistry().resourceCacheHost;
  const store = BUNDLED_HOSTS || rc ? getEnvPayloadStore() : null;
  const cacheable = Boolean((BUNDLED_HOSTS || (rc && store)) && !rc!.isLargeDataUri(s));
  const key = cacheable
    ? `${rc!.resolveCacheKey(s, withCreds ? 'include' : 'same-origin')}\0${ultraHdr ? 1 : 0}`
    : '';
  if (cacheable) {
    const cached = store!.cache.get(key);
    if (cached) return makeHdrDataTexture(cached.d, cached.w, cached.h);
  }

  let pending = cacheable ? store!.inFlight.get(key) : undefined;
  if (!pending) {
    const gen = store?.cache.generation ?? 0;
    let settled = false;
    let tracked: Promise<DecodedHdrPayload | null> | undefined;
    const dropPending = () => {
      if (cacheable && tracked && store!.inFlight.get(key) === tracked) store!.inFlight.delete(key);
    };
    pending = (async (): Promise<DecodedHdrPayload | null> => {
      try {
        let buf: ArrayBuffer | null = null;
        let noStore = false;
        if (isData) {
          buf = decodeDataUriToBuffer(s);
        } else {
          try {
            const res = withCreds ? await fetch(s, {credentials: 'include'}) : await fetch(s);
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            noStore = Boolean(rc?.isNoStoreResponse(res));
            if (noStore) dropPending();
            buf = await res.arrayBuffer();
          } catch (e) {
            if (isHdr || isBlob) throw new Error(`Failed to fetch environment "${s}": ${e instanceof Error ? e.message : e}`);
            // Fall back to TextureLoader (<img>) for ordinary LDR JPEGs under CSP/file://.
            return null;
          }
        }
        if (!buf) return null;
        let tex: DataTexture | null = null;
        if (isHdr || isRGBEBuffer(buf)) tex = parseRGBEBuffer(buf);
        else if (ultraHdr && isJpegBuffer(buf)) tex = await decodeUltraHDRBuffer(buf).catch(() => null);
        if (!tex) return null;
        const img = tex.image as {data: Uint16Array; width: number; height: number};
        const payload: DecodedHdrPayload = {d: img.data, w: img.width, h: img.height, ...(noStore ? {ns: true} : {})};
        if (cacheable && !noStore && store!.cache.generation === gen) {
          store!.cache.set(key, payload, payload.d.byteLength);
        }
        return payload;
      } finally {
        settled = true;
        dropPending();
      }
    })();
    tracked = pending;
    if (cacheable && !settled) {
      store!.inFlight.set(key, tracked);
      tracked.catch(() => {});
    }
  }
  const payload = await pending;
  return payload ? makeHdrDataTexture(payload.d, payload.w, payload.h, Boolean(payload.ns)) : null;
}

/**
 * Attempts to decode `src` as a Radiance RGBE `.hdr` or UltraHDR gainmap JPEG
 * environment/skybox texture; returns `null` for standard LDR images so the
 * caller falls back cleanly to `TextureLoader`.
 */
export function tryLoadEnvironmentTexture(src: string, withCredentials = false): Promise<DataTexture | null> {
  return loadEnvTexture(src, withCredentials, true);
}
