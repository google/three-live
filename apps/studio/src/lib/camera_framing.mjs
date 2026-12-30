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
 * Pure deterministic camera-framing helpers shared by Three-Live Studio's
 * bridge and test suite (mirrored standalone in host_functions/{web,android,ios}).
 *
 * `three-live` `field-of-view` is vertical FOV on a 36x24 mm full-frame sensor:
 *   vfovDeg = 2 * atan(12 / focalLengthMm) * 180 / Math.PI
 */

export const LENS_PRESETS = Object.freeze([
  Object.freeze({mm: 18, label: '18mm', vfovDeg: 67}),
  Object.freeze({mm: 24, label: '24mm', vfovDeg: 53}),
  Object.freeze({mm: 35, label: '35mm', vfovDeg: 38}),
  Object.freeze({mm: 50, label: '50mm', vfovDeg: 27}),
]);

export const EYE_HEIGHT_PRESETS = Object.freeze([
  Object.freeze({meters: 1.25, label: 'Interior 1.25m'}),
  Object.freeze({meters: 1.65, label: 'Eye 1.65m'}),
]);

export const FRAME_MAX_FOV_DEG = 100;
export const MAX_LENS_SHIFT = 0.35;
export const MAX_SAVED_BOOKMARKS = 64;
export const AUTO_FRAME_MAX_STEPS = 4;

/** Converts a 35mm full-frame focal length (mm) to rounded vertical FOV degrees. */
export function focalLengthToVfovDeg(mm) {
  const n = Number(mm);
  if (!Number.isFinite(n) || n <= 0) return 30;
  const deg = (2 * Math.atan(12 / n) * 180) / Math.PI;
  return Math.max(12, Math.min(FRAME_MAX_FOV_DEG, Math.round(deg)));
}

/** Converts vertical FOV degrees to equivalent 35mm full-frame focal length (mm). */
export function vfovDegToFocalLengthMm(deg) {
  const n = Number(deg);
  if (!Number.isFinite(n) || n <= 1 || n >= 179) return 45;
  return Math.round(12 / Math.tan((n * Math.PI) / 360));
}

/** Returns matching preset focal length (18/24/35/50) within tolerance, or 0. */
export function closestLensPresetMm(fovDeg, tolDeg = 2.0) {
  const n = Number(fovDeg);
  if (!Number.isFinite(n)) return 0;
  let bestMm = 0;
  let bestDiff = Infinity;
  for (const p of LENS_PRESETS) {
    const diff = Math.abs(p.vfovDeg - n);
    if (diff <= tolDeg && diff < bestDiff) {
      bestDiff = diff;
      bestMm = p.mm;
    }
  }
  return bestMm;
}

export function parseAngleDeg(tok) {
  const s = String(tok || '').trim().toLowerCase();
  if (!s || s === 'auto') return null;
  if (s.endsWith('rad')) {
    const v = Number(s.slice(0, -3));
    return Number.isFinite(v) ? (v * 180) / Math.PI : null;
  }
  const stripped = s.endsWith('deg') ? s.slice(0, -3) : s;
  const v = Number(stripped);
  return Number.isFinite(v) ? v : null;
}

/** Parses a `<three-live>` `camera-orbit` string (`theta phi radius`). */
export function parseOrbitString(raw) {
  const parts = String(raw || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length < 2) return null;
  const thetaDeg = parseAngleDeg(parts[0]);
  const phiDeg = parseAngleDeg(parts[1]);
  const radiusStr = parts[2] || 'auto';
  if (thetaDeg === null || phiDeg === null) return null;
  return {thetaDeg, phiDeg, radiusStr};
}

/** Returns true when an orbit string or numeric phi is level (vertical walls, ~90deg). */
export function isOrbitLevel(orbitOrPhi, tolDeg = 0.75) {
  if (typeof orbitOrPhi === 'number') {
    return Number.isFinite(orbitOrPhi) && Math.abs(orbitOrPhi - 90) <= tolDeg;
  }
  const parsed = parseOrbitString(orbitOrPhi);
  return parsed !== null && Math.abs(parsed.phiDeg - 90) <= tolDeg;
}

/** Formats an orbit string locked to `phi = 90deg` (perfectly vertical walls). */
export function levelOrbitString(orbitStr, fallbackThetaDeg = 0, fallbackRadius = 'auto') {
  const parsed = parseOrbitString(orbitStr);
  const theta = parsed ? parsed.thetaDeg : Number(fallbackThetaDeg) || 0;
  const radius = parsed ? parsed.radiusStr : fallbackRadius || 'auto';
  return `${theta.toFixed(2)}deg 90deg ${radius}`;
}

/** Parses a distance token in meters (rejects `auto`, `%`, `cm`, `mm`). */
export function parseMeters(tok) {
  const s = String(tok || '').trim().toLowerCase();
  if (!s || s === 'auto' || s.endsWith('%')) return null;
  if (s.endsWith('cm') || s.endsWith('mm')) return null;
  const num = s.endsWith('m') ? s.slice(0, -1) : s;
  if (!num) return null;
  const v = Number(num);
  return Number.isFinite(v) ? v : null;
}

/** Parses a `<three-live>` `camera-target` string (`x y z` meters). */
export function parseTargetMeters(raw) {
  const parts = String(raw || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length < 3) return null;
  const x = parseMeters(parts[0]);
  const y = parseMeters(parts[1]);
  const z = parseMeters(parts[2]);
  if (x === null || y === null || z === null) return null;
  return {x, y, z};
}

/**
 * Converts a camera pitch angle (`pitchDeg`, positive = looking up) into a
 * vertical architectural lens shift in `[-MAX_LENS_SHIFT, MAX_LENS_SHIFT]` so
 * leveling the camera to `0deg` preserves vertical framing (2-point perspective).
 * Folds any `existingShift` smoothly and returns `absorbedDeltaDeg` (the angular
 * shift actually added, needed in orbit mode to offset the target without
 * losing the subject when clamped).
 */
export function tiltToLensShift(pitchDeg, fovDeg = 30, existingShift = 0) {
  const rawS0 = Number(existingShift);
  const s0 = Number.isFinite(rawS0)
    ? Math.max(-MAX_LENS_SHIFT, Math.min(MAX_LENS_SHIFT, rawS0))
    : 0;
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
  let shift = Math.max(-MAX_LENS_SHIFT, Math.min(MAX_LENS_SHIFT, rawShift));
  if (Math.abs(shift) <= 1e-4) shift = 0;
  shift = Number(shift.toFixed(4));
  if (shift === 0) shift = 0;
  const newPitchRad = Math.atan(shift * denom);
  const absorbedDeltaDeg = ((newPitchRad - basePitchRad) * 180) / Math.PI;
  return {shift, absorbedDeltaDeg};
}

/** Formats a world-space point as `<three-live>` `camera-target` meters. */
export function formatTargetMeters(x, y, z) {
  const fx = Number.isFinite(Number(x)) ? Number(x) : 0;
  const fy = Number.isFinite(Number(y)) ? Number(y) : 0;
  const fz = Number.isFinite(Number(z)) ? Number(z) : 0;
  return `${fx.toFixed(4)}m ${fy.toFixed(4)}m ${fz.toFixed(4)}m`;
}

/**
 * Computes a level orbit facing squarely against a surface with outward world
 * normal `(nx, ny, nz)`. Returns `null` when the normal is missing or nearly vertical
 * (e.g. a floor or ceiling), so callers can fall back to centering and leveling.
 */
export function squareUpOrbitFromNormal(normal, radiusStr = 'auto') {
  if (!Array.isArray(normal) || normal.length < 3) return null;
  const nx = Number(normal[0]);
  const nz = Number(normal[2]);
  if (!Number.isFinite(nx) || !Number.isFinite(nz)) return null;
  const horiz = Math.hypot(nx, nz);
  if (horiz < 0.15) return null;
  const thetaDeg = (Math.atan2(nx, nz) * 180) / Math.PI;
  const r = String(radiusStr || 'auto').trim() || 'auto';
  return `${thetaDeg.toFixed(2)}deg 90deg ${r}`;
}

/** Sanitizes a saved Studio camera bookmark payload. */
export function sanitizeSavedBookmark(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const name = String(raw.name || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  if (!name) return null;
  const navRaw = String(raw.navigation || 'orbit').trim().toLowerCase();
  const navigation = navRaw === 'walkthrough' || navRaw === 'fly' ? navRaw : 'orbit';
  const out = {name, navigation};
  if (typeof raw.orbit === 'string' && raw.orbit.trim()) {
    out.orbit = raw.orbit.trim().slice(0, 120);
  }
  if (typeof raw.target === 'string' && raw.target.trim()) {
    out.target = raw.target.trim().slice(0, 120);
  }
  if (
    Array.isArray(raw.eyePosition) &&
    raw.eyePosition.length >= 3 &&
    raw.eyePosition.slice(0, 3).every((n) => Number.isFinite(Number(n)))
  ) {
    out.eyePosition = raw.eyePosition.slice(0, 3).map((n) => Number(Number(n).toFixed(4)));
  }
  if (raw.yawDeg !== undefined && Number.isFinite(Number(raw.yawDeg))) {
    out.yawDeg = Number(Number(raw.yawDeg).toFixed(3));
  }
  if (raw.pitchDeg !== undefined && Number.isFinite(Number(raw.pitchDeg))) {
    out.pitchDeg = Math.max(-85, Math.min(85, Number(Number(raw.pitchDeg).toFixed(3))));
  }
  if (raw.eyeHeight !== undefined && Number.isFinite(Number(raw.eyeHeight))) {
    out.eyeHeight = Math.max(0.4, Math.min(4.0, Number(Number(raw.eyeHeight).toFixed(3))));
  }
  if (raw.fovDeg !== undefined && Number.isFinite(Number(raw.fovDeg))) {
    out.fovDeg = Math.max(12, Math.min(110, Number(Number(raw.fovDeg).toFixed(2))));
  }
  if (raw.lensShift !== undefined && Number.isFinite(Number(raw.lensShift))) {
    out.lensShift = Math.max(-MAX_LENS_SHIFT, Math.min(MAX_LENS_SHIFT, Number(Number(raw.lensShift).toFixed(4))));
  }
  return out;
}

/** Overwrites an existing bookmark with the same name in place, or appends it. */
export function upsertSavedBookmark(list, rawEntry) {
  const entry = sanitizeSavedBookmark(rawEntry);
  if (!entry) return Array.isArray(list) ? list.slice() : [];
  const next = Array.isArray(list)
    ? list.map((item) => sanitizeSavedBookmark(item)).filter(Boolean)
    : [];
  const needle = entry.name.toLowerCase();
  const idx = next.findIndex((item) => item.name.toLowerCase() === needle);
  if (idx >= 0) {
    next[idx] = entry;
  } else {
    if (next.length >= MAX_SAVED_BOOKMARKS) next.shift();
    next.push(entry);
  }
  return next;
}

/** Merges embedded scene bookmark names with saved Studio bookmark overrides in order. */
export function mergeBookmarkNames(sceneNames, savedList) {
  const out = [];
  const seen = new Set();
  for (const raw of Array.isArray(sceneNames) ? sceneNames : []) {
    const s = String(raw || '').trim();
    const key = s.toLowerCase();
    if (s && !seen.has(key)) {
      seen.add(key);
      out.push(s);
    }
  }
  for (const item of Array.isArray(savedList) ? savedList : []) {
    const s = item && typeof item.name === 'string' ? item.name.trim() : '';
    const key = s.toLowerCase();
    if (s && !seen.has(key)) {
      seen.add(key);
      out.push(s);
    }
  }
  return out;
}

/** System prompt enforcing the 6-rule architectural photography rubric (camera-only). */
export function buildAutoFrameSystemPrompt() {
  return [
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
}

/** Builds a compact per-step user prompt with camera state and scene summary. */
export function buildAutoFrameUserPrompt(ctx) {
  const c = ctx && typeof ctx === 'object' ? ctx : {};
  const payload = {
    step: Number(c.step) || 1,
    maxSteps: Number(c.maxSteps) || AUTO_FRAME_MAX_STEPS,
    navigation: c.navigation || 'orbit',
    orbit: c.orbit || '',
    target: c.target || '',
    fovDeg: Number.isFinite(Number(c.fovDeg)) ? Number(c.fovDeg) : 30,
    orientation: c.orientation === 'portrait' ? 'portrait' : 'landscape',
    aspectRatio: c.aspectRatio || (c.orientation === 'portrait' ? '3:4' : '4:3'),
    activeBookmark: c.activeBookmark || '',
    selection: Array.isArray(c.selection) ? c.selection.slice(0, 8) : [],
    previousCritiques: Array.isArray(c.history) ? c.history.slice(-4) : [],
    sceneSummary: c.sceneSummary || null,
  };
  return 'Evaluate the attached viewport screenshot and return the next camera JSON:\n' + JSON.stringify(payload);
}

/** Extracts, validates, and clamps a camera proposal JSON object from vision LLM output. */
export function parseAutoFrameResponse(raw) {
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
  const out = sanitizeCameraRelayPayload(obj);
  out.done = obj.done === true;
  out.critique = String(obj.critique || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);
  if (!out.done && !out.orbit && !out.target && !out.eyePosition && out.fovDeg === undefined) {
    throw new Error('Auto-frame response contained no camera adjustment');
  }
  return out;
}

/** Validates and clamps a camera relay payload shared by POST /context/camera and Auto-frame. */
export function sanitizeCameraRelayPayload(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  const navRaw = typeof raw.navigation === 'string' ? raw.navigation.trim().toLowerCase() : '';
  if (navRaw === 'orbit' || navRaw === 'walkthrough' || navRaw === 'fly') {
    out.navigation = navRaw;
  }
  if (typeof raw.orbit === 'string' && raw.orbit.trim()) {
    const trimmed = raw.orbit.trim().slice(0, 120);
    const parsed = parseOrbitString(trimmed);
    if (parsed) {
      const rTok = parsed.radiusStr;
      if (rTok.endsWith('m')) {
        const rv = Number(rTok.slice(0, -1));
        const clampedR = Number.isFinite(rv) ? Math.max(0.1, Math.min(5000, rv)) : null;
        if (clampedR !== null) {
          out.orbit = `${parsed.thetaDeg.toFixed(2)}deg ${Math.max(1, Math.min(179, parsed.phiDeg)).toFixed(2)}deg ${clampedR.toFixed(3)}m`;
        }
      } else {
        out.orbit = `${parsed.thetaDeg.toFixed(2)}deg ${Math.max(1, Math.min(179, parsed.phiDeg)).toFixed(2)}deg ${rTok}`;
      }
    }
  }
  if (typeof raw.target === 'string' && raw.target.trim()) {
    const parts = raw.target.trim().split(/\s+/).filter(Boolean);
    if (parts.length >= 3) {
      const nums = parts.slice(0, 3).map((p) => Number(p.replace(/m$/i, '')));
      if (nums.every((n) => Number.isFinite(n))) {
        out.target = formatTargetMeters(nums[0], nums[1], nums[2]);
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
    out.fovDeg = Math.max(18, Math.min(FRAME_MAX_FOV_DEG, Number(Number(raw.fovDeg).toFixed(2))));
  }
  if (typeof raw.jump === 'boolean') {
    out.jump = raw.jump;
  }
  return out;
}
