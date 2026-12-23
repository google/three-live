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
 * @fileoverview Unit tests for PR B caching (`ThreeLiveElement.modelCacheSize`
 * page-wide LRU with in-flight coalescing + abort isolation + context-pool
 * rehydrate reuse, plus Layer 1 decoded HDR payload LRU and Layer 2
 * per-renderer GPU PMREM & skybox LRU caches).
 */

import * as THREE from 'three';
import {
  BoundedLruCache,
  DEFAULT_ENV_CACHE_BYTES,
  DEFAULT_ENV_CACHE_SIZE,
  DEFAULT_MODEL_CACHE_BYTES,
  DEFAULT_MODEL_CACHE_SIZE,
  fetchCachedModelBuffer,
  getModelByteCacheStore,
  installResourceCache,
  resolveCacheKey,
} from '../src/resource-lru-cache';
import {
  clearEnvironmentPayloadCache,
  tryLoadEnvironmentTexture,
} from '../src/rgbe-env';
import {ThreeJsView} from '../src/three-js-view';
import {ThreeLiveElement} from '../src/three-live-element';
import {createHeadlessFallbackRenderer} from '../src/three-renderer-backend';

installResourceCache();

let passed = 0;
let failed = 0;

function check(cond: unknown, msg: string): void {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error('FAIL:', msg);
  }
}

/** Builds a minimal valid uncompressed 2x1 Radiance RGBE `.hdr` buffer. */
function makeMinimalHdr(rByte: number): ArrayBuffer {
  const header = '#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 1 +X 2\n';
  const hdr = new Uint8Array(header.length + 8);
  for (let i = 0; i < header.length; i++) hdr[i] = header.charCodeAt(i);
  hdr.set([rByte, 128, 128, 128, rByte, 128, 128, 128], header.length);
  return hdr.buffer;
}

/** Builds a minimal valid glTF 2.0 `.glb` buffer. */
function makeMinimalGlbBytes(tag = 'A'): ArrayBuffer {
  const jsonStr = JSON.stringify({
    asset: {version: '2.0'},
    scene: 0,
    scenes: [{nodes: [0]}],
    nodes: [{name: tag}],
  });
  const enc = new TextEncoder().encode(jsonStr);
  const pad = (4 - (enc.byteLength % 4)) % 4;
  const chunkLen = enc.byteLength + pad;
  const total = 12 + 8 + chunkLen;
  const buf = new ArrayBuffer(total);
  const dv = new DataView(buf);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, total, true);
  dv.setUint32(12, chunkLen, true);
  dv.setUint32(16, 0x4e4f534a, true);
  const u8 = new Uint8Array(buf);
  u8.set(enc, 20);
  for (let i = 0; i < pad; i++) u8[20 + enc.byteLength + i] = 0x20;
  return buf;
}

function makeFakeResponse(
  buf: ArrayBuffer,
  opts: {status?: number; cacheControl?: string} = {},
): Response {
  const status = opts.status ?? 200;
  const headers = new Map<string, string>();
  if (opts.cacheControl) headers.set('cache-control', opts.cacheControl);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get(k: string) {
        return headers.get(k.toLowerCase()) ?? null;
      },
    },
    arrayBuffer: async () => buf.slice(0),
  } as unknown as Response;
}

function makeViewWithSpyPmrem() {
  const container = {
    clientWidth: 320,
    clientHeight: 240,
    hasAttribute: (n: string) => n === 'capabilities',
    getAttribute: (n: string) => (n === 'capabilities' ? 'remote_content network' : null),
    addEventListener() {},
    removeEventListener() {},
  } as unknown as HTMLElement;
  const canvas = {
    width: 320,
    height: 240,
    clientWidth: 320,
    clientHeight: 240,
    style: {},
    getContext: () => null,
    addEventListener() {},
    removeEventListener() {},
    getBoundingClientRect: () => ({width: 320, height: 240, left: 0, top: 0}),
  } as unknown as HTMLCanvasElement;
  const view = new ThreeJsView(container, canvas, {
    autoStart: false,
    backendFactory: (c: HTMLCanvasElement) => ({
      renderer: createHeadlessFallbackRenderer(c, null),
      ready: Promise.resolve(),
      backendType: 'webgl2',
    }),
    // tslint:disable-next-line:no-any
  } as any);
  const createdTargets: Array<{id: number; disposed: number; texture: THREE.Texture}> = [];
  let bakeCount = 0;
  // tslint:disable-next-line:no-any
  (view as any).pmremGenerator = {
    fromEquirectangular(_tex: THREE.Texture) {
      bakeCount++;
      const rt = {
        id: bakeCount,
        disposed: 0,
        texture: new THREE.Texture(),
        dispose() {
          this.disposed++;
          this.texture.dispose();
        },
      };
      createdTargets.push(rt);
      return rt;
    },
    dispose() {},
  };
  return {
    view,
    getBakeCount: () => bakeCount,
    createdTargets,
  };
}

function deferred<T>() {
  let resolve!: (v: T | PromiseLike<T>) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return {promise, resolve, reject};
}

async function run(): Promise<void> {
  const origFetch = globalThis.fetch;
  const origCacheSize = ThreeLiveElement.modelCacheSize;
  try {
    // 1. BoundedLruCache contract
    {
      check(DEFAULT_MODEL_CACHE_SIZE === 5, 'default modelCacheSize is 5');
      check(DEFAULT_MODEL_CACHE_BYTES === 128 * 1024 * 1024, 'default model byte budget is 128 MiB');
      check(DEFAULT_ENV_CACHE_SIZE === 4, 'default env cache size is 4');
      check(DEFAULT_ENV_CACHE_BYTES === 64 * 1024 * 1024, 'default env byte budget is 64 MiB');

      const evicted: string[] = [];
      const lru = new BoundedLruCache<string>(3, 10, (v, k) => {
        evicted.push(`${k}:${v}`);
        if (k === 'thrower') throw new Error('dispose error');
      });
      check(lru.set('a', 'A', 4), 'inserts a');
      check(lru.set('b', 'B', 4), 'inserts b');
      check(lru.get('a') === 'A', 'get refreshes a so b becomes LRU');
      check(lru.set('c', 'C', 4), 'inserts c within byte cap by evicting b');
      check(evicted.length === 1 && evicted[0] === 'b:B', 'evicted LRU entry b');
      check(lru.bytes === 8 && lru.size === 2, 'accurate accounting after byte eviction');

      check(!lru.set('huge', 'H', 11), 'skips oversized entry (> maxBytes)');
      check(lru.size === 2 && lru.bytes === 8, 'oversized entry does not evict warm entries');

      // Pin protects active entry on shrink; unpinned insert when full returns false without firing onEvict.
      lru.set('d', 'D', 2);
      lru.setMaxEntries(1, (_v, k) => k === 'a');
      check(lru.size === 1 && lru.get('a') === 'A', 'pin predicate preserves active entry');
      const evLenBefore = evicted.length;
      check(!lru.set('unpinned', 'U', 1, (_v, k) => k === 'a'), 'unpinned insert returns false when all entries pinned');
      check(evicted.length === evLenBefore, 'un-stored insert never triggers onEvict');

      // Throwing onEvict must not corrupt accounting.
      lru.setMaxEntries(3);
      lru.set('thrower', 'T', 2);
      lru.clear();
      check(lru.size === 0 && lru.bytes === 0, 'clear resets size/bytes even when onEvict throws');

      // Zero disables and clears.
      lru.setMaxEntries(0);
      check(!lru.set('x', 'X', 1) && lru.size === 0, 'maxEntries=0 rejects new inserts');
      check(
        resolveCacheKey('https://example.com/a.glb', 'same-origin') !==
          resolveCacheKey('https://example.com/a.glb', 'include'),
        'cache key namespaces credentials mode',
      );
    }

    // 2. modelCacheSize LRU: coalescing, abort isolation, negative cache skip, no-store, defensive copy, shrink & clear
    {
      ThreeLiveElement.modelCacheSize = 5;
      ThreeLiveElement.clearModelCache();

      let fetches = 0;
      const signals: Array<AbortSignal | undefined> = [];
      let gate = deferred<Response>();
      const payload = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]).buffer;

      globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
        fetches++;
        signals.push(init?.signal ?? undefined);
        return gate.promise;
      }) as typeof fetch;

      // 3 concurrent callers coalesce into 1 fetch; aborting caller 1 does NOT cancel callers 2 & 3!
      const ac1 = new AbortController();
      const ac2 = new AbortController();
      const p1 = fetchCachedModelBuffer('https://cdn.example/house.glb', 'same-origin', ac1.signal);
      const p2 = fetchCachedModelBuffer('https://cdn.example/house.glb', 'same-origin', ac2.signal);
      const p3 = fetchCachedModelBuffer('https://cdn.example/house.glb', 'same-origin');
      check(fetches === 1, '3 concurrent loads of same URL coalesce into 1 fetch');

      ac1.abort(new Error('caller1 aborted'));
      let c1Rejected = false;
      try {
        await p1;
      } catch {
        c1Rejected = true;
      }
      check(c1Rejected, 'aborted coalesced caller rejects immediately');
      check(signals[0]?.aborted === false, 'aborting 1 of 3 waiters does not abort shared fetch');

      gate.resolve(makeFakeResponse(payload));
      const [b2, b3] = await Promise.all([p2, p3]);
      check(b2.byteLength === 8 && b3.byteLength === 8 && b2 !== b3, 'coalesced callers get distinct ArrayBuffers');
      // Mutating caller buffer must NOT corrupt cached bytes.
      new Uint8Array(b2)[0] = 255;
      const b4 = await fetchCachedModelBuffer('https://cdn.example/house.glb', 'same-origin');
      check(fetches === 1 && new Uint8Array(b4)[0] === 1, 'cache hit skips fetch and returns uncorrupted defensive copy');

      // Aborting synchronously inside cache-hit onProgress must still reject!
      const acHit = new AbortController();
      let hitAborted = false;
      try {
        await fetchCachedModelBuffer('https://cdn.example/house.glb', 'same-origin', acHit.signal, () => {
          acHit.abort();
        });
      } catch {
        hitAborted = true;
      }
      check(hitAborted, 'abort inside cache-hit onProgress rejects instead of resolving');

      // Different credentials mode misses cache (no cross-contamination).
      gate = deferred<Response>();
      gate.resolve(makeFakeResponse(new Uint8Array([9, 9]).buffer));
      const bCred = await fetchCachedModelBuffer('https://cdn.example/house.glb', 'include');
      check(fetches === 2 && new Uint8Array(bCred)[0] === 9, 'credentials="include" is isolated from "same-origin"');

      // Aborting ALL waiters aborts underlying fetch AND never caches even if transport ignores abort!
      gate = deferred<Response>();
      const acSolo = new AbortController();
      const pSolo = fetchCachedModelBuffer('https://cdn.example/cancel.glb', 'same-origin', acSolo.signal);
      const soloSig = signals[signals.length - 1];
      acSolo.abort();
      await pSolo.catch(() => {});
      check(soloSig?.aborted === true, 'aborting the last waiter aborts the underlying shared fetch');
      gate.resolve(makeFakeResponse(new Uint8Array([0]).buffer));
      await new Promise((r) => setTimeout(r, 0));
      check(
        getModelByteCacheStore().cache.get(resolveCacheKey('https://cdn.example/cancel.glb', 'same-origin')) === undefined,
        'aborted fetch never populates cache even if transport ignores AbortSignal',
      );

      // Synchronous throw from fetch() must NOT permanently pin a dead entry in inFlight!
      let syncAttempt = 0;
      globalThis.fetch = ((() => {
        syncAttempt++;
        if (syncAttempt === 1) throw new TypeError('sync fetch boom');
        return Promise.resolve(makeFakeResponse(payload));
      }) as unknown) as typeof fetch;
      let syncThrew = false;
      try {
        await fetchCachedModelBuffer('https://cdn.example/sync-throw.glb', 'same-origin');
      } catch {
        syncThrew = true;
      }
      const afterSync = await fetchCachedModelBuffer('https://cdn.example/sync-throw.glb', 'same-origin');
      check(syncThrew && syncAttempt === 2 && afterSync.byteLength === 8, 'sync fetch() throw cleans up inFlight');

      // Failed HTTP response is never negative-cached.
      let attempt = 0;
      globalThis.fetch = (async () => {
        attempt++;
        if (attempt === 1) return makeFakeResponse(new ArrayBuffer(0), {status: 503});
        return makeFakeResponse(payload);
      }) as typeof fetch;
      let errMsg = '';
      try {
        await fetchCachedModelBuffer(
          'https://cdn.example/flaky.glb',
          'same-origin',
          undefined,
          undefined,
          (s) => `Failed to load "flaky.glb": HTTP ${s}`,
        );
      } catch (e) {
        errMsg = (e as Error).message;
      }
      check(errMsg === 'Failed to load "flaky.glb": HTTP 503', 'preserves custom HTTP error message');
      const retryBuf = await fetchCachedModelBuffer('https://cdn.example/flaky.glb', 'same-origin');
      check(attempt === 2 && retryBuf.byteLength === 8, 'HTTP error is not negative-cached');

      // Cache-Control: no-store is never cached, while substring 'foo-no-store' IS cached.
      let nsCount = 0;
      globalThis.fetch = (async (u: string | URL | Request) => {
        nsCount++;
        const cc = String(u).includes('substring') ? 'foo-no-store, max-age=60' : 'private, no-store';
        return makeFakeResponse(payload, {cacheControl: cc});
      }) as typeof fetch;
      await fetchCachedModelBuffer('https://cdn.example/secret.glb', 'same-origin');
      await fetchCachedModelBuffer('https://cdn.example/secret.glb', 'same-origin');
      check(nsCount === 2, 'Cache-Control: no-store bypasses cache storage');
      nsCount = 0;
      await fetchCachedModelBuffer('https://cdn.example/substring.glb', 'same-origin');
      await fetchCachedModelBuffer('https://cdn.example/substring.glb', 'same-origin');
      check(nsCount === 1, 'non-directive foo-no-store token is still cached');

      // clearModelCache() during in-flight fetch prevents stale repopulation!
      ThreeLiveElement.clearModelCache();
      const staleGate = deferred<Response>();
      globalThis.fetch = (async () => staleGate.promise) as typeof fetch;
      const pStale = fetchCachedModelBuffer('https://cdn.example/stale.glb', 'same-origin');
      ThreeLiveElement.clearModelCache();
      staleGate.resolve(makeFakeResponse(payload));
      await pStale;
      check(getModelByteCacheStore().cache.size === 0, 'clearModelCache() prevents pre-clear in-flight fetch from repopulating');

      // Dynamic shrink & modelCacheSize=0 & NaN ignored.
      let seqFetches = 0;
      globalThis.fetch = (async () => {
        seqFetches++;
        return makeFakeResponse(payload);
      }) as typeof fetch;
      ThreeLiveElement.modelCacheSize = 5;
      ThreeLiveElement.modelCacheSize = Number.NaN;
      check(ThreeLiveElement.modelCacheSize === 5, 'modelCacheSize ignores NaN');
      for (let i = 0; i < 4; i++) {
        await fetchCachedModelBuffer(`https://cdn.example/m${i}.glb`, 'same-origin');
      }
      check(getModelByteCacheStore().cache.size === 4, 'caches 4 models under size=5');
      ThreeLiveElement.modelCacheSize = 2;
      check(getModelByteCacheStore().cache.size === 2, 'shrinking modelCacheSize evicts oldest entries');
      seqFetches = 0;
      await fetchCachedModelBuffer('https://cdn.example/m3.glb', 'same-origin');
      await fetchCachedModelBuffer('https://cdn.example/m0.glb', 'same-origin');
      check(seqFetches === 1, 'm3 stayed warm after shrink while oldest m0 was evicted');
      ThreeLiveElement.modelCacheSize = 0;
      check(getModelByteCacheStore().cache.size === 0, 'modelCacheSize=0 clears cache');
      seqFetches = 0;
      await fetchCachedModelBuffer('https://cdn.example/m3.glb', 'same-origin');
      await fetchCachedModelBuffer('https://cdn.example/m3.glb', 'same-origin');
      check(seqFetches === 2, 'modelCacheSize=0 disables caching');

      // Simulate context-pool eviction + rehydrate reload through ThreeLiveElement.loadModel = 1 fetch!
      ThreeLiveElement.modelCacheSize = 5;
      ThreeLiveElement.clearModelCache();
      let glbFetches = 0;
      const glbBuf = makeMinimalGlbBytes('House');
      globalThis.fetch = (async () => {
        glbFetches++;
        return makeFakeResponse(glbBuf);
      }) as typeof fetch;
      // tslint:disable-next-line:no-any
      const makeMockEl = (caps: string | null = 'remote_content network'): any => {
        const el = new ThreeLiveElement() as any;
        el.getAttribute = (name: string) => (name === 'capabilities' ? caps : null);
        el.hasAttribute = (name: string) => name === 'capabilities' && caps !== null;
        el.setAttribute = () => {};
        el.removeAttribute = () => {};
        el.dispatchEvent = () => true;
        el.viewer = {
          async loadGLBData() {},
          render() {},
          clearScene() {},
          dispose() {},
          getModel: () => null,
          getBoundingBox: () => null,
          getAnimations: () => [],
          getAvailableVariants: () => [],
        };
        return el;
      };
      const el = makeMockEl();
      await el.loadModel('https://cdn.example/rehydrate_house.glb');
      // Context pool evicts viewer (destroys GPU) and rehydrates with fresh viewer -> loadModel re-runs.
      el.viewer = makeMockEl().viewer;
      await el.loadModel('https://cdn.example/rehydrate_house.glb');
      check(glbFetches === 1, 'context-pool rehydrate reload hits model LRU cache (1 fetch, not 2)');
      // Element without remote_content capability is STILL denied even when URL is warm in cache.
      let denied = false;
      try {
        await makeMockEl(null).loadModel('https://cdn.example/rehydrate_house.glb');
      } catch {
        denied = true;
      }
      check(denied && glbFetches === 1, 'capability denial still fires before warm model cache hit');
    }

    // 3. Layer 1 decoded HDR payload LRU (rgbe-env.ts) + Layer 2 per-renderer GPU PMREM & skybox LRU
    {
      clearEnvironmentPayloadCache();
      let hdrFetches = 0;
      const hdrGates = new Map<string, ReturnType<typeof deferred<Response>>>();
      globalThis.fetch = (async (url: string | URL | Request) => {
        const u = String(url);
        hdrFetches++;
        const custom = hdrGates.get(u);
        if (custom) return custom.promise;
        const code = u.charCodeAt(u.length - 5) & 0xff;
        return makeFakeResponse(makeMinimalHdr(code));
      }) as typeof fetch;

      // Concurrent loads of same .hdr coalesce to 1 fetch & yield distinct DataTexture instances.
      const g = deferred<Response>();
      hdrGates.set('https://cdn.example/a.hdr', g);
      const tp1 = tryLoadEnvironmentTexture('https://cdn.example/a.hdr', false);
      const tp2 = tryLoadEnvironmentTexture('https://cdn.example/a.hdr', false);
      check(hdrFetches === 1, 'concurrent HDR environment fetches coalesce to 1 fetch');
      g.resolve(makeFakeResponse(makeMinimalHdr(200)));
      const [tx1, tx2] = await Promise.all([tp1, tp2]);
      hdrGates.delete('https://cdn.example/a.hdr');
      check(tx1 !== null && tx2 !== null && tx1 !== tx2, 'each caller receives an independent DataTexture');
      tx1?.dispose();
      tx2?.dispose();

      // Per-renderer PMREM cache: envA -> envB -> envA -> 'neutral' -> envA bakes each URL ONCE!
      ThreeLiveElement.clearEnvironmentCache();
      hdrFetches = 0;
      const h1 = makeViewWithSpyPmrem();
      await h1.view.setEnvironmentImage('https://cdn.example/studioA.hdr');
      await h1.view.setEnvironmentImage('https://cdn.example/studioB.hdr');
      await h1.view.setEnvironmentImage('https://cdn.example/studioA.hdr');
      await h1.view.setEnvironmentImage('neutral');
      await h1.view.setEnvironmentImage('https://cdn.example/studioA.hdr');
      check(hdrFetches === 2, `toggling A->B->A->neutral->A fetches twice (got ${hdrFetches})`);
      check(h1.getBakeCount() === 2, `toggling A->B->A->neutral->A bakes PMREM twice (got ${h1.getBakeCount()})`);
      check(h1.createdTargets[0]!.disposed === 0 && h1.createdTargets[1]!.disposed === 0, 'cached PMREM targets stay alive while within cap');

      // Second viewer/renderer reuses decoded HDR payload (0 extra fetches!) but bakes its OWN GPU PMREM target!
      const h2 = makeViewWithSpyPmrem();
      await h2.view.setEnvironmentImage('https://cdn.example/studioA.hdr');
      check(hdrFetches === 2, 'second viewer hits shared decoded HDR payload cache (0 extra fetches)');
      check(h2.getBakeCount() === 1, 'second viewer bakes its own isolated GPU PMREM target');
      check(
        h1.view.environmentTexture !== h2.view.environmentTexture,
        'different renderers never share WebGL GPU PMREM textures',
      );
      h2.view.dispose();
      check(h2.createdTargets[0]!.disposed === 1, 'disposing viewer 2 disposes its PMREM target once');
      check(h1.createdTargets[0]!.disposed === 0, 'disposing viewer 2 does not dispose viewer 1 PMREM target');

      // Exceeding cap (4) on viewer 1: A is MRU, B is LRU -> load C, D (4 total), then E -> evicts & disposes B!
      await h1.view.setEnvironmentImage('https://cdn.example/studioC.hdr');
      await h1.view.setEnvironmentImage('https://cdn.example/studioD.hdr');
      check(h1.createdTargets[1]!.disposed === 0, '4 entries fit without eviction');
      await h1.view.setEnvironmentImage('https://cdn.example/studioE.hdr');
      check(h1.createdTargets[1]!.disposed === 1, '5th distinct env evicts and disposes LRU target B');
      check(h1.createdTargets[4]!.disposed === 0, 'active target E is never disposed');

      // Skybox cache reuse + eviction single-dispose (5 distinct skyboxes, cap 4)!
      await h1.view.setSkyboxImage('https://cdn.example/skyX.hdr');
      const skyXTex = h1.view.skyboxTexture!;
      const skyDisposes = new Map<string, number>();
      const trackSky = (label: string, tx: THREE.Texture) => {
        skyDisposes.set(label, 0);
        const orig = tx.dispose.bind(tx);
        tx.dispose = () => {
          skyDisposes.set(label, (skyDisposes.get(label) ?? 0) + 1);
          orig();
        };
      };
      trackSky('X', skyXTex);
      const fetchesBeforeSkyToggle = hdrFetches;
      await h1.view.setSkyboxImage('https://cdn.example/skyY.hdr');
      trackSky('Y', h1.view.skyboxTexture!);
      await h1.view.setSkyboxImage('https://cdn.example/skyX.hdr');
      check(hdrFetches === fetchesBeforeSkyToggle + 1, 'skybox toggle X->Y->X fetches Y once and hits cache for X');
      check(h1.view.skyboxTexture === skyXTex && skyDisposes.get('X') === 0, 'cached skybox Texture reused intact');
      // Load 3 more distinct skyboxes -> evicts Y (LRU) exactly once (no double-dispose!).
      await h1.view.setSkyboxImage('https://cdn.example/skyZ.hdr');
      trackSky('Z', h1.view.skyboxTexture!);
      await h1.view.setSkyboxImage('https://cdn.example/skyW.hdr');
      trackSky('W', h1.view.skyboxTexture!);
      await h1.view.setSkyboxImage('https://cdn.example/skyV.hdr');
      trackSky('V', h1.view.skyboxTexture!);
      check(skyDisposes.get('Y') === 1, `evicted skybox Y disposed exactly once (got ${skyDisposes.get('Y')})`);

      // M1: Cache-Control: no-store bypasses BOTH Layer 1 and Layer 2 GPU PMREM cache!
      const prevHdrFetch = globalThis.fetch;
      let nsHdrFetches = 0;
      globalThis.fetch = (async () => {
        nsHdrFetches++;
        return makeFakeResponse(makeMinimalHdr(180), {cacheControl: 'no-store'});
      }) as typeof fetch;
      const bakesBeforeNs = h1.getBakeCount();
      await h1.view.setEnvironmentImage('https://cdn.example/private.hdr');
      await h1.view.setEnvironmentImage('neutral');
      await h1.view.setEnvironmentImage('https://cdn.example/private.hdr');
      check(nsHdrFetches === 2 && h1.getBakeCount() === bakesBeforeNs + 2, 'no-store HDR bypasses Layer 1 and Layer 2 PMREM cache');
      globalThis.fetch = prevHdrFetch;

      // M2: ThreeLiveElement.clearEnvironmentCache() clears live viewers' Layer 2 GPU cache without
      // disposing currently active texture, and reloading the active URL re-fetches/re-bakes cleanly.
      await h1.view.setEnvironmentImage('https://cdn.example/activeClear.hdr');
      const activeTarget = h1.createdTargets[h1.createdTargets.length - 1]!;
      const fBeforeClear = hdrFetches;
      const bBeforeClear = h1.getBakeCount();
      ThreeLiveElement.clearEnvironmentCache();
      check(activeTarget.disposed === 0, 'clearEnvironmentCache() keeps active GPU PMREM target alive');
      await h1.view.setEnvironmentImage('https://cdn.example/activeClear.hdr');
      check(
        hdrFetches === fBeforeClear + 1 && h1.getBakeCount() === bBeforeClear + 1 && activeTarget.disposed === 1,
        'reloading active URL after clearEnvironmentCache() re-fetches, re-bakes, and disposes detached target once',
      );

      // M2c: clearEnvironmentCache() mid-flight prevents pre-clear env texture from populating Layer 2.
      const midGate = deferred<Response>();
      hdrGates.set('https://cdn.example/midclear.hdr', midGate);
      const midP = h1.view.setEnvironmentImage('https://cdn.example/midclear.hdr');
      await new Promise((r) => setTimeout(r, 0));
      ThreeLiveElement.clearEnvironmentCache();
      midGate.resolve(makeFakeResponse(makeMinimalHdr(150)));
      await midP;
      hdrGates.delete('https://cdn.example/midclear.hdr');
      const fAfterMid = hdrFetches;
      await h1.view.setEnvironmentImage('neutral');
      await h1.view.setEnvironmentImage('https://cdn.example/midclear.hdr');
      check(hdrFetches === fAfterMid + 1, 'mid-flight clearEnvironmentCache() prevents stale Layer 2 caching');

      // Teardown disposes EVERY remaining cached PMREM target and skybox texture exactly once!
      h1.view.dispose();
      check(
        h1.createdTargets.every((t) => t.disposed === 1),
        `dispose() frees every PMREM target exactly once (counts=${h1.createdTargets.map((t) => t.disposed).join(',')})`,
      );
      check(
        Array.from(skyDisposes.values()).every((n) => n === 1),
        `dispose() frees every skybox texture exactly once (${JSON.stringify(Object.fromEntries(skyDisposes))})`,
      );
    }
  } finally {
    globalThis.fetch = origFetch;
    ThreeLiveElement.modelCacheSize = origCacheSize;
    ThreeLiveElement.clearModelCache();
    ThreeLiveElement.clearEnvironmentCache();
  }

  console.log(`Model & PMREM LRU cache tests: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
