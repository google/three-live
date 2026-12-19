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

import {
  evaluateDaylightState,
  evaluateLampFactor,
  evaluateMaterialEnvIntensity,
  evaluateSkyDomeColor,
  isDirectionalSunActive,
  isReflectiveClearcoatGlass,
  parseDaylightLampsMode,
  parseSunAzimuth,
  parseTimeOfDay,
  resolveSolarEventTime,
  SUN_ACTIVE_EPS,
} from '../src/daylight';
import {THREE} from '../src/three-author';
import {sceneToGLB} from '../src/three-convert';
import {parseGLB} from '../src/glb-utils';
import {
  buildXRSceneCoreExtension,
  flattenXRTraitsForUsd,
  normalizeXRTraits,
  parseLightingTrait,
  registerXRTraitSerializer,
} from '../src/xr-trait-schema';

let passed = 0;
let failed = 0;

function assert(cond: boolean, msg: string): void {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error(`FAIL: ${msg}`);
  }
}

function approx(a: number, b: number, eps = 1e-3): boolean {
  return Math.abs(a - b) <= eps;
}

console.log('=== Testing PR 1a: Time-of-Day & Daylight-Dependent Lamp Switching ===');

// 1. parseTimeOfDay / parseSunAzimuth / parseDaylightLampsMode
assert(parseTimeOfDay('off') === null, 'parseTimeOfDay("off") -> null');
assert(parseTimeOfDay('') === null, 'parseTimeOfDay("") -> null');
assert(parseTimeOfDay(null) === null, 'parseTimeOfDay(null) -> null');
assert(parseTimeOfDay('dawn') === 6.0, 'parseTimeOfDay("dawn") -> 6.0');
assert(parseTimeOfDay('noon') === 12.0, 'parseTimeOfDay("noon") -> 12.0');
assert(parseTimeOfDay('golden-hour') === 17.5, 'parseTimeOfDay("golden-hour") -> 17.5');
assert(parseTimeOfDay('dusk') === 18.25, 'parseTimeOfDay("dusk") -> 18.25');
assert(parseTimeOfDay('night') === 22.5, 'parseTimeOfDay("night") -> 22.5');
assert(approx(parseTimeOfDay('19.25')!, 19.25), 'parseTimeOfDay("19.25") -> 19.25');
assert(approx(parseTimeOfDay(25)!, 1), 'parseTimeOfDay(25) wraps mod 24');
assert(approx(parseTimeOfDay(-1)!, 23), 'parseTimeOfDay(-1) wraps mod 24');
assert(parseTimeOfDay('bogus') === null, 'parseTimeOfDay("bogus") -> null');

assert(approx(parseSunAzimuth(235), 235), 'parseSunAzimuth(235) -> 235');
assert(approx(parseSunAzimuth(-30), 330), 'parseSunAzimuth(-30) wraps to 330');
assert(approx(parseSunAzimuth('bad', 145), 145), 'parseSunAzimuth invalid -> fallback');

assert(parseDaylightLampsMode('auto') === 'auto', 'mode auto');
assert(parseDaylightLampsMode('all-punctual') === 'all-punctual', 'mode all-punctual');
assert(parseDaylightLampsMode('on') === 'on', 'mode on');
assert(parseDaylightLampsMode('off') === 'off', 'mode off');
assert(parseDaylightLampsMode('unknown') === 'auto', 'mode unknown -> auto');

// 2. evaluateDaylightState physical properties
const noon = evaluateDaylightState(12.0, 145);
const golden = evaluateDaylightState(17.5, 145);
const dusk = evaluateDaylightState(18.25, 145);
const night = evaluateDaylightState(22.5, 145);

assert(approx(noon.elevationDeg, 75, 1e-2), 'noon elevation is +75°');
assert(!noon.isNight, 'noon is not night');
assert(noon.sunIntensity > 2.5, 'noon sun intensity is bright');
assert(approx(noon.ambientIntensity, 1.0, 1e-2), 'noon ambient intensity is 1.0');

assert(golden.elevationDeg > 0 && golden.elevationDeg < 15, 'golden hour elevation near horizon');
assert(golden.sunColor[0] > golden.sunColor[2] + 0.25, 'golden hour sun is warm amber');

assert(dusk.elevationDeg < 0 && dusk.elevationDeg > -10, 'dusk is in civil twilight');
assert(dusk.sunIntensity === 0, 'dusk has zero synthetic directional intensity');
assert(night.isNight, 'night sets isNight = true');
assert(night.sunIntensity === 0, 'night has zero synthetic moonlight intensity');
assert(night.sunColor[2] > night.sunColor[0], 'night sunColor keeps cool blue tint for explicit overrides');
assert(night.ambientIntensity < 0.2, 'night ambient intensity is dim');
assert(
  night.lightDirection[1] === 0 &&
    approx(Math.hypot(night.lightDirection[0], night.lightDirection[1], night.lightDirection[2]), 1, 1e-5),
  'night lightDirection is unit-length on the horizon (no elevated opposite-azimuth moon)',
);
assert(
  night.lightDirection[0] * night.sunDirection[0] + night.lightDirection[2] * night.sunDirection[2] > 0,
  'night lightDirection preserves true solar azimuth (never flipped 180°)',
);

// 2b. Option A regression checks: dusk (-6°), blue-hour (-4.5°), night (-18°), nadir (-90°),
//     sunrise/midday/sunset, and explicit MoodPreset.sunIntensity override.
{
  const sfSolar = {latitude: 37.7749, date: '2026-06-21'};
  for (const ev of ['blue-hour', 'dusk', 'night'] as const) {
    const h = resolveSolarEventTime(ev, sfSolar)!;
    const st = evaluateDaylightState(h, 145, undefined, sfSolar);
    const lLen = Math.hypot(st.lightDirection[0], st.lightDirection[1], st.lightDirection[2]);
    const hDot = st.lightDirection[0] * st.sunDirection[0] + st.lightDirection[2] * st.sunDirection[2];
    assert(st.sunIntensity === 0, `${ev} (${st.elevationDeg.toFixed(1)}°) sunIntensity === 0`);
    assert(st.lightDirection[1] === 0, `${ev} lightDirection[1] === 0 (horizon-clamped, never underground)`);
    assert(approx(lLen, 1, 1e-5), `${ev} lightDirection is unit length`);
    assert(hDot > 0, `${ev} lightDirection preserves true solar azimuth (hDot=${hDot.toFixed(4)} > 0)`);
  }

  // Exact nadir (-90°): equinox equator midnight -> safe unit vector [0, 0, 1], no NaN/singularity.
  const eqSolar = {latitude: 0, date: '2026-03-20'};
  const nadirSt = evaluateDaylightState(0.0, 145, undefined, eqSolar);
  assert(nadirSt.elevationDeg < -85, `equinox equator midnight near nadir (${nadirSt.elevationDeg.toFixed(2)}°)`);
  assert(
    nadirSt.lightDirection.every(Number.isFinite) &&
      nadirSt.lightDirection[1] === 0 &&
      approx(Math.hypot(nadirSt.lightDirection[0], nadirSt.lightDirection[1], nadirSt.lightDirection[2]), 1, 1e-5),
    'nadir lightDirection stays finite unit-length on horizon',
  );

  // Above -1.5° (sunrise, midday, sunset): sunIntensity > 0 and lightDirection matches sunDirection when >= 0.
  for (const ev of ['sunrise', 'midday', 'sunset'] as const) {
    const h = resolveSolarEventTime(ev, sfSolar)!;
    const st = evaluateDaylightState(h, 145, undefined, sfSolar);
    assert(st.sunIntensity > 0, `${ev} (${st.elevationDeg.toFixed(2)}°) has sunIntensity > 0`);
    if (st.sunDirection[1] >= 0) {
      assert(
        approx(st.lightDirection[0], st.sunDirection[0], 1e-6) &&
          approx(st.lightDirection[1], st.sunDirection[1], 1e-6) &&
          approx(st.lightDirection[2], st.sunDirection[2], 1e-6),
        `${ev} lightDirection matches sunDirection`,
      );
    }
  }

  // Explicit MoodPreset.sunIntensity > 0 at night & dusk still lights with cool tint and true azimuth.
  const nightOv = evaluateDaylightState(22.5, 145, {sunIntensity: 0.3}, sfSolar);
  assert(approx(nightOv.sunIntensity, 0.3, 1e-6), 'explicit MoodPreset.sunIntensity override preserved at night');
  assert(nightOv.sunColor[2] > nightOv.sunColor[0], 'explicit night override without sunColor gets cool tint');
  assert(
    nightOv.lightDirection[1] === 0 &&
      nightOv.lightDirection[0] * nightOv.sunDirection[0] + nightOv.lightDirection[2] * nightOv.sunDirection[2] > 0,
    'explicit night override uses horizon-clamped non-flipped solar azimuth',
  );

  assert(!isDirectionalSunActive(0), 'isDirectionalSunActive(0) is false');
  assert(!isDirectionalSunActive(SUN_ACTIVE_EPS), 'isDirectionalSunActive(SUN_ACTIVE_EPS) is false');
  assert(isDirectionalSunActive(SUN_ACTIVE_EPS + 1e-6), 'isDirectionalSunActive(>eps) is true');
  assert(!isDirectionalSunActive(Number.NaN), 'isDirectionalSunActive(NaN) is false');
}

// 3. evaluateLampFactor policy & Hermite smoothstep
const interiorTrait = parseLightingTrait({
  role: 'interior-lamp',
  duskThreshold: 10,
  fadeWidth: 12,
  emissivePeak: 3.0,
  targetMesh: 'PendantBulb',
})!;
const exteriorTrait = parseLightingTrait({
  role: 'exterior-lamp',
  duskThreshold: 2,
  fadeWidth: 12,
})!;
const sunTrait = parseLightingTrait({role: 'sun'})!;

assert(approx(evaluateLampFactor(75, 'auto', interiorTrait), 0), 'interior lamp off at noon');
assert(approx(evaluateLampFactor(10, 'auto', interiorTrait), 0.5), 'interior lamp 50% at duskThreshold');
assert(approx(evaluateLampFactor(-10, 'auto', interiorTrait), 1), 'interior lamp 100% at night');
assert(
  evaluateLampFactor(5, 'auto', interiorTrait) > evaluateLampFactor(5, 'auto', exteriorTrait),
  'interior lamp ramps on earlier than exterior lamp',
);
assert(approx(evaluateLampFactor(75, 'auto', null), 1), 'auto leaves untagged lights untouched at noon');
assert(approx(evaluateLampFactor(75, 'all-punctual', null), 0), 'all-punctual turns off untagged lights at noon');
assert(approx(evaluateLampFactor(-10, 'all-punctual', null), 1), 'all-punctual turns on untagged lights at night');
assert(approx(evaluateLampFactor(75, 'on', interiorTrait), 1), 'on forces tagged lamps to 1');
assert(approx(evaluateLampFactor(-10, 'off', interiorTrait), 0), 'off forces tagged lamps to 0');
assert(approx(evaluateLampFactor(-10, 'off', null), 1), 'off leaves untagged lights untouched');
assert(approx(evaluateLampFactor(75, 'off', sunTrait), 1), 'role=sun is never muted by lamp switching');

// 4. Canonical xr-trait-schema normalization & USDZ flattening
const norm = normalizeXRTraits({
  lighting: {
    role: 'interior-lamp',
    duskThreshold: 8,
    fadeWidth: 10,
    emissivePeak: 4.5,
    targetMesh: 'PendantBulb',
  },
});
assert(norm !== null && norm.lighting?.role === 'interior-lamp', 'normalizeXRTraits parses lighting');
assert(norm?.lighting?.duskThreshold === 8, 'normalizeXRTraits preserves duskThreshold');
assert(norm?.lighting?.targetMesh === 'PendantBulb', 'normalizeXRTraits preserves targetMesh');

const sc = buildXRSceneCoreExtension(norm!);
assert((sc['lighting'] as Record<string, unknown>)?.['role'] === 'interior-lamp', 'SceneCore ext includes lighting');
const usd = flattenXRTraitsForUsd(norm!);
assert(usd['lightingRole'] === 'interior-lamp', 'USDZ customData flattens lightingRole');
assert(usd['lightingDuskThreshold'] === 8, 'USDZ customData flattens lightingDuskThreshold');
assert(usd['lightingTargetMesh'] === 'PendantBulb', 'USDZ customData flattens lightingTargetMesh');

// 5. sceneToGLB emits KHR_lights_punctual + extras.xr.lighting even without castShadow
registerXRTraitSerializer();
const scene = new THREE.Scene();
const bulb = new THREE.Mesh(
  new THREE.SphereGeometry(0.1, 8, 8),
  new THREE.MeshStandardMaterial({color: 0xffffff, emissive: 0xffd6a5, emissiveIntensity: 0}),
);
bulb.name = 'PendantBulb';
scene.add(bulb);

const lamp = new THREE.PointLight(0xffd6a5, 3.5, 8);
lamp.name = 'KitchenPendant';
lamp.position.set(0, 2.2, 0);
lamp.userData.xr = {
  lighting: {
    role: 'interior-lamp',
    duskThreshold: 8,
    fadeWidth: 12,
    emissivePeak: 3.0,
    targetMesh: 'PendantBulb',
  },
};
scene.add(lamp);

const glbBytes = sceneToGLB(scene);
const parsed = parseGLB(
  glbBytes.buffer.slice(glbBytes.byteOffset, glbBytes.byteOffset + glbBytes.byteLength) as ArrayBuffer,
);
const khrLights = parsed.gltf?.extensions?.KHR_lights_punctual?.lights;
assert(
  Array.isArray(khrLights) && khrLights.length === 1 && khrLights[0].type === 'point',
  'sceneToGLB emits KHR_lights_punctual for lighting-tagged PointLight without castShadow',
);
const lampNode = (parsed.gltf?.nodes ?? []).find(
  (n: {name?: string}) => n.name === 'KitchenPendant',
);
assert(
  lampNode?.extras?.xr?.lighting?.role === 'interior-lamp' &&
    lampNode?.extras?.xr?.lighting?.targetMesh === 'PendantBulb',
  'sceneToGLB preserves normalized extras.xr.lighting on light node',
);

// Procedural sky dome evaluator parity checks
const noonSky = evaluateDaylightState(12, 145);
const zenithCol = evaluateSkyDomeColor(0, 1, 0, noonSky);
const horizonCol = evaluateSkyDomeColor(1, 0, 0, noonSky);
const groundCol = evaluateSkyDomeColor(0, -1, 0, noonSky);
const sunDiscCol = evaluateSkyDomeColor(
  noonSky.lightDirection[0],
  noonSky.lightDirection[1],
  noonSky.lightDirection[2],
  noonSky,
);
assert(
  zenithCol[2] > zenithCol[0] && horizonCol[0] > zenithCol[0],
  'noon sky dome has bluer zenith and brighter horizon',
);
assert(
  sunDiscCol[0] > 3.0 && sunDiscCol[1] > 3.0,
  'looking directly at noon sun produces bright HDR sun disc radiance',
);
assert(
  Math.abs(groundCol[0] - noonSky.groundColor[0]) < 1e-4 &&
    Math.abs(groundCol[1] - noonSky.groundColor[1]) < 1e-4,
  'looking straight down returns ground bounce color',
);
const goldenSky = evaluateDaylightState(17.5, 145);
const goldenHorizon = evaluateSkyDomeColor(1, 0, 0, goldenSky);
assert(
  goldenHorizon[0] > goldenHorizon[2],
  'golden-hour horizon is warmer (red > blue)',
);
const nightSky = evaluateDaylightState(22.5, 145);
const nightZenith = evaluateSkyDomeColor(0, 1, 0, nightSky);
assert(
  nightZenith[2] < 0.25 && nightZenith[0] < 0.15,
  'night zenith is dark blue',
);
const nightHorizonAtLightDir = evaluateSkyDomeColor(
  nightSky.lightDirection[0],
  0.001,
  nightSky.lightDirection[2],
  nightSky,
);
assert(
  nightHorizonAtLightDir[0] < 0.15 && nightHorizonAtLightDir[2] < 0.25,
  'night horizon at solar azimuth has no synthetic moon disc/halo',
);

// Glass IBL & per-material envMapIntensity helper parity checks
assert(
  isReflectiveClearcoatGlass(true, 1.0, 0.03),
  'transparent clearcoat 1.0 roughness 0.03 is reflective clearcoat glass',
);
assert(
  !isReflectiveClearcoatGlass(true, 1.0, 0.45),
  'frosted glass (roughness 0.45 > 0.15) is excluded from reflective clearcoat glass',
);
assert(
  !isReflectiveClearcoatGlass(false, 1.0, 0.03),
  'opaque clearcoat is excluded from reflective clearcoat glass',
);
assert(
  approx(
    evaluateMaterialEnvIntensity(true, 0, 0.03, 1.0, 1, 1.45, null, null)!,
    1.45,
  ),
  'explicit envMapIntensity 1.45 returns 1.45 even when dielecEnv is null',
);
assert(
  evaluateMaterialEnvIntensity(
    true,
    0,
    0.03,
    1.0,
    1,
    1.45,
    null,
    nightSky.ambientIntensity,
  )! < 0.25,
  'daylight night ambient dims explicit glass envMapIntensity below 0.25',
);
assert(
  evaluateMaterialEnvIntensity(true, 0, 0.03, 1.0, 1, null, 0.32, null)! >= 1.34,
  'default auto-balance boosts clearcoat glass to 1.35',
);
assert(
  evaluateMaterialEnvIntensity(true, 0, 0.45, 0.8, 1, null, 0.32, null) === null,
  'default auto-balance leaves frosted glass on scene ambient (null)',
);

console.log(`Daylight & Lamps tests: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
