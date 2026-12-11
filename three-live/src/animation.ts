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
 * solvers.
 */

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

registerPlugin(ikPlugin);

export {
  ikPlugin,
  IKSolver,
  quatFromUnitVectors,
  solveFABRIK,
  solveTwoBoneIK,
  type FABRIKSolution,
  type IKQuat,
  type TwoBoneIKSolution,
};
