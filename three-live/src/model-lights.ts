/**
 * @license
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
 * @fileoverview Resolves scene lights into world space through the viewer's
 * `modelRootMatrix` (turntable `auto-rotate`, AR placement).
 *
 * Lights authored in the loaded scene (glTF `KHR_lights_punctual`, scene
 * script `THREE.*Light`s) are part of the model, exactly like its meshes, so
 * they inherit the model root transform. Turning the turntable is then
 * equivalent to orbiting the camera (the documented `auto-rotate` contract):
 * a house's sun stays where its solar study put it while the house turns.
 *
 * Lights flagged `worldSpace: true` (the viewer's default studio lights and
 * WebXR real-world light estimates) stay fixed in world space, matching
 * `MeshGpu.worldSpace`.
 *
 * Pure module with no top-level side effects.
 */

/** Minimal light shape transformed by `resolveWorldLights`. */
export interface ModelLightLike {
  readonly type?: string;
  readonly position?: readonly number[];
  readonly direction?: readonly number[];
  /** When true, the light is already in world space (skip `modelRootMatrix`). */
  readonly worldSpace?: boolean;
}

/** True when `m` is (numerically) the 4x4 identity matrix. */
export function isIdentityMat4(m: ArrayLike<number> | null | undefined): boolean {
  if (!m) return true;
  for (let i = 0; i < 16; i++) {
    const want = i % 5 === 0 ? 1 : 0;
    if (Math.abs((m[i] ?? want) - want) > 1e-7) return false;
  }
  return true;
}

/** Rotates (and optionally normalizes) direction `d` by the 3x3 part of `m`. */
export function rotateDir(
  m: ArrayLike<number>,
  d: readonly number[],
  normalize = false,
): [number, number, number] {
  const x = d[0] ?? 0;
  const y = d[1] ?? 0;
  const z = d[2] ?? 0;
  let ox = m[0] * x + m[4] * y + m[8] * z;
  let oy = m[1] * x + m[5] * y + m[9] * z;
  let oz = m[2] * x + m[6] * y + m[10] * z;
  if (normalize) {
    const len = Math.hypot(ox, oy, oz);
    if (len > 1e-12) {
      ox /= len;
      oy /= len;
      oz /= len;
    }
  }
  return [ox, oy, oz];
}

/** Transforms point `p` by the affine 4x4 matrix `m`. */
export function transformPoint(
  m: ArrayLike<number>,
  p: readonly number[],
): [number, number, number] {
  const x = p[0] ?? 0;
  const y = p[1] ?? 0;
  const z = p[2] ?? 0;
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
  ];
}

/**
 * Returns `lights` with every model-space light's `position` / `direction`
 * transformed by `modelRoot`. Returns the input array unchanged (no
 * allocation) when `modelRoot` is identity; otherwise ambient and
 * `worldSpace` light objects are passed through as-is. Order and all other fields
 * (`shadow`, `color`, cone angles, ...) are preserved, so light slot indices
 * stay aligned across the WebGL2, WebGPU, and shadow-map paths.
 */
export function resolveWorldLights<T extends ModelLightLike>(
  lights: readonly T[] | null | undefined,
  modelRoot: ArrayLike<number> | null | undefined,
): readonly T[] {
  const src = lights ?? [];
  if (src.length === 0 || isIdentityMat4(modelRoot)) return src;
  const m = modelRoot!;
  return src.map((l) => {
    if (!l || l.worldSpace === true || l.type === 'ambient') return l;
    const o: {position?: number[]; direction?: number[]} = {};
    if (l.position) {
      // A hemisphere light's `position` is its sky axis (a direction).
      o.position =
        l.type === 'hemisphere'
          ? rotateDir(m, l.position, true)
          : transformPoint(m, l.position);
    }
    if (l.direction) o.direction = rotateDir(m, l.direction, true);
    return {...l, ...o};
  });
}
