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
 * @fileoverview Unit tests for Shadow DOM encapsulation, CSS parts, dynamic
 * hotspot slot projection, Trusted Types compliance (zero innerHTML), Light DOM
 * fallback, and plugin HUD mounting into `el.uiRoot`.
 */

import {ThreeLiveElement} from '../src/three-live-element';
import {layersPlugin} from '../src/plugins/layers';
import {sectionPlugin} from '../src/plugins/section';
import {installVoiceButton} from '../src/plugins/ai-voice';
import {showSelectionChips} from '../src/plugins/ai-select-chips';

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

interface MockNode {
  tagName: string;
  className: string;
  name: string;
  hidden: boolean;
  textContent: string;
  alt: string;
  src: string;
  type: string;
  attrs: Map<string, string>;
  style: Record<string, string>;
  children: MockNode[];
  parentNode: MockNode | null;
  firstChild: MockNode | null;
  setAttribute(k: string, v: string): void;
  getAttribute(k: string): string | null;
  hasAttribute(k: string): boolean;
  removeAttribute(k: string): void;
  appendChild(c: MockNode): MockNode;
  insertBefore(c: MockNode, ref: MockNode | null): MockNode;
  removeChild(c: MockNode): MockNode;
  replaceWith(c: MockNode): void;
  replaceChildren(...nodes: MockNode[]): void;
  remove(): void;
  contains(node: unknown): boolean;
  querySelector(sel: string): MockNode | null;
  querySelectorAll(sel: string): MockNode[];
  addEventListener(ev: string, fn: Function): void;
  removeEventListener(ev: string, fn: Function): void;
  getBoundingClientRect(): {left: number; top: number; width: number; height: number};
  getContext(): null;
}

function matchesSimpleSelector(node: MockNode, sel: string): boolean {
  if (sel === 'canvas') return node.tagName === 'CANVAS';
  if (sel === 'style') return node.tagName === 'STYLE';
  if (sel === 'slot') return node.tagName === 'SLOT';
  if (sel === 'span') return node.tagName === 'SPAN';
  if (sel.startsWith('.')) {
    return node.className.split(/\s+/).includes(sel.slice(1));
  }
  const partMatch = sel.match(/^\[part="([^"]+)"\]$/);
  if (partMatch) return node.getAttribute('part') === partMatch[1];
  const slotEq = sel.match(/^\[slot="([^"]+)"\]$/);
  if (slotEq) return node.getAttribute('slot') === slotEq[1];
  const slotPrefix = sel.match(/^\[slot\^="([^"]+)"\]$/);
  if (slotPrefix) {
    return (node.getAttribute('slot') ?? '').startsWith(slotPrefix[1]);
  }
  const dataAttr = sel.match(/^\[([a-z0-9-]+)\]$/);
  if (dataAttr) return node.hasAttribute(dataAttr[1]);
  return false;
}

function walkSubtree(root: {children: MockNode[]}, out: MockNode[] = []): MockNode[] {
  for (const child of root.children) {
    out.push(child);
    walkSubtree(child, out);
  }
  return out;
}

function createMockNode(tag: string, onInnerHtmlWrite?: () => void): MockNode {
  const attrs = new Map<string, string>();
  let nameVal = '';
  let hiddenVal = false;
  const node: MockNode = {
    tagName: tag.toUpperCase(),
    className: '',
    get name() {
      return nameVal;
    },
    set name(v: string) {
      nameVal = v;
      attrs.set('name', v);
    },
    get hidden() {
      return hiddenVal;
    },
    set hidden(v: boolean) {
      hiddenVal = Boolean(v);
      if (hiddenVal) attrs.set('hidden', '');
      else attrs.delete('hidden');
    },
    textContent: '',
    alt: '',
    src: '',
    type: '',
    attrs,
    style: {cssText: '', touchAction: '', opacity: '', display: ''},
    children: [],
    parentNode: null,
    get firstChild() {
      return node.children[0] ?? null;
    },
    setAttribute(k: string, v: string) {
      attrs.set(k, String(v));
      if (k === 'name') nameVal = String(v);
      if (k === 'hidden') hiddenVal = true;
    },
    getAttribute(k: string) {
      return attrs.get(k) ?? null;
    },
    hasAttribute(k: string) {
      return attrs.has(k);
    },
    removeAttribute(k: string) {
      attrs.delete(k);
      if (k === 'hidden') hiddenVal = false;
    },
    appendChild(c: MockNode) {
      if (c.parentNode) c.parentNode.removeChild(c);
      c.parentNode = node;
      node.children.push(c);
      return c;
    },
    insertBefore(c: MockNode, ref: MockNode | null) {
      if (c.parentNode) c.parentNode.removeChild(c);
      c.parentNode = node;
      const idx = ref ? node.children.indexOf(ref) : -1;
      if (idx >= 0) node.children.splice(idx, 0, c);
      else node.children.push(c);
      return c;
    },
    removeChild(c: MockNode) {
      const idx = node.children.indexOf(c);
      if (idx >= 0) node.children.splice(idx, 1);
      c.parentNode = null;
      return c;
    },
    replaceWith(c: MockNode) {
      if (!node.parentNode) return;
      const p = node.parentNode;
      const idx = p.children.indexOf(node);
      if (idx >= 0) {
        c.parentNode = p;
        p.children[idx] = c;
        node.parentNode = null;
      }
    },
    replaceChildren(...nodes: MockNode[]) {
      for (const old of node.children) old.parentNode = null;
      node.children = [];
      for (const n of nodes) node.appendChild(n);
    },
    remove() {
      node.parentNode?.removeChild(node);
    },
    contains(other: unknown) {
      if (other === node) return true;
      return walkSubtree(node).includes(other as MockNode);
    },
    querySelector(sel: string) {
      return walkSubtree(node).find((n) => matchesSimpleSelector(n, sel)) ?? null;
    },
    querySelectorAll(sel: string) {
      return walkSubtree(node).filter((n) => matchesSimpleSelector(n, sel));
    },
    addEventListener() {},
    removeEventListener() {},
    getBoundingClientRect: () => ({left: 0, top: 0, width: 400, height: 300}),
    getContext: () => null,
  };
  if (onInnerHtmlWrite) {
    Object.defineProperty(node, 'innerHTML', {
      get: () => '',
      set: () => onInnerHtmlWrite(),
      configurable: true,
    });
  }
  return node;
}

class ShadowHost extends ThreeLiveElement {
  public attrs = new Map<string, string>();
  public lightChildren: MockNode[] = [];
  public _shadowRoot: MockNode | null = null;
  public shadowMode: string | null = null;
  public style: Record<string, string> = {
    display: '',
    position: '',
    overflow: '',
  };
  public events: Array<{type: string; detail: unknown}> = [];
  private enableShadow: boolean;

  constructor(enableShadow = true) {
    super();
    this.enableShadow = enableShadow;
    if (!enableShadow) {
      (this as unknown as {attachShadow?: unknown}).attachShadow = undefined;
    }
  }

  override get shadowRoot(): ShadowRoot | null {
    return this._shadowRoot as unknown as ShadowRoot | null;
  }

  override attachShadow(init: ShadowRootInit): ShadowRoot {
    if (!this.enableShadow) {
      throw new Error('attachShadow disabled');
    }
    this.shadowMode = init.mode;
    this._shadowRoot = createMockNode('#shadow-root');
    return this._shadowRoot as unknown as ShadowRoot;
  }

  override getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }
  override setAttribute(name: string, val: string): void {
    const old = this.attrs.get(name) ?? null;
    this.attrs.set(name, String(val));
    this.attributeChangedCallback(name, old, String(val));
  }
  override removeAttribute(name: string): void {
    const old = this.attrs.get(name) ?? null;
    this.attrs.delete(name);
    this.attributeChangedCallback(name, old, null);
  }
  override hasAttribute(name: string): boolean {
    return this.attrs.has(name);
  }
  override appendChild<T extends Node>(node: T): T {
    this.lightChildren.push(node as unknown as MockNode);
    return node;
  }
  override querySelector<E extends Element = Element>(sel: string): E | null {
    return (
      (walkSubtree({children: this.lightChildren}).find((n) =>
        matchesSimpleSelector(n, sel),
      ) as unknown as E) ?? null
    );
  }
  override querySelectorAll<E extends Element = Element>(
    sel: string,
  ): NodeListOf<E> {
    return walkSubtree({children: this.lightChildren}).filter((n) =>
      matchesSimpleSelector(n, sel),
    ) as unknown as NodeListOf<E>;
  }
  override dispatchEvent(e: Event): boolean {
    this.events.push({type: e.type, detail: (e as CustomEvent).detail});
    return true;
  }
  override addEventListener(): void {}
  override removeEventListener(): void {}
}

async function run(): Promise<void> {
  let innerHtmlWrites = 0;
  let lastMutationCb: ((records: unknown[]) => void) | null = null;
  const origDoc = (globalThis as any).document;
  const origCS = (globalThis as any).getComputedStyle;
  const origMO = (globalThis as any).MutationObserver;
  const origCE = (globalThis as any).CustomEvent;
  const origRAF = (globalThis as any).requestAnimationFrame;
  const origNode = (globalThis as any).Node;
  (globalThis as any).Node = class {};

  (globalThis as any).document = {
    readyState: 'complete',
    head: createMockNode('head'),
    getElementById: () => null,
    createElement: (tag: string) =>
      createMockNode(tag, () => {
        innerHtmlWrites++;
      }),
    createElementNS: (_ns: string, tag: string) =>
      createMockNode(tag, () => {
        innerHtmlWrites++;
      }),
    createTextNode: (text: string) => {
      const n = createMockNode('#text');
      n.textContent = text;
      return n;
    },
    querySelectorAll: () => [],
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  (globalThis as any).getComputedStyle = () => ({position: 'relative'});
  (globalThis as any).MutationObserver = class {
    constructor(cb: (records: unknown[]) => void) {
      lastMutationCb = cb;
    }
    observe() {}
    disconnect() {}
  };
  (globalThis as any).CustomEvent = class {
    type: string;
    detail: unknown;
    bubbles: boolean;
    composed: boolean;
    constructor(type: string, init?: CustomEventInit) {
      this.type = type;
      this.detail = init?.detail;
      this.bubbles = Boolean(init?.bubbles);
      this.composed = Boolean(init?.composed);
    }
  };
  (globalThis as any).requestAnimationFrame = (fn: () => void) => fn();

  // Register a lightweight stub renderer so connectedCallback succeeds.
  const stubViewer = () => ({
    setInteractive: () => {},
    setTouchAction: () => {},
    setPaused: () => {},
    setExposure: () => {},
    setShadow: () => {},
    setToneMapping: () => {},
    render: () => {},
    resize: () => {},
    destroy: () => {},
    projectPointToScreen: () => ({x: 120, y: 80, visible: true}),
    meshes: [],
    gltf: {nodes: []},
  });
  ThreeLiveElement.registerRenderer('auto', () => stubViewer() as any);
  ThreeLiveElement.registerAR({
    isSupported: () => true,
    activateAR: async () => ({success: true, mode: 'webxr'}),
  } as any);

  try {
    // 1. Open ShadowRoot creation & Trusted Types (zero innerHTML)
    const host = new ShadowHost(true);
    const hs1 = createMockNode('button');
    hs1.setAttribute('slot', 'hotspot-1');
    hs1.setAttribute('data-position', '0 1 0');
    host.lightChildren.push(hs1);
    host.attrs.set('capabilities', 'viewer');
    host.attrs.set('ar', '');
    host.attrs.set('poster', '/preview.png');

    host.connectedCallback();

    assert(host.shadowMode === 'open', 'attaches open ShadowRoot');
    assert(host._shadowRoot !== null, 'shadowRoot is populated');
    assert(
      innerHtmlWrites === 0,
      `zero innerHTML writes during Shadow DOM construction (got ${innerHtmlWrites})`,
    );

    // Light DOM stays clean (only user's hotspot child)
    assert(
      host.lightChildren.length === 1 && host.lightChildren[0] === hs1,
      'Shadow DOM does not pollute Light DOM with canvas/poster/arButton/srStatus',
    );

    // 2. Scoped <style> checks
    const styleEl = host._shadowRoot!.querySelector('style');
    assert(styleEl !== null, 'ShadowRoot contains scoped <style>');
    assert(
      styleEl!.textContent.includes(':host{') &&
        styleEl!.textContent.includes('--poster-color') &&
        styleEl!.textContent.includes('.tl-canvas{') &&
        styleEl!.textContent.includes('.three-live-ar-button{') &&
        styleEl!.textContent.includes('slot[hidden]'),
      'scoped <style> defines :host, --poster-color, canvas, ar-button, and hidden slot rules',
    );
    assert(
      host.style.display === '' && host.style.overflow === '',
      'does not stamp inline display/overflow on host when Shadow DOM is active',
    );

    // 3. Canvas, stage, overlay, uiRoot, and ::part() attributes
    assert(host.canvas !== null, 'el.canvas getter exposes Shadow DOM canvas');
    assert(
      host._shadowRoot!.contains(host.canvas),
      'el.canvas lives inside ShadowRoot',
    );
    assert(
      host.canvas!.getAttribute('part') === 'canvas',
      'canvas exposes part="canvas"',
    );
    assert(
      host._shadowRoot!.querySelector('[part="stage"]') !== null,
      'stage exposes part="stage"',
    );
    assert(
      host._shadowRoot!.querySelector('[part="overlay"]') !== null,
      'overlay exposes part="overlay"',
    );
    assert(
      host.uiRoot === host._shadowRoot!.querySelector('[part="ui-root"]'),
      'el.uiRoot points to Shadow DOM part="ui-root"',
    );

    // 4. Default AR button & poster parts (stylesheet-styled so ::part() overrides work without !important)
    const arBtn = host._shadowRoot!.querySelector('[part="default-ar-button"]');
    assert(arBtn !== null, 'default AR button lives in ShadowRoot with part="default-ar-button"');
    assert(
      arBtn!.style.cssText === '' && !arBtn!.style.backgroundColor,
      'default AR button avoids inline cssText so ::part(default-ar-button) overrides cleanly',
    );
    const posterEl = host._shadowRoot!.querySelector('[part="default-poster"]');
    assert(
      posterEl !== null && posterEl.className === 'tl-poster',
      'poster img lives in ShadowRoot with part="default-poster"',
    );

    // 5. Named slots + hidden spatial slot + dynamic hotspot-* slot projection
    const allSlots = host._shadowRoot!.querySelectorAll('slot');
    const slotNames = allSlots.map((s) => s.getAttribute('name') ?? '');
    for (const expected of [
      'poster',
      'progress-bar',
      'ar-button',
      'exit-webxr-ar-button',
      'voice-button',
      'ar-overlay',
      'error',
      'spatial',
      'hotspot-1',
      '',
    ]) {
      assert(
        slotNames.includes(expected),
        `ShadowRoot contains <slot name="${expected}">`,
      );
    }
    const spatialSlot = allSlots.find((s) => s.getAttribute('name') === 'spatial');
    assert(
      Boolean(spatialSlot?.hidden),
      '<slot name="spatial"> is hidden so spatial cards do not project visibly',
    );

    // Dynamic hotspot add & remove via MutationObserver
    const hs2 = createMockNode('button');
    hs2.setAttribute('slot', 'hotspot-2');
    hs2.setAttribute('data-position', '1 0 0');
    host.lightChildren.push(hs2);
    lastMutationCb?.([{target: host}]);
    assert(
      host._shadowRoot!
        .querySelectorAll('slot')
        .some((s) => s.getAttribute('name') === 'hotspot-2'),
      'adding Light DOM hotspot-2 dynamically creates <slot name="hotspot-2">',
    );

    host.lightChildren.splice(host.lightChildren.indexOf(hs2), 1);
    lastMutationCb?.([{target: host}]);
    assert(
      !host._shadowRoot!
        .querySelectorAll('slot')
        .some((s) => s.getAttribute('name') === 'hotspot-2'),
      'removing Light DOM hotspot-2 cleans up <slot name="hotspot-2">',
    );

    // 6. Toast & srStatus live in el.uiRoot
    host.showToast('Saved scene');
    const toast = (host.uiRoot as unknown as MockNode).querySelector(
      '.three-live-toast',
    );
    assert(
      toast !== null && toast.getAttribute('part') === 'toast',
      'showToast mounts into el.uiRoot with part="toast"',
    );
    assert(
      (host.uiRoot as unknown as MockNode).querySelector(
        '.three-live-sr-status',
      ) !== null,
      'screen-reader status span mounts into el.uiRoot',
    );

    // 7. Rehydration replaces canvas inside ShadowRoot
    const oldCanvas = host.canvas;
    (host as any).replaceCanvasForRehydration();
    assert(
      host.canvas !== oldCanvas &&
        host._shadowRoot!.contains(host.canvas) &&
        host.canvas!.getAttribute('part') === 'canvas',
      'replaceCanvasForRehydration swaps Shadow DOM canvas and preserves part="canvas"',
    );

    // 8. Plugin floating HUDs mount into el.uiRoot (not Light DOM)
    const lightCountBeforePlugins = host.lightChildren.length;
    installVoiceButton(host as any);
    showSelectionChips(host as any, {question: 'Pick one:', candidates: ['Chair']});
    host.attrs.set('layers-ui', '');
    host.attrs.set('section-ui', '');
    (host.viewer as any).container = host;
    (host.viewer as any).meshes = [{name: 'Wall', nodeIndex: 0}];
    (host.viewer as any).gltf = {nodes: [{name: 'Wall', extras: {layer: 'Walls'}}]};
    layersPlugin.onElementConnected?.(host as any);
    sectionPlugin.onElementConnected?.(host as any);
    layersPlugin.onLoadModel?.(host.viewer as any);
    sectionPlugin.onLoadModel?.(host.viewer as any);

    assert(
      host.lightChildren.length === lightCountBeforePlugins,
      'voice button, ai-select-chips, layers-ui, and section-ui do not pollute Light DOM',
    );
    assert(
      (host.uiRoot as unknown as MockNode).querySelector(
        '[part="selection-chips"]',
      ) !== null,
      'ai-select-chips mounts inside el.uiRoot with part="selection-chips"',
    );
    assert(
      (host.uiRoot as unknown as MockNode).querySelector('[data-tl-layers-ui]') !==
        null,
      'layers-ui panel mounts inside el.uiRoot',
    );
    assert(
      (host.uiRoot as unknown as MockNode).querySelector(
        '[data-tl-section-ui]',
      ) !== null,
      'section-ui panel mounts inside el.uiRoot',
    );

    host.disconnectedCallback();

    // 9. Light DOM fallback when attachShadow is unavailable
    const legacy = new ShadowHost(false);
    legacy.connectedCallback();
    assert(legacy.shadowRoot === null, 'fallback host has null shadowRoot');
    assert(
      legacy.uiRoot === (legacy as unknown as HTMLElement),
      'fallback host uiRoot resolves to host element',
    );
    assert(
      legacy.canvas !== null && legacy.lightChildren.includes(legacy.canvas as any),
      'fallback host mounts canvas in Light DOM',
    );
    legacy.disconnectedCallback();
    await Promise.resolve();
  } finally {
    (globalThis as any).document = origDoc;
    (globalThis as any).getComputedStyle = origCS;
    (globalThis as any).MutationObserver = origMO;
    (globalThis as any).CustomEvent = origCE;
    (globalThis as any).requestAnimationFrame = origRAF;
    (globalThis as any).Node = origNode;
  }

  console.log(`Shadow DOM tests: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

run();
