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

import {resolveDefaultFovBounds} from '../../lib/viewer_state.mjs';
import {resetLocalVersions} from './history.ts';
import {batch, ctx, read, rt, write} from './state.ts';
import {revokeSceneBlobUrls, sceneAssetUrl} from './utils.ts';
import {
  applyCameraAttrs,
  applyLayerState,
  applyViewerAttrs,
  cancelSafetyReveal,
  clearCameraAttrs,
  clearSelection,
  resetViewState,
  viewportElement,
} from './viewport.ts';

// TEMPORARY(S4a->S5): Delegates remaining host-side callers (direct_edit,
// recompileScript, compilePastedScript, restoreVersion, uploadOrOpenEntries)
// to `src/lib/project_lifecycle.mjs`.
export function applyProject(project, base, preserveView, navOpts) {
  if (!project || typeof project !== 'object') return;
  let size = 0;
  try {
    size = JSON.stringify(project).length;
  } catch {
    size = 0;
  }
  if (size > 0 && size <= 180_000) {
    rt.emitHostEvent({
      type: 'applyProject',
      project,
      base: String(base || ''),
      preserveView: Boolean(preserveView),
      navOpts: navOpts || null,
    });
  } else {
    rt.emitHostEvent({
      type: 'reloadBridgeProject',
      base: String(base || ''),
      preserveView: Boolean(preserveView),
      navOpts: navOpts || null,
    });
  }
}

export function openLocalScript(name, text, opts) {
  const o = opts || {};
  const sidecar = o.sidecar && typeof o.sidecar === 'object' ? o.sidecar : null;
  const scCam = sidecar && sidecar.camera && typeof sidecar.camera === 'object' ? sidecar.camera : null;
  const scViewer = sidecar && sidecar.viewer && typeof sidecar.viewer === 'object' ? sidecar.viewer : null;
  const title = o.title || (sidecar && sidecar.title) || name.replace(/\.m?js$/i, '');
  const demoId = o.demoId || '';
  const summary = o.summary || 'Initial script';
  const prevInline = String(read('inlineCode', ''));
  const scFovBounds = resolveDefaultFovBounds(scCam, scViewer || o.viewerConfig || null);
  rt.cancelDirectMediaBuild(true);
  cancelSafetyReveal();
  ctx.lastViewerConfig = scViewer || o.viewerConfig || null;
  ctx.activeExplicitConfig = sidecar;
  ctx.activeExplicitTitle = Boolean(o.title || (sidecar && sidecar.title));
  ctx.activeExplicitSubtitle = Boolean((sidecar && sidecar.subtitle) || o.subtitle);
  ctx.activeSceneThreeLiveApplied = false;
  ctx.hostOpenedScene = !o.fromController;
  ctx.userTouchedMood = false;
  write('viewMood', '');
  write('timeOfDayExpr', '');
  resetViewState(false);
  applyViewerAttrs(ctx.lastViewerConfig, null, false);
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
  ctx.scriptCompileStartedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  ctx.queuedReplayPatches = [];
  ctx.activeBridgePendingPatches = [];
  ctx.activeDirectSource = text;
  ctx.loadedDemoId = demoId;
  ctx.loadedDemoSource = demoId ? text : '';
  ctx.activeModelConfigUrl = '';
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
    ctx.lastCameraTarget = bt;
    ctx.sceneDefaultTarget = bt;
    ctx.lastWalkPitchDeg = NaN;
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
    ctx.explicitLayersFromBridge = false;
    applyLayerState([], [], '', '');
    write('hasChecks', false);
    write('checksSummary', '');
    write('checksItems', []);
    if (!(ctx.lastViewerConfig && ctx.lastViewerConfig.solar)) {
      write('solarLatitude', '');
      write('solarLongitude', '');
      write('northYaw', '');
    }
    write('hasSolar', false);
    write('hasWalkable', false);
    write('hasBookmarks', false);
    write('bookmarkNames', []);
  });
  rt.updateBackendStatus();
  rt.syncDocumentTitle();
  const tl = document.querySelector('three-live');
  if (tl && prevInline === text && typeof tl.executeScript === 'function') {
    tl.removeAttribute('src');
    tl.setAttribute('allow-client-scripts', '');
    Promise.resolve(tl.executeScript(text)).catch(() => {});
  }
}

export async function loadDemoManifest() {
  try {
    const res = await fetch(sceneAssetUrl('manifest.json'), {cache: 'no-store'});
    if (!res.ok) return;
    const list = await res.json();
    if (!Array.isArray(list)) return;
    ctx.demoCatalog = list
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
    write('demoScenes', ctx.demoCatalog.filter((p) => p.featured));
  } catch {
    // Demos are optional when served without a scenes/ directory.
  }
}
