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
 * Shared camera framing, navigation, level-90, lens, eye-height, selection
 * framing, reset, and auto-frame undo/cancel controller across Web, Android,
 * and iOS using `A7` `threeLive.readCamera`.
 */

import {
  focalLengthToVfovDeg,
  formatTargetMeters,
  isOrbitLevel,
  levelOrbitString,
  parseAngleDeg,
  parseMeters,
  parseOrbitString,
  parseTargetMeters,
  sanitizeCameraRelayPayload,
  squareUpOrbitFromNormal,
  tiltToLensShift,
} from './camera_framing.mjs';
import {clearSelection} from './selection.mjs';
import {
  asStr,
  batch,
  callHost,
  readArray,
  readBool,
  readNum,
  readStr,
  sctx,
  showToast,
  write,
} from './studio_store.mjs';

const SYNTHETIC_DEFAULT_ORBIT = '0deg 90deg 3m';
const SYNTHETIC_DEFAULT_TARGET = '0.0000m 0.0000m 0.0000m';

export function resolveLiveOrbitAndTarget(live) {
  const rawOrbit = live && typeof live.orbit === 'string' ? live.orbit : '';
  const rawTarget = live && typeof live.target === 'string' ? live.target : '';
  const hasModel = readBool('hasModel', false);
  const cachedOrbit = readStr('lastCameraOrbit', '') || readStr('pinnedCameraOrbit', '');
  const cachedTarget = sctx.lastCameraTarget || readStr('pinnedCameraTarget', '');
  const isSyntheticDefault = rawOrbit === SYNTHETIC_DEFAULT_ORBIT && rawTarget === SYNTHETIC_DEFAULT_TARGET;
  const orbit =
    !rawOrbit || (isSyntheticDefault && cachedOrbit && cachedOrbit !== SYNTHETIC_DEFAULT_ORBIT)
      ? cachedOrbit
      : rawOrbit;
  let target = rawTarget;
  if (!rawTarget || isSyntheticDefault) {
    if (cachedTarget && cachedTarget !== SYNTHETIC_DEFAULT_TARGET) {
      target = cachedTarget;
    } else if (!hasModel && !cachedTarget) {
      target = '';
    }
  } else if (!hasModel && rawTarget === SYNTHETIC_DEFAULT_TARGET && !cachedTarget) {
    target = '';
  }
  return {orbit, target};
}

function resolveVfovDeg(liveFov, isWalk) {
  if (typeof liveFov === 'number' && Number.isFinite(liveFov) && liveFov >= 12 && liveFov <= 110) {
    return liveFov;
  }
  if (isWalk) {
    const wf = readNum('walkFov', 70);
    return Number.isFinite(wf) && wf >= 12 && wf <= 110 ? wf : 70;
  }
  const f = parseAngleDeg(readStr('fieldOfView', ''));
  return f !== null && f >= 12 && f <= 110 ? f : 30;
}

export function onCameraChange(args) {
  const a = args || {};
  const nav = readStr('navigation', 'orbit') || 'orbit';
  const orbit = asStr(a.orbit, '');
  const target = asStr(a.target, '').trim();
  const rawPhi = a.phi;
  const phiNum =
    rawPhi !== undefined && rawPhi !== null && rawPhi !== '' && typeof rawPhi !== 'boolean'
      ? Number(rawPhi)
      : NaN;
  const phi = Number.isFinite(phiNum) ? phiNum : null;
  const rawPitch = a.pitchDeg;
  const pitchDeg =
    rawPitch !== undefined && rawPitch !== null && rawPitch !== '' && typeof rawPitch !== 'boolean'
      ? Number(rawPitch)
      : NaN;
  if ((nav === 'walkthrough' || nav === 'fly') && Number.isFinite(pitchDeg)) {
    const prevPitch = sctx.lastWalkPitchDeg;
    sctx.lastWalkPitchDeg = pitchDeg;
    write('frameIsLevel', Math.abs(pitchDeg) <= 0.75);
    if (prevPitch !== pitchDeg) {
      void callHost('studio.host.viewport', {op: 'syncCamera', hasPitch: true, pitchDeg}).catch(() => {});
    }
    return;
  }
  let targetChanged = false;
  if (parseTargetMeters(target) && sctx.lastCameraTarget !== target) {
    sctx.lastCameraTarget = target;
    targetChanged = true;
  }
  batch(() => {
    if (orbit) write('lastCameraOrbit', orbit);
    const leveled =
      phi !== null ? Math.abs(phi - 90) <= 0.75 : orbit ? isOrbitLevel(orbit) : readBool('frameIsLevel', false);
    write('frameIsLevel', leveled);
  });
  if (targetChanged) {
    void callHost('studio.host.viewport', {op: 'syncCamera', hasTarget: true, target}).catch(() => {});
  }
}

export function setNavigation(rawMode) {
  const raw = asStr(rawMode, 'orbit');
  const mode = raw === 'walkthrough' || raw === 'fly' ? raw : 'orbit';
  const defFov = readStr('defaultFieldOfView', '');
  sctx.lastWalkPitchDeg = NaN;
  batch(() => {
    write('navigation', mode);
    write('cameraLensShift', 0);
    if (mode === 'orbit') write('fieldOfView', defFov);
  });
  void callHost('studio.host.viewport', {op: 'setNavigation', mode}).catch(() => {});
}

export async function levelCamera() {
  const nav = readStr('navigation', 'orbit') || 'orbit';
  const live = await callHost('threeLive.readCamera', {}).catch(() => null);
  const existingShift = readNum('cameraLensShift', 0) || 0;
  const liveFov = live && typeof live.fovDeg === 'number' ? live.fovDeg : NaN;

  if (nav === 'walkthrough' || nav === 'fly') {
    const wp = live && live.walkPose && typeof live.walkPose === 'object' ? live.walkPose : null;
    const pitchVal =
      wp && typeof wp.pitchDeg === 'number' && Number.isFinite(wp.pitchDeg)
        ? wp.pitchDeg
        : Number.isFinite(sctx.lastWalkPitchDeg)
          ? sctx.lastWalkPitchDeg
          : NaN;
    const hasPitch = Number.isFinite(pitchVal);
    const nextShift = hasPitch
      ? tiltToLensShift(pitchVal, resolveVfovDeg(liveFov, true), existingShift).shift
      : existingShift;
    if (hasPitch) sctx.lastWalkPitchDeg = 0;
    batch(() => {
      write('viewerBookmarkName', '');
      if (hasPitch) write('cameraLensShift', nextShift);
      write('frameIsLevel', true);
    });
    void callHost('studio.host.viewport', {
      op: 'level',
      isWalk: true,
      hasShift: hasPitch,
      shift: hasPitch ? nextShift : existingShift,
      action: {level: true, jump: true},
    }).catch(() => {});
    return;
  }

  const {orbit: curOrbit, target: curTarget} = resolveLiveOrbitAndTarget(live);
  const parsedOrbit = parseOrbitString(curOrbit);

  if (parsedOrbit && Math.abs(parsedOrbit.phiDeg - 90) > 0.75) {
    const parsedTarget = parseTargetMeters(curTarget);
    const radiusM = parseMeters(parsedOrbit.radiusStr);
    if (parsedTarget && radiusM !== null && radiusM > 0.001) {
      const fov = resolveVfovDeg(liveFov, false);
      const {shift, absorbedDeltaDeg} = tiltToLensShift(parsedOrbit.phiDeg - 90, fov, existingShift);
      const dRad = (absorbedDeltaDeg * Math.PI) / 180;
      const nextRadius = Math.max(0.01, radiusM * Math.cos(dRad));
      const nextTargetY = parsedTarget.y - radiusM * Math.sin(dRad);
      const nextOrbit = parsedOrbit.thetaDeg.toFixed(2) + 'deg 90deg ' + nextRadius.toFixed(4) + 'm';
      const nextTarget = formatTargetMeters(parsedTarget.x, nextTargetY, parsedTarget.z);
      sctx.lastCameraTarget = nextTarget;
      batch(() => {
        write('viewerBookmarkName', '');
        write('cameraLensShift', shift);
        write('pinnedCameraOrbit', nextOrbit);
        write('lastCameraOrbit', nextOrbit);
        write('pinnedCameraTarget', nextTarget);
        write('frameIsLevel', true);
      });
      void callHost('studio.host.viewport', {
        op: 'level',
        hasShift: true,
        shift,
        target: nextTarget,
        action: {level: true, orbit: nextOrbit, target: nextTarget, jump: true},
      }).catch(() => {});
      return;
    }
    const leveled = levelOrbitString(curOrbit);
    batch(() => {
      write('viewerBookmarkName', '');
      write('cameraLensShift', 0);
      write('pinnedCameraOrbit', leveled);
      write('lastCameraOrbit', leveled);
      write('frameIsLevel', true);
    });
    void callHost('studio.host.viewport', {
      op: 'level',
      hasShift: true,
      shift: 0,
      action: {level: true, orbit: leveled},
    }).catch(() => {});
    return;
  }

  const leveled = levelOrbitString(curOrbit);
  batch(() => {
    write('viewerBookmarkName', '');
    write('pinnedCameraOrbit', leveled);
    write('lastCameraOrbit', leveled);
    write('frameIsLevel', true);
  });
  void callHost('studio.host.viewport', {
    op: 'level',
    hasShift: false,
    shift: existingShift,
    action: {level: true, orbit: leveled},
  }).catch(() => {});
}

export function setLensMm(rawMm) {
  const mm =
    rawMm === '' || rawMm === null || rawMm === undefined || typeof rawMm === 'boolean' ? NaN : Number(rawMm);
  if (!Number.isFinite(mm) || mm <= 0) return;
  const deg = focalLengthToVfovDeg(mm);
  const nav = readStr('navigation', 'orbit') || 'orbit';
  // Widen max-field-of-view synchronously on Web before flushing batched fieldOfView state.
  void callHost('studio.host.viewport', {op: 'setLens', deg, nav}).catch(() => {});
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
}

export function setEyeHeight(rawMeters) {
  const raw =
    rawMeters === '' || rawMeters === null || rawMeters === undefined || typeof rawMeters === 'boolean'
      ? NaN
      : Number(rawMeters);
  if (!Number.isFinite(raw)) return;
  const meters = Math.max(0.4, Math.min(4.0, raw));
  batch(() => {
    write('viewerBookmarkName', '');
    write('frameEyeHeight', meters);
  });
  void callHost('studio.host.viewport', {op: 'action', action: {eyeHeight: meters}}).catch(() => {});
}

export async function centerOnSelection() {
  const sels = readArray('selections');
  if (sels.length === 0) return;
  const sel = sels[sels.length - 1];
  const target = formatTargetMeters(sel.hitX, sel.hitY, sel.hitZ);
  const live = await callHost('threeLive.readCamera', {}).catch(() => null);
  const {orbit: curOrbit} = resolveLiveOrbitAndTarget(live);
  const orbit = readBool('frameIsLevel', false) ? levelOrbitString(curOrbit) : curOrbit;
  sctx.lastCameraTarget = target;
  sctx.lastWalkPitchDeg = NaN;
  batch(() => {
    write('viewerBookmarkName', '');
    write('cameraLensShift', 0);
    write('navigation', 'orbit');
    write('pinnedCameraTarget', target);
    if (orbit) write('pinnedCameraOrbit', orbit);
  });
  const action = {target};
  if (orbit) action.orbit = orbit;
  void callHost('studio.host.viewport', {op: 'action', target, clearShift: true, action}).catch(() => {});
  showToast('Centered on ' + asStr(sel.mesh, 'selection'));
}

export async function squareUpSelection() {
  const sels = readArray('selections');
  if (sels.length === 0) return;
  const sel = sels[sels.length - 1];
  const target = formatTargetMeters(sel.hitX, sel.hitY, sel.hitZ);
  const live = await callHost('threeLive.readCamera', {}).catch(() => null);
  const {orbit: curOrbit} = resolveLiveOrbitAndTarget(live);
  const parsed = parseOrbitString(curOrbit);
  const squared = squareUpOrbitFromNormal(
    [Number(sel.hitNX) || 0, 0, Number(sel.hitNZ) || 0],
    parsed ? parsed.radiusStr : 'auto',
  );
  const nextOrbit = squared || levelOrbitString(curOrbit);
  sctx.lastCameraTarget = target;
  sctx.lastWalkPitchDeg = NaN;
  batch(() => {
    write('viewerBookmarkName', '');
    write('cameraLensShift', 0);
    write('navigation', 'orbit');
    write('pinnedCameraTarget', target);
    write('pinnedCameraOrbit', nextOrbit);
    write('lastCameraOrbit', nextOrbit);
    write('frameIsLevel', true);
  });
  void callHost('studio.host.viewport', {
    op: 'action',
    target,
    clearShift: true,
    action: {target, orbit: nextOrbit, level: true},
  }).catch(() => {});
  showToast(
    squared
      ? 'Squared up to ' + asStr(sel.mesh, 'surface')
      : 'Surface normal unavailable — centered & leveled',
  );
}

export function resetCamera() {
  const defOrbit = readStr('defaultCameraOrbit', '');
  const defTarget = readStr('defaultCameraTarget', '');
  const defFov = readStr('defaultFieldOfView', '');
  const defMinFov = readStr('defaultMinFieldOfView', '');
  const defMaxFov = readStr('defaultMaxFieldOfView', '');
  sctx.lastCameraTarget = defTarget || sctx.sceneDefaultTarget;
  sctx.lastWalkPitchDeg = NaN;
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
    write('cameraResetKey', readNum('cameraResetKey', 0) + 1);
  });
  void callHost('studio.host.viewport', {
    op: 'resetCamera',
    orbit: defOrbit,
    target: defTarget,
    minFieldOfView: defMinFov,
    maxFieldOfView: defMaxFov,
    fieldOfView: defFov,
  }).catch(() => {});
}

export function dismissFrameError() {
  write('frameAutoError', '');
  if (readBool('photoOpen', false)) {
    void callHost('studio.host.viewport', {
      op: 'syncPhotoStage',
      photoWidth: readNum('photoWidth', 0),
      photoHeight: readNum('photoHeight', 0),
    }).catch(() => {});
  }
}

export async function applyCameraRelay(raw) {
  const cam = sanitizeCameraRelayPayload(raw);
  if (!cam || Object.keys(cam).length === 0) return;
  const nav = cam.navigation || readStr('navigation', 'orbit') || 'orbit';
  const resetsShift = Boolean(
    cam.orbit || cam.target || cam.eyePosition || cam.pitchDeg !== undefined || cam.navigation,
  );
  if (cam.target) sctx.lastCameraTarget = cam.target;
  if (cam.pitchDeg !== undefined) sctx.lastWalkPitchDeg = cam.pitchDeg;
  else if (resetsShift) sctx.lastWalkPitchDeg = NaN;
  if (cam.fovDeg !== undefined) {
    void callHost('studio.host.viewport', {op: 'setLens', deg: cam.fovDeg, nav}).catch(() => {});
  }
  batch(() => {
    write('viewerBookmarkName', '');
    if (resetsShift) write('cameraLensShift', 0);
    if (cam.navigation) write('navigation', cam.navigation);
    if (cam.orbit) {
      write('pinnedCameraOrbit', cam.orbit);
      write('lastCameraOrbit', cam.orbit);
      write('frameIsLevel', isOrbitLevel(cam.orbit));
    }
    if (cam.target) write('pinnedCameraTarget', cam.target);
    if (cam.fovDeg !== undefined) {
      write('maxFieldOfView', '100deg');
      if (nav === 'walkthrough' || nav === 'fly') write('walkFov', Math.round(cam.fovDeg));
      else write('fieldOfView', cam.fovDeg + 'deg');
      let bestMm = 0;
      const presets = [[18, 67], [24, 53], [35, 38], [50, 27]];
      for (let i = 0; i < presets.length; i++) {
        if (Math.abs(presets[i][1] - cam.fovDeg) <= 2.0) bestMm = presets[i][0];
      }
      write('frameLensMm', bestMm);
    }
    if (cam.eyeHeight !== undefined) write('frameEyeHeight', cam.eyeHeight);
  });
  if (resetsShift) {
    void callHost('studio.host.viewport', {op: 'setLensShift', shift: 0}).catch(() => {});
  }
  if (cam.navigation) {
    await callHost('studio.host.viewport', {
      op: 'setNavigation',
      mode: cam.navigation,
      preservePitch: cam.pitchDeg !== undefined,
    }).catch(() => {});
  }
  if (cam.orbit || cam.target || cam.eyePosition || cam.eyeHeight !== undefined || cam.jump !== undefined) {
    await callHost('studio.host.viewport', {
      op: 'action',
      target: cam.target || '',
      clearShift: resetsShift,
      action: {
        orbit: cam.orbit,
        target: cam.target,
        eyePosition: cam.eyePosition,
        yawDeg: cam.yawDeg,
        pitchDeg: cam.pitchDeg,
        eyeHeight: cam.eyeHeight,
        jump: cam.jump !== false,
      },
    }).catch(() => {});
  }
}
