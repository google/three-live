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

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {readStudioFile, readStudioJsx} from './_test_studio_source.mjs';

import {
  DEFAULT_IMAGE_MODELS,
  PHOTOREAL_GEOMETRY_LOCK,
  PHOTOREAL_TEXT_ONLY_REASON,
  appendPhotoPromptTweak,
  buildPhotorealScenePrompt,
  computeCenterCropRect,
  computePhotoStageSize,
  computeViewfinderMatte,
  computeSolarPosition,
  dedupeSceneCues,
  formatCameraLensCue,
  formatPhotoFilename,
  formatPhotorealError,
  formatSolarDateHuman,
  formatSolarLightingCue,
  formatTime12h,
  getPhotoCaptureDimensions,
  normalizePhotoOrientation,
  humanizeSceneCue,
  resolvePhotorealCapability,
} from '../src/photoreal_prompt.mjs';

test('buildPhotorealScenePrompt includes geometry lock, lens, solar cue, bookmark, and deduped materials', () => {
  const prompt = buildPhotorealScenePrompt({
    title: 'Courtyard Residence',
    subtitle: 'Modern infill',
    fovDeg: 38,
    navigation: 'orbit',
    bookmarkName: 'Front Facade',
    hasSolar: true,
    solarDate: '2026-06-21',
    timeOfDay: 10.0,
    solarLatitude: 37.8,
    solarLongitude: -122.25,
    solarTz: -7,
    visibleNames: [
      'CedarSiding_1',
      'CedarSiding_2',
      '__internal_helper',
      'Batch_01',
      'Mesh_12',
      'MatteStuccoWall',
      'StandingSeamRoof',
      'OakEntryDoor',
    ],
  });

  assert.ok(prompt.startsWith(PHOTOREAL_GEOMETRY_LOCK));
  assert.match(prompt, /Subject: Courtyard Residence \(Modern infill\)\./);
  assert.match(prompt, /Camera: orbit overview, 38° FOV \(~\d+mm architectural\), active view: "Front Facade"\./);
  assert.match(prompt, /Lighting: June 21, 10:00 AM, sun \d+° (E|SE|NE|S)\./);
  assert.match(
    prompt,
    /Visible elements & materials: cedar siding, matte stucco wall, standing seam roof, oak entry door\./,
  );
  assert.doesNotMatch(prompt, /__internal_helper|Batch_01|Mesh_12/i);
});

test('buildPhotorealScenePrompt handles walkthrough wide lens, dusk twilight, and night lighting', () => {
  const dusk = formatSolarLightingCue({
    hasSolar: true,
    solarDate: '2026-06-21',
    timeOfDay: 20.65,
    solarLatitude: 37.8,
    solarLongitude: -122.25,
    solarTz: -7,
  });
  assert.match(dusk, /June 21, 8:39 PM, dusk civil twilight with warm interior\/exterior fixtures/);

  const night = formatSolarLightingCue({
    hasSolar: true,
    solarDate: '2026-06-21',
    timeOfDay: 23.0,
    solarLatitude: 37.8,
    solarLongitude: -122.25,
    solarTz: -7,
  });
  assert.match(night, /June 21, 11:00 PM, night sky with warm illuminated interior\/exterior fixtures/);

  const nonSolar = formatSolarLightingCue({hasSolar: false, mood: 'warm golden hour'});
  assert.match(nonSolar, /warm golden hour lighting/);

  const walkCam = formatCameraLensCue({fovDeg: 74, navigation: 'walkthrough', bookmarkName: 'Living Room'});
  assert.match(walkCam, /eye-level walkthrough, 74° FOV \(~\d+mm wide interior\), active view: "Living Room"/);
});

test('dedupeSceneCues strips generic noise, collapses numeric suffixes, and enforces cap', () => {
  assert.equal(humanizeSceneCue('PlantLeaf_4'), 'plant leaf');
  assert.equal(humanizeSceneCue('Scene'), '');
  assert.equal(humanizeSceneCue('DefaultMaterial'), '');
  assert.equal(humanizeSceneCue('Batch_3'), '');

  const raw = [];
  for (let i = 0; i < 40; i++) {
    raw.push(`CustomMaterial${String.fromCharCode(65 + (i % 26))}_${i}`);
    raw.push(`CustomMaterial${String.fromCharCode(65 + (i % 26))}_${i + 100}`);
  }
  const deduped = dedupeSceneCues(raw, 20);
  assert.equal(deduped.length, 20);
  assert.equal(new Set(deduped).size, 20);
});

test('appendPhotoPromptTweak appends USER TWEAKS section only when tweak is non-empty', () => {
  assert.equal(appendPhotoPromptTweak('Base prompt', ''), 'Base prompt');
  assert.equal(appendPhotoPromptTweak('Base prompt', '   '), 'Base prompt');
  assert.equal(
    appendPhotoPromptTweak('Base prompt', 'keep front windows single-pane without vertical mullions'),
    'Base prompt\n\nUSER TWEAKS:\nkeep front windows single-pane without vertical mullions',
  );
});

test('resolvePhotorealCapability decouples Edit pane backend from Photo Image AI across ready, text-only, and offline states', () => {
  assert.equal(DEFAULT_IMAGE_MODELS.gemini, 'gemini-2.5-flash-image');
  assert.equal(DEFAULT_IMAGE_MODELS.openai, 'gpt-image-1');

  // State A: image-capable Direct Gemini & OpenAI
  const gem = resolvePhotorealCapability({
    backendMode: 'direct',
    directProvider: 'gemini',
    directApiKey: 'AIza-test-key',
  });
  assert.equal(gem.canPhotoreal, true);
  assert.equal(gem.state, 'ready');
  assert.equal(gem.provider, 'gemini');
  assert.equal(gem.backendLabel, 'Gemini · gemini-2.5-flash-image');

  const oai = resolvePhotorealCapability({
    backendMode: 'direct',
    directProvider: 'openai',
    directApiKey: 'sk-test-key',
  });
  assert.equal(oai.canPhotoreal, true);
  assert.equal(oai.state, 'ready');
  assert.equal(oai.provider, 'openai');
  assert.equal(oai.backendLabel, 'OpenAI · gpt-image-1');

  // Unkeyed / default photoProvider ('gemini' or '') must NEVER mask Direct OpenAI reuse
  const oaiWithUnkeyedGemChip = resolvePhotorealCapability({
    backendMode: 'direct',
    directProvider: 'openai',
    directApiKey: 'sk-test-key',
    photoProvider: 'gemini',
    photoApiKey: '',
  });
  assert.equal(oaiWithUnkeyedGemChip.canPhotoreal, true);
  assert.equal(oaiWithUnkeyedGemChip.state, 'ready');
  assert.equal(oaiWithUnkeyedGemChip.provider, 'openai');
  assert.equal(oaiWithUnkeyedGemChip.backendLabel, 'OpenAI · gpt-image-1');

  // Explicit dedicated Gemini key overrides Direct OpenAI when photoApiKey is populated
  const dedicatedGemOverOai = resolvePhotorealCapability({
    backendMode: 'direct',
    directProvider: 'openai',
    directApiKey: 'sk-edit-key',
    photoProvider: 'gemini',
    photoApiKey: 'AIza-photo-only',
  });
  assert.equal(dedicatedGemOverOai.canPhotoreal, true);
  assert.equal(dedicatedGemOverOai.provider, 'gemini');
  assert.equal(dedicatedGemOverOai.backendLabel, 'Gemini · gemini-2.5-flash-image');

  // State A: bridge advertising photoreal capability with display label
  const bridgeReady = resolvePhotorealCapability({
    backendMode: 'bridge',
    bridgeConnected: true,
    bridgeCapabilities: ['edit', 'photoreal'],
    bridgePhotorealLabel: 'Nano Banana',
  });
  assert.equal(bridgeReady.canPhotoreal, true);
  assert.equal(bridgeReady.state, 'ready');
  assert.equal(bridgeReady.provider, 'bridge');
  assert.equal(bridgeReady.backendLabel, 'Bridge · Nano Banana');

  // State A: Bridge active in Edit pane + dedicated Photo Image AI key stays ready WITHOUT changing backendMode
  const bridgePlusKey = resolvePhotorealCapability({
    backendMode: 'bridge',
    bridgeConnected: true,
    bridgeAgent: 'Antigravity',
    bridgeCapabilities: ['coding-agent'],
    photoProvider: 'openai',
    photoApiKey: 'sk-photo-only',
  });
  assert.equal(bridgePlusKey.canPhotoreal, true);
  assert.equal(bridgePlusKey.state, 'ready');
  assert.equal(bridgePlusKey.provider, 'openai');
  assert.equal(bridgePlusKey.backendLabel, 'OpenAI · gpt-image-1');

  // State B: text-only providers name the actual Edit backend cleanly
  const anth = resolvePhotorealCapability({
    backendMode: 'direct',
    directProvider: 'anthropic',
    directApiKey: 'sk-ant-test',
  });
  assert.equal(anth.canPhotoreal, false);
  assert.equal(anth.state, 'text-only');
  assert.match(anth.reason, /Anthropic.*text-only/);

  const custom = resolvePhotorealCapability({
    backendMode: 'direct',
    directProvider: 'openai-compatible',
    directEndpoint: 'http://127.0.0.1:11434/v1/chat/completions',
  });
  assert.equal(custom.canPhotoreal, false);
  assert.equal(custom.state, 'text-only');

  const bridgeTextOnly = resolvePhotorealCapability({
    backendMode: 'bridge',
    bridgeConnected: true,
    bridgeAgent: 'Antigravity',
    bridgeCapabilities: [],
  });
  assert.equal(bridgeTextOnly.canPhotoreal, false);
  assert.equal(bridgeTextOnly.state, 'text-only');
  assert.match(bridgeTextOnly.reason, /Edit pane uses Antigravity/);
  assert.doesNotMatch(bridgeTextOnly.reason, /gemini/i);

  // State C: offline ignores saved keys (no network calls when offline)
  const off = resolvePhotorealCapability({
    backendMode: 'offline',
    photoProvider: 'gemini',
    photoApiKey: 'AIza-ignored-offline',
  });
  assert.equal(off.canPhotoreal, false);
  assert.equal(off.state, 'offline');
  assert.equal(off.provider, '');

  const emptyKey = resolvePhotorealCapability({
    backendMode: 'direct',
    directProvider: 'gemini',
    directApiKey: '',
  });
  assert.equal(emptyKey.canPhotoreal, false);
  assert.equal(emptyKey.state, 'offline');

  const discBridge = resolvePhotorealCapability({
    backendMode: 'bridge',
    bridgeConnected: false,
    bridgeCapabilities: ['photoreal'],
  });
  assert.equal(discBridge.canPhotoreal, false);
  assert.equal(discBridge.state, 'offline');
  assert.ok(PHOTOREAL_TEXT_ONLY_REASON.length > 0);
});

test('computePhotoStageSize preserves captured aspect ratio on desktop and goes full-screen on mobile', () => {
  // Desktop 1440x900 (1.60 aspect)
  const desk = computePhotoStageSize({
    viewportWidth: 1440,
    viewportHeight: 900,
    photoWidth: 2880,
    photoHeight: 1800,
    hasAiControls: true,
  });
  assert.equal(desk.compact, false);
  assert.ok(desk.width > 800 && desk.height > 500, `expected generous desktop stage, got ${desk.width}x${desk.height}`);
  assert.ok(Math.abs(desk.width / desk.height - 1.6) < 0.02, `expected ~1.6 aspect, got ${desk.width / desk.height}`);

  // Desktop square 900x900 (1:1 aspect — must NOT stretch into wide rectangle)
  const sq = computePhotoStageSize({
    viewportWidth: 900,
    viewportHeight: 900,
    photoWidth: 1800,
    photoHeight: 1800,
    hasAiControls: true,
  });
  assert.equal(sq.compact, false);
  assert.ok(Math.abs(sq.width / sq.height - 1.0) < 0.02, `expected ~1.0 aspect, got ${sq.width / sq.height}`);

  // Portrait mobile 390x844 (0.462 aspect — full-screen compact mode, tall portrait stage)
  const mob = computePhotoStageSize({
    viewportWidth: 390,
    viewportHeight: 844,
    photoWidth: 780,
    photoHeight: 1688,
    hasTweakBar: false,
  });
  assert.equal(mob.compact, true);
  assert.ok(mob.height > mob.width * 1.8, `expected tall portrait stage on mobile, got ${mob.width}x${mob.height}`);
  assert.ok(
    Math.abs(mob.width / mob.height - 780 / 1688) < 0.02,
    `expected exact portrait aspect, got ${mob.width / mob.height}`,
  );

  // Landscape phone 844x390 pre-render (1-row footer, chromeH=124) — generous, unclipped
  const land = computePhotoStageSize({
    viewportWidth: 844,
    viewportHeight: 390,
    photoWidth: 1688,
    photoHeight: 780,
    hasTweakBar: false,
  });
  assert.equal(land.compact, true);
  assert.ok(land.height <= 390 - 124, `expected unclipped landscape height <= 266, got ${land.height}`);

  // Landscape phones 844x390 and 667x375 post-render / setup-open (chromeH=184): zero vertical clipping
  const landTweak = computePhotoStageSize({
    viewportWidth: 844,
    viewportHeight: 390,
    photoWidth: 1688,
    photoHeight: 780,
    hasTweakBar: true,
  });
  assert.equal(landTweak.compact, true);
  assert.ok(landTweak.height <= 390 - 184, `expected landscape+tweak height <= 206, got ${landTweak.height}`);
  assert.ok(
    Math.abs(landTweak.width / landTweak.height - 1688 / 780) < 0.03,
    `expected preserved landscape aspect, got ${landTweak.width}x${landTweak.height}`,
  );

  const landSeTweak = computePhotoStageSize({
    viewportWidth: 667,
    viewportHeight: 375,
    photoWidth: 1334,
    photoHeight: 750,
    hasTweakBar: true,
  });
  assert.equal(landSeTweak.compact, true);
  assert.ok(landSeTweak.height <= 375 - 184, `expected small landscape+tweak height <= 191, got ${landSeTweak.height}`);
});

test('formatTime12h, formatSolarDateHuman, computeSolarPosition, and formatPhotoFilename behave deterministically', () => {
  assert.equal(formatTime12h(0), '12:00 AM');
  assert.equal(formatTime12h(12), '12:00 PM');
  assert.equal(formatTime12h(17.5), '5:30 PM');
  assert.equal(formatSolarDateHuman('2026-06-21'), 'June 21');
  const pos = computeSolarPosition({
    latitude: 37.8,
    longitude: -122.25,
    tzOffsetHours: -7,
    dateStr: '2026-06-21',
    timeOfDay: 13.0,
  });
  assert.ok(pos.elevationDeg > 60 && pos.elevationDeg < 80);

  const fixed = new Date(2026, 5, 21, 14, 5); // June 21, 2026 14:05 local
  assert.equal(formatPhotoFilename('Espresso Machine!', '3d', fixed), 'espresso-machine_20260621_1405.png');
  assert.equal(
    formatPhotoFilename('Espresso Machine!', 'photoreal', fixed),
    'espresso-machine_20260621_1405_photoreal.png',
  );
});

test('global.css defines native-safe .studio-split-slider opacity >= 0.01 for Android/iOS while global.web.css hides Web input', () => {
  const studioRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const globalCss = fs.readFileSync(path.join(studioRoot, 'src', 'styles', 'global.css'), 'utf8');
  const webCss = fs.readFileSync(path.join(studioRoot, 'src', 'styles', 'global.web.css'), 'utf8');

  const nativeMatch = globalCss.match(/\.studio-split-slider\s*\{([^}]*)\}/);
  assert.ok(nativeMatch, 'global.css must define .studio-split-slider for Android/iOS native bundles');
  const nativeBody = nativeMatch[1];
  assert.match(nativeBody, /width:\s*100%/);
  assert.match(nativeBody, /height:\s*100%/);
  const opMatch = nativeBody.match(/opacity:\s*([0-9.]+)/);
  assert.ok(opMatch, 'global.css .studio-split-slider must specify opacity');
  const opVal = Number(opMatch[1]);
  assert.ok(
    opVal >= 0.01 && opVal <= 0.05,
    `global.css .studio-split-slider opacity (${opVal}) must be in [0.01, 0.05] to keep UIKit hitTest active`,
  );

  assert.match(webCss, /\.studio-split-slider[\s\S]*?opacity:\s*0\s*;/);
  assert.match(webCss, /\.studio-photo-split\s+img\s*\{[\s\S]*?max-width:\s*none\s*;/);
  assert.match(webCss, /\.studio-photo-split\s+img\s*\{[\s\S]*?object-fit:\s*cover\s*;/);
  assert.match(globalCss, /\.studio-photo-overlay\s*\{[\s\S]*?position:\s*fixed/);
  assert.match(globalCss, /\.studio-photo-panel\s*\{[\s\S]*?width:\s*100%/);
  const globalCssNoComments = globalCss.replace(/\/\*[\s\S]*?\*\//g, '');
  // Desktop lightbox must use nested @media (so AetherUX joins with ' and ' without
  // AE1055) rather than an overlapping max-height reset block (whose base-matching
  // resets are dropped by AetherUX Web atomic CSS emit_media).
  assert.match(globalCssNoComments, /@media\s*\(min-width:\s*640px\)\s*\{\s*@media\s*\(min-height:\s*560px\)\s*\{/);
  assert.doesNotMatch(
    globalCssNoComments,
    /@media\s*\(min-width:\s*640px\)\s*and\s*\(min-height:\s*560px\)/,
    'global.css must nest @media (min-height: 560px) inside @media (min-width: 640px) rather than using a top-level compound query',
  );
  assert.doesNotMatch(
    globalCssNoComments,
    /@media\s*\(max-height:\s*559px\)/,
    'global.css must not emit an overlapping @media (max-height: 559px) block (Web atomic CSS drops base-matching resets)',
  );
});

test('compiled dist/index.html emits joined desktop @media query without overlapping max-height reset', (t) => {
  const studioRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const distIndex = process.env.STUDIO_DIST_INDEX || path.join(studioRoot, 'dist', 'index.html');
  if (!process.env.STUDIO_DIST_INDEX && !fs.existsSync(distIndex)) {
    t.skip(`${distIndex} is not built (also verified unconditionally by apps/studio/build.sh)`);
    return;
  }
  const html = fs.readFileSync(distIndex, 'utf8');
  assert.match(
    html,
    /@media\s*\(min-width:\s*640px\)\s+and\s+\(min-height:\s*560px\)\s*\{/,
    'compiled dist/index.html must emit joined @media (min-width:640px) and (min-height:560px)',
  );
  assert.doesNotMatch(
    html,
    /@media\s*\(max-height:\s*559px\)/,
    'compiled dist/index.html must not emit @media (max-height:559px)',
  );
  assert.doesNotMatch(
    html,
    /@media\s*\(min-width:\s*640px\)\s*\{/,
    'compiled dist/index.html must not emit an unguarded @media (min-width:640px) block that activates on landscape phones',
  );
  assert.doesNotMatch(html, /\)and\s*\(/, 'compiled dist/index.html must not contain malformed ")and (" media query');
});

test('Photo Preview UX omits prompt-copy/context clutter and maintains Web, Android, and iOS parity', () => {
  const studioRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const indexSrc = readStudioJsx(studioRoot);
  const rootSrc = readStudioFile('index.tsx', studioRoot);
  const photoIdx = rootSrc.indexOf('<PhotoOverlay');
  const toastIdx = rootSrc.indexOf('id="studio_toast"');
  const modalIdx = rootSrc.indexOf('<BackendModal');
  assert.ok(photoIdx > 0, 'index.tsx must render <PhotoOverlay>');
  assert.ok(toastIdx > photoIdx, '#studio_toast must render after <PhotoOverlay> so toasts are not hidden behind Photo Preview');
  assert.ok(modalIdx > toastIdx, '<BackendModal> must render after #studio_toast and <PhotoOverlay>');
  const photoOverlaySrc = readStudioFile('components/PhotoOverlay.tsx', studioRoot);
  assert.ok(photoOverlaySrc.includes('id="studio_photo_overlay"'), 'PhotoOverlay must render #studio_photo_overlay');
  assert.ok(readStudioFile('components/BackendModal.tsx', studioRoot).includes('<Dialog open={backendModalOpen}'), 'BackendModal must render <Dialog>');
  const webSrc = fs.readFileSync(path.join(studioRoot, 'src', 'host_functions', 'web.ts'), 'utf8');
  const androidSrc = fs.readFileSync(path.join(studioRoot, 'src', 'host_functions', 'android.kt'), 'utf8');
  const iosSrc = fs.readFileSync(path.join(studioRoot, 'src', 'host_functions', 'ios.swift'), 'utf8');

  // Streamlined 1-click Photo UX: no prompt-copying, raw scene context box, or duplicate inline AI setup form
  assert.doesNotMatch(photoOverlaySrc, /Copy Scene Prompt|Copy Prompt|Scene context|Configure Image AI/);
  assert.doesNotMatch(indexSrc, /studio_photo_setup_tray|studio_photo_setup_key_input|photoSetupOpen|studio\.togglePhotoSetup|studio\.saveAndRenderPhoto/);
  assert.match(photoOverlaySrc, /Make Photoreal ✦/);
  assert.match(photoOverlaySrc, /Re-render ✦/);
  assert.match(photoOverlaySrc, /studio_photo_error_banner/);
  assert.match(photoOverlaySrc, /studio_photo_error_retry_btn/);
  assert.match(photoOverlaySrc, /studio_photo_error_settings_btn/);
  assert.match(photoOverlaySrc, /studio_photo_error_dismiss_btn/);
  assert.match(photoOverlaySrc, /studio\.dismissPhotoError/);
  assert.match(indexSrc, /Save Photoreal/);
  assert.match(indexSrc, /Save 3D/);
  assert.match(photoOverlaySrc, /studio-photo-panel/);
  assert.match(photoOverlaySrc, /studio\.openPhotoAiSettings/);
  // Split-compare <Image>s must keep objectFit inside style={{}} (not a top-level JSX prop)
  // so AetherUX lowers image_aspect_scale across Web, Android, and iOS; Web overrides the
  // base `img { max-width: 100% }` reset in global.web.css (`.studio-photo-split img`) without
  // triggering AE1067 (`maxWidth: none`) on native.
  assert.doesNotMatch(photoOverlaySrc, /<Image\b[^>]*\bobjectFit=/);
  assert.match(photoOverlaySrc, /objectFit:\s*'cover'/);
  assert.match(photoOverlaySrc, /id="studio_photo_reframe_btn"/);
  assert.match(indexSrc, /id="studio_viewfinder_matte"/);
  assert.doesNotMatch(indexSrc, /bottom:\s*vfPadY/);
  assert.match(indexSrc, /width:\s*vfPadX,\s*height:\s*vfFrameH/);
  const globalCss = fs.readFileSync(path.join(studioRoot, 'src', 'styles', 'global.css'), 'utf8');
  assert.match(globalCss, /\.studio-viewfinder-matte\s*\{[^}]*height:\s*100vh/s);
  const busyRuleIdx = globalCss.indexOf('.studio-btn-primary-busy');
  const primaryRuleIdx = globalCss.search(/\.studio-btn-primary\s*\{/);
  const vfPrimaryRuleIdx = globalCss.search(/\.studio-btn-vf-primary\s*\{/);
  assert.ok(
    primaryRuleIdx >= 0 && vfPrimaryRuleIdx >= 0 && busyRuleIdx > primaryRuleIdx && busyRuleIdx > vfPrimaryRuleIdx,
    'global.css must declare .studio-btn-primary-busy after both .studio-btn-primary and .studio-btn-vf-primary',
  );
  assert.match(indexSrc, /id="studio_viewfinder_top"/);
  assert.match(indexSrc, /id="studio_viewfinder_bar"/);
  assert.match(indexSrc, /id="studio_viewfinder_exit_btn"/);
  assert.match(indexSrc, /id="studio_photo_orientation_toggle"/);
  assert.match(indexSrc, /id="studio_photo_orient_landscape"/);
  assert.match(indexSrc, /id="studio_photo_orient_portrait"/);
  assert.match(indexSrc, /studio\.setPhotoOrientation/);
  assert.match(indexSrc, /studio\.enterPhotoMode/);
  assert.match(indexSrc, /studio\.exitPhotoMode/);
  assert.match(indexSrc, /studio\.reframePhoto/);
  assert.match(indexSrc, /studio\.shootPhoto/);

  for (const [name, src] of [
    ['web.ts', webSrc],
    ['android.kt', androidSrc],
    ['ios.swift', iosSrc],
  ]) {
    assert.match(src, /studio\.savePhotoAiSettings/, `${name} must register studio.savePhotoAiSettings`);
    assert.match(src, /studio\.selectPhotoProvider/, `${name} must register studio.selectPhotoProvider`);
    assert.match(src, /studio\.openPhotoAiSettings/, `${name} must register studio.openPhotoAiSettings`);
    assert.match(src, /studio\.setPhotoOrientation/, `${name} must register studio.setPhotoOrientation`);
    assert.match(src, /studio\.enterPhotoMode/, `${name} must register studio.enterPhotoMode`);
    assert.match(src, /studio\.exitPhotoMode/, `${name} must register studio.exitPhotoMode`);
    assert.match(src, /studio\.reframePhoto/, `${name} must register studio.reframePhoto`);
    assert.match(src, /studio\.shootPhoto/, `${name} must register studio.shootPhoto`);
    assert.match(src, /studio\.dismissPhotoError/, `${name} must register studio.dismissPhotoError`);
    assert.match(src, /formatPhotorealError/, `${name} must implement formatPhotorealError`);
    assert.match(src, /photoError/, `${name} must populate and clear photoError`);
    assert.doesNotMatch(src, /studio\.togglePhotoSetup/, `${name} must not expose removed studio.togglePhotoSetup`);
    assert.doesNotMatch(src, /studio\.saveAndRenderPhoto/, `${name} must not expose removed studio.saveAndRenderPhoto`);
    assert.doesNotMatch(src, /photoSetupOpen/, `${name} must not reference removed photoSetupOpen`);
    assert.match(src, /photoStageW/, `${name} must compute photoStageW`);
    assert.doesNotMatch(src, /studio\.copyPhotoPrompt/, `${name} must not expose removed studio.copyPhotoPrompt`);
    assert.match(src, /allowDirectEndpoint/, `${name} must gate directEndpoint behind allowDirectEndpoint`);
    assert.doesNotMatch(
      src,
      /loadPref\('photoProvider',\s*'gemini'\)|getString\("photoProvider",\s*"gemini"\)|prefString\("photoProvider",\s*"gemini"\)/,
      `${name} must default photoProvider to "" (auto-inherit), not "gemini"`,
    );
    assert.doesNotMatch(
      src,
      /max\(200(?:\.0)?,\s*floor\(vh\s*-\s*chromeH\)\)|Math\.max\(200,\s*Math\.floor\(vh\s*-\s*chromeH\)\)/,
      `${name} must not clamp compact availH to 200px (clips landscape phones)`,
    );
  }
  assert.doesNotMatch(
    webSrc,
    /write\('photo3dDataUrl',\s*nextUrl\)/,
    'web.ts must write data:image/png;base64,... (not blob: URL) to photo3dDataUrl',
  );
  assert.match(webSrc, /'data:image\/png;base64,'\s*\+\s*uploadB64/);
  assert.match(webSrc, /width:\s*targetW,\s*\n\s*height:\s*targetH/);
  assert.match(androidSrc, /cropBitmapToAspect/);
  assert.match(iosSrc, /cropPngToAspect/);
});

test('normalizePhotoOrientation, getPhotoCaptureDimensions, and computeCenterCropRect handle 4:3 and 3:4 cleanly', () => {
  assert.equal(normalizePhotoOrientation('', 1280, 800), 'landscape');
  assert.equal(normalizePhotoOrientation('', 390, 844), 'portrait');
  assert.equal(normalizePhotoOrientation('', 800, 800), 'landscape');
  assert.equal(normalizePhotoOrientation('3:4', 1280, 800), 'portrait');
  assert.equal(normalizePhotoOrientation('4:3', 390, 844), 'landscape');
  assert.deepEqual(getPhotoCaptureDimensions('landscape'), {
    orientation: 'landscape',
    width: 1920,
    height: 1440,
    label: '4:3',
  });
  assert.deepEqual(getPhotoCaptureDimensions('portrait'), {
    orientation: 'portrait',
    width: 1440,
    height: 1920,
    label: '3:4',
  });

  // Portrait phone (1080x2048) center-cropped to 3:4 and 4:3
  assert.deepEqual(computeCenterCropRect(1080, 2048, 3 / 4), {x: 0, y: 304, width: 1080, height: 1440});
  assert.deepEqual(computeCenterCropRect(1080, 2048, 4 / 3), {x: 0, y: 619, width: 1080, height: 810});
  // Landscape 16:9 (1920x1080) center-cropped to 4:3 and 3:4
  assert.deepEqual(computeCenterCropRect(1920, 1080, 4 / 3), {x: 240, y: 0, width: 1440, height: 1080});
  assert.deepEqual(computeCenterCropRect(1920, 1080, 3 / 4), {x: 555, y: 0, width: 810, height: 1080});

  // Portrait 3:4 stage fits inside desktop lightbox and mobile screens without overflow
  const deskP = computePhotoStageSize({
    viewportWidth: 1280,
    viewportHeight: 800,
    photoWidth: 1440,
    photoHeight: 1920,
  });
  assert.ok(deskP.height <= Math.floor(800 * 0.92 - 128));
  assert.ok(Math.abs(deskP.width / deskP.height - 3 / 4) < 0.02);

  const mobP = computePhotoStageSize({
    viewportWidth: 390,
    viewportHeight: 844,
    photoWidth: 1440,
    photoHeight: 1920,
    hasTweakBar: true,
  });
  assert.ok(mobP.width <= 366 && mobP.height <= 844 - 184);
  assert.ok(Math.abs(mobP.width / mobP.height - 3 / 4) < 0.02);

  // Live viewfinder 4-edge matte dimensions on desktop (pillarbox) and portrait phone (letterbox)
  assert.deepEqual(
    computeViewfinderMatte({viewportWidth: 1280, viewportHeight: 800, orientation: 'landscape'}),
    {orientation: 'landscape', frameW: 1067, frameH: 800, padX: 106, padY: 0, frameWPx: '1067px', frameHPx: '800px', padXPx: '106px', padYPx: '0px'},
  );
  assert.deepEqual(
    computeViewfinderMatte({viewportWidth: 1280, viewportHeight: 800, orientation: 'portrait'}),
    {orientation: 'portrait', frameW: 600, frameH: 800, padX: 340, padY: 0, frameWPx: '600px', frameHPx: '800px', padXPx: '340px', padYPx: '0px'},
  );
  assert.deepEqual(
    computeViewfinderMatte({viewportWidth: 390, viewportHeight: 844, orientation: 'portrait'}),
    {orientation: 'portrait', frameW: 390, frameH: 520, padX: 0, padY: 162, frameWPx: '390px', frameHPx: '520px', padXPx: '0px', padYPx: '162px'},
  );
});

test('formatPhotorealError produces concise actionable hints and strips repeated wrapper prefixes', () => {
  const cap = formatPhotorealError(
    'Photoreal command failed: Photoreal agent reported failure: HTTP 503 UNAVAILABLE: No capacity available for model example-image',
  );
  assert.match(cap, /temporarily busy/i);
  assert.match(cap, /AI Settings/);
  assert.match(cap, /503/);
  assert.doesNotMatch(cap, /Photoreal command failed:|Photoreal agent reported failure:/);

  assert.match(formatPhotorealError('HTTP 429 rate limit exceeded'), /rate limit or quota/i);
  assert.match(formatPhotorealError('HTTP 401 unauthorized: invalid API key'), /authentication failed/i);
  assert.match(formatPhotorealError('HTTP 501 not configured'), /not configured/i);
  assert.match(formatPhotorealError('Process timed out (exit code 124)'), /timed out/i);
  assert.match(formatPhotorealError('TypeError: Failed to fetch'), /Could not reach/i);
  assert.match(formatPhotorealError('unexpected decoder failure'), /^Photoreal render failed: unexpected decoder failure$/);
  assert.match(formatPhotorealError(''), /Retry or check your backend in AI Settings/);

  const long = formatPhotorealError('x'.repeat(260));
  assert.ok(long.length < 240, `Expected truncated error, got length ${long.length}`);
  assert.match(long, /…$/);
});
