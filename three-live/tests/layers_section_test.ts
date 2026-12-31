/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import * as assert from 'assert';
import {
  LayersController,
  layersPlugin,
  parseLayersUiOptions,
  resolveMeshLayerName,
  type LayersHostElement,
} from '../src/plugins/layers';
import {
  resolveSectionOffset,
  SectionController,
  sectionPlugin,
  type SectionHostElement,
} from '../src/plugins/section';

function makeMockHost(initialAttrs: Record<string, string> = {}) {
  const attrs = new Map<string, string>(Object.entries(initialAttrs));
  const events: Array<{type: string; detail: unknown}> = [];
  const host: Record<string, unknown> = {
    getAttribute: (k: string) => (attrs.has(k) ? attrs.get(k)! : null),
    setAttribute: (k: string, v: string) => {
      attrs.set(k, String(v));
    },
    hasAttribute: (k: string) => attrs.has(k),
    removeAttribute: (k: string) => {
      attrs.delete(k);
    },
    dispatchEvent: (ev: {type: string; detail?: unknown}) => {
      events.push({type: ev.type, detail: ev.detail});
      return true;
    },
  };
  return {host, attrs, events};
}

function makeHouseFixture(container: unknown) {
  let renderCount = 0;
  const gltf = {
    nodes: [
      {name: 'Floor 1', children: [1, 2]},
      {name: 'KitchenWalls', mesh: 0},
      {name: 'HiddenHelper', mesh: 1},
      {name: 'Floor 2', children: [4]},
      {name: 'BedroomWalls', mesh: 2},
      {name: 'RoofNode', mesh: 3, extras: {layer: 'Roof'}},
    ],
  };
  const meshes = [
    {name: 'KitchenWalls', nodeIndex: 1, visible: true},
    {name: 'HiddenHelper', nodeIndex: 2, visible: false},
    {name: 'BedroomWalls', nodeIndex: 4, visible: true},
    {name: 'RoofCap', nodeIndex: 5, visible: true},
    {name: '__section_cap', nodeIndex: -1, visible: true},
    {name: 'Gizmo', isPluginMesh: true, nodeIndex: -1, visible: true},
  ];
  const viewer = {
    container,
    gltf,
    meshes,
    bounds: {
      min: [-4, 0, -3],
      max: [4, 6, 3],
      center: [0, 3, 0],
      radius: 5.5,
    },
    render: () => {
      renderCount++;
    },
  };
  return {viewer, meshes, getRenderCount: () => renderCount};
}

// 1. resolveMeshLayerName precedence & filtering
{
  const gltf = {
    nodes: [
      {name: 'TopGroup', children: [1]},
      {name: 'ChildGroup', children: [2], extras: {layer: 'ExplicitAncestor'}},
      {name: 'LeafNode', mesh: 0},
      {name: 'PlainGroup', children: [4]},
      {name: 'PlainLeaf', mesh: 1},
    ],
  };
  assert.strictEqual(
    resolveMeshLayerName({name: 'M0', nodeIndex: 2, extras: {layer: 'DirectLayer'}}, gltf),
    'DirectLayer',
  );
  assert.strictEqual(
    resolveMeshLayerName({name: 'M0', nodeIndex: 2, userData: {xr: {layer: 'XrLayer'}}}, gltf),
    'XrLayer',
  );
  assert.strictEqual(
    resolveMeshLayerName({name: 'M0', nodeIndex: 2}, gltf),
    'ExplicitAncestor',
  );
  assert.strictEqual(
    resolveMeshLayerName({name: 'M1', nodeIndex: 4}, gltf),
    'PlainGroup',
  );
  assert.strictEqual(
    resolveMeshLayerName({name: 'StandaloneMesh', nodeIndex: -1}, gltf),
    'StandaloneMesh',
  );
  assert.strictEqual(
    resolveMeshLayerName({name: '__internal', nodeIndex: -1}, gltf),
    null,
  );
  assert.strictEqual(
    resolveMeshLayerName({name: 'Helper', isPluginMesh: true, nodeIndex: 4}, gltf),
    null,
  );
}

// 2. LayersController discovery, toggling, soloing, initial visibility preservation, and disposal
{
  const {host, events} = makeMockHost();
  const {viewer, meshes, getRenderCount} = makeHouseFixture(host);
  host.viewer = viewer;

  layersPlugin.onElementConnected?.(host);
  const el = host as unknown as LayersHostElement;
  assert.ok(el.layersController instanceof LayersController);
  assert.deepStrictEqual(el.getLayers?.(), [
    {name: 'Floor 1', visible: true, meshCount: 2},
    {name: 'Floor 2', visible: true, meshCount: 1},
    {name: 'Roof', visible: true, meshCount: 1},
  ]);

  // Originally hidden mesh stays hidden even when its layer is visible
  assert.strictEqual(meshes[0].visible, true);
  assert.strictEqual(meshes[1].visible, false);

  // Hide Roof
  assert.strictEqual(el.setLayerVisible?.('Roof', false), true);
  assert.strictEqual(el.setLayerVisible?.('Nonexistent', false), false);
  assert.strictEqual(meshes[3].visible, false);
  assert.strictEqual(meshes[0].visible, true);
  assert.strictEqual(events[events.length - 1]?.type, 'layers-change');

  // Solo Floor 2
  el.soloLayer?.('Floor 2');
  assert.strictEqual(meshes[0].visible, false);
  assert.strictEqual(meshes[2].visible, true);
  assert.strictEqual(meshes[3].visible, false);
  assert.deepStrictEqual(
    el.getLayers?.().map((l) => [l.name, l.visible]),
    [
      ['Floor 1', false],
      ['Floor 2', true],
      ['Roof', false],
    ],
  );

  // Clear solo restores all layers while preserving initially hidden mesh
  el.soloLayer?.(null);
  assert.strictEqual(meshes[0].visible, true);
  assert.strictEqual(meshes[1].visible, false);
  assert.strictEqual(meshes[2].visible, true);
  assert.strictEqual(meshes[3].visible, true);
  assert.ok(getRenderCount() >= 3);

  // Hide Floor 1, then disconnect -> restores original mesh visibility
  el.setLayerVisible?.('Floor 1', false);
  assert.strictEqual(meshes[0].visible, false);
  layersPlugin.onElementDisconnected?.(host);
  assert.strictEqual(meshes[0].visible, true);
  assert.strictEqual(meshes[1].visible, false);
}

// 3. Declarative hidden-layers & solo-layer attributes + onLoadModel/onClearScene hooks
{
  const {host} = makeMockHost({'hidden-layers': 'Roof, Floor 2'});
  const {viewer, meshes} = makeHouseFixture(host);
  host.viewer = viewer;

  layersPlugin.onElementConnected?.(host);
  assert.strictEqual(meshes[0].visible, true);
  assert.strictEqual(meshes[2].visible, false);
  assert.strictEqual(meshes[3].visible, false);

  // onClearScene clears layers; onLoadModel re-discovers
  layersPlugin.onClearScene?.(viewer);
  assert.deepStrictEqual((host as unknown as LayersHostElement).getLayers?.(), []);
  layersPlugin.onLoadModel?.(viewer);
  assert.strictEqual((host as unknown as LayersHostElement).getLayers?.().length, 3);
  assert.strictEqual(meshes[3].visible, false);
  layersPlugin.onElementDisconnected?.(host);
}

// 3b. Reactive hidden-layers & solo-layer clearing (empty string + attribute removal)
{
  const prevMO = (globalThis as Record<string, unknown>).MutationObserver;
  const prevNode = (globalThis as Record<string, unknown>).Node;
  let observerCb: ((records: Array<{attributeName: string | null}>) => void) | null = null;
  class MockNode {}
  class MockMutationObserver {
    constructor(cb: (records: Array<{attributeName: string | null}>) => void) {
      observerCb = cb;
    }
    observe(): void {}
    disconnect(): void {
      observerCb = null;
    }
  }
  (globalThis as Record<string, unknown>).Node = MockNode;
  (globalThis as Record<string, unknown>).MutationObserver = MockMutationObserver;
  try {
    const attrs = new Map<string, string>();
    const host = Object.assign(new MockNode(), {
      getAttribute: (k: string) => (attrs.has(k) ? attrs.get(k)! : null),
      setAttribute: (k: string, v: string) => {
        attrs.set(k, String(v));
        observerCb?.([{attributeName: k}]);
      },
      hasAttribute: (k: string) => attrs.has(k),
      removeAttribute: (k: string) => {
        attrs.delete(k);
        observerCb?.([{attributeName: k}]);
      },
      dispatchEvent: () => true,
      viewer: null as unknown,
    });
    const {viewer, meshes} = makeHouseFixture(host);
    host.viewer = viewer;

    layersPlugin.onElementConnected?.(host);
    // Hide Roof then clear via empty string -> Roof must restore (HiddenHelper stays false)
    host.setAttribute('hidden-layers', 'Roof');
    assert.strictEqual(meshes[3].visible, false);
    assert.strictEqual(meshes[0].visible, true);

    host.setAttribute('hidden-layers', '');
    assert.strictEqual(meshes[3].visible, true);
    assert.strictEqual(meshes[1].visible, false);

    // Hide Floor 2 then remove attribute -> Floor 2 must restore
    host.setAttribute('hidden-layers', 'Floor 2');
    assert.strictEqual(meshes[2].visible, false);
    host.removeAttribute('hidden-layers');
    assert.strictEqual(meshes[2].visible, true);
    assert.strictEqual(meshes[1].visible, false);

    // Solo Floor 2 then clear via empty string -> all non-hidden layers restore
    host.setAttribute('solo-layer', 'Floor 2');
    assert.strictEqual(meshes[0].visible, false);
    assert.strictEqual(meshes[2].visible, true);
    assert.strictEqual(meshes[3].visible, false);

    host.setAttribute('solo-layer', '');
    assert.strictEqual(meshes[0].visible, true);
    assert.strictEqual(meshes[2].visible, true);
    assert.strictEqual(meshes[3].visible, true);
    assert.strictEqual(meshes[1].visible, false);

    // Solo Floor 2, then exit solo with a new hidden-layers set in same batch
    host.setAttribute('solo-layer', 'Floor 2');
    assert.strictEqual(meshes[0].visible, false);
    attrs.set('hidden-layers', 'Roof');
    attrs.set('solo-layer', '');
    observerCb?.([{attributeName: 'hidden-layers'}, {attributeName: 'solo-layer'}]);
    assert.strictEqual(meshes[0].visible, true);
    assert.strictEqual(meshes[2].visible, true);
    assert.strictEqual(meshes[3].visible, false);

    layersPlugin.onElementDisconnected?.(host);
  } finally {
    (globalThis as Record<string, unknown>).MutationObserver = prevMO;
    (globalThis as Record<string, unknown>).Node = prevNode;
  }
}

// 4. resolveSectionOffset unit & normalized parsing
{
  assert.deepStrictEqual(resolveSectionOffset(undefined, 0, 10), {
    meters: 5,
    normalized: 0.5,
  });
  assert.deepStrictEqual(resolveSectionOffset('0.25', 2, 10), {
    meters: 4,
    normalized: 0.25,
  });
  assert.deepStrictEqual(resolveSectionOffset('1.5m', 0, 6), {
    meters: 1.5,
    normalized: 0.25,
  });
  assert.deepStrictEqual(resolveSectionOffset('120cm', 0, 4), {
    meters: 1.2,
    normalized: 0.3,
  });
  assert.deepStrictEqual(resolveSectionOffset('500mm', 0, 2), {
    meters: 0.5,
    normalized: 0.25,
  });
  const ft = resolveSectionOffset('10ft', 0, 6.096);
  assert.ok(Math.abs(ft.meters - 3.048) < 1e-6);
  assert.ok(Math.abs(ft.normalized - 0.5) < 1e-6);
  assert.deepStrictEqual(resolveSectionOffset(3, 0, 6), {
    meters: 3,
    normalized: 0.5,
  });
}

// 5. SectionController programmatic API, attribute sync, and bounds re-resolution on model load
{
  const {host, attrs, events} = makeMockHost({
    'section-axis': 'y',
    'section-offset': '0.5',
  });
  const {viewer} = makeHouseFixture(host);
  // Start with placeholder bounds before model loads
  viewer.bounds = {min: [-1, -1, -1], max: [1, 1, 1], center: [0, 0, 0], radius: 1};
  host.viewer = viewer;

  sectionPlugin.onElementConnected?.(host);
  const el = host as unknown as SectionHostElement;
  assert.ok(el.sectionController instanceof SectionController);
  assert.strictEqual(attrs.get('section-plane'), 'y:0.0000');

  // Now real house loads with y in [0, 6] -> normalized 0.5 should re-resolve to 3.0m
  viewer.bounds = {min: [-4, 0, -3], max: [4, 6, 3], center: [0, 3, 0], radius: 5.5};
  sectionPlugin.onLoadModel?.(viewer);
  assert.strictEqual(attrs.get('section-plane'), 'y:3.0000');
  assert.deepStrictEqual(el.getSectionPlane?.(), {
    axis: 'y',
    offsetMeters: 3,
    normalized: 0.5,
  });

  // Programmatic cut in meters & clear
  el.setSectionPlane?.('-x', 2);
  assert.strictEqual(attrs.get('section-plane'), '-x:2.0000');
  assert.strictEqual(el.getSectionPlane?.()?.axis, '-x');
  assert.strictEqual(el.getSectionPlane?.()?.offsetMeters, 2);
  assert.strictEqual(events[events.length - 1]?.type, 'section-change');

  el.clearSectionPlane?.();
  assert.strictEqual(attrs.get('section-plane'), 'none');
  assert.strictEqual(el.getSectionPlane?.()?.axis, 'none');

  sectionPlugin.onElementDisconnected?.(host);
}

// 6. Both plugins coexist on the same host without conflict
{
  const {host, attrs} = makeMockHost({'section-plane': 'z:1.5'});
  const {viewer, meshes} = makeHouseFixture(host);
  host.viewer = viewer;

  layersPlugin.onElementConnected?.(host);
  sectionPlugin.onElementConnected?.(host);

  const layerHost = host as unknown as LayersHostElement;
  const secHost = host as unknown as SectionHostElement;
  assert.strictEqual(layerHost.getLayers?.().length, 3);
  assert.strictEqual(secHost.getSectionPlane?.()?.axis, 'z');
  assert.strictEqual(secHost.getSectionPlane?.()?.offsetMeters, 1.5);

  layerHost.soloLayer?.('Floor 1');
  secHost.setSectionPlane?.('y', '1.4m');
  assert.strictEqual(meshes[0].visible, true);
  assert.strictEqual(meshes[2].visible, false);
  assert.strictEqual(attrs.get('section-plane'), 'y:1.4000');

  layersPlugin.onElementDisconnected?.(host);
  sectionPlugin.onElementDisconnected?.(host);
}

{
  const d = parseLayersUiOptions('');
  assert.deepStrictEqual(d, {position: 'top-left', collapsed: false});
  assert.deepStrictEqual(parseLayersUiOptions('true'), {position: 'top-left', collapsed: false});
  assert.deepStrictEqual(parseLayersUiOptions('top-right collapsed'), {
    position: 'top-right',
    collapsed: true,
  });
  assert.deepStrictEqual(parseLayersUiOptions('Bottom-Left'), {
    position: 'bottom-left',
    collapsed: false,
  });
  console.log('   ✅ layers-ui position / collapsed tokens parse');
}

// Regression test: async MutationObserver must not loop infinitely when
// SectionController writes `section-plane` for `section-axis`.
(async () => {
  const prevNode = (globalThis as Record<string, unknown>).Node;
  const prevMO = (globalThis as Record<string, unknown>).MutationObserver;
  class FakeNode {}
  let observerCb: ((records: Array<{attributeName: string}>) => void) | null = null;
  let queued: Array<{attributeName: string}> = [];
  let flushScheduled = false;
  let observerCalls = 0;
  let setAttrCalls = 0;
  class FakeMutationObserver {
    constructor(cb: (records: Array<{attributeName: string}>) => void) {
      observerCb = cb;
    }
    observe() {}
    disconnect() {
      observerCb = null;
      queued = [];
    }
  }
  const notify = (attributeName: string) => {
    if (!observerCb) return;
    queued.push({attributeName});
    if (!flushScheduled) {
      flushScheduled = true;
      queueMicrotask(() => {
        flushScheduled = false;
        const batch = queued;
        queued = [];
        if (observerCb && batch.length > 0 && observerCalls < 20) {
          observerCalls++;
          observerCb(batch);
        }
      });
    }
  };
  (globalThis as Record<string, unknown>).Node = FakeNode;
  (globalThis as Record<string, unknown>).MutationObserver = FakeMutationObserver;
  try {
    const attrs = new Map<string, string>([['section-axis', 'y']]);
    const host = Object.assign(new FakeNode(), {
      viewer: {bounds: {min: [0, 0, 0], max: [0, 4, 0]}, render: () => {}},
      getAttribute: (k: string) => attrs.get(k) ?? null,
      setAttribute: (k: string, v: string) => {
        setAttrCalls++;
        attrs.set(k, String(v));
        notify(k);
      },
      hasAttribute: (k: string) => attrs.has(k),
      removeAttribute: (k: string) => {
        attrs.delete(k);
        notify(k);
      },
    });
    const ctrl = new SectionController(host as unknown as SectionHostElement);
    // Let several microtask turns drain; a re-entrancy loop would keep calling setAttribute.
    for (let i = 0; i < 10; i++) await Promise.resolve();
    assert.strictEqual(attrs.get('section-plane'), 'y:2.0000');
    assert.strictEqual(setAttrCalls, 1, `expected 1 setAttribute call, got ${setAttrCalls}`);
    assert.ok(observerCalls <= 1, `expected at most 1 observer flush, got ${observerCalls}`);

    // External attribute change must still propagate.
    attrs.set('section-axis', 'x');
    notify('section-axis');
    for (let i = 0; i < 10; i++) await Promise.resolve();
    assert.strictEqual(ctrl.getState().axis, 'x');
    assert.strictEqual(setAttrCalls, 2);

    ctrl.dispose();
    console.log('   ✅ SectionController async MutationObserver does not loop infinitely');
  } finally {
    if (prevNode === undefined) delete (globalThis as Record<string, unknown>).Node;
    else (globalThis as Record<string, unknown>).Node = prevNode;
    if (prevMO === undefined) delete (globalThis as Record<string, unknown>).MutationObserver;
    else (globalThis as Record<string, unknown>).MutationObserver = prevMO;
  }
  console.log('✅ All layers & section plugin tests passed!');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
