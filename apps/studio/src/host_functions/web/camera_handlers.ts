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

import {
  focalLengthToVfovDeg as frameFocalLengthToVfovDeg,
  formatTargetMeters as frameTargetMeters,
  isOrbitLevel as frameIsLevelOrbit,
  levelOrbitString as frameLevelOrbit,
  parseAutoFrameResponse as parseAutoFrameJson,
  parseMeters as frameParseMeters,
  parseOrbitString as frameParseOrbit,
  parseTargetMeters as frameParseTargetMeters,
  squareUpOrbitFromNormal,
  tiltToLensShift as frameTiltToLensShift,
} from '../../lib/camera_framing.mjs';
import {
  applyCameraRelayPayload,
  callDirectVisionAutoFrame,
  captureLiveCamera,
  captureSilentViewportSnapshot,
  captureWalkthroughPose,
  emitCameraAction,
  exitWalkthroughIfEnteringOrbit,
  fetchAutoFrameSceneSummary,
  readLiveVfovDeg,
  syncWebLensShiftAttr,
} from './camera.ts';
import {
  openAutoFrameBackendModal,
  resolvePhotoCaptureOrientation,
  startPhotoCapture,
  syncPhotoStageLayout,
} from './photo.ts';
import {
  apiUrl,
  batch,
  ctx,
  getDirectConfig,
  isBridgeProjectActive,
  isDirectConfigured,
  normalizeBaseUrl,
  read,
  showToast,
  write,
} from './state.ts';
import {clearSelection, resetCameraToDefault, viewportElement} from './viewport.ts';

export const cameraHandlers = {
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
        ctx.lastWalkPitchDeg = pitchDeg;
        write('frameIsLevel', Math.abs(pitchDeg) <= 0.75);
        return;
      }
      if (frameParseTargetMeters(target)) ctx.lastCameraTarget = target;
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
      ctx.lastWalkPitchDeg = NaN;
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
            : Number.isFinite(ctx.lastWalkPitchDeg)
              ? ctx.lastWalkPitchDeg
              : NaN;
        const hasPitch = Number.isFinite(pitchVal);
        const nextShift = hasPitch
          ? frameTiltToLensShift(pitchVal, readLiveVfovDeg(tl, true), existingShift).shift
          : existingShift;
        if (hasPitch) ctx.lastWalkPitchDeg = 0;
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
      const curTarget = live.target || ctx.lastCameraTarget || String(read('pinnedCameraTarget', ''));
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
          ctx.lastCameraTarget = nextTarget;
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
      ctx.lastCameraTarget = target;
      ctx.lastWalkPitchDeg = NaN;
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
      const squared = squareUpOrbitFromNormal([Number(sel.hitNX) || 0, 0, Number(sel.hitNZ) || 0], parsed ? parsed.radiusStr : 'auto');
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
      ctx.lastCameraTarget = target;
      ctx.lastWalkPitchDeg = NaN;
      syncWebLensShiftAttr(viewportElement(), 0);
      emitCameraAction({target, orbit: nextOrbit, level: true});
      showToast(
        squared
          ? 'Squared up to ' + (sel.mesh || 'surface')
          : 'Surface normal unavailable — centered & leveled',
      );
    },
  },
  'studio.autoFrameShot': {
    run: async () => {
      if (!read('hasModel', false) || read('frameAutoBusy', false)) return;
      const useBridge = isBridgeProjectActive() && ctx.bridgeCapabilities.has('auto-frame');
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
      const gen = ++ctx.frameAutoGen;
      if (ctx.frameAutoAbort) {
        try {
          ctx.frameAutoAbort.abort();
        } catch {
          // Ignore.
        }
      }
      const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
      ctx.frameAutoAbort = ctrl;
      const live0 = captureLiveCamera();
      const nav0 = String(read('navigation', 'orbit'));
      const eh0 = Number(read('frameEyeHeight', 1.65));
      ctx.frameUndoPose = {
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
        if (wtPose) Object.assign(ctx.frameUndoPose, wtPose);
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
          if (gen !== ctx.frameAutoGen) return;
          write('frameAutoStatus', 'Step ' + step + '/4 · Capturing view…');
          const snap = await captureSilentViewportSnapshot(768, orient);
          if (gen !== ctx.frameAutoGen) return;
          if (!sceneSummary) {
            sceneSummary = await fetchAutoFrameSceneSummary();
            if (gen !== ctx.frameAutoGen) return;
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
          if (gen !== ctx.frameAutoGen) return;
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
        if (gen !== ctx.frameAutoGen) return;
        hadError = true;
        const msg = err && err.message ? err.message : String(err || 'Auto-frame failed');
        write('frameAutoError', msg.slice(0, 220));
        write('frameAutoStatus', '');
        if (read('photoOpen', false)) syncPhotoStageLayout();
      } finally {
        if (gen === ctx.frameAutoGen) {
          ctx.frameAutoAbort = null;
          write('frameAutoBusy', false);
          if (!appliedAny) {
            ctx.frameUndoPose = null;
            write('frameHasUndo', false);
          }
        }
      }
      if (gen === ctx.frameAutoGen && !hadError) {
        if (appliedAny && read('photoOpen', false)) {
          if (appliedOnLastStep) {
            await new Promise((resolve) => setTimeout(resolve, 150));
          }
          if (gen === ctx.frameAutoGen && read('photoOpen', false)) {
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
      ctx.frameAutoGen += 1;
      if (ctx.frameAutoAbort) {
        try {
          ctx.frameAutoAbort.abort();
        } catch {
          // Ignore.
        }
        ctx.frameAutoAbort = null;
      }
      batch(() => {
        write('frameAutoBusy', false);
        write('frameAutoStatus', 'Auto-frame canceled');
      });
    },
  },
  'studio.undoFrame': {
    run: () => {
      const prev = ctx.frameUndoPose;
      if (!prev) return;
      ctx.frameUndoPose = null;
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
        ctx.lastCameraTarget = prev.target || String(read('defaultCameraTarget', '')) || ctx.sceneDefaultTarget;
        ctx.lastWalkPitchDeg =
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
  'studio.resetCamera': {
    run: () => {
      resetCameraToDefault();
    },
  },
};
