/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Optional lightweight first-person walkthrough navigation plugin
 * (`three-live/walkthrough`, `dist/three-live-walkthrough.min.js`) built on the
 * shared `ThreeLivePlugin` contract (`three-live/src/plugin.ts`) with 0 B added
 * to core `<three-live>` bundles.
 *
 * Provides Matterport-style hybrid flat-screen walkthrough navigation:
 * - Click-drag look (desktop & touch) + optional Pointer Lock (`P`)
 * - WASD / Arrow keys walking (`Shift` sprint, `C` collision toggle, `Q`/`E` lift when noclip)
 * - Click / tap on walkable surfaces to smoothly glide to that location
 * - Lightweight raycast floor/stair grounding (0.30m step height) & horizontal
 *   wall-sliding collision with zero physics-engine dependency
 * - Yields automatically to `<xr-live>` `spatial-locomotion` during WebXR sessions
 */

import {type ThreeLivePlugin} from '../plugin';

// tslint:disable:no-any Viewer/DOM interop types.

export type WalkthroughNavigationMode = 'orbit' | 'walkthrough';
export type WalkthroughCollisionMode = 'auto' | 'none';

export interface WalkthroughPose {
  /** Foot position `[x, y, z]` in meters (camera eye is at `y + eyeHeight`). */
  position: [number, number, number];
  /** Horizontal yaw in degrees (`0` faces `-Z`, positive turns left / CCW). */
  yawDeg: number;
  /** Vertical pitch in degrees (`[-85, +85]`, positive looks up). */
  pitchDeg: number;
  /** Eye height above feet in meters. */
  eyeHeight: number;
}

export interface WalkthroughRayHit {
  distance: number;
  point: [number, number, number];
  normal: [number, number, number];
  meshName: string;
  walkable: boolean;
}

export interface WalkthroughHostElement extends HTMLElement {
  viewer?: any;
  walkthroughController?: WalkthroughController;
  setNavigationMode?: (mode: WalkthroughNavigationMode) => void;
  getNavigationMode?: () => WalkthroughNavigationMode;
  teleportTo?: (
    x: number,
    y: number,
    z: number,
    yawDeg?: number,
    pitchDeg?: number,
  ) => void;
  __tlWalkthroughInstalled?: boolean;
}

const OBSERVED_ATTRS = [
  'navigation',
  'eye-height',
  'camera-start',
  'walk-speed',
  'collision',
];

const WALKABLE_NY = 0.65;
const STEP_HEIGHT = 0.3;
const STEP_DROP = 0.6;
const PLAYER_RADIUS = 0.28;
const GLIDE_DURATION = 0.35;
const MAX_PITCH_DEG = 85;
const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

/** Parses a length string (`"1.65m"`, `"165cm"`, `"1.65"`) into meters. */
export function parseLengthMeters(
  raw: string | null | undefined,
  fallback: number,
  min = 0.05,
  max = 100,
): number {
  if (!raw) return fallback;
  const s = raw.trim().toLowerCase();
  const m = /^([+-]?(?:\d+\.?\d*|\.\d+))(mm|cm|m|ft|in)?$/.exec(s);
  if (!m) return fallback;
  let val = Number(m[1]);
  if (!Number.isFinite(val)) return fallback;
  const unit = m[2];
  if (unit === 'cm') val *= 0.01;
  else if (unit === 'mm') val *= 0.001;
  else if (unit === 'ft') val *= 0.3048;
  else if (unit === 'in') val *= 0.0254;
  return Math.max(min, Math.min(max, val));
}

/**
 * Parses `camera-start="x y z [yawDeg [pitchDeg]]"` (supports optional `m`/`deg`
 * suffixes and comma or whitespace separators).
 */
export function parseCameraStart(raw: string | null | undefined): {
  position: [number, number, number];
  yawDeg?: number;
  pitchDeg?: number;
} | null {
  if (!raw) return null;
  const tokens = raw
    .trim()
    .split(/[\s,]+/)
    .filter(Boolean);
  if (tokens.length < 3) return null;
  const parseNum = (t: string): number =>
    Number(t.replace(/(?:deg|rad|mm|cm|m)$/i, ''));
  const x = parseNum(tokens[0]);
  const y = parseNum(tokens[1]);
  const z = parseNum(tokens[2]);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
    return null;
  }
  const res: {
    position: [number, number, number];
    yawDeg?: number;
    pitchDeg?: number;
  } = {position: [x, y, z]};
  if (tokens.length >= 4) {
    const yaw = parseNum(tokens[3]);
    if (Number.isFinite(yaw)) res.yawDeg = yaw;
  }
  if (tokens.length >= 5) {
    const pitch = parseNum(tokens[4]);
    if (Number.isFinite(pitch)) {
      res.pitchDeg = Math.max(-MAX_PITCH_DEG, Math.min(MAX_PITCH_DEG, pitch));
    }
  }
  return res;
}

/**
 * Computes orbit `(target, thetaDeg, phiDeg)` for `ThreeView` so `getOrbitEye`
 * lands exactly on `eye` looking in `(yawDeg, pitchDeg)` at radius `distance`.
 */
export function computeCameraPoseFromEye(
  eye: readonly [number, number, number],
  yawDeg: number,
  pitchDeg: number,
  distance: number,
): {
  target: [number, number, number];
  thetaDeg: number;
  phiDeg: number;
  distance: number;
} {
  const yaw = yawDeg * DEG2RAD;
  const pitch =
    Math.max(-MAX_PITCH_DEG, Math.min(MAX_PITCH_DEG, pitchDeg)) * DEG2RAD;
  const cp = Math.cos(pitch);
  const fx = -Math.sin(yaw) * cp;
  const fy = Math.sin(pitch);
  const fz = -Math.cos(yaw) * cp;
  const d = Math.max(0.05, distance);
  return {
    target: [eye[0] + fx * d, eye[1] + fy * d, eye[2] + fz * d],
    thetaDeg: yawDeg,
    phiDeg: -pitch * RAD2DEG,
    distance: d,
  };
}

const localBoxCache = new WeakMap<object, number[]>();

function getLocalBox(pos: ArrayLike<number> & object): number[] {
  let b = localBoxCache.get(pos);
  if (!b) {
    b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (let i = 0; i + 2 < pos.length; i += 3) {
      const x = pos[i];
      const y = pos[i + 1];
      const z = pos[i + 2];
      if (x < b[0]) b[0] = x;
      if (y < b[1]) b[1] = y;
      if (z < b[2]) b[2] = z;
      if (x > b[3]) b[3] = x;
      if (y > b[4]) b[4] = y;
      if (z > b[5]) b[5] = z;
    }
    localBoxCache.set(pos, b);
  }
  return b;
}

function rayHitsWorldAabb(
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  maxDist: number,
  b: readonly number[],
  m: ArrayLike<number>,
): boolean {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let c = 0; c < 8; c++) {
    const x = b[c & 1 ? 3 : 0];
    const y = b[c & 2 ? 4 : 1];
    const z = b[c & 4 ? 5 : 2];
    const wx = m[0] * x + m[4] * y + m[8] * z + m[12];
    const wy = m[1] * x + m[5] * y + m[9] * z + m[13];
    const wz = m[2] * x + m[6] * y + m[10] * z + m[14];
    if (wx < minX) minX = wx;
    if (wy < minY) minY = wy;
    if (wz < minZ) minZ = wz;
    if (wx > maxX) maxX = wx;
    if (wy > maxY) maxY = wy;
    if (wz > maxZ) maxZ = wz;
  }
  let tMin = 0;
  let tMax = maxDist;
  const slab = (o: number, d: number, lo: number, hi: number): boolean => {
    if (Math.abs(d) < 1e-9) return o >= lo - 1e-5 && o <= hi + 1e-5;
    let t0 = (lo - o) / d;
    let t1 = (hi - o) / d;
    if (t0 > t1) {
      const tmp = t0;
      t0 = t1;
      t1 = tmp;
    }
    if (t0 > tMin) tMin = t0;
    if (t1 < tMax) tMax = t1;
    return tMin <= tMax;
  };
  return (
    slab(ox, dx, minX, maxX) &&
    slab(oy, dy, minY, maxY) &&
    slab(oz, dz, minZ, maxZ)
  );
}

const IDENTITY_MAT = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/**
 * Pure-math Möller–Trumbore raycast against `ThreeView` `meshes` (respecting
 * `visible`, `isPluginMesh`, `collider: false`, and `userData.xr.navigable`).
 */
export function raycastWalkthroughScene(
  meshes: ReadonlyArray<any>,
  origin: readonly [number, number, number],
  dir: readonly [number, number, number],
  maxDist: number,
  filter?: 'walkable' | 'wall' | 'all',
): WalkthroughRayHit | null {
  const dLen = Math.hypot(dir[0], dir[1], dir[2]);
  if (dLen < 1e-9 || !Array.isArray(meshes) || meshes.length === 0) return null;
  const ox = origin[0];
  const oy = origin[1];
  const oz = origin[2];
  const dx = dir[0] / dLen;
  const dy = dir[1] / dLen;
  const dz = dir[2] / dLen;

  let best: WalkthroughRayHit | null = null;
  let bestT = maxDist;

  for (const mesh of meshes) {
    if (!mesh || mesh.visible === false || mesh.isPluginMesh) continue;
    const name = String(mesh.name ?? '');
    if (name.startsWith('__')) continue;
    const meta = mesh.extras ?? mesh.userData ?? {};
    const xr = meta.xr ?? {};
    if (meta.collider === false || xr.collider === false) continue;
    const navHint = meta.walkable ?? xr.navigable;
    if (filter === 'walkable' && (navHint === false || navHint === 'blocked')) {
      continue;
    }

    const wm: ArrayLike<number> =
      mesh.worldMatrix ?? mesh.transform ?? IDENTITY_MAT;
    const prims = mesh.primitives;
    if (!Array.isArray(prims)) continue;

    for (const prim of prims) {
      const pos: ArrayLike<number> | undefined = prim?.positions;
      if (!pos || pos.length < 9) continue;
      if (
        !rayHitsWorldAabb(ox, oy, oz, dx, dy, dz, bestT, getLocalBox(pos), wm)
      ) {
        continue;
      }
      const idx: ArrayLike<number> | null = prim.indices ?? null;
      const triCount = idx ? (idx.length / 3) | 0 : (pos.length / 9) | 0;
      for (let t = 0; t < triCount; t++) {
        const i0 = (idx ? idx[t * 3] : t * 3) * 3;
        const i1 = (idx ? idx[t * 3 + 1] : t * 3 + 1) * 3;
        const i2 = (idx ? idx[t * 3 + 2] : t * 3 + 2) * 3;
        const a0 = pos[i0];
        const a1 = pos[i0 + 1];
        const a2 = pos[i0 + 2];
        const b0 = pos[i1];
        const b1 = pos[i1 + 1];
        const b2 = pos[i1 + 2];
        const c0 = pos[i2];
        const c1 = pos[i2 + 1];
        const c2 = pos[i2 + 2];

        const ax = wm[0] * a0 + wm[4] * a1 + wm[8] * a2 + wm[12];
        const ay = wm[1] * a0 + wm[5] * a1 + wm[9] * a2 + wm[13];
        const az = wm[2] * a0 + wm[6] * a1 + wm[10] * a2 + wm[14];
        const bx = wm[0] * b0 + wm[4] * b1 + wm[8] * b2 + wm[12];
        const by = wm[1] * b0 + wm[5] * b1 + wm[9] * b2 + wm[13];
        const bz = wm[2] * b0 + wm[6] * b1 + wm[10] * b2 + wm[14];
        const cx = wm[0] * c0 + wm[4] * c1 + wm[8] * c2 + wm[12];
        const cy = wm[1] * c0 + wm[5] * c1 + wm[9] * c2 + wm[13];
        const cz = wm[2] * c0 + wm[6] * c1 + wm[10] * c2 + wm[14];

        const e1x = bx - ax;
        const e1y = by - ay;
        const e1z = bz - az;
        const e2x = cx - ax;
        const e2y = cy - ay;
        const e2z = cz - az;
        const px = dy * e2z - dz * e2y;
        const py = dz * e2x - dx * e2z;
        const pz = dx * e2y - dy * e2x;
        const det = e1x * px + e1y * py + e1z * pz;
        if (Math.abs(det) < 1e-8) continue;
        const invDet = 1 / det;
        const sx = ox - ax;
        const sy = oy - ay;
        const sz = oz - az;
        const u = (sx * px + sy * py + sz * pz) * invDet;
        if (u < 0 || u > 1) continue;
        const qx = sy * e1z - sz * e1y;
        const qy = sz * e1x - sx * e1z;
        const qz = sx * e1y - sy * e1x;
        const v = (dx * qx + dy * qy + dz * qz) * invDet;
        if (v < 0 || u + v > 1) continue;
        const dist = (e2x * qx + e2y * qy + e2z * qz) * invDet;
        if (dist <= 1e-5 || dist >= bestT) continue;

        let nx = e1y * e2z - e1z * e2y;
        let ny = e1z * e2x - e1x * e2z;
        let nz = e1x * e2y - e1y * e2x;
        const nl = Math.hypot(nx, ny, nz) || 1;
        nx /= nl;
        ny /= nl;
        nz /= nl;
        // Orient normal to face incoming ray so double-sided slabs/walls classify cleanly.
        if (nx * dx + ny * dy + nz * dz > 0) {
          nx = -nx;
          ny = -ny;
          nz = -nz;
        }
        const isWalkable =
          navHint === true || navHint === 'walkable'
            ? ny > 0.25
            : navHint === false || navHint === 'blocked'
              ? false
              : ny > WALKABLE_NY;
        if (filter === 'walkable' && !isWalkable) continue;
        if (filter === 'wall' && Math.abs(ny) > WALKABLE_NY) continue;

        bestT = dist;
        best = {
          distance: dist,
          point: [ox + dx * dist, oy + dy * dist, oz + dz * dist],
          normal: [nx, ny, nz],
          meshName: name,
          walkable: isWalkable,
        };
      }
    }
  }

  return best;
}

/**
 * Per-element walkthrough state machine & input controller.
 */
export class WalkthroughController {
  private mode: WalkthroughNavigationMode = 'orbit';
  private collision: WalkthroughCollisionMode = 'auto';
  private eyeHeight = 1.65;
  private walkSpeed = 1.8;
  private footPos: [number, number, number] = [0, 0, 2];
  private yawDeg = 0;
  private pitchDeg = 0;
  private initializedPose = false;
  private savedInteractive: boolean | null = null;
  private actualDistance = 1.0;

  private readonly keys = new Set<string>();
  private dragging = false;
  private dragPointerId = -1;
  private dragStartX = 0;
  private dragStartY = 0;
  private lastX = 0;
  private lastY = 0;
  private dragMoved = false;
  private readonly activeTouches = new Map<number, {x: number; y: number}>();
  private lastPinchY = 0;

  private glide: {
    from: [number, number, number];
    to: [number, number, number];
    elapsed: number;
    duration: number;
  } | null = null;

  private observer: MutationObserver | null = null;
  private listenersAttached = false;
  private disposed = false;

  constructor(private readonly host: WalkthroughHostElement) {
    this.syncFromAttributes(false);
    if (typeof MutationObserver !== 'undefined' && host instanceof Node) {
      this.observer = new MutationObserver(() => this.syncFromAttributes(true));
      this.observer.observe(host, {
        attributes: true,
        attributeFilter: OBSERVED_ATTRS,
      });
    }
  }

  public getMode(): WalkthroughNavigationMode {
    return this.mode;
  }

  public getCollisionMode(): WalkthroughCollisionMode {
    return this.collision;
  }

  public getPose(): WalkthroughPose {
    return {
      position: [this.footPos[0], this.footPos[1], this.footPos[2]],
      yawDeg: this.yawDeg,
      pitchDeg: this.pitchDeg,
      eyeHeight: this.eyeHeight,
    };
  }

  public setNavigationMode(mode: WalkthroughNavigationMode): void {
    const next: WalkthroughNavigationMode =
      mode === 'walkthrough' ? 'walkthrough' : 'orbit';
    if (next === this.mode) {
      if (next === 'walkthrough') this.activateWalkthrough();
      return;
    }
    this.mode = next;
    if (next === 'walkthrough') {
      this.activateWalkthrough();
    } else {
      this.deactivateWalkthrough();
    }
    if (typeof CustomEvent !== 'undefined') {
      this.host.dispatchEvent?.(
        new CustomEvent('navigation-change', {
          bubbles: true,
          composed: true,
          detail: {mode: this.mode},
        }),
      );
    }
  }

  public teleportTo(
    x: number,
    y: number,
    z: number,
    yawDeg?: number,
    pitchDeg?: number,
  ): void {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      return;
    }
    this.glide = null;
    this.footPos = [x, y, z];
    if (yawDeg !== undefined && Number.isFinite(yawDeg)) this.yawDeg = yawDeg;
    if (pitchDeg !== undefined && Number.isFinite(pitchDeg)) {
      this.pitchDeg = Math.max(-MAX_PITCH_DEG, Math.min(MAX_PITCH_DEG, pitchDeg));
    }
    this.initializedPose = true;
    if (this.mode === 'walkthrough') {
      this.applyPoseToViewer(this.host.viewer);
    }
  }

  /** Called when a scene finishes loading on `viewer`. */
  public onModelLoaded(viewer: any): void {
    if (this.disposed) return;
    this.distanceCalibrated = false;
    if (this.mode === 'walkthrough') {
      this.initStartPose(viewer, false);
      this.activateWalkthrough(viewer);
    }
  }

  /** Per-frame update hook invoked from `ThreeLivePlugin.onUpdate`. */
  public step(viewer: any, dtSeconds: number): void {
    if (this.disposed || this.mode !== 'walkthrough' || !viewer) return;
    // Yield cleanly to <xr-live> spatial-locomotion during immersive WebXR sessions.
    if (viewer.xrSessionActive) return;
    const dt = Math.max(0, Math.min(0.1, Number(dtSeconds) || 0));
    let dirty = false;

    if (!this.initializedPose) {
      this.initStartPose(viewer, false);
      dirty = true;
    }

    // 1. Active click/tap-to-glide transition
    if (this.glide && dt > 0) {
      this.glide.elapsed += dt;
      const rawT = Math.min(1, this.glide.elapsed / this.glide.duration);
      const t = 1 - (1 - rawT) ** 3;
      this.footPos = [
        this.glide.from[0] + (this.glide.to[0] - this.glide.from[0]) * t,
        this.glide.from[1] + (this.glide.to[1] - this.glide.from[1]) * t,
        this.glide.from[2] + (this.glide.to[2] - this.glide.from[2]) * t,
      ];
      if (rawT >= 1) this.glide = null;
      dirty = true;
    }

    // 2. Keyboard WASD / arrow movement
    if (this.keys.size > 0 && dt > 0) {
      const fwd =
        (this.keys.has('KeyW') || this.keys.has('ArrowUp') ? 1 : 0) -
        (this.keys.has('KeyS') || this.keys.has('ArrowDown') ? 1 : 0);
      const strafe =
        (this.keys.has('KeyD') || this.keys.has('ArrowRight') ? 1 : 0) -
        (this.keys.has('KeyA') || this.keys.has('ArrowLeft') ? 1 : 0);
      const lift =
        this.collision === 'none'
          ? (this.keys.has('KeyE') ? 1 : 0) - (this.keys.has('KeyQ') ? 1 : 0)
          : 0;
      if (fwd !== 0 || strafe !== 0 || lift !== 0) {
        this.glide = null;
        const speed =
          this.walkSpeed *
          (this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') ? 2 : 1);
        const hLen = Math.hypot(fwd, strafe) || 1;
        const nFwd = fwd / hLen;
        const nStrafe = strafe / hLen;
        const yaw = this.yawDeg * DEG2RAD;
        const sinY = Math.sin(yaw);
        const cosY = Math.cos(yaw);
        // Forward = (-sinY, -cosY), Right = (cosY, -sinY)
        const moveX = (-sinY * nFwd + cosY * nStrafe) * speed * dt;
        const moveZ = (-cosY * nFwd - sinY * nStrafe) * speed * dt;
        const moveY = lift * speed * dt;
        this.moveBy(viewer, moveX, moveY, moveZ, dt);
        dirty = true;
      }
    }

    if (dirty) {
      this.applyPoseToViewer(viewer);
    }
  }

  /** Applies horizontal + vertical displacement with optional wall-sliding & stair grounding. */
  public moveBy(
    viewer: any,
    dx: number,
    dy: number,
    dz: number,
    dt = 1 / 60,
  ): void {
    const meshes: ReadonlyArray<any> = viewer?.meshes ?? [];
    if (this.collision === 'none' || meshes.length === 0) {
      this.footPos[0] += dx;
      this.footPos[1] += dy;
      this.footPos[2] += dz;
      return;
    }

    let remX = dx;
    let remZ = dz;
    // Two-pass wall-sliding projection so corner wedges never tunnel or snag.
    for (let pass = 0; pass < 2; pass++) {
      const stepLen = Math.hypot(remX, remZ);
      if (stepLen < 1e-6) break;
      const dirX = remX / stepLen;
      const dirZ = remZ / stepLen;
      const probeDist = PLAYER_RADIUS + stepLen;
      let hit: WalkthroughRayHit | null = null;
      for (const hOff of [0.55, 1.35]) {
        const yProbe = this.footPos[1] + Math.min(hOff, this.eyeHeight);
        for (const ang of [0, -0.45, 0.45]) {
          const ca = Math.cos(ang);
          const sa = Math.sin(ang);
          const rx = dirX * ca - dirZ * sa;
          const rz = dirX * sa + dirZ * ca;
          const h = raycastWalkthroughScene(
            meshes,
            [this.footPos[0], yProbe, this.footPos[2]],
            [rx, 0, rz],
            probeDist,
            'wall',
          );
          if (h && (!hit || h.distance < hit.distance)) hit = h;
        }
      }
      if (!hit) {
        this.footPos[0] += remX;
        this.footPos[2] += remZ;
        break;
      }
      const nLen = Math.hypot(hit.normal[0], hit.normal[2]) || 1;
      const nx = hit.normal[0] / nLen;
      const nz = hit.normal[2] / nLen;
      const advance = Math.max(0, hit.distance - PLAYER_RADIUS);
      this.footPos[0] += dirX * advance;
      this.footPos[2] += dirZ * advance;
      const leftLen = Math.max(0, stepLen - advance);
      const lx = dirX * leftLen;
      const lz = dirZ * leftLen;
      const into = lx * nx + lz * nz;
      if (into < 0) {
        remX = lx - into * nx;
        remZ = lz - into * nz;
      } else {
        remX = lx;
        remZ = lz;
      }
    }

    // Downward raycast grounding + IBC stair-climbing (up to STEP_HEIGHT = 0.30m).
    const gHit = raycastWalkthroughScene(
      meshes,
      [this.footPos[0], this.footPos[1] + STEP_HEIGHT, this.footPos[2]],
      [0, -1, 0],
      STEP_HEIGHT + STEP_DROP,
      'walkable',
    );
    if (gHit) {
      const targetY = gHit.point[1];
      const alpha = Math.min(1, Math.max(0.25, dt * 16));
      this.footPos[1] += (targetY - this.footPos[1]) * alpha;
    }
  }

  public onXRSessionEnd(viewer: any): void {
    if (this.mode === 'walkthrough' && viewer) {
      this.applyPoseToViewer(viewer);
    }
  }

  public dispose(): void {
    this.disposed = true;
    this.observer?.disconnect();
    this.observer = null;
    this.deactivateWalkthrough();
    this.keys.clear();
    this.activeTouches.clear();
  }

  private syncFromAttributes(applyNow: boolean): void {
    const getA = (k: string) => this.host.getAttribute?.(k);
    this.eyeHeight = parseLengthMeters(getA('eye-height'), 1.65, 0.4, 4.0);
    const speedRaw = Number(getA('walk-speed'));
    if (Number.isFinite(speedRaw) && speedRaw > 0) {
      this.walkSpeed = Math.max(0.2, Math.min(20, speedRaw));
    }
    this.collision =
      getA('collision')?.trim().toLowerCase() === 'none' ? 'none' : 'auto';
    const start = parseCameraStart(getA('camera-start'));
    if (start) {
      this.footPos = [...start.position];
      if (start.yawDeg !== undefined) this.yawDeg = start.yawDeg;
      if (start.pitchDeg !== undefined) this.pitchDeg = start.pitchDeg;
      this.initializedPose = true;
    }
    const navAttr = getA('navigation')?.trim().toLowerCase();
    const wantMode: WalkthroughNavigationMode =
      navAttr === 'walkthrough' ? 'walkthrough' : 'orbit';
    if (applyNow) {
      this.setNavigationMode(wantMode);
      if (this.mode === 'walkthrough' && this.host.viewer) {
        this.applyPoseToViewer(this.host.viewer);
      }
    } else if (wantMode === 'walkthrough') {
      this.mode = 'walkthrough';
      if (this.host.viewer) this.activateWalkthrough(this.host.viewer);
    }
  }

  private initStartPose(viewer: any, force: boolean): void {
    if (this.initializedPose && !force) return;
    const start = parseCameraStart(this.host.getAttribute?.('camera-start'));
    if (start) {
      this.footPos = [...start.position];
      if (start.yawDeg !== undefined) this.yawDeg = start.yawDeg;
      if (start.pitchDeg !== undefined) this.pitchDeg = start.pitchDeg;
    } else if (viewer?.bounds?.center) {
      const c = viewer.bounds.center;
      const minY = viewer.bounds.min ? viewer.bounds.min[1] : 0;
      this.footPos = [c[0], minY, c[2]];
      // Snap to walkable floor right below center if available.
      const hit = raycastWalkthroughScene(
        viewer.meshes ?? [],
        [c[0], minY + 1.5, c[2]],
        [0, -1, 0],
        3.0,
        'walkable',
      );
      if (hit) this.footPos[1] = hit.point[1];
    }
    this.initializedPose = true;
  }

  private activateWalkthrough(viewerOverride?: any): void {
    const v = viewerOverride ?? this.host.viewer;
    if (v) {
      if (this.savedInteractive === null && typeof v.isInteractive === 'function') {
        this.savedInteractive = v.isInteractive();
      }
      v.setInteractive?.(false);
      this.initStartPose(v, false);
      this.applyPoseToViewer(v);
    }
    this.attachInputListeners();
  }

  private deactivateWalkthrough(): void {
    this.detachInputListeners();
    this.keys.clear();
    this.glide = null;
    const v = this.host.viewer;
    if (v && this.savedInteractive !== null) {
      v.setInteractive?.(this.savedInteractive);
      this.savedInteractive = null;
    }
  }

  private applyPoseToViewer(viewer: any): void {
    if (!viewer || typeof viewer.setCamera !== 'function') return;
    const eye: [number, number, number] = [
      this.footPos[0],
      this.footPos[1] + this.eyeHeight,
      this.footPos[2],
    ];
    if (!this.distanceCalibrated) {
      const probeD = Math.max(0.5, (viewer.bounds?.radius || 2) * 0.5);
      viewer.setCamera(this.yawDeg, -this.pitchDeg, probeD);
      viewer.jumpCameraToGoal?.();
      const orbit = viewer.getCameraOrbit?.();
      this.actualDistance =
        orbit && Number.isFinite(orbit.radius) && orbit.radius > 0
          ? orbit.radius
          : probeD;
      this.distanceCalibrated = true;
    }
    const finalPose = computeCameraPoseFromEye(
      eye,
      this.yawDeg,
      this.pitchDeg,
      this.actualDistance,
    );
    viewer.setTarget?.(
      finalPose.target[0],
      finalPose.target[1],
      finalPose.target[2],
    );
    viewer.setCamera(finalPose.thetaDeg, finalPose.phiDeg, finalPose.distance);
    viewer.jumpCameraToGoal?.();
  }

  private readonly onPointerDown = (e: PointerEvent): void => {
    if (this.mode !== 'walkthrough') return;
    if (e.pointerType === 'touch') {
      this.activeTouches.set(e.pointerId, {x: e.clientX, y: e.clientY});
      if (this.activeTouches.size === 2) {
        const pts = Array.from(this.activeTouches.values());
        this.lastPinchY = (pts[0].y + pts[1].y) * 0.5;
        this.dragging = false;
        return;
      }
    }
    this.dragging = true;
    this.dragPointerId = e.pointerId;
    this.dragStartX = this.lastX = e.clientX;
    this.dragStartY = this.lastY = e.clientY;
    this.dragMoved = false;
    try {
      (e.target as Element)?.setPointerCapture?.(e.pointerId);
    } catch {
      // Ignore synthetic events without active pointer capture.
    }
  };

  private readonly onPointerMove = (e: PointerEvent): void => {
    if (this.mode !== 'walkthrough') return;
    if (e.pointerType === 'touch' && this.activeTouches.has(e.pointerId)) {
      this.activeTouches.set(e.pointerId, {x: e.clientX, y: e.clientY});
      if (this.activeTouches.size === 2) {
        const pts = Array.from(this.activeTouches.values());
        const midY = (pts[0].y + pts[1].y) * 0.5;
        const dy = midY - this.lastPinchY;
        this.lastPinchY = midY;
        const yaw = this.yawDeg * DEG2RAD;
        const step = -dy * 0.015;
        this.moveBy(
          this.host.viewer,
          -Math.sin(yaw) * step,
          0,
          -Math.cos(yaw) * step,
        );
        this.applyPoseToViewer(this.host.viewer);
        return;
      }
    }
    const locked =
      typeof document !== 'undefined' &&
      document.pointerLockElement &&
      this.host.contains(document.pointerLockElement);
    if (!this.dragging && !locked) return;
    if (!locked && e.pointerId !== this.dragPointerId) return;

    const dx = locked ? e.movementX || 0 : e.clientX - this.lastX;
    const dy = locked ? e.movementY || 0 : e.clientY - this.lastY;
    this.lastX = e.clientX;
    this.lastY = e.clientY;
    if (
      !this.dragMoved &&
      Math.hypot(e.clientX - this.dragStartX, e.clientY - this.dragStartY) >= 4
    ) {
      this.dragMoved = true;
    }
    const sens = locked ? 0.16 : 0.24;
    this.yawDeg -= dx * sens;
    this.pitchDeg = Math.max(
      -MAX_PITCH_DEG,
      Math.min(MAX_PITCH_DEG, this.pitchDeg - dy * sens),
    );
    this.applyPoseToViewer(this.host.viewer);
  };

  private readonly onPointerUp = (e: PointerEvent): void => {
    if (e.pointerType === 'touch') this.activeTouches.delete(e.pointerId);
    if (!this.dragging || e.pointerId !== this.dragPointerId) return;
    this.dragging = false;
    this.dragPointerId = -1;
    if (this.mode !== 'walkthrough' || this.dragMoved) return;
    // Click / tap on a walkable surface -> smooth Matterport-style glide.
    const v = this.host.viewer;
    const hit = v?.raycastFromScreenPoint?.(e.clientX, e.clientY);
    if (hit && Array.isArray(hit.hitPoint) && Array.isArray(hit.normal)) {
      if (hit.normal[1] > WALKABLE_NY) {
        this.glide = {
          from: [this.footPos[0], this.footPos[1], this.footPos[2]],
          to: [hit.hitPoint[0], hit.hitPoint[1], hit.hitPoint[2]],
          elapsed: 0,
          duration: GLIDE_DURATION,
        };
      }
    }
  };

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    if (this.mode !== 'walkthrough') return;
    const tgt = e.target as HTMLElement | null;
    if (
      tgt &&
      (tgt.tagName === 'INPUT' ||
        tgt.tagName === 'TEXTAREA' ||
        tgt.isContentEditable)
    ) {
      return;
    }
    if (e.code === 'KeyC') {
      this.collision = this.collision === 'auto' ? 'none' : 'auto';
      return;
    }
    if (e.code === 'KeyP' && typeof document !== 'undefined') {
      const canvas = this.host.viewer?.canvas;
      if (document.pointerLockElement === canvas) {
        document.exitPointerLock?.();
      } else {
        canvas?.requestPointerLock?.();
      }
      return;
    }
    if (
      /^(Key[WASDQE]|Arrow(Up|Down|Left|Right)|Shift(Left|Right))$/.test(e.code)
    ) {
      this.keys.add(e.code);
      if (e.code.startsWith('Arrow')) e.preventDefault?.();
    }
  };

  private readonly onKeyUp = (e: KeyboardEvent): void => {
    this.keys.delete(e.code);
  };

  private readonly onBlur = (): void => {
    this.keys.clear();
    this.dragging = false;
    this.activeTouches.clear();
  };

  private attachInputListeners(): void {
    const target: EventTarget = this.host.viewer?.canvas ?? this.host;
    if (this.listenersAttached) {
      if (this.pointerTarget !== target) {
        this.pointerTarget?.removeEventListener?.(
          'pointerdown',
          this.onPointerDown as EventListener,
        );
        target.addEventListener?.(
          'pointerdown',
          this.onPointerDown as EventListener,
        );
        this.pointerTarget = target;
      }
      return;
    }
    this.listenersAttached = true;
    this.pointerTarget = target;
    target.addEventListener?.(
      'pointerdown',
      this.onPointerDown as EventListener,
    );
    if (typeof window !== 'undefined') {
      window.addEventListener('pointermove', this.onPointerMove);
      window.addEventListener('pointerup', this.onPointerUp);
      window.addEventListener('pointercancel', this.onPointerUp);
      window.addEventListener('keydown', this.onKeyDown);
      window.addEventListener('keyup', this.onKeyUp);
      window.addEventListener('blur', this.onBlur);
    }
  }

  private detachInputListeners(): void {
    if (!this.listenersAttached) return;
    this.listenersAttached = false;
    this.pointerTarget?.removeEventListener?.(
      'pointerdown',
      this.onPointerDown as EventListener,
    );
    this.pointerTarget = null;
    if (typeof window !== 'undefined') {
      window.removeEventListener('pointermove', this.onPointerMove);
      window.removeEventListener('pointerup', this.onPointerUp);
      window.removeEventListener('pointercancel', this.onPointerUp);
      window.removeEventListener('keydown', this.onKeyDown);
      window.removeEventListener('keyup', this.onKeyUp);
      window.removeEventListener('blur', this.onBlur);
    }
  }
}

const controllers = new WeakMap<object, WalkthroughController>();
const viewerToHost = new WeakMap<object, WalkthroughHostElement>();

function ensureController(el: WalkthroughHostElement): WalkthroughController {
  let ctrl = controllers.get(el);
  if (!ctrl) {
    ctrl = new WalkthroughController(el);
    controllers.set(el, ctrl);
  }
  return ctrl;
}

function controllerForViewer(viewer: any): WalkthroughController | null {
  if (!viewer || typeof viewer !== 'object') return null;
  const cached = viewerToHost.get(viewer);
  if (cached) return controllers.get(cached) ?? null;
  const host = viewer.container as WalkthroughHostElement | undefined;
  if (host && typeof host === 'object') {
    const ctrl = controllers.get(host);
    if (ctrl) {
      viewerToHost.set(viewer, host);
      return ctrl;
    }
  }
  return null;
}

/**
 * Optional `<three-live>` / `<xr-live>` walkthrough navigation plugin.
 */
export const walkthroughPlugin: ThreeLivePlugin = {
  name: 'three-live-walkthrough',
  onRegister(): void {
    if (typeof document === 'undefined') return;
    document
      .querySelectorAll?.('three-live, xr-live')
      .forEach((node) => walkthroughPlugin.onElementConnected?.(node));
  },
  onElementConnected(host: unknown): void {
    const el = host as WalkthroughHostElement | null;
    if (!el || typeof el !== 'object' || el.__tlWalkthroughInstalled) return;
    el.__tlWalkthroughInstalled = true;
    const ctrl = ensureController(el);
    if (el.viewer) viewerToHost.set(el.viewer, el);
    Object.defineProperty(el, 'walkthroughController', {
      configurable: true,
      get: () => ensureController(el),
    });
    el.setNavigationMode = (mode: WalkthroughNavigationMode) =>
      ensureController(el).setNavigationMode(mode);
    el.getNavigationMode = () => ensureController(el).getMode();
    el.teleportTo = (
      x: number,
      y: number,
      z: number,
      yawDeg?: number,
      pitchDeg?: number,
    ) => ensureController(el).teleportTo(x, y, z, yawDeg, pitchDeg);
    // Ensure initial attribute activation if viewer is already ready.
    if (el.viewer && ctrl.getMode() === 'walkthrough') {
      ctrl.onModelLoaded(el.viewer);
    }
  },
  onElementDisconnected(host: unknown): void {
    if (!host || typeof host !== 'object') return;
    const ctrl = controllers.get(host);
    if (ctrl) {
      controllers.delete(host);
      ctrl.dispose();
    }
    const el = host as WalkthroughHostElement;
    el.__tlWalkthroughInstalled = false;
  },
  onLoadModel(viewer: any): void {
    controllerForViewer(viewer)?.onModelLoaded(viewer);
  },
  onUpdate(viewer: any, dt: number): void {
    controllerForViewer(viewer)?.step(viewer, dt);
  },
  onXRSessionEnd(viewer: unknown): void {
    controllerForViewer(viewer)?.onXRSessionEnd(viewer);
  },
};
