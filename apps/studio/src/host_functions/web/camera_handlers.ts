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
  mergeBookmarkNames as mergeBookmarkNameList,
  parseAutoFrameResponse as parseAutoFrameJson,
  parseMeters as frameParseMeters,
  parseOrbitString as frameParseOrbit,
  parseTargetMeters as frameParseTargetMeters,
  squareUpOrbitFromNormal,
  tiltToLensShift as frameTiltToLensShift,
} from '../../lib/camera_framing.mjs';
import {
  applyCameraRelayPayload,
  bookmarkStorageKey,
  callDirectVisionAutoFrame,
  captureLiveCamera,
  captureSilentViewportSnapshot,
  captureWalkthroughPose,
  emitCameraAction,
  exitWalkthroughIfEnteringOrbit,
  fetchAutoFrameSceneSummary,
  readLiveVfovDeg,
  syncBookmarkState,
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
  savePref,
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
      const match = ctx.savedBookmarks.find((b) => b && b.name.toLowerCase() === name.toLowerCase());
      const tl = viewportElement();
      if (!match) {
        ctx.lastWalkPitchDeg = NaN;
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
          ctx.lastCameraTarget = match.target;
        }
        ctx.lastWalkPitchDeg =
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

      const existed = mergeBookmarkNameList(ctx.sceneBookmarkNames, ctx.savedBookmarks).some(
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
            syncBookmarkState(ctx.sceneBookmarkNames, data.savedBookmarks || []);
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
      const next = ctx.savedBookmarks.filter((b) => b && b.name.toLowerCase() !== name.toLowerCase());
      const prevIdx = ctx.savedBookmarks.findIndex((b) => b && b.name.toLowerCase() === name.toLowerCase());
      if (prevIdx >= 0) next.splice(prevIdx, 0, entry);
      else next.push(entry);
      savePref(bookmarkStorageKey(), JSON.stringify(next.slice(-64)));
      batch(() => {
        syncBookmarkState(ctx.sceneBookmarkNames, next.slice(-64));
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
  'studio.resetCamera': {
    run: () => {
      resetCameraToDefault();
    },
  },
};
