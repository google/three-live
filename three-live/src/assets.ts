/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Public entrypoint for `three-live/assets`
 * (`dist/three-live-assets.{js,cjs,min.js}`).
 *
 * Registers the host-side GLB placeholder splicer on the shared Three-Live
 * registry so `<three-live>`, `ThreeLiveSandbox`, and `three-live/r3f`
 * automatically resolve `userData.asset` nodes whenever an `assetResolver`
 * callback is configured.
 */

import {
  createCachedAssetResolver,
  createUrlAssetResolver,
  DEFAULT_MAX_ASSET_BYTES,
  DEFAULT_MAX_ASSET_REFS,
  DEFAULT_MAX_ASSET_TRIANGLES,
  findAssetPlaceholders,
  isSafeAssetId,
  parseAssetCatalog,
  parseAssetPlaceholder,
  resolveAssetsInGlb,
  type AssetAnchorMode,
  type AssetBytesResolver,
  type AssetCatalog,
  type AssetCatalogEntry,
  type AssetDiagnosticCode,
  type AssetFitMode,
  type AssetMaterialOverride,
  type AssetPlaceholderRef,
  type AssetPlaceholderSpec,
  type AssetResolutionRecord,
  type AssetResolveDiagnostic,
  type AssetResolveResult,
  type AssetResolverLimits,
  type CachedAssetResolver,
  type CachedAssetResolverOptions,
  type UrlAssetResolverOptions,
} from './asset-resolver';
import {
  getSharedRegistry,
  registerPlugin,
  type AssetElementHook,
  type ThreeLivePlugin,
} from './plugin';
import {installRawImages} from './raw-image';

const resolvedAssetModels = new WeakSet<object>();

// tslint:disable-next-line:no-any
function hasAssetPlaceholders(data: any): boolean {
  const nodes = data?.gltf?.nodes;
  if (!Array.isArray(nodes)) return false;
  for (let i = 0; i < nodes.length; i++) {
    const a = nodes[i]?.extras?.asset;
    if (a && !Array.isArray(a) && typeof a.id === 'string' && a.id.trim()) {
      return true;
    }
  }
  return false;
}

// tslint:disable-next-line:no-any
function countGltfSceneStats(gltf: any) {
  const meshes = Array.isArray(gltf?.meshes) ? gltf.meshes : [];
  const images = Array.isArray(gltf?.images) ? gltf.images.length : 0;
  const accessors = Array.isArray(gltf?.accessors) ? gltf.accessors : [];
  let verts = 0;
  let indices = 0;
  for (const m of meshes) {
    for (const p of m?.primitives ?? []) {
      const pi = p?.attributes?.POSITION;
      if (typeof pi === 'number' && accessors[pi]) {
        verts += Math.max(0, Number(accessors[pi].count) || 0);
      }
      if (typeof p?.indices === 'number' && accessors[p.indices]) {
        indices += Math.max(0, Number(accessors[p.indices].count) || 0);
      }
    }
  }
  return {meshes: meshes.length, images, verts, indices};
}

const assetElementHook: AssetElementHook = {
  async resolveForElement(glbData, resolver, aLimits, limits, signal) {
    if (resolvedAssetModels.has(glbData) || !hasAssetPlaceholders(glbData)) {
      return null;
    }
    const resolveFn = getSharedRegistry().assetResolveGlb;
    if (!resolveFn) {
      throw new Error(
        'AssetResolver runtime not loaded; import "three-live/assets".',
      );
    }
    const before = limits ? countGltfSceneStats(glbData.gltf) : null;
    if (
      before &&
      limits &&
      (before.meshes > limits.maxMeshes ||
        before.images > limits.maxTextures ||
        before.verts > limits.maxVertices ||
        before.indices > limits.maxIndices)
    ) {
      throw new Error('Scene exceeds host sandbox limits before asset resolution.');
    }
    const lSig = aLimits?.signal;
    const linkAc = lSig ? new AbortController() : null;
    const fwdC = () => linkAc?.abort(signal.reason);
    const fwdL = () => linkAc?.abort(lSig?.reason);
    if (linkAc && lSig) {
      if (signal.aborted) fwdC();
      else signal.addEventListener('abort', fwdC, {once: true});
      if (lSig.aborted) fwdL();
      else lSig.addEventListener('abort', fwdL, {once: true});
    }
    let assetRes: AssetResolveResult;
    try {
      assetRes = await resolveFn(glbData, resolver, {
        ...(aLimits ?? undefined),
        skipPackGlb: true,
        signal: linkAc?.signal ?? signal,
      });
    } finally {
      if (linkAc && lSig) {
        signal.removeEventListener('abort', fwdC);
        lSig.removeEventListener('abort', fwdL);
      }
    }
    signal.throwIfAborted();
    const nextGlb = assetRes.model;
    resolvedAssetModels.add(nextGlb);
    let effectiveLimits = limits;
    if (before && limits) {
      const after = countGltfSceneStats(nextGlb.gltf);
      const cap = (d: number, m: number) => Math.min(m, Math.max(0, d));
      effectiveLimits = {
        maxMeshes: limits.maxMeshes + cap(after.meshes - before.meshes, 4096),
        maxTextures: limits.maxTextures + cap(after.images - before.images, 512),
        maxVertices: limits.maxVertices + cap(after.verts - before.verts, 4_000_000),
        maxIndices: limits.maxIndices + cap(after.indices - before.indices, 12_000_000),
      };
    }
    return {
      glbData: nextGlb,
      effectiveLimits,
      summary: {
        resolved: assetRes.resolved,
        diagnostics: assetRes.diagnostics,
      },
    };
  },

  isResolved(model: object): boolean {
    return resolvedAssetModels.has(model);
  },
};

/**
 * Sets (or clears with `null`) the page-wide host GLB asset resolver used by
 * `<three-live>` and `ThreeLiveSandbox` when no per-instance resolver is set.
 * Trusted JS API only — never parsed from HTML attributes or untrusted scripts.
 */
export function setAssetResolver(
  resolver: AssetBytesResolver | null,
  limits?: AssetResolverLimits | null,
): void {
  if (resolver !== null && typeof resolver !== 'function') {
    throw new Error('SecurityError: assetResolver must be a function or null.');
  }
  if (
    limits !== undefined &&
    limits !== null &&
    (typeof limits !== 'object' || Array.isArray(limits))
  ) {
    throw new Error('SecurityError: assetResolverLimits must be an object or null.');
  }
  const reg = getSharedRegistry();
  reg.assetResolveGlb = resolveAssetsInGlb;
  reg.assetHook = assetElementHook;
  reg.assetResolver = resolver;
  if (limits !== undefined) {
    reg.assetResolverLimits = limits;
  }
}

/** Returns the page-wide host GLB asset resolver, or `null` if unset. */
export function getAssetResolver(): AssetBytesResolver | null {
  return getSharedRegistry().assetResolver ?? null;
}

/** Sets (or clears with `null`) default limits for host GLB asset resolution. */
export function setAssetResolverLimits(
  limits: AssetResolverLimits | null,
): void {
  if (limits !== null && (typeof limits !== 'object' || Array.isArray(limits))) {
    throw new Error('SecurityError: assetResolverLimits must be an object or null.');
  }
  getSharedRegistry().assetResolverLimits = limits;
}

/** Returns the configured default asset resolver limits, or `null` if default. */
export function getAssetResolverLimits(): AssetResolverLimits | null {
  return getSharedRegistry().assetResolverLimits ?? null;
}

/** Plugin entry installing `resolveAssetsInGlb` on the shared Three-Live registry. */
export const assetsPlugin: ThreeLivePlugin = {
  name: 'assets',
  onRegister(): void {
    const reg = getSharedRegistry();
    reg.assetResolveGlb = resolveAssetsInGlb;
    reg.assetHook = assetElementHook;
  },
};

/** Bundle-isolation sentinel checked by `scripts/build.js`. */
(getSharedRegistry() as Record<string, unknown>)['__tlAssetsInstalled'] = true;
getSharedRegistry().assetResolveGlb = resolveAssetsInGlb;
getSharedRegistry().assetHook = assetElementHook;
installRawImages();
registerPlugin(assetsPlugin);

export {
  createCachedAssetResolver,
  createUrlAssetResolver,
  DEFAULT_MAX_ASSET_BYTES,
  DEFAULT_MAX_ASSET_REFS,
  DEFAULT_MAX_ASSET_TRIANGLES,
  findAssetPlaceholders,
  isSafeAssetId,
  parseAssetCatalog,
  parseAssetPlaceholder,
  resolveAssetsInGlb,
};

export type {
  AssetAnchorMode,
  AssetBytesResolver,
  AssetCatalog,
  AssetCatalogEntry,
  AssetDiagnosticCode,
  AssetFitMode,
  AssetMaterialOverride,
  AssetPlaceholderRef,
  AssetPlaceholderSpec,
  AssetResolutionRecord,
  AssetResolveDiagnostic,
  AssetResolveResult,
  AssetResolverLimits,
  CachedAssetResolver,
  CachedAssetResolverOptions,
  UrlAssetResolverOptions,
};
