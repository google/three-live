/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Pure (zero-Three.js-import) static shadow-map caching helpers
 * shared across `ThreeJsView`, `planar-mirror-core`, and `lighting-runtime`.
 */

export interface ShadowLike {
  autoUpdate?: boolean;
  needsUpdate?: boolean;
  map?: unknown;
  /** True when a dimmed light missed a bake/invalidation and must bake on next wake. */
  __tlStale?: boolean;
}

export interface LightWithShadowLike {
  isLight?: boolean;
  castShadow?: boolean;
  visible?: boolean;
  intensity?: number;
  shadow?: ShadowLike | null;
}

interface TraversableLike {
  traverse?(cb: (obj: LightWithShadowLike) => void): void;
}

/** Forces `shadow.autoUpdate = false`; sets `needsUpdate = true` when newly locked or `dirty`. */
export function lockLightShadow(
  light: LightWithShadowLike | null | undefined,
  dirty = false,
): boolean {
  const s = light?.shadow;
  if (!s) return false;
  const was = s.autoUpdate !== false;
  if (was) s.autoUpdate = false;
  if (dirty || was) {
    s.needsUpdate = true;
    s.__tlStale = false;
    return true;
  }
  return false;
}

/** Locks `shadow.autoUpdate = false` on all scene lights (+ optional extras). */
export function syncSceneStaticShadows(
  scene: TraversableLike | null | undefined,
  dirty: boolean,
  extra?: ReadonlyArray<LightWithShadowLike | null | undefined>,
): void {
  const f = (o: LightWithShadowLike | null | undefined) => {
    const s = o?.shadow;
    if (!s) return;
    if (o.intensity != null && o.intensity <= 0) {
      if (dirty || s.map == null || s.needsUpdate) s.__tlStale = true;
      s.autoUpdate = s.needsUpdate = false;
    } else {
      lockLightShadow(o, dirty);
    }
  };
  scene?.traverse?.((o) => {
    if (o.isLight) f(o);
  });
  if (extra) for (const l of extra) f(l);
}

/**
 * Suspends renderer & per-light shadow auto-updates around auxiliary passes
 * (mirrors, exposure metering) without adding keys omitted by WebGPURenderer.
 *
 * When `clearNeedsUpdate` is `false` (used by planar mirrors), an already
 * pending `needsUpdate = true` is allowed to bake **once** total across mirrors
 * + main pass so reflections receive fresh shadows on frame 1 and after
 * `invalidateShadowMap()`, while clean frames still perform 0 bakes.
 *
 * When `clearNeedsUpdate` is `true` (used by exposure metering), `needsUpdate`
 * is cleared during the pass and restored afterwards — unless `ShadowNode`
 * freshly initialized and baked `shadow.map` during the pass, avoiding a
 * redundant double-bake on the main pass.
 */
export function suspendShadowUpdates(
  scene: TraversableLike | null | undefined,
  renderer?: {shadowMap?: {autoUpdate?: boolean; needsUpdate?: boolean}} | null,
  clearNeedsUpdate = true,
): () => void {
  const sm = renderer?.shadowMap;
  const pa = sm && sm.autoUpdate !== undefined ? sm.autoUpdate : undefined;
  const pn =
    clearNeedsUpdate && sm && sm.needsUpdate !== undefined
      ? sm.needsUpdate
      : undefined;
  if (pa !== undefined) sm!.autoUpdate = false;
  if (pn !== undefined) sm!.needsUpdate = false;
  const saved: Array<
    [ShadowLike, boolean | undefined, boolean | undefined, boolean]
  > = [];
  scene?.traverse?.((o) => {
    const s = o.isLight ? o.shadow : null;
    if (s) {
      saved.push([s, s.autoUpdate, s.needsUpdate, s.map != null]);
      s.autoUpdate = false;
      if (clearNeedsUpdate) s.needsUpdate = false;
    }
  });
  return () => {
    for (const [s, a, n, hadMap] of saved) {
      s.autoUpdate = a;
      if (
        clearNeedsUpdate &&
        !(!hadMap && s.map != null && s.needsUpdate === false)
      ) {
        s.needsUpdate = n;
      }
    }
    if (pa !== undefined) sm!.autoUpdate = pa;
    if (pn !== undefined) sm!.needsUpdate = pn;
  };
}
