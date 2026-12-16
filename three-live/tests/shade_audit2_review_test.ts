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
 * Audit-2 (slice "shade") review follow-ups (SHADE-R-*): KTX2-required GLBs
 * in structural consumers, per-frame GLSL uniforms written by animate(),
 * canonical webgl-noise 3D simplex, if/else merges, __VERSION__ for GLSL ES
 * 1.00, normalize(worldPos - cameraPosition), non-uniform-scale normals, the
 * toon fallback message, USD RectLight luminance and the raw-extract time rule.
 */

import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';

import * as RealTHREE from 'three';

import THREE from '../src/three-author';
import {parseGLB, toGLBData} from '../src/glb-utils';
import {editSandboxedNode} from '../src/sandbox-edits';
import {hydrateGLBDataToThree} from '../src/three-hydrate';
import {
  auditSceneForLowering,
  generateUSDA,
  getLastConversionDiagnostics,
  sceneToGLB,
} from '../src/three-convert';
import {compileGlslToTsl, type GlslToTslResult} from '../src/tsl/from-glsl';
import {evaluateTslGraphCpu, tslSimplexNoise3D} from '../src/tsl/cpu';
import {validateTslGraph} from '../src/tsl/ir';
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

function approx(a: number | undefined, b: number, eps = 2e-3): boolean {
  return a !== undefined && Math.abs(a - b) <= eps;
}

function lin(c: number): number {
  const x = Math.min(1, Math.max(0, c));
  return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
}

const PASS_VS = `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

function red(res: GlslToTslResult, ctx: Record<string, unknown> = {}): number | undefined {
  if (!res.ok) return undefined;
  return evaluateTslGraphCpu(res.validated, ctx as any).color?.[0];
}

function makeKtx2(width: number, height: number): Uint8Array {
  const dfdOff = 104;
  const dfdLen = 44;
  const dataOff = dfdOff + dfdLen;
  const buf = new Uint8Array(dataOff + 16);
  const magic = [0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let i = 0; i < 12; i++) buf[i] = magic[i]!;
  const dv = new DataView(buf.buffer);
  dv.setUint32(12, 0, true);
  dv.setUint32(20, width, true);
  dv.setUint32(24, height, true);
  dv.setUint32(36, 1, true);
  dv.setUint32(40, 1, true);
  dv.setUint32(44, 1, true);
  dv.setUint32(48, dfdOff, true);
  dv.setUint32(52, dfdLen, true);
  dv.setUint32(80, dataOff, true);
  dv.setUint32(88, 16, true);
  dv.setUint32(dfdOff, dfdLen, true);
  buf[dfdOff + 12] = 163;
  return buf;
}

async function main(): Promise<void> {
  // ---- SHADE-R-1: KTX2 without fallback must not break structural consumers ----
  {
    resetCompilerState();
    const scene = new THREE.Scene();
    const tex: any = new THREE.CompressedTexture([], 32, 32);
    tex.userData = {ktx2Bytes: makeKtx2(32, 32)};
    const box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({map: tex}));
    box.name = 'Box';
    scene.add(box);
    const ktxBuf = sceneToGLB(scene as any);
    let gateThrew = false;
    try {
      parseGLB(ktxBuf);
    } catch (e) {
      gateThrew = /KHR_texture_basisu/.test(String(e));
    }
    assert(gateThrew, 'SHADE-R-1: rendering loads still enforce the KHR_texture_basisu decoder gate');

    const plain = new THREE.Scene();
    const plainBox = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
    plainBox.name = 'Box';
    plain.add(plainBox);
    const current = hydrateGLBDataToThree(
      toGLBData(sceneToGLB(plain as any)),
      RealTHREE,
    );
    let editErr = '';
    let applied = false;
    try {
      const res = await editSandboxedNode(
        null as any,
        current as any,
        {target: 'Box', replacement: ktxBuf} as any,
        RealTHREE,
      );
      applied = res.receipt.applied;
    } catch (e) {
      editErr = String(e);
    }
    assert(
      !/KHR_texture_basisu/.test(editErr) && (applied || /Unsupported replacement features/.test(editErr)),
      `SHADE-R-1: editSandboxedNode skips the KHR_texture_basisu decoder gate and reaches the splicer (${editErr || 'applied'})`,
    );
    const parsedSkipped = toGLBData(ktxBuf, {skipRequiredDecoderCheck: true});
    assert(
      (parsedSkipped.gltf.extensionsRequired ?? []).includes('KHR_texture_basisu'),
      'SHADE-R-1: toGLBData(..., {skipRequiredDecoderCheck: true}) parses KTX2-required GLBs',
    );
    const srcs = ['sandbox.ts', 'sandbox-edits.ts', 'three-live-element.ts'].map((f) =>
      fs.readFileSync(path.resolve(__dirname, '../../src', f), 'utf8'),
    );
    assert(
      srcs.every((s) => s.includes('skipRequiredDecoderCheck: true')) &&
        (srcs[2]!.match(/skipRequiredDecoderCheck:\s*true/g) ?? []).length >= 2,
      'SHADE-R-1: sandbox compile, scene edits and both GLB/glTF export paths skip the decoder gate',
    );
  }

  // ---- SHADE-R-2: GLSL uniforms written by animate() every frame ----
  {
    const makeScene = (drive: (u: any, t: number) => void) => {
      const scene = new THREE.Scene();
      const mat = new THREE.ShaderMaterial({
        uniforms: {time: {value: 1.0}, uColor: {value: new THREE.Color(0.2, 0.4, 0.6)}},
        vertexShader: PASS_VS,
        fragmentShader: `
          uniform float time;
          uniform vec3 uColor;
          varying vec2 vUv;
          void main() { gl_FragColor = vec4(fract(time * 0.25) + uColor.r * 0.0, uColor.g, 0.0, 1.0); }
        `,
      });
      mat.name = 'Clock';
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
      mesh.name = 'Plane';
      scene.add(mesh);
      (scene as any).userData.animate = (t: number) => drive(mat.uniforms, t);
      return {scene, mat};
    };
    const hasTime = (g: any) => (g?.nodes ?? []).some((n: any) => n.op === 'builtin' && n.name === 'time');

    resetCompilerState();
    const exact = makeScene((u, t) => {
      u.time.value = t;
    });
    const uColorRef = exact.mat.uniforms.uColor.value;
    const g1 = parseGLB(sceneToGLB(exact.scene as any, {duration: 1, fps: 4})).gltf;
    const d1 = getLastConversionDiagnostics();
    assert(
      hasTime(g1.materials?.[0]?.extras?.tsl) &&
        d1.some((d) => d.code === 'TL115' && String(d.symbol).endsWith('.measuredTime') && d.message.includes("'time'")),
      'SHADE-R-2: `uniforms.time.value = t` in animate() maps the uniform to the TSL time builtin (TL115 note)',
    );
    assert(
      exact.mat.uniforms.time.value === 1.0 && exact.mat.uniforms.uColor.value === uColorRef,
      'SHADE-R-2: sampled uniforms are restored after the bake (object identity kept)',
    );

    resetCompilerState();
    const scaled = makeScene((u, t) => {
      u.time.value = t * 0.5;
      u.uColor.value.setRGB(0.2, 0.4 + 0.1 * t, 0.6);
    });
    const g2 = parseGLB(sceneToGLB(scaled.scene as any, {duration: 1, fps: 4})).gltf;
    const d2 = getLastConversionDiagnostics();
    const frozen = d2.find((d) => d.code === 'TL115' && String(d.symbol).endsWith('.frozenUniforms'));
    assert(
      !hasTime(g2.materials?.[0]?.extras?.tsl) &&
        frozen !== undefined &&
        frozen.message.includes("'time'") &&
        frozen.message.includes("'uColor'"),
      `SHADE-R-2: per-frame writes that are not elapsed seconds warn that the uniforms export frozen (${frozen?.message})`,
    );
    assert(
      approx(scaled.mat.uniforms.uColor.value.g, 0.4, 1e-6),
      'SHADE-R-2: Color uniforms are restored in place after sampling',
    );

    resetCompilerState();
    const scene3 = new THREE.Scene();
    const mat3 = new THREE.ShaderMaterial({
      uniforms: {uTime: {value: 0}},
      vertexShader: PASS_VS,
      fragmentShader: 'uniform float uTime; void main() { gl_FragColor = vec4(fract(uTime), 0.0, 0.0, 1.0); }',
    });
    scene3.add(new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat3));
    (scene3 as any).userData.animate = (t: number) => {
      mat3.uniforms.uTime.value = t * 3;
    };
    sceneToGLB(scene3 as any, {duration: 1, fps: 4});
    assert(
      getLastConversionDiagnostics().some((d) => d.code === 'TL115' && String(d.symbol).includes('.timeScale.uTime')),
      'SHADE-R-2: a conventional time uniform driven with a scaled clock warns about the rate mismatch',
    );

    resetCompilerState();
    const scene4 = new THREE.Scene();
    const mat4 = new THREE.ShaderMaterial({
      uniforms: {uUnused: {value: 0}},
      vertexShader: PASS_VS,
      fragmentShader: 'uniform float uUnused; void main() { gl_FragColor = vec4(0.5, 0.0, 0.0, 1.0); }',
    });
    scene4.add(new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat4));
    (scene4 as any).userData.animate = (t: number) => {
      mat4.uniforms.uUnused.value = t * 7;
    };
    sceneToGLB(scene4 as any, {duration: 1, fps: 4});
    assert(
      !getLastConversionDiagnostics().some((d) =>
        String(d.symbol).endsWith('.frozenUniforms') || String(d.symbol).endsWith('.measuredTime'),
      ),
      'SHADE-R-2: unused uniforms updated in animate() do not emit frozen/time warnings',
    );
  }

  // ---- SHADE-R-3: canonical webgl-noise 3D simplex is recognised exactly ----
  {
    const mod289 = (x: number) => x - Math.floor(x * (1 / 289)) * 289;
    const permute = (x: number) => mod289((x * 34 + 10) * x);
    const tis = (r: number) => 1.79284291400159 - 0.85373472095314 * r;
    // Literal port of webgl-noise snoise(vec3) (ns = n_ * D.wyz - D.xzx).
    const snoiseRef = (vx: number, vy: number, vz: number): number => {
      const s = (vx + vy + vz) / 3;
      const i = [Math.floor(vx + s), Math.floor(vy + s), Math.floor(vz + s)];
      const t = (i[0]! + i[1]! + i[2]!) / 6;
      const x0 = [vx - i[0]! + t, vy - i[1]! + t, vz - i[2]! + t];
      const g = [x0[0]! >= x0[1]! ? 1 : 0, x0[1]! >= x0[2]! ? 1 : 0, x0[2]! >= x0[0]! ? 1 : 0];
      const l = [1 - g[0]!, 1 - g[1]!, 1 - g[2]!];
      const lzxy = [l[2]!, l[0]!, l[1]!];
      const i1 = g.map((gv, k) => Math.min(gv, lzxy[k]!));
      const i2 = g.map((gv, k) => Math.max(gv, lzxy[k]!));
      const xs = [
        x0,
        x0.map((v, k) => v - i1[k]! + 1 / 6),
        x0.map((v, k) => v - i2[k]! + 1 / 3),
        x0.map((v) => v - 0.5),
      ];
      const im = i.map(mod289);
      const off = [
        [0, 0, 0],
        i1,
        i2,
        [1, 1, 1],
      ];
      const f = Math.fround;
      const n_ = f(0.142857142857);
      const nsx = f(n_ * 2);
      const nsy = f(f(n_ * 0.5) - 1);
      const nsz = 1 / 7;
      let sum = 0;
      for (let k = 0; k < 4; k++) {
        const o = off[k]!;
        const p = permute(permute(permute(im[2]! + o[2]!) + im[1]! + o[1]!) + im[0]! + o[0]!);
        const j = p - 49 * Math.floor(p * nsz * nsz);
        const x_ = Math.floor(j * nsz);
        const y_ = Math.floor(j - 7 * x_);
        const x = f(f(x_ * nsx) + nsy);
        const y = f(f(y_ * nsx) + nsy);
        const h = f(f(1 - Math.abs(x)) - Math.abs(y));
        const sh = h <= 0 ? -1 : 0;
        const gx = x + (Math.floor(x) * 2 + 1) * sh;
        const gy = y + (Math.floor(y) * 2 + 1) * sh;
        const nrm = tis(gx * gx + gy * gy + h * h);
        const q = xs[k]!;
        let m = Math.max(0.6 - (q[0]! * q[0]! + q[1]! * q[1]! + q[2]! * q[2]!), 0);
        m = m * m;
        sum += m * m * nrm * (gx * q[0]! + gy * q[1]! + h * q[2]!);
      }
      return 42 * sum;
    };
    let maxErr = 0;
    let seed = 12345;
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return (seed / 2147483648) * 40 - 20;
    };
    for (let n = 0; n < 400; n++) {
      const [x, y, z] = [rnd(), rnd(), rnd()];
      const ref = Math.max(-1, Math.min(1, snoiseRef(x, y, z)));
      maxErr = Math.max(maxErr, Math.abs(2 * tslSimplexNoise3D(x, y, z) - 1 - ref));
    }
    assert(maxErr < 1e-4, `SHADE-R-3: builtin simplexNoise3D equals webgl-noise snoise(vec3) (max err ${maxErr})`);

    const ASHIMA_SNOISE_3D = `
      vec3 mod289(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
      vec4 mod289(vec4 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
      vec4 permute(vec4 x) { return mod289(((x*34.0)+10.0)*x); }
      vec4 taylorInvSqrt(vec4 r) { return 1.79284291400159 - 0.85373472095314 * r; }
      float snoise(vec3 v) {
        const vec2 C = vec2(1.0/6.0, 1.0/3.0);
        const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);
        vec3 i  = floor(v + dot(v, C.yyy));
        vec3 x0 = v - i + dot(i, C.xxx);
        vec3 g = step(x0.yzx, x0.xyz);
        vec3 l = 1.0 - g;
        vec3 i1 = min(g.xyz, l.zxy);
        vec3 i2 = max(g.xyz, l.zxy);
        vec3 x1 = x0 - i1 + C.xxx;
        vec3 x2 = x0 - i2 + C.yyy;
        vec3 x3 = x0 - D.yyy;
        i = mod289(i);
        vec4 p = permute(permute(permute(
                  i.z + vec4(0.0, i1.z, i2.z, 1.0))
                + i.y + vec4(0.0, i1.y, i2.y, 1.0))
                + i.x + vec4(0.0, i1.x, i2.x, 1.0));
        float n_ = 0.142857142857;
        vec3 ns = n_ * D.wyz - D.xzx;
        vec4 j = p - 49.0 * floor(p * ns.z * ns.z);
        vec4 x_ = floor(j * ns.z);
        vec4 y_ = floor(j - 7.0 * x_);
        vec4 x = x_ * ns.x + ns.yyyy;
        vec4 y = y_ * ns.x + ns.yyyy;
        vec4 h = 1.0 - abs(x) - abs(y);
        vec4 b0 = vec4(x.xy, y.xy);
        vec4 b1 = vec4(x.zw, y.zw);
        vec4 s0 = floor(b0) * 2.0 + 1.0;
        vec4 s1 = floor(b1) * 2.0 + 1.0;
        vec4 sh = -step(h, vec4(0.0));
        vec4 a0 = b0.xzyw + s0.xzyw * sh.xxyy;
        vec4 a1 = b1.xzyw + s1.xzyw * sh.zzww;
        vec3 p0 = vec3(a0.xy, h.x);
        vec3 p1 = vec3(a0.zw, h.y);
        vec3 p2 = vec3(a1.xy, h.z);
        vec3 p3 = vec3(a1.zw, h.w);
        vec4 norm = taylorInvSqrt(vec4(dot(p0,p0), dot(p1,p1), dot(p2,p2), dot(p3,p3)));
        p0 *= norm.x;
        p1 *= norm.y;
        p2 *= norm.z;
        p3 *= norm.w;
        vec4 m = max(0.6 - vec4(dot(x0,x0), dot(x1,x1), dot(x2,x2), dot(x3,x3)), 0.0);
        m = m * m;
        return 42.0 * dot(m*m, vec4(dot(p0,x0), dot(p1,x1), dot(p2,x2), dot(p3,x3)));
      }
    `;
    const res = compileGlslToTsl({
      vertexShader: PASS_VS,
      fragmentShader: `
        uniform vec3 uOff;
        varying vec2 vUv;
        ${ASHIMA_SNOISE_3D}
        void main() {
          float n = snoise(vec3(vUv * 4.0, 1.5) + uOff);
          gl_FragColor = vec4(vec3(n * 0.5 + 0.5), 1.0);
        }
      `,
      uniforms: {uOff: {value: [0.25, -3.5, 7.0]}},
    });
    const noiseOps = res.ok ? res.graph.nodes.filter((n) => n.op === 'simplexNoise3D').length : -1;
    assert(res.ok && noiseOps === 1, `SHADE-R-3: canonical 3D snoise helper lowers to one simplexNoise3D op (${res.ok ? noiseOps : (res as any).reason})`);
    if (res.ok) {
      const uv: [number, number] = [0.37, 0.81];
      const want = lin(Math.max(0, Math.min(1, snoiseRef(uv[0] * 4 + 0.25, uv[1] * 4 - 3.5, 1.5 + 7.0) * 0.5 + 0.5)));
      assert(approx(red(res, {uv}), want, 1e-3), `SHADE-R-3: evaluated noise matches the GLSL source (${red(res, {uv})} vs ${want})`);
    }

    // Legacy 2D webgl-noise (+1.0 in permute) is NOT silently mapped to +10.0:
    // a single call inlines cleanly within MAX_TSL_NODES (128) after compaction,
    // while multi-call fails cleanly with TL117.
    const OLD_SNOISE_2D = `
      vec3 mod289(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
      vec2 mod289(vec2 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
      vec3 permute(vec3 x) { return mod289(((x*34.0)+1.0)*x); }
      float snoise(vec2 v) {
        const vec4 C = vec4(0.211324865405187, 0.366025403784439, -0.577350269189626, 0.024390243902439);
        vec2 i = floor(v + dot(v, C.yy));
        vec2 x0 = v - i + dot(i, C.xx);
        vec2 i1 = (x0.x > x0.y) ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
        vec4 x12 = x0.xyxy + C.xxzz;
        x12.xy -= i1;
        i = mod289(i);
        vec3 p = permute(permute(i.y + vec3(0.0, i1.y, 1.0)) + i.x + vec3(0.0, i1.x, 1.0));
        vec3 m = max(0.5 - vec3(dot(x0,x0), dot(x12.xy,x12.xy), dot(x12.zw,x12.zw)), 0.0);
        m = m*m; m = m*m;
        vec3 x = 2.0 * fract(p * C.www) - 1.0;
        vec3 h = abs(x) - 0.5;
        vec3 ox = floor(x + 0.5);
        vec3 a0 = x - ox;
        m *= 1.79284291400159 - 0.85373472095314 * (a0*a0 + h*h);
        vec3 g;
        g.x = a0.x * x0.x + h.x * x0.y;
        g.yz = a0.yz * x12.xz + h.yz * x12.yw;
        return 130.0 * dot(m, g);
      }
    `;
    const old1 = compileGlslToTsl({
      vertexShader: PASS_VS,
      fragmentShader: `varying vec2 vUv; ${OLD_SNOISE_2D} void main() { gl_FragColor = vec4(vec3(snoise(vUv * 4.0) * 0.5 + 0.5), 1.0); }`,
    });
    assert(
      old1.ok && old1.graph.nodes.every((n) => n.op !== 'simplexNoise2D'),
      `SHADE-R-3: single-call legacy +1.0 2D snoise inlines verbatim without substituting +10.0 (${old1.ok ? old1.graph.nodes.length : (old1 as any).reason})`,
    );
    const old3 = compileGlslToTsl({
      vertexShader: PASS_VS,
      fragmentShader: `varying vec2 vUv; ${OLD_SNOISE_2D} void main() { float s = 0.0; for (int i = 0; i < 3; i++) s += snoise(vUv * float(i + 1)); gl_FragColor = vec4(vec3(s * 0.5 + 0.5), 1.0); }`,
    });
    assert(!old3.ok && old3.code === 'TL117', 'SHADE-R-3: multi-call legacy +1.0 2D snoise returns TL117 instead of silently substituting +10.0');
  }

  // ---- SHADE-R-5: if/else assigning the same value in both branches ----
  {
    const res = compileGlslToTsl({
      vertexShader: PASS_VS,
      fragmentShader: `
        uniform float uC;
        void main() {
          float r = 0.0;
          if (uC > 0.5) { r = 0.1; } else { r = 0.1; }
          gl_FragColor = vec4(r, 0.0, 0.0, 1.0);
        }
      `,
      uniforms: {uC: {value: 1.0}},
    });
    assert(approx(red(res), lin(0.1), 1e-4), `SHADE-R-5: identical if/else assignments are kept (got ${red(res)})`);
  }

  // ---- SHADE-R-6: __VERSION__ for GLSL ES 1.00 RawShaderMaterial ----
  {
    const fs100 = `
      precision mediump float;
      void main() {
      #if __VERSION__ >= 300
        gl_FragColor = vec4(1.0, 0.0, 0.0, 1.0);
      #else
        gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
      #endif
      }
    `;
    const vsRaw = `
      precision mediump float;
      attribute vec3 position;
      uniform mat4 modelViewMatrix;
      uniform mat4 projectionMatrix;
      void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
    `;
    assert(approx(red(compileGlslToTsl({vertexShader: vsRaw, fragmentShader: fs100, rawShader: true})), 0, 1e-6), 'SHADE-R-6: RawShaderMaterial without #version sees __VERSION__ 100');
    assert(
      approx(red(compileGlslToTsl({vertexShader: vsRaw, fragmentShader: fs100, rawShader: true, glslVersion: '300 es'})), 1, 1e-6),
      'SHADE-R-6: RawShaderMaterial with glslVersion GLSL3 sees __VERSION__ 300',
    );
    assert(approx(red(compileGlslToTsl({vertexShader: PASS_VS, fragmentShader: fs100})), 1, 1e-6), 'SHADE-R-6: ShaderMaterial always sees __VERSION__ 300');
    assert(
      approx(red(compileGlslToTsl({vertexShader: PASS_VS, fragmentShader: `#version 100\n${fs100}`})), 0, 1e-6),
      'SHADE-R-6: direct compileGlslToTsl call with explicit #version 100 sees __VERSION__ 100',
    );
    const rawMat3: any = new THREE.RawShaderMaterial({
      vertexShader: vsRaw,
      fragmentShader: fs100,
      glslVersion: '300 es',
    });
    assert(rawMat3.glslVersion === '300 es', 'SHADE-R-6: SafeRawShaderMaterial preserves glslVersion');
  }

  // ---- SHADE-R-10: normalize(worldPos - cameraPosition) == -viewDirection ----
  {
    const vs = `
      varying vec3 vWorldPos;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `;
    const res = compileGlslToTsl({
      vertexShader: vs,
      fragmentShader: `
        varying vec3 vWorldPos;
        void main() {
          vec3 d = normalize(vWorldPos - cameraPosition);
          gl_FragColor = vec4(-d.z, 0.0, 0.0, 1.0);
        }
      `,
    });
    assert(
      res.ok && approx(red(res, {viewDirection: [0, 0, 1]}), 1, 1e-4) && approx(red(res, {viewDirection: [0, 0, -1]}), 0, 1e-4),
      `SHADE-R-10: normalize(worldPos - cameraPosition) lowers to -viewDirection (${res.ok ? 'ok' : (res as any).reason})`,
    );
    const bad = compileGlslToTsl({
      vertexShader: vs,
      fragmentShader: `
        varying vec3 vWorldPos;
        void main() { gl_FragColor = vec4(length(vec3(1.0) - cameraPosition), 0.0, 0.0, 1.0); }
      `,
    });
    assert(!bad.ok && bad.code === 'TL117', 'SHADE-R-10: other X - cameraPosition forms still give TL117');
  }

  // ---- SHADE-R-8: mat3(modelMatrix) normals on non-uniformly scaled meshes ----
  {
    const mat = () =>
      new THREE.ShaderMaterial({
        vertexShader: `
          varying vec3 vN;
          void main() {
            vN = normalize(mat3(modelMatrix) * normal);
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: 'varying vec3 vN; void main() { gl_FragColor = vec4(vN * 0.5 + 0.5, 1.0); }',
      });
    const audit = (sx: number) => {
      resetCompilerState();
      const scene = new THREE.Scene();
      const parent = new THREE.Group();
      parent.scale.set(sx, 1, 1);
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat());
      mesh.name = 'Stretched';
      parent.add(mesh);
      scene.add(parent);
      return auditSceneForLowering(scene).some((d) => d.code === 'TL115' && String(d.symbol).endsWith('.nonUniformNormal'));
    };
    assert(audit(3) && !audit(1), 'SHADE-R-8: non-uniform (ancestor) scale warns that mat3(modelMatrix) normals differ; uniform scale does not');
  }

  // ---- SHADE-R-9: toon message when gradientMap texels are unreadable ----
  {
    resetCompilerState();
    const scene = new THREE.Scene();
    const grad: any = new THREE.Texture();
    grad.image = {width: 4, height: 1};
    const toon = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshToonMaterial({gradientMap: grad}));
    toon.name = 'Toon';
    scene.add(toon);
    const d = auditSceneForLowering(scene).find((x) => x.code === 'TL113' && x.symbol === 'MeshToonMaterial');
    assert(
      d !== undefined && d.message.includes('no CPU-readable pixel data') && !d.message.includes('.r texels'),
      `SHADE-R-9: unreadable gradientMap reports the default ramp (${d?.message})`,
    );
  }

  // ---- SHADE-R-11: USD RectLight intensity is the RectAreaLight luminance ----
  {
    resetCompilerState();
    const scene = new THREE.Scene();
    scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()));
    const rect = new THREE.RectAreaLight(0xffffff, 5, 2, 3);
    rect.name = 'Panel';
    rect.position.set(0, 2, 0);
    rect.lookAt(0, 0, 0);
    scene.add(rect);
    const rectIntensity = (usda: string): number | undefined => {
      const m = /def RectLight "[^"]*"[^{]*\{[^}]*?float inputs:intensity = ([0-9.eE+-]+)/.exec(usda);
      return m ? Number(m[1]) : undefined;
    };
    const fromScene = rectIntensity(generateUSDA(scene as any));
    const fromGlb = rectIntensity(generateUSDA(sceneToGLB(scene as any) as any));
    assert(
      approx(fromScene, 5, 1e-4) && approx(fromGlb, 5, 1e-4),
      `SHADE-R-11: USD RectLight intensity = luminance 5 from scene and GLB (got ${fromScene}, ${fromGlb})`,
    );
  }

  // ---- SHADE-R-7: raw-extract path keeps conventional time names static when nothing animates ----
  {
    const bundlePath = [
      path.resolve(process.cwd(), 'dist/three-live-compiler-bundle.min.js'),
      path.resolve(__dirname, '../../dist/three-live-compiler-bundle.min.js'),
      path.resolve(__dirname, '../../../dist/three-live-compiler-bundle.min.js'),
    ].find((p) => fs.existsSync(p));
    if (bundlePath) {
      const realm = vm.createContext({__three_live_host__: {version: 1, now: () => 42, charge: () => {}}});
      vm.runInContext(fs.readFileSync(bundlePath, 'utf8'), realm);
      const usesTime = (animate: boolean): boolean =>
        vm.runInContext(
          `(() => {
            globalThis.__three_live_reset_scene__();
            const m = new THREE.ShaderMaterial({
              uniforms: { uTime: { value: 0.25 } },
              vertexShader: 'void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
              fragmentShader: 'uniform float uTime; void main() { gl_FragColor = vec4(fract(uTime), 0.0, 0.0, 1.0); }',
            });
            scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), m));
            ${animate ? 'globalThis.animate = function (t) {};' : ''}
            const raw = globalThis.__three_live_extract_scene_raw__();
            const g = JSON.parse(raw.materials[0].tsl_json || '{}');
            return (g.nodes || []).some((n) => n.op === 'builtin' && n.name === 'time');
          })()`,
          realm,
        );
      assert(!usesTime(false), 'SHADE-R-7: raw extract keeps uTime static when nothing steps the scene');
      assert(usesTime(true), 'SHADE-R-7: raw extract maps uTime to time when animate() exists');
    } else {
      console.log('   [SKIP] SHADE-R-7: compiler bundle not built');
    }
  }

  // Graph sanity for one exported material.
  assert(validateTslGraph({version: 1, nodes: [], outputs: {}} as any) !== null, 'validator reachable');

  console.log(`shade_audit2_review_test: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
