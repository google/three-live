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
import test from 'node:test';

import {
  computeHideAllLayers,
  computeLayerFilter,
  computeLayerState,
  computeShowAllLayers,
  computeSoloLayer,
  computeToggleLayer,
} from '../src/lib/layers.mjs';
import {computeSolarDateState, computeSunHours, formatHour, seasonIsoDate} from '../src/lib/solar.mjs';
import {
  clearScheduledToast,
  computeBridgeCommandCopy,
  computeCreateAiSettingsState,
  computeRevertScriptState,
  computeToastDurationMs,
  copyTextWithToast,
  DEFAULT_TOAST_MS,
  MAX_TOAST_MS,
  scheduleToast,
} from '../src/lib/ui_actions.mjs';
import {
  computeClearMeasure,
  computeMeasureComplete,
  computeMeasureStart,
  computeRestoreHiddenMeshes,
  computeToggleCutaway,
} from '../src/lib/view_options.mjs';

test('layers.mjs handles toggle, solo exit, duplicates, empty lists, and filtering', () => {
  const empty = computeLayerState([], [], '', '');
  assert.equal(empty.closePopover, true);
  assert.equal(empty.visibleLayerCount, 0);
  assert.equal(empty.hiddenLayerCount, 0);

  const cleaned = computeLayerState(['A', '', 'B', null], ['B', 'B', 'Missing'], 'Missing', '  a ');
  assert.deepEqual(cleaned.layerNames, ['A', 'B']);
  assert.deepEqual(cleaned.hiddenLayerList, ['B']);
  assert.equal(cleaned.soloLayer, '');
  assert.deepEqual(cleaned.layerRows, [{name: 'A', hidden: false, solo: false}]);

  assert.equal(computeToggleLayer(['A', 'B'], [], '', '', 'Unknown'), null);
  assert.equal(computeToggleLayer(['A', 'B'], [], '', '', ''), null);

  // Clicking the soloed layer itself exits solo and hides all layers.
  const hideFromSolo = computeToggleLayer(['A', 'B', 'C'], [], 'B', '', 'B');
  assert.equal(hideFromSolo.soloLayer, '');
  assert.deepEqual(hideFromSolo.hiddenLayerList, ['A', 'B', 'C']);
  assert.equal(hideFromSolo.visibleLayerCount, 0);

  // Soloing an unknown layer keeps current solo; soloing current solo clears it.
  const keepSolo = computeSoloLayer(['A', 'B'], [], 'A', '', 'Nope');
  assert.equal(keepSolo.soloLayer, 'A');
  const clearSolo = computeSoloLayer(['A', 'B'], [], 'A', '', 'A');
  assert.equal(clearSolo.soloLayer, '');

  const allHidden = computeHideAllLayers(['A', 'B'], 'a');
  assert.equal(allHidden.hiddenLayersStr, 'A,B');
  assert.equal(allHidden.layerRows.length, 1);

  const allShown = computeShowAllLayers(['A', 'B'], 'a');
  assert.equal(allShown.hiddenLayersStr, '');
  assert.equal(allShown.visibleLayerCount, 2);

  const filtered = computeLayerFilter(['Wall', 'Window', 'Roof'], ['Roof'], '', 'w');
  assert.deepEqual(
    filtered.layerRows.map((r) => r.name),
    ['Wall', 'Window'],
  );
  assert.equal(filtered.hiddenLayerCount, 1);

  // Boa's state bridge JSON-parses raw state strings on Android/iOS, so "0"
  // and "123" arrive as JS numbers. Default CAD layer "0" must still work.
  const soloZero = computeSoloLayer(['0', 'Walls'], [], 0, 0, '');
  assert.equal(soloZero.soloLayer, '');
  assert.equal(soloZero.layerFilter, '0');
  assert.deepEqual(soloZero.layerRows, [{name: '0', hidden: false, solo: false}]);

  const soloZeroSet = computeSoloLayer(['0', 'Walls'], [], '', '', 0);
  assert.equal(soloZeroSet.soloLayer, '0');
  assert.equal(soloZeroSet.visibleLayerCount, 1);

  const soloZeroToggleOff = computeSoloLayer(['0', 'Walls'], [], 0, 0, '0');
  assert.equal(soloZeroToggleOff.soloLayer, '');
  assert.equal(soloZeroToggleOff.layerFilter, '0');

  const toggleZeroFromSolo = computeToggleLayer(['0', 'Walls', '123'], [], 0, 123, '0');
  assert.equal(toggleZeroFromSolo.soloLayer, '');
  assert.deepEqual(toggleZeroFromSolo.hiddenLayerList, ['0', 'Walls', '123']);
  assert.equal(toggleZeroFromSolo.layerFilter, '123');
  assert.deepEqual(toggleZeroFromSolo.layerRows, [{name: '123', hidden: true, solo: false}]);

  const filterZero = computeLayerFilter(['0', 'Walls', '10'], [], 0, 0);
  assert.equal(filterZero.soloLayer, '0');
  assert.equal(filterZero.layerFilter, '0');
  assert.deepEqual(
    filterZero.layerRows.map((r) => [r.name, r.hidden, r.solo]),
    [
      ['0', false, true],
      ['10', true, false],
    ],
  );
});

test('solar.mjs handles 23:59.99 rollover, zero coordinates, empty date, and solstices', () => {
  assert.equal(formatHour(0), '00:00');
  assert.equal(formatHour(23.999), '00:00');
  assert.equal(formatHour(-1), '23:00');
  assert.equal(formatHour(6.5), '06:30');

  assert.equal(computeSolarDateState('   ', 37.8, -122.25, -7), null);

  // Equator / prime meridian / UTC+0 must not fall back to default coordinates.
  const eq = computeSolarDateState('2026-03-20', 0, 0, 0);
  assert.equal(eq.solarDate, '2026-03-20');
  assert.ok(eq.sunriseHour > 5.5 && eq.sunriseHour < 6.5, `unexpected sunrise ${eq.sunriseHour}`);
  assert.ok(eq.sunsetHour > 17.5 && eq.sunsetHour < 18.5, `unexpected sunset ${eq.sunsetHour}`);

  const summer = computeSunHours(37.8, -122.25, -7, '2026-06-21');
  const winter = computeSunHours(37.8, -122.25, -8, '2026-12-21');
  assert.ok(summer.sunset - summer.sunrise > winter.sunset - winter.sunrise);

  // Month-day season shortcuts resolve in the user's current local year.
  assert.equal(seasonIsoDate('03-20', new Date(2027, 0, 2)), '2027-03-20');
  assert.equal(seasonIsoDate('12-21', new Date(2031, 6, 15)), '2031-12-21');
  assert.equal(seasonIsoDate('bad', new Date(2027, 0, 2)), '');
  assert.equal(
    computeSolarDateState('03-20', 0, 0, 0, new Date(2027, 0, 2)).solarDate,
    '2027-03-20',
  );
  assert.equal(
    computeSolarDateState('06-21', 37.8, -122.25, -7, new Date(2029, 0, 1)).solarDate,
    '2029-06-21',
  );
});

test('view_options.mjs handles cutaway, restore hidden, and tape measure transitions', () => {
  assert.equal(computeToggleCutaway('auto'), 'off');
  assert.equal(computeToggleCutaway(''), 'off');
  assert.equal(computeToggleCutaway('off'), 'auto');

  assert.equal(computeRestoreHiddenMeshes([]), null);
  assert.equal(computeRestoreHiddenMeshes(null), null);
  assert.deepEqual(computeRestoreHiddenMeshes(['A', 'B']), {
    hiddenMeshList: [],
    hiddenMeshesStr: '',
    toast: 'Restored hidden meshes',
  });

  assert.deepEqual(computeClearMeasure(0), {
    measureReadout: '',
    measureClearRevision: 1,
    toast: 'Measurements cleared',
  });
  assert.equal(computeClearMeasure(4).measureClearRevision, 5);

  assert.equal(computeMeasureStart('none', true), null);
  assert.equal(computeMeasureStart('bounds', false), null);
  assert.match(computeMeasureStart('tape', true).measureReadout, /click/);
  assert.match(computeMeasureStart('tape', false).measureReadout, /tap/);

  assert.equal(computeMeasureComplete('', '', true), null);
  assert.equal(computeMeasureComplete('', NaN, true), null);
  assert.equal(computeMeasureComplete('', 0.425, true).measureReadout, 'Last: 42.5 cm');
  assert.equal(computeMeasureComplete('', 3.1, false).measureReadout, 'Last: 3.10 m');
  assert.equal(computeMeasureComplete(' 5.0 m ', 99, false).toast, 'Measured: 5.0 m');
  assert.match(computeMeasureComplete('5.0 m', 5, true).toast, /Esc to clear/);
});

test('ui_actions.mjs handles AI settings, revert script, bridge copy, and clipboard modes', async () => {
  const promptWeb = computeCreateAiSettingsState('', 'create-prompt', true);
  assert.equal(promptWeb.backendModalOpen, true);
  assert.equal(promptWeb.backendModalTab, '');
  assert.equal(promptWeb.bridgeSetupOpen, false);
  assert.equal(promptWeb.backendModalContext, 'create-prompt');
  assert.match(promptWeb.backendModalNotice, /text-to-3D/);

  const mediaWeb = computeCreateAiSettingsState('bridge', 'create-media', true);
  assert.equal(mediaWeb.backendModalTab, 'bridge');
  assert.equal(mediaWeb.bridgeSetupOpen, true);
  assert.match(mediaWeb.backendModalNotice, /native PDFs/);

  const mediaNative = computeCreateAiSettingsState('', '', false);
  assert.equal(mediaNative.backendModalContext, 'create-media');
  assert.match(mediaNative.backendModalNotice, /up to 8 files/);

  assert.deepEqual(computeRevertScriptState('const x = 1;'), {
    scriptModalCode: 'const x = 1;',
    scriptModalError: '',
    scriptModalDiskChanged: false,
  });
  assert.equal(computeRevertScriptState(0).scriptModalCode, '0');

  assert.equal(computeBridgeCommandCopy('bridge', '', 'mcp-cmd'), null);
  assert.equal(computeBridgeCommandCopy('mcp', 'bridge-cmd', ''), null);
  assert.deepEqual(computeBridgeCommandCopy('bridge', 'run-bridge', 'run-mcp'), {
    text: 'run-bridge',
    okToast: 'Copied bridge command',
    errToast: 'Could not write to clipboard',
  });
  assert.deepEqual(computeBridgeCommandCopy('mcp', 'run-bridge', 'run-mcp'), {
    text: 'run-mcp',
    okToast: 'Copied MCP command',
    errToast: 'Could not write to clipboard',
  });

  const prevAether = globalThis.Aether;
  const prevNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  try {
    // Sync Boa clipboard return (undefined)
    let copied = '';
    const toasts = [];
    globalThis.Aether = {
      clipboard: {
        writeText(t) {
          copied = t;
        },
      },
    };
    copyTextWithToast('hello', 'OK', 'ERR', (m) => toasts.push(m));
    assert.equal(copied, 'hello');
    assert.deepEqual(toasts, ['OK']);

    // Async Web Promise resolve
    globalThis.Aether = {clipboard: {writeText: () => Promise.resolve()}};
    copyTextWithToast('async', 'OK2', 'ERR2', (m) => toasts.push(m));
    await Promise.resolve();
    assert.deepEqual(toasts, ['OK', 'OK2']);

    // Async Web Promise reject
    globalThis.Aether = {clipboard: {writeText: () => Promise.reject(new Error('denied'))}};
    copyTextWithToast('fail', 'OK3', 'ERR3', (m) => toasts.push(m));
    await Promise.resolve();
    await Promise.resolve();
    assert.deepEqual(toasts, ['OK', 'OK2', 'ERR3']);

    // Missing clipboard
    delete globalThis.Aether;
    Object.defineProperty(globalThis, 'navigator', {value: {}, configurable: true});
    copyTextWithToast('none', 'OK4', 'ERR4', (m) => toasts.push(m));
    assert.deepEqual(toasts, ['OK', 'OK2', 'ERR3', 'ERR4']);
  } finally {
    if (prevAether === undefined) delete globalThis.Aether;
    else globalThis.Aether = prevAether;
    if (prevNavigator) Object.defineProperty(globalThis, 'navigator', prevNavigator);
  }
});

test('scheduleToast auto-clears matching text without clearing a newer host toast', async () => {
  let cur = '';
  scheduleToast('First', 20, () => cur, (v) => {
    cur = v;
  });
  assert.equal(cur, 'First');
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(cur, '');

  scheduleToast('Second', 20, () => cur, (v) => {
    cur = v;
  });
  cur = 'From host';
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(cur, 'From host');
  clearScheduledToast();
});

test('computeToastDurationMs scales with word count between DEFAULT_TOAST_MS and MAX_TOAST_MS', () => {
  assert.equal(computeToastDurationMs(''), 0);
  assert.equal(computeToastDurationMs('   '), 0);
  assert.equal(computeToastDurationMs('Copied'), DEFAULT_TOAST_MS);
  assert.equal(computeToastDurationMs('One two three'), DEFAULT_TOAST_MS);
  const sentence = 'Demo scenes are local — switch to Direct API to edit, or reopen your Bridge project.';
  const sentenceMs = computeToastDurationMs(sentence);
  assert.ok(sentenceMs > DEFAULT_TOAST_MS && sentenceMs < MAX_TOAST_MS, `expected ${sentenceMs} in (3600, 10000)`);
  assert.equal(computeToastDurationMs('word '.repeat(50)), MAX_TOAST_MS);
});
