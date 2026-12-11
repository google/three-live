/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Opt-in host asset placeholder & GLB resolver (Phase N8).
 *
 * Scripts author placeholder nodes with `userData.asset = { id, fit?, anchor? }`
 * (exported automatically via glTF `node.extras.asset`, 0 core bytes).
 * Hosts call {@link resolveAssetsInGlb} to map approved IDs to GLB bytes,
 * deduplicating repeated IDs and splicing them in via `prepareSceneEdit`.
 * Missing or rejected assets emit structured diagnostics and leave the
 * placeholder intact.
 */

import {
  packGLBDataToArrayBuffer,
  parseGLB,
  type GLBData,
} from './glb-utils';
import {prepareSceneEdit} from './plugins/edits';

export type AssetFitMode = 'none' | 'contain' | 'cover' | 'stretch';
export type AssetAnchorMode = 'bottom' | 'center' | 'origin';

export interface AssetPlaceholderSpec {
  readonly id: string;
  readonly fit: AssetFitMode;
  readonly anchor: AssetAnchorMode;
  readonly provenance?: string;
  readonly license?: string;
}

export interface AssetPlaceholderRef {
  readonly nodeIndex: number;
  readonly nodeName: string;
  readonly spec: AssetPlaceholderSpec;
}

export interface AssetResolverLimits {
  readonly maxAssetBytes?: number;
  readonly maxTriangles?: number;
  readonly maxAssetRefs?: number;
}

export type AssetDiagnosticCode =
  | 'ASSET_MISSING'
  | 'ASSET_INVALID_ID'
  | 'ASSET_LIMIT_EXCEEDED'
  | 'ASSET_INVALID_GLB'
  | 'ASSET_SPLICE_FAILED';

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
) =>
  | ArrayBuffer
  | Uint8Array
  | null
  | undefined
  | Promise<ArrayBuffer | Uint8Array | null | undefined>;

export const DEFAULT_MAX_ASSET_BYTES = 16 * 1024 * 1024;
export const DEFAULT_MAX_ASSET_TRIANGLES = 250_000;
export const DEFAULT_MAX_ASSET_REFS = 64;

const SAFE_ID_RE = /^[a-zA-Z0-9._/-]{1,128}$/;
const VALID_FITS = new Set<AssetFitMode>(['none', 'contain', 'cover', 'stretch']);
const VALID_ANCHORS = new Set<AssetAnchorMode>(['bottom', 'center', 'origin']);

/** Validates that `id` is a safe catalog identifier (no traversal or URL scheme). */
export function isSafeAssetId(id: unknown): id is string {
  if (typeof id !== 'string') return false;
  if (!SAFE_ID_RE.test(id)) return false;
  if (id.startsWith('/') || id.endsWith('/') || id.includes('..') || id.includes('//')) {
    return false;
  }
  return true;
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
  return {
    id,
    fit,
    anchor,
    ...(provenance ? {provenance} : {}),
    ...(license ? {license} : {}),
  };
}

function toArrayBuffer(input: ArrayBuffer | Uint8Array): ArrayBuffer {
  if (input instanceof ArrayBuffer) return input;
  return input.buffer.slice(
    input.byteOffset,
    input.byteOffset + input.byteLength,
  ) as ArrayBuffer;
}

function countGlbTriangles(model: GLBData): number {
  const gltf = model.gltf as {
    meshes?: Array<{
      primitives?: Array<{
        indices?: number;
        attributes?: {POSITION?: number};
      }>;
    }>;
    accessors?: Array<{count?: number}>;
  };
  let tris = 0;
  for (const mesh of gltf.meshes ?? []) {
    for (const prim of mesh.primitives ?? []) {
      const idxAcc =
        typeof prim.indices === 'number'
          ? gltf.accessors?.[prim.indices]
          : undefined;
      if (idxAcc && typeof idxAcc.count === 'number') {
        tris += Math.floor(idxAcc.count / 3);
      } else if (typeof prim.attributes?.POSITION === 'number') {
        const posAcc = gltf.accessors?.[prim.attributes.POSITION];
        if (posAcc && typeof posAcc.count === 'number') {
          tris += Math.floor(posAcc.count / 3);
        }
      }
    }
  }
  return tris;
}

/** Finds all nodes carrying `extras.asset` in a compiled GLB scene. */
export function findAssetPlaceholders(
  sceneInput: ArrayBuffer | Uint8Array | GLBData,
): AssetPlaceholderRef[] {
  const model: GLBData =
    sceneInput instanceof ArrayBuffer || sceneInput instanceof Uint8Array
      ? parseGLB(toArrayBuffer(sceneInput))
      : sceneInput;
  const nodes = (model.gltf as {nodes?: Array<{name?: string; extras?: Record<string, unknown>}>})
    .nodes;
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

/**
 * Resolves `extras.asset` placeholders in `sceneInput` via host-provided `resolver`,
 * deduplicating repeated asset IDs and splicing approved GLBs via `prepareSceneEdit`.
 * Missing or rejected assets emit structured diagnostics and leave placeholders intact.
 */
export async function resolveAssetsInGlb(
  sceneInput: ArrayBuffer | Uint8Array | GLBData,
  resolver: AssetBytesResolver,
  limits: AssetResolverLimits = {},
): Promise<AssetResolveResult> {
  const maxBytes = Math.max(1024, limits.maxAssetBytes ?? DEFAULT_MAX_ASSET_BYTES);
  const maxTris = Math.max(1, limits.maxTriangles ?? DEFAULT_MAX_ASSET_TRIANGLES);
  const maxRefs = Math.max(1, limits.maxAssetRefs ?? DEFAULT_MAX_ASSET_REFS);

  let currentModel: GLBData =
    sceneInput instanceof ArrayBuffer || sceneInput instanceof Uint8Array
      ? parseGLB(toArrayBuffer(sceneInput))
      : sceneInput;

  const placeholders = findAssetPlaceholders(currentModel);
  const resolved: AssetResolutionRecord[] = [];
  const diagnostics: AssetResolveDiagnostic[] = [];

  type CachedEntry =
    | {ok: true; model: GLBData; bytes: number; triangles: number}
    | {ok: false; code: AssetDiagnosticCode; message: string};
  const cache = new Map<string, CachedEntry>();

  for (let idx = 0; idx < placeholders.length; idx++) {
    const ph = placeholders[idx];
    if (idx >= maxRefs) {
      diagnostics.push({
        code: 'ASSET_LIMIT_EXCEEDED',
        id: ph.spec.id,
        nodeName: ph.nodeName,
        message: `Exceeded maxAssetRefs (${maxRefs}); leaving placeholder "${ph.nodeName}" intact.`,
      });
      continue;
    }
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
        rawBytes = await resolver(ph.spec.id, ph.spec);
      } catch (err) {
        entry = {
          ok: false,
          code: 'ASSET_MISSING',
          message: `Resolver threw for "${ph.spec.id}": ${String(err)}`,
        };
      }
      if (!entry) {
        if (!rawBytes) {
          entry = {
            ok: false,
            code: 'ASSET_MISSING',
            message: `Asset "${ph.spec.id}" not found by host resolver.`,
          };
        } else {
          const buf = toArrayBuffer(rawBytes);
          const u8 = new Uint8Array(buf);
          if (buf.byteLength > maxBytes) {
            entry = {
              ok: false,
              code: 'ASSET_LIMIT_EXCEEDED',
              message: `Asset "${ph.spec.id}" (${buf.byteLength} B) exceeds maxAssetBytes (${maxBytes} B).`,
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
          } else {
            try {
              const parsed = parseGLB(buf);
              const triangles = countGlbTriangles(parsed);
              if (triangles > maxTris) {
                entry = {
                  ok: false,
                  code: 'ASSET_LIMIT_EXCEEDED',
                  message: `Asset "${ph.spec.id}" (${triangles} tris) exceeds maxTriangles (${maxTris}).`,
                };
              } else {
                entry = {ok: true, model: parsed, bytes: buf.byteLength, triangles};
              }
            } catch (err) {
              entry = {
                ok: false,
                code: 'ASSET_INVALID_GLB',
                message: `Failed to parse GLB for "${ph.spec.id}": ${String(err)}`,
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

    try {
      const prepared = prepareSceneEdit(currentModel, entry.model, {
        target: ph.nodeName,
        mode: 'replace',
      });
      currentModel = prepared.model;
      resolved.push({
        id: ph.spec.id,
        nodeName: ph.nodeName,
        bytes: entry.bytes,
        triangles: entry.triangles,
        deduped,
        ...(ph.spec.provenance ? {provenance: ph.spec.provenance} : {}),
        ...(ph.spec.license ? {license: ph.spec.license} : {}),
      });
    } catch (err) {
      diagnostics.push({
        code: 'ASSET_SPLICE_FAILED',
        id: ph.spec.id,
        nodeName: ph.nodeName,
        message: `Failed to splice "${ph.spec.id}" onto "${ph.nodeName}": ${String(err)}`,
      });
    }
  }

  return {
    model: currentModel,
    glb: packGLBDataToArrayBuffer(currentModel),
    resolved,
    diagnostics,
  };
}
