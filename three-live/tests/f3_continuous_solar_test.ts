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

/**
 * F3 — Continuous Physical Solar Lighting Tests (Web Parity).
 *
 * Covers:
 *  1. C^1 continuity sweep across [-90°, +90°] in 0.25° steps (plus kelvinToLinearRgb
 *     across 1900 K / 6600 K and evaluateDaylightState directional irradiance across -4°).
 *  2. Exact 6-decimal golden parity table shared verbatim with Rust, iOS, and Android.
 *  3. solveSolarEvents seasonal drift (SF Jun 21 vs Dec 21, Sydney Dec 21), strict event
 *     ordering, < 0.01° round-trip vs computeSolarPosition, polar day/night & white nights
 *     with zero NaN in resolveSolarEventTime.
 *  4. True-solar-azimuth-aligned twilight sunsetGlow in evaluateSkyDomeColor and
 *     renderEquirectangularSkyRGBA (including at -4.5° blue-hour when below horizon).
 *  5. Symbolic event re-resolution on solar-date / solar-latitude change + live-scrub
 *     PMREM throttle (~150 ms) + trailing/explicit flushIbl + skyBuf reuse + shadow update.
 *  6. Opt-in daylight-controls floating UI pill (mock DOM: mount, compact mode, zero
 *     innerHTML, slider scrub/end, date change, event chip press, polar badge,
 *     pointer/wheel stopPropagation, bidirectional sync, clean dispose).
 *  7. Decoupled P4-lite MOZ_lightmap roles ('sky-ambient' | 'electric' | 'combined'),
 *     per-mood lightMapIntensityScale, lightingRuntimeHost modulation + lightMapMoods
 *     composition + zero-drift restore, xr-trait-schema TL202 validation, and
 *     sceneToGLB -> parseGLB round-trip.
 *  8. Bundle isolation sentinels + ThreeLiveElement observedAttributes check.
 */

import * as fs from 'fs';
import * as path from 'path';
import * as THREE from 'three';
import {
  computeEffectiveLightmapIntensity,
  computeSolarPosition,
  evaluateDaylightState,
  evaluateLampFactor,
  evaluateSkyDomeColor,
  evaluateSolarElevationLighting,
  hasExplicitLightMoodOverride,
  inferSolarLightMapMoods,
  isoDateFromDayOfYear,
  isSolarEventName,
  kelvinToLinearRgb,
  neutralizeSkyRgb,
  parseMoodPreset,
  parseSolarFromXR,
  parseTimeOfDay,
  renderEquirectangularSkyRGBA,
  resolveSolarEventTime,
  shouldMuteAuthoredDirectionalLight,
  solveSolarEvents,
  type DaylightLampsMode,
  type SolarOptions,
} from '../src/daylight';
import {
  createDaylightControls,
  formatCompassDirection,
  formatHourHHMM,
  formatSolarSeason,
  parseDaylightControlsMode,
} from '../src/daylight-controls';
import {parseLightMapRole, tryParseLightMapRole} from '../src/constants';
import {
  getLightMapMoodRecord,
  installLightmapShadows,
  resolveActiveLightMapBinding,
  setLightMapMoodRecord,
} from '../src/lightmap-shadows';
import {
  DAYLIGHT_PMREM_SCRUB_INTERVAL_MS,
  installLightingRuntime,
} from '../src/lighting-runtime';
import {getSharedRegistry} from '../src/plugin';
import {ThreeJsView} from '../src/three-js-view';
import {ThreeLiveElement} from '../src/three-live-element';
import {sceneToGLB} from '../src/three-convert';
import {parseGLB} from '../src/glb-utils';
import {validateXRTraits} from '../src/xr-trait-schema';

let passed = 0;
let failed = 0;

function assert(cond: boolean, msg: string): void {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error(`  ❌ [FAIL] ${msg}`);
  }
}

function assertClose(actual: number, expected: number, eps: number, msg: string): void {
  if (Number.isFinite(actual) && Math.abs(actual - expected) <= eps) {
    passed++;
  } else {
    failed++;
    console.error(`  ❌ [FAIL] ${msg}: expected ${expected} ± ${eps}, got ${actual}`);
  }
}

function assertVec3Close(
  actual: readonly [number, number, number],
  expected: readonly [number, number, number],
  eps: number,
  msg: string,
): void {
  const ok =
    actual.every(Number.isFinite) &&
    Math.abs(actual[0] - expected[0]) <= eps &&
    Math.abs(actual[1] - expected[1]) <= eps &&
    Math.abs(actual[2] - expected[2]) <= eps;
  if (ok) {
    passed++;
  } else {
    failed++;
    console.error(
      `  ❌ [FAIL] ${msg}: expected [${expected.join(', ')}] ± ${eps}, got [${actual.join(', ')}]`,
    );
  }
}

console.log('=== Testing F3: Continuous Physical Solar Lighting ===');

// ---------------------------------------------------------------------------
// 1. C^1 Continuity sweep across [-90°, +90°] + Kelvin & twilight transitions
// ---------------------------------------------------------------------------
{
  const step = 0.25;
  let allFinite = true;
  let maxSunJump = 0;
  let maxGlowJump = 0;
  let maxTempJump = 0;
  let maxColorJump = 0;
  let maxLampJump = 0;
  let maxSkyFJump = 0;
  let maxAmbJump = 0;
  let maxHemiJump = 0;
  let fogMatchesHorizon = true;
  let prev = evaluateSolarElevationLighting(-90);
  for (let e = -90 + step; e <= 90 + 1e-9; e += step) {
    const cur = evaluateSolarElevationLighting(e);
    const nums = [
      cur.elevationDeg,
      cur.sunColorTempK,
      cur.sunIntensity,
      cur.sunsetGlow,
      cur.ambientIntensity,
      cur.hemisphereIntensity,
      cur.skyAmbientFactor,
      cur.autoLampFactor,
      ...cur.skyZenith,
      ...cur.skyHorizon,
      ...cur.groundColor,
      ...cur.fogHorizonColor,
      ...cur.sunColor,
    ];
    if (!nums.every(Number.isFinite)) allFinite = false;
    for (let c = 0; c < 3; c++) {
      if (Math.abs(cur.fogHorizonColor[c] - cur.skyHorizon[c]) > 1e-9) fogMatchesHorizon = false;
      maxColorJump = Math.max(
        maxColorJump,
        Math.abs(cur.skyZenith[c] - prev.skyZenith[c]),
        Math.abs(cur.skyHorizon[c] - prev.skyHorizon[c]),
        Math.abs(cur.groundColor[c] - prev.groundColor[c]),
        Math.abs(cur.sunColor[c] - prev.sunColor[c]),
      );
    }
    maxSunJump = Math.max(maxSunJump, Math.abs(cur.sunIntensity - prev.sunIntensity));
    maxGlowJump = Math.max(maxGlowJump, Math.abs(cur.sunsetGlow - prev.sunsetGlow));
    maxTempJump = Math.max(maxTempJump, Math.abs(cur.sunColorTempK - prev.sunColorTempK));
    maxLampJump = Math.max(maxLampJump, Math.abs(cur.autoLampFactor - prev.autoLampFactor));
    maxSkyFJump = Math.max(maxSkyFJump, Math.abs(cur.skyAmbientFactor - prev.skyAmbientFactor));
    maxAmbJump = Math.max(maxAmbJump, Math.abs(cur.ambientIntensity - prev.ambientIntensity));
    maxHemiJump = Math.max(maxHemiJump, Math.abs(cur.hemisphereIntensity - prev.hemisphereIntensity));
    prev = cur;
  }
  assert(allFinite, '0.25° sweep across [-90°, +90°] produces all finite values');
  assert(fogMatchesHorizon, 'fogHorizonColor tracks skyHorizon continuously everywhere');
  assert(maxSunJump < 0.08, `sunIntensity has no step jump (max 0.25° delta=${maxSunJump.toFixed(4)})`);
  assert(maxGlowJump < 0.05, `sunsetGlow has no step jump (max 0.25° delta=${maxGlowJump.toFixed(4)})`);
  assert(maxTempJump < 125, `sunColorTempK has no step jump (max 0.25° delta=${maxTempJump.toFixed(2)} K)`);
  assert(maxColorJump < 0.05, `all RGB channels are smooth (max 0.25° delta=${maxColorJump.toFixed(4)})`);
  assert(maxLampJump < 0.03, `autoLampFactor is smooth (max 0.25° delta=${maxLampJump.toFixed(4)})`);
  assert(maxSkyFJump < 0.02, `skyAmbientFactor is smooth (max 0.25° delta=${maxSkyFJump.toFixed(4)})`);
  assert(maxAmbJump < 0.025 && maxHemiJump < 0.025, 'ambient & hemisphere intensities are smooth');

  // Verify C^1 derivative continuity right at every knot (left slope == right slope).
  const knots = [-18, -12, -6, -4, -2, -1.5, 0, 3, 6, 15, 35, 65];
  const h = 1e-4;
  let maxSlopeJump = 0;
  for (const k of knots) {
    const lo = evaluateSolarElevationLighting(k - h);
    const mi = evaluateSolarElevationLighting(k);
    const hi = evaluateSolarElevationLighting(k + h);
    const pairs: Array<[number, number, number, number]> = [
      [lo.sunIntensity, mi.sunIntensity, hi.sunIntensity, 2.82],
      [lo.sunsetGlow, mi.sunsetGlow, hi.sunsetGlow, 1.0],
      [lo.sunColorTempK, mi.sunColorTempK, hi.sunColorTempK, 6200],
      [lo.ambientIntensity, mi.ambientIntensity, hi.ambientIntensity, 1.0],
      [lo.skyAmbientFactor, mi.skyAmbientFactor, hi.skyAmbientFactor, 1.0],
      [lo.autoLampFactor, mi.autoLampFactor, hi.autoLampFactor, 1.0],
      [lo.skyHorizon[0], mi.skyHorizon[0], hi.skyHorizon[0], 1.0],
      [lo.skyZenith[2], mi.skyZenith[2], hi.skyZenith[2], 1.0],
    ];
    for (const [a, b, c, scale] of pairs) {
      const dL = (b - a) / (h * scale);
      const dR = (c - b) / (h * scale);
      maxSlopeJump = Math.max(maxSlopeJump, Math.abs(dR - dL));
    }
  }
  assert(maxSlopeJump < 1e-3, `C^1 derivative continuity across all knots (max jump=${maxSlopeJump.toExponential(3)})`);

  // Kelvin continuity across 1900 K and 6600 K boundaries + non-finite guard.
  let maxKJump = 0;
  let pk = kelvinToLinearRgb(1000);
  for (let k = 1025; k <= 12000; k += 25) {
    const ck = kelvinToLinearRgb(k);
    for (let c = 0; c < 3; c++) maxKJump = Math.max(maxKJump, Math.abs(ck[c] - pk[c]));
    pk = ck;
  }
  assert(maxKJump < 0.015, `kelvinToLinearRgb is continuous across 1900 K & 6600 K (max delta=${maxKJump.toFixed(4)})`);
  assertVec3Close(kelvinToLinearRgb(Number.NaN), kelvinToLinearRgb(5750), 1e-6, 'kelvinToLinearRgb(NaN) falls back safely');
  assertClose(evaluateSolarElevationLighting(Number.NaN).elevationDeg, 45, 1e-6, 'evaluateSolarElevationLighting(NaN) clamps safely');
  assertClose(evaluateSolarElevationLighting(-200).elevationDeg, -90, 1e-6, 'elevation clamps to -90');
  assertClose(evaluateSolarElevationLighting(200).elevationDeg, 90, 1e-6, 'elevation clamps to +90');

  // Monotonicity checks.
  assert(evaluateSolarElevationLighting(-1.5).sunIntensity === 0, 'sunIntensity is 0 at -1.5°');
  assert(evaluateSolarElevationLighting(0).sunIntensity > 0, 'sunIntensity rises smoothly before/at 0°');
  assert(evaluateSolarElevationLighting(10).autoLampFactor === 0, 'autoLampFactor is 0 at +10°');
  assert(evaluateSolarElevationLighting(-4).autoLampFactor === 1, 'autoLampFactor is 1 at -4°');
  assertClose(evaluateSolarElevationLighting(3).autoLampFactor, 0.5, 1e-6, 'autoLampFactor is 0.5 at midpoint +3°');
  assertClose(evaluateSolarElevationLighting(-12).skyAmbientFactor, 0.06, 1e-6, 'skyAmbientFactor floor is 0.06 at -12°');
  assertClose(evaluateSolarElevationLighting(20).skyAmbientFactor, 1.0, 1e-6, 'skyAmbientFactor ceiling is 1.0 at +20°');

  // Directional irradiance (sunIntensity * lightDirection) is continuous across sunset/twilight and stays 0 below -1.5°.
  const solarEq: SolarOptions = {latitude: 0, date: '2026-03-20'};
  const evM4 = solveSolarEvents(0, '2026-03-20');
  // Sample finely around sunset (-0.833°) through dusk (-6°).
  const hStart = evM4.sunset!;
  const hEnd = evM4.dusk!;
  let maxIrrJump = 0;
  let maxM4Jump = 0;
  let allBelowZero = true;
  let prevSt = evaluateDaylightState(hStart, 145, undefined, solarEq);
  for (let i = 1; i <= 80; i++) {
    const curSt = evaluateDaylightState(hStart + ((hEnd - hStart) * i) / 80, 145, undefined, solarEq);
    if (curSt.solarElevationDeg <= -1.5 && curSt.sunIntensity !== 0) {
      allBelowZero = false;
    }
    for (let c = 0; c < 3; c++) {
      const pIrr = prevSt.sunIntensity * prevSt.lightDirection[c];
      const cIrr = curSt.sunIntensity * curSt.lightDirection[c];
      const d = Math.abs(cIrr - pIrr);
      maxIrrJump = Math.max(maxIrrJump, d);
      if (curSt.solarElevationDeg <= -3.5 && curSt.solarElevationDeg >= -4.5) {
        maxM4Jump = Math.max(maxM4Jump, d);
      }
    }
    prevSt = curSt;
  }
  assert(
    maxIrrJump < 0.02 && maxM4Jump === 0 && allBelowZero,
    `directional irradiance continuous across twilight and identically 0 below -1.5° (max=${maxIrrJump.toFixed(5)}, @-4°=${maxM4Jump.toFixed(5)}, belowZero=${allBelowZero})`,
  );

  // evaluateLampFactor uses continuous autoLampFactor for untagged all-punctual fixtures.
  assertClose(evaluateLampFactor(3, 'all-punctual'), 0.5, 1e-5, 'evaluateLampFactor(3°, all-punctual) = 0.5');
  assertClose(evaluateLampFactor(10, 'all-punctual'), 0.0, 1e-5, 'evaluateLampFactor(10°, all-punctual) = 0.0');
  assertClose(evaluateLampFactor(-4, 'all-punctual'), 1.0, 1e-5, 'evaluateLampFactor(-4°, all-punctual) = 1.0');
}

// ---------------------------------------------------------------------------
// 2. Canonical 6-decimal golden parity table (shared w/ Rust, iOS, Android)
// ---------------------------------------------------------------------------
{
  const kelvinGoldens: Array<[number, [number, number, number]]> = [
    [1850, [1.0, 0.219944, 0.0]],
    [2800, [1.0, 0.403749, 0.115251]],
    [3600, [1.0, 0.547832, 0.28856]],
    [4800, [1.0, 0.745043, 0.570002]],
    [5750, [1.0, 0.887214, 0.789235]],
    [6200, [1.0, 0.950853, 0.890193]],
    [6600, [1.0, 0.985168, 0.989052]],
    [10000, [0.588681, 0.701615, 1.0]],
  ];
  for (const [k, exp] of kelvinGoldens) {
    assertVec3Close(kelvinToLinearRgb(k), exp, 1e-4, `kelvinToLinearRgb(${k})`);
  }

  const elevGoldens: Array<{
    e: number;
    K: number;
    sun: number;
    glow: number;
    amb: number;
    hemi: number;
    skyF: number;
    lamp: number;
    hz: [number, number, number];
  }> = [
    {e: -18, K: 1850, sun: 0, glow: 0, amb: 0.1, hemi: 0.09, skyF: 0.06, lamp: 1, hz: [0.04, 0.06, 0.12]},
    {e: -6, K: 1850, sun: 0, glow: 0.670005, amb: 0.24, hemi: 0.216, skyF: 0.146748, lamp: 1, hz: [0.34, 0.28, 0.42]},
    {e: -1.5, K: 1850, sun: 0, glow: 0.995676, amb: 0.374062, hemi: 0.336656, skyF: 0.297202, lamp: 0.915725, hz: [0.801875, 0.430937, 0.28]},
    {e: 0, K: 1850, sun: 0.18, glow: 1, amb: 0.45, hemi: 0.405, skyF: 0.357422, lamp: 0.801749, hz: [0.92, 0.49, 0.28]},
    {e: 3, K: 2800, sun: 0.78, glow: 1, amb: 0.58, hemi: 0.522, skyF: 0.485995, lamp: 0.5, hz: [0.94, 0.6, 0.36]},
    {e: 6, K: 3600, sun: 1.38, glow: 0.965706, amb: 0.7, hemi: 0.63, skyF: 0.617666, lamp: 0.198251, hz: [0.91, 0.7, 0.49]},
    {e: 15, K: 4800, sun: 2.25, glow: 0.336077, amb: 0.9, hemi: 0.81, skyF: 0.938324, lamp: 0, hz: [0.81, 0.83, 0.88]},
    {e: 45, K: 5753.703704, sun: 2.740741, glow: 0, amb: 0.992593, hemi: 0.893333, skyF: 1, lamp: 0, hz: [0.754815, 0.86, 0.962593]},
    {e: 90, K: 6200, sun: 2.82, glow: 0, amb: 1, hemi: 0.9, skyF: 1, lamp: 0, hz: [0.73, 0.86, 0.98]},
  ];
  for (const g of elevGoldens) {
    const s = evaluateSolarElevationLighting(g.e);
    assertClose(s.sunColorTempK, g.K, 1e-3, `elev=${g.e} sunColorTempK`);
    assertClose(s.sunIntensity, g.sun, 1e-4, `elev=${g.e} sunIntensity`);
    assertClose(s.sunsetGlow, g.glow, 1e-4, `elev=${g.e} sunsetGlow`);
    assertClose(s.ambientIntensity, g.amb, 1e-4, `elev=${g.e} ambientIntensity`);
    assertClose(s.hemisphereIntensity, g.hemi, 1e-4, `elev=${g.e} hemisphereIntensity`);
    assertClose(s.skyAmbientFactor, g.skyF, 1e-4, `elev=${g.e} skyAmbientFactor`);
    assertClose(s.autoLampFactor, g.lamp, 1e-4, `elev=${g.e} autoLampFactor`);
    assertVec3Close(s.skyHorizon, g.hz, 1e-4, `elev=${g.e} skyHorizon`);
  }
}

// ---------------------------------------------------------------------------
// 3. solveSolarEvents: seasonal drift, ordering, ephemeris accuracy, polar
// ---------------------------------------------------------------------------
{
  const sfJun = solveSolarEvents(37.7749, '2026-06-21', 0);
  const sfDec = solveSolarEvents(37.7749, '2026-12-21', 0);
  assert(sfJun.polarState === 'normal' && sfDec.polarState === 'normal', 'SF Jun/Dec are normal');
  assertClose(sfJun.dayLengthHours, 14.782661, 1e-4, 'SF Jun dayLength');
  assertClose(sfJun.solarNoonHours, 12.022141, 1e-4, 'SF Jun noon');
  assertClose(sfJun.sunrise!, 4.629849, 1e-4, 'SF Jun sunrise');
  assertClose(sfJun.goldenHour!, 18.761419, 1e-4, 'SF Jun goldenHour');
  assertClose(sfJun.sunset!, 19.414717, 1e-4, 'SF Jun sunset');
  assertClose(sfJun.blueHour!, 19.782453, 1e-4, 'SF Jun blueHour');
  assertClose(sfJun.dusk!, 19.937376, 1e-4, 'SF Jun dusk');
  assertClose(sfJun.night!, 21.335282, 1e-4, 'SF Jun night');

  assertClose(sfDec.dayLengthHours, 9.546755, 1e-4, 'SF Dec dayLength');
  assertClose(sfDec.sunrise!, 7.188756, 1e-4, 'SF Dec sunrise');
  assertClose(sfDec.sunset!, 16.738614, 1e-4, 'SF Dec sunset');
  assert(sfJun.sunset! - sfDec.sunset! > 2.5, `SF sunset shifts > 2.5 h between solstices (${(sfJun.sunset! - sfDec.sunset!).toFixed(3)} h)`);

  // Strict monotonic daily ordering for SF Jun 21.
  const ordered = [
    sfJun.dawn!,
    sfJun.blueHourMorning!,
    sfJun.sunrise!,
    sfJun.goldenHourMorning!,
    sfJun.morning!,
    sfJun.midday,
    sfJun.afternoon!,
    sfJun.goldenHour!,
    sfJun.sunset!,
    sfJun.blueHour!,
    sfJun.dusk!,
    sfJun.night!,
  ];
  assert(ordered.every((v, i) => i === 0 || v > ordered[i - 1]), 'SF Jun solar events are strictly increasing');

  // Exact < 0.01° round-trip against computeSolarPosition.
  const targets: Array<[string, number, number]> = [
    ['dawn', sfJun.dawn!, -6],
    ['sunrise', sfJun.sunrise!, -0.833],
    ['goldenHourMorning', sfJun.goldenHourMorning!, 6],
    ['midday', sfJun.midday, sfJun.maxElevationDeg],
    ['goldenHour', sfJun.goldenHour!, 6],
    ['sunset', sfJun.sunset!, -0.833],
    ['blueHour', sfJun.blueHour!, -4.5],
    ['dusk', sfJun.dusk!, -6],
    ['night', sfJun.night!, -18],
  ];
  for (const [label, hr, expectedElev] of targets) {
    const pos = computeSolarPosition({latitude: 37.7749, date: '2026-06-21', timeOfDay: hr});
    assertClose(pos.elevationDeg, expectedElev, 0.01, `SF Jun ${label} round-trip elev`);
  }

  // Longitude + timezone offset (SF PDT, Sydney Dec AEST southern hemisphere summer).
  const sfPdt = solveSolarEvents(37.7749, '2026-06-21', 0, -122.4194, -7);
  assertClose(sfPdt.solarNoonHours, 13.183611, 1e-4, 'SF Jun PDT solar noon');
  assertClose(sfPdt.sunset!, 20.576202, 1e-4, 'SF Jun PDT sunset');

  const sydDec = solveSolarEvents(-33.8688, '2026-12-21', 0, 151.2093, 10);
  const sydJun = solveSolarEvents(-33.8688, '2026-06-21', 0, 151.2093, 10);
  assertClose(sydDec.dayLengthHours, 14.406318, 1e-4, 'Sydney Dec summer dayLength');
  assertClose(sydDec.sunset!, 19.088804, 1e-4, 'Sydney Dec summer sunset');
  assert(sydDec.dayLengthHours > sydJun.dayLengthHours + 4, 'Southern hemisphere summer is longer in Dec than Jun');

  // Polar day (+71° N Jun 21), Polar night (+71° N Dec 21), White nights (+60° N Jun 21).
  const tromsoJun = solveSolarEvents(71, '2026-06-21', 0);
  assert(tromsoJun.polarState === 'polar-day', 'Tromsø Jun is polar-day');
  assertClose(tromsoJun.dayLengthHours, 24, 1e-6, 'Tromsø Jun dayLength = 24');
  assert(tromsoJun.sunrise === null && tromsoJun.sunset === null && tromsoJun.night === null, 'Tromsø Jun has null sunrise/sunset/night');
  assertClose(tromsoJun.goldenHour!, 22.391289, 1e-4, 'Tromsø Jun still crosses +6° golden hour');

  const tromsoDec = solveSolarEvents(71, '2026-12-21', 0);
  assert(tromsoDec.polarState === 'polar-night', 'Tromsø Dec is polar-night');
  assertClose(tromsoDec.dayLengthHours, 0, 1e-6, 'Tromsø Dec dayLength = 0');
  assert(tromsoDec.sunrise === null && tromsoDec.sunset === null && tromsoDec.goldenHour === null, 'Tromsø Dec has null sunrise/sunset/goldenHour');
  assertClose(tromsoDec.blueHour!, 12.332748, 1e-4, 'Tromsø Dec still reaches -4.5° blue hour');

  const osloJun = solveSolarEvents(60, '2026-06-21', 0);
  assert(osloJun.polarState === 'normal', 'Oslo Jun is normal (sun dips below horizon)');
  assert(osloJun.night === null, 'Oslo Jun has white nights (night === null)');

  // resolveSolarEventTime: zero NaN across all aliases and polar regimes + proper clamping.
  const allAliases = [
    'dawn', 'sunrise', 'morning', 'midday', 'noon', 'afternoon',
    'golden-hour', 'golden_hour', 'GOLDEN-HOUR-MORNING', 'golden-hour-evening',
    'sunset', 'blue-hour', 'blue_hour', 'blue-hour-morning', 'dusk', 'twilight',
    'night', 'midnight',
  ];
  const solarRegimes: Array<SolarOptions | undefined> = [
    undefined,
    {latitude: 37.7749, date: '2026-06-21'},
    {latitude: 71, date: '2026-06-21'},
    {latitude: 71, date: '2026-12-21'},
    {latitude: 60, date: '2026-06-21'},
  ];
  let allEventsFinite = true;
  for (const s of solarRegimes) {
    for (const alias of allAliases) {
      const t = resolveSolarEventTime(alias, s);
      if (t === null || !Number.isFinite(t) || t < 0 || t >= 24) allEventsFinite = false;
    }
  }
  assert(allEventsFinite, 'resolveSolarEventTime returns finite [0, 24) for all aliases & polar regimes');
  assertClose(resolveSolarEventTime('night', {latitude: 60, date: '2026-06-21'})!, osloJun.solarMidnightHours, 1e-4, 'Oslo white-night clamps to solar midnight');
  assertClose(resolveSolarEventTime('sunset', {latitude: 71, date: '2026-06-21'})!, tromsoJun.solarMidnightHours, 1e-4, 'Polar day sunset clamps to solar midnight');
  assertClose(resolveSolarEventTime('sunrise', {latitude: 71, date: '2026-12-21'})!, tromsoDec.solarNoonHours, 1e-4, 'Polar night sunrise clamps to solar noon');
  assert(isSolarEventName('  Golden_Hour ') === 'golden-hour', 'isSolarEventName normalizes whitespace/case/underscores');
  assert(isSolarEventName('not-an-event') === null, 'isSolarEventName rejects unknown strings');
  // Legacy parseTimeOfDay compatibility without solar, dynamic with solar.
  assertClose(parseTimeOfDay('sunset')!, 18.0, 1e-6, 'parseTimeOfDay("sunset") preserves legacy 18.0 without solar');
  assertClose(parseTimeOfDay('sunset', {latitude: 37.7749, date: '2026-06-21'})!, sfJun.sunset!, 1e-4, 'parseTimeOfDay("sunset", solar) resolves dynamically');

  // parseSolarFromXR retains symbolic timeOfDayEvent and resolves timeOfDay dynamically.
  const parsedSolar = parseSolarFromXR({solar: {latitude: 37.7749, date: '2026-06-21', timeOfDay: 'sunset'}});
  assert(parsedSolar !== null && parsedSolar.timeOfDayEvent === 'sunset', 'parseSolarFromXR preserves timeOfDayEvent');
  assertClose(parsedSolar!.timeOfDay!, sfJun.sunset!, 1e-4, 'parseSolarFromXR resolves sunset hour');

  // parseMoodPreset with symbolic timeOfDay re-solves across seasons in evaluateDaylightState.
  const moodPreset = parseMoodPreset({name: 'Evening', timeOfDay: 'golden-hour', lightMapIntensityScale: 0.75})!;
  assert(moodPreset.timeOfDayEvent === 'golden-hour', 'parseMoodPreset captures timeOfDayEvent');
  assertClose(moodPreset.lightMapIntensityScale!, 0.75, 1e-6, 'parseMoodPreset parses lightMapIntensityScale');
  const stJun = evaluateDaylightState(12, 145, moodPreset, {latitude: 37.7749, date: '2026-06-21'});
  const stDec = evaluateDaylightState(12, 145, moodPreset, {latitude: 37.7749, date: '2026-12-21'});
  assertClose(stJun.hour, sfJun.goldenHour!, 1e-4, 'mood symbolic timeOfDay resolves for Jun');
  assertClose(stDec.hour, sfDec.goldenHour!, 1e-4, 'mood symbolic timeOfDay resolves for Dec');
  assertClose(stJun.solarElevationDeg, 6.0, 0.01, 'Jun golden-hour elevation == +6°');
  assertClose(stDec.solarElevationDeg, 6.0, 0.01, 'Dec golden-hour elevation == +6°');
  assertClose(stJun.lightMapIntensityScale, 0.75, 1e-6, 'DaylightState carries lightMapIntensityScale');
}

// ---------------------------------------------------------------------------
// 4. Azimuth-aligned twilight sunsetGlow (including below -4° where lightDirection is horizon-clamped)
// ---------------------------------------------------------------------------
{
  const solar: SolarOptions = {latitude: 37.7749, date: '2026-06-21'};
  const blueHr = resolveSolarEventTime('blue-hour', solar)!; // -4.5°: isNight=true, sunIntensity=0, lightDir horizon-clamped
  const blueSt = evaluateDaylightState(blueHr, 145, undefined, solar);
  assert(
    blueSt.isNight &&
      blueSt.sunIntensity === 0 &&
      blueSt.lightDirection[1] === 0 &&
      blueSt.sunsetGlow > 0.75,
    `blue-hour isNight with zero sunIntensity, horizon-clamped lightDirection, and strong sunsetGlow (${blueSt.sunsetGlow.toFixed(3)})`,
  );
  // Direction toward true sun azimuth at slight elevation vs exact opposite azimuth.
  const [sx, , sz] = blueSt.sunDirection;
  const hLen = Math.hypot(sx, sz) || 1;
  const toward = evaluateSkyDomeColor(sx / hLen, 0.05, sz / hLen, blueSt);
  const away = evaluateSkyDomeColor(-sx / hLen, 0.05, -sz / hLen, blueSt);
  assert(
    toward[0] > away[0] + 0.05 && toward[0] - toward[2] > away[0] - away[2],
    `evaluateSkyDomeColor sunsetGlow aligns to true sunDirection at -4.5° (toward R=${toward[0].toFixed(3)}, away R=${away[0].toFixed(3)})`,
  );

  // Also verify renderEquirectangularSkyRGBA aligns twilight glow to solarDir (not flipped moonlight).
  const W = 64;
  const H = 32;
  const rgba = renderEquirectangularSkyRGBA({
    width: W,
    height: H,
    mode: 'gradient',
    zenithColor: blueSt.skyZenithColor,
    horizonColor: blueSt.skyHorizonColor,
    groundColor: blueSt.groundColor,
    sunColor: blueSt.sunColor,
    sunDir: blueSt.lightDirection,
    solarDir: blueSt.sunDirection,
    sunsetGlow: blueSt.sunsetGlow,
    isNight: blueSt.isNight,
    elevationDeg: blueSt.solarElevationDeg,
    clouds: 0,
  });
  const sampleDir = (dx: number, dy: number, dz: number): [number, number, number] => {
    const l = Math.hypot(dx, dy, dz) || 1;
    const nx = dx / l;
    const ny = dy / l;
    const nz = dz / l;
    // Match renderEquirectangularSkyRGBA equirect mapping: phi = u * 2PI, dx = -cos(phi)*cos(th), dz = -sin(phi)*cos(th)
    // Check both pixel nearest to max cos(dot) along horizon row.
    const row = Math.max(0, Math.min(H - 1, Math.round((0.5 - Math.asin(ny) / Math.PI) * H - 0.5)));
    let bestU = 0;
    let bestDot = -2;
    for (let x = 0; x < W; x++) {
      const phi = ((x + 0.5) / W) * Math.PI * 2;
      // Match Three.js EquirectangularReflectionMapping (u=0 -> -X or +X; check daylight.ts formula directly):
      const px = -Math.cos(phi);
      const pz = Math.sin(phi);
      // Compare with horizontal projection; fallback checked below via row max.
      const dot = px * nx + pz * nz;
      if (dot > bestDot) {
        bestDot = dot;
        bestU = x;
      }
    }
    const idx = (row * W + bestU) * 4;
    return [rgba[idx], rgba[idx + 1], rgba[idx + 2]];
  };
  // At row just above horizon, ensure clear red warmth asymmetry between sunward & anti-sunward pixels.
  const horizRow = Math.floor(H * 0.47);
  let maxWarm = -999;
  let minWarm = 999;
  for (let x = 0; x < W; x++) {
    const idx = (horizRow * W + x) * 4;
    const warm = rgba[idx] - rgba[idx + 2];
    if (warm > maxWarm) maxWarm = warm;
    if (warm < minWarm) minWarm = warm;
  }
  assert(maxWarm - minWarm > 18, `renderEquirectangularSkyRGBA has strong azimuthal twilight glow (delta R-B=${maxWarm - minWarm})`);
  // Also verify shifting solarDir by 180° flips which half is warmer.
  const rgbaFlip = renderEquirectangularSkyRGBA({
    width: W,
    height: H,
    mode: 'gradient',
    zenithColor: blueSt.skyZenithColor,
    horizonColor: blueSt.skyHorizonColor,
    groundColor: blueSt.groundColor,
    sunColor: blueSt.sunColor,
    sunDir: blueSt.lightDirection,
    solarDir: [-blueSt.sunDirection[0], blueSt.sunDirection[1], -blueSt.sunDirection[2]],
    sunsetGlow: blueSt.sunsetGlow,
    isNight: blueSt.isNight,
    elevationDeg: blueSt.solarElevationDeg,
    clouds: 0,
  });
  let maxX1 = 0;
  let maxX2 = 0;
  for (let x = 1; x < W; x++) {
    if (rgba[(horizRow * W + x) * 4] > rgba[(horizRow * W + maxX1) * 4]) maxX1 = x;
    if (rgbaFlip[(horizRow * W + x) * 4] > rgbaFlip[(horizRow * W + maxX2) * 4]) maxX2 = x;
  }
  const sep = Math.min(Math.abs(maxX1 - maxX2), W - Math.abs(maxX1 - maxX2));
  assert(sep >= W / 2 - 2, `flipping solarDir rotates equirect glow peak by ~180° (maxX1=${maxX1}, maxX2=${maxX2}, sep=${sep})`);
  void sampleDir;
}

// ---------------------------------------------------------------------------
// 5. Mock DOM helper & daylight-controls floating UI lifecycle test
// ---------------------------------------------------------------------------
class MockEl {
  tagName: string;
  className = '';
  textContent = '';
  type = '';
  min = '';
  max = '';
  step = '';
  value = '';
  title = '';
  style: Record<string, string> = {};
  attrs = new Map<string, string>();
  children: MockEl[] = [];
  parentNode: MockEl | null = null;
  listeners = new Map<string, Set<(e: unknown) => void>>();
  private _innerHtmlUsed = false;

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }
  get innerHTML(): string {
    return '';
  }
  set innerHTML(_v: string) {
    this._innerHtmlUsed = true;
    throw new Error('innerHTML MUST NOT be used in daylight-controls');
  }
  get innerHtmlUsed(): boolean {
    return this._innerHtmlUsed;
  }
  setAttribute(k: string, v: string): void {
    this.attrs.set(k, String(v));
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  hasAttribute(k: string): boolean {
    return this.attrs.has(k);
  }
  appendChild(child: MockEl): MockEl {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  removeChild(child: MockEl): void {
    const idx = this.children.indexOf(child);
    if (idx >= 0) this.children.splice(idx, 1);
    child.parentNode = null;
  }
  remove(): void {
    this.parentNode?.removeChild(this);
  }
  addEventListener(ev: string, fn: (e: unknown) => void): void {
    let set = this.listeners.get(ev);
    if (!set) {
      set = new Set();
      this.listeners.set(ev, set);
    }
    set.add(fn);
  }
  removeEventListener(ev: string, fn: (e: unknown) => void): void {
    this.listeners.get(ev)?.delete(fn);
  }
  dispatch(ev: string, payload: Record<string, unknown> = {}): void {
    for (const fn of [...(this.listeners.get(ev) ?? [])]) fn(payload);
  }
  findByAttr(k: string, v: string): MockEl | null {
    if (this.attrs.get(k) === v) return this;
    for (const c of this.children) {
      const hit = c.findByAttr(k, v);
      if (hit) return hit;
    }
    return null;
  }
  totalListenerCount(): number {
    let n = 0;
    for (const s of this.listeners.values()) n += s.size;
    for (const c of this.children) n += c.totalListenerCount();
    return n;
  }
}

{
  // Attribute parser & formatting helpers.
  assert(parseDaylightControlsMode(null) === null, 'controls null -> off');
  assert(parseDaylightControlsMode(undefined) === null, 'controls undefined -> off');
  assert(parseDaylightControlsMode(false) === null, 'controls false -> off');
  assert(parseDaylightControlsMode('false') === null, 'controls "false" -> off');
  assert(parseDaylightControlsMode('0') === null, 'controls "0" -> off');
  assert(parseDaylightControlsMode('none') === null, 'controls "none" -> off');
  assert(parseDaylightControlsMode('') === 'full', 'controls "" -> full');
  assert(parseDaylightControlsMode(true) === 'full', 'controls true -> full');
  assert(parseDaylightControlsMode('true') === 'full', 'controls "true" -> full');
  assert(parseDaylightControlsMode('compact') === 'compact', 'controls "compact" -> compact');
  assert(formatHourHHMM(6.5) === '06:30', `formatHourHHMM(6.5) == 06:30 (got ${formatHourHHMM(6.5)})`);
  assert(formatHourHHMM(19.4167) === '19:25', `formatHourHHMM(19.4167) == 19:25 (got ${formatHourHHMM(19.4167)})`);
  assert(formatCompassDirection(0) === 'N' && formatCompassDirection(180) === 'S' && formatCompassDirection(225) === 'SW', 'formatCompassDirection');
  assert(formatSolarSeason(172, 37.8) === 'Summer' && formatSolarSeason(172, -33.9) === 'Winter', 'formatSolarSeason hemisphere-aware');

  // Verify source contains zero innerHTML usage.
  const repoRootDc = fs.existsSync(path.join(process.cwd(), 'three-live/src/daylight-controls.ts'))
    ? process.cwd()
    : path.resolve(__dirname, '../..');
  const dcSource = fs.readFileSync(path.join(repoRootDc, 'three-live/src/daylight-controls.ts'), 'utf8');
  assert(!/\.innerHTML\b|outerHTML\b|insertAdjacentHTML\b/.test(dcSource), 'daylight-controls.ts never assigns innerHTML/outerHTML/insertAdjacentHTML');

  // Mount in mock DOM and exercise full interaction lifecycle.
  const prevDoc = (globalThis as Record<string, unknown>).document;
  (globalThis as Record<string, unknown>).document = {
    createElement: (tag: string) => new MockEl(tag),
  };
  try {
    const mount = new MockEl('div');
    const log: string[] = [];
    const handle = createDaylightControls(
      mount,
      {
        onScrubStart: () => log.push('start'),
        onTimeInput: (h) => log.push(`input:${h.toFixed(2)}`),
        onScrubEnd: (h) => log.push(h === null ? 'end:null' : `end:${h.toFixed(2)}`),
        onDateChange: (d) => log.push(`date:${d}`),
        onEventSelect: (k) => log.push(`event:${k}`),
      },
      'full',
    );
    assert(handle !== null && mount.children.length === 1, 'createDaylightControls mounts root pill');
    const root = handle!.root as MockEl;
    assert(root.className === 'tl-daylight-controls', 'root class is tl-daylight-controls');
    assert(root.getAttribute('role') === 'group' && !!root.getAttribute('aria-label'), 'accessible group role & label');

    // Sync normal SF Jun sunset.
    const sfSolar: SolarOptions = {latitude: 37.7749, date: '2026-06-21'};
    const sunsetH = resolveSolarEventTime('sunset', sfSolar)!;
    handle!.sync({
      mode: 'full',
      state: evaluateDaylightState(sunsetH, 145, undefined, sfSolar),
      solar: sfSolar,
      activeEvent: 'sunset',
    });
    const timeEl = root.findByAttr('data-tl-dc', 'time')!;
    const solarEl = root.findByAttr('data-tl-dc', 'solar')!;
    const polarEl = root.findByAttr('data-tl-dc', 'polar')!;
    const seasonEl = root.findByAttr('data-tl-dc', 'season')!;
    const dateGroup = root.findByAttr('data-tl-dc', 'date-group')!;
    const dateInput = root.findByAttr('data-tl-dc', 'date')!;
    const slider = root.findByAttr('data-tl-dc', 'slider')!;
    const tickRise = root.findByAttr('data-tl-dc', 'tick-sunrise')!;
    const tickSet = root.findByAttr('data-tl-dc', 'tick-sunset')!;
    const sunsetChip = root.findByAttr('data-tl-dc-event', 'sunset')!;
    const dawnChip = root.findByAttr('data-tl-dc-event', 'dawn')!;

    assert(timeEl.textContent === '19:25', `time readout formatted (${timeEl.textContent})`);
    assert(solarEl.textContent.includes('-0.8°') && solarEl.textContent.includes('NW'), `solar readout shows elev+compass (${solarEl.textContent})`);
    assert(polarEl.style.display === 'none', 'polar badge hidden for normal latitude');
    assert(seasonEl.textContent === 'Summer' && dateInput.value === '2026-06-21', 'date & season synced');
    assert(tickRise.style.display === 'block' && tickSet.style.display === 'block', 'sunrise/sunset ticks visible');
    assert(sunsetChip.getAttribute('aria-pressed') === 'true' && dawnChip.getAttribute('aria-pressed') === 'false', 'active event chip aria-pressed synced');

    // Pointer/wheel/keyboard events stop propagation so orbit controls & host shortcuts stay isolated (P1-2).
    let stopped = 0;
    for (const ev of ['pointerdown', 'pointermove', 'mousedown', 'touchstart', 'wheel', 'keydown', 'keyup']) {
      root.dispatch(ev, {stopPropagation: () => { stopped++; }});
    }
    assert(stopped === 7, `root stops propagation on all 7 orbit/key-blocking events (got ${stopped})`);

    // Slider drag -> input -> pointerup.
    slider.value = '15.50';
    slider.dispatch('input');
    slider.dispatch('pointerup');
    assert(
      log.includes('start') && log.includes('input:15.50') && log.includes('end:15.50'),
      `slider scrub emits start/input/end (${log.join(',')})`,
    );

    // Date change + chip click.
    dateInput.value = '2026-12-21';
    dateInput.dispatch('change');
    dateInput.value = 'invalid-date';
    dateInput.dispatch('change');
    dawnChip.dispatch('click');
    assert(log.includes('date:2026-12-21') && !log.includes('date:invalid-date'), 'date change validates ISO YYYY-MM-DD');
    assert(log.includes('event:dawn'), 'chip click emits onEventSelect');

    // Compact mode + Polar Day / Polar Night badges.
    const polarDaySolar: SolarOptions = {latitude: 71, date: '2026-06-21'};
    handle!.sync({
      mode: 'compact',
      state: evaluateDaylightState(0, 145, undefined, polarDaySolar),
      solar: polarDaySolar,
      activeEvent: null,
    });
    assert(dateGroup.style.display === 'none', 'compact mode hides date group');
    assert(polarEl.textContent === 'Polar Day' && polarEl.style.display === 'inline-block', 'Polar Day badge shown');
    assert(tickRise.style.display === 'none' && tickSet.style.display === 'none', 'sunrise/sunset ticks hidden on polar day');

    const polarNightSolar: SolarOptions = {latitude: 71, date: '2026-12-21'};
    handle!.sync({
      mode: 'full',
      state: evaluateDaylightState(12, 145, undefined, polarNightSolar),
      solar: polarNightSolar,
      activeEvent: null,
    });
    assert(polarEl.textContent === 'Polar Night' && polarEl.style.display === 'inline-block', 'Polar Night badge shown');

    // Clean teardown removes element & detaches every listener.
    assert(root.totalListenerCount() > 0, 'listeners attached prior to dispose');
    handle!.dispose();
    assert(mount.children.length === 0, 'dispose removes pill from mount');
    assert(root.totalListenerCount() === 0, `dispose removes all listeners (left=${root.totalListenerCount()})`);
  } finally {
    if (prevDoc === undefined) delete (globalThis as Record<string, unknown>).document;
    else (globalThis as Record<string, unknown>).document = prevDoc;
  }
}

// ---------------------------------------------------------------------------
// 6. LightingRuntimeHost: dynamic event re-resolution, PMREM scrub throttle,
//    skyBuf reuse, shadow invalidation & decoupled lightMapRole zero-drift!
// ---------------------------------------------------------------------------
{
  installLightingRuntime();
  const host = getSharedRegistry().lightingRuntimeHost!;
  assert(Boolean(host), 'lightingRuntimeHost registered');

  // Materials: sky-ambient (with lightMapMoods), electric (direct lightMap), combined (default).
  const lmTex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  const lmCozy = new THREE.DataTexture(new Uint8Array([255, 180, 120, 255]), 1, 1);
  const matSky = new THREE.MeshStandardMaterial({lightMap: lmTex, lightMapIntensity: 1.5});
  setLightMapMoodRecord(matSky, {
    base: {map: lmTex, intensity: 1.5, texCoord: 1},
    moods: {evening: {map: lmCozy, intensity: 2.0, texCoord: 1}},
    role: 'sky-ambient',
  });
  const matElec = new THREE.MeshStandardMaterial({lightMap: lmTex, lightMapIntensity: 1.2});
  matElec.userData = {xr: {lightMapRole: 'electric'}};
  const matComb = new THREE.MeshStandardMaterial({lightMap: lmTex, lightMapIntensity: 0.9});
  const meshes = [
    new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), matSky),
    new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), matElec),
    new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), matComb),
  ];

  let td: number | null = null;
  let tr: string | number | null = null;
  let sa = 145;
  let dl: DaylightLampsMode = 'auto';
  let am: unknown = null;
  let dlEnv = 1;
  let pmremBakes = 0;
  let renderRequests = 0;
  const skyCfg: Record<string, unknown> = {
    sky: 'gradient',
    solarLatitude: 37.7749,
    solarDate: '2026-06-21',
  };
  const scene = new THREE.Scene();
  const uiRoot = new MockEl('div');
  const container = new MockEl('div');
  (container as unknown as {uiRoot: MockEl}).uiRoot = uiRoot;
  const renderer = {
    shadowMap: {enabled: true, needsUpdate: false},
    toneMapping: THREE.NoToneMapping,
    toneMappingExposure: 1,
  };
  const pmremGenerator = {
    fromEquirectangular: (_tex: unknown) => {
      pmremBakes++;
      return {texture: new THREE.Texture(), dispose: () => {}};
    },
  };
  const bridge = {
    d: () => false,
    pg: () => pmremGenerator,
    ce: () => false,
    he: () => false,
    cs: () => false,
    gr: () => null,
    mo: () => meshes,
    no: () => [],
    sl: () => [],
    sf: () => [],
    oe: () => new Map(),
    td: () => td,
    setTd: (v: number | null) => { td = v; },
    tr: () => tr,
    setTr: (v: string | number | null) => { tr = v; },
    sa: () => sa,
    setSa: (v: number) => { sa = v; },
    dl: () => dl,
    setDl: (v: DaylightLampsMode) => { dl = v; },
    sc: () => skyCfg,
    am: () => am,
    setAm: (v: unknown) => { am = v; },
    es: () => dlEnv,
    setDlEnv: (v: number) => { dlEnv = v; },
    em: () => null,
    ac: () => null,
    setExp: () => {},
    setMoodExp: () => {},
    setStudioVis: () => {},
    applyEnv: () => {},
    applyExp: () => {},
    applySms: () => {},
    reapply: () => {},
  };
  const viewer: Record<string, unknown> = {
    scene,
    camera: new THREE.PerspectiveCamera(45, 1, 0.1, 100),
    renderer,
    container,
    bounds: {center: new THREE.Vector3(0, 0, 0), radius: 5},
    shadowMaps: 'auto',
    getShadowMapSize: () => 1024,
    getLightingBridge: () => bridge,
    requestRender: () => { renderRequests++; },
  };
  const T = {
    ...THREE,
    getLightMapMoodRecord,
    resolveActiveLightMapBinding,
    resolveShadowFilterConfig: () => ({radius: 2, blurSamples: 8}),
    computeDirectionalShadowNormalBias: () => 0.02,
  };

  // (a) Symbolic event re-resolution on solar-date change (Jun -> Dec shifts sunset ~2.68 h).
  host.setTimeOfDay(viewer, 'sunset', T);
  host.applyDaylight(viewer, T);
  const junTd = td!;
  assertClose(junTd, 19.414717, 1e-4, 'host resolves sunset for Jun 21');
  const firstSkyTex = (viewer.daylightSkyMat as THREE.MeshBasicMaterial | undefined)?.map as THREE.DataTexture | undefined;
  const firstSkyData = firstSkyTex?.image?.data;
  assert(pmremBakes === 1, `initial applyDaylight triggers 1 PMREM bake (got ${pmremBakes})`);

  skyCfg.solarDate = '2026-12-21';
  host.applyDaylight(viewer, T);
  const decTd = td!;
  assertClose(decTd, 16.738614, 1e-4, 'changing solarDate dynamically re-solves active sunset event');
  assert(junTd - decTd > 2.5, 'runtime sunset shifted > 2.5 h on solstice change');

  // (b) Live scrubbing throttles PMREM bakes while immediately updating sky buffer & shadows.
  // Use a deterministic clock so heavy parallel CPU load cannot falsely exceed the 150 ms window.
  assert(DAYLIGHT_PMREM_SCRUB_INTERVAL_MS === 150, 'PMREM scrub interval is 150 ms');
  const origPerfNow = performance.now.bind(performance);
  let fakeNow = origPerfNow() + 1000;
  performance.now = () => fakeNow;
  try {
    host.flushIbl!(viewer, T);
    const bakesBeforeScrub = pmremBakes;
    host.setScrubbing!(viewer, true, T);
    for (let i = 0; i < 20; i++) {
      fakeNow += 5; // 20 * 5 ms = 100 ms < 150 ms throttle interval
      renderer.shadowMap.needsUpdate = false;
      const sun = viewer.daylightSun as THREE.DirectionalLight;
      sun.shadow.needsUpdate = false;
      host.setTimeOfDay(viewer, 6 + i * 0.6, T);
      host.applyDaylight(viewer, T);
      const expectSunShadow = sun.intensity > 0;
      assert(
        renderer.shadowMap.needsUpdate === expectSunShadow && sun.shadow.needsUpdate === expectSunShadow,
        `scrub frame ${i} (${expectSunShadow ? 'daytime invalidates' : 'below-horizon skips'} sun shadow)`,
      );
    }
    assert(
      pmremBakes === bakesBeforeScrub,
      `20 rapid scrub frames within 100 ms trigger 0 extra PMREM bakes (before=${bakesBeforeScrub}, after=${pmremBakes})`,
    );
    const afterSkyData = ((viewer.daylightSkyMat as THREE.MeshBasicMaterial | undefined)?.map as THREE.DataTexture | undefined)?.image?.data;
    assert(firstSkyData !== undefined && afterSkyData === firstSkyData, 'equirectangular skyBuf Uint8Array is reused across frames');

    // Releasing scrub triggers crisp final PMREM rebake immediately.
    host.setScrubbing!(viewer, false, T);
    assert(pmremBakes === bakesBeforeScrub + 1, `setScrubbing(false) flushes final PMREM bake (got ${pmremBakes})`);
  } finally {
    performance.now = origPerfNow;
  }

  // (c) Decoupled MOZ_lightmap modulation across noon, night, lamps mode, moodScale & zero-drift restore.
  host.setTimeOfDay(viewer, 'midday', T);
  host.applyDaylight(viewer, T);
  const noonSt = evaluateDaylightState(td!, sa, undefined, {latitude: 37.7749, date: '2026-12-21'});
  assertClose(matSky.lightMapIntensity, 1.5 * noonSt.skyAmbientFactor, 1e-4, 'sky-ambient scaled at midday');
  assertClose(matElec.lightMapIntensity, 1.2 * noonSt.autoLampFactor, 1e-4, 'electric scaled to 0 at midday');
  assertClose(matComb.lightMapIntensity, 0.9, 1e-4, 'combined unchanged at midday');

  host.setTimeOfDay(viewer, 'night', T);
  host.applyDaylight(viewer, T);
  assertClose(matSky.lightMapIntensity, 1.5 * 0.06, 1e-4, 'sky-ambient drops to 0.06x at night');
  assertClose(matElec.lightMapIntensity, 1.2 * 1.0, 1e-4, 'electric rises to 1.0x at night');
  assertClose(matComb.lightMapIntensity, 0.9, 1e-4, 'combined unchanged at night');

  // Mood with lightMapMoods + lightMapIntensityScale composes with zero drift across repeated calls.
  host.setMood(viewer, {name: 'evening', timeOfDay: 'golden-hour', lightMapIntensityScale: 0.5}, T);
  matSky.lightMap = lmCozy;
  host.applyDaylight(viewer, T);
  host.applyLightMapScale!(viewer, T, 'evening');
  host.applyLightMapScale!(viewer, T, 'evening');
  const ghLighting = evaluateSolarElevationLighting(6.0);
  assertClose(matSky.lightMapIntensity, 2.0 * ghLighting.skyAmbientFactor * 0.5, 1e-3, 'lightMapMoods + sky-ambient + moodScale compose with zero drift');
  assertClose(matElec.lightMapIntensity, 1.2 * ghLighting.autoLampFactor * 0.5, 1e-3, 'electric + moodScale compose with zero drift');
  assertClose(matComb.lightMapIntensity, 0.9 * 0.5, 1e-4, 'combined respects moodScale with zero drift');

  // Deactivate daylight restores exact unscaled baseline intensities.
  matSky.lightMap = lmTex;
  host.deactivateDaylight(viewer, T);
  assertClose(matSky.lightMapIntensity, 1.5, 1e-6, 'deactivateDaylight restores sky-ambient base intensity');
  assertClose(matElec.lightMapIntensity, 1.2, 1e-6, 'deactivateDaylight restores electric base intensity');
  assertClose(matComb.lightMapIntensity, 0.9, 1e-6, 'deactivateDaylight restores combined base intensity');

  // Opt-in daylight-controls via host.syncControls (off by default, mounts on uiRoot when enabled, disposes when disabled).
  const prevDoc = (globalThis as Record<string, unknown>).document;
  (globalThis as Record<string, unknown>).document = {createElement: (tag: string) => new MockEl(tag)};
  try {
    host.syncControls!(viewer);
    assert(uiRoot.children.length === 0, 'daylight-controls is off by default');
    skyCfg.daylightControls = 'true';
    host.syncControls!(viewer);
    assert(uiRoot.children.length === 1 && uiRoot.children[0].className === 'tl-daylight-controls', 'daylight-controls mounts on uiRoot');
    skyCfg.daylightControls = 'false';
    host.syncControls!(viewer);
    assert(uiRoot.children.length === 0, 'daylight-controls="false" cleanly tears down pill');
  } finally {
    if (prevDoc === undefined) delete (globalThis as Record<string, unknown>).document;
    else (globalThis as Record<string, unknown>).document = prevDoc;
  }

  host.onDispose(viewer);
  void renderRequests;
}

// ---------------------------------------------------------------------------
// 7. LightMapRole parsing, pure formula, schema TL202, and GLB round-trip
// ---------------------------------------------------------------------------
{
  assert(tryParseLightMapRole('sky-ambient') === 'sky-ambient', 'tryParse sky-ambient');
  assert(tryParseLightMapRole('SKY_AMBIENT') === 'sky-ambient', 'tryParse SKY_AMBIENT');
  assert(tryParseLightMapRole('skyAmbient') === 'sky-ambient', 'tryParse skyAmbient');
  assert(tryParseLightMapRole('electric') === 'electric', 'tryParse electric');
  assert(tryParseLightMapRole('combined') === 'combined', 'tryParse combined');
  assert(tryParseLightMapRole('bogus') === null, 'tryParse rejects unknown role');
  assert(parseLightMapRole('bogus') === 'combined', 'parseLightMapRole defaults to combined');

  assertClose(computeEffectiveLightmapIntensity(1.2, 'sky-ambient', 0.5, 0.8, 'auto'), 0.6, 1e-6, 'lm sky-ambient auto');
  assertClose(computeEffectiveLightmapIntensity(1.2, 'sky-ambient', 0.5, 0.8, 'off', 0.75), 0.45, 1e-6, 'lm sky-ambient + moodScale');
  assertClose(computeEffectiveLightmapIntensity(1.2, 'electric', 0.5, 0.8, 'auto'), 0.96, 1e-6, 'lm electric auto');
  assertClose(computeEffectiveLightmapIntensity(1.2, 'electric', 0.5, 0.8, 'on'), 1.2, 1e-6, 'lm electric on');
  assertClose(computeEffectiveLightmapIntensity(1.2, 'electric', 0.5, 0.8, 'off'), 0.0, 1e-6, 'lm electric off');
  assertClose(computeEffectiveLightmapIntensity(1.2, 'electric', 0.5, 0.8, 'all-punctual', 1.5), 1.44, 1e-6, 'lm electric all-punctual + scale');
  assertClose(computeEffectiveLightmapIntensity(1.2, 'combined', 0.06, 1.0, 'auto'), 1.2, 1e-6, 'lm combined auto');
  assertClose(computeEffectiveLightmapIntensity(1.2, 'combined', 0.06, 1.0, 'auto', 0.5), 0.6, 1e-6, 'lm combined + scale');

  // xr-trait-schema validation: valid roles produce 0 issues; invalid role or negative scale emits TL202.
  const okDiags = validateXRTraits({
    lightMapRole: 'sky-ambient',
    moods: {dusk: {timeOfDay: 'sunset', lightMapIntensityScale: 0.8}},
  });
  assert(okDiags.filter((d) => d.code === 'TL202').length === 0, 'valid lightMapRole & lightMapIntensityScale pass schema');
  const badDiags = validateXRTraits({
    lightMapRole: 'invalid-role',
    moods: {dusk: {timeOfDay: 'sunset', lightMapIntensityScale: -1}},
  });
  const tl202 = badDiags.filter((d) => d.code === 'TL202');
  assert(tl202.length >= 2, `invalid lightMapRole & negative lightMapIntensityScale emit TL202 (got ${tl202.length})`);

  // sceneToGLB -> parseGLB round-trip for material.extras.xr.lightMapRole (both camelCase & snake_case).
  const glbScene = new THREE.Scene();
  const lm = new THREE.DataTexture(new Uint8Array([200, 220, 255, 255]), 1, 1);
  lm.needsUpdate = true;
  const g1 = new THREE.PlaneGeometry(2, 2);
  g1.setAttribute('uv1', g1.attributes.uv.clone());
  const m1 = new THREE.MeshStandardMaterial({name: 'SkyWall', lightMap: lm, lightMapIntensity: 1.4});
  m1.userData = {xr: {lightMapRole: 'sky-ambient'}};
  const m2 = new THREE.MeshStandardMaterial({name: 'LampWall', lightMap: lm, lightMapIntensity: 1.1});
  m2.userData = {xr: {light_map_role: 'electric'}};
  glbScene.add(new THREE.Mesh(g1, m1));
  glbScene.add(new THREE.Mesh(g1.clone(), m2));
  const glbBuf = sceneToGLB(glbScene as unknown as Parameters<typeof sceneToGLB>[0]);
  const parsed = parseGLB(glbBuf);
  const mats = (parsed.gltf.materials ?? []) as Array<{name?: string; extras?: {xr?: {lightMapRole?: string}}}>;
  const pSky = mats.find((m) => m.name === 'SkyWall');
  const pElec = mats.find((m) => m.name === 'LampWall');
  assert(pSky?.extras?.xr?.lightMapRole === 'sky-ambient', `GLB round-trip preserves sky-ambient (got ${pSky?.extras?.xr?.lightMapRole})`);
  assert(pElec?.extras?.xr?.lightMapRole === 'electric', `GLB round-trip normalizes light_map_role -> electric (got ${pElec?.extras?.xr?.lightMapRole})`);
}

// ---------------------------------------------------------------------------
// 8. Bundle isolation sentinels & ThreeLiveElement attribute check
// ---------------------------------------------------------------------------
{
  const repoRoot = fs.existsSync(path.join(process.cwd(), 'three-live/src/three-live-element.ts'))
    ? process.cwd()
    : path.resolve(__dirname, '../..');
  const elSrc = fs.readFileSync(path.join(repoRoot, 'three-live/src/three-live-element.ts'), 'utf8');
  assert(elSrc.includes('daylight-controls'), 'ThreeLiveElement observes daylight-controls');

  const viewerMin = path.join(repoRoot, 'dist/three-live-viewer.min.js');
  const viewerBundler = path.join(repoRoot, 'three-live/dist/three-live-viewer.bundler.mjs');
  const lightingMin = path.join(repoRoot, 'dist/three-live-lighting.min.js');
  const sentinels = [
    'solveSolarEvents',
    'evaluateSolarElevationLighting',
    'kelvinToLinearRgb',
    'tl-daylight-controls',
  ];
  if (fs.existsSync(viewerMin)) {
    const vTxt = fs.readFileSync(viewerMin, 'utf8');
    for (const tok of sentinels) {
      assert(!vTxt.includes(tok), `dist/three-live-viewer.min.js excludes ${tok}`);
    }
  }
  if (fs.existsSync(viewerBundler)) {
    const bTxt = fs.readFileSync(viewerBundler, 'utf8');
    for (const tok of sentinels) {
      assert(!bTxt.includes(tok), `three-live-viewer.bundler.mjs excludes ${tok}`);
    }
  }
  if (fs.existsSync(lightingMin)) {
    const lTxt = fs.readFileSync(lightingMin, 'utf8');
    for (const tok of sentinels) {
      assert(lTxt.includes(tok), `dist/three-live-lighting.min.js exports/includes ${tok}`);
    }
  }
}

// ---------------------------------------------------------------------------
// 9. Audit regression tests: P1-1..P1-6 & P2-1..P2-4
// ---------------------------------------------------------------------------
{
  const host = getSharedRegistry().lightingRuntimeHost!;

  // P1-2: ThreeLiveElement.handleKeyDown uses composedPath() for Shadow DOM targets.
  const repoRoot = fs.existsSync(path.join(process.cwd(), 'three-live/src/three-live-element.ts'))
    ? process.cwd()
    : path.resolve(__dirname, '../..');
  const elSrc = fs.readFileSync(path.join(repoRoot, 'three-live/src/three-live-element.ts'), 'utf8');
  assert(
    /handleKeyDown[\s\S]{0,220}composedPath/.test(elSrc),
    'P1-2: ThreeLiveElement.handleKeyDown checks composedPath()[0]',
  );

  // P1-1 + P1-4 + P1-5: Scrubber re-entrancy, tap preserves symbolic event, cancel/blur/window
  // release flushes PMREM once, onClearScene/deactivateDaylight/mid-scrub disable cleanup.
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const mockWin = new MockEl('window');
  (globalThis as Record<string, unknown>).document = {createElement: (tag: string) => new MockEl(tag)};
  (globalThis as Record<string, unknown>).window = mockWin;
  try {
    // 9a. P1-4 standalone createDaylightControls: tap does NOT dirty, cancel/blur/window release
    // fires onScrubEnd at most once, and P2-2 invalid calendar date rejected.
    const mount = new MockEl('div');
    const ends: Array<number | null> = [];
    const dates: string[] = [];
    const h = createDaylightControls(
      mount,
      {
        onScrubStart: () => {},
        onTimeInput: () => {},
        onScrubEnd: (hr) => ends.push(hr),
        onDateChange: (d) => dates.push(d),
        onEventSelect: () => {},
      },
      'full',
    )!;
    const root = h.root as MockEl;
    const slider = root.findByAttr('data-tl-dc', 'slider')!;
    const dateInput = root.findByAttr('data-tl-dc', 'date')!;
    const sfDec: SolarOptions = {latitude: 37.7749, date: '2026-12-21'};
    // sunset is 16.7386 -> quantized to 16.75; plain tap must emit onScrubEnd(null) ONCE.
    h.sync({
      mode: 'full',
      state: evaluateDaylightState(resolveSolarEventTime('sunset', sfDec)!, 145, undefined, sfDec),
      solar: sfDec,
      activeEvent: 'sunset',
    });
    assert(slider.value === '16.75', `P1-4 quantized sunset slider value (${slider.value})`);
    slider.dispatch('pointerdown');
    assert(mockWin.totalListenerCount() > 0, 'P1-4 attaches global release listeners on startScrub');
    slider.dispatch('pointerup');
    slider.dispatch('change');
    slider.dispatch('mouseup');
    slider.dispatch('blur');
    assert(
      ends.length === 1 && ends[0] === null,
      `P1-4 plain slider tap emits onScrubEnd(null) exactly once (got ${JSON.stringify(ends)})`,
    );
    assert(mockWin.totalListenerCount() === 0, 'P1-4 detaches global release listeners on endScrub');

    // Drag + pointercancel -> fires onScrubEnd(15.25) once; trailing blur/change ignored.
    ends.length = 0;
    slider.dispatch('pointerdown');
    slider.value = '15.25';
    slider.dispatch('input');
    slider.dispatch('pointercancel');
    slider.dispatch('blur');
    slider.dispatch('change');
    assert(
      ends.length === 1 && ends[0] === 15.25,
      `P1-4 pointercancel commits once (got ${JSON.stringify(ends)})`,
    );

    // Drag + window pointerup (released outside slider) -> fires once & cleans window listeners.
    ends.length = 0;
    slider.dispatch('pointerdown');
    slider.value = '10.00';
    slider.dispatch('input');
    mockWin.dispatch('pointerup');
    assert(ends.length === 1 && ends[0] === 10, `P1-4 window pointerup releases scrub (${JSON.stringify(ends)})`);
    assert(mockWin.totalListenerCount() === 0, 'P1-4 window listeners cleared after release');

    // Drag + blur -> fires once.
    ends.length = 0;
    slider.dispatch('pointerdown');
    slider.value = '11.00';
    slider.dispatch('input');
    slider.dispatch('blur');
    assert(ends.length === 1 && ends[0] === 11, `P1-4 blur ends scrub (${JSON.stringify(ends)})`);

    // P2-2: Invalid calendar date is neither emitted on change nor echoed on sync.
    dateInput.value = '2026-02-30';
    dateInput.dispatch('change');
    assert(dates.length === 0, 'P2-2 rejects invalid calendar date 2026-02-30 on change');
    h.sync({
      mode: 'full',
      state: evaluateDaylightState(12, 145, undefined, {latitude: 37.7749, date: '2026-02-30'}),
      solar: {latitude: 37.7749, date: '2026-02-30'},
      activeEvent: null,
    });
    assert(dateInput.value === '2026-06-21', `P2-2 sync normalizes invalid date to DOY ISO (${dateInput.value})`);

    // Dispose mid-scrub detaches global release listeners too.
    slider.dispatch('pointerdown');
    assert(mockWin.totalListenerCount() > 0, 'global listeners present mid-scrub');
    h.dispose();
    assert(mockWin.totalListenerCount() === 0, 'P1-4 dispose clears active global release listeners');

    // 9b. P1-1 + P1-3 + P1-4 + P1-5 integrated host test with synchronous attributeChangedCallback.
    const baseTex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    const duskTex = new THREE.DataTexture(new Uint8Array([255, 160, 100, 255]), 1, 1);
    const mat = new THREE.MeshStandardMaterial({lightMap: baseTex, lightMapIntensity: 0.5});
    setLightMapMoodRecord(mat, {
      base: {map: baseTex, intensity: 0.5, texCoord: 1},
      moods: {dusk: {map: duskTex, intensity: 2.0, texCoord: 1}},
      role: 'sky-ambient',
    });
    const mArr = [new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat)];
    let td: number | null = 12;
    let tr: string | number | null = 12;
    let sa = 145;
    let dl: DaylightLampsMode = 'auto';
    let am: unknown = null;
    let dlEnv = 1;
    let applyCount = 0;
    let renderCount = 0;
    let pmremBakes = 0;
    let disposed = false;
    const skyCfg: Record<string, unknown> = {sky: 'gradient', daylightControls: 'true'};
    const uiRoot = new MockEl('div');
    const hostEl = new MockEl('div');
    (hostEl as unknown as {uiRoot: MockEl}).uiRoot = uiRoot;
    const T = {
      ...THREE,
      getLightMapMoodRecord,
      resolveActiveLightMapBinding,
      resolveShadowFilterConfig: () => ({radius: 2, blurSamples: 8}),
      computeDirectionalShadowNormalBias: () => 0.02,
    };
    const bridge = {
      d: () => disposed,
      pg: () => ({
        fromEquirectangular: () => {
          pmremBakes++;
          return {texture: new THREE.Texture(), dispose: () => {}};
        },
      }),
      ce: () => false,
      he: () => false,
      cs: () => false,
      gr: () => null,
      mo: () => mArr,
      no: () => [],
      sl: () => [],
      sf: () => [],
      oe: () => new Map(),
      td: () => td,
      setTd: (v: number | null) => { td = v; },
      tr: () => tr,
      setTr: (v: string | number | null) => { tr = v; },
      sa: () => sa,
      setSa: (v: number) => { sa = v; },
      dl: () => dl,
      setDl: (v: DaylightLampsMode) => { dl = v; },
      sc: () => skyCfg,
      am: () => am,
      setAm: (v: unknown) => { am = v; },
      es: () => dlEnv,
      setDlEnv: (v: number) => { dlEnv = v; },
      em: () => null,
      ac: () => null,
      setExp: () => {},
      setMoodExp: () => {},
      setStudioVis: () => {},
      applyEnv: () => {},
      applyExp: () => {},
      applySms: () => {},
      reapply: () => {},
    };
    const viewer: Record<string, unknown> = {
      scene: new THREE.Scene(),
      camera: new THREE.PerspectiveCamera(45, 1, 0.1, 100),
      renderer: {shadowMap: {enabled: true, needsUpdate: false}},
      container: hostEl,
      bounds: {center: new THREE.Vector3(), radius: 5},
      shadowMaps: 'auto',
      getShadowMapSize: () => 1024,
      getLightingBridge: () => bridge,
      requestRender: () => {},
      setTimeOfDay: (v: string | number | null) => {
        if (host.isSyncingControls?.(viewer)) return;
        tr = v;
        host.setTimeOfDay(viewer, v, T);
        applyCount++;
        host.applyDaylight(viewer, T);
        const lmMood = typeof v === 'string' && !Number.isFinite(+v) ? v : null;
        mat.lightMap = lmMood === 'dusk' ? duskTex : baseTex;
        host.applyLightMapScale!(viewer, T, lmMood);
      },
      setSkyConfig: (patch: Record<string, unknown>) => {
        if (host.isSyncingControls?.(viewer)) return;
        Object.assign(skyCfg, patch);
        applyCount++;
        host.applyDaylight(viewer, T);
      },
      render: () => { renderCount++; },
    };
    // Simulate synchronous ThreeLiveElement.attributeChangedCallback on every setAttribute!
    const origSetAttr = hostEl.setAttribute.bind(hostEl);
    let sawSyncingFlag = false;
    hostEl.setAttribute = (k: string, v: string) => {
      origSetAttr(k, v);
      if (host.isSyncingControls?.(viewer)) {
        sawSyncingFlag = true;
        // Also prove direct re-entrant host.setTimeOfDay/applyDaylight are no-ops during sync!
        const prevTd = td;
        host.setTimeOfDay(viewer, 3.0, T);
        host.applyDaylight(viewer, T);
        assert(td === prevTd, 'P1-1 direct re-entrant host.setTimeOfDay is ignored during reflectAttr');
        return;
      }
      if (k === 'time-of-day') {
        (viewer.setTimeOfDay as (x: string) => void)(v);
        (viewer.render as () => void)();
      } else if (k === 'solar-date' || k === 'solar-latitude') {
        (viewer.setSkyConfig as (p: Record<string, unknown>) => void)({
          [k.replace(/-./g, (m) => m[1]!.toUpperCase())]: v,
        });
        (viewer.render as () => void)();
      }
    };

    host.applyDaylight(viewer, T);
    const pill = uiRoot.children[0]!;
    const pSlider = pill.findByAttr('data-tl-dc', 'slider')!;
    const pDate = pill.findByAttr('data-tl-dc', 'date')!;
    const pSunset = pill.findByAttr('data-tl-dc-event', 'sunset')!;

    // 1 slider input -> strictly 1 applyDaylight, 0 re-entrant renders.
    applyCount = 0; renderCount = 0; sawSyncingFlag = false;
    pSlider.value = '14.50';
    pSlider.dispatch('input');
    assert(applyCount === 1 && renderCount === 0 && sawSyncingFlag, `P1-1 slider input runs applyDaylight once (apply=${applyCount}, render=${renderCount})`);
    pSlider.dispatch('pointerup');

    // 1 first date change (reflects BOTH solar-date and solar-latitude) -> strictly 1 applyDaylight!
    applyCount = 0; renderCount = 0;
    pDate.value = '2026-12-21';
    pDate.dispatch('change');
    assert(applyCount === 1 && renderCount === 0, `P1-1 first date change runs applyDaylight once (apply=${applyCount}, render=${renderCount})`);

    // 1 event chip click -> strictly 1 applyDaylight!
    applyCount = 0; renderCount = 0;
    pSunset.dispatch('click');
    assert(applyCount === 1 && renderCount === 0, `P1-1 event chip click runs applyDaylight once (apply=${applyCount}, render=${renderCount})`);
    assertClose(td!, 16.738614, 1e-4, 'P1-4 sunset resolved for Dec 21');

    // P1-4 integrated: plain tap on slider does NOT clobber symbolic 'sunset' event!
    pSlider.dispatch('pointerdown');
    pSlider.dispatch('pointerup');
    pSlider.dispatch('change');
    (viewer.setSkyConfig as (p: Record<string, unknown>) => void)({solarDate: '2026-06-21'});
    assertClose(td!, 19.414717, 1e-4, 'P1-4 tapping slider preserves symbolic sunset across date change');

    // P1-5: mid-scrub disable flushes pending PMREM bake immediately!
    const origPerfNow2 = performance.now.bind(performance);
    let fakeNow2 = origPerfNow2() + 5000;
    performance.now = () => fakeNow2;
    try {
      host.flushIbl!(viewer, T);
      const bBeforeDisable = pmremBakes;
      pSlider.dispatch('pointerdown');
      pSlider.value = '9.00';
      fakeNow2 += 10;
      pSlider.dispatch('input');
      assert(pmremBakes === bBeforeDisable, 'P1-5 PMREM pending during active scrub');
      skyCfg.daylightControls = 'false';
      host.syncControls!(viewer);
      assert(pmremBakes === bBeforeDisable + 1, `P1-5 disabling controls mid-scrub flushes PMREM (got ${pmremBakes - bBeforeDisable})`);

      // P1-5: onClearScene cancels pending PMREM timer & resets scrubbing; deactivateDaylight resets scrubbing.
      const prevSet = globalThis.setTimeout;
      const prevClear = globalThis.clearTimeout;
      const activeIds = new Set<number>();
      let nextId = 90001;
      let clearedIds = 0;
      (globalThis as unknown as {setTimeout: typeof setTimeout}).setTimeout = ((_fn: () => void, _ms?: number) => {
        const id = nextId++;
        activeIds.add(id);
        return id as unknown as ReturnType<typeof setTimeout>;
      }) as typeof setTimeout;
      (globalThis as unknown as {clearTimeout: typeof clearTimeout}).clearTimeout = ((id: ReturnType<typeof setTimeout>) => {
        if (activeIds.delete(id as unknown as number)) clearedIds++;
        else prevClear(id);
      }) as typeof clearTimeout;
      try {
        host.setScrubbing!(viewer, true, T);
        fakeNow2 += 10; // strictly < 150 ms so a trailing PMREM timer is scheduled
        host.setTimeOfDay(viewer, 11.0, T);
        host.applyDaylight(viewer, T);
        assert(activeIds.size === 1, `P1-5 pending pmremTimer scheduled before clear (count=${activeIds.size})`);
        const bBeforeClear = pmremBakes;
        host.onClearScene(viewer);
        assert(clearedIds === 1 && activeIds.size === 0, `P1-5 onClearScene cancels pending pmremTimer (cleared=${clearedIds}, left=${activeIds.size})`);
        // Also confirm setScrubbing(false) after onClearScene has no stale pending bake.
        host.setScrubbing!(viewer, false, T);
        assert(pmremBakes === bBeforeClear, 'P1-5 onClearScene clears pmremPending');
      } finally {
        globalThis.setTimeout = prevSet;
        globalThis.clearTimeout = prevClear;
      }
    } finally {
      performance.now = origPerfNow2;
    }

    // P1-3: Active mood 'dusk' (intensity=2.0) then setTimeOfDay(12) -> base texture gets 0.5, NOT 2.0!
    host.setMood(viewer, 'dusk', T);
    mat.lightMap = duskTex;
    host.applyDaylight(viewer, T);
    host.applyLightMapScale!(viewer, T, 'dusk');
    const duskSkyF = evaluateDaylightState(td!, sa, undefined, {latitude: 37.7749, date: '2026-06-21'}).skyAmbientFactor;
    assertClose(mat.lightMapIntensity, 2.0 * duskSkyF, 1e-3, 'P1-3 dusk texture uses mood intensity 2.0');

    (viewer.setTimeOfDay as (x: number) => void)(12);
    assert(mat.lightMap === baseTex, 'P1-3 setTimeOfDay(12) swaps back to baseTex');
    assertClose(mat.lightMapIntensity, 0.5, 1e-4, 'P1-3 baseTex uses base intensity 0.5 (not dusk 2.0)');

    // Also test cross-check when applyLightMapScale is invoked with stale mood while mat.lightMap === baseTex.
    host.applyLightMapScale!(viewer, T, 'dusk');
    assertClose(mat.lightMapIntensity, 0.5, 1e-4, 'P1-3 map mismatch cross-check keeps base intensity 0.5');

    // P1-5: deactivateDaylight clears scrubbing; post-dispose syncControls never bakes.
    host.setScrubbing!(viewer, true, T);
    host.deactivateDaylight(viewer, T);
    disposed = true;
    const bAfterDisp = pmremBakes;
    host.syncControls!(viewer);
    assert(pmremBakes === bAfterDisp, 'P1-5 syncControls never bakes after dispose');

    host.onDispose(viewer);
  } finally {
    if (prevDoc === undefined) delete (globalThis as Record<string, unknown>).document;
    else (globalThis as Record<string, unknown>).document = prevDoc;
    if (prevWin === undefined) delete (globalThis as Record<string, unknown>).window;
    else (globalThis as Record<string, unknown>).window = prevWin;
  }

  // P1-6a: Equinox grazing-tangent phantom crossings return null & full high-lat sweep < 0.05°.
  assert(solveSolarEvents(72.4, '2026-03-20').night === null, 'P1-6a (72.4, 2026-03-20) night is null (no phantom)');
  assert(solveSolarEvents(62.4, '2026-04-15').night === null, 'P1-6a (62.4, 2026-04-15) night is null (no phantom)');
  assert(solveSolarEvents(84.4, '2026-03-20').dusk === null, 'P1-6a (84.4, 2026-03-20) dusk is null (no phantom)');
  assert(solveSolarEvents(89.6, '2026-03-20').sunset === null, 'P1-6a (89.6, 2026-03-20) sunset is null (no phantom)');
  let maxHiLatErr = 0;
  for (const date of ['2026-03-20', '2026-04-15', '2026-06-21', '2026-12-21']) {
    const lats = [62.4, 72.4, 84.4, 89.4, 89.6, 89.9];
    for (let l = 60; l <= 89.5; l += 0.5) lats.push(l);
    for (const lat of lats) {
      const ev = solveSolarEvents(lat, date);
      const pairs: Array<[number | null, number]> = [
        [ev.dawn, -6], [ev.blueHourMorning, -4.5], [ev.sunrise, -0.833],
        [ev.goldenHourMorning, 6], [ev.morning, 15], [ev.afternoon, 25],
        [ev.goldenHour, 6], [ev.sunset, -0.833], [ev.blueHour, -4.5],
        [ev.dusk, -6], [ev.night, -18],
      ];
      for (const [hr, tgt] of pairs) {
        if (hr === null) continue;
        const pos = computeSolarPosition({latitude: lat, date, timeOfDay: hr});
        maxHiLatErr = Math.max(maxHiLatErr, Math.abs(pos.elevationDeg - tgt));
      }
    }
  }
  assert(maxHiLatErr < 0.01, `P1-6a high-lat [60, 89.9] max crossing error < 0.01° (got ${maxHiLatErr.toFixed(6)}°)`);

  // P2-1 & P2-2: Multi-hyphen collapsing & isoDateFromDayOfYear year clamping.
  assert(tryParseLightMapRole('sky--ambient') === 'sky-ambient', 'P2-1 tryParseLightMapRole collapses repeated hyphens');
  assert(tryParseLightMapRole('  --sky_-ambient-- ') === 'sky-ambient', 'P2-1 trims outer & collapses mixed separators');
  assert(isSolarEventName('golden---hour') === 'golden-hour', 'P2-1 isSolarEventName collapses repeated hyphens');
  assert(isoDateFromDayOfYear(1, 0) === '0001-01-01', 'P2-2 isoDateFromDayOfYear clamps year >= 1');
  assert(isoDateFromDayOfYear(1, 12345) === '9999-01-01', 'P2-2 isoDateFromDayOfYear clamps year <= 9999');
  assert(validateXRTraits({lightMapRole: 'sky--ambient'}).filter((d) => d.code === 'TL202').length === 0, 'P2-1 schema accepts collapsed hyphen');
}

// ---------------------------------------------------------------------------
// 10. F3b Daylight & WebGPU Polish Regressions
// ---------------------------------------------------------------------------
{
  installLightingRuntime();
  const host = getSharedRegistry().lightingRuntimeHost!;

  // 10a. Auto-mute authored fallback DirectionalLight suns (preserving evaluateLampFactor & explicit overrides)
  assert(
    evaluateLampFactor(45, 'auto', {role: 'sun', autoOnBelowDeg: 8, fullOnBelowDeg: -4, emissivePeak: 0, on: true, targetMesh: null}) === 1,
    'F3b-1 evaluateLampFactor(role="sun") still returns 1',
  );
  const sunOvPreset = parseMoodPreset({
    name: 'dramatic',
    timeOfDay: 15,
    roleOverrides: {sun: {intensity: 1.5}},
  })!;
  const noOvPreset = parseMoodPreset({name: 'plain', timeOfDay: 15})!;
  assert(
    shouldMuteAuthoredDirectionalLight(true, null, null, null, null) === true &&
      shouldMuteAuthoredDirectionalLight(true, 'sun', null, 'plain', noOvPreset) === true &&
      shouldMuteAuthoredDirectionalLight(true, 'Sun', null, 'plain', noOvPreset) === true &&
      shouldMuteAuthoredDirectionalLight(true, 'sun', null, 'dramatic', sunOvPreset) === false &&
      shouldMuteAuthoredDirectionalLight(true, null, {plain: {intensity: 2.2}}, 'plain', noOvPreset) === false &&
      shouldMuteAuthoredDirectionalLight(true, 'interior-lamp', null, 'plain', noOvPreset) === false &&
      shouldMuteAuthoredDirectionalLight(true, 'rim-light', null, 'plain', noOvPreset) === false &&
      shouldMuteAuthoredDirectionalLight(false, 'sun', null, 'plain', noOvPreset) === false &&
      hasExplicitLightMoodOverride('sun', null, 'dramatic', sunOvPreset) === true &&
      hasExplicitLightMoodOverride(null, {plain: {intensity: 2.2}}, 'plain', noOvPreset) === true &&
      hasExplicitLightMoodOverride('sun', null, 'plain', noOvPreset) === false,
    'F3b-1 shouldMuteAuthoredDirectionalLight & hasExplicitLightMoodOverride match canonical contract',
  );

  const untaggedDir = new THREE.DirectionalLight(0xfff4e0, 2.5);
  untaggedDir.castShadow = true;
  const sunRoleDir = new THREE.DirectionalLight(0xffffff, 3.0);
  sunRoleDir.castShadow = true;
  sunRoleDir.userData.xr = {role: 'sun'};
  const perLightOvDir = new THREE.DirectionalLight(0xffffff, 1.8);
  perLightOvDir.castShadow = true;
  perLightOvDir.userData.xr = {moods: {override: {intensity: 2.25}}};
  const lampDir = new THREE.DirectionalLight(0xffddaa, 1.2);
  lampDir.castShadow = true;
  lampDir.userData.xr = {role: 'interior-lamp'};
  const customRoleDir = new THREE.DirectionalLight(0xaaccff, 0.9);
  customRoleDir.userData.xr = {role: 'rim-light'};
  const sunPoint = new THREE.PointLight(0xffffff, 2.0, 10, 2.0);
  sunPoint.userData.xr = {role: 'sun'};

  const slEntries = [
    {light: untaggedDir, originalIntensity: 2.5, originalDecay: null, trait: null},
    {light: sunRoleDir, originalIntensity: 3.0, originalDecay: null, trait: null},
    {light: perLightOvDir, originalIntensity: 1.8, originalDecay: null, trait: null},
    {light: lampDir, originalIntensity: 1.2, originalDecay: null, trait: {role: 'interior-lamp', autoOnBelowDeg: 8, fullOnBelowDeg: -4, emissivePeak: 0, on: true, targetMesh: null}},
    {light: customRoleDir, originalIntensity: 0.9, originalDecay: null, trait: null},
    {light: sunPoint, originalIntensity: 2.0, originalDecay: 2.0, trait: null},
  ];
  const scene1 = new THREE.Scene();
  const root1 = new THREE.Group();
  for (const e of slEntries) root1.add(e.light);
  scene1.add(root1);
  let td1: number | null = 22; // night so interior-lamp factor = 1
  let tr1: string | number | null = 22;
  let am1: unknown = null;
  const skyCfg1: Record<string, unknown> = {sky: 'atmospheric'};
  const v1: Record<string, unknown> = {
    scene: scene1,
    bounds: {center: [0, 0, 0], radius: 5},
    gltf: {
      scene: 0,
      scenes: [{
        extras: {
          xr: {
            moods: {
              'sun-ov': {timeOfDay: 15, roleOverrides: {sun: {intensity: 1.5}}},
              override: {timeOfDay: 15},
            },
          },
        },
      }],
    },
    renderer: {shadowMap: {enabled: true, needsUpdate: false}},
    shadowMaps: 'auto',
    getShadowMapSize: () => 1024,
    getLightingBridge: () => ({
      d: () => false,
      pg: () => null,
      ce: () => false,
      he: () => false,
      cs: () => false,
      gr: () => root1,
      mo: () => [],
      no: () => [],
      sl: () => slEntries,
      sf: () => [],
      oe: () => new Map(),
      td: () => td1,
      setTd: (x: number | null) => { td1 = x; },
      tr: () => tr1,
      setTr: (x: string | number | null) => { tr1 = x; },
      sa: () => 145,
      setSa: () => {},
      dl: () => 'auto' as DaylightLampsMode,
      setDl: () => {},
      am: () => am1,
      setAm: (x: unknown) => { am1 = x; },
      sc: () => skyCfg1,
      es: () => 1,
      em: () => null,
      ac: () => null,
      setExp: () => {},
      setMoodExp: () => {},
      setDlEnv: () => {},
      setStudioVis: () => {},
      applySms: () => {},
      applyEnv: () => {},
      applyExp: () => {},
      reapply: () => {},
    }),
  };
  const T1 = {
    ...THREE,
    resolveShadowFilterConfig: () => ({radius: 2, blurSamples: 8}),
    computeDirectionalShadowNormalBias: () => 0.02,
  };
  host.onLoadModel(v1, root1, T1);
  host.applyDaylight(v1, T1);
  assert(
    untaggedDir.intensity === 0 && untaggedDir.castShadow === false,
    `F3b-1 untagged DirectionalLight muted (int=${untaggedDir.intensity}, cast=${untaggedDir.castShadow})`,
  );
  assert(
    sunRoleDir.intensity === 0 && sunRoleDir.castShadow === false,
    `F3b-1 role="sun" DirectionalLight muted without override (int=${sunRoleDir.intensity}, cast=${sunRoleDir.castShadow})`,
  );
  assert(
    perLightOvDir.intensity === 0 && perLightOvDir.castShadow === false,
    'F3b-1 DirectionalLight with override only for another mood is muted when plain time-of-day is active',
  );
  assert(
    lampDir.intensity > 0 && lampDir.castShadow === true,
    `F3b-1 role="interior-lamp" DirectionalLight is NOT auto-muted (int=${lampDir.intensity})`,
  );
  assertClose(customRoleDir.intensity, 0.9, 1e-4, 'F3b-1 custom non-sun role DirectionalLight is NOT auto-muted');
  assertClose(sunPoint.intensity, 2.0, 1e-4, 'F3b-1 role="sun" PointLight is NOT auto-muted');

  // Switch to mood with roleOverrides.sun -> sunRoleDir unmutes (and restores castShadow + dirties shadow!)
  sunRoleDir.shadow.autoUpdate = false;
  sunRoleDir.shadow.needsUpdate = false;
  host.setMood(v1, 'sun-ov', T1);
  host.applyDaylight(v1, T1);
  assertClose(sunRoleDir.intensity, 1.5, 1e-4, 'F3b-1 roleOverrides.sun unmutes role="sun" DirectionalLight');
  assert(
    sunRoleDir.castShadow === true &&
      sunRoleDir.shadow.autoUpdate === false &&
      sunRoleDir.shadow.needsUpdate === true,
    'F3b-1/P1-3 roleOverrides.sun restores castShadow and marks shadow.needsUpdate=true',
  );
  assert(untaggedDir.intensity === 0, 'F3b-1 untagged DirectionalLight remains muted under roleOverrides.sun');

  // Switch to mood with per-light override -> perLightOvDir unmutes; sunRoleDir re-mutes
  host.setMood(v1, 'override', T1);
  host.applyDaylight(v1, T1);
  assertClose(perLightOvDir.intensity, 2.25, 1e-4, 'F3b-1 per-light moods[active] unmutes DirectionalLight');
  assert(perLightOvDir.castShadow === true, 'F3b-1 per-light moods[active] restores castShadow');
  assert(sunRoleDir.intensity === 0 && sunRoleDir.castShadow === false, 'F3b-1 sunRoleDir re-mutes when leaving sun-ov');

  // Deactivate daylight -> exact baselines restored and shadow maps dirtied!
  untaggedDir.shadow.autoUpdate = false;
  untaggedDir.shadow.needsUpdate = false;
  host.deactivateDaylight(v1, T1);
  assert(
    Math.abs(untaggedDir.intensity - 2.5) < 1e-6 &&
      untaggedDir.castShadow === true &&
      untaggedDir.shadow.autoUpdate === false &&
      untaggedDir.shadow.needsUpdate === true &&
      Math.abs(sunRoleDir.intensity - 3.0) < 1e-6 &&
      sunRoleDir.castShadow === true &&
      Math.abs(perLightOvDir.intensity - 1.8) < 1e-6 &&
      perLightOvDir.castShadow === true,
    'F3b-1/P1-3 deactivateDaylight restores authored directional intensities, castShadow, and shadow.needsUpdate',
  );

  // 10b. iblNeutrality + iblGroundLift applied to daylightHemi (visible sky dome stays vivid!)
  host.setMood(v1, 'off', T1);
  host.setTimeOfDay(v1, 12, T1);
  skyCfg1.iblNeutrality = 0;
  skyCfg1.iblGroundLift = 0;
  host.applyDaylight(v1, T1);
  const hemi = v1.daylightHemi as THREE.HemisphereLight;
  const noonState = evaluateDaylightState(12, 145);
  assertClose(hemi.color.r, noonState.skyZenithColor[0], 1e-5, 'F3b-2 default hemi sky R unchanged');
  assertClose(hemi.color.b, noonState.skyZenithColor[2], 1e-5, 'F3b-2 default hemi sky B unchanged');
  assertClose(hemi.groundColor.r, noonState.groundColor[0], 1e-5, 'F3b-2 default hemi ground R unchanged');
  const skyDomeMat = v1.daylightSkyMat as {map?: {image?: {data?: Uint8Array}}};
  const vividSkyCopy = skyDomeMat?.map?.image?.data ? new Uint8Array(skyDomeMat.map.image.data) : null;

  skyCfg1.iblNeutrality = 0.75;
  skyCfg1.iblGroundLift = 0.4;
  host.applyDaylight(v1, T1);
  const expSky = neutralizeSkyRgb(
    noonState.skyZenithColor[0],
    noonState.skyZenithColor[1],
    noonState.skyZenithColor[2],
    0.75,
    0,
    false,
    0,
  );
  const expGnd = neutralizeSkyRgb(
    noonState.groundColor[0],
    noonState.groundColor[1],
    noonState.groundColor[2],
    0.75,
    0.4,
    true,
    1,
  );
  assertClose(hemi.color.r, expSky[0], 1e-5, 'F3b-2 hemi sky R neutralized');
  assertClose(hemi.color.g, expSky[1], 1e-5, 'F3b-2 hemi sky G neutralized');
  assertClose(hemi.color.b, expSky[2], 1e-5, 'F3b-2 hemi sky B neutralized');
  assertClose(hemi.groundColor.r, expGnd[0], 1e-5, 'F3b-2 hemi ground R neutralized + lifted');
  assertClose(hemi.groundColor.g, expGnd[1], 1e-5, 'F3b-2 hemi ground G neutralized + lifted');
  assertClose(hemi.groundColor.b, expGnd[2], 1e-5, 'F3b-2 hemi ground B neutralized + lifted');
  assert(
    Math.abs(hemi.color.b - hemi.color.r) < Math.abs(noonState.skyZenithColor[2] - noonState.skyZenithColor[0]) * 0.35 &&
      hemi.groundColor.g > noonState.groundColor[1] + 0.05,
    'F3b-2 hemi sky desaturates and ground lifts measurably',
  );
  if (vividSkyCopy && skyDomeMat?.map?.image?.data) {
    let same = vividSkyCopy.length === skyDomeMat.map.image.data.length;
    for (let i = 0; same && i < vividSkyCopy.length; i++) {
      if (vividSkyCopy[i] !== skyDomeMat.map.image.data[i]) same = false;
    }
    assert(same, 'F3b-2 visible sky dome pixels remain un-neutralized');
  }

  // 10c. <three-live solar-longitude & solar-tz> observation + dynamic sunset re-resolution
  const obsSet = new Set(ThreeLiveElement.observedAttributes);
  assert(
    obsSet.has('solar-longitude') && obsSet.has('solar-tz'),
    'F3b-3 ThreeLiveElement observes solar-longitude and solar-tz',
  );
  assert(
    Boolean(Object.getOwnPropertyDescriptor(ThreeLiveElement.prototype, 'solarLongitude')?.get) &&
      Boolean(Object.getOwnPropertyDescriptor(ThreeLiveElement.prototype, 'solarTz')?.get),
    'F3b-3 ThreeLiveElement exposes solarLongitude and solarTz properties',
  );
  // Exercise real attributeChangedCallback forwarding to setSkyConfig -> applyDaylight -> sunset shift!
  const skyPatches: Array<Record<string, unknown>> = [];
  const fakeEl = {
    viewer: {
      setSkyConfig(p: Record<string, unknown>) {
        skyPatches.push(p);
        Object.assign(skyCfg1, p);
        host.applyDaylight(v1, T1);
      },
      render() {},
    },
    _isConnected: true,
  };
  skyCfg1.solarLatitude = '37.7749';
  skyCfg1.solarDate = '2026-06-21';
  skyCfg1.solarLongitude = null;
  skyCfg1.solarTz = null;
  host.setTimeOfDay(v1, 'sunset', T1);
  host.applyDaylight(v1, T1);
  const sunsetMean = td1!;
  assertClose(sunsetMean, 19.414717, 1e-4, 'F3b-3 SF Jun 21 sunset in local solar mean time');
  ThreeLiveElement.prototype.attributeChangedCallback.call(fakeEl, 'solar-longitude', null, '-122.4194');
  ThreeLiveElement.prototype.attributeChangedCallback.call(fakeEl, 'solar-tz', null, '-7');
  const expSfPdtSunset = solveSolarEvents(37.7749, '2026-06-21', 0, -122.4194, -7).sunset!;
  assertClose(td1!, expSfPdtSunset, 1e-4, `F3b-3 SF Jun 21 sunset shifts to PDT civil time (${expSfPdtSunset.toFixed(4)}h)`);
  assert(td1! > 20.5 && td1! < 20.65, `F3b-3 SF PDT sunset ~20.58h (got ${td1!.toFixed(4)}h)`);
  // Fractional signed +5.5 tz offset (e.g., IST) & clearing with null back to solar mean time
  ThreeLiveElement.prototype.attributeChangedCallback.call(fakeEl, 'solar-longitude', '-122.4194', '77.209');
  ThreeLiveElement.prototype.attributeChangedCallback.call(fakeEl, 'solar-tz', '-7', '+5.5');
  const expIstSunset = solveSolarEvents(37.7749, '2026-06-21', 0, 77.209, 5.5).sunset!;
  assertClose(td1!, expIstSunset, 1e-4, 'F3b-3 fractional signed solar-tz="+5.5" re-resolves sunset');
  // Invalid/empty strings ignored, null clears back to solar mean time
  ThreeLiveElement.prototype.attributeChangedCallback.call(fakeEl, 'solar-longitude', '77.209', null);
  ThreeLiveElement.prototype.attributeChangedCallback.call(fakeEl, 'solar-tz', '+5.5', null);
  assertClose(td1!, sunsetMean, 1e-4, 'F3b-3 clearing solar-longitude/solar-tz reverts to solar mean time');
  ThreeLiveElement.prototype.attributeChangedCallback.call(fakeEl, 'solar-longitude', null, 'not-a-num');
  ThreeLiveElement.prototype.attributeChangedCallback.call(fakeEl, 'solar-tz', null, '   ');
  assertClose(td1!, sunsetMean, 1e-4, 'F3b-3 non-numeric/empty solar-longitude & solar-tz are ignored');
  assert(
    skyPatches[0]?.solarLongitude === '-122.4194' && skyPatches[1]?.solarTz === '-7',
    'F3b-3 attributeChangedCallback camelCases solar-longitude and solar-tz',
  );
  host.onDispose(v1);

  // 10d. .tl-daylight-controls avoids overlapping [data-tl-walkthrough-bookmarks]
  {
    // tslint:disable-next-line:no-any
    const makeCssEl = (tag: string, height = 0): any => {
      const attrs = new Map<string, string>();
      const vars = new Map<string, string>();
      // tslint:disable-next-line:no-any
      const children: any[] = [];
      const style: Record<string, unknown> = {
        cssText: '',
        display: '',
        setProperty(k: string, v: string) { vars.set(k, String(v)); },
        getPropertyValue(k: string) { return vars.get(k) ?? ''; },
        removeProperty(k: string) { vars.delete(k); },
      };
      // tslint:disable-next-line:no-any
      const el: any = {
        tagName: tag.toUpperCase(),
        style,
        children,
        parentNode: null,
        isConnected: true,
        hidden: false,
        offsetHeight: height,
        getBoundingClientRect: () => ({height}),
        setAttribute(k: string, v: string) { attrs.set(k, String(v)); },
        getAttribute(k: string) { return attrs.get(k) ?? null; },
        querySelector(sel: string) {
          const m = /^\[([^\]]+)\]$/.exec(sel);
          if (!m) return null;
          return children.find((c) => c.getAttribute(m[1]!) !== null) ?? null;
        },
        // tslint:disable-next-line:no-any
        appendChild(c: any) { c.parentNode = el; c.isConnected = true; children.push(c); return c; },
        // tslint:disable-next-line:no-any
        removeChild(c: any) { const i = children.indexOf(c); if (i >= 0) children.splice(i, 1); c.parentNode = null; c.isConnected = false; },
        remove() { el.parentNode?.removeChild(el); },
        addEventListener() {},
        removeEventListener() {},
      };
      return el;
    };
    const moInstances: Array<{
      cb: () => void;
      disconnected: boolean;
      // tslint:disable-next-line:no-any
      observed: Array<{target: any; opts: Record<string, unknown>}>;
    }> = [];
    class FakeMutationObserver {
      cb: () => void;
      disconnected = false;
      // tslint:disable-next-line:no-any
      observed: Array<{target: any; opts: Record<string, unknown>}> = [];
      constructor(cb: () => void) {
        this.cb = cb;
        moInstances.push(this);
      }
      // tslint:disable-next-line:no-any
      observe(target: any, opts: Record<string, unknown> = {}) {
        this.disconnected = false;
        this.observed.push({target, opts});
      }
      disconnect() { this.disconnected = true; }
    }
    const prevDoc = (globalThis as Record<string, unknown>).document;
    const prevMo = (globalThis as Record<string, unknown>).MutationObserver;
    (globalThis as Record<string, unknown>).document = {createElement: (t: string) => makeCssEl(t)};
    (globalThis as Record<string, unknown>).MutationObserver = FakeMutationObserver;
    try {
      const noopCb = {onScrubStart() {}, onTimeInput() {}, onScrubEnd() {}, onDateChange() {}, onEventSelect() {}};
      // Pre-existing bookmarks bar (wrapped 2-row height 72px -> 80px inset)
      const mountA = makeCssEl('div');
      const bmA = makeCssEl('div', 72);
      bmA.setAttribute('data-tl-walkthrough-bookmarks', '');
      mountA.appendChild(bmA);
      const dcA = createDaylightControls(mountA, noopCb, 'full')!;
      assert(
        String(dcA.root.style.cssText).includes('bottom:var(--tl-daylight-bottom,calc(12px + var(--tl-bottom-inset,0px)))'),
        'F3b-3 daylight-controls uses --tl-daylight-bottom / --tl-bottom-inset calc()',
      );
      assert(
        dcA.root.style.getPropertyValue('--tl-bottom-inset') === '80px',
        `F3b-3 pre-existing 72px bookmarks bar sets 80px inset (got ${dcA.root.style.getPropertyValue('--tl-bottom-inset')})`,
      );
      // Hiding bookmarks clears inset back to empty (CSS fallback 0px -> 12px)
      bmA.style.display = 'none';
      moInstances[moInstances.length - 1]!.cb();
      assert(
        dcA.root.style.getPropertyValue('--tl-bottom-inset') === '',
        'F3b-3 hiding bookmarks bar clears inline --tl-bottom-inset',
      );
      dcA.dispose();
      assert(moInstances[moInstances.length - 1]!.disconnected === true, 'F3b-3 dispose disconnects MutationObserver');

      // Mounted AFTER daylight-controls (height 0 -> min 44 + 8 = 52px), then removed, then mount-provided inset yields cleanly
      const mountB = makeCssEl('div');
      const dcB = createDaylightControls(mountB, noopCb, 'full')!;
      const moB = moInstances[moInstances.length - 1]!;
      assert(dcB.root.style.getPropertyValue('--tl-bottom-inset') === '', 'F3b-3 no inset without bookmarks');
      const bmB = makeCssEl('div', 0);
      bmB.setAttribute('data-tl-walkthrough-bookmarks', '');
      mountB.appendChild(bmB);
      moB.cb();
      assert(
        dcB.root.style.getPropertyValue('--tl-bottom-inset') === '52px',
        `F3b-3 dynamically mounted bookmarks bar sets 52px min inset (got ${dcB.root.style.getPropertyValue('--tl-bottom-inset')})`,
      );
      // P2-2: mount is observed for style attribute changes; later mount.style.setProperty clears inline root shadow without sync()!
      const mountObs = moB.observed.find((o) => o.target === mountB);
      assert(
        Boolean(
          mountObs?.opts?.childList === true &&
            mountObs?.opts?.attributes === true &&
            Array.isArray(mountObs?.opts?.attributeFilter) &&
            (mountObs.opts.attributeFilter as string[]).includes('style'),
        ),
        'F3b-3/P2-2 MutationObserver watches mount style attribute alongside childList',
      );
      mountB.style.setProperty('--tl-bottom-inset', '96px');
      moB.cb();
      assert(
        dcB.root.style.getPropertyValue('--tl-bottom-inset') === '',
        'F3b-3/P2-2 later mount --tl-bottom-inset clears root inline fallback override via observer',
      );
      mountB.style.removeProperty('--tl-bottom-inset');
      bmB.remove();
      moB.cb();
      assert(dcB.root.style.getPropertyValue('--tl-bottom-inset') === '', 'F3b-3 removing bookmarks clears inset');
      dcB.dispose();
    } finally {
      if (prevDoc === undefined) delete (globalThis as Record<string, unknown>).document;
      else (globalThis as Record<string, unknown>).document = prevDoc;
      if (prevMo === undefined) delete (globalThis as Record<string, unknown>).MutationObserver;
      else (globalThis as Record<string, unknown>).MutationObserver = prevMo;
    }
  }

  // 10e. WebGPU back-to-back synchronous ThreeJsView.render() advances nodeFrame.frameId
  {
    const makeStubView = (
      backendType: 'webgpu' | 'webgl2',
      isWebGPURenderer: boolean,
      initFrameId: number,
      bumpOnFirstRender: boolean,
      extraOpts?: Record<string, unknown>,
    ) => {
      let updateCalls = 0;
      let firstRenderDone = false;
      const seenFrameIds: number[] = [];
      const seenMirrorFrameIds: number[] = [];
      const nodeFrame = {
        frameId: initFrameId,
        update() {
          updateCalls++;
          this.frameId++;
        },
      };
      const fakeRenderer = {
        domElement: {} as HTMLCanvasElement,
        isWebGPURenderer,
        shadowMap: {enabled: false, type: 0, autoUpdate: false, needsUpdate: false},
        toneMapping: 0,
        toneMappingExposure: 1,
        outputColorSpace: 'srgb',
        info: {frame: initFrameId, autoReset: true, reset() {}},
        _nodes: {nodeFrame},
        backend: isWebGPURenderer ? {isWebGPUBackend: backendType === 'webgpu'} : undefined,
        setPixelRatio() {},
        setSize() {},
        setClearColor() {},
        clear() {},
        resetState() {},
        render() {
          if (bumpOnFirstRender && !firstRenderDone) {
            firstRenderDone = true;
            nodeFrame.frameId++; // simulates Three.js _animation.start() on first render
          }
          seenFrameIds.push(nodeFrame.frameId);
        },
        dispose() {},
        getContext() { return null; },
        getRenderTarget: () => null,
        setRenderTarget() {},
      };
      const container = {clientWidth: 320, clientHeight: 240, addEventListener() {}, removeEventListener() {}} as unknown as HTMLElement;
      const canvas = {width: 320, height: 240, clientWidth: 320, clientHeight: 240, style: {}, addEventListener() {}, removeEventListener() {}, getContext: () => null} as unknown as HTMLCanvasElement;
      const view = new ThreeJsView(container, canvas, {
        autoStart: false,
        ...extraOpts,
        backendFactory: () => ({
          renderer: fakeRenderer as unknown as THREE.WebGLRenderer,
          backendType,
          isAsync: false,
          isWebGPURenderer,
          ready: Promise.resolve(),
          dispose() {},
        }),
      } as unknown as ConstructorParameters<typeof ThreeJsView>[2]);
      // Stub planarMirrors to confirm nodeFrame advances BEFORE mirror passes
      (view as unknown as Record<string, unknown>).planarMirrors = {
        count: 1,
        invalidate() {},
        render() { seenMirrorFrameIds.push(nodeFrame.frameId); return 1; },
        dispose() {},
      };
      return {view, nodeFrame, fakeRenderer, seenFrameIds, seenMirrorFrameIds, getUpdateCalls: () => updateCalls};
    };

    // Case 1: Animation already bumped frameId to 1 before first render -> render #1 does NOT double-update;
    // same-tick render #2 DOES advance (before mirrors!) & syncs info.frame; rAF bump skips extra update; xrOverride skips.
    const wg = makeStubView('webgpu', true, 1, false);
    wg.view.render();
    assert(wg.getUpdateCalls() === 0 && wg.seenFrameIds[0] === 1, 'F3b-4 WebGPU render #1 with frameId=1 skips redundant update');
    wg.view.render();
    assert(
      wg.getUpdateCalls() === 1 &&
        wg.seenMirrorFrameIds[1] === 2 &&
        wg.seenFrameIds[1] === 2 &&
        wg.fakeRenderer.info.frame === 2,
      `F3b-4 WebGPU same-tick render #2 advances nodeFrame before mirrors & syncs info.frame (upd=${wg.getUpdateCalls()}, mirror=${wg.seenMirrorFrameIds[1]}, main=${wg.seenFrameIds[1]}, info=${wg.fakeRenderer.info.frame})`,
    );
    // Simulate rAF Animation tick bumping frameId 2 -> 3
    wg.nodeFrame.frameId = 3;
    wg.view.render();
    assert(
      wg.getUpdateCalls() === 1 && wg.seenFrameIds[2] === 3,
      `F3b-4 WebGPU render after rAF bump does NOT double-advance (upd=${wg.getUpdateCalls()}, seen=${wg.seenFrameIds[2]})`,
    );
    // xrOverride does NOT advance nodeFrame
    wg.view.render({
      viewMatrix: new Float32Array(16),
      projMatrix: new Float32Array(16),
      eyePos: [0, 1, 3],
    });
    assert(wg.getUpdateCalls() === 1 && wg.nodeFrame.frameId === 3, 'F3b-4 WebGPU xrOverride does not advance nodeFrame');
    wg.view.dispose();

    // Case 2: Pre-rAF frameId=0 + first render simulates _animation.start() incrementing frameId during render ->
    // same-tick render #2 still sees post-render frameId and advances!
    const wg0 = makeStubView('webgpu', true, 0, true);
    wg0.view.render();
    assert(wg0.seenMirrorFrameIds[0] === 1 && wg0.seenFrameIds[0] === 2, 'F3b-4 WebGPU pre-rAF frameId=0 advances to >=1 before render');
    wg0.view.render();
    assert(
      wg0.seenMirrorFrameIds[1] === 3 && wg0.seenFrameIds[1] === 3,
      `F3b-4 WebGPU same-tick render #2 advances past _animation.start() frameId (mirror=${wg0.seenMirrorFrameIds[1]}, main=${wg0.seenFrameIds[1]})`,
    );
    wg0.view.dispose();

    // Case 3: Classic WebGL2 never calls nodeFrame.update()
    const gl = makeStubView('webgl2', false, 1, false);
    gl.view.render();
    gl.view.render();
    assert(gl.getUpdateCalls() === 0 && gl.nodeFrame.frameId === 1, 'F3b-4 WebGL2 never touches nodeFrame');
    // Also verify ThreeJsView.collectSceneLights collects authored DirectionalLights for daylight auto-muting
    const authGrp = new THREE.Group();
    const authSun = new THREE.DirectionalLight(0xffffff, 2.4);
    authSun.castShadow = true;
    authGrp.add(authSun);
    (gl.view as unknown as {collectSceneLights: (r: THREE.Object3D) => void}).collectSceneLights(authGrp);
    gl.view.setTimeOfDay(15);
    assert(
      authSun.intensity === 0 && authSun.castShadow === false,
      `F3b-1 ThreeJsView.collectSceneLights + setTimeOfDay mutes authored DirectionalLight (int=${authSun.intensity}, cast=${authSun.castShadow})`,
    );
    gl.view.setTimeOfDay('off');
    assert(
      Math.abs(authSun.intensity - 2.4) < 1e-6 && authSun.castShadow === true,
      `F3b-1 ThreeJsView.setTimeOfDay("off") restores authored DirectionalLight (int=${authSun.intensity}, cast=${authSun.castShadow})`,
    );
    // P1-1: setSkyConfig clears twin solar/sky aliases so newer patches & null resets are never shadowed!
    gl.view.setSkyConfig({
      solarDate: '2026-06-21',
      solarLatitude: 37.77,
      solarLongitude: -122.42,
      solarTz: -7,
      skyClouds: 0.6,
    });
    gl.view.setTimeOfDay('sunset');
    gl.view.setSkyConfig({solarLat: 51.5, solarLon: 0, solarTzOffset: 0, clouds: 0.2});
    const expLondonSunset = solveSolarEvents(51.5, '2026-06-21', 0, 0, 0).sunset!;
    assertClose(
      gl.view.getTimeOfDay()!,
      expLondonSunset,
      1e-4,
      `F3b-3/P1-1 shorthand solarLat/solarLon/solarTzOffset overrides prior long-form twins (got ${gl.view.getTimeOfDay()})`,
    );
    const glSkyCfg = (gl.view as unknown as {skyCfg: Record<string, unknown>}).skyCfg;
    assert(
      glSkyCfg.solarLatitude === undefined &&
        glSkyCfg.solarLongitude === undefined &&
        glSkyCfg.solarTz === undefined &&
        glSkyCfg.skyClouds === undefined,
      'F3b-3/P1-1 long-form aliases cleared when shorthand twins are patched',
    );
    gl.view.setSkyConfig({solarLon: -74, solarTzOffset: -4});
    const expNySunset = solveSolarEvents(51.5, '2026-06-21', 0, -74, -4).sunset!;
    assertClose(gl.view.getTimeOfDay()!, expNySunset, 1e-4, 'F3b-3/P1-1 solarLon/solarTzOffset applies');
    gl.view.setSkyConfig({solarLongitude: null, solarTz: null});
    const expLondonMeanSunset = solveSolarEvents(51.5, '2026-06-21').sunset!;
    assertClose(
      gl.view.getTimeOfDay()!,
      expLondonMeanSunset,
      1e-4,
      `F3b-3/P1-1 clearing solarLongitude/solarTz clears prior solarLon/solarTzOffset back to solar mean time (got ${gl.view.getTimeOfDay()})`,
    );
    // Solar lightMapMoods inference on numeric-hour scrubbing + setSkyConfig date transitions.
    const eqArr = (a: readonly string[], b: readonly string[], msg: string) =>
      assert(a.length === b.length && a.every((v, i) => v === b[i]), `${msg} (got [${a.join(',')}])`);
    eqArr(inferSolarLightMapMoods(Number.NaN, 23), [], 'inferSolarLightMapMoods NaN -> []');
    eqArr(inferSolarLightMapMoods(8.01, 18), [], 'inferSolarLightMapMoods >8 -> []');
    eqArr(inferSolarLightMapMoods(8, 7), ['golden-hour-morning', 'golden-hour', 'sunrise'], 'inferSolarLightMapMoods +8 AM');
    eqArr(inferSolarLightMapMoods(8, 17), ['golden-hour-evening', 'golden-hour', 'sunset'], 'inferSolarLightMapMoods +8 PM');
    eqArr(inferSolarLightMapMoods(1, 25), ['sunrise', 'dawn', 'dusk'], 'inferSolarLightMapMoods +1 wrap24 AM');
    eqArr(inferSolarLightMapMoods(1, -1), ['sunset', 'dusk'], 'inferSolarLightMapMoods +1 wrap24 PM');
    eqArr(inferSolarLightMapMoods(-4, 6), ['dawn', 'blue-hour-morning', 'blue-hour', 'dusk', 'night'], 'inferSolarLightMapMoods -4 AM');
    eqArr(inferSolarLightMapMoods(-4, 18), ['dusk', 'blue-hour-evening', 'blue-hour', 'twilight', 'night'], 'inferSolarLightMapMoods -4 PM');
    eqArr(inferSolarLightMapMoods(-10, 23), ['night', 'midnight', 'dusk', 'blue-hour'], 'inferSolarLightMapMoods -10 night');

    installLightmapShadows();
    const dayTex = new THREE.Texture();
    const duskTex = new THREE.Texture();
    const nightTex = new THREE.Texture();
    const stuccoMat = new THREE.MeshStandardMaterial({lightMap: dayTex, lightMapIntensity: 3.882});
    setLightMapMoodRecord(stuccoMat, {
      base: {map: dayTex, intensity: 3.882, texCoord: 1},
      moods: {
        dusk: {map: duskTex, intensity: 3.7608, texCoord: 1},
        night: {map: nightTex, intensity: 3.5728, texCoord: 1},
        dawn: {map: duskTex, intensity: 3.3095, texCoord: 1},
        'golden-hour-evening': {map: duskTex, intensity: 3.5728, texCoord: 1},
      },
      role: 'combined',
    });
    const duskOnlyMat = new THREE.MeshStandardMaterial({lightMap: dayTex, lightMapIntensity: 1.0});
    setLightMapMoodRecord(duskOnlyMat, {
      base: {map: dayTex, intensity: 1.0, texCoord: 1},
      moods: {Dusk: {map: duskTex, intensity: 2.5, texCoord: 1}},
      role: 'combined',
    });
    const duskOnlyRec = getLightMapMoodRecord(duskOnlyMat)!;
    assert(
      resolveActiveLightMapBinding(duskOnlyRec, ['night', 'dusk']).map === duskTex,
      'resolveActiveLightMapBinding candidate array matches case-insensitively',
    );
    assert(
      resolveActiveLightMapBinding(duskOnlyRec, 'unlisted').map === dayTex,
      'resolveActiveLightMapBinding unlisted single mood keeps base',
    );

    const lmRoot = new THREE.Group();
    const lmMeshA = new THREE.Mesh(new THREE.BoxGeometry(), stuccoMat);
    const lmMeshB = new THREE.Mesh(new THREE.BoxGeometry(), duskOnlyMat);
    lmRoot.add(lmMeshA, lmMeshB);
    const glPriv = gl.view as unknown as {
      gltfRoot: THREE.Object3D | null;
      meshObjects: THREE.Mesh[];
      syncLightMapsForRoot: (r: THREE.Object3D) => void;
    };
    glPriv.gltfRoot = lmRoot;
    glPriv.meshObjects = [lmMeshA, lmMeshB];
    gl.view.setSkyConfig({
      solarDate: '2026-12-28',
      solarLatitude: 37.846,
      solarLongitude: -122.248,
      solarTz: -8,
    });
    gl.view.setTimeOfDay(12);
    assert(stuccoMat.lightMap === dayTex && Math.abs(stuccoMat.lightMapIntensity - 3.882) < 1e-4, 'slider 12 keeps day lightmap');
    gl.view.setTimeOfDay(23);
    assert(stuccoMat.lightMap === nightTex && Math.abs(stuccoMat.lightMapIntensity - 3.5728) < 1e-4, 'slider 23 swaps to night lightmap');
    assert(duskOnlyMat.lightMap === duskTex && Math.abs(duskOnlyMat.lightMapIntensity - 2.5) < 1e-4, 'slider 23 falls back to dusk-only lightmap');
    gl.view.setTimeOfDay('20.5');
    assert(stuccoMat.lightMap === nightTex, 'slider "20.5" swaps to night lightmap');
    gl.view.setTimeOfDay(12);
    assert(stuccoMat.lightMap === dayTex, 'slider 12 restores day lightmap');
    gl.view.setMood('dusk');
    assert(stuccoMat.lightMap === duskTex && Math.abs(stuccoMat.lightMapIntensity - 3.7608) < 1e-4, 'mood "dusk" uses dusk lightmap');
    gl.view.setMood('23');
    assert(stuccoMat.lightMap === nightTex && Math.abs(stuccoMat.lightMapIntensity - 3.5728) < 1e-4, 'mood "23" (Studio scrub after preset) swaps to night lightmap');
    gl.view.setMood(12);
    assert(stuccoMat.lightMap === dayTex, 'mood 12 restores day lightmap');
    gl.view.setMood('unlisted');
    assert(stuccoMat.lightMap === dayTex, 'explicit unlisted mood keeps day lightmap');
    gl.view.setTimeOfDay('23');
    glPriv.syncLightMapsForRoot(lmRoot);
    assert(stuccoMat.lightMap === nightTex, 'syncLightMapsForRoot preserves inferred night lightmap');
    gl.view.setMood('off');
    assert(stuccoMat.lightMap === dayTex && Math.abs(stuccoMat.lightMapIntensity - 3.882) < 1e-4, 'mood "off" restores day lightmap');
    // Season change at 17:30 PST: Oakland Jun 21 (>8°) -> day, Dec 28 (<= -4°) -> dusk.
    gl.view.setSkyConfig({solarDate: '2026-06-21', solarLatitude: 37.846, solarLongitude: -122.248, solarTz: -8});
    gl.view.setTimeOfDay('17.5');
    assert(stuccoMat.lightMap === dayTex, '17.5 on Jun 21 stays on day lightmap');
    gl.view.setSkyConfig({solarDate: '2026-12-28'});
    assert(stuccoMat.lightMap === duskTex && Math.abs(stuccoMat.lightMapIntensity - 3.7608) < 1e-4, '17.5 on Dec 28 swaps to dusk lightmap on setSkyConfig');

    // Embedded sceneSolar.timeOfDay = 23 with null/empty mood infers night; explicit 'off' stays base across setSkyConfig/reapply.
    const lmHost = getSharedRegistry().lightingRuntimeHost!;
    (gl.view as unknown as {gltf?: unknown}).gltf = {
      asset: {extras: {xr: {solar: {latitude: 37.846, longitude: -122.248, tzOffsetHours: -8, date: '2026-12-28', timeOfDay: 23}}}},
    };
    gl.view.setMood(null);
    lmHost.onLoadModel(gl.view, lmRoot, {resolveActiveLightMapBinding, getLightMapMoodRecord});
    gl.view.getLightingBridge().reapply();
    assert(stuccoMat.lightMap === nightTex && Math.abs(stuccoMat.lightMapIntensity - 3.5728) < 1e-4, 'embedded sceneSolar.timeOfDay=23 with null mood infers night lightmap');
    gl.view.setMood('');
    assert(stuccoMat.lightMap === nightTex, 'empty mood "" under active embedded solar still infers night lightmap');
    gl.view.setMood('off');
    assert(stuccoMat.lightMap === dayTex, 'setMood("off") restores base day lightmap under embedded sceneSolar');
    gl.view.setSkyConfig({clouds: 0.25});
    assert(stuccoMat.lightMap === dayTex, 'setSkyConfig after setMood("off") does not re-infer night lightmap');
    gl.view.getLightingBridge().reapply();
    assert(stuccoMat.lightMap === dayTex, 'reapply after setMood("off") does not re-infer night lightmap');
    gl.view.setTimeOfDay('23');
    assert(stuccoMat.lightMap === nightTex, 'setTimeOfDay("23") after setMood("off") re-enables solar inference');
    // Post-load setMood('off') survives onClearScene -> onLoadModel (src reload).
    gl.view.setMood('off');
    assert(stuccoMat.lightMap === dayTex, 'post-load setMood("off") restores dayTex before src reload');
    lmHost.onClearScene(gl.view);
    lmHost.onLoadModel(gl.view, lmRoot, {resolveActiveLightMapBinding, getLightMapMoodRecord});
    gl.view.getLightingBridge().reapply();
    assert(stuccoMat.lightMap === dayTex && gl.view.getMood() === null, 'post-load setMood("off") stays base dayTex across onClearScene + onLoadModel (src reload)');
    // Clearing mood (removeAttribute('mood') -> setMood(null)) re-enables embedded solar inference.
    gl.view.setMood(null);
    assert(stuccoMat.lightMap === nightTex, 'setMood(null) after src reload re-enables embedded solar inference');
    (gl.view as unknown as {gltf?: unknown}).gltf = undefined;
    lmHost.onClearScene(gl.view);

    // Constructor {mood: 'off'} (declarative <three-live mood="off" src="...">) and pre-load setMood('off') stay base dayTex on load & reload.
    const nightGltf = {
      asset: {extras: {xr: {solar: {latitude: 37.846, longitude: -122.248, tzOffsetHours: -8, date: '2026-12-28', timeOfDay: 23}}}},
    };
    const bindLmRoot = (v: ThreeJsView) => {
      const vp = v as unknown as {
        gltf?: unknown;
        gltfRoot: THREE.Object3D | null;
        meshObjects: THREE.Mesh[];
        applyDaylight: () => void;
        applyLightMapMoods: () => void;
      };
      vp.gltf = nightGltf;
      vp.gltfRoot = lmRoot;
      vp.meshObjects = [lmMeshA, lmMeshB];
      lmHost.onLoadModel(v, lmRoot, {resolveActiveLightMapBinding, getLightMapMoodRecord});
      vp.applyDaylight();
      vp.applyLightMapMoods();
    };
    const ctorOff = makeStubView('webgl2', false, 1, false, {mood: 'off'});
    stuccoMat.lightMap = dayTex;
    bindLmRoot(ctorOff.view);
    assert(stuccoMat.lightMap === dayTex && ctorOff.view.getMood() === null, 'new ThreeJsView({mood: "off"}) + onLoadModel keeps base dayTex');
    lmHost.onClearScene(ctorOff.view);
    bindLmRoot(ctorOff.view);
    assert(stuccoMat.lightMap === dayTex, 'new ThreeJsView({mood: "off"}) keeps base dayTex across src reload');
    ctorOff.view.setMood(null);
    assert(stuccoMat.lightMap === nightTex, 'clearing mood after {mood: "off"} re-enables embedded solar');
    ctorOff.view.dispose();

    const preOff = makeStubView('webgl2', false, 1, false);
    preOff.view.setMood('off');
    stuccoMat.lightMap = dayTex;
    bindLmRoot(preOff.view);
    assert(stuccoMat.lightMap === dayTex && preOff.view.getMood() === null, 'pre-load setMood("off") + onLoadModel keeps base dayTex');
    preOff.view.setTimeOfDay('23');
    assert(stuccoMat.lightMap === nightTex, 'setTimeOfDay("23") after pre-load setMood("off") enables solar inference');
    preOff.view.setTimeOfDay(null);
    assert(stuccoMat.lightMap === nightTex, 'setTimeOfDay(null) after setTimeOfDay("23") does not resurrect stale mood="off"');
    preOff.view.dispose();

    const ctorOffTod23 = makeStubView('webgl2', false, 1, false, {mood: 'off', timeOfDay: '23'});
    stuccoMat.lightMap = dayTex;
    bindLmRoot(ctorOffTod23.view);
    assert(stuccoMat.lightMap === nightTex, 'new ThreeJsView({mood: "off", timeOfDay: "23"}) honors explicit timeOfDay');
    ctorOffTod23.view.dispose();

    gl.view.setTimeOfDay('off');
    gl.view.dispose();
  }
}

console.log(`F3 Continuous Solar tests: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
