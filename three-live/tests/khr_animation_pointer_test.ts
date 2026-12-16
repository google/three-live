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

import THREE, {
  BoxGeometry,
  BufferAttribute,
  DataTexture,
  Mesh,
  MeshStandardMaterial,
  PointLight,
  Scene,
} from '../src/three-author';
import {parseGLB} from '../src/glb-utils';
import {
  evaluateKhrPointerChannel,
  KhrAnimationPointerPlayer,
  parseKhrAnimationPointerClips,
} from '../src/khr-animation-pointer';
import {
  decimateTrack,
  generateUSDA,
  sceneToGLB,
} from '../src/three-convert';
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

console.log('=== Testing Phase C2: Morph Targets, KHR_animation_pointer, & Decimation ===');

// 1. decimateTrack collapses dense linear tracks by >90% with <1e-4 error
{
  const n = 61;
  const times = new Float32Array(n);
  const vals = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const t = (i / (n - 1)) * 4.0;
    times[i] = t;
    vals[i * 3] = t * 2.5;
    vals[i * 3 + 1] = -t * 1.25 + 3.0;
    vals[i * 3 + 2] = 0.5;
  }
  const dec = decimateTrack(times, vals, 3, false, 1e-4);
  assert(
    dec.times.length === 2 &&
      Math.abs(dec.times[0]! - 0) < 1e-6 &&
      Math.abs(dec.times[1]! - 4.0) < 1e-6 &&
      Math.abs(dec.values[3]! - 10.0) < 1e-4,
    `decimateTrack collapses 61 linear keyframes to ${dec.times.length} (>95% reduction)`,
  );

  // STEP duplicate collapse
  const stepVals = new Float32Array(n);
  for (let i = 0; i < n; i++) stepVals[i] = i < 30 ? 1 : 0;
  const decStep = decimateTrack(times, stepVals, 1, false, 1e-4, true);
  assert(
    decStep.times.length === 3 &&
      decStep.values[0] === 1 &&
      decStep.values[1] === 0 &&
      decStep.values[2] === 0,
    `decimateTrack STEP collapses 61 frames to ${decStep.times.length} transition + endpoint keys`,
  );
}

// 2. Morph targets (absolute & relative) + KHR_animation_pointer + portable scale-0 visibility fallback + USDZ
{
  resetCompilerState();
  const scene = new Scene();
  const geo = new BoxGeometry(1, 1, 1);
  const pos = geo.attributes.position;
  const expanded = new Float32Array(pos.count * 3);
  const shifted = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count * 3; i++) {
    expanded[i] = pos.array[i]! * 2.0; // absolute position (morphTargetsRelative = false)
    shifted[i] = pos.array[i]! + (i % 3 === 1 ? 1.5 : 0);
  }
  geo.morphAttributes.position = [
    new BufferAttribute(expanded, 3),
    new BufferAttribute(shifted, 3),
  ];

  const tex = new DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  tex.needsUpdate = true;
  const mat = new MeshStandardMaterial({
    color: 0xff0000,
    emissive: 0xff8000,
    emissiveIntensity: 0.0,
    roughness: 0.2,
    metalness: 0.1,
    map: tex,
    // Opacity only renders on transparent materials in Three.js (audit-2 INTERACT-6).
    transparent: true,
  });
  const mesh = new Mesh(geo, mat);
  mesh.name = 'MorphHero';
  mesh.morphTargetInfluences = [0.25, 0.0];
  scene.add(mesh);

  const light = new PointLight(0xffffff, 1.0);
  light.name = 'PulseLight';
  scene.add(light);

  scene.userData.animationDuration = 2.0;
  scene.userData.animationFps = 15;
  scene.userData.animate = (t: number) => {
    const u = t / 2.0;
    mesh.position.x = u * 4.0; // linear -> should decimate to 2 keys!
    mesh.morphTargetInfluences![0] = 0.25 + 0.75 * u;
    mesh.morphTargetInfluences![1] = Math.sin(u * Math.PI);
    mesh.visible = t < 1.2;
    mat.color.setRGB(1 - u, 0, u);
    mat.opacity = 1.0 - 0.5 * u;
    mat.roughness = 0.2 + 0.6 * u;
    mat.metalness = 0.1 + 0.7 * u;
    mat.emissiveIntensity = 4.0 * u;
    tex.offset.set(u, u * 0.5);
    light.intensity = 1.0 + 3.0 * u;
    light.color.setRGB(1, 1 - 0.5 * u, 1 - u);
  };

  // Portable default: emits BOTH KHR_animation_pointer AND scale-0 fallback
  const glb = sceneToGLB(scene);
  const parsed = parseGLB(glb);
  const gltf = parsed.gltf;

  // Verify rest pose restored completely
  assert(
    Math.abs(mesh.position.x) < 1e-5 &&
      mesh.visible === true &&
      Math.abs(mesh.morphTargetInfluences![0]! - 0.25) < 1e-5 &&
      Math.abs(mat.opacity - 1.0) < 1e-5 &&
      Math.abs(mat.emissiveIntensity - 0.0) < 1e-5 &&
      Math.abs(tex.offset.x) < 1e-5 &&
      Math.abs(light.intensity - 1.0) < 1e-5,
    'bake loop restores all node, morph, material, UV offset, and light rest values',
  );

  // Verify morph targets & relative deltas
  const prim0 = gltf.meshes[0].primitives[0];
  assert(
    Array.isArray(prim0.targets) &&
      prim0.targets.length === 2 &&
      typeof prim0.targets[0].POSITION === 'number' &&
      Array.isArray(gltf.accessors[prim0.targets[0].POSITION].min) &&
      Array.isArray(gltf.accessors[prim0.targets[0].POSITION].max) &&
      Array.isArray(gltf.meshes[0].weights) &&
      Math.abs(gltf.meshes[0].weights[0] - 0.25) < 1e-5,
    'GLB emits core morph targets (POSITION with min/max) and mesh.weights',
  );

  // Verify extensionsUsed contains KHR_animation_pointer, NOT extensionsRequired
  assert(
    Array.isArray(gltf.extensionsUsed) &&
      gltf.extensionsUsed.includes('KHR_animation_pointer') &&
      gltf.extensionsUsed.includes('KHR_node_visibility') &&
      gltf.extensionsUsed.includes('KHR_materials_emissive_strength') &&
      gltf.extensionsUsed.includes('KHR_texture_transform') &&
      !(gltf.extensionsRequired || []).includes('KHR_animation_pointer'),
    'KHR_animation_pointer is in extensionsUsed and never in extensionsRequired',
  );

  // Verify alphaMode BLEND auto-set and emissiveFactor preserved non-zero when emissiveStrength animates from 0
  assert(
    gltf.materials[0].alphaMode === 'BLEND' &&
      Array.isArray(gltf.materials[0].emissiveFactor) &&
      gltf.materials[0].emissiveFactor[0] > 0.9,
    'animated opacity sets alphaMode=BLEND and animated emissiveIntensity keeps un-multiplied emissiveFactor',
  );

  // Verify channels & linear decimation
  const anim0 = gltf.animations[0];
  const chs = anim0.channels as Array<any>;
  const transCh = chs.find((c) => c.target.path === 'translation');
  const transKeys = gltf.accessors[anim0.samplers[transCh.sampler].input].count;
  const scaleCh = chs.find((c) => c.target.path === 'scale');
  const weightsCh = chs.find((c) => c.target.path === 'weights');
  const ptrs = chs
    .filter((c) => c.target.path === 'pointer')
    .map((c) => c.target.extensions.KHR_animation_pointer.pointer);
  assert(
    transKeys === 2,
    `linear translation track decimated from 31 steps to ${transKeys} keyframes`,
  );
  assert(
    Boolean(scaleCh) && anim0.samplers[scaleCh.sampler].interpolation === 'STEP',
    'portable default emits STEP scale-0 visibility fallback track alongside KHR_animation_pointer',
  );
  assert(
    Boolean(weightsCh) &&
      ptrs.includes('/nodes/0/extensions/KHR_node_visibility/visible') &&
      ptrs.includes('/materials/0/pbrMetallicRoughness/baseColorFactor') &&
      ptrs.includes('/materials/0/pbrMetallicRoughness/roughnessFactor') &&
      ptrs.includes('/materials/0/pbrMetallicRoughness/metallicFactor') &&
      ptrs.includes('/materials/0/extensions/KHR_materials_emissive_strength/emissiveStrength') &&
      ptrs.includes('/materials/0/pbrMetallicRoughness/baseColorTexture/extensions/KHR_texture_transform/offset') &&
      ptrs.includes('/extensions/KHR_lights_punctual/lights/0/intensity') &&
      ptrs.includes('/extensions/KHR_lights_punctual/lights/0/color'),
    'all morph weights and KHR_animation_pointer channels emitted with canonical pointers',
  );

  // Verify `portability: 'three-live'` omits scale-0 fallback while keeping pointer visibility
  const tlGlb = sceneToGLB(scene, {portability: 'three-live'});
  const tlGltf = parseGLB(tlGlb).gltf;
  const tlHasScale = tlGltf.animations[0].channels.some(
    (c: any) => c.target.path === 'scale',
  );
  assert(
    !tlHasScale,
    'portability: "three-live" omits scale-0 fallback while keeping KHR_node_visibility pointer',
  );

  // Verify Web KhrAnimationPointerPlayer replays compiled GLB accurately
  const ptrClips = parseKhrAnimationPointerClips(gltf, parsed.bin);
  assert(ptrClips.length === 1 && ptrClips[0]!.channels.length >= 7, 'parseKhrAnimationPointerClips parses all pointer channels');
  const mockNode = {visible: true};
  const mockMat = {
    color: {r: 1, g: 0, b: 0, setRGB(r: number, g: number, b: number) { this.r = r; this.g = g; this.b = b; }},
    emissive: {r: 1, g: 0.5, b: 0, setRGB(r: number, g: number, b: number) { this.r = r; this.g = g; this.b = b; }},
    opacity: 1,
    transparent: false,
    needsUpdate: false,
    roughness: 0.2,
    metalness: 0.1,
    emissiveIntensity: 0,
    map: {offset: {x: 0, y: 0, set(x: number, y: number) { this.x = x; this.y = y; }}},
  };
  const mockLight = {
    intensity: 1,
    color: {r: 1, g: 1, b: 1, setRGB(r: number, g: number, b: number) { this.r = r; this.g = g; this.b = b; }},
  };
  const player = new KhrAnimationPointerPlayer(ptrClips, {
    nodes: [mockNode],
    materials: [mockMat],
    lights: [mockLight],
  });
  player.apply(1.0); // midpoint u = 0.5
  assert(
    mockNode.visible === true &&
      Math.abs(mockMat.color.r - 0.5) < 0.05 &&
      Math.abs(mockMat.color.b - 0.5) < 0.05 &&
      Math.abs(mockMat.opacity - 0.75) < 0.05 &&
      Math.abs(mockMat.roughness - 0.5) < 0.05 &&
      Math.abs(mockMat.metalness - 0.45) < 0.05 &&
      Math.abs(mockMat.emissiveIntensity - 2.0) < 0.1 &&
      Math.abs(mockMat.map.offset.x - 0.5) < 0.05 &&
      Math.abs(mockLight.intensity - 2.5) < 0.1,
    'KhrAnimationPointerPlayer replays all 9 pointer tracks accurately at midpoint t=1.0s',
  );
  player.apply(1.5);
  assert(mockNode.visible === false, 'KhrAnimationPointerPlayer toggles visibility off at t=1.5s');

  // Verify USDZ SkelRoot, BlendShape (uniform offsets), blendShapeWeights.timeSamples, visibility.timeSamples, and UsdPreviewSurface timeSamples
  const usda = generateUSDA(scene);
  for (const needle of [
    'def SkelRoot "Root"',
    'rel skel:animationSource = <MorphAnim>',
    'SkelBindingAPI',
    'def BlendShape "Morph_0"',
    'uniform vector3f[] offsets',
    'blendShapeWeights.timeSamples',
    'token visibility.timeSamples',
    'inputs:opacity.timeSamples',
    'inputs:roughness.timeSamples',
    'inputs:metallic.timeSamples',
    'inputs:emissiveColor.timeSamples',
  ]) {
    assert(usda.includes(needle), `USDZ emits ${needle}`);
  }
  const scaleTsMatch = usda.match(/float3 xformOp:scale\.timeSamples = \{[^}]*\}/);
  assert(
    !scaleTsMatch || !scaleTsMatch[0].includes('(0, 0, 0)'),
    'USDZ suppresses STEP scale-0 visibility fallback so linear scale does not shrink node before hide',
  );
  // Also verify scrubbing to exact end of clip with loop=false evaluates end frame (doesn't wrap to 0)
  player.apply(2.0, undefined, false);
  assert(
    Math.abs(mockMat.emissiveIntensity - 4.0) < 0.05 && Math.abs(mockMat.opacity - 0.5) < 0.05,
    'KhrAnimationPointerPlayer.apply(duration, name, loop=false) clamps at end frame without wrapping',
  );
  // Also verify diffuseColor.timeSamples when no diffuse texture overrides diffuseColor
  mat.map = null;
  const usdaNoTex = generateUSDA(scene);
  assert(
    usdaNoTex.includes('inputs:diffuseColor.timeSamples'),
    'USDZ emits inputs:diffuseColor.timeSamples for untextured animated baseColor',
  );
  mat.map = tex;
}

// 3. Declarative AnimationClip tracks (morphTargetInfluences[0], BooleanKeyframeTrack, material.opacity, CUBICSPLINE)
{
  resetCompilerState();
  const s = new Scene();
  const g = new BoxGeometry(1, 1, 1);
  const p = g.attributes.position;
  const d = new Float32Array(p.count * 3);
  for (let i = 0; i < d.length; i++) d[i] = 0.5;
  g.morphAttributes.position = [new BufferAttribute(d, 3)];
  g.morphTargetsRelative = true;
  const m = new MeshStandardMaterial({color: 0x00ff00});
  const box = new Mesh(g, m);
  box.name = 'ClipBox';
  s.add(box);

  const smoothPos = new THREE.VectorKeyframeTrack(
    'ClipBox.position',
    [0, 1, 2],
    [0, 0, 0, 1, 2, 0, 2, 0, 0],
    2302, // InterpolateSmooth -> CUBICSPLINE
  );
  const visTrack = new THREE.BooleanKeyframeTrack(
    'ClipBox.visible',
    [0, 1],
    [true, false],
  );
  const morphTrack = new THREE.NumberKeyframeTrack(
    'ClipBox.morphTargetInfluences[0]',
    [0, 2],
    [0, 1],
  );
  const opTrack = new THREE.NumberKeyframeTrack(
    'ClipBox.material.opacity',
    [0, 2],
    [1, 0.2],
  );
  s.animations = [
    new THREE.AnimationClip('DeclarativeC2', 2.0, [
      smoothPos,
      visTrack,
      morphTrack,
      opTrack,
    ]),
  ];
  const glb = sceneToGLB(s, {bakeAnimations: false});
  const gltf = parseGLB(glb).gltf;
  const a0 = gltf.animations[0];
  const posCh = a0.channels.find((c: any) => c.target.path === 'translation');
  const wCh = a0.channels.find((c: any) => c.target.path === 'weights');
  const pVis = a0.channels.find(
    (c: any) =>
      c.target.extensions?.KHR_animation_pointer?.pointer ===
      '/nodes/0/extensions/KHR_node_visibility/visible',
  );
  const pOp = a0.channels.find(
    (c: any) =>
      c.target.extensions?.KHR_animation_pointer?.pointer ===
      '/materials/0/pbrMetallicRoughness/baseColorFactor',
  );
  assert(
    Boolean(posCh) &&
      a0.samplers[posCh.sampler].interpolation === 'CUBICSPLINE' &&
      Boolean(wCh) &&
      Boolean(pVis) &&
      Boolean(pOp) &&
      gltf.materials[0].alphaMode === 'BLEND',
    'Declarative AnimationClip lowers InterpolateSmooth->CUBICSPLINE, morphTargetInfluences[0], BooleanKeyframeTrack, and material.opacity',
  );

  // Direct CUBICSPLINE Hermite evaluation test
  const out = new Float32Array(1);
  evaluateKhrPointerChannel(
    {
      pointer: '/materials/0/pbrMetallicRoughness/roughnessFactor',
      kind: 'matRoughness',
      index: 0,
      components: 1,
      interpolation: 'CUBICSPLINE',
      times: new Float32Array([0, 1]),
      values: new Float32Array([0, 0, 0, 0, 1, 0]),
    },
    0.25,
    out,
  );
  assert(
    Math.abs(out[0]! - 0.15625) < 1e-5,
    'evaluateKhrPointerChannel CUBICSPLINE matches Hermite smoothstep exact value',
  );
}

console.log(`\nKHR_animation_pointer + Morph tests: ${passed} passed, ${failed} failed.`);
if (failed > 0) process.exit(1);
