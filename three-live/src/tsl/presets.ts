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
 * @fileoverview Loop-Free TSL (`extras.tsl` v1) preset lowerers for non-PBR
 * Three.js materials (`MeshNormalMaterial`, `MeshToonMaterial`).
 *
 * Registered into `getSharedRegistry().tslNonPbrLowerer` by
 * `installTslExtension()` so viewer-only bundles pay 0 B.
 */

import type {TslIrNode, TslMaterialGraph} from './ir';

export interface NonPbrTslLowering {
  readonly tslGraph: TslMaterialGraph;
  readonly unlit?: boolean;
  readonly roughness?: number;
  readonly metalness?: number;
}

/**
 * Builds a canonical `extras.tsl` v1 graph for `MeshNormalMaterial`:
 * `color = normalize(normalWorld) * 0.5 + 0.5`.
 */
export function buildNormalMaterialTslGraph(): TslMaterialGraph {
  const nodes: TslIrNode[] = [
    {op: 'builtin', type: 'vec3', name: 'normalWorld'},
    {op: 'normalize', type: 'vec3', args: [0]},
    {op: 'const', type: 'vec3', value: [0.5, 0.5, 0.5]},
    {op: 'mul', type: 'vec3', args: [1, 2]},
    {op: 'add', type: 'vec3', args: [3, 2]},
  ];
  return {
    version: 1,
    nodes,
    outputs: {color: 4},
  };
}

/**
 * Builds a canonical `extras.tsl` v1 graph for `MeshToonMaterial`:
 * quantized N·L cel bands (`floor(clamp(dot(N, L), 0, 1) * bands) / bands`)
 * scaled with an ambient shadow floor and multiplied by `baseRgb`.
 */
export function buildToonMaterialTslGraph(
  baseRgb: readonly [number, number, number],
  bands = 3,
  lightDir: readonly [number, number, number] = [0.5, 0.8, 0.4],
): TslMaterialGraph {
  const safeBands = Math.max(2, Math.min(16, Math.round(Number.isFinite(bands) ? bands : 3)));
  const lx = Number.isFinite(lightDir[0]) ? lightDir[0] : 0.5;
  const ly = Number.isFinite(lightDir[1]) ? lightDir[1] : 0.8;
  const lz = Number.isFinite(lightDir[2]) ? lightDir[2] : 0.4;
  const lLen = Math.hypot(lx, ly, lz) || 1;
  const nL: [number, number, number] = [lx / lLen, ly / lLen, lz / lLen];
  const br = Number.isFinite(baseRgb[0]) ? Math.max(0, Math.min(1, baseRgb[0])) : 1;
  const bg = Number.isFinite(baseRgb[1]) ? Math.max(0, Math.min(1, baseRgb[1])) : 1;
  const bb = Number.isFinite(baseRgb[2]) ? Math.max(0, Math.min(1, baseRgb[2])) : 1;

  const nodes: TslIrNode[] = [
    {op: 'builtin', type: 'vec3', name: 'normalWorld'}, // 0: normalWorld
    {op: 'normalize', type: 'vec3', args: [0]}, // 1: N
    {op: 'const', type: 'vec3', value: nL}, // 2: L
    {op: 'dot', type: 'float', args: [1, 2]}, // 3: dot(N, L)
    {op: 'const', type: 'float', value: [0]}, // 4: 0.0
    {op: 'const', type: 'float', value: [1]}, // 5: 1.0
    {op: 'clamp', type: 'float', args: [3, 4, 5]}, // 6: ndotl
    {op: 'const', type: 'float', value: [safeBands]}, // 7: bands
    {op: 'mul', type: 'float', args: [6, 7]}, // 8: ndotl * bands
    {op: 'floor', type: 'float', args: [8]}, // 9: floor(ndotl * bands)
    {op: 'div', type: 'float', args: [9, 7]}, // 10: quant
    {op: 'const', type: 'float', value: [0.8]}, // 11: 0.8
    {op: 'mul', type: 'float', args: [10, 11]}, // 12: quant * 0.8
    {op: 'const', type: 'float', value: [0.2]}, // 13: 0.2 ambient floor
    {op: 'add', type: 'float', args: [12, 13]}, // 14: shade scalar
    {op: 'clamp', type: 'float', args: [14, 4, 5]}, // 15: clamped shade
    {op: 'construct', type: 'vec3', args: [15, 15, 15]}, // 16: vec3(shade)
    {op: 'const', type: 'vec3', value: [br, bg, bb]}, // 17: baseRgb
    {op: 'mul', type: 'vec3', args: [17, 16]}, // 18: baseRgb * shade
  ];
  return {
    version: 1,
    nodes,
    outputs: {color: 18},
  };
}

/**
 * Lowers supported non-PBR Three.js materials (`MeshNormalMaterial`,
 * `MeshToonMaterial`) to loop-free `extras.tsl` v1 graphs + PBR fallbacks.
 */
// tslint:disable-next-line:no-any Dynamic Three.js Material instances across realms.
export function lowerNonPbrMaterialToTsl(
  mat: any,
  baseRgb: readonly [number, number, number],
  lightDir: readonly [number, number, number] = [0.5, 0.8, 0.4],
): NonPbrTslLowering | null {
  if (!mat || typeof mat !== 'object') return null;
  const mType = String(mat.type ?? '');
  if (mat.isMeshNormalMaterial || mType === 'MeshNormalMaterial') {
    return {
      tslGraph: buildNormalMaterialTslGraph(),
      unlit: true,
    };
  }
  if (mat.isMeshToonMaterial || mType === 'MeshToonMaterial') {
    const gmW = Number(mat.gradientMap?.image?.width ?? mat.gradientMap?.width ?? 0);
    const bands = Number.isFinite(gmW) && gmW >= 2 ? Math.min(16, Math.round(gmW)) : 3;
    return {
      tslGraph: buildToonMaterialTslGraph(baseRgb, bands, lightDir),
      roughness: 1.0,
      metalness: 0.0,
    };
  }
  return null;
}
