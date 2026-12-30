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

// Standalone web host functions for Three-Live Studio (type-only imports only).
// Uses Aether.device.showFilePicker and Aether.subscribe directly so the same
// contract maps cleanly onto Android/iOS host functions in Milestone 4.

import type {HostFunctions} from 'aether/host';

const STORAGE_PREFIX = 'threeLiveStudio.';
const DEFAULT_TIME_OF_DAY = 12.0;
const DEFAULT_VIEW_EXPOSURE = 1.0;
const DEFAULT_VIEW_TONE_MAPPING = 'neutral';
const DEFAULT_SHADOW_INTENSITY = 0.82;
const DEMO_VIEWER_CONFIG = {
  exposure: 1.15,
  toneMapping: 'aces',
  bloom: 0,
  shadowIntensity: DEFAULT_SHADOW_INTENSITY,
};
const MAX_LINK_SCRIPT_BYTES = 128 * 1024;
const MAX_LINK_PAYLOAD_CHARS = 64 * 1024;
const SIDECAR_MAX_BYTES = 64 * 1024;
const SIDECAR_TIMEOUT_MS = 8000;
const SIDECAR_MAX_TITLE_LEN = 120;
const SIDECAR_MAX_SUBTITLE_LEN = 200;
const PUBLIC_STUDIO_URL = 'https://google.github.io/three-live/studio/';
let initialized = false;
let activeUnsub = null;
let toastTimer = null;
let dragDepth = 0;
let lastViewerConfig = null;
let activeExplicitConfig = null;
let activeExplicitTitle = false;
let activeExplicitSubtitle = false;
let activeSceneThreeLiveApplied = false;
let defaultRendererAttr = null;
let userTouchedView = false;
let userTouchedMood = false;
let demoCatalog = [];
let loadedDemoId = '';
let loadedDemoSource = '';
let activeModelConfigUrl = '';
let hashLoadGen = 0;
const MAX_NAV_SESSION_ENTRIES = 6;
let navNextId = 1;
let activeLocalNavId = 0;
let activeNavKey = '';
const navSessionCache = new Map();
let safetyTimer = null;
let cameraActionRev = 0;
let lastCameraTarget = '';
let sceneDefaultTarget = '';
let lastWalkPitchDeg = NaN;
let savedBookmarks = [];
let sceneBookmarkNames = [];
let frameAutoGen = 0;
let frameAutoAbort = null;
let frameUndoPose = null;
let safetyRevealGen = 0;
let lastPointerMods = {shift: false, ctrl: false, meta: false, at: 0};
let lastPointerDown = null;
let lastMeshClickAt = 0;
let pendingEditPromise = null;
let activeBridgePatchWait = null;
let pendingImage = null;
let pendingMediaJob = null;
let sampleAduReqGen = 0;
let directMediaJobGen = 0;
let directMediaAbort = null;
let submitCreateMediaInFlight = false;
let submitCreatePromptInFlight = false;
let suppressDirectMediaCompileToast = false;
let cachedArchSkillText = null;
let localVersions = [];
let localNextVersionId = 1;
let localPatchUndoDepth = 0;
let activeLocalBaseCode = null;
let activeLocalPatches = [];
let activeDirectSource = '';
let queuedReplayPatches = [];
let activeBridgePendingPatches = [];
let isReplayingPatches = false;
let photo3dBlob = null;
let photo3dUploadBase64 = '';
let photoRealBlob = null;
let photoCaptureGen = 0;
let photoRenderGen = 0;
let bridgePhotorealLabel = '';
let bridgeCyclesLabel = '';
let createOpenEntries = [];
let createMediaEntries = [];
let createEntrySeq = 1;
let activeSceneBlobUrls = [];
let scriptCompileStartedAt = 0;
let pendingCompile = null;
let pendingCompileTimer = null;
let scriptModalReqGen = 0;

const DEFAULT_IMAGE_MODELS = {
  gemini: 'gemini-2.5-flash-image',
  openai: 'gpt-image-1',
};

const PHOTOREAL_GEOMETRY_LOCK =
  'Convert this 3D rendering into a photorealistic architectural/product photograph. ' +
  'Preserve the EXACT camera angle, perspective, framing, geometry, openings, furniture, ' +
  'and object placement — do NOT add, remove, move, or reshape architectural elements or mullions.';

const PHOTOREAL_TEXT_ONLY_REASON =
  'Edit backend handles 3D code edits, not image generation — Copy Scene Prompt for any image tool, ' +
  'or configure Image AI in Settings for 1-click rendering.';

const PHOTO_MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

const PHOTO_COMPASS_8 = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

const PHOTO_NOISE_NAME_RE =
  /^(?:scene|root|rootnode|node|mesh|object|group|default|defaultmaterial|material|mat|primitive|unnamed|batch)[\s_#-]*\d*$/i;

const MAX_DIRECT_MEDIA_FILES = 8;
const MAX_DIRECT_MEDIA_TOTAL_BYTES = 20 * 1024 * 1024;
const DIRECT_MEDIA_MAX_IMAGE_EDGE = 1600;
const DIRECT_MEDIA_VISUAL_TURNS = 2;
const DIRECT_MEDIA_REPAIR_TURNS = 1;
const SAMPLE_ADU_PROMPT =
  'Build the Pacific ADU from these 5 architectural sheets in meters (+Y up). Match overall footprint, 14° shed roof, door/window schedule (tags, sizes, sills, swings/pocket cavity), kitchen/bath fixtures, interior/exterior finishes, and curated bookmarks.';
const DEFAULT_ARCH_PROMPT =
  'Build an accurate 3D architectural model from these drawing sheet(s) in meters (+Y up). Match overall footprint, roof geometry, door/window schedule (sizes, sills, swings/pocket cavities), interior layout, fixtures, finishes, and curated bookmarks.';
const DIRECT_MEDIA_SYSTEM_PROMPT =
  'You create a complete standalone Three.js scene script for Three-Live matching the supplied reference image(s) or PDF sheet(s). ' +
  'Reply with ONLY a single ```js code block (no prose before or after). ' +
  'Use only pre-defined globals THREE, scene, and camera (plus domain kits THREE.Architecture, THREE.Interior, THREE.Furniture, THREE.Landscape, THREE.Mechanical, THREE.Industrial, THREE.Science, and THREE.ProceduralTexture when appropriate). ' +
  'No imports, require, fetch, DOM, renderer, loaders, or timers. Use right-handed meters (+Y up). Give meshes clean semantic names.';

const DIRECT_PROMPT_SYSTEM_PROMPT =
  'You create a complete standalone Three.js scene script for Three-Live from the user\'s text description. ' +
  'Reply with ONLY a single ```js code block (no prose before or after). ' +
  'Use only pre-defined globals THREE, scene, and camera (plus domain kits THREE.Architecture, THREE.Interior, THREE.Furniture, THREE.Landscape, THREE.Mechanical, THREE.Industrial, THREE.Science, and THREE.ProceduralTexture when appropriate). ' +
  'No imports, require, fetch, DOM, renderer, loaders, or timers. Use right-handed meters (+Y up) with grounded geometry, cohesive PBR materials, balanced lighting, and clean semantic mesh names.';

function slugFromPrompt(prompt) {
  const words = String(prompt || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((w) => w && !['a', 'an', 'the', 'of', 'with', 'in', 'on', 'and', 'to', 'for'].includes(w))
    .slice(0, 4);
  const slug = words.join('_').slice(0, 28).replace(/_+$/, '');
  return slug || 'prompt_scene';
}

const DIRECT_PROVIDER_DEFAULTS = {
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

const TIER2_CUES =
  /\b(move|shift|slide|reposition|relocate|resize|scale\s+whole|rescale|reshape|restructure|refactor|rewrite|rebuild|regenerate|redesign|re-?layout|layout|multi-?file|from\s+pdf|from\s+image|from\s+plan|floor\s*plan|entire|whole\s+scene|all\s+rooms|all\s+walls|rotate\s+the\s+building|import|animation|animate|keyframes|interactivity|wireframe|elevation|section)\b/i;
const TIER1_REMOVE_CUES = /\b(remove|delete|hide|erase|strip|drop|clear)\b/i;
const TIER1_ADD_CUES = /\b(add|place|put|insert|spawn|set\s+down)\b/i;
const TIER1_REPLACE_CUES =
  /\b(replace|swap|recolor|repaint|paint|tint|change\s+color|make\s+.{1,40}\s+(red|blue|green|white|black|gray|grey|brown|yellow|orange|purple|pink|gold|silver|brass|copper|bronze|chrome|steel|wood|oak|walnut|concrete|asphalt|brick|marble|stone|glass|matte|glossy|darker|lighter|brighter))\b/i;

const TIER1_PATCH_SYSTEM_PROMPT = [
  'You generate a single compact JSON sub-node patch for a live Three-Live 3D scene.',
  'Reply with ONLY a single JSON object (no markdown prose outside the JSON).',
  'Supported schemas:',
  '1) Remove: {"op":"remove","target":"MeshName","summary":"short summary"} (or "targets":["A","B"]).',
  '2) Append: {"op":"append","parent":"OptionalParent","transform":{"translation":[0,0,0],"scale":[1,1,1]},"code":"...","summary":"short summary"}.',
  '3) Replace: {"op":"replace","target":"MeshName","preserveTransform":true,"preserveTargetName":true,"code":"...","summary":"short summary"}.',
  'Rules for "code": use only pre-defined globals THREE and scene; call scene.add(...) for the new Mesh or Group; no imports, renderer, DOM, network, or timers; meters (+Y up).',
].join('\n');

const VIEWER_ATTR_MAP = {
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

function viewportElement() {
  return document.querySelector('three-live') || document.getElementById('studio_viewport');
}

function isViewportEvent(ev) {
  if (!ev) return false;
  if (typeof ev.composedPath === 'function') {
    const path = ev.composedPath();
    for (let i = 0; i < path.length; i++) {
      const n = path[i];
      if (n && n.tagName && String(n.tagName).toLowerCase() === 'three-live') return true;
    }
    return false;
  }
  const t = ev.target;
  return Boolean(t && t.closest && t.closest('three-live'));
}

const DEFERRED_QUALITY_KEYS = new Set([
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

function isViewportLoaded(el) {
  return Boolean(el && (el.loaded || el.isModelLoaded));
}

function setAttrIfChanged(el, attr, value) {
  const next = String(value);
  if (el.getAttribute(attr) !== next) el.setAttribute(attr, next);
}

function removeAttrIfPresent(el, attr) {
  if (el.hasAttribute(attr)) el.removeAttribute(attr);
}

function cancelSafetyReveal() {
  safetyRevealGen += 1;
  if (safetyTimer) {
    clearTimeout(safetyTimer);
    safetyTimer = null;
  }
}

function normalizeViewerAmbientOcclusion(cfg, includeHeavy) {
  if (!includeHeavy || !cfg || typeof cfg !== 'object') {
    return {mode: 'off', intensity: '', radius: '', quality: 'auto'};
  }
  const rawMode = String(cfg.ambientOcclusion ?? '').trim().toLowerCase();
  const mode =
    rawMode === 'gtao' || rawMode === 'bake' || rawMode === 'auto' || rawMode === 'off'
      ? rawMode
      : 'off';
  const rawInt =
    cfg.ambientOcclusionIntensity === undefined ||
    cfg.ambientOcclusionIntensity === null ||
    cfg.ambientOcclusionIntensity === '' ||
    typeof cfg.ambientOcclusionIntensity === 'boolean'
      ? NaN
      : Number(cfg.ambientOcclusionIntensity);
  const intensity = Number.isFinite(rawInt) ? String(Math.max(0, Math.min(2, rawInt))) : '';
  const rawRadStr = String(cfg.ambientOcclusionRadius ?? '').trim().toLowerCase();
  const rawRad =
    !rawRadStr || rawRadStr === 'auto' ? NaN : Number(rawRadStr.replace(/m$/, ''));
  const radius =
    Number.isFinite(rawRad) && rawRad > 0 ? String(Math.max(0.05, Math.min(10, rawRad))) : '';
  const rawQ = String(cfg.ambientOcclusionQuality ?? '').trim().toLowerCase();
  const quality = rawQ === 'low' || rawQ === 'medium' || rawQ === 'high' ? rawQ : 'auto';
  return {mode, intensity, radius, quality};
}

function normalizeSolarMood(raw) {
  const s = String(raw ?? '').trim().toLowerCase();
  if (!s || s === 'off' || s === 'none' || s === 'false' || /^-?\d+(\.\d+)?$/.test(s)) return '';
  return /^[a-z][a-z0-9_-]{0,31}$/.test(s) ? s : '';
}

function isNumericMood(raw) {
  const s = String(raw ?? '').trim();
  return Boolean(s) && /^-?\d+(\.\d+)?$/.test(s);
}

function activeNamedMood(fallback) {
  const cur = String(read('viewMood', '') || '').trim();
  if (cur && !isNumericMood(cur)) return cur;
  return String(fallback || '').trim();
}

function applyViewerAttrs(viewer, el, includeHeavy) {
  const target = el || viewportElement();
  if (!target) return;
  const cfg = viewer && typeof viewer === 'object' ? viewer : null;
  const wantAutoplay = Boolean(cfg && cfg.autoplay === true);
  if (wantAutoplay) {
    setAttrIfChanged(target, 'autoplay', '');
  } else {
    removeAttrIfPresent(target, 'autoplay');
    if (typeof target.pause === 'function') {
      try {
        target.pause();
      } catch {
        // Ignore if viewer not ready.
      }
    }
  }
  const isMaterialized = Boolean(
    target.tagName && String(target.tagName).toLowerCase() === 'three-live',
  );
  if (isMaterialized && defaultRendererAttr === null) {
    defaultRendererAttr = String(target.getAttribute('renderer') || '')
      .trim()
      .toLowerCase();
  }
  if (isMaterialized) {
    const desiredRenderer =
      cfg && cfg.renderer ? String(cfg.renderer).trim().toLowerCase() : '';
    if (
      desiredRenderer === 'webgl2' ||
      desiredRenderer === 'webgpu' ||
      desiredRenderer === 'auto'
    ) {
      // Stay on webgl2 when the browser/loader fell back from webgpu so we
      // never trigger a redundant rehydration or missing-bundle warning.
      const nextRenderer =
        desiredRenderer === 'webgpu' && defaultRendererAttr === 'webgl2'
          ? 'webgl2'
          : desiredRenderer;
      setAttrIfChanged(target, 'renderer', nextRenderer);
    } else if (defaultRendererAttr) {
      setAttrIfChanged(target, 'renderer', defaultRendererAttr);
    }
  }
  for (const [key, attr] of Object.entries(VIEWER_ATTR_MAP)) {
    // Keep `mood`, `exposureMin`/`Max`/`Speed`, and `min/maxFieldOfView` in
    // VIEWER_ATTR_MAP for sidecar allowlisting, but drive them via validated
    // state / `applyCameraAttrs` so `onSceneLoaded` cannot strip an active
    // solar mood preset, write raw non-numeric exposure bounds, or wipe FOV
    // bounds sourced from `cameraOptions` / Frame lens controls.
    if (
      key === 'mood' ||
      key === 'exposureMin' ||
      key === 'exposureMax' ||
      key === 'exposureSpeed' ||
      key === 'minFieldOfView' ||
      key === 'maxFieldOfView'
    ) continue;
    if (!cfg || (!includeHeavy && DEFERRED_QUALITY_KEYS.has(key))) {
      removeAttrIfPresent(target, attr);
      continue;
    }
    const val = cfg[key];
    if (val === undefined || val === null || val === '') {
      removeAttrIfPresent(target, attr);
    } else if (typeof val === 'boolean') {
      if (val) setAttrIfChanged(target, attr, 'true');
      else removeAttrIfPresent(target, attr);
    } else {
      setAttrIfChanged(target, attr, val);
    }
  }
  if (includeHeavy) {
    // Match Android/iOS (`shadowMapsMode = "auto"`) and DEMO_VIEWER_CONFIG:
    // Web defaults `shadowIntensity` to 0 (disabling shadow maps completely),
    // which lets directional sunlight pass through walls on standalone GLBs
    // and scripts unless a scene explicitly opts out with `shadowIntensity: 0`
    // or `shadowMaps: "off"`.
    const sm = cfg && typeof cfg.shadowMaps === 'string' ? cfg.shadowMaps.trim().toLowerCase() : '';
    const si = cfg ? cfg.shadowIntensity : undefined;
    const hasExplicitSi = si !== undefined && si !== null && si !== '';
    if (sm !== 'off' && !hasExplicitSi) {
      setAttrIfChanged(target, 'shadow-intensity', DEFAULT_SHADOW_INTENSITY);
    }
  }
  if (!userTouchedMood) {
    const nextMood = cfg && typeof cfg.mood === 'string' ? cfg.mood.trim() : '';
    write('viewMood', nextMood);
  }
  const s = cfg && cfg.solar && typeof cfg.solar === 'object' ? cfg.solar : null;
  const solarEntries = [
    ['solar-latitude', s && s.latitude],
    ['solar-longitude', s && s.longitude],
    ['north-yaw', s && s.northYawDeg],
  ];
  for (const [attr, val] of solarEntries) {
    if (typeof val === 'number' && Number.isFinite(val)) {
      setAttrIfChanged(target, attr, val);
    } else {
      removeAttrIfPresent(target, attr);
    }
  }
  const fmtOptBound = (v) => {
    if (typeof v === 'number') return Number.isFinite(v) && v > 0 ? String(v) : '';
    if (typeof v === 'string') {
      const s = v.trim();
      if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(s)) return '';
      const n = Number(s);
      return Number.isFinite(n) && n > 0 ? String(n) : '';
    }
    return '';
  };
  const nextExpMin = fmtOptBound(cfg && cfg.exposureMin);
  const nextExpMax = fmtOptBound(cfg && cfg.exposureMax);
  const nextExpSpeed = fmtOptBound(cfg && cfg.exposureSpeed);
  const nextAo = normalizeViewerAmbientOcclusion(cfg, includeHeavy);
  batch(() => {
    write('viewAmbientOcclusion', nextAo.mode);
    write('viewAmbientOcclusionIntensity', nextAo.intensity);
    write('viewAmbientOcclusionRadius', nextAo.radius);
    write('viewAmbientOcclusionQuality', nextAo.quality);
    write('viewExposureMin', nextExpMin);
    write('viewExposureMax', nextExpMax);
    write('viewExposureSpeed', nextExpSpeed);
  });
  if (nextExpMin) setAttrIfChanged(target, 'exposure-min', nextExpMin);
  else removeAttrIfPresent(target, 'exposure-min');
  if (nextExpMax) setAttrIfChanged(target, 'exposure-max', nextExpMax);
  else removeAttrIfPresent(target, 'exposure-max');
  if (nextExpSpeed) setAttrIfChanged(target, 'exposure-speed', nextExpSpeed);
  else removeAttrIfPresent(target, 'exposure-speed');
  if (!userTouchedView) {
    const isAutoExp =
      cfg && typeof cfg.exposure === 'string' && cfg.exposure.trim().toLowerCase() === 'auto';
    const nextExp =
      !isAutoExp && cfg && typeof cfg.exposure === 'number' && Number.isFinite(cfg.exposure)
        ? Math.max(0, cfg.exposure)
        : DEFAULT_VIEW_EXPOSURE;
    const nextExpAttr = isAutoExp ? 'auto' : String(nextExp);
    const nextTm =
      cfg && typeof cfg.toneMapping === 'string' && cfg.toneMapping.trim()
        ? cfg.toneMapping.trim()
        : DEFAULT_VIEW_TONE_MAPPING;
    const nextBloom =
      includeHeavy && cfg && typeof cfg.bloom === 'number' && Number.isFinite(cfg.bloom) && cfg.bloom > 0
        ? cfg.bloom
        : 0;
    batch(() => {
      write('viewExposure', nextExp);
      write('viewExposureAuto', Boolean(isAutoExp));
      write('viewExposureAttr', nextExpAttr);
      write('viewExposureLabel', isAutoExp ? 'Auto' : nextExp.toFixed(2));
      write('viewToneMapping', nextTm);
      write('viewBloom', nextBloom);
      write('viewBloomLabel', nextBloom.toFixed(2));
    });
    setAttrIfChanged(target, 'exposure', nextExpAttr);
    setAttrIfChanged(target, 'tone-mapping', nextTm);
    if (nextBloom > 0) setAttrIfChanged(target, 'bloom', nextBloom);
    else removeAttrIfPresent(target, 'bloom');
  }
}

function applyLayerState(layers, hidden, solo, filter) {
  const list = Array.isArray(layers) ? layers.filter((n) => typeof n === 'string' && n.length > 0) : [];
  const layerSet = new Set(list);
  const seenHidden = new Set();
  const cleanHidden = [];
  for (const h of Array.isArray(hidden) ? hidden : []) {
    if (layerSet.has(h) && !seenHidden.has(h)) {
      seenHidden.add(h);
      cleanHidden.push(h);
    }
  }
  const cleanSolo = typeof solo === 'string' && layerSet.has(solo) ? solo : '';
  const cleanFilter = typeof filter === 'string' ? filter : String(read('layerFilter', '') || '');
  const q = cleanFilter.trim().toLowerCase();
  const visibleCount = cleanSolo ? 1 : Math.max(0, list.length - cleanHidden.length);
  const hiddenCount = Math.max(0, list.length - visibleCount);
  const rows = list
    .filter((name) => !q || name.toLowerCase().includes(q))
    .map((name) => ({
      name,
      hidden: cleanSolo ? name !== cleanSolo : seenHidden.has(name),
      solo: cleanSolo === name,
    }));
  write('layerNames', list);
  write('hiddenLayerList', cleanHidden);
  write('hiddenLayersStr', cleanHidden.join(','));
  write('soloLayer', cleanSolo);
  write('layerFilter', cleanFilter);
  write('visibleLayerCount', visibleCount);
  write('hiddenLayerCount', hiddenCount);
  write('layerRows', rows);
  if (list.length === 0) {
    write('layersOpen', false);
  }
}

function formatBoundsReadout(tl) {
  const b = tl && tl.viewer && tl.viewer.bounds;
  if (b && b.min && b.min.length >= 3 && b.max && b.max.length >= 3) {
    const dx = Math.max(0, Number(b.max[0]) - Number(b.min[0]));
    const dy = Math.max(0, Number(b.max[1]) - Number(b.min[1]));
    const dz = Math.max(0, Number(b.max[2]) - Number(b.min[2]));
    if (Number.isFinite(dx) && Number.isFinite(dy) && Number.isFinite(dz)) {
      const fmtDim = (m) => (m < 1 ? (m * 100).toFixed(1) + ' cm' : m.toFixed(2) + ' m');
      return fmtDim(dx) + ' × ' + fmtDim(dy) + ' × ' + fmtDim(dz);
    }
  }
  return '';
}

/** Living room from google/xrblocks (Apache-2.0), 5 MB, fetched only when switched on. */
const ROOM_GLB_URL =
  'https://cdn.jsdelivr.net/gh/xrblocks/assets@5582bd1b2d1a4e19f7ee7093b63a5ee328e974ac/simulator/scenes/XREmulatorsceneV5_livingRoom.glb';
/** Where things stand in that room, in meters, with its floor at y = 0. */
const ROOM = {
  table: {x: 1.66, y: 0.48, z: -1.29, width: 0.9},
  middle: {x: 1.77, z: -0.17},
  maxWidth: 4.8,
  maxHeight: 2.6,
  center: [1.77, 1.2, -0.17],
  /** Beyond these distances from the center, a surface belongs to a wall. */
  wallX: 2,
  wallZ: 2.8,
  /** Removed to make space for things too big for the coffee table. */
  cleared: ['coffee table', 'Dont leave me side table.009', 'Plane.020', 'Retopo_Cube.077', 'Couch_bake2', 'Retopo_Star.002', 'Skybox_bake'],
};
let roomGlbPromise = null;
let roomPreviewSeq = 0;

function loadRoomGlb() {
  if (!roomGlbPromise) {
    roomGlbPromise = fetch(ROOM_GLB_URL)
      .then((res) => {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.arrayBuffer();
      })
      .catch((err) => {
        roomGlbPromise = null;
        throw err;
      });
  }
  return roomGlbPromise;
}

/**
 * Opens up the loaded room so it can be seen from any angle: walls and ceiling show only from
 * inside, like a doll's house. `clear` also removes the furniture and the view outside.
 */
function openUpRoom(meshes, clear) {
  const key = (name) => String(name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const hidden = clear ? ROOM.cleared.map(key) : [];
  const [cx, cy, cz] = ROOM.center;
  for (const {object3d: mesh} of meshes) {
    const name = key(mesh.name);
    if (hidden.includes(name)) mesh.visible = false;
    for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) m.side = 0;
    if (!name.startsWith('roombake')) continue;
    // Drop triangles that face away from the middle of the room (the outside of the house).
    const pos = mesh.geometry.attributes.position;
    const index = mesh.geometry.index;
    const e = mesh.matrixWorld.elements;
    const px = mesh.parent ? mesh.parent.matrixWorld.elements : null;
    const at = (i) => {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      return [0, 1, 2].map((k) => e[k] * x + e[4 + k] * y + e[8 + k] * z + e[12 + k] - (px ? px[12 + k] : 0));
    };
    if (!index) continue;
    for (let t = 0; t + 2 < index.count; t += 3) {
      const a = at(index.getX(t));
      const b = at(index.getX(t + 1));
      const c = at(index.getX(t + 2));
      const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      const facing = n[0] * (cx - a[0]) + n[1] * (cy - a[1]) + n[2] * (cz - a[2]);
      // Seen from outside, the edges of planks and beams would be left hanging in the air.
      const square = 0.7 * Math.hypot(n[0], n[1], n[2]);
      const byX = Math.abs(a[0] - cx) > ROOM.wallX && Math.abs(n[0]) >= square;
      const byZ = Math.abs(a[2] - cz) > ROOM.wallZ && Math.abs(n[2]) >= square;
      const longest = Math.max(Math.hypot(...u), Math.hypot(...v), Math.hypot(b[0] - c[0], b[1] - c[1], b[2] - c[2]));
      const isStrip = Math.hypot(...n) < 0.05 * longest;
      const isEdge = clear && Math.max(a[1], b[1], c[1]) > 0.15 && (isStrip || (!byX && !byZ));
      if (facing < 0 || isEdge) {
        index.setX(t + 1, index.getX(t));
        index.setX(t + 2, index.getX(t));
      }
    }
    index.needsUpdate = true;
  }
}

/**
 * How to fit a model with `bounds` in the room: on the coffee table when it fits there, otherwise on
 * the floor with the furniture cleared. `null` when it is bigger than the room.
 */
function planRoom(bounds) {
  const {min, max} = bounds;
  const width = Math.max(max[0] - min[0], max[2] - min[2]);
  if (!(width <= ROOM.maxWidth) || max[1] - min[1] > ROOM.maxHeight) return null;
  const cx = (min[0] + max[0]) / 2;
  const cz = (min[2] + max[2]) / 2;
  if (width <= ROOM.table.width) {
    const t = ROOM.table;
    return {offset: [cx - t.x, min[1] - t.y, cz - t.z], clear: false};
  }
  return {offset: [cx - ROOM.middle.x, min[1], cz - ROOM.middle.z], clear: true};
}

function clearRoomPreview() {
  roomPreviewSeq++;
  const viewer = viewportElement()?.viewer;
  if (viewer && typeof viewer.setBackdropGLB === 'function') viewer.setBackdropGLB(null);
}

async function applyRoomPreview() {
  const seq = ++roomPreviewSeq;
  const plan = planRoom(viewportElement().viewer.bounds);
  if (!plan) {
    write('roomPreview', false);
    showToast('This is bigger than the room, so it does not fit at real size');
    return;
  }
  write('roomPreview', true);
  write('roomBusy', true);
  try {
    const glb = await loadRoomGlb();
    // Switched off, or another scene opened, while the room downloaded.
    if (seq !== roomPreviewSeq) return;
    const viewer = viewportElement().viewer;
    viewer.setBackdropGLB(glb, plan.offset);
    const deadline = Date.now() + 20000;
    while (!(viewer.backdropMeshes || []).length && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      if (seq !== roomPreviewSeq) return;
    }
    openUpRoom(viewer.backdropMeshes || [], plan.clear);
    viewer.requestRender?.();
  } catch (err) {
    if (seq !== roomPreviewSeq) return;
    write('roomPreview', false);
    showToast('Could not load the room: ' + (err && err.message ? err.message : String(err)));
  } finally {
    if (seq === roomPreviewSeq) write('roomBusy', false);
  }
}

// ---- QR code (byte mode, error correction M), as in compiler/src/scene_link.rs ----

/** Longest link that still scans easily from a laptop screen. */
const MAX_QR_URL_LENGTH = 1150;
const QR_ECC_PER_BLOCK = [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28];
const QR_BLOCKS = [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26];

/** Returns rows of booleans (`true` is dark), or `null` when `text` is too long. */
function encodeQr(text, forcedMask = -1) {
  const data = new TextEncoder().encode(text);
  const rawModules = (v) => {
    let n = (16 * v + 128) * v + 64;
    if (v >= 2) {
      const a = Math.floor(v / 7) + 2;
      n -= (25 * a - 10) * a - 55;
      if (v >= 7) n -= 36;
    }
    return n;
  };
  const capacity = (v) => Math.floor(rawModules(v) / 8) - QR_ECC_PER_BLOCK[v] * QR_BLOCKS[v];
  const countBits = (v) => (v <= 9 ? 8 : 16);
  let version = 1;
  while (version < QR_BLOCKS.length && 4 + countBits(version) + data.length * 8 > capacity(version) * 8) version++;
  if (version >= QR_BLOCKS.length) return null;

  const bits = [];
  const push = (value, count) => {
    for (let i = count - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  push(4, 4);
  push(data.length, countBits(version));
  for (const b of data) push(b, 8);
  const totalBits = capacity(version) * 8;
  push(0, Math.min(4, totalBits - bits.length));
  push(0, (8 - (bits.length % 8)) % 8);
  for (let pad = 0xec; bits.length < totalBits; pad ^= 0xec ^ 0x11) push(pad, 8);
  const codewords = [];
  for (let i = 0; i < bits.length; i += 8) codewords.push(parseInt(bits.slice(i, i + 8).join(''), 2));

  // Reed-Solomon error correction for each block, then interleave the blocks.
  const mul = (x, y) => {
    let z = 0;
    for (let i = 7; i >= 0; i--) z = ((z << 1) ^ ((z >>> 7) * 0x11d)) ^ (((y >>> i) & 1) * x);
    return z;
  };
  const eccLength = QR_ECC_PER_BLOCK[version];
  const divisor = new Array(eccLength).fill(0);
  divisor[eccLength - 1] = 1;
  for (let i = 0, root = 1; i < eccLength; i++, root = mul(root, 2)) {
    for (let j = 0; j < eccLength; j++) divisor[j] = mul(divisor[j], root) ^ (divisor[j + 1] || 0);
  }
  const blockCount = QR_BLOCKS[version];
  const rawBytes = Math.floor(rawModules(version) / 8);
  const shortCount = blockCount - (rawBytes % blockCount);
  const shortLength = Math.floor(rawBytes / blockCount) - eccLength;
  const blocks = [];
  for (let i = 0, k = 0; i < blockCount; i++) {
    const length = shortLength + (i >= shortCount ? 1 : 0);
    const block = codewords.slice(k, k + length);
    k += length;
    const ecc = new Array(eccLength).fill(0);
    for (const b of block) {
      const factor = b ^ ecc.shift();
      ecc.push(0);
      for (let j = 0; j < eccLength; j++) ecc[j] ^= mul(divisor[j], factor);
    }
    blocks.push({block, ecc});
  }
  const stream = [];
  for (let i = 0; i <= shortLength; i++) for (const b of blocks) if (i < b.block.length) stream.push(b.block[i]);
  for (let i = 0; i < eccLength; i++) for (const b of blocks) stream.push(b.ecc[i]);

  const size = version * 4 + 17;
  const dark = Array.from({length: size}, () => new Array(size).fill(false));
  const fixed = Array.from({length: size}, () => new Array(size).fill(false));
  const set = (x, y, on) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    dark[y][x] = Boolean(on);
    fixed[y][x] = true;
  };
  const drawFormat = (mask) => {
    let rem = mask;
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    const f = ((mask << 10) | rem) ^ 0x5412;
    const at = (i) => (f >>> i) & 1;
    for (let i = 0; i <= 5; i++) set(8, i, at(i));
    set(8, 7, at(6));
    set(8, 8, at(7));
    set(7, 8, at(8));
    for (let i = 9; i < 15; i++) set(14 - i, 8, at(i));
    for (let i = 0; i < 8; i++) set(size - 1 - i, 8, at(i));
    for (let i = 8; i < 15; i++) set(8, size - 15 + i, at(i));
    set(8, size - 8, 1);
  };
  for (let i = 0; i < size; i++) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const d = Math.max(Math.abs(dx), Math.abs(dy));
        set(cx + dx, cy + dy, d !== 2 && d !== 4);
      }
    }
  }
  if (version > 1) {
    const n = Math.floor(version / 7) + 2;
    const step = Math.floor((version * 8 + n * 3 + 5) / (n * 4 - 4)) * 2;
    const centers = [6];
    for (let i = n - 1; i >= 1; i--) centers[i] = size - 7 - (n - 1 - i) * step;
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        if ((i === 0 && j === 0) || (i === 0 && j === n - 1) || (i === n - 1 && j === 0)) continue;
        for (let dy = -2; dy <= 2; dy++) {
          for (let dx = -2; dx <= 2; dx++) {
            set(centers[i] + dx, centers[j] + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
          }
        }
      }
    }
  }
  drawFormat(0);
  if (version >= 7) {
    let rem = version;
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    const v = (version << 12) | rem;
    for (let i = 0; i < 18; i++) {
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      set(a, b, (v >>> i) & 1);
      set(b, a, (v >>> i) & 1);
    }
  }
  let next = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const y = ((right + 1) & 2) === 0 ? size - 1 - vert : vert;
        if (!fixed[y][x] && next < stream.length * 8) {
          dark[y][x] = Boolean((stream[next >>> 3] >>> (7 - (next & 7))) & 1);
          next++;
        }
      }
    }
  }
  const masks = [
    (x, y) => (x + y) % 2 === 0,
    (x, y) => y % 2 === 0,
    (x) => x % 3 === 0,
    (x, y) => (x + y) % 3 === 0,
    (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
    (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
    (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
    (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
  ];
  const applyMask = (m) => {
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) if (!fixed[y][x] && masks[m](x, y)) dark[y][x] = !dark[y][x];
    }
  };
  // Any mask is valid. Prefer the one with the fewest long runs and solid 2x2 blocks.
  const penalty = () => {
    let score = 0;
    for (const at of [(a, b) => dark[a][b], (a, b) => dark[b][a]]) {
      for (let a = 0; a < size; a++) {
        for (let b = 1, run = 1; b < size; b++) {
          run = at(a, b) === at(a, b - 1) ? run + 1 : 1;
          if (run === 5) score += 3;
          else if (run > 5) score++;
        }
      }
    }
    for (let y = 1; y < size; y++) {
      for (let x = 1; x < size; x++) {
        const c = dark[y][x];
        if (c === dark[y - 1][x] && c === dark[y][x - 1] && c === dark[y - 1][x - 1]) score += 3;
      }
    }
    return score;
  };
  let best = forcedMask;
  for (let m = 0, low = Infinity; forcedMask < 0 && m < 8; m++) {
    applyMask(m);
    drawFormat(m);
    const score = penalty();
    applyMask(m);
    if (score < low) {
      low = score;
      best = m;
    }
  }
  applyMask(best);
  drawFormat(best);
  return dark;
}

function qrDataUrl(text) {
  const rows = text.length <= MAX_QR_URL_LENGTH ? encodeQr(text) : null;
  if (!rows) return '';
  const cell = 6;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = (rows.length + 8) * cell;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#000';
  rows.forEach((row, y) => row.forEach((on, x) => {
    if (on) ctx.fillRect((x + 4) * cell, (y + 4) * cell, cell, cell);
  }));
  return canvas.toDataURL('image/png');
}

function isShareableRemoteModelUrl(raw) {
  try {
    const u = new URL(String(raw || '').trim());
    return u.protocol === 'https:' && !isLoopbackUrl(u.href);
  } catch {
    return false;
  }
}

/** A Studio link to `base` that opens the current scene, or `null` when it only exists here. */
async function buildShareUrl(base) {
  if (
    loadedDemoId &&
    String(read('activeDemoId', '')) === loadedDemoId &&
    activeDirectSource === loadedDemoSource &&
    localPatchUndoDepth === 0
  ) {
    return {url: base + '#p=' + encodeURIComponent(loadedDemoId), isDemo: true};
  }
  let code = activeDirectSource || String(read('inlineCode', ''));
  if (!code.trim() && isBridgeProjectActive()) {
    const entryFile = String(read('entryFile', '')).trim();
    const sources = Array.isArray(read('sourceFiles', [])) ? read('sourceFiles', []) : [];
    const nonPatchSources = sources.filter(
      (f) => String((f && f.path) || '').replace(/\\/g, '/') !== 'src/patches.js',
    );
    if (entryFile && /\.m?js$/i.test(entryFile) && nonPatchSources.length <= 1) {
      const bridge = normalizeBaseUrl(read('bridgeUrl', ''));
      const relPath = entryFile.replace(/\\/g, '/').split('/').map(encodeURIComponent).join('/');
      try {
        const res = await fetch(apiUrl(bridge, '/files/' + relPath), {cache: 'no-store'});
        if (res.ok) code = await res.text();
      } catch {
        // No link without the source.
      }
    }
  }
  if (!code.trim()) {
    const modelUrl = String(read('modelUrl', '')).trim();
    if (!isShareableRemoteModelUrl(modelUrl)) return null;
    let url = base + '?model=' + encodeURIComponent(modelUrl);
    if (isShareableRemoteModelUrl(activeModelConfigUrl)) {
      url += '&config=' + encodeURIComponent(activeModelConfigUrl);
    }
    return {url, isDemo: false};
  }
  return {url: base + '#s=' + (await encodeSceneParam(code)), isDemo: false};
}

/** Whether this browser can start a live AR session, which runs scripts and physics. */
async function browserHasLiveAr() {
  try {
    return Boolean(await navigator.xr.isSessionSupported('immersive-ar'));
  } catch {
    return false;
  }
}

function shareBaseUrl() {
  const origin = window.location && window.location.origin;
  return origin && origin !== 'null' ? origin + window.location.pathname : PUBLIC_STUDIO_URL;
}

function resetViewState(reapplyConfig) {
  userTouchedView = false;
  batch(() => {
    write('autoRotate', false);
    write('viewExposure', DEFAULT_VIEW_EXPOSURE);
    write('viewExposureAuto', false);
    write('viewExposureAttr', String(DEFAULT_VIEW_EXPOSURE));
    write('viewExposureLabel', DEFAULT_VIEW_EXPOSURE.toFixed(2));
    write('viewExposureMin', '');
    write('viewExposureMax', '');
    write('viewExposureSpeed', '');
    write('viewAmbientOcclusion', 'off');
    write('viewAmbientOcclusionIntensity', '');
    write('viewAmbientOcclusionRadius', '');
    write('viewAmbientOcclusionQuality', 'auto');
    write('explode', 0);
    write('explodeLabel', '0%');
    write('sectionAxis', 'none');
    write('sectionOffset', 0.5);
    write('sectionOffsetLabel', '50%');
    write('sectionFlipped', false);
    write('sectionCap', 'solid');
    write('sectionPlane', 'none');
    write('spatialMeasure', 'none');
    write('measureReadout', '');
    write('xrDepth', 'none');
    write('xrHands', 'none');
    write('roomPreview', false);
    write('phoneQrOpen', false);
  });
  clearRoomPreview();
  if (reapplyConfig) {
    applyViewerAttrs(lastViewerConfig, null, isViewportLoaded(viewportElement()));
  } else {
    const vp = viewportElement();
    if (vp) {
      removeAttrIfPresent(vp, 'exposure-min');
      removeAttrIfPresent(vp, 'exposure-max');
      removeAttrIfPresent(vp, 'exposure-speed');
    }
  }
}

function resetCameraToDefault() {
  const defOrbit = String(read('defaultCameraOrbit', ''));
  const defTarget = String(read('defaultCameraTarget', ''));
  const defFov = String(read('defaultFieldOfView', ''));
  const defMinFov = String(read('defaultMinFieldOfView', ''));
  const defMaxFov = String(read('defaultMaxFieldOfView', ''));
  lastCameraTarget = defTarget || sceneDefaultTarget;
  lastWalkPitchDeg = NaN;
  clearSelection();
  batch(() => {
    write('navigation', 'orbit');
    write('pinnedCameraOrbit', defOrbit);
    write('pinnedCameraTarget', defTarget);
    write('minFieldOfView', defMinFov);
    write('maxFieldOfView', defMaxFov);
    write('fieldOfView', defFov);
    write('viewerBookmarkName', '');
    write('cameraLensShift', 0);
    write('hiddenMeshList', []);
    write('hiddenMeshesStr', '');
    write('frameLensMm', 0);
    write('frameIsLevel', false);
    write('cameraResetKey', Number(read('cameraResetKey', 0)) + 1);
  });
  const tl = viewportElement();
  syncWebLensShiftAttr(tl, 0);
  if (tl) {
    if (defMinFov) setAttrIfChanged(tl, 'min-field-of-view', defMinFov);
    else removeAttrIfPresent(tl, 'min-field-of-view');
    if (defMaxFov) setAttrIfChanged(tl, 'max-field-of-view', defMaxFov);
    else removeAttrIfPresent(tl, 'max-field-of-view');
  }
  if (tl && typeof tl.resetTurntableRotation === 'function') {
    try {
      tl.resetTurntableRotation(0);
    } catch {
      // Ignore if viewer not ready.
    }
  }
  if (defOrbit || defTarget || defFov || defMinFov || defMaxFov) {
    applyCameraAttrs({
      orbit: defOrbit,
      target: defTarget,
      minFieldOfView: defMinFov,
      maxFieldOfView: defMaxFov,
      fieldOfView: defFov,
    });
  }
}

function computeSectionPlaneValue(axis, normOffset, flipped = false) {
  const t = Math.max(0, Math.min(1, Number(normOffset)));
  if (axis !== 'x' && axis !== 'y' && axis !== 'z') {
    return {spec: 'none', label: '50%'};
  }
  const signedAxis = flipped ? '-' + axis : axis;
  const tl = viewportElement();
  try {
    const center = tl && typeof tl.getBoundingBoxCenter === 'function' ? tl.getBoundingBoxCenter() : null;
    const dims = tl && typeof tl.getDimensions === 'function' ? tl.getDimensions() : null;
    const c = center ? Number(center[axis]) : NaN;
    const d = dims ? Number(dims[axis]) : NaN;
    if (Number.isFinite(c) && Number.isFinite(d) && d > 1e-4) {
      const minV = c - d * 0.5;
      const val = minV + t * d;
      return {spec: signedAxis + ':' + val.toFixed(3), label: val.toFixed(2) + ' m'};
    }
  } catch {
    // Fall back to model-midpoint bare axis or normalized offset.
  }
  if (Math.abs(t - 0.5) < 0.005) {
    return {spec: signedAxis, label: '50%'};
  }
  const fallbackVal = (t - 0.5) * 10;
  return {spec: signedAxis + ':' + fallbackVal.toFixed(2), label: Math.round(t * 100) + '%'};
}

function ensureCameraOutsideRoomForAutoRotate() {
  const tl = viewportElement();
  if (!tl) return;
  const viewer = tl.viewer;
  if (!viewer || typeof viewer.isAutoRotateBlockedByBounds !== 'function') return;
  if (!viewer.isAutoRotateBlockedByBounds()) return;
  try {
    const dims = typeof tl.getDimensions === 'function' ? tl.getDimensions() : null;
    const center = typeof tl.getBoundingBoxCenter === 'function' ? tl.getBoundingBoxCenter() : null;
    const orbit = typeof tl.getCameraOrbit === 'function' ? tl.getCameraOrbit() : null;
    if (!dims || !center) return;
    const halfDiag = Math.hypot(Number(dims.x) || 0, Number(dims.z) || 0) * 0.5;
    if (!Number.isFinite(halfDiag) || halfDiag <= 0) return;
    const thetaDeg = orbit && Number.isFinite(orbit.theta) ? (orbit.theta * 180) / Math.PI : 0;
    const rawPhiDeg = orbit && Number.isFinite(orbit.phi) ? (orbit.phi * 180) / Math.PI : 70;
    const phiDeg = Math.max(20, Math.min(76, rawPhiDeg));
    const sinPhi = Math.max(0.3, Math.sin((phiDeg * Math.PI) / 180));
    const minRadius = Math.max(
      orbit && Number.isFinite(orbit.radius) ? orbit.radius : 0,
      (halfDiag + 0.6) / sinPhi,
    );
    // Use transient viewer camera setters so `initialTheta`/`initialPhi`/
    // `initialDistance` (and `initialCustomTarget`) stay untouched and Reset
    // still returns to the scene's original framing on demos and local GLBs.
    if (typeof viewer.setTarget === 'function' && typeof viewer.setCamera === 'function') {
      viewer.setTarget(Number(center.x), Number(center.y), Number(center.z));
      viewer.setCamera(thetaDeg, phiDeg, minRadius);
      if (typeof viewer.jumpCameraToGoal === 'function') viewer.jumpCameraToGoal();
    }
  } catch {
    // Ignore if camera API is not yet ready.
  }
}

function studioAssetUrl(rel) {
  const base = document.baseURI || window.location.href;
  const u = new URL(base);
  if (!u.pathname.endsWith('/') && !/\.[^/]+$/.test(u.pathname)) {
    u.pathname += '/';
  }
  const clean = String(rel || '').replace(/^\/+/, '');
  const resolved = new URL(clean, u);
  if (resolved.origin !== u.origin) {
    throw new Error('Asset URL must remain same-origin');
  }
  return resolved.href;
}

function sceneAssetUrl(rel) {
  return studioAssetUrl('scenes/' + rel);
}

function isAllowedBridgeParam(raw) {
  const s = String(raw || '').trim();
  if (!s) return false;
  try {
    const base = typeof window !== 'undefined' && window.location && window.location.href ? window.location.href : 'http://127.0.0.1/';
    const origin = typeof window !== 'undefined' && window.location && window.location.origin ? window.location.origin : '';
    const u = new URL(s, base);
    if (u.protocol === 'https:') return true;
    if (u.protocol === 'http:') return isLoopbackUrl(u.href) || (Boolean(origin) && origin !== 'null' && u.origin === origin);
    return false;
  } catch {
    return false;
  }
}

function resolveModelParamUrl(raw, opts) {
  const allowExternalJs = Boolean(opts && opts.allowExternalJs);
  const s = String(raw || '').trim();
  if (!s) throw new Error('Model URL is empty');
  const base = typeof window !== 'undefined' && window.location && window.location.href ? window.location.href : 'http://127.0.0.1/';
  const origin = typeof window !== 'undefined' && window.location && window.location.origin ? window.location.origin : '';
  const u = new URL(s, base);
  if (u.protocol !== 'https:' && u.protocol !== 'http:') {
    throw new Error('Model URL must use https://, http://localhost, or a same-origin path');
  }
  const sameOrigin = Boolean(origin) && origin !== 'null' && u.origin === origin;
  if (u.protocol === 'http:' && !sameOrigin && !isLoopbackUrl(u.href)) {
    throw new Error('Model URL must use https://, http://localhost, or a same-origin path');
  }
  const lowerPath = u.pathname.toLowerCase();
  const seg = u.pathname.split('/').filter(Boolean).pop() || 'model.glb';
  let name = seg;
  try {
    name = decodeURIComponent(seg);
  } catch {
    name = seg;
  }
  if (lowerPath.endsWith('.glb') || lowerPath.endsWith('.gltf')) {
    return {url: u.href, kind: 'glb', name};
  }
  if (lowerPath.endsWith('.js') || lowerPath.endsWith('.mjs')) {
    if (!sameOrigin && !allowExternalJs) {
      throw new Error('External .js URLs are not allowed; use .glb/.gltf or same-origin .js');
    }
    return {url: u.href, kind: 'js', name};
  }
  throw new Error('Unsupported model URL (expected .glb, .gltf, or .js)');
}

function resolveConfigParamUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) throw new Error('Config URL is empty');
  const base = typeof window !== 'undefined' && window.location && window.location.href ? window.location.href : 'http://127.0.0.1/';
  const origin = typeof window !== 'undefined' && window.location && window.location.origin ? window.location.origin : '';
  const u = new URL(s, base);
  if (u.protocol !== 'https:' && u.protocol !== 'http:') {
    throw new Error('Config URL must use https://, http://localhost, or a same-origin path');
  }
  const sameOrigin = Boolean(origin) && origin !== 'null' && u.origin === origin;
  if (u.protocol === 'http:' && !sameOrigin && !isLoopbackUrl(u.href)) {
    throw new Error('Config URL must use https://, http://localhost, or a same-origin path');
  }
  if (!u.pathname.toLowerCase().endsWith('.json')) {
    throw new Error('Unsupported config URL (expected .json)');
  }
  return u.href;
}

const SIDECAR_CAMERA_KEYS = ['orbit', 'target', 'fieldOfView', 'minFieldOfView', 'maxFieldOfView', 'minOrbit', 'maxOrbit'];
const SIDECAR_SOLAR_KEYS = ['latitude', 'longitude', 'northYawDeg'];
const SIDECAR_RENDERER_VALUES = new Set(['webgl2', 'webgpu', 'auto']);
const SIDECAR_FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function sidecarHasOwn(obj, key) {
  return Boolean(obj) && !SIDECAR_FORBIDDEN_KEYS.has(key) && Object.prototype.hasOwnProperty.call(obj, key);
}

function sidecarIsPlainObject(val) {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

function deriveSidecarUrl(modelUrl) {
  const raw = String(modelUrl || '').trim();
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (!/[^/]+\.(glb|gltf|m?js)$/i.test(u.pathname)) return null;
    u.search = '';
    u.hash = '';
    u.pathname = u.pathname.replace(/\.(glb|gltf|m?js)$/i, '.studio.json');
    return u.href;
  } catch {
    return null;
  }
}

function sanitizeSidecarConfig(raw) {
  if (!sidecarIsPlainObject(raw)) return null;
  const out = {};
  if (sidecarHasOwn(raw, 'title') && typeof raw.title === 'string') {
    const t = raw.title.trim().slice(0, SIDECAR_MAX_TITLE_LEN);
    if (t) out.title = t;
  }
  if (sidecarHasOwn(raw, 'subtitle') && typeof raw.subtitle === 'string') {
    const s = raw.subtitle.trim().slice(0, SIDECAR_MAX_SUBTITLE_LEN);
    if (s) out.subtitle = s;
  }
  if (sidecarHasOwn(raw, 'camera') && sidecarIsPlainObject(raw.camera)) {
    const cam = {};
    let camCount = 0;
    for (const key of SIDECAR_CAMERA_KEYS) {
      if (!sidecarHasOwn(raw.camera, key)) continue;
      const v = raw.camera[key];
      if (typeof v === 'string') {
        const trimmed = v.trim();
        if (trimmed) {
          cam[key] = trimmed;
          camCount++;
        }
      }
    }
    if (camCount > 0) out.camera = cam;
  }
  if (sidecarHasOwn(raw, 'viewer') && sidecarIsPlainObject(raw.viewer)) {
    const rv = raw.viewer;
    const viewer = {};
    let vCount = 0;
    for (const key of Object.keys(VIEWER_ATTR_MAP)) {
      if (!sidecarHasOwn(rv, key)) continue;
      const v = rv[key];
      if (key === 'exposureMin' || key === 'exposureMax' || key === 'exposureSpeed') {
        if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
          viewer[key] = v;
          vCount++;
        }
        continue;
      }
      if (typeof v === 'string') {
        const trimmed = v.trim();
        if (trimmed) {
          viewer[key] = trimmed;
          vCount++;
        }
      } else if (typeof v === 'number' && Number.isFinite(v)) {
        viewer[key] = v;
        vCount++;
      } else if (typeof v === 'boolean') {
        viewer[key] = v;
        vCount++;
      }
    }
    if (sidecarHasOwn(rv, 'renderer') && typeof rv.renderer === 'string') {
      const r = rv.renderer.trim().toLowerCase();
      if (SIDECAR_RENDERER_VALUES.has(r)) {
        viewer.renderer = r;
        vCount++;
      }
    }
    if (sidecarHasOwn(rv, 'autoplay') && typeof rv.autoplay === 'boolean') {
      viewer.autoplay = rv.autoplay;
      vCount++;
    }
    if (sidecarHasOwn(rv, 'exposure')) {
      if (typeof rv.exposure === 'number' && Number.isFinite(rv.exposure)) {
        viewer.exposure = Math.max(0, rv.exposure);
        vCount++;
      } else if (typeof rv.exposure === 'string' && rv.exposure.trim().toLowerCase() === 'auto') {
        viewer.exposure = 'auto';
        vCount++;
      }
    }
    if (sidecarHasOwn(rv, 'toneMapping') && typeof rv.toneMapping === 'string') {
      const tm = rv.toneMapping.trim();
      if (tm) {
        viewer.toneMapping = tm;
        vCount++;
      }
    }
    if (sidecarHasOwn(rv, 'bloom') && typeof rv.bloom === 'number' && Number.isFinite(rv.bloom)) {
      viewer.bloom = rv.bloom;
      vCount++;
    }
    if (sidecarHasOwn(rv, 'solar') && sidecarIsPlainObject(rv.solar)) {
      const solar = {};
      let sCount = 0;
      for (const sk of SIDECAR_SOLAR_KEYS) {
        if (!sidecarHasOwn(rv.solar, sk)) continue;
        const sv = rv.solar[sk];
        if (typeof sv === 'number' && Number.isFinite(sv)) {
          solar[sk] = sv;
          sCount++;
        }
      }
      if (sCount > 0) {
        viewer.solar = solar;
        vCount++;
      }
    }
    if (vCount > 0) out.viewer = viewer;
  }
  return Object.keys(out).length > 0 ? out : null;
}

function sanitizeSceneThreeLiveToSidecar(raw) {
  if (!sidecarIsPlainObject(raw)) return null;
  const adapted = {};
  if (sidecarHasOwn(raw, 'title')) adapted.title = raw.title;
  if (sidecarHasOwn(raw, 'subtitle')) adapted.subtitle = raw.subtitle;
  if (sidecarHasOwn(raw, 'viewer')) adapted.viewer = raw.viewer;
  if (sidecarHasOwn(raw, 'cameraOptions') && sidecarIsPlainObject(raw.cameraOptions)) {
    const co = raw.cameraOptions;
    const cam = {};
    if (sidecarHasOwn(co, 'cameraOrbit')) cam.orbit = co.cameraOrbit;
    if (sidecarHasOwn(co, 'cameraTarget')) cam.target = co.cameraTarget;
    if (sidecarHasOwn(co, 'fieldOfView')) cam.fieldOfView = co.fieldOfView;
    if (sidecarHasOwn(co, 'minFieldOfView')) cam.minFieldOfView = co.minFieldOfView;
    if (sidecarHasOwn(co, 'maxFieldOfView')) cam.maxFieldOfView = co.maxFieldOfView;
    if (sidecarHasOwn(co, 'minCameraOrbit')) cam.minOrbit = co.minCameraOrbit;
    if (sidecarHasOwn(co, 'maxCameraOrbit')) cam.maxOrbit = co.maxCameraOrbit;
    adapted.camera = cam;
  }
  return sanitizeSidecarConfig(adapted);
}

function resolveDefaultFovBounds(cam, viewer) {
  const minFov =
    (cam && cam.minFieldOfView) ||
    (viewer && viewer.minFieldOfView !== undefined && viewer.minFieldOfView !== null
      ? String(viewer.minFieldOfView)
      : '');
  const maxFov =
    (cam && cam.maxFieldOfView) ||
    (viewer && viewer.maxFieldOfView !== undefined && viewer.maxFieldOfView !== null
      ? String(viewer.maxFieldOfView)
      : '');
  return {minFov: String(minFov || '').trim(), maxFov: String(maxFov || '').trim()};
}

function readSceneThreeLiveFromViewport(el, extraJson) {
  let raw = null;
  if (el && el.sceneThreeLive && typeof el.sceneThreeLive === 'object') {
    raw = el.sceneThreeLive;
  } else if (el) {
    try {
      const loaded = typeof el.getLoadedModel === 'function' ? el.getLoadedModel() : el.currentModel;
      const gltf = loaded && typeof loaded === 'object' ? loaded.gltf : null;
      const scenes = gltf && Array.isArray(gltf.scenes) ? gltf.scenes : null;
      const idx =
        typeof gltf?.scene === 'number' && scenes && gltf.scene >= 0 && gltf.scene < scenes.length
          ? gltf.scene
          : 0;
      const cand = scenes && scenes[idx] && scenes[idx].extras && scenes[idx].extras.threeLive;
      if (cand && typeof cand === 'object') raw = cand;
    } catch {
      // Ignore malformed loaded model handles.
    }
  }
  if (!raw && typeof extraJson === 'string' && extraJson.trim()) {
    try {
      const parsed = JSON.parse(extraJson);
      if (parsed && typeof parsed === 'object') raw = parsed;
    } catch {
      // Ignore invalid JSON.
    }
  }
  return sanitizeSceneThreeLiveToSidecar(raw);
}

function applySceneThreeLiveDefaultsIfNeeded(el, extraJson) {
  if (activeSceneThreeLiveApplied) return;
  const target = el || viewportElement();
  const hasModelHandle = Boolean(
    target && (target.sceneThreeLive || (typeof target.getLoadedModel === 'function' && target.getLoadedModel())),
  );
  if (!isViewportLoaded(target) && !hasModelHandle && !(typeof extraJson === 'string' && extraJson.trim())) {
    return;
  }
  activeSceneThreeLiveApplied = true;
  const glbCfg = readSceneThreeLiveFromViewport(target, extraJson);
  if (!glbCfg) return;
  const exp = activeExplicitConfig && typeof activeExplicitConfig === 'object' ? activeExplicitConfig : {};
  const expViewer = exp.viewer && typeof exp.viewer === 'object' ? exp.viewer : null;
  const expCam = exp.camera && typeof exp.camera === 'object' ? exp.camera : null;
  if (glbCfg.viewer) {
    lastViewerConfig = {...glbCfg.viewer, ...(expViewer || {})};
  }
  const glbCam = glbCfg.camera || null;
  const glbBounds = resolveDefaultFovBounds(glbCam, glbCfg.viewer || null);
  const expBounds = resolveDefaultFovBounds(expCam, expViewer);
  const patchCam = {};
  let titleChanged = false;
  batch(() => {
    if (!activeExplicitTitle && glbCfg.title) {
      write('title', glbCfg.title);
      titleChanged = true;
    }
    if (!activeExplicitSubtitle && glbCfg.subtitle) {
      write('subtitle', glbCfg.subtitle);
    }
    if (!(expCam && expCam.orbit) && glbCam && glbCam.orbit) {
      write('defaultCameraOrbit', glbCam.orbit);
      write('pinnedCameraOrbit', glbCam.orbit);
      patchCam.orbit = glbCam.orbit;
    }
    if (!(expCam && expCam.target) && glbCam && glbCam.target) {
      sceneDefaultTarget = glbCam.target;
      lastCameraTarget = glbCam.target;
      lastWalkPitchDeg = NaN;
      write('defaultCameraTarget', glbCam.target);
      write('pinnedCameraTarget', glbCam.target);
      patchCam.target = glbCam.target;
    }
    if (!expBounds.minFov && glbBounds.minFov) {
      write('defaultMinFieldOfView', glbBounds.minFov);
      write('minFieldOfView', glbBounds.minFov);
      patchCam.minFieldOfView = glbBounds.minFov;
    }
    if (!expBounds.maxFov && glbBounds.maxFov) {
      write('defaultMaxFieldOfView', glbBounds.maxFov);
      write('maxFieldOfView', glbBounds.maxFov);
      patchCam.maxFieldOfView = glbBounds.maxFov;
    }
    if (!(expCam && expCam.fieldOfView) && glbCam && glbCam.fieldOfView) {
      write('defaultFieldOfView', glbCam.fieldOfView);
      write('fieldOfView', glbCam.fieldOfView);
      patchCam.fieldOfView = glbCam.fieldOfView;
    }
    if (!(expCam && expCam.minOrbit) && glbCam && glbCam.minOrbit) {
      write('minCameraOrbit', glbCam.minOrbit);
      patchCam.minOrbit = glbCam.minOrbit;
    }
    if (!(expCam && expCam.maxOrbit) && glbCam && glbCam.maxOrbit) {
      write('maxCameraOrbit', glbCam.maxOrbit);
      patchCam.maxOrbit = glbCam.maxOrbit;
    }
  });
  if (Object.keys(patchCam).length > 0) {
    applyCameraAttrs(patchCam, target);
  }
  if (titleChanged) syncDocumentTitle();
}

async function fetchModelSidecarConfig(sidecarUrl) {
  if (!sidecarUrl) return {ok: false, config: null};
  let timer = null;
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  try {
    if (controller) {
      timer = setTimeout(() => {
        try {
          controller.abort();
        } catch {
          // Ignore.
        }
      }, SIDECAR_TIMEOUT_MS);
    }
    const fetchOpts = {
      cache: isLoopbackUrl(sidecarUrl) ? 'no-store' : 'no-cache',
      credentials: 'same-origin',
    };
    if (controller) fetchOpts.signal = controller.signal;
    const res = await fetch(sidecarUrl, fetchOpts);
    if (!res || !res.ok) return {ok: false, config: null};
    const clRaw = res.headers && typeof res.headers.get === 'function' ? res.headers.get('content-length') : null;
    if (clRaw !== null && clRaw !== '') {
      const cl = Number(clRaw);
      if (Number.isFinite(cl) && cl > SIDECAR_MAX_BYTES) return {ok: false, config: null};
    }
    let text = '';
    if (res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader();
      const chunks = [];
      let total = 0;
      try {
        while (true) {
          const step = await reader.read();
          if (!step || step.done) break;
          const chunk = step.value instanceof Uint8Array ? step.value : new Uint8Array(step.value);
          total += chunk.byteLength;
          if (total > SIDECAR_MAX_BYTES) {
            try {
              await reader.cancel();
            } catch {
              // Ignore.
            }
            if (controller) {
              try {
                controller.abort();
              } catch {
                // Ignore.
              }
            }
            return {ok: false, config: null};
          }
          chunks.push(chunk);
        }
      } finally {
        try {
          reader.releaseLock();
        } catch {
          // Ignore.
        }
      }
      const merged = new Uint8Array(total);
      let off = 0;
      for (const c of chunks) {
        merged.set(c, off);
        off += c.byteLength;
      }
      text = new TextDecoder('utf-8').decode(merged);
    } else {
      text = await res.text();
      if (new TextEncoder().encode(text).byteLength > SIDECAR_MAX_BYTES) {
        return {ok: false, config: null};
      }
    }
    const parsed = JSON.parse(text);
    if (!sidecarIsPlainObject(parsed)) return {ok: false, config: null};
    return {ok: true, config: sanitizeSidecarConfig(parsed)};
  } catch {
    return {ok: false, config: null};
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

function parseStudioUrl() {
  const searchRaw = String((typeof window !== 'undefined' && window.location && window.location.search) || '');
  const hashRaw = String((typeof window !== 'undefined' && window.location && window.location.hash) || '').replace(/^#/, '');
  const sp = new URLSearchParams(searchRaw);
  const hp = new URLSearchParams(hashRaw);
  const rawBridge = String(sp.get('bridge') || '').trim();
  const bridge = rawBridge && isAllowedBridgeParam(rawBridge) ? rawBridge : '';
  const invalidBridge = Boolean(rawBridge) && !bridge;
  const demo = String(sp.get('demo') || hp.get('p') || '').trim();
  const model = String(sp.get('model') || '').trim();
  const config = String(sp.get('config') || '').trim();
  const sceneCode = hp.get('s') || '';
  return {
    bridge,
    invalidBridge,
    demo,
    model,
    config,
    sceneCode,
    hasScene: Boolean(sceneCode || model || demo),
  };
}

function syncDocumentTitle() {
  if (typeof document === 'undefined') return;
  try {
    const hasModel = Boolean(read('hasModel', false));
    const rawTitle = String(read('title', '') || '').trim();
    document.title =
      hasModel && rawTitle && rawTitle !== 'Three-Live Studio'
        ? rawTitle + ' — Three-Live Studio'
        : 'Three-Live Studio';
  } catch {
    // Ignore read-only document stubs.
  }
}

function collectPinnedNavBlobUrls() {
  const pinned = new Set();
  for (const entry of navSessionCache.values()) {
    const urls = entry && entry.snap && Array.isArray(entry.snap.blobUrls) ? entry.snap.blobUrls : [];
    for (const u of urls) {
      if (u) pinned.add(u);
    }
  }
  return pinned;
}

function pruneNavSessionCache() {
  while (navSessionCache.size > MAX_NAV_SESSION_ENTRIES) {
    let evictKey = null;
    for (const k of navSessionCache.keys()) {
      if (k !== activeLocalNavId) {
        evictKey = k;
        break;
      }
    }
    if (evictKey === null) break;
    const old = navSessionCache.get(evictKey);
    navSessionCache.delete(evictKey);
    const oldUrls = old && old.snap && Array.isArray(old.snap.blobUrls) ? old.snap.blobUrls : [];
    if (oldUrls.length > 0) {
      const keep = collectPinnedNavBlobUrls();
      for (const u of activeSceneBlobUrls) keep.add(u);
      for (const u of oldUrls) {
        if (u && !keep.has(u)) {
          try {
            URL.revokeObjectURL(u);
          } catch {
            // Ignore.
          }
        }
      }
    }
  }
}

function refreshCurrentLocalNavSnapshot() {
  if (activeLocalNavId <= 0 || !read('hasModel', false)) return;
  if (!navSessionCache.has(activeLocalNavId)) return;
  const prev = navSessionCache.get(activeLocalNavId);
  navSessionCache.set(activeLocalNavId, {...prev, snap: captureSceneSnapshot()});
}

function computeNavKey(parsed, navState) {
  if (parsed && parsed.hasScene) {
    return (
      'url:' +
      String(parsed.model || '') +
      '|' +
      String(parsed.config || '') +
      '|' +
      String(parsed.demo || '') +
      '|' +
      String(parsed.sceneCode || '')
    );
  }
  if (navState && navState.studioNav === 'scene') {
    if (navState.kind === 'local' && navState.navId) {
      return 'local:' + String(navState.navId);
    }
    if (navState.kind === 'bridge') {
      return 'bridge:' + String(navState.bridgeUrl || '');
    }
  }
  return 'home';
}

function pushLocalNavEntry() {
  const snap = captureSceneSnapshot();
  const navId = navNextId++;
  navSessionCache.set(navId, {kind: 'local', snap});
  activeLocalNavId = navId;
  pruneNavSessionCache();
  updateStudioUrl({
    clearScene: true,
    push: true,
    navState: {
      studioNav: 'scene',
      kind: 'local',
      navId,
      title: String(read('title', '') || ''),
    },
  });
}

function updateStudioUrl(opts) {
  const o = opts || {};
  let navState = o.navState && typeof o.navState === 'object' ? o.navState : null;
  if (!navState) {
    if (o.demo) navState = {studioNav: 'scene', kind: 'demo', demo: String(o.demo)};
    else if (o.model) {
      navState = {
        studioNav: 'scene',
        kind: 'url',
        model: String(o.model),
        ...(o.config ? {config: String(o.config)} : {}),
      };
    } else if (o.sceneCode) navState = {studioNav: 'scene', kind: 'shared'};
    else if (o.clearScene) navState = {studioNav: 'home'};
  }
  if (!navState || navState.kind !== 'local') {
    activeLocalNavId = 0;
  } else if (navState.navId) {
    activeLocalNavId = navState.navId;
  }
  if (typeof window === 'undefined' || !window.location || !window.location.href || typeof history === 'undefined') {
    syncDocumentTitle();
    return;
  }
  try {
    const curPath =
      String(window.location.pathname || '') +
      String(window.location.search || '') +
      String(window.location.hash || '');
    const u = new URL(window.location.href);
    if (o.clearScene || o.demo !== undefined || o.model !== undefined || o.sceneCode !== undefined) {
      u.searchParams.delete('demo');
      u.searchParams.delete('model');
      u.searchParams.delete('config');
      const hp = new URLSearchParams(String(u.hash || '').replace(/^#/, ''));
      hp.delete('p');
      hp.delete('s');
      u.hash = hp.toString() ? '#' + hp.toString() : '';
    }
    if (o.demo) u.searchParams.set('demo', String(o.demo));
    if (o.model) u.searchParams.set('model', String(o.model));
    if (o.config) u.searchParams.set('config', String(o.config));
    if (o.sceneCode) {
      const hp = new URLSearchParams(String(u.hash || '').replace(/^#/, ''));
      hp.delete('s');
      const rest = hp.toString();
      u.hash = '#' + (rest ? rest + '&' : '') + 's=' + String(o.sceneCode);
    }
    const next = u.pathname + (u.searchParams.toString() ? '?' + u.searchParams.toString() : '') + u.hash;
    const curState = history.state && typeof history.state === 'object' ? history.state : null;
    let shouldPush = Boolean(o.push);
    if (shouldPush && next === curPath) {
      if (navState && navState.studioNav === 'home' && curState && curState.studioNav === 'home') {
        activeNavKey = 'home';
        syncDocumentTitle();
        return;
      }
      if (
        navState &&
        navState.studioNav === 'scene' &&
        navState.kind !== 'local' &&
        curState &&
        curState.studioNav === 'scene' &&
        curState.kind === navState.kind
      ) {
        shouldPush = false;
      }
    }
    if (shouldPush && typeof history.pushState === 'function') {
      history.pushState(navState, '', next);
    } else if (typeof history.replaceState === 'function') {
      history.replaceState(navState, '', next);
    }
    activeNavKey = computeNavKey(parseStudioUrl(), navState);
  } catch {
    // Ignore history errors in opaque/sandboxed origins.
  }
  syncDocumentTitle();
}

function hasSceneHash() {
  return parseStudioUrl().hasScene;
}

function fromBase64Url(text) {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) throw new Error('Invalid base64url link.');
  const b64 = text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4);
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

function toBase64Url(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, Math.min(i + 0x8000, bytes.length)));
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function decodeSceneParam(value) {
  const str = String(value || '');
  if (str.length > MAX_LINK_PAYLOAD_CHARS) throw new Error('Shared link is too long.');
  const kind = str.slice(0, 2);
  const raw = fromBase64Url(str.slice(2));
  let bytes = raw;
  if (kind === 'z:') {
    if (typeof DecompressionStream !== 'function') {
      throw new Error('This browser cannot decode compressed scene links.');
    }
    const reader = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      const {done, value: chunk} = await reader.read();
      if (done) break;
      total += chunk.length;
      if (total > MAX_LINK_SCRIPT_BYTES) {
        await reader.cancel();
        throw new Error('Scene exceeds 128 KB.');
      }
      chunks.push(chunk);
    }
    bytes = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
      bytes.set(c, offset);
      offset += c.length;
    }
  } else if (kind !== 'b:') {
    throw new Error('Unknown shared link format.');
  }
  if (bytes.length > MAX_LINK_SCRIPT_BYTES) throw new Error('Scene exceeds 128 KB.');
  return new TextDecoder('utf-8', {fatal: true}).decode(bytes);
}

async function encodeSceneParam(code) {
  const bytes = new TextEncoder().encode(String(code || ''));
  if (bytes.length > MAX_LINK_SCRIPT_BYTES) throw new Error('Scene exceeds 128 KB.');
  let encoded;
  if (typeof CompressionStream === 'function') {
    const reader = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw')).getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      const {done, value: chunk} = await reader.read();
      if (done) break;
      total += chunk.length;
      chunks.push(chunk);
    }
    const out = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
      out.set(c, offset);
      offset += c.length;
    }
    encoded = 'z:' + toBase64Url(out);
  } else {
    encoded = 'b:' + toBase64Url(bytes);
  }
  if (encoded.length > MAX_LINK_PAYLOAD_CHARS) {
    throw new Error('Compressed scene is too large for a URL link.');
  }
  return encoded;
}

function findDemo(key) {
  const k = String(key || '').trim();
  if (!k) return null;
  return demoCatalog.find((p) => p.id === k || (Array.isArray(p.aliases) && p.aliases.includes(k))) || null;
}

function slugifyFilename(raw, fallback) {
  const s = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return s || fallback;
}

function triggerBlobDownload(url, filename, revoke) {
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  if (revoke) {
    setTimeout(() => {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Ignore.
      }
    }, 5000);
  }
}

async function writeClipboardText(text) {
  if (aether() && aether().clipboard && typeof aether().clipboard.writeText === 'function') {
    await aether().clipboard.writeText(text);
    return;
  }
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    await navigator.clipboard.writeText(text);
    return;
  }
  throw new Error('Clipboard unavailable');
}

function applyCameraAttrs(cam, el) {
  if (!cam || typeof cam !== 'object') return;
  const target = el || viewportElement();
  if (!target) return;
  if (cam.minFieldOfView) target.setAttribute('min-field-of-view', String(cam.minFieldOfView));
  if (cam.maxFieldOfView) target.setAttribute('max-field-of-view', String(cam.maxFieldOfView));
  if (cam.fieldOfView) target.setAttribute('field-of-view', String(cam.fieldOfView));
  if (cam.orbit) target.setAttribute('camera-orbit', String(cam.orbit));
  if (cam.target) target.setAttribute('camera-target', String(cam.target));
  if (cam.minOrbit) target.setAttribute('min-camera-orbit', String(cam.minOrbit));
  if (cam.maxOrbit) target.setAttribute('max-camera-orbit', String(cam.maxOrbit));
}

function clearCameraAttrs(el) {
  const target = el || viewportElement();
  if (!target) return;
  for (const attr of [
    'camera-orbit',
    'camera-target',
    'field-of-view',
    'camera-lens-shift',
    'min-field-of-view',
    'max-field-of-view',
    'min-camera-orbit',
    'max-camera-orbit',
  ]) {
    if (target.hasAttribute(attr)) target.removeAttribute(attr);
  }
  if (typeof target.resetTurntableRotation === 'function') {
    try {
      target.resetTurntableRotation(0);
    } catch {
      // Ignore.
    }
  }
  const v = target.viewer;
  if (v) {
    try {
      v.clearTarget?.();
      v.setInitialTarget?.(null);
      v.setInitialCamera?.(0, 75);
      v.useDefaultDistance?.();
    } catch {
      // Ignore.
    }
  }
}

function serializeSelectedMeshes(selections) {
  const names = [];
  if (Array.isArray(selections)) {
    for (const s of selections) {
      const m = typeof s === 'string' ? s : s && typeof s.mesh === 'string' ? s.mesh : '';
      if (m && !names.includes(m)) names.push(m.slice(0, 200));
      if (names.length >= 50) break;
    }
  }
  if (names.length === 0) return '';
  return names.length === 1 && names[0].trim()[0] !== '[' ? names[0] : JSON.stringify(names);
}

function applySelection(next) {
  const encoded = serializeSelectedMeshes(next);
  batch(() => {
    write('selections', next);
    write('selectedMeshes', encoded);
  });
  const tl = document.querySelector('three-live');
  if (tl) {
    if (!encoded) {
      tl.removeAttribute('selected-meshes');
      if (typeof tl.setSelectedMeshes === 'function') {
        try {
          tl.setSelectedMeshes([]);
        } catch {
          // Ignore.
        }
      }
    } else if (tl.getAttribute('selected-meshes') !== encoded) {
      tl.setAttribute('selected-meshes', encoded);
    }
  }
  scheduleBridgeContextSync();
}

function clearSelection() {
  const prev = read('selections', []);
  const hadSel = Array.isArray(prev) && prev.length > 0;
  const hadMesh = Boolean(read('selectedMeshes', ''));
  if (!hadSel && !hadMesh) return false;
  applySelection([]);
  return true;
}

function aether() {
  return window.Aether;
}

function write(key, value) {
  const a = aether();
  if (a && typeof a.write === 'function') {
    a.write(key, value);
  }
}

function read(key, fallback) {
  const a = aether();
  if (!a || typeof a.read !== 'function') return fallback;
  const v = a.read(key);
  return v === undefined ? fallback : v;
}

function batch(fn) {
  const a = aether();
  if (a && typeof a.batch === 'function') {
    a.batch(fn);
  } else {
    fn();
  }
}

function showToast(msg, durationMs = 3600) {
  write('toastMessage', String(msg || ''));
  if (toastTimer) clearTimeout(toastTimer);
  if (msg) {
    toastTimer = setTimeout(() => {
      write('toastMessage', '');
      toastTimer = null;
    }, durationMs);
  }
}

function savePref(key, value) {
  try {
    localStorage.setItem(STORAGE_PREFIX + key, String(value ?? ''));
  } catch {
    // Ignore storage quota/privacy restrictions.
  }
}

function loadPref(key, fallback) {
  try {
    const v = localStorage.getItem(STORAGE_PREFIX + key);
    return v === null ? fallback : v;
  } catch {
    return fallback;
  }
}

function normalizeBaseUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  return s.replace(/\/+$/, '');
}

function apiUrl(base, endpoint) {
  if (!endpoint) return '';
  if (/^https?:\/\//i.test(endpoint)) return endpoint;
  const b = normalizeBaseUrl(base);
  const p = endpoint.startsWith('/') ? endpoint : '/' + endpoint;
  return b ? b + p : p;
}

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  return (n / (1024 * 1024)).toFixed(2) + ' MB';
}

function formatHour(h) {
  const clamped = ((Number(h) % 24) + 24) % 24;
  const hh = Math.floor(clamped);
  const mm = Math.round((clamped - hh) * 60);
  const fh = mm === 60 ? (hh + 1) % 24 : hh;
  const fm = mm === 60 ? 0 : mm;
  return String(fh).padStart(2, '0') + ':' + String(fm).padStart(2, '0');
}

function computeSunHours(latDeg, lonDeg, tzHours, isoDate) {
  const lat = Math.max(-89, Math.min(89, Number(latDeg) || 0));
  const lon = Number(lonDeg) || 0;
  const tz = Number(tzHours) || 0;
  let doy = 172;
  const m = String(isoDate || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) {
    const dt = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    const jan1 = Date.UTC(Number(m[1]), 0, 1);
    doy = Math.floor((dt - jan1) / 86400000) + 1;
  }
  const rad = Math.PI / 180;
  const decl = 23.44 * rad * Math.sin(((2 * Math.PI) / 365) * (doy - 81));
  const cosH = Math.max(
    -1,
    Math.min(1, -Math.tan(lat * rad) * Math.tan(decl) - 0.0145 / (Math.cos(lat * rad) * Math.cos(decl))),
  );
  const halfDay = (Math.acos(cosH) / rad) / 15;
  const solarNoon = 12 + (tz * 15 - lon) / 15;
  const sunrise = Math.max(0.5, Math.min(11.5, solarNoon - halfDay));
  const sunset = Math.max(12.5, Math.min(23.5, solarNoon + halfDay));
  return {
    sunrise,
    sunset,
    sunriseLabel: formatHour(sunrise),
    sunsetLabel: formatHour(sunset),
  };
}

function isLoopbackUrl(raw) {
  try {
    const u = new URL(String(raw || ''));
    const h = u.hostname.toLowerCase();
    return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]' || h.endsWith('.localhost');
  } catch {
    return false;
  }
}

function isAllowedDirectEndpoint(raw) {
  try {
    const u = new URL(String(raw || '').trim());
    if (u.protocol === 'https:') return true;
    return u.protocol === 'http:' && isLoopbackUrl(u.href);
  } catch {
    return false;
  }
}

function normalizeDirectProvider(raw) {
  const s = String(raw || 'gemini').trim().toLowerCase();
  if (s === 'gemini' || s === 'openai' || s === 'anthropic' || s === 'openai-compatible') return s;
  if (s === 'custom') return 'openai-compatible';
  return 'gemini';
}

function getDirectConfig() {
  const provider = normalizeDirectProvider(read('directProvider', 'gemini'));
  const def = DIRECT_PROVIDER_DEFAULTS[provider] || DIRECT_PROVIDER_DEFAULTS.gemini;
  const endpoint = String(read('directEndpoint', '')).trim() || def.endpoint;
  const model = String(read('directModel', '')).trim() || def.model;
  const imageModel = String(read('directImageModel', '')).trim() || DEFAULT_IMAGE_MODELS[provider] || '';
  const apiKey = String(read('directApiKey', '')).trim();
  return {provider, label: def.label, endpoint, model, imageModel, apiKey, requiresKey: def.requiresKey};
}

function isDirectConfigured(cfg) {
  const c = cfg || getDirectConfig();
  if (!c.endpoint || !isAllowedDirectEndpoint(c.endpoint)) return false;
  if (c.requiresKey && !c.apiKey) return false;
  return true;
}

let activeProjectEvents = null;
let bridgeCapabilities = new Set();
let contextSyncTimer = null;
let isRestoringVersion = false;

function isHostedCrossOrigin() {
  try {
    const loc = window.location;
    if (!loc || !loc.origin || loc.origin === 'null') return false;
    return !isLoopbackUrl(loc.origin);
  } catch {
    return false;
  }
}

function normalizeSetupRunner(raw) {
  const r = String(raw || '').trim().toLowerCase();
  if (
    r === 'antigravity' ||
    r === 'claude-code' ||
    r === 'codex' ||
    r === 'gemini-cli' ||
    r === 'watch' ||
    r === 'custom'
  ) {
    return r;
  }
  if (r === 'agy') return 'antigravity';
  if (r === 'claude') return 'claude-code';
  if (r === 'gemini') return 'gemini-cli';
  return 'antigravity';
}

function buildBridgeSetupCommands(runnerRaw, bridgeUrlRaw) {
  const runner = normalizeSetupRunner(runnerRaw);
  const crossOrigin = isHostedCrossOrigin();
  const origin = crossOrigin ? window.location.origin : '';
  const corsFlag = origin ? ' --cors-origin ' + origin : '';
  let cmd;
  if (runner === 'watch') {
    cmd = 'node apps/studio/bridge/cli.mjs --watch --project .' + corsFlag;
  } else if (runner === 'custom') {
    cmd = 'node apps/studio/bridge/cli.mjs --runner custom --agent-cmd "<cmd>" --project .' + corsFlag;
  } else {
    cmd = 'node apps/studio/bridge/cli.mjs --runner ' + runner + ' --project .' + corsFlag;
  }
  const base = normalizeBaseUrl(bridgeUrlRaw || '');
  const mcpCmd =
    base && base !== 'http://127.0.0.1:4310'
      ? 'node apps/studio/bridge/cli.mjs mcp --url ' + base
      : 'node apps/studio/bridge/cli.mjs mcp';
  const hint = crossOrigin
    ? 'Hosted over ' +
      origin +
      ': command includes --cors-origin ' +
      origin +
      ' (works in Chrome/Edge/Firefox; Safari blocks HTTPS→localhost — use --serve-static).'
    : '';
  return {runner, cmd, mcpCmd, hint};
}

function refreshBridgeSetupUi(runnerRaw, bridgeUrlRaw) {
  const info = buildBridgeSetupCommands(
    runnerRaw !== undefined ? runnerRaw : read('bridgeSetupRunner', 'antigravity'),
    bridgeUrlRaw !== undefined ? bridgeUrlRaw : read('bridgeUrl', ''),
  );
  batch(() => {
    write('bridgeSetupRunner', info.runner);
    write('bridgeSetupCmd', info.cmd);
    write('bridgeMcpCmd', info.mcpCmd);
    write('bridgeOriginHint', info.hint);
  });
}

function closeProjectEvents() {
  if (activeProjectEvents) {
    try {
      activeProjectEvents.close();
    } catch {
      // Ignore.
    }
    activeProjectEvents = null;
  }
}

function reportPatchFailure(prefix, errMsg) {
  const msg = String(errMsg || 'Fast patch was rejected by viewer');
  write('editError', prefix + ': ' + msg);
  showToast(prefix + ': ' + msg);
}

async function applyGlbOnlyLiveUpdate(ev) {
  try {
    if (ev.reason === 'patch' && !ev.rebuilt && ev.patch && typeof ev.patch === 'object') {
      const r = await dispatchSceneEdit({...ev.patch, autoAccept: true});
      if (!r || !r.applied) {
        reportPatchFailure('Patch error', r && r.error);
      }
    } else if (ev.reason === 'restore') {
      while (localPatchUndoDepth > 0) {
        const r = await dispatchSceneEdit({op: 'undo'});
        if (!r || !r.applied) break;
      }
      const pending = ev.project && Array.isArray(ev.project.pendingPatches) ? ev.project.pendingPatches : [];
      for (const p of pending) {
        if (!p || typeof p !== 'object') continue;
        const r = await dispatchSceneEdit({...p, autoAccept: true});
        if (!r || !r.applied) {
          reportPatchFailure('Patch replay failed', r && r.error);
          break;
        }
      }
    }
  } catch (err) {
    reportPatchFailure('Patch error', err && err.message ? err.message : String(err));
  }
}

function openProjectEvents(base) {
  closeProjectEvents();
  if (!bridgeCapabilities.has('events') || typeof EventSource !== 'function') return;
  try {
    const es = new EventSource(apiUrl(base, '/events'));
    es.onmessage = (m) => {
      try {
        const ev = JSON.parse(m.data);
        if (!ev || typeof ev !== 'object') return;
        if (ev.type === 'project_updated' && ev.project) {
          if (read('isEditing', false) || isRestoringVersion || pendingCompile) return;
          if (!read('hasModel', false) || !isBridgeProjectActive()) return;
          const nextVer = String(ev.versionId || ev.project.activeVersionId || '');
          const curVer = String(read('activeVersionId', ''));
          const nextUrl = ev.project.glbUrl ? apiUrl(base, ev.project.glbUrl) : '';
          const curUrl = String(read('modelUrl', ''));
          if (nextVer && nextVer === curVer && nextUrl === curUrl) return;
          applyProject(ev.project, base, true);
          notifyScriptModalDiskChange(base);
          if (curUrl && nextUrl === curUrl) {
            void applyGlbOnlyLiveUpdate(ev);
          }
          const label = ev.summary || (nextVer ? 'Updated ' + nextVer : 'Scene reloaded');
          showToast('Live reload · ' + label);
        } else if (ev.type === 'camera' && ev.camera && typeof ev.camera === 'object') {
          if (!isBridgeProjectActive() || !read('hasModel', false)) return;
          applyCameraRelayPayload(ev.camera);
        } else if (ev.type === 'capture_request' && typeof ev.requestId === 'string' && ev.requestId) {
          if (!isBridgeProjectActive() || !read('hasModel', false)) return;
          void handleBridgeCaptureRequest(base, ev.requestId, Number(ev.maxDimension) || 768);
        } else if (ev.type === 'bookmarks' && Array.isArray(ev.savedBookmarks)) {
          if (!isBridgeProjectActive()) return;
          batch(() => {
            syncBookmarkState(sceneBookmarkNames, ev.savedBookmarks);
          });
        } else if (ev.type === 'watch_error' && ev.message) {
          showToast('Watch build failed: ' + String(ev.message));
        }
      } catch {
        // Ignore malformed SSE payload.
      }
    };
    activeProjectEvents = es;
  } catch {
    // Ignore if EventSource unavailable.
  }
}

let localOverrideSession = false;

function isBridgeProjectActive() {
  return Boolean(read('bridgeConnected', false)) && !String(read('activeDemoId', '')).trim() && !localOverrideSession;
}

function scheduleBridgeContextSync() {
  if (!isBridgeProjectActive() || !read('hasModel', false) || !bridgeCapabilities.has('context')) return;
  if (contextSyncTimer) clearTimeout(contextSyncTimer);
  contextSyncTimer = setTimeout(() => {
    contextSyncTimer = null;
    if (!isBridgeProjectActive() || !read('hasModel', false) || !bridgeCapabilities.has('context')) return;
    const base = normalizeBaseUrl(read('bridgeUrl', ''));
    const sels = read('selections', []);
    const selection = Array.isArray(sels)
      ? sels
          .map((s) => (typeof s === 'string' ? s : s && (s.mesh || s.name) ? String(s.mesh || s.name) : ''))
          .filter(Boolean)
      : [];
    const lastSel = Array.isArray(sels) && sels.length > 0 ? sels[sels.length - 1] : null;
    const lastHit =
      lastSel &&
      typeof lastSel.hitX === 'number' &&
      typeof lastSel.hitY === 'number' &&
      typeof lastSel.hitZ === 'number' &&
      Number.isFinite(lastSel.hitX) &&
      Number.isFinite(lastSel.hitY) &&
      Number.isFinite(lastSel.hitZ)
        ? [lastSel.hitX, lastSel.hitY, lastSel.hitZ]
        : null;
    const cam = captureLiveCamera();
    const nav = String(read('navigation', 'orbit') || '');
    const bm = String(read('activeBookmark', '') || '');
    const camera =
      cam.orbit || cam.target || nav || bm
        ? {
            ...(cam.orbit ? {orbit: cam.orbit} : {}),
            ...(cam.target ? {target: cam.target} : {}),
            ...(nav ? {navigation: nav} : {}),
            ...(bm ? {bookmark: bm} : {}),
          }
        : null;
    const prompt = String(read('promptText', '') || '');
    void fetch(apiUrl(base, '/context'), {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({selection, hitPoint: lastHit, camera, prompt}),
    }).catch(() => {});
  }, 250);
}

function normalizePhotoProvider(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'gemini' || s === 'openai') return s;
  return '';
}

function getPhotoDirectConfig(providerOverride) {
  const direct = getDirectConfig();
  const savedPhotoProv = normalizePhotoProvider(read('photoProvider', ''));
  const dedicatedKey = String(read('photoApiKey', '')).trim();
  const provider =
    normalizePhotoProvider(providerOverride) ||
    (dedicatedKey
      ? savedPhotoProv ||
        (direct.provider === 'gemini' || direct.provider === 'openai' ? direct.provider : 'gemini')
      : direct.provider === 'gemini' || direct.provider === 'openai'
        ? direct.provider
        : savedPhotoProv || 'gemini');
  const usingDedicatedKey = dedicatedKey.length > 0 && (!savedPhotoProv || savedPhotoProv === provider);
  const apiKey = usingDedicatedKey ? dedicatedKey : direct.provider === provider ? direct.apiKey : '';
  const dedicatedModel = String(read('photoImageModel', '')).trim();
  const applyDedicatedModel = !savedPhotoProv || savedPhotoProv === provider;
  const imageModel =
    (applyDedicatedModel ? dedicatedModel : '') ||
    (direct.provider === provider ? direct.imageModel : '') ||
    DEFAULT_IMAGE_MODELS[provider] ||
    '';
  const allowDirectEndpoint = !usingDedicatedKey && direct.provider === provider;
  return {provider, apiKey, imageModel, usingDedicatedKey, allowDirectEndpoint};
}

function resolvePhotoCaptureOrientation(override) {
  const raw = override !== undefined ? override : read('photoOrientation', '');
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'portrait' || s === '3:4') return 'portrait';
  if (s === 'landscape' || s === '4:3') return 'landscape';
  const vw =
    typeof window !== 'undefined' && Number(window.innerWidth) > 0
      ? Number(window.innerWidth)
      : 1280;
  const vh =
    typeof window !== 'undefined' && Number(window.innerHeight) > 0
      ? Number(window.innerHeight)
      : 800;
  return vh > vw ? 'portrait' : 'landscape';
}

function openAutoFrameBackendModal() {
  const connected = Boolean(read('bridgeConnected', false));
  const bridgeActive = isBridgeProjectActive();
  const tab = connected && bridgeActive ? 'bridge' : 'direct';
  const notice =
    connected && bridgeActive
      ? 'Auto-frame needs a vision backend. Restart your bridge with --frame-cmd, or switch to Direct API to add a key.'
      : connected
        ? 'Auto-frame uses Direct API on local or demo scenes. Add a key below, or reopen your bridge project.'
        : 'Auto-frame needs a vision backend. Add a Direct API key below, or connect a bridge started with --frame-cmd.';
  batch(() => {
    write('photoSettingsOpen', false);
    write('bridgeSetupOpen', false);
    write('backendModalTab', tab);
    write('backendModalNotice', notice);
    write('backendModalContext', 'auto-frame');
    write('backendModalOpen', true);
  });
  updateBackendStatus();
}

function computePhotoStageLayout(photoWidth, photoHeight, hasExtraRow) {
  const vw =
    typeof window !== 'undefined' && Number(window.innerWidth) > 0
      ? Number(window.innerWidth)
      : 1280;
  const vh =
    typeof window !== 'undefined' && Number(window.innerHeight) > 0
      ? Number(window.innerHeight)
      : 800;
  const compact = vw < 640 || vh < 560;
  const pw = Number(photoWidth) > 0 ? Number(photoWidth) : vw;
  const ph = Number(photoHeight) > 0 ? Number(photoHeight) : vh;
  const aspect = Math.max(0.25, Math.min(4.0, pw / ph));
  const chromeH = compact ? (hasExtraRow ? 184 : 124) : hasExtraRow ? 188 : 128;
  const availW = compact
    ? Math.max(120, Math.floor(vw - 24))
    : Math.max(360, Math.floor(Math.min(vw * 0.92, 1280) - 44));
  const availH = compact
    ? Math.max(80, Math.floor(vh - chromeH))
    : Math.max(240, Math.floor(vh * 0.92 - chromeH));
  let stageW = availW;
  let stageH = stageW / aspect;
  if (stageH > availH) {
    stageH = availH;
    stageW = stageH * aspect;
  }
  const minStage = compact ? 80 : 160;
  const finalW = Math.max(minStage, Math.min(availW, Math.round(stageW)));
  const finalH = Math.max(minStage, Math.min(availH, Math.round(stageH)));
  return {
    widthPx: finalW + 'px',
    heightPx: finalH + 'px',
  };
}

function syncPhotoStageLayout(photoWidthOverride, photoHeightOverride) {
  const pw =
    photoWidthOverride !== undefined ? Number(photoWidthOverride) : Number(read('photoWidth', 0));
  const ph =
    photoHeightOverride !== undefined ? Number(photoHeightOverride) : Number(read('photoHeight', 0));
  const hasExtraRow =
    (Boolean(read('photoRealDataUrl', '')) && read('photoRenderSource', '') !== 'cycles') ||
    Boolean(read('photoError', '')) ||
    Boolean(read('frameAutoError', ''));
  const layout = computePhotoStageLayout(pw, ph, hasExtraRow);
  const vw =
    typeof window !== 'undefined' && Number(window.innerWidth) > 0
      ? Math.round(Number(window.innerWidth))
      : 1280;
  const vh =
    typeof window !== 'undefined' && Number(window.innerHeight) > 0
      ? Math.round(Number(window.innerHeight))
      : 800;
  const orient = resolvePhotoCaptureOrientation(undefined);
  const vfAspect = orient === 'portrait' ? 3 / 4 : 4 / 3;
  let vfW = vw;
  let vfH = vh;
  if (vw / vh > vfAspect) vfW = Math.max(1, Math.min(vw, Math.round(vh * vfAspect)));
  else if (vw / vh < vfAspect) vfH = Math.max(1, Math.min(vh, Math.round(vw / vfAspect)));
  const vfX = Math.max(0, Math.floor((vw - vfW) / 2));
  const vfY = Math.max(0, Math.floor((vh - vfH) / 2));
  batch(() => {
    write('photoStageW', layout.widthPx);
    write('photoStageH', layout.heightPx);
    write('vfPadX', vfX + 'px');
    write('vfPadY', vfY + 'px');
    write('vfFrameW', vfW + 'px');
    write('vfFrameH', vfH + 'px');
  });
}

function resolvePhotoCapability() {
  const mode = String(read('backendMode', 'bridge')).trim().toLowerCase();
  const connected = Boolean(read('bridgeConnected', false));
  const editAgent = String(read('bridgeAgent', '')).trim();
  const direct = getDirectConfig();
  const pProv = normalizePhotoProvider(read('photoProvider', ''));
  const pKey = String(read('photoApiKey', '')).trim();
  const pImgModel = String(read('photoImageModel', '')).trim();

  if (mode === 'bridge' && connected && bridgeCapabilities.has('photoreal')) {
    return {
      canPhotoreal: true,
      state: 'ready',
      reason: '',
      provider: 'bridge',
      model: bridgePhotorealLabel,
      backendLabel: bridgePhotorealLabel ? 'Bridge · ' + bridgePhotorealLabel : 'Bridge Photoreal',
    };
  }

  if (mode !== 'offline') {
    if (pKey.length > 0) {
      const effProv =
        pProv || (direct.provider === 'gemini' || direct.provider === 'openai' ? direct.provider : 'gemini');
      const model =
        pImgModel ||
        (effProv === direct.provider ? direct.imageModel : '') ||
        DEFAULT_IMAGE_MODELS[effProv];
      const provName = effProv === 'gemini' ? 'Gemini' : 'OpenAI';
      return {
        canPhotoreal: true,
        state: 'ready',
        reason: '',
        provider: effProv,
        model,
        backendLabel: provName + ' · ' + model,
      };
    }
    if ((direct.provider === 'gemini' || direct.provider === 'openai') && direct.apiKey.length > 0) {
      const model =
        (!pProv || pProv === direct.provider ? pImgModel : '') ||
        direct.imageModel ||
        DEFAULT_IMAGE_MODELS[direct.provider];
      const provName = direct.provider === 'gemini' ? 'Gemini' : 'OpenAI';
      return {
        canPhotoreal: true,
        state: 'ready',
        reason: '',
        provider: direct.provider,
        model,
        backendLabel: provName + ' · ' + model,
      };
    }
  }

  if (mode === 'bridge' && connected) {
    const agentName = editAgent || 'Studio Bridge';
    return {
      canPhotoreal: false,
      state: 'text-only',
      reason:
        'Edit pane uses ' +
        agentName +
        ' (3D code edits, not image generation) — Copy Scene Prompt for any image tool, or configure Image AI in Settings.',
      provider: 'bridge',
      model: '',
      backendLabel: '',
    };
  }

  if (mode === 'direct') {
    if (
      (direct.provider === 'anthropic' && direct.apiKey.length > 0) ||
      (direct.provider === 'openai-compatible' && direct.endpoint.length > 0)
    ) {
      const label = direct.provider === 'anthropic' ? 'Anthropic' : 'Custom';
      return {
        canPhotoreal: false,
        state: 'text-only',
        reason:
          'Edit provider (' +
          label +
          ') is text-only — Copy Scene Prompt for any image tool, or configure Image AI in Settings.',
        provider: direct.provider,
        model: '',
        backendLabel: '',
      };
    }
    return {canPhotoreal: false, state: 'offline', reason: '', provider: direct.provider, model: '', backendLabel: ''};
  }

  return {canPhotoreal: false, state: 'offline', reason: '', provider: '', model: '', backendLabel: ''};
}

function updateBackendStatus() {
  const mode = String(read('backendMode', 'bridge'));
  const connected = Boolean(read('bridgeConnected', false));
  const agent = String(read('bridgeAgent', ''));
  const liveWatch = Boolean(read('bridgeLiveWatch', false));
  const url = normalizeBaseUrl(read('bridgeUrl', ''));
  if (mode === 'direct') {
    const cfg = getDirectConfig();
    const ready = isDirectConfigured(cfg);
    write('backendDotColor', ready ? '#38bdf8' : '#94a3b8');
    write('backendStatusLabel', ready ? 'Direct · ' + cfg.label : 'Direct API (setup)');
  } else if (mode === 'offline') {
    write('backendDotColor', '#94a3b8');
    write('backendStatusLabel', 'Offline');
  } else if (connected) {
    const isRemote = Boolean(url && !/^http:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/i.test(url));
    const activeLabel = agent || (liveWatch ? 'Live Watch' : '');
    write('backendDotColor', activeLabel ? '#22c55e' : '#f59e0b');
    write(
      'backendStatusLabel',
      activeLabel ? (isRemote ? 'Remote · ' + activeLabel : 'Local · ' + activeLabel) : 'Bridge (no agent)',
    );
  } else {
    write('backendDotColor', '#94a3b8');
    write('backendStatusLabel', 'Offline');
  }
  const photoCap = resolvePhotoCapability();
  write('bridgeHasAgent', connected && (bridgeCapabilities.has('coding-agent') || Boolean(agent) || liveWatch));
  write('bridgeHasPhotoreal', connected && bridgeCapabilities.has('photoreal'));
  write('bridgeHasAutoFrame', connected && bridgeCapabilities.has('auto-frame'));
  const hasCycles = connected && bridgeCapabilities.has('cycles');
  write('bridgeHasCycles', hasCycles);
  write('canRenderCycles', hasCycles && isBridgeProjectActive());
  write('bridgeCyclesLabel', hasCycles ? bridgeCyclesLabel || 'Blender Cycles' : 'Blender Cycles');
  write('photoCanPhotoreal', photoCap.canPhotoreal);
  write('photoAiState', photoCap.state);
  write('photoBackendLabel', photoCap.backendLabel);
  write('photoCapabilityReason', photoCap.reason);
  if (read('photoOpen', false)) {
    syncPhotoStageLayout();
  }
  syncCreateMediaCapability();
}

function localIsoDate() {
  const d = new Date();
  return (
    d.getFullYear() +
    '-' +
    String(d.getMonth() + 1).padStart(2, '0') +
    '-' +
    String(d.getDate()).padStart(2, '0')
  );
}

function localTzOffsetHours() {
  const h = -new Date().getTimezoneOffset() / 60;
  return h === 0 ? 0 : h;
}

function applySolarMeta(solar, preserveUserTime) {
  if (!solar || typeof solar !== 'object' || typeof solar.latitude !== 'number') {
    return;
  }
  const lat = solar.latitude;
  const lon = typeof solar.longitude === 'number' ? solar.longitude : 0;
  const fallbackTz =
    typeof solar.tzOffsetHours === 'number' && Number.isFinite(solar.tzOffsetHours)
      ? solar.tzOffsetHours
      : typeof solar.tz === 'number' && Number.isFinite(solar.tz)
        ? solar.tz
        : localTzOffsetHours();
  const tz = preserveUserTime ? Number(read('solarTz', fallbackTz)) : fallbackTz;
  const north = typeof solar.northYawDeg === 'number' ? solar.northYawDeg : (typeof solar.northYaw === 'number' ? solar.northYaw : 0);
  const fallbackDate =
    typeof solar.date === 'string' && solar.date.trim() ? solar.date.trim() : localIsoDate();
  const curDate = preserveUserTime ? String(read('solarDate', '') || '').trim() : '';
  const dateStr = curDate || fallbackDate;
  const fallbackTod =
    typeof solar.timeOfDay === 'number' && Number.isFinite(solar.timeOfDay)
      ? solar.timeOfDay
      : DEFAULT_TIME_OF_DAY;
  const tod = preserveUserTime ? Number(read('timeOfDay', fallbackTod)) : fallbackTod;
  const sun = computeSunHours(lat, lon, tz, dateStr);
  write('hasSolar', true);
  write('solarLatitude', lat);
  write('solarLongitude', lon);
  write('solarTz', tz);
  write('northYaw', north);
  write('solarDate', dateStr);
  const prevExpr = preserveUserTime ? String(read('timeOfDayExpr', '') || '').trim() : '';
  write('timeOfDay', tod);
  write('timeOfDayExpr', prevExpr || String(tod));
  write('timeOfDayLabel', formatHour(tod));
  write('sunriseHour', sun.sunrise);
  write('sunsetHour', sun.sunset);
  write('sunriseLabel', sun.sunriseLabel);
  write('sunsetLabel', sun.sunsetLabel);
  const tzSign = tz >= 0 ? '+' : '';
  write(
    'solarSummaryText',
    lat.toFixed(3) + ', ' + lon.toFixed(3) + ' · UTC' + tzSign + tz + ' · North ' + north.toFixed(1) + ' deg',
  );
}

function frameFocalLengthToVfovDeg(mm) {
  const n = Number(mm);
  if (!Number.isFinite(n) || n <= 0) return 30;
  return Math.max(12, Math.min(100, Math.round((2 * Math.atan(12 / n) * 180) / Math.PI)));
}

function frameParseAngleDeg(tok) {
  const s = String(tok || '').trim().toLowerCase();
  if (!s || s === 'auto') return null;
  if (s.endsWith('rad')) {
    const v = Number(s.slice(0, -3));
    return Number.isFinite(v) ? (v * 180) / Math.PI : null;
  }
  const v = Number(s.endsWith('deg') ? s.slice(0, -3) : s);
  return Number.isFinite(v) ? v : null;
}

function frameParseOrbit(raw) {
  const parts = String(raw || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length < 2) return null;
  const thetaDeg = frameParseAngleDeg(parts[0]);
  const phiDeg = frameParseAngleDeg(parts[1]);
  if (thetaDeg === null || phiDeg === null) return null;
  return {thetaDeg, phiDeg, radiusStr: parts[2] || 'auto'};
}

function frameIsLevelOrbit(raw) {
  const p = frameParseOrbit(raw);
  return p !== null && Math.abs(p.phiDeg - 90) <= 0.75;
}

function frameLevelOrbit(raw) {
  const p = frameParseOrbit(raw);
  const theta = p ? p.thetaDeg : 0;
  const radius = p ? p.radiusStr : 'auto';
  return theta.toFixed(2) + 'deg 90deg ' + radius;
}

function frameParseMeters(tok) {
  const s = String(tok || '').trim().toLowerCase();
  if (!s || s === 'auto' || s.endsWith('%') || s.endsWith('cm') || s.endsWith('mm')) return null;
  const num = s.endsWith('m') ? s.slice(0, -1) : s;
  if (!num) return null;
  const v = Number(num);
  return Number.isFinite(v) ? v : null;
}

function frameParseTargetMeters(raw) {
  const parts = String(raw || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length < 3) return null;
  const x = frameParseMeters(parts[0]);
  const y = frameParseMeters(parts[1]);
  const z = frameParseMeters(parts[2]);
  if (x === null || y === null || z === null) return null;
  return {x, y, z};
}

function frameTiltToLensShift(pitchDeg, fovDeg, existingShift) {
  const maxShift = 0.35;
  const rawS0 = Number(existingShift);
  const s0 = Number.isFinite(rawS0) ? Math.max(-maxShift, Math.min(maxShift, rawS0)) : 0;
  const rawPitch = Number(pitchDeg);
  if (!Number.isFinite(rawPitch)) return {shift: s0 === 0 ? 0 : s0, absorbedDeltaDeg: 0};
  const pitch = Math.max(-85, Math.min(85, rawPitch));
  if (Math.abs(pitch) <= 0.75) return {shift: s0 === 0 ? 0 : s0, absorbedDeltaDeg: 0};
  const rawFov = Number(fovDeg);
  const fov = Number.isFinite(rawFov) && rawFov > 0 ? Math.max(12, Math.min(110, rawFov)) : 30;
  const denom = 2 * Math.tan((fov * Math.PI) / 360);
  const basePitchRad = Math.atan(s0 * denom);
  const totalPitchDeg = Math.max(-85, Math.min(85, pitch + (basePitchRad * 180) / Math.PI));
  const rawShift = Math.tan((totalPitchDeg * Math.PI) / 180) / denom;
  let shift = Math.max(-maxShift, Math.min(maxShift, rawShift));
  if (Math.abs(shift) <= 1e-4) shift = 0;
  shift = Number(shift.toFixed(4));
  if (shift === 0) shift = 0;
  const newPitchRad = Math.atan(shift * denom);
  const absorbedDeltaDeg = ((newPitchRad - basePitchRad) * 180) / Math.PI;
  return {shift, absorbedDeltaDeg};
}

function syncWebLensShiftAttr(tl, shift) {
  if (!tl) return;
  const s = Number.isFinite(Number(shift)) ? Number(shift) : 0;
  if (Math.abs(s) > 1e-4) tl.setAttribute('camera-lens-shift', s.toFixed(4));
  else tl.removeAttribute('camera-lens-shift');
}

function readLiveVfovDeg(tl, isWalk) {
  try {
    const raw = tl && typeof tl.getFieldOfView === 'function' ? Number(tl.getFieldOfView()) : NaN;
    if (Number.isFinite(raw) && raw >= 12 && raw <= 110) return raw;
  } catch {
    // Fall back to stored FOV state.
  }
  if (isWalk) {
    const wf = Number(read('walkFov', 70));
    return Number.isFinite(wf) && wf >= 12 && wf <= 110 ? wf : 70;
  }
  const f = frameParseAngleDeg(String(read('fieldOfView', '')));
  return f !== null && f >= 12 && f <= 110 ? f : 30;
}

function frameTargetMeters(x, y, z) {
  const fx = Number.isFinite(Number(x)) ? Number(x) : 0;
  const fy = Number.isFinite(Number(y)) ? Number(y) : 0;
  const fz = Number.isFinite(Number(z)) ? Number(z) : 0;
  return fx.toFixed(4) + 'm ' + fy.toFixed(4) + 'm ' + fz.toFixed(4) + 'm';
}

function frameSquareUpOrbit(nx, nz, radiusStr) {
  if (!Number.isFinite(nx) || !Number.isFinite(nz)) return null;
  if (Math.hypot(nx, nz) < 0.15) return null;
  const thetaDeg = (Math.atan2(nx, nz) * 180) / Math.PI;
  return thetaDeg.toFixed(2) + 'deg 90deg ' + (radiusStr || 'auto');
}

function emitCameraAction(payload) {
  cameraActionRev += 1;
  const body = JSON.stringify(Object.assign({rev: cameraActionRev}, payload || {}));
  write('cameraAction', body);
  const tl = viewportElement();
  if (tl) tl.setAttribute('data-camera-action', body);
}

function bookmarkStorageKey() {
  const id = String(loadedDemoId || read('modelFile', '') || read('title', '') || 'default').trim();
  return 'bookmarks.' + id.slice(0, 80);
}

function mergeBookmarkNameList(sceneList, savedList) {
  const out = [];
  const seen = new Set();
  for (const r of Array.isArray(sceneList) ? sceneList : []) {
    const s = String(r || '').trim();
    const k = s.toLowerCase();
    if (s && !seen.has(k)) {
      seen.add(k);
      out.push(s);
    }
  }
  for (const item of Array.isArray(savedList) ? savedList : []) {
    const s = item && typeof item.name === 'string' ? item.name.trim() : '';
    const k = s.toLowerCase();
    if (s && !seen.has(k)) {
      seen.add(k);
      out.push(s);
    }
  }
  return out;
}

function loadLocalSavedBookmarks() {
  try {
    const raw = loadPref(bookmarkStorageKey(), '');
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((b) => b && typeof b.name === 'string' && b.name.trim()) : [];
  } catch {
    return [];
  }
}

function syncBookmarkState(sceneList, savedList) {
  sceneBookmarkNames = Array.isArray(sceneList) ? sceneList.slice() : [];
  savedBookmarks = Array.isArray(savedList) ? savedList.slice() : [];
  const merged = mergeBookmarkNameList(sceneBookmarkNames, savedBookmarks);
  write('hasBookmarks', merged.length > 0);
  write('bookmarkNames', merged);
  write('savedBookmarkCount', savedBookmarks.length);
}

const AUTO_FRAME_SYSTEM_PROMPT = [
  'You are an architectural photographer adjusting ONLY the virtual camera of a live 3D scene.',
  'Never ask to edit, add, remove, or move 3D geometry.',
  "Compose for the attached screenshot's exact aspect ratio (4:3 landscape or 3:4 portrait).",
  'Apply these 6 framing rules:',
  '1. Vertical lines: keep walls vertical (orbit phi=90deg, walkthrough pitchDeg=0) unless framing an elevated exterior overview.',
  '2. Clear foreground: step around, widen, or slightly reposition so pendants, columns, doorframes, or trunks do not block the focal subject.',
  '3. Clean symmetry or two-point angle: either square up cleanly to a centered opening/wall or hold a confident 25-40deg two-point corner composition.',
  '4. Natural focal length: pick vertical fovDeg (36x24mm full-frame) between 24 and 72 (typically 38-67 for interiors, 27-53 for exteriors).',
  '5. Balanced headroom & ground: leave breathing room above roof/ceiling and grounded floor below; do not clip the hero subject.',
  '6. Minimal displacement: refine the current vantage rather than jumping to the opposite side unless completely blocked.',
  'Reply with ONLY one JSON object (no markdown prose):',
  '{"done":boolean,"navigation":"orbit"|"walkthrough","orbit":"thetaDeg phiDeg radiusM","target":"xM yM zM","eyePosition":[x,y,z],"yawDeg":number,"pitchDeg":number,"eyeHeight":number,"fovDeg":number,"critique":"short 1-line note"}',
  'Omit unused pose fields. Set done=true once framing satisfies all 6 rules.',
].join('\n');

function sanitizeCameraRelay(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  const navRaw = typeof raw.navigation === 'string' ? raw.navigation.trim().toLowerCase() : '';
  if (navRaw === 'orbit' || navRaw === 'walkthrough' || navRaw === 'fly') out.navigation = navRaw;
  if (typeof raw.orbit === 'string' && raw.orbit.trim()) {
    const p = frameParseOrbit(raw.orbit.trim().slice(0, 120));
    if (p) {
      const phi = Math.max(1, Math.min(179, p.phiDeg));
      let r = p.radiusStr;
      if (r.endsWith('m')) {
        const rv = Number(r.slice(0, -1));
        if (!Number.isFinite(rv)) r = '';
        else r = Math.max(0.1, Math.min(5000, rv)).toFixed(3) + 'm';
      }
      if (r) out.orbit = p.thetaDeg.toFixed(2) + 'deg ' + phi.toFixed(2) + 'deg ' + r;
    }
  }
  if (typeof raw.target === 'string' && raw.target.trim()) {
    const parts = raw.target.trim().split(/\s+/).filter(Boolean);
    if (parts.length >= 3) {
      const nums = parts.slice(0, 3).map((t) => Number(t.replace(/m$/i, '')));
      if (nums.every((n) => Number.isFinite(n))) {
        out.target = frameTargetMeters(nums[0], nums[1], nums[2]);
      }
    }
  }
  const isFiniteScalar = (v) => v !== null && v !== undefined && v !== '' && typeof v !== 'boolean' && Number.isFinite(Number(v));
  if (
    Array.isArray(raw.eyePosition) &&
    raw.eyePosition.length >= 3 &&
    raw.eyePosition.slice(0, 3).every(isFiniteScalar)
  ) {
    out.eyePosition = raw.eyePosition.slice(0, 3).map((n) => Number(Number(n).toFixed(4)));
  }
  if (isFiniteScalar(raw.yawDeg)) {
    out.yawDeg = Number(Number(raw.yawDeg).toFixed(3));
  }
  if (isFiniteScalar(raw.pitchDeg)) {
    out.pitchDeg = Math.max(-85, Math.min(85, Number(Number(raw.pitchDeg).toFixed(3))));
  }
  if (isFiniteScalar(raw.eyeHeight)) {
    out.eyeHeight = Math.max(0.4, Math.min(4.0, Number(Number(raw.eyeHeight).toFixed(3))));
  }
  if (isFiniteScalar(raw.fovDeg)) {
    out.fovDeg = Math.max(18, Math.min(100, Number(Number(raw.fovDeg).toFixed(2))));
  }
  if (typeof raw.jump === 'boolean') out.jump = raw.jump;
  return out;
}

function parseAutoFrameJson(raw) {
  let obj = raw;
  if (typeof raw === 'string') {
    let s = raw.trim();
    const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(s);
    if (fenced) s = fenced[1].trim();
    const first = s.indexOf('{');
    const last = s.lastIndexOf('}');
    if (first >= 0 && last > first) s = s.slice(first, last + 1);
    try {
      obj = JSON.parse(s);
    } catch {
      throw new Error('Auto-frame model returned invalid JSON');
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new Error('Auto-frame response must be a JSON object');
  }
  const out = sanitizeCameraRelay(obj);
  out.done = obj.done === true;
  out.critique = String(obj.critique || '').replace(/\s+/g, ' ').trim().slice(0, 160);
  if (!out.done && !out.orbit && !out.target && !out.eyePosition && out.fovDeg === undefined) {
    throw new Error('Auto-frame response contained no camera adjustment');
  }
  return out;
}

function exitWalkthroughIfEnteringOrbit(tl, nextNav) {
  if (!tl || nextNav !== 'orbit') return;
  const wt = tl.walkthroughController;
  const curMode =
    typeof tl.getNavigationMode === 'function'
      ? tl.getNavigationMode()
      : wt && typeof wt.getMode === 'function'
        ? wt.getMode()
        : '';
  if (curMode && curMode !== 'orbit') {
    if (typeof tl.setNavigationMode === 'function') tl.setNavigationMode('orbit');
    else if (wt && typeof wt.setNavigationMode === 'function') wt.setNavigationMode('orbit');
  }
  tl.removeAttribute('navigation');
}

function captureWalkthroughPose(tl, fallbackEyeHeight) {
  const eh = Number.isFinite(Number(fallbackEyeHeight)) ? Number(fallbackEyeHeight) : 1.65;
  try {
    const wt = tl && tl.walkthroughController;
    const pose = wt && typeof wt.getPose === 'function' ? wt.getPose() : null;
    if (pose && Array.isArray(pose.position) && pose.position.length >= 3) {
      const pEh = Number.isFinite(pose.eyeHeight) ? Number(pose.eyeHeight) : eh;
      const out = {
        eyeHeight: pEh,
        eyePosition: [
          Number(pose.position[0]),
          Number(pose.position[1]) + pEh,
          Number(pose.position[2]),
        ],
      };
      if (Number.isFinite(pose.yawDeg)) out.yawDeg = Number(pose.yawDeg);
      if (Number.isFinite(pose.pitchDeg)) out.pitchDeg = Number(pose.pitchDeg);
      return out;
    }
  } catch {
    // Ignore if walkthrough controller is not loaded.
  }
  return null;
}

function applyCameraRelayPayload(raw) {
  const cam = sanitizeCameraRelay(raw);
  if (Object.keys(cam).length === 0) return;
  const nav = cam.navigation || String(read('navigation', 'orbit'));
  const tl = viewportElement();
  if (tl) {
    tl.removeAttribute('data-bookmark-name');
    if (cam.navigation === 'orbit') {
      exitWalkthroughIfEnteringOrbit(tl, 'orbit');
    } else if (cam.navigation === 'walkthrough' || cam.navigation === 'fly') {
      tl.setAttribute('navigation', cam.navigation);
    }
    if (cam.fovDeg !== undefined) tl.setAttribute('max-field-of-view', '100deg');
  }
  const resetsShift = Boolean(
    cam.orbit || cam.target || cam.eyePosition || cam.pitchDeg !== undefined || cam.navigation,
  );
  batch(() => {
    write('viewerBookmarkName', '');
    if (resetsShift) write('cameraLensShift', 0);
    if (cam.navigation) write('navigation', cam.navigation);
    if (cam.orbit) {
      write('pinnedCameraOrbit', cam.orbit);
      write('lastCameraOrbit', cam.orbit);
      write('frameIsLevel', frameIsLevelOrbit(cam.orbit));
    }
    if (cam.target) {
      write('pinnedCameraTarget', cam.target);
      lastCameraTarget = cam.target;
    }
    if (cam.pitchDeg !== undefined) lastWalkPitchDeg = cam.pitchDeg;
    else if (resetsShift) lastWalkPitchDeg = NaN;
    if (cam.fovDeg !== undefined) {
      write('maxFieldOfView', '100deg');
      if (nav === 'walkthrough' || nav === 'fly') write('walkFov', Math.round(cam.fovDeg));
      else write('fieldOfView', cam.fovDeg + 'deg');
      let bestMm = 0;
      for (const [mm, vfov] of [[18, 67], [24, 53], [35, 38], [50, 27]]) {
        if (Math.abs(vfov - cam.fovDeg) <= 2.0) bestMm = mm;
      }
      write('frameLensMm', bestMm);
    }
    if (cam.eyeHeight !== undefined) write('frameEyeHeight', cam.eyeHeight);
  });
  if (resetsShift) syncWebLensShiftAttr(tl, 0);
  if (tl && cam.fovDeg !== undefined && nav !== 'walkthrough' && nav !== 'fly') {
    tl.setAttribute('field-of-view', cam.fovDeg + 'deg');
  }
  if (cam.orbit || cam.target || cam.eyePosition || cam.eyeHeight !== undefined || cam.jump !== undefined) {
    emitCameraAction({
      orbit: cam.orbit,
      target: cam.target,
      eyePosition: cam.eyePosition,
      yawDeg: cam.yawDeg,
      pitchDeg: cam.pitchDeg,
      eyeHeight: cam.eyeHeight,
      jump: cam.jump !== false,
    });
  }
}

async function cropBlobToAspect(blob, targetAspect, maxEdge) {
  if (
    !blob ||
    !(targetAspect > 0) ||
    typeof document === 'undefined' ||
    typeof document.createElement !== 'function'
  ) {
    return blob;
  }
  const img = await loadBlobAsImage(blob);
  const sw = Math.max(1, img.naturalWidth || img.width || 1);
  const sh = Math.max(1, img.naturalHeight || img.height || 1);
  const srcAspect = sw / sh;
  if (Math.abs(srcAspect - targetAspect) < 0.005) return blob;
  let cw = sw;
  let ch = sh;
  if (srcAspect > targetAspect) cw = Math.max(1, Math.min(sw, Math.round(sh * targetAspect)));
  else ch = Math.max(1, Math.min(sh, Math.round(sw / targetAspect)));
  if (cw > 2 && cw % 2 === 1) cw -= 1;
  if (ch > 2 && ch % 2 === 1) ch -= 1;
  const sx = Math.max(0, Math.floor((sw - cw) / 2));
  const sy = Math.max(0, Math.floor((sh - ch) / 2));
  let dw = cw;
  let dh = ch;
  if (maxEdge > 0 && Math.max(dw, dh) > maxEdge) {
    const k = maxEdge / Math.max(dw, dh);
    dw = Math.max(2, Math.round((dw * k) / 2) * 2);
    dh = Math.max(2, Math.round((dh * k) / 2) * 2);
  }
  const canvas = document.createElement('canvas');
  canvas.width = dw;
  canvas.height = dh;
  const ctx = canvas.getContext('2d');
  if (!ctx) return blob;
  ctx.drawImage(img, sx, sy, cw, ch, 0, 0, dw, dh);
  const out = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  return out || blob;
}

async function captureViewerBlob(tl, blobOpts) {
  // Prefer synchronous toDataURL so <three-live> calls beginCapture -> readback
  // -> restore within one JS tick (preventing the browser compositor from
  // painting the temporary resized capture canvas while async toBlob encodes).
  if (typeof tl.toDataURL === 'function') {
    try {
      const dataUrl = tl.toDataURL(blobOpts);
      if (typeof dataUrl === 'string' && dataUrl.startsWith('data:') && dataUrl.length > 20) {
        return base64ToBlob(dataUrl, (blobOpts && blobOpts.mimeType) || 'image/png');
      }
    } catch {
      // Fall back to async toBlob if synchronous readback throws.
    }
  }
  if (typeof tl.toBlob === 'function') {
    return await tl.toBlob(blobOpts);
  }
  const canvas = tl.shadowRoot ? tl.shadowRoot.querySelector('canvas') : tl.querySelector('canvas');
  if (canvas && typeof canvas.toBlob === 'function') {
    return await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  }
  return null;
}

async function captureSilentViewportSnapshot(maxDimension, orientation) {
  const tl = viewportElement();
  if (!tl) throw new Error('3D viewport is not ready');
  if (typeof requestAnimationFrame === 'function') {
    await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
  }
  const cap = Number(maxDimension) || 768;
  const vw =
    typeof window !== 'undefined' && Number(window.innerWidth) > 0 ? Number(window.innerWidth) : 1280;
  const vh =
    typeof window !== 'undefined' && Number(window.innerHeight) > 0 ? Number(window.innerHeight) : 800;
  const hasOrient = orientation === 'portrait' || orientation === 'landscape';
  const targetAspect = orientation === 'portrait' ? 3 / 4 : 4 / 3;
  const cropAfter = hasOrient && vw / vh < targetAspect - 0.01;
  const blobOpts =
    hasOrient && !cropAfter
      ? {
          mimeType: 'image/png',
          width: orientation === 'portrait' ? Math.round((cap * 3) / 4) : cap,
          height: orientation === 'portrait' ? cap : Math.round((cap * 3) / 4),
          maxDimension: cap,
        }
      : {mimeType: 'image/png', scale: 1, maxDimension: cropAfter ? Math.max(cap, 2048) : cap};
  let blob = await captureViewerBlob(tl, blobOpts);
  if (blob && cropAfter) {
    blob = await cropBlobToAspect(blob, targetAspect, cap);
  }
  if (!blob) throw new Error('Viewer returned empty frame');
  const b64 = await blobToMaxEdgeBase64(blob, maxDimension || 768);
  const img = await loadBlobAsImage(blob);
  const cues = harvestVisibleSceneCues(tl);
  return {
    imageBase64: b64,
    mimeType: 'image/png',
    width: img.naturalWidth || img.width || 0,
    height: img.naturalHeight || img.height || 0,
    fovDeg: cues.fovDeg || 30,
  };
}

async function handleBridgeCaptureRequest(base, requestId, maxDimension) {
  const url = apiUrl(base, '/context/capture-result/' + encodeURIComponent(requestId));
  try {
    const snap = await captureSilentViewportSnapshot(maxDimension);
    await fetch(url, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(snap),
    });
  } catch (err) {
    try {
      await fetch(url, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({error: (err && err.message) || String(err)}),
      });
    } catch {
      // Ignore postback failure.
    }
  }
}

async function fetchAutoFrameSceneSummary() {
  if (isBridgeProjectActive()) {
    try {
      const base = normalizeBaseUrl(read('bridgeUrl', ''));
      const res = await fetch(apiUrl(base, '/project/scene-summary'));
      if (res.ok) {
        const data = await res.json();
        if (data && data.ok) return {bounds: data.bounds || null, items: data.items || []};
      }
    } catch {
      // Fall back to lightweight client summary below.
    }
  }
  const tl = viewportElement();
  const names = tl ? harvestVisibleSceneCues(tl).names : [];
  const layers = Array.isArray(read('layerNames', [])) ? read('layerNames', []) : [];
  return {bounds: null, items: (names.length ? names : layers).slice(0, 64).map((name) => ({name}))};
}

async function callDirectVisionAutoFrame(cfg, imageBase64, mimeType, userText, signal) {
  if (!isAllowedDirectEndpoint(cfg.endpoint)) {
    throw new Error('Endpoint must be https:// or http://localhost');
  }
  if (cfg.provider === 'anthropic') {
    const headers = {
      'Content-Type': 'application/json',
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    };
    if (cfg.apiKey) headers['x-api-key'] = cfg.apiKey;
    const res = await fetch(cfg.endpoint, {
      method: 'POST',
      headers,
      signal,
      body: JSON.stringify({
        model: cfg.model || 'claude-sonnet-4-20250514',
        max_tokens: 512,
        system: AUTO_FRAME_SYSTEM_PROMPT,
        messages: [
          {
            role: 'user',
            content: [
              {type: 'image', source: {type: 'base64', media_type: mimeType, data: imageBase64}},
              {type: 'text', text: userText},
            ],
          },
        ],
      }),
    });
    const text = await res.text();
    if (!res.ok) throw new Error('Anthropic HTTP ' + res.status + ': ' + text.slice(0, 200));
    const parsed = JSON.parse(text);
    const out = (Array.isArray(parsed.content) ? parsed.content : [])
      .filter((b) => b && b.type === 'text')
      .map((b) => b.text)
      .join('');
    return parseAutoFrameJson(out);
  }
  const headers = {'Content-Type': 'application/json'};
  if (cfg.apiKey) headers.Authorization = 'Bearer ' + cfg.apiKey;
  const body = {
    temperature: 0.2,
    stream: false,
    messages: [
      {role: 'system', content: AUTO_FRAME_SYSTEM_PROMPT},
      {
        role: 'user',
        content: [
          {type: 'text', text: userText},
          {type: 'image_url', image_url: {url: 'data:' + mimeType + ';base64,' + imageBase64}},
        ],
      },
    ],
  };
  if (cfg.model) body.model = cfg.model;
  const res = await fetch(cfg.endpoint, {
    method: 'POST',
    headers,
    signal,
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(cfg.label + ' HTTP ' + res.status + ': ' + text.slice(0, 200));
  const parsed = JSON.parse(text);
  const content =
    parsed && parsed.choices && parsed.choices[0] && parsed.choices[0].message
      ? parsed.choices[0].message.content
      : '';
  return parseAutoFrameJson(String(content || ''));
}

function captureLiveCamera() {
  const tl = document.querySelector('three-live');
  if (!tl) return {orbit: '', target: ''};
  let orbit = '';
  let target = '';
  try {
    if (typeof tl.getCameraOrbit === 'function') {
      const o = tl.getCameraOrbit();
      if (o && Number.isFinite(o.radius) && o.radius > 0.001) {
        orbit = o.theta.toFixed(4) + 'rad ' + o.phi.toFixed(4) + 'rad ' + o.radius.toFixed(4) + 'm';
      }
    }
    if (typeof tl.getCameraTarget === 'function') {
      const t = tl.getCameraTarget();
      if (t && Number.isFinite(t.x) && Number.isFinite(t.y) && Number.isFinite(t.z)) {
        target = t.x.toFixed(4) + 'm ' + t.y.toFixed(4) + 'm ' + t.z.toFixed(4) + 'm';
      }
    }
  } catch {
    // Ignore if viewer not ready.
  }
  return {orbit, target};
}

function formatVersionDisplayLabel(label, summary) {
  const base = String(label || '').trim();
  const cleanSummary = String(summary || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleanSummary || cleanSummary === base) return base;
  return base ? base + ' · ' + cleanSummary : cleanSummary;
}

function buildHistoryState(versions, activeVersionId) {
  const list = Array.isArray(versions) ? versions : [];
  const items = [];
  let activeLabel = '';
  for (let i = list.length - 1; i >= 0; i--) {
    const v = list[i];
    const id = String((v && v.id) || '');
    const label = String((v && v.label) || id);
    const summary = String((v && v.summary) || '');
    const displayLabel = formatVersionDisplayLabel(label, summary);
    const active = Boolean(v && v.active);
    if (active && !activeLabel) activeLabel = displayLabel;
    items.push({id, label, summary, displayLabel, active});
  }
  if (!activeLabel && activeVersionId) {
    const hit = items.find((item) => item.id === activeVersionId);
    activeLabel = hit ? hit.displayLabel : String(activeVersionId);
  }
  if (!activeLabel && items.length > 0) activeLabel = items[0].displayLabel;
  return {historyItems: items, activeVersionLabel: activeLabel};
}

function applyProject(project, base, preserveView, navOpts) {
  if (!project || typeof project !== 'object') return;
  const files = (Array.isArray(project.files) ? project.files : []).map((f) => ({
    path: f.path,
    name: f.name,
    kind: f.kind,
    bytes: f.bytes || 0,
    sizeLabel: formatBytes(f.bytes || 0),
    url: apiUrl(base, f.url),
  }));
  const exportsList = (Array.isArray(project.exports) ? project.exports : []).map((ex) => ({
    id: ex.id,
    label: ex.label,
    filename: ex.filename,
    sizeLabel: formatBytes(ex.bytes || 0),
    url: apiUrl(base, ex.url),
  }));
  const versions = (Array.isArray(project.versions) ? project.versions : []).map((v, idx, arr) => ({
    id: v.id,
    label: v.label || v.id,
    parentId: v.parentId !== undefined ? (v.parentId || null) : (idx > 0 ? arr[idx - 1].id : null),
    summary: v.summary || '',
    glbUrl: v.glbUrl ? apiUrl(base, v.glbUrl) : '',
    active: Boolean(v.active),
  }));
  const resolvedGlb = project.glbUrl ? apiUrl(base, project.glbUrl) : '';
  const prevModelUrl = String(read('modelUrl', ''));
  const projCam = project.camera && typeof project.camera === 'object' ? project.camera : null;
  const projViewer = project.viewer && typeof project.viewer === 'object' ? project.viewer : null;
  const projFovBounds = resolveDefaultFovBounds(projCam, projViewer);
  lastViewerConfig = projViewer;
  if (!preserveView) {
    activeExplicitConfig = {
      ...(project.title ? {title: project.title} : {}),
      ...(project.subtitle ? {subtitle: project.subtitle} : {}),
      ...(projCam ? {camera: projCam} : {}),
      ...(projViewer ? {viewer: projViewer} : {}),
    };
    activeExplicitTitle = Boolean(project.title);
    activeExplicitSubtitle = Boolean(project.subtitle);
    activeSceneThreeLiveApplied = false;
    userTouchedMood = false;
    write('viewMood', '');
    write('timeOfDayExpr', '');
    resetViewState(false);
  }
  loadedDemoId = '';
  loadedDemoSource = '';
  activeModelConfigUrl = '';

  // Apply base viewer & initial camera attributes before updating modelUrl so
  // <three-live> frames on the very first load; defer heavy shadow/AO/bloom
  // passes until `load` (or the safety timeout) so procedural texture hydration
  // doesn't re-run full shadow/post-processing frames on every micro-batch.
  // If the same GLB is already loaded, apply heavy attrs immediately since no
  // new `load` event will fire.
  const tl = viewportElement();
  const alreadyLoaded = Boolean(
    resolvedGlb &&
      prevModelUrl === resolvedGlb &&
      (isViewportLoaded(tl) ||
        (!read('isLoadingModel', false) && tl && typeof tl.getLoadedModel === 'function' && tl.getLoadedModel())),
  );
  applyViewerAttrs(projViewer, tl, alreadyLoaded);
  if (!preserveView && (projCam || projFovBounds.minFov || projFovBounds.maxFov)) {
    applyCameraAttrs({
      ...(projCam || {}),
      minFieldOfView: projFovBounds.minFov,
      maxFieldOfView: projFovBounds.maxFov,
    });
  }

  batch(() => {
    const primaryExport = exportsList.find((ex) => ex.id === 'primary') || null;
    const extraExports = exportsList.filter((ex) => ex.id !== 'primary');
    write('title', project.title || 'Three-Live Studio');
    write('subtitle', project.subtitle || '');
    write('reopenBridgeTitle', project.title || 'Bridge Project');
    write('activeDemoId', '');
    write('entryFile', project.entryFile || '');
    write('modelFile', project.modelFile || '');
    write('modelBytesLabel', formatBytes(project.modelBytes || 0));
    write('compileMsLabel', '');
    scriptCompileStartedAt = 0;
    if (typeof project.meshCount === 'number' && project.meshCount > 0) {
      write('meshCount', project.meshCount);
    }
    if (typeof project.triCount === 'number' && project.triCount > 0) {
      write('triCount', project.triCount);
    }
    const sourceFiles = files.filter((f) => f.kind === 'source');
    const entryStr = String(project.entryFile || '');
    const nonPatchSources = sourceFiles.filter(
      (f) => String(f.path || '').replace(/\\/g, '/') !== 'src/patches.js',
    );
    const canShareBridge = Boolean(
      entryStr && /\.m?js$/i.test(entryStr) && nonPatchSources.length <= 1,
    );
    write('files', files);
    write('refFiles', files.filter((f) => f.kind === 'reference'));
    write('sourceFiles', sourceFiles);
    write('exportsList', exportsList);
    write('extraExportsList', extraExports);
    write('primaryGlbExportUrl', primaryExport ? primaryExport.url : '');
    write('primaryGlbSizeLabel', primaryExport ? primaryExport.sizeLabel : formatBytes(project.modelBytes || 0));
    write('canShareLink', canShareBridge);
    const activeVersionId = project.activeVersionId || '';
    const historyState = buildHistoryState(versions, activeVersionId);
    write('versions', versions);
    write('historyItems', historyState.historyItems);
    write('activeVersionId', activeVersionId);
    write('activeVersionLabel', historyState.activeVersionLabel);
    write('historyOpen', false);
    write('canUndo', Boolean(resolveUndoTargetId(versions)) || localPatchUndoDepth > 0);
    if (project.checks && typeof project.checks === 'object') {
      write('hasChecks', true);
      write('checksOk', Boolean(project.checks.ok));
      write('checksSummary', String(project.checks.summary || ''));
      write('checksItems', Array.isArray(project.checks.items) ? project.checks.items : []);
    } else if (!preserveView) {
      write('hasChecks', false);
      write('checksSummary', '');
      write('checksItems', []);
    }
    if (project.hasSolar && project.solar) {
      applySolarMeta(project.solar, preserveView);
    } else if (!preserveView && !resolvedGlb) {
      write('hasSolar', false);
    }
    const projSavedBms = Array.isArray(project.savedBookmarks) ? project.savedBookmarks : null;
    if (Array.isArray(project.bookmarkNames) && project.bookmarkNames.length > 0) {
      syncBookmarkState(project.bookmarkNames, projSavedBms || savedBookmarks);
    } else if (projSavedBms && projSavedBms.length > 0) {
      syncBookmarkState([], projSavedBms);
    } else if (!preserveView) {
      syncBookmarkState([], []);
    }
    if (Array.isArray(project.layerNames) && project.layerNames.length > 0) {
      const hidden = preserveView && Array.isArray(read('hiddenLayerList', []))
        ? read('hiddenLayerList', []).filter((l) => project.layerNames.includes(l))
        : [];
      const solo = preserveView && project.layerNames.includes(String(read('soloLayer', '')))
        ? String(read('soloLayer', ''))
        : '';
      const filter = preserveView ? String(read('layerFilter', '')) : '';
      write('explicitLayersFromBridge', true);
      applyLayerState(project.layerNames, hidden, solo, filter);
    } else if (!preserveView) {
      write('explicitLayersFromBridge', false);
      applyLayerState([], [], '', '');
    }
    if (!preserveView) {
      const bt = (projCam && projCam.target) || '';
      sceneDefaultTarget = bt;
      lastCameraTarget = bt;
      lastWalkPitchDeg = NaN;
      write('defaultCameraOrbit', (projCam && projCam.orbit) || '');
      write('defaultCameraTarget', (projCam && projCam.target) || '');
      write('defaultMinFieldOfView', projFovBounds.minFov);
      write('defaultMaxFieldOfView', projFovBounds.maxFov);
      write('defaultFieldOfView', (projCam && projCam.fieldOfView) || '');
      write('minFieldOfView', projFovBounds.minFov);
      write('maxFieldOfView', projFovBounds.maxFov);
      write('fieldOfView', (projCam && projCam.fieldOfView) || '');
      write('minCameraOrbit', (projCam && projCam.minOrbit) || '');
      write('maxCameraOrbit', (projCam && projCam.maxOrbit) || '');
      if (projCam && projCam.orbit) write('pinnedCameraOrbit', projCam.orbit);
      if (projCam && projCam.target) write('pinnedCameraTarget', projCam.target);
    }
    if (resolvedGlb) {
      if (preserveView && prevModelUrl && prevModelUrl !== resolvedGlb) {
        const cam = captureLiveCamera();
        if (cam.orbit) write('pinnedCameraOrbit', cam.orbit);
        if (cam.target) write('pinnedCameraTarget', cam.target);
      }
      if (prevModelUrl !== resolvedGlb) {
        cancelSafetyReveal();
        localPatchUndoDepth = 0;
        localOverrideSession = false;
        activeDirectSource = '';
        queuedReplayPatches = Array.isArray(project.pendingPatches) ? project.pendingPatches.slice() : [];
        write('isLoadingModel', true);
        write('loadingLabel', (preserveView ? 'Updating ' : 'Loading ') + (project.title || 'model') + '...');
      }
      activeBridgePendingPatches = Array.isArray(project.pendingPatches)
        ? project.pendingPatches.map((p) => JSON.stringify(p))
        : [];
      write('inlineCode', '');
      write('modelUrl', resolvedGlb);
      write('hasModel', true);
    } else if (!read('inlineCode', '')) {
      cancelSafetyReveal();
      write('isLoadingModel', false);
      write('hasModel', false);
    }
  });
  updateBackendStatus();
  const nOpts = navOpts && typeof navOpts === 'object' ? navOpts : {};
  if (resolvedGlb) {
    if (nOpts.pushHistory) {
      updateStudioUrl({
        clearScene: true,
        push: true,
        navState: {studioNav: 'scene', kind: 'bridge', bridgeUrl: base, title: project.title || ''},
      });
    } else if (!preserveView && !nOpts.fromHistory && !activeNavKey) {
      updateStudioUrl({
        clearScene: false,
        push: false,
        navState: {studioNav: 'scene', kind: 'bridge', bridgeUrl: base, title: project.title || ''},
      });
    } else {
      syncDocumentTitle();
    }
  } else {
    syncDocumentTitle();
  }
}

async function connectBridge(rawUrl, silent, skipProject, navOpts) {
  const base = normalizeBaseUrl(rawUrl !== undefined ? rawUrl : read('bridgeUrl', ''));
  write('bridgeUrl', base);
  refreshBridgeSetupUi(undefined, base);
  try {
    const res = await fetch(apiUrl(base, '/health'), {cache: 'no-store'});
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const health = await res.json();
    if (!health || health.ok !== true) throw new Error('Unexpected health response');
    savePref('bridgeUrl', base);
    bridgeCapabilities = new Set(
      Array.isArray(health.capabilities)
        ? health.capabilities.map((c) => String(c || '').trim()).filter(Boolean)
        : [],
    );
    bridgePhotorealLabel =
      health.photoreal && typeof health.photoreal === 'object'
        ? String(health.photoreal.label || health.photoreal.model || health.photoreal.provider || '').trim()
        : '';
    bridgeCyclesLabel =
      health.cycles && typeof health.cycles === 'object'
        ? String(health.cycles.label || health.cycles.provider || '').trim()
        : '';
    const liveWatch = Boolean(health.watch || bridgeCapabilities.has('live-watch'));
    const preserveDirect = Boolean(silent && String(read('backendMode', 'bridge')) === 'direct');
    batch(() => {
      write('bridgeConnected', true);
      write('bridgeRunner', String(health.runner || 'none'));
      write('bridgeAgent', String(health.agent || ''));
      write('bridgeLiveWatch', liveWatch);
      if (!preserveDirect) write('backendMode', 'bridge');
      write('bridgeError', '');
      if (bridgeCapabilities.has('auto-frame') && read('backendModalContext', '') === 'auto-frame') {
        write('backendModalNotice', '');
        write('backendModalContext', '');
        write('frameAutoError', '');
      }
      const hasRunner = bridgeCapabilities.has('coding-agent') || Boolean(health.agent);
      const modalCtx = read('backendModalContext', '');
      if (hasRunner && (modalCtx === 'create-media' || modalCtx === 'create-prompt')) {
        write('backendModalNotice', '');
        write('backendModalContext', '');
        write('backendModalOpen', false);
      }
    });
    if (!preserveDirect) savePref('backendMode', 'bridge');
    updateBackendStatus();
    openProjectEvents(base);
    scheduleBridgeContextSync();
    if (!skipProject && !read('createModalOpen', false)) {
      const pRes = await fetch(apiUrl(base, '/project'), {cache: 'no-store'});
      if (pRes.ok) {
        const project = await pRes.json();
        applyProject(project, base, false, navOpts);
      }
    }
    if (!silent) {
      showToast('Connected to ' + (health.agent || (liveWatch ? 'Studio Live Watch' : 'Studio bridge')));
    }
    return true;
  } catch (err) {
    closeProjectEvents();
    bridgeCapabilities = new Set();
    bridgePhotorealLabel = '';
    bridgeCyclesLabel = '';
    batch(() => {
      write('bridgeConnected', false);
      write('bridgeRunner', 'none');
      write('bridgeAgent', '');
      write('bridgeLiveWatch', false);
      if (!silent) {
        let msg = 'Could not reach bridge: ' + (err && err.message ? err.message : String(err));
        if (isHostedCrossOrigin() && Boolean(base) && isLoopbackUrl(base)) {
          msg +=
            '. Make sure the bridge is started with --cors-origin ' +
            window.location.origin +
            ' (and allow local network access if prompted).';
        }
        write('bridgeError', msg);
      }
    });
    updateBackendStatus();
    return false;
  }
}

function openLocalScript(name, text, opts) {
  const o = opts || {};
  const sidecar = o.sidecar && typeof o.sidecar === 'object' ? o.sidecar : null;
  const scCam = sidecar && sidecar.camera && typeof sidecar.camera === 'object' ? sidecar.camera : null;
  const scViewer = sidecar && sidecar.viewer && typeof sidecar.viewer === 'object' ? sidecar.viewer : null;
  const title = o.title || (sidecar && sidecar.title) || name.replace(/\.m?js$/i, '');
  const demoId = o.demoId || '';
  const summary = o.summary || 'Initial script';
  const prevInline = String(read('inlineCode', ''));
  const scFovBounds = resolveDefaultFovBounds(scCam, scViewer || o.viewerConfig || null);
  cancelDirectMediaBuild(true);
  cancelSafetyReveal();
  lastViewerConfig = scViewer || o.viewerConfig || null;
  activeExplicitConfig = sidecar;
  activeExplicitTitle = Boolean(o.title || (sidecar && sidecar.title));
  activeExplicitSubtitle = Boolean((sidecar && sidecar.subtitle) || o.subtitle);
  activeSceneThreeLiveApplied = false;
  userTouchedMood = false;
  write('viewMood', '');
  write('timeOfDayExpr', '');
  resetViewState(false);
  applyViewerAttrs(lastViewerConfig, null, false);
  clearCameraAttrs();
  if (scCam || scFovBounds.minFov || scFovBounds.maxFov) {
    applyCameraAttrs({
      ...(scCam || {}),
      minFieldOfView: scFovBounds.minFov,
      maxFieldOfView: scFovBounds.maxFov,
    });
  }
  clearSelection();
  // Remove any active GLB `src` BEFORE Aether updates `code` + `scenesrc` in
  // the same batch; otherwise `scenesrc=""` can remove `src` after `code`
  // triggers `executeScript()` and abort the incoming script compilation.
  const preTl = viewportElement();
  if (preTl && preTl.hasAttribute('src')) {
    preTl.removeAttribute('src');
  }
  const silentLoading = Boolean(o.silentLoading);
  const preserveHistory = Boolean(o.preserveHistory);
  if (!o.keepBlobUrls) revokeSceneBlobUrls();
  scriptCompileStartedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  queuedReplayPatches = [];
  activeBridgePendingPatches = [];
  activeDirectSource = text;
  loadedDemoId = demoId;
  loadedDemoSource = demoId ? text : '';
  activeModelConfigUrl = '';
  if (!preserveHistory) resetLocalVersions('code', text, summary);
  batch(() => {
    write('modelUrl', '');
    write('inlineCode', text);
    write('entryFile', name);
    write('modelFile', '');
    write('compileMsLabel', '');
    write('title', title);
    write('subtitle', (sidecar && sidecar.subtitle) || o.subtitle || '');
    write('activeDemoId', demoId);
    write('hasModel', true);
    write('modelBytesLabel', '');
    write('files', []);
    write('refFiles', []);
    write('sourceFiles', []);
    write('exportsList', []);
    write('extraExportsList', []);
    write('primaryGlbExportUrl', '');
    write('primaryGlbSizeLabel', '');
    write('canShareLink', true);
    if (!silentLoading) {
      write('isLoadingModel', true);
      write('loadingLabel', 'Loading ' + (title || name) + '...');
    }
    const bt = (scCam && scCam.target) || '';
    const bo = (scCam && scCam.orbit) || '';
    const bf = (scCam && scCam.fieldOfView) || '';
    lastCameraTarget = bt;
    sceneDefaultTarget = bt;
    lastWalkPitchDeg = NaN;
    write('defaultCameraOrbit', bo);
    write('defaultCameraTarget', bt);
    write('defaultMinFieldOfView', scFovBounds.minFov);
    write('defaultMaxFieldOfView', scFovBounds.maxFov);
    write('defaultFieldOfView', bf);
    write('pinnedCameraOrbit', bo);
    write('pinnedCameraTarget', bt);
    write('minFieldOfView', scFovBounds.minFov);
    write('maxFieldOfView', scFovBounds.maxFov);
    write('fieldOfView', bf);
    write('minCameraOrbit', (scCam && scCam.minOrbit) || '');
    write('maxCameraOrbit', (scCam && scCam.maxOrbit) || '');
    write('navigation', 'orbit');
    write('activeBookmark', '');
    write('viewerBookmarkName', '');
    write('cameraLensShift', 0);
    write('hiddenMeshList', []);
    write('hiddenMeshesStr', '');
    write('explicitLayersFromBridge', false);
    applyLayerState([], [], '', '');
    write('hasChecks', false);
    write('checksSummary', '');
    write('checksItems', []);
    write('hasSolar', false);
    write('hasWalkable', false);
    write('hasBookmarks', false);
    write('bookmarkNames', []);
  });
  updateBackendStatus();
  syncDocumentTitle();
  const tl = document.querySelector('three-live');
  if (tl && prevInline === text && typeof tl.executeScript === 'function') {
    tl.removeAttribute('src');
    tl.setAttribute('allow-client-scripts', '');
    Promise.resolve(tl.executeScript(text)).catch(() => {});
  }
}

async function loadDemoManifest() {
  try {
    const res = await fetch(sceneAssetUrl('manifest.json'), {cache: 'no-store'});
    if (!res.ok) return;
    const list = await res.json();
    if (!Array.isArray(list)) return;
    demoCatalog = list
      .filter((p) => p && typeof p.id === 'string' && typeof p.file === 'string')
      .map((p) => ({
        id: String(p.id),
        file: String(p.file),
        thumb: typeof p.thumb === 'string' ? p.thumb : '',
        thumbUrl: typeof p.thumb === 'string' && p.thumb ? sceneAssetUrl(p.thumb) : '',
        tag: typeof p.tag === 'string' ? p.tag : '',
        name: String(p.name || p.id),
        description: String(p.description || ''),
        aliases: Array.isArray(p.aliases) ? p.aliases.map(String) : [],
        featured: p.featured !== false,
      }));
    write('demoScenes', demoCatalog.filter((p) => p.featured));
  } catch {
    // Demos are optional when served without a scenes/ directory.
  }
}

function openStandaloneGlb(uri, name, sizeLabel, opts) {
  const o = opts || {};
  const sidecar = o.sidecar && typeof o.sidecar === 'object' ? o.sidecar : null;
  const scCam = sidecar && sidecar.camera && typeof sidecar.camera === 'object' ? sidecar.camera : null;
  const scViewer = sidecar && sidecar.viewer && typeof sidecar.viewer === 'object' ? sidecar.viewer : (o.viewerConfig || null);
  const scFovBounds = resolveDefaultFovBounds(scCam, scViewer);
  cancelDirectMediaBuild(true);
  if (!o.keepBlobUrls) revokeSceneBlobUrls();
  scriptCompileStartedAt = 0;
  localOverrideSession = true;
  cancelSafetyReveal();
  lastViewerConfig = scViewer;
  activeExplicitConfig = sidecar || (o.viewerConfig ? {viewer: o.viewerConfig} : null);
  activeExplicitTitle = Boolean(sidecar && sidecar.title);
  activeExplicitSubtitle = Boolean(sidecar && sidecar.subtitle);
  activeSceneThreeLiveApplied = false;
  userTouchedMood = false;
  write('viewMood', '');
  write('timeOfDayExpr', '');
  resetViewState(false);
  applyViewerAttrs(lastViewerConfig, null, false);
  clearCameraAttrs();
  if (scCam || scFovBounds.minFov || scFovBounds.maxFov) {
    applyCameraAttrs({
      ...(scCam || {}),
      minFieldOfView: scFovBounds.minFov,
      maxFieldOfView: scFovBounds.maxFov,
    });
  }
  clearSelection();
  activeDirectSource = '';
  loadedDemoId = '';
  activeModelConfigUrl = isShareableRemoteModelUrl(o.configUrl) ? String(o.configUrl).trim() : '';
  frameAutoGen += 1;
  if (frameAutoAbort) {
    try {
      frameAutoAbort.abort();
    } catch {
      // Ignore.
    }
    frameAutoAbort = null;
  }
  frameUndoPose = null;
  sceneBookmarkNames = [];
  savedBookmarks = [];
  loadedDemoSource = '';
  queuedReplayPatches = [];
  activeBridgePendingPatches = [];
  resetLocalVersions('patch', null, 'Initial model');
  batch(() => {
    write('frameOpen', false);
    write('frameAutoBusy', false);
    write('frameAutoStatus', '');
    write('frameAutoError', '');
    write('frameHasUndo', false);
    write('cameraLensShift', 0);
    write('hiddenMeshList', []);
    write('hiddenMeshesStr', '');
    write('savedBookmarkCount', 0);
    write('inlineCode', '');
    write('modelUrl', uri);
    write('entryFile', '');
    write('modelFile', name);
    write('modelBytesLabel', sizeLabel || '');
    write('title', (sidecar && sidecar.title) || name.replace(/\.(glb|gltf)$/i, ''));
    write('subtitle', (sidecar && sidecar.subtitle) || '');
    write('activeDemoId', '');
    write('hasModel', true);
    write('files', []);
    write('refFiles', []);
    write('sourceFiles', []);
    write('exportsList', []);
    write('extraExportsList', []);
    write('primaryGlbExportUrl', '');
    write('primaryGlbSizeLabel', sizeLabel || '');
    write('canShareLink', isShareableRemoteModelUrl(uri));
    write('compileMsLabel', '');
    if (!o.silentLoading) {
      write('isLoadingModel', true);
      write('loadingLabel', 'Loading ' + ((sidecar && sidecar.title) || name) + '...');
    }
    const bt = (scCam && scCam.target) || '';
    const bo = (scCam && scCam.orbit) || '';
    const bf = (scCam && scCam.fieldOfView) || '';
    lastCameraTarget = bt;
    sceneDefaultTarget = bt;
    lastWalkPitchDeg = NaN;
    write('defaultCameraOrbit', bo);
    write('defaultCameraTarget', bt);
    write('defaultMinFieldOfView', scFovBounds.minFov);
    write('defaultMaxFieldOfView', scFovBounds.maxFov);
    write('defaultFieldOfView', bf);
    write('pinnedCameraOrbit', bo);
    write('pinnedCameraTarget', bt);
    write('minFieldOfView', scFovBounds.minFov);
    write('maxFieldOfView', scFovBounds.maxFov);
    write('fieldOfView', bf);
    write('minCameraOrbit', (scCam && scCam.minOrbit) || '');
    write('maxCameraOrbit', (scCam && scCam.maxOrbit) || '');
    write('navigation', 'orbit');
    write('activeBookmark', '');
    write('viewerBookmarkName', '');
    write('explicitLayersFromBridge', false);
    applyLayerState([], [], '', '');
    write('hasChecks', false);
    write('checksSummary', '');
    write('checksItems', []);
    write('hasSolar', false);
    write('hasWalkable', false);
    write('hasBookmarks', false);
    write('bookmarkNames', []);
  });
  updateBackendStatus();
  syncDocumentTitle();
}

async function openModelFromUrl(rawUrl, updateUrl, opts) {
  const o = opts || {};
  let resolved;
  try {
    resolved = resolveModelParamUrl(rawUrl, {allowExternalJs: Boolean(o.allowExternalJs)});
  } catch (err) {
    const msg = (err && err.message) || 'Invalid model URL';
    if (!o.silentToast) showToast(msg);
    if (o.throwOnError) throw new Error(msg);
    return false;
  }
  const gen = ++hashLoadGen;
  const pageOrigin = typeof window !== 'undefined' && window.location && window.location.origin ? window.location.origin : '';
  let isSameOrigin = false;
  try {
    isSameOrigin = Boolean(pageOrigin) && pageOrigin !== 'null' && new URL(resolved.url).origin === pageOrigin;
  } catch {
    isSameOrigin = false;
  }
  const shouldUpdateUrl = Boolean(updateUrl) && (resolved.kind === 'glb' || isSameOrigin);
  const rawConfig = String(o.config || '').trim();
  const urlUpdatePayload = shouldUpdateUrl
    ? (rawConfig
        ? {model: String(rawUrl).trim(), config: rawConfig, push: true}
        : {model: String(rawUrl).trim(), push: true})
    : Boolean(updateUrl)
      ? {clearScene: true, push: true, recordLocalNav: true}
      : null;
  let resolvedConfigUrl = '';
  const loadSidecar = async () => {
    if (rawConfig) {
      let resolvedCfg;
      try {
        resolvedCfg = resolveConfigParamUrl(rawConfig);
      } catch (err) {
        if (gen === hashLoadGen && !o.silentToast) {
          showToast('Ignored config URL: ' + ((err && err.message) || 'invalid'));
        }
        return null;
      }
      if (isShareableRemoteModelUrl(resolvedCfg)) resolvedConfigUrl = resolvedCfg;
      const r = await fetchModelSidecarConfig(resolvedCfg);
      if (!r.ok && gen === hashLoadGen && !o.silentToast) {
        showToast('Could not load config ' + rawConfig);
      }
      return r.config;
    }
    const autoUrl = deriveSidecarUrl(resolved.url);
    if (!autoUrl) return null;
    const r = await fetchModelSidecarConfig(autoUrl);
    return r.config;
  };
  if (resolved.kind === 'glb') {
    const prevUrl = String(read('modelUrl', ''));
    if (o.trackPending && prevUrl && resolved.url === prevUrl) {
      if (urlUpdatePayload && !urlUpdatePayload.recordLocalNav) {
        updateStudioUrl({...urlUpdatePayload, push: false});
      }
      batch(() => {
        write('createUrlBusy', false);
        write('createError', '');
        write('createModalOpen', false);
      });
      showToast(resolved.name + ' is already open');
      return true;
    }
    const sidecar = await loadSidecar();
    if (gen !== hashLoadGen) return false;
    refreshCurrentLocalNavSnapshot();
    const prevSnap = o.trackPending ? captureSceneSnapshot() : null;
    if (o.trackPending) {
      beginPendingCompile(
        'url',
        prevSnap,
        resolved.name,
        false,
        '',
        urlUpdatePayload,
      );
    }
    openStandaloneGlb(resolved.url, resolved.name, '', {
      silentLoading: Boolean(o.silentLoading),
      keepBlobUrls: Boolean(o.trackPending),
      sidecar,
      configUrl: resolvedConfigUrl,
    });
    if (urlUpdatePayload && !o.trackPending) {
      if (urlUpdatePayload.recordLocalNav) pushLocalNavEntry();
      else updateStudioUrl(urlUpdatePayload);
    }
    return true;
  }
  try {
    const [res, sidecar] = await Promise.all([
      fetch(resolved.url, {cache: 'no-store'}),
      loadSidecar(),
    ]);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const code = await res.text();
    if (gen !== hashLoadGen) return false;
    refreshCurrentLocalNavSnapshot();
    const prevSnap = o.trackPending ? captureSceneSnapshot() : null;
    if (o.trackPending) {
      beginPendingCompile(
        'url',
        prevSnap,
        resolved.name,
        false,
        '',
        urlUpdatePayload,
      );
    }
    localOverrideSession = true;
    openLocalScript(resolved.name, code, {
      title: (sidecar && sidecar.title) || undefined,
      summary: 'URL scene',
      viewerConfig: (sidecar && sidecar.viewer) || DEMO_VIEWER_CONFIG,
      sidecar,
      silentLoading: Boolean(o.silentLoading),
      keepBlobUrls: Boolean(o.trackPending),
    });
    if (urlUpdatePayload && !o.trackPending) {
      if (urlUpdatePayload.recordLocalNav) pushLocalNavEntry();
      else updateStudioUrl(urlUpdatePayload);
    }
    return true;
  } catch (err) {
    const rawMsg = err && err.message ? err.message : String(err);
    const msg = /failed to fetch|networkerror|load failed/i.test(rawMsg)
      ? 'Could not fetch ' + resolved.name + ' (network error or CORS blocked)'
      : 'Failed to load ' + resolved.name + ': ' + rawMsg;
    if (gen === hashLoadGen && !o.silentToast) showToast(msg);
    if (o.throwOnError) throw new Error(msg);
    return false;
  }
}

async function loadDemoById(id, updateHash) {
  const preset = findDemo(id);
  if (!preset) {
    showToast('Unknown demo "' + String(id || '') + '"');
    return false;
  }
  cancelDirectMediaBuild(true);
  const gen = ++hashLoadGen;
  try {
    const res = await fetch(sceneAssetUrl(preset.file), {cache: 'no-store'});
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const code = await res.text();
    if (gen !== hashLoadGen) return false;
    refreshCurrentLocalNavSnapshot();
    openLocalScript(preset.file, code, {
      title: preset.name,
      subtitle: preset.description,
      demoId: preset.id,
      summary: 'Demo: ' + preset.name,
      viewerConfig: DEMO_VIEWER_CONFIG,
    });
    if (updateHash) updateStudioUrl({demo: preset.id, push: true});
    showToast('Loaded ' + preset.name);
    return true;
  } catch (err) {
    if (gen === hashLoadGen) {
      showToast('Failed to load ' + preset.name + ': ' + (err && err.message ? err.message : String(err)));
    }
    return false;
  }
}

async function openFromHash() {
  const parsed = parseStudioUrl();
  if (!parsed.hasScene) return false;
  if (parsed.sceneCode) {
    const gen = ++hashLoadGen;
    try {
      const code = await decodeSceneParam(parsed.sceneCode);
      if (gen !== hashLoadGen) return false;
      openLocalScript('shared.js', code, {
        title: 'Shared scene',
        summary: 'Shared link',
        viewerConfig: DEMO_VIEWER_CONFIG,
      });
      showToast('Loaded shared scene');
      return true;
    } catch (err) {
      if (gen === hashLoadGen) {
        showToast('Could not open link: ' + (err && err.message ? err.message : String(err)));
      }
      return false;
    }
  }
  if (parsed.model) {
    return await openModelFromUrl(parsed.model, false, {config: parsed.config});
  }
  if (parsed.demo) {
    if (demoCatalog.length === 0) await loadDemoManifest();
    return await loadDemoById(parsed.demo, false);
  }
  return false;
}

async function uploadOrOpenEntries(entries, opts) {
  if (!entries || entries.length === 0) return false;
  const o = opts || {};
  const connected = o.forceLocal
    ? false
    : o.forceBridge
      ? Boolean(read('bridgeConnected', false))
      : isBridgeProjectActive();
  const base = normalizeBaseUrl(read('bridgeUrl', ''));

  const isJsName = (n) => /\.(m?js)$/i.test(String(n || ''));
  const isModelName = (n) => /\.(glb|gltf)$/i.test(String(n || ''));
  const isGltfName = (n) => /\.gltf$/i.test(String(n || ''));
  const isImageName = (n) => /\.(png|jpe?g|webp|gif)$/i.test(String(n || ''));
  const isPdfName = (n) => /\.pdf$/i.test(String(n || ''));

  if (connected) {
    const modelItems = entries.filter((e) => isModelName(e.name));
    const jsItems = entries.filter((e) => isJsName(e.name));
    const hasModelInBatch = modelItems.length > 0;
    const primaryJs =
      o.entryName
        ? jsItems.find((e) => e.name === o.entryName) || pickPrimaryJsEntry(jsItems)
        : pickPrimaryJsEntry(jsItems);
    const primaryModel = modelItems[modelItems.length - 1] || null;
    const primary = primaryModel || primaryJs || null;
    // Upload supporting/linked files first so the bridge triggers a single
    // rebuild/snapshot once the primary entry or model lands last.
    const ordered = primary ? entries.filter((e) => e !== primary).concat([primary]) : entries.slice();
    let lastProject = null;
    for (let i = 0; i < ordered.length; i++) {
      const entry = ordered[i];
      const name = String(entry.name || 'file');
      const isJs = isJsName(name);
      const isModel = isModelName(name);
      const isPrimary = entry === primary;
      const isLast = i === ordered.length - 1;
      const kind = o.forceKind
        ? String(o.forceKind)
        : isModel
          ? 'model'
          : isJs
            ? 'source'
            : hasModelInBatch
              ? 'asset'
              : 'reference';
      const blob = entry.file ? entry.file : await (await fetch(entry.uri)).blob();
      showToast('Uploading ' + name + '...');
      const shouldRebuild = !o.skipRebuild && isLast && isJs && isPrimary;
      const safeHeaderName = name.replace(/[^\x20-\x7e]/g, '_') || 'upload.bin';
      const headers = {
        'Content-Type': 'application/octet-stream',
        'X-File-Name': safeHeaderName,
        'X-File-Kind': kind,
        'X-File-Activate': isPrimary || (!primary && (isModel || isJs)) ? '1' : '0',
      };
      if (isLast && ordered.length > 1) {
        headers['X-File-Summary'] = ('Uploaded ' + ordered.map((e) => e.name).join(', '))
          .replace(/[^\x20-\x7e]/g, ' ')
          .slice(0, 72);
      }
      const url = apiUrl(base, '/project/files' + (shouldRebuild ? '?rebuild=1' : ''));
      const res = await fetch(url, {method: 'POST', headers, body: blob});
      if (!res.ok) {
        let msg = 'HTTP ' + res.status;
        try {
          const j = await res.json();
          if (j && j.error) msg = j.error;
        } catch {
          // Ignore.
        }
        showToast('Upload failed: ' + msg);
        if (o.throwOnError) throw new Error(msg);
        return false;
      }
      const data = await res.json();
      if (data && data.project) lastProject = data.project;
    }
    if (lastProject && !o.skipApplyProject) {
      applyProject(lastProject, base, false, {pushHistory: !read('hasModel', false)});
      showToast('Uploaded ' + entries.map((e) => e.name).join(', '));
    }
    return true;
  }

  // Offline local open
  const modelItems = entries.filter((e) => isModelName(e.name));
  const jsItems = entries.filter((e) => isJsName(e.name));

  // If a .gltf was dropped/picked alongside linked .bin / texture assets,
  // rewrite its relative URIs to local blob URLs before opening.
  const gltfEntry = modelItems.find((e) => isGltfName(e.name));
  if (gltfEntry && entries.length > 1) {
    refreshCurrentLocalNavSnapshot();
    localOverrideSession = true;
    revokeSceneBlobUrls();
    const assetMap = new Map();
    let totalBytes = (gltfEntry.file && gltfEntry.file.size) || 0;
    for (const entry of entries) {
      if (entry === gltfEntry) continue;
      const nm = String(entry.name || '');
      const bUrl = entry.file ? URL.createObjectURL(entry.file) : entry.uri;
      if (typeof bUrl === 'string' && bUrl.startsWith('blob:')) activeSceneBlobUrls.push(bUrl);
      if (entry.file && entry.file.size) totalBytes += entry.file.size;
      const baseName = nm.split(/[\\/]/).pop() || nm;
      assetMap.set(nm.toLowerCase(), bUrl);
      assetMap.set(baseName.toLowerCase(), bUrl);
    }
    const rawText = gltfEntry.file
      ? await gltfEntry.file.text()
      : await (await fetch(gltfEntry.uri)).text();
    let finalUri = '';
    try {
      const json = JSON.parse(rawText);
      const rewriteUri = (item) => {
        if (!item || typeof item.uri !== 'string' || !item.uri) return;
        const u = item.uri.trim();
        if (/^(data:|https?:|blob:)/i.test(u)) return;
        let decoded = u;
        try {
          decoded = decodeURIComponent(u);
        } catch {
          // Keep raw.
        }
        const stripped = decoded.split(/[?#]/)[0].replace(/\\/g, '/').replace(/^\.\//, '');
        const baseName = stripped.split(/[\\/]/).pop() || stripped;
        const mapped = assetMap.get(stripped.toLowerCase()) || assetMap.get(baseName.toLowerCase());
        if (mapped) item.uri = mapped;
      };
      if (Array.isArray(json.buffers)) json.buffers.forEach(rewriteUri);
      if (Array.isArray(json.images)) json.images.forEach(rewriteUri);
      const blob = new Blob([JSON.stringify(json)], {type: 'model/gltf+json'});
      finalUri = URL.createObjectURL(blob);
      activeSceneBlobUrls.push(finalUri);
    } catch {
      finalUri = gltfEntry.file ? URL.createObjectURL(gltfEntry.file) : gltfEntry.uri;
      if (typeof finalUri === 'string' && finalUri.startsWith('blob:')) activeSceneBlobUrls.push(finalUri);
    }
    openStandaloneGlb(finalUri, String(gltfEntry.name), totalBytes > 0 ? formatBytes(totalBytes) : '', {
      keepBlobUrls: true,
    });
    pushLocalNavEntry();
    showToast('Opened ' + gltfEntry.name + ' with ' + (entries.length - 1) + ' linked asset(s)');
    return true;
  }

  if (modelItems.length > 0) {
    refreshCurrentLocalNavSnapshot();
    localOverrideSession = true;
    const entry = modelItems[modelItems.length - 1];
    const name = String(entry.name || 'model.glb');
    const uri = entry.file ? URL.createObjectURL(entry.file) : entry.uri;
    revokeSceneBlobUrls();
    if (typeof uri === 'string' && uri.startsWith('blob:')) activeSceneBlobUrls.push(uri);
    const sizeLabel = entry.file && entry.file.size ? formatBytes(entry.file.size) : '';
    openStandaloneGlb(uri, name, sizeLabel, {keepBlobUrls: true});
    pushLocalNavEntry();
    showToast('Opened ' + name + ' locally');
    return true;
  }

  if (jsItems.length > 0) {
    refreshCurrentLocalNavSnapshot();
    localOverrideSession = true;
    const entry =
      (o.entryName && jsItems.find((e) => e.name === o.entryName)) || pickPrimaryJsEntry(jsItems) || jsItems[0];
    const name = String(entry.name || 'scene.js');
    const text = entry.file ? await entry.file.text() : await (await fetch(entry.uri)).text();
    openLocalScript(name, text, {summary: 'Initial script'});
    pushLocalNavEntry();
    if (jsItems.length > 1) {
      showToast('Loaded ' + name + ' (multi-file .js imports require a local bridge)');
    } else {
      showToast('Loaded ' + name + ' in local sandbox');
    }
    return true;
  }

  // Only images / PDFs offline: route into Create -> Images / PDF when appropriate.
  const mediaItems = entries.filter((e) => isImageName(e.name) || isPdfName(e.name));
  if (mediaItems.length > 0) {
    if (!read('hasModel', false) || read('createModalOpen', false) || o.preferCreateMedia) {
      queueCreateMediaEntries(mediaItems);
      batch(() => {
        write('createModalIntent', read('hasModel', false) ? 'replace' : 'create');
        write('createTab', 'media');
        write('createError', '');
        write('createModalOpen', true);
      });
      return true;
    }
    const firstImg = mediaItems.find((e) => isImageName(e.name));
    if (firstImg && mediaItems.length === 1) {
      const dataUrl = firstImg.file ? await readFileAsDataUrl(firstImg.file) : firstImg.uri;
      pendingImage = {name: firstImg.name, dataUrl};
      pendingMediaJob = null;
      batch(() => {
        write('directPendingImage', firstImg.name);
        write('drawerOpen', true);
        write('activeTab', 'edit');
      });
      showToast(
        String(read('backendMode', 'bridge')) === 'direct'
          ? 'Attached ' + firstImg.name + ' — describe the 3D scene and press Send'
          : 'Attached ' + firstImg.name + ' (switch AI Backend to Direct API or connect a bridge)',
      );
      return true;
    }
    queueCreateMediaEntries(mediaItems);
    batch(() => {
      write('createModalIntent', 'replace');
      write('createTab', 'media');
      write('createError', '');
      write('createModalOpen', true);
    });
    return true;
  }

  showToast('Unsupported file: ' + String(entries[0].name || 'file'));
  return false;
}

function buildCopyPromptText() {
  const prompt = String(read('promptText', '')).trim();
  const selections = Array.isArray(read('selections', [])) ? read('selections', []) : [];
  const cam = captureLiveCamera();
  const orbit = cam.orbit || String(read('lastCameraOrbit', ''));
  const nav = String(read('navigation', 'orbit'));
  const bm = String(read('activeBookmark', ''));
  const lines = [];
  if (prompt) lines.push(prompt);
  if (selections.length > 0) {
    lines.push('');
    lines.push('Target meshes:');
    for (const s of selections) {
      lines.push(
        '- @' + s.mesh + ' (' + Number(s.hitX).toFixed(3) + ', ' + Number(s.hitY).toFixed(3) + ', ' + Number(s.hitZ).toFixed(3) + ')',
      );
    }
  }
  const camParts = ['mode=' + nav];
  if (orbit) camParts.push('orbit=' + orbit);
  if (bm) camParts.push('bookmark=' + bm);
  lines.push('');
  lines.push('Camera: ' + camParts.join(', '));
  return lines.join('\n').trim();
}

function handleSseEvent(ev, base) {
  if (!ev || typeof ev !== 'object') return;
  const steps = Array.isArray(read('editSteps', [])) ? read('editSteps', []).slice() : [];
  const logs = Array.isArray(read('editLogs', [])) ? read('editLogs', []).slice() : [];

  if (ev.type === 'status') {
    for (let i = 0; i < steps.length; i++) {
      if (steps[i].status === 'running') steps[i] = {...steps[i], status: 'done'};
    }
    steps.push({id: String(ev.seq), message: String(ev.message || 'Working...'), status: 'running'});
    write('editSteps', steps);
  } else if (ev.type === 'log') {
    logs.push(String(ev.line || ''));
    if (logs.length > 10) logs.splice(0, logs.length - 10);
    write('editLogs', logs);
  } else if (ev.type === 'patch' && ev.payload) {
    let parsedObj = null;
    try {
      const parsed = typeof ev.payload === 'string' ? JSON.parse(ev.payload) : {...ev.payload};
      if (parsed && typeof parsed === 'object') {
        if (parsed.autoAccept === undefined) parsed.autoAccept = true;
        parsedObj = parsed;
      }
    } catch {
      parsedObj = null;
    }
    if (parsedObj) {
      activeBridgePatchWait = dispatchSceneEdit(parsedObj).then(
        (receipt) => ({receipt}),
        (err) => ({err}),
      );
    } else {
      activeBridgePatchWait = Promise.resolve({
        err: new Error('Invalid patch payload from bridge'),
      });
    }
  } else if (ev.type === 'ready') {
    if (activeUnsub) {
      activeUnsub();
      activeUnsub = null;
    }
    const prevModelUrl = String(read('modelUrl', ''));
    const nextGlbUrl = ev.project && ev.project.glbUrl ? apiUrl(base, ev.project.glbUrl) : '';
    if (ev.project) {
      applyProject(ev.project, base, true);
    }
    const patchWait = activeBridgePatchWait;
    activeBridgePatchWait = null;
    const expectsLivePatch =
      Boolean(patchWait) &&
      (ev.fastPatch === true || !nextGlbUrl || nextGlbUrl === prevModelUrl);
    if (expectsLivePatch) {
      for (let i = 0; i < steps.length; i++) {
        if (steps[i].status === 'running') steps[i] = {...steps[i], status: 'done'};
      }
      steps.push({id: String(ev.seq) + '-apply', message: 'Applying fast patch...', status: 'running'});
      write('editSteps', steps);
      void (async () => {
        const outcome = await patchWait;
        const curSteps = Array.isArray(read('editSteps', [])) ? read('editSteps', []).slice() : [];
        const receipt = outcome && outcome.receipt;
        if (receipt && receipt.applied) {
          for (let i = 0; i < curSteps.length; i++) {
            if (curSteps[i].status === 'running') curSteps[i] = {...curSteps[i], status: 'done'};
          }
          curSteps.push({id: String(ev.seq), message: String(ev.message || 'Applied fast patch'), status: 'done'});
          batch(() => {
            write('editSteps', curSteps);
            write('isEditing', false);
            write('editError', '');
            write('promptText', '');
          });
          showToast(ev.message || 'Applied fast patch');
        } else {
          const errMsg =
            (receipt && receipt.error) ||
            (outcome && outcome.err && outcome.err.message) ||
            'Fast patch was rejected by viewer';
          for (let i = 0; i < curSteps.length; i++) {
            if (curSteps[i].status === 'running') curSteps[i] = {...curSteps[i], status: 'error'};
          }
          curSteps.push({id: String(ev.seq), message: 'Patch failed', status: 'error'});
          batch(() => {
            write('editSteps', curSteps);
            write('isEditing', false);
            write('editError', 'Patch error: ' + errMsg);
          });
          showToast('Patch error: ' + errMsg);
        }
      })();
    } else {
      for (let i = 0; i < steps.length; i++) {
        if (steps[i].status === 'running') steps[i] = {...steps[i], status: 'done'};
      }
      steps.push({id: String(ev.seq), message: String(ev.message || 'Updated'), status: 'done'});
      batch(() => {
        write('editSteps', steps);
        write('isEditing', false);
        write('editError', '');
        write('promptText', '');
      });
      showToast(ev.message || 'Scene updated');
    }
  } else if (ev.type === 'error') {
    activeBridgePatchWait = null;
    for (let i = 0; i < steps.length; i++) {
      if (steps[i].status === 'running') steps[i] = {...steps[i], status: 'error'};
    }
    steps.push({id: String(ev.seq), message: 'Failed', status: 'error'});
    batch(() => {
      write('editSteps', steps);
      write('isEditing', false);
      write('editError', String(ev.message || 'Edit failed'));
    });
    if (activeUnsub) {
      activeUnsub();
      activeUnsub = null;
    }
  }
}

function resolveUndoTargetId(versions) {
  const list = Array.isArray(versions) ? versions : [];
  const idx = list.findIndex((v) => v && v.active);
  if (idx < 0) return '';
  const cur = list[idx];
  const explicitParent = cur && typeof cur.parentId === 'string' ? cur.parentId.trim() : '';
  if (explicitParent && list.some((v) => v && v.id === explicitParent)) {
    return explicitParent;
  }
  if (cur && cur.parentId === null) return '';
  if (idx > 0 && list[idx - 1] && list[idx - 1].id) {
    return String(list[idx - 1].id);
  }
  return '';
}

function syncLocalVersionsUi(activeId) {
  const mapped = localVersions.map((v) => ({
    id: v.id,
    label: v.label,
    parentId: v.parentId === undefined ? null : v.parentId,
    summary: v.summary,
    glbUrl: '',
    active: v.id === activeId,
  }));
  const historyState = buildHistoryState(mapped, activeId || '');
  batch(() => {
    write('versions', mapped);
    write('historyItems', historyState.historyItems);
    write('activeVersionId', activeId || '');
    write('activeVersionLabel', historyState.activeVersionLabel);
    write('historyOpen', false);
    write('canUndo', Boolean(resolveUndoTargetId(mapped)) || localPatchUndoDepth > 0);
  });
}

function resetLocalVersions(kind, code, summary) {
  localNextVersionId = 1;
  localPatchUndoDepth = 0;
  const id = 'v' + localNextVersionId++;
  const baseCode = typeof code === 'string' ? code : null;
  activeLocalBaseCode = baseCode;
  activeLocalPatches = [];
  localVersions = [
    {
      id,
      label: id,
      parentId: null,
      summary: summary || 'Initial',
      kind,
      code: baseCode,
      baseCode,
      patches: [],
    },
  ];
  syncLocalVersionsUi(id);
}

function pushLocalVersion(kind, code, summary, patchObj) {
  if (localVersions.length === 0) {
    resetLocalVersions(kind, code, summary);
    if (kind === 'patch' && patchObj) {
      const clean = {...patchObj};
      const id = 'v' + localNextVersionId++;
      const parent = localVersions[0];
      const rec = {
        id,
        label: id,
        parentId: parent.id,
        summary: String(summary || 'Edit').slice(0, 72),
        kind: 'patch',
        code: null,
        baseCode: parent.baseCode,
        patches: [clean],
      };
      localVersions.push(rec);
      activeLocalBaseCode = rec.baseCode;
      activeLocalPatches = [JSON.stringify(clean)];
      syncLocalVersionsUi(id);
      return rec;
    }
    return localVersions[0];
  }
  const activeId = String(read('activeVersionId', ''));
  const parent =
    localVersions.find((v) => v.id === activeId) || localVersions[localVersions.length - 1] || null;
  const id = 'v' + localNextVersionId++;
  let baseCode = null;
  let patches = [];
  if (kind === 'code') {
    baseCode = typeof code === 'string' ? code : null;
    patches = [];
  } else {
    baseCode = parent ? parent.baseCode : (activeDirectSource || null);
    patches = parent && Array.isArray(parent.patches) ? parent.patches.slice() : [];
    if (patchObj && typeof patchObj === 'object') {
      patches.push({...patchObj});
    }
  }
  const rec = {
    id,
    label: id,
    parentId: parent ? parent.id : null,
    summary: String(summary || 'Edit').slice(0, 72),
    kind,
    code: kind === 'code' ? baseCode : null,
    baseCode,
    patches,
  };
  localVersions.push(rec);
  activeLocalBaseCode = baseCode;
  activeLocalPatches = patches.map((p) => JSON.stringify(p));
  syncLocalVersionsUi(id);
  return rec;
}

function setEditStep(message, status) {
  const steps = Array.isArray(read('editSteps', [])) ? read('editSteps', []).slice() : [];
  for (let i = 0; i < steps.length; i++) {
    if (steps[i].status === 'running') steps[i] = {...steps[i], status: 'done'};
  }
  steps.push({id: String(steps.length + 1) + '-' + Date.now(), message, status});
  write('editSteps', steps);
}

function updateRunningStep(message) {
  const steps = Array.isArray(read('editSteps', [])) ? read('editSteps', []).slice() : [];
  if (steps.length > 0 && steps[steps.length - 1].status === 'running') {
    steps[steps.length - 1] = {...steps[steps.length - 1], message};
    write('editSteps', steps);
  }
}

function classifyEditTier(prompt, selections, mode, hasSource) {
  const norm = String(mode || 'auto').toLowerCase();
  if (norm === 'fast' || norm === 'patch') return 'tier1';
  if (norm === 'full') return 'tier2';
  if (!hasSource) return 'tier1';
  const text = String(prompt || '').trim();
  if (!text) return 'tier2';
  const hasSel = Array.isArray(selections) && selections.length > 0;
  if (TIER2_CUES.test(text)) return 'tier2';
  if (hasSel && TIER1_REMOVE_CUES.test(text)) return 'tier1';
  if (hasSel && TIER1_REPLACE_CUES.test(text)) return 'tier1';
  if (TIER1_ADD_CUES.test(text) && text.length <= 200) return 'tier1';
  return 'tier2';
}

function buildDirectProvider(cfg, callbacks) {
  const {provider, endpoint, model, apiKey} = cfg;
  if (!isAllowedDirectEndpoint(endpoint)) {
    throw new Error('Direct API endpoint must use https:// (or http:// on localhost).');
  }
  if (provider === 'anthropic') {
    return {
      async complete({messages, signal}) {
        const systemParts = [];
        const converted = [];
        for (const m of messages || []) {
          if (m.role === 'system') {
            systemParts.push(typeof m.content === 'string' ? m.content : '');
            continue;
          }
          if (Array.isArray(m.content)) {
            const blocks = [];
            for (const part of m.content) {
              if (part.type === 'text') {
                blocks.push({type: 'text', text: part.text});
              } else if (part.type === 'image_url' && part.image_url && part.image_url.url) {
                const match = String(part.image_url.url).match(/^data:([^;]+);base64,(.+)$/);
                if (match) {
                  blocks.push({
                    type: 'image',
                    source: {type: 'base64', media_type: match[1], data: match[2]},
                  });
                }
              }
            }
            converted.push({role: m.role === 'assistant' ? 'assistant' : 'user', content: blocks});
          } else {
            converted.push({role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content || '')});
          }
        }
        const headers = {
          'Content-Type': 'application/json',
          'anthropic-version': '2023-06-01',
          'anthropic-dangerous-direct-browser-access': 'true',
        };
        if (apiKey) headers['x-api-key'] = apiKey;
        const body = {
          model: model || DIRECT_PROVIDER_DEFAULTS.anthropic.model,
          max_tokens: 8192,
          messages: converted,
        };
        if (systemParts.length) body.system = systemParts.join('\n\n');
        const res = await fetch(endpoint, {method: 'POST', headers, body: JSON.stringify(body), signal});
        if (!res.ok) {
          const errText = await res.text();
          throw new Error('Anthropic HTTP ' + res.status + ': ' + errText.slice(0, 240));
        }
        const json = await res.json();
        const out = (Array.isArray(json.content) ? json.content : [])
          .filter((b) => b && b.type === 'text')
          .map((b) => b.text)
          .join('');
        return out;
      },
    };
  }
  const headers = {};
  if (apiKey) headers.Authorization = 'Bearer ' + apiKey;
  const bundle = window.ThreeLiveBundle;
  if (bundle && typeof bundle.createAIChatProvider === 'function') {
    return bundle.createAIChatProvider({
      endpoint,
      model: model || undefined,
      headers,
      stream: true,
      onProgress: callbacks && callbacks.onProgress,
      onStatus: callbacks && callbacks.onStatus,
    });
  }
  return {
    async complete({messages, signal}) {
      const body = {messages, temperature: 0.2, stream: false};
      if (model) body.model = model;
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {'Content-Type': 'application/json', ...headers},
        body: JSON.stringify(body),
        signal,
      });
      if (!res.ok) {
        const errText = await res.text();
        throw new Error('LLM HTTP ' + res.status + ': ' + errText.slice(0, 240));
      }
      const json = await res.json();
      return String(json && json.choices && json.choices[0] && json.choices[0].message && json.choices[0].message.content || '');
    },
  };
}

function parsePatchJson(rawText) {
  let s = String(rawText || '').trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1].trim();
  const firstBrace = s.indexOf('{');
  const lastBrace = s.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    s = s.slice(firstBrace, lastBrace + 1);
  }
  const parsed = JSON.parse(s);
  if (!parsed || typeof parsed !== 'object') throw new Error('Patch response was not a JSON object');
  const op = String(parsed.op || '').trim().toLowerCase();
  if (op !== 'remove' && op !== 'append' && op !== 'replace') {
    throw new Error('Unsupported patch op: ' + op);
  }
  parsed.op = op;
  return parsed;
}

function dispatchSceneEdit(payloadObj) {
  const rev = Number(read('editRevision', 0)) + 1;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (pendingEditPromise && pendingEditPromise.revision === rev) {
        pendingEditPromise = null;
        reject(new Error('Timed out waiting for viewer edit receipt'));
      }
    }, 30000);
    pendingEditPromise = {
      revision: rev,
      resolve: (receipt) => {
        clearTimeout(timer);
        resolve(receipt);
      },
      reject: (err) => {
        clearTimeout(timer);
        reject(err);
      },
    };
    batch(() => {
      write('editPayload', JSON.stringify(payloadObj));
      write('editRevision', rev);
    });
  });
}

async function resolveCurrentSource() {
  if (activeDirectSource && activeDirectSource.trim()) return activeDirectSource;
  const inline = String(read('inlineCode', ''));
  if (inline.trim()) return inline;
  const connected = isBridgeProjectActive();
  const entry = String(read('entryFile', '')).trim();
  if (connected && entry) {
    const base = normalizeBaseUrl(read('bridgeUrl', ''));
    const url = apiUrl(base, '/files/' + entry.split('/').map(encodeURIComponent).join('/'));
    const res = await fetch(url, {cache: 'no-store'});
    if (res.ok) return await res.text();
  }
  return '';
}

function appendEditLog(msg) {
  if (!msg) return;
  const logs = Array.isArray(read('editLogs', [])) ? read('editLogs', []).slice() : [];
  logs.push(String(msg));
  if (logs.length > 16) logs.splice(0, logs.length - 16);
  write('editLogs', logs);
}

function extractJsBlock(raw) {
  const s = String(raw || '').trim();
  const match = s.match(/```(?:js|javascript|mjs)?\s*([\s\S]*?)```/i);
  if (match) return match[1].trim();
  // Handle truncated responses (e.g. MAX_TOKENS) with an unclosed opening fence.
  const open = s.match(/^```(?:js|javascript|mjs)?\s*\r?\n([\s\S]*)$/i);
  return open ? open[1].trim() : s;
}

function resolveAnthropicMaxTokens(model) {
  const m = String(model || '').toLowerCase();
  if (/^claude-3-(?:opus|sonnet|haiku)(?:[-@]|$)/.test(m)) return 4096;
  if (/^claude-3[.-]5/.test(m)) return 8192;
  return 12000;
}

function isAbortError(err) {
  return Boolean(err && (err.name === 'AbortError' || /abort/i.test(String(err.message || ''))));
}

function cancelDirectMediaBuild(resetEditing = true) {
  const hadActive = Boolean(directMediaAbort || pendingMediaJob);
  directMediaJobGen += 1;
  if (directMediaAbort) {
    try { directMediaAbort.abort(); } catch { /* ignore */ }
    directMediaAbort = null;
  }
  pendingMediaJob = null;
  if (resetEditing && (hadActive || read('isEditing', false))) {
    pendingImage = null;
    batch(() => {
      write('directPendingImage', '');
      write('isEditing', false);
      write('isLoadingModel', false);
    });
  }
}

function stripYamlFrontmatter(raw) {
  return String(raw || '').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n*/, '').trim();
}

function guessMediaMime(name, fallback) {
  const low = String(name || '').toLowerCase();
  if (low.endsWith('.pdf')) return 'application/pdf';
  if (low.endsWith('.jpg') || low.endsWith('.jpeg')) return 'image/jpeg';
  if (low.endsWith('.webp')) return 'image/webp';
  if (low.endsWith('.gif')) return 'image/gif';
  if (low.endsWith('.png')) return 'image/png';
  return fallback || 'image/png';
}

function dataUrlToBase64(dataUrl) {
  const s = String(dataUrl || '');
  const comma = s.indexOf(',');
  return comma >= 0 ? s.slice(comma + 1) : s;
}

async function entryToBlob(entry) {
  if (entry && entry.file) return entry.file;
  const uri = String((entry && entry.uri) || '').trim();
  if (!uri) throw new Error('Missing file payload for ' + String((entry && entry.name) || 'file'));
  if (/^data:/i.test(uri)) {
    const m = uri.match(/^data:([^;,]+)(?:;[^;,]+)*;base64,([\s\S]+)$/i);
    if (!m) throw new Error('Unsupported data URI for ' + String(entry.name || 'file'));
    return base64ToBlob(m[2], m[1].trim());
  }
  const isBlob = /^blob:/i.test(uri);
  if (!isBlob) {
    let parsed;
    let baseOrigin = '';
    try {
      const base = document.baseURI || window.location.href;
      parsed = new URL(uri, base);
      baseOrigin = new URL(base).origin;
    } catch {
      throw new Error('Invalid file URL for ' + String(entry.name || 'file'));
    }
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.origin !== baseOrigin) {
      throw new Error('File URL must be same-origin or blob: for ' + String(entry.name || 'file'));
    }
  }
  const res = await fetch(uri, isBlob ? {cache: 'no-store'} : {cache: 'no-store', credentials: 'omit'});
  if (!res.ok) throw new Error('Failed to load ' + String(entry.name || 'file') + ' (HTTP ' + res.status + ')');
  return await res.blob();
}

async function prepareDirectMediaPart(entry, remainingBytes) {
  const name = String((entry && entry.name) || 'file');
  const blob = await entryToBlob(entry);
  const rawBytes = Number(blob && blob.size) || 0;
  if (rawBytes <= 0) throw new Error('File ' + name + ' is empty.');
  if (typeof remainingBytes === 'number' && rawBytes > remainingBytes) {
    throw new Error('Direct API attachments exceed the 20 MB limit.');
  }
  const mime = guessMediaMime(name, blob && blob.type);
  if (mime === 'application/pdf') {
    const dataUrl = await readFileAsDataUrl(blob);
    return {name, mimeType: 'application/pdf', base64: dataUrlToBase64(dataUrl), rawBytes};
  }
  try {
    const img = await loadBlobAsImage(blob);
    const w = img.naturalWidth || img.width || 1;
    const h = img.naturalHeight || img.height || 1;
    if (
      Math.max(w, h) <= DIRECT_MEDIA_MAX_IMAGE_EDGE &&
      (mime === 'image/png' || mime === 'image/jpeg' || mime === 'image/webp')
    ) {
      const dataUrl = await readFileAsDataUrl(blob);
      return {name, mimeType: mime, base64: dataUrlToBase64(dataUrl), rawBytes};
    }
    const scale = Math.min(1, DIRECT_MEDIA_MAX_IMAGE_EDGE / Math.max(w, h));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const outMime = mime === 'image/jpeg' ? 'image/jpeg' : 'image/png';
      const dataUrl = outMime === 'image/jpeg' ? canvas.toDataURL('image/jpeg', 0.88) : canvas.toDataURL('image/png');
      return {name, mimeType: outMime, base64: dataUrlToBase64(dataUrl), rawBytes};
    }
  } catch {
    if (mime === 'image/gif') {
      throw new Error('Could not convert ' + name + ' (GIF) to PNG. Please export as PNG or JPEG.');
    }
    // Fall back to raw blob if canvas/Image decoding is unavailable (e.g. test stub).
  }
  if (mime === 'image/gif') {
    throw new Error('Could not convert ' + name + ' (GIF) to PNG. Please export as PNG or JPEG.');
  }
  const dataUrl = await readFileAsDataUrl(blob);
  return {name, mimeType: mime, base64: dataUrlToBase64(dataUrl), rawBytes};
}

async function loadArchSkillGuidance() {
  if (typeof cachedArchSkillText === 'string') return cachedArchSkillText;
  try {
    const res = await fetch(studioAssetUrl('skills/three-live-architecture.md'), {cache: 'no-store'});
    if (!res.ok) return '';
    const text = stripYamlFrontmatter(await res.text());
    cachedArchSkillText = text.length > 16000 ? text.slice(0, 16000) : text;
    return cachedArchSkillText;
  } catch {
    return '';
  }
}

async function callDirectMultimodalLlm(cfg, systemPrompt, turns, signal) {
  const provider = cfg.provider;
  const apiKey = cfg.apiKey;
  if (provider === 'gemini') {
    if (!apiKey) throw new Error('Gemini API key required');
    const model = String(cfg.model || DIRECT_PROVIDER_DEFAULTS.gemini.model).trim();
    const url = resolveGeminiModelEndpoint(cfg, model, true);
    if (!isAllowedDirectEndpoint(url)) throw new Error('Endpoint must be https:// or http://localhost');
    const contents = (turns || []).map((t) => {
      const parts = [];
      for (const p of t.parts || []) {
        parts.push({inlineData: {mimeType: p.mimeType, data: p.base64}});
      }
      if (t.text) parts.push({text: t.text});
      return {role: t.role === 'assistant' ? 'model' : 'user', parts};
    });
    const res = await fetch(url, {
      method: 'POST',
      headers: {'Content-Type': 'application/json', 'x-goog-api-key': apiKey},
      signal,
      body: JSON.stringify({
        systemInstruction: {parts: [{text: systemPrompt}]},
        contents,
        generationConfig: {temperature: 0.2},
      }),
    });
    const raw = await res.text();
    let json = null;
    try { json = JSON.parse(raw); } catch { /* handled below */ }
    if (!res.ok) {
      const msg = (json && json.error && json.error.message) || raw.slice(0, 240) || 'HTTP ' + res.status;
      throw new Error('Gemini HTTP ' + res.status + ': ' + msg);
    }
    const blockReason = json && json.promptFeedback && json.promptFeedback.blockReason;
    if (blockReason && blockReason !== 'BLOCK_REASON_UNSPECIFIED') {
      throw new Error('Gemini blocked the request (' + blockReason + ').');
    }
    const cands = Array.isArray(json && json.candidates) ? json.candidates : [];
    const first = cands[0];
    const finishReason = first && first.finishReason;
    if (finishReason && ['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII'].includes(finishReason)) {
      throw new Error('Gemini stopped generating (' + finishReason + ').');
    }
    const out = [];
    for (const part of (first && first.content && first.content.parts) || []) {
      if (part && !part.thought && typeof part.text === 'string') out.push(part.text);
    }
    const text = out.join('');
    if (!text.trim() && finishReason === 'MAX_TOKENS') {
      throw new Error('Gemini hit the output token limit before producing code.');
    }
    return text;
  }
  if (!isAllowedDirectEndpoint(cfg.endpoint)) {
    throw new Error('Direct API endpoint must use https:// (or http:// on localhost).');
  }
  if (provider === 'anthropic') {
    const headers = {
      'Content-Type': 'application/json',
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    };
    if (apiKey) headers['x-api-key'] = apiKey;
    const messages = (turns || []).map((t) => {
      const blocks = [];
      for (const p of t.parts || []) {
        if (p.mimeType === 'application/pdf') {
          blocks.push({type: 'document', source: {type: 'base64', media_type: 'application/pdf', data: p.base64}});
        } else {
          blocks.push({type: 'image', source: {type: 'base64', media_type: p.mimeType, data: p.base64}});
        }
      }
      if (t.text) blocks.push({type: 'text', text: t.text});
      return {role: t.role === 'assistant' ? 'assistant' : 'user', content: blocks};
    });
    const resolvedModel = cfg.model || DIRECT_PROVIDER_DEFAULTS.anthropic.model;
    const res = await fetch(cfg.endpoint, {
      method: 'POST',
      headers,
      signal,
      body: JSON.stringify({
        model: resolvedModel,
        max_tokens: resolveAnthropicMaxTokens(resolvedModel),
        system: systemPrompt,
        messages,
      }),
    });
    const raw = await res.text();
    let json = null;
    try { json = JSON.parse(raw); } catch { /* handled below */ }
    if (!res.ok) {
      const msg = (json && json.error && json.error.message) || raw.slice(0, 240) || 'HTTP ' + res.status;
      throw new Error('Anthropic HTTP ' + res.status + ': ' + msg);
    }
    return (Array.isArray(json && json.content) ? json.content : [])
      .filter((b) => b && b.type === 'text')
      .map((b) => b.text)
      .join('');
  }
  const headers = {'Content-Type': 'application/json'};
  if (apiKey) headers.Authorization = 'Bearer ' + apiKey;
  const messages = [{role: 'system', content: systemPrompt}];
  for (const t of turns || []) {
    const parts = t.parts || [];
    if (parts.some((p) => p.mimeType === 'application/pdf')) {
      throw new Error('PDF input via Direct API on Web requires Gemini or Anthropic. Export sheets as PNG/JPG or connect a local Bridge.');
    }
    if (parts.length === 0) {
      messages.push({role: t.role === 'assistant' ? 'assistant' : 'user', content: t.text || ''});
    } else {
      const content = [];
      if (t.text) content.push({type: 'text', text: t.text});
      for (const p of parts) {
        content.push({type: 'image_url', image_url: {url: 'data:' + p.mimeType + ';base64,' + p.base64}});
      }
      messages.push({role: t.role === 'assistant' ? 'assistant' : 'user', content});
    }
  }
  const body = {messages, temperature: 0.2, stream: false};
  if (cfg.model) body.model = cfg.model;
  const res = await fetch(cfg.endpoint, {method: 'POST', headers, signal, body: JSON.stringify(body)});
  const raw = await res.text();
  let json = null;
  try { json = JSON.parse(raw); } catch { /* handled below */ }
  if (!res.ok) {
    const msg = (json && json.error && json.error.message) || raw.slice(0, 240) || 'HTTP ' + res.status;
    throw new Error('LLM HTTP ' + res.status + ': ' + msg);
  }
  return String(
    (json && json.choices && json.choices[0] && json.choices[0].message && json.choices[0].message.content) || '',
  );
}

async function captureViewportBase64Png(tl, maxEdge) {
  if (!tl) return '';
  const limit = maxEdge || 768;
  try {
    if (typeof requestAnimationFrame === 'function' && !(typeof document !== 'undefined' && document.hidden)) {
      await Promise.race([
        new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
        new Promise((r) => setTimeout(r, 250)),
      ]);
    }
  } catch {
    // Ignore timer failure.
  }
  if (typeof tl.toBlob === 'function') {
    try {
      const blob = await tl.toBlob({mimeType: 'image/png', scale: 1});
      if (blob && blob.size > 0) {
        return await blobToMaxEdgeBase64(blob, limit);
      }
    } catch {
      // Fall through to toDataURL.
    }
  }
  if (typeof tl.toDataURL === 'function') {
    try {
      const du = tl.toDataURL('image/png');
      if (typeof du === 'string' && /^data:image\//i.test(du)) {
        const b64 = dataUrlToBase64(du);
        try {
          return await blobToMaxEdgeBase64(base64ToBlob(b64, 'image/png'), limit);
        } catch {
          return b64;
        }
      }
    } catch {
      // Visual refinement is best-effort if the viewer cannot read back pixels.
    }
  }
  return '';
}

async function prepareViewportForDirectMedia(tl, label, scriptNameOverride) {
  refreshCurrentLocalNavSnapshot();
  cancelSafetyReveal();
  localOverrideSession = true;
  lastViewerConfig = null;
  userTouchedMood = false;
  write('viewMood', '');
  write('timeOfDayExpr', '');
  loadedDemoId = '';
  loadedDemoSource = '';
  activeModelConfigUrl = '';
  queuedReplayPatches = [];
  activeBridgePendingPatches = [];
  sceneBookmarkNames = [];
  savedBookmarks = [];
  lastCameraTarget = '';
  sceneDefaultTarget = '';
  lastWalkPitchDeg = NaN;
  activeExplicitConfig = null;
  activeExplicitTitle = false;
  activeExplicitSubtitle = false;
  activeSceneThreeLiveApplied = false;
  resetViewState(false);
  applyViewerAttrs(null, null, false);
  clearCameraAttrs();
  clearSelection();
  if (tl && typeof tl.removeAttribute === 'function') {
    for (const attr of ['src', 'scenesrc', 'code']) {
      if (typeof tl.hasAttribute !== 'function' || tl.hasAttribute(attr)) {
        tl.removeAttribute(attr);
      }
    }
  }
  const stem = String(label || 'scene').replace(/\.[^.]+$/, '') || 'scene';
  const scriptName = scriptNameOverride || stem + '.js';
  batch(() => {
    write('modelUrl', '');
    write('inlineCode', '');
    write('title', stem);
    write('subtitle', '');
    write('activeDemoId', '');
    write('entryFile', scriptName);
    write('modelFile', '');
    write('modelBytesLabel', '');
    write('compileMsLabel', '');
    write('files', []);
    write('refFiles', []);
    write('sourceFiles', []);
    write('exportsList', []);
    write('extraExportsList', []);
    write('primaryGlbExportUrl', '');
    write('primaryGlbSizeLabel', '');
    write('explicitLayersFromBridge', false);
    applyLayerState([], [], '', '');
    write('hasChecks', false);
    write('checksSummary', '');
    write('checksItems', []);
    write('hasBookmarks', false);
    write('bookmarkNames', []);
    write('savedBookmarkCount', 0);
    write('defaultCameraOrbit', '');
    write('defaultCameraTarget', '');
    write('defaultMinFieldOfView', '');
    write('defaultMaxFieldOfView', '');
    write('defaultFieldOfView', '');
    write('pinnedCameraOrbit', '');
    write('pinnedCameraTarget', '');
    write('minFieldOfView', '');
    write('maxFieldOfView', '');
    write('fieldOfView', '');
    write('minCameraOrbit', '');
    write('maxCameraOrbit', '');
    write('navigation', 'orbit');
    write('activeBookmark', '');
    write('viewerBookmarkName', '');
    write('cameraLensShift', 0);
    write('hiddenMeshList', []);
    write('hiddenMeshesStr', '');
    write('canShareLink', true);
    write('hasModel', true);
  });
  updateBackendStatus();
  // Flush Aether's MutationObserver before executeScript/compileFromImage so
  // `scenesrc=""` / `code=""` cannot clear the freshly compiled scene afterward.
  await Promise.resolve();
}

function finalizeDirectMediaScene(code, label, summary) {
  revokeSceneBlobUrls();
  activeDirectSource = code;
  resetLocalVersions('code', code, summary || 'From ' + label);
  batch(() => {
    write('directPendingImage', '');
    write('isEditing', false);
    write('isLoadingModel', false);
    write('promptText', '');
  });
  pushLocalNavEntry();
}

async function runDirectMediaBuild(cfg, tl, job, prompt) {
  const myGen = ++directMediaJobGen;
  const ac = typeof AbortController === 'function' ? new AbortController() : null;
  directMediaAbort = ac;
  const signal = ac ? ac.signal : undefined;
  try {
  const items = Array.isArray(job && job.items) ? job.items : [];
  const workflow = job && job.workflow === 'architecture' ? 'architecture' : 'general';
  const isPromptOnly = Boolean(job && job.isPromptOnly);
  const trimmedPrompt = String(prompt || '').trim();
  const mediaParts = [];
  if (isPromptOnly) {
    if (!trimmedPrompt) throw new Error('Describe the 3D scene you want to generate first.');
  } else {
    if (items.length === 0) throw new Error('No reference files selected');
    if (items.length > MAX_DIRECT_MEDIA_FILES) {
      throw new Error('Direct API supports up to ' + MAX_DIRECT_MEDIA_FILES + ' files at once.');
    }
    setEditStep('Preparing ' + items.length + ' reference file' + (items.length === 1 ? '' : 's') + '...', 'running');
    let totalBytes = 0;
    for (const it of items) {
      const part = await prepareDirectMediaPart(it, MAX_DIRECT_MEDIA_TOTAL_BYTES - totalBytes);
      totalBytes += part.rawBytes;
      mediaParts.push(part);
    }
    if (myGen !== directMediaJobGen) return;
  }

  let systemPrompt = isPromptOnly ? DIRECT_PROMPT_SYSTEM_PROMPT : DIRECT_MEDIA_SYSTEM_PROMPT;
  if (workflow === 'architecture') {
    const skillText = await loadArchSkillGuidance();
    if (myGen !== directMediaJobGen) return;
    if (skillText) {
      systemPrompt +=
        '\n\nFollow this architectural modeling specification. Note: `CDHelpers` is not preloaded in the Direct browser sandbox, so use native `THREE.Architecture` / `THREE.Interior` / `THREE.Furniture` / `THREE.Landscape` APIs directly and keep dimension-chain checks inline.\n\n' +
        skillText;
      appendEditLog('Loaded three-live-architecture guide (' + skillText.length + ' chars)');
    }
  }

  const initialUserText = isPromptOnly
    ? trimmedPrompt
    : 'Reference file(s):\n' +
      items.map((e, i) => (i + 1) + '. ' + e.name).join('\n') +
      '\n\n' +
      (trimmedPrompt || (workflow === 'architecture' ? DEFAULT_ARCH_PROMPT : 'Build a detailed 3D scene matching these reference file(s).'));

  const label = isPromptOnly
    ? slugFromPrompt(trimmedPrompt)
    : job && job.isSampleAdu
      ? 'pacific_adu'
      : items.length === 1
        ? items[0].name
        : items.length + '_references';
  const summary = isPromptOnly
    ? (workflow === 'architecture' ? 'Architecture prompt: ' : 'Prompt: ') + trimmedPrompt.slice(0, 56)
    : (workflow === 'architecture' ? 'Architecture draft from ' : 'From ') +
      (items.length === 1 ? items[0].name : items.length + ' files');
  const scriptName = label.replace(/\.[^.]+$/, '') + '.js';

  const prevSnap = captureSceneSnapshot();
  setEditStep(
    'Generating ' + (workflow === 'architecture' ? 'architecture ' : '') + '3D scene via ' + cfg.label + '...',
    'running',
  );
  const turns = [{role: 'user', text: initialUserText, parts: mediaParts}];
  let reply;
  try {
    reply = await callDirectMultimodalLlm(cfg, systemPrompt, turns, signal);
  } catch (err) {
    if (myGen !== directMediaJobGen || isAbortError(err)) return;
    throw err;
  }
  if (myGen !== directMediaJobGen) return;
  let code = extractJsBlock(reply);
  if (!code) throw new Error('Model returned an empty script');

  await prepareViewportForDirectMedia(tl, label, scriptName);
  if (myGen !== directMediaJobGen) return;
  if (typeof tl.setAttribute === 'function') tl.setAttribute('allow-client-scripts', '');
  const tryCompile = async (src) => {
    if (typeof tl.executeScript !== 'function') throw new Error('Viewer executeScript unavailable');
    suppressDirectMediaCompileToast = true;
    try {
      await tl.executeScript(src);
    } finally {
      suppressDirectMediaCompileToast = false;
    }
  };

  let compileErr = null;
  for (let attempt = 0; attempt <= DIRECT_MEDIA_REPAIR_TURNS; attempt++) {
    setEditStep(attempt === 0 ? 'Compiling draft...' : 'Repairing compile error...', 'running');
    try {
      await tryCompile(code);
      compileErr = null;
      break;
    } catch (err) {
      compileErr = err && err.message ? err.message : String(err);
      appendEditLog('Compile error: ' + compileErr);
      if (attempt >= DIRECT_MEDIA_REPAIR_TURNS) break;
      turns.push(
        {role: 'assistant', text: reply, parts: []},
        {
          role: 'user',
          text:
            'The script failed to compile with:\n' +
            compileErr +
            '\nFix the error and reply with ONLY the complete corrected ```js code block.',
          parts: [],
        },
      );
      try {
        reply = await callDirectMultimodalLlm(cfg, systemPrompt, turns, signal);
      } catch (rErr) {
        if (myGen !== directMediaJobGen || isAbortError(rErr)) return;
        throw rErr;
      }
      if (myGen !== directMediaJobGen) return;
      const repaired = extractJsBlock(reply);
      if (!repaired || repaired.trim() === code.trim()) break;
      code = repaired;
    }
  }
  if (myGen !== directMediaJobGen) return;
  if (compileErr) {
    restoreSceneSnapshot(prevSnap);
    throw new Error('Generated script failed to compile: ' + compileErr);
  }

  let bestCode = code;
  let visualUsed = 0;
  for (let v = 1; v <= DIRECT_MEDIA_VISUAL_TURNS; v++) {
    setEditStep('Visual check ' + v + '/' + DIRECT_MEDIA_VISUAL_TURNS + '...', 'running');
    const shotB64 = await captureViewportBase64Png(tl, 768);
    if (myGen !== directMediaJobGen) return;
    if (!shotB64) break;
    const critiqueText = isPromptOnly
      ? 'Visual refinement pass ' +
        v +
        ' of ' +
        DIRECT_MEDIA_VISUAL_TURNS +
        '. The attached image is the current rendered 3D viewport for the script below. Compare it carefully against the requested scene description for silhouette, proportions, key details, materials, lighting, and camera framing.\nRequested scene:\n' +
        trimmedPrompt +
        '\n\nIf it already matches well with no meaningful fixes needed, reply with ONLY: NO_CHANGES\n' +
        'Otherwise, reply with ONLY the complete updated ```js code block.\n\nCurrent script:\n```js\n' +
        bestCode +
        '\n```'
      : 'Visual refinement pass ' +
        v +
        ' of ' +
        DIRECT_MEDIA_VISUAL_TURNS +
        '. The last attached image is the current rendered 3D viewport for the script below. Compare it carefully against the original reference file(s) for silhouette, proportions, roof/openings, layout, materials, and camera framing.\n' +
        'If it already matches well with no meaningful fixes needed, reply with ONLY: NO_CHANGES\n' +
        'Otherwise, reply with ONLY the complete updated ```js code block.\n\nCurrent script:\n```js\n' +
        bestCode +
        '\n```';
    setEditStep('Refining scene (' + v + '/' + DIRECT_MEDIA_VISUAL_TURNS + ')...', 'running');
    let vReply = '';
    try {
      vReply = await callDirectMultimodalLlm(
        cfg,
        systemPrompt,
        [{role: 'user', text: critiqueText, parts: mediaParts.concat([{name: 'viewport.png', mimeType: 'image/png', base64: shotB64}])}],
        signal,
      );
    } catch (err) {
      if (myGen !== directMediaJobGen || isAbortError(err)) return;
      appendEditLog('Visual pass ' + v + ' skipped: ' + ((err && err.message) || String(err)));
      break;
    }
    if (myGen !== directMediaJobGen) return;
    if (/^\s*NO_CHANGES\.?\s*$/i.test(vReply)) {
      appendEditLog('Visual pass ' + v + ': no changes needed');
      break;
    }
    let cand = extractJsBlock(vReply);
    if (!cand || cand.trim() === bestCode.trim()) break;
    let candErr = null;
    try {
      await tryCompile(cand);
    } catch (err) {
      candErr = err && err.message ? err.message : String(err);
      appendEditLog('Visual pass ' + v + ' compile error: ' + candErr);
      try {
        const rep = await callDirectMultimodalLlm(
          cfg,
          systemPrompt,
          [
            {role: 'user', text: critiqueText, parts: mediaParts.concat([{name: 'viewport.png', mimeType: 'image/png', base64: shotB64}])},
            {role: 'assistant', text: vReply, parts: []},
            {
              role: 'user',
              text: 'That updated script failed to compile with:\n' + candErr + '\nFix it and reply with ONLY the complete ```js code block.',
              parts: [],
            },
          ],
          signal,
        );
        if (myGen !== directMediaJobGen) return;
        const fixed = extractJsBlock(rep);
        if (fixed && fixed.trim() !== bestCode.trim()) {
          await tryCompile(fixed);
          cand = fixed;
          candErr = null;
        }
      } catch (repErr) {
        if (myGen !== directMediaJobGen || isAbortError(repErr)) return;
        candErr = (repErr && repErr.message) || String(repErr);
      }
    }
    if (candErr) {
      try { await tryCompile(bestCode); } catch { /* keep viewer alive */ }
      break;
    }
    bestCode = cand;
    visualUsed = v;
  }
  if (myGen !== directMediaJobGen) return;

  finalizeDirectMediaScene(bestCode, label, summary);
  setEditStep(
    'Generated' + (visualUsed > 0 ? ' (' + visualUsed + ' visual pass' + (visualUsed === 1 ? '' : 'es') + ')' : ''),
    'done',
  );
  showToast(
    isPromptOnly
      ? 'Generated 3D scene from prompt'
      : 'Generated 3D scene from ' + (items.length === 1 ? items[0].name : items.length + ' reference files'),
  );
  } catch (err) {
    if (myGen !== directMediaJobGen || isAbortError(err)) return;
    throw err;
  } finally {
    if (directMediaAbort === ac) directMediaAbort = null;
  }
}

async function runDirectEdit(prompt, selections, speedMode, directMediaJobOverride) {
  const cfg = getDirectConfig();
  if (!isDirectConfigured(cfg)) {
    write('backendModalOpen', true);
    showToast('Configure your Direct API provider, endpoint, and key first.');
    return;
  }
  const tl = document.querySelector('three-live');
  const bundle = window.ThreeLiveBundle;
  const activeJob = directMediaJobOverride || pendingMediaJob;
  if (!tl || (!activeJob && !bundle)) {
    showToast('3D viewer is still initializing.');
    return;
  }
  cancelDirectMediaBuild(false);

  batch(() => {
    write('isEditing', true);
    write('editError', '');
    write('editSteps', []);
    write('editLogs', []);
  });

  const provider = buildDirectProvider(cfg, {
    onProgress: (p) => {
      if (p && p.chars > 0) {
        updateRunningStep(
          (p.phase === 'thinking' ? 'Thinking... ' : 'Generating... ') + p.chars + ' chars',
        );
      }
    },
    onStatus: (msg) => appendEditLog(msg),
  });

  try {
    if (activeJob) {
      await runDirectMediaBuild(cfg, tl, activeJob, prompt);
      return;
    }
    if (pendingImage) {
      const imgName = pendingImage.name;
      const imgDataUrl = pendingImage.dataUrl;
      pendingImage = null;
      if (!bundle || typeof bundle.compileFromImage !== 'function' || !/\.(png|jpe?g|webp)$/i.test(imgName)) {
        const blob = await entryToBlob({name: imgName, uri: imgDataUrl});
        await runDirectMediaBuild(cfg, tl, {items: [{name: imgName, file: blob, isPdf: false}], workflow: 'general'}, prompt);
        return;
      }
      const prevSnap = captureSceneSnapshot();
      const myGen = ++directMediaJobGen;
      setEditStep('Generating 3D scene from ' + imgName + '...', 'running');
      await prepareViewportForDirectMedia(tl, imgName);
      if (myGen !== directMediaJobGen) return;
      if (typeof tl.setAttribute === 'function') tl.setAttribute('allow-client-scripts', '');
      const onImgProgress = (ev) => {
        const d = (ev && ev.detail) || {};
        const total = Number(d.totalVisualTurns) || DIRECT_MEDIA_VISUAL_TURNS;
        if (d.phase === 'compile') {
          setEditStep('Compiled draft — refining visually (1/' + total + ')...', 'running');
          appendEditLog('Initial compile complete; starting ' + total + ' visual refinement pass(es)');
        } else if (d.phase === 'visual') {
          const turn = Number(d.turn) || 1;
          setEditStep(
            'Visual refinement ' + turn + '/' + total + '...',
            turn < total ? 'running' : 'done',
          );
          appendEditLog('Completed visual refinement pass ' + turn + '/' + total);
        }
      };
      if (typeof tl.addEventListener === 'function') {
        tl.addEventListener('three-live-image-progress', onImgProgress);
      }
      let result;
      try {
        result = await bundle.compileFromImage(tl, imgDataUrl, {
          provider,
          prompt,
          visualTurns: DIRECT_MEDIA_VISUAL_TURNS,
        });
      } catch (err) {
        if (myGen !== directMediaJobGen) return;
        restoreSceneSnapshot(prevSnap);
        throw err;
      } finally {
        if (typeof tl.removeEventListener === 'function') {
          tl.removeEventListener('three-live-image-progress', onImgProgress);
        }
      }
      if (myGen !== directMediaJobGen) return;
      if (!result || !result.applied) {
        restoreSceneSnapshot(prevSnap);
        throw new Error((result && result.error) || 'Image-to-3D generation failed');
      }
      finalizeDirectMediaScene(result.code, imgName, 'From ' + imgName);
      setEditStep('Generated from image', 'done');
      showToast('Generated 3D scene from ' + imgName);
      return;
    }

    const source = await resolveCurrentSource();
    const hasSource = Boolean(source && source.trim());
    const hasModel = Boolean(read('hasModel', false));
    const tier = classifyEditTier(prompt, selections, speedMode, hasSource);

    if (tier === 'tier1' && hasModel) {
      setEditStep('Planning fast patch...', 'running');
      const selLines = selections.map(
        (s) => '- ' + s.mesh + ' at (' + Number(s.hitX).toFixed(3) + ', ' + Number(s.hitY).toFixed(3) + ', ' + Number(s.hitZ).toFixed(3) + ')',
      );
      const userMsg = [
        'Request: ' + prompt,
        selLines.length ? 'Selected meshes:\n' + selLines.join('\n') : 'No mesh selected (whole scene).',
      ].join('\n\n');
      let patch = null;
      let patchErr = null;
      try {
        const rawReply = await provider.complete({
          messages: [
            {role: 'system', content: TIER1_PATCH_SYSTEM_PROMPT},
            {role: 'user', content: userMsg},
          ],
        });
        patch = parsePatchJson(rawReply);
      } catch (e) {
        patchErr = e;
      }

      if (patch) {
        setEditStep('Applying ' + patch.op + ' patch...', 'running');
        const receipt = await dispatchSceneEdit({...patch, autoAccept: true});
        if (receipt && receipt.applied) {
          localPatchUndoDepth = Number(receipt.undoDepth) || localPatchUndoDepth + 1;
          const summary = patch.summary || prompt.slice(0, 64);
          if (isBridgeProjectActive()) {
            setEditStep('Saving patch snapshot...', 'running');
            const base = normalizeBaseUrl(read('bridgeUrl', ''));
            try {
              const pRes = await fetch(apiUrl(base, '/project/patches'), {
                method: 'POST',
                headers: {'Content-Type': 'application/json'},
                body: JSON.stringify({...patch, summary}),
              });
              if (pRes.ok) {
                const pJson = await pRes.json();
                if (pJson && pJson.project && Array.isArray(pJson.project.versions)) {
                  const mapped = pJson.project.versions.map((v, idx, arr) => ({
                    id: v.id,
                    label: v.label || v.id,
                    parentId: v.parentId !== undefined ? (v.parentId || null) : (idx > 0 ? arr[idx - 1].id : null),
                    summary: v.summary || '',
                    glbUrl: v.glbUrl ? apiUrl(base, v.glbUrl) : '',
                    active: Boolean(v.active),
                  }));
                  const files = (Array.isArray(pJson.project.files) ? pJson.project.files : []).map((f) => ({
                    path: f.path,
                    name: f.name,
                    kind: f.kind,
                    bytes: f.bytes || 0,
                    sizeLabel: formatBytes(f.bytes || 0),
                    url: apiUrl(base, f.url),
                  }));
                  activeBridgePendingPatches = Array.isArray(pJson.project.pendingPatches)
                    ? pJson.project.pendingPatches.map((p) => JSON.stringify(p))
                    : [];
                  const nextActiveId = pJson.project.activeVersionId || '';
                  const historyState = buildHistoryState(mapped, nextActiveId);
                  batch(() => {
                    write('files', files);
                    write('refFiles', files.filter((f) => f.kind === 'reference'));
                    write('sourceFiles', files.filter((f) => f.kind === 'source'));
                    write('versions', mapped);
                    write('historyItems', historyState.historyItems);
                    write('activeVersionId', nextActiveId);
                    write('activeVersionLabel', historyState.activeVersionLabel);
                    write('historyOpen', false);
                    write('canUndo', Boolean(resolveUndoTargetId(mapped)) || localPatchUndoDepth > 0);
                  });
                }
              }
            } catch {
              // Keep live preview even if persistence fails; user still has undo.
            }
          } else {
            pushLocalVersion('patch', null, summary, patch);
          }
          if (patch.op === 'remove') {
            const removed = new Set(
              (Array.isArray(patch.targets) ? patch.targets : patch.target ? [patch.target] : []).map(String),
            );
            const curSels = Array.isArray(read('selections', [])) ? read('selections', []) : [];
            const remaining = curSels.filter((s) => !removed.has(String(s.mesh)));
            if (remaining.length !== curSels.length) applySelection(remaining);
          }
          setEditStep('Applied fast patch', 'done');
          batch(() => {
            write('isEditing', false);
            write('promptText', '');
          });
          showToast('Fast patch applied: ' + summary);
          return;
        }
        patchErr = new Error((receipt && receipt.error) || 'Fast patch was rejected');
      }

      if (speedMode === 'fast' || !hasSource) {
        throw patchErr || new Error('Fast patch failed');
      }
      setEditStep('Falling back to full edit...', 'running');
    }

    if (!hasSource) {
      throw new Error('Open a .js scene script for full edits, or switch Speed to Fast for .glb patches.');
    }

    if (typeof bundle.editScene !== 'function') {
      throw new Error('three-live-ai editScene unavailable in viewer bundle');
    }
    setEditStep('Editing scene via ' + cfg.label + '...', 'running');
    if (typeof tl.setAttribute === 'function') tl.setAttribute('allow-client-scripts', '');
    const cam = captureLiveCamera();
    const result = await bundle.editScene(tl, prompt, {
      provider,
      source,
      selection: selections.map((s) => s.mesh),
    });
    if (!result || !result.applied) {
      throw new Error((result && result.error) || 'Scene edit failed validation');
    }
    activeDirectSource = result.code;
    localPatchUndoDepth = 0;
    let syncedToBridge = false;
    if (isBridgeProjectActive()) {
      setEditStep('Saving updated script to bridge...', 'running');
      const base = normalizeBaseUrl(read('bridgeUrl', ''));
      const targetPath = String(read('entryFile', '') || '').trim() || 'scene.js';
      const targetName = targetPath.split('/').pop() || 'scene.js';
      try {
        const upRes = await fetch(apiUrl(base, '/project/files?rebuild=1'), {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({
            rebuild: true,
            summary: prompt.slice(0, 72),
            files: [
              {
                path: targetPath,
                name: targetName,
                kind: 'source',
                content: result.code,
                activate: true,
              },
            ],
          }),
        });
        if (upRes.ok) {
          const upJson = await upRes.json();
          if (upJson && upJson.project) {
            applyProject(upJson.project, base, true);
            syncedToBridge = true;
          }
        }
      } catch {
        // Keep hot-swapped preview even if bridge persistence fails.
      }
      if (!syncedToBridge) {
        // Clear stale modelUrl so restoring v1 sees nextUrl !== prevUrl and reloads cleanly.
        write('modelUrl', '');
      }
    } else {
      if (localVersions.length === 0) resetLocalVersions('code', source, 'Initial script');
      pushLocalVersion('code', result.code, prompt.slice(0, 64));
    }
    // Note: when not synced to a rebuilt bridge GLB, editScene() already
    // hot-swapped result.code into `tl` without overwriting inlineCode.
    batch(() => {
      if (cam.orbit) write('pinnedCameraOrbit', cam.orbit);
      if (cam.target) write('pinnedCameraTarget', cam.target);
      write('hasModel', true);
      write('isEditing', false);
      write('promptText', '');
    });
    setEditStep('Updated scene', 'done');
    showToast(
      isBridgeProjectActive() && !syncedToBridge
        ? 'Scene updated locally (bridge rebuild unavailable)'
        : 'Scene updated via ' + cfg.label,
    );
  } catch (err) {
    setEditStep('Failed', 'error');
    batch(() => {
      if (!pendingImage && !pendingMediaJob) write('directPendingImage', '');
      write('isEditing', false);
      write('editError', err && err.message ? err.message : String(err));
    });
  }
}

export default {
  'studio.init': {
    run: () => {
      if (initialized) return;
      initialized = true;

      const savedUrl = loadPref('bridgeUrl', '');
      const savedMode = loadPref('backendMode', 'bridge');
      const savedSetupRunner = normalizeSetupRunner(loadPref('bridgeSetupRunner', 'antigravity'));
      const crossOriginHost = isHostedCrossOrigin();
      const initialBridgeUrl = savedUrl || (crossOriginHost ? 'http://127.0.0.1:4310' : '');
      const isMobileUa = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || '');
      const isHeadsetUa = /OculusBrowser|Quest|Pico|VisionOS|Android XR/i.test(navigator.userAgent || '');
      batch(() => {
        write('bridgeUrl', initialBridgeUrl);
        write('backendMode', savedMode);
        write('bridgeSetupRunner', savedSetupRunner);
        write('directProvider', loadPref('directProvider', 'gemini'));
        write('directEndpoint', loadPref('directEndpoint', ''));
        write('directModel', loadPref('directModel', 'gemini-2.5-flash'));
        write('directImageModel', loadPref('directImageModel', ''));
        write('directApiKey', loadPref('directApiKey', ''));
        write('photoProvider', normalizePhotoProvider(loadPref('photoProvider', '')));
        write('photoImageModel', loadPref('photoImageModel', ''));
        write('photoApiKey', loadPref('photoApiKey', ''));
        write('editSpeedMode', loadPref('editSpeedMode', 'auto'));
        write('arAvailable', isMobileUa);
        write('xrDevice', isHeadsetUa ? 'headset' : isMobileUa ? 'phone' : 'desktop');
        write('arPill', true);
        write('arIsStill', /iPhone|iPad|iPod/i.test(navigator.userAgent || ''));
        write('solarDate', localIsoDate());
        write('solarTz', localTzOffsetHours());
        write('timeOfDayLabel', formatHour(read('timeOfDay', DEFAULT_TIME_OF_DAY)));
      });
      refreshBridgeSetupUi(savedSetupRunner, initialBridgeUrl);
      const enableArIfSupported = () => {
        const tl = document.querySelector('three-live');
        if (tl) tl.setAttribute('ar', '');
      };
      if (isMobileUa && !isHeadsetUa) {
        enableArIfSupported();
      } else if (navigator.xr && typeof navigator.xr.isSessionSupported === 'function') {
        const supports = (mode) => navigator.xr.isSessionSupported(mode).catch(() => false);
        Promise.all([supports('immersive-ar'), supports('immersive-vr')]).then(([ar, vr]) => {
          if (!ar && !vr) return;
          // A desktop browser with a headset attached behaves like the headset.
          batch(() => {
            write('arAvailable', true);
            write('xrDevice', 'headset');
            write('xrEnterLabel', ar ? 'Enter AR' : 'Enter VR');
          });
          enableArIfSupported();
        });
      }
      updateBackendStatus();
      syncPhotoStageLayout(0, 0);

      window.addEventListener('resize', () => {
        if (read('photoOpen', false) || read('photoMode', false)) {
          syncPhotoStageLayout();
        }
      });

      window.addEventListener('dragenter', (e) => {
        e.preventDefault();
        dragDepth++;
        write('isDraggingFile', true);
      });
      window.addEventListener('dragover', (e) => {
        e.preventDefault();
      });
      window.addEventListener('dragleave', () => {
        dragDepth = Math.max(0, dragDepth - 1);
        if (dragDepth === 0) write('isDraggingFile', false);
      });
      window.addEventListener('drop', (e) => {
        e.preventDefault();
        dragDepth = 0;
        write('isDraggingFile', false);
        const list = e.dataTransfer && e.dataTransfer.files ? Array.from(e.dataTransfer.files) : [];
        if (list.length > 0 && !read('createMediaBusy', false)) {
          const mapped = list.map((file) => ({name: file.name, file}));
          const onlyMedia = mapped.every((it) => /\.(png|jpe?g|webp|gif|pdf)$/i.test(it.name));
          if (read('createModalOpen', false)) {
            const tab = String(read('createTab', 'open'));
            if (tab === 'media' || onlyMedia) {
              queueCreateMediaEntries(mapped.filter((it) => /\.(png|jpe?g|webp|gif|pdf)$/i.test(it.name)));
              write('createTab', 'media');
            } else {
              void handleCreateOpenPicked(mapped);
            }
          } else if (!read('hasModel', false) && onlyMedia) {
            queueCreateMediaEntries(mapped);
            batch(() => {
              write('createModalIntent', 'create');
              write('createTab', 'media');
              write('createError', '');
              write('createModalOpen', true);
            });
          } else {
            void uploadOrOpenEntries(mapped);
          }
        }
      });

      window.addEventListener(
        'pointerdown',
        (e) => {
          if (read('layersOpen', false)) {
            const target = e.target;
            const insideLayers =
              target && typeof target.closest === 'function' && Boolean(target.closest('#studio_layers_hud'));
            if (!insideLayers) {
              write('layersOpen', false);
            }
          }
          lastPointerMods = {
            shift: Boolean(e.shiftKey),
            ctrl: Boolean(e.ctrlKey),
            meta: Boolean(e.metaKey),
            at: performance.now(),
          };
          lastPointerDown = {
            x: e.clientX,
            y: e.clientY,
            button: e.button,
            onViewport: isViewportEvent(e),
          };
        },
        true,
      );
      window.addEventListener(
        'pointerup',
        (e) => {
          const now = performance.now();
          lastPointerMods = {
            shift: Boolean(e.shiftKey),
            ctrl: Boolean(e.ctrlKey),
            meta: Boolean(e.metaKey),
            at: now,
          };
          const down = lastPointerDown;
          lastPointerDown = null;
          if (!down || !down.onViewport || down.button !== 0) return;
          const dist = Math.hypot(e.clientX - down.x, e.clientY - down.y);
          const isMulti = Boolean(e.shiftKey || e.ctrlKey || e.metaKey);
          if (dist < 5 && !isMulti) {
            setTimeout(() => {
              if (lastMeshClickAt < now) {
                clearSelection();
              }
            }, 30);
          }
        },
        true,
      );
      window.addEventListener(
        'click',
        (e) => {
          lastPointerMods = {
            shift: Boolean(e.shiftKey),
            ctrl: Boolean(e.ctrlKey),
            meta: Boolean(e.metaKey),
            at: performance.now(),
          };
        },
        true,
      );

      window.addEventListener('keydown', (e) => {
        if (e.isComposing) return;
        const targetEl = e.target;
        if (
          e.key === 'Enter' &&
          !e.shiftKey &&
          targetEl &&
          targetEl.id === 'studio_photo_tweak_input' &&
          read('photoOpen', false) &&
          read('photoCanPhotoreal', false)
        ) {
          e.preventDefault();
          if (!read('photoRendering', false) && !read('photoBusy', false)) {
            const fn = aether() && aether().host;
            if (typeof fn === 'function') {
              fn('studio.photorealRender', {
                tweak: String(targetEl.value !== undefined ? targetEl.value : read('photoTweak', '')),
                prompt: String(read('photoScenePrompt', '')),
              });
            }
          }
          return;
        }
        if (
          e.key === 'Enter' &&
          (e.metaKey || e.ctrlKey) &&
          targetEl &&
          targetEl.id === 'studio_prompt_input' &&
          read('drawerOpen', false) &&
          String(read('activeTab', 'edit')) === 'edit' &&
          !read('isEditing', false)
        ) {
          e.preventDefault();
          if (typeof targetEl.value === 'string') write('promptText', targetEl.value);
          const fn = aether() && aether().host;
          if (typeof fn === 'function') fn('studio.sendEdit', {});
          return;
        }
        if (
          e.key === 'Enter' &&
          !e.shiftKey &&
          targetEl &&
          targetEl.id === 'studio_create_url_input' &&
          read('createModalOpen', false) &&
          !read('createUrlBusy', false)
        ) {
          e.preventDefault();
          const val = String(targetEl.value !== undefined ? targetEl.value : read('createUrl', ''));
          write('createUrl', val);
          const fn = aether() && aether().host;
          if (typeof fn === 'function') fn('studio.openFromUrl', {url: val});
          return;
        }
        if (
          (e.metaKey || e.ctrlKey) &&
          e.key === 'Enter' &&
          targetEl &&
          targetEl.id === 'studio_create_prompt_input' &&
          read('createModalOpen', false) &&
          !read('createPromptBusy', false)
        ) {
          e.preventDefault();
          const val = String(targetEl.value !== undefined ? targetEl.value : read('createPromptText', ''));
          write('createPromptText', val);
          const fn = aether() && aether().host;
          if (typeof fn === 'function') {
            fn('studio.submitCreateFromPrompt', {prompt: val});
          }
          return;
        }
        if (
          (e.metaKey || e.ctrlKey) &&
          (e.key === 'Enter' || (e.key && e.key.toLowerCase() === 's')) &&
          targetEl &&
          targetEl.id === 'studio_create_paste_input' &&
          read('createModalOpen', false) &&
          !read('createPasteBusy', false)
        ) {
          e.preventDefault();
          const val = String(targetEl.value !== undefined ? targetEl.value : read('createPasteCode', ''));
          write('createPasteCode', val);
          const fn = aether() && aether().host;
          if (typeof fn === 'function') {
            fn('studio.compilePastedScript', {code: val, filename: String(read('createPasteFilename', 'scene.js'))});
          }
          return;
        }
        if (
          (e.metaKey || e.ctrlKey) &&
          (e.key === 'Enter' || (e.key && e.key.toLowerCase() === 's')) &&
          targetEl &&
          targetEl.id === 'studio_script_modal_input' &&
          read('scriptModalOpen', false) &&
          !read('scriptModalBusy', false)
        ) {
          e.preventDefault();
          const val = String(targetEl.value !== undefined ? targetEl.value : read('scriptModalCode', ''));
          write('scriptModalCode', val);
          if (val !== String(read('scriptModalOriginal', '')) || read('scriptModalError', '')) {
            const fn = aether() && aether().host;
            if (typeof fn === 'function') {
              fn('studio.recompileScript', {
                code: val,
                path: String(read('scriptModalPath', '') || read('entryFile', 'scene.js')),
              });
            }
          }
          return;
        }
        const tag = targetEl && targetEl.tagName ? String(targetEl.tagName).toLowerCase() : '';
        const typing = tag === 'input' || tag === 'textarea' || tag === 'select' || Boolean(e.target && e.target.isContentEditable);
        if ((e.metaKey || e.ctrlKey) && e.key && e.key.toLowerCase() === 'k') {
          const open = Boolean(read('drawerOpen', false));
          const tab = String(read('activeTab', 'edit'));
          if (!open && !read('hasModel', false)) {
            if (!read('createModalOpen', false) && !read('backendModalOpen', false)) {
              e.preventDefault();
              const fn = aether() && aether().host;
              if (typeof fn === 'function') fn('studio.openCreateDialog', {intent: 'create', tab: 'prompt'});
            }
            return;
          }
          e.preventDefault();
          if (open && tab === 'edit') {
            write('drawerOpen', false);
            clearSelection();
          } else {
            batch(() => {
              write('drawerOpen', true);
              write('activeTab', 'edit');
            });
          }
          return;
        }
        if (!typing && !e.metaKey && !e.ctrlKey && !e.altKey && (e.key === 'i' || e.key === 'I')) {
          const open = Boolean(read('drawerOpen', false));
          const tab = String(read('activeTab', 'edit'));
          if (!open && !read('hasModel', false)) return;
          e.preventDefault();
          clearSelection();
          if (open && tab === 'inspect') {
            write('drawerOpen', false);
          } else {
            batch(() => {
              write('drawerOpen', true);
              write('activeTab', 'inspect');
              write('historyOpen', false);
            });
          }
          return;
        }
        if (e.key === 'Escape') {
          if (e.defaultPrevented) return;
          if (read('backendModalOpen', false)) {
            batch(() => {
              write('backendModalTab', '');
              write('backendModalNotice', '');
              write('backendModalContext', '');
              write('backendModalOpen', false);
            });
          } else if (read('scriptModalOpen', false)) {
            closeScriptModal();
          } else if (read('createModalOpen', false)) {
            closeCreateDialog();
          } else if (read('photoOpen', false)) {
            if (read('photoMode', false)) reframePhoto();
            else write('photoOpen', false);
          } else if (read('frameSaveOpen', false)) {
            write('frameSaveOpen', false);
          } else if (read('frameOpen', false)) write('frameOpen', false);
          else if (read('sunOpen', false)) write('sunOpen', false);
          else if (read('photoMode', false)) exitPhotoMode();
          else if (read('layersOpen', false)) write('layersOpen', false);
          else if (clearSelection()) return;
          else if (read('navigation', 'orbit') !== 'orbit') {
            batch(() => {
              write('navigation', 'orbit');
              write('fieldOfView', String(read('defaultFieldOfView', '')));
            });
          }
          else if (read('drawerOpen', false)) write('drawerOpen', false);
          return;
        }
      });
      // Capture-phase modal guard: runs strictly before bubble-phase ThreeLiveElement
      // and WalkthroughController window listeners regardless of warm-cache script load
      // order. Stops Orbit + Walkthrough keys without calling preventDefault() so native
      // modal <button> Space activation continues to work.
      window.addEventListener(
        'keydown',
        (e) => {
          const target = e.target;
          const tag = target && target.tagName ? target.tagName.toUpperCase() : '';
          const typing =
            tag === 'INPUT' ||
            tag === 'TEXTAREA' ||
            tag === 'SELECT' ||
            Boolean(target && target.isContentEditable);
          if (
            typing ||
            e.metaKey ||
            !(
              read('backendModalOpen', false) ||
              read('scriptModalOpen', false) ||
              read('createModalOpen', false) ||
              read('photoOpen', false) ||
              read('frameSaveOpen', false)
            )
          ) {
            return;
          }
          const k = String(e.key || '');
          const c = String(e.code || '');
          if (e.ctrlKey && c !== 'ControlLeft' && c !== 'ControlRight') return;
          if (
            c === 'Space' ||
            c === 'ControlLeft' ||
            c === 'ControlRight' ||
            /^Key[WASDQERCFP]$/.test(c) ||
            /^(?:[wasdqercfpWASDQERCFP +\-=_]$|Arrow|Home$|Page(?:Up|Down)$)/.test(k)
          ) {
            if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
          }
        },
        true,
      );

      const initialUrl = parseStudioUrl();
      if (initialUrl.invalidBridge) {
        showToast('Ignored invalid bridge URL parameter');
      }
      const explicitBridge = Boolean(initialUrl.bridge);
      // On hosted HTTPS origins (e.g. GitHub Pages) with no previously saved bridgeUrl
      // and no explicit ?bridge= param, don't auto-probe loopback on first load
      // (avoids unsolicited Local Network Access prompts).
      const shouldConnectBridge =
        explicitBridge || (savedMode !== 'offline' && (!crossOriginHost || Boolean(savedUrl)));
      const targetBridgeUrl = explicitBridge ? initialUrl.bridge : savedUrl;
      if (initialUrl.hasScene) {
        batch(() => {
          write('isLoadingModel', true);
          write('loadingLabel', 'Loading scene...');
        });
      } else if (explicitBridge) {
        batch(() => {
          write('isLoadingModel', true);
          write('loadingLabel', 'Connecting to bridge...');
        });
      }
      const manifestPromise = loadDemoManifest();
      const bridgePromise = shouldConnectBridge
        ? connectBridge(targetBridgeUrl, !explicitBridge, initialUrl.hasScene)
        : Promise.resolve(false);
      let bridgeTimer = null;
      const bridgeWait = shouldConnectBridge
        ? Promise.race([
            bridgePromise,
            new Promise((resolve) => {
              bridgeTimer = setTimeout(() => {
                bridgeTimer = null;
                resolve(false);
              }, explicitBridge ? 1500 : 600);
            }),
          ]).finally(() => {
            if (bridgeTimer !== null) {
              clearTimeout(bridgeTimer);
              bridgeTimer = null;
            }
          })
        : Promise.resolve(false);
      void (async () => {
        try {
          await Promise.all([manifestPromise, bridgeWait]);
          if (initialUrl.hasScene) {
            await openFromHash();
            if (read('hasModel', false)) {
              const initKind = initialUrl.sceneCode ? 'shared' : initialUrl.model ? 'url' : 'demo';
              const initState = {studioNav: 'scene', kind: initKind};
              activeNavKey = computeNavKey(initialUrl, initState);
              try {
                if (typeof history !== 'undefined' && typeof history.replaceState === 'function') {
                  const curPath =
                    String(window.location.pathname || '') +
                    String(window.location.search || '') +
                    String(window.location.hash || '');
                  history.replaceState(initState, '', curPath);
                }
              } catch {
                // Ignore history errors in opaque/sandboxed origins.
              }
            }
          }
          if (!read('hasModel', false)) {
            write('isLoadingModel', false);
            if (!initialUrl.hasScene) {
              activeNavKey = 'home';
              try {
                if (typeof history !== 'undefined' && typeof history.replaceState === 'function') {
                  const curPath =
                    String(window.location.pathname || '') +
                    String(window.location.search || '') +
                    String(window.location.hash || '');
                  history.replaceState({studioNav: 'home'}, '', curPath);
                }
              } catch {
                // Ignore history errors in opaque/sandboxed origins.
              }
            }
          }
          syncDocumentTitle();
        } finally {
          write('appReady', true);
        }
      })();
      window.addEventListener('hashchange', () => {
        void handleHistoryNavigation(null);
      });
      window.addEventListener('popstate', (ev) => {
        void handleHistoryNavigation(ev && ev.state ? ev.state : null);
      });
      // Re-apply viewer config & disable autoplay as soon as <three-live> materializes.
      const attachViewport = (tl) => {
        if (!tl || tl.__studioAttached) return;
        tl.__studioAttached = true;
        applyViewerAttrs(lastViewerConfig, tl, false);
        const defOrbit = String(read('pinnedCameraOrbit', '') || read('defaultCameraOrbit', ''));
        const defTarget = String(read('pinnedCameraTarget', '') || read('defaultCameraTarget', ''));
        const defFov = String(read('fieldOfView', '') || read('defaultFieldOfView', ''));
        const defMinFov = String(read('minFieldOfView', '') || read('defaultMinFieldOfView', ''));
        const defMaxFov = String(read('maxFieldOfView', '') || read('defaultMaxFieldOfView', ''));
        if (defOrbit || defTarget || defFov || defMinFov || defMaxFov) {
          applyCameraAttrs({
            orbit: defOrbit,
            target: defTarget,
            minFieldOfView: defMinFov,
            maxFieldOfView: defMaxFov,
            fieldOfView: defFov,
          }, tl);
        }
        const finishLoad = () => {
          cancelSafetyReveal();
          const gen = safetyRevealGen;
          applySceneThreeLiveDefaultsIfNeeded(tl);
          applyViewerAttrs(lastViewerConfig, tl, true);
          if (!(lastViewerConfig && lastViewerConfig.autoplay === true) && typeof tl.pause === 'function') {
            try {
              tl.pause();
            } catch {
              // Ignore.
            }
          }
          // Wait two animation frames so deferred shadows/AO/bloom render behind
          // the loading curtain before revealing the viewport.
          if (typeof requestAnimationFrame === 'function') {
            requestAnimationFrame(() =>
              requestAnimationFrame(() => {
                if (gen === safetyRevealGen) write('isLoadingModel', false);
              }),
            );
          } else {
            write('isLoadingModel', false);
          }
        };
        if (isViewportLoaded(tl)) {
          finishLoad();
        }
        const scheduleSafetyReveal = (delayMs) => {
          if (safetyTimer) return;
          const gen = safetyRevealGen;
          safetyTimer = setTimeout(() => {
            safetyTimer = null;
            if (gen !== safetyRevealGen || !read('isLoadingModel', false)) return;
            if (isViewportLoaded(tl) || (typeof tl.getLoadedModel === 'function' && tl.getLoadedModel())) {
              finishLoad();
            } else {
              // Model is still parsing/prewarming shaders; keep checking rather
              // than dropping deferred shadow/AO/bloom attributes or the curtain.
              scheduleSafetyReveal(2000);
            }
          }, delayMs);
        };
        tl.addEventListener('progress', (ev) => {
          if (!read('isLoadingModel', false)) return;
          const p = ev && ev.detail && typeof ev.detail.totalProgress === 'number' ? ev.detail.totalProgress : -1;
          if (p >= 0.94) {
            write('loadingLabel', 'Hydrating textures...');
            scheduleSafetyReveal(12000);
          } else if (p >= 0) {
            cancelSafetyReveal();
            if (p > 0) {
              write('loadingLabel', 'Loading ' + String(read('title', 'model')) + '... ' + Math.round(p * 100) + '%');
            }
          }
        });
        tl.addEventListener('load', finishLoad);
        tl.addEventListener('measurecancel', () => {
          write('measureReadout', '');
        });
        tl.addEventListener('measureclear', () => {
          write('measureReadout', '');
        });
        tl.addEventListener('camera-change', () => {
          scheduleBridgeContextSync();
        });
      };
      const existingTl = document.querySelector('three-live');
      if (existingTl) {
        attachViewport(existingTl);
      } else {
        const bootObs = new MutationObserver(() => {
          const tl = document.querySelector('three-live');
          if (!tl) return;
          attachViewport(tl);
          bootObs.disconnect();
        });
        bootObs.observe(document.body || document.documentElement, {childList: true, subtree: true});
      }

      // Surface <three-live> decode/load errors cleanly in the UI.
      document.addEventListener(
        'error',
        (ev) => {
          const target = ev && ev.target;
          if (target && target.tagName && String(target.tagName).toLowerCase() === 'three-live') {
            cancelSafetyReveal();
            write('isLoadingModel', false);
            const msg = (ev.detail && (ev.detail.message || ev.detail.error)) || 'Failed to load 3D model';
            showToast(String(msg));
          }
        },
        true,
      );
    },
  },

  'studio.connect': {
    run: ({args}) => {
      const url = args && args.url !== undefined ? args.url : read('bridgeUrl', '');
      void connectBridge(url, false);
    },
  },

  'studio.setBridgeUrl': {
    run: ({args}) => {
      const raw = args && args.url !== undefined ? String(args.url) : '';
      write('bridgeUrl', raw);
      refreshBridgeSetupUi(undefined, raw);
    },
  },

  'studio.selectBridgeRunner': {
    run: ({args}) => {
      const runner = normalizeSetupRunner(args && args.runner);
      savePref('bridgeSetupRunner', runner);
      refreshBridgeSetupUi(runner);
    },
  },

  'studio.copyBridgeCommand': {
    run: async ({args}) => {
      const which = String((args && args.which) || 'bridge');
      const liveInfo = buildBridgeSetupCommands(read('bridgeSetupRunner', 'antigravity'), read('bridgeUrl', ''));
      const text = which === 'mcp' ? liveInfo.mcpCmd : liveInfo.cmd;
      if (!text) return;
      try {
        await writeClipboardText(text);
        showToast(which === 'mcp' ? 'Copied MCP command' : 'Copied bridge command');
      } catch {
        showToast('Could not write to clipboard');
      }
    },
  },

  'studio.setBackendMode': {
    run: ({args}) => {
      const mode = String((args && args.mode) || 'bridge');
      write('backendModalTab', '');
      write('backendMode', mode);
      savePref('backendMode', mode);
      if (mode === 'offline') {
        closeProjectEvents();
      } else if (mode === 'bridge' && read('bridgeConnected', false)) {
        openProjectEvents(normalizeBaseUrl(read('bridgeUrl', '')));
      }
      updateBackendStatus();
    },
  },

  'studio.selectDirectProvider': {
    run: ({args}) => {
      const provider = normalizeDirectProvider(args && args.provider);
      const def = DIRECT_PROVIDER_DEFAULTS[provider] || DIRECT_PROVIDER_DEFAULTS.gemini;
      batch(() => {
        write('directProvider', provider);
        write('directModel', def.model);
        write('directImageModel', '');
        if (provider !== 'openai-compatible') write('directEndpoint', '');
      });
      updateBackendStatus();
    },
  },

  'studio.saveDirectSettings': {
    run: () => {
      const provider = normalizeDirectProvider(read('directProvider', 'gemini'));
      const endpoint = String(read('directEndpoint', '')).trim();
      if (endpoint && !isAllowedDirectEndpoint(endpoint)) {
        showToast('Endpoint must be https:// or http://localhost');
        return;
      }
      savePref('directProvider', provider);
      savePref('directEndpoint', endpoint);
      savePref('directModel', read('directModel', DIRECT_PROVIDER_DEFAULTS[provider].model));
      savePref('directImageModel', String(read('directImageModel', '')).trim());
      savePref('directApiKey', read('directApiKey', ''));
      write('backendMode', 'direct');
      savePref('backendMode', 'direct');
      const wasAutoFrame = read('backendModalContext', '') === 'auto-frame';
      const wasCreateAi =
        read('backendModalContext', '') === 'create-media' ||
        read('backendModalContext', '') === 'create-prompt';
      const directReady = isDirectConfigured(getDirectConfig());
      batch(() => {
        write('backendModalTab', '');
        write('backendModalNotice', '');
        write('backendModalContext', '');
        write('photoError', '');
      });
      updateBackendStatus();
      if (
        ((read('photoOpen', false) || read('photoMode', false)) && read('photoCanPhotoreal', false)) ||
        (wasAutoFrame && directReady) ||
        (wasCreateAi && directReady)
      ) {
        write('backendModalOpen', false);
      }
      if (wasAutoFrame && directReady) {
        write('frameAutoError', '');
      }
      if (read('photoOpen', false)) syncPhotoStageLayout();
      showToast(
        wasAutoFrame && directReady
          ? 'Saved Direct API settings — ready for Auto-frame'
          : 'Saved Direct API settings locally',
      );
    },
  },

  'studio.selectPhotoProvider': {
    run: ({args}) => {
      const provider = normalizePhotoProvider(args && args.provider) || 'gemini';
      batch(() => {
        write('photoProvider', provider);
        write('photoImageModel', '');
      });
      savePref('photoProvider', provider);
      updateBackendStatus();
    },
  },

  'studio.savePhotoAiSettings': {
    run: () => {
      const key = String(read('photoApiKey', '')).trim();
      const model = String(read('photoImageModel', '')).trim();
      const directProv = normalizeDirectProvider(read('directProvider', 'gemini'));
      const rawProv = normalizePhotoProvider(read('photoProvider', ''));
      const provider = key ? rawProv || (directProv === 'openai' ? 'openai' : 'gemini') : '';
      write('photoProvider', provider);
      savePref('photoProvider', provider);
      savePref('photoImageModel', model);
      savePref('photoApiKey', key);
      // Intentionally preserve `backendMode` so saving Image AI settings never
      // disconnects or alters the Edit pane's active backend (e.g. Local Bridge).
      updateBackendStatus();
      write('photoError', '');
      if ((read('photoOpen', false) || read('photoMode', false)) && read('photoCanPhotoreal', false)) {
        batch(() => {
          write('backendModalTab', '');
          write('backendModalNotice', '');
          write('backendModalContext', '');
          write('backendModalOpen', false);
        });
      }
      if (read('photoOpen', false)) syncPhotoStageLayout();
      showToast(key ? 'Saved Photo Image AI settings locally' : 'Cleared dedicated Photo Image AI key');
    },
  },

  'studio.setEditSpeedMode': {
    run: ({args}) => {
      const raw = String((args && args.mode) || 'auto').toLowerCase();
      const mode = raw === 'fast' || raw === 'full' ? raw : 'auto';
      write('editSpeedMode', mode);
      savePref('editSpeedMode', mode);
    },
  },

  'studio.clearPendingImage': {
    run: () => {
      pendingImage = null;
      pendingMediaJob = null;
      write('directPendingImage', '');
    },
  },

  'studio.onEditResult': {
    run: ({args}) => {
      const receipt = args || {};
      if (typeof receipt.undoDepth === 'number' && receipt.undoDepth >= 0) {
        localPatchUndoDepth = receipt.undoDepth;
        const versions = Array.isArray(read('versions', [])) ? read('versions', []) : [];
        write('canUndo', Boolean(resolveUndoTargetId(versions)) || localPatchUndoDepth > 0);
      }
      if (pendingEditPromise) {
        const pending = pendingEditPromise;
        pendingEditPromise = null;
        pending.resolve(receipt);
      } else if (receipt.op && receipt.op !== 'undo') {
        if (receipt.applied) {
          showToast('Patch applied (' + receipt.op + ')');
        } else if (receipt.error) {
          reportPatchFailure('Patch error', receipt.error);
        }
      }
    },
  },

  'studio.pickFiles': {
    run: async ({args}) => {
      const mode = String((args && args.mode) || 'all');
      const mimeTypes =
        mode === 'model'
          ? ['.glb', '.gltf', '.js', '.mjs', '.bin', 'model/gltf-binary', 'model/gltf+json', 'text/javascript', 'image/*']
          : mode === 'source'
            ? ['.js', '.mjs', 'application/javascript', 'text/javascript']
            : mode === 'reference'
              ? ['.pdf', 'application/pdf', 'image/*']
              : ['.glb', '.gltf', '.js', '.mjs', '.bin', '.pdf', 'image/*', 'model/gltf-binary', 'application/pdf'];
      const picker = aether() && aether().device && aether().device.showFilePicker;
      if (typeof picker !== 'function') {
        showToast('File picker unavailable');
        return;
      }
      try {
        const res = await picker({mimeTypes, multiple: true});
        if (res && res.status === 'picked' && Array.isArray(res.files) && res.files.length > 0) {
          await uploadOrOpenEntries(res.files);
        }
      } catch (err) {
        showToast('File picker error: ' + (err && err.message ? err.message : String(err)));
      }
    },
  },

  'studio.sendEdit': {
    run: async () => {
      const prompt = String(read('promptText', '')).trim();
      if (!prompt) return;
      if (read('isEditing', false)) return;
      const connected = Boolean(read('bridgeConnected', false));
      const bridgeActive = isBridgeProjectActive();
      const mode = String(read('backendMode', 'bridge'));
      const selections = Array.isArray(read('selections', [])) ? read('selections', []) : [];
      const speedMode = String(read('editSpeedMode', 'auto'));
      if (mode === 'direct') {
        await runDirectEdit(prompt, selections, speedMode);
        return;
      }
      if (mode !== 'bridge' || !bridgeActive) {
        write('backendModalOpen', true);
        showToast(
          connected && !bridgeActive
            ? 'Demo scenes are local — switch to Direct API to edit, or reopen your Bridge project.'
            : 'Connect a bridge, configure Direct API, or use Copy Prompt.',
        );
        return;
      }
      await startBridgeEdit(prompt, selections, speedMode === 'fast' ? 'patch' : speedMode);
    },
  },

  'studio.restoreVersion': {
    run: async ({args}) => {
      cancelDirectMediaBuild(true);
      const versionId = String((args && args.versionId) || '');
      write('historyOpen', false);
      if (!versionId) return;
      if (!isBridgeProjectActive()) {
        const rec = localVersions.find((v) => v.id === versionId);
        if (!rec) return;
        const targetPatches = Array.isArray(rec.patches) ? rec.patches : [];
        const targetKeys = targetPatches.map((p) => JSON.stringify(p));
        const prevKeys = activeLocalPatches;
        const sameBase = rec.baseCode === activeLocalBaseCode;
        const isPrefix = (shorter, longer) =>
          shorter.length <= longer.length && shorter.every((v, i) => v === longer[i]);

        const reloadBaseAndReplay = async (codeStr) => {
          cancelSafetyReveal();
          const cam = captureLiveCamera();
          activeDirectSource = codeStr;
          const tl = document.querySelector('three-live');
          if (tl && typeof tl.executeScript === 'function') {
            if (typeof tl.setAttribute === 'function') tl.setAttribute('allow-client-scripts', '');
            await tl.executeScript(codeStr);
            localPatchUndoDepth = 0;
            for (const p of targetPatches) {
              const r = await dispatchSceneEdit({...p, autoAccept: true});
              if (!r || !r.applied) break;
            }
          } else {
            localPatchUndoDepth = 0;
            queuedReplayPatches = targetPatches.slice();
            write('inlineCode', codeStr);
          }
          batch(() => {
            if (cam.orbit) write('pinnedCameraOrbit', cam.orbit);
            if (cam.target) write('pinnedCameraTarget', cam.target);
          });
        };

        if (sameBase) {
          if (isPrefix(targetKeys, prevKeys) && localPatchUndoDepth >= prevKeys.length - targetKeys.length) {
            const stepsBack = prevKeys.length - targetKeys.length;
            for (let i = 0; i < stepsBack; i++) {
              await dispatchSceneEdit({op: 'undo'});
            }
          } else if (isPrefix(prevKeys, targetKeys) && localPatchUndoDepth === prevKeys.length) {
            for (let i = prevKeys.length; i < targetPatches.length; i++) {
              const r = await dispatchSceneEdit({...targetPatches[i], autoAccept: true});
              if (!r || !r.applied) break;
            }
          } else if (localPatchUndoDepth >= prevKeys.length) {
            while (localPatchUndoDepth > 0) {
              const r = await dispatchSceneEdit({op: 'undo'});
              if (!r || !r.applied) break;
            }
            for (const p of targetPatches) {
              const r = await dispatchSceneEdit({...p, autoAccept: true});
              if (!r || !r.applied) break;
            }
          } else if (typeof rec.baseCode === 'string') {
            await reloadBaseAndReplay(rec.baseCode);
          }
        } else if (typeof rec.baseCode === 'string') {
          await reloadBaseAndReplay(rec.baseCode);
        }
        activeLocalBaseCode = rec.baseCode;
        activeLocalPatches = targetKeys;
        syncLocalVersionsUi(rec.id);
        showToast('Restored ' + rec.id);
        return;
      }
      const base = normalizeBaseUrl(read('bridgeUrl', ''));
      const prevUrl = String(read('modelUrl', ''));
      isRestoringVersion = true;
      try {
        const res = await fetch(apiUrl(base, '/versions/' + encodeURIComponent(versionId) + '/restore'), {
          method: 'POST',
        });
        const data = await res.json();
        if (!res.ok) throw new Error((data && data.error) || 'HTTP ' + res.status);
        if (data && data.project) {
          const nextUrl = data.project.glbUrl ? apiUrl(base, data.project.glbUrl) : '';
          let replayErr = '';
          if (nextUrl === prevUrl) {
            const targetPending = Array.isArray(data.project.pendingPatches) ? data.project.pendingPatches : [];
            const targetKeys = targetPending.map((p) => JSON.stringify(p));
            const prevKeys = activeBridgePendingPatches;
            const isPrefix = (shorter, longer) =>
              shorter.length <= longer.length && shorter.every((v, i) => v === longer[i]);
            if (isPrefix(targetKeys, prevKeys) && localPatchUndoDepth >= prevKeys.length - targetKeys.length) {
              const stepsBack = prevKeys.length - targetKeys.length;
              for (let i = 0; i < stepsBack; i++) {
                await dispatchSceneEdit({op: 'undo'});
              }
            } else if (isPrefix(prevKeys, targetKeys) && localPatchUndoDepth === prevKeys.length) {
              for (let i = prevKeys.length; i < targetPending.length; i++) {
                const r = await dispatchSceneEdit({...targetPending[i], autoAccept: true});
                if (!r || !r.applied) {
                  replayErr = (r && r.error) || 'Failed to apply saved patch';
                  break;
                }
              }
            } else {
              while (localPatchUndoDepth > 0) {
                const r = await dispatchSceneEdit({op: 'undo'});
                if (!r || !r.applied) break;
              }
              for (const p of targetPending) {
                const r = await dispatchSceneEdit({...p, autoAccept: true});
                if (!r || !r.applied) {
                  replayErr = (r && r.error) || 'Failed to apply saved patch';
                  break;
                }
              }
            }
          }
          applyProject(data.project, base, true);
          if (replayErr) {
            reportPatchFailure('Patch replay failed', replayErr);
            return;
          }
        }
        showToast('Restored ' + versionId);
      } catch (err) {
        showToast('Restore failed: ' + (err && err.message ? err.message : String(err)));
      } finally {
        isRestoringVersion = false;
      }
    },
  },

  'studio.undoVersion': {
    run: async () => {
      write('historyOpen', false);
      const versions = Array.isArray(read('versions', [])) ? read('versions', []) : [];
      const targetId = resolveUndoTargetId(versions);
      if (targetId) {
        const fn = aether() && aether().host;
        if (typeof fn === 'function') {
          fn('studio.restoreVersion', {versionId: targetId});
        }
        return;
      }
      if (!isBridgeProjectActive() && localPatchUndoDepth > 0) {
        try {
          await dispatchSceneEdit({op: 'undo'});
          showToast('Undid last patch');
        } catch (err) {
          showToast('Undo failed: ' + (err && err.message ? err.message : String(err)));
        }
      }
    },
  },

  'studio.copyPrompt': {
    run: async () => {
      const text = buildCopyPromptText();
      if (!text) return;
      try {
        await writeClipboardText(text);
        showToast('Copied context prompt');
      } catch {
        showToast('Could not write to clipboard');
      }
    },
  },

  'studio.openUrl': {
    run: ({args}) => {
      const url = String((args && args.url) || '');
      if (!url) return;
      if (args && args.download) {
        const link = document.createElement('a');
        link.href = url;
        link.download = String(args.filename || '');
        document.body.appendChild(link);
        link.click();
        link.remove();
      } else {
        window.open(url, '_blank', 'noopener,noreferrer');
      }
    },
  },

  'studio.onSceneLoaded': {
    run: ({args}) => {
      // Full-screen app: there is no page to scroll, so every one-finger drag orbits.
      viewportElement()?.setAttribute?.('touch-action', 'none');
      const ev = args || {};
      applySceneThreeLiveDefaultsIfNeeded(viewportElement(), ev.threeLiveJson);
      applyViewerAttrs(lastViewerConfig, null, true);
      let layers = [];
      let bookmarks = [];
      let solar = null;
      try {
        if (typeof ev.layerNamesJson === 'string') layers = JSON.parse(ev.layerNamesJson);
      } catch {
        // Ignore.
      }
      try {
        if (typeof ev.bookmarkNamesJson === 'string') bookmarks = JSON.parse(ev.bookmarkNamesJson);
      } catch {
        // Ignore.
      }
      try {
        if (typeof ev.solarMetaJson === 'string' && ev.solarMetaJson !== '{}') solar = JSON.parse(ev.solarMetaJson);
      } catch {
        // Ignore.
      }
      const hadSolar = Boolean(read('hasSolar', false));
      const useBridgeLayers = Boolean(read('explicitLayersFromBridge', false));
      const filteredLayers = (Array.isArray(layers) ? layers : []).filter(
        (n) => typeof n === 'string' && !n.startsWith('Batch_'),
      );
      const effectiveLayers = useBridgeLayers
        ? (Array.isArray(read('layerNames', [])) ? read('layerNames', []) : filteredLayers)
        : filteredLayers;
      const existingHidden = Array.isArray(read('hiddenLayerList', [])) ? read('hiddenLayerList', []) : [];
      const existingSolo = String(read('soloLayer', ''));
      const existingFilter = String(read('layerFilter', ''));
      const rawSceneTarget = String(ev.cameraTarget || '').trim();
      const resolvedSceneTarget = frameParseTargetMeters(rawSceneTarget)
        ? rawSceneTarget
        : captureLiveCamera().target;
      if (frameParseTargetMeters(resolvedSceneTarget)) {
        sceneDefaultTarget = resolvedSceneTarget;
        lastCameraTarget = resolvedSceneTarget;
      }
      lastWalkPitchDeg = NaN;
      let elapsedLabel = '';
      if (scriptCompileStartedAt > 0 && (read('inlineCode', '') || (pendingCompile && pendingCompile.kind !== 'url'))) {
        const ms = Math.max(1, Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - scriptCompileStartedAt));
        elapsedLabel = ms >= 1000 ? (ms / 1000).toFixed(1) + ' s' : ms + ' ms';
        scriptCompileStartedAt = 0;
      }
      batch(() => {
        if (elapsedLabel) write('compileMsLabel', elapsedLabel);
        write('meshCount', Number(ev.meshCount) || Number(read('meshCount', 0)));
        write('triCount', Number(ev.triCount) || Number(read('triCount', 0)));
        write('hasWalkable', Boolean(ev.hasWalkable));
        const loadedBms = Array.isArray(bookmarks) && bookmarks.length > 0
          ? bookmarks
          : (isBridgeProjectActive() ? sceneBookmarkNames : []);
        const activeSaved = isBridgeProjectActive() ? savedBookmarks : loadLocalSavedBookmarks();
        write('viewerBookmarkName', '');
        syncBookmarkState(loadedBms, activeSaved);
        applyLayerState(effectiveLayers, existingHidden, existingSolo, existingFilter);
        if (String(read('spatialMeasure', 'none')) === 'bounds') {
          const readout = formatBoundsReadout(viewportElement());
          if (readout) write('measureReadout', readout);
        }
        if (Boolean(ev.hasSolar) && solar) {
          applySolarMeta(solar, hadSolar);
        } else if (
          lastViewerConfig &&
          lastViewerConfig.solar &&
          typeof lastViewerConfig.solar.latitude === 'number' &&
          Number.isFinite(lastViewerConfig.solar.latitude)
        ) {
          applySolarMeta(lastViewerConfig.solar, hadSolar);
        } else {
          write('hasSolar', false);
          write('timeOfDayExpr', '');
          const curMood = String(read('viewMood', '') || '').trim();
          if (isNumericMood(curMood) || !userTouchedMood) {
            const baseMood =
              lastViewerConfig && typeof lastViewerConfig.mood === 'string'
                ? lastViewerConfig.mood.trim()
                : '';
            write('viewMood', baseMood);
          }
        }
      });
      write('modelSize', formatBoundsReadout(viewportElement()));
      if (Boolean(read('roomPreview', false))) void applyRoomPreview();
      completePendingCompile(elapsedLabel);
      if (queuedReplayPatches.length > 0 && !isReplayingPatches) {
        const batchPatches = queuedReplayPatches.splice(0, queuedReplayPatches.length);
        isReplayingPatches = true;
        (async () => {
          let replayErr = '';
          try {
            for (const p of batchPatches) {
              const r = await dispatchSceneEdit({...p, autoAccept: true});
              if (!r || !r.applied) {
                replayErr = (r && r.error) || 'Failed to apply saved patch';
                break;
              }
            }
          } catch (err) {
            replayErr = (err && err.message) || String(err);
          } finally {
            isReplayingPatches = false;
          }
          if (replayErr) {
            reportPatchFailure('Patch replay failed', replayErr);
          }
        })();
      }
    },
  },

  'studio.onMeshClick': {
    run: ({args}) => {
      const now = performance.now();
      lastMeshClickAt = now;
      if (String(read('spatialMeasure', 'none')) === 'tape') {
        return;
      }
      const canSelect =
        (read('drawerOpen', false) && String(read('activeTab', 'edit')) === 'edit') ||
        read('frameOpen', false) ||
        read('photoMode', false);
      if (!canSelect) {
        clearSelection();
        return;
      }
      const mesh = String((args && args.mesh) || '').trim();
      if (!mesh) {
        clearSelection();
        return;
      }
      const hitX = Number(args && args.hitX) || 0;
      const hitY = Number(args && args.hitY) || 0;
      const hitZ = Number(args && args.hitZ) || 0;
      const hitNX = Number(args && args.hitNX) || 0;
      const hitNY = Number(args && args.hitNY) || 0;
      const hitNZ = Number(args && args.hitNZ) || 0;
      const nodeIndex = Number.isInteger(args && args.nodeIndex) ? args.nodeIndex : -1;
      const entry = {
        mesh,
        nodeIndex,
        hitX,
        hitY,
        hitZ,
        hitNX,
        hitNY,
        hitNZ,
        coordsLabel: hitX.toFixed(2) + ', ' + hitY.toFixed(2) + ', ' + hitZ.toFixed(2),
      };
      const prev = Array.isArray(read('selections', [])) ? read('selections', []).slice() : [];
      const isMulti =
        (lastPointerMods.shift || lastPointerMods.ctrl || lastPointerMods.meta) &&
        now - lastPointerMods.at < 500;
      let next;
      if (isMulti) {
        const idx = prev.findIndex((s) => s.mesh === mesh);
        if (idx >= 0) {
          prev.splice(idx, 1);
          next = prev;
        } else {
          prev.push(entry);
          next = prev;
        }
      } else if (prev.length === 1 && prev[0].mesh === mesh) {
        // Clicking the sole selected mesh again toggles it off.
        next = [];
      } else {
        // Plain click selects only the clicked mesh.
        next = [entry];
      }
      applySelection(next);
    },
  },

  'studio.clearSelection': {
    run: () => {
      clearSelection();
    },
  },

  'studio.removeSelection': {
    run: ({args}) => {
      const mesh = String((args && args.mesh) || '');
      const prev = Array.isArray(read('selections', [])) ? read('selections', []) : [];
      const next = prev.filter((s) => s.mesh !== mesh);
      applySelection(next);
    },
  },

  'studio.toggleLayer': {
    run: ({args}) => {
      const name = String((args && args.name) || '');
      const layers = Array.isArray(read('layerNames', [])) ? read('layerNames', []) : [];
      if (!name || !layers.includes(name)) return;
      const solo = String(read('soloLayer', ''));
      let nextHidden;
      if (solo && layers.includes(solo)) {
        // Exiting solo via row click materializes the effective visible set before toggling `name`.
        nextHidden =
          name === solo
            ? layers.slice()
            : layers.filter((l) => l !== solo && l !== name);
      } else {
        const hidden = new Set(Array.isArray(read('hiddenLayerList', [])) ? read('hiddenLayerList', []) : []);
        if (hidden.has(name)) hidden.delete(name);
        else hidden.add(name);
        nextHidden = Array.from(hidden);
      }
      const filter = String(read('layerFilter', ''));
      batch(() => {
        applyLayerState(layers, nextHidden, '', filter);
      });
    },
  },

  'studio.soloLayer': {
    run: ({args}) => {
      const name = String((args && args.name) || '').trim();
      const layers = Array.isArray(read('layerNames', [])) ? read('layerNames', []) : [];
      const hidden = Array.isArray(read('hiddenLayerList', [])) ? read('hiddenLayerList', []) : [];
      const cur = String(read('soloLayer', ''));
      const nextSolo = !name || cur === name ? '' : layers.includes(name) ? name : cur;
      const filter = String(read('layerFilter', ''));
      batch(() => {
        applyLayerState(layers, hidden, nextSolo, filter);
      });
    },
  },

  'studio.showAllLayers': {
    run: () => {
      const layers = Array.isArray(read('layerNames', [])) ? read('layerNames', []) : [];
      const filter = String(read('layerFilter', ''));
      batch(() => {
        applyLayerState(layers, [], '', filter);
      });
    },
  },

  'studio.hideAllLayers': {
    run: () => {
      const layers = Array.isArray(read('layerNames', [])) ? read('layerNames', []) : [];
      const filter = String(read('layerFilter', ''));
      batch(() => {
        applyLayerState(layers, layers.slice(), '', filter);
      });
    },
  },

  'studio.setLayerFilter': {
    run: ({args}) => {
      const query = String((args && args.query) || '');
      const layers = Array.isArray(read('layerNames', [])) ? read('layerNames', []) : [];
      const hidden = Array.isArray(read('hiddenLayerList', [])) ? read('hiddenLayerList', []) : [];
      const solo = String(read('soloLayer', ''));
      batch(() => {
        applyLayerState(layers, hidden, solo, query);
      });
    },
  },

  'studio.setTimeOfDay': {
    run: ({args}) => {
      const raw = Number(args && args.hour);
      if (!Number.isFinite(raw)) return;
      const h = Math.max(0, Math.min(24, raw));
      const mood = normalizeSolarMood(args && args.mood);
      const prevMood = String(read('viewMood', '') || '').trim();
      userTouchedMood = true;
      batch(() => {
        write('timeOfDay', h);
        write('timeOfDayLabel', formatHour(h));
        if (mood) {
          write('timeOfDayExpr', mood);
          write('viewMood', mood);
        } else {
          const hourStr = String(h);
          write('timeOfDayExpr', hourStr);
          // When scrubbing away from a named mood (e.g. `dusk`), write the
          // numeric hour instead of `""` so `setMood(null)` does not wipe
          // `timeOfDay` back to null on Web/Android/iOS.
          if (prevMood) write('viewMood', hourStr);
        }
      });
    },
  },

  'studio.setSolarDate': {
    run: ({args}) => {
      const dateStr = String((args && args.date) || '').trim();
      if (!dateStr) return;
      const lat = Number(read('solarLatitude', 37.8));
      const lon = Number(read('solarLongitude', -122.25));
      const tz = Number(read('solarTz', localTzOffsetHours()));
      const sun = computeSunHours(lat, lon, tz, dateStr);
      batch(() => {
        write('solarDate', dateStr);
        write('sunriseHour', sun.sunrise);
        write('sunsetHour', sun.sunset);
        write('sunriseLabel', sun.sunriseLabel);
        write('sunsetLabel', sun.sunsetLabel);
      });
    },
  },
  'studio.onCameraChange': {
    run: ({args}) => {
      const nav = String(read('navigation', 'orbit'));
      const orbit = String((args && args.orbit) || '');
      const target = String((args && args.target) || '').trim();
      const phi = args && typeof args.phi === 'number' && Number.isFinite(args.phi) ? args.phi : null;
      const rawPitch = args && args.pitchDeg;
      const pitchDeg =
        rawPitch !== undefined && rawPitch !== null && rawPitch !== '' && typeof rawPitch !== 'boolean'
          ? Number(rawPitch)
          : NaN;
      if ((nav === 'walkthrough' || nav === 'fly') && Number.isFinite(pitchDeg)) {
        lastWalkPitchDeg = pitchDeg;
        write('frameIsLevel', Math.abs(pitchDeg) <= 0.75);
        return;
      }
      if (frameParseTargetMeters(target)) lastCameraTarget = target;
      batch(() => {
        if (orbit) write('lastCameraOrbit', orbit);
        const leveled =
          phi !== null ? Math.abs(phi - 90) <= 0.75 : orbit ? frameIsLevelOrbit(orbit) : Boolean(read('frameIsLevel', false));
        write('frameIsLevel', leveled);
      });
    },
  },

  'studio.setNavigation': {
    run: ({args}) => {
      const raw = String((args && args.mode) || 'orbit');
      const mode = raw === 'walkthrough' || raw === 'fly' ? raw : 'orbit';
      const defFov = String(read('defaultFieldOfView', ''));
      lastWalkPitchDeg = NaN;
      batch(() => {
        write('navigation', mode);
        write('cameraLensShift', 0);
        if (mode === 'orbit') write('fieldOfView', defFov);
      });
      syncWebLensShiftAttr(viewportElement(), 0);
    },
  },

  'studio.levelCamera': {
    run: () => {
      const nav = String(read('navigation', 'orbit'));
      const tl = viewportElement();
      if (tl) tl.removeAttribute('data-bookmark-name');
      const existingShift = Number(read('cameraLensShift', 0)) || 0;
      if (nav === 'walkthrough' || nav === 'fly') {
        const pose = captureWalkthroughPose(tl, Number(read('frameEyeHeight', 1.65)));
        const pitchVal =
          pose && Number.isFinite(pose.pitchDeg)
            ? pose.pitchDeg
            : Number.isFinite(lastWalkPitchDeg)
              ? lastWalkPitchDeg
              : NaN;
        const hasPitch = Number.isFinite(pitchVal);
        const nextShift = hasPitch
          ? frameTiltToLensShift(pitchVal, readLiveVfovDeg(tl, true), existingShift).shift
          : existingShift;
        if (hasPitch) lastWalkPitchDeg = 0;
        batch(() => {
          write('viewerBookmarkName', '');
          if (hasPitch) write('cameraLensShift', nextShift);
          write('frameIsLevel', true);
        });
        if (hasPitch) syncWebLensShiftAttr(tl, nextShift);
        emitCameraAction({level: true, jump: true});
        return;
      }
      const live = captureLiveCamera();
      const curOrbit = live.orbit || String(read('lastCameraOrbit', '') || read('pinnedCameraOrbit', ''));
      const curTarget = live.target || lastCameraTarget || String(read('pinnedCameraTarget', ''));
      const parsedOrbit = frameParseOrbit(curOrbit);
      if (parsedOrbit && Math.abs(parsedOrbit.phiDeg - 90) > 0.75) {
        const parsedTarget = frameParseTargetMeters(curTarget);
        const radiusM = frameParseMeters(parsedOrbit.radiusStr);
        if (parsedTarget && radiusM !== null && radiusM > 0.001) {
          const fov = readLiveVfovDeg(tl, false);
          const {shift, absorbedDeltaDeg} = frameTiltToLensShift(
            parsedOrbit.phiDeg - 90,
            fov,
            existingShift,
          );
          const dRad = (absorbedDeltaDeg * Math.PI) / 180;
          const nextRadius = Math.max(0.01, radiusM * Math.cos(dRad));
          const nextTargetY = parsedTarget.y - radiusM * Math.sin(dRad);
          const nextOrbit = parsedOrbit.thetaDeg.toFixed(2) + 'deg 90deg ' + nextRadius.toFixed(4) + 'm';
          const nextTarget = frameTargetMeters(parsedTarget.x, nextTargetY, parsedTarget.z);
          batch(() => {
            write('viewerBookmarkName', '');
            write('cameraLensShift', shift);
            write('pinnedCameraOrbit', nextOrbit);
            write('lastCameraOrbit', nextOrbit);
            write('pinnedCameraTarget', nextTarget);
            write('frameIsLevel', true);
          });
          lastCameraTarget = nextTarget;
          syncWebLensShiftAttr(tl, shift);
          emitCameraAction({level: true, orbit: nextOrbit, target: nextTarget, jump: true});
          return;
        }
        const leveled = frameLevelOrbit(curOrbit);
        batch(() => {
          write('viewerBookmarkName', '');
          write('cameraLensShift', 0);
          write('pinnedCameraOrbit', leveled);
          write('lastCameraOrbit', leveled);
          write('frameIsLevel', true);
        });
        syncWebLensShiftAttr(tl, 0);
        emitCameraAction({level: true, orbit: leveled});
        return;
      }
      const leveled = frameLevelOrbit(curOrbit);
      batch(() => {
        write('viewerBookmarkName', '');
        write('pinnedCameraOrbit', leveled);
        write('lastCameraOrbit', leveled);
        write('frameIsLevel', true);
      });
      emitCameraAction({level: true, orbit: leveled});
    },
  },

  'studio.setLensMm': {
    run: ({args}) => {
      const mm = Number(args && args.mm);
      if (!Number.isFinite(mm) || mm <= 0) return;
      const deg = frameFocalLengthToVfovDeg(mm);
      const nav = String(read('navigation', 'orbit'));
      const tl = viewportElement();
      if (tl) {
        tl.setAttribute('max-field-of-view', '100deg');
      }
      batch(() => {
        write('viewerBookmarkName', '');
        write('maxFieldOfView', '100deg');
        write('frameLensMm', Math.round(mm));
        if (nav === 'walkthrough' || nav === 'fly') {
          write('walkFov', deg);
        } else {
          write('fieldOfView', deg + 'deg');
        }
      });
      if (tl && nav !== 'walkthrough' && nav !== 'fly') {
        tl.setAttribute('field-of-view', deg + 'deg');
      }
    },
  },

  'studio.setEyeHeight': {
    run: ({args}) => {
      const raw = Number(args && args.meters);
      if (!Number.isFinite(raw)) return;
      const meters = Math.max(0.4, Math.min(4.0, raw));
      batch(() => {
        write('viewerBookmarkName', '');
        write('frameEyeHeight', meters);
      });
      emitCameraAction({eyeHeight: meters});
    },
  },

  'studio.centerOnSelection': {
    run: () => {
      const sels = Array.isArray(read('selections', [])) ? read('selections', []) : [];
      if (sels.length === 0) return;
      const sel = sels[sels.length - 1];
      const target = frameTargetMeters(sel.hitX, sel.hitY, sel.hitZ);
      const live = captureLiveCamera();
      const curOrbit = live.orbit || String(read('lastCameraOrbit', '') || read('pinnedCameraOrbit', ''));
      const orbit = read('frameIsLevel', false) ? frameLevelOrbit(curOrbit) : curOrbit;
      batch(() => {
        write('viewerBookmarkName', '');
        write('cameraLensShift', 0);
        write('navigation', 'orbit');
        write('pinnedCameraTarget', target);
        if (orbit) write('pinnedCameraOrbit', orbit);
      });
      lastCameraTarget = target;
      lastWalkPitchDeg = NaN;
      syncWebLensShiftAttr(viewportElement(), 0);
      emitCameraAction({target, orbit: orbit || undefined});
      showToast('Centered on ' + (sel.mesh || 'selection'));
    },
  },

  'studio.squareUpSelection': {
    run: () => {
      const sels = Array.isArray(read('selections', [])) ? read('selections', []) : [];
      if (sels.length === 0) return;
      const sel = sels[sels.length - 1];
      const target = frameTargetMeters(sel.hitX, sel.hitY, sel.hitZ);
      const live = captureLiveCamera();
      const curOrbit = live.orbit || String(read('lastCameraOrbit', '') || read('pinnedCameraOrbit', ''));
      const parsed = frameParseOrbit(curOrbit);
      const squared = frameSquareUpOrbit(Number(sel.hitNX) || 0, Number(sel.hitNZ) || 0, parsed ? parsed.radiusStr : 'auto');
      const nextOrbit = squared || frameLevelOrbit(curOrbit);
      batch(() => {
        write('viewerBookmarkName', '');
        write('cameraLensShift', 0);
        write('navigation', 'orbit');
        write('pinnedCameraTarget', target);
        write('pinnedCameraOrbit', nextOrbit);
        write('lastCameraOrbit', nextOrbit);
        write('frameIsLevel', true);
      });
      lastCameraTarget = target;
      lastWalkPitchDeg = NaN;
      syncWebLensShiftAttr(viewportElement(), 0);
      emitCameraAction({target, orbit: nextOrbit, level: true});
      showToast(
        squared
          ? 'Squared up to ' + (sel.mesh || 'surface')
          : 'Surface normal unavailable — centered & leveled',
      );
    },
  },

  'studio.onBookmarkChange': {
    run: ({args}) => {
      const name = String((args && args.name) || '');
      const rawShift = args && args.lensShift;
      const hasShift =
        rawShift !== undefined &&
        rawShift !== null &&
        rawShift !== '' &&
        typeof rawShift !== 'boolean' &&
        Number.isFinite(Number(rawShift));
      const sh = hasShift ? Math.max(-0.35, Math.min(0.35, Number(rawShift))) : null;
      batch(() => {
        write('activeBookmark', name);
        if (sh !== null) write('cameraLensShift', sh);
      });
      if (sh !== null) {
        const tl = viewportElement();
        if (tl) {
          if (Math.abs(sh) > 1e-4) tl.setAttribute('camera-lens-shift', sh.toFixed(4));
          else tl.removeAttribute('camera-lens-shift');
        }
      }
    },
  },

  'studio.selectBookmark': {
    run: ({args}) => {
      const name = String((args && args.name) || '').trim();
      if (!name) return;
      const match = savedBookmarks.find((b) => b && b.name.toLowerCase() === name.toLowerCase());
      const tl = viewportElement();
      if (!match) {
        lastWalkPitchDeg = NaN;
        if (tl) tl.removeAttribute('camera-lens-shift');
        batch(() => {
          write('activeBookmark', name);
          write('viewerBookmarkName', name);
          write('cameraLensShift', 0);
        });
        return;
      }
      const rawNav = match.navigation || 'orbit';
      const hasEyePos = Array.isArray(match.eyePosition) && match.eyePosition.length >= 3;
      const nav = (rawNav === 'walkthrough' || rawNav === 'fly') && !hasEyePos && match.orbit ? 'orbit' : rawNav;
      if (tl) {
        tl.removeAttribute('data-bookmark-name');
        exitWalkthroughIfEnteringOrbit(tl, nav);
        if (match.fovDeg) tl.setAttribute('max-field-of-view', '100deg');
      }
      batch(() => {
        write('activeBookmark', name);
        write('viewerBookmarkName', '');
        write('navigation', nav);
        if (match.orbit) write('pinnedCameraOrbit', match.orbit);
        if (match.target) {
          write('pinnedCameraTarget', match.target);
          lastCameraTarget = match.target;
        }
        lastWalkPitchDeg =
          typeof match.pitchDeg === 'number' && Number.isFinite(match.pitchDeg) ? match.pitchDeg : NaN;
        if (match.fovDeg) {
          write('maxFieldOfView', '100deg');
          if (nav === 'walkthrough' || nav === 'fly') write('walkFov', Math.round(match.fovDeg));
          else write('fieldOfView', match.fovDeg + 'deg');
        }
        if (match.eyeHeight) write('frameEyeHeight', match.eyeHeight);
        const sh =
          typeof match.lensShift === 'number' && Number.isFinite(match.lensShift)
            ? Math.max(-0.35, Math.min(0.35, match.lensShift))
            : 0;
        write('cameraLensShift', sh);
        if (tl) {
          if (Math.abs(sh) > 1e-4) tl.setAttribute('camera-lens-shift', sh.toFixed(4));
          else tl.removeAttribute('camera-lens-shift');
        }
        if (match.orbit) write('frameIsLevel', frameIsLevelOrbit(match.orbit));
      });
      emitCameraAction({
        orbit: match.orbit,
        target: match.target,
        eyePosition: match.eyePosition,
        yawDeg: match.yawDeg,
        pitchDeg: match.pitchDeg,
        eyeHeight: match.eyeHeight,
        jump: true,
      });
    },
  },

  'studio.saveBookmarkView': {
    run: async ({args}) => {
      const name = String((args && args.name) || '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 80);
      if (!name) {
        showToast('Enter a name to save this view');
        return;
      }
      const nav = String(read('navigation', 'orbit'));
      const live = captureLiveCamera();
      const orbit = live.orbit || String(read('lastCameraOrbit', '') || read('pinnedCameraOrbit', ''));
      const target = live.target || String(read('pinnedCameraTarget', ''));
      const fovRaw =
        nav === 'walkthrough' || nav === 'fly'
          ? Number(read('walkFov', 70))
          : parseFloat(String(read('fieldOfView', '') || ''));
      const entry = {name, navigation: nav};
      if (orbit) entry.orbit = orbit;
      if (target) entry.target = target;
      if (Number.isFinite(fovRaw) && fovRaw >= 12 && fovRaw <= 110) entry.fovDeg = fovRaw;
      const eh = Number(read('frameEyeHeight', 1.65));
      if (nav === 'walkthrough' || nav === 'fly') {
        entry.eyeHeight = eh;
        const tl = viewportElement();
        try {
          const wt = tl && tl.walkthroughController;
          const pose = wt && typeof wt.getPose === 'function' ? wt.getPose() : null;
          if (pose && Array.isArray(pose.position) && pose.position.length >= 3) {
            const pEh = Number.isFinite(pose.eyeHeight) ? pose.eyeHeight : eh;
            entry.eyeHeight = pEh;
            entry.eyePosition = [
              Number(pose.position[0]),
              Number(pose.position[1]) + pEh,
              Number(pose.position[2]),
            ];
          }
          if (pose && Number.isFinite(pose.yawDeg)) entry.yawDeg = Number(pose.yawDeg);
          if (pose && Number.isFinite(pose.pitchDeg)) entry.pitchDeg = Number(pose.pitchDeg);
        } catch {
          // Fall back to orbit/target if walkthrough pose unavailable.
        }
      }
      const sh = Number(read('cameraLensShift', 0));
      if (Number.isFinite(sh) && Math.abs(sh) > 1e-4) entry.lensShift = Math.max(-0.35, Math.min(0.35, sh));

      const existed = mergeBookmarkNameList(sceneBookmarkNames, savedBookmarks).some(
        (n) => n.toLowerCase() === name.toLowerCase(),
      );
      if (isBridgeProjectActive()) {
        try {
          const base = normalizeBaseUrl(read('bridgeUrl', ''));
          const resp = await fetch(apiUrl(base, '/project/bookmarks'), {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify(entry),
          });
          const data = await resp.json();
          if (!resp.ok || !data.ok) {
            throw new Error((data && data.error) || 'Failed to save view');
          }
          batch(() => {
            syncBookmarkState(sceneBookmarkNames, data.savedBookmarks || []);
            write('activeBookmark', name);
            write('viewerBookmarkName', '');
            write('frameSaveOpen', false);
            write('frameSaveName', '');
          });
          showToast((existed ? 'Updated "' : 'Saved "') + name + '"');
          return;
        } catch (err) {
          showToast('Save view failed: ' + ((err && err.message) || String(err)));
          return;
        }
      }
      const next = savedBookmarks.filter((b) => b && b.name.toLowerCase() !== name.toLowerCase());
      const prevIdx = savedBookmarks.findIndex((b) => b && b.name.toLowerCase() === name.toLowerCase());
      if (prevIdx >= 0) next.splice(prevIdx, 0, entry);
      else next.push(entry);
      savePref(bookmarkStorageKey(), JSON.stringify(next.slice(-64)));
      batch(() => {
        syncBookmarkState(sceneBookmarkNames, next.slice(-64));
        write('activeBookmark', name);
        write('viewerBookmarkName', '');
        write('frameSaveOpen', false);
        write('frameSaveName', '');
      });
      showToast((existed ? 'Updated "' : 'Saved "') + name + '"');
    },
  },

  'studio.autoFrameShot': {
    run: async () => {
      if (!read('hasModel', false) || read('frameAutoBusy', false)) return;
      const useBridge = isBridgeProjectActive() && bridgeCapabilities.has('auto-frame');
      const directCfg = getDirectConfig();
      const useDirect = isDirectConfigured(directCfg);
      if (!useBridge && !useDirect) {
        write(
          'frameAutoError',
          'Connect a Direct API key or bridge --frame-cmd in AI Settings to use Auto-frame.',
        );
        if (read('photoOpen', false)) syncPhotoStageLayout();
        openAutoFrameBackendModal();
        return;
      }
      const orient = resolvePhotoCaptureOrientation(undefined);
      const aspectRatio = orient === 'portrait' ? '3:4' : '4:3';
      const gen = ++frameAutoGen;
      if (frameAutoAbort) {
        try {
          frameAutoAbort.abort();
        } catch {
          // Ignore.
        }
      }
      const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
      frameAutoAbort = ctrl;
      const live0 = captureLiveCamera();
      const nav0 = String(read('navigation', 'orbit'));
      const eh0 = Number(read('frameEyeHeight', 1.65));
      frameUndoPose = {
        navigation: nav0,
        orbit: live0.orbit || String(read('lastCameraOrbit', '') || read('pinnedCameraOrbit', '')),
        target: live0.target || String(read('pinnedCameraTarget', '')),
        fieldOfView: String(read('fieldOfView', '')),
        maxFieldOfView: String(read('maxFieldOfView', '')),
        walkFov: Number(read('walkFov', 70)),
        eyeHeight: eh0,
        cameraLensShift: Number(read('cameraLensShift', 0)),
        frameLensMm: Number(read('frameLensMm', 0)),
        frameIsLevel: Boolean(read('frameIsLevel', false)),
        activeBookmark: String(read('activeBookmark', '')),
      };
      if (nav0 === 'walkthrough' || nav0 === 'fly') {
        const wtPose = captureWalkthroughPose(viewportElement(), eh0);
        if (wtPose) Object.assign(frameUndoPose, wtPose);
      }
      batch(() => {
        write('frameAutoBusy', true);
        write('frameAutoError', '');
        write('frameAutoStatus', 'Step 1/4 · Inspecting scene…');
        write('frameHasUndo', true);
        if (read('photoMode', false)) {
          write('frameOpen', false);
          write('sunOpen', false);
        }
      });
      if (read('photoOpen', false)) syncPhotoStageLayout();
      const history = [];
      let sceneSummary = null;
      let appliedAny = false;
      let appliedOnLastStep = false;
      let lastNote = '';
      let hadError = false;
      try {
        for (let step = 1; step <= 4; step++) {
          if (gen !== frameAutoGen) return;
          write('frameAutoStatus', 'Step ' + step + '/4 · Capturing view…');
          const snap = await captureSilentViewportSnapshot(768, orient);
          if (gen !== frameAutoGen) return;
          if (!sceneSummary) {
            sceneSummary = await fetchAutoFrameSceneSummary();
            if (gen !== frameAutoGen) return;
          }
          const live = captureLiveCamera();
          const nav = String(read('navigation', 'orbit'));
          const curOrbit = live.orbit || String(read('lastCameraOrbit', '') || read('pinnedCameraOrbit', ''));
          const curTarget = live.target || String(read('pinnedCameraTarget', ''));
          const sels = Array.isArray(read('selections', []))
            ? read('selections', []).map((s) => s && s.mesh).filter(Boolean).slice(0, 8)
            : [];
          write('frameAutoStatus', 'Step ' + step + '/4 · Evaluating framing…');
          let proposal;
          if (useBridge) {
            const base = normalizeBaseUrl(read('bridgeUrl', ''));
            const res = await fetch(apiUrl(base, '/project/frame'), {
              method: 'POST',
              headers: {'Content-Type': 'application/json'},
              signal: ctrl ? ctrl.signal : undefined,
              body: JSON.stringify({
                imageBase64: snap.imageBase64,
                mimeType: snap.mimeType,
                step,
                maxSteps: 4,
                navigation: nav,
                orbit: curOrbit,
                target: curTarget,
                fovDeg: snap.fovDeg,
                orientation: orient,
                aspectRatio,
                activeBookmark: String(read('activeBookmark', '')),
                selection: sels,
                history,
                sceneSummary,
              }),
            });
            const data = await res.json();
            if (!res.ok || !data.ok) {
              throw new Error((data && data.error) || 'Auto-frame HTTP ' + res.status);
            }
            proposal = parseAutoFrameJson(data.proposal);
          } else {
            const userText =
              'Evaluate the attached viewport screenshot and return the next camera JSON:\n' +
              JSON.stringify({
                step,
                maxSteps: 4,
                navigation: nav,
                orbit: curOrbit,
                target: curTarget,
                fovDeg: snap.fovDeg,
                orientation: orient,
                aspectRatio,
                activeBookmark: String(read('activeBookmark', '')),
                selection: sels,
                previousCritiques: history.slice(-4),
                sceneSummary,
              });
            proposal = await callDirectVisionAutoFrame(
              directCfg,
              snap.imageBase64,
              snap.mimeType,
              userText,
              ctrl ? ctrl.signal : undefined,
            );
          }
          if (gen !== frameAutoGen) return;
          if (proposal.orbit || proposal.target || proposal.eyePosition || proposal.fovDeg !== undefined) {
            applyCameraRelayPayload({...proposal, jump: true});
            appliedAny = true;
            appliedOnLastStep = true;
          } else {
            appliedOnLastStep = false;
          }
          const note = proposal.critique || (proposal.done ? 'Framing complete' : 'Adjusted camera');
          lastNote = note;
          history.push(note);
          write('frameAutoStatus', note);
          if (proposal.done) break;
          await new Promise((resolve) => setTimeout(resolve, 350));
          appliedOnLastStep = false;
        }
      } catch (err) {
        if (gen !== frameAutoGen) return;
        hadError = true;
        const msg = err && err.message ? err.message : String(err || 'Auto-frame failed');
        write('frameAutoError', msg.slice(0, 220));
        write('frameAutoStatus', '');
        if (read('photoOpen', false)) syncPhotoStageLayout();
      } finally {
        if (gen === frameAutoGen) {
          frameAutoAbort = null;
          write('frameAutoBusy', false);
          if (!appliedAny) {
            frameUndoPose = null;
            write('frameHasUndo', false);
          }
        }
      }
      if (gen === frameAutoGen && !hadError) {
        if (appliedAny && read('photoOpen', false)) {
          if (appliedOnLastStep) {
            await new Promise((resolve) => setTimeout(resolve, 150));
          }
          if (gen === frameAutoGen && read('photoOpen', false)) {
            await startPhotoCapture(orient);
          }
        } else if (!appliedAny) {
          showToast(lastNote || 'Framing already looks balanced');
        }
      }
    },
  },

  'studio.cancelAutoFrame': {
    run: () => {
      frameAutoGen += 1;
      if (frameAutoAbort) {
        try {
          frameAutoAbort.abort();
        } catch {
          // Ignore.
        }
        frameAutoAbort = null;
      }
      batch(() => {
        write('frameAutoBusy', false);
        write('frameAutoStatus', 'Auto-frame canceled');
      });
    },
  },

  'studio.undoFrame': {
    run: () => {
      const prev = frameUndoPose;
      if (!prev) return;
      frameUndoPose = null;
      const prevNav = prev.navigation || 'orbit';
      const tl = viewportElement();
      if (tl) {
        tl.removeAttribute('data-bookmark-name');
        if (prevNav === 'orbit') {
          exitWalkthroughIfEnteringOrbit(tl, 'orbit');
        } else if (prevNav === 'walkthrough' || prevNav === 'fly') {
          tl.setAttribute('navigation', prevNav);
        }
        if (prev.maxFieldOfView) tl.setAttribute('max-field-of-view', prev.maxFieldOfView);
        else tl.removeAttribute('max-field-of-view');
        if (prevNav === 'orbit') {
          if (prev.fieldOfView) tl.setAttribute('field-of-view', prev.fieldOfView);
          else tl.removeAttribute('field-of-view');
        }
      }
      batch(() => {
        write('viewerBookmarkName', '');
        write('navigation', prevNav);
        write('pinnedCameraOrbit', prev.orbit || '');
        write('lastCameraOrbit', prev.orbit || '');
        write('pinnedCameraTarget', prev.target || '');
        lastCameraTarget = prev.target || String(read('defaultCameraTarget', '')) || sceneDefaultTarget;
        lastWalkPitchDeg =
          typeof prev.pitchDeg === 'number' && Number.isFinite(prev.pitchDeg) ? prev.pitchDeg : NaN;
        write('fieldOfView', prev.fieldOfView || '');
        write('maxFieldOfView', prev.maxFieldOfView || '');
        write('walkFov', prev.walkFov || 70);
        write('frameEyeHeight', prev.eyeHeight || 1.65);
        const prevShift = Number(prev.cameraLensShift) || 0;
        write('cameraLensShift', prevShift);
        if (tl) {
          if (Math.abs(prevShift) > 1e-4) tl.setAttribute('camera-lens-shift', prevShift.toFixed(4));
          else tl.removeAttribute('camera-lens-shift');
        }
        write('frameLensMm', prev.frameLensMm || 0);
        write('frameIsLevel', Boolean(prev.frameIsLevel));
        write('activeBookmark', prev.activeBookmark || '');
        write('frameHasUndo', false);
        write('frameAutoStatus', 'Restored previous view');
        write('frameAutoError', '');
      });
      const hasEyePos = Array.isArray(prev.eyePosition) && prev.eyePosition.length >= 3;
      if (prev.orbit || prev.target || ((prevNav === 'walkthrough' || prevNav === 'fly') && hasEyePos)) {
        const act = {orbit: prev.orbit || undefined, target: prev.target || undefined, jump: true};
        if (prevNav === 'walkthrough' || prevNav === 'fly') {
          if (hasEyePos) act.eyePosition = prev.eyePosition;
          if (Number.isFinite(prev.yawDeg)) act.yawDeg = prev.yawDeg;
          if (Number.isFinite(prev.pitchDeg)) act.pitchDeg = prev.pitchDeg;
          if (Number.isFinite(prev.eyeHeight)) act.eyeHeight = prev.eyeHeight;
        }
        emitCameraAction(act);
      }
      if (read('photoOpen', false)) {
        syncPhotoStageLayout();
        setTimeout(() => {
          if (read('photoOpen', false)) void startPhotoCapture(undefined);
        }, 150);
      }
    },
  },

  'studio.dismissFrameError': {
    run: () => {
      write('frameAutoError', '');
      if (read('photoOpen', false)) syncPhotoStageLayout();
    },
  },

  'studio.toggleCutaway': {
    run: () => {
      const cur = String(read('cutawayMode', 'auto'));
      const next = cur === 'off' ? 'auto' : 'off';
      write('cutawayMode', next);
      const tl = viewportElement();
      if (tl) {
        if (next === 'off') tl.setAttribute('cutaway', 'off');
        else tl.removeAttribute('cutaway');
      }
    },
  },

  'studio.hideSelectedMeshes': {
    run: () => {
      const sels = Array.isArray(read('selections', [])) ? read('selections', []) : [];
      if (sels.length === 0) return;
      const cur = Array.isArray(read('hiddenMeshList', [])) ? read('hiddenMeshList', []).slice() : [];
      const seen = new Set(cur);
      let added = 0;
      for (const s of sels) {
        const name = String((s && s.mesh) || '').trim();
        if (name && !seen.has(name)) {
          seen.add(name);
          cur.push(name);
          added += 1;
        }
      }
      if (added === 0) return;
      const encoded = JSON.stringify(cur);
      clearSelection();
      batch(() => {
        write('hiddenMeshList', cur);
        write('hiddenMeshesStr', encoded);
      });
      showToast('Hid ' + added + (added === 1 ? ' mesh' : ' meshes'));
    },
  },

  'studio.restoreHiddenMeshes': {
    run: () => {
      const cur = Array.isArray(read('hiddenMeshList', [])) ? read('hiddenMeshList', []) : [];
      if (cur.length === 0) return;
      batch(() => {
        write('hiddenMeshList', []);
        write('hiddenMeshesStr', '');
      });
      showToast('Restored hidden meshes');
    },
  },

  'studio.resetCamera': {
    run: () => {
      resetCameraToDefault();
    },
  },

  'studio.loadDemo': {
    run: async ({args}) => {
      const id = String((args && args.id) || '').trim();
      if (!id) return;
      if (demoCatalog.length === 0) await loadDemoManifest();
      await loadDemoById(id, true);
    },
  },

  'studio.setViewOption': {
    run: ({args}) => {
      const key = String((args && args.key) || '');
      const raw = args ? args.value : undefined;
      const tl = document.querySelector('three-live');
      if (key === 'autoRotate') {
        const next = raw === true || raw === 'true' || raw === 1 || raw === '1';
        userTouchedView = true;
        if (next) {
          if (String(read('navigation', 'orbit')) === 'walkthrough') {
            write('navigation', 'orbit');
          }
          ensureCameraOutsideRoomForAutoRotate();
        }
        write('autoRotate', next);
      } else if (key === 'exposure') {
        const n = Number(raw);
        if (!Number.isFinite(n)) return;
        const clamped = Math.max(0.4, Math.min(2.5, n));
        userTouchedView = true;
        batch(() => {
          write('viewExposureAuto', false);
          write('viewExposure', clamped);
          write('viewExposureAttr', String(clamped));
          write('viewExposureLabel', clamped.toFixed(2));
        });
        if (tl) setAttrIfChanged(tl, 'exposure', clamped);
      } else if (key === 'exposureAuto') {
        const next = raw === true || raw === 'true' || raw === 1 || raw === '1';
        const curRaw = Number(read('viewExposure', DEFAULT_VIEW_EXPOSURE));
        const cur = Number.isFinite(curRaw) ? Math.max(0, curRaw) : DEFAULT_VIEW_EXPOSURE;
        const nextAttr = next ? 'auto' : String(cur);
        userTouchedView = true;
        batch(() => {
          write('viewExposureAuto', next);
          write('viewExposureAttr', nextAttr);
          write('viewExposureLabel', next ? 'Auto' : cur.toFixed(2));
        });
        if (tl) setAttrIfChanged(tl, 'exposure', nextAttr);
      } else if (key === 'toneMapping') {
        const s = String(raw || '').trim().toLowerCase();
        if (s !== 'neutral' && s !== 'aces' && s !== 'agx' && s !== 'reinhard') return;
        userTouchedView = true;
        write('viewToneMapping', s);
      } else if (key === 'bloom') {
        const n = Number(raw);
        if (!Number.isFinite(n)) return;
        const clamped = Math.max(0, Math.min(1, n));
        userTouchedView = true;
        batch(() => {
          write('viewBloom', clamped);
          write('viewBloomLabel', clamped.toFixed(2));
        });
      } else if (key === 'explode') {
        const n = Number(raw);
        if (!Number.isFinite(n)) return;
        const clamped = Math.max(0, Math.min(1, n));
        batch(() => {
          write('explode', clamped);
          write('explodeLabel', Math.round(clamped * 100) + '%');
        });
      } else if (key === 'sectionAxis') {
        const axis = String(raw || 'none').trim().toLowerCase();
        if (axis !== 'none' && axis !== 'x' && axis !== 'y' && axis !== 'z') return;
        if (axis === 'none') {
          batch(() => {
            write('sectionAxis', 'none');
            write('sectionOffset', 0.5);
            write('sectionOffsetLabel', '50%');
            write('sectionFlipped', false);
            write('sectionPlane', 'none');
          });
        } else {
          const offset = 0.5;
          const flipped = Boolean(read('sectionFlipped', false));
          const resolved = computeSectionPlaneValue(axis, offset, flipped);
          batch(() => {
            write('sectionAxis', axis);
            write('sectionOffset', offset);
            write('sectionOffsetLabel', resolved.label);
            write('sectionPlane', resolved.spec);
          });
        }
      } else if (key === 'sectionOffset') {
        const n = Number(raw);
        if (!Number.isFinite(n)) return;
        const clamped = Math.max(0, Math.min(1, n));
        const axis = String(read('sectionAxis', 'none'));
        if (axis !== 'x' && axis !== 'y' && axis !== 'z') return;
        const flipped = Boolean(read('sectionFlipped', false));
        const resolved = computeSectionPlaneValue(axis, clamped, flipped);
        batch(() => {
          write('sectionOffset', clamped);
          write('sectionOffsetLabel', resolved.label);
          write('sectionPlane', resolved.spec);
        });
      } else if (key === 'sectionFlip') {
        const nextFlipped = raw === true || raw === 'true' || raw === 1 || raw === '1';
        const axis = String(read('sectionAxis', 'none'));
        if (axis !== 'x' && axis !== 'y' && axis !== 'z') {
          write('sectionFlipped', nextFlipped);
          return;
        }
        const offset = Number(read('sectionOffset', 0.5));
        const resolved = computeSectionPlaneValue(axis, Number.isFinite(offset) ? offset : 0.5, nextFlipped);
        batch(() => {
          write('sectionFlipped', nextFlipped);
          write('sectionOffsetLabel', resolved.label);
          write('sectionPlane', resolved.spec);
        });
      } else if (key === 'sectionCap') {
        const norm =
          raw === true || raw === 1
            ? 'solid'
            : raw === false || raw === 0
              ? 'none'
              : String(raw || '').trim().toLowerCase();
        if (norm !== 'solid' && norm !== 'none') return;
        write('sectionCap', norm);
      } else if (key === 'spatialMeasure') {
        const mode = String(raw || 'none').trim().toLowerCase();
        if (mode !== 'none' && mode !== 'bounds' && mode !== 'tape') return;
        const readout = mode === 'bounds' ? formatBoundsReadout(tl) : '';
        batch(() => {
          write('spatialMeasure', mode);
          write('measureReadout', readout);
        });
        if (mode === 'tape') {
          showToast('Tape measure: click two points on the model (Esc to clear)');
        } else if (mode === 'bounds' && readout) {
          showToast('Bounds: ' + readout);
        }
      }
    },
  },

  'studio.clearMeasure': {
    run: () => {
      batch(() => {
        write('measureReadout', '');
        write('measureClearRevision', (Number(read('measureClearRevision', 0)) || 0) + 1);
      });
      showToast('Measurements cleared');
    },
  },

  'studio.onMeasureStart': {
    run: () => {
      if (String(read('spatialMeasure', 'none')) === 'tape') {
        write('measureReadout', 'Point 1 set — click second point');
        showToast('Point 1 set — click a second point to measure (Esc to cancel)');
      }
    },
  },

  'studio.onMeasureComplete': {
    run: ({args}) => {
      const formatted = String((args && args.formatted) || '').trim();
      const meters = Number(args && args.distanceMeters);
      const label =
        formatted ||
        (Number.isFinite(meters)
          ? meters < 1
            ? (meters * 100).toFixed(1) + ' cm'
            : meters.toFixed(2) + ' m'
          : '');
      if (label) {
        write('measureReadout', 'Last: ' + label);
        showToast('Measured: ' + label + ' (click two points for another, Esc to clear)');
      }
    },
  },

  'studio.resetView': {
    run: () => {
      resetViewState(true);
      resetCameraToDefault();
    },
  },

  'studio.closeProject': {
    run: () => {
      refreshCurrentLocalNavSnapshot();
      closeProjectToHome({pushHistory: true});
    },
  },

  'studio.reopenBridgeProject': {
    run: () => {
      refreshCurrentLocalNavSnapshot();
      const url = String(read('bridgeUrl', ''));
      void connectBridge(url, false, false, {pushHistory: true});
    },
  },

  'studio.exportModel': {
    run: async ({args}) => {
      const format = String((args && args.format) || 'glb').trim().toLowerCase();
      if (!read('hasModel', false)) {
        showToast('Open a model before exporting');
        return;
      }
      const primaryUrl = String(read('primaryGlbExportUrl', '')).trim();
      const slug = slugifyFilename(read('title', '') || read('modelFile', '') || read('entryFile', ''), 'scene');
      if (format === 'js') {
        const code = await resolveCurrentSource();
        if (!code || !code.trim()) {
          showToast('No scene script available to download');
          return;
        }
        const rawEntry = String(read('entryFile', '')).trim();
        const fn = (rawEntry ? rawEntry.split('/').pop() : '') || slug + '.js';
        downloadTextScript(code, fn);
        return;
      }
      if (format === 'glb' && primaryUrl) {
        const fn = String(read('modelFile', '')).trim() || slug + '.glb';
        triggerBlobDownload(primaryUrl, fn, false);
        showToast('Downloading ' + fn);
        return;
      }
      const tl = document.querySelector('three-live');
      if (!tl) {
        showToast('3D viewer is still initializing');
        return;
      }
      try {
        if (format === 'glb') {
          if (typeof tl.exportScene !== 'function') {
            showToast('GLB export unavailable');
            return;
          }
          showToast('Exporting ' + slug + '.glb...');
          const blob = await tl.exportScene({binary: true});
          triggerBlobDownload(URL.createObjectURL(blob), slug + '.glb', true);
          showToast('Exported ' + slug + '.glb');
        } else if (format === 'usdz') {
          showToast('Exporting ' + slug + '.usdz...');
          let url = '';
          if (typeof tl.prepareUSDZ === 'function') {
            url = await tl.prepareUSDZ();
          }
          if (!url) {
            const createUsdz = window.ThreeLiveBundle && window.ThreeLiveBundle.createUSDZBlob;
            if (typeof createUsdz !== 'function' || typeof tl.exportScene !== 'function') {
              showToast('USDZ export unavailable');
              return;
            }
            const raw = typeof tl.getLoadedModel === 'function' ? tl.getLoadedModel() : null;
            const src = raw || (await (await tl.exportScene({binary: true})).arrayBuffer());
            url = URL.createObjectURL(createUsdz(src));
          }
          triggerBlobDownload(url, slug + '.usdz', true);
          showToast('Exported ' + slug + '.usdz');
        } else {
          showToast('Unsupported export format: ' + format);
        }
      } catch (err) {
        showToast('Export failed: ' + (err && err.message ? err.message : String(err)));
      }
    },
  },

  'studio.shareLink': {
    run: async () => {
      let link = null;
      try {
        link = await buildShareUrl(shareBaseUrl());
      } catch (err) {
        showToast('Share link failed: ' + (err && err.message ? err.message : String(err)));
        return;
      }
      if (!link) {
        showToast('Share link works for single-file .js scenes, demos, and https:// model URLs (export .glb to share local files)');
        return;
      }
      try {
        await writeClipboardText(link.url);
        showToast(
          link.isDemo
            ? 'Copied demo link'
            : localPatchUndoDepth > 0
              ? 'Copied share link (fast patches are not included)'
              : 'Copied share link',
        );
      } catch {
        showToast('Could not write link to clipboard');
      }
    },
  },

  'studio.openOnPhone': {
    run: async () => {
      if (Boolean(read('phoneQrOpen', false))) {
        write('phoneQrOpen', false);
        return;
      }
      // A phone cannot reach this computer's localhost.
      const host = window.location ? window.location.hostname : '';
      const base = /^(localhost|127\.|\[::1\]|0\.0\.0\.0)/.test(host) ? PUBLIC_STUDIO_URL : shareBaseUrl();
      let qr = '';
      let note = '';
      try {
        const link = await buildShareUrl(base);
        if (!link) {
          note = 'This model is a file on your computer, so a phone cannot open it from a link. Open the file in Studio on your phone instead.';
        } else {
          qr = qrDataUrl(link.url);
          note = qr
            ? 'Point your phone camera at the code, then tap View in AR.'
            : 'This scene is too long for a QR code. Copy the link from the Project tab and send it to your phone.';
          if (qr && localPatchUndoDepth > 0) note += ' Fast patches are not included.';
        }
      } catch (err) {
        note = 'Could not make a link: ' + (err && err.message ? err.message : String(err));
      }
      batch(() => {
        write('phoneQr', qr);
        write('phoneQrNote', note);
        write('phoneQrOpen', true);
      });
    },
  },

  'studio.setRoomPreview': {
    run: async ({args}) => {
      if (args && args.on) {
        if (viewportElement()?.viewer?.bounds) await applyRoomPreview();
      } else {
        write('roomPreview', false);
        write('roomBusy', false);
        clearRoomPreview();
      }
    },
  },

  'studio.activateAR': {
    run: async () => {
      const tl = document.querySelector('three-live');
      if (!tl || typeof tl.activateAR !== 'function') {
        showToast('AR is unavailable on this device');
        return;
      }
      if (/Android/i.test(navigator.userAgent || '') && !(await browserHasLiveAr())) {
        // Scene Viewer can still open a hosted .glb, but not a scene that runs in this tab.
        if (!/^https?:/i.test(String(read('modelUrl', '')))) {
          showToast(
            'This browser says AR is not available. Install or update Google Play Services for AR, then reload in Chrome. Work profiles may block it.',
            9000,
          );
          return;
        }
      }
      try {
        tl.setAttribute('ar', '');
        const res = await tl.activateAR();
        if (res && res.started === false) {
          showToast(res.reason || res.error || 'AR session did not start');
        }
      } catch (err) {
        showToast('AR unavailable: ' + (err && err.message ? err.message : String(err)));
      }
    },
  },

  'studio.enterPhotoMode': {
    run: () => {
      if (!read('hasModel', false)) {
        showToast('Open a model before opening Photo mode');
        return;
      }
      const orient = resolvePhotoCaptureOrientation(undefined);
      let canShare = false;
      try {
        if (typeof navigator !== 'undefined' && typeof navigator.canShare === 'function' && typeof File === 'function') {
          canShare = Boolean(navigator.canShare({files: [new File([new Uint8Array(1)], 'photo.png', {type: 'image/png'})]}));
        }
      } catch {
        canShare = false;
      }
      batch(() => {
        write('photoMode', true);
        write('photoOpen', false);
        write('photoOrientation', orient);
        write('photoCanNativeShare', canShare);
        write('layersOpen', false);
        write('sunOpen', false);
        write('frameOpen', false);
        write('frameSaveOpen', false);
        write('frameAutoError', '');
        write('photoError', '');
      });
      updateBackendStatus();
      syncPhotoStageLayout(0, 0);
    },
  },

  'studio.reframePhoto': {
    run: () => {
      reframePhoto();
    },
  },

  'studio.exitPhotoMode': {
    run: () => {
      exitPhotoMode();
    },
  },

  'studio.shootPhoto': {
    run: async ({args}) => {
      if (!read('hasModel', false)) {
        showToast('Open a model before capturing a photo');
        return;
      }
      if (read('photoBusy', false) || read('photoRendering', false) || read('frameAutoBusy', false)) return;
      const action = String((args && args.action) || 'photoreal').trim().toLowerCase();
      if (action === 'photoreal') {
        updateBackendStatus();
        const cap = resolvePhotoCapability();
        if (!cap.canPhotoreal) {
          if (String(read('backendMode', 'bridge')).trim().toLowerCase() === 'offline') {
            showToast('Switch out of Offline mode in AI settings to render photoreal');
          }
          batch(() => {
            write('backendModalTab', '');
            write('backendModalNotice', '');
            write('backendModalContext', '');
            write('photoSettingsOpen', true);
            write('backendModalOpen', true);
          });
          return;
        }
      }
      if (action === 'cycles') {
        updateBackendStatus();
        if (!Boolean(read('bridgeConnected', false)) || !bridgeCapabilities.has('cycles')) {
          showToast('Start the local bridge with --blender-bin blender to render with Cycles');
          return;
        }
        if (!isBridgeProjectActive()) {
          showToast('Cycles rendering requires an active bridge project');
          return;
        }
      }
      clearSelection();
      batch(() => {
        write('frameOpen', false);
        write('frameSaveOpen', false);
        write('sunOpen', false);
        write('frameAutoError', '');
      });
      const opensOverlay = action === 'photoreal' || action === 'cycles';
      const ok = await startPhotoCapture(undefined, opensOverlay);
      if (!ok) {
        if (opensOverlay && read('photoMode', false)) {
          write('photoOpen', false);
        }
        return;
      }
      if (action === 'photoreal') {
        await runPhotorealRender({tweak: '', prompt: String(read('photoScenePrompt', '') || '')});
      } else if (action === 'cycles') {
        await runCyclesRender();
      } else if (action === 'save') {
        await saveCurrentPhoto('3d');
      } else if (action === 'share') {
        await shareCurrentPhoto('3d');
      }
    },
  },

  'studio.capturePhoto': {
    run: async () => {
      await startPhotoCapture(undefined, true);
    },
  },

  'studio.setPhotoOrientation': {
    run: async ({args}) => {
      const raw = args && args.orientation !== undefined ? String(args.orientation) : '';
      const next = resolvePhotoCaptureOrientation(raw);
      if (
        String(read('photoOrientation', '')) === next &&
        read('photoOpen', false) &&
        !read('photoBusy', false)
      ) {
        return;
      }
      if (read('photoOpen', false) && read('hasModel', false)) {
        await startPhotoCapture(next, true);
      } else {
        write('photoOrientation', next);
        syncPhotoStageLayout(0, 0);
      }
    },
  },

  'studio.onPhotoCaptured': {
    run: async ({args}) => {
      const ev = args || {};
      const gen = photoCaptureGen;
      if (ev.error) {
        write('photoBusy', false);
        showToast('Photo capture failed: ' + String(ev.error));
        return;
      }
      const filePath = String(ev.filePath || '').trim();
      if (!filePath) {
        write('photoBusy', false);
        return;
      }
      try {
        const res = await fetch(filePath);
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const blob = await res.blob();
        if (gen !== photoCaptureGen) return;
        let visibleNames = [];
        try {
          if (typeof ev.visibleNamesJson === 'string' && ev.visibleNamesJson) {
            visibleNames = JSON.parse(ev.visibleNamesJson);
          }
        } catch {
          // Ignore.
        }
        const fov = Number(ev.fovDeg);
        await applyCapturedPhotoBlob(blob, gen, Number.isFinite(fov) && fov > 0 ? fov : undefined, visibleNames);
      } catch (err) {
        if (gen !== photoCaptureGen) return;
        write('photoBusy', false);
        showToast('Photo load failed: ' + (err && err.message ? err.message : String(err)));
      }
    },
  },

  'studio.photorealRender': {
    run: async ({args}) => {
      await runPhotorealRender(args);
    },
  },

  'studio.renderCycles': {
    run: async ({args}) => {
      await runCyclesRender(args);
    },
  },

  'studio.savePhoto': {
    run: async ({args}) => {
      await saveCurrentPhoto(args && args.variant);
    },
  },

  'studio.sharePhoto': {
    run: async ({args}) => {
      await shareCurrentPhoto(args && args.variant);
    },
  },

  'studio.openPhotoAiSettings': {
    run: () => {
      // Reuse the single AI Backend dialog on top of Photo Preview without
      // closing the captured photo or changing the Edit pane's `backendMode`.
      batch(() => {
        write('backendModalTab', '');
        write('backendModalNotice', '');
        write('backendModalContext', '');
        write('photoSettingsOpen', true);
        write('backendModalOpen', true);
      });
      updateBackendStatus();
    },
  },

  'studio.openAutoFrameAiSettings': {
    run: () => {
      // Open the single AI Backend dialog without changing live or persisted
      // `backendMode` (so dismissing preserves Bridge/Offline).
      openAutoFrameBackendModal();
    },
  },

  'studio.dismissPhotoError': {
    run: () => {
      batch(() => {
        write('photoError', '');
        write('photoErrorSource', '');
      });
      if (read('photoOpen', false)) syncPhotoStageLayout();
    },
  },

  'studio.openCreateDialog': {
    run: ({args}) => {
      const intent = String((args && args.intent) || (read('hasModel', false) ? 'replace' : 'create'));
      const tab = String((args && args.tab) || 'open');
      sampleAduReqGen += 1;
      revokeCreateMediaBlobUrls();
      createOpenEntries = [];
      createMediaEntries = [];
      batch(() => {
        write('createModalIntent', intent === 'replace' ? 'replace' : 'create');
        write('createTab', tab === 'prompt' || tab === 'paste' || tab === 'media' ? tab : 'open');
        write('createQueuedFiles', []);
        write('createOpenNotice', '');
        write('createUrl', '');
        write('createUrlBusy', false);
        write('createError', '');
        write('createPasteBusy', false);
        write('createMediaFiles', []);
        write('createMediaPrompt', '');
        write('createMediaWorkflow', 'general');
        write('createMediaSampleBusy', false);
        write('createMediaBusy', false);
        write('createPromptText', '');
        write('createPromptWorkflow', 'general');
        write('createPromptBusy', false);
        write('historyOpen', false);
        write('layersOpen', false);
        write('sunOpen', false);
        write('createModalOpen', true);
      });
      syncCreateMediaCapability();
    },
  },

  'studio.closeCreateDialog': {
    run: () => {
      closeCreateDialog();
    },
  },

  'studio.pickCreateFiles': {
    run: async ({args}) => {
      const kind = String((args && args.kind) || 'open');
      const picker = aether() && aether().device && aether().device.showFilePicker;
      if (typeof picker !== 'function') {
        showToast('File picker unavailable');
        return;
      }
      const mimeTypes =
        kind === 'media'
          ? ['.png', '.jpg', '.jpeg', '.webp', '.pdf', 'image/*', 'application/pdf']
          : [
              '.glb',
              '.gltf',
              '.js',
              '.mjs',
              '.bin',
              '.png',
              '.jpg',
              '.jpeg',
              '.webp',
              '.ktx2',
              '.hdr',
              '.exr',
              '.svg',
              'model/gltf-binary',
              'model/gltf+json',
              'text/javascript',
              'application/javascript',
              'image/*',
            ];
      try {
        const res = await picker({mimeTypes, multiple: true});
        if (!res || res.status !== 'picked' || !Array.isArray(res.files) || res.files.length === 0) return;
        write('createError', '');
        if (kind === 'media') {
          queueCreateMediaEntries(res.files);
        } else {
          await handleCreateOpenPicked(res.files);
        }
      } catch (err) {
        write('createError', 'File picker error: ' + (err && err.message ? err.message : String(err)));
      }
    },
  },

  'studio.removeCreateFile': {
    run: ({args}) => {
      if (read('createMediaBusy', false)) return;
      const kind = String((args && args.kind) || 'open');
      const clearAll = args && (args.all === true || args.all === 'true');
      const id = String((args && args.id) || '');
      if (kind === 'media' && clearAll) {
        sampleAduReqGen += 1;
        write('createMediaSampleBusy', false);
        revokeCreateMediaBlobUrls();
        createMediaEntries = [];
        syncCreateMediaUi();
        return;
      }
      if (!id) return;
      if (kind === 'media') {
        const removed = createMediaEntries.find((e) => e.id === id);
        if (removed && !removed.file && typeof removed.uri === 'string' && removed.uri.startsWith('blob:')) {
          try {
            URL.revokeObjectURL(removed.uri);
          } catch {
            // Ignore.
          }
        }
        createMediaEntries = createMediaEntries.filter((e) => e.id !== id);
        syncCreateMediaUi();
      } else {
        const removed = createOpenEntries.find((e) => e.id === id);
        if (removed && !removed.file && typeof removed.uri === 'string' && removed.uri.startsWith('blob:')) {
          try {
            URL.revokeObjectURL(removed.uri);
          } catch {
            // Ignore.
          }
        }
        createOpenEntries = createOpenEntries.filter((e) => e.id !== id);
        syncCreateOpenUi();
      }
    },
  },

  'studio.submitCreateFiles': {
    run: async () => {
      if (createOpenEntries.length === 0) return;
      const entries = createOpenEntries.slice();
      if (!entries.some((e) => /\.(glb|gltf|m?js)$/i.test(String(e.name || '')))) {
        write('createError', 'Add a .glb, .gltf, or .js file as the scene entry.');
        return;
      }
      const entryItem = entries.find((e) => e.isEntry);
      cancelDirectMediaBuild(true);
      write('createError', '');
      try {
        const ok = await uploadOrOpenEntries(entries, {
          entryName: entryItem ? entryItem.name : '',
          forceLocal: !isCreateOpenUsingBridge(),
          throwOnError: true,
        });
        if (ok) {
          createOpenEntries = [];
          batch(() => {
            write('createQueuedFiles', []);
            write('createOpenNotice', '');
            write('createModalOpen', false);
          });
        }
      } catch (err) {
        write('createError', (err && err.message) || String(err));
      }
    },
  },

  'studio.openFromUrl': {
    run: async ({args}) => {
      if (read('createUrlBusy', false) || read('createPasteBusy', false)) return;
      const inputEl = typeof document !== 'undefined' ? document.getElementById('studio_create_url_input') : null;
      const raw = String(
        (args && args.url) || (inputEl && typeof inputEl.value === 'string' ? inputEl.value : read('createUrl', '')),
      ).trim();
      if (!raw) {
        write('createError', 'Enter a .glb, .gltf, or .js URL');
        return;
      }
      const gen = ++hashLoadGen;
      cancelDirectMediaBuild(true);
      batch(() => {
        write('createUrl', raw);
        write('createUrlBusy', true);
        write('createError', '');
      });
      try {
        // Support pasting Studio #s=z: / #s=b: / #p= share URLs directly
        // (unless the URL path itself points directly to a model/script file).
        const hashIdx = raw.indexOf('#');
        const beforeHash = hashIdx >= 0 ? raw.slice(0, hashIdx) : raw;
        const beforeHashPath = beforeHash.split('?')[0];
        let targetRaw = raw;
        let explicitConfig = '';
        if (hashIdx >= 0 && !/\.(glb|gltf|m?js)$/i.test(beforeHashPath)) {
          const hp = new URLSearchParams(raw.slice(hashIdx + 1));
          const sParam = hp.get('s');
          if (sParam) {
            const code = await decodeSceneParam(sParam);
            if (gen !== hashLoadGen) return;
            refreshCurrentLocalNavSnapshot();
            const prevSnap = captureSceneSnapshot();
            beginPendingCompile('url', prevSnap, 'shared.js', false, '', {
              sceneCode: sParam,
              push: true,
            });
            localOverrideSession = true;
            openLocalScript('shared.js', code, {
              title: 'Shared scene',
              summary: 'Shared link',
              viewerConfig: DEMO_VIEWER_CONFIG,
              silentLoading: true,
              keepBlobUrls: true,
            });
            return;
          }
          const pParam = hp.get('p');
          if (pParam) {
            if (demoCatalog.length === 0) await loadDemoManifest();
            if (gen !== hashLoadGen) return;
            if (!findDemo(pParam)) {
              batch(() => {
                write('createUrlBusy', false);
                write('createError', 'Unknown demo "' + pParam + '"');
              });
              return;
            }
            const ok = await loadDemoById(pParam, true);
            write('createUrlBusy', false);
            if (ok) write('createModalOpen', false);
            else write('createError', 'Failed to load demo "' + pParam + '"');
            return;
          }
        }
        const qIdx = beforeHash.indexOf('?');
        if (qIdx >= 0 && !/\.(glb|gltf|m?js)$/i.test(beforeHashPath)) {
          const sp = new URLSearchParams(beforeHash.slice(qIdx + 1));
          const qModel = String(sp.get('model') || '').trim();
          const qConfig = String(sp.get('config') || '').trim();
          const qDemo = String(sp.get('demo') || '').trim();
          if (!qModel && qDemo) {
            if (demoCatalog.length === 0) await loadDemoManifest();
            if (gen !== hashLoadGen) return;
            if (!findDemo(qDemo)) {
              batch(() => {
                write('createUrlBusy', false);
                write('createError', 'Unknown demo "' + qDemo + '"');
              });
              return;
            }
            const ok = await loadDemoById(qDemo, true);
            write('createUrlBusy', false);
            if (ok) write('createModalOpen', false);
            else write('createError', 'Failed to load demo "' + qDemo + '"');
            return;
          }
          if (qModel) {
            targetRaw = qModel;
            explicitConfig = qConfig;
          }
        }
        await openModelFromUrl(targetRaw, true, {
          allowExternalJs: true,
          silentToast: true,
          throwOnError: true,
          silentLoading: true,
          trackPending: true,
          config: explicitConfig,
        });
      } catch (err) {
        clearPendingCompile();
        batch(() => {
          write('createUrlBusy', false);
          write('createError', (err && err.message) || String(err));
        });
      }
    },
  },

  'studio.loadStarterScript': {
    run: async () => {
      write('createError', '');
      try {
        if (demoCatalog.length === 0) await loadDemoManifest();
        const preset = findDemo('espresso') || demoCatalog.find((d) => d.featured) || demoCatalog[0];
        if (!preset) {
          throw new Error('No example scenes are available');
        }
        const res = await fetch(sceneAssetUrl(preset.file), {cache: 'no-store'});
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const code = await res.text();
        batch(() => {
          write('createPasteFilename', preset.file);
          write('createPasteCode', code);
          write('createError', '');
        });
      } catch (err) {
        write('createError', 'Could not load example: ' + ((err && err.message) || String(err)));
      }
    },
  },

  'studio.compilePastedScript': {
    run: async ({args}) => {
      if (read('createPasteBusy', false) || read('createUrlBusy', false)) return;
      const ta = typeof document !== 'undefined' ? document.getElementById('studio_create_paste_input') : null;
      const code = String(
        (args && typeof args.code === 'string' ? args.code : '') ||
          (ta && typeof ta.value === 'string' ? ta.value : read('createPasteCode', '')),
      );
      if (!code.trim()) {
        write('createError', 'Paste a Three.js script first');
        return;
      }
      hashLoadGen += 1;
      cancelDirectMediaBuild(true);
      const rawName = String((args && args.filename) || read('createPasteFilename', 'scene.js')).trim() || 'scene.js';
      const filename = /\.m?js$/i.test(rawName) ? rawName : rawName + '.js';
      batch(() => {
        write('createPasteFilename', filename);
        write('createPasteCode', code);
        write('createPasteBusy', true);
        write('createError', '');
      });
      if (isBridgeProjectActive() && read('createModalIntent', 'create') === 'replace') {
        const base = normalizeBaseUrl(read('bridgeUrl', ''));
        try {
          const res = await fetch(apiUrl(base, '/project/files'), {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({
              path: filename,
              content: code,
              rebuild: true,
              summary: 'Pasted ' + filename,
            }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error((data && data.error) || 'HTTP ' + res.status);
          if (data && data.project) applyProject(data.project, base, false);
          batch(() => {
            write('createPasteBusy', false);
            write('createModalOpen', false);
          });
          showToast('Saved & compiled ' + filename);
        } catch (err) {
          batch(() => {
            write('createPasteBusy', false);
            write('createError', (err && err.message) || String(err));
          });
        }
        return;
      }
      refreshCurrentLocalNavSnapshot();
      const prevSnap = captureSceneSnapshot();
      localOverrideSession = true;
      beginPendingCompile('paste', prevSnap, filename, false, '', {
        clearScene: true,
        push: true,
        recordLocalNav: true,
      });
      openLocalScript(filename, code, {
        title: filename.replace(/\.m?js$/i, ''),
        summary: 'Pasted script',
        viewerConfig: DEMO_VIEWER_CONFIG,
        silentLoading: true,
        keepBlobUrls: true,
      });
    },
  },

  'studio.setCreateMediaWorkflow': {
    run: ({args}) => {
      if (read('createMediaBusy', false)) return;
      const raw = String((args && args.workflow) || 'general').trim().toLowerCase();
      write('createMediaWorkflow', raw === 'architecture' ? 'architecture' : 'general');
      syncCreateMediaCapability();
    },
  },

  'studio.loadSampleAduDrawings': {
    run: async () => {
      const reqGen = ++sampleAduReqGen;
      batch(() => {
        write('createMediaSampleBusy', true);
        write('createError', '');
      });
      try {
        const res = await fetch(studioAssetUrl('samples/pacific-adu/manifest.json'), {cache: 'no-store'});
        if (!res.ok) throw new Error('Sample ADU drawings are not bundled in this build.');
        const manifest = await res.json();
        const sheets = Array.isArray(manifest && manifest.sheets) ? manifest.sheets : [];
        if (sheets.length === 0) throw new Error('Sample ADU manifest contains no sheets.');
        const loaded = [];
        for (const sh of sheets) {
          const fname = String((sh && sh.file) || '').trim();
          if (!fname || fname === '.' || /[\\/]/.test(fname) || fname.includes('..')) continue;
          const url = studioAssetUrl('samples/pacific-adu/' + encodeURIComponent(fname));
          const imgRes = await fetch(url, {cache: 'no-store'});
          if (!imgRes.ok) throw new Error('Failed to load sample sheet ' + fname);
          const blob = await imgRes.blob();
          const mime = String((sh && sh.mimeType) || 'image/png');
          const fileObj =
            typeof File === 'function' ? new File([blob], fname, {type: mime}) : blob;
          loaded.push({name: fname, file: fileObj, uri: url, size: Number(blob.size) || 0, isSampleAdu: true});
        }
        if (loaded.length === 0) throw new Error('Sample ADU manifest contains no valid sheets.');
        if (reqGen !== sampleAduReqGen) return;
        revokeCreateMediaBlobUrls();
        createMediaEntries = [];
        queueCreateMediaEntries(loaded);
        batch(() => {
          write('createMediaWorkflow', 'architecture');
          if (!String(read('createMediaPrompt', '')).trim()) {
            write('createMediaPrompt', SAMPLE_ADU_PROMPT);
          }
          write('createMediaSampleBusy', false);
        });
        syncCreateMediaCapability();
        showToast('Loaded ' + loaded.length + ' Pacific ADU sample sheets (Architecture mode)');
      } catch (err) {
        if (reqGen !== sampleAduReqGen) return;
        batch(() => {
          write('createMediaSampleBusy', false);
          write('createError', (err && err.message) || String(err));
        });
      }
    },
  },

  'studio.setCreatePromptWorkflow': {
    run: ({args}) => {
      if (read('createPromptBusy', false)) return;
      const raw = String((args && args.workflow) || 'general').trim().toLowerCase();
      write('createPromptWorkflow', raw === 'architecture' ? 'architecture' : 'general');
      syncCreateMediaCapability();
    },
  },

  'studio.openCreateAiSettings': {
    run: ({args}) => {
      const mode = String((args && args.mode) || '');
      const ctx = String((args && args.context) || '') === 'create-prompt' ? 'create-prompt' : 'create-media';
      batch(() => {
        write('photoSettingsOpen', false);
        write('bridgeSetupOpen', mode === 'bridge');
        write('backendModalTab', mode === 'bridge' ? 'bridge' : '');
        write('backendModalContext', ctx);
        write(
          'backendModalNotice',
          ctx === 'create-prompt'
            ? 'Configure a Direct API key for multi-pass text-to-3D generation with visual refinement, or connect a local Bridge + AI runner for full MCP + GLB builds.'
            : 'Configure a Direct API key for multi-image drafts (plus native PDFs on Gemini/Anthropic) with 2 visual refinement passes, or connect a local Bridge + AI runner for full MCP reconstruction and GLB audits.',
        );
        write('backendModalOpen', true);
      });
    },
  },

  'studio.submitCreateFromPrompt': {
    run: async ({args}) => {
      if (submitCreatePromptInFlight || read('createPromptBusy', false)) return;
      if (read('isEditing', false)) {
        write('createError', 'An AI build or edit is already running. Wait for it to finish first.');
        return;
      }
      const ta = typeof document !== 'undefined' ? document.getElementById('studio_create_prompt_input') : null;
      const userPrompt = String(
        (args && typeof args.prompt === 'string' ? args.prompt : '') ||
          (ta && typeof ta.value === 'string' ? ta.value : read('createPromptText', '')),
      ).trim();
      if (!userPrompt) {
        write('createError', 'Describe the 3D scene you want to generate first.');
        return;
      }
      syncCreateMediaCapability();
      const mode = String(read('createPromptMode', 'offline'));
      if (!read('createPromptCanSubmit', false) || mode === 'offline') {
        write('createError', 'Configure a Direct API key or connect a local Bridge first.');
        return;
      }
      submitCreatePromptInFlight = true;
      const workflow = String(read('createPromptWorkflow', 'general')) === 'architecture' ? 'architecture' : 'general';
      batch(() => {
        write('createPromptText', userPrompt);
        write('createPromptBusy', true);
        write('createError', '');
      });
      let pendingRun = null;
      try {
        if (mode === 'bridge') {
          const archNote =
            workflow === 'architecture'
              ? '\n\nFollow the architecture authoring workflow in skills/three-live-architecture/SKILL.md (meters, closed dimension chains, world-space door orientation via resolveDoorOrientation, checkPocketCavity, shadow-free glazing, semantic names, and curated bookmarks).'
              : '';
          const fullPrompt =
            'Create a new 3D Three-Live scene from scratch matching the prompt below. Replace the active scene entry cleanly and use the available MCP/validation tools to inspect and verify geometry, proportions, and lighting.' +
            archNote +
            '\n\nPrompt: ' +
            userPrompt;
          localOverrideSession = false;
          loadedDemoId = '';
          loadedDemoSource = '';
          batch(() => {
            write('activeDemoId', '');
            write('createPromptText', '');
            write('createPromptWorkflow', 'general');
            write('createPromptBusy', false);
            write('createModalOpen', false);
            write('drawerOpen', true);
            write('activeTab', 'edit');
          });
          pendingRun = () => startBridgeEdit(fullPrompt, [], 'full');
        } else if (mode === 'direct-ok') {
          pendingImage = null;
          pendingMediaJob = null;
          const jobToRun = {items: [], workflow, isSampleAdu: false, isPromptOnly: true};
          batch(() => {
            write('directPendingImage', '');
            write('createPromptText', '');
            write('createPromptWorkflow', 'general');
            write('createPromptBusy', false);
            write('createModalOpen', false);
            write('drawerOpen', true);
            write('activeTab', 'edit');
          });
          pendingRun = () => runDirectEdit(userPrompt, [], 'full', jobToRun);
        } else {
          throw new Error('Configure a Direct API key or connect a local Bridge first.');
        }
      } catch (err) {
        batch(() => {
          write('createPromptBusy', false);
          write('createError', (err && err.message) || String(err));
        });
      } finally {
        submitCreatePromptInFlight = false;
      }
      if (pendingRun) await pendingRun();
    },
  },

  'studio.submitCreateFromMedia': {
    run: async ({args}) => {
      if (submitCreateMediaInFlight || read('createMediaBusy', false) || read('createMediaSampleBusy', false)) return;
      if (read('isEditing', false)) {
        write('createError', 'An AI build or edit is already running. Wait for it to finish first.');
        return;
      }
      syncCreateMediaCapability();
      if (!read('createMediaCanSubmit', false) || createMediaEntries.length === 0) return;
      submitCreateMediaInFlight = true;
      sampleAduReqGen += 1;
      const mode = String(read('createMediaMode', 'offline'));
      const workflow = String(read('createMediaWorkflow', 'general')) === 'architecture' ? 'architecture' : 'general';
      const userPrompt = String((args && args.prompt) || read('createMediaPrompt', '')).trim();
      const items = createMediaEntries.slice();
      batch(() => {
        write('createMediaSampleBusy', false);
        write('createMediaBusy', true);
        write('createError', '');
      });
      let pendingRun = null;
      try {
        if (mode === 'bridge') {
          const ok = await uploadOrOpenEntries(items, {
            forceBridge: true,
            forceKind: 'reference',
            skipRebuild: true,
            skipApplyProject: true,
            throwOnError: true,
          });
          if (!ok) throw new Error('Failed to upload reference files');
          const names = items.map((e) => 'references/' + e.name).join(', ');
          const archNote =
            workflow === 'architecture'
              ? '\n\nFollow the architecture authoring workflow in skills/three-live-architecture/SKILL.md (meters, closed dimension chains, world-space door orientation via resolveDoorOrientation, checkPocketCavity, shadow-free glazing, semantic names, and curated bookmarks).'
              : '';
          const fullPrompt =
            'Construct a 3D Three-Live scene from the uploaded reference file(s): ' +
            names +
            '. Use the available MCP/validation tools to inspect and verify geometry and proportions.' +
            archNote +
            (userPrompt ? '\n\nUser instructions: ' + userPrompt : '');
          revokeCreateMediaBlobUrls();
          createMediaEntries = [];
          localOverrideSession = false;
          loadedDemoId = '';
          loadedDemoSource = '';
          batch(() => {
            write('activeDemoId', '');
            write('createMediaFiles', []);
            write('createMediaCanSubmit', false);
            write('createMediaPrompt', '');
            write('createMediaWorkflow', 'general');
            write('createMediaBusy', false);
            write('createModalOpen', false);
            write('drawerOpen', true);
            write('activeTab', 'edit');
          });
          pendingRun = () => startBridgeEdit(fullPrompt, [], 'full');
        } else if (mode === 'direct-ok') {
          if (items.length > MAX_DIRECT_MEDIA_FILES) {
            throw new Error('Direct API supports up to ' + MAX_DIRECT_MEDIA_FILES + ' files at once.');
          }
          const bundle = window.ThreeLiveBundle;
          const useSingleBundle =
            items.length === 1 &&
            !items[0].isPdf &&
            workflow === 'general' &&
            Boolean(bundle && typeof bundle.compileFromImage === 'function') &&
            /\.(png|jpe?g|webp)$/i.test(items[0].name);
          const isSampleAdu = items.length > 0 && items.every((e) => Boolean(e.isSampleAdu));
          const fallbackPrompt =
            workflow === 'architecture'
              ? (isSampleAdu ? SAMPLE_ADU_PROMPT : DEFAULT_ARCH_PROMPT)
              : 'Build a detailed 3D scene matching ' + (items.length === 1 ? 'this reference image.' : 'these reference files.');
          let jobToRun = null;
          if (useSingleBundle) {
            const first = items[0];
            // Materialize blob BEFORE revoking blob: URLs returned by Web showFilePicker.
            const blob = await entryToBlob(first);
            const sz = Number(blob && blob.size) || 0;
            if (sz <= 0) throw new Error('File ' + first.name + ' is empty.');
            if (sz > MAX_DIRECT_MEDIA_TOTAL_BYTES) {
              throw new Error('Direct API attachments exceed the 20 MB limit.');
            }
            const dataUrl = await readFileAsDataUrl(blob);
            pendingImage = {name: first.name, dataUrl};
            pendingMediaJob = null;
          } else {
            const materialized = [];
            let totalBytes = 0;
            for (const it of items) {
              const blob = await entryToBlob(it);
              const sz = Number(blob && blob.size) || 0;
              if (sz <= 0) throw new Error('File ' + it.name + ' is empty.');
              totalBytes += sz;
              if (totalBytes > MAX_DIRECT_MEDIA_TOTAL_BYTES) {
                throw new Error('Direct API attachments exceed the 20 MB limit.');
              }
              materialized.push({name: it.name, file: blob, isPdf: it.isPdf});
            }
            pendingImage = null;
            pendingMediaJob = null;
            jobToRun = {items: materialized, workflow, isSampleAdu};
          }
          const badge = items.length === 1 ? items[0].name : items.length + ' files';
          revokeCreateMediaBlobUrls();
          createMediaEntries = [];
          batch(() => {
            write('directPendingImage', badge);
            write('createMediaFiles', []);
            write('createMediaCanSubmit', false);
            write('createMediaPrompt', '');
            write('createMediaWorkflow', 'general');
            write('createMediaBusy', false);
            write('createModalOpen', false);
            write('drawerOpen', true);
            write('activeTab', 'edit');
          });
          pendingRun = () => runDirectEdit(userPrompt || fallbackPrompt, [], 'full', jobToRun);
        } else {
          throw new Error('Configure a Direct API key or connect a local Bridge first.');
        }
      } catch (err) {
        batch(() => {
          write('createMediaBusy', false);
          write('createError', (err && err.message) || String(err));
        });
      } finally {
        submitCreateMediaInFlight = false;
      }
      if (pendingRun) await pendingRun();
    },
  },

  'studio.openScriptModal': {
    run: async ({args}) => {
      const reqGen = ++scriptModalReqGen;
      const requested = String((args && args.path) || read('entryFile', '')).trim();
      const bridgeActive = isBridgeProjectActive();
      batch(() => {
        write('scriptModalPath', requested || 'scene.js');
        write('scriptModalIsBridge', Boolean(bridgeActive && requested));
        write('scriptModalDiskChanged', false);
        write('scriptModalError', '');
        write('scriptModalBusy', false);
        write('scriptModalOpen', true);
      });
      if (bridgeActive && requested) {
        write('scriptModalLoading', true);
        try {
          const base = normalizeBaseUrl(read('bridgeUrl', ''));
          const rel = requested.replace(/\\/g, '/').split('/').map(encodeURIComponent).join('/');
          const res = await fetch(apiUrl(base, '/files/' + rel), {cache: 'no-store'});
          if (!res.ok) throw new Error('HTTP ' + res.status);
          const text = await res.text();
          if (
            reqGen !== scriptModalReqGen ||
            !read('scriptModalOpen', false) ||
            String(read('scriptModalPath', '')).trim() !== requested
          ) {
            return;
          }
          batch(() => {
            write('scriptModalCode', text);
            write('scriptModalOriginal', text);
            write('scriptModalLoading', false);
          });
        } catch (err) {
          if (reqGen !== scriptModalReqGen || !read('scriptModalOpen', false)) return;
          batch(() => {
            write('scriptModalCode', '');
            write('scriptModalOriginal', '');
            write('scriptModalLoading', false);
            write('scriptModalError', 'Failed to load ' + requested + ': ' + ((err && err.message) || String(err)));
          });
        }
        return;
      }
      const code = String(activeDirectSource || read('inlineCode', ''));
      batch(() => {
        write('scriptModalIsBridge', false);
        write('scriptModalCode', code);
        write('scriptModalOriginal', code);
        write('scriptModalLoading', false);
      });
    },
  },

  'studio.closeScriptModal': {
    run: () => {
      closeScriptModal();
    },
  },

  'studio.copyScript': {
    run: async ({args}) => {
      const code = String((args && typeof args.code === 'string' ? args.code : '') || read('scriptModalCode', ''));
      try {
        await writeClipboardText(code);
        showToast('Copied script');
      } catch {
        showToast('Could not copy script');
      }
    },
  },

  'studio.downloadScript': {
    run: ({args}) => {
      const code = String((args && typeof args.code === 'string' ? args.code : '') || read('scriptModalCode', ''));
      const rawName = String((args && args.filename) || read('scriptModalPath', '') || read('entryFile', 'scene.js'));
      const fn = (rawName.split('/').pop() || 'scene.js').trim();
      downloadTextScript(code, fn);
    },
  },

  'studio.revertScript': {
    run: () => {
      batch(() => {
        write('scriptModalCode', String(read('scriptModalOriginal', '')));
        write('scriptModalError', '');
        write('scriptModalDiskChanged', false);
      });
    },
  },

  'studio.reloadScriptFromDisk': {
    run: async () => {
      const target = String(read('scriptModalPath', '') || read('entryFile', '')).trim();
      if (!isBridgeProjectActive() || !target) return;
      const reqGen = ++scriptModalReqGen;
      write('scriptModalLoading', true);
      write('scriptModalError', '');
      try {
        const base = normalizeBaseUrl(read('bridgeUrl', ''));
        const rel = target.replace(/\\/g, '/').split('/').map(encodeURIComponent).join('/');
        const res = await fetch(apiUrl(base, '/files/' + rel), {cache: 'no-store'});
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const text = await res.text();
        if (
          reqGen !== scriptModalReqGen ||
          !read('scriptModalOpen', false) ||
          String(read('scriptModalPath', '')).trim() !== target
        ) {
          return;
        }
        batch(() => {
          write('scriptModalCode', text);
          write('scriptModalOriginal', text);
          write('scriptModalDiskChanged', false);
          write('scriptModalLoading', false);
        });
      } catch (err) {
        if (reqGen !== scriptModalReqGen || !read('scriptModalOpen', false)) return;
        batch(() => {
          write('scriptModalLoading', false);
          write('scriptModalError', 'Reload failed: ' + ((err && err.message) || String(err)));
        });
      }
    },
  },

  'studio.recompileScript': {
    run: async ({args}) => {
      const ta = typeof document !== 'undefined' ? document.getElementById('studio_script_modal_input') : null;
      const code = String(
        (args && typeof args.code === 'string' ? args.code : '') ||
          (ta && typeof ta.value === 'string' ? ta.value : read('scriptModalCode', '')),
      );
      const target = String((args && args.path) || read('scriptModalPath', '') || read('entryFile', 'scene.js')).trim() || 'scene.js';
      if (!code.trim()) {
        write('scriptModalError', 'Script is empty');
        return;
      }
      batch(() => {
        write('scriptModalCode', code);
        write('scriptModalBusy', true);
        write('scriptModalError', '');
      });
      if (isBridgeProjectActive()) {
        const base = normalizeBaseUrl(read('bridgeUrl', ''));
        const baseName = target.split('/').pop() || target;
        const entry = String(read('entryFile', '')).trim();
        const isEntry = entry
          ? entry.replace(/\\/g, '/') === target.replace(/\\/g, '/')
          : !String(read('modelFile', '')).trim();
        try {
          const res = await fetch(apiUrl(base, '/project/files'), {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({
              path: target,
              content: code,
              activate: isEntry,
              rebuild: true,
              summary: 'Edited ' + baseName,
            }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error((data && data.error) || 'HTTP ' + res.status);
          if (data && data.project) applyProject(data.project, base, true);
          batch(() => {
            write('scriptModalOriginal', code);
            write('scriptModalDiskChanged', false);
            write('scriptModalBusy', false);
            write('scriptModalOpen', false);
          });
          showToast('Saved & recompiled ' + baseName);
        } catch (err) {
          batch(() => {
            write('scriptModalBusy', false);
            write('scriptModalError', (err && err.message) || String(err));
          });
        }
        return;
      }
      const prev = captureSceneSnapshot();
      beginPendingCompile('script', prev, target, true, code);
      activeDirectSource = code;
      queuedReplayPatches = [];
      activeBridgePendingPatches = [];
      const tl = document.querySelector('three-live');
      const prevInline = String(read('inlineCode', ''));
      scriptCompileStartedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
      if (tl && tl.hasAttribute('src')) tl.removeAttribute('src');
      batch(() => {
        write('modelUrl', '');
        write('inlineCode', code);
        write('entryFile', target);
        write('modelFile', '');
        write('canShareLink', true);
      });
      if (tl && prevInline === code && typeof tl.executeScript === 'function') {
        tl.setAttribute('allow-client-scripts', '');
        Promise.resolve(tl.executeScript(code)).catch(() => {});
      }
    },
  },

  'studio.onSceneError': {
    run: ({args}) => {
      const msg = String((args && args.message) || 'Failed to load scene').trim();
      handleSceneCompileError(msg);
    },
  },
} satisfies HostFunctions;

function closeProjectToHome(opts) {
  const o = opts || {};
  const wasOpen = Boolean(read('hasModel', false) || hasSceneHash());
  hashLoadGen += 1;
  cancelDirectMediaBuild(true);
  pendingImage = null;
  write('directPendingImage', '');
  cancelSafetyReveal();
  lastViewerConfig = null;
  queuedReplayPatches = [];
  activeBridgePendingPatches = [];
  localOverrideSession = false;
  activeDirectSource = '';
  loadedDemoId = '';
  activeModelConfigUrl = '';
  frameAutoGen += 1;
  if (frameAutoAbort) {
    try {
      frameAutoAbort.abort();
    } catch {
      // Ignore.
    }
    frameAutoAbort = null;
  }
  frameUndoPose = null;
  sceneBookmarkNames = [];
  savedBookmarks = [];
  write('frameOpen', false);
  write('frameAutoBusy', false);
  write('frameAutoStatus', '');
  write('frameAutoError', '');
  write('frameHasUndo', false);
  write('cameraLensShift', 0);
  write('hiddenMeshList', []);
  write('hiddenMeshesStr', '');
  write('savedBookmarkCount', 0);
  write('viewMood', '');
  write('timeOfDayExpr', '');
  userTouchedMood = false;
  loadedDemoSource = '';
  localPatchUndoDepth = 0;
  localVersions = [];
  lastViewerConfig = null;
  activeExplicitConfig = null;
  activeExplicitTitle = false;
  activeExplicitSubtitle = false;
  activeSceneThreeLiveApplied = false;
  clearSelection();
  clearCameraAttrs();
  resetViewState(false);
  revokeSceneBlobUrls();
  clearPendingCompile();
  scriptCompileStartedAt = 0;
  const tl = viewportElement();
  if (tl) {
    if (tl.hasAttribute('src')) tl.removeAttribute('src');
    if (tl.hasAttribute('code')) tl.removeAttribute('code');
    try {
      if (typeof tl.clearScene === 'function') tl.clearScene();
    } catch {
      // Ignore if viewer not ready.
    }
  }
  activeLocalNavId = 0;
  activeNavKey = 'home';
  batch(() => {
    write('appReady', true);
    write('hasModel', false);
    write('isLoadingModel', false);
    write('modelUrl', '');
    write('inlineCode', '');
    write('activeDemoId', '');
    write('title', 'Three-Live Studio');
    write('subtitle', '');
    write('entryFile', '');
    write('modelFile', '');
    write('modelBytesLabel', '0 B');
    write('compileMsLabel', '');
    write('createModalOpen', false);
    write('scriptModalOpen', false);
    write('scriptModalError', '');
    write('scriptModalDiskChanged', false);
    write('meshCount', 0);
    write('triCount', 0);
    write('drawerOpen', false);
    write('historyOpen', false);
    write('layersOpen', false);
    write('sunOpen', false);
    write('frameOpen', false);
    write('frameSaveOpen', false);
    write('photoMode', false);
    write('photoOpen', false);
    lastCameraTarget = '';
    sceneDefaultTarget = '';
    lastWalkPitchDeg = NaN;
    write('defaultCameraOrbit', '');
    write('defaultCameraTarget', '');
    write('defaultMinFieldOfView', '');
    write('defaultMaxFieldOfView', '');
    write('defaultFieldOfView', '');
    write('pinnedCameraOrbit', '');
    write('pinnedCameraTarget', '');
    write('minFieldOfView', '');
    write('maxFieldOfView', '');
    write('fieldOfView', '');
    write('minCameraOrbit', '');
    write('maxCameraOrbit', '');
    write('navigation', 'orbit');
    write('activeBookmark', '');
    write('viewerBookmarkName', '');
    write('cameraLensShift', 0);
    write('hiddenMeshList', []);
    write('hiddenMeshesStr', '');
    write('hasSolar', false);
    write('hasWalkable', false);
    write('hasBookmarks', false);
    write('bookmarkNames', []);
    write('hasChecks', false);
    write('checksSummary', '');
    write('checksItems', []);
    write('files', []);
    write('refFiles', []);
    write('sourceFiles', []);
    write('exportsList', []);
    write('extraExportsList', []);
    write('primaryGlbExportUrl', '');
    write('primaryGlbSizeLabel', '');
    write('canShareLink', false);
    write('versions', []);
    write('historyItems', []);
    write('activeVersionId', '');
    write('activeVersionLabel', '');
    write('canUndo', false);
    write('explicitLayersFromBridge', false);
    applyLayerState([], [], '', '');
  });
  updateBackendStatus();
  if (o.pushHistory && wasOpen) {
    updateStudioUrl({clearScene: true, push: true, navState: {studioNav: 'home'}});
  } else if (o.replaceHistory) {
    updateStudioUrl({clearScene: true, push: false, navState: {studioNav: 'home'}});
  } else {
    syncDocumentTitle();
  }
}

async function handleHistoryNavigation(stateObj) {
  const parsed = parseStudioUrl();
  const navState =
    stateObj && typeof stateObj === 'object'
      ? stateObj
      : typeof history !== 'undefined' && history.state && typeof history.state === 'object'
        ? history.state
        : null;
  const targetKey = computeNavKey(parsed, navState);
  if (targetKey === activeNavKey) return;
  refreshCurrentLocalNavSnapshot();
  clearPendingCompile();
  if (parsed.hasScene) {
    activeNavKey = targetKey;
    activeLocalNavId = 0;
    await openFromHash();
    syncDocumentTitle();
    return;
  }
  if (navState && navState.studioNav === 'scene' && navState.kind === 'local' && navState.navId) {
    const entry = navSessionCache.get(navState.navId);
    if (entry && entry.snap) {
      hashLoadGen += 1;
      activeNavKey = targetKey;
      activeLocalNavId = navState.navId;
      restoreSceneSnapshot(entry.snap, {fromHistory: true});
      syncDocumentTitle();
      return;
    }
    closeProjectToHome({pushHistory: false, replaceHistory: true});
    showToast('Local model is no longer cached in this tab');
    return;
  }
  if (navState && navState.studioNav === 'scene' && navState.kind === 'bridge') {
    hashLoadGen += 1;
    activeNavKey = targetKey;
    activeLocalNavId = 0;
    const targetBridge = String(navState.bridgeUrl || read('bridgeUrl', '') || '');
    const ok = await connectBridge(targetBridge, true, false, {fromHistory: true});
    if (!ok || !read('hasModel', false)) {
      closeProjectToHome({pushHistory: false, replaceHistory: false});
    }
    return;
  }
  closeProjectToHome({pushHistory: false, replaceHistory: false});
}

function revokeSceneBlobUrls() {
  const pinned = collectPinnedNavBlobUrls();
  for (const u of activeSceneBlobUrls) {
    if (pinned.has(u)) continue;
    try {
      URL.revokeObjectURL(u);
    } catch {
      // Ignore.
    }
  }
  activeSceneBlobUrls = [];
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to read ' + (file && file.name ? file.name : 'file')));
    reader.readAsDataURL(file);
  });
}

function pickPrimaryJsEntry(items) {
  if (!Array.isArray(items) || items.length === 0) return null;
  const preferred = ['scene.js', 'index.js', 'main.js', 'scene.mjs', 'index.mjs'];
  const curEntry = String(read('entryFile', '')).trim().toLowerCase().split('/').pop();
  if (curEntry) {
    const hit = items.find((e) => String(e.name || '').toLowerCase() === curEntry);
    if (hit) return hit;
  }
  for (const p of preferred) {
    const hit = items.find((e) => String(e.name || '').toLowerCase() === p);
    if (hit) return hit;
  }
  return items[0];
}

function isCreateOpenUsingBridge() {
  return (
    isBridgeProjectActive() &&
    (Boolean(read('hasModel', false)) || !String(read('reopenBridgeTitle', '')).trim())
  );
}

function syncCreateOpenUi() {
  const models = createOpenEntries.filter((e) => /\.(glb|gltf)$/i.test(e.name));
  const scripts = createOpenEntries.filter((e) => /\.m?js$/i.test(e.name));
  const primary = models[models.length - 1] || pickPrimaryJsEntry(scripts) || null;
  createOpenEntries.forEach((e) => {
    e.isEntry = Boolean(primary && e === primary && createOpenEntries.length > 1);
  });
  let notice = '';
  if (scripts.length > 1 && !isCreateOpenUsingBridge()) {
    notice = 'Single .js compiles locally; multi-file .js imports require a connected local Bridge.';
  } else if (models.length === 0 && scripts.length === 0 && createOpenEntries.length > 0) {
    notice = 'Add a .glb, .gltf, or .js file as the scene entry.';
  }
  batch(() => {
    write(
      'createQueuedFiles',
      createOpenEntries.map((e) => ({
        id: e.id,
        name: e.name,
        sizeLabel: e.sizeLabel || '',
        isEntry: Boolean(e.isEntry),
      })),
    );
    write('createOpenNotice', notice);
  });
}

async function handleCreateOpenPicked(rawFiles) {
  const incoming = Array.isArray(rawFiles) ? rawFiles : [];
  if (incoming.length === 0) return;
  if (
    createOpenEntries.length === 0 &&
    incoming.length === 1 &&
    /\.(glb|m?js)$/i.test(String(incoming[0].name || ''))
  ) {
    try {
      const ok = await uploadOrOpenEntries(incoming, {
        forceLocal: !isCreateOpenUsingBridge(),
        throwOnError: true,
      });
      if (ok) write('createModalOpen', false);
    } catch (err) {
      write('createError', (err && err.message) || String(err));
    }
    return;
  }
  for (const f of incoming) {
    const name = String(f.name || 'file');
    const sizeLabel = f.file && f.file.size ? formatBytes(f.file.size) : '';
    const idx = createOpenEntries.findIndex((e) => e.name.toLowerCase() === name.toLowerCase());
    const rec = {id: 'co_' + createEntrySeq++, name, file: f.file, uri: f.uri, sizeLabel, isEntry: false};
    if (idx >= 0) createOpenEntries[idx] = rec;
    else createOpenEntries.push(rec);
  }
  syncCreateOpenUi();
}

function revokeCreateMediaBlobUrls() {
  for (const e of createMediaEntries) {
    if (e && !e.file && typeof e.uri === 'string' && e.uri.startsWith('blob:')) {
      try { URL.revokeObjectURL(e.uri); } catch { /* ignore */ }
    }
  }
}

function queueCreateMediaEntries(rawFiles) {
  for (const f of Array.isArray(rawFiles) ? rawFiles : []) {
    const name = String(f.name || 'file');
    const isPdf = /\.pdf$/i.test(name);
    const size = Number((f.file && f.file.size) || f.size) || 0;
    const sizeLabel = size > 0 ? formatBytes(size) : '';
    const idx = createMediaEntries.findIndex((e) => e.name.toLowerCase() === name.toLowerCase());
    const rec = {
      id: 'cm_' + createEntrySeq++,
      name,
      file: f.file,
      uri: f.uri,
      size,
      sizeLabel,
      isPdf,
      isSampleAdu: Boolean(f.isSampleAdu),
    };
    if (idx >= 0) {
      const old = createMediaEntries[idx];
      if (old && !old.file && typeof old.uri === 'string' && old.uri.startsWith('blob:') && old.uri !== rec.uri) {
        try { URL.revokeObjectURL(old.uri); } catch { /* ignore */ }
      }
      createMediaEntries[idx] = rec;
    } else {
      createMediaEntries.push(rec);
    }
  }
  syncCreateMediaUi();
}

function syncCreateMediaUi() {
  write(
    'createMediaFiles',
    createMediaEntries.map((e) => ({id: e.id, name: e.name, sizeLabel: e.sizeLabel || '', isPdf: e.isPdf})),
  );
  syncCreateMediaCapability();
}

function syncCreateMediaCapability() {
  const connected = Boolean(read('bridgeConnected', false));
  const agent = String(read('bridgeAgent', ''));
  const bridgeHasRunner = connected && (bridgeCapabilities.has('coding-agent') || Boolean(agent));
  const mode = String(read('backendMode', 'bridge'));
  const cfg = getDirectConfig();
  const directReady = mode === 'direct' && isDirectConfigured(cfg);
  const count = createMediaEntries.length;
  const hasPdf = createMediaEntries.some((e) => e.isPdf);
  const totalBytes = createMediaEntries.reduce((sum, e) => sum + (Number(e.size) || 0), 0);
  const pdfSupportedDirect = cfg.provider === 'gemini' || cfg.provider === 'anthropic';
  let mediaMode = 'offline';
  let hint =
    'Connect a Direct API key (up to 8 images/PDFs with visual refinement) or a local Bridge + AI runner (full MCP reconstruction).';
  let btnLabel = 'Build 3D Scene';
  let canSubmit = false;
  if (bridgeHasRunner) {
    mediaMode = 'bridge';
    hint = '';
    btnLabel = 'Build 3D Scene';
    canSubmit = count > 0;
  } else if (directReady) {
    btnLabel = 'Generate Draft';
    if (count === 0) {
      mediaMode = 'direct-ok';
      hint =
        'Direct API supports up to ' +
        MAX_DIRECT_MEDIA_FILES +
        ' images (plus native PDFs on Gemini/Anthropic) with 2 visual refinement passes. For full MCP + GLB audit builds, connect a local Bridge.';
      canSubmit = false;
    } else if (count > MAX_DIRECT_MEDIA_FILES) {
      mediaMode = 'direct-limit';
      hint =
        'Direct API supports up to ' +
        MAX_DIRECT_MEDIA_FILES +
        ' files at once (currently ' +
        count +
        '). Remove extra files or connect a local Bridge.';
      canSubmit = false;
    } else if (totalBytes > MAX_DIRECT_MEDIA_TOTAL_BYTES) {
      mediaMode = 'direct-limit';
      hint = 'Direct API attachments exceed the 20 MB limit. Remove a file or connect a local Bridge.';
      canSubmit = false;
    } else if (hasPdf && !pdfSupportedDirect) {
      mediaMode = 'direct-pdf-unsupported';
      hint =
        'PDF input via Direct API on Web requires Gemini or Anthropic. Switch provider, export sheets as PNG/JPG, or connect a local Bridge.';
      canSubmit = false;
    } else {
      mediaMode = 'direct-ok';
      hint =
        'Uses Direct API for a multi-pass draft (compile repair + up to ' +
        DIRECT_MEDIA_VISUAL_TURNS +
        ' visual refinement passes). For full MCP + GLB audit builds, connect a local Bridge.';
      canSubmit = true;
    }
  }
  let promptMode = 'offline';
  let promptHint =
    'Connect a Direct API key (multi-pass text-to-3D with visual refinement) or a local Bridge + AI runner (full MCP + GLB builds).';
  let promptBtnLabel = 'Generate 3D Scene';
  let promptCanSubmit = false;
  if (mode === 'direct' && directReady) {
    promptMode = 'direct-ok';
    promptHint =
      'Uses Direct API for a multi-pass 3D build (compile repair + up to ' +
      DIRECT_MEDIA_VISUAL_TURNS +
      ' visual refinement passes). For full MCP + GLB audit builds, connect a local Bridge.';
    promptBtnLabel = 'Generate 3D Scene';
    promptCanSubmit = true;
  } else if (mode !== 'offline' && bridgeHasRunner) {
    promptMode = 'bridge';
    promptHint = '';
    promptBtnLabel = 'Build 3D Scene';
    promptCanSubmit = true;
  }
  batch(() => {
    write('createMediaMode', mediaMode);
    write('createMediaHint', hint);
    write('createMediaBtnLabel', btnLabel);
    write('createMediaCanSubmit', canSubmit);
    write('createPromptMode', promptMode);
    write('createPromptHint', promptHint);
    write('createPromptBtnLabel', promptBtnLabel);
    write('createPromptCanSubmit', promptCanSubmit);
  });
}

function downloadTextScript(code, filename) {
  const blob = new Blob([String(code || '')], {type: 'text/javascript;charset=utf-8'});
  triggerBlobDownload(URL.createObjectURL(blob), filename || 'scene.js', true);
  showToast('Downloaded ' + (filename || 'scene.js'));
}

function captureSceneSnapshot() {
  const cloneArr = (v) => (Array.isArray(v) ? v.slice() : []);
  return {
    hasModel: Boolean(read('hasModel', false)),
    modelUrl: String(read('modelUrl', '')),
    inlineCode: String(read('inlineCode', '')),
    activeDirectSource,
    entryFile: String(read('entryFile', '')),
    modelFile: String(read('modelFile', '')),
    modelBytesLabel: String(read('modelBytesLabel', '0 B')),
    title: String(read('title', 'Three-Live Studio')),
    subtitle: String(read('subtitle', '')),
    activeDemoId: String(read('activeDemoId', '')),
    canShareLink: Boolean(read('canShareLink', false)),
    compileMsLabel: String(read('compileMsLabel', '')),
    loadedDemoId,
    loadedDemoSource,
    activeModelConfigUrl,
    localOverrideSession,
    activeExplicitConfig,
    activeExplicitTitle,
    activeExplicitSubtitle,
    blobUrls: activeSceneBlobUrls.slice(),
    localVersions: localVersions.map((v) => ({...v, patches: cloneArr(v.patches)})),
    localNextVersionId,
    localPatchUndoDepth,
    activeLocalBaseCode,
    activeLocalPatches: activeLocalPatches.slice(),
    queuedReplayPatches: queuedReplayPatches.slice(),
    activeBridgePendingPatches: activeBridgePendingPatches.slice(),
    lastViewerConfig,
    lastCameraTarget,
    sceneDefaultTarget,
    lastWalkPitchDeg,
    sceneBookmarkNames: sceneBookmarkNames.slice(),
    savedBookmarks: savedBookmarks.slice(),
    versions: cloneArr(read('versions', [])),
    historyItems: cloneArr(read('historyItems', [])),
    activeVersionId: String(read('activeVersionId', '')),
    activeVersionLabel: String(read('activeVersionLabel', '')),
    canUndo: Boolean(read('canUndo', false)),
    files: cloneArr(read('files', [])),
    refFiles: cloneArr(read('refFiles', [])),
    sourceFiles: cloneArr(read('sourceFiles', [])),
    exportsList: cloneArr(read('exportsList', [])),
    extraExportsList: cloneArr(read('extraExportsList', [])),
    primaryGlbExportUrl: String(read('primaryGlbExportUrl', '')),
    primaryGlbSizeLabel: String(read('primaryGlbSizeLabel', '')),
    hasChecks: Boolean(read('hasChecks', false)),
    checksSummary: String(read('checksSummary', '')),
    checksItems: cloneArr(read('checksItems', [])),
    hasSolar: Boolean(read('hasSolar', false)),
    hasWalkable: Boolean(read('hasWalkable', false)),
    hasBookmarks: Boolean(read('hasBookmarks', false)),
    bookmarkNames: cloneArr(read('bookmarkNames', [])),
    savedBookmarkCount: Number(read('savedBookmarkCount', 0)) || 0,
    explicitLayersFromBridge: Boolean(read('explicitLayersFromBridge', false)),
    layerNames: cloneArr(read('layerNames', [])),
    hiddenLayerList: cloneArr(read('hiddenLayerList', [])),
    soloLayer: String(read('soloLayer', '')),
    layerFilter: String(read('layerFilter', '')),
    defaultCameraOrbit: String(read('defaultCameraOrbit', '')),
    defaultCameraTarget: String(read('defaultCameraTarget', '')),
    defaultMinFieldOfView: String(read('defaultMinFieldOfView', '')),
    defaultMaxFieldOfView: String(read('defaultMaxFieldOfView', '')),
    defaultFieldOfView: String(read('defaultFieldOfView', '')),
    pinnedCameraOrbit: String(read('pinnedCameraOrbit', '')),
    pinnedCameraTarget: String(read('pinnedCameraTarget', '')),
    minFieldOfView: String(read('minFieldOfView', '')),
    maxFieldOfView: String(read('maxFieldOfView', '')),
    fieldOfView: String(read('fieldOfView', '')),
    minCameraOrbit: String(read('minCameraOrbit', '')),
    maxCameraOrbit: String(read('maxCameraOrbit', '')),
    navigation: String(read('navigation', 'orbit')),
    activeBookmark: String(read('activeBookmark', '')),
    viewerBookmarkName: String(read('viewerBookmarkName', '')),
    cameraLensShift: Number(read('cameraLensShift', 0)) || 0,
    hiddenMeshList: cloneArr(read('hiddenMeshList', [])),
    hiddenMeshesStr: String(read('hiddenMeshesStr', '')),
    meshCount: Number(read('meshCount', 0)) || 0,
    triCount: Number(read('triCount', 0)) || 0,
  };
}

function restoreSceneSnapshot(snap, opts) {
  if (!snap) return;
  const o = opts || {};
  const keepSet = collectPinnedNavBlobUrls();
  for (const u of Array.isArray(snap.blobUrls) ? snap.blobUrls : []) {
    if (u) keepSet.add(u);
  }
  for (const u of activeSceneBlobUrls) {
    if (!keepSet.has(u)) {
      try {
        URL.revokeObjectURL(u);
      } catch {
        // Ignore.
      }
    }
  }
  activeSceneBlobUrls = Array.isArray(snap.blobUrls) ? snap.blobUrls.slice() : [];
  activeDirectSource = snap.activeDirectSource;
  loadedDemoId = snap.loadedDemoId;
  loadedDemoSource = snap.loadedDemoSource;
  activeModelConfigUrl = String(snap.activeModelConfigUrl || '');
  localOverrideSession = snap.localOverrideSession;
  localVersions = Array.isArray(snap.localVersions)
    ? snap.localVersions.map((v) => ({...v, patches: Array.isArray(v.patches) ? v.patches.slice() : []}))
    : [];
  localNextVersionId = snap.localNextVersionId || 1;
  localPatchUndoDepth = snap.localPatchUndoDepth || 0;
  activeLocalBaseCode = snap.activeLocalBaseCode ?? null;
  activeLocalPatches = Array.isArray(snap.activeLocalPatches) ? snap.activeLocalPatches.slice() : [];
  queuedReplayPatches = Array.isArray(snap.queuedReplayPatches) ? snap.queuedReplayPatches.slice() : [];
  activeBridgePendingPatches = Array.isArray(snap.activeBridgePendingPatches)
    ? snap.activeBridgePendingPatches.slice()
    : [];
  lastViewerConfig = snap.lastViewerConfig || null;
  activeExplicitConfig = snap.activeExplicitConfig || null;
  activeExplicitTitle = Boolean(snap.activeExplicitTitle);
  activeExplicitSubtitle = Boolean(snap.activeExplicitSubtitle);
  activeSceneThreeLiveApplied = true;
  userTouchedMood = false;
  write('viewMood', '');
  write('timeOfDayExpr', snap.hasSolar ? String(snap.timeOfDay ?? DEFAULT_TIME_OF_DAY) : '');
  lastCameraTarget = snap.lastCameraTarget || '';
  sceneDefaultTarget = snap.sceneDefaultTarget || '';
  lastWalkPitchDeg = snap.lastWalkPitchDeg;
  sceneBookmarkNames = Array.isArray(snap.sceneBookmarkNames) ? snap.sceneBookmarkNames.slice() : [];
  savedBookmarks = Array.isArray(snap.savedBookmarks) ? snap.savedBookmarks.slice() : [];
  applyViewerAttrs(lastViewerConfig, null, false);
  const tl = viewportElement();
  if (tl) {
    if (!snap.modelUrl && tl.hasAttribute('src')) tl.removeAttribute('src');
    if (!snap.inlineCode && tl.hasAttribute('code')) tl.removeAttribute('code');
  }
  batch(() => {
    write('hasModel', snap.hasModel);
    write('modelUrl', snap.modelUrl);
    write('inlineCode', snap.inlineCode);
    write('entryFile', snap.entryFile);
    write('modelFile', snap.modelFile);
    write('modelBytesLabel', snap.modelBytesLabel);
    write('title', snap.title);
    write('subtitle', snap.subtitle);
    write('activeDemoId', snap.activeDemoId);
    write('canShareLink', snap.canShareLink);
    write('compileMsLabel', snap.compileMsLabel);
    write('versions', snap.versions || []);
    write('historyItems', snap.historyItems || []);
    write('activeVersionId', snap.activeVersionId || '');
    write('activeVersionLabel', snap.activeVersionLabel || '');
    write('canUndo', Boolean(snap.canUndo));
    write('files', snap.files || []);
    write('refFiles', snap.refFiles || []);
    write('sourceFiles', snap.sourceFiles || []);
    write('exportsList', snap.exportsList || []);
    write('extraExportsList', snap.extraExportsList || []);
    write('primaryGlbExportUrl', snap.primaryGlbExportUrl || '');
    write('primaryGlbSizeLabel', snap.primaryGlbSizeLabel || '');
    write('hasChecks', Boolean(snap.hasChecks));
    write('checksSummary', snap.checksSummary || '');
    write('checksItems', snap.checksItems || []);
    write('hasSolar', Boolean(snap.hasSolar));
    write('hasWalkable', Boolean(snap.hasWalkable));
    write('hasBookmarks', Boolean(snap.hasBookmarks));
    write('bookmarkNames', snap.bookmarkNames || []);
    write('savedBookmarkCount', snap.savedBookmarkCount || 0);
    write('explicitLayersFromBridge', Boolean(snap.explicitLayersFromBridge));
    applyLayerState(snap.layerNames || [], snap.hiddenLayerList || [], snap.soloLayer || '', snap.layerFilter || '');
    write('defaultCameraOrbit', snap.defaultCameraOrbit || '');
    write('defaultCameraTarget', snap.defaultCameraTarget || '');
    write('defaultMinFieldOfView', snap.defaultMinFieldOfView || '');
    write('defaultMaxFieldOfView', snap.defaultMaxFieldOfView || '');
    write('defaultFieldOfView', snap.defaultFieldOfView || '');
    write('pinnedCameraOrbit', snap.pinnedCameraOrbit || '');
    write('pinnedCameraTarget', snap.pinnedCameraTarget || '');
    write('minFieldOfView', snap.minFieldOfView || '');
    write('maxFieldOfView', snap.maxFieldOfView || '');
    write('fieldOfView', snap.fieldOfView || '');
    write('minCameraOrbit', snap.minCameraOrbit || '');
    write('maxCameraOrbit', snap.maxCameraOrbit || '');
    write('navigation', snap.navigation || 'orbit');
    write('activeBookmark', snap.activeBookmark || '');
    write('viewerBookmarkName', snap.viewerBookmarkName || '');
    write('cameraLensShift', snap.cameraLensShift || 0);
    write('hiddenMeshList', snap.hiddenMeshList || []);
    write('hiddenMeshesStr', snap.hiddenMeshesStr || '');
    write('meshCount', snap.meshCount || 0);
    write('triCount', snap.triCount || 0);
    write('isLoadingModel', false);
    if (o.fromHistory) {
      write('createModalOpen', false);
      write('scriptModalOpen', false);
      write('drawerOpen', false);
      write('historyOpen', false);
      write('layersOpen', false);
      write('sunOpen', false);
      write('frameOpen', false);
      write('frameSaveOpen', false);
      write('photoMode', false);
      write('photoOpen', false);
    }
  });
  if (o.fromHistory) {
    const camOrbit = snap.pinnedCameraOrbit || snap.defaultCameraOrbit || '';
    const camTarget = snap.pinnedCameraTarget || snap.defaultCameraTarget || '';
    const camFov = snap.fieldOfView || snap.defaultFieldOfView || '';
    if (camOrbit || camTarget || camFov) {
      applyCameraAttrs({orbit: camOrbit, target: camTarget, fieldOfView: camFov}, tl);
    } else {
      clearCameraAttrs();
    }
  }
  updateBackendStatus();
  syncDocumentTitle();
  if (tl && !snap.hasModel && typeof tl.clearScene === 'function') {
    try { tl.clearScene(); } catch { /* ignore */ }
  }
  if (tl && !snap.modelUrl && snap.activeDirectSource && snap.activeDirectSource !== snap.inlineCode) {
    if (typeof tl.setAttribute === 'function') tl.setAttribute('allow-client-scripts', '');
    if (typeof tl.executeScript === 'function') {
      Promise.resolve(tl.executeScript(snap.activeDirectSource)).catch(() => {});
    }
  }
}

function clearPendingCompile() {
  pendingCompile = null;
  if (pendingCompileTimer) {
    clearTimeout(pendingCompileTimer);
    pendingCompileTimer = null;
  }
}

function beginPendingCompile(kind, prev, name, pushHistory, nextCode, pendingUrlUpdate) {
  clearPendingCompile();
  pendingCompile = {
    kind,
    prev,
    name,
    pushHistory: Boolean(pushHistory),
    nextCode: nextCode || '',
    pendingUrlUpdate: pendingUrlUpdate || null,
    prevBlobUrls: activeSceneBlobUrls.slice(),
  };
  pendingCompileTimer = setTimeout(() => {
    if (!pendingCompile) return;
    handleSceneCompileError('Timed out while loading ' + (name || 'scene'));
  }, 20000);
}

function dismissViewportToast() {
  const tl = viewportElement();
  const root = tl && (tl.shadowRoot || tl);
  if (!root || typeof root.querySelector !== 'function') return;
  const toast = root.querySelector('[part="toast"], .three-live-toast');
  if (toast && typeof toast.remove === 'function') toast.remove();
}

function completePendingCompile(elapsedLabel) {
  const pc = pendingCompile;
  if (!pc) return;
  clearPendingCompile();
  cancelSafetyReveal();
  dismissViewportToast();
  if (pc.kind !== 'script' && Array.isArray(pc.prevBlobUrls) && pc.prevBlobUrls.length > 0) {
    const curModelUrl = String(read('modelUrl', ''));
    const pinned = collectPinnedNavBlobUrls();
    const revoked = new Set();
    for (const u of pc.prevBlobUrls) {
      if (!u || u === curModelUrl || pinned.has(u)) continue;
      revoked.add(u);
      try {
        URL.revokeObjectURL(u);
      } catch {
        // Ignore.
      }
    }
    if (revoked.size > 0) {
      activeSceneBlobUrls = activeSceneBlobUrls.filter((u) => !revoked.has(u));
    }
  }
  if (pc.pendingUrlUpdate) {
    if (pc.pendingUrlUpdate.recordLocalNav) {
      pushLocalNavEntry();
    } else {
      updateStudioUrl(pc.pendingUrlUpdate);
    }
  }
  if (pc.kind === 'paste' || pc.kind === 'url') {
    batch(() => {
      write('createPasteBusy', false);
      write('createUrlBusy', false);
      write('createError', '');
      write('createModalOpen', false);
      write('isLoadingModel', false);
    });
    showToast(
      pc.kind === 'paste'
        ? 'Compiled ' + pc.name + (elapsedLabel ? ' in ' + elapsedLabel : '')
        : 'Opened ' + pc.name,
    );
  } else if (pc.kind === 'script') {
    if (pc.pushHistory && pc.nextCode) {
      pushLocalVersion('code', pc.nextCode, 'Edited ' + (pc.name.split('/').pop() || pc.name));
    }
    batch(() => {
      write('scriptModalOriginal', pc.nextCode || String(read('scriptModalCode', '')));
      write('scriptModalDiskChanged', false);
      write('scriptModalBusy', false);
      write('scriptModalError', '');
      write('scriptModalOpen', false);
      write('isLoadingModel', false);
    });
    showToast('Recompiled ' + (pc.name.split('/').pop() || pc.name) + (elapsedLabel ? ' in ' + elapsedLabel : ''));
  }
}

function handleSceneCompileError(message) {
  const msg = String(message || 'Scene error').trim();
  cancelSafetyReveal();
  scriptCompileStartedAt = 0;
  const pc = pendingCompile;
  if (pc) {
    clearPendingCompile();
    restoreSceneSnapshot(pc.prev);
    dismissViewportToast();
    if (pc.kind === 'paste' || pc.kind === 'url') {
      batch(() => {
        write('createPasteBusy', false);
        write('createUrlBusy', false);
        write('createError', msg);
        write('createModalOpen', true);
      });
    } else if (pc.kind === 'script') {
      batch(() => {
        write('scriptModalBusy', false);
        write('scriptModalError', msg);
        write('scriptModalOpen', true);
      });
    }
    return;
  }
  write('isLoadingModel', false);
  if (read('scriptModalOpen', false)) {
    write('scriptModalError', msg);
  } else if (read('createModalOpen', false)) {
    write('createError', msg);
  } else if (!suppressDirectMediaCompileToast) {
    showToast('Scene error: ' + msg);
  }
}

function closeCreateDialog() {
  hashLoadGen += 1;
  sampleAduReqGen += 1;
  if (pendingCompile && (pendingCompile.kind === 'paste' || pendingCompile.kind === 'url')) {
    const prev = pendingCompile.prev;
    clearPendingCompile();
    restoreSceneSnapshot(prev);
  }
  revokeCreateMediaBlobUrls();
  createMediaEntries = [];
  batch(() => {
    write('createModalOpen', false);
    write('createUrlBusy', false);
    write('createPasteBusy', false);
    write('createMediaFiles', []);
    write('createMediaCanSubmit', false);
    write('createMediaPrompt', '');
    write('createMediaWorkflow', 'general');
    write('createMediaSampleBusy', false);
    write('createMediaBusy', false);
    write('createPromptText', '');
    write('createPromptWorkflow', 'general');
    write('createPromptBusy', false);
    write('createError', '');
  });
}

function closeScriptModal() {
  scriptModalReqGen += 1;
  if (pendingCompile && pendingCompile.kind === 'script') {
    const prev = pendingCompile.prev;
    clearPendingCompile();
    restoreSceneSnapshot(prev);
  }
  batch(() => {
    write('scriptModalOpen', false);
    write('scriptModalBusy', false);
    write('scriptModalError', '');
    write('scriptModalDiskChanged', false);
  });
}

function notifyScriptModalDiskChange(base) {
  if (!read('scriptModalOpen', false) || !read('scriptModalIsBridge', false)) return;
  const target = String(read('scriptModalPath', '') || read('entryFile', '')).trim();
  if (!target) return;
  const reqGen = scriptModalReqGen;
  const rel = target.replace(/\\/g, '/').split('/').map(encodeURIComponent).join('/');
  void fetch(apiUrl(base, '/files/' + rel), {cache: 'no-store'})
    .then((r) => (r.ok ? r.text() : null))
    .then((text) => {
      if (
        text === null ||
        reqGen !== scriptModalReqGen ||
        !read('scriptModalOpen', false) ||
        String(read('scriptModalPath', '')).trim() !== target
      ) {
        return;
      }
      const orig = String(read('scriptModalOriginal', ''));
      const cur = String(read('scriptModalCode', ''));
      if (text === orig) return;
      if (cur === orig) {
        batch(() => {
          write('scriptModalCode', text);
          write('scriptModalOriginal', text);
          write('scriptModalDiskChanged', false);
        });
      } else {
        write('scriptModalDiskChanged', true);
      }
    })
    .catch(() => {});
}

async function startBridgeEdit(prompt, selections, mode) {
  cancelDirectMediaBuild(true);
  const base = normalizeBaseUrl(read('bridgeUrl', ''));
  const first = selections[0] || null;
  const cam = captureLiveCamera();
  const payload = {
    prompt,
    selection: selections.map((s) => ({
      mesh: s.mesh,
      nodeIndex: s.nodeIndex,
      hitX: s.hitX,
      hitY: s.hitY,
      hitZ: s.hitZ,
    })),
    hitPoint: first ? {x: first.hitX, y: first.hitY, z: first.hitZ} : null,
    camera: {
      orbit: cam.orbit || String(read('lastCameraOrbit', '')),
      target: cam.target || '',
      navigation: String(read('navigation', 'orbit')),
      bookmark: String(read('activeBookmark', '')),
    },
    mode: mode || 'auto',
  };

  if (activeUnsub) {
    activeUnsub();
    activeUnsub = null;
  }
  activeBridgePatchWait = null;
  batch(() => {
    write('isEditing', true);
    write('editError', '');
    write('editSteps', [{id: '0', message: 'Starting edit...', status: 'running'}]);
    write('editLogs', []);
  });

  try {
    const res = await fetch(apiUrl(base, '/edit'), {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error((data && data.error) || 'HTTP ' + res.status);
    }
    const streamEndpoint = apiUrl(base, data.streamUrl);
    let lastSeq = 0;
    const onDelta = (delta) => {
      if (!delta || typeof delta.__studioSseEvent !== 'string') return;
      try {
        const ev = JSON.parse(delta.__studioSseEvent);
        if (ev && typeof ev.seq === 'number') {
          if (ev.seq <= lastSeq) return;
          lastSeq = ev.seq;
        }
        handleSseEvent(ev, base);
      } catch {
        // Ignore malformed SSE payload.
      }
    };
    const subFn = aether() && aether().subscribe;
    if (typeof subFn === 'function') {
      activeUnsub = subFn('studio-' + data.editId, {
        endpoint: streamEndpoint,
        onStateDelta: onDelta,
        onError: (err) => {
          if (read('isEditing', false)) {
            handleSseEvent({type: 'error', seq: lastSeq + 1, message: 'Stream disconnected: ' + (err && err.message ? err.message : 'network error')}, base);
          }
        },
      });
    } else {
      const es = new EventSource(streamEndpoint);
      es.onmessage = (m) => {
        try {
          const ev = JSON.parse(m.data);
          if (ev && ev.dynamic_state) onDelta(ev.dynamic_state);
          else handleSseEvent(ev, base);
        } catch {
          // Ignore.
        }
      };
      es.onerror = () => {
        if (read('isEditing', false)) {
          handleSseEvent({type: 'error', seq: lastSeq + 1, message: 'SSE connection lost'}, base);
        }
      };
      activeUnsub = () => es.close();
    }
  } catch (err) {
    batch(() => {
      write('isEditing', false);
      write('editError', err && err.message ? err.message : String(err));
      write('editSteps', [{id: 'err', message: 'Failed to start edit', status: 'error'}]);
    });
  }
}

function reframePhoto() {
  ++photoCaptureGen;
  ++photoRenderGen;
  batch(() => {
    write('photoRendering', false);
    write('photoBusy', false);
    write('photoOpen', false);
    write('photoError', '');
  });
  syncPhotoStageLayout(0, 0);
}

function exitPhotoMode() {
  ++frameAutoGen;
  if (frameAutoAbort) {
    try {
      frameAutoAbort.abort();
    } catch {
      // Ignore.
    }
    frameAutoAbort = null;
  }
  ++photoCaptureGen;
  ++photoRenderGen;
  batch(() => {
    write('photoMode', false);
    write('photoOpen', false);
    write('photoBusy', false);
    write('photoRendering', false);
    write('photoError', '');
    write('frameOpen', false);
    write('frameSaveOpen', false);
    write('sunOpen', false);
    write('frameAutoBusy', false);
    write('frameAutoError', '');
    write('frameAutoStatus', '');
  });
  if (!(read('drawerOpen', false) && String(read('activeTab', 'edit')) === 'edit')) {
    clearSelection();
  }
}

async function saveCurrentPhoto(variant) {
  const requested = String(variant || '3d').toLowerCase();
  const useReal = requested === 'photoreal' && Boolean(photoRealBlob);
  const blob = useReal ? photoRealBlob : photo3dBlob;
  if (!blob) {
    showToast('No photo to save');
    return;
  }
  const pngBlob = await ensurePngBlob(blob);
  const variantTag = useReal ? (read('photoRenderSource', '') === 'cycles' ? 'cycles' : 'photoreal') : '3d';
  const filename = formatPhotoFilename(read('title', 'scene'), variantTag);
  triggerBlobDownload(URL.createObjectURL(pngBlob), filename, true);
  showToast('Saved ' + filename);
}

async function shareCurrentPhoto(variant) {
  const requested = String(variant || '3d').toLowerCase();
  const useReal = requested === 'photoreal' && Boolean(photoRealBlob);
  const blob = useReal ? photoRealBlob : photo3dBlob;
  if (!blob) {
    showToast('No photo to share');
    return;
  }
  const pngBlob = await ensurePngBlob(blob);
  const variantTag = useReal ? (read('photoRenderSource', '') === 'cycles' ? 'cycles' : 'photoreal') : '3d';
  const filename = formatPhotoFilename(read('title', 'scene'), variantTag);
  const canShare = Boolean(read('photoCanNativeShare', false));
  if (canShare && typeof navigator.share === 'function' && typeof File === 'function') {
    try {
      const file = new File([pngBlob], filename, {type: 'image/png'});
      await navigator.share({
        files: [file],
        title: String(read('title', 'Three-Live Studio') || 'Three-Live Studio'),
      });
      return;
    } catch (err) {
      if (err && err.name === 'AbortError') return;
    }
  }
  try {
    if (navigator.clipboard && typeof navigator.clipboard.write === 'function' && typeof ClipboardItem === 'function') {
      await navigator.clipboard.write([new ClipboardItem({'image/png': pngBlob})]);
      showToast('Copied PNG to clipboard');
      return;
    }
  } catch {
    // Fall through to download fallback.
  }
  triggerBlobDownload(URL.createObjectURL(pngBlob), filename, true);
  showToast('Clipboard unavailable — saved ' + filename);
}

async function startPhotoCapture(orientationOverride, openOverlay = true) {
  if (!read('hasModel', false)) {
    showToast('Open a model before capturing a photo');
    return false;
  }
  updateBackendStatus();
  const orient = resolvePhotoCaptureOrientation(orientationOverride);
  const targetW = orient === 'portrait' ? 1440 : 1920;
  const targetH = orient === 'portrait' ? 1920 : 1440;
  const targetAspect = orient === 'portrait' ? 3 / 4 : 4 / 3;
  const vw =
    typeof window !== 'undefined' && Number(window.innerWidth) > 0 ? Number(window.innerWidth) : 1280;
  const vh =
    typeof window !== 'undefined' && Number(window.innerHeight) > 0 ? Number(window.innerHeight) : 800;
  const cropAfter = vw / vh < targetAspect - 0.01;
  const gen = ++photoCaptureGen;
  ++photoRenderGen;
  photoRealBlob = null;
  const initialLayout = computePhotoStageLayout(targetW, targetH, false);
  batch(() => {
    if (openOverlay) write('photoOpen', true);
    write('photoBusy', true);
    write('photoRendering', false);
    write('photoError', '');
    write('photoTweak', '');
    write('photoViewMode', '3d');
    write('photoSplitPct', 50);
    write('photoRealDataUrl', '');
    write('photoRenderSource', '');
    write('photoPendingSource', '');
    write('photoErrorSource', '');
    write('photoOrientation', orient);
    write('photoWidth', targetW);
    write('photoHeight', targetH);
    write('photoStageW', initialLayout.widthPx);
    write('photoStageH', initialLayout.heightPx);
  });
  const tl = viewportElement();
  if (!tl) {
    write('photoBusy', false);
    showToast('3D viewer is still initializing');
    return false;
  }
  try {
    try {
      if (tl.viewer && typeof tl.viewer.flushDaylightIbl === 'function') {
        tl.viewer.flushDaylightIbl();
      }
    } catch {
      // Non-fatal if viewer has no solar IBL.
    }
    if (typeof requestAnimationFrame === 'function') {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
    }
    let blob = await captureViewerBlob(
      tl,
      cropAfter
        ? {mimeType: 'image/png', scale: 2, maxDimension: 4096}
        : {
            mimeType: 'image/png',
            width: targetW,
            height: targetH,
            maxDimension: 2048,
            supersample: 2,
          },
    );
    if (gen !== photoCaptureGen) return false;
    if (!blob) throw new Error('Viewer returned empty photo');
    if (cropAfter) {
      blob = await cropBlobToAspect(blob, targetAspect, 2048);
      if (gen !== photoCaptureGen) return false;
    }
    const cues = harvestVisibleSceneCues(tl);
    await applyCapturedPhotoBlob(blob, gen, cues.fovDeg, cues.names);
    return gen === photoCaptureGen && Boolean(photo3dBlob);
  } catch (err) {
    if (gen !== photoCaptureGen) return false;
    write('photoBusy', false);
    showToast('Photo capture failed: ' + (err && err.message ? err.message : String(err)));
    return false;
  }
}

function formatPhotorealError(raw) {
  let detail = String(raw || '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(?:Photoreal render failed:\s*)+/i, '')
    .replace(/^(?:Photoreal command failed:\s*)+/i, '')
    .replace(/^(?:Photoreal agent reported failure:\s*)+/i, '')
    .trim();
  if (!detail) return 'Photoreal render failed. Retry or check your backend in AI Settings.';
  if (detail.length > 200) detail = detail.slice(0, 197).trimEnd() + '…';
  const low = detail.toLowerCase();
  let hint = '';
  if (/\b503\b|no capacity|overloaded|unavailable|temporarily busy|try again later/.test(low)) {
    hint = 'Image backend is temporarily busy. Retry shortly or switch backends in AI Settings.';
  } else if (/\b429\b|rate limit|quota|resource exhausted/.test(low)) {
    hint = 'Image backend rate limit or quota reached. Retry shortly or switch backends in AI Settings.';
  } else if (/\b401\b|\b403\b|unauthorized|forbidden|invalid api key|api key not valid|authentication/.test(low)) {
    hint = 'Image AI authentication failed. Check your API key in AI Settings.';
  } else if (/\b501\b|not configured/.test(low)) {
    hint = 'Photoreal rendering is not configured. Connect an image backend in AI Settings.';
  } else if (/timed out|timeout|\b504\b|\b408\b|exit code 124/.test(low)) {
    hint = 'Photoreal render timed out. Retry or switch backends in AI Settings.';
  } else if (/failed to fetch|networkerror|econnrefused|unreachable|could not connect|offline/.test(low)) {
    hint = 'Could not reach the image backend. Check your connection or AI Settings.';
  } else {
    return 'Photoreal render failed: ' + detail;
  }
  return hint + ' (' + detail + ')';
}

async function runPhotorealRender(args) {
  if (read('photoRendering', false)) return;
  if (!photo3dBlob && !photo3dUploadBase64) {
    showToast('Capture a 3D photo first');
    return;
  }
  updateBackendStatus();
  const cap = resolvePhotoCapability();
  if (!cap.canPhotoreal) {
    if (String(read('backendMode', 'bridge')).trim().toLowerCase() === 'offline') {
      showToast('Switch out of Offline mode in AI settings to render photoreal');
    }
    batch(() => {
      write('backendModalTab', '');
      write('backendModalNotice', '');
      write('backendModalContext', '');
      write('photoSettingsOpen', true);
      write('backendModalOpen', true);
    });
    return;
  }
  const basePrompt = String((args && args.prompt !== undefined ? args.prompt : read('photoScenePrompt', '')) || '').trim();
  const tweak = String((args && args.tweak !== undefined ? args.tweak : read('photoTweak', '')) || '').trim();
  const fullPrompt = appendPhotoPromptTweak(basePrompt, tweak);
  const gen = ++photoRenderGen;
  batch(() => {
    write('photoRendering', true);
    write('photoPendingSource', 'photoreal');
    write('photoError', '');
    write('photoErrorSource', '');
  });
  if (read('photoOpen', false)) syncPhotoStageLayout();
  try {
    const uploadB64 =
      photo3dUploadBase64 || (photo3dBlob ? await blobToMaxEdgeBase64(photo3dBlob, 1600) : '');
    if (!uploadB64) throw new Error('Could not encode captured photo');
    let result = null;
    if (cap.provider === 'gemini') {
      const cfg = getPhotoDirectConfig('gemini');
      result = await callDirectGeminiPhotoreal(cfg, uploadB64, fullPrompt);
    } else if (cap.provider === 'openai') {
      const cfg = getPhotoDirectConfig('openai');
      result = await callDirectOpenAiPhotoreal(cfg, uploadB64, fullPrompt);
    } else if (cap.provider === 'bridge') {
      const base = normalizeBaseUrl(read('bridgeUrl', ''));
      const res = await fetch(apiUrl(base, '/project/photoreal'), {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          imageBase64: uploadB64,
          mimeType: 'image/png',
          prompt: basePrompt,
          tweak,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data || !data.imageBase64) {
        throw new Error((data && data.error) || 'Bridge HTTP ' + res.status);
      }
      result = {
        blob: base64ToBlob(String(data.imageBase64), String(data.mimeType || 'image/png')),
      };
    } else {
      throw new Error('Unsupported photoreal provider');
    }
    if (gen !== photoRenderGen) return;
    const realBlob = result && result.blob;
    if (!realBlob) throw new Error('Image model returned no image');
    const previewB64 = await blobToMaxEdgeBase64(realBlob, 1600);
    if (gen !== photoRenderGen) return;
    const nextDataUrl = 'data:image/png;base64,' + previewB64;
    photoRealBlob = realBlob;
    batch(() => {
      write('photoRealDataUrl', nextDataUrl);
      write('photoRenderSource', 'photoreal');
      write('photoPendingSource', '');
      write('photoViewMode', 'split');
      write('photoSplitPct', 50);
      write('photoRendering', false);
      write('photoError', '');
      write('photoErrorSource', '');
    });
    syncPhotoStageLayout();
    showToast('Photoreal render ready');
  } catch (err) {
    if (gen !== photoRenderGen) return;
    const friendly = formatPhotorealError(err && err.message ? err.message : String(err));
    batch(() => {
      write('photoRendering', false);
      write('photoPendingSource', '');
      write('photoError', friendly);
      write('photoErrorSource', 'photoreal');
    });
    if (read('photoOpen', false)) syncPhotoStageLayout();
    else showToast(friendly);
  }
}

async function runCyclesRender(args) {
  if (read('photoRendering', false)) return;
  updateBackendStatus();
  if (!Boolean(read('bridgeConnected', false)) || !bridgeCapabilities.has('cycles')) {
    showToast('Start the local bridge with --blender-bin blender to render with Cycles');
    return;
  }
  if (!isBridgeProjectActive()) {
    showToast('Cycles rendering requires an active bridge project');
    return;
  }
  const orient = resolvePhotoCaptureOrientation(undefined);
  const width = orient === 'portrait' ? 960 : 1280;
  const height = orient === 'portrait' ? 1280 : 960;
  const nav = String(read('navigation', 'orbit') || 'orbit');
  const tl = viewportElement();
  const liveCamFov = Number(tl && tl.viewer && tl.viewer.camera && tl.viewer.camera.fov);
  const rawFieldFov = Number.parseFloat(String(read('fieldOfView', '') || ''));
  const rawWalkFov = Number(read('walkFov', 70));
  const fovDeg =
    Number.isFinite(liveCamFov) && liveCamFov > 0
      ? liveCamFov
      : nav === 'walkthrough' || nav === 'fly'
        ? Number.isFinite(rawWalkFov) && rawWalkFov > 0
          ? rawWalkFov
          : 70
        : Number.isFinite(rawFieldFov) && rawFieldFov > 0
          ? rawFieldFov
          : 30;
  const rawShift = Number(read('cameraLensShift', 0));
  const lensShiftY = Number.isFinite(rawShift) ? rawShift : 0;
  const rawSamples = Number(args && args.samples);
  const samples = Number.isFinite(rawSamples) && rawSamples > 0 ? Math.max(1, Math.min(512, Math.round(rawSamples))) : 64;
  const live = captureLiveCamera();
  const payload = {
    width,
    height,
    samples,
    fovDeg,
    lensShiftY,
    orbit: live.orbit || String(read('lastCameraOrbit', '') || read('pinnedCameraOrbit', '')),
    targetStr: live.target || String(read('pinnedCameraTarget', '')),
    mood: activeNamedMood(lastViewerConfig && lastViewerConfig.mood),
    timeoutMs: 180000,
  };
  if (Boolean(read('hasSolar', false))) {
    const tod = Number(read('timeOfDay', 12));
    if (Number.isFinite(tod)) payload.timeOfDay = tod;
  }
  const rawExp = Number(read('viewExposure', 1.0));
  if (Number.isFinite(rawExp) && rawExp > 0) payload.exposure = rawExp;
  if (nav === 'walkthrough' || nav === 'fly') {
    const wt = captureWalkthroughPose(tl, Number(read('frameEyeHeight', 1.65)));
    if (wt && Array.isArray(wt.eyePosition) && Number.isFinite(wt.yawDeg) && Number.isFinite(wt.pitchDeg)) {
      const yaw = (wt.yawDeg * Math.PI) / 180;
      const pitch = (wt.pitchDeg * Math.PI) / 180;
      const cp = Math.cos(pitch);
      const ex = wt.eyePosition[0];
      const ey = wt.eyePosition[1];
      const ez = wt.eyePosition[2];
      payload.position = [ex, ey, ez];
      payload.target = [ex - Math.sin(yaw) * cp * 5, ey + Math.sin(pitch) * 5, ez - Math.cos(yaw) * cp * 5];
    }
  }
  const gen = ++photoRenderGen;
  batch(() => {
    write('photoRendering', true);
    write('photoPendingSource', 'cycles');
    write('photoError', '');
    write('photoErrorSource', '');
  });
  if (read('photoOpen', false)) syncPhotoStageLayout();
  try {
    const base = normalizeBaseUrl(read('bridgeUrl', ''));
    const res = await fetch(apiUrl(base, '/project/render-cycles'), {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data || !data.imageBase64) {
      throw new Error((data && data.error) || 'Bridge HTTP ' + res.status);
    }
    if (gen !== photoRenderGen) return;
    const realBlob = base64ToBlob(String(data.imageBase64), String(data.mimeType || 'image/png'));
    const previewB64 = await blobToMaxEdgeBase64(realBlob, 1600);
    if (gen !== photoRenderGen) return;
    photoRealBlob = realBlob;
    batch(() => {
      write('photoRealDataUrl', 'data:image/png;base64,' + previewB64);
      write('photoRenderSource', 'cycles');
      write('photoPendingSource', '');
      write('photoViewMode', 'split');
      write('photoSplitPct', 50);
      write('photoRendering', false);
      write('photoError', '');
      write('photoErrorSource', '');
    });
    syncPhotoStageLayout();
    showToast('Cycles render ready');
  } catch (err) {
    if (gen !== photoRenderGen) return;
    const msg = err && err.message ? err.message : String(err);
    batch(() => {
      write('photoRendering', false);
      write('photoPendingSource', '');
      write('photoError', msg);
      write('photoErrorSource', 'cycles');
    });
    if (read('photoOpen', false)) {
      syncPhotoStageLayout();
    } else {
      showToast(msg);
    }
  }
}

function formatPhotoTime12h(hour) {
  const clamped = Math.max(0, Math.min(24, Number(hour) || 0));
  const totalMin = Math.round(clamped * 60) % (24 * 60);
  const h24 = Math.floor(totalMin / 60);
  const min = totalMin % 60;
  const suffix = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return h12 + ':' + String(min).padStart(2, '0') + ' ' + suffix;
}

function formatPhotoSolarDate(dateStr) {
  const m = String(dateStr || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return String(dateStr || '').trim();
  const mon = Number(m[2]);
  const day = Number(m[3]);
  if (mon < 1 || mon > 12 || day < 1 || day > 31) return String(dateStr || '').trim();
  return PHOTO_MONTHS[mon - 1] + ' ' + day;
}

function computePhotoSolarPos(lat, lon, tz, dateStr, timeOfDay) {
  const latitude = Number.isFinite(Number(lat)) ? Number(lat) : 37.8;
  const longitude = Number.isFinite(Number(lon)) ? Number(lon) : 0;
  const tzH = Number.isFinite(Number(tz)) ? Number(tz) : 0;
  const hour = Number.isFinite(Number(timeOfDay)) ? Number(timeOfDay) : 12;
  let dayOfYear = 172;
  const m = String(dateStr || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) {
    const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
    const start = new Date(Date.UTC(Number(m[1]), 0, 0));
    dayOfYear = Math.max(1, Math.min(366, Math.round((dt.getTime() - start.getTime()) / 86400000)));
  }
  const deg2rad = Math.PI / 180;
  const rad2deg = 180 / Math.PI;
  const gamma = (2 * Math.PI * (dayOfYear - 1)) / 365;
  const eqTimeMin =
    229.18 *
    (0.000075 +
      0.001868 * Math.cos(gamma) -
      0.032077 * Math.sin(gamma) -
      0.014615 * Math.cos(2 * gamma) -
      0.040849 * Math.sin(2 * gamma));
  const decl =
    0.006918 -
    0.399912 * Math.cos(gamma) +
    0.070257 * Math.sin(gamma) -
    0.006758 * Math.cos(2 * gamma) +
    0.000907 * Math.sin(2 * gamma) -
    0.002697 * Math.cos(3 * gamma) +
    0.00148 * Math.sin(3 * gamma);
  const trueSolarMin = hour * 60 + eqTimeMin + 4 * longitude - 60 * tzH;
  const haDeg = trueSolarMin / 4 - 180;
  const ha = haDeg * deg2rad;
  const latRad = latitude * deg2rad;
  const sinEl = Math.max(-1, Math.min(1, Math.sin(latRad) * Math.sin(decl) + Math.cos(latRad) * Math.cos(decl) * Math.cos(ha)));
  const elRad = Math.asin(sinEl);
  const elevationDeg = elRad * rad2deg;
  const cosEl = Math.max(1e-6, Math.cos(elRad));
  const cosAz = (Math.sin(decl) - Math.sin(latRad) * sinEl) / (Math.max(1e-6, Math.cos(latRad)) * cosEl);
  const azBase = Math.acos(Math.max(-1, Math.min(1, cosAz))) * rad2deg;
  const azimuthDeg = haDeg > 0 ? (360 - azBase) % 360 : azBase % 360;
  const compass = PHOTO_COMPASS_8[Math.round(azimuthDeg / 45) % 8];
  return {elevationDeg, azimuthDeg, compass};
}

function formatPhotoSolarCue(ctx) {
  const cleanMood = String(ctx.mood || '').trim();
  if (!ctx.hasSolar) {
    if (cleanMood) return cleanMood + ' lighting with natural physically-based shadows and reflections';
    return 'natural architectural/studio daylight with realistic soft shadows and physically-based material reflections';
  }
  const dateLabel = formatPhotoSolarDate(ctx.solarDate);
  const timeLabel = formatPhotoTime12h(ctx.timeOfDay);
  const pos = computePhotoSolarPos(ctx.solarLatitude, ctx.solarLongitude, ctx.solarTz, ctx.solarDate, ctx.timeOfDay);
  const prefix = dateLabel ? dateLabel + ', ' + timeLabel : timeLabel;
  let skyPart;
  if (pos.elevationDeg > 1) {
    skyPart = 'sun ' + Math.round(pos.elevationDeg) + '° ' + pos.compass;
  } else if (pos.elevationDeg >= -6) {
    skyPart = (Number(ctx.timeOfDay) < 12 ? 'dawn' : 'dusk') + ' civil twilight with warm interior/exterior fixtures';
  } else {
    skyPart = 'night sky with warm illuminated interior/exterior fixtures';
  }
  return cleanMood ? prefix + ', ' + skyPart + ', mood: ' + cleanMood : prefix + ', ' + skyPart;
}

function humanizePhotoCue(raw) {
  const s = String(raw || '').trim();
  if (!s || s.startsWith('__') || /^Batch_/i.test(s)) return '';
  if (PHOTO_NOISE_NAME_RE.test(s)) return '';
  const cleaned = s
    .replace(/(?:[_\s#-]+)?\d+$/g, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  if (!cleaned || cleaned.length < 2 || PHOTO_NOISE_NAME_RE.test(cleaned)) return '';
  return cleaned;
}

function dedupePhotoSceneCues(rawNames, maxCount) {
  const cap = Math.max(1, Math.min(25, Number(maxCount) || 20));
  const out = [];
  const seen = new Set();
  for (const raw of Array.isArray(rawNames) ? rawNames : []) {
    if (out.length >= cap) break;
    const h = humanizePhotoCue(raw);
    if (!h || seen.has(h)) continue;
    seen.add(h);
    out.push(h);
  }
  return out;
}

function formatPhotoCameraCue(fovDeg, navigation, bookmarkName) {
  const nav = String(navigation || 'orbit').trim().toLowerCase();
  const isWalk = nav === 'walkthrough' || nav === 'fly';
  const rawFov = Number(fovDeg);
  const fov = Number.isFinite(rawFov) && rawFov >= 10 && rawFov <= 130 ? rawFov : isWalk ? 70 : 30;
  let lens;
  if (fov <= 45) {
    const mm = Math.round(24 / (2 * Math.tan((fov * Math.PI) / 360)));
    lens = '~' + mm + 'mm architectural';
  } else if (fov >= 60) {
    const mm = Math.max(16, Math.min(28, Math.round(36 / (2 * Math.tan((fov * Math.PI) / 360)))));
    lens = '~' + mm + 'mm wide interior';
  } else {
    const mm = Math.round(24 / (2 * Math.tan((fov * Math.PI) / 360)));
    lens = '~' + mm + 'mm standard';
  }
  const viewMode = isWalk ? 'eye-level walkthrough' : 'orbit overview';
  const bm = String(bookmarkName || '').trim();
  const base = viewMode + ', ' + Math.round(fov) + '° FOV (' + lens + ')';
  return bm ? base + ', active view: "' + bm + '"' : base;
}

function buildPhotoScenePrompt(ctx) {
  const lines = [PHOTOREAL_GEOMETRY_LOCK, ''];
  const title = String(ctx.title || '').trim();
  const subtitle = String(ctx.subtitle || '').trim();
  if (title && title.toLowerCase() !== 'three-live studio') {
    lines.push('Subject: ' + (subtitle ? title + ' (' + subtitle + ')' : title) + '.');
  }
  lines.push('Camera: ' + formatPhotoCameraCue(ctx.fovDeg, ctx.navigation, ctx.bookmarkName) + '.');
  lines.push('Lighting: ' + formatPhotoSolarCue(ctx) + '.');
  const cues = dedupePhotoSceneCues(ctx.visibleNames, 20);
  if (cues.length > 0) {
    lines.push('Visible elements & materials: ' + cues.join(', ') + '.');
  }
  lines.push(
    'Keep window glazing, mullions, trims, proportions, and sightlines strictly faithful to the source render ' +
      'while upgrading surface micro-texture, global illumination, soft contact shadows, glass reflections, and foliage realism.',
  );
  return lines.join('\n');
}

function appendPhotoPromptTweak(basePrompt, tweak) {
  const base = String(basePrompt || '').trim();
  const cleanTweak = String(tweak || '').trim();
  if (!cleanTweak) return base;
  return base ? base + '\n\nUSER TWEAKS:\n' + cleanTweak : 'USER TWEAKS:\n' + cleanTweak;
}

function formatPhotoFilename(sceneTitle, variant) {
  const slug = slugifyFilename(sceneTitle, 'scene');
  const now = new Date();
  const stamp =
    now.getFullYear() +
    String(now.getMonth() + 1).padStart(2, '0') +
    String(now.getDate()).padStart(2, '0') +
    '_' +
    String(now.getHours()).padStart(2, '0') +
    String(now.getMinutes()).padStart(2, '0');
  const v = String(variant || '').toLowerCase();
  const suffix = v === 'photoreal' ? '_photoreal' : v === 'cycles' ? '_cycles' : '';
  return slug + '_' + stamp + suffix + '.png';
}

function multiplyMat4(a, b) {
  const out = new Float64Array(16);
  for (let col = 0; col < 4; col++) {
    const c = col * 4;
    const b0 = b[c];
    const b1 = b[c + 1];
    const b2 = b[c + 2];
    const b3 = b[c + 3];
    out[c] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3;
    out[c + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3;
    out[c + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
    out[c + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
  }
  return out;
}

function harvestVisibleSceneCues(tl) {
  let fovDeg;
  const frustumNames = [];
  const fallbackNames = [];
  try {
    const viewer = tl && tl.viewer;
    const cam = viewer && viewer.camera;
    if (cam && Number.isFinite(Number(cam.fov)) && Number(cam.fov) > 0) {
      fovDeg = Number(cam.fov);
    }
    const scene = viewer && viewer.scene;
    let projScreen = null;
    let camPos = null;
    if (cam && cam.projectionMatrix && cam.projectionMatrix.elements && cam.matrixWorldInverse && cam.matrixWorldInverse.elements) {
      projScreen = multiplyMat4(cam.projectionMatrix.elements, cam.matrixWorldInverse.elements);
      if (cam.matrixWorld && cam.matrixWorld.elements) {
        const ce = cam.matrixWorld.elements;
        camPos = [ce[12], ce[13], ce[14]];
      }
    }
    if (scene && typeof scene.traverse === 'function') {
      scene.traverse((obj) => {
        if (!obj || !obj.isMesh) return;
        let cur = obj;
        while (cur) {
          if (cur.visible === false) return;
          cur = cur.parent;
        }
        const localNames = [];
        if (obj.name) localNames.push(obj.name);
        if (obj.parent && obj.parent.name) localNames.push(obj.parent.name);
        const mats = Array.isArray(obj.material) ? obj.material : obj.material ? [obj.material] : [];
        for (const m of mats) {
          if (m && m.name) localNames.push(m.name);
        }
        if (localNames.length === 0) return;
        for (const n of localNames) fallbackNames.push(n);
        if (!projScreen || !obj.matrixWorld || !obj.matrixWorld.elements) {
          for (const n of localNames) frustumNames.push(n);
          return;
        }
        const me = obj.matrixWorld.elements;
        let wx = me[12];
        let wy = me[13];
        let wz = me[14];
        let rad = 0;
        const geom = obj.geometry;
        if (geom) {
          if (!geom.boundingSphere && typeof geom.computeBoundingSphere === 'function') {
            try {
              geom.computeBoundingSphere();
            } catch {
              // Ignore.
            }
          }
          if (geom.boundingSphere && geom.boundingSphere.center) {
            const c = geom.boundingSphere.center;
            wx = me[0] * c.x + me[4] * c.y + me[8] * c.z + me[12];
            wy = me[1] * c.x + me[5] * c.y + me[9] * c.z + me[13];
            wz = me[2] * c.x + me[6] * c.y + me[10] * c.z + me[14];
            const sx = Math.hypot(me[0], me[1], me[2]);
            const sy = Math.hypot(me[4], me[5], me[6]);
            const sz = Math.hypot(me[8], me[9], me[10]);
            rad = (Number(geom.boundingSphere.radius) || 0) * Math.max(sx, sy, sz, 1);
          }
        }
        if (camPos && rad > 0) {
          const dist = Math.hypot(wx - camPos[0], wy - camPos[1], wz - camPos[2]);
          if (dist <= rad * 1.15) {
            for (const n of localNames) frustumNames.push(n);
            return;
          }
        }
        const cx = projScreen[0] * wx + projScreen[4] * wy + projScreen[8] * wz + projScreen[12];
        const cy = projScreen[1] * wx + projScreen[5] * wy + projScreen[9] * wz + projScreen[13];
        const cz = projScreen[2] * wx + projScreen[6] * wy + projScreen[10] * wz + projScreen[14];
        const cw = projScreen[3] * wx + projScreen[7] * wy + projScreen[11] * wz + projScreen[15];
        if (cw > 1e-4) {
          const rNdc = Math.min(2.0, (rad * 1.4) / cw);
          const nx = cx / cw;
          const ny = cy / cw;
          const nz = cz / cw;
          if (
            nx >= -1.15 - rNdc &&
            nx <= 1.15 + rNdc &&
            ny >= -1.15 - rNdc &&
            ny <= 1.15 + rNdc &&
            nz >= -1.15 - rNdc &&
            nz <= 1.15 + rNdc
          ) {
            for (const n of localNames) frustumNames.push(n);
          }
        }
      });
    }
  } catch {
    // Fall back gracefully.
  }
  const layers = Array.isArray(read('layerNames', [])) ? read('layerNames', []) : [];
  const raw = frustumNames.length > 0 ? frustumNames : fallbackNames.concat(layers);
  return {fovDeg, names: dedupePhotoSceneCues(raw, 20)};
}

function loadBlobAsImage(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Could not decode image'));
    };
    img.src = url;
  });
}

async function blobToMaxEdgeBase64(blob, maxEdge) {
  const img = await loadBlobAsImage(blob);
  const w = img.naturalWidth || img.width || 1;
  const h = img.naturalHeight || img.height || 1;
  const scale = Math.min(1, maxEdge / Math.max(w, h));
  const outW = Math.max(1, Math.round(w * scale));
  const outH = Math.max(1, Math.round(h * scale));
  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D unavailable');
  ctx.drawImage(img, 0, 0, outW, outH);
  const dataUrl = canvas.toDataURL('image/png');
  const comma = dataUrl.indexOf(',');
  return comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
}

async function ensurePngBlob(blob) {
  if (blob && blob.type === 'image/png') return blob;
  const img = await loadBlobAsImage(blob);
  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth || img.width || 1;
  canvas.height = img.naturalHeight || img.height || 1;
  const ctx = canvas.getContext('2d');
  if (!ctx) return blob;
  ctx.drawImage(img, 0, 0);
  const png = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  return png || blob;
}

function base64ToBlob(b64, mimeType) {
  const clean = String(b64 || '').replace(/^data:[^;]+;base64,/i, '').replace(/\s+/g, '');
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], {type: mimeType || 'image/png'});
}

async function applyCapturedPhotoBlob(blob, gen, fovDegOverride, visibleNames) {
  const img = await loadBlobAsImage(blob);
  if (gen !== photoCaptureGen) return;
  const width = img.naturalWidth || img.width || 0;
  const height = img.naturalHeight || img.height || 0;
  const uploadB64 = await blobToMaxEdgeBase64(blob, 1600);
  if (gen !== photoCaptureGen) return;
  let canShare = false;
  try {
    if (typeof navigator.canShare === 'function' && typeof File === 'function') {
      canShare = Boolean(navigator.canShare({files: [new File([blob], 'photo.png', {type: 'image/png'})]}));
    }
  } catch {
    canShare = false;
  }
  const nav = String(read('navigation', 'orbit') || 'orbit');
  const rawFieldFov = parseFloat(String(read('fieldOfView', '') || ''));
  const resolvedFov =
    Number.isFinite(Number(fovDegOverride)) && Number(fovDegOverride) > 0
      ? Number(fovDegOverride)
      : nav === 'walkthrough'
        ? Number(read('walkFov', 70)) || 70
        : Number.isFinite(rawFieldFov) && rawFieldFov > 0
          ? rawFieldFov
          : 30;
  const scenePrompt = buildPhotoScenePrompt({
    title: read('title', ''),
    subtitle: read('subtitle', ''),
    fovDeg: resolvedFov,
    navigation: nav,
    bookmarkName: read('activeBookmark', ''),
    hasSolar: Boolean(read('hasSolar', false)),
    solarDate: read('solarDate', ''),
    timeOfDay: Number(read('timeOfDay', DEFAULT_TIME_OF_DAY)),
    solarLatitude: Number(read('solarLatitude', 37.8)),
    solarLongitude: Number(read('solarLongitude', -122.25)),
    solarTz: Number(read('solarTz', localTzOffsetHours())),
    mood: activeNamedMood(lastViewerConfig && lastViewerConfig.mood),
    visibleNames,
  });
  const previewDataUrl = 'data:image/png;base64,' + uploadB64;
  const layout = computePhotoStageLayout(
    width,
    height,
    (Boolean(read('photoRealDataUrl', '')) && read('photoRenderSource', '') !== 'cycles') ||
      Boolean(read('photoError', '')) ||
      Boolean(read('frameAutoError', '')),
  );
  photo3dBlob = blob;
  photo3dUploadBase64 = uploadB64;
  batch(() => {
    write('photo3dDataUrl', previewDataUrl);
    write('photoWidth', width);
    write('photoHeight', height);
    write('photoStageW', layout.widthPx);
    write('photoStageH', layout.heightPx);
    write('photoScenePrompt', scenePrompt);
    write('photoCanNativeShare', canShare);
    write('photoBusy', false);
  });
}

function resolveGeminiModelEndpoint(cfg, modelOverride, allowDirectEndpoint) {
  const rawModel = String(modelOverride || (cfg && cfg.model) || DIRECT_PROVIDER_DEFAULTS.gemini.model).trim();
  const model = rawModel.replace(/^models\//i, '');
  const custom = allowDirectEndpoint ? String(read('directEndpoint', '') || '').trim() : '';
  if (custom && /:generateContent(?:\?|$)/i.test(custom)) {
    if (modelOverride) {
      return custom.replace(/\/models\/[^/?:]+:generateContent/i, '/models/' + encodeURIComponent(model) + ':generateContent');
    }
    return custom;
  }
  if (custom) {
    try {
      const u = new URL(custom);
      let prefix = u.pathname.replace(/\/+$/, '');
      const v1Idx = prefix.search(/\/v1beta(?:\/|$)/i);
      const oaIdx = prefix.search(/\/openai(?:\/|$)/i);
      if (v1Idx >= 0) prefix = prefix.slice(0, v1Idx);
      else if (oaIdx >= 0) prefix = prefix.slice(0, oaIdx);
      else if (/\/chat\/completions$/i.test(prefix)) prefix = prefix.replace(/\/chat\/completions$/i, '');
      return u.origin + prefix + '/v1beta/models/' + encodeURIComponent(model) + ':generateContent';
    } catch {
      // Fall through.
    }
  }
  return 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent';
}

function resolveGeminiImageEndpoint(cfg) {
  return resolveGeminiModelEndpoint(
    cfg,
    (cfg && cfg.imageModel) || DEFAULT_IMAGE_MODELS.gemini,
    Boolean(cfg && cfg.allowDirectEndpoint),
  );
}

function resolveOpenAiImageEditEndpoint(cfg) {
  const custom = cfg && cfg.allowDirectEndpoint ? String(read('directEndpoint', '') || '').trim() : '';
  if (custom && /\/images\/edits(?:\?|$)/i.test(custom)) return custom;
  if (custom) {
    try {
      const u = new URL(custom);
      return u.origin + '/v1/images/edits';
    } catch {
      // Fall through.
    }
  }
  return 'https://api.openai.com/v1/images/edits';
}

async function callDirectGeminiPhotoreal(cfg, uploadB64, fullPrompt) {
  if (!cfg.apiKey) throw new Error('Gemini API key required');
  const url = resolveGeminiImageEndpoint(cfg);
  if (!isAllowedDirectEndpoint(url)) throw new Error('Endpoint must be https:// or http://localhost');
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': cfg.apiKey,
    },
    body: JSON.stringify({
      contents: [
        {
          parts: [
            {text: fullPrompt},
            {inlineData: {mimeType: 'image/png', data: uploadB64}},
          ],
        },
      ],
      generationConfig: {
        responseModalities: ['IMAGE', 'TEXT'],
      },
    }),
  });
  const raw = await res.text();
  let json = null;
  try {
    json = JSON.parse(raw);
  } catch {
    // Handled below.
  }
  if (!res.ok) {
    const msg = (json && json.error && json.error.message) || raw.slice(0, 240) || 'HTTP ' + res.status;
    throw new Error('Gemini HTTP ' + res.status + ': ' + msg);
  }
  const candidates = Array.isArray(json && json.candidates) ? json.candidates : [];
  for (const cand of candidates) {
    const parts = Array.isArray(cand && cand.content && cand.content.parts) ? cand.content.parts : [];
    for (const part of parts) {
      const inline = part && (part.inlineData || part.inline_data);
      if (inline && typeof inline.data === 'string' && inline.data.length > 0) {
        return {
          blob: base64ToBlob(inline.data, String(inline.mimeType || inline.mime_type || 'image/png')),
        };
      }
    }
  }
  throw new Error('Gemini returned no image data');
}

async function callDirectOpenAiPhotoreal(cfg, uploadB64, fullPrompt) {
  if (!cfg.apiKey) throw new Error('OpenAI API key required');
  const url = resolveOpenAiImageEditEndpoint(cfg);
  if (!isAllowedDirectEndpoint(url)) throw new Error('Endpoint must be https:// or http://localhost');
  const model = String(cfg.imageModel || DEFAULT_IMAGE_MODELS.openai).trim();
  const form = new FormData();
  form.append('model', model);
  form.append('prompt', fullPrompt);
  const uploadBlob = base64ToBlob(uploadB64, 'image/png');
  form.append('image', new File([uploadBlob], 'scene.png', {type: 'image/png'}));
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + cfg.apiKey,
    },
    body: form,
  });
  const raw = await res.text();
  let json = null;
  try {
    json = JSON.parse(raw);
  } catch {
    // Handled below.
  }
  if (!res.ok) {
    const msg = (json && json.error && json.error.message) || raw.slice(0, 240) || 'HTTP ' + res.status;
    throw new Error('OpenAI HTTP ' + res.status + ': ' + msg);
  }
  const item = Array.isArray(json && json.data) ? json.data[0] : null;
  if (item && typeof item.b64_json === 'string' && item.b64_json.length > 0) {
    return {blob: base64ToBlob(item.b64_json, 'image/png')};
  }
  if (item && typeof item.url === 'string' && item.url.length > 0) {
    const imgRes = await fetch(item.url);
    if (!imgRes.ok) throw new Error('Failed to fetch OpenAI output image: HTTP ' + imgRes.status);
    return {blob: await imgRes.blob()};
  }
  throw new Error('OpenAI returned no image data');
}
