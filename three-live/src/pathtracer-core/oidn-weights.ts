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
 * @fileoverview Verified, cached Open Image Denoise (OIDN) weight loading.
 *
 * The WebGPU backend denoises with OIDN's guided HDR UNet
 * (`rt_hdr_alb_nrm.tza`, Apache-2.0, from the RenderKit `oidn-weights`
 * release mirrored on npm). Weights are never bundled: they are fetched on the
 * first denoised photo, verified against a pinned SHA-256 when the default URL
 * is used, and cached per URL for the page lifetime so later photos neither
 * re-download nor re-hash them.
 */

// tslint:disable:no-any `oidn-webgpu` UNet + WebGPU device objects.

declare const THREE_LIVE_DEFAULT_DECODER_LOCATIONS: boolean | undefined;

/**
 * CDN defaults follow the same build switch as the Draco/KTX2 decoder CDNs
 * (`THREE_LIVE_DEFAULT_DECODER_LOCATIONS: false` -> no third-party default;
 * hosts must configure a weights URL to enable OIDN).
 */
const cdnDefaultsOn =
  typeof THREE_LIVE_DEFAULT_DECODER_LOCATIONS === 'undefined' || THREE_LIVE_DEFAULT_DECODER_LOCATIONS !== false;

/** Pinned weights release (npm mirror of RenderKit/oidn-weights). */
export const OIDN_WEIGHTS_VERSION = '2.3.0-1';
/** Default guided HDR weights (noisy albedo + normal aux, matches the tracer's aux output). */
export const DEFAULT_OIDN_WEIGHTS_URL = `https://cdn.jsdelivr.net/npm/oidn-weights@${OIDN_WEIGHTS_VERSION}/rt_hdr_alb_nrm.tza`;
/** Faster, smaller (640 KB) variant of the default weights. */
export const SMALL_OIDN_WEIGHTS_URL = `https://cdn.jsdelivr.net/npm/oidn-weights@${OIDN_WEIGHTS_VERSION}/rt_hdr_alb_nrm_small.tza`;

/** SHA-256 (hex) of the pinned CDN weight files. */
export const OIDN_WEIGHTS_SHA256: Readonly<Record<string, string>> = {
  [DEFAULT_OIDN_WEIGHTS_URL]: 'e586ef2ff48d7fbb7611986405220ed8fc5c13ca79bfc40be4dc742fbf959e1a',
  [SMALL_OIDN_WEIGHTS_URL]: '980ea307e7825cae23ed8b1addf8de62ece84b61094795a5631ebf1c91b2e1a7',
};

/** The default weights URL for this build ('' when CDN defaults are disabled). */
export function defaultOidnWeightsUrl(): string {
  return cdnDefaultsOn && typeof document !== 'undefined' ? DEFAULT_OIDN_WEIGHTS_URL : '';
}

/** Upper bound on a weights download (the largest OIDN model is ~7.7 MB). */
const MAX_WEIGHTS_BYTES = 32 * 1024 * 1024;
/** A stalled download (captive portal, black-holed proxy) fails after this long. */
export const OIDN_WEIGHTS_TIMEOUT_MS = 30000;

export type InitUNetFromBuffer = (buffer: ArrayBuffer, backend?: {device?: any}, options?: any) => Promise<any>;

export interface OidnWeightsLoaderDeps {
  readonly initUNetFromBuffer: InitUNetFromBuffer;
  readonly fetch?: (url: string, init?: RequestInit) => Promise<Response>;
  readonly digest?: (data: ArrayBuffer) => Promise<ArrayBuffer>;
  readonly timeoutMs?: number;
}

function toHex(buf: ArrayBuffer): string {
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Builds an `initUNetFromURL`-compatible loader (the `(url, {device}, options)`
 * contract `OIDNDenoiser` calls) that fails on HTTP errors, verifies pinned
 * hashes, and caches the downloaded bytes per URL.
 */
export function createOidnWeightsLoader(deps: OidnWeightsLoaderDeps) {
  const cache = new Map<string, Promise<ArrayBuffer>>();
  const doFetch = deps.fetch ?? ((url: string, init?: RequestInit) => fetch(url, init));
  const digest =
    deps.digest ??
    ((data: ArrayBuffer) => {
      const subtle = (globalThis as any).crypto?.subtle;
      if (!subtle) throw new Error('OIDN weights: SubtleCrypto is unavailable to verify the download.');
      return subtle.digest('SHA-256', data) as Promise<ArrayBuffer>;
    });

  const timeoutMs = deps.timeoutMs ?? OIDN_WEIGHTS_TIMEOUT_MS;
  const download = async (url: string): Promise<ArrayBuffer> => {
    const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        ac?.abort();
        reject(new Error(`OIDN weights: download timed out after ${Math.round(timeoutMs / 1000)}s for ${url}`));
      }, timeoutMs);
    });
    try {
      return await Promise.race([fetchAndVerify(url, ac?.signal), timeout]);
    } finally {
      clearTimeout(timer);
    }
  };

  const fetchAndVerify = async (url: string, signal: AbortSignal | undefined): Promise<ArrayBuffer> => {
    const res = await doFetch(url, {credentials: 'omit', mode: 'cors', signal});
    if (!res.ok) throw new Error(`OIDN weights: HTTP ${res.status} for ${url}`);
    const declared = Number(res.headers?.get?.('content-length'));
    if (Number.isFinite(declared) && declared > MAX_WEIGHTS_BYTES) {
      throw new Error(`OIDN weights: ${declared} bytes exceeds the ${MAX_WEIGHTS_BYTES}-byte cap for ${url}`);
    }
    const buf = await res.arrayBuffer();
    if (!(buf.byteLength > 0) || buf.byteLength > MAX_WEIGHTS_BYTES) {
      throw new Error(`OIDN weights: unexpected size ${buf.byteLength} bytes for ${url}`);
    }
    const expected = OIDN_WEIGHTS_SHA256[url];
    if (expected) {
      const actual = toHex(await digest(buf));
      if (actual !== expected) throw new Error(`OIDN weights: SHA-256 mismatch for ${url}`);
    }
    return buf;
  };

  const weights = (url: string): Promise<ArrayBuffer> => {
    let p = cache.get(url);
    if (!p) {
      p = download(url);
      cache.set(url, p);
      // Failed downloads are retried on the next photo.
      p.catch(() => {
        if (cache.get(url) === p) cache.delete(url);
      });
    }
    return p;
  };

  const initUNetFromURL = async (url: string, backend?: {device?: any}, options?: any): Promise<any> => {
    const buf = await weights(url);
    // Hand each UNet its own copy: parsing may retain or detach the buffer.
    return deps.initUNetFromBuffer(buf.slice(0), backend, options);
  };
  return {initUNetFromURL, weights, cache};
}
