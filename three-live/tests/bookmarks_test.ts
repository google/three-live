/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import * as assert from 'assert';
import {THREE} from '../src/three-author';
import {auditSceneForLowering, sceneToGLB} from '../src/three-convert';
import {parseGLB} from '../src/glb-utils';
import {
  bookmarksPlugin,
  bookmarkToOrbitPose,
  extractBookmarks,
  MAX_BOOKMARKS,
  normalizeBookmark,
  type BookmarksHostElement,
} from '../src/plugins/bookmarks';

// tslint:disable:no-any Mock DOM/viewer harness for unit tests.

let passed = 0;
let failed = 0;
function check(cond: boolean, msg: string): void {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error('FAIL:', msg);
  }
}

function makeEl(tag = 'div'): any {
  const attrs = new Map<string, string>();
  const listeners = new Map<string, Set<(...a: any[]) => void>>();
  const cssVars = new Map<string, string>();
  const el: any = {
    tagName: tag.toUpperCase(),
    children: [] as any[],
    parentElement: null as any,
    textContent: '',
    style: {
      cssText: '',
      setProperty(k: string, v: string) { cssVars.set(k, v); },
      removeProperty(k: string) { cssVars.delete(k); },
      getPropertyValue(k: string) { return cssVars.get(k) ?? ''; },
    },
    _attrs: attrs,
    _listeners: listeners,
    _cssVars: cssVars,
    get firstChild() { return el.children[0] ?? null; },
    setAttribute(k: string, v: string) { attrs.set(k, String(v)); },
    getAttribute(k: string) { return attrs.has(k) ? attrs.get(k)! : null; },
    hasAttribute(k: string) { return attrs.has(k); },
    removeAttribute(k: string) { attrs.delete(k); },
    appendChild(child: any) {
      if (child.parentElement) child.parentElement.removeChild(child);
      child.parentElement = el;
      el.children.push(child);
      return child;
    },
    removeChild(child: any) {
      const i = el.children.indexOf(child);
      if (i >= 0) el.children.splice(i, 1);
      child.parentElement = null;
      return child;
    },
    remove() {
      if (el.parentElement) el.parentElement.removeChild(el);
    },
    contains(node: any): boolean {
      if (node === el) return true;
      return el.children.some((c: any) => c.contains?.(node));
    },
    addEventListener(t: string, fn: any) {
      if (!listeners.has(t)) listeners.set(t, new Set());
      listeners.get(t)!.add(fn);
    },
    removeEventListener(t: string, fn: any) {
      listeners.get(t)?.delete(fn);
    },
    dispatchEvent(ev: any) {
      for (const fn of [...(listeners.get(ev.type) ?? [])]) fn(ev);
      return true;
    },
  };
  return el;
}

function makeViewer(gltf?: any): any {
  const calls: string[] = [];
  let target: [number, number, number] = [0, 0, 0];
  let thetaDeg = 0;
  let phiDeg = 90;
  let dist = 5;
  let fov = 45;
  let lensShift = 0;
  return {
    gltf,
    calls,
    get state() { return {target, thetaDeg, phiDeg, dist, fov, lensShift}; },
    setTarget(x: number, y: number, z: number) { target = [x, y, z]; calls.push('setTarget'); },
    setCamera(t: number, p: number, d: number) { thetaDeg = t; phiDeg = p; dist = d; calls.push('setCamera'); },
    jumpCameraToGoal() { calls.push('jump'); },
    requestRender() { calls.push('render'); },
    setFieldOfView(f: number) { fov = f; calls.push('fov'); },
    getFieldOfView() { return fov; },
    setCameraLensShift(s: number) { lensShift = s; calls.push('lensShift'); },
    getCameraOrbit() { return {theta: (thetaDeg * Math.PI) / 180, phi: (phiDeg * Math.PI) / 180, radius: dist}; },
    getCameraTarget() { return {x: target[0], y: target[1], z: target[2]}; },
  };
}

// 1. normalizeBookmark & extractBookmarks strict schema
{
  const ok = normalizeBookmark({name: '  Overview  ', eye: [1, 2, 3], target: [0, 0, 0], fovDeg: 35, lensShift: 0.1});
  check(
    ok !== null && ok.name === 'Overview' && ok.mode === 'orbit' && ok.eye[1] === 2 && ok.fovDeg === 35,
    'normalizeBookmark trims name, defaults mode to orbit, preserves exact eye',
  );
  const walk = normalizeBookmark({name: 'Room', mode: 'WALK', eye: [0, 1.3, 2], pitchDeg: 120, eyeHeight: 9});
  check(
    walk !== null && walk.mode === 'walk' && walk.pitchDeg === 85 && walk.eyeHeight === 4.0,
    'normalizeBookmark lowercases mode and clamps pitchDeg/eyeHeight',
  );
  check(normalizeBookmark({name: 'BadMode', mode: 'teleport', eye: [0, 1, 2]}) === null, 'rejects invalid mode');
  check(normalizeBookmark({name: 'LegacyPos', position: [0, 0, 2]}) === null, 'rejects legacy position without eye');
  check(normalizeBookmark({name: 'LegacyEye', eyePosition: [0, 1.65, 2]}) === null, 'rejects legacy eyePosition without eye');
  check(normalizeBookmark({name: 'NaNEye', eye: [NaN, 0, 0]}) === null, 'rejects non-finite eye');
  check(normalizeBookmark({name: '   ', eye: [0, 0, 0]}) === null, 'rejects empty name');
  check(normalizeBookmark({name: 'BadTarget', eye: [0, 0, 1], target: [1, 2]}) === null, 'rejects malformed target');
  check(normalizeBookmark({name: 'Vec4Eye', eye: [0, 0, 1, 1] as any}) === null, 'rejects 4-element eye');
  check(normalizeBookmark({name: 'Vec4Target', eye: [0, 0, 1], target: [1, 2, 3, 4] as any}) === null, 'rejects 4-element target');

  const rawGltf = {
    scene: 0,
    asset: {extras: {bookmarks: [{name: 'AssetLegacy', eye: [0, 0, 1]}]}},
    scenes: [{
      extras: {
        bookmarks: [{name: 'SceneLegacy', eye: [0, 0, 1]}],
        threeLive: {
          bookmarks: [
            {name: 'First', eye: [0, 1, 5]},
            {name: 'first', eye: [9, 9, 9]},
            {name: 'Second', mode: 'walk', eye: [1, 1.4, 2]},
          ],
        },
      },
    }],
    nodes: [{name: 'N', extras: {bookmark: {name: 'NodeLegacy', eye: [0, 0, 1]}}}],
  };
  const extracted = extractBookmarks(rawGltf);
  check(
    extracted.length === 2 && extracted[0].name === 'First' && extracted[0].eye[0] === 0 && extracted[1].mode === 'walk',
    `extractBookmarks reads strictly scenes[i].extras.threeLive.bookmarks & deduplicates case-insensitively (${JSON.stringify(extracted)})`,
  );

  const many = Array.from({length: 80}, (_, i) => ({name: `V${i}`, eye: [i, 1, 0]}));
  check(
    extractBookmarks({scenes: [{extras: {threeLive: {bookmarks: many}}}]}).length === MAX_BOOKMARKS,
    `extractBookmarks caps at ${MAX_BOOKMARKS}`,
  );
}

// 2. bookmarkToOrbitPose spherical coordinate math
{
  const p0 = bookmarkToOrbitPose({eye: [0, 0, 5], target: [0, 0, 0]});
  check(
    Math.abs(p0.thetaDeg) < 1e-6 && Math.abs(p0.phiDeg - 90) < 1e-6 && Math.abs(p0.distance - 5) < 1e-6,
    `eye +Z -> theta=0, phi=90, d=5 (${JSON.stringify(p0)})`,
  );
  const pTop = bookmarkToOrbitPose({eye: [0, 10, 0], target: [0, 0, 0]});
  check(Math.abs(pTop.phiDeg) < 1e-6 && Math.abs(pTop.distance - 10) < 1e-6, `eye +Y -> phi=0 (${JSON.stringify(pTop)})`);
  const pYaw = bookmarkToOrbitPose({eye: [0, 0, 0], yawDeg: 90, pitchDeg: 0});
  check(
    Math.abs(pYaw.target[0] - -1) < 1e-6 && Math.abs(pYaw.thetaDeg - 90) < 1e-6,
    `yawDeg=90 derives target -X & theta=90 (${JSON.stringify(pYaw)})`,
  );
}

// 3. sceneToGLB round-trip & auditSceneForLowering TL201/TL202 diagnostics
{
  const scene = new THREE.Scene();
  scene.add(new THREE.Mesh(new THREE.BoxGeometry(2, 1, 2), new THREE.MeshStandardMaterial()));
  (scene.userData as any).threeLive = {
    title: 'Test',
    bookmarks: [
      {name: 'Ext', mode: 'orbit', eye: [4, 2, 6], target: [0, 0, 0], fovDeg: 40},
      {name: 'Room', mode: 'walk', eye: [0, 1.35, 2], target: [0, 1.35, -1]},
    ],
  };
  const diags = auditSceneForLowering(scene).filter((d) => d.code === 'TL201' || d.code === 'TL202');
  check(diags.length === 0, `valid threeLive.bookmarks emit 0 TL201/TL202 (${JSON.stringify(diags)})`);
  const glb = parseGLB(sceneToGLB(scene));
  const outBms = glb.gltf.scenes?.[0]?.extras?.threeLive?.bookmarks;
  check(
    Array.isArray(outBms) && outBms.length === 2 && outBms[1].eye[1] === 1.35 && outBms[1].position === undefined,
    `sceneToGLB exports exact eye into scenes[0].extras.threeLive.bookmarks (${JSON.stringify(outBms)})`,
  );

  const bad = new THREE.Scene();
  bad.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()));
  (bad.userData as any).threeLive = {
    bookmarks: [
      {name: 'Bad1', eye: [0, 1, 2], lookAt: [0, 0, 0]},
      {name: 'Bad2', position: [0, 0, 2], yawDeg: 0},
      {name: 'Bad3', eye: [0, 1, 2], mode: 'warp', target: [0, 0, 0]},
    ],
  };
  const badDiags = auditSceneForLowering(bad);
  check(badDiags.some((d) => d.code === 'TL201' && d.message.includes('lookAt')), 'TL201 on lookAt');
  check(badDiags.some((d) => d.code === 'TL202' && d.message.includes("omits 'target' and 'yawDeg'")), 'TL202 on missing look');
  check(badDiags.some((d) => d.code === 'TL202' && d.message.includes("missing or invalid 'eye'")), 'TL202 on missing eye');
  check(badDiags.some((d) => d.code === 'TL202' && d.message.includes("invalid 'mode'")), 'TL202 on invalid mode');
}

// 4. Controller: orbit/walk/fly dispatch, cross-mode ordering, lazy walkthrough load, next/prev, [/], UI popover
{
  const origDoc = (globalThis as any).document;
  const origWin = (globalThis as any).window;
  const docEl = makeEl('document');
  const winEl = makeEl('window');
  const bodyEl = makeEl('body');
  docEl.body = bodyEl;
  docEl.activeElement = bodyEl;
  docEl.createElement = (t: string) => makeEl(t);
  (globalThis as any).document = docEl;
  (globalThis as any).window = winEl;

  try {
    const gltf = {
      scenes: [{
        extras: {
          threeLive: {
            bookmarks: [
              {name: 'Ext', mode: 'orbit', eye: [0, 2, 10], target: [0, 2, 0], fovDeg: 38, lensShift: 0.05},
              {name: 'Inside', mode: 'walk', eye: [1, 1.4, 2], target: [1, 1.4, -2]},
              {name: 'Top', mode: 'orbit', eye: [0, 12, 0.001], target: [0, 0, 0]},
            ],
          },
        },
      }],
    };
    const host = makeEl('three-live') as BookmarksHostElement;
    host.setAttribute('bookmarks-ui', '');
    const viewer = makeViewer(gltf);
    viewer.container = host;
    host.viewer = viewer;

    const events: Array<{type: string; detail: any}> = [];
    host.addEventListener('bookmark-change', (e: any) => events.push({type: e.type, detail: e.detail}));
    host.addEventListener('three-live-load-plugin', (e: any) => events.push({type: e.type, detail: e.detail}));

    bookmarksPlugin.onElementConnected!(host);
    check(host.getBookmarks!().length === 3, 'onElementConnected loads bookmarks from viewer.gltf');
    check(host.walkthroughController === undefined, 'walkthrough is NOT loaded for orbit bookmarks');

    // Orbit jump without walkthrough
    check(host.goToBookmark!('Ext') === true, 'goToBookmark(Ext) succeeds in orbit');
    check(Math.abs(viewer.state.dist - 10) < 1e-5 && viewer.state.fov === 38 && viewer.state.lensShift === 0.05, 'orbit pose applied');
    check(events.some((e) => e.type === 'bookmark-change' && e.detail.bookmark.name === 'Ext'), 'bookmark-change fired');

    // Walk bookmark when walkthrough is not yet loaded requests lazy plugin load
    check(host.goToBookmark!('Inside') === false, 'walk bookmark returns false until walkthrough is loaded');
    check(events.some((e) => e.type === 'three-live-load-plugin' && e.detail.plugin === 'walkthrough'), 'dispatches three-live-load-plugin');

    // Attach mock walkthrough controller -> flushPendingWalk applies pending pose
    let wtMode = 'orbit';
    const wtCalls: string[] = [];
    host.walkthroughController = {
      getMode: () => wtMode,
      setNavigationMode: (m: string) => {
        wtMode = m;
        wtCalls.push(`mode:${m}`);
        if (m === 'orbit') viewer.setTarget(99, 99, 99); // simulate savedOrbit restore
      },
      goToPose: (pose: any) => {
        wtMode = pose.mode;
        wtCalls.push(`pose:${pose.mode}`);
        return true;
      },
    };
    host.bookmarksController!.flushPendingWalk();
    check(wtMode === 'walkthrough' && wtCalls.includes('pose:walkthrough'), 'flushPendingWalk applies walk bookmark once walkthrough attaches');
    check(host.bookmarksController!.getActiveBookmarkIndex() === 1, 'active index updated to 1');

    // Cross-mode walk -> orbit MUST exit walkthrough BEFORE applying orbit target (so savedOrbit 99,99,99 doesn't clobber)
    check(host.goToBookmark!('Top') === true, 'walk -> orbit bookmark succeeds');
    check(wtMode === 'orbit' && viewer.state.target[0] === 0 && viewer.state.target[2] === 0, 'orbit target is NOT clobbered by savedOrbit restore');

    // nextBookmark / prevBookmark wrap around
    check(host.nextBookmark!() === true && host.bookmarksController!.getActiveBookmarkIndex() === 0, 'nextBookmark wraps 2 -> 0');
    check(host.prevBookmark!() === true && host.bookmarksController!.getActiveBookmarkIndex() === 2, 'prevBookmark wraps 0 -> 2');

    // Keyboard [ / ] stepping and typing guard
    winEl.dispatchEvent({type: 'keydown', key: ']', target: bodyEl, preventDefault() {}});
    check(host.bookmarksController!.getActiveBookmarkIndex() === 0, '] steps to next bookmark');
    winEl.dispatchEvent({type: 'keydown', key: '[', target: {tagName: 'INPUT'}, preventDefault() {}});
    check(host.bookmarksController!.getActiveBookmarkIndex() === 0, '[ ignored while typing in INPUT');
    winEl.dispatchEvent({type: 'keydown', key: '[', target: bodyEl, preventDefault() {}});
    check(host.bookmarksController!.getActiveBookmarkIndex() === 2, '[ steps to prev bookmark');

    // Smooth orbit transition wakes loop and settles
    host.goToBookmark!('Ext', {duration: 0.4});
    check(bookmarksPlugin.needsContinuousFrame!(viewer) === true, 'orbit transition activates continuous frame');
    bookmarksPlugin.onUpdate!(viewer, 0.2);
    check(viewer.state.phiDeg > 10 && viewer.state.phiDeg < 89, `orbit transition interpolates mid-flight (phi=${viewer.state.phiDeg.toFixed(1)})`);
    bookmarksPlugin.onUpdate!(viewer, 0.3);
    check(bookmarksPlugin.needsContinuousFrame!(viewer) === false && Math.abs(viewer.state.phiDeg - 90) < 1e-3, 'orbit transition settles');

    // UI popover toggle, composedPath shadow DOM retention, Escape close, & disconnect cleanup
    const uiRoot = (host as any).children.find((c: any) => c.hasAttribute('data-tl-bookmarks-ui'));
    check(Boolean(uiRoot), 'bookmarks-ui mounts [data-tl-bookmarks-ui]');
    check(uiRoot.children.length === 1 && uiRoot.children[0].textContent === 'Views ▾', 'popover closed by default');
    uiRoot.children[0].dispatchEvent({type: 'click', stopPropagation() {}});
    check(uiRoot.children.length === 2 && uiRoot.children[0].children.length === 3, 'clicking trigger opens popover with 3 views');
    // Shadow DOM retargeted pointerdown inside uiRoot (target=host, composedPath includes uiRoot) must keep popover open
    docEl.dispatchEvent({type: 'pointerdown', target: host, composedPath: () => [uiRoot.children[0], uiRoot, host]});
    check(uiRoot.children.length === 2, 'retargeted Shadow DOM pointerdown inside popover keeps it open');
    // Shadow DOM input inside composedPath suppresses [ / ] stepping
    const idxBeforeShadowInput = host.bookmarksController!.getActiveBookmarkIndex();
    winEl.dispatchEvent({type: 'keydown', key: ']', target: host, composedPath: () => [{tagName: 'INPUT'}, host], preventDefault() {}});
    check(host.bookmarksController!.getActiveBookmarkIndex() === idxBeforeShadowInput, '] ignored for Shadow DOM INPUT');
    // Escape closes open popover
    winEl.dispatchEvent({type: 'keydown', key: 'Escape', target: bodyEl});
    check(uiRoot.children.length === 1, 'Escape closes open popover');
    // uiRoot mount preference (ignores shadowRoot without .style)
    const host2 = makeEl('three-live') as BookmarksHostElement;
    const customUiRoot = makeEl('div');
    (host2 as any).uiRoot = customUiRoot;
    (host2 as any).shadowRoot = {appendChild() {}};
    host2.setAttribute('bookmarks-ui', '');
    host2.viewer = makeViewer(gltf);
    bookmarksPlugin.onElementConnected!(host2);
    check(customUiRoot.children.length === 1 && customUiRoot._cssVars.get('--tl-bottom-inset') === '52px', 'prefers host.uiRoot over shadowRoot');
    bookmarksPlugin.onElementDisconnected!(host2);
    bookmarksPlugin.onElementDisconnected!(host);
    check(!(host as any)._cssVars.has('--tl-bottom-inset'), 'disconnect clears --tl-bottom-inset');
  } finally {
    if (origDoc === undefined) delete (globalThis as any).document;
    else (globalThis as any).document = origDoc;
    if (origWin === undefined) delete (globalThis as any).window;
    else (globalThis as any).window = origWin;
  }
}

console.log(`Bookmarks tests: ${passed} passed, ${failed} failed.`);
assert.strictEqual(failed, 0);
