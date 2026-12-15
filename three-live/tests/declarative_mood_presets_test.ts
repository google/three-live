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
import {sceneToGLB} from '../src/three-convert';
import {ThreeJsView} from '../src/three-js-view';
import {ThreeLiveElement} from '../src/three-live-element';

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
  }

  console.log(`=== Declarative Mood Presets tests: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
