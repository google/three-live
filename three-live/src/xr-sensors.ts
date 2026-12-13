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

// Hardware XR Sensors, Simulator & WebMCP plugin bundle for <three-live>
// (`three-live-xr-sensors.min.js`).

import {XRDepthManager} from './xr/xr-depth';
import {
  captureXRViewFrame,
  registerXRLiveWebMCPTools,
  XRModeTransitionController,
  XRSpatialAudioController,
} from './xr/xr-extras';
import {XRHandGestureClassifier} from './xr/xr-gestures';
import {XRHeightfieldPhysics} from './xr/xr-physics';
import {registerXRExtras} from './xr/xr-registry';
import {XRDesktopSimulator} from './xr/xr-simulator';

registerXRExtras({
  createDepthManager: () => new XRDepthManager(),
  createPhysics: () => new XRHeightfieldPhysics(),
  createGestureClassifier: () => new XRHandGestureClassifier(),
  createSimulator: () => new XRDesktopSimulator(),
  createTransitionController: () => new XRModeTransitionController(),
  createAudioController: () => new XRSpatialAudioController(),
  captureXRViewFrame,
  registerXRLiveWebMCPTools,
});

export * from './xr/xr-depth';
export * from './xr/xr-extras';
export * from './xr/xr-gestures';
export * from './xr/xr-physics';
export * from './xr/xr-simulator';
