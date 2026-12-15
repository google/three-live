/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Moves `data:image/...;base64,` glTF image URIs into the GLB
 * BIN chunk as `bufferView` images (glTF 2.0 §3.10.5), which are ~25% smaller
 * than base64 JSON strings and load in every glTF runtime (three.js
 * `GLTFLoader`, Filament `gltfio`, Blender, Babylon.js, RealityKit/USDZ
 * converters). Shared by `sceneToGLB` (Web, and the Rust compiler on CLI /
 * MCP / iOS / Android) so all platforms emit the same binary layout.
 */

declare const ENABLE_NATIVE_HOOKS: boolean | undefined;

const DATA_IMAGE_URI_RE =
  /^data:(image\/(?:png|jpeg|jpg|webp|ktx2));base64,/i;

const B64_LOOKUP = (() => {
  const t = new Int16Array(128).fill(-1);
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < 64; i++) t[chars.charCodeAt(i)] = i;
  return t;
})();

/** Strict base64 decode (whitespace tolerated); `null` on malformed input. */
function decodeBase64(b64: string): Uint8Array | null {
  const clean = b64.replace(/\s+/g, '');
  let len = clean.length;
  while (len > 0 && clean.charCodeAt(len - 1) === 61) len--; // '='
  const out = new Uint8Array(Math.floor((len * 3) / 4));
  let acc = 0;
  let bits = 0;
  let o = 0;
  for (let i = 0; i < len; i++) {
    const c = clean.charCodeAt(i);
    const v = c < 128 ? B64_LOOKUP[c] : -1;
    if (v < 0) return null;
    acc = ((acc << 6) | v) & 0xffffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[o++] = (acc >> bits) & 255;
    }
  }
  return o === out.length ? out : null;
}

function decodeImageDataUri(uri: string, payloadOffset: number): Uint8Array | null {
  if (typeof ENABLE_NATIVE_HOOKS !== 'undefined' && ENABLE_NATIVE_HOOKS) {
    // tslint:disable-next-line:no-any Native fast-path installed by the Rust host.
    const nativeDecode = (globalThis as any).__three_live_native_decode_b64_image__;
    if (typeof nativeDecode === 'function' && /^data:image\/(png|jpe?g)/i.test(uri)) {
      const bytes = nativeDecode(uri);
      if (bytes instanceof Uint8Array) return bytes;
    }
  }
  return decodeBase64(uri.slice(payloadOffset));
}

/**
 * Returns `{gltf, bin}` with every base64 `data:image/*` URI image appended to
 * the BIN buffer (4-byte aligned) as a `bufferView` + `mimeType` image.
 * Identical URIs share one bufferView. Images that already use a bufferView,
 * external URIs (rejected upstream), and malformed base64 are left untouched.
 * `gltf` is updated in place; the input `bin` is never mutated.
 */
export function embedGltfDataUriImages(
  // tslint:disable-next-line:no-any Untyped glTF JSON.
  gltf: any,
  bin: Uint8Array,
): {gltf: unknown; bin: Uint8Array} {
  const images = Array.isArray(gltf?.images) ? gltf.images : null;
  if (!images || images.length === 0) return {gltf, bin};
  // Only the GLB-embedded buffer 0 can host appended bytes.
  if (Array.isArray(gltf.buffers) && gltf.buffers[0] && gltf.buffers[0].uri !== undefined) {
    return {gltf, bin};
  }
  const pending: Array<{img: Record<string, unknown>; mime: string; bytes: Uint8Array}> = [];
  const byUri = new Map<string, Uint8Array>();
  let extra = 0;
  for (const img of images) {
    if (!img || typeof img !== 'object' || typeof img.uri !== 'string') continue;
    const m = DATA_IMAGE_URI_RE.exec(img.uri);
    if (!m) continue;
    let bytes = byUri.get(img.uri);
    if (!bytes) {
      const decoded = decodeImageDataUri(img.uri, m[0].length);
      if (!decoded || decoded.length === 0) continue;
      bytes = decoded;
      byUri.set(img.uri, bytes);
      extra += ((bytes.length + 3) & ~3) + 3;
    }
    const mime = m[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : m[1].toLowerCase();
    pending.push({img, mime, bytes});
  }
  if (pending.length === 0) return {gltf, bin};

  const base = (bin.byteLength + 3) & ~3;
  const out = new Uint8Array(base + extra);
  out.set(bin, 0);
  const views: unknown[] = Array.isArray(gltf.bufferViews) ? gltf.bufferViews : [];
  const viewOf = new Map<Uint8Array, number>();
  let o = base;
  for (const p of pending) {
    let bv = viewOf.get(p.bytes);
    if (bv === undefined) {
      o = (o + 3) & ~3;
      out.set(p.bytes, o);
      bv = views.length;
      views.push({buffer: 0, byteOffset: o, byteLength: p.bytes.length});
      viewOf.set(p.bytes, bv);
      o += p.bytes.length;
    }
    delete p.img['uri'];
    p.img['bufferView'] = bv;
    p.img['mimeType'] = p.mime;
  }
  const binLen = (o + 3) & ~3;
  gltf.bufferViews = views;
  if (!Array.isArray(gltf.buffers) || gltf.buffers.length === 0) {
    gltf.buffers = [{byteLength: binLen}];
  } else {
    gltf.buffers[0].byteLength = binLen;
  }
  return {gltf, bin: out.subarray(0, binLen)};
}
