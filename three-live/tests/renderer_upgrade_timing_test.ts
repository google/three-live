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

// Regression test for ESM/deferred static HTML upgrades: `three-live-element.ts`
// executes `customElements.define('three-live', ...)` before entry modules
// (`index.ts` / `viewer.ts` / `webgpu-viewer.ts`) call `registerRenderer()`.
// `connectedCallback()` must defer `initViewer()` by a microtask when no
// renderer is registered yet, then initialize synchronously once registered.

import {ThreeLiveElement} from '../src/three-live-element';

let passed = 0;
function assert(value: unknown, message: string) {
  if (!value) throw new Error(message);
  console.log(`   ✅ [PASS] ${message}`);
  passed++;
}
const flush = async () => {
  for (let i = 0; i < 4; i++) await Promise.resolve();
};

function makeStubElement() {
  const attrs = new Map<string, string>();
  const el: any = Object.create(ThreeLiveElement.prototype);
  el.getAttribute = (k: string) => attrs.get(k) ?? null;
  el.setAttribute = (k: string, v: string) => attrs.set(k, String(v));
  el.removeAttribute = (k: string) => attrs.delete(k);
  el.hasAttribute = (k: string) => attrs.has(k);
  el.addEventListener = () => {};
  el.removeEventListener = () => {};
  el.dispatchEvent = () => true;
  el.querySelector = () => null;
  el.querySelectorAll = () => [];
  el.style = {};
  el.shadowRoot = {};
  el.reveal = 'auto';
  el.loading = 'eager';
  el.renderer = 'auto';
  el.defaultRendererName = 'auto';
  el.isInViewport = true;
  el.isConnectedEl = false;
  el.isRevealed = false;
  el.viewer = null;
  el.canvas = {};
  el.events = [] as string[];
  el.ensureShadowRoot = () => {};
  el.syncPluginAttributeObserver = () => {};
  el.setupDOM = () => {};
  el.setupAccessibility = () => {};
  el.setupResizeObserver = () => {};
  el.setupIntersectionObserver = () => {};
  el.setupVisibilityListener = () => {};
  el.syncScrollListener = () => {};
  el.syncSchema = () => {};
  el.scheduleInteractionPrompt = () => {};
  el.initViewer = () => {
    el.events.push('initViewer');
    el.viewer = {fake: true};
  };
  el.triggerInitialLoad = () => {
    el.events.push('triggerInitialLoad');
  };
  return el;
}

async function main() {
  console.log('\n🔌 Renderer registration / static upgrade timing');
  const prevDocument = (globalThis as any).document;
  (globalThis as any).document = {
    querySelectorAll: () => [],
    querySelector: () => null,
    head: null,
  };
  try {
    // 1. Static upgrade before `registerRenderer('auto', ...)` must not init
    //    synchronously; once registered, the microtask initializes it.
    {
      const el = makeStubElement();
      el.connectedCallback();
      assert(
        el.events.length === 0,
        'connectedCallback defers initViewer when no renderer is registered yet',
      );
      ThreeLiveElement.registerRenderer('auto', (() => ({})) as any);
      await flush();
      assert(
        el.events.join(',') === 'initViewer,triggerInitialLoad',
        'deferred initViewer + triggerInitialLoad run once microtask flushes',
      );
      el.isConnectedEl = false;
    }

    // 2. After a renderer is already registered, connectedCallback runs init
    //    synchronously (preserving existing behavior for dynamic elements).
    {
      const el = makeStubElement();
      el.connectedCallback();
      assert(
        el.events.join(',') === 'initViewer,triggerInitialLoad',
        'connectedCallback initializes synchronously once renderer is registered',
      );
      el.isConnectedEl = false;
    }

    // 3. Disconnecting before the microtask fires cancels deferred init.
    {
      const el = makeStubElement();
      el.resolveRendererFactory = () => undefined;
      el.connectedCallback();
      el.isConnectedEl = false;
      await flush();
      assert(
        el.events.length === 0,
        'disconnected element skips deferred initViewer',
      );
    }
  } finally {
    (globalThis as any).document = prevDocument;
  }
  console.log(`\nResults: ${passed} passed, 0 failed.`);
}

main().catch((err) => {
  console.error(`   ❌ [FAIL] ${err?.message ?? err}`);
  process.exit(1);
});
