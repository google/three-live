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
 * @fileoverview Off-main-thread BVH build helpers.
 *
 * BVH construction is the main-thread hitch when a path trace starts (about
 * 2 s per million triangles). The backend bundles register a worker class;
 * these helpers start it defensively: a strict CSP `worker-src`, Trusted
 * Types or an old engine that can't parse the worker makes callers fall back
 * to the synchronous build instead of failing. Only hard failures are cached
 * (a slow first start just skips the worker that one time).
 *
 * Upstream worker builds never settle once their worker is disposed or dies
 * (three-mesh-bvh#1026), so every await on a build must be raced against a
 * timeout / cancellation via {@link raceBuild}.
 */

import type {BVHWorkerConstructor} from './backend-registry';

// tslint:disable:no-any three-mesh-bvh worker instances.

/** Max wait for a worker to report ready before building on the main thread. */
export const BVH_WORKER_PROBE_TIMEOUT_MS = 5000;
/** Max wait for a worker BVH build before giving up on it (huge scenes). */
export const BVH_BUILD_TIMEOUT_MS = 120000;

const hardFailures = new WeakSet<BVHWorkerConstructor>();
const verified = new WeakSet<BVHWorkerConstructor>();

type ReadyState = 'ok' | 'error' | 'timeout';

/** Resolves with the worker's start outcome (three-mesh-bvh `WorkerBase._workerPromise`). */
function whenReady(worker: any, timeoutMs: number): Promise<ReadyState> {
  const ready: Promise<unknown> | undefined = worker?._workerPromise;
  if (!ready || typeof ready.then !== 'function') return Promise.resolve('ok');
  return new Promise<ReadyState>((resolve) => {
    const timer = setTimeout(() => resolve('timeout'), timeoutMs);
    ready.then(
      () => {
        clearTimeout(timer);
        resolve('ok');
      },
      () => {
        clearTimeout(timer);
        resolve('error');
      },
    );
  });
}

function disposeQuietly(worker: any): void {
  try {
    worker?.dispose?.();
  } catch {}
}

/**
 * Starts a ready worker instance, or resolves `null` (callers then build on
 * the main thread). The caller owns `dispose()`.
 */
export async function createBVHWorker(
  Ctor: BVHWorkerConstructor | null | undefined,
  timeoutMs = BVH_WORKER_PROBE_TIMEOUT_MS,
): Promise<any | null> {
  if (typeof Ctor !== 'function' || typeof Worker === 'undefined' || hardFailures.has(Ctor)) return null;
  let worker: any = null;
  try {
    worker = new Ctor();
  } catch {
    hardFailures.add(Ctor);
    return null;
  }
  const state = await whenReady(worker, timeoutMs);
  if (state === 'ok') {
    verified.add(Ctor);
    return worker;
  }
  disposeQuietly(worker);
  if (state === 'error') hardFailures.add(Ctor);
  return null;
}

/** True when `Ctor` workers start on this page (verified once, never throws). */
export async function canUseBVHWorker(
  Ctor: BVHWorkerConstructor | null | undefined,
  timeoutMs = BVH_WORKER_PROBE_TIMEOUT_MS,
): Promise<boolean> {
  if (typeof Ctor !== 'function') return false;
  if (verified.has(Ctor)) return true;
  const worker = await createBVHWorker(Ctor, timeoutMs);
  if (!worker) return false;
  disposeQuietly(worker);
  return true;
}

/** Rejects with this when a build is cancelled or times out. */
export class BVHBuildInterrupted extends Error {
  constructor(readonly reason: 'timeout' | 'cancelled' | 'aborted') {
    super(`BVH worker build ${reason}`);
    this.name = 'BVHBuildInterrupted';
  }
}

/**
 * Races a worker build against a timeout, an optional cancel promise and an
 * optional AbortSignal, so a hung or terminated worker can't hang callers.
 */
export function raceBuild<T>(
  build: Promise<T>,
  opts: {timeoutMs?: number; cancelled?: Promise<never>; signal?: AbortSignal} = {},
): Promise<T> {
  // The losing build may reject later (or never settle); never surface it.
  build.catch(() => {});
  const racers: Array<Promise<T>> = [build];
  let timer: ReturnType<typeof setTimeout> | undefined;
  racers.push(
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(new BVHBuildInterrupted('timeout')), opts.timeoutMs ?? BVH_BUILD_TIMEOUT_MS);
    }),
  );
  if (opts.cancelled) racers.push(opts.cancelled);
  let onAbort: (() => void) | undefined;
  if (opts.signal) {
    racers.push(
      new Promise<T>((_, reject) => {
        onAbort = () => reject(new BVHBuildInterrupted('aborted'));
        if (opts.signal!.aborted) onAbort();
        else opts.signal!.addEventListener('abort', onAbort, {once: true});
      }),
    );
  }
  return Promise.race(racers).finally(() => {
    clearTimeout(timer);
    if (onAbort) opts.signal?.removeEventListener('abort', onAbort);
  });
}
