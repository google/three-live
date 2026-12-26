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

import * as fs from 'fs';
import * as path from 'path';
import * as THREE from 'three';
import {
  computeSolarPosition,
  dayOfYearFromIsoDate,
  evaluateDaylightState,
  neutralizeSkyRgb,
  parseFogAttribute,
  parseFogFromXR,
  parseSkyFromXR,
  parseSolarFromXR,
  renderEquirectangularSkyRGBA,
} from '../src/daylight';
import {parseGLB} from '../src/glb-utils';
import {installLightingRuntime} from '../src/lighting-runtime';
import {getSharedRegistry} from '../src/plugin';
import {glbToUSDZ, sceneToGLB} from '../src/three-convert';
import {hydrateGLBDataToThree} from '../src/three-hydrate';
import {ThreeJsView} from '../src/three-js-view';
import {ThreeLiveElement} from '../src/three-live-element';
import {
  parseFogTrait,
  parseSkyTrait,
  parseSolarTrait,
} from '../src/xr-trait-schema';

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

function srgbByteToLin(u: number): number {
  const s = u / 255;
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

function findRepoRoot(): string {
  for (const start of [path.dirname(process.argv[1] || ''), __dirname, process.cwd()]) {
    let dir = start;
    for (let i = 0; i < 6; i++) {
      if (fs.existsSync(path.join(dir, 'three-live/src/lighting-runtime.ts'))) {
        return dir;
      }
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  throw new Error('Could not locate repo root');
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

async function run(): Promise<void> {
  console.log('=== Testing P3: WebGPU-Native Sky, Neutral IBL, Fog & Geographic Solar ===');

  // 1. ZERO ShaderMaterial / raw GLSL sky shaders in lighting-runtime.ts
  {
    const src = fs.readFileSync(
      path.join(findRepoRoot(), 'three-live/src/lighting-runtime.ts'),
      'utf8',
    );
    assert(!src.includes('ShaderMaterial'), 'lighting-runtime.ts contains ZERO ShaderMaterial');
    assert(!src.includes('VS_DAYLIGHT_SKY'), 'VS_DAYLIGHT_SKY removed');
    assert(!src.includes('FS_DAYLIGHT_SKY'), 'FS_DAYLIGHT_SKY removed');
  }

  // 2. Observed attributes on <three-live>
  {
    const obs = new Set(ThreeLiveElement.observedAttributes);
    for (const a of [
      'sky',
      'sky-clouds',
      'ibl-neutrality',
      'solar-latitude',
      'solar-longitude',
      'solar-date',
      'solar-tz',
      'north-yaw',
      'fog',
    ]) {
      assert(obs.has(a), `<three-live> observes attribute "${a}"`);
    }
  }

  // 3. Equirectangular procedural sky: determinism, seam continuity, pole continuity, modes, clouds
  {
    const noon = evaluateDaylightState(12, 145);
    const W = 128;
    const H = 64;
    const baseOpts = {
      width: W,
      height: H,
      mode: 'atmospheric' as const,
      zenithColor: noon.skyZenithColor,
      horizonColor: noon.skyHorizonColor,
      groundColor: noon.groundColor,
      sunColor: noon.sunColor,
      sunDir: noon.lightDirection,
      elevationDeg: noon.elevationDeg,
      isNight: false,
      clouds: 0.6,
    };
    const a = renderEquirectangularSkyRGBA(baseOpts);
    const reuse = new Uint8Array(W * H * 4);
    const b = renderEquirectangularSkyRGBA({...baseOpts, out: reuse});
    assert(b === reuse && a.length === W * H * 4, 'renderEquirectangularSkyRGBA reuses buffer');
    let identical = true;
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) {
        identical = false;
        break;
      }
    }
    assert(identical, 'renderEquirectangularSkyRGBA is deterministic');

    // Seam continuity at u=0/1 (column 0 vs column W-1) even with clouds enabled
    let maxSeamDiff = 0;
    for (let y = 0; y < H; y++) {
      const i0 = (y * W + 0) * 4;
      const i1 = (y * W + (W - 1)) * 4;
      for (let c = 0; c < 3; c++) {
        const d = Math.abs(a[i0 + c]! - a[i1 + c]!);
        if (d > maxSeamDiff) maxSeamDiff = d;
      }
    }
    assert(maxSeamDiff <= 12, `equirectangular u=0/1 seam is continuous (maxDiff=${maxSeamDiff})`);

    // Pole continuity (top row y=H-1 has tight spread, no pinch discontinuity)
    let minZen = 255;
    let maxZen = 0;
    for (let x = 0; x < W; x++) {
      const v = a[((H - 1) * W + x) * 4 + 2]!;
      if (v < minZen) minZen = v;
      if (v > maxZen) maxZen = v;
    }
    assert(maxZen - minZen <= 16, `zenith pole is smooth (spread=${maxZen - minZen})`);

    // Clear vs cloudy sky & twilight vs atmospheric differ meaningfully
    const clear = renderEquirectangularSkyRGBA({...baseOpts, clouds: 0});
    let cloudDiffSum = 0;
    for (let y = Math.floor(H * 0.6); y < H; y++) {
      for (let x = 0; x < W; x++) {
        const idx = (y * W + x) * 4;
        cloudDiffSum += Math.abs(a[idx]! - clear[idx]!);
      }
    }
    assert(cloudDiffSum > 5000, `clouds=0.6 visibly adds cloud luminance (sum=${cloudDiffSum})`);

    const twi = renderEquirectangularSkyRGBA({
      ...baseOpts,
      mode: 'twilight',
      clouds: 0,
      elevationDeg: 2,
    });
    const horRow = Math.floor(H * 0.54);
    let twiWarm = 0;
    let clrWarm = 0;
    for (let x = 0; x < W; x++) {
      const idx = (horRow * W + x) * 4;
      twiWarm += twi[idx]! - twi[idx + 2]!;
      clrWarm += clear[idx]! - clear[idx + 2]!;
    }
    assert(twiWarm > clrWarm + 500, 'twilight mode adds warm golden-orange horizon belt');
  }

  // 4. White-balanced neutral IBL (iblNeutrality=0.8 cuts |R-B| by >= 70%) + ground lift
  {
    const nr = neutralizeSkyRgb(0.32, 0.58, 0.92, 0.8);
    const linReduction = 1 - Math.abs(nr[0] - nr[2]) / Math.abs(0.32 - 0.92);
    assert(approx(linReduction, 0.8, 1e-6), `neutralizeSkyRgb(0.8) cuts |R-B| by 80% (${linReduction})`);

    // Ground hemisphere preserves hue (no desaturation at groundFactor=1, smooth horizon taper, proportional lift)
    const gKeep = neutralizeSkyRgb(0.33, 0.31, 0.29, 0.85, 0, true, 1);
    assert(
      approx(gKeep[0], 0.33, 1e-6) && approx(gKeep[1], 0.31, 1e-6) && approx(gKeep[2], 0.29, 1e-6),
      `neutralizeSkyRgb preserves full ground RGB hue (${gKeep.join(',')})`,
    );
    const gLiftOut = neutralizeSkyRgb(0.33, 0.31, 0.29, 0.85, 0.35, true, 1);
    assert(
      gLiftOut[1] > 0.31 && approx(gLiftOut[0] / gLiftOut[2], 0.33 / 0.29, 1e-6),
      `neutralizeSkyRgb lifts ground luminance while preserving R/B hue (${gLiftOut.join(',')})`,
    );
    const gMid = neutralizeSkyRgb(0.32, 0.58, 0.92, 0.8, 0, true, 0.5);
    assert(
      approx(1 - Math.abs(gMid[0] - gMid[2]) / Math.abs(0.32 - 0.92), 0.4, 1e-6),
      'neutralizeSkyRgb tapers sky desaturation smoothly across horizon groundFactor=0.5',
    );
    const gBlack = neutralizeSkyRgb(0, 0, 0, 0.8, 0.4, true, 1);
    assert(
      approx(gBlack[0], 0.22, 1e-6) && approx(gBlack[1], 0.22, 1e-6) && approx(gBlack[2], 0.22, 1e-6),
      `neutralizeSkyRgb lifts zero-luma ground safely (${gBlack.join(',')})`,
    );

    const vivid = renderEquirectangularSkyRGBA({
      width: 64,
      height: 32,
      mode: 'gradient',
      zenithColor: [0.22, 0.52, 0.84],
      horizonColor: [0.55, 0.72, 0.84],
      groundColor: [0.08, 0.08, 0.1],
      sunColor: [1, 0.98, 0.94],
      sunDir: [0, 1, 0],
      iblNeutrality: 0,
      iblGroundLift: 0,
    });
    const neutral = renderEquirectangularSkyRGBA({
      width: 64,
      height: 32,
      mode: 'gradient',
      zenithColor: [0.22, 0.52, 0.84],
      horizonColor: [0.55, 0.72, 0.84],
      groundColor: [0.08, 0.08, 0.1],
      sunColor: [1, 0.98, 0.94],
      sunDir: [0, 1, 0],
      iblNeutrality: 0.8,
      iblGroundLift: 0.4,
    });
    // Measure average linear |R - B| in mid-sky band (avoiding sun disc at pole)
    let vividRB = 0;
    let neutRB = 0;
    for (let y = 18; y < 27; y++) {
      for (let x = 0; x < 64; x++) {
        const i = (y * 64 + x) * 4;
        vividRB += Math.abs(srgbByteToLin(vivid[i]!) - srgbByteToLin(vivid[i + 2]!));
        neutRB += Math.abs(srgbByteToLin(neutral[i]!) - srgbByteToLin(neutral[i + 2]!));
      }
    }
    const skyReduction = 1 - neutRB / vividRB;
    assert(
      skyReduction >= 0.75,
      `equirectangular iblNeutrality=0.8 cuts sky |R-B| by >=70% (got ${(skyReduction * 100).toFixed(1)}%)`,
    );
    // Ground hemisphere lift (y=2, near nadir)
    const gi = (2 * 64 + 10) * 4;
    assert(
      neutral[gi]! > vivid[gi]! + 35 && neutral[gi + 1]! > vivid[gi + 1]! + 35,
      `iblGroundLift=0.4 lifts dark ground (${vivid[gi]} -> ${neutral[gi]})`,
    );
  }

  // 5. NOAA/Spencer geographic solar position (golden values matching Rust/Swift/Kotlin)
  {
    assert(dayOfYearFromIsoDate(undefined) === 172, 'default DOY is 172');
    assert(dayOfYearFromIsoDate('2026-06-21') === 172, '2026-06-21 -> 172');
    assert(dayOfYearFromIsoDate('2026-12-21') === 355, '2026-12-21 -> 355');
    assert(dayOfYearFromIsoDate('2024-03-01') === 61, '2024-03-01 leap -> 61');
    assert(dayOfYearFromIsoDate('2026-03-01') === 60, '2026-03-01 -> 60');

    const sfNoon = computeSolarPosition({
      latitude: 37.7749,
      longitude: -122.4194,
      date: '2026-06-21',
      timeOfDay: 12.0,
      tzOffsetHours: -7,
      northYawDeg: 0,
    });
    assert(approx(sfNoon.elevationDeg, 69.130188), `SF noon elev=${sfNoon.elevationDeg}`);
    assert(approx(sfNoon.azimuthDeg, 128.266373), `SF noon az=${sfNoon.azimuthDeg}`);
    assert(approx(sfNoon.declinationDeg, 23.452046), `SF noon decl=${sfNoon.declinationDeg}`);
    assert(approx(sfNoon.eqTimeMinutes, -1.328237), `SF noon eq=${sfNoon.eqTimeMinutes}`);

    const sfEve = computeSolarPosition({
      latitude: 37.7749,
      longitude: -122.4194,
      date: '2026-06-21',
      timeOfDay: 19.5,
      tzOffsetHours: -7,
    });
    assert(approx(sfEve.elevationDeg, 10.602515), `SF 19:30 elev=${sfEve.elevationDeg}`);
    assert(approx(sfEve.azimuthDeg, 291.544214), `SF 19:30 az=${sfEve.azimuthDeg}`);
    assert(approx(sfEve.unitDir[0], -0.914255) && approx(sfEve.unitDir[2], -0.36095), 'SF 19:30 unitDir WNW');

    const sfSunset = computeSolarPosition({
      latitude: 37.7749,
      longitude: -122.4194,
      date: '2026-06-21',
      timeOfDay: 20.0,
      tzOffsetHours: -7,
    });
    assert(approx(sfSunset.elevationDeg, 5.174933) && approx(sfSunset.azimuthDeg, 295.811867), 'SF 20:00 WNW > 295°');

    const sydney = computeSolarPosition({
      latitude: -33.8688,
      longitude: 151.2093,
      date: '2026-12-21',
      timeOfDay: 12.0,
      tzOffsetHours: 10,
    });
    assert(approx(sydney.elevationDeg, 79.439167), `Sydney noon elev=${sydney.elevationDeg}`);
    assert(approx(sydney.azimuthDeg, 351.195438), `Sydney noon az=${sydney.azimuthDeg}`);
    assert(sydney.unitDir[2] < 0, 'Sydney summer noon sun is in the North (-Z)');

    const sfYaw = computeSolarPosition({
      latitude: 37.7749,
      longitude: -122.4194,
      date: '2026-06-21',
      timeOfDay: 19.5,
      tzOffsetHours: -7,
      northYawDeg: 90,
    });
    assert(approx(sfYaw.unitDir[0], 0.36095) && approx(sfYaw.unitDir[2], -0.914255), 'northYaw=90 rotates dir clockwise');
  }

  // 6. parseFogAttribute & xr-trait-schema validators
  {
    assert(parseFogAttribute('none') === null && parseFogAttribute('off') === null && parseFogAttribute('') === null, 'parseFogAttribute off/none/empty -> null');
    const lin = parseFogAttribute('linear #DBE8F2 65 240 auto');
    assert(lin?.type === 'linear' && lin.color === '#dbe8f2' && lin.near === 65 && lin.far === 240 && lin.autoMatchHorizon === true, 'parseFogAttribute linear + auto');
    const exp2 = parseFogAttribute('exp2 #abc 0.008');
    assert(exp2?.type === 'exp2' && exp2.color === '#aabbcc' && approx(exp2.density!, 0.008, 1e-6), 'parseFogAttribute exp2 + #rgb');
    const js = parseFogAttribute('{"type":"linear","color":[0,0.5,1],"near":12,"far":88}');
    assert(js?.color === '#0080ff' && js.near === 12 && js.far === 88, 'parseFogAttribute JSON + RGB array');
    assert(parseSkyTrait({mode: 'twilight', clouds: 0.5, iblNeutrality: 0.8})?.mode === 'twilight', 'parseSkyTrait');
    assert(parseFogTrait({type: 'exp2', color: '#dbe8f2', density: 0.01})?.type === 'exp2', 'parseFogTrait');
    assert(parseSolarTrait({latitude: 37.77, date: '2026-06-21'})?.date === '2026-06-21', 'parseSolarTrait');
  }

  // 7. GLB round-trip (`scene.fog` + `userData.xr.{sky,solar}`) -> `hydrateGLB` -> `ThreeJsView` + neutral IBL PMREM + `camera.far` scaling
  {
    const scene = new THREE.Scene();
    scene.fog = new THREE.Fog(0xdbe8f2, 65, 2400);
    scene.userData.xr = {
      fog: {autoMatchHorizon: true},
      sky: {mode: 'atmospheric', clouds: 0.35, iblNeutrality: 0.8, iblGroundLift: 0.25},
      solar: {
        latitude: 37.7749,
        longitude: -122.4194,
        date: '2026-06-21',
        timeOfDay: 19.5,
        tzOffsetHours: -7,
      },
    };
    scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()));

    const glb = parseGLB(sceneToGLB(scene));
    const sxr = glb.gltf?.scenes?.[0]?.extras?.xr;
    const exportedFog = parseFogFromXR(sxr);
    const exportedSky = parseSkyFromXR(sxr);
    const exportedSolar = parseSolarFromXR(sxr);
    assert(
      exportedFog?.type === 'linear' &&
        exportedFog.color === '#dbe8f2' &&
        exportedFog.near === 65 &&
        exportedFog.far === 2400 &&
        exportedFog.autoMatchHorizon === true,
      'sceneToGLB exports scene.fog + autoMatchHorizon into scenes[0].extras.xr.fog',
    );
    assert(
      exportedSky?.mode === 'atmospheric' &&
        approx(exportedSky.clouds!, 0.35) &&
        approx(exportedSky.iblNeutrality!, 0.8) &&
        approx(exportedSky.iblGroundLift!, 0.25),
      'sceneToGLB exports scenes[0].extras.xr.sky',
    );
    assert(
      exportedSolar && approx(exportedSolar.latitude, 37.7749) && exportedSolar.date === '2026-06-21',
      'sceneToGLB exports scenes[0].extras.xr.solar',
    );

    // three-hydrate round-trip
    const hydrated = hydrateGLBDataToThree(glb, THREE);
    assert(
      hydrated.fog instanceof THREE.Fog && hydrated.fog.near === 65 && hydrated.fog.far === 2400,
      'hydrateGLBDataToThree reconstructs THREE.Fog',
    );
    hydrated.dispose();

    // Exp2 round-trip
    const s2 = new THREE.Scene();
    s2.fog = new THREE.FogExp2(0x112233, 0.015);
    s2.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()));
    const h2 = hydrateGLBDataToThree(parseGLB(sceneToGLB(s2)), THREE);
    assert(
      h2.fog instanceof THREE.FogExp2 && approx(h2.fog.density, 0.015, 1e-5),
      'sceneToGLB + hydrateGLBDataToThree round-trips THREE.FogExp2',
    );
    h2.dispose();

    // ThreeJsView integration + PMREM neutral IBL + reuse + disposal + fog override/restore
    const view = new ThreeJsView(makeMockHost(), makeMockCanvas(), {autoStart: false} as any);
    let bakedTexData: Uint8Array | null = null;
    let bakedTexRef: any = null;
    let bakedTexDisposed = false;
    let bakedTexBakeCount = 0;
    let bakedTexReused = false;
    let envDisposed = false;
    const fakePmrem = {
      dispose() {},
      fromEquirectangular(tex: any, reuseTgt?: any) {
        bakedTexBakeCount++;
        bakedTexData = new Uint8Array(tex.image.data);
        if (bakedTexRef === null) {
          bakedTexRef = tex;
          const origDispose = tex.dispose.bind(tex);
          tex.dispose = () => {
            bakedTexDisposed = true;
            origDispose();
          };
        } else if (bakedTexRef === tex) {
          bakedTexReused = true;
        }
        if (reuseTgt) return reuseTgt;
        return {
          width: 256,
          texture: new THREE.Texture(),
          dispose() {
            envDisposed = true;
          },
        };
      },
    };
    (view as any).pmremGenerator = fakePmrem;
    await view.loadGLBData(glb);

    const skyMat = (view as any).daylightSkyMat;
    assert(
      skyMat && skyMat.isMeshBasicMaterial && !skyMat.isShaderMaterial,
      'ThreeJsView daylight sky dome uses MeshBasicMaterial (NOT ShaderMaterial)',
    );
    assert(
      skyMat.map?.isDataTexture &&
        skyMat.map.mapping === THREE.EquirectangularReflectionMapping &&
        skyMat.fog === false &&
        skyMat.toneMapped === false &&
        skyMat.depthWrite === false &&
        skyMat.depthTest === false,
      'Sky dome uses equirectangular DataTexture with fog=false, toneMapped=false, depth*=false',
    );
    assert(
      bakedTexData !== null && bakedTexRef !== null && !bakedTexDisposed,
      'Neutral IBL baked via fromEquirectangular and persistent IBL texture kept alive for reuse',
    );
    const initialIblVersion = bakedTexRef.version as number;
    const initialEnvTex = (view as any).scene.environment;
    // Verify PMREM IBL texture is more neutral than the vivid visible dome texture
    const domeData = skyMat.map.image.data as Uint8Array;
    const iblData = bakedTexData as unknown as Uint8Array;
    let domeChroma = 0;
    let iblChroma = 0;
    for (let y = 76; y < 110; y++) {
      for (let x = 0; x < 256; x += 4) {
        const i = (y * 256 + x) * 4;
        domeChroma += Math.abs(srgbByteToLin(domeData[i]!) - srgbByteToLin(domeData[i + 2]!));
        iblChroma += Math.abs(srgbByteToLin(iblData[i]!) - srgbByteToLin(iblData[i + 2]!));
      }
    }
    assert(
      1 - iblChroma / domeChroma >= 0.7,
      `PMREM IBL is neutralized while dome stays vivid (${((1 - iblChroma / domeChroma) * 100).toFixed(1)}% reduction)`,
    );

    // Geographic solar position drove daylightSun toward WNW (-X, +Y, -Z)
    const sunPos = (view as any).daylightSun.position;
    assert(sunPos.x < 0 && sunPos.y > 0 && sunPos.z < 0, 'daylightSun positioned in WNW from extras.xr.solar');

    // Fog hydrated + camera.far scaled >= fog.far * 1.25 + horizon auto-match applied
    const vScene = (view as any).scene;
    const vCam = (view as any).camera;
    assert(vScene.fog instanceof THREE.Fog && vScene.fog.far === 2400, 'ThreeJsView hydrated GLB linear fog');
    assert(vCam.far >= 2400 * 1.25, `camera.far scaled past fog.far * 1.25 (got ${vCam.far})`);
    const expectedState = evaluateDaylightState(19.5, 145, null, exportedSolar);
    assert(
      approx(vScene.fog.color.r, expectedState.skyHorizonColor[0], 1e-3),
      'autoMatchHorizon synced fog color to active daylight horizon',
    );

    // Consecutive PMREM bake reuses both neutral IBL DataTexture (incrementing version) and PMREM CubeRenderTarget
    view.setTimeOfDay(17.5);
    getSharedRegistry().lightingRuntimeHost?.flushIbl?.(view);
    assert(
      bakedTexBakeCount >= 2 &&
        bakedTexReused &&
        bakedTexRef.version > initialIblVersion &&
        !bakedTexDisposed &&
        !envDisposed &&
        vScene.environment === initialEnvTex,
      'Consecutive neutral IBL bake reuses st.iblTex (bumping version) and PMREM target without disposal',
    );

    // Explicit fog override, explicit 'none' disable, and null restore
    view.setFog('exp2 #112233 0.02');
    assert(vScene.fog instanceof THREE.FogExp2 && approx(vScene.fog.density, 0.02, 1e-5), 'setFog overrides GLB fog');
    view.setFog('none');
    assert(vScene.fog === null, 'setFog("none") disables GLB fog');
    view.setFog(null);
    assert(vScene.fog instanceof THREE.Fog && vScene.fog.far === 2400, 'setFog(null) restores GLB fog');

    // Clean disposal
    let skyTexDisposed = false;
    const origSkyDispose = skyMat.map.dispose.bind(skyMat.map);
    skyMat.map.dispose = () => {
      skyTexDisposed = true;
      origSkyDispose();
    };
    view.dispose();
    assert(
      skyTexDisposed && bakedTexDisposed && envDisposed,
      'view.dispose() disposes sky DataTexture, cached neutral IBL DataTexture, and PMREM target',
    );

    // PMREMGenerator.fromScene fallback when fromEquirectangular is absent
    const view2 = new ThreeJsView(makeMockHost(), makeMockCanvas(), {autoStart: false} as any);
    let usedFromScene = false;
    (view2 as any).pmremGenerator = {
      dispose() {},
      fromScene() {
        usedFromScene = true;
        return {texture: new THREE.Texture(), dispose() {}};
      },
    };
    await view2.loadGLBData(glb);
    assert(usedFromScene, 'PMREM bake falls back cleanly to fromScene when fromEquirectangular is absent');
    view2.dispose();

    // USDZ preserves fog/sky/solar metadata inside customData dictionary xr
    const usdzBytes = glbToUSDZ(sceneToGLB(scene));
    const usdzText = Buffer.from(usdzBytes).toString('latin1');
    assert(
      usdzText.includes('dictionary fog') &&
        usdzText.includes('dictionary sky') &&
        usdzText.includes('dictionary solar'),
      'glbToUSDZ preserves fog/sky/solar metadata in Root customData dictionary xr',
    );
  }

  // 8. Audit regression tests (P0-1, P1-1, P1-6, P1-7, P1-8, P1-11, P1-12, P2-2, P2-5)
  {
    // P0-1 & P2-2: USDA customData escaping, key filtering, string sky normalization, asset+scene xr merge, clamp negative fog
    const sNeg = new THREE.Scene();
    sNeg.fog = new THREE.Fog(0xabcdef, -50, -10);
    sNeg.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()));
    const negFog = parseGLB(sceneToGLB(sNeg)).gltf?.scenes?.[0]?.extras?.xr?.fog;
    assert(negFog.near === 0 && negFog.far >= 0.01, 'sceneToGLB clamps negative linear fog near/far');
    const sNegExp = new THREE.Scene();
    sNegExp.fog = new THREE.FogExp2(0xabcdef, -0.5);
    sNegExp.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()));
    assert(
      parseGLB(sceneToGLB(sNegExp)).gltf?.scenes?.[0]?.extras?.xr?.fog?.density === 0,
      'sceneToGLB clamps negative exp2 fog density',
    );

    const baseGlb = sceneToGLB(sNeg);
    const parsed = parseGLB(baseGlb);
    parsed.gltf.asset.extras = {
      ...(parsed.gltf.asset.extras || {}),
      xr: {
        fog: {
          type: 'linear',
          color: '#dbe8f2"\n  def Xform "Injected" { string x = "\\bad',
          near: 10,
          far: 100,
          'bad key"': 'nope',
          '123num': 'nope',
          nested: {evil: true},
          nilVal: null,
          arrVal: [1, 2, 3],
        },
      },
    };
    parsed.gltf.scenes[0].extras = {
      xr: {
        bloom: {enabled: true, strength: 0.4, threshold: 0.85, radius: 0.4},
        sky: 'twilight',
        solar: {latitude: 37.7, date: '2026-06-21\\test"'},
      },
    };
    const jsonBuf = Buffer.from(JSON.stringify(parsed.gltf), 'utf8');
    const jsonPad = (4 - (jsonBuf.length % 4)) % 4;
    const jsonChunk = Buffer.concat([jsonBuf, Buffer.alloc(jsonPad, 0x20)]);
    const binBytes = parsed.bin && parsed.bin.byteLength ? Buffer.from(parsed.bin) : Buffer.alloc(0);
    const binPad = (4 - (binBytes.length % 4)) % 4;
    const binChunk = binBytes.length ? Buffer.concat([binBytes, Buffer.alloc(binPad, 0)]) : Buffer.alloc(0);
    const totalLen = 12 + 8 + jsonChunk.length + (binChunk.length ? 8 + binChunk.length : 0);
    const patched = Buffer.alloc(totalLen);
    patched.writeUInt32LE(0x46546c67, 0);
    patched.writeUInt32LE(2, 4);
    patched.writeUInt32LE(totalLen, 8);
    patched.writeUInt32LE(jsonChunk.length, 12);
    patched.writeUInt32LE(0x4e4f534a, 16);
    jsonChunk.copy(patched, 20);
    if (binChunk.length) {
      const bo = 20 + jsonChunk.length;
      patched.writeUInt32LE(binChunk.length, bo);
      patched.writeUInt32LE(0x004e4942, bo + 4);
      binChunk.copy(patched, bo + 8);
    }
    const safeUsda = Buffer.from(glbToUSDZ(patched)).toString('latin1');
    assert(
      safeUsda.includes('dictionary bloom') &&
        safeUsda.includes('dictionary fog') &&
        safeUsda.includes('dictionary sky') &&
        safeUsda.includes('string mode = "twilight"'),
      'P0-1/P2-2: USDA merges asset+scene extras.xr and normalizes string sky to dictionary',
    );
    assert(
      !safeUsda.includes('\n  def Xform "Injected"') &&
        safeUsda.includes('string color = "#dbe8f2\\"  def Xform \\"Injected\\" { string x = \\"\\\\bad"') &&
        !safeUsda.includes('bad key') &&
        !safeUsda.includes('123num') &&
        !safeUsda.includes('nested') &&
        !safeUsda.includes('nilVal') &&
        !safeUsda.includes('arrVal') &&
        !safeUsda.includes('[object Object]') &&
        safeUsda.includes('string date = "2026-06-21\\\\test\\""'),
      'P0-1: USDA escapes quotes/backslashes, strips newlines, and drops invalid keys/null/objects',
    );

    // P1-1, P1-7, P1-11 (opts alias), P2-5 (no redundant PMREM rebake + envTgt disposal on deactivate)
    const callerOpts: Record<string, unknown> = {autoStart: false, sky: 'atmospheric'};
    const vSky = new ThreeJsView(makeMockHost(), makeMockCanvas(), callerOpts as any);
    assert((vSky as any).skyCfg !== callerOpts, 'P1-11: ThreeJsView copies skyCfg instead of aliasing opts');
    assert(
      Boolean((vSky as any).daylightEnvTarget) &&
        (vSky as any).scene.environment === (vSky as any).daylightEnvTarget.texture,
      'P1-1: initDefaultEnvironment triggers onPmremReady and preserves daylight IBL for sky-only constructor',
    );
    // Deactivate sky, install spy pmremGenerator, reactivate to verify synchronous bake + disposal
    vSky.setSkyConfig({sky: null});
    assert(
      (vSky as any).daylightEnvTarget === null &&
        approx((vSky as any).renderer.toneMappingExposure, 1.3, 1e-4),
      'P1-1/P2-5: disabling sky clears daylightEnvTarget and restores 1.3x studio exposure',
    );
    let pmremCalls = 0;
    let skyEnvDisposed = 0;
    const dlTex = new THREE.Texture();
    (vSky as any).pmremGenerator = {
      dispose() {},
      fromEquirectangular() {
        pmremCalls++;
        return {
          texture: dlTex,
          dispose() {
            skyEnvDisposed++;
          },
        };
      },
    };
    vSky.setSkyConfig({sky: 'atmospheric'});
    assert(pmremCalls === 1 && (vSky as any).scene.environment === dlTex, 'P1-1: reactivating sky bakes fresh PMREM');
    const sFog = new THREE.Scene();
    sFog.fog = new THREE.Fog(0xdbe8f2, 50, 2400);
    sFog.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()));
    await vSky.loadGLBData(parseGLB(sceneToGLB(sFog)));
    assert(vSky.getTimeOfDay() === null, 'P1-1: timeOfDay remains null for sky-only daylight');
    assert(
      approx((vSky as any).renderer.toneMappingExposure, 1.0, 1e-4),
      `P1-1: sky-only daylight skips 1.3x studio exposure boost (got ${(vSky as any).renderer.toneMappingExposure})`,
    );
    const sunBeforeX = (vSky as any).daylightSun.position.x;
    vSky.setSunAzimuth(260);
    assert(
      Math.abs((vSky as any).daylightSun.position.x - sunBeforeX) > 1e-2,
      'P1-1: setSunAzimuth refreshes daylightSun when sky-only daylight is active',
    );
    // restoreDefaultEnv keeps daylight env texture when sky-only daylight is active
    (vSky as any).scene.environment = null;
    (vSky as any).restoreDefaultEnv();
    assert(
      (vSky as any).scene.environment === dlTex,
      'P1-1: restoreDefaultEnv preserves daylight IBL under sky-only daylight',
    );
    // fitShadowCastingLight returns early when sky-only daylight is active (no double studio shadow rig)
    let fitStudioCalled = false;
    const origFitStudio = (vSky as any).fitStudioKeyShadowBounds;
    (vSky as any).fitStudioKeyShadowBounds = () => {
      fitStudioCalled = true;
    };
    (vSky as any).fitShadowCastingLight();
    (vSky as any).fitStudioKeyShadowBounds = origFitStudio;
    assert(!fitStudioCalled, 'P1-1: fitShadowCastingLight skips studio shadow fit under sky-only daylight');
    // P1-7: camera.far expands for far=2400 and shrinks back on {type:'none'} / '{"type":"off"}'
    assert((vSky as any).camera.far >= 3000, 'P1-7: camera.far expands for GLB linear fog');
    vSky.setFog({type: 'none'});
    assert(
      (vSky as any).scene.fog === null && (vSky as any).camera.far === 1000,
      `P1-7: setFog({type:'none'}) disables GLB fog and shrinks camera.far back (got ${(vSky as any).camera.far})`,
    );
    vSky.setFog(null);
    assert(
      (vSky as any).scene.fog instanceof THREE.Fog && (vSky as any).camera.far >= 3000,
      'P1-7: setFog(null) restores GLB fog and camera.far',
    );
    vSky.setFog('{"type":"off"}');
    assert(
      (vSky as any).scene.fog === null && (vSky as any).camera.far === 1000,
      'P1-7: setFog(\'{"type":"off"}\') disables GLB fog and shrinks camera.far',
    );
    // P2-5: setFog with autoMatchHorizon updates fog color without forcing a full sky+PMREM rebake
    const skyTexVerBefore = (vSky as any).daylightSkyMat.map.version;
    vSky.setFog('linear #112233 20 80 auto');
    const noonState = evaluateDaylightState(12, 260, null, null);
    assert(
      (vSky as any).daylightSkyMat.map.version === skyTexVerBefore &&
        approx((vSky as any).scene.fog.color.r, noonState.skyHorizonColor[0], 1e-3),
      'P2-5: setFog(auto) syncs fog color from lastSky.horizonColor without redundant sky rebake',
    );
    // P1-1 + P2-5: clearing sky restores 1.3x exposure and disposes daylightEnvTarget
    vSky.setSkyConfig({sky: null});
    assert(
      approx((vSky as any).renderer.toneMappingExposure, 1.3, 1e-4),
      `P1-1: setSkyConfig({sky:null}) restores 1.3x exposure (got ${(vSky as any).renderer.toneMappingExposure})`,
    );
    assert(
      skyEnvDisposed > 0 && (vSky as any).daylightEnvTarget === null,
      'P2-5: deactivateDaylight disposes envTgt to avoid stale IBL flash on reactivation',
    );
    vSky.dispose();

    // P1-8: Horizon continuity across ny=0 in atmospheric and twilight modes at low sun
    for (const mode of ['atmospheric', 'twilight'] as const) {
      const el = (2 * Math.PI) / 180;
      const sunDir: [number, number, number] = [Math.cos(el), Math.sin(el), 0];
      const maxJump = (h: number) => {
        const w = h * 2;
        const px = renderEquirectangularSkyRGBA({
          width: w,
          height: h,
          mode,
          zenithColor: [0.08, 0.16, 0.42],
          horizonColor: [0.55, 0.62, 0.72],
          groundColor: [0.12, 0.1, 0.08],
          sunColor: [1.0, 0.72, 0.42],
          sunDir,
          elevationDeg: 2,
          isNight: false,
        });
        const yLo = h / 2 - 1;
        const yHi = h / 2;
        let mj = 0;
        for (let x = 0; x < w; x++) {
          // Sample away from the crisp 2-deg solar disc edge as well as globally (at h=512 even below sun is smooth)
          const i0 = (yLo * w + x) * 4;
          const i1 = (yHi * w + x) * 4;
          for (let c = 0; c < 3; c++) mj = Math.max(mj, Math.abs(px[i0 + c]! - px[i1 + c]!));
        }
        return mj;
      };
      const j128 = maxJump(128);
      const j512 = maxJump(512);
      assert(
        j512 < 18 && j512 < j128,
        `P1-8: ${mode} horizon continuous across ny=0 (maxJump@128=${j128}, @512=${j512})`,
      );
    }

    // P1-11: normFogObj rejects null/bool/empty-string numeric coercion; hydrateGLBDataToThree validates color/numbers
    const fNull = parseFogAttribute({type: 'linear', color: '#abc', near: null, far: false});
    assert(
      fNull?.near === 10 && fNull?.far === 100,
      `P1-11: normFogObj ignores null/false (got near=${fNull?.near}, far=${fNull?.far})`,
    );
    const fBool = parseFogAttribute({type: 'linear', near: true, far: '250'});
    assert(fBool?.near === 10 && fBool?.far === 250, 'P1-11: normFogObj ignores boolean true and accepts numeric string');
    const fEmpty = parseFogAttribute({type: 'exp2', density: ''});
    assert(approx(fEmpty?.density ?? -1, 0.01, 1e-6), 'P1-11: normFogObj ignores empty string density');
    const badHydrateGlb = parseGLB(sceneToGLB(sFog));
    badHydrateGlb.gltf.scenes[0].extras = {
      xr: {fog: {type: 'linear', color: 'auto', near: -20, far: -5}},
    };
    const hBad = hydrateGLBDataToThree(badHydrateGlb, THREE);
    assert(
      hBad.fog instanceof THREE.Fog &&
        hBad.fog.color.getHexString() === 'dbe8f2' &&
        hBad.fog.near === 0 &&
        hBad.fog.far >= 0.01,
      'P1-11: hydrateGLBDataToThree rejects color:"auto" and clamps negative near/far',
    );
    hBad.dispose();

    // P1-12 & P2-5: NaN guards in neutralizeSkyRgb & renderEquirectangularSkyRGBA, numeric DOY string in parseSolarFromXR
    const nrNan = neutralizeSkyRgb(0.2, 0.3, 0.5, 0.5, 0.4, true, Number.NaN);
    assert(
      nrNan.every((v) => Number.isFinite(v)),
      'P1-12: neutralizeSkyRgb guards NaN groundFactor',
    );
    const pxNan = renderEquirectangularSkyRGBA({
      width: Number.NaN,
      height: Number.NaN,
      mode: 'gradient',
      zenithColor: [0.2, 0.4, 0.8],
      horizonColor: [0.6, 0.7, 0.8],
      groundColor: [0.2, 0.2, 0.2],
      sunColor: [1, 1, 1],
      sunDir: [0, 1, 0],
    });
    assert(pxNan.length === 256 * 128 * 4, 'P1-12: renderEquirectangularSkyRGBA guards NaN width/height');
    assert(
      parseSolarFromXR({solar: {latitude: 37, date: '200'}})?.date === 200,
      'P2-5: parseSolarFromXR accepts numeric day-of-year string',
    );

    // P1-6 & P1-9 structural guards
    const mirrorSrc = fs.readFileSync(
      path.join(findRepoRoot(), 'three-live/src/planar-mirror-core.ts'),
      'utf8',
    );
    assert(
      mirrorSrc.includes('__three_live_daylight_sky__') &&
        mirrorSrc.includes('skyDome.position.copy(this.virtualCamera.position)') &&
        mirrorSrc.includes('finally'),
      'P1-6: planar-mirror-core re-centers daylight sky dome on virtualCamera and restores in finally',
    );
    const authorSrc = fs.readFileSync(
      path.join(findRepoRoot(), 'three-live/src/three-author.ts'),
      'utf8',
    );
    assert(authorSrc.includes('env_xr_json'), 'P1-9: three-author serializes env_xr_json for direct Rust engine');
  }

  // 9. Residual R2: Midnight twilight sky fade below -12 deg & fog="exp2" density inheritance
  {
    const midnightState = evaluateDaylightState(0, 145, null, null);
    assert(
      midnightState.elevationDeg <= -12,
      `R2: midnight solar elevation <= -12 deg (got ${midnightState.elevationDeg})`,
    );
    const W = 64;
    const H = 32;
    const midCommon = {
      width: W,
      height: H,
      zenithColor: midnightState.skyZenithColor,
      horizonColor: midnightState.skyHorizonColor,
      groundColor: midnightState.groundColor,
      sunColor: midnightState.sunColor,
      sunDir: midnightState.lightDirection,
      solarDir: midnightState.sunDirection,
      sunsetGlow: midnightState.sunsetGlow,
      isNight: midnightState.isNight,
      elevationDeg: -20,
      clouds: 0,
    };
    const midTwi = renderEquirectangularSkyRGBA({...midCommon, mode: 'twilight'});
    const midAtm = renderEquirectangularSkyRGBA({...midCommon, mode: 'atmospheric'});
    let maxDiff = 0;
    let sumMidSkyR = 0;
    let midSkySamples = 0;
    for (let y = Math.floor(H * 0.5); y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        for (let c = 0; c < 3; c++) maxDiff = Math.max(maxDiff, Math.abs(midTwi[i + c]! - midAtm[i + c]!));
        if (y < Math.floor(H * 0.85)) {
          sumMidSkyR += midTwi[i]!;
          midSkySamples++;
        }
      }
    }
    const avgMidSkyR = sumMidSkyR / Math.max(1, midSkySamples);
    assert(
      maxDiff === 0 && avgMidSkyR < 65,
      `R2: midnight (elev=-20) twilight sky equals dark atmospheric night sky (maxDiff=${maxDiff}, avgR=${avgMidSkyR.toFixed(1)})`,
    );
    // Dusk (elev=-4) retains vivid warm orange twilight horizon belt.
    const duskTwi = renderEquirectangularSkyRGBA({...midCommon, mode: 'twilight', elevationDeg: -4, isNight: false});
    const horRow = Math.floor(H * 0.54);
    let duskWarm = 0;
    let midWarm = 0;
    for (let x = 0; x < W; x++) {
      const i = (horRow * W + x) * 4;
      duskWarm += duskTwi[i]! - duskTwi[i + 2]!;
      midWarm += midTwi[i]! - midTwi[i + 2]!;
    }
    assert(
      duskWarm > midWarm + 1500,
      `R2: dusk (elev=-4) twilight retains warm horizon glow vs midnight (duskWarm=${duskWarm}, midWarm=${midWarm})`,
    );
    // Omitted elevationDeg + isNight=true also fades twilight to dark night sky.
    const noElevNight = renderEquirectangularSkyRGBA({
      width: W,
      height: H,
      mode: 'twilight',
      zenithColor: midnightState.skyZenithColor,
      horizonColor: midnightState.skyHorizonColor,
      groundColor: midnightState.groundColor,
      sunColor: midnightState.sunColor,
      sunDir: midnightState.lightDirection,
      isNight: true,
      clouds: 0,
    });
    let noElevNightSumR = 0;
    let noElevSamples = 0;
    for (let y = Math.floor(H * 0.5); y < Math.floor(H * 0.85); y++) {
      for (let x = 0; x < W; x++) {
        noElevNightSumR += noElevNight[(y * W + x) * 4]!;
        noElevSamples++;
      }
    }
    const noElevAvgR = noElevNightSumR / Math.max(1, noElevSamples);
    assert(
      noElevAvgR < 65,
      `R2: twilight with omitted elevationDeg + isNight=true stays dark (avgR=${noElevAvgR.toFixed(1)})`,
    );

    // Fog density inheritance when <three-live fog="exp2"> omits numeric params.
    const expScene = new THREE.Scene();
    expScene.fog = new THREE.FogExp2(0x1a2b3c, 0.0025);
    expScene.add(new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), new THREE.MeshStandardMaterial()));
    const expGlb = parseGLB(sceneToGLB(expScene));
    const vFog = new ThreeJsView(makeMockHost(), makeMockCanvas(), {autoStart: false} as any);
    await vFog.loadGLBData(expGlb);
    const fScene = (vFog as any).scene;
    assert(
      fScene.fog instanceof THREE.FogExp2 && approx(fScene.fog.density, 0.0025, 1e-6),
      'R2: baseline scene.extras.xr.fog loads exp2 density 0.0025',
    );
    // Mode-only fog="exp2" preserves sceneFog density & color.
    vFog.setFog('exp2');
    assert(
      fScene.fog instanceof THREE.FogExp2 &&
        approx(fScene.fog.density, 0.0025, 1e-6) &&
        fScene.fog.color.getHexString() === '1a2b3c',
      `R2: setFog("exp2") inherits sceneFog density=0.0025 & color=#1a2b3c (got d=${fScene.fog?.density}, c=${fScene.fog?.color?.getHexString?.()})`,
    );
    // JSON mode-only '{"type":"exp2"}' also preserves sceneFog density & color.
    vFog.setFog('{"type":"exp2"}');
    assert(
      fScene.fog instanceof THREE.FogExp2 &&
        approx(fScene.fog.density, 0.0025, 1e-6) &&
        fScene.fog.color.getHexString() === '1a2b3c',
      'R2: setFog(\'{"type":"exp2"}\') inherits sceneFog density & color',
    );
    // Explicit density overrides sceneFog density while preserving sceneFog color.
    vFog.setFog('exp2 0.008');
    assert(
      fScene.fog instanceof THREE.FogExp2 &&
        approx(fScene.fog.density, 0.008, 1e-6) &&
        fScene.fog.color.getHexString() === '1a2b3c',
      'R2: setFog("exp2 0.008") overrides density to 0.008 and keeps scene color',
    );
    // Mode switch to "linear" preserves color and falls back to 10/100 when sceneFog had no near/far.
    vFog.setFog('linear');
    assert(
      fScene.fog instanceof THREE.Fog &&
        fScene.fog.near === 10 &&
        fScene.fog.far === 100 &&
        fScene.fog.color.getHexString() === '1a2b3c',
      'R2: setFog("linear") switches mode, preserves color, and falls back to near=10/far=100',
    );
    // P2-2: JSON numeric string and negative clamp parity with parseFogAttribute.
    vFog.setFog('{"type":"exp2","density":"0.005"}');
    assert(
      fScene.fog instanceof THREE.FogExp2 &&
        approx(fScene.fog.density, 0.005, 1e-6) &&
        fScene.fog.color.getHexString() === '1a2b3c',
      'P2-2: setFog JSON accepts numeric string density="0.005" and preserves color',
    );
    vFog.setFog('{"type":"exp2","density":-0.5}');
    assert(
      fScene.fog instanceof THREE.FogExp2 && approx(fScene.fog.density, 0, 1e-6),
      'P2-2: setFog JSON clamps negative finite density to 0 (matching "exp2 -0.5")',
    );
    // "off" still disables fog completely.
    vFog.setFog('off');
    assert(fScene.fog === null, 'R2: setFog("off") disables fog completely');
    // null clears explicit override and restores sceneFog.
    vFog.setFog(null);
    assert(
      fScene.fog instanceof THREE.FogExp2 && approx(fScene.fog.density, 0.0025, 1e-6),
      'R2: setFog(null) restores sceneFog exp2 density=0.0025',
    );
    vFog.dispose();

    // Linear scene fog + setFog("linear") preserves scene near/far/color.
    const linScene = new THREE.Scene();
    linScene.fog = new THREE.Fog(0x223344, 35, 420);
    linScene.add(new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), new THREE.MeshStandardMaterial()));
    const vLin = new ThreeJsView(makeMockHost(), makeMockCanvas(), {autoStart: false} as any);
    await vLin.loadGLBData(parseGLB(sceneToGLB(linScene)));
    vLin.setFog('linear');
    const lFog = (vLin as any).scene.fog;
    assert(
      lFog instanceof THREE.Fog &&
        lFog.near === 35 &&
        lFog.far === 420 &&
        lFog.color.getHexString() === '223344',
      `R2: setFog("linear") inherits sceneFog near=35, far=420, color=#223344`,
    );
    vLin.dispose();
  }

  console.log(`P3 Sky/IBL/Fog/Solar tests: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
