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
 * Unified Web viewport/DOM residue handler (`studio.host.viewport`) and
 * minimal DOM helper utilities.
 */

import {canWebNativeSharePhoto, syncPhotoStageLayout} from './photo.ts';
import {browserHasLiveAr} from './qr.ts';
import {aether, ctx, loadPref, read, rt, showToast, write} from './state.ts';
import {ensurePngBlob} from './utils.ts';
import {
  applyCameraAttrs,
  applyViewerAttrs,
  cancelQualityRamp,
  ensureCameraOutsideRoomForAutoRotate,
  removeAttrIfPresent,
  resetViewState,
  setAttrIfChanged,
  viewportElement,
} from './viewport.ts';

function cancelRampAndLiftBaseCap(tl) {
  const st = ctx.qualityRamp?.getState?.();
  const shouldLift =
    !ctx.safeMode &&
    Boolean(st && st.started && !st.halted && st.activeIndex < (st.steps?.length ?? 0) - 1);
  cancelQualityRamp();
  if (shouldLift) {
    applyViewerAttrs(ctx.lastViewerConfig, tl, true, {preserveSolar: true});
  }
}

export function syncWebLensShiftAttr(tl, shift) {
  if (!tl) return;
  const s = Number.isFinite(Number(shift)) ? Number(shift) : 0;
  if (Math.abs(s) > 1e-4) tl.setAttribute('camera-lens-shift', s.toFixed(4));
  else tl.removeAttribute('camera-lens-shift');
}

export function emitCameraAction(payload) {
  ctx.cameraActionRev += 1;
  const body = JSON.stringify(Object.assign({rev: ctx.cameraActionRev}, payload || {}));
  write('cameraAction', body);
  const tl = viewportElement();
  if (tl) tl.setAttribute('data-camera-action', body);
}

export function exitWalkthroughIfEnteringOrbit(tl, nextNav) {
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

export function loadLocalSavedBookmarks() {
  try {
    const id = String(ctx.loadedDemoId || read('modelFile', '') || read('title', '') || 'default').trim();
    const raw = loadPref('bookmarks.' + id.slice(0, 80), '');
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((b) => b && typeof b.name === 'string' && b.name.trim()) : [];
  } catch {
    return [];
  }
}

export function captureLiveCamera() {
  const tl = viewportElement();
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
  } catch { /* ignore */ }
  return {orbit, target};
}

export function readSceneThreeLiveFromViewport(el, extraJson) {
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
    } catch { /* ignore */ }
  }
  if (!raw && typeof extraJson === 'string' && extraJson.trim()) {
    try {
      const parsed = JSON.parse(extraJson);
      if (parsed && typeof parsed === 'object') raw = parsed;
    } catch { /* ignore */ }
  }
  return raw && typeof raw === 'object' ? raw : null;
}

function accumulateXrTrait(counts, xr) {
  if (!xr || typeof xr !== 'object') return;
  const phys = typeof xr.physics === 'string'
    ? xr.physics
    : (xr.physics && typeof xr.physics === 'object' ? xr.physics.type : '');
  if (phys === 'dynamic') counts.physicsDynamic += 1;
  else if (phys === 'static' || phys === 'kinematic') counts.physicsStatic += 1;
  if (xr.grab) counts.grab += 1;
  if (xr.scale) counts.scale += 1;
  if (xr.pointerEvents === 'none') counts.passThrough += 1;
  if (xr.collider === false) counts.noCollider += 1;
  if (
    xr.onSelect ||
    xr.onTap ||
    xr.onHover ||
    xr.onGrab ||
    xr.onRelease ||
    xr.triggers ||
    xr.behaviors
  ) {
    counts.triggers += 1;
  }
}

function parseGlbNodesFromBytes(buf) {
  try {
    const view = buf instanceof ArrayBuffer
      ? new DataView(buf)
      : new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    if (view.byteLength < 20) return null;
    const magic = view.getUint32(0, true);
    const chunkLen = view.getUint32(12, true);
    const chunkType = view.getUint32(16, true);
    if (magic !== 0x46546c67 || chunkType !== 0x4e4f534a || chunkLen <= 0 || chunkLen > 4 * 1024 * 1024) {
      return null;
    }
    if (20 + chunkLen > view.byteLength) return null;
    const bytes = new Uint8Array(view.buffer, view.byteOffset + 20, chunkLen);
    const root = JSON.parse(new TextDecoder('utf-8').decode(bytes));
    return root && Array.isArray(root.nodes) ? root.nodes : null;
  } catch {
    return null;
  }
}

export function readXrTraitsFromViewport(el) {
  if (!el) return null;
  const counts = {
    physicsDynamic: 0,
    physicsStatic: 0,
    grab: 0,
    scale: 0,
    passThrough: 0,
    noCollider: 0,
    triggers: 0,
  };
  let scanned = false;
  try {
    const loaded = typeof el.getLoadedModel === 'function' ? el.getLoadedModel() : el.currentModel;
    const gltfNodes = loaded && typeof loaded === 'object' && loaded.gltf && Array.isArray(loaded.gltf.nodes)
      ? loaded.gltf.nodes
      : (loaded instanceof ArrayBuffer || ArrayBuffer.isView(loaded) ? parseGlbNodesFromBytes(loaded) : null);
    if (gltfNodes) {
      scanned = true;
      for (let i = 0; i < gltfNodes.length; i++) {
        const node = gltfNodes[i];
        if (node && node.extras && node.extras.xr) accumulateXrTrait(counts, node.extras.xr);
      }
    } else {
      const root = (el.viewer && el.viewer.model) || (loaded && loaded.scene) || loaded;
      if (root && typeof root.traverse === 'function') {
        scanned = true;
        root.traverse((obj) => {
          if (obj && obj.userData && obj.userData.xr) accumulateXrTrait(counts, obj.userData.xr);
        });
      }
    }
  } catch { /* ignore */ }
  return scanned ? counts : null;
}

export const viewportHandlers = {
  'studio.host.viewport': {
    run: async ({args}) => {
      const a = args || {};
      const op = String(a.op || '');
      const tl = viewportElement();

      if (op === 'syncTitle') {
        if (typeof rt.syncDocumentTitle === 'function') {
          rt.syncDocumentTitle(typeof a.title === 'string' ? a.title : undefined);
        }
        return {ok: true};
      }
      if (op === 'readInput') {
        const id = String(a.id || '');
        if (
          id !== 'studio_create_prompt_input' &&
          id !== 'studio_create_paste_input' &&
          id !== 'studio_create_url_input' &&
          id !== 'studio_script_modal_input'
        ) {
          return {value: ''};
        }
        const el = typeof document !== 'undefined' ? document.getElementById(id) : null;
        if (!el || el.type === 'password' || typeof el.value !== 'string') return {value: ''};
        return {value: el.value};
      }
      if (op === 'consumePointerMods') {
        const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
        ctx.lastMeshClickAt = now;
        const isMulti =
          (ctx.lastPointerMods.shift || ctx.lastPointerMods.ctrl || ctx.lastPointerMods.meta) &&
          now - ctx.lastPointerMods.at < 500;
        return {isMulti: Boolean(isMulti)};
      }
      if (op === 'applySelectionDom') {
        const encoded = String(a.encoded || '');
        if (!tl) return {ok: true};
        if (!encoded) {
          tl.removeAttribute('selected-meshes');
          if (typeof tl.setSelectedMeshes === 'function') {
            try { tl.setSelectedMeshes([]); } catch { /* ignore */ }
          }
        } else if (tl.getAttribute('selected-meshes') !== encoded) {
          tl.setAttribute('selected-meshes', encoded);
        }
        return {ok: true};
      }
      if (op === 'photoViewport') {
        const vw = typeof window !== 'undefined' && Number(window.innerWidth) > 0 ? Number(window.innerWidth) : 1280;
        const vh = typeof window !== 'undefined' && Number(window.innerHeight) > 0 ? Number(window.innerHeight) : 800;
        return {width: vw, height: vh, canNativeShare: canWebNativeSharePhoto()};
      }
      if (op === 'syncPhotoStage') {
        syncPhotoStageLayout(
          a.photoWidth !== undefined ? Number(a.photoWidth) : undefined,
          a.photoHeight !== undefined ? Number(a.photoHeight) : undefined,
        );
        return {ok: true};
      }
      if (op === 'copyImage') {
        const blobId = String(a.blobId || '').trim();
        const blobs = aether() && aether().blobs ? aether().blobs : null;
        if (!blobId || !blobs || typeof blobs.read !== 'function') return {copied: false};
        try {
          if (!navigator.clipboard || typeof navigator.clipboard.write !== 'function' || typeof ClipboardItem !== 'function') {
            return {copied: false};
          }
          const blob = await blobs.read(blobId);
          if (!blob) return {copied: false};
          const pngBlob = await ensurePngBlob(blob);
          await navigator.clipboard.write([new ClipboardItem({'image/png': pngBlob})]);
          return {copied: true};
        } catch {
          return {copied: false};
        }
      }
      if (op === 'silentCapture') return {consumed: false};
      if (op === 'arPreflight') {
        if (!tl || typeof tl.activateAR !== 'function') {
          return {blockedMessage: 'AR is unavailable on this device', durationMs: 4000};
        }
        if (/Android/i.test(navigator.userAgent || '') && !(await browserHasLiveAr())) {
          if (!/^https?:/i.test(String(read('modelUrl', '')))) {
            return {
              blockedMessage:
                'This browser says AR is not available. Install or update Google Play Services for AR, then reload in Chrome. Work profiles may block it.',
              durationMs: 9000,
            };
          }
        }
        tl.setAttribute('ar', '');
        return {ok: true};
      }
      if (op === 'syncCamera') {
        if (a.hasTarget && typeof a.target === 'string') ctx.lastCameraTarget = a.target;
        if (a.hasPitch) {
          ctx.lastWalkPitchDeg = typeof a.pitchDeg === 'number' && Number.isFinite(a.pitchDeg) ? a.pitchDeg : NaN;
        }
        return {ok: true};
      }
      if (op === 'setNavigation') {
        if (!a.preservePitch) ctx.lastWalkPitchDeg = NaN;
        if (tl) {
          if (a.mode === 'orbit') exitWalkthroughIfEnteringOrbit(tl, 'orbit');
          else if (a.mode === 'walkthrough' || a.mode === 'fly') {
            const wasFly =
              a.mode === 'walkthrough' &&
              tl.walkthroughController &&
              typeof tl.walkthroughController.getMode === 'function' &&
              tl.walkthroughController.getMode() === 'fly';
            tl.setAttribute('navigation', String(a.mode));
            if (typeof tl.setNavigationMode === 'function') tl.setNavigationMode(String(a.mode));
            else if (tl.walkthroughController && typeof tl.walkthroughController.setNavigationMode === 'function') {
              tl.walkthroughController.setNavigationMode(String(a.mode));
            }
            if (wasFly) showToast('Walk mode');
          }
        }
        syncWebLensShiftAttr(tl, 0);
        return {ok: true};
      }
      if (op === 'setLensShift') {
        syncWebLensShiftAttr(tl, Number(a.shift) || 0);
        return {ok: true};
      }
      if (op === 'bookmarkCamera') {
        if (a.embedded) {
          ctx.lastWalkPitchDeg = NaN;
          if (tl) tl.removeAttribute('camera-lens-shift');
        } else {
          if (tl) {
            tl.removeAttribute('data-bookmark-name');
            exitWalkthroughIfEnteringOrbit(tl, String(a.nav || 'orbit'));
            if (a.fovDeg) tl.setAttribute('max-field-of-view', '100deg');
            syncWebLensShiftAttr(tl, a.lensShift);
          }
          if (a.target) ctx.lastCameraTarget = String(a.target);
          ctx.lastWalkPitchDeg = typeof a.pitchDeg === 'number' && Number.isFinite(a.pitchDeg) ? a.pitchDeg : NaN;
          if (a.action && typeof a.action === 'object') emitCameraAction(a.action);
        }
        return {ok: true};
      }
      if (op === 'level') {
        if (tl) tl.removeAttribute('data-bookmark-name');
        if (typeof a.target === 'string' && a.target) ctx.lastCameraTarget = a.target;
        else if (a.isWalk && a.hasShift) ctx.lastWalkPitchDeg = 0;
        if (a.hasShift) syncWebLensShiftAttr(tl, Number(a.shift) || 0);
        if (a.action && typeof a.action === 'object') emitCameraAction(a.action);
        return {ok: true};
      }
      if (op === 'setLens') {
        const deg = Number(a.deg);
        if (tl) {
          tl.setAttribute('max-field-of-view', '100deg');
          if (a.nav !== 'walkthrough' && a.nav !== 'fly' && Number.isFinite(deg)) {
            tl.setAttribute('field-of-view', deg + 'deg');
          }
        }
        return {ok: true};
      }
      if (op === 'action') {
        if (tl && a.clearShift) tl.removeAttribute('data-bookmark-name');
        if (typeof a.target === 'string' && a.target) ctx.lastCameraTarget = a.target;
        if (a.clearShift) {
          ctx.lastWalkPitchDeg = NaN;
          syncWebLensShiftAttr(tl, 0);
        }
        if (a.action && typeof a.action === 'object') emitCameraAction(a.action);
        return {ok: true};
      }
      if (op === 'resetCamera') {
        const defTarget = String(a.target || '');
        const defMinFov = String(a.minFieldOfView || '');
        const defMaxFov = String(a.maxFieldOfView || '');
        ctx.lastCameraTarget = defTarget || ctx.sceneDefaultTarget;
        ctx.lastWalkPitchDeg = NaN;
        syncWebLensShiftAttr(tl, 0);
        if (tl) {
          if (defMinFov) setAttrIfChanged(tl, 'min-field-of-view', defMinFov);
          else removeAttrIfPresent(tl, 'min-field-of-view');
          if (defMaxFov) setAttrIfChanged(tl, 'max-field-of-view', defMaxFov);
          else removeAttrIfPresent(tl, 'max-field-of-view');
          if (typeof tl.resetTurntableRotation === 'function') {
            try { tl.resetTurntableRotation(0); } catch { /* ignore */ }
          }
        }
        if (a.orbit || a.target || a.fieldOfView || defMinFov || defMaxFov) {
          applyCameraAttrs({
            orbit: String(a.orbit || ''),
            target: defTarget,
            minFieldOfView: defMinFov,
            maxFieldOfView: defMaxFov,
            fieldOfView: String(a.fieldOfView || ''),
          });
        }
        return {ok: true};
      }
      if (op === 'applyUndoFrame') {
        const nav = String(a.nav || 'orbit');
        if (tl) {
          tl.removeAttribute('data-bookmark-name');
          if (nav === 'orbit') exitWalkthroughIfEnteringOrbit(tl, 'orbit');
          else if (nav === 'walkthrough' || nav === 'fly') tl.setAttribute('navigation', nav);
          if (a.maxFieldOfView) tl.setAttribute('max-field-of-view', String(a.maxFieldOfView));
          else tl.removeAttribute('max-field-of-view');
          if (nav === 'orbit') {
            if (a.fieldOfView) tl.setAttribute('field-of-view', String(a.fieldOfView));
            else tl.removeAttribute('field-of-view');
          }
          syncWebLensShiftAttr(tl, Number(a.shift) || 0);
        }
        if (typeof a.target === 'string') ctx.lastCameraTarget = a.target;
        ctx.lastWalkPitchDeg = typeof a.pitchDeg === 'number' && Number.isFinite(a.pitchDeg) ? a.pitchDeg : NaN;
        if (a.action && typeof a.action === 'object') emitCameraAction(a.action);
        if (a.photoOpen) syncPhotoStageLayout();
        return {ok: true};
      }
      if (op === 'syncUserTouched') {
        if (typeof a.userTouchedMood === 'boolean') ctx.userTouchedMood = a.userTouchedMood;
        if (typeof a.userTouchedView === 'boolean') {
          ctx.userTouchedView = a.userTouchedView;
          if (a.userTouchedView) cancelRampAndLiftBaseCap(tl);
        }
        return {ok: true};
      }
      if (op === 'autoRotate') {
        ctx.userTouchedView = true;
        cancelRampAndLiftBaseCap(tl);
        if (a.enabled) ensureCameraOutsideRoomForAutoRotate();
        return {ok: true};
      }
      if (op === 'setExposureAttr') {
        ctx.userTouchedView = true;
        cancelRampAndLiftBaseCap(tl);
        if (tl && a.value !== undefined) setAttrIfChanged(tl, 'exposure', String(a.value));
        return {ok: true};
      }
      if (op === 'resetView') {
        resetViewState(true);
        return {ok: true};
      }
      return {ok: false};
    },
  },
};
