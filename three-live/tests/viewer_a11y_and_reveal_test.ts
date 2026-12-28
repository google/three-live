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
import {sceneToGLB} from '../src/three-convert';
import {ThreeJsView} from '../src/three-js-view';
import {
  describeCameraOrientation,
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

async function run(): Promise<void> {
  console.log('=== Testing Lazy Reveal, Touch-Action/Pinch & Web Accessibility ===');

  const {headChildren} = installMockDom();

  // Track renderer creations
  let viewerCreates = 0;
  ThreeLiveElement.registerRenderer('auto', (container, canvas, opts) => {
    viewerCreates++;
    return new ThreeJsView(container, canvas, opts);
  });

  // 1. Cardinal camera orientation announcer helper (polar phi: 90deg = horizon, 0 = top, 180deg = bottom)
  {
    const horizon = Math.PI / 2;
    assert(
      describeCameraOrientation(0, horizon) === 'Viewing front',
      '0 rad theta, 90deg polar phi -> Viewing front',
    );
    assert(
      describeCameraOrientation(Math.PI / 2, horizon) === 'Viewing right side',
      '+90deg theta -> Viewing right side',
    );
    assert(
      describeCameraOrientation(-Math.PI / 2, horizon) === 'Viewing left side',
      '-90deg theta -> Viewing left side',
    );
    assert(
      describeCameraOrientation(Math.PI, horizon) === 'Viewing back',
      '180deg theta -> Viewing back',
    );
    assert(
      describeCameraOrientation(0, (45 * Math.PI) / 180) ===
        'Viewing front from above',
      'elevated front view -> Viewing front from above',
    );
    assert(
      describeCameraOrientation(0, (15 * Math.PI) / 180) === 'Viewing top',
      'steep overhead view -> Viewing top',
    );
    assert(
      describeCameraOrientation(0, (155 * Math.PI) / 180) === 'Viewing bottom',
      'steep underside view -> Viewing bottom',
    );
  }

  // 2. Lazy reveal="manual" defers viewer creation & network fetches until dismissPoster()
  {
    const prevFetch = globalThis.fetch;
    let fetchCount = 0;
    (globalThis as any).fetch = async () => {
      fetchCount++;
      const scene = new THREE.Scene();
      scene.add(
        new THREE.Mesh(
          new THREE.BoxGeometry(1, 1, 1),
          new THREE.MeshStandardMaterial(),
        ),
      );
      const glb = sceneToGLB(scene);
      return {
        ok: true,
        status: 200,
        arrayBuffer: async () => glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength),
      };
    };

    try {
      viewerCreates = 0;
      const el = new MockThreeLiveHost();
      el.attrs.set('capabilities', 'remote_content network');
      el.attrs.set('reveal', 'manual');
      el.attrs.set('poster', '/preview.webp');
      el.attrs.set('src', '/shoe.glb');
      el.attrs.set('alt', 'Running sneaker 3D model');
      el.attrs.set('camera-controls', '');
      el.connectedCallback();

      assert(el.reveal === 'manual', 'reveal getter normalizes "manual"');
      assert(
        viewerCreates === 0 && el.viewer === null,
        'reveal="manual" defers WebGL viewer initialization on connect',
      );
      assert(fetchCount === 0, 'reveal="manual" does not fetch src before dismissPoster()');
      assert(el.modelIsVisible === false, 'modelIsVisible is false before reveal');
      assert(
        el.getAttribute('tabindex') === '0' &&
          el.getAttribute('role') === 'application' &&
          el.getAttribute('aria-label') === 'Running sneaker 3D model',
        'accessibility attributes applied even before reveal',
      );
      assert(
        headChildren.some((s) => s.id === 'three-live-a11y-style'),
        'focus-visible stylesheet injected once into document.head',
      );

      // Default touch-action is pan-y when camera-controls is active
      const canvas = el.querySelector('canvas');
      assert(
        el.touchAction === 'pan-y' && canvas?.style?.touchAction === 'pan-y',
        'touch-action defaults to "pan-y" when camera-controls is set',
      );
      el.setAttribute('touch-action', 'none');
      assert(
        el.touchAction === 'none' && canvas?.style?.touchAction === 'none',
        'touch-action="none" overrides default on canvas',
      );

      // Trigger reveal via dismissPoster()
      el.dismissPoster();
      await el.whenReady(2000);
      assert(
        viewerCreates === 1 && el.viewer !== null,
        'dismissPoster() lazily initializes ThreeJsView',
      );
      assert(fetchCount === 1, 'dismissPoster() triggers deferred src fetch');
      assert(el.modelIsVisible === true, 'modelIsVisible becomes true once loaded');
      assert(
        el.dispatchedEvents.some((e) => e.type === 'poster-dismissed'),
        'dismissPoster() fires poster-dismissed event',
      );

      // showPoster() / dismissPoster() toggle modelIsVisible cleanly
      el.showPoster();
      assert(el.modelIsVisible === false, 'showPoster() flips modelIsVisible to false');
      el.dismissPoster();
      assert(el.modelIsVisible === true, 'dismissPoster() restores modelIsVisible to true');

      el.disconnectedCallback();
    } finally {
      globalThis.fetch = prevFetch;
    }
  }

  // 3. Lazy reveal="interaction" triggers on pointerdown or Enter/Space
  {
    viewerCreates = 0;
    const el = new MockThreeLiveHost();
    el.attrs.set('reveal', 'interaction');
    el.attrs.set('camera-controls', '');
    el.connectedCallback();
    assert(
      viewerCreates === 0 && el.viewer === null,
      'reveal="interaction" does not create viewer before interaction',
    );

    // Keyboard Enter reveals
    let prevented = false;
    el.dispatchEvent({
      type: 'keydown',
      key: 'Enter',
      target: el,
      preventDefault: () => {
        prevented = true;
      },
    });
    assert(prevented, 'Enter key on reveal="interaction" calls preventDefault');
    assert(
      viewerCreates === 1 && el.viewer !== null,
      'Enter key reveals and initializes viewer under reveal="interaction"',
    );
    el.disconnectedCallback();
  }

  // 4. Keyboard orbit, Shift fine step, zoom, reset, form-input guard & hotspot tabindex
  {
    const el = new MockThreeLiveHost();
    el.attrs.set('camera-controls', '');
    el.attrs.set('alt', 'Turbine assembly');
    const divHotspotAttrs = new Map<string, string>();
    const divHotspot = {
      tagName: 'DIV',
      hasAttribute: (k: string) => divHotspotAttrs.has(k),
      setAttribute: (k: string, v: string) => divHotspotAttrs.set(k, v),
      getAttribute: (k: string) => divHotspotAttrs.get(k) ?? null,
    };
    const btnHotspotAttrs = new Map<string, string>();
    const btnHotspot = {
      tagName: 'BUTTON',
      hasAttribute: (k: string) => btnHotspotAttrs.has(k),
      setAttribute: (k: string, v: string) => btnHotspotAttrs.set(k, v),
    };
    el.mockHotspots = [divHotspot, btnHotspot];
    el.connectedCallback();

    assert(
      divHotspot.getAttribute('tabindex') === '0',
      'non-button slot="hotspot-*" receives tabindex="0"',
    );
    assert(
      !btnHotspot.hasAttribute('tabindex'),
      'native <button slot="hotspot-*"> does not get redundant tabindex',
    );

    const view = el.viewer!;
    view.setInitialCamera(0, 20, 4);
    view.jumpCameraToGoal();
    const orbit0 = view.getCameraOrbit();

    // ArrowRight (+15deg theta)
    el.dispatchEvent({type: 'keydown', key: 'ArrowRight', target: el, preventDefault: () => {}});
    view.jumpCameraToGoal();
    const orbitRight = view.getCameraOrbit();
    assert(
      Math.abs((orbitRight.theta - orbit0.theta) * (180 / Math.PI) - 15) < 0.1,
      'ArrowRight orbits camera by +15 degrees',
    );

    // Shift+ArrowLeft pans screen-space (theta unchanged, target shifts)
    const targetBeforeShift = el.getCameraTarget();
    el.dispatchEvent({
      type: 'keydown',
      key: 'ArrowLeft',
      shiftKey: true,
      target: el,
      preventDefault: () => {},
    });
    view.jumpCameraToGoal();
    const orbitAfterShift = view.getCameraOrbit();
    const targetAfterShift = el.getCameraTarget();
    assert(
      Math.abs(orbitAfterShift.theta - orbitRight.theta) < 1e-5 &&
        Math.hypot(
          targetAfterShift.x - targetBeforeShift.x,
          targetAfterShift.y - targetBeforeShift.y,
          targetAfterShift.z - targetBeforeShift.z,
        ) > 1e-4,
      'Shift+ArrowLeft pans camera target without orbiting theta',
    );

    // Alt+ArrowLeft (-5deg fine step)
    el.dispatchEvent({
      type: 'keydown',
      key: 'ArrowLeft',
      altKey: true,
      target: el,
      preventDefault: () => {},
    });
    view.jumpCameraToGoal();
    const orbitFine = view.getCameraOrbit();
    assert(
      Math.abs((orbitFine.theta - orbitRight.theta) * (180 / Math.PI) + 5) < 0.1,
      'Alt+ArrowLeft orbits camera by -5 degrees',
    );

    // '+' zooms in by 12%
    el.dispatchEvent({type: 'keydown', key: '+', target: el, preventDefault: () => {}});
    view.jumpCameraToGoal();
    const orbitZoom = view.getCameraOrbit();
    assert(
      orbitZoom.radius < orbitFine.radius * 0.92,
      '"+" key zooms camera closer',
    );

    // Modifier-key combos (Cmd+Shift+R, Cmd+R, Ctrl+R, Cmd+=, Cmd+ArrowLeft, Cmd+W, Alt+R) are ignored!
    const snapBeforeMod = {
      orbit: view.getCameraOrbit(),
      target: el.getCameraTarget(),
    };
    for (const ev of [
      {key: 'R', code: 'KeyR', metaKey: true, shiftKey: true},
      {key: 'r', code: 'KeyR', metaKey: true},
      {key: 'r', code: 'KeyR', ctrlKey: true},
      {key: '=', code: 'Equal', metaKey: true},
      {key: 'ArrowLeft', code: 'ArrowLeft', metaKey: true},
      {key: 'w', code: 'KeyW', metaKey: true},
      {key: 'r', code: 'KeyR', altKey: true},
    ]) {
      let modPrevented = false;
      el.dispatchEvent({
        type: 'keydown',
        target: el,
        preventDefault: () => {
          modPrevented = true;
        },
        ...ev,
      });
      assert(!modPrevented, `modifier combo ${JSON.stringify(ev)} must not call preventDefault`);
    }
    view.jumpCameraToGoal();
    const afterModOrbit = view.getCameraOrbit();
    const afterModTarget = el.getCameraTarget();
    assert(
      Math.abs(afterModOrbit.theta - snapBeforeMod.orbit.theta) < 1e-6 &&
        Math.abs(afterModOrbit.radius - snapBeforeMod.orbit.radius) < 1e-6 &&
        Math.abs(afterModTarget.x - snapBeforeMod.target.x) < 1e-6,
      'Cmd/Ctrl/Alt+R modifier combos leave camera orbit and target untouched',
    );

    // Events inside child <input> are ignored!
    const thetaBeforeInput = orbitZoom.theta;
    el.dispatchEvent({
      type: 'keydown',
      key: 'ArrowRight',
      target: {tagName: 'INPUT'},
      preventDefault: () => {},
    });
    view.jumpCameraToGoal();
    assert(
      Math.abs(view.getCameraOrbit().theta - thetaBeforeInput) < 1e-5,
      'keyboard orbit ignores events originating inside <input>',
    );

    // 'Home' resets camera back to initial orbit
    el.dispatchEvent({type: 'keydown', key: 'Home', target: el, preventDefault: () => {}});
    view.jumpCameraToGoal();
    const orbitReset = view.getCameraOrbit();
    assert(
      Math.abs(orbitReset.theta - orbit0.theta) < 1e-3 &&
        Math.abs(orbitReset.radius - orbit0.radius) < 1e-2,
      'Home key resets camera to initial orbit',
    );

    // Wait for debounced polite ARIA live announcement
    await new Promise((r) => setTimeout(r, 300));
    const srEl = el.domChildren.find((c) => c.className === 'three-live-sr-status');
    assert(
      Boolean(srEl && srEl.textContent && srEl.textContent.startsWith('Viewing ')),
      'polite ARIA live region announces settled cardinal camera orientation',
    );

    // Static viewer (without camera-controls) uses role="img" and touch-action="auto"
    el.removeAttribute('camera-controls');
    assert(
      el.getAttribute('role') === 'img' && el.touchAction === 'auto',
      'removing camera-controls switches role to "img" and touch-action to "auto"',
    );
    el.disconnectedCallback();
  }

  // 5. Multi-pointer 2-finger pinch-to-zoom, 1-finger pan-y scroll yield, and pointercancel
  {
    const container = {
      getAttribute: () => null,
      hasAttribute: () => false,
      setAttribute: () => {},
      removeAttribute: () => {},
      getBoundingClientRect: () => ({width: 640, height: 480}),
      appendChild: () => {},
      prepend: () => {},
    } as unknown as HTMLElement;
    const canvas = makeMockCanvas();
    const view = new ThreeJsView(container, canvas as unknown as HTMLCanvasElement, {});
    view.setInitialCamera(0, 20, 5);
    view.jumpCameraToGoal();

    // 1-finger vertical touch swipe under touch-action="pan-y" yields to scroll (no orbit!)
    view.setTouchAction('pan-y');
    const phiBefore = view.getCameraOrbit().phi;
    canvas.dispatch('pointerdown', {pointerId: 1, pointerType: 'touch', clientX: 200, clientY: 200});
    canvas.dispatch('pointermove', {pointerId: 1, pointerType: 'touch', clientX: 201, clientY: 260});
    canvas.dispatch('pointerup', {pointerId: 1, pointerType: 'touch', clientX: 201, clientY: 260});
    view.jumpCameraToGoal();
    assert(
      Math.abs(view.getCameraOrbit().phi - phiBefore) < 1e-4,
      'vertical 1-finger touch swipe under pan-y yields to page scroll without orbiting',
    );

    // 1-finger horizontal touch swipe under pan-y orbits cleanly
    const thetaBefore = view.getCameraOrbit().theta;
    canvas.dispatch('pointerdown', {pointerId: 2, pointerType: 'touch', clientX: 200, clientY: 200});
    canvas.dispatch('pointermove', {pointerId: 2, pointerType: 'touch', clientX: 280, clientY: 202});
    canvas.dispatch('pointerup', {pointerId: 2, pointerType: 'touch', clientX: 280, clientY: 202});
    view.jumpCameraToGoal();
    assert(
      Math.abs(view.getCameraOrbit().theta - thetaBefore) > 0.3,
      'horizontal 1-finger touch swipe under pan-y orbits theta cleanly',
    );

    // 2-finger pinch spread zooms IN (smaller distance)
    const distBeforePinch = view.getCameraOrbit().radius;
    canvas.dispatch('pointerdown', {pointerId: 10, pointerType: 'touch', clientX: 200, clientY: 240});
    canvas.dispatch('pointerdown', {pointerId: 11, pointerType: 'touch', clientX: 300, clientY: 240});
    assert(
      canvas.getCapturedPointers().includes(10) && canvas.getCapturedPointers().includes(11),
      'setPointerCapture called for active touch pointers',
    );
    // Spread fingers from 100px apart -> 200px apart
    canvas.dispatch('pointermove', {pointerId: 11, pointerType: 'touch', clientX: 400, clientY: 240});
    view.jumpCameraToGoal();
    const distAfterSpread = view.getCameraOrbit().radius;
    assert(
      distAfterSpread < distBeforePinch * 0.7,
      '2-finger pinch spread zooms camera closer',
    );

    // pointercancel cleans up active pointers without leaving stuck drag state
    canvas.dispatch('pointercancel', {pointerId: 10, pointerType: 'touch', clientX: 200, clientY: 240});
    canvas.dispatch('pointercancel', {pointerId: 11, pointerType: 'touch', clientX: 400, clientY: 240});
    assert(
      canvas.getCapturedPointers().length === 0,
      'pointercancel releases pointer capture cleanly',
    );
    const thetaAfterCancel = view.getCameraOrbit().theta;
    canvas.dispatch('pointermove', {pointerId: 10, pointerType: 'touch', clientX: 500, clientY: 240});
    view.jumpCameraToGoal();
    assert(
      Math.abs(view.getCameraOrbit().theta - thetaAfterCancel) < 1e-5,
      'pointermove after pointercancel does not produce stuck drag orbit',
    );

    view.dispose();
  }

  // 6. Orbit WASD + Q/E smooth pan/dolly, Shift/Alt scaling, disable-pan/zoom, blur/mode cleanup & single-viewer window routing
  {
    const prevWin = (globalThis as any).window;
    const prevRaf = (globalThis as any).requestAnimationFrame;
    const prevCancelRaf = (globalThis as any).cancelAnimationFrame;
    const prevDocQuery = (globalThis as any).document.querySelector;
    const winListeners = new Map<string, Function[]>();
    let rafId = 0;
    const rafQueue = new Map<number, (ts: number) => void>();
    let modalPresent = false;
    (globalThis as any).document.querySelector = (sel: string) =>
      modalPresent && sel.includes('dialog') ? {tagName: 'DIV'} : null;
    (globalThis as any).window = {
      addEventListener: (type: string, fn: Function) => {
        const list = winListeners.get(type) ?? [];
        list.push(fn);
        winListeners.set(type, list);
      },
      removeEventListener: (type: string, fn: Function) => {
        const list = winListeners.get(type);
        if (list) winListeners.set(type, list.filter((f) => f !== fn));
      },
      dispatch: (type: string, payload: Record<string, unknown> = {}) => {
        const ev = {type, preventDefault: () => {}, ...payload};
        for (const fn of [...(winListeners.get(type) ?? [])]) fn(ev);
        return ev;
      },
    };
    (globalThis as any).requestAnimationFrame = (cb: (ts: number) => void) => {
      const id = ++rafId;
      rafQueue.set(id, cb);
      return id;
    };
    (globalThis as any).cancelAnimationFrame = (id: number) => {
      rafQueue.delete(id);
    };
    const flushRaf = (ts: number) => {
      const entries = [...rafQueue.entries()];
      rafQueue.clear();
      for (const [, cb] of entries) cb(ts);
    };

    try {
      const el = new MockThreeLiveHost();
      el.attrs.set('camera-controls', '');
      el.connectedCallback();
      const view = el.viewer!;
      (view as any).bounds = {center: [0, 0, 0], radius: 10};
      view.setInitialCamera(0, 90, 6);
      view.jumpCameraToGoal();
      let nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const stepMs = (ms: number) => {
        nowMs += ms;
        flushRaf(nowMs);
        view.jumpCameraToGoal();
      };

      // W dollies in, S dollies out
      const r0 = view.getCameraOrbit().radius;
      let wPrev = false;
      el.dispatchEvent({type: 'keydown', code: 'KeyW', key: 'w', target: el, preventDefault: () => (wPrev = true)});
      stepMs(50);
      stepMs(50);
      const rAfterW = view.getCameraOrbit().radius;
      assert(wPrev && rAfterW < r0 - 0.1, `W dollies camera closer (${r0} -> ${rAfterW})`);
      (globalThis as any).window.dispatch('keyup', {code: 'KeyW', key: 'w'});
      assert((el as any).orbitKeyRaf === null, 'releasing W stops Orbit key rAF loop');
      stepMs(50);
      assert(Math.abs(view.getCameraOrbit().radius - rAfterW) < 1e-6, 'camera stays still after releasing W');

      el.dispatchEvent({type: 'keydown', code: 'KeyS', key: 's', target: el, preventDefault: () => {}});
      stepMs(50);
      stepMs(50);
      const rAfterS = view.getCameraOrbit().radius;
      assert(rAfterS > rAfterW + 0.1, `S dollies camera farther (${rAfterW} -> ${rAfterS})`);
      (globalThis as any).window.dispatch('keyup', {code: 'KeyS', key: 's'});

      // D pans +X (screen right at theta=0), A pans -X, E pans +Y, Q pans -Y
      el.dispatchEvent({type: 'keydown', code: 'KeyD', key: 'd', target: el, preventDefault: () => {}});
      stepMs(50);
      const tD = el.getCameraTarget();
      assert(tD.x > 0.05, `D pans target +X (got ${tD.x})`);
      (globalThis as any).window.dispatch('keyup', {code: 'KeyD', key: 'd'});

      el.dispatchEvent({type: 'keydown', code: 'KeyA', key: 'a', target: el, preventDefault: () => {}});
      stepMs(50);
      stepMs(50);
      const tA = el.getCameraTarget();
      assert(tA.x < tD.x - 0.05, `A pans target -X (${tD.x} -> ${tA.x})`);
      (globalThis as any).window.dispatch('keyup', {code: 'KeyA', key: 'a'});

      el.dispatchEvent({type: 'keydown', code: 'KeyE', key: 'e', target: el, preventDefault: () => {}});
      stepMs(50);
      const tE = el.getCameraTarget();
      assert(tE.y > 0.05, `E pans target +Y (got ${tE.y})`);
      (globalThis as any).window.dispatch('keyup', {code: 'KeyE', key: 'e'});

      el.dispatchEvent({type: 'keydown', code: 'KeyQ', key: 'q', target: el, preventDefault: () => {}});
      stepMs(50);
      stepMs(50);
      const tQ = el.getCameraTarget();
      assert(tQ.y < tE.y - 0.05, `Q pans target -Y (${tE.y} -> ${tQ.y})`);
      (globalThis as any).window.dispatch('keyup', {code: 'KeyQ', key: 'q'});

      // Shift boost (2.5x) and Alt precision (0.35x, including macOS Option+W -> '∑')
      view.setInitialCamera(0, 90, 6);
      view.jumpCameraToGoal();
      const baseR = view.getCameraOrbit().radius;
      el.dispatchEvent({type: 'keydown', code: 'KeyW', key: 'w', target: el, preventDefault: () => {}});
      stepMs(50);
      const normalRatio = view.getCameraOrbit().radius / baseR;
      (globalThis as any).window.dispatch('keyup', {code: 'KeyW', key: 'w'});

      view.setInitialCamera(0, 90, 6);
      view.jumpCameraToGoal();
      el.dispatchEvent({type: 'keydown', code: 'KeyW', key: 'W', shiftKey: true, target: el, preventDefault: () => {}});
      stepMs(50);
      const shiftRatio = view.getCameraOrbit().radius / baseR;
      (globalThis as any).window.dispatch('keyup', {code: 'KeyW', key: 'w', shiftKey: false});
      assert(shiftRatio < normalRatio, `Shift+W dollies faster than bare W (${shiftRatio} vs ${normalRatio})`);

      view.setInitialCamera(0, 90, 6);
      view.jumpCameraToGoal();
      el.dispatchEvent({type: 'keydown', code: 'KeyW', key: '∑', altKey: true, target: el, preventDefault: () => {}});
      stepMs(50);
      const altRatio = view.getCameraOrbit().radius / baseR;
      (globalThis as any).window.dispatch('keyup', {code: 'KeyW', key: 'w', altKey: false});
      assert(
        altRatio < 1 && altRatio > normalRatio && (el as any).orbitKeyRaf === null,
        `Alt+W (macOS key='∑') dollies at fine 0.35x speed and releases cleanly by code (${altRatio} vs ${normalRatio})`,
      );

      // disable-pan blocks A/D/Q/E and Shift+ArrowRight while W still works
      el.setAttribute('disable-pan', '');
      const tBeforeDP = el.getCameraTarget();
      let dpPrev = false;
      el.dispatchEvent({type: 'keydown', code: 'KeyD', key: 'd', target: el, preventDefault: () => (dpPrev = true)});
      el.dispatchEvent({type: 'keydown', key: 'ArrowRight', shiftKey: true, target: el, preventDefault: () => (dpPrev = true)});
      stepMs(50);
      assert(
        !dpPrev && el.getCameraTarget().x === tBeforeDP.x,
        'disable-pan ignores D and Shift+ArrowRight without preventDefault',
      );
      el.removeAttribute('disable-pan');

      // disable-zoom blocks W/S and +/- while D still works
      el.setAttribute('disable-zoom', '');
      const rBeforeDZ = view.getCameraOrbit().radius;
      let dzPrev = false;
      el.dispatchEvent({type: 'keydown', code: 'KeyW', key: 'w', target: el, preventDefault: () => (dzPrev = true)});
      el.dispatchEvent({type: 'keydown', key: '+', target: el, preventDefault: () => (dzPrev = true)});
      stepMs(50);
      assert(
        !dzPrev && Math.abs(view.getCameraOrbit().radius - rBeforeDZ) < 1e-6,
        'disable-zoom ignores W and + without preventDefault',
      );
      el.removeAttribute('disable-zoom');

      // blur clears held keys so nothing sticks
      el.dispatchEvent({type: 'keydown', code: 'KeyD', key: 'd', target: el, preventDefault: () => {}});
      assert((el as any).orbitKeyRaf !== null, 'D starts Orbit rAF loop');
      (globalThis as any).window.dispatch('blur');
      assert((el as any).orbitKeyRaf === null, 'window blur clears held Orbit keys and cancels rAF');

      // Single-viewer window fallback works from dock <button>, respects modals/sliders, and disables with 2 viewers
      const tBeforeWin = el.getCameraTarget();
      let btnPrev = false;
      (globalThis as any).window.dispatch('keydown', {
        code: 'KeyD',
        key: 'd',
        target: {tagName: 'BUTTON', closest: () => null},
        preventDefault: () => (btnPrev = true),
      });
      stepMs(50);
      assert(btnPrev && el.getCameraTarget().x > tBeforeWin.x, 'single-viewer window fallback handles Orbit keys from dock <button>');
      (globalThis as any).window.dispatch('keyup', {code: 'KeyD', key: 'd'});

      // Active modal blocks window fallback
      modalPresent = true;
      let modalPrev = false;
      (globalThis as any).window.dispatch('keydown', {
        code: 'KeyD',
        key: 'd',
        target: {tagName: 'BUTTON', closest: () => null},
        preventDefault: () => (modalPrev = true),
      });
      assert(!modalPrev, 'window fallback ignores Orbit keys when an open modal dialog is present');
      modalPresent = false;

      // Slider widget keeps Arrow keys
      let sliderPrev = false;
      (globalThis as any).window.dispatch('keydown', {
        key: 'ArrowRight',
        target: {
          tagName: 'DIV',
          closest: (s: string) =>
            s === '[role]' ? {getAttribute: () => 'slider'} : null,
        },
        preventDefault: () => (sliderPrev = true),
      });
      assert(!sliderPrev, 'window fallback yields ArrowRight to focused [role="slider"]');

      // Multi-viewer page disables window fallback
      const el2 = new MockThreeLiveHost();
      el2.attrs.set('camera-controls', '');
      el2.connectedCallback();
      let multiPrev = false;
      (globalThis as any).window.dispatch('keydown', {
        code: 'KeyD',
        key: 'd',
        target: {tagName: 'BUTTON', closest: () => null},
        preventDefault: () => (multiPrev = true),
      });
      assert(!multiPrev, 'window fallback stays off when multiple <three-live> elements are connected');
      el2.disconnectedCallback();

      // Switching to walkthrough clears held keys and yields all keys to WalkthroughController
      el.dispatchEvent({type: 'keydown', code: 'KeyW', key: 'w', target: el, preventDefault: () => {}});
      (el as any).getNavigationMode = () => 'walkthrough';
      el.dispatchEvent({type: 'three-navigation-change', detail: {mode: 'walkthrough'}});
      assert((el as any).orbitKeyRaf === null, 'switching to walkthrough clears held Orbit keys');
      let wtPrev = false;
      el.dispatchEvent({type: 'keydown', code: 'KeyW', key: 'w', target: el, preventDefault: () => (wtPrev = true)});
      el.dispatchEvent({type: 'keydown', key: 'ArrowRight', target: el, preventDefault: () => (wtPrev = true)});
      assert(!wtPrev, 'focused <three-live navigation="walkthrough"> yields keys to WalkthroughController');

      el.disconnectedCallback();
    } finally {
      (globalThis as any).window = prevWin;
      (globalThis as any).requestAnimationFrame = prevRaf;
      (globalThis as any).cancelAnimationFrame = prevCancelRaf;
      (globalThis as any).document.querySelector = prevDocQuery;
    }
  }

  console.log(`=== Reveal / Touch / A11y tests: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
