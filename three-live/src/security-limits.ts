/**
 * Copyright 2026 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

/**
 * Host-configurable runtime security quotas for the JS authoring/conversion layer.
 *
 * Initialized from the compile-time `SECURITY_3D_*` defines (matching the strict
 * mobile/untrusted defaults). Trusted local hosts (CLI/MCP with `--limits-profile`
 * or `--max-*`) capture the bootstrap setter prior to `installSandboxHardening()`,
 * which deletes and locks it off `globalThis` so user scripts can never raise limits.
 */

declare const SECURITY_3D_MAX_HEAP_BYTES: number;
declare const SECURITY_3D_MAX_VERTICES: number;
declare const SECURITY_3D_MAX_MESHES: number;
declare const SECURITY_3D_MAX_INDICES: number;
declare const SECURITY_3D_MAX_TEXTURES: number;
declare const SECURITY_3D_MAX_TEXTURE_DIMENSION: number;
declare const SECURITY_3D_MAX_SCRIPT_BYTES: number;

export interface RuntimeSecurityLimits {
  maxHeapBytes: number;
  maxVertices: number;
  maxMeshes: number;
  maxIndices: number;
  maxTextures: number;
  maxTextureDimension: number;
  maxScriptBytes: number;
}

const DEFAULT_LIMITS: Readonly<RuntimeSecurityLimits> = Object.freeze({
  maxHeapBytes:
    typeof SECURITY_3D_MAX_HEAP_BYTES !== 'undefined'
      ? SECURITY_3D_MAX_HEAP_BYTES
      : 16 * 1024 * 1024,
  maxVertices:
    typeof SECURITY_3D_MAX_VERTICES !== 'undefined'
      ? SECURITY_3D_MAX_VERTICES
      : 100_000,
  maxMeshes:
    typeof SECURITY_3D_MAX_MESHES !== 'undefined'
      ? SECURITY_3D_MAX_MESHES
      : 1_000,
  maxIndices:
    typeof SECURITY_3D_MAX_INDICES !== 'undefined'
      ? SECURITY_3D_MAX_INDICES
      : 300_000,
  maxTextures:
    typeof SECURITY_3D_MAX_TEXTURES !== 'undefined'
      ? SECURITY_3D_MAX_TEXTURES
      : 16,
  maxTextureDimension:
    typeof SECURITY_3D_MAX_TEXTURE_DIMENSION !== 'undefined'
      ? SECURITY_3D_MAX_TEXTURE_DIMENSION
      : 2_048,
  maxScriptBytes:
    typeof SECURITY_3D_MAX_SCRIPT_BYTES !== 'undefined'
      ? SECURITY_3D_MAX_SCRIPT_BYTES
      : 1024 * 1024,
});

/** Live quotas consulted by `three-author`, `three-convert`, `three-sandbox-wrappers`, and `compiler-bundle`. */
export const securityLimits: RuntimeSecurityLimits = {...DEFAULT_LIMITS};

function posInt(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 1
    ? Math.floor(v)
    : fallback;
}

/** Updates the active runtime security quotas. Passing `undefined` resets to strict defaults. */
export function configureSecurityLimits(
  overrides?: Partial<RuntimeSecurityLimits>,
): void {
  if (!overrides) {
    Object.assign(securityLimits, DEFAULT_LIMITS);
    return;
  }
  securityLimits.maxHeapBytes = posInt(
    overrides.maxHeapBytes,
    DEFAULT_LIMITS.maxHeapBytes,
  );
  securityLimits.maxVertices = posInt(
    overrides.maxVertices,
    DEFAULT_LIMITS.maxVertices,
  );
  securityLimits.maxMeshes = posInt(
    overrides.maxMeshes,
    DEFAULT_LIMITS.maxMeshes,
  );
  securityLimits.maxIndices = posInt(
    overrides.maxIndices,
    DEFAULT_LIMITS.maxIndices,
  );
  securityLimits.maxTextures = posInt(
    overrides.maxTextures,
    DEFAULT_LIMITS.maxTextures,
  );
  securityLimits.maxTextureDimension = posInt(
    overrides.maxTextureDimension,
    DEFAULT_LIMITS.maxTextureDimension,
  );
  securityLimits.maxScriptBytes = posInt(
    overrides.maxScriptBytes,
    DEFAULT_LIMITS.maxScriptBytes,
  );
}

/** Returns a frozen snapshot of the compile-time strict default quotas. */
export function getDefaultSecurityLimits(): Readonly<RuntimeSecurityLimits> {
  return DEFAULT_LIMITS;
}
