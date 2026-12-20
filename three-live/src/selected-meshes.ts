/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/** Shared parser/serializer for `selected-meshes` (single name or JSON array). */

/** Most meshes one selection may hold (matches Android and iOS runtimes). */
export const MAX_SELECTED_MESHES = 50;

export function normalizeSelectedMeshes(
  names: readonly unknown[] | string | null | undefined,
): string[] {
  const out: string[] = [];
  if (names != null) {
    for (const n of typeof names === 'string' ? [names] : names) {
      const s = typeof n === 'string' ? n.slice(0, 200) : '';
      if (s && !out.includes(s) && out.push(s) >= MAX_SELECTED_MESHES) break;
    }
  }
  return out;
}

export function parseSelectedMeshes(raw: string | null | undefined): string[] {
  const trimmed = raw ? raw.trim() : '';
  if (!trimmed) return [];
  if (trimmed[0] === '[') {
    try {
      const parsed: unknown = JSON.parse(raw!);
      return Array.isArray(parsed) ? normalizeSelectedMeshes(parsed) : [];
    } catch {
      return [];
    }
  }
  return [raw!.slice(0, 200)];
}

export function serializeSelectedMeshes(
  names: readonly unknown[] | string | null | undefined,
): string | null {
  const list = normalizeSelectedMeshes(names);
  if (!list.length) return null;
  return list.length === 1 && list[0].trim()[0] !== '[' ? list[0] : JSON.stringify(list);
}
