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
  HOST_BLOOM_DEFAULT_RADIUS,
  HOST_BLOOM_DEFAULT_THRESHOLD,
} from '../src/constants';
import {hotspotPlugin} from '../src/plugins/hotspots';
import {installScriptHost} from '../src/script-host';
import {authorScriptRunner} from '../src/three-author';
import {resolveCaptureDimensions, ThreeJsView} from '../src/three-js-view';
import {
  isSameOriginRelativeUrl,
  parseShadowMapSize,
  ThreeLiveElement,
} from '../src/three-live-element';

// Note: `three-live/package.json` marks only `dist/*` in `sideEffects`, so
// source-level test imports of re-exported `authorScriptRunner` shortcut past
// `src/three-author.ts`'s top-level `installScriptHost()`. Built `dist/three-author.*`
// executes `installScriptHost()` automatically on import.
installScriptHost();
ThreeJsView.registerPlugin(hotspotPlugin);
ThreeLiveElement.registerRenderer(
  'auto',
  (container, canvas, opts) => new ThreeJsView(container, canvas, opts),
);

let passed = 0;
let failed = 0;

function assert(condition: boolean, testName: string) {
  if (condition) {
    console.log(`   ✅ [PASS] ${testName}`);
    passed++;
  } else {
    console.error(`   ❌ [FAIL] ${testName}`);
    failed++;
  }
}

async function runElementTests() {
  console.log('🧩 Running <three-live> Web Component Unit Tests...\n');

  // 1. Export & Custom Element Definition
  assert(
    typeof ThreeLiveElement === 'function',
    'ThreeLiveElement class is exported',
  );
  assert(
    Array.isArray(ThreeLiveElement.observedAttributes),
    'ThreeLiveElement has observedAttributes array',
  );
  assert(
    ThreeLiveElement.observedAttributes.includes('src'),
    'observedAttributes contains src',
  );
  assert(
    ThreeLiveElement.observedAttributes.includes('ios-src'),
    'observedAttributes contains ios-src',
  );
  assert(
    ThreeLiveElement.observedAttributes.includes('script-src'),
    'observedAttributes contains script-src',
  );
  assert(
    ThreeLiveElement.observedAttributes.includes('sandbox'),
    'observedAttributes contains sandbox',
  );
  assert(
    ThreeLiveElement.observedAttributes.includes('allow-client-scripts'),
    'observedAttributes contains allow-client-scripts',
  );
  assert(
    ThreeLiveElement.observedAttributes.includes('poster'),
    'observedAttributes contains poster',
  );
  assert(
    ThreeLiveElement.observedAttributes.includes('camera-orbit'),
    'observedAttributes contains camera-orbit',
  );
  assert(
    !ThreeLiveElement.observedAttributes.includes('camera'),
    'observedAttributes does not contain legacy camera',
  );
  assert(
    ThreeLiveElement.observedAttributes.includes('camera-target'),
    'observedAttributes contains camera-target',
  );
  assert(
    ThreeLiveElement.observedAttributes.includes('min-camera-orbit'),
    'observedAttributes contains min-camera-orbit',
  );
  assert(
    ThreeLiveElement.observedAttributes.includes('max-camera-orbit'),
    'observedAttributes contains max-camera-orbit',
  );
  assert(
    ThreeLiveElement.observedAttributes.includes('field-of-view'),
    'observedAttributes contains field-of-view',
  );
  assert(
    ThreeLiveElement.observedAttributes.includes('selected-meshes'),
    'observedAttributes contains selected-meshes',
  );
  assert(
    ThreeLiveElement.observedAttributes.includes('ar'),
    'observedAttributes contains ar',
  );
  assert(
    ThreeLiveElement.observedAttributes.includes('exposure'),
    'observedAttributes contains exposure',
  );
  assert(
    !ThreeLiveElement.observedAttributes.includes('environment-intensity'),
    'observedAttributes does not contain legacy environment-intensity',
  );
  assert(
    ThreeLiveElement.observedAttributes.includes('auto-rotate'),
    'observedAttributes contains auto-rotate',
  );
  assert(
    ThreeLiveElement.observedAttributes.includes('auto-rotate-delay'),
    'observedAttributes contains auto-rotate-delay',
  );
  assert(
    ThreeLiveElement.observedAttributes.includes('rotation-per-second'),
    'observedAttributes contains rotation-per-second',
  );
  assert(
    typeof ThreeLiveElement.registerDecoder === 'function',
    'ThreeLiveElement has static registerDecoder method',
  );
  assert(
    typeof ThreeLiveElement.getDecoder === 'function',
    'ThreeLiveElement has static getDecoder method',
  );

  // 2. Mock DOM Environment for Component Instance Testing
  const attributes = new Map<string, string>();
  const listeners = new Map<string, Function[]>();

  // Mock minimal subclass for Node testing
  class TestThreeLiveElement extends ThreeLiveElement {
    public override style: any = {};
    public children: any[] = [];

    override getAttribute(name: string): string | null {
      return attributes.get(name) ?? null;
    }
    override setAttribute(name: string, value: string): void {
      const old = this.getAttribute(name);
      attributes.set(name, value);
      this.attributeChangedCallback(name, old, value);
    }
    override removeAttribute(name: string): void {
      const old = this.getAttribute(name);
      attributes.delete(name);
      this.attributeChangedCallback(name, old, null);
    }
    override hasAttribute(name: string): boolean {
      return attributes.has(name);
    }
    override addEventListener(event: string, fn: any): void {
      if (!listeners.has(event)) listeners.set(event, []);
      listeners.get(event)!.push(fn);
    }
    override dispatchEvent(event: any): boolean {
      const fns = listeners.get(event.type) || [];
      for (const fn of fns) fn(event);
      return true;
    }
    public mockHotspots: any[] = [];

    override querySelector(): any {
      return null;
    }
    override querySelectorAll(selector: string): any {
      if (selector.includes('hotspot')) {
        return this.mockHotspots;
      }
      return [];
    }
    override appendChild(child: any): any {
      this.children.push(child);
      return child;
    }
  }

  const instance = new TestThreeLiveElement();
  instance.style = {};
  instance.children = [];

  // Test getters/setters
  instance.src = '/models/sneaker.glb';
  assert(
    attributes.get('src') === '/models/sneaker.glb',
    'src setter updates attribute',
  );
  assert(instance.src === '/models/sneaker.glb', 'src getter reads attribute');
  assert(
    (instance as any).sceneSrc === undefined,
    'legacy sceneSrc property is not exposed',
  );

  instance.cameraOrbit = '0deg 75deg 3m';
  assert(
    attributes.get('camera-orbit') === '0deg 75deg 3m',
    'cameraOrbit setter updates attribute',
  );
  assert(
    instance.cameraOrbit === '0deg 75deg 3m',
    'cameraOrbit getter reads attribute',
  );

  instance.iosSrc = '/models/sneaker.usdz';
  assert(
    attributes.get('ios-src') === '/models/sneaker.usdz',
    'iosSrc setter updates attribute',
  );
  assert(
    instance.iosSrc === '/models/sneaker.usdz',
    'iosSrc getter reads attribute',
  );

  instance.poster = '/images/poster.webp';
  assert(
    attributes.get('poster') === '/images/poster.webp',
    'poster setter updates attribute',
  );
  assert(
    instance.poster === '/images/poster.webp',
    'poster getter reads attribute',
  );

  instance.selectedMeshes = ['sole_accent'];
  assert(
    attributes.get('selected-meshes') === 'sole_accent',
    'selectedMeshes setter writes single name verbatim',
  );
  assert(
    instance.selectedMeshes.join(',') === 'sole_accent',
    'selectedMeshes getter reads single name',
  );
  instance.selectedMeshes = ['Chair, Left', 'Table Top'];
  assert(
    attributes.get('selected-meshes') === '["Chair, Left","Table Top"]',
    'selectedMeshes setter serializes multiple names as JSON array',
  );
  assert(
    instance.selectedMeshes.length === 2 &&
      instance.selectedMeshes[0] === 'Chair, Left' &&
      instance.selectedMeshes[1] === 'Table Top',
    'selectedMeshes getter parses JSON array preserving commas and spaces',
  );
  instance.selectedMeshes = ['[Bracketed]'];
  assert(
    attributes.get('selected-meshes') === '["[Bracketed]"]' &&
      instance.selectedMeshes[0] === '[Bracketed]',
    'selectedMeshes round-trips single name starting with [ via JSON array',
  );
  attributes.set('selected-meshes', 'Single, With Comma');
  assert(
    instance.selectedMeshes.length === 1 &&
      instance.selectedMeshes[0] === 'Single, With Comma',
    'selectedMeshes preserves commas in a single literal attribute value',
  );
  attributes.set('selected-meshes', '[invalid');
  assert(
    instance.selectedMeshes.length === 0,
    'selectedMeshes returns empty array on malformed JSON array',
  );
  instance.selectedMeshes = [];
  assert(
    !attributes.has('selected-meshes') && instance.selectedMeshes.length === 0,
    'selectedMeshes setter removes attribute when empty',
  );

  instance.exposure = 1.75;
  assert(
    attributes.get('exposure') === '1.75',
    'exposure setter updates attribute',
  );
  assert(instance.exposure === 1.75, 'exposure getter reads attribute');
  assert(
    (instance as any).environmentIntensity === undefined,
    'legacy environmentIntensity property is not exposed',
  );

  instance.autoRotate = true;
  assert(attributes.has('auto-rotate'), 'autoRotate setter adds attribute');
  assert(instance.autoRotate === true, 'autoRotate getter returns true');
  assert(
    instance.autoRotateDelay === 3000,
    'autoRotateDelay defaults to 3000ms',
  );
  instance.autoRotateDelay = 1500;
  assert(
    attributes.get('auto-rotate-delay') === '1500' &&
      instance.autoRotateDelay === 1500,
    'autoRotateDelay setter and getter sync with auto-rotate-delay attribute',
  );
  assert(
    instance.rotationPerSecond === 'auto',
    'rotationPerSecond defaults to "auto" (<model-viewer> PI/32 rad/s)',
  );
  instance.rotationPerSecond = '60deg';
  assert(
    attributes.get('rotation-per-second') === '60deg' &&
      instance.rotationPerSecond === '60deg',
    'rotationPerSecond setter and getter sync with rotation-per-second attribute',
  );
  {
    const parseRps = (v: string | null) =>
      (instance as any).parseRotationPerSecond(v) as number;
    assert(
      Math.abs(parseRps(null) - Math.PI / 32) < 1e-12 &&
        Math.abs(parseRps('auto') - Math.PI / 32) < 1e-12 &&
        Math.abs(parseRps('30deg') - Math.PI / 6) < 1e-12,
      'rotation-per-second "auto" / unset parses to <model-viewer> DEFAULT_ROTATION_SPEED (PI/32 rad/s)',
    );
  }
  {
    // camera-orbit `auto` (model-viewer): angles -> 0deg / 75deg, radius ->
    // the default distance (useDefaultDistance, not a hard-coded 105%).
    const withViewer = instance as unknown as {viewer: unknown};
    const prevViewer = withViewer.viewer;
    const calls: unknown[][] = [];
    let defaults = 0;
    withViewer.viewer = {
      setInitialCamera: (...args: unknown[]) => calls.push(args),
      useDefaultDistance: () => {
        defaults++;
      },
    };
    (instance as any).applyCameraOrbit('auto auto auto');
    assert(
      calls.length === 1 &&
        calls[0][0] === 0 &&
        calls[0][1] === 75 &&
        calls[0][2] === undefined &&
        calls[0][4] === undefined &&
        defaults === 1,
      'camera-orbit "auto auto auto" applies 0deg / 75deg and the default distance',
    );
    (instance as any).applyCameraOrbit('30deg auto 200%');
    assert(
      calls.length === 2 &&
        calls[1][0] === 30 &&
        calls[1][1] === 75 &&
        calls[1][4] === 200 &&
        defaults === 1,
      'camera-orbit "30deg auto 200%" keeps theta, defaults phi, and passes the % radius',
    );
    withViewer.viewer = prevViewer;
  }

  instance.ar = true;
  assert(attributes.has('ar'), 'ar setter adds attribute');
  assert(instance.ar === true, 'ar getter returns true');

  instance.scriptSrc = '/scripts/procedural.js';
  assert(
    attributes.get('script-src') === '/scripts/procedural.js',
    'scriptSrc setter updates attribute',
  );
  assert(
    instance.scriptSrc === '/scripts/procedural.js',
    'scriptSrc getter reads attribute',
  );

  instance.sandbox = 'iframe';
  assert(
    attributes.get('sandbox') === 'iframe',
    'sandbox setter updates attribute to iframe',
  );
  assert(instance.sandbox === 'iframe', 'sandbox getter reads iframe');

  instance.sandbox = 'worker';
  assert(
    attributes.get('sandbox') === 'worker',
    'sandbox setter updates to worker',
  );
  assert(instance.sandbox === 'worker', 'sandbox getter reads worker');

  instance.removeAttribute('sandbox');
  ThreeLiveElement.sandboxIframeSrc =
    'https://cdn.example.com/three-live-sandbox.html';
  assert(
    ThreeLiveElement.sandboxIframeSrc ===
      'https://cdn.example.com/three-live-sandbox.html',
    'ThreeLiveElement.sandboxIframeSrc getter returns configured URL',
  );
  assert(
    instance.sandbox === 'iframe',
    'sandbox getter defaults to iframe when ThreeLiveElement.sandboxIframeSrc is set',
  );
  ThreeLiveElement.sandboxIframeSrc = null;
  assert(
    instance.sandbox === 'worker',
    'sandbox getter defaults back to worker when ThreeLiveElement.sandboxIframeSrc is null',
  );

  instance.shadowIntensity = 0.85;
  assert(
    attributes.get('shadow-intensity') === '0.85',
    'shadowIntensity setter updates attribute',
  );
  assert(
    instance.shadowIntensity === 0.85,
    'shadowIntensity getter reads attribute',
  );

  instance.shadowSoftness = 0.4;
  assert(
    attributes.get('shadow-softness') === '0.4',
    'shadowSoftness setter updates attribute',
  );
  assert(
    instance.shadowSoftness === 0.4,
    'shadowSoftness getter reads attribute',
  );

  instance.toneMapping = 'neutral';
  assert(
    attributes.get('tone-mapping') === 'neutral',
    'toneMapping setter updates attribute',
  );
  assert(
    instance.toneMapping === 'neutral',
    'toneMapping getter reads attribute',
  );

  {
    // section-plane is observed on <three-live> (not only <xr-live>) and
    // toggling it schedules a redraw of the color + shadow passes.
    assert(
      ThreeLiveElement.observedAttributes.includes('section-plane'),
      'observedAttributes contains section-plane',
    );
    let renderRequests = 0;
    let syncRenders = 0;
    const withViewer = instance as unknown as {viewer: unknown};
    const prevViewer = withViewer.viewer;
    withViewer.viewer = {
      requestRender: () => {
        renderRequests++;
      },
      render: () => {
        syncRenders++;
      },
    };
    assert(
      instance.sectionPlane === 'none',
      'sectionPlane getter defaults to "none"',
    );
    instance.setAttribute('section-plane', 'y:0.0');
    assert(
      renderRequests === 1 && syncRenders === 0 && instance.sectionPlane === 'y:0.0',
      'setAttribute("section-plane", "y:0.0") schedules a coalesced render',
    );
    instance.sectionPlane = 'none';
    assert(
      renderRequests === 2 && syncRenders === 0 && attributes.get('section-plane') === 'none',
      'sectionPlane setter updates attribute and schedules a coalesced render',
    );
    instance.sectionPlane = null;
    assert(
      renderRequests === 3 && syncRenders === 0 && !attributes.has('section-plane'),
      'sectionPlane = null removes the attribute and schedules a coalesced render',
    );
    withViewer.viewer = prevViewer;
  }

  {
    // tone-mapping is normalized, and removing it restores neutral.
    let viewerMode = 'unset';
    const withViewer = instance as unknown as {viewer: unknown};
    const prevViewer = withViewer.viewer;
    withViewer.viewer = {
      setToneMapping: (m: string) => {
        viewerMode = m;
      },
    };
    instance.setAttribute('tone-mapping', 'AgX');
    assert(
      viewerMode === 'agx' && instance.toneMapping === 'agx',
      'tone-mapping="AgX" is normalized to agx for the viewer and getter',
    );
    instance.removeAttribute('tone-mapping');
    assert(
      viewerMode === 'neutral' && instance.toneMapping === 'neutral',
      'removing tone-mapping restores neutral on the viewer',
    );
    instance.setAttribute('tone-mapping', 'bogus');
    assert(
      viewerMode === 'neutral' && instance.toneMapping === 'neutral',
      'unknown tone-mapping values fall back to neutral',
    );
    instance.removeAttribute('tone-mapping');
    withViewer.viewer = prevViewer;

    // bloom-threshold / bloom-radius share the plugin's host defaults.
    assert(
      instance.bloomThreshold === HOST_BLOOM_DEFAULT_THRESHOLD &&
        instance.bloomRadius === HOST_BLOOM_DEFAULT_RADIUS,
      'bloomThreshold / bloomRadius default to the shared host bloom defaults',
    );
    instance.setAttribute('bloom-threshold', '');
    instance.setAttribute('bloom-radius', 'abc');
    assert(
      instance.bloomThreshold === HOST_BLOOM_DEFAULT_THRESHOLD &&
        instance.bloomRadius === HOST_BLOOM_DEFAULT_RADIUS,
      'empty / junk bloom-threshold and bloom-radius fall back to the host defaults',
    );
    instance.bloomThreshold = 0.9;
    assert(instance.bloomThreshold === 0.9, 'bloomThreshold reads a set value');
    instance.removeAttribute('bloom-threshold');
    instance.removeAttribute('bloom-radius');
  }

  instance.environmentImage = '/hdr/studio.jpg';
  assert(
    attributes.get('environment-image') === '/hdr/studio.jpg',
    'environmentImage setter updates attribute',
  );
  assert(
    instance.environmentImage === '/hdr/studio.jpg',
    'environmentImage getter reads attribute',
  );

  instance.autoplay = true;
  assert(attributes.has('autoplay'), 'autoplay setter adds attribute');
  assert(instance.autoplay === true, 'autoplay getter returns true');

  instance.animationName = 'Run';
  assert(
    attributes.get('animation-name') === 'Run',
    'animationName setter updates attribute',
  );
  assert(
    instance.animationName === 'Run',
    'animationName getter reads attribute',
  );
  assert(
    Array.isArray(instance.availableAnimations),
    'availableAnimations returns array',
  );

  instance.cameraTarget = '1m 2m 3m';
  assert(
    attributes.get('camera-target') === '1m 2m 3m',
    'cameraTarget setter updates attribute',
  );
  assert(
    instance.cameraTarget === '1m 2m 3m',
    'cameraTarget getter reads attribute',
  );

  instance.minCameraOrbit = 'auto 45deg auto';
  assert(
    attributes.get('min-camera-orbit') === 'auto 45deg auto',
    'minCameraOrbit setter updates attribute',
  );
  assert(
    instance.minCameraOrbit === 'auto 45deg auto',
    'minCameraOrbit getter reads attribute',
  );

  instance.maxCameraOrbit = 'auto 90deg 10m';
  assert(
    attributes.get('max-camera-orbit') === 'auto 90deg 10m',
    'maxCameraOrbit setter updates attribute',
  );
  assert(
    instance.maxCameraOrbit === 'auto 90deg 10m',
    'maxCameraOrbit getter reads attribute',
  );

  instance.fieldOfView = '60deg';
  assert(
    attributes.get('field-of-view') === '60deg',
    'fieldOfView setter updates attribute',
  );
  assert(
    instance.fieldOfView === '60deg',
    'fieldOfView getter reads attribute',
  );

  // Test pluggable decoders registration API
  let customDecoderCalled = false;
  ThreeLiveElement.registerDecoder('custom', {
    decodePrimitive: () => {
      customDecoderCalled = true;
    },
  });
  assert(
    ThreeLiveElement.getDecoder('custom') !== undefined,
    'ThreeLiveElement.getDecoder returns registered custom decoder',
  );

  // Test 3D Hotspot updates and occlusion
  const mockHotspot = {
    attributes: new Map<string, string>([
      ['slot', 'hotspot-1'],
      ['data-position', '0.5 1.0 -0.2'],
      ['data-normal', '0 1 0'],
    ]),
    getAttribute(name: string) {
      return this.attributes.get(name) ?? null;
    },
    setAttribute(name: string, val: string) {
      this.attributes.set(name, val);
    },
    removeAttribute(name: string) {
      this.attributes.delete(name);
    },
    style: {} as any,
  };
  instance.mockHotspots = [mockHotspot];

  instance.viewer = {
    projectPointToScreen: () => ({x: 120, y: 340, z: 0.2, visible: true}),
  } as any;
  instance.updateHotspots();

  assert(
    mockHotspot.style.transform.includes('120px, 340px'),
    'updateHotspots transforms element to projected screen coordinates',
  );
  assert(
    mockHotspot.style.opacity === '1',
    'Visible hotspot has opacity 1 and normal pointer events',
  );
  assert(
    !mockHotspot.attributes.has('data-occluded'),
    'Visible hotspot does not have data-occluded attribute',
  );

  // Test occlusion culling
  instance.viewer = {
    projectPointToScreen: () => ({x: 120, y: 340, z: 0.2, visible: false}),
  } as any;
  instance.updateHotspots();

  assert(mockHotspot.style.opacity === '0', 'Occluded hotspot has opacity 0');
  assert(
    mockHotspot.attributes.has('data-occluded'),
    'Occluded hotspot has data-occluded attribute set',
  );

  // Test fail-closed security when no script runner is registered
  let unregisteredThrew = false;
  try {
    await instance.executeScript('const m = new THREE.Mesh();');
  } catch (err: any) {
    unregisteredThrew = true;
    assert(
      Boolean(err?.message?.includes('registerScriptRunner')),
      'Unregistered script runner error mentions registerScriptRunner',
    );
  }
  assert(
    unregisteredThrew,
    'executeScript fails closed when ScriptRunner is not registered',
  );

  // script-src upgraded mid-bundle (type="module" / defer): the IIFE bundle
  // defines <three-live> before registerScriptRunner(), so the load must wait
  // one microtask instead of failing closed immediately.
  {
    const calls: string[] = [];
    const origLoad = instance.loadScriptFromSrc;
    (instance as any).loadScriptFromSrc = (src: string) => {
      calls.push(src);
      return Promise.resolve();
    };
    instance.scriptSrc = '/scripts/house.js';
    calls.length = 0;
    (instance as any).scheduleScriptSrc('/scripts/house.js');
    (instance as any).scheduleScriptSrc('/scripts/house.js');
    assert(calls.length === 0, 'script-src load is deferred while no ScriptRunner is registered');
    await Promise.resolve();
    assert(
      calls.length === 1 && calls[0] === '/scripts/house.js',
      `deferred script-src runs exactly once after the bundle finishes (got ${calls.length})`,
    );
    calls.length = 0;
    (instance as any).scheduleScriptSrc('/scripts/house.js');
    instance.scriptSrc = '/scripts/other.js';
    calls.length = 0;
    await Promise.resolve();
    await Promise.resolve();
    assert(
      calls.every((c) => c !== '/scripts/house.js'),
      'a superseded deferred script-src (attribute changed) does not load',
    );
    (instance as any).loadScriptFromSrc = origLoad;
  }

  assert(parseShadowMapSize(null) === null, 'shadow-map-size missing -> auto');
  assert(parseShadowMapSize('auto') === null, 'shadow-map-size="auto" -> auto');
  assert(parseShadowMapSize('2048') === 2048, 'shadow-map-size="2048" -> 2048');
  assert(parseShadowMapSize('3000') === 4096, 'shadow-map-size rounds to a power of two');
  assert(parseShadowMapSize('99999') === 4096, 'shadow-map-size clamps to 4096');
  assert(parseShadowMapSize('64') === 512, 'shadow-map-size clamps to 512');
  assert(parseShadowMapSize('abc') === null, 'invalid shadow-map-size -> auto');

  // Register authorScriptRunner and test Use Case 1 opt-in vs Use Case 2 default
  ThreeLiveElement.registerScriptRunner(authorScriptRunner);
  assert(
    instance.allowClientScripts === false &&
      ThreeLiveElement.allowClientScripts === false,
    'allowClientScripts is disabled by default (Use Case 1 requires opt-in)',
  );

  let clientScriptOptInMessage = '';
  let errorEventFired = false;
  instance.addEventListener('error', () => {
    errorEventFired = true;
  });

  try {
    await instance.executeScript('const m = new THREE.Mesh();');
  } catch (error: unknown) {
    clientScriptOptInMessage =
      error instanceof Error ? error.message : String(error);
  }
  assert(
    clientScriptOptInMessage.includes('SecurityError') &&
      clientScriptOptInMessage.includes('allow-client-scripts') &&
      errorEventFired,
    'executeScript fails closed with SecurityError and dispatches error event when allowClientScripts is false',
  );

  // Opt in via instance.allowClientScripts = true and verify fail-closed Worker check
  instance.allowClientScripts = true;
  assert(
    instance.hasAttribute('allow-client-scripts') &&
      instance.allowClientScripts === true,
    'allowClientScripts=true sets allow-client-scripts attribute',
  );

  let failClosedMessage = '';
  errorEventFired = false;
  try {
    await instance.executeScript('const m = new THREE.Mesh();');
  } catch (error: unknown) {
    failClosedMessage = error instanceof Error ? error.message : String(error);
  }
  assert(
    failClosedMessage.includes('Workers are unavailable') && errorEventFired,
    'executeScript fails closed when Worker unavailable in sandbox=worker mode after allowClientScripts opt-in',
  );

  // Reset allowClientScripts to false and verify loadScriptFromSrc requires
  // scripts + remote_content + network capabilities, then routes to executeUrl.
  instance.allowClientScripts = false;
  let deniedScriptSrcMsg = '';
  try {
    await instance.loadScriptFromSrc('https://cdn.example.com/scene.js');
  } catch (error: unknown) {
    deniedScriptSrcMsg = error instanceof Error ? error.message : String(error);
  }
  assert(
    deniedScriptSrcMsg.includes('SecurityError'),
    'loadScriptFromSrc fails closed when scripts capability is omitted',
  );
  instance.capabilities = 'scripts remote_content network';
  let useCase2Message = '';
  try {
    await instance.loadScriptFromSrc('https://cdn.example.com/scene.js');
  } catch (error: unknown) {
    useCase2Message = error instanceof Error ? error.message : String(error);
  }
  assert(
    useCase2Message.includes('Workers are unavailable'),
    'loadScriptFromSrc routes to sandbox executeUrl once scripts + remote_content + network capabilities are granted',
  );
  instance.capabilities = null;

  // Test events dispatch
  let eventFired = false;
  let eventDetail: {meshName?: string; meshIndex?: number} | null = null;
  instance.addEventListener('meshclick', (event: Event) => {
    eventFired = true;
    eventDetail = (
      event as CustomEvent<{meshName?: string; meshIndex?: number}>
    ).detail;
  });

  instance.dispatchEvent(
    new CustomEvent('meshclick', {
      detail: {meshName: 'sole_accent', meshIndex: 2},
    }),
  );
  assert(eventFired, 'CustomEvent meshclick dispatched cleanly');
  assert(
    eventDetail?.meshName === 'sole_accent',
    'meshclick detail contains meshName',
  );

  // 3. Test Pluggable AR Provider & Lifecycle
  assert(
    typeof ThreeLiveElement.registerAR === 'function',
    'ThreeLiveElement has static registerAR method',
  );
  assert(
    typeof ThreeLiveElement.isARSupported === 'function',
    'ThreeLiveElement has static isARSupported method',
  );

  let arInvoked = false;
  let arOptionsReceived: any = null;
  ThreeLiveElement.registerAR(async (options: any) => {
    arInvoked = true;
    arOptionsReceived = options;
    return {mode: 'webxr', success: true};
  });

  assert(
    ThreeLiveElement.isARSupported() === true,
    'isARSupported returns true after registerAR',
  );

  // Test activateAR with mock model
  (instance as any).currentModel = 'test_model.glb';
  instance.setAttribute('ar-modes', 'webxr quick-look');

  let arStatusEvent: any = null;
  instance.addEventListener('ar-status', (e: any) => {
    arStatusEvent = e.detail;
  });

  const res = await instance.activateAR();
  assert(res.success === true, 'activateAR returns success');
  assert(arInvoked === true, 'Registered AR provider was invoked');
  assert(
    arStatusEvent?.status === 'session-started',
    'activateAR dispatches ar-status with status session-started',
  );
  assert(
    arOptionsReceived?.glbUrl === 'test_model.glb',
    'AR provider received glbUrl',
  );
  assert(
    Array.isArray(arOptionsReceived?.preferredModes) &&
      arOptionsReceived.preferredModes[0] === 'webxr',
    'AR provider received preferredModes',
  );

  // Test custom [slot="ar-button"] overlay support
  arInvoked = false;
  let customClickHandled = false;
  const mockCustomBtn: any = {
    style: {display: 'block'},
    dataset: {},
    addEventListener: (evt: string, fn: any) => {
      if (evt === 'click') {
        mockCustomBtn._clickFn = fn;
      }
    },
  };
  (instance as any).querySelector = (sel: string) =>
    sel === '[slot="ar-button"]' ? mockCustomBtn : null;
  (instance as any).arButton = {style: {display: 'flex'}};
  instance.setAttribute('ar', '');
  instance.updateARButtonVisibility();
  assert(
    (instance as any).arButton.style.display === 'none',
    'Default AR button is hidden when [slot="ar-button"] is present',
  );
  assert(
    typeof mockCustomBtn._clickFn === 'function',
    'Custom [slot="ar-button"] receives click listener for activateAR',
  );
  await mockCustomBtn._clickFn({
    stopPropagation: () => {
      customClickHandled = true;
    },
  });
  assert(
    customClickHandled && arInvoked,
    'Clicking custom [slot="ar-button"] invokes activateAR()',
  );

  // Test default AR button label/tooltip on standard devices vs. desktop macOS
  const btnAttrs = new Map<string, string>();
  const labelSpan = {textContent: ''};
  (instance as any).querySelector = () => null;
  (instance as any).arButton = {
    style: {display: 'none'},
    _labelSpan: labelSpan,
    setAttribute: (k: string, v: string) => btnAttrs.set(k, v),
  };
  const origNav = (globalThis as any).navigator;
  try {
    Object.defineProperty(globalThis, 'navigator', {
      value: {userAgent: 'Mozilla/5.0 (Linux; Android 14)', maxTouchPoints: 5},
      configurable: true,
    });
    instance.updateARButtonVisibility();
    assert(
      labelSpan.textContent === 'View in AR' &&
        btnAttrs.get('title') === 'View in Augmented Reality',
      'Default AR button shows "View in AR" label and tooltip on mobile/WebXR platforms',
    );

    Object.defineProperty(globalThis, 'navigator', {
      value: {
        userAgent:
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15',
        maxTouchPoints: 0,
      },
      configurable: true,
    });
    instance.updateARButtonVisibility();
    assert(
      labelSpan.textContent === 'Quick Look (.usdz)' &&
        (btnAttrs.get('title') || '').includes('macOS Quick Look'),
      'Default AR button clarifies "Quick Look (.usdz)" download fallback on desktop macOS',
    );
  } finally {
    if (origNav !== undefined) {
      Object.defineProperty(globalThis, 'navigator', {
        value: origNav,
        configurable: true,
      });
    }
  }

  // Test updateHotspot({ name, position, normal })
  const hotspotAttrs = new Map<string, string>([['slot', 'hotspot-visor']]);
  const mockHotspotEl = {
    setAttribute: (k: string, v: string) => hotspotAttrs.set(k, v),
    getAttribute: (k: string) => hotspotAttrs.get(k) ?? null,
    removeAttribute: (k: string) => hotspotAttrs.delete(k),
  };
  (instance as any).querySelectorAll = (sel: string) =>
    sel.includes('hotspot') ? [mockHotspotEl] : [];
  instance.updateHotspot({
    name: 'hotspot-visor',
    position: '0.1 1.5 0.3',
    normal: '0 0 1',
  });
  assert(
    hotspotAttrs.get('data-position') === '0.1 1.5 0.3',
    'updateHotspot updates data-position attribute on slotted hotspot',
  );
  assert(
    hotspotAttrs.get('data-normal') === '0 0 1',
    'updateHotspot updates data-normal attribute on slotted hotspot',
  );

  // Test cameraControls attribute and property (strict model-viewer default: disabled unless present)
  assert(
    instance.cameraControls === false,
    'cameraControls is disabled by default when camera-controls attribute is absent',
  );
  instance.cameraControls = true;
  assert(
    attributes.has('camera-controls') && instance.cameraControls === true,
    'cameraControls=true sets camera-controls attribute and getter returns true',
  );
  instance.cameraControls = false;
  assert(
    !attributes.has('camera-controls') && instance.cameraControls === false,
    'cameraControls=false removes camera-controls attribute and getter returns false',
  );
  instance.setAttribute('camera-controls', 'false');
  assert(
    instance.cameraControls === false,
    'camera-controls="false" disables cameraControls',
  );

  // Test arScale and arPlacement attributes and properties
  instance.arScale = 'fixed';
  instance.arPlacement = 'wall';
  assert(
    instance.arScale === 'fixed' && instance.arPlacement === 'wall',
    'arScale and arPlacement properties sync with attributes',
  );

  // Test skyboxImage property
  instance.skyboxImage = '/hdr/studio_sky.hdr';
  assert(
    instance.skyboxImage === '/hdr/studio_sky.hdr',
    'skyboxImage property syncs with skybox-image attribute',
  );

  // Test canActivateAR
  assert(
    instance.canActivateAR === true,
    'canActivateAR returns true when arProvider is registered',
  );

  // Test arScale and arPlacement forwarded to activateAR
  await instance.activateAR();
  assert(
    arOptionsReceived?.arScale === 'fixed' &&
      arOptionsReceived?.arPlacement === 'wall',
    'activateAR forwards arScale and arPlacement to arProvider',
  );

  // Test imperative camera and screenshot APIs
  let jumpCalled = false;
  (instance as any).viewer = {
    getCameraOrbit: () => ({theta: 0.4, phi: 1.1, radius: 3.5}),
    getCameraTarget: () => ({x: 0.1, y: 0.2, z: 0.3}),
    getFieldOfView: () => 42,
    jumpCameraToGoal: () => {
      jumpCalled = true;
    },
    getModelMaterials: () => [
      {
        name: 'GoldTrim',
        pbrMetallicRoughness: {
          baseColorFactor: [1, 0.8, 0.2, 1],
          metallicFactor: 1,
          roughnessFactor: 0.2,
          setBaseColorFactor: () => {},
          setMetallicFactor: () => {},
          setRoughnessFactor: () => {},
        },
      },
    ],
    raycastFromScreenPoint: (x: number, y: number) =>
      x === 100 && y === 150
        ? {
            meshName: 'GoldTrim',
            hitPoint: [1, 2, 3],
            normal: [0, 1, 0],
            distance: 2.5,
          }
        : null,
  };
  (instance as any).canvas = {
    getBoundingClientRect: () => ({left: 10, top: 20}),
    toDataURL: () => 'data:image/png;base64,MOCK',
    toBlob: (cb: any) => cb(new Blob(['mock'], {type: 'image/png'})),
  };

  const elemOrbit = instance.getCameraOrbit();
  assert(
    Math.abs(elemOrbit.theta - 0.4) < 1e-4 &&
      Math.abs(elemOrbit.radius - 3.5) < 1e-4,
    'instance.getCameraOrbit() delegates to viewer',
  );
  const elemTarget = instance.getCameraTarget();
  assert(
    Math.abs(elemTarget.y - 0.2) < 1e-4,
    'instance.getCameraTarget() delegates to viewer',
  );
  assert(
    instance.getFieldOfView() === 42,
    'instance.getFieldOfView() returns vertical FOV in degrees',
  );
  instance.jumpCameraToGoal();
  assert(jumpCalled, 'instance.jumpCameraToGoal() delegates to viewer');

  assert(
    instance.toDataURL() === 'data:image/png;base64,MOCK',
    'instance.toDataURL() captures canvas image',
  );
  const blob = await instance.toBlob();
  assert(blob instanceof Blob, 'instance.toBlob() resolves to Blob');

  // P6a: Supersampled toBlob / toDataURL + resolveCaptureDimensions + WebGL2/WebGPU clamping
  {
    const eq2 = (a: [number, number], b: [number, number]) => a[0] === b[0] && a[1] === b[1];
    assert(eq2(resolveCaptureDimensions(960, 540, {scale: 2}, 8192), [1920, 1080]), 'resolveCaptureDimensions 960x540 scale:2 -> 1920x1080');
    assert(eq2(resolveCaptureDimensions(960, 540, {scale: 16}, 8192), [4096, 2304]), 'resolveCaptureDimensions scale:16 clamps proportionally to 4096x2304');
    assert(eq2(resolveCaptureDimensions(960, 540, {scale: 4, maxDimension: 2048}, 8192), [2048, 1152]), 'resolveCaptureDimensions honors maxDimension');
    assert(eq2(resolveCaptureDimensions(960, 540, {scale: 4, maxDimension: 4096}, 1024), [1024, 576]), 'resolveCaptureDimensions honors deviceMax');
    assert(eq2(resolveCaptureDimensions(960, 540, {scale: 3, width: 1280}), [1280, 720]), 'resolveCaptureDimensions explicit width overrides scale');
    assert(eq2(resolveCaptureDimensions(960, 540, {scale: 3, height: 1080}), [1920, 1080]), 'resolveCaptureDimensions explicit height overrides scale');
    assert(eq2(resolveCaptureDimensions(960, 540, {scale: 3, width: 800, height: 800}), [800, 800]), 'resolveCaptureDimensions explicit width+height');
    for (const bad of [0, -2, NaN, Infinity, -Infinity]) {
      assert(eq2(resolveCaptureDimensions(960, 540, {scale: bad}), [960, 540]), `resolveCaptureDimensions guards bad scale=${String(bad)}`);
    }
    const [ew, eh] = resolveCaptureDimensions(101, 51, {scale: 1, maxDimension: 101});
    assert(ew % 2 === 0 && eh % 2 === 0 && ew <= 100 && eh <= 100, 'resolveCaptureDimensions rounds to even <= cap');
    assert(eq2(resolveCaptureDimensions(8000, 4000, {scale: 1e308}), [4096, 2048]), 'resolveCaptureDimensions clamps huge finite scale preserving aspect');
    assert(eq2(resolveCaptureDimensions(960, 540, {scale: 1e-323}), [2, 2]), 'resolveCaptureDimensions clamps tiny subnormal scale to [2,2]');
    assert(eq2(resolveCaptureDimensions(960, 540, {width: 1, height: 10000}), [2, 4096]), 'resolveCaptureDimensions clamps extreme aspect safely');

    // Simulate ThreeJsView.beginCapture via prototype on both WebGL2 and WebGPU renderer shapes
    const runViewCapture = async (isWebGpu: boolean, devMax: number) => {
      let curDpr = 2;
      let curW = 960;
      let curH = 540;
      let styleMutated = false;
      let renderCount = 0;
      let mirrorInvalidations = 0;
      let resizeCalls = 0;
      const renderedSizes: Array<[number, number, number, number]> = [];
      const mockCam: any = {
        aspect: 960 / 540,
        fov: 45,
        projectionMatrix: {elements: new Float32Array(16)},
        updateProjectionMatrix() {},
      };
      const mockCanvas: any = {
        width: 1920,
        height: 1080,
        clientWidth: 960,
        clientHeight: 540,
        lastMime: undefined as string | undefined,
        lastQ: undefined as number | undefined,
        toDataURL(mime?: string, q?: number) {
          this.lastMime = mime;
          this.lastQ = q;
          return `data:${mime ?? 'image/png'};size=${this.width}x${this.height}`;
        },
        pendingBlobCb: null as ((b: Blob | null) => void) | null,
        toBlob(cb: (b: Blob | null) => void, mime?: string, q?: number) {
          this.lastMime = mime;
          this.lastQ = q;
          const tag = `${this.width}x${this.height}`;
          this.pendingBlobCb = (override) => cb(override ?? new Blob([tag], {type: mime ?? 'image/png'}));
        },
      };
      const mockRenderer: any = {
        getPixelRatio: () => curDpr,
        setPixelRatio: (d: number) => { curDpr = d; },
        setSize: (w: number, h: number, updateStyle?: boolean) => {
          if (updateStyle) styleMutated = true;
          curW = w;
          curH = h;
          mockCanvas.width = Math.round(w * curDpr);
          mockCanvas.height = Math.round(h * curDpr);
        },
        ...(isWebGpu
          ? {backend: {device: {limits: {maxTextureDimension2D: devMax}}}}
          : {capabilities: {maxTextureSize: devMax}}),
      };
      const fakeView: any = {
        destroyed: false,
        inCapture: false,
        captureHold: false,
        capturePendingResize: false,
        lastCssWidth: 960,
        lastCssHeight: 540,
        canvas: mockCanvas,
        renderer: mockRenderer,
        camera: mockCam,
        projMatrix: new Float32Array(16),
        planarMirrors: {invalidate: () => { mirrorInvalidations++; }},
        getEffectiveDpr: () => 2,
        render() {
          if (this.captureHold) return;
          renderCount++;
          renderedSizes.push([mockCanvas.width, mockCanvas.height, curDpr, mockCam.aspect]);
        },
        resize() {
          if (this.inCapture) { this.capturePendingResize = true; return; }
          resizeCalls++;
        },
        beginCapture: ThreeJsView.prototype.beginCapture,
      };
      const savedViewer = (instance as any).viewer;
      const savedCanvas = (instance as any).canvas;
      (instance as any).viewer = fakeView;
      (instance as any).canvas = mockCanvas;
      try {
        // Async toBlob({ scale: 2, mimeType: 'image/webp', quality: 0.85 })
        const p1 = instance.toBlob({scale: 2, mimeType: 'image/webp', quality: 0.85});
        assert(mockCanvas.width === Math.min(1920, devMax) && curDpr === 1, `P6a ${isWebGpu ? 'WebGPU' : 'WebGL2'} renders at supersampled size with dpr=1`);
        // Stray render while captureHold is active is skipped; resize is deferred
        const rcBeforeHold = renderCount;
        fakeView.render();
        assert(renderCount === rcBeforeHold, `P6a ${isWebGpu ? 'WebGPU' : 'WebGL2'} skips stray renders during captureHold`);
        fakeView.resize();
        assert(resizeCalls === 0, `P6a ${isWebGpu ? 'WebGPU' : 'WebGL2'} defers resize during active capture`);
        // Re-entrant capture rejected / empty
        assert(instance.toDataURL({scale: 2}) === '', `P6a ${isWebGpu ? 'WebGPU' : 'WebGL2'} blocks re-entrant toDataURL`);
        let reentrantRejected = false;
        try { await instance.toBlob({scale: 2}); } catch { reentrantRejected = true; }
        assert(reentrantRejected, `P6a ${isWebGpu ? 'WebGPU' : 'WebGL2'} rejects re-entrant toBlob`);
        mockCanvas.pendingBlobCb!(null);
        const b1 = await p1;
        assert(b1.type === 'image/webp' && mockCanvas.lastQ === 0.85, `P6a ${isWebGpu ? 'WebGPU' : 'WebGL2'} forwards mimeType & quality`);
        // Exact restore + deferred resize fired + mirrors invalidated before & after
        assert(curDpr === 2 && curW === 960 && curH === 540 && Math.abs(mockCam.aspect - 960 / 540) < 1e-6 && mockCam.fov === 45 && !styleMutated, `P6a ${isWebGpu ? 'WebGPU' : 'WebGL2'} restores dpr/size/aspect/fov without touching CSS style`);
        assert(resizeCalls === 1 && mirrorInvalidations >= 2, `P6a ${isWebGpu ? 'WebGPU' : 'WebGL2'} replays deferred resize & refreshes planar mirrors`);
        // Sync toDataURL with object options & scale: 16 clamp + quality clamp + NaN fallback + quality: 0
        const url = instance.toDataURL({scale: 16, mimeType: 'image/jpeg', quality: 1.8});
        const expW = Math.min(4096, devMax);
        const expH = Math.round((expW * 540) / 960 / 2) * 2;
        assert(url === `data:image/jpeg;size=${expW}x${expH}` && mockCanvas.lastQ === 1, `P6a ${isWebGpu ? 'WebGPU' : 'WebGL2'} toDataURL clamps scale:16 -> ${expW}x${expH}`);
        instance.toDataURL({mimeType: 'image/jpeg', quality: 0, qualityArgument: 0.8});
        assert(mockCanvas.lastQ === 0, `P6a ${isWebGpu ? 'WebGPU' : 'WebGL2'} quality: 0 takes precedence over qualityArgument`);
        instance.toDataURL({mimeType: 'image/jpeg', quality: NaN, qualityArgument: 0.75});
        assert(mockCanvas.lastQ === 0.75, `P6a ${isWebGpu ? 'WebGPU' : 'WebGL2'} non-finite quality falls back to qualityArgument`);
        // inRender guard rejects capture mid-frame
        fakeView.inRender = true;
        assert(instance.toDataURL({scale: 2}) === '', `P6a ${isWebGpu ? 'WebGPU' : 'WebGL2'} blocks capture during active render`);
        fakeView.inRender = false;
        // Mid-capture dispose skips mutating disposed renderer while releasing inCapture
        const pDisp = instance.toBlob({scale: 2});
        let setSizeAfterDispose = false;
        const origSetSize = mockRenderer.setSize;
        mockRenderer.setSize = (w: number, h: number, s?: boolean) => { setSizeAfterDispose = true; origSetSize(w, h, s); };
        fakeView.destroyed = true;
        mockCanvas.pendingBlobCb!(null);
        await pDisp;
        mockRenderer.setSize = origSetSize;
        fakeView.destroyed = false;
        mockRenderer.setPixelRatio(2);
        mockRenderer.setSize(960, 540, false);
        assert(!setSizeAfterDispose && !fakeView.inCapture, `P6a ${isWebGpu ? 'WebGPU' : 'WebGL2'} skips renderer mutation if disposed mid-capture`);
        // Restore even when toDataURL throws
        mockCanvas.toDataURL = () => { throw new Error('tainted'); };
        let threw = false;
        try { instance.toDataURL({width: 800, height: 800}); } catch { threw = true; }
        assert(threw && !fakeView.inCapture && curW === 960 && curH === 540 && curDpr === 2, `P6a ${isWebGpu ? 'WebGPU' : 'WebGL2'} restores viewport on thrown capture`);
      } finally {
        (instance as any).viewer = savedViewer;
        (instance as any).canvas = savedCanvas;
      }
    };
    await runViewCapture(false, 8192);
    await runViewCapture(true, 1024);
  }

  // Test model.materials and getMaterialByName
  const modelFacade = instance.model;
  assert(
    modelFacade !== null && modelFacade.materials.length === 1,
    'instance.model.materials exposes material proxy list',
  );
  assert(
    modelFacade?.getMaterialByName('GoldTrim')?.name === 'GoldTrim',
    'instance.model.getMaterialByName looks up material by name',
  );

  // Test positionAndNormalFromPoint(pixelX, pixelY)
  const hitRes = instance.positionAndNormalFromPoint(100, 150);
  assert(
    hitRes !== null &&
      hitRes.position.toString() === '1m 2m 3m' &&
      hitRes.normal.toString() === '0m 1m 0m',
    'instance.positionAndNormalFromPoint returns position and normal with model-viewer toString() formatting',
  );

  // Test turntableRotation and resetTurntableRotation delegation
  let resetTheta: number | undefined;
  (instance as any).viewer.turntableRotation = 1.25;
  (instance as any).viewer.resetTurntableRotation = (theta = 0) => {
    resetTheta = theta;
    (instance as any).viewer.turntableRotation = theta;
  };
  assert(
    Math.abs(instance.turntableRotation - 1.25) < 1e-5,
    'instance.turntableRotation reads viewer.turntableRotation',
  );
  instance.resetTurntableRotation(0.5);
  assert(
    resetTheta === 0.5 && Math.abs(instance.turntableRotation - 0.5) < 1e-5,
    'instance.resetTurntableRotation(theta) delegates to viewer.resetTurntableRotation',
  );

  // Test GA telemetry events (three-load, three-error) and declarative [slot="poster"] / [slot="error"]
  const posterSlotEl: any = {hidden: false, style: {display: 'block'}};
  const errorSlotEl: any = {hidden: true, style: {display: 'none'}};
  (instance as any).querySelector = (sel: string) => {
    if (sel === '[slot="poster"]') return posterSlotEl;
    if (sel === '[slot="error"]') return errorSlotEl;
    return null;
  };
  let threeLoadDetail: any = null;
  let threeErrorDetail: any = null;
  instance.addEventListener('three-load', (e: any) => {
    threeLoadDetail = e.detail;
  });
  instance.addEventListener('three-error', (e: any) => {
    threeErrorDetail = e.detail;
  });

  const validMockGlb = {
    gltf: {asset: {version: '2.0'}, meshes: []},
    bin: new ArrayBuffer(0),
  };
  (instance as any).viewer.loadGLBData = () => {};
  (instance as any).viewer.setSelectedMeshes = () => {};
  await instance.loadModel(validMockGlb as any);
  assert(
    threeLoadDetail !== null &&
      threeLoadDetail.source === 'model' &&
      Array.isArray(threeLoadDetail.model?.gltf?.meshes),
    'loadModel dispatches three-load CustomEvent with { model, source }',
  );
  assert(
    posterSlotEl.hidden === true && posterSlotEl.style.display === 'none',
    'loadModel hides [slot="poster"] child',
  );
  assert(
    errorSlotEl.hidden === true && errorSlotEl.style.display === 'none',
    'loadModel keeps [slot="error"] child hidden',
  );

  (instance as any).viewer.loadGLBData = () => {
    throw new Error('corrupt GLB');
  };
  let loadFailed = false;
  try {
    await instance.loadModel(validMockGlb as any);
  } catch {
    loadFailed = true;
  }
  assert(loadFailed, 'loadModel rejects when viewer.loadGLBData throws');
  assert(
    threeErrorDetail !== null &&
      threeErrorDetail.stage === 'load' &&
      threeErrorDetail.message === 'corrupt GLB',
    'failed loadModel dispatches three-error CustomEvent with { error, message, stage: "load" }',
  );

  assert(
    errorSlotEl.hidden === false && errorSlotEl.style.display === '',
    'failed loadModel reveals [slot="error"] child',
  );

  // The poster stays up and `load` waits until embedded textures upload.
  {
    let releaseTextures: () => void = () => {};
    (instance as any).viewer.loadGLBData = () => {};
    (instance as any).viewer.whenTexturesReady = () =>
      new Promise<void>((resolve) => {
        releaseTextures = resolve;
      });
    posterSlotEl.hidden = false;
    posterSlotEl.style.display = 'block';
    threeLoadDetail = null;
    const pendingLoad = instance.loadModel(validMockGlb as any);
    await new Promise((r) => setTimeout(r, 10));
    assert(
      threeLoadDetail === null && posterSlotEl.hidden === false,
      'loadModel keeps the poster and defers three-load until textures are ready',
    );
    releaseTextures();
    await pendingLoad;
    assert(
      threeLoadDetail !== null && posterSlotEl.hidden === true,
      'loadModel hides the poster and fires three-load once textures upload',
    );
    delete (instance as any).viewer.whenTexturesReady;
  }

  // `camera-target="auto"` (or removing the attribute) clears the pivot.
  {
    const targetCalls: string[] = [];
    (instance as any).viewer.setTarget = (x: number, y: number, z: number) =>
      targetCalls.push(`set ${x} ${y} ${z}`);
    (instance as any).viewer.clearTarget = () => targetCalls.push('clear');
    instance.setAttribute('camera-target', '4m 5m 6m');
    instance.setAttribute('camera-target', 'auto');
    instance.setAttribute('camera-target', '1 2 3');
    instance.removeAttribute('camera-target');
    assert(
      JSON.stringify(targetCalls) ===
        JSON.stringify(['set 4 5 6', 'clear', 'set 1 2 3', 'clear']),
      'camera-target="auto" and removing camera-target call viewer.clearTarget()',
    );
  }

  // Host-authored same-origin relative posters skip `remote_content`.
  {
    const gAny = globalThis as Record<string, unknown>;
    const prevLocation = gAny['location'];
    gAny['location'] = {
      origin: 'https://app.example',
      href: 'https://app.example/studio/index.html',
    };
    try {
      assert(
        isSameOriginRelativeUrl('/images/posters/house.webp') &&
          isSameOriginRelativeUrl('posters/house.webp'),
        'isSameOriginRelativeUrl accepts clean same-origin relative poster paths',
      );
      assert(
        !isSameOriginRelativeUrl('https://evil.example/p.webp') &&
          !isSameOriginRelativeUrl('//evil.example/p.webp') &&
          !isSameOriginRelativeUrl('../secret.webp') &&
          !isSameOriginRelativeUrl('/a/%2e%2e/b.webp') &&
          !isSameOriginRelativeUrl('javascript:alert(1)') &&
          !isSameOriginRelativeUrl('/a\\b.webp'),
        'isSameOriginRelativeUrl rejects cross-origin, protocol-relative, traversal, encoded, and scheme URLs',
      );
      gAny['location'] = {origin: 'null', href: 'about:srcdoc'};
      assert(
        !isSameOriginRelativeUrl('/images/posters/house.webp'),
        'isSameOriginRelativeUrl is always false on opaque-origin hosts',
      );
    } finally {
      gAny['location'] = prevLocation;
    }
  }

  // `kits` attribute is parsed into normalized domain kit names.
  instance.setAttribute('kits', 'Architecture, mechanical  architecture');
  assert(
    JSON.stringify((instance as any).scriptKits) ===
      JSON.stringify(['architecture', 'mechanical']),
    'kits attribute parses into lowercase, deduplicated scriptKits',
  );
  instance.removeAttribute('kits');
  assert(
    (instance as any).scriptKits.length === 0,
    'scriptKits is empty without a kits attribute',
  );

  // `cutaway="off"` toggles dollhouse culling on the viewer without a reload.
  {
    let renderRequests = 0;
    let syncRenders = 0;
    (instance as any).viewer.cutawayEnabled = true;
    (instance as any).viewer.requestRender = () => renderRequests++;
    (instance as any).viewer.render = () => syncRenders++;
    instance.setAttribute('cutaway', 'off');
    const off = (instance as any).viewer.cutawayEnabled;
    instance.setAttribute('cutaway', 'auto');
    const on = (instance as any).viewer.cutawayEnabled;
    instance.removeAttribute('cutaway');
    assert(
      off === false &&
        on === true &&
        (instance as any).viewer.cutawayEnabled === true &&
        renderRequests >= 3 &&
        syncRenders === 0 &&
        ThreeLiveElement.observedAttributes.includes('cutaway'),
      'cutaway="off" disables and "auto"/removal re-enables viewer.cutawayEnabled',
    );
  }

  // Test three-context-lost and three-context-restored forwarding from canvas
  const canvasListeners = new Map<string, Function>();
  const mockCanvasForCtx: any = {
    style: {},
    addEventListener: (type: string, cb: Function) => {
      canvasListeners.set(type, cb);
    },
  };
  (instance as any).querySelector = (sel: string) => {
    if (sel === 'canvas') return mockCanvasForCtx;
    if (sel === '[slot="poster"]') return posterSlotEl;
    if (sel === '[slot="error"]') return errorSlotEl;
    return null;
  };
  (instance as any).setupDOM();
  let ctxLostEvent: any = null;
  let ctxRestoredEvent: any = null;
  instance.addEventListener('three-context-lost', (e: any) => {
    ctxLostEvent = e.detail;
  });
  instance.addEventListener('three-context-restored', (e: any) => {
    ctxRestoredEvent = e.detail;
  });
  canvasListeners.get('webglcontextlost')?.({type: 'webglcontextlost'});
  canvasListeners.get('webglcontextrestored')?.({type: 'webglcontextrestored'});
  assert(
    ctxLostEvent?.originalEvent?.type === 'webglcontextlost',
    'webglcontextlost on canvas dispatches three-context-lost on <three-live>',
  );
  assert(
    ctxRestoredEvent?.originalEvent?.type === 'webglcontextrestored',
    'webglcontextrestored on canvas dispatches three-context-restored on <three-live>',
  );

  // Test package.json bin wrapper and three-live.d.ts attribute parity (Workstream #4)
  const fs = require('fs');
  const path = require('path');
  const rootDir = path.resolve(__dirname, '../..');
  const pkgPath = path.join(rootDir, 'package.json');
  const dtsPath = path.join(rootDir, 'three-live.d.ts');
  if (fs.existsSync(pkgPath) && fs.existsSync(dtsPath)) {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    assert(
      pkg.bin && pkg.bin['three-live-cli'] === './bin/three-live-cli.js',
      'package.json declares bin.three-live-cli',
    );
    assert(
      fs.existsSync(path.join(rootDir, 'bin/three-live-cli.js')),
      'bin/three-live-cli.js wrapper exists',
    );
    const dts = fs.readFileSync(dtsPath, 'utf8');
    const missingFromDts = ThreeLiveElement.observedAttributes.filter(
      (attr) => !dts.includes(`'${attr}'`) && !dts.includes(` ${attr}?:`),
    );
    assert(
      missingFromDts.length === 0,
      `three-live.d.ts covers all observedAttributes (missing: ${missingFromDts.join(', ')})`,
    );
  }

  // Removing `camera-orbit` clears pinned initial distance & angles back to default auto-framing
  {
    const calls: string[] = [];
    const savedViewer = (instance as any).viewer;
    (instance as any).viewer = {
      setInitialCamera(t?: number, p?: number, d?: number) {
        calls.push(`init:${t},${p},${d}`);
      },
      useDefaultDistance() {
        calls.push('useDefaultDistance');
      },
    };
    instance.setAttribute('camera-orbit', '120deg 88.5deg 23.1m');
    instance.removeAttribute('camera-orbit');
    (instance as any).viewer = savedViewer;
    assert(
      calls.includes('init:0,75,undefined') && calls.includes('useDefaultDistance'),
      'removeAttribute("camera-orbit") resets orbit angles and clears pinned distance to auto-framing',
    );
  }

  console.log(
    `\n🏆 <three-live> Element Test Results: ${passed} Passed, ${failed} Failed.`,
  );
  if (failed > 0) process.exit(1);
}

runElementTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
