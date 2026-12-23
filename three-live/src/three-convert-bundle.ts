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
 * @fileoverview Standalone `three-live/convert` (`three-convert.js` /
 * `three-convert.cjs`) entrypoint: the full GLB / USDA / USDZ converter API
 * with the animated / skinned USD writer extension installed, so headless
 * `glbToUSDZ` / `sceneToUSDZ` keep UsdSkel, BlendShapes, and `timeSamples`.
 * (The lean `three-live-viewer` imports `three-convert.ts` directly and
 * exports static USDZ unless `three-live/animation` is loaded.)
 */

import {installRawImages} from './raw-image';
import {installUsdzAnimExt} from './usdz-anim-ext';

installRawImages();
installUsdzAnimExt();

export * from './three-convert';
export {installUsdzAnimExt};
