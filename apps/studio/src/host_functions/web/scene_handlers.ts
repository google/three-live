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

import {parseTargetMeters as frameParseTargetMeters} from '../../lib/camera_framing.mjs';
import {formatHour} from '../../lib/solar.mjs';
import {connectBridge, reportPatchFailure} from './bridge.ts';
import {captureLiveCamera, loadLocalSavedBookmarks, syncBookmarkState} from './camera.ts';
import {DEFAULT_VIEW_EXPOSURE, PUBLIC_STUDIO_URL} from './constants.ts';
import {completePendingCompile} from './history.ts';
import {dispatchSceneEdit, resolveCurrentSource} from './llm_client.ts';
import {loadDemoById} from './project_open.ts';
import {closeProjectToHome, loadDemoManifest} from './project.ts';
import {browserHasLiveAr, buildShareUrl, qrDataUrl, shareBaseUrl} from './qr.ts';
import {applyRoomPreview, clearRoomPreview} from './room_preview.ts';
import {applySceneThreeLiveDefaultsIfNeeded} from './sidecar.ts';
import {batch, ctx, isBridgeProjectActive, read, showToast, write} from './state.ts';
import {refreshCurrentLocalNavSnapshot} from './url.ts';
import {
  downloadTextScript,
  slugifyFilename,
  triggerBlobDownload,
  writeClipboardText,
} from './utils.ts';
import {
  applyLayerState,
  applySelection,
  applySolarMeta,
  applyViewerAttrs,
  clearSelection,
  computeSectionPlaneValue,
  ensureCameraOutsideRoomForAutoRotate,
  formatBoundsReadout,
  isNumericMood,
  normalizeSolarMood,
  resetCameraToDefault,
  resetViewState,
  setAttrIfChanged,
  viewportElement,
} from './viewport.ts';

export const sceneHandlers = {
  'studio.onSceneLoaded': {
    run: ({args}) => {
      // Full-screen app: there is no page to scroll, so every one-finger drag orbits.
      viewportElement()?.setAttribute?.('touch-action', 'none');
      const ev = args || {};
      applySceneThreeLiveDefaultsIfNeeded(viewportElement(), ev.threeLiveJson);
      applyViewerAttrs(ctx.lastViewerConfig, null, true);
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
      const useBridgeLayers = ctx.explicitLayersFromBridge;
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
        ctx.sceneDefaultTarget = resolvedSceneTarget;
        ctx.lastCameraTarget = resolvedSceneTarget;
      }
      ctx.lastWalkPitchDeg = NaN;
      let elapsedLabel = '';
      if (ctx.scriptCompileStartedAt > 0 && (read('inlineCode', '') || (ctx.pendingCompile && ctx.pendingCompile.kind !== 'url'))) {
        const ms = Math.max(1, Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - ctx.scriptCompileStartedAt));
        elapsedLabel = ms >= 1000 ? (ms / 1000).toFixed(1) + ' s' : ms + ' ms';
        ctx.scriptCompileStartedAt = 0;
      }
      batch(() => {
        if (elapsedLabel) write('compileMsLabel', elapsedLabel);
        write('meshCount', Number(ev.meshCount) || Number(read('meshCount', 0)));
        write('triCount', Number(ev.triCount) || Number(read('triCount', 0)));
        write('hasWalkable', Boolean(ev.hasWalkable));
        const loadedBms = Array.isArray(bookmarks) && bookmarks.length > 0
          ? bookmarks
          : (isBridgeProjectActive() ? ctx.sceneBookmarkNames : []);
        const activeSaved = isBridgeProjectActive() ? ctx.savedBookmarks : loadLocalSavedBookmarks();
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
          ctx.lastViewerConfig &&
          ctx.lastViewerConfig.solar &&
          typeof ctx.lastViewerConfig.solar.latitude === 'number' &&
          Number.isFinite(ctx.lastViewerConfig.solar.latitude)
        ) {
          applySolarMeta(ctx.lastViewerConfig.solar, hadSolar);
        } else {
          write('hasSolar', false);
          write('timeOfDayExpr', '');
          const curMood = String(read('viewMood', '') || '').trim();
          if (isNumericMood(curMood) || !ctx.userTouchedMood) {
            const baseMood =
              ctx.lastViewerConfig && typeof ctx.lastViewerConfig.mood === 'string'
                ? ctx.lastViewerConfig.mood.trim()
                : '';
            write('viewMood', baseMood);
          }
        }
      });
      write('modelSize', formatBoundsReadout(viewportElement()));
      if (Boolean(read('roomPreview', false))) void applyRoomPreview();
      completePendingCompile(elapsedLabel);
      if (ctx.queuedReplayPatches.length > 0 && !ctx.isReplayingPatches) {
        const batchPatches = ctx.queuedReplayPatches.splice(0, ctx.queuedReplayPatches.length);
        ctx.isReplayingPatches = true;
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
            ctx.isReplayingPatches = false;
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
      ctx.lastMeshClickAt = now;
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
        (ctx.lastPointerMods.shift || ctx.lastPointerMods.ctrl || ctx.lastPointerMods.meta) &&
        now - ctx.lastPointerMods.at < 500;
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
  'studio.setTimeOfDay': {
    run: ({args}) => {
      const raw = Number(args && args.hour);
      if (!Number.isFinite(raw)) return;
      const h = Math.max(0, Math.min(24, raw));
      const mood = normalizeSolarMood(args && args.mood);
      const prevMood = String(read('viewMood', '') || '').trim();
      ctx.userTouchedMood = true;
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
  'studio.loadDemo': {
    run: async ({args}) => {
      const id = String((args && args.id) || '').trim();
      if (!id) return;
      if (ctx.demoCatalog.length === 0) await loadDemoManifest();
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
        ctx.userTouchedView = true;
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
        ctx.userTouchedView = true;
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
        ctx.userTouchedView = true;
        batch(() => {
          write('viewExposureAuto', next);
          write('viewExposureAttr', nextAttr);
          write('viewExposureLabel', next ? 'Auto' : cur.toFixed(2));
        });
        if (tl) setAttrIfChanged(tl, 'exposure', nextAttr);
      } else if (key === 'toneMapping') {
        const s = String(raw || '').trim().toLowerCase();
        if (s !== 'neutral' && s !== 'aces' && s !== 'agx' && s !== 'reinhard') return;
        ctx.userTouchedView = true;
        write('viewToneMapping', s);
      } else if (key === 'bloom') {
        const n = Number(raw);
        if (!Number.isFinite(n)) return;
        const clamped = Math.max(0, Math.min(1, n));
        ctx.userTouchedView = true;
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
            : ctx.localPatchUndoDepth > 0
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
          if (qr && ctx.localPatchUndoDepth > 0) note += ' Fast patches are not included.';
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
};
