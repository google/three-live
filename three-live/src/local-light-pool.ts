/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Zero-recompile fixed-identity local punctual light pool.
 *
 * Three.js r187 `LightsNode.customCacheKey()` hashes `light.id` of every visible
 * light (and WebGL2 bakes `NUM_POINT_LIGHTS` / `NUM_SPOT_LIGHTS` into shader
 * `#define`s). When eligible non-shadow local lights exceed `cap`, authored lights
 * are hidden once at configure time and a fixed set of permanently visible proxy
 * `PointLight` / `SpotLight` instances are updated in-place each render (unused
 * slots use `intensity = 0` with `visible = true`).
 */

import type {
  Camera,
  Group,
  Light,
  Matrix4,
  Object3D,
  PointLight,
  SpotLight,
  Vector3,
} from 'three';
import {clampMaxActiveLocalLights, LOCAL_LIGHT_MIN_INTENSITY} from './adaptive-quality';
import {getSharedRegistry, wakeLiveViewers} from './plugin';

export {LOCAL_LIGHT_MIN_INTENSITY};

/**
 * Host `THREE` constructors injected by `ThreeJsView` (`HOST_THREE`) so the
 * `three-live/lighting` bundle never bundles its own copy of `three`.
 */
export interface LocalLightPoolThree {
  readonly Group: new () => Group;
  readonly Matrix4: new () => Matrix4;
  readonly Vector3: new () => Vector3;
  readonly PointLight: new (color?: number, intensity?: number) => PointLight;
  readonly SpotLight: new (color?: number, intensity?: number) => SpotLight;
}
/** Score multiplier keeping currently active pooled lights sticky across midpoints. */
export const LOCAL_LIGHT_HYSTERESIS_FACTOR = 1.25;
/** Minimum camera-cone view weight applied to lights directly behind the camera. */
export const LOCAL_LIGHT_REAR_WEIGHT = 0.15;

/** Normalized frustum plane `[nx, ny, nz, d]` where `nx*x + ny*y + nz*z + d >= 0` is inside. */
export type FrustumPlane = readonly [number, number, number, number];
/** Six normalized frustum tuples or a flat 24-element `Float64Array`. */
export type FrustumPlanesInput = readonly FrustumPlane[] | Float64Array;

/** Pure candidate descriptor for {@link selectActiveLocalLights}. */
export interface LocalLightCandidate {
  readonly id: number;
  readonly position: readonly [number, number, number];
  readonly intensity: number;
  readonly range: number;
  readonly isCurrentlyActive: boolean;
  /** Optional world-space spotlight direction vector (normalized internally) for tight cone bounds. */
  readonly direction?: readonly [number, number, number] | null;
  /** Optional spotlight outer half-angle in radians `(0, π/2)` for tight cone bounds. */
  readonly coneAngleRad?: number | null;
}

const fin = Number.isFinite;
const HALF_PI = Math.PI * 0.5;
const QUARTER_PI = Math.PI * 0.25;
// Pairs of [rowIndex, sign] for left, right, bottom, top, near, far planes.
const PLANE_SPEC = [0, 1, 0, -1, 1, 1, 1, -1, 2, 1, 2, -1];
// Cached per-RENDER AnalyticLightNode subclasses keyed by base PointLightNode/SpotLightNode class.
// tslint:disable-next-line:no-any
const renderLightNodeCache = new WeakMap<any, any>();

const dirDot = (
  fx: number, fy: number, fz: number,
  x: number, y: number, z: number, d: number,
): number => (d <= 1e-4 ? 1 : Math.max(-1, Math.min(1, (fx * x + fy * y + fz * z) / d)));

// tslint:disable-next-line:no-any
function attachPerRenderLightNode(proxy: any): boolean {
  const base = proxy?._lightNode;
  if (typeof base !== 'function') return false;
  let sub = renderLightNodeCache.get(base);
  if (!sub) {
    sub = class extends base {
      // tslint:disable-next-line:no-any
      constructor(light: any) {
        super(light);
        this.updateType = 'render';
      }
    };
    renderLightNodeCache.set(base, sub);
  }
  proxy._lightNode = sub;
  return true;
}

/**
 * Extracts 6 normalized Gribb-Hartmann frustum planes from column-major
 * `projectionMatrix * matrixWorldInverse`. Zero-alloc when `out` is provided.
 */
export function extractFrustumPlanes(
  e: ArrayLike<number>,
  out: Float64Array,
  depthZeroToOne?: boolean,
): Float64Array | null;
export function extractFrustumPlanes(
  e: ArrayLike<number>,
  out: number[][],
  depthZeroToOne?: boolean,
): number[][] | null;
export function extractFrustumPlanes(
  e: ArrayLike<number>,
  out?: undefined,
  depthZeroToOne?: boolean,
): FrustumPlane[] | null;
export function extractFrustumPlanes(
  e: ArrayLike<number>,
  out?: Float64Array | number[][],
  depthZeroToOne = false,
): Float64Array | number[][] | FrustumPlane[] | null {
  if (!e || e.length < 16) return null;
  const flat = out instanceof Float64Array ? out : null;
  if (flat && flat.length < 24) return null;
  const rows: number[][] | null = flat ? null : (out as number[][] | undefined) ?? [];
  for (let i = 0; i < 6; i++) {
    const r = PLANE_SPEC[i * 2]!;
    const s = PLANE_SPEC[i * 2 + 1]!;
    const w = i === 4 && depthZeroToOne ? 0 : 1;
    const a = w * e[3]! + s * e[r]!;
    const b = w * e[7]! + s * e[4 + r]!;
    const c = w * e[11]! + s * e[8 + r]!;
    const d = w * e[15]! + s * e[12 + r]!;
    const len = Math.hypot(a, b, c);
    if (!fin(len) || len <= 1e-12 || !fin(d)) return null;
    const inv = 1 / len;
    const dst = flat ?? (rows![i] ??= [0, 0, 0, 0]);
    const o = flat ? i * 4 : 0;
    dst[o] = a * inv;
    dst[o + 1] = b * inv;
    dst[o + 2] = c * inv;
    dst[o + 3] = d * inv;
  }
  return flat ?? (rows as unknown as FrustumPlane[]);
}

function scoreLight(
  px: number, py: number, pz: number,
  intensity: number, range: number, active: boolean,
  cx: number, cy: number, cz: number,
  planes: FrustumPlanesInput | null | undefined,
  hyst: number,
  hasFwd = false, fx = 0, fy = 0, fz = 0,
  hasDir = false, dx = 0, dy = 0, dz = 0, coneAngle = 0,
): number {
  if (!fin(intensity) || intensity <= LOCAL_LIGHT_MIN_INTENSITY || !fin(px) || !fin(py) || !fin(pz)) return -1;
  const r = fin(range) && range > 0 ? range : 0;
  let sx = px, sy = py, sz = pz, rad = r, hasCone = false;
  if (r > 0 && hasDir && fin(coneAngle) && coneAngle > 0 && coneAngle < HALF_PI) {
    const dl = Math.hypot(dx, dy, dz);
    if (fin(dl) && dl > 1e-9) {
      const a = Math.max(0.01, coneAngle);
      const ca = Math.cos(a);
      const h = a < QUARTER_PI ? r / (2 * ca) : r * ca;
      rad = a < QUARTER_PI ? h : r * Math.sin(a);
      const inv = h / dl;
      sx = px + dx * inv;
      sy = py + dy * inv;
      sz = pz + dz * inv;
      hasCone = true;
    }
  }
  if (planes && rad > 0) {
    const flat = planes instanceof Float64Array;
    if (planes.length >= (flat ? 24 : 6)) {
      for (let i = 0; i < 6; i++) {
        const p = flat ? planes : planes[i]!;
        const o = flat ? i * 4 : 0;
        if (p[o]! * sx + p[o + 1]! * sy + p[o + 2]! * sz + p[o + 3]! < -rad) return -1;
      }
    }
  }
  const vx = px - cx, vy = py - cy, vz = pz - cz;
  const rawDist = Math.hypot(vx, vy, vz);
  const d = Math.max(0.1, rawDist);
  const svx = sx - cx, svy = sy - cy, svz = sz - cz;
  const dCenter = hasCone ? Math.hypot(svx, svy, svz) : rawDist;
  let viewWeight = 1;
  if (hasFwd) {
    let fDot = dirDot(fx, fy, fz, vx, vy, vz, rawDist);
    if (hasCone) {
      const cDot = dirDot(fx, fy, fz, svx, svy, svz, dCenter);
      if (cDot > fDot) fDot = cDot;
    }
    const align = 0.5 + 0.5 * fDot;
    viewWeight = LOCAL_LIGHT_REAR_WEIGHT + (1 - LOCAL_LIGHT_REAR_WEIGHT) * align * align;
  }
  const dEdge = rad > 0 ? Math.max(0, dCenter - rad) : 0;
  const denom = rad > 0 ? dEdge * dEdge + 0.25 * d * d + 0.5 : d * d + 1;
  return (Math.sqrt(intensity) / denom) * viewWeight * (active ? hyst : 1);
}

/**
 * Selects up to `maxCount` active local lights by perceptual (`sqrt(intensity)`)
 * lit-volume-aware proximity (`dEdge^2 + 0.25*d^2 + 0.5` when bounded, `d^2 + 1`
 * when unbounded) with optional frustum sphere / tight spotlight-cone culling,
 * forward camera-cone weighting, `1.25x` sticky hysteresis, and ascending `id` tie-break.
 */
export function selectActiveLocalLights(
  candidates: readonly LocalLightCandidate[],
  cameraPos: readonly [number, number, number],
  maxCount: number,
  frustumPlanes?: FrustumPlanesInput | null,
  hysteresis = LOCAL_LIGHT_HYSTERESIS_FACTOR,
  cameraForward?: readonly [number, number, number] | null,
): number[] {
  const cap = fin(maxCount) ? Math.round(maxCount) : 0;
  if (cap <= 0 || !candidates.length) return [];
  const hyst = fin(hysteresis) && hysteresis >= 1 ? hysteresis : 1;
  const cx = fin(cameraPos[0]) ? cameraPos[0] : 0;
  const cy = fin(cameraPos[1]) ? cameraPos[1] : 0;
  const cz = fin(cameraPos[2]) ? cameraPos[2] : 0;
  let hasFwd = false, fx = 0, fy = 0, fz = 0;
  if (cameraForward && cameraForward.length >= 3) {
    const rx = cameraForward[0], ry = cameraForward[1], rz = cameraForward[2];
    const fl = fin(rx) && fin(ry) && fin(rz) ? Math.hypot(rx, ry, rz) : 0;
    if (fin(fl) && fl > 1e-6) { hasFwd = true; fx = rx / fl; fy = ry / fl; fz = rz / fl; }
  }
  const out: Array<[number, number]> = [];
  for (const c of candidates) {
    const [px, py, pz] = c.position;
    const dir = c.direction;
    const hasDir = Boolean(dir && dir.length >= 3 && fin(dir[0]) && fin(dir[1]) && fin(dir[2]));
    const s = scoreLight(
      px, py, pz, c.intensity, c.range, c.isCurrentlyActive, cx, cy, cz, frustumPlanes, hyst,
      hasFwd, fx, fy, fz,
      hasDir, hasDir ? dir![0] : 0, hasDir ? dir![1] : 0, hasDir ? dir![2] : 0, c.coneAngleRad ?? 0,
    );
    if (s >= 0) out.push([c.id, s]);
  }
  out.sort((a, b) => b[1] - a[1] || a[0] - b[0]);
  return out.slice(0, cap).map((x) => x[0]);
}

/** Proportionally splits `cap` fixed proxy slots between point and spot lights. */
export function splitLocalLightBudget(
  pointCount: number,
  spotCount: number,
  cap: number,
): {pointSlots: number; spotSlots: number} {
  const nn = (v: number) => (fin(v) && v > 0 ? Math.floor(v) : 0);
  const p = nn(pointCount), s = nn(spotCount), c = nn(cap), tot = p + s;
  if (!c || !tot) return {pointSlots: 0, spotSlots: 0};
  if (tot <= c) return {pointSlots: p, spotSlots: s};
  const pt =
    !p || !s
      ? p ? c : 0
      : c === 1
        ? p >= s ? 1 : 0
        : Math.max(1, Math.min(p, c - 1, Math.round((c * p) / tot)));
  const sp = Math.min(s, c - pt);
  return {pointSlots: Math.min(p, c - sp), spotSlots: sp};
}

interface ManagedEntry {
  // tslint:disable-next-line:no-any
  l: any;
  id: number;
  ov: boolean;
  x: number;
  y: number;
  z: number;
  tx: number;
  ty: number;
  tz: number;
  ht: boolean;
  s: number;
  k: boolean;
}

/** Fixed-identity proxy pool for non-shadow `PointLight` / `SpotLight` nodes. */
export class LocalLightPool {
  private sc: Object3D | null = null;
  private src: Light[] = [];
  private grp: Group | null = null;
  private bk: [
    {e: ManagedEntry[]; p: PointLight[]; ids: number[]; cur: number[]},
    {e: ManagedEntry[]; p: SpotLight[]; ids: number[]; cur: number[]},
  ] = [
    {e: [], p: [], ids: [], cur: []},
    {e: [], p: [], ids: [], cur: []},
  ];
  private on = false;
  private lit = 0;
  private lst = false;
  private drt = false;
  private prn = false;
  private cap: number | null = null;
  private readonly v0: Vector3;
  private readonly v1: Vector3;
  private readonly m: Matrix4;
  private readonly pl = new Float64Array(24);
  private readonly pv = new Set<number>();
  private readonly sl = new Map<number, number>();
  private readonly sx: number[] = [];
  private readonly ti: number[] = [];

  constructor(private readonly T: LocalLightPoolThree) {
    this.v0 = new T.Vector3();
    this.v1 = new T.Vector3();
    this.m = new T.Matrix4();
  }

  public get isActive(): boolean { return this.on; }
  public get activeCount(): number { return this.lit; }
  public get pointSlotCount(): number { return this.bk[0].p.length; }
  public get spotSlotCount(): number { return this.bk[1].p.length; }
  public get managedCount(): number { return this.bk[0].e.length + this.bk[1].e.length; }
  public get poolGroup(): Group | null { return this.grp; }
  /** True when the most recent `update()` reassigned a slot or mutated a FRAME-cached uniform. */
  public get lastUpdateChanged(): boolean { return this.lst; }
  /** True when every allocated proxy light uses a per-RENDER `_lightNode` (no frameId bump needed). */
  public get usesPerRenderNodes(): boolean { return this.prn; }
  /** Consumes and clears the sticky dirty flag set whenever any proxy slot mutated. */
  public consumeDirty(): boolean {
    const d = this.drt;
    this.drt = false;
    return d;
  }

  private restore(): void {
    for (const b of this.bk) {
      for (const e of b.e) {
        e.l.visible = e.ov;
        if (e.l.userData) delete e.l.userData.__tlPooledHidden;
      }
      b.e.length = 0;
    }
  }

  private detach(): void {
    this.prn = false;
    if (!this.grp) return;
    this.grp.parent?.remove(this.grp);
    for (const b of this.bk) {
      for (const l of b.p) l.dispose?.();
      b.p = [];
      b.ids = [];
      b.cur = [];
    }
    this.grp = null;
  }

  /** Configures pooling once per load / clear / preset change (never per camera frame). */
  public configure(scene: Object3D | null | undefined, lights: Iterable<Light>, cap: number | null): void {
    this.restore();
    const normCap = cap === null ? null : clampMaxActiveLocalLights(cap);
    this.sc = scene ?? null;
    this.cap = normCap;
    this.lit = 0;
    const seen = new Set<object>();
    const list: Light[] = [];
    // tslint:disable-next-line:no-any
    const el: [any[], any[]] = [[], []];
    let unm = 0;
    for (const l of lights) {
      // tslint:disable-next-line:no-any
      const a = l as any;
      if (!a || seen.has(a) || a.userData?.__tlPoolProxy) continue;
      seen.add(a);
      list.push(l);
      if (!a.isPointLight && !a.isSpotLight) continue;
      if (a.castShadow || a.userData?.__tlAuthoredCastShadow || (a.isSpotLight && (a.map != null || a.colorNode != null))) {
        if (a.visible !== false) unm++;
      } else {
        el[a.isPointLight ? 0 : 1].push(a);
      }
    }
    this.src = list;
    const tot = el[0].length + el[1].length;
    const budget = normCap === null ? Infinity : Math.max(0, normCap - unm);
    if (!this.sc || !tot || tot <= budget) {
      this.on = false;
      this.lst = false;
      this.drt = false;
      this.detach();
      return;
    }
    const {pointSlots, spotSlots} = splitLocalLightBudget(el[0].length, el[1].length, budget);
    const counts = [pointSlots, spotSlots];
    for (let t = 0; t < 2; t++) {
      for (let i = 0; i < el[t]!.length; i++) {
        const l = el[t]![i]!;
        this.bk[t]!.e.push({
          l,
          id: typeof l.id === 'number' ? l.id : i,
          ov: l.visible !== false,
          x: 0, y: 0, z: 0,
          tx: 0, ty: 0, tz: 0, ht: false,
          s: -1, k: false,
        });
        l.visible = false;
        (l.userData ||= {}).__tlPooledHidden = true;
      }
    }
    this.on = true;
    if (!(pointSlots + spotSlots)) { this.detach(); return; }
    if (this.grp?.parent === this.sc && this.bk[0].p.length === pointSlots && this.bk[1].p.length === spotSlots) {
      for (const b of this.bk) {
        this.pv.clear();
        for (const e of b.e) this.pv.add(e.id);
        for (let i = 0; i < b.ids.length; i++) {
          if (!this.pv.has(b.ids[i]!)) b.ids[i] = -1;
          if (!this.pv.has(b.cur[i]!)) {
            if (b.cur[i] !== -1 || b.p[i]!.intensity !== 0) this.drt = true;
            b.cur[i] = -1;
            b.p[i]!.intensity = 0;
          }
        }
      }
      return;
    }
    this.detach();
    const g = new this.T.Group();
    g.name = '__tlLocalLightPool';
    g.userData.__tlPoolProxy = true;
    let allPrn = true;
    for (let t = 0; t < 2; t++) {
      for (let i = 0; i < counts[t]!; i++) {
        const p = t ? new this.T.SpotLight(0xffffff, 0) : new this.T.PointLight(0xffffff, 0);
        p.castShadow = false;
        p.userData.__tlPoolProxy = true;
        if (!attachPerRenderLightNode(p)) allPrn = false;
        g.add(p);
        if (t) { (p as SpotLight).target.userData.__tlPoolProxy = true; g.add((p as SpotLight).target); }
        this.bk[t]!.p.push(p as PointLight & SpotLight);
        this.bk[t]!.ids.push(-1);
        this.bk[t]!.cur.push(-1);
      }
    }
    this.sc.add(g);
    this.grp = g;
    this.prn = allPrn;
    this.drt = true;
  }

  /** Reconfigures the pool cap for the current scene & lights. */
  public setCap(cap: number | null): void {
    const norm = cap === null ? null : clampMaxActiveLocalLights(cap);
    if (norm !== this.cap) this.configure(this.sc, this.src, norm);
  }

  /**
   * Re-ranks pooled lights and updates proxy uniforms in-place (zero alloc, zero `visible` flips).
   * Pass `commitHysteresis = false` for auxiliary passes (e.g. planar mirror virtual cameras) so
   * main-camera sticky hysteresis IDs are preserved untouched.
   */
  public update(camera: Camera | null | undefined, commitHysteresis = true): number {
    if (!this.on || !camera) {
      this.lst = false;
      return (this.lit = 0);
    }
    if (camera.matrixWorldAutoUpdate !== false) camera.updateMatrixWorld?.();
    if (camera.getWorldPosition) camera.getWorldPosition(this.v0);
    else this.v0.copy(camera.position);
    let hasFwd = false, fx = 0, fy = 0, fz = 0;
    const mw = camera.matrixWorld?.elements;
    if (mw && mw.length >= 11) {
      const rx = -mw[8]!, ry = -mw[9]!, rz = -mw[10]!;
      const fl = fin(rx) && fin(ry) && fin(rz) ? Math.hypot(rx, ry, rz) : 0;
      if (fin(fl) && fl > 1e-6) { hasFwd = true; fx = rx / fl; fy = ry / fl; fz = rz / fl; }
    }
    const planes =
      camera.projectionMatrix?.elements && camera.matrixWorldInverse?.elements
        ? extractFrustumPlanes(
            this.m.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).elements,
            this.pl,
            (camera as unknown as {coordinateSystem?: number}).coordinateSystem === 2001,
          )
        : null;
    this.lst = false;
    let total = 0;
    for (let t = 0; t < 2; t++) {
      total += this.sync(
        this.bk[t]!, this.v0.x, this.v0.y, this.v0.z, planes, t === 1, commitHysteresis,
        hasFwd, fx, fy, fz,
      );
    }
    if (this.lst) this.drt = true;
    return commitHysteresis ? (this.lit = total) : total;
  }

  private sync(
    b: {e: ManagedEntry[]; p: Array<PointLight | SpotLight>; ids: number[]; cur: number[]},
    cx: number, cy: number, cz: number,
    planes: Float64Array | null,
    isSpot: boolean,
    commit: boolean,
    hasFwd: boolean, fx: number, fy: number, fz: number,
  ): number {
    const k = b.p.length;
    if (!k) return 0;
    const {pv, sl, sx, v1} = this;
    const ids = commit ? b.ids : this.ti;
    pv.clear();
    for (let i = 0; i < k; i++) {
      const hid = b.ids[i]!;
      if (hid >= 0) pv.add(hid);
      if (!commit) ids[i] = b.cur[i]!;
    }
    const n = b.e.length;
    for (let i = 0; i < n; i++) {
      const e = b.e[i]!;
      e.k = false;
      const l = e.l;
      let vis = e.ov && fin(l.intensity) && l.intensity > LOCAL_LIGHT_MIN_INTENSITY;
      for (let p = l.parent; vis && p; p = p.parent) if (!p.visible) vis = false;
      if (!vis) { e.s = -1; continue; }
      l.updateWorldMatrix?.(true, false);
      l.getWorldPosition(v1);
      e.x = v1.x; e.y = v1.y; e.z = v1.z;
      let hasDir = false, dx = 0, dy = 0, dz = 0, ang = 0;
      if (isSpot && l.target) {
        l.target.updateWorldMatrix?.(true, false);
        l.target.getWorldPosition(v1);
        e.tx = v1.x; e.ty = v1.y; e.tz = v1.z; e.ht = true;
        dx = v1.x - e.x; dy = v1.y - e.y; dz = v1.z - e.z;
        ang = l.angle ?? 0;
        hasDir = true;
      } else {
        e.ht = false;
      }
      e.s = scoreLight(
        e.x, e.y, e.z, l.intensity, l.distance ?? 0, pv.has(e.id), cx, cy, cz, planes,
        LOCAL_LIGHT_HYSTERESIS_FACTOR, hasFwd, fx, fy, fz, hasDir, dx, dy, dz, ang,
      );
    }
    sl.clear();
    let cnt = 0;
    for (let step = 0; step < k; step++) {
      let bi = -1, bs = -1, bid = Infinity;
      for (let i = 0; i < n; i++) {
        const e = b.e[i]!;
        if (!e.k && e.s >= 0 && (e.s > bs || (e.s === bs && e.id < bid))) { bi = i; bs = e.s; bid = e.id; }
      }
      if (bi < 0) break;
      const ch = b.e[bi]!;
      ch.k = true;
      sl.set(ch.id, bi);
      sx[cnt++] = bi;
    }
    const copy = (e: ManagedEntry, dst: PointLight | SpotLight, slot: number) => {
      const s = e.l;
      const nd = s.distance ?? 0;
      const ny = s.decay ?? 2;
      if (
        b.cur[slot] !== e.id ||
        dst.intensity !== s.intensity ||
        dst.distance !== nd ||
        dst.decay !== ny ||
        dst.color.r !== s.color.r ||
        dst.color.g !== s.color.g ||
        dst.color.b !== s.color.b
      ) {
        this.lst = true;
      }
      b.cur[slot] = e.id;
      dst.position.set(e.x, e.y, e.z);
      dst.color.copy(s.color);
      dst.intensity = s.intensity;
      dst.distance = nd;
      dst.decay = ny;
      if (isSpot) {
        const sp = dst as SpotLight;
        if (sp.angle !== s.angle || sp.penumbra !== s.penumbra) this.lst = true;
        sp.angle = s.angle;
        sp.penumbra = s.penumbra;
        if (e.ht) {
          sp.target.position.set(e.tx, e.ty, e.tz);
          sp.target.updateMatrixWorld?.();
        }
      }
      dst.updateMatrixWorld?.();
    };
    for (let i = 0; i < k; i++) {
      const ei = ids[i]! >= 0 ? sl.get(ids[i]!) : undefined;
      if (ei !== undefined) { copy(b.e[ei]!, b.p[i]!, i); sl.delete(ids[i]!); }
      else ids[i] = -1;
    }
    for (let i = 0, cur = 0; i < k; i++) {
      if (ids[i]! >= 0) continue;
      while (cur < cnt && !sl.has(b.e[sx[cur]!]!.id)) cur++;
      if (cur < cnt) {
        const e = b.e[sx[cur++]!]!;
        sl.delete(e.id);
        ids[i] = e.id;
        copy(e, b.p[i]!, i);
      } else {
        if (b.cur[i] !== -1 || b.p[i]!.intensity !== 0) this.lst = true;
        b.cur[i] = -1;
        b.p[i]!.intensity = 0;
      }
    }
    return cnt;
  }

  /** Restores authored light visibility and removes the proxy pool group. */
  public dispose(): void {
    this.restore();
    this.detach();
    this.on = false;
    this.lit = 0;
    this.lst = false;
    this.drt = false;
    this.src = [];
    this.sc = this.cap = null;
  }
}

/** Shared `LocalLightPool` factory host (see `SharedThreeLiveRegistry.localLightPool`). */
export const localLightPoolHost = {
  create: (T: LocalLightPoolThree): LocalLightPool => new LocalLightPool(T),
};

/**
 * Installs the fixed-identity local light pool (`max-active-local-lights`) on
 * the shared registry (`three-live/lighting`, `three-live`, `three-live-full`,
 * `three-live-webgpu`, `three-view.js`), then wakes live viewers so loaded
 * scenes configure it. Idempotent.
 */
export function installLocalLightPool(): void {
  const reg = getSharedRegistry();
  if (reg.localLightPool) return;
  reg.localLightPool = localLightPoolHost;
  wakeLiveViewers();
}
