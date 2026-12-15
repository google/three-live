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
declare const SECURITY_3D_SANDBOX_TIMEOUT_MS: number;
declare const SECURITY_3D_MAX_CONCURRENT_TASKS: number;

export type SandboxLimitsProfile = 'strict' | 'web' | 'studio';

export interface RuntimeSecurityLimits {
  maxHeapBytes: number;
  maxVertices: number;
  maxMeshes: number;
  maxIndices: number;
  maxTextures: number;
  maxTextureDimension: number;
  maxKtx2TextureBytes: number;
  maxGlslSourceChars: number;
  maxGlslUnroll: number;
  maxBakedShaderTextures: number;
  maxBakedMorphDeltasPerScene: number;
  maxScriptBytes: number;
}

export interface SandboxLimits extends RuntimeSecurityLimits {
  /** Outer Web Worker / iframe watchdog timeout in ms (strict default: 3000). */
  timeoutMs: number;
  /** Maximum concurrent live sandbox workers (strict default: 32). */
  maxConcurrentTasks: number;
}

/**
 * Host-supplied sandbox quota selection: a named preset (`'strict'`, `'web'`,
 * or `'studio'`) or an object with an optional base `profile` and positive
 * finite integer field overrides.
 */
export type SandboxLimitsInput =
  | SandboxLimitsProfile
  | (Partial<SandboxLimits> & {readonly profile?: SandboxLimitsProfile});

const DEFAULT_TIMEOUT_MS =
  typeof SECURITY_3D_SANDBOX_TIMEOUT_MS !== 'undefined'
    ? SECURITY_3D_SANDBOX_TIMEOUT_MS
    : 3_000;
const DEFAULT_CONCURRENT_TASKS =
  typeof SECURITY_3D_MAX_CONCURRENT_TASKS !== 'undefined'
    ? SECURITY_3D_MAX_CONCURRENT_TASKS
    : 32;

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
  maxKtx2TextureBytes: 8 * 1024 * 1024,
  maxGlslSourceChars: 16_384,
  maxGlslUnroll: 8,
  maxBakedShaderTextures: 8,
  maxBakedMorphDeltasPerScene: 131_072,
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
  securityLimits.maxKtx2TextureBytes = posInt(
    overrides.maxKtx2TextureBytes,
    DEFAULT_LIMITS.maxKtx2TextureBytes,
  );
  securityLimits.maxGlslSourceChars = posInt(
    overrides.maxGlslSourceChars,
    DEFAULT_LIMITS.maxGlslSourceChars,
  );
  securityLimits.maxGlslUnroll = posInt(
    overrides.maxGlslUnroll,
    DEFAULT_LIMITS.maxGlslUnroll,
  );
  securityLimits.maxBakedShaderTextures = posInt(
    overrides.maxBakedShaderTextures,
    DEFAULT_LIMITS.maxBakedShaderTextures,
  );
  securityLimits.maxBakedMorphDeltasPerScene = posInt(
    overrides.maxBakedMorphDeltasPerScene,
    DEFAULT_LIMITS.maxBakedMorphDeltasPerScene,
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

const M = 1024 * 1024;
const DEFAULT_SANDBOX_LIMITS: Readonly<SandboxLimits> = Object.freeze({
  ...DEFAULT_LIMITS,
  timeoutMs: DEFAULT_TIMEOUT_MS,
  maxConcurrentTasks: DEFAULT_CONCURRENT_TASKS,
});

const mkPreset = (
  maxHeapBytes: number,
  maxVertices: number,
  maxMeshes: number,
  maxIndices: number,
  maxTextures: number,
  maxTextureDimension: number,
  maxScriptBytes: number,
  timeoutMs: number,
): Readonly<SandboxLimits> =>
  Object.freeze({
    maxHeapBytes,
    maxVertices,
    maxMeshes,
    maxIndices,
    maxTextures,
    maxTextureDimension,
    maxKtx2TextureBytes: DEFAULT_LIMITS.maxKtx2TextureBytes,
    maxGlslSourceChars: DEFAULT_LIMITS.maxGlslSourceChars,
    maxGlslUnroll: DEFAULT_LIMITS.maxGlslUnroll,
    maxBakedShaderTextures: DEFAULT_LIMITS.maxBakedShaderTextures,
    maxBakedMorphDeltasPerScene: DEFAULT_LIMITS.maxBakedMorphDeltasPerScene,
    maxScriptBytes,
    timeoutMs,
    maxConcurrentTasks: DEFAULT_CONCURRENT_TASKS,
  });

const SANDBOX_LIMITS_PRESETS: Readonly<
  Record<SandboxLimitsProfile, Readonly<SandboxLimits>>
> = Object.freeze({
  strict: DEFAULT_SANDBOX_LIMITS,
  web: mkPreset(64 * M, 5e5, 5e3, 1.5e6, 64, 4096, 4 * M, 1e4),
  studio: mkPreset(256 * M, 2e6, 2e4, 6e6, 256, 4096, 16 * M, 3e4),
});

const hasOwn = (o: object, k: string) =>
  Object.prototype.hasOwnProperty.call(o, k);

/** Returns a frozen snapshot of the strict default browser sandbox limits. */
export function getDefaultSandboxLimits(): Readonly<SandboxLimits> {
  return DEFAULT_SANDBOX_LIMITS;
}

/** Returns a frozen preset matching the CLI/MCP `strict`, `web`, or `studio` profile. */
export function getSandboxLimitsPreset(
  profile: SandboxLimitsProfile,
): Readonly<SandboxLimits> {
  if (!hasOwn(SANDBOX_LIMITS_PRESETS, profile)) {
    throw new Error(
      `SecurityError: Invalid sandbox limits profile "${String(profile)}"`,
    );
  }
  return SANDBOX_LIMITS_PRESETS[profile];
}

/**
 * Validates and resolves a host-supplied `SandboxLimitsInput` (fail-closed).
 *
 * - `null` / `undefined` resolves to strict defaults.
 * - Unknown profiles (including `'none'` / `'unlimited'`), non-plain inputs,
 *   or any field that is not a finite positive number `<= Number.MAX_SAFE_INTEGER`
 *   throws a `SecurityError` rather than disabling caps.
 */
export function resolveSandboxLimits(
  input?: SandboxLimitsInput | null,
): Readonly<SandboxLimits> {
  if (input == null) return DEFAULT_SANDBOX_LIMITS;
  if (typeof input === 'string') return getSandboxLimitsPreset(input);
  if (typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('SecurityError: Invalid sandbox limits');
  }
  const rec = input as Record<string, unknown>;
  const out: SandboxLimits = {
    ...(hasOwn(rec, 'profile') && rec['profile'] !== undefined
      ? getSandboxLimitsPreset(rec['profile'] as SandboxLimitsProfile)
      : DEFAULT_SANDBOX_LIMITS),
  };
  for (const key of Object.keys(DEFAULT_SANDBOX_LIMITS) as Array<
    keyof SandboxLimits
  >) {
    if (!hasOwn(rec, key) || rec[key] === undefined) continue;
    const raw = rec[key];
    if (
      typeof raw !== 'number' ||
      !Number.isFinite(raw) ||
      raw < 1 ||
      raw > Number.MAX_SAFE_INTEGER
    ) {
      throw new Error(`SecurityError: Invalid sandbox limit "${key}"`);
    }
    out[key] = Math.floor(raw);
  }
  return Object.freeze(out);
}

/** Maximum glTF morph targets per mesh (GPU attribute & buffer safety cap). */
export const MAX_MORPH_TARGETS_PER_MESH = 16;

/** Maximum joints per glTF skin (portable across mobile GPU UBO limits). */
export const MAX_BONES_PER_SKIN = 128;

/** Maximum skins per glTF scene. */
export const MAX_SKINS_PER_SCENE = 32;

/** Extracts the 7 worker-side authoring/serialization quota fields. */
export function toRuntimeSecurityLimits(
  limits: Readonly<RuntimeSecurityLimits>,
): RuntimeSecurityLimits {
  const out = {...DEFAULT_LIMITS};
  for (const k of Object.keys(DEFAULT_LIMITS) as Array<
    keyof RuntimeSecurityLimits
  >) {
    out[k] = limits[k];
  }
  return out;
}
