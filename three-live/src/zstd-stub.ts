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
 * @fileoverview Stand-in for `three/examples/jsm/libs/zstddec.module.js` in the
 * `three-live-viewer.min.js` build of `KTX2Loader` (see `scripts/build.js`).
 *
 * `KTX2Loader` only uses Zstandard on the main thread for raw (non-Basis)
 * vkFormat textures. `KHR_texture_basisu` ETC1S / UASTC textures, including
 * UASTC + Zstandard, are transcoded in the Basis worker and never reach this
 * class. Leaving out the decoder saves ~17 KB gzip.
 */

/** Error thrown when a raw vkFormat KTX2 texture needs Zstandard. */
export const ZSTD_UNAVAILABLE_MESSAGE =
  'This KTX2 texture uses Zstandard supercompression on a raw (non-Basis) ' +
  'vkFormat, which the KTX2 loader built into three-live-viewer leaves out. ' +
  'Set ThreeLiveElement.ktx2Loader (also ModelViewerElement.ktx2Loader) to a ' +
  'full KTX2Loader from "three/examples/jsm/loaders/KTX2Loader.js". ' +
  'ModelViewerElement.ktx2TranscoderLocation only sets the Basis transcoder ' +
  'directory and does not add Zstandard.';

/** Minimal `ZSTDDecoder`: `init()` resolves so the load fails fast in `decode()`. */
export class ZSTDDecoder {
  init(): Promise<void> {
    return Promise.resolve();
  }

  decode(): Uint8Array {
    throw new Error(ZSTD_UNAVAILABLE_MESSAGE);
  }
}
