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
import {fileURLToPath} from 'node:url';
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
