/**
 * @license
 * Copyright 2026 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

/**
 * @fileoverview Regression tests for the audit-2 animation / morph / skin /
 * USD lowering fixes (ANIM-1..24, PARITY-8).
 */

import * as fs from 'fs';
import * as path from 'path';

import * as THREE from '../src/three-author';
import {decimateTrack, generateUSDA, sceneToGLB} from '../src/three-convert';
import {parseGLB} from '../src/glb-utils';
import {resetCompilerState} from '../src/compiler-state';

let passed = 0;
let failed = 0;

function assert(cond: unknown, msg: string): void {
  if (cond) {
    passed++;
    console.log(`  PASS: ${msg}`);
  } else {
    failed++;
    console.error(`  FAIL: ${msg}`);
  }
}

// tslint:disable-next-line:no-any
function readF32(gltf: any, bin: ArrayBuffer | Uint8Array, accIdx: number): Float32Array {
  const acc = gltf.accessors[accIdx];
  const bv = gltf.bufferViews[acc.bufferView];
  const comps =
    acc.type === 'MAT4' ? 16 : acc.type === 'VEC4' ? 4 : acc.type === 'VEC3' ? 3 : acc.type === 'VEC2' ? 2 : 1;
  const byteOffset = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);
  const count = acc.count * comps;
  const out = new Float32Array(count);
  const view =
    bin instanceof Uint8Array
      ? new DataView(bin.buffer, bin.byteOffset + byteOffset, count * 4)
      : new DataView(bin, byteOffset, count * 4);
  for (let i = 0; i < count; i++) out[i] = view.getFloat32(i * 4, true);
  return out;
}

/** Linear sampler evaluation (STEP / LINEAR) of a glTF channel at `t`. */
function sampleLinear(times: Float32Array, values: Float32Array, comps: number, t: number): number[] {
  const n = times.length;
  if (t <= times[0]!) return Array.from(values.subarray(0, comps));
  if (t >= times[n - 1]!) return Array.from(values.subarray((n - 1) * comps, n * comps));
  let i = 0;
  while (i < n - 2 && times[i + 1]! < t) i++;
  const a = (t - times[i]!) / (times[i + 1]! - times[i]!);
  const out: number[] = [];
  for (let c = 0; c < comps; c++) {
    out.push(values[i * comps + c]! * (1 - a) + values[(i + 1) * comps + c]! * a);
  }
  return out;
}

// tslint:disable-next-line:no-any
function evalMorphZ(gltf: any, bin: any, meshIdx: number, nodeIdx: number, t: number, vert: number): number {
  const prim = gltf.meshes[meshIdx].primitives[0];
  const base = readF32(gltf, bin, prim.attributes.POSITION);
  const anim = gltf.animations[0];
  // tslint:disable-next-line:no-any
  const ch = anim.channels.find((c: any) => c.target.node === nodeIdx && c.target.path === 'weights');
  const samp = anim.samplers[ch.sampler];
  const K = prim.targets.length;
  const w = sampleLinear(readF32(gltf, bin, samp.input), readF32(gltf, bin, samp.output), K, t);
  let z = base[vert * 3 + 2]!;
  for (let k = 0; k < K; k++) {
    if (Math.abs(w[k]!) < 1e-9) continue;
    z += readF32(gltf, bin, prim.targets[k].POSITION)[vert * 3 + 2]! * w[k]!;
  }
  return z;
}

console.log('=== Audit-2 animation lowering regressions ===');

// ANIM-1: temporally aliased vertex animation is reported (TL114), smooth motion is not.
{
  const run = (freq: number) => {
    resetCompilerState();
    const scene = new THREE.Scene();
    const geo = new THREE.PlaneGeometry(4, 1, 16, 1);
    const pos = geo.attributes.position as any;
    const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial());
    mesh.name = `Wave${freq}`;
    scene.add(mesh);
    const diags: any[] = [];
    sceneToGLB(scene as any, {
      animateFn: (t: number) => {
        for (let i = 0; i < pos.count; i++) {
          pos.setZ(i, 0.5 * Math.sin(3 * pos.getX(i) - 2 * Math.PI * freq * t));
        }
        pos.needsUpdate = true;
      },
      duration: 4,
      fps: 30,
      diagnosticsOut: diags,
    });
    return diags.filter((d) => d.code === 'TL114' && /deviates by up to/.test(d.message));
  };
  const aliased = run(2);
  assert(aliased.length === 1, `High-frequency wave (f=2) reports baked vertex-animation error (got ${aliased.length})`);
  const smooth = run(0.25);
  assert(smooth.length === 0, `Slow wave (f=0.25) bakes within tolerance without a diagnostic (got ${smooth.length})`);
}

// ANIM-4: capture budget exhaustion thins captures over the full timeline instead of truncating it.
{
  resetCompilerState();
  const scene = new THREE.Scene();
  const meshes: any[] = [];
  for (let m = 0; m < 2; m++) {
    const geo = new THREE.PlaneGeometry(1, 1, 99, 79); // 100 x 80 = 8000 vertices
    const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial());
    mesh.name = `Big${m}`;
    mesh.position.x = m * 2;
    scene.add(mesh);
    meshes.push(mesh);
  }
  const diags: any[] = [];
  const glb = sceneToGLB(scene as any, {
    animateFn: (t: number) => {
      for (const mesh of meshes) {
        const pos = mesh.geometry.attributes.position;
        for (let i = 0; i < pos.count; i++) pos.setZ(i, t);
        pos.needsUpdate = true;
      }
    },
    duration: 4,
    fps: 15,
    diagnosticsOut: diags,
  });
  const {gltf, bin} = parseGLB(glb);
  for (let m = 0; m < 2; m++) {
    const nodeIdx = gltf.nodes.findIndex((n: any) => n.name === `Big${m}`);
    const meshIdx = gltf.nodes[nodeIdx].mesh;
    const zEnd = evalMorphZ(gltf, bin, meshIdx, nodeIdx, 4.0, 0);
    const zMid = evalMorphZ(gltf, bin, meshIdx, nodeIdx, 3.0, 0);
    assert(Math.abs(zEnd - 4.0) < 0.05, `Big${m} reaches z=4 at the end of the timeline (got ${zEnd.toFixed(3)})`);
    assert(Math.abs(zMid - 3.0) < 0.15, `Big${m} follows z=t at t=3 (got ${zMid.toFixed(3)})`);
  }
  assert(
    !diags.some((d) => /timeline truncated/.test(d.message)),
    'Thinned capture does not truncate the timeline',
  );
}

// ANIM-22: per-frame geometry replacement is reported and restored.
{
  resetCompilerState();
  const scene = new THREE.Scene();
  const geoA = new THREE.BoxGeometry(1, 1, 1);
  const geoB = new THREE.BoxGeometry(2, 2, 2);
  const mesh = new THREE.Mesh(geoA, new THREE.MeshStandardMaterial());
  mesh.name = 'Swapper';
  scene.add(mesh);
  const diags: any[] = [];
  sceneToGLB(scene as any, {
    animateFn: (t: number) => {
      mesh.geometry = t > 0.5 ? geoB : geoA;
    },
    duration: 1,
    fps: 10,
    diagnosticsOut: diags,
  });
  assert(
    diags.some((d) => d.code === 'TL114' && d.symbol === 'Mesh.geometry' && d.nodeName === 'Swapper'),
    'mesh.geometry replacement during animate() emits TL114',
  );
  assert(mesh.geometry === geoA, 'Original geometry restored after the bake');
}

// ANIM-5: relative morph targets keep their NORMAL deltas.
{
  resetCompilerState();
  const scene = new THREE.Scene();
  const geo = new THREE.BoxGeometry(1, 1, 1);
  const n = geo.attributes.position.count;
  geo.morphAttributes.position = [new THREE.BufferAttribute(new Float32Array(n * 3).fill(0.1), 3)];
  geo.morphAttributes.normal = [new THREE.BufferAttribute(new Float32Array(n * 3).fill(0.2), 3)];
  geo.morphTargetsRelative = true;
  const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial());
  mesh.updateMorphTargets();
  scene.add(mesh);
  const {gltf, bin} = parseGLB(sceneToGLB(scene as any));
  const tg = gltf.meshes[0].primitives[0].targets[0];
  assert(typeof tg.NORMAL === 'number', 'Relative morph target exports NORMAL delta');
  assert(Math.abs(readF32(gltf, bin, tg.NORMAL)[0]! - 0.2) < 1e-6, 'Relative NORMAL delta is emitted as-is');
}

// ANIM-6 / PARITY-8: more than 16 morph targets emit TL114 (with dropped active influence).
{
  resetCompilerState();
  const scene = new THREE.Scene();
  const geo = new THREE.BoxGeometry(1, 1, 1);
  const n = geo.attributes.position.count;
  const targets: any[] = [];
  for (let k = 0; k < 20; k++) {
    targets.push(new THREE.BufferAttribute(new Float32Array(n * 3).fill(0.01 * k), 3));
  }
  geo.morphAttributes.position = targets;
  geo.morphTargetsRelative = true;
  const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial());
  mesh.name = 'ManyMorphs';
  mesh.updateMorphTargets();
  mesh.morphTargetInfluences![19] = 1;
  scene.add(mesh);
  const diags: any[] = [];
  const {gltf} = parseGLB(sceneToGLB(scene as any, {diagnosticsOut: diags}));
  assert(gltf.meshes[0].primitives[0].targets.length === 16, 'Morph targets capped at 16');
  assert(
    diags.some(
      (d) =>
        d.code === 'TL114' &&
        d.symbol === 'BufferGeometry.morphAttributes' &&
        d.nodeName === 'ManyMorphs' &&
        /dropped targets are active/.test(d.message),
    ),
    '>16 morph targets with an active dropped influence emit TL114',
  );
}

// ANIM-24: a missing morph array keeps a zero-delta placeholder (index alignment).
{
  resetCompilerState();
  const scene = new THREE.Scene();
  const geo = new THREE.BoxGeometry(1, 1, 1);
  const n = geo.attributes.position.count;
  geo.morphAttributes.position = [
    new THREE.BufferAttribute(new Float32Array(n * 3).fill(0.1), 3),
    {} as any,
    new THREE.BufferAttribute(new Float32Array(n * 3).fill(0.3), 3),
  ];
  geo.morphTargetsRelative = true;
  const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial());
  mesh.morphTargetInfluences = [0, 0, 0.5];
  scene.add(mesh);
  const {gltf, bin} = parseGLB(sceneToGLB(scene as any));
  const tgs = gltf.meshes[0].primitives[0].targets;
  assert(tgs.length === 3, `Missing morph array keeps a placeholder target (got ${tgs.length})`);
  assert(readF32(gltf, bin, tgs[1].POSITION)[0] === 0, 'Placeholder target is a zero delta');
  assert(Math.abs(readF32(gltf, bin, tgs[2].POSITION)[0]! - 0.3) < 1e-6, 'Third target stays at index 2');
  assert(gltf.meshes[0].weights[2] === 0.5, 'Influence index stays aligned with target order');
}


// tslint:disable-next-line:no-any
function channelFor(gltf: any, animIdx: number, pred: (c: any) => boolean): any {
  const anim = gltf.animations[animIdx];
  const ch = anim.channels.find(pred);
  return ch ? {ch, samp: anim.samplers[ch.sampler]} : null;
}

// ANIM-2: mixer clips bind inside the mixer root (two cloned rigs with the same node names).
{
  resetCompilerState();
  const scene = new THREE.Scene();
  const arms: any[] = [];
  for (let r = 0; r < 2; r++) {
    const rig = new THREE.Group();
    rig.name = `Rig${r}`;
    const arm = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
    arm.name = 'Arm';
    rig.add(arm);
    scene.add(rig);
    arms.push(arm);
    const clip = new THREE.AnimationClip(`Wave${r}`, 1, [
      new THREE.VectorKeyframeTrack('Arm.position', [0, 1], [0, 0, 0, r + 1, 0, 0]),
    ]);
    new THREE.AnimationMixer(rig).clipAction(clip).play();
  }
  const {gltf} = parseGLB(sceneToGLB(scene as any));
  const nodeOf = (arm: any) => gltf.nodes.findIndex((n: any, i: number) => n.name === 'Arm' && gltf.nodes.filter((m: any) => m.name === 'Arm').indexOf(n) === arms.indexOf(arm));
  const targets = (gltf.animations ?? []).map((a: any) => a.channels[0]?.target?.node);
  assert(targets.length === 2, `Both rig clips exported (got ${targets.length})`);
  assert(targets[0] !== targets[1], `Each mixer clip drives its own rig's Arm (targets ${targets.join(',')})`);
  assert(nodeOf(arms[1]) === targets[1], 'Second clip targets the second Arm node');
}

// ANIM-7: duplicate / negative keyframe times become strictly increasing glTF input.
{
  resetCompilerState();
  const scene = new THREE.Scene();
  const box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
  box.name = 'Box';
  scene.add(box);
  const box2 = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
  box2.name = 'Box2';
  scene.add(box2);
  scene.animations = [
    new THREE.AnimationClip('Jumps', 2, [
      new THREE.VectorKeyframeTrack('Box.position', [0, 1, 1, 2], [0, 0, 0, 1, 0, 0, 5, 0, 0, 6, 0, 0]),
      new THREE.VectorKeyframeTrack('Box2.position', [-1, 0.5, 1], [-2, 0, 0, 1, 0, 0, 2, 0, 0]),
    ]),
  ];
  const {gltf, bin} = parseGLB(sceneToGLB(scene as any));
  let allIncreasing = true;
  for (const smp of gltf.animations[0].samplers) {
    const t = readF32(gltf, bin, smp.input);
    for (let k = 1; k < t.length; k++) if (!(t[k]! > t[k - 1]!)) allIncreasing = false;
    if (t[0]! < 0) allIncreasing = false;
  }
  assert(allIncreasing, 'All sampler inputs are strictly increasing and non-negative');
  const c2 = channelFor(gltf, 0, (c: any) => gltf.nodes[c.target.node].name === 'Box2');
  const t2 = readF32(gltf, bin, c2.samp.input);
  const v2 = readF32(gltf, bin, c2.samp.output);
  assert(t2[0] === 0 && Math.abs(v2[0]!) < 1e-5, `Negative key trimmed with interpolated key at t=0 (x=${v2[0]})`);
  const c1 = channelFor(gltf, 0, (c: any) => gltf.nodes[c.target.node].name === 'Box');
  const v1 = readF32(gltf, bin, c1.samp.output);
  const t1 = readF32(gltf, bin, c1.samp.input);
  const x = (tm: number) => sampleLinear(t1, v1, 3, tm)[0]!;
  assert(Math.abs(x(0.999) - 1) < 0.01 && Math.abs(x(1.01) - 5.01) < 0.02, 'Duplicate-time discontinuity preserved as a jump');
}

// ANIM-8 / ANIM-11: named morph influences resolve; unsupported tracks emit TL114; animation constants exported.
{
  resetCompilerState();
  assert(
    THREE.InterpolateSmooth === 2302 && THREE.InterpolateDiscrete === 2300 && THREE.InterpolateLinear === 2301 &&
      THREE.LoopOnce === 2200 && THREE.LoopRepeat === 2201 && THREE.LoopPingPong === 2202 &&
      THREE.AdditiveAnimationBlendMode === 2501 && THREE.ZeroSlopeEnding === 2401,
    'Sandbox THREE exports animation interpolation / loop / blend constants',
  );
  const scene = new THREE.Scene();
  const geo = new THREE.BoxGeometry(1, 1, 1);
  const n = geo.attributes.position.count;
  geo.morphAttributes.position = [
    new THREE.BufferAttribute(new Float32Array(n * 3).fill(0.1), 3),
    new THREE.BufferAttribute(new Float32Array(n * 3).fill(0.2), 3),
  ];
  geo.morphTargetsRelative = true;
  const tex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  tex.needsUpdate = true;
  const cube = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({map: tex}));
  cube.name = 'Cube';
  cube.updateMorphTargets();
  cube.morphTargetDictionary = {frown: 0, smile: 1};
  scene.add(cube);
  scene.animations = [
    new THREE.AnimationClip('Face', 1, [
      new THREE.NumberKeyframeTrack('Cube.morphTargetInfluences[smile]', [0, 1], [0, 1]),
      new THREE.VectorKeyframeTrack('Cube.material.map.offset', [0, 1], [0, 0, 1, 0]),
    ]),
  ];
  const diags: any[] = [];
  const {gltf, bin} = parseGLB(sceneToGLB(scene as any, {diagnosticsOut: diags}));
  const w = channelFor(gltf, 0, (c: any) => c.target.path === 'weights');
  assert(Boolean(w), 'Named morphTargetInfluences[smile] track exports a weights channel');
  if (w) {
    const wv = readF32(gltf, bin, w.samp.output);
    assert(wv[wv.length - 1] === 1 && wv[wv.length - 2] === 0, 'smile resolves to morph target index 1');
  }
  assert(
    diags.some((d) => d.code === 'TL114' && /material\.map\.offset/.test(d.message)),
    'Unsupported material.map.offset track emits TL114',
  );
}

// ANIM-12: synthesized CUBICSPLINE reproduces Three.js smooth interpolation (mixer playback).
{
  resetCompilerState();
  const scene = new THREE.Scene();
  const box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
  box.name = 'Smooth';
  scene.add(box);
  const times = [0, 1, 2, 4];
  const xs = [0, 1, 3, 3.5];
  const vals: number[] = [];
  for (const x of xs) vals.push(x, 0, 0);
  const clip = new THREE.AnimationClip('Ease', 4, [
    new THREE.VectorKeyframeTrack('Smooth.position', times, vals, THREE.InterpolateSmooth),
  ]);
  scene.animations = [clip];
  const {gltf, bin} = parseGLB(sceneToGLB(scene as any));
  const c = channelFor(gltf, 0, (ch: any) => ch.target.path === 'translation');
  assert(c && c.samp.interpolation === 'CUBICSPLINE', 'InterpolateSmooth exports CUBICSPLINE');
  const tin = readF32(gltf, bin, c.samp.input);
  const out = readF32(gltf, bin, c.samp.output);
  const hermite = (t: number): number => {
    let k = 0;
    while (k < tin.length - 2 && tin[k + 1]! <= t) k++;
    const td = tin[k + 1]! - tin[k]!;
    const s = (t - tin[k]!) / td;
    const v0 = out[(k * 3 + 1) * 3]!;
    const b0 = out[(k * 3 + 2) * 3]!;
    const v1 = out[((k + 1) * 3 + 1) * 3]!;
    const a1 = out[(k + 1) * 3 * 3]!;
    const s2 = s * s;
    const s3 = s2 * s;
    return (2 * s3 - 3 * s2 + 1) * v0 + td * (s3 - 2 * s2 + s) * b0 + (-2 * s3 + 3 * s2) * v1 + td * (s3 - s2) * a1;
  };
  // Review ANIM-R-3: continuous render-loop playback (first update(0)); from
  // the second iteration on, Three.js uses WrapAround endings at both ends.
  const probe = box.clone();
  const mixer = new THREE.AnimationMixer(probe);
  const action = mixer.clipAction(clip).play();
  mixer.update(0);
  let maxErr = 0;
  let firstLoopErr = 0;
  for (let step = 1; step <= 240; step++) {
    mixer.update(0.05);
    const elapsed = step * 0.05;
    const err = Math.abs(probe.position.x - hermite(action.time));
    if (elapsed > 4.001) maxErr = Math.max(maxErr, err);
    else firstLoopErr = Math.max(firstLoopErr, err);
  }
  assert(maxErr < 1e-4, `CUBICSPLINE matches Three.js steady-state loops 2-3 under AnimationMixer (max err ${maxErr.toExponential(2)})`);
  assert(firstLoopErr > 1e-3, `First Three.js iteration differs (history-dependent start ending, err ${firstLoopErr.toFixed(3)})`);
  resetCompilerState();
  const diags: any[] = [];
  sceneToGLB(scene as any, {diagnosticsOut: diags});
  assert(
    diags.some((d) => d.code === 'TL114' && /Ease/.test(d.message) && /first iteration/.test(d.message)),
    'First-iteration cubic ending difference emits TL114',
  );
}

// ANIM-13: animate() exceptions are reported.
{
  resetCompilerState();
  const scene = new THREE.Scene();
  const box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
  scene.add(box);
  const diags: any[] = [];
  sceneToGLB(scene as any, {
    animateFn: (t: number) => {
      box.position.x = t;
      if (t > 0.5) throw new Error('boom');
    },
    duration: 1,
    fps: 10,
    diagnosticsOut: diags,
  });
  assert(
    diags.some((d) => d.code === 'TL114' && d.symbol === 'animate' && /boom/.test(d.message) && /not called after/.test(d.message)),
    'Throwing animate() emits TL114 with the first error and freeze time',
  );
}

// ANIM-14: scale-0 visibility fallback pops instantly even when scale is animated.
{
  resetCompilerState();
  const scene = new THREE.Scene();
  const box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
  box.name = 'Blinker';
  scene.add(box);
  const {gltf, bin} = parseGLB(
    sceneToGLB(scene as any, {
      animateFn: (t: number) => {
        box.scale.setScalar(1 + 0.5 * t);
        box.visible = t < 0.5 || t > 1.5;
      },
      duration: 2,
      fps: 4,
    }),
  );
  const nodeIdx = gltf.nodes.findIndex((nd: any) => nd.name === 'Blinker');
  const c = channelFor(gltf, 0, (ch: any) => ch.target.node === nodeIdx && ch.target.path === 'scale');
  const st = readF32(gltf, bin, c.samp.input);
  const sv = readF32(gltf, bin, c.samp.output);
  const sx = (t: number) => sampleLinear(st, sv, 3, t)[0]!;
  assert(Math.abs(sx(0.4) - 1.2) < 0.01, `Visible frames keep the animated scale up to the edge (x(0.4)=${sx(0.4).toFixed(3)})`);
  assert(sx(0.5) === 0, `Scale is 0 from the hide edge (x(0.5)=${sx(0.5)})`);
  assert(Math.abs(sx(1.74)) < 1e-3, `Hidden span stays at 0 until the show edge (x(1.74)=${sx(1.74).toFixed(3)})`);
  assert(Math.abs(sx(1.75) - 1.875) < 0.01, `Scale pops back at the show edge (x(1.75)=${sx(1.75).toFixed(3)})`);
}

// ANIM-17: action timeScale is baked; LoopOnce noted; additive actions skipped with TL114.
{
  resetCompilerState();
  const scene = new THREE.Scene();
  const mk = (name: string) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
    m.name = name;
    scene.add(m);
    return m;
  };
  const a = mk('Fast');
  const b = mk('Once');
  const c = mk('Add');
  const fast = new THREE.AnimationMixer(a).clipAction(
    new THREE.AnimationClip('FastClip', 2, [new THREE.VectorKeyframeTrack('.position', [0, 2], [0, 0, 0, 1, 0, 0])]),
  );
  fast.timeScale = 2;
  fast.play();
  const once = new THREE.AnimationMixer(b).clipAction(
    new THREE.AnimationClip('OnceClip', 1, [new THREE.VectorKeyframeTrack('.position', [0, 1], [0, 0, 0, 1, 0, 0])]),
  );
  once.setLoop(THREE.LoopOnce, 1);
  once.play();
  const add = new THREE.AnimationMixer(c).clipAction(
    new THREE.AnimationClip('AddClip', 1, [new THREE.VectorKeyframeTrack('.position', [0, 1], [0, 0, 0, 1, 0, 0])]),
  );
  add.blendMode = THREE.AdditiveAnimationBlendMode;
  add.play();
  const diags: any[] = [];
  const {gltf, bin} = parseGLB(sceneToGLB(scene as any, {diagnosticsOut: diags}));
  const names = (gltf.animations ?? []).map((an: any) => an.name);
  const fi = names.indexOf('FastClip');
  assert(fi >= 0, 'timeScaled clip exported');
  if (fi >= 0) {
    const t = readF32(gltf, bin, gltf.animations[fi].samplers[0].input);
    assert(Math.abs(t[t.length - 1]! - 1) < 1e-6, `timeScale=2 halves key times (end ${t[t.length - 1]})`);
  }
  assert(!names.includes('AddClip'), 'Additive action clip is not exported as absolute animation');
  assert(diags.some((d) => d.code === 'TL114' && /AdditiveAnimationBlendMode/.test(d.message)), 'Additive action emits TL114');
  assert(diags.some((d) => d.code === 'TL114' && /OnceClip/.test(d.message) && /LoopOnce/.test(d.message)), 'LoopOnce action emits TL114');
}

// ANIM-18: animated UV offset folds texture center/repeat like the static transform.
{
  resetCompilerState();
  const scene = new THREE.Scene();
  const tex = new THREE.DataTexture(new Uint8Array([255, 0, 0, 255]), 1, 1);
  tex.needsUpdate = true;
  tex.center.set(0.5, 0.5);
  tex.repeat.set(2, 2);
  const box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({map: tex}));
  scene.add(box);
  const {gltf, bin} = parseGLB(
    sceneToGLB(scene as any, {
      animateFn: (t: number) => {
        tex.offset.x = 0.1 * t;
      },
      duration: 2,
      fps: 4,
    }),
  );
  const c = channelFor(gltf, 0, (ch: any) => /KHR_texture_transform\/offset$/.test(ch.target?.extensions?.KHR_animation_pointer?.pointer ?? ''));
  const v = readF32(gltf, bin, c.samp.output);
  assert(Math.abs(v[0]! - -0.5) < 1e-5 && Math.abs(v[v.length - 2]! - -0.3) < 1e-5, `UV offset track folds center/repeat (${v[0]} .. ${v[v.length - 2]})`);
  const st = gltf.materials[0].pbrMetallicRoughness.baseColorTexture.extensions.KHR_texture_transform;
  assert(Math.abs(st.offset[0] - -0.5) < 1e-5 && st.scale?.[0] === 2, 'Static transform keeps folded offset + repeat scale');
}

// ANIM-21: quaternion decimation error is measured against slerp (glTF LINEAR).
{
  const qz = (deg: number) => {
    const h = (deg * Math.PI) / 360;
    return [0, 0, Math.sin(h), Math.cos(h)];
  };
  const times = new Float32Array([0, 0.25, 1]);
  // 27.79 deg is exactly the nlerp midpoint at u=0.25 between 0 and 120 deg; slerp gives 30 deg.
  const nl = [0, 0, 0.25 * qz(120)[2]!, 0.75 + 0.25 * qz(120)[3]!];
  const nlLen = Math.hypot(...nl);
  const onNlerp = new Float32Array([...qz(0), ...nl.map((x) => x / nlLen), ...qz(120)]);
  const onSlerp = new Float32Array([...qz(0), ...qz(30), ...qz(120)]);
  assert(decimateTrack(times, onNlerp, 4, true, 1e-3).times.length === 3, 'Key off the slerp path is kept');
  assert(decimateTrack(times, onSlerp, 4, true, 1e-3).times.length === 2, 'Key on the slerp path is dropped');
}

// ANIM-3: USDZ morph animation binds skel:animationSource on a Skeleton, not on the Mesh.
{
  resetCompilerState();
  const scene = new THREE.Scene();
  const geo = new THREE.BoxGeometry(1, 1, 1);
  const n = geo.attributes.position.count;
  geo.morphAttributes.position = [new THREE.BufferAttribute(new Float32Array(n * 3).fill(0.2), 3)];
  geo.morphTargetsRelative = true;
  const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial());
  mesh.name = 'Blob';
  mesh.updateMorphTargets();
  scene.add(mesh);
  scene.animations = [new THREE.AnimationClip('Puff', 1, [new THREE.NumberKeyframeTrack('Blob.morphTargetInfluences[0]', [0, 1], [0, 1])])];
  const usda = generateUSDA(sceneToGLB(scene as any));
  const lines = usda.split('\n');
  let srcOk = true;
  let srcCount = 0;
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i]!.startsWith('rel skel:animationSource')) continue;
    srcCount++;
    let j = i - 1;
    while (j >= 0 && !lines[j]!.startsWith('def ')) j--;
    if (!lines[j]!.startsWith('def Skeleton')) srcOk = false;
  }
  assert(srcCount >= 1 && srcOk, `Every skel:animationSource is authored on a Skeleton prim (${srcCount})`);
  assert(/def Skeleton "Blob_MorphSkel"/.test(usda) && /rel skel:skeleton = <\/Root\/Blob_MorphSkel>/.test(usda), 'Morph mesh binds its own animated Skeleton');
  assert(/def Skeleton "Blob_MorphSkel"[\s\S]*def SkelAnimation "MorphAnim"[\s\S]*blendShapeWeights\.timeSamples/.test(usda), 'SkelAnimation lives under the per-mesh Skeleton');
  assert(!/def Skeleton "MorphSkeleton"/.test(usda), 'Review ANIM-R-7: unused shared MorphSkeleton is not emitted');
}

// ANIM-16: USD skeleton follows an animated non-joint ancestor (moving character group).
{
  resetCompilerState();
  const scene = new THREE.Scene();
  const group = new THREE.Group();
  group.name = 'Mover';
  scene.add(group);
  const geo = new THREE.BoxGeometry(1, 1, 1);
  const cnt = geo.attributes.position.count;
  const si = new Uint16Array(cnt * 4);
  const sw = new Float32Array(cnt * 4);
  for (let i = 0; i < cnt; i++) sw[i * 4] = 1;
  geo.setAttribute('skinIndex', new THREE.BufferAttribute(si, 4));
  geo.setAttribute('skinWeight', new THREE.BufferAttribute(sw, 4));
  const bone = new THREE.Bone();
  bone.name = 'Hip';
  const mesh = new THREE.SkinnedMesh(geo, new THREE.MeshStandardMaterial());
  mesh.name = 'Body';
  mesh.add(bone);
  mesh.bind(new THREE.Skeleton([bone]));
  group.add(mesh);
  const glb = sceneToGLB(scene as any, {
    animateFn: (t: number) => {
      group.position.x = t;
    },
    duration: 1,
    fps: 4,
  });
  const usda = generateUSDA(glb);
  const m = usda.match(/float3\[\] translations\.timeSamples = \{ ([^}]*) \}/);
  assert(Boolean(m), 'Animated ancestor produces a SkelAnimation translations track');
  if (m) {
    const samples = [...m[1]!.matchAll(/([\d.eE+-]+): \[\(([-\d.eE+]+),/g)].map((x) => [Number(x[1]), Number(x[2])]);
    const last = samples[samples.length - 1]!;
    assert(Math.abs(last[0]! * 0 + last[1]! - 1) < 1e-3, `Root joint follows the group to x=1 at the end (got ${last[1]})`);
  }
}


// ANIM-23: the native C8a parity fixture is a current compiler output that deforms like Three.js.
{
  const candidates = [
    path.resolve(__dirname, '../../../mobile/android-runtime/src/test/resources/c8a_vertex_anim_bake.glb'),
    path.resolve(__dirname, '../../mobile/android-runtime/src/test/resources/c8a_vertex_anim_bake.glb'),
    path.resolve(process.cwd(), 'mobile/android-runtime/src/test/resources/c8a_vertex_anim_bake.glb'),
  ];
  const fixturePath = candidates.find((p) => fs.existsSync(p));
  assert(Boolean(fixturePath), 'Native C8a fixture GLB exists');
  const zOf = (gltf: any, bin: any, t: number): number => {
    const prim = gltf.meshes[0].primitives[0];
    const base = readF32(gltf, bin, prim.attributes.POSITION);
    let v = -1;
    for (let i = 0; i < base.length / 3; i++) if (Math.abs(base[i * 3]! - 1) < 1e-4) v = i;
    return evalMorphZ(gltf, bin, 0, 0, t, v);
  };
  // Same scene as the fixture generator (see VertexAnimMorphBakeParityTest.kt).
  resetCompilerState();
  const scene = new THREE.Scene();
  const geo = new THREE.PlaneGeometry(2, 2, 4, 1);
  const pos = geo.attributes.position as any;
  const baseZ = new Float32Array(pos.count);
  for (let i = 0; i < pos.count; i++) baseZ[i] = pos.getZ(i);
  const flag = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({color: 0x3b82f6}));
  flag.name = 'WaveFlag';
  scene.add(flag);
  const fresh = parseGLB(
    sceneToGLB(scene as any, {
      animateFn: (t: number) => {
        const env = Math.sin((t / 2.0) * Math.PI * 2);
        for (let i = 0; i < pos.count; i++) {
          pos.setZ(i, baseZ[i]! + Math.sin(pos.getX(i) * Math.PI * 0.5) * 0.35 * env);
        }
        pos.needsUpdate = true;
      },
      duration: 2,
      fps: 8,
    }),
  );
  if (fixturePath) {
    const fx = parseGLB(new Uint8Array(fs.readFileSync(fixturePath)));
    let maxTruth = 0;
    let maxFresh = 0;
    for (let t = 0; t <= 2.0001; t += 0.125) {
      const zf = zOf(fx.gltf, fx.bin, t);
      maxTruth = Math.max(maxTruth, Math.abs(zf - 0.35 * Math.sin(Math.PI * t)));
      maxFresh = Math.max(maxFresh, Math.abs(zf - zOf(fresh.gltf, fresh.bin, t)));
    }
    assert(maxTruth < 0.02, `Fixture deforms like Three.js (max err ${maxTruth.toFixed(4)})`);
    assert(maxFresh < 1e-3, `Fixture matches the current compiler output (max diff ${maxFresh.toFixed(5)}); regenerate it if this fails`);
  }
}


// Review ANIM-R-1: cloned rigs sharing ONE clip on N mixers animate every rig.
{
  resetCompilerState();
  const scene = new THREE.Scene();
  const clip = new THREE.AnimationClip('Wave', 1, [
    new THREE.VectorKeyframeTrack('Arm.position', [0, 1], [0, 0, 0, 1, 0, 0]),
  ]);
  const armNodes: string[] = [];
  for (let r = 0; r < 2; r++) {
    const rig = new THREE.Group();
    rig.name = `Rig${r}`;
    const arm = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
    arm.name = 'Arm';
    rig.add(arm);
    scene.add(rig);
    armNodes.push(arm.name);
    new THREE.AnimationMixer(rig).clipAction(clip).play();
  }
  const diags: any[] = [];
  const {gltf} = parseGLB(sceneToGLB(scene as any, {diagnosticsOut: diags}));
  const armIdx = gltf.nodes.map((n: any, i: number) => (n.name === 'Arm' ? i : -1)).filter((i: number) => i >= 0);
  const anims = gltf.animations ?? [];
  assert(anims.length === 1, `Shared clip exports one glTF animation (got ${anims.length})`);
  const tgt = (anims[0]?.channels ?? []).map((c: any) => c.target.node).sort();
  assert(
    tgt.length === 2 && tgt[0] === armIdx[0] && tgt[1] === armIdx[1],
    `Shared clip drives both rigs' Arm nodes (targets ${tgt.join(',')}, arms ${armIdx.join(',')})`,
  );
}

// Review ANIM-R-2: a scene.animations clip that a mixer also plays keeps its action state.
{
  resetCompilerState();
  const scene = new THREE.Scene();
  const box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
  box.name = 'Shared';
  scene.add(box);
  const box2 = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
  box2.name = 'Adder';
  scene.add(box2);
  const clip = new THREE.AnimationClip('Dual', 1, [
    new THREE.VectorKeyframeTrack('Shared.position', [0, 1], [0, 0, 0, 1, 0, 0]),
  ]);
  const addClip = new THREE.AnimationClip('DualAdd', 1, [
    new THREE.VectorKeyframeTrack('Adder.position', [0, 1], [0, 0, 0, 1, 0, 0]),
  ]);
  scene.animations = [clip, addClip];
  const mixer = new THREE.AnimationMixer(scene);
  const act = mixer.clipAction(clip);
  act.timeScale = 2;
  act.setLoop(THREE.LoopOnce, 1);
  act.play();
  const add = mixer.clipAction(addClip);
  add.blendMode = THREE.AdditiveAnimationBlendMode;
  add.play();
  const diags: any[] = [];
  const {gltf, bin} = parseGLB(sceneToGLB(scene as any, {diagnosticsOut: diags}));
  const names = (gltf.animations ?? []).map((an: any) => an.name);
  const di = names.indexOf('Dual');
  assert(di >= 0, 'Mixer-played scene.animations clip exported');
  if (di >= 0) {
    const t = readF32(gltf, bin, gltf.animations[di].samplers[0].input);
    assert(Math.abs(t[t.length - 1]! - 0.5) < 1e-6, `Mixer timeScale=2 applies to scene.animations clip (end ${t[t.length - 1]})`);
  }
  assert(diags.some((d) => d.code === 'TL114' && /'Dual'/.test(d.message) && /LoopOnce/.test(d.message)), 'LoopOnce on scene.animations clip emits TL114');
  assert(!names.includes('DualAdd'), 'Additive mixer action on a scene.animations clip is not exported as absolute');
}

// Review ANIM-R-6: single-key and all-negative-time tracks export as constant 2-key tracks.
{
  resetCompilerState();
  const scene = new THREE.Scene();
  const a = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
  a.name = 'One';
  scene.add(a);
  const b = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
  b.name = 'Neg';
  scene.add(b);
  scene.animations = [
    new THREE.AnimationClip('Const', 2, [
      new THREE.VectorKeyframeTrack('One.position', [0.5], [2, 0, 0]),
      new THREE.VectorKeyframeTrack('Neg.position', [-1, -0.5], [0, 0, 0, 0, 3, 0]),
    ]),
  ];
  const diags: any[] = [];
  const {gltf, bin} = parseGLB(sceneToGLB(scene as any, {diagnosticsOut: diags}));
  const ia = gltf.nodes.findIndex((n: any) => n.name === 'One');
  const ib = gltf.nodes.findIndex((n: any) => n.name === 'Neg');
  const ca = channelFor(gltf, 0, (c: any) => c.target.node === ia && c.target.path === 'translation');
  const cb = channelFor(gltf, 0, (c: any) => c.target.node === ib && c.target.path === 'translation');
  assert(Boolean(ca) && Boolean(cb), 'Single-key and all-negative tracks are exported');
  if (ca && cb) {
    const ta = readF32(gltf, bin, ca.samp.input);
    const va = readF32(gltf, bin, ca.samp.output);
    assert(ta.length === 2 && ta[0] === 0.5 && ta[1] === 2 && va[0] === 2 && va[3] === 2, `Single key holds constant to the clip end (${Array.from(ta)} / ${Array.from(va)})`);
    const vb = readF32(gltf, bin, cb.samp.output);
    assert(vb[1] === 3 && vb[4] === 3, `All-negative track holds the last key value (${Array.from(vb)})`);
  }
  assert(!diags.some((d) => d.code === 'TL114' && /Const/.test(d.message)), 'No TL114 for losslessly exported constant tracks');
}

// Review ANIM-R-7: the shared MorphSkeleton is only emitted when a mesh binds it.
{
  resetCompilerState();
  const scene = new THREE.Scene();
  const geo = new THREE.BoxGeometry(1, 1, 1);
  const n = geo.attributes.position.count;
  geo.morphAttributes.position = [new THREE.BufferAttribute(new Float32Array(n * 3).fill(0.2), 3)];
  geo.morphTargetsRelative = true;
  const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial());
  mesh.name = 'Idle';
  mesh.updateMorphTargets();
  scene.add(mesh);
  const usda = generateUSDA(sceneToGLB(scene as any));
  assert(
    /def Skeleton "MorphSkeleton"/.test(usda) && /rel skel:skeleton = <\/Root\/MorphSkeleton>/.test(usda),
    'Unanimated zero-weight morph mesh binds the shared MorphSkeleton',
  );
}

console.log(`Audit-2 animation tests: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
