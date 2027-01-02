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
 * @fileoverview Entry point for `three-live-tsl.min.js` (`three-live/tsl`).
 *
 * WebGL2 & WebGPU shader compilation is now handled natively by upstream
 * Three.js (`three/tsl` + `WebGPURenderer`). This module retains the portable
 * TSL IR validator and USDZ `UsdShade` / MaterialX lowering (`tsl/usdz.ts`).
 */

import {
  getSharedRegistry,
  registerPlugin,
  registerWorkerExtensionInstaller,
  type HydratedWebGPUTslMaterial,
  type ThreeLivePlugin,
  type TslWebGPUHydrator,
} from './plugin';
import {entryMeshes} from './renderer-adapter';
import {installTslExtension, type TSLNodeLike} from './tsl/author';
import {bakeTslFallbackPbr} from './tsl/bake';
import {lowerNonPbrMaterialToTsl} from './tsl/presets';
import {compileGlslToTsl} from './tsl/from-glsl';
import {patchThreeMaterialShaderWithTsl} from './tsl/glsl';
import {
  MAX_TSL_UNIFORMS,
  packUniformVec4,
  TSL_EXTRAS_KEY,
  validateTslGraph,
  type ValidatedTslGraph,
} from './tsl/ir';
import {serializeTslToUsda, type CompiledTslUsda} from './tsl/usdz';

interface TslMaterialRuntime {
  matName: string;
  graph: ValidatedTslGraph;
  paramsArray: Float32Array;
  timeUniform: {value: number};
  webgpuHandle?: HydratedWebGPUTslMaterial;
}

interface TslViewerState {
  materials: TslMaterialRuntime[];
  hasAnimated: boolean;
  elapsedSec: number;
}

const viewerTslStates = new WeakMap<object, TslViewerState>();

function attachTslToThreeMaterial(
  // tslint:disable-next-line:no-any Dynamic Three.js material across realms
  mat: any,
  state: TslViewerState,
  webgpuHydrator?: TslWebGPUHydrator,
  // tslint:disable-next-line:no-any Returns replacement material (WebGPU) or original
): any {
  if (!mat || typeof mat !== 'object') return mat;
  const rawTsl = mat.userData?.[TSL_EXTRAS_KEY];
  if (!rawTsl || mat.userData?.__tlTslPatched) return mat;

  const validated = validateTslGraph(rawTsl);
  if (!validated.ok) return mat;
  const graph = validated.graph;

  const paramsArray = new Float32Array(MAX_TSL_UNIFORMS * 4);
  for (const u of graph.uniformSlots) {
    paramsArray[u.slot * 4] = u.defaultVec4[0];
    paramsArray[u.slot * 4 + 1] = u.defaultVec4[1];
    paramsArray[u.slot * 4 + 2] = u.defaultVec4[2];
    paramsArray[u.slot * 4 + 3] = u.defaultVec4[3];
  }
  const timeUniform = {value: state.elapsedSec};

  // Native `three/tsl` `MeshStandardNodeMaterial` path on `WebGPURenderer`.
  if (webgpuHydrator) {
    const hydrated = webgpuHydrator(mat, graph, state.elapsedSec);
    if (hydrated && hydrated.material) {
      mat.userData.__tlTslPatched = true;
      state.materials.push({
        matName: typeof mat.name === 'string' ? mat.name : '',
        graph,
        paramsArray,
        timeUniform,
        webgpuHandle: hydrated,
      });
      if (graph.usesTime) {
        state.hasAnimated = true;
      }
      return hydrated.material;
    }
  }

  const paramsUniform = {value: paramsArray};

  if (graph.outputs.opacity !== undefined) {
    mat.transparent = true;
    mat.depthWrite = false;
  }

  const cacheKey = `tl_tsl_${graph.hash}`;
  const prevOnBeforeCompile = mat.onBeforeCompile;
  mat.customProgramCacheKey = () => cacheKey;
  // tslint:disable-next-line:no-any Three.js WebGLProgramParametersWithUniforms
  mat.onBeforeCompile = (shader: any, renderer: any) => {
    if (typeof prevOnBeforeCompile === 'function') {
      prevOnBeforeCompile.call(mat, shader, renderer);
    }
    shader.uniforms.uTslParams = paramsUniform;
    shader.uniforms.uTslTime = timeUniform;
    patchThreeMaterialShaderWithTsl(shader, graph);
  };
  mat.userData.__tlTslPatched = true;
  mat.needsUpdate = true;

  state.materials.push({
    matName: typeof mat.name === 'string' ? mat.name : '',
    graph,
    paramsArray,
    timeUniform,
  });
  if (graph.usesTime) {
    state.hasAnimated = true;
  }
  return mat;
}

/**
 * `<three-live>` and `<xr-live>` plugin registering loop-free `THREE.TSL`,
 * `THREE.MeshStandardNodeMaterial`, Three.js `onBeforeCompile` GLSL shader
 * evaluation, live uniform updates, and USDZ `UsdShade` / MaterialX lowering.
 */
export const tslPlugin: ThreeLivePlugin & {
  setUniform?: (
    viewer: unknown,
    materialName: string,
    uniformName: string,
    value: unknown,
  ) => boolean;
} = {
  name: 'tsl',
  onRegister(): void {
    registerWorkerExtensionInstaller(installTslExtension);
    const reg = getSharedRegistry();
    reg.tslUsdzSerializer = serializeTslToUsda;
    if (!reg.glslToTsl) reg.glslToTsl = compileGlslToTsl;
    if (!reg.tslPbrBaker) reg.tslPbrBaker = bakeTslFallbackPbr;
    if (!reg.tslNonPbrLowerer) {
      reg.tslNonPbrLowerer = lowerNonPbrMaterialToTsl as unknown as typeof reg.tslNonPbrLowerer;
    }
    const threeNs =
      reg.threeNamespace ??
      (typeof globalThis !== 'undefined'
        ? (globalThis as Record<string, unknown>)['THREE']
        : undefined);
    if (threeNs) {
      installTslExtension(threeNs, reg);
    }
  },
  // tslint:disable-next-line:no-any Dynamic viewer instance
  onLoadModel(viewer: any): void {
    if (!viewer || typeof viewer !== 'object') return;
    const state: TslViewerState = {
      materials: [],
      hasAnimated: false,
      elapsedSec: 0,
    };
    const webgpuHydrator = viewer.isWebGPURenderer
      ? getSharedRegistry().tslWebGPUHydrator
      : undefined;
    // Maps original material -> replacement material (dedupes shared materials).
    const replacedMats = new Map<unknown, unknown>();
    const visitMat = (mat: unknown): unknown => {
      if (!mat) return mat;
      if (replacedMats.has(mat)) return replacedMats.get(mat);
      const next = attachTslToThreeMaterial(mat, state, webgpuHydrator);
      replacedMats.set(mat, next);
      return next;
    };
    const meshes = Array.isArray(viewer.meshes) ? viewer.meshes : [];
    for (const obj of meshes.flatMap(entryMeshes)) {
      const m = obj.material;
      if (Array.isArray(m)) {
        for (let i = 0; i < m.length; i++) {
          m[i] = visitMat(m[i]);
        }
      } else if (m) {
        const next = visitMat(m);
        if (next !== m) {
          obj.material = next;
        }
      }
    }
    if (state.materials.length > 0) {
      viewerTslStates.set(viewer, state);
      viewer.requestRender?.();
    } else {
      viewerTslStates.delete(viewer);
    }
  },
  // tslint:disable-next-line:no-any Dynamic viewer instance
  onUpdate(viewer: any, dt: number): void {
    if (!viewer || typeof viewer !== 'object') return;
    const state = viewerTslStates.get(viewer);
    if (!state || !state.hasAnimated) return;
    const step = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0;
    state.elapsedSec += step;
    for (const m of state.materials) {
      m.timeUniform.value = state.elapsedSec;
      m.webgpuHandle?.setTime(state.elapsedSec);
    }
  },
  // tslint:disable-next-line:no-any Dynamic viewer instance
  needsContinuousFrame(viewer: any): boolean {
    return Boolean(
      viewer && typeof viewer === 'object' && viewerTslStates.get(viewer)?.hasAnimated,
    );
  },
  // tslint:disable-next-line:no-any Dynamic viewer instance
  onClearScene(viewer: any): void {
    if (viewer && typeof viewer === 'object') {
      viewerTslStates.delete(viewer);
    }
  },
  // tslint:disable-next-line:no-any Dynamic viewer instance
  setUniform(viewer: any, materialName: string, uniformName: string, value: unknown): boolean {
    if (!viewer || typeof viewer !== 'object') return false;
    const state = viewerTslStates.get(viewer);
    if (!state) return false;
    let updated = false;
    for (const m of state.materials) {
      if (materialName && materialName !== '*' && m.matName !== materialName) {
        continue;
      }
      const u = m.graph.uniformSlotByName.get(uniformName);
      if (!u) continue;
      const packed = packUniformVec4(u.type, value as number | readonly number[]);
      m.paramsArray[u.slot * 4] = packed[0];
      m.paramsArray[u.slot * 4 + 1] = packed[1];
      m.paramsArray[u.slot * 4 + 2] = packed[2];
      m.paramsArray[u.slot * 4 + 3] = packed[3];
      m.webgpuHandle?.setUniform(u.slot, packed);
      updated = true;
    }
    if (updated) {
      viewer.requestRender?.();
    }
    return updated;
  },
};

registerPlugin(tslPlugin);

export {installTslExtension, type TSLNodeLike};
export {patchThreeMaterialShaderWithTsl};
export {serializeTslToUsda, type CompiledTslUsda};
export {
  MAX_TSL_NODES,
  MAX_TSL_UNIFORMS,
  packUniformVec4,
  TSL_EXTRAS_KEY,
  TSL_TIME_PERIOD_SEC,
  tslSafeMod,
  tslTypeArity,
  tslTypeFromArity,
  validateTslGraph,
  type TslBuiltinName,
  type TslIrNode,
  type TslMaterialGraph,
  type TslOpName,
  type TslOutputs,
  type TslType,
  type TslUniformDef,
  type TslValidationIssue,
  type TslValidationResult,
  type ValidatedTslGraph,
  type ValidatedTslNode,
  type ValidatedTslUniformSlot,
} from './tsl/ir';
