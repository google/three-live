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

import {buildAutoFrameSystemPrompt} from '../../lib/camera_framing.mjs';

export const STORAGE_PREFIX = 'threeLiveStudio.';

export const DEFAULT_TIME_OF_DAY = 12.0;

export const DEFAULT_VIEW_EXPOSURE = 1.0;

export const DEFAULT_VIEW_TONE_MAPPING = 'neutral';

export const DEFAULT_SHADOW_INTENSITY = 0.82;

export const DEMO_VIEWER_CONFIG = {
  exposure: 1.15,
  toneMapping: 'aces',
  bloom: 0,
  shadowIntensity: DEFAULT_SHADOW_INTENSITY,
};

export const MAX_LINK_SCRIPT_BYTES = 128 * 1024;

export const MAX_LINK_PAYLOAD_CHARS = 64 * 1024;

export const PUBLIC_STUDIO_URL = 'https://google.github.io/three-live/studio/';

export const MAX_NAV_SESSION_ENTRIES = 6;

export const MAX_DIRECT_MEDIA_FILES = 8;

export const MAX_DIRECT_MEDIA_TOTAL_BYTES = 20 * 1024 * 1024;

export const DIRECT_MEDIA_MAX_IMAGE_EDGE = 1600;

export const DIRECT_MEDIA_VISUAL_TURNS = 2;

export const DIRECT_MEDIA_REPAIR_TURNS = 1;

export const SAMPLE_ADU_PROMPT =
  'Build the Pacific ADU from these 5 architectural sheets in meters (+Y up). Match overall footprint, 14° shed roof, door/window schedule (tags, sizes, sills, swings/pocket cavity), kitchen/bath fixtures, interior/exterior finishes, and curated bookmarks.';

export const DEFAULT_ARCH_PROMPT =
  'Build an accurate 3D architectural model from these drawing sheet(s) in meters (+Y up). Match overall footprint, roof geometry, door/window schedule (sizes, sills, swings/pocket cavities), interior layout, fixtures, finishes, and curated bookmarks.';

export const DIRECT_MEDIA_SYSTEM_PROMPT =
  'You create a complete standalone Three.js scene script for Three-Live matching the supplied reference image(s) or PDF sheet(s). ' +
  'Reply with ONLY a single ```js code block (no prose before or after). ' +
  'Use only pre-defined globals THREE, scene, and camera (plus domain kits THREE.Architecture, THREE.Interior, THREE.Furniture, THREE.Landscape, THREE.Mechanical, THREE.Industrial, THREE.Science, and THREE.ProceduralTexture when appropriate). ' +
  'No imports, require, fetch, DOM, renderer, loaders, or timers. Use right-handed meters (+Y up). Give meshes clean semantic names.';

export const DIRECT_PROMPT_SYSTEM_PROMPT =
  'You create a complete standalone Three.js scene script for Three-Live from the user\'s text description. ' +
  'Reply with ONLY a single ```js code block (no prose before or after). ' +
  'Use only pre-defined globals THREE, scene, and camera (plus domain kits THREE.Architecture, THREE.Interior, THREE.Furniture, THREE.Landscape, THREE.Mechanical, THREE.Industrial, THREE.Science, and THREE.ProceduralTexture when appropriate). ' +
  'No imports, require, fetch, DOM, renderer, loaders, or timers. Use right-handed meters (+Y up) with grounded geometry, cohesive PBR materials, balanced lighting, and clean semantic mesh names.';

export const DIRECT_PROVIDER_DEFAULTS = {
  gemini: {
    label: 'Gemini',
    endpoint: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    model: 'gemini-2.5-flash',
    requiresKey: true,
  },
  openai: {
    label: 'OpenAI',
    endpoint: 'https://api.openai.com/v1/chat/completions',
    model: 'gpt-4o-mini',
    requiresKey: true,
  },
  anthropic: {
    label: 'Anthropic',
    endpoint: 'https://api.anthropic.com/v1/messages',
    model: 'claude-sonnet-4-20250514',
    requiresKey: true,
  },
  'openai-compatible': {
    label: 'Custom',
    endpoint: '',
    model: '',
    requiresKey: false,
  },
};

export const TIER2_CUES =
  /\b(move|shift|slide|reposition|relocate|resize|scale\s+whole|rescale|reshape|restructure|refactor|rewrite|rebuild|regenerate|redesign|re-?layout|layout|multi-?file|from\s+pdf|from\s+image|from\s+plan|floor\s*plan|entire|whole\s+scene|all\s+rooms|all\s+walls|rotate\s+the\s+building|import|animation|animate|keyframes|interactivity|wireframe|elevation|section)\b/i;

export const TIER1_REMOVE_CUES = /\b(remove|delete|hide|erase|strip|drop|clear)\b/i;

export const TIER1_ADD_CUES = /\b(add|place|put|insert|spawn|set\s+down)\b/i;

export const TIER1_REPLACE_CUES =
  /\b(replace|swap|recolor|repaint|paint|tint|change\s+color|make\s+.{1,40}\s+(red|blue|green|white|black|gray|grey|brown|yellow|orange|purple|pink|gold|silver|brass|copper|bronze|chrome|steel|wood|oak|walnut|concrete|asphalt|brick|marble|stone|glass|matte|glossy|darker|lighter|brighter))\b/i;

export const TIER1_PATCH_SYSTEM_PROMPT = [
  'You generate a single compact JSON sub-node patch for a live Three-Live 3D scene.',
  'Reply with ONLY a single JSON object (no markdown prose outside the JSON).',
  'Supported schemas:',
  '1) Remove: {"op":"remove","target":"MeshName","summary":"short summary"} (or "targets":["A","B"]).',
  '2) Append: {"op":"append","parent":"OptionalParent","transform":{"translation":[0,0,0],"scale":[1,1,1]},"code":"...","summary":"short summary"}.',
  '3) Replace: {"op":"replace","target":"MeshName","preserveTransform":true,"preserveTargetName":true,"code":"...","summary":"short summary"}.',
  'Rules for "code": use only pre-defined globals THREE and scene; call scene.add(...) for the new Mesh or Group; no imports, renderer, DOM, network, or timers; meters (+Y up).',
].join('\n');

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

export const AUTO_FRAME_SYSTEM_PROMPT = buildAutoFrameSystemPrompt();
