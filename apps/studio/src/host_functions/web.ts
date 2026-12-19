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
let initialized = false;
let activeUnsub = null;
let toastTimer = null;
let dragDepth = 0;
let lastViewerConfig = null;
let lastPointerMods = {shift: false, ctrl: false, meta: false, at: 0};
let lastPointerDown = null;
let lastMeshClickAt = 0;

const VIEWER_ATTR_MAP = {
  renderer: 'renderer',
  shadowMaps: 'shadow-maps',
  shadowIntensity: 'shadow-intensity',
  shadowSoftness: 'shadow-softness',
  shadowMapSize: 'shadow-map-size',
  ambientOcclusion: 'ambient-occlusion',
  ambientOcclusionIntensity: 'ambient-occlusion-intensity',
  ambientOcclusionRadius: 'ambient-occlusion-radius',
  ambientOcclusionQuality: 'ambient-occlusion-quality',
  toneMapping: 'tone-mapping',
  bloom: 'bloom',
  bloomThreshold: 'bloom-threshold',
  bloomRadius: 'bloom-radius',
  daylightLamps: 'daylight-lamps',
  sky: 'sky',
  skyClouds: 'sky-clouds',
  iblNeutrality: 'ibl-neutrality',
  fog: 'fog',
  mood: 'mood',
  exposure: 'exposure',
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

function applyViewerAttrs(viewer, el, includeHeavy) {
  const target = el || viewportElement();
  if (!target) return;
  const wantAutoplay = Boolean(viewer && viewer.autoplay === true);
  if (wantAutoplay) {
    target.setAttribute('autoplay', '');
  } else {
    target.removeAttribute('autoplay');
    if (typeof target.pause === 'function') {
      try {
        target.pause();
      } catch {
        // Ignore if viewer not ready.
      }
    }
  }
  if (!viewer || typeof viewer !== 'object') return;
  for (const [key, attr] of Object.entries(VIEWER_ATTR_MAP)) {
    if (!includeHeavy && DEFERRED_QUALITY_KEYS.has(key)) continue;
    const val = viewer[key];
    if (val === undefined || val === null || val === '') continue;
    if (typeof val === 'boolean') {
      if (val) target.setAttribute(attr, 'true');
      else target.removeAttribute(attr);
    } else {
      target.setAttribute(attr, String(val));
    }
  }
  if (viewer.solar && typeof viewer.solar === 'object') {
    const s = viewer.solar;
    if (typeof s.latitude === 'number') target.setAttribute('solar-latitude', String(s.latitude));
    if (typeof s.longitude === 'number') target.setAttribute('solar-longitude', String(s.longitude));
    if (typeof s.tzOffsetHours === 'number') target.setAttribute('solar-tz', String(s.tzOffsetHours));
    if (typeof s.northYawDeg === 'number') target.setAttribute('north-yaw', String(s.northYawDeg));
  }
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

function clearSelection() {
  const prev = read('selections', []);
  const hadSel = Array.isArray(prev) && prev.length > 0;
  const hadMesh = Boolean(read('selectedMesh', ''));
  if (!hadSel && !hadMesh) return false;
  batch(() => {
    write('selections', []);
    write('selectedMesh', '');
  });
  const tl = document.querySelector('three-live');
  if (tl) {
    tl.removeAttribute('selected-mesh');
    if (tl.viewer && typeof tl.viewer.setSelectedMesh === 'function') {
      try {
        tl.viewer.setSelectedMesh('');
      } catch {
        // Ignore.
      }
    }
  }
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

function updateBackendStatus() {
  const mode = String(read('backendMode', 'bridge'));
  const connected = Boolean(read('bridgeConnected', false));
  const agent = String(read('bridgeAgent', ''));
  const url = normalizeBaseUrl(read('bridgeUrl', ''));
  if (mode === 'direct') {
    const hasKey = Boolean(String(read('directApiKey', '')).trim());
    write('backendDotColor', hasKey ? '#38bdf8' : '#94a3b8');
    write('backendStatusLabel', hasKey ? 'Direct API' : 'Direct API (key needed)');
  } else if (mode === 'offline') {
    write('backendDotColor', '#94a3b8');
    write('backendStatusLabel', 'Offline');
  } else if (connected) {
    const isRemote = Boolean(url && !/^http:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/i.test(url));
    write('backendDotColor', agent ? '#22c55e' : '#f59e0b');
    write(
      'backendStatusLabel',
      agent ? (isRemote ? 'Remote · ' + agent : 'Local · ' + agent) : 'Bridge (no agent)',
    );
  } else {
    write('backendDotColor', '#94a3b8');
    write('backendStatusLabel', 'Offline');
  }
}

function applySolarMeta(solar, preserveUserTime) {
  if (!solar || typeof solar !== 'object' || typeof solar.latitude !== 'number') {
    return;
  }
  const lat = solar.latitude;
  const lon = typeof solar.longitude === 'number' ? solar.longitude : 0;
  const tz = typeof solar.tzOffsetHours === 'number' ? solar.tzOffsetHours : (typeof solar.tz === 'number' ? solar.tz : 0);
  const north = typeof solar.northYawDeg === 'number' ? solar.northYawDeg : (typeof solar.northYaw === 'number' ? solar.northYaw : 0);
  const dateStr = preserveUserTime ? String(read('solarDate', solar.date || '2026-06-21')) : String(solar.date || '2026-06-21');
  const tod = preserveUserTime
    ? Number(read('timeOfDay', typeof solar.timeOfDay === 'number' ? solar.timeOfDay : 10.5))
    : (typeof solar.timeOfDay === 'number' ? solar.timeOfDay : 10.5);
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
  const versions = (Array.isArray(project.versions) ? project.versions : []).map((v) => ({
    id: v.id,
    label: v.label || v.id,
    summary: v.summary || '',
    glbUrl: v.glbUrl ? apiUrl(base, v.glbUrl) : '',
    active: Boolean(v.active),
  }));
  const resolvedGlb = project.glbUrl ? apiUrl(base, project.glbUrl) : '';
  const prevModelUrl = String(read('modelUrl', ''));
  const projCam = project.camera && typeof project.camera === 'object' ? project.camera : null;
  const projViewer = project.viewer && typeof project.viewer === 'object' ? project.viewer : null;
  lastViewerConfig = projViewer;

  // Apply base viewer & initial camera attributes before updating modelUrl so
  // <three-live> frames on the very first load; defer heavy shadow/AO/bloom
  // passes until `load` finishes so procedural texture hydration doesn't re-run
  // full shadow/post-processing frames on every micro-batch.
  applyViewerAttrs(projViewer, null, false);
  if (!preserveView && projCam) {
    applyCameraAttrs(projCam);
  }

  batch(() => {
    write('title', project.title || 'Three-Live Studio');
    write('subtitle', project.subtitle || '');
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
    write('versions', versions);
    write('activeVersionId', project.activeVersionId || '');
    const activeIdx = versions.findIndex((v) => v.active);
    write('canUndo', activeIdx > 0);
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
        write('isLoadingModel', true);
        write('loadingLabel', (preserveView ? 'Updating ' : 'Loading ') + (project.title || 'model') + '...');
      }
      write('inlineCode', '');
      write('modelUrl', resolvedGlb);
      write('hasModel', true);
    } else if (!read('inlineCode', '')) {
      write('isLoadingModel', false);
      write('hasModel', false);
    }
  });
}

async function connectBridge(rawUrl, silent) {
  const base = normalizeBaseUrl(rawUrl !== undefined ? rawUrl : read('bridgeUrl', ''));
  write('bridgeUrl', base);
  savePref('bridgeUrl', base);
  try {
    const res = await fetch(apiUrl(base, '/health'), {cache: 'no-store'});
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const health = await res.json();
    if (!health || health.ok !== true) throw new Error('Unexpected health response');
    batch(() => {
      write('bridgeConnected', true);
      write('bridgeRunner', String(health.runner || 'none'));
      write('bridgeAgent', String(health.agent || ''));
      write('backendMode', 'bridge');
      write('bridgeError', '');
    });
    savePref('backendMode', 'bridge');
    updateBackendStatus();
    const pRes = await fetch(apiUrl(base, '/project'), {cache: 'no-store'});
    if (pRes.ok) {
      const project = await pRes.json();
      applyProject(project, base, false);
    }
    if (!silent) showToast('Connected to ' + (health.agent || 'Studio bridge'));
    return true;
  } catch (err) {
    batch(() => {
      write('bridgeConnected', false);
      write('bridgeRunner', 'none');
      write('bridgeAgent', '');
      if (!silent) {
        write('bridgeError', 'Could not reach bridge: ' + (err && err.message ? err.message : String(err)));
      }
    });
    updateBackendStatus();
    return false;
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
      lastViewerConfig = null;
      applyViewerAttrs(null);
      clearSelection();
      batch(() => {
        write('inlineCode', '');
        write('modelUrl', uri);
        write('modelFile', name);
        write('title', name.replace(/\.(glb|gltf)$/i, ''));
        write('hasModel', true);
        write('isLoadingModel', true);
        write('loadingLabel', 'Loading ' + name + '...');
        write('defaultCameraOrbit', '');
        write('defaultCameraTarget', '');
        write('defaultFieldOfView', '');
        write('pinnedCameraOrbit', '');
        write('pinnedCameraTarget', '');
        write('fieldOfView', '');
        write('layerNames', []);
        write('hiddenLayerList', []);
        write('soloLayer', '');
        write('hasSolar', false);
        write('hasWalkable', false);
        write('hasBookmarks', false);
        write('bookmarkNames', []);
      });
      showToast('Opened ' + name + ' locally');
    } else if (lower.endsWith('.js')) {
      const text = entry.file ? await entry.file.text() : await (await fetch(uri)).text();
      batch(() => {
        write('modelUrl', '');
        write('inlineCode', text);
        write('entryFile', name);
        write('title', name.replace(/\.js$/i, ''));
        write('hasModel', true);
        write('isLoadingModel', true);
        write('loadingLabel', 'Loading ' + name + '...');
        write('defaultCameraOrbit', '');
        write('defaultCameraTarget', '');
        write('defaultFieldOfView', '');
        write('pinnedCameraOrbit', '');
        write('pinnedCameraTarget', '');
        write('fieldOfView', '');
        write('layerNames', []);
        write('hiddenLayerList', []);
        write('soloLayer', '');
        write('hasSolar', false);
        write('hasWalkable', false);
        write('hasBookmarks', false);
        write('bookmarkNames', []);
      });
      showToast('Loaded ' + name + ' in local sandbox');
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
    const rev = Number(read('editRevision', 0)) + 1;
    batch(() => {
      write('editPayload', typeof ev.payload === 'string' ? ev.payload : JSON.stringify(ev.payload));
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

export default {
  'studio.init': {
    run: () => {
      if (initialized) return;
      initialized = true;

      const savedUrl = loadPref('bridgeUrl', '');
      const savedMode = loadPref('backendMode', 'bridge');
      const isMobileUa = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || '');
      batch(() => {
        write('bridgeUrl', savedUrl);
        write('backendMode', savedMode);
        write('directProvider', loadPref('directProvider', 'gemini'));
        write('directEndpoint', loadPref('directEndpoint', ''));
        write('directModel', loadPref('directModel', 'gemini-2.5-flash'));
        write('directApiKey', loadPref('directApiKey', ''));
        write('arAvailable', isMobileUa);
        write('timeOfDayLabel', formatHour(read('timeOfDay', 10.5)));
      });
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
          write('drawerOpen', !read('drawerOpen', false));
          return;
        }
        if (!typing && !e.metaKey && !e.ctrlKey && !e.altKey && (e.key === 'e' || e.key === 'E')) {
          e.preventDefault();
          write('drawerOpen', !read('drawerOpen', false));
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

      if (savedMode !== 'offline') {
        void connectBridge(savedUrl, true);
      }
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
        let safetyTimer = null;
        const finishLoad = () => {
          if (safetyTimer) {
            clearTimeout(safetyTimer);
            safetyTimer = null;
          }
          applyViewerAttrs(lastViewerConfig, tl, true);
          if (!(lastViewerConfig && lastViewerConfig.autoplay === true) && typeof tl.pause === 'function') {
            try {
              tl.pause();
            } catch {
              // Ignore.
            }
          }
          // Wait one animation frame so deferred shadows/AO/bloom render behind
          // the loading curtain before revealing the viewport.
          if (typeof requestAnimationFrame === 'function') {
            requestAnimationFrame(() => requestAnimationFrame(() => write('isLoadingModel', false)));
          } else {
            write('isLoadingModel', false);
          }
        };
        if (tl.isModelLoaded) {
          finishLoad();
        }
        tl.addEventListener('progress', (ev) => {
          if (!read('isLoadingModel', false)) return;
          const p = ev && ev.detail && typeof ev.detail.totalProgress === 'number' ? ev.detail.totalProgress : -1;
          if (p >= 0.94) {
            write('loadingLabel', 'Hydrating textures...');
            if (!safetyTimer) {
              safetyTimer = setTimeout(() => {
                safetyTimer = null;
                if (read('isLoadingModel', false) && typeof tl.getLoadedModel === 'function' && tl.getLoadedModel()) {
                  write('isLoadingModel', false);
                }
              }, 12000);
            }
          } else if (p > 0) {
            write('loadingLabel', 'Loading ' + String(read('title', 'model')) + '... ' + Math.round(p * 100) + '%');
          }
        });
        tl.addEventListener('load', finishLoad);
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

  'studio.setBackendMode': {
    run: ({args}) => {
      const mode = String((args && args.mode) || 'bridge');
      write('backendMode', mode);
      savePref('backendMode', mode);
      updateBackendStatus();
    },
  },

  'studio.saveDirectSettings': {
    run: () => {
      savePref('directProvider', read('directProvider', 'gemini'));
      savePref('directEndpoint', read('directEndpoint', ''));
      savePref('directModel', read('directModel', 'gemini-2.5-flash'));
      savePref('directApiKey', read('directApiKey', ''));
      updateBackendStatus();
      showToast('Saved Direct API settings locally');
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
      if (mode !== 'bridge' || !connected) {
        write('backendModalOpen', true);
        showToast('Connect a local bridge to run edits, or use Copy Prompt.');
        return;
      }
      const base = normalizeBaseUrl(read('bridgeUrl', ''));
      const selections = Array.isArray(read('selections', [])) ? read('selections', []) : [];
      const first = selections[0] || null;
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
          orbit: captureLiveCamera().orbit || String(read('lastCameraOrbit', '')),
          target: captureLiveCamera().target || '',
          navigation: String(read('navigation', 'orbit')),
          bookmark: String(read('activeBookmark', '')),
        },
        mode: 'auto',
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
      if (!versionId) return;
      const base = normalizeBaseUrl(read('bridgeUrl', ''));
      try {
        const res = await fetch(apiUrl(base, '/versions/' + encodeURIComponent(versionId) + '/restore'), {
          method: 'POST',
        });
        const data = await res.json();
        if (!res.ok) throw new Error((data && data.error) || 'HTTP ' + res.status);
        if (data && data.project) applyProject(data.project, base, true);
        showToast('Restored ' + versionId);
      } catch (err) {
        showToast('Restore failed: ' + (err && err.message ? err.message : String(err)));
      }
    },
  },

  'studio.undoVersion': {
    run: () => {
      const versions = Array.isArray(read('versions', [])) ? read('versions', []) : [];
      const idx = versions.findIndex((v) => v.active);
      if (idx > 0 && versions[idx - 1]) {
        const fn = aether() && aether().host;
        if (typeof fn === 'function') {
          fn('studio.restoreVersion', {versionId: versions[idx - 1].id});
        }
      }
    },
  },

  'studio.copyPrompt': {
    run: async () => {
      const text = buildCopyPromptText();
      if (!text) return;
      try {
        if (aether() && aether().clipboard && typeof aether().clipboard.writeText === 'function') {
          await aether().clipboard.writeText(text);
        } else if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          await navigator.clipboard.writeText(text);
        }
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
    },
  },

  'studio.onMeshClick': {
    run: ({args}) => {
      const now = performance.now();
      lastMeshClickAt = now;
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
      const activeMesh = next.length ? next[next.length - 1].mesh : '';
      batch(() => {
        write('selections', next);
        write('selectedMesh', activeMesh);
      });
      if (!activeMesh) {
        const tl = document.querySelector('three-live');
        if (tl) tl.removeAttribute('selected-mesh');
      }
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
      const activeMesh = next.length ? next[next.length - 1].mesh : '';
      batch(() => {
        write('selections', next);
        write('selectedMesh', activeMesh);
      });
      if (!activeMesh) {
        const tl = document.querySelector('three-live');
        if (tl) tl.removeAttribute('selected-mesh');
      }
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
      const tz = Number(read('solarTz', -7));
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
      if (defOrbit || defTarget || defFov) {
        applyCameraAttrs({orbit: defOrbit, target: defTarget, fieldOfView: defFov});
      }
    },
  },
} satisfies HostFunctions;
