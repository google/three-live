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
 * @fileoverview Portable IK Suite plugin bundle for `<three-live>`.
 *
 * Keyframe animation playback, cross-fading, skeletal skinning, and morph
 * target blending are handled natively by `ThreeJsView` (`THREE.AnimationMixer`
 * + `GLTFLoader`). This bundle registers the portable FABRIK / two-bone IK
 * solvers, the `KHR_animation_pointer` runtime (material, node-visibility, and
 * punctual-light tracks), and the animated / skinned USDZ writer (UsdSkel,
 * BlendShapes, `timeSamples`) used by AR Quick Look export. The lean
 * `three-live-viewer` omits the latter two (static USDZ, no pointer playback)
 * until this bundle loads; already-loaded viewers re-hydrate automatically.
 */

import {installAnimationPointer} from './khr-animation-pointer';
import {registerPlugin} from './plugin';
import {
  ikPlugin,
  IKSolver,
  quatFromUnitVectors,
  solveFABRIK,
  solveTwoBoneIK,
  type FABRIKSolution,
  type IKQuat,
  type TwoBoneIKSolution,
} from './plugins/ik';
import {installUsdzAnimExt} from './usdz-anim-ext';

registerPlugin(ikPlugin);
installUsdzAnimExt();
installAnimationPointer();

export {
  ikPlugin,
  IKSolver,
  installAnimationPointer,
  installUsdzAnimExt,
  quatFromUnitVectors,
  solveFABRIK,
  solveTwoBoneIK,
  type FABRIKSolution,
  type IKQuat,
  type TwoBoneIKSolution,
};
