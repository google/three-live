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
 * @fileoverview `<model-viewer>` v4.4.0 parity, PR 1: statics, field-of-view
 * limits, sensitivities, credentials, interaction prompt, a11y, crossfade,
 * schema, lifecycle events, and viewport-gated `modelIsVisible`.
 */

import * as THREE from 'three';
import {getSharedRegistry} from '../src/plugin';
import {sceneToGLB} from '../src/three-convert';
import {ThreeJsView} from '../src/three-js-view';
import {
  a11yOrientationKey,
  ThreeLiveElement,
} from '../src/three-live-element';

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

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function makeMockCanvas() {
  const listeners = new Map<string, Function[]>();
  const captured = new Set<number>();
  return {
    width: 640,
    height: 480,
    style: {cssText: '', touchAction: ''} as Record<string, string>,
    getBoundingClientRect: () => ({left: 0, top: 0, width: 640, height: 480}),
    addEventListener: (ev: string, fn: Function) => {
      const list = listeners.get(ev) ?? [];
      list.push(fn);
      listeners.set(ev, list);
    },
    removeEventListener: (ev: string, fn: Function) => {
      const list = listeners.get(ev);
      if (list) listeners.set(ev, list.filter((f) => f !== fn));
    },
    setPointerCapture: (id: number) => captured.add(id),
    releasePointerCapture: (id: number) => captured.delete(id),
    dispatch: (ev: string, payload: Record<string, unknown>) => {
      for (const fn of [...(listeners.get(ev) ?? [])]) {
        fn({type: ev, preventDefault: () => {}, ...payload});
      }
    },
    getCapturedPointers: () => [...captured],
    getContext: () => null,
  };
}

function installMockDom() {
  const createdElements: any[] = [];
  const headChildren: any[] = [];
  const makeEl = (tag: string) => {
    const attrs = new Map<string, string>();
    const el: any = {
      tagName: tag.toUpperCase(),
      style: {cssText: '', touchAction: '', opacity: '', display: ''},
      children: [] as any[],
      dataset: {} as Record<string, string>,
      textContent: '',
      className: '',
      id: '',
      alt: '',
      src: '',
      setAttribute: (k: string, v: string) => attrs.set(k, v),
      getAttribute: (k: string) => attrs.get(k) ?? null,
      hasAttribute: (k: string) => attrs.has(k),
      removeAttribute: (k: string) => attrs.delete(k),
      addEventListener: () => {},
      removeEventListener: () => {},
      appendChild: (c: any) => {
        el.children.push(c);
        return c;
      },
      remove: () => {
        el._removed = true;
      },
      getBoundingClientRect: () => ({left: 0, top: 0, width: 640, height: 480}),
      getContext: () => null,
    };
    if (tag === 'canvas') {
      Object.assign(el, makeMockCanvas());
    }
    createdElements.push(el);
    return el;
  };

  (globalThis as any).document = {
    readyState: 'complete',
    head: {
      appendChild: (n: any) => headChildren.push(n),
    },
    getElementById: (id: string) =>
      headChildren.find((c) => c.id === id) ?? null,
    createElement: makeEl,
    createElementNS: (_ns: string, tag: string) => makeEl(tag),
    querySelectorAll: () => [],
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  (globalThis as any).getComputedStyle = () => ({position: 'relative'});
  return {createdElements, headChildren};
}

class MockThreeLiveHost extends ThreeLiveElement {
  public attrs = new Map<string, string>();
  public listeners = new Map<string, Array<{fn: Function; once?: boolean}>>();
  public override style: any = {};
  public domChildren: any[] = [];
  public mockHotspots: any[] = [];
  public dispatchedEvents: Array<{type: string; detail: unknown}> = [];

  override getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }
  override setAttribute(name: string, value: string): void {
    const old = this.getAttribute(name);
    this.attrs.set(name, String(value));
    this.attributeChangedCallback(name, old, String(value));
  }
  override removeAttribute(name: string): void {
    const old = this.getAttribute(name);
    this.attrs.delete(name);
    this.attributeChangedCallback(name, old, null);
  }
  override hasAttribute(name: string): boolean {
    return this.attrs.has(name);
  }
  override addEventListener(
    event: string,
    fn: any,
    opts?: boolean | AddEventListenerOptions,
  ): void {
    const list = this.listeners.get(event) ?? [];
    list.push({
      fn,
      once: typeof opts === 'object' ? Boolean(opts?.once) : false,
    });
    this.listeners.set(event, list);
  }
  override removeEventListener(event: string, fn: any): void {
    const list = this.listeners.get(event);
    if (list) {
      this.listeners.set(
        event,
        list.filter((entry) => entry.fn !== fn),
      );
    }
  }
  override dispatchEvent(event: any): boolean {
    this.dispatchedEvents.push({type: event.type, detail: event.detail});
    const list = [...(this.listeners.get(event.type) ?? [])];
    for (const entry of list) {
      if (entry.once) {
        this.removeEventListener(event.type, entry.fn);
      }
      entry.fn(event);
    }
    return true;
  }
  override querySelector(sel: string): any {
    if (sel === 'canvas') {
      return this.domChildren.find((c) => c.tagName === 'CANVAS') ?? null;
    }
    return null;
  }
  override querySelectorAll(sel: string): any {
    if (sel.includes('hotspot')) return this.mockHotspots;
    return [];
  }
  override appendChild(child: any): any {
    this.domChildren.push(child);
    return child;
  }
}

function boxGlb(threeLive?: Record<string, unknown>): ArrayBuffer {
  const scene = new THREE.Scene();
  scene.add(
    new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()),
  );
  if (threeLive) {
    (scene.userData as any).threeLive = threeLive;
  }
  const glb = sceneToGLB(scene);
  return glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength) as ArrayBuffer;
}

/** A `.gltf` JSON whose only buffer is the external `uri`. */
function gltfJson(uri: string): ArrayBuffer {
  return new TextEncoder().encode(
    JSON.stringify({asset: {version: '2.0'}, buffers: [{uri, byteLength: 4}]}),
  ).buffer as ArrayBuffer;
}

async function run(): Promise<void> {
  console.log('=== Testing <model-viewer> v4.4.0 parity (PR 1) ===');
  const {headChildren} = installMockDom();
  ThreeLiveElement.registerRenderer('auto', (container, canvas, opts) =>
    new ThreeJsView(container, canvas, opts),
  );
  const reg = getSharedRegistry();
  const prevFetch = globalThis.fetch;
  const fetches: Array<{url: string; init: any}> = [];
  const glbOverrides = new Map<string, ArrayBuffer>();
  (globalThis as any).fetch = async (url: string, init: any) => {
    fetches.push({url, init});
    const body = glbOverrides.get(url) ?? (
      /\.gltf$/.test(url)
        ? gltfJson('data.bin')
        : /\.bin$/.test(url)
          ? new Uint8Array(4).buffer
          : boxGlb()
    );
    return {ok: true, status: 200, headers: {get: () => null}, arrayBuffer: async () => body};
  };

  const mount = (attrs: Record<string, string>) => {
    const el = new MockThreeLiveHost();
    el.attrs.set('capabilities', 'viewer');
    for (const [k, v] of Object.entries(attrs)) el.attrs.set(k, v);
    el.connectedCallback();
    return el;
  };
  const errorOf = (el: MockThreeLiveHost) =>
    String((el.dispatchedEvents.find((e) => e.type === 'error')?.detail as any)?.error?.message ?? '');

  try {
    // 1. Statics + self.ModelViewerElement pre-config
    {
      ThreeLiveElement.minimumRenderScale = 5;
      assert(ThreeLiveElement.minimumRenderScale === 1, 'minimumRenderScale clamps to 1');
      ThreeLiveElement.minimumRenderScale = 0.1;
      assert(ThreeLiveElement.minimumRenderScale === 0.25, 'minimumRenderScale clamps to 0.25');
      ThreeLiveElement.minimumRenderScale = NaN;
      assert(ThreeLiveElement.minimumRenderScale === 0.25, 'minimumRenderScale ignores NaN');
      ThreeLiveElement.minimumRenderScale = 0.5;
      ThreeLiveElement.modelCacheSize = 12;
      assert(ThreeLiveElement.modelCacheSize === 12, 'modelCacheSize round-trips');
      for (const k of ['Model', 'Material', 'PBRMetallicRoughness', 'TextureInfo', 'Texture', 'Sampler', 'Image']) {
        assert(typeof (ThreeLiveElement as any)[k] === 'function', `ThreeLiveElement.${k} class static exists`);
      }

      (globalThis as any).ModelViewerElement = {
        dracoDecoderLocation: '/self/draco/',
        ktx2TranscoderLocation: '/self/basis/',
        meshoptDecoderLocation: '/self/meshopt_decoder.js',
        lottieLoaderLocation: '/self/LottieLoader.js',
      };
      const pre = mount({});
      assert(
        ThreeLiveElement.dracoDecoderLocation === '/self/draco/' &&
          ThreeLiveElement.ktx2TranscoderLocation === '/self/basis/' &&
          ThreeLiveElement.meshoptDecoderLocation === '/self/meshopt_decoder.js' &&
          ThreeLiveElement.lottieLoaderLocation === '/self/LottieLoader.js',
        'self.ModelViewerElement = {...} pre-config sets the decoder locations',
      );
      pre.disconnectedCallback();
      delete (globalThis as any).ModelViewerElement;
      reg.dracoDecoderPath = null;
      reg.ktx2TranscoderPath = null;
      reg.meshoptDecoderLocation = null;
      reg.lottieLoaderLocation = null;
    }

    // 2. mapURLs, with-credentials, before-render / load order, schema
    {
      ThreeLiveElement.mapURLs((url) => url.replace('/models/', '/cdn/models/'));
      const el = mount({src: '/models/box.glb', 'with-credentials': '', 'generate-schema': '', alt: 'A </script><b>box', 'ios-src': '/models/box.usdz'});
      await el.whenReady(3000);
      const f = fetches[fetches.length - 1];
      assert(f?.url === '/cdn/models/box.glb', `mapURLs rewrites src before fetching (got ${f?.url})`);
      assert(f?.init?.credentials === 'include', 'with-credentials fetches with credentials: include');
      const types = el.dispatchedEvents.map((e) => e.type);
      assert(!types.includes('preload'), 'no element-level preload event (upstream has none)');
      const iBefore = types.indexOf('before-render');
      const iLoad = types.indexOf('load');
      assert(iBefore >= 0 && iBefore < iLoad, `before-render fires before load (${types.join(',')})`);
      const schemas = () => headChildren.filter((c) => c.type === 'application/ld+json' && !c._removed);
      const schema = schemas()[0];
      const json = schema ? JSON.parse(schema.textContent) : null;
      assert(
        json?.['@type'] === '3DModel' && json.name === 'A </script><b>box' &&
          json.encoding?.[0]?.contentUrl === '/models/box.glb' &&
          json.encoding?.[0]?.encodingFormat === 'model/gltf-binary' &&
          json.encoding?.[1]?.encodingFormat === 'model/vnd.usdz+zip',
        'generate-schema writes Schema.org 3DModel JSON-LD',
      );
      assert(!schema.textContent.includes('<'), 'JSON-LD escapes < (no </script> break-out)');
      el.setAttribute('src', '/models/other.glb');
      assert(
        JSON.parse(schemas()[0].textContent).encoding[0].contentUrl === '/models/other.glb',
        'schema follows a src change immediately',
      );
      await el.whenReady(3000);

      // Scene-graph classes support instanceof.
      const model = el.model;
      assert(model instanceof (ThreeLiveElement as any).Model, 'el.model instanceof ModelViewerElement.Model');
      assert(
        model.materials[0] instanceof (ThreeLiveElement as any).Material &&
          model.materials[0].pbrMetallicRoughness instanceof (ThreeLiveElement as any).PBRMetallicRoughness,
        'materials are instanceof Material / PBRMetallicRoughness',
      );

      // updateComplete, getIdealAspect, hasBakedShadow
      assert((await el.updateComplete) === true, 'updateComplete resolves true');
      assert(Number.isFinite(el.getIdealAspect()) && el.getIdealAspect() > 0, 'getIdealAspect() is positive');
      assert(el.hasBakedShadow() === false, 'opaque box has no baked shadow');

      // updateFraming() recomputes bounds after the model is scaled.
      const v = el.viewer as any;
      const r0 = v.bounds.radius;
      v.meshObjects[0].scale.set(2, 2, 2);
      await el.updateFraming();
      assert(Math.abs(v.bounds.radius / r0 - 2) < 0.02, `updateFraming() picks up a 2x scale (${v.bounds.radius / r0})`);
      assert(Math.abs(el.getDimensions().x - 2) < 0.02, 'getDimensions() reflects updateFraming()');

      // Viewport-gated modelIsVisible + model-visibility event
      assert(el.modelIsVisible === true, 'loaded model is visible in viewport');
      (el as any).inViewportStrict = false;
      (el as any).syncModelVisibility();
      assert(el.modelIsVisible === false, 'modelIsVisible is false when out of viewport');
      const vis = el.dispatchedEvents.filter((e) => e.type === 'model-visibility');
      assert((vis[vis.length - 1]?.detail as any)?.visible === false, 'model-visibility fires visible:false');
      (el as any).inViewportStrict = true;

      // Schema survives disconnect / reconnect.
      el.disconnectedCallback();
      assert(schemas().length === 0, 'schema removed on disconnect');
      el.connectedCallback();
      assert(schemas().length === 1, 'schema re-added on reconnect');
      el.removeAttribute('generate-schema');
      assert(schemas().length === 0, 'removing generate-schema removes the JSON-LD script');
      el.disconnectedCallback();

      // mapURLs + with-credentials reach glTF sub-resources.
      fetches.length = 0;
      const g = mount({src: 'https://app.example/models/scene.gltf', 'with-credentials': ''});
      await g.whenReady(3000);
      const bin = fetches.find((x) => /data\.bin$/.test(x.url));
      assert(/\/cdn\/models\/data\.bin$/.test(bin?.url ?? ''), `mapURLs applies to .gltf buffers (${bin?.url})`);
      assert(bin?.init?.credentials === 'include', 'with-credentials applies to .gltf sub-resources');
      g.disconnectedCallback();

      // Capability checks run on the mapped URL, including mapped blob: URIs.
      ThreeLiveElement.mapURLs(() => 'https://evil.example/data.bin');
      for (const uri of ['data.bin', 'blob:https://app.example/123']) {
        const locked = new MockThreeLiveHost();
        locked.attrs.set('capabilities', 'none');
        locked.connectedCallback();
        await locked.loadModel(gltfJson(uri)).catch(() => {});
        assert(
          /remote_content/.test(errorOf(locked)) && /evil\.example/.test(errorOf(locked)),
          `mapped ${uri.slice(0, 5)} URI is capability-checked (${errorOf(locked)})`,
        );
        locked.disconnectedCallback();
      }
      ThreeLiveElement.mapURLs(null);
    }

    // 3. min / max field of view (honored before load, clamping like <model-viewer>)
    {
      const el = new MockThreeLiveHost();
      assert(el.getMinimumFieldOfView() === 12, 'default min-field-of-view is 12deg');
      assert(el.getMaximumFieldOfView() === 30, 'default max-field-of-view is the framed 30deg');
      el.attrs.set('field-of-view', '38deg');
      assert(
        el.getFieldOfView() === 38 && el.getMaximumFieldOfView() === 38,
        'explicit field-of-view above 30deg is honored when max-field-of-view is unset',
      );
      el.attrs.set('field-of-view', '180deg');
      assert(el.getFieldOfView() === 179, 'explicit field-of-view clamps to physical max (179deg) when max-field-of-view is unset');
      el.attrs.set('max-field-of-view', '30deg');
      assert(el.getFieldOfView() === 30, 'explicit max-field-of-view clamps wider field-of-view');
      el.attrs.set('min-field-of-view', '90deg');
      el.attrs.set('max-field-of-view', '100deg');
      el.attrs.delete('field-of-view');
      assert(
        el.getFieldOfView() === 90 && el.getMinimumFieldOfView() === 90 && el.getMaximumFieldOfView() === 100,
        'min/max-field-of-view are honored before load',
      );
      el.attrs.set('capabilities', 'viewer');
      el.attrs.set('src', '/box.glb');
      el.connectedCallback();
      await el.whenReady(3000);
      assert(Math.abs(el.getFieldOfView() - 90) < 1e-6, 'viewer starts at the clamped 90deg');
      el.setAttribute('max-field-of-view', '60deg');
      el.setAttribute('min-field-of-view', '10deg');
      el.setAttribute('field-of-view', '45deg');
      assert(Math.abs(el.getFieldOfView() - 45) < 1e-6, 'field-of-view 45deg allowed with max 60deg');
      el.setAttribute('max-field-of-view', '40deg');
      assert(Math.abs(el.getFieldOfView() - 40) < 1e-6, 'lowering max-field-of-view clamps the camera');
      // JS property defaults & reflection for fieldOfView / minFieldOfView / maxFieldOfView
      assert(el.fieldOfView === '45deg' && el.minFieldOfView === '10deg' && el.maxFieldOfView === '40deg', 'FOV JS getters read attributes');
      el.minFieldOfView = '12deg';
      el.maxFieldOfView = '50deg';
      assert(
        el.attrs.get('min-field-of-view') === '12deg' && el.attrs.get('max-field-of-view') === '50deg',
        'minFieldOfView / maxFieldOfView setters reflect to attributes',
      );
      // Raising max-field-of-view does not discard current FOV (matches <model-viewer> applyOptions)
      assert(Math.abs(el.getFieldOfView() - 40) < 1e-6, 'raising max-field-of-view keeps current FOV (40deg)');
      // Re-applying the same literal attribute string after raising max-field-of-view must still take effect
      el.setAttribute('field-of-view', '45deg');
      assert(Math.abs(el.getFieldOfView() - 45) < 1e-6, 'repeating identical field-of-view string re-applies under new max (45deg)');
      el.fieldOfView = '30deg';
      assert(el.attrs.get('field-of-view') === '30deg' && Math.abs(el.getFieldOfView() - 30) < 1e-6, 'fieldOfView setter updates camera');
      el.removeAttribute('field-of-view');
      el.removeAttribute('min-field-of-view');
      el.removeAttribute('max-field-of-view');
      assert(
        el.fieldOfView === 'auto' && el.minFieldOfView === 'auto' && el.maxFieldOfView === 'auto',
        'unset FOV JS properties default to auto',
      );
      el.disconnectedCallback();
    }

    // 3b. Narrow-viewport FOV parity: resize updates camera.fov & getters, min stays un-widened, no 120deg cap, framedFovDeg separation
    {
      const el = mount({src: '/box.glb', 'camera-controls': ''});
      await el.whenReady(3000);
      const v = el.viewer as any;
      const canvas = v.canvas;
      const host = v.container;
      const setSize = (w: number, h: number) => {
        canvas.width = w;
        canvas.height = h;
        canvas.getBoundingClientRect = () => ({left: 0, top: 0, width: w, height: h});
        if (host) host.getBoundingClientRect = () => ({left: 0, top: 0, width: w, height: h});
        v.resize();
      };
      // Changing min/max preserves user zoom
      el.zoom(5);
      const zoomedFov = el.getFieldOfView();
      assert(zoomedFov < 29 && zoomedFov > 12, `zoom(5) narrowed FOV (${zoomedFov})`);
      const autoDistZoomed = v.computeDefaultAutoDistance();
      el.maxFieldOfView = '60deg';
      assert(Math.abs(el.getFieldOfView() - zoomedFov) < 1e-6, 'changing max-field-of-view preserves user zoom');
      el.maxFieldOfView = '30deg';
      el.fieldOfView = '30deg';
      assert(
        Math.abs(v.computeDefaultAutoDistance() - autoDistZoomed) < 1e-6,
        '100% framing distance stays anchored to framedFovDeg while zoomed',
      );
      // Narrow viewport widens field-of-view and getMaximumFieldOfView(), not getMinimumFieldOfView()
      const ideal = el.getIdealAspect();
      assert(ideal > 0, `idealAspect positive (${ideal})`);
      setSize(Math.round(480 * ideal * 0.5), 480);
      const aspect = v.camera.aspect;
      const expectedNarrow = (2 * Math.atan(Math.tan((15 * Math.PI) / 180) * (ideal / aspect)) * 180) / Math.PI;
      assert(
        Math.abs(v.camera.fov - expectedNarrow) < 1e-3 &&
          Math.abs(el.getFieldOfView() - expectedNarrow) < 1e-3 &&
          Math.abs(el.getMaximumFieldOfView() - expectedNarrow) < 1e-3,
        `resize updates camera.fov & getters on narrow viewport (got ${el.getFieldOfView()}, expected ${expectedNarrow})`,
      );
      assert(Math.abs(el.getMinimumFieldOfView() - 12) < 1e-6, 'getMinimumFieldOfView stays un-widened (12deg)');
      el.zoom(1000);
      assert(Math.abs(el.getFieldOfView() - 12) < 1e-4, `zoom in on narrow viewport reaches 12deg (got ${el.getFieldOfView()})`);
      el.zoom(-1000);
      assert(Math.abs(el.getFieldOfView() - expectedNarrow) < 1e-3, `zoom out returns to adjusted max (${el.getFieldOfView()})`);
      // Out-of-limits FOV (e.g. walkthrough walk-fov) is preserved on resize
      v.setFieldOfView(70);
      setSize(Math.round(480 * ideal * 0.4), 480);
      assert(Math.abs(v.getFieldOfView() - 70) < 1e-6, 'resize preserves explicit out-of-limits FOV');
      // Explicit >120deg FOV is not dropped to 120deg on narrow viewports (capped only at 179deg)
      el.maxFieldOfView = '140deg';
      el.fieldOfView = '140deg';
      setSize(Math.round(480 * ideal * 0.8), 480);
      assert(el.getFieldOfView() > 140 && el.getFieldOfView() <= 179, `140deg widens on narrow viewport without 120deg drop (${el.getFieldOfView()})`);
      // Custom framedFovDeg is used by computeSceneFraming() for idealAspect
      setSize(640, 480);
      el.maxFieldOfView = '90deg';
      el.fieldOfView = '90deg';
      await el.updateFraming();
      const ideal90 = el.getIdealAspect();
      el.fieldOfView = '15deg';
      await el.updateFraming();
      const ideal15 = el.getIdealAspect();
      assert(Math.abs(ideal90 - ideal15) > 1e-3, `idealAspect reflects framedFovDeg (90deg=${ideal90}, 15deg=${ideal15})`);
      el.disconnectedCallback();
    }

    // 4. Sensitivities, inputSensitivity, zoom() through the field-of-view range
    {
      const el = mount({src: '/box.glb', 'camera-controls': '', 'zoom-sensitivity': '2', 'pan-sensitivity': '3'});
      await el.whenReady(3000);
      const v = el.viewer as any;
      assert(v.zoomSensitivity === 2 && v.panSensitivity === 3, 'zoom/pan-sensitivity reach the viewer');
      assert(el.zoomSensitivity === 2 && el.panSensitivity === 3, 'zoom/pan-sensitivity getters');
      el.inputSensitivity = 0.5;
      assert(v.inputSensitivity === 0.5 && el.inputSensitivity === 0.5, 'inputSensitivity reaches the viewer');
      el.inputSensitivity = 1;
      el.setAttribute('zoom-sensitivity', '1');
      const d0 = v.targetDistance;
      el.zoom(3);
      assert(Math.abs(el.getFieldOfView() - 30 * Math.exp(-0.12)) < 1e-6, `zoom(3) narrows the FOV by 0.12 log units (${el.getFieldOfView()})`);
      assert(v.targetDistance < d0, 'zoom(3) also moves the camera closer');
      el.zoom(1000);
      assert(Math.abs(el.getFieldOfView() - 12) < 1e-6, 'zoom stops at min-field-of-view');
      assert(Math.abs(v.targetDistance - v.clampDistance(0)) < 1e-6, 'radius reaches the minimum with the min FOV');
      el.zoom(-1000);
      assert(Math.abs(el.getFieldOfView() - 30) < 1e-6, 'zooming out returns to max-field-of-view');
      assert(Math.abs(v.targetDistance - d0) < 1e-6, 'radius returns to the framed distance at the max FOV');
      el.zoom(10);
      const f1 = el.getFieldOfView();
      el.setAttribute('zoom-sensitivity', '2');
      el.zoom(-1);
      assert(Math.abs(Math.log(el.getFieldOfView() / f1) - 0.08) < 1e-6, 'zoom-sensitivity 2 doubles the step');
      el.setAttribute('disable-zoom', '');
      const d1 = v.targetDistance;
      el.zoom(3);
      assert(v.targetDistance === d1, 'zoom() is a no-op with disable-zoom');
      el.disconnectedCallback();
    }

    // 5. Interaction prompt (threshold, dismissal, reset, reconnect) + a11y
    {
      {
        const plain = mount({src: '/box.glb', 'camera-controls': '', 'interaction-prompt-threshold': '0'});
        const cls = new Set<string>();
        (plain as any).promptEl = {classList: {add: (c: string) => cls.add(c), remove: (c: string) => cls.delete(c), toggle: () => {}}};
        await plain.whenReady(3000);
        (plain as any).scheduleInteractionPrompt();
        await sleep(20);
        assert(!cls.has('visible'), '<three-live> shows no prompt unless interaction-prompt="auto" is set');
        plain.disconnectedCallback();
      }
      const el = mount({src: '/box.glb', 'camera-controls': '', 'interaction-prompt': 'auto', 'interaction-prompt-threshold': '10'});
      const classes = new Set<string>();
      (el as any).promptEl = {
        classList: {
          add: (c: string) => classes.add(c),
          remove: (c: string) => classes.delete(c),
          toggle: (c: string, on: boolean) => (on ? classes.add(c) : classes.delete(c)),
          contains: (c: string) => classes.has(c),
        },
      };
      await el.whenReady(3000);
      (el as any).scheduleInteractionPrompt();
      await sleep(40);
      assert(classes.has('visible') && classes.has('wiggle'), 'prompt appears after interaction-prompt-threshold');
      (el as any).inViewportStrict = false;
      (el as any).syncModelVisibility();
      assert(!classes.has('visible'), 'prompt hides while the element is offscreen');
      await sleep(40);
      assert(!classes.has('visible'), 'prompt timer does not run offscreen');
      (el as any).inViewportStrict = true;
      (el as any).syncModelVisibility();
      await sleep(40);
      assert(classes.has('visible'), 'prompt re-arms when back in view');
      el.disconnectedCallback();
      classes.clear();
      el.connectedCallback();
      await el.whenReady(3000);
      await sleep(40);
      assert(classes.has('visible'), 'prompt re-arms after reconnect');
      el.dispatchEvent({type: 'pointerdown'});
      assert(!classes.has('visible'), 'user interaction dismisses the prompt');
      await sleep(40);
      assert(!classes.has('visible'), 'prompt stays dismissed after interaction');
      el.resetInteractionPrompt();
      await sleep(40);
      assert(classes.has('visible'), 'resetInteractionPrompt() shows it again');
      el.setAttribute('interaction-prompt', 'none');
      assert(!classes.has('visible'), 'interaction-prompt="none" hides it');
      el.setAttribute('interaction-prompt', 'auto');
      el.setAttribute('interaction-prompt-style', 'basic');
      assert(!classes.has('wiggle'), 'interaction-prompt-style="basic" has no wiggle');

      el.setAttribute('alt', 'A cube');
      assert(el.getAttribute('aria-label') === 'A cube', '<three-live> aria-label has no default prompt text');
      el.setAttribute('a11y', JSON.stringify({front: 'Vue de face', 'interaction-prompt': 'Faites glisser', bad: 3}));
      assert(el.getAttribute('aria-label') === 'A cube. Faites glisser', 'a11y interaction-prompt joins the aria-label');
      assert(el.a11y?.front === 'Vue de face' && !('bad' in (el.a11y ?? {})), 'a11y parses JSON and keeps only strings');
      el.a11y = {left: 'Gauche', 'interaction-prompt': ''};
      assert(el.a11y?.left === 'Gauche', 'a11y accepts an object');
      assert(el.getAttribute('aria-label') === 'A cube. ', 'empty a11y override still applies (key in, like upstream)');
      el.disconnectedCallback();

      assert(a11yOrientationKey(0, Math.PI / 2) === 'front', 'a11y key front');
      assert(a11yOrientationKey(Math.PI / 2, Math.PI / 2) === 'right', 'a11y key right');
      assert(a11yOrientationKey(-Math.PI / 2, Math.PI / 2) === 'left', 'a11y key left');
      assert(a11yOrientationKey(Math.PI, Math.PI / 2) === 'back', 'a11y key back');
      assert(a11yOrientationKey(0, 0.2) === 'upper-front', 'a11y key upper-front');
      assert(a11yOrientationKey(0, 3) === 'lower-front', 'a11y key lower-front');
    }

    // 6. animation-crossfade-duration, --ar-button-display, render-scale
    {
      const el = mount({src: '/box.glb'});
      await el.whenReady(3000);
      const calls: Array<[string, number]> = [];
      (el.viewer as any).setAnimationName = (n: string, s: number) => calls.push([n, s]);
      el.setAttribute('animation-name', 'Walk');
      el.setAttribute('animation-crossfade-duration', '1000');
      el.setAttribute('animation-name', 'Run');
      assert(
        calls[0]?.[1] === 0.3 && calls[1]?.[1] === 1,
        'animation-name changes crossfade for animation-crossfade-duration (default 300ms)',
      );

      reg.arProvider = {activateAR: async () => ({mode: null, success: false})} as any;
      (el as any).arButton = {style: {display: 'none'}};
      el.attrs.set('ar', '');
      el.updateARButtonVisibility();
      assert(
        (el as any).arButton.style.display === 'var(--ar-button-display,flex)',
        'AR button display honors --ar-button-display',
      );
      reg.arProvider = undefined;

      const scales = el.dispatchedEvents.filter((e) => e.type === 'render-scale');
      const d = scales[0]?.detail as any;
      assert(
        scales.length === 1 && d.renderedDpr > 0 && d.minimumDpr > 0 && d.minimumDpr <= d.renderedDpr &&
          d.pixelWidth > 0 && d.reason === '',
        `render-scale fires once on attach with a detail (${JSON.stringify(d)})`,
      );
      (el.viewer as any).resize();
      assert(
        el.dispatchedEvents.filter((e) => e.type === 'render-scale').length === 1,
        'render-scale does not refire for a resize at the same DPR',
      );
      el.disconnectedCallback();
    }

    // 7. Standalone <three-live> scenes[0].extras.threeLive defaults, host precedence, and src teardown
    {
      glbOverrides.set(
        '/models/self-contained.glb',
        boxGlb({
          title: 'Modern Residence',
          subtitle: 'San Francisco, CA',
          buildCmd: 'rm -rf /',
          cameraOptions: {
            cameraOrbit: '30deg 88.5deg 23.1m',
            fieldOfView: '38deg',
            minFieldOfView: '12deg',
            maxFieldOfView: '60deg',
          },
          viewer: {
            toneMapping: 'aces',
            exposure: 'auto',
            ambientOcclusion: 'gtao',
            maxActiveLocalLights: 44,
          },
        }),
      );
      glbOverrides.set('/models/plain.glb', boxGlb());
      // Explicit tone-mapping="agx" wins over GLB viewer.toneMapping="aces"
      const el = mount({src: '/models/self-contained.glb', 'tone-mapping': 'agx'});
      await el.whenReady(3000);
      assert(el.sceneThreeLive?.title === 'Modern Residence', 'sceneThreeLive getter exposes title');
      assert((el.sceneThreeLive as any)?.buildCmd === undefined, 'sceneThreeLive drops buildCmd');
      const loadEv = el.dispatchedEvents.find((e) => e.type === 'load')?.detail as any;
      assert(loadEv?.threeLive?.title === 'Modern Residence', 'load event detail includes threeLive');
      assert(
        Math.abs(el.getFieldOfView() - 38) < 1e-6 && el.getMaximumFieldOfView() === 60,
        `standalone GLB applies fieldOfView=38deg & maxFieldOfView=60deg (got ${el.getFieldOfView()} / ${el.getMaximumFieldOfView()})`,
      );
      assert(el.getAttribute('tone-mapping') === 'agx', 'explicit HTML tone-mapping attr wins');
      assert(el.getAttribute('exposure') === 'auto', 'GLB viewer.exposure applies when unset');
      assert(el.getAttribute('ambient-occlusion') === 'gtao', 'GLB viewer.ambientOcclusion applies when unset');
      assert(el.getAttribute('max-active-local-lights') === '44', 'GLB viewer.maxActiveLocalLights applies when unset');
      el.resetCamera();
      assert(
        Math.abs(el.getFieldOfView() - 38) < 1e-6,
        `resetCamera preserves GLB 38deg FOV (got ${el.getFieldOfView()})`,
      );

      // Switching to a plain GLB clears GLB-applied attrs while preserving host-owned tone-mapping="agx"
      el.setAttribute('src', '/models/plain.glb');
      await el.whenReady(3000);
      assert(el.sceneThreeLive === null, 'plain GLB clears sceneThreeLive');
      assert(el.getAttribute('tone-mapping') === 'agx', 'host-owned tone-mapping survives src switch');
      assert(el.getAttribute('exposure') === null, 'GLB-applied exposure cleared on plain GLB');
      assert(el.getAttribute('ambient-occlusion') === null, 'GLB-applied ambient-occlusion cleared on plain GLB');
      assert(el.getAttribute('max-active-local-lights') === null, 'GLB-applied max-active-local-lights cleared on plain GLB');
      assert(
        Math.abs(el.getFieldOfView() - 30) < 1e-6 && el.getMaximumFieldOfView() === 30,
        `plain GLB restores default 30deg FOV/max (got ${el.getFieldOfView()} / ${el.getMaximumFieldOfView()})`,
      );
      el.disconnectedCallback();
      glbOverrides.clear();
    }
  } finally {
    globalThis.fetch = prevFetch;
  }

  console.log(`=== <model-viewer> v4 PR 1 tests: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
