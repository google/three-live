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
const DEMO_VIEWER_CONFIG = {
  exposure: 1.15,
  toneMapping: 'aces',
  bloom: 0,
  shadowIntensity: 0.82,
};
const MAX_LINK_SCRIPT_BYTES = 128 * 1024;
const MAX_LINK_PAYLOAD_CHARS = 64 * 1024;
const PUBLIC_STUDIO_URL = 'https://google.github.io/three-live/studio/';
let initialized = false;
let activeUnsub = null;
let toastTimer = null;
let dragDepth = 0;
let lastViewerConfig = null;
let defaultRendererAttr = null;
let userTouchedView = false;
let demoCatalog = [];
let loadedDemoId = '';
let loadedDemoSource = '';
let hashLoadGen = 0;
let safetyTimer = null;
let safetyRevealGen = 0;
let lastPointerMods = {shift: false, ctrl: false, meta: false, at: 0};
let lastPointerDown = null;
let lastMeshClickAt = 0;
let pendingEditPromise = null;
let pendingImage = null;
let localVersions = [];
let localNextVersionId = 1;
let localPatchUndoDepth = 0;
let activeLocalBaseCode = null;
let activeLocalPatches = [];
let activeDirectSource = '';
let queuedReplayPatches = [];
let activeBridgePendingPatches = [];
let isReplayingPatches = false;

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
  bloomThreshold: 'bloom-threshold',
  bloomRadius: 'bloom-radius',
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
  if (!userTouchedView) {
    const nextExp =
      cfg && typeof cfg.exposure === 'number' && Number.isFinite(cfg.exposure)
        ? cfg.exposure
        : DEFAULT_VIEW_EXPOSURE;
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
      write('viewExposureLabel', nextExp.toFixed(2));
      write('viewToneMapping', nextTm);
      write('viewBloom', nextBloom);
      write('viewBloomLabel', nextBloom.toFixed(2));
    });
    setAttrIfChanged(target, 'exposure', nextExp);
    setAttrIfChanged(target, 'tone-mapping', nextTm);
    if (nextBloom > 0) setAttrIfChanged(target, 'bloom', nextBloom);
    else removeAttrIfPresent(target, 'bloom');
  }
}

function resetViewState(reapplyConfig) {
  userTouchedView = false;
  batch(() => {
    write('autoRotate', false);
    write('explode', 0);
    write('explodeLabel', '0%');
    write('sectionAxis', 'none');
    write('sectionOffset', 0.5);
    write('sectionOffsetLabel', '50%');
    write('sectionPlane', 'none');
    write('spatialMeasure', 'none');
    write('xrMode', 'none');
    write('xrSimulator', 'none');
    write('xrDepth', 'none');
    write('xrHands', 'none');
    write('sharedRoom', 'false');
    write('sharedRoomInput', '');
    write('sharedRoomVoice', false);
  });
  if (reapplyConfig) {
    applyViewerAttrs(lastViewerConfig, null, isViewportLoaded(viewportElement()));
  }
}

function resetCameraToDefault() {
  const defOrbit = String(read('defaultCameraOrbit', ''));
  const defTarget = String(read('defaultCameraTarget', ''));
  const defFov = String(read('defaultFieldOfView', ''));
  clearSelection();
  batch(() => {
    write('navigation', 'orbit');
    write('pinnedCameraOrbit', defOrbit);
    write('pinnedCameraTarget', defTarget);
    write('fieldOfView', defFov);
    write('cameraResetKey', Number(read('cameraResetKey', 0)) + 1);
  });
  const tl = viewportElement();
  if (tl && typeof tl.resetTurntableRotation === 'function') {
    try {
      tl.resetTurntableRotation(0);
    } catch {
      // Ignore if viewer not ready.
    }
  }
  if (defOrbit || defTarget || defFov) {
    applyCameraAttrs({orbit: defOrbit, target: defTarget, fieldOfView: defFov});
  }
}

function computeSectionPlaneValue(axis, normOffset) {
  const t = Math.max(0, Math.min(1, Number(normOffset)));
  if (axis !== 'x' && axis !== 'y' && axis !== 'z') {
    return {spec: 'none', label: '50%'};
  }
  const tl = viewportElement();
  try {
    const center = tl && typeof tl.getBoundingBoxCenter === 'function' ? tl.getBoundingBoxCenter() : null;
    const dims = tl && typeof tl.getDimensions === 'function' ? tl.getDimensions() : null;
    const c = center ? Number(center[axis]) : NaN;
    const d = dims ? Number(dims[axis]) : NaN;
    if (Number.isFinite(c) && Number.isFinite(d) && d > 1e-4) {
      const minV = c - d * 0.5;
      const val = minV + t * d;
      return {spec: axis + ':' + val.toFixed(3), label: val.toFixed(2) + ' m'};
    }
  } catch {
    // Fall back to model-midpoint bare axis or normalized offset.
  }
  if (Math.abs(t - 0.5) < 0.005) {
    return {spec: axis, label: '50%'};
  }
  const fallbackVal = (t - 0.5) * 10;
  return {spec: axis + ':' + fallbackVal.toFixed(2), label: Math.round(t * 100) + '%'};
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

function sceneAssetUrl(rel) {
  const base = document.baseURI || window.location.href;
  const u = new URL(base);
  if (!u.pathname.endsWith('/') && !/\.[^/]+$/.test(u.pathname)) {
    u.pathname += '/';
  }
  return new URL('scenes/' + rel, u).href;
}

function hasSceneHash() {
  const raw = String((window.location && window.location.hash) || '').replace(/^#/, '');
  if (!raw) return false;
  const params = new URLSearchParams(raw);
  return params.has('s') || params.has('p');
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
  if (cam.orbit) target.setAttribute('camera-orbit', String(cam.orbit));
  if (cam.target) target.setAttribute('camera-target', String(cam.target));
  if (cam.fieldOfView) target.setAttribute('field-of-view', String(cam.fieldOfView));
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

function showToast(msg) {
  write('toastMessage', String(msg || ''));
  if (toastTimer) clearTimeout(toastTimer);
  if (msg) {
    toastTimer = setTimeout(() => {
      write('toastMessage', '');
      toastTimer = null;
    }, 3600);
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
  const apiKey = String(read('directApiKey', '')).trim();
  return {provider, label: def.label, endpoint, model, apiKey, requiresKey: def.requiresKey};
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

async function applyGlbOnlyLiveUpdate(ev) {
  try {
    if (ev.reason === 'patch' && !ev.rebuilt && ev.patch && typeof ev.patch === 'object') {
      await dispatchSceneEdit({...ev.patch, autoAccept: true});
    } else if (ev.reason === 'restore') {
      while (localPatchUndoDepth > 0) {
        const r = await dispatchSceneEdit({op: 'undo'});
        if (!r || !r.applied) break;
      }
      const pending = ev.project && Array.isArray(ev.project.pendingPatches) ? ev.project.pendingPatches : [];
      for (const p of pending) {
        if (!p || typeof p !== 'object') continue;
        const r = await dispatchSceneEdit({...p, autoAccept: true});
        if (!r || !r.applied) break;
      }
    }
  } catch {
    // Non-fatal if viewport edit queue is unavailable.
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
          if (read('isEditing', false) || isRestoringVersion) return;
          const nextVer = String(ev.versionId || ev.project.activeVersionId || '');
          const curVer = String(read('activeVersionId', ''));
          const nextUrl = ev.project.glbUrl ? apiUrl(base, ev.project.glbUrl) : '';
          const curUrl = String(read('modelUrl', ''));
          if (nextVer && nextVer === curVer && nextUrl === curUrl) return;
          applyProject(ev.project, base, true);
          if (curUrl && nextUrl === curUrl) {
            void applyGlbOnlyLiveUpdate(ev);
          }
          const label = ev.summary || (nextVer ? 'Updated ' + nextVer : 'Scene reloaded');
          showToast('Live reload · ' + label);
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

function scheduleBridgeContextSync() {
  if (!read('bridgeConnected', false) || !bridgeCapabilities.has('context')) return;
  if (contextSyncTimer) clearTimeout(contextSyncTimer);
  contextSyncTimer = setTimeout(() => {
    contextSyncTimer = null;
    if (!read('bridgeConnected', false) || !bridgeCapabilities.has('context')) return;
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
  write('timeOfDay', tod);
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

function applyProject(project, base, preserveView) {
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
  lastViewerConfig = projViewer;
  if (!preserveView) {
    resetViewState(false);
  }
  loadedDemoId = '';
  loadedDemoSource = '';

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
  if (!preserveView && projCam) {
    applyCameraAttrs(projCam);
  }

  batch(() => {
    write('title', project.title || 'Three-Live Studio');
    write('subtitle', project.subtitle || '');
    write('activeDemoId', '');
    write('entryFile', project.entryFile || '');
    write('modelFile', project.modelFile || '');
    write('modelBytesLabel', formatBytes(project.modelBytes || 0));
    if (typeof project.meshCount === 'number' && project.meshCount > 0) {
      write('meshCount', project.meshCount);
    }
    if (typeof project.triCount === 'number' && project.triCount > 0) {
      write('triCount', project.triCount);
    }
    write('files', files);
    write('refFiles', files.filter((f) => f.kind === 'reference'));
    write('sourceFiles', files.filter((f) => f.kind === 'source'));
    write('exportsList', exportsList);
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
    if (Array.isArray(project.bookmarkNames) && project.bookmarkNames.length > 0) {
      write('hasBookmarks', true);
      write('bookmarkNames', project.bookmarkNames);
    } else if (!preserveView) {
      write('hasBookmarks', false);
      write('bookmarkNames', []);
    }
    if (Array.isArray(project.layerNames) && project.layerNames.length > 0) {
      const hidden = preserveView && Array.isArray(read('hiddenLayerList', []))
        ? read('hiddenLayerList', []).filter((l) => project.layerNames.includes(l))
        : [];
      const solo = preserveView && project.layerNames.includes(String(read('soloLayer', '')))
        ? String(read('soloLayer', ''))
        : '';
      write('layerNames', project.layerNames);
      write('explicitLayersFromBridge', true);
      write('hiddenLayerList', hidden);
      write('hiddenLayersStr', hidden.join(','));
      write('soloLayer', solo);
      write(
        'layerRows',
        project.layerNames.map((n) => ({name: n, hidden: hidden.includes(n), solo: solo === n})),
      );
    } else if (!preserveView) {
      write('explicitLayersFromBridge', false);
      write('layerNames', []);
      write('layerRows', []);
    }
    if (!preserveView) {
      write('defaultCameraOrbit', (projCam && projCam.orbit) || '');
      write('defaultCameraTarget', (projCam && projCam.target) || '');
      write('defaultFieldOfView', (projCam && projCam.fieldOfView) || '');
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
}

async function connectBridge(rawUrl, silent, skipProject) {
  const base = normalizeBaseUrl(rawUrl !== undefined ? rawUrl : read('bridgeUrl', ''));
  write('bridgeUrl', base);
  refreshBridgeSetupUi(undefined, base);
  try {
    const res = await fetch(apiUrl(base, '/health'), {cache: 'no-store'});
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const health = await res.json();
    if (!health || health.ok !== true) throw new Error('Unexpected health response');
    savePref('bridgeUrl', base);
    bridgeCapabilities = new Set(Array.isArray(health.capabilities) ? health.capabilities : []);
    const liveWatch = Boolean(health.watch || bridgeCapabilities.has('live-watch'));
    const preserveDirect = Boolean(silent && String(read('backendMode', 'bridge')) === 'direct');
    batch(() => {
      write('bridgeConnected', true);
      write('bridgeRunner', String(health.runner || 'none'));
      write('bridgeAgent', String(health.agent || ''));
      write('bridgeLiveWatch', liveWatch);
      if (!preserveDirect) write('backendMode', 'bridge');
      write('bridgeError', '');
    });
    if (!preserveDirect) savePref('backendMode', 'bridge');
    updateBackendStatus();
    openProjectEvents(base);
    scheduleBridgeContextSync();
    if (!skipProject) {
      const pRes = await fetch(apiUrl(base, '/project'), {cache: 'no-store'});
      if (pRes.ok) {
        const project = await pRes.json();
        applyProject(project, base, false);
      }
    }
    if (!silent) {
      showToast('Connected to ' + (health.agent || (liveWatch ? 'Studio Live Watch' : 'Studio bridge')));
    }
    return true;
  } catch (err) {
    closeProjectEvents();
    bridgeCapabilities = new Set();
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
  const title = o.title || name.replace(/\.m?js$/i, '');
  const demoId = o.demoId || '';
  const summary = o.summary || 'Initial script';
  const prevInline = String(read('inlineCode', ''));
  cancelSafetyReveal();
  lastViewerConfig = o.viewerConfig || null;
  resetViewState(false);
  applyViewerAttrs(lastViewerConfig, null, false);
  clearCameraAttrs();
  clearSelection();
  // Remove any active GLB `src` BEFORE Aether updates `code` + `scenesrc` in
  // the same batch; otherwise `scenesrc=""` can remove `src` after `code`
  // triggers `executeScript()` and abort the incoming script compilation.
  const preTl = viewportElement();
  if (preTl && preTl.hasAttribute('src')) {
    preTl.removeAttribute('src');
  }
  queuedReplayPatches = [];
  activeBridgePendingPatches = [];
  activeDirectSource = text;
  loadedDemoId = demoId;
  loadedDemoSource = demoId ? text : '';
  resetLocalVersions('code', text, summary);
  batch(() => {
    write('modelUrl', '');
    write('inlineCode', text);
    write('entryFile', name);
    write('modelFile', '');
    write('title', title);
    write('subtitle', o.subtitle || '');
    write('activeDemoId', demoId);
    write('hasModel', true);
    write('isLoadingModel', true);
    write('loadingLabel', 'Loading ' + (o.title || name) + '...');
    write('defaultCameraOrbit', '');
    write('defaultCameraTarget', '');
    write('defaultFieldOfView', '');
    write('pinnedCameraOrbit', '');
    write('pinnedCameraTarget', '');
    write('fieldOfView', '');
    write('minCameraOrbit', '');
    write('maxCameraOrbit', '');
    write('navigation', 'orbit');
    write('activeBookmark', '');
    write('explicitLayersFromBridge', false);
    write('layerNames', []);
    write('layerRows', []);
    write('hiddenLayerList', []);
    write('hiddenLayersStr', '');
    write('soloLayer', '');
    write('hasChecks', false);
    write('checksSummary', '');
    write('checksItems', []);
    write('hasSolar', false);
    write('hasWalkable', false);
    write('hasBookmarks', false);
    write('bookmarkNames', []);
  });
  const tl = document.querySelector('three-live');
  if (tl && prevInline === text && typeof tl.executeScript === 'function') {
    tl.removeAttribute('src');
    tl.setAttribute('allow-client-scripts', '');
    void tl.executeScript(text);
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
        name: String(p.name || p.id),
        description: String(p.description || ''),
        aliases: Array.isArray(p.aliases) ? p.aliases.map(String) : [],
      }));
    write('demoScenes', demoCatalog);
  } catch {
    // Demos are optional when served without a scenes/ directory.
  }
}

async function loadDemoById(id, updateHash) {
  const preset = findDemo(id);
  if (!preset) {
    showToast('Unknown demo "' + String(id || '') + '"');
    return false;
  }
  const gen = ++hashLoadGen;
  if (updateHash && !read('bridgeConnected', false)) {
    try {
      history.replaceState(null, '', '#p=' + encodeURIComponent(preset.id));
    } catch {
      // Ignore.
    }
  }
  try {
    const res = await fetch(sceneAssetUrl(preset.file), {cache: 'no-store'});
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const code = await res.text();
    if (gen !== hashLoadGen) return false;
    openLocalScript(preset.file, code, {
      title: preset.name,
      subtitle: preset.description,
      demoId: preset.id,
      summary: 'Demo: ' + preset.name,
      viewerConfig: DEMO_VIEWER_CONFIG,
    });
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
  const raw = String((window.location && window.location.hash) || '').replace(/^#/, '');
  if (!raw) return;
  const params = new URLSearchParams(raw);
  if (params.has('s')) {
    const gen = ++hashLoadGen;
    try {
      const code = await decodeSceneParam(params.get('s'));
      if (gen !== hashLoadGen) return;
      openLocalScript('shared.js', code, {
        title: 'Shared scene',
        summary: 'Shared link',
        viewerConfig: DEMO_VIEWER_CONFIG,
      });
      showToast('Loaded shared scene');
    } catch (err) {
      if (gen === hashLoadGen) {
        showToast('Could not open link: ' + (err && err.message ? err.message : String(err)));
      }
    }
    return;
  }
  if (params.has('p')) {
    await loadDemoById(params.get('p'), false);
  }
}

async function uploadOrOpenEntries(entries) {
  if (!entries || entries.length === 0) return;
  const connected = Boolean(read('bridgeConnected', false));
  const base = normalizeBaseUrl(read('bridgeUrl', ''));

  if (connected) {
    let lastProject = null;
    for (const entry of entries) {
      const name = String(entry.name || 'file');
      const isJs = name.toLowerCase().endsWith('.js');
      const isGlb = name.toLowerCase().endsWith('.glb');
      const blob = entry.file ? entry.file : await (await fetch(entry.uri)).blob();
      showToast('Uploading ' + name + '...');
      const url = apiUrl(base, '/project/files' + (isJs ? '?rebuild=1' : ''));
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-File-Name': name,
          'X-File-Kind': isGlb ? 'model' : isJs ? 'source' : 'reference',
        },
        body: blob,
      });
      if (!res.ok) {
        let msg = 'HTTP ' + res.status;
        try {
          const j = await res.json();
          if (j && j.error) msg = j.error;
        } catch {
          // Ignore.
        }
        showToast('Upload failed: ' + msg);
        return;
      }
      const data = await res.json();
      if (data && data.project) lastProject = data.project;
    }
    if (lastProject) {
      applyProject(lastProject, base, false);
      showToast('Uploaded ' + entries.map((e) => e.name).join(', '));
    }
    return;
  }

  // Offline local open
  for (const entry of entries) {
    const name = String(entry.name || 'file');
    const lower = name.toLowerCase();
    const uri = entry.file ? URL.createObjectURL(entry.file) : entry.uri;
    if (lower.endsWith('.glb') || lower.endsWith('.gltf')) {
      cancelSafetyReveal();
      lastViewerConfig = null;
      resetViewState(false);
      applyViewerAttrs(null, null, false);
      clearCameraAttrs();
      clearSelection();
      activeDirectSource = '';
      loadedDemoId = '';
      loadedDemoSource = '';
      queuedReplayPatches = [];
      activeBridgePendingPatches = [];
      resetLocalVersions('patch', null, 'Initial model');
      batch(() => {
        write('inlineCode', '');
        write('modelUrl', uri);
        write('modelFile', name);
        write('title', name.replace(/\.(glb|gltf)$/i, ''));
        write('activeDemoId', '');
        write('hasModel', true);
        write('isLoadingModel', true);
        write('loadingLabel', 'Loading ' + name + '...');
        write('defaultCameraOrbit', '');
        write('defaultCameraTarget', '');
        write('defaultFieldOfView', '');
        write('pinnedCameraOrbit', '');
        write('pinnedCameraTarget', '');
        write('fieldOfView', '');
        write('minCameraOrbit', '');
        write('maxCameraOrbit', '');
        write('explicitLayersFromBridge', false);
        write('layerNames', []);
        write('layerRows', []);
        write('hiddenLayerList', []);
        write('hiddenLayersStr', '');
        write('soloLayer', '');
        write('hasSolar', false);
        write('hasWalkable', false);
        write('hasBookmarks', false);
        write('bookmarkNames', []);
      });
      showToast('Opened ' + name + ' locally');
    } else if (lower.endsWith('.js')) {
      const text = entry.file ? await entry.file.text() : await (await fetch(uri)).text();
      openLocalScript(name, text, {summary: 'Initial script'});
      showToast('Loaded ' + name + ' in local sandbox');
    } else if (/\.(png|jpe?g|webp|gif)$/i.test(lower)) {
      const dataUrl = entry.file
        ? await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result || ''));
            reader.onerror = () => reject(new Error('Failed to read image'));
            reader.readAsDataURL(entry.file);
          })
        : uri;
      pendingImage = {name, dataUrl};
      batch(() => {
        write('directPendingImage', name);
        write('drawerOpen', true);
        write('activeTab', 'edit');
      });
      if (String(read('backendMode', 'bridge')) === 'direct') {
        showToast('Attached ' + name + ' — describe the 3D scene and press Send');
      } else {
        showToast('Attached ' + name + ' (switch AI Backend to Direct API or connect a bridge)');
      }
    } else {
      showToast('Connect a local bridge to use reference files like ' + name);
    }
  }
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
    let payloadStr;
    try {
      const parsed = typeof ev.payload === 'string' ? JSON.parse(ev.payload) : {...ev.payload};
      if (parsed && typeof parsed === 'object' && parsed.autoAccept === undefined) {
        parsed.autoAccept = true;
      }
      payloadStr = JSON.stringify(parsed);
    } catch {
      payloadStr = typeof ev.payload === 'string' ? ev.payload : JSON.stringify(ev.payload);
    }
    const rev = Number(read('editRevision', 0)) + 1;
    batch(() => {
      write('editPayload', payloadStr);
      write('editRevision', rev);
    });
  } else if (ev.type === 'ready') {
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
    if (ev.project) {
      applyProject(ev.project, base, true);
    }
    if (activeUnsub) {
      activeUnsub();
      activeUnsub = null;
    }
    showToast(ev.message || 'Scene updated');
  } else if (ev.type === 'error') {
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
  const connected = Boolean(read('bridgeConnected', false));
  const entry = String(read('entryFile', '')).trim();
  if (connected && entry) {
    const base = normalizeBaseUrl(read('bridgeUrl', ''));
    const url = apiUrl(base, '/files/' + entry.split('/').map(encodeURIComponent).join('/'));
    const res = await fetch(url, {cache: 'no-store'});
    if (res.ok) return await res.text();
  }
  return '';
}

async function runDirectEdit(prompt, selections, speedMode) {
  const cfg = getDirectConfig();
  if (!isDirectConfigured(cfg)) {
    write('backendModalOpen', true);
    showToast('Configure your Direct API provider, endpoint, and key first.');
    return;
  }
  const tl = document.querySelector('three-live');
  const bundle = window.ThreeLiveBundle;
  if (!tl || !bundle) {
    showToast('3D viewer is still initializing.');
    return;
  }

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
    onStatus: (msg) => {
      if (msg) {
        const logs = Array.isArray(read('editLogs', [])) ? read('editLogs', []).slice() : [];
        logs.push(String(msg));
        if (logs.length > 10) logs.splice(0, logs.length - 10);
        write('editLogs', logs);
      }
    },
  });

  try {
    if (pendingImage && typeof bundle.compileFromImage === 'function') {
      setEditStep('Generating 3D scene from ' + pendingImage.name + '...', 'running');
      if (typeof tl.setAttribute === 'function') tl.setAttribute('allow-client-scripts', '');
      const result = await bundle.compileFromImage(tl, pendingImage.dataUrl, {
        provider,
        prompt,
      });
      if (!result || !result.applied) {
        throw new Error((result && result.error) || 'Image-to-3D generation failed');
      }
      const imgName = pendingImage.name;
      pendingImage = null;
      activeDirectSource = result.code;
      resetLocalVersions('code', result.code, 'From ' + imgName);
      batch(() => {
        write('directPendingImage', '');
        write('title', imgName.replace(/\.[^.]+$/, ''));
        write('modelFile', imgName.replace(/\.[^.]+$/, '') + '.js');
        write('hasModel', true);
        write('isEditing', false);
        write('promptText', '');
      });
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
          if (read('bridgeConnected', false)) {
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
    if (read('bridgeConnected', false)) {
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
      read('bridgeConnected', false) && !syncedToBridge
        ? 'Scene updated locally (bridge rebuild unavailable)'
        : 'Scene updated via ' + cfg.label,
    );
  } catch (err) {
    setEditStep('Failed', 'error');
    batch(() => {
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
      batch(() => {
        write('bridgeUrl', initialBridgeUrl);
        write('backendMode', savedMode);
        write('bridgeSetupRunner', savedSetupRunner);
        write('directProvider', loadPref('directProvider', 'gemini'));
        write('directEndpoint', loadPref('directEndpoint', ''));
        write('directModel', loadPref('directModel', 'gemini-2.5-flash'));
        write('directApiKey', loadPref('directApiKey', ''));
        write('editSpeedMode', loadPref('editSpeedMode', 'auto'));
        write('arAvailable', isMobileUa);
        write('solarDate', localIsoDate());
        write('solarTz', localTzOffsetHours());
        write('timeOfDayLabel', formatHour(read('timeOfDay', DEFAULT_TIME_OF_DAY)));
      });
      refreshBridgeSetupUi(savedSetupRunner, initialBridgeUrl);
      const enableArIfSupported = () => {
        const tl = document.querySelector('three-live');
        if (tl) tl.setAttribute('ar', '');
      };
      if (isMobileUa) {
        enableArIfSupported();
      } else if (navigator.xr && typeof navigator.xr.isSessionSupported === 'function') {
        navigator.xr.isSessionSupported('immersive-ar').then((ok) => {
          if (ok) {
            write('arAvailable', true);
            enableArIfSupported();
          }
        }).catch(() => {});
      }
      updateBackendStatus();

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
        if (list.length > 0) {
          void uploadOrOpenEntries(list.map((file) => ({name: file.name, file})));
        }
      });

      window.addEventListener(
        'pointerdown',
        (e) => {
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
        const tag = e.target && e.target.tagName ? String(e.target.tagName).toLowerCase() : '';
        const typing = tag === 'input' || tag === 'textarea' || tag === 'select' || Boolean(e.target && e.target.isContentEditable);
        if ((e.metaKey || e.ctrlKey) && e.key && e.key.toLowerCase() === 'k') {
          e.preventDefault();
          const next = !read('drawerOpen', false);
          write('drawerOpen', next);
          if (!next) clearSelection();
          return;
        }
        if (!typing && !e.metaKey && !e.ctrlKey && !e.altKey && (e.key === 'e' || e.key === 'E')) {
          e.preventDefault();
          const next = !read('drawerOpen', false);
          write('drawerOpen', next);
          if (!next) clearSelection();
          return;
        }
        if (e.key === 'Escape') {
          if (read('backendModalOpen', false)) write('backendModalOpen', false);
          else if (read('sunOpen', false)) write('sunOpen', false);
          else if (read('layersOpen', false)) write('layersOpen', false);
          else if (clearSelection()) return;
          else if (read('navigation', 'orbit') !== 'orbit') {
            batch(() => {
              write('navigation', 'orbit');
              write('fieldOfView', String(read('defaultFieldOfView', '')));
            });
          }
          else if (read('drawerOpen', false)) write('drawerOpen', false);
        }
      });

      const initialHashScene = hasSceneHash();
      // On hosted HTTPS origins (e.g. GitHub Pages) with no previously saved bridgeUrl,
      // don't auto-probe loopback on first load (avoids unsolicited Local Network Access prompts).
      if (savedMode !== 'offline' && (!crossOriginHost || Boolean(savedUrl))) {
        void connectBridge(savedUrl, true, initialHashScene);
      }
      void loadDemoManifest().then(() => {
        if (hasSceneHash()) void openFromHash();
      });
      window.addEventListener('hashchange', () => {
        void openFromHash();
      });
      // Re-apply viewer config & disable autoplay as soon as <three-live> materializes.
      const attachViewport = (tl) => {
        if (!tl || tl.__studioAttached) return;
        tl.__studioAttached = true;
        applyViewerAttrs(lastViewerConfig, tl, false);
        const defOrbit = String(read('pinnedCameraOrbit', '') || read('defaultCameraOrbit', ''));
        const defTarget = String(read('pinnedCameraTarget', '') || read('defaultCameraTarget', ''));
        const defFov = String(read('fieldOfView', '') || read('defaultFieldOfView', ''));
        if (defOrbit || defTarget || defFov) {
          applyCameraAttrs({orbit: defOrbit, target: defTarget, fieldOfView: defFov}, tl);
        }
        const finishLoad = () => {
          cancelSafetyReveal();
          const gen = safetyRevealGen;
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
      savePref('directApiKey', read('directApiKey', ''));
      write('backendMode', 'direct');
      savePref('backendMode', 'direct');
      updateBackendStatus();
      showToast('Saved Direct API settings locally');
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
          showToast('Patch error: ' + receipt.error);
        }
      }
    },
  },

  'studio.pickFiles': {
    run: async ({args}) => {
      const mode = String((args && args.mode) || 'all');
      const mimeTypes =
        mode === 'model'
          ? ['.glb', '.gltf', 'model/gltf-binary']
          : mode === 'source'
            ? ['.js', '.mjs', 'application/javascript', 'text/javascript']
            : mode === 'reference'
              ? ['.pdf', 'application/pdf', 'image/*']
              : ['.glb', '.gltf', '.js', '.pdf', 'image/*', 'model/gltf-binary', 'application/pdf'];
      const picker = aether() && aether().device && aether().device.showFilePicker;
      if (typeof picker !== 'function') {
        showToast('File picker unavailable');
        return;
      }
      try {
        const res = await picker({mimeTypes, multiple: mode !== 'model'});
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
      const mode = String(read('backendMode', 'bridge'));
      const selections = Array.isArray(read('selections', [])) ? read('selections', []) : [];
      const speedMode = String(read('editSpeedMode', 'auto'));
      if (mode === 'direct') {
        await runDirectEdit(prompt, selections, speedMode);
        return;
      }
      if (mode !== 'bridge' || !connected) {
        write('backendModalOpen', true);
        showToast('Connect a bridge, configure Direct API, or use Copy Prompt.');
        return;
      }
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
        mode: speedMode === 'fast' ? 'patch' : speedMode,
      };

      if (activeUnsub) {
        activeUnsub();
        activeUnsub = null;
      }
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
    },
  },

  'studio.restoreVersion': {
    run: async ({args}) => {
      const versionId = String((args && args.versionId) || '');
      write('historyOpen', false);
      if (!versionId) return;
      if (!read('bridgeConnected', false)) {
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
                if (!r || !r.applied) break;
              }
            } else {
              while (localPatchUndoDepth > 0) {
                const r = await dispatchSceneEdit({op: 'undo'});
                if (!r || !r.applied) break;
              }
              for (const p of targetPending) {
                const r = await dispatchSceneEdit({...p, autoAccept: true});
                if (!r || !r.applied) break;
              }
            }
          }
          applyProject(data.project, base, true);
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
      if (!read('bridgeConnected', false) && localPatchUndoDepth > 0) {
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
      applyViewerAttrs(lastViewerConfig, null, true);
      const ev = args || {};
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
      const existingHidden = new Set(Array.isArray(read('hiddenLayerList', [])) ? read('hiddenLayerList', []) : []);
      const existingSolo = String(read('soloLayer', ''));
      const layerSet = new Set(effectiveLayers);
      const nextHidden = Array.from(existingHidden).filter((l) => layerSet.has(l));
      const nextSolo = layerSet.has(existingSolo) ? existingSolo : '';
      const layerRows = effectiveLayers.map((name) => ({
        name,
        hidden: nextHidden.includes(name),
        solo: nextSolo === name,
      }));
      batch(() => {
        write('meshCount', Number(ev.meshCount) || Number(read('meshCount', 0)));
        write('triCount', Number(ev.triCount) || Number(read('triCount', 0)));
        write('hasWalkable', Boolean(ev.hasWalkable));
        write('hasBookmarks', Boolean(ev.hasBookmarks) || (Array.isArray(bookmarks) && bookmarks.length > 0));
        write('bookmarkNames', Array.isArray(bookmarks) && bookmarks.length > 0 ? bookmarks : (read('bookmarkNames', [])));
        write('layerNames', effectiveLayers);
        write('layerRows', layerRows);
        write('hiddenLayerList', nextHidden);
        write('hiddenLayersStr', nextHidden.join(','));
        write('soloLayer', nextSolo);
        if (Boolean(ev.hasSolar) && solar) {
          applySolarMeta(solar, hadSolar);
        } else {
          write('hasSolar', false);
        }
      });
      if (queuedReplayPatches.length > 0 && !isReplayingPatches) {
        const batchPatches = queuedReplayPatches.splice(0, queuedReplayPatches.length);
        isReplayingPatches = true;
        (async () => {
          try {
            for (const p of batchPatches) {
              const r = await dispatchSceneEdit({...p, autoAccept: true});
              if (!r || !r.applied) break;
            }
          } catch {
            // Keep loaded base scene if replay fails.
          } finally {
            isReplayingPatches = false;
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
      if (!read('drawerOpen', false) || String(read('activeTab', 'edit')) !== 'edit') {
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
      const nodeIndex = Number.isInteger(args && args.nodeIndex) ? args.nodeIndex : -1;
      const entry = {
        mesh,
        nodeIndex,
        hitX,
        hitY,
        hitZ,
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
      const hidden = new Set(Array.isArray(read('hiddenLayerList', [])) ? read('hiddenLayerList', []) : []);
      if (hidden.has(name)) hidden.delete(name);
      else hidden.add(name);
      const nextHidden = Array.from(hidden);
      const solo = String(read('soloLayer', ''));
      batch(() => {
        write('hiddenLayerList', nextHidden);
        write('hiddenLayersStr', nextHidden.join(','));
        write(
          'layerRows',
          layers.map((n) => ({name: n, hidden: nextHidden.includes(n), solo: solo === n})),
        );
      });
    },
  },

  'studio.soloLayer': {
    run: ({args}) => {
      const name = String((args && args.name) || '');
      const layers = Array.isArray(read('layerNames', [])) ? read('layerNames', []) : [];
      const hidden = Array.isArray(read('hiddenLayerList', [])) ? read('hiddenLayerList', []) : [];
      const cur = String(read('soloLayer', ''));
      const nextSolo = cur === name ? '' : name;
      batch(() => {
        write('soloLayer', nextSolo);
        write(
          'layerRows',
          layers.map((n) => ({name: n, hidden: hidden.includes(n), solo: nextSolo === n})),
        );
      });
    },
  },

  'studio.showAllLayers': {
    run: () => {
      const layers = Array.isArray(read('layerNames', [])) ? read('layerNames', []) : [];
      batch(() => {
        write('hiddenLayerList', []);
        write('hiddenLayersStr', '');
        write('soloLayer', '');
        write(
          'layerRows',
          layers.map((n) => ({name: n, hidden: false, solo: false})),
        );
      });
    },
  },

  'studio.setTimeOfDay': {
    run: ({args}) => {
      const raw = Number(args && args.hour);
      if (!Number.isFinite(raw)) return;
      const h = Math.max(0, Math.min(24, raw));
      batch(() => {
        write('timeOfDay', h);
        write('timeOfDayLabel', formatHour(h));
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
          write('viewExposure', clamped);
          write('viewExposureLabel', clamped.toFixed(2));
        });
        if (tl) setAttrIfChanged(tl, 'exposure', clamped);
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
            write('sectionPlane', 'none');
          });
        } else {
          const offset = 0.5;
          const resolved = computeSectionPlaneValue(axis, offset);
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
        const resolved = computeSectionPlaneValue(axis, clamped);
        batch(() => {
          write('sectionOffset', clamped);
          write('sectionOffsetLabel', resolved.label);
          write('sectionPlane', resolved.spec);
        });
      } else if (key === 'spatialMeasure') {
        const mode = String(raw || 'none').trim().toLowerCase();
        if (mode !== 'none' && mode !== 'bounds' && mode !== 'tape') return;
        write('spatialMeasure', mode);
        if (mode === 'tape') {
          showToast('Tape measure: click two points on the model (Esc to clear)');
        }
      }
    },
  },

  'studio.resetView': {
    run: () => {
      resetViewState(true);
      resetCameraToDefault();
    },
  },

  'studio.exportModel': {
    run: async ({args}) => {
      const format = String((args && args.format) || 'glb').trim().toLowerCase();
      if (!read('hasModel', false)) {
        showToast('Open a model before exporting');
        return;
      }
      const tl = document.querySelector('three-live');
      if (!tl) {
        showToast('3D viewer is still initializing');
        return;
      }
      const slug = slugifyFilename(read('title', '') || read('modelFile', '') || read('entryFile', ''), 'scene');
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
      const origin = window.location && window.location.origin;
      const shareBase =
        origin && origin !== 'null'
          ? origin + window.location.pathname
          : PUBLIC_STUDIO_URL;
      const activeDemo = String(read('activeDemoId', ''));
      if (
        loadedDemoId &&
        activeDemo === loadedDemoId &&
        activeDirectSource === loadedDemoSource &&
        localPatchUndoDepth === 0
      ) {
        const url = shareBase + '#p=' + encodeURIComponent(loadedDemoId);
        try {
          await writeClipboardText(url);
          showToast('Copied demo link');
        } catch {
          showToast('Could not write link to clipboard');
        }
        return;
      }
      const code = activeDirectSource || String(read('inlineCode', ''));
      if (!code.trim()) {
        showToast('Share link works for .js scenes and demos (export .glb to share binary models)');
        return;
      }
      try {
        const encoded = await encodeSceneParam(code);
        const url = shareBase + '#s=' + encoded;
        await writeClipboardText(url);
        showToast(
          localPatchUndoDepth > 0
            ? 'Copied share link (fast patches are not included)'
            : 'Copied share link',
        );
      } catch (err) {
        showToast('Share link failed: ' + (err && err.message ? err.message : String(err)));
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
} satisfies HostFunctions;
