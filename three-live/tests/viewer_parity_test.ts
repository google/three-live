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
import {parseHotspotVector, updateHotspotsForElement} from '../src/hotspots';
import {installLightingRuntime} from '../src/lighting-runtime';
import {getSharedRegistry} from '../src/plugin';
import {
  extractUltraHDR,
  floatToHalf,
  isHdrUrl,
  isJpegUrl,
  isRGBEBuffer,
  parseGainMapXmp,
  parseIso21496Metadata,
  parseRGBEBuffer,
  reconstructUltraHDR,
} from '../src/rgbe-env';
import {sceneToGLB} from '../src/three-convert';
import {
  computeDirectionalShadowNormalBias,
  computeDirectionalShadowSlopeBias,
  computeTightDirectionalShadowBounds,
  MAX_AUTO_SHADOW_NORMAL_BIAS,
  MAX_EXPLICIT_SHADOW_NORMAL_BIAS,
  MIN_AUTO_SHADOW_NORMAL_BIAS,
  resolveShadowFilterConfig,
  ThreeJsView,
} from '../src/three-js-view';
import {ThreeLiveElement} from '../src/three-live-element';
import {activateViewerAR, createGLBUSDZBlob} from '../src/viewer-ar';

installLightingRuntime();

let passed = 0;
let failed = 0;

function assert(cond: boolean, msg: string): void {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error('FAIL:', msg);
  }
}

/** Builds a valid uncompressed Radiance RGBE (.hdr) file buffer. */
function makeUncompressedHdr(
  width: number,
  height: number,
  pixels: Array<[number, number, number, number]>,
  orientation = `-Y ${height} +X ${width}`,
): ArrayBuffer {
  const header = `#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n${orientation}\n`;
  const hdrBytes = new TextEncoder().encode(header);
  const out = new Uint8Array(hdrBytes.length + width * height * 4);
  out.set(hdrBytes, 0);
  let off = hdrBytes.length;
  for (let i = 0; i < width * height; i++) {
    const p = pixels[i] ?? [0, 0, 0, 0];
    out[off++] = p[0];
    out[off++] = p[1];
    out[off++] = p[2];
    out[off++] = p[3];
  }
  return out.buffer;
}

/** Builds a valid new-style RLE Radiance RGBE (.hdr) file buffer (width >= 8). */
function makeNewRleHdr(
  width: number,
  height: number,
  rVal: number,
  gVal: number,
  bVal: number,
  eVal: number,
): ArrayBuffer {
  const header = `#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y ${height} +X ${width}\n`;
  const chunks: number[] = [...new TextEncoder().encode(header)];
  for (let y = 0; y < height; y++) {
    // New-style RLE scanline magic: 2, 2, w_hi, w_lo
    chunks.push(2, 2, (width >> 8) & 0xff, width & 0xff);
    const channels = [rVal, gVal, bVal, eVal];
    for (let ch = 0; ch < 4; ch++) {
      // Mix literal run (2 bytes) + RLE run (remaining width - 2 bytes)
      chunks.push(2, channels[ch], channels[ch]);
      const rem = width - 2;
      chunks.push(128 + rem, channels[ch]);
    }
  }
  return new Uint8Array(chunks).buffer;
}

function bufferToBase64(buf: ArrayBuffer): string {
  return Buffer.from(new Uint8Array(buf)).toString('base64');
}

function halfToFloat(h: number): number {
  const s = (h & 0x8000) >> 15;
  const e = (h & 0x7c00) >> 10;
  const f = h & 0x03ff;
  if (e === 0) return (s ? -1 : 1) * Math.pow(2, -14) * (f / 1024);
  if (e === 31) return f ? NaN : s ? -Infinity : Infinity;
  return (s ? -1 : 1) * Math.pow(2, e - 15) * (1 + f / 1024);
}

function makeMockCanvas() {
  return {
    width: 640,
    height: 480,
    style: {cssText: '', touchAction: ''},
    getBoundingClientRect: () => ({left: 0, top: 0, width: 640, height: 480}),
    addEventListener: () => {},
    removeEventListener: () => {},
    getContext: () => null,
  } as unknown as HTMLCanvasElement;
}

function makeMockHost(capabilitiesAttr: string | null = null) {
  return {
    getAttribute: (k: string) => (k === 'capabilities' ? capabilitiesAttr : null),
    hasAttribute: (k: string) => k === 'capabilities' && capabilitiesAttr !== null,
    setAttribute: () => {},
    removeAttribute: () => {},
    dispatchEvent: () => true,
    getBoundingClientRect: () => ({width: 640, height: 480}),
    appendChild: () => {},
    prepend: () => {},
  } as unknown as HTMLElement;
}

async function run(): Promise<void> {
  console.log('=== Testing PR 6: Core Hotspots, RGBE .hdr & Viewer glbToUSDZ AR ===');

  // 1. Core Hotspots without studio plugin
  {
    const savedPlugins = [...getSharedRegistry().plugins];
    getSharedRegistry().plugins.length = 0; // Zero plugins registered!
    try {
      const p1 = parseHotspotVector('0.5m 1.25m -0.4m');
      assert(
        p1 !== null && p1[0] === 0.5 && p1[1] === 1.25 && p1[2] === -0.4,
        'parseHotspotVector parses meter-suffixed vectors',
      );
      assert(parseHotspotVector('bad data') === null, 'parseHotspotVector rejects NaN input');

      let cameraChanges = 0;
      const hotspotAttrs = new Map<string, string>([
        ['slot', 'hotspot-front'],
        ['data-position', '0m 0m 0.5m'],
        ['data-normal', '0 0 1'],
      ]);
      const hotspotEl: any = {
        tagName: 'BUTTON',
        style: {} as Record<string, string>,
        getAttribute: (k: string) => hotspotAttrs.get(k) ?? null,
        setAttribute: (k: string, v: string) => hotspotAttrs.set(k, v),
        removeAttribute: (k: string) => hotspotAttrs.delete(k),
        hasAttribute: (k: string) => hotspotAttrs.has(k),
      };

      const hostEl: any = {
        mockHotspots: [hotspotEl],
        querySelectorAll: () => [hotspotEl],
        getAttribute: () => null,
        hasAttribute: () => false,
        setAttribute: () => {},
        removeAttribute: () => {},
        getBoundingClientRect: () => ({width: 640, height: 480}),
        appendChild: () => {},
        prepend: () => {},
      };

      const view = new ThreeJsView(hostEl, makeMockCanvas(), {
        autoStart: false,
        onCameraChange: () => {
          cameraChanges++;
          updateHotspotsForElement(hostEl, view);
        },
      });
      hostEl.viewer = view;
      view.setInitialCamera(0, 90, 3);
      view.jumpCameraToGoal();
      updateHotspotsForElement(hostEl, view);

      assert(
        hotspotEl.style.opacity === '1' &&
          hotspotEl.hasAttribute('data-visible') &&
          !hotspotEl.hasAttribute('data-occluded'),
        'front-facing hotspot is visible with data-visible and no studio plugin',
      );
      assert(
        hotspotEl.style.transform.includes('320px, 240px'),
        'center-front hotspot projects to viewport center (320, 240)',
      );

      // Orbit camera to back (theta = 180deg) -> onCameraChange fires and occludes hotspot
      const changesBefore = cameraChanges;
      view.setCamera(180, 90, 3);
      view.jumpCameraToGoal();
      assert(
        cameraChanges > changesBefore,
        'ThreeJsView fires onCameraChange when camera orbits',
      );
      assert(
        hotspotEl.style.opacity === '0' &&
          hotspotEl.hasAttribute('data-occluded') &&
          !hotspotEl.hasAttribute('data-visible'),
        'back-facing hotspot smoothly fades out and flips to data-occluded',
      );

      // Return to front, then spin turntable by 180deg -> hotspot follows model and occludes!
      view.setCamera(0, 90, 3);
      view.jumpCameraToGoal();
      assert(hotspotEl.style.opacity === '1', 'hotspot reappears from front');
      view.resetTurntableRotation(Math.PI);
      assert(
        hotspotEl.style.opacity === '0' && hotspotEl.hasAttribute('data-occluded'),
        'turntable rotation updates hotspot orientation and occludes turned-away hotspot',
      );

      // Orthographic camera projection, target pan, and FOV changes trigger onCameraChange
      view.resetTurntableRotation(0);
      const changesBeforeProj = cameraChanges;
      view.setCameraProjection('orthographic');
      assert(
        cameraChanges > changesBeforeProj,
        'setCameraProjection fires onCameraChange to reposition hotspots',
      );
      const changesBeforeTarget = cameraChanges;
      view.setTarget(0.25, 0, 0);
      assert(
        cameraChanges > changesBeforeTarget,
        'setTarget fires onCameraChange to reposition hotspots',
      );
      view.setTarget(null);
      const changesBeforeFov = cameraChanges;
      view.setFieldOfView(60);
      assert(
        cameraChanges > changesBeforeFov,
        'setFieldOfView fires onCameraChange to reposition hotspots',
      );
      const orthoProj = view.projectPointToScreen([0, 0, 0.5], [0, 0, 1]);
      assert(
        orthoProj !== null &&
          orthoProj.visible &&
          Math.abs(orthoProj.x - 320) < 1 &&
          Math.abs(orthoProj.y - 240) < 1,
        'projectPointToScreen supports orthographic camera projection',
      );

      // Legacy ThreeView.update(dt) compatibility (used by examples/three/index.html)
      assert(typeof view.update === 'function', 'ThreeJsView exposes public update(dt)');
      view.setCamera(45, 10, 3);
      view.update(0);
      view.update(0.016);
      assert(
        Math.abs((view as any).currTheta - 0) > 0,
        'ThreeJsView.update(dt) advances camera damping and updates transforms',
      );

      // Runtime shadowMaps mode switching ('off' | 'pcf' | 'pcss' | 'auto')
      view.setShadow(0.8);
      assert(view.shadowMaps === 'auto', 'shadowMaps defaults to auto');
      view.shadowMaps = 'off';
      assert(
        view.shadowMaps === 'off' &&
          (view as any).renderer.shadowMap.enabled === false &&
          (view as any).studioKeyLight.castShadow === false,
        'shadowMaps="off" disables WebGL shadow maps and key light castShadow',
      );
      view.shadowMaps = 'pcf';
      const pcfRadius = (view as any).studioKeyLight.shadow.radius;
      assert(
        view.shadowMaps === 'pcf' &&
          (view as any).renderer.shadowMap.enabled === true &&
          (view as any).renderer.shadowMap.type === THREE.PCFShadowMap &&
          (view as any).studioKeyLight.castShadow === true,
        'shadowMaps="pcf" enables crisp PCF shadow maps on studioKeyLight',
      );
      view.shadowMaps = 'pcss';
      const pcssRadius = (view as any).studioKeyLight.shadow.radius;
      assert(
        view.shadowMaps === 'pcss' &&
          (view as any).renderer.shadowMap.enabled === true &&
          (view as any).renderer.shadowMap.type === THREE.PCFShadowMap &&
          (view as any).renderer.shadowMap.type !== THREE.VSMShadowMap &&
          pcssRadius > pcfRadius,
        'shadowMaps="pcss" uses bleed-free PCFShadowMap (not VSM) with wider soft penumbra radius',
      );

      // Directional shadow normalBias: texel-scaled & capped at 20 mm (< 44 mm exterior door)
      // on large architectural/outdoor lots (r = 28 m, half = 39.2 m).
      assert(
        MIN_AUTO_SHADOW_NORMAL_BIAS === 0.001 &&
          MAX_AUTO_SHADOW_NORMAL_BIAS === 0.02 &&
          MAX_EXPLICIT_SHADOW_NORMAL_BIAS === 0.2,
        'shadow normalBias bounds match cross-platform contract',
      );
      const bias4k = computeDirectionalShadowNormalBias(39.2, 4096);
      assert(
        Math.abs(bias4k - ((2 * 39.2) / 4096) * 0.85) < 1e-6 && bias4k <= 0.02,
        `r=28m @ 4096^2 auto normalBias is ~16.3mm <= 20mm (got ${bias4k.toFixed(5)})`,
      );
      assert(
        computeDirectionalShadowNormalBias(39.2, 2048) === 0.02,
        'r=28m @ 2048^2 auto normalBias caps at 20mm (no 56mm door light leak)',
      );
      assert(
        computeDirectionalShadowNormalBias(0.35, 2048) === 0.001,
        'tiny scene auto normalBias floors at 1mm',
      );
      assert(
        computeDirectionalShadowNormalBias(39.2, 2048, 0.035) === 0.035 &&
          computeDirectionalShadowNormalBias(39.2, 2048, 0.9) === 0.2 &&
          computeDirectionalShadowNormalBias(39.2, 2048, 0) === 0 &&
          computeDirectionalShadowNormalBias(39.2, 2048, -0.1) === 0,
        'explicit authored extras.shadow.normalBias is honored and clamped to [0, 0.2]',
      );
      assert(
        resolveShadowFilterConfig('pcss').useVsm === false &&
          resolveShadowFilterConfig('pcss').radius > resolveShadowFilterConfig('pcf').radius &&
          resolveShadowFilterConfig('auto').radius > resolveShadowFilterConfig('pcf').radius,
        'resolveShadowFilterConfig disables VSM and widens PCF radius for auto/pcss',
      );

      // Tight light-space AABB frustum fitting & hardware slope-scaled bias (grazing acne fix
      // preserving PR #571 eave contact / 20 mm normalBias cap).
      const orMin: [number, number, number] = [-12.02, -7.01, -18.0];
      const orMax: [number, number, number] = [8.68, 16.29, 19.59];
      const orCenter: [number, number, number] = [-1.67, 4.64, 0.795];
      const winterDir: [number, number, number] = [-0.925, 0.358, 0.124];
      const winterTight = computeTightDirectionalShadowBounds(orMin, orMax, winterDir, orCenter);
      const oldSpan = 23.52 * 1.6;
      assert(
        winterTight.right - winterTight.left < oldSpan * 1.25 &&
          winterTight.top - winterTight.bottom < oldSpan * 1.0 &&
          winterTight.far - winterTight.near < oldSpan * 1.2 &&
          Math.abs((winterTight.right - winterTight.left) - (winterTight.top - winterTight.bottom)) > 5 &&
          winterTight.halfExtent < oldSpan * 0.65,
        `tight light-space AABB shrinks open-reach winter frustum vs 75.3m square (W=${(winterTight.right - winterTight.left).toFixed(1)}m H=${(winterTight.top - winterTight.bottom).toFixed(1)}m D=${(winterTight.far - winterTight.near).toFixed(1)}m)`,
      );
      const zenithTight = computeTightDirectionalShadowBounds(orMin, orMax, [0, 1, 0], orCenter);
      assert(
        zenithTight.up[2] === 1 &&
          Number.isFinite(zenithTight.left) &&
          zenithTight.right > zenithTight.left &&
          zenithTight.far > zenithTight.near,
        'computeTightDirectionalShadowBounds handles zenith [0,1,0] non-degenerately',
      );
      const smallTight = computeTightDirectionalShadowBounds(
        [-0.05, -0.05, -0.05],
        [0.05, 0.05, 0.05],
        [0, 1, 0],
        [0, 0, 0],
        0.5,
      );
      assert(
        smallTight.halfExtent >= 0.5 && smallTight.far > smallTight.near,
        'computeTightDirectionalShadowBounds enforces minHalf floor for tiny objects',
      );
      const slope1k = computeDirectionalShadowSlopeBias(2, 0.02, (2 * winterTight.halfExtent) / 1024);
      const slope2k = computeDirectionalShadowSlopeBias(2, computeDirectionalShadowNormalBias(winterTight.halfExtent, 2048), (2 * winterTight.halfExtent) / 2048);
      const slopePcf = computeDirectionalShadowSlopeBias(1, 0.015, 0.018);
      const slopePcss = computeDirectionalShadowSlopeBias(3.5, 0.02, 0.04);
      assert(
        slope1k > slope2k &&
          slope1k >= 2.0 &&
          slope1k <= 3.5 &&
          slope2k >= 1.5 &&
          slopePcf < slope2k &&
          slopePcss > slope1k &&
          slopePcss <= 3.5,
        `computeDirectionalShadowSlopeBias scales with filterRadius and residual texel deficit (1k=${slope1k.toFixed(2)}, 2k=${slope2k.toFixed(2)}, pcf=${slopePcf.toFixed(2)}, pcss=${slopePcss.toFixed(2)})`,
      );

      // End-to-end ThreeJsView fitShadowCastingLight / fitStudioKeyShadowBounds / applyDaylight on r = 28 m
      (view as any).bounds = {
        center: [0, 3, 0],
        min: [-20, 0, -18],
        max: [20, 10, 18],
        radius: 28,
      };
      const sceneDir = new THREE.DirectionalLight(0xffffff, 3.0);
      sceneDir.name = 'SunKey';
      sceneDir.position.set(10, 20, 10);
      (view as any).scene.add(sceneDir, sceneDir.target);
      (view as any).hasSceneLights = true;
      (view as any).sceneLightEntries = [{light: sceneDir, originalIntensity: 3.0}];
      (view as any).gltf = {
        extensions: {
          KHR_lights_punctual: {
            lights: [{name: 'SunKey', type: 'directional', extras: {shadow: {cast: true}}}],
          },
        },
      };
      view.setShadowMapSize(2048);
      const sceneDirTightHalf =
        Math.max(
          sceneDir.shadow.camera.right - sceneDir.shadow.camera.left,
          sceneDir.shadow.camera.top - sceneDir.shadow.camera.bottom,
        ) * 0.5;
      const expectedSceneDir4k = computeDirectionalShadowNormalBias(sceneDirTightHalf, 4096);
      assert(
        sceneDirTightHalf < 28 * 1.4 &&
          sceneDir.shadow.normalBias === 0.02 &&
          sceneDir.shadow.radius === resolveShadowFilterConfig('pcss').radius,
        `fitShadowCastingLight uses tight AABB (half=${sceneDirTightHalf.toFixed(2)}m) and caps normalBias at 0.02m at 2048^2 (got ${sceneDir.shadow.normalBias})`,
      );
      view.setShadowMapSize(4096);
      assert(
        Math.abs(sceneDir.shadow.normalBias - expectedSceneDir4k) < 1e-6 &&
          sceneDir.shadow.normalBias <= 0.02,
        `fitShadowCastingLight scales normalBias to tight 4096^2 texel size (got ${sceneDir.shadow.normalBias}, exp ${expectedSceneDir4k})`,
      );
      // Untouched Three.js default normalBias=0 serialized in extras.shadow falls back to
      // texel-scaled auto bias (prevents disabling normalBias on compiled GLBs).
      (view as any).gltf.extensions.KHR_lights_punctual.lights[0].extras.shadow.normalBias = 0;
      (view as any).fitShadowCastingLight();
      assert(
        Math.abs(sceneDir.shadow.normalBias - expectedSceneDir4k) < 1e-6,
        `extras.shadow.normalBias=0 falls back to auto texel-scaled bias (got ${sceneDir.shadow.normalBias})`,
      );
      // Explicit authored normalBias > 0 is honored and clamped to 0.2; userData.shadow takes
      // precedence without falling through to a same-named sibling in rawKhr.
      (view as any).gltf.extensions.KHR_lights_punctual.lights[0].extras.shadow.normalBias = 0.035;
      (view as any).fitShadowCastingLight();
      assert(
        sceneDir.shadow.normalBias === 0.035,
        'explicit extras.shadow.normalBias=0.035 is preserved in fitShadowCastingLight',
      );
      (view as any).gltf.extensions.KHR_lights_punctual.lights[0].extras.shadow.normalBias = 0.75;
      (view as any).fitShadowCastingLight();
      assert(
        sceneDir.shadow.normalBias === 0.2,
        'explicit extras.shadow.normalBias=0.75 clamps to 0.2 in fitShadowCastingLight',
      );
      // userData.shadow with normalBias: 0 (no explicit override) does NOT fall through to name map
      sceneDir.userData = {shadow: {cast: true, normalBias: 0}};
      (view as any).fitShadowCastingLight();
      assert(
        Math.abs(sceneDir.shadow.normalBias - expectedSceneDir4k) < 1e-6,
        'userData.shadow without explicit >0 normalBias uses auto bias instead of sibling name map',
      );
      // Daylight sun & studio key receive bounded normalBias on r = 28 m, and exiting daylight
      // re-fits sceneDir/studioKeyLight after setShadowMapSize() changed during daylight.
      (view as any).timeOfDay = 14;
      (view as any).applyDaylight();
      const dayBias4k = (view as any).daylightSun.shadow.normalBias;
      view.setShadowMapSize(2048);
      const dayBias2k = (view as any).daylightSun.shadow.normalBias;
      assert(
        dayBias4k > 0.001 && dayBias4k <= 0.02 && dayBias2k > dayBias4k && dayBias2k <= 0.02,
        `daylightSun normalBias is bounded and updates on setShadowMapSize (4k=${dayBias4k}, 2k=${dayBias2k})`,
      );
      // Exiting daylight must re-fit sceneDir to the new 2048 mapSize (0.02 m capped bias).
      (view as any).timeOfDay = null;
      (view as any).applyDaylight();
      assert(
        sceneDir.shadow.mapSize.x === 2048 && sceneDir.shadow.normalBias === 0.02,
        `exiting daylight re-fits sceneDir mapSize & normalBias (size=${sceneDir.shadow.mapSize.x}, nb=${sceneDir.shadow.normalBias})`,
      );
      (view as any).hasSceneLights = false;
      (view as any).fitStudioKeyShadowBounds();
      assert(
        (view as any).studioKeyLight.shadow.normalBias <= 0.02 &&
          (view as any).studioKeyLight.shadow.normalBias >= 0.001,
        `fitStudioKeyShadowBounds caps normalBias <= 0.02m (got ${(view as any).studioKeyLight.shadow.normalBias})`,
      );
      // Directional bias & tight daylight depth range (prevents eave light leaks at low sun angles).
      assert(
        (view as any).daylightSun.shadow.bias === -0.0002 &&
          (view as any).studioKeyLight.shadow.bias === -0.0002,
        'daylightSun and studioKeyLight match fitShadowCastingLight bias (-0.0002)',
      );
      (view as any).bounds = {
        center: orCenter,
        min: orMin,
        max: orMax,
        radius: 23.52,
      };
      (view as any).timeOfDay = 13;
      (view as any).applyDaylight();
      const dayCam = (view as any).daylightSun.shadow.camera;
      const depthShiftM =
        Math.abs((view as any).daylightSun.shadow.bias) * (dayCam.far - dayCam.near);
      assert(
        dayCam.right - dayCam.left < 60 &&
          dayCam.top - dayCam.bottom < 60 &&
          dayCam.far - dayCam.near < 55 &&
          dayCam.near >= 0.1 &&
          depthShiftM < 0.015,
        `daylight shadow camera tightly brackets open-reach AABB (W=${(dayCam.right - dayCam.left).toFixed(1)}, H=${(dayCam.top - dayCam.bottom).toFixed(1)}, D=${(dayCam.far - dayCam.near).toFixed(1)}, shift=${(depthShiftM * 100).toFixed(2)}cm)`,
      );
      (view as any).bounds = {
        center: [0, 0, 0],
        min: [-1, -1, -1],
        max: [1, 1, 1],
        radius: 1,
      };
      (view as any).applyDaylight();
      assert(
        dayCam.near >= 0.1 &&
          dayCam.far - dayCam.near < 6 &&
          dayCam.right - dayCam.left < 6,
        `daylight shadow camera fits small r=1m scene tightly (W=${(dayCam.right - dayCam.left).toFixed(2)}, near=${dayCam.near.toFixed(2)}, far=${dayCam.far.toFixed(2)})`,
      );
      (view as any).timeOfDay = null;
      (view as any).applyDaylight();
      // Preserve material.side in the shadow pass instead of Three.js's FrontSide -> BackSide flip,
      // while keeping explicit author shadowSide overrides intact, and apply hardware slope-scaled
      // polygonOffset on directional shadow passes (WebGL2 & WebGPU) without leaking onto spot/point.
      const frontMat = new THREE.MeshStandardMaterial({side: THREE.FrontSide});
      const doubleMat = new THREE.MeshStandardMaterial({side: THREE.DoubleSide});
      const customBackMat = new THREE.MeshStandardMaterial({
        side: THREE.FrontSide,
        shadowSide: THREE.BackSide,
      });
      const frontMesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), frontMat);
      const doubleMesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), doubleMat);
      const customMesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), customBackMat);
      const prevMeshes = (view as any).meshObjects;
      (view as any).meshObjects = [frontMesh, doubleMesh, customMesh];
      (view as any).syncShadowState();
      assert(
        frontMat.shadowSide === THREE.FrontSide &&
          doubleMat.shadowSide === THREE.DoubleSide &&
          customBackMat.shadowSide === THREE.BackSide,
        'syncShadowState sets shadowSide=material.side when null and preserves explicit shadowSide',
      );
      // WebGL2 shared MeshDepthMaterial: sets polygonOffset in onBeforeShadow & restores in onAfterShadow.
      const glDepthMat = new THREE.MeshDepthMaterial();
      frontMesh.onBeforeShadow(null as any, frontMesh, null as any, (view as any).studioKeyLight.shadow.camera, frontMesh.geometry, glDepthMat, null as any);
      const appliedGl = glDepthMat.polygonOffset && glDepthMat.polygonOffsetFactor >= 1.0 && glDepthMat.polygonOffsetUnits === 1;
      frontMesh.onAfterShadow(null as any, frontMesh, null as any, (view as any).studioKeyLight.shadow.camera, frontMesh.geometry, glDepthMat, null as any);
      const restoredGl = !glDepthMat.polygonOffset && glDepthMat.polygonOffsetFactor === 0 && glDepthMat.polygonOffsetUnits === 0;
      // Spot/Point PerspectiveCamera must NOT receive directional slope bias.
      const spotCam = new THREE.PerspectiveCamera();
      frontMesh.onBeforeShadow(null as any, frontMesh, null as any, spotCam, frontMesh.geometry, glDepthMat, null as any);
      const spotUntouched = !glDepthMat.polygonOffset;
      // WebGPU per-light shadow NodeMaterial (`isShadowPassMaterial === true`): sets polygonOffset directly.
      const gpuShadowMat: any = {isShadowPassMaterial: true, polygonOffset: false, polygonOffsetFactor: 0, polygonOffsetUnits: 0};
      frontMesh.onBeforeShadow(null as any, frontMesh, null as any, (view as any).studioKeyLight.shadow.camera, frontMesh.geometry, gpuShadowMat, null as any);
      const appliedGpu = gpuShadowMat.polygonOffset && gpuShadowMat.polygonOffsetFactor >= 1.0 && gpuShadowMat.polygonOffsetUnits === 1;
      frontMesh.onAfterShadow(null as any, frontMesh, null as any, (view as any).studioKeyLight.shadow.camera, frontMesh.geometry, gpuShadowMat, null as any);
      assert(
        appliedGl && restoredGl && spotUntouched && appliedGpu && gpuShadowMat.polygonOffset,
        `directional slope-bias hook works across WebGL2 & WebGPU without leaking to spot/point (gl=${appliedGl}/${restoredGl}, spot=${spotUntouched}, gpu=${appliedGpu})`,
      );
      glDepthMat.dispose();
      (view as any).meshObjects = prevMeshes;
      frontMesh.geometry.dispose();
      doubleMesh.geometry.dispose();
      customMesh.geometry.dispose();
      frontMat.dispose();
      doubleMat.dispose();
      customBackMat.dispose();
      (view as any).scene.remove(sceneDir, sceneDir.target);

      view.dispose();
    } finally {
      getSharedRegistry().plugins.splice(0, getSharedRegistry().plugins.length, ...savedPlugins);
    }
  }

  // 2. Compact RGBE .hdr parsing, half-float encoding & ThreeJsView env/skybox loading
  {
    assert(floatToHalf(0) === 0, 'floatToHalf(0) === 0');
    assert(floatToHalf(1.0) === 0x3c00, 'floatToHalf(1.0) === 0x3c00');
    assert(floatToHalf(2.0) === 0x4000, 'floatToHalf(2.0) === 0x4000');
    assert(floatToHalf(0.5) === 0x3800, 'floatToHalf(0.5) === 0x3800');
    assert(floatToHalf(1e9) === 0x7bff, 'floatToHalf clamps huge HDR radiance to HALF_MAX (no Inf)');
    assert(floatToHalf(-5) === 0, 'floatToHalf clamps negative radiance to 0');

    assert(isHdrUrl('/envs/studio.hdr?v=1'), 'isHdrUrl matches .hdr with query string');
    assert(isHdrUrl('data:image/vnd.radiance;base64,AAAA'), 'isHdrUrl matches radiance data URI');
    assert(!isHdrUrl('/envs/studio.jpg'), 'isHdrUrl ignores .jpg');

    // Uncompressed 2x2 HDR: pixel 0 has RGBE (128, 64, 32, 130) => (2.0, 1.0, 0.5)
    // scale = 2^(130-136) = 1/64 -> r=128/64=2.0, g=64/64=1.0, b=32/64=0.5
    const uncomp = makeUncompressedHdr(2, 2, [
      [128, 64, 32, 130],
      [255, 255, 255, 132], // HDR bright sun (> 1.0)
      [0, 0, 0, 0],
      [128, 128, 128, 129], // 1.0, 1.0, 1.0
    ]);
    assert(isRGBEBuffer(uncomp), 'isRGBEBuffer detects #?RADIANCE header');
    assert(!isRGBEBuffer(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a])), 'isRGBEBuffer rejects PNG magic');

    const tex = parseRGBEBuffer(uncomp);
    const data = tex.image.data as Uint16Array;
    assert(
      tex.image.width === 2 &&
        tex.image.height === 2 &&
        tex.type === THREE.HalfFloatType &&
        tex.colorSpace === THREE.LinearSRGBColorSpace &&
        tex.mapping === THREE.EquirectangularReflectionMapping &&
        tex.flipY === true,
      'parseRGBEBuffer produces linear HalfFloat equirectangular DataTexture',
    );
    assert(
      Math.abs(halfToFloat(data[0]) - 2.0) < 0.01 &&
        Math.abs(halfToFloat(data[1]) - 1.0) < 0.01 &&
        Math.abs(halfToFloat(data[2]) - 0.5) < 0.01 &&
        Math.abs(halfToFloat(data[3]) - 1.0) < 0.01,
      'uncompressed RGBE pixel decodes exact HDR radiance (2.0, 1.0, 0.5, 1.0)',
    );
    assert(
      halfToFloat(data[4]) > 15.0,
      'HDR sun pixel preserves >1.0 dynamic range without SDR clipping',
    );
    assert(
      halfToFloat(data[8]) === 0 && halfToFloat(data[11]) === 1.0,
      'e=0 RGBE pixel decodes to (0, 0, 0, 1)',
    );
    tex.dispose();

    // New-style RLE 16x4 HDR
    const rle = makeNewRleHdr(16, 4, 128, 64, 32, 130);
    const rleTex = parseRGBEBuffer(rle);
    const rleData = rleTex.image.data as Uint16Array;
    const lastIdx = (16 * 4 - 1) * 4;
    assert(
      rleTex.image.width === 16 &&
        rleTex.image.height === 4 &&
        Math.abs(halfToFloat(rleData[0]) - 2.0) < 0.01 &&
        Math.abs(halfToFloat(rleData[lastIdx]) - 2.0) < 0.01 &&
        Math.abs(halfToFloat(rleData[lastIdx + 1]) - 1.0) < 0.01,
      'new-style RLE .hdr decodes literal + run-length scanlines accurately',
    );
    rleTex.dispose();

    // Invalid header fails closed
    let threwBad = false;
    try {
      parseRGBEBuffer(new TextEncoder().encode('NOT_AN_HDR').buffer);
    } catch {
      threwBad = true;
    }
    assert(threwBad, 'parseRGBEBuffer throws on invalid header');

    // End-to-end ThreeJsView setEnvironmentImage + setSkyboxImage with data: .hdr URI
    const hdrDataUri = `data:image/vnd.radiance;base64,${bufferToBase64(rle)}`;
    const lockedHost = makeMockHost(null);
    const view = new ThreeJsView(lockedHost, makeMockCanvas(), {autoStart: false});
    await view.setEnvironmentImage(hdrDataUri);
    assert(
      view.environmentTexture !== null &&
        view.environmentTexture.colorSpace === THREE.LinearSRGBColorSpace,
      'setEnvironmentImage loads .hdr data URI cleanly without remote_content',
    );
    await view.setSkyboxImage(hdrDataUri);
    assert(
      view.skyboxTexture !== null &&
        view.skyboxTexture.mapping === THREE.EquirectangularReflectionMapping,
      'setSkyboxImage loads .hdr data URI as equirectangular HDR background',
    );

    // Cross-origin .hdr URL still enforces remote_content capability!
    const prevFetch = globalThis.fetch;
    let fetchedHdr = 0;
    (globalThis as any).fetch = async () => {
      fetchedHdr++;
      return {ok: true, status: 200, arrayBuffer: async () => rle};
    };
    try {
      await view.setEnvironmentImage('https://cdn.example.com/studio.hdr');
      assert(
        fetchedHdr === 0,
        'cross-origin .hdr environment-image is blocked without remote_content capability',
      );
      const allowedView = new ThreeJsView(
        makeMockHost('remote_content network'),
        makeMockCanvas(),
        {autoStart: false},
      );
      await allowedView.setEnvironmentImage('https://cdn.example.com/studio.hdr');
      assert(
        fetchedHdr === 1 && allowedView.environmentTexture !== null,
        'cross-origin .hdr environment-image fetches and decodes when remote_content granted',
      );
      allowedView.dispose();
    } finally {
      globalThis.fetch = prevFetch;
    }
    view.dispose();
  }

  // 3. Viewer-mode runtime glbToUSDZ & native AR handoff (Quick Look + Scene Viewer, zero WebXR)
  {
    const scene = new THREE.Scene();
    scene.add(
      new THREE.Mesh(
        new THREE.BoxGeometry(1, 1, 1),
        new THREE.MeshStandardMaterial({color: 0x38bdf8}),
      ),
    );
    const glb = sceneToGLB(scene);
    const usdzBlob = createGLBUSDZBlob(glb);
    assert(
      usdzBlob.type === 'model/vnd.usdz+zip' && usdzBlob.size > 100,
      'createGLBUSDZBlob converts GLB to non-empty model/vnd.usdz+zip Blob',
    );
    const usdzBytes = new Uint8Array(await usdzBlob.arrayBuffer());
    assert(
      usdzBytes[0] === 0x50 && usdzBytes[1] === 0x4b && usdzBytes[2] === 0x03 && usdzBytes[3] === 0x04,
      'generated USDZ blob starts with valid ZIP local file header',
    );

    // Mock iOS Safari for Quick Look without ios-src (automatic glbToUSDZ fallback!)
    const prevWindow = (globalThis as any).window;
    const prevNav = (globalThis as any).navigator;
    const prevDoc = (globalThis as any).document;
    const prevCreateObjUrl = URL.createObjectURL;
    const prevRevokeObjUrl = URL.revokeObjectURL;

    let clickedHref = '';
    let clickedRel = '';
    let createdBlob: Blob | null = null;
    try {
      (globalThis as any).window = {location: {href: ''}};
      Object.defineProperty(globalThis, 'navigator', {
        value: {userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)', platform: 'iPhone', maxTouchPoints: 5},
        configurable: true,
      });
      (globalThis as any).document = {
        createElement: (tag: string) => {
          const attrs = new Map<string, string>();
          return {
            tagName: tag.toUpperCase(),
            style: {},
            relList: {supports: (v: string) => v === 'ar'},
            setAttribute: (k: string, v: string) => attrs.set(k, v),
            getAttribute: (k: string) => attrs.get(k) ?? null,
            appendChild: () => {},
            click: () => {
              clickedRel = attrs.get('rel') || '';
              clickedHref = attrs.get('href') || '';
            },
          };
        },
        body: {appendChild: () => {}, removeChild: () => {}},
      };
      URL.createObjectURL = (b: Blob) => {
        createdBlob = b;
        return 'blob:three-live-test/model.usdz';
      };
      URL.revokeObjectURL = () => {};

      // Denied without external_handoff capability
      const deniedRes = await activateViewerAR({
        model: glb,
        element: makeMockHost(null),
      });
      assert(
        !deniedRes.success && /external_handoff/.test(deniedRes.error?.message || ''),
        'activateViewerAR enforces external_handoff capability on iOS Quick Look',
      );

      // Granted with preferredModes=['webxr', 'quick-look'] skips WebXR and launches Quick Look via glbToUSDZ!
      const okIos = await activateViewerAR({
        model: glb,
        element: makeMockHost('external_handoff'),
        preferredModes: ['webxr', 'quick-look'],
        arScale: 'fixed',
      });
      assert(
        okIos.success &&
          okIos.mode === 'quick-look' &&
          clickedRel === 'ar' &&
          clickedHref === 'blob:three-live-test/model.usdz#allowsContentScaling=0' &&
          createdBlob !== null &&
          (createdBlob as Blob).type === 'model/vnd.usdz+zip',
        'iOS viewer AR converts GLB to USDZ on-device when ios-src is omitted and respects arScale=fixed',
      );

      // Mock Android Chrome for Scene Viewer intent
      Object.defineProperty(globalThis, 'navigator', {
        value: {userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8)', platform: 'Linux', maxTouchPoints: 5},
        configurable: true,
      });
      const okAndroid = await activateViewerAR({
        model: glb,
        glbUrl: 'https://example.com/shoe.glb',
        element: makeMockHost('external_handoff remote_content network'),
        arPlacement: 'wall',
        arScale: 'fixed',
      });
      const intentHref = (globalThis as any).window.location.href as string;
      assert(
        okAndroid.success &&
          okAndroid.mode === 'scene-viewer' &&
          intentHref.startsWith('intent://arvr.google.com/scene-viewer/1.0?') &&
          intentHref.includes('resizable=false') &&
          intentHref.includes('enable_vertical_placement=true'),
        'Android viewer AR launches Scene Viewer intent with arScale and arPlacement flags',
      );
    } finally {
      (globalThis as any).window = prevWindow;
      Object.defineProperty(globalThis, 'navigator', {
        value: prevNav,
        configurable: true,
      });
      (globalThis as any).document = prevDoc;
      URL.createObjectURL = prevCreateObjUrl;
      URL.revokeObjectURL = prevRevokeObjUrl;
    }

    // 4. Bundle boundary audit on built dist/three-live-viewer.min.js (if present)
    const viewerBundlePath = path.resolve(process.cwd(), 'dist/three-live-viewer.min.js');
    if (fs.existsSync(viewerBundlePath)) {
      const code = fs.readFileSync(viewerBundlePath, 'utf8');
      assert(!code.includes('WebXRSessionManager'), 'three-live-viewer.min.js excludes WebXRSessionManager');
      assert(!code.includes('immersive-ar'), 'three-live-viewer.min.js excludes WebXR immersive-ar');
      assert(!code.includes('authorScriptRunner'), 'three-live-viewer.min.js excludes three-author compiler');
      assert(code.includes('glbToUSDZ'), 'three-live-viewer.min.js includes glbToUSDZ');
      assert(code.includes('updateHotspotsForElement'), 'three-live-viewer.min.js includes core hotspots');
      assert(code.includes('32-bit_rle_rgbe'), 'three-live-viewer.min.js includes RGBE .hdr decoder');
    }
    // 5. <model-viewer> 2.0 drop-in parity: polar phi, % radius, 30deg default FOV,
    //    getDimensions/getBoundingBoxCenter, disable-zoom/pan/tap, orbit-sensitivity,
    //    interpolation-decay, loading, arModes, loaded, paused, and paused setAnimationName.
    {
      const view = new ThreeJsView(makeMockHost('viewer'), makeMockCanvas(), {
        autoStart: false,
      });
      assert(
        view.getFieldOfView() === 30,
        'ThreeJsView defaults fieldOfView to 30deg (matching <model-viewer>)',
      );
      const defOrbit = view.getCameraOrbit();
      assert(
        Math.abs((defOrbit.phi * 180) / Math.PI - 75) < 0.1,
        'ThreeJsView defaults polar phi to 75deg from +Y zenith (15deg above horizon)',
      );
      view.setInitialCamera(45, 60, undefined, undefined, 105);
      view.jumpCameraToGoal();
      const pctOrbit = view.getCameraOrbit();
      const expectedAutoDist =
        view.bounds.radius / Math.sin((30 * Math.PI) / 360);
      assert(
        Math.abs(pctOrbit.radius - expectedAutoDist * 1.05) < 1e-3,
        'percentage camera-orbit radius (105%) scales FOV-aware auto-frame distance instead of meters',
      );
      view.setDisableZoom(true);
      const distBeforeWheel = view.getCameraOrbit().radius;
      (view as any).handleWheel({deltaY: 120, preventDefault: () => {}});
      view.jumpCameraToGoal();
      assert(
        Math.abs(view.getCameraOrbit().radius - distBeforeWheel) < 1e-5,
        'disableZoom prevents wheel zoom changes',
      );
      view.setDisablePan(true);
      view.setDisableTap(true);
      view.setOrbitSensitivity(2);
      view.setInterpolationDecay(50);
      assert(view.isAnimationPaused() === true, 'isAnimationPaused() defaults true');
      view.dispose();
    }

    // 10. Remaining <model-viewer> v4 properties + parseGLB decoder registry check
    {
      const el = new ThreeLiveElement() as any;
      const attrs = new Map<string, string>();
      el.getAttribute = (k: string) => (attrs.has(k) ? attrs.get(k)! : null);
      el.setAttribute = (k: string, v: string) => attrs.set(k, String(v));
      el.removeAttribute = (k: string) => attrs.delete(k);
      el.hasAttribute = (k: string) => attrs.has(k);
      assert(el.interactionPrompt === 'auto', 'interactionPrompt defaults to auto');
      el.interactionPrompt = 'none';
      assert(el.interactionPrompt === 'none', 'interactionPrompt reflects none');
      assert(el.interactionPromptStyle === 'wiggle', 'interactionPromptStyle defaults to wiggle');
      el.interactionPromptStyle = 'basic';
      assert(el.interactionPromptStyle === 'basic', 'interactionPromptStyle reflects basic');
      assert(el.bounds === 'legacy', 'bounds defaults to legacy');
      el.bounds = 'tight';
      assert(el.bounds === 'tight', 'bounds reflects tight');
      assert(el.arStatus === 'not-presenting', 'arStatus defaults to not-presenting');

      // Regression: parseGLB honors ThreeLiveElement.dracoDecoderPath / meshoptDecoder / ktx2Loader
      const {parseGLB, packGLBDataToArrayBuffer} = await import('../src/glb-utils');
      const dracoBuf = packGLBDataToArrayBuffer({
        gltf: {
          asset: {version: '2.0'},
          extensionsUsed: ['KHR_draco_mesh_compression'],
          extensionsRequired: ['KHR_draco_mesh_compression'],
          scenes: [{nodes: []}],
        },
        bin: new ArrayBuffer(0),
      });
      const prevDraco = ThreeLiveElement.dracoDecoderPath;
      ThreeLiveElement.dracoDecoderPath = '/draco/';
      let dracoParsed = false;
      try {
        parseGLB(dracoBuf);
        dracoParsed = true;
      } finally {
        ThreeLiveElement.dracoDecoderPath = prevDraco;
      }
      assert(dracoParsed, 'parseGLB permits KHR_draco_mesh_compression when dracoDecoderPath is configured');
    }

    // 11. NeutralToneMapping + COMMERCE_EXPOSURE (1.3x) + pose-accurate morph-target bounds
    {
      const THREE = await import('three');
      const view = new ThreeJsView(makeMockHost('fidelity'), makeMockCanvas(), {
        autoStart: false,
      });
      const fakeRenderer = (view as any).renderer;
      assert(
        fakeRenderer.toneMapping === THREE.NeutralToneMapping,
        `ThreeJsView defaults to NeutralToneMapping (${THREE.NeutralToneMapping}), got ${fakeRenderer.toneMapping}`,
      );
      assert(
        view.getExposure() === 1 &&
          Math.abs(fakeRenderer.toneMappingExposure - 1.3) < 1e-6,
        `NeutralToneMapping with default studio env applies 1.3x COMMERCE_EXPOSURE (got ${fakeRenderer.toneMappingExposure})`,
      );
      view.setToneMapping('aces');
      assert(
        fakeRenderer.toneMapping === THREE.ACESFilmicToneMapping &&
          Math.abs(fakeRenderer.toneMappingExposure - 1.0) < 1e-6,
        'switching toneMapping to aces disables COMMERCE_EXPOSURE compensation',
      );
      view.setToneMapping('neutral');
      assert(
        fakeRenderer.toneMapping === THREE.NeutralToneMapping &&
          Math.abs(fakeRenderer.toneMappingExposure - 1.3) < 1e-6,
        'switching back to neutral restores 1.3x COMMERCE_EXPOSURE compensation',
      );
      view.setTimeOfDay('noon');
      assert(
        Math.abs(fakeRenderer.toneMappingExposure - 1.0) < 1e-6,
        'daylight timeOfDay disables studio COMMERCE_EXPOSURE compensation',
      );
      view.setTimeOfDay(null);
      assert(
        Math.abs(fakeRenderer.toneMappingExposure - 1.3) < 1e-6,
        'clearing timeOfDay restores studio COMMERCE_EXPOSURE compensation',
      );
      view.setExposure('auto');
      assert(
        Math.abs(fakeRenderer.toneMappingExposure - view.getExposure()) < 1e-6,
        'adaptive exposure ("auto") disables studio COMMERCE_EXPOSURE multiplier',
      );
      view.setExposure(1.0);
      assert(
        Math.abs(fakeRenderer.toneMappingExposure - 1.3) < 1e-6,
        'returning from auto to fixed exposure restores studio COMMERCE_EXPOSURE compensation',
      );

      // Pose-accurate morph-target bounds + tight vertex bounding sphere:
      // Octahedron of radius 1 (vertices at +/-1 on each axis, so tight vertex sphere
      // radius is 1.0, whereas AABB circumscribed sphere would be sqrt(3) ≈ 1.732),
      // with an unused morph target (+50 delta) that inflates GLTFLoader geometry.boundingBox.
      const octPositions = new Float32Array([
        1, 0, 0,  -1, 0, 0,  0, 1, 0,
        0, -1, 0,  0, 0, 1,  0, 0, -1,
      ]);
      const morphDeltas = new Float32Array([
        50, 0, 0,  -50, 0, 0,  0, 50, 0,
        0, -50, 0,  0, 0, 50,  0, 0, -50,
      ]);
      const {packGLBDataToArrayBuffer} = await import('../src/glb-utils');
      const binBuf = new ArrayBuffer(octPositions.byteLength + morphDeltas.byteLength);
      new Float32Array(binBuf, 0, octPositions.length).set(octPositions);
      new Float32Array(binBuf, octPositions.byteLength, morphDeltas.length).set(morphDeltas);
      const morphGlbTri = packGLBDataToArrayBuffer({
        gltf: {
          asset: {version: '2.0'},
          scene: 0,
          scenes: [{nodes: [0]}],
          nodes: [{mesh: 0}],
          meshes: [{
            weights: [0],
            primitives: [{
              mode: 4,
              attributes: {POSITION: 0},
              targets: [{POSITION: 1}],
            }],
          }],
          buffers: [{byteLength: binBuf.byteLength}],
          bufferViews: [
            {buffer: 0, byteOffset: 0, byteLength: octPositions.byteLength},
            {buffer: 0, byteOffset: octPositions.byteLength, byteLength: morphDeltas.byteLength},
          ],
          accessors: [
            {bufferView: 0, componentType: 5126, count: 6, type: 'VEC3', min: [-1, -1, -1], max: [1, 1, 1]},
            {bufferView: 1, componentType: 5126, count: 6, type: 'VEC3', min: [-50, -50, -50], max: [50, 50, 50]},
          ],
        },
        bin: binBuf,
      });
      await view.loadGLB(morphGlbTri);
      assert(
        Math.abs(view.bounds.max[0] - 1) < 1e-4 &&
          Math.abs(view.bounds.min[0] + 1) < 1e-4,
        `morph-target bounds ignore unused +50 morph deltas (got min=${view.bounds.min[0]}, max=${view.bounds.max[0]})`,
      );
      assert(
        Math.abs(view.bounds.radius - 1.0) < 1e-4,
        `tight vertex bounding sphere radius is 1.0 instead of AABB corner sqrt(3) (got ${view.bounds.radius.toFixed(4)})`,
      );
      view.dispose();
    }

    // 12. <model-viewer> environment-image="neutral" & "legacy" built-in keywords
    {
      const host = makeMockHost('env-keywords');
      // Restrict capabilities to prove built-in keywords never require remote_content
      host.setAttribute('capabilities', 'none');
      const view = new ThreeJsView(host, makeMockCanvas(), {
        autoStart: false,
        environmentImage: 'legacy',
      });
      let loadCalls = 0;
      (view as any).loadEquirectTexture = async () => {
        loadCalls++;
        throw new Error('should not fetch built-in environment keyword');
      };
      const fakeRenderer = (view as any).renderer;

      await view.setEnvironmentImage('neutral');
      assert(
        loadCalls === 0 &&
          view.environmentSource === 'neutral' &&
          Math.abs(fakeRenderer.toneMappingExposure - 1.3) < 1e-6,
        'setEnvironmentImage("neutral") uses built-in studio env with 1.3x COMMERCE_EXPOSURE and zero network fetch',
      );

      // Simulate an active custom environment, then switch to " LEGACY "
      (view as any).hasCustomEnv = true;
      (view as any).applyEffectiveExposure();
      assert(
        Math.abs(fakeRenderer.toneMappingExposure - 1.0) < 1e-6,
        'custom environment disables COMMERCE_EXPOSURE compensation',
      );
      await view.setEnvironmentImage(' LEGACY ');
      assert(
        loadCalls === 0 &&
          view.environmentSource === 'legacy' &&
          !(view as any).hasCustomEnv &&
          Math.abs(fakeRenderer.toneMappingExposure - 1.3) < 1e-6,
        'setEnvironmentImage(" LEGACY ") clears custom env, normalizes to "legacy", and restores 1.3x COMMERCE_EXPOSURE',
      );

      await view.setEnvironmentImage('   ');
      assert(
        loadCalls === 0 &&
          view.environmentSource === null &&
          Math.abs(fakeRenderer.toneMappingExposure - 1.3) < 1e-6,
        'whitespace-only environment-image clears to null built-in studio env without fetching',
      );

      // Verify distinct neutral vs legacy PMREM baking, caching, skybox exposure parity, and disposal
      const baked: string[] = [];
      let disposedStudioTargets = 0;
      const neutralTex = {isTexture: true, name: 'baked-neutral'};
      const legacyTex = {isTexture: true, name: 'baked-legacy'};
      const skyTex = {isTexture: true, name: 'baked-daylight'};
      (view as any).defaultEnvTarget = null;
      (view as any).legacyEnvTarget = null;
      (view as any).pmremGenerator = {
        fromScene: (scene: any, sigma: number) => {
          if (scene.name !== 'NeutralEnvironment' && scene.name !== 'LegacyEnvironment') {
            return {texture: skyTex, dispose: () => {}};
          }
          baked.push(`${scene.name}@${sigma}`);
          // Validate upstream EnvironmentScene structure & positions
          const pointLights = scene.children.filter((c: any) => c.isPointLight);
          const meshes = scene.children.filter((c: any) => c.isMesh);
          if (scene.name === 'LegacyEnvironment') {
            assert(pointLights.length === 1 && pointLights[0].intensity === 500, 'legacy env uses 500-intensity point light');
            assert(meshes.length === 13, 'legacy env has room + 6 boxes + 6 area lights');
          } else {
            assert(pointLights.length === 1 && pointLights[0].intensity === 400, 'neutral env uses 400-intensity point light');
            assert(meshes.length === 14, 'neutral env has room + 6 boxes + 7 area lights');
          }
          assert(scene.position.y === -3.5, 'studio env shifts y = -3.5 matching upstream');
          return {
            texture: scene.name === 'LegacyEnvironment' ? legacyTex : neutralTex,
            dispose: () => { disposedStudioTargets++; },
          };
        },
        dispose: () => {},
      };
      (view as any).defaultEnvTarget = (view as any).bakeBuiltInEnv('neutral');
      await view.setEnvironmentImage('neutral');
      assert(
        view.environmentTexture === neutralTex && baked.length === 1 && baked[0] === 'NeutralEnvironment@0.04',
        'neutral keyword uses NeutralEnvironment baked at sigma=0.04',
      );
      await view.setEnvironmentImage('legacy');
      assert(
        view.environmentTexture === legacyTex && baked.length === 2 && baked[1] === 'LegacyEnvironment@0.04',
        'legacy keyword lazily bakes distinct LegacyEnvironment at sigma=0.04',
      );
      await view.setEnvironmentImage('neutral');
      await view.setEnvironmentImage('legacy');
      assert(
        baked.length === 2 && view.environmentTexture === legacyTex,
        'switching between neutral and legacy reuses cached PMREM targets',
      );
      // Explicit neutral/legacy preserves COMMERCE_EXPOSURE even when skybox is present
      (view as any).skyboxTexture = {isTexture: true};
      (view as any).applyEffectiveExposure();
      assert(
        Math.abs(fakeRenderer.toneMappingExposure - 1.3) < 1e-6,
        'explicit environment-image="legacy" keeps 1.3x COMMERCE_EXPOSURE alongside skybox',
      );
      // External glTF gets clean model-viewer IBL (1.0 intensity, 0 studio key light, no wasted shadow cast);
      // ThreeLiveConvert authored glTF retains balanced 0.56 IBL + 0.25 key light.
      (view as any).gltf = {asset: {version: '2.0', generator: 'Khronos glTF Blender I/O'}};
      (view as any).hasSceneLights = false;
      (view as any).renderer.shadowMap.enabled = true;
      (view as any).applyDaylight();
      assert(
        Math.abs((view as any).scene.environmentIntensity - 1.0) < 1e-6 &&
          (view as any).studioKeyLight.intensity === 0 &&
          (view as any).studioKeyLight.castShadow === false &&
          view.environmentTexture === legacyTex &&
          (view.environmentTexture as any).name === 'legacy',
        'external glTF uses 1.0 IBL intensity, 0 extra studio key light (castShadow=false), and preserves legacy env',
      );
      // Denied remote_content fetch preserves existing environmentSource ("legacy")
      await view.setEnvironmentImage('https://blocked.example.com/env.hdr');
      assert(
        view.environmentSource === 'legacy',
        'capability-denied environment-image preserves prior environmentSource',
      );
      (view as any).gltf = {asset: {version: '2.0', generator: 'ThreeLiveConvert'}};
      (view as any).applyDaylight();
      assert(
        Math.abs((view as any).scene.environmentIntensity - 0.56) < 1e-6 &&
          Math.abs((view as any).studioKeyLight.intensity - 0.25) < 1e-6 &&
          (view as any).studioKeyLight.castShadow === true,
        'ThreeLiveConvert authored glTF retains balanced 0.56 IBL and 0.25 studio key light',
      );
      // clearScene resets stale this.gltf so subsequent scenes are not misclassified
      (view as any).clearScene();
      assert((view as any).gltf === null, 'clearScene() clears stale this.gltf');
      // Disabling time-of-day restores legacy env rather than reverting to neutral
      view.setTimeOfDay('noon');
      view.setTimeOfDay('off');
      assert(
        view.environmentTexture === legacyTex,
        'turning daylight off preserves active legacy studio environment',
      );
      view.dispose();
      assert(
        disposedStudioTargets === 2 && (view as any).pmremGenerator === null,
        `dispose() releases both neutral and legacy PMREM targets and nulls pmremGenerator (got ${disposedStudioTargets})`,
      );
    }

    // 12b. UltraHDR gainmap JPEG parsing (XMP scalar + RGB rdf:Seq, ISO 21496-1, MPF, GContainer, EOI) & linear recovery
    {
      assert(
        isJpegUrl('https://cdn.example.com/spruit_HDR.jpg?v=1') &&
          isJpegUrl('env.JPEG#hash') &&
          isJpegUrl('data:image/jpeg;base64,/9j/') &&
          !isJpegUrl('https://cdn.example.com/sky.png?ref=a.jpg') &&
          !isJpegUrl('https://cdn.example.com/sky.webp#a.jpg') &&
          !isJpegUrl('env.hdr') &&
          !isJpegUrl('env.png'),
        'isJpegUrl classifies JPEG URLs and data URIs accurately without matching query/fragment',
      );
      const noCrossBase = parseGainMapXmp(
        '<rdf:Description hdrgm:GainMapMax="4" hdrgm:BaseRenditionIsHDR="False">true</rdf:Description>',
      );
      assert(
        noCrossBase !== null && noCrossBase.baseRenditionIsHDR === false,
        'BaseRenditionIsHDR attribute does not bleed into element body text',
      );
      const selfClose = parseGainMapXmp(
        '<rdf:Description><hdrgm:GainMapMax a="1"/><hdrgm:GainMapMax>4</hdrgm:GainMapMax></rdf:Description>',
      );
      assert(
        selfClose !== null && selfClose.gainMapMax[0] === 4,
        'parseGainMapXmp skips self-closing tags and rejects malformed gamma/quotes',
      );
      assert(
        parseGainMapXmp('<rdf:Description hdrgm:GainMapMax="4\'"/>') === null &&
          parseGainMapXmp('<rdf:Description hdrgm:GainMapMax="4" hdrgm:Gamma="abc"/>') === null,
        'parseGainMapXmp rejects mismatched quotes and non-numeric gamma',
      );
      const scalarMeta = parseGainMapXmp(
        '<rdf:Description hdrgm:Version="1.0" hdrgm:GainMapMin="0" hdrgm:GainMapMax="15.9993" hdrgm:Gamma="1" hdrgm:OffsetSDR="0.015625" hdrgm:OffsetHDR="0.015625" hdrgm:HDRCapacityMin="0" hdrgm:HDRCapacityMax="15.9993" hdrgm:BaseRenditionIsHDR="False"/>',
      );
      assert(
        scalarMeta !== null &&
          Math.abs(scalarMeta.gainMapMax[0] - 15.9993) < 1e-4 &&
          Math.abs(scalarMeta.offsetSDR[2] - 1 / 64) < 1e-6 &&
          scalarMeta.baseRenditionIsHDR === false,
        'parseGainMapXmp parses scalar attribute-form hdrgm metadata',
      );
      const rgbMeta = parseGainMapXmp(
        '<rdf:Description xmlns:hdrgm="http://ns.adobe.com/hdr-gain-map/1.0/"><hdrgm:GainMapMax><rdf:Seq><rdf:li>2</rdf:li><rdf:li>3</rdf:li><rdf:li>4</rdf:li></rdf:Seq></hdrgm:GainMapMax><hdrgm:Gamma><rdf:Seq><rdf:li>1</rdf:li><rdf:li>2</rdf:li><rdf:li>1</rdf:li></rdf:Seq></hdrgm:Gamma></rdf:Description>',
      );
      assert(
        rgbMeta !== null &&
          rgbMeta.gainMapMax[0] === 2 &&
          rgbMeta.gainMapMax[1] === 3 &&
          rgbMeta.gainMapMax[2] === 4 &&
          rgbMeta.gamma[1] === 2 &&
          rgbMeta.hdrCapacityMax === 4,
        'parseGainMapXmp parses per-channel RGB <rdf:Seq> elements and defaults capacityMax',
      );
      assert(
        parseGainMapXmp('<rdf:Description hdrgm:GainMapMax="2" hdrgm:Gamma="0"/>') === null,
        'parseGainMapXmp rejects non-positive gamma',
      );
      // ISO 21496-1 final (1-channel, per-field denominator = 61 bytes)
      const isoBuf = new Uint8Array(61);
      const dv = new DataView(isoBuf.buffer);
      dv.setUint16(0, 0, false); // min_version
      dv.setUint16(2, 0, false); // writer_version
      dv.setUint8(4, 0x00); // 1-channel, per-field denominators
      const writeU = (o: number, n: number, d: number) => { dv.setUint32(o, n, false); dv.setUint32(o + 4, d, false); };
      const writeS = (o: number, n: number, d: number) => { dv.setInt32(o, n, false); dv.setUint32(o + 4, d, false); };
      writeU(5, 0, 1); // base headroom 0
      writeU(13, 6, 1); // alt headroom 6
      writeS(21, -1, 2); // gainMapMin -0.5
      writeS(29, 6, 1); // gainMapMax 6
      writeU(37, 2, 1); // gamma 2
      writeS(45, 1, 64); // offsetBase
      writeS(53, 1, 64); // offsetAlt
      const isoMeta = parseIso21496Metadata(isoBuf);
      assert(
        isoMeta !== null &&
          isoMeta.gainMapMin[0] === -0.5 &&
          isoMeta.gainMapMax[0] === 6 &&
          isoMeta.gamma[0] === 2 &&
          isoMeta.hdrCapacityMax === 6 &&
          !isoMeta.baseRenditionIsHDR,
        'parseIso21496Metadata parses final ISO 21496-1 1-channel payload',
      );
      // ISO 21496-1 draft common-denominator (1-channel = 37 bytes)
      const isoDraft = new Uint8Array(37);
      const ddv = new DataView(isoDraft.buffer);
      ddv.setUint8(4, 0x08); // use_common_denominator
      ddv.setUint32(5, 100, false); // common denom
      ddv.setUint32(9, 0, false); // base 0
      ddv.setUint32(13, 400, false); // alt 4
      ddv.setInt32(17, 0, false); // min 0
      ddv.setInt32(21, 400, false); // max 4
      ddv.setUint32(25, 100, false); // gamma 1
      ddv.setInt32(29, 0, false); // offsetBase
      ddv.setInt32(33, 0, false); // offsetAlt
      const draftMeta = parseIso21496Metadata(isoDraft);
      assert(
        draftMeta !== null && draftMeta.gainMapMax[0] === 4 && draftMeta.gamma[0] === 1,
        'parseIso21496Metadata parses draft common-denominator payload',
      );
      // Synthetic GContainer UltraHDR JPEG extraction + LDR fast-reject
      const enc = new TextEncoder();
      const mkSeg = (marker: number, payload: Uint8Array) => {
        const out = new Uint8Array(4 + payload.length);
        out[0] = 0xff; out[1] = marker;
        out[2] = ((payload.length + 2) >> 8) & 0xff;
        out[3] = (payload.length + 2) & 0xff;
        out.set(payload, 4);
        return out;
      };
      const concat = (...parts: Uint8Array[]) => {
        const total = parts.reduce((s, p) => s + p.length, 0);
        const out = new Uint8Array(total);
        let o = 0;
        for (const p of parts) { out.set(p, o); o += p.length; }
        return out;
      };
      const gmXmp = enc.encode('http://ns.adobe.com/xap/1.0/\0<rdf:Description hdrgm:Version="1.0" hdrgm:GainMapMax="3.5" hdrgm:HDRCapacityMax="3.5"/>');
      const gmJpg = concat(new Uint8Array([0xff, 0xd8]), mkSeg(0xe1, gmXmp), new Uint8Array([0xff, 0xd9]));
      const priXmp = enc.encode(`http://ns.adobe.com/xap/1.0/\0<Container:Directory><Container:Item Item:Semantic="Primary" Item:Mime="image/jpeg"/><Container:Item Item:Semantic="GainMap" Item:Mime="image/jpeg" Item:Length="${gmJpg.length}"/></Container:Directory>`);
      const priJpg = concat(new Uint8Array([0xff, 0xd8]), mkSeg(0xe1, priXmp), new Uint8Array([0xff, 0xda, 0x00, 0x02, 0x11, 0xff, 0xd9]));
      const extracted = extractUltraHDR(concat(priJpg, gmJpg));
      assert(
        extracted !== null &&
          extracted.primary.byteLength === priJpg.length &&
          extracted.gainMap.byteLength === gmJpg.length &&
          extracted.metadata.gainMapMax[0] === 3.5,
        'extractUltraHDR splits GContainer primary and gainmap JPEGs and parses gainmap XMP',
      );
      const ldrOnly = new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0x00, 0x02, 0x00, 0xff, 0xd9]);
      assert(extractUltraHDR(ldrOnly) === null, 'extractUltraHDR fast-rejects standard LDR JPEG');
      // Multi-image MPF: [primary(MPF), thumbnail(no hdrgm), >4KB padding + stray FF D8, gainmap(hdrgm)]
      const mpfPri = concat(new Uint8Array([0xff, 0xd8]), mkSeg(0xe2, enc.encode('MPF\0II*\0')), new Uint8Array([0xff, 0xda, 0x00, 0x02, 0x22, 0xff, 0xd9]));
      const thumb = new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0x00, 0x02, 0x33, 0xff, 0xd9]);
      const gap = new Uint8Array(5000);
      gap[100] = 0xff; gap[101] = 0xd8; gap[102] = 0x12; // stray SOI in non-JPEG gap
      const multiEx = extractUltraHDR(concat(mpfPri, thumb, gap, gmJpg));
      assert(
        multiEx !== null && multiEx.gainMap.byteLength === gmJpg.length && multiEx.metadata.gainMapMax[0] === 3.5,
        'extractUltraHDR skips intermediate thumbnail, >4KB gap, and stray SOI to locate GainMap',
      );
      // Future ISO 21496-1 writer_version=1 ignores reserved flag bits 0x08 / 0x04
      const isoFuture = isoBuf.slice();
      const fdv = new DataView(isoFuture.buffer);
      fdv.setUint16(2, 1, false); // writer_version = 1
      fdv.setUint8(4, 0x0c); // reserved bits 0x08 | 0x04
      const futureMeta = parseIso21496Metadata(isoFuture);
      assert(
        futureMeta !== null && !futureMeta.baseRenditionIsHDR && futureMeta.gainMapMax[0] === 6,
        'parseIso21496Metadata ignores reserved flag bits when writer_version > 0',
      );
      // weight=0 returns linear SDR directly without offsetSDR - offsetHDR shift
      const pxZeroW = reconstructUltraHDR(
        new Uint8Array([0, 255, 0, 255]),
        new Uint8Array([255, 255, 0, 255]),
        1,
        1,
        {gainMapMin: [0, 0, 0], gainMapMax: [2, 2, 2], gamma: [1, 1, 1], offsetSDR: [0.5, 0.5, 0.5], offsetHDR: [0, 0, 0], hdrCapacityMin: 2, hdrCapacityMax: 2, baseRenditionIsHDR: false},
      );
      assert(
        pxZeroW[0] === 0 && pxZeroW[1] === 0x3c00,
        'reconstructUltraHDR with weight=0 outputs exact linear SDR without offset shift',
      );
      // Linear-space reconstruction + extreme logBoost clamping to HALF_MAX (0x7bff)
      const px = reconstructUltraHDR(
        new Uint8Array([255, 0, 255, 255]),
        new Uint8Array([255, 255, 0, 255]),
        1,
        1,
        {
          gainMapMin: [0, 0, 0],
          gainMapMax: [2, 2, 2000],
          gamma: [1, 1, 1],
          offsetSDR: [0, 0, 0],
          offsetHDR: [0, 0, 0],
          hdrCapacityMin: 0,
          hdrCapacityMax: 2,
          baseRenditionIsHDR: false,
        },
      );
      const pxSat = reconstructUltraHDR(
        new Uint8Array([255, 255, 255, 255]),
        new Uint8Array([255, 255, 255, 255]),
        1,
        1,
        {
          gainMapMin: [0, 0, 0],
          gainMapMax: [2000, 15.9993, 0],
          gamma: [1, 1, 1],
          offsetSDR: [1 / 64, 1 / 64, 0],
          offsetHDR: [1 / 64, 1 / 64, 0],
          hdrCapacityMin: 0,
          hdrCapacityMax: 16,
          baseRenditionIsHDR: false,
        },
      );
      assert(
        px[0] === 0x4400 && px[1] === 0x0000 && px[2] === 0x3c00 && px[3] === 0x3c00,
        `reconstructUltraHDR computes exact linear half-float HDR (${px[0].toString(16)}, ${px[1].toString(16)}, ${px[2].toString(16)})`,
      );
      assert(
        pxSat[0] === 0x7bff && pxSat[1] === 0x7bff && pxSat[2] === 0x3c00,
        'reconstructUltraHDR saturates extreme gainMapMax cleanly to HALF_MAX (0x7bff)',
      );
    }

    // 13. JSON .gltf loading (data: URI + relative .bin) + optional KHR_texture_basisu fallback
    {
      const triVerts = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
      const triB64 = Buffer.from(triVerts.buffer).toString('base64');
      const gltfJson = JSON.stringify({
        asset: {version: '2.0'},
        scene: 0,
        scenes: [{nodes: [0]}],
        nodes: [{mesh: 0}],
        meshes: [{primitives: [{attributes: {POSITION: 0}, mode: 4}]}],
        buffers: [
          {
            byteLength: triVerts.byteLength,
            uri: `data:application/octet-stream;base64,${triB64}`,
          },
        ],
        bufferViews: [{buffer: 0, byteOffset: 0, byteLength: triVerts.byteLength}],
        accessors: [
          {
            bufferView: 0,
            componentType: 5126,
            count: 3,
            type: 'VEC3',
            min: [0, 0, 0],
            max: [1, 1, 0],
          },
        ],
      });
      const jsonBuf = new TextEncoder().encode(gltfJson).buffer;
      const el = new ThreeLiveElement() as any;
      let loadedGlbData: any = null;
      el.viewer = {
        loadGLBData: async (d: any) => {
          loadedGlbData = d;
        },
        render() {},
      };
      el.dispatchEvent = () => true;
      el.setAttribute = () => {};
      el.getAttribute = () => null;
      el.hasAttribute = () => false;
      el.removeAttribute = () => {};
      await el.loadModel(jsonBuf);
      assert(
        loadedGlbData &&
          loadedGlbData.gltf?.asset?.version === '2.0' &&
          loadedGlbData.bin instanceof ArrayBuffer &&
          loadedGlbData.bin.byteLength === triVerts.byteLength,
        'loadModel resolves JSON .gltf ArrayBuffer with data: URI buffer into packed GLBData',
      );

      // Optional KHR_texture_basisu fallback (with standard fallback source) loads without KTX2Loader
      const view = new ThreeJsView(makeMockHost('basisu-fallback'), makeMockCanvas(), {
        autoStart: false,
      });
      const optBasisuGltf = {
        gltf: {
          asset: {version: '2.0'},
          extensionsUsed: ['KHR_texture_basisu'],
          scene: 0,
          scenes: [{nodes: [0]}],
          nodes: [{mesh: 0}],
          meshes: [{primitives: [{attributes: {POSITION: 0}, mode: 4}]}],
          textures: [{source: 0, extensions: {KHR_texture_basisu: {source: 0}}}],
          images: [{uri: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='}],
          buffers: [{byteLength: triVerts.byteLength}],
          bufferViews: [{buffer: 0, byteOffset: 0, byteLength: triVerts.byteLength}],
          accessors: [
            {bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0]},
          ],
        },
        bin: triVerts.buffer.slice(0),
      };
      await view.loadGLBData(optBasisuGltf);
      assert(
        !view.gltf?.extensionsUsed?.includes('KHR_texture_basisu'),
        'optional KHR_texture_basisu with fallback source strips extension cleanly when no KTX2Loader is registered',
      );
      // Material alpha/sidedness setters on el.model.materials
      const mats = view.getModelMaterials() as any[];
      assert(mats.length >= 1, 'getMaterials returns at least 1 material');
      const m0 = mats[0];
      assert(m0.getAlphaMode() === 'OPAQUE', 'default alphaMode is OPAQUE');
      m0.setAlphaMode('MASK');
      m0.setAlphaCutoff(0.35);
      assert(m0.getAlphaMode() === 'MASK' && Math.abs(m0.getAlphaCutoff() - 0.35) < 1e-5, 'setAlphaMode(MASK) & setAlphaCutoff(0.35) work');
      m0.setAlphaMode('BLEND');
      assert(m0.getAlphaMode() === 'BLEND', 'setAlphaMode(BLEND) works');
      m0.setDoubleSided(true);
      assert(m0.getDoubleSided() === true, 'setDoubleSided(true) works');
      m0.setDoubleSided(false);
      assert(m0.getDoubleSided() === false, 'setDoubleSided(false) works');
      view.dispose();
    }
  }

  console.log(`=== Viewer Drop-In Parity tests: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
