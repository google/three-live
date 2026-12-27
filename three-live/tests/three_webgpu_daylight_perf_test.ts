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
 * @fileoverview Regression tests for zero-rebuild WebGPU daylight performance
 * (PMREM target reuse, neutral IBL DataTexture reuse, in-place Fog/FogExp2
 * mutation, applyDefaultEnvBalance zero needsUpdate churn, WebGPU horizon-
 * crossing LightsNode cache key invariance + zero night shadow bakes, and
 * WebGL2 parity preservation).
 */

import * as THREE from 'three';
// @ts-ignore Resolved via scripts/build.js alias to node_modules/three/build/three.tsl.js
import {LightsNode} from 'three/tsl';
import {parseGLB} from '../src/glb-utils';
import {installLightingRuntime} from '../src/lighting-runtime';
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
    clientWidth: 640,
    clientHeight: 480,
    style: {},
    getBoundingClientRect: () => ({width: 640, height: 480, left: 0, top: 0}),
    addEventListener: () => {},
    removeEventListener: () => {},
    getContext: () => null,
  } as unknown as HTMLCanvasElement;
}

function makeMockHost(): HTMLElement {
  return {
    clientWidth: 640,
    clientHeight: 480,
    getAttribute: () => null,
    hasAttribute: () => false,
    setAttribute: () => {},
    removeAttribute: () => {},
    dispatchEvent: () => true,
    getBoundingClientRect: () => ({width: 640, height: 480, left: 0, top: 0}),
    appendChild: () => {},
    prepend: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
  } as unknown as HTMLElement;
}

function makeFakeWebGpuView(): {
  view: ThreeJsView;
  renderer: Record<string, any>;
} {
  const fakeRenderer: Record<string, any> = {
    isWebGPURenderer: true,
    domElement: makeMockCanvas(),
    shadowMap: {enabled: true, type: THREE.PCFShadowMap, autoUpdate: true, needsUpdate: false},
    toneMapping: THREE.NeutralToneMapping,
    toneMappingExposure: 1,
    outputColorSpace: THREE.SRGBColorSpace,
    coordinateSystem: 2001,
    backend: {isWebGPUBackend: true},
    info: {autoReset: true, render: {}, memory: {}, reset() {}},
    setPixelRatio() {},
    setSize() {},
    setClearColor() {},
    clear() {},
    render() {},
    dispose() {},
    getRenderTarget: () => null,
    setRenderTarget() {},
    getActiveCubeFace: () => 0,
    getActiveMipmapLevel: () => 0,
  };
  const fakeHandle = {
    renderer: fakeRenderer as unknown as THREE.WebGLRenderer,
    backendType: 'webgpu' as const,
    isAsync: false,
    isWebGPURenderer: true,
    ready: Promise.resolve(),
    dispose() {},
  };
  const view = new ThreeJsView(makeMockHost(), makeMockCanvas(), {
    autoStart: false,
    backendFactory: () => fakeHandle,
  });
  return {view, renderer: fakeRenderer};
}

function makeReusablePmrem(size = 256) {
  let equirectCalls = 0;
  let reusedCalls = 0;
  let allocated = 0;
  let disposed = 0;
  const seenTargets: any[] = [];
  const seenReuseArgs: any[] = [];
  const seenSrcTextures: any[] = [];

  const allocateTarget = () => {
    allocated++;
    const tex = new THREE.Texture();
    (tex as any).isRenderTargetTexture = true;
    tex.name = `reusablePmrem_${allocated}`;
    const tgt = {
      width: size,
      height: size,
      texture: tex,
      dispose() {
        disposed++;
      },
    };
    seenTargets.push(tgt);
    return tgt;
  };

  return {
    pmrem: {
      fromEquirectangular(srcTex: any, reuseTgt: any = null) {
        equirectCalls++;
        seenSrcTextures.push(srcTex);
        seenReuseArgs.push(reuseTgt);
        if (reuseTgt) {
          reusedCalls++;
          return reuseTgt;
        }
        return allocateTarget();
      },
      dispose() {},
    },
    getEquirectCalls: () => equirectCalls,
    getReusedCalls: () => reusedCalls,
    getAllocated: () => allocated,
    getDisposed: () => disposed,
    seenTargets,
    seenReuseArgs,
    seenSrcTextures,
  };
}

function collectVisibleLights(scene: THREE.Scene): THREE.Light[] {
  const out: THREE.Light[] = [];
  const walk = (obj: THREE.Object3D) => {
    if (!obj.visible) return;
    if ((obj as THREE.Light).isLight) out.push(obj as THREE.Light);
    for (const c of obj.children) walk(c);
  };
  walk(scene);
  return out;
}

async function run(): Promise<void> {
  console.log('=== Testing WebGPU Zero-Rebuild Daylight Performance & Parity ===');
  const host = getSharedRegistry().lightingRuntimeHost!;

  // 1. PMREM CubeRenderTarget reuse across time-of-day & solar-date updates,
  //    zero RenderTargetTexture version bumps, disposal on pg replacement / deactivate / dispose.
  {
    const {view} = makeFakeWebGpuView();
    const m1 = makeReusablePmrem(256);
    (view as any).pmremGenerator = m1.pmrem;

    view.setSkyConfig({
      sky: 'atmospheric',
      solarLatitude: 37.7749,
      solarDate: '2026-06-21',
    });
    view.setTimeOfDay(10);

    const scene = (view as any).scene as THREE.Scene;
    const initialTarget = (view as any).daylightEnvTarget;
    const initialEnvTex = scene.environment!;
    const initialEnvTexVersion = initialEnvTex.version;

    assert(
      m1.getAllocated() === 1 && m1.getDisposed() === 0 && Boolean(initialTarget),
      'initial daylight bake allocates exactly 1 PMREM target',
    );

    // Consecutive time-of-day and solar-date rebakes reuse the exact same target & texture reference.
    for (const hour of [12, 15, 18.5, 22.5, 7]) {
      view.setTimeOfDay(hour);
      host.flushIbl?.(view);
    }
    for (const date of ['2026-09-22', '2026-12-21', '2026-03-20']) {
      view.setSkyConfig({solarDate: date});
      host.flushIbl?.(view);
    }

    assert(
      m1.getEquirectCalls() === 9 &&
        m1.getReusedCalls() === 8 &&
        m1.getAllocated() === 1 &&
        m1.getDisposed() === 0 &&
        m1.seenReuseArgs.slice(1).every((arg) => arg === initialTarget),
      `8 consecutive time-of-day/solar-date rebakes reuse initial PMREM target (calls=${m1.getEquirectCalls()}, reused=${m1.getReusedCalls()}, alloc=${m1.getAllocated()}, disposed=${m1.getDisposed()})`,
    );
    assert(
      scene.environment === initialEnvTex &&
        (view as any).daylightEnvTarget === initialTarget &&
        initialEnvTex.version === initialEnvTexVersion,
      'reused PMREM target preserves exact scene.environment identity and never bumps RenderTargetTexture.version',
    );

    // Replacing pmremGenerator allocates on the new generator and disposes the old target cleanly.
    const m2 = makeReusablePmrem(256);
    (view as any).pmremGenerator = m2.pmrem;
    view.setTimeOfDay(13);
    host.flushIbl?.(view);
    assert(
      m2.getAllocated() === 1 &&
        m2.seenReuseArgs[0] === null &&
        m1.getDisposed() === 1 &&
        m2.getDisposed() === 0,
      'replacing pmremGenerator discards previous target (disposed=1) and allocates fresh target on new generator',
    );

    // Mismatched target width also triggers clean reallocation & disposal of old target.
    const wrongSizeTarget = (view as any).daylightEnvTarget;
    wrongSizeTarget.width = 512;
    view.setTimeOfDay(14);
    host.flushIbl?.(view);
    assert(
      m2.getAllocated() === 2 && m2.seenReuseArgs[1] === null && m2.getDisposed() === 1,
      'mismatched PMREM target width falls back to fresh allocation and disposes old target',
    );

    // Deactivating daylight disposes active PMREM target.
    view.setTimeOfDay('off');
    view.setSkyConfig({sky: null, solarLatitude: null, solarDate: null});
    assert(
      m2.getDisposed() === 2 && (view as any).daylightEnvTarget === null,
      'deactivateDaylight disposes cached PMREM target',
    );

    // Re-activating and disposing view disposes the newly allocated target.
    view.setSkyConfig({sky: 'atmospheric'});
    view.setTimeOfDay(12);
    assert(m2.getAllocated() === 3 && m2.getDisposed() === 2, 're-activating allocates new PMREM target');
    view.dispose();
    assert(m2.getDisposed() === 3, 'view.dispose() disposes active PMREM target');
  }

  // 2. fromScene fallback reuse passes {renderTarget: prevTarget} when fromEquirectangular is absent.
  {
    const {view} = makeFakeWebGpuView();
    let calls = 0;
    let allocated = 0;
    let disposed = 0;
    const reuseOpts: any[] = [];
    (view as any).pmremGenerator = {
      dispose() {},
      fromScene(_scene: any, _sigma?: number, _near?: number, _far?: number, opts?: any) {
        calls++;
        reuseOpts.push(opts?.renderTarget ?? null);
        if (opts?.renderTarget) return opts.renderTarget;
        allocated++;
        return {
          width: 256,
          texture: new THREE.Texture(),
          dispose() {
            disposed++;
          },
        };
      },
    };
    view.setSkyConfig({sky: 'atmospheric'});
    view.setTimeOfDay(10);
    const firstTgt = (view as any).daylightEnvTarget;
    view.setTimeOfDay(16);
    host.flushIbl?.(view);
    assert(
      calls === 2 &&
        allocated === 1 &&
        disposed === 0 &&
        reuseOpts[0] === null &&
        reuseOpts[1] === firstTgt &&
        (view as any).daylightEnvTarget === firstTgt,
      'fromScene fallback passes {renderTarget: prevTarget} and reuses it without disposal',
    );
    view.dispose();
    assert(disposed === 1, 'fromScene fallback PMREM target disposed on view.dispose()');
  }

  // 3. Neutral IBL DataTexture reuse across consecutive bakes + disposal on deactivateDaylight and view.dispose().
  {
    const {view} = makeFakeWebGpuView();
    const mock = makeReusablePmrem(256);
    (view as any).pmremGenerator = mock.pmrem;

    view.setSkyConfig({sky: 'atmospheric', iblNeutrality: 0.75, iblGroundLift: 0.2});
    view.setTimeOfDay(9);

    const iblTex1 = mock.seenSrcTextures[0];
    const skyTex = ((view as any).daylightSkyMat as THREE.MeshBasicMaterial).map;
    let ibl1Disposed = 0;
    const origDispose1 = iblTex1.dispose.bind(iblTex1);
    iblTex1.dispose = () => {
      ibl1Disposed++;
      origDispose1();
    };
    const v1 = iblTex1.version as number;

    assert(
      Boolean(iblTex1?.isDataTexture) && iblTex1 !== skyTex && ibl1Disposed === 0,
      'neutral IBL allocates dedicated DataTexture separate from visible sky dome texture',
    );

    view.setTimeOfDay(13);
    host.flushIbl?.(view);
    const v2 = iblTex1.version as number;
    view.setTimeOfDay(17);
    host.flushIbl?.(view);
    const v3 = iblTex1.version as number;

    assert(
      mock.seenSrcTextures[1] === iblTex1 &&
        mock.seenSrcTextures[2] === iblTex1 &&
        v2 > v1 &&
        v3 > v2 &&
        ibl1Disposed === 0,
      `consecutive neutral IBL bakes reuse exact DataTexture and bump version (${v1} -> ${v2} -> ${v3})`,
    );

    // deactivateDaylight disposes cached neutral IBL DataTexture.
    view.setTimeOfDay('off');
    view.setSkyConfig({sky: null, iblNeutrality: null, iblGroundLift: null});
    assert(ibl1Disposed === 1, 'deactivateDaylight disposes cached neutral IBL DataTexture');

    // Re-activating allocates fresh neutral IBL DataTexture, which view.dispose() disposes.
    view.setSkyConfig({sky: 'atmospheric', iblNeutrality: 0.75});
    view.setTimeOfDay(11);
    const iblTex2 = mock.seenSrcTextures[3];
    let ibl2Disposed = 0;
    const origDispose2 = iblTex2.dispose.bind(iblTex2);
    iblTex2.dispose = () => {
      ibl2Disposed++;
      origDispose2();
    };
    assert(iblTex2 !== iblTex1 && ibl2Disposed === 0, 're-activation allocates fresh neutral IBL DataTexture');
    view.dispose();
    assert(ibl2Disposed === 1, 'view.dispose() disposes cached neutral IBL DataTexture');
  }

  // 4. applyDefaultEnvBalance: zero material.needsUpdate churn on clearcoat glass & explicit envMapIntensity.
  {
    const srcScene = new THREE.Scene();
    const clearcoatGlass = new THREE.Mesh(
      new THREE.BoxGeometry(2, 2, 0.05),
      new THREE.MeshPhysicalMaterial({
        name: 'ClearcoatGlass',
        color: 0xdbeafe,
        transparent: true,
        opacity: 0.25,
        roughness: 0.03,
        clearcoat: 1.0,
      }),
    );
    clearcoatGlass.name = 'ClearcoatGlassMesh';

    const explicitEnvMat = new THREE.MeshStandardMaterial({
      name: 'ExplicitEnvMat',
      color: 0xc0c8d0,
      roughness: 0.25,
      metalness: 0.8,
      envMapIntensity: 1.4,
    });
    const explicitMesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), explicitEnvMat);
    explicitMesh.name = 'ExplicitEnvMesh';

    const matteMesh = new THREE.Mesh(
      new THREE.BoxGeometry(2, 0.2, 2),
      new THREE.MeshStandardMaterial({name: 'MatteFloor', color: 0xe5e0d8, roughness: 0.85, metalness: 0}),
    );
    matteMesh.name = 'MatteFloorMesh';

    srcScene.add(clearcoatGlass, explicitMesh, matteMesh);
    const glb = parseGLB(sceneToGLB(srcScene));

    const {view} = makeFakeWebGpuView();
    const mock = makeReusablePmrem(256);
    (view as any).pmremGenerator = mock.pmrem;
    view.setSkyConfig({sky: 'atmospheric'});
    view.setTimeOfDay(10);
    await view.loadGLBData(glb);

    const matOf = (name: string) =>
      ((view as any).meshObjects as THREE.Mesh[]).find((m) => m.name === name)!.material as THREE.MeshPhysicalMaterial;
    const glassM = matOf('ClearcoatGlassMesh');
    const expM = matOf('ExplicitEnvMesh');
    const matteM = matOf('MatteFloorMesh');

    const glassVer0 = glassM.version;
    const expVer0 = expM.version;
    const matteVer0 = matteM.version;
    const envTex0 = (view as any).scene.environment;

    for (const h of [12, 15, 17.5, 18.5, 22.5, 6.5, 10]) {
      view.setTimeOfDay(h);
      host.flushIbl?.(view);
    }

    assert(
      glassM.envMap === envTex0 &&
        expM.envMap === envTex0 &&
        matteM.envMap === null &&
        glassM.version === glassVer0 &&
        expM.version === expVer0 &&
        matteM.version === matteVer0,
      `0 material.needsUpdate churn across 7 daylight PMREM rebakes (glass v:${glassVer0}->${glassM.version}, exp v:${expVer0}->${expM.version}, matte v:${matteVer0}->${matteM.version})`,
    );
    view.dispose();
  }

  // 5. applyFogState in-place mutation preserves Fog / FogExp2 object identity while updating params,
  //    and swaps cleanly across linear <-> exp2 <-> null.
  {
    const {view} = makeFakeWebGpuView();
    const mock = makeReusablePmrem(256);
    (view as any).pmremGenerator = mock.pmrem;
    const scene = (view as any).scene as THREE.Scene;

    view.setSkyConfig({sky: 'atmospheric'});
    view.setFog({type: 'linear', color: 'auto', near: 20, far: 300});
    view.setTimeOfDay(12);
    const linFog0 = scene.fog as THREE.Fog;
    const noonR = linFog0.color.r;
    assert(linFog0 instanceof THREE.Fog && linFog0.near === 20 && linFog0.far === 300, 'initial linear fog created');

    // Scrubbing time-of-day updates horizon-matched color IN-PLACE without replacing scene.fog!
    view.setTimeOfDay(17.75);
    assert(
      scene.fog === linFog0 && Math.abs(linFog0.color.r - noonR) > 0.05,
      'time-of-day scrub mutates linear Fog in-place with identical object reference',
    );

    // Updating linear near/far/color via setFog mutates IN-PLACE too.
    view.setFog({type: 'linear', color: '#224466', near: 40, far: 500});
    assert(
      scene.fog === linFog0 &&
        linFog0.near === 40 &&
        linFog0.far === 500 &&
        linFog0.color.getHex() === 0x224466,
      'linear setFog updates color/near/far in-place on existing THREE.Fog instance',
    );

    // Switching linear -> exp2 constructs a new FogExp2, then subsequent updates mutate it IN-PLACE.
    view.setFog({type: 'exp2', color: '#112233', density: 0.015});
    const expFog0 = scene.fog as THREE.FogExp2;
    assert(
      expFog0 instanceof THREE.FogExp2 && expFog0 !== (linFog0 as unknown) && approx(expFog0.density, 0.015),
      'switching linear -> exp2 constructs THREE.FogExp2',
    );
    view.setTimeOfDay(22.5);
    view.setFog({type: 'exp2', color: '#445566', density: 0.04});
    assert(
      scene.fog === expFog0 && approx(expFog0.density, 0.04) && expFog0.color.getHex() === 0x445566,
      'exp2 daylight/setFog updates color/density in-place on existing THREE.FogExp2 instance',
    );

    // Switching exp2 -> null -> linear works cleanly.
    view.setFog('none');
    assert(scene.fog === null, 'exp2 -> none clears scene.fog to null');
    view.setFog({type: 'linear', color: '#abcdef', near: 5, far: 80});
    const linFog1 = scene.fog as THREE.Fog;
    assert(
      linFog1 instanceof THREE.Fog && linFog1.near === 5 && linFog1.far === 80 && linFog1.color.getHex() === 0xabcdef,
      'none -> linear constructs fresh THREE.Fog cleanly',
    );
    view.dispose();
  }

  // 6. WebGPU horizon-crossing zero-rebuild (real Three.js r187 LightsNode.customCacheKey invariance!)
  //    + zero night shadow bakes + syncShadowState behavior (no shadow.map.dispose on WebGPU).
  {
    const {view, renderer} = makeFakeWebGpuView();
    const mock = makeReusablePmrem(256);
    (view as any).pmremGenerator = mock.pmrem;
    const scene = (view as any).scene as THREE.Scene;

    view.shadowMaps = 'pcf';
    view.setSkyConfig({
      sky: 'atmospheric',
      solarLatitude: 37.7749,
      solarDate: '2026-06-21',
    });
    view.setFog({type: 'linear', color: 'auto', near: 30, far: 400});
    view.setTimeOfDay(10);

    const sun = (view as any).daylightSun as THREE.DirectionalLight;
    const lightsNode = new LightsNode();
    const computeLightsKey = () => {
      lightsNode.setLights(collectVisibleLights(scene));
      return lightsNode.getCacheKey(true);
    };

    const baselineLightsKey = computeLightsKey();
    const baselineEnv = scene.environment;
    const baselineFog = scene.fog;

    // Simulate shadow map already baked once so we can verify night updates never re-dirty it.
    let shadowMapDisposed = 0;
    const fakeShadowMap = {
      dispose() {
        shadowMapDisposed++;
      },
    };
    (sun.shadow as any).map = fakeShadowMap;
    sun.shadow.needsUpdate = false;
    renderer.shadowMap.needsUpdate = false;

    const schedule: Array<{label: string; tod: string | number; expectSunActive: boolean}> = [
      {label: '10:00', tod: 10, expectSunActive: true},
      {label: '14:00', tod: 14, expectSunActive: true},
      {label: 'dusk (-6°)', tod: 'dusk', expectSunActive: false},
      {label: 'night (-18°)', tod: 'night', expectSunActive: false},
      {label: '07:00', tod: 7, expectSunActive: true},
    ];

    for (const step of schedule) {
      sun.shadow.needsUpdate = false;
      renderer.shadowMap.needsUpdate = false;
      view.setTimeOfDay(step.tod);
      host.flushIbl?.(view);
      const key = computeLightsKey();
      assert(
        sun.visible === true && sun.castShadow === true && key === baselineLightsKey,
        `WebGPU ${step.label}: sun.visible & castShadow stay invariant and LightsNode.getCacheKey(true) unchanged (${key} === ${baselineLightsKey})`,
      );
      assert(
        scene.environment === baselineEnv && scene.fog === baselineFog,
        `WebGPU ${step.label}: scene.environment and scene.fog preserve exact identity`,
      );
      if (step.expectSunActive) {
        assert(
          sun.intensity > 0 && sun.shadow.needsUpdate === true,
          `WebGPU ${step.label}: daytime sun intensity > 0 (${sun.intensity.toFixed(2)}) and shadow dirtied for bake`,
        );
      } else {
        assert(
          sun.intensity === 0 &&
            sun.shadow.needsUpdate === false &&
            renderer.shadowMap.needsUpdate === false,
          `WebGPU ${step.label}: below-horizon sun zeroes intensity (${sun.intensity}) with 0 shadow bakes (sunNeeds=${sun.shadow.needsUpdate}, smNeeds=${renderer.shadowMap.needsUpdate})`,
        );
      }
    }

    // At night on WebGPU: syncShadowState(false) disables castShadow; re-enabling sets castShadow=true
    // with shadow.needsUpdate=false, and shaderDirty=true does NOT dispose sun.shadow.map on WebGPU!
    view.setTimeOfDay('night');
    host.syncShadowState(view, false, 2, 8, true);
    assert(
      sun.visible === true &&
        sun.castShadow === false &&
        sun.shadow.needsUpdate === false &&
        (sun.shadow as any).map === fakeShadowMap &&
        shadowMapDisposed === 0,
      'WebGPU syncShadowState(false) disables castShadow at night without disposing sun.shadow.map',
    );

    host.syncShadowState(view, true, 3, 16, true);
    assert(
      sun.visible === true &&
        sun.castShadow === true &&
        sun.shadow.needsUpdate === false &&
        (sun.shadow as any).map === fakeShadowMap &&
        shadowMapDisposed === 0,
      'WebGPU syncShadowState(true) at night sets castShadow=true with needsUpdate=false and keeps sun.shadow.map intact',
    );

    // Even a full ThreeJsView.syncShadowState() (mode change) or invalidateShadowMap() at night
    // keeps 0-intensity WebGPU sun clean and never disposes sun.shadow.map!
    view.shadowMaps = 'pcss';
    view.invalidateShadowMap();
    assert(
      sun.visible === true &&
        sun.castShadow === true &&
        sun.intensity === 0 &&
        sun.shadow.needsUpdate === false &&
        (sun.shadow as any).map === fakeShadowMap &&
        shadowMapDisposed === 0,
      'WebGPU view.shadowMaps="pcss" + invalidateShadowMap() at night keeps 0-intensity sun shadow.needsUpdate=false and does not dispose shadow.map',
    );

    view.dispose();
  }

  // 7. WebGL2 parity with WebGPU: below-horizon dusk/night keeps sun.visible & castShadow invariant
  //    (so NUM_DIR_LIGHTS / NUM_DIR_LIGHT_SHADOWS don't trigger synchronous PBR shader recompiles)
  //    while zeroing intensity and keeping sun.shadow & renderer.shadowMap clean (zero bakes).
  {
    const view = new ThreeJsView(makeMockHost(), makeMockCanvas(), {autoStart: false} as any);
    const mock = makeReusablePmrem(256);
    (view as any).pmremGenerator = mock.pmrem;
    const renderer = (view as any).renderer;
    renderer.shadowMap.enabled = true;

    view.setSkyConfig({sky: 'atmospheric'});
    view.setTimeOfDay(12);
    const sun = (view as any).daylightSun as THREE.DirectionalLight;
    assert(
      !view.isWebGPURenderer && sun.visible === true && sun.castShadow === true && sun.intensity > 0,
      'WebGL2 daytime sun is visible and shadow-casting',
    );

    for (const tod of ['dusk', 'night'] as const) {
      sun.shadow.needsUpdate = false;
      renderer.shadowMap.needsUpdate = false;
      view.setTimeOfDay(tod);
      assert(
        sun.visible === true &&
          sun.castShadow === true &&
          sun.intensity === 0 &&
          sun.shadow.autoUpdate === false &&
          sun.shadow.needsUpdate === false &&
          renderer.shadowMap.needsUpdate === false,
        `WebGL2 ${tod}: keeps sun.visible & castShadow invariant with zero intensity and zero shadow bakes`,
      );
    }

    // Returning to daytime keeps sun visible/casting, restores intensity, and dirties shadow map.
    renderer.shadowMap.needsUpdate = false;
    view.setTimeOfDay(8);
    assert(
      sun.visible === true &&
        sun.castShadow === true &&
        sun.intensity > 0 &&
        sun.shadow.needsUpdate === true &&
        renderer.shadowMap.needsUpdate === true,
      'WebGL2 sunrise re-enables sun intensity and marks shadow map dirty',
    );
    view.dispose();
  }

  // 8. Authored shadow-casting DirectionalLight (excluded from localShadowLights) waking from
  //    intensity 0 -> > 0 after a midday invalidateShadowMap() must re-dirty its shadow map
  //    on both dusk activation and deactivateDaylight() restoration (P1-2 regression guard).
  {
    const {view, renderer} = makeFakeWebGpuView();
    const mock = makeReusablePmrem(256);
    (view as any).pmremGenerator = mock.pmrem;
    const scene = (view as any).scene as THREE.Scene;

    const lampDir = new THREE.DirectionalLight(0xffddaa, 2.5);
    lampDir.name = 'ArchLampDirectional';
    lampDir.castShadow = true;
    lampDir.userData = {xr: {lighting: {role: 'lamp'}}};
    scene.add(lampDir);
    (view as any).sceneLightEntries = [
      {
        light: lampDir,
        originalIntensity: 2.5,
        originalDecay: null,
        trait: {role: 'lamp', duskThreshold: 6, fadeWidth: 10, emissivePeak: 0},
      },
    ];

    view.setSkyConfig({sky: 'atmospheric'});
    view.setTimeOfDay(12);
    // Midday auto-lamp has intensity 0; invalidateShadowMap() skips dirtying 0-intensity lights.
    view.invalidateShadowMap();
    assert(
      lampDir.intensity === 0 && lampDir.castShadow === true && lampDir.shadow.needsUpdate === false,
      'midday auto-lamp directional light has intensity=0 and clean shadow after invalidateShadowMap()',
    );

    // Transition to night: lamp wakes 0 -> >0 and MUST re-dirty its shadow + renderer.shadowMap.
    renderer.shadowMap.needsUpdate = false;
    view.setTimeOfDay('night');
    assert(
      lampDir.intensity > 0 &&
        lampDir.castShadow === true &&
        lampDir.shadow.needsUpdate === true &&
        renderer.shadowMap.needsUpdate === true,
      'authored shadow-casting directional lamp waking 0 -> >0 at night re-dirties shadow.needsUpdate and renderer.shadowMap',
    );

    // Return to midday (intensity 0), clean shadow, then turn daylight + sky off (restores baseline >0).
    view.setTimeOfDay(12);
    view.invalidateShadowMap();
    lampDir.shadow.needsUpdate = false;
    renderer.shadowMap.needsUpdate = false;
    view.setSkyConfig({sky: 'off'});
    view.setTimeOfDay('off');
    assert(
      approx(lampDir.intensity, 2.5) &&
        lampDir.shadow.needsUpdate === true &&
        renderer.shadowMap.needsUpdate === true,
      'deactivateDaylight() restoring authored shadow-casting light from 0 -> >0 re-dirties its shadow map',
    );
    view.dispose();
  }

  // 9. Local shadow-casting PointLight with spare slot keeps castShadow=true across midday/dusk
  //    (so LightsNode / WebGL NUM_POINT_LIGHT_SHADOWS stays invariant without shader recompiles),
  //    stays clean at midday, and re-dirties its shadow map when waking 0 -> >0 at dusk.
  {
    const {view, renderer} = makeFakeWebGpuView();
    renderer.shadowMap.enabled = true;
    const mock = makeReusablePmrem(256);
    (view as any).pmremGenerator = mock.pmrem;
    const scene = (view as any).scene as THREE.Scene;

    const lampPt = new THREE.PointLight(0xffddaa, 1.5, 7);
    lampPt.name = 'PendantPoint';
    lampPt.castShadow = true;
    lampPt.userData = {xr: {lighting: {role: 'interior'}}};
    scene.add(lampPt);
    (view as any).localShadowLights = [lampPt];
    (view as any).maxLocalShadowLights = 4;
    (view as any).sceneLightEntries = [
      {
        light: lampPt,
        originalIntensity: 1.5,
        originalDecay: 2,
        trait: {role: 'interior', duskThreshold: 6, fadeWidth: 10, emissivePeak: 0},
      },
    ];

    const lightsNode = new LightsNode();
    const lightsKey = () => {
      lightsNode.setLights(collectVisibleLights(scene));
      return lightsNode.getCacheKey(true);
    };

    view.setSkyConfig({sky: 'atmospheric'});
    view.setTimeOfDay(12);
    const dayKey = lightsKey();
    assert(
      lampPt.intensity === 0 &&
        lampPt.castShadow === true &&
        lampPt.shadow.autoUpdate === false &&
        lampPt.shadow.needsUpdate === false,
      `midday auto-lamp PointLight keeps castShadow=true (warm slot) with clean static shadow (i=${lampPt.intensity} c=${lampPt.castShadow} au=${lampPt.shadow.autoUpdate} nu=${lampPt.shadow.needsUpdate} smEn=${renderer.shadowMap.enabled})`,
    );

    // Simulate first WebGPU frame allocating shadow.map WITHOUT baking while still dimmed:
    // waking at night MUST still dirty the shadow map because __tlStale was recorded.
    (lampPt.shadow as any).map = {dispose() {}};
    renderer.shadowMap.needsUpdate = false;
    view.setTimeOfDay('night');
    const nightKey = lightsKey();
    assert(
      lampPt.intensity > 0 &&
        lampPt.castShadow === true &&
        nightKey === dayKey &&
        lampPt.shadow.needsUpdate === true &&
        renderer.shadowMap.needsUpdate === true,
      `waking local PointLight 0 -> >0 at night keeps castShadow=true and LightsNode key unchanged (${nightKey} === ${dayKey}) while re-dirtying shadow map`,
    );

    // Once baked (needsUpdate cleared) and cycled night -> midday -> night with no invalidation,
    // skip redundant re-bake; an invalidateShadowMap() while dimmed MUST trigger a re-bake on wake.
    lampPt.shadow.needsUpdate = false;
    view.setTimeOfDay(12);
    renderer.shadowMap.needsUpdate = false;
    view.setTimeOfDay('night');
    assert(
      lampPt.intensity > 0 &&
        lampPt.shadow.needsUpdate === false &&
        renderer.shadowMap.needsUpdate === false,
      'baked warm local PointLight skips redundant re-bake across clean night -> day -> night',
    );
    view.setTimeOfDay(12);
    view.invalidateShadowMap();
    renderer.shadowMap.needsUpdate = false;
    view.setTimeOfDay('night');
    assert(
      lampPt.shadow.needsUpdate === true && renderer.shadowMap.needsUpdate === true,
      'warm local PointLight invalidated while dimmed re-bakes on next wake',
    );
    view.dispose();
  }

  console.log(`=== WebGPU Daylight Perf tests: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
