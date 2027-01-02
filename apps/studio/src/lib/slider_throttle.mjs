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
 * Adaptive 3-tier slider drag controller shared across Web, Android (Boa), and
 * iOS (Boa). Pairs with AetherUX `<Slider onInput={...} onChange={...} />`
 * (STATE_SEMANTICS.md §10):
 *
 *  - `smooth`  (< 100k tris and < 500 meshes): dispatches every `input` event;
 *              async RPCs still coalesce to at most 1 in-flight call per key.
 *  - `stepped` (< 750k tris and < 2.5k meshes): throttles `input` dispatches to
 *              at most once every `80 ms` (leading edge); `commit` always runs.
 *  - `release` (>= 750k tris or >= 2.5k meshes): suppresses `input` viewport
 *              updates (optional `onPreview` label callback still runs) and
 *              applies cleanly on `commit` (`onChange`).
 *
 * Async handlers also feed an exponential moving average (EMA) of round-trip
 * latency so slow devices automatically step down to `>= 150 ms` intervals.
 * Zero timers are allocated, so there are no timer leaks on close/unmount.
 */

import {readNum} from './studio_store.mjs';

export const SLIDER_SMOOTH_MAX_TRIS = 100_000;
export const SLIDER_SMOOTH_MAX_MESHES = 500;
export const SLIDER_STEPPED_MAX_TRIS = 750_000;
export const SLIDER_STEPPED_MAX_MESHES = 2_500;
export const SLIDER_STEPPED_INTERVAL_MS = 80;
export const SLIDER_SLOW_EMA_THRESHOLD_MS = 120;
export const SLIDER_SLOW_INTERVAL_MS = 150;

const EMA_ALPHA = 0.3;

const channels = new Map();

function getChannel(key) {
  let ch = channels.get(key);
  if (!ch) {
    ch = {
      lastSentAt: -Infinity,
      inFlight: false,
      hasPending: false,
      pendingValue: undefined,
      pendingApply: null,
      pendingIsCommit: false,
      commitResolvers: [],
      emaMs: 0,
      hasEma: false,
      gen: 0,
    };
    channels.set(key, ch);
  }
  return ch;
}

/**
 * Classifies the scene into a live-drag tier based on triangle and mesh counts.
 * Zero/unknown counts default to `smooth` (async RPCs remain coalesced).
 */
export function resolveSliderDragTier(triCount, meshCount) {
  const tris = Math.max(0, Number(triCount) || 0);
  const meshes = Math.max(0, Number(meshCount) || 0);
  if (tris >= SLIDER_STEPPED_MAX_TRIS || meshes >= SLIDER_STEPPED_MAX_MESHES) {
    return {tier: 'release', intervalMs: Infinity};
  }
  if (tris >= SLIDER_SMOOTH_MAX_TRIS || meshes >= SLIDER_SMOOTH_MAX_MESHES) {
    return {tier: 'stepped', intervalMs: SLIDER_STEPPED_INTERVAL_MS};
  }
  return {tier: 'smooth', intervalMs: 0};
}

function effectiveIntervalMs(ch, triCount, meshCount) {
  const base = resolveSliderDragTier(triCount, meshCount).intervalMs;
  if (!Number.isFinite(base)) return Infinity;
  if (ch.hasEma && ch.emaMs > SLIDER_SLOW_EMA_THRESHOLD_MS) {
    return Math.max(base, SLIDER_SLOW_INTERVAL_MS);
  }
  return base;
}

function flushCommitResolvers(ch) {
  if (ch.commitResolvers.length === 0) return;
  const resolvers = ch.commitResolvers.splice(0, ch.commitResolvers.length);
  for (let i = 0; i < resolvers.length; i++) resolvers[i]();
}

function invokeApply(ch, value, applyFn, nowFn) {
  const startedAt = nowFn();
  const gen = ch.gen;
  ch.lastSentAt = startedAt;
  ch.inFlight = true;
  ch.hasPending = false;
  ch.pendingValue = undefined;
  ch.pendingApply = null;
  ch.pendingIsCommit = false;

  const finish = () => {
    const elapsed = Math.max(0, nowFn() - startedAt);
    ch.emaMs = ch.hasEma ? ch.emaMs * (1 - EMA_ALPHA) + elapsed * EMA_ALPHA : elapsed;
    ch.hasEma = true;
    ch.inFlight = false;
    if (gen === ch.gen && ch.hasPending && typeof ch.pendingApply === 'function') {
      const nextVal = ch.pendingValue;
      const nextFn = ch.pendingApply;
      return invokeApply(ch, nextVal, nextFn, nowFn);
    }
    flushCommitResolvers(ch);
    return undefined;
  };

  let res;
  try {
    res = applyFn(value);
  } catch {
    ch.inFlight = false;
    ch.hasPending = false;
    ch.pendingApply = null;
    ch.pendingIsCommit = false;
    flushCommitResolvers(ch);
    return;
  }

  if (res && typeof res.then === 'function') {
    return res.then(finish, finish);
  }
  ch.inFlight = false;
  if (gen === ch.gen && ch.hasPending && typeof ch.pendingApply === 'function') {
    const nextVal = ch.pendingValue;
    const nextFn = ch.pendingApply;
    return invokeApply(ch, nextVal, nextFn, nowFn);
  }
  flushCommitResolvers(ch);
  return undefined;
}

/**
 * Returns `true` when `key` currently has an in-flight RPC or queued update.
 */
export function isSliderChannelBusy(key) {
  const ch = channels.get(key);
  return Boolean(ch && (ch.inFlight || ch.hasPending));
}

/**
 * Handles a continuous `<Slider onInput>` drag event for `key`.
 */
export function dispatchSliderInput(key, value, applyFn, opts) {
  if (typeof applyFn !== 'function') return;
  const o = opts || {};
  if (typeof o.onPreview === 'function') {
    o.onPreview(value);
  }
  const nowFn = typeof o.now === 'function' ? o.now : Date.now;
  const tris = o.triCount !== undefined ? o.triCount : readNum('triCount', 0);
  const meshes = o.meshCount !== undefined ? o.meshCount : readNum('meshCount', 0);
  const ch = getChannel(key);
  const interval = effectiveIntervalMs(ch, tris, meshes);
  if (!Number.isFinite(interval)) return;

  if (ch.inFlight) {
    if (ch.pendingIsCommit) return;
    ch.hasPending = true;
    ch.pendingValue = value;
    ch.pendingApply = applyFn;
    return;
  }
  if (interval > 0 && nowFn() - ch.lastSentAt < interval) {
    return;
  }
  return invokeApply(ch, value, applyFn, nowFn);
}

/**
 * Handles a committed `<Slider onChange>` release event for `key`. Always
 * applies the final value (immediately or as soon as an in-flight async call
 * finishes), bypassing throttle windows.
 */
export function dispatchSliderCommit(key, value, applyFn, opts) {
  if (typeof applyFn !== 'function') return;
  const o = opts || {};
  if (typeof o.onPreview === 'function') {
    o.onPreview(value);
  }
  const nowFn = typeof o.now === 'function' ? o.now : Date.now;
  const ch = getChannel(key);
  if (ch.inFlight) {
    ch.hasPending = true;
    ch.pendingValue = value;
    ch.pendingApply = applyFn;
    ch.pendingIsCommit = true;
    return new Promise((resolve) => {
      ch.commitResolvers.push(resolve);
    });
  }
  return invokeApply(ch, value, applyFn, nowFn);
}

/**
 * Drops all pending coalesced slider updates and latency histories (called on
 * scene close / controller reset).
 */
export function resetSliderDragChannels() {
  for (const ch of channels.values()) {
    ch.gen += 1;
    ch.hasPending = false;
    ch.pendingValue = undefined;
    ch.pendingApply = null;
    ch.pendingIsCommit = false;
    flushCommitResolvers(ch);
  }
  channels.clear();
}
