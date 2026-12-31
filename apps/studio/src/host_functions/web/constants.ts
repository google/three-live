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

export const STORAGE_PREFIX = 'threeLiveStudio.';
export const DEFAULT_TIME_OF_DAY = 12.0;
export const DEFAULT_VIEW_EXPOSURE = 1.0;
export const DEFAULT_VIEW_TONE_MAPPING = 'neutral';
export const DEFAULT_SHADOW_INTENSITY = 0.82;
export const MAX_LINK_SCRIPT_BYTES = 128 * 1024;
export const MAX_LINK_PAYLOAD_CHARS = 64 * 1024;

export const VIEWER_ATTR_MAP = {
  shadowMaps: 'shadow-maps',
  shadowIntensity: 'shadow-intensity',
  shadowSoftness: 'shadow-softness',
  shadowMapSize: 'shadow-map-size',
  ambientOcclusion: 'ambient-occlusion',
  ambientOcclusionIntensity: 'ambient-occlusion-intensity',
  ambientOcclusionRadius: 'ambient-occlusion-radius',
  ambientOcclusionQuality: 'ambient-occlusion-quality',
  screenSpaceContactShadows: 'screen-space-contact-shadows',
  screenSpaceContactShadowDistance: 'screen-space-contact-shadow-distance',
  screenSpaceContactShadowIntensity: 'screen-space-contact-shadow-intensity',
  bloomThreshold: 'bloom-threshold',
  bloomRadius: 'bloom-radius',
  exposureMin: 'exposure-min',
  exposureMax: 'exposure-max',
  exposureSpeed: 'exposure-speed',
  daylightLamps: 'daylight-lamps',
  sky: 'sky',
  skyClouds: 'sky-clouds',
  iblNeutrality: 'ibl-neutrality',
  fog: 'fog',
  mood: 'mood',
  quality: 'quality',
  maxActiveLocalLights: 'max-active-local-lights',
  maxLocalShadowLights: 'max-local-shadow-lights',
  autoOpenDoors: 'auto-open-doors',
  dragLook: 'drag-look',
  hoverRing: 'hover-ring',
  collision: 'collision',
  collisionMaxMeshTris: 'collision-max-mesh-tris',
  interactDistance: 'interact-distance',
  minFieldOfView: 'min-field-of-view',
  maxFieldOfView: 'max-field-of-view',
};

export const DEFERRED_QUALITY_KEYS = new Set([
  'shadowMaps',
  'shadowIntensity',
  'shadowSoftness',
  'shadowMapSize',
  'ambientOcclusion',
  'ambientOcclusionIntensity',
  'ambientOcclusionRadius',
  'ambientOcclusionQuality',
  'screenSpaceContactShadows',
  'screenSpaceContactShadowDistance',
  'screenSpaceContactShadowIntensity',
  'bloom',
  'bloomThreshold',
  'bloomRadius',
]);
