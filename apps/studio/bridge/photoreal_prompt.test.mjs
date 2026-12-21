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

import {
  DEFAULT_IMAGE_MODELS,
  PHOTOREAL_GEOMETRY_LOCK,
  PHOTOREAL_TEXT_ONLY_REASON,
  appendPhotoPromptTweak,
  buildPhotorealScenePrompt,
  computeSolarPosition,
  dedupeSceneCues,
  formatCameraLensCue,
  formatPhotoFilename,
  formatSolarDateHuman,
  formatSolarLightingCue,
  formatTime12h,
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

test('resolvePhotorealCapability distinguishes ready, text-only, and offline states cleanly', () => {
  assert.equal(DEFAULT_IMAGE_MODELS.gemini, 'gemini-2.5-flash-image');
  assert.equal(DEFAULT_IMAGE_MODELS.openai, 'gpt-image-1');

  // State A: image-capable Direct Gemini & OpenAI
  const gem = resolvePhotorealCapability({
    backendMode: 'direct',
    directProvider: 'gemini',
    directApiKey: 'AIza-test-key',
  });
  assert.deepEqual(gem, {canPhotoreal: true, state: 'ready', reason: '', provider: 'gemini'});

  const oai = resolvePhotorealCapability({
    backendMode: 'direct',
    directProvider: 'openai',
    directApiKey: 'sk-test-key',
  });
  assert.deepEqual(oai, {canPhotoreal: true, state: 'ready', reason: '', provider: 'openai'});

  // State A: bridge advertising photoreal capability
  const bridgeReady = resolvePhotorealCapability({
    backendMode: 'bridge',
    bridgeConnected: true,
    bridgeCapabilities: ['edit', 'photoreal'],
  });
  assert.deepEqual(bridgeReady, {canPhotoreal: true, state: 'ready', reason: '', provider: 'bridge'});

  // State B: text-only providers
  const anth = resolvePhotorealCapability({
    backendMode: 'direct',
    directProvider: 'anthropic',
    directApiKey: 'sk-ant-test',
  });
  assert.equal(anth.canPhotoreal, false);
  assert.equal(anth.state, 'text-only');
  assert.equal(anth.reason, PHOTOREAL_TEXT_ONLY_REASON);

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
    bridgeCapabilities: [],
  });
  assert.equal(bridgeTextOnly.canPhotoreal, false);
  assert.equal(bridgeTextOnly.state, 'text-only');

  // State C: offline / missing key / disconnected bridge
  const off = resolvePhotorealCapability({backendMode: 'offline'});
  assert.deepEqual(off, {canPhotoreal: false, state: 'offline', reason: '', provider: ''});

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
});
