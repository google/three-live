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

import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  loadDemoById,
  loadDemoManifest,
  openModelFromUrl,
} from '../src/lib/scene_open.mjs';
import {buildShareUrl} from '../src/lib/share_link.mjs';

import {
  PLUGIN_MULTI_TAB_ID,
  PLUGIN_PANEL_REGISTRY,
  findDetectedPlugin,
  isPluginTabId,
  parseDetectedPlugins,
  resolveActivePluginSubTab,
  resolveContextualDrawerTab,
  shouldAutoFocusDomainTab,
} from '../src/lib/plugin_panels.mjs';
import {
  clearDetectedPluginsOnClose,
  syncDetectedPluginsOnSceneLoaded,
} from '../src/lib/plugin_sync.mjs';
import {
  SLIDER_SLOW_INTERVAL_MS,
  SLIDER_STEPPED_INTERVAL_MS,
  dispatchSliderCommit,
  dispatchSliderInput,
  isSliderChannelBusy,
  resetSliderDragChannels,
  resolveSliderDragTier,
} from '../src/lib/slider_throttle.mjs';
import {onSceneError, syncLifecycleFromRestore} from '../src/lib/project_lifecycle.mjs';
import {setViewOption} from '../src/lib/view_controller.mjs';
import {
  ANIMATION_SPEED_PRESETS,
  buildAnimationClipRows,
  cycleAnimationSpeed,
  formatAnimTimeSec,
  onAnimationTick,
  resetAnimationState,
  restartAnimation,
  seekAnimationPermille,
  selectAnimationClip,
  toggleAnimationLoop,
  toggleAnimationPlay,
} from '../src/lib/animation_controller.mjs';
import {
  onVariantApplied,
  resetVariantsState,
  resolveVariantMatch,
  selectVariant,
} from '../src/lib/variants_controller.mjs';
import {
  buildGapSegments,
  buildJointUiRows,
  cycleRobotReplaySpeed,
  formatJointValue,
  formatReplayTimeNs,
  jointValueToPermille,
  loadRobotRecordingUrl,
  onRoboticsReplayTick,
  onRoboticsState,
  permilleToJointValue,
  pickRobotRecordingFile,
  resetRobotPose,
  resetRoboticsState,
  seekRobotReplayPermille,
  setRobotJoint,
  setRobotJointPermille,
  toggleRobotFrames,
  toggleRobotReplayLoop,
  toggleRobotReplayPlay,
  unloadRobotRecording,
} from '../src/lib/robotics_controller.mjs';
import {
  resetStudioControllerState,
  sctx,
  setStudioRuntimeAdapter,
} from '../src/lib/studio_store.mjs';
import {sanitizeSidecarConfig} from '../src/lib/sidecar_config.mjs';
import {resolveRecordingParamUrl} from '../src/lib/url_utils.mjs';

function makeHarness(opts = {}) {
  const store = new Map(Object.entries(opts.initial || {}));
  const hostCalls = [];
  const releasedBlobs = [];
  let pickerResult = opts.pickerResult || [];

  const adapter = {
    read: (k) => store.get(k),
    write: (k, v) => store.set(k, v),
    batch: (fn) => fn(),
    host: async (name, args) => {
      hostCalls.push({name, args});
      if (typeof opts.onHost === 'function') return opts.onHost(name, args);
      return {ok: true, supported: true, ready: true};
    },
    blobs: {
      release: async (id) => {
        releasedBlobs.push(id);
      },
    },
    device: {
      showFilePicker: async () => pickerResult,
    },
    router: {
      location: () => ({
        pathname: '/three-live/studio/',
        search: '',
        hash: '',
        state: null,
      }),
    },
  };
  resetStudioControllerState();
  setStudioRuntimeAdapter(adapter);
  sctx.origin = 'https://google.github.io';
  sctx.href = 'https://google.github.io/three-live/studio/';
  sctx.baseHref = 'https://google.github.io/three-live/studio/';

  return {
    store,
    hostCalls,
    releasedBlobs,
    setPickerResult: (r) => {
      pickerResult = r;
    },
    cleanup: () => {
      resetStudioControllerState();
      setStudioRuntimeAdapter(null);
    },
  };
}

test('parseDetectedPlugins normalizes robotics and tracked follow-up plugin metadata', () => {
  assert.deepEqual(parseDetectedPlugins(''), []);
  assert.deepEqual(parseDetectedPlugins('{bad json'), []);

  const parsed = parseDetectedPlugins(
    JSON.stringify([
      {
        id: 'robotics',
        version: 1,
        jointCount: 6,
        frameCount: 2,
        hasEmbeddedRecording: true,
        robotIds: ['so101'],
      },
      {id: 'animations', count: 2, names: ['Idle', 'Walk']},
      {id: 'variants', count: 3, names: ['Yellow', 'Matte', 'Carbon']},
      {id: 'simulation', version: 1, bodyCount: 4, hasObjectives: true},
      {id: 'robotics', version: 1, jointCount: 99}, // duplicate ignored
    ]),
  );
  assert.equal(parsed.length, 4);
  assert.deepEqual(findDetectedPlugin(parsed, 'robotics'), {
    id: 'robotics',
    version: 1,
    jointCount: 6,
    frameCount: 2,
    hasEmbeddedRecording: true,
    robotIds: ['so101'],
  });
  assert.equal(findDetectedPlugin(parsed, 'animations').names.length, 2);
  assert.equal(findDetectedPlugin(parsed, 'variants').count, 3);
  assert.equal(findDetectedPlugin(parsed, 'simulation').hasObjectives, true);
});

test('resolveContextualDrawerTab enforces 0-clutter 4 tabs and <=5 mobile tab collapse', () => {
  // 0 active drawer plugins (simulation follow-up hasDrawerPanel: false) -> hidden 5th slot.
  const none = resolveContextualDrawerTab([
    {id: 'simulation', version: 1, bodyCount: 4, hasObjectives: true},
  ]);
  assert.equal(none.visible, false);
  assert.equal(none.mode, 'none');

  // 1 active drawer plugin (robotics) -> dedicated 5th "Robot" tab.
  const single = resolveContextualDrawerTab([
    {id: 'robotics', version: 1, jointCount: 6, frameCount: 1, hasEmbeddedRecording: false, robotIds: ['so101']},
  ]);
  assert.equal(single.visible, true);
  assert.equal(single.mode, 'single');
  assert.equal(single.tabId, 'plugin:robotics');
  assert.equal(single.label, 'Robot');
  assert.equal(isPluginTabId(single.tabId), true);
  assert.equal(isPluginTabId('inspect'), false);

  // 1 active drawer plugin (animations) -> dedicated 5th "Animate" tab.
  const singleAnim = resolveContextualDrawerTab([
    {id: 'animations', count: 2, names: ['Standard Drive', 'Slow Inspect']},
  ]);
  assert.equal(singleAnim.visible, true);
  assert.equal(singleAnim.mode, 'single');
  assert.equal(singleAnim.tabId, 'plugin:animations');
  assert.equal(singleAnim.label, 'Animate');

  // 1 active drawer plugin (variants) -> dedicated 5th "Variants" tab.
  const singleVar = resolveContextualDrawerTab([
    {id: 'variants', count: 3, names: ['Matte Black & Walnut', 'Copper & Brass', 'Alabaster & Chrome']},
  ]);
  assert.equal(singleVar.visible, true);
  assert.equal(singleVar.mode, 'single');
  assert.equal(singleVar.tabId, 'plugin:variants');
  assert.equal(singleVar.label, 'Variants');

  // 2+ active drawer plugins (animations + variants) -> single 5th "Plugins" tab (never > 5 tabs on mobile).
  const multi = resolveContextualDrawerTab([
    {id: 'animations', count: 2, names: ['Idle', 'Run']},
    {id: 'variants', count: 2, names: ['Steel', 'Copper']},
  ]);
  assert.equal(multi.visible, true);
  assert.equal(multi.mode, 'multi');
  assert.equal(multi.tabId, PLUGIN_MULTI_TAB_ID);
  assert.equal(multi.label, 'Plugins');
  assert.deepEqual(multi.pluginIds, ['animations', 'variants']);
  assert.equal(resolveActivePluginSubTab(multi, ''), 'animations');
  assert.equal(resolveActivePluginSubTab(multi, 'variants'), 'variants');
  assert.equal(resolveActivePluginSubTab(multi, 'robotics'), 'animations');

  // 2+ active drawer plugins with custom registry also collapses cleanly.
  const multiRegistry = PLUGIN_PANEL_REGISTRY.map((e) =>
    e.id === 'simulation' ? {...e, hasDrawerPanel: true} : e,
  );
  const multiSim = resolveContextualDrawerTab(
    [
      {id: 'robotics', version: 1, jointCount: 6, frameCount: 1, hasEmbeddedRecording: false, robotIds: ['so101']},
      {id: 'simulation', version: 1, bodyCount: 3, hasObjectives: true},
    ],
    multiRegistry,
  );
  assert.equal(multiSim.visible, true);
  assert.equal(multiSim.mode, 'multi');
  assert.equal(multiSim.tabId, PLUGIN_MULTI_TAB_ID);
  assert.deepEqual(multiSim.pluginIds, ['robotics', 'simulation']);

  // Auto-focus obeys edit session & preserveView guards.
  assert.equal(shouldAutoFocusDomainTab({contextualTabVisible: true, isEditing: false, preserveView: false}), true);
  assert.equal(shouldAutoFocusDomainTab({contextualTabVisible: true, isEditing: true, preserveView: false}), false);
  assert.equal(shouldAutoFocusDomainTab({contextualTabVisible: true, isEditing: false, preserveView: true}), false);
});

test('resolveRecordingParamUrl validates schemes, characters, and extensions strictly', () => {
  const env = {
    origin: 'https://google.github.io',
    href: 'https://google.github.io/three-live/studio/',
  };
  const httpsRes = resolveRecordingParamUrl(
    'https://google.github.io/three-live/robotics/assets/so101_pick_demo.tlrec',
    env,
  );
  assert.equal(httpsRes.name, 'so101_pick_demo.tlrec');

  const relRes = resolveRecordingParamUrl('../robotics/assets/so101_pick_demo.tlrec', env);
  assert.equal(relRes.url, 'https://google.github.io/three-live/robotics/assets/so101_pick_demo.tlrec');
  assert.equal(relRes.isSameOrigin, true);

  const localRes = resolveRecordingParamUrl('http://127.0.0.1:4310/run.tlrec', env);
  assert.equal(localRes.url, 'http://127.0.0.1:4310/run.tlrec');

  for (const bad of [
    '',
    'http://evil.example/demo.tlrec',
    'http://foo.localhost/demo.tlrec',
    'https://example.com/my demo.tlrec',
    'https://example.com/robot.glb',
    'javascript:alert(1)//a.tlrec',
    'file:///etc/passwd.tlrec',
    'https://example.com/a.tlrec\nX-Injected: 1',
    'https://example.com/a\\b.tlrec',
    'https://example.com/not-a-recording.json',
    'https://user:pass@example.com/a.tlrec',
    'https://example.com/caf\u00e9.tlrec',
  ]) {
    assert.throws(() => resolveRecordingParamUrl(bad, env), {message: /.+/}, `should reject ${JSON.stringify(bad)}`);
  }
});

test('robotics pure formatters handle revolute, prismatic, timestamps, and timeline gaps', () => {
  assert.equal(formatJointValue('revolute', Math.PI / 2), '90.0°');
  assert.equal(formatJointValue('prismatic', 0.0425), '42.5 mm');
  assert.equal(formatReplayTimeNs(2_950_000_000), '00:02.95');

  const rows = buildJointUiRows([
    {
      id: 'shoulder_pan',
      robotId: 'so101',
      linkSemanticId: 'shoulder',
      kind: 'revolute',
      value: 0.5,
      defaultValue: 0,
      lower: -1.9,
      upper: 1.9,
      trackStatus: 'gap',
    },
    {
      id: 'finger_right',
      robotId: 'so101',
      linkSemanticId: 'finger',
      kind: 'prismatic',
      value: 0.02,
      defaultValue: 0,
      mimic: {joint: 'finger_left', multiplier: -1, offset: 0},
    },
  ]);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].isGap, true);
  assert.equal(rows[0].gapLabel, 'gap');
  assert.equal(rows[1].isMimic, true);
  assert.equal(rows[1].step, 0.001);

  const segs = buildGapSegments(
    [{startNs: 2_200_000_000, endNs: 3_700_000_000, kind: 'all'}],
    6_000_000_000,
  );
  assert.equal(segs.length, 1);
  assert.equal(segs[0].kind, 'all');
  assert.equal(segs[0].leftPct, '36.67%');
  assert.equal(segs[0].widthPct, '25.00%');
});

test('syncDetectedPluginsOnSceneLoaded applies robotics lighting fallback and clears cleanly on non-robotics switch', () => {
  const h = makeHarness({
    initial: {xrDevice: 'desktop', activeTab: 'edit', drawerOpen: false, isEditing: false},
  });
  try {
    syncDetectedPluginsOnSceneLoaded(
      JSON.stringify([
        {
          id: 'robotics',
          version: 1,
          jointCount: 6,
          frameCount: 1,
          hasEmbeddedRecording: false,
          robotIds: ['so101'],
        },
      ]),
      null,
    );
    assert.equal(h.store.get('contextualTabVisible'), true);
    assert.equal(h.store.get('contextualTabId'), 'plugin:robotics');
    assert.equal(h.store.get('activeTab'), 'plugin:robotics');
    assert.equal(h.store.get('drawerOpen'), true);
    assert.equal(sctx.lastViewerConfig.environmentImage, 'legacy');
    assert.equal(sctx.lastViewerConfig.toneMapping, 'aces');
    assert.equal(sctx.lastViewerConfig.exposure, 0.92);

    // Explicit sidecar lighting is preserved when present.
    sctx.lastViewerConfig = {toneMapping: 'agx', exposure: 1.4};
    sctx.activeExplicitConfig = {viewer: {toneMapping: 'agx', exposure: 1.4}};
    syncDetectedPluginsOnSceneLoaded(
      JSON.stringify([
        {id: 'robotics', version: 1, jointCount: 6, frameCount: 1, hasEmbeddedRecording: false, robotIds: ['so101']},
      ]),
      null,
    );
    assert.equal(sctx.lastViewerConfig.toneMapping, 'agx');
    assert.equal(sctx.lastViewerConfig.exposure, 1.4);

    // Switching to a non-robotics scene hides 5th tab and returns activeTab to 'inspect'.
    syncDetectedPluginsOnSceneLoaded('[]', null);
    assert.equal(h.store.get('contextualTabVisible'), false);
    assert.equal(h.store.get('activeTab'), 'inspect');
    assert.equal(h.store.get('roboticsReady'), false);
  } finally {
    h.cleanup();
  }
});

test('robotics controller wires threeLive.robotics ops, ?recording= autoload, and blob cleanup', async () => {
  const baseSnap = {
    ok: true,
    supported: true,
    ready: true,
    robotIds: ['so101'],
    joints: [
      {
        id: 'shoulder_pan',
        robotId: 'so101',
        linkSemanticId: 'shoulder',
        kind: 'revolute',
        value: 0,
        defaultValue: 0,
        lower: -1.9,
        upper: 1.9,
      },
    ],
    frames: [{id: 'gripperframe', robotId: 'so101', linkSemanticId: 'gripper', nodeIndex: 5}],
    framesVisible: false,
    eePose: {
      frameId: 'gripperframe',
      robotId: 'so101',
      robotSpace: {translation: [0.3, 0, 0.2], rotation: [0, 0, 0, 1]},
      worldSpace: {translation: [0, 0.2, 0.3], rotation: [0, 0, 0, 1]},
    },
    replayState: null,
  };
  let failLoad = false;
  const h = makeHarness({
    onHost: (name, args) => {
      if (name !== 'threeLive.robotics') return {ok: true};
      if (args.op === 'loadRecording') {
        if (failLoad) throw new Error('corrupt tlrec');
        return {
          ...baseSnap,
          replayState: {
            playing: false,
            currentTimeNs: 0,
            durationNs: 6_000_000_000,
            speed: 1,
            looping: false,
            overallStatus: 'valid',
            activeGap: null,
            metadata: {
              sourceFormat: 'tlrec',
              taskInstruction: 'Pick cube',
              timelineGaps: [{startNs: 2_200_000_000, endNs: 3_700_000_000, kind: 'all'}],
            },
          },
        };
      }
      if (args.op === 'setJoint') {
        return {
          ...baseSnap,
          joints: [{...baseSnap.joints[0], value: args.value}],
        };
      }
      if (args.op === 'setFramesVisible') {
        return {...baseSnap, framesVisible: args.visible};
      }
      return baseSnap;
    },
  });

  try {
    // Pending ?recording= loads automatically once robotics reports ready.
    sctx.pendingRoboticsRecordingUrl =
      'https://google.github.io/three-live/robotics/assets/so101_pick_demo.tlrec';
    onRoboticsState({
      ready: true,
      robotIdsJson: '["so101"]',
      jointsJson: JSON.stringify(baseSnap.joints),
      framesJson: JSON.stringify(baseSnap.frames),
      selectedLinkJson: 'null',
      replayStateJson: 'null',
    });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(h.store.get('roboticsReady'), true);
    assert.equal(h.store.get('roboticsHasRecording'), true);
    assert.equal(h.store.get('roboticsTaskInstruction'), 'Pick cube');
    assert.equal(h.store.get('roboticsGapSegments').length, 1);

    // Replay tick updates playhead & amber gap badge.
    onRoboticsReplayTick({
      currentTimeNs: 2_950_000_000,
      durationNs: 6_000_000_000,
      playing: true,
      speed: 1,
      looping: false,
      overallStatus: 'all_gap',
      activeGapJson: '[2200000000,3700000000]',
      eePoseJson: JSON.stringify(baseSnap.eePose),
    });
    assert.equal(h.store.get('roboticsGapLabel'), 'Data gap 00:02.20–00:03.70');
    assert.equal(h.store.get('roboticsEePose').rosLabel, '0.300, 0.000, 0.200 m');

    await setRobotJoint('shoulder_pan', 0.5);
    assert.equal(h.store.get('roboticsJoints')[0].value, 0.5);
    await toggleRobotFrames();
    assert.equal(h.store.get('roboticsFramesVisible'), true);
    await resetRobotPose();
    await toggleRobotReplayPlay();
    await seekRobotReplayPermille(500);
    await cycleRobotReplaySpeed();
    await toggleRobotReplayLoop();

    // Local .tlrec picker ingests blobId and releases temporary blob immediately in finally.
    h.setPickerResult([
      {blobId: 'blob_rec_1', name: 'local.tlrec'},
      {blobId: 'blob_extra_1', name: 'extra.tlrec'},
    ]);
    const ok1 = await pickRobotRecordingFile();
    assert.equal(ok1, true);
    assert.ok(h.releasedBlobs.includes('blob_rec_1'));
    assert.ok(h.releasedBlobs.includes('blob_extra_1'));

    // Failed picker load also releases its blob immediately.
    failLoad = true;
    h.setPickerResult([{blobId: 'blob_bad_2', name: 'bad.tlrec'}]);
    const ok2 = await pickRobotRecordingFile();
    assert.equal(ok2, false);
    assert.ok(h.releasedBlobs.includes('blob_bad_2'));
    failLoad = false;

    await unloadRobotRecording();

    // Invalid URL fails gracefully without throwing.
    const badRes = await loadRobotRecordingUrl('http://evil.example/x.tlrec', {silentErrorToast: true});
    assert.equal(badRes, false);

    clearDetectedPluginsOnClose();
    assert.equal(h.store.get('roboticsReady'), false);
    assert.equal(h.store.get('contextualTabVisible'), false);
  } finally {
    h.cleanup();
  }
});

test('audit fixes: normalized permille sliders, multi-robot qualifiedId, unlinked native fallback, sidecar environmentImage, and {ok:false}', async () => {
  // B1: Normalized [0, 1000] permille mapping supports negative revolute & small prismatic bounds.
  const rows = buildJointUiRows([
    {id: 'shoulder', robotId: 'left_arm', kind: 'revolute', value: -1.9, lower: -1.9, upper: 1.9},
    {id: 'shoulder', robotId: 'right_arm', kind: 'revolute', value: 0, lower: -1.9, upper: 1.9},
    {id: 'grip', robotId: 'left_arm', kind: 'prismatic', value: 0.02, lower: 0, upper: 0.04},
  ]);
  assert.equal(rows[0].sliderPermille, 0);
  assert.equal(rows[1].sliderPermille, 500);
  assert.equal(rows[2].sliderPermille, 500);
  assert.equal(jointValueToPermille(1.9, -1.9, 1.9), 1000);
  assert.equal(permilleToJointValue(rows[0], 0), -1.9);
  assert.equal(permilleToJointValue(rows[0], 250), -0.95);
  assert.equal(permilleToJointValue(rows[2], 750), 0.03);

  // B3: sanitizeSidecarConfig preserves valid viewer.environmentImage and strips unsafe values.
  const safeSidecar = sanitizeSidecarConfig({viewer: {environmentImage: 'neutral'}});
  assert.equal(safeSidecar.viewer.environmentImage, 'neutral');
  const httpsSidecar = sanitizeSidecarConfig({viewer: {environmentImage: 'https://cdn.example/env.hdr'}});
  assert.equal(httpsSidecar.viewer.environmentImage, 'https://cdn.example/env.hdr');
  const badSidecar = sanitizeSidecarConfig({viewer: {environmentImage: 'javascript:alert(1)'}});
  assert.equal(badSidecar, null);

  // B2 + M2 + M4: Unlinked native build (`supported: false`) detected proactively via getState;
  // multi-robot qualifiedId routes right_arm independently; {ok: false} rejects load.
  let mockSupported = false;
  const setCalls = [];
  const h = makeHarness({
    initial: {xrDevice: 'desktop', activeTab: 'edit', drawerOpen: false, isEditing: false},
    onHost: (name, args) => {
      if (name !== 'threeLive.robotics') return {ok: true};
      if (args.op === 'getState') {
        return mockSupported
          ? {ok: true, supported: true, ready: true, robotIds: ['left_arm', 'right_arm'], joints: rows, frames: []}
          : {ok: false, supported: false, ready: false, error: 'ThreeLiveRobotics not linked'};
      }
      if (args.op === 'setJoint') {
        setCalls.push(args);
        return {ok: true, supported: true, ready: true, robotIds: ['left_arm', 'right_arm'], joints: rows, frames: []};
      }
      if (args.op === 'loadRecording') {
        return {ok: false, supported: false, ready: false, error: 'unsupported'};
      }
      return {ok: true};
    },
  });
  try {
    syncDetectedPluginsOnSceneLoaded(
      JSON.stringify([{id: 'robotics', version: 1, jointCount: 3, frameCount: 0, hasEmbeddedRecording: false, robotIds: ['left_arm', 'right_arm']}]),
      null,
    );
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(h.store.get('roboticsSupported'), false);
    assert.equal(h.store.get('hasRoboticsPlugin'), true);

    // Ready multi-robot permille drag targets right_arm/shoulder specifically.
    mockSupported = true;
    resetRoboticsState();
    h.store.set('roboticsReady', true);
    h.store.set('roboticsJoints', rows);
    await setRobotJointPermille('right_arm/shoulder', 250);
    assert.equal(setCalls.length, 1);
    assert.equal(setCalls[0].id, 'right_arm/shoulder');
    assert.equal(setCalls[0].value, -0.95);

    // {ok: false} from host rejects recording load rather than reporting success.
    const okFail = await loadRobotRecordingUrl('https://google.github.io/demo.tlrec', {silentErrorToast: true});
    assert.equal(okFail, false);
    assert.equal(h.store.get('roboticsRecordingError'), 'unsupported');
  } finally {
    h.cleanup();
  }
});

test('PR 4 SO-101 gallery demo loads on Web and Native (blobId + cleanup) and shares #p=robot_arm', async () => {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
  const manifest = JSON.parse(
    fs.readFileSync(path.join(repoRoot, 'examples/scenes/manifest.json'), 'utf8'),
  );
  const so101Entry = manifest.find((d) => d.id === 'robot_arm');
  assert.ok(so101Entry, 'manifest.json contains robot_arm entry');
  assert.equal(so101Entry.file, 'so101.glb');
  assert.equal(so101Entry.recording, 'so101_pick_demo.tlrec');
  assert.equal(so101Entry.camera?.orbit, '42deg 68deg auto');
  assert.ok(so101Entry.aliases.includes('so101'));

  const baseSnap = {
    ok: true,
    supported: true,
    ready: true,
    robotIds: ['so101'],
    joints: [
      {id: 'shoulder_pan', robotId: 'so101', linkSemanticId: 'shoulder', kind: 'revolute', value: 0, lower: -1.9, upper: 1.9},
    ],
    frames: [{id: 'gripperframe', robotId: 'so101', linkSemanticId: 'gripper', nodeIndex: 5}],
    framesVisible: false,
    eePose: null,
    replayState: {
      playing: false,
      currentTimeNs: 0,
      durationNs: 6_000_000_000,
      speed: 1,
      looping: false,
      overallStatus: 'valid',
      activeGap: null,
      metadata: {sourceFormat: 'tlrec', taskInstruction: 'SO-101 pick demo', timelineGaps: []},
    },
  };

  // 1. Web: loadDemoManifest preserves recording & camera, loadDemoById('so101') opens GLB + drains URL recording.
  const hWeb = makeHarness({
    onHost: (name, args) => {
      if (name === 'studio.host.openScene' && args.op === 'openModel') {
        hWeb.store.set('hasModel', true);
        hWeb.store.set('modelUrl', args.uri);
        hWeb.store.set('activeDemoId', args.demoId || '');
        return {ok: true};
      }
      if (name === 'studio.host.openScene' && args.op === 'shareMeta') {
        return {
          undoDepth: 0,
          loadedDemoId: 'robot_arm',
          isUnmodifiedDemo: true,
          activeDirectSource: '',
          sourceTooLarge: false,
          activeModelConfigUrl: '',
        };
      }
      if (name === 'threeLive.robotics') return baseSnap;
      return {ok: true};
    },
  });
  try {
    sctx.platform = 'web';
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      if (String(url).endsWith('scenes/manifest.json')) {
        return {ok: true, status: 200, json: async () => manifest};
      }
      return {ok: false, status: 404};
    };
    try {
      await loadDemoManifest();
    } finally {
      globalThis.fetch = origFetch;
    }
    const loadedEntry = sctx.demoCatalog.find((d) => d.id === 'robot_arm');
    assert.equal(loadedEntry?.recording, 'so101_pick_demo.tlrec');
    assert.equal(loadedEntry?.camera?.orbit, '42deg 68deg auto');

    const okWeb = await loadDemoById('so101', false);
    assert.equal(okWeb, true);
    const openModelCall = hWeb.hostCalls.find(
      (c) => c.name === 'studio.host.openScene' && c.args.op === 'openModel',
    );
    assert.ok(openModelCall, 'Web loadDemoById calls openModel');
    assert.equal(openModelCall.args.demoId, 'robot_arm');
    assert.equal(openModelCall.args.uri, 'https://google.github.io/three-live/studio/scenes/so101.glb');
    assert.equal(openModelCall.args.sidecar?.camera?.orbit, '42deg 68deg auto');
    assert.equal(openModelCall.args.sidecar?.viewer?.environmentImage, 'legacy');
    assert.equal(
      sctx.pendingRoboticsRecordingUrl,
      'https://google.github.io/three-live/studio/scenes/so101_pick_demo.tlrec',
    );

    // Robotics ready drains pending Web recording URL.
    onRoboticsState({
      ready: true,
      robotIdsJson: '["so101"]',
      jointsJson: JSON.stringify(baseSnap.joints),
      framesJson: JSON.stringify(baseSnap.frames),
      selectedLinkJson: 'null',
      replayStateJson: 'null',
    });
    await new Promise((r) => setTimeout(r, 10));
    const loadRecCall = hWeb.hostCalls.find(
      (c) => c.name === 'threeLive.robotics' && c.args.op === 'loadRecording',
    );
    assert.equal(
      loadRecCall?.args?.url,
      'https://google.github.io/three-live/studio/scenes/so101_pick_demo.tlrec',
    );

    // Share link resolves to #p=robot_arm for unmodified GLB demo.
    const shared = await buildShareUrl('https://google.github.io/three-live/studio/');
    assert.deepEqual(shared, {
      url: 'https://google.github.io/three-live/studio/#p=robot_arm',
      isDemo: true,
      undoDepth: 0,
    });

    // Re-opening robot_arm while already mounted resets pose + reloads recording without calling openModel again.
    const openCountBefore = hWeb.hostCalls.filter((c) => c.args?.op === 'openModel').length;
    const okReopen = await loadDemoById('robot_arm', false);
    assert.equal(okReopen, true);
    assert.equal(
      hWeb.hostCalls.filter((c) => c.args?.op === 'openModel').length,
      openCountBefore,
    );
    assert.ok(hWeb.hostCalls.some((c) => c.name === 'threeLive.robotics' && c.args.op === 'resetPose'));
  } finally {
    hWeb.cleanup();
  }

  // 2. Native (Android/iOS): loadDemoSource -> GLB file:// URI + recordingBlobId -> drained & released.
  let supersedeNext = false;
  const hNative = makeHarness({
    initial: {'sys.platform': 'android', demoScenes: manifest},
    onHost: async (name, args) => {
      if (name === 'studio.host.openScene' && args.op === 'loadDemoSource') {
        if (supersedeNext) {
          supersedeNext = false;
          sctx.hashLoadGen += 1;
          return {kind: 'glb', uri: 'file:///cache/so101.glb', recordingBlobId: 'blob_stale_tlrec'};
        }
        return {kind: 'glb', uri: 'file:///cache/so101.glb', recordingBlobId: 'blob_native_tlrec'};
      }
      if (name === 'studio.host.openScene' && args.op === 'openModel') {
        hNative.store.set('hasModel', true);
        hNative.store.set('modelUrl', args.uri);
        hNative.store.set('activeDemoId', args.demoId || '');
        return {ok: true};
      }
      if (name === 'threeLive.robotics') return baseSnap;
      return {ok: true};
    },
  });
  try {
    sctx.platform = 'android';
    // Superseded load releases its temporary recordingBlobId immediately.
    supersedeNext = true;
    const cancelled = await loadDemoById('robot_arm', false);
    assert.equal(cancelled, false);
    assert.ok(hNative.releasedBlobs.includes('blob_stale_tlrec'));

    // Normal native load queues recordingBlobId, drains via loadRobotRecordingBlob, and releases blob in finally.
    const okNative = await loadDemoById('robot_arm', false);
    assert.equal(okNative, true);
    assert.equal(sctx.pendingRoboticsRecordingBlobId, 'blob_native_tlrec');
    assert.equal(sctx.pendingRoboticsRecordingUrl, '');

    onRoboticsState({
      ready: true,
      robotIdsJson: '["so101"]',
      jointsJson: JSON.stringify(baseSnap.joints),
      framesJson: JSON.stringify(baseSnap.frames),
      selectedLinkJson: 'null',
      replayStateJson: 'null',
    });
    await new Promise((r) => setTimeout(r, 10));
    const nativeLoadRec = hNative.hostCalls.find(
      (c) => c.name === 'threeLive.robotics' && c.args.op === 'loadRecording',
    );
    assert.equal(nativeLoadRec?.args?.blobId, 'blob_native_tlrec');
    assert.ok(hNative.releasedBlobs.includes('blob_native_tlrec'));
  } finally {
    hNative.cleanup();
  }
});

test('PR 4 audit fixes: B1 mobile samples, M1 blob cleanup, M2 fast-path/cross-mode/supersede, M3-M4/m1-m3 parity', async () => {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

  // B1: Mobile sample apps skip non-JS/MJS manifest entries (so101.glb) safely.
  const androidSamples = fs.readFileSync(
    path.join(repoRoot, 'mobile/examples/android_compose/src/main/java/com/google/threelive/example/SampleScenes.kt'),
    'utf8',
  );
  const iosSamples = fs.readFileSync(
    path.join(repoRoot, 'mobile/examples/ios_swiftui/SampleScenes.swift'),
    'utf8',
  );
  assert.match(androidSamples, /endsWith\("\.js"/);
  assert.match(androidSamples, /runCatching\s*\{\s*assets\.open/);
  assert.match(iosSamples, /hasSuffix\("\.js"\)/);

  // M3, M4, m1, N1, N2, N3: Mobile host parity & fail-loud build staging.
  const androidStateUtils = fs.readFileSync(
    path.join(repoRoot, 'apps/studio/src/host_functions/android/StateUtils.kt'),
    'utf8',
  );
  const androidSidecar = fs.readFileSync(
    path.join(repoRoot, 'apps/studio/src/host_functions/android/SidecarAndDemos1.kt'),
    'utf8',
  );
  const iosSidecar = fs.readFileSync(
    path.join(repoRoot, 'apps/studio/src/host_functions/ios/StudioSidecarAndDemos1.swift'),
    'utf8',
  );
  const buildSh = fs.readFileSync(path.join(repoRoot, 'apps/studio/build.sh'), 'utf8');
  assert.match(androidStateUtils, /File\.createTempFile\("demo_", "\.tmp", dir\)/);
  assert.match(androidStateUtils, /tmp\.renameTo\(dst\)/);
  assert.match(androidStateUtils, /replace\("\+", "%20"\)/);
  assert.match(androidSidecar, /openLocalModelFile[\s\S]*queuedReplayPatches\.clear\(\)/);
  assert.match(iosSidecar, /openLocalModelFile[\s\S]*queuedReplayPatchJsons\.removeAll\(\)/);
  assert.match(buildSh, /missing SO-101 gallery asset/);

  // M1: Unlinked native build (`supported: false`) and `openModel` rejection both release pending blobId.
  let rejectOpenModel = false;
  let mockSupported = false;
  const hM1 = makeHarness({
    initial: {
      'sys.platform': 'android',
      demoScenes: [
        {
          id: 'robot_arm',
          file: 'so101.glb',
          recording: 'so101_pick_demo.tlrec',
          name: 'SO-101 Robot Arm',
          aliases: ['so101'],
        },
        {
          id: 'plain_glb',
          file: 'plain.glb',
          name: 'Plain GLB',
          aliases: [],
        },
      ],
    },
    onHost: async (name, args) => {
      if (name === 'studio.host.openScene' && args.op === 'loadDemoSource') {
        if (args.id === 'plain_glb') return {kind: 'glb', uri: 'file:///cache/plain.glb'};
        return {
          kind: 'glb',
          uri: 'file:///cache/so101.glb',
          recordingBlobId: rejectOpenModel ? 'blob_open_fail' : 'blob_unsupported',
        };
      }
      if (name === 'studio.host.openScene' && args.op === 'openModel') {
        if (rejectOpenModel) throw new Error('openModel boom');
        hM1.store.set('hasModel', true);
        hM1.store.set('modelUrl', args.uri);
        hM1.store.set('activeDemoId', args.demoId || '');
        return {ok: true};
      }
      if (name === 'threeLive.robotics' && args.op === 'getState') {
        return {ok: false, supported: mockSupported, ready: false, error: 'not linked'};
      }
      return {ok: true};
    },
  });
  try {
    sctx.platform = 'android';
    rejectOpenModel = true;
    const failed = await loadDemoById('robot_arm', false);
    assert.equal(failed, false);
    assert.ok(hM1.releasedBlobs.includes('blob_open_fail'));
    assert.equal(sctx.pendingRoboticsRecordingBlobId, '');
    rejectOpenModel = false;

    const loaded = await loadDemoById('robot_arm', false);
    assert.equal(loaded, true);
    assert.equal(sctx.pendingRoboticsRecordingBlobId, 'blob_unsupported');
    syncDetectedPluginsOnSceneLoaded(
      JSON.stringify([{id: 'robotics', version: 1, jointCount: 6, frameCount: 1, hasEmbeddedRecording: false, robotIds: ['so101']}]),
      null,
    );
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(sctx.pendingRoboticsRecordingBlobId, '');
    assert.ok(hM1.releasedBlobs.includes('blob_unsupported'));

    // m3: Non-robotics GLB demo without `recording` does not force ROBOTICS_DEFAULT_VIEWER_CONFIG.
    await loadDemoById('plain_glb', false);
    const plainCall = hM1.hostCalls.find(
      (c) => c.name === 'studio.host.openScene' && c.args.op === 'openModel' && c.args.demoId === 'plain_glb',
    );
    assert.equal(plainCall?.args?.sidecar?.viewer, undefined);
  } finally {
    hM1.cleanup();
  }

  // M2 + m2: Retry after failed load, cross-mode ?model= <-> #p=robot_arm, supersede during fast-path, and undoDepth > 0 share link.
  let openModelCount = 0;
  let supersedeOnReset = false;
  const hM2 = makeHarness({
    initial: {
      demoScenes: [
        {id: 'robot_arm', file: 'so101.glb', recording: 'so101_pick_demo.tlrec', name: 'SO-101 Robot Arm', aliases: ['so101']},
      ],
    },
    onHost: async (name, args) => {
      if (name === 'studio.host.openScene' && args.op === 'openModel') {
        openModelCount += 1;
        hM2.store.set('hasModel', true);
        hM2.store.set('modelUrl', args.uri);
        hM2.store.set('activeDemoId', args.demoId || '');
        return {ok: true};
      }
      if (name === 'studio.host.openScene' && args.op === 'shareMeta') {
        return {
          undoDepth: sctx.localPatchUndoDepth,
          loadedDemoId: hM2.store.get('activeDemoId') || '',
          isUnmodifiedDemo: Boolean(hM2.store.get('activeDemoId')),
          activeDirectSource: '',
          sourceTooLarge: false,
          activeModelConfigUrl: '',
        };
      }
      if (name === 'threeLive.robotics' && args.op === 'resetPose' && supersedeOnReset) {
        supersedeOnReset = false;
        sctx.hashLoadGen += 1;
        return {ok: true, supported: true, ready: true};
      }
      return {ok: true, supported: true, ready: true};
    },
  });
  try {
    sctx.platform = 'web';
    sctx.demoCatalog = [
      {id: 'robot_arm', file: 'so101.glb', recording: 'so101_pick_demo.tlrec', name: 'SO-101 Robot Arm', aliases: ['so101']},
    ];
    // 1. Failed load (hasModel=true, modelUrl=so101, roboticsReady=false) MUST retry openModel.
    hM2.store.set('hasModel', true);
    hM2.store.set('modelUrl', 'https://google.github.io/three-live/studio/scenes/so101.glb');
    hM2.store.set('activeDemoId', 'robot_arm');
    hM2.store.set('roboticsReady', false);
    await loadDemoById('robot_arm', false);
    assert.equal(openModelCount, 1, 'must retry openModel when roboticsReady is false');

    // 2. Switching from #p=robot_arm to ?model=.../so101.glb clears activeDemoId via full openModel.
    hM2.store.set('roboticsReady', true);
    await openModelFromUrl('https://google.github.io/three-live/studio/scenes/so101.glb', false, {});
    assert.equal(openModelCount, 2, 'switching from demo to ?model= must run openModel to clear demoId');
    assert.equal(hM2.store.get('activeDemoId'), '');

    // 3. Switching back from ?model=.../so101.glb to #p=robot_arm runs openModel to restore demo identity.
    await loadDemoById('robot_arm', false);
    assert.equal(openModelCount, 3, 'switching from ?model= to demo must run openModel to restore demoId');
    assert.equal(hM2.store.get('activeDemoId'), 'robot_arm');

    // 4. Superseding during already-mounted fast-path resetPose aborts before loadRecording.
    hM2.store.set('roboticsReady', true);
    supersedeOnReset = true;
    const recCallsBefore = hM2.hostCalls.filter((c) => c.args?.op === 'loadRecording').length;
    const fastRes = await loadDemoById('robot_arm', false);
    assert.equal(fastRes, false);
    assert.equal(hM2.hostCalls.filter((c) => c.args?.op === 'loadRecording').length, recCallsBefore);

    // 5. m2: Share link still resolves to #p=robot_arm even with Tier-1 patches (undoDepth > 0).
    sctx.localPatchUndoDepth = 2;
    const patchedShare = await buildShareUrl('https://google.github.io/three-live/studio/');
    assert.deepEqual(patchedShare, {
      url: 'https://google.github.io/three-live/studio/#p=robot_arm',
      isDemo: false,
      undoDepth: 2,
    });
  } finally {
    hM2.cleanup();
  }
});

test('Wave-2 variants_controller handles KHR_materials_variants selection, ?variant= deep-link, and events', () => {
  assert.equal(resolveVariantMatch(['Copper & Brass', 'Matte Black & Walnut'], 'copper & brass'), 'Copper & Brass');
  assert.equal(resolveVariantMatch(['Copper & Brass'], 'Default'), '');
  assert.equal(resolveVariantMatch(['Copper & Brass'], 'Nonexistent'), null);

  const h = makeHarness({
    initial: {xrDevice: 'desktop', activeTab: 'edit', drawerOpen: false, isEditing: false},
  });
  try {
    sctx.pendingVariantName = 'copper & brass';
    syncDetectedPluginsOnSceneLoaded(
      JSON.stringify([
        {id: 'variants', count: 3, names: ['Matte Black & Walnut', 'Copper & Brass', 'Alabaster & Chrome']},
      ]),
      null,
    );
    assert.equal(h.store.get('contextualTabVisible'), true);
    assert.equal(h.store.get('contextualTabId'), 'plugin:variants');
    assert.equal(h.store.get('contextualTabLabel'), 'Variants');
    assert.equal(h.store.get('activeTab'), 'plugin:variants');
    assert.equal(h.store.get('hasVariantsPlugin'), true);
    assert.deepEqual(h.store.get('availableVariants'), [
      'Matte Black & Walnut',
      'Copper & Brass',
      'Alabaster & Chrome',
    ]);
    assert.equal(h.store.get('activeVariantName'), 'Copper & Brass');
    assert.equal(sctx.pendingVariantName, '');

    selectVariant('Alabaster & Chrome');
    assert.equal(h.store.get('activeVariantName'), 'Alabaster & Chrome');
    selectVariant('');
    assert.equal(h.store.get('activeVariantName'), '');

    onVariantApplied({variantName: 'Matte Black & Walnut'});
    assert.equal(h.store.get('activeVariantName'), 'Matte Black & Walnut');
    onVariantApplied({variantName: 'Default'});
    assert.equal(h.store.get('activeVariantName'), '');

    resetVariantsState();
    assert.equal(h.store.get('hasVariantsPlugin'), false);
    assert.deepEqual(h.store.get('availableVariants'), []);
  } finally {
    h.cleanup();
  }
});

test('Wave-2 animation_controller wires threeLive.animation transport, ?animation= deep-link, and ticks', async () => {
  assert.equal(formatAnimTimeSec(0), '00:00.00');
  assert.equal(formatAnimTimeSec(65.25), '01:05.25');
  assert.equal(formatAnimTimeSec(-5), '00:00.00');

  const rows = buildAnimationClipRows([
    {index: 0, name: 'Standard Drive', durationSec: 4.0},
    {index: 1, name: '', durationSec: 10.0},
  ]);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].durationLabel, '00:04.00');
  assert.equal(rows[1].name, 'Animation 2');
  assert.equal(rows[1].durationLabel, '00:10.00');

  const state = {
    ok: true,
    supported: true,
    ready: true,
    clips: [
      {index: 0, name: 'Standard Drive', durationSec: 4.0},
      {index: 1, name: 'Slow Inspect', durationSec: 10.0},
    ],
    activeIndex: 0,
    activeName: 'Standard Drive',
    playing: true,
    currentTimeSec: 1.0,
    durationSec: 4.0,
    speed: 1,
    looping: true,
  };
  const h = makeHarness({
    initial: {xrDevice: 'desktop', activeTab: 'edit', drawerOpen: false, isEditing: false},
    onHost: (name, args) => {
      if (name !== 'threeLive.animation') return {ok: true};
      if (args.op === 'selectClip') {
        const idx =
          typeof args.index === 'number'
            ? args.index
            : state.clips.findIndex((c) => c.name.toLowerCase() === String(args.name || '').toLowerCase());
        const clip = state.clips[idx >= 0 ? idx : 0];
        state.activeIndex = clip.index;
        state.activeName = clip.name;
        state.durationSec = clip.durationSec;
        state.currentTimeSec = 0;
        return {...state};
      }
      if (args.op === 'pause') {
        state.playing = false;
        return {...state};
      }
      if (args.op === 'play') {
        state.playing = true;
        return {...state};
      }
      if (args.op === 'seek') {
        state.currentTimeSec = args.timeSec;
        return {...state};
      }
      if (args.op === 'setSpeed') {
        state.speed = args.speed;
        return {...state};
      }
      if (args.op === 'setLoop') {
        state.looping = args.looping;
        return {...state};
      }
      return {...state};
    },
  });
  try {
    sctx.pendingAnimationName = '1'; // 0-based index deep-link
    syncDetectedPluginsOnSceneLoaded(
      JSON.stringify([{id: 'animations', count: 2, names: ['Standard Drive', 'Slow Inspect']}]),
      null,
    );
    assert.equal(h.store.get('contextualTabId'), 'plugin:animations');
    assert.equal(h.store.get('contextualTabLabel'), 'Animate');
    assert.equal(h.store.get('activeTab'), 'plugin:animations');

    await new Promise((r) => setTimeout(r, 15));
    assert.equal(h.store.get('animationReady'), true);
    assert.equal(h.store.get('animationActiveIndex'), 1);
    assert.equal(h.store.get('animationActiveName'), 'Slow Inspect');
    assert.equal(h.store.get('animationDurationSec'), 10.0);

    await selectAnimationClip(0);
    assert.equal(h.store.get('animationActiveIndex'), 0);
    assert.equal(h.store.get('animationActiveName'), 'Standard Drive');

    await toggleAnimationPlay();
    assert.equal(h.store.get('animationPlaying'), false);
    await toggleAnimationPlay();
    assert.equal(h.store.get('animationPlaying'), true);

    await seekAnimationPermille(500);
    assert.equal(h.store.get('animationCurrentTimeSec'), 2.0);
    assert.equal(h.store.get('animationProgressPct'), 500);

    await restartAnimation();
    assert.equal(h.store.get('animationCurrentTimeSec'), 0);

    await cycleAnimationSpeed();
    assert.equal(h.store.get('animationSpeed'), ANIMATION_SPEED_PRESETS[3]); // 1 -> 2

    await toggleAnimationLoop();
    assert.equal(h.store.get('animationLooping'), false);

    onAnimationTick({
      activeIndex: 0,
      activeName: 'Standard Drive',
      currentTimeSec: 3.0,
      durationSec: 4.0,
      playing: true,
      speed: 2,
      looping: false,
    });
    assert.equal(h.store.get('animationProgressPct'), 750);
    assert.equal(h.store.get('animationTimeLabel'), '00:03.00 / 00:04.00');

    // Negative activeIndex resets live state cleanly.
    onAnimationTick({activeIndex: -1});
    assert.equal(h.store.get('animationReady'), false);
    assert.equal(h.store.get('animationActiveIndex'), -1);

    resetAnimationState();
    assert.equal(h.store.get('hasAnimationsPlugin'), false);
  } finally {
    h.cleanup();
  }
});

test('Wave-2 multi-plugin Plugins container coordinates animations + variants and respects deep-link sub-tab hint', () => {
  const h = makeHarness({
    initial: {xrDevice: 'desktop', activeTab: 'edit', drawerOpen: false, isEditing: false},
  });
  try {
    sctx.pendingVariantName = 'Copper & Brass';
    syncDetectedPluginsOnSceneLoaded(
      JSON.stringify([
        {id: 'animations', count: 2, names: ['Standard Drive', 'Slow Inspect']},
        {id: 'variants', count: 2, names: ['Matte Black & Walnut', 'Copper & Brass']},
      ]),
      null,
    );
    assert.equal(h.store.get('contextualTabVisible'), true);
    assert.equal(h.store.get('contextualTabMode'), 'multi');
    assert.equal(h.store.get('contextualTabId'), PLUGIN_MULTI_TAB_ID);
    assert.equal(h.store.get('contextualTabLabel'), 'Plugins');
    assert.equal(h.store.get('activeTab'), PLUGIN_MULTI_TAB_ID);
    // Deep-link ?variant= hints the variants sub-tab in multi-plugin mode.
    assert.equal(h.store.get('activePluginSubTab'), 'variants');
    assert.equal(h.store.get('activeVariantName'), 'Copper & Brass');
    assert.equal(h.store.get('hasAnimationsPlugin'), true);
    assert.equal(h.store.get('hasVariantsPlugin'), true);

    clearDetectedPluginsOnClose();
    assert.equal(h.store.get('contextualTabVisible'), false);
    assert.equal(h.store.get('contextualTabMode'), 'none');
    assert.equal(h.store.get('activePluginSubTab'), '');
    assert.equal(h.store.get('hasAnimationsPlugin'), false);
    assert.equal(h.store.get('hasVariantsPlugin'), false);
    assert.equal(h.store.get('activeTab'), 'inspect');
  } finally {
    h.cleanup();
  }
});

test('Wave-2 CAD Gears and Espresso manifest metadata and native autoplay parity', () => {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
  const manifest = JSON.parse(
    fs.readFileSync(path.join(repoRoot, 'examples/scenes/manifest.json'), 'utf8'),
  );
  const cad = manifest.find((d) => d.id === 'cad');
  const espresso = manifest.find((d) => d.id === 'espresso');
  assert.ok(cad, 'manifest contains cad demo');
  assert.equal(cad.autoplay, true);
  assert.equal(cad.tag, 'CAD · Animated');
  assert.ok(espresso, 'manifest contains espresso demo');
  assert.equal(espresso.tag, 'PBR · Variants');

  const cadSrc = fs.readFileSync(path.join(repoRoot, 'examples/scenes/cad_gears.js'), 'utf8');
  assert.match(cadSrc, /Standard Drive/);
  assert.match(cadSrc, /Slow Inspect/);
  assert.match(cadSrc, /QuaternionKeyframeTrack/);
  assert.doesNotMatch(cadSrc, /function animate\(/);

  const espSrc = fs.readFileSync(path.join(repoRoot, 'examples/scenes/espresso.js'), 'utf8');
  assert.match(espSrc, /Matte Black & Walnut/);
  assert.match(espSrc, /Copper & Brass/);
  assert.match(espSrc, /Alabaster & Chrome/);
  assert.match(espSrc, /userData\.variants/);
});

test('Wave-2 adaptive slider throttle selects 3 tiers, coalesces in-flight async calls, and always commits', async () => {
  resetSliderDragChannels();
  try {
    assert.deepEqual(resolveSliderDragTier(0, 0), {tier: 'smooth', intervalMs: 0});
    assert.deepEqual(resolveSliderDragTier(50_000, 100), {tier: 'smooth', intervalMs: 0});
    assert.deepEqual(resolveSliderDragTier(250_000, 200), {tier: 'stepped', intervalMs: SLIDER_STEPPED_INTERVAL_MS});
    assert.deepEqual(resolveSliderDragTier(10_000, 600), {tier: 'stepped', intervalMs: SLIDER_STEPPED_INTERVAL_MS});
    assert.deepEqual(resolveSliderDragTier(900_000, 50), {tier: 'release', intervalMs: Infinity});
    assert.deepEqual(resolveSliderDragTier(10_000, 3_000), {tier: 'release', intervalMs: Infinity});

    // Stepped tier throttles intermediate inputs within 80ms, always runs onPreview, and commits immediately.
    let t = 1000;
    const now = () => t;
    const applied = [];
    const previewed = [];
    dispatchSliderInput('s1', 10, (v) => applied.push(v), {triCount: 200_000, meshCount: 100, now, onPreview: (v) => previewed.push(v)});
    t = 1030;
    dispatchSliderInput('s1', 20, (v) => applied.push(v), {triCount: 200_000, meshCount: 100, now, onPreview: (v) => previewed.push(v)});
    t = 1090;
    dispatchSliderInput('s1', 30, (v) => applied.push(v), {triCount: 200_000, meshCount: 100, now, onPreview: (v) => previewed.push(v)});
    t = 1100;
    dispatchSliderCommit('s1', 35, (v) => applied.push(v), {triCount: 200_000, meshCount: 100, now});
    assert.deepEqual(previewed, [10, 20, 30]);
    assert.deepEqual(applied, [10, 30, 35]);

    // Release tier suppresses all live inputs and only applies on commit.
    const relApplied = [];
    const relPreview = [];
    dispatchSliderInput('r1', 1, (v) => relApplied.push(v), {triCount: 1_000_000, meshCount: 10, onPreview: (v) => relPreview.push(v)});
    dispatchSliderInput('r1', 2, (v) => relApplied.push(v), {triCount: 1_000_000, meshCount: 10, onPreview: (v) => relPreview.push(v)});
    assert.deepEqual(relPreview, [1, 2]);
    assert.deepEqual(relApplied, []);
    dispatchSliderCommit('r1', 3, (v) => relApplied.push(v));
    assert.deepEqual(relApplied, [3]);

    // Async in-flight coalescing drops stale intermediate values and flushes latest commit once done,
    // and slow EMA (> 120ms) steps down to >= SLIDER_SLOW_INTERVAL_MS even on smooth scenes.
    let resolveFirst;
    const asyncSent = [];
    const asyncApply = (v) => {
      asyncSent.push(v);
      if (v === 100) return new Promise((r) => { resolveFirst = r; });
      return Promise.resolve();
    };
    t = 2000;
    dispatchSliderInput('a1', 100, asyncApply, {triCount: 10_000, meshCount: 10, now});
    dispatchSliderInput('a1', 200, asyncApply, {triCount: 10_000, meshCount: 10, now});
    dispatchSliderCommit('a1', 300, asyncApply, {triCount: 10_000, meshCount: 10, now});
    assert.deepEqual(asyncSent, [100]);
    t = 2250; // 250ms RPC latency -> triggers slow EMA guard
    resolveFirst();
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(asyncSent, [100, 300]);

    // Within SLIDER_SLOW_INTERVAL_MS of completion, next input is throttled.
    t = 2250 + SLIDER_SLOW_INTERVAL_MS - 10;
    dispatchSliderInput('a1', 400, asyncApply, {triCount: 10_000, meshCount: 10, now});
    assert.deepEqual(asyncSent, [100, 300]);

    // M1: dispatchSliderCommit returns a Promise that resolves after the queued
    // commit completes, and a late onInput cannot overwrite a queued commit.
    let resolveInFlight;
    const order = [];
    dispatchSliderInput(
      'c1',
      1,
      (v) => {
        order.push('in:' + v);
        return new Promise((r) => {
          resolveInFlight = r;
        });
      },
      {triCount: 0, meshCount: 0, now},
    );
    assert.equal(isSliderChannelBusy('c1'), true);
    let committed = false;
    const commitPromise = dispatchSliderCommit('c1', 9, (v) => {
      order.push('commit:' + v);
      committed = true;
    });
    // Late input must not clobber the queued commit.
    dispatchSliderInput('c1', 5, (v) => order.push('late:' + v), {triCount: 0, meshCount: 0, now});
    assert.equal(committed, false);
    resolveInFlight();
    await commitPromise;
    assert.equal(committed, true);
    assert.deepEqual(order, ['in:1', 'commit:9']);
    assert.equal(isSliderChannelBusy('c1'), false);

    // M1: resetSliderDragChannels resolves pending commit promises without hanging.
    let resolveStuck;
    dispatchSliderInput('c2', 1, () => new Promise((r) => { resolveStuck = r; }), {triCount: 0, meshCount: 0, now});
    const stuckCommit = dispatchSliderCommit('c2', 2, () => {
      throw new Error('should not execute after reset');
    });
    resetSliderDragChannels();
    await stuckCommit;
    resolveStuck();
  } finally {
    resetSliderDragChannels();
  }
});

test('Wave-2 audit regressions: B1 view commit, M2/M5 error+restore reset, M4 animation gen+ok, m1/m8 variants', async () => {
  // B1: non-live setViewOption('exposure') must not be reverted by a queued live input.
  let resolveExp;
  const expCalls = [];
  const h = makeHarness({
    onHost: (name, args) => {
      if (name === 'studio.host.viewport' && args.op === 'setExposureAttr') {
        expCalls.push(args.value);
        if (expCalls.length === 1) return new Promise((r) => { resolveExp = r; });
      }
      if (name === 'threeLive.animation') {
        if (args.op === 'play') return {ok: false, error: 'busy'};
        return {ok: true, ready: true, activeIndex: 0, clips: [{index: 0, name: 'A', durationSec: 2}], playing: false, currentTimeSec: 0, durationSec: 2, speed: 1, looping: true};
      }
      return {ok: true};
    },
  });
  try {
    void setViewOption('exposure', 1.1, true);
    void setViewOption('exposure', 1.4, true); // queued behind 1.1
    const commitP = setViewOption('exposure', 2.0, false); // must supersede 1.4
    resolveExp();
    await commitP;
    assert.deepEqual(expCalls, ['1.1', '2']);

    // m1: empty variants plugin descriptor is dropped by parseDetectedPlugins.
    assert.deepEqual(parseDetectedPlugins([{id: 'variants', count: 0, names: []}]), []);
    assert.equal(parseDetectedPlugins([{id: 'variants', names: ['Copper']}]).length, 1);

    // m8: selectVariant is a no-op when availableVariants is non-empty and name is unknown.
    h.store.set('availableVariants', ['Copper', 'Matte']);
    h.store.set('activeVariantName', 'Copper');
    assert.equal(selectVariant('Unknown'), 'Copper');
    assert.equal(h.store.get('activeVariantName'), 'Copper');

    // M4: animation transport ignores {ok: false} snapshots.
    h.store.set('animationReady', true);
    h.store.set('animationClips', [{index: 0, name: 'KeepMe', durationSec: 2, durationLabel: '00:02.00'}]);
    h.store.set('animationPlaying', false);
    await toggleAnimationPlay();
    assert.equal(h.store.get('animationClips')[0].name, 'KeepMe');

    // M2 + M5: onSceneError clears detected plugins and pending animation/variant names.
    syncDetectedPluginsOnSceneLoaded(JSON.stringify([{id: 'variants', names: ['Copper']}]), null);
    sctx.pendingAnimationName = 'Slow';
    sctx.pendingVariantName = 'Copper';
    await onSceneError({message: 'boom'});
    assert.equal(h.store.get('contextualTabVisible'), false);
    assert.deepEqual(h.store.get('detectedPlugins'), []);
    assert.equal(sctx.pendingAnimationName, '');
    assert.equal(sctx.pendingVariantName, '');

    // M2 + M5: syncLifecycleFromRestore clears pending animation/variant names.
    sctx.pendingAnimationName = 'Slow';
    sctx.pendingVariantName = 'Copper';
    syncLifecycleFromRestore({});
    assert.equal(sctx.pendingAnimationName, '');
    assert.equal(sctx.pendingVariantName, '');
  } finally {
    resetSliderDragChannels();
    h.cleanup();
  }
});
