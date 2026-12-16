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
 * @fileoverview Native `extras.tsl` (`ValidatedTslGraph`) -> `three/tsl`
 * `MeshStandardNodeMaterial` hydrator for `WebGPURenderer`.
 *
 * Walks the loop-free SSA DAG in topological order, constructing real
 * `three/tsl` nodes bound to live `TSL.uniform(...)` slots so `setTslUniform`
 * and `uTslTime` match the WebGL2 GLSL (`tsl/glsl.ts`) and USDZ MaterialX
 * (`tsl/usdz.ts`) targets identically.
 */

// @ts-ignore Provided via `three-webgpu.ts` in `three-live-webgpu` builds.
import {
  MeshPhysicalNodeMaterial,
  MeshStandardNodeMaterial,
  Vector4,
} from 'three';
// @ts-ignore Provided via `three/tsl` alias in `three-live-webgpu` builds.
import * as TSL from 'three/tsl';
import type {HydratedWebGPUTslMaterial} from '../plugin';
import {
  TSL_TIME_PERIOD_SEC,
  tslTypeArity,
  type TslType,
  type ValidatedTslGraph,
  type ValidatedTslNode,
} from './ir';

// tslint:disable-next-line:no-any Dynamic TSL Node
type AnyNode = any;

function splat(ty: TslType, x: AnyNode): AnyNode {
  switch (ty) {
    case 'vec2':
      return TSL.vec2(x, x);
    case 'vec3':
      return TSL.vec3(x, x, x);
    case 'vec4':
      return TSL.vec4(x, x, x, x);
    default:
      return TSL.float(x);
  }
}

function broadcast(node: AnyNode, srcType: TslType, dstType: TslType): AnyNode {
  if (srcType === dstType) return node;
  if (srcType === 'float') return splat(dstType, node);
  return node;
}

function safeDiv(a: AnyNode, b: AnyNode, ty: TslType): AnyNode {
  const eps = splat(ty, 1e-6);
  const negEps = splat(ty, -1e-6);
  const zero = splat(ty, 0.0);
  const safeB = TSL.select(
    TSL.abs(b).lessThan(eps),
    TSL.select(b.lessThan(zero), negEps, eps),
    b,
  );
  return a.div(safeB);
}

function safeMod(a: AnyNode, b: AnyNode, ty: TslType): AnyNode {
  const eps = splat(ty, 1e-6);
  const negEps = splat(ty, -1e-6);
  const zero = splat(ty, 0.0);
  const d = TSL.select(
    TSL.abs(b).lessThan(eps),
    TSL.select(b.lessThan(zero), negEps, eps),
    b,
  );
  return a.sub(d.mul(TSL.floor(a.div(d))));
}

function safePow(a: AnyNode, b: AnyNode, ty: TslType): AnyNode {
  const e = TSL.clamp(b, splat(ty, -64.0), splat(ty, 64.0));
  const zero = splat(ty, 0.0);
  const one = splat(ty, 1.0);
  const tiny = splat(ty, 1e-8);
  return TSL.select(
    TSL.abs(e).lessThan(tiny),
    one,
    TSL.select(a.lessThanEqual(zero), zero, TSL.pow(TSL.max(a, tiny), e)),
  );
}

function safeClamp(a: AnyNode, b: AnyNode, c: AnyNode): AnyNode {
  return TSL.clamp(a, TSL.min(b, c), TSL.max(b, c));
}

function safeSmoothstep(a: AnyNode, b: AnyNode, c: AnyNode, ty: TslType): AnyNode {
  const t = TSL.clamp(safeDiv(c.sub(a), b.sub(a), ty), splat(ty, 0.0), splat(ty, 1.0));
  return t.mul(t).mul(splat(ty, 3.0).sub(t.mul(2.0)));
}

function safeAtan2(a: AnyNode, b: AnyNode, ty: TslType): AnyNode {
  const tiny = splat(ty, 1e-8);
  return TSL.select(
    TSL.abs(a).lessThan(tiny).and(TSL.abs(b).lessThan(tiny)),
    splat(ty, 0.0),
    TSL.atan(a, b),
  );
}

function safeNormalize(v: AnyNode, ty: TslType): AnyNode {
  if (ty === 'float') {
    return TSL.select(TSL.abs(v).greaterThan(1e-6), TSL.sign(v), TSL.float(0.0));
  }
  const len = TSL.length(v);
  return TSL.select(len.greaterThan(1e-6), v.div(TSL.max(len, 1e-6)), splat(ty, 0.0));
}

// ---------------------------------------------------------------------------
// Procedural Helpers (exact match to tsl/glsl.ts)
// ---------------------------------------------------------------------------

function m289(x: AnyNode): AnyNode {
  return x.sub(TSL.floor(x.mul(1.0 / 289.0)).mul(289.0));
}

function perm(x: AnyNode): AnyNode {
  return m289(x.mul(34.0).add(10.0).mul(x));
}

function tslSimplexNoise2D(v: AnyNode): AnyNode {
  const c0 = 0.21132487;
  const c1 = 0.3660254;
  const c2 = -0.57735026;
  const c3 = 0.024390243;
  const s = v.x.add(v.y).mul(c1);
  const ix0 = TSL.floor(v.x.add(s));
  const iy0 = TSL.floor(v.y.add(s));
  const t = ix0.add(iy0).mul(c0);
  const x0 = v.x.sub(ix0).add(t);
  const y0 = v.y.sub(iy0).add(t);
  const i1x = TSL.select(x0.greaterThan(y0), TSL.float(1.0), TSL.float(0.0));
  const i1y = TSL.float(1.0).sub(i1x);
  const x1 = x0.add(c0).sub(i1x);
  const y1 = y0.add(c0).sub(i1y);
  const x2 = x0.add(c2);
  const y2 = y0.add(c2);
  const ix = m289(ix0);
  const iy = m289(iy0);
  const p0 = perm(perm(iy).add(ix));
  const p1 = perm(perm(iy.add(i1y)).add(ix).add(i1x));
  const p2 = perm(perm(iy.add(1.0)).add(ix).add(1.0));
  const m0 = TSL.max(
    TSL.vec3(0.5, 0.5, 0.5).sub(
      TSL.vec3(
        x0.mul(x0).add(y0.mul(y0)),
        x1.mul(x1).add(y1.mul(y1)),
        x2.mul(x2).add(y2.mul(y2)),
      ),
    ),
    0.0,
  );
  const m2 = m0.mul(m0);
  const m4 = m2.mul(m2);
  const gx = TSL.fract(TSL.vec3(p0, p1, p2).mul(c3)).mul(2.0).sub(1.0);
  const hy = TSL.abs(gx).sub(0.5);
  const ox = gx.sub(TSL.floor(gx.add(0.5)));
  const m = m4.mul(
    TSL.vec3(1.7928429, 1.7928429, 1.7928429).sub(
      ox.mul(ox).add(hy.mul(hy)).mul(0.85373473),
    ),
  );
  const gdot = ox.mul(TSL.vec3(x0, x1, x2)).add(hy.mul(TSL.vec3(y0, y1, y2)));
  return TSL.clamp(TSL.float(0.5).add(TSL.dot(m, gdot).mul(65.0)), 0.0, 1.0);
}

function tslSimplexNoise3D(v: AnyNode): AnyNode {
  const c0 = 0.16666667;
  const c1 = 0.33333334;
  const ns = 0.14285715;
  const s = v.x.add(v.y).add(v.z).mul(c1);
  const i0raw = TSL.floor(v.x.add(s));
  const i1raw = TSL.floor(v.y.add(s));
  const i2raw = TSL.floor(v.z.add(s));
  const t = i0raw.add(i1raw).add(i2raw).mul(c0);
  const p0 = v.sub(TSL.vec3(i0raw, i1raw, i2raw)).add(t);
  const g = TSL.step(p0.yzx, p0.xyz);
  const l = TSL.vec3(1.0, 1.0, 1.0).sub(g.zxy);
  const a1 = TSL.min(g, l);
  const a2 = TSL.max(g, l);
  const p1 = p0.sub(a1).add(c0);
  const p2 = p0.sub(a2).add(c1);
  const p3 = p0.sub(0.5);
  const i0 = m289(i0raw);
  const i1 = m289(i1raw);
  const i2 = m289(i2raw);
  const corners: Array<[AnyNode, AnyNode]> = [
    [perm(perm(perm(i2).add(i1)).add(i0)), p0],
    [perm(perm(perm(i2.add(a1.z)).add(i1).add(a1.y)).add(i0).add(a1.x)), p1],
    [perm(perm(perm(i2.add(a2.z)).add(i1).add(a2.y)).add(i0).add(a2.x)), p2],
    [perm(perm(perm(i2.add(1.0)).add(i1).add(1.0)).add(i0).add(1.0)), p3],
  ];
  let sum: AnyNode = TSL.float(0.0);
  for (const [pk, q] of corners) {
    const j = pk.sub(TSL.floor(pk.mul(ns * ns)).mul(49.0));
    const x_ = TSL.floor(j.mul(ns));
    const y_ = TSL.floor(j.sub(x_.mul(7.0)));
    // webgl-noise: ns = (2/7, 1/14 - 1, 1/7); sh = -step(h, 0) (h <= 0).
    const gx0 = x_.mul(2.0 / 7.0).add(1.0 / 14.0 - 1.0);
    const gy0 = y_.mul(2.0 / 7.0).add(1.0 / 14.0 - 1.0);
    const gz = TSL.float(1.0).sub(TSL.abs(gx0)).sub(TSL.abs(gy0));
    const sz = TSL.select(gz.lessThanEqual(0.0), TSL.float(1.0), TSL.float(0.0));
    const gx = gx0.sub(sz.mul(TSL.select(gx0.greaterThanEqual(0.0), TSL.float(1.0), TSL.float(-1.0))));
    const gy = gy0.sub(sz.mul(TSL.select(gy0.greaterThanEqual(0.0), TSL.float(1.0), TSL.float(-1.0))));
    const inv = TSL.float(1.7928429).sub(
      gx.mul(gx).add(gy.mul(gy)).add(gz.mul(gz)).mul(0.85373473),
    );
    const m0 = TSL.max(TSL.float(0.6).sub(TSL.dot(q, q)), 0.0);
    const m2 = m0.mul(m0);
    const m4 = m2.mul(m2);
    sum = sum.add(
      m4.mul(inv).mul(gx.mul(q.x).add(gy.mul(q.y)).add(gz.mul(q.z))),
    );
  }
  return TSL.clamp(TSL.float(0.5).add(sum.mul(21.0)), 0.0, 1.0);
}

function tslVoronoi2D(u: AnyNode, jit: AnyNode): AnyNode {
  const n = TSL.floor(u);
  const fr = u.sub(n);
  const jt = TSL.clamp(jit, 0.0, 1.0);
  let md: AnyNode = TSL.float(8.0);
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const qx = m289(n.x.add(dx));
      const qy = m289(n.y.add(dy));
      const hx = TSL.fract(perm(perm(qx).add(qy)).mul(1.0 / 41.0));
      const hy = TSL.fract(perm(perm(qy.add(7.0)).add(qx).add(13.0)).mul(1.0 / 41.0));
      const cell = TSL.vec2(dx, dy)
        .add(0.5)
        .add(TSL.vec2(hx, hy).sub(0.5).mul(jt))
        .sub(fr);
      md = TSL.min(md, TSL.length(cell));
    }
  }
  return TSL.clamp(md, 0.0, 1.0);
}

function tslChecker(p: AnyNode): AnyNode {
  const m = safeMod(TSL.floor(p.x).add(TSL.floor(p.y)), TSL.float(2.0), 'float');
  return TSL.select(m.greaterThanEqual(1.0), TSL.float(1.0), TSL.float(0.0));
}

function tslFresnel(pw: AnyNode, nw: AnyNode, vd: AnyNode): AnyNode {
  const ndotv = TSL.clamp(TSL.dot(safeNormalize(nw, 'vec3'), safeNormalize(vd, 'vec3')), 0.0, 1.0);
  return safePow(TSL.float(1.0).sub(ndotv), TSL.max(pw, 1e-3), 'float');
}

function tslTriplanar(p: AnyNode, sh: AnyNode, nw: AnyNode): AnyNode {
  const w = safePow(
    TSL.max(TSL.abs(safeNormalize(nw, 'vec3')), TSL.vec3(1e-4, 1e-4, 1e-4)),
    splat('vec3', TSL.clamp(sh, 0.5, 16.0)),
    'vec3',
  );
  const sum = w.x
    .mul(tslSimplexNoise2D(p.yz))
    .add(w.y.mul(tslSimplexNoise2D(p.xz)))
    .add(w.z.mul(tslSimplexNoise2D(p.xy)));
  return sum.div(TSL.max(w.x.add(w.y).add(w.z), 1e-6));
}

function tslHueShift(rgb: AnyNode, ang: AnyNode): AnyNode {
  const k = TSL.vec3(0.57735026, 0.57735026, 0.57735026);
  const c = TSL.cos(ang);
  const s = TSL.sin(ang);
  return rgb
    .mul(c)
    .add(TSL.cross(k, rgb).mul(s))
    .add(k.mul(TSL.dot(k, rgb)).mul(TSL.float(1.0).sub(c)));
}

function tslBumpFromHeight(h: AnyNode, st: AnyNode, nw: AnyNode, wp: AnyNode): AnyNode {
  const n = safeNormalize(nw, 'vec3');
  const dx = TSL.dFdx(wp);
  const dy = TSL.dFdy(wp);
  const r1 = TSL.cross(dy, n);
  const r2 = TSL.cross(n, dx);
  const det = TSL.dot(dx, r1);
  const ad = TSL.abs(det);
  const sgn = TSL.select(det.lessThan(0.0), TSL.float(-1.0), TSL.float(1.0));
  const g = TSL.dFdx(h).mul(r1).add(TSL.dFdy(h).mul(r2)).mul(st).mul(sgn);
  const gl = TSL.length(g);
  const clampedG = g.mul(TSL.min(TSL.float(1.0), ad.mul(0.85).div(TSL.max(gl, 1e-8))));
  return TSL.select(
    ad.lessThan(1e-8),
    n,
    safeNormalize(n.mul(ad).sub(clampedG), 'vec3'),
  );
}

// ---------------------------------------------------------------------------
// SSA Evaluator
// ---------------------------------------------------------------------------

interface EvalStageEnv {
  readonly isVertex: boolean;
  readonly posLocal: AnyNode;
  readonly posWorld: AnyNode;
  readonly normLocal: AnyNode;
  readonly normWorld: AnyNode;
  readonly viewDir: AnyNode;
  readonly uvNode: AnyNode;
  readonly vertexColorNode: AnyNode;
  readonly instanceIndexNode: AnyNode;
  readonly timeNode: AnyNode;
  readonly uniformNodes: readonly AnyNode[];
}

function evaluateTslDagToNodes(
  nodes: readonly ValidatedTslNode[],
  reachable: Uint8Array,
  env: EvalStageEnv,
): AnyNode[] {
  const vals: AnyNode[] = new Array(nodes.length);

  for (let i = 0; i < nodes.length; i++) {
    if (!reachable[i]) continue;
    const n = nodes[i];
    const ty = n.type;
    const a0 = n.args[0] !== undefined ? vals[n.args[0]] : undefined;
    const a1 = n.args[1] !== undefined ? vals[n.args[1]] : undefined;
    const a2 = n.args[2] !== undefined ? vals[n.args[2]] : undefined;
    const t0: TslType = n.args[0] !== undefined ? nodes[n.args[0]].type : 'float';
    const t1: TslType = n.args[1] !== undefined ? nodes[n.args[1]].type : 'float';
    const t2: TslType = n.args[2] !== undefined ? nodes[n.args[2]].type : 'float';

    let out: AnyNode;
    switch (n.op) {
      case 'const': {
        const vs = n.value ?? [0];
        if (ty === 'float') out = TSL.float(vs[0] ?? 0);
        else if (ty === 'vec2') out = TSL.vec2(vs[0] ?? 0, vs[1] ?? 0);
        else if (ty === 'vec3') out = TSL.vec3(vs[0] ?? 0, vs[1] ?? 0, vs[2] ?? 0);
        else out = TSL.vec4(vs[0] ?? 0, vs[1] ?? 0, vs[2] ?? 0, vs[3] ?? 0);
        break;
      }
      case 'builtin': {
        switch (n.builtin) {
          case 'positionLocal':
            out = env.posLocal;
            break;
          case 'positionWorld':
            out = env.posWorld;
            break;
          case 'normalLocal':
            out = env.normLocal;
            break;
          case 'normalWorld':
            out = env.normWorld;
            break;
          case 'viewDirection':
            out = env.viewDir;
            break;
          case 'uv':
            out = env.uvNode;
            break;
          case 'vertexColor':
            out = env.vertexColorNode;
            break;
          case 'instanceIndex':
            out = env.instanceIndexNode;
            break;
          case 'time':
            out = env.timeNode;
            break;
          default:
            out = splat(ty, 0.0);
            break;
        }
        break;
      }
      case 'uniform': {
        const uNode = env.uniformNodes[n.uniformSlot ?? 0] ?? TSL.vec4(0, 0, 0, 0);
        const ar = tslTypeArity(ty);
        out =
          ar === 1
            ? uNode.x
            : ar === 2
              ? uNode.xy
              : ar === 3
                ? uNode.xyz
                : uNode;
        break;
      }
      case 'swizzle': {
        const mask = n.mask ?? 'x';
        out = t0 === 'float' ? splat(ty, a0) : a0[mask];
        break;
      }
      case 'construct': {
        const parts = n.args.map((ai) => vals[ai]);
        if (ty === 'float') out = parts[0];
        else if (ty === 'vec2') out = TSL.vec2(...parts);
        else if (ty === 'vec3') out = TSL.vec3(...parts);
        else out = TSL.vec4(...parts);
        break;
      }
      case 'neg':
        out = a0.negate();
        break;
      case 'abs':
        out = TSL.abs(a0);
        break;
      case 'sign':
        out = TSL.sign(a0);
        break;
      case 'floor':
        out = TSL.floor(a0);
        break;
      case 'ceil':
        out = TSL.ceil(a0);
        break;
      case 'fract':
        out = TSL.fract(a0);
        break;
      case 'sin':
        out = TSL.sin(a0);
        break;
      case 'cos':
        out = TSL.cos(a0);
        break;
      case 'sqrt':
        out = TSL.sqrt(TSL.max(a0, splat(ty, 0.0)));
        break;
      case 'exp':
        out = TSL.exp(TSL.clamp(a0, splat(ty, -80.0), splat(ty, 80.0)));
        break;
      case 'log':
        out = TSL.log(TSL.max(a0, splat(ty, 1e-8)));
        break;
      case 'normalize':
        out = safeNormalize(a0, ty);
        break;
      case 'add':
        out = broadcast(a0, t0, ty).add(broadcast(a1, t1, ty));
        break;
      case 'sub':
        out = broadcast(a0, t0, ty).sub(broadcast(a1, t1, ty));
        break;
      case 'mul':
        out = broadcast(a0, t0, ty).mul(broadcast(a1, t1, ty));
        break;
      case 'div':
        out = safeDiv(broadcast(a0, t0, ty), broadcast(a1, t1, ty), ty);
        break;
      case 'mod':
        out = safeMod(broadcast(a0, t0, ty), broadcast(a1, t1, ty), ty);
        break;
      case 'pow':
        out = safePow(broadcast(a0, t0, ty), broadcast(a1, t1, ty), ty);
        break;
      case 'atan2':
        out = safeAtan2(broadcast(a0, t0, ty), broadcast(a1, t1, ty), ty);
        break;
      case 'min':
        out = TSL.min(broadcast(a0, t0, ty), broadcast(a1, t1, ty));
        break;
      case 'max':
        out = TSL.max(broadcast(a0, t0, ty), broadcast(a1, t1, ty));
        break;
      case 'step':
        out = TSL.step(broadcast(a0, t0, ty), broadcast(a1, t1, ty));
        break;
      case 'clamp':
        out = safeClamp(
          broadcast(a0, t0, ty),
          broadcast(a1, t1, ty),
          broadcast(a2, t2, ty),
        );
        break;
      case 'mix':
        out = TSL.mix(a0, a1, broadcast(a2, t2, ty));
        break;
      case 'smoothstep':
        out = safeSmoothstep(
          broadcast(a0, t0, ty),
          broadcast(a1, t1, ty),
          broadcast(a2, t2, ty),
          ty,
        );
        break;
      case 'dot':
        out = t0 === 'float' ? a0.mul(a1) : TSL.dot(a0, a1);
        break;
      case 'length':
        out = t0 === 'float' ? TSL.abs(a0) : TSL.length(a0);
        break;
      case 'distance':
        out = t0 === 'float' ? TSL.abs(a0.sub(a1)) : TSL.distance(a0, a1);
        break;
      case 'cross':
        out = TSL.cross(a0, a1);
        break;
      case 'reflect':
        out = TSL.reflect(a0, a1);
        break;
      case 'fresnel':
        out = tslFresnel(a0, env.normWorld, env.viewDir);
        break;
      case 'simplexNoise2D':
        out = tslSimplexNoise2D(a0);
        break;
      case 'simplexNoise3D':
        out = tslSimplexNoise3D(a0);
        break;
      case 'voronoi2D':
        out = tslVoronoi2D(a0, a1);
        break;
      case 'checker':
        out = tslChecker(a0);
        break;
      case 'triplanar':
        out = tslTriplanar(a0, a1, env.normWorld);
        break;
      case 'hueShift':
        out = tslHueShift(a0, a1);
        break;
      case 'bumpFromHeight':
        out = env.isVertex
          ? env.normWorld
          : tslBumpFromHeight(a0, a1, env.normWorld, env.posWorld);
        break;
      default:
        out = splat(ty, 0.0);
        break;
    }
    vals[i] = out;
  }
  return vals;
}

/**
 * Hydrates a validated `extras.tsl` graph onto a native Three.js
 * `MeshStandardNodeMaterial` for `WebGPURenderer` (both WebGPU & WebGLBackend).
 */
export function hydrateTslGraphToWebGPUMaterial(
  // tslint:disable-next-line:no-any Source Three.js MeshStandard/PhysicalMaterial
  sourceMat: any,
  rawGraph: unknown,
  elapsedSec = 0,
): HydratedWebGPUTslMaterial | null {
  const graph = rawGraph as ValidatedTslGraph | null;
  if (!graph || !Array.isArray(graph.nodes) || !graph.outputs) return null;

  const isPhysical = Boolean(
    sourceMat &&
      (sourceMat.isMeshPhysicalMaterial ||
        sourceMat.clearcoat > 0 ||
        sourceMat.transmission > 0 ||
        sourceMat.sheen > 0 ||
        sourceMat.iridescence > 0),
  );
  // tslint:disable-next-line:no-any Physical/Standard node material
  const mat: any = isPhysical
    ? new MeshPhysicalNodeMaterial()
    : new MeshStandardNodeMaterial();
  if (sourceMat && typeof sourceMat === 'object') {
    if (typeof sourceMat.name === 'string') mat.name = sourceMat.name;
    if (sourceMat.color) mat.color.copy(sourceMat.color);
    if (typeof sourceMat.roughness === 'number') mat.roughness = sourceMat.roughness;
    if (typeof sourceMat.metalness === 'number') mat.metalness = sourceMat.metalness;
    if (sourceMat.emissive) mat.emissive.copy(sourceMat.emissive);
    if (typeof sourceMat.emissiveIntensity === 'number') {
      mat.emissiveIntensity = sourceMat.emissiveIntensity;
    }
    if (typeof sourceMat.opacity === 'number') mat.opacity = sourceMat.opacity;
    if (typeof sourceMat.transparent === 'boolean') mat.transparent = sourceMat.transparent;
    if (typeof sourceMat.depthWrite === 'boolean') mat.depthWrite = sourceMat.depthWrite;
    if (typeof sourceMat.side === 'number') mat.side = sourceMat.side;
    if (typeof sourceMat.alphaTest === 'number') mat.alphaTest = sourceMat.alphaTest;
    if (sourceMat.map) mat.map = sourceMat.map;
    if (sourceMat.normalMap) mat.normalMap = sourceMat.normalMap;
    if (sourceMat.roughnessMap) mat.roughnessMap = sourceMat.roughnessMap;
    if (sourceMat.metalnessMap) mat.metalnessMap = sourceMat.metalnessMap;
    if (sourceMat.emissiveMap) mat.emissiveMap = sourceMat.emissiveMap;
    if (sourceMat.aoMap) mat.aoMap = sourceMat.aoMap;
    if (sourceMat.envMap) mat.envMap = sourceMat.envMap;
    if (
      typeof sourceMat.envMapIntensity === 'number' &&
      Number.isFinite(sourceMat.envMapIntensity)
    ) {
      mat.envMapIntensity = sourceMat.envMapIntensity;
    }
    if (isPhysical) {
      for (const k of [
        'clearcoat',
        'clearcoatRoughness',
        'transmission',
        'ior',
        'thickness',
        'sheen',
        'sheenRoughness',
        'iridescence',
      ]) {
        if (typeof sourceMat[k] === 'number') mat[k] = sourceMat[k];
      }
    }
    if (sourceMat.clippingPlanes) mat.clippingPlanes = sourceMat.clippingPlanes;
    mat.userData = {...(sourceMat.userData ?? {}), __tlTslPatched: true};
    if (sourceMat.userData?.__tlOwnedEnvMap) {
      sourceMat.envMap = null;
      delete sourceMat.userData.__tlOwnedEnvMap;
    }
  }

  // Allocate live uniform nodes per declared uniform slot.
  const maxSlot = graph.uniformSlots.reduce((m, u) => Math.max(m, u.slot), -1);
  const uniformNodes: AnyNode[] = new Array(Math.max(0, maxSlot + 1));
  for (const u of graph.uniformSlots) {
    uniformNodes[u.slot] = TSL.uniform(
      new Vector4(u.defaultVec4[0], u.defaultVec4[1], u.defaultVec4[2], u.defaultVec4[3]),
    );
  }
  const timeUniform = TSL.uniform(elapsedSec);
  const wrappedTime = safeMod(timeUniform, TSL.float(TSL_TIME_PERIOD_SEC), 'float');

  const uvNode = TSL.uv();
  const vcNode = TSL.vertexColor();
  const instNode = TSL.float(TSL.instanceIndex);

  // Vertex stage (`positionNode`)
  if (graph.usesVertexPosition && graph.outputs.position !== undefined) {
    const vVals = evaluateTslDagToNodes(graph.nodes, graph.vertexReachable, {
      isVertex: true,
      posLocal: TSL.positionLocal,
      posWorld: TSL.positionWorld,
      normLocal: TSL.normalLocal,
      normWorld: TSL.normalWorldGeometry,
      viewDir: TSL.vec3(0.0, 0.0, 1.0),
      uvNode,
      vertexColorNode: vcNode,
      instanceIndexNode: instNode,
      timeNode: wrappedTime,
      uniformNodes,
    });
    const outPos = vVals[graph.outputs.position];
    if (outPos) {
      mat.positionNode = outPos;
    }
  }

  // Fragment stage (uses `normalWorldGeometry` rather than `normalWorld` to avoid
  // circular dependency if `mat.normalNode` is also assigned).
  const hasFrag = graph.fragmentReachable.some((r) => r === 1);
  if (hasFrag) {
    const baseNW = safeNormalize(TSL.normalWorldGeometry, 'vec3');
    const fragNW = TSL.select(TSL.frontFacing, baseNW, baseNW.negate());
    const fragVD = safeNormalize(TSL.cameraPosition.sub(TSL.positionWorld), 'vec3');
    const fVals = evaluateTslDagToNodes(graph.nodes, graph.fragmentReachable, {
      isVertex: false,
      posLocal: TSL.positionLocal,
      posWorld: TSL.positionWorld,
      normLocal: safeNormalize(TSL.normalLocal, 'vec3'),
      normWorld: fragNW,
      viewDir: fragVD,
      uvNode,
      vertexColorNode: vcNode,
      instanceIndexNode: instNode,
      timeNode: wrappedTime,
      uniformNodes,
    });

    if (graph.outputs.color !== undefined && fVals[graph.outputs.color]) {
      const colExpr = TSL.max(fVals[graph.outputs.color], TSL.vec3(0.0, 0.0, 0.0));
      if (sourceMat?.isMeshBasicMaterial && graph.outputs.emissive === undefined) {
        // KHR_materials_unlit + extras.tsl: render unlit via emissive channel with zero diffuse/IBL
        mat.colorNode = TSL.vec3(0.0, 0.0, 0.0);
        mat.emissiveNode = colExpr;
        mat.roughness = 1.0;
        mat.metalness = 0.0;
        mat.envMapIntensity = 0.0;
      } else {
        mat.colorNode = colExpr;
      }
    }
    if (graph.outputs.opacity !== undefined && fVals[graph.outputs.opacity]) {
      mat.transparent = true;
      mat.depthWrite = false;
      mat.alphaTest = Math.max(mat.alphaTest || 0, 0.004);
      mat.opacityNode = TSL.clamp(fVals[graph.outputs.opacity], 0.0, 1.0);
    }
    if (graph.outputs.emissive !== undefined && fVals[graph.outputs.emissive]) {
      mat.emissiveNode = TSL.max(
        fVals[graph.outputs.emissive],
        TSL.vec3(0.0, 0.0, 0.0),
      );
    }
    if (graph.outputs.roughness !== undefined && fVals[graph.outputs.roughness]) {
      mat.roughnessNode = TSL.clamp(fVals[graph.outputs.roughness], 0.04, 1.0);
    }
    if (graph.outputs.metalness !== undefined && fVals[graph.outputs.metalness]) {
      mat.metalnessNode = TSL.clamp(fVals[graph.outputs.metalness], 0.0, 1.0);
    }
    if (graph.outputs.bump !== undefined && fVals[graph.outputs.bump]) {
      const bn = safeNormalize(fVals[graph.outputs.bump], 'vec3');
      const ns =
        graph.outputs.normalScale !== undefined && fVals[graph.outputs.normalScale]
          ? TSL.max(fVals[graph.outputs.normalScale], 0.0)
          : TSL.float(1.0);
      const blendedW = safeNormalize(fragNW.add(bn.sub(fragNW).mul(ns)), 'vec3');
      const viewBump = TSL.cameraViewMatrix.mul(TSL.vec4(blendedW, 0.0)).xyz;
      mat.normalNode = safeNormalize(viewBump, 'vec3');
    }
  }

  return {
    material: mat,
    setUniform(slot: number, vec4: readonly [number, number, number, number]) {
      const u = uniformNodes[slot];
      if (u && u.value) {
        (u.value as Vector4).set(vec4[0], vec4[1], vec4[2], vec4[3]);
      }
    },
    setTime(sec: number) {
      timeUniform.value = sec;
    },
  };
}
