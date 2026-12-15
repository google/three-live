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
 * Audit-2 (slice "shade") regressions for the GLSL -> extras.tsl transpiler:
 * output color space, symbolic matrix spaces, gl_Position chains, varyings of
 * displaced positions, integer/bool semantics, the preprocessor, material
 * defines, time uniforms, user noise helpers and helper scoping.
 */

import {compileGlslToTsl, type GlslToTslResult} from '../src/tsl/from-glsl';
import {evaluateTslGraphCpu, type TslEvalContext} from '../src/tsl/cpu';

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

function frag(body: string, extra: Record<string, unknown> = {}): GlslToTslResult {
  return compileGlslToTsl({vertexShader: PASS_VS, fragmentShader: body, ...extra});
}

function red(res: GlslToTslResult, ctx: TslEvalContext = {}): number | undefined {
  if (!res.ok) return undefined;
  return evaluateTslGraphCpu(res.validated, ctx).color?.[0];
}

function isTl117(res: GlslToTslResult, construct?: string, reasonIncludes?: string): boolean {
  return (
    !res.ok &&
    res.code === 'TL117' &&
    (construct === undefined || res.construct === construct) &&
    (reasonIncludes === undefined || res.reason.includes(reasonIncludes))
  );
}

// SHADE-1: gl_FragColor is displayed as sRGB, so the linear output is decoded.
{
  const res = frag('void main() { gl_FragColor = vec4(0.5, 2.0, -1.0, 1.0); }');
  const c = res.ok ? evaluateTslGraphCpu(res.validated, {}).color : undefined;
  assert(
    c !== undefined && approx(c[0], lin(0.5), 1e-4) && approx(c[1], 1, 1e-4) && approx(c[2], 0, 1e-4),
    `SHADE-1: gl_FragColor (0.5, 2, -1) -> linear (0.214, 1, 0) (got ${c})`,
  );
}

// SHADE-2: view-space normals are rejected where used; world normals work.
{
  const vs = `
    varying vec3 vNormal;
    void main() {
      vNormal = normalize(normalMatrix * normal);
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }`;
  const used = compileGlslToTsl({
    vertexShader: vs,
    fragmentShader: `varying vec3 vNormal;
      void main() { gl_FragColor = vec4(vec3(dot(normalize(vNormal), vec3(0.0, 0.0, 1.0))), 1.0); }`,
  });
  assert(isTl117(used, undefined, 'view-space normal'), `SHADE-2: fragment use of normalMatrix varying -> TL117 (${JSON.stringify(used)})`);
  const unused = compileGlslToTsl({
    vertexShader: vs,
    fragmentShader: 'void main() { gl_FragColor = vec4(1.0); }',
  });
  assert(unused.ok, 'SHADE-2: unused normalMatrix varying does not block transpilation');

  const arb = compileGlslToTsl({
    vertexShader: `varying vec3 vN;
      void main() {
        vN = normalMatrix * vec3(1.0, 0.0, 0.0);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: 'varying vec3 vN; void main() { gl_FragColor = vec4(vN, 1.0); }',
  });
  assert(isTl117(arb, 'normalMatrix'), `SHADE-2: normalMatrix * vec3(1,0,0) -> TL117 (${JSON.stringify(arb)})`);
  const m3 = compileGlslToTsl({
    vertexShader: `varying vec3 vN;
      void main() {
        vN = mat3(modelMatrix) * vec3(0.0, 0.0, 5.0);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: 'varying vec3 vN; void main() { gl_FragColor = vec4(vN, 1.0); }',
  });
  assert(isTl117(m3, 'mat3(modelMatrix)'), `SHADE-2: mat3(modelMatrix) * const -> TL117 (${JSON.stringify(m3)})`);

  const world = compileGlslToTsl({
    vertexShader: `varying vec3 vN;
      void main() {
        vN = mat3(modelMatrix) * normal;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: 'varying vec3 vN; void main() { vec3 n = normalize(vN); gl_FragColor = vec4(n.x, 0.0, 0.0, 1.0); }',
  });
  assert(
    world.ok && approx(red(world, {normalWorld: [0.5, 0, 0.8660254]}), lin(0.5)),
    `SHADE-2: normalize(mat3(modelMatrix) * normal) varying -> normalWorld (${JSON.stringify(world.ok ? '' : world)})`,
  );
}

// SHADE-3: cameraPosition - X only as a normalized view direction.
{
  const vs = `
    varying vec3 vWorldPos;
    void main() {
      vWorldPos = (modelMatrix * vec4(position, 1.0)).xyz;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }`;
  const dist = compileGlslToTsl({
    vertexShader: vs,
    fragmentShader: `varying vec3 vWorldPos;
      void main() { gl_FragColor = vec4(vec3(length(cameraPosition - vWorldPos) / 100.0), 1.0); }`,
  });
  assert(isTl117(dist, 'length()', 'view vector'), `SHADE-3: length(cameraPosition - vWorldPos) -> TL117 (${JSON.stringify(dist)})`);
  const constSub = frag('void main() { gl_FragColor = vec4(cameraPosition - vec3(0.0), 1.0); }');
  assert(isTl117(constSub, 'cameraPosition'), 'SHADE-3: cameraPosition - vec3(0) -> TL117');
  const dir = compileGlslToTsl({
    vertexShader: vs,
    fragmentShader: `varying vec3 vWorldPos;
      void main() { vec3 V = normalize(cameraPosition - vWorldPos); gl_FragColor = vec4(V.z, 0.0, 0.0, 1.0); }`,
  });
  assert(
    dir.ok && approx(red(dir, {viewDirection: [0, 0.6, 0.8]}), lin(0.8)),
    'SHADE-3: normalize(cameraPosition - vWorldPos) -> viewDirection',
  );
  // SHADE-20: symbolic values in ordinary ops give a construct-specific TL117.
  const sym = frag('void main() { gl_FragColor = vec4(normalize(cameraPosition), 1.0); }');
  assert(
    isTl117(sym, 'normalize()', 'cameraPosition'),
    `SHADE-20: normalize(cameraPosition) -> TL117 naming the construct, not TL501 (${JSON.stringify(sym)})`,
  );
}

// SHADE-4: world-space displacement is rejected; local displacement through
// modelMatrix/viewMatrix still lowers.
{
  const worldDisp = compileGlslToTsl({
    vertexShader: `
      void main() {
        vec3 wp = (modelMatrix * vec4(position, 1.0)).xyz;
        wp.y += 1.0;
        gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
      }`,
    fragmentShader: 'void main() { gl_FragColor = vec4(1.0); }',
  });
  assert(isTl117(worldDisp, 'gl_Position', 'World-space'), `SHADE-4: world-space displacement -> TL117 (${JSON.stringify(worldDisp)})`);
  const staleWorld = compileGlslToTsl({
    vertexShader: `
      varying float vWy;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWy = wp.y;
        vec3 p = position;
        p.y += 1.0;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
      }`,
    fragmentShader: 'varying float vWy; void main() { gl_FragColor = vec4(vWy); }',
  });
  assert(isTl117(staleWorld, 'modelMatrix'), `SHADE-4: undisplaced world position with displaced gl_Position -> TL117 (${JSON.stringify(staleWorld)})`);
  const undisplacedWorld = compileGlslToTsl({
    vertexShader: `
      void main() {
        vec3 wp = (modelMatrix * vec4(position, 1.0)).xyz;
        gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
      }`,
    fragmentShader: 'void main() { gl_FragColor = vec4(1.0); }',
  });
  assert(undisplacedWorld.ok && !undisplacedWorld.hasPosition, 'SHADE-4: undisplaced world-space chain is accepted without outputs.position');
}

// SHADE-5: non-standard gl_Position chains are rejected.
{
  for (const [label, expr] of [
    ['clip-space quad', 'vec4(position, 1.0)'],
    ['HUD', 'vec4(position.xy, 0.0, 1.0)'],
    ['no model-view', 'projectionMatrix * vec4(position, 1.0)'],
    ['view only', 'projectionMatrix * viewMatrix * vec4(position, 1.0) * 1.0'],
  ] as const) {
    const res = compileGlslToTsl({
      vertexShader: `void main() { gl_Position = ${expr}; }`,
      fragmentShader: 'void main() { gl_FragColor = vec4(1.0); }',
    });
    assert(isTl117(res), `SHADE-5: ${label} gl_Position -> TL117 (${JSON.stringify(res)})`);
  }
  const noPos = compileGlslToTsl({
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; }',
    fragmentShader: 'void main() { gl_FragColor = vec4(1.0); }',
  });
  assert(isTl117(noPos, 'gl_Position'), 'SHADE-5: vertex shader without gl_Position -> TL117');
  const mv = compileGlslToTsl({
    vertexShader: `void main() {
        vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mvPosition;
      }`,
    fragmentShader: 'void main() { gl_FragColor = vec4(1.0); }',
  });
  assert(mv.ok && !mv.hasPosition, 'SHADE-5: mvPosition idiom accepted');
}

// SHADE-6: varyings derived from the displaced position are not displaced twice.
{
  const res = compileGlslToTsl({
    vertexShader: `
      varying float vY;
      void main() {
        vec3 p = position;
        p.y += 0.25;
        vY = p.y;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
      }`,
    fragmentShader: 'varying float vY; void main() { gl_FragColor = vec4(vY, 0.0, 0.0, 1.0); }',
  });
  assert(res.ok && res.hasPosition, 'SHADE-6: displaced varying transpiles');
  if (res.ok) {
    // Fragment stage: positionLocal is the displaced position (raw y=0 -> 0.25).
    const c = evaluateTslGraphCpu(res.validated, {positionLocal: [0, 0.25, 0]}).color?.[0];
    assert(approx(c, lin(0.25)), `SHADE-6: vY == displaced y (0.25), not 0.5 (got ${c})`);
  }
  const raw = compileGlslToTsl({
    vertexShader: `
      varying float vY;
      void main() {
        vec3 p = position;
        p.y += 0.25;
        vY = position.y;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
      }`,
    fragmentShader: 'varying float vY; void main() { gl_FragColor = vec4(vY); }',
  });
  assert(isTl117(raw, 'vY'), `SHADE-6: varying of an undisplaced, displaced component -> TL117 (${JSON.stringify(raw)})`);
  const preserved = compileGlslToTsl({
    vertexShader: `
      uniform float uTime;
      varying float vE;
      void main() {
        vec3 p = position;
        float e = sin(position.x * 4.0 + uTime);
        p.y += e;
        vE = e;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
      }`,
    fragmentShader: 'varying float vE; void main() { gl_FragColor = vec4(vE); }',
  });
  assert(preserved.ok, `SHADE-6: varying of an undisplaced but preserved component (x) is accepted (${JSON.stringify(preserved.ok ? '' : preserved)})`);
  assert(
    preserved.ok && preserved.notes.some((n) => n.includes("varying 'vE'") && n.includes('non-affine')),
    'SHADE-6: non-affine varying emits a per-fragment evaluation note',
  );
}

// SHADE-7: integer and bool semantics.
{
  assert(approx(red(frag('void main() { gl_FragColor = vec4(float(int(3.7)) / 10.0); }')), lin(0.3)), 'SHADE-7: int(3.7) == 3');
  assert(approx(red(frag('void main() { gl_FragColor = vec4(float(int(-3.7)) / 10.0); }')), lin(0.0)), 'SHADE-7: int(-3.7) == -3 (clamped to 0 on display)');
  assert(approx(red(frag('void main() { gl_FragColor = vec4(float(5 / 2) / 10.0); }')), lin(0.2)), 'SHADE-7: 5 / 2 == 2');
  assert(approx(red(frag('void main() { int a = 7; int b = 2; a /= b; gl_FragColor = vec4(float(a) / 10.0); }')), lin(0.3)), 'SHADE-7: int a /= 2 truncates');
  assert(approx(red(frag('void main() { gl_FragColor = vec4(float(bool(0.3))); }')), 1), 'SHADE-7: bool(0.3) == true');
  const dyn = frag('varying vec2 vUv; void main() { int k = int(vUv.x * 10.0); gl_FragColor = vec4(float(k / 2) / 10.0); }');
  assert(approx(red(dyn, {uv: [0.75, 0]}), lin(0.3)), 'SHADE-7: dynamic int(7.5) / 2 == 3');
}

// SHADE-8 / SHADE-9 / SHADE-19: preprocessor.
{
  assert(approx(red(frag('#define N 3\n#if N > 2\nvoid main() { gl_FragColor = vec4(1.0); }\n#else\nvoid main() { gl_FragColor = vec4(0.0); }\n#endif')), 1), 'SHADE-8: #if N > 2 takes the #if branch');
  assert(approx(red(frag('#define A\n#define B\n#if defined(A) && defined(B)\nvoid main() { gl_FragColor = vec4(1.0); }\n#else\nvoid main() { gl_FragColor = vec4(0.0); }\n#endif')), 1), 'SHADE-8: defined(A) && defined(B)');
  assert(approx(red(frag('#if (1 + 1) * 2 == 4 || defined(NOPE)\nvoid main() { gl_FragColor = vec4(1.0); }\n#else\nvoid main() { gl_FragColor = vec4(0.0); }\n#endif')), 1), 'SHADE-8: arithmetic / || / parentheses');
  assert(approx(red(frag('#if 0\n#elif __VERSION__ >= 300\nvoid main() { gl_FragColor = vec4(1.0); }\n#else\nvoid main() { gl_FragColor = vec4(0.0); }\n#endif')), 1), 'SHADE-8/19: #elif with predefined __VERSION__ 300');
  assert(isTl117(frag('#if UNKNOWN_MACRO\nvoid main() { gl_FragColor = vec4(1.0); }\n#endif'), '#if'), 'SHADE-8: undefined identifier in #if -> TL117');
  assert(isTl117(frag('#if 1.5\nvoid main() { gl_FragColor = vec4(1.0); }\n#endif'), '#if'), 'SHADE-8: float literal in #if -> TL117');
  assert(approx(red(frag('#if 0\n#if UNKNOWN_MACRO\n#endif\n#endif\nvoid main() { gl_FragColor = vec4(1.0); }')), 1), 'SHADE-8: groups inside a skipped group are not evaluated');
  assert(approx(red(frag('#ifdef GL_ES\nvoid main() { gl_FragColor = vec4(1.0); }\n#else\nvoid main() { gl_FragColor = vec4(0.0); }\n#endif')), 1), 'SHADE-19: GL_ES is predefined');
  assert(isTl117(frag('#error nope\nvoid main() { gl_FragColor = vec4(1.0); }'), '#error'), 'SHADE-19: #error -> TL117');
  const rim = '#ifdef USE_RIM\nvoid main() { gl_FragColor = vec4(1.0); }\n#else\nvoid main() { gl_FragColor = vec4(0.0); }\n#endif';
  assert(approx(red(frag(rim, {defines: {USE_RIM: ''}})), 1), 'SHADE-9: material.defines {USE_RIM: ""} selects the #ifdef branch');
  assert(approx(red(frag(rim, {defines: {USE_RIM: false}})), 0), 'SHADE-9: material.defines value false is not defined');
  assert(approx(red(frag('void main() { gl_FragColor = vec4(GAIN); }', {defines: {GAIN: 0.5}})), lin(0.5)), 'SHADE-9: numeric material define expands');
}

// SHADE-10: time uniforms.
{
  const t = frag('uniform float t; void main() { gl_FragColor = vec4(t); }', {uniforms: {t: {value: 0.5}}});
  assert(t.ok && !t.usesTime && approx(red(t, {time: 3}), lin(0.5)), "SHADE-10: 'uniform float t' stays a static uniform");
  const time = frag('uniform float time; void main() { gl_FragColor = vec4(time); }', {uniforms: {time: {value: 0.25}}});
  assert(time.ok && !time.usesTime, "SHADE-10: 'uniform float time' stays a static uniform");
  const uTime = frag('uniform float uTime; void main() { gl_FragColor = vec4(fract(uTime)); }', {uniforms: {uTime: {value: 0}}});
  assert(
    uTime.ok && uTime.usesTime && uTime.notes.some((n) => n.includes("'uTime'") && n.includes('elapsed seconds')),
    'SHADE-10: conventional uTime maps to time with a TL115 note',
  );
  const staticT = frag('uniform float uTime; void main() { gl_FragColor = vec4(uTime); }', {
    uniforms: {uTime: {value: 0.5}},
    timeUniformNames: [],
  });
  assert(staticT.ok && !staticT.usesTime && approx(red(staticT, {time: 3}), lin(0.5)), 'SHADE-10: timeUniformNames [] keeps uTime static');
}

// SHADE-11: user-defined snoise bodies are honored.
{
  const res = frag(`
    varying vec2 vUv;
    float snoise(vec2 v) { return 0.25; }
    void main() { gl_FragColor = vec4(vec3(snoise(vUv * 3.0)), 1.0); }`);
  assert(approx(red(res, {uv: [0.3, 0.6]}), lin(0.25)), `SHADE-11: user snoise returning 0.25 is inlined (got ${red(res, {uv: [0.3, 0.6]})})`);
  assert(res.ok && !res.graph.nodes.some((n) => n.op === 'simplexNoise2D'), 'SHADE-11: no builtin noise substituted');
}

// SHADE-18: helper functions see globals, not main() locals.
{
  const res = frag(`
    float s = 0.1;
    float getS() { return s; }
    void main() {
      float s = 0.9;
      gl_FragColor = vec4(getS() + s * 0.0);
    }`);
  assert(approx(red(res), lin(0.1)), `SHADE-18: helper returns global s (0.1), not main's local (got ${red(res)})`);
}

console.log(`GLSL-to-TSL audit-2 tests: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
