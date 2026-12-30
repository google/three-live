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
 * Shared deterministic helpers for Three-Live Studio's Photo Preview Dialog
 * and AI Photoreal Render workflow:
 * - Grounded 3D scene prompt builder (geometry lock, camera lens, solar
 *   azimuth/elevation, deduplicated visible scene/material cues)
 * - User tweak appending (`USER TWEAKS:`)
 * - 3-state AI image-generation capability resolution (ready / text-only / offline)
 * - Descriptive PNG export filename formatting
 */

export const DEFAULT_IMAGE_MODELS = Object.freeze({
  gemini: 'gemini-2.5-flash-image',
  openai: 'gpt-image-1',
});

export const PHOTOREAL_GEOMETRY_LOCK =
  'Convert this 3D rendering into a photorealistic architectural/product photograph. ' +
  'Preserve the EXACT camera angle, perspective, framing, geometry, openings, furniture, ' +
  'and object placement — do NOT add, remove, move, or reshape architectural elements or mullions.';

export const PHOTOREAL_TEXT_ONLY_REASON =
  'Connect a Gemini or OpenAI key (or configure bridge photoreal) to enhance this photo.';

export const PHOTO_ORIENTATION_DIMENSIONS = Object.freeze({
  landscape: Object.freeze({width: 1920, height: 1440, label: '4:3'}),
  portrait: Object.freeze({width: 1440, height: 1920, label: '3:4'}),
});

/**
 * Normalizes a requested photo orientation (`'landscape'` / `'portrait'` / `'4:3'` / `'3:4'`).
 * When omitted or unrecognized, picks `'portrait'` on portrait viewports (`vh > vw`) and
 * `'landscape'` otherwise.
 */
export function normalizePhotoOrientation(raw, viewportWidth = 1280, viewportHeight = 800) {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'portrait' || s === '3:4') return 'portrait';
  if (s === 'landscape' || s === '4:3') return 'landscape';
  const vw = Number(viewportWidth) > 0 ? Number(viewportWidth) : 1280;
  const vh = Number(viewportHeight) > 0 ? Number(viewportHeight) : 800;
  return vh > vw ? 'portrait' : 'landscape';
}

/**
 * Returns the canonical `4:3` (`1920×1440`) or `3:4` (`1440×1920`) capture dimensions
 * for the requested orientation (or viewport-default orientation when omitted).
 */
export function getPhotoCaptureDimensions(orientation, viewportWidth = 1280, viewportHeight = 800) {
  const norm = normalizePhotoOrientation(orientation, viewportWidth, viewportHeight);
  const dim = PHOTO_ORIENTATION_DIMENSIONS[norm];
  return {orientation: norm, width: dim.width, height: dim.height, label: dim.label};
}

/**
 * Computes a centered, even-aligned crop rectangle inside `srcWidth × srcHeight`
 * matching `targetAspect` without stretching (used by native Studio hosts when
 * cropping viewport snapshots to `4:3` or `3:4`).
 */
export function computeCenterCropRect(srcWidth, srcHeight, targetAspect) {
  const sw = Math.max(1, Math.floor(Number(srcWidth) || 0));
  const sh = Math.max(1, Math.floor(Number(srcHeight) || 0));
  const aspect = Number(targetAspect) > 0 ? Number(targetAspect) : sw / sh;
  const srcAspect = sw / sh;
  let cw = sw;
  let ch = sh;
  if (srcAspect > aspect) {
    cw = Math.max(1, Math.min(sw, Math.round(sh * aspect)));
  } else if (srcAspect < aspect) {
    ch = Math.max(1, Math.min(sh, Math.round(sw / aspect)));
  }
  if (cw > 2 && cw % 2 === 1) cw -= 1;
  if (ch > 2 && ch % 2 === 1) ch -= 1;
  const x = Math.max(0, Math.floor((sw - cw) / 2));
  const y = Math.max(0, Math.floor((sh - ch) / 2));
  return {x, y, width: cw, height: ch};
}

/**
 * Computes the centered `4:3` or `3:4` live viewfinder cutout and surrounding
 * 4-edge matte dimensions for a viewport of `viewportWidth × viewportHeight`.
 */
export function computeViewfinderMatte({
  viewportWidth = 1280,
  viewportHeight = 800,
  orientation = 'landscape',
} = {}) {
  const vw = Math.max(1, Math.round(Number(viewportWidth) > 0 ? Number(viewportWidth) : 1280));
  const vh = Math.max(1, Math.round(Number(viewportHeight) > 0 ? Number(viewportHeight) : 800));
  const orient = normalizePhotoOrientation(orientation, vw, vh);
  const aspect = orient === 'portrait' ? 3 / 4 : 4 / 3;
  let frameW = vw;
  let frameH = vh;
  if (vw / vh > aspect) {
    frameW = Math.max(1, Math.min(vw, Math.round(vh * aspect)));
    frameH = vh;
  } else if (vw / vh < aspect) {
    frameW = vw;
    frameH = Math.max(1, Math.min(vh, Math.round(vw / aspect)));
  }
  const padX = Math.max(0, Math.floor((vw - frameW) / 2));
  const padY = Math.max(0, Math.floor((vh - frameH) / 2));
  return {
    orientation: orient,
    frameW,
    frameH,
    padX,
    padY,
    frameWPx: `${frameW}px`,
    frameHPx: `${frameH}px`,
    padXPx: `${padX}px`,
    padYPx: `${padY}px`,
  };
}

/**
 * Computes exact aspect-ratio-preserving Photo Preview stage dimensions that
 * match the captured viewport (`photoWidth × photoHeight`) and fill the screen
 * cleanly on mobile (full-screen) and desktop (centered modal).
 */
export function computePhotoStageSize({
  viewportWidth = 1280,
  viewportHeight = 800,
  photoWidth = 0,
  photoHeight = 0,
  isMobile,
  hasTweakBar,
  hasAiControls = false,
} = {}) {
  const vw = Number(viewportWidth) > 0 ? Number(viewportWidth) : 1280;
  const vh = Number(viewportHeight) > 0 ? Number(viewportHeight) : 800;
  const compact = typeof isMobile === 'boolean' ? isMobile : vw < 640 || vh < 560;
  const pw = Number(photoWidth) > 0 ? Number(photoWidth) : vw;
  const ph = Number(photoHeight) > 0 ? Number(photoHeight) : vh;
  const aspect = Math.max(0.25, Math.min(4.0, pw / ph));
  const extraRow = typeof hasTweakBar === 'boolean' ? hasTweakBar : Boolean(hasAiControls);

  const chromeH = compact
    ? extraRow
      ? 184
      : 124
    : extraRow
      ? 188
      : 128;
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
    width: finalW,
    height: finalH,
    widthPx: `${finalW}px`,
    heightPx: `${finalH}px`,
    compact,
  };
}

const MONTHS = [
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

const COMPASS_8 = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

const NOISE_NAME_RE =
  /^(?:scene|root|rootnode|node|mesh|object|group|default|defaultmaterial|material|mat|primitive|unnamed|batch)[\s_#-]*\d*$/i;

/**
 * Formats an hour in `[0..24]` as 12-hour clock text (e.g. `10.0 -> "10:00 AM"`).
 */
export function formatTime12h(hour) {
  const clamped = Math.max(0, Math.min(24, Number(hour) || 0));
  const totalMin = Math.round(clamped * 60) % (24 * 60);
  const h24 = Math.floor(totalMin / 60);
  const min = totalMin % 60;
  const suffix = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${String(min).padStart(2, '0')} ${suffix}`;
}

/**
 * Formats an ISO calendar date (`YYYY-MM-DD`) as `"June 21"` (or returns the
 * raw string if non-ISO).
 */
export function formatSolarDateHuman(dateStr) {
  const m = String(dateStr || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return String(dateStr || '').trim();
  const mon = Number(m[2]);
  const day = Number(m[3]);
  if (mon < 1 || mon > 12 || day < 1 || day > 31) return String(dateStr || '').trim();
  return `${MONTHS[mon - 1]} ${day}`;
}

/**
 * Computes approximate solar elevation (degrees above horizon) and compass
 * azimuth (degrees clockwise from true North) for a geographic location,
 * calendar date (`YYYY-MM-DD`), UTC offset (hours), and local clock hour.
 */
export function computeSolarPosition({
  latitude = 37.8,
  longitude = -122.25,
  tzOffsetHours = -8,
  dateStr = '2026-06-21',
  timeOfDay = 12,
} = {}) {
  const lat = Number.isFinite(Number(latitude)) ? Number(latitude) : 37.8;
  const lon = Number.isFinite(Number(longitude)) ? Number(longitude) : 0;
  const tz = Number.isFinite(Number(tzOffsetHours)) ? Number(tzOffsetHours) : 0;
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

  const trueSolarMin = hour * 60 + eqTimeMin + 4 * lon - 60 * tz;
  const haDeg = trueSolarMin / 4 - 180;
  const ha = haDeg * deg2rad;
  const latRad = lat * deg2rad;

  const sinEl = Math.sin(latRad) * Math.sin(decl) + Math.cos(latRad) * Math.cos(decl) * Math.cos(ha);
  const clampedSinEl = Math.max(-1, Math.min(1, sinEl));
  const elRad = Math.asin(clampedSinEl);
  const elevationDeg = elRad * rad2deg;

  const cosEl = Math.max(1e-6, Math.cos(elRad));
  const cosAz = (Math.sin(decl) - Math.sin(latRad) * clampedSinEl) / (Math.max(1e-6, Math.cos(latRad)) * cosEl);
  const azBase = Math.acos(Math.max(-1, Math.min(1, cosAz))) * rad2deg;
  const azimuthDeg = haDeg > 0 ? (360 - azBase) % 360 : azBase % 360;
  const compass = COMPASS_8[Math.round(azimuthDeg / 45) % 8];

  return {
    elevationDeg,
    azimuthDeg,
    compass,
  };
}

/**
 * Formats a concise human-readable solar lighting description.
 */
export function formatSolarLightingCue({
  hasSolar = false,
  solarDate = '',
  timeOfDay = 12,
  solarLatitude = 37.8,
  solarLongitude = -122.25,
  solarTz = 0,
  mood = '',
} = {}) {
  const cleanMood = String(mood || '').trim();
  if (!hasSolar) {
    if (cleanMood) {
      return `${cleanMood} lighting with natural physically-based shadows and reflections`;
    }
    return 'natural architectural/studio daylight with realistic soft shadows and physically-based material reflections';
  }
  const dateLabel = formatSolarDateHuman(solarDate);
  const timeLabel = formatTime12h(timeOfDay);
  const pos = computeSolarPosition({
    latitude: solarLatitude,
    longitude: solarLongitude,
    tzOffsetHours: solarTz,
    dateStr: solarDate,
    timeOfDay,
  });
  const prefix = dateLabel ? `${dateLabel}, ${timeLabel}` : timeLabel;
  let skyPart;
  if (pos.elevationDeg > 1) {
    skyPart = `sun ${Math.round(pos.elevationDeg)}° ${pos.compass}`;
  } else if (pos.elevationDeg >= -6) {
    const phase = Number(timeOfDay) < 12 ? 'dawn' : 'dusk';
    skyPart = `${phase} civil twilight with warm interior/exterior fixtures`;
  } else {
    skyPart = 'night sky with warm illuminated interior/exterior fixtures';
  }
  return cleanMood ? `${prefix}, ${skyPart}, mood: ${cleanMood}` : `${prefix}, ${skyPart}`;
}

/**
 * Normalizes a raw mesh/group/material identifier into a concise, readable
 * descriptor, collapsing numeric instance suffixes (e.g. `PlantLeaf_4` -> `"plant leaf"`).
 */
export function humanizeSceneCue(raw) {
  const s = String(raw || '').trim();
  if (!s || s.startsWith('__') || /^Batch_/i.test(s)) return '';
  if (NOISE_NAME_RE.test(s)) return '';
  const cleaned = s
    .replace(/(?:[_\s#-]+)?\d+$/g, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  if (!cleaned || cleaned.length < 2 || NOISE_NAME_RE.test(cleaned)) return '';
  return cleaned;
}

/**
 * Deduplicates and caps visible scene/material names cleanly for LLM prompts.
 */
export function dedupeSceneCues(rawNames, maxCount = 20) {
  const cap = Math.max(1, Math.min(25, Number(maxCount) || 20));
  const out = [];
  const seen = new Set();
  for (const raw of Array.isArray(rawNames) ? rawNames : []) {
    if (out.length >= cap) break;
    const h = humanizeSceneCue(raw);
    if (!h || seen.has(h)) continue;
    seen.add(h);
    out.push(h);
  }
  return out;
}

/**
 * Formats camera FOV, 35mm-equivalent architectural lens cue, and active view mode.
 */
export function formatCameraLensCue({
  fovDeg = 30,
  navigation = 'orbit',
  bookmarkName = '',
} = {}) {
  const nav = String(navigation || 'orbit').trim().toLowerCase();
  const isWalk = nav === 'walkthrough' || nav === 'fly';
  const rawFov = Number(fovDeg);
  const fov = Number.isFinite(rawFov) && rawFov >= 10 && rawFov <= 130 ? rawFov : isWalk ? 70 : 30;
  let lens;
  if (fov <= 45) {
    const mm = Math.round(24 / (2 * Math.tan((fov * Math.PI) / 360)));
    lens = `~${mm}mm architectural`;
  } else if (fov >= 60) {
    const mm = Math.max(16, Math.min(28, Math.round(36 / (2 * Math.tan((fov * Math.PI) / 360)))));
    lens = `~${mm}mm wide interior`;
  } else {
    const mm = Math.round(24 / (2 * Math.tan((fov * Math.PI) / 360)));
    lens = `~${mm}mm standard`;
  }
  const viewMode = isWalk ? 'eye-level walkthrough' : 'orbit overview';
  const bm = String(bookmarkName || '').trim();
  const base = `${viewMode}, ${Math.round(fov)}° FOV (${lens})`;
  return bm ? `${base}, active view: "${bm}"` : base;
}

/**
 * Builds the deterministic scene-grounded photoreal render prompt from live
 * Three-Live Studio viewer state.
 */
export function buildPhotorealScenePrompt(ctx = {}) {
  const lines = [PHOTOREAL_GEOMETRY_LOCK, ''];
  const title = String(ctx.title || '').trim();
  const subtitle = String(ctx.subtitle || '').trim();
  if (title && title.toLowerCase() !== 'three-live studio') {
    lines.push(`Subject: ${subtitle ? `${title} (${subtitle})` : title}.`);
  }
  lines.push(
    `Camera: ${formatCameraLensCue({
      fovDeg: ctx.fovDeg,
      navigation: ctx.navigation,
      bookmarkName: ctx.bookmarkName,
    })}.`,
  );
  lines.push(
    `Lighting: ${formatSolarLightingCue({
      hasSolar: Boolean(ctx.hasSolar),
      solarDate: ctx.solarDate,
      timeOfDay: ctx.timeOfDay,
      solarLatitude: ctx.solarLatitude,
      solarLongitude: ctx.solarLongitude,
      solarTz: ctx.solarTz,
      mood: ctx.mood,
    })}.`,
  );
  const cues = dedupeSceneCues(ctx.visibleNames, ctx.maxCues ?? 20);
  if (cues.length > 0) {
    lines.push(`Visible elements & materials: ${cues.join(', ')}.`);
  }
  lines.push(
    'Keep window glazing, mullions, trims, proportions, and sightlines strictly faithful to the source render ' +
      'while upgrading surface micro-texture, global illumination, soft contact shadows, glass reflections, and foliage realism.',
  );
  return lines.join('\n');
}

/**
 * Appends optional user prompt tweaks under a clear `USER TWEAKS:` section.
 */
export function appendPhotoPromptTweak(basePrompt, tweak) {
  const base = String(basePrompt || '').trim();
  const cleanTweak = String(tweak || '').trim();
  if (!cleanTweak) return base;
  return base ? `${base}\n\nUSER TWEAKS:\n${cleanTweak}` : `USER TWEAKS:\n${cleanTweak}`;
}

/**
 * Resolves Studio's 3-state AI image-generation capability (`ready`, `text-only`,
 * or `offline`) independently from the Edit pane's coding-agent/LLM mode so
 * users can keep Local Bridge (or Anthropic) active in Edit while optionally
 * enabling 1-click Photoreal rendering via Bridge photoreal or a dedicated
 * Gemini/OpenAI image key.
 */
export function resolvePhotorealCapability({
  backendMode = 'offline',
  directProvider = 'gemini',
  directApiKey = '',
  directImageModel = '',
  directEndpoint = '',
  photoProvider = '',
  photoApiKey = '',
  photoImageModel = '',
  bridgeConnected = false,
  bridgeAgent = '',
  bridgeCapabilities = [],
  bridgePhotorealLabel = '',
} = {}) {
  const mode = String(backendMode || 'offline').trim().toLowerCase();
  const dProv = String(directProvider || 'gemini').trim().toLowerCase();
  const dKey = String(directApiKey || '').trim();
  const dImgModel = String(directImageModel || '').trim();
  const ep = String(directEndpoint || '').trim();
  const pProv = String(photoProvider || '').trim().toLowerCase();
  const pKey = String(photoApiKey || '').trim();
  const pImgModel = String(photoImageModel || '').trim();
  const caps = Array.isArray(bridgeCapabilities) ? bridgeCapabilities : [];
  const bridgePhotoLabel = String(bridgePhotorealLabel || '').trim();
  const editAgent = String(bridgeAgent || '').trim();

  // 1) Bridge-hosted photoreal proxy / custom photoreal command.
  if (mode === 'bridge' && bridgeConnected && caps.includes('photoreal')) {
    return {
      canPhotoreal: true,
      state: 'ready',
      reason: '',
      provider: 'bridge',
      model: bridgePhotoLabel,
      backendLabel: bridgePhotoLabel ? `Bridge · ${bridgePhotoLabel}` : 'Bridge Photoreal',
    };
  }

  // 2) Dedicated Photo Image AI key or compatible Direct API key (works even
  //    while the Edit pane stays connected to Local Bridge or Anthropic).
  //    An unkeyed `photoProvider` chip never masks a configured Direct key.
  if (mode !== 'offline') {
    if (pKey.length > 0) {
      const effProv =
        pProv === 'gemini' || pProv === 'openai'
          ? pProv
          : dProv === 'gemini' || dProv === 'openai'
            ? dProv
            : 'gemini';
      const model =
        pImgModel ||
        (effProv === dProv ? dImgModel : '') ||
        DEFAULT_IMAGE_MODELS[effProv];
      const provName = effProv === 'gemini' ? 'Gemini' : 'OpenAI';
      return {
        canPhotoreal: true,
        state: 'ready',
        reason: '',
        provider: effProv,
        model,
        backendLabel: `${provName} · ${model}`,
      };
    }
    if ((dProv === 'gemini' || dProv === 'openai') && dKey.length > 0) {
      const model =
        ((!pProv || pProv === dProv) ? pImgModel : '') ||
        dImgModel ||
        DEFAULT_IMAGE_MODELS[dProv];
      const provName = dProv === 'gemini' ? 'Gemini' : 'OpenAI';
      return {
        canPhotoreal: true,
        state: 'ready',
        reason: '',
        provider: dProv,
        model,
        backendLabel: `${provName} · ${model}`,
      };
    }
  }

  // 3) Connected text-only Edit backend (Bridge without photoreal, or Direct Anthropic/Custom).
  if (mode === 'bridge' && bridgeConnected) {
    const agentName = editAgent || 'Studio Bridge';
    return {
      canPhotoreal: false,
      state: 'text-only',
      reason:
        `Edit pane uses ${agentName} (3D code edits, not image generation) — ` +
        'Copy Scene Prompt for any image tool, or configure Image AI in Settings.',
      provider: 'bridge',
      model: '',
      backendLabel: '',
    };
  }

  if (mode === 'direct') {
    if ((dProv === 'anthropic' && dKey.length > 0) || (dProv === 'openai-compatible' && ep.length > 0)) {
      const label = dProv === 'anthropic' ? 'Anthropic' : 'Custom';
      return {
        canPhotoreal: false,
        state: 'text-only',
        reason:
          `Edit provider (${label}) is text-only — ` +
          'Copy Scene Prompt for any image tool, or configure Image AI in Settings.',
        provider: dProv,
        model: '',
        backendLabel: '',
      };
    }
    return {
      canPhotoreal: false,
      state: 'offline',
      reason: '',
      provider: dProv,
      model: '',
      backendLabel: '',
    };
  }

  return {
    canPhotoreal: false,
    state: 'offline',
    reason: '',
    provider: '',
    model: '',
    backendLabel: '',
  };
}

/**
 * Builds a clean timestamped PNG filename: `<sceneName>_<YYYYMMDD>_<HHMM>[_photoreal].png`.
 */
export function formatPhotoFilename(sceneTitle, variant = '3d', now = new Date()) {
  const slug =
    String(sceneTitle || 'scene')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'scene';
  const y = now.getFullYear();
  const mo = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  const h = String(now.getHours()).padStart(2, '0');
  const mi = String(now.getMinutes()).padStart(2, '0');
  const norm = String(variant || '').toLowerCase();
  const suffix = norm === 'photoreal' ? '_photoreal' : norm === 'cycles' ? '_cycles' : '';
  return `${slug}_${y}${mo}${d}_${h}${mi}${suffix}.png`;
}

/**
 * Normalizes a raw photoreal render error string into a concise, actionable
 * user-facing message (stripping repeated bridge/adapter wrapper prefixes and
 * pairing known failure classes like 503 capacity, 429 quota, auth, or timeout
 * with a concrete next step).
 */
export function formatPhotorealError(raw) {
  let detail = String(raw || '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(?:Photoreal render failed:\s*)+/i, '')
    .replace(/^(?:Photoreal command failed:\s*)+/i, '')
    .replace(/^(?:Photoreal agent reported failure:\s*)+/i, '')
    .trim();
  if (!detail) {
    return 'Photoreal render failed. Retry or check your backend in AI Settings.';
  }
  if (detail.length > 200) {
    detail = detail.slice(0, 197).trimEnd() + '…';
  }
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
    return `Photoreal render failed: ${detail}`;
  }
  return `${hint} (${detail})`;
}
