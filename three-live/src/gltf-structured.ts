/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Feeds in-memory `GLBData` (`{gltf, bin}`) straight to
 * `GLTFLoader` without packing a `.glb`.
 *
 * `GLTFLoader.parse()` already accepts a parsed glTF JSON object; the only
 * thing it can't do on its own is find the binary body, which normally comes
 * from the GLB container. A tiny parser plugin answers `loadBuffer(0)` with
 * `glbData.bin`, so every other part of loading (materials,
 * extensions, meshopt / Draco / KTX2 decoders, variants, animation) is still
 * stock `GLTFLoader`.
 */

import type * as THREE from 'three';
import {
  ClampToEdgeWrapping as _T_ClampToEdgeWrapping,
  DataTexture as _T_DataTexture,
  LinearFilter as _T_LinearFilter,
  LinearMipmapLinearFilter as _T_LinearMipmapLinearFilter,
  MirroredRepeatWrapping as _T_MirroredRepeatWrapping,
  RGBAFormat as _T_RGBAFormat,
  RepeatWrapping as _T_RepeatWrapping,
  UnsignedByteType as _T_UnsignedByteType,
} from 'three';
const THREE = {
  ClampToEdgeWrapping: _T_ClampToEdgeWrapping,
  DataTexture: _T_DataTexture,
  LinearFilter: _T_LinearFilter,
  LinearMipmapLinearFilter: _T_LinearMipmapLinearFilter,
  MirroredRepeatWrapping: _T_MirroredRepeatWrapping,
  RGBAFormat: _T_RGBAFormat,
  RepeatWrapping: _T_RepeatWrapping,
  UnsignedByteType: _T_UnsignedByteType,
};
import type {GLTF, GLTFLoader} from 'three/examples/jsm/loaders/GLTFLoader.js';
import {type GLBData, packGLBDataToArrayBuffer} from './glb-utils';

const PLUGIN_NAME = 'THREE_LIVE_in_memory_bin';

/** glTF JSON object -> its binary body, for the parse currently in flight. */
const pendingBins = new WeakMap<object, ArrayBuffer>();
/** glTF JSON object -> raw RGBA8 images (structured sandbox payloads). */
const pendingRawImages = new WeakMap<object, NonNullable<GLBData['rawImages']>>();

const WRAP: Record<number, THREE.Wrapping> = {
  33071: THREE.ClampToEdgeWrapping,
  33648: THREE.MirroredRepeatWrapping,
  10497: THREE.RepeatWrapping,
};
const patchedLoaders = new WeakSet<GLTFLoader>();

function ensurePlugin(loader: GLTFLoader): void {
  if (patchedLoaders.has(loader)) return;
  patchedLoaders.add(loader);
  // tslint:disable-next-line:no-any GLTFParser is not exported by three.
  loader.register((parser: any) => {
    // Answer `buffer 0` (the GLB body slot) from memory for this parse only.
    // Everything that reads binary data (buffer views, accessors, images,
    // meshopt / Draco) goes through `loadBuffer`, so this one hook covers it.
    const bin = pendingBins.get(parser.json);
    if (bin && typeof parser.loadBuffer === 'function') {
      const original = parser.loadBuffer.bind(parser);
      parser.loadBuffer = (index: number) =>
        index === 0 && parser.json?.buffers?.[0]?.uri === undefined
          ? Promise.resolve(bin)
          : original(index);
    }
    return {
      name: PLUGIN_NAME,
      // Raw RGBA8 images (no `uri`) become DataTextures; GLTFLoader then
      // applies color space, UV transforms, and material slots as usual.
      loadTexture(textureIndex: number) {
        const raw = pendingRawImages.get(parser.json);
        const texDef = parser.json?.textures?.[textureIndex];
        const image = raw && texDef ? raw[texDef.source] : undefined;
        if (!image) return null;
        const texture = new THREE.DataTexture(
          image.data,
          image.width,
          image.height,
          THREE.RGBAFormat,
          THREE.UnsignedByteType,
        );
        const sampler = parser.json.samplers?.[texDef.sampler] ?? {};
        texture.wrapS = WRAP[sampler.wrapS] ?? THREE.RepeatWrapping;
        texture.wrapT = WRAP[sampler.wrapT] ?? THREE.RepeatWrapping;
        texture.magFilter = THREE.LinearFilter;
        texture.minFilter = THREE.LinearMipmapLinearFilter;
        texture.generateMipmaps = true;
        texture.flipY = false;
        texture.needsUpdate = true;
        return Promise.resolve(texture);
      },
    };
  });
}

/**
 * True when `glbData` can be parsed in memory: it has a GLB-style body
 * (`buffers[0]` without a `uri`). Raw RGBA8 images are uploaded directly.
 */
export function canParseInMemory(glbData: GLBData): boolean {
  const gltf = glbData?.gltf;
  if (!gltf || typeof gltf !== 'object' || !(glbData.bin instanceof ArrayBuffer)) {
    return false;
  }
  const buffers = gltf.buffers;
  return !Array.isArray(buffers) || buffers.length === 0 || buffers[0]?.uri === undefined;
}

/**
 * Parses `glbData` with `loader`, skipping GLB packing and JSON re-parsing when
 * possible ({@link canParseInMemory}); otherwise packs a `.glb` first.
 *
 * `GLTFLoader` may annotate the JSON object it is given (for example
 * `isBone` on joint nodes), exactly as it does for its own parsed JSON.
 */
export function parseGLBDataWithLoader(
  loader: GLTFLoader,
  glbData: GLBData,
  path = '',
): Promise<GLTF> {
  if (!canParseInMemory(glbData)) {
    return new Promise((resolve, reject) =>
      loader.parse(packGLBDataToArrayBuffer(glbData), path, resolve, reject),
    );
  }
  ensurePlugin(loader);
  const json = glbData.gltf;
  pendingBins.set(json, glbData.bin);
  if (glbData.rawImages?.length) pendingRawImages.set(json, glbData.rawImages);
  return new Promise<GLTF>((resolve, reject) =>
    // tslint:disable-next-line:no-any GLTFLoader.parse accepts a JSON object.
    loader.parse(json as any, path, resolve, reject),
  ).finally(() => {
    pendingBins.delete(json);
    pendingRawImages.delete(json);
  });
}
