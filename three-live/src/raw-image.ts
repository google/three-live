/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Raw RGBA8 texture transfer for structured sandbox payloads.
 *
 * Three-Live's in-engine texture encoders write stored-DEFLATE ("uncompressed")
 * 8-bit RGBA PNG data URIs. In `transfer: 'structured'` mode the sandbox worker
 * turns those back into raw pixels with {@link decodeStoredPngRgba} and
 * transfers the buffers, so hosts upload them as `THREE.DataTexture`s
 * synchronously instead of base64-decoding and image-decoding a PNG.
 * {@link materializeRawImages} turns them back into PNG data URIs whenever a
 * strictly valid glTF document is needed (GLB export, scene edits).
 */

import {getSharedRegistry} from './plugin';

/** Decoded RGBA8 pixels for one glTF image (rows top to bottom). */
export interface RawImage {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
}

/** Marker stored in `gltf.images[i].extras` for images carried as raw pixels. */
export const RAW_IMAGE_EXTRAS_KEY = 'threeLiveRawImage';

/**
 * Decodes a stored-DEFLATE, filter-0, 8-bit RGBA PNG (what Three-Live's
 * encoders write) into RGBA8 pixels. Returns `null` for anything else (real
 * compressed PNGs, other color types, malformed data), so callers can fall back
 * to the original image.
 *
 * Self-contained on purpose: the sandbox worker receives it through
 * `Function.prototype.toString`, so it references nothing from module scope
 * and avoids syntax compilers lower into module-level helpers.
 */
export function decodeStoredPngRgba(
  png: Uint8Array,
  maxDim?: number,
): {width: number; height: number; data: Uint8Array} | null {
  const lim = maxDim || 2048;
  const u32 = (o: number): number =>
    ((png[o] << 24) | (png[o + 1] << 16) | (png[o + 2] << 8) | png[o + 3]) >>>
    0;
  if (png.length < 45 || u32(0) !== 0x89504e47 || u32(12) !== 0x49484452) {
    return null;
  }
  const w = u32(16);
  const h = u32(20);
  if (png[24] !== 8 || png[25] !== 6 || png[28] !== 0 || !w || !h) return null;
  if (w > lim || h > lim) return null;
  const stride = 1 + w * 4;
  const raw = new Uint8Array(stride * h);
  let rp = 0;
  let pos = 33;
  let z = -2; // zlib header bytes still to skip
  let blockLeft = 0;
  let hdr: number[] = [];
  let final = false;
  while (pos + 8 <= png.length && !final) {
    const len = u32(pos);
    const type = u32(pos + 4);
    const ds = pos + 8;
    const de = ds + len;
    if (de + 4 > png.length) return null;
    if (type === 0x49444154) {
      for (let i = ds; i < de && !final; ) {
        if (z < 0) {
          z++;
          i++;
        } else if (blockLeft > 0) {
          const n = Math.min(blockLeft, de - i);
          if (rp + n > raw.length) return null;
          raw.set(png.subarray(i, i + n), rp);
          rp += n;
          i += n;
          blockLeft -= n;
          if (blockLeft === 0 && hdr[0] & 1) final = true;
          if (blockLeft === 0) hdr = [];
        } else {
          hdr.push(png[i++]);
          if (hdr.length === 1 && (hdr[0] >> 1) & 3) return null; // not stored
          if (hdr.length === 5) {
            const l = hdr[1] | (hdr[2] << 8);
            if ((l ^ (hdr[3] | (hdr[4] << 8))) !== 0xffff) return null;
            blockLeft = l;
            if (l === 0) {
              if (hdr[0] & 1) final = true;
              hdr = [];
            }
          }
        }
      }
    } else if (type === 0x49454e44) {
      break;
    }
    pos = de + 4;
  }
  if (rp !== raw.length) return null;
  const rowBytes = w * 4;
  const data = new Uint8Array(rowBytes * h);
  for (let y = 0; y < h; y++) {
    if (raw[y * stride] !== 0) return null;
    data.set(raw.subarray(y * stride + 1, y * stride + 1 + rowBytes), y * rowBytes);
  }
  return {width: w, height: h, data};
}

let crcTable: Uint32Array | null = null;

function crc32(b: Uint8Array, start: number, end: number): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = start; i < end; i++) c = crcTable[(c ^ b[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    s += String.fromCharCode.apply(
      null,
      bytes.subarray(i, i + 0x8000) as unknown as number[],
    );
  }
  return btoa(s);
}

/** Encodes RGBA8 pixels as raw stored-DEFLATE PNG bytes (lossless). */
export function encodeStoredPngBytes(image: RawImage): Uint8Array {
  const {width: w, height: h, data} = image;
  const stride = 1 + w * 4;
  const rawLen = stride * h;
  const blocks = Math.max(1, Math.ceil(rawLen / 65535));
  const idatLen = 2 + blocks * 5 + rawLen + 4;
  const png = new Uint8Array(57 + idatLen);
  const dv = new DataView(png.buffer);
  dv.setUint32(0, 0x89504e47);
  dv.setUint32(4, 0x0d0a1a0a);
  dv.setUint32(8, 13);
  dv.setUint32(12, 0x49484452);
  dv.setUint32(16, w);
  dv.setUint32(20, h);
  png[24] = 8;
  png[25] = 6;
  dv.setUint32(29, crc32(png, 12, 29));
  dv.setUint32(33, idatLen);
  dv.setUint32(37, 0x49444154);
  png[41] = 0x78;
  png[42] = 0x01;
  let wp = 43;
  let s1 = 1;
  let s2 = 0;
  let remaining = rawLen;
  let row = 0;
  let col = 0; // 0 = filter byte, then 1..w*4
  while (remaining > 0) {
    const n = Math.min(65535, remaining);
    remaining -= n;
    png[wp++] = remaining === 0 ? 1 : 0;
    dv.setUint16(wp, n, true);
    dv.setUint16(wp + 2, ~n & 0xffff, true);
    wp += 4;
    for (let i = 0; i < n; i++) {
      const v = col === 0 ? 0 : data[row * w * 4 + col - 1];
      png[wp++] = v;
      s1 = (s1 + v) % 65521;
      s2 = (s2 + s1) % 65521;
      if (++col === stride) {
        col = 0;
        row++;
      }
    }
  }
  dv.setUint32(wp, ((s2 << 16) | s1) >>> 0);
  wp += 4;
  dv.setUint32(wp, crc32(png, 37, wp));
  wp += 4;
  dv.setUint32(wp, 0);
  dv.setUint32(wp + 4, 0x49454e44);
  dv.setUint32(wp + 8, 0xae426082);
  return png;
}

/** Encodes RGBA8 pixels as a stored-DEFLATE PNG `data:` URI (lossless). */
export function encodeStoredPngDataUri(image: RawImage): string {
  return `data:image/png;base64,${toBase64(encodeStoredPngBytes(image))}`;
}

/** Minimal shape shared with `GLBData` (kept local to avoid an import cycle). */
interface RawImageCarrier {
  // tslint:disable-next-line:no-any Untyped glTF JSON.
  gltf: any;
  rawImages?: ReadonlyArray<RawImage | null | undefined>;
}

/**
 * Returns `glbData` with every raw image re-encoded as a PNG `data:` URI and
 * `rawImages` removed, i.e. a strictly valid glTF document. Returns the input
 * unchanged when it carries no raw images.
 */
export function materializeRawImages<T extends RawImageCarrier>(glbData: T): T {
  const raw = glbData.rawImages;
  const images = glbData.gltf?.images;
  if (!raw || !raw.length || !Array.isArray(images)) return glbData;
  const nextImages = images.map((img: Record<string, unknown>, i: number) => {
    const r = raw[i];
    if (!r) return img;
    const extras = {...((img?.['extras'] as object) || {})} as Record<
      string,
      unknown
    >;
    delete extras[RAW_IMAGE_EXTRAS_KEY];
    const out: Record<string, unknown> = {
      ...img,
      uri: encodeStoredPngDataUri(r),
    };
    delete out['mimeType'];
    if (Object.keys(extras).length) out['extras'] = extras;
    else delete out['extras'];
    return out;
  });
  const {rawImages: _drop, ...rest} = glbData;
  return {...rest, gltf: {...glbData.gltf, images: nextImages}} as T;
}

/** Installs `materializeRawImages` on the shared registry (idempotent). */
export function installRawImages(): void {
  const reg = getSharedRegistry();
  if (!reg.materializeRawImages) reg.materializeRawImages = materializeRawImages;
}
