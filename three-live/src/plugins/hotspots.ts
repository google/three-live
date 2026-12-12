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
 * @fileoverview Backwards-compatibility shim for 3D hotspots.
 *
 * Hotspot projection, normal-facing fade, and `slot="hotspot-*"` handling now
 * live directly in core `ThreeLiveElement` (`../hotspots.ts`) so
 * `three-live-viewer.min.js` supports `<button slot="hotspot-*">` out of the
 * box without needing `three-live-studio.min.js`.
 */

import {parseHotspotVector, updateHotspotsForElement} from '../hotspots';
import type {ThreeLivePlugin} from '../plugin';

export {parseHotspotVector, updateHotspotsForElement};

/**
 * Backwards-compatible plugin handle retained for callers that still call
 * `ThreeJsView.registerPlugin(hotspotPlugin)`. Core `<three-live>` handles
 * hotspot updates natively without duplicate MutationObservers.
 */
export const hotspotPlugin: ThreeLivePlugin & {
  updateHotspotsForElement?: typeof updateHotspotsForElement;
} = {
  name: 'hotspots',
  updateHotspotsForElement,
};
