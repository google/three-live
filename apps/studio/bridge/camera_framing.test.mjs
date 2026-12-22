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
import {createBridgeServer} from './server.mjs';

import {
  closestLensPresetMm,
  focalLengthToVfovDeg,
  formatTargetMeters,
  isOrbitLevel,
  LENS_PRESETS,
  levelOrbitString,
  mergeBookmarkNames,
  parseOrbitString,
  sanitizeSavedBookmark,
  squareUpOrbitFromNormal,
  upsertSavedBookmark,
  vfovDegToFocalLengthMm,
} from '../src/camera_framing.mjs';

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
  const indexSrc = fs.readFileSync(path.join(studioDir, 'src/index.tsx'), 'utf8');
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
    'studio.selectBookmark',
    'studio.saveBookmarkView',
  ];
  for (const rel of [
    'src/host_functions/web.ts',
    'src/host_functions/android.kt',
    'src/host_functions/ios.swift',
  ]) {
    const src = fs.readFileSync(path.join(studioDir, rel), 'utf8');
    for (const h of expectedHandlers) {
      assert.ok(src.includes(h), `${rel} missing ${h}`);
    }
    assert.ok(src.includes('maxFieldOfView'), `${rel} missing maxFieldOfView`);
    assert.ok(src.includes('cameraAction'), `${rel} missing cameraAction`);
    assert.ok(src.includes('viewerBookmarkName'), `${rel} missing viewerBookmarkName`);
    assert.ok(src.includes('/project/bookmarks'), `${rel} missing /project/bookmarks`);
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
  const indexSrc = fs.readFileSync(path.join(studioDir, 'src/index.tsx'), 'utf8');
  assert.match(indexSrc, /bookmarkName=\{viewerBookmarkName\}/);
  assert.doesNotMatch(indexSrc, /bookmarkName=\{activeBookmark\}/);
  assert.doesNotMatch(indexSrc, /setActiveBookmark\(bookmarkNames\[0\]\)/);

  // Verify Android and iOS only set viewerBookmarkName = name in the !match branch.
  for (const rel of ['src/host_functions/android.kt', 'src/host_functions/ios.swift']) {
    const src = fs.readFileSync(path.join(studioDir, rel), 'utf8');
    const idx = src.indexOf('studio.selectBookmark');
    assert.ok(idx >= 0, `${rel} missing studio.selectBookmark`);
    const slice = src.slice(idx, idx + 1500);
    assert.match(slice, /viewerBookmarkName.*name/);
    assert.match(slice, /viewerBookmarkName.*""/);
    assert.match(slice, /hasEyePos/);
  }

  // Runtime test on web.ts: select embedded Kitchen -> update in place -> select Living -> re-select Kitchen.
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-bm-override-'));
  const rawSrc = fs.readFileSync(path.join(studioDir, 'src/host_functions/web.ts'), 'utf8');
  const jsSrc = rawSrc
    .replace(/^import type \{HostFunctions\} from 'aether\/host';\s*$/m, '')
    .replace(/^\}\s*satisfies\s+HostFunctions;\s*$/m, '};');
  const modPath = path.join(tmpDir, 'web_host.mjs');
  fs.writeFileSync(modPath, jsSrc, 'utf8');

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
  const mockViewer = {
    setAttribute(k, v) {
      attrs.set(k, String(v));
      if (k === 'data-camera-action') cameraActions.push(JSON.parse(String(v)));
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
    getCameraOrbit() {
      return {theta: 0.4, phi: Math.PI / 2, radius: 4.5};
    },
    getCameraTarget() {
      return {x: 1, y: 1.5, z: -2};
    },
  };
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
  try {
    const mod = await import(pathToFileURL(modPath).href + '?t=' + Date.now());
    const hosts = mod.default;
    hosts['studio.onSceneLoaded'].run({args: {hasBookmarks: true, bookmarkNamesJson: '["Kitchen","Living"]'}});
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
  } finally {
    for (const id of activeTimers) realClearTimeout(id);
    globalThis.setTimeout = realSetTimeout;
    globalThis.clearTimeout = realClearTimeout;
    globalThis.window = prevWin;
    globalThis.document = prevDoc;
    globalThis.localStorage = prevLs;
    globalThis.Aether = prevAether;
    fs.rmSync(tmpDir, {recursive: true, force: true});
  }
});
