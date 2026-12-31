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
import path from 'node:path';
import test from 'node:test';
import {pathToFileURL} from 'node:url';

import {
  DEFAULT_STUDIO_ROOT,
  S4C_MIGRATED_HANDLERS,
  readHostSource,
  stageWebHostModule,
} from './_test_host_loader.mjs';
import {readStudioJsx} from './_test_studio_source.mjs';
import {cancelAutoFrame, undoFrame} from '../src/lib/auto_frame.mjs';
import {
  centerOnSelection,
  dismissFrameError,
  levelCamera,
  onCameraChange,
  resetCamera,
  resolveLiveOrbitAndTarget,
  setEyeHeight,
  setLensMm,
  setNavigation,
  squareUpSelection,
} from '../src/lib/camera_controller.mjs';
import {compilePastedScript} from '../src/lib/create_controller.mjs';
import {clearNavSessionCache} from '../src/lib/navigation.mjs';
import {
  dismissPhotoError,
  enterPhotoMode,
  exitPhotoMode,
  openAutoFrameAiSettings,
  openPhotoAiSettings,
  reframePhoto,
  setPhotoOrientation,
} from '../src/lib/photo_controller.mjs';
import {activateAR, exportModel, openUrl, slugifyFilename} from '../src/lib/scene_actions.mjs';
import {recompileScript} from '../src/lib/script_controller.mjs';
import {
  decodeBase64UrlToUtf8,
  encodeSceneLinkPayload,
} from '../src/lib/share_link.mjs';
import {dispatchHostEvent} from '../src/lib/studio_boot.mjs';
import {resetStudioControllerState, sctx, setStudioRuntimeAdapter, sreg} from '../src/lib/studio_store.mjs';
import {
  buildCopyPromptText,
  computeSectionPlane,
  copyPrompt,
  formatBoundsDimensions,
  normalizeSolarMood,
  resetView,
  setTimeOfDay,
  setViewOption,
} from '../src/lib/view_controller.mjs';

function makeAdapter({
  hostHandlers = {},
  fetchFn = null,
  platform = 'web',
  initial = {},
} = {}) {
  const state = new Map(Object.entries(initial));
  const hostCalls = [];
  const openedUrls = [];
  const copied = [];
  const toasts = [];

  resetStudioControllerState();
  clearNavSessionCache();
  sctx.platform = platform;
  sctx.initialized = true;
  sctx.origin = 'https://example.github.io';
  sctx.href = 'https://example.github.io/three-live/studio/';
  sctx.baseHref = sctx.href;
  sctx.defaultBridgeUrl = 'http://127.0.0.1:4310';
  sreg.scheduleBridgeContextSync = () => {};
  sreg.applyProject = async () => {};

  const aether = {
    read: (k) => state.get(k),
    write: (k, v) => {
      state.set(k, v);
      if (k === 'toastMessage' && v) toasts.push(String(v));
    },
    batch: (fn) => fn(),
    clipboard: {
      writeText: async (txt) => {
        copied.push(txt);
      },
    },
    openUrl: (url) => {
      openedUrls.push(String(url));
    },
  };

  setStudioRuntimeAdapter({
    aether,
    read: aether.read,
    write: aether.write,
    batch: aether.batch,
    host: async (name, args) => {
      hostCalls.push({name, args: args || {}});
      if (hostHandlers[name]) return hostHandlers[name](args || {});
      return {ok: true};
    },
    fetch: fetchFn || (async () => ({ok: false, status: 500, json: async () => ({}), text: async () => ''})),
    subscribe: () => () => {},
  });

  return {
    state,
    hostCalls,
    openedUrls,
    copied,
    toasts,
    cleanup() {
      setStudioRuntimeAdapter(null);
      resetStudioControllerState();
      clearNavSessionCache();
    },
  };
}

function flushMicrotasks() {
  return new Promise((r) => setTimeout(r, 0));
}

test('camera_controller: onCameraChange, setNavigation, setLensMm, setEyeHeight', async (t) => {
  const env = makeAdapter({
    initial: {
      navigation: 'orbit',
      defaultFieldOfView: '38deg',
      fieldOfView: '38deg',
      walkFov: 70,
    },
  });
  t.after(() => env.cleanup());

  onCameraChange({orbit: '45deg 90.2deg 4m', target: '1.0000m 2.0000m 3.0000m', phi: '90.2'});
  assert.equal(env.state.get('lastCameraOrbit'), '45deg 90.2deg 4m');
  assert.equal(env.state.get('frameIsLevel'), true);
  assert.equal(sctx.lastCameraTarget, '1.0000m 2.0000m 3.0000m');

  setNavigation('walkthrough');
  assert.equal(env.state.get('navigation'), 'walkthrough');
  assert.equal(env.state.get('cameraLensShift'), 0);
  assert.equal(Number.isNaN(sctx.lastWalkPitchDeg), true);

  onCameraChange({pitchDeg: '12.5'});
  assert.equal(sctx.lastWalkPitchDeg, 12.5);
  assert.equal(env.state.get('frameIsLevel'), false);

  setLensMm(24);
  assert.equal(env.state.get('frameLensMm'), 24);
  assert.equal(env.state.get('maxFieldOfView'), '100deg');
  assert.equal(env.state.get('walkFov'), 53);

  setNavigation('orbit');
  assert.equal(env.state.get('fieldOfView'), '38deg');

  setLensMm(35);
  assert.equal(env.state.get('frameLensMm'), 35);
  assert.equal(env.state.get('fieldOfView'), '38deg');

  setEyeHeight(9.5);
  assert.equal(env.state.get('frameEyeHeight'), 4.0);
  setEyeHeight(0.1);
  assert.equal(env.state.get('frameEyeHeight'), 0.4);
  await flushMicrotasks();
});

test('camera_controller: levelCamera applies tilt-shift in orbit and walk, guards synthetic origin', async (t) => {
  const env = makeAdapter({
    initial: {
      hasModel: false,
      navigation: 'orbit',
      lastCameraOrbit: '30deg 75deg 5m',
      fieldOfView: '30deg',
    },
    hostHandlers: {
      'threeLive.readCamera': () => ({
        orbit: '',
        target: '0.0000m 0.0000m 0.0000m',
        fovDeg: 30,
      }),
    },
  });
  t.after(() => env.cleanup());

  await levelCamera();
  assert.equal(env.state.get('cameraLensShift'), 0);
  assert.equal(env.state.get('pinnedCameraOrbit'), '30.00deg 90deg 5m');
  assert.equal(env.state.get('frameIsLevel'), true);

  env.state.set('hasModel', true);
  env.state.set('lastCameraOrbit', '30deg 75deg 5m');
  env.state.set('pinnedCameraTarget', '0.0000m 1.0000m 0.0000m');
  await levelCamera();
  assert.notEqual(env.state.get('cameraLensShift'), 0);
  assert.equal(env.state.get('frameIsLevel'), true);

  env.state.set('navigation', 'walkthrough');
  env.state.set('cameraLensShift', 0);
  sctx.lastWalkPitchDeg = 10;
  await levelCamera();
  assert.notEqual(env.state.get('cameraLensShift'), 0);
  assert.equal(sctx.lastWalkPitchDeg, 0);
  assert.equal(env.state.get('frameIsLevel'), true);
  const walkLvl = env.hostCalls.filter((c) => c.name === 'studio.host.viewport' && c.args.op === 'level').at(-1);
  assert.equal(walkLvl.args.isWalk, true);
  const orbitLvl = env.hostCalls.find((c) => c.name === 'studio.host.viewport' && c.args.op === 'level');
  assert.equal(orbitLvl.args.isWalk, undefined);
});

test('camera_controller: centerOnSelection, squareUpSelection, resetCamera preserves 38deg bounds', async (t) => {
  const env = makeAdapter({
    initial: {
      hasModel: true,
      lastCameraOrbit: '10deg 75deg 6m',
      frameIsLevel: true,
      defaultCameraOrbit: '45deg 70deg 8m',
      defaultCameraTarget: '1m 2m 3m',
      defaultFieldOfView: '38deg',
      defaultMinFieldOfView: '15deg',
      defaultMaxFieldOfView: '65deg',
      fieldOfView: '50deg',
      maxFieldOfView: '100deg',
      cameraResetKey: 2,
      selections: [{mesh: 'Wall_A', hitX: 1, hitY: 2, hitZ: 3, hitNX: 1, hitNZ: 0}],
    },
    hostHandlers: {
      'threeLive.readCamera': () => ({orbit: '', target: ''}),
    },
  });
  t.after(() => env.cleanup());

  await centerOnSelection();
  assert.equal(env.state.get('pinnedCameraTarget'), '1.0000m 2.0000m 3.0000m');
  assert.equal(env.state.get('pinnedCameraOrbit'), '10.00deg 90deg 6m');
  assert.equal(env.toasts.at(-1), 'Centered on Wall_A');

  await squareUpSelection();
  assert.equal(env.state.get('pinnedCameraOrbit'), '90.00deg 90deg 6m');
  assert.equal(env.toasts.at(-1), 'Squared up to Wall_A');

  env.state.set('selections', [{mesh: 'Roof', hitX: 0, hitY: 4, hitZ: 0, hitNX: 0, hitNZ: 0}]);
  await squareUpSelection();
  assert.match(env.toasts.at(-1), /Surface normal unavailable/);

  resetCamera();
  assert.equal(env.state.get('fieldOfView'), '38deg');
  assert.equal(env.state.get('minFieldOfView'), '15deg');
  assert.equal(env.state.get('maxFieldOfView'), '65deg');
  assert.equal(env.state.get('pinnedCameraOrbit'), '45deg 70deg 8m');
  assert.equal(env.state.get('pinnedCameraTarget'), '1m 2m 3m');
  assert.equal(env.state.get('cameraLensShift'), 0);
  assert.equal(env.state.get('cameraResetKey'), 3);
  assert.deepEqual(env.state.get('selections'), []);
});

test('camera_controller: undoFrame omits orbit/target on Android walk+eyePosition, cancelAutoFrame, dismissFrameError', async (t) => {
  const pose = {
    navigation: 'walkthrough',
    orbit: '10deg 70deg 4m',
    target: '0m 1m 0m',
    eyePosition: [1, 1.65, 2],
    yawDeg: 45,
    pitchDeg: -5,
    eyeHeight: 1.65,
    fieldOfView: '38deg',
    maxFieldOfView: '100deg',
    walkFov: 60,
    cameraLensShift: 0.1,
    frameLensMm: 24,
    frameIsLevel: true,
    activeBookmark: 'Living',
  };
  const env = makeAdapter({
    platform: 'android',
    initial: {photoOpen: true, photoWidth: 800, photoHeight: 600, frameAutoError: 'boom', frameAutoBusy: true},
  });
  t.after(() => env.cleanup());

  cancelAutoFrame();
  assert.equal(env.state.get('frameAutoBusy'), false);
  assert.equal(env.state.get('frameAutoStatus'), 'Auto-frame canceled');

  dismissFrameError();
  assert.equal(env.state.get('frameAutoError'), '');
  assert.ok(env.hostCalls.some((c) => c.name === 'studio.host.viewport' && c.args.op === 'syncPhotoStage'));

  sctx.frameUndoPose = pose;
  undoFrame();
  const apply = env.hostCalls.find((c) => c.name === 'studio.host.viewport' && c.args.op === 'applyUndoFrame');
  assert.ok(apply);
  assert.equal(apply.args.action.orbit, undefined);
  assert.equal(apply.args.action.target, undefined);
  assert.deepEqual(apply.args.action.eyePosition, [1, 1.65, 2]);
  assert.equal(env.state.get('frameHasUndo'), false);
  assert.equal(env.state.get('activeBookmark'), 'Living');

  sctx.platform = 'ios';
  sctx.frameUndoPose = pose;
  undoFrame();
  const applyIos = env.hostCalls.filter((c) => c.name === 'studio.host.viewport' && c.args.op === 'applyUndoFrame').at(-1);
  assert.equal(applyIos.args.action.orbit, '10deg 70deg 4m');
  assert.equal(applyIos.args.action.target, '0m 1m 0m');
});

test('view_controller: setTimeOfDay, setViewOption, section/bounds, resetView, copyPrompt', async (t) => {
  const env = makeAdapter({
    initial: {
      navigation: 'walkthrough',
      viewExposure: 1.2,
      promptText: 'Make roof darker',
      selections: [{mesh: 'Roof', hitX: 1.5, hitY: 3, hitZ: -2}],
      activeBookmark: 'Hero',
      defaultFieldOfView: '38deg',
    },
    hostHandlers: {
      'threeLive.getBounds': () => ({
        min: [-2, 0, -1],
        max: [2, 3, 1],
        center: [0, 1.5, 0],
        size: [4, 3, 2],
        radius: 2.69,
      }),
      'threeLive.readCamera': () => ({orbit: '20deg 75deg 5m'}),
    },
  });
  t.after(() => env.cleanup());

  assert.equal(normalizeSolarMood('Golden'), 'golden');
  assert.equal(normalizeSolarMood('14.5'), '');
  assert.equal(normalizeSolarMood('none'), '');
  assert.equal(formatBoundsDimensions({size: [0.5, 2.25, 1.0]}), '50.0 cm × 2.25 m × 1.00 m');
  assert.deepEqual(computeSectionPlane('y', 0.5, false, {center: [0, 1.5, 0], size: [4, 3, 2]}), {
    spec: 'y:1.500',
    label: '1.50 m',
  });

  setTimeOfDay({hour: 18.5, mood: 'golden'});
  assert.equal(env.state.get('timeOfDay'), 18.5);
  assert.equal(env.state.get('viewMood'), 'golden');
  assert.equal(sctx.userTouchedMood, true);

  setTimeOfDay({hour: 10});
  assert.equal(env.state.get('viewMood'), '10');
  assert.equal(env.state.get('timeOfDayExpr'), '10');

  await setViewOption('autoRotate', true);
  assert.equal(env.state.get('navigation'), 'orbit');
  assert.equal(env.state.get('autoRotate'), true);

  await setViewOption('exposure', 1.75);
  assert.equal(env.state.get('viewExposureAuto'), false);
  assert.equal(env.state.get('viewExposureAttr'), '1.75');
  assert.equal(env.state.get('viewExposureLabel'), '1.75');

  await setViewOption('exposureAuto', true);
  assert.equal(env.state.get('viewExposureAttr'), 'auto');
  assert.equal(env.state.get('viewExposureLabel'), 'Auto');

  await setViewOption('toneMapping', 'aces');
  assert.equal(env.state.get('viewToneMapping'), 'aces');

  await setViewOption('bloom', 0.6);
  assert.equal(env.state.get('viewBloomLabel'), '0.60');

  await setViewOption('explode', 0.25);
  assert.equal(env.state.get('explodeLabel'), '25%');

  await setViewOption('sectionAxis', 'y');
  assert.equal(env.state.get('sectionPlane'), 'y:1.500');
  await setViewOption('sectionFlip', true);
  assert.equal(env.state.get('sectionPlane'), '-y:1.500');
  await setViewOption('sectionCap', 'none');
  assert.equal(env.state.get('sectionCap'), 'none');

  await setViewOption('spatialMeasure', 'bounds');
  assert.equal(env.state.get('measureReadout'), '4.00 m × 3.00 m × 2.00 m');

  await copyPrompt();
  assert.equal(env.copied.length, 1);
  assert.match(env.copied[0], /Make roof darker/);
  assert.match(env.copied[0], /@Roof \(1\.500, 3\.000, -2\.000\)/);
  assert.match(env.copied[0], /orbit=20deg 75deg 5m/);
  assert.match(buildCopyPromptText(''), /bookmark=Hero/);

  resetView();
  assert.equal(env.state.get('autoRotate'), false);
  assert.equal(env.state.get('sectionAxis'), 'none');
  assert.equal(env.state.get('fieldOfView'), '38deg');
  assert.ok(env.hostCalls.some((c) => c.name === 'studio.host.viewport' && c.args.op === 'resetView'));
});

test('photo_controller: enter, reframe, exit, setPhotoOrientation, AI settings notices, dismissPhotoError', async (t) => {
  const env = makeAdapter({
    initial: {
      hasModel: false,
      drawerOpen: true,
      activeTab: 'edit',
      selections: [{mesh: 'Chair'}],
      backendMode: 'bridge',
    },
  });
  t.after(() => env.cleanup());

  await enterPhotoMode();
  assert.equal(env.toasts.at(-1), 'Open a model before opening Photo mode');
  assert.equal(env.state.get('photoMode'), undefined);

  env.state.set('hasModel', true);
  await enterPhotoMode();
  assert.equal(env.state.get('photoMode'), true);
  assert.equal(env.state.get('photoOpen'), false);

  env.state.set('photoOpen', true);
  env.state.set('photoOrientation', 'landscape');
  await setPhotoOrientation('landscape');
  assert.equal(env.hostCalls.filter((c) => c.name === 'threeLive.capturePhoto').length, 0);

  await setPhotoOrientation('portrait');
  assert.equal(env.state.get('photoOrientation'), 'portrait');
  assert.ok(env.hostCalls.some((c) => c.name === 'threeLive.capturePhoto'));

  reframePhoto();
  assert.equal(env.state.get('photoOpen'), false);
  assert.equal(env.state.get('photoBusy'), false);

  env.state.set('photoOpen', true);
  env.state.set('photoError', 'bad');
  dismissPhotoError();
  assert.equal(env.state.get('photoError'), '');
  assert.ok(env.hostCalls.some((c) => c.name === 'studio.host.viewport' && c.args.op === 'syncPhotoStage'));

  openPhotoAiSettings();
  assert.equal(env.state.get('photoSettingsOpen'), true);
  assert.equal(env.state.get('backendModalOpen'), true);
  assert.equal(env.state.get('backendMode'), 'bridge');

  // 3 notice branches without mutating backendMode.
  env.state.set('bridgeConnected', false);
  openAutoFrameAiSettings();
  assert.equal(env.state.get('backendModalTab'), 'direct');
  assert.match(env.state.get('backendModalNotice'), /Add a Direct API key below, or connect a bridge/);

  env.state.set('bridgeConnected', true);
  sctx.localOverrideSession = true;
  openAutoFrameAiSettings();
  assert.equal(env.state.get('backendModalTab'), 'direct');
  assert.match(env.state.get('backendModalNotice'), /local or demo scenes/);

  sctx.localOverrideSession = false;
  env.state.set('bridgeProjectPath', '/tmp/proj');
  openAutoFrameAiSettings();
  assert.equal(env.state.get('backendModalTab'), 'bridge');
  assert.match(env.state.get('backendModalNotice'), /Restart your bridge with --frame-cmd/);
  assert.equal(env.state.get('backendMode'), 'bridge');

  exitPhotoMode();
  assert.equal(env.state.get('photoMode'), false);
  assert.equal(env.state.get('selections').length, 1);

  env.state.set('activeTab', 'inspect');
  exitPhotoMode();
  assert.equal(env.state.get('selections').length, 0);
});

test('scene_actions: activateAR, exportModel, openUrl scheme/userinfo/control-char validation', async (t) => {
  const env = makeAdapter({
    platform: 'web',
    initial: {hasModel: false, title: 'My Cabin!'},
    hostHandlers: {
      'studio.host.viewport': (args) =>
        args.op === 'arPreflight' ? {blockedMessage: 'Install Google Play Services for AR', durationMs: 9000} : {ok: true},
    },
  });
  t.after(() => env.cleanup());

  assert.equal(slugifyFilename('My Cabin!'), 'my-cabin');
  assert.equal(openUrl({url: 'javascript:alert(1)'}), false);
  assert.equal(openUrl({url: 'data:text/html,hi'}), false);
  assert.equal(openUrl({url: 'file:///etc/passwd'}), false);
  assert.equal(openUrl({url: 'mailto:test@example.com'}), false);
  assert.equal(openUrl({url: 'tel:+15551234567'}), false);
  assert.equal(openUrl({url: 'https://user@example.com/a'}), false);
  assert.equal(openUrl({url: 'https://example.com\\@evil.com/'}), false);
  assert.equal(openUrl({url: 'https://example.com/a\nb'}), false);
  assert.equal(openUrl({url: 'https://example.com/model.glb', download: true, filename: 'm.glb'}), true);
  assert.equal(env.hostCalls.at(-1).name, 'studio.host.files.save');
  assert.equal(env.hostCalls.at(-1).args.url, 'https://example.com/model.glb');
  assert.equal(env.hostCalls.at(-1).args.filename, 'm.glb');
  assert.equal(env.openedUrls.length, 0);

  await activateAR();
  assert.match(env.toasts.at(-1), /Google Play Services for AR/);

  const env2 = makeAdapter({
    platform: 'android',
    initial: {hasModel: true, bridgeConnected: true, bridgeProjectPath: '/p', exportsList: [{filename: 'a.usdz', url: 'http://127.0.0.1:4310/a.usdz'}]},
  });
  t.after(() => env2.cleanup());
  env2.state.set('drawerOpen', true);
  await activateAR();
  assert.equal(env2.state.get('arKey'), 1);
  assert.equal(env2.state.get('drawerOpen'), false);
  sctx.platform = 'ios';
  await activateAR();
  assert.equal(env2.state.get('arKey'), 2, 'the same button leaves AR');

  await exportModel('usdz');
  assert.ok(env2.openedUrls.includes('http://127.0.0.1:4310/a.usdz'));

  sctx.localOverrideSession = true;
  await exportModel('glb');
  assert.ok(env2.hostCalls.some((c) => c.name === 'threeLive.exportModel' && c.args.format === 'glb'));
});

test('S4b nits: CJK 128 KB link check, decodeBase64UrlToUtf8 pre-slice cap, sanitizeSaveFilename, stale beginPending race', async (t) => {
  const env = makeAdapter({
    platform: 'android',
    hostHandlers: {
      'threeLive.encodeSceneLink': () => {
        throw new Error('Should not have been called for 150 KB CJK payload');
      },
    },
  });
  t.after(() => env.cleanup());

  const cjk = '中'.repeat(50_000);
  await assert.rejects(() => encodeSceneLinkPayload(cjk), /Scene exceeds 128 KB/);
  assert.equal(env.hostCalls.length, 0);

  await assert.rejects(async () => decodeBase64UrlToUtf8('AAAA'.repeat(100), 16), /Scene exceeds 128 KB/);

  const staged = stageWebHostModule({studioRoot: DEFAULT_STUDIO_ROOT});
  t.after(() => staged.cleanup());
  const utils = await import(pathToFileURL(path.join(staged.hostDir, 'web', 'utils.mjs')).href);
  assert.equal(utils.sanitizeSaveFilename('. .hidden'), 'hidden');
  assert.equal(utils.sanitizeSaveFilename('. . .'), 'scene.js');

  let resolveBegin;
  const restoredCalls = [];
  const envRace = makeAdapter({
    platform: 'web',
    initial: {createPasteCode: 'export default () => {};'},
    hostHandlers: {
      'studio.host.snapshot': (args) => {
        if (args.op === 'beginPending') {
          return new Promise((r) => { resolveBegin = r; });
        }
        if (args.op === 'closePending') {
          return {restored: true, loadedDemoId: 'prev-demo'};
        }
        return {ok: true};
      },
      'studio.host.openScene': () => {
        throw new Error('openScene must not run after hashLoadGen bump');
      },
    },
  });
  sreg.syncLifecycleFromRestore = (r) => restoredCalls.push(r);
  t.after(() => envRace.cleanup());

  const p1 = compilePastedScript({code: 'export default () => {};'});
  await flushMicrotasks();
  sctx.hashLoadGen += 1;
  resolveBegin({ok: true});
  await p1;
  assert.ok(envRace.hostCalls.some((c) => c.name === 'studio.host.snapshot' && c.args.op === 'closePending'));
  assert.equal(envRace.state.get('createPasteBusy'), true);
  assert.equal(restoredCalls.length, 1);

  let resolveBegin2;
  const restoredCalls2 = [];
  const envRace2 = makeAdapter({
    platform: 'web',
    initial: {scriptModalCode: 'export default () => {};', scriptModalMode: 'inline'},
    hostHandlers: {
      'studio.host.snapshot': (args) => {
        if (args.op === 'beginPending') {
          return new Promise((r) => { resolveBegin2 = r; });
        }
        if (args.op === 'closePending') {
          return {restored: true, loadedDemoId: 'prev-demo-2'};
        }
        return {ok: true};
      },
      'studio.host.openScene': () => {
        throw new Error('openScene must not run after scriptModalReqGen bump');
      },
    },
  });
  sreg.syncLifecycleFromRestore = (r) => restoredCalls2.push(r);
  t.after(() => envRace2.cleanup());
  const p2 = recompileScript({code: 'export default () => {};'});
  await flushMicrotasks();
  sctx.scriptModalReqGen += 1;
  resolveBegin2({ok: true});
  await p2;
  assert.ok(envRace2.hostCalls.some((c) => c.name === 'studio.host.snapshot' && c.args.op === 'closePending'));
  assert.equal(envRace2.state.get('scriptModalBusy'), true);
  assert.equal(restoredCalls2.length, 1);
});

test('S4c audit: openUrl relative/same-origin resolution, host defense-in-depth, syncCamera, setLensMm order, viewBoundsGen race, booleans', async (t) => {
  const env = makeAdapter({
    platform: 'web',
    initial: {bridgeUrl: '', navigation: 'orbit', timeOfDay: 12, viewExposure: 1, viewBloom: 0, explode: 0, frameLensMm: 35, frameEyeHeight: 1.65},
  });
  t.after(() => env.cleanup());
  sctx.baseHref = 'http://127.0.0.1:4310/app/';
  sctx.href = 'http://127.0.0.1:4310/app/';

  // Blocker 1: same-origin & relative paths resolve; protocol-relative, backslash, control chars rejected.
  assert.equal(openUrl({url: '/files/model.glb?download=1', download: true, filename: 'model.glb'}), true);
  assert.equal(env.hostCalls.at(-1).name, 'studio.host.files.save');
  assert.equal(env.hostCalls.at(-1).args.url, 'http://127.0.0.1:4310/files/model.glb?download=1');
  assert.equal(openUrl({url: './exports/house.glb'}), true);
  assert.equal(env.openedUrls.at(-1), 'http://127.0.0.1:4310/app/exports/house.glb');
  assert.equal(openUrl({url: '//evil.com/x.glb'}), false);
  assert.equal(openUrl({url: 'https://example.com/a\\b'}), false);
  assert.equal(openUrl({url: '\nhttps://example.com/a'}), false);

  // Blocker 2: Web studio.host.files.save URL download rel, filename sanitization, and defense-in-depth.
  const staged = stageWebHostModule({studioRoot: DEFAULT_STUDIO_ROOT});
  t.after(() => staged.cleanup());
  const mediaMod = await import(pathToFileURL(path.join(staged.hostDir, 'web', 'media_primitives.mjs')).href);
  const hostSave = mediaMod.mediaPrimitiveHandlers['studio.host.files.save'];
  const createdLinks = [];
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  globalThis.document = {
    createElement: (tag) => {
      const el = {tag, clicked: false, removed: false, click() { this.clicked = true; }, remove() { this.removed = true; }};
      createdLinks.push(el);
      return el;
    },
    body: {appendChild() {}},
  };
  globalThis.window = {open() { throw new Error('should not open window for rejected or download URL'); }};
  try {
    assert.deepEqual(await hostSave.run({args: {url: 'https://user@example.com/a'}}), {ok: false});
    assert.deepEqual(await hostSave.run({args: {url: 'https://example.com/a\\b'}}), {ok: false});
    assert.deepEqual(await hostSave.run({args: {url: 'https://example.com/a\rb'}}), {ok: false});
    assert.deepEqual(await hostSave.run({args: {url: 'mailto:test@example.com'}}), {ok: false});
    assert.deepEqual(await hostSave.run({args: {url: ''}}), {ok: false});
    assert.deepEqual(
      await hostSave.run({args: {url: 'https://example.com/m.glb', filename: '../../. .evil.glb'}}),
      {ok: true, filename: 'evil.glb'},
    );
    assert.equal(createdLinks[0].rel, 'noopener noreferrer');
    assert.equal(createdLinks[0].download, 'evil.glb');
    assert.deepEqual(
      await hostSave.run({args: {url: 'https://example.com/m.glb', filename: '. . .'}}),
      {ok: true, filename: 'download'},
    );
    assert.equal(createdLinks[1].download, 'download');
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
  }

  // Blocker 3: syncCamera round-trip without echo loop.
  env.hostCalls.length = 0;
  onCameraChange({orbit: '10deg 90deg 4m', target: '1.0000m 2.0000m 3.0000m'});
  onCameraChange({orbit: '12deg 90deg 4m', target: '1.0000m 2.0000m 3.0000m'});
  const targetSyncs = env.hostCalls.filter((c) => c.name === 'studio.host.viewport' && c.args.op === 'syncCamera');
  assert.equal(targetSyncs.length, 1);
  assert.equal(targetSyncs[0].args.target, '1.0000m 2.0000m 3.0000m');

  env.state.set('navigation', 'walkthrough');
  onCameraChange({pitchDeg: -7.5});
  onCameraChange({pitchDeg: -7.5});
  const pitchSyncs = env.hostCalls.filter((c) => c.name === 'studio.host.viewport' && c.args.op === 'syncCamera' && c.args.hasPitch);
  assert.equal(pitchSyncs.length, 1);
  assert.equal(pitchSyncs[0].args.pitchDeg, -7.5);

  const envDrain = makeAdapter();
  t.after(() => envDrain.cleanup());
  await dispatchHostEvent({type: 'syncCamera', hasTarget: true, target: '4.0000m 5.0000m 6.0000m', hasPitch: true, pitchDeg: 3.25});
  assert.equal(sctx.lastCameraTarget, '4.0000m 5.0000m 6.0000m');
  assert.equal(sctx.lastWalkPitchDeg, 3.25);
  assert.equal(envDrain.hostCalls.filter((c) => c.name === 'studio.host.viewport').length, 0);

  // setLensMm widens synchronously before batch() writes fieldOfView.
  const order = [];
  resetStudioControllerState();
  sctx.platform = 'web';
  const st = new Map([['navigation', 'orbit']]);
  setStudioRuntimeAdapter({
    read: (k) => st.get(k),
    write: (k, v) => {
      st.set(k, v);
      order.push('write:' + k);
    },
    batch: (fn) => {
      order.push('batch:start');
      fn();
      order.push('batch:end');
    },
    host: async (name, args) => {
      order.push('host:' + name + ':' + args.op);
      return {ok: true};
    },
    fetch: async () => ({ok: false}),
    subscribe: () => () => {},
  });
  setLensMm(24);
  assert.equal(order[0], 'host:studio.host.viewport:setLens');
  assert.equal(order[1], 'batch:start');

  // Booleans rejected in numeric camera/view setters.
  const envBool = makeAdapter({
    initial: {timeOfDay: 12, viewExposure: 1, viewBloom: 0.2, explode: 0.3, frameLensMm: 35, frameEyeHeight: 1.65},
  });
  t.after(() => envBool.cleanup());
  setTimeOfDay({hour: false});
  await setViewOption('exposure', false);
  await setViewOption('bloom', true);
  await setViewOption('explode', false);
  setLensMm(true);
  setEyeHeight(false);
  assert.equal(envBool.state.get('timeOfDay'), 12);
  assert.equal(envBool.state.get('viewExposure'), 1);
  assert.equal(envBool.state.get('viewBloom'), 0.2);
  assert.equal(envBool.state.get('explode'), 0.3);
  assert.equal(envBool.state.get('frameLensMm'), 35);
  assert.equal(envBool.state.get('frameEyeHeight'), 1.65);

  // resolveLiveOrbitAndTarget substitutes cached orbit/target on untouched synthetic default.
  envBool.state.set('hasModel', true);
  envBool.state.set('lastCameraOrbit', '40deg 102deg 5.0m');
  sctx.lastCameraTarget = '0.0000m 1.5500m 0.0000m';
  assert.deepEqual(
    resolveLiveOrbitAndTarget({orbit: '0deg 90deg 3m', target: '0.0000m 0.0000m 0.0000m'}),
    {orbit: '40deg 102deg 5.0m', target: '0.0000m 1.5500m 0.0000m'},
  );

  // viewBoundsGen rapid-toggle race: stale getBounds() does not overwrite 'none'.
  let resolveBounds;
  const envBounds = makeAdapter({
    hostHandlers: {
      'threeLive.getBounds': () => new Promise((r) => { resolveBounds = r; }),
    },
  });
  t.after(() => envBounds.cleanup());
  const pAxis = setViewOption('sectionAxis', 'y');
  await flushMicrotasks();
  await setViewOption('sectionAxis', 'none');
  resolveBounds({center: [0, 2, 0], size: [4, 4, 4]});
  await pAxis;
  assert.equal(envBounds.state.get('sectionAxis'), 'none');
  assert.equal(envBounds.state.get('sectionPlane'), 'none');

  // resetView on non-Web restores lastViewerConfig without clearing solar coords.
  const envReset = makeAdapter({
    platform: 'android',
    initial: {hasSolar: true, solarLatitude: '37.8', solarLongitude: '-122.25', viewToneMapping: 'reinhard', viewBloom: 0.9},
  });
  t.after(() => envReset.cleanup());
  sctx.lastViewerConfig = {toneMapping: 'aces', bloom: 0.25, shadowMaps: 'pcf'};
  resetView();
  await flushMicrotasks();
  assert.equal(envReset.state.get('viewToneMapping'), 'aces');
  assert.equal(envReset.state.get('viewBloom'), 0.25);
  assert.equal(envReset.state.get('viewShadowMaps'), 'pcf');
  assert.equal(envReset.state.get('solarLatitude'), '37.8');
});

test('S4c lockstep handler parity: 25 removed handlers absent, studio.* 0/0/0, studio.host.* 16/16/16', () => {
  const web = readHostSource('web');
  const android = readHostSource('android');
  const ios = readHostSource('ios');
  const jsx = readStudioJsx();

  for (const h of S4C_MIGRATED_HANDLERS) {
    assert.ok(!web.includes(`'${h}'`), `web still has ${h}`);
    assert.ok(!android.includes(`"${h}"`), `android still has ${h}`);
    assert.ok(!ios.includes(`"${h}"`), `ios still has ${h}`);
    assert.ok(!jsx.includes(`'${h}'`) && !jsx.includes(`"${h}"`), `jsx still references ${h}`);
  }

  for (const p of ['studio.host.viewport', 'studio.host.files.save']) {
    assert.ok(web.includes(`'${p}'`), `web missing ${p}`);
    assert.ok(android.includes(`"${p}"`), `android missing ${p}`);
    assert.ok(ios.includes(`"${p}"`), `ios missing ${p}`);
  }

  const extract = (src, re) => new Set([...src.matchAll(re)].map((m) => m[1]));
  const wStudio = extract(web, /'(studio\.(?!host\.)[A-Za-z0-9_.]+)'\s*:\s*\{/g);
  const aStudio = extract(android, /register(?:Async)?\("(studio\.(?!host\.)[A-Za-z0-9_.]+)"\)/g);
  const iStudio = extract(ios, /register(?:Async)?\("(studio\.(?!host\.)[A-Za-z0-9_.]+)"\)/g);
  assert.deepEqual([...wStudio], []);
  assert.deepEqual([...aStudio].filter((x) => !iStudio.has(x)), []);
  assert.deepEqual([...iStudio].filter((x) => !aStudio.has(x)), []);

  const wHost = extract(web, /'(studio\.host\.[A-Za-z0-9_.]+)'\s*:\s*\{/g);
  const aHost = extract(android, /register(?:Async)?\("(studio\.host\.[A-Za-z0-9_.]+)"\)/g);
  const iHost = extract(ios, /register(?:Async)?\("(studio\.host\.[A-Za-z0-9_.]+)"\)/g);
  assert.deepEqual([...wHost].sort(), [...aHost].sort());
  assert.deepEqual([...wHost].sort(), [...iHost].sort());
});
