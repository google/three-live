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
  type ThreeLivePlugin,
} from './plugin';
import {installTslExtension, type TSLNodeLike} from './tsl/author';
import {serializeTslToUsda, type CompiledTslUsda} from './tsl/usdz';

/**
 * `<three-live>` and `<xr-live>` plugin registering loop-free `THREE.TSL`,
 * `THREE.MeshStandardNodeMaterial`, and USDZ `UsdShade` / MaterialX lowering
 * on both the host `THREE` namespace and sandboxed Worker compilations.
 */
export const tslPlugin: ThreeLivePlugin = {
  name: 'tsl',
  onRegister(): void {
    registerWorkerExtensionInstaller(installTslExtension);
    const reg = getSharedRegistry();
    reg.tslUsdzSerializer = serializeTslToUsda;
    const threeNs =
      reg.threeNamespace ??
      (typeof globalThis !== 'undefined'
        ? (globalThis as Record<string, unknown>)['THREE']
        : undefined);
    if (threeNs) {
      installTslExtension(threeNs, reg);
    }
  },
};

registerPlugin(tslPlugin);

export {installTslExtension, type TSLNodeLike};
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
