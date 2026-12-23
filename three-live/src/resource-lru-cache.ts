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
 * @fileoverview Compact bounded LRU cache with byte-budget enforcement,
 * pinning for live GPU targets, and abort-safe in-flight fetch coalescing.
 *
 * Shared by `<three-live>` (`ThreeLiveElement.modelCacheSize`), decoded
 * HDR/UltraHDR environment payloads (`rgbe-env.ts`), and per-renderer GPU
 * PMREM/skybox caches (`three-js-view.ts`). Parity implementations live in
 * `compiler/src/resource_cache.rs`, `ResourceLruCache.swift`, and
 * `ResourceLruCache.kt`.
 */

import {getSharedRegistry} from './plugin';

export const DEFAULT_MODEL_CACHE_SIZE = 5;
export const DEFAULT_MODEL_CACHE_BYTES = 128 * 1024 * 1024;
export const DEFAULT_ENV_CACHE_SIZE = 4;
export const DEFAULT_ENV_CACHE_BYTES = 64 * 1024 * 1024;

export function sanitizeCacheSize(v: number, fallback: number): number {
  return typeof v === 'number' && v === v ? (v <= 0 ? 0 : Math.floor(v)) : fallback;
}

export function isLargeDataUri(s: string): boolean {
  return s.length > 65536 && /^data:/i.test(s);
}

/** Resolves `url` against `location.href` (when available) and namespaces by credentials mode. */
export function resolveCacheKey(url: string, credentials: string): string {
  const s = url.trim();
  if (/^(?:data|blob):/i.test(s)) return `${credentials}\0${s}`;
  try {
    const b = globalThis.location?.href;
    return `${credentials}\0${(b ? new URL(s, b) : new URL(s)).href}`;
  } catch {
    return `${credentials}\0${s}`;
  }
}

export function isNoStoreResponse(res: Response): boolean {
  return /(?:^|[\s,])no-store(?:$|[\s,])/i.test(res.headers?.get?.('cache-control') || '');
}

/**
 * Insertion-order LRU cache bounded by entry count (`0` disables & clears) and
 * total byte size. Pre-evicts before insertion so un-stored values never fire
 * `onEvict` and exposes monotonic `generation` stamping for async fills.
 */
export class BoundedLruCache<V> {
  private readonly m = new Map<string, {v: V; b: number}>();
  private cap: number;
  private readonly maxB: number;
  private curB = 0;
  private gen = 0;
  private readonly onEvict?: (v: V, key: string) => void;

  constructor(maxEntries: number, maxBytes: number, onEvict?: (v: V, key: string) => void) {
    this.cap = sanitizeCacheSize(maxEntries, 0);
    this.maxB = maxBytes >= 0 ? maxBytes : 0;
    this.onEvict = onEvict;
  }

  get maxEntries(): number { return this.cap; }
  get size(): number { return this.m.size; }
  get bytes(): number { return this.curB; }
  get generation(): number { return this.gen; }

  get(key: string): V | undefined {
    const e = this.m.get(key);
    if (!e) return undefined;
    this.m.delete(key);
    this.m.set(key, e);
    return e.v;
  }

  hasValue(v: V): boolean {
    for (const e of this.m.values()) if (e.v === v) return true;
    return false;
  }

  set(key: string, v: V, bytes: number, isPinned?: (v: V, key: string) => boolean): boolean {
    const prev = this.m.get(key);
    if (prev) {
      this.m.delete(key);
      this.curB = Math.max(0, this.curB - prev.b);
      if (prev.v !== v) this.notifyEvict(prev.v, key);
    }
    if (this.cap <= 0 || !(bytes >= 0) || !Number.isFinite(bytes) || bytes > this.maxB) {
      return false;
    }
    this.evict(isPinned, this.cap - 1, this.maxB - bytes);
    if ((this.m.size >= this.cap || this.curB > this.maxB - bytes) && !isPinned?.(v, key)) {
      return false;
    }
    this.m.set(key, {v, b: bytes});
    this.curB += bytes;
    return true;
  }

  setMaxEntries(next: number, isPinned?: (v: V, key: string) => boolean): void {
    this.cap = sanitizeCacheSize(next, this.cap);
    if (this.cap <= 0) this.clear(isPinned);
    else this.evict(isPinned);
  }

  clear(isPinned?: (v: V, key: string) => boolean): void {
    this.gen++;
    this.evict(isPinned, 0, 0);
  }

  private evict(
    isPinned?: (v: V, key: string) => boolean,
    cap = this.cap,
    maxB = this.maxB,
  ): void {
    if (this.m.size <= cap && this.curB <= maxB) return;
    const dropped: Array<[string, V]> = [];
    for (const [k, e] of this.m) {
      if (this.m.size <= cap && this.curB <= maxB) break;
      if (isPinned?.(e.v, k)) continue;
      this.m.delete(k);
      this.curB = Math.max(0, this.curB - e.b);
      dropped.push([k, e.v]);
    }
    if (!this.m.size) this.curB = 0;
    for (const [k, v] of dropped) this.notifyEvict(v, k);
  }

  private notifyEvict(v: V, key: string): void {
    try { this.onEvict?.(v, key); } catch { /* Keep cache accounting intact. */ }
  }
}

interface InFlightBytes {
  p: Promise<Uint8Array>;
  ctrl: AbortController | null;
  r: number;
  w: number;
  st: boolean;
  s?: number;
  prog: Set<(fraction: number) => void>;
}

export interface ModelByteCacheStore {
  cache: BoundedLruCache<Uint8Array>;
  inFlight: Map<string, InFlightBytes>;
}

export function getModelByteCacheStore(): ModelByteCacheStore {
  const reg = getSharedRegistry();
  let store = reg.modelByteCache as ModelByteCacheStore | undefined;
  const cap = sanitizeCacheSize(reg.modelCacheSize ?? DEFAULT_MODEL_CACHE_SIZE, DEFAULT_MODEL_CACHE_SIZE);
  if (!store) {
    store = {cache: new BoundedLruCache<Uint8Array>(cap, DEFAULT_MODEL_CACHE_BYTES), inFlight: new Map()};
    reg.modelByteCache = store;
  } else if (store.cache.maxEntries !== cap) {
    store.cache.setMaxEntries(cap);
    if (!cap) store.inFlight.clear();
  }
  return store;
}

export function clearSharedModelCache(): void {
  const store = getSharedRegistry().modelByteCache as ModelByteCacheStore | undefined;
  if (!store) return;
  store.cache.clear();
  store.inFlight.clear();
}

export function setSharedModelCacheSize(value: number): void {
  const reg = getSharedRegistry();
  const next = sanitizeCacheSize(value, reg.modelCacheSize ?? DEFAULT_MODEL_CACHE_SIZE);
  reg.modelCacheSize = next;
  const store = reg.modelByteCache as ModelByteCacheStore | undefined;
  if (store) {
    store.cache.setMaxEntries(next);
    if (!next) store.inFlight.clear();
  }
}

const abortErr = (signal: AbortSignal): unknown =>
  signal.reason !== undefined ? signal.reason : Object.assign(new Error('Aborted'), {name: 'AbortError'});

async function readResponseBytes(
  res: Response,
  emit?: (fraction: number) => void,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  const total = Number(res.headers?.get?.('content-length') || 0);
  if (emit && Number.isFinite(total) && total > 0 && res.body?.getReader) {
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let loaded = 0;
    try {
      while (true) {
        const {done, value} = await reader.read();
        if (done) break;
        if (signal?.aborted) throw abortErr(signal);
        if (value) {
          chunks.push(value);
          loaded += value.byteLength;
          emit(Math.min(0.95, loaded / total));
        }
      }
    } catch (e) {
      reader.cancel?.().catch(() => {});
      throw e;
    }
    const merged = new Uint8Array(loaded);
    let off = 0;
    for (const c of chunks) { merged.set(c, off); off += c.byteLength; }
    return merged;
  }
  return new Uint8Array(await res.arrayBuffer());
}

/**
 * Fetches model bytes through the shared page-wide LRU cache (`modelCacheSize`),
 * coalescing concurrent identical `(resolvedUrl, credentials)` requests with
 * per-waiter abort isolation, no negative or `no-store` caching, and detached-safe copies.
 */
export async function fetchCachedModelBuffer(
  url: string,
  credentials: RequestCredentials,
  signal?: AbortSignal,
  onProgress?: (fraction: number) => void,
  httpErrorMessage?: (status: number) => string,
): Promise<ArrayBuffer> {
  if (signal?.aborted) throw abortErr(signal);
  const store = getModelByteCacheStore();
  if (store.cache.maxEntries <= 0 || /^data:/i.test(url.trim())) {
    const res = await fetch(url, {signal, credentials});
    if (!res.ok) throw new Error(httpErrorMessage ? httpErrorMessage(res.status) : `HTTP ${res.status}`);
    const bytes = await readResponseBytes(res, onProgress, signal);
    if (signal?.aborted) throw abortErr(signal);
    return bytes.buffer as ArrayBuffer;
  }
  const key = resolveCacheKey(url, credentials);
  const hit = store.cache.get(key);
  if (hit) {
    onProgress?.(0.95);
    if (signal?.aborted) throw abortErr(signal);
    return hit.slice().buffer;
  }

  let flight = store.inFlight.get(key);
  if (!flight) {
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const prog = new Set<(f: number) => void>();
    const gen = store.cache.generation;
    let settled = false;
    const entry: InFlightBytes = {
      p: null as unknown as Promise<Uint8Array>,
      ctrl,
      r: 0,
      w: 0,
      st: false,
      prog,
    };
    const dropFlight = () => { if (store.inFlight.get(key) === entry) store.inFlight.delete(key); };
    entry.p = (async () => {
      try {
        const res = await fetch(url, ctrl ? {credentials, signal: ctrl.signal} : {credentials});
        if (!res.ok) { entry.s = res.status; throw new Error(`HTTP ${res.status}`); }
        const ns = isNoStoreResponse(res);
        if (ns) dropFlight();
        const bytes = await readResponseBytes(res, (f) => { for (const cb of prog) cb(f); }, ctrl?.signal);
        if (!ns && !ctrl?.signal.aborted && store.cache.generation === gen && store.cache.maxEntries > 0) {
          entry.st = store.cache.set(key, bytes, bytes.byteLength);
        }
        return bytes;
      } finally {
        settled = true;
        dropFlight();
      }
    })();
    entry.p.catch(() => {});
    if (!settled) store.inFlight.set(key, entry);
    flight = entry;
  }

  if (signal?.aborted) {
    if (flight.r <= 0) {
      if (store.inFlight.get(key) === flight) store.inFlight.delete(key);
      flight.ctrl?.abort();
    }
    throw abortErr(signal);
  }

  const active = flight;
  active.r++;
  active.w++;
  const pCb = onProgress ? (f: number) => { try { onProgress(f); } catch { /* Isolate waiter errors. */ } } : null;
  if (pCb) active.prog.add(pCb);
  const bytes = await new Promise<Uint8Array>((resolve, reject) => {
    let done = false;
    const fin = () => {
      if (done) return false;
      done = true;
      if (pCb) active.prog.delete(pCb);
      signal?.removeEventListener('abort', onAbort);
      active.r = Math.max(0, active.r - 1);
      return true;
    };
    const onAbort = () => {
      if (!fin()) return;
      if (!active.r) {
        if (store.inFlight.get(key) === active) store.inFlight.delete(key);
        active.ctrl?.abort();
      }
      reject(abortErr(signal!));
    };
    signal?.addEventListener('abort', onAbort, {once: true});
    active.p.then(
      (b) => { if (fin()) resolve(b); },
      (err) => {
        if (fin()) reject(active.s !== undefined && httpErrorMessage ? new Error(httpErrorMessage(active.s)) : err);
      },
    );
  });
  return !active.st && active.w === 1 ? (bytes.buffer as ArrayBuffer) : bytes.slice().buffer;
}

/** Installs the bounded LRU model & environment cache host on the shared registry (idempotent). */
export function installResourceCache(): void {
  const reg = getSharedRegistry();
  if (!reg.resourceCacheHost) {
    reg.resourceCacheHost = {
      createLru: <V>(maxEntries: number, maxBytes: number, onEvict?: (v: V, key: string) => void) =>
        new BoundedLruCache<V>(maxEntries, maxBytes, onEvict),
      fetchModelBuffer: fetchCachedModelBuffer,
      clearModelCache: clearSharedModelCache,
      setModelCacheSize: setSharedModelCacheSize,
      isLargeDataUri,
      resolveCacheKey,
      isNoStoreResponse,
    };
  }
}
