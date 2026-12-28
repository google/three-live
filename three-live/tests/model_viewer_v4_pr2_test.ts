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
 * @fileoverview `<model-viewer>` v4.4.0 parity, PR 2: `orientation` / `scale`
 * model transforms, `skybox-height`, `calc()` / `env(window-scroll-y)` camera
 * values, upstream-style panning (pointer, two-finger, keyboard, tap to
 * recenter) and `interact()` / `interact-stopped`.
 */

import * as THREE from 'three';
import {evaluateCssTerms, normalizeCssValue, usesScroll} from '../src/css-expr';
import {sceneToGLB} from '../src/three-convert';
import {ThreeJsView} from '../src/three-js-view';
import {ThreeLiveElement} from '../src/three-live-element';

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
      querySelector: () => null,
      querySelectorAll: () => [],
      insertBefore: (c: any) => {
        el.children.push(c);
        return c;
      },
      classList: {
        _s: new Set<string>(),
        add(...c: string[]) { c.forEach((x) => this._s.add(x)); },
        remove(...c: string[]) { c.forEach((x) => this._s.delete(x)); },
        toggle(c: string, f?: boolean) { const on = f ?? !this._s.has(c); if (on) this._s.add(c); else this._s.delete(c); return on; },
        contains(c: string) { return this._s.has(c); },
      },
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
  private sr: any = null;

  override get shadowRoot(): any {
    return this.sr;
  }
  override attachShadow(): any {
    this.sr = (globalThis as any).document.createElement('div');
    return this.sr;
  }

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

function boxGlb(w = 1, h = 1, d = 1): ArrayBuffer {
  const scene = new THREE.Scene();
  scene.add(
    new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshStandardMaterial()),
  );
  const glb = sceneToGLB(scene);
  return glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength) as ArrayBuffer;
}

/** Parses the JSON chunk of a GLB. */
function glbJson(buf: ArrayBuffer): any {
  const dv = new DataView(buf);
  const len = dv.getUint32(12, true);
  return JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 20, len)));
}

const near = (a: number, b: number, eps = 1e-3) => Math.abs(a - b) <= eps;

async function run(): Promise<void> {
  console.log('=== Testing <model-viewer> v4.4.0 parity (PR 2) ===');
  installMockDom();
  ThreeLiveElement.registerRenderer('auto', (container, canvas, opts) =>
    new ThreeJsView(container, canvas, opts),
  );
  const prevFetch = globalThis.fetch;
  (globalThis as any).fetch = async (url: string) => {
    const body = /box123/.test(url) ? boxGlb(1, 2, 3) : boxGlb();
    return {ok: true, status: 200, headers: {get: () => null}, arrayBuffer: async () => body};
  };
  (globalThis as any).customElements = {get: () => undefined, define: () => {}};
  ThreeLiveElement.defineModelViewer('model-viewer');

  const mount = async (attrs: Record<string, string>, tag?: string) => {
    const el = new MockThreeLiveHost();
    if (tag) Object.defineProperty(el, 'localName', {value: tag});
    el.attrs.set('capabilities', 'viewer');
    for (const [k, v] of Object.entries(attrs)) el.attrs.set(k, v);
    (el as any).getBoundingClientRect = () => ({x: 0, y: 0, left: 0, top: 0, width: 640, height: 480});
    el.connectedCallback();
    await el.whenReady(3000);
    const c = (el as any).canvas;
    if (c) {
      c.isConnected = true;
      c.dispatchEvent = (e: any) => c.dispatch(e.type, e);
    }
    return el;
  };

  try {
    // 1. calc() / env(window-scroll-y) / units
    {
      const t = evaluateCssTerms('calc(10deg + 2 * 10deg) calc(1m - calc(25cm * 2)) 2m auto');
      assert(near(t[0].n, Math.PI / 6) && t[0].u === 'rad', `calc() with deg and precedence (${t[0].n})`);
      assert(near(t[1].n, 0.5) && t[1].u === 'm', `nested calc() with cm (${t[1].n})`);
      assert(t[2].n === 2 && t[2].u === 'm', 'plain meters pass through');
      assert(Number.isNaN(t[3].n) && t[3].u === 'auto', 'auto stays a word');
      assert(near(evaluateCssTerms('calc((1 + 2) * 3)')[0].n, 9), 'parentheses group');
      assert(near(evaluateCssTerms('-90deg')[0].n, -Math.PI / 2), 'negative angle');
      (globalThis as any).window = {pageYOffset: 500, innerHeight: 500, addEventListener() {}, removeEventListener() {}};
      (globalThis as any).document.documentElement = {clientHeight: 500, scrollHeight: 1500, offsetHeight: 1500};
      (globalThis as any).document.body = {scrollHeight: 1500, offsetHeight: 1500};
      const e = evaluateCssTerms('calc(env(window-scroll-y) * 90deg)')[0];
      assert(near(e.n, Math.PI / 4), `env(window-scroll-y) is the 0..1 scroll fraction (${e.n})`);
      assert(normalizeCssValue('auto calc(90deg / 2) 300mm') === `auto ${Math.PI / 4}rad 0.3m`, `normalizeCssValue (${normalizeCssValue('auto calc(90deg / 2) 300mm')})`);
      assert(normalizeCssValue('45deg 3m') !== '45deg 3m' && normalizeCssValue('0 0 0') === '0 0 0', 'normalize only rewrites when needed');
      assert(usesScroll('calc(env( window-scroll-y ) * 1m)') && !usesScroll('30deg'), 'usesScroll');
    }

    // 2. calc() in camera attributes + scroll listener lifecycle
    {
      const added: string[] = [];
      const removed: string[] = [];
      let onScroll: (() => void) | null = null;
      (globalThis as any).window.addEventListener = (t: string, fn: () => void) => {
        added.push(t);
        if (t === 'scroll') onScroll = fn;
      };
      (globalThis as any).window.removeEventListener = (t: string) => removed.push(t);
      const el = await mount({
        src: '/box.glb',
        'camera-controls': '',
        'camera-orbit': 'calc(env(window-scroll-y) * 180deg) 75deg 3m',
        'field-of-view': 'calc(10deg + 10deg)',
      });
      const v = el.viewer as any;
      v.jumpCameraToGoal();
      assert(near(el.getCameraOrbit().theta, Math.PI / 2, 1e-3), `camera-orbit calc(env()) theta (${el.getCameraOrbit().theta})`);
      assert(near(el.getFieldOfView(), 20, 1e-3), `field-of-view calc() (${el.getFieldOfView()})`);
      assert(added.includes('scroll'), 'scroll listener added for env(window-scroll-y)');
      (globalThis as any).window.pageYOffset = 1000;
      onScroll?.();
      v.jumpCameraToGoal();
      assert(near(el.getCameraOrbit().theta, Math.PI, 1e-3), `scroll re-evaluates camera-orbit (${el.getCameraOrbit().theta})`);
      el.setAttribute('camera-orbit', '0deg 75deg 3m');
      assert(removed.includes('scroll'), 'scroll listener removed when no attribute uses env()');
      el.setAttribute('camera-target', 'calc(1m - 50cm) 0m 0m');
      assert(near(el.getCameraTarget().x, 0.5), `camera-target calc() (${el.getCameraTarget().x})`);
      el.disconnectedCallback();
      (globalThis as any).window.pageYOffset = 500;
    }

    // 3. orientation / scale: bounds, dimensions, no re-frame, export round trip
    {
      const el = await mount({src: '/box123.glb'});
      const v = el.viewer as any;
      const d0 = el.getDimensions();
      assert(near(d0.x, 1) && near(d0.y, 2) && near(d0.z, 3), `untransformed dimensions 1x2x3 (${JSON.stringify(d0)})`);
      const dist0 = v.currDistance;
      el.setAttribute('scale', '1 2 1');
      const d1 = el.getDimensions();
      assert(near(d1.y, 4) && near(d1.x, 1), `scale="1 2 1" doubles the height (${JSON.stringify(d1)})`);
      assert(v.currDistance === dist0, 'changing scale does not re-frame the camera');
      el.setAttribute('scale', '1 1 1');
      el.setAttribute('orientation', '0deg 0deg 90deg');
      const d2 = el.getDimensions();
      assert(near(d2.x, 3) && near(d2.z, 1) && near(d2.y, 2), `yaw 90deg swaps x / z (${JSON.stringify(d2)})`);
      el.setAttribute('orientation', '0 1.5707963 0');
      const d3 = el.getDimensions();
      assert(near(d3.y, 3) && near(d3.z, 2), `unitless orientation is radians (pitch) (${JSON.stringify(d3)})`);
      el.setAttribute('orientation', '0deg 0deg 90deg');
      el.setAttribute('scale', '2 2 2');
      assert(el.orientation === '0deg 0deg 90deg' && el.scale === '2 2 2', 'orientation / scale reflect attributes');
      const blob = await el.exportScene();
      const json = glbJson(await blob.arrayBuffer());
      const rootIdx = json.scenes[json.scene ?? 0].nodes[0];
      const root = json.nodes[rootIdx];
      assert(root?.name === 'model-transform', `exportScene wraps the scene in a transform node (${root?.name})`);
      const q = root.rotation;
      assert(near(q[1], Math.SQRT1_2) && near(q[3], Math.SQRT1_2), `export rotation is a 90deg yaw quaternion (${q})`);
      assert(root.scale.every((x: number) => near(x, 2)), 'export scale');
      el.removeAttribute('orientation');
      el.removeAttribute('scale');
      const d4 = el.getDimensions();
      assert(near(d4.x, 1) && near(d4.z, 3), 'removing orientation / scale restores the model');
      const blob2 = await el.exportScene();
      const json2 = glbJson(await blob2.arrayBuffer());
      assert(json2.nodes[json2.scenes[0].nodes[0]]?.name !== 'model-transform', 'identity transform exports unchanged');
      el.disconnectedCallback();
    }

    // 4. skybox-height: GroundedSkybox only with a skybox image
    {
      const el = await mount({src: '/box.glb', 'skybox-height': '150cm'});
      const v = el.viewer as any;
      assert(v.skyboxHeight === 1.5 && !v.groundedSkybox, 'skybox-height without skybox-image draws nothing');
      v.customSkyboxTexture = new THREE.Texture();
      v.setSkyboxHeight(1.5);
      const sky = v.groundedSkybox;
      assert(Boolean(sky) && v.scene.children.includes(sky), 'grounded skybox mesh added');
      assert(v.scene.background === null, 'grounded skybox replaces the background');
      assert(near(sky.position.y, v.bounds.min[1] + 1.5), `ground sits at the model floor (${sky.position.y})`);
      el.setAttribute('skybox-height', '0');
      assert(!v.groundedSkybox && v.scene.background === v.customSkyboxTexture, 'skybox-height 0 restores the flat skybox');
      el.disconnectedCallback();
    }

    // 5. Panning (mouse, two-finger, keyboard, clamp, disable-pan, reticle)
    {
      const el = await mount({src: '/box.glb', 'camera-controls': ''});
      const v = el.viewer as any;
      const c = (el as any).canvas;
      v.jumpCameraToGoal();
      const t0 = el.getCameraTarget();
      const k = (v.currDistance * v.getFieldOfView() * 0.018) / 480;
      const changes: any[] = [];
      v.opts.onCameraChange = (cam: any) => changes.push(cam);
      c.dispatch('pointerdown', {pointerId: 1, pointerType: 'mouse', button: 2, clientX: 300, clientY: 200});
      assert((el as any).panTargetEl.style.opacity === '1', 'pan reticle shows while panning');
      c.dispatch('pointermove', {pointerId: 1, pointerType: 'mouse', clientX: 310, clientY: 200});
      const t1 = el.getCameraTarget();
      const th = v.currTheta;
      assert(
        near(t1.x - t0.x, -Math.cos(th) * 10 * k, 1e-6) && near(t1.z - t0.z, Math.sin(th) * 10 * k, 1e-6),
        `right-drag pans the target like <model-viewer> (${t1.x - t0.x} vs ${-Math.cos(th) * 10 * k})`,
      );
      c.dispatch('pointerup', {pointerId: 1, pointerType: 'mouse', clientX: 310, clientY: 200});
      assert((el as any).panTargetEl.style.opacity === '0', 'pan reticle hides after panning');
      let prevented = false;
      c.dispatch('contextmenu', {preventDefault: () => (prevented = true)});
      assert(prevented, 'contextmenu is suppressed while pan is enabled');

      // Two-finger pan: both fingers move 20px right -> 20px total.
      el.removeAttribute('camera-target');
      el.setAttribute('camera-target', '0m 0m 0m');
      const t2 = el.getCameraTarget();
      c.dispatch('pointerdown', {pointerId: 11, pointerType: 'touch', clientX: 200, clientY: 200});
      c.dispatch('pointerdown', {pointerId: 12, pointerType: 'touch', clientX: 400, clientY: 200});
      c.dispatch('pointermove', {pointerId: 11, pointerType: 'touch', clientX: 220, clientY: 200});
      c.dispatch('pointermove', {pointerId: 12, pointerType: 'touch', clientX: 420, clientY: 200});
      const t3 = el.getCameraTarget();
      const th2 = v.currTheta;
      const k2 = (v.currDistance * v.getFieldOfView() * 0.018) / 480;
      // The pinch moves the field of view between the two finger events, so allow 20%.
      const want = -Math.cos(th2) * 20 * k2;
      assert(Math.abs((t3.x - t2.x) / want - 1) < 0.2, `two-finger drag pans by the average motion (${t3.x - t2.x} vs ${want})`);
      c.dispatch('pointerup', {pointerId: 11, pointerType: 'touch', clientX: 220, clientY: 200});
      c.dispatch('pointerup', {pointerId: 12, pointerType: 'touch', clientX: 420, clientY: 200});

      // Clamp to the bounding sphere.
      el.setAttribute('pan-sensitivity', '1000');
      el.removeAttribute('camera-target');
      el.setAttribute('camera-target', '0m 0m 0m');
      c.dispatch('pointerdown', {pointerId: 2, pointerType: 'mouse', button: 0, shiftKey: true, clientX: 300, clientY: 200});
      c.dispatch('pointermove', {pointerId: 2, pointerType: 'mouse', clientX: 600, clientY: 400});
      const tc = el.getCameraTarget();
      const ctr = v.bounds.center;
      const off = Math.hypot(tc.x - ctr[0], tc.y - ctr[1], tc.z - ctr[2]);
      assert(off <= v.bounds.radius + 1e-6 && off > v.bounds.radius * 0.99, `pan clamps to the bounding sphere (${off} / ${v.bounds.radius})`);
      c.dispatch('pointerup', {pointerId: 2, pointerType: 'mouse', altKey: true, clientX: 600, clientY: 400});
      el.setAttribute('pan-sensitivity', '1');

      // disable-pan: right-drag orbits instead.
      el.setAttribute('disable-pan', '');
      el.removeAttribute('camera-target');
      el.setAttribute('camera-target', '0m 0m 0m');
      const theta0 = v.targetTheta;
      c.dispatch('pointerdown', {pointerId: 3, pointerType: 'mouse', button: 2, clientX: 300, clientY: 200});
      c.dispatch('pointermove', {pointerId: 3, pointerType: 'mouse', clientX: 340, clientY: 200});
      c.dispatch('pointerup', {pointerId: 3, pointerType: 'mouse', clientX: 340, clientY: 200});
      const td = el.getCameraTarget();
      assert(td.x === 0 && td.y === 0 && td.z === 0 && v.targetTheta !== theta0, `disable-pan: right-drag orbits, target fixed (${JSON.stringify(td)} ${v.targetTheta} ${theta0})`);
      prevented = false;
      c.dispatch('contextmenu', {preventDefault: () => (prevented = true)});
      assert(!prevented, 'contextmenu allowed with disable-pan');
      el.disconnectedCallback();

      // Keyboard: shift+arrows pan on both <model-viewer> and <three-live>; alt+arrows fine-orbit.
      const mv = await mount({src: '/box.glb', 'camera-controls': '', 'camera-target': '0m 0m 0m'}, 'model-viewer');
      (mv as any).handleKeyDown({key: 'ArrowRight', shiftKey: true, target: mv, preventDefault() {}});
      assert(mv.getCameraTarget().x !== 0, 'model-viewer: shift+ArrowRight pans');
      const tl = await mount({src: '/box.glb', 'camera-controls': '', 'camera-target': '0m 0m 0m'});
      const th0 = (tl.viewer as any).targetTheta;
      (tl as any).handleKeyDown({key: 'ArrowRight', shiftKey: true, target: tl, preventDefault() {}});
      assert(tl.getCameraTarget().x !== 0 && (tl.viewer as any).targetTheta === th0, 'three-live: shift+ArrowRight pans');
      (tl as any).handleKeyDown({key: 'ArrowRight', altKey: true, target: tl, preventDefault() {}});
      assert((tl.viewer as any).targetTheta !== th0, 'three-live: alt+ArrowRight fine-orbits');
      tl.disconnectedCallback();

      // Tap to recenter (model-viewer only): hit -> target eases to the hit point.
      const mvv = mv.viewer as any;
      mv.removeAttribute('camera-target');
      mv.setAttribute('camera-target', '0m 0m 0m');
      mvv.jumpCameraToGoal();
      const mc = (mv as any).canvas;
      mc.dispatch('pointerdown', {pointerId: 4, pointerType: 'mouse', button: 0, clientX: 330, clientY: 250});
      mc.dispatch('pointerup', {pointerId: 4, pointerType: 'mouse', clientX: 330, clientY: 250});
      const goal = mvv.targetGoal;
      assert(Array.isArray(goal), 'tap on the model sets a recenter goal');
      for (let i = 0; i < 200; i++) mvv.update(1 / 60);
      const tg = mv.getCameraTarget();
      assert(goal && near(tg.x, goal[0], 1e-3) && near(tg.y, goal[1], 1e-3), 'target eases to the tapped surface point');
      // Miss -> camera-target resets and zooms out.
      const r0 = mvv.targetDistance;
      mc.dispatch('pointerdown', {pointerId: 5, pointerType: 'mouse', button: 0, clientX: 2, clientY: 2});
      mc.dispatch('pointerup', {pointerId: 5, pointerType: 'mouse', clientX: 2, clientY: 2});
      const tm = mv.getCameraTarget();
      assert(tm.x === 0 && tm.y === 0 && tm.z === 0 && mvv.targetDistance >= r0, 'tap on empty space resets camera-target and zooms out');
      mv.setAttribute('disable-tap', '');
      mc.dispatch('pointerdown', {pointerId: 6, pointerType: 'mouse', button: 0, clientX: 330, clientY: 250});
      mc.dispatch('pointerup', {pointerId: 6, pointerType: 'mouse', clientX: 330, clientY: 250});
      assert(!mvv.targetGoal, 'disable-tap turns tap-to-recenter off');
      mv.disconnectedCallback();
    }

    // 6. interact(): synthetic touches, interact-stopped, cancellation, 0x0
    {
      (globalThis as any).PointerEvent = class {
        type: string;
        constructor(type: string, init: Record<string, unknown>) {
          this.type = type;
          Object.assign(this, init);
        }
      };
      (globalThis as any).requestAnimationFrame = (cb: () => void) => setTimeout(cb, 4);
      const finger = (x0: number, x1: number) => ({
        x: {initialValue: x0, keyframes: [{frames: 1, value: x1}]},
        y: {initialValue: 0.5, keyframes: [{frames: 1, value: 0.5}]},
      });
      const el = await mount({src: '/box.glb', 'camera-controls': ''}, 'model-viewer');
      const v = el.viewer as any;
      const c = (el as any).canvas;
      const seen: any[] = [];
      const orig = c.dispatchEvent;
      c.dispatchEvent = (e: any) => {
        seen.push(e);
        return orig(e);
      };
      const camSources: string[] = [];
      v.opts.onCameraChange = (cam: any) => camSources.push(cam.source);
      const theta0 = v.targetTheta;
      const stopped = new Promise<any>((res) => el.addEventListener('interact-stopped', (e: any) => res(e.detail), {once: true}));
      el.interact(40, finger(0.5, 0.7));
      const fe = (el as any).fingerEls[0];
      assert(fe.style.opacity === '1', 'finger overlay shows while interacting');
      const detail = await stopped;
      assert(detail?.source === 'automatic', `interact-stopped {source: 'automatic'} on completion (${JSON.stringify(detail)})`);
      assert(seen[0]?.type === 'pointerdown' && seen[0].pointerId === -5678 && seen[0].altKey === true && seen[0].pointerType === 'touch', 'synthetic touch pointerdown with altKey');
      assert(seen[seen.length - 1]?.type === 'pointerup', 'interaction ends with pointerup');
      assert(near(seen[0].clientX, 320) && near(seen[seen.length - 1].clientX, 448), `finger path in element pixels (${seen[seen.length - 1].clientX})`);
      assert(v.targetTheta !== theta0, 'interact() orbits the camera');
      assert(fe.style.opacity === '0', 'finger overlay hides afterwards');

      // Two fingers spreading apart zoom in.
      const d0 = v.targetDistance;
      const two = new Promise<any>((res) => el.addEventListener('interact-stopped', (e: any) => res(e.detail), {once: true}));
      el.interact(40, finger(0.45, 0.3), finger(0.55, 0.7));
      await two;
      assert(v.targetDistance < d0, `two-finger interact() pinches (${v.targetDistance} < ${d0})`);

      // Cancellation by a camera attribute change.
      const cancel = new Promise<any>((res) => el.addEventListener('interact-stopped', (e: any) => res(e.detail), {once: true}));
      el.interact(5000, finger(0.5, 0.9));
      el.setAttribute('camera-orbit', '0deg 75deg 3m');
      const cd = await cancel;
      assert(cd?.source === 'none', `camera-orbit change cancels interact() with source 'none' (${JSON.stringify(cd)})`);
      assert(seen[seen.length - 1]?.type === 'pointercancel', 'cancelled interaction sends pointercancel');

      // Cancellation by user input.
      const user = new Promise<any>((res) => el.addEventListener('interact-stopped', (e: any) => res(e.detail), {once: true}));
      el.interact(5000, finger(0.5, 0.9));
      const warns: string[] = [];
      const prevWarn = console.warn;
      console.warn = (m: string) => warns.push(String(m));
      el.interact(100, finger(0.5, 0.6));
      console.warn = prevWarn;
      assert(warns.some((w) => /existing interaction/.test(w)), 'a second interact() while running warns');
      for (const l of el.listeners.get('pointerdown') ?? []) l.fn({type: 'pointerdown'});
      const ud = await user;
      assert(ud?.source === 'user-interaction', `user input cancels interact() (${JSON.stringify(ud)})`);

      // Disconnect.
      const disc = new Promise<any>((res) => el.addEventListener('interact-stopped', (e: any) => res(e.detail), {once: true}));
      el.interact(5000, finger(0.5, 0.9));
      c.isConnected = false;
      await disc;
      assert(true, 'disconnecting the canvas stops interact()');
      c.isConnected = true;

      // 0x0 element: no NaNs.
      (el as any).getBoundingClientRect = () => ({x: 0, y: 0, width: 0, height: 0});
      const zero = new Promise<any>((res) => el.addEventListener('interact-stopped', (e: any) => res(e.detail), {once: true}));
      el.interact(20, finger(0.2, 0.8), finger(0.8, 0.2));
      await zero;
      const o = el.getCameraOrbit();
      assert(Number.isFinite(o.theta) && Number.isFinite(o.phi) && Number.isFinite(o.radius), 'zero-size interact() keeps the orbit finite');
      el.disconnectedCallback();
    }

    // 7. camera-change source 'automatic' for interact() touches
    {
      const el = await mount({src: '/box.glb', 'camera-controls': ''});
      const v = el.viewer as any;
      const c = (el as any).canvas;
      const sources: string[] = [];
      v.opts.onCameraChange = (cam: any) => sources.push(cam.source);
      c.dispatch('pointerdown', {pointerId: -5678, pointerType: 'touch', altKey: true, clientX: 100, clientY: 100});
      c.dispatch('pointermove', {pointerId: -5678, pointerType: 'touch', altKey: true, clientX: 140, clientY: 100});
      for (let i = 0; i < 5; i++) v.update(1 / 60);
      v.emitCameraChangeIfMoved();
      assert(sources.includes('automatic'), `camera-change source is 'automatic' for interact() touches (${sources})`);
      c.dispatch('pointerup', {pointerId: -5678, pointerType: 'touch', altKey: true, clientX: 140, clientY: 100});
      c.dispatch('pointerdown', {pointerId: 1, pointerType: 'mouse', button: 0, clientX: 100, clientY: 100});
      assert(v.inputSource === 'user-interaction', 'real pointers are user input');
      c.dispatch('pointermove', {pointerId: 1, pointerType: 'mouse', clientX: 160, clientY: 100});
      for (let i = 0; i < 5; i++) v.update(1 / 60);
      v.emitCameraChangeIfMoved();
      assert(sources[sources.length - 1] === 'user-interaction', 'mouse drags report user-interaction');
      c.dispatch('pointerup', {pointerId: 1, pointerType: 'mouse', clientX: 160, clientY: 100});
      el.disconnectedCallback();
    }

    // 8. P0-1 / P1-4: css-expr edge cases, ReDoS/depth caps, finite checks, camera-target auto
    {
      assert(
        near(evaluateCssTerms('calc(10deg-5deg)')[0].n, (5 * Math.PI) / 180),
        'no-space calc(10deg-5deg) subtracts',
      );
      assert(
        near(evaluateCssTerms('calc(10deg -5deg)')[0].n, (5 * Math.PI) / 180),
        'mixed-space calc(10deg -5deg) subtracts',
      );
      assert(
        near(evaluateCssTerms('calc(+10deg)')[0].n, (10 * Math.PI) / 180),
        'unary plus calc(+10deg)',
      );
      assert(
        near(evaluateCssTerms('calc(1e-3m + 2e-3m)')[0].n, 0.003),
        'scientific notation 1e-3m stays a single token',
      );
      assert(
        near(evaluateCssTerms('calc(0.25turn + 90deg)')[0].n, Math.PI),
        'turn unit canonicalizes to rad',
      );
      assert(
        Number.isNaN(evaluateCssTerms('calc(10deg + 1m)')[0].n),
        'mixed angle + length units rejected',
      );
      assert(
        Number.isNaN(evaluateCssTerms('calc(100% + 1m)')[0].n),
        'mixed % + length units rejected',
      );
      assert(
        Number.isNaN(evaluateCssTerms('calc(2m * 3m)')[0].n),
        'multiplying two dimensioned values rejected',
      );
      assert(
        Number.isNaN(evaluateCssTerms('calc(10 / 2m)')[0].n),
        'dividing bare number by dimensioned value rejected',
      );
      const ratio = evaluateCssTerms('calc(90deg / 45deg)')[0];
      assert(
        near(ratio.n, 2) && ratio.u === '',
        `dividing matching units yields dimensionless (${JSON.stringify(ratio)})`,
      );
      const deep = evaluateCssTerms('calc('.repeat(100) + '1' + ')'.repeat(100));
      assert(
        Number.isNaN(deep[0]?.n),
        'deeply nested calc() capped cleanly without stack overflow',
      );
      const huge = evaluateCssTerms('1 + '.repeat(300) + '1');
      assert(Number.isNaN(huge[0]?.n), 'excessive token count capped cleanly');
      const tStart = performance.now();
      const ws = evaluateCssTerms(' '.repeat(50000) + '!');
      assert(
        ws.length === 1 && performance.now() - tStart < 200,
        'long whitespace input is linear time (no ReDoS)',
      );

      // Finite checks + uppercase FOV + camera-target auto / per-axis auto
      const shiftedScene = new THREE.Scene();
      const shiftedMesh = new THREE.Mesh(
        new THREE.BoxGeometry(1, 1, 1),
        new THREE.MeshStandardMaterial(),
      );
      shiftedMesh.position.set(0, 2, 3);
      shiftedScene.add(shiftedMesh);
      const shiftedGlb = sceneToGLB(shiftedScene);
      const shiftedBuf = shiftedGlb.buffer.slice(
        shiftedGlb.byteOffset,
        shiftedGlb.byteOffset + shiftedGlb.byteLength,
      ) as ArrayBuffer;
      const el = await mount({
        src: '/box.glb',
        'camera-controls': '',
        'field-of-view': '20deg',
      });
      el.setAttribute('field-of-view', 'calc(10deg / 0)');
      assert(
        Number.isFinite(el.getFieldOfView()) && near(el.getFieldOfView(), 30),
        `div-by-zero FOV falls back cleanly (${el.getFieldOfView()})`,
      );
      el.setAttribute('max-field-of-view', '60deg');
      el.setAttribute('field-of-view', ' 0.5RAD ');
      assert(
        near(el.getFieldOfView(), (0.5 * 180) / Math.PI, 1e-3),
        `uppercase RAD with whitespace parses (${el.getFieldOfView()})`,
      );
      await el.loadModel(shiftedBuf);
      el.setAttribute('camera-target', '1m 1m 1m');
      el.setAttribute('camera-target', 'auto auto auto');
      const ctAuto = el.getCameraTarget();
      assert(
        near(ctAuto.x, 0) && near(ctAuto.y, 2) && near(ctAuto.z, 3),
        `camera-target="auto auto auto" resets to bounds center (${JSON.stringify(ctAuto)})`,
      );
      el.setAttribute('camera-target', 'calc(1m) auto auto');
      const ctMixed = el.getCameraTarget();
      assert(
        near(ctMixed.x, 1) && near(ctMixed.y, 2) && near(ctMixed.z, 3),
        `per-axis auto resolves against bounds center (${JSON.stringify(ctMixed)})`,
      );
      // PR #275 + PR #276 composition: calc() combined with auto phi / auto radius.
      el.setAttribute('camera-orbit', 'calc(10deg + 5deg) auto auto');
      (el.viewer as any).jumpCameraToGoal();
      const orbitCalcAuto = el.getCameraOrbit();
      assert(
        near(orbitCalcAuto.theta, (15 * Math.PI) / 180, 1e-3) &&
          near(orbitCalcAuto.phi, (75 * Math.PI) / 180, 1e-3),
        `camera-orbit="calc(10deg + 5deg) auto auto" resolves calc theta and auto phi (${JSON.stringify(orbitCalcAuto)})`,
      );
      el.disconnectedCallback();
    }

    // 9. Item 0 + P1-1 + P1-2: skybox-image -> env fallback, pre-load bounds sync, disposal
    {
      const el = await mount({src: '/box.glb', 'skybox-height': '1m'});
      const v = el.viewer as any;
      let loadCalls = 0;
      const fakeTex1 = new THREE.DataTexture(new Uint8Array(16), 2, 2);
      const fakeTex2 = new THREE.DataTexture(new Uint8Array(16), 2, 2);
      v.loadEquirectTexture = async (src: string) => {
        loadCalls++;
        return src === 'sky2.hdr' ? fakeTex2 : fakeTex1;
      };
      // Set skybox-image while environment-image is unset -> shares texture for env without double-fetch.
      const defaultEnv = v.defaultEnvTarget?.texture ?? null;
      let tex1Disposed = false;
      const origTex1Dispose = fakeTex1.dispose.bind(fakeTex1);
      fakeTex1.dispose = () => {
        tex1Disposed = true;
        origTex1Dispose();
      };
      await v.setSkyboxImage('sky1.hdr');
      assert(
        loadCalls === 1 &&
          v.skyboxTexture === fakeTex1 &&
          v.environmentTexture !== null &&
          v.environmentTexture !== defaultEnv &&
          v.hasCustomEnv &&
          !tex1Disposed,
        'skybox-image falls back to environment lighting with a single texture load (without disposing skybox texture)',
      );
      // Load a larger model AFTER skybox-image -> groundedSkybox syncs to new bounds.
      await el.loadModel(boxGlb(2, 6, 2));
      assert(
        v.groundedSkybox && near(v.groundedSkybox.position.y, v.bounds.min[1] + 1),
        `groundedSkybox syncs to bounds after loadGLBData (${v.groundedSkybox?.position?.y} vs ${v.bounds.min[1] + 1})`,
      );
      // Explicit environment-image="neutral" overrides skybox fallback and stays neutral across skybox changes.
      await v.setEnvironmentImage('neutral');
      assert(
        v.environmentSource === 'neutral' && !v.hasCustomEnv && v.environmentTexture === defaultEnv,
        'explicit environment-image="neutral" overrides skybox fallback',
      );
      await v.setSkyboxImage('sky2.hdr');
      assert(
        loadCalls === 2 && v.skyboxTexture === fakeTex2 && !v.hasCustomEnv && v.environmentTexture === defaultEnv,
        'skybox change never overrides explicit environment-image="neutral"',
      );
      // Clearing environment-image while skybox is loaded falls back to loaded skybox without re-fetching.
      await v.setEnvironmentImage(null);
      assert(
        loadCalls === 2 &&
          v.environmentTexture !== null &&
          v.environmentTexture !== defaultEnv &&
          v.hasCustomEnv,
        'clearing environment-image falls back to already-loaded skybox without re-fetching',
      );
      // Clearing skybox-image while environment-image is unset restores default env.
      await v.setSkyboxImage(null);
      assert(
        !v.skyboxTexture && !v.hasCustomEnv && v.environmentTexture === defaultEnv,
        'clearing skybox-image reverts to default environment',
      );
      // P1-1: dispose() removes and disposes groundedSkybox.
      await v.setSkyboxImage('sky1.hdr');
      const gSky = v.groundedSkybox;
      let geoDisposed = false;
      let matDisposed = false;
      const origGeoDispose = gSky.geometry.dispose.bind(gSky.geometry);
      const origMatDispose = gSky.material.dispose.bind(gSky.material);
      gSky.geometry.dispose = () => {
        geoDisposed = true;
        origGeoDispose();
      };
      gSky.material.dispose = () => {
        matDisposed = true;
        origMatDispose();
      };
      el.disconnectedCallback();
      assert(
        !v.groundedSkybox && !v.scene.children.includes(gSky) && geoDisposed && matDisposed,
        'dispose() removes and disposes groundedSkybox geometry and material',
      );
    }

    // 10. P1-3, P1-6, P1-7, P2-3, P2-4, P2-5: recenter, jumpCameraToGoal, pointers, renderSphere, USDZ, scroll rAF
    {
      const mv = await mount({src: '/box.glb', 'camera-controls': ''}, 'model-viewer');
      const v = mv.viewer as any;
      const c = (mv as any).canvas;
      v.jumpCameraToGoal();

      // P1-3: jumpCameraToGoal snaps targetGoal into customTarget.
      v.targetGoal = [0.25, 0.5, -0.25];
      v.jumpCameraToGoal();
      assert(
        v.targetGoal === null && near(mv.getCameraTarget().x, 0.25) && near(mv.getCameraTarget().y, 0.5),
        'jumpCameraToGoal() snaps targetGoal into customTarget',
      );

      // P1-3: repeated empty-space taps reset to initialDistance (no e^n explosion) and respect disableZoom & followTarget.
      const initDist = v.initialDistance;
      v.targetDistance = initDist * 0.5;
      v.setFieldOfView(15);
      c.dispatch('pointerdown', {pointerId: 21, pointerType: 'mouse', button: 0, clientX: 2, clientY: 2});
      c.dispatch('pointerup', {pointerId: 21, pointerType: 'mouse', clientX: 2, clientY: 2});
      assert(
        near(v.targetDistance, initDist, 1e-4) && near(v.getFieldOfView(), v.maxFovDeg, 1e-4),
        `recenter miss resets to initialDistance & maxFovDeg (${v.targetDistance} vs ${initDist})`,
      );
      c.dispatch('pointerdown', {pointerId: 22, pointerType: 'mouse', button: 0, clientX: 2, clientY: 2});
      c.dispatch('pointerup', {pointerId: 22, pointerType: 'mouse', clientX: 2, clientY: 2});
      assert(
        near(v.targetDistance, initDist, 1e-4),
        `second recenter miss stays at initialDistance without zooming out by e (${v.targetDistance})`,
      );
      v.setDisableZoom(true);
      v.targetDistance = initDist * 0.5;
      c.dispatch('pointerdown', {pointerId: 23, pointerType: 'mouse', button: 0, clientX: 2, clientY: 2});
      c.dispatch('pointerup', {pointerId: 23, pointerType: 'mouse', clientX: 2, clientY: 2});
      assert(
        near(v.targetDistance, initDist * 0.5, 1e-4),
        'recenter miss respects disable-zoom',
      );
      v.setDisableZoom(false);
      v.followTarget = [1, 2, 3];
      v.targetDistance = initDist * 0.5;
      c.dispatch('pointerdown', {pointerId: 24, pointerType: 'mouse', button: 0, clientX: 2, clientY: 2});
      c.dispatch('pointerup', {pointerId: 24, pointerType: 'mouse', clientX: 2, clientY: 2});
      assert(
        near(v.targetDistance, initDist * 0.5, 1e-4),
        'recenter is a no-op while followTarget is active',
      );
      v.followTarget = null;

      // P2-5: resetRadius adjusts currDistance and targetDistance smoothly without snapping.
      v.currDistance = 4;
      v.targetDistance = 3;
      v.customTarget = [0, 0, 0];
      v.resetRadius();
      assert(
        Math.abs(v.currDistance - v.targetDistance) > 0.5,
        `resetRadius() preserves easing gap instead of snapping (${v.currDistance} vs ${v.targetDistance})`,
      );

      // P1-6: untracked 3rd finger move ignored; mouse buttons===0 ends stuck drag; contextmenu with disablePan cancels pointers.
      c.dispatch('pointerdown', {pointerId: 31, pointerType: 'touch', clientX: 100, clientY: 100});
      c.dispatch('pointerdown', {pointerId: 32, pointerType: 'touch', clientX: 200, clientY: 100});
      c.dispatch('pointerdown', {pointerId: 33, pointerType: 'touch', clientX: 300, clientY: 100});
      c.dispatch('pointermove', {pointerId: 33, pointerType: 'touch', clientX: 350, clientY: 100});
      assert(
        v.activePointers.size === 2 && !v.activePointers.has(33),
        'untracked 3rd finger move is ignored and never injected into activePointers',
      );
      // Sequential 2-finger lift within 300ms does NOT fire tap-to-recenter or onMeshClick.
      let meshClicks = 0;
      v.opts.onMeshClick = () => meshClicks++;
      v.targetGoal = null;
      c.dispatch('pointerup', {pointerId: 31, pointerType: 'touch', clientX: 100, clientY: 100});
      c.dispatch('pointerup', {pointerId: 32, pointerType: 'touch', clientX: 200, clientY: 100});
      assert(
        v.targetGoal === null && meshClicks === 0,
        'lifting 2 fingers sequentially never triggers tap-to-recenter or onMeshClick',
      );

      // disable-pan mid-pan hides reticle; contextmenu cancels active pointers; buttons===0 ends drag.
      c.dispatch('pointerdown', {pointerId: 40, pointerType: 'mouse', button: 2, clientX: 300, clientY: 200});
      assert((mv as any).panTargetEl.style.opacity === '1', 'reticle visible during right-drag');
      mv.setAttribute('disable-pan', '');
      assert((mv as any).panTargetEl.style.opacity === '0', 'disable-pan mid-pan hides reticle');
      c.dispatch('contextmenu', {preventDefault() {}});
      assert(
        v.activePointers.size === 0 && !v.dragging,
        'contextmenu with disable-pan cancels active pointers',
      );
      mv.removeAttribute('disable-pan');
      c.dispatch('pointerdown', {pointerId: 41, pointerType: 'mouse', button: 0, clientX: 300, clientY: 200});
      c.dispatch('pointermove', {pointerId: 41, pointerType: 'mouse', buttons: 0, clientX: 320, clientY: 200});
      assert(
        !v.dragging && v.activePointers.size === 0,
        'mouse pointermove with buttons===0 ends drag cleanly',
      );

      // movePan updates lastInteractTime (pauses auto-rotate).
      v.lastInteractTime = 0;
      v.pan(10, 0);
      assert(v.lastInteractTime > 0, 'movePan updates lastInteractTime to pause auto-rotate');

      // P2-3: Shift + 'toString' keydown does not trigger prototype lookup or throw.
      let keyThrew = false;
      try {
        (mv as any).handleKeyDown({key: 'toString', shiftKey: true, target: mv, preventDefault() {}});
      } catch {
        keyThrew = true;
      }
      assert(!keyThrew, 'Shift+toString keydown is safe (switch, no prototype lookup)');

      // P1-7: scale updates renderSphere radius, and macOS Quick Look USDZ receives transformed model.
      const rSphereBefore = v.renderSphere.radius;
      mv.setAttribute('scale', '3 3 3');
      assert(
        near(v.renderSphere.radius, rSphereBefore * 3, 1e-3),
        `updateFraming() updates renderSphere for scale (${v.renderSphere.radius} vs ${rSphereBefore * 3})`,
      );
      let capturedUsdzModel: any = null;
      const origCreateObjUrl = (globalThis as any).URL?.createObjectURL;
      const origRevokeObjUrl = (globalThis as any).URL?.revokeObjectURL;
      (globalThis as any).URL = (globalThis as any).URL || {};
      (globalThis as any).URL.createObjectURL = () => 'blob:mock';
      (globalThis as any).URL.revokeObjectURL = () => {};
      (globalThis as any).document.body.appendChild = () => {};
      (globalThis as any).document.body.removeChild = () => {};
      ThreeLiveElement.registerAR({
        activateAR: async () => ({success: false, mode: 'none' as any}),
        createUSDZBlob: (m: any) => {
          capturedUsdzModel = m;
          return new Blob([new Uint8Array([1, 2, 3])], {type: 'model/vnd.usdz+zip'});
        },
      });
      (mv as any).isDesktopMac = () => true;
      mv.setAttribute('capabilities', 'all');
      await mv.activateAR();
      const usdzRoot =
        capturedUsdzModel?.gltf?.nodes?.[capturedUsdzModel?.gltf?.scenes?.[0]?.nodes?.[0]];
      assert(
        usdzRoot?.name === 'model-transform' && usdzRoot?.scale?.every((x: number) => near(x, 3)),
        `macOS Quick Look USDZ fallback applies withModelTransform (${usdzRoot?.name})`,
      );
      if (origCreateObjUrl) (globalThis as any).URL.createObjectURL = origCreateObjUrl;
      if (origRevokeObjUrl) (globalThis as any).URL.revokeObjectURL = origRevokeObjUrl;
      mv.disconnectedCallback();
    }

    // 11. P1-5 & P2-4: interact() duration=0, overlap after cancel, disconnect cleanup, rect.left/top, scroll rAF coalesce
    {
      let nextRaf = 1;
      const rafCallbacks = new Map<number, () => void>();
      const cancelledRafs: number[] = [];
      (globalThis as any).requestAnimationFrame = (cb: () => void) => {
        const id = nextRaf++;
        rafCallbacks.set(id, cb);
        return id;
      };
      (globalThis as any).cancelAnimationFrame = (id: number) => {
        cancelledRafs.push(id);
        rafCallbacks.delete(id);
      };
      let docVisAdded = 0;
      let docVisRemoved = 0;
      const prevDocAdd = (globalThis as any).document.addEventListener;
      const prevDocRemove = (globalThis as any).document.removeEventListener;
      (globalThis as any).document.addEventListener = (t: string) => {
        if (t === 'visibilitychange') docVisAdded++;
      };
      (globalThis as any).document.removeEventListener = (t: string) => {
        if (t === 'visibilitychange') docVisRemoved++;
      };
      const finger = (x0: number, x1: number) => ({
        x: {initialValue: x0, keyframes: [{frames: 1, value: x1}]},
        y: {initialValue: 0.5, keyframes: [{frames: 1, value: 0.5}]},
      });
      const el = await mount({src: '/box.glb', 'camera-controls': ''}, 'model-viewer');
      const c = (el as any).canvas;
      const seen: any[] = [];
      const origDispatch = c.dispatchEvent;
      c.dispatchEvent = (e: any) => {
        seen.push(e);
        return origDispatch(e);
      };
      // Missing rect.x/y: falls back to rect.left/top.
      (el as any).getBoundingClientRect = () => ({left: 50, top: 25, width: 200, height: 100});
      const events: any[] = [];
      el.addEventListener('interact-stopped', (e: any) => events.push(e.detail));

      // duration = 0 completes on first rAF tick.
      el.interact(0, finger(0.5, 1.0));
      assert(
        near(seen[0].clientX, 150) && near(seen[0].clientY, 75),
        `interact() uses rect.left/top when rect.x/y absent (${seen[0].clientX}, ${seen[0].clientY})`,
      );
      for (const [id, cb] of [...rafCallbacks]) {
        rafCallbacks.delete(id);
        cb();
      }
      assert(
        events.length === 1 && events[0]?.source === 'automatic' && seen[seen.length - 1]?.type === 'pointerup',
        'interact(0, ...) completes cleanly in 1 frame',
      );

      // Overlap race: cancel via attribute change, then immediately call interact() before rAF fires.
      events.length = 0;
      el.interact(5000, finger(0.2, 0.8));
      const firstInteractRaf = (el as any).interactRafId;
      el.setAttribute('camera-orbit', '10deg 75deg 3m');
      el.interact(5000, finger(0.3, 0.7));
      const secondInteractRaf = (el as any).interactRafId;
      assert(
        firstInteractRaf !== null &&
          cancelledRafs.includes(firstInteractRaf) &&
          secondInteractRaf !== null &&
          secondInteractRaf !== firstInteractRaf &&
          events.length === 1 &&
          events[0]?.source === 'none',
        `overlap interact() synchronously cleans up cancelled rAF before starting new one (first=${firstInteractRaf}, second=${secondInteractRaf}, events=${events.length})`,
      );

      // disconnectedCallback() synchronously cancels interact rAF and removes visibilitychange listener.
      const visAddedBeforeDisc = docVisAdded;
      el.disconnectedCallback();
      assert(
        (el as any).interactRafId === null &&
          cancelledRafs.includes(secondInteractRaf) &&
          docVisRemoved === visAddedBeforeDisc,
        `disconnectedCallback() synchronously cancels interact rAF and removes visibilitychange listener (raf=${(el as any).interactRafId}, added=${visAddedBeforeDisc}, removed=${docVisRemoved})`,
      );

      // P2-4: scroll events coalesce into a single rAF and cancel on disconnect.
      let onScroll: (() => void) | null = null;
      (globalThis as any).window.addEventListener = (t: string, fn: () => void) => {
        if (t === 'scroll') onScroll = fn;
      };
      (globalThis as any).window.removeEventListener = () => {};
      const el2 = await mount({
        src: '/box.glb',
        'camera-orbit': 'calc(env(window-scroll-y) * 90deg) 75deg 3m',
      });
      rafCallbacks.clear();
      onScroll?.();
      onScroll?.();
      onScroll?.();
      assert(rafCallbacks.size === 1, `multiple scroll events coalesce to 1 rAF (${rafCallbacks.size})`);
      el2.disconnectedCallback();
      assert(rafCallbacks.size === 0, 'disconnectedCallback() cancels pending scroll rAF');

      (globalThis as any).document.addEventListener = prevDocAdd;
      (globalThis as any).document.removeEventListener = prevDocRemove;
    }
  } finally {
    globalThis.fetch = prevFetch;
  }

  console.log(`=== <model-viewer> v4 PR 2 tests: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
