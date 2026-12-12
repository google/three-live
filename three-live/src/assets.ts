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
  type ThreeLivePlugin,
} from './plugin';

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
    getSharedRegistry().assetResolveGlb = resolveAssetsInGlb;
  },
};

/** Bundle-isolation sentinel checked by `scripts/build.js`. */
(getSharedRegistry() as Record<string, unknown>)['__tlAssetsInstalled'] = true;
getSharedRegistry().assetResolveGlb = resolveAssetsInGlb;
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
