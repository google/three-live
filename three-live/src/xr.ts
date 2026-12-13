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
 * @fileoverview Entry point for `three-live-xr.min.js` (`three-live/xr-engine`):
 * opt-in spatial WebXR engine plugin attaching stereo WebXR, 6DoF input,
 * declarative spatial traits, `<div slot="spatial">` UI rasterizer, and
 * mobile/headset AR bridges directly to `<three-live>` / `<model-viewer>`.
 */

export * from './xr/xr-input';
export * from './xr/xr-mobile-bridge';
export * from './xr/xr-plugin';
export * from './xr/xr-registry';
export * from './xr/xr-spatial-slot';
export * from './xr/xr-traits';
