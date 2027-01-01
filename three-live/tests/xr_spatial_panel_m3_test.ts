/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 *
 * @fileoverview Milestone 3 stereoscopic WebXR SpatialPanel unit tests:
 * DOM-box Canvas 2D painter (2x HiDPI, rounded cards, buttons, sliders,
 * checkboxes, switches, images, inline SVGs, wrapped text, clipping, scrollbars,
 * hover reticle), full pointer/hover/slider-drag/scroll/thumbstick/cancel
 * raycast bridge, IDL dirty tracking, XRQuadLayer compositor upgrade + fallback,
 * and cross-platform `fitPanelHeightMeters` / `getPanelPose` parity.
 */

import {raycastGpuMeshes, XRInputManager} from '../src/xr/xr-input';
import {paintSpatialPanelDOM} from '../src/xr/xr-spatial-painter';
import {
  fitPanelHeightMeters,
  MAX_SPATIAL_SLOT_DIMENSION,
  XRSpatialSlotManager,
} from '../src/xr/xr-spatial-slot';
import {XRTraitSystem} from '../src/xr/xr-traits';

let passed = 0;
let failed = 0;

function assert(cond: unknown, msg: string): void {
  if (cond) {
    passed++;
    console.log(`   ✅ [PASS] ${msg}`);
  } else {
    failed++;
    console.error(`   ❌ [FAIL] ${msg}`);
  }
}

interface RecordedCall {
  op: string;
  args: any[];
  fillStyle?: string;
  strokeStyle?: string;
  globalAlpha?: number;
}

function makeMockCtx() {
  const calls: RecordedCall[] = [];
  const ctx: any = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    globalAlpha: 1,
    shadowColor: '',
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    _calls: calls,
    clearRect: (...args: any[]) => calls.push({op: 'clearRect', args}),
    beginPath: () => calls.push({op: 'beginPath', args: []}),
    closePath: () => calls.push({op: 'closePath', args: []}),
    rect: (...args: any[]) => calls.push({op: 'rect', args}),
    moveTo: (...args: any[]) => calls.push({op: 'moveTo', args}),
    lineTo: (...args: any[]) => calls.push({op: 'lineTo', args}),
    quadraticCurveTo: (...args: any[]) => calls.push({op: 'quadraticCurveTo', args}),
    arc: (...args: any[]) => calls.push({op: 'arc', args}),
    fill: () => calls.push({op: 'fill', args: [], fillStyle: ctx.fillStyle, globalAlpha: ctx.globalAlpha}),
    stroke: () => calls.push({op: 'stroke', args: [], strokeStyle: ctx.strokeStyle, globalAlpha: ctx.globalAlpha}),
    clip: () => calls.push({op: 'clip', args: []}),
    save: () => calls.push({op: 'save', args: []}),
    restore: () => calls.push({op: 'restore', args: []}),
    setTransform: (...args: any[]) => calls.push({op: 'setTransform', args}),
    fillText: (...args: any[]) => calls.push({op: 'fillText', args, fillStyle: ctx.fillStyle}),
    drawImage: (...args: any[]) => calls.push({op: 'drawImage', args}),
    measureText: (txt: string) => ({width: String(txt).length * 7}),
  };
  return ctx;
}

function makeMockEl(opts: {
  tagName: string;
  rect?: {left: number; top: number; width: number; height: number};
  style?: Record<string, string>;
  attrs?: Record<string, string>;
  type?: string;
  value?: string;
  min?: string;
  max?: string;
  step?: string;
  checked?: boolean;
  scrollHeight?: number;
  clientHeight?: number;
  scrollTop?: number;
  complete?: boolean;
  naturalWidth?: number;
  outerHTML?: string;
  children?: any[];
  text?: string;
}) {
  const attrs = new Map<string, string>(Object.entries(opts.attrs || {}));
  const listeners = new Map<string, Array<(e: any) => void>>();
  const events: string[] = [];
  let clicks = 0;

  const childNodes: any[] = [];
  if (opts.text) {
    childNodes.push({nodeType: 3, nodeValue: opts.text});
  }
  for (const c of opts.children || []) {
    childNodes.push(c);
  }

  const el: any = {
    nodeType: 1,
    tagName: opts.tagName.toUpperCase(),
    style: opts.style || {},
    type: opts.type || '',
    value: opts.value ?? '',
    min: opts.min ?? '',
    max: opts.max ?? '',
    step: opts.step ?? '',
    checked: Boolean(opts.checked),
    scrollHeight: opts.scrollHeight ?? (opts.rect?.height || 0),
    clientHeight: opts.clientHeight ?? (opts.rect?.height || 0),
    scrollTop: opts.scrollTop ?? 0,
    complete: opts.complete ?? false,
    naturalWidth: opts.naturalWidth ?? 0,
    outerHTML: opts.outerHTML ?? '',
    hidden: false,
    disabled: false,
    childNodes,
    get children() {
      return childNodes.filter((n) => n.nodeType === 1);
    },
    get textContent() {
      return childNodes
        .map((n) => (n.nodeType === 3 ? n.nodeValue : n.textContent || ''))
        .join('\n');
    },
    _events: events,
    get _clicks() {
      return clicks;
    },
    get _listenerCount() {
      let total = 0;
      for (const arr of listeners.values()) total += arr.length;
      return total;
    },
    getAttribute: (k: string) => (attrs.has(k) ? attrs.get(k)! : null),
    hasAttribute: (k: string) => attrs.has(k),
    setAttribute: (k: string, v: string) => attrs.set(k, String(v)),
    getBoundingClientRect: () =>
      opts.rect || {left: 0, top: 0, width: 0, height: 0},
    addEventListener: (t: string, fn: (e: any) => void) => {
      if (!listeners.has(t)) listeners.set(t, []);
      listeners.get(t)!.push(fn);
    },
    removeEventListener: (t: string, fn: (e: any) => void) => {
      const list = listeners.get(t);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatchEvent: (ev: any) => {
      events.push(ev?.type || String(ev));
      for (const fn of listeners.get(ev?.type) || []) fn(ev);
      return true;
    },
    click: () => {
      clicks++;
      if (el.tagName === 'INPUT' && el.type === 'checkbox') {
        el.checked = !el.checked;
      }
      events.push('click');
    },
    querySelectorAll: (selector: string) => {
      const out: any[] = [];
      const wantAll = selector.trim() === '*';
      const wantControls = selector.includes('input') && selector.includes('select');
      const walk = (node: any) => {
        for (const c of node.childNodes || []) {
          if (c.nodeType !== 1) continue;
          if (wantAll) {
            out.push(c);
          } else if (wantControls) {
            const tag = c.tagName;
            const role = c.getAttribute('role') || '';
            const matches =
              tag === 'BUTTON' ||
              tag === 'INPUT' ||
              tag === 'SELECT' ||
              tag === 'TEXTAREA' ||
              tag === 'A' ||
              role === 'button' ||
              role === 'slider' ||
              role === 'switch' ||
              c.hasAttribute('data-xr-action');
            if (matches) out.push(c);
          }
          walk(c);
        }
      };
      walk(el);
      return out;
    },
  };
  return el;
}

console.log('=== Running Milestone 3 WebXR SpatialPanel Tests ===');

// 1. Cross-platform fitPanelHeightMeters parity
{
  assert(
    Math.abs(fitPanelHeightMeters(0.48, 0.6, 480, 240) - 0.24) < 1e-5 &&
      Math.abs(fitPanelHeightMeters(0.48, 0.6, 400, 1200) - 0.6) < 1e-5 &&
      Math.abs(fitPanelHeightMeters(0.48, 0.6, 480, 10) - 0.05) < 1e-5 &&
      Math.abs(fitPanelHeightMeters(0.48, 0.6, 0, 200) - 0.6) < 1e-5,
    'fitPanelHeightMeters computes aspect-fitted height and clamps to [0.05, maxHeightMeters]',
  );
}

// 2. DOM-box Canvas 2D painter: cards, wrapped text, buttons + hover/active, sliders, checkboxes, switches, images, clipping, scrollbar, hover reticle
{
  const titleEl = makeMockEl({
    tagName: 'div',
    rect: {left: 16, top: 14, width: 220, height: 42},
    style: {color: '#f8fafc', fontSize: '16px', fontWeight: '600'},
    text: 'Room Lighting Controls Panel Title That Wraps Cleanly Across Lines',
  });
  const btnEl = makeMockEl({
    tagName: 'button',
    rect: {left: 16, top: 64, width: 120, height: 36},
    style: {backgroundColor: '#1e293b', borderRadius: '10px', borderWidth: '1px', borderColor: '#64748b', color: '#ffffff'},
    text: 'Apply Sunset',
  });
  const sliderEl = makeMockEl({
    tagName: 'input',
    type: 'range',
    min: '0',
    max: '2',
    step: '0.1',
    value: '1.5',
    rect: {left: 16, top: 112, width: 240, height: 24},
    style: {accentColor: '#38bdf8'},
  });
  const checkboxEl = makeMockEl({
    tagName: 'input',
    type: 'checkbox',
    checked: true,
    rect: {left: 16, top: 148, width: 20, height: 20},
    style: {accentColor: '#22c55e'},
  });
  const switchEl = makeMockEl({
    tagName: 'button',
    attrs: {role: 'switch', 'aria-checked': 'true'},
    rect: {left: 48, top: 146, width: 44, height: 24},
    style: {accentColor: '#38bdf8'},
  });
  const imgEl = makeMockEl({
    tagName: 'img',
    complete: true,
    naturalWidth: 64,
    rect: {left: 268, top: 16, width: 48, height: 48},
    style: {borderRadius: '8px'},
  });
  const scrollBox = makeMockEl({
    tagName: 'div',
    rect: {left: 16, top: 180, width: 300, height: 80},
    style: {overflowY: 'auto', backgroundColor: 'rgba(15,23,42,0.6)', borderRadius: '8px'},
    scrollHeight: 240,
    clientHeight: 80,
    scrollTop: 60,
    children: [
      makeMockEl({
        tagName: 'div',
        rect: {left: 24, top: 188, width: 260, height: 20},
        text: 'Scrollable row 1',
      }),
    ],
  });
  const rootEl = makeMockEl({
    tagName: 'div',
    rect: {left: 0, top: 0, width: 340, height: 280},
    style: {
      backgroundColor: 'rgba(15, 23, 42, 0.94)',
      borderRadius: '16px',
      borderWidth: '1px',
      borderColor: 'rgba(148, 163, 184, 0.35)',
      boxShadow: '0px 8px 24px rgba(0, 0, 0, 0.45)',
    },
    children: [titleEl, btnEl, sliderEl, checkboxEl, switchEl, imgEl, scrollBox],
  });

  const ctx = makeMockCtx();
  const painted = paintSpatialPanelDOM(ctx, rootEl, 340, 280, {
    hoveredElement: btnEl,
    activeElement: null,
    hoverUV: [0.25, 0.7],
  });
  const textCalls = ctx._calls.filter((c: RecordedCall) => c.op === 'fillText');
  const arcCalls = ctx._calls.filter((c: RecordedCall) => c.op === 'arc');
  const clipCalls = ctx._calls.filter((c: RecordedCall) => c.op === 'clip');
  const drawImgCalls = ctx._calls.filter((c: RecordedCall) => c.op === 'drawImage');
  const hoverRingStroke = ctx._calls.some(
    (c: RecordedCall) => c.op === 'stroke' && c.strokeStyle === 'rgba(125, 211, 252, 0.72)',
  );
  const scrollbarFill = ctx._calls.some(
    (c: RecordedCall) => c.op === 'fill' && c.fillStyle === 'rgba(148, 163, 184, 0.52)',
  );

  assert(
    painted >= 8 &&
      textCalls.length >= 4 && // wrapped title lines + button text + row text
      arcCalls.length >= 4 && // slider thumb + switch knob + hover reticle halo/dot
      clipCalls.length >= 2 && // rounded img clip + scrollBox overflow clip
      drawImgCalls.length === 1 &&
      hoverRingStroke &&
      scrollbarFill,
    'DOM-box painter renders rounded card, wrapped text, hover ring, slider, checkbox, switch, image, clipping, scrollbar, and reticle',
  );
}

// 3. 2x HiDPI backing resolution (capped at 2048) + IDL control fingerprint dirty detection + listener cleanup
{
  const createdCanvases: any[] = [];
  const prevDoc = (globalThis as any).document;
  (globalThis as any).document = {
    createElement: (tag: string) => {
      const ctx = makeMockCtx();
      const c = {tag, width: 0, height: 0, getContext: () => ctx, _ctx: ctx};
      createdCanvases.push(c);
      return c;
    },
  };
  try {
    const slider = makeMockEl({
      tagName: 'input',
      type: 'range',
      min: '0',
      max: '10',
      step: '1',
      value: '2',
      rect: {left: 20, top: 20, width: 200, height: 24},
    });
    const root = makeMockEl({
      tagName: 'div',
      rect: {left: 0, top: 0, width: 420, height: 240},
      children: [slider],
    });
    const mgr = new XRSpatialSlotManager();
    const viewer: any = {meshes: [], gl: undefined, requestRender() {}};
    const handle = mgr.mountPanel(
      {id: 'hidpi', anchor: {kind: 'world', position: [0, 1.4, -1]}, widthMeters: 0.42},
      root,
      viewer,
    );
    const entry = mgr.getPanel('hidpi')!;
    assert(
      entry.canvas?.width === 840 && entry.canvas?.height === 480,
      '2x HiDPI rasterizer scales 420x240 CSS panel to 840x480 backing canvas',
    );
    // Large CSS panel caps cleanly at MAX_SPATIAL_SLOT_DIMENSION (2048) while preserving aspect ratio.
    const hugeRoot = makeMockEl({
      tagName: 'div',
      rect: {left: 0, top: 0, width: 1600, height: 800},
      children: [],
    });
    mgr.mountPanel(
      {id: 'huge', anchor: {kind: 'world', position: [0, 1.4, -1]}, widthMeters: 1.6, maxHeightMeters: 1.0},
      hugeRoot,
      viewer,
    );
    const hugeEntry = mgr.getPanel('huge')!;
    assert(
      hugeEntry.canvas?.width === MAX_SPATIAL_SLOT_DIMENSION &&
        hugeEntry.canvas?.height === 1024,
      '2x HiDPI rasterizer caps backing canvas at 2048px while preserving aspect ratio',
    );

    // Sync once so fingerprint is recorded, then mutate IDL `.value` directly (no MutationObserver).
    mgr.syncSlots({querySelectorAll: () => []}, viewer);
    assert(entry.dirty === false, 'Clean panel stays clean after syncSlots');
    slider.value = '8';
    assert(
      mgr.hasDynamicWork() && entry.dirty === true,
      'IDL property change on <input type="range">.value triggers repaint automatically',
    );

    // Unmount cleans up DOM listeners cleanly (zero leaks).
    assert(root._listenerCount === 3, 'Mounted panel attaches capture listeners for input, change, scroll');
    handle.unmount();
    assert(root._listenerCount === 0, 'Unmounting panel removes all DOM event listeners cleanly');
    mgr.dispose();
  } finally {
    (globalThis as any).document = prevDoc;
  }
}

// 4. Full XRInputManager -> XRSpatialSlotManager pointer, hover, slider drag, scroll drag, thumbstick scroll, grab separation, and pointercancel
{
  const traits = new XRTraitSystem();
  const mgr = new XRSpatialSlotManager();
  const inputMgr = new XRInputManager(
    {dispatchEvent() {}},
    traits,
    (hit, type, ctx) => mgr.handlePointerInteraction(hit, type, ctx).captured,
  );

  const btn = makeMockEl({
    tagName: 'button',
    rect: {left: 20, top: 20, width: 160, height: 60}, // u in [0.05..0.45], y in [20..80] (v in [0.6..0.9])
    text: 'Toggle',
  });
  const slider = makeMockEl({
    tagName: 'input',
    type: 'range',
    min: '0',
    max: '2',
    step: '0.1',
    value: '0.5',
    rect: {left: 40, top: 100, width: 320, height: 40}, // x in [40..360], y in [100..140] (v in [0.3..0.5])
  });
  const innerScroll = makeMockEl({
    tagName: 'div',
    rect: {left: 20, top: 145, width: 360, height: 50}, // y in [145..195] (v in [0.025..0.275])
    style: {overflowY: 'auto'},
    scrollHeight: 300,
    clientHeight: 50,
    scrollTop: 0,
  });
  const root = makeMockEl({
    tagName: 'div',
    rect: {left: 0, top: 0, width: 400, height: 200},
    children: [btn, slider, innerScroll],
  });

  const viewer: any = {meshes: [], gl: undefined, requestRender() {}};
  // Mount panel centered at (0, 1.5, -1), width=0.8m, height=0.4m (halfW=0.4, halfH=0.2)
  // So x in [-0.4, +0.4] -> u in [0, 1]; y in [1.3, 1.7] -> v in [0, 1] (localY = (1-v)*200)
  mgr.mountPanel(
    {
      id: 'ctrl',
      anchor: {kind: 'world', position: [0, 1.5, -1]},
      widthMeters: 0.8,
      maxHeightMeters: 0.4,
      billboard: 'none',
      movable: true,
    },
    root,
    viewer,
  );
  const entry = mgr.getPanel('ctrl')!;

  // 4a. Hover over button: sets hoveredElement, hoverUV, dispatches pointerenter/pointermove
  // Button center: localX=100 (u=0.25 => worldX = -0.2), localY=50 (v=0.75 => worldY = 1.6)
  inputMgr.triggerSyntheticHover('right', viewer, [-0.2, 1.6, 0], [0, 0, -1]);
  assert(
    entry.hoveredElement === btn &&
      entry.hoverUV !== null &&
      Math.abs(entry.hoverUV![0] - 0.25) < 1e-3 &&
      btn._events.includes('pointerenter') &&
      btn._events.includes('pointermove'),
    'XR hover sets hoveredElement, hoverUV, and dispatches pointerenter/pointermove',
  );

  // 4b. Hover leave clears hover state and dispatches pointerleave
  inputMgr.triggerSyntheticHover('right', viewer, [5, 5, 0], [0, 0, -1]);
  assert(
    entry.hoveredElement === null &&
      entry.hoverUV === null &&
      btn._events.includes('pointerleave'),
    'Hover leaving panel clears hoveredElement/hoverUV and dispatches pointerleave',
  );

  // 4c. Pressing & dragging slider captures interaction (does NOT grab movable panel!) and updates .value + emits input & change
  // Slider center Y: localY=120 => v=0.4 => worldY = 1.5 + (0.4 - 0.5)*0.4 = 1.46
  // Start at localX=200 (mid slider => t=0.5 => val=1.0): u=0.5 => worldX=0
  inputMgr.triggerSyntheticSelect('start', 'right', viewer, [0, 1.46, 0], [0, 0, -1]);
  assert(
    !traits.isGrabbing(entry.meshGpu) &&
      entry.activeElement === slider &&
      slider.value === '1' &&
      slider._events.includes('input'),
    'Pressing <input type="range"> captures drag (no movable panel grab) and updates value with input event',
  );
  // Drag past right edge of panel (worldX=+0.6 > +0.4) -> plane projection clamps cleanly to max (2)!
  inputMgr.triggerSyntheticSelect('move', 'right', viewer, [0.6, 1.46, 0], [0, 0, -1]);
  assert(
    slider.value === '2',
    'Dragging slider past panel edge projects onto panel plane and clamps cleanly to max',
  );
  inputMgr.triggerSyntheticSelect('end', 'right', viewer, [0.6, 1.46, 0], [0, 0, -1]);
  assert(
    entry.activeElement === null && slider._events.includes('change'),
    'Releasing slider clears activeElement and dispatches change event',
  );

  // 4d. Clicking button fires pointerdown -> pointerup -> click without grabbing movable panel
  inputMgr.triggerSyntheticSelect('start', 'right', viewer, [-0.2, 1.6, 0], [0, 0, -1]);
  assert(!traits.isGrabbing(entry.meshGpu), 'Pressing button does not grab movable panel');
  inputMgr.triggerSyntheticSelect('end', 'right', viewer, [-0.2, 1.6, 0], [0, 0, -1]);
  assert(btn._clicks === 1, 'Releasing button triggers click()');

  // 4e. Pressing non-interactive panel chrome on movable panel DOES start grab!
  // Chrome top-right corner: localX=380 (u=0.95 => worldX=+0.36), localY=10 (v=0.95 => worldY=1.68)
  inputMgr.triggerSyntheticSelect('start', 'right', viewer, [0.36, 1.68, 0], [0, 0, -1]);
  assert(
    traits.isGrabbing(entry.meshGpu),
    'Pressing non-interactive chrome on movable panel starts panel grab',
  );
  inputMgr.triggerSyntheticSelect('end', 'right', viewer, [0.36, 1.68, 0], [0, 0, -1]);

  // 4f. Scroll container vertical drag + thumbstick scroll
  // Scroll container center: localY=170 (v=0.15 => worldY=1.36)
  inputMgr.triggerSyntheticHover('right', viewer, [0, 1.36, 0], [0, 0, -1], 1.0, 0.1);
  assert(
    innerScroll.scrollTop > 30 && innerScroll._events.includes('scroll'),
    'Thumbstick Y while hovering scrollable container scrolls scrollTop and emits scroll',
  );
  const topAfterStick = innerScroll.scrollTop;
  // Drag upwards (localY decreases from 180 -> 150, dy=-30 => scrollTop += 30)
  // localY=180 => v=0.10 => worldY=1.34; localY=150 => v=0.25 => worldY=1.40
  inputMgr.triggerSyntheticSelect('start', 'right', viewer, [0, 1.34, 0], [0, 0, -1]);
  inputMgr.triggerSyntheticSelect('move', 'right', viewer, [0, 1.40, 0], [0, 0, -1]);
  inputMgr.triggerSyntheticSelect('end', 'right', viewer, [0, 1.40, 0], [0, 0, -1]);
  assert(
    innerScroll.scrollTop > topAfterStick + 20,
    'Vertical pointer drag over scrollable container updates scrollTop smoothly',
  );

  // 4g. Tracking loss (pointercancel) clears active press without firing click
  const clicksBeforeCancel = btn._clicks;
  inputMgr.triggerSyntheticSelect('start', 'right', viewer, [-0.2, 1.6, 0], [0, 0, -1]);
  inputMgr.cancelHandSelect(viewer, 'right', 'tracking-lost');
  assert(
    entry.activeElement === null &&
      btn._clicks === clicksBeforeCancel &&
      btn._events.includes('pointercancel'),
    'cancelHandSelect dispatches pointercancel and suppresses spurious click',
  );

  // 4h. getPanelPose returns current model-local position & quaternion
  const pose = mgr.getPanelPose('ctrl');
  assert(
    pose !== null &&
      Math.abs(pose.position[1] - 1.5) < 1e-4 &&
      Math.abs(pose.position[2] - -1) < 1e-4 &&
      Math.abs(pose.quaternion[3] - 1) < 1e-4 &&
      mgr.getPanelPose('missing') === null,
    'getPanelPose exposes current panel position and quaternion',
  );
  mgr.dispose();
}

// 5. XRQuadLayer compositor upgrade, W3C half-extent sizing, flipY restoration, and graceful fallback
{
  const prevBinding = (globalThis as any).XRWebGLBinding;
  const prevRigid = (globalThis as any).XRRigidTransform;
  const prevDoc = (globalThis as any).document;

  const createdLayers: any[] = [];
  const renderStateUpdates: any[] = [];
  const pixelStoreOps: Array<[number, boolean]> = [];
  let texSubImageCalls = 0;

  class MockRigidTransform {
    constructor(public position: any, public orientation: any) {}
  }
  class MockXRWebGLBinding {
    constructor(public session: any, public gl: any) {}
    createQuadLayer(init: any) {
      const layer = {
        ...init,
        needsRedraw: true,
        destroyed: false,
        transform: null,
        destroy() {
          this.destroyed = true;
        },
      };
      createdLayers.push(layer);
      return layer;
    }
    getSubImage(layer: any) {
      return {
        colorTexture: {id: 'quad-tex'},
        viewport: {x: 0, y: 0, width: layer.viewPixelWidth, height: layer.viewPixelHeight},
      };
    }
  }

  (globalThis as any).XRRigidTransform = MockRigidTransform;
  (globalThis as any).XRWebGLBinding = MockXRWebGLBinding;
  (globalThis as any).document = {
    createElement: () => ({width: 0, height: 0, getContext: () => makeMockCtx()}),
  };

  try {
    const gl: any = {
      TEXTURE_2D: 0x0de1,
      RGBA: 0x1908,
      UNSIGNED_BYTE: 0x1401,
      UNPACK_FLIP_Y_WEBGL: 0x9240,
      getParameter: () => false,
      pixelStorei: (pname: number, val: boolean) => pixelStoreOps.push([pname, val]),
      bindTexture: () => {},
      texSubImage2D: () => {
        texSubImageCalls++;
      },
    };
    const baseLayer = {name: 'projection-base'};
    const session: any = {
      renderState: {baseLayer, layers: [baseLayer]},
      updateRenderState(patch: any) {
        renderStateUpdates.push(patch);
        if (patch.layers) this.renderState.layers = patch.layers;
      },
    };
    const viewer: any = {meshes: [], gl, isWebGPURenderer: false, requestRender() {}};
    const root = makeMockEl({
      tagName: 'div',
      rect: {left: 0, top: 0, width: 400, height: 200},
      text: 'Sharp Quad Layer',
    });

    const mgr = new XRSpatialSlotManager();
    const handle = mgr.mountPanel(
      {
        id: 'sharp',
        anchor: {kind: 'world', position: [0.5, 1.4, -1.2]},
        widthMeters: 0.6,
        maxHeightMeters: 0.3,
        billboard: 'none',
      },
      root,
      viewer,
    );
    const entry = mgr.getPanel('sharp')!;

    const active1 = mgr.syncQuadLayers(viewer, session, {}, {name: 'local'});
    const quadRaycastHit = raycastGpuMeshes(viewer.meshes, [0.5, 1.4, 0], [0, 0, -1]);
    assert(
      active1 === true &&
        createdLayers.length === 1 &&
        Math.abs(createdLayers[0].width - 0.3) < 1e-4 && // W3C half-width = 0.5 * 0.6m
        Math.abs(createdLayers[0].height - 0.15) < 1e-4 && // W3C half-height = 0.5 * 0.3m
        entry.meshGpu.renderViaQuadLayer === true &&
        entry.meshGpu.visible === false && // hides duplicate Three.js quad cleanly
        quadRaycastHit?.mesh === entry.meshGpu && // still raycastable for XR pointer interaction!
        renderStateUpdates.length === 1 &&
        session.renderState.layers.length === 2 &&
        texSubImageCalls === 1 &&
        pixelStoreOps.length === 2 &&
        pixelStoreOps[0][1] === true &&
        pixelStoreOps[1][1] === false,
      'XRQuadLayer creates half-extent compositor layer, uploads with flipY save/restore, hides duplicate quad, and stays raycastable',
    );

    // Second frame with no dirty/layer changes avoids redundant updateRenderState and texture uploads.
    createdLayers[0].needsRedraw = false;
    mgr.syncQuadLayers(viewer, session, {}, {name: 'local'});
    assert(
      renderStateUpdates.length === 1 && texSubImageCalls === 1,
      'Steady-state XRQuadLayer frame skips redundant updateRenderState and texture uploads',
    );

    // Unmounting destroys the quad layer and restores baseLayer only.
    handle.unmount();
    assert(
      createdLayers[0].destroyed === true &&
        session.renderState.layers.length === 1 &&
        session.renderState.layers[0] === baseLayer,
      'Unmounting XRQuadLayer panel destroys layer and restores base renderState layers',
    );

    // WebGPU viewer gracefully skips XRQuadLayer and keeps Three.js quad active.
    const webgpuViewer = {...viewer, isWebGPURenderer: true, meshes: [] as any[]};
    mgr.mountPanel(
      {id: 'wgpu', anchor: {kind: 'world', position: [0, 1.4, -1]}, widthMeters: 0.4},
      root,
      webgpuViewer,
    );
    const wgpuActive = mgr.syncQuadLayers(webgpuViewer, session, {}, {name: 'local'});
    assert(
      wgpuActive === false && !mgr.getPanel('wgpu')!.meshGpu.renderViaQuadLayer,
      'WebGPU renderer gracefully falls back to Three.js CanvasTexture quad',
    );
    mgr.dispose();
  } finally {
    (globalThis as any).XRWebGLBinding = prevBinding;
    (globalThis as any).XRRigidTransform = prevRigid;
    (globalThis as any).document = prevDoc;
  }
}

console.log(`\n🏆 Milestone 3 WebXR SpatialPanel Tests: ${passed} Passed, ${failed} Failed.`);
if (failed > 0) process.exit(1);
