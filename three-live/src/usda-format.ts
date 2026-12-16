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
 * @fileoverview Shared USDA text formatting helpers (numbers, arrays, and
 * sanitized identifiers / string literals) used by the static USD writer in
 * `three-convert.ts` and the opt-in animated/skinned USD extension
 * (`usdz-anim-ext.ts`). Zero imports, so add-on bundles reuse it cheaply.
 */

declare const ENABLE_NATIVE_HOOKS: boolean;

/** Returns `v` when it is a finite number, else `fb`. */
export const finUsd = (v: unknown, fb: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? v : fb;

/** Reads a finite `[x, y, z]` triple (each component falling back to `fb`). */
export const v3Usd = (a: unknown, fb: number): [number, number, number] =>
  Array.isArray(a) && a.length >= 3
    ? [finUsd(a[0], fb), finUsd(a[1], fb), finUsd(a[2], fb)]
    : [fb, fb, fb];

/**
 * Sanitizes an untrusted string into a valid USD identifier (`^[A-Za-z_][A-Za-z0-9_]*$`),
 * preventing USDA scene graph and asset reference injection.
 */
export function sanitizeUsdIdentifier(
  name: string | undefined,
  fallback: string,
): string {
  if (!name || typeof name !== 'string') return fallback;
  let clean = name.replace(/[^A-Za-z0-9_]/g, '_');
  if (/^[0-9]/.test(clean)) {
    clean = '_' + clean;
  }
  return clean || fallback;
}

/**
 * Escapes backslashes and double quotes and strips ASCII control characters
 * (`\x00`–`\x1F`, `\x7F`) before interpolating an untrusted string into a USDA
 * double-quoted literal (P1-5 / WEB-11).
 */
export function sanitizeUsdStringLiteral(val: unknown): string {
  return String(val ?? '')
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"');
}

export function formatNum(n: number): string {
  if (n === 0 || n - n !== 0) return '0';
  const a = n < 0 ? -n : n;
  if (a < 1e-7) return '0';
  if (a < 1e9 && (n | 0) === n) return `${n}.0`;
  const str = Number(n.toFixed(5)).toString();
  return str.indexOf('.') === -1 ? `${str}.0` : str;
}

export const f3 = (a: number, b: number, c: number): string =>
  `(${formatNum(a)}, ${formatNum(b)}, ${formatNum(c)})`;
export const f4 = (a: number, b: number, c: number, d: number): string =>
  `(${formatNum(a)}, ${formatNum(b)}, ${formatNum(c)}, ${formatNum(d)})`;

export function formatPointsArray(positions: Float32Array): string {
  if (typeof ENABLE_NATIVE_HOOKS !== 'undefined' && ENABLE_NATIVE_HOOKS) {
    const nativeFn = (globalThis as any)
      .__three_live_native_format_usda_points__;
    if (typeof nativeFn === 'function') {
      return nativeFn(positions);
    }
  }
  const posCount = positions.length / 3;
  const parts: string[] = new Array(posCount);
  for (let i = 0; i < posCount; i++) {
    parts[i] = f3(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]);
  }
  return parts.join(', ');
}

export function formatUVsArray(uvs: Float32Array, posCount: number): string {
  if (typeof ENABLE_NATIVE_HOOKS !== 'undefined' && ENABLE_NATIVE_HOOKS) {
    const nativeFn = (globalThis as any).__three_live_native_format_usda_uvs__;
    if (typeof nativeFn === 'function') {
      return nativeFn(uvs);
    }
  }
  const parts: string[] = new Array(posCount);
  for (let i = 0; i < posCount; i++) {
    parts[i] = `(${formatNum(uvs[i * 2])}, ${formatNum(1.0 - uvs[i * 2 + 1])})`;
  }
  return parts.join(', ');
}

export function formatIndicesArray(
  indices: Uint16Array | Uint32Array | number[],
): string {
  if (typeof ENABLE_NATIVE_HOOKS !== 'undefined' && ENABLE_NATIVE_HOOKS) {
    const nativeFn = (globalThis as any).__three_live_native_format_usda_ints__;
    if (typeof nativeFn === 'function') {
      return nativeFn(indices);
    }
  }
  return Array.from(indices).join(', ');
}

export function formatFloatsArray(values: Float32Array): string {
  if (typeof ENABLE_NATIVE_HOOKS !== 'undefined' && ENABLE_NATIVE_HOOKS) {
    const nativeFn = (globalThis as any)
      .__three_live_native_format_usda_floats__;
    if (typeof nativeFn === 'function') {
      return nativeFn(values);
    }
  }
  const parts = new Array<string>(values.length);
  for (let i = 0; i < values.length; i++) parts[i] = formatNum(values[i]!);
  return parts.join(', ');
}

