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
import {evaluateDaylightState, evaluateMaterialEnvIntensity} from '../src/daylight';
import {parseGLB} from '../src/glb-utils';
import {
  installLightingRuntime,
  WEB_DAYLIGHT_HEMI_NO_PMREM_SCALE,
  WEB_DAYLIGHT_HEMI_WITH_PMREM_SCALE,
  WEB_DAYLIGHT_PMREM_ENV_SCALE,
  WEB_DAYLIGHT_SUN_SCALE,
} from '../src/lighting-runtime';
import {getSharedRegistry} from '../src/plugin';
import {sceneToGLB} from '../src/three-convert';
import {ThreeJsView} from '../src/three-js-view';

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

function makeMockCanvas(): HTMLCanvasElement {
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

function makeMockHost(): HTMLElement {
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

function makeMockPmrem() {
  let bakes = 0;
  let disposed = 0;
  const makeTarget = () => {
    bakes++;
    const tex = new THREE.Texture();
    tex.name = `mockSkyPmrem_${bakes}`;
    return {
      texture: tex,
      dispose() {
        disposed++;
      },
    };
  };
  return {
    pmrem: {
      fromEquirectangular: () => makeTarget(),
      fromScene: () => makeTarget(),
      dispose: () => {},
    },
    getBakes: () => bakes,
    getDisposed: () => disposed,
  };
}

function srgbByteToLinear(u8: number): number {
  const c = u8 / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function lumaRgb(rgb: readonly [number, number, number]): number {
  return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
}

/**
 * Integrates cosine-weighted hemisphere diffuse irradiance (E(N) / PI) directly
 * from the procedural equirectangular RGBA8 sky texture — matching Three.js
 * PMREM `getIBLIrradiance(N) / PI` for a matte Lambertian dielectric surface.
 */
function integrateEquirectDiffuseLuma(
  buf: Uint8Array,
  w: number,
  h: number,
  nx: number,
  ny: number,
  nz: number,
): number {
  let r = 0;
  let g = 0;
  let b = 0;
  let weightSum = 0;
  for (let y = 0; y < h; y++) {
    const lat = ((y + 0.5) / h - 0.5) * Math.PI;
    const dy = Math.sin(lat);
    const cLat = Math.cos(lat);
    for (let x = 0; x < w; x++) {
      // Match renderEquirectangularSkyRGBA (daylight.ts getSkyLonTrig): dx = cLat*cos(lon), dz = cLat*sin(lon).
      const lon = ((x + 0.5) / w - 0.5) * 2 * Math.PI;
      const dx = cLat * Math.cos(lon);
      const dz = cLat * Math.sin(lon);
      const ndotl = dx * nx + dy * ny + dz * nz;
      if (ndotl <= 0) continue;
      const wt = ndotl * cLat;
      const off = (y * w + x) * 4;
      r += srgbByteToLinear(buf[off]!) * wt;
      g += srgbByteToLinear(buf[off + 1]!) * wt;
      b += srgbByteToLinear(buf[off + 2]!) * wt;
      weightSum += wt;
    }
  }
  return weightSum > 0 ? lumaRgb([r / weightSum, g / weightSum, b / weightSum]) : 0;
}

async function run(): Promise<void> {
  console.log('=== Testing Web Daylight Contrast & Cross-Platform Radiometric Parity ===');

  // 0. Exported radiometric calibration constants
  assert(approx(WEB_DAYLIGHT_PMREM_ENV_SCALE, 0.45, 1e-9), 'WEB_DAYLIGHT_PMREM_ENV_SCALE === 0.45');
  assert(
    approx(WEB_DAYLIGHT_HEMI_WITH_PMREM_SCALE, 0.2, 1e-9),
    'WEB_DAYLIGHT_HEMI_WITH_PMREM_SCALE === 0.20',
  );
  assert(
    approx(WEB_DAYLIGHT_HEMI_NO_PMREM_SCALE, 0.55, 1e-9),
    'WEB_DAYLIGHT_HEMI_NO_PMREM_SCALE === 0.55',
  );
  assert(approx(WEB_DAYLIGHT_SUN_SCALE, 1.15, 1e-9), 'WEB_DAYLIGHT_SUN_SCALE === 1.15');

  // 1. Clear midday (time-of-day="12", sky="atmospheric") & afternoon (16:00) with procedural sky PMREM
  {
    const view = new ThreeJsView(makeMockHost(), makeMockCanvas(), {
      autoStart: false,
    } as any);
    const mock = makeMockPmrem();
    (view as any).pmremGenerator = mock.pmrem;
    view.setSkyConfig({sky: 'atmospheric'});
    view.setTimeOfDay(12);

    const noonState = evaluateDaylightState(12, 145);
    const envTarget = (view as any).daylightEnvTarget;
    const sun = (view as any).daylightSun as THREE.DirectionalLight;
    const hemi = (view as any).daylightHemi as THREE.HemisphereLight;
    const scene = (view as any).scene as THREE.Scene;

    assert(
      Boolean(envTarget) && scene.environment === envTarget.texture,
      'midday daylight bakes and attaches procedural sky PMREM synchronously',
    );
    assert(
      approx(scene.environmentIntensity, noonState.ambientIntensity * WEB_DAYLIGHT_PMREM_ENV_SCALE),
      `midday environmentIntensity calibrated to 0.45x ambientIntensity (got ${scene.environmentIntensity.toFixed(4)})`,
    );
    assert(
      approx(hemi.intensity, noonState.hemisphereIntensity * WEB_DAYLIGHT_HEMI_WITH_PMREM_SCALE),
      `midday daylightHemi.intensity calibrated to 0.20x hemisphereIntensity (got ${hemi.intensity.toFixed(4)})`,
    );
    assert(
      approx(sun.intensity, noonState.sunIntensity * WEB_DAYLIGHT_SUN_SCALE),
      `midday daylightSun.intensity calibrated to 1.15x sunIntensity (got ${sun.intensity.toFixed(4)})`,
    );

    // Physical diffuse radiometry on horizontal ground at midday (75 deg sun)
    const skyTex = ((view as any).daylightSkyMat as THREE.MeshBasicMaterial).map as THREE.DataTexture;
    const skyBuf = skyTex.image.data as Uint8Array;
    const skyW = skyTex.image.width as number;
    const skyH = skyTex.image.height as number;
    const pmremUp = integrateEquirectDiffuseLuma(skyBuf, skyW, skyH, 0, 1, 0);
    const skyLuma = lumaRgb([hemi.color.r, hemi.color.g, hemi.color.b]);
    const sunLuma = lumaRgb([sun.color.r, sun.color.g, sun.color.b]);
    const hemiUp = (skyLuma * hemi.intensity) / Math.PI;
    const sunUp = (0.96 / Math.PI) * sun.intensity * sunLuma * Math.max(0, noonState.lightDirection[1]);
    const groundShaded = pmremUp * scene.environmentIntensity + hemiUp;
    const groundLit = groundShaded + sunUp;
    const groundContrast = groundLit / groundShaded;
    const legacyGroundShaded =
      pmremUp * noonState.ambientIntensity + (skyLuma * noonState.hemisphereIntensity) / Math.PI;
    const legacyGroundContrast =
      (legacyGroundShaded +
        (0.96 / Math.PI) * noonState.sunIntensity * sunLuma * Math.max(0, noonState.lightDirection[1])) /
      legacyGroundShaded;
    assert(
      groundContrast >= 3.0 && groundContrast <= 5.5 && legacyGroundContrast < 2.2,
      `midday clear-sky ground lit/shadow contrast improved from ${legacyGroundContrast.toFixed(2)}:1 to ${groundContrast.toFixed(2)}:1 (target >= 3.0:1)`,
    );

    // Mid-afternoon (~37 deg sun) vertical wall sunlit vs opposite shaded wall
    view.setTimeOfDay(16.0);
    const aftState = evaluateDaylightState(16.0, 145);
    const host = getSharedRegistry().lightingRuntimeHost!;
    host.flushIbl?.(view);
    const aftSkyBuf = (((view as any).daylightSkyMat as THREE.MeshBasicMaterial).map as THREE.DataTexture)
      .image.data as Uint8Array;
    const ld = aftState.lightDirection;
    const horizLen = Math.hypot(ld[0], ld[2]) || 1;
    const wallSunN: [number, number, number] = [ld[0] / horizLen, 0, ld[2] / horizLen];
    const wallOppN: [number, number, number] = [-wallSunN[0], 0, -wallSunN[2]];
    const pmremWallLit = integrateEquirectDiffuseLuma(aftSkyBuf, skyW, skyH, wallSunN[0], 0, wallSunN[2]);
    const pmremWallShad = integrateEquirectDiffuseLuma(aftSkyBuf, skyW, skyH, wallOppN[0], 0, wallOppN[2]);
    assert(
      pmremWallLit > pmremWallShad,
      `sun-facing equirect sky hemisphere is brighter than anti-solar hemisphere (${pmremWallLit.toFixed(3)} vs ${pmremWallShad.toFixed(3)})`,
    );
    const aftSkyL = lumaRgb([hemi.color.r, hemi.color.g, hemi.color.b]);
    const aftGndL = lumaRgb([hemi.groundColor.r, hemi.groundColor.g, hemi.groundColor.b]);
    const aftSunL = lumaRgb([sun.color.r, sun.color.g, sun.color.b]);
    const hemiWall = (0.5 * (aftSkyL + aftGndL) * hemi.intensity) / Math.PI;
    const sunWall = (0.96 / Math.PI) * sun.intensity * aftSunL * (ld[0] * wallSunN[0] + ld[2] * wallSunN[2]);
    const wallShaded = pmremWallShad * scene.environmentIntensity + hemiWall;
    const wallLit = pmremWallLit * scene.environmentIntensity + hemiWall + sunWall;
    const wallContrast = wallLit / wallShaded;
    assert(
      wallContrast >= 3.0 && wallContrast <= 5.5,
      `mid-afternoon vertical wall sunlit/shaded contrast is ${wallContrast.toFixed(2)}:1 (target >= 3.0:1)`,
    );

    // 2. Smooth, monotonic twilight/night curves + bounceOff: true
    let prevEnv: number | null = null;
    let prevHemi: number | null = null;
    let prevSun: number | null = null;
    let maxEnvJump = 0;
    let maxHemiJump = 0;
    let maxSunJump = 0;
    let allScaled = true;
    for (let step = 0; step <= 350; step++) {
      const h = 6.0 + step * 0.05; // 06:00 to 23:30 in 3-minute (~1 deg) steps
      view.setTimeOfDay(h);
      const st = evaluateDaylightState(h, 145);
      if (
        !approx(scene.environmentIntensity, st.ambientIntensity * WEB_DAYLIGHT_PMREM_ENV_SCALE, 1e-4) ||
        !approx(hemi.intensity, st.hemisphereIntensity * WEB_DAYLIGHT_HEMI_WITH_PMREM_SCALE, 1e-4) ||
        !approx(sun.intensity, st.sunIntensity * WEB_DAYLIGHT_SUN_SCALE, 1e-4)
      ) {
        allScaled = false;
      }
      if (prevEnv !== null) {
        maxEnvJump = Math.max(maxEnvJump, Math.abs(scene.environmentIntensity - prevEnv));
        maxHemiJump = Math.max(maxHemiJump, Math.abs(hemi.intensity - prevHemi!));
        maxSunJump = Math.max(maxSunJump, Math.abs(sun.intensity - prevSun!));
      }
      prevEnv = scene.environmentIntensity;
      prevHemi = hemi.intensity;
      prevSun = sun.intensity;
    }
    assert(allScaled, 'every 3-min step from 06:00 to 23:30 honors calibrated PMREM/hemi/sun scales');
    assert(
      maxEnvJump < 0.04 && maxHemiJump < 0.02 && maxSunJump < 0.4,
      `twilight/night curves remain smooth without jumps (max jumps env=${maxEnvJump.toFixed(4)}, hemi=${maxHemiJump.toFixed(4)}, sun=${maxSunJump.toFixed(4)})`,
    );

    // Civil twilight (~18.15 -> -2.9 deg): sunIntensity === 0 & shadow stays clean (visible/castShadow
    // remain invariant on WebGL2 + WebGPU to avoid horizon-crossing PBR shader recompiles).
    view.setTimeOfDay(18.15);
    assert(
      sun.intensity === 0 &&
        sun.visible === true &&
        sun.shadow.autoUpdate === false &&
        sun.shadow.needsUpdate === false,
      `civil twilight (~-2.9 deg) zeroes daylightSun with clean static shadow (int=${sun.intensity}, vis=${sun.visible}, cast=${sun.castShadow}, nu=${sun.shadow.needsUpdate})`,
    );

    // Deep night (22.5): dim ambient/hemi and zero synthetic directional moonlight / shadow bakes
    view.setTimeOfDay('night');
    assert(
      scene.environmentIntensity < 0.08 &&
        hemi.intensity < 0.03 &&
        sun.intensity === 0 &&
        sun.visible === true &&
        sun.shadow.autoUpdate === false &&
        sun.shadow.needsUpdate === false,
      `night lighting has zero directional sun & no shadow bakes (env=${scene.environmentIntensity.toFixed(3)}, hemi=${hemi.intensity.toFixed(3)}, sun=${sun.intensity.toFixed(3)}, vis=${sun.visible}, cast=${sun.castShadow}, nu=${sun.shadow.needsUpdate})`,
    );

    // Toggling shadow-maps / calling syncShadowState at dusk/night MUST keep sun.intensity === 0
    // and sun.shadow.needsUpdate === false (castShadow tracks renderer.shadowMap.enabled).
    for (const tod of ['dusk', 'night'] as const) {
      view.setTimeOfDay(tod);
      view.shadowMaps = 'off';
      assert(
        sun.castShadow === false && sun.shadow.needsUpdate === false,
        `shadow-maps=off at ${tod} disables sun.castShadow without dirtying shadow`,
      );
      view.shadowMaps = 'pcss';
      view.shadowMaps = 'pcf';
      view.setShadow(1.0);
      getSharedRegistry().lightingRuntimeHost?.syncShadowState(view, true, 3, 16, false);
      assert(
        sun.visible === true &&
          sun.intensity === 0 &&
          sun.castShadow === true &&
          sun.shadow.autoUpdate === false &&
          sun.shadow.needsUpdate === false,
        `toggling shadow-maps at ${tod} keeps daylightSun zero-intensity with clean warm slot (vis=${sun.visible}, int=${sun.intensity}, cast=${sun.castShadow}, nu=${sun.shadow.needsUpdate})`,
      );
    }

    // Above -1.5° (sunrise, midday, sunset): sun.visible === true and sun.castShadow === true
    for (const h of [6.1, 12.0, 17.9]) {
      view.setTimeOfDay(h);
      assert(
        sun.visible === true && sun.intensity > 0 && sun.castShadow === true,
        `daytime hour=${h} enables daylightSun & shadow casting (vis=${sun.visible}, int=${sun.intensity.toFixed(3)}, cast=${sun.castShadow})`,
      );
    }

    // Explicit MoodPreset.sunIntensity > 0 override at night still lights and casts shadows
    // with horizon-clamped non-flipped solar azimuth.
    view.setMood({timeOfDay: 'night', sunIntensity: 0.35});
    const ovState = evaluateDaylightState(22.5, 145, {sunIntensity: 0.35});
    const center = (view as any).bounds.center as [number, number, number];
    const relX = sun.position.x - center[0];
    const relY = sun.position.y - center[1];
    const relZ = sun.position.z - center[2];
    const azDot = relX * ovState.sunDirection[0] + relZ * ovState.sunDirection[2];
    assert(
      sun.visible === true &&
        approx(sun.intensity, 0.35 * WEB_DAYLIGHT_SUN_SCALE, 1e-4) &&
        sun.castShadow === true &&
        approx(relY, 0, 1e-4) &&
        azDot > 0,
      `explicit MoodPreset.sunIntensity at night enables sun & shadow with horizon-clamped true azimuth (vis=${sun.visible}, int=${sun.intensity.toFixed(3)}, cast=${sun.castShadow}, relY=${relY.toFixed(4)}, azDot=${azDot.toFixed(4)})`,
    );

    // bounceOff: true zeroes daylightHemi.intensity (and dusk keeps sun zero-intensity & clean)
    view.setMood({timeOfDay: 'dusk', bounceOff: true});
    assert(
      hemi.intensity === 0 && sun.intensity === 0 && sun.shadow.needsUpdate === false,
      `bounceOff: true at dusk keeps daylightHemi.intensity === 0 and sun inactive (hemi=${hemi.intensity}, vis=${sun.visible}, int=${sun.intensity}, nu=${sun.shadow.needsUpdate})`,
    );
    view.dispose();
  }

  // 3. Custom environment-image (both customEnvTarget and hasCustomEnv-only) preserves host HDRI intensity
  //    while still damping daylightHemi so custom HDRIs aren't double-counted.
  {
    const view = new ThreeJsView(makeMockHost(), makeMockCanvas(), {
      autoStart: false,
    } as any);
    const mock = makeMockPmrem();
    const customTex = new THREE.Texture();
    customTex.name = 'hostCustomHDRI';
    (view as any).pmremGenerator = mock.pmrem;
    (view as any).customEnvTarget = {texture: customTex, dispose() {}};
    (view as any).hasCustomEnv = true;
    (view as any).scene.environment = customTex;
    view.setSkyConfig({sky: 'atmospheric'});
    view.setTimeOfDay(12);

    const noonState = evaluateDaylightState(12, 145);
    const scene = (view as any).scene as THREE.Scene;
    const hemi = (view as any).daylightHemi as THREE.HemisphereLight;
    const sun = (view as any).daylightSun as THREE.DirectionalLight;

    assert(
      scene.environment === customTex && mock.getBakes() === 0,
      'customEnvTarget (ctx.ce()) prevents procedural sky PMREM from overwriting custom HDRI',
    );
    assert(
      approx(scene.environmentIntensity, noonState.ambientIntensity),
      `custom environment-image preserves un-dimmed environmentIntensity=${noonState.ambientIntensity} (got ${scene.environmentIntensity})`,
    );
    assert(
      approx(hemi.intensity, noonState.hemisphereIntensity * WEB_DAYLIGHT_HEMI_WITH_PMREM_SCALE),
      `custom environment-image still damps daylightHemi to 0.20x so HDRI is not double-counted (got ${hemi.intensity})`,
    );
    assert(
      approx(sun.intensity, noonState.sunIntensity * WEB_DAYLIGHT_SUN_SCALE),
      `custom environment-image keeps calibrated 1.15x sun intensity (got ${sun.intensity})`,
    );

    // Also test hasCustomEnv=true with customEnvTarget=null (direct equirect/cube custom env without PMREM)
    const directTex = new THREE.Texture();
    directTex.name = 'directCustomEnv';
    (view as any).customEnvTarget = null;
    (view as any).hasCustomEnv = true;
    (view as any).scene.environment = directTex;
    (view as any).applyDaylight();
    assert(
      scene.environment === directTex &&
        mock.getBakes() === 0 &&
        approx(scene.environmentIntensity, noonState.ambientIntensity) &&
        approx(hemi.intensity, noonState.hemisphereIntensity * WEB_DAYLIGHT_HEMI_WITH_PMREM_SCALE),
      'hasCustomEnv-only (ctx.he()) preserves custom env texture & intensity while damping hemi to 0.20x',
    );

    // Clearing custom env switches back to procedural sky PMREM at 0.45x
    (view as any).hasCustomEnv = false;
    (view as any).scene.environment = null;
    (view as any).applyDaylight();
    assert(
      mock.getBakes() === 1 &&
        scene.environment === (view as any).daylightEnvTarget?.texture &&
        approx(scene.environmentIntensity, noonState.ambientIntensity * WEB_DAYLIGHT_PMREM_ENV_SCALE) &&
        approx(hemi.intensity, noonState.hemisphereIntensity * WEB_DAYLIGHT_HEMI_WITH_PMREM_SCALE),
      'clearing custom env immediately bakes procedural sky PMREM and switches environmentIntensity to 0.45x',
    );
    view.dispose();
  }

  // 4. No-PMREM fallback (0.55x hemi) -> async onPmremReady / runDaylightPmremBake immediately
  //    transitions to 0.45x env + 0.20x hemi, and throttled scrub frames never flash double-counted values.
  {
    const view = new ThreeJsView(makeMockHost(), makeMockCanvas(), {
      autoStart: false,
    } as any);
    (view as any).pmremGenerator = null;
    (view as any).defaultEnvTarget = null;
    (view as any).scene.environment = null;
    view.setSkyConfig({sky: 'atmospheric'});
    view.setTimeOfDay(12);

    const noonState = evaluateDaylightState(12, 145);
    const scene = (view as any).scene as THREE.Scene;
    const hemi = (view as any).daylightHemi as THREE.HemisphereLight;
    const sun = (view as any).daylightSun as THREE.DirectionalLight;

    assert(
      scene.environment === null &&
        approx(hemi.intensity, noonState.hemisphereIntensity * WEB_DAYLIGHT_HEMI_NO_PMREM_SCALE) &&
        approx(scene.environmentIntensity, noonState.ambientIntensity) &&
        approx(sun.intensity, noonState.sunIntensity * WEB_DAYLIGHT_SUN_SCALE),
      `no-PMREM fallback uses 0.55x hemi (${hemi.intensity.toFixed(3)}) cleanly without environment texture`,
    );

    // Simulate async PMREM readiness (e.g. WebGPURenderer async init completing after initial applyDaylight)
    const mock = makeMockPmrem();
    (view as any).pmremGenerator = mock.pmrem;
    const host = getSharedRegistry().lightingRuntimeHost!;
    host.onPmremReady(view, THREE as unknown as Record<string, unknown>);

    assert(
      mock.getBakes() === 1 &&
        Boolean((view as any).daylightEnvTarget) &&
        scene.environment === (view as any).daylightEnvTarget.texture &&
        approx(scene.environmentIntensity, noonState.ambientIntensity * WEB_DAYLIGHT_PMREM_ENV_SCALE) &&
        approx(hemi.intensity, noonState.hemisphereIntensity * WEB_DAYLIGHT_HEMI_WITH_PMREM_SCALE),
      `late onPmremReady immediately transitions to 0.45x env (${scene.environmentIntensity.toFixed(3)}) and 0.20x hemi (${hemi.intensity.toFixed(3)})`,
    );

    // Throttled live scrubbing never flashes double-counted intensities
    const origPerfNow = performance.now.bind(performance);
    let fakeNow = origPerfNow() + 10;
    performance.now = () => fakeNow;
    try {
      const bakesBefore = mock.getBakes();
      host.setScrubbing?.(view, true);
      let scrubOk = true;
      for (const hr of [13.0, 14.5, 16.0, 17.2]) {
        fakeNow += 10; // 4 * 10 ms = 40 ms + 10 ms < 150 ms throttle window
        view.setTimeOfDay(hr);
        const st = evaluateDaylightState(hr, 145);
        if (
          !approx(scene.environmentIntensity, st.ambientIntensity * WEB_DAYLIGHT_PMREM_ENV_SCALE) ||
          !approx(hemi.intensity, st.hemisphereIntensity * WEB_DAYLIGHT_HEMI_WITH_PMREM_SCALE) ||
          !approx(sun.intensity, st.sunIntensity * WEB_DAYLIGHT_SUN_SCALE)
        ) {
          scrubOk = false;
        }
      }
      assert(
        scrubOk && mock.getBakes() === bakesBefore,
        `throttled live scrubbing preserves calibrated intensities on every frame with 0 extra PMREM bakes (before=${bakesBefore}, after=${mock.getBakes()})`,
      );
      host.setScrubbing?.(view, false);
      const finalSt = evaluateDaylightState(17.2, 145);
      assert(
        mock.getBakes() === bakesBefore + 1 &&
          approx(scene.environmentIntensity, finalSt.ambientIntensity * WEB_DAYLIGHT_PMREM_ENV_SCALE) &&
          approx(hemi.intensity, finalSt.hemisphereIntensity * WEB_DAYLIGHT_HEMI_WITH_PMREM_SCALE),
        `scrub-release PMREM rebake preserves calibrated 0.45x env and 0.20x hemi intensities (bakes=${mock.getBakes()}, expected=${bakesBefore + 1})`,
      );
    } finally {
      performance.now = origPerfNow;
    }
    view.dispose();
  }

  // 5. Daylight metal IBL parity: opaque metals (brushed stainless & bare metal) inherit calibrated
  //    scene.environmentIntensity during daylight (envMap === null, no __tlOwnedEnvMap recompile),
  //    studio mode still boosts metals cleanly and studio -> daylight detaches __tlOwnedEnvMap,
  //    clearcoat glass & explicit extras.envMapIntensity stay decoupled during daylight and dim at dusk/night,
  //    and custom HDRI + disabling daylight restore cleanly.
  {
    const noonState = evaluateDaylightState(12, 145);
    const duskState = evaluateDaylightState(18.25, 145);
    const nightState = evaluateDaylightState(22.5, 145);

    // Pure evaluateMaterialEnvIntensity checks across daylight vs studio
    assert(
      evaluateMaterialEnvIntensity(false, 0.85, 0.27, 0, 1, null, WEB_DAYLIGHT_PMREM_ENV_SCALE, noonState.ambientIntensity, 1) ===
        null &&
        evaluateMaterialEnvIntensity(false, 1.0, 0.15, 0, 1, null, WEB_DAYLIGHT_PMREM_ENV_SCALE, noonState.ambientIntensity, 1) ===
          null &&
        evaluateMaterialEnvIntensity(false, 0.85, 0.27, 0, 1, null, null, noonState.ambientIntensity, 1) === null,
      'evaluateMaterialEnvIntensity returns null for brushed stainless & bare metal during daylight (even if dielecEnv is passed)',
    );
    for (const de of [0.32, 0.56]) {
      const expStainless = de + (1.05 - de) * Math.pow(0.85, 0.65);
      const studioStainless = evaluateMaterialEnvIntensity(false, 0.85, 0.27, 0, 1, null, de, null, 1);
      const studioBare = evaluateMaterialEnvIntensity(false, 1.0, 0.15, 0, 1, null, de, null, 1);
      assert(
        studioStainless !== null &&
          approx(studioStainless, expStainless, 1e-5) &&
          studioBare !== null &&
          approx(studioBare, 1.05, 1e-5),
        `studio mode (dielecEnv=${de}) still boosts brushed stainless (${studioStainless?.toFixed(4)}) and bare metal (${studioBare?.toFixed(4)})`,
      );
    }
    assert(
      approx(
        evaluateMaterialEnvIntensity(true, 0, 0.03, 1.0, 1, null, WEB_DAYLIGHT_PMREM_ENV_SCALE, noonState.ambientIntensity, 0.5)!,
        1.35 * noonState.ambientIntensity * 0.5,
        1e-5,
      ) &&
        approx(
          evaluateMaterialEnvIntensity(false, 0.85, 0.27, 0, 1, 1.45, WEB_DAYLIGHT_PMREM_ENV_SCALE, noonState.ambientIntensity, 0.5)!,
          1.45 * noonState.ambientIntensity,
          1e-5,
        ) &&
        approx(
          evaluateMaterialEnvIntensity(true, 0, 0.03, 1.0, 1, 1.45, WEB_DAYLIGHT_PMREM_ENV_SCALE, noonState.ambientIntensity, 0.5)!,
          1.45 * noonState.ambientIntensity * 0.5,
          1e-5,
        ) &&
        approx(
          evaluateMaterialEnvIntensity(false, 0, 0.2, 0, 1, 1.45, WEB_DAYLIGHT_PMREM_ENV_SCALE, noonState.ambientIntensity, 0.5)!,
          1.45 * noonState.ambientIntensity * 0.5,
          1e-5,
        ),
      'daylight clearcoat glass and explicit glass/dielectric scale by dl * glassAtten while opaque metal explicit envMapIntensity skips glassAtten',
    );

    const srcScene = new THREE.Scene();
    const drywall = new THREE.Mesh(
      new THREE.BoxGeometry(2, 2, 0.2),
      new THREE.MeshStandardMaterial({name: 'MatteDrywall', color: 0xeae6df, roughness: 0.9, metalness: 0}),
    );
    drywall.name = 'Drywall';

    const stainlessMesh = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshStandardMaterial({name: 'BrushedStainless', color: 0xd4d8dc, roughness: 0.27, metalness: 0.85}),
    );
    stainlessMesh.name = 'BrushedStainlessMesh';

    const metalMesh = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshStandardMaterial({name: 'BareChrome', color: 0xffffff, roughness: 0.15, metalness: 1.0}),
    );
    metalMesh.name = 'BareMetalMesh';

    const explicitGlassMat = new THREE.MeshPhysicalMaterial({
      name: 'ExplicitGlass',
      color: 0xdbeafe,
      transparent: true,
      opacity: 0.28,
      roughness: 0.03,
      clearcoat: 1.0,
      envMapIntensity: 1.45,
    });
    const explicitGlass = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 0.04), explicitGlassMat);
    explicitGlass.name = 'ExplicitGlassMesh';

    const autoGlassMat = new THREE.MeshPhysicalMaterial({
      name: 'AutoGlass',
      color: 0xdbeafe,
      transparent: true,
      opacity: 0.28,
      roughness: 0.03,
      clearcoat: 1.0,
    });
    const autoGlass = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 0.04), autoGlassMat);
    autoGlass.name = 'AutoGlassMesh';

    srcScene.add(drywall, stainlessMesh, metalMesh, explicitGlass, autoGlass);
    const glb = parseGLB(sceneToGLB(srcScene));

    const view = new ThreeJsView(makeMockHost(), makeMockCanvas(), {
      autoStart: false,
    } as any);
    const mock = makeMockPmrem();
    const studioTex = new THREE.Texture();
    studioTex.name = 'mockStudioPmrem';
    (view as any).pmremGenerator = mock.pmrem;
    (view as any).defaultEnvTarget = {texture: studioTex, dispose() {}};
    (view as any).scene.environment = studioTex;

    // Start in authored studio mode (time-of-day="off"): verify opaque metals are boosted via __tlOwnedEnvMap
    await view.loadGLBData(glb);
    const matOf = (name: string) =>
      ((view as any).meshObjects as THREE.Mesh[]).find((m) => m.name === name)?.material as THREE.MeshPhysicalMaterial;
    const dryM = matOf('Drywall');
    const stainlessM = matOf('BrushedStainlessMesh');
    const metalM = matOf('BareMetalMesh');
    const expGlassM = matOf('ExplicitGlassMesh');
    const autoGlassM = matOf('AutoGlassMesh');
    const expectedStudioStainless = 0.56 + (1.05 - 0.56) * Math.pow(0.85, 0.65);

    assert(
      approx((view as any).scene.environmentIntensity, 0.56, 1e-4) &&
        dryM.envMap === null &&
        !dryM.userData.__tlOwnedEnvMap &&
        stainlessM.envMap === studioTex &&
        stainlessM.userData.__tlOwnedEnvMap === true &&
        approx(stainlessM.envMapIntensity, expectedStudioStainless, 1e-3) &&
        metalM.envMap === studioTex &&
        metalM.userData.__tlOwnedEnvMap === true &&
        approx(metalM.envMapIntensity, 1.05, 1e-3),
      `studio mode (time-of-day="off") boosts brushed stainless (${stainlessM.envMapIntensity.toFixed(3)}) and bare metal (${metalM.envMapIntensity.toFixed(3)})`,
    );

    // Transition studio -> procedural daylight PMREM: opaque metals MUST detach __tlOwnedEnvMap cleanly
    view.setSkyConfig({sky: 'atmospheric'});
    view.setTimeOfDay('noon');
    const skyEnvTex = (view as any).daylightEnvTarget?.texture;

    assert(
      approx((view as any).scene.environmentIntensity, noonState.ambientIntensity * WEB_DAYLIGHT_PMREM_ENV_SCALE) &&
        dryM.envMap === null &&
        !dryM.userData.__tlOwnedEnvMap,
      'matte drywall inherits calibrated 0.45x scene.environmentIntensity with envMap === null',
    );
    assert(
      stainlessM.envMap === null &&
        !stainlessM.userData.__tlOwnedEnvMap &&
        approx(stainlessM.envMapIntensity, 1.0, 1e-4) &&
        metalM.envMap === null &&
        !metalM.userData.__tlOwnedEnvMap &&
        approx(metalM.envMapIntensity, 1.0, 1e-4),
      `studio -> daylight cleanly detaches __tlOwnedEnvMap on brushed stainless and bare metal so they inherit calibrated 0.45x scene.environmentIntensity`,
    );
    assert(
      expGlassM.envMap === skyEnvTex &&
        expGlassM.userData.__tlOwnedEnvMap === true &&
        approx(expGlassM.envMapIntensity, 1.45 * noonState.ambientIntensity, 1e-3),
      `explicit clearcoat glass keeps full 1.45 * ambientIntensity without 0.45x double-attenuation (got ${expGlassM.envMapIntensity.toFixed(3)})`,
    );
    assert(
      autoGlassM.envMap === skyEnvTex &&
        autoGlassM.userData.__tlOwnedEnvMap === true &&
        approx(autoGlassM.envMapIntensity, 1.35 * noonState.ambientIntensity, 1e-3),
      `auto clearcoat glass keeps full 1.35 * ambientIntensity without 0.45x double-attenuation (got ${autoGlassM.envMapIntensity.toFixed(3)})`,
    );

    // Dusk & night dim clearcoat glass reflections cleanly while keeping opaque metals on scene.environmentIntensity
    view.setTimeOfDay('dusk');
    assert(
      expGlassM.envMapIntensity < 1.45 * noonState.ambientIntensity &&
        approx(expGlassM.envMapIntensity, 1.45 * duskState.ambientIntensity, 1e-2) &&
        approx(autoGlassM.envMapIntensity, 1.35 * duskState.ambientIntensity, 1e-2) &&
        stainlessM.envMap === null &&
        !stainlessM.userData.__tlOwnedEnvMap &&
        metalM.envMap === null &&
        !metalM.userData.__tlOwnedEnvMap,
      `dusk dims clearcoat glass reflections while keeping metals on calibrated scene.environmentIntensity (exp=${expGlassM.envMapIntensity.toFixed(3)}, auto=${autoGlassM.envMapIntensity.toFixed(3)})`,
    );

    view.setTimeOfDay('night');
    assert(
      expGlassM.envMapIntensity < 0.25 &&
        autoGlassM.envMapIntensity < 0.25 &&
        approx((view as any).scene.environmentIntensity, nightState.ambientIntensity * WEB_DAYLIGHT_PMREM_ENV_SCALE, 1e-4) &&
        stainlessM.envMap === null &&
        !stainlessM.userData.__tlOwnedEnvMap &&
        metalM.envMap === null &&
        !metalM.userData.__tlOwnedEnvMap,
      `night dims glass reflections below 0.25 while opaque metals inherit dark calibrated scene.environmentIntensity (exp=${expGlassM.envMapIntensity.toFixed(3)}, auto=${autoGlassM.envMapIntensity.toFixed(3)})`,
    );

    // Under custom environment-image, opaque metals stay on envMap === null and inherit full scene.environmentIntensity
    view.setTimeOfDay('noon');
    const customTex = new THREE.Texture();
    customTex.name = 'customHdriForMetal';
    (view as any).customEnvTarget = {texture: customTex, dispose() {}};
    (view as any).hasCustomEnv = true;
    (view as any).scene.environment = customTex;
    (view as any).applyDaylight();
    assert(
      approx((view as any).scene.environmentIntensity, noonState.ambientIntensity) &&
        stainlessM.envMap === null &&
        !stainlessM.userData.__tlOwnedEnvMap &&
        metalM.envMap === null &&
        !metalM.userData.__tlOwnedEnvMap,
      'under custom environment-image, opaque metals keep envMap === null and inherit full scene.environmentIntensity',
    );

    // Clear custom env back to procedural sky PMREM, then disable daylight completely and verify clean restore
    (view as any).customEnvTarget = null;
    (view as any).hasCustomEnv = false;
    (view as any).applyDaylight();
    assert(
      approx((view as any).scene.environmentIntensity, noonState.ambientIntensity * WEB_DAYLIGHT_PMREM_ENV_SCALE) &&
        stainlessM.envMap === null &&
        !stainlessM.userData.__tlOwnedEnvMap &&
        metalM.envMap === null &&
        !metalM.userData.__tlOwnedEnvMap &&
        expGlassM.envMap === (view as any).daylightEnvTarget?.texture,
      'restoring procedural sky PMREM keeps opaque metals on calibrated 0.45x scene IBL and glass decoupled',
    );

    view.setTimeOfDay('off');
    view.setSkyConfig({sky: null});
    const studioEnvInt = (view as any).scene.environmentIntensity as number;
    assert(
      (view as any).daylightEnvTarget === null &&
        approx(studioEnvInt, 0.56, 1e-4) &&
        stainlessM.envMap === studioTex &&
        stainlessM.userData.__tlOwnedEnvMap === true &&
        approx(stainlessM.envMapIntensity, expectedStudioStainless, 1e-3) &&
        metalM.envMap === studioTex &&
        metalM.userData.__tlOwnedEnvMap === true &&
        approx(metalM.envMapIntensity, 1.05, 1e-3),
      `disabling daylight restores authored studio scene.environmentIntensity=0.56 and studio metal boost (got envInt=${studioEnvInt.toFixed(3)})`,
    );

    // Also verify external non-authored glTF keeps metals on calibrated 0.45x daylight IBL and restores 1.0 on off
    const extGlb = parseGLB(sceneToGLB(srcScene));
    if (extGlb.gltf?.asset) extGlb.gltf.asset.generator = 'ExternalExporter';
    const extView = new ThreeJsView(makeMockHost(), makeMockCanvas(), {autoStart: false} as any);
    const extMock = makeMockPmrem();
    (extView as any).pmremGenerator = extMock.pmrem;
    extView.setSkyConfig({sky: 'atmospheric'});
    extView.setTimeOfDay('noon');
    await extView.loadGLBData(extGlb);
    const extStainless = ((extView as any).meshObjects as THREE.Mesh[]).find((m) => m.name === 'BrushedStainlessMesh')!
      .material as THREE.MeshStandardMaterial;
    const extMetal = ((extView as any).meshObjects as THREE.Mesh[]).find((m) => m.name === 'BareMetalMesh')!
      .material as THREE.MeshStandardMaterial;
    assert(
      approx((extView as any).scene.environmentIntensity, noonState.ambientIntensity * WEB_DAYLIGHT_PMREM_ENV_SCALE, 1e-3) &&
        extStainless.envMap === null &&
        !extStainless.userData.__tlOwnedEnvMap &&
        extMetal.envMap === null &&
        !extMetal.userData.__tlOwnedEnvMap,
      'external glTF metals inherit calibrated 0.45x scene.environmentIntensity without __tlOwnedEnvMap during procedural daylight PMREM',
    );
    extView.setTimeOfDay('off');
    extView.setSkyConfig({sky: null});
    assert(
      approx((extView as any).scene.environmentIntensity, 1.0, 1e-4) &&
        extStainless.envMap === null &&
        !extStainless.userData.__tlOwnedEnvMap &&
        extMetal.envMap === null &&
        !extMetal.userData.__tlOwnedEnvMap &&
        approx(extMetal.envMapIntensity, 1.0, 1e-4),
      `disabling daylight on external glTF restores scene.environmentIntensity=1.0 with envMap === null (envInt=${(extView as any).scene.environmentIntensity}, owned=${extMetal.userData.__tlOwnedEnvMap})`,
    );
    extView.dispose();
    view.dispose();
  }

  console.log(`=== Daylight Contrast Parity tests: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
