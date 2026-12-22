/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Screen-space ambient occlusion (`ambient-occlusion`) wiring:
 * attribute parsing, plugin-owned attribute registration, provider dispatch by
 * renderer type, WebGL provider enable/disable behavior, and the shared
 * AO-prepass exclusion predicate. Pixel-level GTAO
 * output is verified in headless Chrome (WebGL, WebGPU, and WebGPU's WebGL2
 * backend).
 */

import * as assert from 'assert';
import {
  AMBIENT_OCCLUSION_ATTRIBUTES,
  autoAmbientOcclusionRadius,
  isExcludedFromScreenSpaceAO,
  parseAmbientOcclusionMode,
  resolveScreenSpaceAOConfig,
} from '../src/ao-config';
import {installWebGLScreenSpaceAO, webglScreenSpaceAO} from '../src/gtao';
import {installScreenSpaceAOProvider, screenSpaceAOPlugin} from '../src/gtao-plugin';
import {getSharedRegistry, type ScreenSpaceAOProvider} from '../src/plugin';

let passed = 0;
function check(cond: unknown, msg: string): void {
  assert.ok(cond, msg);
  console.log(`   ✅ [PASS] ${msg}`);
  passed++;
}

const host = (attrs: Record<string, string>) => ({
  getAttribute: (n: string) => (n in attrs ? attrs[n] : null),
});

// 1. Mode parsing
check(parseAmbientOcclusionMode(null) === 'off', 'missing ambient-occlusion -> off');
check(parseAmbientOcclusionMode('') === 'gtao', 'bare ambient-occlusion attribute -> gtao');
check(parseAmbientOcclusionMode('GTAO') === 'gtao', 'mode is case-insensitive');
check(parseAmbientOcclusionMode('nonsense') === 'off', 'unknown mode -> off');

// 2. Config resolution
{
  const off = resolveScreenSpaceAOConfig(host({}), 5, {lowPower: false});
  check(!off.enabled, 'no attribute -> AO disabled');
  const on = resolveScreenSpaceAOConfig(host({'ambient-occlusion': 'gtao'}), 5, {lowPower: true});
  check(on.enabled && on.quality === 'medium' && on.halfRes, 'gtao enabled even on low-power; medium = half-res (matches Filament)');
  check(
    Math.abs(on.radius - autoAmbientOcclusionRadius(5)) < 1e-9 && Math.abs(on.radius - 0.4) < 1e-9,
    'auto radius = clamp(0.08 * sceneRadius, 0.05, 0.5)',
  );
  check(
    Math.abs(autoAmbientOcclusionRadius(20) - 0.5) < 1e-9 &&
      Math.abs(autoAmbientOcclusionRadius(0.2) - 0.05) < 1e-9,
    'auto radius caps large architectural scenes at 0.5m and floors tiny scenes at 0.05m',
  );
  check(on.thickness === on.radius, 'occluder thickness tracks radius (no silhouette halos)');
  const autoDesk = resolveScreenSpaceAOConfig(host({'ambient-occlusion': 'auto'}), 5, {lowPower: false});
  const autoMobile = resolveScreenSpaceAOConfig(host({'ambient-occlusion': 'auto'}), 5, {lowPower: true});
  check(autoDesk.enabled && !autoMobile.enabled, 'auto: on for desktop, off for touch/low-power');
  check(
    !resolveScreenSpaceAOConfig(host({'ambient-occlusion': 'bake'}), 5, {lowPower: false}).enabled,
    'bake: no runtime screen-space AO (baked vertex AO path)',
  );
  const tuned = resolveScreenSpaceAOConfig(
    host({
      'ambient-occlusion': 'gtao',
      'ambient-occlusion-intensity': '5',
      'ambient-occlusion-radius': '0.3m',
      'ambient-occlusion-quality': 'low',
    }),
    5,
  );
  check(
    tuned.intensity === 2 && tuned.radius === 0.3 && tuned.halfRes && tuned.samples === 8,
    'intensity clamps to 2, radius accepts meters, low = half-res 8 samples',
  );
  const highCfg = resolveScreenSpaceAOConfig(host({'ambient-occlusion': 'gtao', 'ambient-occlusion-quality': 'high'}), 5);
  check(
    highCfg.samples === 16 && !highCfg.halfRes,
    'high quality = full-res 16 samples',
  );
}

// 3. Plugin owns the attributes; provider installs once
{
  installWebGLScreenSpaceAO();
  installWebGLScreenSpaceAO();
  const reg = getSharedRegistry();
  check(
    reg.plugins.filter((p) => p.name === 'screen-space-ao').length === 1,
    'screen-space-ao plugin registers exactly once',
  );
  check(
    AMBIENT_OCCLUSION_ATTRIBUTES.every((a) => screenSpaceAOPlugin.observedAttributes?.includes(a)),
    'plugin observes all four ambient-occlusion* attributes',
  );
  check(Boolean(reg.screenSpaceAO) && reg.screenSpaceAOProviders?.webgl === webglScreenSpaceAO, 'WebGL provider installed');

  let rendered = 0;
  const el = {viewer: {requestRender: () => rendered++}};
  screenSpaceAOPlugin.onAttributeChanged?.(el, 'ambient-occlusion', null, 'gtao');
  check(rendered === 1, 'changing ambient-occlusion requests a render');
}

// 4. Dispatcher routes by renderer type
{
  const calls: string[] = [];
  const fakeGPU: ScreenSpaceAOProvider = {render: () => (calls.push('webgpu'), true)};
  const realWebGL = getSharedRegistry().screenSpaceAOProviders!.webgl!;
  const fakeGL: ScreenSpaceAOProvider = {render: () => (calls.push('webgl'), true)};
  installScreenSpaceAOProvider('webgl', fakeGL);
  installScreenSpaceAOProvider('webgpu', fakeGPU);
  const ao = getSharedRegistry().screenSpaceAO!;
  ao.render({viewer: {}, renderer: {isWebGPURenderer: true}, scene: {}, camera: {}, width: 1, height: 1});
  ao.render({viewer: {}, renderer: {}, scene: {}, camera: {}, width: 1, height: 1});
  check(calls.join(',') === 'webgpu,webgl', 'dispatcher picks the WebGPU or WebGL provider per renderer');
  installScreenSpaceAOProvider('webgl', realWebGL);
  delete getSharedRegistry().screenSpaceAOProviders!.webgpu;
}

// 5. WebGL provider is a no-op when disabled or on WebGPURenderer
{
  const viewer = {container: host({}), bounds: {radius: 2}};
  check(
    webglScreenSpaceAO.render({viewer, renderer: {}, scene: {}, camera: {}, width: 8, height: 8}) === false,
    'WebGL provider skips when ambient-occlusion is off',
  );
  const onViewer = {container: host({'ambient-occlusion': 'gtao'}), bounds: {radius: 2}};
  check(
    webglScreenSpaceAO.render({
      viewer: onViewer,
      renderer: {isWebGPURenderer: true},
      scene: {},
      camera: {},
      width: 8,
      height: 8,
    }) === false,
    'WebGL GTAOPass provider never runs on WebGPURenderer',
  );
}

// 6. Shared AO-prepass exclusion (WebGL + WebGPU parity)
{
  check(
    isExcludedFromScreenSpaceAO({isPoints: true}) &&
      isExcludedFromScreenSpaceAO({isLine: true}) &&
      isExcludedFromScreenSpaceAO({isSprite: true}) &&
      isExcludedFromScreenSpaceAO({userData: {noAO: true}}),
    'points, lines, sprites, and userData.noAO are excluded from the AO prepass',
  );
  check(
    isExcludedFromScreenSpaceAO({material: {transparent: true, opacity: 0.2}}) &&
      isExcludedFromScreenSpaceAO({material: [{}, {transmission: 1}]}),
    'see-through glass (transparent opacity < 0.99 or transmission) is excluded',
  );
  check(
    !isExcludedFromScreenSpaceAO({material: {transparent: true, opacity: 1, alphaTest: 0.5}}) &&
      !isExcludedFromScreenSpaceAO({material: {}}) &&
      !isExcludedFromScreenSpaceAO({}),
    'opaque and alpha-tested (opacity 1) foliage still occludes',
  );
}

console.log(`\n🏆 screen_space_ao_test: ${passed} assertions passed.`);
