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
 * @fileoverview Default decoder / loader locations, matching
 * `<model-viewer>` v4.4.0 (`features/loading.ts`).
 *
 * The defaults apply only in browser contexts (`document` exists), so Node /
 * headless tooling never reaches out to a CDN by default.
 *
 * Builds that must never contact a third-party CDN set the esbuild define
 * `THREE_LIVE_DEFAULT_DECODER_LOCATIONS=false` (for example
 * `THREE_LIVE_DEFAULT_DECODER_LOCATIONS=false npm run build`); every default is
 * then empty and decoders load only from locations the host sets. The define
 * must be passed by every bundler that compiles this file (for example a
 * google3 BUILD rule); when it is missing (plain `tsc`, or the published ESM
 * with the defaults already inlined) the defaults stay on.
 */

import {getSharedRegistry} from './plugin';

declare const THREE_LIVE_DEFAULT_DECODER_LOCATIONS: boolean | undefined;

const on =
  typeof THREE_LIVE_DEFAULT_DECODER_LOCATIONS === 'undefined' ||
  THREE_LIVE_DEFAULT_DECODER_LOCATIONS !== false;

/** Upstream `<model-viewer>` default `dracoDecoderLocation`. */
export const DRACO_CDN = on
  ? 'https://www.gstatic.com/draco/versioned/decoders/1.5.6/'
  : '';
/** Upstream `<model-viewer>` default `ktx2TranscoderLocation`. */
export const KTX2_CDN = on
  ? 'https://www.gstatic.com/basis-universal/versioned/1.50.0-three-r183/'
  : '';
/** Upstream `<model-viewer>` default `lottieLoaderLocation`. */
export const LOTTIE_CDN = on
  ? 'https://cdn.jsdelivr.net/npm/three@0.149.0/examples/jsm/loaders/LottieLoader.js'
  : '';

/** `url` in browser contexts, `''` elsewhere (Node / headless tooling). */
function browserDefault(url: string): string {
  return typeof document === 'undefined' ? '' : url;
}

/** Default `dracoDecoderLocation` for this context. */
export function defaultDracoDecoderLocation(): string {
  return browserDefault(DRACO_CDN);
}

/** Default `ktx2TranscoderLocation` for this context. */
export function defaultKtx2TranscoderLocation(): string {
  return browserDefault(KTX2_CDN);
}

/** Default `lottieLoaderLocation` for this context. */
export function defaultLottieLoaderLocation(): string {
  return browserDefault(LOTTIE_CDN);
}

/**
 * Effective Draco decoder directory: `dracoDecoderPath` /
 * `dracoDecoderLocation` when set (`''` opts out), else the default.
 */
export function resolveDracoDecoderLocation(): string {
  return (
    getSharedRegistry().dracoDecoderPath ?? defaultDracoDecoderLocation()
  ).trim();
}

/** Effective KTX2 transcoder directory (host-set, else the default). */
export function resolveKtx2TranscoderLocation(): string {
  return (
    getSharedRegistry().ktx2TranscoderPath ?? defaultKtx2TranscoderLocation()
  ).trim();
}
