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

import * as THREE from '../src/three-author';
import {
  sceneToGLB,
  sceneToUSDZ,
  getLastConversionDiagnostics,
} from '../src/three-convert';
import {parseGLB} from '../src/glb-utils';
import {compileGlslToTsl} from '../src/tsl/from-glsl';
import {bakeTslFallbackPbr} from '../src/tsl/bake';
import {evaluateTslGraphCpu} from '../src/tsl/cpu';
import {serializeTslToUsda} from '../src/tsl/usdz';
import {installTslExtension} from '../src/tsl/author';
import {getSharedRegistry} from '../src/plugin';
import {tslPlugin} from '../src/tsl';
tslPlugin.onRegister?.();

let passed = 0;
let failed = 0;

function assert(cond: boolean, msg: string): void {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error(`FAIL: ${msg}`);
  }
}

function approx(a: number, b: number, eps = 1e-3): boolean {
  return Math.abs(a - b) <= eps;
}

/**
 * ShaderMaterial writes gl_FragColor to the sRGB framebuffer unconverted, so
 * the transpiled (linear) extras.tsl color is the sRGB decode of it.
 */
function lin(c: number): number {
  const x = Math.min(1, Math.max(0, c));
  return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
}

const STANDARD_VS = `
varying vec2 vUv;
varying vec3 vNormal;
varying vec3 vWorldPos;
void main() {
  vUv = uv;
  vNormal = normalize(normalMatrix * normal);
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

// 1. Fresnel rim shader (view-dependent + 16x16 mean-color probe). World-space
// normal: view-space `normalMatrix * normal` is not representable (TL117).
const WORLD_NORMAL_VS = STANDARD_VS.replace(
  'normalize(normalMatrix * normal)',
  'normalize(mat3(modelMatrix) * normal)',
);
{
  const res = compileGlslToTsl({
    vertexShader: WORLD_NORMAL_VS,
    fragmentShader: `
      uniform vec3 uBase;
      uniform vec3 uRim;
      uniform float uPower;
      varying vec3 vNormal;
      varying vec3 vWorldPos;
      void main() {
        vec3 N = normalize(vNormal);
        vec3 V = normalize(cameraPosition - vWorldPos);
        float rim = pow(1.0 - max(dot(N, V), 0.0), uPower);
        vec3 col = mix(uBase, uRim, rim);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
    uniforms: {
      uBase: {value: new THREE.Color(0.1, 0.2, 0.4)},
      uRim: {value: new THREE.Color(0.9, 0.95, 1.0)},
      uPower: {value: 3.0},
    },
  });
  assert(res.ok, 'Fixture 1 (Fresnel rim): transpiles cleanly');
  if (res.ok) {
    const facing = evaluateTslGraphCpu(res.validated, {
      normalWorld: [0, 0, 1],
      viewDirection: [0, 0, 1],
    });
    const grazing = evaluateTslGraphCpu(res.validated, {
      normalWorld: [1, 0, 0],
      viewDirection: [0, 0, 1],
    });
    assert(
      facing.color !== undefined && approx(facing.color[0], lin(0.1), 0.02),
      `Fixture 1 facing color ~= uBase (${facing.color})`,
    );
    assert(
      grazing.color !== undefined && approx(grazing.color[0], lin(0.9), 0.02),
      `Fixture 1 grazing color ~= uRim (${grazing.color})`,
    );
    const baked = bakeTslFallbackPbr(res.graph, res.validated);
    assert(
      baked?.mode === 'factor-probe' &&
        Array.isArray(baked.baseColorFactor) &&
        baked.baseColorFactor[0] > lin(0.1) &&
        baked.baseColorFactor[0] < lin(0.9),
      'Fixture 1 Fresnel uses 16x16 mean-color probe between base and rim',
    );
  }
}

// 2. Animated uTime plasma (UV + time -> t=0 preview texture)
{
  const res = compileGlslToTsl({
    vertexShader: STANDARD_VS,
    fragmentShader: `
      uniform float uTime;
      varying vec2 vUv;
      void main() {
        float w = 0.5 + 0.5 * sin(vUv.x * 12.0 + uTime * 2.0);
        vec3 col = vec3(w, 0.5 + 0.5 * cos(vUv.y * 8.0 - uTime), 0.3);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
    uniforms: {uTime: {value: 0}},
  });
  assert(res.ok && res.usesTime, 'Fixture 2 (animated uTime plasma): transpiles and flags usesTime');
  if (res.ok) {
    const t0 = evaluateTslGraphCpu(res.validated, {uv: [0.25, 0.5], time: 0});
    const t1 = evaluateTslGraphCpu(res.validated, {uv: [0.25, 0.5], time: 1.0});
    assert(
      t0.color !== undefined && t1.color !== undefined && !approx(t0.color[0], t1.color[0], 1e-2),
      'Fixture 2 plasma animates with time',
    );
    const baked = bakeTslFallbackPbr(res.graph, res.validated, {size: 32});
    assert(
      baked?.mode === 'texture-t0' && Boolean(baked.baseColorUri?.startsWith('data:image/png;base64,')),
      'Fixture 2 UV+time bakes t=0 preview PNG',
    );
  }
}

// 3. UV stripes (pure static UV -> baked PNG)
{
  const res = compileGlslToTsl({
    vertexShader: STANDARD_VS,
    fragmentShader: `
      varying vec2 vUv;
      void main() {
        float s = step(0.5, fract(vUv.x * 6.0));
        vec3 col = mix(vec3(0.1, 0.1, 0.15), vec3(0.95, 0.7, 0.2), s);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  assert(res.ok && !res.usesTime, 'Fixture 3 (UV stripes): transpiles cleanly');
  if (res.ok) {
    const lo = evaluateTslGraphCpu(res.validated, {uv: [0.02, 0.5]});
    const hi = evaluateTslGraphCpu(res.validated, {uv: [0.12, 0.5]});
    assert(
      lo.color !== undefined && hi.color !== undefined &&
        approx(lo.color[0], lin(0.1)) && approx(hi.color[0], lin(0.95)),
      'Fixture 3 UV stripes evaluate exact stripe values',
    );
  }
}

// 4. UV grid (smoothstep + abs)
{
  const res = compileGlslToTsl({
    fragmentShader: `
      varying vec2 vUv;
      void main() {
        vec2 g = abs(fract(vUv * 10.0) - 0.5);
        float line = 1.0 - smoothstep(0.02, 0.05, min(g.x, g.y));
        gl_FragColor = vec4(mix(vec3(0.1), vec3(0.2, 0.9, 1.0), line), 1.0);
      }
    `,
  });
  assert(res.ok, 'Fixture 4 (UV grid): transpiles cleanly');
}

// 5. UV checker (floor + mod)
{
  const res = compileGlslToTsl({
    fragmentShader: `
      varying vec2 vUv;
      void main() {
        vec2 c = floor(vUv * 8.0);
        float chk = mod(c.x + c.y, 2.0);
        gl_FragColor = vec4(vec3(chk), 1.0);
      }
    `,
  });
  assert(res.ok, 'Fixture 5 (UV checker): transpiles cleanly');
  if (res.ok) {
    const a = evaluateTslGraphCpu(res.validated, {uv: [0.05, 0.05]});
    const b = evaluateTslGraphCpu(res.validated, {uv: [0.2, 0.05]});
    assert(
      a.color !== undefined && b.color !== undefined && approx(a.color[0], 0) && approx(b.color[0], 1),
      'Fixture 5 UV checker alternates 0 and 1',
    );
  }
}

// 6. 3-octave unrolled fBM with the canonical Ashima snoise helper (verified
// by evaluation, then lowered to the builtin simplexNoise2D op).
const ASHIMA_SNOISE_2D = `
      vec3 mod289(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
      vec2 mod289(vec2 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
      vec3 permute(vec3 x) { return mod289(((x*34.0)+10.0)*x); }
      float snoise(vec2 v) {
        const vec4 C = vec4(0.211324865405187,  // (3.0-sqrt(3.0))/6.0
                            0.366025403784439,  // 0.5*(sqrt(3.0)-1.0)
                           -0.577350269189626,  // -1.0 + 2.0 * C.x
                            0.024390243902439); // 1.0 / 41.0
        vec2 i  = floor(v + dot(v, C.yy) );
        vec2 x0 = v -   i + dot(i, C.xx);
        vec2 i1;
        i1 = (x0.x > x0.y) ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
        vec4 x12 = x0.xyxy + C.xxzz;
        x12.xy -= i1;
        i = mod289(i);
        vec3 p = permute( permute( i.y + vec3(0.0, i1.y, 1.0 )) + i.x + vec3(0.0, i1.x, 1.0 ));
        vec3 m = max(0.5 - vec3(dot(x0,x0), dot(x12.xy,x12.xy), dot(x12.zw,x12.zw)), 0.0);
        m = m*m ;
        m = m*m ;
        vec3 x = 2.0 * fract(p * C.www) - 1.0;
        vec3 h = abs(x) - 0.5;
        vec3 ox = floor(x + 0.5);
        vec3 a0 = x - ox;
        m *= 1.79284291400159 - 0.85373472095314 * ( a0*a0 + h*h );
        vec3 g;
        g.x  = a0.x  * x0.x  + h.x  * x0.y;
        g.yz = a0.yz * x12.xz + h.yz * x12.yw;
        return 130.0 * dot(m, g);
      }
`;
{
  const res = compileGlslToTsl({
    fragmentShader: `
      varying vec2 vUv;
      ${ASHIMA_SNOISE_2D}
      void main() {
        float sum = 0.0;
        float amp = 0.5;
        float freq = 2.0;
        for (int i = 0; i < 3; i++) {
          sum += amp * snoise(vUv * freq);
          freq *= 2.0;
          amp *= 0.5;
        }
        gl_FragColor = vec4(vec3(sum), 1.0);
      }
    `,
  });
  assert(res.ok, 'Fixture 6 (3-octave unrolled fBM): transpiles cleanly');
  if (res.ok) {
    const noiseCount = res.graph.nodes.filter((n) => n.op === 'simplexNoise2D').length;
    assert(noiseCount === 3, `Fixture 6 unrolled 3 simplexNoise2D calls (got ${noiseCount})`);
  }
}

// 7. Sine vertex wave displacement -> outputs.position + USDZ displacement
{
  const res = compileGlslToTsl({
    vertexShader: `
      uniform float uTime;
      uniform float uAmp;
      varying vec2 vUv;
      void main() {
        vUv = uv;
        vec3 pos = position;
        pos.y += sin(pos.x * 4.0 + uTime) * uAmp;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
      }
    `,
    fragmentShader: `
      varying vec2 vUv;
      void main() {
        gl_FragColor = vec4(vUv.x, vUv.y, 0.8, 1.0);
      }
    `,
    uniforms: {uTime: {value: 0}, uAmp: {value: 0.25}},
  });
  assert(res.ok && res.hasPosition, 'Fixture 7 (sine vertex wave): emits outputs.position');
  if (res.ok) {
    const ev = evaluateTslGraphCpu(res.validated, {
      positionLocal: [Math.PI / 8, 1.0, 0.0],
      time: 0,
    });
    assert(
      ev.position !== undefined && approx(ev.position[1], 1.25, 1e-3),
      `Fixture 7 vertex wave displaces y to 1.25 (got ${ev.position?.[1]})`,
    );
    const usda = serializeTslToUsda(res.validated, 'WaveMat');
    assert(
      Boolean(usda && usda.surfaceConnections['displacement'] && usda.nodeGraphUsda.includes('outputs:displacement')),
      'Fixture 7 USDZ serializer wires outputs:displacement for outputs.position',
    );
  }
}

// 8. Pure helper function SSA-inlined
{
  const res = compileGlslToTsl({
    fragmentShader: `
      varying vec2 vUv;
      vec3 palette(float t) {
        return 0.5 + 0.5 * cos(6.28318 * (t + vec3(0.0, 0.33, 0.67)));
      }
      void main() {
        gl_FragColor = vec4(palette(vUv.x), 1.0);
      }
    `,
  });
  assert(res.ok, 'Fixture 8 (pure helper function): inlines palette() cleanly');
  if (res.ok) {
    const ev = evaluateTslGraphCpu(res.validated, {uv: [0, 0]});
    assert(
      ev.color !== undefined && approx(ev.color[0], lin(1.0), 1e-2),
      'Fixture 8 palette(0).r ~= 1.0',
    );
  }
}

// 9. RawShaderMaterial (explicit attribute/uniform mat4)
{
  const res = compileGlslToTsl({
    vertexShader: `
      attribute vec3 position;
      attribute vec2 uv;
      uniform mat4 modelViewMatrix;
      uniform mat4 projectionMatrix;
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      precision mediump float;
      varying vec2 vUv;
      void main() {
        gl_FragColor = vec4(vUv, 0.5, 1.0);
      }
    `,
  });
  assert(res.ok, 'Fixture 9 (RawShaderMaterial): transpiles cleanly');
}

// 10. GLSL ES 3.0 (#version 300 es, layout, in/out vec4 fragColor)
{
  const res = compileGlslToTsl({
    vertexShader: `
      #version 300 es
      in vec3 position;
      in vec2 uv;
      out vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      #version 300 es
      precision highp float;
      in vec2 vUv;
      layout(location = 0) out vec4 fragColor;
      void main() {
        fragColor = vec4(vUv.x, 1.0 - vUv.y, 0.25, 1.0);
      }
    `,
  });
  assert(res.ok, 'Fixture 10 (GLSL ES 3.0 in/out + layout): transpiles cleanly');
}

// 11. Preprocessor #define + #ifdef/#else/#endif
{
  const res = compileGlslToTsl({
    fragmentShader: `
      #define GAIN 0.75
      #define USE_GREEN 1
      varying vec2 vUv;
      void main() {
        #ifdef USE_GREEN
          vec3 col = vec3(0.0, GAIN, 0.0);
        #else
          vec3 col = vec3(GAIN, 0.0, 0.0);
        #endif
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  assert(res.ok, 'Fixture 11 (#define + #ifdef): transpiles cleanly');
  if (res.ok) {
    const ev = evaluateTslGraphCpu(res.validated, {uv: [0.5, 0.5]});
    assert(
      ev.color !== undefined && approx(ev.color[0], 0) && approx(ev.color[1], lin(0.75)),
      'Fixture 11 #ifdef took active branch with GAIN=0.75',
    );
  }
}

// 12. Ternary & branchless if/else assignments
{
  const res = compileGlslToTsl({
    fragmentShader: `
      varying vec2 vUv;
      void main() {
        float r = vUv.x > 0.5 ? 1.0 : 0.2;
        float g = 0.1;
        if (vUv.y >= 0.5) {
          g = 0.9;
        } else {
          g = 0.3;
        }
        gl_FragColor = vec4(r, g, 0.0, 1.0);
      }
    `,
  });
  assert(res.ok, 'Fixture 12 (ternary + branchless if/else): transpiles cleanly');
  if (res.ok) {
    const lo = evaluateTslGraphCpu(res.validated, {uv: [0.2, 0.2]});
    const hi = evaluateTslGraphCpu(res.validated, {uv: [0.8, 0.8]});
    assert(
      lo.color !== undefined && hi.color !== undefined &&
        approx(lo.color[0], lin(0.2)) && approx(lo.color[1], lin(0.3)) &&
        approx(hi.color[0], lin(1.0)) && approx(hi.color[1], lin(0.9)),
      'Fixture 12 branchless if/else + ternary match exact values',
    );
  }
}

// 13. Swizzled LHS assignments + tan / radians / inversesqrt / atan2
{
  const res = compileGlslToTsl({
    fragmentShader: `
      varying vec2 vUv;
      void main() {
        vec3 col = vec3(0.4, 0.8, 0.0);
        col.rg *= 0.5;
        col.b = clamp(tan(radians(45.0)) * 0.5 + inversesqrt(4.0) * 0.25, 0.0, 1.0);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  assert(res.ok, 'Fixture 13 (swizzle LHS + tan/radians/inversesqrt): transpiles cleanly');
  if (res.ok) {
    const ev = evaluateTslGraphCpu(res.validated, {uv: [0.5, 0.5]});
    assert(
      ev.color !== undefined &&
        approx(ev.color[0], lin(0.2)) && approx(ev.color[1], lin(0.4)) && approx(ev.color[2], lin(0.625), 1e-2),
      `Fixture 13 computed expected swizzled + math result (${ev.color})`,
    );
  }
}

// 14. Additive glow -> outputs.emissive
{
  const res = compileGlslToTsl({
    fragmentShader: `
      varying vec2 vUv;
      void main() {
        gl_FragColor = vec4(vUv.x, 0.5, 1.0, 0.6);
      }
    `,
    additive: true,
    transparent: true,
  });
  assert(res.ok && res.hasEmissive && res.hasOpacity, 'Fixture 14 (additive glow): emits emissive + opacity');
}

// 15. Transparent alpha shader -> outputs.opacity
{
  const res = compileGlslToTsl({
    fragmentShader: `
      varying vec2 vUv;
      void main() {
        gl_FragColor = vec4(0.2, 0.6, 1.0, vUv.y);
      }
    `,
    transparent: true,
  });
  assert(res.ok && res.hasOpacity, 'Fixture 15 (transparent alpha): emits opacity');
}

// ---- 6 Negative Fixtures (exact TL117 + line number) ----

// Neg 1: while loop
{
  const res = compileGlslToTsl({
    fragmentShader: `varying vec2 vUv;
void main() {
  float x = 0.0;
  while (x < 1.0) { x += 0.1; }
  gl_FragColor = vec4(vec3(x), 1.0);
}`,
  });
  assert(!res.ok && res.code === 'TL117' && res.line === 4 && res.construct === 'while', `Neg 1 (while loop): TL117 line 4 (got ${JSON.stringify(res)})`);
}

// Neg 2: sampler2D / texture2D
{
  const res = compileGlslToTsl({
    fragmentShader: `uniform sampler2D uTex;
varying vec2 vUv;
void main() {
  gl_FragColor = texture2D(uTex, vUv);
}`,
  });
  assert(!res.ok && res.code === 'TL117' && res.line === 1 && res.construct === 'sampler2D', `Neg 2 (sampler2D): TL117 line 1 (got ${JSON.stringify(res)})`);
}

// Neg 3: dFdx
{
  const res = compileGlslToTsl({
    fragmentShader: `varying vec2 vUv;
void main() {
  float dx = dFdx(vUv.x);
  gl_FragColor = vec4(vec3(dx), 1.0);
}`,
  });
  assert(!res.ok && res.code === 'TL117' && res.line === 3 && res.construct === 'dFdx', `Neg 3 (dFdx): TL117 line 3 (got ${JSON.stringify(res)})`);
}

// Neg 4: discard
{
  const res = compileGlslToTsl({
    fragmentShader: `varying vec2 vUv;
void main() {
  if (vUv.x < 0.5) discard;
  gl_FragColor = vec4(1.0);
}`,
  });
  assert(!res.ok && res.code === 'TL117' && res.line === 3 && res.construct === 'discard', `Neg 4 (discard): TL117 line 3 (got ${JSON.stringify(res)})`);
}

// Neg 5: recursion
{
  const res = compileGlslToTsl({
    fragmentShader: `float rec(float x) {
  return rec(x - 1.0);
}
void main() {
  gl_FragColor = vec4(vec3(rec(2.0)), 1.0);
}`,
  });
  assert(!res.ok && res.code === 'TL117' && res.construct === 'rec', `Neg 5 (recursion): TL117 on rec (got ${JSON.stringify(res)})`);
}

// Neg 6: > 128 TSL nodes (or loop > 8 unroll)
{
  const resLoop = compileGlslToTsl({
    fragmentShader: `varying vec2 vUv;
void main() {
  float s = 0.0;
  for (int i = 0; i < 12; i++) { s += sin(vUv.x * float(i)); }
  gl_FragColor = vec4(vec3(s), 1.0);
}`,
  });
  assert(!resLoop.ok && resLoop.code === 'TL117' && resLoop.line === 4, `Neg 6a (unroll > 8): TL117 line 4`);

  // Exceed MAX_TSL_NODES = 128 via 8 unrolled iterations with ~20 ops each
  const resNodes = compileGlslToTsl({
    fragmentShader: `varying vec2 vUv;
void main() {
  float s = vUv.x;
  for (int i = 0; i < 8; i++) {
    float a = sin(s + float(i) * 0.13);
    float b = cos(a + vUv.y * float(i + 1));
    float c = sin(b * 1.7 + a * 0.9);
    float d = cos(c * 2.3 - b * 0.5);
    float e = sin(d + c * 1.1);
    float f = cos(e - a * 0.7);
    s = s + a * 0.1 + b * 0.1 + c * 0.1 + d * 0.1 + e * 0.1 + f * 0.1;
  }
  gl_FragColor = vec4(vec3(s), 1.0);
}`,
  });
  assert(!resNodes.ok && resNodes.code === 'TL117', `Neg 6b (> 128 TSL nodes): TL117 (${JSON.stringify(resNodes)})`);
}

// ---- End-to-End sceneToGLB + sceneToUSDZ + portability + caps ----
{
  const scene = new THREE.Scene();
  const stripeMat = new THREE.ShaderMaterial({
    vertexShader: STANDARD_VS,
    fragmentShader: `
      varying vec2 vUv;
      void main() {
        float s = step(0.5, fract(vUv.x * 4.0));
        gl_FragColor = vec4(mix(vec3(0.05, 0.1, 0.2), vec3(1.0, 0.4, 0.1), s), 1.0);
      }
    `,
  });
  stripeMat.name = 'StripeShader';
  const mesh1 = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), stripeMat);
  mesh1.name = 'StripeBox';
  scene.add(mesh1);

  const badMat = new THREE.ShaderMaterial({
    uniforms: {uColor: {value: new THREE.Color(0x2288ff)}},
    fragmentShader: `
      uniform sampler2D uMap;
      varying vec2 vUv;
      void main() {
        gl_FragColor = texture2D(uMap, vUv);
      }
    `,
  });
  badMat.name = 'BadShader';
  const mesh2 = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), badMat);
  mesh2.name = 'FallbackBox';
  scene.add(mesh2);

  // Portable mode (default): emits extras.tsl + baked PNG baseColorTexture + TL115/TL117
  const portableGlb = sceneToGLB(scene as any, {shaderTextureBakeSize: 32});
  const diags = getLastConversionDiagnostics();
  assert(
    diags.some((d) => d.code === 'TL115' && d.nodeName === 'StripeBox'),
    'sceneToGLB emits TL115 for transpiled ShaderMaterial',
  );
  assert(
    diags.some((d) => d.code === 'TL117' && d.nodeName === 'FallbackBox' && d.message.includes('sampler2D')),
    'sceneToGLB emits TL117 citing sampler2D for unsupported ShaderMaterial',
  );
  const parsedPortable = parseGLB(portableGlb);
  const mats = (parsedPortable.gltf.materials as any[]) ?? [];
  const stripeGltf = mats.find((m) => m.name === 'StripeShader');
  const badGltf = mats.find((m) => m.name === 'BadShader');
  assert(Boolean(stripeGltf?.extras?.tsl?.nodes?.length), 'Portable GLB embeds extras.tsl on transpiled ShaderMaterial');
  assert(
    stripeGltf?.pbrMetallicRoughness?.baseColorTexture?.index !== undefined,
    'Portable GLB bakes static PNG baseColorTexture for UV ShaderMaterial',
  );
  assert(
    !badGltf?.extras?.tsl && Array.isArray(badGltf?.pbrMetallicRoughness?.baseColorFactor),
    'Unsupported ShaderMaterial retains PBR fallback without extras.tsl',
  );

  // Three-live mode: omits static fallback texture while keeping extras.tsl
  const tlGlb = sceneToGLB(scene as any, {portability: 'three-live'});
  const parsedTl = parseGLB(tlGlb);
  const stripeTl = ((parsedTl.gltf.materials as any[]) ?? []).find((m) => m.name === 'StripeShader');
  assert(
    Boolean(stripeTl?.extras?.tsl) && stripeTl?.pbrMetallicRoughness?.baseColorTexture === undefined,
    'portability: "three-live" omits static fallback PNG texture while keeping extras.tsl',
  );

  // USDZ export includes MaterialX TSLGraph
  const usdzBytes = sceneToUSDZ(scene as any, {shaderTextureBakeSize: 32});
  const usdzText = new TextDecoder().decode(usdzBytes);
  assert(usdzText.includes('def NodeGraph "TSLGraph"'), 'USDZ export embeds TSLGraph for transpiled ShaderMaterial');
}

// Opt-in bakeTslFallbackTextures on authored THREE.TSL MeshStandardNodeMaterial
{
  const reg = getSharedRegistry();
  const tslExt = installTslExtension(THREE, reg);
  const TSL = tslExt?.TSL;
  const NodeMat = tslExt?.MeshStandardNodeMaterial;
  if (TSL && NodeMat) {
    const s = new THREE.Scene();
    const nm = new NodeMat();
    nm.name = 'AuthoredTslMat';
    nm.colorNode = TSL.vec3(TSL.uv().x, TSL.uv().y, TSL.float(0.5));
    s.add(new THREE.Mesh(new THREE.PlaneGeometry(1, 1), nm));

    const noBake = parseGLB(sceneToGLB(s as any));
    const mNoBake = (noBake.gltf.materials as any[])[0];
    assert(
      Boolean(mNoBake?.extras?.tsl) && mNoBake?.pbrMetallicRoughness?.baseColorTexture === undefined,
      'Authored THREE.TSL does not bake fallback texture by default',
    );

    const withBake = parseGLB(
      sceneToGLB(s as any, {bakeTslFallbackTextures: true, shaderTextureBakeSize: 32}),
    );
    const mWithBake = (withBake.gltf.materials as any[])[0];
    assert(
      Boolean(mWithBake?.extras?.tsl) && mWithBake?.pbrMetallicRoughness?.baseColorTexture !== undefined,
      'bakeTslFallbackTextures: true bakes PNG fallback texture for authored THREE.TSL',
    );
  }
}

// MAX_BAKED_SHADER_TEXTURES = 8 cap enforcement
{
  const s = new THREE.Scene();
  for (let i = 0; i < 10; i++) {
    const m = new THREE.ShaderMaterial({
      fragmentShader: `varying vec2 vUv; void main() { gl_FragColor = vec4(vUv.x, ${((i + 1) / 11).toFixed(3)}, vUv.y, 1.0); }`,
    });
    m.name = `CapShader_${i}`;
    s.add(new THREE.Mesh(new THREE.PlaneGeometry(1, 1), m));
  }
  const parsed = parseGLB(sceneToGLB(s as any, {shaderTextureBakeSize: 16}));
  const matsAll = (parsed.gltf.materials as any[]) ?? [];
  const bakedCount = matsAll.filter(
    (m) => m?.pbrMetallicRoughness?.baseColorTexture !== undefined,
  ).length;
  assert(bakedCount === 8, `MAX_BAKED_SHADER_TEXTURES caps baked textures at 8 (got ${bakedCount})`);
  const overflowMat = matsAll[9];
  assert(
    overflowMat?.pbrMetallicRoughness?.baseColorTexture === undefined &&
      Array.isArray(overflowMat?.pbrMetallicRoughness?.baseColorFactor) &&
      overflowMat.pbrMetallicRoughness.baseColorFactor[0] < 0.75,
    'Overflow shaders beyond cap fall back to fast 16x16 factor probe',
  );
}

// Adversarial P0/P1 regressions
{
  // 1. Macro expansion bomb -> TL117 (macro_expansion)
  const bomb = [
    `#define A ${Array(40).fill('1.0').join('+')}`,
    `#define B ${Array(40).fill('A').join('+')}`,
    `#define C ${Array(40).fill('B').join('+')}`,
    'void main() { gl_FragColor = vec4(vec3(C), 1.0); }',
  ].join('\n');
  const bombRes = compileGlslToTsl({fragmentShader: bomb});
  assert(
    !bombRes.ok && bombRes.code === 'TL117' && bombRes.construct === 'macro_expansion',
    `Macro expansion bomb rejected with TL117 (got ${JSON.stringify(bombRes)})`,
  );

  // 2. Nested empty loops DoS -> TL117 (complexity_limit)
  const nestedLoops = `
    void main() {
      float x = 0.0;
      for (int a = 0; a < 8; a++)
        for (int b = 0; b < 8; b++)
          for (int c = 0; c < 8; c++)
            for (int d = 0; d < 8; d++) { x = 1.0; }
      gl_FragColor = vec4(vec3(x), 1.0);
    }
  `;
  const loopDosRes = compileGlslToTsl({fragmentShader: nestedLoops});
  assert(
    !loopDosRes.ok && loopDosRes.code === 'TL117' && loopDosRes.construct === 'complexity_limit',
    `Nested loop complexity DoS rejected with TL117 (got ${JSON.stringify(loopDosRes)})`,
  );

  // 3. __proto__ uniform name rejected with TL117
  const protoRes = compileGlslToTsl({
    fragmentShader: 'uniform float __proto__; void main() { gl_FragColor = vec4(vec3(__proto__), 1.0); }',
  });
  assert(!protoRes.ok && protoRes.code === 'TL117', 'Forbidden __proto__ uniform rejected with TL117');

  // 4. modelMatrix * vec4(pos, 1.0) + projectionMatrix * viewMatrix * worldPos -> outputs.position
  const worldPosDisp = compileGlslToTsl({
    vertexShader: `
      varying float vWorldY;
      void main() {
        vec3 pos = position;
        pos.y += 0.5;
        vec4 worldPos = modelMatrix * vec4(pos, 1.0);
        vWorldY = worldPos.y;
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: `
      varying float vWorldY;
      void main() {
        gl_FragColor = vec4(vWorldY, 0.2, 0.3, 1.0);
      }
    `,
  });
  assert(
    worldPosDisp.ok && worldPosDisp.hasPosition,
    `worldPos = modelMatrix * vec4(pos, 1.0); gl_Position = projectionMatrix * viewMatrix * worldPos emits outputs.position`,
  );
  if (worldPosDisp.ok) {
    const ev = evaluateTslGraphCpu(worldPosDisp.validated, {positionLocal: [0, 1, 0]});
    assert(ev.position !== undefined && approx(ev.position[1], 1.5), 'worldPos vertex displacement evaluates y=1.5');
  }

  // 5. Block comment token separation, vector == in if, overloaded helpers + varying access, out highp vec4
  const edgeRes = compileGlslToTsl({
    fragmentShader: `
      #version 300 es
      in vec2 vUv;
      out highp vec4 fragColor;
      float boost(float x) { return x + vUv.x * 0.2; }
      float boost(vec2 p) { return p.x + p.y; }
      void main() {
        float/*c*/v = boost(0.3) + boost(vec2(0.1, 0.1));
        vec2 a = vec2(1.0, 2.0);
        vec2 b = vec2(1.0, 2.0);
        if (a == b) { v += 0.25; }
        fragColor = vec4(vec3(v), 1.0);
      }
    `,
  });
  assert(edgeRes.ok, `Block comment + vector == + overloaded helpers + out highp vec4 transpiles (${JSON.stringify(edgeRes)})`);
  if (edgeRes.ok) {
    const ev = evaluateTslGraphCpu(edgeRes.validated, {uv: [0.5, 0.5]});
    assert(
      ev.color !== undefined && approx(ev.color[0], lin(0.3 + 0.1 + 0.2 + 0.25), 1e-2),
      `Edge fixture evaluates expected 0.85 (got ${ev.color?.[0]})`,
    );
  }

  // 6. Out-of-bounds LHS swizzle rejected with TL117
  const oobSwiz = compileGlslToTsl({
    fragmentShader: `void main() { vec3 c = vec3(0.0); c.w = 1.0; gl_FragColor = vec4(c, 1.0); }`,
  });
  assert(!oobSwiz.ok && oobSwiz.code === 'TL117', 'Out-of-bounds LHS swizzle c.w on vec3 rejected with TL117');
}

console.log(`GLSL-to-TSL tests: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
