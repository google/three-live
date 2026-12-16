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

import * as THREE from 'three';
import {
  mergeMoodFog,
  mergeMoodSky,
  parseLightMoodOverrides,
  parseLightRoleFromXR,
  parseMoodBloomOverride,
  parseMoodCatalog,
  parseMoodColor,
  parseMoodFogOverride,
  parseMoodLightOverride,
  parseMoodPreset,
  parseMoodSkyOverride,
  parseRawLightingFromXR,
  resolveEffectiveLightForMood,
  resolveMoodBloom,
} from '../src/daylight';
import {extractKhrLights, parseGLB} from '../src/glb-utils';
import {installLightingRuntime} from '../src/lighting-runtime';
import {getSharedRegistry} from '../src/plugin';
import {resolveViewerBloom} from '../src/postprocessing-core';
import {glbToUSDZ, sceneToGLB} from '../src/three-convert';
import {hydrateGLBDataToThree} from '../src/three-hydrate';
import {ThreeJsView} from '../src/three-js-view';
import {validateXRTraits} from '../src/xr-trait-schema';

installLightingRuntime();

let passed = 0;
let failed = 0;

function assert(cond: unknown, msg: string): void {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error('FAIL:', msg);
  }
}

function approx(a: number, b: number, eps = 1e-4): boolean {
  return Math.abs(a - b) <= eps;
}

function makeMockCanvas() {
  return {
    width: 640,
    height: 480,
    style: {},
    getBoundingClientRect: () => ({width: 640, height: 480}),
    addEventListener: () => {},
    removeEventListener: () => {},
    getContext: () => null,
  } as unknown as HTMLCanvasElement;
}

function makeMockHost(attrs: Record<string, string | null> = {}) {
  return {
    getAttribute: (k: string) => (k in attrs ? attrs[k]! : null),
    hasAttribute: (k: string) => attrs[k] !== undefined && attrs[k] !== null,
    setAttribute: (k: string, v: string) => {
      attrs[k] = v;
    },
    removeAttribute: (k: string) => {
      delete attrs[k];
    },
    dispatchEvent: () => true,
    getBoundingClientRect: () => ({width: 640, height: 480}),
    appendChild: () => {},
    prepend: () => {},
  } as unknown as HTMLElement;
}

async function run(): Promise<void> {
  console.log('=== Testing P7b Richer Declarative xr.moods (Web Parity) ===');

  // 1. Pure helper golden parity: precedence, intensity vs intensityScale, intensity: 0
  {
    const catalog = parseMoodCatalog({
      day: {timeOfDay: 12},
      dusk: {
        time_of_day: 18.4,
        lamp_intensity_scale: 0,
        light_decay: 1.6,
        role_overrides: {
          '  Pendant ': {intensity_scale: 2.0, color: '#ffd0a0', decay: 1.4},
          Sconce: {intensity: 1.75, intensity_scale: 9.0, decay: 1.2},
          'interior-lamp': {intensityScale: 0.5},
        },
        bloom: {strength: 0.9, threshold: 0.6},
        sky: {mode: 'twilight', clouds: 0.6, ibl_neutrality: 0.4, ibl_ground_lift: 0.15},
        fog: {color: '#222038', far: 1800},
      },
      clean: {
        timeOfDay: 14,
        bloom: null,
        fog: null,
      },
      fog_none: {
        timeOfDay: 14,
        fog: {type: 'none'},
        bloom: false,
      },
    });

    const dusk = parseMoodPreset('DUSK', catalog)!;
    const day = parseMoodPreset('day', catalog)!;
    const clean = parseMoodPreset('clean', catalog)!;
    const fogNone = parseMoodPreset('fog-none', catalog)!;
    assert(Boolean(dusk.roleOverrides?.['pendant']), 'snake_case role_overrides parsed & key trimmed/lowercased');
    assert(clean.bloom === null && 'bloom' in clean, 'explicit bloom: null preserved distinct from undefined');
    assert(clean.fog === null && 'fog' in clean, 'explicit fog: null preserved distinct from undefined');
    assert(day.bloom === undefined && day.fog === undefined, 'omitted bloom/fog remain undefined (inherit)');
    assert(fogNone.fog === null && fogNone.bloom === null, 'fog:{type:"none"} and bloom:false normalize to null');

    const base = {intensity: 1.5, color: [0.8, 0.85, 0.9] as const, decay: 2.0};
    const perLight = parseLightMoodOverrides({
      DAY: {intensity: 0},
      Dusk: {intensity: 2.4, color: '#ffca8a', decay: 1.3},
    });
    const warmRole = parseMoodColor('#ffd0a0')!;
    const warmLight = parseMoodColor('#ffca8a')!;

    // (a) No role / per-light override -> global lamp factor (0) & global decay (1.6)
    const rGlobal = resolveEffectiveLightForMood(base, 'unmatched', null, 'dusk', dusk, 0, 1.6);
    assert(
      rGlobal.intensity === 0 &&
        rGlobal.color[0] === 0.8 &&
        rGlobal.color[1] === 0.85 &&
        rGlobal.color[2] === 0.9 &&
        approx(rGlobal.decay!, 1.6),
      'global factor & decay applied when no role or per-light override matches',
    );

    // (b) roleOverrides[pendant] with intensityScale=2.0 multiplies baseline (1.5 -> 3.0), even when globalLampFactor=0!
    const rRole = resolveEffectiveLightForMood(base, 'PENDANT', null, 'dusk', dusk, 0, 1.6);
    assert(
      approx(rRole.intensity, 3.0) &&
        approx(rRole.color[0], warmRole[0]) &&
        approx(rRole.color[1], warmRole[1]) &&
        approx(rRole.color[2], warmRole[2]) &&
        approx(rRole.decay!, 1.4),
      `roleOverrides.intensityScale multiplies baseline directly (got ${rRole.intensity}, decay=${rRole.decay})`,
    );

    // (c) intensity overrides intensityScale within the same override
    const rAbs = resolveEffectiveLightForMood(base, 'sconce', null, 'dusk', dusk, 0.5, 1.6);
    assert(
      approx(rAbs.intensity, 1.75) && approx(rAbs.decay!, 1.2),
      'absolute intensity takes precedence over intensityScale',
    );

    // (d) Shorthand role alias 'interior' resolves to 'interior-lamp'
    const rAlias = resolveEffectiveLightForMood(base, 'interior', null, 'dusk', dusk, 1.0, null);
    assert(approx(rAlias.intensity, 0.75), 'shorthand role "interior" matches roleOverrides["interior-lamp"]');

    // (e) Per-light xr.moods overrides both global and roleOverrides
    const rPer = resolveEffectiveLightForMood(base, 'pendant', perLight, 'dusk', dusk, 0, 1.6);
    assert(
      approx(rPer.intensity, 2.4) &&
        approx(rPer.color[0], warmLight[0]) &&
        approx(rPer.color[1], warmLight[1]) &&
        approx(rPer.color[2], warmLight[2]) &&
        approx(rPer.decay!, 1.3),
      'per-light xr.moods wins over roleOverrides and global modifiers',
    );

    // (f) Explicit intensity: 0 is honored (not skipped by truthy check)
    const rZero = resolveEffectiveLightForMood(base, 'pendant', perLight, 'day', day, 1.0, null);
    assert(
      rZero.intensity === 0 &&
        rZero.color[0] === 0.8 &&
        rZero.color[1] === 0.85 &&
        rZero.color[2] === 0.9 &&
        rZero.decay === 2.0,
      'per-light intensity: 0 applied and un-overridden fields stay exact baseline',
    );

    // (g) Sky / Fog / Bloom merge + null suppression without mutating base
    const baseSky = {mode: 'atmospheric' as const, clouds: 0.1, iblNeutrality: 0.8, iblGroundLift: 0.05};
    const mSkyPartial = mergeMoodSky(baseSky, parseMoodSkyOverride({clouds: 0.65}));
    assert(
      mSkyPartial?.mode === 'atmospheric' &&
        approx(mSkyPartial.clouds!, 0.65) &&
        approx(mSkyPartial.iblNeutrality!, 0.8) &&
        approx(mSkyPartial.iblGroundLift!, 0.05) &&
        approx(baseSky.clouds, 0.1),
      'mergeMoodSky merges partial override without injecting mode or mutating baseline',
    );
    const mSkyRestored = mergeMoodSky(baseSky, day.sky);
    assert(approx(mSkyRestored!.clouds!, 0.1), 'mergeMoodSky with undefined restores baseline');

    const baseFog = {type: 'linear' as const, color: '#dbe8f2', near: 25, far: 200, autoMatchHorizon: true};
    const mFogPartial = mergeMoodFog(baseFog, dusk.fog);
    assert(
      mFogPartial?.type === 'linear' &&
        mFogPartial.color === '#222038' &&
        mFogPartial.near === 25 &&
        mFogPartial.far === 1800 &&
        !mFogPartial.autoMatchHorizon &&
        baseFog.far === 200,
      'mergeMoodFog merges partial color/far, clears autoMatchHorizon on explicit color, and keeps base immutable',
    );
    assert(mergeMoodFog(baseFog, clean.fog) === null, 'mergeMoodFog(base, null) suppresses fog');
    const mFogInherit = mergeMoodFog(baseFog, day.fog);
    assert(
      mFogInherit?.color === '#dbe8f2' && mFogInherit.far === 200 && mFogInherit.autoMatchHorizon === true,
      'mergeMoodFog(base, undefined) preserves baseline fog unchanged',
    );

    const baseBloom = {enabled: true as const, strength: 0.4, threshold: 0.85, radius: 0.4};
    const mBloomDusk = resolveMoodBloom(baseBloom, dusk.bloom);
    assert(
      mBloomDusk?.enabled === true &&
        approx(mBloomDusk.strength, 0.9) &&
        approx(mBloomDusk.threshold, 0.6) &&
        approx(mBloomDusk.radius, 0.4) &&
        approx(baseBloom.strength, 0.4),
      'resolveMoodBloom merges partial bloom override onto baseline without mutating baseline',
    );
    assert(resolveMoodBloom(baseBloom, clean.bloom) === null, 'resolveMoodBloom(base, null) disables bloom');
    assert(
      resolveMoodBloom(baseBloom, {enabled: false}) === null &&
        resolveMoodBloom(baseBloom, {strength: 0}) === null,
      'resolveMoodBloom disables on enabled:false or strength:0',
    );
    const mBloomInherit = resolveMoodBloom(baseBloom, day.bloom);
    assert(
      approx(mBloomInherit!.strength, 0.4) && approx(mBloomInherit!.threshold, 0.85),
      'resolveMoodBloom(base, undefined) restores exact baseline',
    );
  }

  // 2. Malformed / negative / NaN / prototype-pollution rejection
  {
    assert(
      parseMoodLightOverride({intensity: -1, intensityScale: Number.NaN, decay: Number.POSITIVE_INFINITY, color: 'not-hex'}) ===
        undefined,
      'parseMoodLightOverride rejects negative/NaN/Infinity/invalid color',
    );
    const clamped = parseMoodLightOverride({intensity: 0, decay: 9.5});
    assert(clamped?.intensity === 0 && clamped?.decay === 4, 'parseMoodLightOverride keeps 0 and clamps decay to 4');
    assert(parseMoodBloomOverride({strength: -0.5, threshold: Number.NaN}) === undefined, 'parseMoodBloomOverride rejects negative/NaN');
    assert(parseMoodFogOverride({type: 'bogus'}) === undefined, 'parseMoodFogOverride rejects unknown fog type');
    assert(parseMoodFogOverride({near: -10, far: Number.NaN}) === undefined, 'parseMoodFogOverride rejects negative/NaN fog');
    assert(parseMoodSkyOverride({mode: 'neon', clouds: -0.2}) === undefined, 'parseMoodSkyOverride rejects invalid mode/negative clouds');

    const hostileJson = JSON.parse(
      '{"__proto__":{"timeOfDay":1},"constructor":{"timeOfDay":2},"prototype":{"timeOfDay":3},"ok":{"roleOverrides":{"__proto__":{"intensity":9},"constructor":{"intensity":8},"prototype":{"intensity":7},"pendant":{"intensity":2}}}}',
    );
    const safeCat = parseMoodCatalog(hostileJson);
    assert(
      !Object.prototype.hasOwnProperty.call(safeCat, '__proto__') &&
        !Object.prototype.hasOwnProperty.call(safeCat, 'constructor') &&
        !Object.prototype.hasOwnProperty.call(safeCat, 'prototype') &&
        !Object.prototype.hasOwnProperty.call(safeCat['ok']!.roleOverrides!, '__proto__') &&
        !Object.prototype.hasOwnProperty.call(safeCat['ok']!.roleOverrides!, 'constructor') &&
        !Object.prototype.hasOwnProperty.call(safeCat['ok']!.roleOverrides!, 'prototype') &&
        safeCat['ok']!.roleOverrides!['pendant']!.intensity === 2 &&
        ({} as Record<string, unknown>)['intensity'] === undefined &&
        ({} as Record<string, unknown>)['timeOfDay'] === undefined,
      'parseMoodCatalog & parseRoleOverrides block __proto__/constructor/prototype pollution',
    );
    const hostileLightMoods = parseLightMoodOverrides(
      JSON.parse('{"__proto__":{"intensity":5},"constructor":{"intensity":5},"dusk":{"intensity":1.2}}'),
    );
    assert(
      !Object.prototype.hasOwnProperty.call(hostileLightMoods, '__proto__') &&
        !Object.prototype.hasOwnProperty.call(hostileLightMoods, 'constructor') &&
        approx(hostileLightMoods['dusk']!.intensity!, 1.2),
      'parseLightMoodOverrides blocks forbidden prototype keys',
    );
    assert(parseLightRoleFromXR({role: '__proto__'}) === null, 'parseLightRoleFromXR rejects __proto__');
  }

  // 3. Schema validation (no false TL2xx on valid P7b traits, catches invalid values)
  {
    const lightDiags = validateXRTraits(
      {role: 'pendant', moods: {day: {intensity: 0}, dusk: {intensity: 2.4, color: '#ffca8a', decay: 1.3}}},
      'KitchenPendant',
    );
    assert(lightDiags.length === 0, `valid light role+moods emits zero diagnostics (got ${JSON.stringify(lightDiags)})`);

    const sceneDiags = validateXRTraits(
      {
        sky: {mode: 'atmospheric'},
        fog: {type: 'linear', color: '#dbe8f2', near: 20, far: 150},
        bloom: {strength: 0.4},
        moods: {
          dusk: {
            roleOverrides: {pendant: {intensityScale: 2.0, color: '#ffd0a0', decay: 1.4}},
            bloom: {strength: 0.9},
            sky: {mode: 'twilight', clouds: 0.6},
            fog: null,
          },
          clean: {bloom: null, fog: {type: 'none'}},
        },
      },
      'Scene',
    );
    assert(sceneDiags.length === 0, `valid scene moods emits zero diagnostics (got ${JSON.stringify(sceneDiags)})`);

    const badDiags = validateXRTraits(
      {role: '', moods: {dusk: {intensity: -2, decay: 9, color: 'not-hex', roleOverrides: 'bad', bloom: 'nope'}}},
      'BadLight',
    );
    assert(badDiags.length >= 5 && badDiags.every((d) => d.code === 'TL202'), 'invalid mood/role values emit TL202 diagnostics');
  }

  // 4. GLB round-trip + hydration + USDA escaping + ThreeJsView day -> dusk -> day -> clean -> off zero-drift
  {
    const scene = new THREE.Scene();
    scene.userData.xr = {
      bloom: {strength: 0.4, threshold: 0.85, radius: 0.4},
      sky: {mode: 'atmospheric', clouds: 0.15, iblNeutrality: 0.7, iblGroundLift: 0.05},
      fog: {type: 'linear', color: '#dbe8f2', near: 20, far: 160},
      moods: {
        day: {timeOfDay: 12},
        dusk: {
          name: 'dusk',
          timeOfDay: 18.4,
          lampIntensityScale: 0.5,
          lightDecay: 1.6,
          roleOverrides: {
            pendant: {intensityScale: 2.0, color: '#ffd0a0', decay: 1.4},
          },
          bloom: {strength: 0.95, threshold: 0.55},
          sky: {mode: 'twilight', clouds: 0.65, iblNeutrality: 0.35, iblGroundLift: 0.2},
          fog: {type: 'linear', color: '#1f1c33', near: 12, far: 2400},
        },
        clean: {
          timeOfDay: 14,
          bloom: null,
          fog: null,
        },
        quoted: {
          name: 'evil"\n) def Xform "Injected',
          timeOfDay: 16,
        },
      },
    };

    const floor = new THREE.Mesh(
      new THREE.BoxGeometry(6, 0.2, 6),
      new THREE.MeshStandardMaterial({color: 0xcccccc}),
    );
    floor.name = 'Floor';

    const pendantA = new THREE.PointLight(0xffffff, 1.0, 12, 2.0);
    pendantA.name = 'PendantA';
    pendantA.position.set(-1, 2.5, 0);
    pendantA.userData.xr = {role: 'pendant'};

    const pendantB = new THREE.PointLight(0x88ccff, 1.5, 12, 1.75);
    pendantB.name = 'PendantB';
    pendantB.position.set(1, 2.5, 0);
    pendantB.userData.xr = {
      role: 'pendant',
      moods: {
        day: {intensity: 0},
        dusk: {intensity: 2.4, color: '#ffca8a', decay: 1.3},
      },
    };

    const fill = new THREE.PointLight(0xeeddcc, 0.8, 14, 1.9);
    fill.name = 'FillLamp';
    fill.position.set(0, 2.0, 2);
    fill.userData.xr = {role: 'fill'};

    scene.add(floor, pendantA, pendantB, fill);

    const glbBytes = sceneToGLB(scene);
    const glb = parseGLB(glbBytes);
    const exportedMoods = glb.gltf?.asset?.extras?.xr?.moods;
    assert(
      exportedMoods?.dusk?.roleOverrides?.pendant?.intensityScale === 2.0 &&
        exportedMoods?.dusk?.bloom?.strength === 0.95 &&
        exportedMoods?.dusk?.sky?.mode === 'twilight' &&
        exportedMoods?.dusk?.fog?.far === 2400 &&
        exportedMoods?.clean?.bloom === null &&
        exportedMoods?.clean?.fog === null,
      'sceneToGLB preserves roleOverrides, bloom (incl. null), sky, and fog (incl. null)',
    );
    const khrLights = glb.gltf?.extensions?.KHR_lights_punctual?.lights || [];
    const khrB = khrLights.find((l: any) => l.name === 'PendantB');
    assert(
      khrB?.extras?.xr?.role === 'pendant' &&
        khrB?.extras?.xr?.moods?.day?.intensity === 0 &&
        approx(khrB?.extras?.xr?.moods?.dusk?.intensity, 2.4) &&
        approx(khrB?.extras?.decay, 1.75),
      'sceneToGLB serializes light.userData.xr.{role,moods} and custom decay on KHR_lights_punctual',
    );

    // Hydration preserves light.userData.xr & decay
    const hydrated = hydrateGLBDataToThree(glb, THREE);
    const hydB = hydrated.lights.find((l: any) => l.name === 'PendantB');
    assert(
      hydB?.userData?.xr?.role === 'pendant' &&
        hydB?.userData?.xr?.moods?.dusk?.intensity === 2.4 &&
        approx(hydB?.decay, 1.75),
      'hydrateGLBDataToThree preserves light.userData.xr.{role,moods} and decay',
    );
    hydrated.dispose();

    // USDA serialization includes moodsJson and escapes malicious mood names via sanitizeUsdStringLiteral
    const usdzBytes = glbToUSDZ(glbBytes);
    const usdzText = new TextDecoder('latin1').decode(usdzBytes);
    assert(
      usdzText.includes('string moodsJson = "'),
      'glbToUSDZ writes Root customData.xr.moodsJson',
    );
    assert(
      !usdzText.includes('\n) def Xform "Injected'),
      'glbToUSDZ escapes mood string literals cleanly (zero USDA injection)',
    );

    // ThreeJsView zero-drift round-trip: day -> dusk -> day -> clean -> off
    const view = new ThreeJsView(makeMockHost(), makeMockCanvas(), {autoStart: false} as any);
    const fakePmrem = new THREE.Texture();
    (view as any).scene.environment = fakePmrem;
    (view as any).defaultEnvTarget = {texture: fakePmrem, dispose: () => {}};
    await view.loadGLBData(glb);

    const host = getSharedRegistry().lightingRuntimeHost!;
    const findLight = (name: string) =>
      ((view as any).sceneLightEntries as Array<any>).find((e) => e.light.name === name)?.light;
    const lA = findLight('PendantA');
    const lB = findLight('PendantB');
    const lF = findLight('FillLamp');
    assert(Boolean(lA && lB && lF), 'ThreeJsView loaded all 3 punctual lights');

    // Record exact baseline RGB / intensity / decay / camera.far / bloom before any mood switch
    const snapA = {i: lA.intensity, r: lA.color.r, g: lA.color.g, b: lA.color.b, d: lA.decay};
    const snapB = {i: lB.intensity, r: lB.color.r, g: lB.color.g, b: lB.color.b, d: lB.decay};
    const snapF = {i: lF.intensity, r: lF.color.r, g: lF.color.g, b: lF.color.b, d: lF.decay};
    const baseFar = (view as any).camera.far;
    const baseBloom = resolveViewerBloom(view as any);
    assert(
      approx(baseBloom?.strength ?? 0, 0.4) &&
        approx(baseBloom?.threshold ?? 0, 0.85) &&
        approx(baseBloom?.radius ?? 0, 0.4),
      'baseline resolveViewerBloom matches scene bloom {0.4, 0.85, 0.4}',
    );
    assert(approx(snapB.d, 1.75) && approx(snapF.d, 1.9), 'custom baseline decay loaded from GLB');

    // -> day
    view.setMood('day');
    assert(
      lA.intensity === snapA.i && lB.intensity === 0 && lF.intensity === snapF.i,
      `day mood sets PendantB=0 and keeps PendantA/Fill at baseline (${lA.intensity}, ${lB.intensity}, ${lF.intensity})`,
    );
    assert(
      (view as any).daylightSkyOptions?.mode === 'atmospheric' &&
        approx((view as any).daylightSkyOptions?.clouds ?? 0, 0.15) &&
        view.getFog()?.color === '#dbe8f2' &&
        view.getFog()?.far === 160,
      'day mood inherits baseline sky and fog',
    );

    // -> dusk
    view.setMood('dusk');
    const cRole = parseMoodColor('#ffd0a0')!;
    const cLight = parseMoodColor('#ffca8a')!;
    assert(
      approx(lA.intensity, 2.0) &&
        approx(lA.color.r, cRole[0]) &&
        approx(lA.color.g, cRole[1]) &&
        approx(lA.color.b, cRole[2]) &&
        approx(lA.decay, 1.4),
      `dusk applies roleOverrides.pendant to PendantA (i=${lA.intensity}, d=${lA.decay})`,
    );
    assert(
      approx(lB.intensity, 2.4) &&
        approx(lB.color.r, cLight[0]) &&
        approx(lB.color.g, cLight[1]) &&
        approx(lB.color.b, cLight[2]) &&
        approx(lB.decay, 1.3),
      `dusk applies per-light xr.moods.dusk to PendantB (i=${lB.intensity}, d=${lB.decay})`,
    );
    assert(
      approx(lF.intensity, 0.4) &&
        lF.color.r === snapF.r &&
        lF.color.g === snapF.g &&
        lF.color.b === snapF.b &&
        approx(lF.decay, 1.6),
      `dusk applies global lampIntensityScale & lightDecay to FillLamp (i=${lF.intensity}, d=${lF.decay})`,
    );
    const duskBloom = resolveViewerBloom(view as any);
    const duskBloomHost = host.getEffectiveBloom?.(view);
    assert(
      approx(duskBloom?.strength ?? 0, 0.95) &&
        approx(duskBloom?.threshold ?? 0, 0.55) &&
        approx(duskBloom?.radius ?? 0, 0.4) &&
        approx(duskBloomHost?.strength ?? 0, 0.95),
      'dusk merges bloom override {0.95, 0.55, 0.4}',
    );
    assert(
      (view as any).daylightSkyOptions?.mode === 'twilight' &&
        approx((view as any).daylightSkyOptions?.clouds ?? 0, 0.65) &&
        approx((view as any).daylightSkyOptions?.iblNeutrality ?? 0, 0.35) &&
        approx((view as any).daylightSkyOptions?.iblGroundLift ?? 0, 0.2),
      'dusk applies layered sky override',
    );
    assert(
      view.getFog()?.color === '#1f1c33' &&
        view.getFog()?.far === 2400 &&
        (view as any).camera.far >= 3000,
      `dusk applies fog override and expands camera.far (got ${(view as any).camera.far})`,
    );

    // -> day again (zero drift!)
    view.setMood('day');
    assert(
      lA.intensity === snapA.i &&
        lA.color.r === snapA.r &&
        lA.color.g === snapA.g &&
        lA.color.b === snapA.b &&
        lA.decay === snapA.d &&
        lB.intensity === 0 &&
        lB.color.r === snapB.r &&
        lB.color.g === snapB.g &&
        lB.color.b === snapB.b &&
        lB.decay === snapB.d &&
        lF.intensity === snapF.i &&
        lF.color.r === snapF.r &&
        lF.color.g === snapF.g &&
        lF.color.b === snapF.b &&
        lF.decay === snapF.d,
      'day -> dusk -> day restores bit-exact baseline intensity, RGB color, and decay',
    );
    const dayBloom = resolveViewerBloom(view as any);
    assert(
      dayBloom?.strength === baseBloom?.strength &&
        dayBloom?.threshold === baseBloom?.threshold &&
        dayBloom?.radius === baseBloom?.radius &&
        (view as any).daylightSkyOptions?.mode === 'atmospheric' &&
        approx((view as any).daylightSkyOptions?.clouds ?? 0, 0.15) &&
        view.getFog()?.color === '#dbe8f2' &&
        view.getFog()?.far === 160 &&
        (view as any).camera.far === baseFar,
      'day -> dusk -> day restores exact baseline bloom, sky, fog, and camera.far',
    );

    // -> clean (explicit bloom: null & fog: null suppress!)
    view.setMood('clean');
    assert(
      resolveViewerBloom(view as any) === null &&
        host.getEffectiveBloom?.(view) === null &&
        view.getFog() === null &&
        (view as any).scene.fog === null &&
        (view as any).camera.far === baseFar,
      'explicit bloom: null & fog: null suppress bloom and fog cleanly',
    );

    // -> off (restores every light including PendantB=1.5 + baseline bloom/sky/fog!)
    view.setMood('off');
    assert(
      lA.intensity === snapA.i &&
        lB.intensity === snapB.i &&
        lB.color.r === snapB.r &&
        lB.color.g === snapB.g &&
        lB.color.b === snapB.b &&
        lB.decay === snapB.d &&
        lF.intensity === snapF.i &&
        lF.decay === snapF.d &&
        approx(resolveViewerBloom(view as any)?.strength ?? 0, 0.4) &&
        view.getFog()?.color === '#dbe8f2' &&
        view.getFog()?.far === 160 &&
        (view as any).camera.far === baseFar,
      'setMood("off") restores bit-exact baseline lights, bloom, fog, and camera.far',
    );
    view.dispose();
  }

  // 5. Scene with NO baseline fog/sky: dusk adds fog (far=2000) -> off restores fog=null & base camera.far
  {
    const scene = new THREE.Scene();
    scene.userData.xr = {
      moods: {
        dusk: {
          timeOfDay: 18.5,
          fog: {type: 'linear', color: '#102030', near: 10, far: 2000},
          bloom: {strength: 0.7, threshold: 0.5, radius: 0.6},
        },
      },
    };
    const lamp = new THREE.PointLight(0x44aa88, 1.25, 10, 2.0);
    lamp.name = 'Solo';
    lamp.userData.xr = {moods: {dusk: {color: '#ff2200', intensity: 3.0, decay: 1.1}}};
    scene.add(new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2)), lamp);
    const glb = parseGLB(sceneToGLB(scene));
    const view = new ThreeJsView(makeMockHost(), makeMockCanvas(), {autoStart: false} as any);
    await view.loadGLBData(glb);
    const solo = (view as any).sceneLightEntries[0].light;
    const orig = {i: solo.intensity, r: solo.color.r, g: solo.color.g, b: solo.color.b, d: solo.decay};
    const origFar = (view as any).camera.far;
    assert(view.getFog() === null && resolveViewerBloom(view as any) === null, 'starts with null fog & null bloom');

    view.setMood('dusk');
    assert(
      view.getFog()?.far === 2000 &&
        (view as any).camera.far === 2500 &&
        approx(resolveViewerBloom(view as any)?.strength ?? 0, 0.7) &&
        approx(solo.intensity, 3.0) &&
        approx(solo.decay, 1.1),
      'dusk enables fog, camera.far, bloom, and per-light color/intensity/decay',
    );

    view.setMood('off');
    assert(
      view.getFog() === null &&
        (view as any).scene.fog === null &&
        (view as any).camera.far === origFar &&
        resolveViewerBloom(view as any) === null &&
        solo.intensity === orig.i &&
        solo.color.r === orig.r &&
        solo.color.g === orig.g &&
        solo.color.b === orig.b &&
        solo.decay === orig.d,
      'deactivateDaylight restores null fog, original camera.far, null bloom, and bit-exact light RGB/intensity/decay',
    );
    view.dispose();
  }

  // 6. Audit regressions (P1-1..P1-7 & P2s)
  {
    const makeJsonGlb = (gltf: Record<string, unknown>): Uint8Array => {
      const raw = new TextEncoder().encode(JSON.stringify(gltf));
      const pad = (4 - (raw.length % 4)) % 4;
      const buf = new Uint8Array(20 + raw.length + pad);
      const dv = new DataView(buf.buffer);
      dv.setUint32(0, 0x46546c67, true);
      dv.setUint32(4, 2, true);
      dv.setUint32(8, buf.length, true);
      dv.setUint32(12, raw.length + pad, true);
      dv.setUint32(16, 0x4e4f534a, true);
      buf.set(raw, 20);
      for (let i = 0; i < pad; i++) buf[20 + raw.length + i] = 0x20;
      return buf;
    };

    // P2: disabled baseline bloom does not leak strength into partial override
    const disBloom = resolveMoodBloom(
      {enabled: false, strength: 2.5, threshold: 0.2, radius: 1.5},
      {enabled: true},
    );
    assert(
      disBloom !== null &&
        approx(disBloom.strength, 0.35) &&
        approx(disBloom.threshold, 0.8) &&
        approx(disBloom.radius, 0.5),
      'P2: disabled baseline bloom defaults to 0.35/0.8/0.5 on partial override',
    );

    // P2: exact normalized key beats alias in unnormalized roleOverrides map
    const exactRole = resolveEffectiveLightForMood(
      {intensity: 1, color: [1, 1, 1], decay: 2},
      'interior',
      null,
      'dusk',
      {
        name: 'dusk',
        roleOverrides: {
          'interior-lamp': {intensity: 1.0},
          ' Interior ': {intensity: 5.0},
        },
      },
      1,
      null,
    );
    assert(approx(exactRole.intensity, 5.0), 'P2: exact normalized role key beats alias');

    // P2: normFogHex rejects non-numeric array elements (e.g. [null, "", false]); fog {type: null} rejected
    assert(
      parseMoodFogOverride({color: [null, '', false]}) === undefined &&
        parseMoodFogOverride({type: null, far: 100}) === undefined &&
        parseMoodFogOverride({autoMatchHorizon: null, auto_match_horizon: true})?.autoMatchHorizon === true,
      'P2: normFogHex rejects non-number arrays, type:null rejected, null camelCase falls back to snake_case',
    );

    // P1-2: catalog key & custom display name both resolve (catalog key takes priority)
    const namedPreset = {name: 'Warm Evening', timeOfDay: 18.4};
    const rCatKey = resolveEffectiveLightForMood(
      {intensity: 1, color: [1, 1, 1], decay: 2},
      null,
      {dusk: {intensity: 2.2}, 'warm-evening': {intensity: 4.4}},
      'dusk',
      namedPreset,
      0,
      null,
    );
    const rDispName = resolveEffectiveLightForMood(
      {intensity: 1, color: [1, 1, 1], decay: 2},
      null,
      {'warm-evening': {intensity: 3.3}},
      'dusk',
      namedPreset,
      0,
      null,
    );
    assert(
      approx(rCatKey.intensity, 2.2) && approx(rDispName.intensity, 3.3),
      'P1-2: per-light xr.moods matches catalog key first, falling back to preset.name',
    );

    // P1-5: parseRawLightingFromXR recognizes canonical xr.role (not custom roles)
    assert(
      parseRawLightingFromXR({role: 'interior'})?.role === 'interior-lamp' &&
        parseRawLightingFromXR({role: 'sun'})?.role === 'sun' &&
        parseRawLightingFromXR({role: 'pendant'}) === null,
      'P1-5: parseRawLightingFromXR recognizes canonical xr.role and ignores custom roles',
    );

    // P1-6: glb-utils deep-merges node.extras.xr.moods + KHR light.extras.xr.moods, and USDA deep-merges asset+scene moods
    const mergeGlbBytes = makeJsonGlb({
      asset: {
        version: '2.0',
        extras: {
          xr: {
            bloom: {strength: 0.8},
            moods: {
              dawn: {timeOfDay: 6.5},
              dusk: {timeOfDay: 18.0},
            },
          },
        },
      },
      extensionsUsed: ['KHR_lights_punctual'],
      scene: 0,
      scenes: [
        {
          nodes: [0],
          extras: {
            xr: {
              bloom: null,
              moods: {
                Dusk: {timeOfDay: 19.25, name: 'Warm Evening', lampIntensityScale: 0, lightDecay: 1.1, bloom: {strength: 0.9}, roleOverrides: {pendant: {intensity: 4.0}}},
              },
            },
          },
        },
      ],
      extensions: {
        KHR_lights_punctual: {
          lights: [
            {
              name: 'MergedLamp',
              type: 'point',
              intensity: 1.5,
              extras: {xr: {moods: {dusk: {intensity: 2.5}}}},
            },
          ],
        },
      },
      nodes: [
        {
          name: 'MergedLamp',
          extensions: {KHR_lights_punctual: {light: 0}},
          extras: {xr: {role: 'pendant', moods: {day: {intensity: 0}, dusk: {intensity: 9.9}}}},
        },
      ],
    });
    const mergedParsed = parseGLB(mergeGlbBytes);
    const mergedLightMoods = (extractKhrLights(mergedParsed.gltf)[0]?.xr as any)?.moods;
    assert(
      mergedLightMoods?.day?.intensity === 0 && mergedLightMoods?.dusk?.intensity === 2.5,
      'P1-6: extractKhrLights deep-merges node & KHR light xr.moods (KHR wins on conflict)',
    );
    const mergeUsdzText = new TextDecoder('latin1').decode(glbToUSDZ(mergeGlbBytes));
    assert(
      mergeUsdzText.includes('string moodsJson = "') &&
        mergeUsdzText.includes('dawn') &&
        mergeUsdzText.includes('Dusk'),
      'P1-6: USDA __usdaXr deep-merges asset & scene moods',
    );

    // P1-1, P1-2, P1-3, P1-4, P1-5, P1-7 end-to-end in ThreeJsView
    const hostAttrs: Record<string, string | null> = {};
    const view = new ThreeJsView(makeMockHost(hostAttrs), makeMockCanvas(), {autoStart: false} as any);
    const lightingHost = getSharedRegistry().lightingRuntimeHost!;
    await view.loadGLBData(mergedParsed);
    // OOB (99) & non-integer (1.5) scene index fall back to 0; scene bloom: null suppresses asset bloom: 0.8
    for (const badIdx of [99, 1.5, -1]) {
      (view as any).gltf.scene = badIdx;
      lightingHost.onLoadModel(view, (view as any).gltfRoot, THREE);
      assert(
        resolveViewerBloom(view as any) === null && lightingHost.getEffectiveBloom?.(view) === null,
        `P1-7: scene=${badIdx} falls back to 0 and scene bloom:null suppresses asset bloom`,
      );
    }
    // Asset bloom fallback when scene lacks "bloom" key
    (view as any).gltf.scenes[0].extras.xr = {
      moods: (view as any).gltf.scenes[0].extras.xr.moods,
    };
    lightingHost.onLoadModel(view, (view as any).gltfRoot, THREE);
    assert(
      approx(resolveViewerBloom(view as any)?.strength ?? 0, 0.8) &&
        approx(lightingHost.getEffectiveBloom?.(view)?.strength ?? 0, 0.8),
      'P1-7: asset.extras.xr.bloom used as fallback when scene omits bloom key',
    );
    // Scene "Dusk" overrides asset "dusk" + per-light catalog key "dusk" matches even with name "Warm Evening"
    view.setMood('dusk');
    const mergedLightObj = (view as any).sceneLightEntries[0].light;
    assert(
      approx(mergedLightObj.intensity, 2.5) &&
        approx(resolveViewerBloom(view as any)?.strength ?? 0, 0.9) &&
        approx(lightingHost.getEffectiveBloom?.(view)?.strength ?? 0, 0.9),
      'P1-1/P1-2: scene "Dusk" overrides asset "dusk" and catalog key matches per-light xr.moods',
    );
    // P1-4: explicit host bloom disable ("false", "-1", "bad") blocks mood bloom in BOTH APIs + updates live
    for (const bad of ['false', '0', 'none', '-1', 'bad']) {
      hostAttrs['bloom'] = bad;
      view.setMood('dusk');
      assert(
        resolveViewerBloom(view as any) === null && lightingHost.getEffectiveBloom?.(view) === null,
        `P1-4: host bloom="${bad}" disables mood bloom in resolveViewerBloom & getEffectiveBloom`,
      );
    }
    delete hostAttrs['bloom'];
    view.setMood('dusk');
    assert(
      approx(resolveViewerBloom(view as any)?.strength ?? 0, 0.9) &&
        approx(lightingHost.getEffectiveBloom?.(view)?.strength ?? 0, 0.9),
      'P1-4: removing host bloom disable live restores mood bloom (no stale latch)',
    );
    view.dispose();

    // P1-3: duplicate light names do NOT bleed traits across distinct nodeObjects + P1-5: xr.role='sun' skips decay
    const dupScene = new THREE.Scene();
    dupScene.userData.xr = {
      moods: {
        dusk: {
          timeOfDay: 18.4,
          lampIntensityScale: 0,
          lightDecay: 1.1,
          roleOverrides: {pendant: {intensity: 4.5, decay: 1.4}},
        },
      },
    };
    const dupA = new THREE.PointLight(0xffffff, 1.0, 10, 2.0);
    dupA.name = 'DupLamp';
    dupA.userData.xr = {role: 'pendant'};
    const dupB = new THREE.PointLight(0xffffff, 1.0, 10, 2.0);
    dupB.name = 'DupLamp';
    const sunPt = new THREE.PointLight(0xffffff, 2.0, 10, 2.0);
    sunPt.name = 'KeySun';
    sunPt.userData.xr = {role: 'sun'};
    dupScene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1)), dupA, dupB, sunPt);
    const dupView = new ThreeJsView(makeMockHost(), makeMockCanvas(), {autoStart: false} as any);
    await dupView.loadGLBData(parseGLB(sceneToGLB(dupScene)));
    const dupEntries = (dupView as any).sceneLightEntries as Array<{light: any}>;
    // Force identical runtime .name (GLTFLoader suffix-dedupes to DupLamp_2) to exercise boundByObj isolation
    const dupLights = dupEntries
      .filter((e) => e.light.name === 'DupLamp' || e.light.userData?.name === 'DupLamp')
      .map((e) => e.light);
    for (const l of dupLights) l.name = 'DupLamp';
    getSharedRegistry().lightingRuntimeHost!.onLoadModel(dupView, (dupView as any).gltfRoot, THREE);
    dupView.setMood('dusk');
    const sunLight = dupEntries.find((e) => e.light.name === 'KeySun')?.light;
    const dupIntensities = dupLights.map((l) => l.intensity).sort((a, b) => a - b);
    assert(
      dupLights.length === 2 && approx(dupIntensities[0], 0) && approx(dupIntensities[1], 4.5),
      'P1-3: duplicate-named light without xr does not inherit sibling role override (boundByObj)',
    );
    // Also exercise AMBIG name-fallback guard when nodeObjects is empty and userData.xr is absent
    const plainDup = dupLights.find((l) => !l.userData?.xr);
    const taggedDup = dupLights.find((l) => Boolean(l.userData?.xr));
    (dupView as any).nodeObjects = [];
    const savedXr = taggedDup?.userData?.xr;
    if (taggedDup) delete taggedDup.userData.xr;
    dupView.setMood('off');
    getSharedRegistry().lightingRuntimeHost!.onLoadModel(dupView, (dupView as any).gltfRoot, THREE);
    dupView.setMood('dusk');
    assert(
      plainDup && approx(plainDup.intensity, 0),
      'P1-3: duplicate light name is marked ambiguous when falling back by name (no trait bleed)',
    );
    if (taggedDup && savedXr) taggedDup.userData.xr = savedXr;
    assert(
      sunLight && approx(sunLight.decay, 2.0),
      'P1-5: xr.role="sun" does not receive mood lightDecay',
    );
    dupView.dispose();
  }

  console.log(`=== P7b Richer Moods tests: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
