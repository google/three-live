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
 * Phase C8b tests: Restricted JS AST -> `KHR_interactivity` `event/onTick`
 * compiler, cross-platform quaternion/tick op parity, dual-mode
 * `supersededByInteractivity` portability, USDZ `.timeSamples` preservation,
 * and strict lossless fallback on unsupported JS constructs.
 */

import * as THREE from '../src/three-author';
import {parseGLB} from '../src/glb-utils';
import {
  type LoweringDiagnostic,
  sceneToGLB,
  sceneToUSDZ,
} from '../src/three-convert';
import {
  gltfHasOnTickInteractivity,
  isAnimationSupersededByInteractivity,
  parseKhrAnimationPointerClips,
} from '../src/khr-animation-pointer';
import {InteractivityVM} from '../src/plugins/interactivity';
import {
  compileAnimateToOnTick,
  extractAnimateSourceFromScript,
} from '../src/animate-to-interactivity';

// tslint:disable-next-line:no-any
function createInteractivityVM(gltf: any, viewer: any): InteractivityVM | null {
  const ext = gltf?.extensions?.KHR_interactivity;
  if (!ext) return null;
  const g = Array.isArray(ext.graphs) ? ext.graphs[ext.graph ?? 0] : ext;
  if (!g) return null;
  return new InteractivityVM(viewer, gltf, g);
}

let passed = 0;
let failed = 0;

function assert(cond: unknown, msg: string): void {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error('FAIL:', msg);
  }
}

function assertClose(a: number, b: number, eps: number, msg: string): void {
  if (Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= eps) {
    passed++;
  } else {
    failed++;
    console.error(`FAIL: ${msg} (got ${a}, expected ${b} +- ${eps})`);
  }
}

function assertQuatClose(
  actual: readonly number[],
  expected: readonly number[],
  eps: number,
  msg: string,
): void {
  const dot =
    actual[0]! * expected[0]! +
    actual[1]! * expected[1]! +
    actual[2]! * expected[2]! +
    actual[3]! * expected[3]!;
  const sign = dot < 0 ? -1 : 1;
  const maxDiff = Math.max(
    Math.abs(actual[0]! - sign * expected[0]!),
    Math.abs(actual[1]! - sign * expected[1]!),
    Math.abs(actual[2]! - sign * expected[2]!),
    Math.abs(actual[3]! - sign * expected[3]!),
  );
  if (Number.isFinite(maxDiff) && maxDiff <= eps) {
    passed++;
  } else {
    failed++;
    console.error(
      `FAIL: ${msg} (got [${actual.join(', ')}], expected [${expected.join(', ')}], maxDiff=${maxDiff})`,
    );
  }
}

function extractUsdaFromUsdz(usdz: Uint8Array): string {
  const dec = new TextDecoder('utf-8', {fatal: false});
  return dec.decode(usdz);
}

// ============================================================================
// 1. Continuous wheel spin (`rotation.y += speed * dt`) + InteractivityVM parity
// ============================================================================
{
  const scene = new THREE.Scene();
  const wheel = new THREE.Mesh(
    new THREE.BoxGeometry(1, 0.2, 1),
    new THREE.MeshStandardMaterial({color: 0x336699}),
  );
  wheel.name = 'wheel';
  scene.add(wheel);

  const diags: LoweringDiagnostic[] = [];
  const glb = sceneToGLB(scene, {
    animateFn: (dt: number) => {
      wheel.rotation.y += 2.0 * dt;
    },
    diagnosticsOut: diags,
  });
  const {gltf} = parseGLB(glb);

  assert(gltfHasOnTickInteractivity(gltf), '1: GLB has KHR_interactivity event/onTick');
  assert(
    diags.some((d) => d.code === 'TL115' && d.message.includes('event/onTick')),
    '1: emits TL115 lowering diagnostic',
  );
  assert(
    Array.isArray(gltf.animations) && gltf.animations.length === 1,
    '1: default portable mode also emits fallback ProceduralLoop clip',
  );
  assert(
    gltf.animations[0]?.extras?.supersededByInteractivity === true,
    '1: fallback ProceduralLoop clip marked extras.supersededByInteractivity = true',
  );
  assert(
    isAnimationSupersededByInteractivity(gltf, 0) === true,
    '1: isAnimationSupersededByInteractivity reports true for clip 0',
  );

  // Replay via InteractivityVM beyond 4s finite bake window (e.g. 5.0s = 50 steps * 0.1s)
  const vm = createInteractivityVM(gltf, {meshes: []});
  assert(Boolean(vm), '1: InteractivityVM initializes on compiled graph');
  for (let i = 0; i < 50; i++) vm!.tick(0.1);
  const expectedQ = new THREE.Quaternion().setFromEuler(
    new THREE.Euler(0, 2.0 * 5.0, 0, 'XYZ'),
  );
  const wheelIdx = gltf.nodes.findIndex((n: any) => n.name === 'wheel');
  assertQuatClose(
    gltf.nodes[wheelIdx].rotation,
    [expectedQ.x, expectedQ.y, expectedQ.z, expectedQ.w],
    1e-4,
    '1: wheel rotation after 5s infinite onTick matches exact Euler Y',
  );
}

// ============================================================================
// 2. Harmonic bob (`position.y = 1 + Math.sin(t * 2) * 0.25`) preserves X & Z
// ============================================================================
{
  const scene = new THREE.Scene();
  const bob = new THREE.Mesh(
    new THREE.SphereGeometry(0.3, 8, 8),
    new THREE.MeshStandardMaterial({color: 0xff8800}),
  );
  bob.name = 'bob';
  bob.position.set(1.5, 1.0, -2.25);
  scene.add(bob);

  const glb = sceneToGLB(scene, {
    animateFn: function animate(t: number) {
      const y = 1.0 + Math.sin(t * 2.0) * 0.25;
      bob.position.y = y;
    },
  });
  const {gltf} = parseGLB(glb);
  assert(gltfHasOnTickInteractivity(gltf), '2: harmonic bob lowers to event/onTick');

  const vm = createInteractivityVM(gltf, {meshes: []})!;
  for (let i = 0; i < 12; i++) vm.tick(0.1); // t = 1.2s
  const bobIdx = gltf.nodes.findIndex((n: any) => n.name === 'bob');
  const tr = gltf.nodes[bobIdx].translation;
  assertClose(tr[0], 1.5, 1e-5, '2: bob preserves untouched X');
  assertClose(tr[1], 1.0 + Math.sin(1.2 * 2.0) * 0.25, 1e-4, '2: bob Y matches sin(2t)');
  assertClose(tr[2], -2.25, 1e-5, '2: bob preserves untouched Z');
}

// ============================================================================
// 3. Multi-axis Euler 'XYZ' rotation (`quatFromAxisAngle` + `quatMul` parity)
// ============================================================================
{
  const scene = new THREE.Scene();
  const spinner = new THREE.Mesh(
    new THREE.BoxGeometry(0.5, 0.5, 0.5),
    new THREE.MeshStandardMaterial({color: 0x00cc88}),
  );
  spinner.name = 'spinner';
  spinner.rotation.set(0.2, 0.0, 0.3);
  scene.add(spinner);

  const glb = sceneToGLB(scene, {
    animateFn: (t: number) => {
      spinner.rotation.x = 0.2 + t * 0.7;
      spinner.rotation.y = t * 1.1;
    },
  });
  const {gltf} = parseGLB(glb);
  const vm = createInteractivityVM(gltf, {meshes: []})!;
  for (let i = 0; i < 15; i++) vm.tick(0.1); // t = 1.5s
  const expected = new THREE.Quaternion().setFromEuler(
    new THREE.Euler(0.2 + 1.5 * 0.7, 1.5 * 1.1, 0.3, 'XYZ'),
  );
  const idx = gltf.nodes.findIndex((n: any) => n.name === 'spinner');
  assertQuatClose(
    gltf.nodes[idx].rotation,
    [expected.x, expected.y, expected.z, expected.w],
    1e-4,
    '3: multi-axis XYZ rotation matches THREE.Quaternion.setFromEuler',
  );
}

// ============================================================================
// 4. Material emissiveIntensity, opacity, and node.visible with if/else + ternary
// ============================================================================
{
  const scene = new THREE.Scene();
  const mat = new THREE.MeshStandardMaterial({
    color: 0x4488ff,
    emissive: 0x00ffaa,
    emissiveIntensity: 1.0,
    transparent: true,
    opacity: 0.8,
  });
  mat.name = 'beaconMat';
  const beacon = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.4, 0.4), mat);
  beacon.name = 'beacon';
  scene.add(beacon);

  const glb = sceneToGLB(scene, {
    animateFn: (t: number) => {
      beacon.material.emissiveIntensity = 1.5 + Math.sin(t * 3.0) * 0.5;
      beacon.material.opacity = t > 0.5 ? 0.4 : 0.9;
      if (t >= 1.0) {
        beacon.visible = false;
      } else {
        beacon.visible = true;
      }
    },
  });
  const {gltf, bin} = parseGLB(glb);
  assert(gltfHasOnTickInteractivity(gltf), '4: material + visibility lowers to event/onTick');
  assert(
    gltf.extensionsUsed?.includes('KHR_materials_emissive_strength'),
    '4: KHR_materials_emissive_strength in extensionsUsed',
  );
  assert(
    gltf.extensionsUsed?.includes('KHR_node_visibility'),
    '4: KHR_node_visibility in extensionsUsed',
  );
  assert(gltf.materials[0].alphaMode === 'BLEND', '4: opacity animation sets alphaMode BLEND');

  // Verify pointer animation parser preserves fallback clip by default (when
  // khr-interactivity plugin is absent) and skips it when `skipSuperseded: true`.
  const ptrClipsDefault = parseKhrAnimationPointerClips(gltf, bin);
  assert(
    ptrClipsDefault.length === 1,
    '4: parseKhrAnimationPointerClips keeps fallback clip when skipSuperseded is false',
  );
  const ptrClips = parseKhrAnimationPointerClips(gltf, bin, {skipSuperseded: true});
  assert(
    ptrClips.length === 0,
    '4: parseKhrAnimationPointerClips skips supersededByInteractivity clip when skipSuperseded is true',
  );

  const vm = createInteractivityVM(gltf, {meshes: []})!;
  // Step to t = 0.2s
  vm.tick(0.2);
  const beaconIdx = gltf.nodes.findIndex((n: any) => n.name === 'beacon');
  assertClose(
    gltf.materials[0].extensions.KHR_materials_emissive_strength.emissiveStrength,
    1.5 + Math.sin(0.2 * 3.0) * 0.5,
    1e-4,
    '4: emissiveStrength updated at t=0.2s',
  );
  assertClose(
    gltf.materials[0].pbrMetallicRoughness.baseColorFactor[3],
    0.9,
    1e-4,
    '4: opacity = 0.9 at t=0.2s',
  );
  assert(gltf.nodes[beaconIdx].visible === true, '4: beacon visible at t=0.2s');

  // Step to t = 1.2s
  for (let i = 0; i < 5; i++) vm.tick(0.2);
  assertClose(
    gltf.materials[0].pbrMetallicRoughness.baseColorFactor[3],
    0.4,
    1e-4,
    '4: opacity = 0.4 at t=1.2s',
  );
  assert(gltf.nodes[beaconIdx].visible === false, '4: beacon hidden at t=1.2s');
}

// ============================================================================
// 5. Dual-mode portability ('three-live' omits clip, compileAnimateToGraph: false disables)
// ============================================================================
{
  const scene = new THREE.Scene();
  const rotor = new THREE.Mesh(
    new THREE.BoxGeometry(1, 0.1, 0.2),
    new THREE.MeshStandardMaterial({color: 0xdddddd}),
  );
  rotor.name = 'rotor';
  scene.add(rotor);

  const anim = (dt: number) => {
    rotor.rotation.z += 3.0 * dt;
  };

  const glbThreeLive = sceneToGLB(scene, {
    animateFn: anim,
    portability: 'three-live',
  });
  const parsedTL = parseGLB(glbThreeLive).gltf;
  assert(gltfHasOnTickInteractivity(parsedTL), '5: three-live mode emits event/onTick');
  assert(
    !parsedTL.animations || parsedTL.animations.length === 0,
    '5: three-live mode omits redundant ProceduralLoop clip',
  );

  const glbDisabled = sceneToGLB(scene, {
    animateFn: anim,
    compileAnimateToGraph: false,
  });
  const parsedDis = parseGLB(glbDisabled).gltf;
  assert(
    !gltfHasOnTickInteractivity(parsedDis),
    '5: compileAnimateToGraph: false skips event/onTick',
  );
  assert(
    parsedDis.animations?.length === 1 && !parsedDis.animations[0].extras?.supersededByInteractivity,
    '5: compileAnimateToGraph: false emits standard non-superseded ProceduralLoop',
  );

  // USDZ always emits baked timeSamples even when portability: 'three-live' is passed
  const usdz = sceneToUSDZ(scene, {
    animateFn: anim,
    portability: 'three-live',
  });
  const usda = extractUsdaFromUsdz(usdz);
  assert(
    usda.includes('timeSamples'),
    '5: sceneToUSDZ always emits baked .timeSamples even in three-live mode',
  );
}

// ============================================================================
// 6. Merge with existing userData.interactivity + animBindings + getObjectByName + 2-phase swap
// ============================================================================
{
  const scene = new THREE.Scene();
  const button = new THREE.Mesh(
    new THREE.BoxGeometry(0.4, 0.4, 0.4),
    new THREE.MeshStandardMaterial({color: 0xcc2222}),
  );
  button.name = 'Button';
  button.userData.interactivity = {
    onSelect: {action: 'toggleTransform', property: 'translation', to: [0, 0.5, 0], duration: 0.2},
  };
  scene.add(button);

  const arm = new THREE.Mesh(
    new THREE.BoxGeometry(0.2, 1.0, 0.2),
    new THREE.MeshStandardMaterial({color: 0x22cc88}),
  );
  arm.name = 'Arm';
  scene.add(arm);
  const speed = 1.5;
  scene.userData.animBindings = {speed};

  const glb = sceneToGLB(scene, {
    animateFn: (dt: number) => {
      const a = scene.getObjectByName('Arm')!;
      a.rotation.x += speed * dt;
      a.rotation.y += a.rotation.x;
    },
  });
  const {gltf} = parseGLB(glb);
  const g0 = gltf.extensions?.KHR_interactivity?.graphs?.[0];
  const ops = (g0?.declarations ?? []).map((d: any) => d.op);
  assert(ops.includes('event/onTick'), '6: merged graph includes event/onTick');
  assert(
    ops.some((o: string) => o.includes('onSelect')),
    '6: merged graph preserves existing onSelect interactivity',
  );

  // Verify 2-phase atomic variable update matches sequential JS step-by-step
  const vm = createInteractivityVM(gltf, {meshes: []})!;
  let jsRx = 0;
  let jsRy = 0;
  for (let i = 0; i < 5; i++) {
    vm.tick(0.1);
    jsRx += 1.5 * 0.1;
    jsRy += jsRx;
  }
  const expQ = new THREE.Quaternion().setFromEuler(new THREE.Euler(jsRx, jsRy, 0, 'XYZ'));
  const armIdx = gltf.nodes.findIndex((n: any) => n.name === 'Arm');
  assertQuatClose(
    gltf.nodes[armIdx].rotation,
    [expQ.x, expQ.y, expQ.z, expQ.w],
    1e-4,
    '6: two-phase cross-variable rotation update matches exact JS sequence',
  );
}

// ============================================================================
// 7. Strict lossless fallback on unsupported JS constructs
// ============================================================================
{
  const makeScene = () => {
    const scene = new THREE.Scene();
    const box = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshStandardMaterial({color: 0x999999}),
    );
    box.name = 'box';
    scene.add(box);
    return {scene, box};
  };

  // 7a. Loop statement -> fallback
  {
    const {scene, box} = makeScene();
    const glb = sceneToGLB(scene, {
      animateFn: (t: number) => {
        let acc = 0;
        for (let k = 0; k < 3; k++) acc += k;
        box.position.y = acc + Math.sin(t);
      },
    });
    const {gltf} = parseGLB(glb);
    assert(!gltfHasOnTickInteractivity(gltf), '7a: for-loop cleanly falls back to baking');
    assert(gltf.animations?.length === 1, '7a: baked ProceduralLoop emitted');
  }

  // 7b. Math.random() -> fallback
  {
    const {scene, box} = makeScene();
    const glb = sceneToGLB(scene, {
      animateFn: (t: number) => {
        box.position.y = Math.sin(t) + Math.random() * 0.01;
      },
    });
    const {gltf} = parseGLB(glb);
    assert(!gltfHasOnTickInteractivity(gltf), '7b: Math.random() cleanly falls back');
  }

  // 7c. Unresolved closure scalar -> fallback (never guess constant!)
  {
    const {scene, box} = makeScene();
    const hiddenSpeed = 3.5;
    const glb = sceneToGLB(scene, {
      animateFn: (t: number) => {
        box.rotation.y = t * hiddenSpeed;
      },
    });
    const {gltf} = parseGLB(glb);
    assert(!gltfHasOnTickInteractivity(gltf), '7c: unresolved closure variable cleanly falls back');
    assert(gltf.animations?.length === 1, '7c: baked ProceduralLoop handles closure speed');
  }

  // 7d. Non-XYZ Euler order -> fallback
  {
    const {scene, box} = makeScene();
    box.rotation.order = 'YXZ';
    const glb = sceneToGLB(scene, {
      animateFn: (t: number) => {
        box.rotation.y = t;
      },
    });
    const {gltf} = parseGLB(glb);
    assert(!gltfHasOnTickInteractivity(gltf), '7d: non-XYZ Euler order cleanly falls back');
  }

  // 7e. Shadowed local inside if-branch -> fallback (never leak inner local!)
  {
    const {scene, box} = makeScene();
    scene.userData.animBindings = {box};
    // Construct via Function so bundler does not rename the shadowed inner `let y`.
    const shadowedAnim = new Function(
      't',
      'let y = 1.0; if (t > 0.5) { let y = 5.0; } return;',
    ) as (t: number) => void;
    // Also test a mutating shadowed branch directly against compileAnimateToOnTick
    const glb = sceneToGLB(scene, {
      animateFn: new Function(
        'box',
        'return function(t) { let y = 1.0; if (t > 0.5) { let y = 5.0; box.position.x = y; } box.position.y = y; };',
      )(box),
    });
    const {gltf} = parseGLB(glb);
    void shadowedAnim;
    assert(!gltfHasOnTickInteractivity(gltf), '7e: shadowed local cleanly falls back');
  }

  // 7f. Non-boolean `||` numeric fallback -> fallback (never coerce to bool!)
  {
    const {scene, box} = makeScene();
    const glb = sceneToGLB(scene, {
      animateFn: (t: number) => {
        const s = t || 1.0;
        box.position.y = s;
      },
    });
    const {gltf} = parseGLB(glb);
    assert(!gltfHasOnTickInteractivity(gltf), '7f: numeric || cleanly falls back');
  }
}

// ============================================================================
// 8. Audit regressions: one-sided `if` persistence, `visible = !visible` toggle,
//    emissiveIntensity 0/2 unscaled emissiveFactor, 2-param `animate(t, dt)` bake
// ============================================================================
{
  // 8a. One-sided `if` retains state after condition becomes false (never reverts to t=0)
  const scene = new THREE.Scene();
  const box = new THREE.Mesh(
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      emissive: 0x00ff88,
      emissiveIntensity: 0.0,
    }),
  );
  box.name = 'box';
  scene.add(box);

  const glb = sceneToGLB(scene, {
    portability: 'three-live',
    animateFn: (t: number) => {
      if (t > 0.4 && t < 0.8) {
        box.position.y = 5.0;
      }
      box.visible = !box.visible;
      box.material.emissiveIntensity = 1.0 + Math.sin(t);
    },
  });
  const {gltf} = parseGLB(glb);
  assert(gltfHasOnTickInteractivity(gltf), '8a: one-sided if + visible toggle lowers to onTick');
  // Unscaled emissiveFactor preserved even when initial emissiveIntensity === 0 in three-live mode!
  assertClose(gltf.materials[0].emissiveFactor[1], 1.0, 1e-4, '8a: unscaled emissiveFactor preserved when init emissiveIntensity=0');
  assertClose(gltf.materials[0].extensions.KHR_materials_emissive_strength.emissiveStrength, 0.0, 1e-4, '8a: init emissiveStrength=0');

  const vm = createInteractivityVM(gltf, {meshes: []})!;
  vm.tick(0.2); // t=0.2 -> pos.y stays 0, visible flips true -> false
  assertClose(gltf.nodes[0].translation[1], 0.0, 1e-4, '8a: pos.y = 0 at t=0.2');
  assert(gltf.nodes[0].visible === false, '8a: visible toggled to false on tick 1');
  vm.tick(0.2); // t=0.4 -> visible flips false -> true
  assert(gltf.nodes[0].visible === true, '8a: visible toggled back to true on tick 2');
  vm.tick(0.2); // t=0.6 -> inside (0.4, 0.8), pos.y becomes 5.0
  assertClose(gltf.nodes[0].translation[1], 5.0, 1e-4, '8a: pos.y = 5.0 inside window at t=0.6');
  vm.tick(0.2); // t=0.8
  vm.tick(0.2); // t=1.0 -> outside window, pos.y MUST remain 5.0 (not revert to 0!)
  assertClose(gltf.nodes[0].translation[1], 5.0, 1e-4, '8a: pos.y retains 5.0 after one-sided if exits');

  // 8b. 2-param `animate(t, dt)` bakes rotation into BOTH portable ProceduralLoop and USDZ
  const scene2 = new THREE.Scene();
  const wheel = new THREE.Mesh(
    new THREE.BoxGeometry(1, 0.2, 1),
    new THREE.MeshStandardMaterial({color: 0x336699}),
  );
  wheel.name = 'wheel';
  scene2.add(wheel);
  const anim2 = (t: number, dt: number) => {
    wheel.rotation.y += 2.0 * dt;
    wheel.position.y = Math.sin(t);
  };
  const glb2 = sceneToGLB(scene2, {animateFn: anim2});
  const parsed2 = parseGLB(glb2).gltf;
  const hasRotChannel = (parsed2.animations?.[0]?.channels ?? []).some(
    (c: any) => c?.target?.path === 'rotation',
  );
  assert(hasRotChannel, '8b: 2-param animate(t, dt) bakes rotation channel into portable fallback clip');
  const usdz2 = sceneToUSDZ(scene2, {animateFn: anim2});
  const usda2 = extractUsdaFromUsdz(usdz2);
  assert(
    usda2.includes('orient.timeSamples') || usda2.includes('rotateXYZ.timeSamples'),
    '8b: 2-param animate(t, dt) bakes rotation .timeSamples into USDZ',
  );

  // 8c. charCodeAt extractAnimateSourceFromScript scanner handles fast-path, comments, strings, templates, and declarations
  assert(
    extractAnimateSourceFromScript('const x = 1; // no loop here') === null,
    '8c: short-circuits when script does not contain animate',
  );
  assert(
    extractAnimateSourceFromScript(
      '// function animate(dt) {}\n/* const animate = (dt) => {} */\nconst s = "function animate(dt) {}";\nconst t = `animate = (dt) => {}`;',
    ) === null,
    '8c: ignores animate inside comments, strings, and template literals',
  );
  const declSrc = extractAnimateSourceFromScript(
    'const a = 1; function animate(dt) { const o = { k: "}" }; wheel.rotation.y += dt; }',
  );
  assert(
    declSrc === 'function animate(dt) { const o = { k: "}" }; wheel.rotation.y += dt; }',
    `8c: extracts function animate declaration (got ${declSrc})`,
  );
  const arrowSrc = extractAnimateSourceFromScript(
    'const animate = (t, dt) => { if (t > 0) { wheel.position.y = Math.sin(t); } };',
  );
  assert(
    arrowSrc === '(t, dt) => { if (t > 0) { wheel.position.y = Math.sin(t); } }',
    `8c: extracts arrow animate expression (got ${arrowSrc})`,
  );
  const assignSrc = extractAnimateSourceFromScript(
    'let animate = function(dt) { /* } */ wheel.rotation.x += dt; };',
  );
  assert(
    assignSrc === 'function(dt) { /* } */ wheel.rotation.x += dt; }',
    `8c: extracts let-assigned function expression (got ${assignSrc})`,
  );
}

// ============================================================================
// 9. Audit-2 compiler regressions (INTERACT-1/2/6/7/8/12/13/14/16/18, PARITY-6/17)
// ============================================================================
{
  // tslint:disable-next-line:no-any
  const onTickGraph = (gltf: any) => gltf?.extensions?.KHR_interactivity?.graphs?.[0];
  // tslint:disable-next-line:no-any
  const graphPointers = (gltf: any, op: string): string[] => {
    const g = onTickGraph(gltf);
    return (g?.nodes ?? [])
      // tslint:disable-next-line:no-any
      .filter((n: any) => g.declarations[n.declaration]?.op === op)
      // tslint:disable-next-line:no-any
      .map((n: any) => n.configuration?.pointer);
  };
  const boxScene = (name = 'box') => {
    const scene = new THREE.Scene();
    const box = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshStandardMaterial({color: 0x999999}),
    );
    box.name = name;
    scene.add(box);
    return {scene, box};
  };
  // Builds `function (t) { <body> }` closing over `box` without bundler renames.
  // tslint:disable-next-line:no-any
  const fnOver = (names: string[], values: any[], body: string, params = 't') =>
    new Function(...names, `return function (${params}) { ${body} };`)(...values) as (
      t: number,
    ) => void;

  // 9a. INTERACT-1: closure `cube` is 'MyBox'; another node is named 'cube'.
  {
    const scene = new THREE.Scene();
    const myBox = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
    myBox.name = 'MyBox';
    const decoy = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
    decoy.name = 'cube';
    decoy.position.x = 3;
    scene.add(myBox, decoy);
    const gltf = parseGLB(
      sceneToGLB(scene, {animateFn: fnOver(['cube'], [myBox], 'cube.position.y = t;')}),
    ).gltf;
    assert(!gltfHasOnTickInteractivity(gltf), '9a: name-matched wrong node is rejected (no onTick)');
    const myIdx = gltf.nodes.findIndex((n: any) => n.name === 'MyBox');
    const decoyIdx = gltf.nodes.findIndex((n: any) => n.name === 'cube');
    const targets = (gltf.animations?.[0]?.channels ?? []).map((c: any) => c.target?.node);
    assert(targets.includes(myIdx), '9a: baked clip animates the real closure object');
    assert(!targets.includes(decoyIdx), '9a: baked clip leaves the name-matching decoy alone');
    assertClose(myBox.position.y, 0, 1e-9, '9a: probe restores scene state');
  }

  // 9b. INTERACT-12: getObjectByName is case-sensitive (Three returns undefined).
  {
    const {scene, box} = boxScene('Wheel');
    void box;
    const gltf = parseGLB(
      sceneToGLB(scene, {
        animateFn: fnOver(['scene'], [scene], "const w = scene.getObjectByName('wheel'); w.position.x = t;"),
      }),
    ).gltf;
    assert(!gltfHasOnTickInteractivity(gltf), "9b: getObjectByName('wheel') never binds node 'Wheel'");
    const gltfOk = parseGLB(
      sceneToGLB(scene, {
        animateFn: fnOver(['scene'], [scene], "const w = scene.getObjectByName('Wheel'); w.position.x = t;"),
      }),
    ).gltf;
    assert(gltfHasOnTickInteractivity(gltfOk), "9b: exact getObjectByName('Wheel') still compiles");
  }

  // 9c. INTERACT-13: legacy octal literal is rejected.
  {
    const {scene, box} = boxScene();
    const gltf = parseGLB(
      sceneToGLB(scene, {animateFn: fnOver(['box'], [box], 'box.position.x = 010 * t;')}),
    ).gltf;
    assert(!gltfHasOnTickInteractivity(gltf), '9c: legacy octal 010 falls back to the bake');
  }

  // 9d. INTERACT-14 / PARITY-17: divisors / sqrt args that may hit 0 / go negative.
  {
    const cases: Array<[string, boolean]> = [
      ['box.position.x = 1 / (t - 0.1);', false],
      ['box.position.x = t % (t - 1);', false],
      ['box.position.x = Math.sqrt(t - 1);', false],
      ['box.position.x = Math.sqrt(-1) + t;', false],
      ['box.position.x = Math.pow(t - 1, 0.5);', false],
      ['box.position.x = 1 / 0 + t;', false],
      ['box.position.x = Math.sqrt(t) + t / 2;', true],
      ['box.position.x = 1 / (1 + t) + t % 2;', true],
      ['box.position.x = Math.pow(Math.sin(t), 2);', true],
    ];
    for (const [body, ok] of cases) {
      const {scene, box} = boxScene();
      const gltf = parseGLB(sceneToGLB(scene, {animateFn: fnOver(['box'], [box], body)})).gltf;
      assert(
        gltfHasOnTickInteractivity(gltf) === ok,
        `9d: '${body}' ${ok ? 'compiles' : 'falls back to the bake'}`,
      );
    }
  }

  // 9e. INTERACT-2: diamond-shaped / very deep value graphs exceed shared eval limits.
  {
    const diamond =
      'let a = Math.sin(t) * 0.5; ' +
      'a = a * a * 0.5 + a * 0.5; '.repeat(9) +
      'box.position.y = a;';
    const deep = 'let a = Math.sin(t); ' + 'a = a + 0.01; '.repeat(60) + 'box.position.y = a;';
    const shallow = 'let a = Math.sin(t); ' + 'a = a + 0.01; '.repeat(10) + 'box.position.y = a;';
    for (const [label, body, ok] of [
      ['diamond', diamond, false],
      ['deep chain', deep, false],
      ['shallow chain', shallow, true],
    ] as Array<[string, string, boolean]>) {
      const {scene, box} = boxScene();
      const gltf = parseGLB(sceneToGLB(scene, {animateFn: fnOver(['box'], [box], body)})).gltf;
      assert(gltfHasOnTickInteractivity(gltf) === ok, `9e: ${label} ${ok ? 'compiles' : 'falls back'}`);
      if (ok) {
        const vm = createInteractivityVM(gltf, {meshes: []})!;
        for (let i = 0; i < 10; i++) vm.tick(0.1);
        assertClose(gltf.nodes[0].translation[1], Math.sin(1.0) + 0.1, 1e-4, `9e: ${label} VM value`);
      }
    }
  }

  // 9f. INTERACT-16: rAF-style (isMs) callbacks never receive a numeric 2nd arg.
  {
    const {scene, box} = boxScene();
    const res = compileAnimateToOnTick({
      animateFn: fnOver(['box'], [box], 'box.position.x = t + frame;', 't, frame'),
      takesDt: false,
      isMs: true,
      scene,
      nodeObjects: [box],
      gltfNodes: [{name: 'box'}],
      materialObjects: [box.material],
      gltfMaterials: [{}],
    });
    assert(res === null, '9f: isMs callback with a 2nd parameter is not compiled');
  }

  // 9g. INTERACT-18: read-only targets read live values (pointer/get), never a frozen snapshot.
  {
    const scene = new THREE.Scene();
    const a = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
    a.name = 'a';
    const b = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
    b.name = 'b';
    b.position.x = 2;
    scene.add(a, b);
    scene.userData.animBindings = {a, b};
    const gltf = parseGLB(
      sceneToGLB(scene, {animateFn: fnOver(['a', 'b'], [a, b], 'a.position.y = b.position.x + t;')}),
    ).gltf;
    assert(gltfHasOnTickInteractivity(gltf), '9g: read of an identity-bound node compiles');
    const bIdx = gltf.nodes.findIndex((n: any) => n.name === 'b');
    const aIdx = gltf.nodes.findIndex((n: any) => n.name === 'a');
    assert(
      graphPointers(gltf, 'pointer/get').includes(`/nodes/${bIdx}/translation`),
      '9g: read-only translation is a live pointer/get',
    );
    const vm = createInteractivityVM(gltf, {meshes: []})!;
    gltf.nodes[bIdx].translation = [5, 0, 0]; // another graph/clip moved b
    vm.tick(0.25);
    vm.tick(0.25);
    assertClose(gltf.nodes[aIdx].translation[1], 5.5, 1e-4, '9g: a.y follows live b.x');

    // Same read via a name-inferred binding cannot be verified -> bake.
    delete scene.userData.animBindings;
    const gltf2 = parseGLB(
      sceneToGLB(scene, {animateFn: fnOver(['a', 'b'], [a, b], 'a.position.y = b.position.x + t;')}),
    ).gltf;
    assert(!gltfHasOnTickInteractivity(gltf2), '9g: unverifiable name-inferred read-only binding falls back');

    // Read-only Euler rotation has no exact pointer form -> bake.
    scene.userData.animBindings = {a, b};
    const gltf3 = parseGLB(
      sceneToGLB(scene, {animateFn: fnOver(['a', 'b'], [a, b], 'a.position.y = b.rotation.y + t;')}),
    ).gltf;
    assert(!gltfHasOnTickInteractivity(gltf3), '9g: read-only rotation falls back');
  }

  // 9h. INTERACT-6 / PARITY-6: opacity on a non-transparent material never forces BLEND.
  {
    const {scene, box} = boxScene();
    (box.material as any).transparent = false;
    const gltf = parseGLB(
      sceneToGLB(scene, {
        animateFn: fnOver(['box'], [box], 'box.position.y = t; box.material.opacity = 0.5 + 0.5 * Math.sin(t);'),
      }),
    ).gltf;
    assert(gltfHasOnTickInteractivity(gltf), '9h: position + opaque opacity compiles');
    assert(gltf.materials[0].alphaMode !== 'BLEND', '9h: opaque material keeps its alphaMode');
    assert(
      !graphPointers(gltf, 'pointer/set').some((p) => p.includes('baseColorFactor')),
      '9h: no alpha write for an opaque material',
    );
    const bakedAlpha = (gltf.animations?.[0]?.channels ?? []).some((c: any) =>
      String(c.target?.extensions?.KHR_animation_pointer?.pointer ?? '').includes('baseColorFactor'),
    );
    assert(!bakedAlpha, '9h: fallback clip bakes no alpha track for an opaque material');

    const {scene: s2, box: b2} = boxScene();
    (b2.material as any).transparent = true;
    const gltf2 = parseGLB(
      sceneToGLB(s2, {animateFn: fnOver(['box'], [b2], 'box.material.opacity = 0.5 + 0.5 * Math.sin(t);')}),
    ).gltf;
    assert(gltf2.materials[0].alphaMode === 'BLEND', '9h: transparent material opacity still lowers to BLEND');
  }

  // 9i. INTERACT-7: explicit black emissive + emissiveMap must not start glowing.
  {
    const tex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    tex.needsUpdate = true;
    const mat = new THREE.MeshStandardMaterial({emissive: 0x000000, emissiveMap: tex});
    const em = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat);
    em.name = 'em';
    const scene = new THREE.Scene();
    scene.add(em);
    const gltf = parseGLB(
      sceneToGLB(scene, {animateFn: fnOver(['em'], [em], 'em.material.emissiveIntensity = 1 + Math.sin(t);')}),
    ).gltf;
    const ef = gltf.materials[0].emissiveFactor;
    assert(
      !Array.isArray(ef) || (ef[0] === 0 && ef[1] === 0 && ef[2] === 0),
      `9i: black emissive keeps a zero emissiveFactor (got ${JSON.stringify(ef)})`,
    );
  }

  // 9j. INTERACT-8: three-live portability keeps the fallback clip when other
  //     interactivity is merged later (the merge may overflow).
  {
    const {scene, box} = boxScene();
    box.userData.interactivity = {
      onSelect: {action: 'toggleTransform', property: 'translation', to: [0, 1, 0]},
    };
    const diags: LoweringDiagnostic[] = [];
    const gltf = parseGLB(
      sceneToGLB(scene, {
        portability: 'three-live',
        diagnosticsOut: diags,
        animateFn: fnOver(['box'], [box], 'box.rotation.y = t;'),
      }),
    ).gltf;
    assert(gltfHasOnTickInteractivity(gltf), '9j: onTick merged with onSelect graph');
    assert(
      gltf.animations?.length === 1 && gltf.animations[0].extras?.supersededByInteractivity === true,
      '9j: superseded fallback clip retained in three-live mode with other interactivity',
    );
  }

  // 9k. COMPILER-R-1: closures swapped by name touch the same write set, but the
  //     headless graph run must reproduce the observed values.
  {
    const scene = new THREE.Scene();
    const na = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
    na.name = 'a';
    const nb = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
    nb.name = 'b';
    scene.add(na, nb);
    const body = 'a.position.x = t; b.position.x = 2 * t;';
    const swapped = parseGLB(
      sceneToGLB(scene, {animateFn: fnOver(['a', 'b'], [nb, na], body)}),
    ).gltf;
    assert(!gltfHasOnTickInteractivity(swapped), '9k: swapped name bindings are rejected');
    assertClose(na.position.x, 0, 1e-12, '9k: probe restores a');
    assertClose(nb.position.x, 0, 1e-12, '9k: probe restores b');
    const straight = parseGLB(
      sceneToGLB(scene, {animateFn: fnOver(['a', 'b'], [na, nb], body)}),
    ).gltf;
    assert(gltfHasOnTickInteractivity(straight), '9k: correct name bindings still compile');
    // Rotation + state + opacity/emissive paths are value-verified without false rejections.
    const {scene: s2, box} = boxScene();
    (box.material as any).transparent = true;
    const rich = parseGLB(
      sceneToGLB(s2, {
        animateFn: fnOver(
          ['box'],
          [box],
          'box.rotation.x = t; box.rotation.y += 0.5 * t; box.scale.x = 1 + Math.sin(t) * 0.5; ' +
            'box.material.opacity = 0.5 + 0.25 * Math.cos(t); box.material.emissiveIntensity = t; ' +
            'box.visible = Math.sin(t) > 0;',
        ),
      }),
    ).gltf;
    assert(gltfHasOnTickInteractivity(rich), '9k: rotation/state/material/visibility graph passes value check');
  }

  // 9l. COMPILER-R-2 / R-3: overflow to Infinity and geometric state growth are
  //     rejected; squares are known non-negative.
  {
    const cases: Array<[string, boolean]> = [
      ['box.position.x = Math.min(Math.pow(2, t), 5);', false],
      ['box.position.x = Math.pow(t, 2) * 0.01;', true],
      ['box.scale.x *= 1.01;', false],
      ['box.scale.x = box.scale.x * 2 + t;', false],
      ['box.scale.x *= 0.99;', true],
      ['box.position.x += 0.1;', true],
      ['const s = Math.sin(t) - 0.5; box.position.x = Math.sqrt(s * s);', true],
      ['box.position.x = Math.tan(t) * 0 + t;', true],
    ];
    for (const [body, ok] of cases) {
      const {scene, box} = boxScene();
      const gltf = parseGLB(sceneToGLB(scene, {animateFn: fnOver(['box'], [box], body)})).gltf;
      assert(
        gltfHasOnTickInteractivity(gltf) === ok,
        `9l: '${body}' ${ok ? 'compiles' : 'falls back to the bake'}`,
      );
    }
  }
}

console.log(`Animate-to-onTick tests: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
