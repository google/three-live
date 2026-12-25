/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Host-side GLB asset placeholder resolver (`three-live/assets`).
 *
 * Untrusted scripts author placeholder nodes with:
 * ```js
 * mesh.userData.asset = {
 *   id: 'furniture/cloud-sofa-96',
 *   fit: 'contain',     // 'none' | 'contain' | 'cover' | 'stretch'
 *   anchor: 'bottom',   // 'bottom' | 'center' | 'origin'
 *   variant: 'Boucle',  // optional KHR_materials_variants name
 *   materialOverrides: { Fabric: { color: '#d6cfc4', roughness: 0.9 } },
 * };
 * ```
 * Hosts call {@link resolveAssetsInGlb} (or attach an `assetResolver` callback
 * to `<three-live>`, `ThreeLiveSandbox`, or `three-live/r3f`) to splice approved
 * GLB subtrees into placeholders while keeping the sandbox strictly zero-network.
 *
 * Features:
 * - Lossless direct glTF 2.0 multi-node splicing (preserves hierarchies, skins,
 *   lights, cameras, textures, `extras`, `interactivity`, and `asset.extras`).
 * - True resource deduplication: repeated IDs share `bufferViews`, `accessors`,
 *   `images`, `textures`, `materials`, and `meshes` (binary bytes merged once).
 * - Per-instance `fit` (`none`|`contain`|`cover`|`stretch`) and `anchor`
 *   (`bottom`|`center`|`origin`) aligned to the placeholder's local AABB
 *   (compensating for non-uniform placeholder scale on `contain`/`cover`).
 * - Per-instance `KHR_materials_variants` baking (`variant`) and PBR
 *   `materialOverrides` (cloning only affected mesh/material headers, cached by
 *   `(id, variant, overrides)`).
 * - Fails closed on unsafe IDs, external non-data URIs, corrupt GLBs, and
 *   byte/triangle/ref caps, leaving placeholders intact with structured diagnostics.
 */

import {denormalizeAccessorValue} from './accessor';
import {
  packGLBDataToArrayBuffer,
  type GLBData,
} from './glb-utils';

export type AssetFitMode = 'none' | 'contain' | 'cover' | 'stretch';
export type AssetAnchorMode = 'bottom' | 'center' | 'origin';

/**
 * Per-material PBR overrides applied to a resolved asset instance.
 *
 * Hex strings (`"#d6cfc4"`, `"#fff"`, `"#d6cfc4cc"`, `"0xd6cfc4"`) and 24-bit
 * integers (`0xd6cfc4`) are treated as sRGB and converted to linear glTF 2.0
 * factors. Numeric `[r, g, b]` / `[r, g, b, a]` arrays are treated as direct
 * linear values.
 */
export interface AssetMaterialOverride {
  readonly color?: string | number | readonly number[];
  readonly baseColorFactor?: readonly number[];
  readonly roughness?: number;
  readonly metalness?: number;
  readonly emissive?: string | number | readonly number[];
  readonly opacity?: number;
}

export interface AssetPlaceholderSpec {
  readonly id: string;
  readonly fit: AssetFitMode;
  readonly anchor: AssetAnchorMode;
  readonly provenance?: string;
  readonly license?: string;
  readonly variant?: string;
  readonly materialOverrides?: Readonly<Record<string, AssetMaterialOverride>>;
}

export interface AssetPlaceholderRef {
  readonly nodeIndex: number;
  readonly nodeName: string;
  readonly spec: AssetPlaceholderSpec;
}

export interface AssetResolverLimits {
  readonly maxAssetBytes?: number;
  readonly maxTotalBytes?: number;
  readonly maxTriangles?: number;
  /** Cumulative triangle ceiling across all resolved placeholder instances (default `max(maxTriangles * 16, 4_000_000)`). */
  readonly maxTotalTriangles?: number;
  readonly maxAssetRefs?: number;
  /** Skip packing `res.glb` when callers only consume `res.model` (faster structured path). */
  readonly skipPackGlb?: boolean;
  /** Optional AbortSignal to stop resolving remaining placeholders early. */
  readonly signal?: AbortSignal;
}

export type AssetDiagnosticCode =
  | 'ASSET_MISSING'
  | 'ASSET_INVALID_ID'
  | 'ASSET_LIMIT_EXCEEDED'
  | 'ASSET_INVALID_GLB'
  | 'ASSET_SPLICE_FAILED'
  | 'ASSET_VARIANT_NOT_FOUND';

export interface AssetResolveDiagnostic {
  readonly code: AssetDiagnosticCode;
  readonly id: string;
  readonly nodeName: string;
  readonly message: string;
}

export interface AssetResolutionRecord {
  readonly id: string;
  readonly nodeName: string;
  readonly bytes: number;
  readonly triangles: number;
  readonly deduped: boolean;
  readonly provenance?: string;
  readonly license?: string;
  readonly variant?: string;
}

export interface AssetResolveResult {
  readonly model: GLBData;
  readonly glb: ArrayBuffer;
  readonly resolved: readonly AssetResolutionRecord[];
  readonly diagnostics: readonly AssetResolveDiagnostic[];
}

export type AssetBytesResolver = (
  id: string,
  spec: AssetPlaceholderSpec,
  context?: {readonly signal?: AbortSignal},
) =>
  | ArrayBuffer
  | Uint8Array
  | null
  | undefined
  | Promise<ArrayBuffer | Uint8Array | null | undefined>;

/** Optional host catalog manifest entry (`catalog.json`). */
export interface AssetCatalogEntry {
  readonly id: string;
  readonly file?: string;
  readonly title?: string;
  readonly category?: string;
  readonly tags?: readonly string[];
  readonly size?: readonly [number, number, number];
  readonly frontAxis?: '+z' | '-z' | '+x' | '-x';
  readonly defaultFit?: AssetFitMode;
  readonly defaultAnchor?: AssetAnchorMode;
  readonly license?: string;
  readonly provenance?: string;
  readonly variants?: readonly string[];
  readonly materials?: readonly string[];
  readonly triangles?: number;
  readonly bytes?: number;
  readonly notes?: string;
}

/** Parsed optional `catalog.json` manifest describing approved GLB assets. */
export interface AssetCatalog {
  readonly version: number;
  readonly assets: readonly AssetCatalogEntry[];
  readonly byId: ReadonlyMap<string, AssetCatalogEntry>;
}

/** Options for {@link createUrlAssetResolver}. */
export interface UrlAssetResolverOptions {
  readonly fetch?: typeof globalThis.fetch;
  readonly maxBytes?: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  /** Optional parsed catalog mapping logical IDs to validated relative `.glb` paths. */
  readonly catalog?: AssetCatalog | null;
}

/** Options for {@link createCachedAssetResolver}. */
export interface CachedAssetResolverOptions {
  readonly maxEntries?: number;
  readonly maxTotalBytes?: number;
  /** Cache `null` (missing) responses (default `false` so unknown IDs cannot evict real assets). */
  readonly cacheMissing?: boolean;
}

/** Cached resolver function returned by {@link createCachedAssetResolver}. */
export interface CachedAssetResolver extends AssetBytesResolver {
  clear(): void;
  delete(id: string): boolean;
  readonly size: number;
}

export const DEFAULT_MAX_ASSET_BYTES = 16 * 1024 * 1024;
export const DEFAULT_MAX_ASSET_TRIANGLES = 250_000;
export const DEFAULT_MAX_ASSET_REFS = 64;
const MAX_MATERIAL_OVERRIDES = 32;
const MAX_ASSET_MESHES = 512;
const MAX_ASSET_IMAGES = 128;
const MAX_CLONED_MESHES = 512;
const MAX_TOTAL_SPLICED_NODES = 65_536;
const MAX_MESHOPT_FALLBACK_BYTES = 256 * 1024 * 1024;
const STRICT_BASE64_RE =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}[AEIMQUYcgkosw048]=|[A-Za-z0-9+/][AQgw]==)?$/;
const MAX_GRAPH_DEPTH = 128;
const MAX_GRAPH_VISITS = 65_536;

const SAFE_ID_RE = /^[a-zA-Z0-9._/-]{1,128}$/;
const SAFE_IMAGE_DATA_URI_RE =
  /^data:image\/(?:png|jpeg|jpg|webp|ktx2|avif);base64,/i;
const SAFE_BUFFER_DATA_URI_RE =
  /^data:application\/(?:octet-stream|gltf-buffer);base64,/i;
const VALID_FITS = new Set<AssetFitMode>(['none', 'contain', 'cover', 'stretch']);
const VALID_ANCHORS = new Set<AssetAnchorMode>(['bottom', 'center', 'origin']);
const VALID_FRONT_AXES = new Set(['+z', '-z', '+x', '-x']);
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const TEX_INFO_KEYS = new Set([
  'index',
  'texCoord',
  'scale',
  'strength',
  'intensity',
  'extensions',
  'extras',
]);
const EXPLICIT_TEX_INFO_KEYS = new Set(['MOZ_lightmap', 'EXT_lightmap']);
const MERGED_ROOT_EXTENSIONS = new Set([
  'KHR_materials_variants',
  'KHR_lights_punctual',
]);

const hasOwn = (o: object, k: string): boolean =>
  Object.prototype.hasOwnProperty.call(o, k);

/** Validates that `id` is a safe catalog identifier (no traversal, dotfiles, or URL scheme). */
export function isSafeAssetId(id: unknown): id is string {
  if (typeof id !== 'string') return false;
  if (!SAFE_ID_RE.test(id)) return false;
  if (id.startsWith('/') || id.endsWith('/') || id.includes('..') || id.includes('//')) {
    return false;
  }
  const segs = id.split('/');
  for (let i = 0; i < segs.length; i++) {
    if (!segs[i] || segs[i].startsWith('.')) return false;
  }
  return true;
}

function srgbByteToLinear(b: number): number {
  const c = Math.max(0, Math.min(255, b)) / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function parseColorRgba(
  raw: unknown,
  maxLinear: number,
): [number, number, number, number | null] | null {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw < 0 || raw > 0xffffff) return null;
    const n = Math.floor(raw);
    return [
      srgbByteToLinear((n >> 16) & 0xff),
      srgbByteToLinear((n >> 8) & 0xff),
      srgbByteToLinear(n & 0xff),
      null,
    ];
  }
  if (typeof raw === 'string') {
    const s = raw.trim();
    const hex = s.startsWith('#')
      ? s.slice(1)
      : s.startsWith('0x') || s.startsWith('0X')
        ? s.slice(2)
        : '';
    if (/^[0-9a-fA-F]{3}$/.test(hex)) {
      return [
        srgbByteToLinear(parseInt(hex[0] + hex[0], 16)),
        srgbByteToLinear(parseInt(hex[1] + hex[1], 16)),
        srgbByteToLinear(parseInt(hex[2] + hex[2], 16)),
        null,
      ];
    }
    if (/^[0-9a-fA-F]{6}$/.test(hex) || /^[0-9a-fA-F]{8}$/.test(hex)) {
      const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : null;
      return [
        srgbByteToLinear(parseInt(hex.slice(0, 2), 16)),
        srgbByteToLinear(parseInt(hex.slice(2, 4), 16)),
        srgbByteToLinear(parseInt(hex.slice(4, 6), 16)),
        a,
      ];
    }
    return null;
  }
  if (Array.isArray(raw) && (raw.length === 3 || raw.length === 4)) {
    if (!raw.every((v): v is number => typeof v === 'number' && Number.isFinite(v))) {
      return null;
    }
    const clamp = (v: number) => Math.max(0, Math.min(maxLinear, v));
    return [
      clamp(raw[0]),
      clamp(raw[1]),
      clamp(raw[2]),
      raw.length === 4 ? Math.max(0, Math.min(1, raw[3])) : null,
    ];
  }
  return null;
}

interface NormalizedMatOverride {
  baseColor?: [number, number, number];
  alpha?: number;
  explicitOpacity?: boolean;
  roughness?: number;
  metalness?: number;
  emissive?: [number, number, number];
}

function parseMaterialOverride(raw: unknown): AssetMaterialOverride | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  if (
    hasOwn(r, 'baseColorFactor') &&
    Array.isArray(r['baseColorFactor']) &&
    parseColorRgba(r['baseColorFactor'], 1)
  ) {
    out['baseColorFactor'] = (r['baseColorFactor'] as number[]).map((v) =>
      Math.max(0, Math.min(1, v)),
    );
  }
  if (hasOwn(r, 'color') && parseColorRgba(r['color'], 1)) {
    out['color'] = Array.isArray(r['color'])
      ? (r['color'] as number[]).map((v) => Math.max(0, Math.min(1, v)))
      : r['color'];
  }
  if (
    hasOwn(r, 'roughness') &&
    typeof r['roughness'] === 'number' &&
    Number.isFinite(r['roughness'])
  ) {
    out['roughness'] = Math.max(0, Math.min(1, r['roughness']));
  }
  if (
    hasOwn(r, 'metalness') &&
    typeof r['metalness'] === 'number' &&
    Number.isFinite(r['metalness'])
  ) {
    out['metalness'] = Math.max(0, Math.min(1, r['metalness']));
  }
  if (
    hasOwn(r, 'opacity') &&
    typeof r['opacity'] === 'number' &&
    Number.isFinite(r['opacity'])
  ) {
    out['opacity'] = Math.max(0, Math.min(1, r['opacity']));
  }
  if (hasOwn(r, 'emissive') && parseColorRgba(r['emissive'], 100)) {
    out['emissive'] = Array.isArray(r['emissive'])
      ? (r['emissive'] as number[])
          .slice(0, 3)
          .map((v) => Math.max(0, Math.min(100, Number(v))))
      : r['emissive'];
  }
  return Object.keys(out).length > 0 ? (out as AssetMaterialOverride) : null;
}

function parseMaterialOverridesMap(
  raw: unknown,
): Record<string, AssetMaterialOverride> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const out: Record<string, AssetMaterialOverride> = Object.create(null);
  let count = 0;
  for (const key of Object.keys(r)) {
    if (count >= MAX_MATERIAL_OVERRIDES) break;
    if (!key || key.length > 128 || FORBIDDEN_KEYS.has(key)) continue;
    const parsed = parseMaterialOverride(r[key]);
    if (!parsed) continue;
    out[key] = parsed;
    count++;
  }
  return count > 0 ? out : undefined;
}

function normalizeOverride(o: AssetMaterialOverride): NormalizedMatOverride {
  const res: NormalizedMatOverride = {};
  const c = o.baseColorFactor
    ? parseColorRgba(o.baseColorFactor, 1)
    : o.color !== undefined
      ? parseColorRgba(o.color, 1)
      : null;
  if (c) {
    res.baseColor = [c[0], c[1], c[2]];
    if (c[3] !== null) res.alpha = c[3];
  }
  if (typeof o.opacity === 'number' && Number.isFinite(o.opacity)) {
    res.alpha = Math.max(0, Math.min(1, o.opacity));
    res.explicitOpacity = true;
  }
  if (typeof o.roughness === 'number' && Number.isFinite(o.roughness)) {
    res.roughness = Math.max(0, Math.min(1, o.roughness));
  }
  if (typeof o.metalness === 'number' && Number.isFinite(o.metalness)) {
    res.metalness = Math.max(0, Math.min(1, o.metalness));
  }
  if (o.emissive !== undefined) {
    const e = parseColorRgba(o.emissive, 100);
    if (e) res.emissive = [e[0], e[1], e[2]];
  }
  return res;
}

/** Parses `node.extras.asset` / `userData.asset`, returning `null` if absent or invalid. */
export function parseAssetPlaceholder(raw: unknown): AssetPlaceholderSpec | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const id = typeof r['id'] === 'string' ? r['id'].trim() : '';
  if (!id) return null;
  const fit: AssetFitMode =
    typeof r['fit'] === 'string' && VALID_FITS.has(r['fit'] as AssetFitMode)
      ? (r['fit'] as AssetFitMode)
      : 'contain';
  const anchor: AssetAnchorMode =
    typeof r['anchor'] === 'string' &&
    VALID_ANCHORS.has(r['anchor'] as AssetAnchorMode)
      ? (r['anchor'] as AssetAnchorMode)
      : 'bottom';
  const provenance =
    typeof r['provenance'] === 'string' && r['provenance'].trim()
      ? r['provenance'].trim().slice(0, 256)
      : undefined;
  const license =
    typeof r['license'] === 'string' && r['license'].trim()
      ? r['license'].trim().slice(0, 128)
      : undefined;
  const variant =
    typeof r['variant'] === 'string' && r['variant'].trim()
      ? r['variant'].trim().slice(0, 128)
      : undefined;
  const materialOverrides = hasOwn(r, 'materialOverrides')
    ? parseMaterialOverridesMap(r['materialOverrides'])
    : undefined;
  return {
    id,
    fit,
    anchor,
    ...(provenance ? {provenance} : {}),
    ...(license ? {license} : {}),
    ...(variant ? {variant} : {}),
    ...(materialOverrides ? {materialOverrides} : {}),
  };
}

/** Parses and sanitizes an optional `catalog.json` manifest (object or JSON string). */
export function parseAssetCatalog(raw: unknown): AssetCatalog {
  const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
  const byId = new Map<string, AssetCatalogEntry>();
  const assets: AssetCatalogEntry[] = [];
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {version: 1, assets, byId};
  }
  const obj = parsed as Record<string, unknown>;
  const version =
    typeof obj['version'] === 'number' && Number.isFinite(obj['version'])
      ? Math.max(1, Math.floor(obj['version']))
      : 1;
  const list = Array.isArray(obj['assets']) ? obj['assets'] : [];
  for (const item of list) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const id = typeof rec['id'] === 'string' ? rec['id'].trim() : '';
    if (!isSafeAssetId(id) || byId.has(id)) continue;
    if (hasOwn(rec, 'file') && rec['file'] !== undefined && rec['file'] !== null) {
      if (typeof rec['file'] !== 'string') continue;
    }
    const fileRaw = typeof rec['file'] === 'string' ? rec['file'].trim() : '';
    if (fileRaw && (!isSafeAssetId(fileRaw) || !fileRaw.toLowerCase().endsWith('.glb'))) {
      continue;
    }
    const file = fileRaw || undefined;
    const str = (k: string, max: number) =>
      typeof rec[k] === 'string' && (rec[k] as string).trim()
        ? (rec[k] as string).trim().slice(0, max)
        : undefined;
    const strArr = (k: string, maxItems: number) => {
      if (!Array.isArray(rec[k])) return undefined;
      const vals = (rec[k] as unknown[])
        .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
        .slice(0, maxItems)
        .map((v) => v.trim().slice(0, 128));
      return vals.length > 0 ? vals : undefined;
    };
    let size: [number, number, number] | undefined;
    if (
      Array.isArray(rec['size']) &&
      rec['size'].length === 3 &&
      (rec['size'] as unknown[]).every(
        (n): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0,
      )
    ) {
      const s = rec['size'] as number[];
      size = [s[0], s[1], s[2]];
    }
    const frontAxis =
      typeof rec['frontAxis'] === 'string' && VALID_FRONT_AXES.has(rec['frontAxis'])
        ? (rec['frontAxis'] as AssetCatalogEntry['frontAxis'])
        : undefined;
    const defaultFit =
      typeof rec['defaultFit'] === 'string' &&
      VALID_FITS.has(rec['defaultFit'] as AssetFitMode)
        ? (rec['defaultFit'] as AssetFitMode)
        : undefined;
    const defaultAnchor =
      typeof rec['defaultAnchor'] === 'string' &&
      VALID_ANCHORS.has(rec['defaultAnchor'] as AssetAnchorMode)
        ? (rec['defaultAnchor'] as AssetAnchorMode)
        : undefined;
    const title = str('title', 160);
    const category = str('category', 80);
    const tags = strArr('tags', 24);
    const license = str('license', 128);
    const provenance = str('provenance', 256);
    const variants = strArr('variants', 64);
    const materials = strArr('materials', 128);
    const notes = str('notes', 512);
    const entry: AssetCatalogEntry = {
      id,
      ...(file ? {file} : {}),
      ...(title ? {title} : {}),
      ...(category ? {category} : {}),
      ...(tags ? {tags} : {}),
      ...(size ? {size} : {}),
      ...(frontAxis ? {frontAxis} : {}),
      ...(defaultFit ? {defaultFit} : {}),
      ...(defaultAnchor ? {defaultAnchor} : {}),
      ...(license ? {license} : {}),
      ...(provenance ? {provenance} : {}),
      ...(variants ? {variants} : {}),
      ...(materials ? {materials} : {}),
      ...(typeof rec['triangles'] === 'number' &&
      Number.isFinite(rec['triangles']) &&
      rec['triangles'] >= 0
        ? {triangles: Math.floor(rec['triangles'])}
        : {}),
      ...(typeof rec['bytes'] === 'number' &&
      Number.isFinite(rec['bytes']) &&
      rec['bytes'] >= 0
        ? {bytes: Math.floor(rec['bytes'])}
        : {}),
      ...(notes ? {notes} : {}),
    };
    byId.set(id, entry);
    assets.push(entry);
  }
  return {version, assets, byId};
}

class AssetLimitError extends Error {
  readonly code = 'ASSET_LIMIT_EXCEEDED' as const;
}

/**
 * Creates a fail-closed URL-based asset resolver that maps safe IDs to
 * `<baseUrl>/<id>.glb` (or a validated `catalog` relative path), blocks origin
 * or path escapes, enforces `maxBytes` while reading, and returns `null` on 404.
 */
export function createUrlAssetResolver(
  baseUrl: string,
  options: UrlAssetResolverOptions = {},
): AssetBytesResolver {
  const originBase =
    typeof globalThis.location?.href === 'string'
      ? globalThis.location.href
      : undefined;
  const base = new URL(baseUrl, originBase);
  if (base.protocol !== 'http:' && base.protocol !== 'https:') {
    throw new Error(
      `SecurityError: Asset baseUrl must use http: or https: (got "${base.protocol}").`,
    );
  }
  if (base.username || base.password) {
    throw new Error('SecurityError: Asset baseUrl must not include credentials.');
  }
  base.search = '';
  base.hash = '';
  if (!base.pathname.endsWith('/')) {
    base.pathname += '/';
  }
  const maxBytes =
    typeof options.maxBytes === 'number' && Number.isFinite(options.maxBytes)
      ? Math.max(1024, Math.floor(options.maxBytes))
      : DEFAULT_MAX_ASSET_BYTES;
  const timeoutMs =
    typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs)
      ? Math.max(100, Math.floor(options.timeoutMs))
      : 15_000;

  return async (
    id: string,
    _spec: AssetPlaceholderSpec,
    context?: {readonly signal?: AbortSignal},
  ): Promise<ArrayBuffer | null> => {
    if (!isSafeAssetId(id)) return null;
    let rel: string;
    if (options.catalog) {
      const catEntry = options.catalog.byId.get(id);
      if (!catEntry) return null;
      rel = catEntry.file ?? (id.toLowerCase().endsWith('.glb') ? id : `${id}.glb`);
    } else {
      rel = id.toLowerCase().endsWith('.glb') ? id : `${id}.glb`;
    }
    if (!isSafeAssetId(rel) || !rel.toLowerCase().endsWith('.glb')) return null;
    const encodedRel = rel.split('/').map(encodeURIComponent).join('/');
    const url = new URL(encodedRel, base);
    if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) {
      throw new Error(`SecurityError: Asset URL escapes baseUrl for "${id}".`);
    }
    const fetchFn = options.fetch ?? globalThis.fetch;
    if (typeof fetchFn !== 'function') {
      throw new Error('fetch is unavailable for createUrlAssetResolver.');
    }
    const controller =
      typeof AbortController !== 'undefined' ? new AbortController() : null;
    const onOptAbort = () => controller?.abort(options.signal?.reason);
    const onCtxAbort = () => controller?.abort(context?.signal?.reason);
    for (const [sig, fn] of [
      [options.signal, onOptAbort],
      [context?.signal, onCtxAbort],
    ] as const) {
      if (!sig) continue;
      if (sig.aborted) fn();
      else sig.addEventListener('abort', fn, {once: true});
    }
    const timer =
      controller && timeoutMs > 0
        ? setTimeout(() => controller.abort(new Error(`Timed out fetching "${id}".`)), timeoutMs)
        : null;
    try {
      const resp = await fetchFn(url.href, {
        headers: options.headers ? {...options.headers} : undefined,
        signal: controller?.signal,
        redirect: 'error',
      });
      if (resp.status === 404) {
        resp.body?.cancel?.().catch(() => {});
        return null;
      }
      if (!resp.ok) {
        resp.body?.cancel?.().catch(() => {});
        throw new Error(`HTTP ${resp.status} fetching asset "${id}".`);
      }
      const cl = resp.headers?.get?.('content-length');
      if (cl) {
        const expected = Number(cl);
        if (Number.isFinite(expected) && expected > maxBytes) {
          resp.body?.cancel?.().catch(() => {});
          throw new AssetLimitError(
            `Asset "${id}" (${expected} B) exceeds maxAssetBytes (${maxBytes} B).`,
          );
        }
      }
      if (resp.body && typeof resp.body.getReader === 'function') {
        const reader = resp.body.getReader();
        const chunks: Uint8Array[] = [];
        let total = 0;
        try {
          while (true) {
            const {done, value} = await reader.read();
            if (done) break;
            if (!value) continue;
            total += value.byteLength;
            if (total > maxBytes) {
              try {
                await reader.cancel();
              } catch {
                // Ignore cancel errors.
              }
              throw new AssetLimitError(
                `Asset "${id}" (>${maxBytes} B) exceeds maxAssetBytes (${maxBytes} B).`,
              );
            }
            chunks.push(value);
          }
        } finally {
          try {
            reader.releaseLock?.();
          } catch {
            // Ignore release errors.
          }
        }
        const merged = new Uint8Array(total);
        let off = 0;
        for (const ch of chunks) {
          merged.set(ch, off);
          off += ch.byteLength;
        }
        return merged.buffer;
      }
      const buf = await resp.arrayBuffer();
      if (buf.byteLength > maxBytes) {
        throw new AssetLimitError(
          `Asset "${id}" (${buf.byteLength} B) exceeds maxAssetBytes (${maxBytes} B).`,
        );
      }
      return buf;
    } finally {
      if (timer !== null) clearTimeout(timer);
      options.signal?.removeEventListener('abort', onOptAbort);
      context?.signal?.removeEventListener('abort', onCtxAbort);
    }
  };
}

/**
 * Wraps an {@link AssetBytesResolver} in an in-memory LRU cache that also
 * coalesces concurrent in-flight fetches for the same asset ID. Returns cloned
 * `ArrayBuffer` copies so caller mutation/transfer cannot poison cached entries.
 * Rejected calls (and by default `null` misses) are not cached.
 */
export function createCachedAssetResolver(
  inner: AssetBytesResolver,
  maxEntriesOrOptions: number | CachedAssetResolverOptions = 64,
): CachedAssetResolver {
  const opts: CachedAssetResolverOptions =
    typeof maxEntriesOrOptions === 'number'
      ? {maxEntries: maxEntriesOrOptions}
      : (maxEntriesOrOptions ?? {});
  const cap =
    typeof opts.maxEntries === 'number' && Number.isFinite(opts.maxEntries)
      ? Math.max(0, Math.floor(opts.maxEntries))
      : 64;
  const maxTotalBytes =
    typeof opts.maxTotalBytes === 'number' && Number.isFinite(opts.maxTotalBytes)
      ? Math.max(0, Math.floor(opts.maxTotalBytes))
      : 128 * 1024 * 1024;
  const cacheMissing = opts.cacheMissing === true;
  const cache = new Map<string, ArrayBuffer | null>();
  const inflight = new Map<string, Promise<ArrayBuffer | null>>();
  let totalBytes = 0;
  let generation = 0;

  const evictKey = (key: string): boolean => {
    if (!cache.has(key)) return false;
    const prev = cache.get(key);
    if (prev) totalBytes -= prev.byteLength;
    return cache.delete(key);
  };

  const raceAbort = (
    p: Promise<ArrayBuffer | null>,
    sig?: AbortSignal,
  ): Promise<ArrayBuffer | null> => {
    if (!sig) return p.then((b) => (b ? b.slice(0) : null));
    if (sig.aborted) {
      return Promise.reject(
        sig.reason instanceof Error ? sig.reason : new Error('Asset resolution aborted.'),
      );
    }
    return new Promise((resolve, reject) => {
      const onAbort = () =>
        reject(
          sig.reason instanceof Error ? sig.reason : new Error('Asset resolution aborted.'),
        );
      sig.addEventListener('abort', onAbort, {once: true});
      p.then(
        (b) => {
          sig.removeEventListener('abort', onAbort);
          resolve(b ? b.slice(0) : null);
        },
        (e) => {
          sig.removeEventListener('abort', onAbort);
          reject(e);
        },
      );
    });
  };

  const fn = (async (
    id: string,
    spec: AssetPlaceholderSpec,
    context?: {readonly signal?: AbortSignal},
  ): Promise<ArrayBuffer | null> => {
    if (cap === 0 || maxTotalBytes === 0) {
      const res = await inner(id, spec, context);
      return res ? cloneToArrayBuffer(res) : null;
    }
    if (cache.has(id)) {
      const hit = cache.get(id)!;
      cache.delete(id);
      cache.set(id, hit);
      return hit ? hit.slice(0) : null;
    }
    const existing = inflight.get(id);
    if (existing) return raceAbort(existing, context?.signal);
    const myGen = generation;
    const p = Promise.resolve()
      .then(() => inner(id, spec))
      .then((res) => {
        const stored = res ? cloneToArrayBuffer(res) : null;
        if (generation === myGen && inflight.get(id) === p) {
          if (stored !== null || cacheMissing) {
            const sz = stored ? stored.byteLength : 0;
            if (sz <= maxTotalBytes) {
              evictKey(id);
              while (cache.size >= cap || totalBytes + sz > maxTotalBytes) {
                const oldest = cache.keys().next().value;
                if (oldest === undefined) break;
                evictKey(oldest);
              }
              cache.set(id, stored);
              totalBytes += sz;
            }
          }
        }
        return stored;
      })
      .finally(() => {
        if (inflight.get(id) === p) inflight.delete(id);
      });
    inflight.set(id, p);
    return raceAbort(p, context?.signal);
  }) as CachedAssetResolver;

  fn.clear = () => {
    generation++;
    cache.clear();
    inflight.clear();
    totalBytes = 0;
  };
  fn.delete = (id: string) => {
    const hadInflight = inflight.delete(id);
    return evictKey(id) || hadInflight;
  };
  Object.defineProperty(fn, 'size', {
    get: () => cache.size,
    enumerable: true,
  });
  return fn;
}

function cloneToArrayBuffer(input: ArrayBuffer | Uint8Array): ArrayBuffer {
  const src =
    input instanceof ArrayBuffer
      ? new Uint8Array(input)
      : new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  const copy = new Uint8Array(src.byteLength);
  copy.set(src);
  return copy.buffer;
}

function toUint8Array(buf: ArrayBuffer | Uint8Array | null | undefined): Uint8Array {
  if (!buf) return new Uint8Array(0);
  if (buf instanceof Uint8Array) {
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  return new Uint8Array(buf);
}

/**
 * Lossless GLB v2 chunk splitter used for asset splicing — strips prototype
 * keys during JSON.parse and does NOT run legacy decoder rejection checks or
 * `onParseGLB` side effects, so Draco/Meshopt/KTX2 assets splice cleanly.
 */
function splitGlbChunks(input: ArrayBuffer | Uint8Array): GLBData {
  const u8 = toUint8Array(input);
  if (u8.byteLength < 20) throw new Error('GLB truncated (header < 20 bytes).');
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  if (dv.getUint32(0, true) !== 0x46546c67) {
    throw new Error('Invalid GLB magic header.');
  }
  const version = dv.getUint32(4, true);
  if (version !== 2) throw new Error(`Unsupported GLB version ${version}.`);
  const totalLen = dv.getUint32(8, true);
  if (totalLen < 20 || totalLen > u8.byteLength) {
    throw new Error('Invalid GLB total length.');
  }
  // tslint:disable-next-line:no-any
  let gltf: any = null;
  let bin: ArrayBuffer = new ArrayBuffer(0);
  let off = 12;
  while (off + 8 <= totalLen) {
    const chunkLen = dv.getUint32(off, true);
    const chunkType = dv.getUint32(off + 4, true);
    off += 8;
    if (chunkLen > totalLen - off) throw new Error('GLB chunk exceeds container length.');
    if (chunkType === 0x4e4f534a && gltf === null) {
      const jsonText = new TextDecoder('utf-8').decode(u8.subarray(off, off + chunkLen));
      gltf = JSON.parse(jsonText, (k, v) => (FORBIDDEN_KEYS.has(k) ? undefined : v));
    } else if (chunkType === 0x004e4942 && bin.byteLength === 0) {
      const copy = new Uint8Array(chunkLen);
      copy.set(u8.subarray(off, off + chunkLen));
      bin = copy.buffer;
    }
    off += chunkLen;
  }
  if (!gltf || typeof gltf !== 'object' || Array.isArray(gltf)) {
    throw new Error('GLB missing valid JSON chunk.');
  }
  return {gltf, bin, lights: []};
}

function decodeBase64DataUri(uri: string, maxBytes: number): Uint8Array | null {
  const comma = uri.indexOf(',');
  if (comma < 0) return null;
  const b64 = uri.slice(comma + 1).replace(/[ \t\r\n]+/g, '');
  const estLen = Math.floor((b64.length * 3) / 4);
  if (estLen > maxBytes + 3 || !STRICT_BASE64_RE.test(b64)) return null;
  try {
    if (typeof atob === 'function') {
      const raw = atob(b64);
      if (raw.length > maxBytes) return null;
      const out = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
      return out;
    }
    // tslint:disable-next-line:no-any
    const Buf = (globalThis as any).Buffer;
    if (typeof Buf?.from === 'function') {
      const out = new Uint8Array(Buf.from(b64, 'base64'));
      return out.byteLength <= maxBytes ? out : null;
    }
  } catch {
    return null;
  }
  return null;
}

// tslint:disable-next-line:no-any Generic glTF JSON clone stripping prototype keys (fails closed on deep nesting).
function safeCloneJson(val: any, depth = 0): any {
  if (val === null || typeof val !== 'object') return val;
  if (depth > MAX_GRAPH_DEPTH) {
    throw new Error('glTF JSON exceeds maximum nesting depth.');
  }
  if (Array.isArray(val)) {
    const out = new Array(val.length);
    for (let i = 0; i < val.length; i++) out[i] = safeCloneJson(val[i], depth + 1);
    return out;
  }
  // tslint:disable-next-line:no-any
  const out: Record<string, any> = {};
  const keys = Object.keys(val);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (FORBIDDEN_KEYS.has(k)) continue;
    out[k] = safeCloneJson(val[k], depth + 1);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Minimal column-major 4x4 matrix & AABB math for `fit` / `anchor`
// ---------------------------------------------------------------------------

interface Aabb {
  min: [number, number, number];
  max: [number, number, number];
}

const IDENTITY_MAT4: readonly number[] = [
  1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1,
];

function mat4Mul(a: readonly number[], b: readonly number[]): number[] {
  const out = new Array<number>(16);
  for (let c = 0; c < 4; c++) {
    const b0 = b[c * 4];
    const b1 = b[c * 4 + 1];
    const b2 = b[c * 4 + 2];
    const b3 = b[c * 4 + 3];
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] =
        a[r] * b0 + a[4 + r] * b1 + a[8 + r] * b2 + a[12 + r] * b3;
    }
  }
  return out;
}

// tslint:disable-next-line:no-any
function mat4FromNode(node: any): number[] {
  if (
    Array.isArray(node?.matrix) &&
    node.matrix.length === 16 &&
    node.matrix.every((v: unknown) => typeof v === 'number' && Number.isFinite(v))
  ) {
    return node.matrix.slice();
  }
  const t = Array.isArray(node?.translation) ? node.translation : [0, 0, 0];
  const r = Array.isArray(node?.rotation) ? node.rotation : [0, 0, 0, 1];
  const s = Array.isArray(node?.scale) ? node.scale : [1, 1, 1];
  const tx = Number.isFinite(t[0]) ? t[0] : 0;
  const ty = Number.isFinite(t[1]) ? t[1] : 0;
  const tz = Number.isFinite(t[2]) ? t[2] : 0;
  const sx = Number.isFinite(s[0]) ? s[0] : 1;
  const sy = Number.isFinite(s[1]) ? s[1] : 1;
  const sz = Number.isFinite(s[2]) ? s[2] : 1;
  let qx = Number.isFinite(r[0]) ? r[0] : 0;
  let qy = Number.isFinite(r[1]) ? r[1] : 0;
  let qz = Number.isFinite(r[2]) ? r[2] : 0;
  let qw = Number.isFinite(r[3]) ? r[3] : 1;
  const ql = Math.hypot(qx, qy, qz, qw);
  if (ql > 1e-8) {
    qx /= ql;
    qy /= ql;
    qz /= ql;
    qw /= ql;
  } else {
    qx = 0;
    qy = 0;
    qz = 0;
    qw = 1;
  }
  const x2 = qx + qx;
  const y2 = qy + qy;
  const z2 = qz + qz;
  const xx = qx * x2;
  const xy = qx * y2;
  const xz = qx * z2;
  const yy = qy * y2;
  const yz = qy * z2;
  const zz = qz * z2;
  const wx = qw * x2;
  const wy = qw * y2;
  const wz = qw * z2;
  return [
    (1 - (yy + zz)) * sx,
    (xy + wz) * sx,
    (xz - wy) * sx,
    0,
    (xy - wz) * sy,
    (1 - (xx + zz)) * sy,
    (yz + wx) * sy,
    0,
    (xz + wy) * sz,
    (yz - wx) * sz,
    (1 - (xx + yy)) * sz,
    0,
    tx,
    ty,
    tz,
    1,
  ];
}

// tslint:disable-next-line:no-any
function worldScaleMagnitudes(
  // tslint:disable-next-line:no-any
  nodes: readonly any[],
  parentOf: ReadonlyMap<number, number>,
  nodeIndex: number,
): [number, number, number] {
  const chain: number[] = [];
  const seen = new Set<number>();
  let cur: number | undefined = nodeIndex;
  while (cur !== undefined && !seen.has(cur) && chain.length < MAX_GRAPH_DEPTH) {
    seen.add(cur);
    chain.push(cur);
    cur = parentOf.get(cur);
  }
  let m: number[] = IDENTITY_MAT4.slice();
  for (let i = chain.length - 1; i >= 0; i--) {
    const n = nodes[chain[i]];
    if (n) m = mat4Mul(m, mat4FromNode(n));
  }
  const safe = (v: number) => (Number.isFinite(v) && v > 1e-6 ? v : 1);
  return [
    safe(Math.hypot(m[0], m[1], m[2])),
    safe(Math.hypot(m[4], m[5], m[6])),
    safe(Math.hypot(m[8], m[9], m[10])),
  ];
}

function expandAabb(dst: Aabb | null, x: number, y: number, z: number): Aabb {
  if (!dst) return {min: [x, y, z], max: [x, y, z]};
  if (x < dst.min[0]) dst.min[0] = x;
  if (y < dst.min[1]) dst.min[1] = y;
  if (z < dst.min[2]) dst.min[2] = z;
  if (x > dst.max[0]) dst.max[0] = x;
  if (y > dst.max[1]) dst.max[1] = y;
  if (z > dst.max[2]) dst.max[2] = z;
  return dst;
}

function expandTransformedAabb(
  dst: Aabb | null,
  src: Aabb,
  m: readonly number[],
): Aabb {
  let out = dst;
  for (let ix = 0; ix < 2; ix++) {
    const x = ix === 0 ? src.min[0] : src.max[0];
    for (let iy = 0; iy < 2; iy++) {
      const y = iy === 0 ? src.min[1] : src.max[1];
      for (let iz = 0; iz < 2; iz++) {
        const z = iz === 0 ? src.min[2] : src.max[2];
        const wx = m[0] * x + m[4] * y + m[8] * z + m[12];
        const wy = m[1] * x + m[5] * y + m[9] * z + m[13];
        const wz = m[2] * x + m[6] * y + m[10] * z + m[14];
        if (Number.isFinite(wx) && Number.isFinite(wy) && Number.isFinite(wz)) {
          out = expandAabb(out, wx, wy, wz);
        }
      }
    }
  }
  return out ?? {min: [0, 0, 0], max: [0, 0, 0]};
}

// tslint:disable-next-line:no-any
function computeMeshBounds(gltf: any, bin: Uint8Array, meshIdx: number): Aabb | null {
  const mesh = gltf?.meshes?.[meshIdx];
  if (!mesh || !Array.isArray(mesh.primitives)) return null;
  let box: Aabb | null = null;
  for (const prim of mesh.primitives) {
    const posIdx = prim?.attributes?.POSITION;
    if (typeof posIdx !== 'number') continue;
    const acc = gltf?.accessors?.[posIdx];
    if (!acc) continue;
    if (
      Array.isArray(acc.min) &&
      acc.min.length >= 3 &&
      Array.isArray(acc.max) &&
      acc.max.length >= 3 &&
      acc.min.slice(0, 3).every((v: unknown) => typeof v === 'number' && Number.isFinite(v)) &&
      acc.max.slice(0, 3).every((v: unknown) => typeof v === 'number' && Number.isFinite(v))
    ) {
      const ct = typeof acc.componentType === 'number' ? acc.componentType : undefined;
      const norm = acc.normalized === true;
      box = expandAabb(
        box,
        denormalizeAccessorValue(acc.min[0], ct, norm),
        denormalizeAccessorValue(acc.min[1], ct, norm),
        denormalizeAccessorValue(acc.min[2], ct, norm),
      );
      box = expandAabb(
        box,
        denormalizeAccessorValue(acc.max[0], ct, norm),
        denormalizeAccessorValue(acc.max[1], ct, norm),
        denormalizeAccessorValue(acc.max[2], ct, norm),
      );
      continue;
    }
    // Fallback: scan uncompressed FLOAT VEC3 POSITION bytes when min/max omitted.
    if (
      acc.componentType === 5126 &&
      acc.type === 'VEC3' &&
      typeof acc.bufferView === 'number' &&
      Number.isInteger(acc.bufferView) &&
      typeof acc.count === 'number' &&
      Number.isInteger(acc.count) &&
      acc.count > 0
    ) {
      const bv = gltf?.bufferViews?.[acc.bufferView];
      if (
        !bv ||
        (bv.buffer !== undefined && bv.buffer !== 0) ||
        bv.extensions?.EXT_meshopt_compression ||
        bv.extensions?.KHR_meshopt_compression
      ) {
        continue;
      }
      const bvOff = bv.byteOffset === undefined ? 0 : bv.byteOffset;
      const bvLen = bv.byteLength;
      const accOff = acc.byteOffset === undefined ? 0 : acc.byteOffset;
      const stride = bv.byteStride === undefined ? 12 : bv.byteStride;
      if (
        typeof bvOff !== 'number' || !Number.isInteger(bvOff) || bvOff < 0 ||
        typeof bvLen !== 'number' || !Number.isInteger(bvLen) || bvLen < 12 ||
        typeof accOff !== 'number' || !Number.isInteger(accOff) || accOff < 0 ||
        typeof stride !== 'number' || !Number.isInteger(stride) || stride < 12
      ) {
        continue;
      }
      const baseOff = bvOff + accOff;
      const maxEnd = Math.min(bin.byteLength, bvOff + bvLen);
      if (baseOff + 12 > maxEnd) continue;
      const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
      const n = Math.min(acc.count, Math.floor((maxEnd - baseOff - 12) / stride) + 1);
      for (let i = 0; i < n; i++) {
        const o = baseOff + i * stride;
        const x = dv.getFloat32(o, true);
        const y = dv.getFloat32(o + 4, true);
        const z = dv.getFloat32(o + 8, true);
        if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
          box = expandAabb(box, x, y, z);
        }
      }
    }
  }
  return box;
}

function computeGltfSubtreeBounds(
  // tslint:disable-next-line:no-any
  gltf: any,
  bin: Uint8Array,
  startIndices: readonly number[],
  includeStartTransform: boolean,
): Aabb | null {
  const nodes = Array.isArray(gltf?.nodes) ? gltf.nodes : [];
  const meshCache = new Map<number, Aabb | null>();
  let total: Aabb | null = null;
  let visits = 0;
  const ancestors = new Set<number>();

  const walk = (idx: number, parentMat: readonly number[], applyOwn: boolean, depth: number) => {
    if (
      idx < 0 ||
      idx >= nodes.length ||
      depth > MAX_GRAPH_DEPTH ||
      visits >= MAX_GRAPH_VISITS ||
      ancestors.has(idx)
    ) {
      return;
    }
    visits++;
    const node = nodes[idx];
    if (!node) return;
    const mat = applyOwn ? mat4Mul(parentMat, mat4FromNode(node)) : parentMat;
    if (typeof node.mesh === 'number') {
      let mb = meshCache.get(node.mesh);
      if (mb === undefined) {
        mb = computeMeshBounds(gltf, bin, node.mesh);
        meshCache.set(node.mesh, mb);
      }
      if (mb) total = expandTransformedAabb(total, mb, mat);
    }
    if (Array.isArray(node.children) && node.children.length > 0) {
      ancestors.add(idx);
      for (const ch of node.children) {
        if (typeof ch === 'number') walk(ch, mat, true, depth + 1);
      }
      ancestors.delete(idx);
    }
  };

  for (const s of startIndices) {
    walk(s, IDENTITY_MAT4, includeStartTransform, 0);
  }
  return total;
}

interface FitTransform {
  translation?: [number, number, number];
  scale?: [number, number, number];
}

function computeFitTransform(
  pBounds: Aabb | null,
  aBounds: Aabb | null,
  pScaleMag: readonly [number, number, number],
  fit: AssetFitMode,
  anchor: AssetAnchorMode,
): FitTransform | null {
  if (!aBounds) return null;
  if (fit === 'none' && anchor === 'origin') return null;

  const aSize: [number, number, number] = [
    aBounds.max[0] - aBounds.min[0],
    aBounds.max[1] - aBounds.min[1],
    aBounds.max[2] - aBounds.min[2],
  ];
  let scale: [number, number, number] = [1, 1, 1];

  if (pBounds && fit !== 'none') {
    const pSize: [number, number, number] = [
      pBounds.max[0] - pBounds.min[0],
      pBounds.max[1] - pBounds.min[1],
      pBounds.max[2] - pBounds.min[2],
    ];
    if (fit === 'stretch') {
      scale = [
        aSize[0] > 1e-6 && pSize[0] > 1e-6 ? pSize[0] / aSize[0] : 1,
        aSize[1] > 1e-6 && pSize[1] > 1e-6 ? pSize[1] / aSize[1] : 1,
        aSize[2] > 1e-6 && pSize[2] > 1e-6 ? pSize[2] / aSize[2] : 1,
      ];
    } else {
      const ratios: number[] = [];
      for (let i = 0; i < 3; i++) {
        const effP = pSize[i] * pScaleMag[i];
        if (aSize[i] > 1e-6 && effP > 1e-6) {
          ratios.push(effP / aSize[i]);
        }
      }
      if (ratios.length > 0) {
        const k = fit === 'cover' ? Math.max(...ratios) : Math.min(...ratios);
        scale = [k / pScaleMag[0], k / pScaleMag[1], k / pScaleMag[2]];
      }
    }
    for (let i = 0; i < 3; i++) {
      if (!Number.isFinite(scale[i]) || scale[i] <= 0) scale[i] = 1;
    }
  }

  let translation: [number, number, number] = [0, 0, 0];
  if (anchor !== 'origin') {
    const aCx = 0.5 * (aBounds.min[0] + aBounds.max[0]);
    const aCy = anchor === 'bottom' ? aBounds.min[1] : 0.5 * (aBounds.min[1] + aBounds.max[1]);
    const aCz = 0.5 * (aBounds.min[2] + aBounds.max[2]);
    const pCx = pBounds ? 0.5 * (pBounds.min[0] + pBounds.max[0]) : 0;
    const pCy = pBounds
      ? anchor === 'bottom'
        ? pBounds.min[1]
        : 0.5 * (pBounds.min[1] + pBounds.max[1])
      : 0;
    const pCz = pBounds ? 0.5 * (pBounds.min[2] + pBounds.max[2]) : 0;
    translation = [
      pCx - scale[0] * aCx,
      pCy - scale[1] * aCy,
      pCz - scale[2] * aCz,
    ];
    for (let i = 0; i < 3; i++) {
      if (!Number.isFinite(translation[i])) translation[i] = 0;
    }
  }

  const hasScale =
    Math.abs(scale[0] - 1) > 1e-5 ||
    Math.abs(scale[1] - 1) > 1e-5 ||
    Math.abs(scale[2] - 1) > 1e-5;
  const hasTrans =
    Math.abs(translation[0]) > 1e-5 ||
    Math.abs(translation[1]) > 1e-5 ||
    Math.abs(translation[2]) > 1e-5;
  if (!hasScale && !hasTrans) return null;
  return {
    ...(hasTrans ? {translation} : {}),
    ...(hasScale ? {scale} : {}),
  };
}

// ---------------------------------------------------------------------------
// Direct lossless glTF 2.0 resource merging & per-instance variant/overrides
// ---------------------------------------------------------------------------

const satAdd = (a: number, b: number): number =>
  a + b > Number.MAX_SAFE_INTEGER ? Number.MAX_SAFE_INTEGER : a + b;
const isNonNegInt = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0;
const checkIdx = (v: unknown, len: number): boolean =>
  v === undefined || (isNonNegInt(v) && v < len);
// tslint:disable-next-line:no-any
const isMeshoptFallbackBuf = (b: any): boolean =>
  Boolean(
    b &&
      typeof b === 'object' &&
      typeof b.uri !== 'string' &&
      (b.extensions?.EXT_meshopt_compression?.fallback === true ||
        b.extensions?.KHR_meshopt_compression?.fallback === true),
  );

// tslint:disable-next-line:no-any
function countGlbTriangles(model: GLBData): number {
  // tslint:disable-next-line:no-any
  const gltf = model.gltf as any;
  const meshes = Array.isArray(gltf?.meshes) ? gltf.meshes : [];
  const accessors = Array.isArray(gltf?.accessors) ? gltf.accessors : [];
  const meshTris: number[] = new Array(meshes.length).fill(0);
  let defSum = 0;
  for (let mi = 0; mi < meshes.length; mi++) {
    let mt = 0;
    for (const prim of meshes[mi]?.primitives ?? []) {
      const mode = typeof prim?.mode === 'number' ? prim.mode : 4;
      const idxAcc = isNonNegInt(prim?.indices) ? accessors[prim.indices] : undefined;
      const count =
        idxAcc && typeof idxAcc.count === 'number'
          ? idxAcc.count
          : isNonNegInt(prim?.attributes?.POSITION)
            ? (accessors[prim.attributes.POSITION]?.count ?? 0)
            : 0;
      if (!Number.isFinite(count) || count <= 0) continue;
      let add = 0;
      if (mode === 4) add = Math.floor(count / 3);
      else if (mode === 5 || mode === 6) add = Math.max(0, Math.floor(count) - 2);
      else if (mode >= 0 && mode <= 3) add = Math.ceil(count / 3);
      mt = satAdd(mt, add);
    }
    meshTris[mi] = mt;
    defSum = satAdd(defSum, mt);
  }
  let nodeSum = 0;
  for (const n of Array.isArray(gltf?.nodes) ? gltf.nodes : []) {
    if (!isNonNegInt(n?.mesh) || n.mesh >= meshTris.length) continue;
    let instances = 1;
    const instAttrs = n?.extensions?.EXT_mesh_gpu_instancing?.attributes;
    if (instAttrs && typeof instAttrs === 'object') {
      for (const ak of Object.keys(instAttrs)) {
        const ai = instAttrs[ak];
        if (isNonNegInt(ai) && typeof accessors[ai]?.count === 'number') {
          instances = Math.max(instances, Math.floor(accessors[ai].count));
        }
      }
    }
    const prod = meshTris[n.mesh] * instances;
    nodeSum = satAdd(
      nodeSum,
      Number.isFinite(prod) ? Math.min(prod, Number.MAX_SAFE_INTEGER) : Number.MAX_SAFE_INTEGER,
    );
  }
  return Math.max(defSum, nodeSum);
}

// tslint:disable-next-line:no-any
function ownObj(obj: any, key: string): Record<string, any> | null {
  return isPlainObj(obj) && hasOwn(obj, key) && isPlainObj(obj[key]) ? obj[key] : null;
}

// tslint:disable-next-line:no-any
function visitExtrasLightmapMoods(extras: any, fn: (entry: Record<string, any>) => boolean): boolean {
  if (!extras || typeof extras !== 'object' || Array.isArray(extras)) return true;
  const maps = [
    ownObj(extras, 'lightMapMoods'),
    ownObj(ownObj(extras, 'xr'), 'lightMapMoods'),
    ownObj(ownObj(extras, 'threeLive'), 'lightMapMoods'),
  ];
  for (const mm of maps) {
    if (!mm) continue;
    for (const mk of Object.keys(mm)) {
      if (FORBIDDEN_KEYS.has(mk)) continue;
      const e = ownObj(mm, mk);
      if (e && !fn(e)) return false;
    }
  }
  const singles = [
    ownObj(extras, 'lightMapElectric'),
    ownObj(ownObj(extras, 'xr'), 'lightMapElectric'),
    ownObj(ownObj(extras, 'threeLive'), 'lightMapElectric'),
  ];
  for (const s of singles) {
    if (s && !fn(s)) return false;
  }
  return true;
}

// tslint:disable-next-line:no-any
function validateMaterialTextureIndices(val: any, nTex: number, depth = 0, forceTexInfo = false): boolean {
  if (!val || typeof val !== 'object') return true;
  if (depth > MAX_GRAPH_DEPTH) return false;
  if (Array.isArray(val)) {
    return val.every((item) => validateMaterialTextureIndices(item, nTex, depth + 1));
  }
  const keys = Object.keys(val);
  if (hasOwn(val, 'index') && (forceTexInfo || keys.every((k) => TEX_INFO_KEYS.has(k)))) {
    if (!isNonNegInt(val.index) || val.index >= nTex) return false;
  }
  for (const k of keys) {
    if (k === 'extras') {
      if (!visitExtrasLightmapMoods(val[k], (e) => !hasOwn(e, 'index') || (isNonNegInt(e.index) && e.index < nTex))) {
        return false;
      }
    } else if (!validateMaterialTextureIndices(val[k], nTex, depth + 1, EXPLICIT_TEX_INFO_KEYS.has(k))) {
      return false;
    }
  }
  return true;
}

// tslint:disable-next-line:no-any
function validateAssetGltfSafety(gltf: any, binLen: number): string | null {
  if (!gltf || typeof gltf !== 'object' || Array.isArray(gltf)) {
    return 'GLB JSON root is not an object.';
  }
  if (!Array.isArray(gltf.nodes) || gltf.nodes.length === 0) {
    return 'Asset GLB contains no nodes.';
  }
  if (gltf.nodes.length > MAX_GRAPH_VISITS) {
    return `Asset GLB exceeds max node count (${MAX_GRAPH_VISITS}).`;
  }
  const nBv = Array.isArray(gltf.bufferViews) ? gltf.bufferViews.length : 0;
  const nAcc = Array.isArray(gltf.accessors) ? gltf.accessors.length : 0;
  const nSamp = Array.isArray(gltf.samplers) ? gltf.samplers.length : 0;
  const nImg = Array.isArray(gltf.images) ? gltf.images.length : 0;
  const nTex = Array.isArray(gltf.textures) ? gltf.textures.length : 0;
  const nMat = Array.isArray(gltf.materials) ? gltf.materials.length : 0;
  const nMesh = Array.isArray(gltf.meshes) ? gltf.meshes.length : 0;
  const nCam = Array.isArray(gltf.cameras) ? gltf.cameras.length : 0;
  const nSkin = Array.isArray(gltf.skins) ? gltf.skins.length : 0;
  const nNode = gltf.nodes.length;
  const nLight = Array.isArray(gltf.extensions?.KHR_lights_punctual?.lights)
    ? gltf.extensions.KHR_lights_punctual.lights.length
    : 0;
  const nVar = Array.isArray(gltf.extensions?.KHR_materials_variants?.variants)
    ? gltf.extensions.KHR_materials_variants.variants.length
    : 0;
  if (nMesh > MAX_ASSET_MESHES) return `Asset exceeds max meshes (${MAX_ASSET_MESHES}).`;
  if (nImg > MAX_ASSET_IMAGES) return `Asset exceeds max images (${MAX_ASSET_IMAGES}).`;

  // Reject required extensions whose root-level tables are not merged by the splicer.
  if (Array.isArray(gltf.extensionsRequired) && gltf.extensions && typeof gltf.extensions === 'object') {
    for (const req of gltf.extensionsRequired) {
      if (
        typeof req === 'string' &&
        hasOwn(gltf.extensions, req) &&
        !MERGED_ROOT_EXTENSIONS.has(req)
      ) {
        return `Unsupported required root extension "${req}" in asset GLB.`;
      }
    }
  }

  const fallbackBufs = new Map<number, number>();
  let totalFallbackBytes = 0;
  if (Array.isArray(gltf.buffers)) {
    for (let i = 0; i < gltf.buffers.length; i++) {
      const b = gltf.buffers[i];
      const uri = b?.uri;
      if (typeof uri === 'string') {
        return `Rejected external or unsupported buffer[${i}].uri in asset GLB.`;
      }
      if (i > 0) {
        if (isMeshoptFallbackBuf(b)) {
          const bl = b.byteLength ?? 0;
          totalFallbackBytes = satAdd(totalFallbackBytes, isNonNegInt(bl) ? bl : 0);
          if (!isNonNegInt(bl) || totalFallbackBytes > MAX_MESHOPT_FALLBACK_BYTES) {
            return `Invalid meshopt fallback buffer[${i}].byteLength.`;
          }
          fallbackBufs.set(i, bl);
        } else if ((Number(b?.byteLength) || 0) > 0) {
          return `Unsupported multi-buffer GLB (buffer[${i}]).`;
        }
      }
    }
  }
  if (Array.isArray(gltf.images)) {
    for (let i = 0; i < nImg; i++) {
      const img = gltf.images[i];
      if (!img || typeof img !== 'object') return `Invalid image[${i}].`;
      if (typeof img.uri === 'string' && !SAFE_IMAGE_DATA_URI_RE.test(img.uri)) {
        return `Rejected external or unsupported image[${i}].uri in asset GLB.`;
      }
      if (!checkIdx(img.bufferView, nBv)) return `Out-of-range image[${i}].bufferView.`;
    }
  }
  if (Array.isArray(gltf.bufferViews)) {
    for (let i = 0; i < nBv; i++) {
      const bv = gltf.bufferViews[i];
      if (!bv || typeof bv !== 'object') return `Invalid bufferView[${i}].`;
      const extM = bv.extensions?.EXT_meshopt_compression;
      const khrM = bv.extensions?.KHR_meshopt_compression;
      const hasMeshopt = (extM && typeof extM === 'object') || (khrM && typeof khrM === 'object');
      const off = bv.byteOffset === undefined ? 0 : bv.byteOffset;
      const len = bv.byteLength;
      if (!isNonNegInt(off) || !isNonNegInt(len)) {
        return `Invalid byteOffset/byteLength in bufferView[${i}].`;
      }
      if (hasMeshopt) {
        const bufIdx = bv.buffer === undefined ? 0 : bv.buffer;
        let targetLen: number;
        if (bufIdx === 0) {
          targetLen = binLen;
        } else if (fallbackBufs.has(bufIdx)) {
          targetLen = fallbackBufs.get(bufIdx)!;
        } else {
          return `Unsupported buffer index ${String(bv.buffer)} in meshopt bufferView[${i}].`;
        }
        if (len > MAX_MESHOPT_FALLBACK_BYTES || satAdd(off, len) > targetLen) {
          return `Meshopt bufferView[${i}] exceeds target buffer bounds.`;
        }
        for (const m of [extM, khrM]) {
          if (!m || typeof m !== 'object') continue;
          if (m.buffer !== undefined && m.buffer !== 0) {
            return `Unsupported meshopt buffer index in bufferView[${i}].`;
          }
          const mo = m.byteOffset === undefined ? 0 : m.byteOffset;
          const ml = m.byteLength;
          if (!isNonNegInt(mo) || !isNonNegInt(ml) || mo + ml > binLen) {
            return `Meshopt bufferView[${i}] out of BIN bounds.`;
          }
        }
        continue;
      }
      if (bv.buffer !== undefined && bv.buffer !== 0) {
        return `Unsupported buffer index ${String(bv.buffer)} in bufferView[${i}].`;
      }
      if (off + len > binLen) {
        return `bufferView[${i}] (${off}+${len}) exceeds BIN size (${binLen}).`;
      }
    }
  }
  if (Array.isArray(gltf.accessors)) {
    for (let i = 0; i < nAcc; i++) {
      const a = gltf.accessors[i];
      if (!a || typeof a !== 'object') return `Invalid accessor[${i}].`;
      if (
        !checkIdx(a.bufferView, nBv) ||
        !checkIdx(a.sparse?.indices?.bufferView, nBv) ||
        !checkIdx(a.sparse?.values?.bufferView, nBv)
      ) {
        return `Out-of-range bufferView in accessor[${i}].`;
      }
    }
  }
  if (Array.isArray(gltf.textures)) {
    for (let i = 0; i < nTex; i++) {
      const t = gltf.textures[i];
      if (!t || typeof t !== 'object') return `Invalid texture[${i}].`;
      if (
        !checkIdx(t.sampler, nSamp) ||
        !checkIdx(t.source, nImg) ||
        !checkIdx(t.extensions?.EXT_texture_webp?.source, nImg) ||
        !checkIdx(t.extensions?.KHR_texture_basisu?.source, nImg) ||
        !checkIdx(t.extensions?.EXT_texture_avif?.source, nImg)
      ) {
        return `Out-of-range reference in texture[${i}].`;
      }
    }
  }
  if (Array.isArray(gltf.materials)) {
    for (let i = 0; i < nMat; i++) {
      if (!validateMaterialTextureIndices(gltf.materials[i], nTex)) {
        return `Out-of-range texture index in material[${i}].`;
      }
    }
  }
  if (Array.isArray(gltf.meshes)) {
    for (let i = 0; i < nMesh; i++) {
      const m = gltf.meshes[i];
      if (!m || !Array.isArray(m.primitives)) return `Invalid mesh[${i}].`;
      for (const p of m.primitives) {
        if (!p || typeof p !== 'object') return `Invalid primitive in mesh[${i}].`;
        if (!checkIdx(p.indices, nAcc) || !checkIdx(p.material, nMat)) {
          return `Out-of-range indices/material in mesh[${i}].`;
        }
        if (p.attributes && typeof p.attributes === 'object') {
          for (const ak of Object.keys(p.attributes)) {
            if (!checkIdx(p.attributes[ak], nAcc)) return `Out-of-range attribute in mesh[${i}].`;
          }
        }
        if (Array.isArray(p.targets)) {
          for (const tgt of p.targets) {
            if (tgt && typeof tgt === 'object') {
              for (const tk of Object.keys(tgt)) {
                if (!checkIdx(tgt[tk], nAcc)) return `Out-of-range target in mesh[${i}].`;
              }
            }
          }
        }
        if (!checkIdx(p.extensions?.KHR_draco_mesh_compression?.bufferView, nBv)) {
          return `Out-of-range Draco bufferView in mesh[${i}].`;
        }
        const mv = p.extensions?.KHR_materials_variants;
        if (mv && Array.isArray(mv.mappings)) {
          for (const mp of mv.mappings) {
            if (!mp || typeof mp !== 'object') continue;
            if (!checkIdx(mp.material, nMat)) return `Out-of-range variant material in mesh[${i}].`;
            if (Array.isArray(mp.variants)) {
              for (const v of mp.variants) {
                if (!isNonNegInt(v) || v >= nVar) {
                  return `Out-of-range variant index in mesh[${i}].`;
                }
              }
            }
          }
        }
      }
    }
  }
  if (Array.isArray(gltf.skins)) {
    for (let i = 0; i < nSkin; i++) {
      const sk = gltf.skins[i];
      if (!sk || typeof sk !== 'object') return `Invalid skin[${i}].`;
      if (!checkIdx(sk.inverseBindMatrices, nAcc) || !checkIdx(sk.skeleton, nNode)) {
        return `Out-of-range reference in skin[${i}].`;
      }
      if (Array.isArray(sk.joints)) {
        for (const j of sk.joints) {
          if (!isNonNegInt(j) || j >= nNode) return `Out-of-range joint in skin[${i}].`;
        }
      }
    }
  }
  // Validate node indices and enforce acyclic single-parent forest (glTF 2.0 §3.7.3.1).
  const parentCount = new Uint8Array(nNode);
  for (let i = 0; i < nNode; i++) {
    const n = gltf.nodes[i];
    if (!n || typeof n !== 'object') return `Invalid node[${i}].`;
    if (
      !checkIdx(n.mesh, nMesh) ||
      !checkIdx(n.camera, nCam) ||
      !checkIdx(n.skin, nSkin) ||
      !checkIdx(n.extensions?.KHR_lights_punctual?.light, nLight)
    ) {
      return `Out-of-range reference in node[${i}].`;
    }
    const instAttrs = n.extensions?.EXT_mesh_gpu_instancing?.attributes;
    if (instAttrs && typeof instAttrs === 'object') {
      for (const ak of Object.keys(instAttrs)) {
        if (!checkIdx(instAttrs[ak], nAcc)) return `Out-of-range instancing accessor in node[${i}].`;
      }
    }
    const lodIds = n.extensions?.MSFT_lod?.ids;
    if (Array.isArray(lodIds)) {
      for (const li of lodIds) {
        if (!isNonNegInt(li) || li >= nNode) return `Out-of-range MSFT_lod id in node[${i}].`;
      }
    }
    if (Array.isArray(n.children)) {
      for (const c of n.children) {
        if (!isNonNegInt(c) || c >= nNode) return `Out-of-range child in node[${i}].`;
        if (parentCount[c] > 0) return `Node[${c}] has multiple parents (invalid glTF hierarchy).`;
        parentCount[c] = 1;
      }
    }
  }
  // 2-pass 3-color iterative DFS: roots first so reverse-indexed chains cannot mask depth,
  // then remaining unvisited nodes to catch disconnected cycles.
  const color = new Uint8Array(nNode); // 0=unvisited, 1=visiting, 2=done
  for (let pass = 0; pass < 2; pass++) {
    for (let start = 0; start < nNode; start++) {
      if (color[start] !== 0 || (pass === 0 && parentCount[start] !== 0)) continue;
      const stack: Array<[number, number]> = [[start, 0]];
      color[start] = 1;
      while (stack.length > 0) {
        if (stack.length > MAX_GRAPH_DEPTH) return 'Asset node hierarchy exceeds max depth.';
        const top = stack[stack.length - 1];
        const ch = gltf.nodes[top[0]].children;
        if (!Array.isArray(ch) || top[1] >= ch.length) {
          color[top[0]] = 2;
          stack.pop();
          continue;
        }
        const next = ch[top[1]++] as number;
        if (color[next] === 1) return `Cyclic node hierarchy detected at node[${next}].`;
        if (color[next] === 0) {
          color[next] = 1;
          stack.push([next, 0]);
        }
      }
    }
  }
  if (Array.isArray(gltf.scenes)) {
    for (let i = 0; i < gltf.scenes.length; i++) {
      const sn = gltf.scenes[i]?.nodes;
      if (Array.isArray(sn)) {
        for (const r of sn) {
          if (!isNonNegInt(r) || r >= nNode) return `Out-of-range root node in scene[${i}].`;
        }
      }
    }
  }
  return null;
}

// tslint:disable-next-line:no-any
function shiftIndex(obj: Record<string, any> | undefined, key: string, base: number): void {
  if (!obj || base === 0 || !hasOwn(obj, key)) return;
  const v = obj[key];
  if (typeof v === 'number' && Number.isInteger(v) && v >= 0) {
    obj[key] = v + base;
  }
}

// tslint:disable-next-line:no-any
function shiftMaterialTextures(val: any, texBase: number, depth = 0, forceTexInfo = false): void {
  if (!val || typeof val !== 'object' || texBase === 0 || depth > MAX_GRAPH_DEPTH) return;
  if (Array.isArray(val)) {
    for (let i = 0; i < val.length; i++) shiftMaterialTextures(val[i], texBase, depth + 1);
    return;
  }
  const keys = Object.keys(val);
  if (
    hasOwn(val, 'index') &&
    typeof val.index === 'number' &&
    Number.isInteger(val.index) &&
    val.index >= 0 &&
    (forceTexInfo || keys.every((k) => TEX_INFO_KEYS.has(k)))
  ) {
    val.index += texBase;
  }
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (k === 'extras') {
      visitExtrasLightmapMoods(val[k], (e) => {
        shiftIndex(e, 'index', texBase);
        return true;
      });
    } else {
      shiftMaterialTextures(val[k], texBase, depth + 1, EXPLICIT_TEX_INFO_KEYS.has(k));
    }
  }
}

// tslint:disable-next-line:no-any
function ensureArray(obj: Record<string, any>, key: string): any[] {
  if (!Array.isArray(obj[key])) obj[key] = [];
  return obj[key];
}

interface PrimVariantMapping {
  readonly variants: readonly number[];
  readonly material: number;
}

interface MergedAssetTemplate {
  readonly ok: true;
  // tslint:disable-next-line:no-any
  readonly templateNodes: any[];
  // tslint:disable-next-line:no-any
  readonly templateSkins: any[];
  readonly rootLocalIndices: number[];
  readonly bounds: Aabb | null;
  readonly bytes: number;
  readonly triangles: number;
  /** Asset-local variant name -> asset-local variant index. */
  readonly variantIndexByName: Map<string, number>;
  /** Remapped base mesh index -> per-primitive asset-local variant mappings (material already shifted to base). */
  readonly primVariantMaps: Map<number, Array<PrimVariantMapping[] | null>>;
  /** Cache of (canonical variant+overrides key) -> (baseMeshIdx -> clonedMeshIdx). */
  readonly instanceMeshCache: Map<string, Map<number, number>>;
}

type CachedAssetEntry =
  | MergedAssetTemplate
  | {readonly ok: false; readonly code: AssetDiagnosticCode; readonly message: string};

// tslint:disable-next-line:no-any
function isPlainObj(v: any): v is Record<string, any> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

// tslint:disable-next-line:no-any
function validateBaseTableShapes(baseGltf: Record<string, any>): boolean {
  const arrKeys = [
    'buffers', 'bufferViews', 'accessors', 'samplers', 'images', 'textures',
    'materials', 'meshes', 'cameras', 'skins', 'nodes', 'extensionsUsed', 'extensionsRequired',
  ];
  for (const k of arrKeys) {
    if (baseGltf[k] !== undefined && !Array.isArray(baseGltf[k])) return false;
  }
  if (baseGltf.extensions !== undefined) {
    if (!isPlainObj(baseGltf.extensions)) return false;
    const mv = baseGltf.extensions.KHR_materials_variants;
    if (mv !== undefined && (!isPlainObj(mv) || (mv.variants !== undefined && !Array.isArray(mv.variants)))) {
      return false;
    }
    const lp = baseGltf.extensions.KHR_lights_punctual;
    if (lp !== undefined && (!isPlainObj(lp) || (lp.lights !== undefined && !Array.isArray(lp.lights)))) {
      return false;
    }
  }
  if (baseGltf.asset !== undefined) {
    if (!isPlainObj(baseGltf.asset)) return false;
    if (baseGltf.asset.extras !== undefined && !isPlainObj(baseGltf.asset.extras)) return false;
  }
  return true;
}

const normVariantName = (v: unknown): string | null => {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t ? t.slice(0, 128) : null;
};

function mergeAssetResources(
  // tslint:disable-next-line:no-any
  baseGltf: Record<string, any>,
  binChunks: Uint8Array[],
  binLenRef: {value: number},
  // tslint:disable-next-line:no-any
  rawAssetGltf: Record<string, any>,
  assetBin: Uint8Array,
  bytes: number,
  triangles: number,
): MergedAssetTemplate {
  if (!validateBaseTableShapes(baseGltf)) {
    throw new Error('Base GLB contains malformed table shapes.');
  }
  const assetGltf = safeCloneJson(rawAssetGltf);

  // Compute asset bounds in asset-root space BEFORE shifting bufferViews/accessors/meshes.
  const sceneIdx =
    typeof assetGltf.scene === 'number' &&
    Number.isInteger(assetGltf.scene) &&
    assetGltf.scene >= 0
      ? assetGltf.scene
      : 0;
  const rawRoots: number[] = Array.isArray(assetGltf.scenes?.[sceneIdx]?.nodes)
    ? Array.from(
        new Set(
          (assetGltf.scenes[sceneIdx].nodes as unknown[]).filter(
            (n): n is number => isNonNegInt(n) && n < assetGltf.nodes.length,
          ),
        ),
      )
    : [];
  const rootLocalIndices =
    rawRoots.length > 0 ? rawRoots : assetGltf.nodes.length > 0 ? [0] : [];
  const bounds = computeGltfSubtreeBounds(
    assetGltf,
    assetBin,
    rootLocalIndices,
    true,
  );

  // Append any meshopt fallback dummy buffers (buffers[1..]) preserving indices.
  const bufRemap = new Map<number, number>();
  if (Array.isArray(assetGltf.buffers) && assetGltf.buffers.length > 1) {
    const baseBufs = ensureArray(baseGltf, 'buffers');
    if (baseBufs.length === 0) baseBufs.push({byteLength: 0});
    for (let bi = 1; bi < assetGltf.buffers.length; bi++) {
      const b = assetGltf.buffers[bi];
      if (isMeshoptFallbackBuf(b)) {
        bufRemap.set(bi, baseBufs.length);
        baseBufs.push(b);
      }
    }
  }

  const pad = (4 - (binLenRef.value % 4)) % 4;
  if (pad > 0) {
    binChunks.push(new Uint8Array(pad));
    binLenRef.value += pad;
  }
  const binOffset = binLenRef.value;
  if (assetBin.byteLength > 0) {
    binChunks.push(assetBin);
    binLenRef.value += assetBin.byteLength;
  }

  // bufferViews
  const bvBase = Array.isArray(baseGltf.bufferViews) ? baseGltf.bufferViews.length : 0;
  if (Array.isArray(assetGltf.bufferViews) && assetGltf.bufferViews.length > 0) {
    const dst = ensureArray(baseGltf, 'bufferViews');
    for (const bv of assetGltf.bufferViews) {
      if (bv && typeof bv === 'object') {
        const extM = bv.extensions?.EXT_meshopt_compression;
        const khrM = bv.extensions?.KHR_meshopt_compression;
        const hasMeshopt = (extM && typeof extM === 'object') || (khrM && typeof khrM === 'object');
        if (hasMeshopt) {
          // Preserve decompressed bv.byteOffset on fallback buffers; shift dual-mode buffer[0] views.
          if (typeof bv.buffer === 'number' && bufRemap.has(bv.buffer)) {
            bv.buffer = bufRemap.get(bv.buffer);
          } else {
            bv.buffer = 0;
            bv.byteOffset = (Number(bv.byteOffset) || 0) + binOffset;
          }
          for (const m of [extM, khrM]) {
            if (m && typeof m === 'object') {
              m.buffer = 0;
              m.byteOffset = (Number(m.byteOffset) || 0) + binOffset;
            }
          }
        } else {
          bv.buffer = 0;
          bv.byteOffset = (Number(bv.byteOffset) || 0) + binOffset;
        }
      }
      dst.push(bv);
    }
  }

  // accessors
  const accBase = Array.isArray(baseGltf.accessors) ? baseGltf.accessors.length : 0;
  if (Array.isArray(assetGltf.accessors) && assetGltf.accessors.length > 0) {
    const dst = ensureArray(baseGltf, 'accessors');
    for (const acc of assetGltf.accessors) {
      shiftIndex(acc, 'bufferView', bvBase);
      shiftIndex(acc?.sparse?.indices, 'bufferView', bvBase);
      shiftIndex(acc?.sparse?.values, 'bufferView', bvBase);
      dst.push(acc);
    }
  }

  // samplers
  const sampBase = Array.isArray(baseGltf.samplers) ? baseGltf.samplers.length : 0;
  if (Array.isArray(assetGltf.samplers) && assetGltf.samplers.length > 0) {
    ensureArray(baseGltf, 'samplers').push(...assetGltf.samplers);
  }

  // images (appending preserves existing base.rawImages[0..imgBase-1] indices!)
  const imgBase = Array.isArray(baseGltf.images) ? baseGltf.images.length : 0;
  if (Array.isArray(assetGltf.images) && assetGltf.images.length > 0) {
    const dst = ensureArray(baseGltf, 'images');
    for (const img of assetGltf.images) {
      shiftIndex(img, 'bufferView', bvBase);
      dst.push(img);
    }
  }

  // textures
  const texBase = Array.isArray(baseGltf.textures) ? baseGltf.textures.length : 0;
  if (Array.isArray(assetGltf.textures) && assetGltf.textures.length > 0) {
    const dst = ensureArray(baseGltf, 'textures');
    for (const tex of assetGltf.textures) {
      shiftIndex(tex, 'sampler', sampBase);
      shiftIndex(tex, 'source', imgBase);
      shiftIndex(tex?.extensions?.EXT_texture_webp, 'source', imgBase);
      shiftIndex(tex?.extensions?.KHR_texture_basisu, 'source', imgBase);
      shiftIndex(tex?.extensions?.EXT_texture_avif, 'source', imgBase);
      dst.push(tex);
    }
  }

  // materials
  const matBase = Array.isArray(baseGltf.materials) ? baseGltf.materials.length : 0;
  if (Array.isArray(assetGltf.materials) && assetGltf.materials.length > 0) {
    const dst = ensureArray(baseGltf, 'materials');
    for (const mat of assetGltf.materials) {
      shiftMaterialTextures(mat, texBase);
      dst.push(mat);
    }
  }

  // KHR_materials_variants (merged lazily by trimmed <=128-char name; keep local map for baking)
  const variantIndexByName = new Map<string, number>();
  const variantLocalToBase = new Map<number, number>();
  const srcVariants = assetGltf.extensions?.KHR_materials_variants?.variants;
  if (Array.isArray(srcVariants) && srcVariants.length > 0) {
    const parsedSrc: Array<[number, string]> = [];
    for (let i = 0; i < srcVariants.length; i++) {
      const nm = normVariantName(srcVariants[i]?.name);
      if (nm) parsedSrc.push([i, nm]);
    }
    if (parsedSrc.length > 0) {
      if (!isPlainObj(baseGltf.extensions)) baseGltf.extensions = {};
      if (!isPlainObj(baseGltf.extensions.KHR_materials_variants)) {
        baseGltf.extensions.KHR_materials_variants = {variants: []};
      }
      const baseVariants = ensureArray(
        baseGltf.extensions.KHR_materials_variants,
        'variants',
      );
      const baseNameToIdx = new Map<string, number>();
      for (let i = 0; i < baseVariants.length; i++) {
        const nm = normVariantName(baseVariants[i]?.name);
        if (nm && !baseNameToIdx.has(nm)) baseNameToIdx.set(nm, i);
      }
      for (const [i, nm] of parsedSrc) {
        if (!variantIndexByName.has(nm)) variantIndexByName.set(nm, i);
        let bi = baseNameToIdx.get(nm);
        if (bi === undefined) {
          bi = baseVariants.length;
          baseVariants.push({name: nm});
          baseNameToIdx.set(nm, bi);
        }
        variantLocalToBase.set(i, bi);
      }
    }
  }

  // meshes
  const meshBase = Array.isArray(baseGltf.meshes) ? baseGltf.meshes.length : 0;
  const primVariantMaps = new Map<number, Array<PrimVariantMapping[] | null>>();
  if (Array.isArray(assetGltf.meshes) && assetGltf.meshes.length > 0) {
    const dst = ensureArray(baseGltf, 'meshes');
    for (let mi = 0; mi < assetGltf.meshes.length; mi++) {
      const mesh = assetGltf.meshes[mi];
      const baseMeshIdx = meshBase + mi;
      const pMaps: Array<PrimVariantMapping[] | null> = [];
      let anyVariantMap = false;
      if (Array.isArray(mesh?.primitives)) {
        for (const prim of mesh.primitives) {
          shiftIndex(prim, 'indices', accBase);
          shiftIndex(prim, 'material', matBase);
          if (prim?.attributes && typeof prim.attributes === 'object') {
            for (const ak of Object.keys(prim.attributes)) {
              shiftIndex(prim.attributes, ak, accBase);
            }
          }
          if (Array.isArray(prim?.targets)) {
            for (const tgt of prim.targets) {
              if (tgt && typeof tgt === 'object') {
                for (const tk of Object.keys(tgt)) shiftIndex(tgt, tk, accBase);
              }
            }
          }
          shiftIndex(prim?.extensions?.KHR_draco_mesh_compression, 'bufferView', bvBase);
          const mv = prim?.extensions?.KHR_materials_variants;
          if (mv && Array.isArray(mv.mappings)) {
            const localMappings: PrimVariantMapping[] = [];
            // tslint:disable-next-line:no-any
            const remappedMappings: any[] = [];
            for (const mp of mv.mappings) {
              if (!mp || typeof mp !== 'object') continue;
              shiftIndex(mp, 'material', matBase);
              if (typeof mp.material === 'number' && Array.isArray(mp.variants)) {
                const origVars = (mp.variants as unknown[]).filter(
                  (v): v is number => isNonNegInt(v) && variantLocalToBase.has(v),
                );
                if (origVars.length > 0) {
                  localMappings.push({variants: origVars, material: mp.material});
                  mp.variants = Array.from(new Set(origVars.map((v) => variantLocalToBase.get(v)!)));
                  remappedMappings.push(mp);
                }
              }
            }
            if (remappedMappings.length > 0) {
              mv.mappings = remappedMappings;
            } else {
              delete prim.extensions.KHR_materials_variants;
              if (Object.keys(prim.extensions).length === 0) delete prim.extensions;
            }
            if (localMappings.length > 0) {
              anyVariantMap = true;
              pMaps.push(localMappings);
            } else {
              pMaps.push(null);
            }
          } else {
            pMaps.push(null);
          }
        }
      }
      if (anyVariantMap) primVariantMaps.set(baseMeshIdx, pMaps);
      dst.push(mesh);
    }
  }

  // cameras
  const camBase = Array.isArray(baseGltf.cameras) ? baseGltf.cameras.length : 0;
  if (Array.isArray(assetGltf.cameras) && assetGltf.cameras.length > 0) {
    ensureArray(baseGltf, 'cameras').push(...assetGltf.cameras);
  }

  // KHR_lights_punctual
  const srcLights = assetGltf.extensions?.KHR_lights_punctual?.lights;
  let lightBase = 0;
  if (Array.isArray(srcLights) && srcLights.length > 0) {
    if (!baseGltf.extensions || typeof baseGltf.extensions !== 'object') {
      baseGltf.extensions = {};
    }
    if (
      !baseGltf.extensions.KHR_lights_punctual ||
      typeof baseGltf.extensions.KHR_lights_punctual !== 'object'
    ) {
      baseGltf.extensions.KHR_lights_punctual = {lights: []};
    }
    const dstLights = ensureArray(baseGltf.extensions.KHR_lights_punctual, 'lights');
    lightBase = dstLights.length;
    dstLights.push(...srcLights);
  }

  // skins (inverseBindMatrices shifted to base; skeleton/joints remain local)
  // tslint:disable-next-line:no-any
  const templateSkins: any[] = Array.isArray(assetGltf.skins) ? assetGltf.skins : [];
  for (const sk of templateSkins) {
    shiftIndex(sk, 'inverseBindMatrices', accBase);
  }

  // templateNodes (mesh/camera/light/instancing shifted to base; children/skin remain local)
  // tslint:disable-next-line:no-any
  const templateNodes: any[] = assetGltf.nodes;
  for (const node of templateNodes) {
    shiftIndex(node, 'mesh', meshBase);
    shiftIndex(node, 'camera', camBase);
    shiftIndex(node?.extensions?.KHR_lights_punctual, 'light', lightBase);
    const instAttrs = node?.extensions?.EXT_mesh_gpu_instancing?.attributes;
    if (instAttrs && typeof instAttrs === 'object') {
      for (const ak of Object.keys(instAttrs)) shiftIndex(instAttrs, ak, accBase);
    }
  }

  // Merge extensionsUsed & extensionsRequired (deduplicated)
  for (const extKey of ['extensionsUsed', 'extensionsRequired']) {
    if (Array.isArray(assetGltf[extKey]) && assetGltf[extKey].length > 0) {
      const dst = ensureArray(baseGltf, extKey);
      const set = new Set(dst);
      for (const name of assetGltf[extKey]) {
        if (typeof name === 'string' && !set.has(name)) {
          set.add(name);
          dst.push(name);
        }
      }
    }
  }
  if (Array.isArray(assetGltf.materials)) {
    for (const lmExt of EXPLICIT_TEX_INFO_KEYS) {
      if (assetGltf.materials.some((m: Record<string, any>) => ownObj(ownObj(m, 'extensions'), lmExt) !== null)) {
        const dst = ensureArray(baseGltf, 'extensionsUsed');
        if (!dst.includes(lmExt)) dst.push(lmExt);
      }
    }
  }

  // Merge asset.extras shallowly (prototype keys already stripped by safeCloneJson)
  if (
    assetGltf.asset?.extras &&
    typeof assetGltf.asset.extras === 'object' &&
    !Array.isArray(assetGltf.asset.extras)
  ) {
    if (!baseGltf.asset || typeof baseGltf.asset !== 'object') {
      baseGltf.asset = {version: '2.0'};
    }
    if (!baseGltf.asset.extras || typeof baseGltf.asset.extras !== 'object') {
      baseGltf.asset.extras = {};
    }
    for (const k of Object.keys(assetGltf.asset.extras)) {
      if (!FORBIDDEN_KEYS.has(k) && !hasOwn(baseGltf.asset.extras, k)) {
        baseGltf.asset.extras[k] = assetGltf.asset.extras[k];
      }
    }
  }

  return {
    ok: true,
    templateNodes,
    templateSkins,
    rootLocalIndices,
    bounds,
    bytes,
    triangles,
    variantIndexByName,
    primVariantMaps,
    instanceMeshCache: new Map(),
  };
}

function mergeNormalizedOverrides(
  wild: NormalizedMatOverride | undefined,
  named: NormalizedMatOverride | undefined,
): NormalizedMatOverride | null {
  if (!wild && !named) return null;
  return {
    baseColor: named?.baseColor ?? wild?.baseColor,
    alpha: named?.alpha ?? wild?.alpha,
    explicitOpacity:
      named?.alpha !== undefined ? named.explicitOpacity : wild?.explicitOpacity,
    roughness: named?.roughness ?? wild?.roughness,
    metalness: named?.metalness ?? wild?.metalness,
    emissive: named?.emissive ?? wild?.emissive,
  };
}

function applyOverrideToMaterial(
  // tslint:disable-next-line:no-any
  mat: Record<string, any>,
  ov: NormalizedMatOverride,
): boolean {
  let needsEmissiveExt = false;
  if (!isPlainObj(mat.pbrMetallicRoughness)) {
    mat.pbrMetallicRoughness = {};
  }
  const pbr = mat.pbrMetallicRoughness;
  if (ov.baseColor || ov.alpha !== undefined) {
    const cur = Array.isArray(pbr.baseColorFactor) && pbr.baseColorFactor.length === 4
      ? pbr.baseColorFactor.slice()
      : [1, 1, 1, 1];
    if (ov.baseColor) {
      cur[0] = ov.baseColor[0];
      cur[1] = ov.baseColor[1];
      cur[2] = ov.baseColor[2];
    }
    if (ov.alpha !== undefined) {
      cur[3] = ov.alpha;
      if (ov.alpha < 1) {
        if (mat.alphaMode === 'MASK') delete mat.alphaCutoff;
        mat.alphaMode = 'BLEND';
      } else if (
        ov.alpha >= 1 &&
        mat.alphaMode === 'BLEND' &&
        (ov.explicitOpacity || !isPlainObj(pbr.baseColorTexture))
      ) {
        mat.alphaMode = 'OPAQUE';
      }
    }
    pbr.baseColorFactor = cur;
  }
  if (ov.roughness !== undefined) pbr.roughnessFactor = ov.roughness;
  if (ov.metalness !== undefined) pbr.metallicFactor = ov.metalness;
  if (ov.emissive) {
    const peak = Math.max(ov.emissive[0], ov.emissive[1], ov.emissive[2]);
    if (peak > 1) {
      mat.emissiveFactor = [
        ov.emissive[0] / peak,
        ov.emissive[1] / peak,
        ov.emissive[2] / peak,
      ];
      if (!isPlainObj(mat.extensions)) {
        mat.extensions = {};
      }
      mat.extensions.KHR_materials_emissive_strength = {emissiveStrength: peak};
      needsEmissiveExt = true;
    } else {
      mat.emissiveFactor = [...ov.emissive];
      if (isPlainObj(mat.extensions) && mat.extensions.KHR_materials_emissive_strength) {
        delete mat.extensions.KHR_materials_emissive_strength;
        if (Object.keys(mat.extensions).length === 0) delete mat.extensions;
      }
    }
  }
  return needsEmissiveExt;
}

function canonicalOverridesKey(
  variantIdx: number | undefined,
  overrides: Readonly<Record<string, AssetMaterialOverride>> | undefined,
): string {
  const entries = overrides
    ? Object.keys(overrides)
        .sort()
        .map((k) => [k, normalizeOverride(overrides[k])])
    : [];
  return JSON.stringify([variantIdx ?? null, entries]);
}

function getOrCloneInstanceMeshes(
  // tslint:disable-next-line:no-any
  baseGltf: Record<string, any>,
  tpl: MergedAssetTemplate,
  variantIdx: number | undefined,
  overrides: Readonly<Record<string, AssetMaterialOverride>> | undefined,
  cloneBudgetRef: {remaining: number},
): Map<number, number> {
  const cacheKey = canonicalOverridesKey(variantIdx, overrides);
  const hit = tpl.instanceMeshCache.get(cacheKey);
  if (hit) return hit;

  const normMap = new Map<string, NormalizedMatOverride>();
  if (overrides) {
    for (const k of Object.keys(overrides)) {
      normMap.set(k, normalizeOverride(overrides[k]));
    }
  }
  const wildOv = normMap.get('*');
  const meshRemap = new Map<number, number>();
  const matCloneCache = new Map<string, number>();
  const origMatsLen = Array.isArray(baseGltf.materials) ? baseGltf.materials.length : 0;
  // tslint:disable-next-line:no-any
  const stagedMats: any[] = [];
  let needsEmissiveExt = false;

  const overrideMatIndex = (matIdx: number | undefined): number | undefined => {
    if (normMap.size === 0) return matIdx;
    const origMat = matIdx !== undefined ? baseGltf.materials?.[matIdx] : undefined;
    const matName = typeof origMat?.name === 'string' ? origMat.name : '';
    const merged = mergeNormalizedOverrides(
      wildOv,
      matName ? normMap.get(matName) : undefined,
    );
    if (!merged) return matIdx;
    const mk = `${matIdx ?? 'default'}:${JSON.stringify(merged)}`;
    let clonedMatIdx = matCloneCache.get(mk);
    if (clonedMatIdx === undefined) {
      const clonedMat = origMat
        ? safeCloneJson(origMat)
        : {
            pbrMetallicRoughness: {
              baseColorFactor: [1, 1, 1, 1],
              metallicFactor: 1,
              roughnessFactor: 1,
            },
          };
      if (applyOverrideToMaterial(clonedMat, merged)) needsEmissiveExt = true;
      clonedMatIdx = origMatsLen + stagedMats.length;
      stagedMats.push(clonedMat);
      matCloneCache.set(mk, clonedMatIdx);
    }
    return clonedMatIdx;
  };

  const seenMeshes = new Set<number>();
  for (const n of tpl.templateNodes) {
    if (typeof n?.mesh === 'number') seenMeshes.add(n.mesh);
  }

  // Pre-verify clone budget to avoid partial/amplified mesh cloning.
  let pendingClones = 0;
  // tslint:disable-next-line:no-any
  const prepared: Array<[number, any, any[]]> = [];

  for (const baseMeshIdx of seenMeshes) {
    const srcMesh = baseGltf.meshes?.[baseMeshIdx];
    if (!srcMesh || !Array.isArray(srcMesh.primitives)) continue;
    const pMaps = tpl.primVariantMaps.get(baseMeshIdx);
    let meshChanged = false;
    // tslint:disable-next-line:no-any
    const clonedPrims: any[] = [];

    for (let pi = 0; pi < srcMesh.primitives.length; pi++) {
      const srcPrim = srcMesh.primitives[pi];
      let matIdx: number | undefined =
        typeof srcPrim.material === 'number' ? srcPrim.material : undefined;
      let primChanged = false;
      let stripVariants = false;

      if (variantIdx !== undefined) {
        if (srcPrim.extensions?.KHR_materials_variants) {
          stripVariants = true;
          primChanged = true;
        }
        const match = pMaps?.[pi]?.find((m) => m.variants.includes(variantIdx));
        if (match) {
          matIdx = match.material;
          primChanged = true;
        }
      }

      const nextMat = overrideMatIndex(matIdx);
      if (nextMat !== matIdx) {
        matIdx = nextMat;
        primChanged = true;
      }

      // If materialOverrides applies without baking a variant, also remap variant mapping materials.
      const srcMappings =
        !stripVariants && normMap.size > 0
          ? srcPrim.extensions?.KHR_materials_variants?.mappings
          : undefined;
      // tslint:disable-next-line:no-any
      let remappedVarMats: number[] | null = null;
      if (Array.isArray(srcMappings)) {
        for (let mi = 0; mi < srcMappings.length; mi++) {
          const origVm = srcMappings[mi]?.material;
          if (typeof origVm === 'number') {
            const ovVm = overrideMatIndex(origVm)!;
            if (ovVm !== origVm) {
              if (!remappedVarMats) {
                remappedVarMats = srcMappings.map((mp: {material?: number}) => mp?.material ?? -1);
              }
              remappedVarMats[mi] = ovVm;
              primChanged = true;
            }
          }
        }
      }

      if (primChanged) {
        meshChanged = true;
        const cp = safeCloneJson(srcPrim);
        if (matIdx !== undefined) cp.material = matIdx;
        if (stripVariants && cp.extensions) {
          delete cp.extensions.KHR_materials_variants;
          if (Object.keys(cp.extensions).length === 0) delete cp.extensions;
        } else if (remappedVarMats && cp.extensions?.KHR_materials_variants?.mappings) {
          for (let mi = 0; mi < remappedVarMats.length; mi++) {
            if (remappedVarMats[mi] >= 0) {
              cp.extensions.KHR_materials_variants.mappings[mi].material = remappedVarMats[mi];
            }
          }
        }
        clonedPrims.push(cp);
      } else {
        clonedPrims.push(null);
      }
    }

    if (meshChanged) {
      pendingClones++;
      if (pendingClones > cloneBudgetRef.remaining) {
        throw new AssetLimitError(
          `Exceeded max cloned override/variant meshes (${MAX_CLONED_MESHES}).`,
        );
      }
      const fullPrims = clonedPrims.map((cp, pi) =>
        cp !== null ? cp : safeCloneJson(srcMesh.primitives[pi]),
      );
      prepared.push([baseMeshIdx, srcMesh, fullPrims]);
    }
  }

  if (stagedMats.length > 0) {
    ensureArray(baseGltf, 'materials').push(...stagedMats);
  }
  if (needsEmissiveExt) {
    const used = ensureArray(baseGltf, 'extensionsUsed');
    if (!used.includes('KHR_materials_emissive_strength')) {
      used.push('KHR_materials_emissive_strength');
    }
  }
  for (const [baseMeshIdx, srcMesh, fullPrims] of prepared) {
    const clonedMesh = safeCloneJson(srcMesh);
    clonedMesh.primitives = fullPrims;
    const newIdx = baseGltf.meshes.length;
    baseGltf.meshes.push(clonedMesh);
    meshRemap.set(baseMeshIdx, newIdx);
    cloneBudgetRef.remaining--;
  }

  tpl.instanceMeshCache.set(cacheKey, meshRemap);
  return meshRemap;
}

/** Finds all nodes carrying `extras.asset` in a compiled GLB scene. */
export function findAssetPlaceholders(
  sceneInput: ArrayBuffer | Uint8Array | GLBData,
): AssetPlaceholderRef[] {
  const model: GLBData =
    sceneInput instanceof ArrayBuffer || sceneInput instanceof Uint8Array
      ? splitGlbChunks(sceneInput)
      : sceneInput;
  const nodes = (
    model.gltf as {nodes?: Array<{name?: string; extras?: Record<string, unknown>}>}
  )?.nodes;
  if (!Array.isArray(nodes)) return [];
  const out: AssetPlaceholderRef[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    const spec = parseAssetPlaceholder(n?.extras?.['asset']);
    if (!spec) continue;
    out.push({
      nodeIndex: i,
      nodeName: typeof n?.name === 'string' && n.name.trim() ? n.name : `node_${i}`,
      spec,
    });
  }
  return out;
}

function positiveLimit(v: number | undefined, min: number, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v)
    ? Math.max(min, Math.floor(v))
    : fallback;
}

// tslint:disable-next-line:no-any
function clearMeshAttachments(node: Record<string, any>, isDetachedDescendant: boolean): void {
  delete node.mesh;
  delete node.skin;
  delete node.weights;
  if (isDetachedDescendant) {
    delete node.camera;
    delete node.extras;
  }
  if (node.extensions && typeof node.extensions === 'object') {
    delete node.extensions.EXT_mesh_gpu_instancing;
    if (isDetachedDescendant) {
      delete node.extensions.KHR_lights_punctual;
    }
    if (Object.keys(node.extensions).length === 0) delete node.extensions;
  }
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw signal.reason instanceof Error
      ? signal.reason
      : new Error('Asset resolution aborted.');
  }
}

/**
 * Resolves `extras.asset` placeholders in `sceneInput` via a host-provided
 * `resolver`, deduplicating binary/mesh/material resources across repeated IDs,
 * applying per-instance `fit`/`anchor` transforms and `variant`/`materialOverrides`,
 * and emitting structured diagnostics while leaving unresolved placeholders intact.
 */
export async function resolveAssetsInGlb(
  sceneInput: ArrayBuffer | Uint8Array | GLBData,
  resolver: AssetBytesResolver,
  limits: AssetResolverLimits = {},
): Promise<AssetResolveResult> {
  const rawMaxBytes = positiveLimit(limits.maxAssetBytes, 1024, DEFAULT_MAX_ASSET_BYTES);
  const maxTotalBytes = positiveLimit(
    limits.maxTotalBytes,
    1024,
    Math.max(rawMaxBytes * 8, 128 * 1024 * 1024),
  );
  const maxBytes = Math.min(rawMaxBytes, maxTotalBytes);
  const maxTris = positiveLimit(limits.maxTriangles, 1, DEFAULT_MAX_ASSET_TRIANGLES);
  const maxTotalTris = positiveLimit(
    limits.maxTotalTriangles,
    1,
    Math.max(maxTris * 16, 4_000_000),
  );
  const maxRefs = positiveLimit(limits.maxAssetRefs, 0, DEFAULT_MAX_ASSET_REFS);

  const inputModel: GLBData =
    sceneInput instanceof ArrayBuffer || sceneInput instanceof Uint8Array
      ? splitGlbChunks(sceneInput)
      : sceneInput;

  const baseGltf = safeCloneJson(inputModel.gltf ?? {});
  const origImgCount = Array.isArray(baseGltf.images) ? baseGltf.images.length : 0;
  let initialBin = toUint8Array(inputModel.bin);
  const placeholders = findAssetPlaceholders(inputModel);
  if (placeholders.length > 0 && Array.isArray(baseGltf.buffers) && baseGltf.buffers[0]?.uri !== undefined) {
    const b0 = baseGltf.buffers[0];
    let ok = false;
    if (
      initialBin.byteLength === 0 &&
      typeof b0.uri === 'string' &&
      SAFE_BUFFER_DATA_URI_RE.test(b0.uri)
    ) {
      const decoded = decodeBase64DataUri(b0.uri, maxTotalBytes);
      if (decoded) {
        initialBin = decoded;
        delete b0.uri;
        b0.byteLength = decoded.byteLength;
        ok = true;
      }
    }
    if (!ok) {
      const firstPh = placeholders[0];
      const origBinCopy = new Uint8Array(initialBin.byteLength);
      origBinCopy.set(initialBin);
      const unmodified: GLBData = {
        ...inputModel,
        gltf: safeCloneJson(inputModel.gltf ?? {}),
        bin: origBinCopy.buffer,
        ...(inputModel.rawImages ? {rawImages: inputModel.rawImages.slice(0, origImgCount)} : {}),
      };
      return {
        model: unmodified,
        glb: limits.skipPackGlb ? new ArrayBuffer(0) : packGLBDataToArrayBuffer(unmodified),
        resolved: [],
        diagnostics: [{
          code: 'ASSET_INVALID_GLB',
          id: firstPh.spec.id,
          nodeName: firstPh.nodeName,
          message: 'Base GLB buffers[0].uri could not be decoded safely.',
        }],
      };
    }
  }
  const binChunks: Uint8Array[] = initialBin.byteLength > 0 ? [initialBin] : [];
  const binLenRef = {value: initialBin.byteLength};
  let cumulativeAssetBytes = initialBin.byteLength;
  let cumulativeTriangles = 0;
  let splicedNodes = 0;
  const cloneBudgetRef = {remaining: MAX_CLONED_MESHES};

  // Track parent links & reference counts so ancestor placeholders run first and
  // shared / scene-root / skin-joint / MSFT_lod descendants are never wiped.
  const parentOf = new Map<number, number>();
  const pinnedNodes = new Set<number>();
  const origNodes = Array.isArray(inputModel.gltf?.nodes) ? inputModel.gltf.nodes : [];
  for (let pi = 0; pi < origNodes.length; pi++) {
    const ch = origNodes[pi]?.children;
    if (Array.isArray(ch)) {
      for (const c of ch) {
        if (isNonNegInt(c) && !parentOf.has(c)) parentOf.set(c, pi);
      }
    }
    const lodIds = origNodes[pi]?.extensions?.MSFT_lod?.ids;
    if (Array.isArray(lodIds)) {
      for (const li of lodIds) if (isNonNegInt(li)) pinnedNodes.add(li);
    }
  }
  if (Array.isArray(baseGltf.scenes)) {
    for (const sc of baseGltf.scenes) {
      if (Array.isArray(sc?.nodes)) {
        for (const r of sc.nodes) if (isNonNegInt(r)) pinnedNodes.add(r);
      }
    }
  }
  if (Array.isArray(baseGltf.skins)) {
    for (const sk of baseGltf.skins) {
      if (isNonNegInt(sk?.skeleton)) pinnedNodes.add(sk.skeleton);
      if (Array.isArray(sk?.joints)) {
        for (const j of sk.joints) if (isNonNegInt(j)) pinnedNodes.add(j);
      }
    }
  }
  const placeholderSet = new Set(placeholders.map((p) => p.nodeIndex));
  const depthCache = new Map<number, number>();
  for (const ph of placeholders) {
    let d = 0;
    let cur = parentOf.get(ph.nodeIndex);
    const seen = new Set<number>([ph.nodeIndex]);
    while (cur !== undefined && !seen.has(cur) && seen.size <= MAX_GRAPH_DEPTH) {
      seen.add(cur);
      if (placeholderSet.has(cur)) d++;
      cur = parentOf.get(cur);
    }
    depthCache.set(ph.nodeIndex, d);
  }
  placeholders.sort(
    (a, b) =>
      (depthCache.get(a.nodeIndex) ?? 0) - (depthCache.get(b.nodeIndex) ?? 0) ||
      a.nodeIndex - b.nodeIndex,
  );
  const resolved: AssetResolutionRecord[] = [];
  const diagnostics: AssetResolveDiagnostic[] = [];
  const cache = new Map<string, CachedAssetEntry>();
  const clearedNodes = new Set<number>();

  let seenRefs = 0;
  for (let idx = 0; idx < placeholders.length; idx++) {
    throwIfAborted(limits.signal);
    const ph = placeholders[idx];
    if (clearedNodes.has(ph.nodeIndex)) continue;

    if (seenRefs >= maxRefs) {
      diagnostics.push({
        code: 'ASSET_LIMIT_EXCEEDED',
        id: ph.spec.id,
        nodeName: ph.nodeName,
        message: `Exceeded maxAssetRefs (${maxRefs}); leaving placeholder "${ph.nodeName}" intact.`,
      });
      continue;
    }
    seenRefs++;

    if (!isSafeAssetId(ph.spec.id)) {
      diagnostics.push({
        code: 'ASSET_INVALID_ID',
        id: ph.spec.id,
        nodeName: ph.nodeName,
        message: `Rejected unsafe asset id "${ph.spec.id}" on node "${ph.nodeName}".`,
      });
      continue;
    }

    const deduped = cache.has(ph.spec.id);
    let entry = cache.get(ph.spec.id);
    if (!entry) {
      let rawBytes: ArrayBuffer | Uint8Array | null | undefined;
      try {
        rawBytes = await resolver(
          ph.spec.id,
          ph.spec,
          limits.signal ? {signal: limits.signal} : undefined,
        );
      } catch (err) {
        if (limits.signal?.aborted) {
          throw err instanceof Error ? err : new Error(String(err));
        }
        const isLimit =
          err instanceof AssetLimitError ||
          (err && typeof err === 'object' && (err as {code?: string}).code === 'ASSET_LIMIT_EXCEEDED');
        entry = {
          ok: false,
          code: isLimit ? 'ASSET_LIMIT_EXCEEDED' : 'ASSET_MISSING',
          message: `Resolver failed for "${ph.spec.id}": ${err instanceof Error ? err.message : String(err)}`,
        };
      }
      throwIfAborted(limits.signal);
      if (!entry) {
        if (!rawBytes) {
          entry = {
            ok: false,
            code: 'ASSET_MISSING',
            message: `Asset "${ph.spec.id}" not found by host resolver.`,
          };
        } else {
          const u8 = toUint8Array(rawBytes);
          if (u8.byteLength > maxBytes) {
            entry = {
              ok: false,
              code: 'ASSET_LIMIT_EXCEEDED',
              message: `Asset "${ph.spec.id}" (${u8.byteLength} B) exceeds maxAssetBytes (${maxBytes} B).`,
            };
          } else if (
            u8.length < 12 ||
            u8[0] !== 0x67 ||
            u8[1] !== 0x6c ||
            u8[2] !== 0x54 ||
            u8[3] !== 0x46
          ) {
            entry = {
              ok: false,
              code: 'ASSET_INVALID_GLB',
              message: `Asset "${ph.spec.id}" does not start with valid glTF binary magic.`,
            };
          } else if (cumulativeAssetBytes + u8.byteLength > maxTotalBytes) {
            entry = {
              ok: false,
              code: 'ASSET_LIMIT_EXCEEDED',
              message: `Asset "${ph.spec.id}" exceeds cumulative maxTotalBytes (${maxTotalBytes} B).`,
            };
          } else {
            try {
              const parsed = splitGlbChunks(u8);
              let assetBin = toUint8Array(parsed.bin);
              // Decode self-contained data: buffer[0] if present with empty BIN chunk.
              if (
                assetBin.byteLength === 0 &&
                Array.isArray(parsed.gltf?.buffers) &&
                typeof parsed.gltf.buffers[0]?.uri === 'string' &&
                SAFE_BUFFER_DATA_URI_RE.test(parsed.gltf.buffers[0].uri)
              ) {
                const decoded = decodeBase64DataUri(parsed.gltf.buffers[0].uri, maxBytes);
                if (!decoded) {
                  throw new Error('Failed to decode or exceeded maxAssetBytes on buffer[0].uri.');
                }
                assetBin = decoded;
                delete parsed.gltf.buffers[0].uri;
                parsed.gltf.buffers[0].byteLength = decoded.byteLength;
              }
              const safetyErr = validateAssetGltfSafety(parsed.gltf, assetBin.byteLength);
              if (safetyErr) {
                entry = {
                  ok: false,
                  code: 'ASSET_INVALID_GLB',
                  message: `Asset "${ph.spec.id}": ${safetyErr}`,
                };
              } else {
                const triangles = countGlbTriangles(parsed);
                const assetNodeCount = Array.isArray(parsed.gltf?.nodes) ? parsed.gltf.nodes.length : 0;
                if (triangles > maxTris) {
                  entry = {
                    ok: false,
                    code: 'ASSET_LIMIT_EXCEEDED',
                    message: `Asset "${ph.spec.id}" (${triangles} tris) exceeds maxTriangles (${maxTris}).`,
                  };
                } else if (satAdd(cumulativeTriangles, triangles) > maxTotalTris) {
                  entry = {
                    ok: false,
                    code: 'ASSET_LIMIT_EXCEEDED',
                    message: `Asset "${ph.spec.id}" exceeds cumulative maxTotalTriangles (${maxTotalTris}).`,
                  };
                } else if (splicedNodes + assetNodeCount > MAX_TOTAL_SPLICED_NODES) {
                  entry = {
                    ok: false,
                    code: 'ASSET_LIMIT_EXCEEDED',
                    message: `Exceeded max total spliced nodes (${MAX_TOTAL_SPLICED_NODES}).`,
                  };
                } else {
                  const pad = (4 - (binLenRef.value % 4)) % 4;
                  if (binLenRef.value + pad + assetBin.byteLength > maxTotalBytes) {
                    entry = {
                      ok: false,
                      code: 'ASSET_LIMIT_EXCEEDED',
                      message: `Asset "${ph.spec.id}" exceeds cumulative maxTotalBytes (${maxTotalBytes} B).`,
                    };
                  } else {
                    entry = mergeAssetResources(
                      baseGltf,
                      binChunks,
                      binLenRef,
                      // tslint:disable-next-line:no-any
                      parsed.gltf as Record<string, any>,
                      assetBin,
                      u8.byteLength,
                      triangles,
                    );
                    cumulativeAssetBytes += u8.byteLength;
                  }
                }
              }
            } catch (err) {
              entry = {
                ok: false,
                code: 'ASSET_INVALID_GLB',
                message: `Failed to parse GLB for "${ph.spec.id}": ${err instanceof Error ? err.message : String(err)}`,
              };
            }
          }
        }
      }
      cache.set(ph.spec.id, entry);
    }

    if (!entry.ok) {
      diagnostics.push({
        code: entry.code,
        id: ph.spec.id,
        nodeName: ph.nodeName,
        message: entry.message,
      });
      continue;
    }

    if (satAdd(cumulativeTriangles, entry.triangles) > maxTotalTris) {
      diagnostics.push({
        code: 'ASSET_LIMIT_EXCEEDED',
        id: ph.spec.id,
        nodeName: ph.nodeName,
        message: `Asset "${ph.spec.id}" exceeds cumulative maxTotalTriangles (${maxTotalTris}).`,
      });
      continue;
    }

    try {
      const nodesArr = ensureArray(baseGltf, 'nodes');
      const phNode = nodesArr[ph.nodeIndex];
      if (!phNode || typeof phNode !== 'object') {
        throw new Error(`Placeholder node ${ph.nodeIndex} missing.`);
      }

      // Compute original placeholder bounds lazily from unmodified inputModel.
      const pBounds = computeGltfSubtreeBounds(
        inputModel.gltf,
        initialBin,
        [ph.nodeIndex],
        false,
      );
      const pScaleMag = worldScaleMagnitudes(origNodes, parentOf, ph.nodeIndex);
      const fitTx = computeFitTransform(
        pBounds,
        entry.bounds,
        pScaleMag,
        ph.spec.fit,
        ph.spec.anchor,
      );
      const addedNodes = entry.templateNodes.length + (fitTx ? 1 : 0);
      if (splicedNodes + addedNodes > MAX_TOTAL_SPLICED_NODES) {
        throw new AssetLimitError(`Exceeded max total spliced nodes (${MAX_TOTAL_SPLICED_NODES}).`);
      }

      // Optional per-instance variant + material overrides (reuses geometry/buffers!).
      let variantIdx: number | undefined;
      let appliedVariant: string | undefined;
      const requestedVar = normVariantName(ph.spec.variant);
      if (requestedVar) {
        const found = entry.variantIndexByName.get(requestedVar);
        if (found === undefined) {
          diagnostics.push({
            code: 'ASSET_VARIANT_NOT_FOUND',
            id: ph.spec.id,
            nodeName: ph.nodeName,
            message: `Variant "${requestedVar}" not found on asset "${ph.spec.id}".`,
          });
        } else {
          variantIdx = found;
          appliedVariant = requestedVar;
        }
      }
      const meshRemap =
        variantIdx !== undefined || ph.spec.materialOverrides
          ? getOrCloneInstanceMeshes(
              baseGltf,
              entry,
              variantIdx,
              ph.spec.materialOverrides,
              cloneBudgetRef,
            )
          : null;

      const skinBase = Array.isArray(baseGltf.skins) ? baseGltf.skins.length : 0;
      const nodeBase = nodesArr.length;

      if (entry.templateSkins.length > 0) {
        const skinsArr = ensureArray(baseGltf, 'skins');
        for (const sk of entry.templateSkins) {
          const skClone = safeCloneJson(sk);
          shiftIndex(skClone, 'skeleton', nodeBase);
          if (Array.isArray(skClone.joints)) {
            skClone.joints = skClone.joints.map((j: unknown) =>
              isNonNegInt(j) ? j + nodeBase : j,
            );
          }
          skinsArr.push(skClone);
        }
      }

      for (const tn of entry.templateNodes) {
        const nc = safeCloneJson(tn);
        if (entry.templateSkins.length > 0) shiftIndex(nc, 'skin', skinBase);
        else delete nc.skin;
        if (Array.isArray(nc.children)) {
          nc.children = nc.children.map((c: unknown) => (isNonNegInt(c) ? c + nodeBase : c));
        }
        if (Array.isArray(nc.extensions?.MSFT_lod?.ids)) {
          nc.extensions.MSFT_lod.ids = nc.extensions.MSFT_lod.ids.map((li: unknown) =>
            isNonNegInt(li) ? li + nodeBase : li,
          );
        }
        if (meshRemap && typeof nc.mesh === 'number') {
          const remapped = meshRemap.get(nc.mesh);
          if (remapped !== undefined) nc.mesh = remapped;
        }
        // Strip embedded extras.asset so re-resolving an exported scene cannot recurse.
        if (nc.extras && typeof nc.extras === 'object') {
          delete nc.extras.asset;
          if (Object.keys(nc.extras).length === 0) delete nc.extras;
        }
        nodesArr.push(nc);
      }

      let attachedChildren = entry.rootLocalIndices.map((r) => nodeBase + r);
      if (fitTx) {
        const wrapperIdx = nodesArr.length;
        nodesArr.push({
          name: `${ph.nodeName}__fit`,
          ...(fitTx.translation ? {translation: fitTx.translation} : {}),
          ...(fitTx.scale ? {scale: fitTx.scale} : {}),
          children: attachedChildren,
        });
        attachedChildren = [wrapperIdx];
      }

      const oldChildren: number[] = Array.isArray(phNode.children)
        ? (phNode.children as unknown[]).filter(
            (c): c is number => isNonNegInt(c) && c < nodeBase && c !== ph.nodeIndex,
          )
        : [];
      clearMeshAttachments(phNode, false);
      phNode.children = attachedChildren;
      if (phNode.extras && typeof phNode.extras === 'object') {
        delete phNode.extras.asset;
        if (Object.keys(phNode.extras).length === 0) delete phNode.extras;
      }

      // Clear detached stand-in descendants unreachable from other live parents/roots/skins.
      if (oldChildren.length > 0) {
        const otherRef = new Set<number>(pinnedNodes);
        for (let ni = 0; ni < nodeBase; ni++) {
          const ch = nodesArr[ni]?.children;
          if (!Array.isArray(ch)) continue;
          for (const c of ch) {
            if (isNonNegInt(c) && c < nodeBase) otherRef.add(c);
          }
        }
        // Collect candidate detached nodes (excluding anything pinned or still parented elsewhere).
        const stale = [...oldChildren];
        const visited = new Set<number>([ph.nodeIndex]);
        while (stale.length > 0) {
          const di = stale.pop()!;
          if (visited.has(di) || clearedNodes.has(di) || pinnedNodes.has(di)) continue;
          visited.add(di);
          // Count remaining live parents outside visited set.
          let liveParent = false;
          if (otherRef.has(di)) {
            for (let ni = 0; ni < nodeBase; ni++) {
              if (visited.has(ni) || clearedNodes.has(ni)) continue;
              const ch = nodesArr[ni]?.children;
              if (Array.isArray(ch) && ch.includes(di)) {
                liveParent = true;
                break;
              }
            }
          }
          if (liveParent) continue;
          clearedNodes.add(di);
          const dn = nodesArr[di];
          if (!dn || typeof dn !== 'object') continue;
          if (Array.isArray(dn.children)) {
            for (const c of dn.children) {
              if (isNonNegInt(c) && c < nodeBase && c !== ph.nodeIndex) stale.push(c);
            }
            delete dn.children;
          }
          clearMeshAttachments(dn, true);
        }
      }

      splicedNodes += addedNodes;
      cumulativeTriangles = satAdd(cumulativeTriangles, entry.triangles);
      resolved.push({
        id: ph.spec.id,
        nodeName: ph.nodeName,
        bytes: entry.bytes,
        triangles: entry.triangles,
        deduped,
        ...(ph.spec.provenance ? {provenance: ph.spec.provenance} : {}),
        ...(ph.spec.license ? {license: ph.spec.license} : {}),
        ...(appliedVariant ? {variant: appliedVariant} : {}),
      });
    } catch (err) {
      const isLimit = err instanceof AssetLimitError;
      diagnostics.push({
        code: isLimit ? 'ASSET_LIMIT_EXCEEDED' : 'ASSET_SPLICE_FAILED',
        id: ph.spec.id,
        nodeName: ph.nodeName,
        message: `Failed to splice "${ph.spec.id}" onto "${ph.nodeName}": ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }

  let outBin: ArrayBuffer = new ArrayBuffer(0);
  if (binLenRef.value > 0) {
    const finalPad = (4 - (binLenRef.value % 4)) % 4;
    const merged = new Uint8Array(binLenRef.value + finalPad);
    let off = 0;
    for (const ch of binChunks) {
      merged.set(ch, off);
      off += ch.byteLength;
    }
    outBin = merged.buffer;
    if (Array.isArray(baseGltf.buffers) && baseGltf.buffers.length > 1) {
      baseGltf.buffers[0] = {byteLength: merged.byteLength};
    } else {
      baseGltf.buffers = [{byteLength: merged.byteLength}];
    }
  } else if (Array.isArray(baseGltf.buffers)) {
    const keep =
      baseGltf.buffers.length > 1 ||
      typeof baseGltf.buffers[0]?.uri === 'string' ||
      isMeshoptFallbackBuf(baseGltf.buffers[0]);
    if (!keep) delete baseGltf.buffers;
  }

  const outModel: GLBData = {
    ...inputModel,
    gltf: baseGltf,
    bin: outBin,
    ...(inputModel.rawImages ? {rawImages: inputModel.rawImages.slice(0, origImgCount)} : {}),
  };

  const outGlb = limits.skipPackGlb
    ? new ArrayBuffer(0)
    : packGLBDataToArrayBuffer(outModel);

  return {
    model: outModel,
    glb: outGlb,
    resolved,
    diagnostics,
  };
}
