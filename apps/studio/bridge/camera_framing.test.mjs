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

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {readStudioFile, readStudioJsx} from './_test_studio_source.mjs';
import {
  attachStudioController,
  createMockAetherRouter,
  readHostSource,
  readSharedLibSource,
  stageWebHostModule,
} from './_test_host_loader.mjs';
import {createBridgeServer, extractGlbSceneSummary} from './server.mjs';
import {createStudioMcpHandler, MCP_TOOLS} from './mcp.mjs';
import {computeRestoreHiddenMeshes, computeToggleCutaway} from '../src/lib/view_options.mjs';

import {
  buildAutoFrameSystemPrompt,
  closestLensPresetMm,
  focalLengthToVfovDeg,
  formatTargetMeters,
  isOrbitLevel,
  LENS_PRESETS,
  levelOrbitString,
  MAX_LENS_SHIFT,
  mergeBookmarkNames,
  parseAutoFrameResponse,
  parseMeters,
  parseOrbitString,
  parseTargetMeters,
  sanitizeCameraRelayPayload,
  sanitizeSavedBookmark,
  squareUpOrbitFromNormal,
  tiltToLensShift,
  upsertSavedBookmark,
  vfovDegToFocalLengthMm,
} from '../src/lib/camera_framing.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const studioDir = path.resolve(__dirname, '..');

test('focalLengthToVfovDeg matches 36x24mm full-frame vertical FOV presets', () => {
  assert.equal(focalLengthToVfovDeg(18), 67);
  assert.equal(focalLengthToVfovDeg(24), 53);
  assert.equal(focalLengthToVfovDeg(35), 38);
  assert.equal(focalLengthToVfovDeg(50), 27);
  for (const p of LENS_PRESETS) {
    assert.equal(focalLengthToVfovDeg(p.mm), p.vfovDeg);
    assert.equal(closestLensPresetMm(p.vfovDeg), p.mm);
  }
  assert.equal(closestLensPresetMm(61), 0);
  assert.equal(vfovDegToFocalLengthMm(53.13), 24);
});

test('parseOrbitString, levelOrbitString, and isOrbitLevel handle deg/rad and radii', () => {
  const deg = parseOrbitString('45deg 72.5deg 8.2m');
  assert.deepEqual(deg, {thetaDeg: 45, phiDeg: 72.5, radiusStr: '8.2m'});
  assert.equal(levelOrbitString('45deg 72.5deg 8.2m'), '45.00deg 90deg 8.2m');
  assert.equal(isOrbitLevel('45deg 72.5deg 8.2m'), false);
  assert.equal(isOrbitLevel('45deg 90deg 8.2m'), true);
  assert.equal(isOrbitLevel(`${Math.PI / 4}rad ${Math.PI / 2}rad 5m`), true);
  assert.equal(isOrbitLevel(89.5), true);
  assert.equal(isOrbitLevel(82), false);
});

test('squareUpOrbitFromNormal faces squarely along horizontal outward normal', () => {
  // +Z outward normal -> theta = 0deg
  assert.equal(squareUpOrbitFromNormal([0, 0, 1], '6m'), '0.00deg 90deg 6m');
  // +X outward normal -> theta = 90deg
  assert.equal(squareUpOrbitFromNormal([1, 0, 0], '6m'), '90.00deg 90deg 6m');
  // -X outward normal -> theta = -90deg
  assert.equal(squareUpOrbitFromNormal([-1, 0, 0], 'auto'), '-90.00deg 90deg auto');
  // Vertical floor/ceiling normal or missing normal -> null fallback
  assert.equal(squareUpOrbitFromNormal([0, 1, 0], '6m'), null);
  assert.equal(squareUpOrbitFromNormal([0, 0, 0], '6m'), null);
  assert.equal(squareUpOrbitFromNormal(null, '6m'), null);
  assert.equal(formatTargetMeters(1.2, 3, -4.56789), '1.2000m 3.0000m -4.5679m');
});

test('upsertSavedBookmark overwrites matching name in place and merges order cleanly', () => {
  let list = [];
  list = upsertSavedBookmark(list, {name: 'Kitchen', orbit: '10deg 90deg 5m', fovDeg: 53});
  list = upsertSavedBookmark(list, {name: 'Living', orbit: '40deg 90deg 6m', fovDeg: 67});
  // Update Kitchen case-insensitively in place (no duplicate, preserves index 0).
  list = upsertSavedBookmark(list, {name: 'kitchen', orbit: '15deg 90deg 4.5m', fovDeg: 38});
  assert.equal(list.length, 2);
  assert.equal(list[0].orbit, '15deg 90deg 4.5m');
  assert.equal(list[0].fovDeg, 38);
  assert.equal(list[1].name, 'Living');

  assert.equal(sanitizeSavedBookmark({name: '   '}), null);
  const clamped = sanitizeSavedBookmark({name: 'Tall', eyeHeight: 99, fovDeg: 200, lensShift: 0.9});
  assert.equal(clamped.eyeHeight, 4);
  assert.equal(clamped.fovDeg, 110);
  assert.equal(clamped.lensShift, 0.35);

  assert.deepEqual(mergeBookmarkNames(['Entry', 'Kitchen'], list), ['Entry', 'Kitchen', 'Living']);
});

test('Studio Phase A Frame controls maintain Web, Android, and iOS parity', () => {
  const indexSrc = readStudioJsx(studioDir);
  assert.match(indexSrc, /id="studio_frame_btn"/);
  assert.match(indexSrc, /id="studio_frame_popover"/);
  assert.match(indexSrc, /id="studio_frame_level_btn"/);
  assert.match(indexSrc, /id="studio_frame_lens_18"/);
  assert.match(indexSrc, /id="studio_frame_lens_50"/);
  assert.match(indexSrc, /id="studio_frame_update_bm_btn"/);
  assert.match(indexSrc, /maxFieldOfView=\{maxFieldOfView\}/);
  assert.match(indexSrc, /cameraAction=\{cameraAction\}/);
  assert.match(indexSrc, /bookmarkName=\{viewerBookmarkName\}/);
  assert.doesNotMatch(indexSrc, /bookmarkName=\{activeBookmark\}/);
  assert.match(indexSrc, /hitNX:\s*e\.hitNX/);
  assert.match(indexSrc, /min=\{20\}[\s\S]{0,180}aria-label="Walk field of view"/);

  const expectedHandlers = [
    'studio.onCameraChange',
    'studio.levelCamera',
    'studio.setLensMm',
    'studio.setEyeHeight',
    'studio.centerOnSelection',
    'studio.squareUpSelection',
  ];
  const sharedLibSrc = readSharedLibSource(studioDir);
  assert.ok(sharedLibSrc.includes('export function selectBookmark'), 'shared src/lib/ missing selectBookmark');
  assert.ok(sharedLibSrc.includes('export async function saveBookmarkView'), 'shared src/lib/ missing saveBookmarkView');
  assert.ok(sharedLibSrc.includes('/project/bookmarks'), 'shared src/lib/ missing /project/bookmarks');
  assert.ok(sharedLibSrc.includes('threeLive.readCamera'), 'shared src/lib/ missing threeLive.readCamera');
  for (const [platform, rel] of [
    ['web', 'src/host_functions/web.ts'],
    ['android', 'src/host_functions/android.kt'],
    ['ios', 'src/host_functions/ios.swift'],
  ]) {
    const src = readHostSource(platform, studioDir);
    for (const h of expectedHandlers) {
      assert.ok(src.includes(h), `${rel} missing ${h}`);
    }
    assert.ok(src.includes('maxFieldOfView'), `${rel} missing maxFieldOfView`);
    assert.ok(src.includes('cameraAction'), `${rel} missing cameraAction`);
    assert.ok(src.includes('viewerBookmarkName'), `${rel} missing viewerBookmarkName`);
    assert.ok(src.includes('bookmark_camera'), `${rel} missing bookmark_camera host event handler`);
  }
});

async function startBridge(projectDir) {
  const bridge = createBridgeServer({projectDir, host: '127.0.0.1', port: 0});
  await new Promise((resolve) => bridge.server.listen(0, '127.0.0.1', resolve));
  const {port} = bridge.server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => {
      bridge.server.closeAllConnections?.();
      return new Promise((resolve) => bridge.server.close(resolve));
    },
  };
}

test('POST /project/bookmarks persists and overwrites saved views in place without rebuild', async () => {
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-studio-bm-'));
  let srv = await startBridge(projectDir);
  try {
    const health = await (await fetch(srv.baseUrl + '/health')).json();
    assert.ok(health.capabilities.includes('bookmarks'));

    const r1 = await fetch(srv.baseUrl + '/project/bookmarks', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({name: 'Kitchen', orbit: '10deg 90deg 5m', fovDeg: 53}),
    });
    assert.equal(r1.status, 200);
    const d1 = await r1.json();
    assert.equal(d1.ok, true);
    assert.equal(d1.updated, false);
    assert.deepEqual(d1.bookmarkNames, ['Kitchen']);

    const r2 = await fetch(srv.baseUrl + '/project/bookmarks', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({name: 'kitchen', orbit: '22deg 90deg 4m', fovDeg: 38}),
    });
    assert.equal(r2.status, 200);
    const d2 = await r2.json();
    assert.equal(d2.updated, true);
    assert.equal(d2.savedBookmarks.length, 1);
    assert.equal(d2.savedBookmarks[0].orbit, '22deg 90deg 4m');
    assert.equal(d2.savedBookmarks[0].fovDeg, 38);

    const bad = await fetch(srv.baseUrl + '/project/bookmarks', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({name: '   '}),
    });
    assert.equal(bad.status, 400);

    // Persists across restart.
    await srv.close();
    srv = await startBridge(projectDir);
    const proj = await (await fetch(srv.baseUrl + '/project')).json();
    assert.equal(proj.hasBookmarks, true);
    assert.equal(proj.savedBookmarks.length, 1);
    assert.equal(proj.savedBookmarks[0].orbit, '22deg 90deg 4m');
  } finally {
    await srv.close();
    fs.rmSync(projectDir, {recursive: true, force: true});
  }
});

test('Updating an embedded bookmark in place clears viewerBookmarkName so re-select does not revert to stale GLB pose', async () => {
  const indexSrc = readStudioJsx(studioDir);
  assert.match(indexSrc, /bookmarkName=\{viewerBookmarkName\}/);
  assert.doesNotMatch(indexSrc, /bookmarkName=\{activeBookmark\}/);
  assert.doesNotMatch(indexSrc, /setActiveBookmark\(bookmarkNames\[0\]\)/);

  // Verify shared bookmarks controller only sets viewerBookmarkName = name in the !match branch,
  // and all 3 hosts handle `bookmark_camera` without keeping separate selectBookmark registrations.
  const bmSrc = fs.readFileSync(path.join(studioDir, 'src/lib/bookmarks.mjs'), 'utf8');
  const bmIdx = bmSrc.indexOf('export function selectBookmark');
  assert.ok(bmIdx >= 0, 'src/lib/bookmarks.mjs missing selectBookmark');
  const bmSlice = bmSrc.slice(bmIdx, bmIdx + 1800);
  assert.match(bmSlice, /write\('viewerBookmarkName', name\)/);
  assert.match(bmSlice, /write\('viewerBookmarkName', ''\)/);
  assert.match(bmSlice, /hasEyePos/);
  for (const [platform, rel] of [
    ['web', 'src/host_functions/web.ts'],
    ['android', 'src/host_functions/android.kt'],
    ['ios', 'src/host_functions/ios.swift'],
  ]) {
    const src = readHostSource(platform, studioDir);
    assert.ok(!src.includes('studio.selectBookmark'), `${rel} should not register removed studio.selectBookmark`);
    assert.ok(src.includes('bookmark_camera'), `${rel} missing bookmark_camera handler`);
  }

  // Runtime test on web.ts: select embedded Kitchen -> update in place -> select Living -> re-select Kitchen.
  const staged = stageWebHostModule({
    studioRoot: studioDir,
    prefix: 'studio-bm-override-',
  });
  const tmpDir = staged.tmpDir;
  const modPath = staged.entryPath;

  const state = new Map([
    ['hasModel', true],
    ['navigation', 'orbit'],
    ['title', 'House'],
    ['bookmarkNames', ['Kitchen', 'Living']],
    ['bridgeConnected', false],
  ]);
  const storage = new Map();
  const attrs = new Map();
  const cameraActions = [];
  const navCalls = [];
  let navMode = 'orbit';
  const mockViewer = {
    setAttribute(k, v) {
      attrs.set(k, String(v));
      if (k === 'data-camera-action') {
        const parsed = JSON.parse(String(v));
        cameraActions.push(parsed);
        navCalls.push('action:' + navMode);
      }
    },
    getAttribute(k) {
      return attrs.has(k) ? attrs.get(k) : null;
    },
    hasAttribute(k) {
      return attrs.has(k);
    },
    removeAttribute(k) {
      attrs.delete(k);
    },
    getNavigationMode() {
      return navMode;
    },
    setNavigationMode(m) {
      navMode = m;
      navCalls.push('nav:' + m);
    },
    walkthroughController: {
      getMode: () => navMode,
      setNavigationMode: (m) => {
        navMode = m;
        navCalls.push('nav:' + m);
      },
      getPose: () => ({position: [1.5, 0, -3.2], yawDeg: 42, pitchDeg: -4, eyeHeight: 1.25}),
    },
    getCameraOrbit() {
      return {theta: 0.4, phi: Math.PI / 2, radius: 4.5};
    },
    getCameraTarget() {
      return {x: 1, y: 1.5, z: -2};
    },
    async toBlob(opts) {
      toBlobCalls.push(opts);
      return null;
    },
  };
  const toBlobCalls = [];
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  const prevLs = globalThis.localStorage;
  const prevAether = globalThis.Aether;
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  const activeTimers = new Set();
  globalThis.setTimeout = (fn, ms, ...rest) => {
    const id = realSetTimeout(() => {
      activeTimers.delete(id);
      fn(...rest);
    }, ms);
    activeTimers.add(id);
    return id;
  };
  globalThis.clearTimeout = (id) => {
    activeTimers.delete(id);
    return realClearTimeout(id);
  };
  const aether = {
    read: (k) => state.get(k),
    write: (k, v) => {
      state.set(k, v);
      if (k === 'viewerBookmarkName') {
        if (v) attrs.set('data-bookmark-name', String(v));
        else attrs.delete('data-bookmark-name');
      }
    },
    batch: (fn) => fn(),
  };
  globalThis.Aether = aether;
  globalThis.window = {Aether: aether, location: {origin: 'http://127.0.0.1', href: 'http://127.0.0.1/', search: '', hash: ''}};
  globalThis.document = {querySelector: (sel) => (sel === 'three-live' || sel === 'ae-three-live' ? mockViewer : null)};
  globalThis.localStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k),
  };
  let ctrl = null;
  try {
    const mod = await import(pathToFileURL(modPath).href + '?t=' + Date.now());
    const router = createMockAetherRouter({loc: globalThis.window.location, doc: globalThis.document});
    ctrl = await attachStudioController({
      staged,
      aetherApi: aether,
      rawHosts: mod.default,
      router,
    });
    const hosts = ctrl.hosts;
    await hosts['studio.onSceneLoaded'].run({args: {hasBookmarks: true, bookmarkNamesJson: '["Kitchen","Living"]'}});
    assert.equal(state.get('viewerBookmarkName'), '');

    // 1. Select un-overridden embedded bookmark -> viewerBookmarkName forwards to <ThreeLive>.
    hosts['studio.selectBookmark'].run({args: {name: 'Kitchen'}});
    assert.equal(state.get('activeBookmark'), 'Kitchen');
    assert.equal(state.get('viewerBookmarkName'), 'Kitchen');

    // 2. Framing edit clears viewerBookmarkName while keeping activeBookmark for Update button.
    hosts['studio.levelCamera'].run({args: {}});
    assert.equal(state.get('activeBookmark'), 'Kitchen');
    assert.equal(state.get('viewerBookmarkName'), '');

    // 3. Update "Kitchen" in place -> saved override stored, viewerBookmarkName cleared.
    await hosts['studio.saveBookmarkView'].run({args: {name: 'Kitchen'}});
    assert.equal(state.get('activeBookmark'), 'Kitchen');
    assert.equal(state.get('viewerBookmarkName'), '');
    assert.deepEqual(state.get('bookmarkNames'), ['Kitchen', 'Living']);

    // 4. Switch to embedded "Living" -> viewerBookmarkName becomes "Living".
    hosts['studio.selectBookmark'].run({args: {name: 'Living'}});
    assert.equal(state.get('viewerBookmarkName'), 'Living');

    // 5. Re-select overridden "Kitchen" -> viewerBookmarkName stays '', data-bookmark-name removed, cameraAction emitted.
    const prevActions = cameraActions.length;
    hosts['studio.selectBookmark'].run({args: {name: 'Kitchen'}});
    assert.equal(state.get('activeBookmark'), 'Kitchen');
    assert.equal(state.get('viewerBookmarkName'), '');
    assert.equal(attrs.has('data-bookmark-name'), false);
    assert.equal(cameraActions.length, prevActions + 1);
    assert.equal(cameraActions[cameraActions.length - 1].jump, true);

    // 6. resetCamera clears viewerBookmarkName after selecting an embedded bookmark.
    hosts['studio.selectBookmark'].run({args: {name: 'Living'}});
    assert.equal(state.get('viewerBookmarkName'), 'Living');
    hosts['studio.resetCamera'].run({args: {}});
    assert.equal(state.get('viewerBookmarkName'), '');

    // 7. openAutoFrameAiSettings switches modal tab to direct via backendModalTab,
    //    collapses photoSettingsOpen, and leaves live & persisted backendMode untouched.
    state.set('backendMode', 'bridge');
    state.set('backendModalTab', '');
    state.set('photoSettingsOpen', true);
    state.set('backendModalOpen', false);
    storage.clear();
    hosts['studio.openAutoFrameAiSettings'].run({args: {}});
    assert.equal(state.get('backendMode'), 'bridge');
    assert.equal(state.get('backendModalTab'), 'direct');
    assert.equal(state.get('photoSettingsOpen'), false);
    assert.equal(state.get('backendModalOpen'), true);
    assert.equal(storage.has('studio.backendMode'), false);
    assert.equal(storage.has('backendMode'), false);
    // Explicitly picking a mode clears the temporary modal tab override.
    hosts['studio.setBackendMode'].run({args: {mode: 'direct'}});
    assert.equal(state.get('backendModalTab'), '');
    assert.equal(state.get('backendMode'), 'direct');
    // Embedded bookmark onBookmarkChange syncs cameraLensShift slider state.
    hosts['studio.onBookmarkChange'].run({args: {name: 'Hero', lensShift: 0.18}});
    assert.equal(state.get('activeBookmark'), 'Hero');
    assert.equal(state.get('cameraLensShift'), 0.18);

    // 8. Switching from walkthrough to an orbit saved bookmark exits walkthrough
    //    BEFORE emitting data-camera-action (so deactivateWalkthrough does not clobber pose).
    navMode = 'walkthrough';
    state.set('navigation', 'walkthrough');
    navCalls.length = 0;
    hosts['studio.selectBookmark'].run({args: {name: 'Kitchen'}});
    assert.equal(navMode, 'orbit');
    assert.deepEqual(navCalls.slice(0, 2), ['nav:orbit', 'action:orbit']);

    // 9. When connected to an active bridge without --frame-cmd, openAutoFrameAiSettings
    //    stays on the Bridge tab, shows a context notice, collapses runner setup, and leaves backendMode intact.
    state.set('backendMode', 'bridge');
    state.set('bridgeConnected', true);
    state.set('bridgeAgent', 'Agent');
    state.set('activeDemoId', '');
    state.set('bridgeSetupOpen', true);
    state.set('backendModalOpen', false);
    storage.clear();
    hosts['studio.openAutoFrameAiSettings'].run({args: {}});
    assert.equal(state.get('backendModalTab'), 'bridge');
    assert.equal(state.get('backendMode'), 'bridge');
    assert.equal(state.get('bridgeSetupOpen'), false);
    assert.equal(state.get('backendModalContext'), 'auto-frame');
    assert.match(String(state.get('backendModalNotice')), /--frame-cmd/);
    assert.equal(state.get('bridgeHasAgent'), true);
    assert.equal(state.get('bridgeHasAutoFrame'), false);
    assert.equal(storage.has('studio.backendMode'), false);

    // On a local demo while bridge is connected in the background, steer to Direct API with a clear notice.
    state.set('activeDemoId', 'sample-demo');
    hosts['studio.openAutoFrameAiSettings'].run({args: {}});
    assert.equal(state.get('backendModalTab'), 'direct');
    assert.match(String(state.get('backendModalNotice')), /local or demo/i);

    // Saving Direct API settings from Auto-frame context clears the notice/error and closes the modal.
    state.set('directProvider', 'gemini');
    state.set('directApiKey', 'test-key');
    state.set('directModel', 'gemini-2.5-flash');
    state.set('frameAutoError', 'old error');
    hosts['studio.saveDirectSettings'].run({args: {}});
    assert.equal(state.get('backendModalNotice'), '');
    assert.equal(state.get('backendModalContext'), '');
    assert.equal(state.get('frameAutoError'), '');
    assert.equal(state.get('backendModalOpen'), false);

    // 10. Photo capture defaults to 4:3 on landscape viewports and switching to 3:4
    //     clears prior Photoreal state and re-captures at 1440x1920.
    globalThis.window.innerWidth = 1280;
    globalThis.window.innerHeight = 800;
    state.set('hasModel', true);
    state.set('photoOrientation', '');
    toBlobCalls.length = 0;
    await hosts['studio.shootPhoto'].run({args: {action: 'photoreal'}});
    assert.equal(state.get('photoOrientation'), 'landscape');
    assert.equal(toBlobCalls.length, 1);
    assert.equal(toBlobCalls[0].width, 1920);
    assert.equal(toBlobCalls[0].height, 1440);

    state.set('photoRealDataUrl', 'data:image/png;base64,AAA');
    state.set('photoError', 'stale error');
    state.set('photoTweak', 'warmer light');
    state.set('photoViewMode', 'split');
    await hosts['studio.setPhotoOrientation'].run({args: {orientation: 'portrait'}});
    assert.equal(state.get('photoOrientation'), 'portrait');
    assert.equal(state.get('photoRealDataUrl'), '');
    assert.equal(state.get('photoError'), '');
    assert.equal(state.get('photoTweak'), '');
    assert.equal(state.get('photoViewMode'), '3d');
    assert.equal(toBlobCalls.length, 2);
    assert.equal(toBlobCalls[1].width, 1440);
    assert.equal(toBlobCalls[1].height, 1920);

    // 11. Auto-frame captures at the active photo aspect (576x768 for 3:4, 768x576 for 4:3)
    //     and saving a Direct Anthropic key from Auto-frame context closes the modal even while photoOpen.
    state.set('photoOpen', true);
    state.set('photoOrientation', 'portrait');
    state.set('directProvider', 'anthropic');
    state.set('directApiKey', 'sk-ant-test');
    state.set('directModel', 'claude-sonnet-4-20250514');
    state.set('backendModalOpen', true);
    state.set('backendModalContext', 'auto-frame');
    state.set('frameAutoError', 'missing key');
    hosts['studio.saveDirectSettings'].run({args: {}});
    assert.equal(state.get('backendModalOpen'), false);
    assert.equal(state.get('frameAutoError'), '');
    assert.equal(state.get('photoOpen'), true);

    toBlobCalls.length = 0;
    await hosts['studio.autoFrameShot'].run({args: {}});
    assert.equal(toBlobCalls.length, 1);
    assert.equal(toBlobCalls[0].width, 576);
    assert.equal(toBlobCalls[0].height, 768);
    // Step failed (mock toBlob returns null) without moving camera -> frameHasUndo cleared.
    assert.equal(state.get('frameHasUndo'), false);
    assert.equal(state.get('frameAutoBusy'), false);

    state.set('photoOrientation', 'landscape');
    toBlobCalls.length = 0;
    await hosts['studio.autoFrameShot'].run({args: {}});
    assert.equal(toBlobCalls.length, 1);
    assert.equal(toBlobCalls[0].width, 768);
    assert.equal(toBlobCalls[0].height, 576);

    // 12. Live Viewfinder Photo mode: enters without opening static overlay, computes matte,
    //     toggles orientation without capturing, allows mesh selection, and exits cleanly.
    globalThis.window.innerWidth = 1280;
    globalThis.window.innerHeight = 800;
    state.set('photoOpen', false);
    state.set('photoOrientation', '');
    state.set('drawerOpen', true);
    state.set('activeTab', 'inspect');
    state.set('layersOpen', true);
    state.set('sunOpen', true);
    hosts['studio.enterPhotoMode'].run({args: {}});
    assert.equal(state.get('photoMode'), true);
    assert.equal(state.get('photoOpen'), false);
    assert.equal(state.get('drawerOpen'), true); // preserved so Exit restores it
    assert.equal(state.get('layersOpen'), false);
    assert.equal(state.get('sunOpen'), false);
    assert.equal(state.get('photoOrientation'), 'landscape');
    assert.equal(state.get('vfFrameW'), '1067px');
    assert.equal(state.get('vfPadX'), '106px');

    toBlobCalls.length = 0;
    await hosts['studio.setPhotoOrientation'].run({args: {orientation: 'portrait'}});
    assert.equal(toBlobCalls.length, 0);
    assert.equal(state.get('vfFrameW'), '600px');
    assert.equal(state.get('vfPadX'), '340px');

    // Mesh clicks work inside Photo viewfinder even when drawer is on inspect tab.
    await hosts['studio.onMeshClick'].run({args: {mesh: 'pendant_light', nodeIndex: 4, hitX: 0, hitY: 2, hitZ: 0}});
    assert.equal(state.get('selectedMeshes'), 'pendant_light');

    // Exit clears photoMode and selection (since drawer is not on edit).
    hosts['studio.exitPhotoMode'].run({args: {}});
    assert.equal(state.get('photoMode'), false);
    assert.equal(state.get('photoOpen'), false);
    assert.equal(state.get('selectedMeshes'), '');

    // 13. Prefer synchronous toDataURL over async toBlob when available (prevents canvas resize flicker).
    const toDataUrlCalls = [];
    mockViewer.toDataURL = (opts) => {
      toDataUrlCalls.push(opts);
      return '';
    };
    toBlobCalls.length = 0;
    await hosts['studio.shootPhoto'].run({args: {action: 'save'}});
    assert.equal(toDataUrlCalls.length, 1);
    assert.equal(toDataUrlCalls[0].width, 1440);
    assert.equal(toDataUrlCalls[0].height, 1920);
    delete mockViewer.toDataURL;

    // 14. Auto tilt-to-shift inside studio.levelCamera (orbit & walkthrough) and shift resets.
    let mockOrbit = {theta: 0, phi: (98.5308 * Math.PI) / 180, radius: Math.hypot(10, 1.5)};
    let mockTarget = {x: 0, y: 3, z: 0};
    let mockFov = 53;
    let mockPitch = 10;
    const origGetOrbit = mockViewer.getCameraOrbit;
    const origGetTarget = mockViewer.getCameraTarget;
    const origGetPose = mockViewer.walkthroughController.getPose;
    mockViewer.getCameraOrbit = () => mockOrbit;
    mockViewer.getCameraTarget = () => mockTarget;
    mockViewer.getFieldOfView = () => mockFov;
    mockViewer.walkthroughController.getPose = () => ({
      position: [1.5, 0, -3.2],
      yawDeg: 42,
      pitchDeg: mockPitch,
      eyeHeight: 1.25,
    });
    try {
      // Orbit looking up from sidewalk (eye y=1.5 -> target y=3.0 at 10m horizontal, 53deg FOV).
      navMode = 'orbit';
      state.set('navigation', 'orbit');
      state.set('cameraLensShift', 0);
      state.set('pinnedCameraTarget', '');
      hosts['studio.levelCamera'].run({args: {}});
      const upShift = state.get('cameraLensShift');
      assert.ok(Math.abs(upShift - 0.1504) < 1e-3, `expected ~0.1504, got ${upShift}`);
      assert.equal(attrs.get('camera-lens-shift'), upShift.toFixed(4));
      const upOrbit = parseOrbitString(state.get('pinnedCameraOrbit'));
      const upTarget = parseTargetMeters(state.get('pinnedCameraTarget'));
      assert.equal(upOrbit.phiDeg, 90);
      assert.ok(Math.abs(parseMeters(upOrbit.radiusStr) - 10) < 0.01);
      assert.ok(Math.abs(upTarget.y - 1.5) < 0.01);
      assert.equal(cameraActions[cameraActions.length - 1].jump, true);

      // Repeat click while already level preserves existing shift.
      mockOrbit = {theta: 0, phi: Math.PI / 2, radius: parseMeters(upOrbit.radiusStr)};
      mockTarget = upTarget;
      hosts['studio.levelCamera'].run({args: {}});
      assert.equal(state.get('cameraLensShift'), upShift);

      // Sequential downward tilt cancels the existing positive shift back to 0.
      mockOrbit = {theta: 0, phi: ((90 - 8.5308) * Math.PI) / 180, radius: 10};
      hosts['studio.levelCamera'].run({args: {}});
      assert.equal(state.get('cameraLensShift'), 0);
      assert.equal(attrs.has('camera-lens-shift'), false);

      // Orbit looking down (eye y=4.5 -> target y=3.0) produces negative lens shift (fall).
      mockOrbit = {theta: 0, phi: (81.4692 * Math.PI) / 180, radius: Math.hypot(10, 1.5)};
      mockTarget = {x: 0, y: 3, z: 0};
      hosts['studio.levelCamera'].run({args: {}});
      assert.ok(Math.abs(state.get('cameraLensShift') + 0.1504) < 1e-3);
      assert.ok(Math.abs(parseTargetMeters(state.get('pinnedCameraTarget')).y - 4.5) < 0.01);

      // Steep downward tilt clamps at -0.35 and keeps original target y=3.0 at screen center.
      state.set('cameraLensShift', 0);
      mockFov = 30;
      mockOrbit = {theta: 0, phi: Math.PI / 4, radius: 10};
      mockTarget = {x: 0, y: 3, z: 0};
      hosts['studio.levelCamera'].run({args: {}});
      assert.equal(state.get('cameraLensShift'), -MAX_LENS_SHIFT);
      const steepR = parseMeters(parseOrbitString(state.get('pinnedCameraOrbit')).radiusStr);
      const steepTy = parseTargetMeters(state.get('pinnedCameraTarget')).y;
      const centerYAtTarget = steepTy + steepR * 2 * (-MAX_LENS_SHIFT) * Math.tan((15 * Math.PI) / 180);
      assert.ok(Math.abs(centerYAtTarget - 3.0) < 0.01);

      // Tilted orbit with no target (after closeProject) resets shift to 0 instead of double-shifting.
      await hosts['studio.closeProject'].run({args: {}});
      mockTarget = null;
      state.set('pinnedCameraTarget', '');
      state.set('cameraLensShift', -0.2);
      mockOrbit = {theta: 0, phi: (102 * Math.PI) / 180, radius: 10};
      hosts['studio.levelCamera'].run({args: {}});
      assert.equal(state.get('cameraLensShift'), 0);
      assert.equal(attrs.has('camera-lens-shift'), false);

      // Walkthrough tilt converts live pitchDeg into lens shift and levels with jump.
      navMode = 'walkthrough';
      state.set('navigation', 'walkthrough');
      mockFov = 53;
      mockPitch = 10;
      hosts['studio.levelCamera'].run({args: {}});
      const walkShift = state.get('cameraLensShift');
      const expectedWalk = tiltToLensShift(10, 53, 0).shift;
      assert.equal(walkShift, expectedWalk);
      assert.equal(attrs.get('camera-lens-shift'), expectedWalk.toFixed(4));
      assert.equal(cameraActions[cameraActions.length - 1].jump, true);

      // centerOnSelection, squareUpSelection, and resetCamera clear cameraLensShift.
      state.set('selections', [{mesh: 'window', hitX: 1, hitY: 2, hitZ: 3, hitNX: 0, hitNY: 0, hitNZ: 1}]);
      hosts['studio.centerOnSelection'].run({args: {}});
      assert.equal(state.get('cameraLensShift'), 0);
      assert.equal(attrs.has('camera-lens-shift'), false);

      state.set('cameraLensShift', 0.2);
      attrs.set('camera-lens-shift', '0.2000');
      hosts['studio.squareUpSelection'].run({args: {}});
      assert.equal(state.get('cameraLensShift'), 0);
      assert.equal(attrs.has('camera-lens-shift'), false);

      state.set('cameraLensShift', -0.2);
      attrs.set('camera-lens-shift', '-0.2000');
      hosts['studio.resetCamera'].run({args: {}});
      assert.equal(state.get('cameraLensShift'), 0);
      assert.equal(attrs.has('camera-lens-shift'), false);

      // 15. Behavioral mobile/demo path: empty pinnedCameraTarget + no getCameraTarget()
      //     (after closeProject -> onSceneLoaded -> onCameraChange -> levelCamera -> resetCamera).
      mockTarget = null;
      const origGetOrbit15 = mockViewer.getCameraOrbit;
      mockViewer.getCameraOrbit = () => null;
      try {
        state.set('defaultCameraTarget', '');
        state.set('pinnedCameraTarget', '');
        state.set('lastCameraOrbit', '');
        state.set('fieldOfView', '53deg');
        await hosts['studio.closeProject'].run({args: {}});
        await hosts['studio.onSceneLoaded'].run({
          args: {meshCount: 12, triCount: 240, cameraTarget: '0.0000m 1.5500m 0.0000m'},
        });
        assert.equal(state.get('pinnedCameraTarget'), '');
        hosts['studio.onCameraChange'].run({args: {orbit: '40deg 102deg 5.0m', phi: 102}});
        hosts['studio.levelCamera'].run({args: {}});
        assert.ok(state.get('cameraLensShift') > 0.2, `expected >0.2 shift, got ${state.get('cameraLensShift')}`);
        const leveledDemoTarget = parseTargetMeters(state.get('pinnedCameraTarget'));
        assert.ok(leveledDemoTarget && leveledDemoTarget.y < 1.55);

        // Post-reset retains sceneDefaultTarget so immediate Level 90 still tilt-shifts.
        hosts['studio.resetCamera'].run({args: {}});
        assert.equal(state.get('pinnedCameraTarget'), '');
        assert.equal(state.get('cameraLensShift'), 0);
        hosts['studio.onCameraChange'].run({args: {orbit: '40deg 78deg 5.0m', phi: 78}});
        hosts['studio.levelCamera'].run({args: {}});
        assert.ok(state.get('cameraLensShift') < -0.2);

        // Walkthrough pitchDeg event drives levelCamera when live getPose() is unavailable,
        // without overwriting lastCameraOrbit, and dock Orbit/Walk switch clears shift.
        const savedOrbit = state.get('lastCameraOrbit');
        hosts['studio.setNavigation'].run({args: {mode: 'walkthrough'}});
        assert.equal(state.get('cameraLensShift'), 0);
        assert.equal(attrs.has('camera-lens-shift'), false);
        mockViewer.walkthroughController.getPose = () => null;
        hosts['studio.onCameraChange'].run({args: {orbit: '', phi: 80, pitchDeg: 10}});
        assert.equal(state.get('lastCameraOrbit'), savedOrbit);
        assert.equal(state.get('frameIsLevel'), false);
        hosts['studio.levelCamera'].run({args: {}});
        assert.equal(state.get('cameraLensShift'), tiltToLensShift(10, 53, 0).shift);
        // Switching back to Orbit clears Walk's shift (no manual slider to clear it otherwise).
        state.set('defaultFieldOfView', '30deg');
        hosts['studio.setNavigation'].run({args: {mode: 'orbit'}});
        assert.equal(state.get('cameraLensShift'), 0);
        assert.equal(attrs.has('camera-lens-shift'), false);
        assert.equal(state.get('fieldOfView'), '30deg');
      } finally {
        mockViewer.getCameraOrbit = origGetOrbit15;
      }
    } finally {
      mockViewer.getCameraOrbit = origGetOrbit;
      mockViewer.getCameraTarget = origGetTarget;
      delete mockViewer.getFieldOfView;
      mockViewer.walkthroughController.getPose = origGetPose;
    }
  } finally {
    for (const id of activeTimers) realClearTimeout(id);
    globalThis.setTimeout = realSetTimeout;
    globalThis.clearTimeout = realClearTimeout;
    globalThis.window = prevWin;
    globalThis.document = prevDoc;
    globalThis.localStorage = prevLs;
    globalThis.Aether = prevAether;
    if (ctrl) ctrl.dispose();
    fs.rmSync(tmpDir, {recursive: true, force: true});
  }
});

test('Auto-frame prompt/parser clamps bounds and enforces strict JSON', () => {
  const sys = buildAutoFrameSystemPrompt();
  assert.match(sys, /ONLY the virtual camera/i);
  assert.match(sys, /6 framing rules/i);
  assert.match(sys, /4:3 landscape or 3:4 portrait/i);

  const parsed = parseAutoFrameResponse(
    '```json\n{"done":false,"navigation":"orbit","orbit":"32.5deg 220deg -5m","target":"1m 2m 3m","fovDeg":140,"critique":"  Step   back  "}\n```',
  );
  assert.equal(parsed.done, false);
  assert.equal(parsed.orbit, '32.50deg 179.00deg 0.100m');
  assert.equal(parsed.target, '1.0000m 2.0000m 3.0000m');
  assert.equal(parsed.fovDeg, 100);
  assert.equal(parsed.critique, 'Step back');

  const doneOnly = parseAutoFrameResponse('{"done":true,"critique":"Balanced framing"}');
  assert.equal(doneOnly.done, true);
  assert.throws(() => parseAutoFrameResponse('not json'));
  assert.throws(() => parseAutoFrameResponse('{"done":false}'));

  const clamped = sanitizeCameraRelayPayload({fovDeg: 5, eyeHeight: 9, pitchDeg: -120});
  assert.equal(clamped.fovDeg, 18);
  assert.equal(clamped.eyeHeight, 4);
  assert.equal(clamped.pitchDeg, -85);

  // Null/empty/boolean optional fields from LLM JSON must be ignored, not coerced to 0.
  const nulls = sanitizeCameraRelayPayload({
    orbit: '10deg 90deg 5m',
    fovDeg: null,
    eyeHeight: null,
    yawDeg: '',
    pitchDeg: false,
    eyePosition: [null, null, null],
  });
  assert.equal(nulls.fovDeg, undefined);
  assert.equal(nulls.eyeHeight, undefined);
  assert.equal(nulls.yawDeg, undefined);
  assert.equal(nulls.pitchDeg, undefined);
  assert.equal(nulls.eyePosition, undefined);
});

test('Phase B bridge camera relay, scene-summary, /project/frame, MCP tools & UI parity', async () => {
  // UI parity: 1-click Auto-frame button with NO prompt input box inside Frame popover.
  const indexSrc = readStudioJsx(studioDir);
  assert.match(indexSrc, /id="studio_frame_auto_btn"/);
  assert.match(indexSrc, /id="studio_frame_auto_cancel_btn"/);
  assert.match(indexSrc, /id="studio_frame_undo_btn"/);
  assert.match(indexSrc, /id="studio_frame_auto_error"/);
  assert.doesNotMatch(indexSrc, /studio_frame_auto_prompt|studio_frame_prompt_input/);
  assert.match(indexSrc, /id="studio_frame_error_settings_btn"[\s\S]{0,200}studio\.openAutoFrameAiSettings/);
  // Auto-frame lives inside the Live Viewfinder bar (not inside #studio_frame_popover or normal #studio_dock).
  const rootSrc = readStudioFile('index.tsx', studioDir);
  const vfSrc = readStudioFile('components/ViewfinderHud.tsx', studioDir);
  const dockSrc = readStudioFile('components/BottomDock.tsx', studioDir);
  const framePopStart = vfSrc.indexOf('id="studio_frame_popover"');
  const vfBarStart = vfSrc.indexOf('id="studio_viewfinder_bar"');
  assert.ok(framePopStart > 0 && vfBarStart > framePopStart);
  assert.ok(
    rootSrc.indexOf('<ViewfinderFrameControls') > 0 &&
      rootSrc.indexOf('<ViewfinderFrameControls') < rootSrc.indexOf('<ViewfinderBottomBar') &&
      rootSrc.indexOf('<ViewfinderBottomBar') < rootSrc.indexOf('<BottomDock') &&
      rootSrc.indexOf('<BottomDock') < rootSrc.indexOf('id="studio_drawer"'),
  );
  const framePopoverSrc = vfSrc.slice(framePopStart, vfBarStart);
  const vfBarSrc = vfSrc.slice(vfBarStart);
  assert.doesNotMatch(framePopoverSrc, /studio_frame_auto_btn|studio\.autoFrameShot/);
  assert.doesNotMatch(dockSrc, /studio_frame_btn|studio_frame_auto_btn|studio\.autoFrameShot/);
  assert.match(dockSrc, /id="studio_photo_btn"[\s\S]{0,200}studio\.enterPhotoMode/);
  assert.match(vfBarSrc, /id="studio_frame_auto_btn"[\s\S]{0,400}studio\.autoFrameShot/);
  assert.match(vfBarSrc, /id="studio_frame_btn"[\s\S]{0,400}Adjust ▾/);
  assert.match(indexSrc, /const showBookmarkStrip = !photoMode && bookmarkNames\.length > 0/);
  assert.match(indexSrc, /const \[appReady, setAppReady\] = useState\(false\)/);
  assert.match(indexSrc, /\{appReady && !hasModel && \(/);
  assert.match(indexSrc, /id="studio_frame_auto_status"/);
  assert.match(indexSrc, /id="studio_frame_auto_error"/);
  assert.match(indexSrc, /id="studio_backend_modal_notice"/);
  assert.match(indexSrc, /id="studio_backend_modal_done"/);
  assert.match(indexSrc, /id="studio_backend_modal_x"/);
  assert.match(indexSrc, /id="studio_bridge_capabilities"/);
  assert.match(indexSrc, /id="studio_bridge_setup_toggle"/);
  assert.match(indexSrc, /AI CONNECTION/);
  assert.doesNotMatch(indexSrc, /3D EDITING BACKEND \(EDIT PANE\)/);
  assert.match(indexSrc, /walkPoseJson:\s*e\.walkPoseJson/);
  for (const [platform, rel] of [
    ['web', 'src/host_functions/web.ts'],
    ['android', 'src/host_functions/android.kt'],
    ['ios', 'src/host_functions/ios.swift'],
  ]) {
    const src = readHostSource(platform, studioDir);
    for (const h of [
      'studio.autoFrameShot',
      'studio.cancelAutoFrame',
      'studio.undoFrame',
      'studio.dismissFrameError',
      'studio.openAutoFrameAiSettings',
      'studio.setPhotoOrientation',
      'bridgeHasAgent',
      'bridgeHasPhotoreal',
      'bridgeHasAutoFrame',
      'backendModalNotice',
      'backendModalContext',
      'bridgeSetupOpen',
      'photoOrientation',
      'photoMode',
      'aspectRatio',
      'studio.enterPhotoMode',
      'studio.exitPhotoMode',
      'studio.reframePhoto',
      'studio.shootPhoto',
      '/project/frame',
      '/project/scene-summary',
      'capture_request',
      'eyePosition',
    ]) {
      assert.ok(src.includes(h), `${rel} missing ${h}`);
    }
    if (rel !== 'src/host_functions/web.ts') {
      assert.ok(src.includes('walkPoseJson'), `${rel} missing walkPoseJson`);
    }
  }
  const sharedLibSrc = readSharedLibSource(studioDir);
  assert.ok(sharedLibSrc.includes("'appReady'"), 'shared src/lib/ must manage appReady');
  const webSrc = readHostSource('web', studioDir);
  assert.match(
    webSrc,
    /function callDirectVisionAutoFrame[\s\S]{0,600}anthropic-dangerous-direct-browser-access/,
  );
  assert.ok(webSrc.includes('exitWalkthroughIfEnteringOrbit'));
  assert.ok(webSrc.includes('captureWalkthroughPose'));

  // MCP declares studio_set_camera & studio_capture_viewport.
  const toolNames = MCP_TOOLS.map((t) => t.name);
  assert.ok(toolNames.includes('studio_set_camera'));
  assert.ok(toolNames.includes('studio_capture_viewport'));

  // Minimal GLB with a translated named node for scene-summary.
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-studio-frame-'));
  const gltf = {
    asset: {version: '2.0'},
    scene: 0,
    scenes: [{nodes: [0]}],
    nodes: [{name: 'HeroWall', mesh: 0, translation: [2, 1, 0]}],
    meshes: [{name: 'HeroWall', primitives: [{attributes: {POSITION: 0}}]}],
    accessors: [{count: 8, min: [-1, -1, -0.2], max: [1, 1, 0.2]}],
  };
  const jsonBuf = Buffer.from(JSON.stringify(gltf), 'utf8');
  const pad = (4 - (jsonBuf.length % 4)) % 4;
  const padded = Buffer.concat([jsonBuf, Buffer.alloc(pad, 0x20)]);
  const hdr = Buffer.alloc(20);
  hdr.writeUInt32LE(0x46546c67, 0);
  hdr.writeUInt32LE(2, 4);
  hdr.writeUInt32LE(20 + padded.length, 8);
  hdr.writeUInt32LE(padded.length, 12);
  hdr.writeUInt32LE(0x4e4f534a, 16);
  const glbPath = path.join(projectDir, 'scene.glb');
  fs.writeFileSync(glbPath, Buffer.concat([hdr, padded]));

  const summary = extractGlbSceneSummary(glbPath);
  assert.equal(summary.items.length, 1);
  assert.deepEqual(summary.items[0].center, [2, 1, 0]);
  assert.deepEqual(summary.items[0].size, [2, 2, 0.4]);

  // Bridge without --frame-cmd returns 501.
  const srvNoFrame = await startBridge(projectDir);
  try {
    const r501 = await fetch(srvNoFrame.baseUrl + '/project/frame', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({imageBase64: 'AA=='}),
    });
    assert.equal(r501.status, 501);
  } finally {
    await srvNoFrame.close();
  }

  // Bridge with --frame-cmd + SSE capture relay + MCP tools.
  const fakeScript = path.join(projectDir, 'frame.mjs');
  fs.writeFileSync(
    fakeScript,
    `import fs from 'node:fs'; fs.writeFileSync(process.env.STUDIO_FRAME_OUT_FILE, JSON.stringify({done:true,orbit:'20deg 90deg 6m',fovDeg:53,critique:'Looks sharp'}));`,
  );
  const bridge = createBridgeServer({
    projectDir,
    model: 'scene.glb',
    host: '127.0.0.1',
    port: 0,
    frameCmd: `${JSON.stringify(process.execPath)} ${JSON.stringify(fakeScript)}`,
  });
  await new Promise((resolve) => bridge.server.listen(0, '127.0.0.1', resolve));
  const {port} = bridge.server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    const health = await (await fetch(baseUrl + '/health')).json();
    assert.ok(health.capabilities.includes('auto-frame'));
    assert.ok(health.capabilities.includes('camera-relay'));

    const sumRes = await (await fetch(baseUrl + '/project/scene-summary')).json();
    assert.equal(sumRes.ok, true);
    assert.equal(sumRes.items[0].name, 'HeroWall');

    const frRes = await (
      await fetch(baseUrl + '/project/frame', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({imageBase64: 'AA==', step: 1}),
      })
    ).json();
    assert.equal(frRes.ok, true);
    assert.equal(frRes.proposal.done, true);
    assert.equal(frRes.proposal.fovDeg, 53);

    // Subscribe to /events and verify studio_set_camera + studio_capture_viewport relay.
    const sseAbort = new AbortController();
    const sseEvents = [];
    const sseResp = await fetch(baseUrl + '/events', {signal: sseAbort.signal});
    const reader = sseResp.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    const pump = (async () => {
      try {
        while (true) {
          const {value, done} = await reader.read();
          if (done) break;
          buf += decoder.decode(value, {stream: true});
          const lines = buf.split('\n');
          buf = lines.pop() || '';
          for (const line of lines) {
            if (!line.startsWith('data:')) continue;
            const ev = JSON.parse(line.slice(5).trim());
            sseEvents.push(ev);
            if (ev.type === 'capture_request') {
              await fetch(baseUrl + '/context/capture-result/' + ev.requestId, {
                method: 'POST',
                headers: {'Content-Type': 'application/json'},
                body: JSON.stringify({imageBase64: 'iVBORw==', mimeType: 'image/png', width: 64, height: 48, fovDeg: 53}),
              });
            }
          }
        }
      } catch {
        // Aborted on cleanup.
      }
    })();

    const mcp = createStudioMcpHandler({bridgeUrl: baseUrl});
    const setRes = await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {name: 'studio_set_camera', arguments: {orbit: '30deg 90deg 7m', fovDeg: 38}},
    });
    assert.equal(setRes.result.isError, undefined);

    const capRes = await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {name: 'studio_capture_viewport', arguments: {maxDimension: 512}},
    });
    assert.equal(capRes.result.isError, undefined);
    assert.equal(capRes.result.content[0].type, 'image');
    assert.equal(capRes.result.content[0].data, 'iVBORw==');
    assert.ok(sseEvents.some((e) => e.type === 'camera' && e.camera.fovDeg === 38));

    sseAbort.abort();
    await pump;
  } finally {
    bridge.close();
    bridge.server.closeAllConnections?.();
    await new Promise((resolve) => bridge.server.close(resolve));
    fs.rmSync(projectDir, {recursive: true, force: true});
  }
});

test('Phase C lens shift, cutaway, hiddenMeshes & bookmark fovDeg/lensShift parity', () => {
  const repoRoot = path.resolve(studioDir, '../..');
  const indexSrc = readStudioJsx(studioDir);
  assert.doesNotMatch(indexSrc, /aria-label="Vertical lens shift"/);
  assert.doesNotMatch(indexSrc, /id="studio_frame_shift_reset_btn"/);
  assert.doesNotMatch(indexSrc, /studio\.setLensShift/);
  assert.match(indexSrc, /Aether\.host\('studio\.setNavigation'/);
  assert.match(indexSrc, /cameraTarget:\s*e\.cameraTarget/);
  assert.match(indexSrc, /target:\s*e\.target/);
  assert.match(indexSrc, /pitchDeg:\s*e\.pitchDeg/);
  assert.match(indexSrc, /id="studio_frame_cutaway_btn"/);
  assert.match(indexSrc, /id="studio_frame_hide_sel_btn"/);
  assert.match(indexSrc, /id="studio_frame_restore_hidden_btn"/);
  assert.match(indexSrc, /cameraLensShift=\{cameraLensShift\}/);
  assert.match(indexSrc, /cutaway=\{cutawayMode\}/);
  assert.match(indexSrc, /hiddenMeshes=\{hiddenMeshesStr\}/);

  for (const [platform, rel] of [
    ['web', 'src/host_functions/web.ts'],
    ['android', 'src/host_functions/android.kt'],
    ['ios', 'src/host_functions/ios.swift'],
  ]) {
    const src = readHostSource(platform, studioDir);
    assert.ok(!src.includes('studio.setLensShift'), `${rel} should not register studio.setLensShift`);
    for (const h of [
      'frameTiltToLensShift',
      'frameParseTargetMeters',
      'studio.setNavigation',
      'lastCameraTarget',
      'sceneDefaultTarget',
      'lastWalkPitchDeg',
    ]) {
      assert.ok(src.includes(h), `${rel} missing ${h}`);
    }
    assert.ok(!src.includes('studio.hideSelectedMeshes'), `${rel} should not register studio.hideSelectedMeshes (moved to src/lib/selection.mjs)`);
    assert.ok(!src.includes('studio.toggleCutaway'), `${rel} should not register studio.toggleCutaway (moved to src/lib/view_options.mjs)`);
    assert.ok(!src.includes('studio.restoreHiddenMeshes'), `${rel} should not register studio.restoreHiddenMeshes (moved to src/lib/view_options.mjs)`);
  }
  const studioJsx = readStudioJsx(studioDir);
  assert.ok(studioJsx.includes('cutaway={cutawayMode}'), 'index.tsx must bind cutaway={cutawayMode}');
  assert.ok(studioJsx.includes('hiddenMeshes={hiddenMeshesStr}'), 'index.tsx must bind hiddenMeshes={hiddenMeshesStr}');
  assert.equal(computeToggleCutaway('auto'), 'off');
  assert.equal(computeToggleCutaway('off'), 'auto');
  assert.equal(computeRestoreHiddenMeshes([]), null);
  assert.deepEqual(computeRestoreHiddenMeshes(['Wall']), {
    hiddenMeshList: [],
    hiddenMeshesStr: '',
    toast: 'Restored hidden meshes',
  });

  const webView = fs.readFileSync(path.join(repoRoot, 'three-live/src/three-js-view.ts'), 'utf8');
  assert.ok(webView.includes('setCameraLensShift'));
  assert.ok(webView.includes('setViewOffset'));
  const webWalk = fs.readFileSync(path.join(repoRoot, 'three-live/src/plugins/walkthrough.ts'), 'utf8');
  assert.ok(webWalk.includes('this.walkFov = Math.max(12, Math.min(110, bm.fovDeg))'));
  assert.ok(webWalk.includes('setCameraLensShift?.(bm.lensShift ?? 0)'));
  const ktWalk = fs.readFileSync(
    path.join(repoRoot, 'mobile/android-runtime/src/main/java/com/google/threelive/WalkthroughController.kt'),
    'utf8',
  );
  assert.ok(ktWalk.includes('onLensShiftChanged'));
  assert.ok(ktWalk.includes('val clamped = fov.coerceIn(12.0, 110.0)'));
  const swiftWalk = fs.readFileSync(
    path.join(repoRoot, 'mobile/ios/Sources/ThreeLiveRuntime/WalkthroughController.swift'),
    'utf8',
  );
  assert.ok(swiftWalk.includes('onLensShiftChanged'));
  assert.ok(swiftWalk.includes('let clamped = max(12.0, min(110.0, fov))'));

  // Shared selectBookmark resets cameraLensShift to 0 when a bookmark omits lensShift,
  // and levelCamera clears viewerBookmarkName and computes auto tilt-to-shift across all 3 platforms.
  const bmLib = fs.readFileSync(path.join(studioDir, 'src/lib/bookmarks.mjs'), 'utf8');
  assert.match(bmLib, /if \(!match\)[\s\S]{0,280}write\('cameraLensShift', 0\)/);
  const webHost = readHostSource('web', studioDir);
  assert.match(webHost, /'studio\.levelCamera'[\s\S]{0,1600}frameTiltToLensShift/);
  assert.match(webHost, /'studio\.centerOnSelection'[\s\S]{0,800}write\('cameraLensShift', 0\)/);
  assert.match(webHost, /'studio\.squareUpSelection'[\s\S]{0,1200}write\('cameraLensShift', 0\)/);
  assert.match(webHost, /function applyCameraRelayPayload[\s\S]{0,900}write\('cameraLensShift', 0\)/);
  const ktHost = readHostSource('android', studioDir);
  assert.match(ktHost, /"studio\.levelCamera"[\s\S]{0,1800}frameTiltToLensShift/);
  assert.match(ktHost, /"studio\.centerOnSelection"[\s\S]{0,1200}s\.setState\("cameraLensShift", "0"\)/);
  assert.match(ktHost, /"studio\.squareUpSelection"[\s\S]{0,1600}s\.setState\("cameraLensShift", "0"\)/);
  assert.match(ktHost, /fun (?:AppHostFunctions\.)?applyCameraRelay[\s\S]{0,600}s\.setState\("cameraLensShift", "0"\)/);
  const swHost = readHostSource('ios', studioDir);
  assert.match(swHost, /"studio\.levelCamera"[\s\S]{0,1800}frameTiltToLensShift/);
  assert.match(swHost, /"studio\.centerOnSelection"[\s\S]{0,1400}setState\(key: "cameraLensShift", value: "0"\)/);
  assert.match(swHost, /"studio\.squareUpSelection"[\s\S]{0,1800}setState\(key: "cameraLensShift", value: "0"\)/);
  assert.match(swHost, /func applyCameraRelay[\s\S]{0,600}setState\(key: "cameraLensShift", value: "0"\)/);
  const webEl = fs.readFileSync(path.join(repoRoot, 'three-live/src/three-live-element.ts'), 'utf8');
  assert.ok(webEl.includes('camera-lens-shift'));
  const filament = fs.readFileSync(
    path.join(repoRoot, 'mobile/android-filament/src/main/java/com/google/threelive/filament/ThreeLiveFilamentRenderer.kt'),
    'utf8',
  );
  assert.ok(filament.includes('override fun setCameraLensShift'));
  assert.ok(filament.includes('Camera.Projection.PERSPECTIVE'));
  for (const rel of [
    'three-live/src/plugins/walkthrough.ts',
    'mobile/android-runtime/src/main/java/com/google/threelive/XRLiveRuntimeSession.kt',
    'mobile/ios/Sources/ThreeLiveRuntime/XRLiveRuntimeSession.swift',
  ]) {
    const src = fs.readFileSync(path.join(repoRoot, rel), 'utf8');
    assert.ok(src.includes('fovDeg'), `${rel} missing fovDeg`);
    assert.ok(src.includes('lensShift'), `${rel} missing lensShift`);
  }
});

test('URL deep-link parsing (?demo=, ?model=, ?bridge=, #p=, #s=) and security validation', async () => {
  const {parseStudioUrl} = await import('../src/lib/navigation.mjs');
  const {isAllowedBridgeParam, resolveConfigParamUrl, resolveModelParamUrl} = await import('../src/lib/url_utils.mjs');
  let curEnv = {href: 'https://example.github.io/three-live/studio/', origin: 'https://example.github.io', pathname: '/three-live/studio/', search: '', hash: ''};
  const setLoc = (href) => {
    const u = new URL(href);
    curEnv = {href: u.href, origin: u.origin, pathname: u.pathname, search: u.search, hash: u.hash};
  };
  setLoc('https://example.github.io/three-live/studio/?demo=espresso&bridge=http://127.0.0.1:4310');
  assert.deepEqual(parseStudioUrl(curEnv), {
    bridge: 'http://127.0.0.1:4310',
    invalidBridge: false,
    demo: 'espresso',
    model: '',
    config: '',
    sceneCode: '',
    hasScene: true,
  });

  // Optional ?config= param and validation.
  setLoc('https://example.github.io/three-live/studio/?model=./house.glb&config=./studio.json');
  assert.equal(parseStudioUrl(curEnv).config, './studio.json');
  assert.equal(
    resolveConfigParamUrl('./studio.json', curEnv),
    'https://example.github.io/three-live/studio/studio.json',
  );
  assert.equal(
    resolveConfigParamUrl('https://cdn.example.com/shared.json', curEnv),
    'https://cdn.example.com/shared.json',
  );
  assert.throws(() => resolveConfigParamUrl('http://evil.example/c.json', curEnv), /https:\/\//);
  assert.throws(() => resolveConfigParamUrl('https://cdn.example.com/c.js', curEnv), /Unsupported config URL/);
  assert.throws(() => resolveConfigParamUrl('javascript:alert(1)', curEnv), /https:\/\//);

  // Legacy hash #p= and #s= remain supported.
  setLoc('https://example.github.io/three-live/studio/#p=living-room');
  assert.equal(parseStudioUrl(curEnv).demo, 'living-room');
  assert.equal(parseStudioUrl(curEnv).hasScene, true);
  setLoc('https://example.github.io/three-live/studio/#s=abc123');
  assert.equal(parseStudioUrl(curEnv).sceneCode, 'abc123');
  assert.equal(parseStudioUrl(curEnv).hasScene, true);

  // Invalid bridge schemes are rejected.
  setLoc('https://example.github.io/three-live/studio/?bridge=javascript:alert(1)');
  assert.equal(parseStudioUrl(curEnv).bridge, '');
  assert.equal(parseStudioUrl(curEnv).invalidBridge, true);
  assert.equal(isAllowedBridgeParam('http://evil.example:4310'), false);
  assert.equal(isAllowedBridgeParam('https://bridge.example.com'), true);

  // ?model= accepts HTTPS .glb/.gltf (with query string) and same-origin relative .glb/.js,
  // and rejects external .js, non-HTTP(S) schemes, insecure remote HTTP, and unsupported extensions.
  setLoc('https://example.github.io/three-live/studio/');
  const m1 = resolveModelParamUrl('https://cdn.example.com/my%20house.glb?v=2', {}, curEnv);
  assert.deepEqual({url: m1.url, kind: m1.kind, name: m1.name}, {
    url: 'https://cdn.example.com/my%20house.glb?v=2',
    kind: 'glb',
    name: 'my house.glb',
  });
  const m2 = resolveModelParamUrl('./scenes/espresso.js', {}, curEnv);
  assert.deepEqual({url: m2.url, kind: m2.kind, name: m2.name}, {
    url: 'https://example.github.io/three-live/studio/scenes/espresso.js',
    kind: 'js',
    name: 'espresso.js',
  });
  assert.throws(() => resolveModelParamUrl('https://evil.example/pwn.js', {}, curEnv), /External \.js/);
  assert.throws(() => resolveModelParamUrl('javascript:alert(1)', {}, curEnv), /https:\/\//);
  assert.throws(() => resolveModelParamUrl('file:///etc/passwd', {}, curEnv), /https:\/\//);
  assert.throws(() => resolveModelParamUrl('http://evil.example/a.glb', {}, curEnv), /https:\/\//);
  assert.throws(() => resolveModelParamUrl('https://cdn.example.com/a.exe', {}, curEnv), /Unsupported model URL/);

  setLoc('http://127.0.0.1:4310/');
  const m3 = resolveModelParamUrl('/files/house.glb', {}, curEnv);
  assert.deepEqual({url: m3.url, kind: m3.kind, name: m3.name}, {
    url: 'http://127.0.0.1:4310/files/house.glb',
    kind: 'glb',
    name: 'house.glb',
  });
  assert.equal(isAllowedBridgeParam('http://127.0.0.1:4310'), true);
});

test('parseMeters, parseTargetMeters, and tiltToLensShift helpers', () => {
  assert.equal(parseMeters('10.25m'), 10.25);
  assert.equal(parseMeters('-3.5'), -3.5);
  assert.equal(parseMeters('auto'), null);
  assert.equal(parseMeters('120%'), null);
  assert.equal(parseMeters('50cm'), null);
  assert.equal(parseMeters('50mm'), null);
  assert.equal(parseMeters(''), null);
  assert.deepEqual(parseTargetMeters('1m -2.5m 3.25m'), {x: 1, y: -2.5, z: 3.25});
  assert.equal(parseTargetMeters('auto auto auto'), null);
  assert.equal(parseTargetMeters('1m 2m'), null);

  // Deadzone keeps existing shift unchanged.
  assert.deepEqual(tiltToLensShift(0.5, 53, 0.2), {shift: 0.2, absorbedDeltaDeg: 0});
  assert.deepEqual(tiltToLensShift(NaN, 53, 0.2), {shift: 0.2, absorbedDeltaDeg: 0});
  assert.equal(Object.is(tiltToLensShift(0, 53, -0).shift, -0), false);

  // Exact rise/fall symmetry and clamp at ±MAX_LENS_SHIFT.
  const up = tiltToLensShift(10, 53, 0);
  const dn = tiltToLensShift(-10, 53, 0);
  assert.ok(up.shift > 0.17 && up.shift < 0.18);
  assert.equal(dn.shift, -up.shift);
  assert.ok(Math.abs(up.absorbedDeltaDeg - 10) < 0.05);

  const clamped = tiltToLensShift(-89, 30, 0);
  assert.equal(clamped.shift, -MAX_LENS_SHIFT);
  assert.ok(clamped.absorbedDeltaDeg < -10 && clamped.absorbedDeltaDeg > -11);

  // Folding existing shift and staying at cap with 0 absorbed delta.
  const back = tiltToLensShift(-10, 53, up.shift);
  assert.equal(back.shift, 0);
  const atCap = tiltToLensShift(15, 53, MAX_LENS_SHIFT);
  assert.equal(atCap.shift, MAX_LENS_SHIFT);
  assert.ok(Math.abs(atCap.absorbedDeltaDeg) < 1e-6);
});
