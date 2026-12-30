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
 * @fileoverview `<model-viewer>` v4.4.0 parity, PR 3:
 * `queryHotspot`, `surfaceFromPoint`, `data-surface` (static, morphed & skinned),
 * `--min-hotspot-opacity` / `--max-hotspot-opacity` & `:focus-within`,
 * `materialFromPoint` (wrapper identity), `appendAnimation`, `detachAnimation`,
 * `appendedAnimations`, and `append-animation` / `detach-animation` events.
 */

import * as fs from 'fs';
import * as path from 'path';
import * as THREE from 'three';
import {
  parseHotspotVector,
  parseSurfaceString,
  updateHotspotsForElement,
} from '../src/hotspots';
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

function near(a: number, b: number, eps = 1e-3): boolean {
  return Math.abs(a - b) <= eps;
}

function makeMockCanvas(w = 640, h = 480) {
  return {
    width: w,
    height: h,
    style: {cssText: '', touchAction: ''} as Record<string, string>,
    getBoundingClientRect: () => ({left: 0, top: 0, width: w, height: h}),
    addEventListener: () => {},
    removeEventListener: () => {},
    getContext: () => null,
  };
}

function makeMockEl(tag = 'div', attrsInit: Record<string, string> = {}) {
  const attrs = new Map<string, string>(Object.entries(attrsInit));
  const listeners = new Map<string, Function[]>();
  const classes = new Set<string>();
  const el: any = {
    tagName: tag.toUpperCase(),
    style: {cssText: '', opacity: '', display: '', pointerEvents: '', transform: '', transition: ''},
    children: [] as any[],
    dataset: {} as Record<string, string>,
    textContent: '',
    className: '',
    slot: attrsInit.slot ?? '',
    setAttribute: (k: string, v: string) => {
      attrs.set(k, v);
      if (k === 'slot') el.slot = v;
    },
    getAttribute: (k: string) => attrs.get(k) ?? null,
    hasAttribute: (k: string) => attrs.has(k),
    removeAttribute: (k: string) => attrs.delete(k),
    addEventListener: (t: string, fn: Function) => {
      const l = listeners.get(t) ?? [];
      l.push(fn);
      listeners.set(t, l);
    },
    dispatchEvent: (ev: any) => {
      for (const fn of listeners.get(ev.type) ?? []) fn(ev);
      return true;
    },
    appendChild: (c: any) => {
      el.children.push(c);
      return c;
    },
    remove: () => {
      el._removed = true;
    },
    classList: {
      add: (...cs: string[]) => cs.forEach((c) => classes.add(c)),
      remove: (...cs: string[]) => cs.forEach((c) => classes.delete(c)),
      toggle: (c: string, force?: boolean) => {
        const on = force ?? !classes.has(c);
        if (on) classes.add(c);
        else classes.delete(c);
        return on;
      },
      contains: (c: string) => classes.has(c),
    },
  };
  return el;
}

function makeTestView(opts: Record<string, unknown> = {}): {
  view: ThreeJsView;
  host: any;
  events: Array<{type: string; detail: any}>;
} {
  const events: Array<{type: string; detail: any}> = [];
  const host: any = {
    getAttribute: () => null,
    hasAttribute: () => false,
    setAttribute: () => {},
    removeAttribute: () => {},
    querySelectorAll: () => [],
    querySelector: () => null,
    getBoundingClientRect: () => ({left: 0, top: 0, width: 640, height: 480}),
    dispatchEvent: (ev: any) => {
      events.push({type: ev.type, detail: ev.detail});
      return true;
    },
  };
  const view = new ThreeJsView(host, makeMockCanvas() as any, {
    autoStart: false,
    ...opts,
  });
  return {view, host, events};
}

function attachMeshes(view: ThreeJsView, meshes: THREE.Mesh[]): void {
  const anyV = view as any;
  anyV.meshObjects = [];
  anyV.sceneModel = null;
  for (let i = 0; i < meshes.length; i++) {
    const m = meshes[i];
    m.userData.__tlMeshIndex = i;
    if (typeof m.userData.__tlGltfMesh !== 'number') m.userData.__tlGltfMesh = i;
    if (typeof m.userData.__tlGltfPrim !== 'number') m.userData.__tlGltfPrim = 0;
    anyV.modelRoot.add(m);
    anyV.meshObjects.push(m);
  }
  anyV.modelRoot.updateMatrixWorld(true);
}

async function run(): Promise<void> {
  console.log('=== Model-Viewer v4.4.0 PR 3 Parity Tests ===');

  // 1. parseHotspotVector & parseSurfaceString
  {
    const vM = parseHotspotVector('1m 2.5m -3m');
    assert(Boolean(vM && near(vM[0], 1) && near(vM[1], 2.5) && near(vM[2], -3)), 'parseHotspotVector meters');
    const vCm = parseHotspotVector('100cm 500mm 2');
    assert(Boolean(vCm && near(vCm[0], 1) && near(vCm[1], 0.5) && near(vCm[2], 2)), 'parseHotspotVector cm/mm/unitless');
    assert(parseHotspotVector('1 2') === null, 'parseHotspotVector rejects <3 terms');
    assert(parseHotspotVector('a b c') === null, 'parseHotspotVector rejects NaN');

    const s8 = parseSurfaceString('0 1 10 11 12 0.25 0.5 0.25');
    assert(
      Boolean(
        s8 &&
          s8.modelIndex === 0 &&
          s8.meshIndex === 0 &&
          s8.primitiveIndex === 1 &&
          s8.tri[0] === 10 &&
          s8.tri[1] === 11 &&
          s8.tri[2] === 12 &&
          near(s8.bary[0], 0.25) &&
          near(s8.bary[1], 0.5) &&
          near(s8.bary[2], 0.25),
      ),
      'parseSurfaceString parses 8-number format',
    );
    const s9 = parseSurfaceString('2 3 0 4 5 6 0.1 0.2 0.7');
    assert(Boolean(s9 && s9.modelIndex === 2 && s9.meshIndex === 3 && s9.tri[2] === 6), 'parseSurfaceString parses 9-number format');
    assert(parseSurfaceString('') === null, 'parseSurfaceString rejects empty');
    assert(parseSurfaceString('0 0 1 2 3 0.5 0.5') === null, 'parseSurfaceString rejects 7 tokens');
    assert(parseSurfaceString('-1 0 1 2 3 0.3 0.3 0.4') === null, 'parseSurfaceString rejects negative index');
    assert(parseSurfaceString('0.5 0 1 2 3 0.3 0.3 0.4') === null, 'parseSurfaceString rejects float index');
    assert(parseSurfaceString('0 0 1 2 3 NaN 0.3 0.4') === null, 'parseSurfaceString rejects NaN bary');
  }

  // 2. surfaceFromPoint, evaluateSurfaceHotspot, positionAndNormalFromPoint (turntable + uv), materialFromPoint
  {
    const {view} = makeTestView();
    const matA = new THREE.MeshStandardMaterial({name: 'RedMat', color: 0xff0000});
    const matB = new THREE.MeshStandardMaterial({name: 'BlueMat', color: 0x0000ff});
    const cubeA = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), matA);
    const cubeB = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), matB);
    cubeB.position.set(3, 0, 0);
    attachMeshes(view, [cubeA, cubeB]);

    view.setInitialCamera(0, 90, 3);
    view.jumpCameraToGoal();

    // Center ray hits front face (+Z) of cubeA at (0, 0, 0.5)
    const surface = view.surfaceFromPoint(320, 240);
    assert(
      typeof surface === 'string' &&
        /^0 0 \d+ \d+ \d+ -?\d+\.\d{3} -?\d+\.\d{3} -?\d+\.\d{3}$/.test(surface),
      `surfaceFromPoint returns upstream format (got ${surface})`,
    );
    assert(view.surfaceFromPoint(5, 5) === null, 'surfaceFromPoint returns null on miss');

    const evalHit = view.evaluateSurfaceHotspot(surface!);
    assert(
      Boolean(
        evalHit &&
          near(evalHit.position[0], 0, 0.02) &&
          near(evalHit.position[1], 0, 0.02) &&
          near(evalHit.position[2], 0.5, 0.02) &&
          near(evalHit.normal[2], 1, 0.02),
      ),
      `evaluateSurfaceHotspot recovers center hit pos/normal (got ${JSON.stringify(evalHit)})`,
    );

    // Invalid / out-of-range surface strings fail safely with null
    assert(view.evaluateSurfaceHotspot('99 0 0 1 2 0.3 0.3 0.4') === null, 'out-of-range meshIndex returns null');
    assert(view.evaluateSurfaceHotspot('0 0 999 1 2 0.3 0.3 0.4') === null, 'out-of-range vertex index returns null');
    assert(view.evaluateSurfaceHotspot('1 0 0 0 1 2 0.3 0.3 0.4') === null, 'non-zero modelIndex returns null');
    assert(view.evaluateSurfaceHotspot('bad string') === null, 'garbage surface returns null');

    // Turntable rotation: positionAndNormalFromPoint returns model-space coords & UV
    view.resetTurntableRotation(-Math.PI / 2);
    const turnedHit = view.raycastFromScreenPoint(320, 240) as any;
    assert(
      Boolean(
        turnedHit &&
          turnedHit.modelPoint &&
          near(turnedHit.modelPoint[0], 0.5, 0.02) &&
          near(turnedHit.modelPoint[2], 0, 0.02) &&
          turnedHit.modelNormal &&
          near(turnedHit.modelNormal[0], 1, 0.02) &&
          Array.isArray(turnedHit.uv),
      ),
      'turned hit returns model-space position (0.5,0,0), normal (1,0,0), and uv',
    );
    // Surface hotspot stays invariant in model space under turntable, and hides when rotated 180deg
    view.resetTurntableRotation(Math.PI);
    const evalTurned = view.evaluateSurfaceHotspot(surface!);
    assert(
      Boolean(evalTurned && near(evalTurned.position[2], 0.5, 0.02) && near(evalTurned.normal[2], 1, 0.02)),
      'evaluateSurfaceHotspot returns model-space pos/normal under turntable',
    );
    const projBack = view.projectPointToScreen(evalTurned!.position, evalTurned!.normal);
    assert(projBack !== null && projBack.visible === false, 'surface hotspot hides when rotated away from camera');
    view.resetTurntableRotation(0);

    // materialFromPoint identity with el.model.materials
    const el = Object.create(ThreeLiveElement.prototype) as ThreeLiveElement;
    (el as any).viewer = view;
    const picked0 = el.materialFromPoint(320, 240);
    assert(picked0 !== null && picked0.name === 'RedMat', 'materialFromPoint hits RedMat');
    assert(picked0 === el.model.materials[0], 'materialFromPoint returns exact identical wrapper as el.model.materials[0]');
    assert(picked0 instanceof ThreeLiveElement.Material, 'materialFromPoint wrapper is instanceof Material');
    assert(el.materialFromPoint(5, 5) === null, 'materialFromPoint returns null on miss');

    // Multi-material mesh resolves by hit.face.materialIndex
    const multiGeo = new THREE.PlaneGeometry(2, 2);
    multiGeo.clearGroups();
    multiGeo.addGroup(0, 3, 0);
    multiGeo.addGroup(3, 3, 1);
    const multiMesh = new THREE.Mesh(multiGeo, [matA, matB]);
    multiMesh.position.set(0, 0, 1);
    attachMeshes(view, [multiMesh]);
    const pickMulti = el.materialFromPoint(320, 240);
    assert(
      pickMulti === el.model.materials[0] || pickMulti === el.model.materials[1],
      'multi-material mesh resolves to exact wrapper in el.model.materials',
    );

    // Empty scene returns null
    view.clearScene();
    assert(el.materialFromPoint(320, 240) === null, 'materialFromPoint returns null when no model loaded');
    assert(el.surfaceFromPoint(320, 240) === null, 'surfaceFromPoint returns null when no model loaded');
    view.dispose();
  }

  // 3. Morphed mesh & SkinnedMesh surface evaluation (animated vertices)
  {
    const {view} = makeTestView();

    // Morphed triangle: base at y=0, morph target 0 shifts all vertices by +2 on Y
    const morphGeo = new THREE.BufferGeometry();
    morphGeo.setAttribute(
      'position',
      new THREE.Float32BufferAttribute([0, 0, 0, 2, 0, 0, 0, 0, -2], 3),
    );
    morphGeo.morphAttributes.position = [
      new THREE.Float32BufferAttribute([0, 2, 0, 0, 2, 0, 0, 2, 0], 3),
    ];
    morphGeo.morphTargetsRelative = true;
    const morphMesh = new THREE.Mesh(morphGeo, new THREE.MeshStandardMaterial());
    morphMesh.morphTargetInfluences = [0.5];

    // SkinnedMesh triangle bound 100% to bone 0, translated by (0, 3, 0)
    const skinGeo = new THREE.BufferGeometry();
    skinGeo.setAttribute(
      'position',
      new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3),
    );
    skinGeo.setAttribute(
      'skinIndex',
      new THREE.Uint16BufferAttribute([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 4),
    );
    skinGeo.setAttribute(
      'skinWeight',
      new THREE.Float32BufferAttribute([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], 4),
    );
    const bone = new THREE.Bone();
    const skeleton = new THREE.Skeleton([bone]);
    const skinnedMesh = new THREE.SkinnedMesh(skinGeo, new THREE.MeshStandardMaterial());
    skinnedMesh.add(bone);
    skinnedMesh.bind(skeleton);
    bone.position.set(0, 3, 0);
    bone.updateMatrixWorld(true);

    attachMeshes(view, [morphMesh, skinnedMesh]);

    const morphEval = view.evaluateSurfaceHotspot('0 0 0 1 2 0.5 0.25 0.25');
    assert(
      Boolean(morphEval && near(morphEval.position[0], 0.5) && near(morphEval.position[1], 1.0) && near(morphEval.position[2], -0.5)),
      `morphed surface hotspot follows morphTargetInfluences=0.5 (got ${JSON.stringify(morphEval)})`,
    );
    morphMesh.morphTargetInfluences = [1.0];
    const morphEval2 = view.evaluateSurfaceHotspot('0 0 0 1 2 0.5 0.25 0.25');
    assert(
      Boolean(morphEval2 && near(morphEval2.position[1], 2.0)),
      'morphed surface hotspot updates live when morphTargetInfluences changes to 1.0',
    );

    const skinEval = view.evaluateSurfaceHotspot('1 0 0 1 2 0.5 0.25 0.25');
    assert(
      Boolean(skinEval && near(skinEval.position[0], 0.25) && near(skinEval.position[1], 3.25) && near(skinEval.position[2], 0)),
      `skinned surface hotspot follows SkinnedMesh bone transform (got ${JSON.stringify(skinEval)})`,
    );
    bone.position.set(0, -1, 2);
    bone.updateMatrixWorld(true);
    const skinEval2 = view.evaluateSurfaceHotspot('1 0 0 1 2 0.5 0.25 0.25');
    assert(
      Boolean(skinEval2 && near(skinEval2.position[1], -0.75) && near(skinEval2.position[2], 2)),
      'skinned surface hotspot tracks animated bone movement',
    );
    view.dispose();
  }

  // 4. queryHotspot, updateHotspot (surface/position), duplicate slots, data-visibility-attribute & Shadow DOM CSS vars
  {
    const {view} = makeTestView();
    const cube = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
    attachMeshes(view, [cube]);
    view.setInitialCamera(0, 90, 3);
    view.jumpCameraToGoal();

    const hs1 = makeMockEl('div', {
      slot: 'hotspot-1',
      'data-position': '0m 0m 0.5m',
      'data-normal': '0m 0m 1m',
      'data-visibility-attribute': 'shown',
    });
    const hs2 = makeMockEl('div', {
      slot: 'hotspot-1',
      'data-position': '5m 5m 5m',
      'data-normal': '0m 0m -1m',
    });
    const visEvents1: boolean[] = [];
    const visEvents2: boolean[] = [];
    hs1.addEventListener('hotspot-visibility', (e: any) => visEvents1.push(e.detail.visible));
    hs2.addEventListener('hotspot-visibility', (e: any) => visEvents2.push(e.detail.visible));

    const wrapper1 = makeMockEl('div');
    const el = Object.create(ThreeLiveElement.prototype) as any;
    el.viewer = view;
    el.shadowRoot = {mode: 'open'};
    el.hotspotSlots = new Map([['hotspot-1', wrapper1]]);
    el.syncHotspotSlots = () => {};
    el.ensureFocusableHotspots = () => {};
    el.querySelectorAll = () => [hs1, hs2];
    el.querySelector = (sel: string) => (sel === '[slot="hotspot-1"]' ? hs1 : null);

    assert(el.queryHotspot('missing-slot') === null, 'queryHotspot returns null for unknown hotspot');
    const q1 = el.queryHotspot('hotspot-1');
    assert(
      Boolean(
        q1 &&
          q1.name === 'hotspot-1' &&
          q1.position.toString() === '0m 0m 0.5m' &&
          q1.normal.toString() === '0m 0m 1m' &&
          near(q1.canvasPosition.x, 320, 0.1) &&
          near(q1.canvasPosition.y, 240, 0.1) &&
          q1.facingCamera === true,
      ),
      `queryHotspot returns position, normal, canvasPosition, facingCamera (got ${JSON.stringify(q1)})`,
    );

    // Shadow DOM mode toggles .hide on wrapper and does NOT clobber inline opacity!
    updateHotspotsForElement(el, view);
    assert(wrapper1.classList.contains('hide') === false, 'visible hotspot wrapper does not have .hide');
    assert(hs1.style.opacity === '', 'Shadow DOM mode leaves inline opacity unset so CSS vars apply');
    assert(hs1.hasAttribute('data-shown'), 'data-visibility-attribute toggles data-shown');
    assert(hs1.style.transform === hs2.style.transform, 'duplicate slot shares first hotspot position');
    assert(visEvents1[0] === true && visEvents2[0] === true, 'both duplicate slot elements receive hotspot-visibility');

    // Update to back-facing normal -> hides wrapper & dispatches visibility false
    el.updateHotspot({name: 'hotspot-1', position: '0m 0m -0.5m', normal: '0m 0m -1m'});
    assert(wrapper1.classList.contains('hide') === true, 'hidden hotspot wrapper receives .hide class');
    assert(!hs1.hasAttribute('data-shown'), 'data-shown removed when hidden');
    assert(visEvents2.includes(false), 'duplicate hotspot receives hidden event');
    assert(el.queryHotspot('hotspot-1')?.facingCamera === false, 'queryHotspot reflects facingCamera=false');

    // Update with surface string, then switch back to static position (clears data-surface)
    const surf = el.surfaceFromPoint(320, 240);
    assert(typeof surf === 'string', 'element.surfaceFromPoint delegates to viewer');
    el.updateHotspot({name: 'hotspot-1', surface: surf!});
    assert(hs1.getAttribute('data-surface') === surf, 'updateHotspot sets data-surface');
    const qSurf = el.queryHotspot('hotspot-1');
    assert(Boolean(qSurf && near(qSurf.position.z, 0.5, 0.02) && qSurf.facingCamera === true), 'queryHotspot evaluates surface pin');
    el.updateHotspot({name: 'hotspot-1', position: '0m 0m 0m'});
    assert(!hs1.hasAttribute('data-surface'), 'updateHotspot without surface clears data-surface');
    assert(el.queryHotspot('hotspot-1')?.position.toString() === '0m 0m 0m', 'queryHotspot returns updated static position');

    // Verify Shadow DOM CSS includes --min-hotspot-opacity, --max-hotspot-opacity & :focus-within
    const elSrc = fs.readFileSync(
      path.resolve(__dirname, '../../src/three-live-element.ts'),
      'utf8',
    );
    assert(elSrc.includes('--max-hotspot-opacity,1'), 'Shadow DOM CSS defines --max-hotspot-opacity default 1');
    assert(elSrc.includes('--min-hotspot-opacity,.25'), 'Shadow DOM CSS defines --min-hotspot-opacity default 0.25');
    assert(elSrc.includes('.hide:not(:focus-within) ::slotted(*)'), 'Shadow DOM CSS restores opacity on :focus-within');
    view.dispose();
  }

  // 5. Animation blending: appendAnimation, detachAnimation, appendedAnimations, events & src-change reset
  {
    let animFrames = 0;
    const {view, events} = makeTestView({
      onAnimationFrame: () => {
        animFrames++;
      },
    });
    const boneMesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
    boneMesh.name = 'Rig';
    attachMeshes(view, [boneMesh]);

    const makeClip = (name: string, dur: number) =>
      new THREE.AnimationClip(name, dur, [
        new THREE.VectorKeyframeTrack('Rig.position', [0, dur], [0, 0, 0, 1, 0, 0]),
      ]);
    const clips = [makeClip('Idle', 2.0), makeClip('Punch', 0.5), makeClip('Wave', 1.0)];
    const anyV = view as any;
    anyV.threeClips = clips;
    anyV.initMixer(anyV.modelRoot);

    const elEvents: Array<{type: string; detail: any}> = [];
    const el = Object.create(ThreeLiveElement.prototype) as any;
    el.viewer = view;
    el.getAttribute = (k: string) => (k === 'animation-name' ? 'Idle' : null);
    el.dispatchEvent = (ev: any) => {
      elEvents.push({type: ev.type, detail: ev.detail});
      return true;
    };
    view.setAnimationName('Idle');

    assert(el.paused === true, 'starts paused');
    assert(el.appendedAnimations.length === 0, 'starts with empty appendedAnimations');

    // Primary and unknown names are ignored
    el.appendAnimation('DoesNotExist');
    assert(el.appendedAnimations.length === 0, 'unknown clip not added to appendedAnimations');
    el.appendAnimation('Idle');
    assert(el.appendedAnimations.length === 0, 'primary animationName not added to appendedAnimations');

    // Append Punch with repetitions=1, weight=0.6, timeScale=2
    el.appendAnimation('Punch', {repetitions: 1, weight: 0.6, timeScale: 2});
    assert(el.paused === false, 'appendAnimation unpauses playback');
    assert(el.appendedAnimations.length === 1 && el.appendedAnimations[0] === 'Punch', 'Punch in appendedAnimations');
    assert(elEvents.some((e) => e.type === 'append-animation' && e.detail?.name === 'Punch'), 'append-animation event dispatched');
    const punchAct = anyV.mixer.existingAction(clips[1]);
    assert(near(punchAct.weight, 0.6) && near(punchAct.timeScale, 2), 'weight and timeScale applied to action');

    // Re-appending Punch does not duplicate it (and defaults omitted timeScale to 1 like upstream)
    el.appendAnimation('Punch', {weight: 0.8});
    assert(el.appendedAnimations.length === 1, 'duplicate appendAnimation does not duplicate entry');
    assert(near(punchAct.weight, 0.8) && near(punchAct.timeScale, 1), 're-append updates weight and resets omitted timeScale to 1');
    el.appendAnimation('Punch', {weight: 0.8, timeScale: 2});

    // Append Wave alongside Punch with fade & pingPong
    el.appendAnimation('Wave', {fade: 0.5, pingPong: true, time: 0.1});
    assert(el.appendedAnimations.join(',') === 'Punch,Wave', 'multiple appended animations tracked');

    // Step frames (update clamps dt to 0.1s): 3×0.1s = 0.3s real (0.6s at 2x > 0.5s Punch duration)
    view.stepFrame(0.1);
    view.stepFrame(0.1);
    view.stepFrame(0.1);
    assert(animFrames >= 3, 'onAnimationFrame called during blended animation stepping');
    assert(events.some((e) => e.type === 'finished'), 'finished event fires when repetition-limited appended clip completes');
    assert(el.appendedAnimations.join(',') === 'Wave', 'finished appended animation removed from appendedAnimations');
    assert(el.paused === false, 'remains unpaused while Wave is still running');

    // Detach Wave with fade: false
    el.detachAnimation('Wave', {fade: false});
    assert(el.appendedAnimations.length === 0, 'detachAnimation removes Wave from appendedAnimations');
    assert(elEvents.some((e) => e.type === 'detach-animation' && e.detail?.name === 'Wave'), 'detach-animation event dispatched');

    // Detach with fade: 0.5 removes immediately from appendedAnimations and fades out
    el.appendAnimation('Wave', {weight: 1.0});
    el.detachAnimation('Wave', {fade: 0.5});
    assert(el.appendedAnimations.length === 0, 'detachAnimation with fade removes immediately from appendedAnimations');

    // Model reset / clearScene clears appendedAnimations
    el.appendAnimation('Punch');
    assert(el.appendedAnimations.includes('Punch'), 'Punch re-appended before scene clear');
    view.clearScene();
    assert(el.appendedAnimations.length === 0, 'clearScene (src change / reset) clears appendedAnimations');

    view.dispose();
  }

  // 5b. Viewer rebuild: clamped (interactivity-style) + appended animations round-trip
  {
    const makeClip = (name: string, dur: number) =>
      new THREE.AnimationClip(name, dur, [
        new THREE.VectorKeyframeTrack('Rig.position', [0, dur], [0, 0, 0, 1, 0, 0]),
      ]);
    const build = () => {
      const {view} = makeTestView({});
      const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
      m.name = 'Rig';
      attachMeshes(view, [m]);
      const anyV = view as any;
      anyV.threeClips = [makeClip('Idle', 2.0), makeClip('Door', 1.0), makeClip('Wave', 1.0)];
      anyV.initMixer(anyV.modelRoot);
      return {view, anyV};
    };
    const a = build();
    a.anyV.playAnimation('Door', {clamp: true, duration: 1});
    a.view.stepFrame(0.1);
    a.view.stepFrame(0.1);
    a.view.stepFrame(0.1);
    a.view.setAnimationName('Idle');
    a.anyV.appendAnimation('Wave', {weight: 0.6, timeScale: 2, repetitions: 3});
    const st = a.anyV.captureAnimationState();
    const door = a.anyV.clampedAnims.get('Door');
    assert(st.clamped.length === 1 && near(st.clamped[0].u, door.u) && st.clamped[0].targetU === 1, 'captures clamped progress');
    assert(st.appended.length === 1 && near(st.appended[0].action.weight, 0.6), 'captures appended layer');

    const b = build();
    b.view.setAnimationName('Idle');
    b.anyV.restoreAnimationState(st);
    const door2 = b.anyV.clampedAnims.get('Door');
    assert(Boolean(door2) && near(door2.u, door.u) && door2.targetU === 1 && door2.running === door.running, 'restores clamped progress + target');
    assert(near(door2.action.time, door.action.time, 1e-3), 'restored clamped pose time matches');
    const wave2 = b.anyV.mixer.existingAction(b.anyV.threeClips[2]);
    assert(
      b.anyV.getAppendedAnimations().join(',') === 'Wave' && near(wave2.weight, 0.6) && near(wave2.timeScale, 2),
      'restores appended layer (weight, speed)',
    );

    // A clamped animation started by onStart during the reload is replaced.
    const c = build();
    c.anyV.playAnimation('Door', {clamp: true, duration: 1, speed: -1});
    c.anyV.restoreAnimationState({...st, clamped: []});
    assert(c.anyV.clampedAnims.size === 0, 'restore drops clamped state not in the snapshot');

    // Clamped + appended referencing the same clip: clamped wins (appended does not unpause it).
    const d = build();
    const sameClipSt = {
      ...st,
      appended: [{action: {clip: 1, time: 0.2, paused: false, weight: 0.8, timeScale: 1, loop: THREE.LoopRepeat, repetitions: Infinity, clampWhenFinished: false, zeroSlopeAtStart: true, zeroSlopeAtEnd: true}}],
    };
    d.anyV.restoreAnimationState(sameClipSt);
    const doorD = d.anyV.clampedAnims.get('Door');
    assert(
      Boolean(doorD) && doorD.action.paused === true && d.anyV.getAppendedAnimations().length === 0,
      'appended restore skips clips owned by clamped animations',
    );

    // skipPrimary preserves the reloaded primary clip & playing flag while restoring clamped + appended.
    const e = build();
    e.view.playAnimation('Idle');
    assert(e.anyV.playingAnimation === true && e.anyV.activeAction?.getClip().name === 'Idle', 'pre-condition: Idle playing');
    e.anyV.restoreAnimationState({...st, primary: null, playing: false}, {skipPrimary: true});
    assert(
      e.anyV.playingAnimation === true &&
        e.anyV.activeAction?.getClip().name === 'Idle' &&
        e.anyV.clampedAnims.has('Door') &&
        e.anyV.getAppendedAnimations().join(',') === 'Wave',
      'skipPrimary keeps new primary clip + playing state while restoring clamped and appended layers',
    );

    // !skipPrimary with null primary stops any active primary action left over from onStart.
    const f = build();
    f.view.playAnimation('Idle');
    f.anyV.restoreAnimationState({...st, primary: null, playing: false});
    assert(f.anyV.activeAction === null && f.anyV.playingAnimation === false, 'null primary stops leftover activeAction');

    // Duplicate clip names in appended capture match resolveBlend (last clip wins).
    const g = build();
    g.anyV.threeClips = [makeClip('Idle', 2.0), makeClip('Dup', 1.0), makeClip('Dup', 3.0)];
    g.anyV.initMixer(g.anyV.modelRoot);
    g.view.setAnimationName('Idle');
    g.anyV.appendAnimation('Dup', {weight: 0.7});
    const stG = g.anyV.captureAnimationState();
    assert(stG.appended.length === 1 && stG.appended[0].action.clip === 2, 'appended capture picks last clip for duplicate names');

    a.view.dispose();
    b.view.dispose();
    c.view.dispose();
    d.view.dispose();
    e.view.dispose();
    f.view.dispose();
    g.view.dispose();
  }

  // 6. Audit regression suite (P0/P1/P2 fixes)
  {
    const {view} = makeTestView();

    // 6a. Non-uniform scale normals in raycastFromScreenPoint & evaluateSurfaceHotspot + degenerate triangle + hidden parent
    const slopedGeo = new THREE.BufferGeometry();
    // Triangle in XZ/Y plane with local normal (0, 1/sqrt(2), 1/sqrt(2)) facing camera +Z/+Y
    slopedGeo.setAttribute(
      'position',
      new THREE.Float32BufferAttribute([-1, -1, 1, 1, -1, 1, 0, 1, -1], 3),
    );
    slopedGeo.computeVertexNormals();
    const mat = new THREE.MeshStandardMaterial({color: 0xff0000, roughness: 0.4, metalness: 0.2});
    const scaledMesh = new THREE.Mesh(slopedGeo, mat);
    scaledMesh.scale.set(1, 2, 0.5); // Non-uniform scale!
    scaledMesh.userData.__tlGltfMesh = 0;
    scaledMesh.userData.__tlGltfPrim = 0;

    // Degenerate triangle mesh (collinear vertices)
    const degenGeo = new THREE.BufferGeometry();
    degenGeo.setAttribute(
      'position',
      new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 2, 0, 0], 3),
    );
    const degenMesh = new THREE.Mesh(degenGeo, new THREE.MeshStandardMaterial());
    degenMesh.userData.__tlGltfMesh = 1;
    degenMesh.userData.__tlGltfPrim = 0;

    // Mesh inside hidden parent group (must NOT be pickable)
    const hiddenParent = new THREE.Group();
    hiddenParent.visible = false;
    const hiddenChild = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), new THREE.MeshStandardMaterial());
    hiddenChild.position.set(0, 0, 2);
    hiddenChild.userData.__tlGltfMesh = 2;
    hiddenChild.userData.__tlGltfPrim = 0;
    hiddenParent.add(hiddenChild);

    const anyV = view as any;
    anyV.modelRoot.add(scaledMesh, degenMesh, hiddenParent);
    anyV.meshObjects = [scaledMesh, degenMesh, hiddenChild];
    anyV.modelRoot.updateMatrixWorld(true);
    view.setInitialCamera(0, 90, 5);
    view.jumpCameraToGoal();

    const hit = view.raycastFromScreenPoint(320, 240);
    assert(Boolean(hit && hit.meshIndex === 0), 'hidden parent group mesh is skipped by picking raycast');
    // Expected normal under inverse-transpose of diag(1, 2, 0.5) on local normal (0, 1/sqrt2, 1/sqrt2):
    // proportional to (0, 0.5, 2) -> normalized (0, 0.2425, 0.9701)
    assert(
      Boolean(hit && near(hit.normal[1], 0.2425, 0.02) && near(hit.normal[2], 0.9701, 0.02)),
      `raycastFromScreenPoint uses inverse-transpose normal matrix under non-uniform scale (got ${JSON.stringify(hit?.normal)})`,
    );
    scaledMesh.userData.xr = {pointerEvents: 'none'};
    assert(
      view.raycastFromScreenPoint(320, 240) === null,
      "taps pass through a mesh with userData.xr.pointerEvents 'none'",
    );
    delete scaledMesh.userData.xr;
    const surfHit = view.evaluateSurfaceHotspot('0 0 0 1 2 0.333 0.333 0.334');
    assert(
      Boolean(surfHit && near(surfHit.normal[1], 0.2425, 0.02) && near(surfHit.normal[2], 0.9701, 0.02)),
      `evaluateSurfaceHotspot uses inverse-transpose normal matrix under non-uniform scale (got ${JSON.stringify(surfHit?.normal)})`,
    );
    const degenEval = view.evaluateSurfaceHotspot('1 0 0 1 2 0.3 0.3 0.4');
    assert(
      Boolean(degenEval && near(degenEval.normal[0], 0) && near(degenEval.normal[1], 1) && near(degenEval.normal[2], 0)),
      'evaluateSurfaceHotspot falls back to (0, 1, 0) on degenerate triangle',
    );
    // Out-of-range glTF mesh index does NOT fall back to meshObjects array when __tlGltfMesh exists
    assert(
      view.evaluateSurfaceHotspot('0 9 0 1 2 0.3 0.3 0.4') === null,
      'evaluateSurfaceHotspot returns null for unmatched glTF primitive',
    );

    // 6b. Live material wrapper getters stay fresh after PBR mutations
    const elMat = Object.create(ThreeLiveElement.prototype) as any;
    elMat.viewer = view;
    const m0 = elMat.model.materials[0];
    m0.pbrMetallicRoughness.setBaseColorFactor([0.2, 0.4, 0.6, 0.5]);
    m0.pbrMetallicRoughness.setMetallicFactor(0.9);
    m0.pbrMetallicRoughness.setRoughnessFactor(0.15);
    assert(
      near(m0.baseColorFactor[0], 0.2) && near(m0.baseColorFactor[3], 0.5) && near(m0.metallicFactor, 0.9) && near(m0.roughnessFactor, 0.15),
      'cached material wrapper top-level PBR properties stay live after mutation',
    );

    // 6c. P0s: invalid data-visibility-attribute, non-hotspot/newline queryHotspot, unresolved data-surface hides, syncModelTransform updates hotspots
    const badAttrCalls: string[] = [];
    const hsBad = makeMockEl('div', {
      slot: 'hotspot-safe',
      'data-position': '0 0 0',
      'data-normal': '0 0 1',
      'data-visibility-attribute': 'bad attr!"',
    });
    const origSetAttr = hsBad.setAttribute.bind(hsBad);
    hsBad.setAttribute = (k: string, v: string) => {
      if (k.includes('bad')) badAttrCalls.push(k);
      origSetAttr(k, v);
    };
    const posterSlot = makeMockEl('div', {slot: 'poster'});
    const surfHs = makeMockEl('div', {
      slot: 'hotspot-surf',
      'data-surface': '0 0 0 1 2 0.333 0.333 0.334',
    });
    const surfWrap = makeMockEl('div');
    const elHs = Object.create(ThreeLiveElement.prototype) as any;
    elHs.viewer = view;
    elHs.shadowRoot = {mode: 'open'};
    elHs.hotspotSlots = new Map([['hotspot-surf', surfWrap]]);
    elHs.syncHotspotSlots = () => {};
    elHs.ensureFocusableHotspots = () => {};
    elHs.getAttr = () => null;
    elHs.querySelectorAll = (sel: string) =>
      sel.includes('data-position') ? [hsBad, surfHs] : [hsBad, surfHs];
    let qsCalled = false;
    elHs.querySelector = () => {
      qsCalled = true;
      return posterSlot;
    };

    updateHotspotsForElement(elHs, view);
    assert(badAttrCalls.length === 0, 'invalid data-visibility-attribute is ignored without calling setAttribute');
    assert(elHs.queryHotspot('poster') === null && !qsCalled, 'queryHotspot ignores non-hotspot slot "poster" without querySelector');
    assert(elHs.queryHotspot('hotspot-safe\nfoo') === null && !qsCalled, 'queryHotspot rejects newline slot safely');
    assert(surfHs.hasAttribute('data-visible'), 'surface hotspot is visible before src swap');

    // Simulate src swap to empty model -> unresolved data-surface MUST hide hotspot instead of leaving stale data-visible
    anyV.meshObjects = [];
    updateHotspotsForElement(elHs, view);
    assert(!surfHs.hasAttribute('data-visible') && surfHs.hasAttribute('data-occluded'), 'unresolved data-surface after src swap removes data-visible and sets data-occluded');
    assert(surfWrap.classList.contains('hide'), 'unresolved data-surface hides Shadow DOM wrapper');

    // syncModelTransform immediately calls updateHotspots()
    let updatedHotspotsOnTransform = 0;
    elHs.updateHotspots = () => {
      updatedHotspotsOnTransform++;
    };
    elHs.syncModelTransform();
    assert(updatedHotspotsOnTransform === 1, 'syncModelTransform refreshes hotspots immediately');

    view.dispose();
  }

  // 7. Animation blending edge cases (P1 #7 & #8)
  {
    const {view} = makeTestView();
    const rig = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
    rig.name = 'Rig';
    attachMeshes(view, [rig]);
    const makeClip = (name: string, dur: number) =>
      new THREE.AnimationClip(name, dur, [
        new THREE.VectorKeyframeTrack('Rig.position', [0, dur], [0, 0, 0, 1, 0, 0]),
      ]);
    const clips = [makeClip('Walk', 1.0), makeClip('Punch', 0.4), makeClip('Wave', 1.0)];
    const anyV = view as any;
    anyV.threeClips = clips;
    anyV.initMixer(anyV.modelRoot);

    // Unset animation-name playing threeClips[0] ('Walk') cannot be appended
    view.playAnimation();
    assert(view.appendAnimation('Walk') === false, 'cannot append active primary clip even when animation-name is unset');
    view.pauseAnimation();
    anyV.activeAction.stop();

    // Finite appended clip with NO primary running -> pauses cleanly when finished (no 60fps idle spin)
    assert(view.appendAnimation('Punch', {repetitions: 1, fade: 'not-a-number', warp: 'bad', clampWhenFinished: true}) === true, 'invalid fade/warp on appendAnimation default to 0 and play cleanly');
    const punchAct = anyV.mixer.existingAction(clips[1]);
    assert(near(punchAct.weight, 1) && punchAct.clampWhenFinished === true, 'invalid fade leaves weight=1 and clampWhenFinished=true');
    for (let i = 0; i < 6; i++) view.stepFrame(0.1);
    assert(view.getAppendedAnimations().length === 0, 'finite Punch completes and clears appendedAnimations');
    assert(view.isAnimationPaused() === true, 'playingAnimation returns to false (paused=true) once last appended clip finishes with no primary');

    // Warp + relativeWarp + stop
    assert(view.appendAnimation('Wave', {timeScale: 2, warp: 0.4, relativeWarp: false, time: 0.2}) === true, 'appendAnimation with warp & relativeWarp=false succeeds');
    const waveAct = anyV.mixer.existingAction(clips[2]);
    view.stepFrame(0.1);
    assert(waveAct.getEffectiveTimeScale() > 0 && waveAct.getEffectiveTimeScale() < 2, 'warp smoothly ramps timeScale from 0');
    assert(view.appendAnimation('Wave', {stop: true, weight: 0.5, timeScale: 1}) === true, 're-append with stop resets and cancels warp');
    assert(near(waveAct.time, 0) && near(waveAct.timeScale, 1), 'stop=true resets time and stopWarping applies new timeScale');

    // Mid-fadeOut re-append calls stopFading() so weight is not clobbered on next frame
    assert(view.detachAnimation('Wave', {fade: 0.5}) === true, 'detachAnimation starts fadeOut');
    assert(view.isAnimationPaused() === false, 'stays unpaused while fadeOut is active');
    view.stepFrame(0.1);
    assert(view.appendAnimation('Wave', {weight: 0.9}) === true, 're-appending Wave mid-fadeOut succeeds');
    view.stepFrame(0.1);
    view.stepFrame(0.1);
    assert(near(waveAct.getEffectiveWeight(), 0.9, 0.02) && waveAct.enabled === true, 'mid-fadeOut re-append cancels fadeOut so weight stays 0.9');

    // Switching animation-name to an appended clip removes it from appendedAnimations
    view.setAnimationName('Wave');
    assert(!view.getAppendedAnimations().includes('Wave'), 'switching primary animation-name strips clip from appendedAnimations');

    // Detach with fade completes and stops RAF spin when no primary is running
    view.setAnimationName('Walk');
    anyV.activeAction.stop();
    view.appendAnimation('Wave', {weight: 1});
    view.detachAnimation('Wave', {fade: 0.2});
    assert(view.isAnimationPaused() === false, 'unpaused during detach fadeOut');
    for (let i = 0; i < 5; i++) view.stepFrame(0.1);
    assert(view.isAnimationPaused() === true, 'pauses cleanly once detach fadeOut completes with no primary running');

    // Invalid fade on detachAnimation defaults to 1.5s fadeOut (matching upstream)
    view.appendAnimation('Wave', {weight: 1});
    view.detachAnimation('Wave', {fade: 'invalid'});
    assert(view.isAnimationPaused() === false, 'invalid fade on detachAnimation defaults to fadeOut (1.5s)');

    view.dispose();
  }

  console.log(`\nPassed: ${passed}, Failed: ${failed}`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
