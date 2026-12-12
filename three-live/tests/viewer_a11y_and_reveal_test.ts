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

    // Shift+ArrowLeft (-5deg fine step)
    el.dispatchEvent({
      type: 'keydown',
      key: 'ArrowLeft',
      shiftKey: true,
      target: el,
      preventDefault: () => {},
    });
    view.jumpCameraToGoal();
    const orbitFine = view.getCameraOrbit();
    assert(
      Math.abs((orbitFine.theta - orbitRight.theta) * (180 / Math.PI) + 5) < 0.1,
      'Shift+ArrowLeft orbits camera by -5 degrees',
    );

    // '+' zooms in by 12%
    el.dispatchEvent({type: 'keydown', key: '+', target: el, preventDefault: () => {}});
    view.jumpCameraToGoal();
    const orbitZoom = view.getCameraOrbit();
    assert(
      orbitZoom.radius < orbitFine.radius * 0.92,
      '"+" key zooms camera closer',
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

  console.log(`=== Reveal / Touch / A11y tests: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
