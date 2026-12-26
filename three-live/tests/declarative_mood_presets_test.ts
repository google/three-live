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
  evaluateDaylightState,
  evaluateMaterialEnvIntensity,
  parseMoodCatalog,
  parseMoodColor,
  parseMoodPreset,
} from '../src/daylight';
import {parseGLB} from '../src/glb-utils';
import {installLightingRuntime} from '../src/lighting-runtime';
import {getSharedRegistry} from '../src/plugin';
import {sceneToGLB} from '../src/three-convert';
import {ThreeJsView} from '../src/three-js-view';
import {ThreeLiveElement} from '../src/three-live-element';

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

function makeMockHost() {
  return {
    getAttribute: () => null,
    hasAttribute: () => false,
    setAttribute: () => {},
    removeAttribute: () => {},
    dispatchEvent: () => true,
    getBoundingClientRect: () => ({width: 640, height: 480}),
    appendChild: () => {},
    prepend: () => {},
  } as unknown as HTMLElement;
}

async function run(): Promise<void> {
  console.log('=== Testing Declarative Mood Presets (Web Parity) ===');

  // 1. Color & catalog parsing
  {
    const cHex = parseMoodColor('#c46438');
    assert(
      cHex && cHex[0] > 0.5 && cHex[1] > 0.1 && cHex[2] < 0.06,
      `parseMoodColor converts #c46438 sRGB -> linear (${cHex?.map((v) => v.toFixed(3)).join(',')})`,
    );
    const cShort = parseMoodColor('#f80');
    assert(
      cShort && Math.abs(cShort[0] - 1) < 1e-4 && cShort[2] === 0,
      'parseMoodColor supports 3-digit hex #f80',
    );
    const cArr = parseMoodColor([0.9, 0.4, 0.2]);
    assert(
      cArr && Math.abs(cArr[0] - 0.9) < 1e-6 && Math.abs(cArr[2] - 0.2) < 1e-6,
      'parseMoodColor supports linear [r,g,b] tuples',
    );
    assert(parseMoodColor('not-a-color') === undefined, 'parseMoodColor rejects invalid strings');

    const cat = parseMoodCatalog({
      dusk: {
        timeOfDay: 18.4,
        skyHorizonColor: '#c46438',
        bounceOff: true,
        lightDecay: 1.5,
        lampIntensityScale: 1.8,
        emissiveScale: 1.5,
        glassEnvAttenuation: 0.25,
        exposure: 1.15,
      },
      off: {timeOfDay: 12},
    });
    assert(
      Boolean(cat['dusk']) && !cat['off'],
      'parseMoodCatalog normalizes valid moods and ignores reserved "off"',
    );

    const fromCat = parseMoodPreset('DUSK', cat);
    assert(
      fromCat?.timeOfDay === 18.4 &&
        fromCat?.bounceOff === true &&
        fromCat?.lightDecay === 1.5 &&
        fromCat?.glassEnvAttenuation === 0.25,
      'parseMoodPreset resolves scene-authored preset case-insensitively',
    );
    const fromDay = parseMoodPreset('day');
    assert(fromDay?.timeOfDay === 12.0, 'parseMoodPreset supports built-in "day" alias');
    const fromJson = parseMoodPreset(
      JSON.stringify({timeOfDay: 'dusk', bounceOff: true, glassEnvAttenuation: 0.3}),
    );
    assert(
      fromJson?.timeOfDay === 18.25 &&
        fromJson?.bounceOff === true &&
        Math.abs((fromJson?.glassEnvAttenuation ?? 0) - 0.3) < 1e-6,
      'parseMoodPreset parses inline JSON mood overrides',
    );
    assert(parseMoodPreset('off', cat) === null, 'parseMoodPreset returns null for "off"');
  }

  // 2. evaluateDaylightState & evaluateMaterialEnvIntensity with mood overrides
  {
    const preset = parseMoodPreset(
      JSON.stringify({
        timeOfDay: 18.4,
        sunColor: [1.0, 0.45, 0.2],
        skyHorizonColor: '#c46438',
        bounceOff: true,
        lightDecay: 1.5,
        lampIntensityScale: 1.8,
        emissiveScale: 1.5,
        glassEnvAttenuation: 0.25,
        exposure: 1.15,
      }),
    )!;
    const state = evaluateDaylightState(12.0, 145, preset);
    assert(
      Math.abs(state.hour - 18.4) < 1e-6 &&
        state.bounceOff === true &&
        state.hemisphereIntensity === 0 &&
        state.groundColor[0] === 0 &&
        state.groundColor[1] === 0 &&
        state.groundColor[2] === 0 &&
        Math.abs(state.sunColor[1] - 0.45) < 1e-6 &&
        state.lightDecay === 1.5 &&
        Math.abs(state.lampIntensityScale - 1.8) < 1e-6 &&
        Math.abs(state.emissiveScale - 1.5) < 1e-6 &&
        Math.abs(state.glassEnvAttenuation - 0.25) < 1e-6 &&
        Math.abs((state.exposure ?? 0) - 1.15) < 1e-6,
      'evaluateDaylightState applies all custom mood overrides accurately',
    );

    const fullGlass = evaluateMaterialEnvIntensity(true, 0, 0.03, 1.0, 1.0, 1.45, null, 0.6, 1.0)!;
    const attenGlass = evaluateMaterialEnvIntensity(true, 0, 0.03, 1.0, 1.0, 1.45, null, 0.6, 0.25)!;
    assert(
      Math.abs(attenGlass - fullGlass * 0.25) < 1e-5,
      `evaluateMaterialEnvIntensity scales clearcoat glass by glassEnvAttenuation (${attenGlass.toFixed(3)} vs ${fullGlass.toFixed(3)})`,
    );
  }

  // 3. GLB round-trip of scene.userData.xr.moods -> ThreeJsView.setMood() & restore on 'off'
  {
    const scene = new THREE.Scene();
    scene.userData.xr = {
      moods: {
        dusk: {
          timeOfDay: 18.4,
          skyHorizonColor: '#c46438',
          bounceOff: true,
          lightDecay: 1.5,
          lampIntensityScale: 1.8,
          emissiveScale: 1.5,
          glassEnvAttenuation: 0.25,
          exposure: 1.15,
        },
        cozy: {
          timeOfDay: 'night',
          bounceOff: false,
          hemisphereIntensity: 0.35,
        },
      },
    };
    const glassMat = new THREE.MeshPhysicalMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.3,
      roughness: 0.03,
      clearcoat: 1.0,
    });
    glassMat.userData.envMapIntensity = 1.45;
    const windowMesh = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 0.05), glassMat);
    windowMesh.name = 'LivingRoomWindow';

    const lampMesh = new THREE.Mesh(
      new THREE.SphereGeometry(0.15, 8, 8),
      new THREE.MeshStandardMaterial({
        color: 0xfff0d0,
        emissive: 0xffc870,
        emissiveIntensity: 0.5,
      }),
    );
    lampMesh.name = 'PendantShade';
    lampMesh.userData.xr = {emissiveRole: 'interior', emissivePeak: 2.0};

    const lampLight = new THREE.PointLight(0xffcf90, 2.0, 10, 2.0);
    lampLight.position.set(0, 2.4, 0);
    lampLight.userData.xr = {lightRole: 'interior', targetMesh: 'PendantShade', emissivePeak: 2.0};
    scene.add(windowMesh, lampMesh, lampLight);

    const glb = parseGLB(sceneToGLB(scene));
    assert(
      Boolean(glb.gltf?.asset?.extras?.xr?.moods?.dusk),
      'sceneToGLB serializes scene.userData.xr.moods to gltf.asset.extras.xr.moods',
    );

    const view = new ThreeJsView(makeMockHost(), makeMockCanvas(), {
      autoStart: false,
      mood: 'dusk',
    } as any);
    // Attach synthetic PMREM texture so applyDefaultEnvBalance runs in headless Node test.
    const fakePmrem = new THREE.Texture();
    (view as any).scene.environment = fakePmrem;
    (view as any).defaultEnvTarget = {texture: fakePmrem, dispose: () => {}};
    await view.loadGLBData(glb);

    assert(
      view.getAvailableMoods().includes('cozy') && view.getMood() === 'dusk',
      'ThreeJsView discovers scene-authored moods and applies pre-load mood="dusk"',
    );
    assert(
      (view as any).daylightHemi.intensity === 0,
      'bounceOff: true sets daylightHemi.intensity to 0',
    );
    const loadedLamp = (view as any).sceneLightEntries[0];
    assert(
      loadedLamp &&
        Math.abs((loadedLamp.light as any).decay - 1.5) < 1e-4 &&
        loadedLamp.light.intensity > loadedLamp.originalIntensity * 1.4,
      `dusk mood applies lightDecay=1.5 and lampIntensityScale=1.8 (decay=${(loadedLamp?.light as any)?.decay}, int=${loadedLamp?.light?.intensity?.toFixed(2)})`,
    );
    const loadedGlass = (view as any).meshObjects.find(
      (m: any) => m.name === 'LivingRoomWindow',
    )?.material;
    const duskGlassInt = loadedGlass?.envMapIntensity ?? -1;
    assert(
      duskGlassInt > 0 && duskGlassInt < 0.3,
      `dusk glassEnvAttenuation=0.25 attenuates clearcoat glass envMapIntensity (got ${duskGlassInt.toFixed(3)})`,
    );
    assert(
      Math.abs((view as any).renderer.toneMappingExposure - 1.15) < 1e-4,
      `dusk mood applies exposure=1.15 (got ${(view as any).renderer.toneMappingExposure})`,
    );

    // Swapping between two PMREM envMaps with the same mapping/type must not bump
    // material.version (needsUpdate = true), while changing mapping/type or detaching does.
    {
      const pmremA = new THREE.Texture();
      pmremA.mapping = 306 as THREE.Mapping; // CubeUVReflectionMapping
      const pmremB = new THREE.Texture();
      pmremB.mapping = 306 as THREE.Mapping; // CubeUVReflectionMapping
      const equirect = new THREE.Texture();
      equirect.mapping = 303 as THREE.Mapping; // EquirectangularReflectionMapping
      const prevSceneEnv = (view as any).scene.environment;
      const applyEnv = (tex: THREE.Texture | null, detach = false) => {
        (view as any).scene.environment = tex;
        (view as any).getLightingBridge().applyEnv(null, 1.0, detach, 0.25);
      };
      applyEnv(pmremA);
      const vAfterA = loadedGlass.version;
      assert(loadedGlass.envMap === pmremA, 'glass envMap bound to pmremA');
      applyEnv(pmremB);
      assert(
        loadedGlass.envMap === pmremB && loadedGlass.version === vAfterA,
        `same-mapping PMREM swap avoids needsUpdate (v ${vAfterA} -> ${loadedGlass.version})`,
      );
      applyEnv(equirect);
      assert(
        loadedGlass.envMap === equirect && loadedGlass.version === vAfterA + 1,
        `mapping change triggers needsUpdate (v ${vAfterA} -> ${loadedGlass.version})`,
      );
      const vAfterEq = loadedGlass.version;
      const cubeEq = new THREE.CubeTexture();
      cubeEq.mapping = 303 as THREE.Mapping;
      applyEnv(cubeEq);
      assert(
        loadedGlass.envMap === cubeEq && loadedGlass.version === vAfterEq + 1,
        `isCubeTexture flip triggers needsUpdate (v ${vAfterEq} -> ${loadedGlass.version})`,
      );
      const vAfterCube = loadedGlass.version;
      applyEnv(null, true);
      assert(
        loadedGlass.envMap === null && loadedGlass.version === vAfterCube + 1,
        `detach triggers needsUpdate (v ${vAfterCube} -> ${loadedGlass.version})`,
      );
      const vAfterDetach = loadedGlass.version;
      applyEnv(prevSceneEnv);
      assert(
        loadedGlass.envMap === prevSceneEnv && loadedGlass.version === vAfterDetach + 1,
        `null -> texture attach triggers needsUpdate (v ${vAfterDetach} -> ${loadedGlass.version})`,
      );
      pmremA.dispose();
      pmremB.dispose();
      equirect.dispose();
      cubeEq.dispose();
    }

    // Turning mood off restores original decay, intensity, and exposure cleanly
    view.setMood('off');
    assert(
      view.getMood() === null &&
        view.getTimeOfDay() === null &&
        Math.abs((loadedLamp.light as any).decay - loadedLamp.originalDecay) < 1e-4 &&
        Math.abs(loadedLamp.light.intensity - loadedLamp.originalIntensity) < 1e-4 &&
        Math.abs((view as any).renderer.toneMappingExposure - 1.0) < 0.35,
      'setMood("off") cleanly restores original punctual decay, intensity, and host exposure',
    );

    // Observed attribute check on ThreeLiveElement
    assert(
      ThreeLiveElement.observedAttributes.includes('mood'),
      'ThreeLiveElement.observedAttributes includes "mood"',
    );
    view.dispose();

    // 4. Lean viewer graceful no-op before lighting plugin loads + late-load activation after loadGLB
    const reg = getSharedRegistry();
    const savedHost = reg.lightingRuntimeHost;
    delete reg.lightingRuntimeHost;
    try {
      const leanView = new ThreeJsView(makeMockHost(), makeMockCanvas(), {
        autoStart: false,
      } as any);
      const fakeEnv = new THREE.Texture();
      (leanView as any).scene.environment = fakeEnv;
      (leanView as any).defaultEnvTarget = {texture: fakeEnv, dispose: () => {}};
      await leanView.loadGLBData(glb);

      // Static numeric exposure continues to work with zero lighting plugin
      leanView.setExposure(1.4);
      assert(
        Math.abs(leanView.getExposure() - 1.4) < 1e-5 &&
          !leanView.isAdaptiveExposureEnabled(),
        'lean viewer supports static numeric exposure without three-live/lighting',
      );

      // Mood, time-of-day, and exposure="auto" safely store pending state & no-op without throwing
      leanView.setExposure('auto');
      leanView.setMood('dusk');
      assert(
        leanView.getMood() === 'dusk' &&
          leanView.getTimeOfDay() === null &&
          !leanView.isAdaptiveExposureEnabled(),
        'lean viewer safely stores pending mood & auto-exposure without throwing when lighting plugin is absent',
      );

      // Verify idle viewer wakes up automatically when lighting plugin loads late
      (leanView as any).renderDirty = false;
      assert(
        (leanView as any).renderDirty === false,
        'idle lean viewer starts clean before late-load wakeup',
      );

      // Late-load lighting runtime AFTER construction and AFTER model load
      installLightingRuntime();
      assert(
        (leanView as any).renderDirty === true,
        'installLightingRuntime() automatically wakes idle ThreeJsView instances',
      );
      leanView.render();
      assert(
        leanView.isAdaptiveExposureEnabled(),
        'late-loaded three-live/lighting activates pending exposure="auto"',
      );
      assert(
        leanView.getAvailableMoods().includes('cozy') &&
          leanView.getTimeOfDay() !== null &&
          Math.abs(leanView.getTimeOfDay()! - 18.4) < 1e-4,
        'late-loaded three-live/lighting parses scene moods and activates pending mood="dusk"',
      );
      assert(
        (leanView as any).daylightHemi?.intensity === 0,
        'late-loaded three-live/lighting applies bounceOff: true from scene dusk mood',
      );
      leanView.dispose();

      // 5. Pending mood + time-of-day state edge cases across late-load
      // (a) setTimeOfDay('noon') -> setMood(null) -> late-load stays off
      delete reg.lightingRuntimeHost;
      const caseA = new ThreeJsView(makeMockHost(), makeMockCanvas(), {
        autoStart: false,
      } as any);
      caseA.setTimeOfDay('noon');
      caseA.setMood(null);
      installLightingRuntime();
      caseA.render();
      assert(
        caseA.getMood() === null && caseA.getTimeOfDay() === null,
        'late-load case (a): setTimeOfDay("noon") -> setMood(null) stays off',
      );
      caseA.dispose();

      // (b) mood="off" + time-of-day="noon" keeps noon
      delete reg.lightingRuntimeHost;
      const caseB = new ThreeJsView(makeMockHost(), makeMockCanvas(), {
        autoStart: false,
        mood: 'off',
        timeOfDay: 'noon',
      } as any);
      installLightingRuntime();
      caseB.render();
      assert(
        caseB.getMood() === null && caseB.getTimeOfDay() === 12,
        `late-load case (b): mood="off" + time-of-day="noon" keeps noon (got mood=${caseB.getMood()}, tod=${caseB.getTimeOfDay()})`,
      );
      caseB.dispose();

      // (c) setMood('dusk') -> setTimeOfDay('noon') -> late-load keeps dusk colors + noon time
      delete reg.lightingRuntimeHost;
      const caseC = new ThreeJsView(makeMockHost(), makeMockCanvas(), {
        autoStart: false,
      } as any);
      await caseC.loadGLBData(glb);
      caseC.setMood('dusk');
      caseC.setTimeOfDay('noon');
      installLightingRuntime();
      caseC.render();
      const presetC = caseC.getActiveMoodPreset();
      assert(
        caseC.getMood() === 'dusk' &&
          caseC.getTimeOfDay() === 12 &&
          presetC !== null &&
          presetC.timeOfDay === undefined &&
          presetC.bounceOff === true,
        `late-load case (c): setMood("dusk") -> setTimeOfDay("noon") keeps dusk colors + noon time (tod=${caseC.getTimeOfDay()}, presetTod=${presetC?.timeOfDay})`,
      );
      caseC.dispose();
    } finally {
      reg.lightingRuntimeHost = savedHost;
    }
  }

  // 10. Explicit timeOfDayEvent / time_of_day_event preserved alongside numeric timeOfDay
  {
    const oaklandSolar = {
      latitude: 37.846,
      longitude: -122.248,
      date: '2026-06-21',
      tzOffsetHours: -7,
      northYawDeg: 116.15,
    };
    const cat = parseMoodCatalog({
      sunset: {timeOfDay: 18.0, timeOfDayEvent: 'sunset'},
      dusk: {time_of_day: 18.3333, time_of_day_event: 'dusk'},
      eventOnly: {timeOfDayEvent: 'dusk'},
      invalidEvent: {timeOfDay: 18.0, timeOfDayEvent: 'not-a-solar-event'},
      pinnedNumeric: {name: 'dusk', timeOfDay: 18.3333},
    });
    assert(
      cat['sunset']?.timeOfDay === 18.0 && cat['sunset']?.timeOfDayEvent === 'sunset',
      `camelCase numeric timeOfDay + timeOfDayEvent preserved (${JSON.stringify(cat['sunset'])})`,
    );
    assert(
      Math.abs((cat['dusk']?.timeOfDay ?? 0) - 18.3333) < 1e-4 &&
        cat['dusk']?.timeOfDayEvent === 'dusk',
      `snake_case numeric time_of_day + time_of_day_event preserved (${JSON.stringify(cat['dusk'])})`,
    );
    assert(
      cat['eventonly']?.timeOfDayEvent === 'dusk' && typeof cat['eventonly']?.timeOfDay === 'number',
      `explicit timeOfDayEvent without timeOfDay populates fallback hour`,
    );
    assert(
      cat['invalidevent']?.timeOfDay === 18.0 && cat['invalidevent']?.timeOfDayEvent === undefined,
      `invalid timeOfDayEvent rejected while keeping numeric timeOfDay`,
    );
    assert(
      Math.abs((cat['pinnednumeric']?.timeOfDay ?? 0) - 18.3333) < 1e-4 &&
        cat['pinnednumeric']?.timeOfDayEvent === undefined,
      `numeric timeOfDay without timeOfDayEvent stays pinned even when name is dusk`,
    );

    const sunsetState = evaluateDaylightState(12, 145, cat['sunset'], oaklandSolar);
    assert(
      Math.abs(sunsetState.hour - 20.57) < 0.08 && Math.abs(sunsetState.elevationDeg - -0.833) < 0.5,
      `Oakland June 21 sunset resolves via timeOfDayEvent (~20.57h, -0.83 deg), got hour=${sunsetState.hour.toFixed(2)}, elev=${sunsetState.elevationDeg.toFixed(2)}`,
    );
    const duskState = evaluateDaylightState(12, 145, cat['dusk'], oaklandSolar);
    assert(
      Math.abs(duskState.hour - 21.09) < 0.08 && Math.abs(duskState.elevationDeg - -6.0) < 0.5,
      `Oakland June 21 dusk resolves via time_of_day_event (~21.09h, -6 deg), got hour=${duskState.hour.toFixed(2)}, elev=${duskState.elevationDeg.toFixed(2)}`,
    );
    const sunsetNoSolar = evaluateDaylightState(12, 145, cat['sunset'], null);
    assert(
      Math.abs(sunsetNoSolar.hour - 18.0) < 1e-4,
      `without solar coords, sunset falls back to numeric timeOfDay (18.0), got ${sunsetNoSolar.hour}`,
    );
    const pinnedState = evaluateDaylightState(12, 145, cat['pinnednumeric'], oaklandSolar);
    assert(
      Math.abs(pinnedState.hour - 18.3333) < 1e-4,
      `pinned numeric mood stays at 18.3333 even with solar coords, got ${pinnedState.hour}`,
    );
  }

  console.log(`=== Declarative Mood Presets tests: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
