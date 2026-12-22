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
  getSharedRegistry,
  registerPlugin,
  type ThreeLivePlugin,
} from '../src/plugin';
import {
  getRegisteredPluginAttributes,
  ThreeLiveElement,
} from '../src/three-live-element';

let passed = 0;
let failed = 0;

function assert(cond: boolean, msg: string): void {
  if (cond) {
    passed++;
    console.log(`   ✅ [PASS] ${msg}`);
  } else {
    failed++;
    console.error(`   ❌ [FAIL] ${msg}`);
  }
}

function removeTestPlugin(name: string): void {
  const reg = getSharedRegistry();
  const idx = reg.plugins.findIndex((p) => p.name === name);
  if (idx >= 0) reg.plugins.splice(idx, 1);
}

console.log('=== Testing Plugin-Owned Observed Attributes & Prototype Properties ===');

// 1. Core ThreeLiveElement.observedAttributes must NOT hardcode optional plugin attributes
{
  const core = new Set(ThreeLiveElement.observedAttributes);
  for (const attr of [
    'explode',
    'explode-mode',
    'explode-scale',
    'spatial-measure',
    'measure-unit',
    'measure-scale',
    'ambient-occlusion',
    'ambient-occlusion-intensity',
    'ambient-occlusion-radius',
    'ambient-occlusion-quality',
    'screen-space-contact-shadows',
    'screen-space-contact-shadow-distance',
    'screen-space-contact-shadow-intensity',
  ]) {
    assert(
      !core.has(attr),
      `ThreeLiveElement.observedAttributes excludes plugin-only attr "${attr}"`,
    );
  }
}

// 2. Lazy MutationObserver, real connected-element auto-activation, replay,
//    batch coalescing, prototype shadowing guards, subclass dedup, and multi-listener safety
{
  let observerCount = 0;
  let lastFilter: string[] | undefined;
  let lastCallback: ((records: any[]) => void) | null = null;
  let disconnectedCount = 0;

  const prevMO = (globalThis as any).MutationObserver;
  const prevDoc = (globalThis as any).document;
  class FakeMutationObserver {
    private cb: (records: any[]) => void;
    private isAttrObserver = false;
    constructor(cb: (records: any[]) => void) {
      this.cb = cb;
    }
    observe(
      _target: unknown,
      opts?: {attributes?: boolean; childList?: boolean; attributeFilter?: string[]},
    ) {
      if (opts?.attributes && !opts?.childList) {
        this.isAttrObserver = true;
        observerCount++;
        lastFilter = opts.attributeFilter;
        lastCallback = this.cb;
      }
    }
    disconnect() {
      if (this.isAttrObserver) disconnectedCount++;
    }
  }
  const makeFakeNode = (): any => ({
    style: {},
    classList: {add() {}, remove() {}, toggle() {}},
    setAttribute() {},
    getAttribute: () => null,
    removeAttribute() {},
    appendChild(child: any) {
      return child;
    },
    removeChild(child: any) {
      return child;
    },
    remove() {},
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {},
    contains: () => false,
  });
  (globalThis as any).MutationObserver = FakeMutationObserver;
  (globalThis as any).document = {
    createElement: () => makeFakeNode(),
    addEventListener() {},
    removeEventListener() {},
    hidden: false,
  };

  const reg = getSharedRegistry();
  const createdPluginNames: string[] = [];
  const addedListeners: Array<(plugin: ThreeLivePlugin) => void> = [];

  const makeMockElement = <T extends ThreeLiveElement>(
    Ctor: new () => T,
    initialAttrs: Record<string, string> = {},
  ): T & {attrs: Map<string, string>} => {
    const el = new Ctor() as any;
    const attrs = new Map<string, string>(
      Object.entries({reveal: 'manual', ...initialAttrs}),
    );
    el.attrs = attrs;
    el.getAttribute = (k: string) => (attrs.has(k) ? attrs.get(k)! : null);
    el.setAttribute = (k: string, v: string) => attrs.set(k, String(v));
    el.removeAttribute = (k: string) => attrs.delete(k);
    el.hasAttribute = (k: string) => attrs.has(k);
    el.querySelector = () => null;
    el.querySelectorAll = () => [];
    el.dispatchEvent = () => true;
    el.style = {};
    el.children = [];
    el.appendChild = () => {};
    el.removeChild = () => {};
    el.addEventListener = () => {};
    el.removeEventListener = () => {};
    return el;
  };

  try {
    // 2a. Zero plugin attributes => zero MutationObserver allocations on real connectedCallback
    const el = makeMockElement(ThreeLiveElement, {'x-custom-foo': 'initial-val'});
    el.connectedCallback();
    assert(
      observerCount === 0,
      'zero MutationObserver allocated on connectedCallback when no plugin declares observedAttributes',
    );

    // 2b. Multi-listener pluginRegisteredListeners must not clobber ThreeLiveElement's listener
    const extraListenerCalls: string[] = [];
    const extraListener = (p: ThreeLivePlugin) => extraListenerCalls.push(p.name);
    reg.pluginRegisteredListeners = reg.pluginRegisteredListeners ?? [];
    reg.pluginRegisteredListeners.push(extraListener);
    addedListeners.push(extraListener);

    // 2c. Late-register a plugin with observedAttributes + elementProperties (including forbidden/shadowed keys)
    const observedEvents: Array<{
      name: string;
      oldVal: string | null;
      newVal: string | null;
    }> = [];

    const testPlugin: ThreeLivePlugin = {
      name: '__test_plugin_attrs__',
      observedAttributes: ['x-custom-foo', 'src'], // 'src' is core and must be filtered out
      elementProperties: {
        xCustomFoo: {
          get(this: any) {
            return this.getAttribute('x-custom-foo') ?? 'default';
          },
          set(this: any, v: string) {
            this.setAttribute('x-custom-foo', v);
          },
          configurable: false, // must be forced configurable: true
        },
        // Attempted prototype / inherited shadowing must be ignored
        constructor: {value: 'hijacked'},
        __proto__: {value: 'hijacked'},
        prototype: {value: 'hijacked'},
        src: {get: () => 'hijacked-src'},
        toString: {value: () => 'hijacked-toString'},
      },
      onAttributeChanged(_host, name, oldVal, newVal) {
        observedEvents.push({name, oldVal, newVal});
      },
    };
    createdPluginNames.push(testPlugin.name);
    // Registering must auto-activate the connected element WITHOUT manual syncPluginAttributeObserver()
    registerPlugin(testPlugin);

    assert(
      extraListenerCalls.includes('__test_plugin_attrs__'),
      'pluginRegisteredListeners invokes additional listeners without clobbering core listener',
    );
    assert(
      observerCount === 1,
      'late plugin registration automatically activates MutationObserver on connected elements',
    );
    assert(
      Array.isArray(lastFilter) &&
        lastFilter.includes('x-custom-foo') &&
        !lastFilter.includes('src'),
      'MutationObserver attributeFilter includes only non-core plugin attributes',
    );
    assert(
      getRegisteredPluginAttributes().includes('x-custom-foo'),
      'getRegisteredPluginAttributes() reports registered plugin attributes',
    );
    // Initial/pre-connect attribute replay on late plugin registration
    assert(
      observedEvents.length === 1 &&
        observedEvents[0].name === 'x-custom-foo' &&
        observedEvents[0].oldVal === null &&
        observedEvents[0].newVal === 'initial-val',
      'late plugin registration replays pre-existing attribute value to onAttributeChanged',
    );

    // Prototype property installation & shadowing guards
    const desc = Object.getOwnPropertyDescriptor(
      ThreeLiveElement.prototype,
      'xCustomFoo',
    );
    assert(
      desc?.configurable === true,
      'plugin elementProperties forces configurable: true',
    );
    assert(
      (el as any).xCustomFoo === 'initial-val',
      'plugin elementProperties getter installed on ThreeLiveElement.prototype',
    );
    assert(
      ThreeLiveElement.prototype.constructor === ThreeLiveElement &&
        typeof (el as any).toString === 'function' &&
        (el as any).toString() !== 'hijacked-toString',
      'forbidden and inherited prototype keys cannot be shadowed by plugin elementProperties',
    );

    // 2d. Batch coalescing: rapid A->B->C fires once (initial-val -> final-val)
    observedEvents.length = 0;
    (el as any).xCustomFoo = 'final-val';
    lastCallback?.([
      {type: 'attributes', attributeName: 'x-custom-foo', oldValue: 'initial-val'},
      {type: 'attributes', attributeName: 'x-custom-foo', oldValue: 'mid-val'},
    ]);
    assert(
      observedEvents.length === 1 &&
        observedEvents[0].oldVal === 'initial-val' &&
        observedEvents[0].newVal === 'final-val',
      'batched rapid mutations A->B->C coalesce into a single A->C notification',
    );

    // 2e. Batch coalescing: round-trip A->B->A emits zero phantom transitions
    observedEvents.length = 0;
    lastCallback?.([
      {type: 'attributes', attributeName: 'x-custom-foo', oldValue: 'final-val'},
      {type: 'attributes', attributeName: 'x-custom-foo', oldValue: 'temp-val'},
    ]);
    assert(
      observedEvents.length === 0,
      'batched round-trip mutation A->B->A emits zero phantom transitions',
    );

    // 2f. Subclass observedAttributes deduplication
    class SubElement extends ThreeLiveElement {
      static get observedAttributes(): string[] {
        return [...ThreeLiveElement.observedAttributes, 'x-custom-foo'];
      }
    }
    const prevCount = observerCount;
    const subEl = makeMockElement(SubElement, {'x-custom-foo': 'sub-val'});
    subEl.connectedCallback();
    assert(
      observerCount === prevCount,
      'subclass declaring plugin attr in its own observedAttributes allocates no duplicate MutationObserver',
    );
    subEl.disconnectedCallback();

    // 2g. Safe disconnect cleanup even if a plugin throws in onElementDisconnected
    const throwingPlugin: ThreeLivePlugin = {
      name: '__test_throwing_disconnect__',
      onElementDisconnected() {
        throw new Error('simulated plugin disconnect error');
      },
    };
    createdPluginNames.push(throwingPlugin.name);
    registerPlugin(throwingPlugin);

    const prevDisconnects = disconnectedCount;
    let threw = false;
    try {
      el.disconnectedCallback();
    } catch {
      threw = true;
    }
    assert(
      threw && disconnectedCount > prevDisconnects,
      'observer disconnects and element unregisters before plugin onElementDisconnected throws',
    );
  } finally {
    (globalThis as any).MutationObserver = prevMO;
    (globalThis as any).document = prevDoc;
    for (const name of createdPluginNames) {
      removeTestPlugin(name);
    }
    if (reg.pluginRegisteredListeners) {
      for (const fn of addedListeners) {
        const idx = reg.pluginRegisteredListeners.indexOf(fn);
        if (idx >= 0) reg.pluginRegisteredListeners.splice(idx, 1);
      }
    }
    delete (ThreeLiveElement.prototype as any).xCustomFoo;
  }
}

console.log(`Plugin attributes tests: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
