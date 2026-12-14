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
 * @fileoverview Optional, self-contained offline `EXT_meshopt_compression` /
 * `KHR_meshopt_compression` Web decoder (`three-live/meshopt` /
 * `three-live-meshopt.min.js`).
 *
 * Wraps Three.js's MIT-licensed, embedded-WASM `MeshoptDecoder` so hosts can
 * decode meshopt-compressed `.glb` assets (produced by `three-live-cli convert
 * --compress meshopt` or `gltfpack`) completely offline with zero CDN fetches
 * and zero `remote_content` / `network` capability requirements.
 *
 * Importing or loading this bundle automatically registers the offline decoder
 * for `ThreeJsView` / `<three-live>` / `<model-viewer>` AND `glbToUSDZ` /
 * `extractMeshesFromGLB`, unless the host has already configured a custom
 * `ThreeLiveElement.meshoptDecoder`.
 */

import {MeshoptDecoder} from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import {getDecoder, registerDecoder, type GLBData} from './glb-utils';
import {getSharedRegistry} from './plugin';

const EXT_MESHOPT = 'EXT_meshopt_compression';
const KHR_MESHOPT = 'KHR_meshopt_compression';
/** Cumulative decoded byte ceiling per GLB (128 MiB) to bound memory usage. */
const MAX_DECODED_MESHOPT_BYTES = 128 * 1024 * 1024;

export type MeshoptMode = 'ATTRIBUTES' | 'TRIANGLES' | 'INDICES';
export type MeshoptFilter =
  | 'NONE'
  | 'OCTAHEDRAL'
  | 'QUATERNION'
  | 'EXPONENTIAL'
  | 'COLOR';

export interface OfflineMeshoptDecoder {
  readonly ready: Promise<void>;
  readonly supported: boolean;
  readonly isReady: boolean;
  useWorkers(count: number): void;
  decodeVertexBuffer(
    target: Uint8Array,
    count: number,
    size: number,
    source: Uint8Array,
    filter?: MeshoptFilter,
  ): void;
  decodeIndexBuffer(
    target: Uint8Array,
    count: number,
    size: number,
    source: Uint8Array,
  ): void;
  decodeIndexSequence(
    target: Uint8Array,
    count: number,
    size: number,
    source: Uint8Array,
  ): void;
  decodeGltfBuffer(
    target: Uint8Array,
    count: number,
    size: number,
    source: Uint8Array,
    mode: MeshoptMode,
    filter?: MeshoptFilter,
  ): void;
  decodeGltfBufferAsync(
    count: number,
    size: number,
    source: Uint8Array,
    mode: MeshoptMode,
    filter?: MeshoptFilter,
  ): Promise<Uint8Array>;
  /**
   * Synchronously decodes any `EXT_meshopt_compression` /
   * `KHR_meshopt_compression` bufferViews on `glb` in-place (used by
   * `extractMeshesFromGLB` / `glbToUSDZ`). Requires `ready` to have resolved.
   */
  decodeBufferViews(
    // tslint:disable-next-line:no-any
    gltf: any,
    glb: Pick<GLBData, 'bin'>,
  ): boolean;
  /** No-op primitive hook satisfying `MeshDecoder` (meshopt operates on bufferViews). */
  decodePrimitive(gltf: unknown, primitive: unknown, bin: ArrayBuffer): void;
}

export interface EnableOfflineMeshoptOptions {
  /** Overwrite an already-configured `ThreeLiveElement.meshoptDecoder`. */
  force?: boolean;
  /** Optional Web Worker pool count (`0..8`) for async `GLTFLoader` decoding. */
  workers?: number;
}

let wasmReady = false;
let wasmFailed = false;
// tslint:disable-next-line:no-any
const rawDecoder = MeshoptDecoder as any;
const readyPromise: Promise<void> =
  rawDecoder?.supported && rawDecoder.ready
    ? Promise.resolve(rawDecoder.ready).then(() => {
        wasmReady = true;
      })
    : Promise.resolve();
// Attach a non-swallowing rejection observer so CSP WASM blocks never emit
// unhandledrejection on module import, while callers awaiting `.ready` still see it.
readyPromise.catch(() => {
  wasmFailed = true;
});

function validateMeshoptParams(
  mode: string,
  filter: string,
  byteStride: unknown,
  count: unknown,
): void {
  if (typeof count !== 'number' || !Number.isInteger(count) || count < 0) {
    throw new Error(`Invalid meshopt count: ${String(count)}`);
  }
  if (typeof byteStride !== 'number' || !Number.isInteger(byteStride) || byteStride <= 0) {
    throw new Error(`Invalid meshopt byteStride: ${String(byteStride)}`);
  }
  if (mode === 'ATTRIBUTES') {
    if (byteStride > 256 || byteStride % 4 !== 0) {
      throw new Error(
        `Invalid meshopt ATTRIBUTES byteStride ${byteStride} (must be 4..256 and multiple of 4).`,
      );
    }
  } else if (mode === 'TRIANGLES' || mode === 'INDICES') {
    if (byteStride !== 2 && byteStride !== 4) {
      throw new Error(
        `Invalid meshopt ${mode} byteStride ${byteStride} (must be 2 or 4).`,
      );
    }
    if (mode === 'TRIANGLES' && count % 3 !== 0) {
      throw new Error(
        `Invalid meshopt TRIANGLES count ${count} (must be a multiple of 3).`,
      );
    }
    if (filter !== 'NONE') {
      throw new Error(
        `Invalid meshopt filter "${filter}" for ${mode} mode (filters are only valid for ATTRIBUTES).`,
      );
    }
  } else {
    throw new Error(`Unsupported meshopt mode: "${mode}".`);
  }

  switch (filter) {
    case 'NONE':
      break;
    case 'OCTAHEDRAL':
      if (byteStride !== 4 && byteStride !== 8) {
        throw new Error(
          `Invalid meshopt OCTAHEDRAL filter byteStride ${byteStride} (must be 4 or 8).`,
        );
      }
      break;
    case 'QUATERNION':
      if (byteStride !== 8) {
        throw new Error(
          `Invalid meshopt QUATERNION filter byteStride ${byteStride} (must be 8).`,
        );
      }
      break;
    case 'EXPONENTIAL':
      if (byteStride % 4 !== 0) {
        throw new Error(
          `Invalid meshopt EXPONENTIAL filter byteStride ${byteStride} (must be multiple of 4).`,
        );
      }
      break;
    case 'COLOR':
      if (byteStride !== 4 && byteStride !== 8) {
        throw new Error(
          `Invalid meshopt COLOR filter byteStride ${byteStride} (must be 4 or 8).`,
        );
      }
      break;
    default:
      throw new Error(`Unsupported meshopt filter: "${filter}".`);
  }
}

function toUint8View(bin: ArrayBuffer | ArrayBufferView | null | undefined): Uint8Array {
  if (!bin) return new Uint8Array(0);
  if (ArrayBuffer.isView(bin)) {
    return new Uint8Array(bin.buffer, bin.byteOffset, bin.byteLength);
  }
  return new Uint8Array(bin);
}

/**
 * Decodes all `EXT_meshopt_compression` / `KHR_meshopt_compression` bufferViews
 * inside a parsed GLB (`{ gltf, bin }`) into a standard uncompressed GLB bin
 * buffer so `extractMeshesFromGLB()` and `glbToUSDZ()` work offline.
 *
 * Returns `true` if any bufferViews were decoded, or `false` if none used
 * meshopt compression.
 */
export function decodeMeshoptBufferViews(
  // tslint:disable-next-line:no-any
  gltf: any,
  glb: Pick<GLBData, 'bin'>,
): boolean {
  const bufferViews = gltf?.bufferViews;
  if (!Array.isArray(bufferViews) || bufferViews.length === 0) return false;

  const hasCompressed = bufferViews.some(
    // tslint:disable-next-line:no-any
    (bv: any) =>
      Boolean(
        bv?.extensions?.[EXT_MESHOPT] || bv?.extensions?.[KHR_MESHOPT],
      ),
  );
  if (!hasCompressed) return false;

  if (!rawDecoder?.supported || wasmFailed) {
    throw new Error(
      'Offline MeshoptDecoder is unavailable because WebAssembly is not supported or failed to instantiate.',
    );
  }
  if (!wasmReady) {
    throw new Error(
      'Offline MeshoptDecoder WebAssembly module is still initializing. Await enableOfflineMeshoptDecoder() or MeshoptDecoder.ready first.',
    );
  }

  const rawBin = toUint8View(glb.bin);
  const chunks: Uint8Array[] = [];
  const newOffsets = new Int32Array(bufferViews.length).fill(-1);
  const newLengths = new Int32Array(bufferViews.length).fill(0);
  let totalBytes = 0;

  const pushChunk = (idx: number, bytes: Uint8Array): void => {
    const pad = (4 - (totalBytes & 3)) & 3;
    if (pad > 0) {
      chunks.push(new Uint8Array(pad));
      totalBytes += pad;
    }
    if (totalBytes + bytes.byteLength > MAX_DECODED_MESHOPT_BYTES) {
      throw new Error(
        `Decoded meshopt GLB exceeds memory ceiling (${MAX_DECODED_MESHOPT_BYTES} bytes).`,
      );
    }
    newOffsets[idx] = totalBytes;
    newLengths[idx] = bytes.byteLength;
    chunks.push(bytes);
    totalBytes += bytes.byteLength;
  };

  for (let i = 0; i < bufferViews.length; i++) {
    const bv = bufferViews[i];
    if (!bv) continue;
    const ext = bv.extensions?.[EXT_MESHOPT] ?? bv.extensions?.[KHR_MESHOPT];
    if (!ext) {
      const bufIdx = bv.buffer ?? 0;
      const off = bv.byteOffset ?? 0;
      const len = bv.byteLength ?? 0;
      if (bufIdx !== 0) continue;
      if (
        !Number.isInteger(off) ||
        !Number.isInteger(len) ||
        off < 0 ||
        len < 0 ||
        off + len > rawBin.byteLength
      ) {
        throw new Error(`Invalid bufferView[${i}] byte range (${off}..${off + len}).`);
      }
      pushChunk(i, rawBin.subarray(off, off + len));
      continue;
    }

    const srcBuffer = ext.buffer ?? 0;
    if (srcBuffer !== 0) {
      throw new Error(
        `Unsupported meshopt source buffer index ${String(srcBuffer)} in bufferView[${i}] (only GLB buffer 0 is supported offline).`,
      );
    }
    const srcOffset = ext.byteOffset ?? 0;
    const srcLength = ext.byteLength ?? 0;
    if (
      !Number.isInteger(srcOffset) ||
      !Number.isInteger(srcLength) ||
      srcOffset < 0 ||
      srcLength < 0 ||
      srcOffset + srcLength > rawBin.byteLength
    ) {
      throw new Error(
        `Invalid meshopt compressed slice (${srcOffset}..${srcOffset + srcLength}) in bufferView[${i}].`,
      );
    }

    const mode = String(ext.mode ?? '');
    const filter = String(ext.filter ?? 'NONE');
    validateMeshoptParams(mode, filter, ext.byteStride, ext.count);
    const byteStride = ext.byteStride as number;
    const count = ext.count as number;

    const decodedLen = count * byteStride;
    if (
      !Number.isSafeInteger(decodedLen) ||
      decodedLen > MAX_DECODED_MESHOPT_BYTES ||
      totalBytes + decodedLen > MAX_DECODED_MESHOPT_BYTES
    ) {
      throw new Error(
        `Decoded meshopt bufferView[${i}] (${decodedLen} bytes) exceeds memory ceiling.`,
      );
    }
    const target = new Uint8Array(decodedLen);
    if (decodedLen > 0) {
      const source = rawBin.subarray(srcOffset, srcOffset + srcLength);
      rawDecoder.decodeGltfBuffer(
        target,
        count,
        byteStride,
        source,
        mode,
        filter,
      );
    }
    pushChunk(i, target);
  }

  const out = new Uint8Array(totalBytes);
  let cursor = 0;
  for (const chunk of chunks) {
    out.set(chunk, cursor);
    cursor += chunk.byteLength;
  }

  // Commit decoded bufferViews & strip meshopt extensions now that all views succeeded.
  for (let i = 0; i < bufferViews.length; i++) {
    if (newOffsets[i]! < 0) continue;
    const bv = bufferViews[i];
    bv.buffer = 0;
    bv.byteOffset = newOffsets[i]!;
    bv.byteLength = newLengths[i]!;
    if (bv.extensions) {
      delete bv.extensions[EXT_MESHOPT];
      delete bv.extensions[KHR_MESHOPT];
      if (Object.keys(bv.extensions).length === 0) {
        delete bv.extensions;
      }
    }
  }
  if (Array.isArray(gltf.buffers) && gltf.buffers[0]) {
    gltf.buffers[0].byteLength = totalBytes;
    if (gltf.buffers[0].extensions) {
      delete gltf.buffers[0].extensions[EXT_MESHOPT];
      delete gltf.buffers[0].extensions[KHR_MESHOPT];
      if (Object.keys(gltf.buffers[0].extensions).length === 0) {
        delete gltf.buffers[0].extensions;
      }
    }
    // Strip trailing unreferenced meshopt fallback buffers (`fallback: true`, no `uri`).
    const referencedBuffers = new Set<number>([0]);
    for (const bv of bufferViews) {
      if (bv && typeof bv.buffer === 'number') referencedBuffers.add(bv.buffer);
    }
    while (gltf.buffers.length > 1) {
      const lastIdx = gltf.buffers.length - 1;
      const lastBuf = gltf.buffers[lastIdx];
      const isFallback = Boolean(
        lastBuf?.extensions?.[EXT_MESHOPT]?.fallback === true ||
          lastBuf?.extensions?.[KHR_MESHOPT]?.fallback === true,
      );
      if (isFallback && !lastBuf.uri && !referencedBuffers.has(lastIdx)) {
        gltf.buffers.pop();
      } else {
        break;
      }
    }
  }
  if (Array.isArray(gltf.extensionsUsed)) {
    gltf.extensionsUsed = gltf.extensionsUsed.filter(
      (e: unknown) => e !== EXT_MESHOPT && e !== KHR_MESHOPT,
    );
    if (gltf.extensionsUsed.length === 0) delete gltf.extensionsUsed;
  }
  if (Array.isArray(gltf.extensionsRequired)) {
    gltf.extensionsRequired = gltf.extensionsRequired.filter(
      (e: unknown) => e !== EXT_MESHOPT && e !== KHR_MESHOPT,
    );
    if (gltf.extensionsRequired.length === 0) delete gltf.extensionsRequired;
  }
  glb.bin = out.buffer;
  return true;
}

/**
 * Bundled, zero-network offline `MeshoptDecoder` adapter compatible with both
 * Three.js `GLTFLoader.setMeshoptDecoder()` and Three-Live's `extractMeshesFromGLB()`
 * / `glbToUSDZ()` pipeline.
 */
export const offlineMeshoptDecoder: OfflineMeshoptDecoder = {
  get ready(): Promise<void> {
    return readyPromise;
  },
  get supported(): boolean {
    return Boolean(rawDecoder?.supported) && !wasmFailed;
  },
  get isReady(): boolean {
    return wasmReady;
  },
  useWorkers(count: number): void {
    if (!rawDecoder?.supported || typeof rawDecoder.useWorkers !== 'function') {
      return;
    }
    const clamped = Number.isFinite(count)
      ? Math.max(0, Math.min(8, Math.floor(count)))
      : 0;
    rawDecoder.useWorkers(clamped);
  },
  decodeVertexBuffer(target, count, size, source, filter = 'NONE'): void {
    rawDecoder.decodeVertexBuffer(target, count, size, source, filter);
  },
  decodeIndexBuffer(target, count, size, source): void {
    rawDecoder.decodeIndexBuffer(target, count, size, source);
  },
  decodeIndexSequence(target, count, size, source): void {
    rawDecoder.decodeIndexSequence(target, count, size, source);
  },
  decodeGltfBuffer(target, count, size, source, mode, filter = 'NONE'): void {
    rawDecoder.decodeGltfBuffer(target, count, size, source, mode, filter);
  },
  decodeGltfBufferAsync(count, size, source, mode, filter = 'NONE'): Promise<Uint8Array> {
    return rawDecoder.decodeGltfBufferAsync(count, size, source, mode, filter);
  },
  decodeBufferViews(gltf, glb): boolean {
    return decodeMeshoptBufferViews(gltf, glb);
  },
  decodePrimitive(): void {
    // Meshopt compression operates on bufferViews, not individual primitives.
  },
};

/**
 * Registers the bundled offline `MeshoptDecoder` with Three-Live's shared
 * registry (for `ThreeJsView` / `<three-live>` / `<model-viewer>` and
 * `glbToUSDZ`) and waits for its embedded WebAssembly module to initialize.
 */
export async function enableOfflineMeshoptDecoder(
  options?: EnableOfflineMeshoptOptions,
): Promise<OfflineMeshoptDecoder> {
  const reg = getSharedRegistry();
  const force = Boolean(options?.force);
  const hasHostDecoder = Boolean(reg.meshoptDecoder && reg.meshoptDecoder !== offlineMeshoptDecoder);
  if (force || !reg.meshoptDecoder) {
    reg.meshoptDecoder = offlineMeshoptDecoder;
  }
  if (force || (!hasHostDecoder && !getDecoder('meshopt'))) {
    registerDecoder('meshopt', offlineMeshoptDecoder);
  }
  if (typeof options?.workers === 'number') {
    offlineMeshoptDecoder.useWorkers(options.workers);
  }
  await offlineMeshoptDecoder.ready;
  return offlineMeshoptDecoder;
}

/**
 * Unregisters the bundled offline `MeshoptDecoder` if it is currently active.
 * Leaves host-supplied custom decoders untouched.
 */
export function disableOfflineMeshoptDecoder(): void {
  const reg = getSharedRegistry();
  if (reg.meshoptDecoder === offlineMeshoptDecoder) {
    reg.meshoptDecoder = null;
  }
  if (reg.decoders.get('meshopt') === offlineMeshoptDecoder) {
    reg.decoders.delete('meshopt');
  }
}

/** Returns `true` if the bundled offline `MeshoptDecoder` is currently registered. */
export function isOfflineMeshoptDecoderEnabled(): boolean {
  const reg = getSharedRegistry();
  return (
    reg.meshoptDecoder === offlineMeshoptDecoder ||
    reg.decoders.get('meshopt') === offlineMeshoptDecoder
  );
}

// Auto-register on import when WebAssembly is supported and the host has not
// already provided a custom decoder.
(() => {
  if (!rawDecoder?.supported) return;
  const reg = getSharedRegistry();
  if (reg.meshoptDecoder || getDecoder('meshopt')) return;
  reg.meshoptDecoder = offlineMeshoptDecoder;
  registerDecoder('meshopt', offlineMeshoptDecoder);
})();

export {MeshoptDecoder};
export default offlineMeshoptDecoder;
