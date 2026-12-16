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
      'solar-date',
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

    // ThreeJsView integration + PMREM neutral IBL + disposal + fog override/restore
    const view = new ThreeJsView(makeMockHost(), makeMockCanvas(), {autoStart: false} as any);
    let bakedTexData: Uint8Array | null = null;
    let bakedTexDisposed = false;
    let envDisposed = false;
    const fakePmrem = {
      dispose() {},
      fromEquirectangular(tex: any) {
        bakedTexData = new Uint8Array(tex.image.data);
        const origDispose = tex.dispose.bind(tex);
        tex.dispose = () => {
          bakedTexDisposed = true;
          origDispose();
        };
        return {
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
      bakedTexData !== null && bakedTexDisposed,
      'Neutral IBL baked via fromEquirectangular and temporary IBL texture disposed',
    );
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
    assert(skyTexDisposed && envDisposed, 'view.dispose() disposes sky DataTexture and PMREM target');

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

  console.log(`P3 Sky/IBL/Fog/Solar tests: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
