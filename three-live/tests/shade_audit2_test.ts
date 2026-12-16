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
 * Audit-2 (slice "shade") regressions for the scene converter: RectAreaLight
 * intensity (static + animated), KHR_texture_basisu validation and
 * extensionsRequired, MeshToon/MeshNormal presets, lossy-fallback diagnostics,
 * material defines / time uniforms through sceneToGLB, and the factor probe.
 */

import THREE from '../src/three-author';
import {parseGLB} from '../src/glb-utils';
import {
  auditSceneForLowering,
  getLastConversionDiagnostics,
  sceneToGLB,
} from '../src/three-convert';
import {validateTslGraph} from '../src/tsl/ir';
import {evaluateTslGraphCpu} from '../src/tsl/cpu';
import {bakeTslFallbackPbr} from '../src/tsl/bake';
import {
  buildNormalMaterialTslGraph,
  buildToonMaterialTslGraph,
  readToonGradientTexels,
} from '../src/tsl/presets';
import {resetCompilerState} from '../src/compiler-state';
import {tslPlugin} from '../src/tsl';
tslPlugin.onRegister?.();

let passed = 0;
let failed = 0;

function assert(cond: unknown, msg: string): void {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error(`FAIL: ${msg}`);
  }
}

function approx(a: number | undefined, b: number, eps = 1e-3): boolean {
  return a !== undefined && Math.abs(a - b) <= eps;
}

function lin(c: number): number {
  const x = Math.min(1, Math.max(0, c));
  return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
}

// tslint:disable-next-line:no-any
function readAccessorF32(gltf: any, bin: ArrayBuffer, accIdx: number): Float32Array {
  const acc = gltf.accessors[accIdx];
  const bv = gltf.bufferViews[acc.bufferView];
  const comps = acc.type === 'VEC4' ? 4 : acc.type === 'VEC3' ? 3 : acc.type === 'VEC2' ? 2 : 1;
  const off = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);
  const out = new Float32Array(acc.count * comps);
  const view = new DataView(bin, off, out.length * 4);
  for (let i = 0; i < out.length; i++) out[i] = view.getFloat32(i * 4, true);
  return out;
}

// tslint:disable-next-line:no-any
function pointerOutputs(glb: Uint8Array, pointer: string): Float32Array[] {
  const {gltf, bin} = parseGLB(glb);
  const out: Float32Array[] = [];
  for (const anim of gltf.animations ?? []) {
    for (const ch of anim.channels ?? []) {
      if (ch.target?.extensions?.KHR_animation_pointer?.pointer === pointer) {
        out.push(readAccessorF32(gltf, bin, anim.samplers[ch.sampler].output));
      }
    }
  }
  return out;
}

function makeKtx2(
  width: number,
  height: number,
  opts: {vkFormat?: number; faceCount?: number; colorModel?: number} = {},
): Uint8Array {
  const dfdOff = 104;
  const dfdLen = 44;
  const dataOff = dfdOff + dfdLen;
  const buf = new Uint8Array(dataOff + 16);
  const magic = [0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let i = 0; i < 12; i++) buf[i] = magic[i]!;
  const dv = new DataView(buf.buffer);
  dv.setUint32(12, opts.vkFormat ?? 0, true);
  dv.setUint32(20, width, true);
  dv.setUint32(24, height, true);
  dv.setUint32(36, opts.faceCount ?? 1, true);
  dv.setUint32(40, 1, true);
  dv.setUint32(44, 1, true);
  dv.setUint32(48, dfdOff, true);
  dv.setUint32(52, dfdLen, true);
  dv.setUint32(80, dataOff, true);
  dv.setUint32(88, 16, true);
  dv.setUint32(dfdOff, dfdLen, true);
  buf[dfdOff + 12] = opts.colorModel ?? 163;
  return buf;
}

// ---- SHADE-12 / ANIM-9: RectAreaLight intensity (static, clip, procedural) ----
{
  resetCompilerState();
  const scene = new THREE.Scene();
  scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()));
  const rect = new THREE.RectAreaLight(0xffffff, 5, 2, 3);
  rect.name = 'Panel';
  rect.position.set(0, 2, 0);
  rect.lookAt(0, 0, 0);
  scene.add(rect);
  const track = new THREE.NumberKeyframeTrack('Panel.intensity', [0, 1], [5, 7]);
  const clip = new THREE.AnimationClip('PanelPulse', 1, [track]);
  const glb = sceneToGLB(scene as any, {animations: [clip]});
  const {gltf} = parseGLB(glb);
  const lightIdx = 0;
  const staticI = gltf.extensions?.KHR_lights_punctual?.lights?.[lightIdx]?.intensity;
  assert(approx(staticI, 5 * 2 * 3), `SHADE-12: static RectAreaLight intensity = L*w*h = 30 (got ${staticI})`);
  const outs = pointerOutputs(glb, `/extensions/KHR_lights_punctual/lights/${lightIdx}/intensity`);
  assert(
    outs.length === 1 && approx(outs[0][0], 30) && approx(outs[0][outs[0].length - 1], 42),
    `ANIM-9: clip intensity track uses the same L*w*h conversion (got ${outs.map((o) => Array.from(o))})`,
  );

  resetCompilerState();
  const scene2 = new THREE.Scene();
  scene2.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()));
  const rect2 = new THREE.RectAreaLight(0xffffff, 5, 2, 3);
  rect2.name = 'Panel2';
  scene2.add(rect2);
  const glb2 = sceneToGLB(scene2 as any, {
    animateFn: (t: number) => {
      rect2.intensity = 5 + 2 * t;
    },
    duration: 1,
    fps: 4,
  });
  const gltf2 = parseGLB(glb2).gltf;
  const static2 = gltf2.extensions?.KHR_lights_punctual?.lights?.[0]?.intensity;
  const outs2 = pointerOutputs(glb2, '/extensions/KHR_lights_punctual/lights/0/intensity');
  assert(
    approx(static2, 30) &&
      outs2.length >= 1 &&
      approx(outs2[0][0], 30, 1e-2) &&
      approx(outs2[0][outs2[0].length - 1], (5 + 2) * 6, 1e-2),
    `ANIM-9: procedural intensity bake matches the static conversion (static ${static2}, track ${outs2.map((o) => Array.from(o))})`,
  );
  assert(approx(rect2.intensity, 5), 'ANIM-9: light intensity is restored after the bake');
}

// ---- SHADE-13 / SHADE-24 / PARITY-10: KHR_texture_basisu validation ----
{
  const cases: Array<[string, Uint8Array]> = [
    ['non-Basis vkFormat (RGBA8)', makeKtx2(32, 32, {vkFormat: 37})],
    ['dimensions not multiple of 4', makeKtx2(30, 30)],
    ['cube map', makeKtx2(32, 32, {faceCount: 6})],
    ['unknown DFD color model', makeKtx2(32, 32, {colorModel: 1})],
  ];
  for (const [label, bytes] of cases) {
    resetCompilerState();
    const scene = new THREE.Scene();
    const tex: any = new THREE.CompressedTexture([], 32, 32);
    tex.userData = {ktx2Bytes: bytes};
    scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({map: tex})));
    let threw = false;
    let gltf: any = null;
    try {
      gltf = parseGLB(sceneToGLB(scene as any)).gltf;
    } catch {
      threw = true;
    }
    assert(
      !threw &&
        !(gltf?.extensionsUsed ?? []).includes('KHR_texture_basisu') &&
        !(gltf?.textures?.length) &&
        getLastConversionDiagnostics().some((d) => d.code === 'TL114' && d.symbol === 'KTX2'),
      `SHADE-13: ${label} KTX2 is skipped with TL114 (no invalid KHR_texture_basisu)`,
    );
  }
  // Invalid KTX2 with a fallback keeps only the standard fallback texture.
  resetCompilerState();
  const scene = new THREE.Scene();
  const tex: any = new THREE.CompressedTexture([], 32, 32);
  tex.userData = {
    ktx2Bytes: makeKtx2(32, 32, {vkFormat: 37}),
    fallbackRgba: {width: 1, height: 1, data: new Uint8Array([255, 0, 0, 255])},
  };
  scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({map: tex})));
  const gltf = parseGLB(sceneToGLB(scene as any)).gltf;
  assert(
    gltf.textures?.length === 1 &&
      typeof gltf.textures[0].source === 'number' &&
      gltf.textures[0].extensions?.KHR_texture_basisu === undefined,
    'SHADE-13: invalid KTX2 with a fallback exports only the fallback image',
  );
}

// ---- SHADE-14: MeshToonMaterial ramp ----
{
  const evalShade = (graph: any, ndotl: number): number | undefined => {
    const v = validateTslGraph(graph);
    if (!v.ok) return undefined;
    // L = +Y; N chosen with the requested N.L.
    const n: [number, number, number] = [Math.sqrt(Math.max(0, 1 - ndotl * ndotl)), ndotl, 0];
    return evaluateTslGraphCpu(v.graph, {normalWorld: n}).color?.[0];
  };
  const twoTone = buildToonMaterialTslGraph([1, 1, 1], undefined, [0, 1, 0]);
  assert(validateTslGraph(twoTone).ok, 'SHADE-14: two-tone toon graph validates');
  assert(
    approx(evalShade(twoTone, 0.39), 0.7) && approx(evalShade(twoTone, 0.41), 1.0) && approx(evalShade(twoTone, -1), 0.7),
    'SHADE-14: no gradientMap -> 0.7 / 1.0 with the edge at N.L = 0.4 (back faces 0.7)',
  );
  const ramp = buildToonMaterialTslGraph([1, 1, 1], [0.1, 0.4, 0.9], [0, 1, 0]);
  // u = N.L * 0.5 + 0.5; texel floor(u * 3)
  assert(
    approx(evalShade(ramp, -0.9), 0.1) && approx(evalShade(ramp, 0.0), 0.4) && approx(evalShade(ramp, 0.9), 0.9),
    'SHADE-14: gradientMap texels are nearest-sampled at u = N.L * 0.5 + 0.5',
  );
  const grad = new THREE.DataTexture(new Uint8Array([51, 51, 51, 255, 204, 0, 0, 255]), 2, 1);
  const texels = readToonGradientTexels(grad);
  assert(texels !== null && approx(texels[0], 0.2) && approx(texels[1], 0.8), 'SHADE-14: gradient texels read from the red channel');

  resetCompilerState();
  const scene = new THREE.Scene();
  scene.add(new THREE.DirectionalLight(0xffffff, 1));
  const toon = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshToonMaterial({color: 0xffffff}));
  toon.name = 'Toon';
  scene.add(toon);
  assert(
    auditSceneForLowering(scene).some((d) => d.code === 'TL113' && d.symbol === 'MeshToonMaterial' && d.message.includes('0.7')),
    'SHADE-14: single-light toon without gradientMap still emits TL113',
  );
}

// ---- SHADE-15: MeshNormalMaterial ----
{
  const v = validateTslGraph(buildNormalMaterialTslGraph());
  const c = v.ok ? evaluateTslGraphCpu(v.graph, {normalWorld: [0, 0, 1]}).color : undefined;
  assert(
    c !== undefined && approx(c[0], lin(0.5)) && approx(c[2], 1),
    `SHADE-15: MeshNormalMaterial graph outputs the sRGB-decoded n * 0.5 + 0.5 (got ${c})`,
  );
  resetCompilerState();
  const scene = new THREE.Scene();
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshNormalMaterial());
  mesh.rotation.x = -Math.PI / 2; // +Z object normal -> +Y world normal
  mesh.name = 'Floor';
  scene.add(mesh);
  scene.updateMatrixWorld(true);
  const {gltf, bin} = parseGLB(sceneToGLB(scene as any));
  const prim = gltf.meshes[0].primitives[0];
  const col = readAccessorF32(gltf, bin, prim.attributes.COLOR_0);
  assert(
    approx(col[0], lin(0.5), 2e-3) && approx(col[1], 1, 2e-3) && approx(col[2], lin(0.5), 2e-3),
    `SHADE-15: COLOR_0 fallback uses world-space normals with sRGB decode (got ${Array.from(col.slice(0, 3))})`,
  );
  assert(
    getLastConversionDiagnostics().some((d) => d.code === 'TL113' && d.symbol === 'MeshNormalMaterial'),
    'SHADE-15: MeshNormalMaterial emits TL113',
  );
}

// ---- SHADE-21: metallicFactor key ----
{
  resetCompilerState();
  const scene = new THREE.Scene();
  scene.add(new THREE.DirectionalLight(0xffffff, 1));
  scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshToonMaterial({color: 0x336699})));
  const gltf = parseGLB(sceneToGLB(scene as any)).gltf;
  const pbr = gltf.materials[0].pbrMetallicRoughness;
  assert(pbr.metallicFactor === 0 && pbr.metalnessFactor === undefined, 'SHADE-21: non-PBR lowering writes spec metallicFactor');
}

// ---- SHADE-16 / SHADE-9 / SHADE-10 through sceneToGLB ----
{
  resetCompilerState();
  const scene = new THREE.Scene();
  const wave = new THREE.ShaderMaterial({
    defines: {USE_TINT: ''},
    uniforms: {uTime: {value: 0.25}, uAmp: {value: 0.2}},
    vertexShader: `
      uniform float uTime;
      uniform float uAmp;
      varying vec2 vUv;
      void main() {
        vUv = uv;
        vec3 p = position;
        p.z += sin(p.x * 4.0 + uTime) * uAmp;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
      }`,
    fragmentShader: `
      uniform float uTime;
      varying vec2 vUv;
      void main() {
        #ifdef USE_TINT
          gl_FragColor = vec4(vUv.x, uTime, 0.5, 1.0);
        #else
          gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
        #endif
      }`,
  });
  wave.name = 'Wave';
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1, 4, 4), wave);
  mesh.name = 'WaveMesh';
  scene.add(mesh);
  const gltf = parseGLB(sceneToGLB(scene as any, {shaderTextureBakeSize: 16})).gltf;
  const diags = getLastConversionDiagnostics();
  const tsl = gltf.materials.find((m: any) => m.name === 'Wave')?.extras?.tsl;
  assert(Boolean(tsl), 'ShaderMaterial with defines transpiles in sceneToGLB');
  assert(
    tsl && !tsl.nodes.some((n: any) => n.op === 'builtin' && n.name === 'time') && tsl.uniforms?.uTime?.value === 0.25,
    'SHADE-10: without any animate loop, uTime keeps its static value',
  );
  const v = tsl ? validateTslGraph(tsl) : null;
  const c = v?.ok ? evaluateTslGraphCpu(v.graph, {uv: [1, 0]}).color : undefined;
  assert(c !== undefined && approx(c[0], 1) && approx(c[1], lin(0.25)), 'SHADE-9: material.defines USE_TINT selects the tinted branch');
  assert(
    diags.some((d) => d.code === 'TL115' && d.nodeName === 'WaveMesh' && d.message.includes('outputs.position')),
    'SHADE-16: vertex displacement emits a TL115 fallback note',
  );

  resetCompilerState();
  const scene2 = new THREE.Scene();
  const rim = new THREE.ShaderMaterial({
    vertexShader: `
      varying vec3 vN;
      void main() {
        vN = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      uniform float uTime;
      varying vec3 vN;
      void main() { gl_FragColor = vec4(vec3(vN.z * fract(uTime)), 1.0); }`,
    uniforms: {uTime: {value: 0}},
  });
  const m2 = new THREE.Mesh(new THREE.SphereGeometry(0.5, 8, 8), rim);
  m2.name = 'Rim';
  scene2.add(m2);
  sceneToGLB(scene2 as any, {animateFn: () => {}, duration: 0.5, fps: 2});
  const d2 = getLastConversionDiagnostics();
  assert(
    d2.some((d) => d.code === 'TL115' && d.nodeName === 'Rim' && d.message.includes('frozen at t = 0')),
    'SHADE-16: time-varying shader emits a frozen-fallback TL115 note',
  );
  assert(
    d2.some((d) => d.code === 'TL115' && d.nodeName === 'Rim' && d.message.includes('averages')),
    'SHADE-16: view/normal-dependent shader emits an averaged-fallback TL115 note',
  );
  assert(
    d2.some((d) => d.code === 'TL115' && d.nodeName === 'Rim' && d.message.includes("'uTime'")),
    'SHADE-10: with an animate loop, the uTime mapping is reported as TL115',
  );
}

// ---- SHADE-23: projected-area weighted factor probe ----
{
  // color = N.z: a sphere seen along +Z averages cos(t) weighted by
  // cos(t) sin(t) over the hemisphere -> 2/3.
  const graph = {
    version: 1 as const,
    nodes: [
      {op: 'builtin' as const, type: 'vec3' as const, name: 'normalWorld'},
      {op: 'swizzle' as const, type: 'float' as const, args: [0], mask: 'z'},
      {op: 'construct' as const, type: 'vec3' as const, args: [1, 1, 1]},
    ],
    outputs: {color: 2},
  };
  const baked = bakeTslFallbackPbr(graph as any, null, {});
  const r = baked?.baseColorFactor?.[0];
  assert(approx(r, 2 / 3, 0.01), `SHADE-23: probe is projected-area weighted (N.z mean ${r}, expected 2/3)`);
}

console.log(`Shade audit-2 tests: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
